"""Resilient external feed fetchers with last-good-snapshot disk fallback.

Solves all live feed issues observed on Seoul production:
1. Fast news (资讯雷达): never caches errors; falls back to last-good disk snapshot.
2. Global assets (全球资产): Tencent + Sina + Eastmoney push2 fallback so Gold/WTI/Copper/A50/CNH work from overseas IPs.
3. ERP & 10Y China Treasury yield: CSI + Eastmoney bounded fetch + 12h disk snapshot fallback.
4. Live stock quote + multi-period K-line + Chan/DiNapoli technical analysis without Streamlit dependency.
"""
from __future__ import annotations

from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from html import unescape
import json
import os
from pathlib import Path
import re
import threading
import time
import urllib.parse
import urllib.request
from typing import Any

import numpy as np
import pandas as pd
try:
    import requests as _requests
    from requests.adapters import HTTPAdapter as _HTTPAdapter
except ImportError:
    _requests = None
    _HTTPAdapter = None

from api import fast_json
from api.store import ROOT, round_num

CST = timezone(timedelta(hours=8))
_UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
_UA_SINA = {**_UA, "Referer": "https://finance.sina.com.cn"}
_UA_EM = {**_UA, "Referer": "https://quote.eastmoney.com/"}

_FEED_DIR = Path(os.environ.get("QP_CACHE_DIR") or (ROOT / "quantplay" / ".cache")) / "web_feeds"
_mem_lock = threading.Lock()
_mem_cache: OrderedDict[str, tuple[float, Any]] = OrderedDict()
_MEM_CACHE_MAX = 512
_ORIG_URLOPEN = urllib.request.urlopen
_FEED_SESSION_LOCK = threading.Lock()
_FEED_SESSION = None


def _get_feed_session():
    global _FEED_SESSION
    if _requests is None:
        return None
    if _FEED_SESSION is not None:
        return _FEED_SESSION
    with _FEED_SESSION_LOCK:
        if _FEED_SESSION is None:
            s = _requests.Session()
            adapter = _HTTPAdapter(pool_connections=24, pool_maxsize=48, max_retries=0)
            s.mount("https://", adapter)
            s.mount("http://", adapter)
            _FEED_SESSION = s
    return _FEED_SESSION


def _mem_put(key: str, ts: float, value: Any) -> None:
    """Thread-safe LRU insertion (replaces nuclear _mem_cache.clear() wipes)."""
    with _mem_lock:
        _mem_cache[key] = (ts, value)
        _mem_cache.move_to_end(key)
        while len(_mem_cache) > _MEM_CACHE_MAX:
            _mem_cache.popitem(last=False)


def _now_iso() -> str:
    return datetime.now(CST).isoformat(timespec="seconds")


def _http_get(url: str, headers: dict | None = None, encoding: str = "utf-8", timeout: float = 6.0) -> str:
    if _requests is not None and urllib.request.urlopen is _ORIG_URLOPEN:
        sess = _get_feed_session()
        resp = sess.get(url, headers=headers or _UA, timeout=timeout)
        resp.raise_for_status()
        return resp.content.decode(encoding, errors="ignore")
    req = urllib.request.Request(url, headers=headers or _UA)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode(encoding, errors="ignore")


def _read_disk_snapshot(name: str) -> dict | None:
    p = _FEED_DIR / f"{name}.json"
    try:
        data = fast_json.loads(p.read_bytes())
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def _write_disk_snapshot(name: str, payload: dict) -> None:
    try:
        _FEED_DIR.mkdir(parents=True, exist_ok=True)
        p = _FEED_DIR / f"{name}.json"
        tmp = p.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp")
        tmp.write_bytes(fast_json.dumps_bytes(payload))
        tmp.replace(p)
    except OSError:
        pass


# ==================== 1. Fast News (7x24 资讯雷达) ====================

def get_fast_news(force: bool = False, limit: int = 40) -> dict:
    ttl = 30.0
    now = time.monotonic()
    if not force:
        with _mem_lock:
            hit = _mem_cache.get("fast_news")
            if hit and now - hit[0] < ttl:
                return hit[1]

    url = (
        "https://np-listapi.eastmoney.com/comm/web/getFastNewsList"
        f"?client=web&biz=web_724&fastColumn=102&sortEnd=&pageSize={min(max(limit, 10), 60)}&req_trace=1"
    )
    try:
        payload = json.loads(_http_get(url, _UA_EM, timeout=6.0))
        rows = payload.get("data", {}).get("fastNewsList", [])
        unique: dict[str, dict] = {}
        for row in rows:
            code = str(row.get("code", ""))
            title = unescape(re.sub(r"<[^>]*>", "", str(row.get("title", "")))).strip()
            summary = unescape(re.sub(r"<[^>]*>", "", str(row.get("digest", "") or ""))).strip()
            if code.isdigit() and title:
                unique[code] = {
                    "id": code,
                    "title": title,
                    "summary": summary[:160] if summary and summary != title else "",
                    "time": str(row.get("showTime", "")),
                    "url": f"https://finance.eastmoney.com/a/{code}.html",
                }
        items = sorted(unique.values(), key=lambda r: r["time"], reverse=True)
        if items:
            result = {
                "status": "ok",
                "stale": False,
                "source": "东方财富 7×24 快讯",
                "fetched_at": _now_iso(),
                "items": items,
            }
            with _mem_lock:
                _mem_cache["fast_news"] = (now, result)
            _write_disk_snapshot("fast_news", result)
            _append_rolling_7d_news(items)
            return result
    except Exception:
        pass

    # Fallback to last-good disk snapshot (never return empty cache!)
    snap = _read_disk_snapshot("fast_news")
    if snap and snap.get("items"):
        return {**snap, "stale": True, "note": "实时快讯接口短暂超时，当前展示最近有效快照"}
    return {
        "status": "unavailable",
        "stale": True,
        "source": "东方财富 7×24 快讯",
        "fetched_at": "",
        "items": [],
        "note": "快讯源暂不可达，请点击刷新重试。",
    }


def get_fast_news_cached_or_bg(limit: int = 12) -> dict:
    """Return memory/disk cached fast news immediately (<1ms) and refresh in background if stale."""
    now = time.monotonic()
    with _mem_lock:
        hit = _mem_cache.get("fast_news")
        if hit and now - hit[0] < 90.0:
            return hit[1]
        bg_key = "_fast_news_bg_ts"
        last_bg = _mem_cache.get(bg_key, (0.0, None))[0]
        should_spawn = (now - last_bg) > 30.0
        if should_spawn:
            _mem_cache[bg_key] = (now, True)
    if should_spawn:
        threading.Thread(target=get_fast_news, kwargs={"force": True, "limit": 40}, daemon=True).start()
    snap = _read_disk_snapshot("fast_news")
    if snap and snap.get("items"):
        return snap
    return {"status": "loading", "stale": False, "items": []}


# ==================== 1b. 7-Day Lightweight Rolling News Archive & On-Demand Stock Notices ====================

_archive_lock = threading.Lock()


def _append_rolling_7d_news(new_items: list[dict]) -> None:
    """Maintain a tiny (~1.5 MB) 7-day rolling fast-news archive on disk (zero DB overhead)."""
    if not new_items:
        return
    cutoff = (datetime.now(CST) - timedelta(days=7)).strftime("%Y-%m-%d %H:%M:%S")
    with _archive_lock:
        existing = (_read_disk_snapshot("news_archive_7d") or {}).get("items") or []
        by_id: dict[str, dict] = {}
        for row in existing + new_items:
            if not isinstance(row, dict) or not row.get("id"):
                continue
            t = str(row.get("time") or "")
            if t and t < cutoff:
                continue
            by_id[str(row["id"])] = {
                "id": str(row["id"]),
                "title": str(row.get("title") or ""),
                "summary": str(row.get("summary") or "")[:160],
                "time": t,
                "url": str(row.get("url") or ""),
            }
        merged = sorted(by_id.values(), key=lambda r: r["time"], reverse=True)[:5000]
        _write_disk_snapshot("news_archive_7d", {"updated_at": _now_iso(), "count": len(merged), "items": merged})


_news_pool_lock = threading.Lock()
_news_pool_cache: tuple[tuple, list[dict], list[str], int, str] = ((), [], [], 0, "")


def _file_rev(name: str) -> tuple[int, int] | None:
    p = _FEED_DIR / f"{name}.json"
    try:
        st = p.stat()
        return (st.st_mtime_ns, st.st_size)
    except OSError:
        return None


def _merge_news_pool_indexed() -> tuple[list[dict], list[str], int, str]:
    """Memoized 7-day rolling news pool + pre-lowercased search blobs (<0.1ms vs 24ms disk JSON parse)."""
    global _news_pool_cache
    rev = (str(_FEED_DIR), _file_rev("news_archive_7d"), _file_rev("fast_news"))
    with _news_pool_lock:
        if _news_pool_cache[0] == rev:
            return _news_pool_cache[1], _news_pool_cache[2], _news_pool_cache[3], _news_pool_cache[4]
    arch = _read_disk_snapshot("news_archive_7d") or {}
    live = _read_disk_snapshot("fast_news") or {}
    arch_items = arch.get("items") or []
    live_items = live.get("items") or []
    by_key: dict[str, dict] = {}
    for row in list(live_items) + list(arch_items):
        if not isinstance(row, dict):
            continue
        title = str(row.get("title") or "").strip()
        if not title:
            continue
        rid = str(row.get("id") or "").strip()
        key = rid or title[:64]
        if key not in by_key:
            by_key[key] = {
                "id": rid or key,
                "title": title,
                "summary": str(row.get("summary") or "")[:200],
                "time": str(row.get("time") or ""),
                "url": str(row.get("url") or ""),
                "source": str(row.get("source") or "财联社/东财快讯"),
            }
    merged = sorted(by_key.values(), key=lambda r: r.get("time") or "", reverse=True)
    blobs = [f"{r['title']} {r['summary']}".casefold() for r in merged]
    updated_at = str(live.get("fetched_at") or arch.get("updated_at") or "")
    cnt = len(merged)
    with _news_pool_lock:
        _news_pool_cache = (rev, merged, blobs, cnt, updated_at)
    return merged, blobs, cnt, updated_at


def _merge_news_pool() -> tuple[list[dict], int, str]:
    merged, _, cnt, updated_at = _merge_news_pool_indexed()
    return merged, cnt, updated_at


def _valid_news_kw(raw: str) -> str:
    s = str(raw or "").strip()
    if not s:
        return ""
    # Allow single CJK character (e.g. 猪/铜/锂/煤), require >=2 chars for pure ASCII
    has_cjk = any("\u4e00" <= ch <= "\u9fff" for ch in s)
    if has_cjk or len(s) >= 2:
        return s
    return ""


def search_rolling_7d_news(keywords: list[str], limit: int = 15) -> dict[str, Any]:
    """Search the in-RAM cached 7-day rolling fast-news archive (<0.2ms, zero disk I/O)."""
    kws = []
    for k in keywords:
        vk = _valid_news_kw(k)
        if vk and vk.casefold() not in kws:
            kws.append(vk.casefold())
    items, blobs, total_cnt, updated_at = _merge_news_pool_indexed()
    matched = []
    if kws:
        for row, blob in zip(items, blobs):
            hit_kw = next((k for k in kws if k in blob), None)
            if hit_kw:
                matched.append({**row, "matched_keyword": hit_kw})
                if len(matched) >= limit:
                    break
    return {
        "archive_count": total_cnt,
        "updated_at": updated_at,
        "items": matched,
    }


_DIGEST_HIGH_IMPACT_KEYWORDS: tuple[tuple[str, int, str], ...] = (
    ("中央经济工作会议", 5, "宏观政策"),
    ("政治局", 5, "宏观政策"),
    ("国务院", 4, "宏观政策"),
    ("证监会", 4, "监管政策"),
    ("央行", 4, "货币政策"),
    ("人民银行", 4, "货币政策"),
    ("降准", 5, "货币政策"),
    ("降息", 5, "货币政策"),
    ("LPR", 4, "货币政策"),
    ("财政部", 4, "财政政策"),
    ("发改委", 3, "产业政策"),
    ("工信部", 3, "产业政策"),
    ("美联储", 4, "海外宏观"),
    ("日本央行", 4, "海外宏观"),
    ("欧洲央行", 3, "海外宏观"),
    ("加息", 4, "海外宏观"),
    ("关税", 4, "贸易政策"),
    ("出口管制", 4, "地缘科技"),
    ("制裁", 3, "地缘科技"),
    ("稳市", 4, "市场政策"),
    ("平准", 4, "市场政策"),
    ("回购", 2, "公司事件"),
    ("并购", 3, "并购重组"),
    ("重组", 3, "并购重组"),
    ("业绩预告", 3, "财报业绩"),
    ("涨价", 3, "行业景气"),
    ("订单", 2, "行业景气"),
    ("中标", 2, "行业景气"),
    ("算力", 2, "科技主线"),
    ("半导体", 2, "科技主线"),
    ("芯片", 2, "科技主线"),
    ("机器人", 2, "科技主线"),
    ("固态电池", 2, "新能源"),
    ("AI", 2, "科技主线"),
    ("ETF", 2, "资金动向"),
    ("A股", 2, "市场动态"),
)


def get_news_digest(hours: int = 24, limit: int = 15) -> dict[str, Any]:
    """Build a deduplicated, impact-ranked digest of market-moving news over the last N hours."""
    hrs = min(max(int(hours or 24), 1), 168)
    lim = min(max(int(limit or 15), 1), 40)
    cutoff = (datetime.now(CST) - timedelta(hours=hrs)).strftime("%Y-%m-%d %H:%M:%S")
    items, total_cnt, updated_at = _merge_news_pool()

    scored: list[tuple[int, str, dict[str, Any]]] = []
    seen_titles: set[str] = set()
    window_total = 0

    for row in items:
        t = str(row.get("time") or "")
        if t and t < cutoff:
            continue
        window_total += 1
        title = str(row.get("title") or "").strip()
        summary = str(row.get("summary") or "").strip()
        norm_t = "".join(ch for ch in (title or summary[:30]) if ch.isalnum())[:24].casefold()
        if norm_t and norm_t in seen_titles:
            continue

        blob = f"{title} {summary}"
        score = 0
        tags: list[str] = []
        lv = str(row.get("level") or row.get("importance") or "").lower()
        if lv in ("1", "2", "high", "important", "red", "top"):
            score += 3
        for kw, wt, cat in _DIGEST_HIGH_IMPACT_KEYWORDS:
            if kw.casefold() in blob.casefold():
                score += wt
                if cat not in tags:
                    tags.append(cat)
        if score <= 0:
            continue
        if norm_t:
            seen_titles.add(norm_t)
        scored.append((
            score,
            t,
            {
                "time": t,
                "title": title,
                "content": summary[:200],
                "source": row.get("source"),
                "impact_score": score,
                "impact_tags": tags[:4],
            },
        ))

    scored.sort(key=lambda x: (-x[0], x[1]), reverse=False)
    # Sort by descending score, then descending time
    scored.sort(key=lambda x: (x[0], x[1]), reverse=True)
    top_items = [x[2] for x in scored[:lim]]
    return {
        "hours": hrs,
        "cutoff_time": cutoff,
        "archive_count": total_cnt,
        "window_total": window_total,
        "updated_at": updated_at,
        "count": len(top_items),
        "items": top_items,
    }


def search_news_smart(
    query: str = "",
    extra_keywords: list[str] | None = None,
    limit: int = 10,
) -> dict[str, Any]:
    """Smart search across live fast news + 7-day archive for Ctrl+K & Toolbox News.

    - Supports direct text, multi-token queries (e.g. '固态电池 宁德'), and expanded
      stock/sector names (e.g. searching '600519' or 'gzmt' also matches '贵州茅台').
    - Ranks full-phrase & title matches above summary-only & secondary-keyword hits,
      breaking ties by recency.
    """
    items, total_cnt, updated_at = _merge_news_pool()
    q_raw = str(query or "").strip()
    if not q_raw and not extra_keywords:
        return {
            "archive_count": total_cnt,
            "updated_at": updated_at,
            "keywords": [],
            "items": items[:limit],
        }

    primary_phrase = _valid_news_kw(q_raw)
    tokens: list[str] = []
    for tok in re.split(r"[\s,，、/+]+", q_raw):
        vt = _valid_news_kw(tok)
        if vt and vt.casefold() not in [t.casefold() for t in tokens]:
            tokens.append(vt)

    secondary: list[str] = []
    for ek in (extra_keywords or []):
        ve = _valid_news_kw(ek)
        if ve and ve.casefold() not in [t.casefold() for t in tokens] and ve.casefold() != primary_phrase.casefold():
            secondary.append(ve)

    scored: list[tuple[int, str, dict]] = []
    p_low = primary_phrase.casefold() if primary_phrase else ""
    tok_lows = [(t, t.casefold()) for t in tokens]
    sec_lows = [(s, s.casefold()) for s in secondary[:4]]

    for row in items:
        title_l = str(row.get("title") or "").casefold()
        summ_l = str(row.get("summary") or "").casefold()
        blob = f"{title_l} {summ_l}"
        score = 99
        hit_kw = ""

        if p_low and p_low in title_l:
            score, hit_kw = 0, primary_phrase
        elif len(tok_lows) > 1 and all(tl in title_l for _, tl in tok_lows):
            score, hit_kw = 1, primary_phrase
        elif len(tok_lows) > 1 and all(tl in blob for _, tl in tok_lows):
            score, hit_kw = 2, primary_phrase
        elif p_low and p_low in summ_l:
            score, hit_kw = 3, primary_phrase
        else:
            for orig, tl in tok_lows:
                if tl in title_l:
                    score, hit_kw = 4, orig
                    break
            if score == 99:
                for orig, sl in sec_lows:
                    if sl in title_l:
                        score, hit_kw = 5, orig
                        break
            if score == 99:
                for orig, tl in tok_lows:
                    if tl in summ_l:
                        score, hit_kw = 6, orig
                        break
            if score == 99:
                for orig, sl in sec_lows:
                    if sl in summ_l:
                        score, hit_kw = 7, orig
                        break

        if score < 99:
            scored.append((score, str(row.get("time") or ""), {**row, "matched_keyword": hit_kw}))

    scored.sort(key=lambda x: (x[0], -int(re.sub(r"\D", "", x[1])[:14] or 0)))
    used_kws = ([primary_phrase] if primary_phrase else []) + [s for s in secondary[:3]]
    return {
        "archive_count": total_cnt,
        "updated_at": updated_at,
        "keywords": used_kws,
        "items": [r for _, _, r in scored[:limit]],
    }


def fetch_stock_notices(raw_symbol: str, page_size: int = 12) -> dict[str, Any]:
    """On-demand per-stock official exchange announcements (10-min memory cache, 0 idle CPU)."""
    code6 = re.sub(r"\D", "", str(raw_symbol or ""))[:6]
    if len(code6) != 6:
        return {"status": "unavailable", "items": []}
    cache_key = f"notices:{code6}"
    now = time.monotonic()
    with _mem_lock:
        hit = _mem_cache.get(cache_key)
        if hit and now - hit[0] < 600.0:
            return hit[1]

    url = (
        "https://np-anotice-stock.eastmoney.com/api/security/ann"
        f"?sr=-1&page_size={min(max(page_size, 5), 20)}&page_index=1&ann_type=A&stock_list={code6}&f_node=0&s_node=0"
    )
    cutoff_7d = (datetime.now(CST) - timedelta(days=7)).strftime("%Y-%m-%d")
    try:
        d = json.loads(_http_get(url, _UA_EM, timeout=6.0))
        rows = (d.get("data") or {}).get("list") or []
        items = []
        for r in rows:
            art = str(r.get("art_code") or "")
            dt_s = str(r.get("notice_date") or "")[:10]
            title = str(r.get("title") or "").strip()
            cols = [c.get("column_name") for c in (r.get("columns") or []) if isinstance(c, dict) and c.get("column_name")]
            if title:
                items.append({
                    "id": art or f"{code6}_{dt_s}_{len(items)}",
                    "date": dt_s,
                    "within_7d": bool(dt_s and dt_s >= cutoff_7d),
                    "title": title,
                    "category": cols[0] if cols else "公司公告",
                    "url": f"https://data.eastmoney.com/notices/detail/{code6}/{art}.html" if art else f"https://data.eastmoney.com/notices/stock/{code6}.html",
                })
        res = {"status": "ok", "fetched_at": _now_iso(), "items": items}
        _mem_put(cache_key, now, res)
        return res
    except Exception:
        return {"status": "unavailable", "fetched_at": "", "items": []}


def start_news_archive_daemon() -> None:
    """Ultra-lightweight background loop (every 10 min) keeping the 7-day news archive fresh."""
    def _loop():
        while True:
            try:
                get_fast_news(force=True, limit=50)
            except Exception:
                pass
            time.sleep(600)
    threading.Thread(target=_loop, daemon=True, name="chilam-news-archive").start()


# ==================== 2. Global Core Assets (全球资产，多源兜底) ====================

GLOBAL_META = [
    ("ndx", "纳斯达克 100", "美股指数", "num", "usNDX", None, "100.NDX"),
    ("inx", "标普 500", "美股指数", "num", "usINX", None, "100.SPX"),
    ("dji", "道琼斯工业", "美股指数", "num", "usDJI", None, "100.DJIA"),
    ("hsi", "恒生指数", "港股指数", "num", "hkHSI", None, "100.HSI"),
    ("a50", "富时中国 A50", "股指期货", "num", None, "hf_CHA50CFD", "104.CN00Y"),
    ("cnh", "美元/离岸人民币", "汇率", "fx", None, "fx_susdcnh", "133.USDCNH"),
    ("xau", "现货黄金", "贵金属", "usd_oz", None, "hf_XAU", "101.GC00Y"),
    ("cl", "WTI 原油", "能源", "usd_bbl", None, "hf_CL", "102.CL00Y"),
    ("cu", "伦铜 / COMEX铜", "有色金属", "usd_ton", None, "hf_CAD", "109.LMECA"),
]


def _fetch_tx_global() -> dict[str, dict]:
    codes = {m[0]: m[4] for m in GLOBAL_META if m[4]}
    out: dict[str, dict] = {}
    try:
        txt = _http_get("https://qt.gtimg.cn/q=" + ",".join(codes.values()), _UA, encoding="gbk", timeout=5.0)
        rev = {v: k for k, v in codes.items()}
        for line in txt.splitlines():
            m = re.match(r'v_(\w+)="([^"]*)"', line.strip())
            if not m or not m.group(2):
                continue
            key = rev.get(m.group(1))
            p = m.group(2).split("~")
            if key and len(p) >= 33:
                price = round_num(p[3], 4)
                if price is not None:
                    out[key] = {
                        "price": price,
                        "pct": round_num(p[32], 2),
                        "chg": round_num(p[31], 2),
                        "ts": p[30],
                        "channel": "腾讯行情",
                    }
    except Exception:
        pass
    return out


def _fetch_sina_global() -> dict[str, dict]:
    codes = {m[0]: m[5] for m in GLOBAL_META if m[5]}
    out: dict[str, dict] = {}
    try:
        txt = _http_get("https://hq.sinajs.cn/list=" + ",".join(codes.values()), _UA_SINA, encoding="gbk", timeout=5.0)
        rev = {v: k for k, v in codes.items()}
        for line in txt.splitlines():
            m = re.match(r'var hq_str_(\w+)="([^"]*)"', line.strip())
            if not m or not m.group(2):
                continue
            key = rev.get(m.group(1))
            if not key:
                continue
            p = m.group(2).split(",")
            if m.group(1).startswith("fx_") and len(p) >= 18:
                price = round_num(p[8], 4)
                if price is not None:
                    out[key] = {"price": price, "pct": round_num(p[10], 2),
                                "chg": round_num(p[11], 4), "ts": f"{p[17]} {p[0]}", "channel": "新浪外汇"}
            elif len(p) >= 14:
                cur, prev = round_num(p[0], 4), round_num(p[7], 4)
                if cur is not None:
                    pct = round_num(((cur - prev) / prev * 100) if prev else None, 2)
                    out[key] = {"price": cur, "pct": pct,
                                "chg": round_num(cur - prev, 2) if prev is not None else None,
                                "ts": f"{p[12]} {p[6]}", "channel": "新浪期货"}
    except Exception:
        pass
    return out


def _fetch_em_global(missing_keys: set[str]) -> dict[str, dict]:
    """Eastmoney push2 fallback for any asset missed by Tencent/Sina (works reliably from Seoul)."""
    secids = {m[0]: m[6] for m in GLOBAL_META if m[0] in missing_keys and m[6]}
    if not secids:
        return {}
    out: dict[str, dict] = {}
    try:
        url = (
            "https://push2.eastmoney.com/api/qt/ulist.np/get"
            f"?fltt=2&fields=f2,f3,f4,f12,f13,f14,f124&secids={','.join(secids.values())}"
        )
        data = json.loads(_http_get(url, _UA_EM, timeout=6.0))
        rev = {v: k for k, v in secids.items()}
        for item in (data.get("data") or {}).get("diff") or []:
            secid = f"{item.get('f13')}.{item.get('f12')}"
            key = rev.get(secid)
            price = round_num(item.get("f2"), 4)
            if key and price is not None:
                ts_raw = item.get("f124")
                ts_str = datetime.fromtimestamp(ts_raw, CST).strftime("%Y-%m-%d %H:%M") if isinstance(ts_raw, (int, float)) and ts_raw > 1e9 else ""
                out[key] = {
                    "price": price,
                    "pct": round_num(item.get("f3"), 2),
                    "chg": round_num(item.get("f4"), 4),
                    "ts": ts_str,
                    "channel": "东方财富",
                }
    except Exception:
        pass
    return out


def get_global_assets(force: bool = False) -> dict:
    ttl = 120.0
    now = time.monotonic()
    if not force:
        with _mem_lock:
            hit = _mem_cache.get("global_assets")
            if hit and now - hit[0] < ttl:
                return hit[1]

    quotes: dict[str, dict] = {}
    with ThreadPoolExecutor(max_workers=2) as pool:
        f_tx = pool.submit(_fetch_tx_global)
        f_sina = pool.submit(_fetch_sina_global)
        quotes.update(f_tx.result())
        quotes.update(f_sina.result())

    missing = {m[0] for m in GLOBAL_META} - set(quotes)
    if missing:
        quotes.update(_fetch_em_global(missing))

    # Merge with last-good disk snapshot per missing asset so partial outages never erase valid history
    prev = _read_disk_snapshot("global_assets") or {}
    prev_map = {item["key"]: item for item in prev.get("items") or [] if item.get("price") is not None}

    items = []
    live_count = 0
    for key, name, group, unit, *_ in GLOBAL_META:
        q = quotes.get(key)
        if q:
            live_count += 1
            items.append({
                "key": key, "name": name, "group": group, "unit": unit,
                "price": q["price"], "pct": q["pct"], "chg": q["chg"],
                "ts": q["ts"], "channel": q["channel"], "stale": False,
            })
        elif key in prev_map:
            items.append({**prev_map[key], "stale": True})
        else:
            items.append({
                "key": key, "name": name, "group": group, "unit": unit,
                "price": None, "pct": None, "chg": None, "ts": "", "channel": "", "stale": True,
            })

    # Copper/Gold ratio if both present
    cu = next((i["price"] for i in items if i["key"] == "cu" and i["price"]), None)
    xau = next((i["price"] for i in items if i["key"] == "xau" and i["price"]), None)
    cu_gold = round_num(cu / xau, 3) if (cu and xau and xau > 0) else None

    result = {
        "status": "ok" if live_count > 0 else "stale",
        "live_count": live_count,
        "total": len(GLOBAL_META),
        "fetched_at": _now_iso(),
        "copper_gold_ratio": cu_gold,
        "items": items,
    }
    if live_count > 0:
        with _mem_lock:
            _mem_cache["global_assets"] = (now, result)
        _write_disk_snapshot("global_assets", result)
    return result


# ==================== 3. ERP & 10Y China Treasury Yield ====================

def _fetch_csi_pe(index_code: str = "000300", start_date: str = "20160101") -> list[dict]:
    end_date = datetime.now(CST).strftime("%Y%m%d")
    url = (
        "https://www.csindex.com.cn/csindex-home/perf/index-perf"
        f"?indexCode={index_code}&startDate={start_date}&endDate={end_date}"
    )
    try:
        d = json.loads(_http_get(url, {**_UA, "Referer": "https://www.csindex.com.cn/"}, timeout=10.0))
        out = []
        for it in d.get("data") or []:
            pe = round_num(it.get("peg"), 2)
            dt_raw = str(it.get("tradeDate", ""))
            if pe and pe > 0 and len(dt_raw) == 8:
                out.append({
                    "date": f"{dt_raw[:4]}-{dt_raw[4:6]}-{dt_raw[6:]}",
                    "close": round_num(it.get("close"), 2),
                    "pe": pe,
                })
        return out
    except Exception:
        return []


def _fetch_cn10y(min_year: int = 2016) -> dict[str, float]:
    out: dict[str, float] = {}
    try:
        for page in range(1, 7):
            url = (
                "https://datacenter.eastmoney.com/api/data/get?type=RPTA_WEB_TREASURYYIELD"
                "&sty=ALL&st=SOLAR_DATE&sr=-1&token=894050c76af8597a853f5b408b759f5d"
                f"&ps=500&p={page}"
            )
            d = json.loads(_http_get(url, _UA_EM, timeout=8.0))
            rows = (d.get("result") or {}).get("data") or []
            if not rows:
                break
            for r in rows:
                y10 = round_num(r.get("EMM00166466"), 4)
                dt_raw = str(r.get("SOLAR_DATE", ""))[:10]
                if y10 is not None and len(dt_raw) == 10 and dt_raw[:4] >= str(min_year):
                    out[dt_raw] = y10
            if str(rows[-1].get("SOLAR_DATE", ""))[:4] < str(min_year):
                break
    except Exception:
        pass
    return out


def get_erp_history(index_code: str = "000300", force: bool = False) -> dict:
    if index_code not in ("000300", "000905", "000852", "000016"):
        index_code = "000300"
    cache_key = f"erp_{index_code}"
    ttl = 21600.0
    now = time.monotonic()

    if not force:
        with _mem_lock:
            hit = _mem_cache.get(cache_key)
            if hit and now - hit[0] < ttl:
                return hit[1]
        snap = _read_disk_snapshot(cache_key)
        if snap and snap.get("series"):
            # Serve disk snapshot immediately if fetched within last 12h
            try:
                ts = datetime.fromisoformat(snap["fetched_at"])
                if (datetime.now(CST) - ts).total_seconds() < 43200:
                    with _mem_lock:
                        _mem_cache[cache_key] = (now, snap)
                    return snap
            except Exception:
                pass

    with ThreadPoolExecutor(max_workers=2) as pool:
        f_pe = pool.submit(_fetch_csi_pe, index_code, "20160101")
        f_bond = pool.submit(_fetch_cn10y, 2016)
        pe_hist = f_pe.result()
        bond_map = f_bond.result()

    if pe_hist and bond_map:
        bond_dates = sorted(bond_map)
        series = []
        bi = 0
        last_bond = None
        for it in pe_hist:
            d = it["date"]
            while bi < len(bond_dates) and bond_dates[bi] <= d:
                last_bond = bond_map[bond_dates[bi]]
                bi += 1
            if last_bond is None:
                continue
            ey = 100.0 / it["pe"]
            series.append({
                "date": d,
                "close": it["close"],
                "pe": it["pe"],
                "ey": round(ey, 2),
                "bond": round(last_bond, 3),
                "erp": round(ey - last_bond, 2),
            })
        if len(series) >= 60:
            erps = np.array([s["erp"] for s in series], dtype=float)
            cur = series[-1]
            mean_v = float(np.mean(erps))
            std_v = float(np.std(erps))
            pct_rank = float((erps < cur["erp"]).mean() * 100.0)
            result = {
                "status": "ok",
                "stale": False,
                "index_code": index_code,
                "fetched_at": _now_iso(),
                "latest": cur,
                "stats": {
                    "mean": round(mean_v, 2),
                    "std": round(std_v, 2),
                    "plus_1sd": round(mean_v + std_v, 2),
                    "minus_1sd": round(mean_v - std_v, 2),
                    "percentile": round(pct_rank, 1),
                    "samples": len(series),
                },
                # Downsample slightly for fast chart payload while keeping last 250 days full-res
                "series": series[::3] + series[-250:] if len(series) > 600 else series,
            }
            # Deduplicate tail overlap while preserving chronological order
            seen_d: set[str] = set()
            dedup = []
            for s in result["series"]:
                if s["date"] not in seen_d:
                    seen_d.add(s["date"])
                    dedup.append(s)
            result["series"] = dedup
            with _mem_lock:
                _mem_cache[cache_key] = (now, result)
            _write_disk_snapshot(cache_key, result)
            return result

    snap = _read_disk_snapshot(cache_key)
    if snap and snap.get("series"):
        return {**snap, "stale": True, "note": "外部估值接口暂时受限，展示最近有效归档快照"}
    return {
        "status": "unavailable",
        "stale": True,
        "index_code": index_code,
        "fetched_at": "",
        "latest": None,
        "stats": None,
        "series": [],
        "note": "中证指数 PE-TTM 或 10 年期国债收益率接口暂不可用，请稍后重试。",
    }


# ==================== 4. Live Quote + Multi-Period K-line + Tech Analysis ====================

def to_tx_symbol(raw: str) -> tuple[str, str]:
    """Convert 600519.SH / 000001.SZ / 920092.BJ / AAPL / 00700.HK into (tx_code, market_type)."""
    s = str(raw or "").strip().upper()
    m = re.fullmatch(r"(\d{6})\.(SH|SZ|BJ)", s)
    if m:
        num, ex = m.group(1), m.group(2)
        mk = "BJ_SHARE" if ex == "BJ" else "A_SHARE"
        return f"{ex.lower()}{num}", mk
    m2 = re.fullmatch(r"(SH|SZ|BJ)(\d{6})", s)
    if m2:
        ex, num = m2.group(1), m2.group(2)
        mk = "BJ_SHARE" if ex == "BJ" else "A_SHARE"
        return f"{ex.lower()}{num}", mk
    if re.fullmatch(r"\d{6}", s):
        ex = (
            "bj"
            if s.startswith(("43", "83", "87", "88", "899", "92"))
            else "sh"
            if s.startswith(("11", "5", "6", "9"))
            else "sz"
        )
        return f"{ex}{s}", ("BJ_SHARE" if ex == "bj" else "A_SHARE")
    m_hk = re.fullmatch(r"(?:HK)?(\d{5})(?:\.HK)?", s)
    if m_hk:
        return f"hk{m_hk.group(1)}", "HK_SHARE"
    if re.fullmatch(r"[A-Z]{1,6}(?:\.[A-Z]{1,2})?", s):
        return f"us{s}", "US_SHARE"
    return s.lower(), "A_SHARE"


def fetch_batch_quotes(symbols: list[str], ttl: float = 30.0) -> dict[str, dict]:
    """Fast 30s-cached Tencent batch quote for ETFs or any codes absent from market-live.json."""
    clean = [s.strip().upper() for s in symbols if s and str(s).strip()]
    if not clean:
        return {}
    key_map = {}
    for s in clean[:80]:
        tx, _ = to_tx_symbol(s)
        if tx:
            key_map[tx] = s
    if not key_map:
        return {}
    cache_key = "batch_q:" + ",".join(sorted(key_map))
    now = time.monotonic()
    with _mem_lock:
        hit = _mem_cache.get(cache_key)
        if hit and now - hit[0] < ttl:
            return hit[1]
    out: dict[str, dict] = {}
    try:
        txt = _http_get("https://qt.gtimg.cn/q=" + ",".join(key_map.keys()), _UA, encoding="gbk", timeout=3.5)
        for line in txt.splitlines():
            m = re.match(r'v_(\w+)="([^"]*)"', line.strip())
            if not m or not m.group(2):
                continue
            orig = key_map.get(m.group(1))
            p = m.group(2).split("~")
            if orig and len(p) >= 33:
                price = round_num(p[3], 3)
                pct = round_num(p[32], 2)
                amt_wan = round_num(p[37], 2) if len(p) > 37 else None
                amt_yi = round(amt_wan / 10000.0, 3) if amt_wan is not None else None
                if price is not None:
                    out[orig] = {
                        "price": price,
                        "pct_chg": pct,
                        "amount_yi": amt_yi,
                        "quote_time": p[30],
                    }
    except Exception:
        pass
    if out:
        _mem_put(cache_key, now, out)
    return out


def fetch_live_quote(raw_symbol: str) -> dict:
    tx, market = to_tx_symbol(raw_symbol)
    try:
        txt = _http_get(f"https://qt.gtimg.cn/q={tx}", _UA, encoding="gbk", timeout=5.0)
        m = re.search(r'="([^"]+)"', txt)
        if not m:
            return {"status": "unavailable", "symbol": raw_symbol}
        p = m.group(1).split("~")
        if len(p) < 38:
            return {"status": "unavailable", "symbol": raw_symbol}
        price = round_num(p[3], 3)
        prev_close = round_num(p[4], 3)
        open_p = round_num(p[5], 3)
        high_p = round_num(p[33], 3) if len(p) > 33 else None
        low_p = round_num(p[34], 3) if len(p) > 34 else None
        pct = round_num(p[32], 2)
        chg = round_num(p[31], 3)
        vol = round_num(p[6], 0)
        amt_wan = round_num(p[37], 2) if len(p) > 37 else None
        turnover = round_num(p[38], 2) if len(p) > 38 else None
        pe_ttm = round_num(p[39], 2) if len(p) > 39 else None
        circ_mv = round_num(p[44], 2) if len(p) > 44 else None
        total_mv = round_num(p[45], 2) if len(p) > 45 else None
        pb = round_num(p[46], 2) if len(p) > 46 else None
        return {
            "status": "ok",
            "symbol": raw_symbol,
            "tx_code": tx,
            "market": market,
            "name": p[1],
            "price": price,
            "prev_close": prev_close,
            "open": open_p,
            "high": high_p,
            "low": low_p,
            "pct_chg": pct,
            "chg": chg,
            "volume": vol,
            "amount_yi": round_num(amt_wan / 10000.0, 2) if amt_wan is not None else None,
            "turnover": turnover,
            "pe_ttm": pe_ttm,
            "pb": pb,
            "circ_mv_yi": circ_mv,
            "total_mv_yi": total_mv,
            "quote_time": p[30],
        }
    except Exception:
        return {"status": "unavailable", "symbol": raw_symbol}


def fetch_kline_and_tech(raw_symbol: str, period: str = "day", count: int = 240, with_tech: bool = True) -> dict:
    """Fetch forward-adjusted K-line bars and run pure-Python Chan + DiNapoli tech analysis."""
    tx, market = to_tx_symbol(raw_symbol)
    period = period if period in ("day", "week", "month", "m5", "m15", "m30", "m60") else "day"
    bars: list[dict] = []

    try:
        if period in ("m5", "m15", "m30", "m60") and market == "A_SHARE":
            url = f"https://ifzq.gtimg.cn/appstock/app/kline/mkline?param={tx},{period},,{min(count, 320)}"
            d = json.loads(_http_get(url, _UA, timeout=6.0))
            raw_bars = (d.get("data") or {}).get(tx, {}).get(period) or []
            for row in raw_bars:
                if len(row) >= 6:
                    dt_s = str(row[0])
                    if len(dt_s) == 12:
                        dt_s = f"{dt_s[:4]}-{dt_s[4:6]}-{dt_s[6:8]} {dt_s[8:10]}:{dt_s[10:12]}"
                    bars.append({
                        "date": dt_s, "open": round_num(row[1], 3), "close": round_num(row[2], 3),
                        "high": round_num(row[3], 3), "low": round_num(row[4], 3), "vol": round_num(row[5], 2),
                    })
        else:
            p_api = period if period in ("day", "week", "month") else "day"
            if market == "BJ_SHARE":
                urls = [
                    f"https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?param={tx},{p_api},,,{min(count, 400)},qfq",
                ]
            elif market == "HK_SHARE":
                urls = [
                    f"https://web.ifzq.gtimg.cn/appstock/app/hkfqkline/get?param={tx},{p_api},,,{min(count, 400)},qfq",
                ]
            elif market == "US_SHARE":
                urls = [
                    f"https://web.ifzq.gtimg.cn/appstock/app/usfqkline/get?param={tx},{p_api},,,{min(count, 400)},qfq",
                ]
            else:
                # fqkline covers A-shares & SH indices/ETFs; SZ ETFs & convertible bonds need newfqkline / kline fallback
                urls = [
                    f"https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param={tx},{p_api},,,{min(count, 400)},qfq",
                    f"https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?param={tx},{p_api},,,{min(count, 400)},qfq",
                    f"https://web.ifzq.gtimg.cn/appstock/app/kline/kline?param={tx},{p_api},,,{min(count, 400)}",
                ]
            raw_bars = []
            for url in urls:
                try:
                    d = json.loads(_http_get(url, _UA, timeout=6.0))
                    node = (d.get("data") or {}).get(tx) or {}
                    raw_bars = node.get(f"qfq{p_api}") or node.get(p_api) or []
                    if raw_bars:
                        break
                except Exception:
                    continue
            for row in raw_bars:
                if len(row) >= 6:
                    bars.append({
                        "date": str(row[0]), "open": round_num(row[1], 3), "close": round_num(row[2], 3),
                        "high": round_num(row[3], 3), "low": round_num(row[4], 3), "vol": round_num(row[5], 2),
                    })
    except Exception:
        pass

    tech_summary: dict[str, Any] | None = None
    if with_tech and len(bars) >= 35:
        try:
            import tech_analysis as ta
            df = pd.DataFrame(bars).rename(columns={"date": "datetime"})
            for col in ("open", "close", "high", "low", "vol"):
                df[col] = pd.to_numeric(df[col], errors="coerce")
            res = ta.analyze(df)
            dates = [b["date"] for b in bars]
            raw_strokes = res.get("strokes") or []
            strokes = []
            for a, b in zip(raw_strokes, raw_strokes[1:]):
                i0, i1 = a.get("i"), b.get("i")
                if isinstance(i0, int) and isinstance(i1, int) and 0 <= i0 < len(dates) and 0 <= i1 < len(dates):
                    strokes.append({
                        "start_date": dates[i0], "start_price": round_num(a.get("price"), 3),
                        "end_date": dates[i1], "end_price": round_num(b.get("price"), 3),
                        "dir": "up" if (b.get("price") or 0) >= (a.get("price") or 0) else "down",
                    })
            pivots = []
            for pv in res.get("pivots") or []:
                i0, i1 = pv.get("start_i"), pv.get("end_i")
                if isinstance(i0, int) and isinstance(i1, int) and 0 <= i0 < len(dates) and 0 <= i1 < len(dates):
                    pivots.append({
                        "start_date": dates[i0], "end_date": dates[i1],
                        "zd": round_num(pv.get("zd"), 3), "zg": round_num(pv.get("zg"), 3),
                    })
            levels = []
            for lv in res.get("levels") or []:
                if isinstance(lv, dict) and lv.get("price") is not None:
                    levels.append({
                        "label": str(lv.get("label") or ""),
                        "price": round_num(lv.get("price"), 3),
                        "side": str(lv.get("side") or ""),
                        "gap_pct": round_num(lv.get("gap_pct"), 2),
                    })
            state = res.get("state") or {}
            tech_summary = {
                "chan_status": str(state.get("chan") or ""),
                "strokes": strokes[-24:],
                "pivots": pivots[-6:],
                "dinapoli_summary": str(state.get("dinapoli") or ""),
                "target_summary": str(state.get("target") or ""),
                "levels": levels[:10],
                "confluences": [
                    {"low": round_num(c.get("lo"), 3), "high": round_num(c.get("hi"), 3),
                     "price": round_num(c.get("price"), 3),
                     "label": " + ".join(c.get("members") or []) or "汇聚区"}
                    for c in (res.get("confluence") or [])[:4]
                ],
                "disclaimer": "自动结构识别仅描述历史价格位置与几何区间，不构成买卖建议。",
            }
        except Exception:
            tech_summary = None

    return {
        "status": "ok" if bars else "unavailable",
        "symbol": raw_symbol,
        "tx_code": tx,
        "market": market,
        "period": period,
        "bars": bars,
        "tech": tech_summary,
    }


def _is_cn_index_tx(tx: str) -> bool:
    return tx.startswith("sh000") or tx.startswith("sz399")


def _extract_qt_meta(qt_node: dict[str, Any], tx: str, fallback_symbol: str) -> dict[str, Any]:
    arr = qt_node.get(tx) if isinstance(qt_node, dict) else None
    if not isinstance(arr, list) or len(arr) < 5:
        return {"name": fallback_symbol, "price": None, "prev_close": None, "pct_chg": None, "quote_time": ""}
    price = round_num(arr[3], 3)
    prev_close = round_num(arr[4], 3)
    pct_chg = round_num(arr[32], 2) if len(arr) > 32 else None
    if pct_chg is None and price is not None and prev_close and prev_close > 0:
        pct_chg = round((price / prev_close - 1.0) * 100.0, 2)
    return {
        "name": str(arr[1] or fallback_symbol),
        "price": price,
        "prev_close": prev_close,
        "pct_chg": pct_chg,
        "quote_time": str(arr[30] or "") if len(arr) > 30 else "",
    }


def fetch_intraday_chart(
    raw_symbol: str,
    period: str = "min",
    trade_date: str | None = None,
    force: bool = False,
) -> dict[str, Any]:
    """Fetch 1-minute timeshare (分时) or small-level K-line (m5/m15) for indices & stocks."""
    sym = str(raw_symbol or "399001.SZ").strip().upper() or "399001.SZ"
    period = period if period in ("min", "m5", "m15") else "min"
    tx, market = to_tx_symbol(sym)
    is_index = _is_cn_index_tx(tx)

    cache_key = f"intraday_chart:{tx}:{period}:{trade_date or 'live'}"
    ttl = 15.0
    now = time.monotonic()
    if not force:
        with _mem_lock:
            hit = _mem_cache.get(cache_key)
            if hit and now - hit[0] < ttl:
                return hit[1]

    # For historical review dates on monitored broad-base indices, use recorded 1m resonance tape first
    today_str = datetime.now(CST).strftime("%Y-%m-%d")
    if period == "min" and trade_date and trade_date != today_str:
        try:
            from api import index_resonance
            if sym in index_resonance.INDEX_BY_TS:
                frames, _ = index_resonance.load_minute_tape(trade_date)
                spec = index_resonance.INDEX_BY_TS[sym]
                points = []
                prev_amt = 0.0
                prev_close = None
                for f in frames:
                    rec = (f.get("idx") or {}).get(sym)
                    if not rec or len(rec) < 3:
                        continue
                    price = round_num(rec[0], 3)
                    pct = round_num(rec[1], 2)
                    amt_yi = float(rec[2] or 0.0)
                    if price is None:
                        continue
                    if prev_close is None and pct is not None and (100.0 + pct) > 1e-6:
                        prev_close = round(price / (1.0 + pct / 100.0), 3)
                    amt_delta = round(max(0.0, amt_yi - prev_amt), 4) if points else round(max(0.0, amt_yi), 4)
                    prev_amt = amt_yi
                    points.append({
                        "t": str(f.get("t") or ""),
                        "price": price,
                        "avg_price": None,
                        "pct_chg": pct,
                        "vol": amt_delta,
                        "amount": amt_delta,
                    })
                if points:
                    last = points[-1]
                    result = {
                        "status": "ok",
                        "source": "resonance_tape",
                        "symbol": sym,
                        "tx_code": tx,
                        "name": spec["name"],
                        "is_index": True,
                        "period": "min",
                        "trade_date": trade_date,
                        "prev_close": prev_close,
                        "price": last["price"],
                        "pct_chg": last["pct_chg"],
                        "quote_time": last["t"],
                        "points": points,
                        "bars": [],
                    }
                    _mem_put(cache_key, now, result)
                    return result
        except Exception:
            pass

    if period == "min":
        # 1) Primary: Eastmoney push2 trends2 (never hits Tencent WAF on overseas hosts, includes exact per-min vol/amount/avg_price)
        em_secid = None
        if tx.startswith("sh") and len(tx) == 8:
            em_secid = f"1.{tx[2:]}"
        elif tx.startswith(("sz", "bj")) and len(tx) == 8:
            em_secid = f"0.{tx[2:]}"

        if em_secid:
            em_hosts = (
                "https://push2.eastmoney.com/api/qt/stock/trends2/get",
                "https://push2his.eastmoney.com/api/qt/stock/trends2/get",
            )
            for host_base in em_hosts:
                try:
                    em_url = (
                        f"{host_base}"
                        f"?secid={em_secid}"
                        f"&fields1=f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13"
                        f"&fields2=f51,f52,f53,f54,f55,f56,f57,f58"
                    )
                    ed = json.loads(_http_get(em_url, _UA_EM, timeout=4.0))
                    enode = ed.get("data") or {}
                    trends = enode.get("trends") or []
                    prev_close = round_num(enode.get("preClose"), 3)
                    em_name = str(enode.get("name") or sym).strip() or sym
                    fmt_date = today_str
                    points: list[dict[str, Any]] = []
                    for row_s in trends:
                        parts = str(row_s).split(",")
                        if len(parts) < 7:
                            continue
                        dt_s = parts[0].strip()
                        if len(dt_s) < 16:
                            continue
                        d_part = dt_s[:10]
                        t_str = dt_s[11:16]
                        if t_str < "09:30":
                            continue
                        fmt_date = d_part
                        price = round_num(parts[2], 3)
                        if price is None or price <= 0:
                            continue
                        vol_delta = max(0.0, float(parts[5] or 0.0))
                        amt_yuan = max(0.0, float(parts[6] or 0.0))
                        avg_p = round_num(parts[7], 3) if len(parts) > 7 and not is_index else None
                        if avg_p is not None and (avg_p <= 0 or not (0.75 * price <= avg_p <= 1.25 * price)):
                            avg_p = None
                        pct_chg = (
                            round((price / prev_close - 1.0) * 100.0, 2)
                            if prev_close and prev_close > 0
                            else None
                        )
                        points.append({
                            "t": t_str,
                            "price": price,
                            "avg_price": avg_p,
                            "pct_chg": pct_chg,
                            "vol": round(vol_delta, 2),
                            "amount": round(amt_yuan / 1e8, 4) if amt_yuan > 0 else 0.0,
                        })
                    if points:
                        last_pt = points[-1]
                        result = {
                            "status": "ok",
                            "source": "eastmoney_trends2",
                            "symbol": sym,
                            "tx_code": tx,
                            "name": em_name,
                            "is_index": is_index,
                            "period": "min",
                            "trade_date": fmt_date,
                            "prev_close": prev_close,
                            "price": last_pt["price"],
                            "pct_chg": last_pt["pct_chg"],
                            "quote_time": last_pt["t"],
                            "points": points,
                            "bars": [],
                        }
                        _mem_put(cache_key, now, result)
                        return result
                except Exception:
                    continue

        # 2) Fallback: Tencent minute query
        try:
            url = f"https://web.ifzq.gtimg.cn/appstock/app/minute/query?code={tx}"
            d = json.loads(_http_get(url, _UA, timeout=5.0))
            node = (d.get("data") or {}).get(tx) or {}
            meta = _extract_qt_meta(node.get("qt") or {}, tx, sym)
            min_node = node.get("data") if isinstance(node.get("data"), dict) else {}
            raw_date = str(min_node.get("date") or "")
            fmt_date = f"{raw_date[:4]}-{raw_date[4:6]}-{raw_date[6:8]}" if len(raw_date) == 8 else today_str
            raw_pts = min_node.get("data") or []
            prev_close = meta["prev_close"]

            points = []
            prev_vol = 0.0
            prev_amt = 0.0
            for line in raw_pts:
                parts = str(line).split()
                if len(parts) < 3:
                    continue
                hhmm = parts[0]
                if len(hhmm) != 4:
                    continue
                t_str = f"{hhmm[:2]}:{hhmm[2:]}"
                price = round_num(parts[1], 3)
                if price is None:
                    continue
                cum_vol = float(parts[2]) if parts[2] else 0.0
                cum_amt = float(parts[3]) if len(parts) > 3 and parts[3] else 0.0
                vol_delta = max(0.0, cum_vol - prev_vol) if points else max(0.0, cum_vol)
                amt_delta = max(0.0, cum_amt - prev_amt) if points else max(0.0, cum_amt)
                prev_vol = cum_vol
                prev_amt = cum_amt

                avg_price = None
                if not is_index and cum_vol > 0 and cum_amt > 0:
                    cand = cum_amt / (cum_vol * 100.0)
                    if price > 0 and 0.75 * price <= cand <= 1.25 * price:
                        avg_price = round(cand, 3)

                pct_chg = (
                    round((price / prev_close - 1.0) * 100.0, 2)
                    if prev_close and prev_close > 0
                    else None
                )
                points.append({
                    "t": t_str,
                    "price": price,
                    "avg_price": avg_price,
                    "pct_chg": pct_chg,
                    "vol": round(vol_delta, 2),
                    "amount": round(amt_delta / 1e8, 4) if amt_delta > 0 else 0.0,
                })

            result = {
                "status": "ok" if points else "unavailable",
                "source": "tencent_minute",
                "symbol": sym,
                "tx_code": tx,
                "name": meta["name"],
                "is_index": is_index,
                "period": "min",
                "trade_date": fmt_date,
                "prev_close": prev_close,
                "price": meta["price"] if meta["price"] is not None else (points[-1]["price"] if points else None),
                "pct_chg": meta["pct_chg"] if meta["pct_chg"] is not None else (points[-1]["pct_chg"] if points else None),
                "quote_time": meta["quote_time"] or (points[-1]["t"] if points else ""),
                "points": points,
                "bars": [],
            }
            if points:
                _mem_put(cache_key, now, result)
            return result
        except Exception:
            # 3) Last-resort stale cache hit so transient network blips never blank the screen
            with _mem_lock:
                stale = _mem_cache.get(cache_key)
                if stale and stale[1].get("points"):
                    return stale[1]
            return {
                "status": "unavailable",
                "source": "eastmoney_trends2+tencent_minute",
                "symbol": sym,
                "tx_code": tx,
                "name": sym,
                "is_index": is_index,
                "period": "min",
                "trade_date": trade_date or today_str,
                "prev_close": None,
                "price": None,
                "pct_chg": None,
                "quote_time": "",
                "points": [],
                "bars": [],
            }

    # Small-level K-line (m5 / m15)
    count = 96 if period == "m5" else 80
    bars: list[dict[str, Any]] = []
    meta = {"name": sym, "price": None, "prev_close": None, "pct_chg": None, "quote_time": ""}
    try:
        if market in ("A_SHARE", "BJ_SHARE"):
            url = f"https://ifzq.gtimg.cn/appstock/app/kline/mkline?param={tx},{period},,{count}"
            d = json.loads(_http_get(url, _UA, timeout=5.0))
            node = (d.get("data") or {}).get(tx) or {}
            meta = _extract_qt_meta(node.get("qt") or {}, tx, sym)
            raw_bars = node.get(period) or []
            for row in raw_bars:
                if len(row) >= 6:
                    dt_s = str(row[0])
                    if len(dt_s) == 12:
                        dt_s = f"{dt_s[:4]}-{dt_s[4:6]}-{dt_s[6:8]} {dt_s[8:10]}:{dt_s[10:12]}"
                    bars.append({
                        "date": dt_s,
                        "open": round_num(row[1], 3),
                        "close": round_num(row[2], 3),
                        "high": round_num(row[3], 3),
                        "low": round_num(row[4], 3),
                        "vol": round_num(row[5], 2),
                    })
    except Exception:
        pass

    bar_date = bars[-1]["date"][:10] if bars and len(bars[-1]["date"]) >= 10 else (trade_date or today_str)
    result = {
        "status": "ok" if bars else "unavailable",
        "source": "tencent_mkline",
        "symbol": sym,
        "tx_code": tx,
        "name": meta["name"],
        "is_index": is_index,
        "period": period,
        "trade_date": bar_date,
        "prev_close": meta["prev_close"],
        "price": meta["price"] if meta["price"] is not None else (bars[-1]["close"] if bars else None),
        "pct_chg": meta["pct_chg"],
        "quote_time": meta["quote_time"] or (bars[-1]["date"][11:16] if bars and len(bars[-1]["date"]) >= 16 else ""),
        "points": [],
        "bars": bars,
    }
    if bars:
        _mem_put(cache_key, now, result)
    return result


# ==================== 5. Real-Time Index & ETF Option Chain ====================

def _fmt_hhmmss(raw: Any) -> str:
    s = str(raw or "").strip()
    if s.isdigit():
        s = s.zfill(6)
        return f"{s[:2]}:{s[2:4]}:{s[4:6]}"
    return s


def _fetch_cffex_options_live() -> dict[str, Any] | None:
    """Real-time CFFEX index options (IO/HO/MO) via Eastmoney futsseapi (all ~660 contracts in 1 call)."""
    url = "https://futsseapi.eastmoney.com/list/option/221?orderBy=vol&sort=desc&pageSize=1000&pageIndex=0"
    d = json.loads(_http_get(url, _UA_EM, timeout=8.0))
    rows = d.get("list") or []
    if not rows:
        return None
    contracts: list[dict[str, Any]] = []
    latest_jysj = ""
    for r in rows:
        dm = str(r.get("dm") or "").strip()
        if not dm:
            continue
        m = re.match(r"([A-Z]+\d{4})-?([CP])-?(\d+(?:\.\d+)?)", dm)
        underlying = m.group(1) if m else dm[:6]
        cp = m.group(2) if m else ("C" if "购" in str(r.get("name") or "") else "P")
        strike = round_num(r.get("xqj"), 2)
        if strike is None and m:
            strike = round_num(m.group(3), 2)
        price = round_num(r.get("p"), 3)
        if price is None:
            price = round_num(r.get("zjsj"), 3) or round_num(r.get("qrspj"), 3)
        pct = round_num(r.get("zdf"), 2)
        vol = round_num(r.get("vol"), 0) or 0.0
        oi = round_num(r.get("ccl"), 0) or 0.0
        cje = round_num(r.get("cje"), 2)
        amt_yi = round(cje / 1e8, 4) if cje is not None else 0.0
        iv_raw = round_num(r.get("yhbdl"), 4)
        iv_pct = (
            round(iv_raw * 100.0, 2)
            if (iv_raw is not None and 0 < iv_raw < 2.0)
            else (round(iv_raw, 2) if (iv_raw is not None and iv_raw >= 2.0) else None)
        )
        delta = round_num(r.get("delta"), 3)
        theta = round_num(r.get("theta"), 2)
        spot = round_num(r.get("bddqj"), 2)
        jysj = _fmt_hhmmss(r.get("jysj"))
        if jysj > latest_jysj:
            latest_jysj = jysj
        contracts.append({
            "ts_code": f"{dm}.CFX",
            "name": str(r.get("name") or dm),
            "underlying": underlying,
            "expiry": str(r.get("dqr") or ""),
            "call_put": cp,
            "strike": strike,
            "close": price,
            "pct_chg": pct,
            "volume": vol,
            "oi": oi,
            "amount_yi": amt_yi,
            "iv": iv_pct,
            "delta": delta,
            "theta": theta,
            "spot": spot,
            "bid1": round_num(r.get("mrj"), 3),
            "ask1": round_num(r.get("mcj"), 3),
        })
    if not contracts:
        return None
    return {
        "status": "ok",
        "is_live": True,
        "source": "东财中金所实时期权",
        "exchange": "CFFEX",
        "trade_date": datetime.now(CST).strftime("%Y-%m-%d"),
        "quote_time": latest_jysj or datetime.now(CST).strftime("%H:%M:%S"),
        "note": "盘中实时现价、涨跌幅、成交量/持仓量（手）、成交额（亿元）、隐含波动率 IV 与 Delta/Theta。",
        "options": contracts,
    }


def _fetch_sse_options_live(tushare_fallback: list[dict[str, Any]] | None = None) -> dict[str, Any] | None:
    """Real-time SSE ETF options via official yunhq.sse.com.cn (including live open_interest)."""
    url = (
        "http://yunhq.sse.com.cn:32041/v1/sho/list/exchange/all"
        "?begin=0&end=1000&select=code,name,last,chg_rate,volume,amount,presetpx,contractid,open_interest"
    )
    d = json.loads(_http_get(url, {**_UA, "Referer": "http://www.sse.com.cn/"}, timeout=6.0))
    rows = d.get("list") or []
    if not rows:
        return None
    raw_date = str(d.get("date") or "")
    trade_date = f"{raw_date[:4]}-{raw_date[4:6]}-{raw_date[6:8]}" if len(raw_date) == 8 else datetime.now(CST).strftime("%Y-%m-%d")
    quote_time = _fmt_hhmmss(d.get("time"))

    ts_map: dict[str, dict[str, Any]] = {}
    for item in tushare_fallback or []:
        bare = str(item.get("ts_code") or "").split(".")[0]
        if bare:
            ts_map[bare] = item

    contracts: list[dict[str, Any]] = []
    for r in rows:
        if not isinstance(r, list) or len(r) < 8:
            continue
        code = str(r[0] or "").strip()
        if not code:
            continue
        name = str(r[1] or code)
        last_p = round_num(r[2], 4)
        preset = round_num(r[6], 4)
        price = last_p if (last_p is not None and last_p > 0) else preset
        pct = round_num(r[3], 2)
        vol = round_num(r[4], 0) or 0.0
        amt = round_num(r[5], 2)
        amt_yi = round(amt / 1e8, 4) if amt is not None else 0.0
        cid = str(r[7] or "")
        live_oi = round_num(r[8], 0) if len(r) > 8 else None

        meta = ts_map.get(code) or {}
        underlying = str(meta.get("underlying") or "")
        cp = str(meta.get("call_put") or "")
        expiry = str(meta.get("expiry") or "")
        strike = meta.get("strike")
        oi = live_oi if live_oi is not None else (meta.get("oi") or 0.0)

        # Parse contractid e.g. 510050C2612A02800 when metadata is missing
        m_cid = re.match(r"(\d{6})([CP])(\d{4})[A-Z](\d{5})", cid)
        if m_cid:
            if not underlying:
                underlying = f"OP{m_cid.group(1)}.SH"
            if not cp:
                cp = m_cid.group(2)
            if not expiry:
                expiry = f"20{m_cid.group(3)}"
            if strike is None:
                strike = round(int(m_cid.group(4)) / 1000.0, 3)

        contracts.append({
            "ts_code": f"{code}.SH",
            "name": name,
            "underlying": underlying or "SSE_ETF",
            "expiry": expiry,
            "call_put": cp or ("C" if "购" in name else "P"),
            "strike": strike,
            "close": price,
            "pct_chg": pct,
            "volume": vol,
            "oi": oi,
            "amount_yi": amt_yi,
        })
    if not contracts:
        return None
    return {
        "status": "ok",
        "is_live": True,
        "source": "上交所官方实时期权",
        "exchange": "SSE",
        "trade_date": trade_date,
        "quote_time": quote_time,
        "note": "盘中实时现价、涨跌幅、成交量/持仓量（手）与成交额（亿元）（上交所官方行情）。",
        "options": contracts,
    }


def _fetch_szse_option_codes_em() -> list[str]:
    """Fallback list of active SZSE ETF option codes via Eastmoney push2."""
    codes: list[str] = []
    for pn in range(1, 9):
        url = (
            f"https://push2.eastmoney.com/api/qt/clist/get?pn={pn}&pz=100&po=1&np=1"
            "&fltt=2&invt=2&fid=f12&fs=m:12&fields=f12"
        )
        try:
            d = json.loads(_http_get(url, _UA_EM, timeout=6.0))
        except Exception:
            break
        diff = (d.get("data") or {}).get("diff") or []
        if not diff:
            break
        for item in diff:
            c = str(item.get("f12") or "").strip()
            if c.isdigit():
                codes.append(c)
        if len(diff) < 100:
            break
    return codes


def _fetch_szse_options_live(tushare_fallback: list[dict[str, Any]] | None = None) -> dict[str, Any] | None:
    """Real-time SZSE ETF options via Sina hq.sinajs.cn CON_OP_... (live price/vol/OI)."""
    ts_map: dict[str, dict[str, Any]] = {}
    codes: list[str] = []
    seen: set[str] = set()
    for item in tushare_fallback or []:
        bare = str(item.get("ts_code") or "").split(".")[0].strip()
        if bare and bare.isdigit():
            ts_map[bare] = item
            if bare not in seen:
                seen.add(bare)
                codes.append(bare)
    if not codes:
        for bare in _fetch_szse_option_codes_em():
            if bare not in seen:
                seen.add(bare)
                codes.append(bare)
    if not codes:
        return None

    chunks = [codes[i : i + 100] for i in range(0, len(codes), 100)]

    def _fetch_chunk(chunk: list[str]) -> str:
        qs = ",".join(f"CON_OP_{c}" for c in chunk)
        return _http_get(f"https://hq.sinajs.cn/list={qs}", _UA_SINA, encoding="gbk", timeout=6.0)

    texts: list[str] = []
    with ThreadPoolExecutor(max_workers=min(6, len(chunks))) as pool:
        futs = [pool.submit(_fetch_chunk, ch) for ch in chunks]
        for fut in futs:
            try:
                texts.append(fut.result())
            except Exception:
                pass

    contracts: list[dict[str, Any]] = []
    latest_date = ""
    latest_time = ""
    for txt in texts:
        for line in txt.splitlines():
            m = re.match(r'^var\s+hq_str_CON_OP_(\d+)="(.*)";?\s*$', line.strip())
            if not m:
                continue
            code = m.group(1)
            raw = m.group(2)
            if not raw:
                continue
            parts = raw.split(",")
            if len(parts) < 47:
                continue
            meta = ts_map.get(code) or {}
            bid1 = round_num(parts[1], 4)
            last_p = round_num(parts[2], 4)
            ask1 = round_num(parts[3], 4)
            live_oi = round_num(parts[5], 0)
            oi = live_oi if live_oi is not None else (meta.get("oi") or 0.0)
            pct = round_num(parts[6], 2)
            strike = round_num(parts[7], 4)
            if strike is None:
                strike = meta.get("strike")
            pre_settle = round_num(parts[8], 4)
            price = last_p if (last_p is not None and last_p > 0) else pre_settle

            ts_str = parts[32].strip()
            if len(ts_str) >= 19:
                d_part, t_part = ts_str[:10], ts_str[11:19]
                if d_part > latest_date:
                    latest_date = d_part
                if t_part > latest_time:
                    latest_time = t_part

            u_code = parts[36].strip()
            underlying = f"OP{u_code}.SZ" if u_code.isdigit() else str(meta.get("underlying") or "SZSE_ETF")
            name = parts[37].strip() or str(meta.get("name") or code)
            vol = round_num(parts[41], 0) or 0.0
            amt = round_num(parts[42], 2)
            amt_yi = round(amt / 1e8, 4) if amt is not None else 0.0
            cp = parts[45].strip().upper()
            if cp not in ("C", "P"):
                cp = str(meta.get("call_put") or ("C" if "购" in name else "P"))
            expiry = parts[46].strip().replace("-", "") or str(meta.get("expiry") or "")

            contracts.append({
                "ts_code": f"{code}.SZ",
                "name": name,
                "underlying": underlying,
                "expiry": expiry,
                "call_put": cp,
                "strike": strike,
                "close": price,
                "pct_chg": pct,
                "volume": vol,
                "oi": oi,
                "amount_yi": amt_yi,
                "bid1": bid1,
                "ask1": ask1,
            })

    if not contracts:
        return None
    return {
        "status": "ok",
        "is_live": True,
        "source": "新浪深交所实时期权",
        "exchange": "SZSE",
        "trade_date": latest_date or datetime.now(CST).strftime("%Y-%m-%d"),
        "quote_time": latest_time or datetime.now(CST).strftime("%H:%M:%S"),
        "note": "盘中实时现价、涨跌幅、成交量/持仓量（手）与成交额（亿元）（新浪实时行情）。",
        "options": contracts,
    }


def fetch_live_option_chain(
    exchange: str = "CFFEX",
    force: bool = False,
    tushare_fallback_fn: Any = None,
) -> dict[str, Any]:
    """Fetch real-time intraday option chain (CFFEX/SSE/SZSE live; Tushare daily fallback)."""
    ex = str(exchange or "CFFEX").strip().upper()
    if ex not in ("CFFEX", "SSE", "SZSE"):
        ex = "CFFEX"
    cache_key = f"live_options:{ex}"
    ttl = 15.0
    now = time.monotonic()
    if not force:
        with _mem_lock:
            hit = _mem_cache.get(cache_key)
            if hit and now - hit[0] < ttl:
                return hit[1]

    result: dict[str, Any] | None = None
    try:
        if ex == "CFFEX":
            result = _fetch_cffex_options_live()
        elif ex in ("SSE", "SZSE"):
            fb_rows: list[dict[str, Any]] | None = None
            if callable(tushare_fallback_fn):
                try:
                    fb = tushare_fallback_fn(ex)
                    fb_rows = ((fb or {}).get("data") or {}).get("options") or []
                except Exception:
                    fb_rows = None
            result = _fetch_sse_options_live(fb_rows) if ex == "SSE" else _fetch_szse_options_live(fb_rows)
    except Exception:
        result = None

    if result is None and callable(tushare_fallback_fn):
        try:
            fb = tushare_fallback_fn(ex) or {}
            fb_data = fb.get("data") or {}
            opts = fb_data.get("options") or fb_data.get("data_list") or []
            meta = fb_data.get("_meta") or {}
            result = {
                "status": "ok" if opts else "unavailable",
                "is_live": False,
                "source": "Tushare 盘后日线",
                "exchange": ex,
                "trade_date": str(fb_data.get("trade_date") or meta.get("as_of") or ""),
                "quote_time": "盘后日结",
                "note": str(meta.get("note") or "日频盘后收盘价、成交与持仓量。"),
                "options": opts,
            }
        except Exception:
            result = None

    if result is None:
        result = {
            "status": "unavailable",
            "is_live": False,
            "source": "unavailable",
            "exchange": ex,
            "trade_date": datetime.now(CST).strftime("%Y-%m-%d"),
            "quote_time": "",
            "note": "期权数据源暂不可用，请稍后重试。",
            "options": [],
        }

    if result.get("options"):
        _mem_put(cache_key, now, result)
    return result


def fetch_live_cffex_futures(force: bool = False) -> dict[str, dict[str, Any]]:
    """Fetch real-time CFFEX index futures (IM/IC/IF/IH) via Eastmoney futsseapi."""
    cache_key = "live_cffex_futures"
    ttl = 15.0
    now = time.monotonic()
    if not force:
        with _mem_lock:
            hit = _mem_cache.get(cache_key)
            if hit and now - hit[0] < ttl:
                return hit[1]
    out: dict[str, dict[str, Any]] = {}
    try:
        url = "https://futsseapi.eastmoney.com/list/220?orderBy=vol&sort=desc&pageSize=60&pageIndex=0"
        d = json.loads(_http_get(url, _UA_EM, timeout=6.0))
        for r in d.get("list") or []:
            dm = str(r.get("dm") or "").strip().upper()
            if not re.fullmatch(r"(IM|IC|IF|IH)\d{4}", dm):
                continue
            price = round_num(r.get("p"), 2)
            if price is None or price <= 0:
                price = round_num(r.get("zjsj"), 2)
            if price is None or price <= 0:
                continue
            out[dm] = {
                "contract": dm,
                "prefix": dm[:2],
                "price": price,
                "pct_chg": round_num(r.get("zdf"), 2),
                "volume": round_num(r.get("vol"), 0) or 0.0,
                "open_interest": round_num(r.get("ccl"), 0) or 0.0,
                "quote_time": _fmt_hhmmss(r.get("jysj")),
            }
    except Exception:
        pass
    if out:
        _mem_put(cache_key, now, out)
    return out
