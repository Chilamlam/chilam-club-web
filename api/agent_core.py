"""Agent-Native stock review & quant research service layer for Chilam Club.

Provides 6 high-signal, token-efficient, Point-in-Time tools built on top of
Chilam Club's existing structured archives, exchange abnormal-rule engine,
strategy playbooks, and neutral-language guardrails:

1. get_market_regime      - Market weather fingerprint (4-dim relay temp, breadth, volume, flows)
2. get_theme_and_pools    - Point-in-Time THS theme attribution, limit-up ladder & 6 strategy pools
3. calc_abnormal_boundary - Exact A-share ordinary/severe abnormal price boundaries & diffusion
4. get_stock_dossier      - Compact holographic stock pack (tech, themes, archive trail, bond, abnormal)
5. run_pool_event_study   - Regime-conditioned event study backtest with mandatory anti-bias audit
6. get_methodology_and_lint - 181 methodology / playbook lookup + research note discipline linter
"""
from __future__ import annotations

from functools import lru_cache
import json
import math
from pathlib import Path
import re
from typing import Any

import numpy as np
import pandas as pd

import abnormal_scanner
import abnormal_windows as aw
from api import industry_drill, services, store
from api.store import ROOT, load_csv, load_json, norm_symbol, round_num, sanitize
from data_freshness import norm_date
from ladder_themes import attribution_for, source_status_text
import review_language
import strategy_playbooks as playbooks

DISCLAIMER = "基于公开盘面统计与站内归档事实，仅作研究、复盘与假设检验参考，不构成投资建议或收益承诺。"

STANDARD_POOL_KEYS = (
    "pool_10am_first",
    "pool_2b_pk",
    "pool_ice_rebound",
    "pool_ma6_pullback",
    "pool_rubbing_breakout",
    "pool_trend_catchup",
)
SCORECARD_STRATEGIES = ("rps", "breakout", "etf")

# Discipline & anti-hallucination rules for Agent-authored research notes
_BANNED_PHRASE_RULES: list[tuple[re.Pattern[str], str, str]] = [
    (re.compile(r"主力(?:洗盘|吸筹|出货|意图|护盘|拉升|建仓|做多)"), "主观资金意图臆测", "改用可核对的量价、换手、封单或龙虎榜席位事实"),
    (re.compile(r"(?:必然|一定|肯定|稳赚|必涨|稳赢|极高概率|极易弱转强|高潮次日必)"), "确定性/收益承诺表述", "改为历史条件统计或待次日核对的观察假设"),
    (re.compile(r"(?:强烈推荐|建议买入|直接满仓|梭哈|抄底买入|闭眼买|目标价\s*\d)"), "直接买卖指令或目标价", "改为触发条件、观察区间与失效边界"),
    (re.compile(r"(?:高盈亏比|黄金买点|绝佳低吸|送钱行情)"), "未经验证的收益评价", "列出具体止损参考距离或历史分档统计"),
    (re.compile(r"(?:烂而不弱|狗啃板|试盘洗盘)"), "旧版情绪化黑话", "改为客观形态描述（如：盘中多次炸板回封、长上影/长下影组合）"),
    (re.compile(r"(?:样本不足.*噪音|少于\s*\d+\s*只.*噪音)"), "错误丢弃高位小样本", "高位连板天然小样本，应逐只核对而非判为噪音"),
]

_REQUIRED_DISCIPLINE_SECTIONS: list[tuple[str, str, re.Pattern[str]]] = [
    ("trigger", "触发/确认条件", re.compile(r"(?:触发|确认条件|观察条件|入场前提|站稳|承接条件|核对时点)")),
    ("invalidation", "失效/反证条件", re.compile(r"(?:失效|反证|证伪|放弃条件|否定条件|止损|跌破.*放弃|不成立)")),
    ("liquidity_or_risk", "流动性/交易边界或风险约束", re.compile(r"(?:流动性|可成交|一字板|跌停|滑点|异动|公告风险|风险约束|仓位约束|停牌)")),
    ("asof_provenance", "数据日期/事实口径", re.compile(r"(?:20\d{2}[-/年]\d{1,2}|截至|收盘|归档|口径|数据日期|asof)", re.I)),
]


def _fmt_date(raw: Any) -> str:
    d = norm_date(raw)
    return f"{d[:4]}-{d[4:6]}-{d[6:]}" if len(d) == 8 else str(raw or "")


def _envelope(
    data: Any,
    *,
    asof: str,
    trade_date: str,
    provenance: str,
    caveats: list[str] | None = None,
    data_quality: str = "complete",
    session_mode: str | None = None,
) -> dict[str, Any]:
    sess = session_mode or services._session_mode().get("mode") or "postmarket"
    return sanitize({
        "meta": {
            "asof": asof,
            "trade_date": _fmt_date(trade_date),
            "session_mode": sess,
            "data_quality": data_quality,
            "provenance": provenance,
            "caveats": caveats or [],
            "disclaimer": DISCLAIMER,
        },
        "data": data,
    })


def _to_aw_symbol(code: str) -> str:
    """Convert 002242.SZ / 300703 / sz300703 to abnormal_windows symbol (e.g. sz300703)."""
    s = str(code or "").strip().lower()
    if re.fullmatch(r"(sh|sz|bj)\d{6}", s):
        return s
    ns = norm_symbol(code)
    if "." in ns:
        num, ex = ns.split(".", 1)
        return f"{ex.lower()}{num}"
    return s


def _resolve_symbol_query(symbol: str) -> tuple[str, dict[str, Any] | None]:
    """Resolve ticker code, prefixed symbol, or Chinese stock name into (ts_code, local_info)."""
    raw = str(symbol or "").strip()
    if not raw:
        return "", None
    stocks, _ = store.get_indexes()
    # Direct normalized match
    cand = norm_symbol(raw)
    for s in stocks:
        if s["code"] == cand or s["short"] == raw.upper() or s["name"] == raw:
            return s["code"], s
    # Prefix form sz300703 -> 300703.SZ
    m = re.fullmatch(r"(sh|sz|bj)(\d{6})", raw.lower())
    if m:
        ts = f"{m.group(2)}.{m.group(1).upper()}"
        for s in stocks:
            if s["code"] == ts:
                return ts, s
        return ts, None
    # Fallback universe search (name / pinyin / fuzzy)
    hits = store.search_universe(raw, limit=5)
    if hits:
        best = hits[0]
        for s in stocks:
            if s["code"] == best["code"]:
                return s["code"], s
        return best["code"], best
    return cand or raw.upper(), None


def _available_dates_in_dir(rel_dir: str, suffix: str = ".json") -> list[str]:
    p = ROOT / rel_dir
    if not p.is_dir():
        return []
    return sorted([f.stem for f in p.glob(f"*{suffix}") if f.stem.isdigit()], reverse=True)


def _breadth_lookup() -> dict[str, dict[str, Any]]:
    """Build date(YYYYMMDD) -> market breadth & volume regime map strictly from local CSVs."""
    out: dict[str, dict[str, Any]] = {}
    df_b = load_csv("data/sentiment/breadth_history.csv")
    if not df_b.empty:
        for r in df_b.to_dict("records"):
            d = norm_date(r.get("date"))
            if not d:
                continue
            up = int(r.get("up") or 0)
            down = int(r.get("down") or 0)
            tot = up + down
            up_ratio = (up / tot * 100.0) if tot > 0 else None
            out[d] = {
                "date": d,
                "up": up,
                "down": down,
                "up_ratio_pct": round_num(up_ratio, 2),
                "limit_up": int(r.get("limit_up") or 0),
                "limit_down": int(r.get("limit_down") or 0),
                "mean_pct": round_num(r.get("mean_pct"), 2),
                "median_pct": round_num(r.get("median_pct"), 2),
            }

    df_s = load_csv("data/market_sentiment.csv")
    if not df_s.empty:
        df_s = df_s.copy()
        date_col = "date" if "date" in df_s.columns else df_s.columns[0]
        df_s["_d"] = df_s[date_col].map(norm_date)
        df_s = df_s[df_s["_d"] != ""].sort_values("_d")
        amt_col = next((c for c in ("total_amount", "amount_yi", "amount", "turnover_yi") if c in df_s.columns), None)
        if amt_col:
            vals = pd.to_numeric(df_s[amt_col], errors="coerce")
            # Normalize to 亿元 if raw appears to be in 元 or 千元
            if vals.dropna().median() > 1e6:
                vals = vals / 1e8
            ma20 = vals.rolling(20, min_periods=5).mean()
            df_s["_amt_yi"] = vals
            df_s["_vol_ratio"] = vals / ma20.replace(0, np.nan)
        for r in df_s.to_dict("records"):
            d = r["_d"]
            rec = out.setdefault(d, {"date": d})
            if amt_col and pd.notna(r.get("_amt_yi")):
                rec["amount_yi"] = round_num(r["_amt_yi"], 2)
                rec["vol_ratio_20d"] = round_num(r.get("_vol_ratio"), 2)
            if "up_ratio_pct" not in rec or rec["up_ratio_pct"] is None:
                up = r.get("up_count") or r.get("up")
                down = r.get("down_count") or r.get("down")
                if pd.notna(up) and pd.notna(down) and (float(up) + float(down)) > 0:
                    rec["up"] = int(up)
                    rec["down"] = int(down)
                    rec["up_ratio_pct"] = round_num(float(up) / (float(up) + float(down)) * 100.0, 2)
    return out


# ==================== TOOL 1: get_market_regime ====================

def get_market_regime(trade_date: str | None = None, include_capital: bool = True) -> dict[str, Any]:
    """Return a compact, Point-in-Time market regime & relay temperature fingerprint."""
    req_d = norm_date(trade_date) if trade_date else ""
    breadth_map = _breadth_lookup()
    latest_avail = max(breadth_map.keys()) if breadth_map else ""

    # Historical Point-in-Time branch (strictly <= req_d, zero lookahead)
    if req_d and (not latest_avail or req_d < latest_avail):
        b = breadth_map.get(req_d)
        ep_path = ROOT / "data" / "evening_plan" / "history" / f"{req_d}.json"
        ep = review_language.current_wording(load_json(f"data/evening_plan/history/{req_d}.json", {})) if ep_path.is_file() else {}
        df_l = load_csv("data/sentiment/ladder_history.csv")
        ladder_max = None
        ladder_cnt = 0
        if not df_l.empty:
            df_l_d = df_l[df_l["date"].astype(str).map(norm_date) == req_d]
            ladder_cnt = int(len(df_l_d))
            if ladder_cnt > 0:
                ladder_max = int(pd.to_numeric(df_l_d["limit_times"], errors="coerce").max())

        if not b and not ep and ladder_cnt == 0:
            return _envelope(
                {"found": False, "requested_date": _fmt_date(req_d), "available_range": [_fmt_date(min(breadth_map)), _fmt_date(latest_avail)] if breadth_map else []},
                asof=_fmt_date(req_d),
                trade_date=req_d,
                provenance="historical_archive_pit",
                data_quality="missing",
                caveats=["该日期暂无站内归档数据，未用邻近日期前填或猜测。"],
                session_mode="historical_pit",
            )

        up_ratio = (b or {}).get("up_ratio_pct")
        regime_label = (
            "普涨偏暖" if up_ratio is not None and up_ratio >= 65
            else "结构分化" if up_ratio is not None and up_ratio >= 45
            else "弱势分化" if up_ratio is not None and up_ratio >= 25
            else "普跌冰点" if up_ratio is not None
            else "未知"
        )
        payload = {
            "found": True,
            "mode": "historical_point_in_time",
            "regime_label": regime_label,
            "breadth": b or {},
            "ladder": {"limit_up_archived": ladder_cnt, "max_height": ladder_max},
            "cycle_and_laws": ep.get("cycle_and_laws") if ep else None,
            "pool_counts": {k: int((v or {}).get("count") or len((v or {}).get("items") or [])) for k, v in (ep.get("pools") or {}).items()} if ep else None,
        }
        return _envelope(
            payload,
            asof=_fmt_date(req_d),
            trade_date=req_d,
            provenance="historical_archive_pit",
            data_quality="complete" if (b and ep) else "partial",
            caveats=["严格按历史截止日读取归档（Point-in-Time），不包含该日之后的任何价格或事后修正数据。"],
            session_mode="historical_pit",
        )

    # Latest / live branch
    cockpit = services.get_cockpit([])
    mkt = services.get_market_overview()
    themes = services.get_themes_hub()

    thermo = cockpit.get("thermometer") or {}
    derived = mkt.get("derived") or {}
    relay = mkt.get("relay_temperature") or {}
    rot = themes.get("rotation") or {}
    ind_sig = themes.get("industry_signal") or {}
    pub = cockpit.get("publication") or {}
    asof_raw = norm_date(thermo.get("date") or pub.get("asof_raw") or latest_avail)

    data: dict[str, Any] = {
        "mode": "latest_live_or_eod",
        "session": cockpit.get("session") or {},
        "plain_read": cockpit.get("plain_read") or {},
        "thermometer": {
            "date": thermo.get("date"),
            "is_live": bool(thermo.get("is_live")),
            "up": thermo.get("up"),
            "down": thermo.get("down"),
            "up_ratio_pct": thermo.get("up_ratio"),
            "limit_up": thermo.get("limit_up"),
            "limit_down": thermo.get("limit_down"),
            "amount_yi": thermo.get("amount_yi"),
            "vol_ratio_20d": thermo.get("vol_ratio"),
            "median_pct": thermo.get("median_pct"),
        },
        "relay_temperature": {
            "score": relay.get("score"),
            "label": relay.get("label"),
            "tone": relay.get("tone"),
            "is_live": relay.get("is_live"),
            "summary": relay.get("summary"),
            "dimensions": relay.get("dimensions"),
        } if isinstance(relay, dict) and relay.get("status") == "ok" else None,
        "sentiment_cycle": {
            "date": _fmt_date(derived.get("date")),
            "phase": (derived.get("phase") or {}).get("name") if isinstance(derived.get("phase"), dict) else derived.get("phase"),
            "promotion": derived.get("promotion"),
            "premium": derived.get("premium"),
            "ladder_gap": derived.get("ladder_gap"),
        },
        "mainline_persistence": {
            "date": rot.get("date"),
            "overlap_count": rot.get("overlap_count"),
            "overlap_denominator": rot.get("overlap_denominator"),
            "top_median_pct": rot.get("top_median_pct"),
            "universe_median_pct": rot.get("universe_median_pct"),
            "top5_concepts": (rot.get("top") or [])[:5],
            "industry_signal_hits": (ind_sig.get("picks") or [])[:8],
        },
    }

    if include_capital:
        funding = load_json("data/funding/status.json", {})
        etf_flows = mkt.get("etf_flows") or {}
        futures = mkt.get("futures_basis") or {}
        cta = load_json("data/observatory/cta_positions.json", {})
        data["capital_flows"] = {
            "margin_funding": {
                "date": _fmt_date(funding.get("date")),
                "balance_yi": round_num(funding.get("rzye_yi") or funding.get("total_yi"), 2),
                "change_yi": round_num(funding.get("chg_yi") or funding.get("delta_yi"), 2),
                "status": funding.get("status"),
            } if funding else None,
            "wide_etf_flows": etf_flows if isinstance(etf_flows, dict) else None,
            "futures_basis_date": futures.get("date") if isinstance(futures, dict) else None,
            "cta_updated_at": cta.get("updated_at") if isinstance(cta, dict) else None,
        }

    caveats = [
        "状态标签与接力温度仅描述客观盘面结构特征，不构成择时或买卖信号。",
    ]
    stale = [m["label"] for m in (pub.get("modules") or []) if m.get("stale")]
    if stale:
        caveats.append(f"部分模块日期滞后（{', '.join(stale)}），交叉判断时请注意数据日期对齐。")

    return _envelope(
        data,
        asof=str((cockpit.get("session") or {}).get("beijing_time") or _fmt_date(asof_raw)),
        trade_date=asof_raw,
        provenance="live_and_eod_structured_snapshot",
        data_quality="partial" if stale else "complete",
        caveats=caveats,
    )


# ==================== TOOL 2: get_theme_and_pools ====================

def get_theme_and_pools(
    trade_date: str | None = None,
    pool: str | None = None,
    theme: str | None = None,
    limit: int = 20,
) -> dict[str, Any]:
    """Return Point-in-Time THS theme attribution, limit-up ladder, and archived strategy pools."""
    limit = min(max(int(limit or 20), 1), 60)
    req_d = norm_date(trade_date) if trade_date else ""
    ep_hist_dates = _available_dates_in_dir("data/evening_plan/history", ".json")
    th_hist_dates = _available_dates_in_dir("data/theme_history", ".json")

    ep_latest = load_json("data/evening_plan/latest.json", {})
    latest_d = norm_date(ep_latest.get("date"))
    is_hist = bool(req_d and req_d != latest_d)

    # 1. Evening strategy pools (Point-in-Time if historical date requested)
    if is_hist:
        ep_raw = load_json(f"data/evening_plan/history/{req_d}.json", {})
        th_raw = load_json(f"data/theme_history/{req_d}.json", {})
        used_date = req_d
    else:
        ep_raw = ep_latest
        th_raw = {}
        used_date = latest_d or (th_hist_dates[0] if th_hist_dates else "")

    ep_clean = review_language.current_wording(ep_raw) if ep_raw else {}

    # 2. Build theme groups & ladder summary
    theme_groups: list[dict[str, Any]] = []
    ladder_tiers: dict[str, list[dict[str, Any]]] = {}
    theme_source_note = ""

    if is_hist and th_raw:
        ladder_obj = th_raw.get("ladder")
        ladder_rows = ladder_obj.get("stocks") if isinstance(ladder_obj, dict) else (ladder_obj if isinstance(ladder_obj, list) else [])
        attr_doc = th_raw.get("attribution") or {}
        theme_source_note = source_status_text(attr_doc) if isinstance(attr_doc, dict) and "sources" in attr_doc else "historical_theme_snapshot"
        grouped: dict[str, list[dict[str, Any]]] = {}
        for row in ladder_rows or []:
            if not isinstance(row, dict):
                continue
            code = norm_symbol(row.get("code", ""))
            short = code.split(".")[0]
            if isinstance(attr_doc, dict) and "sources" in attr_doc:
                attr = attribution_for(code, req_d, attr_doc) or {}
            else:
                attr = attr_doc.get(code) or attr_doc.get(short) or {}
            raw_t = (attr.get("theme") if isinstance(attr, dict) else "") or row.get("industry") or "其他"
            primary_t = raw_t.split("、")[0].strip() or "其他"
            lt = int(row.get("limit_times") or 1)
            item = {
                "code": code,
                "name": row.get("name", ""),
                "industry": row.get("industry", ""),
                "limit_times": lt,
                "first_time": str(row.get("first_time") or ""),
                "theme": raw_t,
            }
            grouped.setdefault(primary_t, []).append(item)
            ladder_tiers.setdefault(f"{lt}板", []).append(item)
        for t_name, members in grouped.items():
            members.sort(key=lambda x: (-x["limit_times"], x["first_time"]))
            theme_groups.append({
                "theme": t_name,
                "count": len(members),
                "max_height": max(m["limit_times"] for m in members),
                "leader": {"code": members[0]["code"], "name": members[0]["name"], "limit_times": members[0]["limit_times"]},
                "members": members[:limit],
            })
        theme_groups.sort(key=lambda x: (-x["count"], -x["max_height"], x["theme"]))
    elif not is_hist:
        themes_hub = services.get_themes_hub()
        lt_data = themes_hub.get("limit_themes") or {}
        theme_source_note = str(lt_data.get("source_status") or "")
        for g in lt_data.get("groups") or []:
            members = g.get("members") or []
            theme_groups.append({
                "theme": g.get("theme"),
                "count": g.get("count"),
                "max_height": g.get("max_height"),
                "leader": {
                    "code": (g.get("leader") or {}).get("code"),
                    "name": (g.get("leader") or {}).get("name"),
                    "limit_times": (g.get("leader") or {}).get("limit_times"),
                },
                "members": [
                    {
                        "code": m.get("code"),
                        "name": m.get("name"),
                        "limit_times": m.get("limit_times"),
                        "first_time": m.get("first_time"),
                        "reason": m.get("reason", "")[:80],
                    }
                    for m in members[:limit]
                ],
            })
        ladder = load_json("data/limit_ladder.json", {})
        for row in ladder.get("stocks") or []:
            lt = int(row.get("limit_times") or 1)
            ladder_tiers.setdefault(f"{lt}板", []).append({
                "code": norm_symbol(row.get("code", "")),
                "name": row.get("name", ""),
                "limit_times": lt,
                "first_time": str(row.get("first_time") or ""),
            })

    if theme:
        kw = theme.strip().lower()
        theme_groups = [
            g for g in theme_groups
            if kw in str(g.get("theme") or "").lower()
            or any(kw in str(m.get("name") or "").lower() or kw in str(m.get("reason") or "").lower() for m in (g.get("members") or []))
        ]

    # 3. Strategy pools
    pools_out: dict[str, Any] = {}
    raw_pools = ep_clean.get("pools") or {}
    req_pool = (pool or "").strip().lower()
    for pkey, pval in raw_pools.items():
        if req_pool and req_pool not in (pkey.lower(), "all"):
            continue
        items = pval.get("items") or []
        if theme:
            kw = theme.strip().lower()
            items = [
                it for it in items
                if kw in str(it.get("industry") or "").lower()
                or kw in str(it.get("name") or "").lower()
                or any(kw in str(t).lower() for t in (it.get("tags") or []))
            ]
        pools_out[pkey] = {
            "title": pval.get("title"),
            "rule_ids": pval.get("rule_ids") or [],
            "total_count": int(pval.get("count") or len(pval.get("items") or [])),
            "returned_count": min(len(items), limit),
            "next_day_anchor": pval.get("next_day_anchor"),
            "items": items[:limit],
        }

    # Include RPS / Breakout / ETF top items when latest and requested (or pool == rps/breakout/etf)
    if not is_hist and req_pool in ("", "all", "rps", "breakout", "etf"):
        for skey, csv_path in (("rps", "data/strong_stocks.csv"), ("breakout", "data/breakout_stocks.csv"), ("etf", "data/strong_etfs.csv")):
            if req_pool and req_pool not in ("all", skey):
                continue
            df = load_csv(csv_path)
            if not df.empty:
                if theme and "industry" in df.columns:
                    df = df[df["industry"].astype(str).str.contains(theme, case=False, na=False) | df.get("name", pd.Series("", index=df.index)).astype(str).str.contains(theme, case=False, na=False)]
                cols = [c for c in ("ts_code", "code", "name", "industry", "close", "pct_chg", "rps_20", "rps_50", "rps_120", "rps_250", "breakout_days", "days_high") if c in df.columns]
                pools_out[skey] = {
                    "title": {"rps": "个股 RPS 强势池", "breakout": "阶段新高突破池", "etf": "强势 ETF 池"}[skey],
                    "total_count": int(len(df)),
                    "returned_count": min(len(df), limit),
                    "items": df[cols].head(limit).to_dict("records") if cols else df.head(limit).to_dict("records"),
                }

    # Sort ladder summary descending by board height
    sorted_ladder = {
        k: {"count": len(v), "top_stocks": v[:8]}
        for k, v in sorted(ladder_tiers.items(), key=lambda kv: int(kv[0].replace("板", "")), reverse=True)
    }

    caveats = [
        "题材归因仅覆盖当日收盘涨停样本，不能替代全概念成分股；同一股票可能对应多个标签，各题材计数不可直接相加。",
        "晚间战法池仅按客观形态与规则归档，不等于买入信号或已验证胜率。",
    ]
    if is_hist and not ep_raw and not th_raw:
        caveats.append(f"历史日期 {_fmt_date(req_d)} 无归档文件；可用晚间池日期最近 10 个: {ep_hist_dates[:10]}。")

    return _envelope(
        {
            "theme_source": theme_source_note,
            "limit_themes": theme_groups[:limit],
            "ladder_by_height": sorted_ladder,
            "strategy_pools": pools_out,
            "available_history": {
                "evening_plan_days": len(ep_hist_dates),
                "evening_plan_recent": ep_hist_dates[:10],
                "theme_history_days": len(th_hist_dates),
                "theme_history_recent": th_hist_dates[:10],
            },
        },
        asof=_fmt_date(used_date),
        trade_date=used_date,
        provenance="historical_archive_pit" if is_hist else "latest_eod_archive",
        data_quality="missing" if (is_hist and not ep_raw and not th_raw) else "complete",
        caveats=caveats,
        session_mode="historical_pit" if is_hist else None,
    )


# ==================== TOOL 3: calc_abnormal_boundary ====================

def _load_trading_calendar_iso() -> list[str]:
    cal = load_json("data/trading_calendar.json", {})
    raw_dates = cal.get("open_dates") or cal.get("dates") or cal.get("trading_days") or (cal if isinstance(cal, list) else [])
    out = []
    for d in raw_dates:
        nd = norm_date(d)
        if len(nd) == 8:
            out.append(f"{nd[:4]}-{nd[4:6]}-{nd[6:]}")
    return sorted(set(out))


def _find_series_for_symbol(aw_sym: str) -> tuple[list[dict[str, Any]] | None, dict[str, list[dict[str, Any]]], str]:
    """Locate stock & benchmark series from relay_prices.json or abnormal_windows.json."""
    for rel_path, prov in (
        ("data/speculation/relay_prices.json", "relay_prices_archive"),
        ("data/speculation/abnormal_windows.json", "abnormal_windows_archive"),
    ):
        doc = load_json(rel_path, {})
        series = doc.get("series") or {}
        if aw_sym in series and series[aw_sym]:
            return series[aw_sym], series, prov
    return None, {}, ""


def calc_abnormal_boundary(
    symbol: str | None = None,
    asof: str | None = None,
    assume_index_chg: float = 0.0,
    assume_daily_chg: float | None = None,
    include_candidates: bool = True,
) -> dict[str, Any]:
    """Calculate exact A-share ordinary/severe abnormal fluctuation price boundaries."""
    abn_mon = load_json("data/speculation/abnormal_monitor.json", {})
    events_doc = load_json("data/speculation/abnormal_events.json", {})
    all_events = events_doc.get("events") or {}

    # Mode A: Market-wide watchlist scan summary
    if not symbol:
        if abn_mon and abn_mon.get("counts"):
            return _envelope(
                {
                    "mode": "market_wide_monitor",
                    "counts": abn_mon.get("counts"),
                    "tomorrow_watch": (abn_mon.get("tomorrow_watch") or [])[:20],
                    "today_watch": (abn_mon.get("today_watch") or [])[:20],
                    "hot_deviations": (abn_mon.get("hot_deviations") or [])[:20],
                    "recent_triggers": (abn_mon.get("recent_triggers") or [])[:15],
                },
                asof=str(abn_mon.get("generated_at") or abn_mon.get("date") or ""),
                trade_date=str(abn_mon.get("date_raw") or abn_mon.get("date") or ""),
                provenance="abnormal_monitor_full_scan",
                caveats=[abn_mon.get("rules_note") or "基于交易所公开异动规则推演，不代表监管认定或停牌预测。"],
            )

        # Graceful fallback when abnormal_monitor.json is not yet built locally: scan current ladder leaders via relay_prices
        ladder = load_json("data/limit_ladder.json", {})
        high_boards = [s for s in (ladder.get("stocks") or []) if int(s.get("limit_times") or 1) >= 2]
        high_boards.sort(key=lambda x: -int(x.get("limit_times") or 1))
        scanned = []
        for s in high_boards[:15]:
            code = norm_symbol(s.get("code", ""))
            res = calc_abnormal_boundary(symbol=code, asof=asof, assume_index_chg=assume_index_chg, include_candidates=False)
            d = res.get("data") or {}
            if d.get("computed"):
                scanned.append({
                    "code": code,
                    "name": s.get("name"),
                    "limit_times": int(s.get("limit_times") or 1),
                    "close": d.get("latest_state", {}).get("close"),
                    "dev_10d": d.get("latest_state", {}).get("dev_10d"),
                    "dev_30d": d.get("latest_state", {}).get("dev_30d"),
                    "next_serious_boundary": d.get("next_serious_summary"),
                })
        return _envelope(
            {
                "mode": "ladder_fallback_scan",
                "note": "本地尚未生成全市场 abnormal_monitor.json，已自动扫描当前连板天梯中具备本地行情归档的高标。",
                "scanned_count": len(scanned),
                "items": scanned,
            },
            asof=_fmt_date(ladder.get("date")),
            trade_date=str(ladder.get("date") or ""),
            provenance="relay_prices_fallback_scan",
            data_quality="partial",
            caveats=["仅扫描本地已归档行情的连板高标；生产环境跑完 daily_abnormal_windows.py 后覆盖全市场约 5300 只 A 股。"],
        )

    # Mode B: Single-stock exact boundary calculation
    ts_code, local_info = _resolve_symbol_query(symbol)
    name = (local_info or {}).get("name") or symbol
    aw_sym = _to_aw_symbol(ts_code or symbol)

    # Check precomputed production monitor hit
    mon_hit = None
    if abn_mon:
        for bucket in ("tomorrow_watch", "today_watch", "hot_deviations", "recent_triggers"):
            for item in abn_mon.get(bucket) or []:
                if str(item.get("ts_code") or "").upper() == ts_code:
                    mon_hit = {"bucket": bucket, **item}
                    break
            if mon_hit:
                break

    stock_series, all_series, series_prov = _find_series_for_symbol(aw_sym)
    cal = _load_trading_calendar_iso()

    computed = False
    calc_detail: dict[str, Any] = {}
    calc_error: str | None = None

    if stock_series:
        try:
            rules = aw.market_rules(aw_sym, name)
            idx_series = all_series.get(rules["benchmark"])
            if not idx_series:
                raise ValueError(f"缺少对应基准指数 {rules['benchmark']} 的本地行情序列。")
            eff_asof = _fmt_date(asof) if asof else stock_series[-1]["date"]
            rows = aw.aligned(stock_series, idx_series, cal, eff_asof)
            ev_list = all_events.get(aw_sym) or []
            hist = aw.analyse(rows, ev_list, rules)
            latest = hist[-1]
            f_dates = aw.future_dates(cal, eff_asof, count=5)
            nxt = aw.next_boundaries(rows, ev_list, f_dates[0], index_change=float(assume_index_chg or 0.0), rules=rules)

            # Pick tightest serious boundary for tomorrow
            serious_cands = [b for b in nxt if b.get("serious")]
            tightest = min(serious_cands, key=lambda x: x["trigger_price"]) if serious_cands else None

            proj = None
            if assume_daily_chg is not None:
                proj = aw.project(
                    rows,
                    ev_list,
                    f_dates[:3],
                    daily_change=float(assume_daily_chg),
                    index_change=float(assume_index_chg or 0.0),
                    rules=rules,
                )

            roll = aw.roll_schedule(rows, ev_list, f_dates[:5], rules=rules)
            computed = True
            calc_detail = {
                "asof": eff_asof,
                "rules": {
                    "board": rules["label"],
                    "limit_pct": rules["limit"],
                    "ordinary_3d_pct": rules["ordinary"],
                    "same_dir_count_limit": rules["count"],
                    "benchmark": rules["benchmark"],
                    "benchmark_name": rules["benchmark_name"],
                },
                "latest_state": {
                    "date": latest["date"],
                    "close": latest["close"],
                    "dev_3d": round_num(latest["ordinary"]["deviation"], 2),
                    "dev_10d": round_num(latest["ten"]["deviation"], 2),
                    "dev_30d": round_num(latest["thirty"]["deviation"], 2),
                    "ordinary_count_10d": latest["ordinary_count"],
                    "ordinary_hit_today": latest["ordinary_hit"],
                    "serious_reasons_today": latest["serious_reasons"],
                    "official_reset_today": latest["official_reset"],
                },
                "next_trading_date": f_dates[0],
                "assume_index_chg_pct": float(assume_index_chg or 0.0),
                "next_boundaries": [
                    {
                        "rule": b["rule"],
                        "threshold_pct": b["threshold"],
                        "trigger_price": b["trigger_price"],
                        "trigger_pct": round_num(b["trigger_pct"], 2),
                        "window_start": b["start"],
                        "window_len": b["length"],
                        "is_serious": b["serious"],
                        "within_next_limit": b["within_limit"],
                    }
                    for b in nxt
                ],
                "next_serious_summary": {
                    "rule": tightest["rule"],
                    "trigger_price": tightest["trigger_price"],
                    "trigger_pct": round_num(tightest["trigger_pct"], 2),
                    "within_next_limit": tightest["within_limit"],
                } if tightest else None,
                "roll_schedule_5d": roll,
                "hypothetical_path": proj,
                "known_official_events": aw.known_events(ev_list, eff_asof),
            }
        except Exception as exc:
            calc_error = str(exc)

    # Same-theme diffusion candidates (distinguishing THS tags vs research hypotheses)
    diffusion: dict[str, Any] | None = None
    if include_candidates and ts_code:
        ladder = load_json("data/limit_ladder.json", {})
        themes_payload = load_json("data/limit_themes.json", {})
        ladder_date = norm_date(ladder.get("date"))
        attr = attribution_for(ts_code, ladder_date, themes_payload) if ladder_date else None
        primary_theme = ((attr or {}).get("theme") or "").split("、")[0].strip()
        ths_peers = []
        if primary_theme:
            for s in ladder.get("stocks") or []:
                sc = norm_symbol(s.get("code", ""))
                if sc == ts_code:
                    continue
                sa = attribution_for(sc, ladder_date, themes_payload)
                if sa and primary_theme in str(sa.get("theme") or ""):
                    ths_peers.append({
                        "code": sc,
                        "name": s.get("name"),
                        "limit_times": int(s.get("limit_times") or 1),
                        "first_time": s.get("first_time"),
                        "source": "ths_limit_attribution",
                    })
        # Also check research hypotheses in relay_topics.json
        topics_doc = load_json("data/speculation/relay_topics.json", {})
        research_peers = []
        for t in topics_doc.get("topics") or []:
            if str(t.get("leader") or "").lower() == aw_sym or str(t.get("leader_code") or "").upper() == ts_code:
                research_peers.append({
                    "topic_name": t.get("name"),
                    "note": "站内人工研究关联假设（非同花顺官方标签）",
                    "links": (t.get("links") or [])[:10],
                })
        diffusion = {
            "primary_ths_theme": primary_theme or None,
            "ths_same_theme_limit_peers": ths_peers[:12],
            "research_hypotheses": research_peers,
        }

    asof_out = calc_detail.get("asof") or (mon_hit or {}).get("date") or _fmt_date(abn_mon.get("date"))
    caveats = [
        "异动边界严格依据交易所公开偏离规则和已知公告推算，不代表必然停牌或重点监控决定。",
        "普通异动次数为推算值，严重异动重置仅采用已录入公告；ST、科创板、北交所及无涨跌幅新股不套用普通主板公式。",
    ]
    if calc_error and not mon_hit:
        caveats.append(f"精确逐日推演未完成：{calc_error}")

    return _envelope(
        {
            "symbol": ts_code,
            "aw_symbol": aw_sym,
            "name": name,
            "board_rules": abnormal_scanner.board_rules(ts_code, name),
            "computed": computed,
            **calc_detail,
            "monitor_snapshot": mon_hit,
            "calc_error": calc_error,
            "diffusion": diffusion,
        },
        asof=str(asof_out or ""),
        trade_date=str(asof_out or ""),
        provenance=series_prov or ("abnormal_monitor" if mon_hit else "rule_metadata_only"),
        data_quality="complete" if computed else ("partial" if mon_hit else "missing"),
        caveats=caveats,
    )


# ==================== TOOL 4: get_stock_dossier ====================

def get_stock_dossier(
    symbol: str,
    include_live: bool = False,
    include_news: bool = False,
    include_lhb: bool = False,
) -> dict[str, Any]:
    """Assemble a compact, high-signal holographic stock dossier for Agent deep dives."""
    ts_code, local_info = _resolve_symbol_query(symbol)
    if not ts_code:
        return _envelope(
            {"found": False, "query": symbol},
            asof="",
            trade_date="",
            provenance="universe_search",
            data_quality="missing",
            caveats=["未在站内标的库中匹配到该代码或名称，请核对 6 位证券代码或完整名称。"],
        )

    short = ts_code.split(".")[0]
    _, hits_map = store.get_indexes()
    hit = hits_map.get(ts_code) or {"badges": [], "themes": [], "reasons": [], "pools": []}
    name = (local_info or {}).get("name") or ts_code
    industry = (local_info or {}).get("industry") or ""

    # 1. Merge latest market-live.json snapshot if available (zero network cost)
    live_snap = services.live_mod.read_file("market-live.json")
    live_td, _, live_map = services._live_stock_map(live_snap)
    live_row = live_map.get(ts_code) or live_map.get(short)
    quote_block: dict[str, Any] = {
        "local_close": (local_info or {}).get("close"),
        "local_pct_chg": (local_info or {}).get("pct_chg"),
        "turnover_rate": (local_info or {}).get("turnover_rate"),
        "circ_mv_yi": (local_info or {}).get("circ_mv_yi"),
        "live_snapshot": {
            "trade_date": _fmt_date(live_td),
            "price": live_row.get("price"),
            "pct_chg": live_row.get("pct_chg"),
            "limit_status": live_row.get("limit_status"),
        } if live_row else None,
    }
    if include_live:
        try:
            quote_block["realtime_quote"] = services.fetch_live_quote(ts_code)
        except Exception as exc:
            quote_block["realtime_quote_error"] = str(exc)

    # 2. Historical archive trail (scorecard picks + ladder history)
    picks_trail: list[dict[str, Any]] = []
    df_p = load_csv("data/scorecard/picks.csv")
    if not df_p.empty and "ts_code" in df_p.columns:
        sub_p = df_p[df_p["ts_code"].astype(str).str.upper() == ts_code].sort_values("date", ascending=False)
        for r in sub_p.head(12).to_dict("records"):
            picks_trail.append({
                "date": _fmt_date(r.get("date")),
                "strategy": r.get("strategy"),
                "rank": int(r["rank"]) if pd.notna(r.get("rank")) else None,
                "bucket": r.get("bucket"),
                "ref_close": round_num(r.get("ref_close"), 2),
            })

    ladder_trail: list[dict[str, Any]] = []
    df_l = load_csv("data/sentiment/ladder_history.csv")
    if not df_l.empty:
        codes_col = df_l["code"].astype(str).str.zfill(6)
        sub_l = df_l[codes_col == short].sort_values("date", ascending=False)
        for r in sub_l.head(15).to_dict("records"):
            ladder_trail.append({
                "date": _fmt_date(r.get("date")),
                "limit_times": int(r["limit_times"]) if pd.notna(r.get("limit_times")) else 1,
                "first_time": str(r.get("first_time") or ""),
            })

    # 3. Current ladder attribution & evening pool hits
    ladder = load_json("data/limit_ladder.json", {})
    themes_payload = load_json("data/limit_themes.json", {})
    ladder_date = norm_date(ladder.get("date"))
    attr = attribution_for(ts_code, ladder_date, themes_payload) if ladder_date else None

    ep = review_language.current_wording(load_json("data/evening_plan/latest.json", {}))
    ep_hits = []
    for pkey, pval in (ep.get("pools") or {}).items():
        for it in pval.get("items") or []:
            if norm_symbol(it.get("code", "")) == ts_code:
                ep_hits.append({
                    "pool": pkey,
                    "title": pval.get("title"),
                    "tags": it.get("tags") or [],
                    "risks": it.get("risks") or [],
                })

    # 4. Industry signal context
    ind_context = None
    ind_sig = load_json("data/industry_signal/signal.json", {})
    if industry:
        for r in ind_sig.get("rows") or ind_sig.get("industries") or []:
            if industry in str(r.get("name") or "") or str(r.get("name") or "") in industry:
                ind_context = {
                    "industry_name": r.get("name"),
                    "l1_name": r.get("l1_name"),
                    "mv_pct": round_num(r.get("mv_pct"), 1),
                    "amt_pct": round_num(r.get("amt_pct"), 1),
                    "pct_chg": round_num(r.get("pct_chg"), 2),
                }
                break

    # 5. Linked convertible bond
    cb_doc = load_json("data/convertible.json", {})
    linked_bonds = []
    for cls_name, bucket in (cb_doc.get("classes") or {}).items():
        rows = bucket.get("rows") if isinstance(bucket, dict) else bucket
        if not isinstance(rows, list):
            continue
        for r in rows:
            if norm_symbol(r.get("stock_code") or "") == ts_code:
                linked_bonds.append({
                    "bond_code": r.get("bond_code") or r.get("code"),
                    "bond_name": r.get("bond_name") or r.get("name"),
                    "price": round_num(r.get("close") or r.get("price"), 2),
                    "premium_pct": round_num(r.get("premium_pct") or r.get("premium"), 2),
                    "double_low": round_num(r.get("double_low"), 2),
                    "class": cls_name,
                })

    # 6. Abnormal boundary quick summary (without peer expansion)
    abn_res = calc_abnormal_boundary(symbol=ts_code, include_candidates=False)
    abn_data = abn_res.get("data") or {}
    abn_summary = {
        "computed": abn_data.get("computed"),
        "latest_state": abn_data.get("latest_state"),
        "next_serious_summary": abn_data.get("next_serious_summary"),
        "monitor_snapshot": abn_data.get("monitor_snapshot"),
    } if (abn_data.get("computed") or abn_data.get("monitor_snapshot")) else None

    # 7. Optional 7d news & LHB
    news_block = None
    if include_news:
        try:
            nh = industry_drill.get_stock_7d_news_hub(ts_code)
            items = nh.get("items") or nh.get("news") or []
            news_block = {
                "count": len(items),
                "items": [
                    {"time": it.get("time") or it.get("pub_time"), "title": it.get("title"), "source": it.get("source")}
                    for it in items[:10]
                ],
            }
        except Exception as exc:
            news_block = {"error": str(exc)}

    lhb_block = None
    if include_lhb:
        try:
            from api.app import _get_qp_provider
            from quantplay_bridge import dispatch as qp_dispatch
            r = qp_dispatch(_get_qp_provider(), {"id": "agent", "requests": [f"/api/lhb/stock?ts_code={ts_code}"]})
            lhb_block = (r.get("results") or [{}])[0]
        except Exception as exc:
            lhb_block = {"error": str(exc)}

    # Check AI mining cache if already computed
    asof_raw = norm_date(live_td or ladder_date or ep.get("date"))
    dossier = {
        "found": True,
        "code": ts_code,
        "name": name,
        "industry": industry,
        "quote": quote_block,
        "current_hits": {
            "badges": hit.get("badges") or [],
            "themes": hit.get("themes") or [],
            "reasons": hit.get("reasons") or [],
            "evening_pools": ep_hits,
            "latest_ths_attribution": attr,
        },
        "archive_trail": {
            "scorecard_pick_count": len(picks_trail),
            "recent_scorecard_picks": picks_trail[:8],
            "limit_up_archive_count": len(ladder_trail),
            "max_archived_boards": max((x["limit_times"] for x in ladder_trail), default=0),
            "recent_limit_ups": ladder_trail[:8],
        },
        "industry_signal_context": ind_context,
        "abnormal_boundary": abn_summary,
        "linked_convertible_bonds": linked_bonds,
        "news_7d": news_block,
        "lhb": lhb_block,
    }
    return _envelope(
        dossier,
        asof=_fmt_date(asof_raw),
        trade_date=asof_raw,
        provenance="stock_holographic_dossier",
        caveats=[
            "个股研报包仅整合站内公开行情、归档轨迹、异动规则与题材标签，不包含财报现金流核验或私有账户风险。",
            "如需深度研讨，请结合 get_methodology_and_lint 补全触发条件、失效条件与反证证据。",
        ],
    )


# ==================== TOOL 5: run_pool_event_study ====================

@lru_cache(maxsize=4)
def _load_price_panel_cached(mtime_key: tuple[float, float]) -> tuple[list[str], dict[str, int], dict[str, dict[str, float]]]:
    """Load adjusted close prices from scorecard/prices.csv + relay_prices.json into fast lookup."""
    prices: dict[str, dict[str, float]] = {}
    all_dates: set[str] = set()

    df_pr = load_csv("data/scorecard/prices.csv")
    if not df_pr.empty and {"date", "ts_code", "adj_close"} <= set(df_pr.columns):
        df_pr = df_pr.dropna(subset=["date", "ts_code", "adj_close"])
        for d_raw, code_raw, px in zip(df_pr["date"], df_pr["ts_code"], df_pr["adj_close"]):
            d = norm_date(d_raw)
            c = str(code_raw).strip().upper()
            v = float(px)
            if d and c and math.isfinite(v) and v > 0:
                prices.setdefault(c, {})[d] = v
                all_dates.add(d)

    rp = load_json("data/speculation/relay_prices.json", {})
    for sym, bars in (rp.get("series") or {}).items():
        if not isinstance(bars, list):
            continue
        m = re.fullmatch(r"(sh|sz|bj)(\d{6})", str(sym).lower())
        if not m:
            continue
        ts_code = f"{m.group(2)}.{m.group(1).upper()}"
        if ts_code in prices:
            continue  # Keep single consistent adj_close basis per ticker
        for b in bars:
            d = norm_date(b.get("date"))
            v = b.get("adj_close")
            if d and v is not None and math.isfinite(float(v)) and float(v) > 0:
                prices.setdefault(ts_code, {})[d] = float(v)
                all_dates.add(d)

    cal_dates = sorted(all_dates)
    idx_map = {d: i for i, d in enumerate(cal_dates)}
    return cal_dates, idx_map, prices


def _price_panel() -> tuple[list[str], dict[str, int], dict[str, dict[str, float]]]:
    p1 = ROOT / "data" / "scorecard" / "prices.csv"
    p2 = ROOT / "data" / "speculation" / "relay_prices.json"
    key = (p1.stat().st_mtime if p1.is_file() else 0.0, p2.stat().st_mtime if p2.is_file() else 0.0)
    return _load_price_panel_cached(key)


def _regime_bucket_name(up_ratio: float | None) -> str:
    if up_ratio is None:
        return "未知环境"
    if up_ratio < 30:
        return "普跌冰点(<30%)"
    if up_ratio < 45:
        return "弱势分化(30-45%)"
    if up_ratio < 65:
        return "结构分化(45-65%)"
    return "普涨偏暖(>=65%)"


def run_pool_event_study(
    pool: str = "rps",
    horizon_days: list[int] | None = None,
    start_date: str | None = None,
    end_date: str | None = None,
    up_ratio_min: float | None = None,
    up_ratio_max: float | None = None,
    limit_up_min: int | None = None,
    limit_up_max: int | None = None,
    max_rank: int | None = None,
    cost_bps: float = 25.0,
) -> dict[str, Any]:
    """Run a Point-in-Time, regime-conditioned event study on archived pools with anti-bias audit."""
    pool_key = str(pool or "rps").strip().lower()
    horizons = sorted({int(h) for h in (horizon_days or [1, 3, 5]) if 1 <= int(h) <= 20})
    if not horizons:
        horizons = [1, 3, 5]

    s_date = norm_date(start_date) if start_date else ""
    e_date = norm_date(end_date) if end_date else ""
    cost_pct = max(float(cost_bps or 0.0), 0.0) / 100.0  # 25 bps -> 0.25%

    cal_dates, date_idx, prices = _price_panel()
    breadth_map = _breadth_lookup()

    # 1. Load Point-in-Time signals
    signals: list[dict[str, Any]] = []
    source_desc = ""

    if pool_key in SCORECARD_STRATEGIES:
        source_desc = f"scorecard/picks.csv ({pool_key})"
        df_p = load_csv("data/scorecard/picks.csv")
        if not df_p.empty:
            sub = df_p[df_p["strategy"].astype(str).str.lower() == pool_key]
            for r in sub.to_dict("records"):
                d = norm_date(r.get("date"))
                if not d:
                    continue
                if s_date and d < s_date:
                    continue
                if e_date and d > e_date:
                    continue
                rank = int(r["rank"]) if pd.notna(r.get("rank")) else None
                if max_rank is not None and (rank is None or rank > int(max_rank)):
                    continue
                signals.append({
                    "date": d,
                    "ts_code": str(r.get("ts_code") or "").strip().upper(),
                    "name": str(r.get("name") or ""),
                    "rank": rank,
                })
    elif pool_key in STANDARD_POOL_KEYS:
        source_desc = f"evening_plan/history ({pool_key})"
        hist_dir = ROOT / "data" / "evening_plan" / "history"
        if hist_dir.is_dir():
            for fp in sorted(hist_dir.glob("*.json")):
                d = norm_date(fp.stem)
                if not d:
                    continue
                if s_date and d < s_date:
                    continue
                if e_date and d > e_date:
                    continue
                doc = load_json(f"data/evening_plan/history/{fp.name}", {})
                items = ((doc.get("pools") or {}).get(pool_key) or {}).get("items") or []
                for idx_i, it in enumerate(items, 1):
                    if max_rank is not None and idx_i > int(max_rank):
                        continue
                    signals.append({
                        "date": d,
                        "ts_code": norm_symbol(it.get("code") or ""),
                        "name": str(it.get("name") or ""),
                        "rank": idx_i,
                    })
    else:
        return _envelope(
            {
                "error": f"不支持的策略池 '{pool_key}'",
                "supported_pools": list(SCORECARD_STRATEGIES) + list(STANDARD_POOL_KEYS),
            },
            asof=cal_dates[-1] if cal_dates else "",
            trade_date=cal_dates[-1] if cal_dates else "",
            provenance="event_study_engine",
            data_quality="invalid_request",
        )

    # 2. Apply strictly T-day regime filters
    filtered_signals: list[dict[str, Any]] = []
    excluded_by_regime = 0
    for sig in signals:
        b = breadth_map.get(sig["date"]) or {}
        ur = b.get("up_ratio_pct")
        lu = b.get("limit_up")
        if up_ratio_min is not None and (ur is None or ur < float(up_ratio_min)):
            excluded_by_regime += 1
            continue
        if up_ratio_max is not None and (ur is None or ur > float(up_ratio_max)):
            excluded_by_regime += 1
            continue
        if limit_up_min is not None and (lu is None or lu < int(limit_up_min)):
            excluded_by_regime += 1
            continue
        if limit_up_max is not None and (lu is None or lu > int(limit_up_max)):
            excluded_by_regime += 1
            continue
        sig["up_ratio_pct"] = ur
        sig["regime_bucket"] = _regime_bucket_name(ur)
        filtered_signals.append(sig)

    # 3. Compute forward adjusted-close returns per horizon
    horizon_stats: dict[str, Any] = {}
    primary_h = horizons[0]
    primary_records: list[dict[str, Any]] = []

    for h in horizons:
        rets_gross: list[float] = []
        rets_net: list[float] = []
        missing_t0 = 0
        missing_th = 0
        insufficient_future = 0
        bucket_rets: dict[str, list[float]] = {}

        for sig in filtered_signals:
            d0 = sig["date"]
            pos = date_idx.get(d0)
            if pos is None:
                missing_t0 += 1
                continue
            if pos + h >= len(cal_dates):
                insufficient_future += 1
                continue
            dh = cal_dates[pos + h]
            px_map = prices.get(sig["ts_code"]) or {}
            p0 = px_map.get(d0)
            ph = px_map.get(dh)
            if p0 is None:
                missing_t0 += 1
                continue
            if ph is None:
                missing_th += 1
                continue
            gross = (ph / p0 - 1.0) * 100.0
            net = gross - cost_pct
            rets_gross.append(gross)
            rets_net.append(net)
            bucket_rets.setdefault(sig["regime_bucket"], []).append(net)
            if h == primary_h:
                primary_records.append({
                    "signal_date": _fmt_date(d0),
                    "exit_date": _fmt_date(dh),
                    "ts_code": sig["ts_code"],
                    "name": sig["name"],
                    "gross_ret_pct": round_num(gross, 2),
                    "net_ret_pct": round_num(net, 2),
                    "up_ratio_pct": sig["up_ratio_pct"],
                    "regime_bucket": sig["regime_bucket"],
                })

        arr_g = np.array(rets_gross, dtype=float)
        arr_n = np.array(rets_net, dtype=float)
        priced = len(rets_net)
        evaluable = max(len(filtered_signals) - insufficient_future, 0)
        wins = arr_n[arr_n > 0]
        losses = arr_n[arr_n <= 0]
        avg_win = float(wins.mean()) if len(wins) else None
        avg_loss = float(losses.mean()) if len(losses) else None
        payoff = (avg_win / abs(avg_loss)) if (avg_win is not None and avg_loss is not None and avg_loss < 0) else None

        by_bucket = {}
        for bname, vals in bucket_rets.items():
            ba = np.array(vals, dtype=float)
            by_bucket[bname] = {
                "count": int(len(ba)),
                "win_rate_pct": round_num(float((ba > 0).mean() * 100.0), 1),
                "mean_net_ret_pct": round_num(float(ba.mean()), 2),
                "median_net_ret_pct": round_num(float(np.median(ba)), 2),
            }

        horizon_stats[f"T+{h}"] = {
            "priced_samples": priced,
            "missing_t0_price": missing_t0,
            "missing_exit_price": missing_th,
            "too_recent_unmatured": insufficient_future,
            "coverage_pct": round_num((priced / evaluable * 100.0) if evaluable > 0 else 0.0, 1),
            "win_rate_pct": round_num(float((arr_n > 0).mean() * 100.0), 1) if priced else None,
            "gross_mean_ret_pct": round_num(float(arr_g.mean()), 2) if priced else None,
            "net_mean_ret_pct": round_num(float(arr_n.mean()), 2) if priced else None,
            "net_median_ret_pct": round_num(float(np.median(arr_n)), 2) if priced else None,
            "p25_net_pct": round_num(float(np.percentile(arr_n, 25)), 2) if priced else None,
            "p75_net_pct": round_num(float(np.percentile(arr_n, 75)), 2) if priced else None,
            "avg_win_pct": round_num(avg_win, 2),
            "avg_loss_pct": round_num(avg_loss, 2),
            "payoff_ratio": round_num(payoff, 2),
            "max_gain_pct": round_num(float(arr_n.max()), 2) if priced else None,
            "max_loss_pct": round_num(float(arr_n.min()), 2) if priced else None,
            "by_regime_bucket": by_bucket,
        }

    primary_records.sort(key=lambda x: x["net_ret_pct"])
    worst_5 = primary_records[:5]
    best_5 = list(reversed(primary_records[-5:])) if primary_records else []

    signal_dates = sorted({s["date"] for s in filtered_signals})
    asof_d = cal_dates[-1] if cal_dates else ""

    return _envelope(
        {
            "study_spec": {
                "pool": pool_key,
                "source": source_desc,
                "horizons": [f"T+{h}" for h in horizons],
                "cost_bps": float(cost_bps or 0.0),
                "regime_filters": {
                    "up_ratio_min": up_ratio_min,
                    "up_ratio_max": up_ratio_max,
                    "limit_up_min": limit_up_min,
                    "limit_up_max": limit_up_max,
                    "max_rank": max_rank,
                },
            },
            "sample_audit": {
                "raw_signals": len(signals),
                "excluded_by_regime_filter": excluded_by_regime,
                "matched_signals": len(filtered_signals),
                "signal_days": len(signal_dates),
                "date_span": [_fmt_date(signal_dates[0]), _fmt_date(signal_dates[-1])] if signal_dates else [],
            },
            "horizons": horizon_stats,
            "anti_bias_cases": {
                "primary_horizon": f"T+{primary_h}",
                "worst_5": worst_5,
                "best_5": best_5,
            },
        },
        asof=_fmt_date(asof_d),
        trade_date=asof_d,
        provenance="point_in_time_event_study",
        data_quality="complete" if filtered_signals else "empty",
        caveats=[
            "收益按 T 日收盘至 T+h 收盘复权价差扣除设定交易成本估算；涨停封死、一字板或跌停流动性受限时现实中可能无法按收盘价成交。",
            "历史事件研究仅用于假设证伪与分市场体制对照，不能代表未来实盘收益。",
        ],
    )


# ==================== TOOL 6: get_methodology_and_lint ====================

def get_methodology_and_lint(
    action: str = "search",
    query: str | None = None,
    style: str | None = None,
    draft_text: str | None = None,
    limit: int = 5,
) -> dict[str, Any]:
    """Search 181 methodology / strategy playbooks, or lint an Agent research draft for discipline."""
    act = str(action or "search").strip().lower()
    limit = min(max(int(limit or 5), 1), 15)

    # Lint mode: check draft against anti-hallucination & discipline guardrails
    if act == "lint" or (draft_text and act != "search"):
        text = str(draft_text or "").strip()
        if not text:
            return _envelope(
                {"passed": False, "error": "draft_text 不能为空"},
                asof=playbooks.VERSION,
                trade_date="",
                provenance="review_language_linter",
                data_quality="invalid_request",
            )
        banned_hits = []
        for pat, category, suggestion in _BANNED_PHRASE_RULES:
            for m in pat.finditer(text):
                banned_hits.append({
                    "matched": m.group(0),
                    "category": category,
                    "suggestion": suggestion,
                })
        missing_sections = []
        present_sections = []
        for key, label, pat in _REQUIRED_DISCIPLINE_SECTIONS:
            if pat.search(text):
                present_sections.append({"key": key, "label": label})
            else:
                missing_sections.append({"key": key, "label": label})

        neutralized = review_language.current_wording(text)
        score = max(0, 100 - len(banned_hits) * 15 - len(missing_sections) * 15)
        passed = len(banned_hits) == 0 and len(missing_sections) == 0
        return _envelope(
            {
                "passed": passed,
                "discipline_score": score,
                "banned_hits": banned_hits,
                "present_sections": present_sections,
                "missing_sections": missing_sections,
                "changed_by_neutralizer": neutralized != text,
                "neutralized_preview": neutralized if neutralized != text else None,
                "checklist_hint": "合格的个股/策略研报必须写清：数据截止口径、触发确认条件、明确失效/反证条件、流动性或异动风险边界，且不含主观资金臆测与收益承诺。",
            },
            asof=playbooks.VERSION,
            trade_date="",
            provenance="review_language_linter",
            caveats=["纪律质检仅检验表达客观性与反证结构完整性，不对研报观点对错背书。"],
        )

    # Playbook / methodology search mode
    m_doc = load_json("data/methodology_181.json", {})
    articles = m_doc.get("articles") or []

    matched_playbooks = {}
    if style:
        sk = style.strip().lower()
        for k, v in playbooks.PLAYBOOKS.items():
            if sk in k.lower() or sk in str(v.get("name") or "").lower():
                matched_playbooks[k] = v
    else:
        matched_playbooks = playbooks.PLAYBOOKS

    matched_articles = []
    q = str(query or "").strip().lower().lstrip("#")
    for art in articles:
        if q:
            hay = " ".join([
                str(art.get("id") or ""),
                str(art.get("title") or ""),
                str(art.get("category_name") or ""),
                str(art.get("pool_key") or ""),
                str(art.get("core_rule") or ""),
            ]).lower()
            if q not in hay:
                continue
        matched_articles.append({
            "id": f"#{art.get('id')}",
            "title": art.get("title"),
            "category": art.get("category_name"),
            "pool_key": art.get("pool_key"),
            "core_rule": review_language.current_wording(art.get("core_rule") or ""),
            "excerpt": str(art.get("content") or "")[:360],
        })
        if len(matched_articles) >= limit:
            break

    return _envelope(
        {
            "playbook_version": playbooks.VERSION,
            "playbooks": matched_playbooks,
            "sources": playbooks.SOURCES,
            "methodology_total": len(articles),
            "matched_articles": matched_articles,
        },
        asof=str(m_doc.get("version") or playbooks.VERSION),
        trade_date="",
        provenance="methodology_181_and_playbooks",
        caveats=["方法论与战法模板属于研究假设与观察流程，不能直接等同于已验证胜率的自动交易信号。"],
    )


# ==================== Tool Registry (Shared by MCP + REST + OpenAI/DeepSeek Schema) ====================

TOOL_SPECS: list[dict[str, Any]] = [
    {
        "name": "get_market_regime",
        "description": (
            "获取 A 股市场体制与情绪天气指纹（四维接力温度、涨跌广度、20日量比、晋级率、主线延续重合度、宽基ETF申赎与融资资金）。"
            "支持传入历史 trade_date 做严格防未来函数（Point-in-Time）查询。任何复盘、个股研判或策略验证前应先调用本工具。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "trade_date": {"type": "string", "description": "可选，YYYYMMDD 或 YYYY-MM-DD；留空取最新盘中/盘后快照，传入历史日期则严格按当日冻结归档返回。"},
                "include_capital": {"type": "boolean", "description": "是否附带融资余额、宽基ETF申赎与期货/CTA资金摘要，默认 true。", "default": True},
            },
        },
        "handler": lambda args: get_market_regime(
            trade_date=args.get("trade_date"),
            include_capital=bool(args.get("include_capital", True)),
        ),
    },
    {
        "name": "get_theme_and_pools",
        "description": (
            "获取当日或指定历史日期的同花顺涨停题材归因、连板天梯身位分布，以及站内冻结的 6 大晚间战法池"
            "（pool_10am_first/pool_2b_pk/pool_ice_rebound/pool_ma6_pullback/pool_rubbing_breakout/pool_trend_catchup）与 RPS/突破/ETF 池。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "trade_date": {"type": "string", "description": "可选，YYYYMMDD 或 YYYY-MM-DD；留空取最新，历史日期严格防未来函数。"},
                "pool": {"type": "string", "description": "可选，筛选单个池名（如 pool_10am_first, pool_2b_pk, rps, breakout, etf），留空返回全部池。"},
                "theme": {"type": "string", "description": "可选，按题材/行业/股名关键词过滤。"},
                "limit": {"type": "integer", "description": "每组最多返回条数（1-60，默认 20，控制 Token 消耗）。", "default": 20},
            },
        },
        "handler": lambda args: get_theme_and_pools(
            trade_date=args.get("trade_date"),
            pool=args.get("pool"),
            theme=args.get("theme"),
            limit=int(args.get("limit", 20) or 20),
        ),
    },
    {
        "name": "calc_abnormal_boundary",
        "description": (
            "A 股交易所普通/严重异动红线精确计算器（10日100%、30日200%、3日20%/30%与10日同向次数）。"
            "传入 symbol 时精确推演明后日触发价位、5日窗口滚动到期日、可选涨跌幅假设路径及同题材扩散候选；留空返回全市场异动预警列表。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "symbol": {"type": "string", "description": "可选，股票代码（如 300703、002242.SZ、sz300703）或名称（如 创源股份）；留空返回市场预警列表。"},
                "asof": {"type": "string", "description": "可选，截止日期 YYYY-MM-DD，用于历史时点推演。"},
                "assume_index_chg": {"type": "number", "description": "假设次日对应基准指数涨跌幅（%），默认 0.0。", "default": 0.0},
                "assume_daily_chg": {"type": "number", "description": "可选，假设未来连续 1-3 日个股日涨跌幅（%），推演路径直至触及严重异动。"},
                "include_candidates": {"type": "boolean", "description": "是否附带同题材涨停同伴及研究假设关联，默认 true。", "default": True},
            },
        },
        "handler": lambda args: calc_abnormal_boundary(
            symbol=args.get("symbol"),
            asof=args.get("asof"),
            assume_index_chg=float(args.get("assume_index_chg", 0.0) or 0.0),
            assume_daily_chg=float(args["assume_daily_chg"]) if args.get("assume_daily_chg") is not None else None,
            include_candidates=bool(args.get("include_candidates", True)),
        ),
    },
    {
        "name": "get_stock_dossier",
        "description": (
            "获取单只 A 股的精简全息研报包：行情快照、站内命中标签与晚间池归属、历史入池与涨停连板轨迹、"
            "所属申万二级行业信号位置、异动红线摘要、关联可转债，以及可选的 7 日新闻和龙虎榜席位。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "symbol": {"type": "string", "description": "股票代码（如 002242.SZ / 300703）或中文名称。"},
                "include_live": {"type": "boolean", "description": "是否实时抓取最新盘口报价，默认 false（优先读本地快照更快更稳）。", "default": False},
                "include_news": {"type": "boolean", "description": "是否抓取近 7 日新闻与公告摘要，默认 false。", "default": False},
                "include_lhb": {"type": "boolean", "description": "是否查询龙虎榜历史席位，默认 false。", "default": False},
            },
            "required": ["symbol"],
        },
        "handler": lambda args: get_stock_dossier(
            symbol=str(args.get("symbol") or ""),
            include_live=bool(args.get("include_live", False)),
            include_news=bool(args.get("include_news", False)),
            include_lhb=bool(args.get("include_lhb", False)),
        ),
    },
    {
        "name": "run_pool_event_study",
        "description": (
            "基于站内防未来函数归档数据，对指定战法池（rps/breakout/etf 或 6 大晚间池）运行带市场体制过滤的事件研究回测。"
            "自动计算 T+1/T+3/T+5 扣费后收益、胜率、盈亏比、分市场情绪档位拆解，并强制输出缺失样本率与最差 5 笔亏损案例（反幸存者偏差体检）。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "pool": {"type": "string", "description": "策略池名称：rps, breakout, etf, pool_10am_first, pool_2b_pk, pool_ice_rebound, pool_ma6_pullback, pool_rubbing_breakout, pool_trend_catchup。", "default": "rps"},
                "horizon_days": {"type": "array", "items": {"type": "integer"}, "description": "持有交易日数列表，如 [1, 3, 5]。"},
                "start_date": {"type": "string", "description": "可选，信号起始日期 YYYYMMDD 或 YYYY-MM-DD。"},
                "end_date": {"type": "string", "description": "可选，信号截止日期 YYYYMMDD 或 YYYY-MM-DD。"},
                "up_ratio_min": {"type": "number", "description": "可选，T 日全市场上涨家数占比下限（%），如 45。"},
                "up_ratio_max": {"type": "number", "description": "可选，T 日全市场上涨家数占比上限（%），如 30 用于测试冰点环境。"},
                "limit_up_min": {"type": "integer", "description": "可选，T 日全市场涨停家数下限。"},
                "limit_up_max": {"type": "integer", "description": "可选，T 日全市场涨停家数上限。"},
                "max_rank": {"type": "integer", "description": "可选，仅取池内前 N 名样本。"},
                "cost_bps": {"type": "number", "description": "双边交易成本与滑点估算（基点 bps，默认 25 即 0.25%）。", "default": 25.0},
            },
        },
        "handler": lambda args: run_pool_event_study(
            pool=str(args.get("pool") or "rps"),
            horizon_days=args.get("horizon_days"),
            start_date=args.get("start_date"),
            end_date=args.get("end_date"),
            up_ratio_min=float(args["up_ratio_min"]) if args.get("up_ratio_min") is not None else None,
            up_ratio_max=float(args["up_ratio_max"]) if args.get("up_ratio_max") is not None else None,
            limit_up_min=int(args["limit_up_min"]) if args.get("limit_up_min") is not None else None,
            limit_up_max=int(args["limit_up_max"]) if args.get("limit_up_max") is not None else None,
            max_rank=int(args["max_rank"]) if args.get("max_rank") is not None else None,
            cost_bps=float(args.get("cost_bps", 25.0) or 25.0),
        ),
    },
    {
        "name": "get_methodology_and_lint",
        "description": (
            "双功能纪律工具：(1) action='search' 检索站内 181 篇实战复盘方法论与 5 大交易风格 Playbook 模板；"
            "(2) action='lint' 对 Agent 撰写的个股研报或策略草稿做反幻觉与纪律质检，拦截主观黑话并检查是否写明触发条件、失效条件与风险边界。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {"type": "string", "enum": ["search", "lint"], "description": "'search' 查方法论/模板，'lint' 质检研报草稿。", "default": "search"},
                "query": {"type": "string", "description": "search 模式关键词或篇号（如 '#128'、'二板'、'MA6'）。"},
                "style": {"type": "string", "description": "search 模式按交易风格过滤（trend/reversal/relay/fundamental/etf）。"},
                "draft_text": {"type": "string", "description": "lint 模式待检研报或复盘文本。"},
                "limit": {"type": "integer", "description": "search 模式最多返回方法论条数（1-15，默认 5）。", "default": 5},
            },
        },
        "handler": lambda args: get_methodology_and_lint(
            action=str(args.get("action") or "search"),
            query=args.get("query"),
            style=args.get("style"),
            draft_text=args.get("draft_text"),
            limit=int(args.get("limit", 5) or 5),
        ),
    },
]

TOOL_MAP: dict[str, dict[str, Any]] = {t["name"]: t for t in TOOL_SPECS}


def list_openai_tools() -> list[dict[str, Any]]:
    """Return OpenAI / DeepSeek function-calling compatible tool definitions."""
    return [
        {
            "type": "function",
            "function": {
                "name": t["name"],
                "description": t["description"],
                "parameters": t["inputSchema"],
            },
        }
        for t in TOOL_SPECS
    ]


def dispatch_tool(name: str, arguments: dict[str, Any] | None = None) -> dict[str, Any]:
    spec = TOOL_MAP.get(name)
    if not spec:
        raise KeyError(f"Unknown tool: {name}")
    return spec["handler"](arguments or {})
