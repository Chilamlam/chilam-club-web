"""Domain service layer assembling clean, formatted payloads for Chilam Club v2."""
from __future__ import annotations

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
import re
import threading
from typing import Any

import pandas as pd

from api.store import (
    ROOT,
    get_indexes,
    load_csv,
    load_json,
    load_text,
    norm_symbol,
    round_num,
    sanitize,
)
from api.resilient_feeds import (
    fetch_batch_quotes,
    fetch_kline_and_tech,
    fetch_live_quote,
    get_erp_history,
    get_fast_news,
    get_fast_news_cached_or_bg,
    get_global_assets,
)
from data_freshness import norm_date
from ladder_themes import attribution_for, source_status_text
from publication_status import publication_status
from quantplay.server import intraday_data as live_mod
import sentiment as sm
from update_schedule import beijing_now


def _fmt_date(raw: Any) -> str:
    d = norm_date(raw)
    return f"{d[:4]}-{d[4:6]}-{d[6:]}" if len(d) == 8 else str(raw or "")


def _session_mode(now: datetime | None = None) -> dict[str, Any]:
    now = beijing_now(now)
    cal = load_json("data/trading_calendar.json", {})
    phase = live_mod.phase(now, cal)
    hm = now.strftime("%H:%M")
    if phase == "集合竞价":
        mode, label = "auction", "集合竞价"
        hint = "09:25 集合竞价快照已出炉，重点观察高标开盘承接、核按钮与资金抢筹方向。"
    elif phase == "开盘前" or ("07:00" <= hm < "09:25" and phase != "休市"):
        mode, label = "premarket", "盘前准备"
        hint = "先看隔夜外盘、A50 与昨夜次日预案，09:25 自动抓取集合竞价快照。"
    elif phase in ("交易中", "午间休市"):
        mode, label = "intraday", ("交易中" if phase == "交易中" else "午间休市")
        hint = "全市场 30 秒级半实时跟踪涨跌广度、成交额与连板炸板变化（VIP 自选享 10 秒极速）。"
    else:
        mode, label = "postmarket", ("盘后复盘" if phase == "收盘" else "休市复盘")
        hint = "对照今日收盘事实、主线强度、龙虎榜与自选股变化，制定次日计划。"
    return {
        "mode": mode,
        "phase": phase,
        "label": label,
        "hint": hint,
        "beijing_time": now.strftime("%Y-%m-%d %H:%M:%S"),
    }


def _publication_overview() -> dict[str, Any]:
    df_sent = load_csv("data/market_sentiment.csv")
    df_sector = load_csv("data/sector_hot.csv")
    df_strong = load_csv("data/strong_stocks.csv")
    df_etf = load_csv("data/strong_etfs.csv")
    df_brk = load_csv("data/breakout_stocks.csv")
    from data_freshness import pick_date
    dates = {
        "市场概览": pick_date(df_sent),
        "领涨行业": pick_date(df_sector),
        "个股 RPS": pick_date(df_strong),
        "ETF RPS": pick_date(df_etf),
        "突破池": pick_date(df_brk),
        "连板天梯": (load_json("data/limit_ladder.json") or {}).get("date"),
        "短线情绪": (load_json("data/sentiment/derived.json") or {}).get("date"),
        "板块轮动": (load_json("data/sector_rotation/analysis.json") or {}).get("date"),
        "行业信号": (load_json("data/industry_signal/signal.json") or {}).get("date"),
    }
    pub = publication_status(dates, calendar=load_json("data/trading_calendar.json"))
    valid = [norm_date(d) for d in dates.values() if norm_date(d)]
    asof = max(valid) if valid else ""
    return {
        "asof": _fmt_date(asof),
        "asof_raw": asof,
        "status": pub.get("status"),
        "message": pub.get("message"),
        "checked_at": pub.get("checked_at"),
        "modules": [
            {"label": k, "date": _fmt_date(v), "stale": k in (pub.get("stale") or [])}
            for k, v in (pub.get("dates") or {}).items()
        ],
    }


def _plain_market_read(up_ratio: float | None, vol_ratio: float | None,
                       phase_name: str, promo_12: float | None,
                       premium_med: float | None, overlap: int | None,
                       relay_temp: dict[str, Any] | None = None) -> dict[str, Any]:
    """Generate an honest, plain-language summary for retail investors (no return promises)."""
    tags: list[dict[str, str]] = []
    notes: list[str] = []

    if up_ratio is not None:
        if up_ratio >= 65:
            tags.append({"text": "普涨偏暖", "tone": "up"})
            notes.append(f"全市场上涨占比 {up_ratio:.1f}%，赚钱效应扩散明显。")
        elif up_ratio >= 45:
            tags.append({"text": "结构分化", "tone": "neutral"})
            notes.append(f"全市场上涨占比 {up_ratio:.1f}%，呈现结构性轮动，重主线轻杂毛。")
        elif up_ratio >= 25:
            tags.append({"text": "弱势分化", "tone": "down"})
            notes.append(f"全市场上涨占比仅 {up_ratio:.1f}%，大多数个股回调，追高容错率偏低。")
        else:
            tags.append({"text": "普跌冰点", "tone": "down"})
            notes.append(f"全市场上涨占比仅 {up_ratio:.1f}%，市场处于普跌冰点区间，优先控仓与防守。")

    if vol_ratio is not None:
        if vol_ratio >= 1.15:
            tags.append({"text": f"放量 {vol_ratio:.2f}x", "tone": "up"})
            notes.append(f"成交额达到近 20 日均值的 {vol_ratio:.2f} 倍，资金承接活跃。")
        elif vol_ratio <= 0.85:
            tags.append({"text": f"缩量 {vol_ratio:.2f}x", "tone": "warn"})
            notes.append(f"成交额仅为近 20 日均值的 {vol_ratio:.2f} 倍，缩量环境下板块持续性易打折扣。")
        else:
            tags.append({"text": f"平量 {vol_ratio:.2f}x", "tone": "neutral"})

    if isinstance(relay_temp, dict) and relay_temp.get("status") == "ok":
        rt_score = relay_temp.get("score")
        rt_label = str(relay_temp.get("label") or "")
        rt_tone = str(relay_temp.get("tone") or "neutral")
        rt_live = "盘中" if relay_temp.get("is_live") else "收盘"
        tags.append({"text": f"{rt_live}接力温度：{rt_score}℃ · {rt_label}", "tone": rt_tone})
        rt_summary = str(relay_temp.get("summary") or "").strip()
        if rt_summary:
            notes.append(f"短线接力体感（{rt_score}℃）：{rt_summary}。")
    else:
        if phase_name:
            tone = "up" if phase_name in ("启动期", "主升期", "发酵期") else "warn" if phase_name in ("分歧期", "退潮期") else "neutral"
            tags.append({"text": f"连板统计档位：{phase_name}", "tone": tone})
        if premium_med is not None:
            notes.append(f"昨日连板股今日中位涨跌幅 {premium_med:+.2f}%" + (f"（辅助参考：首板 1 进 2 为 {promo_12:.1f}%）。" if promo_12 is not None else "。"))

    if overlap is not None:
        if overlap >= 7:
            notes.append(f"主线延续性较强：近 10 日强势概念 Top10 与上一交易日重合 {overlap}/10。")
        elif overlap <= 4:
            notes.append(f"主线轮动加速：Top10 概念与上一交易日仅重合 {overlap}/10，注意轮动节奏。")

    return {
        "headline": " ".join(notes[:2]) if notes else "市场快照已就绪，请结合下方盘面与主线核对。",
        "details": notes,
        "tags": tags,
        "disclaimer": "状态解读基于公开盘面统计口径，仅描述当前市场温度与结构特征，不构成买卖建议。",
    }


def _resolve_relay_temperature(
    derived: dict[str, Any],
    ladder_stocks: list[dict],
    ladder_date: str,
    live_snap: dict | None,
    use_live: bool,
    is_closing_snapshot: bool = False,
) -> dict[str, Any] | None:
    """Resolve 4-dim relay temperature (live intraday or newer closing snapshot first; otherwise EOD derived)."""
    def _from_live_snapshot(is_live_flag: bool) -> dict[str, Any] | None:
        if not isinstance(live_snap, dict) or not live_snap.get("stocks"):
            return None
        live_td = norm_date(live_snap.get("trade_date"))
        prev_td = norm_date(live_snap.get("previous_date"))
        today_quotes: dict[str, dict] = {}
        snap_prev_ladder: list[dict] = []
        cur_limit_codes: set[str] = set()
        for row in live_snap.get("stocks") or []:
            if not isinstance(row, dict):
                continue
            code = str(row.get("code") or norm_symbol(row.get("ts_code") or "").split(".")[0]).strip().upper()
            if not code:
                continue
            ls = str(row.get("limit_status") or "").upper()
            if ls == "U":
                cur_limit_codes.add(code)
            today_quotes[code] = {
                "name": row.get("name") or code,
                "open": row.get("open"),
                "high": row.get("high"),
                "low": row.get("low"),
                "close": row.get("price"),
                "pre_close": row.get("pre_close"),
                "pct_chg": row.get("pct_chg"),
                "limit_status": ls,
            }
            pb = row.get("previous_boards")
            if pb is not None and int(pb or 0) >= 1:
                snap_prev_ladder.append({
                    "code": code,
                    "name": row.get("name") or code,
                    "limit_times": int(pb),
                })

        # Prefer yesterday's ladder_stocks when ladder_date strictly precedes live_td; otherwise use snapshot's previous_boards
        if ladder_stocks and ladder_date and live_td and ladder_date < live_td:
            prev_ladder = [
                {
                    "code": str(s.get("code") or "").strip().upper().split(".")[0],
                    "name": s.get("name") or "",
                    "limit_times": int(s.get("limit_times") or 1),
                }
                for s in ladder_stocks
            ]
            eff_prev_date = ladder_date
        else:
            prev_ladder = snap_prev_ladder
            eff_prev_date = prev_td

        if not prev_ladder:
            return None

        # Lookup prev2 broken high-boards from archived ladder_history.csv if present
        prev2_broken_high: list[dict] = []
        try:
            hist = load_csv("data/sentiment/ladder_history.csv")
            if not hist.empty and eff_prev_date:
                hist["date"] = hist["date"].astype(str)
                hist["limit_times"] = pd.to_numeric(hist["limit_times"], errors="coerce").fillna(1).astype(int)
                earlier = sorted(d for d in hist["date"].unique() if d < eff_prev_date)
                if earlier:
                    p2_date = earlier[-1]
                    prev_codes = {str(s["code"]).strip().upper() for s in prev_ladder}
                    p2_df = hist[(hist["date"] == p2_date) & (hist["limit_times"] >= 3)].drop_duplicates("code", keep="last")
                    if p2_df.empty:
                        p2_df = hist[(hist["date"] == p2_date) & (hist["limit_times"] >= 2)].drop_duplicates("code", keep="last")
                    for r in p2_df[["code", "name", "limit_times"]].to_dict("records"):
                        c = str(r["code"]).strip().upper().split(".")[0]
                        if c and c not in prev_codes:
                            prev2_broken_high.append({"code": c, "name": str(r.get("name") or c), "limit_times": int(r["limit_times"])})
        except Exception:
            pass

        rt = sm.compute_relay_temperature(
            prev_ladder=prev_ladder,
            today_quotes=today_quotes,
            cur_limit_codes=cur_limit_codes,
            prev2_broken_high=prev2_broken_high,
            date=_fmt_date(live_td),
            prev_date=_fmt_date(eff_prev_date),
            is_live=is_live_flag,
        )
        return rt if rt.get("status") == "ok" else None

    if use_live:
        live_rt = _from_live_snapshot(is_live_flag=not is_closing_snapshot)
        if live_rt:
            return live_rt

    eod_rt = derived.get("relay_temperature") if isinstance(derived, dict) else None
    if isinstance(eod_rt, dict) and eod_rt.get("status") == "ok":
        return eod_rt

    # Fallback: compute EOD relay_temperature from same-day closing market-live.json if derived.json predates v2
    snap_rt = _from_live_snapshot(is_live_flag=False)
    if snap_rt:
        return snap_rt
    return None


_LIVE_MAP_LOCK = threading.Lock()
_LIVE_MAP_CACHE: tuple[int, str, str, tuple[str, str, dict[str, dict]]] = (0, "", "", ("", "", {}))


def _live_stock_map(live_snap: dict | None) -> tuple[str, str, dict[str, dict]]:
    """Build O(1) lookup from 5-min/30s intraday snapshot stocks (memoized by snapshot identity & timestamp)."""
    global _LIVE_MAP_CACHE
    if not isinstance(live_snap, dict) or not live_snap.get("stocks"):
        return "", "", {}
    snap_id = id(live_snap)
    col_at = str(live_snap.get("collected_at") or "")
    qt = str(live_snap.get("quote_time") or "")[:19].replace("T", " ")
    with _LIVE_MAP_LOCK:
        if _LIVE_MAP_CACHE[0] == snap_id and _LIVE_MAP_CACHE[1] == col_at and _LIVE_MAP_CACHE[2] == qt:
            return _LIVE_MAP_CACHE[3]
    td = norm_date(live_snap.get("trade_date"))
    by_code: dict[str, dict] = {}
    for row in live_snap.get("stocks") or []:
        if not isinstance(row, dict):
            continue
        code = norm_symbol(row.get("ts_code") or row.get("code") or "")
        if code:
            by_code[code] = row
    res = (td, qt, by_code)
    with _LIVE_MAP_LOCK:
        _LIVE_MAP_CACHE = (snap_id, col_at, qt, res)
    return res


def _live_relay_tag(limit_times: int, live_row: dict | None) -> dict[str, Any]:
    """Compute today's live intraday status tag for a yesterday limit-up stock."""
    if not live_row:
        return {"live_price": None, "live_pct": None, "live_status": "", "live_tag": "", "live_tone": "neutral"}
    price = round_num(live_row.get("price"), 2)
    pct = round_num(live_row.get("pct_chg"), 2)
    ls = str(live_row.get("limit_status") or "")
    boards = live_row.get("boards")
    if ls == "U":
        next_b = int(boards) if boards else (limit_times + 1)
        return {"live_price": price, "live_pct": pct, "live_status": "U", "live_tag": f"晋级 {next_b}板", "live_tone": "hot"}
    if ls == "Z":
        return {"live_price": price, "live_pct": pct, "live_status": "Z", "live_tag": "曾涨停炸板", "live_tone": "warn"}
    if ls == "D":
        return {"live_price": price, "live_pct": pct, "live_status": "D", "live_tag": "跌停核按钮", "live_tone": "down"}
    if pct is not None and pct <= -5.0:
        return {"live_price": price, "live_pct": pct, "live_status": "", "live_tag": "大面断板", "live_tone": "down"}
    if pct is not None and pct >= 5.0:
        return {"live_price": price, "live_pct": pct, "live_status": "", "live_tag": "强势冲高", "live_tone": "up"}
    if pct is not None and pct > 0:
        return {"live_price": price, "live_pct": pct, "live_status": "", "live_tag": "红盘承接", "live_tone": "up"}
    if pct is not None and pct < 0:
        return {"live_price": price, "live_pct": pct, "live_status": "", "live_tag": "绿盘分歧", "live_tone": "down"}
    return {"live_price": price, "live_pct": pct, "live_status": "", "live_tag": "平盘震荡", "live_tone": "neutral"}


def _live_quote_fields(code: str, live_map: dict[str, dict], etf_live: dict[str, dict] | None = None) -> dict[str, Any]:
    """Return standardized live price / pct / status tag for any stock or ETF."""
    lr = live_map.get(code)
    if lr:
        ls = str(lr.get("limit_status") or "")
        tag = "涨停" if ls == "U" else "炸板" if ls == "Z" else "跌停" if ls == "D" else ""
        tone = "hot" if ls == "U" else "warn" if ls == "Z" else "down" if ls == "D" else "neutral"
        return {
            "live_price": round_num(lr.get("price"), 2),
            "live_pct": round_num(lr.get("pct_chg"), 2),
            "live_status": ls,
            "live_tag": tag,
            "live_tone": tone,
        }
    er = (etf_live or {}).get(code)
    if er:
        return {
            "live_price": round_num(er.get("price"), 3),
            "live_pct": round_num(er.get("pct_chg"), 2),
            "live_status": "",
            "live_tag": "",
            "live_tone": "neutral",
        }
    return {"live_price": None, "live_pct": None, "live_status": "", "live_tag": "", "live_tone": "neutral"}


def _build_live_relay_summary(ladder_stocks: list[dict], ladder_date: str, live_snap: dict | None) -> tuple[dict[str, Any] | None, dict[str, dict]]:
    """Compare yesterday's limit-up ladder against today's live intraday quotes."""
    live_td, quote_time, live_map = _live_stock_map(live_snap)
    if not live_td or not live_map or (ladder_date and live_td <= ladder_date):
        return None, live_map

    prev_multi = [s for s in ladder_stocks if int(s.get("limit_times") or 1) >= 2]
    prev_first = [s for s in ladder_stocks if int(s.get("limit_times") or 1) == 1]

    pcts: list[float] = []
    promoted = broken = big_loss = red = green = 0
    for s in prev_multi:
        code = norm_symbol(s.get("code", ""))
        lr = live_map.get(code)
        if not lr:
            continue
        p = round_num(lr.get("pct_chg"), 2)
        ls = str(lr.get("limit_status") or "")
        if p is not None:
            pcts.append(p)
            if p > 0:
                red += 1
            elif p < 0:
                green += 1
        if ls == "U":
            promoted += 1
        elif ls == "Z":
            broken += 1
        if ls == "D" or (p is not None and p <= -5.0):
            big_loss += 1

    f_total = f_promoted = 0
    for s in prev_first:
        code = norm_symbol(s.get("code", ""))
        lr = live_map.get(code)
        if not lr:
            continue
        f_total += 1
        if str(lr.get("limit_status") or "") == "U":
            f_promoted += 1

    med = round_num(float(pd.Series(pcts).median()), 2) if pcts else None
    n_multi = len(pcts)
    promo_rate = round_num(promoted / n_multi * 100, 1) if n_multi > 0 else None
    f_rate = round_num(f_promoted / f_total * 100, 1) if f_total > 0 else None

    if med is None:
        mood_label, mood_tone = "盘中观察", "neutral"
    elif med <= -2.0 or (n_multi > 0 and big_loss >= max(2, int(n_multi * 0.35))):
        mood_label, mood_tone = "接力退潮 / 核按钮多", "down"
    elif med >= 3.0 and (promo_rate or 0) >= 25:
        mood_label, mood_tone = "接力偏暖 / 晋级顺畅", "hot"
    elif med >= 1.0:
        mood_label, mood_tone = "红盘承接偏强", "up"
    else:
        mood_label, mood_tone = "接力分化震荡", "warn"

    summary = {
        "is_live": True,
        "trade_date": _fmt_date(live_td),
        "quote_time": quote_time,
        "ladder_date": _fmt_date(ladder_date),
        "multi_total": n_multi,
        "promoted": promoted,
        "broken": broken,
        "big_loss": big_loss,
        "red": red,
        "green": green,
        "median_pct": med,
        "promo_rate": promo_rate,
        "first_promoted": f_promoted,
        "first_total": f_total,
        "first_rate": f_rate,
        "mood_label": mood_label,
        "mood_tone": mood_tone,
    }
    return summary, live_map


def _evaluate_watchlist(codes: list[str], live_map: dict[str, dict] | None = None) -> list[dict[str, Any]]:
    stocks, hits = get_indexes()
    stock_map = {s["code"]: s for s in stocks}
    out = []
    seen: set[str] = set()
    for raw in codes[:60]:
        code = norm_symbol(raw)
        if not code or code in seen:
            continue
        seen.add(code)
        info = stock_map.get(code) or {"code": code, "name": code, "industry": "", "close": None, "pct_chg": None, "date": ""}
        hit = hits.get(code) or {}
        lr = (live_map or {}).get(code)
        close_v = round_num(lr.get("price"), 2) if lr and lr.get("price") is not None else info["close"]
        pct_v = round_num(lr.get("pct_chg"), 2) if lr and lr.get("pct_chg") is not None else info["pct_chg"]
        out.append({
            "code": code,
            "name": info["name"],
            "industry": info["industry"],
            "close": close_v,
            "pct_chg": pct_v,
            "is_live": bool(lr),
            "date": _fmt_date(info.get("date")),
            "badges": hit.get("badges", [])[:4],
            "themes": hit.get("themes", [])[:2],
            "pools": hit.get("pools", [])[:3],
            "hit_count": len(hit.get("badges", [])),
        })
    return out


# ==================== 1. TODAY'S COCKPIT (今日驾驶舱) ====================

def get_cockpit(watchlist_codes: list[str] | None = None) -> dict[str, Any]:
    session = _session_mode()
    pub = _publication_overview()
    df_sent = load_csv("data/market_sentiment.csv")
    derived = load_json("data/sentiment/derived.json", {})
    ladder = load_json("data/limit_ladder.json", {})
    themes_payload = load_json("data/limit_themes.json", {})
    rotation = load_json("data/sector_rotation/analysis.json", {})
    ind_sig = load_json("data/industry_signal/signal.json", {})
    df_strong = load_csv("data/strong_stocks.csv")
    df_brk = load_csv("data/breakout_stocks.csv")
    df_etf = load_csv("data/strong_etfs.csv")
    digest_meta = load_json("data/digest/latest.json", {})

    # Check 30s intraday / 09:25 auction / 15:05 closing snapshot
    live_snap = live_mod.read_file("market-live.json")
    live_td = norm_date((live_snap or {}).get("trade_date"))
    eod_td = norm_date(pub.get("asof_raw"))
    is_active_session = session["mode"] in ("intraday", "auction")
    has_newer_live = bool(live_snap and live_snap.get("summary") and live_td and (not eod_td or live_td > eod_td))
    use_live = bool(live_snap and live_snap.get("summary") and (is_active_session or has_newer_live))
    is_closing_snapshot = bool(use_live and not is_active_session)
    is_auction_snap = bool(use_live and (session["mode"] == "auction" or live_snap.get("is_auction")))

    # EOD sentiment metrics
    up_count = down_count = None
    amount_yi = vol_ratio = up_ratio = None
    avg20_amount_yi = None
    if not df_sent.empty:
        df_s = df_sent.sort_values("date")
        last = df_s.iloc[-1]
        up_count = int(last["up_count"])
        down_count = int(last["down_count"])
        amount_yi = round_num(last["total_amount_yi"], 2)
        tot = up_count + down_count
        up_ratio = round_num(up_count / tot * 100, 1) if tot > 0 else None
        prev20 = pd.to_numeric(df_s["total_amount_yi"].iloc[:-1].tail(20), errors="coerce").dropna()
        tail20 = pd.to_numeric(df_s["total_amount_yi"].tail(20), errors="coerce").dropna()
        if len(tail20) >= 5 and float(tail20.mean()) > 0:
            avg20_amount_yi = float(tail20.mean())
        if len(prev20) >= 5 and amount_yi is not None and float(prev20.mean()) > 0:
            vol_ratio = round_num(amount_yi / float(prev20.mean()), 2)

    breadth_med = round_num((derived.get("breadth") or {}).get("median_pct"), 2)

    if use_live:
        s = live_snap["summary"]
        up_count = int(s.get("up") or 0)
        down_count = int(s.get("down") or 0)
        amount_yi = round_num(s.get("amount_yi"), 2)
        tot = up_count + down_count
        up_ratio = round_num(up_count / tot * 100, 1) if tot > 0 else up_ratio
        if avg20_amount_yi and amount_yi is not None:
            vol_ratio = round_num(amount_yi / avg20_amount_yi, 2)
        # Recompute exact market median pct_chg from live/closing 5,500+ stock snapshot
        live_pcts = [
            float(r["pct_chg"])
            for r in (live_snap.get("stocks") or [])
            if isinstance(r, dict) and r.get("pct_chg") is not None and (r.get("amount") or r.get("volume") or 0) > 0
        ]
        if live_pcts:
            breadth_med = round_num(float(pd.Series(live_pcts).median()), 2)

    # Derived sentiment stats
    promo = ((derived.get("promotion") or {}).get("rates") or {}).get("1进2") or {}
    promo_12 = round_num((promo.get("rate") or 0) * 100, 1) if promo.get("rate") is not None else None
    premium_med = round_num((derived.get("premium") or {}).get("median_pct"), 2)
    phase_name = str((derived.get("phase") or {}).get("phase") or "")

    # Indices (prefer live snapshot indices if available)
    indices = []
    for idx in (live_snap.get("indices") or live_snap.get("indexes") or []) if live_snap else []:
        if isinstance(idx, dict):
            indices.append({
                "code": idx.get("code") or idx.get("symbol") or "",
                "name": idx.get("name") or "",
                "price": round_num(idx.get("price") or idx.get("close"), 2),
                "pct_chg": round_num(idx.get("pct_chg") or idx.get("pct"), 2),
            })

    # Short-term desk: Ladder + Top Limit-Up Themes + Live/Closing Relay Tracking & Today's Live Ladder
    ladder_stocks = ladder.get("stocks") or []
    ladder_date = norm_date(ladder.get("date"))
    live_relay, live_map = _build_live_relay_summary(ladder_stocks, ladder_date, live_snap)
    if live_relay and is_closing_snapshot:
        live_relay["is_closing_snapshot"] = True

    # Build today's live/closing limit-up ladder directly from market-live.json whenever live_td > ladder_date
    today_leaders: list[dict[str, Any]] = []
    today_ind_counter: Counter[str] = Counter()
    if has_newer_live and isinstance(live_snap, dict):
        stocks_idx, _ = get_indexes()
        ind_by_code = {s["code"]: s.get("industry") or "" for s in stocks_idx}
        u_rows = [
            r for r in (live_snap.get("stocks") or [])
            if isinstance(r, dict) and str(r.get("limit_status") or "").upper() == "U"
        ]
        u_rows.sort(
            key=lambda r: (
                -(int(r.get("boards") or 1)),
                -(float(r.get("pct_chg") or 0.0)),
                -(float(r.get("amount") or 0.0)),
            )
        )
        for r in u_rows:
            code = norm_symbol(r.get("ts_code") or r.get("code") or "")
            if not code:
                continue
            ind_name = str(r.get("industry") or ind_by_code.get(code) or "")
            if ind_name:
                today_ind_counter[ind_name] += 1
            if len(today_leaders) < 12:
                today_leaders.append({
                    "code": code,
                    "name": str(r.get("name") or code),
                    "industry": ind_name,
                    "limit_times": int(r.get("boards") or 1),
                    "price": round_num(r.get("price"), 2),
                    "pct_chg": round_num(r.get("pct_chg"), 2),
                    "amount_yi": round_num(float(r.get("amount") or 0) / 1e8, 2) if r.get("amount") else None,
                })
    theme_counter: Counter[str] = Counter()
    top_leaders = []
    for row in sorted(ladder_stocks, key=lambda x: (-(int(x.get("limit_times") or 0)), str(x.get("first_time") or "99:99"))):
        code = norm_symbol(row.get("code", ""))
        attr = attribution_for(code, ladder_date, themes_payload)
        raw_theme = (attr or {}).get("theme") or ""
        ind_name = str(row.get("industry") or "")
        # Extract concise theme tags (split by 、 and +; skip verbose event sentences > 8 chars)
        candidates = []
        if raw_theme:
            for part in raw_theme.replace("+", "、").split("、"):
                p = part.strip()
                if 2 <= len(p) <= 8 and not any(w in p for w in ("变更", "回购", "出售", "拟", "预案", "摘帽", "更名", "签署", "合同", "中标", "业绩")):
                    candidates.append(p)
        if not candidates and ind_name:
            candidates.append(ind_name)
        for t in dict.fromkeys(candidates[:3]):
            theme_counter[t] += 1
        if len(top_leaders) < 10:
            lt = int(row.get("limit_times") or 1)
            live_info = _live_relay_tag(lt, live_map.get(code)) if live_relay else {}
            top_leaders.append({
                "code": code,
                "name": row.get("name", ""),
                "industry": ind_name,
                "limit_times": lt,
                "first_time": str(row.get("first_time") or ""),
                "theme": raw_theme or ind_name,
                "reason": (attr or {}).get("reason") or row.get("reason") or "",
                **live_info,
            })

    # Trend desk: Top rotation concepts + Industry Signal Picks + Top RPS / Breakouts / ETFs
    top_concepts = [
        {
            "rank": int(r.get("rank") or i + 1),
            "code": str(r.get("code") or ""),
            "name": str(r.get("name") or ""),
            "pct_chg": round_num(r.get("pct_chg"), 2),
            "pct_5d": round_num(r.get("pct_5d"), 2),
            "pct_10d": round_num(r.get("pct_10d"), 2),
            "streak": int(r.get("streak") or 1),
        }
        for i, r in enumerate((rotation.get("top") or [])[:8])
    ]

    ind_picks = [
        {
            "code": str(p.get("code") or ""),
            "name": str(p.get("name") or ""),
            "l1_name": str(p.get("l1_name") or ""),
            "mv_pct": round_num(p.get("mv_pct"), 1),
            "amt_pct": round_num(p.get("amt_pct"), 1),
            "pct_chg": round_num(p.get("pct_chg"), 2),
        }
        for p in (ind_sig.get("picks") or [])[:5]
    ]

    # Keep showing daily % change when market-live.json covers today's intraday OR today's 15:00 close!
    has_live_market = bool(live_relay or use_live or (live_td and live_td == pub.get("asof_raw") and live_map))
    rps_top = []
    if not df_strong.empty:
        for row in df_strong.sort_values("RPS_50", ascending=False).head(10).itertuples(index=False):
            code = norm_symbol(getattr(row, "ts_code", ""))
            lf = _live_quote_fields(code, live_map) if has_live_market else {}
            rps_top.append({
                "code": code,
                "name": str(getattr(row, "name", "")),
                "industry": str(getattr(row, "细分行业", "")),
                "price": round_num(getattr(row, "price_now", None), 2),
                "rps50": round_num(getattr(row, "RPS_50", None), 1),
                "streak": int(getattr(row, "连续天数", 1) or 1),
                **lf,
            })

    brk_top = []
    if not df_brk.empty:
        for row in df_brk.sort_values("pct_chg", ascending=False).head(10).itertuples(index=False):
            code = norm_symbol(getattr(row, "ts_code", ""))
            lf = _live_quote_fields(code, live_map) if has_live_market else {}
            brk_top.append({
                "code": code,
                "name": str(getattr(row, "name", "")),
                "industry": str(getattr(row, "industry", "")),
                "level": str(getattr(row, "level", "")).replace("🔥", "").strip(),
                "close": round_num(getattr(row, "close", None), 2),
                "pct_chg": round_num(getattr(row, "pct_chg", None), 2),
                "vol_ratio": round_num(getattr(row, "vol_ratio", None), 2),
                **lf,
            })

    etf_top = []
    if not df_etf.empty:
        top_etf_df = df_etf.sort_values("RPS_50", ascending=False).head(10)
        etf_codes = [norm_symbol(c) for c in top_etf_df["ts_code"].tolist()]
        etf_live = fetch_batch_quotes(etf_codes) if has_live_market else {}
        for row in top_etf_df.itertuples(index=False):
            code = norm_symbol(getattr(row, "ts_code", ""))
            lf = _live_quote_fields(code, live_map, etf_live) if has_live_market else {}
            etf_top.append({
                "code": code,
                "name": str(getattr(row, "name", "")),
                "price": round_num(getattr(row, "price_now", None), 3),
                "rps50": round_num(getattr(row, "RPS_50", None), 1),
                **lf,
            })

    # Non-blocking headlines so cockpit always responds in <60ms
    news_data = get_fast_news_cached_or_bg(limit=12)

    relay_temp = _resolve_relay_temperature(
        derived, ladder_stocks, ladder_date, live_snap, use_live, is_closing_snapshot=is_closing_snapshot
    )
    eff_phase_name = str(relay_temp.get("phase") or phase_name) if relay_temp else phase_name

    plain = _plain_market_read(
        up_ratio=up_ratio,
        vol_ratio=vol_ratio,
        phase_name=eff_phase_name,
        promo_12=promo_12,
        premium_med=premium_med,
        overlap=rotation.get("overlap_count"),
        relay_temp=relay_temp,
    )

    from api import auction_service as _auc_svc
    return sanitize({
        "session": session,
        "publication": pub,
        "auction_banner": _auc_svc.get_auction_banner_summary(),
        "thermometer": {
            "is_live": bool(use_live and not is_closing_snapshot),
            "is_auction": is_auction_snap,
            "is_closing_snapshot": is_closing_snapshot,
            "refresh_interval_sec": 30 if is_active_session else 0,
            "trade_date": _fmt_date(live_td) if use_live else pub["asof"],
            "quote_time": (live_snap.get("quote_time", "")[:19].replace("T", " ")) if use_live else pub["asof"],
            "up_count": up_count,
            "down_count": down_count,
            "up_ratio": up_ratio,
            "median_pct": breadth_med,
            "amount_yi": amount_yi,
            "vol_ratio_20d": vol_ratio,
            "limit_up": int(live_snap["summary"]["limit_up"]) if use_live else int(ladder.get("total_count") or len(ladder_stocks)),
            "limit_down": int(live_snap["summary"]["limit_down"]) if use_live else None,
            "broken": int(live_snap["summary"]["broken"]) if use_live else None,
            "max_height": int(live_snap["summary"]["high_board"]) if use_live else int(ladder.get("max_height") or 0),
            "promo_12": promo_12,
            "premium_median": premium_med,
            "phase": eff_phase_name,
            "relay_temp": relay_temp,
        },
        "plain_read": plain,
        "indices": indices,
        "short_term": {
            "date": _fmt_date(ladder.get("date")),
            "today_date": _fmt_date(live_td) if has_newer_live else "",
            "today_leaders": today_leaders,
            "today_hot_industries": [{"theme": k, "count": v} for k, v in today_ind_counter.most_common(8)],
            "total_limit_up": int(ladder.get("total_count") or len(ladder_stocks)),
            "max_height": int(ladder.get("max_height") or 0),
            "live_relay": live_relay,
            "top_leaders": top_leaders,
            "hot_limit_themes": [{"theme": k, "count": v} for k, v in theme_counter.most_common(8)],
            "theme_source": source_status_text(themes_payload),
        },
        "trend": {
            "rotation_date": _fmt_date(rotation.get("date")),
            "overlap_count": rotation.get("overlap_count"),
            "overlap_denominator": rotation.get("overlap_denominator") or 10,
            "rotation_verdict": (rotation.get("verdict") or {}).get("label") or "",
            "top_concepts": top_concepts,
            "industry_signal_date": _fmt_date(ind_sig.get("date")),
            "industry_hits_count": int(ind_sig.get("hits_count") or 0),
            "industry_picks": ind_picks,
            "rps_top": rps_top,
            "breakout_top": brk_top,
            "etf_top": etf_top,
        },
        "digest_brief": {
            "date": _fmt_date(digest_meta.get("date")),
            "title": digest_meta.get("title") or "每日收盘摘要",
            "excerpt": str(digest_meta.get("plain") or "")[:240],
        },
        "news": (news_data.get("items") or [])[:6],
        "watchlist_health": _evaluate_watchlist(watchlist_codes or [], live_map if has_live_market else None),
    })


def get_cockpit_header() -> dict[str, Any]:
    """Lightweight session + thermometer + auction_banner payload (~1.5KB) for portrait homepage."""
    session = _session_mode()
    pub = _publication_overview()
    df_sent = load_csv("data/market_sentiment.csv")
    derived = load_json("data/sentiment/derived.json", {})
    ladder = load_json("data/limit_ladder.json", {})
    live_snap = live_mod.read_file("market-live.json")
    live_td = norm_date((live_snap or {}).get("trade_date"))
    eod_td = norm_date(pub.get("asof_raw"))
    is_active_session = session["mode"] in ("intraday", "auction")
    has_newer_live = bool(live_snap and live_snap.get("summary") and live_td and (not eod_td or live_td > eod_td))
    use_live = bool(live_snap and live_snap.get("summary") and (is_active_session or has_newer_live))
    is_closing_snapshot = bool(use_live and not is_active_session)
    is_auction_snap = bool(use_live and (session["mode"] == "auction" or live_snap.get("is_auction")))

    up_count = down_count = None
    amount_yi = vol_ratio = up_ratio = avg20_amount_yi = None
    if not df_sent.empty:
        df_s = df_sent.sort_values("date")
        last = df_s.iloc[-1]
        up_count = int(last["up_count"])
        down_count = int(last["down_count"])
        amount_yi = round_num(last["total_amount_yi"], 2)
        tot = up_count + down_count
        up_ratio = round_num(up_count / tot * 100, 1) if tot > 0 else None
        prev20 = pd.to_numeric(df_s["total_amount_yi"].iloc[:-1].tail(20), errors="coerce").dropna()
        tail20 = pd.to_numeric(df_s["total_amount_yi"].tail(20), errors="coerce").dropna()
        if len(tail20) >= 5 and float(tail20.mean()) > 0:
            avg20_amount_yi = float(tail20.mean())
        if len(prev20) >= 5 and amount_yi is not None and float(prev20.mean()) > 0:
            vol_ratio = round_num(amount_yi / float(prev20.mean()), 2)
    breadth_med = round_num((derived.get("breadth") or {}).get("median_pct"), 2)
    if use_live:
        s = live_snap["summary"]
        up_count = int(s.get("up") or 0)
        down_count = int(s.get("down") or 0)
        amount_yi = round_num(s.get("amount_yi"), 2)
        tot = up_count + down_count
        up_ratio = round_num(up_count / tot * 100, 1) if tot > 0 else up_ratio
        if avg20_amount_yi and amount_yi is not None:
            vol_ratio = round_num(amount_yi / avg20_amount_yi, 2)
    ladder_stocks = ladder.get("stocks") or []
    ladder_date = norm_date(ladder.get("date"))
    relay_temp = _resolve_relay_temperature(
        derived, ladder_stocks, ladder_date, live_snap, use_live, is_closing_snapshot=is_closing_snapshot
    )
    phase_name = str((derived.get("phase") or {}).get("phase") or "")
    eff_phase_name = str(relay_temp.get("phase") or phase_name) if relay_temp else phase_name
    from api import auction_service as _auc_svc
    return {
        "session": session,
        "publication": pub,
        "auction_banner": _auc_svc.get_auction_banner_summary(),
        "thermometer": {
            "is_live": bool(use_live and not is_closing_snapshot),
            "is_auction": is_auction_snap,
            "is_closing_snapshot": is_closing_snapshot,
            "refresh_interval_sec": 30 if is_active_session else 0,
            "trade_date": _fmt_date(live_td) if use_live else pub["asof"],
            "quote_time": (live_snap.get("quote_time", "")[:19].replace("T", " ")) if use_live else pub["asof"],
            "up_count": up_count,
            "down_count": down_count,
            "up_ratio": up_ratio,
            "median_pct": breadth_med,
            "amount_yi": amount_yi,
            "vol_ratio_20d": vol_ratio,
            "limit_up": int(live_snap["summary"]["limit_up"]) if use_live else int(ladder.get("total_count") or len(ladder_stocks)),
            "limit_down": int(live_snap["summary"]["limit_down"]) if use_live else None,
            "broken": int(live_snap["summary"]["broken"]) if use_live else None,
            "max_height": int(live_snap["summary"]["high_board"]) if use_live else int(ladder.get("max_height") or 0),
            "phase": eff_phase_name,
            "relay_temp": relay_temp,
        },
    }


# ==================== 2. MARKET OVERVIEW (盘面与资金) ====================

_ETF_FLOW_SUMMARY_LOCK = threading.Lock()
_ETF_FLOW_SUMMARY_CACHE: tuple[tuple, dict[str, Any]] = ((), {})


def _get_etf_flow_summary() -> dict[str, Any]:
    """Compute latest-day ETF flow summary once per file revision (avoids 252ms Pandas work every 5s)."""
    global _ETF_FLOW_SUMMARY_CACHE
    from api import store as _store
    rev = (_store._resolve("data/observatory/etf_flows.json")[1], _store._resolve("data/trading_calendar.json")[1])
    with _ETF_FLOW_SUMMARY_LOCK:
        if _ETF_FLOW_SUMMARY_CACHE[0] == rev and _ETF_FLOW_SUMMARY_CACHE[1]:
            return _ETF_FLOW_SUMMARY_CACHE[1]
    etf_flows_raw = load_json("data/observatory/etf_flows.json", {})
    summary: dict[str, Any] = {"covered": 0, "total": 0, "net_flow_yi": None, "date": "", "note": "", "items": []}
    if isinstance(etf_flows_raw, dict) and etf_flows_raw.get("rows"):
        try:
            import etf_flows as etf_calc
            cal = load_json("data/trading_calendar.json", {})
            df_fl = etf_calc.daily_flows(
                etf_flows_raw["rows"],
                cal,
                etf_flows_raw.get("cutoff", ""),
                etf_flows_raw.get("splits") or [],
            )
            if not df_fl.empty:
                valid_df = df_fl[df_fl["flow_yi"].notna()]
                latest_date = str(valid_df["date"].max()) if not valid_df.empty else str(df_fl["date"].max())
                day_df = df_fl[df_fl["date"] == latest_date]
                pool_names = {
                    str(p.get("symbol") or ""): str(p.get("name") or "")
                    for p in (etf_flows_raw.get("pool") or [])
                    if isinstance(p, dict)
                }
                valid_flows = [round_num(v, 2) for v in day_df["flow_yi"].tolist() if round_num(v, 2) is not None]
                items = []
                for r in day_df.sort_values("flow_yi", ascending=False, na_position="last").itertuples(index=False):
                    sym = str(getattr(r, "symbol", ""))
                    items.append({
                        "code": sym,
                        "name": pool_names.get(sym) or str(getattr(r, "index", "")) or sym,
                        "group": str(getattr(r, "index", "")),
                        "flow_yi": round_num(getattr(r, "flow_yi", None), 2),
                        "share_chg_yi": round_num(getattr(r, "shares_yi", None), 2),
                    })
                summary = {
                    "date": _fmt_date(latest_date),
                    "covered": len(valid_flows),
                    "total": len(day_df),
                    "net_flow_yi": round(sum(valid_flows), 2) if valid_flows else None,
                    "note": f"已核对 {len(valid_flows)}/{len(day_df)} 只样本 ETF（缺失标的单独标示，不再整组置空）",
                    "items": items[:30],
                }
        except Exception:
            pass
    with _ETF_FLOW_SUMMARY_LOCK:
        _ETF_FLOW_SUMMARY_CACHE = (rev, summary)
    return summary


def get_market_overview(include_raw: bool = False) -> dict[str, Any]:
    df_sent = load_csv("data/market_sentiment.csv")
    df_idx = load_csv("data/index_history.csv")
    df_sector = load_csv("data/sector_hot.csv")
    derived = load_json("data/sentiment/derived.json", {})
    margin_df = load_csv("data/funding/margin_history.csv")
    live_snap = live_mod.read_file("market-live.json")

    sent_series = []
    if not df_sent.empty:
        df_s = df_sent.sort_values("date").tail(90).copy()
        df_s["up_ma5"] = df_s["up_count"].rolling(5, min_periods=1).mean()
        df_s["amt_ma20"] = df_s["total_amount_yi"].rolling(20, min_periods=1).mean()
        for r in df_s.itertuples(index=False):
            sent_series.append({
                "date": str(r.date),
                "up": int(r.up_count),
                "down": int(r.down_count),
                "up_ma5": round_num(r.up_ma5, 0),
                "amount_yi": round_num(r.total_amount_yi, 2),
                "amt_ma20": round_num(r.amt_ma20, 2),
            })

    style_series = []
    if not df_idx.empty:
        for r in df_idx.sort_values("date").tail(120).itertuples(index=False):
            style_series.append({
                "date": str(r.date),
                "zz1000": round_num(getattr(r, "zz1000", None), 2),
                "zz500": round_num(getattr(r, "zz500", None), 2),
                "spread": round_num(getattr(r, "spread", None), 2),
            })

    sector_hot = []
    if not df_sector.empty:
        for r in df_sector.head(20).itertuples(index=False):
            sector_hot.append({
                "industry": str(getattr(r, "industry", "")),
                "pct_chg": round_num(getattr(r, "pct_chg", None), 2),
                "amount_yi": round_num(getattr(r, "amount", None), 2),
                "stock_count": int(getattr(r, "ts_code", 0) or 0),
                "date": str(getattr(r, "date", "")),
            })

    margin_series = []
    if not margin_df.empty:
        for r in margin_df.sort_values("date").tail(90).itertuples(index=False):
            margin_series.append({
                "date": _fmt_date(getattr(r, "date", "")),
                "balance_yi": round_num(getattr(r, "balance_yi", None), 2),
            })

    # Memoized latest-day ETF flow summary (recomputes only when etf_flows.json changes)
    etf_flow_summary = _get_etf_flow_summary()

    ladder = load_json("data/limit_ladder.json", {})
    pub = _publication_overview()
    session = _session_mode()
    live_td = norm_date((live_snap or {}).get("trade_date"))
    eod_td = norm_date(pub.get("asof_raw"))
    is_active_session = session["mode"] in ("intraday", "auction")
    has_newer_live = bool(live_snap and live_snap.get("summary") and live_td and (not eod_td or live_td > eod_td))
    use_live = bool(live_snap and live_snap.get("summary") and (is_active_session or has_newer_live))
    is_closing_snapshot = bool(use_live and not is_active_session)

    if has_newer_live and isinstance(live_snap, dict):
        s_live = live_snap.get("summary") or {}
        live_date_fmt = _fmt_date(live_td)
        if not sent_series or str(sent_series[-1].get("date") or "") < live_date_fmt:
            recent_ups = [int(x["up"]) for x in sent_series[-4:]] + [int(s_live.get("up") or 0)]
            recent_amts = [float(x["amount_yi"] or 0) for x in sent_series[-19:]] + [float(s_live.get("amount_yi") or 0)]
            sent_series.append({
                "date": live_date_fmt,
                "up": int(s_live.get("up") or 0),
                "down": int(s_live.get("down") or 0),
                "up_ma5": round_num(sum(recent_ups) / len(recent_ups), 0),
                "amount_yi": round_num(s_live.get("amount_yi"), 2),
                "amt_ma20": round_num(sum(recent_amts) / len(recent_amts), 2),
                "is_snapshot": True,
            })

    relay_temp = _resolve_relay_temperature(
        derived,
        ladder.get("stocks") or [],
        norm_date(ladder.get("date")),
        live_snap,
        use_live,
        is_closing_snapshot=is_closing_snapshot,
    )

    from api import auction_service as _auc_svc
    payload: dict[str, Any] = {
        "session": session,
        "publication": pub,
        "auction_banner": _auc_svc.get_auction_banner_summary(),
        "derived": derived,
        "relay_temperature": relay_temp,
        "sentiment_series": sent_series,
        "style_series": style_series,
        "sector_hot": sector_hot,
        "margin_series": margin_series,
        "etf_flows": etf_flow_summary,
    }
    if include_raw:
        payload["live"] = live_snap if live_snap else None
        payload["futures_basis"] = load_json("data/observatory/futures.json", {})
        payload["etf_turnover"] = load_json("data/observatory/etf.json", {})
    return payload


# ==================== 3. THEMES & INDUSTRY SIGNALS (主线与行业) ====================

_THEME_SPLIT_RE = re.compile(r"[+＋、,，/]+")


def _split_theme_tags(raw: str) -> list[str]:
    parts = [p.strip() for p in _THEME_SPLIT_RE.split(str(raw or "")) if p.strip()]
    return parts or ["其他"]


def _cluster_limit_theme_records(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Cluster composite limit-up theme strings (e.g. '人形机器人+空心杯电机') into primary themes."""
    tag_freq: dict[str, int] = {}
    parsed: list[tuple[dict[str, Any], list[str]]] = []
    for rec in records:
        tags = _split_theme_tags(rec.get("full_theme") or rec.get("industry") or "其他")
        parsed.append((rec, tags))
        for t in set(tags):
            tag_freq[t] = tag_freq.get(t, 0) + 1

    # Canonical multi-stock themes (2..10 chars appearing in >=2 stocks)
    hot_themes = sorted(
        [t for t, c in tag_freq.items() if c >= 2 and 2 <= len(t) <= 12 and t != "其他"],
        key=lambda t: (-len(t), -tag_freq[t]),
    )

    def _pick_primary(tags: list[str]) -> str:
        first = tags[0]
        if tag_freq.get(first, 0) >= 2:
            return first
        # 1) Substring match on primary tag (e.g. '人形机器人丝杠' -> '人形机器人', '参股...(JEPA概念)' -> 'JEPA')
        for ht in hot_themes:
            if ht in first:
                return ht
        # 2) Secondary tag matches a multi-stock hot theme
        sec_hits = [t for t in tags[1:] if tag_freq.get(t, 0) >= 2]
        if sec_hits:
            sec_hits.sort(key=lambda t: (-tag_freq[t], -len(t)))
            return sec_hits[0]
        for t in tags[1:]:
            for ht in hot_themes:
                if ht in t:
                    return ht
        return first

    theme_groups: dict[str, list[dict[str, Any]]] = {}
    for rec, tags in parsed:
        primary = _pick_primary(tags) or "其他"
        theme_groups.setdefault(primary, []).append(rec)

    rows: list[dict[str, Any]] = []
    for t_name, members in theme_groups.items():
        members.sort(key=lambda x: (-x["limit_times"], x["first_time"]))
        tier_counts: dict[int, int] = {}
        for m in members:
            h = int(m["limit_times"])
            tier_counts[h] = tier_counts.get(h, 0) + 1
        tier_summary = " · ".join(f"{h}板×{tier_counts[h]}" for h in sorted(tier_counts.keys(), reverse=True))
        rows.append({
            "theme": t_name,
            "count": len(members),
            "max_height": max(m["limit_times"] for m in members),
            "tier_summary": tier_summary,
            "leader": members[0],
            "members": members,
        })
    rows.sort(key=lambda x: (-x["count"], -x["max_height"], x["theme"]))
    return rows


def get_themes_hub() -> dict[str, Any]:
    rotation = load_json("data/sector_rotation/analysis.json", {})
    ladder = load_json("data/limit_ladder.json", {})
    themes_payload = load_json("data/limit_themes.json", {})
    ind_sig = load_json("data/industry_signal/signal.json", {})
    ind_hits = load_json("data/industry_signal/history_hits.json", {})

    # Merged limit-up theme attribution table (enriched with live intraday quotes when newer)
    ladder_date = norm_date(ladder.get("date"))
    live_snap = live_mod.read_file("market-live.json")
    live_relay, live_map = _build_live_relay_summary(ladder.get("stocks") or [], ladder_date, live_snap)
    raw_records: list[dict[str, Any]] = []
    for row in ladder.get("stocks") or []:
        code = norm_symbol(row.get("code", ""))
        lt = int(row.get("limit_times") or 1)
        attr = attribution_for(code, ladder_date, themes_payload)
        raw_theme = (attr or {}).get("theme") or row.get("industry") or "其他"
        live_info = _live_relay_tag(lt, live_map.get(code)) if live_relay else {}
        raw_records.append({
            "code": code,
            "name": row.get("name", ""),
            "industry": row.get("industry", ""),
            "full_theme": raw_theme,
            "limit_times": lt,
            "first_time": str(row.get("first_time") or ""),
            "reason": (attr or {}).get("reason") or row.get("reason") or "",
            **live_info,
        })

    limit_theme_rows = _cluster_limit_theme_records(raw_records)

    # Industry signal rows (all 124 SW L2 industries for scatter plot + table)
    ind_rows = []
    thresholds = ind_sig.get("thresholds") or {"mv_pct_max": 30.0, "amt_pct_min": 80.0}
    mv_max = float(thresholds.get("mv_pct_max", 30.0))
    amt_min = float(thresholds.get("amt_pct_min", 80.0))
    for r in ind_sig.get("rows") or ind_sig.get("industries") or []:
        mv_p = round_num(r.get("mv_pct"), 1)
        amt_p = round_num(r.get("amt_pct"), 1)
        is_hit = bool(mv_p is not None and amt_p is not None and mv_p < mv_max and amt_p > amt_min)
        ind_rows.append({
            "code": str(r.get("code") or ""),
            "name": str(r.get("name") or ""),
            "l1_name": str(r.get("l1_name") or ""),
            "mv_share": round_num(r.get("mv_share"), 2),
            "mv_pct": mv_p,
            "amt_share": round_num(r.get("amt_share"), 2),
            "amt_pct": amt_p,
            "pct_chg": round_num(r.get("pct_chg"), 2),
            "amount_yi": round_num(r.get("amount_yi"), 2),
            "float_mv_yi": round_num(r.get("float_mv_yi"), 1),
            "is_hit": is_hit,
        })

    themes_date = _fmt_date(rotation.get("date")) or _fmt_date(ladder.get("date")) or _fmt_date(ind_sig.get("date"))
    return sanitize({
        "trade_date": themes_date,
        "asof": themes_date,
        "rotation": {
            "date": _fmt_date(rotation.get("date")),
            "prev_label": rotation.get("prev_label") or "",
            "overlap_count": rotation.get("overlap_count"),
            "overlap_denominator": rotation.get("overlap_denominator") or 10,
            "top_median_pct": round_num(rotation.get("top_median_pct"), 2),
            "universe_median_pct": round_num(rotation.get("universe_median_pct"), 2),
            "verdict": rotation.get("verdict") or {},
            "top": [
                {
                    "rank": int(r.get("rank") or i + 1),
                    "code": str(r.get("code") or ""),
                    "name": str(r.get("name") or ""),
                    "pct_chg": round_num(r.get("pct_chg"), 2),
                    "pct_5d": round_num(r.get("pct_5d"), 2),
                    "pct_10d": round_num(r.get("pct_10d"), 2),
                    "pct_20d": round_num(r.get("pct_20d"), 2),
                    "pct_60d": round_num(r.get("pct_60d"), 2),
                    "streak": int(r.get("streak") or 1),
                }
                for i, r in enumerate(rotation.get("top") or [])
            ],
        },
        "limit_themes": {
            "date": _fmt_date(ladder.get("date")),
            "source_status": source_status_text(themes_payload),
            "total_stocks": len(ladder.get("stocks") or []),
            "groups": limit_theme_rows,
        },
        "industry_signal": {
            "status": ind_sig.get("status"),
            "date": _fmt_date(ind_sig.get("date")),
            "industry_count": ind_sig.get("industry_count"),
            "mv_window": ind_sig.get("mv_window"),
            "amt_window": ind_sig.get("amt_window"),
            "thresholds": thresholds,
            "hits_count": int(ind_sig.get("hits_count") or 0),
            "picks": ind_sig.get("picks") or [],
            "rows": ind_rows,
            "history_summary": ind_hits.get("summary") or ind_hits.get("horizons") or {},
            "history_recent": (ind_hits.get("records") or ind_hits.get("hits") or [])[-30:],
        },
    })


# ==================== 4. STOCKS HUB & STOCK DETAIL (选股与诊股) ====================

def get_stocks_hub() -> dict[str, Any]:
    ladder = load_json("data/limit_ladder.json", {})
    themes_payload = load_json("data/limit_themes.json", {})
    df_strong = load_csv("data/strong_stocks.csv")
    df_brk = load_csv("data/breakout_stocks.csv")
    df_etf = load_csv("data/strong_etfs.csv")
    abn_mon = load_json("data/speculation/abnormal_monitor.json", {})
    evening = load_json("data/evening_plan/latest.json", {})

    # 1. Limit-up ladder grouped by height (enriched with today's live intraday quotes when newer!)
    ladder_date = norm_date(ladder.get("date"))
    live_snap = live_mod.read_file("market-live.json")
    live_relay, live_map = _build_live_relay_summary(ladder.get("stocks") or [], ladder_date, live_snap)
    tiers: dict[int, list[dict]] = {}
    for row in ladder.get("stocks") or []:
        code = norm_symbol(row.get("code", ""))
        lt = int(row.get("limit_times") or 1)
        attr = attribution_for(code, ladder_date, themes_payload)
        live_info = _live_relay_tag(lt, live_map.get(code)) if live_relay else {}
        tiers.setdefault(lt, []).append({
            "code": code,
            "name": row.get("name", ""),
            "industry": row.get("industry", ""),
            "limit_times": lt,
            "first_time": str(row.get("first_time") or ""),
            "theme": (attr or {}).get("theme") or "",
            "reason": (attr or {}).get("reason") or row.get("reason") or "",
            **live_info,
        })
    ladder_tiers = [
        {"height": h, "count": len(items), "stocks": sorted(items, key=lambda x: (-(1 if x.get("live_status") == "U" else 0), -(x.get("live_pct") if x.get("live_pct") is not None else -999), x["first_time"]))}
        for h, items in sorted(tiers.items(), reverse=True)
    ]

    # 2. RPS Strong Stocks (strictly formatted numbers + live intraday quotes when active)
    has_live = bool(live_relay)
    rps_rows = []
    if not df_strong.empty:
        for r in df_strong.sort_values("RPS_50", ascending=False).head(150).itertuples(index=False):
            code = norm_symbol(getattr(r, "ts_code", ""))
            chg = round_num(getattr(r, "rps_50_chg", None), 1)
            lf = _live_quote_fields(code, live_map) if has_live else {}
            rps_rows.append({
                "code": code,
                "name": str(getattr(r, "name", "")),
                "industry": str(getattr(r, "细分行业", "")),
                "price": round_num(getattr(r, "price_now", None), 2),
                "rps50": round_num(getattr(r, "RPS_50", None), 1),
                "rps50_chg": None if chg == 999 else chg,
                "is_new": chg == 999,
                "rps120": round_num(getattr(r, "RPS_120", None), 1),
                "rps250": round_num(getattr(r, "RPS_250", None), 1),
                "streak": int(getattr(r, "连续天数", 1) or 1),
                "pe_ttm": round_num(getattr(r, "pe_ttm", None), 1),
                "mv_yi": round_num(getattr(r, "mv_亿", None), 1),
                "turnover": round_num(getattr(r, "turnover_rate", None), 2),
                "first_seen": str(getattr(r, "初次入选", "")),
                "date": str(getattr(r, "更新日期", "")),
                **lf,
            })

    # 3. Breakout Stocks
    brk_rows = []
    if not df_brk.empty:
        for r in df_brk.sort_values("pct_chg", ascending=False).head(150).itertuples(index=False):
            code = norm_symbol(getattr(r, "ts_code", ""))
            lf = _live_quote_fields(code, live_map) if has_live else {}
            brk_rows.append({
                "code": code,
                "name": str(getattr(r, "name", "")),
                "industry": str(getattr(r, "industry", "")),
                "level": str(getattr(r, "level", "")).replace("🔥", "").strip(),
                "close": round_num(getattr(r, "close", None), 2),
                "pct_chg": round_num(getattr(r, "pct_chg", None), 2),
                "vol_ratio": round_num(getattr(r, "vol_ratio", None), 2),
                "turnover": round_num(getattr(r, "turnover_rate", None), 2),
                "mv_yi": round_num(getattr(r, "mv_亿", None), 1),
                "pe_ttm": round_num(getattr(r, "pe_ttm", None), 1),
                "date": str(getattr(r, "update_date", "")),
                **lf,
            })

    # 4. Strong ETFs (batch live quote top 60 when intraday active)
    etf_rows = []
    if not df_etf.empty:
        etf_df = df_etf.sort_values("RPS_50", ascending=False).head(100)
        etf_live = fetch_batch_quotes([norm_symbol(c) for c in etf_df["ts_code"].head(60).tolist()]) if has_live else {}
        for r in etf_df.itertuples(index=False):
            code = norm_symbol(getattr(r, "ts_code", ""))
            chg = round_num(getattr(r, "rps_50_chg", None), 1)
            lf = _live_quote_fields(code, live_map, etf_live) if has_live else {}
            etf_rows.append({
                "code": code,
                "name": str(getattr(r, "name", "")),
                "price": round_num(getattr(r, "price_now", None), 3),
                "rps50": round_num(getattr(r, "RPS_50", None), 1),
                "rps50_chg": None if chg == 999 else chg,
                "is_new": chg == 999,
                "rps120": round_num(getattr(r, "RPS_120", None), 1),
                "rps250": round_num(getattr(r, "RPS_250", None), 1),
                "date": str(getattr(r, "更新日期", "")),
                **lf,
            })

    # 5. Evening plan pools (unified strategy pools with full selection evidence + next-day live tracking)
    evening_date_raw = norm_date(evening.get("date"))
    evening_date_disp = str(evening.get("date_display") or _fmt_date(evening_date_raw))
    live_td_pool = norm_date((live_snap or {}).get("trade_date"))
    pool_has_live = bool(live_map and live_td_pool and (not evening_date_raw or live_td_pool > evening_date_raw))
    pool_live_qt = str((live_snap or {}).get("quote_time") or "")[:19].replace("T", " ")

    strategy_pools = []
    for pkey, pool in (evening.get("pools") or {}).items():
        raw_items = pool.get("items") or []
        items = []
        live_pcts: list[float] = []
        live_up = live_down = live_zt = live_broken = live_big_loss = 0
        for it in raw_items[:200]:
            code = norm_symbol(it.get("code") or it.get("ts_code") or "")
            lf = _live_quote_fields(code, live_map) if pool_has_live else {}
            lr = live_map.get(code) if pool_has_live else None
            live_status = str((lr or {}).get("limit_status") or "").upper()
            lp = lf.get("live_pct")
            live_tag = ""
            live_tone = "neutral"
            if pool_has_live and lp is not None:
                live_pcts.append(float(lp))
                if lp > 0:
                    live_up += 1
                elif lp < 0:
                    live_down += 1
                if live_status == "U":
                    live_zt += 1
                    is_prev_zt = (it.get("limit_times") is not None and int(it.get("limit_times") or 0) >= 1)
                    live_tag, live_tone = ("涨停晋级" if is_prev_zt else "今日涨停"), "hot"
                elif live_status == "Z":
                    live_broken += 1
                    live_tag, live_tone = "盘中炸板", "warn"
                elif live_status == "D":
                    live_big_loss += 1
                    live_tag, live_tone = "跌停核按钮", "down"
                elif lp <= -5.0:
                    live_big_loss += 1
                    live_tag, live_tone = "大面掉队", "down"
                elif lp >= 5.0:
                    live_tag, live_tone = "强势承接", "up"

            tags = [str(t).strip() for t in (it.get("tags") or []) if str(t).strip()]
            risks = [str(r).strip() for r in (it.get("risks") or []) if str(r).strip()]
            note_fallback = (
                str(it.get("pattern") or it.get("pattern_type") or it.get("support_anchor") or it.get("reason") or it.get("note") or "")
                or (" · ".join(tags[:2]) if tags else "")
            )
            items.append({
                **lf,
                "code": code,
                "name": str(it.get("name") or ""),
                "industry": str(it.get("industry") or ""),
                "close": round_num(it.get("close") or it.get("price"), 2),
                "pct_chg": round_num(it.get("pct_chg"), 2),
                "turnover": round_num(it.get("turnover_rate") or it.get("turnover"), 2),
                "first_time": str(it.get("first_time") or ""),
                "limit_times": int(it.get("limit_times")) if it.get("limit_times") is not None else None,
                "max_boards": int(it.get("max_boards")) if it.get("max_boards") is not None else None,
                "last_zt_date": str(it.get("last_zt_date") or ""),
                "zbc": int(it.get("zbc")) if it.get("zbc") is not None else None,
                "seal_yi": round_num(it.get("seal_yi"), 2),
                "circ_mv_yi": round_num(it.get("circ_mv_yi"), 1),
                "ma6": round_num(it.get("ma6"), 2),
                "ma12": round_num(it.get("ma12"), 2),
                "dist_ma6_pct": round_num(it.get("dist_ma6_pct"), 2),
                "dist_ma12_pct": round_num(it.get("dist_ma12_pct"), 2),
                "support_anchor": str(it.get("support_anchor") or ""),
                "pattern": str(it.get("pattern") or it.get("pattern_type") or ""),
                "trend_anchor_count": int(it.get("trend_anchor_count")) if it.get("trend_anchor_count") is not None else None,
                "trend_anchors": str(it.get("trend_anchors") or ""),
                "sector_zt_count": int(it.get("sector_zt_count")) if it.get("sector_zt_count") is not None else None,
                "tags": tags,
                "risks": risks,
                "note": note_fallback,
                "live_status": live_status,
                "live_tag": live_tag,
                "live_tone": live_tone,
            })

        live_pcts.sort()
        live_summary = None
        if pool_has_live and live_pcts:
            live_summary = {
                "is_live": True,
                "trade_date": _fmt_date(live_td_pool),
                "quote_time": pool_live_qt,
                "tracked": len(live_pcts),
                "up": live_up,
                "down": live_down,
                "up_ratio": round(100.0 * live_up / len(live_pcts), 1),
                "limit_up": live_zt,
                "broken": live_broken,
                "big_loss": live_big_loss,
                "median_pct": round(live_pcts[len(live_pcts) // 2], 2),
            }

        strategy_pools.append({
            "key": pkey,
            "title": str(pool.get("title") or pkey),
            "date": evening_date_disp,
            "date_raw": evening_date_raw,
            "note": str(pool.get("methodology_note") or ""),
            "next_day_anchor": str(pool.get("next_day_anchor") or ""),
            "count": int(pool.get("count") or len(raw_items)),
            "shown_count": len(items),
            "live_summary": live_summary,
            "items": items,
        })

    # 6. Full-market severe abnormal fluctuation monitor (with full-market live / fast-close recalculation!)
    session = _session_mode()
    is_active_session = session["mode"] in ("intraday", "auction")
    abn_date_raw = norm_date(abn_mon.get("date_raw") or abn_mon.get("date"))
    live_td = norm_date((live_snap or {}).get("trade_date"))
    live_qt = str((live_snap or {}).get("quote_time") or "")[:19].replace("T", " ")
    has_newer_abn_live = bool(live_td and (not abn_date_raw or live_td > abn_date_raw) and live_map)
    is_abn_closing = bool(has_newer_abn_live and not is_active_session)
    is_abn_live = bool(has_newer_abn_live and is_active_session)

    abn_overlay = None
    if has_newer_abn_live:
        try:
            import abnormal_scanner
            abn_overlay = abnormal_scanner.overlay_live_scan(live_snap, is_closing=is_abn_closing)
        except Exception:
            abn_overlay = None

    def _enrich_abn_list(rows: list[dict], live_recalc: bool = False, *, overlay_mode: bool = False) -> list[dict]:
        out = []
        for it in rows or []:
            if not isinstance(it, dict):
                continue
            code = norm_symbol(it.get("code") or "")
            lf = _live_quote_fields(code, live_map) if (has_newer_abn_live or has_live) else {}
            item = {k: v for k, v in it.items() if k != "calc_meta"}
            item.update(lf)
            if overlay_mode:
                if item.get("room_pct") is not None:
                    item["live_room_pct"] = item["room_pct"]
                if "triggered_today" in item:
                    item["triggered_live"] = bool(item.get("triggered_today"))
            elif live_recalc and lf.get("live_pct") is not None and item.get("trigger_pct") is not None:
                item["live_room_pct"] = round(float(item["trigger_pct"]) - float(lf["live_pct"]), 2)
                item["triggered_live"] = bool(
                    lf.get("live_price") is not None
                    and item.get("trigger_price") is not None
                    and float(lf["live_price"]) >= float(item["trigger_price"]) - 1e-6
                )
            out.append(item)
        if live_recalc and not overlay_mode:
            out.sort(key=lambda x: (x.get("live_room_pct") if x.get("live_room_pct") is not None else x.get("room_pct", 999)))
        return out

    if abn_overlay:
        live_today_watch = _enrich_abn_list(abn_overlay.get("today_watch") or [], overlay_mode=True)
        eod_tomorrow_watch = _enrich_abn_list(abn_overlay.get("tomorrow_watch") or [], overlay_mode=True)
        hot_dev_rows = _enrich_abn_list(abn_overlay.get("hot_deviations") or [], overlay_mode=True)
        recent_trig_rows = _enrich_abn_list(abn_overlay.get("recent_triggers") or [], overlay_mode=True)
        abn_disp_date = abn_overlay.get("date") or _fmt_date(live_td)
        abn_base_eod = abn_overlay.get("base_eod_date") or _fmt_date(abn_mon.get("date"))
        abn_data_source = abn_overlay.get("data_source") or ("fast_close" if is_abn_closing else "live_recalc")
        abn_rules_note = abn_overlay.get("rules_note") or abn_mon.get("rules_note") or ""
        abn_effective_live = is_abn_live
        abn_effective_closing = is_abn_closing
    else:
        # Fallback when local abn_market_cache.csv.gz is unavailable: preserve honest archive date
        if has_newer_abn_live:
            live_today_watch = _enrich_abn_list(abn_mon.get("tomorrow_watch") or [], live_recalc=True)
            eod_tomorrow_watch = []
        else:
            live_today_watch = _enrich_abn_list(abn_mon.get("today_watch") or [], live_recalc=False)
            eod_tomorrow_watch = _enrich_abn_list(abn_mon.get("tomorrow_watch") or [], live_recalc=False)
        hot_dev_rows = _enrich_abn_list(abn_mon.get("hot_deviations") or [], live_recalc=False)
        recent_trig_rows = _enrich_abn_list(abn_mon.get("recent_triggers") or [], live_recalc=False)
        abn_disp_date = _fmt_date(abn_mon.get("date"))
        abn_base_eod = _fmt_date(abn_mon.get("date"))
        abn_data_source = "eod_archive"
        abn_rules_note = abn_mon.get("rules_note") or ""
        abn_effective_live = False
        abn_effective_closing = False

    stocks_date = _fmt_date(ladder.get("date")) or abn_disp_date
    return sanitize({
        "trade_date": stocks_date,
        "asof": stocks_date,
        "ladder": {
            "date": _fmt_date(ladder.get("date")),
            "total_count": int(ladder.get("total_count") or 0),
            "max_height": int(ladder.get("max_height") or 0),
            "live_relay": live_relay,
            "tiers": ladder_tiers,
        },
        "rps": rps_rows,
        "breakout": brk_rows,
        "etfs": etf_rows,
        "strategy_pools": strategy_pools,
        "abnormal": {
            "date": abn_disp_date,
            "base_eod_date": abn_base_eod,
            "is_live": abn_effective_live,
            "is_closing_snapshot": abn_effective_closing,
            "data_source": abn_data_source,
            "quote_time": live_qt if abn_overlay else "",
            "rules_note": abn_rules_note,
            "counts": {
                "tomorrow_watch": len(eod_tomorrow_watch),
                "today_watch": len(live_today_watch),
                "hot_deviations": len(hot_dev_rows),
                "recent_triggers": len(recent_trig_rows),
            },
            "tomorrow_watch": eod_tomorrow_watch,
            "today_watch": live_today_watch,
            "hot_deviations": hot_dev_rows,
            "recent_triggers": recent_trig_rows,
            "items": live_today_watch or eod_tomorrow_watch,
        },
    })


def get_stock_detail(symbol: str, period: str = "day", with_tech: bool = True) -> dict[str, Any]:
    """Complete Stock Drawer & Tech Analysis payload for any A-share/ETF/HK/US symbol.
    Also resolves Chinese names, pinyin initials (e.g. 'kly' -> 凯莱英), and full pinyin.
    """
    raw = str(symbol or "").strip()
    code = norm_symbol(raw)
    stocks, hits = get_indexes()
    local_info = next((s for s in stocks if s["code"] == code or s["short"] == raw.upper()), None)

    def _resolve_via_search(q: str):
        from api import store as _store
        for cand in _store.search_universe(q, limit=8):
            if cand.get("kind") in ("stock", "etf", "index", "bond") and cand.get("code"):
                c = cand["code"]
                info = next((s for s in stocks if s["code"] == c), None)
                return c, info
        return None, None

    # Chinese query -> resolve immediately to A-share/ETF code
    if not local_info and any("\u4e00" <= ch <= "\u9fff" for ch in raw):
        rc, rinfo = _resolve_via_search(raw)
        if rc:
            code, local_info = rc, rinfo

    # Fetch live quote and K-line in parallel when symbol is already resolved (~40-50% latency cut)
    target_sym = code or raw
    if local_info or not raw or raw.isdigit():
        with ThreadPoolExecutor(max_workers=2) as pool:
            f_q = pool.submit(fetch_live_quote, target_sym)
            f_k = pool.submit(fetch_kline_and_tech, target_sym, period, 280, with_tech)
            live_q = f_q.result()
            kline = f_k.result()
    else:
        live_q = fetch_live_quote(target_sym)
        if live_q.get("status") != "ok":
            rc, rinfo = _resolve_via_search(raw)
            if rc:
                code, local_info = rc, rinfo
                with ThreadPoolExecutor(max_workers=2) as pool:
                    f_q = pool.submit(fetch_live_quote, code)
                    f_k = pool.submit(fetch_kline_and_tech, code, period, 280, with_tech)
                    live_q = f_q.result()
                    kline = f_k.result()
            else:
                kline = fetch_kline_and_tech(target_sym, period=period, count=280, with_tech=with_tech)
        else:
            kline = fetch_kline_and_tech(target_sym, period=period, count=280, with_tech=with_tech)

    hit = hits.get(code) or {"badges": [], "themes": [], "reasons": [], "pools": []}

    return {
        "code": code or raw,
        "name": (live_q.get("name") if live_q.get("status") == "ok" else None) or (local_info["name"] if local_info else raw),
        "industry": local_info["industry"] if local_info else "",
        "quote": live_q,
        "local_snapshot": local_info,
        "hits": hit,
        "kline": kline,
    }


# ==================== 5. REVIEW HUB (盘后复盘台) ====================

def get_review_hub(digest_date: str | None = None) -> dict[str, Any]:
    digest_meta = load_json("data/digest/latest.json", {})
    hist_dir = ROOT / "data" / "digest" / "history"
    history_dates = sorted(
        [p.stem for p in hist_dir.glob("*.md") if p.stem.isdigit()],
        reverse=True,
    )[:30] if hist_dir.is_dir() else []

    if digest_date and digest_date.isdigit() and (hist_dir / f"{digest_date}.md").is_file():
        digest_md = load_text(f"data/digest/history/{digest_date}.md")
        shown_date = _fmt_date(digest_date)
    else:
        digest_md = load_text("data/digest/latest.md")
        shown_date = _fmt_date(digest_meta.get("date"))

    evening = load_json("data/evening_plan/latest.json", {})
    scorecard = load_json("data/scorecard/performance.json", {})

    # Review template questions
    from review_template import DEFAULT_TEMPLATE
    quiz_questions = [
        {
            "id": q["id"],
            "section": q.get("section") or "",
            "prompt": q.get("prompt") or "",
            "options": q.get("options") or [],
            "type": q.get("type") or "single",
            "ai_checkable": bool(q.get("ai_checkable")),
        }
        for q in DEFAULT_TEMPLATE
        if isinstance(q, dict)
    ]

    review_date = _fmt_date(shown_date) or _fmt_date(evening.get("date"))
    return sanitize({
        "trade_date": review_date,
        "asof": review_date,
        "digest": {
            "date": shown_date,
            "title": digest_meta.get("title") or "每日收盘摘要",
            "markdown": digest_md,
            "missing": digest_meta.get("missing") or [],
            "history_dates": history_dates,
        },
        "evening_plan": {
            "date": _fmt_date(evening.get("date")),
            "total_candidates": evening.get("total_candidates"),
            "cycle_and_laws": evening.get("cycle_and_laws") or {},
            "pools": evening.get("pools") or {},
            "disclaimer": evening.get("disclaimer") or "",
        },
        "scorecard": scorecard,
        "quiz_template": quiz_questions,
    })


# ==================== 6. EXTENDED TOOLBOX (扩展工具箱) ====================

def get_toolbox_data(section: str, params: dict[str, str]) -> dict[str, Any]:
    if section == "news":
        q = str(params.get("q") or "").strip()
        if q:
            from api.resilient_feeds import get_fast_news_cached_or_bg, search_news_smart
            if params.get("force") == "1":
                get_fast_news(force=True, limit=50)
            else:
                get_fast_news_cached_or_bg(limit=20)
            res = search_news_smart(q, limit=80)
            return sanitize({
                "status": "ok",
                "query": q,
                "archive_count": res.get("archive_count", 0),
                "updated_at": res.get("updated_at", ""),
                "items": res.get("items", []),
                "note": f"已检索近 7 日共 {res.get('archive_count', 0)} 条快讯归档，命中 {len(res.get('items', []))} 条与「{q}」相关条目。",
            })
        return sanitize(get_fast_news(force=params.get("force") == "1", limit=50))
    if section == "global":
        return sanitize(get_global_assets(force=params.get("force") == "1"))
    if section == "erp":
        return sanitize(get_erp_history(index_code=params.get("index", "000300"), force=params.get("force") == "1"))
    if section == "funding":
        margin_df = load_csv("data/funding/margin_history.csv")
        margin_series = []
        if not margin_df.empty:
            for r in margin_df.sort_values("date").tail(90).itertuples(index=False):
                margin_series.append({
                    "date": _fmt_date(getattr(r, "date", "")),
                    "balance_yi": round_num(getattr(r, "balance_yi", None), 2),
                })
        return {
            "margin_series": margin_series,
            "etf_flows": _get_etf_flow_summary(),
        }
    if section == "convertible":
        raw = load_json("data/convertible.json", {})
        mkt = raw.get("market") or {}
        classes = {}
        for k, bucket in (raw.get("classes") or {}).items():
            rows = bucket.get("rows") if isinstance(bucket, dict) else bucket
            if isinstance(rows, list):
                classes[k] = [
                    {
                        "code": str(r.get("bond_code") or r.get("code") or ""),
                        "name": str(r.get("bond_name") or r.get("name") or ""),
                        "stock_code": norm_symbol(r.get("stock_code") or ""),
                        "stock_name": str(r.get("stock_name") or ""),
                        "price": round_num(r.get("close") or r.get("price"), 2),
                        "pct_chg": round_num(r.get("pct_chg"), 2),
                        "stock_pct": round_num(r.get("stock_pct"), 2),
                        "premium_pct": round_num(r.get("premium_pct") or r.get("premium"), 2),
                        "double_low": round_num(r.get("double_low"), 2),
                        "amount_yi": round_num(r.get("amount_yi"), 2),
                        "class": k,
                    }
                    for r in rows[:80]
                ]
        out_cb: dict[str, Any] = {
            "date": _fmt_date(raw.get("date")),
            "source": raw.get("source") or "",
            "market": {
                "total": mkt.get("total"),
                "up": mkt.get("up"),
                "down": mkt.get("down"),
                "median_pct": round_num(mkt.get("median_pct"), 2),
                "avg_double_low": round_num(mkt.get("avg_double_low"), 2),
                "avg_premium": round_num(mkt.get("avg_premium"), 2),
                "amount_yi": round_num(mkt.get("amount_yi"), 2),
                "liquid": mkt.get("liquid"),
            },
            "classes": classes,
            "notes": raw.get("notes") or [],
        }
        if params.get("include") == "patterns":
            out_cb["patterns"] = raw.get("patterns") or {}
        return out_cb
    if section == "gurus":
        from config_gurus import GURUS
        out = []
        gdir = ROOT / "data" / "gurus"
        for gid, meta in GURUS.items():
            rows = []
            csv_p = gdir / f"{gid}.csv"
            json_p = gdir / f"{gid}.json"
            if json_p.is_file():
                d = load_json(f"data/gurus/{gid}.json", {})
                rows = d.get("holdings") or d.get("rows") or (d if isinstance(d, list) else [])
            elif csv_p.is_file():
                df = load_csv(f"data/gurus/{gid}.csv")
                if not df.empty:
                    rows = df.head(25).to_dict(orient="records")
            out.append({
                "id": gid,
                "name": meta["name"],
                "company": meta["company"],
                "style": meta["style"],
                "source_url": meta["source_url"],
                "holdings": rows[:25],
            })
        return sanitize({"gurus": out})
    if section == "speculation":
        return sanitize(load_json("data/speculation_data.json", {}))
    return {"error": "unknown section"}
