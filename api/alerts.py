"""S2-01 主动预警与 Webhook 推送 + S2-02 个人次日复盘跟踪计划引擎。

全部持久化复用 Supabase `site_settings`（按 user_id 隔离），零 SQL 迁移、本地无 Supabase 时优雅降级。
Webhook 发送严格限制 HTTPS + 官方机器人白名单域名，防止 SSRF。
"""
from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from typing import Any

import database
from api import auth_web, store

ALLOWED_WEBHOOK_HOSTS = {
    "open.feishu.cn",
    "open.larksuite.com",
    "qyapi.weixin.qq.com",
    "oapi.dingtalk.com",
}

DEFAULT_ALERT_RULES: dict[str, Any] = {
    "enabled": False,
    "webhook_type": "feishu",  # feishu | wecom | dingtalk
    "webhook_url": "",
    "watchlist_pct_abs": 7.0,
    "watchlist_abnormal": True,
    "market_extreme_down": 4000,
    "market_amount_yi": 20000.0,
    "index_resonance_l3": True,
    "etf_guard_alert": True,
    "liquidity_shock_alert": True,
}

PLAN_STATUSES = {"watching", "triggered", "invalidated", "closed"}
MAX_REVIEW_PLANS = 50


def _bare(code: Any) -> str:
    return str(code or "").strip().upper().split(".")[0]


def validate_webhook_url(url: str) -> tuple[bool, str]:
    u = str(url or "").strip()
    if not u:
        return True, ""
    parsed = urllib.parse.urlparse(u)
    if parsed.scheme != "https":
        return False, "Webhook 地址必须使用 HTTPS 协议。"
    host = (parsed.hostname or "").lower()
    if host not in ALLOWED_WEBHOOK_HOSTS:
        return False, "仅支持飞书 (open.feishu.cn)、企业微信 (qyapi.weixin.qq.com) 或钉钉 (oapi.dingtalk.com) 官方群机器人 Webhook。"
    if len(u) > 512:
        return False, "Webhook 地址过长。"
    return True, ""


def _mask_url(url: str) -> str:
    u = str(url or "").strip()
    if not u:
        return ""
    if len(u) <= 28:
        return u[:12] + "…"
    return u[:28] + "…" + u[-6:]


# ==================== S2-02: Personal Review Plans ====================

def sanitize_review_plans(raw: Any) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    out: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for item in raw:
        if not isinstance(item, dict):
            continue
        code = str(item.get("code") or "").strip().upper()[:16]
        if not code:
            continue
        pid = str(item.get("id") or f"{_bare(code)}_{item.get('added_date') or ''}").strip()[:48]
        if not pid or pid in seen_ids:
            continue
        seen_ids.add(pid)
        try:
            ep = float(item["entry_price"]) if item.get("entry_price") not in (None, "") else None
        except (TypeError, ValueError):
            ep = None
        status = str(item.get("status") or "watching").strip().lower()
        if status not in PLAN_STATUSES:
            status = "watching"
        out.append({
            "id": pid,
            "code": code,
            "name": str(item.get("name") or code).strip()[:24],
            "source": str(item.get("source") or "手动添加").strip()[:32],
            "added_date": str(item.get("added_date") or datetime.now().strftime("%Y-%m-%d"))[:16],
            "entry_price": round(ep, 3) if ep is not None and ep > 0 else None,
            "trigger_cond": str(item.get("trigger_cond") or "").strip()[:120],
            "invalid_cond": str(item.get("invalid_cond") or "").strip()[:120],
            "note": str(item.get("note") or "").strip()[:240],
            "status": status,
        })
        if len(out) >= MAX_REVIEW_PLANS:
            break
    return out


def _price_lookup_map() -> tuple[dict[str, dict[str, Any]], bool]:
    """Build bare_code -> {price, pct, name} from live snapshot (preferred) or EOD market_snapshot.csv."""
    prices: dict[str, dict[str, Any]] = {}
    is_live = False
    try:
        from quantplay.server import intraday_data as live_mod  # noqa: PLC0415

        snap = live_mod.read_file("market-live.json")
        if isinstance(snap, dict) and snap.get("stocks"):
            for r in snap["stocks"]:
                if not isinstance(r, dict):
                    continue
                b = _bare(r.get("ts_code") or r.get("code"))
                p = r.get("price")
                if b and p is not None and float(p) > 0:
                    prices[b] = {
                        "price": float(p),
                        "pct": float(r["pct_chg"]) if r.get("pct_chg") is not None else None,
                        "name": str(r.get("name") or ""),
                    }
            if prices:
                is_live = True
    except Exception:
        pass

    df = store.load_csv("data/market_snapshot.csv")
    if df is not None and not df.empty and "ts_code" in df.columns:
        for row in df.itertuples(index=False):
            b = _bare(getattr(row, "ts_code", ""))
            if not b or b in prices:
                continue
            close = getattr(row, "close", None)
            if close is not None and close == close and float(close) > 0:
                pct = getattr(row, "pct_chg", None)
                prices[b] = {
                    "price": float(close),
                    "pct": float(pct) if pct is not None and pct == pct else None,
                    "name": str(getattr(row, "name", "") or ""),
                }
    return prices, is_live


def enrich_review_plans(plans: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], bool]:
    pmap, is_live = _price_lookup_map()
    enriched: list[dict[str, Any]] = []
    for p in plans:
        item = dict(p)
        b = _bare(p.get("code"))
        q = pmap.get(b)
        if q:
            item["latest_price"] = store.round_num(q["price"], 2)
            item["today_pct"] = store.round_num(q["pct"], 2)
            if not item.get("name") or item["name"] == item["code"]:
                item["name"] = q["name"] or item["name"]
            ep = item.get("entry_price")
            if ep and float(ep) > 0:
                item["since_pct"] = store.round_num((q["price"] / float(ep) - 1.0) * 100.0, 2)
            else:
                item["since_pct"] = None
        else:
            item["latest_price"] = None
            item["today_pct"] = None
            item["since_pct"] = None
        enriched.append(item)
    return enriched, is_live


def get_user_review_plans(user_id: int) -> tuple[list[dict[str, Any]], bool]:
    if not auth_web.is_supabase_configured():
        return [], False
    try:
        raw, err = database.get_site_setting(f"user_review_plans:{user_id}", None)
        if err or not raw:
            return [], False
        parsed = json.loads(raw) if isinstance(raw, str) else raw
        clean = sanitize_review_plans(parsed)
        return enrich_review_plans(clean)
    except Exception:
        return [], False


def save_user_review_plans(user_id: int, raw: Any) -> tuple[bool, list[dict[str, Any]], bool, str]:
    clean = sanitize_review_plans(raw)
    enriched, is_live = enrich_review_plans(clean)
    if not auth_web.is_supabase_configured():
        return True, enriched, is_live, "本地预览已保存复盘计划"
    ok, err = database.set_site_setting(
        f"user_review_plans:{user_id}",
        json.dumps(clean, ensure_ascii=False),
        updated_by=f"user:{user_id}",
    )
    if not ok:
        return False, enriched, is_live, f"保存失败：{err}"
    return True, enriched, is_live, "已同步云端复盘计划"


# ==================== S2-01: Active Alerts & Webhook ====================

def _load_raw_alert_config(user_id: int) -> dict[str, Any]:
    cfg = dict(DEFAULT_ALERT_RULES)
    if not auth_web.is_supabase_configured():
        return cfg
    try:
        raw, err = database.get_site_setting(f"user_alert_config:{user_id}", None)
        if not err and raw:
            parsed = json.loads(raw) if isinstance(raw, str) else raw
            if isinstance(parsed, dict):
                cfg.update(parsed)
    except Exception:
        pass
    return cfg


def get_user_alert_config_public(user_id: int) -> dict[str, Any]:
    cfg = _load_raw_alert_config(user_id)
    url = str(cfg.get("webhook_url") or "").strip()
    return {
        "enabled": bool(cfg.get("enabled")),
        "webhook_type": str(cfg.get("webhook_type") or "feishu"),
        "webhook_configured": bool(url),
        "webhook_masked": _mask_url(url),
        "watchlist_pct_abs": float(cfg.get("watchlist_pct_abs") or 7.0),
        "watchlist_abnormal": bool(cfg.get("watchlist_abnormal", True)),
        "market_extreme_down": int(cfg.get("market_extreme_down") or 4000),
        "market_amount_yi": float(cfg.get("market_amount_yi") or 20000.0),
        "index_resonance_l3": bool(cfg.get("index_resonance_l3", True)),
        "etf_guard_alert": bool(cfg.get("etf_guard_alert", True)),
        "liquidity_shock_alert": bool(cfg.get("liquidity_shock_alert", True)),
    }


def save_user_alert_config(user_id: int, body: dict[str, Any]) -> tuple[bool, dict[str, Any], str]:
    prev = _load_raw_alert_config(user_id)
    wtype = str(body.get("webhook_type") or prev.get("webhook_type") or "feishu").strip().lower()
    if wtype not in ("feishu", "wecom", "dingtalk"):
        wtype = "feishu"

    # 空字符串且未显式 clear 时保留原已存 Webhook，方便仅修改阈值
    if body.get("clear_webhook"):
        wurl = ""
    elif "webhook_url" in body and str(body.get("webhook_url") or "").strip():
        wurl = str(body.get("webhook_url") or "").strip()
    else:
        wurl = str(prev.get("webhook_url") or "").strip()

    ok_u, u_err = validate_webhook_url(wurl)
    if not ok_u:
        return False, get_user_alert_config_public(user_id), u_err

    try:
        pct_abs = max(1.0, min(20.0, float(body.get("watchlist_pct_abs", prev.get("watchlist_pct_abs", 7.0)))))
    except (TypeError, ValueError):
        pct_abs = 7.0
    try:
        ext_down = max(1000, min(5500, int(body.get("market_extreme_down", prev.get("market_extreme_down", 4000)))))
    except (TypeError, ValueError):
        ext_down = 4000
    try:
        amt_yi = max(5000.0, min(50000.0, float(body.get("market_amount_yi", prev.get("market_amount_yi", 20000.0)))))
    except (TypeError, ValueError):
        amt_yi = 20000.0

    new_cfg = {
        "enabled": bool(body.get("enabled", prev.get("enabled", False))),
        "webhook_type": wtype,
        "webhook_url": wurl,
        "watchlist_pct_abs": round(pct_abs, 1),
        "watchlist_abnormal": bool(body.get("watchlist_abnormal", prev.get("watchlist_abnormal", True))),
        "market_extreme_down": ext_down,
        "market_amount_yi": round(amt_yi, 0),
        "index_resonance_l3": bool(body.get("index_resonance_l3", prev.get("index_resonance_l3", True))),
        "etf_guard_alert": bool(body.get("etf_guard_alert", prev.get("etf_guard_alert", True))),
        "liquidity_shock_alert": bool(body.get("liquidity_shock_alert", prev.get("liquidity_shock_alert", True))),
    }

    if not auth_web.is_supabase_configured():
        return True, {**new_cfg, "webhook_configured": bool(wurl), "webhook_masked": _mask_url(wurl)}, "本地预览已保存预警规则"

    ok, err = database.set_site_setting(
        f"user_alert_config:{user_id}",
        json.dumps(new_cfg, ensure_ascii=False),
        updated_by=f"user:{user_id}",
    )
    if not ok:
        return False, get_user_alert_config_public(user_id), f"保存失败：{err}"
    return True, get_user_alert_config_public(user_id), "已保存主动预警与 Webhook 配置"


def evaluate_alerts(watchlist: list[str], rules: dict[str, Any] | None = None) -> dict[str, Any]:
    """Evaluate active triggers against current live/EOD market state & watchlist."""
    cfg = {**DEFAULT_ALERT_RULES, **(rules or {})}
    triggers: list[dict[str, Any]] = []
    pmap, is_live = _price_lookup_map()
    pct_thr = float(cfg.get("watchlist_pct_abs") or 7.0)

    wl_bares = list(dict.fromkeys(_bare(c) for c in (watchlist or []) if _bare(c)))
    for b in wl_bares:
        q = pmap.get(b)
        if q and q.get("pct") is not None and abs(float(q["pct"])) >= pct_thr:
            direction = "大涨" if float(q["pct"]) > 0 else "大跌"
            triggers.append({
                "kind": "watchlist_move",
                "level": "warning" if float(q["pct"]) < 0 else "info",
                "code": b,
                "title": f"自选{direction}：{q.get('name') or b} ({b}) {float(q['pct']):+.2f}%",
                "detail": f"最新价 {q['price']:.2f}，触发 ±{pct_thr:.1f}% 异动阈值",
            })

    if cfg.get("watchlist_abnormal", True) and wl_bares:
        abn = store.load_json("data/speculation/abnormal_monitor.json", {}) or {}
        wl_set = set(wl_bares)
        for r in abn.get("tomorrow_watch") or []:
            b = _bare(r.get("code"))
            if b in wl_set:
                triggers.append({
                    "kind": "watchlist_abnormal",
                    "level": "danger",
                    "code": b,
                    "title": f"自选严重异动红线：{r.get('name') or b} ({b})",
                    "detail": f"明日 +{r.get('trigger_pct')}% ({r.get('trigger_price')}) 触发 {r.get('rule')}",
                })

    derived = store.load_json("data/sentiment/derived.json", {}) or {}
    breadth = derived.get("breadth") or {}
    down_cnt = int(breadth.get("down") or 0)
    ext_down = int(cfg.get("market_extreme_down") or 4000)
    if down_cnt >= ext_down:
        triggers.append({
            "kind": "market_extreme",
            "level": "danger",
            "code": "",
            "title": f"全市场极端普跌：下跌家数达 {down_cnt} 家",
            "detail": f"超过设定阈值 {ext_down} 家，注意控制情绪回撤风险",
        })

    df_s = store.load_csv("data/market_sentiment.csv")
    amt_thr = float(cfg.get("market_amount_yi") or 20000.0)
    if df_s is not None and not df_s.empty and "total_amount_yi" in df_s.columns:
        try:
            latest_amt = float(df_s.sort_values("date")["total_amount_yi"].iloc[-1])
            if latest_amt >= amt_thr:
                triggers.append({
                    "kind": "market_volume",
                    "level": "info",
                    "code": "",
                    "title": f"两市成交额放量：{latest_amt / 10000:.2f} 万亿",
                    "detail": f"突破设定阈值 {amt_thr / 10000:.2f} 万亿",
                })
        except Exception:
            pass

    if cfg.get("index_resonance_l3", True):
        try:
            from api import index_resonance
            res_data = index_resonance.get_resonance_payload(min_level="L3")
            for ev in (res_data.get("events") or [])[:2]:
                dir_label = "向上强共振" if ev.get("direction") == "up" else "向下强共振"
                idxs = " / ".join(p.get("index_name", "") for p in (ev.get("indexes") or []))
                carriers = ev.get("sealed_carriers") or ev.get("top_carriers") or []
                carrier_txt = "、".join(f"{c.get('name')}({c.get('interval_pct'):+.1f}%)" for c in carriers[:4])
                triggers.append({
                    "kind": "index_resonance_l3",
                    "level": "info" if ev.get("direction") == "up" else "warning",
                    "code": "",
                    "title": f"L3 宽基{dir_label} [{ev.get('t_start')}–{ev.get('t_end')}]：{idxs}",
                    "detail": f"置信度 {ev.get('confidence_score')} 分 · 放量 {ev.get('avg_vol_ratio')}x · 载体：{carrier_txt or '计算中'}",
                })
        except Exception:
            pass

    if cfg.get("etf_guard_alert", True) or cfg.get("liquidity_shock_alert", True):
        try:
            from api import institution_radar

            radar = institution_radar.get_institution_radar_payload()
            eg = radar.get("etf_guard") or {}
            ls = radar.get("liquidity_stress") or {}
            if cfg.get("etf_guard_alert", True) and eg.get("level") in ("strong_inflow", "watch"):
                eg_sum = eg.get("summary") or {}
                triggers.append({
                    "kind": "etf_guard",
                    "level": "info" if eg.get("level") == "strong_inflow" else "warning",
                    "code": "",
                    "title": f"宽基 ETF 异常放量：{eg.get('label')}",
                    "detail": (
                        f"沪深300/上证50 核心 ETF 量比 {eg_sum.get('large_cap_vol_ratio')}x"
                        f"（成交 {eg_sum.get('large_cap_amount_yi')} 亿，近1日份额净申购 {eg_sum.get('large_cap_flow_1d_yi') or 0:+.1f} 亿）"
                    ),
                })
            if cfg.get("liquidity_shock_alert", True) and ls.get("level") in ("extreme", "stress"):
                ls_sum = ls.get("summary") or {}
                im_ann = ls_sum.get("im_annual_pct")
                im_txt = f"IM({ls_sum.get('im_contract')}) 年化贴水 {im_ann:+.2f}%" if im_ann is not None else "IM贴水待更新"
                triggers.append({
                    "kind": "liquidity_shock",
                    "level": "danger" if ls.get("level") == "extreme" else "warning",
                    "code": "",
                    "title": f"流动性压力雷达：{ls.get('label')}",
                    "detail": f"{im_txt} · 跌停 {ls_sum.get('limit_down_count') or 0} 家 · 下跌 {ls_sum.get('down_count') or 0} 家",
                })
        except Exception:
            pass

    title = f"【Chilam Club 预警】命中 {len(triggers)} 条信号" if triggers else "【Chilam Club 预警】当前无触发信号（测试连通正常）"
    lines = [f"### {title}", f"- 检测时间：{datetime.now().strftime('%Y-%m-%d %H:%M')}（{'盘中实时' if is_live else '收盘口径'}）", ""]
    if triggers:
        for t in triggers[:10]:
            lines.append(f"- **{t['title']}**：{t['detail']}")
    else:
        lines.append("- 当前自选与大盘均未触发设定阈值，Webhook 推送链路运行正常。")
    lines.append("")
    lines.append("前往查看：https://chilam.club/watchlist")

    return store.sanitize({
        "ok": True,
        "is_live": is_live,
        "count": len(triggers),
        "triggers": triggers,
        "title": title,
        "markdown": "\n".join(lines),
    })


def send_webhook_message(webhook_type: str, webhook_url: str, title: str, markdown_text: str) -> tuple[bool, str]:
    ok_u, u_err = validate_webhook_url(webhook_url)
    if not ok_u or not webhook_url:
        return False, u_err or "未配置 Webhook 地址。"

    wtype = (webhook_type or "feishu").lower()
    if wtype == "wecom":
        payload: dict[str, Any] = {"msgtype": "markdown", "markdown": {"content": markdown_text}}
    elif wtype == "dingtalk":
        payload = {"msgtype": "markdown", "markdown": {"title": title, "text": markdown_text}}
    else:
        # Feishu / Lark robot text or post
        payload = {"msg_type": "text", "content": {"text": f"{title}\n\n{markdown_text}"}}

    req = urllib.request.Request(
        webhook_url,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json; charset=utf-8", "User-Agent": "ChilamClub-Alert/1.0"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            raw = resp.read().decode("utf-8", "replace")[:400]
            try:
                j = json.loads(raw)
                code = j.get("code", j.get("errcode", j.get("StatusCode", 0)))
                if code not in (0, None, "0"):
                    return False, f"机器人返回错误 (code={code})：{j.get('msg') or j.get('errmsg') or raw[:120]}"
            except Exception:
                pass
            return True, "发送成功"
    except urllib.error.HTTPError as e:
        return False, f"HTTP {e.code}：{e.read().decode('utf-8', 'replace')[:120]}"
    except Exception as e:  # noqa: BLE001
        return False, f"请求失败：{type(e).__name__}"


def test_user_webhook(user_id: int, watchlist: list[str]) -> tuple[dict[str, Any], int]:
    cfg = _load_raw_alert_config(user_id)
    wurl = str(cfg.get("webhook_url") or "").strip()
    if not wurl:
        return {"ok": False, "error": "请先填写并保存飞书 / 企业微信 / 钉钉 Webhook 地址。"}, 400
    ev = evaluate_alerts(watchlist, cfg)
    ok, msg = send_webhook_message(str(cfg.get("webhook_type") or "feishu"), wurl, ev["title"], ev["markdown"])
    if not ok:
        return {"ok": False, "error": f"测试推送失败：{msg}", "preview": ev}, 502
    return {"ok": True, "message": "测试预警已发送到你的机器人！", "preview": ev}, 200
