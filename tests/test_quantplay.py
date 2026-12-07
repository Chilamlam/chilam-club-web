import json
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from quantplay_bridge import dispatch, ROOT


class QuantPlayIntegrationTests(unittest.TestCase):
    def test_existing_production_credential_layout_and_environment_override(self):
        import os
        import page_quantplay
        with patch.dict(os.environ, {}, clear=True), patch.object(page_quantplay.st, "secrets", {"db": {"TUSHARE_TOKEN": "fixture-nested"}}):
            self.assertEqual(page_quantplay._credential(), "fixture-nested")
            with patch.dict(os.environ, {"QP_TUSHARE_TOKEN": "fixture-env"}):
                self.assertEqual(page_quantplay._credential(), "fixture-env")

    def test_collector_accepts_existing_production_credential_layout(self):
        import tempfile
        from quantplay.server import collect_research as collector
        with tempfile.TemporaryDirectory() as folder:
            config = Path(folder) / "secrets.toml"
            config.write_text('[db]\nTUSHARE_TOKEN = "fixture-collector"\n', encoding="utf-8")
            with patch("sys.argv", ["collector", "--secrets-file", str(config)]), patch.object(collector.T, "_TOKEN", ""), patch.object(collector.T, "_pro"), patch.object(collector.T, "resolve_trade_date", return_value="20261204"), patch.object(collector.R, "snapshot", return_value={"trade_date": "20261204", "stocks": [], "themes": [], "rank_coverage": [0], "source_errors": []}), patch("builtins.print"):
                collector.main()
                self.assertEqual(collector.T._TOKEN, "fixture-collector")

    def test_research_query_preserves_theme_and_scenario(self):
        provider=Mock()
        dispatch(provider,{'id':'research','requests':['/api/intraday_timeline/theme_card?trade_date=2026-12-04&ts_code=000158.SZ&scenario_change=5&index_change=-0.5']})
        provider.fetch.assert_called_once_with('/api/intraday_timeline/theme_card',{'trade_date':['2026-12-04'],'ts_code':['000158.SZ'],'scenario_change':['5'],'index_change':['-0.5']})

    def test_research_bundle_imports_without_sibling_checkout(self):
        from quantplay.server import research_data, deviation_rules, theme_rules
        self.assertEqual(research_data.BENCHMARKS['STAR'][0],'000688.SH')
        self.assertEqual(deviation_rules.market_rules('sz300001')['limit'],20)
        self.assertTrue(theme_rules.is_attribute_board('融资融券'))

    def test_read_request_preserves_dates_and_unicode(self):
        provider = Mock()
        provider.fetch.return_value = {"success": True, "data": {"name": "中文"}}
        result = dispatch(provider, {"id": "batch1", "requests": ["/api/lhb/seats?trade_date=2026-12-04&code=000001"]})
        provider.fetch.assert_called_once_with("/api/lhb/seats", {"trade_date": ["2026-12-04"], "code": ["000001"]})
        self.assertEqual(result["results"][0]["data"]["name"], "中文")

    def test_component_cannot_request_remote_urls_or_write_routes(self):
        provider = Mock()
        for path in ("https://example.com/api/sentiment", "//example.com/api/sentiment", "/api/cn_futures/hot_options/anomaly/send", "/api/intraday_timeline/live_drill/start", "/api/sentiment?trade_date=1&trade_date=2", "/api/sentiment?token=private", "/../../secrets"):
            result = dispatch(provider, {"id": "a", "requests": [path]})
            self.assertFalse(result["results"][0]["success"])
        provider.fetch.assert_not_called()

    def test_batch_is_bounded(self):
        for request in (None, {}, {"id":"a","requests":[]}, {"id":"a","requests":["/api/ping"]*9}):
            with self.assertRaises(ValueError):
                dispatch(Mock(), request)

    def test_component_package_is_self_contained_and_has_no_private_token(self):
        import re
        html = (ROOT / "frontend/index.html").read_text(encoding="utf-8")
        paths = re.findall(r'(?:src|href)="((?:static|static_shim)/[^"]+)"', html)
        self.assertGreater(len(paths), 3)
        for path in paths:
            # 样式表带内容哈希版本号（?v=xxxxxxxx），校验文件时去掉查询串
            self.assertTrue((ROOT / "frontend" / path.split("?", 1)[0]).is_file(), path)
        self.assertIn('data-embedded="true"', html)
        self.assertFalse((ROOT / "server/.local_token").exists())

    def test_component_embeds_host_navigation_and_design_system(self):
        html = (ROOT / "frontend/index.html").read_text(encoding="utf-8")
        self.assertIn("static/css/design_system.css", html)
        self.assertRegex(html, r"static/css/design_system\.css\?v=[0-9a-f]{8}")
        self.assertTrue('aria-label="任务导航"' in html)
        self.assertTrue('id="workspace-back"' in html)
        self.assertFalse('data-host-menu-toggle' in html)
        self.assertTrue((ROOT / 'server/workflow.json').is_file())

    def test_site_and_workbench_share_core_design_tokens(self):
        import re
        site = (Path(__file__).resolve().parents[1] / "assets/site_design_system.css").read_text(encoding="utf-8")
        workbench = (ROOT / "frontend/static/css/design_system.css").read_text(encoding="utf-8")
        for site_token, workbench_token in (
            ("--site-accent", "--qp-accent"),
            ("--site-bg", "--qp-bg"),
            ("--site-ink", "--qp-ink"),
            ("--site-line", "--qp-line"),
            ("--site-nav", "--qp-nav"),
        ):
            site_value = re.search(rf"{re.escape(site_token)}:(#[0-9a-fA-F]{{6}})", site).group(1).lower()
            workbench_value = re.search(rf"{re.escape(workbench_token)}:(#[0-9a-fA-F]{{6}})", workbench).group(1).lower()
            self.assertEqual(site_value, workbench_value, site_token)

    def test_runtime_code_does_not_need_sibling_checkout(self):
        from quantplay.server.providers import RealProvider
        provider = RealProvider()
        self.assertEqual(provider.fetch("/api/ping", {})["data"]["source"], "tushare")
        manifest = json.loads((ROOT / "server/endpoints.json").read_text(encoding="utf-8"))
        self.assertEqual(sum(len(v) for v in manifest["modules"].values()), 97)


if __name__ == "__main__":
    unittest.main()
