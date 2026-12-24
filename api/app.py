"""Chilam Club v2 Starlette ASGI server.

Serves:
- /api/v2/* : Modern structured domain APIs + Auth + Watchlist + Feedback
- /api/qp/* : Direct allowlisted bridge to existing QuantPlay RealProvider (LHB, ConceptMining, IndexOption, CnFutures, UsTop30, IntradayTimeline)
- /healthz  : Health check for Caddy / systemd
- /*        : Built React SPA (web/dist) with immutable asset caching
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
from pathlib import Path
import sys
import threading
import time
from typing import Any, Callable

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from starlette.applications import Starlette  # noqa: E402
from starlette.middleware import Middleware  # noqa: E402
from starlette.middleware.cors import CORSMiddleware  # noqa: E402
from starlette.requests import Request  # noqa: E402
from starlette.responses import FileResponse, JSONResponse, Response, StreamingResponse  # noqa: E402
from starlette.routing import Mount, Route  # noqa: E402
from starlette.staticfiles import StaticFiles  # noqa: E402

from api import agent_mcp, ai_mining, alerts, auction_service, auth_web, fast_json, hot_rank, index_resonance, industry_drill, institution_radar, portal, portrait_service, resilient_feeds, screener, sector_moneyflow, services, store  # noqa: E402
import auth  # noqa: E402
import database  # noqa: E402
from quantplay_bridge import dispatch as qp_dispatch  # noqa: E402

WEB_DIST = ROOT / "web" / "dist"
_qp_provider = None
_qp_lock = threading.Lock()


def _get_qp_provider():
    global _qp_provider
    if _qp_provider is not None:
        return _qp_provider
    with _qp_lock:
        if _qp_provider is None:
            from quantplay.server.providers import MockProvider, RealProvider
            kind = os.environ.get("QP_DATA_PROVIDER", "real").lower()
            if kind == "mock":
                _qp_provider = MockProvider()
            else:
                from quantplay.server import tushare_source
                token = os.environ.get("QP_TUSHARE_TOKEN") or os.environ.get("TUSHARE_TOKEN") or ""
                if token:
                    tushare_source._TOKEN = token
                    tushare_source._pro = None
                _qp_provider = RealProvider()
    return _qp_provider


class _SingleflightTTLCache:
    """Thread-safe in-RAM TTL cache with per-key singleflight locking (prevents thundering herds)."""

    def __init__(self, max_entries: int = 256):
        self._max = max_entries
        self._meta_lock = threading.Lock()
        self._store: dict[str, tuple[float, Any]] = {}
        self._key_locks: dict[str, threading.Lock] = {}

    def _lock_for(self, key: str) -> threading.Lock:
        with self._meta_lock:
            lk = self._key_locks.get(key)
            if lk is None:
                if len(self._key_locks) > self._max * 2:
                    # Prune unlocked entries
                    self._key_locks = {k: v for k, v in self._key_locks.items() if v.locked()}
                lk = threading.Lock()
                self._key_locks[key] = lk
            return lk

    def get_or_compute(self, key: str, ttl_sec: float, fn: Callable[[], Any]) -> Any:
        now = time.monotonic()
        hit = self._store.get(key)
        if hit and now < hit[0]:
            return hit[1]
        lk = self._lock_for(key)
        with lk:
            now = time.monotonic()
            hit = self._store.get(key)
            if hit and now < hit[0]:
                return hit[1]
            val = fn()
            with self._meta_lock:
                if len(self._store) >= self._max:
                    # Drop expired entries first, then oldest quarter
                    expired = [k for k, (exp, _) in self._store.items() if exp <= now]
                    for k in expired:
                        self._store.pop(k, None)
                    if len(self._store) >= self._max:
                        oldest = sorted(self._store.items(), key=lambda kv: kv[1][0])[: max(1, self._max // 4)]
                        for k, _ in oldest:
                            self._store.pop(k, None)
                self._store[key] = (time.monotonic() + ttl_sec, val)
            return val


_RESP_CACHE = _SingleflightTTLCache(max_entries=320)


def _cached_json_response(
    cache_key: str,
    ttl_sec: float,
    fn: Callable[[], Any],
    cache_max_age: int = 0,
    request: Request | None = None,
) -> Response:
    """Cache pre-serialized orjson bytes + weak ETag in RAM so concurrent users pay ~0 CPU and get 304s."""
    def _build() -> tuple[bytes, str]:
        raw = fast_json.dumps_bytes(fn())
        etag = f'W/"{hashlib.blake2b(raw, digest_size=8).hexdigest()}"'
        return raw, etag

    raw_bytes, etag = _RESP_CACHE.get_or_compute(cache_key, ttl_sec, _build)
    headers = {
        "Cache-Control": f"public, max-age={cache_max_age}" if cache_max_age > 0 else "no-store",
        "ETag": etag,
    }
    if request is not None:
        inm = request.headers.get("if-none-match")
        if inm and (inm.strip() == etag or etag in [t.strip() for t in inm.split(",")]):
            return Response(status_code=304, headers=headers)
    return Response(content=raw_bytes, media_type="application/json", headers=headers)


def _json(data: Any, status_code: int = 200, cache_max_age: int = 0) -> Response:
    headers = {
        "Cache-Control": f"public, max-age={cache_max_age}" if cache_max_age > 0 else "no-store",
    }
    return Response(content=fast_json.dumps_bytes(data), status_code=status_code, media_type="application/json", headers=headers)


# ==================== Health & Core Domain Endpoints ====================

def api_resonance(request: Request) -> Response:
    trade_date = (request.query_params.get("date") or "").strip() or None
    direction = (request.query_params.get("direction") or "").strip().lower() or None
    index_code = (request.query_params.get("index") or "").strip() or None
    min_level = (request.query_params.get("min_level") or "").strip().upper() or None
    force = request.query_params.get("refresh") == "1"
    if force:
        return _json(
            index_resonance.get_resonance_payload(
                trade_date=trade_date,
                direction=direction,
                index_code=index_code,
                min_level=min_level,
            ),
            cache_max_age=0,
        )
    ckey = f"resonance:{trade_date or 'latest'}:{direction or 'all'}:{index_code or 'all'}:{min_level or 'all'}"
    return _cached_json_response(
        ckey,
        5.0,
        lambda: index_resonance.get_resonance_payload(
            trade_date=trade_date,
            direction=direction,
            index_code=index_code,
            min_level=min_level,
        ),
        cache_max_age=5,
        request=request,
    )


def api_resonance_refresh_constituents(request: Request) -> JSONResponse:
    user = auth_web.current_user(request)
    if not user or not user.get("is_admin"):
        return _json({"ok": False, "error": "需要管理员权限"}, status_code=403)
    res = index_resonance.load_index_constituents(force_refresh=True, allow_network=True)
    return _json({
        "ok": True,
        "updated_at": res.get("updated_at"),
        "counts": res.get("counts") or {},
        "union_count": res.get("union_count") or 0,
    })


async def api_intraday_chart(request: Request) -> JSONResponse:
    symbol = (request.query_params.get("symbol") or "399001.SZ").strip()
    period = (request.query_params.get("period") or "min").strip().lower()
    trade_date = (request.query_params.get("date") or "").strip() or None
    force = request.query_params.get("refresh") == "1"
    data = await asyncio.to_thread(
        resilient_feeds.fetch_intraday_chart,
        symbol,
        period,
        trade_date,
        force,
    )
    return _json(data, cache_max_age=0 if force else 5)


async def api_intraday_chart_batch(request: Request) -> JSONResponse:
    raw = (request.query_params.get("symbols") or "").strip()
    symbols = [s.strip() for s in raw.split(",") if s.strip()][:6]
    period = (request.query_params.get("period") or "min").strip().lower()
    force = request.query_params.get("refresh") == "1"
    data = await asyncio.to_thread(
        hot_rank.fetch_batch_intraday_charts,
        symbols,
        period,
        force,
    )
    return _json(data, cache_max_age=0 if force else 5)


async def api_cockpit_horse_race(request: Request) -> JSONResponse:
    force = request.query_params.get("refresh") == "1"
    data = await asyncio.to_thread(hot_rank.get_horse_race_payload, force)
    return _json(data, cache_max_age=0 if force else 15)


def _sanitize_desk_stock_list(raw: Any, max_len: int = 5) -> list[dict[str, str]]:
    if not isinstance(raw, list):
        return []
    out: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in raw:
        if isinstance(item, str):
            code = item.strip().upper()
            name = code
        elif isinstance(item, dict):
            code = str(item.get("code") or "").strip().upper()
            name = str(item.get("name") or code).strip()[:20]
        else:
            continue
        if not code or len(code) > 16 or code in seen:
            continue
        seen.add(code)
        out.append({"code": code, "name": name or code})
        if len(out) >= max_len:
            break
    return out


def _is_vip_profile(profile: dict | None) -> bool:
    return bool(profile and profile.get("logged_in") and (profile.get("is_vip") or profile.get("is_admin")))


async def api_desk_prefs_get(request: Request) -> Response:
    profile = await asyncio.to_thread(_optional_profile, request)
    if not _is_vip_profile(profile):
        return _json({
            "ok": True,
            "logged_in": bool(profile and profile.get("logged_in")),
            "cloud_sync_enabled": False,
            "first_to_second_picks": [],
            "custom_compare": [],
        }, cache_max_age=0)
    uid = int(profile["user_id"])
    raw_val = ""
    if auth_web.is_supabase_configured():
        try:
            got = await asyncio.to_thread(database.get_site_setting, f"user_desk_prefs:{uid}", "")
            raw_val = got[0] if isinstance(got, tuple) else got
        except Exception:
            raw_val = ""
    parsed = {}
    if raw_val:
        try:
            parsed = json.loads(raw_val) if isinstance(raw_val, str) else (raw_val if isinstance(raw_val, dict) else {})
        except ValueError:
            parsed = {}
    return _json({
        "ok": True,
        "logged_in": True,
        "cloud_sync_enabled": True,
        "first_to_second_picks": _sanitize_desk_stock_list(parsed.get("first_to_second_picks"), 5),
        "custom_compare": _sanitize_desk_stock_list(parsed.get("custom_compare"), 5),
        "updated_at": parsed.get("updated_at") or "",
    }, cache_max_age=0)


async def api_desk_prefs_save(request: Request) -> Response:
    profile = await asyncio.to_thread(_optional_profile, request)
    if not profile or not profile.get("logged_in"):
        return _json({"ok": False, "error": "请先登录会员账号后再云端同步。", "vip_required": True}, status_code=401)
    if not _is_vip_profile(profile):
        return _json({
            "ok": False,
            "vip_required": True,
            "error": "副屏个股跑马场与自定义同屏云端同步为付费会员专属权益，免费用户将自动保存在当前浏览器本地。",
        }, status_code=403)
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}
    payload = {
        "first_to_second_picks": _sanitize_desk_stock_list(body.get("first_to_second_picks"), 5),
        "custom_compare": _sanitize_desk_stock_list(body.get("custom_compare"), 5),
        "updated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    if not auth_web.is_supabase_configured():
        return _json({"ok": True, "synced": False, "cloud_sync_enabled": True, **payload}, cache_max_age=0)
    uid = int(profile["user_id"])
    ok, derr = await asyncio.to_thread(
        database.set_site_setting,
        f"user_desk_prefs:{uid}",
        json.dumps(payload, ensure_ascii=False),
        f"user:{uid}",
    )
    if not ok:
        return _json({"ok": False, "error": f"云端保存失败：{derr}"}, status_code=500)
    return _json({"ok": True, "synced": True, "cloud_sync_enabled": True, **payload}, cache_max_age=0)


async def api_options_chain(request: Request) -> JSONResponse:
    exchange = (request.query_params.get("exchange") or "CFFEX").strip().upper()
    force = request.query_params.get("refresh") == "1"

    def _fallback(ex: str):
        return (qp_dispatch(_get_qp_provider(), {"id": "v2", "requests": [f"/api/index_option?exchange={ex}"]}).get("results") or [{}])[0]

    data = await asyncio.to_thread(
        resilient_feeds.fetch_live_option_chain,
        exchange,
        force,
        _fallback,
    )
    return _json(data, cache_max_age=0 if force else 5)


def api_institution_radar(request: Request) -> Response:
    force = request.query_params.get("refresh") == "1"
    if force:
        return _json(institution_radar.get_institution_radar_payload(), cache_max_age=0)
    return _cached_json_response(
        "radar:institution",
        15.0,
        institution_radar.get_institution_radar_payload,
        cache_max_age=15,
        request=request,
    )


def api_portrait(request: Request) -> Response:
    raw_wl = (request.query_params.get("watchlist") or "").strip()
    wl = [s.strip() for s in raw_wl.split(",") if s.strip()][:80] if raw_wl else []
    force = request.query_params.get("refresh") == "1"
    inc_hist = request.query_params.get("history", "1") != "0"
    inc_hdr = request.query_params.get("header") == "1"
    if force or wl:
        return _json(
            portrait_service.get_market_portrait_payload(
                watchlist=wl,
                force_refresh=force,
                include_history=inc_hist,
                include_header=inc_hdr,
            ),
            cache_max_age=0,
        )
    ckey = f"portrait:default:{int(inc_hist)}:{int(inc_hdr)}"
    return _cached_json_response(
        ckey,
        15.0 if inc_hdr else 30.0,
        lambda: portrait_service.get_market_portrait_payload(
            watchlist=[],
            force_refresh=False,
            include_history=inc_hist,
            include_header=inc_hdr,
        ),
        cache_max_age=15 if inc_hdr else 30,
        request=request,
    )


async def api_rebalance_impact(request: Request) -> Response:
    if request.method == "POST":
        try:
            body = await request.json()
        except Exception:
            body = {}
        items = body.get("items") if isinstance(body, dict) else None
        index_code = str((body or {}).get("index_code") or "000300.SH").strip().upper()
        try:
            default_yi = float((body or {}).get("default_passive_yi") or 15.0)
        except (TypeError, ValueError):
            default_yi = 15.0
        res = await asyncio.to_thread(
            institution_radar.compute_rebalance_impact,
            items=items if isinstance(items, list) else None,
            index_code=index_code,
            default_passive_yi=max(0.1, min(500.0, default_yi)),
        )
        return _json(res)
    index_code = (request.query_params.get("index") or "000300.SH").strip().upper()
    return await asyncio.to_thread(
        _cached_json_response,
        f"rebalance:tail:{index_code}",
        30.0,
        lambda: institution_radar.compute_rebalance_impact(index_code=index_code),
        30,
        request,
    )


def healthz(request: Request) -> Response:
    return _json({"ok": True, "service": "chilam-club-v2", "web_built": (WEB_DIST / "index.html").is_file()})


def api_cockpit(request: Request) -> Response:
    raw_wl = request.query_params.get("watchlist", "")
    codes = [c.strip() for c in raw_wl.split(",") if c.strip()]
    user = auth_web.current_user(request)
    if user and not codes and auth_web.is_supabase_configured():
        try:
            prof = auth_web.build_user_profile(user)
            codes = list(prof.get("watchlist") or [])
        except Exception:
            pass
    force_refresh = request.query_params.get("refresh") == "1"
    if not codes:
        if force_refresh:
            return _json(services.get_cockpit([]), cache_max_age=0)
        return _cached_json_response(
            "cockpit:base_bytes",
            5.0,
            lambda: _RESP_CACHE.get_or_compute("cockpit:base_dict", 5.0, lambda: services.get_cockpit([])),
            cache_max_age=5,
            request=request,
        )
    # Reuse 5s cached base cockpit dict and only evaluate the user's short watchlist (<1ms)
    base = (
        services.get_cockpit([])
        if force_refresh
        else _RESP_CACHE.get_or_compute("cockpit:base_dict", 5.0, lambda: services.get_cockpit([]))
    )
    live_snap = services.live_mod.read_file("market-live.json")
    live_td, _, live_map = services._live_stock_map(live_snap)
    has_live = bool(
        base.get("thermometer", {}).get("is_live")
        or base.get("thermometer", {}).get("is_closing_snapshot")
        or (live_td and live_map)
    )
    payload = dict(base)
    payload["watchlist_health"] = services._evaluate_watchlist(codes, live_map if has_live else None)
    return _json(payload, cache_max_age=0)


def api_search(request: Request) -> JSONResponse:
    q = request.query_params.get("q", "")
    limit = min(max(int(request.query_params.get("limit", "16") or 16), 1), 40)
    news_limit = min(max(int(request.query_params.get("news_limit", "8") or 8), 0), 20)
    items = store.search_universe(q, limit=limit)
    _, _, live_map = services._live_stock_map(services.live_mod.read_file("market-live.json"))
    if live_map:
        for it in items:
            lr = live_map.get(it["code"])
            if lr:
                if lr.get("price") is not None:
                    it["close"] = store.round_num(lr.get("price"), 2)
                if lr.get("pct_chg") is not None:
                    it["pct_chg"] = store.round_num(lr.get("pct_chg"), 2)

    news_items: list[dict] = []
    news_archive_count = 0
    news_keywords: list[str] = []
    if news_limit > 0:
        q_clean = str(q or "").strip()
        extra_kws: list[str] = []
        if q_clean and items:
            # Smart expansion: searching by code ('600519') or pinyin ('gzmt'/'gt') also finds news mentioning the matched name!
            for it in items[:2]:
                nm = str(it.get("name") or "").strip()
                if nm and nm.casefold() != q_clean.casefold():
                    extra_kws.append(nm)
        try:
            # Ensure news archive has been warmed at least once if empty (non-blocking)
            resilient_feeds.get_fast_news_cached_or_bg(limit=20)
            nres = resilient_feeds.search_news_smart(
                query=q_clean,
                extra_keywords=extra_kws,
                limit=news_limit if q_clean else min(news_limit, 6),
            )
            news_items = nres.get("items") or []
            news_archive_count = int(nres.get("archive_count") or 0)
            news_keywords = nres.get("keywords") or []
        except Exception:
            news_items = []

    return _json({
        "query": q,
        "items": items,
        "news": news_items,
        "news_archive_count": news_archive_count,
        "news_keywords": news_keywords,
    })


def api_market(request: Request) -> Response:
    include_raw = request.query_params.get("include") in ("raw", "all")
    if request.query_params.get("refresh") == "1":
        return _json(services.get_market_overview(include_raw=include_raw), cache_max_age=0)
    ckey = "market:overview:raw" if include_raw else "market:overview"
    return _cached_json_response(
        ckey,
        5.0,
        lambda: services.get_market_overview(include_raw=include_raw),
        cache_max_age=5,
        request=request,
    )


async def api_sector_moneyflow(request: Request) -> Response:
    scope = str(request.query_params.get("scope") or "curated").strip().lower()
    date_param = (request.query_params.get("date") or "").strip() or None
    try:
        days = int(request.query_params.get("days") or 1)
    except ValueError:
        days = 1
    q = str(request.query_params.get("q") or "").strip()
    force = request.query_params.get("refresh") == "1"
    data = await asyncio.to_thread(
        sector_moneyflow.get_sector_moneyflow,
        scope=scope,
        date_param=date_param,
        days=days,
        query=q,
        force=force,
    )
    return _json(data, cache_max_age=0 if force or data.get("is_live") else 60)


def api_auction(request: Request) -> Response:
    date_param = (request.query_params.get("date") or "").strip() or None
    raw_wl = request.query_params.get("watchlist", "")
    codes = [c.strip() for c in raw_wl.split(",") if c.strip()]
    user = auth_web.current_user(request)
    if user and not codes and auth_web.is_supabase_configured():
        try:
            prof = auth_web.build_user_profile(user)
            codes = list(prof.get("watchlist") or [])
        except Exception:
            pass
    force_refresh = request.query_params.get("refresh") == "1"
    if not codes and not force_refresh:
        key = f"auction:{date_param or 'latest'}"
        return _cached_json_response(
            key,
            5.0,
            lambda: auction_service.get_auction_hub(date_param=date_param, watchlist_codes=[]),
            cache_max_age=5,
            request=request,
        )
    return _json(auction_service.get_auction_hub(date_param=date_param, watchlist_codes=codes), cache_max_age=0)


def api_auction_industry_stocks(request: Request) -> Response:
    from urllib.parse import unquote
    raw_name = request.path_params.get("industry_name", "")
    industry_name = unquote(raw_name).strip()
    date_param = (request.query_params.get("date") or "").strip() or None
    force_refresh = request.query_params.get("refresh") == "1"
    if force_refresh:
        return _json(auction_service.get_auction_industry_stocks(industry_name, date_param=date_param), cache_max_age=0)
    key = f"auction_ind:{date_param or 'latest'}:{industry_name}"
    return _cached_json_response(
        key,
        5.0,
        lambda: auction_service.get_auction_industry_stocks(industry_name, date_param=date_param),
        cache_max_age=5,
    )


def api_themes(request: Request) -> Response:
    return _cached_json_response("themes:hub", 10.0, services.get_themes_hub, cache_max_age=15, request=request)


def api_industry_stocks(request: Request) -> Response:
    l2_code = request.path_params["l2_code"]
    return _cached_json_response(
        f"ind_stocks:{l2_code}",
        15.0,
        lambda: industry_drill.get_industry_constituents(l2_code),
        cache_max_age=20,
        request=request,
    )


def api_concept_stocks(request: Request) -> Response:
    concept_key = request.path_params["concept_key"]
    return _cached_json_response(
        f"con_stocks:{concept_key}",
        15.0,
        lambda: industry_drill.get_concept_constituents(concept_key),
        cache_max_age=20,
        request=request,
    )


def api_stock_news_7d(request: Request) -> Response:
    symbol = request.path_params["symbol"]
    return _cached_json_response(
        f"stock_news7d:{symbol.upper()}",
        30.0,
        lambda: industry_drill.get_stock_7d_news_hub(symbol),
        cache_max_age=30,
        request=request,
    )


async def api_stock_abnormal_bypass(request: Request) -> JSONResponse:
    symbol = request.path_params["symbol"]
    try:
        wait_pct = float(request.query_params.get("wait_pct", "0"))
    except (TypeError, ValueError):
        wait_pct = 0.0
    try:
        index_pct = float(request.query_params.get("index_pct", "0"))
    except (TypeError, ValueError):
        index_pct = 0.0
    try:
        max_wait = int(request.query_params.get("max_wait", "5"))
    except (TypeError, ValueError):
        max_wait = 5
    name = (request.query_params.get("name") or "").strip()

    import abnormal_scanner
    data = await asyncio.to_thread(
        abnormal_scanner.simulate_symbol_bypass,
        symbol,
        wait_pct,
        index_pct,
        max_wait,
        name,
    )
    return _json(data, cache_max_age=30)


def api_stocks(request: Request) -> Response:
    return _cached_json_response("stocks:hub", 10.0, services.get_stocks_hub, cache_max_age=15, request=request)


def api_stock_detail(request: Request) -> Response:
    symbol = request.path_params["symbol"]
    period = request.query_params.get("period", "day")
    with_tech = request.query_params.get("tech", "1") != "0"
    key = f"stock_detail:{symbol.upper()}:{period}:{int(with_tech)}"
    return _cached_json_response(
        key,
        15.0,
        lambda: services.get_stock_detail(symbol, period=period, with_tech=with_tech),
        cache_max_age=15,
        request=request,
    )


def api_review(request: Request) -> Response:
    digest_date = request.query_params.get("date")
    return _cached_json_response(
        f"review:{digest_date or 'latest'}",
        15.0,
        lambda: services.get_review_hub(digest_date=digest_date),
        cache_max_age=20,
        request=request,
    )


def api_toolbox(request: Request) -> Response:
    section = request.path_params["section"]
    params = dict(request.query_params)
    if params:
        return _json(services.get_toolbox_data(section, params))
    ttl = 15.0 if section in ("news", "macro") else 30.0
    return _cached_json_response(
        f"toolbox:{section}",
        ttl,
        lambda: services.get_toolbox_data(section, {}),
        cache_max_age=int(ttl),
        request=request,
    )


def api_qp_proxy(request: Request) -> Response:
    """Allowlisted direct bridge to QuantPlay RealProvider endpoints (e.g. /api/qp/lhb/day)."""
    sub = "/" + request.path_params["subpath"].lstrip("/")
    qp_path = sub if sub.startswith("/api/") else f"/api{sub}"
    qs = request.url.query
    full_url = f"{qp_path}?{qs}" if qs else qp_path
    try:
        return _cached_json_response(
            f"qp:{full_url}",
            20.0,
            lambda: (qp_dispatch(_get_qp_provider(), {"id": "v2", "requests": [full_url]}).get("results") or [{}])[0],
            cache_max_age=20,
        )
    except ValueError as exc:
        return _json({"success": False, "error": str(exc)}, status_code=400)
    except Exception as exc:
        return _json({"success": False, "error": f"研究台数据读取异常: {type(exc).__name__}"}, status_code=500)


# ==================== Auth, Watchlist, Membership & Feedback ====================

def api_auth_me(request: Request) -> JSONResponse:
    user = auth_web.current_user(request)
    if not user:
        return _json({
            "logged_in": False,
            "is_vip": False,
            "is_admin": False,
            "plans": auth.get_all_plans(),
            "supabase_ready": auth_web.is_supabase_configured(),
        })
    profile = auth_web.build_user_profile(user)
    profile["plans"] = auth.get_all_plans()
    return _json(profile)


async def api_auth_login(request: Request) -> Response:
    body = await request.json()
    res, err = await asyncio.to_thread(auth_web.handle_login, str(body.get("email") or ""), str(body.get("password") or ""))
    if err:
        return _json({"ok": False, "error": err}, status_code=400)
    profile = await asyncio.to_thread(auth_web.build_user_profile, res["user"], bypass_cache=True)
    resp = _json({"ok": True, "profile": profile})
    return auth_web.set_auth_cookie(resp, res["token"], request)


async def api_auth_register(request: Request) -> Response:
    body = await request.json()
    res, err = await asyncio.to_thread(auth_web.handle_register, str(body.get("email") or ""), str(body.get("password") or ""))
    if err:
        return _json({"ok": False, "error": err}, status_code=400)
    profile = await asyncio.to_thread(auth_web.build_user_profile, res["user"], bypass_cache=True)
    resp = _json({"ok": True, "profile": profile})
    return auth_web.set_auth_cookie(resp, res["token"], request)


async def api_auth_logout(request: Request) -> JSONResponse:
    resp = _json({"ok": True})
    return auth_web.clear_auth_cookie(resp)


async def api_auth_change_password(request: Request) -> JSONResponse:
    u, err = _require_login(request)
    if err:
        return err
    body = await request.json()
    ok, msg = await asyncio.to_thread(
        auth_web.handle_change_password,
        u,
        str(body.get("current_password") or ""),
        str(body.get("new_password") or ""),
        str(body.get("confirm_password") or ""),
    )
    return _json({"ok": ok, "message": msg if ok else "", "error": "" if ok else msg}, status_code=200 if ok else 400)


async def api_auth_forgot_password(request: Request) -> JSONResponse:
    if not auth_web.is_supabase_configured():
        return _json({"ok": False, "error": "本地预览环境未连接账号库。"}, status_code=503)
    body = await request.json()
    email = str(body.get("email") or "").strip().lower()
    status, msg = await asyncio.to_thread(auth.request_password_reset, email)
    if status == "failed":
        return _json({"ok": False, "status": status, "error": msg}, status_code=400)
    return _json({"ok": True, "status": status, "message": msg}, status_code=200)


async def api_auth_reset_password(request: Request) -> JSONResponse:
    if not auth_web.is_supabase_configured():
        return _json({"ok": False, "error": "本地预览环境未连接账号库。"}, status_code=503)
    body = await request.json()
    ok, msg = await asyncio.to_thread(
        auth.reset_password_with_code,
        str(body.get("email") or ""),
        str(body.get("code") or ""),
        str(body.get("new_password") or ""),
        str(body.get("confirm_password") or ""),
    )
    return _json({"ok": ok, "message": msg if ok else "", "error": "" if ok else msg}, status_code=200 if ok else 400)


_VIP_QUOTE_LOCK = threading.Lock()
_VIP_QUOTE_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}


async def api_vip_live_quotes(request: Request) -> Response:
    """VIP-exclusive 10-second fast quotes for watchlist / stock drawer (5s per-symbol dedup cache)."""
    profile = await asyncio.to_thread(_optional_profile, request)
    if not profile or not profile.get("logged_in"):
        return _json({"ok": False, "vip_required": True, "error": "请先登录 VIP 账号以启用 10 秒极速刷新。"}, status_code=401)
    if not profile.get("is_vip"):
        return _json({
            "ok": False,
            "vip_required": True,
            "error": "自选与个股 10 秒极速刷新为会员专属权益，免费用户跟随全站 30 秒同步。",
        }, status_code=403)

    body = await request.json()
    raw_codes = body.get("codes") if isinstance(body, dict) else []
    if not isinstance(raw_codes, list):
        raw_codes = []
    codes = list(dict.fromkeys(store.norm_symbol(str(c)) for c in raw_codes if store.norm_symbol(str(c))))[:30]
    if not codes:
        return _json({"ok": True, "items": {}, "quote_time": ""})

    now_m = time.monotonic()
    items: dict[str, dict[str, Any]] = {}
    missing: list[str] = []
    with _VIP_QUOTE_LOCK:
        for c in codes:
            hit = _VIP_QUOTE_CACHE.get(c)
            if hit and hit[0] > now_m:
                items[c] = hit[1]
            else:
                missing.append(c)

    if missing:
        fetched = await asyncio.to_thread(resilient_feeds.fetch_batch_quotes, missing, 5.0)
        exp = time.monotonic() + 5.0
        with _VIP_QUOTE_LOCK:
            if len(_VIP_QUOTE_CACHE) > 2000:
                _VIP_QUOTE_CACHE.clear()
            for c, q in (fetched or {}).items():
                if isinstance(q, dict):
                    _VIP_QUOTE_CACHE[c] = (exp, q)
                    items[c] = q

    qt = next((str(v.get("quote_time") or "") for v in items.values() if v.get("quote_time")), "")
    return _json({"ok": True, "quote_time": qt, "items": items}, cache_max_age=0)


async def api_watchlist_health(request: Request) -> Response:
    body = await request.json()
    codes = body.get("codes") if isinstance(body, dict) else []
    if not isinstance(codes, list):
        codes = []

    def _eval() -> dict[str, Any]:
        _, _, live_map = services._live_stock_map(services.live_mod.read_file("market-live.json"))
        session = services._session_mode()
        return {
            "session": session,
            "items": services._evaluate_watchlist([str(c) for c in codes], live_map or None),
        }

    return _json(await asyncio.to_thread(_eval), cache_max_age=0)


async def api_watchlist_save(request: Request) -> Response:
    user = auth_web.current_user(request)
    if not user:
        return _json({"ok": False, "error": "请先登录账号以同步自选股。"}, status_code=401)
    if not auth_web.is_supabase_configured():
        return _json({"ok": False, "error": "未配置云端数据库。"}, status_code=503)
    body = await request.json()
    codes = [store.norm_symbol(c) for c in (body.get("codes") or []) if store.norm_symbol(c)]
    codes = list(dict.fromkeys(codes))[:100]
    ok = await asyncio.to_thread(database.update_user_watchlist, user["user_id"], codes)
    if ok:
        auth_web.invalidate_user_cache(user["user_id"])
    return _json({"ok": bool(ok), "watchlist": codes})


def _client_ip(request: Request) -> str:
    return request.headers.get("x-forwarded-for", "").split(",")[0].strip() or (request.client.host if request.client else "local")


def _optional_profile(request: Request) -> dict[str, Any] | None:
    u = auth_web.current_user(request)
    return auth_web.build_user_profile(u) if u else None


# ==================== 条件选股 ====================
# 会员状态按用户缓存 60 秒，避免每次筛选都查 Supabase；限流按用户/IP 的滑动窗口（进程内）。
_SCR_TIER_CACHE: dict[int, tuple[float, str]] = {}
_SCR_RATE: dict[str, list[float]] = {}
_SCR_LOCK = threading.Lock()
_SCR_RATE_WINDOW = 10.0
_SCR_RATE_MAX = 20


def _screener_tier(request: Request) -> tuple[str, str]:
    u = auth_web.current_user(request)
    if not u:
        return "guest", f"ip:{_client_ip(request)}"
    key = f"u:{u['user_id']}"
    if u.get("is_admin"):
        return "vip", key
    now = time.monotonic()
    with _SCR_LOCK:
        hit = _SCR_TIER_CACHE.get(u["user_id"])
        if hit and hit[0] > now:
            return hit[1], key
    tier = "free"
    if auth_web.is_supabase_configured():
        try:
            d = database.get_vip_status_detail(u["user_id"]) or {}
            tier = "vip" if (d.get("is_active") or d.get("is_vip")) else "free"
        except Exception:
            tier = "free"
    with _SCR_LOCK:
        if len(_SCR_TIER_CACHE) > 5000:
            _SCR_TIER_CACHE.clear()
        _SCR_TIER_CACHE[u["user_id"]] = (now + 60.0, tier)
    return tier, key


def _screener_rate_ok(key: str) -> bool:
    now = time.monotonic()
    with _SCR_LOCK:
        hits = [t for t in _SCR_RATE.get(key, []) if now - t < _SCR_RATE_WINDOW]
        if len(hits) >= _SCR_RATE_MAX:
            _SCR_RATE[key] = hits
            return False
        hits.append(now)
        if len(_SCR_RATE) > 20000:
            _SCR_RATE.clear()
        _SCR_RATE[key] = hits
    return True


def _scr_error(e: Exception) -> JSONResponse:
    if isinstance(e, screener.ScreenerError):
        return _json({"ok": False, "error": str(e), **e.extra}, status_code=e.status)
    return _json({"ok": False, "error": "筛选失败，请稍后重试。"}, status_code=500)


def api_screener_meta(request: Request) -> Response:
    tier, _ = _screener_tier(request)
    eff = "vip" if tier == "vip" else "free"
    try:
        base = _RESP_CACHE.get_or_compute("screener:meta", 30.0, lambda: screener.get_meta("free"))
    except Exception as e:  # noqa: BLE001
        return _scr_error(e)
    return _json({**base, "tier": eff, "logged_in": tier != "guest"}, cache_max_age=0)


async def api_screener_query(request: Request) -> Response:
    tier, key = await asyncio.to_thread(_screener_tier, request)
    if not _screener_rate_ok(key):
        return _json({"ok": False, "error": "操作太频繁，请稍候几秒再试。"}, status_code=429)
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}
    eff = "vip" if tier == "vip" else "free"
    if body.get("watchlist_only"):
        user = auth_web.current_user(request)
        if user:
            try:
                prof = await asyncio.to_thread(auth_web.build_user_profile, user)
                db_wl = prof.get("watchlist") or []
                req_wl = body.get("watchlist_codes") if isinstance(body.get("watchlist_codes"), list) else []
                body = {**body, "watchlist_codes": list(dict.fromkeys([*db_wl, *req_wl]))}
            except Exception:
                pass
    try:
        res = await asyncio.to_thread(screener.run_query, body, eff)
    except Exception as e:  # noqa: BLE001
        return _scr_error(e)
    res["logged_in"] = tier != "guest"
    return _json(res, cache_max_age=0)


async def api_screener_export(request: Request) -> Response:
    tier, key = await asyncio.to_thread(_screener_tier, request)
    if tier != "vip":
        return _json({"ok": False, "vip_required": True, "error": "导出 CSV 为会员专属功能。"}, status_code=403)
    if not _screener_rate_ok(key):
        return _json({"ok": False, "error": "操作太频繁，请稍候几秒再试。"}, status_code=429)
    try:
        body = await request.json()
    except Exception:
        body = {}
    try:
        text = await asyncio.to_thread(screener.export_csv, body if isinstance(body, dict) else {})
    except Exception as e:  # noqa: BLE001
        return _scr_error(e)
    fname = f"screener_{time.strftime('%Y%m%d_%H%M')}.csv"
    return Response(
        content=text.encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{fname}"', "Cache-Control": "no-store"},
    )


def _load_user_screener_presets(user_id: int, max_count: int) -> list[dict]:
    if not auth_web.is_supabase_configured():
        return []
    try:
        raw, err = database.get_site_setting(f"user_screener_presets:{user_id}", None)
        if err or not raw:
            return []
        parsed = json.loads(raw) if isinstance(raw, str) else raw
        return screener.sanitize_presets(parsed, max_count)
    except Exception:
        return []


async def api_screener_presets_get(request: Request) -> Response:
    user = auth_web.current_user(request)
    if not user:
        return _json({"ok": True, "logged_in": False, "presets": [], "max_presets": screener.FREE_LIMITS["max_presets"]}, cache_max_age=0)
    tier, _ = await asyncio.to_thread(_screener_tier, request)
    max_n = screener.VIP_LIMITS["max_presets"] if tier == "vip" else screener.FREE_LIMITS["max_presets"]
    presets = await asyncio.to_thread(_load_user_screener_presets, int(user["user_id"]), max_n)
    return _json({"ok": True, "logged_in": True, "tier": "vip" if tier == "vip" else "free", "presets": presets, "max_presets": max_n}, cache_max_age=0)


async def api_screener_presets_save(request: Request) -> Response:
    u, err = _require_login(request)
    if err:
        return err
    tier, key = await asyncio.to_thread(_screener_tier, request)
    if not _screener_rate_ok(key):
        return _json({"ok": False, "error": "操作太频繁，请稍候几秒再试。"}, status_code=429)
    try:
        body = await request.json()
    except Exception:
        body = {}
    raw_presets = body.get("presets") if isinstance(body, dict) else []
    if not isinstance(raw_presets, list):
        return _json({"ok": False, "error": "presets 必须是列表。"}, status_code=400)
    is_vip = tier == "vip"
    max_n = screener.VIP_LIMITS["max_presets"] if is_vip else screener.FREE_LIMITS["max_presets"]
    if len(raw_presets) > max_n:
        msg = f"免费版最多云端保存 {max_n} 套选股方案，开通会员可存 {screener.VIP_LIMITS['max_presets']} 套。" if not is_vip else f"最多保存 {max_n} 套方案。"
        return _json({"ok": False, "vip_required": not is_vip, "error": msg, "max_presets": max_n}, status_code=403 if not is_vip else 400)
    clean = screener.sanitize_presets(raw_presets, max_n)
    if not auth_web.is_supabase_configured():
        return _json({"ok": True, "presets": clean, "max_presets": max_n, "synced": False}, cache_max_age=0)
    uid = int(u["user_id"])
    ok, derr = await asyncio.to_thread(
        database.set_site_setting,
        f"user_screener_presets:{uid}",
        json.dumps(clean, ensure_ascii=False),
        f"user:{uid}",
    )
    if not ok:
        return _json({"ok": False, "error": f"云端保存失败：{derr}"}, status_code=500)
    return _json({"ok": True, "presets": clean, "max_presets": max_n, "synced": True}, cache_max_age=0)


def api_ai_quota(request: Request) -> JSONResponse:
    return _json(ai_mining.get_quota_status(_optional_profile(request), _client_ip(request)))


async def api_ai_mine_news(request: Request) -> Response:
    body = await request.json()
    profile = await asyncio.to_thread(_optional_profile, request)
    res, code = await asyncio.to_thread(
        ai_mining.mine_news_catalyst,
        news_id=str(body.get("news_id") or ""),
        title=str(body.get("title") or ""),
        content=str(body.get("content") or ""),
        publish_time=str(body.get("time") or ""),
        model_tier=str(body.get("model_tier") or "flash"),
        user_profile=profile,
        client_ip=_client_ip(request),
    )
    return _json(res, status_code=code)


async def api_ai_mine_stock_news(request: Request) -> Response:
    body = await request.json()
    profile = await asyncio.to_thread(_optional_profile, request)
    res, code = await asyncio.to_thread(
        ai_mining.mine_stock_news_diffusion,
        symbol=str(body.get("symbol") or ""),
        stock_name=str(body.get("stock_name") or ""),
        news_id=str(body.get("news_id") or ""),
        title=str(body.get("title") or ""),
        content=str(body.get("content") or ""),
        publish_time=str(body.get("time") or ""),
        model_tier=str(body.get("model_tier") or "flash"),
        user_profile=profile,
        client_ip=_client_ip(request),
    )
    return _json(res, status_code=code)


async def api_ai_mine_stock(request: Request) -> Response:
    body = await request.json()
    profile = await asyncio.to_thread(_optional_profile, request)
    res, code = await asyncio.to_thread(
        ai_mining.mine_stock_diffusion,
        symbol=str(body.get("symbol") or ""),
        model_tier=str(body.get("model_tier") or "flash"),
        user_profile=profile,
        client_ip=_client_ip(request),
    )
    return _json(res, status_code=code)


def api_ai_stock_cache(request: Request) -> JSONResponse:
    symbol = request.path_params["symbol"]
    model_tier = request.query_params.get("model_tier", "flash")
    res = ai_mining.get_cached_stock_diffusion(
        symbol=symbol,
        model_tier=model_tier,
        user_profile=_optional_profile(request),
        client_ip=_client_ip(request),
    )
    return _json(res)


async def api_feedback_submit(request: Request) -> JSONResponse:
    import hashlib
    from uuid import uuid4
    body = await request.json()
    if not isinstance(body, dict):
        body = {}
    kind = str(body.get("kind") or "").strip().lower()
    section = str(body.get("section") or "").strip()[:160]
    is_wish = kind == "wish" or section.startswith("许愿池")
    raw_category = str(body.get("category") or "功能建议").strip()
    legacy_category_map = {
        "数据异常": "数据有误",
        "界面问题": "页面报错",
    }
    category = legacy_category_map.get(raw_category, raw_category)
    if category not in database.SITE_FEEDBACK_CATEGORIES:
        category = "功能建议" if is_wish else "其他"
    if is_wish and not section:
        section = "许愿池"
    message = str(body.get("message") or "").strip()
    page = str(body.get("page") or "今日驾驶舱").strip()
    contact = str(body.get("contact") or "").strip()
    if len(message) < 5:
        prompt = "请至少填写 5 个字的功能愿望描述。" if is_wish else "请至少填写 5 个字的具体反馈内容。"
        return _json({"ok": False, "error": prompt}, status_code=400)
    if not auth_web.is_supabase_configured():
        return _json({
            "ok": True,
            "mode": "local_preview",
            "message": "本地预览模式下已校验通过，上线后将直接写入许愿池。" if is_wish else "本地预览模式下已校验通过，上线后将直接写入反馈收件箱。",
        })
    user = auth_web.current_user(request)
    client_ip = request.headers.get("x-forwarded-for", "").split(",")[0].strip() or (request.client.host if request.client else "local")
    visitor_key = hashlib.sha256(f"chilam-v2-fb:{client_ip}".encode("utf-8")).hexdigest()
    try:
        row, err = await asyncio.to_thread(
            database.create_site_feedback,
            category=category,
            message=message[:1000],
            page=page[:80],
            section=section,
            contact=contact[:120],
            user_id=user["user_id"] if user else None,
            visitor_key=None if user else visitor_key,
            session_key=uuid4().hex,
        )
        if err or not row:
            err_code = str(err.get("code") or "") if isinstance(err, dict) else ""
            err_msg = str(err.get("message") or "").strip() if isinstance(err, dict) else ""
            if "RATE_LIMIT" in err_code:
                return _json({"ok": False, "error": err_msg or "提交过于频繁，请稍后再试。"}, status_code=429)
            if err_code in ("INVALID_CATEGORY", "MESSAGE_TOO_SHORT", "MESSAGE_TOO_LONG"):
                return _json({"ok": False, "error": err_msg or "提交内容格式不符合要求。"}, status_code=400)
            return _json({"ok": False, "error": err_msg or ("愿望提交失败，请稍后重试。" if is_wish else "反馈写入失败，请稍后重试。")}, status_code=502)
        return _json({
            "ok": True,
            "message": "愿望已投入许愿池，站长会认真评估每一条功能建议！" if is_wish else "感谢反馈，已收到并记录！",
        })
    except Exception:
        return _json({"ok": False, "error": "愿望提交暂时失败，请稍后重试。" if is_wish else "反馈提交暂时失败，请稍后重试。"}, status_code=500)


# ==================== Member Self-Service (Push Binding, Prefs, Orders) ====================

def _require_login(request: Request) -> tuple[dict | None, JSONResponse | None]:
    u = auth_web.current_user(request)
    if not u:
        return None, _json({"ok": False, "error": "请先登录账号。"}, status_code=401)
    return u, None


def _require_admin(request: Request) -> tuple[dict | None, JSONResponse | None]:
    u = auth_web.current_user(request)
    if not u:
        return None, _json({"ok": False, "error": "请先登录管理员账号。"}, status_code=401)
    if not u.get("is_admin"):
        return None, _json({"ok": False, "error": "无管理员权限。"}, status_code=403)
    return u, None


def api_member_status(request: Request) -> JSONResponse:
    u, err = _require_login(request)
    if err:
        return err
    return _json(portal.get_member_status(u))


def api_member_wx_qrcode(request: Request) -> JSONResponse:
    u, err = _require_login(request)
    if err:
        return err
    res, code = portal.create_wx_qrcode(u)
    return _json(res, status_code=code)


async def api_member_wx_confirm(request: Request) -> Response:
    u, err = _require_login(request)
    if err:
        return err
    body = await request.json()
    res, code = await asyncio.to_thread(portal.confirm_wx_qrcode, u, str(body.get("code") or ""))
    if code == 200 and isinstance(res, dict) and res.get("ok"):
        auth_web.invalidate_user_cache(u["user_id"])
    return _json(res, status_code=code)


def api_member_wx_unbind(request: Request) -> Response:
    u, err = _require_login(request)
    if err:
        return err
    res, code = portal.unbind_wx(u)
    if code == 200 and isinstance(res, dict) and res.get("ok"):
        auth_web.invalidate_user_cache(u["user_id"])
    return _json(res, status_code=code)


async def api_member_push_prefs(request: Request) -> JSONResponse:
    u, err = _require_login(request)
    if err:
        return err
    body = await request.json()
    ok, prefs, msg = await asyncio.to_thread(portal.save_user_push_prefs, u["user_id"], body if isinstance(body, dict) else {})
    return _json({"ok": ok, "prefs": prefs, "message": msg}, status_code=200 if ok else 500)


async def api_member_push_test(request: Request) -> JSONResponse:
    u, err = _require_login(request)
    if err:
        return err
    res, code = await asyncio.to_thread(portal.send_member_test_push, u)
    return _json(res, status_code=code)


async def api_member_email_push_save(request: Request) -> JSONResponse:
    u, err = _require_login(request)
    if err:
        return err
    body = await request.json()
    if not isinstance(body, dict):
        body = {}
    enabled = bool(body.get("enabled", True))
    custom_email = str(body.get("email") or "")
    res, code = await asyncio.to_thread(portal.save_user_email_push_setting, u, enabled, custom_email)
    return _json(res, status_code=code)


async def api_review_plans_get(request: Request) -> JSONResponse:
    user = auth_web.current_user(request)
    if not user:
        return _json({"ok": True, "logged_in": False, "plans": [], "is_live": False}, cache_max_age=0)
    plans, is_live = await asyncio.to_thread(alerts.get_user_review_plans, int(user["user_id"]))
    return _json({"ok": True, "logged_in": True, "plans": plans, "is_live": is_live}, cache_max_age=0)


async def api_review_plans_save(request: Request) -> JSONResponse:
    u, err = _require_login(request)
    if err:
        return err
    try:
        body = await request.json()
    except Exception:
        body = {}
    raw = body.get("plans") if isinstance(body, dict) else []
    ok, plans, is_live, msg = await asyncio.to_thread(alerts.save_user_review_plans, int(u["user_id"]), raw)
    return _json({"ok": ok, "plans": plans, "is_live": is_live, "message": msg}, status_code=200 if ok else 500)


async def api_member_alerts_get(request: Request) -> Response:
    u, err = _require_login(request)
    if err:
        return err
    cfg = await asyncio.to_thread(alerts.get_user_alert_config_public, int(u["user_id"]))
    wl = (await asyncio.to_thread(lambda: auth_web.build_user_profile(u).get("watchlist") or [])) if auth_web.is_supabase_configured() else []
    preview = await asyncio.to_thread(alerts.evaluate_alerts, wl, cfg)
    return _json({"ok": True, "config": cfg, "preview": preview}, cache_max_age=0)


async def api_member_alerts_save(request: Request) -> Response:
    u, err = _require_login(request)
    if err:
        return err
    try:
        body = await request.json()
    except Exception:
        body = {}
    ok, cfg, msg = await asyncio.to_thread(alerts.save_user_alert_config, int(u["user_id"]), body if isinstance(body, dict) else {})
    return _json({"ok": ok, "config": cfg, "message": msg}, status_code=200 if ok else 400)


async def api_member_alerts_test(request: Request) -> Response:
    u, err = _require_login(request)
    if err:
        return err
    wl = (await asyncio.to_thread(lambda: auth_web.build_user_profile(u).get("watchlist") or [])) if auth_web.is_supabase_configured() else []
    res, code = await asyncio.to_thread(alerts.test_user_webhook, int(u["user_id"]), wl)
    return _json(res, status_code=code)


async def api_alerts_preview(request: Request) -> JSONResponse:
    try:
        body = await request.json()
    except Exception:
        body = {}
    wl = body.get("watchlist") if isinstance(body, dict) and isinstance(body.get("watchlist"), list) else []
    rules = body.get("rules") if isinstance(body, dict) and isinstance(body.get("rules"), dict) else None
    ev = await asyncio.to_thread(alerts.evaluate_alerts, [str(c) for c in wl], rules)
    return _json(ev, cache_max_age=0)


async def api_member_email_push_test(request: Request) -> JSONResponse:
    u, err = _require_login(request)
    if err:
        return err
    res, code = await asyncio.to_thread(portal.send_member_test_email, u)
    return _json(res, status_code=code)


async def api_member_create_order(request: Request) -> JSONResponse:
    u, err = _require_login(request)
    if err:
        return err
    body = await request.json()
    res, code = await asyncio.to_thread(
        portal.create_member_order,
        u,
        str(body.get("plan_key") or ""),
        str(body.get("payment_method") or "wechat"),
    )
    return _json(res, status_code=code)


def api_member_cancel_order(request: Request) -> JSONResponse:
    u, err = _require_login(request)
    if err:
        return err
    pid = int(request.path_params["payment_id"])
    res, code = portal.cancel_member_order(u, pid)
    return _json(res, status_code=code)


# ==================== Admin Console (is_admin=True ONLY) ====================

def api_admin_overview(request: Request) -> JSONResponse:
    _, err = _require_admin(request)
    if err:
        return err
    return _json(portal.get_admin_overview())


def api_admin_ops_health(request: Request) -> JSONResponse:
    _, err = _require_admin(request)
    if err:
        return err
    try:
        days = int(request.query_params.get("days") or 7)
    except ValueError:
        days = 7
    return _json(portal.get_admin_ops_health(days=days), cache_max_age=0)


def api_payment_qr(request: Request) -> Response:
    """Serve allowlisted local payment QR images (wechat / alipay) from assets/."""
    channel = str(request.path_params.get("channel") or "").strip().lower()
    mapping = {
        "wechat": store.ROOT / "assets" / "wechat_pay.jpg",
        "alipay": store.ROOT / "assets" / "alipay_pay.jpg",
    }
    target = mapping.get(channel)
    if not target or not target.is_file():
        return _json({"ok": False, "error": "未找到对应收款码图片"}, status_code=404)
    return FileResponse(target, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=3600"})


async def api_admin_grant_vip(request: Request) -> Response:
    _, err = _require_admin(request)
    if err:
        return err
    uid = int(request.path_params["user_id"])
    body = await request.json()
    res, code = await asyncio.to_thread(
        portal.admin_grant_vip,
        uid,
        str(body.get("plan_key") or "monthly"),
        body.get("months"),
        str(body.get("mode") or "auto"),
    )
    if code == 200:
        auth_web.invalidate_user_cache(uid)
        with _SCR_LOCK:
            _SCR_TIER_CACHE.pop(uid, None)
    return _json(res, status_code=code)


async def api_admin_issue_reset_code(request: Request) -> JSONResponse:
    _, err = _require_admin(request)
    if err:
        return err
    body = await request.json()
    email = str(body.get("email") or "").strip().lower()
    if not email:
        return _json({"ok": False, "error": "缺少目标邮箱。"}, status_code=400)
    ok, code_plain, note = await asyncio.to_thread(auth.admin_issue_reset_code, email)
    if not ok:
        return _json({"ok": False, "error": note}, status_code=400)
    return _json({"ok": True, "email": email, "code": code_plain, "note": note}, status_code=200)


def api_admin_confirm_payment(request: Request) -> Response:
    admin_u, err = _require_admin(request)
    if err:
        return err
    pid = int(request.path_params["payment_id"])
    res, code = portal.admin_confirm_payment(pid, admin_u["user_id"])
    if code == 200:
        auth_web.invalidate_user_cache(None)
        with _SCR_LOCK:
            _SCR_TIER_CACHE.clear()
    return _json(res, status_code=code)


def api_admin_cancel_payment(request: Request) -> JSONResponse:
    _, err = _require_admin(request)
    if err:
        return err
    pid = int(request.path_params["payment_id"])
    ok = database.cancel_payment(pid)
    return _json({"ok": ok, "message": "订单已取消" if ok else "取消失败"}, status_code=200 if ok else 400)


def api_admin_restore_payment(request: Request) -> JSONResponse:
    _, err = _require_admin(request)
    if err:
        return err
    pid = int(request.path_params["payment_id"])
    ok, msg = database.restore_payment_to_pending(pid)
    return _json({"ok": ok, "message": msg}, status_code=200 if ok else 400)


def api_admin_handle_feedback(request: Request) -> JSONResponse:
    admin_u, err = _require_admin(request)
    if err:
        return err
    fb_id = int(request.path_params["fb_id"])
    res = database.mark_site_feedback_handled(fb_id, handled_by=admin_u.get("email"))
    ok = bool(res[0]) if isinstance(res, tuple) else bool(res)
    err_msg = (res[1].get("message") if isinstance(res, tuple) and isinstance(res[1], dict) else "") if not ok else ""
    return _json({"ok": ok, "message": "已标记处理" if ok else (err_msg or "更新失败")}, status_code=200 if ok else 400)


async def api_admin_save_settings(request: Request) -> Response:
    admin_u, err = _require_admin(request)
    if err:
        return err
    body = await request.json()
    res, code = await asyncio.to_thread(portal.admin_save_settings, body if isinstance(body, dict) else {}, admin_u["email"])
    if code == 200:
        auth.invalidate_plans_cache()
    return _json(res, status_code=code)


async def api_admin_push_preview(request: Request) -> JSONResponse:
    admin_u, err = _require_admin(request)
    if err:
        return err
    body = await request.json()
    wl = body.get("watchlist") if isinstance(body.get("watchlist"), list) else []
    prefs = body.get("prefs") if isinstance(body.get("prefs"), dict) else None
    send_to_me = bool(body.get("send_to_me"))
    channel = str(body.get("channel") or "wx").strip().lower()
    res, code = await asyncio.to_thread(portal.admin_preview_or_send_push, admin_u, wl, prefs, send_to_me, channel)
    return _json(res, status_code=code)


# ==================== SPA Fallback Serving ====================

async def spa_fallback(request: Request) -> Response:
    req_path = request.path_params.get("full_path", "")
    if req_path:
        candidate = (WEB_DIST / req_path).resolve()
        try:
            candidate.relative_to(WEB_DIST.resolve())
            if candidate.is_file():
                headers = {"Cache-Control": "public, max-age=604800, immutable"} if req_path.startswith("assets/") else {}
                return FileResponse(candidate, headers=headers)
        except ValueError:
            pass
        # Never return SPA index.html (HTTP 200) for missing API / machine-readable endpoints
        norm_p = req_path.lstrip("/").lower()
        if (
            norm_p.startswith(("api/", "mcp", ".well-known/", "agent/"))
            or norm_p.endswith((".json", ".md", ".xml", ".txt", ".py"))
        ):
            return JSONResponse(
                {
                    "ok": False,
                    "error": f"Not Found: /{req_path}",
                    "hint": "Check /llms.txt, /.well-known/mcp.json, or /api/agent/v1/tools.json for available endpoints.",
                },
                status_code=404,
                headers={"Cache-Control": "no-store"},
            )
    index = WEB_DIST / "index.html"
    if index.is_file():
        return FileResponse(index, headers={"Cache-Control": "no-cache"})
    return JSONResponse({"service": "chilam-club-v2", "message": "Frontend not built yet. Run npm run build in web/."})


# ==================== Live SSE Push Stream (replaces 18 req/min blind polling) ====================

_SSE_SUBSCRIBERS: set[asyncio.Queue[str]] = set()
_SSE_WATCHER_TASK: asyncio.Task | None = None


def _file_sig(path: Path) -> tuple[int, int] | None:
    try:
        st = path.stat()
        return (st.st_mtime_ns, st.st_size)
    except OSError:
        return None


async def _sse_watcher_loop() -> None:
    """Single lightweight watcher (0.01ms/2s, 0 upstream calls) broadcasting snapshot ticks."""
    live_path = services.live_mod.CACHE / "market-live.json"
    news_path = resilient_feeds._FEED_DIR / "fast_news.json"
    last_live = _file_sig(live_path)
    last_news = _file_sig(news_path)
    while True:
        await asyncio.sleep(2.0)
        if not _SSE_SUBSCRIBERS:
            continue
        cur_live = _file_sig(live_path)
        if cur_live is not None and cur_live != last_live:
            last_live = cur_live
            msg = f"event: tick\ndata: {{\"kind\":\"market\",\"rev\":\"{cur_live[0]}\"}}\n\n"
            for q in list(_SSE_SUBSCRIBERS):
                try:
                    q.put_nowait(msg)
                except asyncio.QueueFull:
                    pass
        cur_news = _file_sig(news_path)
        if cur_news is not None and cur_news != last_news:
            last_news = cur_news
            msg = f"event: tick\ndata: {{\"kind\":\"news\",\"rev\":\"{cur_news[0]}\"}}\n\n"
            for q in list(_SSE_SUBSCRIBERS):
                try:
                    q.put_nowait(msg)
                except asyncio.QueueFull:
                    pass


async def api_live_stream(request: Request) -> StreamingResponse:
    """Server-Sent Events stream notifying tabs immediately when snapshots advance."""
    global _SSE_WATCHER_TASK
    if _SSE_WATCHER_TASK is None or _SSE_WATCHER_TASK.done():
        _SSE_WATCHER_TASK = asyncio.create_task(_sse_watcher_loop())

    q: asyncio.Queue[str] = asyncio.Queue(maxsize=32)
    _SSE_SUBSCRIBERS.add(q)

    async def _gen():
        try:
            yield 'event: ready\ndata: {"ok":true}\n\n'
            while True:
                if await request.is_disconnected():
                    break
                try:
                    msg = await asyncio.wait_for(q.get(), timeout=25.0)
                    yield msg
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
        finally:
            _SSE_SUBSCRIBERS.discard(q)

    return StreamingResponse(
        _gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-store",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


routes = [
    Route("/healthz", healthz, methods=["GET"]),
    Route("/api/v2/stream", api_live_stream, methods=["GET"]),
    Route("/api/v2/cockpit", api_cockpit, methods=["GET"]),
    Route("/api/v2/portrait", api_portrait, methods=["GET"]),
    Route("/api/v2/auction", api_auction, methods=["GET"]),
    Route("/api/v2/auction/industry/{industry_name:str}", api_auction_industry_stocks, methods=["GET"]),
    Route("/api/v2/search", api_search, methods=["GET"]),
    Route("/api/v2/market", api_market, methods=["GET"]),
    Route("/api/v2/resonance", api_resonance, methods=["GET"]),
    Route("/api/v2/resonance/refresh-constituents", api_resonance_refresh_constituents, methods=["POST"]),
    Route("/api/v2/intraday-chart", api_intraday_chart, methods=["GET"]),
    Route("/api/v2/intraday-chart/batch", api_intraday_chart_batch, methods=["GET"]),
    Route("/api/v2/cockpit/horse-race", api_cockpit_horse_race, methods=["GET"]),
    Route("/api/v2/desk/prefs", api_desk_prefs_get, methods=["GET"]),
    Route("/api/v2/desk/prefs", api_desk_prefs_save, methods=["PUT"]),
    Route("/api/v2/options/chain", api_options_chain, methods=["GET"]),
    Route("/api/v2/radar/institution", api_institution_radar, methods=["GET"]),
    Route("/api/v2/toolbox/rebalance-impact", api_rebalance_impact, methods=["GET", "POST"]),
    Route("/api/v2/market/sector-moneyflow", api_sector_moneyflow, methods=["GET"]),
    Route("/api/v2/themes", api_themes, methods=["GET"]),
    Route("/api/v2/themes/industry/{l2_code:str}/stocks", api_industry_stocks, methods=["GET"]),
    Route("/api/v2/themes/concept/{concept_key:str}/stocks", api_concept_stocks, methods=["GET"]),
    Route("/api/v2/stocks", api_stocks, methods=["GET"]),
    Route("/api/v2/screener/meta", api_screener_meta, methods=["GET"]),
    Route("/api/v2/screener/query", api_screener_query, methods=["POST"]),
    Route("/api/v2/screener/export", api_screener_export, methods=["POST"]),
    Route("/api/v2/screener/presets", api_screener_presets_get, methods=["GET"]),
    Route("/api/v2/screener/presets", api_screener_presets_save, methods=["PUT"]),
    Route("/api/v2/stocks/{symbol:str}/news", api_stock_news_7d, methods=["GET"]),
    Route("/api/v2/stocks/{symbol:str}/abnormal-bypass", api_stock_abnormal_bypass, methods=["GET"]),
    Route("/api/v2/stocks/{symbol:str}", api_stock_detail, methods=["GET"]),
    Route("/api/v2/review", api_review, methods=["GET"]),
    Route("/api/v2/review/plans", api_review_plans_get, methods=["GET"]),
    Route("/api/v2/review/plans", api_review_plans_save, methods=["PUT"]),
    Route("/api/v2/alerts/preview", api_alerts_preview, methods=["POST"]),
    Route("/api/v2/toolbox/{section:str}", api_toolbox, methods=["GET"]),
    Route("/api/qp/{subpath:path}", api_qp_proxy, methods=["GET"]),
    Route("/api/v2/auth/me", api_auth_me, methods=["GET"]),
    Route("/api/v2/auth/login", api_auth_login, methods=["POST"]),
    Route("/api/v2/auth/register", api_auth_register, methods=["POST"]),
    Route("/api/v2/auth/logout", api_auth_logout, methods=["POST"]),
    Route("/api/v2/auth/change-password", api_auth_change_password, methods=["POST"]),
    Route("/api/v2/auth/forgot-password", api_auth_forgot_password, methods=["POST"]),
    Route("/api/v2/auth/reset-password", api_auth_reset_password, methods=["POST"]),
    Route("/api/v2/live/quotes", api_vip_live_quotes, methods=["POST"]),
    Route("/api/v2/watchlist/health", api_watchlist_health, methods=["POST"]),
    Route("/api/v2/watchlist", api_watchlist_save, methods=["PUT"]),
    Route("/api/v2/ai/quota", api_ai_quota, methods=["GET"]),
    Route("/api/v2/ai/mine-news", api_ai_mine_news, methods=["POST"]),
    Route("/api/v2/ai/mine-stock-news", api_ai_mine_stock_news, methods=["POST"]),
    Route("/api/v2/ai/mine-stock", api_ai_mine_stock, methods=["POST"]),
    Route("/api/v2/ai/stock-cache/{symbol:str}", api_ai_stock_cache, methods=["GET"]),
    Route("/api/v2/feedback", api_feedback_submit, methods=["POST"]),
    Route("/api/v2/payment-qr/{channel:str}", api_payment_qr, methods=["GET"]),
    Route("/api/v2/member/status", api_member_status, methods=["GET"]),
    Route("/api/v2/member/push/qrcode", api_member_wx_qrcode, methods=["POST"]),
    Route("/api/v2/member/push/confirm", api_member_wx_confirm, methods=["POST"]),
    Route("/api/v2/member/push/unbind", api_member_wx_unbind, methods=["POST"]),
    Route("/api/v2/member/push/prefs", api_member_push_prefs, methods=["PUT"]),
    Route("/api/v2/member/push/test", api_member_push_test, methods=["POST"]),
    Route("/api/v2/member/push/email", api_member_email_push_save, methods=["PUT"]),
    Route("/api/v2/member/alerts", api_member_alerts_get, methods=["GET"]),
    Route("/api/v2/member/alerts", api_member_alerts_save, methods=["PUT"]),
    Route("/api/v2/member/alerts/test", api_member_alerts_test, methods=["POST"]),
    Route("/api/v2/member/push/email-test", api_member_email_push_test, methods=["POST"]),
    Route("/api/v2/member/orders", api_member_create_order, methods=["POST"]),
    Route("/api/v2/member/orders/{payment_id:int}/cancel", api_member_cancel_order, methods=["POST"]),
    Route("/api/v2/admin/overview", api_admin_overview, methods=["GET"]),
    Route("/api/v2/admin/ops-health", api_admin_ops_health, methods=["GET"]),
    Route("/api/v2/admin/users/{user_id:int}/grant-vip", api_admin_grant_vip, methods=["POST"]),
    Route("/api/v2/admin/users/reset-code", api_admin_issue_reset_code, methods=["POST"]),
    Route("/api/v2/admin/payments/{payment_id:int}/confirm", api_admin_confirm_payment, methods=["POST"]),
    Route("/api/v2/admin/payments/{payment_id:int}/cancel", api_admin_cancel_payment, methods=["POST"]),
    Route("/api/v2/admin/payments/{payment_id:int}/restore", api_admin_restore_payment, methods=["POST"]),
    Route("/api/v2/admin/feedback/{fb_id:int}/handle", api_admin_handle_feedback, methods=["POST"]),
    Route("/api/v2/admin/settings", api_admin_save_settings, methods=["PUT"]),
    Route("/api/v2/admin/push/preview", api_admin_push_preview, methods=["POST"]),
    *agent_mcp.get_agent_routes(),
]

class _ImmutableStaticFiles(StaticFiles):
    """Ensure Vite content-hashed /assets/* always emit immutable cache headers."""

    async def get_response(self, path: str, scope) -> Response:
        resp = await super().get_response(path, scope)
        if resp.status_code == 200:
            resp.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return resp


if (WEB_DIST / "assets").is_dir():
    routes.append(Mount("/assets", app=_ImmutableStaticFiles(directory=str(WEB_DIST / "assets")), name="assets"))

routes.append(Route("/", spa_fallback, methods=["GET"]))
routes.append(Route("/{full_path:path}", spa_fallback, methods=["GET"]))

from contextlib import asynccontextmanager


@asynccontextmanager
async def _lifespan(_app):
    resilient_feeds.start_news_archive_daemon()
    # Warm stock/sector search index & Eastmoney DC concept directory in background
    threading.Thread(target=store.get_indexes, daemon=True, name="store-idx-warm").start()
    threading.Thread(target=industry_drill._get_dc_index_directory, daemon=True, name="dc-dir-warm").start()
    yield


app = Starlette(
    debug=os.environ.get("CHILAM_DEBUG") == "1",
    routes=routes,
    lifespan=_lifespan,
    middleware=[
        # Compression is delegated to Caddy's native Go `encode zstd gzip` (saves ~174ms/req Python gzip9 CPU)
        Middleware(
            CORSMiddleware,
            allow_origins=["http://127.0.0.1:5173", "http://localhost:5173"],
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*"],
        ),
    ],
)
