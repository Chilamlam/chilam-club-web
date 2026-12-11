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
        return {"type": "http.request", "body": b"", "more_body": False}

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
        st, q = call_json("GET", "/api/v2/ai/quota")
        self.assertEqual(st, 200)
        self.assertIn("news_limit", q)
        self.assertIn("stock_limit", q)
        st2, res = call_json("POST", "/api/v2/ai/mine-news", {
            "news_id": "unit_test_ssd",
            "title": "调查公司：满产SSD供货持续紧张 价格连续七个季度上涨",
        })
        self.assertEqual(st2, 200)
        self.assertTrue(res["ok"])
        self.assertIn("extraction", res)
        self.assertIn("price_vs_news", res["grounded"])
        self.assertIn("highlight_industry_codes", res["grounded"])

    def test_industry_drilldown_and_stock_7d_news(self):
        st, d = call_json("GET", "/api/v2/themes/industry/801082.SI/stocks")
        self.assertEqual(st, 200)
        self.assertTrue(d["ok"])
        self.assertIn("stocks", d)
        st2, n = call_json("GET", "/api/v2/stocks/600519.SH/news")
        self.assertEqual(st2, 200)
        self.assertTrue(n["ok"])
        self.assertGreaterEqual(len(n["external_links"]), 4)


if __name__ == "__main__":
    unittest.main()
