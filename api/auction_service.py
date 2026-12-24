"""Call-Auction Cockpit (09:25 集合竞价台) domain service.

Provides 5 structured perspectives on the frozen 09:25 call-auction snapshot,
paired with 1-year rolling historical auction archive & live intraday comparison
after 09:30 (竞价 vs 现价对照).
"""
from __future__ import annotations

from collections import OrderedDict
import datetime as dt
import gzip
import json
from pathlib import Path
import threading
from typing import Any

from api import services, store
from data_freshness import norm_date
from ladder_themes import attribution_for
from quantplay.server import intraday_data as live_mod
from update_schedule import beijing_now

CST = dt.timezone(dt.timedelta(hours=8))
_AUC_LOCK = threading.Lock()
_SUMMARY_INDEX_CACHE: tuple[str, tuple[int, int] | None, dict[str, dict[str, Any]]] = ("", None, {})
_FROZEN_SNAP_CACHE: OrderedDict[tuple[str, tuple[int, int]], dict[str, Any]] = OrderedDict()
_PREV_AMT_CACHE: tuple[tuple[int, int] | None, dict[str, float]] = (None, {})


def _fmt_date(raw: Any) -> str:
    d = norm_date(raw)
    return f"{d[:4]}-{d[4:6]}-{d[6:]}" if len(d) == 8 else str(raw or "")


def _auction_dir() -> Path:
    return live_mod.CACHE / "auction_history"


def load_summary_index() -> dict[str, dict[str, Any]]:
    global _SUMMARY_INDEX_CACHE
    idx_path = _auction_dir() / "summary_index.json"
    pstr = str(idx_path)
    try:
        st = idx_path.stat()
        rev = (st.st_mtime_ns, st.st_size)
    except OSError:
        return {}
    with _AUC_LOCK:
        if _SUMMARY_INDEX_CACHE[0] == pstr and _SUMMARY_INDEX_CACHE[1] == rev:
            return _SUMMARY_INDEX_CACHE[2]
    try:
        data = json.loads(idx_path.read_text(encoding="utf-8"))
        out = data if isinstance(data, dict) else {}
    except Exception:
        return {}
    with _AUC_LOCK:
        _SUMMARY_INDEX_CACHE = (pstr, rev, out)
    return out


def _read_gz_snapshot_cached(gz: Path) -> dict[str, Any] | None:
    try:
        st = gz.stat()
        ckey = (str(gz), (st.st_mtime_ns, st.st_size))
    except OSError:
        return None
    with _AUC_LOCK:
        hit = _FROZEN_SNAP_CACHE.get(ckey)
        if hit is not None:
            _FROZEN_SNAP_CACHE.move_to_end(ckey)
            return hit
    try:
        with gzip.open(gz, "rb") as f:
            d = json.loads(f.read().decode("utf-8"))
        if not (isinstance(d, dict) and d.get("stocks")):
            return None
    except Exception:
        return None
    with _AUC_LOCK:
        _FROZEN_SNAP_CACHE[ckey] = d
        while len(_FROZEN_SNAP_CACHE) > 8:
            _FROZEN_SNAP_CACHE.popitem(last=False)
    return d


def _load_frozen_snapshot(date_ymd: str | None = None) -> dict[str, Any] | None:
    arch = _auction_dir()
    if date_ymd:
        clean = norm_date(date_ymd)
        if clean:
            gz = arch / f"{clean}.json.gz"
            if gz.is_file():
                d = _read_gz_snapshot_cached(gz)
                if d:
                    return d
            # Also check market-auction-latest.json if same date
            latest = live_mod.read_file("market-auction-latest.json")
            if isinstance(latest, dict) and norm_date(latest.get("trade_date")) == clean and latest.get("stocks"):
                return latest
            return None

    # Default: prefer newest between market-auction-latest.json and newest archive gz
    latest = live_mod.read_file("market-auction-latest.json")
    latest_td = norm_date(latest.get("trade_date")) if isinstance(latest, dict) and latest.get("stocks") else ""
    gz_files = sorted(arch.glob("????????.json.gz")) if arch.is_dir() else []
    newest_gz_td = gz_files[-1].stem if gz_files else ""

    if latest_td and latest_td >= newest_gz_td:
        return latest
    if gz_files:
        d = _read_gz_snapshot_cached(gz_files[-1])
        if d:
            return d

    # Live auction fallback if market-live.json is currently in 09:25~09:29 auction
    live_snap = live_mod.read_file("market-live.json")
    if isinstance(live_snap, dict) and live_snap.get("is_auction") and live_snap.get("stocks"):
        return live_snap
    return None


def _prev_day_amount_yi_map() -> dict[str, float]:
    """Map ts_code -> previous day full turnover (亿元) from market_snapshot.csv (mtime-cached)."""
    global _PREV_AMT_CACHE
    _, rev = store._resolve("data/market_snapshot.csv")
    if rev is None:
        return {}
    with _AUC_LOCK:
        if _PREV_AMT_CACHE[0] == rev:
            return _PREV_AMT_CACHE[1]
    df = store.load_csv("data/market_snapshot.csv")
    if df.empty or "ts_code" not in df.columns or "amount" not in df.columns:
        return {}
    out: dict[str, float] = {}
    for r in df[["ts_code", "amount"]].itertuples(index=False):
        code = store.norm_symbol(getattr(r, "ts_code", ""))
        amt = store.round_num(getattr(r, "amount", None), 4)
        if code and amt is not None and amt > 0:
            out[code] = round(amt / 1e5, 4)
    with _AUC_LOCK:
        _PREV_AMT_CACHE = (rev, out)
    return out


def _auction_verdict(
    summary: dict[str, Any],
    vol_ratio_5d: float | None,
    high_board_exam: list[dict[str, Any]],
) -> dict[str, Any]:
    breadth = store.round_num(summary.get("breadth_pct"), 1)
    amt = store.round_num(summary.get("amount_yi"), 1)
    lim_u = int(summary.get("limit_up") or 0)
    lim_d = int(summary.get("limit_down") or 0)

    tags: list[dict[str, str]] = []
    notes: list[str] = []

    if breadth is not None:
        if breadth >= 68:
            tags.append({"text": "竞价普涨抢筹", "tone": "up"})
            notes.append(f"全市场竞价上涨占比 {breadth:.1f}%，资金开盘做多意愿强，注意防范高开过多后的分歧兑现。")
        elif breadth >= 45:
            tags.append({"text": "竞价结构分化", "tone": "neutral"})
            notes.append(f"全市场竞价上涨占比 {breadth:.1f}%，呈结构性开盘，资金向核心主线集中。")
        elif breadth >= 25:
            tags.append({"text": "竞价偏弱低开", "tone": "warn"})
            notes.append(f"全市场竞价上涨占比仅 {breadth:.1f}%，开盘承压偏弱，优先观察前 15 分钟承接力度。")
        else:
            tags.append({"text": "冰点普跌低开", "tone": "down"})
            notes.append(f"全市场竞价上涨占比仅 {breadth:.1f}%，情绪冰点低开，切忌开盘盲目追高，观察强股弱转强与修复。")

    if vol_ratio_5d is not None:
        if vol_ratio_5d >= 1.25:
            tags.append({"text": f"竞价放量 {vol_ratio_5d:.2f}x", "tone": "up"})
            notes.append(f"竞价总成交 {amt} 亿（较近 5 日竞价均值 {vol_ratio_5d:.2f} 倍），开盘资金承接活跃。")
        elif vol_ratio_5d <= 0.8:
            tags.append({"text": f"竞价缩量 {vol_ratio_5d:.2f}x", "tone": "warn"})
            notes.append(f"竞价总成交 {amt} 亿（较近 5 日竞价均值 {vol_ratio_5d:.2f} 倍），观望情绪偏重。")
        else:
            tags.append({"text": f"竞价平量 {vol_ratio_5d:.2f}x", "tone": "neutral"})

    if lim_d >= 5:
        tags.append({"text": f"核按钮偏多 ({lim_d}只跌停)", "tone": "down"})
    elif lim_u >= 15:
        tags.append({"text": f"一字抢筹活跃 ({lim_u}只)", "tone": "hot"})

    if high_board_exam:
        nukes = sum(1 for x in high_board_exam if (x.get("auction_pct") or 0) <= -5.0 or x.get("limit_status") == "D")
        strong = sum(1 for x in high_board_exam if (x.get("auction_pct") or 0) >= 5.0 or x.get("limit_status") == "U")
        if nukes >= 2:
            tags.append({"text": f"高标核按钮 {nukes} 只", "tone": "down"})
        elif strong >= 3:
            tags.append({"text": f"高标承接强势 ({strong}只)", "tone": "up"})

    return {
        "headline": " ".join(notes[:2]) if notes else "09:25 集合竞价快照已定格，请结合下方连板大考与资金雷达研判。",
        "tags": tags,
        "disclaimer": "竞价快照仅为 09:25 客观撮合统计，不构成个股买卖建议。",
    }


def _classify_ladder_auction(pct: float | None, lim_status: str, prev_ratio: float | None) -> tuple[str, str]:
    if lim_status == "U":
        return "一字顶死", "hot"
    if lim_status == "D":
        return "一字核按钮", "down"
    if pct is None:
        return "无报价", "neutral"
    if pct >= 5.0 and (prev_ratio or 0) >= 8.0:
        return "爆量抢筹", "hot"
    if pct >= 4.0:
        return "大幅高开", "up"
    if pct >= 0.5:
        return "红盘承接", "up"
    if pct >= -2.5:
        return "温和分歧", "warn"
    if pct > -5.5:
        return "低开不及预期", "down"
    return "深水核按钮", "down"


def get_auction_banner_summary() -> dict[str, Any] | None:
    """Compact summary for Cockpit top banner (09:15~09:35 countdown / ready alert)."""
    now = beijing_now()
    cal = store.load_json("data/trading_calendar.json", {})
    today_ymd = now.strftime("%Y%m%d")
    is_open_day = today_ymd in (cal.get("open_dates") or [])
    hm = now.strftime("%H:%M")

    # Pre-auction window 09:15 ~ 09:25
    if is_open_day and "09:15" <= hm < "09:25":
        target = now.replace(hour=9, minute=25, second=8, microsecond=0)
        countdown = max(0, int((target - now).total_seconds()))
        return {
            "state": "waiting",
            "trade_date": _fmt_date(today_ymd),
            "countdown_sec": countdown,
            "message": f"距离今日 09:25 集合竞价快照出炉还有 {countdown // 60} 分 {countdown % 60:02d} 秒",
        }

    idx = load_summary_index()
    today_rec = idx.get(today_ymd)
    if today_rec:
        show_prominent = is_open_day and "09:25" <= hm <= "09:45"
        return {
            "state": "ready",
            "prominent": show_prominent,
            "trade_date": today_rec.get("date") or _fmt_date(today_ymd),
            "amount_yi": today_rec.get("amount_yi"),
            "breadth_pct": today_rec.get("breadth_pct"),
            "limit_up": today_rec.get("limit_up"),
            "limit_down": today_rec.get("limit_down"),
        }
    return None


def _enrich_auction_row(
    r: dict[str, Any],
    *,
    prev_amt_map: dict[str, float],
    can_compare_live: bool,
    live_map: dict[str, dict[str, Any]],
    extra_theme: str = "",
) -> dict[str, Any]:
    code = store.norm_symbol(r.get("ts_code") or r.get("code") or "")
    auc_pct = store.round_num(r.get("pct_chg"), 2)
    auc_price = store.round_num(r.get("price"), 2)
    auc_amt = store.round_num(r.get("amount_yi"), 3)
    prev_amt = prev_amt_map.get(code)
    prev_ratio = store.round_num(auc_amt / prev_amt * 100.0, 1) if (auc_amt is not None and prev_amt and prev_amt > 0) else None
    lim_st = str(r.get("limit_status") or "").upper()

    live_price = live_pct = delta = None
    live_tag = ""
    live_tone = "neutral"
    if can_compare_live and code in live_map:
        lr = live_map[code]
        live_price = store.round_num(lr.get("price"), 2)
        live_pct = store.round_num(lr.get("pct_chg"), 2)
        if live_pct is not None and auc_pct is not None:
            delta = store.round_num(live_pct - auc_pct, 2)
        ls = str(lr.get("limit_status") or "").upper()
        if ls == "U":
            live_tag, live_tone = "涨停", "hot"
        elif ls == "Z":
            live_tag, live_tone = "炸板", "warn"
        elif ls == "D":
            live_tag, live_tone = "跌停", "down"
        elif delta is not None and delta >= 3.0:
            live_tag, live_tone = "走强", "up"
        elif delta is not None and delta <= -3.0:
            live_tag, live_tone = "兑现回落", "down"

    return {
        "code": code,
        "name": str(r.get("name") or code),
        "industry": str(r.get("industry") or "未分类"),
        "theme": extra_theme or str(r.get("industry") or ""),
        "auction_price": auc_price,
        "auction_pct": auc_pct,
        "auction_amount_yi": auc_amt,
        "auction_prev_ratio": prev_ratio,
        "volume_ratio": store.round_num(r.get("volume_ratio"), 2),
        "turnover_rate": store.round_num(r.get("turnover_rate"), 2),
        "limit_status": lim_st,
        "boards": r.get("boards"),
        "prev_boards": int(r.get("previous_boards") or 0),
        "trading": bool(r.get("trading", True)),
        "live_price": live_price,
        "live_pct": live_pct,
        "delta_vs_auction": delta,
        "live_tag": live_tag,
        "live_tone": live_tone,
    }


def get_auction_industry_stocks(
    industry_name: str,
    date_param: str | None = None,
) -> dict[str, Any]:
    """Drill down into all constituent stocks of a given Tushare industry on a frozen 09:25 auction snapshot."""
    target = str(industry_name or "").strip()
    if not target:
        return store.sanitize({"ok": False, "error": "缺少行业名称"})

    snap = _load_frozen_snapshot(date_param)
    if not snap:
        return store.sanitize({"ok": False, "error": "未找到该日期的 09:25 竞价快照"})

    now = beijing_now()
    today_ymd = now.strftime("%Y%m%d")
    snap_td = norm_date(snap.get("trade_date"))
    is_today_snap = bool(snap_td and snap_td == today_ymd)

    live_snap = live_mod.read_file("market-live.json")
    live_td, live_qt, live_map = services._live_stock_map(live_snap)
    can_compare_live = bool(
        is_today_snap and live_td == today_ymd and live_map and not (live_snap or {}).get("is_auction")
    )
    prev_amt_map = _prev_day_amount_yi_map() if is_today_snap else {}

    ladder_json = store.load_json("data/limit_ladder.json", {})
    ladder_date = norm_date(ladder_json.get("date"))
    themes_payload = store.load_json("data/limit_themes.json", {})
    ladder_theme_by_code: dict[str, str] = {}
    if ladder_json.get("stocks") and ladder_date and snap_td and ladder_date < snap_td:
        for row in ladder_json.get("stocks") or []:
            c = store.norm_symbol(row.get("code", ""))
            attr = attribution_for(c, ladder_date, themes_payload)
            t_str = (attr or {}).get("theme") or row.get("industry") or ""
            if c:
                ladder_theme_by_code[c] = str(t_str)

    stocks_raw = [
        r
        for r in (snap.get("stocks") or [])
        if isinstance(r, dict) and str(r.get("industry") or "未分类").strip() == target
    ]

    items: list[dict[str, Any]] = []
    for r in stocks_raw:
        c = store.norm_symbol(r.get("ts_code") or r.get("code") or "")
        items.append(
            _enrich_auction_row(
                r,
                prev_amt_map=prev_amt_map,
                can_compare_live=can_compare_live,
                live_map=live_map,
                extra_theme=ladder_theme_by_code.get(c, ""),
            )
        )

    # Sort trading stocks first, then auction_pct DESC, auction_amount_yi DESC
    items.sort(
        key=lambda x: (
            0 if x.get("trading", True) else 1,
            -(x["auction_pct"] if x["auction_pct"] is not None else -999.0),
            -(x["auction_amount_yi"] or 0.0),
        )
    )

    trading_items = [x for x in items if x.get("trading", True)]
    pcts = [float(x["auction_pct"]) for x in trading_items if x.get("auction_pct") is not None]
    pcts_sorted = sorted(pcts)
    up_cnt = sum(1 for p in pcts if p > 0)
    down_cnt = sum(1 for p in pcts if p < 0)
    flat_cnt = sum(1 for p in pcts if p == 0)
    lim_u = sum(1 for x in trading_items if x.get("limit_status") == "U")
    lim_d = sum(1 for x in trading_items if x.get("limit_status") == "D")
    amt_yi = round(sum(float(x.get("auction_amount_yi") or 0.0) for x in trading_items), 2)

    return store.sanitize({
        "ok": True,
        "industry": target,
        "trade_date": _fmt_date(snap_td),
        "trade_date_raw": snap_td,
        "quote_time": str(snap.get("quote_time") or "")[:19].replace("T", " "),
        "is_today": is_today_snap,
        "can_compare_live": can_compare_live,
        "live_quote_time": live_qt if can_compare_live else "",
        "summary": {
            "count": len(trading_items),
            "total_with_suspended": len(items),
            "up": up_cnt,
            "down": down_cnt,
            "flat": flat_cnt,
            "up_ratio": round(100.0 * up_cnt / len(pcts), 1) if pcts else 0.0,
            "avg_pct": round(sum(pcts) / len(pcts), 2) if pcts else None,
            "median_pct": round(pcts_sorted[len(pcts_sorted) // 2], 2) if pcts_sorted else None,
            "amount_yi": amt_yi,
            "limit_up": lim_u,
            "limit_down": lim_d,
        },
        "stocks": items,
    })


def get_auction_hub(
    date_param: str | None = None,
    watchlist_codes: list[str] | None = None,
) -> dict[str, Any]:
    now = beijing_now()
    cal = store.load_json("data/trading_calendar.json", {})
    today_ymd = now.strftime("%Y%m%d")
    is_open_day = today_ymd in (cal.get("open_dates") or [])
    hm = now.strftime("%H:%M")
    session = services._session_mode(now)

    summary_idx = load_summary_index()
    available_dates = sorted(summary_idx.keys(), reverse=True)

    # Pre-auction countdown check (09:15 ~ 09:25 on open day when no explicit past date selected)
    waiting_for_0925 = bool(is_open_day and "09:15" <= hm < "09:25" and not date_param)
    countdown_sec = 0
    if waiting_for_0925:
        target = now.replace(hour=9, minute=25, second=8, microsecond=0)
        countdown_sec = max(0, int((target - now).total_seconds()))

    snap = _load_frozen_snapshot(date_param)
    snap_td = norm_date((snap or {}).get("trade_date"))
    is_today_snap = bool(snap_td and snap_td == today_ymd)

    # Live intraday overlay when viewing TODAY's auction after 09:30
    live_snap = live_mod.read_file("market-live.json")
    live_td, live_qt, live_map = services._live_stock_map(live_snap)
    can_compare_live = bool(is_today_snap and live_td == today_ymd and live_map and not (live_snap or {}).get("is_auction"))

    # 1-year historical auction series + 5d/20d average volume ratio
    hist_keys = sorted(summary_idx.keys())
    history_series = []
    for k in hist_keys[-250:]:
        rec = summary_idx[k]
        history_series.append({
            "date": rec.get("date") or _fmt_date(k),
            "date_raw": k,
            "amount_yi": store.round_num(rec.get("amount_yi"), 2),
            "breadth_pct": store.round_num(rec.get("breadth_pct"), 1),
            "limit_up": int(rec.get("limit_up") or 0),
            "limit_down": int(rec.get("limit_down") or 0),
            "median_pct": store.round_num(rec.get("median_pct"), 2),
        })

    prior_amts = [
        float(summary_idx[k]["amount_yi"])
        for k in hist_keys
        if k < (snap_td or "99999999") and summary_idx[k].get("amount_yi")
    ]
    avg5_amt = store.round_num(sum(prior_amts[-5:]) / len(prior_amts[-5:]), 2) if len(prior_amts) >= 2 else None
    avg20_amt = store.round_num(sum(prior_amts[-20:]) / len(prior_amts[-20:]), 2) if len(prior_amts) >= 5 else None

    if not snap:
        return store.sanitize({
            "ready": False,
            "waiting_for_0925": waiting_for_0925,
            "countdown_sec": countdown_sec,
            "session": session,
            "available_dates": [{"raw": d, "label": _fmt_date(d)} for d in available_dates],
            "history_series": history_series,
            "message": "09:25 集合竞价快照尚未归档，请等待 09:25:08 自动生成或完成历史回溯。",
        })

    summary = dict(snap.get("summary") or {})
    cur_amt = store.round_num(summary.get("amount_yi"), 2)
    vol_ratio_5d = store.round_num(cur_amt / avg5_amt, 2) if (cur_amt and avg5_amt and avg5_amt > 0) else None
    vol_ratio_20d = store.round_num(cur_amt / avg20_amt, 2) if (cur_amt and avg20_amt and avg20_amt > 0) else None
    summary["avg5_amount_yi"] = avg5_amt
    summary["avg20_amount_yi"] = avg20_amt
    summary["vol_ratio_5d"] = vol_ratio_5d
    summary["vol_ratio_20d"] = vol_ratio_20d

    # Index auction quotes (from frozen snapshot or live fallback if same day)
    indices = []
    for idx in (snap.get("indexes") or []):
        if isinstance(idx, dict):
            indices.append({
                "code": idx.get("code") or idx.get("symbol") or "",
                "name": idx.get("name") or "",
                "price": store.round_num(idx.get("price"), 2),
                "pct_chg": store.round_num(idx.get("pct_chg"), 2),
            })

    # Helper to enrich any auction row with live comparison & prev-day turnover ratio
    prev_amt_map = _prev_day_amount_yi_map() if is_today_snap else {}
    ladder_json = store.load_json("data/limit_ladder.json", {})
    ladder_date = norm_date(ladder_json.get("date"))
    themes_payload = store.load_json("data/limit_themes.json", {})

    # Map stock code -> auction row
    stocks_raw = [r for r in (snap.get("stocks") or []) if isinstance(r, dict)]
    by_code: dict[str, dict[str, Any]] = {}
    for r in stocks_raw:
        c = store.norm_symbol(r.get("ts_code") or r.get("code") or "")
        if c:
            by_code[c] = r

    def _enrich(r: dict[str, Any], extra_theme: str = "") -> dict[str, Any]:
        return _enrich_auction_row(
            r,
            prev_amt_map=prev_amt_map,
            can_compare_live=can_compare_live,
            live_map=live_map,
            extra_theme=extra_theme,
        )

    # Perspective 2: Yesterday's Multi-Board Ladder Auction Exam
    prev_ladder_exam: list[dict[str, Any]] = []
    # Prefer limit_ladder.json when its date strictly precedes snap_td (gives rich themes too)
    ladder_theme_by_code: dict[str, str] = {}
    if ladder_json.get("stocks") and ladder_date and snap_td and ladder_date < snap_td:
        for row in ladder_json.get("stocks") or []:
            c = store.norm_symbol(row.get("code", ""))
            attr = attribution_for(c, ladder_date, themes_payload)
            t_str = (attr or {}).get("theme") or row.get("industry") or ""
            if c:
                ladder_theme_by_code[c] = str(t_str)

    multi_candidates = [r for r in stocks_raw if int(r.get("previous_boards") or 0) >= 2]
    # If backfill lacked previous_boards for today, match directly from ladder_json when ladder_date < snap_td
    if not multi_candidates and ladder_json.get("stocks") and ladder_date and snap_td and ladder_date < snap_td:
        for lrow in ladder_json.get("stocks") or []:
            lt = int(lrow.get("limit_times") or 1)
            if lt < 2:
                continue
            c = store.norm_symbol(lrow.get("code", ""))
            if c in by_code:
                rec = dict(by_code[c])
                rec["previous_boards"] = lt
                multi_candidates.append(rec)

    for r in multi_candidates:
        code = store.norm_symbol(r.get("ts_code") or r.get("code") or "")
        item = _enrich(r, extra_theme=ladder_theme_by_code.get(code, ""))
        st_lbl, st_tone = _classify_ladder_auction(item["auction_pct"], item["limit_status"], item["auction_prev_ratio"])
        item["status_label"] = st_lbl
        item["status_tone"] = st_tone
        prev_ladder_exam.append(item)

    prev_ladder_exam.sort(key=lambda x: (-x["prev_boards"], -(x["auction_pct"] if x["auction_pct"] is not None else -999)))

    # First-board summary (yesterday 1-board stocks today auction)
    prev_first = [r for r in stocks_raw if int(r.get("previous_boards") or 0) == 1]
    prev_first_summary = None
    if prev_first:
        f_pcts = [float(r["pct_chg"]) for r in prev_first if r.get("pct_chg") is not None]
        f_pcts.sort()
        prev_first_summary = {
            "total": len(prev_first),
            "one_word_up": sum(1 for r in prev_first if str(r.get("limit_status") or "").upper() == "U"),
            "red": sum(1 for p in f_pcts if p > 0),
            "nuke": sum(1 for p in f_pcts if p <= -5.0),
            "median_pct": round(f_pcts[len(f_pcts) // 2], 2) if f_pcts else None,
        }

    # Perspective 3: 4 Structured Attack & Risk Radars
    one_word_up = [
        _enrich(r, extra_theme=ladder_theme_by_code.get(store.norm_symbol(r.get("ts_code") or r.get("code") or ""), ""))
        for r in stocks_raw
        if str(r.get("limit_status") or "").upper() == "U"
    ]
    one_word_up.sort(key=lambda x: (-(int(x.get("boards") or 1)), -(x.get("auction_amount_yi") or 0)))

    rush_buy = []
    for r in stocks_raw:
        ls = str(r.get("limit_status") or "").upper()
        p = store.round_num(r.get("pct_chg"), 2)
        amt = store.round_num(r.get("amount_yi"), 4) or 0.0
        if ls == "U" or p is None or not (2.0 <= p <= 18.5) or amt < 0.05:
            continue
        item = _enrich(r)
        rush_buy.append(item)
    rush_buy.sort(
        key=lambda x: (
            -(x.get("auction_prev_ratio") if x.get("auction_prev_ratio") is not None else -1.0),
            -(x.get("volume_ratio") if x.get("volume_ratio") is not None else -1.0),
            -(x.get("auction_amount_yi") or 0.0),
        )
    )
    rush_buy = rush_buy[:25]

    # Weak-to-strong: yesterday broken (Z) or prior multi-board broken, today auction >= +0.5%
    weak_to_strong: list[dict[str, Any]] = []
    prev_broken_codes: set[str] = set()
    try:
        # Check archived limit_ladder / evening_plan broken pool if same prev day
        ev = store.load_json("data/evening_plan/latest.json", {})
        for pool in (ev.get("pools") or []):
            if "炸板" in str(pool.get("name") or ""):
                for s in (pool.get("stocks") or []):
                    c = store.norm_symbol(s.get("code") or s.get("ts_code") or "")
                    if c:
                        prev_broken_codes.add(c)
    except Exception:
        pass
    for c in prev_broken_codes:
        r = by_code.get(c)
        if not r:
            continue
        p = store.round_num(r.get("pct_chg"), 2)
        if p is not None and p >= 0.5:
            weak_to_strong.append(_enrich(r))
    # Also include yesterday 1-board / multi-board stocks that jumped >= +3% with real volume
    if len(weak_to_strong) < 12:
        seen_w = {x["code"] for x in weak_to_strong}
        for r in stocks_raw:
            code = store.norm_symbol(r.get("ts_code") or r.get("code") or "")
            if code in seen_w:
                continue
            p = store.round_num(r.get("pct_chg"), 2)
            pb = int(r.get("previous_boards") or 0)
            amt = store.round_num(r.get("amount_yi"), 4) or 0.0
            if pb >= 1 and p is not None and p >= 3.0 and amt >= 0.05 and str(r.get("limit_status") or "").upper() != "U":
                weak_to_strong.append(_enrich(r, extra_theme=ladder_theme_by_code.get(code, "")))
    weak_to_strong.sort(key=lambda x: (-(x.get("auction_pct") or 0.0), -(x.get("auction_amount_yi") or 0.0)))
    weak_to_strong = weak_to_strong[:20]

    nuke_down = [
        _enrich(r, extra_theme=ladder_theme_by_code.get(store.norm_symbol(r.get("ts_code") or r.get("code") or ""), ""))
        for r in stocks_raw
        if str(r.get("limit_status") or "").upper() == "D" or ((r.get("pct_chg") is not None) and float(r["pct_chg"]) <= -5.0)
    ]
    nuke_down.sort(key=lambda x: (0 if x["limit_status"] == "D" else 1, x.get("auction_pct") if x.get("auction_pct") is not None else 0.0))
    nuke_down = nuke_down[:25]

    # Perspective 4: Industry Auction Strength Matrix (Strong Top 6 vs Weak Bottom 6)
    ind_buckets: dict[str, list[dict[str, Any]]] = {}
    for r in stocks_raw:
        if not r.get("trading", True):
            continue
        ind = str(r.get("industry") or "未分类")
        if ind == "未分类":
            continue
        ind_buckets.setdefault(ind, []).append(r)
    ind_rows = []
    for ind, members in ind_buckets.items():
        if len(members) < 5:
            continue
        pcts_i = [float(m["pct_chg"]) for m in members if m.get("pct_chg") is not None]
        if not pcts_i:
            continue
        ind_rows.append({
            "industry": ind,
            "count": len(members),
            "avg_pct": round(sum(pcts_i) / len(pcts_i), 2),
            "up_ratio": round(100.0 * sum(1 for p in pcts_i if p > 0) / len(pcts_i), 1),
            "amount_yi": round(sum(float(m.get("amount_yi") or 0) for m in members), 2),
            "limit_up": sum(1 for m in members if str(m.get("limit_status") or "").upper() == "U"),
            "limit_down": sum(1 for m in members if str(m.get("limit_status") or "").upper() == "D"),
        })
    ind_rows.sort(key=lambda x: (-x["avg_pct"], -x["amount_yi"]))
    strong_industries = ind_rows[:6]
    weak_industries = list(reversed(ind_rows[-6:])) if len(ind_rows) >= 6 else list(reversed(ind_rows))

    # Perspective 5: Personal Watchlist Auction Health + Severe Abnormal Monitor Redline Check
    wl_out = []
    seen_wl: set[str] = set()
    for raw_c in (watchlist_codes or [])[:60]:
        c = store.norm_symbol(raw_c)
        if not c or c in seen_wl:
            continue
        seen_wl.add(c)
        if c in by_code:
            item = _enrich(by_code[c], extra_theme=ladder_theme_by_code.get(c, ""))
            ap = item["auction_pct"] or 0.0
            item["alert_tag"] = "竞价涨停" if item["limit_status"] == "U" else "竞价跌停" if item["limit_status"] == "D" else "竞价高开" if ap >= 3.0 else "竞价深跌" if ap <= -3.0 else ""
            item["alert_tone"] = "hot" if item["limit_status"] == "U" else "down" if (item["limit_status"] == "D" or ap <= -3.0) else "up" if ap >= 3.0 else "neutral"
            wl_out.append(item)

    abn_alerts = []
    abn = store.load_json("data/speculation/abnormal_monitor.json", {})
    if isinstance(abn, dict):
        abn_candidates = list(abn.get("tomorrow_triggers") or []) + list((abn.get("today_triggers") or [])[:5])
        seen_abn: set[str] = set()
        for a in abn_candidates:
            c = store.norm_symbol(a.get("code") or a.get("ts_code") or "")
            if not c or c in seen_abn or c not in by_code:
                continue
            seen_abn.add(c)
            item = _enrich(by_code[c])
            trig_price = store.round_num(a.get("trigger_price") or a.get("next_trigger_price"), 2)
            gap_pct = None
            if trig_price and item["auction_price"] and item["auction_price"] > 0:
                gap_pct = round((trig_price / item["auction_price"] - 1.0) * 100.0, 2)
            abn_alerts.append({
                **item,
                "rule_label": str(a.get("rule_label") or a.get("rule") or "严重异动"),
                "trigger_price": trig_price,
                "gap_to_trigger_pct": gap_pct,
            })

    verdict = _auction_verdict(summary, vol_ratio_5d, prev_ladder_exam)

    return store.sanitize({
        "ready": True,
        "waiting_for_0925": waiting_for_0925,
        "countdown_sec": countdown_sec,
        "session": session,
        "meta": {
            "trade_date": _fmt_date(snap_td),
            "trade_date_raw": snap_td,
            "previous_date": _fmt_date(snap.get("previous_date")),
            "quote_time": str(snap.get("quote_time") or "")[:19].replace("T", " "),
            "source": str(snap.get("source") or "09:25 集合竞价"),
            "is_today": is_today_snap,
            "can_compare_live": can_compare_live,
            "live_quote_time": live_qt if can_compare_live else "",
        },
        "available_dates": [{"raw": d, "label": _fmt_date(d)} for d in available_dates],
        "summary": summary,
        "indices": indices,
        "verdict": verdict,
        "history_series": history_series,
        "prev_ladder_exam": prev_ladder_exam,
        "prev_first_summary": prev_first_summary,
        "radars": {
            "rush_buy": rush_buy,
            "one_word_up": one_word_up,
            "weak_to_strong": weak_to_strong,
            "nuke_down": nuke_down,
        },
        "industries": {
            "strong": strong_industries,
            "weak": weak_industries,
            "all": ind_rows,
        },
        "personal": {
            "watchlist_auction": wl_out,
            "abnormal_alerts": abn_alerts[:10],
        },
    })
