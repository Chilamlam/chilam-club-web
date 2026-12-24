# -*- coding: utf-8 -*-
"""市场形象数据基建单元测试（覆盖 lhb_actors、sector_etf_flows、market_portrait 与 /api/v2/portrait）。"""
from __future__ import annotations

from pathlib import Path
import sys
import unittest

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import lhb_actors as la
import market_portrait as mp
import sector_etf_flows as sef
import style_factors as sf


class TestLhbActors(unittest.TestCase):
    def test_classify_seat_and_deduplicate_multi_reason(self):
        self.assertEqual(la.classify_seat("机构专用"), "institution")
        self.assertEqual(la.classify_seat("深股通专用"), "northbound")
        self.assertEqual(la.classify_seat("沪股通专用"), "northbound")
        self.assertEqual(la.classify_seat("东方财富证券股份有限公司拉萨团结路第二证券营业部"), "eastmoney_lasa")
        self.assertEqual(la.classify_seat("国泰君安证券股份有限公司上海江苏路证券营业部"), "other_broker")

        # 同标的因两个上榜理由重复出现完全相同的机构席位，必须去重，且错日数据必须过滤
        raw = pd.DataFrame([
            {"trade_date": "20261215", "ts_code": "000001.SZ", "exalter": "机构专用", "side": "0", "buy": 2e8, "sell": 0.5e8, "net_buy": 1.5e8},
            {"trade_date": "20261215", "ts_code": "000001.SZ", "exalter": "机构专用", "side": "0", "buy": 2e8, "sell": 0.5e8, "net_buy": 1.5e8},
            {"trade_date": "20261215", "ts_code": "000002.SZ", "exalter": "沪股通专用", "side": "0", "buy": 3e8, "sell": 1e8, "net_buy": 2e8},
            {"trade_date": "20261214", "ts_code": "000003.SZ", "exalter": "机构专用", "side": "0", "buy": 9e8, "sell": 0.0, "net_buy": 9e8},
        ])
        row, detail = la.summarize_day(
            raw,
            "20261215",
            stock_meta={"000001.SZ": {"name": "平安银行", "sw_l1": "银行", "sw_l2": "股份制银行Ⅱ"}},
        )
        self.assertIsNotNone(row)
        assert row is not None
        self.assertEqual(row["stock_count"], 2)
        self.assertAlmostEqual(row["inst_net_yi"], 1.5, places=4)
        self.assertAlmostEqual(row["nb_net_yi"], 2.0, places=4)
        self.assertEqual(detail["inst_industries_buy"][0]["industry"], "股份制银行Ⅱ")

    def test_baseline_excludes_today(self):
        hist = pd.DataFrame([
            {"date": f"202612{i:02d}", "stock_count": 50, "seat_rows": 300,
             "inst_buy_yi": 10.0, "inst_sell_yi": 9.0, "inst_net_yi": 1.0, "inst_stocks": 10,
             "nb_buy_yi": 5.0, "nb_sell_yi": 5.0, "nb_net_yi": 0.0, "nb_stocks": 5,
             "lasa_buy_yi": 2.0, "lasa_sell_yi": 2.0, "lasa_net_yi": 0.0,
             "other_buy_yi": 10.0, "other_sell_yi": 10.0, "other_net_yi": 0.0}
            for i in range(1, 11)
        ])
        # 最后一天突发 +100 亿，不能拉高“前 20 日均值基线”
        hist.loc[hist.index[-1], "inst_net_yi"] = 100.0
        payload = la.build_latest_payload(hist)
        self.assertAlmostEqual(payload["baseline_20d"]["inst_avg_net_yi"], 1.0, places=2)


class TestSectorEtfFlows(unittest.TestCase):
    def test_split_and_anomaly_guards(self):
        days = [f"202611{i:02d}" for i in range(1, 10)]
        rows = []
        for idx, d in enumerate(days):
            sh = 10e8 + idx * 0.5e8
            if idx == 4:
                sh = 25e8  # 单日翻倍异常跳变，应被异常守卫剔除
            rows.append({"symbol": "512480.SH", "date": d, "shares": sh, "nav": 1.0})
        splits = {"512480.SH": {"status": "ok", "dates": ["20261103"]}}
        df = sef.daily_sector_flows(rows, days, "20261109", splits=splits)
        self.assertFalse(df.empty)
        # 拆分日 20261103 与异常跳变日 20261105 的 flow_yi 均必须为 NaN
        by_d = df.set_index("date")["flow_yi"]
        self.assertTrue(pd.isna(by_d.loc["20261103"]))
        self.assertTrue(pd.isna(by_d.loc["20261105"]))
        self.assertAlmostEqual(float(by_d.loc["20261102"]), 0.5, places=4)


class TestMarketPortraitEngine(unittest.TestCase):
    def _mock_screener(self) -> pd.DataFrame:
        rng = np.random.default_rng(42)
        rows = []
        for i in range(120):
            code = f"{600000 + i:06d}.SH"
            is_crowded_ind = i < 30
            is_blind_ind = 30 <= i < 60
            sw_l2 = "半导体" if is_crowded_ind else ("中药Ⅱ" if is_blind_ind else "通用设备")
            # 前期（T-60 -> T-5）半导体大涨，但近 3 日衰减；中药前期滞涨，近 3 日修复
            c60 = 10.0
            c20 = 12.0 if is_crowded_ind else (9.5 if is_blind_ind else 10.0)
            c10 = 13.0 if is_crowded_ind else (9.2 if is_blind_ind else 10.1)
            c5 = 15.0 if is_crowded_ind else (9.3 if is_blind_ind else 10.2)
            c3 = 15.5 if is_crowded_ind else (9.4 if is_blind_ind else 10.2)
            close = 14.8 if is_crowded_ind else (10.1 if is_blind_ind else 10.25)
            pct_chg = -1.2 if is_crowded_ind else (1.8 if is_blind_ind else 0.1)
            concepts = "大盘股|机构重仓|大盘成长" if i % 3 == 0 else ("红利股" if i % 3 == 1 else "微盘股")
            rows.append({
                "ts_code": code,
                "name": f"标的{i}",
                "is_st": 0,
                "sw_l1": "电子" if is_crowded_ind else ("医药生物" if is_blind_ind else "机械设备"),
                "sw_l2": sw_l2,
                "concepts": concepts,
                "close": close,
                "pre_close": close / (1 + pct_chg / 100.0),
                "pct_chg": pct_chg,
                "amount_yi": float(12.0 + rng.random() * 15.0),
                "volume_ratio": 1.4,
                "dv_ttm": 4.2 if i % 3 == 1 else 0.5,
                "total_mv_yi": 600.0 if i % 3 == 0 else (25.0 if i % 3 == 2 else 120.0),
                "limit_status": "",
                "limit_times": 0,
                "zt_10": 2 if i < 8 else 0,
                "c_1": close / (1 + pct_chg / 100.0),
                "c_3": c3,
                "c_5": c5,
                "c_10": c10,
                "c_20": c20,
                "c_60": c60,
            })
        # 注入典型“高位该强不强（炸板）”与“低位盲区破冰”锚定标的
        rows[0]["pct_chg"] = -5.5
        rows[0]["amount_yi"] = 45.0
        rows[0]["limit_status"] = "Z"
        rows[0]["volume_ratio"] = 2.1
        rows[35]["pct_chg"] = 8.2
        rows[35]["amount_yi"] = 32.0
        rows[35]["volume_ratio"] = 2.4
        return pd.DataFrame(rows)

    def _mock_industry_hist(self) -> pd.DataFrame:
        # 构造 30 个交易日 × 12 个申万二级行业完整截面
        dates = [f"202611{i:02d}" for i in range(1, 31)]
        inds = [
            ("801081.SI", "半导体", "电子"),
            ("801151.SI", "中药Ⅱ", "医药生物"),
            ("801072.SI", "通用设备", "机械设备"),
            ("801781.SI", "股份制银行Ⅱ", "银行"),
            ("801791.SI", "证券Ⅱ", "非银金融"),
            ("801124.SI", "白酒Ⅱ", "食品饮料"),
            ("801731.SI", "光伏设备", "电力设备"),
            ("801737.SI", "电池", "电力设备"),
            ("801101.SI", "通信设备", "通信"),
            ("801751.SI", "软件开发", "计算机"),
            ("801053.SI", "贵金属", "有色金属"),
            ("801951.SI", "煤炭开采", "煤炭"),
        ]
        rows = []
        for t, d in enumerate(dates):
            for idx, (code, name, l1) in enumerate(inds):
                if name == "半导体":
                    close = 1000.0 * (1.0 + 0.012 * t)
                    amt = 200.0 + t * 15.0  # 成交占比持续爬升至 100 分位
                    mv = 5000.0 + t * 50.0
                    pct = 0.8
                elif name == "中药Ⅱ":
                    # 前期较高成交随后深度缩量阴跌，近 4 日刚出现温和唤醒（仍处于 250 日低分位，未拥挤）
                    close = 1000.0 * (1.00 - 0.004 * min(t, 25) + (0.006 * (t - 25) if t > 25 else 0.0))
                    amt = 95.0 if t < 15 else (30.0 if t < 26 else 45.0)
                    mv = 1800.0 - t * 8.0
                    pct = 1.8 if t == 29 else 0.1
                else:
                    close = 1000.0 + idx * 10.0 + t * 0.5
                    amt = 100.0 + idx * 5.0
                    mv = 3000.0 + idx * 100.0
                    pct = 0.1
                rows.append({
                    "date": d, "code": code, "name": name, "l1_name": l1,
                    "close": close, "pct_chg": pct, "amount_yi": amt,
                    "float_mv_yi": mv, "total_mv_yi": mv * 1.2, "vol": amt * 10.0,
                })
        return pd.DataFrame(rows)

    def test_end_to_end_portrait_and_watchlist_audit(self):
        sc_df = self._mock_screener()
        ind_df = self._mock_industry_hist()
        ms_df = pd.DataFrame([
            {"date": f"202611{i:02d}", "up_count": 2600, "down_count": 2400, "total_amount_yi": 15000.0}
            for i in range(1, 25)
        ] + [{"date": "20261130", "up_count": 1600, "down_count": 3400, "total_amount_yi": 19500.0}])

        portrait = mp.build_market_portrait(
            screener_df=sc_df,
            screener_date="20261130",
            industry_hist=ind_df,
            market_sent_df=ms_df,
        )
        self.assertEqual(portrait["status"], "ok")
        self.assertEqual(portrait["paradigms"]["status"], "ok")
        self.assertEqual(portrait["consensus_and_blindspots"]["status"], "ok")

        crowded_names = [x["name"] for x in portrait["consensus_and_blindspots"]["crowded_consensus"]]
        self.assertIn("半导体", crowded_names)

        fals_codes = [x["ts_code"] for x in portrait["contextual_anchors"]["falsification_anchors"]]
        ice_codes = [x["ts_code"] for x in portrait["contextual_anchors"]["icebreaker_anchors"]]
        self.assertIn("600000.SH", fals_codes)
        self.assertIn("600035.SH", ice_codes)

        # 环境边际应识别出放量（19500 / 15000 = 1.30x）
        delta_map = {d["key"]: d for d in portrait["environment_deltas"]["items"]}
        self.assertAlmostEqual(delta_map["turnover_ratio"]["delta_value"], 1.30, places=2)
        self.assertTrue(delta_map["turnover_ratio"]["is_significant"])

        # 自选反身性体检：2只半导体 + 1只中药 -> 高拥挤行业占比 66.7%
        audit = mp.audit_watchlist_exposure(["600000.SH", "600001.SH", "600035.SH"], sc_df, portrait)
        self.assertEqual(audit["status"], "ok")
        self.assertEqual(audit["matched"], 3)
        self.assertAlmostEqual(audit["crowded_ratio_pct"], 66.7, places=1)
        self.assertIn("不构成任何投资建议", portrait["disclaimer"])

    def test_missing_data_honesty_never_fabricates_zero(self):
        portrait = mp.build_market_portrait()
        self.assertEqual(portrait["status"], "empty")
        self.assertIn("全市场宽表(screener)", portrait["missing"])
        self.assertIn("申万行业历史(industry_signal)", portrait["missing"])

    def test_api_v2_portrait_endpoint(self):
        import asyncio
        import json
        from api.app import app

        async def _call(path: str) -> tuple[int, dict]:
            route, _, qs = path.partition("?")
            scope = {
                "type": "http",
                "asgi": {"version": "3.0"},
                "http_version": "1.1",
                "method": "GET",
                "scheme": "http",
                "path": route,
                "raw_path": route.encode("utf-8"),
                "query_string": qs.encode("utf-8"),
                "headers": [],
                "server": ("127.0.0.1", 8000),
                "client": ("127.0.0.1", 12345),
            }
            status_code = 0
            chunks: list[bytes] = []

            async def receive():
                return {"type": "http.request", "body": b"", "more_body": False}

            async def send(msg):
                nonlocal status_code
                if msg["type"] == "http.response.start":
                    status_code = int(msg["status"])
                elif msg["type"] == "http.response.body":
                    chunks.append(msg.get("body", b""))

            await app(scope, receive, send)
            return status_code, json.loads(b"".join(chunks).decode("utf-8"))

        status, data = asyncio.run(_call("/api/v2/portrait?watchlist=600519.SH,000001.SZ"))
        self.assertEqual(status, 200)
        self.assertIn("regime_summary", data)
        self.assertIn("paradigms", data)
        self.assertIn("consensus_and_blindspots", data)
        self.assertIn("environment_deltas", data)
        self.assertIn("contextual_anchors", data)
        self.assertIn("watchlist_audit", data)
        self.assertIn("history", data)


class TestStyleFactors(unittest.TestCase):
    def _mock_panel(self, n_days: int = 35, n_stocks: int = 240) -> pd.DataFrame:
        rng = np.random.default_rng(7)
        dates = [f"2026{(10 + d // 25):02d}{(1 + d % 25):02d}" for d in range(n_days)]
        rows = []
        prices = np.full(n_stocks, 10.0)
        for t, d in enumerate(dates):
            for s in range(n_stocks):
                # 前 40 只持续高动量+大成交+大市值，后 40 只小市值微盘
                drift = 0.008 if s < 40 else (-0.004 if s >= n_stocks - 40 else 0.0005)
                ret = float(drift + rng.normal(0, 0.012))
                prices[s] = max(1.0, prices[s] * (1.0 + ret))
                rows.append({
                    "date": d,
                    "ts_code": f"{600000 + s:06d}.SH",
                    "close": prices[s],
                    "pct_chg": ret * 100.0,
                    "amount": 5e5 if s < 50 else 5e4,
                    "total_mv": 1e7 if s < 40 else (1e5 if s >= n_stocks - 40 else 1e6),
                    "turnover_rate": 6.0 if s < 40 else 1.2,
                    "adj_factor": 1.0,
                    "is_st": 0,
                })
        return pd.DataFrame(rows)

    def test_quant_factors_strictly_zero_lookahead(self):
        panel = self._mock_panel(n_days=30, n_stocks=240)
        last_d = sorted(panel["date"].unique())[-1]
        base = sf.compute_quant_factors_for_panel(panel, target_dates=[last_d])
        self.assertEqual(len(base), 1)
        # 故意篡改最后一天（T 日）的 total_mv 和 turnover_rate（不应影响 T 日的微盘/高换手分组！）
        mutated = panel.copy()
        mask_last = mutated["date"] == last_d
        mutated.loc[mask_last, "total_mv"] = mutated.loc[mask_last, "total_mv"].values[::-1]
        mutated.loc[mask_last, "turnover_rate"] = mutated.loc[mask_last, "turnover_rate"].values[::-1]
        after = sf.compute_quant_factors_for_panel(mutated, target_dates=[last_d])
        self.assertEqual(len(after), 1)
        self.assertAlmostEqual(float(base.iloc[0]["micro_cap_ret"]), float(after.iloc[0]["micro_cap_ret"]), places=6)
        self.assertAlmostEqual(float(base.iloc[0]["high_turnover_ret"]), float(after.iloc[0]["high_turnover_ret"]), places=6)
        # 且高动量持续走强 -> momentum_ret 为正，top50_amt_share 合理落在 (0, 100)
        self.assertTrue(0 < float(base.iloc[0]["top50_amt_share"]) < 100)

    def test_build_style_summary_six_axes_and_grid(self):
        dates = [f"2026{(10 + d // 25):02d}{(1 + d % 25):02d}" for d in range(30)]
        idx_rows = []
        for t, d in enumerate(dates):
            for meta in sf.OFFICIAL_STYLE_INDICES:
                growth_boost = 0.006 if "成长" in meta["name"] else 0.001
                idx_rows.append({"date": d, "ts_code": meta["ts_code"], "name": meta["name"], "close": 1000.0 * (1 + growth_boost * t)})
        sw_rows = []
        for t, d in enumerate(dates):
            for code, meta in sf.SW_STYLE_INDICES.items():
                boost = 0.005 if "绩优" in meta["name"] else -0.001
                sw_rows.append({"date": d, "ts_code": code, "name": meta["name"], "close": 1000.0 * (1 + boost * t)})
        qf_rows = [
            {
                "date": d, "sample_count": 5000,
                "momentum_ret": 0.4, "reversal_ret": -0.2, "huddle_ret": 0.3,
                "micro_cap_ret": -0.1, "low_vol_ret": 0.1, "high_turnover_ret": 0.2,
                "top50_amt_share": 18.0 + t * 0.1, "top100_amt_share": 28.0 + t * 0.1, "mkt_median_ret": 0.1,
            }
            for t, d in enumerate(dates)
        ]
        summary = sf.build_style_summary(pd.DataFrame(idx_rows), pd.DataFrame(sw_rows), pd.DataFrame(qf_rows))
        self.assertEqual(summary["status"], "ok")
        self.assertEqual(len(summary["style_axes"]), 6)
        self.assertEqual(len(summary["style_box"]), 3)
        self.assertEqual(summary["huddle_crowding"]["window_days"], 30)

    def test_digest_section_market_portrait_and_stale_guard(self):
        import digest as dg
        md, miss = dg.section_market_portrait(expected_date="20261223")
        self.assertIsNone(miss)
        self.assertIn("市场形象与风格坐标", md)
        self.assertIn("当前风格基因", md)
        # 未来/更新的摘要日期遇到旧日市场形象时必须省略，不得混入
        stale_md, stale_miss = dg.section_market_portrait(expected_date="20991231")
        self.assertEqual(stale_md, "")
        self.assertIsNone(stale_miss)

    def test_agent_hub_market_portrait_mcp_rest_and_markdown(self):
        import asyncio
        import json
        from api import agent_core
        from api.app import app

        # 1. Tool registered in TOOL_SPECS (15 tools total) & direct dispatch works
        self.assertIn("get_market_portrait", agent_core.TOOL_MAP)
        self.assertEqual(len(agent_core.TOOL_SPECS), 15)
        res = agent_core.dispatch_tool("get_market_portrait", {"watchlist": ["600519.SH"]})
        self.assertIn("meta", res)
        self.assertIn("data", res)
        self.assertIn("regime_summary", res["data"])
        self.assertIn("style_genome", res["data"])
        self.assertIn("watchlist_audit", res["data"])
        # Default compact mode omits heavy 60d curve series
        axes = (res["data"].get("style_genome") or {}).get("style_axes") or []
        if axes:
            self.assertNotIn("series", axes[0])

        # 2. ASGI verification of MCP tools/call, resources/read, REST call, and Markdown endpoint
        async def _call(method: str, path: str, body: dict | None = None) -> tuple[int, bytes]:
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
            status_code = 0
            chunks: list[bytes] = []
            sent = False

            async def receive():
                nonlocal sent
                if not sent:
                    sent = True
                    return {"type": "http.request", "body": raw_body, "more_body": False}
                return {"type": "http.disconnect"}

            async def send(msg):
                nonlocal status_code
                if msg["type"] == "http.response.start":
                    status_code = int(msg["status"])
                elif msg["type"] == "http.response.body":
                    chunks.append(msg.get("body", b""))

            await app(scope, receive, send)
            return status_code, b"".join(chunks)

        st_mcp, b_mcp = asyncio.run(_call("POST", "/mcp", {
            "jsonrpc": "2.0", "id": 11, "method": "tools/call",
            "params": {"name": "get_market_portrait", "arguments": {"watchlist": ["600519.SH"]}},
        }))
        self.assertEqual(st_mcp, 200)
        mcp_out = json.loads(b_mcp.decode("utf-8"))
        self.assertFalse(mcp_out["result"]["isError"])

        st_res, b_res = asyncio.run(_call("POST", "/mcp", {
            "jsonrpc": "2.0", "id": 12, "method": "resources/read",
            "params": {"uri": "chilam://market/portrait"},
        }))
        self.assertEqual(st_res, 200)
        self.assertIn("style_genome", b_res.decode("utf-8"))

        st_md, b_md = asyncio.run(_call("GET", "/api/agent/v1/portrait.md?watchlist=600519.SH"))
        self.assertEqual(st_md, 200)
        md_text = b_md.decode("utf-8")
        self.assertIn("市场形象与风格基因", md_text)
        self.assertIn("自选池反身性拥挤暴露体检", md_text)

        st_cli, b_cli = asyncio.run(_call("GET", "/agent/client.py"))
        self.assertEqual(st_cli, 200)
        self.assertIn('add_parser("portrait"', b_cli.decode("utf-8"))


if __name__ == "__main__":
    unittest.main()
