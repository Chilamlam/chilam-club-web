"""Four-platform A-share popularity rank aggregator & Short-term Horse-Race tracks.

Aggregates hot stock rankings from:
  1. 东方财富 (Eastmoney)
  2. 同花顺 (10jqka / THS)
  3. 雪球 (Xueqiu)
  4. 淘股吧 (Taoguba)

Uses Reciprocal Rank Fusion (RRF) so consensus hot stocks across multiple platforms
float to the top, with per-source fault isolation, 3-minute memory cache, and disk
fallback snapshot.
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import threading
import time
from typing import Any

import requests

from api import store
from api.resilient_feeds import fetch_batch_quotes, fetch_intraday_chart

CST = timezone(timedelta(hours=8))
_BASE_CACHE = Path(os.environ.get("QP_CACHE_DIR") or (store.ROOT / "quantplay" / ".cache"))
_SNAPSHOT_PATH = _BASE_CACHE / "hot_rank_snapshot.json"

_UA = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
}

_lock = threading.RLock()
_mem_cache: tuple[float, dict[str, Any]] | None = None
_CACHE_TTL = 180.0

_CODE6_RE = re.compile(r"(\d{6})")


def _norm_a_share(raw: str) -> str | None:
    """Normalize SH600519 / 600519.SH / sz002242 / 300750 -> 600519.SH (A-shares only)."""
    s = str(raw or "").strip().upper()
    m = _CODE6_RE.search(s)
    if not m:
        return None
    c6 = m.group(1)
    if c6.startswith(("600", "601", "603", "605", "688", "689")):
        return f"{c6}.SH"
    if c6.startswith(("000", "001", "002", "003", "300", "301")):
        return f"{c6}.SZ"
    if c6.startswith(("43", "83", "87", "92")):
        return f"{c6}.BJ"
    return None


def _fetch_eastmoney(limit: int = 30) -> list[dict[str, Any]]:
    url = "https://emappdata.eastmoney.com/stockrank/getAllCurrentList"
    payload = {
        "appId": "appId01",
        "globalId": "786e4c21-70dc-435a-93bb-38",
        "marketType": "",
        "pageNo": 1,
        "pageSize": limit,
    }
    r = requests.post(
        url,
        json=payload,
        headers={**_UA, "Referer": "https://guba.eastmoney.com/", "Content-Type": "application/json"},
        timeout=(4, 6),
    )
    r.raise_for_status()
    rows = (r.json() or {}).get("data") or []
    out: list[dict[str, Any]] = []
    for idx, item in enumerate(rows, start=1):
        code = _norm_a_share(item.get("sc") or item.get("code") or "")
        if not code:
            continue
        out.append({"code": code, "name": str(item.get("sn") or "").strip(), "rank": idx})
    return out


def _fetch_ths(limit: int = 30) -> list[dict[str, Any]]:
    url = "https://dq.10jqka.com.cn/fuyao/hot_list_data/out/hot_list/v1/stock"
    params = {"stock_type": "a", "type": "hour", "list_type": "normal"}
    r = requests.get(
        url,
        params=params,
        headers={**_UA, "Referer": "https://eq.10jqka.com.cn/"},
        timeout=(4, 6),
    )
    r.raise_for_status()
    data = (r.json() or {}).get("data") or {}
    rows = data.get("stock_list") or []
    out: list[dict[str, Any]] = []
    for idx, item in enumerate(rows[:limit], start=1):
        code = _norm_a_share(item.get("code") or "")
        if not code:
            continue
        out.append({"code": code, "name": str(item.get("name") or "").strip(), "rank": idx})
    return out


def _fetch_xueqiu(limit: int = 30) -> list[dict[str, Any]]:
    sess = requests.Session()
    hdrs = {**_UA, "Referer": "https://xueqiu.com/hq", "Origin": "https://xueqiu.com"}
    xq_cookie = (os.environ.get("XUEQIU_COOKIE") or "").strip()
    if xq_cookie:
        hdrs["Cookie"] = xq_cookie
    else:
        try:
            sess.get("https://xueqiu.com/hq", headers=_UA, timeout=(3, 4))
        except Exception:
            pass
    r = sess.get(
        "https://stock.xueqiu.com/v5/stock/hot_stock/list.json",
        params={"size": limit, "type": 12, "_type": 12},
        headers=hdrs,
        timeout=(4, 6),
    )
    r.raise_for_status()
    items = ((r.json() or {}).get("data") or {}).get("items") or []
    out: list[dict[str, Any]] = []
    for idx, item in enumerate(items[:limit], start=1):
        code = _norm_a_share(item.get("code") or item.get("symbol") or "")
        if not code:
            continue
        out.append({"code": code, "name": str(item.get("name") or "").strip(), "rank": idx})
    return out


def _fetch_taoguba(limit: int = 30) -> list[dict[str, Any]]:
    urls = [
        "https://www.tgb.cn/new/nrnt/getNoticeStock?type=H",
        "https://www.taoguba.com.cn/new/nrnt/getNoticeStock?type=H",
    ]
    last_err: Exception | None = None
    for url in urls:
        try:
            r = requests.get(
                url,
                headers={**_UA, "Referer": "https://www.tgb.cn/"},
                timeout=(4, 6),
            )
            r.raise_for_status()
            body = r.json() or {}
            rows = body.get("dto") or body.get("data") or []
            if not isinstance(rows, list) or not rows:
                continue
            out: list[dict[str, Any]] = []
            for idx, item in enumerate(rows[:limit], start=1):
                code = _norm_a_share(item.get("fullCode") or item.get("stockCode") or item.get("code") or "")
                if not code:
                    continue
                out.append({
                    "code": code,
                    "name": str(item.get("stockName") or item.get("name") or "").strip(),
                    "rank": idx,
                })
            if out:
                return out
        except Exception as e:
            last_err = e
    if last_err:
        raise last_err
    return []


def _load_name_lookup() -> dict[str, str]:
    lookup: dict[str, str] = {}
    basic = store.load_csv("data/stock_basic.csv")
    if basic is not None and not basic.empty:
        for r in basic.to_dict("records"):
            c = str(r.get("ts_code") or "").strip().upper()
            n = str(r.get("name") or "").strip()
            if c and n:
                lookup[c] = n
    return lookup


def fetch_composite_hot_rank(force: bool = False) -> dict[str, Any]:
    """Fetch and fuse hot stock rankings from Eastmoney, THS, Xueqiu, Taoguba."""
    global _mem_cache
    now = time.monotonic()
    if not force:
        with _lock:
            if _mem_cache and now - _mem_cache[0] < _CACHE_TTL:
                return _mem_cache[1]

    fetchers = {
        "em": ("东方财富", _fetch_eastmoney),
        "ths": ("同花顺", _fetch_ths),
        "xq": ("雪球", _fetch_xueqiu),
        "tgb": ("淘股吧", _fetch_taoguba),
    }

    per_source: dict[str, list[dict[str, Any]]] = {}
    source_status: dict[str, str] = {}

    with ThreadPoolExecutor(max_workers=4) as ex:
        fut_map = {ex.submit(fn): key for key, (_, fn) in fetchers.items()}
        for fut in as_completed(fut_map):
            key = fut_map[fut]
            try:
                rows = fut.result()
                if rows:
                    per_source[key] = rows
                    source_status[key] = f"ok({len(rows)})"
                else:
                    source_status[key] = "empty"
            except Exception as e:
                source_status[key] = f"err:{type(e).__name__}"

    active_sources = [fetchers[k][0] for k in ("em", "ths", "xq", "tgb") if k in per_source]

    if not per_source:
        # Fallback to last disk snapshot if all 4 remote sources failed
        try:
            if _SNAPSHOT_PATH.exists():
                snap = json.loads(_SNAPSHOT_PATH.read_text(encoding="utf-8"))
                snap["from_snapshot"] = True
                return snap
        except Exception:
            pass
        return {
            "updated_at": datetime.now(CST).strftime("%Y-%m-%d %H:%M:%S"),
            "active_sources": [],
            "source_status": source_status,
            "items": [],
        }

    name_lookup = _load_name_lookup()
    rrf_k = 12.0
    scores: dict[str, float] = {}
    ranks_by_code: dict[str, dict[str, int]] = {}
    names_by_code: dict[str, str] = {}

    for key, rows in per_source.items():
        for row in rows:
            code = row["code"]
            rk = int(row["rank"])
            scores[code] = scores.get(code, 0.0) + 1.0 / (rrf_k + rk)
            ranks_by_code.setdefault(code, {})[key] = rk
            if row.get("name") and code not in names_by_code:
                names_by_code[code] = row["name"]

    ranked = sorted(
        scores.items(),
        key=lambda kv: (-kv[1], -len(ranks_by_code.get(kv[0], {})), min(ranks_by_code.get(kv[0], {"_": 999}).values())),
    )

    items: list[dict[str, Any]] = []
    for idx, (code, sc) in enumerate(ranked[:20], start=1):
        rks = ranks_by_code.get(code, {})
        items.append({
            "rank": idx,
            "code": code,
            "name": name_lookup.get(code) or names_by_code.get(code) or code,
            "score": round(sc, 4),
            "platform_count": len(rks),
            "ranks": rks,
            "platforms": [fetchers[k][0] for k in ("em", "ths", "xq", "tgb") if k in rks],
        })

    result = {
        "updated_at": datetime.now(CST).strftime("%Y-%m-%d %H:%M:%S"),
        "active_sources": active_sources,
        "source_status": source_status,
        "items": items,
    }

    with _lock:
        _mem_cache = (now, result)

    try:
        _BASE_CACHE.mkdir(parents=True, exist_ok=True)
        tmp = _SNAPSHOT_PATH.with_suffix(".tmp")
        tmp.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
        tmp.replace(_SNAPSHOT_PATH)
    except OSError:
        pass

    return result


def _parse_first_time(val: Any) -> str:
    s = str(val or "").strip()
    if not s or s in ("--", "nan", "None"):
        return "15:00:00"
    digits = re.sub(r"\D", "", s)
    if len(digits) == 6:
        return f"{digits[:2]}:{digits[2:4]}:{digits[4:6]}"
    if len(digits) == 5:
        return f"0{digits[0]}:{digits[1:3]}:{digits[3:5]}"
    if len(digits) == 4:
        return f"{digits[:2]}:{digits[2:4]}:00"
    return s


def get_horse_race_payload(force: bool = False) -> dict[str, Any]:
    """Build candidate tracks for the Trading Secondary Screen '个股跑马场':
      1. high_board: 最高板 + 次高板
      2. first_to_second: 昨日首板（按首封时间升序，默认前5 + 完整列表供用户自选）
      3. hot_top5: 同花顺/东方财富/雪球/淘股吧综合前5
    """
    ladder = store.load_json("data/limit_ladder.json", {})
    raw_stocks = ladder.get("stocks") or []
    ladder_date = str(ladder.get("date") or "")

    normalized: list[dict[str, Any]] = []
    for s in raw_stocks:
        if not isinstance(s, dict):
            continue
        code = _norm_a_share(s.get("ts_code") or s.get("code") or "")
        if not code:
            continue
        lt = int(s.get("limit_times") or 1)
        ft = _parse_first_time(s.get("first_time"))
        normalized.append({
            "code": code,
            "name": str(s.get("name") or code).strip(),
            "limit_times": lt,
            "first_time": ft,
            "theme": str(s.get("theme") or s.get("industry") or "").split("+")[0].strip(),
            "tag": f"{lt}板",
        })

    # 1. High board track: highest tier + second-highest tier
    heights = sorted({x["limit_times"] for x in normalized if x["limit_times"] >= 2}, reverse=True)
    top_two_heights = set(heights[:2]) if heights else set()
    high_board = [x for x in normalized if x["limit_times"] in top_two_heights]
    high_board.sort(key=lambda x: (-x["limit_times"], x["first_time"]))
    if not high_board and normalized:
        # Fallback if market only had 1-board stocks
        high_board = sorted(normalized, key=lambda x: x["first_time"])[:5]

    # 2. First-to-second track: yesterday's 1-board stocks sorted by first limit-up time
    first_boards = [x for x in normalized if x["limit_times"] == 1]
    first_boards.sort(key=lambda x: (x["first_time"], x["code"]))

    # 3. 4-platform composite hot rank
    hot = fetch_composite_hot_rank(force=force)
    hot_items = [
        {
            "code": it["code"],
            "name": it["name"],
            "rank": it["rank"],
            "platform_count": it["platform_count"],
            "ranks": it["ranks"],
            "platforms": it["platforms"],
            "tag": f"人气#{it['rank']}",
        }
        for it in (hot.get("items") or [])[:15]
    ]

    return {
        "ladder_date": ladder_date,
        "max_height": heights[0] if heights else (1 if normalized else 0),
        "second_height": heights[1] if len(heights) > 1 else None,
        "high_board": high_board[:12],
        "high_board_default": high_board[:5],
        "first_to_second": first_boards[:80],
        "first_to_second_default": first_boards[:5],
        "hot_rank": {
            "updated_at": hot.get("updated_at"),
            "active_sources": hot.get("active_sources") or [],
            "source_status": hot.get("source_status") or {},
            "items": hot_items,
            "top5": hot_items[:5],
        },
    }


def fetch_batch_intraday_charts(
    symbols: list[str],
    period: str = "min",
    force: bool = False,
) -> dict[str, Any]:
    """Fetch 1-minute intraday timeshare concurrently for up to 6 stocks/indices."""
    clean: list[str] = []
    seen: set[str] = set()
    for raw in symbols:
        s = str(raw or "").strip().upper()
        if not s or s in seen:
            continue
        seen.add(s)
        clean.append(s)
        if len(clean) >= 6:
            break

    if not clean:
        return {"status": "empty", "items": []}

    results_by_sym: dict[str, dict[str, Any]] = {}
    with ThreadPoolExecutor(max_workers=min(6, len(clean))) as ex:
        futs = {ex.submit(fetch_intraday_chart, sym, period, None, force): sym for sym in clean}
        for fut in as_completed(futs):
            sym = futs[fut]
            try:
                results_by_sym[sym] = fut.result()
            except Exception as e:
                results_by_sym[sym] = {"status": "error", "symbol": sym, "error": str(e), "points": []}

    # Enrich with latest quote snapshot (amount, turnover, limit status) in one batch call
    quotes: dict[str, Any] = {}
    try:
        quotes = fetch_batch_quotes(clean) or {}
    except Exception:
        quotes = {}

    ordered: list[dict[str, Any]] = []
    for sym in clean:
        ch = results_by_sym.get(sym) or {"status": "error", "symbol": sym, "points": []}
        q = quotes.get(sym) or quotes.get(sym.upper()) or {}
        if q:
            ch = {
                **ch,
                "amount_yi": q.get("amount_yi"),
                "turnover": q.get("turnover"),
                "high": q.get("high"),
                "low": q.get("low"),
            }
            if ch.get("price") is None and q.get("price") is not None:
                ch["price"] = q.get("price")
            if ch.get("pct_chg") is None and q.get("pct_chg") is not None:
                ch["pct_chg"] = q.get("pct_chg")
            if (not ch.get("name") or ch.get("name") == sym) and q.get("name"):
                ch["name"] = q.get("name")
        ordered.append(ch)

    return {
        "status": "ok",
        "period": period,
        "count": len(ordered),
        "items": ordered,
    }
