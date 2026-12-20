"""Automated regression tests for Chilam Club v2 Starlette API."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from api.app import app  # noqa: E402


async def _asgi_request(method: str, path: str, body: dict | None = None) -> tuple[int, dict[str, str], bytes]:
    route, _, qs = path.partition("?")
    raw_body = json.dumps(body).encode("utf-8") if body is not None else b""
    headers = [(b"content-type", b"application/json")] if body is not None else []
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": route,
        "raw_path": route.encode("utf-8"),
        "query_string": qs.encode("utf-8"),
        "headers": headers,
        "server": ("127.0.0.1", 8000),
        "client": ("127.0.0.1", 12345),
    }
    sent = False
    status = 0
    resp_headers: dict[str, str] = {}
    chunks: list[bytes] = []

    async def receive():
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": raw_body, "more_body": False}
        await asyncio.Future()
        return {"type": "http.disconnect"}

    async def send(msg):
        nonlocal status
        if msg["type"] == "http.response.start":
            status = msg["status"]
            for k, v in msg.get("headers", []):
                resp_headers[k.decode().lower()] = v.decode()
        elif msg["type"] == "http.response.body":
            chunks.append(msg.get("body", b""))

    await app(scope, receive, send)
    return status, resp_headers, b"".join(chunks)


def call_json(method: str, path: str, body: dict | None = None) -> tuple[int, dict]:
    st, _, raw = asyncio.run(_asgi_request(method, path, body))
    return st, json.loads(raw.decode("utf-8"))


class TestApiV2(unittest.TestCase):
    def test_healthz(self):
        st, data = call_json("GET", "/healthz")
        self.assertEqual(st, 200)
        self.assertTrue(data["ok"])

    def test_cockpit_structure_and_watchlist(self):
        st, data = call_json("GET", "/api/v2/cockpit?watchlist=600519.SH,000158.SZ")
        self.assertEqual(st, 200)
        for key in ("session", "publication", "thermometer", "plain_read", "short_term", "trend", "watchlist_health"):
            self.assertIn(key, data)
        self.assertEqual(len(data["watchlist_health"]), 2)
        self.assertTrue(data["plain_read"]["headline"])
        self.assertIn("live_relay", data["short_term"])
        if data["short_term"]["live_relay"]:
            lr = data["short_term"]["live_relay"]
            self.assertTrue(lr["is_live"])
            self.assertIn("mood_label", lr)
            self.assertIn("promoted", lr)
            self.assertIn("big_loss", lr)

    def test_search_pinyin_and_code(self):
        st, data = call_json("GET", "/api/v2/search?q=gzmt")
        self.assertEqual(st, 200)
        codes = [it["code"] for it in data["items"]]
        self.assertIn("600519.SH", codes)

    def test_search_broad_index_etf_and_convertible_bond(self):
        # 1. zz1000 -> CSI 1000 index first, followed by liquid CSI 1000 ETFs
        st, data = call_json("GET", "/api/v2/search?q=zz1000&limit=12&news_limit=0")
        self.assertEqual(st, 200)
        items = data["items"]
        self.assertGreaterEqual(len(items), 2)
        self.assertEqual(items[0]["code"], "000852.SH")
        self.assertEqual(items[0]["kind"], "index")
        etf_codes = [it["code"] for it in items if it["kind"] == "etf"]
        self.assertIn("512100.SH", etf_codes)

        # 2. sdzz -> Shengde Convertible Bond (盛德转债 123270.SZ)
        st2, data2 = call_json("GET", "/api/v2/search?q=sdzz&limit=12&news_limit=0")
        self.assertEqual(st2, 200)
        bond_codes = [it["code"] for it in data2["items"] if it["kind"] == "bond"]
        self.assertIn("123270.SZ", bond_codes)

        # 3. hs300 -> CSI 300 index & ETF
        st3, data3 = call_json("GET", "/api/v2/search?q=hs300&limit=12&news_limit=0")
        self.assertEqual(st3, 200)
        self.assertEqual(data3["items"][0]["code"], "000300.SH")
        self.assertTrue(any(it["kind"] == "etf" for it in data3["items"]))

        # 4. Colloquial Chinese index queries (e.g. "深圳成指" -> "深证成指", "中证1000指数" -> "中证1000")
        st4, data4 = call_json("GET", "/api/v2/search?q=%E6%B7%B1%E5%9C%B3%E6%88%90%E6%8C%87&limit=6&news_limit=0")
        self.assertEqual(st4, 200)
        self.assertEqual(data4["items"][0]["code"], "399001.SZ")

        st5, data5 = call_json("GET", "/api/v2/search?q=%E4%B8%AD%E8%AF%811000%E6%8C%87%E6%95%B0&limit=6&news_limit=0")
        self.assertEqual(st5, 200)
        self.assertEqual(data5["items"][0]["code"], "000852.SH")

    def test_market_themes_stocks_review_endpoints(self):
        for url in ("/api/v2/market", "/api/v2/themes", "/api/v2/stocks", "/api/v2/review"):
            st, data = call_json("GET", url)
            self.assertEqual(st, 200, url)
            self.assertIsInstance(data, dict)

    def test_toolbox_convertible_numbers_rounded(self):
        st, data = call_json("GET", "/api/v2/toolbox/convertible")
        self.assertEqual(st, 200)
        avg_dl = data.get("market", {}).get("avg_double_low")
        if avg_dl is not None:
            # Ensure no 16-decimal float leakage
            self.assertEqual(avg_dl, round(avg_dl, 2))
        total_rows = sum(len(v) for v in (data.get("classes") or {}).values())
        self.assertGreater(total_rows, 0)

    def test_watchlist_health_post(self):
        st, data = call_json("POST", "/api/v2/watchlist/health", {"codes": ["600519.SH"]})
        self.assertEqual(st, 200)
        self.assertEqual(len(data["items"]), 1)
        self.assertEqual(data["items"][0]["code"], "600519.SH")

    def test_feedback_validation(self):
        from unittest.mock import patch
        st, data = call_json("POST", "/api/v2/feedback", {"category": "功能建议", "message": "短"})
        self.assertEqual(st, 400)
        self.assertFalse(data["ok"])
        with patch("api.app.database.create_site_feedback", return_value=({"id": 1}, None)) as mock_fb:
            st2, data2 = call_json("POST", "/api/v2/feedback", {"category": "功能建议", "message": "希望增加自选分组筛选功能"})
            self.assertEqual(st2, 200)
            self.assertTrue(data2["ok"])
            if mock_fb.called:
                self.assertEqual(mock_fb.call_args.kwargs["category"], "功能建议")

    def test_ai_quota_and_mining_grounding(self):
        from api import ai_mining
        # Test deadlock-free quota + idempotent same-day free replay + stock cache read
        test_ip = "10.99.88.77"
        res1, st1 = ai_mining.mine_news_catalyst(
            news_id="unit_test_ssd_idempotent",
            title="调查公司：满产SSD供货持续紧张 价格连续七个季度上涨",
            client_ip=test_ip,
        )
        self.assertEqual(st1, 200)
        self.assertTrue(res1["ok"])
        self.assertIn("extraction", res1)
        self.assertIn("price_vs_news", res1["grounded"])
        self.assertIn("highlight_industry_codes", res1["grounded"])
        # Re-mining same news on same day must NEVER charge quota twice
        q_before = res1["quota"]["news_used"]
        res2, st2 = ai_mining.mine_news_catalyst(
            news_id="unit_test_ssd_idempotent",
            title="调查公司：满产SSD供货持续紧张 价格连续七个季度上涨",
            client_ip=test_ip,
        )
        self.assertEqual(st2, 200)
        self.assertEqual(res2["quota"]["news_used"], q_before)
        # Stock cache read endpoint returns 200 cleanly
        st_c, cache_res = call_json("GET", "/api/v2/ai/stock-cache/603166.SH")
        self.assertEqual(st_c, 200)
        self.assertTrue(cache_res["ok"])

    def test_industry_drilldown_and_stock_7d_news(self):
        st, d = call_json("GET", "/api/v2/themes/industry/801082.SI/stocks")
        self.assertEqual(st, 200)
        self.assertTrue(d["ok"])
        self.assertIn("stocks", d)
        st_c, dc = call_json("GET", "/api/v2/themes/concept/半导体/stocks")
        self.assertEqual(st_c, 200)
        self.assertIn("ok", dc)
        st2, n = call_json("GET", "/api/v2/stocks/600519.SH/news")
        self.assertEqual(st2, 200)
        self.assertTrue(n["ok"])
        self.assertGreaterEqual(len(n["external_links"]), 4)

    def test_relay_temperature_four_dimensions(self):
        import sentiment as sm
        # Case 1: Strong turnover high-board rally (with 1 one-word excluded from turnover pool)
        prev_ladder = [
            {"code": "000001", "name": "高标一字", "limit_times": 4},
            {"code": "000002", "name": "换手龙头A", "limit_times": 3},
            {"code": "000003", "name": "换手龙头B", "limit_times": 2},
            {"code": "000004", "name": "温柔分歧C", "limit_times": 2},
            {"code": "000005", "name": "首板甲", "limit_times": 1},
            {"code": "000006", "name": "首板乙", "limit_times": 1},
        ]
        warm_quotes = {
            "000001": {"open": 11.0, "high": 11.0, "low": 11.0, "close": 11.0, "pct_chg": 10.0, "limit_status": "U"},
            "000002": {"open": 10.3, "high": 11.0, "low": 10.2, "close": 11.0, "pct_chg": 10.0, "limit_status": "U"},
            "000003": {"open": 10.2, "high": 11.0, "low": 10.1, "close": 11.0, "pct_chg": 10.0, "limit_status": "U"},
            "000004": {"open": 10.0, "high": 10.4, "low": 9.9, "close": 10.2, "pct_chg": 2.0, "limit_status": ""},
            "000005": {"open": 10.1, "high": 10.6, "low": 10.0, "close": 10.5, "pct_chg": 5.0, "limit_status": ""},
            "000006": {"open": 10.0, "high": 10.3, "low": 9.9, "close": 10.1, "pct_chg": 1.0, "limit_status": ""},
            "000099": {"open": 10.0, "high": 10.5, "low": 9.9, "close": 10.3, "pct_chg": 3.0, "limit_status": ""},
        }
        warm = sm.compute_relay_temperature(
            prev_ladder, warm_quotes, cur_limit_codes={"000001", "000002", "000003"},
            prev2_broken_high=[{"code": "000099", "name": "断板高标", "limit_times": 4}],
        )
        self.assertEqual(warm["status"], "ok")
        self.assertGreaterEqual(warm["score"], 75)
        self.assertEqual(warm["components"]["high_relay"]["one_word_promoted"], 1)
        self.assertEqual(warm["components"]["high_relay"]["turnover_pool"], 3)
        self.assertEqual(warm["components"]["high_relay"]["turnover_promoted"], 2)

        # Case 2: High-open slam & nuke day must trigger cap <= 38
        nuke_quotes = {
            "000001": {"open": 10.6, "high": 10.8, "low": 9.5, "close": 9.6, "pct_chg": -4.0, "limit_status": ""},
            "000002": {"open": 9.2, "high": 9.4, "low": 9.0, "close": 9.0, "pct_chg": -10.0, "limit_status": "D"},
            "000003": {"open": 10.5, "high": 10.9, "low": 9.8, "close": 9.9, "pct_chg": -1.0, "limit_status": "Z"},
            "000004": {"open": 9.4, "high": 9.6, "low": 9.0, "close": 9.1, "pct_chg": -9.0, "limit_status": ""},
            "000005": {"open": 10.4, "high": 10.7, "low": 9.7, "close": 9.8, "pct_chg": -2.0, "limit_status": ""},
            "000006": {"open": 9.5, "high": 9.6, "low": 9.0, "close": 9.2, "pct_chg": -8.0, "limit_status": ""},
        }
        nuke = sm.compute_relay_temperature(prev_ladder, nuke_quotes)
        self.assertEqual(nuke["status"], "ok")
        self.assertLessEqual(nuke["score"], 38)
        self.assertTrue(nuke["components"]["loss_control"]["multi_big_loss_rate"] >= 75.0)
        self.assertLess(nuke["components"]["high_relay"]["multi_intraday_med"], -3.0)

    def test_abnormal_scanner_rules_and_boundary(self):
        import abnormal_scanner as sc
        self.assertEqual(sc.board_rules("002268.SZ", "电科网安")["benchmark"], "399107.SZ")
        self.assertEqual(sc.board_rules("603232.SH", "格尔软件")["benchmark"], "000002.SH")
        self.assertEqual(sc.board_rules("300984.SZ", "金沃股份")["benchmark"], "399102.SZ")
        self.assertEqual(sc.board_rules("688262.SH", "国芯科技")["benchmark"], "000688.SH")
        self.assertEqual(sc.board_rules("920092.BJ", "汉鑫科技")["benchmark"], "899050.BJ")
        self.assertIsNone(sc.board_rules("000001.SZ", "*ST测试"))

        # Synthetic 12-day rally stopping just under +100% (1.96x vs flat index)
        closes = [10.0, 10.0, 11.0, 12.1, 13.31, 14.64, 16.10, 17.71, 18.60, 19.60]
        rows = []
        for i, c in enumerate(closes):
            prev_c = closes[i - 1] if i > 0 else c
            rows.append({
                "date": f"202612{i + 1:02d}",
                "close": c,
                "pre_close": prev_c,
                "pct_chg": (c / prev_c - 1.0) * 100.0 if i > 0 else 0.0,
                "adj_close": c,
                "index": 1000.0,
            })
        res = sc._eval_stock_series(rows, sc.board_rules("002268.SZ", "测试股"), recent_cutoff="20261201")
        self.assertIsNotNone(res)
        self.assertFalse(res["triggered_today"])
        self.assertAlmostEqual(res["dev_10d"], 96.0, places=1)
        self.assertEqual(res["today_boundary"]["trigger_price"], 20.0)
        self.assertTrue(res["today_boundary"]["within_limit"])
        self.assertEqual(res["next_boundary"]["trigger_price"], 20.0)
        self.assertTrue(res["next_boundary"]["within_limit"])

    def test_v2_digest_sections_prefs_and_notices(self):
        import digest as dg
        notices_map = {
            "600519": [
                {"date": "2026-12-11", "title": "关于2026年度经营情况的自愿性信息披露公告"},
            ],
        }
        payload = dg.build_markdown(
            watchlist=["600519.SH", "002268.SZ"],
            pct_map={"600519": 1.25, "002268": 5.04},
            prefs={"watchlist": True, "watchlist_notices": True, "scorecard": False},
            notices_map=notices_map,
        )
        self.assertTrue(payload["has_content"])
        md = payload["markdown"]
        self.assertIn("你的池子今日体检", md)
        self.assertIn("自选最新交易所公告（防雷速览）", md)
        self.assertIn("关于2026年度经营情况的自愿性信息披露公告", md)
        self.assertIn("盘面与接力体感", md)
        self.assertIn("战法与榜单结构分布（去噪汇总）", md)
        self.assertIn("https://chilam.club/", md)
        self.assertNotIn("榜单历史 5 日超额", md)
        # Ensure notices toggle turns off official notice block
        payload_no_notice = dg.build_markdown(
            watchlist=["600519.SH"],
            pct_map={"600519": 1.25},
            prefs={"watchlist": True, "watchlist_notices": False},
            notices_map=notices_map,
        )
        self.assertNotIn("自选最新交易所公告（防雷速览）", payload_no_notice["markdown"])

    def test_dual_tier_plans_and_portal_auth_guards(self):
        import auth
        from api import ai_mining
        plans = auth.get_all_plans()
        for k in ("monthly", "quarterly", "yearly"):
            self.assertIn(k, plans)
            self.assertEqual(auth.get_plan_tier(k), "basic")
        for k in ("pro_monthly", "pro_quarterly", "pro_yearly"):
            self.assertIn(k, plans)
            self.assertEqual(auth.get_plan_tier(k), "pro")
        self.assertEqual(
            ai_mining._tier_for_user({"logged_in": True, "is_vip": True, "vip_tier": "pro"}),
            "pro",
        )
        self.assertEqual(
            ai_mining._tier_for_user({"logged_in": True, "is_vip": True, "vip_tier": "basic"}),
            "basic",
        )
        # Unauthenticated guards
        st_m, data_m = call_json("GET", "/api/v2/member/status")
        self.assertEqual(st_m, 401)
        self.assertFalse(data_m["ok"])
        st_a, data_a = call_json("GET", "/api/v2/admin/overview")
        self.assertEqual(st_a, 401)
        self.assertFalse(data_a["ok"])
        # Authenticated non-admin must get 403 on admin endpoint
        user_tok = auth.create_jwt_token(999, "normal@example.com", is_admin=False)
        async def _req_with_auth():
            scope = {
                "type": "http",
                "asgi": {"version": "3.0"},
                "http_version": "1.1",
                "method": "GET",
                "scheme": "http",
                "path": "/api/v2/admin/overview",
                "raw_path": b"/api/v2/admin/overview",
                "query_string": b"",
                "headers": [(b"authorization", f"Bearer {user_tok}".encode("utf-8"))],
                "server": ("127.0.0.1", 8000),
                "client": ("127.0.0.1", 12345),
            }
            status_box = [0]
            chunks = []
            async def receive():
                return {"type": "http.request", "body": b"", "more_body": False}
            async def send(msg):
                if msg["type"] == "http.response.start":
                    status_box[0] = msg["status"]
                elif msg["type"] == "http.response.body":
                    chunks.append(msg.get("body", b""))
            await app(scope, receive, send)
            return status_box[0], json.loads(b"".join(chunks).decode("utf-8"))
        st_f, data_f = asyncio.run(_req_with_auth())
        self.assertEqual(st_f, 403)
        self.assertFalse(data_f["ok"])

    def test_payment_pitfalls_regression_guards(self):
        from unittest.mock import patch
        from api import auth_web, portal
        import database

        # 1. P0 #1: build_user_profile must recognize database.get_vip_status_detail's `is_active` key
        with patch.object(auth_web, "is_supabase_configured", return_value=True), \
             patch.object(database, "get_vip_status_detail", return_value={
                 "is_active": True, "plan_name": "pro_quarterly", "expires_at": "2027-03-01T00:00:00Z", "remaining_days": 78,
             }), \
             patch.object(database, "get_user_watchlist", return_value=[]), \
             patch.object(database, "get_user_wxpusher_uid", return_value="UID_TEST123456"):
            prof = auth_web.build_user_profile({"user_id": 42, "email": "vip@example.com", "is_admin": False})
            self.assertTrue(prof["is_vip"])
            self.assertEqual(prof["vip_tier"], "pro")
            self.assertEqual(prof["vip_remaining_days"], 78)
            self.assertTrue(prof["wx_bound"])

        # 2. P0 #3: admin_confirm_payment must return 400 when confirm_payment returns {"ok": False}
        with patch.object(auth_web, "is_supabase_configured", return_value=True), \
             patch.object(database, "get_payment_by_id", return_value={"id": 9, "user_id": 42, "plan_name": "monthly"}), \
             patch.object(database, "confirm_payment", return_value={"ok": False, "error": "该订单已超时自动作废"}):
            res_err, code_err = portal.admin_confirm_payment(9, admin_id=1)
            self.assertEqual(code_err, 400)
            self.assertFalse(res_err["ok"])
            self.assertIn("超时自动作废", res_err["error"])

        # 3. P1 #4: cross-tier guards & pending order cap + admin notification
        user_ctx = {"user_id": 42, "email": "vip@example.com", "is_admin": False}
        with patch.object(database, "get_site_setting", return_value=(None, None)), \
             patch.object(database, "get_site_settings", return_value=({}, None)):
            with patch.object(auth_web, "is_supabase_configured", return_value=True), \
                 patch.object(database, "get_vip_status_detail", return_value={"is_active": True, "plan_name": "pro_monthly", "remaining_days": 20}):
                res_down, code_down = portal.create_member_order(user_ctx, "monthly", "wechat")
                self.assertEqual(code_down, 400)
                self.assertIn("降级冲突", res_down["error"])

            with patch.object(auth_web, "is_supabase_configured", return_value=True), \
                 patch.object(database, "get_vip_status_detail", return_value={"is_active": True, "plan_name": "yearly", "remaining_days": 120}):
                res_up, code_up = portal.create_member_order(user_ctx, "pro_monthly", "wechat")
                self.assertEqual(code_up, 400)
                self.assertIn("补差价", res_up["error"])

            with patch.object(auth_web, "is_supabase_configured", return_value=True), \
                 patch.object(database, "get_vip_status_detail", return_value={"is_active": False}), \
                 patch.object(database, "get_user_pending_payments", return_value=[{"plan_name": "monthly"}, {"plan_name": "quarterly"}]):
                res_cap, code_cap = portal.create_member_order(user_ctx, "yearly", "wechat")
                self.assertEqual(code_cap, 400)
                self.assertIn("2 笔待核对订单", res_cap["error"])

            with patch.object(auth_web, "is_supabase_configured", return_value=True), \
                 patch.object(database, "get_vip_status_detail", return_value={"is_active": False}), \
                 patch.object(database, "get_user_pending_payments", return_value=[]), \
                 patch.object(database, "create_payment", return_value={"id": 100, "order_no": "CC20261213TEST", "plan_name": "quarterly", "months": 3, "amount": 60, "payment_method": "wechat", "user_id": 42}), \
                 patch.object(portal, "_notify_admin_new_order", return_value=(True, "wxpusher: 1/1")) as mock_notify:
                res_ok, code_ok = portal.create_member_order(user_ctx, "quarterly", "wechat")
                self.assertEqual(code_ok, 200)
                self.assertTrue(res_ok["ok"])
                self.assertTrue(res_ok["admin_notified"])
                self.assertTrue(mock_notify.called)
                self.assertEqual(res_ok["payment_guide"]["wechat_qr_url"], "/api/v2/payment-qr/wechat")
                self.assertEqual(res_ok["payment_guide"]["alipay_qr_url"], "/api/v2/payment-qr/alipay")

        # 4. P1 #4: grant_or_switch_subscription supersedes old basic row when switching to pro
        with patch.object(database, "get_active_subscription", return_value={"plan_name": "yearly", "expires_at": "2027-12-01T00:00:00Z"}), \
             patch.object(database, "supersede_active_subscriptions", return_value=True) as mock_sup, \
             patch.object(database, "_supabase_request", return_value=[{"id": 55, "plan_name": "pro_monthly", "expires_at": "2027-01-12T00:00:00Z"}]):
            sub = database.grant_or_switch_subscription(42, "pro_monthly", 1, mode="auto")
            self.assertIsNotNone(sub)
            self.assertTrue(mock_sup.called)

        # 4b. Timezone-aware PostgreSQL TIMESTAMPTZ (+00:00) must calculate remaining_days cleanly
        with patch.object(database, "get_active_subscription", return_value={"plan_name": "pro_yearly", "expires_at": "2027-12-08T11:30:00.123456+00:00"}):
            rem = database.get_vip_remaining_days(72)
            self.assertIsNotNone(rem)
            self.assertGreater(rem, 300)

        # 4c. Admin overview must unpack get_site_feedback tuple (rows, err) cleanly without 500
        with patch.object(auth_web, "is_supabase_configured", return_value=True), \
             patch.object(database, "get_all_users", return_value=[{"id": 1, "email": "a@b.com", "is_admin": False}]), \
             patch.object(database, "get_all_subscriptions", return_value=[]), \
             patch.object(database, "get_pending_payments", return_value=[]), \
             patch.object(database, "get_expired_payments", return_value=[]), \
             patch.object(database, "get_site_feedback", return_value=([{"id": 1, "status": "new", "message": "hi"}, {"id": 2, "status": "handled", "message": "ok"}], None)), \
             patch.object(database, "get_site_setting", return_value=(None, None)), \
             patch.object(database, "get_site_settings", return_value=({}, None)):
            ov = portal.get_admin_overview()
            self.assertTrue(ov["ok"])
            self.assertEqual(ov["summary"]["total_users"], 1)
            self.assertEqual(ov["summary"]["unhandled_feedback"], 1)
            self.assertFalse(ov["feedback"][0]["handled"])
            self.assertTrue(ov["feedback"][1]["handled"])

        # 5. P0 #2: Allowlisted QR image endpoint serves wechat/alipay and rejects unknown
        st_wx, hdr_wx, body_wx = asyncio.run(_asgi_request("GET", "/api/v2/payment-qr/wechat"))
        self.assertEqual(st_wx, 200)
        self.assertIn("image/jpeg", hdr_wx.get("content-type", ""))
        self.assertGreater(len(body_wx), 1000)
        st_ali, hdr_ali, _ = asyncio.run(_asgi_request("GET", "/api/v2/payment-qr/alipay"))
        self.assertEqual(st_ali, 200)
        self.assertIn("image/jpeg", hdr_ali.get("content-type", ""))
        st_bad, _ = call_json("GET", "/api/v2/payment-qr/secrets")
        self.assertEqual(st_bad, 404)

    def test_password_change_and_reset_guards(self):
        from unittest.mock import patch
        from api import auth_web
        import database

        # Guest cannot change password or issue admin reset code
        st_unauth, _ = call_json("POST", "/api/v2/auth/change-password", {
            "current_password": "old", "new_password": "newpassword1", "confirm_password": "newpassword1",
        })
        self.assertEqual(st_unauth, 401)
        st_admin_unauth, _ = call_json("POST", "/api/v2/admin/users/reset-code", {"email": "a@b.com"})
        self.assertEqual(st_admin_unauth, 401)

        # Logged-in handle_change_password validates current password, mismatch, and updates cleanly
        user_ctx = {"user_id": 72, "email": "vip@example.com", "is_admin": False}
        fake_row = {"id": 72, "email": "vip@example.com", "password_hash": "dummy"}
        with patch.object(auth_web, "is_supabase_configured", return_value=True), \
             patch.object(database, "get_user_by_email", return_value=fake_row):
            with patch.object(database, "verify_password", return_value=False):
                ok_bad, msg_bad = auth_web.handle_change_password(user_ctx, "wrong", "newpass123", "newpass123")
                self.assertFalse(ok_bad)
                self.assertIn("当前密码不正确", msg_bad)

            with patch.object(database, "verify_password", side_effect=[True, False]), \
                 patch.object(database, "update_user_password", return_value=(True, None)) as mock_upd, \
                 patch.object(database, "invalidate_reset_codes", return_value=True) as mock_inv:
                ok_good, msg_good = auth_web.handle_change_password(user_ctx, "oldpass", "newpass123", "newpass123")
                self.assertTrue(ok_good)
                self.assertIn("修改成功", msg_good)
                self.assertTrue(mock_upd.called)
                self.assertTrue(mock_inv.called)

    def test_postclose_newer_snapshot_overrides_stale_eod(self):
        from unittest.mock import patch
        from api import services

        fake_live = {
            "trade_date": "20261214",
            "previous_date": "20261211",
            "quote_time": "2026-12-14T15:05:06+08:00",
            "summary": {
                "up": 3743,
                "down": 1673,
                "flat": 162,
                "amount_yi": 14989.66,
                "limit_up": 51,
                "limit_down": 7,
                "broken": 47,
                "high_board": 6,
            },
            "stocks": [
                {"ts_code": "000721.SZ", "code": "000721", "name": "西安饮食", "industry": "酒店餐饮", "price": 15.0, "open": 14.5, "high": 15.0, "low": 14.2, "pre_close": 13.64, "pct_chg": 9.97, "amount": 1.2e9, "limit_status": "U", "boards": 6, "previous_boards": 5},
                {"ts_code": "600519.SH", "code": "600519", "name": "贵州茅台", "industry": "白酒", "price": 1500.0, "open": 1490.0, "high": 1510.0, "low": 1485.0, "pre_close": 1480.0, "pct_chg": 1.35, "amount": 3.5e9, "limit_status": "", "boards": 0, "previous_boards": 0},
                {"ts_code": "000001.SZ", "code": "000001", "name": "平安银行", "industry": "银行", "price": 11.2, "open": 11.0, "high": 11.3, "low": 11.0, "pre_close": 11.0, "pct_chg": 1.82, "amount": 1.1e9, "limit_status": "", "boards": 0, "previous_boards": 0},
            ],
        }
        with patch.object(services, "_session_mode", return_value={"mode": "postmarket", "phase": "收盘", "label": "盘后复盘", "hint": "", "beijing_time": "2026-12-14 15:58:00"}), \
             patch.object(services.live_mod, "read_file", return_value=fake_live):
            ck = services.get_cockpit([])
            t = ck["thermometer"]
            self.assertFalse(t["is_live"])
            self.assertTrue(t["is_closing_snapshot"])
            self.assertEqual(t["trade_date"], "2026-12-14")
            self.assertEqual(t["up_count"], 3743)
            self.assertEqual(t["down_count"], 1673)
            self.assertEqual(t["limit_up"], 51)
            self.assertEqual(t["max_height"], 6)
            self.assertAlmostEqual(t["median_pct"], 1.82, places=2)
            self.assertEqual(ck["short_term"]["today_date"], "2026-12-14")
            self.assertEqual(ck["short_term"]["today_leaders"][0]["code"], "000721.SZ")
            self.assertEqual(ck["short_term"]["today_leaders"][0]["limit_times"], 6)

    def test_auction_phase_and_vip_live_quotes_gate(self):
        import datetime as dt
        from unittest.mock import patch
        import auth
        from api import auth_web, resilient_feeds
        from quantplay.server import intraday_data as I

        cal = {"start_date": "20261201", "end_date": "20261231", "open_dates": ["20261214"]}
        t_pre = dt.datetime(2026, 12, 14, 9, 20, tzinfo=I.CST)
        t_auc = dt.datetime(2026, 12, 14, 9, 26, tzinfo=I.CST)
        t_trd = dt.datetime(2026, 12, 14, 10, 15, tzinfo=I.CST)
        t_cls = dt.datetime(2026, 12, 14, 15, 4, tzinfo=I.CST)
        self.assertEqual(I.phase(t_pre, cal), "开盘前")
        self.assertFalse(I.should_collect(t_pre, cal))
        self.assertEqual(I.phase(t_auc, cal), "集合竞价")
        self.assertTrue(I.should_collect(t_auc, cal))
        self.assertEqual(I.phase(t_trd, cal), "交易中")
        self.assertTrue(I.should_collect(t_trd, cal))
        self.assertEqual(I.phase(t_cls, cal), "收盘")
        self.assertTrue(I.should_collect(t_cls, cal))

        # Guest must receive 401
        st_g, data_g = call_json("POST", "/api/v2/live/quotes", {"codes": ["600519.SH"]})
        self.assertEqual(st_g, 401)
        self.assertTrue(data_g["vip_required"])

        # Free logged-in user must receive 403
        free_tok = auth.create_jwt_token(501, "free@example.com", is_admin=False)
        async def _call_with_tok(tok):
            raw = json.dumps({"codes": ["600519.SH"]}).encode("utf-8")
            scope = {
                "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
                "method": "POST", "scheme": "http", "path": "/api/v2/live/quotes",
                "raw_path": b"/api/v2/live/quotes", "query_string": b"",
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"authorization", f"Bearer {tok}".encode("utf-8")),
                ],
                "server": ("127.0.0.1", 8000), "client": ("127.0.0.1", 12345),
            }
            sent = False
            st_box = [0]
            chunks = []
            async def receive():
                nonlocal sent
                if not sent:
                    sent = True
                    return {"type": "http.request", "body": raw, "more_body": False}
                await asyncio.Future()
                return {"type": "http.disconnect"}
            async def send(msg):
                if msg["type"] == "http.response.start":
                    st_box[0] = msg["status"]
                elif msg["type"] == "http.response.body":
                    chunks.append(msg.get("body", b""))
            await app(scope, receive, send)
            return st_box[0], json.loads(b"".join(chunks).decode("utf-8"))

        with patch.object(auth_web, "build_user_profile", return_value={"logged_in": True, "user_id": 501, "is_vip": False, "is_admin": False}):
            st_free, data_free = asyncio.run(_call_with_tok(free_tok))
            self.assertEqual(st_free, 403)
            self.assertTrue(data_free["vip_required"])

        # VIP user receives 200 fast quotes
        with patch.object(auth_web, "build_user_profile", return_value={"logged_in": True, "user_id": 502, "is_vip": True, "vip_tier": "pro", "is_admin": False}), \
             patch.object(resilient_feeds, "fetch_batch_quotes", return_value={"600519.SH": {"price": 1520.0, "pct_chg": 2.15, "quote_time": "20261214101500"}}):
            st_vip, data_vip = asyncio.run(_call_with_tok(free_tok))
            self.assertEqual(st_vip, 200)
            self.assertTrue(data_vip["ok"])
            self.assertEqual(data_vip["items"]["600519.SH"]["price"], 1520.0)

    def test_auction_freeze_and_hub_service(self):
        import tempfile
        from unittest.mock import patch
        from api import auction_service
        from quantplay.server import intraday_data as I

        with tempfile.TemporaryDirectory() as tmpd:
            tmp_cache = Path(tmpd)
            fake_snap = {
                "trade_date": "2026-12-15",
                "previous_date": "20261214",
                "is_auction": True,
                "phase": "集合竞价",
                "collected_at": "2026-12-15T09:25:07+08:00",
                "quote_time": "2026-12-15T09:25:00+08:00",
                "summary": {"up": 941, "down": 3925, "flat": 588, "amount_yi": 115.35, "up5": 23, "down5": 19, "limit_up": 8, "limit_down": 3, "high_board": 4, "breadth_pct": 19.3},
                "indexes": [{"code": "sh000001", "name": "上证指数", "price": 3600.0, "pct_chg": -0.65}],
                "sectors": [],
                "stocks": [
                    {"ts_code": "000721.SZ", "code": "000721", "name": "西安饮食", "industry": "酒店餐饮", "price": 10.5, "pre_close": 10.05, "pct_chg": 4.48, "amount_yi": 0.85, "turnover_rate": 1.2, "limit_status": "", "boards": None, "previous_boards": 6, "trading": True},
                    {"ts_code": "600519.SH", "code": "600519", "name": "贵州茅台", "industry": "白酒", "price": 1535.8, "pre_close": 1539.8, "pct_chg": -0.26, "amount_yi": 0.31, "turnover_rate": 0.01, "limit_status": "", "boards": None, "previous_boards": 0, "trading": True},
                    {"ts_code": "300001.SZ", "code": "300001", "name": "一字龙", "industry": "电气设备", "price": 24.0, "pre_close": 20.0, "pct_chg": 20.0, "amount_yi": 0.42, "turnover_rate": 0.5, "limit_status": "U", "boards": 4, "previous_boards": 3, "trading": True},
                    {"ts_code": "000002.SZ", "code": "000002", "name": "核按钮股", "industry": "房地产", "price": 9.0, "pre_close": 10.0, "pct_chg": -10.0, "amount_yi": 0.55, "turnover_rate": 0.8, "limit_status": "D", "boards": None, "previous_boards": 2, "trading": True},
                ],
            }
            with patch.object(I, "CACHE", tmp_cache):
                I.freeze_auction_snapshot(fake_snap)
                self.assertTrue((tmp_cache / "market-auction-latest.json").is_file())
                self.assertTrue((tmp_cache / "auction_history" / "20261215.json.gz").is_file())
                self.assertTrue((tmp_cache / "auction_history" / "summary_index.json").is_file())
                hub = auction_service.get_auction_hub(watchlist_codes=["600519.SH"])
                self.assertTrue(hub["ready"])
                self.assertEqual(hub["meta"]["trade_date"], "2026-12-15")
                self.assertEqual(len(hub["prev_ladder_exam"]), 3)
                self.assertEqual(hub["prev_ladder_exam"][0]["code"], "000721.SZ")
                self.assertEqual(len(hub["radars"]["one_word_up"]), 1)
                self.assertEqual(len(hub["radars"]["nuke_down"]), 1)
                self.assertEqual(len(hub["personal"]["watchlist_auction"]), 1)
                self.assertIn("all", hub["industries"])

                # Industry constituent drilldown on frozen auction snapshot
                drill = auction_service.get_auction_industry_stocks("酒店餐饮", date_param="20261215")
                self.assertTrue(drill["ok"])
                self.assertEqual(drill["industry"], "酒店餐饮")
                self.assertEqual(drill["summary"]["count"], 1)
                self.assertEqual(drill["stocks"][0]["code"], "000721.SZ")

                from urllib.parse import quote
                st_ind, data_ind = call_json("GET", f"/api/v2/auction/industry/{quote('电气设备')}?date=20261215&refresh=1")
                self.assertEqual(st_ind, 200)
                self.assertTrue(data_ind["ok"])
                self.assertEqual(data_ind["stocks"][0]["code"], "300001.SZ")
                self.assertEqual(data_ind["stocks"][0]["limit_status"], "U")

        st_a, data_a = call_json("GET", "/api/v2/auction")
        self.assertEqual(st_a, 200)
        self.assertIn("ready", data_a)

    def test_strategy_pools_preserve_evidence_and_live_summary(self):
        from unittest.mock import patch
        from api import services

        fake_evening = {
            "date": "20261214",
            "date_display": "2026-12-14",
            "pools": {
                "pool_10am_first": {
                    "title": "⚡ 10:00前换手首板池（#125 × #030）",
                    "count": 2,
                    "methodology_note": "首板说明",
                    "next_day_anchor": "次日锚点",
                    "items": [
                        {
                            "code": "001259",
                            "name": "利仁科技",
                            "industry": "小家电",
                            "first_time": "09:25:00",
                            "limit_times": 1,
                            "close": 36.97,
                            "circ_mv_yi": 17.58,
                            "seal_yi": 0.49,
                            "zbc": 1,
                            "turnover_rate": 12.6,
                            "tags": ["#125 十点前首板", "#030 小市值(<50亿)"],
                            "risks": [],
                        },
                        {
                            "code": "600576",
                            "name": "祥源文旅",
                            "industry": "旅游及景区",
                            "first_time": "09:42:00",
                            "limit_times": 1,
                            "close": 5.63,
                            "circ_mv_yi": 45.0,
                            "seal_yi": 0.12,
                            "zbc": 2,
                            "turnover_rate": 9.8,
                            "tags": ["#125 十点前首板"],
                            "risks": ["⚠️ 近5日 2 次长上影"],
                        },
                    ],
                }
            },
        }
        fake_live = {
            "trade_date": "20261215",
            "quote_time": "2026-12-15T11:30:00+08:00",
            "stocks": [
                {"ts_code": "001259.SZ", "price": 40.67, "pct_chg": 10.01, "limit_status": "U"},
                {"ts_code": "600576.SH", "price": 5.10, "pct_chg": -9.41, "limit_status": ""},
            ],
        }
        orig_load_json = services.load_json
        def _fake_load_json(rel, default=None):
            if rel == "data/evening_plan/latest.json":
                return fake_evening
            return orig_load_json(rel, default)

        with patch.object(services, "load_json", side_effect=_fake_load_json), \
             patch.object(services.live_mod, "read_file", return_value=fake_live):
            hub = services.get_stocks_hub()
            pools = hub["strategy_pools"]
            self.assertEqual(len(pools), 1)
            p0 = pools[0]
            self.assertEqual(p0["date"], "2026-12-14")
            self.assertTrue(p0["live_summary"]["is_live"])
            self.assertEqual(p0["live_summary"]["limit_up"], 1)
            self.assertEqual(p0["live_summary"]["big_loss"], 1)
            it0, it1 = p0["items"][0], p0["items"][1]
            self.assertEqual(it0["first_time"], "09:25:00")
            self.assertEqual(it0["circ_mv_yi"], 17.6)
            self.assertEqual(it0["live_tag"], "涨停晋级")
            self.assertIn("#125 十点前首板", it0["tags"])
            self.assertEqual(it1["live_tag"], "大面掉队")
            self.assertEqual(len(it1["risks"]), 1)

    def test_hub_top_level_trade_date_and_asof(self):
        for ep in ("/api/v2/themes", "/api/v2/stocks", "/api/v2/review"):
            st, data = call_json("GET", ep)
            self.assertEqual(st, 200, ep)
            self.assertIn("trade_date", data, ep)
            self.assertIn("asof", data, ep)
            self.assertEqual(data["trade_date"], data["asof"], ep)

    def test_limit_theme_primary_clustering(self):
        from api import services
        recs = [
            {"code": "600376.SH", "name": "首开股份", "industry": "地产", "full_theme": "人形机器人+间接持股宇树+北京国资", "limit_times": 4, "first_time": "093000"},
            {"code": "000001.SZ", "name": "电机股", "industry": "机电", "full_theme": "人形机器人+空心杯电机+运动控制", "limit_times": 2, "first_time": "093500"},
            {"code": "000002.SZ", "name": "丝杠股", "industry": "汽车", "full_theme": "人形机器人丝杠+昆山基地投产", "limit_times": 1, "first_time": "100000"},
            {"code": "000003.SZ", "name": "JEPA1", "industry": "软件", "full_theme": "JEPA+智能驾驶", "limit_times": 2, "first_time": "094000"},
            {"code": "000004.SZ", "name": "JEPA2", "industry": "算力", "full_theme": "参股考拉悠然（JEPA概念）+算力调度", "limit_times": 2, "first_time": "094500"},
        ]
        groups = services._cluster_limit_theme_records(recs)
        by_theme = {g["theme"]: g for g in groups}
        self.assertIn("人形机器人", by_theme)
        self.assertEqual(by_theme["人形机器人"]["count"], 3)
        self.assertEqual(by_theme["人形机器人"]["max_height"], 4)
        self.assertEqual(by_theme["人形机器人"]["tier_summary"], "4板×1 · 2板×1 · 1板×1")
        # JEPA 只有一个直接 'JEPA'，另一个包含 'JEPA'（不满足>=2的精确频次，但我们可以验证如果仅2只时是否归并）
        self.assertGreaterEqual(len(groups), 2)


if __name__ == "__main__":
    unittest.main()
