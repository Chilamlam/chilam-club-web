"""News/Catalyst-to-Market Grounding (Tool #8) & Fundamental/Valuation Hub (Tool #9).

Bridges Chilam Club's existing fast-news feed, 7-day rolling news archive, exchange
notices, zero-hallucination catalyst grounding engine (`api/ai_mining.py`), PE-Band
valuation model (`pe_band.py`), macro ERP/global feeds, and disk-cached Tushare
quarterly financial statements (`fina_indicator`, `income`, `cashflow`, `daily_basic`,
`forecast`).
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, TimeoutError as FuturesTimeout
import datetime as dt
import json
import math
import os
from pathlib import Path
import re
import time
from typing import Any

from api import agent_core, ai_mining, auth_web, industry_drill, resilient_feeds, services, store
from api.store import load_json, norm_symbol, round_num
from data_freshness import norm_date
import pe_band
import pe_band_data

_BASE_CACHE = Path(os.environ.get("QP_CACHE_DIR") or (store.ROOT / "quantplay" / ".cache"))
_FUND_CACHE_DIR = _BASE_CACHE / "agent_fundamentals"
_FUND_CACHE_TTL_SEC = 12 * 3600  # 12h disk cache per stock (financials update quarterly)
_PE_CACHE_TTL_SEC = 12 * 3600


def _read_disk_cache(name: str, ttl_sec: float) -> dict[str, Any] | None:
    p = _FUND_CACHE_DIR / name
    try:
        st = p.stat()
        if time.time() - st.st_mtime > ttl_sec:
            return None
        d = json.loads(p.read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else None
    except Exception:
        return None


def _write_disk_cache(name: str, data: dict[str, Any]) -> None:
    try:
        _FUND_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        p = _FUND_CACHE_DIR / name
        tmp = p.with_suffix(f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(store.sanitize(data), ensure_ascii=False), encoding="utf-8")
        tmp.replace(p)
    except Exception:
        pass


def _tushare_pro():
    auth_web.load_secrets_into_env()
    tok = os.environ.get("QP_TUSHARE_TOKEN") or os.environ.get("TUSHARE_TOKEN") or ""
    if not tok:
        return None
    try:
        import tushare as ts
        return ts.pro_api(tok)
    except Exception:
        return None


def _safe_float(val: Any) -> float | None:
    try:
        f = float(val)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


def _to_yi(val_yuan: Any) -> float | None:
    f = _safe_float(val_yuan)
    return round_num(f / 1e8, 2) if f is not None else None


# ==================== TOOL 8: get_news_and_catalysts ====================

def get_news_and_catalysts(
    query: str | None = None,
    keywords: list[str] | str | None = None,
    symbol: str | None = None,
    ground_industries: list[str] | None = None,
    ground_concepts: list[str] | None = None,
    auto_ground: bool = True,
    limit: int = 15,
    mode: str = "auto",
    hours: int = 24,
) -> dict[str, Any]:
    """Unified News, Official Notices & Catalyst-to-Market Grounding tool.

    - No filters -> latest live fast-news stream from Chilam Club's news radar.
    - `query` / `keywords` -> searches the 7-day rolling fast-news archive + live feed.
    - `symbol` -> fetches stock 7-day news hub + exchange official notices.
    - `ground_industries` / `ground_concepts` or `auto_ground=True` -> grounds news/keywords
      to REAL SW L2 industry signals, concept rotation, live limit-up ladder, RPS, breakouts & ETFs
      (zero server-side LLM cost, zero ticker hallucination).
    """
    limit = min(max(int(limit or 15), 1), 40)
    now_bj = services.beijing_now()
    today_raw = now_bj.strftime("%Y%m%d")

    kw_list: list[str] = []
    if isinstance(keywords, str):
        kw_list.extend([x.strip() for x in re.split(r"[,，、\s]+", keywords) if x.strip()])
    elif isinstance(keywords, list):
        kw_list.extend([str(x).strip() for x in keywords if str(x).strip()])
    if query and str(query).strip():
        for part in re.split(r"[,，、\s]+", str(query).strip()):
            if part and part not in kw_list:
                kw_list.append(part)

    fast_news_block: dict[str, Any] | None = None
    digest_block: dict[str, Any] | None = None
    rolling_search_block: dict[str, Any] | None = None
    stock_news_block: dict[str, Any] | None = None
    notices_block: dict[str, Any] | None = None
    grounding_block: dict[str, Any] | None = None
    mode_norm = str(mode or "auto").strip().lower()

    # 1. Stock-specific 7d news & exchange official notices
    ts_code = ""
    stock_name = ""
    if symbol:
        ts_code, info = agent_core._resolve_symbol_query(symbol)
        stock_name = (info or {}).get("name") or symbol
        if ts_code:
            try:
                nh = industry_drill.get_stock_7d_news_hub(ts_code)
                n_items = nh.get("items") or nh.get("news") or []
                stock_news_block = {
                    "symbol": ts_code,
                    "name": stock_name,
                    "count": len(n_items),
                    "items": [
                        {
                            "time": it.get("time") or it.get("pub_time") or it.get("date"),
                            "title": it.get("title"),
                            "source": it.get("source"),
                            "summary": str(it.get("summary") or it.get("content") or "")[:160],
                        }
                        for it in n_items[:limit]
                    ],
                }
            except Exception as exc:
                stock_news_block = {"symbol": ts_code, "error": str(exc)}

            try:
                nt = resilient_feeds.fetch_stock_notices(ts_code, page_size=min(limit, 15))
                n_rows = nt.get("items") or nt.get("notices") or []
                notices_block = {
                    "symbol": ts_code,
                    "status": nt.get("status"),
                    "count": len(n_rows),
                    "items": [
                        {
                            "date": r.get("date") or r.get("notice_date") or r.get("time"),
                            "title": r.get("title"),
                            "category": r.get("category") or r.get("column") or r.get("type"),
                            "url": r.get("url"),
                        }
                        for r in n_rows[:min(limit, 15)]
                    ],
                }
            except Exception as exc:
                notices_block = {"symbol": ts_code, "error": str(exc)}

            if stock_name and stock_name not in kw_list and len(stock_name) >= 2:
                kw_list.append(stock_name)

    # 2. Live fast news stream (always fetched when no symbol/keywords, or filtered by keywords)
    try:
        fn = resilient_feeds.get_fast_news(force=False, limit=max(limit, 25))
        raw_items = fn.get("items") or []
        if kw_list:
            matched = [
                it for it in raw_items
                if any(
                    kw.casefold() in (
                        str(it.get("title") or "") + " " + str(it.get("summary") or "") + " " + str(it.get("content") or "")
                    ).casefold()
                    for kw in kw_list
                )
            ]
            shown = matched[:limit]
        else:
            shown = raw_items[:limit]
        fast_news_block = {
            "source": fn.get("source") or "站内实时快讯",
            "updated_at": fn.get("updated_at") or fn.get("fetched_at"),
            "total_fetched": len(raw_items),
            "returned": len(shown),
            "items": [
                {
                    "time": it.get("time") or it.get("pub_time"),
                    "title": it.get("title"),
                    "content": str(it.get("content") or it.get("summary") or "")[:220],
                    "level": it.get("level") or it.get("importance"),
                    "source": it.get("source"),
                }
                for it in shown
            ],
        }
    except Exception as exc:
        fast_news_block = {"error": str(exc)}

    # 2.5 High-impact N-hour market news digest (always included on digest mode or unfiltered market news scan)
    if mode_norm == "digest" or (not kw_list and not symbol):
        try:
            digest_block = resilient_feeds.get_news_digest(hours=hours, limit=limit)
        except Exception as exc:
            digest_block = {"error": str(exc)}

    # 3. 7-day rolling news archive search when keywords provided
    if kw_list:
        try:
            rs = resilient_feeds.search_rolling_7d_news(kw_list, limit=limit)
            r_items = rs.get("items") or []
            rolling_search_block = {
                "keywords": kw_list,
                "archive_count": rs.get("archive_count"),
                "updated_at": rs.get("updated_at"),
                "count": len(r_items),
                "items": [
                    {
                        "time": it.get("time") or it.get("pub_time"),
                        "title": it.get("title"),
                        "content": str(it.get("summary") or it.get("content") or "")[:200],
                        "source": it.get("source"),
                        "matched_keyword": it.get("matched_keyword"),
                    }
                    for it in r_items[:limit]
                ],
            }
        except Exception as exc:
            rolling_search_block = {"keywords": kw_list, "error": str(exc)}

    # 4. Zero-hallucination Catalyst-to-Market Grounding (news -> real industries/concepts/ladder/RPS/ETFs)
    should_ground = bool(ground_industries or ground_concepts or (auto_ground and kw_list))
    if should_ground:
        try:
            extraction = {
                "sw_industries": list(ground_industries or kw_list),
                "concepts": list(ground_concepts or kw_list),
                "stock_keywords": list(kw_list),
                "etf_keywords": list(kw_list),
            }
            grounded = ai_mining.ground_catalyst_to_market(extraction)
            grounding_block = {
                "query_terms": extraction,
                "price_vs_news": grounded.get("price_vs_news"),
                "matched_industries": (grounded.get("matched_industries") or [])[:8],
                "matched_concepts": (grounded.get("matched_concepts") or [])[:8],
                "matched_ladder_stocks": (grounded.get("ladder_matches") or [])[:10],
                "matched_trend_stocks": (grounded.get("trend_matches") or [])[:12],
                "matched_etfs": (grounded.get("etf_matches") or [])[:6],
                "matched_universe_stocks": (grounded.get("universe_matches") or [])[:8],
                "has_live_quotes": bool(grounded.get("has_live")),
                "note": "以上映射全部来自站内真实申万行业、概念轮动、涨停梯队、RPS/突破池与 ETF，零模型编造代码；请优先对照 price_vs_news 判断消息是否已被盘面提前定价。",
            }
        except Exception as exc:
            grounding_block = {"error": str(exc)}

    asof_str = str((fast_news_block or {}).get("updated_at") or now_bj.strftime("%Y-%m-%d %H:%M:%S"))
    exp_trade_date, _ = agent_core._expected_trade_date(now_bj)
    return agent_core._envelope(
        {
            "fast_news": fast_news_block,
            "digest_24h": digest_block,
            "rolling_7d_search": rolling_search_block,
            "stock_news_7d": stock_news_block,
            "official_notices": notices_block,
            "market_grounding": grounding_block,
        },
        asof=asof_str,
        trade_date=exp_trade_date or today_raw,
        provenance="fast_news_notices_and_market_grounding",
        is_live_data=True,
        caveats=[
            "快讯与新闻属于公开舆情/公告事实，消息利好不等于股价必然上涨，必须结合 market_grounding 的盘面真实涨跌与承接交叉验证。",
            "交易所官方公告以披露日为准，请警惕业绩预告下修、减持、问询函及澄清类公告风险。",
        ],
    )


# ==================== TOOL 9: get_fundamental_valuation ====================

def _fetch_tushare_fundamentals(ts_code: str) -> dict[str, Any]:
    """Fetch & 12h-cache quarterly financials, cashflow, daily valuation & forecast via Tushare."""
    cache_name = f"ts_fund_{ts_code.replace('.', '_')}.json"
    cached = _read_disk_cache(cache_name, _FUND_CACHE_TTL_SEC)
    if cached is not None:
        return {**cached, "cached": True}

    pro = _tushare_pro()
    if pro is None:
        return {
            "status": "unavailable",
            "reason": "当前环境未配置 TUSHARE_TOKEN（本地开发模式）；线上生产环境已自动接入 Tushare 财报三表与业绩预告。",
        }

    errors: list[str] = []
    # 1-5: Parallelize independent Tushare endpoints (cuts cold latency ~5x)
    def _q_fina():
        out: dict[str, dict[str, Any]] = {}
        df = pro.fina_indicator(
            ts_code=ts_code,
            fields="ts_code,ann_date,end_date,eps,roe,roe_dt,grossprofit_margin,netprofit_margin,debt_to_assets,current_ratio,ocfps,tr_yoy,netprofit_yoy,dt_netprofit_yoy",
        )
        if df is not None and not df.empty:
            df = df.sort_values(["end_date", "ann_date"], ascending=[False, False]).drop_duplicates("end_date", keep="first")
            for r in df.head(8).to_dict("records"):
                out[str(r["end_date"])] = r
        return out

    def _q_income():
        out: dict[str, dict[str, Any]] = {}
        df = pro.income(
            ts_code=ts_code,
            fields="ts_code,ann_date,end_date,report_type,total_revenue,revenue,n_income,n_income_attr_p",
        )
        if df is not None and not df.empty:
            if "report_type" in df.columns:
                c1 = df[df["report_type"].astype(str) == "1"]
                if not c1.empty:
                    df = c1
            df = df.sort_values(["end_date", "ann_date"], ascending=[False, False]).drop_duplicates("end_date", keep="first")
            for r in df.head(8).to_dict("records"):
                out[str(r["end_date"])] = r
        return out

    def _q_cashflow():
        out: dict[str, dict[str, Any]] = {}
        df = pro.cashflow(
            ts_code=ts_code,
            fields="ts_code,ann_date,end_date,report_type,n_cashflow_act,c_pay_acq_const_fiolta,free_cashflow",
        )
        if df is not None and not df.empty:
            if "report_type" in df.columns:
                c1 = df[df["report_type"].astype(str) == "1"]
                if not c1.empty:
                    df = c1
            df = df.sort_values(["end_date", "ann_date"], ascending=[False, False]).drop_duplicates("end_date", keep="first")
            for r in df.head(8).to_dict("records"):
                out[str(r["end_date"])] = r
        return out

    def _q_daily_basic():
        df = pro.daily_basic(
            ts_code=ts_code,
            limit=3,
            fields="ts_code,trade_date,pe,pe_ttm,pb,ps,ps_ttm,dv_ratio,dv_ttm,total_mv,circ_mv",
        )
        if df is not None and not df.empty:
            r = df.sort_values("trade_date", ascending=False).iloc[0].to_dict()
            # Tushare daily_basic total_mv/circ_mv are in 万元 -> divide by 1e4 for 亿元
            tmv = _safe_float(r.get("total_mv"))
            cmv = _safe_float(r.get("circ_mv"))
            return {
                "trade_date": agent_core._fmt_date(r.get("trade_date")),
                "pe_ttm": round_num(_safe_float(r.get("pe_ttm")), 2),
                "pe_static": round_num(_safe_float(r.get("pe")), 2),
                "pb": round_num(_safe_float(r.get("pb")), 2),
                "ps_ttm": round_num(_safe_float(r.get("ps_ttm")), 2),
                "dividend_yield_ttm_pct": round_num(_safe_float(r.get("dv_ttm")), 2),
                "total_mv_yi": round_num(tmv / 1e4, 2) if tmv is not None else None,
                "circ_mv_yi": round_num(cmv / 1e4, 2) if cmv is not None else None,
            }
        return None

    def _q_forecast():
        out: list[dict[str, Any]] = []
        df = pro.forecast(
            ts_code=ts_code,
            fields="ts_code,ann_date,end_date,type,p_change_min,p_change_max,summary",
        )
        if df is not None and not df.empty:
            df = df.sort_values(["ann_date", "end_date"], ascending=[False, False]).drop_duplicates(["end_date", "type"], keep="first")
            for r in df.head(3).to_dict("records"):
                out.append({
                    "end_date": agent_core._fmt_date(r.get("end_date")),
                    "ann_date": agent_core._fmt_date(r.get("ann_date")),
                    "type": r.get("type"),
                    "p_change_min_pct": round_num(_safe_float(r.get("p_change_min")), 1),
                    "p_change_max_pct": round_num(_safe_float(r.get("p_change_max")), 1),
                    "summary": str(r.get("summary") or "")[:140],
                })
        return out

    fi_by_end: dict[str, dict[str, Any]] = {}
    inc_by_end: dict[str, dict[str, Any]] = {}
    cf_by_end: dict[str, dict[str, Any]] = {}
    daily_val: dict[str, Any] | None = None
    forecasts: list[dict[str, Any]] = []

    ex_ts = ThreadPoolExecutor(max_workers=5)
    try:
        futs = {
            "fina_indicator": ex_ts.submit(_q_fina),
            "income": ex_ts.submit(_q_income),
            "cashflow": ex_ts.submit(_q_cashflow),
            "daily_basic": ex_ts.submit(_q_daily_basic),
            "forecast": ex_ts.submit(_q_forecast),
        }
        for label, fut in futs.items():
            try:
                val = fut.result(timeout=12)
                if label == "fina_indicator":
                    fi_by_end = val or {}
                elif label == "income":
                    inc_by_end = val or {}
                elif label == "cashflow":
                    cf_by_end = val or {}
                elif label == "daily_basic":
                    daily_val = val
                elif label == "forecast":
                    forecasts = val or []
            except FuturesTimeout:
                errors.append(f"{label}:timeout")
            except Exception as exc:
                errors.append(f"{label}:{type(exc).__name__}")
    finally:
        ex_ts.shutdown(wait=False, cancel_futures=True)

    # Merge into unified quarterly timeline (strictly keeping ann_date for Point-in-Time awareness!)
    all_ends = sorted(set(fi_by_end) | set(inc_by_end) | set(cf_by_end), reverse=True)[:8]
    quarters: list[dict[str, Any]] = []
    for ed in all_ends:
        fi = fi_by_end.get(ed) or {}
        inc = inc_by_end.get(ed) or {}
        cf = cf_by_end.get(ed) or {}
        rev_yi = _to_yi(inc.get("revenue") or inc.get("total_revenue"))
        np_attr_yi = _to_yi(inc.get("n_income_attr_p") or inc.get("n_income"))
        ocf_yi = _to_yi(cf.get("n_cashflow_act"))
        capex_yi = _to_yi(cf.get("c_pay_acq_const_fiolta"))
        fcf_raw = _to_yi(cf.get("free_cashflow"))
        fcf_est = fcf_raw if fcf_raw is not None else (
            round_num(ocf_yi - capex_yi, 2) if (ocf_yi is not None and capex_yi is not None) else None
        )
        ocf_to_np = round_num(ocf_yi / np_attr_yi, 2) if (ocf_yi is not None and np_attr_yi is not None and abs(np_attr_yi) > 1e-4) else None
        ann = str(fi.get("ann_date") or inc.get("ann_date") or cf.get("ann_date") or "")
        quarters.append({
            "end_date": agent_core._fmt_date(ed),
            "ann_date": agent_core._fmt_date(ann),
            "revenue_yi": rev_yi,
            "revenue_yoy_pct": round_num(_safe_float(fi.get("tr_yoy")), 2),
            "net_profit_attr_yi": np_attr_yi,
            "net_profit_yoy_pct": round_num(_safe_float(fi.get("netprofit_yoy")), 2),
            "dt_netprofit_yoy_pct": round_num(_safe_float(fi.get("dt_netprofit_yoy")), 2),
            "eps": round_num(_safe_float(fi.get("eps")), 3),
            "roe_pct": round_num(_safe_float(fi.get("roe")), 2),
            "roe_dt_pct": round_num(_safe_float(fi.get("roe_dt")), 2),
            "gross_margin_pct": round_num(_safe_float(fi.get("grossprofit_margin")), 2),
            "net_margin_pct": round_num(_safe_float(fi.get("netprofit_margin")), 2),
            "debt_to_assets_pct": round_num(_safe_float(fi.get("debt_to_assets")), 2),
            "current_ratio": round_num(_safe_float(fi.get("current_ratio")), 2),
            "ocf_yi": ocf_yi,
            "capex_yi": capex_yi,
            "fcf_est_yi": fcf_est,
            "ocf_to_net_profit": ocf_to_np,
        })

    # Deterministic Fundamental Quality / Red-Flag Check (goose playbook: "增长由谁付钱，现金能否收回")
    red_flags: list[str] = []
    if quarters:
        q0 = quarters[0]
        if q0.get("net_profit_attr_yi") is not None and q0["net_profit_attr_yi"] > 0 and q0.get("ocf_yi") is not None and q0["ocf_yi"] < 0:
            red_flags.append(f"最新一期({q0['end_date']})账面归母净利为正({q0['net_profit_attr_yi']}亿)，但经营性现金流为负({q0['ocf_yi']}亿)，需核查盈利收现质量。")
        if q0.get("revenue_yoy_pct") is not None and q0["revenue_yoy_pct"] < -10:
            red_flags.append(f"最新一期({q0['end_date']})营收同比下滑 {q0['revenue_yoy_pct']}%。")
        if q0.get("dt_netprofit_yoy_pct") is not None and q0["dt_netprofit_yoy_pct"] < -30:
            red_flags.append(f"最新一期({q0['end_date']})扣非净利润同比下滑 {q0['dt_netprofit_yoy_pct']}%。")
        if q0.get("debt_to_assets_pct") is not None and q0["debt_to_assets_pct"] >= 70:
            red_flags.append(f"资产负债率偏高（{q0['debt_to_assets_pct']}%），需核查偿债与再融资约束。")
        if q0.get("current_ratio") is not None and q0["current_ratio"] < 1.0:
            red_flags.append(f"流动比率低于 1（{q0['current_ratio']}），存在短期流动性压力。")
    if daily_val and daily_val.get("pe_ttm") is not None and daily_val["pe_ttm"] > 100:
        red_flags.append(f"当前 PE(TTM) 达 {daily_val['pe_ttm']} 倍，高估值对盈利兑现高度敏感。")

    result = {
        "status": "ok" if (quarters or daily_val) else "empty",
        "source": "Tushare (fina_indicator / income / cashflow / daily_basic / forecast)",
        "fetched_at": services.beijing_now().strftime("%Y-%m-%d %H:%M:%S"),
        "daily_valuation": daily_val,
        "quarterly_financials": quarters,
        "earnings_forecasts": forecasts,
        "quality_red_flags": red_flags,
        "errors": errors,
    }
    if result["status"] == "ok":
        _write_disk_cache(cache_name, result)
    return result


def _fetch_pe_band_summary(ts_code: str, years: int = 3) -> dict[str, Any]:
    """Compute historical PE(TTM) percentile band via existing pe_band_data + pe_band."""
    years = min(max(int(years or 3), 1), 10)
    cache_name = f"pe_band_{ts_code.replace('.', '_')}_{years}y.json"
    cached = _read_disk_cache(cache_name, _PE_CACHE_TTL_SEC)
    if cached is not None:
        return {**cached, "cached": True}

    aw_sym = agent_core._to_aw_symbol(ts_code)
    if not re.fullmatch(r"(sh|sz)\d{6}", aw_sym):
        return {"status": "unsupported", "reason": "历史 PE Band 目前支持沪深 A 股。"}

    try:
        end_d = pe_band.completed_cutoff("A")
        start_d = pe_band.window_start(end_d, years)
        rows = pe_band_data.fetch_a_history(aw_sym, start_d, end_d)
        clean = pe_band.clean_history(rows, ("close", "pe_ttm"))
        if clean.empty:
            return {"status": "empty", "reason": "未取得有效历史 PE(TTM) 序列。"}
        # Build summary & percentile
        pos_pe = clean["pe_ttm"][clean["pe_ttm"] > 0]
        latest = clean.iloc[-1]
        cur_pe = _safe_float(latest["pe_ttm"])
        cur_close = _safe_float(latest["close"])
        pct_rank = None
        if cur_pe is not None and cur_pe > 0 and len(pos_pe) >= 20:
            pct_rank = round_num(float((pos_pe <= cur_pe).mean() * 100.0), 1)
        quantiles = {}
        if len(pos_pe) >= 20:
            for qlabel, qv in (("p10", 0.10), ("p25", 0.25), ("p50", 0.50), ("p75", 0.75), ("p90", 0.90)):
                quantiles[qlabel] = round_num(float(pos_pe.quantile(qv)), 2)

        # Implied reference prices at historical PE quantiles (holding current EPS constant)
        implied_prices = {}
        if cur_pe and cur_pe > 0 and cur_close and cur_close > 0:
            eps_ttm = cur_close / cur_pe
            for qlabel, qpe in quantiles.items():
                if qpe is not None:
                    implied_prices[qlabel] = round_num(eps_ttm * qpe, 2)

        out = {
            "status": "ok",
            "window_years": years,
            "sample_days": int(len(clean)),
            "positive_pe_days": int(len(pos_pe)),
            "asof_date": str(latest["date"])[:10],
            "latest_close": round_num(cur_close, 2),
            "latest_pe_ttm": round_num(cur_pe, 2),
            "pe_percentile_pct": pct_rank,
            "pe_quantiles": quantiles,
            "implied_price_at_quantiles": implied_prices,
            "note": "历史 PE 分位基于公开东财历史估值数据计算，不代表未来盈利恒定或目标价。",
        }
        _write_disk_cache(cache_name, out)
        return out
    except Exception as exc:
        return {"status": "error", "reason": str(exc)[:180]}


def get_fundamental_valuation(
    symbol: str | None = None,
    pe_years: int = 3,
    include_macro: bool = True,
    include_notices: bool = True,
    include_gurus: bool = False,
) -> dict[str, Any]:
    """Fundamental & Valuation Research Hub (Tushare financials + PE Band + Notices + Macro ERP)."""
    now_bj = services.beijing_now()
    stock_section: dict[str, Any] | None = None
    macro_section: dict[str, Any] | None = None
    gurus_section: list[dict[str, Any]] | None = None
    primary_date = now_bj.strftime("%Y%m%d")

    # Run stock-level and macro-level upstream feeds concurrently to keep cold latency < 10s
    ts_code = ""
    name = ""
    industry = ""
    if symbol:
        ts_code, info = agent_core._resolve_symbol_query(symbol)
        if not ts_code:
            return agent_core._envelope(
                {"found": False, "query": symbol},
                asof="",
                trade_date="",
                provenance="fundamental_valuation_hub",
                data_quality="missing",
                caveats=["未匹配到该股票代码或名称。"],
            )
        name = (info or {}).get("name") or symbol
        industry = (info or {}).get("industry") or ""

    want_macro = bool(include_macro or not symbol)
    ex = ThreadPoolExecutor(max_workers=6)
    try:
        f_ts = ex.submit(_fetch_tushare_fundamentals, ts_code) if ts_code else None
        f_pe = ex.submit(_fetch_pe_band_summary, ts_code, pe_years) if ts_code else None
        f_lq = ex.submit(resilient_feeds.fetch_live_quote, ts_code) if ts_code else None
        f_nt = ex.submit(resilient_feeds.fetch_stock_notices, ts_code, 10) if (ts_code and include_notices) else None
        f_erp = ex.submit(resilient_feeds.get_erp_history, "000300", False) if want_macro else None
        f_ga = ex.submit(resilient_feeds.get_global_assets, False) if want_macro else None

        if ts_code:
            try:
                ts_fin = f_ts.result(timeout=14)
            except Exception as exc:
                ts_fin = {"status": "timeout_or_error", "reason": str(exc)[:120]}
            try:
                pe_hist = f_pe.result(timeout=10)
            except Exception as exc:
                pe_hist = {"status": "timeout_or_error", "reason": str(exc)[:120]}

            live_val = None
            try:
                lq = f_lq.result(timeout=6)
                if lq.get("status") == "ok":
                    live_val = {
                        "price": lq.get("price"),
                        "pct_chg": lq.get("pct_chg"),
                        "pe_ttm": lq.get("pe_ttm"),
                        "pb": lq.get("pb"),
                        "circ_mv_yi": lq.get("circ_mv_yi"),
                        "total_mv_yi": lq.get("total_mv_yi"),
                        "quote_time": lq.get("quote_time"),
                    }
            except Exception:
                pass

            ind_sig = load_json("data/industry_signal/signal.json", {})
            ind_ctx = None
            if industry:
                for r in ind_sig.get("rows") or ind_sig.get("industries") or []:
                    if industry in str(r.get("name") or "") or str(r.get("name") or "") in industry:
                        ind_ctx = {
                            "data_date": agent_core._fmt_date(ind_sig.get("date")),
                            "industry_name": r.get("name"),
                            "l1_name": r.get("l1_name"),
                            "mv_share_pct": round_num(r.get("mv_share"), 2),
                            "mv_250d_percentile": round_num(r.get("mv_pct"), 1),
                            "amt_20d_percentile": round_num(r.get("amt_pct"), 1),
                            "float_mv_yi": round_num(r.get("float_mv_yi"), 1),
                        }
                        break

            notices = None
            if f_nt is not None:
                try:
                    nt = f_nt.result(timeout=8)
                    rows = nt.get("items") or nt.get("notices") or []
                    notices = [
                        {"date": r.get("date") or r.get("notice_date"), "title": r.get("title"), "category": r.get("category") or r.get("column")}
                        for r in rows[:10]
                    ]
                except Exception as exc:
                    notices = [{"error": str(exc)[:100]}]

            stock_section = {
                "found": True,
                "code": ts_code,
                "name": name,
                "industry": industry,
                "live_valuation": live_val,
                "tushare_financials": ts_fin,
                "pe_band_history": pe_hist,
                "industry_crowding_context": ind_ctx,
                "official_notices": notices,
            }
            dv_date = ((ts_fin.get("daily_valuation") or {}).get("trade_date") or pe_hist.get("asof_date") or "")
            if dv_date:
                primary_date = norm_date(dv_date) or primary_date

        if want_macro:
            erp_summary = None
            try:
                erp = f_erp.result(timeout=10)
                latest_erp = erp.get("latest") or ((erp.get("series") or [None])[-1] if isinstance(erp.get("series"), list) else None)
                erp_summary = {
                    "index": "沪深300 (000300)",
                    "latest": latest_erp,
                    "stats": erp.get("stats"),
                }
            except Exception as exc:
                erp_summary = {"error": str(exc)[:100]}

            global_summary = None
            try:
                ga = f_ga.result(timeout=10)
                items = ga.get("items") or ga.get("assets") or []
                if isinstance(items, dict):
                    items = list(items.values())
                global_summary = {
                    "updated_at": ga.get("fetched_at") or ga.get("updated_at"),
                    "copper_gold_ratio": ga.get("copper_gold_ratio"),
                    "items": [
                        {"name": it.get("name"), "price": it.get("price"), "pct_chg": it.get("pct_chg")}
                        for it in items[:12]
                        if isinstance(it, dict)
                    ],
                }
            except Exception as exc:
                global_summary = {"error": str(exc)[:100]}

            ind_sig = load_json("data/industry_signal/signal.json", {})
            macro_section = {
                "equity_risk_premium_hs300": erp_summary,
                "global_assets": global_summary,
                "low_crowding_industry_signals": {
                    "data_date": agent_core._fmt_date(ind_sig.get("date")),
                    "hits_count": ind_sig.get("hits_count"),
                    "picks": (ind_sig.get("picks") or [])[:10],
                },
            }
    finally:
        ex.shutdown(wait=False, cancel_futures=True)

    if include_gurus:
        try:
            tb_g = services.get_toolbox_data("gurus", {})
            gurus_section = [
                {
                    "id": g.get("id"),
                    "name": g.get("name"),
                    "company": g.get("company"),
                    "style": g.get("style"),
                    "top5_holdings": (g.get("holdings") or [])[:5],
                }
                for g in (tb_g.get("gurus") or [])
            ]
        except Exception:
            gurus_section = []

    return agent_core._envelope(
        {
            "stock": stock_section,
            "macro_and_industry": macro_section,
            "guru_13f_disclosures": gurus_section,
            "research_boundaries": {
                "covered": "实时PE/PB/PS/股息率、近8季财报三表核心指标(营收/净利/扣非/ROE/毛利率/负债率/经营现金流/自由现金流估算/净现比)、业绩预告、历史PE分位带、交易所官方公告、沪深300股债性价比ERP、全球资产与124个申万二级行业拥挤度。",
                "not_covered": "暂未收录券商一致盈利预测、卖方研报纪要、客户集中度与应收账款账龄附注，深度尽调请核对财报原文。",
            },
        },
        asof=now_bj.strftime("%Y-%m-%d %H:%M:%S") if not symbol else agent_core._fmt_date(primary_date),
        trade_date=primary_date,
        provenance="fundamental_valuation_and_tushare_financials",
        freshness_verdict="current_eod" if symbol else "current_live",
        caveats=[
            "财务指标按公告披露日(ann_date)与报告期(end_date)严格区分；历史 PE 分位与估值带不构成目标价或买入建议。",
            "大师 13F 持仓存在法定季度申报滞后，仅作长期风格观察，不可作为即时跟单依据。",
        ],
    )
