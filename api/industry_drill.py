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
_DC_DIR = _BASE_CACHE / "dc_members"
_RET_DIR = _BASE_CACHE / "sw_returns"
_price_lock = threading.Lock()
_local_returns_cache: dict[str, Any] = {"rev": None, "abn_rev": None, "map": {}}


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
    """Compute 10d and 20d returns from abn_market_cache.csv.gz (all ~5300 stocks) + scorecard/prices.csv."""
    _, rev = store._resolve("data/scorecard/prices.csv")
    abn_path, abn_rev = store._resolve("data/speculation/abn_market_cache.csv.gz")
    with _price_lock:
        if _local_returns_cache["rev"] == rev and _local_returns_cache["abn_rev"] == abn_rev and _local_returns_cache["map"]:
            return _local_returns_cache["map"]

    out: dict[str, dict[str, float | None]] = {}
    # 1. Preferred: 45-day full-market rolling cache (~5300 stocks, instant!)
    if abn_path is not None and abn_path.exists():
        try:
            df_abn = pd.read_csv(abn_path, dtype={"trade_date": str, "ts_code": str})
            if not df_abn.empty and {"trade_date", "ts_code", "adj_close"} <= set(df_abn.columns):
                df_abn = df_abn.sort_values(["ts_code", "trade_date"])
                for code, grp in df_abn.groupby("ts_code", sort=False):
                    closes = pd.to_numeric(grp["adj_close"], errors="coerce").dropna().tolist()
                    if len(closes) >= 2:
                        last = closes[-1]
                        r10 = store.round_num((last / closes[-11] - 1) * 100, 2) if len(closes) >= 11 and closes[-11] > 0 else None
                        r20 = store.round_num((last / closes[-21] - 1) * 100, 2) if len(closes) >= 21 and closes[-21] > 0 else None
                        out[store.norm_symbol(code)] = {"ret_10d": r10, "ret_20d": r20}
        except Exception:
            pass

    # 2. Supplement with scorecard/prices.csv if any stock missing
    df = store.load_csv("data/scorecard/prices.csv")
    if not df.empty and {"date", "ts_code", "adj_close"} <= set(df.columns):
        df = df.sort_values(["ts_code", "date"])
        for code, grp in df.groupby("ts_code", sort=False):
            sym = store.norm_symbol(code)
            if sym in out and out[sym].get("ret_20d") is not None:
                continue
            closes = pd.to_numeric(grp["adj_close"], errors="coerce").dropna().tolist()
            if len(closes) >= 2:
                last = closes[-1]
                r10 = store.round_num((last / closes[-11] - 1) * 100, 2) if len(closes) >= 11 and closes[-11] > 0 else None
                r20 = store.round_num((last / closes[-21] - 1) * 100, 2) if len(closes) >= 21 and closes[-21] > 0 else None
                out[sym] = {"ret_10d": r10, "ret_20d": r20}
    with _price_lock:
        _local_returns_cache["rev"] = rev
        _local_returns_cache["abn_rev"] = abn_rev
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


def _enrich_constituent_rows(cache_key: str, members: list[dict]) -> tuple[list[dict], str]:
    """Attach live price, % change, 10d/20d returns, RPS50, turnover, badges, and themes to any constituent list."""
    member_codes = [m["code"] for m in members]
    stocks, hits = store.get_indexes()
    stock_map = {s["code"]: s for s in stocks}
    _, quote_time, live_map = services._live_stock_map(services.live_mod.read_file("market-live.json"))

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
    ts_ret = _get_tushare_10d_20d(cache_key, member_codes, local_ret)

    enriched = []
    seen: set[str] = set()
    for m in members:
        code = m["code"]
        if not code or code in seen:
            continue
        seen.add(code)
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
            "industry": s_info.get("industry") or "",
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

    enriched.sort(key=lambda x: (
        -(x.get("limit_times") or 0),
        -(1 if x.get("rps50") else 0),
        -(x.get("rps50") or 0),
        -(x.get("pct_chg") if x.get("pct_chg") is not None else -999),
    ))
    return enriched, quote_time


def get_industry_constituents(l2_code: str) -> dict[str, Any]:
    """Return enriched constituent stock list for any clicked SW L2 industry or sector name."""
    ind_sig = store.load_json("data/industry_signal/signal.json", {})
    rows = ind_sig.get("rows") or ind_sig.get("industries") or []
    key = str(l2_code or "").strip()
    meta = next(
        (r for r in rows if str(r.get("code") or "") == key or str(r.get("name") or "") == key),
        None,
    )
    if not meta:
        # Fuzzy match SW L2 name (e.g. clicking '软件服务' / '半导体' in sentiment sector hot table)
        clean_k = key.replace("Ⅱ", "").replace("Ⅲ", "").strip()
        meta = next(
            (r for r in rows if clean_k and (clean_k in str(r.get("name") or "") or str(r.get("name") or "").replace("Ⅱ", "") in clean_k)),
            None,
        )

    if meta:
        real_code = str(meta.get("code") or key)
        l2_name = str(meta.get("name") or key)
        l1_name = str(meta.get("l1_name") or "")
        members, source = _get_sw_members(real_code, l2_name, l1_name)
    else:
        real_code = key
        l2_name = key
        l1_name = ""
        members, source = _get_sw_members("", key, key)

    if not meta and not members:
        return {"ok": False, "error": f"暂未找到行业「{key}」的成分股数据"}

    enriched, quote_time = _enrich_constituent_rows(real_code or l2_name, members)
    return store.sanitize({
        "ok": True,
        "industry": {
            "code": real_code,
            "name": l2_name,
            "l1_name": l1_name,
            "mv_pct": store.round_num((meta or {}).get("mv_pct"), 1),
            "amt_pct": store.round_num((meta or {}).get("amt_pct"), 1),
            "pct_chg": store.round_num((meta or {}).get("pct_chg"), 2),
            "amount_yi": store.round_num((meta or {}).get("amount_yi"), 2),
        },
        "source": source,
        "quote_time": quote_time,
        "count": len(enriched),
        "stocks": enriched,
    })


def _latest_trade_date_str() -> str:
    rot = store.load_json("data/sector_rotation/analysis.json", {})
    d = str(rot.get("date") or "").replace("-", "")
    if len(d) == 8 and d.isdigit():
        return d
    return datetime.now(CST).strftime("%Y%m%d")


def _get_dc_index_directory() -> list[dict[str, str]]:
    """Fetch Eastmoney DC concept directory (code <-> name) via Tushare, cached 7 days."""
    cache_path = _DC_DIR / "_dc_index_dir.json"
    cached = _read_disk(cache_path, max_age_sec=7 * 86400)
    if cached and cached.get("items"):
        return cached["items"]

    pro = _tushare_pro()
    if not pro:
        return []

    td = _latest_trade_date_str()
    try:
        df = pro.dc_index(trade_date=td, fields="ts_code,name")
        if df is None or df.empty:
            # Try a few days earlier if holiday/weekend
            for delta in (1, 2, 3, 4):
                d_try = (datetime.now(CST) - timedelta(days=delta)).strftime("%Y%m%d")
                df = pro.dc_index(trade_date=d_try, fields="ts_code,name")
                if df is not None and not df.empty:
                    break
        if df is not None and not df.empty:
            items = [
                {
                    "code": str(r.get("ts_code") or "").split(".")[0].upper(),
                    "ts_code": str(r.get("ts_code") or "").upper(),
                    "name": str(r.get("name") or "").strip(),
                }
                for r in df.to_dict(orient="records")
                if r.get("ts_code") and r.get("name")
            ]
            if items:
                _write_disk(cache_path, {"date": td, "items": items})
                return items
    except Exception:
        pass
    return []


def _get_dc_members(bk_code: str, concept_name: str) -> tuple[list[dict], str]:
    """Fetch official Eastmoney DC concept constituents via Tushare dc_member (7-day disk cache)."""
    clean_bk = bk_code.split(".")[0].upper()
    ts_bk = f"{clean_bk}.DC"
    cache_path = _DC_DIR / f"{clean_bk}.json"
    cached = _read_disk(cache_path, max_age_sec=7 * 86400)
    if cached and cached.get("members"):
        return cached["members"], cached.get("source") or "东财概念官方成分(Tushare)"

    pro = _tushare_pro()
    if pro and clean_bk.startswith("BK"):
        td = _latest_trade_date_str()
        try:
            df = pro.dc_member(ts_code=ts_bk, trade_date=td)
            if df is None or df.empty:
                df = pro.dc_member(ts_code=ts_bk)
            if df is not None and not df.empty:
                # If multiple dates returned, keep latest trade_date only
                if "trade_date" in df.columns:
                    max_td = str(df["trade_date"].max())
                    df = df[df["trade_date"].astype(str) == max_td]
                members = []
                for r in df.to_dict(orient="records"):
                    raw_c = r.get("con_code") or ""
                    sym = store.norm_symbol(raw_c)
                    if sym:
                        members.append({"code": sym, "name": str(r.get("name") or "")})
                if members:
                    payload = {
                        "code": clean_bk,
                        "name": concept_name,
                        "source": "东财概念官方成分(Tushare)",
                        "members": members,
                    }
                    _write_disk(cache_path, payload)
                    return members, payload["source"]
        except Exception:
            pass
    return [], ""


def get_concept_constituents(concept_key: str) -> dict[str, Any]:
    """Return enriched constituent stock list for any clicked rotation concept (BKxxxx or name)."""
    key = str(concept_key or "").strip()
    if not key:
        return {"ok": False, "error": "请指定概念代码或名称"}

    rot = store.load_json("data/sector_rotation/analysis.json", {})
    rot_meta = next(
        (r for r in (rot.get("top") or []) if str(r.get("code") or "").upper() == key.upper() or str(r.get("name") or "") == key),
        None,
    )

    bk_code = str((rot_meta or {}).get("code") or "").upper()
    concept_name = str((rot_meta or {}).get("name") or key)

    if not bk_code:
        if key.upper().startswith("BK"):
            bk_code = key.upper().split(".")[0]
            # Resolve human-readable board name for BK codes (both concepts & industries)
            try:
                from api import sector_moneyflow
                cur = sector_moneyflow._CURATED_BY_CODE.get(bk_code)
                if cur:
                    concept_name = cur[0]
            except Exception:
                pass
            if concept_name == key:
                directory = _get_dc_index_directory()
                hit = next((d for d in directory if str(d.get("code") or "").upper() == bk_code), None)
                if hit and hit.get("name"):
                    concept_name = hit["name"]
        else:
            directory = _get_dc_index_directory()
            hit = next((d for d in directory if d["name"] == key), None)
            if not hit:
                clean_k = key.replace("概念", "").strip()
                hit = next(
                    (d for d in directory if clean_k and (clean_k in d["name"] or d["name"].replace("概念", "") in clean_k)),
                    None,
                )
            if hit:
                bk_code = hit["code"]
                concept_name = hit["name"]

    members: list[dict] = []
    source = ""
    if bk_code:
        members, source = _get_dc_members(bk_code, concept_name)

    # Fallback: match against local limit-up theme tags & stock industries if not in DC directory
    if not members:
        stocks, hits = store.get_indexes()
        clean_k = concept_name.replace("概念", "").strip()
        for s in stocks:
            if s.get("kind") != "stock":
                continue
            h = hits.get(s["code"]) or {}
            t_blob = " ".join(h.get("themes") or []) + " " + str(s.get("industry") or "")
            if clean_k and clean_k in t_blob:
                members.append({"code": s["code"], "name": s["name"]})
        source = "本地涨停题材/行业匹配（离线兜底）"

    if not members:
        return {"ok": False, "error": f"暂未找到概念「{concept_name}」的成分股"}

    enriched, quote_time = _enrich_constituent_rows(bk_code or concept_name, members)
    return store.sanitize({
        "ok": True,
        "concept": {
            "code": bk_code or concept_name,
            "name": concept_name,
            "pct_chg": store.round_num((rot_meta or {}).get("pct_chg"), 2),
            "pct_5d": store.round_num((rot_meta or {}).get("pct_5d"), 2),
            "pct_10d": store.round_num((rot_meta or {}).get("pct_10d"), 2),
            "pct_20d": store.round_num((rot_meta or {}).get("pct_20d"), 2),
            "streak": (rot_meta or {}).get("streak"),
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
