# -*- coding: utf-8 -*-
"""龙虎榜公开席位结构聚合层（纯计算，不联网、不 import streamlit）。

按交易所公开披露的席位名称做客观归类，不做资金主体身份臆测：
  - institution    : 含「机构专用」
  - northbound     : 含「沪股通专用」或「深股通专用」
  - eastmoney_lasa : 含「东方财富」且含「拉萨」（公开营业部名称特征）
  - other_broker   : 其余证券营业部席位

口径与去重说明
--------------
1. Tushare `top_inst` 原始字段 `buy` / `sell` / `net_buy` 单位为「元」，
   本模块统一换算为「亿元」（÷ 1e8），缺值保持 NA/None，不补零。
2. 同一交易日同一标的可能因多个上榜理由重复披露完全相同的席位买卖额；
   聚合前按 `(ts_code, exalter, side, buy, sell)` 去重，避免重复累加。
3. 龙虎榜只覆盖当日触发异动条件的上榜标的，不代表全市场所有机构/北向资金流向；
   所有输出均附带口径边界说明。
"""
from __future__ import annotations

import math
import os
from typing import Any

import pandas as pd

from data_freshness import norm_date

PORTRAIT_DIR = os.path.join("data", "portrait")
HISTORY_PATH = os.path.join(PORTRAIT_DIR, "lhb_actors_history.csv")
LATEST_PATH = os.path.join(PORTRAIT_DIR, "lhb_actors_latest.json")

HISTORY_COLS = [
    "date",
    "stock_count",
    "seat_rows",
    "inst_buy_yi",
    "inst_sell_yi",
    "inst_net_yi",
    "inst_stocks",
    "nb_buy_yi",
    "nb_sell_yi",
    "nb_net_yi",
    "nb_stocks",
    "lasa_buy_yi",
    "lasa_sell_yi",
    "lasa_net_yi",
    "other_buy_yi",
    "other_sell_yi",
    "other_net_yi",
]

DISCLAIMER = (
    "基于交易所当日龙虎榜公开席位名称统计，仅覆盖上榜异动标的，"
    "不代表全市场机构或北向资金总流向，亦不构成对未标明营业部背后资金身份的认定。"
)


def classify_seat(exalter: Any) -> str:
    """按交易所公开席位名称客观分类。"""
    s = str(exalter or "").strip()
    if "机构专用" in s:
        return "institution"
    if "沪股通专用" in s or "深股通专用" in s:
        return "northbound"
    if "东方财富" in s and "拉萨" in s:
        return "eastmoney_lasa"
    return "other_broker"


def _fnum(v: Any) -> float | None:
    if v is None or v == "":
        return None
    try:
        x = float(v)
        return x if math.isfinite(x) else None
    except (TypeError, ValueError):
        return None


def _r(v: float | None, nd: int = 2) -> float | None:
    return round(v, nd) if v is not None and math.isfinite(v) else None


def deduplicate_top_inst(df: pd.DataFrame, trade_date: str | None = None) -> pd.DataFrame:
    """清洗并去重单日 top_inst 明细（解决多理由重复披露问题）。"""
    if df is None or df.empty:
        return pd.DataFrame(columns=["trade_date", "ts_code", "exalter", "side", "buy_yi", "sell_yi", "net_buy_yi", "actor"])
    work = df.copy()
    if "trade_date" in work.columns:
        work["trade_date"] = work["trade_date"].map(norm_date)
        if trade_date:
            td = norm_date(trade_date)
            work = work[work["trade_date"] == td]
    elif trade_date:
        work["trade_date"] = norm_date(trade_date)
    else:
        work["trade_date"] = ""

    if work.empty:
        return pd.DataFrame(columns=["trade_date", "ts_code", "exalter", "side", "buy_yi", "sell_yi", "net_buy_yi", "actor"])

    work["ts_code"] = work["ts_code"].astype(str).str.strip()
    work["exalter"] = work["exalter"].astype(str).str.strip()
    work["side"] = work["side"].astype(str).str.strip() if "side" in work.columns else ""

    for col in ("buy", "sell", "net_buy"):
        if col in work.columns:
            work[col] = pd.to_numeric(work[col], errors="coerce")
        else:
            work[col] = float("nan")

    # 同一股票同方向同席位同金额因多理由重复出现时去重
    work["_b_key"] = work["buy"].round(2).fillna(-1)
    work["_s_key"] = work["sell"].round(2).fillna(-1)
    work = work.drop_duplicates(
        subset=["trade_date", "ts_code", "exalter", "side", "_b_key", "_s_key"],
        keep="first",
    ).copy()

    # Tushare top_inst: buy / sell / net_buy 单位均为元 -> 亿元
    work["buy_yi"] = work["buy"].fillna(0.0) / 1e8
    work["sell_yi"] = work["sell"].fillna(0.0) / 1e8
    # 若 net_buy 缺失，用 buy - sell 补算（两者均为同源同日）
    net_raw = work["net_buy"].where(work["net_buy"].notna(), work["buy"].fillna(0.0) - work["sell"].fillna(0.0))
    work["net_buy_yi"] = net_raw / 1e8
    work["actor"] = work["exalter"].map(classify_seat)

    return work[["trade_date", "ts_code", "exalter", "side", "buy_yi", "sell_yi", "net_buy_yi", "actor"]].reset_index(drop=True)


def summarize_day(
    top_inst_df: pd.DataFrame,
    trade_date: str,
    stock_meta: dict[str, dict[str, str]] | None = None,
) -> tuple[dict[str, Any] | None, dict[str, Any]]:
    """聚合单交易日席位结构，返回 (history_row, detail_dict)。无有效数据时 history_row 为 None。"""
    td = norm_date(trade_date)
    clean = deduplicate_top_inst(top_inst_df, trade_date=td)
    if clean.empty:
        return None, {"date": td, "status": "empty", "stock_count": 0}

    def _agg(actor_name: str) -> tuple[float, float, float, int]:
        sub = clean[clean["actor"] == actor_name]
        if sub.empty:
            return 0.0, 0.0, 0.0, 0
        return (
            float(sub["buy_yi"].sum()),
            float(sub["sell_yi"].sum()),
            float(sub["net_buy_yi"].sum()),
            int(sub["ts_code"].nunique()),
        )

    ib, is_, in_, ic = _agg("institution")
    nb, ns, nn, nc = _agg("northbound")
    lb, ls, ln, _ = _agg("eastmoney_lasa")
    ob, os_, on_, _ = _agg("other_broker")

    row = {
        "date": td,
        "stock_count": int(clean["ts_code"].nunique()),
        "seat_rows": int(len(clean)),
        "inst_buy_yi": round(ib, 4),
        "inst_sell_yi": round(is_, 4),
        "inst_net_yi": round(in_, 4),
        "inst_stocks": ic,
        "nb_buy_yi": round(nb, 4),
        "nb_sell_yi": round(ns, 4),
        "nb_net_yi": round(nn, 4),
        "nb_stocks": nc,
        "lasa_buy_yi": round(lb, 4),
        "lasa_sell_yi": round(ls, 4),
        "lasa_net_yi": round(ln, 4),
        "other_buy_yi": round(ob, 4),
        "other_sell_yi": round(os_, 4),
        "other_net_yi": round(on_, 4),
    }

    # 按标的与行业聚合机构席位净买卖（供“谁在推动哪个方向”展示）
    meta = stock_meta or {}
    inst_df = clean[clean["actor"] == "institution"]
    inst_top_buy: list[dict[str, Any]] = []
    inst_top_sell: list[dict[str, Any]] = []
    inst_industries: list[dict[str, Any]] = []

    if not inst_df.empty:
        by_stock = (
            inst_df.groupby("ts_code", as_index=False)
            .agg(buy_yi=("buy_yi", "sum"), sell_yi=("sell_yi", "sum"), net_yi=("net_buy_yi", "sum"), seats=("exalter", "count"))
        )
        stock_items = []
        ind_bucket: dict[str, dict[str, Any]] = {}
        for rec in by_stock.to_dict("records"):
            code = rec["ts_code"]
            m = meta.get(code) or {}
            name = m.get("name") or code
            sw_l2 = m.get("sw_l2") or m.get("industry") or "未分类"
            sw_l1 = m.get("sw_l1") or ""
            item = {
                "ts_code": code,
                "name": name,
                "sw_l1": sw_l1,
                "sw_l2": sw_l2,
                "buy_yi": round(float(rec["buy_yi"]), 2),
                "sell_yi": round(float(rec["sell_yi"]), 2),
                "net_yi": round(float(rec["net_yi"]), 2),
                "seat_count": int(rec["seats"]),
            }
            stock_items.append(item)
            if sw_l2 != "未分类":
                b = ind_bucket.setdefault(sw_l2, {"industry": sw_l2, "l1": sw_l1, "buy_yi": 0.0, "sell_yi": 0.0, "net_yi": 0.0, "stocks": 0})
                b["buy_yi"] += float(rec["buy_yi"])
                b["sell_yi"] += float(rec["sell_yi"])
                b["net_yi"] += float(rec["net_yi"])
                b["stocks"] += 1

        stock_items.sort(key=lambda x: x["net_yi"], reverse=True)
        inst_top_buy = [x for x in stock_items if x["net_yi"] > 0][:8]
        inst_top_sell = sorted([x for x in stock_items if x["net_yi"] < 0], key=lambda x: x["net_yi"])[:8]
        inst_industries = [
            {
                "industry": b["industry"],
                "l1": b["l1"],
                "buy_yi": round(b["buy_yi"], 2),
                "sell_yi": round(b["sell_yi"], 2),
                "net_yi": round(b["net_yi"], 2),
                "stocks": b["stocks"],
            }
            for b in sorted(ind_bucket.values(), key=lambda x: x["net_yi"], reverse=True)
        ]

    detail = {
        "date": td,
        "status": "ok",
        "stock_count": row["stock_count"],
        "seat_rows": row["seat_rows"],
        "actors": {
            "institution": {"label": "机构专用", "buy_yi": _r(ib), "sell_yi": _r(is_), "net_yi": _r(in_), "stocks": ic},
            "northbound": {"label": "沪深股通专用", "buy_yi": _r(nb), "sell_yi": _r(ns), "net_yi": _r(nn), "stocks": nc},
            "eastmoney_lasa": {"label": "东财拉萨系营业部", "buy_yi": _r(lb), "sell_yi": _r(ls), "net_yi": _r(ln)},
            "other_broker": {"label": "其他营业部", "buy_yi": _r(ob), "sell_yi": _r(os_), "net_yi": _r(on_)},
        },
        "inst_top_buy": inst_top_buy,
        "inst_top_sell": inst_top_sell,
        "inst_industries_buy": [x for x in inst_industries if x["net_yi"] > 0][:6],
        "inst_industries_sell": sorted([x for x in inst_industries if x["net_yi"] < 0], key=lambda x: x["net_yi"])[:6],
    }
    return row, detail


def load_history(path: str = HISTORY_PATH) -> pd.DataFrame:
    if not os.path.exists(path):
        return pd.DataFrame(columns=HISTORY_COLS)
    try:
        df = pd.read_csv(path, dtype={"date": str})
    except Exception:
        return pd.DataFrame(columns=HISTORY_COLS)
    if df.empty or "date" not in df.columns:
        return pd.DataFrame(columns=HISTORY_COLS)
    df["date"] = df["date"].map(norm_date)
    df = df[df["date"] != ""].drop_duplicates(subset=["date"], keep="last").sort_values("date")
    for c in HISTORY_COLS:
        if c not in df.columns:
            df[c] = float("nan")
        elif c != "date":
            df[c] = pd.to_numeric(df[c], errors="coerce")
    return df[HISTORY_COLS].reset_index(drop=True)


def build_latest_payload(history: pd.DataFrame, latest_detail: dict[str, Any] | None = None) -> dict[str, Any]:
    """基于历史 CSV 与当日明细组装落盘 JSON（含 5d/20d 滚动汇总与 20d 偏离参考）。"""
    if history is None or history.empty:
        return {
            "status": "empty",
            "date": "",
            "archive_days": 0,
            "latest": latest_detail or {},
            "windows": {},
            "series": [],
            "disclaimer": DISCLAIMER,
        }

    h = history.sort_values("date").reset_index(drop=True)
    last = h.iloc[-1]
    latest_date = str(last["date"])

    def _window_sum(n: int) -> dict[str, Any]:
        sub = h.tail(n)
        actual = int(len(sub))
        return {
            "requested_days": n,
            "actual_days": actual,
            "inst_net_yi": _r(float(sub["inst_net_yi"].sum())) if sub["inst_net_yi"].notna().any() else None,
            "nb_net_yi": _r(float(sub["nb_net_yi"].sum())) if sub["nb_net_yi"].notna().any() else None,
            "lasa_net_yi": _r(float(sub["lasa_net_yi"].sum())) if sub["lasa_net_yi"].notna().any() else None,
            "other_net_yi": _r(float(sub["other_net_yi"].sum())) if sub["other_net_yi"].notna().any() else None,
            "inst_avg_net_yi": _r(float(sub["inst_net_yi"].mean())) if sub["inst_net_yi"].notna().any() else None,
        }

    # 当日相对前 20 日均值的偏离（不含当日，避免自参考）
    prev20 = h.iloc[:-1].tail(20)
    inst_base = float(prev20["inst_net_yi"].mean()) if len(prev20) >= 5 and prev20["inst_net_yi"].notna().any() else None
    nb_base = float(prev20["nb_net_yi"].mean()) if len(prev20) >= 5 and prev20["nb_net_yi"].notna().any() else None

    series = []
    for rec in h.tail(60).to_dict("records"):
        series.append({
            "date": str(rec["date"]),
            "stock_count": int(rec["stock_count"]) if pd.notna(rec["stock_count"]) else 0,
            "inst_net_yi": _r(_fnum(rec.get("inst_net_yi"))),
            "nb_net_yi": _r(_fnum(rec.get("nb_net_yi"))),
            "lasa_net_yi": _r(_fnum(rec.get("lasa_net_yi"))),
            "other_net_yi": _r(_fnum(rec.get("other_net_yi"))),
        })

    if not latest_detail or norm_date(latest_detail.get("date")) != latest_date:
        latest_detail = {
            "date": latest_date,
            "status": "ok",
            "stock_count": int(last["stock_count"]) if pd.notna(last["stock_count"]) else 0,
            "seat_rows": int(last["seat_rows"]) if pd.notna(last["seat_rows"]) else 0,
            "actors": {
                "institution": {
                    "label": "机构专用",
                    "buy_yi": _r(_fnum(last.get("inst_buy_yi"))),
                    "sell_yi": _r(_fnum(last.get("inst_sell_yi"))),
                    "net_yi": _r(_fnum(last.get("inst_net_yi"))),
                    "stocks": int(last["inst_stocks"]) if pd.notna(last.get("inst_stocks")) else 0,
                },
                "northbound": {
                    "label": "沪深股通专用",
                    "buy_yi": _r(_fnum(last.get("nb_buy_yi"))),
                    "sell_yi": _r(_fnum(last.get("nb_sell_yi"))),
                    "net_yi": _r(_fnum(last.get("nb_net_yi"))),
                    "stocks": int(last["nb_stocks"]) if pd.notna(last.get("nb_stocks")) else 0,
                },
                "eastmoney_lasa": {
                    "label": "东财拉萨系营业部",
                    "buy_yi": _r(_fnum(last.get("lasa_buy_yi"))),
                    "sell_yi": _r(_fnum(last.get("lasa_sell_yi"))),
                    "net_yi": _r(_fnum(last.get("lasa_net_yi"))),
                },
                "other_broker": {
                    "label": "其他营业部",
                    "buy_yi": _r(_fnum(last.get("other_buy_yi"))),
                    "sell_yi": _r(_fnum(last.get("other_sell_yi"))),
                    "net_yi": _r(_fnum(last.get("other_net_yi"))),
                },
            },
            "inst_top_buy": [],
            "inst_top_sell": [],
            "inst_industries_buy": [],
            "inst_industries_sell": [],
        }

    return {
        "status": "ok",
        "date": latest_date,
        "archive_days": int(len(h)),
        "first_date": str(h.iloc[0]["date"]),
        "latest": latest_detail,
        "windows": {
            "5d": _window_sum(5),
            "20d": _window_sum(20),
        },
        "baseline_20d": {
            "inst_avg_net_yi": _r(inst_base),
            "nb_avg_net_yi": _r(nb_base),
            "days": int(len(prev20)),
        },
        "series": series,
        "disclaimer": DISCLAIMER,
    }
