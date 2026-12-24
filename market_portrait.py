# -*- coding: utf-8 -*-
"""市场形象与共识切换派生引擎（纯计算层，不联网、不 import streamlit）。

将全站工具性切片串联为 5 段客观可核对的「市场演化叙事链」：
  1. paradigms               : 前一阶段什么方式最赚钱 + 是否开始钝化（衰减斜率）
  2. consensus_and_blindspots: 行业成交拥挤度（250日分位）+ 行业融资/ETF流向 + 市场盲区异动
  3. environment_deltas      : 环境变量相对前 20 日基线的边际偏离（量能/广度/风格差/推手）
  4. contextual_anchors      : 语境化强弱（相对环境、行业、位置、量价）→ 旧共识松动 / 新共识破冰锚定标的
  5. regime_summary          : 客观市场形象四档定性 + 验证条件核对清单 + 自选池反身性暴露体检

口径纪律（对齐 REVIEW_CONTENT.md）：
  - 缺失数值一律保持 None，不补零；缺某上游模块时写入 `missing` 列表，其余模块照常产出。
  - 所有前瞻/衰减对比严格区分非重叠窗口，基线均不含当日，杜绝前视偏差。
  - 只描述客观统计事实与条件核对，绝不下买卖指令、绝不承诺收益、绝不臆测资金意图。
"""
from __future__ import annotations

import math
import os
from typing import Any

import numpy as np
import pandas as pd

from data_freshness import norm_date
import industry_signal as isig

PORTRAIT_DIR = os.path.join("data", "portrait")
LATEST_PATH = os.path.join(PORTRAIT_DIR, "latest.json")
STYLE_HISTORY_PATH = os.path.join(PORTRAIT_DIR, "style_history.csv")
REGIME_HISTORY_PATH = os.path.join(PORTRAIT_DIR, "regime_history.csv")

DISCLAIMER = (
    "以上市场形象、拥挤度分位、语境强弱与状态归类均基于公开行情、交易所披露与站内归档的客观统计，"
    "仅用于辅助梳理市场结构与验证观察条件，不构成任何投资建议或买卖指令。"
)


def _f(v: Any) -> float | None:
    if v is None or v == "":
        return None
    try:
        x = float(v)
        return x if math.isfinite(x) else None
    except (TypeError, ValueError):
        return None


def _r(v: Any, nd: int = 2) -> float | None:
    x = _f(v)
    return round(x, nd) if x is not None else None


def _med(series: pd.Series) -> float | None:
    s = pd.to_numeric(series, errors="coerce").dropna()
    if s.empty:
        return None
    val = float(s.median())
    return val if math.isfinite(val) else None


def _pos_ratio(series: pd.Series) -> float | None:
    """正收益占比（严格 > 0，分母为非缺失样本数）。"""
    s = pd.to_numeric(series, errors="coerce").dropna()
    if s.empty:
        return None
    return float((s > 0).mean() * 100.0)


def _has_concept(concepts_series: pd.Series, keywords: tuple[str, ...]) -> pd.Series:
    s = concepts_series.fillna("").astype(str)
    mask = pd.Series(False, index=s.index)
    for kw in keywords:
        mask = mask | s.str.contains(kw, regex=False)
    return mask


def _prepare_screener(df: pd.DataFrame | None) -> pd.DataFrame:
    if df is None or df.empty:
        return pd.DataFrame()
    work = df.copy()
    num_cols = [
        "close", "pre_close", "pct_chg", "pct_1", "pct_2", "amount_yi",
        "amplitude", "turnover_rate", "turnover_rate_f", "volume_ratio",
        "pe_ttm", "pb", "dv_ttm", "total_mv_yi", "circ_mv_yi",
        "limit_times", "open_times", "zt_10", "zt_20", "one_word",
        "c_1", "c_2", "c_3", "c_5", "c_10", "c_20", "c_60", "c_120", "c_250",
    ]
    for col in num_cols:
        if col in work.columns:
            work[col] = pd.to_numeric(work[col], errors="coerce")
        else:
            work[col] = np.nan

    for col in ("ts_code", "name", "sw_l1", "sw_l2", "concepts", "limit_status"):
        if col not in work.columns:
            work[col] = ""
        else:
            work[col] = work[col].fillna("").astype(str)

    if "is_st" in work.columns:
        work["is_st_flag"] = pd.to_numeric(work["is_st"], errors="coerce").fillna(0).astype(int) == 1
    else:
        work["is_st_flag"] = work["name"].str.contains("ST", case=False, na=False)

    # 复权累计涨幅（基于 screener 预存前复权历史收盘价 c_N）
    def _ret(num: pd.Series, den: pd.Series) -> pd.Series:
        valid = num.notna() & den.notna() & (den > 0)
        return ((num / den - 1.0) * 100.0).where(valid)

    work["ret_1d"] = work["pct_chg"]
    work["ret_3d"] = _ret(work["close"], work["c_3"])
    work["ret_5d"] = _ret(work["close"], work["c_5"])
    work["ret_10d"] = _ret(work["close"], work["c_10"])
    work["ret_20d"] = _ret(work["close"], work["c_20"])
    work["ret_60d"] = _ret(work["close"], work["c_60"])
    # 严格非重叠前期窗口：避免把近 3/5 日表现混入筛选基准导致前视偏差
    work["ret_prev_7d"] = _ret(work["c_3"], work["c_10"])      # T-10 -> T-3
    work["ret_prev_15d"] = _ret(work["c_5"], work["c_20"])     # T-20 -> T-5
    work["ret_prev_55d"] = _ret(work["c_5"], work["c_60"])     # T-60 -> T-5
    return work


# =====================================================================
# 模块 ①：前一阶段什么方式最赚钱 & 衰减斜率（过去有效认知何时变破绽）
# =====================================================================
def compute_paradigms(
    screener_df: pd.DataFrame | None,
    sentiment_derived: dict[str, Any] | None = None,
    scorecard_perf: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """拆解 7 种市场赚钱范式的阶段表现与衰减斜率。"""
    work = _prepare_screener(screener_df)
    if work.empty:
        return {
            "status": "empty",
            "items": [],
            "dominant": None,
            "decay_warnings": [],
            "rising_shifts": [],
            "market_baseline": {},
        }

    # 剔除 ST 股与停牌无成交样本，保证统计口径干净
    base = work[(~work["is_st_flag"]) & (work["close"].notna()) & (work["amount_yi"].fillna(0) > 0)].copy()
    if base.empty:
        return {"status": "empty", "items": [], "dominant": None, "decay_warnings": [], "rising_shifts": [], "market_baseline": {}}

    mkt_baseline = {
        "sample_count": int(len(base)),
        "ret_1d_med": _r(_med(base["ret_1d"])),
        "ret_3d_med": _r(_med(base["ret_3d"])),
        "ret_5d_med": _r(_med(base["ret_5d"])),
        "ret_10d_med": _r(_med(base["ret_10d"])),
        "ret_20d_med": _r(_med(base["ret_20d"])),
    }

    # 用 T-60 -> T-5 非重叠收益切分「前期趋势强势组」与「前期超跌低位组」
    prev55 = base["ret_prev_55d"].dropna()
    q90_prev55 = float(prev55.quantile(0.90)) if len(prev55) >= 100 else None
    q15_prev55 = float(prev55.quantile(0.15)) if len(prev55) >= 100 else None

    # 7 大范式定义（全部可复算、无主观硬编码）
    cohorts: list[tuple[str, str, str, pd.Series]] = [
        (
            "relay_active",
            "短线涨停接力",
            "近10日涨停≥2次的活跃接力标的，辅以昨日连板溢价与1进2晋级率",
            (base["zt_10"].fillna(0) >= 2) | (base["limit_times"].fillna(0) >= 2),
        ),
        (
            "trend_momentum",
            "趋势主线动量",
            "前期（T-60至T-5）涨幅前10%的趋势股在近期的延续表现",
            (base["ret_prev_55d"] >= q90_prev55) if q90_prev55 is not None else pd.Series(False, index=base.index),
        ),
        (
            "large_weight",
            "大盘权重核心",
            "沪深300成分或总市值≥500亿大盘权重标的",
            _has_concept(base["concepts"], ("HS300_", "大盘股")) | (base["total_mv_yi"].fillna(0) >= 500),
        ),
        (
            "dividend_value",
            "红利低波价值",
            "股息率≥3.5%或红利/低市净率风格标的",
            (base["dv_ttm"].fillna(0) >= 3.5) | _has_concept(base["concepts"], ("红利股", "红利破净股")),
        ),
        (
            "micro_small_cap",
            "小微盘弹性",
            "微盘股概念或总市值≤40亿的非ST小微盘标的",
            _has_concept(base["concepts"], ("微盘股",)) | (base["total_mv_yi"].between(0.1, 40.0)),
        ),
        (
            "inst_growth",
            "机构重仓成长",
            "机构/基金重仓且具备大中盘成长属性的标的",
            _has_concept(base["concepts"], ("机构重仓", "基金重仓"))
            & _has_concept(base["concepts"], ("大盘成长", "中盘成长", "高成长股")),
        ),
        (
            "oversold_rebound",
            "前期超跌修复",
            "前期（T-60至T-5）跌幅最深15%的滞涨/超跌标的近期反馈",
            (base["ret_prev_55d"] <= q15_prev55) if q15_prev55 is not None else pd.Series(False, index=base.index),
        ),
    ]

    # 提取 scorecard 辅助验证（若有）
    sc_strats = (scorecard_perf or {}).get("strategies") or {}
    sent_prem = ((sentiment_derived or {}).get("premium") or {})
    sent_promo = ((sentiment_derived or {}).get("promotion") or {})

    items: list[dict[str, Any]] = []
    for key, label, desc, mask in cohorts:
        sub = base[mask]
        cnt = int(len(sub))
        if cnt < 5:
            continue
        r1 = _med(sub["ret_1d"])
        r3 = _med(sub["ret_3d"])
        r5 = _med(sub["ret_5d"])
        r10 = _med(sub["ret_10d"])
        r20 = _med(sub["ret_20d"])
        r_prev7 = _med(sub["ret_prev_7d"])
        win5 = _pos_ratio(sub["ret_5d"])
        win3 = _pos_ratio(sub["ret_3d"])

        # 衰减斜率：近 3 日日均中位涨幅 - 前 7 日（T-10 -> T-3）日均中位涨幅
        recent_daily = (r3 / 3.0) if r3 is not None else None
        prior_daily = (r_prev7 / 7.0) if r_prev7 is not None else None
        decay_slope = (recent_daily - prior_daily) if (recent_daily is not None and prior_daily is not None) else None

        # 客观阶段归类（仅描述两段斜率几何关系）
        if prior_daily is None or recent_daily is None:
            status_label, tone = "样本不足", "neutral"
        elif prior_daily > 0.15 and decay_slope is not None and decay_slope <= -0.35:
            status_label, tone = "惯性衰减", "warn"
        elif prior_daily > 0.10 and recent_daily > 0.10:
            status_label, tone = "持续占优", "up"
        elif prior_daily <= 0.0 and recent_daily >= 0.25:
            status_label, tone = "低位修复", "accent"
        elif recent_daily < -0.25:
            status_label, tone = "持续承压", "down"
        else:
            status_label, tone = "震荡分化", "neutral"

        extra: dict[str, Any] = {}
        if key == "relay_active":
            extra["prev_board_premium_med"] = _r(sent_prem.get("median"))
            extra["promo_1_to_2_pct"] = _r(((sent_promo.get("by_height") or {}).get("1") or {}).get("rate"))
        elif key == "trend_momentum" and isinstance(sc_strats.get("rps"), dict):
            h5 = (sc_strats["rps"].get("horizons") or {}).get("5") or {}
            extra["scorecard_rps_t5_alpha"] = _r(h5.get("alpha_median"))

        items.append({
            "key": key,
            "label": label,
            "description": desc,
            "sample_count": cnt,
            "ret_1d_med": _r(r1),
            "ret_3d_med": _r(r3),
            "ret_5d_med": _r(r5),
            "ret_10d_med": _r(r10),
            "ret_20d_med": _r(r20),
            "ret_prev_7d_med": _r(r_prev7),
            "pos_ratio_3d": _r(win3, 1),
            "pos_ratio_5d": _r(win5, 1),
            "recent_daily_rate": _r(recent_daily, 3),
            "prior_daily_rate": _r(prior_daily, 3),
            "decay_slope": _r(decay_slope, 3),
            "status_label": status_label,
            "tone": tone,
            "extra": extra,
        })

    # 按近 10 日中位涨幅排序（回答“前一阶段什么方式最赚钱”）
    items.sort(key=lambda x: x["ret_10d_med"] if x["ret_10d_med"] is not None else -999.0, reverse=True)
    dominant = items[0] if items else None
    decay_warnings = [it for it in items if it["status_label"] == "惯性衰减"]
    rising_shifts = [it for it in items if it["status_label"] == "低位修复"]

    return {
        "status": "ok" if items else "empty",
        "items": items,
        "dominant": dominant,
        "decay_warnings": decay_warnings,
        "rising_shifts": rising_shifts,
        "market_baseline": mkt_baseline,
    }


# =====================================================================
# 模块 ②：共识拥挤度 × 盲区地图（行业 250 日成交占比分位 + 融资 + 行业ETF）
# =====================================================================
def compute_consensus_and_blindspots(
    industry_hist: pd.DataFrame | None,
    etf_flows_raw: dict[str, Any] | None = None,
    sector_etf_raw: dict[str, Any] | None = None,
    sector_rotation: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """量化市场共识拥挤度与冷门盲区异动。"""
    if industry_hist is None or industry_hist.empty:
        return {
            "status": "empty",
            "date": "",
            "concentration": {},
            "crowded_consensus": [],
            "blindspots": [],
            "margin_changes": {"top_increase": [], "top_decrease": [], "date": ""},
            "sector_etf_summary": {},
            "rotation_persistence": {},
        }

    valid_dates = isig.section_valid_dates(industry_hist)
    if len(valid_dates) < isig.MIN_TRADE_DAYS:
        return {
            "status": "insufficient",
            "date": valid_dates[-1] if valid_dates else "",
            "reason": f"行业历史完整截面仅 {len(valid_dates)} 天，不足 {isig.MIN_TRADE_DAYS} 天",
            "concentration": {},
            "crowded_consensus": [],
            "blindspots": [],
            "margin_changes": {"top_increase": [], "top_decrease": [], "date": ""},
            "sector_etf_summary": {},
            "rotation_persistence": {},
        }

    valid_set = set(valid_dates)
    sub = isig._with_shares(industry_hist[industry_hist["date"].isin(valid_set)])
    latest_date = valid_dates[-1]
    win_250 = valid_dates[-min(250, len(valid_dates)):]
    win_20 = valid_dates[-min(20, len(valid_dates)):]
    win_250_set = set(win_250)

    # 1. 计算市场成交额集中度 CR5 / CR10 及 250 日历史分位
    sub_250 = sub[sub["date"].isin(win_250_set)]
    cr5_by_day: list[tuple[str, float]] = []
    cr10_by_day: list[tuple[str, float]] = []
    for d, grp in sub_250.groupby("date"):
        s_sorted = grp["amt_share"].dropna().sort_values(ascending=False)
        if len(s_sorted) >= 10:
            cr5_by_day.append((str(d), float(s_sorted.iloc[:5].sum())))
            cr10_by_day.append((str(d), float(s_sorted.iloc[:10].sum())))
    cr5_by_day.sort(key=lambda x: x[0])
    cr10_by_day.sort(key=lambda x: x[0])

    cr5_vals = [v for _, v in cr5_by_day]
    cr10_vals = [v for _, v in cr10_by_day]
    cur_cr5 = cr5_vals[-1] if cr5_vals else None
    cur_cr10 = cr10_vals[-1] if cr10_vals else None
    cr5_pct = isig.percentile_rank(cr5_vals, cur_cr5) if cur_cr5 is not None else None
    cr10_pct = isig.percentile_rank(cr10_vals, cur_cr10) if cur_cr10 is not None else None

    concentration = {
        "cr5_amt_share": _r(cur_cr5, 2),
        "cr5_pct_250": _r(cr5_pct, 1),
        "cr10_amt_share": _r(cur_cr10, 2),
        "cr10_pct_250": _r(cr10_pct, 1),
        "window_days": len(cr5_vals),
    }

    # 2. 逐申万二级行业计算拥挤度指标与盲区唤醒指标
    rows: list[dict[str, Any]] = []
    for code, grp in sub_250.groupby("code"):
        g = grp.sort_values("date")
        if g.empty or str(g.iloc[-1]["date"]) != latest_date:
            continue
        last = g.iloc[-1]
        closes = pd.to_numeric(g["close"], errors="coerce").dropna()
        if closes.empty:
            continue
        cur_close = float(closes.iloc[-1])

        def _cum_ret(n: int) -> float | None:
            if len(closes) <= n:
                return None
            base_c = float(closes.iloc[-1 - n])
            return ((cur_close / base_c) - 1.0) * 100.0 if base_c > 0 else None

        r5 = _cum_ret(5)
        r20 = _cum_ret(20)
        r60 = _cum_ret(60)
        ma20 = float(closes.tail(20).mean()) if len(closes) >= 20 else None
        ma20_bias = ((cur_close / ma20 - 1.0) * 100.0) if (ma20 and ma20 > 0) else None

        amt_pct_250 = isig.percentile_rank(g["amt_share"], last["amt_share"])
        g20 = g[g["date"].isin(set(win_20))]
        amt_pct_20 = isig.percentile_rank(g20["amt_share"], last["amt_share"]) if not g20.empty else None
        mv_pct_250 = isig.percentile_rank(g["mv_share"], last["mv_share"])

        # 近 5 日平均成交占比相对前 20 日均值的放大倍数
        amt_s = pd.to_numeric(g["amt_share"], errors="coerce").dropna()
        amt_5d_avg = float(amt_s.tail(5).mean()) if len(amt_s) >= 5 else None
        amt_prev20_avg = float(amt_s.iloc[:-5].tail(20).mean()) if len(amt_s) >= 15 else None
        amt_wake_ratio = (amt_5d_avg / amt_prev20_avg) if (amt_5d_avg is not None and amt_prev20_avg and amt_prev20_avg > 0) else None

        rows.append({
            "code": str(code),
            "name": str(last["name"]),
            "l1_name": str(last.get("l1_name") or ""),
            "pct_chg": _r(last["pct_chg"]),
            "amount_yi": _r(last["amount_yi"]),
            "amt_share": _r(last["amt_share"], 2),
            "amt_pct_250": _r(amt_pct_250, 1),
            "amt_pct_20": _r(amt_pct_20, 1),
            "mv_share": _r(last["mv_share"], 2),
            "mv_pct_250": _r(mv_pct_250, 1),
            "ret_5d": _r(r5),
            "ret_20d": _r(r20),
            "ret_60d": _r(r60),
            "ma20_bias": _r(ma20_bias),
            "amt_wake_ratio": _r(amt_wake_ratio, 2),
        })

    if not rows:
        return {
            "status": "empty",
            "date": latest_date,
            "concentration": concentration,
            "crowded_consensus": [],
            "blindspots": [],
            "margin_changes": {"top_increase": [], "top_decrease": [], "date": ""},
            "sector_etf_summary": {},
            "rotation_persistence": {},
        }

    df_ind = pd.DataFrame(rows)
    med_r5 = _med(df_ind["ret_5d"]) or 0.0
    med_r20 = _med(df_ind["ret_20d"]) or 0.0
    med_r60 = _med(df_ind["ret_60d"]) or 0.0
    med_amt_share = _med(df_ind["amt_share"]) or 0.8

    # 高拥挤共识清单：成交占比 250 日分位 >= 75 且 (20日跑赢中位数 或 明显正乖离)，
    # 同时排除绝对成交体量过小且长期滞涨的冷门方向（避免盲区初醒被误判为拥挤）
    crowded_mask = (
        (df_ind["amt_pct_250"].fillna(0) >= 75.0)
        & (
            (df_ind["ret_20d"].fillna(-999) > med_r20)
            | (
                (df_ind["ma20_bias"].fillna(-999) >= 2.5)
                & (df_ind["amt_share"].fillna(0) >= med_amt_share * 1.5)
            )
        )
    )
    crowded_df = df_ind[crowded_mask].copy()
    if not crowded_df.empty:
        crowded_df["_score"] = (
            crowded_df["amt_pct_250"].fillna(0) * 0.50
            + crowded_df["ret_20d"].rank(pct=True).fillna(0.5) * 30.0
            + crowded_df["ma20_bias"].rank(pct=True).fillna(0.5) * 20.0
        )
        crowded_df = crowded_df.sort_values(["_score", "amt_share"], ascending=[False, False]).head(8)
    crowded_list = [
        {k: v for k, v in rec.items() if k != "_score"}
        for rec in crowded_df.to_dict("records")
    ]

    # 盲区异动清单：250 日成交分位 <= 55（不拥挤）且 (市值占比分位 <= 45 或 60日涨幅 <= 中位数)，
    # 且近期有边际起色（20日成交分位 >= 60 或 5日成交放大 >= 1.15x 或 5日超额 >= +1%）
    blind_mask = (
        (df_ind["amt_pct_250"].fillna(100) <= 55.0)
        & (
            (df_ind["mv_pct_250"].fillna(100) <= 45.0)
            | (df_ind["ret_60d"].fillna(999) <= med_r60)
        )
        & (
            (df_ind["amt_pct_20"].fillna(0) >= 60.0)
            | (df_ind["amt_wake_ratio"].fillna(0) >= 1.15)
            | (df_ind["ret_5d"].fillna(-999) >= med_r5 + 1.0)
        )
    )
    blind_df = df_ind[blind_mask].copy()
    if not blind_df.empty:
        blind_df["_score"] = (
            (100.0 - blind_df["amt_pct_250"].fillna(50)) * 0.35
            + blind_df["amt_pct_20"].fillna(50) * 0.35
            + blind_df["ret_5d"].rank(pct=True).fillna(0.5) * 30.0
        )
        blind_df = blind_df.sort_values("_score", ascending=False).head(8)
    blind_list = [
        {k: v for k, v in rec.items() if k != "_score"}
        for rec in blind_df.to_dict("records")
    ]

    # 3. 行业级融资余额 5日变动（复用 etf_flows.json 内已归档的 margin 字段）
    margin_changes = _compute_industry_margin_changes(etf_flows_raw)

    # 4. 行业 ETF 份额 5日申赎摘要（复用 sector_etf_flows.json）
    sector_etf_summary = (sector_etf_raw or {}).get("summary") or {}

    # 5. 主线概念 10日重合度（复用 sector_rotation/analysis.json）
    rot = sector_rotation or {}
    rotation_persistence = {
        "date": str(rot.get("date") or ""),
        "overlap_count": rot.get("overlap_count"),
        "overlap_denominator": rot.get("overlap_denominator"),
        "verdict_label": (rot.get("verdict") or {}).get("label"),
        "top_concepts": [
            {
                "name": str(it.get("name") or ""),
                "pct_10d": _r(it.get("pct_10d") if it.get("pct_10d") is not None else it.get("window_pct")),
                "pct_chg": _r(it.get("pct_chg")),
            }
            for it in (rot.get("top") or [])[:6]
        ],
    }

    return {
        "status": "ok",
        "date": latest_date,
        "industry_count": len(rows),
        "medians": {"ret_5d": _r(med_r5), "ret_20d": _r(med_r20), "ret_60d": _r(med_r60)},
        "concentration": concentration,
        "crowded_consensus": crowded_list,
        "blindspots": blind_list,
        "margin_changes": margin_changes,
        "sector_etf_summary": {
            "date": sector_etf_summary.get("date") or "",
            "top_inflow_5d": (sector_etf_summary.get("top_inflow_5d") or [])[:5],
            "top_outflow_5d": (sector_etf_summary.get("top_outflow_5d") or [])[:5],
            "by_style": sector_etf_summary.get("by_style") or [],
        },
        "rotation_persistence": rotation_persistence,
    }


def _compute_industry_margin_changes(etf_flows_raw: dict[str, Any] | None) -> dict[str, Any]:
    rows = (etf_flows_raw or {}).get("margin") or []
    if not rows:
        return {"date": "", "window_days": 0, "top_increase": [], "top_decrease": []}
    df = pd.DataFrame(rows)
    if df.empty or not {"date", "industry", "balance_yi"} <= set(df.columns):
        return {"date": "", "window_days": 0, "top_increase": [], "top_decrease": []}
    df["date"] = df["date"].map(norm_date)
    df["balance_yi"] = pd.to_numeric(df["balance_yi"], errors="coerce")
    df = df[(df["date"] != "") & df["balance_yi"].notna() & (df["industry"] != "未分类")]
    dates = sorted(df["date"].unique().tolist())
    if len(dates) < 2:
        return {"date": dates[-1] if dates else "", "window_days": 0, "top_increase": [], "top_decrease": []}
    end_d = dates[-1]
    lookback = min(5, len(dates) - 1)
    start_d = dates[-1 - lookback]
    a = df[df["date"] == start_d].set_index("industry")["balance_yi"]
    b = df[df["date"] == end_d].set_index("industry")["balance_yi"]
    common = a.index.intersection(b.index)
    items = []
    for ind in common:
        v0, v1 = float(a.loc[ind]), float(b.loc[ind])
        diff = v1 - v0
        pct = (diff / v0 * 100.0) if v0 > 0 else None
        items.append({
            "industry": str(ind),
            "balance_yi": round(v1, 2),
            "change_yi": round(diff, 2),
            "change_pct": _r(pct, 2),
        })
    items.sort(key=lambda x: x["change_yi"], reverse=True)
    return {
        "date": end_d,
        "base_date": start_d,
        "window_days": lookback,
        "top_increase": [x for x in items if x["change_yi"] > 0][:6],
        "top_decrease": sorted([x for x in items if x["change_yi"] < 0], key=lambda x: x["change_yi"])[:6],
    }


# =====================================================================
# 模块 ③：环境边际变化雷达（Delta-first：相对前 20 日基线的显著偏离）
# =====================================================================
def compute_environment_deltas(
    market_sent_df: pd.DataFrame | None = None,
    index_hist_df: pd.DataFrame | None = None,
    margin_hist_df: pd.DataFrame | None = None,
    sentiment_derived: dict[str, Any] | None = None,
    futures_raw: dict[str, Any] | None = None,
    lhb_latest: dict[str, Any] | None = None,
    sector_rotation: dict[str, Any] | None = None,
    style_latest: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """提取相对前 20 个交易日基线发生显著偏离的环境变量。"""
    deltas: list[dict[str, Any]] = []

    # 1. 两市成交额与涨跌广度（market_sentiment.csv）
    if market_sent_df is not None and not market_sent_df.empty:
        ms = market_sent_df.copy()
        ms["date"] = ms["date"].map(norm_date)
        ms = ms[ms["date"] != ""].drop_duplicates("date", keep="last").sort_values("date").reset_index(drop=True)
        for col in ("up_count", "down_count", "total_amount_yi"):
            if col in ms.columns:
                ms[col] = pd.to_numeric(ms[col], errors="coerce")
        if len(ms) >= 2:
            last = ms.iloc[-1]
            prev20 = ms.iloc[:-1].tail(20)
            amt_now = _f(last.get("total_amount_yi"))
            amt_base = float(prev20["total_amount_yi"].mean()) if prev20["total_amount_yi"].notna().any() else None
            if amt_now is not None and amt_base and amt_base > 0:
                ratio = amt_now / amt_base
                sig = ratio >= 1.15 or ratio <= 0.85
                direction = "放量" if ratio >= 1.12 else ("缩量" if ratio <= 0.88 else "平量")
                deltas.append({
                    "key": "turnover_ratio",
                    "label": "两市成交额",
                    "date": str(last["date"]),
                    "current": round(amt_now, 0),
                    "unit": "亿元",
                    "baseline_20d": round(amt_base, 0),
                    "delta_value": round(ratio, 2),
                    "delta_text": f"为前20日均值的 {ratio:.2f}x（{direction}）",
                    "direction": "up" if ratio >= 1.12 else ("down" if ratio <= 0.88 else "flat"),
                    "is_significant": sig,
                })

            up_n, dn_n = _f(last.get("up_count")), _f(last.get("down_count"))
            if up_n is not None and dn_n is not None and (up_n + dn_n) > 0:
                up_ratio = up_n / (up_n + dn_n) * 100.0
                prev_up = (
                    prev20["up_count"] / (prev20["up_count"] + prev20["down_count"]).replace(0, np.nan) * 100.0
                ).dropna()
                up_base = float(prev_up.mean()) if len(prev_up) else None
                diff = (up_ratio - up_base) if up_base is not None else None
                deltas.append({
                    "key": "breadth_up_ratio",
                    "label": "全市场上涨占比",
                    "date": str(last["date"]),
                    "current": round(up_ratio, 1),
                    "unit": "%",
                    "baseline_20d": _r(up_base, 1),
                    "delta_value": _r(diff, 1),
                    "delta_text": f"较前20日均值 {diff:+.1f} pct" if diff is not None else f"当前 {up_ratio:.1f}%",
                    "direction": "up" if (diff is not None and diff >= 12) else ("down" if (diff is not None and diff <= -12) else "flat"),
                    "is_significant": bool(diff is not None and abs(diff) >= 15.0),
                })

    # 2. 大小盘风格剪刀差（中证1000 vs 中证500，index_history.csv）
    if index_hist_df is not None and not index_hist_df.empty and "spread" in index_hist_df.columns:
        ih = index_hist_df.copy()
        ih["date"] = ih["date"].map(norm_date)
        ih["spread"] = pd.to_numeric(ih["spread"], errors="coerce")
        ih = ih[(ih["date"] != "") & ih["spread"].notna()].sort_values("date").reset_index(drop=True)
        if len(ih) >= 6:
            cur_sp = float(ih.iloc[-1]["spread"])
            prev5_sp = float(ih.iloc[-6]["spread"])
            chg_bp = (cur_sp - prev5_sp) * 100.0  # 百分点近似
            deltas.append({
                "key": "size_spread_1000_500",
                "label": "小盘/中盘剪刀差 (1000 vs 500)",
                "date": str(ih.iloc[-1]["date"]),
                "current": round(cur_sp * 100.0, 2),
                "unit": "%",
                "baseline_20d": round(prev5_sp * 100.0, 2),
                "delta_value": round(chg_bp, 2),
                "delta_text": f"近5日变化 {chg_bp:+.2f} pct（{'偏向小盘' if chg_bp > 0.4 else '偏向中大盘' if chg_bp < -0.4 else '相对均衡'}）",
                "direction": "up" if chg_bp > 0.4 else ("down" if chg_bp < -0.4 else "flat"),
                "is_significant": abs(chg_bp) >= 1.0,
            })

    # 3. 均幅 - 中位数差（反映头部/权重与普涨的分化，sentiment/derived.json）
    br = (sentiment_derived or {}).get("breadth") or {}
    spread_mm = _f(br.get("spread"))
    if spread_mm is not None:
        deltas.append({
            "key": "mean_median_spread",
            "label": "个股均幅 − 中位数差",
            "date": norm_date((sentiment_derived or {}).get("date")),
            "current": round(spread_mm, 2),
            "unit": "pct",
            "baseline_20d": _r(br.get("avg_spread_20d")),
            "delta_value": round(spread_mm, 2),
            "delta_text": (
                f"均幅高于中位数 {spread_mm:+.2f} pct（尾部大涨拉升均值）" if spread_mm >= 0.35
                else f"均幅低于中位数 {spread_mm:+.2f} pct（局部大跌拖累均值）" if spread_mm <= -0.35
                else f"均幅与中位数差 {spread_mm:+.2f} pct（分布相对对称）"
            ),
            "direction": "up" if spread_mm >= 0.35 else ("down" if spread_mm <= -0.35 else "flat"),
            "is_significant": abs(spread_mm) >= 0.45,
        })

    # 4. 两市融资余额 5 日净变化（funding/margin_history.csv）
    if margin_hist_df is not None and not margin_hist_df.empty and "balance_yi" in margin_hist_df.columns:
        mg = margin_hist_df.copy()
        mg["date"] = mg["date"].map(norm_date)
        mg["balance_yi"] = pd.to_numeric(mg["balance_yi"], errors="coerce")
        mg = mg[(mg["date"] != "") & mg["balance_yi"].notna()].sort_values("date").reset_index(drop=True)
        if len(mg) >= 6:
            cur_m = float(mg.iloc[-1]["balance_yi"])
            prev5_m = float(mg.iloc[-6]["balance_yi"])
            diff_m = cur_m - prev5_m
            deltas.append({
                "key": "margin_5d_delta",
                "label": "两市融资余额（5日变化）",
                "date": str(mg.iloc[-1]["date"]),
                "current": round(cur_m, 1),
                "unit": "亿元",
                "baseline_20d": round(prev5_m, 1),
                "delta_value": round(diff_m, 1),
                "delta_text": f"近5日净{'增加' if diff_m >= 0 else '减少'} {abs(diff_m):.1f} 亿元",
                "direction": "up" if diff_m >= 50 else ("down" if diff_m <= -50 else "flat"),
                "is_significant": abs(diff_m) >= 120.0,
            })

    # 5. IM 期指贴水观察（observatory/futures.json）
    if isinstance(futures_raw, dict):
        im_basis = _extract_im_basis(futures_raw)
        if im_basis is not None:
            ann = im_basis.get("annualized_pct")
            deltas.append({
                "key": "im_futures_basis",
                "label": "中证1000期指(IM)年化基差",
                "date": str(im_basis.get("date") or ""),
                "current": _r(ann, 2),
                "unit": "%",
                "baseline_20d": None,
                "delta_value": _r(ann, 2),
                "delta_text": f"年化基差 {ann:+.2f}%（{'贴水偏深' if ann <= -10 else '温和贴水' if ann < 0 else '升水'}）",
                "direction": "down" if ann <= -10 else ("up" if ann > 0 else "flat"),
                "is_significant": ann <= -10.0 or ann >= 2.0,
            })

    # 6. 主线概念重合度（sector_rotation/analysis.json）
    if isinstance(sector_rotation, dict) and sector_rotation.get("overlap_count") is not None:
        ov = int(sector_rotation["overlap_count"])
        den = int(sector_rotation.get("overlap_denominator") or 10)
        deltas.append({
            "key": "theme_overlap",
            "label": "近10日强势概念跨日重合度",
            "date": norm_date(sector_rotation.get("date")),
            "current": ov,
            "unit": f"/{den}",
            "baseline_20d": None,
            "delta_value": ov,
            "delta_text": f"重合 {ov}/{den}（{'主线延续性高' if ov >= 7 else '轮动偏快' if ov <= 4 else '温和换挡'}）",
            "direction": "up" if ov >= 7 else ("down" if ov <= 4 else "flat"),
            "is_significant": ov <= 4 or ov >= 8,
        })

    # 7. 龙虎榜公开席位推手（portrait/lhb_actors_latest.json）
    if isinstance(lhb_latest, dict) and lhb_latest.get("status") == "ok":
        actors = ((lhb_latest.get("latest") or {}).get("actors") or {})
        inst_net = _f((actors.get("institution") or {}).get("net_yi"))
        nb_net = _f((actors.get("northbound") or {}).get("net_yi"))
        base_inst = _f((lhb_latest.get("baseline_20d") or {}).get("inst_avg_net_yi"))
        w5_inst = _f(((lhb_latest.get("windows") or {}).get("5d") or {}).get("inst_net_yi"))
        if inst_net is not None:
            diff_b = (inst_net - base_inst) if base_inst is not None else None
            deltas.append({
                "key": "lhb_institution_net",
                "label": "龙虎榜「机构专用」净买卖",
                "date": str(lhb_latest.get("date") or ""),
                "current": round(inst_net, 2),
                "unit": "亿元",
                "baseline_20d": _r(base_inst, 2),
                "delta_value": _r(diff_b, 2),
                "delta_text": (
                    f"当日 {inst_net:+.2f} 亿"
                    + (f"（近5日累计 {w5_inst:+.2f} 亿）" if w5_inst is not None else "")
                    + (f"，沪深股通席位 {nb_net:+.2f} 亿" if nb_net is not None else "")
                ),
                "direction": "up" if inst_net >= 3.0 else ("down" if inst_net <= -3.0 else "flat"),
                "is_significant": abs(inst_net) >= 8.0 or (diff_b is not None and abs(diff_b) >= 6.0),
            })

    # 8. 风格与抱团拥挤度边际（style_latest.json）
    if isinstance(style_latest, dict) and style_latest.get("status") == "ok":
        hc = style_latest.get("huddle_crowding") or {}
        t50 = _f(hc.get("top50_amt_share"))
        t50_pct = _f(hc.get("top50_pct_rank"))
        if t50 is not None:
            deltas.append({
                "key": "top50_huddle_share",
                "label": "核心抱团成交占比 (Top50)",
                "date": str(hc.get("date") or style_latest.get("date") or ""),
                "current": round(t50, 2),
                "unit": "%",
                "baseline_20d": None,
                "delta_value": _r(t50_pct, 1),
                "delta_text": (
                    f"Top50 占全市场成交 {t50:.2f}%（近{hc.get('window_days', 0)}日 {t50_pct:.0f}% 分位）"
                    if t50_pct is not None else f"Top50 占全市场成交 {t50:.2f}%"
                ),
                "direction": "up" if (t50_pct is not None and t50_pct >= 75) else ("down" if (t50_pct is not None and t50_pct <= 25) else "flat"),
                "is_significant": bool(t50_pct is not None and (t50_pct >= 80 or t50_pct <= 20)),
            })

        ax_map = {a["key"]: a for a in (style_latest.get("style_axes") or []) if isinstance(a, dict)}
        mr_ax = ax_map.get("momentum_reversal_axis")
        if mr_ax and _f(mr_ax.get("ret_5d")) is not None:
            r5_mr = float(mr_ax["ret_5d"])
            deltas.append({
                "key": "momentum_vs_reversal_5d",
                "label": "动量 vs 反转超跌（5日剪刀差）",
                "date": str(style_latest.get("date") or ""),
                "current": round(r5_mr, 2),
                "unit": "%",
                "baseline_20d": _r(mr_ax.get("ret_20d"), 2),
                "delta_value": round(r5_mr, 2),
                "delta_text": f"近5日 {r5_mr:+.2f}%（{mr_ax.get('leaning')} · {mr_ax.get('momentum_tag')}）",
                "direction": "up" if r5_mr >= 1.5 else ("down" if r5_mr <= -1.5 else "flat"),
                "is_significant": abs(r5_mr) >= 2.5 or ("回摆" in str(mr_ax.get("momentum_tag") or "")),
            })

    significant = [d for d in deltas if d.get("is_significant")]
    return {
        "status": "ok" if deltas else "empty",
        "items": deltas,
        "significant_count": len(significant),
        "significant_keys": [d["key"] for d in significant],
    }


def _extract_im_basis(futures_raw: dict[str, Any]) -> dict[str, Any] | None:
    """兼容 observatory/futures.json 多种嵌套结构，提取 IM 主力或次季年化基差。"""
    candidates: list[dict[str, Any]] = []
    for k in ("rows", "contracts", "items", "series"):
        v = futures_raw.get(k)
        if isinstance(v, list):
            candidates.extend(x for x in v if isinstance(x, dict))
    if isinstance(futures_raw.get("latest"), dict):
        for v in futures_raw["latest"].values():
            if isinstance(v, dict):
                candidates.append(v)
            elif isinstance(v, list):
                candidates.extend(x for x in v if isinstance(x, dict))
    for item in candidates:
        sym = str(item.get("symbol") or item.get("contract") or item.get("index") or item.get("code") or "").upper()
        if "IM" not in sym and "中证1000" not in sym:
            continue
        ann = _f(item.get("annualized_basis_pct") if item.get("annualized_basis_pct") is not None else item.get("annualized_pct"))
        if ann is not None:
            return {"annualized_pct": ann, "date": norm_date(item.get("date") or futures_raw.get("date"))}
    return None


# =====================================================================
# 模块 ④：语境化强弱 & 核心锚定标的（该强不强 / 该弱不弱）
# =====================================================================
def compute_contextual_anchors(
    screener_df: pd.DataFrame | None,
    crowded_industries: list[str] | None = None,
    blindspot_industries: list[str] | None = None,
    abnormal_events: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """基于环境、行业、位置与量价语境，识别旧共识松动与新共识破冰锚定标的。"""
    work = _prepare_screener(screener_df)
    if work.empty:
        return {"status": "empty", "market_median_pct": None, "falsification_anchors": [], "icebreaker_anchors": []}

    base = work[(~work["is_st_flag"]) & (work["close"].notna()) & (work["amount_yi"].fillna(0) > 0)].copy()
    if base.empty:
        return {"status": "empty", "market_median_pct": None, "falsification_anchors": [], "icebreaker_anchors": []}

    mkt_med = _med(base["ret_1d"])
    if mkt_med is None:
        return {"status": "empty", "market_median_pct": None, "falsification_anchors": [], "icebreaker_anchors": []}

    # 同日同源计算各申万二级行业中位涨幅，作为个股相对行业基准
    ind_med_map = base.groupby("sw_l2")["ret_1d"].median().to_dict()
    crowded_set = set(crowded_industries or [])
    blind_set = set(blindspot_industries or [])

    # 异动监管压力标的集合
    abn_codes: set[str] = set()
    if isinstance(abnormal_events, dict):
        for key in ("events", "stocks", "items", "near", "triggered"):
            val = abnormal_events.get(key)
            if isinstance(val, list):
                for it in val:
                    if isinstance(it, dict):
                        c = str(it.get("ts_code") or it.get("code") or "").strip()
                        if c:
                            abn_codes.add(c.split(".")[0])

    # 只从具备市场关注度的核心候选池筛选锚定标的（避免微盘冷门噪音）
    cand = base[
        (base["amount_yi"].fillna(0) >= 8.0)
        | (base["limit_times"].fillna(0) >= 2)
        | (base["zt_10"].fillna(0) >= 2)
        | (base["limit_status"] == "Z")
    ].copy()

    falsification: list[dict[str, Any]] = []
    icebreakers: list[dict[str, Any]] = []

    for rec in cand.to_dict("records"):
        code = str(rec["ts_code"])
        bare = code.split(".")[0]
        name = str(rec["name"])
        sw_l2 = str(rec["sw_l2"] or "未分类")
        pct = _f(rec["ret_1d"])
        amt = _f(rec["amount_yi"]) or 0.0
        vol_r = _f(rec["volume_ratio"])
        r20 = _f(rec["ret_20d"])
        r60 = _f(rec["ret_60d"])
        zt10 = int(_f(rec["zt_10"]) or 0)
        lt = int(_f(rec["limit_times"]) or 0)
        lim_st = str(rec["limit_status"] or "")
        if pct is None:
            continue

        ind_med = _f(ind_med_map.get(sw_l2))
        env_alpha = pct - mkt_med
        sec_alpha = (pct - ind_med) if ind_med is not None else env_alpha
        in_crowded = sw_l2 in crowded_set
        in_blind = sw_l2 in blind_set
        in_abn = bare in abn_codes

        if (r20 is not None and r20 >= 25.0) or lt >= 3 or zt10 >= 3:
            pos_tag = "高位拥挤"
        elif r20 is not None and r20 >= 10.0:
            pos_tag = "中位偏强"
        elif (r20 is not None and r20 <= -10.0) or (r60 is not None and r60 <= -15.0):
            pos_tag = "低位区间"
        else:
            pos_tag = "震荡中枢"

        # A. 旧共识松动 / 该强不强（Falsification）
        high_consensus = in_crowded or (r20 is not None and r20 >= 20.0) or zt10 >= 2
        is_broken = lim_st == "Z"
        weak_vs_sec = sec_alpha <= -3.5 and pct <= -1.0 and amt >= 10.0
        weak_vs_env = mkt_med >= -0.2 and env_alpha <= -4.5 and amt >= 15.0 and (vol_r is None or vol_r >= 1.1)

        if high_consensus and (is_broken or weak_vs_sec or weak_vs_env):
            reasons = []
            if is_broken:
                reasons.append("盘中炸板未封回")
            if in_crowded:
                reasons.append(f"所属{sw_l2}为高拥挤区")
            if r20 is not None and r20 >= 15:
                reasons.append(f"前20日累计 {r20:+.1f}%")
            if ind_med is not None and sec_alpha <= -3.0:
                reasons.append(f"行业中位 {ind_med:+.1f}% 下逆势跑输 {sec_alpha:+.1f} pct")
            elif env_alpha <= -4.0:
                reasons.append(f"大盘中位 {mkt_med:+.1f}% 下显著走弱（超额 {env_alpha:+.1f} pct）")
            if vol_r is not None and vol_r >= 1.3:
                reasons.append(f"量比 {vol_r:.1f}x")

            score = (
                abs(min(sec_alpha, 0.0)) * 1.4
                + abs(min(env_alpha, 0.0)) * 0.8
                + (5.0 if is_broken else 0.0)
                + (3.0 if in_crowded else 0.0)
                + min(amt / 15.0, 6.0)
            )
            falsification.append({
                "ts_code": code,
                "name": name,
                "sw_l2": sw_l2,
                "pct_chg": round(pct, 2),
                "amount_yi": round(amt, 2),
                "ret_20d": _r(r20),
                "volume_ratio": _r(vol_r, 2),
                "env_alpha": round(env_alpha, 2),
                "sector_alpha": round(sec_alpha, 2),
                "position_tag": pos_tag,
                "signal_tag": "炸板负反馈" if is_broken else "高位该强不强",
                "context_note": "；".join(reasons[:3]),
                "_score": score,
            })

        # B. 新共识破冰 / 该弱不弱（Icebreaker）
        strong_in_weak_env = mkt_med <= 0.3 and pct >= 4.0 and env_alpha >= 5.0 and amt >= 12.0 and (vol_r is None or vol_r >= 1.2)
        strong_in_weak_sec = (ind_med is not None and ind_med <= 0.0 and sec_alpha >= 5.0 and pct >= 3.5 and amt >= 12.0)
        blindspot_ignition = in_blind and pct >= 4.5 and sec_alpha >= 3.0 and amt >= 8.0 and (vol_r is None or vol_r >= 1.3)
        abn_defiance = in_abn and pct >= 3.0 and amt >= 10.0

        if strong_in_weak_env or strong_in_weak_sec or blindspot_ignition or abn_defiance:
            reasons = []
            if abn_defiance:
                reasons.append("异动关注窗口下仍强势承接")
            if in_blind:
                reasons.append(f"所属{sw_l2}处于低拥挤盲区")
            if ind_med is not None and ind_med <= 0 and sec_alpha >= 4.0:
                reasons.append(f"行业中位 {ind_med:+.1f}% 时逆势 {pct:+.1f}%（超额 {sec_alpha:+.1f} pct）")
            else:
                reasons.append(f"全市场中位 {mkt_med:+.1f}% 时放量 {pct:+.1f}%（超额 {env_alpha:+.1f} pct）")
            if vol_r is not None and vol_r >= 1.3:
                reasons.append(f"成交 {amt:.1f}亿 / 量比 {vol_r:.1f}x")
            else:
                reasons.append(f"成交 {amt:.1f}亿")

            score = (
                max(sec_alpha, 0.0) * 1.2
                + max(env_alpha, 0.0) * 0.9
                + (4.0 if in_blind else 0.0)
                + (4.0 if abn_defiance else 0.0)
                + min(amt / 15.0, 6.0)
            )
            icebreakers.append({
                "ts_code": code,
                "name": name,
                "sw_l2": sw_l2,
                "pct_chg": round(pct, 2),
                "amount_yi": round(amt, 2),
                "ret_20d": _r(r20),
                "volume_ratio": _r(vol_r, 2),
                "env_alpha": round(env_alpha, 2),
                "sector_alpha": round(sec_alpha, 2),
                "position_tag": pos_tag,
                "signal_tag": "盲区放量破冰" if in_blind else ("抗压逆势" if abn_defiance else "弱势环境领涨"),
                "context_note": "；".join(reasons[:3]),
                "_score": score,
            })

    falsification.sort(key=lambda x: x["_score"], reverse=True)
    icebreakers.sort(key=lambda x: x["_score"], reverse=True)

    return {
        "status": "ok",
        "market_median_pct": round(mkt_med, 2),
        "falsification_anchors": [{k: v for k, v in x.items() if k != "_score"} for x in falsification[:6]],
        "icebreaker_anchors": [{k: v for k, v in x.items() if k != "_score"} for x in icebreakers[:6]],
    }


# =====================================================================
# 模块 ⑤：市场形象四档定性 + 验证条件核对清单 + 自选反身性体检
# =====================================================================
def synthesize_regime(
    paradigms: dict[str, Any],
    consensus: dict[str, Any],
    deltas: dict[str, Any],
    anchors: dict[str, Any],
    style_latest: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """根据客观指标汇总市场形象定性与待验证观察清单（不构成买卖建议）。"""
    dom = paradigms.get("dominant") or {}
    decay_cnt = len(paradigms.get("decay_warnings") or [])
    rising_cnt = len(paradigms.get("rising_shifts") or [])
    conc = consensus.get("concentration") or {}
    cr5_pct = _f(conc.get("cr5_pct_250"))
    crowded_n = len(consensus.get("crowded_consensus") or [])
    blind_n = len(consensus.get("blindspots") or [])
    fals_n = len(anchors.get("falsification_anchors") or [])
    ice_n = len(anchors.get("icebreaker_anchors") or [])

    delta_map = {d["key"]: d for d in (deltas.get("items") or [])}
    up_ratio = _f((delta_map.get("breadth_up_ratio") or {}).get("current"))
    vol_ratio = _f((delta_map.get("turnover_ratio") or {}).get("delta_value"))
    overlap = _f((delta_map.get("theme_overlap") or {}).get("current"))

    is_crowded = bool((cr5_pct is not None and cr5_pct >= 75.0) or crowded_n >= 5)
    is_decaying = decay_cnt >= 1 or (dom.get("status_label") == "惯性衰减")
    is_weak_breadth = up_ratio is not None and up_ratio < 38.0

    # 四档客观市场形象归类
    if is_weak_breadth and ice_n <= 2:
        code, label, tone = "defensive_observation", "共识退潮 · 偏观察", "down"
        posture = "仅观察与核对防守条件"
    elif is_decaying and (rising_cnt >= 1 or (blind_n >= 2 and ice_n >= 3)):
        code, label, tone = "divergence_transition", "分歧切换 · 试错观察窗", "accent"
        posture = "重点跟踪破冰锚定标的次日延续性，区分试错与观察边界"
    elif is_crowded and (is_decaying or fals_n >= 3):
        code, label, tone = "crowded_fatigue", "高位拥挤 · 惯性钝化", "warn"
        posture = "警惕高拥挤共识负反馈扩散，暂不宜仅凭惯性追高"
    else:
        code, label, tone = "consensus_continuation", "主线共识延续", "up"
        posture = "旧共识尚未被证伪，沿主线节奏核对量能与承接条件"

    # 提炼 4 条可核对事实
    facts: list[str] = []
    if dom.get("label"):
        facts.append(
            f"近10日相对占优范式为「{dom['label']}」（10日中位 {dom.get('ret_10d_med'):+.1f}%，当前状态：{dom.get('status_label')}）。"
            if dom.get("ret_10d_med") is not None
            else f"近10日相对占优范式为「{dom['label']}」（当前状态：{dom.get('status_label')}）。"
        )
    if cr5_pct is not None and conc.get("cr5_amt_share") is not None:
        facts.append(f"前5大成交二级行业占比 {conc['cr5_amt_share']:.1f}%（近250日 {cr5_pct:.0f}% 分位），高拥挤行业 {crowded_n} 个、低拥挤盲区异动 {blind_n} 个。")
    if vol_ratio is not None and up_ratio is not None:
        facts.append(f"环境边际：两市成交为前20日均值 {vol_ratio:.2f}x，全市场上涨占比 {up_ratio:.1f}%。")
    if fals_n > 0 or ice_n > 0:
        facts.append(f"语境锚定反馈：识别出 {fals_n} 只「该强不强」松动样本、{ice_n} 只「该弱不弱」破冰样本。")
    if isinstance(style_latest, dict) and style_latest.get("status") == "ok":
        sh = str(style_latest.get("style_headline") or "").strip()
        if sh:
            facts.append(f"风格坐标画像：{sh}。")
        turns = style_latest.get("turning_signals") or []
        if turns:
            facts.append(f"风格边际拐点：{'；'.join(turns[:2])}。")

    # 验证清单：明确“已出现事实” vs “待验证观察点”
    checklist = [
        {
            "item": "成交量能维持活跃（≥前20日均值 0.95x）",
            "met": bool(vol_ratio is not None and vol_ratio >= 0.95),
            "detail": f"当前 {vol_ratio:.2f}x" if vol_ratio is not None else "缺当日量能比",
        },
        {
            "item": "市场广度未处极端冰点（上涨占比 ≥ 40%）",
            "met": bool(up_ratio is not None and up_ratio >= 40.0),
            "detail": f"当前 {up_ratio:.1f}%" if up_ratio is not None else "缺当日广度",
        },
        {
            "item": "存在核心破冰锚定标的（≥ 2 只放量逆势/盲区领涨）",
            "met": ice_n >= 2,
            "detail": f"当前识别 {ice_n} 只",
        },
        {
            "item": "高拥挤区未出现集中负反馈（松动样本 ≤ 2 只）",
            "met": fals_n <= 2,
            "detail": f"当前识别 {fals_n} 只松动样本",
        },
        {
            "item": "主线具备跨日延续性（10日概念重合 ≥ 6）",
            "met": bool(overlap is not None and overlap >= 6),
            "detail": f"当前重合 {int(overlap)}/10" if overlap is not None else "缺轮动重合度",
        },
    ]

    return {
        "code": code,
        "label": label,
        "tone": tone,
        "posture_note": posture,
        "facts": facts,
        "checklist": checklist,
        "met_count": sum(1 for c in checklist if c["met"]),
        "total_checks": len(checklist),
        "disclaimer": DISCLAIMER,
    }


def audit_watchlist_exposure(
    watchlist_codes: list[str],
    screener_df: pd.DataFrame | None,
    portrait: dict[str, Any] | None,
) -> dict[str, Any]:
    """反身性自检：量化用户自选池在高拥挤共识 vs 盲区 vs 高位的暴露比例。"""
    if not watchlist_codes or screener_df is None or screener_df.empty or not isinstance(portrait, dict):
        return {"status": "empty", "matched": 0, "requested": len(watchlist_codes or []), "items": []}

    work = _prepare_screener(screener_df)
    if work.empty:
        return {"status": "empty", "matched": 0, "requested": len(watchlist_codes), "items": []}

    # 支持纯6位代码或带交易所后缀匹配
    work["_bare"] = work["ts_code"].str.split(".").str[0]
    by_full = work.set_index("ts_code", drop=False)
    by_bare = work.drop_duplicates("_bare").set_index("_bare", drop=False)

    cons = portrait.get("consensus_and_blindspots") or {}
    crowded_set = {x["name"] for x in (cons.get("crowded_consensus") or []) if x.get("name")}
    blind_set = {x["name"] for x in (cons.get("blindspots") or []) if x.get("name")}
    anc = portrait.get("contextual_anchors") or {}
    fals_set = {x["ts_code"] for x in (anc.get("falsification_anchors") or [])}
    ice_set = {x["ts_code"] for x in (anc.get("icebreaker_anchors") or [])}

    items: list[dict[str, Any]] = []
    seen: set[str] = set()
    for raw in watchlist_codes:
        key = str(raw or "").strip().upper()
        if not key:
            continue
        row = None
        if key in by_full.index:
            row = by_full.loc[key]
        else:
            bare = key.split(".")[0]
            if bare in by_bare.index:
                row = by_bare.loc[bare]
        if row is None:
            continue
        if isinstance(row, pd.DataFrame):
            row = row.iloc[0]
        ts_code = str(row["ts_code"])
        if ts_code in seen:
            continue
        seen.add(ts_code)

        sw_l2 = str(row["sw_l2"] or "未分类")
        r5 = _f(row["ret_5d"])
        r20 = _f(row["ret_20d"])
        pct = _f(row["ret_1d"])
        in_crowded = sw_l2 in crowded_set
        in_blind = sw_l2 in blind_set
        is_high_pos = bool(r20 is not None and r20 >= 20.0)
        is_low_pos = bool(r20 is not None and r20 <= -10.0)

        tags: list[str] = []
        if in_crowded:
            tags.append("高拥挤共识行业")
        if in_blind:
            tags.append("低拥挤盲区")
        if is_high_pos:
            tags.append("高位区间")
        elif is_low_pos:
            tags.append("低位区间")
        if ts_code in fals_set:
            tags.append("旧共识松动锚")
        if ts_code in ice_set:
            tags.append("破冰锚定标的")

        items.append({
            "ts_code": ts_code,
            "name": str(row["name"]),
            "sw_l2": sw_l2,
            "pct_chg": _r(pct),
            "ret_5d": _r(r5),
            "ret_20d": _r(r20),
            "in_crowded": in_crowded,
            "in_blind": in_blind,
            "is_high_pos": is_high_pos,
            "tags": tags,
        })

    n = len(items)
    if n == 0:
        return {"status": "empty", "matched": 0, "requested": len(watchlist_codes), "items": []}

    crowded_cnt = sum(1 for x in items if x["in_crowded"])
    blind_cnt = sum(1 for x in items if x["in_blind"])
    high_cnt = sum(1 for x in items if x["is_high_pos"])
    crowded_ratio = round(crowded_cnt / n * 100.0, 1)
    blind_ratio = round(blind_cnt / n * 100.0, 1)
    high_ratio = round(high_cnt / n * 100.0, 1)

    r20_vals = [x["ret_20d"] for x in items if x["ret_20d"] is not None]
    wl_med_20 = round(float(np.median(r20_vals)), 2) if r20_vals else None
    mkt_med_20 = ((portrait.get("paradigms") or {}).get("market_baseline") or {}).get("ret_20d_med")

    if crowded_ratio >= 50.0 or high_ratio >= 50.0:
        reflection = f"你的自选池有 {crowded_ratio:.0f}% 落在高拥挤共识行业、{high_ratio:.0f}% 处于20日高位区间，注意核对是否正站在最拥挤的一侧。"
    elif blind_ratio >= 30.0:
        reflection = f"你的自选池有 {blind_ratio:.0f}% 分布在低拥挤盲区行业，共识拥挤暴露偏低，重点核对右侧放量与承接验证。"
    else:
        reflection = f"你的自选池高拥挤行业占比 {crowded_ratio:.0f}%、盲区占比 {blind_ratio:.0f}%，结构相对分散。"

    return {
        "status": "ok",
        "requested": len(watchlist_codes),
        "matched": n,
        "crowded_count": crowded_cnt,
        "crowded_ratio_pct": crowded_ratio,
        "blindspot_count": blind_cnt,
        "blindspot_ratio_pct": blind_ratio,
        "high_pos_count": high_cnt,
        "high_pos_ratio_pct": high_ratio,
        "watchlist_med_20d": wl_med_20,
        "market_med_20d": mkt_med_20,
        "reflection_note": reflection,
        "items": items,
    }


def build_market_portrait(
    *,
    screener_df: pd.DataFrame | None = None,
    screener_date: str = "",
    industry_hist: pd.DataFrame | None = None,
    market_sent_df: pd.DataFrame | None = None,
    index_hist_df: pd.DataFrame | None = None,
    margin_hist_df: pd.DataFrame | None = None,
    sentiment_derived: dict[str, Any] | None = None,
    scorecard_perf: dict[str, Any] | None = None,
    sector_rotation: dict[str, Any] | None = None,
    etf_flows_raw: dict[str, Any] | None = None,
    sector_etf_raw: dict[str, Any] | None = None,
    futures_raw: dict[str, Any] | None = None,
    lhb_latest: dict[str, Any] | None = None,
    abnormal_events: dict[str, Any] | None = None,
    style_latest: dict[str, Any] | None = None,
    generated_at: str = "",
) -> dict[str, Any]:
    """一站式组装完整市场形象快照（纯函数，易于全覆盖单测）。"""
    missing: list[str] = []
    if screener_df is None or screener_df.empty:
        missing.append("全市场宽表(screener)")
    if industry_hist is None or industry_hist.empty:
        missing.append("申万行业历史(industry_signal)")
    if not isinstance(lhb_latest, dict) or lhb_latest.get("status") != "ok":
        missing.append("龙虎榜席位结构(lhb_actors)")
    if not isinstance(sector_etf_raw, dict) or (sector_etf_raw.get("summary") or {}).get("status") != "ok":
        missing.append("行业ETF申赎(sector_etf_flows)")
    if not isinstance(style_latest, dict) or style_latest.get("status") != "ok":
        missing.append("三层风格与量化因子(style_factors)")

    paradigms = compute_paradigms(screener_df, sentiment_derived=sentiment_derived, scorecard_perf=scorecard_perf)
    consensus = compute_consensus_and_blindspots(
        industry_hist,
        etf_flows_raw=etf_flows_raw,
        sector_etf_raw=sector_etf_raw,
        sector_rotation=sector_rotation,
    )
    deltas = compute_environment_deltas(
        market_sent_df=market_sent_df,
        index_hist_df=index_hist_df,
        margin_hist_df=margin_hist_df,
        sentiment_derived=sentiment_derived,
        futures_raw=futures_raw,
        lhb_latest=lhb_latest,
        sector_rotation=sector_rotation,
        style_latest=style_latest,
    )
    crowded_names = [x["name"] for x in (consensus.get("crowded_consensus") or []) if x.get("name")]
    blind_names = [x["name"] for x in (consensus.get("blindspots") or []) if x.get("name")]
    anchors = compute_contextual_anchors(
        screener_df,
        crowded_industries=crowded_names,
        blindspot_industries=blind_names,
        abnormal_events=abnormal_events,
    )
    regime = synthesize_regime(paradigms, consensus, deltas, anchors, style_latest=style_latest)

    source_dates = {
        "screener": norm_date(screener_date),
        "industry_signal": norm_date(consensus.get("date")),
        "sentiment": norm_date((sentiment_derived or {}).get("date")),
        "sector_rotation": norm_date((sector_rotation or {}).get("date")),
        "lhb_actors": norm_date((lhb_latest or {}).get("date")),
        "sector_etf_flows": norm_date(((sector_etf_raw or {}).get("summary") or {}).get("date")),
        "style_factors": norm_date((style_latest or {}).get("date")),
    }
    valid_ds = [d for d in source_dates.values() if d]
    asof = max(valid_ds) if valid_ds else ""
    date_warnings = [
        f"{k}({d})"
        for k, d in source_dates.items()
        if d and asof and d < asof
    ]

    return {
        "version": 1,
        "status": "ok" if (paradigms.get("status") == "ok" or consensus.get("status") == "ok" or (isinstance(style_latest, dict) and style_latest.get("status") == "ok")) else "empty",
        "date": asof,
        "generated_at": generated_at,
        "source_dates": source_dates,
        "date_warnings": date_warnings,
        "missing": missing,
        "regime_summary": regime,
        "style_genome": style_latest if (isinstance(style_latest, dict) and style_latest.get("status") == "ok") else None,
        "paradigms": paradigms,
        "consensus_and_blindspots": consensus,
        "environment_deltas": deltas,
        "contextual_anchors": anchors,
        "lhb_actors": lhb_latest if (isinstance(lhb_latest, dict) and lhb_latest.get("status") == "ok") else None,
        "disclaimer": DISCLAIMER,
    }
