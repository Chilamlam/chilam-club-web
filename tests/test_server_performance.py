import importlib
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import pandas as pd

import page_live_quote as quotes
import review_runtime
import site_data
import workbench_insights_ui as insights


class ServerPerformanceTests(unittest.TestCase):
    def test_immutable_release_skips_source_scanning(self):
        with patch.dict(os.environ, {"CHILAM_IMMUTABLE_RELEASE": "1"}), \
             patch.object(Path, "read_bytes", side_effect=AssertionError("source scanned")), \
             patch.object(importlib, "reload") as reload:
            self.assertEqual(review_runtime.refresh_review_modules(), ())
            reload.assert_not_called()

    def test_quote_refresh_preserves_another_symbol_and_other_page_caches(self):
        symbol = {"market": "A_SHARE", "tx_code": "sh600519", "display": "600519"}
        with patch.object(quotes, "resolve_candidates", return_value=[{"sym": symbol}]) as resolve, \
             patch.object(quotes.get_quote, "clear") as quote_clear, \
             patch.object(quotes.get_minute_line, "clear") as minute_clear, \
             patch.object(quotes.get_kline, "clear") as kline_clear, \
             patch.object(quotes.st.cache_data, "clear") as clear_all:
            quotes.refresh_symbol("600519")
            resolve.clear.assert_called_once_with("600519")
            quote_clear.assert_called_once_with(symbol)
            minute_clear.assert_called_once_with(symbol)
            self.assertTrue(kline_clear.call_args_list)
            self.assertTrue(all(call.args[0] == symbol for call in kline_clear.call_args_list))
            clear_all.assert_not_called()

    def test_published_file_replacement_invalidates_calculations_immediately(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(site_data, "ROOT", Path(directory)):
            prices = Path(directory) / "data/scorecard/prices.csv"
            prices.parent.mkdir(parents=True)
            prices.write_text("date,close\n20261202,10\n", encoding="utf-8")
            insights._load_insights.clear()
            with patch.object(insights, "_calculate", side_effect=lambda *args: {
                "prices": args[3], "archives": {}
            }) as calculate:
                first = insights.load_insights("20261202")
                self.assertEqual(first["prices"]["close"].iloc[0], 10)
                first["prices"].loc[0, "close"] = -1
                again = insights.load_insights("20261202")
                self.assertEqual(again["prices"]["close"].iloc[0], 10)
                self.assertEqual(calculate.call_count, 1)
                replacement = prices.with_suffix(".new")
                replacement.write_text("date,close\n20261202,125\n", encoding="utf-8")
                replacement.replace(prices)
                refreshed = insights.load_insights("20261202")
                self.assertEqual(refreshed["prices"]["close"].iloc[0], 125)
                self.assertEqual(calculate.call_count, 2)
            insights._load_insights.clear()
