"""Personal API Key authentication, Supabase persistence, and tiered daily quota for Agent Hub.

Supports 3 seamless modes:
1. Shared secret key (`CHILAM_AGENT_API_KEY` env var) -> admin tier
2. Personal User API Key (`ck_live_...` verified via Supabase `agent_api_keys`) -> user's VIP tier
3. Open/Guest preview mode (when `CHILAM_AGENT_REQUIRE_KEY` is not '1' and no shared key set) -> guest tier
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import json
import os
from pathlib import Path
import queue
import secrets
import threading
import time
from typing import Any

from starlette.requests import Request
from starlette.responses import JSONResponse

from api import auth_web, store
import database

CST = timezone(timedelta(hours=8))
_BASE_CACHE = Path(os.environ.get("QP_CACHE_DIR") or (store.ROOT / "quantplay" / ".cache"))
_QUOTA_DIR = _BASE_CACHE / "agent_quota"
_AUDIT_DIR = _BASE_CACHE / "agent_audit"
_DEFAULT_AUDIT_DIR = _AUDIT_DIR
_quota_lock = threading.RLock()
_quota_mem: dict[tuple[str, str], dict[str, int]] = {}
_quota_dirty: dict[tuple[str, str], float] = {}
_audit_lock = threading.Lock()
_audit_queue: queue.Queue[tuple[Path, str]] = queue.Queue(maxsize=4096)
_audit_worker_started = False
_key_cache_lock = threading.Lock()
_key_cache: dict[str, tuple[float, dict[str, Any] | None]] = {}


def _ensure_audit_worker() -> None:
    global _audit_worker_started
    if _audit_worker_started:
        return
    with _audit_lock:
        if _audit_worker_started:
            return
        def _loop():
            while True:
                path, line = _audit_queue.get()
                try:
                    path.parent.mkdir(parents=True, exist_ok=True)
                    with path.open("a", encoding="utf-8") as fp:
                        fp.write(line)
                except Exception:
                    pass
                finally:
                    _audit_queue.task_done()
        threading.Thread(target=_loop, daemon=True, name="agent-audit-writer").start()
        _audit_worker_started = True

AGENT_TIERS: dict[str, dict[str, Any]] = {
    "guest": {"label": "体验访客", "daily_limit": 60},
    "free": {"label": "免费账号", "daily_limit": 200},
    "basic": {"label": "基础会员", "daily_limit": 600},
    "pro": {"label": "进阶专业版", "daily_limit": 3000},
    "admin": {"label": "管理员", "daily_limit": 99999},
}

METHODOLOGY_SEARCH_DAILY_LIMITS: dict[str, int] = {
    "guest": 8,
    "free": 30,
    "basic": 200,
    "pro": 1000,
    "admin": 99999,
}


def _today_str() -> str:
    return datetime.now(CST).strftime("%Y%m%d")


def _hash_key(raw_key: str) -> str:
    return hashlib.sha256(raw_key.encode("utf-8")).hexdigest()


def extract_api_key(request: Request) -> str:
    auth_hdr = request.headers.get("authorization", "")
    if auth_hdr.lower().startswith("bearer "):
        return auth_hdr[7:].strip()
    return (request.headers.get("x-api-key") or request.query_params.get("api_key") or "").strip()


def _client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    if fwd:
        return fwd
    return request.client.host if request.client else "local"


def _tier_from_profile(profile: dict[str, Any] | None) -> str:
    if not profile or not profile.get("logged_in"):
        return "guest"
    if profile.get("is_admin"):
        return "admin"
    if profile.get("is_vip"):
        return "pro" if profile.get("vip_tier") == "pro" else "basic"
    return "free"


def _lookup_personal_key(raw_key: str) -> dict[str, Any] | None:
    if not raw_key.startswith("ck_live_") or not auth_web.is_supabase_configured():
        return None
    khash = _hash_key(raw_key)
    now = time.monotonic()
    with _key_cache_lock:
        hit = _key_cache.get(khash)
        if hit and now < hit[0]:
            return hit[1]

    rows, err = database._supabase_request(
        "GET",
        "agent_api_keys",
        params={"key_hash": f"eq.{khash}", "revoked_at": "is.null", "select": "id,user_id,name,key_prefix,scopes", "limit": 1},
        return_error=True,
        retries=1,
        timeout=4,
    )
    ctx: dict[str, Any] | None = None
    if not err and isinstance(rows, list) and rows:
        rec = rows[0]
        uid = int(rec["user_id"])
        u = database.get_user_by_id(uid) if hasattr(database, "get_user_by_id") else None
        if u:
            prof = auth_web.build_user_profile({
                "user_id": uid,
                "email": str(u.get("email") or ""),
                "is_admin": bool(u.get("is_admin", False)),
            })
            tier = _tier_from_profile(prof)
            ctx = {
                "auth_type": "personal_key",
                "key_id": str(rec["id"]),
                "user_id": uid,
                "email": prof.get("email") or "",
                "tier": tier,
                "quota_key": f"user:{uid}",
                "scopes": rec.get("scopes") or ["read:market", "read:backtest", "read:watch"],
            }
        else:
            ctx = {
                "auth_type": "personal_key",
                "key_id": str(rec["id"]),
                "user_id": uid,
                "email": "",
                "tier": "free",
                "quota_key": f"user:{uid}",
                "scopes": rec.get("scopes") or ["read:market", "read:backtest", "read:watch"],
            }
        # Best-effort async touch of last_used_at (never block tool response)
        threading.Thread(
            target=lambda kid=str(rec["id"]): database._supabase_request(
                "PATCH",
                "agent_api_keys",
                params={"id": f"eq.{kid}"},
                json_data={"last_used_at": datetime.now(timezone.utc).isoformat()},
                retries=1,
                timeout=3,
            ),
            daemon=True,
        ).start()

    with _key_cache_lock:
        if len(_key_cache) > 512:
            _key_cache.clear()
        _key_cache[khash] = (now + (60.0 if ctx else 15.0), ctx)
    return ctx


def _read_quota_day(day: str) -> dict[str, int]:
    ckey = (str(_QUOTA_DIR), day)
    cached = _quota_mem.get(ckey)
    if cached is not None:
        return cached
    p = _QUOTA_DIR / f"agent_{day}.json"
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
        out = d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        out = {}
    if len(_quota_mem) > 16:
        _quota_mem.clear()
    _quota_mem[ckey] = out
    return out


def _flush_quota_disk(quota_dir: Path, day: str, snapshot: dict[str, int]) -> None:
    try:
        quota_dir.mkdir(parents=True, exist_ok=True)
        p = quota_dir / f"agent_{day}.json"
        tmp = p.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp")
        tmp.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        tmp.replace(p)
    except OSError:
        pass


def _write_quota_day(day: str, data: dict[str, int]) -> None:
    ckey = (str(_QUOTA_DIR), day)
    _quota_mem[ckey] = data
    now = time.monotonic()
    last = _quota_dirty.get(ckey, 0.0)
    # Persist asynchronously at most every 2s in production; immediately if tests use custom dir
    if _QUOTA_DIR != (_BASE_CACHE / "agent_quota"):
        _flush_quota_disk(_QUOTA_DIR, day, dict(data))
        return
    if now - last >= 2.0:
        _quota_dirty[ckey] = now
        snap = dict(data)
        qdir = _QUOTA_DIR
        threading.Thread(target=_flush_quota_disk, args=(qdir, day, snap), daemon=True).start()


def get_quota_status(quota_key: str, tier: str) -> dict[str, Any]:
    day = _today_str()
    cfg = AGENT_TIERS.get(tier, AGENT_TIERS["guest"])
    with _quota_lock:
        used = int(_read_quota_day(day).get(quota_key, 0))
    limit = int(cfg["daily_limit"])
    return {
        "date": day,
        "tier": tier,
        "tier_label": cfg["label"],
        "used": used,
        "daily_limit": limit,
        "remaining": max(0, limit - used),
    }


def _consume_quota(quota_key: str, tier: str) -> tuple[bool, dict[str, Any]]:
    day = _today_str()
    cfg = AGENT_TIERS.get(tier, AGENT_TIERS["guest"])
    limit = int(cfg["daily_limit"])
    with _quota_lock:
        data = _read_quota_day(day)
        used = int(data.get(quota_key, 0))
        if used >= limit:
            return False, {
                "date": day,
                "tier": tier,
                "tier_label": cfg["label"],
                "used": used,
                "daily_limit": limit,
                "remaining": 0,
            }
        data[quota_key] = used + 1
        _write_quota_day(day, data)
        return True, {
            "date": day,
            "tier": tier,
            "tier_label": cfg["label"],
            "used": used + 1,
            "daily_limit": limit,
            "remaining": max(0, limit - used - 1),
        }


def consume_methodology_search_quota(quota_key: str, tier: str) -> tuple[bool, int, int]:
    """Rate-limit methodology search separately to prevent bulk scraping of the 181-article KB."""
    day = _today_str()
    limit = int(METHODOLOGY_SEARCH_DAILY_LIMITS.get(tier, METHODOLOGY_SEARCH_DAILY_LIMITS["guest"]))
    mkey = f"meth:{quota_key}"
    with _quota_lock:
        data = _read_quota_day(day)
        used = int(data.get(mkey, 0))
        if used >= limit:
            return False, used, limit
        data[mkey] = used + 1
        _write_quota_day(day, data)
        return True, used + 1, limit


def authorize_agent_request(request: Request, *, consume_quota: bool = False) -> tuple[dict[str, Any] | None, JSONResponse | None]:
    """Authenticate an Agent request and optionally charge 1 unit against its daily quota."""
    provided = extract_api_key(request)
    raw_env_keys = os.environ.get("CHILAM_AGENT_API_KEY", "").strip()
    require_key = os.environ.get("CHILAM_AGENT_REQUIRE_KEY", "").strip() == "1" or bool(raw_env_keys)

    ctx: dict[str, Any] | None = None

    # 1. Shared env secret key(s)
    if provided and raw_env_keys:
        allowed = [k.strip() for k in raw_env_keys.split(",") if k.strip()]
        if any(hmac.compare_digest(provided, k) for k in allowed):
            ctx = {"auth_type": "env_key", "tier": "admin", "quota_key": "env:admin", "user_id": None}

    # 2. Personal Supabase API Key (ck_live_...)
    if ctx is None and provided.startswith("ck_live_"):
        ctx = _lookup_personal_key(provided)
        if ctx is None:
            return None, JSONResponse(
                {"ok": False, "error": "无效或已吊销的个人 Agent API Key，请在网页端重新生成。"},
                status_code=401,
                headers={"WWW-Authenticate": "Bearer"},
            )

    # 3. Invalid non-empty key when shared key is configured
    if ctx is None and provided:
        return None, JSONResponse(
            {"ok": False, "error": "Unauthorized: invalid Agent API key (use Authorization: Bearer <key>)."},
            status_code=401,
            headers={"WWW-Authenticate": "Bearer"},
        )

    # 4. No key provided
    if ctx is None:
        if require_key:
            return None, JSONResponse(
                {"ok": False, "error": "Unauthorized: missing Agent API key (use Authorization: Bearer <key>)."},
                status_code=401,
                headers={"WWW-Authenticate": "Bearer"},
            )
        # Check if browser cookie user is logged in (convenient when testing from browser)
        cookie_user = auth_web.current_user(request)
        if cookie_user:
            prof = auth_web.build_user_profile(cookie_user)
            tier = _tier_from_profile(prof)
            ctx = {"auth_type": "cookie", "user_id": cookie_user["user_id"], "tier": tier, "quota_key": f"user:{cookie_user['user_id']}"}
        else:
            ip_h = hashlib.sha256(f"chilam-agent-guest:{_client_ip(request)}".encode("utf-8")).hexdigest()[:16]
            ctx = {"auth_type": "guest", "user_id": None, "tier": "guest", "quota_key": f"guest:{ip_h}"}

    if consume_quota:
        ok, qinfo = _consume_quota(ctx["quota_key"], ctx["tier"])
        ctx["quota"] = qinfo
        if not ok:
            if ctx["tier"] == "guest":
                err_msg = (
                    f"今日免登录体验额度已用完（{qinfo['tier_label']} {qinfo['daily_limit']} 次/日）。"
                    "请前往 https://chilam.club 注册/登录账号并在「接给我的 Agent」弹窗中生成个人专属密钥，"
                    "即可免费提升至 200 次/日（会员最高 3000 次/日）并解锁完整方法论检索。"
                )
            else:
                err_msg = (
                    f"今日 Agent 调用配额已达上限（{qinfo['tier_label']} {qinfo['daily_limit']} 次/日），"
                    "次日零点重置或前往 https://chilam.club 升级会员提升额度。"
                )
            return None, JSONResponse(
                {
                    "ok": False,
                    "error": err_msg,
                    "action_hint": "register_or_login" if ctx["tier"] == "guest" else "upgrade_or_wait",
                    "login_url": "https://chilam.club",
                    "quota": qinfo,
                },
                status_code=429,
            )

    return ctx, None


# ==================== Web UI Key Management Helpers ====================

def list_user_keys(user_id: int) -> tuple[list[dict[str, Any]], bool, str]:
    """Return (keys, table_ready, note)."""
    if not auth_web.is_supabase_configured():
        return [], False, "当前为本地开发模式（未配置 Supabase），可直接免密钥体验所有 Agent 接口。"
    rows, err = database._supabase_request(
        "GET",
        "agent_api_keys",
        params={
            "user_id": f"eq.{int(user_id)}",
            "revoked_at": "is.null",
            "select": "id,name,key_prefix,scopes,last_used_at,created_at",
            "order": "created_at.desc",
            "limit": 20,
        },
        return_error=True,
        retries=1,
        timeout=5,
    )
    if err:
        msg = str(err.get("message") or "")
        if "agent_api_keys" in msg or err.get("status") in (404, 400):
            return [], False, "管理员需在 Supabase 执行一次 init_agent_api_keys.sql 后启用个人专属密钥；当前公开体验通道仍可直接使用。"
        return [], False, f"读取密钥失败：{msg}"
    return (rows if isinstance(rows, list) else []), True, ""


def create_user_key(user_id: int, name: str = "我的 Agent 密钥") -> tuple[dict[str, Any] | None, str | None]:
    if not auth_web.is_supabase_configured():
        return None, "当前本地环境未配置 Supabase，本地测试无需密钥，直接复制接入指令即可。"
    existing, ready, note = list_user_keys(user_id)
    if not ready:
        return None, note or "密钥服务尚未初始化"
    if len(existing) >= 5:
        return None, "每个账号最多保留 5 个有效密钥，请先吊销旧密钥再新建。"

    raw_key = "ck_live_" + secrets.token_urlsafe(24)
    kprefix = raw_key[:14]
    khash = _hash_key(raw_key)
    clean_name = (str(name or "").strip() or "我的 Agent 密钥")[:40]
    rows, err = database._supabase_request(
        "POST",
        "agent_api_keys",
        json_data={
            "user_id": int(user_id),
            "name": clean_name,
            "key_prefix": kprefix,
            "key_hash": khash,
            "scopes": ["read:market", "read:backtest", "read:watch"],
        },
        return_error=True,
        retries=1,
        timeout=5,
    )
    if err or not isinstance(rows, list) or not rows:
        return None, f"创建密钥失败：{(err or {}).get('message') or '请确认已执行 init_agent_api_keys.sql'}"
    rec = rows[0]
    return {
        "id": rec["id"],
        "name": rec["name"],
        "key_prefix": rec["key_prefix"],
        "raw_key": raw_key,
        "created_at": rec.get("created_at"),
    }, None


def revoke_user_key(user_id: int, key_id: str) -> tuple[bool, str]:
    if not auth_web.is_supabase_configured():
        return False, "未配置 Supabase"
    rows, err = database._supabase_request(
        "PATCH",
        "agent_api_keys",
        params={"id": f"eq.{key_id}", "user_id": f"eq.{int(user_id)}", "revoked_at": "is.null"},
        json_data={"revoked_at": datetime.now(timezone.utc).isoformat()},
        return_error=True,
        retries=1,
        timeout=5,
    )
    if err:
        return False, f"吊销失败：{err.get('message')}"
    with _key_cache_lock:
        _key_cache.clear()
    if isinstance(rows, list) and rows:
        return True, "密钥已吊销"
    return False, "未找到该有效密钥"


# ==================== Lightweight Beta Audit Telemetry (JSONL) ====================

def _summarize_args(args: dict[str, Any] | None) -> dict[str, Any]:
    """Keep only tiny, non-sensitive diagnostic fields (never log API keys or long drafts)."""
    if not isinstance(args, dict):
        return {}
    out: dict[str, Any] = {}
    for k in ("symbol", "pool", "trade_date", "asof", "action", "style", "theme", "query"):
        v = args.get(k)
        if v not in (None, ""):
            out[k] = str(v)[:40]
    wl = args.get("watchlist")
    if isinstance(wl, list) and wl:
        out["watchlist_n"] = len(wl)
    elif isinstance(wl, str) and wl.strip():
        out["watchlist_n"] = len([x for x in wl.split(",") if x.strip()])
    return out


def record_agent_call(
    *,
    channel: str,
    tool: str,
    ctx: dict[str, Any] | None,
    elapsed_ms: float,
    ok: bool = True,
    result: dict[str, Any] | None = None,
    args: dict[str, Any] | None = None,
    error: str | None = None,
) -> None:
    """Append one compact JSONL telemetry event for beta observability (best-effort, never raises)."""
    try:
        now = datetime.now(CST)
        day = now.strftime("%Y%m%d")
        meta = (result or {}).get("meta") if isinstance(result, dict) else None
        data_obj = (result or {}).get("data") if isinstance(result, dict) else None
        eff_ok = bool(ok)
        eff_err = str(error)[:180] if error else None
        if eff_ok and isinstance(result, dict):
            if result.get("ok") is False:
                eff_ok = False
                eff_err = str(result.get("error") or "result_ok_false")[:180]
            elif isinstance(data_obj, dict) and data_obj.get("error"):
                eff_ok = False
                eff_err = str(data_obj.get("error"))[:180]
            elif isinstance(meta, dict) and meta.get("data_quality") in ("missing", "invalid_request"):
                eff_ok = False
                eff_err = f"data_quality:{meta.get('data_quality')}"
        rec = {
            "ts": now.strftime("%Y-%m-%d %H:%M:%S"),
            "channel": channel,
            "tool": tool,
            "tier": (ctx or {}).get("tier") or "guest",
            "caller": (ctx or {}).get("quota_key") or "guest:anon",
            "ok": eff_ok,
            "elapsed_ms": round(float(elapsed_ms), 1),
            "freshness": (meta or {}).get("freshness_verdict") if isinstance(meta, dict) else None,
            "quality": (meta or {}).get("data_quality") if isinstance(meta, dict) else None,
            "args": _summarize_args(args),
            "error": eff_err,
        }
        line = json.dumps(rec, ensure_ascii=False, separators=(",", ":")) + "\n"
        target = _AUDIT_DIR / f"agent_calls_{day}.jsonl"
        if _AUDIT_DIR != _DEFAULT_AUDIT_DIR:
            with _audit_lock:
                _AUDIT_DIR.mkdir(parents=True, exist_ok=True)
                with target.open("a", encoding="utf-8") as fp:
                    fp.write(line)
        else:
            _ensure_audit_worker()
            try:
                _audit_queue.put_nowait((target, line))
            except queue.Full:
                pass
    except Exception:
        pass


def get_agent_telemetry(days: int = 7) -> dict[str, Any]:
    """Aggregate beta usage telemetry for admin inspection."""
    days = min(max(int(days or 7), 1), 30)
    today = datetime.now(CST).date()
    day_keys = [(today - timedelta(days=i)).strftime("%Y%m%d") for i in range(days)]

    daily_trend: list[dict[str, Any]] = []
    today_rows: list[dict[str, Any]] = []

    for idx, dkey in enumerate(day_keys):
        p = _AUDIT_DIR / f"agent_calls_{dkey}.jsonl"
        rows: list[dict[str, Any]] = []
        if p.is_file():
            try:
                for line in p.read_text(encoding="utf-8", errors="replace").splitlines():
                    if line.strip():
                        rows.append(json.loads(line))
            except Exception:
                rows = []
        if idx == 0:
            today_rows = rows
        daily_trend.append({
            "date": f"{dkey[:4]}-{dkey[4:6]}-{dkey[6:]}",
            "calls": len(rows),
            "unique_callers": len({r.get("caller") for r in rows if r.get("caller")}),
            "errors": sum(1 for r in rows if not r.get("ok")),
        })

    by_tool: dict[str, int] = {}
    by_channel: dict[str, int] = {}
    by_tier: dict[str, int] = {}
    by_freshness: dict[str, int] = {}
    top_symbols: dict[str, int] = {}
    elapsed_vals: list[float] = []
    errors_list: list[dict[str, Any]] = []

    for r in today_rows:
        t = str(r.get("tool") or "unknown")
        by_tool[t] = by_tool.get(t, 0) + 1
        ch = str(r.get("channel") or "unknown")
        by_channel[ch] = by_channel.get(ch, 0) + 1
        tr = str(r.get("tier") or "guest")
        by_tier[tr] = by_tier.get(tr, 0) + 1
        fr = str(r.get("freshness") or "n/a")
        by_freshness[fr] = by_freshness.get(fr, 0) + 1
        if r.get("elapsed_ms") is not None:
            elapsed_vals.append(float(r["elapsed_ms"]))
        sym = ((r.get("args") or {}).get("symbol") or "").strip()
        if sym:
            top_symbols[sym] = top_symbols.get(sym, 0) + 1
        if not r.get("ok"):
            errors_list.append(r)

    return store.sanitize({
        "generated_at": datetime.now(CST).strftime("%Y-%m-%d %H:%M:%S"),
        "today": {
            "date": f"{day_keys[0][:4]}-{day_keys[0][4:6]}-{day_keys[0][6:]}",
            "total_calls": len(today_rows),
            "unique_callers": len({r.get("caller") for r in today_rows if r.get("caller")}),
            "error_count": len(errors_list),
            "avg_elapsed_ms": round(sum(elapsed_vals) / len(elapsed_vals), 1) if elapsed_vals else 0.0,
            "by_tool": dict(sorted(by_tool.items(), key=lambda kv: -kv[1])),
            "by_channel": dict(sorted(by_channel.items(), key=lambda kv: -kv[1])),
            "by_tier": dict(sorted(by_tier.items(), key=lambda kv: -kv[1])),
            "by_freshness": dict(sorted(by_freshness.items(), key=lambda kv: -kv[1])),
            "top_symbols": dict(sorted(top_symbols.items(), key=lambda kv: -kv[1])[:15]),
            "recent_errors": errors_list[-15:],
            "recent_calls": today_rows[-30:],
        },
        "daily_trend": list(reversed(daily_trend)),
    })
