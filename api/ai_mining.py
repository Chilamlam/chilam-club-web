"""LLM-powered Catalyst Mining & Leader Stock Diffusion engine.

Features:
- Uses MiniMax-M3.1-Flash by default (ultra-fast, low cost); optional MiniMax-M4 for Pro/Admin.
- Cache-first on public news items (100 users clicking same news = 1 LLM call + live market grounding).
- Zero ticker hallucination: LLM extracts structured industries/concepts/keywords, backend grounds them
  against real SW L2 industry signals, rotation concepts, limit-up ladder, RPS, breakouts, and ETFs.
- Built-in tiered daily quota ledger (guest / free / basic / pro / admin).
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import threading
import time
from typing import Any

import requests

from api import services, store
from api.prompts import (
    NEWS_PROMPT_VERSION,
    STOCK_NEWS_DIFFUSION_VERSION,
    STOCK_PROMPT_VERSION,
    build_news_mining_prompt,
    build_stock_diffusion_prompt,
    build_stock_news_diffusion_prompt,
)
from api.resilient_feeds import fetch_batch_quotes, fetch_kline_and_tech, fetch_live_quote
from data_freshness import norm_date
from ladder_themes import attribution_for

CST = timezone(timedelta(hours=8))
_BASE_CACHE = Path(os.environ.get("QP_CACHE_DIR") or (store.ROOT / "quantplay" / ".cache"))
_AI_CACHE_DIR = _BASE_CACHE / "ai_mining_cache"
_QUOTA_DIR = _BASE_CACHE / "ai_quota"
_quota_lock = threading.RLock()
_inflight_meta_lock = threading.Lock()
_inflight_locks: dict[str, threading.Lock] = {}


def _inflight_lock_for(cache_key: str) -> threading.Lock:
    """Per-key singleflight lock so 20 simultaneous clicks on the same news/stock make only 1 LLM call."""
    with _inflight_meta_lock:
        lk = _inflight_locks.get(cache_key)
        if lk is None:
            if len(_inflight_locks) > 256:
                _inflight_locks.clear()
            lk = threading.Lock()
            _inflight_locks[cache_key] = lk
        return lk

TIERS = {
    "guest": {"label": "游客体验", "news_limit": 3, "stock_limit": 2, "models": ["flash"]},
    "free": {"label": "免费账号", "news_limit": 5, "stock_limit": 3, "models": ["flash"]},
    "basic": {"label": "基础会员", "news_limit": 30, "stock_limit": 15, "models": ["flash"]},
    "pro": {"label": "进阶专业版", "news_limit": 100, "stock_limit": 50, "models": ["flash", "pro"]},
    "admin": {"label": "管理员", "news_limit": 999, "stock_limit": 999, "models": ["flash", "pro"]},
}


def _today_str() -> str:
    return datetime.now(CST).strftime("%Y%m%d")


def _tier_for_user(user_profile: dict | None) -> str:
    if not user_profile or not user_profile.get("logged_in"):
        return "guest"
    if user_profile.get("is_admin"):
        return "admin"
    if user_profile.get("is_vip"):
        return "pro" if user_profile.get("vip_tier") == "pro" else "basic"
    return "free"


def _quota_key(user_profile: dict | None, client_ip: str) -> str:
    if user_profile and user_profile.get("logged_in") and user_profile.get("user_id"):
        return f"user:{user_profile['user_id']}"
    h = hashlib.sha256(f"chilam-ai-guest:{client_ip or 'local'}".encode("utf-8")).hexdigest()[:16]
    return f"guest:{h}"


def _read_quota_day(day: str) -> dict:
    p = _QUOTA_DIR / f"{day}.json"
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_quota_day(day: str, data: dict) -> None:
    try:
        _QUOTA_DIR.mkdir(parents=True, exist_ok=True)
        p = _QUOTA_DIR / f"{day}.json"
        tmp = p.with_suffix(f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        tmp.replace(p)
    except OSError:
        pass


def _format_quota_status(day: str, tier: str, rec: dict) -> dict[str, Any]:
    cfg = TIERS[tier]
    return {
        "date": day,
        "tier": tier,
        "tier_label": cfg["label"],
        "news_used": int(rec.get("news", 0)),
        "news_limit": cfg["news_limit"],
        "news_remaining": max(0, cfg["news_limit"] - int(rec.get("news", 0))),
        "stock_used": int(rec.get("stock", 0)),
        "stock_limit": cfg["stock_limit"],
        "stock_remaining": max(0, cfg["stock_limit"] - int(rec.get("stock", 0))),
        "models_allowed": cfg["models"],
    }


def get_quota_status(user_profile: dict | None, client_ip: str) -> dict[str, Any]:
    tier = _tier_for_user(user_profile)
    qkey = _quota_key(user_profile, client_ip)
    day = _today_str()
    with _quota_lock:
        ledger = _read_quota_day(day)
        rec = ledger.get(qkey) or {"news": 0, "stock": 0}
    return _format_quota_status(day, tier, rec)


def _check_quota_available(
    user_profile: dict | None,
    client_ip: str,
    kind: str,
    item_key: str = "",
) -> tuple[bool, bool, dict[str, Any]]:
    """Return (allowed, already_unlocked_today, quota_status) WITHOUT deducting yet."""
    tier = _tier_for_user(user_profile)
    cfg = TIERS[tier]
    limit = cfg["news_limit"] if kind == "news" else cfg["stock_limit"]
    qkey = _quota_key(user_profile, client_ip)
    day = _today_str()
    unlock_field = "unlocked_news" if kind == "news" else "unlocked_stocks"
    with _quota_lock:
        ledger = _read_quota_day(day)
        rec = ledger.get(qkey) or {"news": 0, "stock": 0}
        unlocked = list(rec.get(unlock_field) or [])
        already = bool(item_key and item_key in unlocked)
        used = int(rec.get(kind, 0))
        status = _format_quota_status(day, tier, rec)
    if already:
        return True, True, status
    return (used < limit), False, status


def _commit_quota(
    user_profile: dict | None,
    client_ip: str,
    kind: str,
    item_key: str = "",
) -> dict[str, Any]:
    """Commit 1 quota unit ONLY after a real result succeeds; idempotent per item_key per day."""
    tier = _tier_for_user(user_profile)
    qkey = _quota_key(user_profile, client_ip)
    day = _today_str()
    unlock_field = "unlocked_news" if kind == "news" else "unlocked_stocks"
    with _quota_lock:
        ledger = _read_quota_day(day)
        rec = ledger.get(qkey) or {"news": 0, "stock": 0}
        unlocked = list(rec.get(unlock_field) or [])
        if not (item_key and item_key in unlocked):
            rec[kind] = int(rec.get(kind, 0)) + 1
            if item_key:
                unlocked.append(item_key)
                rec[unlock_field] = unlocked[-100:]
            ledger[qkey] = rec
            _write_quota_day(day, ledger)
        return _format_quota_status(day, tier, rec)


def _consume_quota(user_profile: dict | None, client_ip: str, kind: str) -> tuple[bool, dict[str, Any]]:
    """Legacy wrapper kept for compatibility."""
    allowed, already, status = _check_quota_available(user_profile, client_ip, kind)
    if not allowed:
        return False, status
    if already:
        return True, status
    return True, _commit_quota(user_profile, client_ip, kind)


# ==================== LLM Transport (MiniMax-M3.1-Flash / M4 / DeepSeek) ====================

def _extract_json_object(raw_text: str) -> dict[str, Any]:
    text = str(raw_text or "").strip()
    # Strip <think>...</think> reasoning blocks if present
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL).strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.IGNORECASE).strip()
    try:
        obj = json.loads(text)
        if isinstance(obj, dict):
            return obj
    except ValueError:
        pass
    m = re.search(r"\{.*\}", text, flags=re.DOTALL)
    if m:
        obj = json.loads(m.group(0))
        if isinstance(obj, dict):
            return obj
    raise ValueError("模型未返回合法 JSON")


def _call_llm(system_prompt: str, user_prompt: str, model_tier: str = "flash") -> tuple[dict[str, Any], dict[str, Any]]:
    """Call MiniMax-M3.1-Flash (default) or MiniMax-M4 (pro), falling back to DeepSeek if configured."""
    mm_key = (os.environ.get("MINIMAX_API_KEY") or "").strip()
    mm_base = (os.environ.get("MINIMAX_API_BASE") or "https://api.minimax.cn/v1").rstrip("/")
    ds_key = (os.environ.get("DEEPSEEK_API_KEY") or "").strip()

    if mm_key:
        model = "MiniMax-M4" if model_tier == "pro" else "MiniMax-M3.1-Flash"
        endpoint = f"{mm_base}/chat/completions"
        payload: dict[str, Any] = {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "response_format": {"type": "json_object"},
        }
        if model == "MiniMax-M4":
            payload.update(reasoning_effort="medium", max_completion_tokens=8192)
        else:
            # MiniMax-M3.1-Flash defaults to max reasoning effort if omitted; bound it to low for 3-5s fast JSON!
            payload.update(reasoning_effort="low", temperature=0.2, max_completion_tokens=4096)

        t0 = time.monotonic()
        resp = requests.post(
            endpoint,
            headers={"Authorization": f"Bearer {mm_key}", "Content-Type": "application/json"},
            json=payload,
            timeout=(8, 45),
        )
        if resp.status_code != 200:
            raise RuntimeError(f"MiniMax HTTP {resp.status_code}")
        body = resp.json()
        content = (((body.get("choices") or [{}])[0]).get("message") or {}).get("content") or ""
        parsed = _extract_json_object(content)
        return parsed, {
            "provider": "minimax",
            "model": model,
            "seconds": round(time.monotonic() - t0, 2),
            "usage": body.get("usage") or {},
        }

    if ds_key:
        t0 = time.monotonic()
        resp = requests.post(
            "https://api.deepseek.com/chat/completions",
            headers={"Authorization": f"Bearer {ds_key}", "Content-Type": "application/json"},
            json={
                "model": "deepseek-chat",
                "messages": [
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt},
                ],
                "response_format": {"type": "json_object"},
                "temperature": 0.2,
                "max_tokens": 2048,
            },
            timeout=(8, 45),
        )
        if resp.status_code != 200:
            raise RuntimeError(f"DeepSeek HTTP {resp.status_code}")
        body = resp.json()
        content = (((body.get("choices") or [{}])[0]).get("message") or {}).get("content") or ""
        parsed = _extract_json_object(content)
        return parsed, {
            "provider": "deepseek",
            "model": "deepseek-chat",
            "seconds": round(time.monotonic() - t0, 2),
            "usage": body.get("usage") or {},
        }

    raise RuntimeError("NO_LLM_KEY")


def _local_news_fallback(title: str, content: str, sw_industries: list[str], hot_concepts: list[str]) -> tuple[dict, dict]:
    """Deterministic local fallback when offline / no API key (for local tests & graceful degradation)."""
    text = f"{title} {content}"
    matched_ind = [ind for ind in sw_industries if ind.replace("Ⅱ", "").replace("Ⅲ", "") in text][:3]
    matched_con = [c for c in hot_concepts if c.replace("概念", "") in text][:4]
    tokens = [w for w in re.findall(r"[\u4e00-\u9fa5A-Za-z0-9]{2,6}", title) if w not in {"公司", "市场", "今日", "未来", "显示", "宣布", "发布"}][:5]
    return {
        "catalyst_grade": "B级常规脉冲",
        "grade_reason": "本地离线关键词匹配预览（生产环境由 MiniMax-M3.1-Flash 深度拆解）",
        "direction": "中性分化",
        "core_logic": f"围绕「{title[:60]}」检索站内关联行业、概念及强势标的，核对盘面是否已提前反应。",
        "value_chain": [{"stage": "核心关联环节", "desc": "基于标题关键词检索直接受益方向", "keywords": tokens[:3]}],
        "sw_industries": matched_ind,
        "concepts": matched_con or tokens[:2],
        "etf_keywords": tokens[:2],
        "stock_keywords": tokens[:4],
        "falsification": ["若次日相关板块无量高开回落或龙头炸板，说明资金承接不及预期。"],
        "watch_focus": "核对关联行业在象限图的位置及高标/强势股今日实时承接。",
    }, {"provider": "local", "model": "local-fallback", "seconds": 0.01, "usage": {}}


# ==================== Cache Helpers ====================

def _read_ai_cache(cache_key: str, max_age_sec: int = 86400) -> dict | None:
    p = _AI_CACHE_DIR / f"{cache_key}.json"
    try:
        st = p.stat()
        if time.time() - st.st_mtime > max_age_sec:
            return None
        d = json.loads(p.read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else None
    except (OSError, ValueError):
        return None


def _write_ai_cache(cache_key: str, data: dict) -> None:
    try:
        _AI_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        p = _AI_CACHE_DIR / f"{cache_key}.json"
        tmp = p.with_suffix(f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        tmp.replace(p)
    except OSError:
        pass


# ==================== Real-Time Market Grounding Engine ====================

def _clean_kw(kw: str) -> str:
    return str(kw or "").strip().replace("Ⅱ", "").replace("Ⅲ", "").replace("概念", "")


def ground_catalyst_to_market(extraction: dict[str, Any]) -> dict[str, Any]:
    """Anchor LLM-extracted industries/concepts/keywords to REAL live market data."""
    ind_sig = store.load_json("data/industry_signal/signal.json", {})
    rotation = store.load_json("data/sector_rotation/analysis.json", {})
    ladder = store.load_json("data/limit_ladder.json", {})
    themes_payload = store.load_json("data/limit_themes.json", {})
    df_strong = store.load_csv("data/strong_stocks.csv")
    df_brk = store.load_csv("data/breakout_stocks.csv")
    df_etf = store.load_csv("data/strong_etfs.csv")
    live_snap = services.live_mod.read_file("market-live.json")

    ladder_date = norm_date(ladder.get("date"))
    live_relay, live_map = services._build_live_relay_summary(ladder.get("stocks") or [], ladder_date, live_snap)
    has_live = bool(live_relay or (live_snap and live_snap.get("stocks")))

    sw_targets = [str(x).strip() for x in (extraction.get("sw_industries") or []) if str(x).strip()]
    con_targets = [str(x).strip() for x in (extraction.get("concepts") or []) if str(x).strip()]
    etf_kws = [_clean_kw(x) for x in (extraction.get("etf_keywords") or []) if _clean_kw(x)]
    stock_kws = [_clean_kw(x) for x in (extraction.get("stock_keywords") or []) if _clean_kw(x)]
    all_kws = list(dict.fromkeys([_clean_kw(x) for x in sw_targets + con_targets + stock_kws + etf_kws if len(_clean_kw(x)) >= 2]))

    def matches_any(text: str, kws: list[str]) -> bool:
        t = str(text or "").casefold()
        return any(k.casefold() in t for k in kws if len(k) >= 2)

    # 1. Ground to SW L2 Industry Quadrant Map (124 industries)
    thresholds = ind_sig.get("thresholds") or {"mv_pct_max": 30.0, "amt_pct_min": 80.0}
    mv_max = float(thresholds.get("mv_pct_max", 30.0))
    amt_min = float(thresholds.get("amt_pct_min", 80.0))
    matched_industries = []
    for r in ind_sig.get("rows") or ind_sig.get("industries") or []:
        name = str(r.get("name") or "")
        l1 = str(r.get("l1_name") or "")
        clean_n = _clean_kw(name)
        exact = name in sw_targets or any(clean_n == _clean_kw(t) for t in sw_targets)
        fuzzy = not exact and (matches_any(name, sw_targets + stock_kws) or matches_any(l1, sw_targets))
        if exact or fuzzy:
            mv_p = store.round_num(r.get("mv_pct"), 1)
            amt_p = store.round_num(r.get("amt_pct"), 1)
            is_hit = bool(mv_p is not None and amt_p is not None and mv_p < mv_max and amt_p > amt_min)
            matched_industries.append({
                "code": str(r.get("code") or ""),
                "name": name,
                "l1_name": l1,
                "mv_pct": mv_p,
                "amt_pct": amt_p,
                "pct_chg": store.round_num(r.get("pct_chg"), 2),
                "amount_yi": store.round_num(r.get("amount_yi"), 2),
                "is_hit": is_hit,
                "exact": exact,
            })
    matched_industries.sort(key=lambda x: (not x["exact"], not x["is_hit"], -(x["amt_pct"] or 0)))
    matched_industries = matched_industries[:6]

    # 2. Ground to 10-day Concept Rotation Top10
    matched_concepts = []
    for r in rotation.get("top") or []:
        cname = str(r.get("name") or "")
        if matches_any(cname, con_targets + all_kws):
            matched_concepts.append({
                "rank": int(r.get("rank") or 0),
                "name": cname,
                "pct_chg": store.round_num(r.get("pct_chg"), 2),
                "pct_5d": store.round_num(r.get("pct_5d"), 2),
                "pct_10d": store.round_num(r.get("pct_10d"), 2),
                "streak": int(r.get("streak") or 1),
            })

    # 3. Ground to Limit-Up Ladder Stocks (with live intraday move & promotion badge!)
    ladder_matches = []
    for row in ladder.get("stocks") or []:
        code = store.norm_symbol(row.get("code", ""))
        lt = int(row.get("limit_times") or 1)
        attr = attribution_for(code, ladder_date, themes_payload)
        blob = f"{row.get('name','')} {row.get('industry','')} {(attr or {}).get('theme','')} {(attr or {}).get('reason','')} {row.get('reason','')}"
        if matches_any(blob, all_kws):
            live_info = services._live_relay_tag(lt, live_map.get(code)) if has_live else {}
            ladder_matches.append({
                "code": code,
                "name": str(row.get("name") or ""),
                "industry": str(row.get("industry") or ""),
                "limit_times": lt,
                "theme": (attr or {}).get("theme") or str(row.get("industry") or ""),
                "reason": (attr or {}).get("reason") or str(row.get("reason") or ""),
                **live_info,
            })
    ladder_matches.sort(key=lambda x: (-x["limit_times"], -(x.get("live_pct") if x.get("live_pct") is not None else -999)))
    ladder_matches = ladder_matches[:10]

    # 4. Ground to RPS Strong & Breakout Stocks
    trend_matches = []
    seen_codes: set[str] = set()
    if not df_strong.empty:
        for r in df_strong.sort_values("RPS_50", ascending=False).itertuples(index=False):
            code = store.norm_symbol(getattr(r, "ts_code", ""))
            ind = str(getattr(r, "细分行业", ""))
            name = str(getattr(r, "name", ""))
            if matches_any(f"{name} {ind}", all_kws):
                seen_codes.add(code)
                lf = services._live_quote_fields(code, live_map) if has_live else {}
                trend_matches.append({
                    "code": code,
                    "name": name,
                    "industry": ind,
                    "source": "RPS强势",
                    "rps50": store.round_num(getattr(r, "RPS_50", None), 1),
                    "price": store.round_num(getattr(r, "price_now", None), 2),
                    **lf,
                })
                if len(trend_matches) >= 8:
                    break
    if not df_brk.empty and len(trend_matches) < 12:
        for r in df_brk.sort_values("pct_chg", ascending=False).itertuples(index=False):
            code = store.norm_symbol(getattr(r, "ts_code", ""))
            if code in seen_codes:
                continue
            ind = str(getattr(r, "industry", ""))
            name = str(getattr(r, "name", ""))
            if matches_any(f"{name} {ind}", all_kws):
                seen_codes.add(code)
                lf = services._live_quote_fields(code, live_map) if has_live else {}
                trend_matches.append({
                    "code": code,
                    "name": name,
                    "industry": ind,
                    "source": str(getattr(r, "level", "")).replace("🔥", "").strip() or "阶段新高",
                    "rps50": None,
                    "price": store.round_num(getattr(r, "close", None), 2),
                    **lf,
                })
                if len(trend_matches) >= 12:
                    break

    # 5. Ground to Strong ETFs (plus live batch quote!)
    etf_matches = []
    if not df_etf.empty:
        etf_search_kws = etf_kws or all_kws
        cand_rows = []
        for r in df_etf.sort_values("RPS_50", ascending=False).itertuples(index=False):
            name = str(getattr(r, "name", ""))
            if matches_any(name, etf_search_kws):
                cand_rows.append(r)
                if len(cand_rows) >= 6:
                    break
        if cand_rows:
            etf_live = fetch_batch_quotes([store.norm_symbol(getattr(r, "ts_code", "")) for r in cand_rows]) if has_live else {}
            for r in cand_rows:
                code = store.norm_symbol(getattr(r, "ts_code", ""))
                lf = services._live_quote_fields(code, live_map, etf_live) if has_live else {}
                etf_matches.append({
                    "code": code,
                    "name": str(getattr(r, "name", "")),
                    "rps50": store.round_num(getattr(r, "RPS_50", None), 1),
                    "price": store.round_num(getattr(r, "price_now", None), 3),
                    **lf,
                })

    # 6. Fallback universe active stocks if ladder + trend have < 4 matches
    universe_matches = []
    if len(ladder_matches) + len(trend_matches) < 4:
        stocks, _ = store.get_indexes()
        used = {m["code"] for m in ladder_matches} | seen_codes
        cands = []
        for s in stocks:
            if s["code"] in used or s["kind"] != "stock":
                continue
            if matches_any(f"{s['name']} {s['industry']}", all_kws):
                lr = live_map.get(s["code"]) if has_live else None
                amt = store.round_num((lr or {}).get("amount_yi"), 2) or (store.round_num(s.get("amount"), 2) or 0)
                cands.append((amt, s, lr))
        cands.sort(key=lambda x: -x[0])
        for _, s, lr in cands[:6]:
            lf = services._live_quote_fields(s["code"], live_map) if has_live else {}
            universe_matches.append({
                "code": s["code"],
                "name": s["name"],
                "industry": s["industry"],
                "price": s["close"],
                **lf,
            })

    # 7. Price-vs-News Attribution Verdict ("价格是否已经领先于消息？")
    max_board = max((m["limit_times"] for m in ladder_matches), default=0)
    has_low_hit = any(ind["is_hit"] for ind in matched_industries)
    in_top10_rot = len(matched_concepts) > 0
    avg_ind_mv = (sum(i["mv_pct"] for i in matched_industries if i["mv_pct"] is not None) / max(1, sum(1 for i in matched_industries if i["mv_pct"] is not None))) if matched_industries else None

    if in_top10_rot or max_board >= 3:
        pvn_status = "price_led_high"
        pvn_label = "价格已领先消息 · 高位后置印证"
        pvn_tone = "warn"
        pvn_detail = (
            f"盘面早已提前走强（{'已入 10 日概念 Top10' if in_top10_rot else ''}"
            f"{'、' if in_top10_rot and max_board >= 3 else ''}"
            f"{f'已有 {max_board} 连板高标' if max_board >= 3 else ''}），"
            "当前消息更多属于后置印证催化，需警惕高标兑现，重点观察承接与低位补涨。"
        )
    elif has_low_hit or len(ladder_matches) >= 1 or len(trend_matches) >= 2:
        pvn_status = "early_resonance"
        pvn_label = "低位启动 / 盘面共振"
        pvn_tone = "hot"
        pvn_detail = (
            f"对应方向在站内已有{'低市值高热行业命中、' if has_low_hit else ''}"
            f"{len(ladder_matches)} 只涨停与 {len(trend_matches)} 只强势/突破股响应，"
            f"{f'行业平均市值分位 {avg_ind_mv:.0f}%，' if avg_ind_mv is not None else ''}"
            "消息与资金呈现共振迹象，适合跟踪前排延续性。"
        )
    else:
        pvn_status = "news_led_quiet"
        pvn_label = "消息先于价格 · 盘面暂未充分响应"
        pvn_tone = "accent"
        pvn_detail = "当前站内强势池与连板梯队尚未集中出现该方向标的，属于纯消息先发阶段，建议结合次日竞价与成交放量验证资金是否认可。"

    return {
        "price_vs_news": {
            "status": pvn_status,
            "label": pvn_label,
            "tone": pvn_tone,
            "detail": pvn_detail,
        },
        "matched_industries": matched_industries,
        "matched_concepts": matched_concepts,
        "ladder_matches": ladder_matches,
        "trend_matches": trend_matches,
        "etf_matches": etf_matches,
        "universe_matches": universe_matches,
        "highlight_industry_codes": [i["code"] for i in matched_industries],
        "has_live": has_live,
    }


# ==================== Public Service Functions ====================

def mine_news_catalyst(
    *,
    news_id: str = "",
    title: str = "",
    content: str = "",
    publish_time: str = "",
    model_tier: str = "flash",
    user_profile: dict | None = None,
    client_ip: str = "",
) -> tuple[dict[str, Any], int]:
    title = str(title or "").strip()
    content = str(content or "").strip()
    if len(title) < 4 and len(content) < 6:
        return {"ok": False, "error": "请提供至少 4 个字的新闻标题或公告内容。"}, 400
    if not title:
        title = content[:60]

    tier = _tier_for_user(user_profile)
    if model_tier == "pro" and "pro" not in TIERS[tier]["models"]:
        model_tier = "flash"

    # Cache key based on news_id or content hash + prompt version + model tier
    dedup_raw = f"{NEWS_PROMPT_VERSION}:{model_tier}:{news_id or hashlib.sha256((title + '|' + content).encode('utf-8')).hexdigest()[:20]}"
    cache_key = "news_" + hashlib.sha256(dedup_raw.encode("utf-8")).hexdigest()[:24]

    allowed, already_unlocked, quota = _check_quota_available(user_profile, client_ip, "news", item_key=cache_key)
    if not allowed:
        return {
            "ok": False,
            "code": "QUOTA_EXCEEDED",
            "error": f"今日「{quota['tier_label']}」快讯挖掘额度（{quota['news_limit']} 次）已用完，登录或升级会员可获得更多每日额度。",
            "quota": quota,
        }, 429

    cache_hit = False
    used_real_llm = False
    with _inflight_lock_for(cache_key):
        cached = _read_ai_cache(cache_key, max_age_sec=86400)
        if cached and cached.get("extraction"):
            extraction = cached["extraction"]
            llm_meta = {**(cached.get("llm_meta") or {}), "cache_hit": True}
            cache_hit = True
            used_real_llm = True
        else:
            ind_sig = store.load_json("data/industry_signal/signal.json", {})
            rotation = store.load_json("data/sector_rotation/analysis.json", {})
            sw_names = [str(r.get("name")) for r in (ind_sig.get("rows") or ind_sig.get("industries") or []) if r.get("name")]
            hot_concepts = [str(r.get("name")) for r in (rotation.get("top") or []) if r.get("name")]
            cockpit_themes = [t["theme"] for t in (services.get_cockpit().get("short_term", {}).get("hot_limit_themes") or [])]

            sys_p, usr_p = build_news_mining_prompt(
                title=title,
                content=content,
                publish_time=publish_time,
                sw_industries=sw_names,
                hot_concepts=hot_concepts,
                hot_themes=cockpit_themes,
            )
            try:
                extraction, llm_meta = _call_llm(sys_p, usr_p, model_tier=model_tier)
                llm_meta["cache_hit"] = False
                used_real_llm = True
                _write_ai_cache(cache_key, {"extraction": extraction, "llm_meta": llm_meta})
            except Exception:
                extraction, llm_meta = _local_news_fallback(title, content, sw_names, hot_concepts)
                llm_meta["cache_hit"] = False

    quota_charged = False
    if used_real_llm and not already_unlocked:
        quota = _commit_quota(user_profile, client_ip, "news", item_key=cache_key)
        quota_charged = True

    # ALWAYS run live market grounding dynamically so prices & heat are fresh!
    grounded = ground_catalyst_to_market(extraction)

    return store.sanitize({
        "ok": True,
        "news": {"id": news_id, "title": title, "time": publish_time},
        "extraction": extraction,
        "grounded": grounded,
        "llm": llm_meta,
        "cache_hit": cache_hit,
        "quota_charged": quota_charged,
        "quota": quota,
        "disclaimer": "AI 催化拆解与盘面关联基于公开快讯与站内统计快照，仅供研究参考，不构成投资建议。",
    }), 200


def _search_related_fast_clips(stock_name: str, title: str, limit: int = 6) -> list[str]:
    """Pull up to `limit` related snippets from local 7-day fast news archive to enrich LLM context."""
    try:
        from api import industry_drill
        archive = industry_drill.load_7d_fast_archive()
    except Exception:
        archive = []
    if not archive:
        return []
    # Extract 2+ char Chinese/alphanumeric tokens from title + stock_name
    tokens = [t for t in re.findall(r"[\u4e00-\u9fff]{2,}|[A-Za-z0-9]{2,}", f"{stock_name} {title}") if len(t) >= 2]
    scored: list[tuple[int, str]] = []
    seen: set[str] = set()
    for item in archive:
        t_str = str(item.get("title") or "").strip()
        if not t_str or t_str in seen:
            continue
        score = sum(2 if tok == stock_name else 1 for tok in tokens if tok in t_str)
        if score >= 2 or (stock_name and len(stock_name) >= 2 and stock_name in t_str):
            seen.add(t_str)
            tm = str(item.get("time") or "")
            scored.append((score, f"[{tm}] {t_str}" if tm else t_str))
    scored.sort(key=lambda x: -x[0])
    return [s[1] for s in scored[:limit]]


def _local_stock_news_fallback(
    stock_name: str,
    industry: str,
    title: str,
    content: str,
    sw_names: list[str],
    hot_concepts: list[str],
) -> tuple[dict[str, Any], dict[str, Any]]:
    base_ext, base_meta = _local_news_fallback(title, f"{stock_name} {industry} {content}", sw_names, hot_concepts)
    return {
        **base_ext,
        "event_deep_dive": f"围绕「{title}」，当前未接入在线大模型，已基于本地关键词规则完成事件归纳与盘面接地匹配。",
        "stock_connection": f"「{stock_name}」（{industry or '相关板块'}）与该事件关键词直接关联，建议结合下方站内真实同题材标的核对资金承接。",
        "domestic_diffusion": [
            {
                "tier": "一阶核心受益",
                "angle": industry or "同板块核心",
                "logic": f"关注与「{stock_name}」同行业/同概念的站内涨停与强势标的联动情况",
                "keywords": base_ext.get("stock_keywords") or [stock_name],
            }
        ],
        "overseas_mapping": {
            "overseas_benchmark": "本地离线降级模式暂不生成海外映射，配置 MiniMax/DeepSeek API Key 后自动输出国内外对照。",
            "overseas_leaders": [],
            "transmission_note": "请核对对应美股/港股核心映射标的隔夜表现与 A 股次日竞价反馈。",
        },
    }, base_meta


def mine_stock_news_diffusion(
    *,
    symbol: str,
    stock_name: str = "",
    news_id: str = "",
    title: str = "",
    content: str = "",
    publish_time: str = "",
    model_tier: str = "flash",
    user_profile: dict | None = None,
    client_ip: str = "",
) -> tuple[dict[str, Any], int]:
    """Deep stock-news diffusion mining: event breakdown + domestic diffusion + overseas mapping + live market grounding."""
    code = store.norm_symbol(symbol)
    title = str(title or "").strip()
    content = str(content or "").strip()
    if len(title) < 2 and len(content) < 4:
        return {"ok": False, "error": "请提供至少 2 个字的新闻标题或发酵事件描述。"}, 400
    if not title:
        title = content[:60]

    stocks, hits = store.get_indexes()
    local_info = next((s for s in stocks if s["code"] == code), None)
    disp_name = str(stock_name or (local_info["name"] if local_info else "") or code).strip()
    industry = str((local_info["industry"] if local_info else "") or "").strip()
    hit_info = hits.get(code) or {}
    themes_parts: list[str] = []
    if hit_info.get("limit_times"):
        themes_parts.append(f"近期{hit_info['limit_times']}连板")
    for b in (hit_info.get("badges") or [])[:4]:
        if isinstance(b, dict) and b.get("label"):
            themes_parts.append(str(b["label"]))
    themes_hint = " · ".join(themes_parts)

    tier = _tier_for_user(user_profile)
    if model_tier == "pro" and "pro" not in TIERS[tier]["models"]:
        model_tier = "flash"

    dedup_raw = (
        f"{STOCK_NEWS_DIFFUSION_VERSION}:{model_tier}:{code}:"
        f"{news_id or hashlib.sha256((title + '|' + content).encode('utf-8')).hexdigest()[:20]}"
    )
    cache_key = "stknews_" + hashlib.sha256(dedup_raw.encode("utf-8")).hexdigest()[:24]

    allowed, already_unlocked, quota = _check_quota_available(user_profile, client_ip, "news", item_key=cache_key)
    if not allowed:
        return {
            "ok": False,
            "code": "QUOTA_EXCEEDED",
            "error": f"今日「{quota['tier_label']}」快讯挖掘额度（{quota['news_limit']} 次）已用完，登录或升级会员可获得更多每日额度。",
            "quota": quota,
        }, 429

    cache_hit = False
    used_real_llm = False
    with _inflight_lock_for(cache_key):
        cached = _read_ai_cache(cache_key, max_age_sec=86400)
        if cached and cached.get("extraction"):
            extraction = cached["extraction"]
            llm_meta = {**(cached.get("llm_meta") or {}), "cache_hit": True}
            cache_hit = True
            used_real_llm = True
        else:
            ind_sig = store.load_json("data/industry_signal/signal.json", {})
            rotation = store.load_json("data/sector_rotation/analysis.json", {})
            sw_names = [str(r.get("name")) for r in (ind_sig.get("rows") or ind_sig.get("industries") or []) if r.get("name")]
            hot_concepts = [str(r.get("name")) for r in (rotation.get("top") or []) if r.get("name")]
            cockpit_themes = [t["theme"] for t in (services.get_cockpit().get("short_term", {}).get("hot_limit_themes") or [])]
            related_clips = _search_related_fast_clips(disp_name, title, limit=6)

            sys_p, usr_p = build_stock_news_diffusion_prompt(
                stock_code=code,
                stock_name=disp_name,
                industry=industry,
                themes_hint=themes_hint,
                title=title,
                content=content,
                publish_time=publish_time,
                related_clips=related_clips,
                sw_industries=sw_names,
                hot_concepts=hot_concepts,
                hot_themes=cockpit_themes,
            )
            try:
                extraction, llm_meta = _call_llm(sys_p, usr_p, model_tier=model_tier)
                llm_meta["cache_hit"] = False
                used_real_llm = True
                _write_ai_cache(cache_key, {"extraction": extraction, "llm_meta": llm_meta})
            except Exception:
                extraction, llm_meta = _local_stock_news_fallback(disp_name, industry, title, content, sw_names, hot_concepts)
                llm_meta["cache_hit"] = False

    quota_charged = False
    if used_real_llm and not already_unlocked:
        quota = _commit_quota(user_profile, client_ip, "news", item_key=cache_key)
        quota_charged = True

    grounded = ground_catalyst_to_market(extraction)

    return store.sanitize({
        "ok": True,
        "stock": {"code": code, "name": disp_name, "industry": industry},
        "news": {"id": news_id, "title": title, "time": publish_time},
        "extraction": extraction,
        "grounded": grounded,
        "llm": llm_meta,
        "cache_hit": cache_hit,
        "quota_charged": quota_charged,
        "quota": quota,
        "disclaimer": "AI 新闻扩散与国内外映射基于公开信息与站内真实行情快照，仅供复盘研究参考，不构成投资建议。",
    }), 200


def _stock_cache_key(code: str, model_tier: str = "flash") -> str:
    return "stock_" + hashlib.sha256(f"{STOCK_PROMPT_VERSION}:{model_tier}:{code}:{_today_str()}".encode("utf-8")).hexdigest()[:24]


def _build_stock_peers(code: str, industry: str, stocks: list[dict], hits: dict, live_map: dict) -> list[dict]:
    peers = []
    for s in stocks:
        if s["code"] == code or s["kind"] != "stock":
            continue
        if industry and s["industry"] == industry:
            h_p = hits.get(s["code"]) or {}
            lr = live_map.get(s["code"]) or {}
            score = (10 if h_p.get("limit_times") else 0) + (5 if h_p.get("rps50") else 0) + (lr.get("pct_chg") or 0) * 0.2
            peers.append((score, {
                "code": s["code"],
                "name": s["name"],
                "industry": s["industry"],
                "live_pct": store.round_num(lr.get("pct_chg"), 2),
                "limit_times": h_p.get("limit_times"),
                "rps50": h_p.get("rps50"),
                "badges": [b["label"] for b in (h_p.get("badges") or [])[:2]],
            }))
    peers.sort(key=lambda x: -x[0])
    return [p[1] for p in peers[:12]]


def get_cached_stock_diffusion(
    *,
    symbol: str,
    model_tier: str = "flash",
    user_profile: dict | None = None,
    client_ip: str = "",
) -> dict[str, Any]:
    """Free read-only check: return today's cached AI stock analysis if already generated (zero quota)."""
    code = store.norm_symbol(symbol)
    if not code:
        return {"ok": True, "cached": False}
    cache_key = _stock_cache_key(code, model_tier=model_tier)
    cached = _read_ai_cache(cache_key, max_age_sec=21600)
    if not cached or not cached.get("analysis"):
        return {"ok": True, "cached": False, "code": code}
    stocks, hits = store.get_indexes()
    local_info = next((s for s in stocks if s["code"] == code), None)
    industry = (local_info["industry"] if local_info else "")
    _, _, live_map = services._live_stock_map(services.live_mod.read_file("market-live.json"))
    peer_list = _build_stock_peers(code, industry, stocks, hits, live_map)
    return store.sanitize({
        "ok": True,
        "cached": True,
        "code": code,
        "name": cached.get("name") or (local_info["name"] if local_info else code),
        "industry": cached.get("industry") or industry,
        "analysis": cached["analysis"],
        "peers": peer_list[:8],
        "llm": {**(cached.get("llm_meta") or {}), "cache_hit": True},
        "quota_charged": False,
        "quota": get_quota_status(user_profile, client_ip),
        "disclaimer": "AI 个股拆解仅基于公开盘面与技术结构事实，不构成买卖建议。",
    })


def mine_stock_diffusion(
    *,
    symbol: str,
    model_tier: str = "flash",
    user_profile: dict | None = None,
    client_ip: str = "",
) -> tuple[dict[str, Any], int]:
    code = store.norm_symbol(symbol)
    if not code:
        return {"ok": False, "error": "请输入有效的股票代码。"}, 400

    tier = _tier_for_user(user_profile)
    if model_tier == "pro" and "pro" not in TIERS[tier]["models"]:
        model_tier = "flash"

    cache_key = _stock_cache_key(code, model_tier=model_tier)
    allowed, already_unlocked, quota = _check_quota_available(user_profile, client_ip, "stock", item_key=cache_key)
    if not allowed:
        return {
            "ok": False,
            "code": "QUOTA_EXCEEDED",
            "error": f"今日「{quota['tier_label']}」龙头深度拆解额度（{quota['stock_limit']} 次）已用完，登录或升级会员可解锁更多次数。",
            "quota": quota,
        }, 429

    # Assemble fast grounded stock context (reuse in-memory live_map first!)
    stocks, hits = store.get_indexes()
    local_info = next((s for s in stocks if s["code"] == code), None)
    hit = hits.get(code) or {}
    _, _, live_map = services._live_stock_map(services.live_mod.read_file("market-live.json"))
    lr_self = live_map.get(code)
    stock_name = (lr_self.get("name") if lr_self else None) or (local_info["name"] if local_info else code)
    industry = (local_info["industry"] if local_info else "")
    peer_list = _build_stock_peers(code, industry, stocks, hits, live_map)

    # Cache-first with per-key singleflight lock: 20 simultaneous clicks on same stock = 1 LLM call!
    used_real_llm = False
    with _inflight_lock_for(cache_key):
        cached = _read_ai_cache(cache_key, max_age_sec=21600)
        if cached and cached.get("analysis"):
            analysis = cached["analysis"]
            llm_meta = {**(cached.get("llm_meta") or {}), "cache_hit": True}
            used_real_llm = True
        else:
            live_q = {"status": "ok", **lr_self} if lr_self else fetch_live_quote(code)
            kline = fetch_kline_and_tech(code, period="day", count=140, with_tech=True)
            tech = kline.get("tech") or {}
            if live_q.get("name"):
                stock_name = str(live_q["name"])

            stock_context = {
                "code": code,
                "name": stock_name,
                "industry": industry,
                "live_quote": {
                    "price": live_q.get("price") if live_q.get("status") == "ok" else (local_info["close"] if local_info else None),
                    "pct_chg": live_q.get("pct_chg") if live_q.get("status") == "ok" else None,
                    "amount_yi": live_q.get("amount_yi"),
                    "turnover": live_q.get("turnover") or live_q.get("turnover_rate"),
                    "pe_ttm": live_q.get("pe_ttm"),
                    "circ_mv_yi": live_q.get("circ_mv_yi"),
                },
                "site_hits": {
                    "badges": [b["label"] for b in (hit.get("badges") or [])],
                    "limit_times": hit.get("limit_times"),
                    "rps50": hit.get("rps50"),
                    "themes": hit.get("themes") or [],
                    "reasons": hit.get("reasons") or [],
                },
                "tech_structure": {
                    "chan": tech.get("chan_status") or "",
                    "dinapoli": tech.get("dinapoli_summary") or "",
                    "levels": (tech.get("levels") or [])[:6],
                },
            }
            sys_p, usr_p = build_stock_diffusion_prompt(stock_context=stock_context, peers=peer_list)
            try:
                analysis, llm_meta = _call_llm(sys_p, usr_p, model_tier=model_tier)
                llm_meta["cache_hit"] = False
                used_real_llm = True
                _write_ai_cache(cache_key, {
                    "name": stock_name,
                    "industry": industry,
                    "analysis": analysis,
                    "llm_meta": llm_meta,
                })
            except Exception:
                analysis = {
                    "role_tag": "核心高标/辨识度" if (hit.get("limit_times") or 0) >= 3 else "趋势中军" if hit.get("rps50") else "低位潜伏观察",
                    "role_reason": f"{stock_name}（{industry or 'A股'}）基于当前站内真实快照生成的离线结构摘要（模型暂不可用，未消耗本次额度）。",
                    "price_structure": tech.get("chan_status") or "请结合 K 线中枢与关键均线核对强弱。",
                    "diffusion_clues": [{"angle": "同行业活跃对照", "logic": f"对照 {industry or '同板块'} 其余活跃标的观察梯队联动", "peer_names": [p["name"] for p in peer_list[:3]]}],
                    "key_levels": {"support": "参考近20日均线与中枢下沿", "resistance": "参考前高与帝纳波利目标位", "invalidation": "放量跌破关键支撑或同题材高标集体退潮"},
                    "risks": ["请结合盘中量能与板块整体承接判断，警惕高位分歧。"],
                    "next_check": "观察下一交易日竞价强弱及同行业跟风标的反馈。",
                }
                llm_meta = {"provider": "local", "model": "local-fallback", "seconds": 0.01, "cache_hit": False}

    quota_charged = False
    if used_real_llm and not already_unlocked:
        quota = _commit_quota(user_profile, client_ip, "stock", item_key=cache_key)
        quota_charged = True

    return store.sanitize({
        "ok": True,
        "code": code,
        "name": stock_name,
        "industry": industry,
        "analysis": analysis,
        "peers": peer_list[:8],
        "llm": llm_meta,
        "quota_charged": quota_charged,
        "quota": quota,
        "disclaimer": "AI 个股拆解仅基于公开盘面与技术结构事实，不构成买卖建议。",
    }), 200
