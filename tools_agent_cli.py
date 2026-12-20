"""Lightweight CLI for calling Chilam Club Agent tools (local in-process or over HTTP).

Designed for terminal-based coding agents & DeepSeek harnesses that invoke shell tools.

Examples:
  python tools_agent_cli.py regime
  python tools_agent_cli.py pools --pool pool_10am_first --limit 10
  python tools_agent_cli.py abnormal --symbol 300703 --index-chg 0
  python tools_agent_cli.py dossier --symbol 002242
  python tools_agent_cli.py backtest --pool rps --up-min 45 --horizons 1,3,5
  python tools_agent_cli.py methodology --query "#128"
  python tools_agent_cli.py lint --text "截至2026-12-02收盘，主力洗盘必然涨停..."
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
import time
from typing import Any

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def _dispatch(tool_name: str, args: dict[str, Any], base_url: str | None, api_key: str | None) -> dict[str, Any]:
    if base_url:
        import requests
        headers = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        resp = requests.post(
            f"{base_url.rstrip('/')}/api/agent/v1/call/{tool_name}",
            headers=headers,
            json=args,
            timeout=30,
        )
        resp.raise_for_status()
        return resp.json()

    from api import agent_core
    return agent_core.dispatch_tool(tool_name, args)


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description="Chilam Club Agent CLI")
    parser.add_argument("--base-url", default=os.environ.get("CHILAM_BASE_URL", ""), help="Optional HTTP base URL (e.g. http://127.0.0.1:8000). Default: local in-process.")
    parser.add_argument("--api-key", default=os.environ.get("CHILAM_AGENT_API_KEY", ""), help="Optional Bearer API key for remote HTTP mode.")

    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--base-url", default=argparse.SUPPRESS)
    common.add_argument("--api-key", default=argparse.SUPPRESS)

    sub = parser.add_subparsers(dest="cmd", required=True)

    p_reg = sub.add_parser("regime", parents=[common], help="Get market regime & relay temperature fingerprint")
    p_reg.add_argument("--date", default=None)
    p_reg.add_argument("--no-capital", action="store_true")

    p_pool = sub.add_parser("pools", help="Get THS theme attribution, ladder, and strategy pools")
    p_pool.add_argument("--date", default=None)
    p_pool.add_argument("--pool", default=None)
    p_pool.add_argument("--theme", default=None)
    p_pool.add_argument("--limit", type=int, default=15)

    p_abn = sub.add_parser("abnormal", help="Calculate A-share abnormal fluctuation boundaries")
    p_abn.add_argument("--symbol", default=None)
    p_abn.add_argument("--asof", default=None)
    p_abn.add_argument("--index-chg", type=float, default=0.0)
    p_abn.add_argument("--daily-chg", type=float, default=None)
    p_abn.add_argument("--no-candidates", action="store_true")

    p_dos = sub.add_parser("dossier", help="Get compact holographic stock dossier")
    p_dos.add_argument("--symbol", required=True)
    p_dos.add_argument("--live", action="store_true")
    p_dos.add_argument("--news", action="store_true")
    p_dos.add_argument("--lhb", action="store_true")

    p_bt = sub.add_parser("backtest", help="Run Point-in-Time regime-conditioned pool event study")
    p_bt.add_argument("--pool", default="rps")
    p_bt.add_argument("--horizons", default="1,3,5")
    p_bt.add_argument("--start", default=None)
    p_bt.add_argument("--end", default=None)
    p_bt.add_argument("--up-min", type=float, default=None)
    p_bt.add_argument("--up-max", type=float, default=None)
    p_bt.add_argument("--lu-min", type=int, default=None)
    p_bt.add_argument("--lu-max", type=int, default=None)
    p_bt.add_argument("--max-rank", type=int, default=None)
    p_bt.add_argument("--cost-bps", type=float, default=25.0)

    p_meth = sub.add_parser("methodology", help="Search 181 methodology & strategy playbooks")
    p_meth.add_argument("--query", default=None)
    p_meth.add_argument("--style", default=None)
    p_meth.add_argument("--limit", type=int, default=5)

    p_lint = sub.add_parser("lint", help="Lint a research note draft for anti-hallucination discipline")
    p_lint.add_argument("--text", required=True)

    p_watch = sub.add_parser("watch", help="Semi-realtime intraday sentinel (supports zero-token --loop)")
    p_watch.add_argument("--watchlist", default="", help="Comma-separated codes/names, e.g. 300703,002242")
    p_watch.add_argument("--rule", action="append", default=[], help="Repeatable rule: '300703:above=19.5,below=17.2'")
    p_watch.add_argument("--session-id", default="local-watch")
    p_watch.add_argument("--temp-delta", type=float, default=10.0)
    p_watch.add_argument("--broken-rate", type=float, default=30.0)
    p_watch.add_argument("--abnormal-room", type=float, default=2.0)
    p_watch.add_argument("--no-live", action="store_true")
    p_watch.add_argument("--only-if-alert", action="store_true")
    p_watch.add_argument("--loop", type=int, default=0, help="Poll interval in seconds (e.g. 300 for 5-min watch)")
    p_watch.add_argument("--exit-on-alert", action="store_true", help="Exit immediately once should_wake_agent is true")

    p_news = sub.add_parser("news", help="Live fast news, 7d archive, official notices & catalyst-to-market grounding")
    p_news.add_argument("--query", default=None)
    p_news.add_argument("--symbol", default=None)
    p_news.add_argument("--no-ground", action="store_true")
    p_news.add_argument("--limit", type=int, default=15)

    p_fund = sub.add_parser("fundamental", parents=[common], help="Tushare quarterly financials, PE band, notices & macro ERP")
    p_fund.add_argument("--symbol", default=None)
    p_fund.add_argument("--pe-years", type=int, default=3)
    p_fund.add_argument("--no-macro", action="store_true")
    p_fund.add_argument("--gurus", action="store_true")

    p_wf = sub.add_parser("workflow", parents=[common], help="One-shot parallel research workflow")
    p_wf.add_argument("--type", dest="wf_type", choices=("daily_review", "stock_deep_dive", "pool_audit"), default="daily_review")
    p_wf.add_argument("--symbol", default=None)
    p_wf.add_argument("--pool", default="rps")
    p_wf.add_argument("--watchlist", default="")

    p_rad = sub.add_parser("radar", parents=[common], help="Institution radar: futures basis, broad ETF flows & liquidity stress")
    p_rad.add_argument("--rebalance", action="store_true")
    p_rad.add_argument("--index", default="000300.SH")

    p_cb = sub.add_parser("convertible", parents=[common], help="Convertible bond hub: active ranking, double-low, dip & 10-day top2 stats")
    p_cb.add_argument("--sort", dest="sort_by", choices=("amount", "pct_chg", "double_low", "amount_ratio", "dip"), default="amount")
    p_cb.add_argument("--class", dest="bond_class", choices=("A", "B", "C", "N"), default=None)
    p_cb.add_argument("--min-amount", type=float, default=0.0)
    p_cb.add_argument("--max-dl", type=float, default=None)
    p_cb.add_argument("--symbol", default=None)
    p_cb.add_argument("--no-patterns", action="store_true")
    p_cb.add_argument("--limit", type=int, default=15)

    ns = parser.parse_args(argv)
    base_url = ns.base_url.strip() or None
    api_key = ns.api_key.strip() or None

    if ns.cmd == "regime":
        out = _dispatch("get_market_regime", {"trade_date": ns.date, "include_capital": not ns.no_capital}, base_url, api_key)
    elif ns.cmd == "pools":
        out = _dispatch("get_theme_and_pools", {"trade_date": ns.date, "pool": ns.pool, "theme": ns.theme, "limit": ns.limit}, base_url, api_key)
    elif ns.cmd == "abnormal":
        out = _dispatch("calc_abnormal_boundary", {
            "symbol": ns.symbol,
            "asof": ns.asof,
            "assume_index_chg": ns.index_chg,
            "assume_daily_chg": ns.daily_chg,
            "include_candidates": not ns.no_candidates,
        }, base_url, api_key)
    elif ns.cmd == "dossier":
        out = _dispatch("get_stock_dossier", {
            "symbol": ns.symbol,
            "include_live": ns.live,
            "include_news": ns.news,
            "include_lhb": ns.lhb,
        }, base_url, api_key)
    elif ns.cmd == "backtest":
        horizons = [int(x.strip()) for x in ns.horizons.split(",") if x.strip().isdigit()]
        out = _dispatch("run_pool_event_study", {
            "pool": ns.pool,
            "horizon_days": horizons or [1, 3, 5],
            "start_date": ns.start,
            "end_date": ns.end,
            "up_ratio_min": ns.up_min,
            "up_ratio_max": ns.up_max,
            "limit_up_min": ns.lu_min,
            "limit_up_max": ns.lu_max,
            "max_rank": ns.max_rank,
            "cost_bps": ns.cost_bps,
        }, base_url, api_key)
    elif ns.cmd == "methodology":
        out = _dispatch("get_methodology_and_lint", {"action": "search", "query": ns.query, "style": ns.style, "limit": ns.limit}, base_url, api_key)
    elif ns.cmd == "lint":
        out = _dispatch("get_methodology_and_lint", {"action": "lint", "draft_text": ns.text}, base_url, api_key)
    elif ns.cmd == "watch":
        wl = [x.strip() for x in ns.watchlist.split(",") if x.strip()]
        payload = {
            "watchlist": wl,
            "rules": ns.rule,
            "session_id": ns.session_id,
            "temp_delta_threshold": ns.temp_delta,
            "broken_rate_threshold": ns.broken_rate,
            "abnormal_room_pct": ns.abnormal_room,
            "fetch_live_watchlist": not ns.no_live,
            "only_if_alert": ns.only_if_alert or ns.loop > 0,
        }
        if ns.loop <= 0:
            out = _dispatch("get_intraday_watch", payload, base_url, api_key)
        else:
            while True:
                out = _dispatch("get_intraday_watch", payload, base_url, api_key)
                data = out.get("data") or {}
                if data.get("should_wake_agent"):
                    print(json.dumps(out, ensure_ascii=False, indent=2), flush=True)
                    if ns.exit_on_alert:
                        return 0
                else:
                    print(f"[watch] {data.get('heartbeat') or '静默正常'}", file=sys.stderr, flush=True)
                time.sleep(max(ns.loop, 15))
    elif ns.cmd == "news":
        out = _dispatch("get_news_and_catalysts", {"query": ns.query, "symbol": ns.symbol, "auto_ground": not ns.no_ground, "limit": ns.limit}, base_url, api_key)
    elif ns.cmd == "fundamental":
        out = _dispatch("get_fundamental_valuation", {"symbol": ns.symbol, "pe_years": ns.pe_years, "include_macro": not ns.no_macro, "include_gurus": ns.gurus}, base_url, api_key)
    elif ns.cmd == "workflow":
        wl = [x.strip() for x in ns.watchlist.split(",") if x.strip()]
        out = _dispatch("run_research_workflow", {"workflow": ns.wf_type, "symbol": ns.symbol, "pool": ns.pool, "watchlist": wl}, base_url, api_key)
    elif ns.cmd == "radar":
        out = _dispatch("get_institution_radar", {"include_rebalance": ns.rebalance, "rebalance_index": ns.index}, base_url, api_key)
    elif ns.cmd == "convertible":
        out = _dispatch("get_convertible_bonds", {
            "sort_by": ns.sort_by,
            "bond_class": ns.bond_class,
            "min_amount_yi": ns.min_amount,
            "max_double_low": ns.max_dl,
            "symbol": ns.symbol,
            "include_patterns": not ns.no_patterns,
            "limit": ns.limit,
        }, base_url, api_key)
    else:
        raise SystemExit(2)

    print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
