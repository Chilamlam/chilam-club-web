"""Chilam Club v2 Starlette ASGI server.

Serves:
- /api/v2/* : Modern structured domain APIs + Auth + Watchlist + Feedback
- /api/qp/* : Direct allowlisted bridge to existing QuantPlay RealProvider (LHB, ConceptMining, IndexOption, CnFutures, UsTop30, IntradayTimeline)
- /healthz  : Health check for Caddy / systemd
- /*        : Built React SPA (web/dist) with immutable asset caching
"""
from __future__ import annotations

import os
from pathlib import Path
import sys
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from starlette.applications import Starlette  # noqa: E402
from starlette.middleware import Middleware  # noqa: E402
from starlette.middleware.cors import CORSMiddleware  # noqa: E402
from starlette.middleware.gzip import GZipMiddleware  # noqa: E402
from starlette.requests import Request  # noqa: E402
from starlette.responses import FileResponse, JSONResponse, Response  # noqa: E402
from starlette.routing import Mount, Route  # noqa: E402
from starlette.staticfiles import StaticFiles  # noqa: E402

from api import ai_mining, auth_web, industry_drill, resilient_feeds, services, store  # noqa: E402
import auth  # noqa: E402
import database  # noqa: E402
from quantplay_bridge import dispatch as qp_dispatch  # noqa: E402

WEB_DIST = ROOT / "web" / "dist"
_qp_provider = None


def _get_qp_provider():
    global _qp_provider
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


def _json(data: Any, status_code: int = 200, cache_max_age: int = 0) -> JSONResponse:
    headers = {}
    if cache_max_age > 0:
        headers["Cache-Control"] = f"public, max-age={cache_max_age}"
    else:
        headers["Cache-Control"] = "no-store"
    return JSONResponse(store.sanitize(data), status_code=status_code, headers=headers)


# ==================== Health & Core Domain Endpoints ====================

async def healthz(request: Request) -> JSONResponse:
    return _json({"ok": True, "service": "chilam-club-v2", "web_built": (WEB_DIST / "index.html").is_file()})


async def api_cockpit(request: Request) -> JSONResponse:
    raw_wl = request.query_params.get("watchlist", "")
    codes = [c.strip() for c in raw_wl.split(",") if c.strip()]
    user = auth_web.current_user(request)
    if user and not codes and auth_web.is_supabase_configured():
        try:
            codes = database.get_user_watchlist(user["user_id"]) or []
        except Exception:
            pass
    return _json(services.get_cockpit(codes), cache_max_age=15 if not codes else 0)


async def api_search(request: Request) -> JSONResponse:
    q = request.query_params.get("q", "")
    limit = min(max(int(request.query_params.get("limit", "16") or 16), 1), 40)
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
    return _json({"query": q, "items": items})


async def api_market(request: Request) -> JSONResponse:
    return _json(services.get_market_overview(), cache_max_age=30)


async def api_themes(request: Request) -> JSONResponse:
    return _json(services.get_themes_hub(), cache_max_age=30)


async def api_industry_stocks(request: Request) -> JSONResponse:
    l2_code = request.path_params["l2_code"]
    return _json(industry_drill.get_industry_constituents(l2_code), cache_max_age=30)


async def api_concept_stocks(request: Request) -> JSONResponse:
    concept_key = request.path_params["concept_key"]
    return _json(industry_drill.get_concept_constituents(concept_key), cache_max_age=30)


async def api_stock_news_7d(request: Request) -> JSONResponse:
    symbol = request.path_params["symbol"]
    return _json(industry_drill.get_stock_7d_news_hub(symbol), cache_max_age=60)


async def api_stocks(request: Request) -> JSONResponse:
    return _json(services.get_stocks_hub(), cache_max_age=30)


async def api_stock_detail(request: Request) -> JSONResponse:
    symbol = request.path_params["symbol"]
    period = request.query_params.get("period", "day")
    with_tech = request.query_params.get("tech", "1") != "0"
    return _json(services.get_stock_detail(symbol, period=period, with_tech=with_tech), cache_max_age=15)


async def api_review(request: Request) -> JSONResponse:
    digest_date = request.query_params.get("date")
    return _json(services.get_review_hub(digest_date=digest_date), cache_max_age=30)


async def api_toolbox(request: Request) -> JSONResponse:
    section = request.path_params["section"]
    params = dict(request.query_params)
    return _json(services.get_toolbox_data(section, params))


async def api_qp_proxy(request: Request) -> JSONResponse:
    """Allowlisted direct bridge to QuantPlay RealProvider endpoints (e.g. /api/qp/lhb/day)."""
    sub = "/" + request.path_params["subpath"].lstrip("/")
    qp_path = sub if sub.startswith("/api/") else f"/api{sub}"
    qs = request.url.query
    full_url = f"{qp_path}?{qs}" if qs else qp_path
    try:
        res = qp_dispatch(_get_qp_provider(), {"id": "v2", "requests": [full_url]})
        payload = (res.get("results") or [{}])[0]
        return _json(payload, cache_max_age=30)
    except ValueError as exc:
        return _json({"success": False, "error": str(exc)}, status_code=400)
    except Exception as exc:
        return _json({"success": False, "error": f"研究台数据读取异常: {type(exc).__name__}"}, status_code=500)


# ==================== Auth, Watchlist, Membership & Feedback ====================

async def api_auth_me(request: Request) -> JSONResponse:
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


async def api_auth_login(request: Request) -> JSONResponse:
    body = await request.json()
    res, err = auth_web.handle_login(str(body.get("email") or ""), str(body.get("password") or ""))
    if err:
        return _json({"ok": False, "error": err}, status_code=400)
    profile = auth_web.build_user_profile(res["user"])
    resp = _json({"ok": True, "profile": profile})
    return auth_web.set_auth_cookie(resp, res["token"], request)


async def api_auth_register(request: Request) -> JSONResponse:
    body = await request.json()
    res, err = auth_web.handle_register(str(body.get("email") or ""), str(body.get("password") or ""))
    if err:
        return _json({"ok": False, "error": err}, status_code=400)
    profile = auth_web.build_user_profile(res["user"])
    resp = _json({"ok": True, "profile": profile})
    return auth_web.set_auth_cookie(resp, res["token"], request)


async def api_auth_logout(request: Request) -> JSONResponse:
    resp = _json({"ok": True})
    return auth_web.clear_auth_cookie(resp)


async def api_watchlist_health(request: Request) -> JSONResponse:
    body = await request.json()
    codes = body.get("codes") if isinstance(body, dict) else []
    if not isinstance(codes, list):
        codes = []
    _, _, live_map = services._live_stock_map(services.live_mod.read_file("market-live.json"))
    return _json({"items": services._evaluate_watchlist([str(c) for c in codes], live_map or None)})


async def api_watchlist_save(request: Request) -> JSONResponse:
    user = auth_web.current_user(request)
    if not user:
        return _json({"ok": False, "error": "请先登录账号以同步自选股。"}, status_code=401)
    if not auth_web.is_supabase_configured():
        return _json({"ok": False, "error": "未配置云端数据库。"}, status_code=503)
    body = await request.json()
    codes = [store.norm_symbol(c) for c in (body.get("codes") or []) if store.norm_symbol(c)]
    codes = list(dict.fromkeys(codes))[:100]
    ok = database.update_user_watchlist(user["user_id"], codes)
    return _json({"ok": bool(ok), "watchlist": codes})


def _client_ip(request: Request) -> str:
    return request.headers.get("x-forwarded-for", "").split(",")[0].strip() or (request.client.host if request.client else "local")


def _optional_profile(request: Request) -> dict[str, Any] | None:
    u = auth_web.current_user(request)
    return auth_web.build_user_profile(u) if u else None


async def api_ai_quota(request: Request) -> JSONResponse:
    return _json(ai_mining.get_quota_status(_optional_profile(request), _client_ip(request)))


async def api_ai_mine_news(request: Request) -> JSONResponse:
    import asyncio
    body = await request.json()
    res, code = await asyncio.to_thread(
        ai_mining.mine_news_catalyst,
        news_id=str(body.get("news_id") or ""),
        title=str(body.get("title") or ""),
        content=str(body.get("content") or ""),
        publish_time=str(body.get("time") or ""),
        model_tier=str(body.get("model_tier") or "flash"),
        user_profile=_optional_profile(request),
        client_ip=_client_ip(request),
    )
    return _json(res, status_code=code)


async def api_ai_mine_stock(request: Request) -> JSONResponse:
    import asyncio
    body = await request.json()
    res, code = await asyncio.to_thread(
        ai_mining.mine_stock_diffusion,
        symbol=str(body.get("symbol") or ""),
        model_tier=str(body.get("model_tier") or "flash"),
        user_profile=_optional_profile(request),
        client_ip=_client_ip(request),
    )
    return _json(res, status_code=code)


async def api_ai_stock_cache(request: Request) -> JSONResponse:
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
    category = str(body.get("category") or "功能建议").strip()
    message = str(body.get("message") or "").strip()
    page = str(body.get("page") or "今日驾驶舱").strip()
    contact = str(body.get("contact") or "").strip()
    if len(message) < 5:
        return _json({"ok": False, "error": "请至少填写 5 个字的具体反馈内容。"}, status_code=400)
    if not auth_web.is_supabase_configured():
        return _json({"ok": True, "mode": "local_preview", "message": "本地预览模式下已校验通过，上线后将直接写入反馈收件箱。"})
    user = auth_web.current_user(request)
    client_ip = request.headers.get("x-forwarded-for", "").split(",")[0].strip() or (request.client.host if request.client else "local")
    visitor_key = hashlib.sha256(f"chilam-v2-fb:{client_ip}".encode("utf-8")).hexdigest()
    try:
        row, err = database.create_site_feedback(
            category=category,
            message=message[:1000],
            page=page[:80],
            contact=contact[:120],
            user_id=user["user_id"] if user else None,
            visitor_key=None if user else visitor_key,
            session_key=uuid4().hex,
        )
        if err or not row:
            return _json({"ok": False, "error": "反馈写入失败，请稍后重试。"}, status_code=502)
        return _json({"ok": True, "message": "感谢反馈，已收到并记录！"})
    except Exception:
        return _json({"ok": False, "error": "反馈提交暂时失败，请稍后重试。"}, status_code=500)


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
    index = WEB_DIST / "index.html"
    if index.is_file():
        return FileResponse(index, headers={"Cache-Control": "no-cache"})
    return JSONResponse({"service": "chilam-club-v2", "message": "Frontend not built yet. Run npm run build in web/."})


routes = [
    Route("/healthz", healthz, methods=["GET"]),
    Route("/api/v2/cockpit", api_cockpit, methods=["GET"]),
    Route("/api/v2/search", api_search, methods=["GET"]),
    Route("/api/v2/market", api_market, methods=["GET"]),
    Route("/api/v2/themes", api_themes, methods=["GET"]),
    Route("/api/v2/themes/industry/{l2_code:str}/stocks", api_industry_stocks, methods=["GET"]),
    Route("/api/v2/themes/concept/{concept_key:str}/stocks", api_concept_stocks, methods=["GET"]),
    Route("/api/v2/stocks", api_stocks, methods=["GET"]),
    Route("/api/v2/stocks/{symbol:str}/news", api_stock_news_7d, methods=["GET"]),
    Route("/api/v2/stocks/{symbol:str}", api_stock_detail, methods=["GET"]),
    Route("/api/v2/review", api_review, methods=["GET"]),
    Route("/api/v2/toolbox/{section:str}", api_toolbox, methods=["GET"]),
    Route("/api/qp/{subpath:path}", api_qp_proxy, methods=["GET"]),
    Route("/api/v2/auth/me", api_auth_me, methods=["GET"]),
    Route("/api/v2/auth/login", api_auth_login, methods=["POST"]),
    Route("/api/v2/auth/register", api_auth_register, methods=["POST"]),
    Route("/api/v2/auth/logout", api_auth_logout, methods=["POST"]),
    Route("/api/v2/watchlist/health", api_watchlist_health, methods=["POST"]),
    Route("/api/v2/watchlist", api_watchlist_save, methods=["PUT"]),
    Route("/api/v2/ai/quota", api_ai_quota, methods=["GET"]),
    Route("/api/v2/ai/mine-news", api_ai_mine_news, methods=["POST"]),
    Route("/api/v2/ai/mine-stock", api_ai_mine_stock, methods=["POST"]),
    Route("/api/v2/ai/stock-cache/{symbol:str}", api_ai_stock_cache, methods=["GET"]),
    Route("/api/v2/feedback", api_feedback_submit, methods=["POST"]),
]

if (WEB_DIST / "assets").is_dir():
    routes.append(Mount("/assets", app=StaticFiles(directory=str(WEB_DIST / "assets")), name="assets"))

routes.append(Route("/", spa_fallback, methods=["GET"]))
routes.append(Route("/{full_path:path}", spa_fallback, methods=["GET"]))

from contextlib import asynccontextmanager


@asynccontextmanager
async def _lifespan(_app):
    resilient_feeds.start_news_archive_daemon()
    yield


app = Starlette(
    debug=os.environ.get("CHILAM_DEBUG") == "1",
    routes=routes,
    lifespan=_lifespan,
    middleware=[
        Middleware(GZipMiddleware, minimum_size=500),
        Middleware(
            CORSMiddleware,
            allow_origins=["http://127.0.0.1:5173", "http://localhost:5173"],
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*"],
        ),
    ],
)
