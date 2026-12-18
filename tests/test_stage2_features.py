"""Stage 2 regression tests: S2-01 Alerts/Webhook, S2-02 Review Plans, S2-03 Admin Ops Health."""
from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from api import alerts, portal


class Stage2FeaturesTest(unittest.TestCase):
    def test_webhook_url_ssrf_whitelist(self):
        self.assertTrue(alerts.validate_webhook_url("")[0])
        self.assertTrue(alerts.validate_webhook_url("https://open.feishu.cn/open-apis/bot/v2/hook/abc")[0])
        self.assertTrue(alerts.validate_webhook_url("https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=123")[0])
        self.assertTrue(alerts.validate_webhook_url("https://oapi.dingtalk.com/robot/send?access_token=xyz")[0])

        # Reject insecure scheme / SSRF hosts / arbitrary domains
        for bad in (
            "http://open.feishu.cn/hook/abc",
            "https://127.0.0.1:8000/admin",
            "https://169.254.169.254/latest/meta-data",
            "https://evil.example.com/webhook",
        ):
            ok, msg = alerts.validate_webhook_url(bad)
            self.assertFalse(ok, f"Should reject {bad}")
            self.assertTrue(msg)

    def test_review_plans_sanitize_and_enrich(self):
        raw = [
            {
                "id": "600519_2026-12-18",
                "code": "600519.sh",
                "name": "贵州茅台",
                "source": "条件选股",
                "added_date": "2026-12-18",
                "entry_price": 1500.0,
                "trigger_cond": "放量站上5日线",
                "invalid_cond": "跌破1450",
                "status": "watching",
            },
            {"id": "600519_2026-12-18", "code": "600519.SH"},  # duplicate id ignored
            {"code": "000001.SZ", "status": "unknown_status"},
        ]
        clean = alerts.sanitize_review_plans(raw)
        self.assertEqual(len(clean), 2)
        self.assertEqual(clean[0]["code"], "600519.SH")
        self.assertEqual(clean[1]["status"], "watching")

        fake_prices = {"600519": {"price": 1575.0, "pct": 2.5, "name": "贵州茅台"}}
        with patch.object(alerts, "_price_lookup_map", return_value=(fake_prices, True)):
            enriched, is_live = alerts.enrich_review_plans(clean)
        self.assertTrue(is_live)
        self.assertAlmostEqual(enriched[0]["since_pct"], 5.0, places=2)
        self.assertEqual(enriched[0]["latest_price"], 1575.0)
        self.assertIsNone(enriched[1]["since_pct"])

    def test_evaluate_alerts_triggers(self):
        fake_prices = {"300750": {"price": 220.0, "pct": 8.4, "name": "宁德时代"}}
        fake_abn = {
            "tomorrow_watch": [
                {"code": "300750.SZ", "name": "宁德时代", "trigger_pct": 9.5, "trigger_price": 240.9, "rule": "10日100%"}
            ]
        }
        fake_derived = {"breadth": {"down": 4200}}
        with patch.object(alerts, "_price_lookup_map", return_value=(fake_prices, True)), \
             patch.object(alerts.store, "load_json", side_effect=lambda rel, d=None: fake_abn if "abnormal" in rel else fake_derived), \
             patch.object(alerts.store, "load_csv", return_value=None):
            res = alerts.evaluate_alerts(
                ["300750.SZ"],
                {"watchlist_pct_abs": 7.0, "watchlist_abnormal": True, "market_extreme_down": 4000},
            )
        kinds = {t["kind"] for t in res["triggers"]}
        self.assertIn("watchlist_move", kinds)
        self.assertIn("watchlist_abnormal", kinds)
        self.assertIn("market_extreme", kinds)
        self.assertEqual(res["count"], 3)

    def test_admin_ops_health_reads_safe_state_files(self):
        with tempfile.TemporaryDirectory() as td:
            p = Path(td)
            (p / "batch.json").write_text(
                json.dumps({"run_id": "20261218-test", "date": "20261218", "status": "ok", "secret_should_not_leak": "xxx"}),
                encoding="utf-8",
            )
            (p / "health.json").write_text(
                json.dumps({"healthy": True, "checked_at": "2026-12-18 12:00:00", "errors": []}),
                encoding="utf-8",
            )
            with patch.dict(os.environ, {"CHILAM_STATE_DIR": td}):
                res = portal.get_admin_ops_health(days=7)
        self.assertTrue(res["ok"])
        self.assertTrue(res["state_dir_available"])
        self.assertEqual(res["server_states"]["batch"]["status"], "ok")
        self.assertNotIn("secret_should_not_leak", res["server_states"]["batch"])
        self.assertTrue(res["server_states"]["health"]["healthy"])
        self.assertFalse(res["server_states"]["backup"]["available"])


if __name__ == "__main__":
    unittest.main()
