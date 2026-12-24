"""Unit & HTTP/MCP protocol tests for Chilam Club Agent-Native Hub (Phase 1)."""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import sys
import unittest
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from api import agent_core
from api.app import app


class _MiniASGIClient:
    """Zero-dependency ASGI caller so tests run without httpx."""

    def __init__(self, asgi_app):
        self._app = asgi_app

    def request(self, method: str, path: str, *, json_body=None, headers: dict[str, str] | None = None):
        parsed = urlsplit(path)
        body_bytes = json.dumps(json_body, ensure_ascii=False).encode("utf-8") if json_body is not None else b""
        hdrs = [(b"host", b"127.0.0.1:8000")]
        if json_body is not None:
            hdrs.append((b"content-type", b"application/json"))
        for k, v in (headers or {}).items():
            hdrs.append((k.lower().encode("latin-1"), v.encode("latin-1")))

        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": method.upper(),
            "scheme": "http",
            "path": parsed.path,
            "raw_path": parsed.path.encode("utf-8"),
            "query_string": parsed.query.encode("utf-8"),
            "headers": hdrs,
            "client": ("127.0.0.1", 12345),
            "server": ("127.0.0.1", 8000),
        }
        sent_body = False
        status = 500
        resp_chunks: list[bytes] = []

        async def receive():
            nonlocal sent_body
            if not sent_body:
                sent_body = True
                return {"type": "http.request", "body": body_bytes, "more_body": False}
            return {"type": "http.disconnect"}

        async def send(event):
            nonlocal status
            if event["type"] == "http.response.start":
                status = event["status"]
            elif event["type"] == "http.response.body":
                resp_chunks.append(event.get("body", b""))

        asyncio.run(self._app(scope, receive, send))
        raw = b"".join(resp_chunks)

        class _Resp:
            status_code = status
            text = raw.decode("utf-8", errors="replace")

            @staticmethod
            def json():
                return json.loads(raw.decode("utf-8"))

        return _Resp()

    def get(self, path: str, headers: dict[str, str] | None = None):
        return self.request("GET", path, headers=headers)

    def post(self, path: str, *, json=None, headers: dict[str, str] | None = None):
        return self.request("POST", path, json_body=json, headers=headers)


class TestAgentCore(unittest.TestCase):
    def test_market_regime_latest_and_pit_historical(self):
        latest = agent_core.get_market_regime()
        self.assertIn("meta", latest)
        self.assertIn("data", latest)
        self.assertIn(latest["data"]["mode"], ("current_live", "eod_archive"))
        self.assertIn("thermometer", latest["data"])
        self.assertIsNotNone(latest["data"]["thermometer"]["up"])
        # Strict time-honesty contract: asof must match real data date, never wall clock when stale!
        self.assertIn("clock_time", latest["meta"])
        self.assertIn("freshness_verdict", latest["meta"])
        if latest["meta"]["freshness_verdict"] == "stale_archive":
            self.assertFalse(latest["data"]["thermometer"]["is_live"])
            self.assertIsNotNone(latest["meta"]["agent_warning"])
            # Stale 12/08 midday snapshot must NOT contaminate 12/02 EOD archive!
            self.assertEqual(latest["meta"]["trade_date"], latest["data"]["thermometer"]["data_date"])
        promo = (latest["data"].get("sentiment_cycle") or {}).get("promotion") or {}
        for rv in (promo.get("rates") or {}).values():
            self.assertNotIn("members", rv)
        self.assertTrue(latest["meta"]["disclaimer"])

        # Point-in-Time historical date
        pit = agent_core.get_market_regime(trade_date="2026-11-25")
        self.assertEqual(pit["meta"]["provenance"], "historical_archive_pit")
        self.assertEqual(pit["meta"]["session_mode"], "historical_pit")
        self.assertTrue(pit["data"]["found"])
        self.assertIn("breadth", pit["data"])

    def test_theme_and_pools_latest_and_historical(self):
        res = agent_core.get_theme_and_pools(limit=5)
        self.assertIn("limit_themes", res["data"])
        self.assertIn("theme_keyword_rank", res["data"])
        self.assertGreater(len(res["data"]["theme_keyword_rank"]), 0)
        self.assertIn("strategy_pools", res["data"])
        self.assertIn("pool_10am_first", res["data"]["strategy_pools"])
        self.assertLessEqual(len(res["data"]["strategy_pools"]["pool_10am_first"]["items"]), 5)

        hist = agent_core.get_theme_and_pools(trade_date="20261125", pool="pool_2b_pk", limit=5)
        self.assertEqual(hist["meta"]["provenance"], "historical_archive_pit")
        self.assertEqual(hist["meta"]["trade_date"], "2026-11-25")

    def test_calc_abnormal_boundary_chuangyuan_regression(self):
        # Known regression case from REVIEW_WORKBENCH.md: 300703 on 2026-11-25 -> 10d 100% boundary 20.51
        res = agent_core.calc_abnormal_boundary(
            symbol="300703",
            asof="2026-11-25",
            assume_index_chg=0.0,
            assume_daily_chg=10.0,
        )
        d = res["data"]
        self.assertTrue(d["computed"])
        self.assertEqual(d["symbol"], "300703.SZ")
        self.assertAlmostEqual(d["latest_state"]["close"], 17.80, places=2)
        b10 = next(x for x in d["next_boundaries"] if x["rule"] == "10日")
        self.assertAlmostEqual(b10["trigger_price"], 20.51, places=2)
        self.assertTrue(d["roll_schedule_5d"])
        self.assertIsInstance(d["hypothetical_path"], list)

    def test_calc_abnormal_boundary_market_overview(self):
        res = agent_core.calc_abnormal_boundary()
        self.assertIn("mode", res["data"])

    def test_stock_dossier_compact(self):
        res = agent_core.get_stock_dossier(symbol="002242", include_live=False, include_news=False, include_lhb=False)
        d = res["data"]
        self.assertTrue(d["found"])
        self.assertEqual(d["code"], "002242.SZ")
        self.assertIn("archive_trail", d)
        self.assertIn("eod_archive_hits", d)
        self.assertIn("archive_date", d["eod_archive_hits"])
        self.assertIn("time_boundary_note", d["eod_archive_hits"])
        self.assertIn("abnormal_boundary", d)
        self.assertIsNotNone(d["abnormal_boundary"])

        # Regression: 东方海洋 today high 6.78 < up_limit 7.24 must explicitly state NO limit-up / NO broken board today
        live_summary = agent_core._summarize_live_stock_row(
            {"open": 6.70, "high": 6.78, "low": 5.97, "price": 6.68, "pre_close": 6.58,
             "pct_chg": 1.52, "up_limit": 7.24, "down_limit": 5.92, "amount_yi": 40.13,
             "turnover_rate": 40.32, "limit_status": ""},
            "20261215", "2026-12-15 15:00:03", True,
        )
        self.assertFalse(live_summary["touched_up_limit"])
        self.assertIn("未触及涨停", live_summary["today_action_summary"])
        self.assertIn("未发生炸板", live_summary["today_action_summary"])

    def test_event_study_rps_and_evening_pool(self):
        rps = agent_core.run_pool_event_study(pool="rps", horizon_days=[1, 3, 5], up_ratio_min=45.0, max_rank=20)
        d = rps["data"]
        self.assertGreater(d["sample_audit"]["matched_signals"], 0)
        self.assertIn("T+1", d["horizons"])
        self.assertIn("T+3", d["horizons"])
        self.assertIn("by_regime_bucket", d["horizons"]["T+1"])
        self.assertIn("worst_5", d["anti_bias_cases"])
        self.assertGreater(len(d["anti_bias_cases"]["worst_5"]), 0)
        self.assertIn("T+3", d["anti_bias_cases"]["by_horizon"])
        self.assertGreater(len(d["anti_bias_cases"]["by_horizon"]["T+3"]["worst_5"]), 0)

        ep_study = agent_core.run_pool_event_study(pool="pool_10am_first", horizon_days=[1, 3])
        self.assertGreater(ep_study["data"]["sample_audit"]["raw_signals"], 0)

    def test_methodology_search_and_discipline_lint(self):
        search = agent_core.get_methodology_and_lint(action="search", query="#128", limit=3)
        self.assertGreaterEqual(len(search["data"]["matched_articles"]), 1)
        self.assertIn("playbooks", search["data"])

        bad_draft = "主力洗盘结束，明天极易弱转强，建议买入，目标价 25 元！"
        lint_bad = agent_core.get_methodology_and_lint(action="lint", draft_text=bad_draft)
        self.assertFalse(lint_bad["data"]["passed"])
        self.assertGreaterEqual(len(lint_bad["data"]["banned_hits"]), 3)
        self.assertGreaterEqual(len(lint_bad["data"]["missing_sections"]), 3)

        good_draft = (
            "截至 2026-12-02 收盘，该股近 5 日放量站上 MA6。"
            "触发条件：次日 09:45 前换手承接且维持分时均线之上。"
            "失效条件：若放量跌破 MA12 且收盘未能收回，则该观察假设不成立。"
            "风险边界：需注意一字板不可成交与异动红线约束，控制单笔仓位。"
        )
        lint_good = agent_core.get_methodology_and_lint(action="lint", draft_text=good_draft)
        self.assertTrue(lint_good["data"]["passed"])
        self.assertEqual(lint_good["data"]["discipline_score"], 100)


class TestAgentHTTPAndMCP(unittest.TestCase):
    def setUp(self):
        self._old_key = os.environ.pop("CHILAM_AGENT_API_KEY", None)
        self.client = _MiniASGIClient(app)

    def tearDown(self):
        if self._old_key is not None:
            os.environ["CHILAM_AGENT_API_KEY"] = self._old_key
        else:
            os.environ.pop("CHILAM_AGENT_API_KEY", None)

    def test_discovery_endpoints(self):
        r1 = self.client.get("/llms.txt")
        self.assertEqual(r1.status_code, 200)
        self.assertIn("get_market_regime", r1.text)
        self.assertIn("calc_abnormal_boundary", r1.text)

        r2 = self.client.get("/.well-known/mcp.json")
        self.assertEqual(r2.status_code, 200)
        self.assertEqual(len(r2.json()["tools"]), 12)
        self.assertIn("get_institution_radar", r2.json()["tools"])
        self.assertIn("get_convertible_bonds", r2.json()["tools"])

        r3 = self.client.get("/api/agent/v1/tools.json")
        self.assertEqual(r3.status_code, 200)
        body = r3.json()
        self.assertEqual(len(body["openai_tools"]), 12)
        self.assertEqual(body["openai_tools"][0]["type"], "function")

    def test_mcp_jsonrpc_lifecycle(self):
        # 1. initialize
        r_init = self.client.post("/mcp", json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {"protocolVersion": "2025-03-26", "clientInfo": {"name": "test", "version": "1.0"}},
        })
        self.assertEqual(r_init.status_code, 200)
        self.assertEqual(r_init.json()["result"]["serverInfo"]["name"], "chilam-club-agent")

        # 2. notifications/initialized -> 202
        r_notif = self.client.post("/mcp", json={"jsonrpc": "2.0", "method": "notifications/initialized"})
        self.assertEqual(r_notif.status_code, 202)

        # 3. tools/list
        r_list = self.client.post("/mcp", json={"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
        self.assertEqual(r_list.status_code, 200)
        tools = r_list.json()["result"]["tools"]
        self.assertEqual(len(tools), 15)

        # 4. tools/call
        r_call = self.client.post("/mcp", json={
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {"name": "calc_abnormal_boundary", "arguments": {"symbol": "300703", "asof": "2026-11-25"}},
        })
        self.assertEqual(r_call.status_code, 200)
        res = r_call.json()["result"]
        self.assertFalse(res["isError"])
        parsed = json.loads(res["content"][0]["text"])
        self.assertTrue(parsed["data"]["computed"])

        # 5. resources/list & resources/read
        r_res = self.client.post("/mcp", json={"jsonrpc": "2.0", "id": 4, "method": "resources/read", "params": {"uri": "chilam://guide/llms"}})
        self.assertEqual(r_res.status_code, 200)
        self.assertIn("Chilam Club", r_res.json()["result"]["contents"][0]["text"])

        # 6. prompts/list & prompts/get
        r_pr = self.client.post("/mcp", json={
            "jsonrpc": "2.0",
            "id": 5,
            "method": "prompts/get",
            "params": {"name": "stock_bull_bear_debate", "arguments": {"symbol": "300703"}},
        })
        self.assertEqual(r_pr.status_code, 200)
        self.assertIn("300703", r_pr.json()["result"]["messages"][0]["content"]["text"])

    def test_unified_call_and_optional_api_key_guard(self):
        # Open in local dev when CHILAM_AGENT_API_KEY is unset
        r_ok = self.client.post("/api/agent/v1/call/run_pool_event_study", json={"pool": "rps", "horizon_days": [1, 3], "max_rank": 10})
        self.assertEqual(r_ok.status_code, 200)
        self.assertIn("horizons", r_ok.json()["data"])

        # Enforced when CHILAM_AGENT_API_KEY is set
        os.environ["CHILAM_AGENT_API_KEY"] = "ck_test_secret_123"
        r_unauth = self.client.post("/api/agent/v1/call/get_market_regime", json={})
        self.assertEqual(r_unauth.status_code, 401)

        r_auth = self.client.post(
            "/api/agent/v1/call/get_market_regime",
            json={},
            headers={"Authorization": "Bearer ck_test_secret_123"},
        )
        self.assertEqual(r_auth.status_code, 200)
        self.assertIn("thermometer", r_auth.json()["data"])

    def test_one_prompt_self_onboarding_and_markdown_endpoints(self):
        # 1. Self-onboarding manifest dynamically injects host & covers all 3 tiers
        r_setup = self.client.get("/agent-setup.md")
        self.assertEqual(r_setup.status_code, 200)
        self.assertIn("http://127.0.0.1:8000/mcp", r_setup.text)
        self.assertIn("http://127.0.0.1:8000/agent/client.py", r_setup.text)
        self.assertIn("http://127.0.0.1:8000/api/agent/v1/brief.md", r_setup.text)

        # 2. Downloaded zero-dependency client.py is valid Python syntax
        r_cli = self.client.get("/agent/client.py")
        self.assertEqual(r_cli.status_code, 200)
        compile(r_cli.text, "chilam_agent.py", "exec")
        self.assertIn("DEFAULT_BASE_URL = 'http://127.0.0.1:8000'", r_cli.text)

        # 3. SKILL.md and ready-to-copy prompts
        r_skill = self.client.get("/agent/SKILL.md")
        self.assertEqual(r_skill.status_code, 200)
        self.assertIn("chilam-a-share-review", r_skill.text)

        r_prompt = self.client.get("/api/agent/v1/onboarding-prompt")
        self.assertEqual(r_prompt.status_code, 200)
        prompts = r_prompt.json()["prompts"]
        self.assertIn("quick_review", prompts)
        self.assertIn("agent-setup.md", prompts["quick_review"])

        # 4. Tier C pure-Markdown endpoints for web-browsing Agents
        r_brief = self.client.get("/api/agent/v1/brief.md")
        self.assertEqual(r_brief.status_code, 200)
        self.assertIn("Chilam Club 复盘简报", r_brief.text)

        r_stk = self.client.get("/api/agent/v1/stock/002242.md")
        self.assertEqual(r_stk.status_code, 200)
        self.assertIn("002242.SZ", r_stk.text)

        r_abn = self.client.get("/api/agent/v1/abnormal/300703.md?asof=2026-11-25&daily_chg=10")
        self.assertEqual(r_abn.status_code, 200)
        self.assertIn("20.51", r_abn.text)

        r_bt = self.client.get("/api/agent/v1/backtest.md?pool=rps&up_min=45&max_rank=20")
        self.assertEqual(r_bt.status_code, 200)
        self.assertIn("最差 5 笔亏损案例", r_bt.text)

        # 5. Intraday sentinel REST + Markdown + Onboarding prompt
        self.assertIn("intraday_watch", prompts)
        r_wmd = self.client.get("/api/agent/v1/watch.md?watchlist=300703&live=0&reset=1")
        self.assertEqual(r_wmd.status_code, 200)
        self.assertIn("盘中看盘哨兵", r_wmd.text)

        r_wjson = self.client.post(
            "/api/agent/v1/intraday/watch",
            json={"watchlist": ["300703"], "rules": ["300703:below=9999"], "fetch_live_watchlist": False, "reset_session": True},
        )
        self.assertEqual(r_wjson.status_code, 200)
        wd = r_wjson.json()["data"]
        self.assertTrue(wd["should_wake_agent"])
        self.assertTrue(any(a["type"] == "rule_invalidated" for a in wd["alerts"]))

    def test_intraday_watch_delta_and_shock_alerts(self):
        from update_schedule import beijing_now
        now_dt = beijing_now()
        td_str = now_dt.strftime("%Y%m%d")
        qt_str = now_dt.strftime("%Y-%m-%d %H:%M:%S")

        # Frame 1: calm fresh market, no alerts -> should_wake_agent=False (only_if_alert heartbeat)
        snap1 = {
            "trade_date": td_str,
            "quote_time": qt_str,
            "summary": {"up": 3200, "down": 1800, "limit_up": 60, "limit_down": 2, "broken": 10, "amount_yi": 6500},
            "stocks": [
                {"ts_code": "300703.SZ", "code": "300703", "name": "创源股份", "price": 18.5, "pct_chg": 2.1, "limit_status": ""},
            ],
        }
        r1 = agent_core.get_intraday_watch(
            watchlist=["300703"],
            rules=["300703:above=19.5,below=17.2"],
            session_id="unit-test-delta",
            fetch_live_watchlist=False,
            only_if_alert=True,
            reset_session=True,
            _override_live_snap=snap1,
        )
        self.assertFalse(r1["data"]["should_wake_agent"])
        self.assertIn("heartbeat", r1["data"])

        # Frame 2: broken rate spikes to 37.5%, limit_down surges +7, and 300703 breaks below 17.2
        snap2 = {
            "trade_date": td_str,
            "quote_time": qt_str,
            "summary": {"up": 1500, "down": 3500, "limit_up": 50, "limit_down": 9, "broken": 30, "amount_yi": 7100},
            "stocks": [
                {"ts_code": "300703.SZ", "code": "300703", "name": "创源股份", "price": 17.05, "pct_chg": -5.8, "limit_status": ""},
            ],
        }
        r2 = agent_core.get_intraday_watch(
            watchlist=["300703"],
            rules=["300703:above=19.5,below=17.2"],
            session_id="unit-test-delta",
            fetch_live_watchlist=False,
            only_if_alert=True,
            _override_live_snap=snap2,
        )
        d2 = r2["data"]
        self.assertTrue(d2["should_wake_agent"])
        alert_types = {a["type"] for a in d2["alerts"]}
        self.assertIn("rule_invalidated", alert_types)
        self.assertIn("broken_rate_high", alert_types)
        self.assertIn("limit_down_surge", alert_types)
        self.assertEqual(d2["pulse"]["delta_vs_prev"]["limit_down_diff"], 7)

        # Stale full-market snapshot must suppress false market-wide alerts
        stale_snap = {
            "trade_date": "20261201",
            "quote_time": "2026-12-01 10:00:00",
            "summary": {"up": 1500, "down": 3500, "limit_up": 50, "limit_down": 20, "broken": 40, "amount_yi": 7100},
            "stocks": [
                {"ts_code": "300703.SZ", "code": "300703", "name": "创源股份", "price": 18.5, "pct_chg": 1.0, "limit_status": ""},
            ],
        }
        r_stale = agent_core.get_intraday_watch(
            watchlist=["300703"],
            rules=["300703:above=19.5,below=17.2"],
            session_id="unit-test-stale",
            fetch_live_watchlist=False,
            reset_session=True,
            _override_live_snap=stale_snap,
        )
        if r_stale["data"]["status"]["is_trading_session"]:
            self.assertFalse(r_stale["data"]["should_wake_agent"])
            self.assertFalse(r_stale["data"]["pulse"]["market_snapshot_valid"])
            self.assertIsNone(r_stale["data"]["pulse"]["up"])
            self.assertIsNone(r_stale["data"]["pulse"]["intraday_hot_themes"])
            self.assertIsNotNone(r_stale["meta"]["agent_warning"])

        # Fresh snapshot MUST populate live intraday_hot_themes!
        snap_themes = {
            "trade_date": td_str,
            "quote_time": qt_str,
            "summary": {"up": 3500, "down": 1500, "limit_up": 40, "limit_down": 1, "broken": 5, "amount_yi": 5000},
            "stocks": [
                {"ts_code": "688787.SH", "code": "688787", "name": "海天瑞声", "industry": "软件服务", "price": 111.5, "pct_chg": 20.0, "amount_yi": 6.1, "limit_status": "U", "boards": 2},
                {"ts_code": "300703.SZ", "code": "300703", "name": "创源股份", "industry": "文教休闲", "price": 18.5, "pct_chg": 5.0, "amount_yi": 2.3, "limit_status": "", "boards": 0},
            ],
        }
        r_th = agent_core.get_intraday_watch(
            watchlist=["300703"],
            session_id="unit-test-themes",
            fetch_live_watchlist=False,
            reset_session=True,
            _override_live_snap=snap_themes,
        )
        iht = r_th["data"]["pulse"]["intraday_hot_themes"]
        self.assertIsNotNone(iht)
        self.assertEqual(iht["hot_industries"][0]["industry"], "软件服务")
        self.assertEqual(iht["hot_industries"][0]["limit_up_count"], 1)
        self.assertEqual(iht["live_high_boards"][0]["name"], "海天瑞声")

    def test_web_agent_status_and_deploy_configs(self):
        r = self.client.get("/api/v2/agent/status")
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertIn("quota", body)
        self.assertIn("onboarding", body)
        self.assertIn("mcp_url", body)

        # Unauthenticated key creation & admin telemetry must be rejected
        r_create = self.client.post("/api/v2/agent/keys", json={"name": "test"})
        self.assertEqual(r_create.status_code, 401)
        r_tel = self.client.get("/api/v2/admin/agent-telemetry")
        self.assertEqual(r_tel.status_code, 403)

        # Telemetry aggregator records calls made in this test suite
        from api import agent_auth
        tel = agent_auth.get_agent_telemetry(days=3)
        self.assertIn("today", tel)
        self.assertIn("daily_trend", tel)
        self.assertEqual(len(tel["daily_trend"]), 3)

    def test_news_catalyst_grounding_and_fundamental_schema(self):
        # Test zero-hallucination catalyst grounding (pure local, deterministic)
        r_news = self.client.post(
            "/api/agent/v1/call/get_news_and_catalysts",
            json={"query": "半导体", "ground_industries": ["半导体"], "auto_ground": True, "limit": 5},
        )
        self.assertEqual(r_news.status_code, 200)
        nd = r_news.json()["data"]
        self.assertIn("fast_news", nd)
        self.assertIn("market_grounding", nd)
        self.assertIsNotNone(nd["market_grounding"])
        self.assertIn("matched_industries", nd["market_grounding"])

        # Test fundamental valuation tool structure (handles local no-token gracefully)
        r_fund = self.client.post(
            "/api/agent/v1/call/get_fundamental_valuation",
            json={"symbol": "002242", "pe_years": 3, "include_macro": False, "include_notices": False},
        )
        self.assertEqual(r_fund.status_code, 200)
        fd = r_fund.json()["data"]
        self.assertTrue(fd["stock"]["found"])
        self.assertIn("tushare_financials", fd["stock"])
        self.assertIn("pe_band_history", fd["stock"])
        self.assertIn("research_boundaries", fd)

        # Verify 09:26 auction timer & Caddy /mcp streaming config
        timer_txt = (ROOT / "deploy" / "chilam-intraday.timer").read_text(encoding="utf-8")
        self.assertIn("09:26:00", timer_txt)
        caddy_txt = (ROOT / "deploy" / "chilam-v2.caddy").read_text(encoding="utf-8")
        self.assertIn("flush_interval -1", caddy_txt)
        self.assertTrue((ROOT / "init_agent_api_keys.sql").is_file())

    def test_beta_regression_fixes_relay_abnormal_and_board_calibration(self):
        # 1. Evening plan local board calibration must upgrade a stock that hit +10% yesterday out of 1st-board pools!
        import pandas as pd
        import evening_plan as ep

        ladder = {
            "date": "2026-12-15",
            "stocks": [
                {"code": "603119", "name": "浙江荣泰", "industry": "汽车零部件", "limit_times": 1, "first_time": "09:42:32", "reason": "封板资金 1.11 亿 | 炸板 0 次"},
                {"code": "000001", "name": "真首板测试", "industry": "汽车零部件", "limit_times": 1, "first_time": "09:35:00", "reason": "封板资金 0.8 亿 | 炸板 0 次"},
            ],
        }
        prices_df = pd.DataFrame([
            {"date": "20261211", "ts_code": "603119.SH", "adj_close": 51.13},
            {"date": "20261214", "ts_code": "603119.SH", "adj_close": 56.24},
            {"date": "20261215", "ts_code": "603119.SH", "adj_close": 61.86},
            {"date": "20261211", "ts_code": "000001.SZ", "adj_close": 10.00},
            {"date": "20261214", "ts_code": "000001.SZ", "adj_close": 10.10},
            {"date": "20261215", "ts_code": "000001.SZ", "adj_close": 11.11},
        ])
        cal = ep._calibrate_ladder_boards_local(ladder, "20261215", pd.DataFrame(), prices_df, None)
        by_code = {s["code"]: s for s in cal["stocks"]}
        self.assertEqual(by_code["603119"]["limit_times"], 2)
        self.assertEqual(by_code["000001"]["limit_times"], 1)

        # Ensure pool_10am_first excludes 603119 and pool_2b_pk includes 603119
        p10 = ep.build_pool_10am_first(cal, {}, {})
        p2b = ep.build_pool_2b_and_pk(cal, {}, {})
        self.assertNotIn("603119", [x["code"] for x in p10["items"]])
        self.assertIn("000001", [x["code"] for x in p10["items"]])
        self.assertIn("603119", [x["code"] for x in p2b["items"]])

    def test_tool10_run_research_workflow(self):
        # daily_review via REST /api/agent/v1/workflow
        r = self.client.post("/api/agent/v1/workflow", json={"workflow": "daily_review", "watchlist": ["600519.SH"]})
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertIn("provenance", body["meta"])
        self.assertEqual(body["data"]["workflow"], "daily_review")
        self.assertEqual(set(body["data"]["steps_executed"]), {"market_regime", "themes_and_pools", "abnormal_boundary", "intraday_watch"})
        self.assertIn("review", body["data"]["web_links"])

        # stock_deep_dive missing symbol returns warning & clear error
        r_bad = self.client.post("/api/agent/v1/call/run_research_workflow", json={"workflow": "stock_deep_dive"})
        self.assertEqual(r_bad.status_code, 200)
        self.assertIn("error", r_bad.json()["data"])

    def test_session_audit_fixes_convertible_spa_cli_and_glossary(self):
        # 1. Convertible bond tool via REST, unified call, and Markdown endpoint
        r_cb = self.client.get("/api/agent/v1/convertible?sort=amount&limit=5")
        self.assertEqual(r_cb.status_code, 200)
        cb_body = r_cb.json()
        self.assertIn(cb_body["meta"]["data_quality"], ("complete", "stale"))
        self.assertGreater(len(cb_body["data"]["bonds"]), 0)
        self.assertIn("patterns_10d", cb_body["data"])
        self.assertIn("class_labels", cb_body["data"])

        r_cb_md = self.client.get("/api/agent/v1/convertible.md?sort=double_low&limit=5")
        self.assertEqual(r_cb_md.status_code, 200)
        self.assertIn("可转债投机台", r_cb_md.text)

        r_rad_md = self.client.get("/api/agent/v1/radar.md")
        self.assertEqual(r_rad_md.status_code, 200)
        self.assertIn("机构行为与流动性雷达", r_rad_md.text)

        # 2. SPA fallback must NOT return 200 HTML for missing API / .md / .xml paths
        for bad_path in ("/api/agent/v1/nonexistent.md", "/api/v2/does-not-exist", "/sitemap.xml"):
            r_nf = self.client.get(bad_path)
            self.assertEqual(r_nf.status_code, 404, msg=f"{bad_path} should return 404")
            self.assertFalse(r_nf.json().get("ok"))

        # 3. Methodology search hits built-in glossary for multi-word query & uses date in meta.asof
        r_m = self.client.post("/api/agent/v1/call/get_methodology_and_lint", json={
            "action": "search",
            "query": "四维接力温度 维度 释义",
            "limit": 5,
        })
        self.assertEqual(r_m.status_code, 200)
        m_body = r_m.json()
        self.assertRegex(m_body["meta"]["asof"], r"^\d{4}-\d{2}-\d{2}$")
        self.assertGreater(len(m_body["data"]["matched_glossary"]), 0)
        self.assertEqual(m_body["data"]["matched_glossary"][0]["id"], "metric:relay_temperature")

        # 4. Standalone /agent/client.py supports --format md both before and after subcommand
        r_cli = self.client.get("/agent/client.py")
        self.assertEqual(r_cli.status_code, 200)
        cli_src = r_cli.text
        ns_exec: dict = {}
        exec(compile(cli_src, "chilam_agent.py", "exec"), ns_exec)
        # Verify syntax & subcommand parser accepts trailing --format md
        self.assertIn("convertible", cli_src)
        self.assertIn("radar", cli_src)
        # Dry-run argument parsing via patching _http_json
        captured = []
        ns_exec["_http_json"] = lambda method, path, payload=None, **kw: (captured.append((method, path, payload)) or {"meta": {"trade_date": "2026-12-18"}, "data": {"ok": True}})
        rc1 = ns_exec["main"](["workflow", "--type", "daily_review", "--format", "md"])
        rc2 = ns_exec["main"](["--format", "md", "convertible", "--sort", "amount", "--limit", "5"])
        rc3 = ns_exec["main"](["radar", "--format", "md"])
        self.assertEqual((rc1, rc2, rc3), (0, 0, 0))
        self.assertEqual(captured[0][1], "/api/agent/v1/call/run_research_workflow")
        self.assertEqual(captured[1][1], "/api/agent/v1/call/get_convertible_bonds")
        self.assertEqual(captured[2][1], "/api/agent/v1/call/get_institution_radar")


if __name__ == "__main__":
    unittest.main()
