"""Member self-service (WxPusher binding, push preferences, orders) and Admin portal services."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from typing import Any

from api import ai_mining, auth_web, services, store
from api.resilient_feeds import fetch_stock_notices
import admin_notify
import auth
import database
import digest as dg
import mailer
import wxpusher as wx

CST = timezone(timedelta(hours=8))
MAX_PENDING_ORDERS_PER_USER = 2


def _parse_json_setting(raw: Any, default: Any) -> Any:
    if raw is None or raw == "":
        return default
    if isinstance(raw, (dict, list)):
        return raw
    try:
        return json.loads(str(raw))
    except Exception:
        return default


def _normalize_qr_url(raw: str, channel: str) -> str:
    """Turn external URL or local assets/*.jpg path into a browser-loadable URL."""
    val = (raw or "").strip()
    if not val:
        return ""
    if val.startswith(("http://", "https://", "/")):
        return val
    # Local file configured in secrets.toml (e.g. assets/wechat_pay.jpg)
    local_candidate = (store.ROOT / val).resolve()
    try:
        local_candidate.relative_to(store.ROOT.resolve())
        if local_candidate.is_file():
            return f"/api/v2/payment-qr/{channel}"
    except ValueError:
        pass
    return ""


def get_payment_guide() -> dict[str, str]:
    """Read payment guide / QR URLs: site_settings overrides secrets.toml [payment] & bundled assets."""
    legacy = auth_web.get_legacy_payment_secrets()
    legacy_ways = []
    if legacy.get("admin_wechat"):
        legacy_ways.append(f"微信号：{legacy['admin_wechat']}")
    if legacy.get("admin_email"):
        legacy_ways.append(f"客服邮箱：{legacy['admin_email']}")
    fallback_contact = " / ".join(legacy_ways) if legacy_ways else "站长微信 / 客服通道（请在管理后台配置收款联系方式）"
    fallback_note = (
        "扫码付款时请务必备注订单号，并联系站长核对到账；"
        "系统也会在下单时自动推送通知给站长，核对确认后 VIP 权益与微信推送立即生效。"
    )
    fallback_wx_qr = _normalize_qr_url(legacy.get("wechat_qr", ""), "wechat")
    fallback_ali_qr = _normalize_qr_url(legacy.get("alipay_qr", ""), "alipay")
    if not fallback_wx_qr and (store.ROOT / "assets" / "wechat_pay.jpg").is_file():
        fallback_wx_qr = "/api/v2/payment-qr/wechat"
    if not fallback_ali_qr and (store.ROOT / "assets" / "alipay_pay.jpg").is_file():
        fallback_ali_qr = "/api/v2/payment-qr/alipay"

    vals: dict[str, Any] = {}
    if auth_web.is_supabase_configured():
        try:
            got, err = database.get_site_settings([
                "payment_contact",
                "payment_note",
                "payment_qr_url",
                "payment_wechat_qr_url",
                "payment_alipay_qr_url",
            ])
            if not err and isinstance(got, dict):
                vals = got
        except Exception:
            vals = {}

    generic_qr = str(vals.get("payment_qr_url") or "").strip()
    wx_qr = str(vals.get("payment_wechat_qr_url") or "").strip() or generic_qr or fallback_wx_qr
    ali_qr = str(vals.get("payment_alipay_qr_url") or "").strip() or generic_qr or fallback_ali_qr
    return {
        "contact": str(vals.get("payment_contact") or "").strip() or fallback_contact,
        "note": str(vals.get("payment_note") or "").strip() or fallback_note,
        "qr_url": generic_qr or wx_qr,
        "wechat_qr_url": wx_qr,
        "alipay_qr_url": ali_qr,
        "has_contact": bool(str(vals.get("payment_contact") or "").strip() or legacy_ways),
    }


def _notify_admin_new_order(order: dict[str, Any], user_email: str) -> tuple[bool, str]:
    """Ping admin immediately via WxPusher (+ ServerChan fallback) when a user creates an order."""
    order_no = str(order.get("order_no") or "")
    plan_disp = auth.get_plan_display_name(str(order.get("plan_name") or ""))
    amount = order.get("amount", 0)
    months = order.get("months", 1)
    method = "支付宝" if order.get("payment_method") == "alipay" else "微信支付"
    title = f"💰 新订单待确认 ¥{amount} · {order_no}"
    body = (
        "## 有新的会员订阅订单\n\n"
        f"- 订单号：`{order_no}`\n"
        f"- 用户：{user_email}（UID #{order.get('user_id')}）\n"
        f"- 套餐：{plan_disp}（{months} 个月）\n"
        f"- 金额：¥{amount}（{method}）\n"
        f"- 下单时间：{str(order.get('created_at') or '')[:19].replace('T', ' ')}\n\n"
        "⚠️ **pending 仅代表购买意向，请先核对个人收款账单确实到账**，再前往 [站长管理后台](https://chilam.club/admin) 点击「确认收款开通」。"
    )
    try:
        return admin_notify.notify_admins(title, body)
    except Exception as exc:
        return False, f"{type(exc).__name__}: {exc}"


def get_user_email_push_setting(user_id: int, account_email: str = "") -> dict[str, Any]:
    raw = None
    if auth_web.is_supabase_configured():
        try:
            got, err = database.get_site_setting(f"user_email_push:{user_id}", None)
            if not err:
                raw = got
        except Exception:
            raw = None
    return mailer.resolve_email_push_setting(account_email, raw)


def save_user_email_push_setting(
    user_ctx: dict[str, Any],
    enabled: bool,
    custom_email: str = "",
) -> tuple[dict[str, Any], int]:
    uid = int(user_ctx["user_id"])
    acct_email = str(user_ctx.get("email") or "").strip()
    raw_custom = str(custom_email or "").strip()
    if raw_custom and not mailer.is_valid_email(raw_custom):
        return {
            "ok": False,
            "error": "邮箱格式不正确，请输入有效邮箱（例如 123456@qq.com），或留空以使用账号邮箱。",
        }, 400
    clean_custom = mailer.normalize_email(raw_custom) if raw_custom else ""
    payload = {"enabled": bool(enabled), "email": clean_custom}
    resolved = mailer.resolve_email_push_setting(acct_email, payload)
    if resolved["enabled"] and not resolved["target_email"]:
        return {
            "ok": False,
            "error": "当前账号没有可用邮箱，请填写一个接收邮箱后再开启邮件提醒。",
        }, 400
    if auth_web.is_supabase_configured():
        ok, err = database.set_site_setting(
            f"user_email_push:{uid}",
            json.dumps(payload, ensure_ascii=False),
            updated_by=f"user:{uid}",
        )
        if not ok:
            return {"ok": False, "error": f"保存失败：{err}"}, 500
    msg = (
        f"邮件提醒已开启，收盘简报将发送至 {resolved['target_email']}"
        if resolved["enabled"]
        else "已关闭每日收盘邮件提醒（随时可重新开启）。"
    )
    return {
        "ok": True,
        "email_push_enabled": resolved["enabled"],
        "email_push_custom": resolved["custom_email"],
        "email_push_target": resolved["target_email"],
        "message": msg,
    }, 200


def _notify_user_vip_activated(user_id: int, plan_name: str, expires_at: str) -> bool:
    """Send an activation receipt via WxPusher and/or Email when configured."""
    if not auth_web.is_supabase_configured():
        return False
    plan_disp = auth.get_plan_display_name(plan_name)
    exp_day = str(expires_at or "")[:10] or "详见会员中心"
    title = f"👑 会员已开通：{plan_disp}（至 {exp_day}）"
    delivered = False

    if wx.app_token():
        try:
            wx_uid = database.get_user_wxpusher_uid(user_id)
            if wx_uid:
                md = (
                    f"### 👑 你的 Chilam Club 会员已生效\n\n"
                    f"- **生效套餐**：{plan_disp}\n"
                    f"- **有效期至**：`{exp_day}`\n"
                    f"- **推送通道**：已就绪，每个交易日收盘后将自动向你推送 6 段式盘后决策简报。\n\n"
                    f"👉 [前往个人自选与推送设置](https://chilam.club/watchlist?tab=membership)"
                )
                ok_uids, _ = wx.send_to_uids([wx_uid], md, title)
                delivered = delivered or bool(ok_uids)
        except Exception:
            pass

    if mailer.is_configured():
        try:
            user_row = database.get_user_by_id(user_id) if hasattr(database, "get_user_by_id") else None
            acct_email = str((user_row or {}).get("email") or "")
            if not acct_email:
                for u in (database.get_all_users() or []):
                    if int(u.get("id") or 0) == int(user_id):
                        acct_email = str(u.get("email") or "")
                        break
            ecfg = get_user_email_push_setting(user_id, acct_email)
            if ecfg["enabled"] and ecfg["target_email"]:
                md = (
                    f"### 👑 你的 Chilam Club 会员已生效\n\n"
                    f"- **生效套餐**：{plan_disp}\n"
                    f"- **有效期至**：`{exp_day}`\n"
                    f"- **每日收盘简报**：邮件提醒已默认为你开启，每个交易日收盘后将自动发往 `{ecfg['target_email']}`。\n"
                    f"- **微信内接收技巧**：使用 QQ 邮箱并在微信开启「QQ邮箱提醒」，无需装任何 App 即可实时弹窗。\n\n"
                    f"👉 [前往会员中心定制推送模块或更换接收邮箱](https://chilam.club/watchlist?tab=membership)"
                )
                html_body = mailer.render_digest_html(
                    md,
                    title=title,
                    plain=f"{plan_disp}已生效，有效期至 {exp_day}，每日收盘简报已自动开启。",
                )
                ok_mail, _ = mailer.send_mail(ecfg["target_email"], title, md, html=html_body)
                delivered = delivered or bool(ok_mail)
        except Exception:
            pass

    return delivered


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
    ecfg = get_user_email_push_setting(uid, str(user_ctx.get("email") or ""))
    return store.sanitize({
        "ok": True,
        "wx_configured": bool(wx.app_token()),
        "wx_bound": bool(wx_uid),
        "wx_uid_tail": str(wx_uid)[-6:] if wx_uid else "",
        "email_configured": mailer.is_configured(),
        "email_provider": mailer.active_provider() or "",
        "email_push_enabled": ecfg["enabled"],
        "email_push_custom": ecfg["custom_email"],
        "email_push_target": ecfg["target_email"],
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


def send_member_test_email(user_ctx: dict[str, Any]) -> tuple[dict[str, Any], int]:
    if not mailer.is_configured():
        return {"ok": False, "error": "站点尚未配置邮件发送通道（RESEND_API_KEY 或 SMTP），请联系站长开启。"}, 503
    uid = int(user_ctx["user_id"])
    ecfg = get_user_email_push_setting(uid, str(user_ctx.get("email") or ""))
    target = ecfg["target_email"]
    if not target:
        return {"ok": False, "error": "未找到有效收件邮箱，请先在下方填写你的接收邮箱并保存。"}, 400
    wl = (database.get_user_watchlist(uid) or []) if auth_web.is_supabase_configured() else []
    prefs = get_user_push_prefs(uid)
    pct_map, notices_map = _build_live_pct_map_and_notices(wl, include_notices=prefs.get("watchlist_notices", True))
    payload = dg.build_markdown(watchlist=wl, pct_map=pct_map, prefs=prefs, notices_map=notices_map)
    if not payload.get("has_content"):
        return {"ok": False, "error": "今日摘要内容尚未生成，请稍后再试。"}, 503
    subject = f"[测试预览] {payload['title']}"
    html_body = mailer.render_digest_html(
        payload["markdown"],
        title=subject,
        plain=payload["plain"],
    )
    ok, note = mailer.send_mail(target, subject, payload["markdown"], html=html_body)
    if not ok:
        return {"ok": False, "error": f"测试邮件发送失败：{note}"}, 502
    return {
        "ok": True,
        "target_email": target,
        "message": f"测试简报已发往 {target}！若 1 分钟内未见请检查垃圾箱并标记为非垃圾邮件。",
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
    target_tier = auth.get_plan_tier(plan_key)

    # Guard against cross-tier downgrade / arbitrage while active subscription exists
    try:
        vip_cur = database.get_vip_status_detail(uid) or {}
    except Exception:
        vip_cur = {}
    if vip_cur.get("is_active") and not user_ctx.get("is_admin"):
        cur_plan = str(vip_cur.get("plan_name") or "")
        cur_tier = auth.get_plan_tier(cur_plan)
        rem_days = int(vip_cur.get("remaining_days") or 0)
        if cur_tier == "pro" and target_tier == "basic":
            return {
                "ok": False,
                "error": (
                    f"你当前已是更高档位的「进阶专业版」（尚余 {rem_days} 天），"
                    "直接购买基础会员会导致档位降级冲突。如需续费请继续选择进阶专业版，或待到期后再选基础版。"
                ),
            }, 400
        if cur_tier == "basic" and target_tier == "pro" and rem_days > 7:
            return {
                "ok": False,
                "error": (
                    f"你当前「基础会员」尚余 {rem_days} 天。为避免跨档叠加误差，"
                    "请联系站长按剩余天数补差价为你直接升级为进阶专业版（后台一键无损切换）。"
                ),
            }, 400

    # Prevent duplicate pending orders for same plan, and cap total pending orders per user
    existing = database.get_user_pending_payments(uid) or []
    for ex in existing:
        if ex.get("plan_name") == plan_key:
            return {
                "ok": True,
                "reused": True,
                "order": ex,
                "payment_guide": get_payment_guide(),
                "admin_notified": True,
                "message": "已为你找到该套餐的待支付订单，请按下方指引扫码付款并核对。",
            }, 200
    if len(existing) >= MAX_PENDING_ORDERS_PER_USER:
        return {
            "ok": False,
            "error": f"你当前已有 {len(existing)} 笔待核对订单，请先完成付款或取消不需要的订单后再新建。",
        }, 400

    order = database.create_payment(
        user_id=uid,
        plan_name=plan_key,
        months=int(plan["months"]),
        amount=float(plan["price_cny"]),
        payment_method=payment_method if payment_method in ("wechat", "alipay") else "wechat",
    )
    if not order:
        return {"ok": False, "error": "订单创建失败，请稍后重试。"}, 500

    notified, notify_note = _notify_admin_new_order(order, user_ctx.get("email") or "")
    msg = (
        f"订单 {order.get('order_no')} 已创建并已通知站长，请扫码付款并备注订单号。"
        if notified
        else f"订单 {order.get('order_no')} 已创建（自动通知站长未送达，付款后请务必按下方联系方式告知站长订单号）。"
    )
    return {
        "ok": True,
        "order": order,
        "payment_guide": get_payment_guide(),
        "admin_notified": notified,
        "notify_note": notify_note,
        "message": msg,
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
    fb_res = database.get_site_feedback(limit=50)
    fb_rows = fb_res[0] if isinstance(fb_res, tuple) else fb_res
    fb_raw = [
        {**f, "handled": (str(f.get("status") or "").lower() == "handled") or bool(f.get("handled"))}
        for f in (fb_rows or [])
        if isinstance(f, dict)
    ]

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

    # Batch-read per-user email push settings
    email_cfg_raw: dict[int, Any] = {}
    all_uids = [int(u["id"]) for u in users_raw if u.get("id")]
    if all_uids:
        try:
            vals, err = database.get_site_settings([f"user_email_push:{uid}" for uid in all_uids])
            if not err and isinstance(vals, dict):
                for uid in all_uids:
                    raw = vals.get(f"user_email_push:{uid}")
                    if raw is not None:
                        email_cfg_raw[uid] = raw
        except Exception:
            email_cfg_raw = {}

    email_by_uid: dict[int, str] = {}
    users_out = []
    vip_count = wx_count = pro_count = email_vip_count = 0
    for u in users_raw:
        uid = int(u["id"])
        email = str(u.get("email") or "")
        email_by_uid[uid] = email
        sub = active_sub_by_uid.get(uid)
        is_admin = bool(u.get("is_admin"))
        is_vip = bool(sub or is_admin)
        tier = "pro" if is_admin else (sub["tier"] if sub else "free")
        wx_uid = str(u.get("wxpusher_uid") or "")
        ecfg = mailer.resolve_email_push_setting(email, email_cfg_raw.get(uid))
        wl = u.get("watchlist")
        if isinstance(wl, str):
            wl = _parse_json_setting(wl, [])
        wl_len = len(wl) if isinstance(wl, list) else 0
        if is_vip and not is_admin:
            vip_count += 1
            if ecfg["enabled"] and ecfg["target_email"]:
                email_vip_count += 1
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
            "email_push_enabled": ecfg["enabled"],
            "email_push_target": ecfg["target_email"],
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
            "email_enabled_vip_users": email_vip_count,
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
        "email_configured": mailer.is_configured(),
        "email_provider": mailer.active_provider() or "",
    })


def admin_grant_vip(
    user_id: int,
    plan_key: str,
    months: int | None = None,
    mode: str = "auto",
) -> tuple[dict[str, Any], int]:
    plans = auth.get_all_plans()
    plan = plans.get(plan_key)
    eff_months = int(months) if months and int(months) > 0 else int((plan or {}).get("months") or 1)
    if not auth_web.is_supabase_configured():
        return {"ok": False, "error": "未配置 Supabase 数据库。"}, 503
    safe_mode = mode if mode in ("auto", "extend_keep_expiry", "replace") else "auto"
    sub = database.grant_or_switch_subscription(user_id, plan_key, eff_months, mode=safe_mode)
    if not sub:
        return {"ok": False, "error": "开通 VIP 失败，请检查用户 ID 是否存在。"}, 500
    notified = _notify_user_vip_activated(user_id, plan_key, str(sub.get("expires_at") or ""))
    suffix = "（已向用户发送开通回执）" if notified else ""
    return {
        "ok": True,
        "subscription": sub,
        "user_notified": notified,
        "message": f"已为用户 #{user_id} 开通「{auth.get_plan_display_name(plan_key)}」（{eff_months} 个月，至 {str(sub.get('expires_at') or '')[:10]}）{suffix}。",
    }, 200


def admin_confirm_payment(payment_id: int, admin_id: int) -> tuple[dict[str, Any], int]:
    if not auth_web.is_supabase_configured():
        return {"ok": False, "error": "未配置 Supabase 数据库。"}, 503
    payment = database.get_payment_by_id(payment_id)
    res = database.confirm_payment(payment_id, admin_id=admin_id)
    if not isinstance(res, dict) or not res.get("ok"):
        err_msg = (res.get("error") if isinstance(res, dict) else None) or "确认收款失败（订单可能已被处理或不存在）。"
        return {"ok": False, "error": err_msg}, 400
    notified = False
    if payment and payment.get("user_id"):
        notified = _notify_user_vip_activated(
            int(payment["user_id"]),
            str(res.get("plan_name") or payment.get("plan_name") or ""),
            str(res.get("expires_at") or ""),
        )
    exp_day = str(res.get("expires_at") or "")[:10]
    suffix = "，并已向用户发送开通回执" if notified else ""
    return {
        "ok": True,
        "result": res,
        "user_notified": notified,
        "message": f"订单 #{payment_id} 已确认收款并激活 VIP（有效期至 {exp_day or '最新到期日'}）{suffix}！",
    }, 200


def admin_save_settings(body: dict[str, Any], admin_email: str) -> tuple[dict[str, Any], int]:
    if not auth_web.is_supabase_configured():
        return {"ok": False, "error": "未配置 Supabase 数据库。"}, 503
    errors = []
    for field, key in (
        ("contact", "payment_contact"),
        ("note", "payment_note"),
        ("qr_url", "payment_qr_url"),
        ("wechat_qr_url", "payment_wechat_qr_url"),
        ("alipay_qr_url", "payment_alipay_qr_url"),
    ):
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
    channel: str = "wx",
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
        if channel == "email":
            if not mailer.is_configured():
                return {"ok": False, "error": "站点未配置邮件通道（RESEND_API_KEY 或 SMTP）。"}, 503
            ecfg = get_user_email_push_setting(int(admin_ctx["user_id"]), str(admin_ctx.get("email") or ""))
            target = ecfg["target_email"]
            if not target:
                return {"ok": False, "error": "管理员账号未配置有效邮箱。"}, 400
            subject = f"[站长预览] {payload['title']}"
            html_body = mailer.render_digest_html(payload["markdown"], title=subject, plain=payload["plain"])
            ok_mail, note = mailer.send_mail(target, subject, payload["markdown"], html=html_body)
            if not ok_mail:
                return {"ok": False, "error": f"邮件推送失败：{note}"}, 502
            sent_msg = f"已成功发送到你的邮箱（{target}）！"
        else:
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


def get_admin_ops_health(days: int = 7) -> dict[str, Any]:
    """Read-only production batch/state/data freshness + Agent Hub telemetry for /admin."""
    import os  # noqa: PLC0415
    from pathlib import Path  # noqa: PLC0415
    from api import agent_auth, services  # noqa: PLC0415

    release_commit = ""
    rel_file = store.ROOT / "RELEASE_COMMIT"
    if rel_file.is_file():
        try:
            release_commit = rel_file.read_text(encoding="utf-8").strip()[:40]
        except OSError:
            pass

    state_dir = Path(os.getenv("CHILAM_STATE_DIR") or "/var/lib/chilam/state")
    server_states: dict[str, Any] = {}
    safe_keys = ("run_id", "date", "status", "published", "checked_at", "healthy", "validation_errors", "errors", "updated_at")
    for name in ("batch", "morning", "health", "backup"):
        p = state_dir / f"{name}.json"
        if not p.is_file():
            server_states[name] = {"available": False}
            continue
        try:
            raw = json.loads(p.read_text(encoding="utf-8"))
            if not isinstance(raw, dict):
                server_states[name] = {"available": False}
                continue
            item: dict[str, Any] = {"available": True}
            for k in safe_keys:
                if k in raw:
                    item[k] = raw[k]
            for stage in ("steps", "post"):
                if isinstance(raw.get(stage), dict):
                    item[stage] = {
                        sk: {x: sv.get(x) for x in ("code", "attempts", "status") if x in sv}
                        for sk, sv in raw[stage].items()
                        if isinstance(sv, dict)
                    }
            server_states[name] = item
        except Exception as exc:  # noqa: BLE001
            server_states[name] = {"available": False, "error": type(exc).__name__}

    publication: dict[str, Any] = {}
    try:
        publication = (services.get_cockpit([]) or {}).get("publication") or {}
    except Exception:
        publication = {}

    screener_meta: dict[str, Any] = {}
    try:
        screener_meta = store.load_json("data/screener/meta.json", {}) or {}
    except Exception:
        screener_meta = {}

    telemetry: dict[str, Any] = {}
    try:
        telemetry = agent_auth.get_agent_telemetry(days=days)
    except Exception:
        telemetry = {}

    return store.sanitize({
        "ok": True,
        "checked_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "release_commit": release_commit,
        "release_short": release_commit[:7] if release_commit else "",
        "state_dir_available": state_dir.is_dir(),
        "server_states": server_states,
        "publication": publication,
        "screener": {
            "date": screener_meta.get("date", ""),
            "generated_at": screener_meta.get("generated_at", ""),
            "rows": screener_meta.get("rows", 0),
            "degraded": screener_meta.get("degraded") or [],
        },
        "agent_telemetry": telemetry,
    })
