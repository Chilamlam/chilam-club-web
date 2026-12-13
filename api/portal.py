"""Member self-service (WxPusher binding, push preferences, orders) and Admin portal services."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from typing import Any

from api import ai_mining, auth_web, services, store
from api.resilient_feeds import fetch_stock_notices
import auth
import database
import digest as dg
import wxpusher as wx

CST = timezone(timedelta(hours=8))


def _parse_json_setting(raw: Any, default: Any) -> Any:
    if raw is None or raw == "":
        return default
    if isinstance(raw, (dict, list)):
        return raw
    try:
        return json.loads(str(raw))
    except Exception:
        return default


def get_payment_guide() -> dict[str, str]:
    """Read payment guide / contact info configured by admin in site_settings."""
    default_contact = "站长微信 / 客服通道（管理员可在后台配置收款微信号与说明）"
    default_note = "创建订单后，请备注订单号并联系站长核对收款；站长确认后 VIP 权益与推送权限立即生效。"
    if not auth_web.is_supabase_configured():
        return {"contact": default_contact, "note": default_note, "qr_url": ""}
    try:
        vals, err = database.get_site_settings(["payment_contact", "payment_note", "payment_qr_url"])
        if err or not isinstance(vals, dict):
            return {"contact": default_contact, "note": default_note, "qr_url": ""}
        return {
            "contact": str(vals.get("payment_contact") or default_contact),
            "note": str(vals.get("payment_note") or default_note),
            "qr_url": str(vals.get("payment_qr_url") or ""),
        }
    except Exception:
        return {"contact": default_contact, "note": default_note, "qr_url": ""}


def get_user_push_prefs(user_id: int) -> dict[str, bool]:
    base = dict(dg.DEFAULT_PUSH_PREFS)
    if not auth_web.is_supabase_configured():
        return base
    try:
        raw, err = database.get_site_setting(f"user_push_prefs:{user_id}", None)
        if not err and raw:
            parsed = _parse_json_setting(raw, {})
            if isinstance(parsed, dict):
                for k in base:
                    if k in parsed:
                        base[k] = bool(parsed[k])
    except Exception:
        pass
    return base


def save_user_push_prefs(user_id: int, prefs: dict[str, Any]) -> tuple[bool, dict[str, bool], str]:
    clean = dict(dg.DEFAULT_PUSH_PREFS)
    for k in clean:
        if k in prefs:
            clean[k] = bool(prefs[k])
    if not auth_web.is_supabase_configured():
        return True, clean, "本地预览已保存偏好"
    ok, err = database.set_site_setting(
        f"user_push_prefs:{user_id}",
        json.dumps(clean, ensure_ascii=False),
        updated_by=f"user:{user_id}",
    )
    if not ok:
        return False, clean, f"保存失败：{err}"
    return True, clean, "已保存推送内容偏好，今晚收盘推送自动生效"


def _build_live_pct_map_and_notices(watchlist: list[str], include_notices: bool = True) -> tuple[dict[str, float], dict[str, list[dict]]]:
    """Build pct_map from market-live.json / market_snapshot.csv + fetch recent notices for top 10 watchlist codes."""
    pct_map: dict[str, float] = {}
    _, _, live_map = services._live_stock_map(services.live_mod.read_file("market-live.json"))
    for full_c, lr in live_map.items():
        b = dg._bare(full_c)
        if lr.get("pct_chg") is not None:
            pct_map[b] = float(lr["pct_chg"])
    if not pct_map:
        stocks, _ = store.get_indexes()
        for s in stocks:
            if s.get("pct_chg") is not None:
                pct_map[dg._bare(s["code"])] = float(s["pct_chg"])

    notices_map: dict[str, list[dict]] = {}
    if include_notices and watchlist:
        cutoff = (datetime.now(CST).date() - timedelta(days=3)).isoformat()
        seen: list[str] = []
        for raw in watchlist:
            b = dg._bare(raw)
            if b and len(b) == 6 and b.isdigit() and b not in seen:
                seen.append(b)
        for code6 in seen[:10]:
            try:
                items = fetch_stock_notices(code6, page_size=4) or []
                recent = [it for it in items if str(it.get("date") or "")[:10] >= cutoff]
                if recent:
                    notices_map[code6] = recent[:2]
            except Exception:
                continue
    return pct_map, notices_map


# ==================== Member Self-Service ====================

def get_member_status(user_ctx: dict[str, Any]) -> dict[str, Any]:
    uid = user_ctx["user_id"]
    wx_uid = ""
    orders: list[dict] = []
    if auth_web.is_supabase_configured():
        try:
            wx_uid = database.get_user_wxpusher_uid(uid) or ""
        except Exception:
            wx_uid = ""
        try:
            orders = database.get_user_payments(uid) or []
        except Exception:
            orders = []
    return store.sanitize({
        "ok": True,
        "wx_configured": bool(wx.app_token()),
        "wx_bound": bool(wx_uid),
        "wx_uid_tail": str(wx_uid)[-6:] if wx_uid else "",
        "prefs": get_user_push_prefs(uid),
        "payment_guide": get_payment_guide(),
        "plans": auth.get_all_plans(),
        "orders": orders[:20],
    })


def create_wx_qrcode(user_ctx: dict[str, Any]) -> tuple[dict[str, Any], int]:
    if not wx.app_token():
        return {"ok": False, "error": "站点尚未配置 WxPusher 推送通道（WXPUSHER_APP_TOKEN）。"}, 503
    url, code = wx.create_qrcode(extra=str(user_ctx["user_id"]), valid_seconds=1800)
    if not url:
        return {"ok": False, "error": f"二维码生成失败：{code}"}, 502
    return {"ok": True, "url": url, "code": code, "valid_seconds": 1800}, 200


def confirm_wx_qrcode(user_ctx: dict[str, Any], qr_code: str) -> tuple[dict[str, Any], int]:
    if not qr_code:
        return {"ok": False, "error": "缺少二维码凭据，请重新生成二维码。"}, 400
    uid_val, status = wx.scan_uid(qr_code)
    if not uid_val:
        if status == "waiting":
            return {"ok": False, "waiting": True, "error": "暂未检测到扫码，请先用微信扫码并关注「WxPusher 消息推送服务」后再点确认。"}, 200
        return {"ok": False, "error": f"扫码验证失败：{status}"}, 400
    if not auth_web.is_supabase_configured():
        return {"ok": True, "wx_bound": True, "wx_uid_tail": str(uid_val)[-6:], "message": "本地预览绑定成功"}, 200
    ok, why = database.bind_wxpusher_uid(user_ctx["user_id"], uid_val)
    if not ok:
        return {"ok": False, "error": f"已扫码但保存失败：{why}"}, 409
    return {
        "ok": True,
        "wx_bound": True,
        "wx_uid_tail": str(uid_val)[-6:],
        "message": "微信推送绑定成功！现在可以点击「发送测试推送」立即查收今日简报。",
    }, 200


def unbind_wx(user_ctx: dict[str, Any]) -> tuple[dict[str, Any], int]:
    if not auth_web.is_supabase_configured():
        return {"ok": True, "wx_bound": False, "message": "已解除绑定"}, 200
    ok, why = database.bind_wxpusher_uid(user_ctx["user_id"], None)
    if not ok:
        return {"ok": False, "error": f"解绑失败：{why}"}, 500
    return {"ok": True, "wx_bound": False, "message": "已解除微信推送绑定。"}, 200


def send_member_test_push(user_ctx: dict[str, Any]) -> tuple[dict[str, Any], int]:
    if not wx.app_token():
        return {"ok": False, "error": "站点未配置 WxPusher 推送通道。"}, 503
    if not auth_web.is_supabase_configured():
        return {"ok": False, "error": "未配置云端用户库。"}, 503
    uid = user_ctx["user_id"]
    wx_uid = database.get_user_wxpusher_uid(uid)
    if not wx_uid:
        return {"ok": False, "error": "请先扫码绑定微信推送后再测试发送。"}, 400
    wl = database.get_user_watchlist(uid) or []
    prefs = get_user_push_prefs(uid)
    pct_map, notices_map = _build_live_pct_map_and_notices(wl, include_notices=prefs.get("watchlist_notices", True))
    payload = dg.build_markdown(watchlist=wl, pct_map=pct_map, prefs=prefs, notices_map=notices_map)
    if not payload.get("has_content"):
        return {"ok": False, "error": "今日摘要内容尚未生成，请稍后再试。"}, 503
    ok_uids, bad = wx.send_to_uids([wx_uid], payload["markdown"], f"[测试预览] {payload['plain']}")
    if not ok_uids:
        return {"ok": False, "error": f"微信投递失败：{'; '.join(bad) or '未知原因'}"}, 502
    return {
        "ok": True,
        "message": "测试推送已发往你的微信，请在「WxPusher 消息推送服务」公众号查收！",
        "plain": payload["plain"],
    }, 200


def create_member_order(user_ctx: dict[str, Any], plan_key: str, payment_method: str = "wechat") -> tuple[dict[str, Any], int]:
    plans = auth.get_all_plans()
    plan = plans.get(plan_key)
    if not plan:
        return {"ok": False, "error": f"无效的套餐选项：{plan_key}"}, 400
    if not auth_web.is_supabase_configured():
        return {"ok": False, "error": "当前为本地预览环境，无法创建正式订单。"}, 503
    uid = user_ctx["user_id"]
    # Prevent duplicate pending orders for same plan
    existing = database.get_user_pending_payments(uid) or []
    for ex in existing:
        if ex.get("plan_name") == plan_key:
            return {
                "ok": True,
                "reused": True,
                "order": ex,
                "payment_guide": get_payment_guide(),
                "message": "已为你找到该套餐的待支付订单，请按下方指引核对收款。",
            }, 200
    order = database.create_payment(
        user_id=uid,
        plan_name=plan_key,
        months=int(plan["months"]),
        amount=float(plan["price_cny"]),
        payment_method=payment_method if payment_method in ("wechat", "alipay") else "wechat",
    )
    if not order:
        return {"ok": False, "error": "订单创建失败，请稍后重试。"}, 500
    return {
        "ok": True,
        "order": order,
        "payment_guide": get_payment_guide(),
        "message": f"订单 {order.get('order_no')} 已创建，付款后请联系站长确认开通。",
    }, 200


def cancel_member_order(user_ctx: dict[str, Any], payment_id: int) -> tuple[dict[str, Any], int]:
    if not auth_web.is_supabase_configured():
        return {"ok": False, "error": "未配置云端数据库。"}, 503
    order = database.get_payment_by_id(payment_id)
    if not order or int(order.get("user_id") or 0) != int(user_ctx["user_id"]):
        return {"ok": False, "error": "订单不存在或无权操作。"}, 404
    if order.get("status") != "pending":
        return {"ok": False, "error": "仅待支付订单可取消。"}, 400
    ok = database.cancel_payment(payment_id)
    if not ok:
        return {"ok": False, "error": "取消失败，请刷新重试。"}, 500
    return {"ok": True, "message": "订单已取消。"}, 200


# ==================== Admin Console (is_admin=True ONLY) ====================

def get_admin_overview() -> dict[str, Any]:
    if not auth_web.is_supabase_configured():
        return {"ok": False, "error": "未配置 Supabase 数据库。"}
    users_raw = database.get_all_users() or []
    subs_raw = database.get_all_subscriptions() or []
    pending_raw = database.get_pending_payments() or []
    expired_raw = database.get_expired_payments(days=14, limit=20) or []
    fb_raw = database.get_site_feedback(limit=50) or []

    # Index latest active subscription per user
    now_utc = datetime.now(timezone.utc)
    active_sub_by_uid: dict[int, dict] = {}
    for sub in subs_raw:
        if sub.get("status") != "active":
            continue
        exp_str = str(sub.get("expires_at") or "")
        try:
            exp_dt = datetime.fromisoformat(exp_str.replace("Z", "+00:00"))
            if exp_dt.tzinfo is None:
                exp_dt = exp_dt.replace(tzinfo=timezone.utc)
        except Exception:
            continue
        if exp_dt <= now_utc:
            continue
        uid = int(sub["user_id"])
        prev = active_sub_by_uid.get(uid)
        if not prev or exp_str > str(prev.get("expires_at") or ""):
            rem_days = max(1, (exp_dt - now_utc).days + 1)
            active_sub_by_uid[uid] = {
                "plan_name": str(sub.get("plan_name") or ""),
                "tier": auth.get_plan_tier(str(sub.get("plan_name") or "")),
                "expires_at": exp_str[:10],
                "remaining_days": rem_days,
            }

    # Today's AI quota ledger
    day = ai_mining._today_str()
    ai_ledger = ai_mining._read_quota_day(day)

    email_by_uid: dict[int, str] = {}
    users_out = []
    vip_count = wx_count = pro_count = 0
    for u in users_raw:
        uid = int(u["id"])
        email = str(u.get("email") or "")
        email_by_uid[uid] = email
        sub = active_sub_by_uid.get(uid)
        is_admin = bool(u.get("is_admin"))
        is_vip = bool(sub or is_admin)
        tier = "pro" if is_admin else (sub["tier"] if sub else "free")
        wx_uid = str(u.get("wxpusher_uid") or "")
        wl = u.get("watchlist")
        if isinstance(wl, str):
            wl = _parse_json_setting(wl, [])
        wl_len = len(wl) if isinstance(wl, list) else 0
        if is_vip and not is_admin:
            vip_count += 1
        if tier == "pro" and not is_admin:
            pro_count += 1
        if wx_uid:
            wx_count += 1
        q_rec = ai_ledger.get(f"user:{uid}") or {}
        users_out.append({
            "id": uid,
            "email": email,
            "is_admin": is_admin,
            "is_vip": is_vip,
            "vip_tier": tier,
            "plan_name": auth.get_plan_display_name(sub["plan_name"]) if sub else ("管理员" if is_admin else "免费账号"),
            "expires_at": sub["expires_at"] if sub else None,
            "remaining_days": sub["remaining_days"] if sub else 0,
            "wx_bound": bool(wx_uid),
            "wx_uid_tail": wx_uid[-6:] if wx_uid else "",
            "watchlist_count": wl_len,
            "ai_news_used": int(q_rec.get("news", 0)),
            "ai_stock_used": int(q_rec.get("stock", 0)),
            "created_at": str(u.get("created_at") or "")[:16].replace("T", " "),
        })

    def _enrich_pay(rows: list[dict]) -> list[dict]:
        out = []
        for p in rows:
            uid = int(p.get("user_id") or 0)
            plan_key = str(p.get("plan_name") or "")
            out.append({
                **p,
                "user_email": email_by_uid.get(uid, f"UID#{uid}"),
                "plan_display": auth.get_plan_display_name(plan_key),
                "tier": auth.get_plan_tier(plan_key),
            })
        return out

    return store.sanitize({
        "ok": True,
        "summary": {
            "total_users": len(users_out),
            "vip_users": vip_count,
            "pro_users": pro_count,
            "wx_bound_users": wx_count,
            "pending_payments": len(pending_raw),
            "unhandled_feedback": sum(1 for f in fb_raw if not f.get("handled")),
        },
        "users": users_out,
        "pending_payments": _enrich_pay(pending_raw),
        "expired_payments": _enrich_pay(expired_raw),
        "feedback": fb_raw,
        "plans": auth.get_all_plans(),
        "payment_guide": get_payment_guide(),
        "wx_configured": bool(wx.app_token()),
    })


def admin_grant_vip(user_id: int, plan_key: str, months: int | None = None) -> tuple[dict[str, Any], int]:
    plans = auth.get_all_plans()
    plan = plans.get(plan_key)
    eff_months = int(months) if months and int(months) > 0 else int((plan or {}).get("months") or 1)
    if not auth_web.is_supabase_configured():
        return {"ok": False, "error": "未配置 Supabase 数据库。"}, 503
    sub = database.manual_create_subscription(user_id, plan_key, eff_months)
    if not sub:
        return {"ok": False, "error": "开通 VIP 失败，请检查用户 ID 是否存在。"}, 500
    return {
        "ok": True,
        "subscription": sub,
        "message": f"已为用户 #{user_id} 开通「{auth.get_plan_display_name(plan_key)}」（{eff_months} 个月）。",
    }, 200


def admin_confirm_payment(payment_id: int, admin_id: int) -> tuple[dict[str, Any], int]:
    if not auth_web.is_supabase_configured():
        return {"ok": False, "error": "未配置 Supabase 数据库。"}, 503
    res = database.confirm_payment(payment_id, admin_id=admin_id)
    if not res:
        return {"ok": False, "error": "确认收款失败（订单可能已被处理或不存在）。"}, 400
    return {"ok": True, "result": res, "message": f"订单 #{payment_id} 已确认收款并自动激活 VIP！"}, 200


def admin_save_settings(body: dict[str, Any], admin_email: str) -> tuple[dict[str, Any], int]:
    if not auth_web.is_supabase_configured():
        return {"ok": False, "error": "未配置 Supabase 数据库。"}, 503
    errors = []
    for field, key in (("contact", "payment_contact"), ("note", "payment_note"), ("qr_url", "payment_qr_url")):
        if field in body and body[field] is not None:
            ok, err = database.set_site_setting(key, str(body[field]).strip(), updated_by=admin_email)
            if not ok:
                errors.append(f"{key}: {err}")
    if isinstance(body.get("plan_prices"), dict):
        clean_prices: dict[str, float] = {}
        for k, v in body["plan_prices"].items():
            if k in auth.VIP_PLANS:
                try:
                    num = float(v)
                    if num > 0:
                        clean_prices[k] = round(num, 2)
                except (TypeError, ValueError):
                    pass
        if clean_prices:
            ok, err = database.set_site_setting(
                "plan_prices_json",
                json.dumps(clean_prices, ensure_ascii=False),
                updated_by=admin_email,
            )
            if not ok:
                errors.append(f"plan_prices_json: {err}")
    if errors:
        return {"ok": False, "error": "；".join(errors)}, 500
    return {"ok": True, "plans": auth.get_all_plans(), "payment_guide": get_payment_guide(), "message": "站点收款与定价配置已更新！"}, 200


def admin_preview_or_send_push(
    admin_ctx: dict[str, Any],
    watchlist: list[str] | None = None,
    prefs: dict[str, bool] | None = None,
    send_to_me: bool = False,
) -> tuple[dict[str, Any], int]:
    wl = [str(c).strip() for c in (watchlist or []) if str(c).strip()]
    if not wl and auth_web.is_supabase_configured():
        try:
            wl = database.get_user_watchlist(admin_ctx["user_id"]) or []
        except Exception:
            wl = []
    eff_prefs = {**dg.DEFAULT_PUSH_PREFS, **(prefs or {})}
    pct_map, notices_map = _build_live_pct_map_and_notices(wl, include_notices=eff_prefs.get("watchlist_notices", True))
    payload = dg.build_markdown(watchlist=wl, pct_map=pct_map, prefs=eff_prefs, notices_map=notices_map)

    sent_msg = ""
    if send_to_me:
        if not wx.app_token():
            return {"ok": False, "error": "站点未配置 WXPUSHER_APP_TOKEN。"}, 503
        wx_uid = database.get_user_wxpusher_uid(admin_ctx["user_id"]) if auth_web.is_supabase_configured() else None
        if not wx_uid:
            return {"ok": False, "error": "管理员账号尚未绑定微信推送，请先在「会员与推送」页扫码绑定。"}, 400
        ok_uids, bad = wx.send_to_uids([wx_uid], payload["markdown"], f"[站长预览] {payload['plain']}")
        if not ok_uids:
            return {"ok": False, "error": f"微信推送失败：{'; '.join(bad)}"}, 502
        sent_msg = "已成功发送到你的微信！"

    return store.sanitize({
        "ok": True,
        "title": payload["title"],
        "plain": payload["plain"],
        "markdown": payload["markdown"],
        "missing": payload["missing"],
        "sent_message": sent_msg,
    }), 200
