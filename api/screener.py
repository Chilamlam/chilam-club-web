"""条件选股引擎：全市场宽表常驻内存 + 盘中快照合并 + 白名单条件筛选。

请求路径上不做任何外部 I/O：
- 宽表 data/screener/universe.csv.gz 由 daily_screener.py 每晚生成，按 mtime 热加载；
- 盘中价格来自已在采集的 market-live.json（30 秒一次），版本变化时重算一次视图（约数十毫秒）；
- 每次查询只是对 ~5500 行做 numpy 掩码，毫秒级。
免费 / 会员的字段与额度在这里集中定义，接口层只负责鉴权和限流。
"""
from __future__ import annotations

import csv
import io
import math
import threading
from datetime import datetime
from typing import Any

import numpy as np
import pandas as pd

from api.store import ROOT, load_json, round_num

UNIVERSE = ROOT / "data" / "screener" / "universe.csv.gz"
META = "data/screener/meta.json"

FREE_LIMITS = {"max_conditions": 5, "max_rows": 50, "page_size": 50, "export": False, "multi_concept": False, "max_presets": 3}
VIP_LIMITS = {"max_conditions": 30, "max_rows": 6000, "page_size": 200, "export": True, "multi_concept": True, "max_presets": 20}
EXPORT_MAX = 6000
MAX_PRESET_NAME = 24

# key, 标签, 分组, 类型(num/enum/multi/bool), 单位, 档位(free/vip), 小数位, 说明
_F = [
    ("market", "板块", "基础", "enum", "", "free", None, "主板/创业板/科创板/北交所"),
    ("list_days", "上市天数", "基础", "num", "天", "free", 0, ""),
    ("area", "地域", "基础", "enum", "", "vip", None, "公司注册地省份"),
    ("is_margin", "融资融券标的", "基础", "bool", "", "vip", None, ""),
    ("sw_l1", "申万一级", "行业概念", "enum", "", "free", None, ""),
    ("sw_l2", "申万二级", "行业概念", "enum", "", "free", None, ""),
    ("sw_l3", "申万三级", "行业概念", "enum", "", "vip", None, ""),
    ("concepts", "所属概念", "行业概念", "multi", "", "free", None, "东财概念；免费版限 1 个概念，会员可多概念叠加（交集/并集）"),
    ("price", "价格", "行情", "num", "元", "free", 2, ""),
    ("pct", "涨跌幅", "行情", "num", "%", "free", 2, "盘中为实时涨幅"),
    ("pct_y", "昨日涨幅", "行情", "num", "%", "free", 2, ""),
    ("pct_2", "前日涨幅", "行情", "num", "%", "vip", 2, ""),
    ("amount_yi", "成交额", "行情", "num", "亿", "free", 2, ""),
    ("turnover", "换手率", "行情", "num", "%", "free", 2, ""),
    ("turnover_f", "自由流通换手", "行情", "num", "%", "vip", 2, "收盘数据"),
    ("volume_ratio", "量比", "行情", "num", "", "free", 2, "收盘数据"),
    ("amplitude", "振幅", "行情", "num", "%", "vip", 2, ""),
    ("ret_3", "3日涨幅", "区间涨幅", "num", "%", "free", 2, ""),
    ("ret_5", "5日涨幅", "区间涨幅", "num", "%", "free", 2, ""),
    ("ret_10", "10日涨幅", "区间涨幅", "num", "%", "free", 2, ""),
    ("ret_20", "20日涨幅", "区间涨幅", "num", "%", "free", 2, ""),
    ("ret_50", "50日涨幅", "区间涨幅", "num", "%", "free", 2, ""),
    ("ret_60", "60日涨幅", "区间涨幅", "num", "%", "vip", 2, ""),
    ("ret_120", "120日涨幅", "区间涨幅", "num", "%", "vip", 2, ""),
    ("ret_250", "250日涨幅", "区间涨幅", "num", "%", "vip", 2, ""),
    ("rps_50", "RPS50", "强度", "num", "", "vip", 1, "50日涨幅全市场百分位"),
    ("rps_120", "RPS120", "强度", "num", "", "vip", 1, ""),
    ("rps_250", "RPS250", "强度", "num", "", "vip", 1, ""),
    ("circ_mv_yi", "流通市值", "估值", "num", "亿", "free", 1, ""),
    ("total_mv_yi", "总市值", "估值", "num", "亿", "free", 1, ""),
    ("pe_ttm", "市盈率TTM", "估值", "num", "", "free", 1, "亏损为空"),
    ("pb", "市净率", "估值", "num", "", "free", 2, ""),
    ("ps_ttm", "市销率TTM", "估值", "num", "", "vip", 2, ""),
    ("dv_ttm", "股息率TTM", "估值", "num", "%", "vip", 2, ""),
    ("limit_status", "涨跌停状态", "涨停", "enum", "", "vip", None, "盘中为实时状态"),
    ("limit_times", "连板数", "涨停", "num", "板", "vip", 0, ""),
    ("open_times", "炸板次数", "涨停", "num", "次", "vip", 0, "收盘数据"),
    ("zt_10", "近10日涨停次数", "涨停", "num", "次", "vip", 0, "截至收盘数据日"),
    ("zt_20", "近20日涨停次数", "涨停", "num", "次", "vip", 0, "截至收盘数据日"),
    ("one_word", "一字板", "涨停", "bool", "", "vip", None, ""),
    ("rps_new_today", "今日新进RPS", "站内信号", "bool", "", "free", None, "今日初次入选 RPS 强势股榜"),
    ("is_breakout", "阶段新高突破", "站内信号", "bool", "", "vip", None, "命中今日 60/120/250 日放量突破池"),
    ("in_strategy_pool", "命中战法池", "站内信号", "bool", "", "vip", None, "命中晚间六大战法池任一策略"),
    ("abnormal_alert", "严重异动红线", "站内信号", "enum", "", "vip", None, "全市场严重异动监管扫描状态"),
]
FIELDS: dict[str, dict[str, Any]] = {
    k: {"key": k, "label": lbl, "group": g, "type": t, "unit": u, "tier": tier, "digits": d, "hint": h}
    for k, lbl, g, t, u, tier, d, h in _F
}
# 结果列（含不可筛选的展示列）
DISPLAY_EXTRA = {"code": "代码", "name": "名称", "first_time": "首封时间", "signal_tags": "站内信号"}
DEFAULT_COLUMNS = ["price", "pct", "pct_y", "ret_5", "ret_20", "amount_yi", "turnover", "circ_mv_yi", "pe_ttm", "sw_l2", "concepts"]
LIMIT_LABELS = {"U": "涨停", "D": "跌停", "Z": "炸板"}
ENUM_STATIC = {"limit_status": ["涨停", "炸板", "跌停"], "abnormal_alert": ["明日可触", "今日压线", "近期触发"]}
SORTABLE = {k for k, f in FIELDS.items() if f["type"] == "num"} | {"code"}

SIGNAL_FILES = (
    ROOT / "data" / "breakout_stocks.csv",
    ROOT / "data" / "strong_stocks.csv",
    ROOT / "data" / "evening_plan" / "latest.json",
    ROOT / "data" / "speculation" / "abnormal_monitor.json",
)

_lock = threading.Lock()
_base: dict[str, Any] = {"rev": None, "df": None}
_view: dict[str, Any] = {"ver": None, "df": None, "info": {}, "concept_idx": {}}


class ScreenerError(ValueError):
    def __init__(self, msg: str, status: int = 400, **extra: Any):
        super().__init__(msg)
        self.status = status
        self.extra = extra


def _norm_date(v: Any) -> str:
    return str(v or "").replace("-", "")[:8]


def _bare(code: Any) -> str:
    return str(code or "").strip().upper().split(".")[0]


def _signal_rev() -> tuple:
    sig = []
    for p in SIGNAL_FILES:
        try:
            st = p.stat()
            sig.append((st.st_mtime_ns, st.st_size))
        except OSError:
            sig.append(None)
    return tuple(sig)


def _load_site_signals() -> dict[str, Any]:
    """从站内既有收盘产物提取信号标签（零外部 I/O，缺文件静默降级）。"""
    breakout_set: set[str] = set()
    rps_new_set: set[str] = set()
    pool_map: dict[str, list[str]] = {}
    abn_map: dict[str, str] = {}

    brk_path = ROOT / "data" / "breakout_stocks.csv"
    if brk_path.exists():
        try:
            bdf = pd.read_csv(brk_path, usecols=lambda c: c in ("ts_code", "update_date"))
            if not bdf.empty and "ts_code" in bdf.columns:
                if "update_date" in bdf.columns:
                    latest = str(bdf["update_date"].astype(str).max())
                    bdf = bdf[bdf["update_date"].astype(str) == latest]
                breakout_set = {_bare(c) for c in bdf["ts_code"].dropna().tolist() if _bare(c)}
        except Exception:
            pass

    rps_path = ROOT / "data" / "strong_stocks.csv"
    if rps_path.exists():
        try:
            rdf = pd.read_csv(rps_path, usecols=lambda c: c in ("ts_code", "更新日期", "初次入选"))
            if not rdf.empty and {"ts_code", "更新日期", "初次入选"} <= set(rdf.columns):
                latest = str(rdf["更新日期"].astype(str).max())
                cur = rdf[(rdf["更新日期"].astype(str) == latest) & (rdf["初次入选"].astype(str) == latest)]
                rps_new_set = {_bare(c) for c in cur["ts_code"].dropna().tolist() if _bare(c)}
        except Exception:
            pass

    ep = load_json("data/evening_plan/latest.json", {}) or {}
    if isinstance(ep, dict):
        for pkey, pool in (ep.get("pools") or {}).items():
            if not isinstance(pool, dict):
                continue
            ptitle = str(pool.get("title") or pkey).split("（")[0].strip()
            # 去掉开头 emoji 保持徽章紧凑
            clean_title = ptitle.lstrip("⚡🔥🎯🚀💎🌊📈🛡️ ") or pkey
            for it in pool.get("items") or []:
                if not isinstance(it, dict):
                    continue
                b = _bare(it.get("code") or it.get("ts_code"))
                if b:
                    lst = pool_map.setdefault(b, [])
                    if clean_title not in lst:
                        lst.append(clean_title)

    abn = load_json("data/speculation/abnormal_monitor.json", {}) or {}
    if isinstance(abn, dict):
        for r in abn.get("recent_triggers") or []:
            b = _bare(r.get("code"))
            if b:
                abn_map[b] = "近期触发"
        for r in abn.get("today_watch") or []:
            b = _bare(r.get("code"))
            if b and r.get("room_pct") is not None:
                try:
                    if float(r["room_pct"]) <= 1.5 and not r.get("triggered_today"):
                        abn_map[b] = "今日压线"
                except (TypeError, ValueError):
                    pass
        for r in abn.get("tomorrow_watch") or []:
            b = _bare(r.get("code"))
            if b:
                abn_map[b] = "明日可触"

    return {
        "breakout": breakout_set,
        "rps_new": rps_new_set,
        "pools": pool_map,
        "abnormal": abn_map,
    }


def _load_base() -> pd.DataFrame | None:
    try:
        st = UNIVERSE.stat()
    except OSError:
        return None
    rev = (st.st_mtime_ns, st.st_size)
    if _base["rev"] == rev:
        return _base["df"]
    df = pd.read_csv(UNIVERSE, dtype={"ts_code": str, "list_date": str, "first_time": str}, keep_default_na=True)
    for col in ("concepts", "limit_status", "first_time", "area", "market", "sw_l1", "sw_l2", "sw_l3", "name"):
        if col in df.columns:
            df[col] = df[col].fillna("").astype(str)
    df = df.reset_index(drop=True)
    _base["rev"], _base["df"] = rev, df
    return df


def _live_snapshot() -> dict:
    from quantplay.server import intraday_data as live_mod

    snap = live_mod.read_file("market-live.json")
    return snap if isinstance(snap, dict) else {}


def _build_view(base: pd.DataFrame, meta: dict, snap: dict) -> tuple[pd.DataFrame, dict, dict]:
    anchor = _norm_date(meta.get("date"))
    live_td = _norm_date(snap.get("trade_date"))
    live_rows = snap.get("stocks") or []
    mode = "close"
    if live_rows and live_td and anchor and live_td >= anchor:
        mode = "live" if live_td > anchor else "close_live"
    shift = 1 if mode == "live" else 0

    v = pd.DataFrame({"code": base["ts_code"], "name": base["name"]})
    for col in ("market", "area", "sw_l1", "sw_l2", "sw_l3", "concepts", "first_time"):
        v[col] = base.get(col, "")
    v["is_margin"] = base.get("is_margin", 0).fillna(0).astype(int)
    v["is_st"] = base.get("is_st", 0).fillna(0).astype(int)
    today = datetime.strptime(live_td if mode == "live" else anchor, "%Y%m%d") if anchor else datetime.now()
    ld = pd.to_datetime(base.get("list_date"), format="%Y%m%d", errors="coerce")
    v["list_days"] = (today - ld).dt.days

    close = base["close"].astype(float)
    price = close.copy()
    pct = base["pct_chg"].astype(float)
    amount = base["amount_yi"].astype(float)
    turnover = base.get("turnover_rate")
    limit_status = base.get("limit_status", "").map(LIMIT_LABELS).fillna("")
    limit_times = base.get("limit_times")
    one_word = base.get("one_word", 0)
    amplitude = base.get("amplitude")

    if mode != "close":
        lv = pd.DataFrame([r for r in live_rows if isinstance(r, dict) and r.get("ts_code")])
        if not lv.empty:
            lv = lv.drop_duplicates("ts_code").set_index("ts_code")
            idx = base["ts_code"]
            lp = idx.map(lv["price"]).astype(float)
            ok = lp.notna() & (lp > 0)
            price = price.where(~ok, lp)
            pct = pct.where(~ok, idx.map(lv["pct_chg"]).astype(float))
            if "amount_yi" in lv:
                amount = amount.where(~ok, idx.map(lv["amount_yi"]).astype(float))
            if "turnover_rate" in lv and turnover is not None:
                turnover = turnover.where(~ok, idx.map(lv["turnover_rate"]).astype(float))
            if mode == "live":
                ls = idx.map(lv.get("limit_status", pd.Series(dtype=object))).map(LIMIT_LABELS).fillna("")
                limit_status = ls
                boards = idx.map(lv.get("boards", pd.Series(dtype=float)))
                limit_times = pd.to_numeric(boards, errors="coerce").where(ls == "涨停")
                hi = idx.map(lv.get("high", pd.Series(dtype=float))).astype(float)
                lo = idx.map(lv.get("low", pd.Series(dtype=float))).astype(float)
                pc = idx.map(lv.get("pre_close", pd.Series(dtype=float))).astype(float)
                amplitude = ((hi - lo) / pc * 100).where(ok)
                one_word = ((hi == lo) & (ls.isin(["涨停", "跌停"]))).astype(int)

    v["price"] = price
    v["pct"] = pct
    v["pct_y"] = base["pct_chg"].astype(float) if shift else base.get("pct_1")
    v["pct_2"] = base.get("pct_1") if shift else base.get("pct_2")
    v["amount_yi"] = amount
    v["turnover"] = turnover
    v["turnover_f"] = base.get("turnover_rate_f")
    v["volume_ratio"] = base.get("volume_ratio")
    v["amplitude"] = amplitude
    ratio = (price / close).where(close > 0)
    v["circ_mv_yi"] = base.get("circ_mv_yi") * ratio
    v["total_mv_yi"] = base.get("total_mv_yi") * ratio
    v["pe_ttm"] = base.get("pe_ttm") * ratio
    v["pb"] = base.get("pb") * ratio
    v["ps_ttm"] = base.get("ps_ttm") * ratio
    v["dv_ttm"] = base.get("dv_ttm") / ratio
    for n in (3, 5, 10, 20, 50, 60, 120, 250):
        off = n - shift
        ref = close if off == 0 else base.get(f"c_{off}")
        if ref is None:
            v[f"ret_{n}"] = np.nan
            continue
        ref = ref.astype(float)
        v[f"ret_{n}"] = ((price / ref) - 1).where(ref > 0) * 100
    for n in (50, 120, 250):
        v[f"rps_{n}"] = v[f"ret_{n}"].rank(pct=True) * 100
    v["limit_status"] = limit_status
    v["limit_times"] = limit_times
    v["open_times"] = base.get("open_times") if not shift else np.nan
    v["zt_10"] = base.get("zt_10")
    v["zt_20"] = base.get("zt_20")
    v["one_word"] = pd.Series(one_word).fillna(0).astype(int).values
    if shift:
        v["first_time"] = ""

    sigs = _load_site_signals()
    bares = [_bare(c) for c in v["code"].tolist()]
    v["rps_new_today"] = [1 if b in sigs["rps_new"] else 0 for b in bares]
    v["is_breakout"] = [1 if b in sigs["breakout"] else 0 for b in bares]
    v["in_strategy_pool"] = [1 if b in sigs["pools"] else 0 for b in bares]
    v["abnormal_alert"] = [sigs["abnormal"].get(b, "") for b in bares]
    sig_tags: list[str] = []
    for b in bares:
        tags: list[str] = []
        if b in sigs["abnormal"]:
            tags.append(f"异动:{sigs['abnormal'][b]}")
        if b in sigs["breakout"]:
            tags.append("新高突破")
        if b in sigs["rps_new"]:
            tags.append("新进RPS")
        if b in sigs["pools"]:
            tags.extend(sigs["pools"][b][:2])
        sig_tags.append("|".join(tags))
    v["signal_tags"] = sig_tags

    concept_idx: dict[str, np.ndarray] = {}
    tmp: dict[str, list[int]] = {}
    for i, s in enumerate(v["concepts"].tolist()):
        if s:
            for c in s.split("|"):
                tmp.setdefault(c, []).append(i)
    for c, rows in tmp.items():
        concept_idx[c] = np.asarray(rows, dtype=np.int32)

    info = {
        "mode": mode,
        "data_date": anchor,
        "live_date": live_td if mode != "close" else "",
        "quote_time": str(snap.get("quote_time") or "")[:19].replace("T", " ") if mode != "close" else "",
        "rows": int(len(v)),
        "degraded": meta.get("degraded") or [],
    }
    return v, info, concept_idx


def get_view() -> tuple[pd.DataFrame, dict, dict]:
    with _lock:
        base = _load_base()
        if base is None:
            raise ScreenerError("选股数据尚未生成，请稍后再试。", status=503)
        meta = load_json(META, {}) or {}
        snap = _live_snapshot()
        ver = (_base["rev"], meta.get("generated_at"), snap.get("collected_at"), snap.get("trade_date"), _signal_rev())
        if _view["ver"] != ver:
            df, info, cidx = _build_view(base, meta, snap)
            _view.update(ver=ver, df=df, info=info, concept_idx=cidx)
        return _view["df"], _view["info"], _view["concept_idx"]


def get_meta(tier: str) -> dict[str, Any]:
    meta = load_json(META, {}) or {}
    try:
        _, info, _ = get_view()
    except ScreenerError:
        info = {"mode": "", "data_date": meta.get("date", ""), "rows": 0}
    enums = {
        "market": meta.get("markets") or [],
        "area": meta.get("areas") or [],
        "limit_status": ENUM_STATIC["limit_status"],
        "abnormal_alert": ENUM_STATIC["abnormal_alert"],
    }
    return {
        "ok": True,
        "tier": tier,
        "limits": {"free": FREE_LIMITS, "vip": VIP_LIMITS},
        "fields": list(FIELDS.values()),
        "display_extra": DISPLAY_EXTRA,
        "default_columns": DEFAULT_COLUMNS,
        "enums": enums,
        "sw_tree": meta.get("sw_tree") or {},
        "concepts": meta.get("concepts") or [],
        "info": info,
        "generated_at": meta.get("generated_at", ""),
    }


def _num(v: Any) -> float | None:
    if v is None or v == "":
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        raise ScreenerError("数值条件格式不正确")
    return f if math.isfinite(f) else None


def _filter(body: dict, tier: str) -> tuple[pd.DataFrame, dict, str, bool]:
    limits = VIP_LIMITS if tier == "vip" else FREE_LIMITS
    df, info, cidx = get_view()
    conds = body.get("conditions") or []
    if not isinstance(conds, list):
        raise ScreenerError("conditions 必须是列表")
    if len(conds) > limits["max_conditions"]:
        raise ScreenerError(
            f"免费版最多 {FREE_LIMITS['max_conditions']} 个条件，开通会员可不限条件数。" if tier != "vip" else "条件过多",
            status=403 if tier != "vip" else 400, vip_required=tier != "vip",
        )
    locked = sorted({str(c.get("field")) for c in conds if isinstance(c, dict)
                     and FIELDS.get(str(c.get("field")), {}).get("tier") == "vip"})
    if tier != "vip" and locked:
        labels = "、".join(FIELDS[k]["label"] for k in locked)
        raise ScreenerError(f"「{labels}」为会员专属筛选条件。", status=403, vip_required=True, locked_fields=locked)

    n = len(df)
    mask = np.ones(n, dtype=bool)
    ex = body.get("exclude") or {}
    if ex.get("st", True):
        mask &= df["is_st"].to_numpy() == 0
    if ex.get("bj"):
        mask &= df["market"].to_numpy() != "北交所"
    new_days = _num(ex.get("new_days"))
    if new_days:
        mask &= ~(df["list_days"].to_numpy(dtype=float) < new_days)
    q = str(body.get("q") or "").strip()[:20]
    if q:
        qq = q.upper()
        base_m = (df["code"].str.contains(qq, regex=False) | df["name"].str.contains(q, regex=False)).to_numpy()
        # Support pinyin initials & full pinyin (e.g. 'kly', 'kailaiying', 'gzmt')
        if q.isascii() and not q.isdigit():
            try:
                from api import store as _store
                py_codes = {
                    _bare(r.get("code"))
                    for r in _store.search_universe(q, limit=60)
                    if r.get("kind") in ("stock", "etf") and r.get("code")
                }
                if py_codes:
                    base_m = base_m | df["code"].map(_bare).isin(py_codes).to_numpy()
            except Exception:
                pass
        mask &= base_m

    if body.get("watchlist_only"):
        wl_raw = body.get("watchlist_codes") or []
        wl_set = {_bare(c) for c in wl_raw if _bare(c)}
        if wl_set:
            mask &= df["code"].map(_bare).isin(wl_set).to_numpy()
        else:
            mask[:] = False

    for c in conds:
        if not isinstance(c, dict):
            raise ScreenerError("条件格式不正确")
        key = str(c.get("field") or "")
        f = FIELDS.get(key)
        if not f:
            raise ScreenerError(f"未知字段：{key}")
        val = c.get("value")
        if f["type"] == "num":
            lo, hi = (val if isinstance(val, (list, tuple)) and len(val) == 2 else (None, None))
            lo, hi = _num(lo), _num(hi)
            if lo is None and hi is None:
                continue
            col = df[key].to_numpy(dtype=float)
            m = ~np.isnan(col)
            if lo is not None:
                m &= col >= lo
            if hi is not None:
                m &= col <= hi
            mask &= m
        elif f["type"] == "enum":
            vals = [str(x) for x in (val if isinstance(val, list) else [val]) if str(x or "").strip()][:200]
            if vals:
                mask &= df[key].isin(vals).to_numpy()
        elif f["type"] == "bool":
            want = 1 if val in (True, 1, "1", "true", "yes") else 0
            mask &= df[key].to_numpy() == want
        elif f["type"] == "multi":
            vals = [str(x) for x in (val if isinstance(val, list) else [val]) if str(x or "").strip()][:20]
            if not vals:
                continue
            if len(vals) > 1 and not limits["multi_concept"]:
                raise ScreenerError("多概念叠加为会员专属功能，免费版可选 1 个概念。", status=403, vip_required=True)
            mode = "all" if str(c.get("mode") or "any") == "all" else "any"
            sets = [cidx.get(x, np.empty(0, dtype=np.int32)) for x in vals]
            m = np.zeros(n, dtype=bool)
            if mode == "any":
                for s in sets:
                    m[s] = True
            else:
                m[:] = True
                for s in sets:
                    mm = np.zeros(n, dtype=bool)
                    mm[s] = True
                    m &= mm
            mask &= m

    sub = df.loc[mask]
    sort = body.get("sort") or {}
    skey = str(sort.get("field") or "pct")
    if skey not in SORTABLE:
        skey = "pct"
    asc = str(sort.get("dir") or "desc") == "asc"
    sub = sub.sort_values(skey, ascending=asc, na_position="last", kind="mergesort")
    return sub, info, skey, asc


def run_query(body: dict, tier: str) -> dict[str, Any]:
    limits = VIP_LIMITS if tier == "vip" else FREE_LIMITS
    sub, info, skey, asc = _filter(body, tier)
    total = int(len(sub))
    capped = min(total, limits["max_rows"])
    page_size = max(10, min(int(_num(body.get("page_size")) or limits["page_size"]), limits["page_size"]))
    page = max(1, int(_num(body.get("page")) or 1))
    pages = max(1, math.ceil(capped / page_size))
    page = min(page, pages)
    start = (page - 1) * page_size
    rows_df = sub.iloc[start: min(start + page_size, capped)]

    return {
        "ok": True,
        "tier": tier,
        "total": total,
        "visible_total": capped,
        "limited": total > capped,
        "page": page,
        "pages": pages,
        "page_size": page_size,
        "sort": {"field": skey, "dir": "asc" if asc else "desc"},
        "rows": _serialize(rows_df),
        "info": info,
    }


_OUT_COLS = ["code", "name"] + [k for k in FIELDS] + ["first_time", "signal_tags"]


def _serialize(rows_df: pd.DataFrame) -> list[dict[str, Any]]:
    out = []
    cols = [c for c in _OUT_COLS if c in rows_df.columns]
    for rec in rows_df[cols].to_dict("records"):
        r: dict[str, Any] = {}
        for k, val in rec.items():
            f = FIELDS.get(k)
            if f and f["type"] == "num":
                r[k] = round_num(val, f["digits"] if f["digits"] is not None else 2)
                if f["digits"] == 0 and r[k] is not None:
                    r[k] = int(r[k])
            elif k in ("concepts", "signal_tags"):
                r[k] = [x for x in str(val or "").split("|") if x]
            elif f and f["type"] == "bool":
                r[k] = bool(val) if val == val else False
            else:
                r[k] = "" if val is None or (isinstance(val, float) and math.isnan(val)) else val
        out.append(r)
    return out


def sanitize_presets(raw: Any, max_count: int) -> list[dict[str, Any]]:
    """校验并清洗用户保存的选股方案列表。"""
    if not isinstance(raw, list):
        return []
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()[:MAX_PRESET_NAME]
        if not name or name in seen:
            continue
        conds_in = item.get("conds") if isinstance(item.get("conds"), list) else []
        clean_conds: list[dict[str, Any]] = []
        for c in conds_in[:30]:
            if not isinstance(c, dict):
                continue
            fk = str(c.get("field") or "")
            if fk not in FIELDS:
                continue
            entry: dict[str, Any] = {"field": fk, "value": c.get("value")}
            if c.get("mode") in ("any", "all"):
                entry["mode"] = c["mode"]
            clean_conds.append(entry)
        ex_in = item.get("exclude") if isinstance(item.get("exclude"), dict) else {}
        clean_ex = {
            "st": bool(ex_in.get("st", True)),
            "bj": bool(ex_in.get("bj", False)),
            "new_days": int(ex_in.get("new_days") or 0) if str(ex_in.get("new_days") or "0").isdigit() else 0,
        }
        sort_in = item.get("sort") if isinstance(item.get("sort"), dict) else {}
        sfield = str(sort_in.get("field") or "pct")
        if sfield not in SORTABLE:
            sfield = "pct"
        sdir = "asc" if sort_in.get("dir") == "asc" else "desc"
        cols_in = item.get("cols") if isinstance(item.get("cols"), list) else []
        clean_cols = [str(c) for c in cols_in if str(c) in FIELDS][:25]
        seen.add(name)
        out.append({
            "name": name,
            "conds": clean_conds,
            "exclude": clean_ex,
            "sort": {"field": sfield, "dir": sdir},
            "cols": clean_cols,
            "updated_at": str(item.get("updated_at") or "")[:24],
        })
        if len(out) >= max_count:
            break
    return out


def export_csv(body: dict) -> str:
    sub, _, _, _ = _filter(body or {}, "vip")
    rows = _serialize(sub.iloc[:EXPORT_MAX])
    cols = ["code", "name"] + [k for k in FIELDS if k not in ("is_margin", "one_word")]
    buf = io.StringIO()
    buf.write("\ufeff")
    w = csv.writer(buf)
    w.writerow([DISPLAY_EXTRA.get(c) or FIELDS[c]["label"] for c in cols])
    for r in rows[:EXPORT_MAX]:
        w.writerow(["|".join(r.get(c) or []) if c == "concepts" else ("" if r.get(c) is None else r.get(c)) for c in cols])
    return buf.getvalue()
