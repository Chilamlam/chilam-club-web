"""Agent-Native stock review & quant research service layer for Chilam Club.

Provides 6 high-signal, token-efficient, Point-in-Time tools built on top of
Chilam Club's existing structured archives, exchange abnormal-rule engine,
strategy playbooks, and neutral-language guardrails:

1. get_market_regime      - Market weather fingerprint (4-dim relay temp, breadth, volume, flows)
2. get_theme_and_pools    - Point-in-Time THS theme attribution, limit-up ladder & 6 strategy pools
3. calc_abnormal_boundary - Exact A-share ordinary/severe abnormal price boundaries & diffusion
4. get_stock_dossier      - Compact holographic stock pack (tech, themes, archive trail, bond, abnormal)
5. run_pool_event_study   - Regime-conditioned event study backtest with mandatory anti-bias audit
6. get_methodology_and_lint - 181 methodology / playbook lookup + research note discipline linter
"""
from __future__ import annotations

from datetime import datetime, timedelta
from functools import lru_cache
import json
import math
import os
from pathlib import Path
import re
import threading
import time
from typing import Any

import numpy as np
import pandas as pd

import abnormal_scanner
import abnormal_windows as aw
from api import industry_drill, services, store
from api.store import ROOT, load_csv, load_json, norm_symbol, round_num, sanitize
from data_freshness import norm_date
from ladder_themes import attribution_for, source_status_text
import review_language
import strategy_playbooks as playbooks

DISCLAIMER = "基于公开盘面统计与站内归档事实，仅作研究、复盘与假设检验参考，不构成投资建议或收益承诺。"

STANDARD_POOL_KEYS = (
    "pool_10am_first",
    "pool_2b_pk",
    "pool_ice_rebound",
    "pool_ma6_pullback",
    "pool_rubbing_breakout",
    "pool_trend_catchup",
)
SCORECARD_STRATEGIES = ("rps", "breakout", "etf")

# Discipline & anti-hallucination rules for Agent-authored research notes
_BANNED_PHRASE_RULES: list[tuple[re.Pattern[str], str, str]] = [
    (re.compile(r"主力(?:洗盘|吸筹|出货|意图|护盘|拉升|建仓|做多)"), "主观资金意图臆测", "改用可核对的量价、换手、封单或龙虎榜席位事实"),
    (re.compile(r"(?:必然|一定|肯定|稳赚|必涨|稳赢|极高概率|极易弱转强|高潮次日必)"), "确定性/收益承诺表述", "改为历史条件统计或待次日核对的观察假设"),
    (re.compile(r"(?:强烈推荐|建议买入|直接满仓|梭哈|抄底买入|闭眼买|目标价\s*\d)"), "直接买卖指令或目标价", "改为触发条件、观察区间与失效边界"),
    (re.compile(r"(?:高盈亏比|黄金买点|绝佳低吸|送钱行情)"), "未经验证的收益评价", "列出具体止损参考距离或历史分档统计"),
    (re.compile(r"(?:烂而不弱|狗啃板|试盘洗盘)"), "旧版情绪化黑话", "改为客观形态描述（如：盘中多次炸板回封、长上影/长下影组合）"),
    (re.compile(r"(?:样本不足.*噪音|少于\s*\d+\s*只.*噪音)"), "错误丢弃高位小样本", "高位连板天然小样本，应逐只核对而非判为噪音"),
]

_REQUIRED_DISCIPLINE_SECTIONS: list[tuple[str, str, re.Pattern[str]]] = [
    ("trigger", "触发/确认条件", re.compile(r"(?:触发|确认条件|观察条件|入场前提|站稳|承接条件|核对时点)")),
    ("invalidation", "失效/反证条件", re.compile(r"(?:失效|反证|证伪|放弃条件|否定条件|止损|跌破.*放弃|不成立)")),
    ("liquidity_or_risk", "流动性/交易边界或风险约束", re.compile(r"(?:流动性|可成交|一字板|跌停|滑点|异动|公告风险|风险约束|仓位约束|停牌)")),
    ("asof_provenance", "数据日期/事实口径", re.compile(r"(?:20\d{2}[-/年]\d{1,2}|截至|收盘|归档|口径|数据日期|asof)", re.I)),
]


def _fmt_date(raw: Any) -> str:
    d = norm_date(raw)
    return f"{d[:4]}-{d[4:6]}-{d[6:]}" if len(d) == 8 else str(raw or "")


def _open_dates_raw() -> list[str]:
    cal = load_json("data/trading_calendar.json", {})
    raw_dates = cal.get("open_dates") or cal.get("dates") or cal.get("trading_days") or (cal if isinstance(cal, list) else [])
    return sorted({norm_date(d) for d in raw_dates if len(norm_date(d)) == 8})


def _expected_trade_date(now_bj: datetime | None = None) -> tuple[str, str]:
    """Return (expected_live_or_eod_date, expected_eod_date) in YYYYMMDD per A-share calendar."""
    now_bj = now_bj or services.beijing_now()
    today = now_bj.strftime("%Y%m%d")
    hm = now_bj.strftime("%H:%M")
    cal = _open_dates_raw()
    if not cal:
        return today, today
    le_today = [d for d in cal if d <= today]
    lt_today = [d for d in cal if d < today]
    prev_td = lt_today[-1] if lt_today else (le_today[-1] if le_today else today)
    if today in cal:
        # Before 09:25 market hasn't opened yet; after 15:10 EOD should be today
        exp_live = today if hm >= "09:25" else prev_td
        exp_eod = today if hm >= "15:10" else prev_td
        return exp_live, exp_eod
    latest_open = le_today[-1] if le_today else cal[-1]
    return latest_open, latest_open


def _trading_day_lag(data_date_raw: str, ref_date_raw: str) -> int | None:
    d = norm_date(data_date_raw)
    r = norm_date(ref_date_raw)
    if len(d) != 8 or len(r) != 8:
        return None
    if d >= r:
        return 0
    cal = _open_dates_raw()
    if not cal:
        return None
    return sum(1 for x in cal if d < x <= r)


def _are_adjacent_trading_days(prev_raw: str, curr_raw: str) -> bool:
    p = norm_date(prev_raw)
    c = norm_date(curr_raw)
    if len(p) != 8 or len(c) != 8 or p >= c:
        return False
    cal = _open_dates_raw()
    if p in cal and c in cal:
        return cal.index(c) - cal.index(p) == 1
    return False


def _envelope(
    data: Any,
    *,
    asof: str,
    trade_date: str,
    provenance: str,
    caveats: list[str] | None = None,
    data_quality: str = "complete",
    session_mode: str | None = None,
    freshness_verdict: str | None = None,
    agent_warning: str | None = None,
    is_live_data: bool = False,
) -> dict[str, Any]:
    now_bj = services.beijing_now()
    clock_str = now_bj.strftime("%Y-%m-%d %H:%M:%S")
    sess = session_mode or services._session_mode(now_bj).get("mode") or "postmarket"
    td_raw = norm_date(trade_date)
    exp_live, exp_eod = _expected_trade_date(now_bj)
    ref_td = exp_live if (sess == "intraday" or is_live_data) else exp_eod
    lag = _trading_day_lag(td_raw, ref_td) if td_raw else None

    # Auto-classify freshness unless explicitly supplied (e.g. historical_pit / reference_only)
    if freshness_verdict is None:
        if sess == "historical_pit":
            freshness_verdict = "historical_pit"
        elif not td_raw:
            freshness_verdict = "reference_only"
        elif is_live_data and lag == 0:
            freshness_verdict = "current_live"
        elif lag == 0:
            freshness_verdict = "current_eod"
        else:
            freshness_verdict = "stale_archive"

    is_current = freshness_verdict in ("current_live", "current_eod")
    warn = agent_warning
    if warn is None and freshness_verdict == "stale_archive" and td_raw:
        lag_txt = f"（落后 {lag} 个交易日）" if lag is not None and lag > 0 else ""
        warn = (
            f"⚠️ 时效警告：当前北京时间 {clock_str}，本结果数据仅更新至 {_fmt_date(td_raw)}{lag_txt}，"
            f"并非当前交易日（{_fmt_date(ref_td)}）实时盘面！回复用户时必须在首句明示数据日期，严禁将历史归档说成“今天”。"
        )

    eff_quality = data_quality
    if freshness_verdict == "stale_archive" and eff_quality == "complete":
        eff_quality = "stale"

    return sanitize({
        "meta": {
            "clock_time": clock_str,
            "asof": asof or _fmt_date(td_raw),
            "trade_date": _fmt_date(td_raw),
            "expected_trade_date": _fmt_date(ref_td),
            "lag_trading_days": lag,
            "is_current_day": is_current,
            "freshness_verdict": freshness_verdict,
            "session_mode": sess,
            "data_quality": eff_quality,
            "provenance": provenance,
            "agent_warning": warn,
            "caveats": caveats or [],
            "disclaimer": DISCLAIMER,
        },
        "data": data,
    })


def _to_aw_symbol(code: str) -> str:
    """Convert 002242.SZ / 300703 / sz300703 to abnormal_windows symbol (e.g. sz300703)."""
    s = str(code or "").strip().lower()
    if re.fullmatch(r"(sh|sz|bj)\d{6}", s):
        return s
    ns = norm_symbol(code)
    if "." in ns:
        num, ex = ns.split(".", 1)
        return f"{ex.lower()}{num}"
    return s


def _resolve_symbol_query(symbol: str) -> tuple[str, dict[str, Any] | None]:
    """Resolve ticker code, prefixed symbol, or Chinese stock name into (ts_code, local_info)."""
    raw = str(symbol or "").strip()
    if not raw:
        return "", None
    stocks, _ = store.get_indexes()
    # Direct normalized match
    cand = norm_symbol(raw)
    for s in stocks:
        if s["code"] == cand or s["short"] == raw.upper() or s["name"] == raw:
            return s["code"], s
    # Prefix form sz300703 -> 300703.SZ
    m = re.fullmatch(r"(sh|sz|bj)(\d{6})", raw.lower())
    if m:
        ts = f"{m.group(2)}.{m.group(1).upper()}"
        for s in stocks:
            if s["code"] == ts:
                return ts, s
        return ts, None
    # Fallback universe search (name / pinyin / fuzzy)
    hits = store.search_universe(raw, limit=5)
    if hits:
        best = hits[0]
        for s in stocks:
            if s["code"] == best["code"]:
                return s["code"], s
        return best["code"], best
    return cand or raw.upper(), None


def _available_dates_in_dir(rel_dir: str, suffix: str = ".json") -> list[str]:
    p = ROOT / rel_dir
    if not p.is_dir():
        return []
    return sorted([f.stem for f in p.glob(f"*{suffix}") if f.stem.isdigit()], reverse=True)


_BREADTH_LOCK = threading.Lock()
_BREADTH_CACHE: tuple[tuple, dict[str, dict[str, Any]]] = ((), {})


def _breadth_lookup() -> dict[str, dict[str, Any]]:
    """Build date(YYYYMMDD) -> market breadth & volume regime map strictly from local CSVs (mtime-cached)."""
    global _BREADTH_CACHE
    rev = (store._resolve("data/sentiment/breadth_history.csv")[1], store._resolve("data/market_sentiment.csv")[1])
    with _BREADTH_LOCK:
        if _BREADTH_CACHE[0] == rev and _BREADTH_CACHE[1]:
            return _BREADTH_CACHE[1]
    out: dict[str, dict[str, Any]] = {}
    df_b = load_csv("data/sentiment/breadth_history.csv")
    if not df_b.empty:
        for r in df_b.to_dict("records"):
            d = norm_date(r.get("date"))
            if not d:
                continue
            up = int(r.get("up") or 0)
            down = int(r.get("down") or 0)
            tot = up + down
            up_ratio = (up / tot * 100.0) if tot > 0 else None
            out[d] = {
                "date": d,
                "up": up,
                "down": down,
                "up_ratio_pct": round_num(up_ratio, 2),
                "limit_up": int(r.get("limit_up") or 0),
                "limit_down": int(r.get("limit_down") or 0),
                "mean_pct": round_num(r.get("mean_pct"), 2),
                "median_pct": round_num(r.get("median_pct"), 2),
            }

    df_s = load_csv("data/market_sentiment.csv")
    if not df_s.empty:
        df_s = df_s.copy()
        date_col = "date" if "date" in df_s.columns else df_s.columns[0]
        df_s["_d"] = df_s[date_col].map(norm_date)
        df_s = df_s[df_s["_d"] != ""].sort_values("_d")
        amt_col = next((c for c in ("total_amount", "amount_yi", "amount", "turnover_yi") if c in df_s.columns), None)
        if amt_col:
            vals = pd.to_numeric(df_s[amt_col], errors="coerce")
            # Normalize to 亿元 if raw appears to be in 元 or 千元
            if vals.dropna().median() > 1e6:
                vals = vals / 1e8
            ma20 = vals.rolling(20, min_periods=5).mean()
            df_s["_amt_yi"] = vals
            df_s["_vol_ratio"] = vals / ma20.replace(0, np.nan)
        for r in df_s.to_dict("records"):
            d = r["_d"]
            rec = out.setdefault(d, {"date": d})
            if amt_col and pd.notna(r.get("_amt_yi")):
                rec["amount_yi"] = round_num(r["_amt_yi"], 2)
                rec["vol_ratio_20d"] = round_num(r.get("_vol_ratio"), 2)
            if "up_ratio_pct" not in rec or rec["up_ratio_pct"] is None:
                up = r.get("up_count") or r.get("up")
                down = r.get("down_count") or r.get("down")
                if pd.notna(up) and pd.notna(down) and (float(up) + float(down)) > 0:
                    rec["up"] = int(up)
                    rec["down"] = int(down)
                    rec["up_ratio_pct"] = round_num(float(up) / (float(up) + float(down)) * 100.0, 2)
    with _BREADTH_LOCK:
        _BREADTH_CACHE = (rev, out)
    return out


# ==================== TOOL 1: get_market_regime ====================

def get_market_regime(trade_date: str | None = None, include_capital: bool = True) -> dict[str, Any]:
    """Return a compact, Point-in-Time market regime & relay temperature fingerprint."""
    req_d = norm_date(trade_date) if trade_date else ""
    breadth_map = _breadth_lookup()
    latest_avail = max(breadth_map.keys()) if breadth_map else ""

    # Historical Point-in-Time branch (strictly <= req_d, zero lookahead)
    if req_d and (not latest_avail or req_d < latest_avail):
        b = breadth_map.get(req_d)
        ep_path = ROOT / "data" / "evening_plan" / "history" / f"{req_d}.json"
        ep = review_language.current_wording(load_json(f"data/evening_plan/history/{req_d}.json", {})) if ep_path.is_file() else {}
        df_l = load_csv("data/sentiment/ladder_history.csv")
        ladder_max = None
        ladder_cnt = 0
        if not df_l.empty:
            df_l_d = df_l[df_l["date"].astype(str).map(norm_date) == req_d]
            ladder_cnt = int(len(df_l_d))
            if ladder_cnt > 0:
                ladder_max = int(pd.to_numeric(df_l_d["limit_times"], errors="coerce").max())

        if not b and not ep and ladder_cnt == 0:
            return _envelope(
                {"found": False, "requested_date": _fmt_date(req_d), "available_range": [_fmt_date(min(breadth_map)), _fmt_date(latest_avail)] if breadth_map else []},
                asof=_fmt_date(req_d),
                trade_date=req_d,
                provenance="historical_archive_pit",
                data_quality="missing",
                caveats=["该日期暂无站内归档数据，未用邻近日期前填或猜测。"],
                session_mode="historical_pit",
            )

        up_ratio = (b or {}).get("up_ratio_pct")
        regime_label = (
            "普涨偏暖" if up_ratio is not None and up_ratio >= 65
            else "结构分化" if up_ratio is not None and up_ratio >= 45
            else "弱势分化" if up_ratio is not None and up_ratio >= 25
            else "普跌冰点" if up_ratio is not None
            else "未知"
        )
        payload = {
            "found": True,
            "mode": "historical_point_in_time",
            "regime_label": regime_label,
            "breadth": b or {},
            "ladder": {"limit_up_archived": ladder_cnt, "max_height": ladder_max},
            "cycle_and_laws": ep.get("cycle_and_laws") if ep else None,
            "pool_counts": {k: int((v or {}).get("count") or len((v or {}).get("items") or [])) for k, v in (ep.get("pools") or {}).items()} if ep else None,
        }
        return _envelope(
            payload,
            asof=_fmt_date(req_d),
            trade_date=req_d,
            provenance="historical_archive_pit",
            data_quality="complete" if (b and ep) else "partial",
            caveats=["严格按历史截止日读取归档（Point-in-Time），不包含该日之后的任何价格或事后修正数据。"],
            session_mode="historical_pit",
        )

    # Latest / live branch — strictly enforce date alignment, NEVER mix stale intraday with EOD!
    now_bj = services.beijing_now()
    sess = services._session_mode(now_bj)
    is_trading = str(sess.get("phase") or "") in ("集合竞价", "交易中")
    exp_live, _ = _expected_trade_date(now_bj)

    live_snap = services.live_mod.read_file("market-live.json")
    live_td, live_qt, live_map = services._live_stock_map(live_snap)
    live_stale, live_age_min = _compute_staleness(live_qt, live_td, now_bj, is_trading)
    # A snapshot is valid live ONLY if its trade_date matches expected current trading day and is not stale
    live_is_valid = bool(live_map) and bool(live_td) and (live_td == exp_live) and (not live_stale)

    derived = load_json("data/sentiment/derived.json", {})
    ladder = load_json("data/limit_ladder.json", {})
    ladder_date = norm_date(ladder.get("date"))
    rot = load_json("data/sector_rotation/analysis.json", {})
    ind_sig = load_json("data/industry_signal/signal.json", {})
    pub = services._publication_overview()
    eod_date_raw = norm_date(derived.get("date") or ladder_date or pub.get("asof_raw") or latest_avail)

    stale_intraday_snapshot = None
    if live_map and not live_is_valid:
        stale_intraday_snapshot = {
            "trade_date": _fmt_date(live_td),
            "quote_time": live_qt or None,
            "age_min": live_age_min,
            "ignored_reason": (
                f"本地盘中快照停留在 {_fmt_date(live_td)} {live_qt[-8:] if len(live_qt) >= 8 else ''}，"
                f"并非当前预期交易日 {_fmt_date(exp_live)}，已隔离防止跨日混算。"
            ),
        }

    # Prefer authoritative EOD archive after market close once today's EOD has been published!
    eod_covers_live = (not is_trading) and bool(eod_date_raw) and (not live_td or eod_date_raw >= live_td)
    use_live_branch = live_is_valid and (not eod_covers_live)

    # Build thermometer strictly from EITHER verified current live snapshot OR consistent EOD archive
    if use_live_branch:
        s_live = (live_snap or {}).get("summary") or {}
        up_c = s_live.get("up")
        dn_c = s_live.get("down")
        tot_c = (int(up_c) + int(dn_c)) if (up_c is not None and dn_c is not None) else 0
        up_r = round_num(int(up_c) / tot_c * 100.0, 1) if tot_c > 0 else None
        amt_yi = round_num(s_live.get("amount_yi"), 2)
        is_partial_day = bool(live_qt and live_qt[11:16] < "15:00")
        thermometer = {
            "data_date": _fmt_date(live_td),
            "quote_time": live_qt,
            "is_live": True,
            "is_intraday_partial_volume": is_partial_day,
            "up": int(up_c) if up_c is not None else None,
            "down": int(dn_c) if dn_c is not None else None,
            "up_ratio_pct": up_r,
            "limit_up": s_live.get("limit_up"),
            "limit_down": s_live.get("limit_down"),
            "broken": s_live.get("broken"),
            "amount_yi": amt_yi,
            "vol_ratio_20d": None if is_partial_day else (breadth_map.get(live_td) or {}).get("vol_ratio_20d"),
            "median_pct": round_num(s_live.get("median_pct"), 2),
        }
        # Only compute live relay temperature if yesterday's ladder is the EXACT adjacent trading day;
        # if ladder_date == live_td and EOD derived is already published for today, use EOD relay_temperature!
        if _are_adjacent_trading_days(ladder_date, live_td):
            relay = services._resolve_relay_temperature(
                derived, ladder.get("stocks") or [], ladder_date, live_snap, use_live=True, is_closing_snapshot=False
            )
        elif ladder_date == live_td and norm_date(derived.get("date")) == live_td:
            eod_rt = derived.get("relay_temperature") if isinstance(derived, dict) else None
            relay = eod_rt if (isinstance(eod_rt, dict) and eod_rt.get("status") == "ok") else None
        else:
            relay = None
        primary_td = live_td
        primary_asof = live_qt or _fmt_date(live_td)
    else:
        b_eod = breadth_map.get(eod_date_raw) or {}
        # Enrich closing amount_yi / broken from same-day post-15:00 live snapshot if EOD breadth left them null
        s_live_same = (
            ((live_snap or {}).get("summary") or {})
            if (live_td and live_td == eod_date_raw and live_qt and live_qt[11:16] >= "15:00")
            else {}
        )
        eod_amt = b_eod.get("amount_yi")
        if eod_amt is None and s_live_same.get("amount_yi") is not None:
            eod_amt = round_num(s_live_same.get("amount_yi"), 2)
        eod_broken = s_live_same.get("broken") if s_live_same else None
        thermometer = {
            "data_date": _fmt_date(eod_date_raw),
            "quote_time": None,
            "is_live": False,
            "is_intraday_partial_volume": False,
            "up": b_eod.get("up"),
            "down": b_eod.get("down"),
            "up_ratio_pct": b_eod.get("up_ratio_pct"),
            "limit_up": b_eod.get("limit_up"),
            "limit_down": b_eod.get("limit_down"),
            "broken": eod_broken,
            "amount_yi": eod_amt,
            "vol_ratio_20d": b_eod.get("vol_ratio_20d"),
            "median_pct": b_eod.get("median_pct"),
        }
        # Strictly EOD relay_temperature (never cross-join stale live snap onto old ladder!)
        eod_rt = derived.get("relay_temperature") if isinstance(derived, dict) else None
        relay = eod_rt if (isinstance(eod_rt, dict) and eod_rt.get("status") == "ok") else None
        primary_td = eod_date_raw
        primary_asof = _fmt_date(eod_date_raw)

    # Compact promotion rates (drop per-stock 44-item member lists to save ~80% tokens)
    raw_promo = derived.get("promotion") or {}
    compact_promo = None
    if isinstance(raw_promo, dict):
        compact_rates = {}
        for rk, rv in (raw_promo.get("rates") or {}).items():
            if isinstance(rv, dict):
                compact_rates[rk] = {
                    "base": rv.get("base"),
                    "promoted": rv.get("promoted"),
                    "not_promoted": rv.get("not_promoted"),
                    "rate_pct": round_num(float(rv["rate"]) * 100.0, 1) if rv.get("rate") is not None else None,
                }
        compact_promo = {
            "status": raw_promo.get("status"),
            "prev_date": _fmt_date(raw_promo.get("prev_date")),
            "date": _fmt_date(raw_promo.get("date")),
            "rates": compact_rates,
        }

    rt_components = None
    if isinstance(relay, dict) and isinstance(relay.get("components"), dict):
        rt_components = {
            ck: {"score": round_num(cv.get("score"), 1), "weight": cv.get("weight")}
            for ck, cv in relay["components"].items()
            if isinstance(cv, dict)
        }

    phase_eod = (derived.get("phase") or {}).get("name") if isinstance(derived.get("phase"), dict) else derived.get("phase")
    promo_12 = ((compact_promo or {}).get("rates") or {}).get("1进2", {}).get("rate_pct")
    prem_med = round_num((derived.get("premium") or {}).get("median_pct"), 2) if isinstance(derived.get("premium"), dict) else None
    plain_read = services._plain_market_read(
        thermometer.get("up_ratio_pct"),
        thermometer.get("vol_ratio_20d"),
        str(phase_eod or ""),
        promo_12,
        prem_med,
        rot.get("overlap_count"),
        relay_temp=relay,
    )

    data: dict[str, Any] = {
        "mode": "current_live" if use_live_branch else "eod_archive",
        "session": sess,
        "stale_intraday_snapshot": stale_intraday_snapshot,
        "plain_read": plain_read,
        "thermometer": thermometer,
        "relay_temperature": {
            "data_date": _fmt_date(relay.get("date") or primary_td),
            "score": relay.get("score"),
            "label": relay.get("label"),
            "tone": relay.get("tone"),
            "phase": relay.get("phase") or phase_eod,
            "is_live": bool(use_live_branch and relay.get("is_live")),
            "summary": relay.get("summary"),
            "dimensions": rt_components,
        } if isinstance(relay, dict) and relay.get("status") == "ok" else None,
        "sentiment_cycle": {
            "data_date": _fmt_date(derived.get("date")),
            "phase": phase_eod,
            "promotion": compact_promo,
            "premium": derived.get("premium"),
            "ladder_gap": derived.get("ladder_gap"),
        },
        "mainline_persistence": {
            "data_date": _fmt_date(rot.get("date")),
            "overlap_count": rot.get("overlap_count"),
            "overlap_denominator": rot.get("overlap_denominator") or 10,
            "top_median_pct": round_num(rot.get("top_median_pct"), 2),
            "universe_median_pct": round_num(rot.get("universe_median_pct"), 2),
            "top5_concepts": (rot.get("top") or [])[:5],
            "industry_signal_date": _fmt_date(ind_sig.get("date")),
            "industry_signal_hits": (ind_sig.get("picks") or [])[:8],
        },
    }

    if include_capital:
        funding = load_json("data/funding/status.json", {})
        margin_block = None
        margin_df = load_csv("data/funding/margin_history.csv")
        if margin_df is not None and not margin_df.empty and "balance_yi" in margin_df.columns:
            mdf = margin_df.dropna(subset=["balance_yi"]).copy()
            if not mdf.empty:
                last_row = mdf.iloc[-1]
                bal_now = round_num(last_row.get("balance_yi"), 2)
                chg_val = None
                if len(mdf) >= 2:
                    prev_bal = round_num(mdf.iloc[-2].get("balance_yi"), 2)
                    if bal_now is not None and prev_bal is not None:
                        chg_val = round_num(bal_now - prev_bal, 2)
                m_status = None
                if chg_val is not None:
                    m_status = "融资净流入" if chg_val > 0 else ("融资净流出" if chg_val < 0 else "基本持平")
                margin_block = {
                    "data_date": _fmt_date(last_row.get("date") or funding.get("date")),
                    "balance_yi": bal_now,
                    "change_yi": chg_val,
                    "status": m_status,
                    "scope": funding.get("scope") or "SSE+SZSE",
                }
        if margin_block is None and funding:
            margin_block = {
                "data_date": _fmt_date(funding.get("date")),
                "balance_yi": round_num(funding.get("rzye_yi") or funding.get("total_yi"), 2),
                "change_yi": round_num(funding.get("chg_yi") or funding.get("delta_yi"), 2),
                "status": funding.get("status"),
            }
        etf_flows_raw = load_json("data/observatory/etf_flows.json", {})
        mkt_etf = services.get_market_overview().get("etf_flows") if etf_flows_raw else None
        compact_etf = None
        if isinstance(mkt_etf, dict):
            etf_items = [x for x in (mkt_etf.get("items") or []) if isinstance(x, dict) and x.get("flow_yi") is not None]
            top_in = sorted([x for x in etf_items if float(x["flow_yi"]) > 0], key=lambda x: -float(x["flow_yi"]))[:4]
            top_out = sorted([x for x in etf_items if float(x["flow_yi"]) < 0], key=lambda x: float(x["flow_yi"]))[:4]
            compact_etf = {
                "data_date": _fmt_date(mkt_etf.get("date")),
                "covered": mkt_etf.get("covered"),
                "total": mkt_etf.get("total"),
                "net_flow_yi": mkt_etf.get("net_flow_yi"),
                "top_inflows": top_in,
                "top_outflows": top_out,
            }
        futures = load_json("data/observatory/futures.json", {})
        cta = load_json("data/observatory/cta_positions.json", {})
        data["capital_flows"] = {
            "margin_funding": margin_block,
            "wide_etf_flows": compact_etf,
            "futures_basis_date": _fmt_date(futures.get("date")) if isinstance(futures, dict) else None,
            "cta_updated_at": cta.get("updated_at") if isinstance(cta, dict) else None,
        }

    caveats = [
        "状态标签与接力温度仅描述客观盘面结构特征，不构成择时或买卖信号。",
    ]
    if stale_intraday_snapshot:
        caveats.append(stale_intraday_snapshot["ignored_reason"])
    if use_live_branch and not _are_adjacent_trading_days(ladder_date, live_td) and relay is None:
        caveats.append(f"连板天梯归档日({_fmt_date(ladder_date)})与当日({_fmt_date(live_td)})不相邻，已禁用跨日接力温度推算。")
    stale = [m["label"] for m in (pub.get("modules") or []) if m.get("stale")]
    if stale:
        caveats.append(f"部分模块日期滞后（{', '.join(stale)}），交叉判断时请逐项核对各自的 data_date。")

    return _envelope(
        data,
        asof=primary_asof,
        trade_date=primary_td,
        provenance="current_live_snapshot" if use_live_branch else "latest_eod_archive",
        data_quality="partial" if (stale or stale_intraday_snapshot) else "complete",
        caveats=caveats,
        is_live_data=use_live_branch,
    )


def _extract_intraday_hot_themes(live_snap: dict[str, Any] | None, *, is_valid_live: bool, limit: int = 10) -> dict[str, Any] | None:
    """Aggregate live intraday leading industries & limit-up leaders from fresh market-live.json."""
    if not is_valid_live or not isinstance(live_snap, dict) or not live_snap.get("stocks"):
        return None
    live_td = norm_date(live_snap.get("trade_date"))
    quote_time = str(live_snap.get("quote_time") or "")[:19].replace("T", " ")

    by_ind: dict[str, dict[str, Any]] = {}
    high_boards: list[dict[str, Any]] = []
    total_zt = 0
    total_zb = 0

    for row in live_snap.get("stocks") or []:
        if not isinstance(row, dict):
            continue
        ind = str(row.get("industry") or "").strip() or "其他"
        pct = round_num(row.get("pct_chg"), 2)
        amt = float(row.get("amount_yi") or 0.0)
        ls = str(row.get("limit_status") or "").upper()
        boards = int(row.get("boards") or 0)
        code = norm_symbol(row.get("ts_code") or row.get("code") or "")
        name = str(row.get("name") or code)

        b = by_ind.setdefault(ind, {"industry": ind, "pcts": [], "up": 0, "total": 0, "zt": 0, "zb": 0, "amt_yi": 0.0, "leaders": []})
        b["total"] += 1
        b["amt_yi"] += amt
        if pct is not None:
            b["pcts"].append(pct)
            if pct > 0:
                b["up"] += 1
        if ls == "U":
            total_zt += 1
            b["zt"] += 1
            b["leaders"].append({"code": code, "name": name, "boards": max(boards, 1), "pct_chg": pct})
            if boards >= 2:
                high_boards.append({"code": code, "name": name, "industry": ind, "boards": boards, "pct_chg": pct})
        elif ls == "Z":
            total_zb += 1
            b["zb"] += 1

    ranked = []
    for b in by_ind.values():
        if b["total"] == 0:
            continue
        med_pct = round_num(float(np.median(b["pcts"])), 2) if b["pcts"] else None
        up_r = round_num(b["up"] / b["total"] * 100.0, 1)
        b["leaders"].sort(key=lambda x: (-x["boards"], -(x["pct_chg"] or 0)))
        ranked.append({
            "industry": b["industry"],
            "limit_up_count": b["zt"],
            "broken_count": b["zb"],
            "up_ratio_pct": up_r,
            "median_pct": med_pct,
            "amount_yi": round_num(b["amt_yi"], 2),
            "leaders": b["leaders"][:4],
        })
    ranked.sort(key=lambda x: (-x["limit_up_count"], -(x["median_pct"] or -999), -(x["amount_yi"] or 0)))
    high_boards.sort(key=lambda x: (-x["boards"], -(x["pct_chg"] or 0)))

    return {
        "data_date": _fmt_date(live_td),
        "quote_time": quote_time or None,
        "total_limit_up": total_zt,
        "total_broken": total_zb,
        "hot_industries": ranked[:limit],
        "live_high_boards": high_boards[:12],
    }


# ==================== TOOL 2: get_theme_and_pools ====================

def get_theme_and_pools(
    trade_date: str | None = None,
    pool: str | None = None,
    theme: str | None = None,
    limit: int = 20,
) -> dict[str, Any]:
    """Return Point-in-Time THS theme attribution, limit-up ladder, and archived strategy pools."""
    limit = min(max(int(limit or 20), 1), 60)
    req_d = norm_date(trade_date) if trade_date else ""
    ep_hist_dates = _available_dates_in_dir("data/evening_plan/history", ".json")
    th_hist_dates = _available_dates_in_dir("data/theme_history", ".json")

    ep_latest = load_json("data/evening_plan/latest.json", {})
    latest_d = norm_date(ep_latest.get("date"))
    now_bj_top = services.beijing_now()
    exp_live_top, _ = _expected_trade_date(now_bj_top)
    today_pending_eod = False
    is_hist = bool(req_d and req_d != latest_d)
    if is_hist and req_d == exp_live_top:
        # User asked for TODAY before the 18:37 evening batch finishes — bridge with live/preliminary EOD instead of returning missing!
        if not load_json(f"data/evening_plan/history/{req_d}.json", {}) and not load_json(f"data/theme_history/{req_d}.json", {}):
            is_hist = False
            today_pending_eod = True

    # 1. Evening strategy pools (Point-in-Time if historical date requested)
    if is_hist:
        ep_raw = load_json(f"data/evening_plan/history/{req_d}.json", {})
        th_raw = load_json(f"data/theme_history/{req_d}.json", {})
        used_date = req_d
    else:
        ep_raw = ep_latest
        th_raw = {}
        used_date = latest_d or (th_hist_dates[0] if th_hist_dates else "")

    ep_clean = review_language.current_wording(ep_raw) if ep_raw else {}

    # 2. Build theme groups & ladder summary
    theme_groups: list[dict[str, Any]] = []
    ladder_tiers: dict[str, list[dict[str, Any]]] = {}
    theme_source_note = ""

    if is_hist and th_raw:
        ladder_obj = th_raw.get("ladder")
        ladder_rows = ladder_obj.get("stocks") if isinstance(ladder_obj, dict) else (ladder_obj if isinstance(ladder_obj, list) else [])
        attr_doc = th_raw.get("attribution") or {}
        theme_source_note = source_status_text(attr_doc) if isinstance(attr_doc, dict) and "sources" in attr_doc else "historical_theme_snapshot"
        grouped: dict[str, list[dict[str, Any]]] = {}
        for row in ladder_rows or []:
            if not isinstance(row, dict):
                continue
            code = norm_symbol(row.get("code", ""))
            short = code.split(".")[0]
            if isinstance(attr_doc, dict) and "sources" in attr_doc:
                attr = attribution_for(code, req_d, attr_doc) or {}
            else:
                attr = attr_doc.get(code) or attr_doc.get(short) or {}
            raw_t = (attr.get("theme") if isinstance(attr, dict) else "") or row.get("industry") or "其他"
            primary_t = raw_t.split("、")[0].strip() or "其他"
            lt = int(row.get("limit_times") or 1)
            item = {
                "code": code,
                "name": row.get("name", ""),
                "industry": row.get("industry", ""),
                "limit_times": lt,
                "first_time": str(row.get("first_time") or ""),
                "theme": raw_t,
            }
            grouped.setdefault(primary_t, []).append(item)
            ladder_tiers.setdefault(f"{lt}板", []).append(item)
        for t_name, members in grouped.items():
            members.sort(key=lambda x: (-x["limit_times"], x["first_time"]))
            theme_groups.append({
                "theme": t_name,
                "count": len(members),
                "max_height": max(m["limit_times"] for m in members),
                "leader": {"code": members[0]["code"], "name": members[0]["name"], "limit_times": members[0]["limit_times"]},
                "members": members[:limit],
            })
        theme_groups.sort(key=lambda x: (-x["count"], -x["max_height"], x["theme"]))
    elif not is_hist:
        themes_hub = services.get_themes_hub()
        lt_data = themes_hub.get("limit_themes") or {}
        theme_source_note = str(lt_data.get("source_status") or "")
        for g in lt_data.get("groups") or []:
            members = g.get("members") or []
            theme_groups.append({
                "theme": g.get("theme"),
                "count": g.get("count"),
                "max_height": g.get("max_height"),
                "leader": {
                    "code": (g.get("leader") or {}).get("code"),
                    "name": (g.get("leader") or {}).get("name"),
                    "limit_times": (g.get("leader") or {}).get("limit_times"),
                },
                "members": [
                    {
                        "code": m.get("code"),
                        "name": m.get("name"),
                        "limit_times": m.get("limit_times"),
                        "first_time": m.get("first_time"),
                        "reason": m.get("reason", "")[:80],
                    }
                    for m in members[:limit]
                ],
            })
        ladder = load_json("data/limit_ladder.json", {})
        for row in ladder.get("stocks") or []:
            lt = int(row.get("limit_times") or 1)
            ladder_tiers.setdefault(f"{lt}板", []).append({
                "code": norm_symbol(row.get("code", "")),
                "name": row.get("name", ""),
                "limit_times": lt,
                "first_time": str(row.get("first_time") or ""),
            })

    theme_hint: str | None = None
    if theme:
        kw = theme.strip().lower()
        theme_groups = [
            g for g in theme_groups
            if kw in str(g.get("theme") or "").lower()
            or any(kw in str(m.get("name") or "").lower() or kw in str(m.get("reason") or "").lower() for m in (g.get("members") or []))
        ]
        if not theme_groups:
            sym_hit, sym_info = _resolve_symbol_query(theme)
            if sym_hit:
                sname = (sym_info or {}).get("name") or theme
                theme_hint = f"「{sname}({sym_hit})」是单个股票且不在当日涨停梯队中；如需查其所属行业/概念与全息档案，请调用 get_stock_dossier(symbol='{sym_hit}')。"

    # 3. Strategy pools
    pools_out: dict[str, Any] = {}
    raw_pools = ep_clean.get("pools") or {}
    req_pool = (pool or "").strip().lower()
    for pkey, pval in raw_pools.items():
        if req_pool and req_pool not in (pkey.lower(), "all"):
            continue
        items = pval.get("items") or []
        if theme:
            kw = theme.strip().lower()
            items = [
                it for it in items
                if kw in str(it.get("industry") or "").lower()
                or kw in str(it.get("name") or "").lower()
                or any(kw in str(t).lower() for t in (it.get("tags") or []))
            ]
        pools_out[pkey] = {
            "title": pval.get("title"),
            "rule_ids": pval.get("rule_ids") or [],
            "total_count": int(pval.get("count") or len(pval.get("items") or [])),
            "returned_count": min(len(items), limit),
            "next_day_anchor": pval.get("next_day_anchor"),
            "items": items[:limit],
        }

    # Include RPS / Breakout / ETF top items when latest and requested (or pool == rps/breakout/etf)
    if not is_hist and req_pool in ("", "all", "rps", "breakout", "etf"):
        for skey, csv_path in (("rps", "data/strong_stocks.csv"), ("breakout", "data/breakout_stocks.csv"), ("etf", "data/strong_etfs.csv")):
            if req_pool and req_pool not in ("all", skey):
                continue
            df = load_csv(csv_path)
            if not df.empty:
                if theme and "industry" in df.columns:
                    df = df[df["industry"].astype(str).str.contains(theme, case=False, na=False) | df.get("name", pd.Series("", index=df.index)).astype(str).str.contains(theme, case=False, na=False)]
                cols = [c for c in ("ts_code", "code", "name", "industry", "close", "pct_chg", "rps_20", "rps_50", "rps_120", "rps_250", "breakout_days", "days_high") if c in df.columns]
                pools_out[skey] = {
                    "title": {"rps": "个股 RPS 强势池", "breakout": "阶段新高突破池", "etf": "强势 ETF 池"}[skey],
                    "total_count": int(len(df)),
                    "returned_count": min(len(df), limit),
                    "items": df[cols].head(limit).to_dict("records") if cols else df.head(limit).to_dict("records"),
                }

    # Sort ladder summary descending by board height
    sorted_ladder = {
        k: {"count": len(v), "top_stocks": v[:8]}
        for k, v in sorted(ladder_tiers.items(), key=lambda kv: int(kv[0].replace("板", "")), reverse=True)
    }

    caveats = [
        "题材归因仅覆盖当日收盘涨停样本，不能替代全概念成分股；同一股票可能对应多个标签，各题材计数不可直接相加。",
        "晚间战法池仅按客观形态与规则归档，不等于买入信号或已验证胜率。",
    ]
    if is_hist and not ep_raw and not th_raw:
        caveats.append(f"历史日期 {_fmt_date(req_d)} 无归档文件；可用晚间池日期最近 10 个: {ep_hist_dates[:10]}。")

    # Pre-aggregate compound THS tags (split by '+' / '、') so Agents immediately see hot themes
    kw_buckets: dict[str, dict[str, Any]] = {}
    for g in theme_groups:
        raw_t = str(g.get("theme") or "")
        parts = [p.strip() for p in re.split(r"[+、/]", raw_t) if p.strip() and p.strip() != "其他"]
        for kw_tag in parts:
            b = kw_buckets.setdefault(kw_tag, {"keyword": kw_tag, "count": 0, "max_height": 0, "leaders": []})
            b["count"] += int(g.get("count") or 0)
            mh = int(g.get("max_height") or 0)
            if mh > b["max_height"]:
                b["max_height"] = mh
            ldr = g.get("leader") or {}
            if ldr.get("name") and len(b["leaders"]) < 4:
                b["leaders"].append(f"{ldr['name']}({ldr.get('limit_times', 1)}板)")
    theme_keyword_rank = sorted(
        kw_buckets.values(),
        key=lambda x: (-x["count"], -x["max_height"], x["keyword"]),
    )[:15]

    # Include live intraday hot industries & 15:05-18:37 preliminary EOD bridge when today's snapshot is fresh
    intraday_hot_themes = None
    preliminary_eod = None
    env_asof = _fmt_date(used_date)
    env_trade_date = used_date
    env_prov = "historical_archive_pit" if is_hist else "latest_eod_archive"
    env_is_live = False
    if not is_hist:
        now_bj = services.beijing_now()
        exp_live, _ = _expected_trade_date(now_bj)
        is_trading = str(services._session_mode(now_bj).get("phase") or "") in ("集合竞价", "交易中")
        lsnap = services.live_mod.read_file("market-live.json")
        ltd, lqt, lmap = services._live_stock_map(lsnap)
        lstale, _ = _compute_staleness(lqt, ltd, now_bj, is_trading)
        lvalid = bool(lmap) and bool(ltd) and (ltd == exp_live) and (not lstale)
        intraday_hot_themes = _extract_intraday_hot_themes(lsnap, is_valid_live=lvalid, limit=min(limit, 12))
        if lvalid and intraday_hot_themes and ltd > norm_date(used_date):
            hm_now = now_bj.strftime("%H:%M")
            is_post_close = (not is_trading) and hm_now >= "15:00"
            preliminary_eod = {
                "stage": "preliminary_eod" if is_post_close else "intraday_live",
                "trade_date": _fmt_date(ltd),
                "quote_time": lqt,
                "total_limit_up": intraday_hot_themes.get("total_limit_up"),
                "total_broken": intraday_hot_themes.get("total_broken"),
                "hot_industries": intraday_hot_themes.get("hot_industries"),
                "live_high_boards": intraday_hot_themes.get("live_high_boards"),
                "note": (
                    f"当前为 {_fmt_date(ltd)} 收盘快报（preliminary_eod，基于 {lqt} 实时快照），"
                    f"18:37 晚间主批完成后将升级为完整同花顺题材归因与六大战法池；"
                    f"下方 limit_themes 与 strategy_pools 仍为上一归档日 {_fmt_date(used_date)}，请勿混用日期。"
                ),
            }
            env_asof = lqt or _fmt_date(ltd)
            env_trade_date = ltd
            env_prov = "preliminary_eod_live_bridge" if is_post_close else "intraday_live_with_prev_eod_pools"
            env_is_live = True
            caveats.insert(
                0,
                f"已启用当日快照桥接（{_fmt_date(ltd)} {lqt}）；下方晚间战法池与同花顺归因仍为 {_fmt_date(used_date)} 归档（晚间主批 18:37 更新）。",
            )
        elif today_pending_eod:
            caveats.insert(
                0,
                f"当日（{_fmt_date(exp_live)}）晚间主批尚未完成（预计 18:37），暂返回最近归档日 {_fmt_date(used_date)} 数据。",
            )

    payload_tp: dict[str, Any] = {
        "preliminary_eod": preliminary_eod,
        "intraday_hot_themes": intraday_hot_themes,
        "eod_archive_date": _fmt_date(used_date),
        "theme_source": theme_source_note,
        "theme_keyword_rank": theme_keyword_rank,
        "limit_themes": theme_groups[:limit],
        "ladder_by_height": sorted_ladder,
        "strategy_pools": pools_out,
        "available_history": {
            "evening_plan_days": len(ep_hist_dates),
            "evening_plan_recent": ep_hist_dates[:10],
            "theme_history_days": len(th_hist_dates),
            "theme_history_recent": th_hist_dates[:10],
        },
    }
    if theme_hint:
        payload_tp["theme_hint"] = theme_hint

    return _envelope(
        payload_tp,
        asof=env_asof,
        trade_date=env_trade_date,
        provenance=env_prov,
        data_quality="missing" if (is_hist and not ep_raw and not th_raw) else "complete",
        caveats=caveats,
        session_mode="historical_pit" if is_hist else None,
        is_live_data=env_is_live,
    )


# ==================== TOOL 3: calc_abnormal_boundary ====================

def _load_trading_calendar_iso() -> list[str]:
    cal = load_json("data/trading_calendar.json", {})
    raw_dates = cal.get("open_dates") or cal.get("dates") or cal.get("trading_days") or (cal if isinstance(cal, list) else [])
    out = []
    for d in raw_dates:
        nd = norm_date(d)
        if len(nd) == 8:
            out.append(f"{nd[:4]}-{nd[4:6]}-{nd[6:]}")
    return sorted(set(out))


_ABN_KLINE_CACHE_DIR = Path(os.environ.get("QP_CACHE_DIR") or (ROOT / "quantplay" / ".cache")) / "agent_abnormal_kline"
_ABN_KLINE_TTL_SEC = 6 * 3600

_AW_BENCH_TO_TS: dict[str, str] = {
    "sh000002": "000002.SH",
    "sz399107": "399107.SZ",
    "sz399102": "399102.SZ",
    "sh000688": "000688.SH",
}


def _read_abn_cache(name: str) -> list[dict[str, Any]] | None:
    p = _ABN_KLINE_CACHE_DIR / name
    try:
        st = p.stat()
        if time.time() - st.st_mtime > _ABN_KLINE_TTL_SEC:
            return None
        d = json.loads(p.read_text(encoding="utf-8"))
        return d if isinstance(d, list) and d else None
    except Exception:
        return None


def _write_abn_cache(name: str, rows: list[dict[str, Any]]) -> None:
    try:
        _ABN_KLINE_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        p = _ABN_KLINE_CACHE_DIR / name
        tmp = p.with_suffix(f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")
        tmp.replace(p)
    except Exception:
        pass


def _tushare_pro_for_abn():
    try:
        from api import auth_web
        auth_web.load_secrets_into_env()
    except Exception:
        pass
    tok = (os.environ.get("QP_TUSHARE_TOKEN") or os.environ.get("TUSHARE_TOKEN") or "").strip()
    if not tok:
        return None
    try:
        import tushare as ts
        return ts.pro_api(tok)
    except Exception:
        return None


def _fetch_tushare_stock_series(ts_code: str, end_iso: str) -> list[dict[str, Any]] | None:
    """Fetch ~120 calendar days of adjusted daily closes for exact abnormal-window math."""
    end_raw = norm_date(end_iso)
    if not ts_code or len(end_raw) != 8:
        return None
    cache_name = f"stk_{ts_code.replace('.', '_')}_{end_raw}.json"
    cached = _read_abn_cache(cache_name)
    if cached is not None:
        return cached

    pro = _tushare_pro_for_abn()
    if pro is None:
        return None
    try:
        end_dt = datetime.strptime(end_raw, "%Y%m%d")
        start_raw = (end_dt - timedelta(days=125)).strftime("%Y%m%d")
        df_d = pro.daily(ts_code=ts_code, start_date=start_raw, end_date=end_raw, fields="trade_date,open,high,low,close,vol")
        if df_d is None or df_d.empty:
            return None
        adj_map: dict[str, float] = {}
        try:
            df_a = pro.adj_factor(ts_code=ts_code, start_date=start_raw, end_date=end_raw, fields="trade_date,adj_factor")
            if df_a is not None and not df_a.empty:
                for td, af in zip(df_a["trade_date"], df_a["adj_factor"]):
                    if pd.notna(af) and float(af) > 0:
                        adj_map[str(td)] = float(af)
        except Exception:
            adj_map = {}

        df_d = df_d.drop_duplicates("trade_date").sort_values("trade_date", ascending=True)
        rows: list[dict[str, Any]] = []
        for r in df_d.to_dict("records"):
            td = str(r.get("trade_date") or "")
            cl = r.get("close")
            if len(td) != 8 or cl is None or not math.isfinite(float(cl)) or float(cl) <= 0:
                continue
            cl_f = float(cl)
            af = adj_map.get(td)
            adj_c = round(cl_f * af, 6) if (af is not None and af > 0) else cl_f
            rows.append({
                "date": f"{td[:4]}-{td[4:6]}-{td[6:8]}",
                "open": float(r["open"]) if pd.notna(r.get("open")) else cl_f,
                "high": float(r["high"]) if pd.notna(r.get("high")) else cl_f,
                "low": float(r["low"]) if pd.notna(r.get("low")) else cl_f,
                "close": cl_f,
                "volume": float(r["vol"]) if pd.notna(r.get("vol")) else 0.0,
                "adj_close": adj_c,
            })
        if rows:
            # Only cache for full 6h if end_raw is actually reached; else skip long cache so 15:30 post-close picks it up
            if rows[-1]["date"] >= _fmt_date(end_raw):
                _write_abn_cache(cache_name, rows)
            return rows
    except Exception:
        return None
    return None


def _fetch_tushare_index_series(bench_aw: str, end_iso: str) -> list[dict[str, Any]] | None:
    """Fetch ~120 calendar days of benchmark index closes from Tushare index_daily."""
    ts_idx = _AW_BENCH_TO_TS.get(bench_aw)
    end_raw = norm_date(end_iso)
    if not ts_idx or len(end_raw) != 8:
        return None
    cache_name = f"idx_{bench_aw}_{end_raw}.json"
    cached = _read_abn_cache(cache_name)
    if cached is not None:
        return cached

    pro = _tushare_pro_for_abn()
    if pro is None:
        return None
    try:
        end_dt = datetime.strptime(end_raw, "%Y%m%d")
        start_raw = (end_dt - timedelta(days=125)).strftime("%Y%m%d")
        df = pro.index_daily(ts_code=ts_idx, start_date=start_raw, end_date=end_raw, fields="trade_date,open,high,low,close,vol")
        if df is None or df.empty:
            return None
        df = df.drop_duplicates("trade_date").sort_values("trade_date", ascending=True)
        rows: list[dict[str, Any]] = []
        for r in df.to_dict("records"):
            td = str(r.get("trade_date") or "")
            cl = r.get("close")
            if len(td) != 8 or cl is None or not math.isfinite(float(cl)) or float(cl) <= 0:
                continue
            cl_f = float(cl)
            rows.append({
                "date": f"{td[:4]}-{td[4:6]}-{td[6:8]}",
                "close": cl_f,
                "adj_close": cl_f,
            })
        if rows:
            if rows[-1]["date"] >= _fmt_date(end_raw):
                _write_abn_cache(cache_name, rows)
            return rows
    except Exception:
        return None
    return None


def _expected_completed_eod_iso(now_bj: datetime) -> str:
    """Return the latest completed trading day (YYYY-MM-DD) for daily K-line alignment."""
    dates = _open_dates_raw()
    today_raw = now_bj.strftime("%Y%m%d")
    if not dates:
        return _fmt_date(today_raw)
    if today_raw in dates and (now_bj.hour, now_bj.minute) >= (15, 5):
        return _fmt_date(today_raw)
    prev = [d for d in dates if d < today_raw]
    return _fmt_date(prev[-1] if prev else today_raw)


def _find_series_for_symbol(aw_sym: str) -> tuple[list[dict[str, Any]] | None, dict[str, list[dict[str, Any]]], str]:
    """Locate the freshest stock & benchmark series via indexed SQLite sidecar (avoids 41MB JSON RAM load)."""
    from api import relay_store
    best_stock: list[dict[str, Any]] | None = None
    best_all: dict[str, list[dict[str, Any]]] = {}
    best_prov = ""
    best_last = ""
    merged_benchmarks: dict[str, list[dict[str, Any]]] = {}

    # 1. Fast indexed lookup from SQLite sidecar for relay_prices.json (0.7ms, ~1MB RAM vs 465ms, ~300MB RAM)
    rp_batch = relay_store.get_symbols_batch([aw_sym, *_AW_BENCH_TO_TS.keys()])
    if rp_batch:
        for bk in _AW_BENCH_TO_TS:
            bs = rp_batch.get(bk.upper()) or rp_batch.get(bk)
            if bs:
                merged_benchmarks[bk] = bs
        cand = rp_batch.get(aw_sym.upper()) or rp_batch.get(aw_sym)
        if cand:
            best_stock = cand
            best_all = {aw_sym: cand, **merged_benchmarks}
            best_prov = "relay_prices_archive"
            best_last = str(cand[-1].get("date") or "")

    # 2. Check lightweight abnormal_windows.json (~470 KB)
    doc = load_json("data/speculation/abnormal_windows.json", {})
    series = doc.get("series") or {}
    for bk in _AW_BENCH_TO_TS:
        bs = series.get(bk)
        if bs:
            cur_b = merged_benchmarks.get(bk)
            if not cur_b or (bs[-1].get("date", "") > cur_b[-1].get("date", "")):
                merged_benchmarks[bk] = bs
    if aw_sym in series and series[aw_sym]:
        cand = series[aw_sym]
        cand_last = str(cand[-1].get("date") or "")
        if best_stock is None or cand_last > best_last:
            best_stock = cand
            best_all = series
            best_prov = "abnormal_windows_archive"
            best_last = cand_last

    if merged_benchmarks:
        best_all = {**best_all, **merged_benchmarks}
    return best_stock, best_all, best_prov


def calc_abnormal_boundary(
    symbol: str | None = None,
    asof: str | None = None,
    assume_index_chg: float = 0.0,
    assume_daily_chg: float | None = None,
    include_candidates: bool = True,
) -> dict[str, Any]:
    """Calculate exact A-share ordinary/severe abnormal fluctuation price boundaries."""
    abn_mon = load_json("data/speculation/abnormal_monitor.json", {})
    events_doc = load_json("data/speculation/abnormal_events.json", {})
    all_events = events_doc.get("events") or {}

    # Mode A: Market-wide watchlist scan summary
    if not symbol:
        if abn_mon and abn_mon.get("counts"):
            mon_td = norm_date(abn_mon.get("date_raw") or abn_mon.get("date"))
            now_bj = services.beijing_now()
            exp_live, _ = _expected_trade_date(now_bj)
            is_trading = str(services._session_mode(now_bj).get("phase") or "") in ("集合竞价", "交易中")
            live_overlay = None
            abn_asof = str(abn_mon.get("generated_at") or abn_mon.get("date") or "")
            abn_td = str(abn_mon.get("date_raw") or abn_mon.get("date") or "")
            abn_is_live = False
            abn_caveats = [abn_mon.get("rules_note") or "基于交易所公开异动规则推演，不代表监管认定或停牌预测。"]
            if mon_td and mon_td < exp_live:
                lsnap = services.live_mod.read_file("market-live.json")
                ltd, lqt, lmap = services._live_stock_map(lsnap)
                lstale, _ = _compute_staleness(lqt, ltd, now_bj, is_trading)
                if lmap and ltd == exp_live and not lstale:
                    recalc = None
                    try:
                        recalc = abnormal_scanner.overlay_live_scan(lsnap, is_closing=not is_trading)
                    except Exception:
                        recalc = None
                    if recalc:
                        mode_lbl = "盘中实时重算" if is_trading else "收盘快算（18:37 同步交易所正式归档）"
                        abn_caveats.insert(
                            0,
                            f"已基于 {_fmt_date(mon_td)} 历史缓存叠加 {_fmt_date(ltd)} {lqt} 全市场行情与五大基准指数完成{mode_lbl}。",
                        )
                        return _envelope(
                            {
                                "mode": "market_wide_monitor",
                                "archive_date": _fmt_date(mon_td),
                                "data_source": recalc.get("data_source"),
                                "is_closing_snapshot": not is_trading,
                                "counts": recalc.get("counts"),
                                "tomorrow_watch": (recalc.get("tomorrow_watch") or [])[:20],
                                "today_watch": (recalc.get("today_watch") or [])[:20],
                                "hot_deviations": (recalc.get("hot_deviations") or [])[:20],
                                "recent_triggers": (recalc.get("recent_triggers") or [])[:15],
                            },
                            asof=lqt or _fmt_date(ltd),
                            trade_date=ltd,
                            provenance="abnormal_monitor_live_recalc" if is_trading else "abnormal_monitor_fast_close",
                            caveats=abn_caveats,
                            is_live_data=is_trading,
                        )
                    ov_rows = []
                    seen_c: set[str] = set()
                    for src_list in (abn_mon.get("tomorrow_watch") or [], abn_mon.get("today_watch") or [], abn_mon.get("hot_deviations") or []):
                        for item in src_list:
                            c = norm_symbol(item.get("code") or item.get("symbol") or "")
                            if not c or c in seen_c or c not in lmap:
                                continue
                            seen_c.add(c)
                            lr = lmap[c]
                            lpx = round_num(lr.get("price"), 2)
                            trig = round_num(item.get("trigger_price") or item.get("next_trigger_price"), 2)
                            room = round_num((trig / lpx - 1.0) * 100.0, 2) if (lpx and lpx > 0 and trig and trig > 0) else None
                            ov_rows.append({
                                "code": c,
                                "name": item.get("name") or lr.get("name"),
                                "live_price": lpx,
                                "live_pct_chg": round_num(lr.get("pct_chg"), 2),
                                "ref_trigger_price": trig,
                                "room_from_live_pct": room,
                                "above_ref_line": bool(lpx >= trig) if (lpx and trig) else None,
                            })
                            if len(ov_rows) >= 15:
                                break
                        if len(ov_rows) >= 15:
                            break
                    if ov_rows:
                        live_overlay = {
                            "trade_date": _fmt_date(ltd),
                            "quote_time": lqt,
                            "base_archive_date": _fmt_date(mon_td),
                            "items": ov_rows,
                            "note": f"全市场异动扫描归档截至 {_fmt_date(mon_td)}（18:37 更新当日正式版）；已叠加 {_fmt_date(ltd)} {lqt} 实时/收盘价对照参考红线。",
                        }
                        abn_asof = lqt or _fmt_date(ltd)
                        abn_td = ltd
                        abn_is_live = True
                        abn_caveats.insert(0, live_overlay["note"])
            return _envelope(
                {
                    "mode": "market_wide_monitor",
                    "archive_date": _fmt_date(mon_td),
                    "live_overlay": live_overlay,
                    "counts": abn_mon.get("counts"),
                    "tomorrow_watch": (abn_mon.get("tomorrow_watch") or [])[:20],
                    "today_watch": (abn_mon.get("today_watch") or [])[:20],
                    "hot_deviations": (abn_mon.get("hot_deviations") or [])[:20],
                    "recent_triggers": (abn_mon.get("recent_triggers") or [])[:15],
                },
                asof=abn_asof,
                trade_date=abn_td,
                provenance="abnormal_monitor_with_live_overlay" if live_overlay else "abnormal_monitor_full_scan",
                caveats=abn_caveats,
                is_live_data=abn_is_live,
            )

        # Graceful fallback when abnormal_monitor.json is not yet built locally: scan current ladder leaders via relay_prices
        ladder = load_json("data/limit_ladder.json", {})
        high_boards = [s for s in (ladder.get("stocks") or []) if int(s.get("limit_times") or 1) >= 2]
        high_boards.sort(key=lambda x: -int(x.get("limit_times") or 1))
        scanned = []
        for s in high_boards[:15]:
            code = norm_symbol(s.get("code", ""))
            res = calc_abnormal_boundary(symbol=code, asof=asof, assume_index_chg=assume_index_chg, include_candidates=False)
            d = res.get("data") or {}
            if d.get("computed"):
                scanned.append({
                    "code": code,
                    "name": s.get("name"),
                    "limit_times": int(s.get("limit_times") or 1),
                    "close": d.get("latest_state", {}).get("close"),
                    "dev_10d": d.get("latest_state", {}).get("dev_10d"),
                    "dev_30d": d.get("latest_state", {}).get("dev_30d"),
                    "next_serious_boundary": d.get("next_serious_summary"),
                })
        return _envelope(
            {
                "mode": "ladder_fallback_scan",
                "note": "本地尚未生成全市场 abnormal_monitor.json，已自动扫描当前连板天梯中具备本地行情归档的高标。",
                "scanned_count": len(scanned),
                "items": scanned,
            },
            asof=_fmt_date(ladder.get("date")),
            trade_date=str(ladder.get("date") or ""),
            provenance="relay_prices_fallback_scan",
            data_quality="partial",
            caveats=["仅扫描本地已归档行情的连板高标；生产环境跑完 daily_abnormal_windows.py 后覆盖全市场约 5300 只 A 股。"],
        )

    # Mode B: Single-stock exact boundary calculation
    ts_code, local_info = _resolve_symbol_query(symbol)
    name = (local_info or {}).get("name") or symbol
    aw_sym = _to_aw_symbol(ts_code or symbol)

    # Check precomputed production monitor hit (abnormal_monitor.json uses "code", not "ts_code"!)
    mon_hit = None
    if abn_mon:
        for bucket in ("tomorrow_watch", "today_watch", "hot_deviations", "recent_triggers"):
            for item in abn_mon.get(bucket) or []:
                item_code = str(item.get("code") or item.get("ts_code") or "").upper()
                if item_code == ts_code:
                    mon_hit = {"bucket": bucket, **item}
                    break
            if mon_hit:
                break

    stock_series, all_series, series_prov = _find_series_for_symbol(aw_sym)
    cal = _load_trading_calendar_iso()
    now_bj = services.beijing_now()
    sess = services._session_mode(now_bj)
    is_trading = str(sess.get("phase") or "") in ("集合竞价", "交易中")
    needed_asof = _fmt_date(asof) if asof else _expected_completed_eod_iso(now_bj)

    computed = False
    calc_detail: dict[str, Any] = {}
    calc_error: str | None = None

    # Auto-backfill fresh daily bars from Tushare when local archive is missing or lags needed_asof!
    try:
        rules = aw.market_rules(aw_sym, name)
    except Exception as exc:
        rules = None
        calc_error = str(exc)

    if rules is not None:
        local_last = str(stock_series[-1]["date"]) if stock_series else ""
        if (not stock_series) or (needed_asof and local_last < needed_asof):
            ts_series = _fetch_tushare_stock_series(ts_code, needed_asof)
            if ts_series and (not stock_series or ts_series[-1]["date"] > local_last):
                stock_series = ts_series
                series_prov = "tushare_daily_backfill"

        idx_series = all_series.get(rules["benchmark"])
        idx_last = str(idx_series[-1]["date"]) if idx_series else ""
        if (not idx_series) or (needed_asof and idx_last < needed_asof):
            ts_idx = _fetch_tushare_index_series(rules["benchmark"], needed_asof)
            if ts_idx and (not idx_series or ts_idx[-1]["date"] > idx_last):
                idx_series = ts_idx

        if stock_series:
            try:
                if not idx_series:
                    raise ValueError(f"缺少对应基准指数 {rules['benchmark']} 的行情序列。")
                if asof:
                    eff_asof = _fmt_date(asof)
                else:
                    eff_asof = min(str(stock_series[-1]["date"]), str(idx_series[-1]["date"]))
                rows = aw.aligned(stock_series, idx_series, cal, eff_asof)
                ev_list = all_events.get(aw_sym) or []
                hist = aw.analyse(rows, ev_list, rules)
                latest = hist[-1]
                f_dates = aw.future_dates(cal, eff_asof, count=5)
                nxt = aw.next_boundaries(rows, ev_list, f_dates[0], index_change=float(assume_index_chg or 0.0), rules=rules)

                # Pick tightest serious boundary for tomorrow
                serious_cands = [b for b in nxt if b.get("serious")]
                tightest = min(serious_cands, key=lambda x: x["trigger_price"]) if serious_cands else None

                # During trading hours, compare live price vs today's boundaries so users see real-time room!
                intraday_live_check = None
                if is_trading and tightest and f_dates:
                    exp_live, _ = _expected_trade_date(now_bj)
                    if _fmt_date(exp_live) == f_dates[0]:
                        live_snap = services.live_mod.read_file("market-live.json")
                        live_td, live_qt, live_map = services._live_stock_map(live_snap)
                        live_stale, _ = _compute_staleness(live_qt, live_td, now_bj, is_trading)
                        if live_td == exp_live and not live_stale and ts_code in live_map:
                            lr = live_map[ts_code]
                            lpx = round_num(lr.get("price"), 2)
                            if lpx and lpx > 0:
                                trig_p = float(tightest["trigger_price"])
                                room_live = round_num((trig_p / lpx - 1.0) * 100.0, 2)
                                intraday_live_check = {
                                    "trade_date": _fmt_date(live_td),
                                    "quote_time": live_qt,
                                    "live_price": lpx,
                                    "live_pct_chg": round_num(lr.get("pct_chg"), 2),
                                    "tightest_serious_rule": tightest["rule"],
                                    "est_trigger_price_at_zero_index": trig_p,
                                    "room_from_live_pct": room_live,
                                    "above_zero_index_line": bool(lpx >= trig_p),
                                    "note": "盘中参考值按基准指数 0% 估算，最终是否触发以收盘价及当日对应指数收盘偏离为准。",
                                }

                proj = None
                if assume_daily_chg is not None:
                    proj = aw.project(
                        rows,
                        ev_list,
                        f_dates[:3],
                        daily_change=float(assume_daily_chg),
                        index_change=float(assume_index_chg or 0.0),
                        rules=rules,
                    )

                roll = aw.roll_schedule(rows, ev_list, f_dates[:5], rules=rules)
                computed = True
                calc_detail = {
                    "asof": eff_asof,
                    "rules": {
                        "board": rules["label"],
                        "limit_pct": rules["limit"],
                        "ordinary_3d_pct": rules["ordinary"],
                        "same_dir_count_limit": rules["count"],
                        "benchmark": rules["benchmark"],
                        "benchmark_name": rules["benchmark_name"],
                    },
                    "latest_state": {
                        "date": latest["date"],
                        "close": latest["close"],
                        "pct_chg": round_num((float(latest["close"]) / float(rows[-2]["close"]) - 1.0) * 100.0, 2)
                        if (len(rows) >= 2 and rows[-2].get("close") and float(rows[-2]["close"]) > 0)
                        else None,
                        "dev_3d": round_num(latest["ordinary"]["deviation"], 2),
                        "dev_10d": round_num(latest["ten"]["deviation"], 2),
                        "dev_30d": round_num(latest["thirty"]["deviation"], 2),
                        "ordinary_count_10d": latest["ordinary_count"],
                        "ordinary_hit_today": latest["ordinary_hit"],
                        "serious_reasons_today": latest["serious_reasons"],
                        "official_reset_today": latest["official_reset"],
                    },
                    "next_trading_date": f_dates[0],
                    "assume_index_chg_pct": float(assume_index_chg or 0.0),
                    "next_boundaries": [
                        {
                            "rule": b["rule"],
                            "threshold_pct": b["threshold"],
                            "trigger_price": b["trigger_price"],
                            "trigger_pct": round_num(b["trigger_pct"], 2),
                            "window_start": b["start"],
                            "window_len": b["length"],
                            "is_serious": b["serious"],
                            "within_next_limit": b["within_limit"],
                        }
                        for b in nxt
                    ],
                    "next_serious_summary": {
                        "rule": tightest["rule"],
                        "trigger_price": tightest["trigger_price"],
                        "trigger_pct": round_num(tightest["trigger_pct"], 2),
                        "within_next_limit": tightest["within_limit"],
                    } if tightest else None,
                    "intraday_live_check": intraday_live_check,
                    "roll_schedule_5d": roll,
                    "hypothetical_path": proj,
                    "known_official_events": aw.known_events(ev_list, eff_asof),
                }
            except Exception as exc:
                calc_error = str(exc)

    # Same-theme diffusion candidates (distinguishing THS tags vs research hypotheses)
    diffusion: dict[str, Any] | None = None
    if include_candidates and ts_code:
        ladder = load_json("data/limit_ladder.json", {})
        themes_payload = load_json("data/limit_themes.json", {})
        ladder_date = norm_date(ladder.get("date"))
        attr = attribution_for(ts_code, ladder_date, themes_payload) if ladder_date else None
        primary_theme = ((attr or {}).get("theme") or "").split("、")[0].strip()
        ths_peers = []
        if primary_theme:
            for s in ladder.get("stocks") or []:
                sc = norm_symbol(s.get("code", ""))
                if sc == ts_code:
                    continue
                sa = attribution_for(sc, ladder_date, themes_payload)
                if sa and primary_theme in str(sa.get("theme") or ""):
                    ths_peers.append({
                        "code": sc,
                        "name": s.get("name"),
                        "limit_times": int(s.get("limit_times") or 1),
                        "first_time": s.get("first_time"),
                        "source": "ths_limit_attribution",
                    })
        # Also check research hypotheses in relay_topics.json
        topics_doc = load_json("data/speculation/relay_topics.json", {})
        research_peers = []
        for t in topics_doc.get("topics") or []:
            if str(t.get("leader") or "").lower() == aw_sym or str(t.get("leader_code") or "").upper() == ts_code:
                research_peers.append({
                    "topic_name": t.get("name"),
                    "note": "站内人工研究关联假设（非同花顺官方标签）",
                    "links": (t.get("links") or [])[:10],
                })
        diffusion = {
            "primary_ths_theme": primary_theme or None,
            "ths_same_theme_limit_peers": ths_peers[:12],
            "research_hypotheses": research_peers,
        }

    asof_out = calc_detail.get("asof") or (mon_hit or {}).get("date") or _fmt_date(abn_mon.get("date"))
    caveats = [
        "异动边界严格依据交易所公开偏离规则和已知公告推算，不代表必然停牌或重点监控决定。",
        "普通异动次数为推算值，严重异动重置仅采用已录入公告；ST、科创板、北交所及无涨跌幅新股不套用普通主板公式。",
    ]
    if calc_error and not mon_hit:
        caveats.append(f"精确逐日推演未完成：{calc_error}")

    return _envelope(
        {
            "symbol": ts_code,
            "code": ts_code,
            "aw_symbol": aw_sym,
            "name": name,
            "board_rules": abnormal_scanner.board_rules(ts_code, name),
            "computed": computed,
            **calc_detail,
            "monitor_snapshot": mon_hit,
            "calc_error": calc_error,
            "diffusion": diffusion,
        },
        asof=str(asof_out or ""),
        trade_date=str(asof_out or ""),
        provenance=series_prov or ("abnormal_monitor" if mon_hit else "rule_metadata_only"),
        data_quality="complete" if computed else ("partial" if mon_hit else "missing"),
        caveats=caveats,
    )


# ==================== TOOL 4: get_stock_dossier ====================

def _summarize_live_stock_row(live_row: dict[str, Any] | None, live_td: str, live_qt: str, live_is_today: bool) -> dict[str, Any] | None:
    """Build rich, hallucination-proof intraday OHLC + limit-touch fact sheet from market-live.json."""
    if not isinstance(live_row, dict):
        return None
    op = round_num(live_row.get("open"), 2)
    hi = round_num(live_row.get("high"), 2)
    lo = round_num(live_row.get("low"), 2)
    px = round_num(live_row.get("price"), 2)
    pc = round_num(live_row.get("pre_close"), 2)
    pct = round_num(live_row.get("pct_chg"), 2)
    up_lim = round_num(live_row.get("up_limit"), 2)
    dn_lim = round_num(live_row.get("down_limit"), 2)
    amt = round_num(live_row.get("amount_yi"), 2)
    turn = round_num(live_row.get("turnover_rate"), 2)
    ls = str(live_row.get("limit_status") or "").upper()
    boards = int(live_row.get("boards") or 0) if live_row.get("boards") is not None else None

    touched_up = bool(hi is not None and up_lim is not None and hi >= up_lim - 0.005) if (hi is not None and up_lim is not None) else None
    touched_dn = bool(lo is not None and dn_lim is not None and lo <= dn_lim + 0.005) if (lo is not None and dn_lim is not None) else None

    if ls == "U":
        limit_fact = f"当日封住涨停（{boards}板）" if boards else "当日封住涨停"
    elif ls == "Z":
        limit_fact = "当日盘中触及涨停后炸板未封"
    elif ls == "D":
        limit_fact = "当日封住跌停"
    elif touched_up is False:
        limit_fact = "当日未触及涨停、未发生炸板"
    else:
        limit_fact = "当日非涨停/非炸板状态"

    parts = [f"{_fmt_date(live_td)} 当日实时走势："]
    if op is not None and hi is not None and lo is not None and px is not None:
        up_note = f"（未触及涨停价 {up_lim}）" if (up_lim is not None and touched_up is False) else (f"（触及涨停价 {up_lim}）" if up_lim is not None and touched_up else "")
        dn_note = ""
        if dn_lim is not None and lo is not None:
            if touched_dn:
                dn_note = f"（触及跌停价 {dn_lim}）"
            elif dn_lim > 0 and (lo / dn_lim - 1.0) <= 0.015:
                dn_note = f"（接近跌停价 {dn_lim}）"
        parts.append(f"开盘 {op} / 最高 {hi}{up_note} / 最低 {lo}{dn_note} / 现价 {px}（{pct:+.2f}%）" if pct is not None else f"开盘 {op} / 最高 {hi} / 最低 {lo} / 现价 {px}")
    elif px is not None:
        parts.append(f"现价 {px}（{pct:+.2f}%）" if pct is not None else f"现价 {px}")
    if amt is not None or turn is not None:
        extra = []
        if amt is not None:
            extra.append(f"成交 {amt} 亿")
        if turn is not None:
            extra.append(f"换手 {turn}%")
        parts.append("，" + "、".join(extra))
    parts.append(f"；{limit_fact}。")

    return {
        "trade_date": _fmt_date(live_td),
        "quote_time": live_qt or None,
        "is_current_day": live_is_today,
        "is_stale": not live_is_today,
        "open": op,
        "high": hi,
        "low": lo,
        "price": px,
        "pre_close": pc,
        "pct_chg": pct,
        "up_limit": up_lim,
        "down_limit": dn_lim,
        "amount_yi": amt,
        "turnover_rate": turn,
        "limit_status": ls,
        "boards": boards,
        "touched_up_limit": touched_up,
        "touched_down_limit": touched_dn,
        "today_limit_fact": limit_fact,
        "today_action_summary": "".join(parts),
    }


def get_stock_dossier(
    symbol: str,
    include_live: bool = False,
    include_news: bool = False,
    include_lhb: bool = False,
) -> dict[str, Any]:
    """Assemble a compact, high-signal holographic stock dossier for Agent deep dives."""
    ts_code, local_info = _resolve_symbol_query(symbol)
    if not ts_code:
        return _envelope(
            {"found": False, "query": symbol},
            asof="",
            trade_date="",
            provenance="universe_search",
            data_quality="missing",
            caveats=["未在站内标的库中匹配到该代码或名称，请核对 6 位证券代码或完整名称。"],
        )

    short = ts_code.split(".")[0]
    _, hits_map = store.get_indexes()
    hit = hits_map.get(ts_code) or {"badges": [], "themes": [], "reasons": [], "pools": []}
    name = (local_info or {}).get("name") or ts_code
    industry = (local_info or {}).get("industry") or ""

    # 1. Merge latest market-live.json snapshot ONLY with explicit staleness tagging (never mask old dates!)
    now_bj = services.beijing_now()
    exp_live, _ = _expected_trade_date(now_bj)
    live_snap = services.live_mod.read_file("market-live.json")
    live_td, live_qt, live_map = services._live_stock_map(live_snap)
    live_is_today = bool(live_td and live_td == exp_live)
    live_row = live_map.get(ts_code) or live_map.get(short)
    ladder = load_json("data/limit_ladder.json", {})
    eod_anchor_date = norm_date(ladder.get("date") or load_json("data/evening_plan/latest.json", {}).get("date"))
    quote_block: dict[str, Any] = {
        "local_archive_date": _fmt_date(eod_anchor_date),
        "local_close": (local_info or {}).get("close"),
        "local_pct_chg": (local_info or {}).get("pct_chg"),
        "turnover_rate": (local_info or {}).get("turnover_rate"),
        "circ_mv_yi": (local_info or {}).get("circ_mv_yi"),
        "live_snapshot": _summarize_live_stock_row(live_row, live_td, live_qt, live_is_today),
    }
    if include_live:
        try:
            quote_block["realtime_quote"] = services.fetch_live_quote(ts_code)
        except Exception as exc:
            quote_block["realtime_quote_error"] = str(exc)

    # 2. Historical archive trail (scorecard picks + ladder history)
    picks_trail: list[dict[str, Any]] = []
    df_p = load_csv("data/scorecard/picks.csv")
    if not df_p.empty and "ts_code" in df_p.columns:
        sub_p = df_p[df_p["ts_code"].astype(str).str.upper() == ts_code].sort_values("date", ascending=False)
        for r in sub_p.head(12).to_dict("records"):
            picks_trail.append({
                "date": _fmt_date(r.get("date")),
                "strategy": r.get("strategy"),
                "rank": int(r["rank"]) if pd.notna(r.get("rank")) else None,
                "bucket": r.get("bucket"),
                "ref_close": round_num(r.get("ref_close"), 2),
            })

    ladder_trail: list[dict[str, Any]] = []
    df_l = load_csv("data/sentiment/ladder_history.csv")
    if not df_l.empty:
        codes_col = df_l["code"].astype(str).str.zfill(6)
        sub_l = df_l[codes_col == short].sort_values("date", ascending=False)
        for r in sub_l.head(15).to_dict("records"):
            ladder_trail.append({
                "date": _fmt_date(r.get("date")),
                "limit_times": int(r["limit_times"]) if pd.notna(r.get("limit_times")) else 1,
                "first_time": str(r.get("first_time") or ""),
            })

    # 3. Current ladder attribution & evening pool hits
    ladder = load_json("data/limit_ladder.json", {})
    themes_payload = load_json("data/limit_themes.json", {})
    ladder_date = norm_date(ladder.get("date"))
    attr = attribution_for(ts_code, ladder_date, themes_payload) if ladder_date else None

    ep = review_language.current_wording(load_json("data/evening_plan/latest.json", {}))
    ep_date = norm_date(ep.get("date"))
    ep_hits = []
    for pkey, pval in (ep.get("pools") or {}).items():
        for it in pval.get("items") or []:
            if norm_symbol(it.get("code", "")) == ts_code:
                ep_hits.append({
                    "pool": pkey,
                    "pool_date": _fmt_date(ep_date),
                    "title": pval.get("title"),
                    "methodology_note": str(pval.get("methodology_note") or "")[:180],
                    "tags": it.get("tags") or [],
                    "risks": it.get("risks") or [],
                })

    # 4. Industry signal context
    ind_context = None
    ind_sig = load_json("data/industry_signal/signal.json", {})
    if industry:
        for r in ind_sig.get("rows") or ind_sig.get("industries") or []:
            if industry in str(r.get("name") or "") or str(r.get("name") or "") in industry:
                ind_context = {
                    "industry_name": r.get("name"),
                    "l1_name": r.get("l1_name"),
                    "mv_pct": round_num(r.get("mv_pct"), 1),
                    "amt_pct": round_num(r.get("amt_pct"), 1),
                    "pct_chg": round_num(r.get("pct_chg"), 2),
                }
                break

    # 5. Linked convertible bond
    cb_doc = load_json("data/convertible.json", {})
    linked_bonds = []
    for cls_name, bucket in (cb_doc.get("classes") or {}).items():
        rows = bucket.get("rows") if isinstance(bucket, dict) else bucket
        if not isinstance(rows, list):
            continue
        for r in rows:
            if norm_symbol(r.get("stock_code") or "") == ts_code:
                linked_bonds.append({
                    "bond_code": r.get("bond_code") or r.get("code"),
                    "bond_name": r.get("bond_name") or r.get("name"),
                    "price": round_num(r.get("close") or r.get("price"), 2),
                    "premium_pct": round_num(r.get("premium_pct") or r.get("premium"), 2),
                    "double_low": round_num(r.get("double_low"), 2),
                    "class": cls_name,
                })

    # 6. Abnormal boundary quick summary (without peer expansion)
    abn_res = calc_abnormal_boundary(symbol=ts_code, include_candidates=False)
    abn_data = abn_res.get("data") or {}
    abn_summary = {
        "computed": abn_data.get("computed"),
        "latest_state": abn_data.get("latest_state"),
        "next_serious_summary": abn_data.get("next_serious_summary"),
        "monitor_snapshot": abn_data.get("monitor_snapshot"),
    } if (abn_data.get("computed") or abn_data.get("monitor_snapshot")) else None

    # 7. Optional 7d news & LHB
    news_block = None
    if include_news:
        try:
            nh = industry_drill.get_stock_7d_news_hub(ts_code)
            items = nh.get("items") or nh.get("news") or []
            news_block = {
                "count": len(items),
                "items": [
                    {"time": it.get("time") or it.get("pub_time"), "title": it.get("title"), "source": it.get("source")}
                    for it in items[:10]
                ],
            }
        except Exception as exc:
            news_block = {"error": str(exc)}

    lhb_block = None
    if include_lhb:
        try:
            from api.app import _get_qp_provider
            from quantplay_bridge import dispatch as qp_dispatch
            r = qp_dispatch(_get_qp_provider(), {"id": "agent", "requests": [f"/api/lhb/stock?ts_code={ts_code}"]})
            lhb_block = (r.get("results") or [{}])[0]
        except Exception as exc:
            lhb_block = {"error": str(exc)}

    # Anchor dossier trade_date to live_td ONLY if live_td is genuinely current; otherwise EOD archive date!
    asof_raw = norm_date((live_td if live_is_today else None) or ladder_date or ep_date)
    archive_date_raw = norm_date(ep_date or ladder_date or eod_anchor_date)
    is_prev_archive = bool(live_is_today and archive_date_raw and live_td and archive_date_raw < live_td)
    archive_boundary_note = (
        f"⚠️ 以下标签、题材与战法池均属于【{_fmt_date(archive_date_raw)} 收盘归档】（上一交易日形态），"
        f"绝不代表今日（{_fmt_date(live_td)}）盘中发生了涨停、炸板或回封！今日实时表现请严格以 quote.live_snapshot.today_action_summary 为准。"
        if is_prev_archive
        else f"以下标签与战法池归档日期为 {_fmt_date(archive_date_raw)}。"
    )
    archive_hits_block = {
        "archive_date": _fmt_date(archive_date_raw),
        "is_previous_session_archive": is_prev_archive,
        "time_boundary_note": archive_boundary_note,
        "badges": hit.get("badges") or [],
        "themes": hit.get("themes") or [],
        "reasons": hit.get("reasons") or [],
        "evening_pools": ep_hits,
        "latest_ths_attribution": attr,
    }
    dossier = {
        "found": True,
        "code": ts_code,
        "name": name,
        "industry": industry,
        "quote": quote_block,
        "eod_archive_hits": archive_hits_block,
        "current_hits": archive_hits_block,
        "archive_trail": {
            "scorecard_pick_count": len(picks_trail),
            "recent_scorecard_picks": picks_trail[:8],
            "limit_up_archive_count": len(ladder_trail),
            "max_archived_boards": max((x["limit_times"] for x in ladder_trail), default=0),
            "recent_limit_ups": ladder_trail[:8],
        },
        "industry_signal_context": ind_context,
        "abnormal_boundary": abn_summary,
        "linked_convertible_bonds": linked_bonds,
        "news_7d": news_block,
        "lhb": lhb_block,
    }
    return _envelope(
        dossier,
        asof=(live_qt if live_is_today and live_qt else _fmt_date(asof_raw)),
        trade_date=asof_raw,
        provenance="stock_holographic_dossier",
        is_live_data=live_is_today,
        caveats=[
            "个股研报包仅整合站内公开行情、归档轨迹、异动规则与题材标签，不包含财报现金流核验或私有账户风险。",
            "如需深度研讨，请结合 get_methodology_and_lint 补全触发条件、失效条件与反证证据。",
        ],
    )


# ==================== TOOL 5: run_pool_event_study ====================

@lru_cache(maxsize=4)
def _load_price_panel_cached(mtime_key: tuple[float, float]) -> tuple[list[str], dict[str, int], dict[str, dict[str, float]]]:
    """Load adjusted close prices from scorecard/prices.csv + relay_prices.json into fast lookup."""
    prices: dict[str, dict[str, float]] = {}
    all_dates: set[str] = set()

    df_pr = load_csv("data/scorecard/prices.csv")
    if not df_pr.empty and {"date", "ts_code", "adj_close"} <= set(df_pr.columns):
        df_pr = df_pr.dropna(subset=["date", "ts_code", "adj_close"])
        for d_raw, code_raw, px in zip(df_pr["date"], df_pr["ts_code"], df_pr["adj_close"]):
            d = norm_date(d_raw)
            c = str(code_raw).strip().upper()
            v = float(px)
            if d and c and math.isfinite(v) and v > 0:
                prices.setdefault(c, {})[d] = v
                all_dates.add(d)

    rp = load_json("data/speculation/relay_prices.json", {})
    for sym, bars in (rp.get("series") or {}).items():
        if not isinstance(bars, list):
            continue
        m = re.fullmatch(r"(sh|sz|bj)(\d{6})", str(sym).lower())
        if not m:
            continue
        ts_code = f"{m.group(2)}.{m.group(1).upper()}"
        if ts_code in prices:
            continue  # Keep single consistent adj_close basis per ticker
        for b in bars:
            d = norm_date(b.get("date"))
            v = b.get("adj_close")
            if d and v is not None and math.isfinite(float(v)) and float(v) > 0:
                prices.setdefault(ts_code, {})[d] = float(v)
                all_dates.add(d)

    cal_dates = sorted(all_dates)
    idx_map = {d: i for i, d in enumerate(cal_dates)}
    return cal_dates, idx_map, prices


def _price_panel() -> tuple[list[str], dict[str, int], dict[str, dict[str, float]]]:
    p1 = ROOT / "data" / "scorecard" / "prices.csv"
    p2 = ROOT / "data" / "speculation" / "relay_prices.json"
    key = (p1.stat().st_mtime if p1.is_file() else 0.0, p2.stat().st_mtime if p2.is_file() else 0.0)
    return _load_price_panel_cached(key)


def _regime_bucket_name(up_ratio: float | None) -> str:
    if up_ratio is None:
        return "未知环境"
    if up_ratio < 30:
        return "普跌冰点(<30%)"
    if up_ratio < 45:
        return "弱势分化(30-45%)"
    if up_ratio < 65:
        return "结构分化(45-65%)"
    return "普涨偏暖(>=65%)"


def run_pool_event_study(
    pool: str = "rps",
    horizon_days: list[int] | None = None,
    start_date: str | None = None,
    end_date: str | None = None,
    up_ratio_min: float | None = None,
    up_ratio_max: float | None = None,
    limit_up_min: int | None = None,
    limit_up_max: int | None = None,
    max_rank: int | None = None,
    cost_bps: float = 25.0,
) -> dict[str, Any]:
    """Run a Point-in-Time, regime-conditioned event study on archived pools with anti-bias audit."""
    pool_key = str(pool or "rps").strip().lower()
    horizons = sorted({int(h) for h in (horizon_days or [1, 3, 5]) if 1 <= int(h) <= 20})
    if not horizons:
        horizons = [1, 3, 5]

    s_date = norm_date(start_date) if start_date else ""
    e_date = norm_date(end_date) if end_date else ""
    cost_pct = max(float(cost_bps or 0.0), 0.0) / 100.0  # 25 bps -> 0.25%

    cal_dates, date_idx, prices = _price_panel()
    breadth_map = _breadth_lookup()

    # 1. Load Point-in-Time signals
    signals: list[dict[str, Any]] = []
    source_desc = ""

    if pool_key in SCORECARD_STRATEGIES:
        source_desc = f"scorecard/picks.csv ({pool_key})"
        df_p = load_csv("data/scorecard/picks.csv")
        if not df_p.empty:
            sub = df_p[df_p["strategy"].astype(str).str.lower() == pool_key]
            for r in sub.to_dict("records"):
                d = norm_date(r.get("date"))
                if not d:
                    continue
                if s_date and d < s_date:
                    continue
                if e_date and d > e_date:
                    continue
                rank = int(r["rank"]) if pd.notna(r.get("rank")) else None
                if max_rank is not None and (rank is None or rank > int(max_rank)):
                    continue
                signals.append({
                    "date": d,
                    "ts_code": str(r.get("ts_code") or "").strip().upper(),
                    "name": str(r.get("name") or ""),
                    "rank": rank,
                })
    elif pool_key in STANDARD_POOL_KEYS:
        source_desc = f"evening_plan/history ({pool_key})"
        hist_dir = ROOT / "data" / "evening_plan" / "history"
        if hist_dir.is_dir():
            for fp in sorted(hist_dir.glob("*.json")):
                d = norm_date(fp.stem)
                if not d:
                    continue
                if s_date and d < s_date:
                    continue
                if e_date and d > e_date:
                    continue
                doc = load_json(f"data/evening_plan/history/{fp.name}", {})
                items = ((doc.get("pools") or {}).get(pool_key) or {}).get("items") or []
                for idx_i, it in enumerate(items, 1):
                    if max_rank is not None and idx_i > int(max_rank):
                        continue
                    signals.append({
                        "date": d,
                        "ts_code": norm_symbol(it.get("code") or ""),
                        "name": str(it.get("name") or ""),
                        "rank": idx_i,
                    })
    else:
        return _envelope(
            {
                "error": f"不支持的策略池 '{pool_key}'",
                "supported_pools": list(SCORECARD_STRATEGIES) + list(STANDARD_POOL_KEYS),
            },
            asof=cal_dates[-1] if cal_dates else "",
            trade_date=cal_dates[-1] if cal_dates else "",
            provenance="event_study_engine",
            data_quality="invalid_request",
        )

    # 2. Apply strictly T-day regime filters
    filtered_signals: list[dict[str, Any]] = []
    excluded_by_regime = 0
    for sig in signals:
        b = breadth_map.get(sig["date"]) or {}
        ur = b.get("up_ratio_pct")
        lu = b.get("limit_up")
        if up_ratio_min is not None and (ur is None or ur < float(up_ratio_min)):
            excluded_by_regime += 1
            continue
        if up_ratio_max is not None and (ur is None or ur > float(up_ratio_max)):
            excluded_by_regime += 1
            continue
        if limit_up_min is not None and (lu is None or lu < int(limit_up_min)):
            excluded_by_regime += 1
            continue
        if limit_up_max is not None and (lu is None or lu > int(limit_up_max)):
            excluded_by_regime += 1
            continue
        sig["up_ratio_pct"] = ur
        sig["regime_bucket"] = _regime_bucket_name(ur)
        filtered_signals.append(sig)

    # 3. Compute forward adjusted-close returns per horizon
    horizon_stats: dict[str, Any] = {}
    primary_h = horizons[0]
    cases_by_horizon: dict[str, dict[str, list[dict[str, Any]]]] = {}

    for h in horizons:
        rets_gross: list[float] = []
        rets_net: list[float] = []
        missing_t0 = 0
        missing_th = 0
        insufficient_future = 0
        bucket_rets: dict[str, list[float]] = {}
        h_records: list[dict[str, Any]] = []

        for sig in filtered_signals:
            d0 = sig["date"]
            pos = date_idx.get(d0)
            if pos is None:
                missing_t0 += 1
                continue
            if pos + h >= len(cal_dates):
                insufficient_future += 1
                continue
            dh = cal_dates[pos + h]
            px_map = prices.get(sig["ts_code"]) or {}
            p0 = px_map.get(d0)
            ph = px_map.get(dh)
            if p0 is None:
                missing_t0 += 1
                continue
            if ph is None:
                missing_th += 1
                continue
            gross = (ph / p0 - 1.0) * 100.0
            net = gross - cost_pct
            rets_gross.append(gross)
            rets_net.append(net)
            bucket_rets.setdefault(sig["regime_bucket"], []).append(net)
            h_records.append({
                "signal_date": _fmt_date(d0),
                "exit_date": _fmt_date(dh),
                "ts_code": sig["ts_code"],
                "name": sig["name"],
                "gross_ret_pct": round_num(gross, 2),
                "net_ret_pct": round_num(net, 2),
                "up_ratio_pct": sig["up_ratio_pct"],
                "regime_bucket": sig["regime_bucket"],
            })

        h_records.sort(key=lambda x: x["net_ret_pct"])
        cases_by_horizon[f"T+{h}"] = {
            "worst_5": h_records[:5],
            "best_3": list(reversed(h_records[-3:])) if h_records else [],
        }

        arr_g = np.array(rets_gross, dtype=float)
        arr_n = np.array(rets_net, dtype=float)
        priced = len(rets_net)
        evaluable = max(len(filtered_signals) - insufficient_future, 0)
        wins = arr_n[arr_n > 0]
        losses = arr_n[arr_n <= 0]
        avg_win = float(wins.mean()) if len(wins) else None
        avg_loss = float(losses.mean()) if len(losses) else None
        payoff = (avg_win / abs(avg_loss)) if (avg_win is not None and avg_loss is not None and avg_loss < 0) else None

        by_bucket = {}
        for bname, vals in bucket_rets.items():
            ba = np.array(vals, dtype=float)
            by_bucket[bname] = {
                "count": int(len(ba)),
                "win_rate_pct": round_num(float((ba > 0).mean() * 100.0), 1),
                "mean_net_ret_pct": round_num(float(ba.mean()), 2),
                "median_net_ret_pct": round_num(float(np.median(ba)), 2),
            }

        horizon_stats[f"T+{h}"] = {
            "priced_samples": priced,
            "missing_t0_price": missing_t0,
            "missing_exit_price": missing_th,
            "too_recent_unmatured": insufficient_future,
            "coverage_pct": round_num((priced / evaluable * 100.0) if evaluable > 0 else 0.0, 1),
            "win_rate_pct": round_num(float((arr_n > 0).mean() * 100.0), 1) if priced else None,
            "gross_mean_ret_pct": round_num(float(arr_g.mean()), 2) if priced else None,
            "net_mean_ret_pct": round_num(float(arr_n.mean()), 2) if priced else None,
            "net_median_ret_pct": round_num(float(np.median(arr_n)), 2) if priced else None,
            "p25_net_pct": round_num(float(np.percentile(arr_n, 25)), 2) if priced else None,
            "p75_net_pct": round_num(float(np.percentile(arr_n, 75)), 2) if priced else None,
            "avg_win_pct": round_num(avg_win, 2),
            "avg_loss_pct": round_num(avg_loss, 2),
            "payoff_ratio": round_num(payoff, 2),
            "max_gain_pct": round_num(float(arr_n.max()), 2) if priced else None,
            "max_loss_pct": round_num(float(arr_n.min()), 2) if priced else None,
            "by_regime_bucket": by_bucket,
        }

    prim_key = f"T+{primary_h}"
    worst_5 = (cases_by_horizon.get(prim_key) or {}).get("worst_5") or []
    best_5 = (cases_by_horizon.get(prim_key) or {}).get("best_3") or []

    signal_dates = sorted({s["date"] for s in filtered_signals})
    asof_d = cal_dates[-1] if cal_dates else ""

    return _envelope(
        {
            "study_spec": {
                "pool": pool_key,
                "source": source_desc,
                "horizons": [f"T+{h}" for h in horizons],
                "cost_bps": float(cost_bps or 0.0),
                "regime_filters": {
                    "up_ratio_min": up_ratio_min,
                    "up_ratio_max": up_ratio_max,
                    "limit_up_min": limit_up_min,
                    "limit_up_max": limit_up_max,
                    "max_rank": max_rank,
                },
            },
            "sample_audit": {
                "raw_signals": len(signals),
                "excluded_by_regime_filter": excluded_by_regime,
                "matched_signals": len(filtered_signals),
                "signal_days": len(signal_dates),
                "date_span": [_fmt_date(signal_dates[0]), _fmt_date(signal_dates[-1])] if signal_dates else [],
            },
            "horizons": horizon_stats,
            "anti_bias_cases": {
                "primary_horizon": prim_key,
                "worst_5": worst_5,
                "best_3": best_5,
                "by_horizon": cases_by_horizon,
            },
        },
        asof=_fmt_date(asof_d),
        trade_date=asof_d,
        provenance="point_in_time_event_study",
        data_quality="complete" if filtered_signals else "empty",
        caveats=[
            "收益按 T 日收盘至 T+h 收盘复权价差扣除设定交易成本估算；涨停封死、一字板或跌停流动性受限时现实中可能无法按收盘价成交。",
            "历史事件研究仅用于假设证伪与分市场体制对照，不能代表未来实盘收益。",
        ],
    )


# ==================== TOOL 6: get_methodology_and_lint ====================

_SITE_METRICS_GLOSSARY: list[dict[str, Any]] = [
    {
        "id": "metric:relay_temperature",
        "title": "四维接力温度（relay_temperature）维度与权重释义",
        "category": "站内核心指标",
        "keywords": ["四维接力温度", "接力温度", "维度", "释义", "高标接力", "亏钱承接", "分歧", "炸板高标", "high_relay", "loss_control", "divergence", "broken_high"],
        "definition": (
            "满分 100℃，由四个短线生态维度动态加权合成："
            "1) 高标接力（high_relay）：高连板换手晋级率与空间高度；"
            "2) 亏钱承接（loss_control）：昨连板/昨涨停次日日内承接中位与大面率（大跌核按钮比例）；"
            "3) 分歧度（divergence）：昨涨停次日收益四分位差（P75-P25）与红盘率；"
            "4) 炸板高标（broken_high）：高位炸板次日修复情况（无样本时为 null，权重动态归 0 并重分配给其余三项）。"
            "区间体感参考：<30℃冰点核按钮 / 30~45℃退潮分歧核人 / 45~65℃震荡分化 / ≥65℃活跃主升。"
        ),
    },
    {
        "id": "metric:abnormal_boundary",
        "title": "A股异动与严重异动红线（calc_abnormal_boundary）口径",
        "category": "站内核心指标",
        "keywords": ["异动", "严重异动", "红线", "偏离", "10日100%", "30日200%", "3日20%", "abnormal"],
        "definition": (
            "基于交易所规则硬计算：普通异动为 3 个交易日收盘价涨幅偏离对应基准指数 ≥20%（主板）或 ≥30%（创业板/科创板）；"
            "严重异动为 10 个交易日偏离 ≥100% 或 30 个交易日偏离 ≥200%。严禁模型心算，必须调用 calc_abnormal_boundary。"
        ),
    },
    {
        "id": "metric:institution_radar",
        "title": "机构雷达与股指期货年化贴水（get_institution_radar）",
        "category": "站内核心指标",
        "keywords": ["贴水", "基差", "期货", "IM", "IC", "IF", "IH", "流动性压力", "ETF", "调仓", "radar"],
        "definition": (
            "监测四大股指期货主力合约贴水率与按剩余到期天数折算的年化贴水率（IM 年化贴水 ≥10% 预警、≥15% 极端），"
            "结合全市场跌停家数、下跌家数、小盘股(≤50亿)中位涨跌及核心宽基 ETF 相对 20 日量比与份额申赎判定流动性压力。"
        ),
    },
    {
        "id": "metric:convertible_bonds",
        "title": "可转债投机台分类与 10 日前二统计（get_convertible_bonds）",
        "category": "站内核心指标",
        "keywords": ["可转债", "转债", "双低", "溢价率", "日结", "rank1", "rank2", "深水", "convertible"],
        "definition": (
            "A股可转债上市次日起统一实行 T+0 与 ±20% 涨跌幅（不区分主板/双创正股）。"
            "站内按当日涨跌幅与弹性分为 A/B/C/N 四类，并统计近 10 个交易日「昨日涨幅榜第1/第2名」次日的昨收→今开（隔夜）、"
            "今开→今收（日内）与开盘下3%触价→今收表现；low→close 为事后上限不作胜率统计。"
        ),
    },
]


def get_methodology_and_lint(
    action: str = "search",
    query: str | None = None,
    style: str | None = None,
    draft_text: str | None = None,
    limit: int = 5,
    _caller_tier: str = "admin",
) -> dict[str, Any]:
    """Search 181 methodology / strategy playbooks / site metrics glossary, or lint an Agent research draft."""
    act = str(action or "search").strip().lower()
    is_guest = str(_caller_tier or "guest").strip().lower() == "guest"
    limit = min(max(int(limit or 5), 1), 3 if is_guest else 15)
    now_iso = services.beijing_now().strftime("%Y-%m-%d")
    exp_td, _ = _expected_trade_date()

    # Lint mode: check draft against anti-hallucination & discipline guardrails
    if act == "lint" or (draft_text and act != "search"):
        text = str(draft_text or "").strip()
        if not text:
            return _envelope(
                {"passed": False, "linter_version": playbooks.VERSION, "error": "draft_text 不能为空"},
                asof=now_iso,
                trade_date=exp_td,
                provenance="review_language_linter",
                data_quality="invalid_request",
            )
        banned_hits = []
        for pat, category, suggestion in _BANNED_PHRASE_RULES:
            for m in pat.finditer(text):
                banned_hits.append({
                    "matched": m.group(0),
                    "category": category,
                    "suggestion": suggestion,
                })
        missing_sections = []
        present_sections = []
        for key, label, pat in _REQUIRED_DISCIPLINE_SECTIONS:
            if pat.search(text):
                present_sections.append({"key": key, "label": label})
            else:
                missing_sections.append({"key": key, "label": label})

        neutralized = review_language.current_wording(text)
        score = max(0, 100 - len(banned_hits) * 15 - len(missing_sections) * 15)
        passed = len(banned_hits) == 0 and len(missing_sections) == 0
        return _envelope(
            {
                "passed": passed,
                "linter_version": playbooks.VERSION,
                "discipline_score": score,
                "banned_hits": banned_hits,
                "present_sections": present_sections,
                "missing_sections": missing_sections,
                "changed_by_neutralizer": neutralized != text,
                "neutralized_preview": neutralized if neutralized != text else None,
                "checklist_hint": "合格的个股/策略研报必须写清：数据截止口径、触发确认条件、明确失效/反证条件、流动性或异动风险边界，且不含主观资金臆测与收益承诺。",
            },
            asof=now_iso,
            trade_date=exp_td,
            provenance="review_language_linter",
            caveats=["纪律质检仅检验表达客观性与反证结构完整性，不对研报观点对错背书。"],
        )

    # Playbook / methodology / glossary search mode
    m_doc = load_json("data/methodology_181.json", {})
    articles = m_doc.get("articles") or []

    matched_playbooks = {}
    if style:
        sk = style.strip().lower()
        for k, v in playbooks.PLAYBOOKS.items():
            if sk in k.lower() or sk in str(v.get("name") or "").lower():
                matched_playbooks[k] = v
    else:
        matched_playbooks = playbooks.PLAYBOOKS

    raw_q = str(query or "").strip()
    if is_guest and raw_q and re.fullmatch(r"#?\d{1,3}", raw_q):
        return _envelope(
            {
                "playbook_version": playbooks.VERSION,
                "methodology_version": str(m_doc.get("version") or "1.0"),
                "playbooks": matched_playbooks,
                "sources": playbooks.SOURCES,
                "methodology_total": len(articles),
                "matched_glossary": [],
                "matched_articles": [],
                "access_tier": "guest",
                "error": "访客模式不支持按编号逐篇枚举 181 篇方法论，请按主题关键词（如「低吸」「二板」「趋势」「四维接力温度」）检索，或登录账号生成个人 API Key 后使用完整检索。",
            },
            asof=now_iso,
            trade_date=exp_td,
            provenance="methodology_181_and_playbooks",
            data_quality="invalid_request",
            caveats=["访客模式仅开放主题关键词摘要检索，防止批量枚举知识库。"],
        )

    q = raw_q.lower().lstrip("#")
    tokens = [tok for tok in re.split(r"[\s,，、/|]+", q) if tok]

    # Match built-in site metrics glossary first (always accessible to explain site metrics)
    matched_glossary: list[dict[str, Any]] = []
    if tokens:
        scored_g: list[tuple[int, dict[str, Any]]] = []
        for g in _SITE_METRICS_GLOSSARY:
            hay_g = " ".join([g["title"], g["definition"], *g["keywords"]]).lower()
            hit_cnt = sum(1 for tok in tokens if tok in hay_g)
            if q in hay_g:
                hit_cnt += 2
            if hit_cnt > 0:
                scored_g.append((hit_cnt, {
                    "id": g["id"],
                    "title": g["title"],
                    "category": g["category"],
                    "definition": g["definition"],
                }))
        scored_g.sort(key=lambda x: -x[0])
        matched_glossary = [item for _, item in scored_g[:limit]]

    # Match 181 methodology articles with tokenized scoring (instead of strict full-phrase substring)
    scored_articles: list[tuple[int, dict[str, Any]]] = []
    for art in articles:
        if tokens:
            hay = " ".join([
                str(art.get("id") or ""),
                str(art.get("title") or ""),
                str(art.get("category_name") or ""),
                str(art.get("pool_key") or ""),
                str(art.get("core_rule") or ""),
            ]).lower()
            hit_cnt = sum(1 for tok in tokens if tok in hay)
            if q in hay:
                hit_cnt += 2
            if hit_cnt == 0:
                continue
        else:
            hit_cnt = 1
        item_out: dict[str, Any] = {
            "id": f"#{art.get('id')}",
            "title": art.get("title"),
            "category": art.get("category_name"),
            "pool_key": art.get("pool_key"),
            "core_rule": review_language.current_wording(art.get("core_rule") or ""),
        }
        if not is_guest:
            item_out["excerpt"] = str(art.get("content") or "")[:360]
        scored_articles.append((hit_cnt, item_out))

    if tokens:
        scored_articles.sort(key=lambda x: -x[0])
    matched_articles = [item for _, item in scored_articles[:limit]]

    payload_out: dict[str, Any] = {
        "playbook_version": playbooks.VERSION,
        "methodology_version": str(m_doc.get("version") or "1.0"),
        "playbooks": matched_playbooks,
        "sources": playbooks.SOURCES,
        "methodology_total": len(articles),
        "matched_glossary": matched_glossary,
        "matched_articles": matched_articles,
        "access_tier": "guest" if is_guest else str(_caller_tier),
    }
    if is_guest:
        payload_out["guest_note"] = "当前为访客摘要模式（单次最多返回 3 篇核心规则要点，每日限 8 次检索）；登录 chilam.club 生成个人 API Key 后可解锁完整正文摘录与更高频次。"

    return _envelope(
        payload_out,
        asof=now_iso,
        trade_date=exp_td,
        provenance="methodology_181_and_playbooks",
        caveats=["方法论与战法模板属于研究假设与观察流程，不能直接等同于已验证胜率的自动交易信号。"],
    )


# ==================== TOOL 7: get_intraday_watch (盘中半实时看盘哨兵) ====================

_WATCH_LOCK = threading.Lock()
_WATCH_SESSIONS: dict[str, dict[str, Any]] = {}


def _parse_watch_rules(raw_rules: Any) -> list[dict[str, Any]]:
    """Normalize dict rules or shorthand strings like '300703:above=19.5,below=17.2,pct_below=-4'."""
    if not raw_rules:
        return []
    if isinstance(raw_rules, str):
        raw_rules = [x.strip() for x in raw_rules.split(";") if x.strip()]
    if not isinstance(raw_rules, list):
        return []

    parsed: list[dict[str, Any]] = []
    for item in raw_rules:
        if isinstance(item, dict):
            sym = str(item.get("symbol") or item.get("code") or "").strip()
            if not sym:
                continue
            ts_code, info = _resolve_symbol_query(sym)
            parsed.append({
                "symbol": ts_code or sym.upper(),
                "name": (info or {}).get("name") or str(item.get("name") or sym),
                "trigger_above": float(item["trigger_above"]) if item.get("trigger_above") is not None else (
                    float(item["above"]) if item.get("above") is not None else None
                ),
                "invalidate_below": float(item["invalidate_below"]) if item.get("invalidate_below") is not None else (
                    float(item["below"]) if item.get("below") is not None else None
                ),
                "pct_above": float(item["pct_above"]) if item.get("pct_above") is not None else None,
                "pct_below": float(item["pct_below"]) if item.get("pct_below") is not None else None,
                "note": str(item.get("note") or ""),
            })
        elif isinstance(item, str) and ":" in item:
            sym_part, cond_part = item.split(":", 1)
            ts_code, info = _resolve_symbol_query(sym_part.strip())
            if not ts_code:
                continue
            rec: dict[str, Any] = {
                "symbol": ts_code,
                "name": (info or {}).get("name") or sym_part.strip(),
                "trigger_above": None,
                "invalidate_below": None,
                "pct_above": None,
                "pct_below": None,
                "note": "",
            }
            for kv in cond_part.split(","):
                if "=" not in kv:
                    continue
                k, v = kv.split("=", 1)
                k = k.strip().lower()
                v = v.strip()
                try:
                    if k in ("above", "trigger_above", "trigger"):
                        rec["trigger_above"] = float(v)
                    elif k in ("below", "invalidate_below", "invalidate", "stop"):
                        rec["invalidate_below"] = float(v)
                    elif k in ("pct_above", "up"):
                        rec["pct_above"] = float(v)
                    elif k in ("pct_below", "down"):
                        rec["pct_below"] = float(v)
                    elif k == "note":
                        rec["note"] = v
                except ValueError:
                    continue
            parsed.append(rec)
    return parsed


def _recommended_anchor(now_hm: str, phase_name: str) -> str:
    if phase_name in ("休市", "日历待更新"):
        return "非交易日（休市静默）"
    if "09:20" <= now_hm < "09:30":
        return "集合竞价体检 (09:25-09:29)"
    if "09:30" <= now_hm <= "10:05":
        return "开盘黄金30分 (09:30-10:05)"
    if "11:15" <= now_hm <= "11:30":
        return "午盘前小结 (11:25)"
    if "11:30" < now_hm < "13:00":
        return "午间休市（静默）"
    if "13:00" <= now_hm <= "13:20":
        return "午后开盘承接 (13:05-13:20)"
    if "14:35" <= now_hm <= "14:58":
        return "尾盘确认窗口 (14:40-14:55)"
    if now_hm >= "15:00":
        return "已收盘（可转盘后复盘）"
    return "盘中常规巡检"


def _compute_staleness(quote_time: str, live_td: str, now_bj: datetime, is_trading: bool) -> tuple[bool, float | None]:
    if not quote_time:
        return (is_trading, None)
    today_raw = now_bj.strftime("%Y%m%d")
    if is_trading and live_td and live_td != today_raw:
        return (True, None)
    try:
        clean = quote_time.replace("T", " ")[:19]
        qt_dt = datetime.strptime(clean, "%Y-%m-%d %H:%M:%S")
        now_naive = now_bj.replace(tzinfo=None)
        age_min = (now_naive - qt_dt).total_seconds() / 60.0
        return (is_trading and age_min > 10.0, round_num(age_min, 1))
    except Exception:
        return (False, None)


def get_intraday_watch(
    watchlist: list[str] | str | None = None,
    rules: list[Any] | str | None = None,
    session_id: str = "default",
    temp_delta_threshold: float = 10.0,
    broken_rate_threshold: float = 30.0,
    abnormal_room_pct: float = 2.0,
    fetch_live_watchlist: bool = True,
    only_if_alert: bool = False,
    reset_session: bool = False,
    _override_live_snap: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Semi-realtime intraday watchdog: zero-token server-side delta & alert filter.

    Only sets ``should_wake_agent=True`` when concrete rule triggers, severe abnormal
    pin-line alerts, high-board shocks, or sharp regime swings occur.
    """
    now_bj = services.beijing_now()
    now_hm = now_bj.strftime("%H:%M")
    sess = services._session_mode(now_bj)
    phase_name = str(sess.get("phase") or "")
    is_trading = phase_name in ("集合竞价", "交易中")

    # Parse watchlist + rules
    if isinstance(watchlist, str):
        wl_raw = [x.strip() for x in watchlist.split(",") if x.strip()]
    elif isinstance(watchlist, list):
        wl_raw = [str(x).strip() for x in watchlist if str(x).strip()]
    else:
        wl_raw = []

    parsed_rules = _parse_watch_rules(rules)
    watched_codes: list[str] = []
    watched_names: dict[str, str] = {}
    for sym in wl_raw:
        ts_code, info = _resolve_symbol_query(sym)
        if ts_code and ts_code not in watched_codes:
            watched_codes.append(ts_code)
            watched_names[ts_code] = (info or {}).get("name") or sym
    for r in parsed_rules:
        if r["symbol"] not in watched_codes:
            watched_codes.append(r["symbol"])
            watched_names[r["symbol"]] = r["name"]

    # 1. Read shared 5-min full-market snapshot & verify strict date alignment
    exp_live, _ = _expected_trade_date(now_bj)
    live_snap = _override_live_snap if _override_live_snap is not None else services.live_mod.read_file("market-live.json")
    live_td, quote_time, live_map = services._live_stock_map(live_snap)
    is_stale, age_min = _compute_staleness(quote_time, live_td, now_bj, is_trading)
    if live_td and live_td != exp_live:
        is_stale = True
    market_snap_fresh = bool(live_map) and not is_stale
    snapshot_source = "market_live_5m" if market_snap_fresh else ("stale_market_live_5m" if live_map else "eod_archive_only")

    # 2. Optional 30s-cached Tencent batch quotes for short watchlist (keeps local testing live!)
    live_batch: dict[str, dict[str, Any]] = {}
    batch_quote_time: str | None = None
    if fetch_live_watchlist and watched_codes and not market_snap_fresh:
        try:
            live_batch = services.fetch_batch_quotes(watched_codes[:30], ttl=30.0) or {}
            if live_batch:
                batch_quote_time = now_bj.strftime("%Y-%m-%d %H:%M:%S")
                if not live_map:
                    snapshot_source = "live_batch_quotes"
        except Exception:
            live_batch = {}

    # 3. Extract market pulse & relay temperature ONLY when market snapshot is fresh (NEVER fake old pulse as live!)
    derived = load_json("data/sentiment/derived.json", {})
    ladder = load_json("data/limit_ladder.json", {})
    ladder_stocks = ladder.get("stocks") or []
    ladder_date = norm_date(ladder.get("date"))

    up_cnt = down_cnt = up_ratio = limit_up = limit_down = broken_cnt = broken_rate = amount_yi = None
    rt_score = None
    rt_label = ""
    live_relay_summary = None

    if market_snap_fresh:
        s_live = (live_snap or {}).get("summary") or {}
        up_cnt = s_live.get("up")
        down_cnt = s_live.get("down")
        if up_cnt is not None and down_cnt is not None and (int(up_cnt) + int(down_cnt)) > 0:
            up_ratio = round_num(int(up_cnt) / (int(up_cnt) + int(down_cnt)) * 100.0, 2)
        limit_up = s_live.get("limit_up")
        limit_down = s_live.get("limit_down")
        broken_cnt = s_live.get("broken")
        if limit_up is not None and broken_cnt is not None and (int(limit_up) + int(broken_cnt)) > 0:
            broken_rate = round_num(int(broken_cnt) / (int(limit_up) + int(broken_cnt)) * 100.0, 1)
        amount_yi = round_num(s_live.get("amount_yi"), 2) if s_live.get("amount_yi") is not None else None

        if _are_adjacent_trading_days(ladder_date, live_td):
            relay_temp = services._resolve_relay_temperature(
                derived,
                ladder_stocks,
                ladder_date,
                live_snap,
                use_live=True,
                is_closing_snapshot=False,
            )
            if isinstance(relay_temp, dict) and relay_temp.get("status") == "ok":
                rt_score = round_num(relay_temp.get("score"), 1)
                rt_label = str(relay_temp.get("label") or "")
            live_relay_summary, _ = services._build_live_relay_summary(ladder_stocks, ladder_date, live_snap)
            if isinstance(live_relay_summary, dict) and rt_score is not None:
                live_relay_summary = dict(live_relay_summary)
                live_relay_summary["aligned_relay_temp"] = rt_score
                live_relay_summary["aligned_label"] = rt_label
                raw_lbl = str(live_relay_summary.get("label") or live_relay_summary.get("status") or "")
                if rt_score < 45.0 and any(k in raw_lbl for k in ("暖", "顺畅", "强", "热", "活跃")):
                    live_relay_summary["raw_sample_label"] = raw_lbl
                    live_relay_summary["label"] = f"{rt_label}（以四维接力温度 {rt_score}℃ 为准；昨日连板样本溢价分化）"
                    if "status" in live_relay_summary:
                        live_relay_summary["status"] = rt_label
                    live_relay_summary["calibration_note"] = "已与 get_market_regime 四维接力温度口径强制对齐，避免少量昨日连板红盘掩盖高标炸板与大面风险。"
        elif ladder_date == live_td and norm_date(derived.get("date")) == live_td:
            eod_rt = derived.get("relay_temperature") if isinstance(derived, dict) else None
            if isinstance(eod_rt, dict) and eod_rt.get("status") == "ok":
                rt_score = round_num(eod_rt.get("score"), 1)
                rt_label = str(eod_rt.get("label") or "")

    # 4. Load / compare against previous check for this session_id
    sid = str(session_id or "default").strip()[:64] or "default"
    now_mono = time.monotonic()
    with _WATCH_LOCK:
        if reset_session:
            _WATCH_SESSIONS.pop(sid, None)
        prev = _WATCH_SESSIONS.get(sid)

    delta_vs_prev: dict[str, Any] | None = None
    if prev:
        delta_vs_prev = {
            "elapsed_sec": round_num(now_mono - prev["ts"], 1),
            "relay_temp_diff": round_num(rt_score - prev["rt_score"], 1) if (rt_score is not None and prev.get("rt_score") is not None) else None,
            "up_ratio_diff": round_num(up_ratio - prev["up_ratio"], 2) if (up_ratio is not None and prev.get("up_ratio") is not None) else None,
            "limit_up_diff": (int(limit_up) - int(prev["limit_up"])) if (limit_up is not None and prev.get("limit_up") is not None) else None,
            "limit_down_diff": (int(limit_down) - int(prev["limit_down"])) if (limit_down is not None and prev.get("limit_down") is not None) else None,
            "broken_diff": (int(broken_cnt) - int(prev["broken_cnt"])) if (broken_cnt is not None and prev.get("broken_cnt") is not None) else None,
        }

    alerts: list[dict[str, Any]] = []
    suppressed_stale_market_alerts = 0

    # --- Alert Class 1: Market Regime Swings (only when full-market snapshot is fresh!) ---
    if market_snap_fresh:
        if delta_vs_prev and delta_vs_prev.get("relay_temp_diff") is not None:
            diff_t = float(delta_vs_prev["relay_temp_diff"])
            if abs(diff_t) >= float(temp_delta_threshold):
                alerts.append({
                    "type": "regime_swing",
                    "scope": "market",
                    "severity": "high",
                    "title": f"四维接力温度骤{'升' if diff_t > 0 else '降'} {diff_t:+.1f}℃",
                    "detail": f"当前 {rt_score}℃（{rt_label}），较上次巡检（{prev.get('rt_score')}℃）变化 {diff_t:+.1f}℃。",
                    "metric": {"current": rt_score, "previous": prev.get("rt_score"), "diff": diff_t},
                })
        if broken_rate is not None and broken_rate >= float(broken_rate_threshold):
            prev_br = prev.get("broken_rate") if prev else None
            if prev_br is None or prev_br < float(broken_rate_threshold) or (broken_rate - prev_br) >= 5.0:
                alerts.append({
                    "type": "broken_rate_high",
                    "scope": "market",
                    "severity": "high" if broken_rate >= 40.0 else "medium",
                    "title": f"盘中炸板率偏高：{broken_rate:.1f}%",
                    "detail": f"当前涨停 {limit_up} 家、炸板 {broken_cnt} 家，封板稳定性走弱，追高容错率下降。",
                    "metric": {"broken_rate_pct": broken_rate, "limit_up": limit_up, "broken": broken_cnt},
                })
        if delta_vs_prev and delta_vs_prev.get("limit_down_diff") is not None and int(delta_vs_prev["limit_down_diff"]) >= 5:
            ld_diff = int(delta_vs_prev["limit_down_diff"])
            alerts.append({
                "type": "limit_down_surge",
                "scope": "market",
                "severity": "high",
                "title": f"跌停家数快速增加 +{ld_diff} 家",
                "detail": f"当前跌停 {limit_down} 家（上次巡检 {prev.get('limit_down')} 家），注意流动性风险扩散。",
                "metric": {"limit_down": limit_down, "diff": ld_diff},
            })

    # --- Alert Class 2: Yesterday High-Board (>=2B) Intraday Shock (suppressed if market snapshot is stale) ---
    cur_hb_statuses: dict[str, str] = {}
    prev_hb_statuses: dict[str, str] = (prev or {}).get("hb_statuses") or {}
    if live_map:
        for s in ladder_stocks:
            lt = int(s.get("limit_times") or 1)
            if lt < 2:
                continue
            code = norm_symbol(s.get("code", ""))
            lr = live_map.get(code)
            if not lr:
                continue
            tag_info = services._live_relay_tag(lt, lr)
            st = tag_info.get("live_status") or ("BIG_LOSS" if (tag_info.get("live_pct") is not None and tag_info["live_pct"] <= -5.0) else "OK")
            cur_hb_statuses[code] = st
            is_shock = st in ("D", "Z", "BIG_LOSS")
            if is_shock and prev_hb_statuses.get(code) != st:
                if not market_snap_fresh:
                    suppressed_stale_market_alerts += 1
                    continue
                alerts.append({
                    "type": "high_board_shock",
                    "scope": "market",
                    "severity": "high" if (lt >= 3 or st == "D") else "medium",
                    "symbol": code,
                    "name": s.get("name") or code,
                    "title": f"昨日{lt}板高标 {s.get('name')} 出现「{tag_info['live_tag']}」",
                    "detail": f"现价 {tag_info['live_price']}（{tag_info['live_pct']:+.2f}%），较上次状态变化：{prev_hb_statuses.get(code) or '首次检测'} → {st}。",
                    "metric": {"prev_boards": lt, "price": tag_info["live_price"], "pct_chg": tag_info["live_pct"], "status": st},
                })

    # --- Alert Class 3: Severe Abnormal Pin-Line Watch ---
    abn_mon = load_json("data/speculation/abnormal_monitor.json", {})
    abn_pin_map: dict[str, dict[str, Any]] = {}
    for item in (abn_mon.get("today_watch") or abn_mon.get("tomorrow_watch") or []):
        tc = str(item.get("ts_code") or "").upper()
        if tc:
            abn_pin_map[tc] = item
    for tc, item in abn_pin_map.items():
        trig_px = item.get("trigger_price")
        lr = live_map.get(tc) or live_batch.get(tc)
        cur_px = round_num((lr or {}).get("price"), 2)
        if trig_px and cur_px and cur_px > 0:
            room_pct = round_num((float(trig_px) / cur_px - 1.0) * 100.0, 2)
            if room_pct is not None and room_pct <= float(abnormal_room_pct):
                alerts.append({
                    "type": "abnormal_pin_line",
                    "severity": "high" if room_pct <= 0.5 else "medium",
                    "symbol": tc,
                    "name": item.get("name") or tc,
                    "title": f"{item.get('name') or tc} 逼近严重异动红线（余量 {room_pct:+.2f}%）",
                    "detail": f"现价 {cur_px} vs 异动触发价 {trig_px}（{item.get('rule') or '严重异动'}），需核对监管异动与承接。",
                    "metric": {"price": cur_px, "trigger_price": trig_px, "room_pct": room_pct},
                })

    # --- Alert Class 4: User Watchlist & Trigger / Invalidation Rules ---
    stocks_idx, _ = store.get_indexes()
    local_idx = {s["code"]: s for s in stocks_idx}
    rule_by_code: dict[str, list[dict[str, Any]]] = {}
    for r in parsed_rules:
        rule_by_code.setdefault(r["symbol"], []).append(r)

    watchlist_board: list[dict[str, Any]] = []
    for code in watched_codes:
        lr = live_map.get(code)
        br = live_batch.get(code)
        loc = local_idx.get(code) or {}
        if br and br.get("price") is not None and (is_stale or not lr or lr.get("price") is None):
            px = round_num(br.get("price"), 2)
            pct = round_num(br.get("pct_chg"), 2)
            ls = ""
            q_src = "live_batch_30s"
        elif lr and lr.get("price") is not None:
            px = round_num(lr.get("price"), 2)
            pct = round_num(lr.get("pct_chg"), 2)
            ls = str(lr.get("limit_status") or "")
            q_src = "market_live_5m"
        else:
            px = round_num(loc.get("close"), 2)
            pct = round_num(loc.get("pct_chg"), 2)
            ls = ""
            q_src = "eod_archive"

        name = watched_names.get(code) or loc.get("name") or code
        abn_info = abn_pin_map.get(code)
        rule_status = "watching"
        for r in rule_by_code.get(code, []):
            if px is not None and r.get("invalidate_below") is not None and px <= float(r["invalidate_below"]):
                rule_status = "invalidated"
                alerts.append({
                    "type": "rule_invalidated",
                    "scope": "watchlist",
                    "severity": "high",
                    "symbol": code,
                    "name": name,
                    "title": f"【失效预警】{name} ({code}) 跌破预设失效位 {r['invalidate_below']}",
                    "detail": f"现价 {px}（{pct if pct is not None else '—'}%）已触及失效下限 {r['invalidate_below']}。{r.get('note') or ''}".strip(),
                    "metric": {"price": px, "pct_chg": pct, "invalidate_below": r["invalidate_below"]},
                })
            if px is not None and r.get("trigger_above") is not None and px >= float(r["trigger_above"]):
                if rule_status != "invalidated":
                    rule_status = "triggered"
                alerts.append({
                    "type": "rule_triggered",
                    "scope": "watchlist",
                    "severity": "high",
                    "symbol": code,
                    "name": name,
                    "title": f"【触发观察】{name} ({code}) 突破预设触发位 {r['trigger_above']}",
                    "detail": f"现价 {px}（{pct if pct is not None else '—'}%）已站上触发位 {r['trigger_above']}，请核对量能承接。{r.get('note') or ''}".strip(),
                    "metric": {"price": px, "pct_chg": pct, "trigger_above": r["trigger_above"]},
                })
            if pct is not None and r.get("pct_below") is not None and pct <= float(r["pct_below"]):
                rule_status = "invalidated"
                alerts.append({
                    "type": "rule_invalidated",
                    "scope": "watchlist",
                    "severity": "high",
                    "symbol": code,
                    "name": name,
                    "title": f"【跌幅警戒】{name} ({code}) 跌幅达 {pct:+.2f}%（≤ {r['pct_below']}%）",
                    "detail": f"现价 {px}，触及预设跌幅警戒线。{r.get('note') or ''}".strip(),
                    "metric": {"price": px, "pct_chg": pct, "pct_below": r["pct_below"]},
                })
            if pct is not None and r.get("pct_above") is not None and pct >= float(r["pct_above"]):
                if rule_status != "invalidated":
                    rule_status = "triggered"
                alerts.append({
                    "type": "rule_triggered",
                    "scope": "watchlist",
                    "severity": "medium",
                    "symbol": code,
                    "name": name,
                    "title": f"【涨幅触发】{name} ({code}) 涨幅达 {pct:+.2f}%（≥ {r['pct_above']}%）",
                    "detail": f"现价 {px}，触及预设涨幅观察条件。{r.get('note') or ''}".strip(),
                    "metric": {"price": px, "pct_chg": pct, "pct_above": r["pct_above"]},
                })

        watchlist_board.append({
            "code": code,
            "name": name,
            "price": px,
            "pct_chg": pct,
            "open": round_num((lr or {}).get("open"), 2) if q_src == "market_live_5m" else None,
            "high": round_num((lr or {}).get("high"), 2) if q_src == "market_live_5m" else None,
            "low": round_num((lr or {}).get("low"), 2) if q_src == "market_live_5m" else None,
            "up_limit": round_num((lr or {}).get("up_limit"), 2) if q_src == "market_live_5m" else None,
            "down_limit": round_num((lr or {}).get("down_limit"), 2) if q_src == "market_live_5m" else None,
            "turnover_rate": round_num((lr or {}).get("turnover_rate"), 2) if q_src == "market_live_5m" else None,
            "limit_status": ls,
            "quote_source": q_src,
            "quote_time": (batch_quote_time if q_src == "live_batch_30s" else (quote_time if q_src == "market_live_5m" else _fmt_date(ladder_date))),
            "rule_status": rule_status,
            "abnormal_trigger_price": (abn_info or {}).get("trigger_price"),
        })

    # Persist current check baseline for next delta poll
    with _WATCH_LOCK:
        if len(_WATCH_SESSIONS) >= 128 and sid not in _WATCH_SESSIONS:
            oldest_key = min(_WATCH_SESSIONS, key=lambda k: _WATCH_SESSIONS[k]["ts"])
            _WATCH_SESSIONS.pop(oldest_key, None)
        _WATCH_SESSIONS[sid] = {
            "ts": now_mono,
            "rt_score": rt_score,
            "up_ratio": up_ratio,
            "limit_up": limit_up,
            "limit_down": limit_down,
            "broken_cnt": broken_cnt,
            "broken_rate": broken_rate,
            "hb_statuses": cur_hb_statuses,
        }

    sev_rank = {"high": 0, "medium": 1, "info": 2}
    alerts.sort(key=lambda a: sev_rank.get(a.get("severity", "info"), 2))
    should_wake = len(alerts) > 0

    status_block = {
        "session_id": sid,
        "beijing_time": now_bj.strftime("%Y-%m-%d %H:%M:%S"),
        "phase": phase_name,
        "is_trading_session": is_trading,
        "recommended_anchor": _recommended_anchor(now_hm, phase_name),
        "snapshot_source": snapshot_source,
        "snapshot_time": quote_time or None,
        "snapshot_age_min": age_min,
        "is_stale": is_stale,
        "suppressed_stale_market_alerts": suppressed_stale_market_alerts,
    }

    caveats = [
        "看盘哨兵仅做客观盘面异动提醒与个人预设条件核验，不构成自动交易指令或买卖建议。",
        "全市场截面为 5 分钟级半实时快照，适合情绪拐点、炸板潮、异动贴线与尾盘确认，不适用于毫秒级打板排单。",
    ]
    if is_stale:
        caveats.append("当前交易时段内全市场快照存在延迟或未就绪，请结合盘口实价核对。")

    has_fresh_watchlist = bool(live_batch)
    eff_trade_date = (exp_live if (market_snap_fresh or has_fresh_watchlist) else (live_td or ladder_date))
    eff_asof = (quote_time if market_snap_fresh else (batch_quote_time or quote_time or _fmt_date(ladder_date)))
    watch_warn = None
    if not market_snap_fresh:
        if has_fresh_watchlist:
            watch_warn = (
                f"⚠️ 全市场 5 分钟快照已过期（本地快照停留在 {quote_time or '无'}，已隔离不计入今日盘面脉冲），"
                f"但自选股报价已通过 30 秒实时通道刷新至 {batch_quote_time}。"
            )
        else:
            watch_warn = (
                f"⚠️ 全市场 5 分钟快照已过期（本地快照停留在 {quote_time or '无'}），当前无今日实时盘面数据。"
            )

    if only_if_alert and not should_wake:
        return _envelope(
            {
                "should_wake_agent": False,
                "alert_count": 0,
                "alerts": [],
                "status": status_block,
                "heartbeat": f"静默正常 | {phase_name} | 接力温度 {rt_score if rt_score is not None else '—'}℃ | 自选 {len(watchlist_board)} 只无触发",
            },
            asof=eff_asof,
            trade_date=eff_trade_date,
            provenance="intraday_watch_heartbeat",
            data_quality="partial" if (not market_snap_fresh and has_fresh_watchlist) else ("stale" if is_stale else "complete"),
            caveats=caveats,
            is_live_data=market_snap_fresh or has_fresh_watchlist,
            agent_warning=watch_warn,
        )

    payload = {
        "should_wake_agent": should_wake,
        "alert_count": len(alerts),
        "alerts": alerts,
        "status": status_block,
        "pulse": {
            "market_snapshot_valid": market_snap_fresh,
            "stale_snapshot_time": (quote_time if (live_map and not market_snap_fresh) else None),
            "up": up_cnt,
            "down": down_cnt,
            "up_ratio_pct": up_ratio,
            "limit_up": limit_up,
            "limit_down": limit_down,
            "broken_count": broken_cnt,
            "broken_rate_pct": broken_rate,
            "amount_yi": amount_yi,
            "relay_temperature": {"score": rt_score, "label": rt_label} if rt_score is not None else None,
            "live_relay_summary": live_relay_summary,
            "intraday_hot_themes": _extract_intraday_hot_themes(live_snap, is_valid_live=market_snap_fresh, limit=8),
            "delta_vs_prev": delta_vs_prev,
        },
        "watchlist_board": watchlist_board,
    }
    return _envelope(
        payload,
        asof=eff_asof,
        trade_date=eff_trade_date,
        provenance=f"intraday_watch:{snapshot_source}",
        data_quality="partial" if (not market_snap_fresh and has_fresh_watchlist) else ("stale" if is_stale else "complete"),
        caveats=caveats,
        is_live_data=market_snap_fresh or has_fresh_watchlist,
        agent_warning=watch_warn,
    )


# ==================== Tool Registry (Shared by MCP + REST + OpenAI/DeepSeek Schema) ====================

TOOL_SPECS: list[dict[str, Any]] = [
    {
        "name": "get_market_regime",
        "description": (
            "获取 A 股市场体制与情绪天气指纹（四维接力温度、涨跌广度、20日量比、晋级率、主线延续重合度、宽基ETF申赎与融资资金）。"
            "支持传入历史 trade_date 做严格防未来函数（Point-in-Time）查询。任何复盘、个股研判或策略验证前应先调用本工具。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "trade_date": {"type": "string", "description": "可选，YYYYMMDD 或 YYYY-MM-DD；留空取最新盘中/盘后快照，传入历史日期则严格按当日冻结归档返回。"},
                "include_capital": {"type": "boolean", "description": "是否附带融资余额、宽基ETF申赎与期货/CTA资金摘要，默认 true。", "default": True},
            },
        },
        "handler": lambda args: get_market_regime(
            trade_date=args.get("trade_date"),
            include_capital=bool(args.get("include_capital", True)),
        ),
    },
    {
        "name": "get_theme_and_pools",
        "description": (
            "获取当日或指定历史日期的同花顺涨停题材归因、连板天梯身位分布，以及站内冻结的 6 大晚间战法池"
            "（pool_10am_first/pool_2b_pk/pool_ice_rebound/pool_ma6_pullback/pool_rubbing_breakout/pool_trend_catchup）与 RPS/突破/ETF 池。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "trade_date": {"type": "string", "description": "可选，YYYYMMDD 或 YYYY-MM-DD；留空取最新，历史日期严格防未来函数。"},
                "pool": {"type": "string", "description": "可选，筛选单个池名（如 pool_10am_first, pool_2b_pk, rps, breakout, etf），留空返回全部池。"},
                "theme": {"type": "string", "description": "可选，按题材/行业/股名关键词过滤。"},
                "limit": {"type": "integer", "description": "每组最多返回条数（1-60，默认 20，控制 Token 消耗）。", "default": 20},
            },
        },
        "handler": lambda args: get_theme_and_pools(
            trade_date=args.get("trade_date"),
            pool=args.get("pool"),
            theme=args.get("theme"),
            limit=int(args.get("limit", 20) or 20),
        ),
    },
    {
        "name": "calc_abnormal_boundary",
        "description": (
            "A 股交易所普通/严重异动红线精确计算器（10日100%、30日200%、3日20%/30%与10日同向次数）。"
            "传入 symbol 时精确推演明后日触发价位、5日窗口滚动到期日、可选涨跌幅假设路径及同题材扩散候选；留空返回全市场异动预警列表。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "symbol": {"type": "string", "description": "可选，股票代码（如 300703、002242.SZ、sz300703）或名称（如 创源股份）；留空返回市场预警列表。"},
                "asof": {"type": "string", "description": "可选，截止日期 YYYY-MM-DD，用于历史时点推演。"},
                "assume_index_chg": {"type": "number", "description": "假设次日对应基准指数涨跌幅（%），默认 0.0。", "default": 0.0},
                "assume_daily_chg": {"type": "number", "description": "可选，假设未来连续 1-3 日个股日涨跌幅（%），推演路径直至触及严重异动。"},
                "include_candidates": {"type": "boolean", "description": "是否附带同题材涨停同伴及研究假设关联，默认 true。", "default": True},
            },
        },
        "handler": lambda args: calc_abnormal_boundary(
            symbol=args.get("symbol"),
            asof=args.get("asof"),
            assume_index_chg=float(args.get("assume_index_chg", 0.0) or 0.0),
            assume_daily_chg=float(args["assume_daily_chg"]) if args.get("assume_daily_chg") is not None else None,
            include_candidates=bool(args.get("include_candidates", True)),
        ),
    },
    {
        "name": "get_stock_dossier",
        "description": (
            "获取单只 A 股的精简全息研报包：行情快照、站内命中标签与晚间池归属、历史入池与涨停连板轨迹、"
            "所属申万二级行业信号位置、异动红线摘要、关联可转债，以及可选的 7 日新闻和龙虎榜席位。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "symbol": {"type": "string", "description": "股票代码（如 002242.SZ / 300703）或中文名称。"},
                "include_live": {"type": "boolean", "description": "是否实时抓取最新盘口报价，默认 false（优先读本地快照更快更稳）。", "default": False},
                "include_news": {"type": "boolean", "description": "是否抓取近 7 日新闻与公告摘要，默认 false。", "default": False},
                "include_lhb": {"type": "boolean", "description": "是否查询龙虎榜历史席位，默认 false。", "default": False},
            },
            "required": ["symbol"],
        },
        "handler": lambda args: get_stock_dossier(
            symbol=str(args.get("symbol") or ""),
            include_live=bool(args.get("include_live", False)),
            include_news=bool(args.get("include_news", False)),
            include_lhb=bool(args.get("include_lhb", False)),
        ),
    },
    {
        "name": "run_pool_event_study",
        "description": (
            "基于站内防未来函数归档数据，对指定战法池（rps/breakout/etf 或 6 大晚间池）运行带市场体制过滤的事件研究回测。"
            "自动计算 T+1/T+3/T+5 扣费后收益、胜率、盈亏比、分市场情绪档位拆解，并强制输出缺失样本率与最差 5 笔亏损案例（反幸存者偏差体检）。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "pool": {"type": "string", "description": "策略池名称：rps, breakout, etf, pool_10am_first, pool_2b_pk, pool_ice_rebound, pool_ma6_pullback, pool_rubbing_breakout, pool_trend_catchup。", "default": "rps"},
                "horizon_days": {"type": "array", "items": {"type": "integer"}, "description": "持有交易日数列表，如 [1, 3, 5]。"},
                "start_date": {"type": "string", "description": "可选，信号起始日期 YYYYMMDD 或 YYYY-MM-DD。"},
                "end_date": {"type": "string", "description": "可选，信号截止日期 YYYYMMDD 或 YYYY-MM-DD。"},
                "up_ratio_min": {"type": "number", "description": "可选，T 日全市场上涨家数占比下限（%），如 45。"},
                "up_ratio_max": {"type": "number", "description": "可选，T 日全市场上涨家数占比上限（%），如 30 用于测试冰点环境。"},
                "limit_up_min": {"type": "integer", "description": "可选，T 日全市场涨停家数下限。"},
                "limit_up_max": {"type": "integer", "description": "可选，T 日全市场涨停家数上限。"},
                "max_rank": {"type": "integer", "description": "可选，仅取池内前 N 名样本。"},
                "cost_bps": {"type": "number", "description": "双边交易成本与滑点估算（基点 bps，默认 25 即 0.25%）。", "default": 25.0},
            },
        },
        "handler": lambda args: run_pool_event_study(
            pool=str(args.get("pool") or "rps"),
            horizon_days=args.get("horizon_days"),
            start_date=args.get("start_date"),
            end_date=args.get("end_date"),
            up_ratio_min=float(args["up_ratio_min"]) if args.get("up_ratio_min") is not None else None,
            up_ratio_max=float(args["up_ratio_max"]) if args.get("up_ratio_max") is not None else None,
            limit_up_min=int(args["limit_up_min"]) if args.get("limit_up_min") is not None else None,
            limit_up_max=int(args["limit_up_max"]) if args.get("limit_up_max") is not None else None,
            max_rank=int(args["max_rank"]) if args.get("max_rank") is not None else None,
            cost_bps=float(args.get("cost_bps", 25.0) or 25.0),
        ),
    },
    {
        "name": "get_methodology_and_lint",
        "description": (
            "双功能纪律工具：(1) action='search' 检索站内 181 篇实战复盘方法论与 5 大交易风格 Playbook 模板；"
            "(2) action='lint' 对 Agent 撰写的个股研报或策略草稿做反幻觉与纪律质检，拦截主观黑话并检查是否写明触发条件、失效条件与风险边界。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {"type": "string", "enum": ["search", "lint"], "description": "'search' 查方法论/模板，'lint' 质检研报草稿。", "default": "search"},
                "query": {"type": "string", "description": "search 模式关键词或篇号（如 '#128'、'二板'、'MA6'）。"},
                "style": {"type": "string", "description": "search 模式按交易风格过滤（trend/reversal/relay/fundamental/etf）。"},
                "draft_text": {"type": "string", "description": "lint 模式待检研报或复盘文本。"},
                "limit": {"type": "integer", "description": "search 模式最多返回方法论条数（1-15，默认 5）。", "default": 5},
            },
        },
        "handler": lambda args: get_methodology_and_lint(
            action=str(args.get("action") or "search"),
            query=args.get("query"),
            style=args.get("style"),
            draft_text=args.get("draft_text"),
            limit=int(args.get("limit", 5) or 5),
            _caller_tier=str(args.get("_caller_tier") or "admin"),
        ),
    },
    {
        "name": "get_intraday_watch",
        "description": (
            "半实时盘中看盘哨兵（零 Token 服务端差分过滤）：基于 5 分钟全市场共享快照与 30 秒级自选行情，"
            "检测四维接力温度突变、炸板率跃升、昨日连板高标炸板/核按钮、严重异动贴线，以及用户自选股触发/失效价位。"
            "仅当 should_wake_agent=true 时才需唤醒大模型向用户汇报，大幅节省 Token。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "watchlist": {"type": "array", "items": {"type": "string"}, "description": "可选，自选股票代码或名称列表，如 ['300703', '002242']。"},
                "rules": {
                    "type": "array",
                    "description": "可选，价格/涨跌幅触发与失效规则列表，支持对象 {symbol, trigger_above, invalidate_below, pct_above, pct_below, note} 或简写字符串 '300703:above=19.5,below=17.2'。",
                },
                "session_id": {"type": "string", "description": "巡检会话标识（用于与上次巡检做增量对比），默认 'default'。", "default": "default"},
                "temp_delta_threshold": {"type": "number", "description": "接力温度突变告警阈值（℃），默认 10。", "default": 10.0},
                "broken_rate_threshold": {"type": "number", "description": "炸板率偏高告警阈值（%），默认 30。", "default": 30.0},
                "abnormal_room_pct": {"type": "number", "description": "距离严重异动红线的贴线预警余量（%），默认 2.0。", "default": 2.0},
                "fetch_live_watchlist": {"type": "boolean", "description": "本地无全市场快照时是否自动抓取 30 秒缓存自选实时价，默认 true。", "default": True},
                "only_if_alert": {"type": "boolean", "description": "为 true 且无告警时返回极简心跳以节省上下文 Token。", "default": False},
            },
        },
        "handler": lambda args: get_intraday_watch(
            watchlist=args.get("watchlist"),
            rules=args.get("rules"),
            session_id=str(args.get("session_id") or "default"),
            temp_delta_threshold=float(args.get("temp_delta_threshold", 10.0) or 10.0),
            broken_rate_threshold=float(args.get("broken_rate_threshold", 30.0) or 30.0),
            abnormal_room_pct=float(args.get("abnormal_room_pct", 2.0) or 2.0),
            fetch_live_watchlist=bool(args.get("fetch_live_watchlist", True)),
            only_if_alert=bool(args.get("only_if_alert", False)),
            reset_session=bool(args.get("reset_session", False)),
        ),
    },
    {
        "name": "get_news_and_catalysts",
        "description": (
            "实时快讯、7日滚动新闻检索、交易所官方个股公告与零幻觉「快讯→盘面行情」催化剂联动工具。"
            "支持拉取最新快讯流、按关键词查近7日新闻脉络、查单股官方公告（业绩/合同/增减持/问询函），"
            "并自动把行业/概念/关键词零幻觉映射到站内申万二级行业、概念轮动、涨停梯队、RPS、突破池和ETF，用于验证消息面是否得到盘面资金认可。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "可选，搜索关键词或催化主题（如 '半导体'、'机器人'、'回购'），留空返回最新实时快讯。"},
                "keywords": {"type": "array", "items": {"type": "string"}, "description": "可选，多关键词列表，用于检索7日滚动快讯并做行情接地。"},
                "symbol": {"type": "string", "description": "可选，股票代码或名称；传入时同步抓取该股近7日新闻与交易所官方公告。"},
                "ground_industries": {"type": "array", "items": {"type": "string"}, "description": "可选，Agent 从快讯提炼出的申万行业名列表，用于精确联动盘面。"},
                "ground_concepts": {"type": "array", "items": {"type": "string"}, "description": "可选，Agent 从快讯提炼出的概念主题列表，用于精确联动盘面。"},
                "mode": {"type": "string", "enum": ["auto", "digest"], "description": "可选，'digest' 强制返回过去 hours 小时去重后的高影响宏观/政策/盘后催化摘要；无 query/symbol 时默认同时附带 digest_24h。", "default": "auto"},
                "hours": {"type": "integer", "description": "digest 模式回看小时数（1-168，默认 24，适合回答'昨天盘后到今天有什么大事'）。", "default": 24},
                "auto_ground": {"type": "boolean", "description": "有关键词时是否自动做零幻觉盘面行情接地，默认 true。", "default": True},
                "limit": {"type": "integer", "description": "最多返回条数（1-40，默认 15）。", "default": 15},
            },
        },
        "handler": lambda args: _call_research(
            "get_news_and_catalysts",
            query=args.get("query"),
            keywords=args.get("keywords"),
            symbol=args.get("symbol"),
            ground_industries=args.get("ground_industries"),
            ground_concepts=args.get("ground_concepts"),
            auto_ground=bool(args.get("auto_ground", True)),
            limit=int(args.get("limit", 15) or 15),
            mode=str(args.get("mode") or "auto"),
            hours=int(args.get("hours", 24) or 24),
        ),
    },
    {
        "name": "get_fundamental_valuation",
        "description": (
            "基本面与估值研究工具：整合个股近8季核心财报三表指标（营收/归母/扣非同比、ROE、毛利率、资产负债率、经营现金流、自由现金流估算、净现比与自动红旗体检）、"
            "业绩预告、实时PE/PB/PS/股息率、近3-5年历史PE(TTM)估值带与分位、交易所官方公告，以及沪深300股债性价比ERP、全球资产、申万行业拥挤度与大师13F持仓。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "symbol": {"type": "string", "description": "可选，股票代码或中文名称；留空时返回宏观股债性价比ERP、全球资产与低拥挤行业信号。"},
                "pe_years": {"type": "integer", "description": "历史 PE(TTM) 估值带回看年数（1-10，默认 3）。", "default": 3},
                "include_macro": {"type": "boolean", "description": "是否同时返回宏观ERP与全球资产坐标，默认 true。", "default": True},
                "include_notices": {"type": "boolean", "description": "传入 symbol 时是否附带最新交易所官方公告，默认 true。", "default": True},
                "include_gurus": {"type": "boolean", "description": "是否附带顶级价值投资大师13F持仓摘要，默认 false。", "default": False},
            },
        },
        "handler": lambda args: _call_research(
            "get_fundamental_valuation",
            symbol=args.get("symbol"),
            pe_years=int(args.get("pe_years", 3) or 3),
            include_macro=bool(args.get("include_macro", True)),
            include_notices=bool(args.get("include_notices", True)),
            include_gurus=bool(args.get("include_gurus", False)),
        ),
    },
    {
        "name": "run_research_workflow",
        "description": (
            "一键编排多步结构化研究工作流（Tool #10）：支持三条标准研究流——"
            "1) daily_review（大盘体制 + 主线/战法池 + 盘中/自选哨兵）；"
            "2) stock_deep_dive（个股档案 + 严重异动红线 + 近7日新闻催化 + 基本面估值，需传 symbol）；"
            "3) pool_audit（策略池事件研究反幸存者偏差审计 + 当前体制匹配，默认 pool='rps'）。"
            "一次调用返回多维事实、统一日期与网页回链，减少多轮工具往返。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "workflow": {
                    "type": "string",
                    "enum": ["daily_review", "stock_deep_dive", "pool_audit"],
                    "description": "工作流类型：daily_review | stock_deep_dive | pool_audit。",
                    "default": "daily_review",
                },
                "symbol": {"type": "string", "description": "stock_deep_dive 必填：股票代码或名称（如 600519 或 贵州茅台）。"},
                "pool": {"type": "string", "description": "pool_audit 可选：策略池 key（如 rps / breakout / pool_10am_first），默认 rps。", "default": "rps"},
                "watchlist": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "daily_review 可选：自选股代码列表。",
                },
            },
            "required": ["workflow"],
        },
        "handler": lambda args: run_research_workflow(
            workflow=str(args.get("workflow") or "daily_review"),
            symbol=args.get("symbol"),
            pool=str(args.get("pool") or "rps"),
            watchlist=args.get("watchlist"),
        ),
    },
    {
        "name": "get_institution_radar",
        "description": (
            "获取 A 股半实时机构机械行为与 0-100 流动性压力指数（LSI）："
            "1) 核心宽基 ETF（沪深300/上证50/中证500/中证1000/创业板/科创50）盘中实时成交额、按日内成交进度折算的预计全天20日量比，以及 T-1 交易所份额净申购；"
            "2) 四维正交 LSI（0-100 流动性压力指数）：IM 实时年化贴水率与近60日历史分位、全市场实时下跌占比、尾端重挫(≤-5%)/跌停密度、小微盘(≤50亿)相对沪深300剪刀差，附破净高股息小盘初筛样本；"
            "3) 年度指数机械调仓窗口日历与可选调仓冲击天数测算。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "include_rebalance": {
                    "type": "boolean",
                    "description": "是否同时返回指数调仓冲击测算表，默认 false。",
                    "default": False,
                },
                "rebalance_index": {
                    "type": "string",
                    "description": "当 include_rebalance=true 且未传自定义名单时，预览该指数最小市值尾部边缘股（如 000300.SH / 000905.SH / 000852.SH）。",
                    "default": "000300.SH",
                },
                "rebalance_items": {
                    "type": "array",
                    "description": "可选：自定义官方剔除/纳入名单，每项为 {code, passive_yi, direction('out'|'in')}。",
                    "items": {
                        "type": "object",
                        "properties": {
                            "code": {"type": "string"},
                            "passive_yi": {"type": "number"},
                            "direction": {"type": "string", "enum": ["out", "in"]},
                        },
                    },
                },
            },
        },
        "handler": lambda args: get_institution_radar_tool(
            include_rebalance=bool(args.get("include_rebalance", False)),
            rebalance_index=str(args.get("rebalance_index") or "000300.SH"),
            rebalance_items=args.get("rebalance_items") if isinstance(args.get("rebalance_items"), list) else None,
        ),
    },
    {
        "name": "get_convertible_bonds",
        "description": (
            "获取 A 股可转债投机台与活跃榜结构化数据（覆盖全市场转债 A/B/C/N 四类分类、成交额/涨幅/双低/量比/深水跌幅排序、"
            "ST正股风险标记与剩余规模），以及近 10 个交易日涨幅榜前两名次日隔夜/日内/开盘下3%触价统计与阶段分布。"
            "所有转债均实行 T+0 与 ±20% 涨跌幅（不区分正股板块）。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "sort_by": {
                    "type": "string",
                    "enum": ["amount", "pct_chg", "double_low", "amount_ratio", "dip"],
                    "description": "排序维度：amount(成交额降序，默认) / pct_chg(涨幅降序) / double_low(双低升序) / amount_ratio(量比降序) / dip(跌幅最深升序)。",
                    "default": "amount",
                },
                "bond_class": {
                    "type": "string",
                    "enum": ["A", "B", "C", "N"],
                    "description": "可选，仅筛选指定风险/弹性分类（A/B/C/N），留空返回全市场合并筛选。",
                },
                "min_amount_yi": {
                    "type": "number",
                    "description": "最小日成交额过滤（亿元），例如 0.3 或 1.0，默认 0。",
                    "default": 0.0,
                },
                "max_double_low": {
                    "type": "number",
                    "description": "可选，最大双低值过滤（价格+溢价率*100），如 150。",
                },
                "symbol": {
                    "type": "string",
                    "description": "可选，按转债代码/名称或正股代码/名称精准筛选（如 '113712' 或 '圣晖转债'）。",
                },
                "include_patterns": {
                    "type": "boolean",
                    "description": "是否返回近 10 日涨幅榜前二隔夜/日内/触价统计、互换率与高频活跃榜，默认 true。",
                    "default": True,
                },
                "limit": {
                    "type": "integer",
                    "description": "返回转债条数上限，默认 15，最大 50。",
                    "default": 15,
                },
            },
        },
        "handler": lambda args: get_convertible_bonds(
            sort_by=str(args.get("sort_by") or "amount"),
            bond_class=args.get("bond_class"),
            min_amount_yi=float(args.get("min_amount_yi") or 0.0),
            max_double_low=float(args["max_double_low"]) if args.get("max_double_low") not in (None, "") else None,
            symbol=args.get("symbol"),
            include_patterns=bool(args.get("include_patterns", True)),
            limit=int(args.get("limit") or 15),
        ),
    },
    {
        "name": "get_index_options",
        "description": (
            "获取 A 股指数与 ETF 期权链（中金所 CFFEX 沪深300/上证50/中证1000 盘中实时现价/成交持仓/IV/Delta/标的现价；"
            "上交所 SSE 50/300/500/科创50ETF 官方实时期权；深交所 SZSE 兜底日线），自动计算成交/持仓 PCR、机构筹码箱体（认沽最大持仓强支撑~认购最大持仓强压制）、"
            "多空主战场行权价，并可按指定或盘面推荐的市场观点自动匹配真实合约腿与理论到期损益规划单（4类垂直价差/铁鹰/买跨式/备兑/领口）。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "exchange": {
                    "type": "string",
                    "enum": ["CFFEX", "SSE", "SZSE"],
                    "description": "交易所：CFFEX（中金所股指期权，默认，盘中实时含IV/Delta）/ SSE（上交所ETF期权，盘中实时）/ SZSE（深交所ETF期权）。",
                    "default": "CFFEX",
                },
                "product": {
                    "type": "string",
                    "description": "可选品种代码，如 MO(中证1000)、IO(沪深300)、HO(上证50)、OP510050.SH、OP510300.SH；留空默认选持仓最大的主力品种。",
                },
                "expiry": {
                    "type": "string",
                    "description": "可选到期日（如 '20270115'），留空默认选总持仓最大的主力到期日。",
                },
                "view": {
                    "type": "string",
                    "enum": ["bull_call", "bull_put", "bear_put", "bear_call", "iron_condor", "long_straddle", "covered_call", "collar"],
                    "description": "可选市场观点，用于自动生成具体期权策略配腿与盈亏测算；留空则按当前盘面 PCR 与箱体自动推荐。",
                },
                "lots": {
                    "type": "integer",
                    "description": "策略规划组数，默认 1。",
                    "default": 1,
                },
                "limit": {
                    "type": "integer",
                    "description": "返回的活跃合约数量上限（默认 15，最大 40）。",
                    "default": 15,
                },
            },
        },
        "handler": lambda args: get_index_options_tool(
            exchange=str(args.get("exchange") or "CFFEX"),
            product=args.get("product"),
            expiry=args.get("expiry"),
            view=args.get("view"),
            lots=int(args.get("lots") or 1),
            limit=int(args.get("limit") or 15),
        ),
    },
    {
        "name": "get_intraday_chart",
        "description": (
            "获取 A 股宽基指数（默认深证成指 399001.SZ，支持上证指数 000001.SH / 上证50 / 沪深300 / 中证500 / 中证1000 / 创业板指 / 科创50）"
            "或任意 A 股个股的盘中实时 1 分钟分时（含个股均价 VWAP 与分钟量额）及 5分K / 15分K 小级别走势，"
            "并自动附带当日宽基指数放量共振脉冲波段标注（若有触发）。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "symbol": {
                    "type": "string",
                    "description": "标的代码，如 '399001.SZ'(深证成指，默认)、'000001.SH'(上证指数)、'000852.SH'(中证1000)、'600519.SH'。",
                    "default": "399001.SZ",
                },
                "period": {
                    "type": "string",
                    "enum": ["min", "m5", "m15"],
                    "description": "周期：min（1分钟分时，默认）/ m5（5分钟K线）/ m15（15分钟K线）。",
                    "default": "min",
                },
                "tail": {
                    "type": "integer",
                    "description": "返回最近 N 个分时点或 K 线根数（默认 30，最大 120）。",
                    "default": 30,
                },
            },
        },
        "handler": lambda args: get_intraday_chart_tool(
            symbol=str(args.get("symbol") or "399001.SZ"),
            period=str(args.get("period") or "min"),
            tail=int(args.get("tail") or 30),
        ),
    },
    {
        "name": "get_market_portrait",
        "description": (
            "获取 A 股「市场形象与共识推演」全景数据包（18:37 收盘全量日更）："
            "包含四档市场形象定性与观察边界核对清单、6 轴市场风格基因（大盘/小微盘、成长/价值、红利/进攻、动量/反转超跌、抱团/扩散、绩优/投机）"
            "与国证六宫格、6 大零前视偏差多空量化因子、7 大赚钱范式衰减斜率、124 申万二级行业 CR5/CR10 拥挤度与盲区异动、"
            "20 只行业 ETF 5日申赎与行业融资变动、龙虎榜公开席位推手（机构/沪深股通/营业部）、语境化松动/破冰锚定标的，"
            "以及可选的用户自选池反身性拥挤暴露体检。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "watchlist": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "可选，用户自选股/持仓代码列表（如 ['600519.SH', '300750.SZ']），用于实时计算自选池在高拥挤行业/盲区/高位区的反身性暴露比例。",
                },
                "include_series": {
                    "type": "boolean",
                    "description": "是否附带 60 日风格走势序列与 25 日龙虎榜序列（默认 false，精简 Token）。",
                    "default": False,
                },
            },
        },
        "handler": lambda args: get_market_portrait_tool(
            watchlist=args.get("watchlist") if isinstance(args.get("watchlist"), list) else None,
            include_series=bool(args.get("include_series", False)),
        ),
    },
]


def run_research_workflow(
    workflow: str = "daily_review",
    symbol: str | None = None,
    pool: str = "rps",
    watchlist: list[str] | None = None,
) -> dict[str, Any]:
    """Orchestrate multi-tool structured research workflows with parallel execution."""
    from concurrent.futures import ThreadPoolExecutor

    wf = str(workflow or "daily_review").strip().lower()
    if wf not in ("daily_review", "stock_deep_dive", "pool_audit"):
        return _envelope(
            {"error": f"不支持的 workflow：{wf}，可选 daily_review / stock_deep_dive / pool_audit"},
            asof="",
            trade_date="",
            provenance="agent_core.run_research_workflow",
            caveats=[f"invalid_workflow:{wf}"],
            data_quality="partial",
        )

    if wf == "stock_deep_dive" and not str(symbol or "").strip():
        return _envelope(
            {"error": "stock_deep_dive 工作流必须提供 symbol 参数（如 '600519'）。"},
            asof="",
            trade_date="",
            provenance="agent_core.run_research_workflow",
            caveats=["missing_symbol"],
            data_quality="partial",
        )

    tasks: dict[str, Any] = {}
    if wf == "daily_review":
        wl = [str(c).strip() for c in (watchlist or []) if str(c).strip()][:20]
        tasks = {
            "market_portrait": lambda: dispatch_tool("get_market_portrait", {"watchlist": wl}),
            "market_regime": lambda: dispatch_tool("get_market_regime", {}),
            "themes_and_pools": lambda: dispatch_tool("get_theme_and_pools", {"limit": 10}),
            "abnormal_boundary": lambda: dispatch_tool("calc_abnormal_boundary", {}),
            "intraday_watch": lambda: dispatch_tool("get_intraday_watch", {"watchlist": wl}),
        }
        web_links = {
            "portrait": "https://chilam.club/",
            "review": "https://chilam.club/review",
            "themes": "https://chilam.club/market?tab=themes",
            "watchlist": "https://chilam.club/watchlist",
        }
    elif wf == "stock_deep_dive":
        sym = str(symbol).strip()
        tasks = {
            "dossier": lambda: dispatch_tool("get_stock_dossier", {"symbol": sym}),
            "abnormal_boundary": lambda: dispatch_tool("calc_abnormal_boundary", {"symbol": sym}),
            "news_catalysts": lambda: dispatch_tool("get_news_and_catalysts", {"symbol": sym, "limit": 8}),
            "fundamental_valuation": lambda: dispatch_tool("get_fundamental_valuation", {"symbol": sym, "pe_years": 3, "include_macro": False}),
        }
        web_links = {
            "stock_tech": f"https://chilam.club/stocks?tab=tech&symbol={sym}",
            "screener": "https://chilam.club/stocks?tab=screener",
        }
    else:
        pk = str(pool or "rps").strip() or "rps"
        tasks = {
            "event_study": lambda: dispatch_tool("run_pool_event_study", {"pool": pk}),
            "market_regime": lambda: dispatch_tool("get_market_regime", {}),
        }
        web_links = {
            "pools": "https://chilam.club/stocks?tab=pools",
            "review_scorecard": "https://chilam.club/review",
        }

    results: dict[str, Any] = {}
    warnings: list[str] = []
    dates: list[str] = []

    with ThreadPoolExecutor(max_workers=min(5, len(tasks))) as ex:
        futs = {k: ex.submit(fn) for k, fn in tasks.items()}
        for k, fut in futs.items():
            try:
                res = fut.result(timeout=18)
                results[k] = res.get("data") if isinstance(res, dict) and "data" in res else res
                meta = res.get("meta") if isinstance(res, dict) else {}
                if isinstance(meta, dict):
                    asof = str(meta.get("data_asof") or meta.get("trade_date") or "").strip()
                    if asof:
                        dates.append(asof)
                    for w in meta.get("warnings") or []:
                        warnings.append(f"{k}:{w}")
            except Exception as exc:  # noqa: BLE001
                results[k] = {"error": f"{type(exc).__name__}: {exc}"}
                warnings.append(f"{k}:failed:{type(exc).__name__}")

    data_asof = max(dates) if dates else ""
    payload = {
        "workflow": wf,
        "steps_executed": list(tasks.keys()),
        "trade_date": data_asof,
        "web_links": web_links,
        "sections": results,
        "discipline_reminder": "请区分事实、假设与待证伪失效条件，不构成投资建议。",
    }
    return _envelope(
        payload,
        asof=data_asof,
        trade_date=data_asof,
        provenance=f"agent_core.run_research_workflow({wf})",
        caveats=warnings or None,
        data_quality="complete" if not warnings else "partial",
    )


def get_institution_radar_tool(
    include_rebalance: bool = False,
    rebalance_index: str = "000300.SH",
    rebalance_items: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Agent-native wrapper for institution_radar (ETF guard, liquidity stress, rebalance impact)."""
    from api import institution_radar as ir

    radar = ir.get_institution_radar_payload()
    eg = radar.get("etf_guard") or {}
    ls = radar.get("liquidity_stress") or {}
    payload: dict[str, Any] = {
        "overall": radar.get("overall"),
        "etf_guard": {
            "trade_date": eg.get("trade_date"),
            "flow_date": eg.get("flow_date"),
            "is_live": eg.get("is_live"),
            "pace_pct": eg.get("pace_pct"),
            "live_asof": eg.get("live_asof"),
            "level": eg.get("level"),
            "label": eg.get("label"),
            "hint": eg.get("hint"),
            "summary": eg.get("summary"),
            "index_summary": eg.get("index_summary"),
            "top_etfs": (eg.get("etfs") or [])[:8],
        },
        "liquidity_stress": {
            "trade_date": ls.get("trade_date"),
            "futures_date": ls.get("futures_date"),
            "is_live": ls.get("is_live"),
            "breadth_is_live": ls.get("breadth_is_live"),
            "futures_is_live": ls.get("futures_is_live"),
            "live_asof": ls.get("live_asof"),
            "lsi_score": ls.get("lsi_score"),
            "level": ls.get("level"),
            "label": ls.get("label"),
            "hint": ls.get("hint"),
            "summary": ls.get("summary"),
            "checks": ls.get("checks"),
            "futures": ls.get("futures"),
            "cash_cow_samples": (ls.get("cash_cow_samples") or [])[:8],
        },
        "next_rebalance": radar.get("next_rebalance"),
        "web_link": "https://chilam.club/toolbox?tab=radar",
    }
    if include_rebalance or rebalance_items:
        reb = ir.compute_rebalance_impact(items=rebalance_items, index_code=rebalance_index)
        payload["rebalance_impact"] = {
            "mode": reb.get("mode"),
            "index_code": reb.get("index_code"),
            "rows": (reb.get("rows") or [])[:15],
        }
    td = str(radar.get("trade_date") or "")
    is_live_any = bool(eg.get("is_live") or ls.get("is_live"))
    return _envelope(
        payload,
        asof=str(ls.get("live_asof") or eg.get("live_asof") or radar.get("asof") or td),
        trade_date=td,
        provenance=(
            "institution_radar_live(tencent_etf+eastmoney_cffex_futures+market_live_30s+etf_flows)"
            if is_live_any
            else "institution_radar(etf.json+etf_flows.json+futures.json+screener)"
        ),
        data_quality="complete",
    )


def get_index_options_tool(
    exchange: str = "CFFEX",
    product: str | None = None,
    expiry: str | None = None,
    view: str | None = None,
    lots: int = 1,
    limit: int = 15,
) -> dict[str, Any]:
    """Agent-native real-time index/ETF option chain analytics & view-to-strategy blueprint."""
    from api import resilient_feeds

    ex = str(exchange or "CFFEX").strip().upper()
    if ex not in ("CFFEX", "SSE", "SZSE"):
        ex = "CFFEX"
    lim = min(max(int(limit or 15), 1), 40)
    lot_n = min(max(int(lots or 1), 1), 100)

    def _ts_fallback(ex_code: str):
        try:
            from quantplay.server import RealProvider, dispatch as qp_dispatch
            return (qp_dispatch(RealProvider(), {"id": "agent", "requests": [f"/api/index_option?exchange={ex_code}"]}).get("results") or [{}])[0]
        except Exception:
            return {}

    chain = resilient_feeds.fetch_live_option_chain(ex, force=False, tushare_fallback_fn=_ts_fallback)
    contracts = list(chain.get("options") or [])
    if not contracts:
        return _envelope(
            {"error": f"{ex} 期权链数据暂不可用", "exchange": ex},
            asof="",
            trade_date=str(chain.get("trade_date") or ""),
            provenance=str(chain.get("source") or "options_chain"),
            data_quality="missing",
        )

    def _prod_key(c: dict[str, Any]) -> str:
        u = str(c.get("underlying") or "")
        if ex == "CFFEX":
            m = re.match(r"^([A-Z]+)", u)
            return m.group(1) if m else u
        return u

    # Group products by total OI + volume
    prod_agg: dict[str, dict[str, Any]] = {}
    for c in contracts:
        pk = _prod_key(c)
        rec = prod_agg.setdefault(pk, {"product": pk, "oi": 0.0, "volume": 0.0, "count": 0})
        rec["oi"] += float(c.get("oi") or 0.0)
        rec["volume"] += float(c.get("volume") or 0.0)
        rec["count"] += 1
    prod_list = sorted(prod_agg.values(), key=lambda x: (x["oi"], x["volume"]), reverse=True)

    sel_prod = str(product or "").strip().upper()
    if sel_prod and sel_prod in prod_agg:
        active_prod = sel_prod
    else:
        active_prod = prod_list[0]["product"]

    prod_rows = [c for c in contracts if _prod_key(c) == active_prod]
    exp_agg: dict[str, dict[str, Any]] = {}
    for c in prod_rows:
        e_str = str(c.get("expiry") or "")
        if not e_str:
            continue
        rec = exp_agg.setdefault(e_str, {"expiry": e_str, "oi": 0.0, "volume": 0.0, "count": 0})
        rec["oi"] += float(c.get("oi") or 0.0)
        rec["volume"] += float(c.get("volume") or 0.0)
        rec["count"] += 1
    exp_list = sorted(exp_agg.values(), key=lambda x: x["expiry"])
    sel_exp = str(expiry or "").strip().replace("-", "")
    if sel_exp and sel_exp in exp_agg:
        active_exp = sel_exp
    elif exp_list:
        active_exp = max(exp_list, key=lambda x: (x["oi"], x["volume"]))["expiry"]
    else:
        active_exp = ""

    scoped = [c for c in prod_rows if not active_exp or str(c.get("expiry") or "") == active_exp]

    call_vol = put_vol = call_oi = put_oi = total_amt = 0.0
    by_strike: dict[float, dict[str, Any]] = {}
    live_spot = None
    for c in scoped:
        v = float(c.get("volume") or 0.0)
        oi = float(c.get("oi") or 0.0)
        amt = float(c.get("amount_yi") or 0.0)
        total_amt += amt
        if live_spot is None and c.get("spot") and float(c["spot"]) > 0:
            live_spot = float(c["spot"])
        cp = str(c.get("call_put") or "")
        if cp == "C":
            call_vol += v
            call_oi += oi
        elif cp == "P":
            put_vol += v
            put_oi += oi
        st = c.get("strike")
        if st is not None:
            st_f = float(st)
            row = by_strike.setdefault(st_f, {"strike": st_f, "call": None, "put": None, "call_vol": 0.0, "put_vol": 0.0, "call_oi": 0.0, "put_oi": 0.0})
            if cp == "C":
                row["call"] = c
                row["call_vol"] += v
                row["call_oi"] += oi
            elif cp == "P":
                row["put"] = c
                row["put_vol"] += v
                row["put_oi"] += oi

    strike_rows = sorted(by_strike.values(), key=lambda r: r["strike"])
    max_call_oi = max(strike_rows, key=lambda r: r["call_oi"]) if strike_rows else None
    max_put_oi = max(strike_rows, key=lambda r: r["put_oi"]) if strike_rows else None
    max_vol_row = max(strike_rows, key=lambda r: r["call_vol"] + r["put_vol"]) if strike_rows else None
    vol_pcr = round(put_vol / call_vol, 2) if call_vol > 0 else None
    oi_pcr = round(put_oi / call_oi, 2) if call_oi > 0 else None

    est_spot = live_spot
    if est_spot is None and max_vol_row:
        est_spot = max_vol_row["strike"]
        cc, pp = max_vol_row.get("call"), max_vol_row.get("put")
        if cc and pp and cc.get("close") is not None and pp.get("close") is not None:
            cand = max_vol_row["strike"] + (float(cc["close"]) - float(pp["close"]))
            if cand > 0:
                est_spot = round(cand, 3)

    support = max_put_oi["strike"] if (max_put_oi and max_put_oi["put_oi"] > 0) else None
    resistance = max_call_oi["strike"] if (max_call_oi and max_call_oi["call_oi"] > 0) else None

    if vol_pcr is not None and vol_pcr < 0.82:
        mood_label = "短期情绪偏乐观（震荡偏多）"
        rec_view = "bull_call" if (resistance and est_spot and est_spot < resistance) else "bull_put"
    elif vol_pcr is not None and vol_pcr > 1.15:
        mood_label = "防御/偏空情绪升温"
        rec_view = "bear_put" if (support and est_spot and est_spot > support) else "bear_call"
    else:
        mood_label = "箱体震荡博弈"
        rec_view = "iron_condor"

    chosen_view = str(view or "").strip().lower()
    if chosen_view not in ("bull_call", "bull_put", "bear_put", "bear_call", "iron_condor", "long_straddle", "covered_call", "collar"):
        chosen_view = rec_view

    # Build concrete strategy legs from real chain
    multiplier = 100 if ex == "CFFEX" else 10000
    strategy_blueprint = None
    if strike_rows and est_spot:
        atm_i = min(range(len(strike_rows)), key=lambda i: abs(strike_rows[i]["strike"] - est_spot))
        sup_i = min(range(len(strike_rows)), key=lambda i: abs(strike_rows[i]["strike"] - (support or est_spot)))
        res_i = min(range(len(strike_rows)), key=lambda i: abs(strike_rows[i]["strike"] - (resistance or est_spot)))

        def _valid(idx: int, key: str, step: int) -> int:
            n = len(strike_rows)
            idx = max(0, min(n - 1, idx))
            for k in range(n):
                cand = max(0, min(n - 1, idx + k * step))
                c = strike_rows[cand].get(key)
                if c and c.get("close") is not None and float(c["close"]) > 0:
                    return cand
            return idx

        legs: list[dict[str, Any]] = []

        def _add(idx: int, side: str, key: str, role: str):
            r = strike_rows[idx]
            c = r.get(key)
            if not c or c.get("close") is None:
                return
            legs.append({
                "side": side,
                "type": "C" if key == "call" else "P",
                "ts_code": c.get("ts_code"),
                "name": c.get("name"),
                "strike": r["strike"],
                "price": float(c["close"]),
                "role": role,
            })

        if chosen_view == "bull_call":
            lo = _valid(atm_i, "call", -1)
            hi = _valid(max(lo + 1, min(len(strike_rows) - 1, max(res_i, lo + 2))), "call", 1)
            _add(lo, "buy", "call", "买平值/低行权价认购")
            if hi != lo:
                _add(hi, "sell", "call", "卖上方压制位认购降成本")
        elif chosen_view == "bull_put":
            hi = _valid(min(atm_i, max(1, sup_i)), "put", -1)
            lo = _valid(max(0, hi - 2), "put", -1)
            _add(hi, "sell", "put", "卖下方支撑位认沽收租")
            if lo != hi:
                _add(lo, "buy", "put", "买更低行权价认沽锁死风险")
        elif chosen_view == "bear_put":
            hi = _valid(atm_i, "put", 1)
            lo = _valid(min(hi - 1, max(0, min(sup_i, hi - 2))), "put", -1)
            _add(hi, "buy", "put", "买平值/高行权价认沽")
            if lo != hi:
                _add(lo, "sell", "put", "卖下方支撑位认沽降成本")
        elif chosen_view == "bear_call":
            lo = _valid(max(atm_i, min(len(strike_rows) - 2, res_i)), "call", 1)
            hi = _valid(min(len(strike_rows) - 1, lo + 2), "call", 1)
            _add(lo, "sell", "call", "卖上方压制位认购收租")
            if hi != lo:
                _add(hi, "buy", "call", "买更高行权价认购锁死风险")
        elif chosen_view == "iron_condor":
            sp = _valid(min(atm_i - 1, max(1, sup_i)), "put", -1)
            bp = _valid(max(0, sp - 2), "put", -1)
            sc = _valid(max(atm_i + 1, min(len(strike_rows) - 2, res_i)), "call", 1)
            bc = _valid(min(len(strike_rows) - 1, sc + 2), "call", 1)
            _add(sp, "sell", "put", "卖下沿支撑认沽")
            if bp != sp:
                _add(bp, "buy", "put", "买下沿保护认沽")
            _add(sc, "sell", "call", "卖上沿压制认购")
            if bc != sc:
                _add(bc, "buy", "call", "买上沿保护认购")
        elif chosen_view == "long_straddle":
            _add(_valid(atm_i, "call", 1), "buy", "call", "买平值认购博弈向上突破")
            _add(_valid(atm_i, "put", -1), "buy", "put", "买平值认沽博弈向下突破")
        elif chosen_view == "covered_call":
            legs.append({"side": "buy", "type": "SPOT", "ts_code": active_prod, "name": "标的现货/ETF底仓", "strike": round(est_spot, 3), "price": round(est_spot, 3), "role": "持有现货底仓"})
            _add(_valid(max(atm_i + 1, min(len(strike_rows) - 1, res_i)), "call", 1), "sell", "call", "卖上方虚值认购收租增厚")
        elif chosen_view == "collar":
            legs.append({"side": "buy", "type": "SPOT", "ts_code": active_prod, "name": "标的现货/ETF底仓", "strike": round(est_spot, 3), "price": round(est_spot, 3), "role": "持有现货底仓"})
            _add(_valid(min(atm_i, max(0, sup_i)), "put", -1), "buy", "put", "买下方认沽防尾部暴跌")
            _add(_valid(max(atm_i + 1, min(len(strike_rows) - 1, res_i)), "call", 1), "sell", "call", "卖上方认购补贴保费")

        if legs:
            net_opt = sum((l["price"] if l["side"] == "sell" else -l["price"]) for l in legs if l["type"] != "SPOT")
            net_cny = round(net_opt * multiplier * lot_n, 2)
            strategy_blueprint = {
                "view": chosen_view,
                "recommended_view": rec_view,
                "multiplier": multiplier,
                "lots": lot_n,
                "net_option_premium_cny": net_cny,
                "legs": legs,
                "disclaimer": "基于当前行情与理论到期日内在价值测算，不含手续费、滑点及保证金变动，仅作研究推演参考。",
            }

    top_active = sorted(scoped, key=lambda c: (float(c.get("volume") or 0.0), float(c.get("oi") or 0.0)), reverse=True)[:lim]
    payload = {
        "exchange": ex,
        "is_live": bool(chain.get("is_live")),
        "source": chain.get("source"),
        "trade_date": chain.get("trade_date"),
        "quote_time": chain.get("quote_time"),
        "active_product": active_prod,
        "active_expiry": active_exp,
        "available_products": prod_list[:10],
        "available_expiries": exp_list[:8],
        "summary": {
            "vol_pcr": vol_pcr,
            "oi_pcr": oi_pcr,
            "call_vol": round(call_vol),
            "put_vol": round(put_vol),
            "call_oi": round(call_oi),
            "put_oi": round(put_oi),
            "total_amount_yi": round(total_amt, 2),
            "spot_price": round(est_spot, 3) if est_spot is not None else None,
            "max_call_oi_strike": resistance,
            "max_put_oi_strike": support,
            "battleground_strike": max_vol_row["strike"] if max_vol_row else None,
            "mood_label": mood_label,
        },
        "strategy_blueprint": strategy_blueprint,
        "top_active_contracts": top_active,
        "web_link": "https://chilam.club/toolbox?tab=options",
    }
    return _envelope(
        payload,
        asof=f"{chain.get('trade_date') or ''} {chain.get('quote_time') or ''}".strip(),
        trade_date=str(chain.get("trade_date") or ""),
        provenance=str(chain.get("source") or "options_chain"),
        data_quality="complete",
    )


def get_intraday_chart_tool(
    symbol: str = "399001.SZ",
    period: str = "min",
    tail: int = 30,
) -> dict[str, Any]:
    """Agent-native live intraday timeshare (min) & small K-line (m5/m15) with resonance pulse overlay."""
    from api import index_resonance, resilient_feeds

    sym = str(symbol or "399001.SZ").strip().upper() or "399001.SZ"
    per = str(period or "min").strip().lower()
    if per not in ("min", "m5", "m15"):
        per = "min"
    n_tail = min(max(int(tail or 30), 5), 120)

    chart = resilient_feeds.fetch_intraday_chart(sym, period=per, force=False)
    pts = chart.get("points") or []
    bars = chart.get("bars") or []

    # Attach any matching broad-base resonance pulses for today
    pulses: list[dict[str, Any]] = []
    try:
        res = index_resonance.get_resonance_payload(index_code=sym)
        for ev in res.get("events") or []:
            matched = next((p for p in (ev.get("indexes") or []) if p.get("index_code") == sym), None)
            if matched:
                pulses.append({
                    "event_id": ev.get("event_id"),
                    "direction": ev.get("direction"),
                    "t_start": matched.get("t_start") or ev.get("t_start"),
                    "t_end": matched.get("t_end") or ev.get("t_end"),
                    "wave_pct": matched.get("wave_pct"),
                    "confidence_level": ev.get("confidence_level"),
                    "confidence_score": ev.get("confidence_score"),
                    "style_tag": ev.get("style_tag"),
                })
    except Exception:
        pass

    prices = [p["price"] for p in pts if p.get("price") is not None]
    payload: dict[str, Any] = {
        "symbol": chart.get("symbol"),
        "name": chart.get("name"),
        "is_index": chart.get("is_index"),
        "period": per,
        "trade_date": chart.get("trade_date"),
        "quote_time": chart.get("quote_time"),
        "price": chart.get("price"),
        "prev_close": chart.get("prev_close"),
        "pct_chg": chart.get("pct_chg"),
        "intraday_high": max(prices) if prices else None,
        "intraday_low": min(prices) if prices else None,
        "total_points": len(pts) if per == "min" else len(bars),
        "recent_points": pts[-n_tail:] if per == "min" else [],
        "recent_bars": bars[-n_tail:] if per != "min" else [],
        "pulses": pulses,
        "web_link": "https://chilam.club/",
    }
    return _envelope(
        payload,
        asof=f"{chart.get('trade_date') or ''} {chart.get('quote_time') or ''}".strip(),
        trade_date=str(chart.get("trade_date") or ""),
        provenance=str(chart.get("source") or "intraday_chart"),
        data_quality="complete" if chart.get("status") == "ok" else "missing",
    )


def get_convertible_bonds(
    sort_by: str = "amount",
    bond_class: str | None = None,
    min_amount_yi: float = 0.0,
    max_double_low: float | None = None,
    symbol: str | None = None,
    include_patterns: bool = True,
    limit: int = 15,
) -> dict[str, Any]:
    """Agent-native structured access to the full convertible bond universe & 10-day pattern stats."""
    raw = load_json("data/convertible.json", {})
    if not isinstance(raw, dict) or not raw:
        return _envelope(
            {"error": "可转债归档数据 data/convertible.json 暂不可用。"},
            asof="",
            trade_date="",
            provenance="convertible.json",
            data_quality="missing",
        )

    raw_date = str(raw.get("date") or "")
    td = _fmt_date(raw_date)
    mkt = raw.get("market") or {}
    cls_filter = str(bond_class or "").strip().upper() or None
    sym_q = str(symbol or "").strip().lower()
    lim = min(max(int(limit or 15), 1), 50)
    min_amt = max(float(min_amount_yi or 0.0), 0.0)
    sort_key = str(sort_by or "amount").strip().lower()
    if sort_key not in ("amount", "pct_chg", "double_low", "amount_ratio", "dip"):
        sort_key = "amount"

    class_labels: dict[str, dict[str, Any]] = {}
    all_rows: list[dict[str, Any]] = []
    for k, bucket in (raw.get("classes") or {}).items():
        if isinstance(bucket, dict):
            rows = bucket.get("rows") or []
            class_labels[k] = {
                "label": bucket.get("label") or k,
                "count": int(bucket.get("count") or len(rows)),
            }
        elif isinstance(bucket, list):
            rows = bucket
            class_labels[k] = {"label": k, "count": len(rows)}
        else:
            continue
        for r in rows:
            if not isinstance(r, dict):
                continue
            code = str(r.get("bond_code") or r.get("code") or "")
            name = str(r.get("bond_name") or r.get("name") or "")
            stock_code = norm_symbol(r.get("stock_code") or "")
            stock_name = str(r.get("stock_name") or "")
            price = round_num(r.get("close") if r.get("close") is not None else r.get("price"), 2)
            pct_chg = round_num(r.get("pct_chg"), 2)
            stock_pct = round_num(r.get("stock_pct"), 2)
            premium = round_num(r.get("premium_pct") if r.get("premium_pct") is not None else r.get("premium"), 2)
            double_low = round_num(r.get("double_low"), 2)
            amount_yi = round_num(r.get("amount_yi"), 2)
            rem_raw = r.get("remain_size")
            remain_size_yi = round_num(float(rem_raw) / 1e8, 2) if isinstance(rem_raw, (int, float)) and rem_raw > 0 else None
            amt_ratio = round_num(r.get("amount_ratio"), 2)
            is_st = "ST" in stock_name.upper()
            risk_flags: list[str] = []
            if is_st:
                risk_flags.append("ST正股信用/退市风险")
            if isinstance(price, (int, float)) and price >= 200:
                risk_flags.append("高价债(>200)")
            if isinstance(premium, (int, float)) and premium >= 100:
                risk_flags.append("超高溢价(>100%)")
            if isinstance(amount_yi, (int, float)) and amount_yi < 0.3:
                risk_flags.append("低流动性(<0.3亿)")
            all_rows.append({
                "code": code,
                "name": name,
                "stock_code": stock_code,
                "stock_name": stock_name,
                "is_st_stock": is_st,
                "price": price,
                "pct_chg": pct_chg,
                "stock_pct": stock_pct,
                "premium_pct": premium,
                "double_low": double_low,
                "amount_yi": amount_yi,
                "remain_size_yi": remain_size_yi,
                "amount_ratio": amt_ratio,
                "class": k,
                "stage": str(r.get("stage") or ""),
                "sub_tag": str(r.get("sub_tag") or ""),
                "risk_flags": risk_flags,
            })

    filtered = []
    for row in all_rows:
        if cls_filter and row["class"] != cls_filter:
            continue
        if min_amt > 0 and (row["amount_yi"] is None or row["amount_yi"] < min_amt):
            continue
        if max_double_low is not None and (row["double_low"] is None or row["double_low"] > max_double_low):
            continue
        if sym_q:
            hay = f"{row['code']} {row['name']} {row['stock_code']} {row['stock_name']}".lower()
            if sym_q not in hay:
                continue
        filtered.append(row)

    def _sort_val(row: dict[str, Any]) -> float:
        if sort_key == "amount":
            return -(row["amount_yi"] if row["amount_yi"] is not None else -1e9)
        if sort_key == "pct_chg":
            return -(row["pct_chg"] if row["pct_chg"] is not None else -1e9)
        if sort_key == "double_low":
            return row["double_low"] if row["double_low"] is not None else 1e9
        if sort_key == "amount_ratio":
            return -(row["amount_ratio"] if row["amount_ratio"] is not None else -1e9)
        if sort_key == "dip":
            return row["pct_chg"] if row["pct_chg"] is not None else 1e9
        return 0.0

    filtered.sort(key=_sort_val)

    # Today's top gainers (tomorrow's rank1/rank2 reference)
    top_gainers = sorted(
        [r for r in all_rows if r["pct_chg"] is not None],
        key=lambda r: -r["pct_chg"],
    )[:5]

    payload: dict[str, Any] = {
        "trade_date": td,
        "source": raw.get("source") or "Tushare cb_daily / daily / cb_basic",
        "market_summary": {
            "total": mkt.get("total"),
            "up": mkt.get("up"),
            "down": mkt.get("down"),
            "flat": mkt.get("flat"),
            "median_pct": round_num(mkt.get("median_pct"), 2),
            "avg_double_low": round_num(mkt.get("avg_double_low"), 2),
            "avg_premium": round_num(mkt.get("avg_premium"), 2),
            "amount_yi": round_num(mkt.get("amount_yi"), 2),
            "liquid_count": mkt.get("liquid"),
            "liquid_threshold_yi": mkt.get("liquid_threshold_yi"),
        },
        "class_labels": class_labels,
        "query_applied": {
            "sort_by": sort_key,
            "bond_class": cls_filter,
            "min_amount_yi": min_amt,
            "max_double_low": max_double_low,
            "symbol": symbol,
            "matched_total": len(filtered),
            "returned": min(len(filtered), lim),
        },
        "bonds": filtered[:lim],
        "today_top_gainers": [
            {
                "rank": idx + 1,
                "code": r["code"],
                "name": r["name"],
                "pct_chg": r["pct_chg"],
                "price": r["price"],
                "premium_pct": r["premium_pct"],
                "double_low": r["double_low"],
                "amount_yi": r["amount_yi"],
                "stock_name": r["stock_name"],
                "stock_pct": r["stock_pct"],
                "is_st_stock": r["is_st_stock"],
                "risk_flags": r["risk_flags"],
            }
            for idx, r in enumerate(top_gainers)
        ],
        "notes": raw.get("notes") or [],
        "web_link": "https://chilam.club/toolbox?tab=convertible",
    }

    if include_patterns:
        pat = raw.get("patterns") or {}
        # Count recurring top-2 active bonds in the 10-day window
        freq: dict[str, dict[str, Any]] = {}
        for pr in (pat.get("rows") or []):
            if not isinstance(pr, dict):
                continue
            c = str(pr.get("code") or "")
            if not c:
                continue
            if c not in freq:
                freq[c] = {"code": c, "name": pr.get("name") or "", "appearances": 0}
            freq[c]["appearances"] += 1
        recurring = sorted(freq.values(), key=lambda x: (-x["appearances"], x["code"]))[:8]
        payload["patterns_10d"] = {
            "window": pat.get("window"),
            "definitions": pat.get("definitions"),
            "aggregate": pat.get("aggregate"),
            "swap": pat.get("swap"),
            "stages": pat.get("stages"),
            "recurring_top2_active": recurring,
        }

    return _envelope(
        payload,
        asof=td,
        trade_date=raw_date or td,
        provenance="convertible.json(Tushare cb_daily+daily+cb_basic)",
        data_quality="complete",
        caveats=[
            "A股可转债上市次日起统一实行 T+0 与 ±20% 涨跌幅限制（不区分主板/创业板/科创板正股）。",
            "高价高溢价债属于情绪博弈，ST正股对应转债存在信用与退市风险；本数据不含实时强赎公告核验，交易前请核对强赎与下修进度。",
        ],
    )


def _call_research(fn_name: str, **kwargs: Any) -> dict[str, Any]:
    from api import agent_research
    return getattr(agent_research, fn_name)(**kwargs)

def get_market_portrait_tool(
    watchlist: list[str] | None = None,
    include_series: bool = False,
) -> dict[str, Any]:
    """Token-efficient Agent tool exposing the 5-stage Market Portrait & 3-layer Style Genome."""
    from api import portrait_service

    wl = [str(c).strip() for c in (watchlist or []) if str(c).strip()][:40]
    raw = portrait_service.get_market_portrait_payload(watchlist=wl, force_refresh=False)
    td = norm_date(raw.get("date"))
    asof = _fmt_date(td) if td else ""

    # Build compact LLM-friendly copy (omit long 60d curves unless explicitly requested)
    sg_raw = raw.get("style_genome") if isinstance(raw.get("style_genome"), dict) else None
    sg_out = None
    if sg_raw:
        axes_out = []
        for ax in sg_raw.get("style_axes") or []:
            item = {k: v for k, v in ax.items() if include_series or k != "series"}
            axes_out.append(item)
        qf_out = []
        for q in sg_raw.get("quant_factors") or []:
            qf_out.append({k: v for k, v in q.items() if include_series or k != "series"})
        sg_out = {
            "date": sg_raw.get("date"),
            "style_headline": sg_raw.get("style_headline"),
            "turning_signals": sg_raw.get("turning_signals") or [],
            "style_axes": axes_out,
            "style_box": sg_raw.get("style_box") or [],
            "quant_factors": qf_out,
            "huddle_crowding": sg_raw.get("huddle_crowding") or {},
        }

    lhb_raw = raw.get("lhb_actors") if isinstance(raw.get("lhb_actors"), dict) else None
    lhb_out = None
    if lhb_raw:
        lhb_out = {k: v for k, v in lhb_raw.items() if include_series or k != "series"}

    data = {
        "date": raw.get("date"),
        "source_dates": raw.get("source_dates") or {},
        "update_cadence": "交易日 18:37 起全量更新（约 19:00 就绪）；行业 ETF 份额与融资明细按交易所次日披露",
        "regime_summary": raw.get("regime_summary") or {},
        "style_genome": sg_out,
        "paradigms": raw.get("paradigms") or {},
        "consensus_and_blindspots": raw.get("consensus_and_blindspots") or {},
        "environment_deltas": raw.get("environment_deltas") or {},
        "contextual_anchors": raw.get("contextual_anchors") or {},
        "lhb_actors": lhb_out,
        "watchlist_audit": raw.get("watchlist_audit") or {},
    }

    caveats: list[str] = []
    for w in raw.get("date_warnings") or []:
        caveats.append(f"cross_date:{w}")
    for m in raw.get("missing") or []:
        caveats.append(f"missing:{m}")

    return _envelope(
        data,
        asof=asof,
        trade_date=td,
        provenance="portrait_service.get_market_portrait_payload",
        caveats=caveats,
        data_quality="complete" if not caveats else "partial",
        is_live_data=False,
    )


TOOL_MAP: dict[str, dict[str, Any]] = {t["name"]: t for t in TOOL_SPECS}


def list_openai_tools() -> list[dict[str, Any]]:
    """Return OpenAI / DeepSeek function-calling compatible tool definitions."""
    return [
        {
            "type": "function",
            "function": {
                "name": t["name"],
                "description": t["description"],
                "parameters": t["inputSchema"],
            },
        }
        for t in TOOL_SPECS
    ]


def dispatch_tool(name: str, arguments: dict[str, Any] | None = None) -> dict[str, Any]:
    spec = TOOL_MAP.get(name)
    if not spec:
        raise KeyError(f"Unknown tool: {name}")
    return spec["handler"](arguments or {})
