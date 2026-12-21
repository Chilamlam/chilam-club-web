"""机构机械行为与极端流动性监测引擎（客观盘面统计，不做交易指令或资金主体臆测）。

整合三大可验证维度：
1. 宽基 ETF 异常放量与份额净申购监测（复用 data/observatory/etf.json + etf_flows.json + 盘中实时快照）
   - 计算核心宽基 ETF（沪深300 / 上证50 / 中证500 / 中证1000 / 创业板 / 科创50）相对 20 日均量的量比、
     连续放量天数，以及盘后交易所披露份额的净申购估算（亿元）。
2. 极端流动性压力雷达（复用 data/observatory/futures.json + market_sentiment.csv + sentiment/derived.json + screener 宽表）
   - 聚合中证1000 股指期货（IM）主力/次季年化贴水率、全市场普跌与跌停家数、小盘股中位数/均幅，
     输出四档客观压力等级（normal / elevated / stress / extreme），并提供破净高股息低估小盘参考样本。
3. 指数机械调仓冲击测算（复用 data/index_constituents.json + screener 5577 股宽表）
   - 内置年度 6 次主流指数调仓窗口日历（2/5/8/11 月 MSCI，6/12 月沪深300/中证500/中证1000）；
   - 支持用户输入官方公布的剔除/纳入名单及估算被动资金规模，自动计算冲击比例（估算被动金额 / 近20日日均成交额）
     并挂载站内基本面/异动排雷标签；同时基于现有成分股流通市值尾部生成潜在边缘股观察样本。
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import math
from typing import Any

import pandas as pd

from api import resilient_feeds, screener, store
from data_freshness import norm_date
import etf_flows as etf_flows_mod

CST = timezone(timedelta(hours=8))

DISCLAIMER = (
    "基于交易所公开份额、日K量价、股指期货基差与站内宽表统计，仅作客观监测与研究参考，"
    "不代表对具体资金主体的身份认定，也不构成任何投资建议或买卖指令。"
)

# 核心护盘/宽基观测 ETF 优先级分组
CORE_GUARD_INDEXES = ("沪深300", "上证50", "中证500", "中证1000", "创业板指", "科创50", "中证A500")
LARGE_CAP_INDEXES = {"沪深300", "上证50"}

# 年度固定指数调仓窗口定义（月 + 生效窗口规则说明）
REBALANCE_SCHEDULE_SPEC = [
    {"month": 2, "day": 28, "name": "MSCI 季度调整（2月）", "scope": "MSCI 中国 A 股指数", "kind": "msci"},
    {"month": 5, "day": 31, "name": "MSCI 半年度调整（5月）", "scope": "MSCI 中国 A 股指数（大调）", "kind": "msci"},
    {"month": 6, "day": 14, "name": "中证主流指数半年度调整（6月）", "scope": "沪深300 / 中证500 / 中证1000 / 上证50", "kind": "csi"},
    {"month": 8, "day": 31, "name": "MSCI 季度调整（8月）", "scope": "MSCI 中国 A 股指数", "kind": "msci"},
    {"month": 11, "day": 30, "name": "MSCI 半年度调整（11月）", "scope": "MSCI 中国 A 股指数（大调）", "kind": "msci"},
    {"month": 12, "day": 14, "name": "中证主流指数半年度调整（12月）", "scope": "沪深300 / 中证500 / 中证1000 / 上证50", "kind": "csi"},
]


def _fmt_date(raw: Any) -> str:
    d = norm_date(raw)
    return f"{d[:4]}-{d[4:6]}-{d[6:]}" if len(d) == 8 else str(raw or "")


def _safe_float(v: Any) -> float | None:
    if v is None or v == "":
        return None
    try:
        f = float(v)
        return None if (math.isnan(f) or math.isinf(f)) else f
    except (TypeError, ValueError):
        return None


def _bare(code: Any) -> str:
    s = str(code or "").strip().upper()
    if "." in s:
        return s.split(".")[0]
    if s.startswith(("SH", "SZ", "BJ")) and len(s) >= 8:
        return s[2:8]
    return s


def _intraday_volume_pace(now_cst: datetime | None = None) -> tuple[float, bool]:
    """Empirical A-share intraday cumulative volume fraction ∈ [0.10, 1.0].

    Returns (pace, is_trading_day_intraday). Outside 09:30–15:00 returns (1.0, False).
    """
    now = now_cst or datetime.now(CST)
    if now.weekday() >= 5:
        return 1.0, False
    mins = now.hour * 60 + now.minute
    if mins < 9 * 60 + 30 or mins >= 15 * 60:
        return 1.0, False
    # Piecewise empirical cumulative volume profile of A-share trading day
    if mins <= 10 * 60:
        t = (mins - (9 * 60 + 30)) / 30.0
        pace = 0.08 + 0.18 * t  # 0.08 -> 0.26
    elif mins <= 10 * 60 + 30:
        t = (mins - 10 * 60) / 30.0
        pace = 0.26 + 0.14 * t  # 0.26 -> 0.40
    elif mins <= 11 * 60 + 30:
        t = (mins - (10 * 60 + 30)) / 60.0
        pace = 0.40 + 0.18 * t  # 0.40 -> 0.58
    elif mins < 13 * 60:
        pace = 0.58  # lunch break
    elif mins <= 14 * 60:
        t = (mins - 13 * 60) / 60.0
        pace = 0.58 + 0.16 * t  # 0.58 -> 0.74
    elif mins <= 14 * 60 + 30:
        t = (mins - 14 * 60) / 30.0
        pace = 0.74 + 0.11 * t  # 0.74 -> 0.85
    else:
        t = (mins - (14 * 60 + 30)) / 30.0
        pace = 0.85 + 0.15 * t  # 0.85 -> 1.00
    return max(0.10, min(1.0, pace)), True


def _read_market_live_snap() -> dict[str, Any]:
    """Read 30s intraday market-live.json from quantplay cache if present."""
    try:
        from quantplay.server import intraday_data as live_mod  # noqa: PLC0415
        snap = live_mod.read_file("market-live.json")
        if isinstance(snap, dict):
            return snap
    except Exception:
        pass
    return {}


def _live_etf_snapshot(symbols: list[str] | None = None) -> tuple[dict[str, dict[str, Any]], str]:
    """Fetch real-time ETF quotes (price, pct_chg, amount_yi) via Tencent batch quote + market-live.json."""
    out: dict[str, dict[str, Any]] = {}
    asof = ""
    if symbols:
        try:
            batch = resilient_feeds.fetch_batch_quotes(symbols, ttl=15.0)
            for sym, q in (batch or {}).items():
                b = _bare(sym)
                if not b or not isinstance(q, dict):
                    continue
                qt = str(q.get("quote_time") or "")
                if len(qt) >= 14 and qt[:14].isdigit():
                    fmt_qt = f"{qt[:4]}-{qt[4:6]}-{qt[6:8]} {qt[8:10]}:{qt[10:12]}:{qt[12:14]}"
                    if fmt_qt > asof:
                        asof = fmt_qt
                out[b] = {
                    "price": _safe_float(q.get("price")),
                    "pct": _safe_float(q.get("pct_chg")),
                    "amount_yi": _safe_float(q.get("amount_yi")),
                }
        except Exception:
            pass
    snap = _read_market_live_snap()
    if snap:
        if not asof:
            asof = str(snap.get("quote_time") or snap.get("updated_at") or "")
        for r in snap.get("stocks") or []:
            if not isinstance(r, dict):
                continue
            b = _bare(r.get("code") or r.get("ts_code") or r.get("symbol"))
            if not b or b in out:
                continue
            amt_yi = _safe_float(r.get("amount_yi"))
            if amt_yi is None:
                amt = _safe_float(r.get("amount"))
                if amt is not None:
                    amt_yi = amt / 1e8 if amt > 1e5 else amt
            out[b] = {
                "price": _safe_float(r.get("price") or r.get("close")),
                "pct": _safe_float(r.get("pct_chg") or r.get("pct")),
                "amount_yi": amt_yi,
            }
    return out, asof


# ==================== 1. 宽基 ETF 异常放量与份额净申购监测 ====================

def compute_etf_guard_radar() -> dict[str, Any]:
    etf_raw = store.load_json("data/observatory/etf.json", {}) or {}
    flows_raw = store.load_json("data/observatory/etf_flows.json", {}) or {}
    cal = store.load_json("data/trading_calendar.json", {}) or {}

    rows = etf_raw.get("rows") or []
    asof_etf = norm_date(etf_raw.get("cutoff") or "")
    flow_cutoff = norm_date(flows_raw.get("cutoff") or "")

    # Precompute daily share net inflows (亿元) via existing etf_flows engine
    flow_map: dict[tuple[str, str], float] = {}
    latest_flow_by_sym: dict[str, dict[str, Any]] = {}
    try:
        flow_rows = flows_raw.get("rows") or []
        splits = flows_raw.get("splits") or {}
        if flow_rows and flow_cutoff:
            df_f = etf_flows_mod.daily_flows(flow_rows, cal, flow_cutoff, splits=splits)
            if not df_f.empty:
                for sym, grp in df_f.groupby("symbol"):
                    g = grp.sort_values("date")
                    valid_g = g[g["flow_yi"].notna()]
                    for _, rr in valid_g.tail(10).iterrows():
                        flow_map[(str(sym), str(rr["date"]))] = float(rr["flow_yi"])
                    if not valid_g.empty:
                        last_r = valid_g.iloc[-1]
                        sum_3d = float(valid_g.tail(3)["flow_yi"].sum())
                        sum_5d = float(valid_g.tail(5)["flow_yi"].sum())
                        latest_flow_by_sym[str(sym)] = {
                            "flow_date": _fmt_date(last_r["date"]),
                            "flow_1d_yi": round(float(last_r["flow_yi"]), 2),
                            "flow_3d_yi": round(sum_3d, 2),
                            "flow_5d_yi": round(sum_5d, 2),
                            "assets_yi": round(float(last_r["assets_yi"]), 1) if pd.notna(last_r["assets_yi"]) else None,
                        }
    except Exception:
        pass

    by_sym: dict[str, list[dict[str, Any]]] = {}
    for r in rows:
        if not isinstance(r, dict):
            continue
        sym = str(r.get("symbol") or "").strip().upper()
        d = norm_date(r.get("date"))
        amt = _safe_float(r.get("amount_yi"))
        if not sym or len(d) != 8 or amt is None:
            continue
        by_sym.setdefault(sym, []).append({
            "date": d,
            "close": _safe_float(r.get("close")),
            "amount_yi": amt,
            "change_pct": _safe_float(r.get("change_pct")),
            "name": str(r.get("name") or sym),
            "index": str(r.get("index") or ""),
        })

    live_map, live_asof = _live_etf_snapshot(list(by_sym.keys()))
    pace, is_intraday_window = _intraday_volume_pace()
    today_ymd = datetime.now(CST).strftime("%Y-%m-%d")
    live_is_today = bool(live_asof and live_asof.startswith(today_ymd))

    items: list[dict[str, Any]] = []
    latest_dates: list[str] = []
    any_live_etf = False
    for sym, hist in by_sym.items():
        hist.sort(key=lambda x: x["date"])
        if len(hist) < 5:
            continue
        last = hist[-1]
        latest_dates.append(last["date"])
        # Baseline: previous 20 sessions excluding latest (or up to available)
        prev = hist[-21:-1] if len(hist) > 20 else hist[:-1]
        avg20 = sum(x["amount_yi"] for x in prev) / len(prev) if prev else last["amount_yi"]
        avg20 = max(avg20, 0.01)

        cur_amt = last["amount_yi"]
        cur_pct = last["change_pct"]
        cur_close = last["close"]
        is_live = False
        b = _bare(sym)
        if b in live_map and live_map[b].get("amount_yi") is not None and live_map[b]["amount_yi"] > 0:
            cur_amt = float(live_map[b]["amount_yi"])
            if live_map[b].get("pct") is not None:
                cur_pct = live_map[b]["pct"]
            if live_map[b].get("price") is not None:
                cur_close = live_map[b]["price"]
            is_live = True
            any_live_etf = True

        # Pace-normalize intraday traded amount to full-day equivalent when in live trading session
        effective_pace = pace if (is_live and live_is_today and is_intraday_window) else 1.0
        projected_amt = cur_amt / effective_pace
        vol_ratio = projected_amt / avg20

        # Count consecutive surge days (vol_ratio >= 2.0x against trailing 20d avg)
        consec_2x = 0
        consec_3x = 0
        for idx in range(len(hist) - 1, max(-1, len(hist) - 11), -1):
            base_slice = hist[max(0, idx - 20):idx]
            if not base_slice:
                break
            b_avg = sum(x["amount_yi"] for x in base_slice) / len(base_slice)
            if b_avg <= 0:
                break
            r_val = hist[idx]["amount_yi"] / b_avg
            if r_val >= 2.0:
                consec_2x += 1
                if r_val >= 3.0:
                    consec_3x += 1
            else:
                break

        finfo = latest_flow_by_sym.get(sym) or {}
        items.append({
            "symbol": sym,
            "code": b,
            "name": last["name"],
            "index": last["index"],
            "is_large_cap": last["index"] in LARGE_CAP_INDEXES,
            "date": _fmt_date(last["date"]),
            "is_live": is_live,
            "close": round(cur_close, 3) if cur_close is not None else None,
            "change_pct": round(cur_pct, 2) if cur_pct is not None else None,
            "amount_yi": round(cur_amt, 2),
            "projected_amount_yi": round(projected_amt, 2),
            "avg20_amount_yi": round(avg20, 2),
            "vol_ratio_20d": round(vol_ratio, 2),
            "consec_2x_days": consec_2x,
            "consec_3x_days": consec_3x,
            "flow_date": finfo.get("flow_date") or "",
            "flow_1d_yi": finfo.get("flow_1d_yi"),
            "flow_3d_yi": finfo.get("flow_3d_yi"),
            "flow_5d_yi": finfo.get("flow_5d_yi"),
            "assets_yi": finfo.get("assets_yi"),
        })

    # Group aggregation by index family
    index_summary: list[dict[str, Any]] = []
    for idx_name in CORE_GUARD_INDEXES:
        group = [x for x in items if x["index"] == idx_name]
        if not group:
            continue
        tot_amt = sum(x["amount_yi"] for x in group)
        tot_proj = sum(x.get("projected_amount_yi", x["amount_yi"]) for x in group)
        tot_avg20 = sum(x["avg20_amount_yi"] for x in group)
        grp_ratio = tot_proj / max(tot_avg20, 0.01)
        f1 = [x["flow_1d_yi"] for x in group if x["flow_1d_yi"] is not None]
        f3 = [x["flow_3d_yi"] for x in group if x["flow_3d_yi"] is not None]
        max_consec2 = max((x["consec_2x_days"] for x in group), default=0)
        index_summary.append({
            "index": idx_name,
            "etf_count": len(group),
            "total_amount_yi": round(tot_amt, 2),
            "avg20_amount_yi": round(tot_avg20, 2),
            "vol_ratio_20d": round(grp_ratio, 2),
            "flow_1d_yi": round(sum(f1), 2) if f1 else None,
            "flow_3d_yi": round(sum(f3), 2) if f3 else None,
            "max_consec_2x_days": max_consec2,
            "is_large_cap": idx_name in LARGE_CAP_INDEXES,
        })

    # Core guard status (focus on 沪深300 & 上证50)
    large_items = [x for x in items if x["is_large_cap"]]
    large_tot_amt = sum(x["amount_yi"] for x in large_items)
    large_tot_proj = sum(x.get("projected_amount_yi", x["amount_yi"]) for x in large_items)
    large_avg20 = sum(x["avg20_amount_yi"] for x in large_items)
    large_ratio = large_tot_proj / max(large_avg20, 0.01) if large_items else 0.0
    large_f1_vals = [x["flow_1d_yi"] for x in large_items if x["flow_1d_yi"] is not None]
    large_f3_vals = [x["flow_3d_yi"] for x in large_items if x["flow_3d_yi"] is not None]
    large_f1 = round(sum(large_f1_vals), 2) if large_f1_vals else None
    large_f3 = round(sum(large_f3_vals), 2) if large_f3_vals else None
    surge_3x_count = sum(1 for x in large_items if x["vol_ratio_20d"] >= 3.0)
    consec_guard_days = max((x["consec_2x_days"] for x in large_items), default=0)

    if large_ratio >= 3.0 and (consec_guard_days >= 2 or (large_f1 is not None and large_f1 >= 30)):
        guard_level = "strong_inflow"
        guard_label = "大盘宽基连续异常放量 / 净申购确认"
        guard_hint = "沪深300/上证50核心ETF相对20日均量放大超3倍，且存在连续放量或显著份额净申购；可重点观察右侧承接与量能延续性。"
    elif large_ratio >= 2.2 or surge_3x_count >= 1 or (large_f1 is not None and large_f1 >= 50):
        guard_level = "watch"
        guard_label = "大盘宽基放量异动观察"
        guard_hint = "核心大盘宽基ETF出现明显放量或单日大额份额净申购，建议结合盘后份额变动与次日量能延续性确认，避免将单日恐慌互砍误判为持续承接。"
    elif large_f3 is not None and large_f3 <= -50:
        guard_level = "outflow"
        guard_label = "大盘宽基持续净赎回"
        guard_hint = "近3个交易日沪深300/上证50核心ETF累计净赎回较明显，注意大盘权重承接减弱。"
    else:
        guard_level = "normal"
        guard_label = "宽基成交与份额常态"
        guard_hint = "核心大盘宽基ETF成交额处于近20日正常区间，未触发异常放量托底观察条件。"

    items.sort(key=lambda x: (-x["vol_ratio_20d"], -x["amount_yi"]))
    trade_date = _fmt_date(max(latest_dates) if latest_dates else asof_etf)

    return {
        "trade_date": today_ymd if (any_live_etf and live_is_today) else trade_date,
        "flow_date": _fmt_date(flow_cutoff),
        "live_asof": live_asof,
        "is_live": any_live_etf and live_is_today,
        "pace_pct": round(pace * 100) if (any_live_etf and live_is_today and is_intraday_window) else 100,
        "level": guard_level,
        "label": guard_label,
        "hint": guard_hint,
        "summary": {
            "large_cap_amount_yi": round(large_tot_amt, 2),
            "large_cap_projected_yi": round(large_tot_proj, 2),
            "large_cap_avg20_yi": round(large_avg20, 2),
            "large_cap_vol_ratio": round(large_ratio, 2),
            "large_cap_flow_1d_yi": large_f1,
            "large_cap_flow_3d_yi": large_f3,
            "surge_3x_count": surge_3x_count,
            "consec_2x_days": consec_guard_days,
        },
        "index_summary": index_summary,
        "etfs": items,
        "disclosures": etf_flows_mod.DISCLOSURES,
    }


# ==================== 2. 极端流动性压力雷达（IM 贴水 + 市场广度 + 跌停） ====================

def _count_limit_down_from_screener() -> dict[str, Any]:
    """Count limit-down / big-drop stocks from screener universe (fast in-RAM numpy mask)."""
    out = {"limit_down_count": None, "drop_over_5_count": None, "small_cap_median_pct": None, "cash_cow_samples": []}
    try:
        df, _, _ = screener.get_view()
        if df is None or df.empty:
            return out
        pct = pd.to_numeric(df["pct"], errors="coerce")
        if "limit_status" in df.columns:
            out["limit_down_count"] = int((df["limit_status"] == "跌停").sum())
        else:
            out["limit_down_count"] = int((pct <= -9.8).sum())
        out["drop_over_5_count"] = int((pct <= -5.0).sum())

        # Small-cap proxy: circ_mv_yi <= 50 亿
        if "circ_mv_yi" in df.columns:
            cmv = pd.to_numeric(df["circ_mv_yi"], errors="coerce")
            sm = pct[(cmv > 0) & (cmv <= 50)].dropna()
            if len(sm) >= 50:
                out["small_cap_median_pct"] = round(float(sm.median()), 2)

            # Objective reference sample: non-ST, PB < 1, PE > 0, DV >= 3%, circ_mv <= 80亿
            pb = pd.to_numeric(df.get("pb"), errors="coerce")
            pe = pd.to_numeric(df.get("pe_ttm"), errors="coerce")
            dv = pd.to_numeric(df.get("dv_ttm"), errors="coerce")
            names = df["name"].astype(str) if "name" in df.columns else pd.Series("", index=df.index)
            mask = (
                (~names.str.contains("ST|退", case=False, na=False))
                & (cmv > 0) & (cmv <= 80)
                & (pb > 0) & (pb < 1.0)
                & (pe > 0) & (pe <= 20)
                & (dv >= 3.0)
            )
            sub = df.loc[mask].copy()
            if not sub.empty:
                sub = sub.sort_values(["dv_ttm", "pb"], ascending=[False, True]).head(12)
                for _, r in sub.iterrows():
                    out["cash_cow_samples"].append({
                        "code": str(r.get("code") or ""),
                        "name": str(r.get("name") or ""),
                        "sw_l2": str(r.get("sw_l2") or ""),
                        "price": _safe_float(r.get("price")),
                        "pct": _safe_float(r.get("pct")),
                        "pb": _safe_float(r.get("pb")),
                        "pe_ttm": _safe_float(r.get("pe_ttm")),
                        "dv_ttm": _safe_float(r.get("dv_ttm")),
                        "circ_mv_yi": _safe_float(r.get("circ_mv_yi")),
                    })
    except Exception:
        pass
    return out


def _clip(v: float, lo: float = 0.0, hi: float = 100.0) -> float:
    return max(lo, min(hi, v))


def compute_liquidity_stress_radar() -> dict[str, Any]:
    fut_raw = store.load_json("data/observatory/futures.json", {}) or {}
    derived = store.load_json("data/sentiment/derived.json", {}) or {}
    df_sent = store.load_csv("data/market_sentiment.csv")

    fut_rows = fut_raw.get("rows") or []
    fut_cutoff = norm_date(fut_raw.get("cutoff") or "")

    # 1. Read 30s live market snapshot & live CFFEX futures + index spots
    live_snap = _read_market_live_snap()
    live_trade_date = _fmt_date(live_snap.get("trade_date") or "")
    daily_ref_date = _fmt_date(fut_cutoff or derived.get("date") or "")
    # Guard: only use market-live.json when its trade_date is at least as fresh as the daily snapshot
    snap_is_fresh = bool(live_trade_date and (not daily_ref_date or live_trade_date >= daily_ref_date))
    live_stocks = (live_snap.get("stocks") if isinstance(live_snap.get("stocks"), list) else []) if snap_is_fresh else []
    live_indexes = (live_snap.get("indexes") if isinstance(live_snap.get("indexes"), list) else []) if snap_is_fresh else []
    live_quote_time = str(live_snap.get("quote_time") or live_snap.get("updated_at") or "") if snap_is_fresh else ""

    live_idx_by_tx: dict[str, dict[str, Any]] = {}
    for ix in live_indexes:
        if isinstance(ix, dict) and ix.get("tx_code"):
            live_idx_by_tx[str(ix["tx_code"]).lower()] = ix

    # Fallback batch quote for the 4 core futures spot indices if not in market-live.json
    spot_map_sym = {"IM": "000852.SH", "IC": "000905.SH", "IF": "000300.SH", "IH": "000016.SH"}
    spot_map_tx = {"IM": "sh000852", "IC": "sh000905", "IF": "sh000300", "IH": "sh000016"}
    live_spot_quotes: dict[str, dict[str, Any]] = {}
    missing_spots = [sym for p, sym in spot_map_sym.items() if spot_map_tx[p] not in live_idx_by_tx]
    if missing_spots:
        try:
            live_spot_quotes = resilient_feeds.fetch_batch_quotes(missing_spots, ttl=15.0)
        except Exception:
            live_spot_quotes = {}

    live_futs = resilient_feeds.fetch_live_cffex_futures(force=False)
    futures_is_live = False
    futures_quote_time = ""

    # Extract latest & recent history per prefix (IM, IC, IF, IH)
    by_prefix: dict[str, list[dict[str, Any]]] = {}
    for r in fut_rows:
        if not isinstance(r, dict):
            continue
        p = str(r.get("prefix") or "").upper()
        d = norm_date(r.get("date"))
        if not p or len(d) != 8:
            continue
        by_prefix.setdefault(p, []).append({**r, "date": d})

    futures_latest: list[dict[str, Any]] = []
    im_annual_pct: float | None = None
    im_main_contract = ""
    im_history: list[dict[str, Any]] = []
    im_hist_60d: list[float] = []

    today_date = datetime.now(CST).date()
    for prefix in ("IM", "IC", "IF", "IH"):
        rows_p = by_prefix.get(prefix) or []
        if not rows_p:
            continue
        max_d = max(x["date"] for x in rows_p)
        day_rows = [x for x in rows_p if x["date"] == max_d]
        non_exp = [x for x in day_rows if (int(x.get("days") or 0) >= 20)]
        pool_rows = non_exp or day_rows
        pool_rows.sort(key=lambda x: (_safe_float(x.get("open_interest")) or 0.0, _safe_float(x.get("days")) or 0.0), reverse=True)
        dom = pool_rows[0]

        contract = str(dom.get("contract") or "").upper()
        spot_val = _safe_float(dom.get("spot"))
        fut_val = _safe_float(dom.get("future"))
        days_left = int(dom.get("days") or 0)
        oi_val = _safe_float(dom.get("open_interest"))
        disc_val = _safe_float(dom.get("discount"))
        disc_pct = _safe_float(dom.get("discount_pct"))
        ann = _safe_float(dom.get("annual_pct"))
        row_is_live = False

        # Overlay real-time futures & real-time spot index
        lf = live_futs.get(contract)
        tx_k = spot_map_tx.get(prefix, "")
        ls_idx = live_idx_by_tx.get(tx_k) or live_spot_quotes.get(spot_map_sym.get(prefix, ""))
        live_spot_p = _safe_float((ls_idx or {}).get("price"))
        if lf and lf.get("price") and live_spot_p and live_spot_p > 0:
            fut_val = float(lf["price"])
            spot_val = float(live_spot_p)
            if lf.get("open_interest"):
                oi_val = float(lf["open_interest"])
            # Adjust remaining calendar days from last snapshot date to today
            try:
                last_dt = datetime.strptime(max_d, "%Y%m%d").date()
                delta_d = max(0, (today_date - last_dt).days)
                days_left = max(1, days_left - delta_d)
            except Exception:
                days_left = max(1, days_left)
            disc_val = spot_val - fut_val
            disc_pct = (disc_val / spot_val) * 100.0
            ann = disc_pct * 365.0 / max(days_left, 1)
            row_is_live = True
            futures_is_live = True
            if lf.get("quote_time") and lf["quote_time"] > futures_quote_time:
                futures_quote_time = str(lf["quote_time"])

        entry = {
            "prefix": prefix,
            "index": str(dom.get("index") or prefix),
            "contract": contract,
            "date": today_date.strftime("%Y-%m-%d") if row_is_live else _fmt_date(max_d),
            "is_live": row_is_live,
            "spot": round(spot_val, 2) if spot_val is not None else None,
            "future": round(fut_val, 2) if fut_val is not None else None,
            "discount": round(disc_val or 0.0, 2),
            "discount_pct": round(disc_pct, 2) if disc_pct is not None else None,
            "annual_pct": round(ann, 2) if ann is not None else None,
            "days": days_left,
            "open_interest": oi_val,
        }
        futures_latest.append(entry)

        if prefix == "IM":
            im_annual_pct = entry["annual_pct"]
            im_main_contract = entry["contract"]
            by_day: dict[str, list[dict[str, Any]]] = {}
            for x in rows_p:
                by_day.setdefault(x["date"], []).append(x)
            sorted_days = sorted(by_day.keys())
            for dd in sorted_days[-60:]:
                d_cands = [x for x in by_day[dd] if int(x.get("days") or 0) >= 20] or by_day[dd]
                cand = sorted(d_cands, key=lambda x: _safe_float(x.get("open_interest")) or 0.0, reverse=True)[0]
                a = _safe_float(cand.get("annual_pct"))
                if a is not None:
                    im_hist_60d.append(a)
            for dd in sorted_days[-20:]:
                d_cands = [x for x in by_day[dd] if int(x.get("days") or 0) >= 20] or by_day[dd]
                cand = sorted(d_cands, key=lambda x: _safe_float(x.get("open_interest")) or 0.0, reverse=True)[0]
                a = _safe_float(cand.get("annual_pct"))
                if a is not None:
                    im_history.append({"date": _fmt_date(dd), "annual_pct": round(a, 2), "contract": str(cand.get("contract") or "")})
            if row_is_live and im_annual_pct is not None:
                t_str = today_date.strftime("%Y-%m-%d")
                if not im_history or im_history[-1]["date"] != t_str:
                    im_history.append({"date": t_str, "annual_pct": round(im_annual_pct, 2), "contract": contract})
                else:
                    im_history[-1]["annual_pct"] = round(im_annual_pct, 2)

    im_percentile: float | None = None
    if im_annual_pct is not None and len(im_hist_60d) >= 5:
        im_percentile = round(sum(1 for x in im_hist_60d if x <= im_annual_pct) / len(im_hist_60d) * 100.0, 1)

    # 2. Market breadth, tail-crash & small-cap spread (prefer 30s live market-live.json!)
    sc_stats = _count_limit_down_from_screener()
    breadth_is_live = False
    up_count = 0
    down_count = 0
    total_stocks = 0
    median_pct: float | None = None
    limit_down_count: int | None = None
    drop_over_5_count: int | None = None
    small_cap_median: float | None = None
    hs300_pct: float | None = None
    total_amount_yi: float | None = None
    sent_date = ""

    # Get live HS300 pct_chg
    hs300_live = live_idx_by_tx.get("sh000300") or live_spot_quotes.get("000300.SH")
    if hs300_live and _safe_float(hs300_live.get("pct_chg")) is not None:
        hs300_pct = round(float(hs300_live["pct_chg"]), 2)

    if len(live_stocks) >= 1000:
        breadth_is_live = True
        sent_date = live_trade_date or today_date.strftime("%Y-%m-%d")
        live_pct_by_bare: dict[str, float] = {}
        pcts_all: list[float] = []
        ld_cnt = 0
        d5_cnt = 0
        up_c = 0
        dn_c = 0
        amt_sum = 0.0
        for row in live_stocks:
            if not isinstance(row, dict):
                continue
            p_val = _safe_float(row.get("pct_chg"))
            if p_val is None:
                continue
            pcts_all.append(p_val)
            b = _bare(row.get("code") or row.get("ts_code"))
            if b:
                live_pct_by_bare[b] = p_val
            if p_val > 0:
                up_c += 1
            elif p_val < 0:
                dn_c += 1
            if p_val <= -5.0:
                d5_cnt += 1
            if str(row.get("limit_status") or "") == "D":
                ld_cnt += 1
            a_val = _safe_float(row.get("amount_yi"))
            if a_val is not None:
                amt_sum += a_val

        total_stocks = len(pcts_all)
        up_count = up_c
        down_count = dn_c
        limit_down_count = ld_cnt
        drop_over_5_count = d5_cnt
        if pcts_all:
            pcts_all.sort()
            median_pct = round(pcts_all[len(pcts_all) // 2], 2)
        if amt_sum > 0:
            total_amount_yi = round(amt_sum, 1)

        # Compute real-time small-cap (circ_mv_yi <= 50亿) median by joining live pct with screener circ_mv_yi
        try:
            df_sc, _, _ = screener.get_view()
            if df_sc is not None and not df_sc.empty and "circ_mv_yi" in df_sc.columns:
                cmv = pd.to_numeric(df_sc["circ_mv_yi"], errors="coerce")
                small_codes = df_sc.loc[(cmv > 0) & (cmv <= 50), "code"].astype(str).tolist()
                sm_live = [live_pct_by_bare[_bare(c)] for c in small_codes if _bare(c) in live_pct_by_bare]
                if len(sm_live) >= 50:
                    sm_live.sort()
                    small_cap_median = round(sm_live[len(sm_live) // 2], 2)
        except Exception:
            pass
    else:
        # Fallback to daily snapshots
        breadth = derived.get("breadth") or {}
        down_count = int(breadth.get("down") or 0)
        up_count = int(breadth.get("up") or 0)
        median_pct = _safe_float(breadth.get("median_pct"))
        sent_date = _fmt_date(derived.get("date") or "")
        sent_limit_down: int | None = None
        if df_sent is not None and not df_sent.empty:
            s_sorted = df_sent.sort_values("date")
            last_s = s_sorted.iloc[-1]
            if not down_count and "down_count" in s_sorted.columns:
                down_count = int(last_s["down_count"] or 0)
            if not up_count and "up_count" in s_sorted.columns:
                up_count = int(last_s["up_count"] or 0)
            if "total_amount_yi" in s_sorted.columns:
                total_amount_yi = round(float(last_s["total_amount_yi"]), 1)
            if "limit_down" in s_sorted.columns and pd.notna(last_s["limit_down"]):
                sent_limit_down = int(last_s["limit_down"])
            if not sent_date:
                sent_date = _fmt_date(last_s["date"])
        total_stocks = max(up_count + down_count, 1)
        limit_down_count = sent_limit_down if sent_limit_down is not None else sc_stats["limit_down_count"]
        drop_over_5_count = sc_stats["drop_over_5_count"]
        small_cap_median = sc_stats["small_cap_median_pct"]

    if small_cap_median is None:
        small_cap_median = sc_stats["small_cap_median_pct"]

    down_ratio_pct = round(down_count / max(total_stocks, 1) * 100.0, 1) if total_stocks > 0 else None
    tail_drop_ratio_pct = (
        round((drop_over_5_count or 0) / max(total_stocks, 1) * 100.0, 2)
        if (drop_over_5_count is not None and total_stocks > 0)
        else None
    )
    size_spread_pct = (
        round(small_cap_median - hs300_pct, 2)
        if (small_cap_median is not None and hs300_pct is not None)
        else small_cap_median
    )

    # 3. Continuous 0~100 Liquidity Stress Index (LSI) across 4 orthogonal dimensionless dimensions
    # Dim 1: Hedging pressure (IM annualized basis level + 60D historical percentile)
    if im_annual_pct is not None:
        im_lvl = _clip((im_annual_pct - 2.0) / 16.0 * 100.0)
        s_im = round(0.6 * im_lvl + 0.4 * (im_percentile if im_percentile is not None else im_lvl), 1)
    else:
        s_im = 0.0

    # Dim 2: Market breadth selloff ratio (%)
    s_breadth = round(_clip(((down_ratio_pct or 0.0) - 35.0) / 55.0 * 100.0), 1) if down_ratio_pct is not None else 0.0

    # Dim 3: Tail crash density (pct of stocks down <= -5% + limit-down ratio)
    ld_ratio = ((limit_down_count or 0) / max(total_stocks, 1)) * 100.0
    s_tail = round(_clip(((tail_drop_ratio_pct or 0.0) / 10.0) * 70.0 + (ld_ratio / 3.0) * 30.0), 1)

    # Dim 4: Small-cap liquidity squeeze (Small-cap median minus HS300; negative = small-cap bleed)
    if size_spread_pct is not None:
        s_spread = round(_clip((-size_spread_pct) / 4.5 * 100.0), 1)
    else:
        s_spread = 0.0

    lsi_score = round(0.25 * s_im + 0.25 * s_breadth + 0.25 * s_tail + 0.25 * s_spread, 1)

    checks = [
        {
            "key": "im_discount",
            "label": "对冲端压力（IM 年化贴水）",
            "current": f"{im_annual_pct:+.2f}%" if im_annual_pct is not None else "暂无",
            "sub_label": f"60日分位 {im_percentile:.0f}%" if im_percentile is not None else (im_main_contract or "—"),
            "score": s_im,
            "hit": s_im >= 75,
            "warn": s_im >= 50,
        },
        {
            "key": "broad_selloff",
            "label": "广度失血（全市场下跌占比）",
            "current": f"{down_ratio_pct:.1f}%" if down_ratio_pct is not None else "暂无",
            "sub_label": f"涨 {up_count} / 跌 {down_count}",
            "score": s_breadth,
            "hit": s_breadth >= 75,
            "warn": s_breadth >= 50,
        },
        {
            "key": "limit_down",
            "label": "尾端踩踏（重挫≤-5% / 跌停）",
            "current": f"{tail_drop_ratio_pct:.1f}%" if tail_drop_ratio_pct is not None else "暂无",
            "sub_label": f"重挫 {drop_over_5_count if drop_over_5_count is not None else '—'} · 跌停 {limit_down_count if limit_down_count is not None else '—'} 家",
            "score": s_tail,
            "hit": s_tail >= 75,
            "warn": s_tail >= 50,
        },
        {
            "key": "small_cap_drop",
            "label": "小微盘抽血（小盘−沪深300）",
            "current": f"{size_spread_pct:+.2f}%" if size_spread_pct is not None else "暂无",
            "sub_label": f"小盘 {small_cap_median:+.2f}% / 300 {hs300_pct:+.2f}%" if (small_cap_median is not None and hs300_pct is not None) else "相对大盘超额",
            "score": s_spread,
            "hit": s_spread >= 75,
            "warn": s_spread >= 50,
        },
    ]

    if lsi_score >= 75 or (s_tail >= 80 and s_spread >= 70):
        stress_level = "extreme"
        stress_label = f"极端踩踏预警 · LSI {lsi_score:.0f}"
        stress_hint = "四维流动性压力指数进入高位红区（贴水扩大/尾端重挫/小微盘失血共振），请优先排查系统性风险，观察跌停打开率与宽基放量承接。"
    elif lsi_score >= 55:
        stress_level = "stress"
        stress_label = f"流动性承压 · LSI {lsi_score:.0f}"
        stress_hint = "对冲端贴水或小微盘剪刀差明显走阔，建议收紧高弹性小盘仓位暴露，跟踪尾端重挫占比是否收敛。"
    elif lsi_score >= 30:
        stress_level = "elevated"
        stress_label = f"结构分歧 · LSI {lsi_score:.0f}"
        stress_hint = "单项压力因子偏高（如贴水处于近期偏高分位或大小盘分化），未构成全市场流动性冲击，保持常规风控。"
    else:
        stress_level = "normal"
        stress_label = f"流动性宽松 · LSI {lsi_score:.0f}"
        stress_hint = "期货基差、市场广度、尾端重挫与大小盘剪刀差均处于健康区间，无流动性踩踏迹象。"

    return {
        "trade_date": sent_date or _fmt_date(fut_cutoff),
        "futures_date": today_date.strftime("%Y-%m-%d") if futures_is_live else _fmt_date(fut_cutoff),
        "is_live": breadth_is_live or futures_is_live,
        "breadth_is_live": breadth_is_live,
        "futures_is_live": futures_is_live,
        "live_asof": live_quote_time or futures_quote_time,
        "lsi_score": lsi_score,
        "level": stress_level,
        "label": stress_label,
        "hint": stress_hint,
        "summary": {
            "lsi_score": lsi_score,
            "im_contract": im_main_contract,
            "im_annual_pct": im_annual_pct,
            "im_percentile": im_percentile,
            "down_count": down_count,
            "up_count": up_count,
            "total_stocks": total_stocks,
            "down_ratio_pct": down_ratio_pct,
            "median_pct": round(median_pct, 2) if median_pct is not None else None,
            "small_cap_median_pct": small_cap_median,
            "hs300_pct": hs300_pct,
            "size_spread_pct": size_spread_pct,
            "limit_down_count": limit_down_count,
            "drop_over_5_count": drop_over_5_count,
            "tail_drop_ratio_pct": tail_drop_ratio_pct,
            "total_amount_yi": total_amount_yi,
        },
        "checks": checks,
        "futures": futures_latest,
        "im_history": im_history,
        "cash_cow_samples": sc_stats["cash_cow_samples"],
    }


# ==================== 3. 指数机械调仓冲击测算（策略二） ====================

def get_rebalance_calendar(today: date | None = None) -> list[dict[str, Any]]:
    ref = today or datetime.now().date()
    events: list[dict[str, Any]] = []
    for yr in (ref.year, ref.year + 1):
        for spec in REBALANCE_SCHEDULE_SPEC:
            # Handle month-end safely
            m, d = spec["month"], spec["day"]
            if m == 2:
                d = 29 if (yr % 4 == 0 and (yr % 100 != 0 or yr % 400 == 0)) else 28
            dt_obj = date(yr, m, d)
            delta = (dt_obj - ref).days
            if delta < -10:
                continue
            events.append({
                "date": dt_obj.isoformat(),
                "days_left": delta,
                "name": spec["name"],
                "scope": spec["scope"],
                "kind": spec["kind"],
                "status": "window_open" if 0 <= delta <= 14 else ("passed" if delta < 0 else "upcoming"),
            })
    events.sort(key=lambda x: x["date"])
    return events[:6]


def _load_abnormal_map() -> dict[str, str]:
    abn = store.load_json("data/speculation/abnormal_monitor.json", {}) or {}
    out: dict[str, str] = {}
    for key, label in (("tomorrow_watch", "明日可触异动"), ("today_triggered", "今日触发异动")):
        for r in abn.get(key) or []:
            b = _bare(r.get("code"))
            if b:
                out[b] = label
    return out


def compute_rebalance_impact(
    items: list[dict[str, Any]] | None = None,
    *,
    index_code: str = "000300.SH",
    default_passive_yi: float = 15.0,
) -> dict[str, Any]:
    """Calculate passive flow impact ratio (estimated passive flow / 20d avg amount) + fundamental risk tags.

    If `items` is empty, automatically surfaces the smallest-cap tail constituents of `index_code`
    as an illustrative watchlist of potential index-rebalance edge candidates.
    """
    calendar = get_rebalance_calendar()
    df, info, _ = screener.get_view()
    abn_map = _load_abnormal_map()

    rows_out: list[dict[str, Any]] = []
    mode = "custom"

    if df is None or df.empty:
        return {
            "ok": True,
            "mode": mode,
            "trade_date": "",
            "calendar": calendar,
            "rows": [],
            "disclaimer": DISCLAIMER,
        }

    # Build fast lookup by bare code and name
    records = df.to_dict("records")
    by_bare: dict[str, dict[str, Any]] = {}
    by_name: dict[str, dict[str, Any]] = {}
    for r in records:
        b = _bare(r.get("code"))
        if b:
            r["_bare"] = b
            by_bare[b] = r
        nm = str(r.get("name") or "").strip()
        if nm:
            by_name[nm] = r

    target_entries: list[dict[str, Any]] = []
    if items:
        for it in items[:60]:
            if not isinstance(it, dict):
                continue
            raw_sym = str(it.get("code") or it.get("symbol") or it.get("query") or "").strip()
            if not raw_sym:
                continue
            est_yi = _safe_float(it.get("passive_yi"))
            if est_yi is None or est_yi <= 0:
                est_yi = default_passive_yi
            direction = str(it.get("direction") or "out").lower()
            if direction not in ("out", "in"):
                direction = "out"
            target_entries.append({"query": raw_sym, "passive_yi": est_yi, "direction": direction})
    else:
        mode = "tail_watch"
        ic = store.load_json("data/index_constituents.json", {}) or {}
        const_map = ic.get("constituents") or {}
        members = const_map.get(index_code) or const_map.get("000300.SH") or []
        member_bares = {_bare(m) for m in members}
        sub = [by_bare[b] for b in member_bares if b in by_bare and (_safe_float(by_bare[b].get("total_mv_yi")) or 0) > 0]
        sub.sort(key=lambda r: _safe_float(r.get("total_mv_yi")) or 0.0)
        # Estimate passive size proportional to index tracking scale
        scale_map = {"000300.SH": 12.0, "000905.SH": 4.5, "000852.SH": 2.5, "000016.SH": 10.0}
        est = scale_map.get(index_code, default_passive_yi)
        for r in sub[:15]:
            target_entries.append({"query": str(r["_bare"]), "passive_yi": est, "direction": "out"})

    for ent in target_entries:
        q = ent["query"]
        rec = by_bare.get(_bare(q))
        if rec is None:
            rec = by_name.get(q)
        if rec is None:
            continue
        code = str(rec.get("code") or "")
        bare = str(rec["_bare"])
        name = str(rec.get("name") or code)
        amt_yi = _safe_float(rec.get("amount_yi")) or 0.0
        vol_ratio = _safe_float(rec.get("volume_ratio")) or 1.0
        # Approximate 20d avg amount using current amount / volume_ratio when explicit avg20 is absent
        est_avg20_yi = amt_yi / max(vol_ratio, 0.25) if amt_yi > 0 else 0.0
        est_avg20_yi = max(est_avg20_yi, 0.05)

        passive_yi = float(ent["passive_yi"])
        impact_days = passive_yi / est_avg20_yi
        impact_pct = impact_days * 100.0

        # Fundamental & risk screening tags
        risk_tags: list[str] = []
        pe = _safe_float(rec.get("pe_ttm"))
        pb = _safe_float(rec.get("pb"))
        dv = _safe_float(rec.get("dv_ttm"))
        ret_20 = _safe_float(rec.get("ret_20"))
        if "ST" in name.upper() or "退" in name:
            risk_tags.append("ST/退市风险")
        if pe is None or pe <= 0:
            risk_tags.append("TTM亏损")
        elif pe > 80:
            risk_tags.append("高估值(PE>80)")
        if bare in abn_map:
            risk_tags.append(abn_map[bare])
        if ret_20 is not None and ret_20 <= -20:
            risk_tags.append("近20日深跌(核查基本面)")

        clean_fundamental = len(risk_tags) == 0
        rows_out.append({
            "code": code,
            "name": name,
            "sw_l2": str(rec.get("sw_l2") or ""),
            "direction": ent["direction"],
            "price": _safe_float(rec.get("price")),
            "pct": _safe_float(rec.get("pct")),
            "total_mv_yi": round(_safe_float(rec.get("total_mv_yi")) or 0.0, 1),
            "amount_yi": round(amt_yi, 2),
            "est_avg20_yi": round(est_avg20_yi, 2),
            "passive_yi": round(passive_yi, 2),
            "impact_days": round(impact_days, 2),
            "impact_pct": round(impact_pct, 1),
            "pe_ttm": round(pe, 1) if pe is not None else None,
            "pb": round(pb, 2) if pb is not None else None,
            "dv_ttm": round(dv, 2) if dv is not None else None,
            "risk_tags": risk_tags,
            "clean_fundamental": clean_fundamental,
        })

    rows_out.sort(key=lambda x: (-x["impact_days"], -x["passive_yi"]))
    return {
        "ok": True,
        "mode": mode,
        "index_code": index_code,
        "trade_date": str(info.get("trade_date") or ""),
        "calendar": calendar,
        "rows": rows_out,
        "disclaimer": DISCLAIMER,
    }


# ==================== 4. 综合雷达总览 Payload ====================

def get_institution_radar_payload() -> dict[str, Any]:
    etf_guard = compute_etf_guard_radar()
    liquidity = compute_liquidity_stress_radar()
    calendar = get_rebalance_calendar()
    upcoming = [e for e in calendar if e["days_left"] >= 0]
    next_rebal = upcoming[0] if upcoming else (calendar[0] if calendar else None)

    # Overall top-level status pill for Cockpit
    if liquidity["level"] == "extreme":
        overall_level = "danger"
        overall_badge = "极端流动性预警"
    elif etf_guard["level"] == "strong_inflow":
        overall_level = "guard"
        overall_badge = "宽基连续放量观察"
    elif liquidity["level"] == "stress" or etf_guard["level"] == "watch":
        overall_level = "warning"
        overall_badge = "机构/流动性异动观察"
    else:
        overall_level = "normal"
        overall_badge = "机构与流动性常态"

    return {
        "ok": True,
        "trade_date": etf_guard.get("trade_date") or liquidity.get("trade_date") or "",
        "asof": etf_guard.get("live_asof") or etf_guard.get("trade_date") or "",
        "overall": {
            "level": overall_level,
            "badge": overall_badge,
        },
        "etf_guard": etf_guard,
        "liquidity_stress": liquidity,
        "next_rebalance": next_rebal,
        "rebalance_calendar": calendar,
        "disclaimer": DISCLAIMER,
    }
