# -*- coding: utf-8 -*-
"""
Tushare 数据源（RealProvider 的真实数据后端）
================================================
把 tushare 的真实行情映射成 QuantPlay 前端契约（见 providers.py 的 MockProvider.fetch）。
- 带 TTL 内存缓存：同一交易日/端点短时间内不重复打 tushare（有频次限制，必须缓存）。
- 交易日解析：支持最新可用与明确历史日期，按所属市场日历解析。
- 中文源码与 HTTP JSON 使用 UTF-8；金额与缺失值按数据契约处理。

凭据从环境变量或本地私有文件读取；缺少凭据返回明确未就绪状态。
"""
import os
import time
import threading
import datetime
import math
import json
import re
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FuturesTimeout

try:
    import tushare as ts
except Exception:  # noqa
    ts = None

_TOKEN = os.environ.get("QP_TUSHARE_TOKEN", "").strip()
DEFAULT_TOKEN = (Path(__file__).with_name(".local_token").read_text(encoding="utf-8").strip()
                 if Path(__file__).with_name(".local_token").exists() else "")
if not _TOKEN:
    _TOKEN = DEFAULT_TOKEN

# 单次网络调用超时。真实查询失败返回明确不可用状态。
QP_TUSHARE_TIMEOUT = float(os.environ.get("QP_TUSHARE_TIMEOUT", "12"))
# 重试次数（超时/异常时）
QP_TUSHARE_RETRY = int(os.environ.get("QP_TUSHARE_RETRY", "1"))

_pro = None
_pro_init_lock = threading.Lock()
_executor = ThreadPoolExecutor(max_workers=8, thread_name_prefix="tushare")


class _TimeoutGuard:
    """包装 ts.pro_api() 的返回值：每次 API 方法调用都套超时+重试，超时抛 TimeoutError。"""
    def __init__(self, pro):
        self._pro = pro

    def __getattr__(self, name):
        fn = getattr(self._pro, name)

        def caller(*args, **kwargs):
            last = None
            for attempt in range(QP_TUSHARE_RETRY + 1):
                fut = _executor.submit(fn, *args, **kwargs)
                try:
                    return fut.result(timeout=QP_TUSHARE_TIMEOUT)
                except FuturesTimeout:
                    fut.cancel()
                    last = TimeoutError("tushare %s timeout(%ss)" % (name, QP_TUSHARE_TIMEOUT))
                except Exception as e:  # 网络/接口异常也重试一次
                    last = e
                    # 限频/权限错误不会因立即重试而改善。
                    if any(word in str(e).lower() for word in ("频率", "权限", "积分", "token", "limit")):
                        break
            raise last
        return caller


def _api():
    global _pro
    if _pro is None:
        with _pro_init_lock:
            if _pro is None:
                if ts is None:
                    raise RuntimeError("tushare 未安装")
                if not _TOKEN:
                    raise RuntimeError("未配置 Tushare 数据凭据")
                from tushare.pro.client import DataApi
                _pro = _TimeoutGuard(DataApi(_TOKEN, timeout=QP_TUSHARE_TIMEOUT))
    return _pro


# ---------------- TTL 缓存（不持锁做网络调用；per-key inflight 去重） ----------------
class _TTLCache:
    def __init__(self):
        self._d = {}
        self._inflight = {}
        self._errors = {}

    def get(self, key, ttl):
        v = self._d.get(key)
        if v and (time.time() - v[0]) < ttl:
            return v[1]
        return None

    def set(self, key, val):
        if len(self._d) >= 512:
            self._d.pop(min(self._d, key=lambda k: self._d[k][0]), None)
        self._d[key] = (time.time(), val)

_cache = _TTLCache()
_cache_lock = threading.Lock()


def cached(key, ttl, fn):
    with _cache_lock:
        hit = _cache.get(key, ttl)
        if hit is not None:
            return hit
        failure = _cache._errors.get(key)
        if failure and time.time() - failure[0] < 65:
            raise failure[1]
        ev = _cache._inflight.get(key)
        owner = ev is None
        if owner:
            ev = threading.Event()
            _cache._inflight[key] = ev
    if not owner:
        if not ev.wait(timeout=(QP_TUSHARE_TIMEOUT + 1) * (QP_TUSHARE_RETRY + 1) + 5):
            raise TimeoutError("共享数据请求等待超时")
        return cached(key, ttl, fn)
    try:
        val = fn()  # 锁外执行网络调用
        with _cache_lock:
            _cache.set(key, val)
            _cache._errors.pop(key, None)
        return val
    except Exception as exc:
        with _cache_lock:
            if len(_cache._errors) >= 256:
                _cache._errors.clear()
            _cache._errors[key] = (time.time(), exc)
        raise
    finally:
        with _cache_lock:
            _cache._inflight.pop(key, None)
        ev.set()


# ---------------- 交易日解析 ----------------
def _yyyymmdd(d):
    return d.replace("-", "")


def resolve_trade_date(q):
    """把前端传入 trade_date 解析为最近有效交易日 YYYYMMDD。"""
    raw = (q.get("trade_date", [None])[0]) if q else None
    if raw and raw not in ("实时", "latest", "null", ""):
        s = _yyyymmdd(raw)
        if len(s) == 8 and s.isdigit():
            datetime.datetime.strptime(s, "%Y%m%d")
            end = min(s, datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).strftime("%Y%m%d"))
            def fetch():
                start = (datetime.datetime.strptime(end, "%Y%m%d") - datetime.timedelta(days=40)).strftime("%Y%m%d")
                df = _api().trade_cal(exchange="SSE", start_date=start, end_date=end, is_open="1")
                days = sorted(str(x) for x in df.loc[df["is_open"].astype(int) == 1, "cal_date"])
                if not days:
                    raise ValueError("所选日期附近没有交易日")
                return days[-1]
            return cached("resolve_" + end, 1800, fetch)
        raise ValueError("交易日格式必须为 YYYY-MM-DD 或 YYYYMMDD")
    return latest_trade_date()


def latest_trade_date():
    def fetch():
        today = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).date()
        start = (today - datetime.timedelta(days=30)).strftime("%Y%m%d")
        end = today.strftime("%Y%m%d")
        df = _api().trade_cal(exchange="SSE", start_date=start, end_date=end)
        opens = sorted(df[df["is_open"] == 1]["cal_date"].tolist())
        t = today.strftime("%Y%m%d")
        cand = [d for d in opens if d <= t]
        # 从最近的后退，跳过无行情的日子（数据尚未发布的当日/次日凌晨）
        for d in reversed(cand):
            try:
                q = _daily_df(d)
                if q is not None and len(q) > 0:
                    return d
            except Exception:
                continue
        return cand[-1] if cand else (opens[-1] if opens else t)
    return cached("latest_trade_date", 1800, fetch)


def trade_dates(n=60):
    """最近 n 个交易日列表，'实时' 在最前（前端顶栏日期滑动条用）。"""
    def fetch():
        today = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).date()
        start = (today - datetime.timedelta(days=n * 2 + 10)).strftime("%Y%m%d")
        end = today.strftime("%Y%m%d")
        df = _api().trade_cal(exchange="SSE", start_date=start, end_date=end)
        opens = sorted([d for d in df[df["is_open"] == 1]["cal_date"].tolist()])
        return opens[-n:]
    days = cached("trade_dates_%d" % n, 1800, fetch)
    return ["实时"] + [f"{d[:4]}-{d[4:6]}-{d[6:]}" for d in reversed(days)]


# ---------------- 工具 ----------------
def _records(df, limit=None):
    if df is None or len(df) == 0:
        return []
    if limit:
        df = df.head(limit)
    # 替换 nan → None，保证 JSON 合法
    return df.astype(object).where(df.notna(), None).to_dict(orient="records")


def _pct(x):
    try:
        return round(float(x), 2)
    except Exception:
        return None


def _num(x, nd=2):
    try:
        v = float(x)
        if not math.isfinite(v):
            return None
        return round(v, nd)
    except Exception:
        return None


def scaled(value, divisor, digits=2):
    """Preserve missing amounts instead of making them look like zero."""
    v = _num(value, 8)
    return round(v / divisor, digits) if v is not None else None


# ---------------- 名称/基础映射 ----------------
def stock_names():
    """ts_code -> name 映射（缓存）。"""
    def fetch():
        df = _api().stock_basic(exchange="", list_status="L", fields="ts_code,symbol,name,industry")
        m = {}
        for r in df.to_dict(orient="records"):
            m[r["ts_code"]] = (r["name"], r.get("industry") or "")
        return m
    return cached("stock_names", 86400, fetch)


def _std_stock(row, names):
    """把 tushare daily 行 + daily_basic 行 合并成前端 stock_row 契约。"""
    return _std_stock_impl(row, names)


def _std_stock_impl(row, names):
    ts_code = row.get("ts_code")
    name, industry = names.get(ts_code, ("", ""))
    close = _num(row.get("close"))
    pct = _num(row.get("pct_chg"))
    return {
        "code": (ts_code or "").split(".")[0],
        "symbol": (ts_code or "").split(".")[0],
        "ts_code": ts_code,
        "name": name,
        "industry": industry,
        "price": close,
        "close": close,
        "open": _num(row.get("open")),
        "high": _num(row.get("high")),
        "low": _num(row.get("low")),
        "pre_close": _num(row.get("pre_close")),
        "change": _num(row.get("change")),
        "pct_chg": pct,
        "change_pct": pct,
        "vol": _num(row.get("vol")),
        "volume": _num(row.get("vol")),
        "amount": _num(row.get("amount")),
        "amount_yi": _num(_num(row.get("amount")) / 100000.0, 2) if _num(row.get("amount")) is not None else None,
        "turnover": _num(row.get("turnover_rate")),
        "turnover_rate": _num(row.get("turnover_rate")),
        "pe": _num(row.get("pe")),
        "pe_ttm": _num(row.get("pe_ttm")),
        "pb": _num(row.get("pb")),
        "total_mv": _num(row.get("total_mv")),
        "circ_mv": _num(row.get("circ_mv")),
        "volume_ratio": _num(row.get("volume_ratio")),
    }


# =====================================================================
#  端点级真实取数（供 RealProvider 注册）。每个函数返回 data 内部结构，
#  外层由 providers._ok() 包成 {success:true,data:...}。
#  失败抛异常，RealProvider 捕获后返回 unavailable；不回退演示行情。
# =====================================================================

def _daily_df(td):
    return cached("daily_%s" % td, 600, lambda: _api().daily(trade_date=td))


def _basic_df(td):
    return cached("basic_%s" % td, 600, lambda: _api().daily_basic(trade_date=td))


def _limit_df(td):
    def fetch():
        frame = _api().limit_list_d(trade_date=td)
        if frame is None or frame.empty or not {'limit','trade_date','ts_code'} <= set(frame):
            raise ValueError('涨跌停清单尚未发布，不能按零值统计')
        if not frame['trade_date'].astype(str).eq(td).all() or not frame['limit'].isin(['U','D','Z']).all():
            raise ValueError('涨跌停清单日期或类型无效')
        return frame
    return cached("limit_%s" % td, 600, fetch)


# ---- 市场情绪 / 情绪面板 ----
def market_overview(q):
    td = resolve_trade_date(q)
    daily = _daily_df(td)
    limit = _limit_df(td)
    up = int((daily["pct_chg"] > 0).sum())
    down = int((daily["pct_chg"] < 0).sum())
    flat = int((daily["pct_chg"] == 0).sum())
    total_amount = _num(daily["amount"].sum(), 2)  # 千元
    limit_up = limit_up_list(td)
    limit_down = limit_down_list(td)
    zt = len(limit_up)
    dt = len(limit_down)
    max_board = 0
    if limit is not None and len(limit):
        try:
            max_board = int(limit.loc[limit["limit"] == "U", "limit_times"].fillna(0).max())
        except Exception:
            max_board = 0
    mood = round(up / (up + down) * 100, 1) if up + down else None
    try:
        concepts = concept_rank(td, 12)
    except Exception:
        concepts = []
    data = {
        "trade_date": f"{td[:4]}-{td[4:6]}-{td[6:]}",
        "mood_index": mood,
        "limit_up": zt, "limit_down": dt,
        "broken_board": _broken_board(td),
        "up_count": up, "down_count": down, "flat_count": flat,
        "total_turnover": _num(total_amount * 1000, 0),  # 千元→元
        "max_board": max_board,
        "zt_ratio": round(zt / max(1, zt + dt) * 100, 1),
        "concepts": concepts,
        "first_board": sum(1 for r in limit_up if r.get("limit_times") == 1),
        "continuous_board": sum(1 for r in limit_up if (r.get("limit_times") or 0) > 1),
        "breadth_pct": mood,
        "seal_rate": round(zt / (zt + _broken_board(td)) * 100, 2) if zt + _broken_board(td) else None,
        "sample_count": len(daily),
        "methodology": "上涨占比=上涨/(上涨+下跌)；封板率=涨停/(涨停+炸板)。日线样本，不代表实时情绪。",
    }
    data["_meta"] = packet(td=td, status="real" if concepts else "partial",
                           note="概念仅含 N 类概念指数。概念缺行情不影响市场广度；涨跌停统计以数据源清单为准。")["_meta"]
    return data


def limit_up_list(td):
    def fetch():
        df = _limit_df(td)
        if df is None or len(df) == 0:
            return []
        try:
            df = df[df["limit"] == "U"]  # U=涨停
        except Exception:
            pass
        names = stock_names()
        out = []
        for r in df.to_dict(orient="records"):
            nm = names.get(r["ts_code"], (r.get("name", ""), ""))[0]
            out.append({"code": r["ts_code"].split(".")[0], "ts_code": r["ts_code"], "name": nm,
                        "pct_chg": _num(r.get("pct_chg")),
                        "price": _num(r.get("close")),
                        "amount_yi": scaled(r.get("amount"), 1e8),
                        "limit_times": _num(r.get("limit_times"), 0),
                        "up_stat": r.get("up_stat"), "industry": r.get("industry"),
                        "first_time": r.get("first_time"), "last_time": r.get("last_time"),
                        "open_times": _num(r.get("open_times"), 0),
                        "fd_amount": _num(r.get("fd_amount"))})
        return out
    return cached("limit_up_%s" % td, 600, fetch)


def limit_down_list(td):
    def fetch():
        df = _limit_df(td)
        if df is None or len(df) == 0:
            return []
        try:
            df = df[df["limit"] == "D"]
        except Exception:
            return []
        names = stock_names()
        return [{"code": r["ts_code"].split(".")[0],
                 "name": names.get(r["ts_code"], (r.get("name", ""), ""))[0],
                 "pct_chg": _num(r.get("pct_chg")), "price": _num(r.get("close"))}
                for r in df.to_dict(orient="records")]
    return cached("limit_down_%s" % td, 600, fetch)


def _broken_board(td):
    try:
        df = _limit_df(td)
        if df is None or len(df) == 0:
            return None
        return int((df["limit"] == "Z").sum())
    except Exception:
        return None


# ---- 概念 / 同花顺板块 ----
def concept_rank(td, n=15):
    def fetch():
        df = _api().ths_daily(trade_date=td)
        if df is None or len(df) == 0:
            return []
        idx = ths_index_map()
        df = df[df["ts_code"].isin(idx)].drop_duplicates("ts_code")
        df = df.sort_values("pct_change", ascending=False).head(n)
        out = []
        for i, r in enumerate(df.to_dict(orient="records")):
            code = r["ts_code"]
            out.append({"concept_code": code.split(".")[0], "concept_name": idx.get(code, code),
                        "name": idx.get(code, code), "pct_chg": _num(r.get("pct_change")),
                        "change_pct": _num(r.get("pct_change")),
                        "turnover": _num(r.get("vol")),
                        "rank": i + 1,
                        "leader": "", "member_count": None})
        return out
    return cached("concept_rank_%s_%d" % (td, n), 600, fetch)


def ths_index_map():
    def fetch():
        df = _api().ths_index(exchange="A", type="N")
        if "type" in df:
            df = df[df["type"] == "N"]
        return {r["ts_code"]: r["name"] for r in df.to_dict(orient="records")}
    return cached("ths_index_map", 86400, fetch)


def concept_list(td=None):
    idx = ths_index_map()
    out = []
    for i, (code, name) in enumerate(list(idx.items())):
        out.append({"concept_code": code.split(".")[0], "concept_name": name, "name": name,
                    "pct_chg": None, "rank": i + 1})
    return out


def concept_members(ts_code):
    def fetch():
        df = _api().ths_member(ts_code=ts_code)
        return _records(df) if df is not None else []
    rows = cached("concept_members_%s" % ts_code, 3600, fetch)
    names = stock_names()
    out = []
    for r in rows:
        cc = r.get("con_code")
        nm = names.get(cc, (r.get("con_name"), ""))[0]
        out.append({"code": (cc or "").split(".")[0], "ts_code": cc, "name": nm,
                    "symbol": (cc or "").split(".")[0]})
    return out


# ---- 全市场行情 / 筛选表 ----
def filter_table(q):
    td = resolve_trade_date(q)
    daily = _daily_df(td)
    try:
        basic = _basic_df(td)
    except Exception:
        basic = None
    if daily is None or len(daily) == 0:
        raise RuntimeError("no daily")
    if basic is not None and len(basic):
        m = daily.merge(basic[[ "ts_code","turnover_rate","pe","pe_ttm","pb","total_mv","circ_mv","volume_ratio"]],
                        on="ts_code", how="left")
    else:
        m = daily
    names = stock_names()
    # 按涨跌幅降序
    m = m.sort_values("pct_chg", ascending=False)
    limit = min(10000, max(1, int((q.get("limit", [30])[0]) or 30)))
    rows = [_std_stock(r, names) for r in m.head(limit).to_dict(orient="records")]
    return {"data_list": rows, "trade_date": f"{td[:4]}-{td[4:6]}-{td[6:]}", "total": len(m)}


# ---- 龙虎榜 ----
def lhb_day(q):
    td = resolve_trade_date(q)
    def fetch():
        df = _api().top_list(trade_date=td)
        names = stock_names()
        out = []
        for r in (df.to_dict(orient="records") if df is not None and len(df) else []):
            nm = names.get(r["ts_code"], (r.get("name", ""), ""))[0]
            out.append({"code": r["ts_code"].split(".")[0], "ts_code": r["ts_code"], "name": nm,
                        "close": _num(r.get("close")), "pct_chg": _num(r.get("pct_change")),
                        "turnover": _num(r.get("turnover_rate")),
                        "amount_yi": scaled(r.get("amount"), 1e8),
                        "net_amount": _num(r.get("net_amount")),
                        "net_amount_yi": scaled(r.get("net_amount"), 1e8),
                        "net_rate": _num(r.get("net_rate")),
                        "l_buy": _num(r.get("l_buy")), "l_sell": _num(r.get("l_sell")),
                        "reason": r.get("reason")})
        return out
    rows = cached("lhb_day_%s" % td, 600, fetch)
    return {"data_list": rows, "trade_date": f"{td[:4]}-{td[4:6]}-{td[6:]}"}


def lhb_seats(ts_code, td=None):
    td = td or latest_trade_date()
    def fetch():
        df = _api().top_inst(trade_date=td, ts_code=ts_code)
        out = []
        for r in (df.to_dict(orient="records") if df is not None and len(df) else []):
            out.append({"seat": r.get("exalter"), "buy": _num(r.get("buy")),
                        "buy_yi": scaled(r.get("buy"), 1e8),
                        "sell": _num(r.get("sell")),
                        "sell_yi": scaled(r.get("sell"), 1e8),
                        "net_buy": _num(r.get("net_buy")),
                        "net_buy_yi": scaled(r.get("net_buy"), 1e8),
                        "side": {"0": "买入前五", "1": "卖出前五"}.get(str(r.get("side")), r.get("side")), "reason": r.get("reason")})
        return out
    return {"data_list": cached("lhb_seats_%s_%s" % (td, ts_code), 600, fetch)}


def lhb_leaders(q):
    """龙虎榜净买入前列。"""
    res = lhb_day(q)
    rows = sorted(res["data_list"], key=lambda x: x["net_amount_yi"] if x.get("net_amount_yi") is not None else -1e99, reverse=True)
    return {"data_list": rows[:20], "trade_date": res["trade_date"]}


# ---- 指数 ----
_INDEX_MAP = {"上证指数": "000001.SH", "深证成指": "399001.SZ", "创业板指": "399006.SZ",
              "沪深300": "000300.SH", "中证500": "000905.SH", "中证1000": "000852.SH",
              "上证50": "000016.SH", "科创50": "000688.SH"}


def index_daily(ts_code="000001.SH", q=None):
    td = resolve_trade_date(q or {})
    start = (datetime.datetime.strptime(td, "%Y%m%d") - datetime.timedelta(days=90)).strftime("%Y%m%d")
    def fetch():
        df = _api().index_daily(ts_code=ts_code, start_date=start, end_date=td)
        if df is None or len(df) == 0:
            return []
        df = df.sort_values("trade_date")
        return _records(df)
    rows = cached("index_daily_%s_%s" % (ts_code, td), 600, fetch)
    return {"ts_code": ts_code, "data_list": rows}


def index_list(q):
    """大盘指数一览（情绪面板/龙图常用）。"""
    out = []
    for nm, code in _INDEX_MAP.items():
        try:
            r = index_daily(code, q)
            rows = r["data_list"]
            if rows:
                last = rows[-1]
                out.append({"name": nm, "ts_code": code, "close": _num(last.get("close")),
                            "pct_chg": _num(last.get("pct_chg")), "trade_date": last.get("trade_date"),
                            "rows": rows[-60:]})
        except Exception:
            continue
    return {"data_list": out}


# ---- 资金流 ----
def moneyflow_ind(q):
    td = resolve_trade_date(q)
    def fetch():
        df = _api().moneyflow_ind_dc(trade_date=td)
        out = []
        for r in (df.to_dict(orient="records") if df is not None and len(df) else []):
            out.append({"name": r.get("name"), "ts_code": r.get("ts_code"),
                        "pct_chg": _num(r.get("pct_change")), "close": _num(r.get("close")),
                        "net_amount": _num(r.get("net_amount")),
                        "net_amount_yi": _num((_num(r.get("net_amount")) or 0) / 1e8, 2),
                        "type": r.get("content_type"), "rank": r.get("rank")})
        return out
    rows = cached("mf_ind_%s" % td, 600, fetch)
    rows.sort(key=lambda x: (x.get("net_amount") or -1e18), reverse=True)
    return {"data_list": rows, "trade_date": f"{td[:4]}-{td[4:6]}-{td[6:]}"}


# ---- 连板梯队 ----
def ladder(q):
    td = resolve_trade_date(q)
    ups = limit_up_list(td)
    lanes = {}
    for r in ups:
        b = int(r.get("limit_times") or 1)
        lanes.setdefault(b, []).append(r)
    out = []
    for b in sorted(lanes.keys(), reverse=True):
        out.append({"board": b, "stocks": lanes[b]})
    return {"lanes": out, "trade_date": f"{td[:4]}-{td[4:6]}-{td[6:]}"}


# ---- 指数期权（tushare 基础权限有限，给指数日线+占位期权） ----
def index_option_base(q):
    idx = index_list(q)
    return {"trade_date": idx.get("data_list", [{}])[0].get("trade_date") if idx.get("data_list") else None,
            "data_list": idx.get("data_list", []),
            "options": [], "series": [], "xAxis": []}


# ---- 交易日列表 ----
def trade_date_list():
    return {"data_list": trade_dates(), "success": True}


def session():
    return {"role": "member", "user": "local-real-tushare", "guest_recent_days": 999,
            "guest_end_offset": 0, "access_gate_enabled": False, "member": True}


def ping():
    return {"ok": True, "source": "tushare", "ts": datetime.datetime.now().isoformat()}


# ---- 工作台数据契约：空值与来源随数据同行，绝不把演示值作为真实回退 ----
def param(q, key, default=""):
    value = q.get(key, [default])
    return str(value[0] if isinstance(value, (list, tuple)) and value else value)


def dated(td):
    td = str(td or "").replace("-", "")
    return "%s-%s-%s" % (td[:4], td[4:6], td[6:8]) if len(td) == 8 else None


def packet(rows=None, td=None, status="real", note="", source="Tushare", frequency="日频 / 盘后", **extra):
    return {"data_list": rows or [], "trade_date": dated(td),
            "_meta": {"status": status, "source": source, "as_of": dated(td),
                      "frequency": frequency, "note": note,
                      "updated_at": datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).isoformat()},
            **extra}


def unavailable(note="该数据尚未接入", td=None):
    return packet(td=td, status="unavailable", note=note)


def previous_date(td):
    end = (datetime.datetime.strptime(td, "%Y%m%d") - datetime.timedelta(days=1)).strftime("%Y%m%d")
    return resolve_trade_date({"trade_date": [end]})


def stock_code(value):
    value = str(value or "").upper()
    if re.fullmatch(r"\d{6}\.(SH|SZ|BJ)", value):
        return value
    if re.fullmatch(r"\d{6}", value):
        return value + (".BJ" if value.startswith("92") or value[0] in "48" else ".SH" if value[0] in "569" else ".SZ")
    return ""


def stock_universe(q):
    td = resolve_trade_date(q)
    return cached("universe_" + td, 600, lambda: filter_table({"trade_date": [td], "limit": [10000]}))["data_list"]


def auction(q):
    td = resolve_trade_date(q)
    universe = {r["ts_code"]: r for r in stock_universe(q)}
    try:
        df = cached("auction_" + td, 600, lambda: _api().stk_auction_o(trade_date=td))
        rows = []
        for r in _records(df):
            daily = universe.get(r["ts_code"], {})
            price, pre = _num(r.get("close")), daily.get("pre_close")
            rows.append({"ts_code": r["ts_code"], "code": r["ts_code"].split(".")[0],
                         "name": daily.get("name", r["ts_code"]), "price": price,
                         "pct_chg": round((price / pre - 1) * 100, 2) if price is not None and pre else None,
                         "amount_yi": scaled(r.get("amount"), 1e8, 4), "volume": _num(r.get("vol")),
                         "industry": daily.get("industry")})
        if rows:
            rows.sort(key=lambda r: r.get("amount_yi") or 0, reverse=True)
            return packet(rows, td, note="开盘集合竞价成交快照；当日盘后发布。涨幅相对昨收；成交额亿元，量为股。", snapshot="09:30", replay_available=False)
    except Exception:
        pass
    rows = []
    for r in universe.values():
        if r.get("open") is not None and r.get("pre_close"):
            rows.append({"ts_code": r["ts_code"], "code": r["code"], "name": r["name"],
                         "price": r["open"], "pct_chg": round((r["open"] / r["pre_close"] - 1) * 100, 2),
                         "industry": r.get("industry"), "amount_yi": None, "volume": None})
    rows.sort(key=lambda r: r["pct_chg"], reverse=True)
    return packet(rows, td, "derived", "竞价权限或当日数据未就绪，展示日线开盘缺口；竞价量额与过程回放不可用。", snapshot="开盘价", replay_available=False)


def abnormal(q):
    td = resolve_trade_date(q)
    rows = stock_universe(q)
    rules = [("大幅波动", "日涨跌幅绝对值 ≥ 7%", lambda r: abs(r.get("pct_chg") or 0) >= 7),
             ("放量交易", "量比 ≥ 3", lambda r: (r.get("volume_ratio") or 0) >= 3),
             ("高换手", "换手率 ≥ 15%", lambda r: (r.get("turnover_rate") or 0) >= 15)]
    return packet(td=td, status="derived", note="基于当日日线的规则扫描；一个标的可命中多条规则，不代表盘中预警。",
                  scenarios=[{"name": name, "rule": rule, "count": sum(test(r) for r in rows),
                              "stocks": [r for r in rows if test(r)][:100]} for name, rule, test in rules])


def ladder_detail(q):
    td = resolve_trade_date(q)
    result = ladder(q)
    prev = previous_date(td)
    yesterday = limit_up_list(prev)
    today = {r["code"]: r for lane in result["lanes"] for r in lane["stocks"]}
    for lane in result["lanes"]:
        board = lane["board"]
        eligible = [r for r in yesterday if r.get("limit_times") == board - 1] if board > 1 else []
        advanced = [r for r in eligible if today.get(r["code"], {}).get("limit_times") == board]
        lane.update(eligible=len(eligible), advanced=len(advanced),
                    promotion_rate=round(len(advanced) / len(eligible) * 100, 1) if eligible else None)
    return packet(td=td, status="derived", lanes=result["lanes"], previous_date=dated(prev),
                  note="晋级率=昨日 N−1 板且今日 N 板家数/昨日 N−1 板家数；首板不计算。涨停名单按数据源覆盖范围统计。")


def timeline(q):
    td = resolve_trade_date(q)
    events = []
    for row in limit_up_list(td):
        stamp = market_time(row.get("first_time"))
        if stamp:
            events.append({**row, "time": stamp,
                           "event": "首次封板", "detail": "%s · %s 板 · 开板 %s 次" % (row.get("industry") or "未分类", row.get("limit_times") or "—", row.get("open_times") if row.get("open_times") is not None else "—")})
    events.sort(key=lambda r: r["time"])
    return packet(events, td, note="涨停清单记录的首次封板时间（盘后重建）；不含完整逐笔过程、实时涨速或分钟量能。", events=events)


def market_time(value):
    if value is None or str(value).lower() == "nan":
        return None
    raw = str(value).strip().replace(":", "")
    if raw.endswith(".0"):
        raw = raw[:-2]
    if not raw.isdigit() or not 5 <= len(raw) <= 6:
        return None
    raw = raw.zfill(6)
    try:
        return datetime.datetime.strptime(raw, "%H%M%S").strftime("%H:%M:%S")
    except ValueError:
        return None


def concept_board(q):
    td = resolve_trade_date(q)
    try:
        ranked = {r["concept_code"]: r for r in concept_rank(td, 1000)}
    except Exception:
        ranked = {}
    rows = [{**r, **ranked.get(r["concept_code"], {})} for r in concept_list(td)]
    rows.sort(key=lambda r: r.get("pct_chg") if r.get("pct_chg") is not None else -999, reverse=True)
    return packet(rows, td, status="real" if ranked else "partial",
                  note="概念目录与概念日涨幅；目录有记录但行情缺失时涨幅留空。成分为当前目录，历史研究须考虑成分变更。")


def concept_detail(q):
    td = resolve_trade_date(q)
    codes = [c.strip() for c in param(q, "concept_code", param(q, "concepts")).split(",") if c.strip()][:3]
    if not codes:
        return unavailable("请选择概念后查看成分", td)
    universes = []
    for code in codes:
        tc = code if code.endswith(".TI") else code + ".TI"
        if not re.fullmatch(r"\d{6}\.TI", tc):
            return unavailable("概念代码格式无效", td)
        universes.append({r["ts_code"]: r for r in concept_members(tc)})
    common = set(universes[0]).intersection(*(set(x) for x in universes[1:]))
    quotes = {r["ts_code"]: r for r in stock_universe(q)}
    rows = [{**universes[0][code], **quotes.get(code, {})} for code in sorted(common)]
    return packet(rows, td, note="当前概念成分交集，行情为所选交易日；不冒充历史时点的成分名单。", concepts=codes)


def dragon_graph(q):
    td = resolve_trade_date(q)
    rows = limit_up_list(td)
    rows.sort(key=lambda r: (r.get("limit_times") or 0, r.get("amount_yi") or 0), reverse=True)
    groups = {}
    for row in rows:
        groups.setdefault(row.get("industry") or "未分类", []).append(row)
    nodes, links = [], []
    for group, stocks in sorted(groups.items(), key=lambda x: len(x[1]), reverse=True)[:12]:
        nodes.append({"id": "industry:" + group, "name": group, "kind": "industry", "value": len(stocks)})
        for row in stocks[:5]:
            nodes.append({"id": row["code"], "name": row["name"], "kind": "stock", "value": row.get("limit_times")})
            links.append({"source": "industry:" + group, "target": row["code"]})
    return packet(rows, td, "derived", "候选按连板高度、成交额排序；连线只表示行业归属，不代表因果或领涨传导。", nodes=nodes, links=links)


def structured_review(q):
    td = resolve_trade_date(q)
    m = market_overview(q)
    text = [("市场广度", "上涨 %s 家，下跌 %s 家，上涨占比 %s%%。" % (m["up_count"], m["down_count"], m["breadth_pct"])),
            ("连板结构", "涨停 %s 家，跌停 %s 家，炸板 %s 家，最高 %s 板。" % (m["limit_up"], m["limit_down"], m["broken_board"], m["max_board"])),
            ("量能", "全市场日线成交额 %.2f 亿元。" % (m["total_turnover"] / 1e8)),
            ("下一交易日观察", "观察上涨占比与封板率是否同向变化，并核对高位梯队的晋级样本。")]
    return packet(td=td, status="derived", note="规则复盘，根据所选日期事实自动组织；未调用语言模型。", title="收盘复盘", metrics=m,
                  sections=[{"heading": h, "content": c, "source": "daily + limit_list_d", "kind": "观察" if i == 3 else "事实"} for i, (h, c) in enumerate(text)])


def observations(q):
    review = structured_review(q)
    rows = [{"title": r["heading"], "content": r["content"], "author": "规则观察", "kind": r["kind"],
             "counterpoint": "单日变化需结合后续交易日验证。", "date": review["trade_date"], "source": r["source"]} for r in review["sections"]]
    return packet(rows, resolve_trade_date(q), "derived", "由行情生成的观察卡；尚未接入外部研报或用户观点。")


def theme_cycle(q):
    td = resolve_trade_date(q)
    board = concept_board(q)
    code = param(q, "concept_code")
    choices = [code] if code else [r["concept_code"] for r in board["data_list"] if r.get("pct_chg") is not None][:6]
    start = (datetime.datetime.strptime(td, "%Y%m%d") - datetime.timedelta(days=35)).strftime("%Y%m%d")
    names = ths_index_map()
    themes = []
    for cc in choices:
        tc = cc if cc.endswith(".TI") else cc + ".TI"
        df = cached("theme_%s_%s" % (tc, td), 600, lambda tc=tc: _api().ths_daily(ts_code=tc, start_date=start, end_date=td))
        rows = sorted(_records(df), key=lambda r: r["trade_date"])[-20:]
        valid = [r for r in rows if _num(r.get("close")) is not None]
        ret = round((valid[-1]["close"] / valid[-6]["close"] - 1) * 100, 2) if len(valid) >= 6 and valid[-6]["close"] else None
        themes.append({"name": names.get(tc, tc), "concept_code": cc, "return_5d": ret,
                       "stage": "样本不足" if ret is None else "走强" if ret > 3 else "回落" if ret < -3 else "震荡",
                       "history": [{"date": r["trade_date"], "value": r.get("close")} for r in valid]})
    return packet(themes, td, "derived", "按截至所选日的 5 个交易日收盘收益划分：>3% 走强，<−3% 回落，其余震荡；描述规则，不预测。")


def option_chain(q):
    td = resolve_trade_date(q)
    exchange = param(q, "exchange", "CFFEX")
    if exchange not in ("CFFEX", "SSE", "SZSE", "DCE", "SHFE", "CZCE", "GFEX"):
        return unavailable("交易所无效", td)
    df = cached("options_%s_%s" % (exchange, td), 600, lambda: _api().opt_daily(trade_date=td, exchange=exchange))
    rows = _records(df)
    if not rows:
        return unavailable("所选日暂无期权日线或权限不足", td)
    try:
        basic = cached("option_basic_" + exchange, 86400, lambda: _records(_api().opt_basic(exchange=exchange)))
    except Exception:
        basic = []
    lookup = {r["ts_code"]: r for r in basic}
    contracts = []
    for r in rows:
        meta = lookup.get(r["ts_code"], {})
        match = re.match(r"([A-Z]+\d{4})-?([CP])-?(\d+(?:\.\d+)?)\.", r["ts_code"])
        cp = meta.get("call_put") or (match[2] if match else None)
        strike = _num(meta.get("exercise_price")) or (float(match[3]) if match else None)
        root = match[1] if match else str(meta.get("opt_code") or "未知标的")
        expiry = str(meta.get("maturity_date") or (match[1][-4:] if match else "未知到期"))
        contracts.append({"ts_code": r["ts_code"], "name": meta.get("name") or r["ts_code"], "underlying": root,
                          "expiry": expiry, "call_put": cp, "strike": strike, "close": _num(r.get("close")),
                          "volume": _num(r.get("vol")), "oi": _num(r.get("oi")),
                          "amount_yi": _num(r["amount"] / 10000, 4) if _num(r.get("amount")) is not None else None})
    selected = param(q, "underlying")
    if selected:
        contracts = [r for r in contracts if r["underlying"] == selected]
    return packet(contracts, td, note="期权收盘价；成交与持仓单位手、金额亿元。按标的/到期/行权价配对；未提供买卖盘口、IV、Greeks。", options=contracts)


def futures_market(q):
    td = resolve_trade_date(q)
    exchange = param(q, "exchange", "CFFEX")
    if exchange not in ("CFFEX", "DCE", "SHFE", "CZCE", "INE", "GFEX"):
        return unavailable("交易所无效", td)
    raw = cached("futures_%s_%s" % (exchange, td), 600, lambda: _records(_api().fut_daily(trade_date=td, exchange=exchange)))
    rows = []
    for r in raw:
        pre, close = _num(r.get("pre_settle")), _num(r.get("close"))
        rows.append({"code": r["ts_code"], "name": r["ts_code"], "price": close, "settle": _num(r.get("settle")),
                     "pct_chg": round((close / pre - 1) * 100, 2) if close is not None and pre else None,
                     "volume": _num(r.get("vol")), "oi": _num(r.get("oi")), "oi_chg": _num(r.get("oi_chg")),
                     "amount_yi": _num(r["amount"] / 10000, 2) if _num(r.get("amount")) is not None else None})
    rows.sort(key=lambda r: r.get("volume") or 0, reverse=True)
    return packet(rows, td, status="real" if rows else "empty", note="%s 期货日线，涨跌幅相对昨结算；成交量/持仓单位手，金额亿元。" % exchange)


def us_market(q):
    raw = param(q, "trade_date", "latest")
    explicit = raw not in ("latest", "实时", "", "null")
    if explicit:
        end = datetime.datetime.strptime(raw.replace("-", ""), "%Y%m%d").date()
    else:
        from zoneinfo import ZoneInfo
        now = datetime.datetime.now(ZoneInfo("America/New_York"))
        end = now.date() - datetime.timedelta(days=1 if now.hour < 17 else 0)
    end_key = end.strftime("%Y%m%d")
    start = (end - datetime.timedelta(days=14)).strftime("%Y%m%d")
    cal = cached("us_cal_" + end_key, 86400, lambda: _records(_api().us_tradecal(start_date=start, end_date=end_key)))
    days = sorted(str(r["cal_date"]) for r in cal if int(r["is_open"]) == 1 and str(r["cal_date"]) <= end_key)
    if not days:
        return unavailable("所选日期附近没有可用美股交易日")
    td = days[-1]
    # 不连续扫描多日，不触发低频权限的每分钟限流。无当日数据就明确等待发布。
    rows = cached("us_daily_" + td, 3600, lambda: _records(_api().us_daily(trade_date=td)))
    rows = [r for r in rows if str(r.get("trade_date")) == td]
    out = [{"symbol": r["ts_code"], "name": r["ts_code"], "price": _num(r.get("close")),
            "pct_chg": _num(r.get("pct_change")), "volume": _num(r.get("vol"))} for r in rows]
    out.sort(key=lambda r: r.get("volume") or 0, reverse=True)
    return packet(out[:30], td, status="partial" if out else "unavailable", frequency="美国交易日 / 日频",
                  note="美股接口返回样本中的成交量 Top30（日线，价格 USD），样本 %d 条；接口单次上限 6000，不视为全市场排名。交易日由美国日历解析；未接入期权与盘前报价。" % len(rows),
                  sample_count=len(rows), options=[])


def us_review(q):
    data = us_market(q)
    rows = data["data_list"]
    if not rows:
        return data
    up = sum((r.get("pct_chg") or 0) > 0 for r in rows)
    data.update(title="美股收盘观察", sections=[
        {"heading": "活跃样本", "content": "成交量前 %s 个标的中 %s 个上涨；仅代表此样本。" % (len(rows), up), "kind": "事实"},
        {"heading": "观察范围", "content": "美元日线价格，不含盘前盘口、期权流向或语言模型推理。", "kind": "范围"}])
    data["_meta"]["status"] = "derived"
    return data


def lhb_detail(q):
    td = resolve_trade_date(q)
    code = stock_code(param(q, "ts_code", param(q, "code")))
    if not code:
        return unavailable("请选择股票查看席位", td)
    res = lhb_seats(code, td)
    return packet(res["data_list"], td, note="同一营业部可能分买卖方向或上榜原因多次出现，逐条披露，不重复汇总。", ts_code=code)


def _research():
    try:
        from . import research_data
    except ImportError:
        import research_data
    return research_data


def research_board(q):
    import sys
    return _research().board_packet(sys.modules[__name__], q)


def research_minutes(q):
    import sys
    return _research().minute_packet(sys.modules[__name__], q)


def research_stock(q):
    import sys
    return _research().stock_detail(sys.modules[__name__], q)


def _theme_research():
    try:
        from . import theme_research
    except ImportError:
        import theme_research
    return theme_research


def theme_workspace(q):
    import sys
    return _theme_research().meta_packet(sys.modules[__name__], q)


def theme_report(q):
    import sys
    return _theme_research().report_packet(sys.modules[__name__], q)


def theme_calendar(q):
    import sys
    return _theme_research().calendar_packet(sys.modules[__name__], q)
