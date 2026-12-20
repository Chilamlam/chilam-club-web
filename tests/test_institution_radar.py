"""Tests for institution_radar engine, rebalance impact calculator, alerts integration, and API routes."""
from __future__ import annotations

import asyncio
from datetime import date
import json
import unittest

from starlette.requests import Request

from api import alerts, app as api_app, institution_radar as ir


class TestInstitutionRadar(unittest.TestCase):
    def test_radar_payload_structure(self):
        res = ir.get_institution_radar_payload()
        self.assertTrue(res["ok"])
        self.assertIn(res["overall"]["level"], ("normal", "warning", "guard", "danger"))
        eg = res["etf_guard"]
        self.assertIn("summary", eg)
        self.assertIn("etfs", eg)
        self.assertIn("index_summary", eg)
        ls = res["liquidity_stress"]
        self.assertIn("checks", ls)
        self.assertEqual(len(ls["checks"]), 4)
        self.assertIn("futures", ls)
        self.assertTrue(len(res["rebalance_calendar"]) >= 4)

    def test_rebalance_calendar_upcoming(self):
        cal = ir.get_rebalance_calendar(today=date(2026, 12, 20))
        upcoming = [e for e in cal if e["days_left"] >= 0]
        self.assertTrue(len(upcoming) >= 1)
        self.assertEqual(upcoming[0]["date"], "2027-02-28")

    def test_rebalance_impact_tail_and_custom(self):
        tail = ir.compute_rebalance_impact(index_code="000300.SH")
        self.assertTrue(tail["ok"])
        self.assertEqual(tail["mode"], "tail_watch")
        self.assertTrue(len(tail["rows"]) > 0)
        first = tail["rows"][0]
        self.assertIn("impact_days", first)
        self.assertIn("risk_tags", first)

        custom = ir.compute_rebalance_impact([{"code": "600519", "passive_yi": 20.0, "direction": "out"}])
        self.assertTrue(custom["ok"])
        self.assertEqual(custom["mode"], "custom")
        self.assertEqual(len(custom["rows"]), 1)
        self.assertEqual(custom["rows"][0]["code"], "600519.SH")
        self.assertGreater(custom["rows"][0]["impact_days"], 0)

    def test_alerts_rules_include_radar_toggles(self):
        self.assertIn("etf_guard_alert", alerts.DEFAULT_ALERT_RULES)
        self.assertIn("liquidity_shock_alert", alerts.DEFAULT_ALERT_RULES)
        ev = alerts.evaluate_alerts([], {"etf_guard_alert": True, "liquidity_shock_alert": True})
        self.assertTrue(ev["ok"])
        self.assertIsInstance(ev["triggers"], list)

    def test_http_endpoints(self):
        req1 = Request({"type": "http", "method": "GET", "path": "/api/v2/radar/institution", "query_string": b"", "headers": []})
        r1 = api_app.api_institution_radar(req1)
        self.assertEqual(r1.status_code, 200)
        j1 = json.loads(r1.body.decode("utf-8"))
        self.assertTrue(j1["ok"])
        self.assertIn("etf_guard", j1)
        self.assertIn("liquidity_stress", j1)

        req2 = Request({"type": "http", "method": "GET", "path": "/api/v2/toolbox/rebalance-impact", "query_string": b"index=000300.SH", "headers": []})
        r2 = asyncio.run(api_app.api_rebalance_impact(req2))
        self.assertEqual(r2.status_code, 200)
        self.assertTrue(json.loads(r2.body.decode("utf-8"))["ok"])

        payload = json.dumps({"items": [{"code": "600519", "passive_yi": 25, "direction": "out"}]}).encode("utf-8")
        async def _recv():
            return {"type": "http.request", "body": payload, "more_body": False}
        req3 = Request({"type": "http", "method": "POST", "path": "/api/v2/toolbox/rebalance-impact", "query_string": b"", "headers": []}, receive=_recv)
        r3 = asyncio.run(api_app.api_rebalance_impact(req3))
        self.assertEqual(r3.status_code, 200)
        self.assertEqual(len(json.loads(r3.body.decode("utf-8"))["rows"]), 1)

    def test_agent_mcp_tool_dispatch(self):
        from api import agent_core

        self.assertIn("get_institution_radar", agent_core.TOOL_MAP)
        res = agent_core.dispatch_tool(
            "get_institution_radar",
            {"include_rebalance": True, "rebalance_index": "000300.SH"},
        )
        self.assertIn("data", res)
        self.assertIn("etf_guard", res["data"])
        self.assertIn("liquidity_stress", res["data"])
        self.assertIn("rebalance_impact", res["data"])
        self.assertTrue(len(res["data"]["rebalance_impact"]["rows"]) > 0)


if __name__ == "__main__":
    unittest.main()
