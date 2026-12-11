"""Official SW L2 industry constituent drilldown + 10d/20d returns + 7-day stock news lookup."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import threading
import time
from typing import Any
import urllib.parse

import pandas as pd

from api import services, store
from api.resilient_feeds import fetch_stock_notices, search_rolling_7d_news

CST = timezone(timedelta(hours=8))
_BASE_CACHE = Path(os.environ.get("QP_CACHE_DIR") or (store.ROOT / "quantplay" / ".cache"))
_SW_DIR = _BASE_CACHE / "sw_members"
_RET_DIR = _BASE_CACHE / "sw_returns"
_price_lock = threading.Lock()
_local_returns_cache: dict[str, Any] = {"rev": None, "map": {}}


def _tushare_pro():
    token = (os.environ.get("QP_TUSHARE_TOKEN") or os.environ.get("TUSHARE_TOKEN") or "").strip()
    if not token:
        return None
    try:
        import tushare as ts
        return ts.pro_api(token)
    except Exception:
        return None


def _read_disk(path: Path, max_age_sec: int) -> dict | None:
    try:
        st = path.stat()
        if time.time() - st.st_mtime > max_age_sec:
            return None
        d = json.loads(path.read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else None
    except (OSError, ValueError):
        return None


def _write_disk(path: Path, data: dict) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        tmp.replace(path)
    except OSError:
        pass


def _local_scorecard_returns() -> dict[str, dict[str, float | None]]:
    """Compute 10d and 20d returns from local data/scorecard/prices.csv (fast mtime-cached)."""
    _, rev = store._resolve("data/scorecard/prices.csv")
    with _price_lock:
        if _local_returns_cache["rev"] == rev and _local_returns_cache["map"]:
            return _local_returns_cache["map"]
    df = store.load_csv("data/scorecard/prices.csv")
    out: dict[str, dict[str, float | None]] = {}
    if not df.empty and {"date", "ts_code", "adj_close"} <= set(df.columns):
        df = df.sort_values(["ts_code", "date"])
        for code, grp in df.groupby("ts_code", sort=False):
            closes = pd.to_numeric(grp["adj_close"], errors="coerce").dropna().tolist()
            if len(closes) >= 2:
                last = closes[-1]
                r10 = store.round_num((last / closes[-11] - 1) * 100, 2) if len(closes) >= 11 and closes[-11] > 0 else None
                r20 = store.round_num((last / closes[-21] - 1) * 100, 2) if len(closes) >= 21 and closes[-21] > 0 else None
                out[store.norm_symbol(code)] = {"ret_10d": r10, "ret_20d": r20}
    with _price_lock:
        _local_returns_cache["rev"] = rev
        _local_returns_cache["map"] = out
    return out


def _get_sw_members(l2_code: str, l2_name: str, l1_name: str) -> tuple[list[dict], str]:
    """Fetch official SW2021 L2 constituents via Tushare (7-day disk cache) with local snapshot fallback."""
    safe_code = "".join(c for c in l2_code if c.isalnum() or c == ".")
    cache_path = _SW_DIR / f"{safe_code}.json"
    cached = _read_disk(cache_path, max_age_sec=7 * 86400)
    if cached and cached.get("members"):
        return cached["members"], cached.get("source") or "申万2021官方成分(Tushare)"

    pro = _tushare_pro()
    if pro and safe_code.endswith(".SI"):
        try:
            df = pro.index_member_all(l2_code=safe_code, is_new="Y")
            if df is not None and not df.empty:
                members = [
                    {
                        "code": store.norm_symbol(r.get("ts_code")),
                        "name": str(r.get("name") or ""),
                    }
                    for r in df.to_dict(orient="records")
                    if store.norm_symbol(r.get("ts_code"))
                ]
                if members:
                    payload = {"l2_code": safe_code, "l2_name": l2_name, "source": "申万2021官方成分(Tushare)", "members": members}
                    _write_disk(cache_path, payload)
                    return members, payload["source"]
        except Exception:
            pass

    # Fallback: match against local market_snapshot.csv by industry name
    stocks, _ = store.get_indexes()
    clean_l2 = l2_name.replace("Ⅱ", "").replace("Ⅲ", "").strip()
    clean_l1 = l1_name.replace("Ⅱ", "").strip()
    matched = [
        {"code": s["code"], "name": s["name"]}
        for s in stocks
        if s["kind"] == "stock" and s["industry"] and (
            clean_l2 in s["industry"] or s["industry"] in clean_l2
        )
    ]
    if not matched and clean_l1:
        matched = [
            {"code": s["code"], "name": s["name"]}
            for s in stocks
            if s["kind"] == "stock" and s["industry"] and (clean_l1 in s["industry"] or s["industry"] in clean_l1)
        ][:40]
    return matched, "本地行业名称匹配（离线兜底）"


def _get_tushare_10d_20d(l2_code: str, codes: list[str], local_ret: dict[str, dict]) -> dict[str, dict[str, float | None]]:
    """Fill missing 10d/20d returns for an industry's constituents via 1 batched Tushare daily call (cached per day)."""
    missing = [c for c in codes if c not in local_ret or local_ret[c].get("ret_20d") is None]
    if not missing:
        return {}
    today = datetime.now(CST).strftime("%Y%m%d")
    safe_code = "".join(c for c in l2_code if c.isalnum() or c == ".")
    cache_path = _RET_DIR / f"{safe_code}_{today}.json"
    cached = _read_disk(cache_path, max_age_sec=18 * 3600)
    if cached and isinstance(cached.get("returns"), dict):
        return cached["returns"]

    pro = _tushare_pro()
    if not pro:
        return {}

    end_d = today
    start_d = (datetime.now(CST) - timedelta(days=45)).strftime("%Y%m%d")
    out: dict[str, dict[str, float | None]] = {}
    try:
        # Tushare daily supports comma-separated ts_code batches (~40 stocks = 1 single call!)
        for i in range(0, min(len(missing), 120), 40):
            chunk = missing[i:i + 40]
            df = pro.daily(ts_code=",".join(chunk), start_date=start_d, end_date=end_d, fields="ts_code,trade_date,close")
            if df is None or df.empty:
                continue
            df = df.sort_values(["ts_code", "trade_date"])
            for sym, grp in df.groupby("ts_code", sort=False):
                closes = pd.to_numeric(grp["close"], errors="coerce").dropna().tolist()
                if len(closes) >= 2:
                    last = closes[-1]
                    r10 = store.round_num((last / closes[-11] - 1) * 100, 2) if len(closes) >= 11 and closes[-11] > 0 else None
                    r20 = store.round_num((last / closes[-21] - 1) * 100, 2) if len(closes) >= 21 and closes[-21] > 0 else None
                    out[store.norm_symbol(sym)] = {"ret_10d": r10, "ret_20d": r20}
        if out:
            _write_disk(cache_path, {"date": today, "returns": out})
    except Exception:
        pass
    return out


def get_industry_constituents(l2_code: str) -> dict[str, Any]:
    """Return enriched constituent stock list for any clicked SW L2 industry on the quadrant chart."""
    ind_sig = store.load_json("data/industry_signal/signal.json", {})
    rows = ind_sig.get("rows") or ind_sig.get("industries") or []
    meta = next((r for r in rows if str(r.get("code") or "") == l2_code or str(r.get("name") or "") == l2_code), None)
    if not meta:
        return {"ok": False, "error": f"未找到申万二级行业：{l2_code}"}

    real_code = str(meta.get("code") or l2_code)
    l2_name = str(meta.get("name") or l2_code)
    l1_name = str(meta.get("l1_name") or "")

    members, source = _get_sw_members(real_code, l2_name, l1_name)
    member_codes = [m["code"] for m in members]

    stocks, hits = store.get_indexes()
    stock_map = {s["code"]: s for s in stocks}
    _, quote_time, live_map = services._live_stock_map(services.live_mod.read_file("market-live.json"))

    # RPS lookup from strong_stocks.csv
    df_strong = store.load_csv("data/strong_stocks.csv")
    rps_map: dict[str, dict] = {}
    if not df_strong.empty:
        for r in df_strong.itertuples(index=False):
            c = store.norm_symbol(getattr(r, "ts_code", ""))
            rps_map[c] = {
                "rps50": store.round_num(getattr(r, "RPS_50", None), 1),
                "rps120": store.round_num(getattr(r, "RPS_120", None), 1),
                "mv_yi": store.round_num(getattr(r, "mv_亿", None), 1),
            }

    local_ret = _local_scorecard_returns()
    ts_ret = _get_tushare_10d_20d(real_code, member_codes, local_ret)

    enriched = []
    for m in members:
        code = m["code"]
        s_info = stock_map.get(code) or {}
        lr = live_map.get(code)
        hit = hits.get(code) or {}
        rps_info = rps_map.get(code) or {}
        ret_info = ts_ret.get(code) or local_ret.get(code) or {}

        live_price = store.round_num((lr or {}).get("price"), 2)
        live_pct = store.round_num((lr or {}).get("pct_chg"), 2)
        ls = str((lr or {}).get("limit_status") or "")
        live_tag = "涨停" if ls == "U" else "炸板" if ls == "Z" else "跌停" if ls == "D" else ""
        live_tone = "hot" if ls == "U" else "warn" if ls == "Z" else "down" if ls == "D" else "neutral"

        enriched.append({
            "code": code,
            "name": m["name"] or s_info.get("name") or code,
            "price": live_price if live_price is not None else s_info.get("close"),
            "pct_chg": live_pct if live_pct is not None else s_info.get("pct_chg"),
            "is_live": bool(lr),
            "live_tag": live_tag,
            "live_tone": live_tone,
            "ret_10d": ret_info.get("ret_10d"),
            "ret_20d": ret_info.get("ret_20d"),
            "rps50": rps_info.get("rps50") or hit.get("rps50"),
            "amount_yi": store.round_num((lr or {}).get("amount_yi"), 2),
            "turnover": store.round_num((lr or {}).get("turnover_rate"), 2),
            "themes": hit.get("themes") or [],
            "badges": (hit.get("badges") or [])[:3],
            "limit_times": hit.get("limit_times"),
        })

    # Sort: limit-up / high RPS / strong today pct first
    enriched.sort(key=lambda x: (
        -(x.get("limit_times") or 0),
        -(1 if x.get("rps50") else 0),
        -(x.get("rps50") or 0),
        -(x.get("pct_chg") if x.get("pct_chg") is not None else -999),
    ))

    return store.sanitize({
        "ok": True,
        "industry": {
            "code": real_code,
            "name": l2_name,
            "l1_name": l1_name,
            "mv_pct": store.round_num(meta.get("mv_pct"), 1),
            "amt_pct": store.round_num(meta.get("amt_pct"), 1),
            "pct_chg": store.round_num(meta.get("pct_chg"), 2),
            "amount_yi": store.round_num(meta.get("amount_yi"), 2),
        },
        "source": source,
        "quote_time": quote_time,
        "count": len(enriched),
        "stocks": enriched,
    })


def get_stock_7d_news_hub(symbol: str) -> dict[str, Any]:
    """Hybrid zero-bloat 7-day news hub for any stock:
    1. On-demand Eastmoney official exchange announcements (cached 10 min)
    2. Ultra-lightweight 7-day rolling fast-news archive lookup (<5ms)
    3. Pre-filled external deep links (CLS / Eastmoney / Jin10 / Xueqiu)
    """
    code = store.norm_symbol(symbol)
    stocks, hits = store.get_indexes()
    info = next((s for s in stocks if s["code"] == code or s["short"] == symbol.strip().upper()), None)
    name = (info["name"] if info else symbol).replace(" ", "")
    industry = info["industry"] if info else ""
    hit = hits.get(code) or {}
    code6 = code.split(".")[0] if "." in code else code

    # 1. On-demand official announcements
    notices = fetch_stock_notices(code6, page_size=12)

    # 2. 7-day rolling fast-news archive lookup (matches stock name, code6, and primary theme words)
    kws = [name, code6]
    if industry and len(industry) >= 2:
        kws.append(industry)
    for t in (hit.get("themes") or [])[:2]:
        for part in str(t).replace("+", "、").split("、"):
            if len(part.strip()) >= 2:
                kws.append(part.strip())
    fast_7d = search_rolling_7d_news(kws[:6], limit=12)

    # 3. Pre-filled external search URLs (zero server cost!)
    q_enc = urllib.parse.quote(name)
    code_prefix = ("SH" if code.endswith(".SH") else "SZ" if code.endswith(".SZ") else "BJ") + code6 if len(code6) == 6 else code
    external_links = [
        {"label": "财联社电报搜该股", "url": f"https://www.cls.cn/searchPage?keyword={q_enc}&type=telegram"},
        {"label": "东方财富全网资讯", "url": f"https://so.eastmoney.com/news/s?keyword={q_enc}"},
        {"label": "金十数据关键词搜", "url": f"https://www.jin10.com/search.html?keyword={q_enc}"},
        {"label": "巨潮官方公告", "url": f"http://www.cninfo.com.cn/new/fulltextSearch?notautosubmit=&keyWord={q_enc}"},
        {"label": "雪球讨论与研报", "url": f"https://xueqiu.com/S/{code_prefix}"},
    ]

    return store.sanitize({
        "ok": True,
        "code": code or symbol,
        "name": name,
        "industry": industry,
        "themes": hit.get("themes") or [],
        "notices": notices,
        "fast_news_7d": fast_7d,
        "external_links": external_links,
    })
