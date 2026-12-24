# -*- coding: utf-8 -*-
"""三层市场风格与量化多空因子计算层（纯计算，不联网、不 import streamlit）。

构建完整的「市场风格基因图谱」，补齐市场形象的风格骨架：
  Layer 1 : 19 只官方中证/国证风格指数（大中小盘 × 成长价值六宫格、红利、市值全光谱、双创）
  Layer 2 : 16 只申万官方风格指数（高/中/低PE与PB、高/中/低价股、绩优/微利/亏损股）
  Layer 3 : 6 大 A 股纯量化多空因子（中期动量、短期反转/超跌、核心抱团溢价+成交集中度、
            小微盘弹性、低波防御、高换手投机），严格按 T-1 日已知截面分组、计 T 日收益（零前视偏差）

最终统一映射为 6 条正交的「市场风格坐标轴（style_axes）」，每条轴附带：
  - 近 5 / 20 / 60 日相对收益或因子收益
  - 近 250 日（或实际可用窗口）历史分位
  - 近 5 日 vs 前 15 日斜率拐点（加速 / 钝化回摆）
  - 最近 60 个交易日标准化走势曲线（供首页与复盘台可视化）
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
INDEX_HIST_PATH = os.path.join(PORTRAIT_DIR, "style_index_history.csv")
SW_STYLE_HIST_PATH = os.path.join(PORTRAIT_DIR, "sw_style_history.csv")
QUANT_FACTOR_HIST_PATH = os.path.join(PORTRAIT_DIR, "quant_factors_history.csv")
STYLE_LATEST_PATH = os.path.join(PORTRAIT_DIR, "style_latest.json")

# Layer 1: 19 只官方中证 / 国证风格指数
OFFICIAL_STYLE_INDICES: list[dict[str, str]] = [
    {"ts_code": "000016.SH", "name": "上证50", "group": "size"},
    {"ts_code": "000300.SH", "name": "沪深300", "group": "size"},
    {"ts_code": "000905.SH", "name": "中证500", "group": "size"},
    {"ts_code": "000852.SH", "name": "中证1000", "group": "size"},
    {"ts_code": "932000.CSI", "name": "中证2000", "group": "size"},
    {"ts_code": "399303.SZ", "name": "国证2000", "group": "size"},
    {"ts_code": "399370.SZ", "name": "国证成长", "group": "vg"},
    {"ts_code": "399371.SZ", "name": "国证价值", "group": "vg"},
    {"ts_code": "000918.CSI", "name": "300成长", "group": "vg"},
    {"ts_code": "000919.CSI", "name": "300价值", "group": "vg"},
    {"ts_code": "399372.SZ", "name": "大盘成长", "group": "grid"},
    {"ts_code": "399373.SZ", "name": "大盘价值", "group": "grid"},
    {"ts_code": "399374.SZ", "name": "中盘成长", "group": "grid"},
    {"ts_code": "399375.SZ", "name": "中盘价值", "group": "grid"},
    {"ts_code": "399376.SZ", "name": "小盘成长", "group": "grid"},
    {"ts_code": "399377.SZ", "name": "小盘价值", "group": "grid"},
    {"ts_code": "000922.CSI", "name": "中证红利", "group": "dividend"},
    {"ts_code": "399006.SZ", "name": "创业板指", "group": "board"},
    {"ts_code": "000688.SH", "name": "科创50", "group": "board"},
]

# Layer 2: 16 只申万官方风格指数（sw_daily 8018xx）
SW_STYLE_INDICES: dict[str, dict[str, str]] = {
    "801811.SI": {"name": "申万大盘", "group": "size"},
    "801812.SI": {"name": "申万中盘", "group": "size"},
    "801813.SI": {"name": "申万小盘", "group": "size"},
    "801821.SI": {"name": "高市盈率", "group": "valuation"},
    "801822.SI": {"name": "中市盈率", "group": "valuation"},
    "801823.SI": {"name": "低市盈率", "group": "valuation"},
    "801831.SI": {"name": "高市净率", "group": "valuation"},
    "801832.SI": {"name": "中市净率", "group": "valuation"},
    "801833.SI": {"name": "低市净率", "group": "valuation"},
    "801841.SI": {"name": "高价股", "group": "price"},
    "801842.SI": {"name": "中价股", "group": "price"},
    "801843.SI": {"name": "低价股", "group": "price"},
    "801851.SI": {"name": "亏损股", "group": "quality"},
    "801852.SI": {"name": "微利股", "group": "quality"},
    "801853.SI": {"name": "绩优股", "group": "quality"},
    "801863.SI": {"name": "新股指数", "group": "spec"},
}

QUANT_FACTOR_META: list[dict[str, str]] = [
    {
        "key": "momentum",
        "label": "中期动量 (强者恒强)",
        "definition": "T-60至T-6涨幅前15% − 后15%（剔除近5日反转干扰，T-1分组计T日收益）",
    },
    {
        "key": "reversal",
        "label": "短期反转 (超跌反弹)",
        "definition": "T-10至T-1跌幅最深15% − 涨幅最高15%（衡量高切低/超跌修复效应）",
    },
    {
        "key": "huddle",
        "label": "核心抱团溢价",
        "definition": "前5日均成交额Top50标的 − 全市场中位数涨幅（辅以Top50成交占比历史分位）",
    },
    {
        "key": "micro_cap",
        "label": "小微盘弹性",
        "definition": "非ST总市值后10% − 前10%（纯市值维度多空收益）",
    },
    {
        "key": "low_vol",
        "label": "低波防御",
        "definition": "过去20日收益波动率最低20% − 最高20%（衡量防御与低波偏好）",
    },
    {
        "key": "high_turnover",
        "label": "高换手投机",
        "definition": "前5日均自由换手率前15% − 后15%（衡量活跃资金/高弹性偏好）",
    },
]

QUANT_FACTOR_COLS = [
    "date",
    "sample_count",
    "momentum_ret",
    "reversal_ret",
    "huddle_ret",
    "micro_cap_ret",
    "low_vol_ret",
    "high_turnover_ret",
    "top50_amt_share",
    "top100_amt_share",
    "mkt_median_ret",
]

DISCLAIMER = (
    "风格指数来自交易所/中证/国证/申万公开指数日线；量化多空因子基于全市场剔除ST与停牌后的日线截面，"
    "严格使用T-1日已知信息分组并统计T日等权收益（未计交易费用与冲击成本），仅反映客观市场风格演化，不构成投资建议。"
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


# =====================================================================
# Layer 3 核心算法：逐日零前视偏差多空量化因子计算
# =====================================================================
def compute_quant_factors_for_panel(
    panel: pd.DataFrame,
    target_dates: list[str] | None = None,
    min_stocks: int = 200,
) -> pd.DataFrame:
    """从全市场日线长表计算每日 6 大多空因子收益与 Top50/Top100 成交集中度。

    panel 必需列：date, ts_code, close, pct_chg, amount, total_mv, turnover_rate, adj_factor
    可选列：is_st（1 表示 ST/退市股，剔除）

    严格防前视偏差：
      第 t 日的所有分组排名（动量、反转、抱团、市值、波动率、换手率）全部只用截至 t-1 日的数据！
    """
    if panel is None or panel.empty:
        return pd.DataFrame(columns=QUANT_FACTOR_COLS)

    req = {"date", "ts_code", "close", "pct_chg", "amount"}
    if not req <= set(panel.columns):
        return pd.DataFrame(columns=QUANT_FACTOR_COLS)

    df = panel.copy()
    df["date"] = df["date"].map(norm_date)
    df = df[df["date"] != ""].copy()
    if "is_st" in df.columns:
        df = df[pd.to_numeric(df["is_st"], errors="coerce").fillna(0) != 1]

    for col in ("close", "pct_chg", "amount", "total_mv", "turnover_rate", "adj_factor"):
        if col in df.columns:
            df[col] = pd.to_numeric(df[col], errors="coerce")
        else:
            df[col] = np.nan

    # 统一复权收盘价用于多日动量/反转排序，避免分红送转造成伪跌幅
    df["adj_close"] = np.where(
        df["adj_factor"].notna() & (df["adj_factor"] > 0),
        df["close"] * df["adj_factor"],
        df["close"],
    )

    # 透视为 date × ts_code 宽矩阵（向量化计算极快：250天 × 5500股 < 1.5 秒）
    dates_all = sorted(df["date"].unique().tolist())
    if len(dates_all) < 12:
        return pd.DataFrame(columns=QUANT_FACTOR_COLS)

    def _piv(col: str) -> pd.DataFrame:
        p = df.pivot_table(index="date", columns="ts_code", values=col, aggfunc="last")
        return p.reindex(dates_all)

    adj_c = _piv("adj_close")
    pct = _piv("pct_chg")
    amt = _piv("amount")
    mv = _piv("total_mv")
    turn = _piv("turnover_rate")

    # T-1 时刻已知的截面特征（统一 shift(1) 彻底杜绝任何前视偏差！）
    # 1. 中期动量：T-60 -> T-6 复权涨幅（剔除近 5 日短期反转）
    mom_raw = (adj_c.shift(6) / adj_c.shift(61) - 1.0) * 100.0
    # 若历史长度不足 62 天，自动降级为 T-20 -> T-5 动量（并在足够长时切回 60d）
    mom_fallback = (adj_c.shift(5) / adj_c.shift(21) - 1.0) * 100.0
    mom_sig = mom_raw.where(mom_raw.notna(), mom_fallback)

    # 2. 短期反转：T-10 -> T-1 复权涨幅（取负号或做多底部-做空顶部）
    rev_sig = (adj_c.shift(1) / adj_c.shift(11) - 1.0) * 100.0

    # 3. 核心抱团候选：截至 T-1 的 5 日平均成交额
    amt_5d_sig = amt.rolling(5, min_periods=3).mean().shift(1)

    # 4. 小微盘：截至 T-1 的总市值
    mv_sig = mv.shift(1)

    # 5. 低波防御：截至 T-1 的 20 日收益率标准差
    vol_sig = pct.rolling(20, min_periods=12).std().shift(1)

    # 6. 高换手投机：截至 T-1 的 5 日平均换手率
    turn_sig = turn.rolling(5, min_periods=3).mean().shift(1)

    target_set = {norm_date(d) for d in target_dates} if target_dates else set(dates_all)

    def _ls_spread(sig_row: pd.Series, ret_row: pd.Series, q_low: float, q_high: float, high_minus_low: bool = True) -> float | None:
        valid = sig_row.notna() & ret_row.notna()
        n = int(valid.sum())
        if n < min_stocks:
            return None
        s = sig_row[valid]
        r = ret_row[valid]
        lo_th = float(s.quantile(q_low))
        hi_th = float(s.quantile(q_high))
        if hi_th <= lo_th:
            return None
        hi_mean = float(r[s >= hi_th].mean())
        lo_mean = float(r[s <= lo_th].mean())
        val = (hi_mean - lo_mean) if high_minus_low else (lo_mean - hi_mean)
        return val if math.isfinite(val) else None

    rows: list[dict[str, Any]] = []
    for i, d in enumerate(dates_all):
        if i < 11 or d not in target_set:
            continue
        # 当日活跃可交易样本：有成交、非异常首日无涨跌幅限制极端跳变（|pct_chg| <= 31%）
        r_day = pct.iloc[i]
        a_day = amt.iloc[i]
        active = r_day.notna() & a_day.notna() & (a_day > 0) & (r_day.abs() <= 31.0)
        n_active = int(active.sum())
        if n_active < min_stocks:
            continue

        r_act = r_day[active]
        a_act = a_day[active]
        mkt_med = float(r_act.median())

        # 当日 Top 50 / Top 100 成交额占全市场比重（衡量资金拥挤抱团度）
        tot_amt = float(a_act.sum())
        a_sorted = a_act.sort_values(ascending=False)
        top50_share = float(a_sorted.iloc[:50].sum() / tot_amt * 100.0) if tot_amt > 0 and len(a_sorted) >= 50 else None
        top100_share = float(a_sorted.iloc[:100].sum() / tot_amt * 100.0) if tot_amt > 0 and len(a_sorted) >= 100 else None

        # 抱团溢价：T-1 已知的 5日均成交额 Top50 标的今日均值 − 全市场今日中位数
        a5_row = amt_5d_sig.iloc[i][active].dropna()
        huddle_ret = None
        if len(a5_row) >= 60:
            top50_codes = a5_row.nlargest(50).index
            huddle_ret = float(r_act.loc[top50_codes].mean()) - mkt_med

        mom_ret = _ls_spread(mom_sig.iloc[i][active], r_act, 0.15, 0.85, high_minus_low=True)
        rev_ret = _ls_spread(rev_sig.iloc[i][active], r_act, 0.15, 0.85, high_minus_low=False)
        micro_ret = _ls_spread(mv_sig.iloc[i][active], r_act, 0.10, 0.90, high_minus_low=False)
        lowvol_ret = _ls_spread(vol_sig.iloc[i][active], r_act, 0.20, 0.80, high_minus_low=False)
        turn_ret = _ls_spread(turn_sig.iloc[i][active], r_act, 0.15, 0.85, high_minus_low=True)

        rows.append({
            "date": d,
            "sample_count": n_active,
            "momentum_ret": _r(mom_ret, 4),
            "reversal_ret": _r(rev_ret, 4),
            "huddle_ret": _r(huddle_ret, 4),
            "micro_cap_ret": _r(micro_ret, 4),
            "low_vol_ret": _r(lowvol_ret, 4),
            "high_turnover_ret": _r(turn_ret, 4),
            "top50_amt_share": _r(top50_share, 3),
            "top100_amt_share": _r(top100_share, 3),
            "mkt_median_ret": _r(mkt_med, 4),
        })

    return pd.DataFrame(rows, columns=QUANT_FACTOR_COLS)


# =====================================================================
# 统一风格分析与 6 轴基因图谱组装（融合 Layer 1 + Layer 2 + Layer 3）
# =====================================================================
def _series_metrics(dates: list[str], values: list[float], win_pct: int = 250) -> dict[str, Any]:
    """对一条净值或相对比值曲线计算 1d/5d/20d/60d 变化、历史分位与拐点斜率。"""
    s = pd.Series(values, index=dates, dtype="float64").dropna()
    if s.empty:
        return {"ret_1d": None, "ret_5d": None, "ret_20d": None, "ret_60d": None, "pct_rank": None, "window_days": 0, "slope_inflection": None, "series": []}

    cur = float(s.iloc[-1])

    def _chg(n: int) -> float | None:
        if len(s) <= n:
            return None
        b = float(s.iloc[-1 - n])
        return ((cur / b) - 1.0) * 100.0 if b > 0 else None

    r1 = _chg(1)
    r5 = _chg(5)
    r20 = _chg(20)
    r60 = _chg(60)
    # 5日日均速率 − 前15日（T-20 -> T-5）日均速率：正=加速强化，负=钝化回摆
    slope_inf = None
    if len(s) > 20 and float(s.iloc[-6]) > 0 and float(s.iloc[-21]) > 0:
        r_recent5 = (cur / float(s.iloc[-6]) - 1.0) * 100.0 / 5.0
        r_prior15 = (float(s.iloc[-6]) / float(s.iloc[-21]) - 1.0) * 100.0 / 15.0
        slope_inf = r_recent5 - r_prior15

    w = s.tail(min(win_pct, len(s)))
    pct_rank = isig.percentile_rank(w, cur) if len(w) >= 15 else None

    tail60 = s.tail(60)
    base60 = float(tail60.iloc[0]) if len(tail60) and float(tail60.iloc[0]) > 0 else 1.0
    curve = [{"date": str(dt), "val": round(float(v) / base60 * 100.0, 2)} for dt, v in tail60.items()]

    return {
        "ret_1d": _r(r1),
        "ret_5d": _r(r5),
        "ret_20d": _r(r20),
        "ret_60d": _r(r60),
        "pct_rank": _r(pct_rank, 1),
        "window_days": int(len(w)),
        "slope_inflection": _r(slope_inf, 3),
        "series": curve,
    }


def _factor_nav(ret_series: pd.Series) -> pd.Series:
    """日度因子收益（%）转复利净值曲线（起点 1.0）。"""
    r = pd.to_numeric(ret_series, errors="coerce").fillna(0.0) / 100.0
    return (1.0 + r).cumprod()


def _axis_summary(
    *,
    key: str,
    title: str,
    left_label: str,
    right_label: str,
    basis_note: str,
    metrics: dict[str, Any],
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """把单条比值/因子曲线翻译成客观的风格坐标轴描述（值>0/高分位偏向 left_label，反之偏向 right_label）。"""
    r5 = _f(metrics.get("ret_5d"))
    r20 = _f(metrics.get("ret_20d"))
    pct = _f(metrics.get("pct_rank"))
    slope = _f(metrics.get("slope_inflection"))

    # 客观方向判定（严格基于 20d 相对强弱与历史分位）
    if r20 is None:
        leaning, bias_side = "样本不足", "neutral"
    elif r20 >= 2.0:
        leaning, bias_side = f"偏向{left_label}", "left"
    elif r20 <= -2.0:
        leaning, bias_side = f"偏向{right_label}", "right"
    else:
        leaning, bias_side = "相对均衡", "neutral"

    # 边际拐点判定（5日相对前15日是否拐头，结合长周期分位避免把低位反弹误称“高位钝化”）
    if slope is None:
        momentum_tag = "平稳"
    elif r20 is not None and r20 > 1.5 and slope <= -0.25:
        prefix = "高位钝化" if (pct is None or pct >= 50.0) else "反弹钝化"
        momentum_tag = f"{prefix}，向{right_label}回摆"
    elif r20 is not None and r20 < -1.5 and slope >= 0.25:
        prefix = "低位修复" if (pct is None or pct <= 50.0) else "回撤修复"
        momentum_tag = f"{prefix}，向{left_label}回摆"
    elif slope >= 0.25:
        momentum_tag = f"向{left_label}加速"
    elif slope <= -0.25:
        momentum_tag = f"向{right_label}加速"
    else:
        momentum_tag = "延续震荡"

    return {
        "key": key,
        "title": title,
        "left_label": left_label,
        "right_label": right_label,
        "basis_note": basis_note,
        "leaning": leaning,
        "bias_side": bias_side,
        "momentum_tag": momentum_tag,
        "ret_1d": metrics.get("ret_1d"),
        "ret_5d": metrics.get("ret_5d"),
        "ret_20d": metrics.get("ret_20d"),
        "ret_60d": metrics.get("ret_60d"),
        "pct_rank": metrics.get("pct_rank"),
        "window_days": metrics.get("window_days", 0),
        "slope_inflection": metrics.get("slope_inflection"),
        "series": metrics.get("series") or [],
        "extra": extra or {},
    }


def build_style_summary(
    index_hist: pd.DataFrame | None = None,
    sw_style_hist: pd.DataFrame | None = None,
    quant_factor_hist: pd.DataFrame | None = None,
    generated_at: str = "",
) -> dict[str, Any]:
    """汇总三层风格数据，输出六宫格、申万风格榜、6大量化因子和6条正交风格坐标轴。"""
    missing: list[str] = []

    # ---- Layer 1: 官方风格指数矩阵与六宫格 ----
    idx_items: list[dict[str, Any]] = []
    idx_wide = pd.DataFrame()
    idx_date = ""
    if index_hist is not None and not index_hist.empty and {"date", "ts_code", "close"} <= set(index_hist.columns):
        idf = index_hist.copy()
        idf["date"] = idf["date"].map(norm_date)
        idf["close"] = pd.to_numeric(idf["close"], errors="coerce")
        idf = idf[(idf["date"] != "") & idf["close"].notna()].drop_duplicates(["date", "ts_code"], keep="last")
        idx_wide = idf.pivot_table(index="date", columns="ts_code", values="close", aggfunc="last").sort_index()
        if not idx_wide.empty:
            idx_date = str(idx_wide.index[-1])
            for meta in OFFICIAL_STYLE_INDICES:
                code = meta["ts_code"]
                if code not in idx_wide.columns:
                    continue
                col_s = idx_wide[code].dropna()
                if col_s.empty:
                    continue
                m = _series_metrics(col_s.index.tolist(), col_s.tolist(), win_pct=250)
                idx_items.append({
                    "ts_code": code,
                    "name": meta["name"],
                    "group": meta["group"],
                    "close": _r(col_s.iloc[-1], 2),
                    "ret_1d": m["ret_1d"],
                    "ret_5d": m["ret_5d"],
                    "ret_20d": m["ret_20d"],
                    "ret_60d": m["ret_60d"],
                    "pos_250_pct": m["pct_rank"],
                })
    else:
        missing.append("官方风格指数(style_index_history)")

    # 六宫格（大/中/小 × 成长/价值）
    idx_by_code = {it["ts_code"]: it for it in idx_items}
    style_box = [
        {"row": "大盘", "growth": idx_by_code.get("399372.SZ"), "value": idx_by_code.get("399373.SZ")},
        {"row": "中盘", "growth": idx_by_code.get("399374.SZ"), "value": idx_by_code.get("399375.SZ")},
        {"row": "小盘", "growth": idx_by_code.get("399376.SZ"), "value": idx_by_code.get("399377.SZ")},
    ]

    # ---- Layer 2: 申万风格指数（估值 / 盈利质量 / 股价） ----
    sw_items: list[dict[str, Any]] = []
    sw_wide = pd.DataFrame()
    sw_date = ""
    if sw_style_hist is not None and not sw_style_hist.empty and {"date", "ts_code", "close"} <= set(sw_style_hist.columns):
        sdf = sw_style_hist.copy()
        sdf["date"] = sdf["date"].map(norm_date)
        sdf["close"] = pd.to_numeric(sdf["close"], errors="coerce")
        sdf = sdf[(sdf["date"] != "") & sdf["close"].notna()].drop_duplicates(["date", "ts_code"], keep="last")
        sw_wide = sdf.pivot_table(index="date", columns="ts_code", values="close", aggfunc="last").sort_index()
        if not sw_wide.empty:
            sw_date = str(sw_wide.index[-1])
            for code, meta in SW_STYLE_INDICES.items():
                if code not in sw_wide.columns:
                    continue
                col_s = sw_wide[code].dropna()
                if col_s.empty:
                    continue
                m = _series_metrics(col_s.index.tolist(), col_s.tolist(), win_pct=250)
                sw_items.append({
                    "ts_code": code,
                    "name": meta["name"],
                    "group": meta["group"],
                    "close": _r(col_s.iloc[-1], 2),
                    "ret_1d": m["ret_1d"],
                    "ret_5d": m["ret_5d"],
                    "ret_20d": m["ret_20d"],
                    "ret_60d": m["ret_60d"],
                    "pos_pct": m["pct_rank"],
                })
    else:
        missing.append("申万风格指数(sw_style_history)")

    # ---- Layer 3: 6 大纯量化多空因子 ----
    qf_items: list[dict[str, Any]] = []
    qf_date = ""
    huddle_crowding: dict[str, Any] = {}
    qf_navs: dict[str, pd.Series] = {}
    if quant_factor_hist is not None and not quant_factor_hist.empty and "date" in quant_factor_hist.columns:
        qdf = quant_factor_hist.copy()
        qdf["date"] = qdf["date"].map(norm_date)
        qdf = qdf[qdf["date"] != ""].drop_duplicates("date", keep="last").sort_values("date").reset_index(drop=True)
        if not qdf.empty:
            qf_date = str(qdf.iloc[-1]["date"])
            dates_q = qdf["date"].tolist()
            for meta in QUANT_FACTOR_META:
                key = meta["key"]
                col = f"{key}_ret"
                if col not in qdf.columns:
                    continue
                nav = _factor_nav(qdf[col])
                nav.index = dates_q
                qf_navs[key] = nav
                m = _series_metrics(dates_q, nav.tolist(), win_pct=250)
                qf_items.append({
                    "key": key,
                    "label": meta["label"],
                    "definition": meta["definition"],
                    "ret_1d": _r(qdf.iloc[-1][col]),
                    "ret_5d": m["ret_5d"],
                    "ret_20d": m["ret_20d"],
                    "ret_60d": m["ret_60d"],
                    "nav_pct_rank": m["pct_rank"],
                    "window_days": m["window_days"],
                    "slope_inflection": m["slope_inflection"],
                    "series": m["series"],
                })

            # Top50 / Top100 抱团成交集中度及历史分位
            if "top50_amt_share" in qdf.columns:
                t50 = pd.to_numeric(qdf["top50_amt_share"], errors="coerce").dropna()
                t100 = pd.to_numeric(qdf["top100_amt_share"], errors="coerce").dropna() if "top100_amt_share" in qdf.columns else pd.Series(dtype=float)
                if not t50.empty:
                    w50 = t50.tail(250)
                    huddle_crowding = {
                        "date": qf_date,
                        "top50_amt_share": _r(t50.iloc[-1], 2),
                        "top50_pct_rank": _r(isig.percentile_rank(w50, float(t50.iloc[-1])), 1) if len(w50) >= 15 else None,
                        "top100_amt_share": _r(t100.iloc[-1], 2) if not t100.empty else None,
                        "top100_pct_rank": _r(isig.percentile_rank(t100.tail(250), float(t100.iloc[-1])), 1) if len(t100) >= 15 else None,
                        "window_days": int(len(w50)),
                    }
    else:
        missing.append("量化多空因子(quant_factors_history)")

    # ---- 合成 6 条正交市场风格坐标轴（style_axes） ----
    def _ratio_metrics(wide: pd.DataFrame, num_code: str, den_code: str) -> dict[str, Any]:
        if wide.empty or num_code not in wide.columns or den_code not in wide.columns:
            return {"ret_1d": None, "ret_5d": None, "ret_20d": None, "ret_60d": None, "pct_rank": None, "window_days": 0, "slope_inflection": None, "series": []}
        pair = wide[[num_code, den_code]].dropna()
        pair = pair[pair[den_code] > 0]
        if pair.empty:
            return {"ret_1d": None, "ret_5d": None, "ret_20d": None, "ret_60d": None, "pct_rank": None, "window_days": 0, "slope_inflection": None, "series": []}
        ratio = pair[num_code] / pair[den_code]
        return _series_metrics(ratio.index.tolist(), ratio.tolist(), win_pct=250)

    axes: list[dict[str, Any]] = []

    # 轴 1：大盘权重 ↔ 小微盘（沪深300 / 中证2000，辅以 Micro-Cap 量化因子）
    size_m = _ratio_metrics(idx_wide, "000300.SH", "932000.CSI")
    if size_m["window_days"] == 0:
        size_m = _ratio_metrics(idx_wide, "000300.SH", "399303.SZ")
    if size_m["window_days"] > 0:
        axes.append(_axis_summary(
            key="size_axis",
            title="市值风格",
            left_label="大盘权重",
            right_label="小微盘",
            basis_note="沪深300 / 中证2000 相对强弱比值",
            metrics=size_m,
            extra={"micro_cap_20d": next((x["ret_20d"] for x in qf_items if x["key"] == "micro_cap"), None)},
        ))

    # 轴 2：成长 ↔ 价值（国证成长 / 国证价值）
    vg_m = _ratio_metrics(idx_wide, "399370.SZ", "399371.SZ")
    if vg_m["window_days"] > 0:
        axes.append(_axis_summary(
            key="growth_value_axis",
            title="成长 vs 价值",
            left_label="成长风格",
            right_label="价值风格",
            basis_note="国证成长(399370) / 国证价值(399371) 相对比值",
            metrics=vg_m,
        ))

    # 轴 3：红利防御 ↔ 弹性进攻（中证红利 / 创业板指，辅以 Low-Vol 因子）
    div_m = _ratio_metrics(idx_wide, "000922.CSI", "399006.SZ")
    if div_m["window_days"] > 0:
        axes.append(_axis_summary(
            key="dividend_offense_axis",
            title="防御红利 vs 进攻弹性",
            left_label="红利防御",
            right_label="创业进攻",
            basis_note="中证红利(000922) / 创业板指(399006) 相对比值",
            metrics=div_m,
            extra={"low_vol_20d": next((x["ret_20d"] for x in qf_items if x["key"] == "low_vol"), None)},
        ))

    # 轴 4：中期动量（强者恒强） ↔ 短期反转（超跌修复）
    if "momentum" in qf_navs and "reversal" in qf_navs:
        mom_rev_ratio = (qf_navs["momentum"] / qf_navs["reversal"]).dropna()
        mr_m = _series_metrics(mom_rev_ratio.index.tolist(), mom_rev_ratio.tolist(), win_pct=250)
        axes.append(_axis_summary(
            key="momentum_reversal_axis",
            title="动量 vs 反转超跌",
            left_label="动量(强者恒强)",
            right_label="反转(超跌修复)",
            basis_note="中期动量因子净值 / 短期反转因子净值 剪刀差",
            metrics=mr_m,
            extra={
                "momentum_20d": next((x["ret_20d"] for x in qf_items if x["key"] == "momentum"), None),
                "reversal_20d": next((x["ret_20d"] for x in qf_items if x["key"] == "reversal"), None),
            },
        ))

    # 轴 5：核心抱团 ↔ 均衡扩散（Top50 抱团溢价净值 + Top50 成交占比分位）
    if "huddle" in qf_navs:
        hud_s = qf_navs["huddle"].dropna()
        hud_m = _series_metrics(hud_s.index.tolist(), hud_s.tolist(), win_pct=250)
        axes.append(_axis_summary(
            key="huddle_diffusion_axis",
            title="核心抱团 vs 扩散",
            left_label="核心抱团",
            right_label="均衡扩散",
            basis_note="前5日均成交Top50相对全市场中位数累计溢价",
            metrics=hud_m,
            extra=huddle_crowding,
        ))

    # 轴 6：绩优质量 ↔ 亏损/低价投机（申万绩优股 / 申万亏损股，辅以高换手投机因子）
    qual_m = _ratio_metrics(sw_wide, "801853.SI", "801851.SI")
    if qual_m["window_days"] > 0:
        axes.append(_axis_summary(
            key="quality_spec_axis",
            title="绩优质量 vs 题材投机",
            left_label="绩优质量",
            right_label="亏损/高换手投机",
            basis_note="申万绩优股(801853) / 申万亏损股(801851) 相对比值",
            metrics=qual_m,
            extra={"high_turnover_20d": next((x["ret_20d"] for x in qf_items if x["key"] == "high_turnover"), None)},
        ))

    # 自动生成一句话「当前风格画像基因」摘要（严格区分 20日方向 与 250日/全窗位置分位，杜绝歧义）
    active_tags = []
    for ax in axes:
        if ax["bias_side"] == "neutral":
            continue
        r20_v = _f(ax.get("ret_20d"))
        pct_v = _f(ax.get("pct_rank"))
        # 展示偏向那一侧自身的直观分位：若偏向右侧，右侧分位 = 100 - 左侧分位
        side_pct = (pct_v if ax["bias_side"] == "left" else (100.0 - pct_v)) if pct_v is not None else None
        r20_txt = f"{abs(r20_v):.1f}%" if r20_v is not None else ""
        pct_txt = f"位置{side_pct:.0f}%分位" if side_pct is not None else ""
        detail = "，".join(x for x in (f"20日+{r20_txt}" if r20_txt else "", pct_txt) if x)
        active_tags.append(f"{ax['leaning']}({detail})" if detail else ax["leaning"])
    turning_tags = [
        f"{ax['title']}:{ax['momentum_tag']}"
        for ax in axes
        if "回摆" in str(ax.get("momentum_tag") or "")
    ]

    valid_dates = [d for d in (idx_date, sw_date, qf_date) if d]
    asof = max(valid_dates) if valid_dates else ""

    return {
        "version": 1,
        "status": "ok" if axes else "empty",
        "date": asof,
        "generated_at": generated_at,
        "source_dates": {
            "official_indices": idx_date,
            "sw_styles": sw_date,
            "quant_factors": qf_date,
        },
        "missing": missing,
        "style_headline": " · ".join(active_tags[:4]) if active_tags else "多维度风格相对均衡，暂无极端单边偏向",
        "turning_signals": turning_tags,
        "style_axes": axes,
        "style_box": style_box,
        "official_indices": idx_items,
        "sw_styles": sw_items,
        "quant_factors": qf_items,
        "huddle_crowding": huddle_crowding,
        "disclaimer": DISCLAIMER,
    }
