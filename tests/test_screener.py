"""条件选股引擎：口径、档位权限与输入校验。用合成的小宽表，不依赖线上数据。"""
from __future__ import annotations

import gzip
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import pandas as pd

from api import screener as s


def _write_universe(folder: Path) -> tuple[Path, Path]:
    rows = []
    for i, (code, name, sw1, sw2, concepts, pct, close) in enumerate([
        ("000001.SZ", "甲", "电力设备", "电池", "固态电池|储能", 5.0, 10.0),
        ("000002.SZ", "乙ST", "电力设备", "光伏设备", "储能", 1.0, 20.0),
        ("300001.SZ", "丙", "电子", "半导体", "固态电池", -2.0, 30.0),
        ("830001.BJ", "丁", "电子", "半导体", "", 8.0, 5.0),
    ]):
        r = {
            "ts_code": code, "name": name, "area": "广东", "market": "北交所" if code.endswith("BJ") else "主板",
            "list_date": "20200101", "is_st": int("ST" in name), "is_margin": 1, "ts_industry": "",
            "sw_l1": sw1, "sw_l2": sw2, "sw_l3": sw2 + "Ⅲ", "concepts": concepts,
            "close": close, "pre_close": close, "pct_chg": pct, "pct_1": 1.5, "pct_2": -0.5, "amount_yi": 2.0,
            "amplitude": 3.0, "turnover_rate": 4.0, "turnover_rate_f": 6.0, "volume_ratio": 1.2, "pe_ttm": 20.0,
            "pb": 2.0, "ps_ttm": 3.0, "dv_ttm": 1.0, "total_mv_yi": 100.0, "circ_mv_yi": 80.0,
            "limit_status": "U" if i == 0 else "", "limit_times": 2 if i == 0 else None, "open_times": 0,
            "first_time": "93000", "zt_10": 2 if i == 0 else 0, "zt_20": 3 if i == 0 else 0, "one_word": 0,
        }
        for off in (1, 2, 3, 4, 5, 9, 10, 19, 20, 49, 50, 59, 60, 119, 120, 249, 250):
            r[f"c_{off}"] = close / (1 + off / 100)
        rows.append(r)
    path = folder / "universe.csv.gz"
    with gzip.open(path, "wt", encoding="utf-8") as fh:
        pd.DataFrame(rows).to_csv(fh, index=False)
    meta = folder / "meta.json"
    meta.write_text(json.dumps({"date": "20261216", "generated_at": "t", "concepts": []}), encoding="utf-8")
    return path, meta


class ScreenerEngineTest(unittest.TestCase):
    snap: dict = {}

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        path, meta = _write_universe(Path(self._tmp.name))
        self._patches = [
            patch.object(s, "UNIVERSE", path),
            patch.object(s, "META", str(meta)),
            patch.object(s, "_live_snapshot", lambda: self.snap),
        ]
        for p in self._patches:
            p.start()
        s._base.update(rev=None, df=None)
        s._view.update(ver=None)

    def tearDown(self):
        for p in self._patches:
            p.stop()
        s._base.update(rev=None, df=None)
        s._view.update(ver=None)
        self._tmp.cleanup()

    def test_close_mode_returns_and_default_st_exclusion(self):
        r = s.run_query({}, "free")
        codes = {x["code"] for x in r["rows"]}
        self.assertNotIn("000002.SZ", codes)
        self.assertEqual(r["total"], 3)
        row = next(x for x in r["rows"] if x["code"] == "000001.SZ")
        self.assertAlmostEqual(row["ret_5"], 5.0, places=2)
        self.assertEqual(row["pct_y"], 1.5)
        self.assertEqual(row["limit_status"], "涨停")

    def test_filters_industry_concept_and_exclusions(self):
        r = s.run_query({"conditions": [{"field": "sw_l1", "value": ["电子"]}], "exclude": {"st": True, "bj": True}}, "free")
        self.assertEqual([x["code"] for x in r["rows"]], ["300001.SZ"])
        r = s.run_query({"conditions": [{"field": "concepts", "value": ["固态电池"]}]}, "free")
        self.assertEqual(r["total"], 2)
        r = s.run_query({"conditions": [{"field": "concepts", "value": ["固态电池", "储能"], "mode": "all"}],
                         "exclude": {"st": False}}, "vip")
        self.assertEqual([x["code"] for x in r["rows"]], ["000001.SZ"])
        r = s.run_query({"conditions": [{"field": "pct", "value": [0, 6]}]}, "free")
        self.assertEqual({x["code"] for x in r["rows"]}, {"000001.SZ"})

    def test_free_tier_gating(self):
        with self.assertRaises(s.ScreenerError) as e:
            s.run_query({"conditions": [{"field": "rps_50", "value": [90, None]}]}, "free")
        self.assertEqual(e.exception.status, 403)
        self.assertTrue(e.exception.extra["vip_required"])
        with self.assertRaises(s.ScreenerError):
            s.run_query({"conditions": [{"field": "concepts", "value": ["a", "b"]}]}, "free")
        with self.assertRaises(s.ScreenerError):
            s.run_query({"conditions": [{"field": "pct", "value": [0, None]}] * 6}, "free")
        with patch.dict(s.FREE_LIMITS, {"max_rows": 2}):
            r = s.run_query({}, "free")
        self.assertTrue(r["limited"])
        self.assertEqual(len(r["rows"]), 2)
        self.assertEqual(r["total"], 3)

    def test_rejects_unknown_fields_and_bad_numbers(self):
        with self.assertRaises(s.ScreenerError):
            s.run_query({"conditions": [{"field": "__class__", "value": 1}]}, "vip")
        with self.assertRaises(s.ScreenerError):
            s.run_query({"conditions": [{"field": "pct", "value": ["abc", None]}]}, "vip")
        r = s.run_query({"sort": {"field": "name; drop", "dir": "asc"}}, "vip")
        self.assertEqual(r["sort"]["field"], "pct")

    def test_export_csv(self):
        lines = s.export_csv({"exclude": {"st": False}}).strip().splitlines()
        self.assertTrue(lines[0].lstrip("\ufeff").startswith("代码,名称"))
        self.assertEqual(len(lines), 5)

    def test_site_signals_and_watchlist_only(self):
        fake_sigs = {
            "breakout": {"000001"},
            "rps_new": {"300001"},
            "pools": {"000001": ["10:00前硬核首板池"]},
            "abnormal": {"000001": "明日可触"},
        }
        with patch.object(s, "_load_site_signals", return_value=fake_sigs):
            s._view.update(ver=None)
            r = s.run_query({"conditions": [{"field": "is_breakout", "value": True}]}, "vip")
            self.assertEqual([x["code"] for x in r["rows"]], ["000001.SZ"])
            self.assertEqual(r["rows"][0]["abnormal_alert"], "明日可触")
            self.assertIn("新高突破", r["rows"][0]["signal_tags"])
            self.assertIn("异动:明日可触", r["rows"][0]["signal_tags"])

            r_rps = s.run_query({"conditions": [{"field": "rps_new_today", "value": True}]}, "free")
            self.assertEqual([x["code"] for x in r_rps["rows"]], ["300001.SZ"])

            r_abn = s.run_query({"conditions": [{"field": "abnormal_alert", "value": ["明日可触"]}]}, "vip")
            self.assertEqual([x["code"] for x in r_abn["rows"]], ["000001.SZ"])

            r_wl = s.run_query({"watchlist_only": True, "watchlist_codes": ["300001"]}, "free")
            self.assertEqual([x["code"] for x in r_wl["rows"]], ["300001.SZ"])

            # 免费用户不能筛选 VIP 站内信号
            with self.assertRaises(s.ScreenerError) as e:
                s.run_query({"conditions": [{"field": "in_strategy_pool", "value": True}]}, "free")
            self.assertEqual(e.exception.status, 403)

    def test_sanitize_presets_and_limits(self):
        raw = [
            {
                "name": "  我的强势方案  ",
                "conds": [
                    {"field": "ret_50", "value": [20, None]},
                    {"field": "invalid_field", "value": [1, 2]},
                ],
                "exclude": {"st": True, "bj": True, "new_days": 60},
                "sort": {"field": "ret_50", "dir": "desc"},
                "cols": ["price", "ret_50", "bad_col"],
            },
            {"name": "我的强势方案", "conds": []},  # duplicate name ignored
            {"name": "方案2", "conds": []},
            {"name": "方案3", "conds": []},
            {"name": "方案4", "conds": []},
        ]
        clean = s.sanitize_presets(raw, 3)
        self.assertEqual(len(clean), 3)
        self.assertEqual(clean[0]["name"], "我的强势方案")
        self.assertEqual(len(clean[0]["conds"]), 1)
        self.assertEqual(clean[0]["cols"], ["price", "ret_50"])
        self.assertEqual(clean[0]["sort"]["field"], "ret_50")


class ScreenerLiveModeTest(ScreenerEngineTest):
    snap = {"trade_date": "2026-12-17", "collected_at": "x", "stocks": [
        {"ts_code": "000001.SZ", "price": 11.0, "pct_chg": 10.0, "amount_yi": 9.0, "turnover_rate": 7.0,
         "high": 11.0, "low": 11.0, "pre_close": 10.0, "limit_status": "U", "boards": 3},
    ]}

    def test_close_mode_returns_and_default_st_exclusion(self):
        row = s.run_query({"q": "000001"}, "vip")["rows"][0]
        self.assertEqual(row["pct"], 10.0)
        self.assertEqual(row["pct_y"], 5.0)
        self.assertAlmostEqual(row["ret_5"], (11.0 / (10.0 / 1.04) - 1) * 100, places=2)
        self.assertEqual(row["limit_times"], 3)
        self.assertTrue(row["one_word"])
        self.assertAlmostEqual(row["circ_mv_yi"], 88.0, places=1)

    def test_filters_industry_concept_and_exclusions(self):
        # 盘中模式：甲实时涨 10%，区间条件随实时价变化；行业/概念筛选不受影响
        r = s.run_query({"conditions": [{"field": "concepts", "value": ["固态电池"]}]}, "free")
        self.assertEqual(r["total"], 2)
        self.assertEqual(r["rows"][0]["code"], "000001.SZ")
        r = s.run_query({"conditions": [{"field": "pct", "value": [9.9, None]}]}, "free")
        self.assertEqual([x["code"] for x in r["rows"]], ["000001.SZ"])


if __name__ == "__main__":
    unittest.main()
