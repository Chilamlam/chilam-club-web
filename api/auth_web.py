"""Cookie/Bearer JWT authentication & Supabase account bridge for Starlette.

Reuses existing auth.py & database.py without Streamlit. Also loads
.streamlit/secrets.toml or /etc/chilam/secrets.toml into env vars when
running standalone under Uvicorn.
"""
from __future__ import annotations

import os
from pathlib import Path
import re
import threading
import time
import tomllib
from typing import Any

from starlette.requests import Request
from starlette.responses import JSONResponse

from api.store import ROOT

COOKIE_NAME = "chilam_session"


def load_secrets_into_env() -> None:
    """Read Streamlit secrets.toml into standard env vars (only fills unset keys)."""
    candidates = [
        Path(os.environ.get("CHILAM_SECRETS_FILE", "")) if os.environ.get("CHILAM_SECRETS_FILE") else None,
        Path("/etc/chilam/secrets.toml"),
        ROOT / ".streamlit" / "secrets.toml",
    ]
    for path in candidates:
        if not path or not path.is_file():
            continue
        try:
            data = tomllib.loads(path.read_text(encoding="utf-8"))
        except Exception:
            continue
        sb = data.get("supabase") or {}
        if isinstance(sb, dict):
            if sb.get("url") and not os.environ.get("SUPABASE_URL"):
                os.environ["SUPABASE_URL"] = str(sb["url"])
            key = sb.get("service_key") or sb.get("key")
            if key and not os.environ.get("SUPABASE_KEY"):
                os.environ["SUPABASE_KEY"] = str(key)
        auth_cfg = data.get("auth") or {}
        if isinstance(auth_cfg, dict) and auth_cfg.get("jwt_secret") and not os.environ.get("JWT_SECRET"):
            os.environ["JWT_SECRET"] = str(auth_cfg["jwt_secret"])
        db_cfg = data.get("db") or {}
        ts_token = data.get("QP_TUSHARE_TOKEN") or data.get("TUSHARE_TOKEN") or (
            db_cfg.get("TUSHARE_TOKEN") if isinstance(db_cfg, dict) else None
        )
        if ts_token and not os.environ.get("TUSHARE_TOKEN"):
            os.environ["TUSHARE_TOKEN"] = str(ts_token)
        wx_cfg = data.get("wxpusher") or {}
        if isinstance(wx_cfg, dict):
            if wx_cfg.get("app_token") and not os.environ.get("WXPUSHER_APP_TOKEN"):
                os.environ["WXPUSHER_APP_TOKEN"] = str(wx_cfg["app_token"])
        # Optional [mail] / [resend] / [smtp] sections in secrets.toml
        resend_cfg = data.get("resend") or {}
        if isinstance(resend_cfg, dict):
            for s_key, env_key in (
                ("api_key", "RESEND_API_KEY"),
                ("from", "RESEND_FROM"),
                ("reply_to", "RESEND_REPLY_TO"),
            ):
                if resend_cfg.get(s_key) and not os.environ.get(env_key):
                    os.environ[env_key] = str(resend_cfg[s_key])
        smtp_cfg = data.get("smtp") or {}
        if isinstance(smtp_cfg, dict):
            for s_key, env_key in (
                ("host", "DIGEST_SMTP_HOST"),
                ("port", "DIGEST_SMTP_PORT"),
                ("user", "DIGEST_SMTP_USER"),
                ("pass", "DIGEST_SMTP_PASS"),
                ("password", "DIGEST_SMTP_PASS"),
                ("from", "DIGEST_SMTP_FROM"),
            ):
                if smtp_cfg.get(s_key) and not os.environ.get(env_key):
                    os.environ[env_key] = str(smtp_cfg[s_key])
        # Top-level secrets keys (e.g. WXPUSHER_APP_TOKEN, RESEND_API_KEY, DIGEST_SMTP_*)
        for top_key in (
            "WXPUSHER_APP_TOKEN",
            "DIGEST_SERVERCHAN_KEY",
            "RESEND_API_KEY",
            "RESEND_FROM",
            "RESEND_REPLY_TO",
            "DIGEST_SMTP_HOST",
            "DIGEST_SMTP_PORT",
            "DIGEST_SMTP_USER",
            "DIGEST_SMTP_PASS",
            "DIGEST_SMTP_FROM",
        ):
            if data.get(top_key) and not os.environ.get(top_key):
                os.environ[top_key] = str(data[top_key])
        break

    # Also read server batch-secrets.json for LLM & delivery keys when present
    batch_secrets = Path(os.environ.get("CHILAM_BATCH_SECRETS") or "/etc/chilam/batch-secrets.json")
    if batch_secrets.is_file():
        try:
            import json
            bdata = json.loads(batch_secrets.read_text(encoding="utf-8"))
            if isinstance(bdata, dict):
                for key in (
                    "MINIMAX_API_KEY",
                    "MINIMAX_API_BASE",
                    "DEEPSEEK_API_KEY",
                    "REVIEW_AI_PROVIDER",
                    "WXPUSHER_APP_TOKEN",
                    "DIGEST_SERVERCHAN_KEY",
                    "RESEND_API_KEY",
                    "RESEND_FROM",
                    "RESEND_REPLY_TO",
                    "DIGEST_SMTP_HOST",
                    "DIGEST_SMTP_PORT",
                    "DIGEST_SMTP_USER",
                    "DIGEST_SMTP_PASS",
                    "DIGEST_SMTP_FROM",
                ):
                    if bdata.get(key) and not os.environ.get(key):
                        os.environ[key] = str(bdata[key])
        except Exception:
            pass


def get_legacy_payment_secrets() -> dict[str, str]:
    """Read [payment] section (wechat_qr, alipay_qr, admin_wechat, admin_email) from secrets.toml."""
    candidates = [
        Path(os.environ.get("CHILAM_SECRETS_FILE", "")) if os.environ.get("CHILAM_SECRETS_FILE") else None,
        Path("/etc/chilam/secrets.toml"),
        ROOT / ".streamlit" / "secrets.toml",
    ]
    for path in candidates:
        if not path or not path.is_file():
            continue
        try:
            data = tomllib.loads(path.read_text(encoding="utf-8"))
            pay = data.get("payment")
            if isinstance(pay, dict):
                return {str(k): str(v).strip() for k, v in pay.items() if v is not None}
        except Exception:
            continue
    return {}


load_secrets_into_env()

import auth  # noqa: E402
import database  # noqa: E402


def is_supabase_configured() -> bool:
    url, key = database._get_config()
    return bool(url and key)


def extract_token(request: Request) -> str:
    header = request.headers.get("authorization", "")
    if header.lower().startswith("bearer "):
        return header[7:].strip()
    return request.cookies.get(COOKIE_NAME, "").strip()


def current_user(request: Request) -> dict[str, Any] | None:
    token = extract_token(request)
    if not token:
        return None
    payload = auth.decode_jwt_token(token)
    if not payload or not payload.get("user_id"):
        return None
    return {
        "user_id": int(payload["user_id"]),
        "email": str(payload.get("email") or ""),
        "is_admin": bool(payload.get("is_admin", False)),
    }


def set_auth_cookie(response: JSONResponse, token: str, request: Request) -> JSONResponse:
    is_https = (
        request.url.scheme == "https"
        or request.headers.get("x-forwarded-proto", "").lower() == "https"
    )
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        httponly=True,
        secure=is_https,
        samesite="lax",
        max_age=auth.JWT_EXPIRATION_HOURS * 3600,
        path="/",
    )
    return response


def clear_auth_cookie(response: JSONResponse) -> JSONResponse:
    response.delete_cookie(key=COOKIE_NAME, path="/")
    return response


_PROFILE_CACHE_LOCK = threading.Lock()
_PROFILE_CACHE: dict[int, tuple[float, dict[str, Any]]] = {}
_PROFILE_TTL_SEC = 60.0
_ORIG_GET_WL = getattr(database, "get_user_watchlist", None)
_ORIG_GET_WX = getattr(database, "get_user_wxpusher_uid", None)
_ORIG_GET_VIP = getattr(database, "get_vip_status_detail", None)


def invalidate_user_cache(user_id: int | None = None) -> None:
    """Clear cached profile immediately on watchlist / wx / VIP / password mutations."""
    with _PROFILE_CACHE_LOCK:
        if user_id is None:
            _PROFILE_CACHE.clear()
        else:
            _PROFILE_CACHE.pop(int(user_id), None)


def build_user_profile(user_ctx: dict[str, Any], *, bypass_cache: bool = False) -> dict[str, Any]:
    uid = int(user_ctx["user_id"])
    sb_ready = is_supabase_configured()
    now = time.monotonic()
    unpatched = (
        getattr(database, "get_user_watchlist", None) is _ORIG_GET_WL
        and getattr(database, "get_user_wxpusher_uid", None) is _ORIG_GET_WX
        and getattr(database, "get_vip_status_detail", None) is _ORIG_GET_VIP
    )
    if not bypass_cache and sb_ready and unpatched:
        with _PROFILE_CACHE_LOCK:
            hit = _PROFILE_CACHE.get(uid)
            if hit and now < hit[0]:
                # Keep caller's JWT-derived email/is_admin synchronized and return shallow copy
                cached = dict(hit[1])
                cached["email"] = user_ctx["email"]
                cached["is_admin"] = user_ctx["is_admin"]
                cached["watchlist"] = list(cached.get("watchlist") or [])
                return cached

    vip_detail = {}
    watchlist: list[str] = []
    wx_uid = ""
    if sb_ready:
        try:
            vip_detail = database.get_vip_status_detail(uid) or {}
        except Exception:
            vip_detail = {}
        try:
            if unpatched and hasattr(database, "get_user_account_fields"):
                watchlist, wx_uid = database.get_user_account_fields(uid)
            else:
                watchlist = database.get_user_watchlist(uid) or []
                wx_uid = database.get_user_wxpusher_uid(uid) or ""
        except Exception:
            watchlist = []
            wx_uid = ""
    is_vip = bool(vip_detail.get("is_active") or vip_detail.get("is_vip") or user_ctx["is_admin"])
    plan_name = str(vip_detail.get("plan_name") or "")
    vip_tier = "pro" if user_ctx["is_admin"] else (auth.get_plan_tier(plan_name) if is_vip else "free")
    profile = {
        "logged_in": True,
        "user_id": uid,
        "email": user_ctx["email"],
        "is_admin": user_ctx["is_admin"],
        "is_vip": is_vip,
        "vip_tier": vip_tier,
        "vip_plan_name": auth.get_plan_display_name(plan_name) if plan_name else ("管理员" if user_ctx["is_admin"] else ""),
        "vip_remaining_days": int(vip_detail.get("remaining_days") or 0),
        "vip_expires_at": vip_detail.get("expires_at"),
        "wx_bound": bool(wx_uid),
        "wx_uid_tail": str(wx_uid)[-6:] if wx_uid else "",
        "watchlist": watchlist,
        "supabase_ready": sb_ready,
    }
    if sb_ready:
        with _PROFILE_CACHE_LOCK:
            if len(_PROFILE_CACHE) > 2048:
                # Evict expired entries first, then oldest quarter (never clear all)
                expired = [k for k, (exp, _) in _PROFILE_CACHE.items() if exp <= now]
                for k in expired:
                    _PROFILE_CACHE.pop(k, None)
                if len(_PROFILE_CACHE) > 2048:
                    for k, _ in sorted(_PROFILE_CACHE.items(), key=lambda kv: kv[1][0])[:512]:
                        _PROFILE_CACHE.pop(k, None)
            _PROFILE_CACHE[uid] = (now + _PROFILE_TTL_SEC, dict(profile))
    return profile


def validate_email(email: str) -> bool:
    return bool(re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email.strip()))


def handle_login(email: str, password: str) -> tuple[dict | None, str | None]:
    if not is_supabase_configured():
        return None, "本地预览环境未配置 Supabase 账号服务；线上部署将自动连接现有账户库。"
    email = email.strip().lower()
    if not email or not password:
        return None, "请输入邮箱和密码。"
    user = database.get_user_by_email(email)
    if not user or not database.verify_password(user, password):
        return None, "邮箱或密码不正确。"
    uid = int(user["id"])
    is_admin = bool(user.get("is_admin"))
    token = auth.create_jwt_token(uid, email, is_admin)
    return {"token": token, "user": {"user_id": uid, "email": email, "is_admin": is_admin}}, None


def handle_register(email: str, password: str) -> tuple[dict | None, str | None]:
    if not is_supabase_configured():
        return None, "本地预览环境未配置 Supabase 账号服务；线上部署将自动连接现有账户库。"
    email = email.strip().lower()
    if not validate_email(email):
        return None, "请输入有效的邮箱地址。"
    if len(password or "") < 6:
        return None, "密码长度至少需要 6 位。"
    if database.get_user_by_email(email):
        return None, "该邮箱已注册，请直接登录。"
    created = database.create_user(email, password)
    if not created:
        return None, "注册失败，请稍后重试。"
    uid = int(created["id"])
    token = auth.create_jwt_token(uid, email, False)
    return {"token": token, "user": {"user_id": uid, "email": email, "is_admin": False}}, None


def handle_change_password(
    user_ctx: dict[str, Any],
    current_password: str,
    new_password: str,
    confirm_password: str,
) -> tuple[bool, str]:
    """Logged-in user password change (verifies current password first)."""
    if not is_supabase_configured():
        return False, "当前为本地预览环境，暂不支持修改密码。"
    email_val = str(user_ctx.get("email") or "").strip().lower()
    if not email_val:
        return False, "登录状态异常，请重新登录后再试。"
    try:
        row = database.get_user_by_email(email_val)
    except RuntimeError:
        row = None
    if not row:
        return False, "读取账号信息失败，请稍后重试；持续失败请联系站长。"
    if not database.verify_password(row, current_password or ""):
        return False, "当前密码不正确。"
    err = auth.validate_new_password(new_password or "", confirm_password or "")
    if err:
        return False, err
    if database.verify_password(row, new_password or ""):
        return False, "新密码不能与当前密码相同。"
    ok, werr = database.update_user_password(int(row["id"]), new_password)
    if not ok:
        detail = (werr or {}).get("message") or "未知原因"
        return False, f"密码写入失败：{detail}"
    try:
        database.invalidate_reset_codes(int(row["id"]))
    except Exception:
        pass
    invalidate_user_cache(int(row["id"]))
    return True, "密码修改成功！下次登录请使用新密码（当前会话保持登录）。"
