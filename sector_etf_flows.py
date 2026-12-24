# -*- coding: utf-8 -*-
"""核心行业/主题代表性 ETF 份额申赎计算层（纯计算，不联网、不 import streamlit）。

与 `etf_flows.py`（宽基 ETF 护盘/配置观测）保持完全一致的严谨口径：
  - 份额来自上交所/深交所官方披露，净值来自同日未复权单位净值；
  - 严格剔除已知拆分折算日与单日异常跳变（份额 >50% 或净值 >40%）；
  - 绝不将单只行业 ETF 的净申赎等同于全行业资金流或特定资金主体意图。
"""
from __future__ import annotations

import math
import os
from typing import Any

import pandas as pd

from data_freshness import norm_date
from market_watch import numeric

OUT_PATH = os.path.join("data", "portrait", "sector_etf_flows.json")

# 18 只高流动性、高代表性的行业/主题/风格风向标 ETF（覆盖科技、金融、红利、医药、消费、新能源、周期、港股科技）
SECTOR_ETF_POOL: dict[str, dict[str, str]] = {
    "512480.SH": {"name": "半导体ETF", "sector": "半导体", "style": "科技成长"},
    "159995.SZ": {"name": "芯片ETF", "sector": "芯片", "style": "科技成长"},
    "159819.SZ": {"name": "人工智能ETF", "sector": "人工智能", "style": "科技成长"},
    "515880.SH": {"name": "通信ETF", "sector": "通信设备", "style": "科技成长"},
    "562500.SH": {"name": "机器人ETF", "sector": "机器人", "style": "科技成长"},
    "512980.SH": {"name": "传媒ETF", "sector": "传媒", "style": "科技成长"},
    "512880.SH": {"name": "证券ETF", "sector": "券商", "style": "大金融"},
    "512800.SH": {"name": "银行ETF", "sector": "银行", "style": "大金融/红利"},
    "510880.SH": {"name": "红利ETF", "sector": "红利", "style": "防御红利"},
    "512890.SH": {"name": "红利低波ETF", "sector": "红利低波", "style": "防御红利"},
    "512010.SH": {"name": "医药ETF", "sector": "医药", "style": "医药消费"},
    "512170.SH": {"name": "医疗ETF", "sector": "医疗器械", "style": "医药消费"},
    "512690.SH": {"name": "酒ETF", "sector": "白酒", "style": "医药消费"},
    "159928.SZ": {"name": "消费ETF", "sector": "消费", "style": "医药消费"},
    "515030.SH": {"name": "新能源车ETF", "sector": "新能源车", "style": "制造新能源"},
    "515790.SH": {"name": "光伏ETF", "sector": "光伏", "style": "制造新能源"},
    "512660.SH": {"name": "军工ETF", "sector": "军工", "style": "制造新能源"},
    "512400.SH": {"name": "有色金属ETF", "sector": "有色金属", "style": "周期资源"},
    "515220.SH": {"name": "煤炭ETF", "sector": "煤炭", "style": "周期资源"},
    "513180.SH": {"name": "恒生科技指数ETF", "sector": "恒生科技", "style": "港股科技"},
}

DISCLAIMER = (
    "基于上交所/深交所公开披露份额与同日单位净值估算申赎金额（份额变动×当日净值），"
    "仅反映代表性行业 ETF 的被动份额变化，不代表全行业主动资金流向或特定机构意图。"
)


def _r(v: Any, nd: int = 2) -> float | None:
    x = numeric(v)
    return round(x, nd) if x is not None and math.isfinite(x) else None


def daily_sector_flows(
    rows: list[dict[str, Any]],
    open_dates: list[str],
    cutoff: str,
    splits: dict[str, Any] | None = None,
) -> pd.DataFrame:
    """对齐交易日历，逐只行业 ETF 计算每日估算净申赎（亿元）与资产规模（亿元）。"""
    cut = norm_date(cutoff)
    days = sorted({norm_date(d) for d in open_dates if norm_date(d) and norm_date(d) <= cut})
    if not rows or not days:
        return pd.DataFrame()

    frame = pd.DataFrame(rows)
    required = {"symbol", "date", "shares", "nav"}
    if frame.empty or not required <= set(frame.columns):
        return pd.DataFrame()

    frame = frame[["symbol", "date", "shares", "nav"]].copy()
    frame["date"] = frame["date"].map(norm_date)
    frame = frame[frame["symbol"].isin(SECTOR_ETF_POOL) & frame["date"].isin(days)]
    frame = frame.drop_duplicates()
    # 冲突观测直接剔除，绝不武断挑选
    frame = frame[~frame.duplicated(["symbol", "date"], keep=False)]
    if frame.empty:
        return pd.DataFrame()

    for col in ("shares", "nav"):
        frame[col] = pd.to_numeric(frame[col].map(numeric), errors="coerce").where(lambda s: s.gt(0))

    pieces = []
    for code, group in frame.groupby("symbol"):
        meta = SECTOR_ETF_POOL[code]
        h = group.set_index("date").reindex(days).rename_axis("date")
        h["symbol"] = code
        h["name"] = meta["name"]
        h["sector"] = meta["sector"]
        h["style"] = meta["style"]
        h["change"] = h["shares"].diff()
        split_dates = (splits or {}).get(code, {}).get("dates", [])
        h["split"] = h.index.isin(split_dates)
        h["unusual"] = (
            h["shares"].pct_change(fill_method=None).abs().gt(0.5)
            | h["nav"].pct_change(fill_method=None).abs().gt(0.4)
        )
        checked = (splits or {}).get(code, {}).get("status") == "ok"
        valid = h["change"].notna() & h["nav"].notna() & ~h["split"] & ~h["unusual"] & checked
        h["flow_yi"] = (h["change"] * h["nav"] / 1e8).where(valid)
        h["assets_yi"] = h["shares"] * h["nav"] / 1e8
        pieces.append(h.reset_index())

    return pd.concat(pieces, ignore_index=True) if pieces else pd.DataFrame()


def summarize_sector_etfs(frame: pd.DataFrame) -> dict[str, Any]:
    """汇总每只行业 ETF 的 1d / 5d / 20d 申赎与风格分组汇总。"""
    if frame is None or frame.empty:
        return {"status": "empty", "date": "", "items": [], "top_inflow_5d": [], "top_outflow_5d": [], "by_style": [], "disclaimer": DISCLAIMER}

    valid_dates = sorted(frame.loc[frame["shares"].notna(), "date"].unique().tolist())
    if not valid_dates:
        return {"status": "empty", "date": "", "items": [], "top_inflow_5d": [], "top_outflow_5d": [], "by_style": [], "disclaimer": DISCLAIMER}

    latest_date = valid_dates[-1]
    items: list[dict[str, Any]] = []

    for code, meta in SECTOR_ETF_POOL.items():
        h = frame[(frame["symbol"] == code) & (frame["date"] <= latest_date)].sort_values("date")
        if h.empty or h["shares"].dropna().empty:
            continue
        obs = h[h["shares"].notna()]
        last_row = obs.iloc[-1]
        last_d = str(last_row["date"])

        def _win_flow(n: int) -> tuple[float | None, float | None]:
            tail = h.tail(n)
            if len(tail) < n or tail["flow_yi"].isna().any():
                return None, None
            fl = float(tail["flow_yi"].sum())
            # 份额变化率：用窗口起点前一日份额做分母
            idx_list = h.index.tolist()
            if len(idx_list) > n:
                base_sh = numeric(h.iloc[-n - 1]["shares"])
                end_sh = numeric(h.iloc[-1]["shares"])
                chg_pct = ((end_sh - base_sh) / base_sh * 100.0) if (base_sh and end_sh and not tail["split"].any()) else None
            else:
                chg_pct = None
            return fl, chg_pct

        f1, p1 = _win_flow(1)
        f5, p5 = _win_flow(5)
        f20, p20 = _win_flow(20)

        # 5日净申赎历史分位（含当日，至少 15 个可比窗口才给分位）
        roll5 = h["flow_yi"].rolling(5, min_periods=5).sum().dropna()
        pct5 = float((roll5 <= f5).mean() * 100.0) if (f5 is not None and len(roll5) >= 15) else None

        items.append({
            "symbol": code,
            "name": meta["name"],
            "sector": meta["sector"],
            "style": meta["style"],
            "date": last_d,
            "assets_yi": _r(last_row["assets_yi"]),
            "flow_1d_yi": _r(f1),
            "flow_5d_yi": _r(f5),
            "flow_20d_yi": _r(f20),
            "share_chg_5d_pct": _r(p5),
            "share_chg_20d_pct": _r(p20),
            "flow_5d_pct_rank": _r(pct5, 1),
        })

    # 按风格大类汇总 5d 申赎
    style_map: dict[str, dict[str, Any]] = {}
    for it in items:
        st = it["style"]
        b = style_map.setdefault(st, {"style": st, "count": 0, "flow_5d_yi": 0.0, "flow_20d_yi": 0.0, "valid_5d": 0, "valid_20d": 0})
        b["count"] += 1
        if it["flow_5d_yi"] is not None:
            b["flow_5d_yi"] += it["flow_5d_yi"]
            b["valid_5d"] += 1
        if it["flow_20d_yi"] is not None:
            b["flow_20d_yi"] += it["flow_20d_yi"]
            b["valid_20d"] += 1

    by_style = [
        {
            "style": b["style"],
            "count": b["count"],
            "flow_5d_yi": round(b["flow_5d_yi"], 2) if b["valid_5d"] > 0 else None,
            "flow_20d_yi": round(b["flow_20d_yi"], 2) if b["valid_20d"] > 0 else None,
        }
        for b in sorted(style_map.values(), key=lambda x: x["flow_5d_yi"], reverse=True)
    ]

    ranked_5d = [it for it in items if it["flow_5d_yi"] is not None]
    ranked_5d.sort(key=lambda x: x["flow_5d_yi"], reverse=True)

    return {
        "status": "ok" if items else "empty",
        "date": latest_date,
        "count": len(items),
        "items": ranked_5d + [it for it in items if it["flow_5d_yi"] is None],
        "top_inflow_5d": [x for x in ranked_5d if x["flow_5d_yi"] > 0][:6],
        "top_outflow_5d": sorted([x for x in ranked_5d if x["flow_5d_yi"] < 0], key=lambda x: x["flow_5d_yi"])[:6],
        "by_style": by_style,
        "disclaimer": DISCLAIMER,
    }
