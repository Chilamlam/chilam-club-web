"""Unit tests for api.index_resonance: adaptive pulse detection, L1/L2/L3 merging, carriers & tape."""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from api import index_resonance as ir


def _make_bars(
    start_price: float = 6000.0,
    total_mins: int = 45,
    pulse_start: int | None = None,
    pulse_len: int = 5,
    pulse_step_pct: float = 0.14,
    pulse_vol_mult: float = 3.2,
    start_hour: int = 13,
    start_min: int = 10,
) -> list[dict]:
    bars = []
    price = start_price
    cum_amt = 1000.0
    base_amt = 12.0
    for i in range(total_mins):
        total_m = start_hour * 60 + start_min + i
        hh = total_m // 60
        mm = total_m % 60
        t_str = f"{hh:02d}:{mm:02d}"
        if i > 0:
            if pulse_start is not None and pulse_start <= i < pulse_start + pulse_len:
                step_pct = pulse_step_pct
                d_amt = base_amt * pulse_vol_mult
            else:
                # Tiny alternating noise
                step_pct = 0.015 if (i % 2 == 0) else -0.015
                d_amt = base_amt * (0.95 + 0.1 * (i % 3))
            price = price * (1.0 + step_pct / 100.0)
            cum_amt += d_amt
        bars.append({
            "t": t_str,
            "price": round(price, 3),
            "pct_chg": round((price / start_price - 1.0) * 100.0, 3),
            "amount_yi": round(cum_amt, 3),
        })
    return bars


class TestIndexResonance(unittest.TestCase):
    def test_detect_upward_and_downward_pulses_and_reject_noise(self):
        spec_1000 = ir.INDEX_BY_TS["000852.SH"]

        # 1. Pure noise -> 0 pulses
        flat_bars = _make_bars(pulse_start=None)
        self.assertEqual(ir.detect_index_pulses(flat_bars, spec_1000), [])

        # 2. Clear upward pulse at 13:30-13:34 (indices 20..24)
        up_bars = _make_bars(pulse_start=20, pulse_len=5, pulse_step_pct=0.14, pulse_vol_mult=3.0)
        up_pulses = ir.detect_index_pulses(up_bars, spec_1000)
        self.assertEqual(len(up_pulses), 1)
        p = up_pulses[0]
        self.assertEqual(p["direction"], "up")
        self.assertEqual(p["t_start"], "13:30")
        self.assertEqual(p["t_end"], "13:34")
        self.assertGreaterEqual(p["wave_pct"], 0.65)
        self.assertGreaterEqual(p["avg_vol_ratio"], 2.0)

        # 3. Clear downward pulse at 13:30-13:34
        dn_bars = _make_bars(pulse_start=20, pulse_len=5, pulse_step_pct=-0.15, pulse_vol_mult=3.2)
        dn_pulses = ir.detect_index_pulses(dn_bars, spec_1000)
        self.assertEqual(len(dn_pulses), 1)
        self.assertEqual(dn_pulses[0]["direction"], "down")
        self.assertLessEqual(dn_pulses[0]["wave_pct"], -0.65)

    def test_multi_index_resonance_confidence_levels(self):
        p_300 = ir.detect_index_pulses(
            _make_bars(start_price=3900.0, pulse_start=20, pulse_len=4, pulse_step_pct=0.11, pulse_vol_mult=2.8),
            ir.INDEX_BY_TS["000300.SH"],
        )
        p_1000 = ir.detect_index_pulses(
            _make_bars(start_price=6000.0, pulse_start=21, pulse_len=4, pulse_step_pct=0.16, pulse_vol_mult=3.1),
            ir.INDEX_BY_TS["000852.SH"],
        )
        p_cyb = ir.detect_index_pulses(
            _make_bars(start_price=2200.0, pulse_start=20, pulse_len=5, pulse_step_pct=0.18, pulse_vol_mult=3.3),
            ir.INDEX_BY_TS["399006.SZ"],
        )
        self.assertEqual(len(p_300), 1)
        self.assertEqual(len(p_1000), 1)
        self.assertEqual(len(p_cyb), 1)

        # Single index -> L1
        e1 = ir.merge_resonance_events(p_1000)
        self.assertEqual(len(e1), 1)
        self.assertEqual(e1[0]["confidence_level"], "L1")

        # Two overlapping indexes -> L2
        e2 = ir.merge_resonance_events(p_1000 + p_cyb)
        self.assertEqual(len(e2), 1)
        self.assertEqual(e2[0]["confidence_level"], "L2")
        self.assertEqual(e2[0]["resonance_count"], 2)

        # Three overlapping indexes (cross-cap large + small + growth) -> L3
        e3 = ir.merge_resonance_events(p_300 + p_1000 + p_cyb)
        self.assertEqual(len(e3), 1)
        self.assertEqual(e3[0]["confidence_level"], "L3")
        self.assertEqual(e3[0]["resonance_count"], 3)
        self.assertEqual(e3[0]["style_tag"], "全市场大小盘共振")
        self.assertGreater(e3[0]["confidence_score"], e2[0]["confidence_score"])

    def test_carrier_extraction_up_and_down_resilient(self):
        constituents = {"000852.SH": ["000001.SZ", "000002.SZ", "000003.SZ", "000004.SZ"]}
        meta = {
            "000001.SZ": ["情绪龙头", "软件"],
            "000002.SZ": ["炸板回落", "硬件"],
            "000003.SZ": ["杀跌拖累", "医药"],
            "000004.SZ": ["逆势抗跌", "黄金"],
        }
        frames_by_min = {
            "13:29": {
                "t": "13:29",
                "stk": {
                    "000001.SZ": [10.0, 2.0, 1.0, ""],
                    "000002.SZ": [11.0, 10.0, 2.0, "U"],
                    "000003.SZ": [20.0, -3.0, 1.5, ""],
                    "000004.SZ": [15.0, 0.5, 0.8, ""],
                },
            },
            "13:34": {
                "t": "13:34",
                "stk": {
                    "000001.SZ": [10.78, 10.0, 2.4, "U"],   # +7.8% & newly sealed!
                    "000002.SZ": [10.45, 4.5, 3.2, "Z"],    # -5.0% & broken board!
                    "000003.SZ": [18.56, -10.0, 2.9, "D"],  # -7.2% & newly limit-down!
                    "000004.SZ": [15.45, 3.5, 1.6, ""],     # +3.0% counter-trend!
                },
            },
        }
        latest_frame = {
            "t": "15:00",
            "stk": {
                "000001.SZ": [10.78, 10.0, 3.1, "U"],
                "000002.SZ": [10.20, 2.0, 4.0, "Z"],
                "000003.SZ": [18.56, -10.0, 3.5, "D"],
                "000004.SZ": [15.60, 4.5, 2.1, ""],
            },
        }

        up_ev = {
            "direction": "up",
            "t_base": "13:29",
            "t_end": "13:34",
            "indexes": [{"index_code": "000852.SH", "index_name": "中证1000"}],
        }
        up_res = ir.extract_event_carriers(up_ev, frames_by_min, latest_frame, constituents, meta)
        self.assertEqual(up_res["top_carriers"][0]["ts_code"], "000001.SZ")
        self.assertEqual(len(up_res["sealed_carriers"]), 1)
        self.assertTrue(up_res["sealed_carriers"][0]["still_sealed_latest"])

        dn_ev = {
            "direction": "down",
            "t_base": "13:29",
            "t_end": "13:34",
            "indexes": [{"index_code": "000852.SH", "index_name": "中证1000"}],
        }
        dn_res = ir.extract_event_carriers(dn_ev, frames_by_min, latest_frame, constituents, meta)
        self.assertEqual(dn_res["top_carriers"][0]["ts_code"], "000003.SZ")
        # Both limit-down (000003) and broken board (000002) captured
        ld_codes = {r["ts_code"] for r in dn_res["limit_down_or_broken"]}
        self.assertEqual(ld_codes, {"000003.SZ", "000002.SZ"})
        # Counter-trend resilient stocks captured
        res_codes = [r["ts_code"] for r in dn_res["resilient_carriers"]]
        self.assertIn("000004.SZ", res_codes)

    def test_record_minute_tape_and_query_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            cdir = Path(tmpdir)
            bars_1000 = _make_bars(start_price=6000.0, total_mins=30, pulse_start=18, pulse_len=5, pulse_step_pct=0.16, pulse_vol_mult=3.2)
            bars_cyb = _make_bars(start_price=2200.0, total_mins=30, pulse_start=18, pulse_len=5, pulse_step_pct=0.18, pulse_vol_mult=3.2)
            bars_300 = _make_bars(start_price=3900.0, total_mins=30, pulse_start=18, pulse_len=4, pulse_step_pct=0.12, pulse_vol_mult=2.8)
            for i in range(30):
                t = bars_1000[i]["t"]
                in_pulse = i >= 22
                snap = {
                    "trade_date": "2026-12-18",
                    "phase": "交易中",
                    "is_auction": False,
                    "quote_time": f"2026-12-18T{t}:15+08:00",
                    "indexes": [
                        {"tx_code": "sh000852", "price": bars_1000[i]["price"], "pct_chg": bars_1000[i]["pct_chg"], "amount_yi": bars_1000[i]["amount_yi"]},
                        {"tx_code": "sz399006", "price": bars_cyb[i]["price"], "pct_chg": bars_cyb[i]["pct_chg"], "amount_yi": bars_cyb[i]["amount_yi"]},
                        {"tx_code": "sh000300", "price": bars_300[i]["price"], "pct_chg": bars_300[i]["pct_chg"], "amount_yi": bars_300[i]["amount_yi"]},
                    ],
                    "stocks": [
                        {"ts_code": "300001.SZ", "name": "特锐德", "industry": "电网", "trading": True,
                         "price": 22.0 if in_pulse else 20.0, "pct_chg": 10.0 if in_pulse else 0.0,
                         "amount_yi": 5.0 + i * 0.2, "limit_status": "U" if in_pulse else ""},
                        {"ts_code": "600000.SH", "name": "浦发银行", "industry": "银行", "trading": True,
                         "price": 10.1 if in_pulse else 10.0, "pct_chg": 1.0 if in_pulse else 0.0,
                         "amount_yi": 8.0 + i * 0.1, "limit_status": ""},
                    ],
                }
                ir.record_minute_tape(snap, cache_dir=cdir)

            payload = ir.get_resonance_payload(trade_date="2026-12-18", cache_dir=cdir)
            self.assertEqual(payload["trade_date"], "2026-12-18")
            self.assertEqual(payload["tape_minutes"], 30)
            self.assertGreaterEqual(payload["summary"]["l3_events"], 1)
            self.assertEqual(payload["events"][0]["confidence_level"], "L3")
            self.assertEqual(payload["events"][0]["direction"], "up")


if __name__ == "__main__":
    unittest.main()
