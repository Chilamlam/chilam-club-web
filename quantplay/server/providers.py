#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
QuantPlay — 数据 Provider 层（mock / proxy / real）
================================================================
设计目标：把「数据从哪来」与「HTTP 服务」解耦。app.py 只负责路由与传输，
真正产出 JSON 的是这里的一个 Provider 实例。切换数据源只改环境变量，不动前端。

三种 Provider：
  - MockProvider   : 离线演示（独立服务默认），信封显式标记 mock。
  - ProxyProvider  : GET 透传 QP_UPSTREAM；失败回退显式标记的演示数据，不透传登录 cookie。
  - RealProvider   : Tushare 真实及规则派生数据。未覆盖/失败返回 unavailable，不回退随机行情。

选择：环境变量 QP_DATA_PROVIDER = mock | proxy | real（默认 mock）。
上游：QP_UPSTREAM = http://127.0.0.1:8080   （proxy 模式必填）

真实区间约定（前端契约）：后端返回信封 {"success": true, "data": ...} 或 {"success":true,"data_list":[...]}，
前端 QP.fetchJson 默认解包 data；raw:true 时拿整信封。详见 docs/REAL_BACKEND.md。
"""
import os
import json
import random
import datetime
import urllib.request
import urllib.error
import math
import numbers
from urllib.parse import urlparse, parse_qs, urlencode

# ---------------------------------------------------------------------------
# Mock 数据（与原 app.py 一致，集中到此）
# ---------------------------------------------------------------------------
CONCEPTS = ["人工智能", "半导体", "机器人", "固态电池", "低空经济", "算力", "创新药",
            "军工", "华为链", "消费电子", "光伏", "储能", "车路云", "数据要素", "国企改革"]
STOCKS = [
    ("600519", "贵州茅台"), ("300750", "宁德时代"), ("002594", "比亚迪"), ("601138", "工业富联"),
    ("300059", "东方财富"), ("688981", "中芯国际"), ("000001", "平安银行"), ("601899", "紫金矿业"),
    ("002415", "海康威视"), ("600036", "招商银行"), ("300308", "中际旭创"), ("603259", "药明康德"),
    ("002230", "科大讯飞"), ("601012", "隆基绿能"), ("000858", "五粮液"), ("300124", "汇川技术"),
]
US_STOCKS = [("AAPL", "苹果"), ("NVDA", "英伟达"), ("TSLA", "特斯拉"),
             ("MSFT", "微软"), ("SPY", "标普500ETF"), ("QQQ", "纳指ETF")]


def trade_dates(n=60):
    out = ["实时"]
    d = datetime.date.today()
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d -= datetime.timedelta(days=1)
    return out


def rnd_pct(lo=-9.8, hi=9.8):
    return round(random.uniform(lo, hi), 2)


def stock_row(i=None):
    code, name = STOCKS[i % len(STOCKS)] if i is not None else random.choice(STOCKS)
    pct = rnd_pct()
    return {
        "code": code, "symbol": code, "name": name,
        "price": round(random.uniform(8, 1800), 2),
        "pct_chg": pct, "change_pct": pct,
        "amount": round(random.uniform(1e8, 8e9), 0),
        "turnover": round(random.uniform(0.5, 25), 2),
        "volume": round(random.uniform(1e6, 5e8), 0),
        "market_cap": round(random.uniform(5e9, 2e12), 0),
        "concept": random.choice(CONCEPTS),
        "limit_status": random.choice(["涨停", "跌停", "", "", "", "曾涨停"]),
    }


def concept_row(i=None):
    name = CONCEPTS[i % len(CONCEPTS)] if i is not None else random.choice(CONCEPTS)
    pct = rnd_pct(-6, 9)
    return {"concept_code": "BK%04d" % (1000 + (CONCEPTS.index(name) if name in CONCEPTS else 0)),
            "concept_name": name, "name": name, "pct_chg": pct, "change_pct": pct,
            "leader": random.choice(STOCKS)[1], "member_count": random.randint(20, 200),
            "turnover": round(random.uniform(1e9, 9e10), 0),
            "rank": (i + 1) if i is not None else random.randint(1, 30)}


def sentiment(td=None):
    return {"trade_date": td or trade_dates()[1],
            "mood_index": round(random.uniform(20, 90), 1),
            "limit_up": random.randint(20, 120), "limit_down": random.randint(0, 30),
            "broken_board": random.randint(5, 40), "first_board": random.randint(10, 60),
            "continuous_board": random.randint(3, 25), "max_board": random.randint(3, 12),
            "up_count": random.randint(1200, 4200), "down_count": random.randint(600, 3600),
            "flat_count": random.randint(100, 500),
            "total_turnover": round(random.uniform(7e11, 1.8e12), 0),
            "north_flow": round(random.uniform(-8e9, 8e9), 0),
            "zt_ratio": round(random.uniform(40, 90), 1),
            "yesterday_zt_perf": rnd_pct(-5, 8),
            "concepts": [concept_row(i) for i in range(12)]}


# ---------------------------------------------------------------------------
# Mock Provider：按端点生成结构合理的假数据（覆盖全部 97 个真实端点）
# ---------------------------------------------------------------------------
class MockProvider:
    name = "mock"

    def __init__(self):
        random.seed(20261203)

    def fetch(self, path, q):
        result = self._fetch(path, q)
        result["_mock"] = True
        result["_meta"] = {"status": "mock", "source": "离线演示", "note": "演示数据，不用于行情研究"}
        return result

    def _fetch(self, path, q):
        td = (q.get("trade_date", [None])[0]) or trade_dates()[1]
        # 基础/会话
        if path == "/api/session":
            return {"success": True, "data": {"role": "member", "user": "local-clone",
                    "guest_recent_days": 999, "guest_end_offset": 0,
                    "access_gate_enabled": False, "member": True}}
        if path == "/api/trade_date_list":
            return {"success": True, "data": {"data_list": trade_dates(), "success": True}}
        if path == "/api/ping":
            return {"success": True, "data": {"ok": True, "ts": datetime.datetime.now().isoformat()}}
        if path == "/api/rt_pipeline_server_time":
            return {"success": True, "data": {"server_time": datetime.datetime.now().isoformat(), "trade_date": td}}

        # 情绪 + 概念
        if path == "/api/sentiment" or path == "/api/mood_summary":
            return _ok(sentiment(td))
        if path in ("/api/concept_list", "/api/concept_name_index"):
            return _ok({"data_list": [concept_row(i) for i in range(len(CONCEPTS))]})
        if path in ("/api/concept_stocks", "/api/active_concept_members", "/api/concept_radar"):
            return _ok({"concept_name": random.choice(CONCEPTS),
                        "data_list": [stock_row(i) for i in range(20)]})
        if path == "/api/sentiment/intraday_speed_rank":
            return _ok({"data_list": [{"name": s[1], "code": s[0], "pct_chg": rnd_pct()} for s in STOCKS]})

        # 龙虎榜 lhb
        if path.startswith("/api/lhb"):
            return self._lhb(path, td)

        # 概念交叉 / 主线周期
        if path.startswith("/api/concept_cross"):
            return _ok({"data_list": [concept_row(i) for i in range(10)],
                        "report": {"summary": "概念交叉热度排行", "items": [concept_row(i) for i in range(6)]}})
        if path.startswith("/api/cn_mainline_cycle"):
            return _ok({"meta": {"cycle": "复苏", "updated": td},
                        "report": {"sections": [{"heading": "主线", "content": random.choice(CONCEPTS)}]}})

        # 竞价 / 强势
        if path.startswith("/api/bid"):
            return _ok({"data_list": [stock_row(i) for i in range(25)]})

        # AI 复盘 / 盘前
        if path.startswith("/api/ai_review") or path.startswith("/api/premarket_v2"):
            return _ok({"trade_date": td, "title": "盘前/复盘报告",
                        "sections": [{"heading": "市场情绪", "content": "情绪温和回暖，主线仍聚焦" + random.choice(CONCEPTS)},
                                     {"heading": "资金面", "content": "北向净流入，两融余额抬升"}],
                        "data_list": [stock_row(i) for i in range(10)]})
        if path.startswith("/api/opinion"):
            return _ok({"data_list": [{"title": "观点 %d" % i, "author": "分析师%d" % i,
                                       "content": "关注" + random.choice(CONCEPTS)} for i in range(12)]})

        # 连板阶梯 / 龙图
        if path == "/api/ladder_data":
            return _ok({"lanes": [{"board": b, "stocks": [stock_row(i) for i in range(4)]} for b in range(1, 7)]})
        if path in ("/api/dragon_map", "/api/market_dragon_trend"):
            return _ok({"data_list": [{"date": "D%02d" % i, "value": round(random.uniform(1, 9), 2)} for i in range(30)],
                        "nodes": [{"name": c, "size": random.randint(10, 100)} for c in CONCEPTS]})
        if path == "/api/abn_scenario_v2_content":
            return _ok({"scenarios": [{"name": "情景%d" % i, "stocks": [stock_row(j) for j in range(3)]} for i in range(5)]})

        # 大盘图
        if path == "/api/stock_market_chart" or path.startswith("/api/chart/"):
            return {"trade_date": td, "series": [{"name": "成交量", "type": "bar",
                    "data": [random.randint(100, 900) for _ in range(24)]}],
                    "xAxis": ["%02d:00" % h for h in range(24)],
                    "data_list": [stock_row(i) for i in range(15)], "success": True}

        # 指数期权
        if path.startswith("/api/index_option"):
            return _ok({"trade_date": td, "data_list": [stock_row(i) for i in range(15)],
                        "options": [{"code": "IO%04d" % i, "strike": 3000 + i * 50,
                                     "call_oi": random.randint(100, 9000),
                                     "put_oi": random.randint(100, 9000)} for i in range(8)],
                        "series": [{"name": "成交量", "type": "bar",
                                    "data": [random.randint(100, 900) for _ in range(24)]}],
                        "xAxis": ["%02d:00" % h for h in range(24)]})

        # 股指期货/美股
        if path.startswith("/api/cn_futures"):
            return self._cn_futures(path, td)
        if path.startswith("/api/cn_ai_market_read"):
            return _ok({"trade_date": td, "read": "AI 市场解读：" + random.choice(CONCEPTS) + "领涨"})
        if path.startswith("/api/us_market"):
            return self._us_market(path, td)

        # 盘中时间轴
        if path.startswith("/api/intraday_timeline"):
            return self._intraday(path, td)

        # 表格/自选/快照
        if path in ("/api/filter_table", "/api/stock_name_list", "/api/watchlist",
                    "/api/table/receipt", "/api/alerts/recent") or "members" in path:
            if path == "/api/stock_name_list":
                return {"success": True, "data": [{"code": s[0], "name": s[1]} for s in STOCKS]}
            return _ok({"data_list": [stock_row(i) for i in range(25)]})

        # 兜底
        return {"success": True, "trade_date": td, "_mock": path,
                "data_list": [stock_row(i) for i in range(10)]}

    # ---- 子模块 ----
    def _lhb(self, path, td):
        if path == "/api/lhb/day":
            return _ok({"trade_date": td, "data_list": [stock_row(i) for i in range(20)]})
        if path == "/api/lhb/leaders":
            return _ok({"data_list": [{"name": s[1], "code": s[0], "buy_amt": random.randint(1e7, 9e8),
                                       "net": random.randint(-5e8, 5e8)} for s in STOCKS[:8]]})
        if path == "/api/lhb/seats":
            return _ok({"data_list": [{"seat": "机构专用%d" % i, "buy": random.randint(1e7, 5e8),
                                       "sell": random.randint(1e7, 5e8)} for i in range(10)]})
        if path == "/api/lhb/archive":
            return _ok({"data_list": [{"date": d, "count": random.randint(20, 80)} for d in trade_dates(15)[1:]]})
        if path == "/api/lhb/subscriptions":
            return _ok({"data_list": [{"name": s[1], "code": s[0]} for s in STOCKS[:5]]})
        return _ok({"data_list": [stock_row(i) for i in range(15)]})

    def _cn_futures(self, path, td):
        base = [("IF", "沪深300"), ("IC", "中证500"), ("IM", "中证1000"), ("IH", "上证50"), ("TL", "30年国债")]
        rows = [{"code": c, "name": n, "price": round(random.uniform(3000, 8000), 1),
                 "pct_chg": rnd_pct(), "volume": random.randint(1000, 90000),
                 "oi": random.randint(10000, 300000)} for c, n in base]
        if path == "/api/cn_futures/hot_options/dates":
            return _ok({"data_list": trade_dates(30)})
        if path == "/api/cn_futures/hot_options" or path.startswith("/api/cn_futures/hot_options/"):
            return _ok({"trade_date": td, "data_list": rows,
                        "options": [{"code": "IO%04d" % i, "name": "期权%d" % i,
                                     "volume": random.randint(100, 9000),
                                     "pct_chg": rnd_pct()} for i in range(10)],
                        "detail": {"price": round(random.uniform(3000, 8000), 1)},
                        "axis": [("%02d:00" % h) for h in range(9, 15)]})
        return _ok({"trade_date": td, "data_list": rows, "dates": trade_dates(20)})

    def _us_market(self, path, td):
        rows = [{"symbol": s, "name": n, "price": round(random.uniform(20, 900), 2),
                 "pct_chg": rnd_pct(-6, 6), "volume": random.randint(1e6, 9e7)} for s, n in US_STOCKS]
        if path == "/api/us_market/dates":
            return _ok({"data_list": trade_dates(20)})
        if path in ("/api/us_market/theme_radar", "/api/us_market/theme_members",
                    "/api/us_market/theme_radar/members"):
            return _ok({"data_list": [{"theme": c, "heat": random.randint(1, 100),
                                       "stocks": [{"symbol": s, "name": n} for s, n in US_STOCKS[:3]]}
                                      for c in ["AI", "半导体", "新能源", "医药", "军工"]],
                        "members": [{"symbol": s, "name": n} for s, n in US_STOCKS]})
        if path == "/api/us_market/option_top_owners":
            return _ok({"data_list": [{"owner": "机构%d" % i, "symbol": "AAPL", "call": random.randint(0, 1) == 1,
                                       "strike": 100 + i * 10, "oi": random.randint(100, 9000)} for i in range(12)]})
        if path in ("/api/us_market/realtime/hot_options", "/api/us_market/realtime/options",
                    "/api/us_market/realtime/option_chain_intraday", "/api/us_market/realtime/option_intraday"):
            return _ok({"data_list": rows,
                        "option": [{"contract": "AAPL%05d" % (100 + i), "strike": 100 + i * 5,
                                    "call_put": random.choice(["C", "P"]), "oi": random.randint(100, 9000)} for i in range(12)],
                        "axis": [("%02d:%02d" % (h, m)) for h in range(9, 16) for m in (0, 30)]})
        if path in ("/api/us_market/realtime/option_replay/frame", "/api/us_market/realtime/hot_options_replay/frame"):
            return _ok({"frame": random.randint(0, 300), "data_list": rows})
        if path in ("/api/us_market/realtime/option_replay/axis",):
            return _ok({"axis": ["%02d:%02d" % (h, m) for h in range(9, 16) for m in (0, 30)]})
        if path in ("/api/us_market/realtime/stock_intraday", "/api/us_market/realtime/hot_option_stock"):
            return _ok({"symbol": "AAPL", "prices": [round(random.uniform(100, 300), 2) for _ in range(60)]})
        if path == "/api/us_market/realtime/anomaly_events":
            return _ok({"data_list": [{"time": "10:%02d" % m, "symbol": "NVDA", "type": "异动"} for m in range(0, 50, 5)]})
        return _ok({"trade_date": td, "data_list": rows, "dates": trade_dates(20)})

    def _intraday(self, path, td):
        if path in ("/api/intraday_timeline", "/api/intraday_timeline/day"):
            return _ok({"trade_date": td,
                        "minutes": [{"t": "09:%02d" % m, "index": round(random.uniform(2900, 3100), 1),
                                     "up": random.randint(1000, 4000), "down": random.randint(500, 3500)}
                                    for m in range(0, 60)],
                        "data_list": [stock_row(i) for i in range(20)]})
        if "theme_catalysts" in path or "theme_card" in path:
            return _ok({"theme": random.choice(CONCEPTS),
                        "catalysts": [{"time": "09:%02d" % m, "title": "题材催化事件 %d" % m,
                                       "level": random.choice(["强", "中", "弱"])} for m in range(5, 55, 7)]})
        if "zt_lanes" in path:
            return _ok({"lanes": [{"board": b, "stocks": [stock_row(i) for i in range(4)]} for b in range(1, 6)]})
        if "speed_rank" in path or "speed_breadth" in path or "pure_breadth" in path:
            return _ok({"data_list": [{"name": s[1], "code": s[0], "pct_chg": rnd_pct()} for s in STOCKS]})
        if "auction_minute" in path:
            return _ok({"minutes": [{"t": "09:%02d" % m, "index": round(random.uniform(2900, 3100), 1)} for m in range(0, 30)]})
        if "concept_snapshot" in path or "concept_source" in path or "concept_trend" in path \
                or "unified_concepts" in path or "pull_concepts" in path:
            return _ok({"data_list": [concept_row(i) for i in range(12)], "points": [round(random.uniform(0, 9), 2) for _ in range(30)]})
        if "mainline_themes" in path:
            return _ok({"data_list": [{"theme": c, "strength": random.randint(1, 100)} for c in CONCEPTS]})
        if "catch_up" in path:
            return _ok({"data_list": [{"time": "10:%02d" % m, "event": "补涨事件"} for m in range(0, 50, 5)]})
        if "patch_audit" in path:
            return _ok({"data_list": [{"time": "09:%02d" % m, "patch": "update %d" % m} for m in range(0, 30, 3)]})
        return _ok({"data_list": [stock_row(i) for i in range(20)],
                    "minutes": [{"t": "09:%02d" % m, "index": round(random.uniform(2900, 3100), 1)} for m in range(0, 60)]})


def _ok(data):
    """标准信封：{success:true, data:...}"""
    return {"success": True, "data": data}


def json_safe(value):
    """Normalize numpy scalars and missing values for strict JSON consumers."""
    if isinstance(value, dict):
        return {str(k): json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [json_safe(v) for v in value]
    if isinstance(value, bool) or value is None or isinstance(value, str):
        return value
    if isinstance(value, numbers.Integral):
        return int(value)
    if isinstance(value, numbers.Real):
        return float(value) if math.isfinite(value) else None
    return str(value)


# ---------------------------------------------------------------------------
# Proxy Provider：透传到真实后端，未实现/失败回退 mock
# ---------------------------------------------------------------------------
class ProxyProvider:
    name = "proxy"

    def __init__(self, upstream, fallback=None, timeout=8):
        self.upstream = upstream.rstrip("/")
        self.fallback = fallback or MockProvider()
        self.timeout = timeout
        self._done = set()   # 已确认上游支持的路径，避免反复回退

    def fetch(self, path, q):
        qs = urlencode(q, doseq=True)
        url = self.upstream + path + (("?" + qs) if qs else "")
        try:
            req = urllib.request.Request(url, headers={"Accept": "application/json",
                                                       "User-Agent": "QP-LocalProxy/1.0"})
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                raw = r.read()
            body = json.loads(raw.decode("utf-8"))
            self._done.add(path)
            return body
        except Exception as e:  # 上游不可用/404/非 JSON → 回退 mock
            fb = self.fallback.fetch(path, q)
            if isinstance(fb, dict):
                fb = dict(fb)
                fb["_upstream_error"] = str(e)[:200]
            return fb


# ---------------------------------------------------------------------------
# Real Provider：真实数据源 = Tushare（见 server/tushare_source.py）
#   命中的端点走真实查询；未覆盖/查询失败返回带原因的 unavailable。
# ---------------------------------------------------------------------------
def _dash2slash(v):
    """'2026-12-03' -> '20261203'（tushare 习惯）"""
    if not v:
        return None
    s = str(v).replace("-", "")
    return s if len(s) == 8 and s.isdigit() else None


def _concept_ts_code(T, q):
    """从前端参数推断同花顺概念 ts_code。参数可能是 concept_code/concept_name/ts_code。"""
    code = (q.get("concept_code", [None])[0] or q.get("ts_code", [None])[0]
            or q.get("concept", [None])[0])
    if code:
        if code.endswith(".TI"):
            return code
        return code + ".TI"
    name = (q.get("concept_name", [None])[0] or q.get("name", [None])[0])
    if name:
        idx = T.ths_index_map()
        for tc, nm in idx.items():
            if nm == name:
                return tc
    # 兜底取第一个概念
    idx = T.ths_index_map()
    return next(iter(idx)) if idx else None


def _concept_members_from_q(T, q):
    tc = _concept_ts_code(T, q)
    if not tc:
        return {"concept_name": None, "data_list": []}
    members = T.concept_members(tc)
    names = T.ths_index_map()
    return {"concept_name": names.get(tc, tc), "ts_code": tc, "data_list": members}


def _lhb_archive(T):
    """龙虎榜历史归档：最近 15 个交易日各日上榜家数（top_list 逐日 count）。"""
    import datetime as _dt
    days = T.trade_dates(20)[1:]  # 去掉'实时'
    out = []
    for d in days[:15]:
        td = d.replace("-", "")
        try:
            df = T.cached("lhb_cnt_%s" % td, 86400,
                          lambda td=td: T._api().top_list(trade_date=td))
            out.append({"date": d, "count": 0 if df is None else len(df)})
        except Exception:
            out.append({"date": d, "count": 0})
    return {"data_list": out}


def _dragon_trend(T):
    """市场龙图的趋势序列：用上证指数近30日 pct_chg 拟合热度曲线。"""
    try:
        rows = T.index_daily("000001.SH", {}).get("data_list", [])
        pts = []
        for i, r in enumerate(rows[-30:]):
            pts.append({"date": r.get("trade_date"), "value": round(r.get("pct_chg") or 0, 2)})
        return pts
    except Exception:
        return []


def _index_brief(T, q):
    try:
        lst = T.index_list(q).get("data_list", [])
        return "，".join("%s %s%%" % (x["name"], x["pct_chg"]) for x in lst[:3] if x.get("pct_chg") is not None)
    except Exception:
        return "-"


class RealProvider:
    """真实与派生数据显式标记；缺失数据不会回退随机行情。"""
    name = "real"

    def __init__(self, fallback=None):
        try:
            from . import tushare_source as T
        except ImportError:
            import tushare_source as T
        self.T = T
        try:
            from . import intraday_data as I
        except ImportError:
            import intraday_data as I
        self._handlers = {}
        groups = [
            (T.auction, ["/api/bid_content", "/api/bid_merged", "/api/bid_strong_v2"]),
            (T.ladder_detail, ["/api/ladder_data", "/api/intraday_timeline/zt_lanes"]),
            (T.structured_review, ["/api/ai_review", "/api/ai_review/workbench", "/api/ai_review/workbench/report", "/api/cn_ai_market_read/day"]),
            (T.timeline, ["/api/intraday_timeline", "/api/intraday_timeline/day"]),
            (T.concept_board, ["/api/concept_list", "/api/concept_name_index", "/api/concept_cross/options"]),
            (T.concept_detail, ["/api/concept_stocks", "/api/concept_radar", "/api/active_concept_members", "/api/concept_cross/members", "/api/concept_cross/report", "/api/intraday_timeline/theme_members"]),
            (T.dragon_graph, ["/api/dragon_map", "/api/market_dragon_trend"]),
            (T.option_chain, ["/api/index_option", "/api/index_option/day", "/api/index_option/options"]),
            (T.market_overview, ["/api/sentiment", "/api/mood_summary"]),
            (T.lhb_detail, ["/api/lhb/seats", "/api/lhb/stock"]),
            (T.futures_market, ["/api/cn_futures", "/api/cn_futures/hot_options"]),
            (T.us_market, ["/api/us_market/realtime/hot_options", "/api/us_market/linkage_quotes"]),
        ]
        for handler, paths in groups:
            for path in paths:
                self._handlers[path] = handler
        self._handlers.update({
            "/api/mood_summary": lambda q: I.packet(T, q),
            "/api/session": lambda q: T.session(),
            "/api/ping": lambda q: T.ping(),
            "/api/trade_date_list": lambda q: T.trade_date_list(),
            "/api/rt_pipeline_server_time": lambda q: {"server_time": datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).isoformat()},
            "/api/filter_table": T.filter_table,
            "/api/stock_name_list": lambda q: [{"code": k.split(".")[0], "ts_code": k, "name": v[0]} for k, v in T.stock_names().items()],
            "/api/lhb/day": T.lhb_day,
            "/api/lhb/leaders": T.lhb_leaders,
            "/api/stock_market_chart": lambda q: T.index_daily("000001.SH", q),
            "/api/abn_scenario_v2_content": T.abnormal,
            "/api/opinion/board": T.observations,
            "/api/cn_mainline_cycle/report": T.theme_report,
            "/api/cn_mainline_cycle/meta": T.theme_workspace,
            "/api/intraday_timeline/theme_catalysts": T.theme_calendar,
            "/api/cn_futures/hot_options/detail": T.option_chain,
            "/api/us_market/premarket_overview": T.us_review,
        })
        self._handlers.update({
            "/api/intraday_timeline/stocks": T.research_board,
            "/api/intraday_timeline/mainline_themes": T.research_board,
            "/api/intraday_timeline/concept_snapshot": T.research_board,
            "/api/chart/AllMarketTurnoverSumAndDiffChart_Web": T.research_board,
            "/api/intraday_timeline/minute_stocks": T.research_minutes,
            "/api/intraday_timeline/concept_trend": T.research_minutes,
            "/api/intraday_timeline/theme_card": T.research_stock,
        })
        from pathlib import Path
        manifest = json.loads(Path(__file__).with_name("endpoints.json").read_text(encoding="utf-8"))
        for paths in manifest["modules"].values():
            for path in paths:
                self._handlers.setdefault(path, lambda q: T.unavailable("当前数据源尚未接入此项数据"))

    def fetch(self, path, q):
        handler = self._handlers.get(path)
        try:
            data = json_safe(handler(q) if handler else self.T.unavailable("该路径尚未接入真实数据"))
            meta = data.get("_meta") if isinstance(data, dict) else None
            if not meta:
                meta = {"status": "real", "source": "Tushare", "frequency": "日频 / 盘后",
                        "as_of": data.get("trade_date") if isinstance(data, dict) else None}
                if isinstance(data, dict) and data.get("data_list") == []:
                    meta["status"] = "empty"
            return {**_ok(data), "_meta": meta}
        except Exception as e:
            import logging
            import traceback
            frames = [(f.name, f.lineno) for f in traceback.extract_tb(e.__traceback__)]
            logging.getLogger(__name__).warning('QuantPlay read failed: %s; %s; frames=%s', path, type(e).__name__, frames)
            message = str(e).lower()
            reason = ("数据源请求限频，请稍后重试" if "频率" in message or "limit" in message else
                      "当前账户未获此数据权限" if any(x in message for x in ("权限", "积分")) else
                      "尚未配置数据凭据" if "凭据" in message else
                      "请求参数无效" if isinstance(e, ValueError) else
                      "数据源读取超时，请稍后重试" if isinstance(e, TimeoutError) else
                      "数据暂不可用：发布或网络可能未就绪")
            data = self.T.unavailable(reason)
            return {**_ok(data), "_meta": data["_meta"]}


def build_provider():
    kind = os.environ.get("QP_DATA_PROVIDER", "mock").lower()
    upstream = os.environ.get("QP_UPSTREAM", "").strip()
    if kind == "proxy":
        if not upstream:
            raise SystemExit("QP_DATA_PROVIDER=proxy 需要设置 QP_UPSTREAM=http://真实后端")
        return ProxyProvider(upstream)
    if kind == "real":
        return RealProvider()
    return MockProvider()
