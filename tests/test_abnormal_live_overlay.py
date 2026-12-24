"""Tests for live / fast-close full-market abnormal deviation recalculation."""
from __future__ import annotations

import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import pandas as pd

import abnormal_scanner as scanner
from api import services


def _build_synthetic_cache(tmp_path: Path):
    """Create a realistic 15-session history cache ending on 20261223 with 3 stocks:
    - 000573.SZ (深主板): closes at 6.75 (+9.93%) on 20261223; base 4.03 on 20261211 -> ~69.7% 10d dev
    - 300056.SZ (创业板): closes at 11.72 (+19.96%) on 20261223; then drops -19.97% to 9.38 on 20261224
    - 600001.SH (沪主板): goes ex-dividend on 20261224 (10-for-10 split: prev raw 20.00 -> pre_close 10.00 -> price 11.00 = +10%)
    """
    dates = [
        "20261203", "20261204", "20261207", "20261208", "20261209",
        "20261210", "20261211", "20261214", "20261215", "20261216",
        "20261217", "20261218", "20261221", "20261222", "20261223",
    ]
    closes_573 = [
        3.90, 3.85, 3.76, 4.14, 4.02,
        4.05, 4.03, 4.05, 4.10, 4.19,
        4.61, 5.07, 5.58, 6.14, 6.75,
    ]
    closes_056 = [
        7.40, 7.45, 7.50, 7.55, 7.60,
        7.50, 7.48, 7.55, 7.60, 7.70,
        7.85, 8.10, 8.50, 9.77, 11.72,
    ]
    closes_600 = [
        10.0, 10.2, 10.4, 10.6, 10.8,
        11.0, 11.2, 11.5, 12.0, 13.0,
        14.3, 15.73, 17.30, 18.18, 20.00,
    ]

    rows = []
    for code, series in [("000573.SZ", closes_573), ("300056.SZ", closes_056), ("600001.SH", closes_600)]:
        for i, (d, c) in enumerate(zip(dates, series)):
            pc = series[i - 1] if i > 0 else c
            pct = round((c / pc - 1.0) * 100.0, 2) if i > 0 else 0.0
            rows.append({
                "trade_date": d,
                "ts_code": code,
                "close": c,
                "pre_close": pc,
                "pct_chg": pct,
                "adj_close": c * 1.5,
            })

    hist_path = tmp_path / "abn_market_cache.csv.gz"
    pd.DataFrame(rows).to_csv(hist_path, index=False, compression="gzip")

    idx_399107 = {d: 2131.0 - i * 3.25 for i, d in enumerate(dates)}
    idx_399107["20261211"] = 2131.95
    idx_399107["20261223"] = 2085.40
    idx_399102 = {d: 2910.43 for d in dates}
    idx_000002 = {d: 3752.17 for d in dates}
    idx_000688 = {d: 1246.21 for d in dates}
    idx_899050 = {d: 781.82 for d in dates}

    idx_path = tmp_path / "abn_index_cache.json"
    idx_path.write_text(
        json.dumps({
            "399107.SZ": idx_399107,
            "399102.SZ": idx_399102,
            "000002.SH": idx_000002,
            "000688.SH": idx_000688,
            "899050.BJ": idx_899050,
        }),
        encoding="utf-8",
    )
    return hist_path, idx_path


def _reset_scanner_memos():
    scanner._HIST_MEMO.update(rev=None, data=None)
    scanner._LIVE_BENCH_MEMO.update(date="", is_closing=False, ts=0.0, values={})
    scanner._OVERLAY_MEMO.update(key=None, ts=0.0, has_fallback=False, payload=None)


class AbnormalLiveOverlayTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self._tmp.name)
        self.hist_path, self.idx_path = _build_synthetic_cache(self.tmp_path)
        _reset_scanner_memos()

    def tearDown(self):
        _reset_scanner_memos()
        self._tmp.cleanup()

    def _live_snap(self):
        return {
            "trade_date": "2026-12-24",
            "phase": "收盘",
            "collected_at": "2026-12-24T15:05:02+08:00",
            "quote_time": "2026-12-24T15:00:03+08:00",
            "benchmark_indexes": [
                {"ts_code": "000002.SH", "tx_code": "sh000002", "price": 3757.52, "quote_time": "2026-12-24T15:00:03+08:00"},
                {"ts_code": "399107.SZ", "tx_code": "sz399107", "price": 2096.10, "quote_time": "2026-12-24T15:00:03+08:00"},
                {"ts_code": "399102.SZ", "tx_code": "sz399102", "price": 2938.85, "quote_time": "2026-12-24T15:00:03+08:00"},
                {"ts_code": "000688.SH", "tx_code": "sh000688", "price": 1263.06, "quote_time": "2026-12-24T15:00:03+08:00"},
                {"ts_code": "899050.BJ", "tx_code": "bj899050", "price": 796.15, "quote_time": "2026-12-24T15:00:03+08:00"},
            ],
            "stocks": [
                {
                    "ts_code": "000573.SZ",
                    "name": "粤宏远Ａ",
                    "industry": "区域地产",
                    "price": 7.36,
                    "pre_close": 6.75,
                    "pct_chg": 9.04,
                    "trading": True,
                },
                {
                    "ts_code": "300056.SZ",
                    "name": "中创环保",
                    "industry": "环境保护",
                    "price": 9.38,
                    "pre_close": 11.72,
                    "pct_chg": -19.97,
                    "trading": True,
                },
                {
                    "ts_code": "600001.SH",
                    "name": "测试除权",
                    "industry": "综合",
                    "price": 11.00,
                    "pre_close": 10.00,
                    "pct_chg": 10.00,
                    "trading": True,
                },
            ],
        }

    def test_overlay_live_scan_recalculates_post_close_and_ex_dividend(self):
        with (
            patch.object(scanner, "HIST_CACHE_PATH", self.hist_path),
            patch.object(scanner, "IDX_CACHE_PATH", self.idx_path),
        ):
            payload = scanner.overlay_live_scan(self._live_snap(), is_closing=True)

        self.assertIsNotNone(payload)
        self.assertEqual(payload["date"], "2026-12-24")
        self.assertEqual(payload["base_eod_date"], "2026-12-23")
        self.assertEqual(payload["data_source"], "fast_close")
        self.assertEqual(payload["benchmark_fallback"], [])

        hot_by_code = {r["code"]: r for r in payload["hot_deviations"]}
        self.assertIn("000573.SZ", hot_by_code)
        h573 = hot_by_code["000573.SZ"]
        self.assertEqual(h573["close"], 7.36)
        self.assertEqual(h573["pct_chg"], 9.04)
        self.assertGreater(h573["dev_10d"], 83.0)
        self.assertTrue(h573["within_limit"])
        self.assertLess(h573["next_trigger_pct"], 10.0)

        tmw_by_code = {r["code"]: r for r in payload["tomorrow_watch"]}
        self.assertIn("000573.SZ", tmw_by_code)
        self.assertEqual(tmw_by_code["000573.SZ"]["close"], 7.36)

        # 300056.SZ dropped -19.97% to 9.38 and drops out of hot_deviations
        self.assertNotIn("300056.SZ", hot_by_code)

        # 600001.SH ex-dividend +10% preserves continuous adjusted return
        self.assertIn("600001.SH", hot_by_code)
        self.assertEqual(hot_by_code["600001.SH"]["close"], 11.00)
        self.assertGreater(hot_by_code["600001.SH"]["dev_10d"], 90.0)
        self.assertIn("600001.SH", tmw_by_code)

    def test_simulate_symbol_bypass_includes_today_live_bar(self):
        with (
            patch.object(scanner, "HIST_CACHE_PATH", self.hist_path),
            patch.object(scanner, "IDX_CACHE_PATH", self.idx_path),
        ):
            res = scanner.simulate_symbol_bypass("000573.SZ", wait_pct=0.0, index_pct=0.0, live_snap=self._live_snap())

        self.assertTrue(res["ok"])
        self.assertEqual(res["asof"], "2026-12-24")
        self.assertEqual(res["close"], 7.36)
        self.assertGreater(res["dev_10d"], 83.0)
        self.assertEqual(res["source"], "abn_market_cache+live")

    def test_get_stocks_hub_post_close_uses_fast_close_and_exposes_tomorrow_watch(self):
        stale_abn_mon = {
            "date": "2026-12-23",
            "date_raw": "20261223",
            "tomorrow_watch": [],
            "today_watch": [],
            "hot_deviations": [{"code": "000573.SZ", "name": "粤宏远Ａ", "close": 6.75, "pct_chg": 9.93, "dev_10d": 69.67}],
            "recent_triggers": [],
        }

        def fake_load_json(rel_path: str, default=None):
            if rel_path == "data/speculation/abnormal_monitor.json":
                return stale_abn_mon
            return default if default is not None else {}

        with (
            patch.object(scanner, "HIST_CACHE_PATH", self.hist_path),
            patch.object(scanner, "IDX_CACHE_PATH", self.idx_path),
            patch.object(services, "load_json", side_effect=fake_load_json),
            patch.object(services, "load_csv", return_value=pd.DataFrame()),
            patch.object(services.live_mod, "read_file", return_value=self._live_snap()),
            patch.object(services, "_session_mode", return_value={"mode": "postmarket", "phase": "收盘"}),
        ):
            hub = services.get_stocks_hub()

        abn = hub["abnormal"]
        self.assertEqual(abn["date"], "2026-12-24")
        self.assertEqual(abn["base_eod_date"], "2026-12-23")
        self.assertFalse(abn["is_live"])
        self.assertTrue(abn["is_closing_snapshot"])
        self.assertEqual(abn["data_source"], "fast_close")
        self.assertGreaterEqual(abn["counts"]["tomorrow_watch"], 1)
        tmw_codes = [r["code"] for r in abn["tomorrow_watch"]]
        self.assertIn("000573.SZ", tmw_codes)
        hot_by_code = {r["code"]: r for r in abn["hot_deviations"]}
        self.assertEqual(hot_by_code["000573.SZ"]["close"], 7.36)
        self.assertEqual(hot_by_code["000573.SZ"]["pct_chg"], 9.04)

    def test_sse_vs_szse_independent_reset_after_10d_trigger(self):
        # Build a 20-day series that triggers 10d-100% on day 12, then keeps drifting higher.
        # SZSE resets both 10d and 30d; SSE resets 10d but preserves the 30d rolling base!
        closes = [
            10.0, 10.0, 10.0, 10.0, 11.0,
            12.1, 13.31, 14.64, 16.10, 17.71,
            19.48, 21.43,  # idx 11: +114.3% vs 10.0 -> triggers 10d-100%
            22.00, 22.50, 23.00, 23.50, 24.00,
        ]
        rows = []
        for i, c in enumerate(closes):
            pc = closes[i - 1] if i > 0 else c
            rows.append({
                "date": f"202612{i + 1:02d}",
                "close": c,
                "pre_close": pc,
                "pct_chg": round((c / pc - 1.0) * 100.0, 2) if i > 0 else 0.0,
                "adj_close": c,
                "index": 1000.0,
            })

        sh_res = scanner._eval_stock_series(rows, scanner.board_rules("600100.SH", "测试沪"), "20261201")
        sz_res = scanner._eval_stock_series(rows, scanner.board_rules("000100.SZ", "测试深"), "20261201")
        self.assertIsNotNone(sh_res)
        self.assertIsNotNone(sz_res)
        # 10d dev after reset is similar (~12%), but SSE 30d dev keeps base=10.0 (+140%), while SZSE reset to 21.43 (~12%)
        self.assertGreater(sh_res["dev_30d"], 130.0)
        self.assertLess(sz_res["dev_30d"], 25.0)
        self.assertEqual(sh_res["_state"]["start_30d"], 1)
        self.assertEqual(sz_res["_state"]["start_30d"], 12)

    def test_sse_3d_ordinary_arithmetic_sum_vs_szse_compound(self):
        # Two consecutive +9.8% days with flat index:
        # - SZSE compound: 1.098^2 - 1 = +20.56% >= 20% -> 1 ordinary trigger
        # - SSE arithmetic sum: 9.8% + 9.8% = +19.6% < 20% -> 0 ordinary triggers
        closes = [10.0, 10.0, 10.0, 10.0, 10.0, 10.98, 12.06]
        rows = []
        for i, c in enumerate(closes):
            pc = closes[i - 1] if i > 0 else c
            rows.append({
                "date": f"202612{i + 1:02d}",
                "close": c,
                "pre_close": pc,
                "pct_chg": round((c / pc - 1.0) * 100.0, 2) if i > 0 else 0.0,
                "adj_close": c,
                "index": 1000.0,
            })
        sh_res = scanner._eval_stock_series(rows, scanner.board_rules("600200.SH", "测试沪"), "20261201")
        sz_res = scanner._eval_stock_series(rows, scanner.board_rules("000200.SZ", "测试深"), "20261201")
        self.assertEqual(sh_res["ord_cnt_10d"], 0)
        self.assertEqual(sz_res["ord_cnt_10d"], 1)

    def test_bypass_caps_at_3_plus_and_no_unnecessary_bypass_label(self):
        # Mildly elevated stock (~35% 10d dev, far from 100% redline): should NOT emit "可涨7板 (+99.9%)"
        closes = [10.0, 10.0, 10.0, 10.0, 10.5, 11.0, 11.5, 12.0, 12.5, 13.0, 13.5]
        rows = []
        for i, c in enumerate(closes):
            pc = closes[i - 1] if i > 0 else c
            rows.append({
                "date": f"202612{i + 1:02d}",
                "close": c,
                "pre_close": pc,
                "pct_chg": round((c / pc - 1.0) * 100.0, 2) if i > 0 else 0.0,
                "adj_close": c,
                "index": 1000.0,
            })
        rules = scanner.board_rules("002045.SZ", "国光测试")
        ev = scanner._eval_stock_series(rows, rules, "20261201")
        plan = scanner.compute_bypass_scenarios(rows, rules, ev["_state"])["0"]
        self.assertFalse(plan["improved"])
        self.assertIn("暂无需绕", plan["summary"])
        self.assertNotIn("7板", plan["summary"])
        self.assertNotIn("99.9%", plan["summary"])
        for step in plan["steps"]:
            self.assertLessEqual(step["max_boards"], 4)


if __name__ == "__main__":
    unittest.main()
