# -*- coding: utf-8 -*-
"""
短线情绪派生指标计算层（纯 pandas/numpy，禁止 import streamlit / tushare / akshare）

所有指标都是收盘后的样本统计。统计档位不代表未来收益，文案约束见 REVIEW_CONTENT.md。

四个核心派生量：
  1. 晋级率（1进2 最敏感）：昨日 N 连板中，今日成功晋级 N+1 的比例
  2. 连板溢价：昨日连板股今日的平均/中位涨幅
  3. 全市场个股涨幅均值与中位数之差；不推断指数贡献或资金意图
  4. 梯队断层：某个连板高度上一只票都没有，说明高度接力链条断了

归档文件：
  data/sentiment/ladder_history.csv   date,code,name,industry,limit_times,first_time
  data/sentiment/breadth_history.csv  date,mean_pct,median_pct,up,down,limit_up,limit_down
  data/sentiment/derived.json         由 daily_sentiment.py 写出的派生指标产物
"""
from __future__ import annotations

import json
import os

import numpy as np
import pandas as pd

SENT_DIR = os.path.join("data", "sentiment")
LADDER_HIST = os.path.join(SENT_DIR, "ladder_history.csv")
BREADTH_HIST = os.path.join(SENT_DIR, "breadth_history.csv")
DERIVED_PATH = os.path.join(SENT_DIR, "derived.json")

LADDER_COLS = ["date", "code", "name", "industry", "limit_times", "first_time"]
BREADTH_COLS = ["date", "mean_pct", "median_pct", "up", "down", "limit_up", "limit_down"]


def _ensure_dir() -> None:
    os.makedirs(SENT_DIR, exist_ok=True)


def load_ladder_history() -> pd.DataFrame:
    if not os.path.exists(LADDER_HIST):
        return pd.DataFrame(columns=LADDER_COLS)
    df = pd.read_csv(LADDER_HIST, dtype={"code": str, "date": str})
    df["limit_times"] = pd.to_numeric(df["limit_times"], errors="coerce").fillna(1).astype(int)
    return df


def load_breadth_history() -> pd.DataFrame:
    if not os.path.exists(BREADTH_HIST):
        return pd.DataFrame(columns=BREADTH_COLS)
    df = pd.read_csv(BREADTH_HIST, dtype={"date": str})
    for c in ("mean_pct", "median_pct"):
        df[c] = pd.to_numeric(df[c], errors="coerce").astype("float64")
    return df


def append_ladder(rows: pd.DataFrame) -> int:
    _ensure_dir()
    if rows is None or rows.empty:
        return len(load_ladder_history())
    rows = rows.copy()
    for c in LADDER_COLS:
        if c not in rows.columns:
            rows[c] = np.nan
    merged = pd.concat([load_ladder_history(), rows[LADDER_COLS]], ignore_index=True)
    merged = merged.drop_duplicates(subset=["date", "code"], keep="last")
    merged = merged.sort_values(["date", "limit_times"], ascending=[True, False])
    merged.to_csv(LADDER_HIST, index=False, encoding="utf-8")
    return len(merged)


def append_breadth(row: dict) -> int:
    _ensure_dir()
    df = pd.concat([load_breadth_history(), pd.DataFrame([row])], ignore_index=True)
    df = df.drop_duplicates(subset=["date"], keep="last").sort_values("date")
    df[BREADTH_COLS].to_csv(BREADTH_HIST, index=False, encoding="utf-8")
    return len(df)


# ================= 派生指标 =================

def promotion_rates(hist: pd.DataFrame, date: str, prev_date: str) -> dict:
    """
    晋级率：prev_date 的 N 连板中，date 成功晋级到 N+1 的比例。

    各高度列出完整归档群体的数量和逐股结果，不按数量评判参考价值。
    未出现在当日涨停归档的股票标为未晋级，不推断其跌幅或是否可成交。
    """
    if hist.empty:
        return {"status": "failed", "reason": "涨停归档为空"}
    prev = hist[hist["date"] == prev_date].drop_duplicates("code", keep="last")
    cur = hist[hist["date"] == date].drop_duplicates("code", keep="last")
    if prev.empty or cur.empty:
        return {"status": "failed",
                "reason": f"缺少 {prev_date} 或 {date} 的涨停归档，无法计算晋级率"}

    cur_map = dict(zip(cur["code"].astype(str), cur["limit_times"]))
    out = {}
    for n in sorted(prev["limit_times"].unique()):
        group = prev[prev["limit_times"] == n]
        base = len(group)
        if base == 0:
            continue
        members = []
        for row in group.to_dict("records"):
            code = str(row["code"])
            height = cur_map.get(code)
            members.append({"code": code, "name": str(row.get("name", "")),
                            "previous_height": int(n),
                            "current_height": int(height) if height is not None else None,
                            "promoted": bool(height is not None and height >= n + 1)})
        promoted = sum(row["promoted"] for row in members)
        out[f"{int(n)}进{int(n) + 1}"] = {
            "base": int(base),
            "promoted": int(promoted),
            "rate": float(promoted / base),
            "not_promoted": int(base - promoted),
            "members": members,
        }
    return {"status": "ok", "prev_date": prev_date, "date": date, "rates": out}


def ladder_gap(hist: pd.DataFrame, date: str) -> dict:
    """
    梯队断层：从最高板往下数，哪个高度一只票都没有。
    断层意味着高度接力链条断了——比「最高板是几板」更能说明情绪结构。

    断层的严格定义（2026-08-29 修正）：**被上下都有票的高度夹住的空档**。
    最低端没有票（例如今日 0 只首板）不算断层——那是「今天没有新增涨停」，
    是另一件事（另用 first_board 字段单独反映），把它混进 gaps 会让
    「链条断裂」这个信号失真。
    """
    cur = hist[hist["date"] == date]
    if cur.empty:
        return {"status": "failed", "reason": f"缺少 {date} 涨停归档"}
    counts = cur.groupby("limit_times").size().to_dict()
    heights = [int(h) for h in counts if int(counts[h]) > 0]
    max_h = max(heights)
    min_h = min(heights)

    tiers = []
    gaps = []
    for n in range(max_h, 0, -1):
        c = int(counts.get(n, 0))
        tiers.append({"height": n, "count": c})
        if c == 0 and min_h < n < max_h:
            gaps.append(n)

    first_board = int(counts.get(1, 0))
    verdict = (f"最高 {max_h} 板，中间 {gaps} 板断层（该高度无股票）"
               if gaps else
               f"最高 {max_h} 板，中间高度无空档")
    if first_board == 0:
        verdict += "；今日无首板（无新增涨停接力）"

    return {
        "status": "ok",
        "max_height": max_h,
        "min_height": min_h,
        "first_board": first_board,
        "total": int(len(cur)),
        "tiers": tiers,
        "gaps": gaps,
        "verdict": verdict,
    }


def continuation_premium(hist: pd.DataFrame, prev_date: str,
                         pct_map: dict) -> dict:
    """
    连板溢价：prev_date 的连板股（≥2板）今日实际涨幅表现。
    pct_map: {纯代码: 今日涨幅%}，由跑批层传入（不在计算层联网）。

    同列中位数和均值，均为前收至今收的涨跌幅，不模拟个人买卖。
    """
    if hist.empty or not pct_map:
        return {"status": "failed", "reason": "缺少涨停归档或今日涨幅数据"}
    prev = hist[(hist["date"] == prev_date) & (hist["limit_times"] >= 2)]
    if prev.empty:
        return {"status": "failed", "reason": f"{prev_date} 无 2 板及以上标的"}

    vals, missing = [], 0
    for code in prev["code"].astype(str):
        v = pct_map.get(code)
        try:
            v = float(v)
        except (TypeError, ValueError):
            v = float("nan")
        if not np.isfinite(v):
            missing += 1
            continue
        vals.append(float(v))
    if not vals:
        return {"status": "failed", "reason": "连板股今日涨幅全部缺失"}

    s = pd.Series(vals, dtype="float64")
    return {
        "status": "ok",
        "prev_date": prev_date,
        "n": int(len(vals)),
        "missing": int(missing),
        "median_pct": float(s.median()),
        "mean_pct": float(s.mean()),
        "win_rate": float((s > 0).mean()),
        "limit_again": int((s >= 9.8).sum()),
        "reason": None,
    }


def profit_effect(mean_pct: float | None, median_pct: float | None,
                  up: int | None, down: int | None) -> dict:
    """
    全市场个股涨跌幅均值、中位数及二者之差。

    这些汇总值不能单独识别权重贡献、收益集中度或投资者实际盈亏。
    """
    if mean_pct is None or median_pct is None:
        return {"status": "failed", "reason": "缺少全市场涨幅均值/中位数"}
    gap = float(mean_pct) - float(median_pct)
    total = (up or 0) + (down or 0)
    verdict = (f"个股涨跌幅均值 {float(mean_pct):+.2f}%，"
               f"中位数 {float(median_pct):+.2f}%，相差 {gap:+.2f} 个百分点")
    return {
        "status": "ok",
        "mean_pct": float(mean_pct),
        "median_pct": float(median_pct),
        "divergence": gap,
        "up": int(up or 0),
        "down": int(down or 0),
        "up_ratio": (float(up / total) if total else None),
        "verdict": verdict,
    }


# ---- 周期阈值：按自身历史分位自适应，而不是写死绝对数字 ----

PHASE_LOOKBACK = 60      # 滚动窗口长度（交易日）
PHASE_MIN_SAMPLES = 20   # 分位法最低样本数；不足则回退经验阈值
PHASE_QUANTILES = (0.80, 0.55, 0.25)   # 分别对应 发酵 / 分歧 / 退潮 三档门槛
PHASE_FALLBACK = (0.21, 0.16, 0.11)    # 归档不足以估分位时的经验阈值

# 只要求当日确有首板；数量本身属于市场状态的一部分。
PHASE_MIN_BASE = 1


def promotion_rate_series(hist: pd.DataFrame,
                          before_date: str | None = None) -> pd.Series:
    """
    重建逐日 1进2 晋级率序列（index = 日期），用于给当日的 r12 定位。

    **只用严格早于 before_date 的交易日**——这是判定基准的方法论底线：
    阈值若包含当日自身的晋级率，等于用今天的结果解释今天的定位，既没有
    前瞻价值，也会让标签自指（当日 r12 必然落在自己的分位区间内）。
    每个有首板归档的交易日均进入分布。
    """
    if hist is None or hist.empty:
        return pd.Series(dtype="float64")

    h = hist.copy()
    h["date"] = h["date"].astype(str)
    if before_date is not None:
        h = h[h["date"] < str(before_date)]
    if h.empty:
        return pd.Series(dtype="float64")

    by_date = {d: g for d, g in h.groupby("date")}
    dates = sorted(by_date)
    vals, idx = [], []
    for i in range(1, len(dates)):
        first_board = by_date[dates[i - 1]]
        first_board = first_board[first_board["limit_times"] == 1]
        base = len(first_board)
        if base < PHASE_MIN_BASE:
            continue
        cur = by_date[dates[i]]
        cur_map = dict(zip(cur["code"].astype(str), cur["limit_times"]))
        promoted = sum(1 for c in first_board["code"].astype(str)
                       if cur_map.get(c, 0) >= 2)
        vals.append(promoted / base)
        idx.append(dates[i])
    if not vals:
        return pd.Series(dtype="float64")
    return pd.Series(vals, index=idx, dtype="float64")


def phase_thresholds(hist: pd.DataFrame, before_date: str | None = None,
                     lookback: int = PHASE_LOOKBACK) -> dict:
    """
    四档阈值：取「自身历史」的分位，而不是拍一组绝对数字。

    为什么必须自适应：旧版硬编码 45/30/15，是用体感拍的、未经分布校准。
    用 2026-08-10~10-09 共 35 个交易日实测：1进2 晋级率均值 15.5%、中位 15.4%、
    最高 36.0%——45% 一次都没出现过，于是「发酵期」永不触发，97% 的日子被判
    退潮或冰点（判定基准与真实分布不同刻度）。分位阈值让四档都能出现，且随
    市场整体强弱自动漂移：市场转强，门槛跟着抬高；转弱则自动降低。

    分位塌陷（q80≈q55）时视为样本退化，回退经验阈值——宁可少信息，
    不要错档位。
    """
    series = promotion_rate_series(hist, before_date)
    n = int(len(series))

    if n >= PHASE_MIN_SAMPLES:
        window = series.iloc[-lookback:]
        q_high, q_mid, q_low = (float(window.quantile(q)) for q in PHASE_QUANTILES)
        if q_high > q_mid > q_low >= 0:
            return {
                "method": "percentile",
                "high": q_high, "mid": q_mid, "low": q_low,
                "samples": int(len(window)),
                "lookback": int(lookback),
                "window_from": str(window.index[0]),
                "window_to": str(window.index[-1]),
                "note": (f"自适应阈值：近 {len(window)} 个交易日 1进2 晋级率分位 "
                         f"p80/p55/p25 = {q_high * 100:.1f}% / {q_mid * 100:.1f}% / "
                         f"{q_low * 100:.1f}%"),
            }

    hi, mid, lo = PHASE_FALLBACK
    return {
        "method": "fallback",
        "high": hi, "mid": mid, "low": lo,
        "samples": n,
        "lookback": int(lookback),
        "window_from": None, "window_to": None,
        "note": (f"当前用于滚动分位的窗口为 {n} 个交易日，尚未达到 "
                 f"{PHASE_MIN_SAMPLES} 日计算条件；现阶段使用经验阈值 "
                 f"{hi * 100:.0f}% / {mid * 100:.0f}% / {lo * 100:.0f}%，"
                 f"达到条件后自动切换为分位阈值"),
    }


def _normalize_thresholds(thresholds: dict | None) -> dict:
    """
    校验外部传入的阈值：必须严格递减且非负，否则回退经验阈值。

    为什么宁可静默回退也不报错：阈值来自上一个环节的分位计算，一旦被传成
    NaN / 逆序，会让所有日子滑进同一个档位而不报错——这正是旧版 45/30/15
    最典型的事故形态（97% 判退潮/冰点却毫无异常提示）。
    """
    if isinstance(thresholds, dict):
        try:
            h = float(thresholds["high"])
            m = float(thresholds["mid"])
            l = float(thresholds["low"])
            if h > m > l >= 0:
                out = dict(thresholds)
                out.update({"high": h, "mid": m, "low": l})
                return out
        except (KeyError, TypeError, ValueError):
            pass
    hi, mid, lo = PHASE_FALLBACK
    return {"method": "fallback", "high": hi, "mid": mid, "low": lo,
            "samples": 0, "lookback": 0, "window_from": None, "window_to": None,
            "note": "未提供有效阈值，沿用经验阈值"}


def classify_phase(r12: float, thresholds: dict | None,
                   prem: float | None = None) -> str:
    """
    连板统计档位的唯一判定函数。

    输入为1进2晋级率与昨日连板样本今日中位涨跌幅；档位不作为预测条件。
    """
    th = _normalize_thresholds(thresholds)
    if r12 >= th["high"] and (prem is None or prem > 0):
        return "发酵期"
    if r12 >= th["mid"]:
        return "分歧期"
    if r12 >= th["low"]:
        return "退潮期"
    return "冰点期"


def _clamp(val: float, lo: float = 0.0, hi: float = 100.0) -> float:
    return float(max(lo, min(hi, val)))


def _safe_float(v) -> float | None:
    try:
        x = float(v)
        return x if np.isfinite(x) else None
    except (TypeError, ValueError):
        return None


def compute_relay_temperature(
    prev_ladder: list[dict],
    today_quotes: dict[str, dict],
    cur_limit_codes: set[str] | None = None,
    prev2_broken_high: list[dict] | None = None,
    *,
    date: str = "",
    prev_date: str = "",
    is_live: bool = False,
) -> dict:
    """
    四维短线接力温度（0~100℃，盘中/盘后同口径，透明可核对）：
      1. 高标换手接力反馈 (35%): 昨日 >=2板 真实换手晋级率（剔除一字板）+ 昨日连板日内承接中位数 (close-open)/open
      2. 亏钱效应/核按钮惩罚 (30%): 昨日涨停/连板大面率（收盘 <= -5% / 跌停 / 冲高回落 >= 7%）
      3. 昨日涨停今日分化度 (25%): 昨日全部涨停今日红盘率、日内收阳率与分化跨度 P75-P25
      4. 断板高标次日反馈 (10%): 前日 >=3板 昨日断板标的今日涨跌幅中位数（退潮先行警报；无样本则权重按比例重分给前 3 维）

    所有输入均为公开行情事实，不预测收益，不构造买卖收益。
    """
    if not prev_ladder or not today_quotes:
        return {"status": "failed", "reason": "缺少昨日涨停池或今日行情数据"}

    cur_set = set(cur_limit_codes or set())
    seen_codes: set[str] = set()
    all_rows: list[dict] = []
    multi_rows: list[dict] = []
    high_rows: list[dict] = []

    for item in prev_ladder:
        code = str(item.get("code") or "").strip().upper().split(".")[0]
        if not code or code in seen_codes:
            continue
        seen_codes.add(code)
        q = today_quotes.get(code)
        if not q:
            continue
        pct = _safe_float(q.get("pct_chg"))
        op = _safe_float(q.get("open"))
        hi = _safe_float(q.get("high"))
        lo = _safe_float(q.get("low"))
        cl = _safe_float(q.get("close") if q.get("close") is not None else q.get("price"))
        ls = str(q.get("limit_status") or "").upper()
        lt = int(item.get("limit_times") or 1)

        if pct is None and cl is None:
            continue

        is_20cm = code.startswith(("30", "68"))
        is_up_limit = bool(
            (code in cur_set)
            or (ls == "U")
            or (pct is not None and pct >= (19.8 if is_20cm else 9.8))
        )
        is_down_limit = bool(
            (ls == "D")
            or (pct is not None and pct <= (-19.8 if is_20cm else -9.8))
        )
        # 一字板判定：全天开高低收近乎重合且涨停（买不到/无真实换手）
        is_one_word = bool(
            is_up_limit
            and op is not None and hi is not None and lo is not None and cl is not None
            and op > 0 and hi > 0 and abs(hi - lo) <= max(0.011, hi * 0.001)
        )
        intraday_ret = ((cl - op) / op * 100.0) if (cl is not None and op is not None and op > 0) else None
        pullback_pct = ((cl / hi - 1.0) * 100.0) if (cl is not None and hi is not None and hi > 0) else None
        is_broken = bool(ls == "Z" or (not is_up_limit and pullback_pct is not None and pullback_pct <= -7.0))
        is_big_loss = bool(
            is_down_limit
            or (pct is not None and pct <= -5.0)
            or (pullback_pct is not None and pullback_pct <= -7.0)
        )

        rec = {
            "code": code,
            "name": str(item.get("name") or q.get("name") or code),
            "prev_boards": lt,
            "pct_chg": pct,
            "intraday_ret": intraday_ret,
            "pullback_pct": pullback_pct,
            "is_up_limit": is_up_limit,
            "is_down_limit": is_down_limit,
            "is_one_word": is_one_word,
            "is_turnover_promoted": bool(is_up_limit and not is_one_word),
            "is_broken": is_broken,
            "is_big_loss": is_big_loss,
        }
        all_rows.append(rec)
        if lt >= 2:
            multi_rows.append(rec)
        if lt >= 3:
            high_rows.append(rec)

    if not all_rows:
        return {"status": "failed", "reason": "昨日涨停股今日行情全部缺失"}

    # ---- 维度 1：高标换手接力反馈 (35%) ----
    multi_total = len(multi_rows)
    multi_promoted = sum(1 for r in multi_rows if r["is_up_limit"])
    one_word_promoted = sum(1 for r in multi_rows if r["is_one_word"])
    turnover_pool = [r for r in multi_rows if not r["is_one_word"]]
    turnover_pool_n = len(turnover_pool)
    turnover_promoted = sum(1 for r in turnover_pool if r["is_turnover_promoted"])
    turnover_promo_rate = (turnover_promoted / turnover_pool_n * 100.0) if turnover_pool_n > 0 else None
    total_multi_promo_rate = (multi_promoted / multi_total * 100.0) if multi_total > 0 else None

    # 3板及以上高标单列（无3板则标明回退至2板+）
    high_tier_rows = high_rows if high_rows else multi_rows
    high_tier_label = "≥3板" if high_rows else "≥2板"
    high_tier_pool = [r for r in high_tier_rows if not r["is_one_word"]]
    high_tier_turnover_promoted = sum(1 for r in high_tier_pool if r["is_turnover_promoted"])
    high_tier_total = len(high_tier_rows)
    high_tier_promoted = sum(1 for r in high_tier_rows if r["is_up_limit"])

    multi_intraday_vals = [r["intraday_ret"] for r in turnover_pool if r["intraday_ret"] is not None]
    if not multi_intraday_vals:
        multi_intraday_vals = [r["intraday_ret"] for r in multi_rows if r["intraday_ret"] is not None]
    multi_pct_vals = [r["pct_chg"] for r in multi_rows if r["pct_chg"] is not None]

    multi_intraday_med = float(pd.Series(multi_intraday_vals).median()) if multi_intraday_vals else None
    multi_pct_med = float(pd.Series(multi_pct_vals).median()) if multi_pct_vals else None

    if multi_total == 0:
        score_high_relay = 22.0
    else:
        if turnover_promo_rate is not None:
            promo_sub = _clamp(turnover_promo_rate / 45.0 * 100.0)
        elif total_multi_promo_rate is not None:
            # 全部是一字顶板，折价处理以防虚高失真
            promo_sub = _clamp(total_multi_promo_rate / 45.0 * 100.0 * 0.7)
        else:
            promo_sub = 30.0
        # 若有日内承接数据则用日内承接（贴合买盘盈亏），否则回退到涨跌幅中位数
        ret_anchor = multi_intraday_med if multi_intraday_med is not None else (multi_pct_med or 0.0)
        intraday_sub = _clamp(50.0 + ret_anchor * 10.0)
        score_high_relay = 0.45 * promo_sub + 0.55 * intraday_sub

    # ---- 维度 2：亏钱效应 / 核按钮惩罚 (30%) ----
    all_n = len(all_rows)
    all_big_loss = sum(1 for r in all_rows if r["is_big_loss"])
    all_big_loss_rate = all_big_loss / all_n * 100.0
    all_limit_down = sum(1 for r in all_rows if r["is_down_limit"])
    all_broken = sum(1 for r in all_rows if r["is_broken"])

    multi_big_loss = sum(1 for r in multi_rows if r["is_big_loss"])
    multi_big_loss_rate = (multi_big_loss / multi_total * 100.0) if multi_total > 0 else all_big_loss_rate
    first_rows = [r for r in all_rows if r["prev_boards"] == 1]
    first_big_loss = sum(1 for r in first_rows if r["is_big_loss"])
    first_big_loss_rate = (first_big_loss / len(first_rows) * 100.0) if first_rows else 0.0

    effective_big_loss_rate = (
        0.6 * multi_big_loss_rate + 0.4 * all_big_loss_rate
        if multi_total > 0 else all_big_loss_rate
    )
    score_loss_control = _clamp(100.0 - effective_big_loss_rate * 2.5)

    # ---- 维度 3：昨日涨停今日分化度与生态覆盖 (25%) ----
    all_pct_s = pd.Series([r["pct_chg"] for r in all_rows if r["pct_chg"] is not None], dtype="float64")
    all_red_rate = float((all_pct_s > 0).mean() * 100.0) if not all_pct_s.empty else 50.0
    all_med_pct = float(all_pct_s.median()) if not all_pct_s.empty else 0.0
    p25 = float(all_pct_s.quantile(0.25)) if len(all_pct_s) >= 2 else all_med_pct
    p75 = float(all_pct_s.quantile(0.75)) if len(all_pct_s) >= 2 else all_med_pct
    iqr_pct = max(0.0, p75 - p25)

    all_intra_s = pd.Series([r["intraday_ret"] for r in all_rows if r["intraday_ret"] is not None], dtype="float64")
    all_intraday_win_rate = float((all_intra_s > 0).mean() * 100.0) if not all_intra_s.empty else all_red_rate
    all_intraday_med = float(all_intra_s.median()) if not all_intra_s.empty else None

    coverage_sub = 0.55 * all_red_rate + 0.45 * all_intraday_win_rate
    divergence_penalty = min(25.0, max(0.0, (iqr_pct - 7.5) * 3.5))
    score_divergence = _clamp(coverage_sub - divergence_penalty)

    if iqr_pct >= 10.0:
        div_label = "剧烈分化"
    elif iqr_pct >= 7.0:
        div_label = "中等分化"
    else:
        div_label = "相对一致"

    # ---- 维度 4：断板高标次日反馈 (10%) ----
    broken_high_vals: list[float] = []
    broken_high_names: list[str] = []
    for item in (prev2_broken_high or []):
        code = str(item.get("code") or "").strip().upper().split(".")[0]
        q = today_quotes.get(code)
        if not q:
            continue
        p = _safe_float(q.get("pct_chg"))
        if p is not None:
            broken_high_vals.append(p)
            broken_high_names.append(str(item.get("name") or code))

    if broken_high_vals:
        broken_high_med = float(pd.Series(broken_high_vals).median())
        score_broken_high = _clamp(55.0 + broken_high_med * 8.0)
        w1, w2, w3, w4 = 0.35, 0.30, 0.25, 0.10
        raw_score = (
            w1 * score_high_relay
            + w2 * score_loss_control
            + w3 * score_divergence
            + w4 * score_broken_high
        )
    else:
        broken_high_med = None
        score_broken_high = None
        # 无断板高标样本时按比例重分配权重，不虚构分数
        w1, w2, w3, w4 = 35 / 90, 30 / 90, 25 / 90, 0.0
        raw_score = w1 * score_high_relay + w2 * score_loss_control + w3 * score_divergence

    # 核按钮风控硬封顶，防止大面积埋人时失真报喜
    cap_reason = None
    if (multi_total >= 3 and multi_big_loss_rate >= 40.0) or all_big_loss_rate >= 35.0:
        if raw_score > 38.0:
            raw_score = 38.0
            cap_reason = "核按钮/大面率过高触发降温封顶(≤38℃)"
    elif multi_total >= 3 and multi_big_loss_rate >= 25.0:
        if raw_score > 52.0:
            raw_score = 52.0
            cap_reason = "昨连板大面率偏高触发警示封顶(≤52℃)"

    score = int(round(_clamp(raw_score)))
    if score >= 75:
        label, tone, phase_name = "主升炽热", "hot", "主升期"
    elif score >= 60:
        label, tone, phase_name = "换手偏暖", "up", "发酵期"
    elif score >= 45:
        label, tone, phase_name = "分化震荡", "warn", "分歧期"
    elif score >= 30:
        label, tone, phase_name = "分歧核人", "down", "退潮期"
    else:
        label, tone, phase_name = "退潮冰点", "down", "冰点期"

    parts = []
    if multi_total > 0:
        intra_str = f"{multi_intraday_med:+.2f}%" if multi_intraday_med is not None else f"{(multi_pct_med or 0):+.2f}%"
        parts.append(
            f"高标换手晋级 {turnover_promoted}/{turnover_pool_n}"
            + (f"（另有 {one_word_promoted} 只一字）" if one_word_promoted else "")
            + f"，昨连板日内承接中位 {intra_str}"
        )
    else:
        parts.append("昨日无 2 板及以上连板高标")
    parts.append(
        f"昨涨停红盘率 {all_red_rate:.0f}%、大面率 {all_big_loss_rate:.0f}%（{div_label} P75-P25={iqr_pct:.1f}%）"
    )
    if broken_high_med is not None:
        parts.append(f"断板高标次日中位 {broken_high_med:+.2f}%（{len(broken_high_vals)} 只）")

    return {
        "status": "ok",
        "is_live": bool(is_live),
        "date": date,
        "prev_date": prev_date,
        "score": score,
        "label": label,
        "tone": tone,
        "phase": phase_name,
        "cap_reason": cap_reason,
        "summary": "；".join(parts),
        "components": {
            "high_relay": {
                "score": round(score_high_relay, 1),
                "weight": round(w1 * 100),
                "multi_total": multi_total,
                "multi_promoted": multi_promoted,
                "one_word_promoted": one_word_promoted,
                "turnover_pool": turnover_pool_n,
                "turnover_promoted": turnover_promoted,
                "turnover_promo_rate": round(turnover_promo_rate, 1) if turnover_promo_rate is not None else None,
                "high_tier_label": high_tier_label,
                "high_tier_total": high_tier_total,
                "high_tier_promoted": high_tier_promoted,
                "high_tier_turnover_promoted": high_tier_turnover_promoted,
                "high_tier_turnover_pool": len(high_tier_pool),
                "multi_intraday_med": round(multi_intraday_med, 2) if multi_intraday_med is not None else None,
                "multi_pct_med": round(multi_pct_med, 2) if multi_pct_med is not None else None,
            },
            "loss_control": {
                "score": round(score_loss_control, 1),
                "weight": round(w2 * 100),
                "all_total": all_n,
                "all_big_loss": all_big_loss,
                "all_big_loss_rate": round(all_big_loss_rate, 1),
                "multi_big_loss": multi_big_loss,
                "multi_big_loss_rate": round(multi_big_loss_rate, 1),
                "first_big_loss": first_big_loss,
                "first_big_loss_rate": round(first_big_loss_rate, 1),
                "limit_down": all_limit_down,
                "broken": all_broken,
                "effective_big_loss_rate": round(effective_big_loss_rate, 1),
            },
            "divergence": {
                "score": round(score_divergence, 1),
                "weight": round(w3 * 100),
                "all_red_rate": round(all_red_rate, 1),
                "all_intraday_win_rate": round(all_intraday_win_rate, 1),
                "all_med_pct": round(all_med_pct, 2),
                "all_intraday_med": round(all_intraday_med, 2) if all_intraday_med is not None else None,
                "p25": round(p25, 2),
                "p75": round(p75, 2),
                "iqr_pct": round(iqr_pct, 1),
                "div_label": div_label,
            },
            "broken_high": {
                "score": round(score_broken_high, 1) if score_broken_high is not None else None,
                "weight": round(w4 * 100),
                "count": len(broken_high_vals),
                "median_pct": round(broken_high_med, 2) if broken_high_med is not None else None,
                "samples": broken_high_names[:5],
            },
        },
        "note": "四维客观盘面温度（高标换手接力35% + 核按钮/大面控制30% + 昨涨停分化覆盖25% + 断板高标次日反馈10%），仅刻画短线生态温度，不构成买卖建议。",
    }


def relay_temperature_from_history(
    hist: pd.DataFrame,
    date: str,
    prev_date: str,
    quote_map: dict[str, dict],
    prev2_date: str | None = None,
) -> dict:
    """从归档 ladder_history + 当日全市场 OHLC 行情计算收盘版四维接力温度。"""
    if hist is None or hist.empty or not prev_date or not quote_map:
        return {"status": "failed", "reason": "缺少归档或当日行情"}
    prev_df = hist[hist["date"] == prev_date].drop_duplicates("code", keep="last")
    if prev_df.empty:
        return {"status": "failed", "reason": f"缺少 {prev_date} 涨停归档"}
    cur_df = hist[hist["date"] == date].drop_duplicates("code", keep="last")
    cur_codes = set(cur_df["code"].astype(str).str.strip().str.upper())

    prev_ladder = prev_df[["code", "name", "limit_times"]].to_dict("records")
    prev_codes = set(prev_df["code"].astype(str).str.strip().str.upper())

    prev2_broken_high: list[dict] = []
    if prev2_date:
        p2_df = hist[(hist["date"] == prev2_date) & (hist["limit_times"] >= 3)].drop_duplicates("code", keep="last")
        if p2_df.empty:
            p2_df = hist[(hist["date"] == prev2_date) & (hist["limit_times"] >= 2)].drop_duplicates("code", keep="last")
        for row in p2_df[["code", "name", "limit_times"]].to_dict("records"):
            c = str(row["code"]).strip().upper()
            if c not in prev_codes:
                prev2_broken_high.append(row)

    return compute_relay_temperature(
        prev_ladder=prev_ladder,
        today_quotes=quote_map,
        cur_limit_codes=cur_codes,
        prev2_broken_high=prev2_broken_high,
        date=date,
        prev_date=prev_date,
        is_live=False,
    )


def cycle_phase(promo: dict, gap: dict, premium: dict,
                thresholds: dict | None = None,
                relay_temp: dict | None = None) -> dict:
    """
    划分短线接力统计档位。
    优先采用四维接力温度（高标换手接力 + 大面核按钮控制 + 昨涨停分化 + 断板高标反馈）；
    仅在缺少 OHLC 行情无法计算四维温度时，才回退到旧版 1进2 分位口径。
    """
    has_gap = bool((gap or {}).get("gaps"))
    if isinstance(relay_temp, dict) and relay_temp.get("status") == "ok":
        phase = str(relay_temp.get("phase") or "分歧期")
        desc = f"接力温度 {relay_temp['score']}℃（{relay_temp['label']}）：{relay_temp['summary']}"
        if has_gap and phase in ("主升期", "发酵期", "分歧期"):
            desc += f"；中间 {gap['gaps']} 板断层"
        rates = (promo or {}).get("rates") or {}
        r12 = float(rates["1进2"]["rate"]) if "1进2" in rates and rates["1进2"].get("base", 0) > 0 else None
        prem = (premium or {}).get("median_pct") if (premium or {}).get("status") == "ok" else None
        return {
            "status": "ok",
            "method": "relay_temperature_v2",
            "phase": phase,
            "score": relay_temp["score"],
            "label": relay_temp["label"],
            "basis": desc,
            "r12": r12,
            "premium_median": prem,
            "thresholds": _normalize_thresholds(thresholds),
            "note": "档位由四维短线接力温度（高标换手/大面率/分化度/断板高标反馈）客观统计得出，不构成买卖建议。",
        }

    r12 = None
    rates = (promo or {}).get("rates") or {}
    if "1进2" in rates and rates["1进2"].get("base", 0) > 0:
        r12 = float(rates["1进2"]["rate"])

    prem = (premium or {}).get("median_pct") if (premium or {}).get("status") == "ok" else None

    if r12 is None:
        return {"status": "insufficient",
                "reason": "缺少1进2记录，无法计算统计档位"}

    th = _normalize_thresholds(thresholds)
    phase = classify_phase(r12, th, prem)
    pct = r12 * 100
    desc = f"首板次日继续涨停比例 {pct:.1f}%"
    if prem is not None:
        desc += f"；昨日连板样本今日中位涨跌幅 {prem:+.2f}%"

    if has_gap and phase in ("发酵期", "分歧期"):
        desc += f"；中间 {gap['gaps']} 板无股票"

    return {
        "status": "ok",
        "method": "r12_fallback",
        "phase": phase,
        "basis": desc,
        "r12": r12,
        "premium_median": prem,
        "thresholds": th,
        "note": "档位是连板样本的统计分组，不构成参与建议；未验证其预测收益的能力。",
    }


def verification_plan(promo: dict, gap: dict, premium: dict,
                      breadth: dict, thresholds: dict | None = None) -> list[dict]:
    """次日收盘数据核对项。只比较观测值，不由阈值推断资金意图或收益。

    保留参数与字段名兼容归档/答卷接口，统计档位放在 phase 明细中。
    """
    plan = []
    rates = (promo or {}).get("rates") or {}

    if "1进2" in rates and rates["1进2"].get("base", 0) > 0:
        cur = rates["1进2"]["rate"] * 100
        plan.append({
            "指标": "首板次日继续涨停比例",
            "今日基准": f"{cur:.1f}%（{rates['1进2']['promoted']}/{rates['1进2']['base']}）",
            "验证条件": f"下一交易日收盘后，与 {cur:.1f}% 比较，并同时列出继续涨停只数和首板样本数。",
            "为什么看它": "记录首板群体的次日表现，每日样本会变化。",
        })

    if (premium or {}).get("status") == "ok":
        p = premium["median_pct"]
        plan.append({
            "指标": "昨日连板股今日中位涨跌幅",
            "今日基准": f"{p:+.2f}%（{premium['n']} 只，上涨占比 {premium['win_rate'] * 100:.0f}%）",
            "验证条件": f"下一交易日收盘后，与 {p:+.2f}% 比较，同列上涨占比、样本数及缺失行情数。",
            "为什么看它": "记录连板样本的收盘涨跌幅，不计算买卖收益。",
        })

    if (gap or {}).get("status") == "ok":
        plan.append({
            "指标": "连板梯队最高高度",
            "今日基准": f"{gap['max_height']} 板"
                         + (f"，中间缺少 {gap['gaps']} 板" if gap.get("gaps") else "，中间高度无空档"),
            "验证条件": f"下一交易日收盘后，与 {gap['max_height']} 板比较高度；另查中间高度是否有空档。高度下降与中间缺档分别记录。",
            "为什么看它": "最高连板数与各高度股票数是两项独立统计。",
        })

    if (breadth or {}).get("status") == "ok":
        plan.append({
            "指标": "全市场上涨家数与中位涨跌幅",
            "今日基准": f"上涨 {breadth['up']} 家 / 下跌 {breadth['down']} 家，中位 {breadth['median_pct']:+.2f}%",
            "验证条件": f"下一交易日收盘后，与上涨 {breadth['up']} 家及中位 {breadth['median_pct']:+.2f}% 分别比较。",
            "为什么看它": "观察上涨覆盖面和中间位置个股的表现是否同时改善。",
        })

    return plan


# ================= 产物读写 =================

def save_derived(payload: dict) -> str:
    _ensure_dir()
    with open(DERIVED_PATH, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    return DERIVED_PATH


def load_derived() -> dict | None:
    if not os.path.exists(DERIVED_PATH):
        return None
    try:
        with open(DERIVED_PATH, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None
