"""Thread-safe mtime-cached artifact store, stock search index, and cross-pool hit index."""
from __future__ import annotations

from collections import OrderedDict
import json
import math
import os
from pathlib import Path
import threading
import time
from typing import Any

import pandas as pd

from api import fast_json
from decision_workbench import symbol_id as _symbol_id

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "data"

_lock = threading.Lock()
_key_locks: dict[str, threading.Lock] = {}
_csv_cache: OrderedDict[str, tuple[tuple[int, int], pd.DataFrame]] = OrderedDict()
_json_cache: OrderedDict[str, tuple[tuple[int, int], Any]] = OrderedDict()
_text_cache: OrderedDict[str, tuple[tuple[int, int], str]] = OrderedDict()
_index_cache: dict[str, Any] = {"rev": None, "rev_ts": 0.0, "stocks": [], "hits": {}, "search_idx": None, "featured": []}
_search_query_cache: OrderedDict[tuple, list[dict]] = OrderedDict()
_sector_search_cache: dict[str, Any] = {"ts": 0.0, "items": []}


def _singleflight_lock(key: str) -> threading.Lock:
    global _key_locks
    with _lock:
        lk = _key_locks.get(key)
        if lk is None:
            if len(_key_locks) > 512:
                _key_locks = {k: v for k, v in _key_locks.items() if v.locked()}
            lk = threading.Lock()
            _key_locks[key] = lk
        return lk


def sanitize(obj: Any) -> Any:
    """Recursively convert NaN/Inf/numpy scalars into strict RFC 8259 JSON values."""
    if obj is None or isinstance(obj, (bool, str, int)):
        return obj
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if hasattr(obj, "item") and callable(obj.item):
        try:
            return sanitize(obj.item())
        except Exception:
            return None
    if isinstance(obj, dict):
        return {str(k): sanitize(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [sanitize(v) for v in obj]
    if pd.isna(obj):
        return None
    return str(obj)


def round_num(val: Any, digits: int = 2) -> float | None:
    if val is None or isinstance(val, bool):
        return None
    try:
        f = float(val)
        return round(f, digits) if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


def _resolve(rel_path: str) -> tuple[Path, tuple[int, int] | None]:
    path = Path(rel_path) if os.path.isabs(rel_path) else ROOT / rel_path
    try:
        st = path.stat()
        return path, (st.st_mtime_ns, st.st_size)
    except OSError:
        return path, None


def load_csv(rel_path: str) -> pd.DataFrame:
    path, rev = _resolve(rel_path)
    if rev is None:
        return pd.DataFrame()
    key = str(path)
    with _lock:
        hit = _csv_cache.get(key)
        if hit and hit[0] == rev:
            _csv_cache.move_to_end(key)
            return hit[1]
    with _singleflight_lock(f"csv:{key}"):
        with _lock:
            hit = _csv_cache.get(key)
            if hit and hit[0] == rev:
                _csv_cache.move_to_end(key)
                return hit[1]
        try:
            df = pd.read_csv(path, dtype={"ts_code": str, "code": str})
        except (OSError, ValueError, pd.errors.ParserError):
            return pd.DataFrame()
        with _lock:
            _csv_cache[key] = (rev, df)
            _csv_cache.move_to_end(key)
            while len(_csv_cache) > 96:
                _csv_cache.popitem(last=False)
        return df


def load_json(rel_path: str, default: Any = None) -> Any:
    path, rev = _resolve(rel_path)
    if rev is None:
        return {} if default is None else default
    key = str(path)
    with _lock:
        hit = _json_cache.get(key)
        if hit and hit[0] == rev:
            _json_cache.move_to_end(key)
            return hit[1]
    with _singleflight_lock(f"json:{key}"):
        with _lock:
            hit = _json_cache.get(key)
            if hit and hit[0] == rev:
                _json_cache.move_to_end(key)
                return hit[1]
        try:
            data = fast_json.loads(path.read_bytes())
        except (OSError, ValueError):
            return {} if default is None else default
        with _lock:
            _json_cache[key] = (rev, data)
            _json_cache.move_to_end(key)
            while len(_json_cache) > 128:
                _json_cache.popitem(last=False)
        return data


def load_text(rel_path: str) -> str:
    path, rev = _resolve(rel_path)
    if rev is None:
        return ""
    key = str(path)
    with _lock:
        hit = _text_cache.get(key)
        if hit and hit[0] == rev:
            _text_cache.move_to_end(key)
            return hit[1]
    with _singleflight_lock(f"txt:{key}"):
        with _lock:
            hit = _text_cache.get(key)
            if hit and hit[0] == rev:
                _text_cache.move_to_end(key)
                return hit[1]
        try:
            txt = path.read_text(encoding="utf-8")
        except OSError:
            return ""
        with _lock:
            _text_cache[key] = (rev, txt)
            _text_cache.move_to_end(key)
            while len(_text_cache) > 96:
                _text_cache.popitem(last=False)
        return txt


def norm_symbol(raw: Any) -> str:
    """Normalize 6-digit / SH / SZ / BJ symbols to 000001.SZ format."""
    return _symbol_id(raw, equity=True) or str(raw or "").strip().upper()


CORE_MARKET_INDICES: tuple[dict[str, Any], ...] = (
    {"code": "000001.SH", "name": "上证指数", "industry": "宽基指数", "aliases": ("szzs", "shzs", "hz", "上证综指", "沪指", "大盘", "大盘指数", "上证大盘", "上证")},
    {"code": "399001.SZ", "name": "深证成指", "industry": "宽基指数", "aliases": ("szcz", "sz", "深成指", "深圳成指", "深圳成分指数", "深证成分指数", "深圳指数", "深指")},
    {"code": "399006.SZ", "name": "创业板指", "industry": "宽基指数", "aliases": ("cybz", "cyb", "cz", "创业板", "创业板指数", "创指")},
    {"code": "000688.SH", "name": "科创50", "industry": "宽基指数", "aliases": ("kc50", "科创板50", "科创50指数", "科创板50指数")},
    {"code": "000698.SH", "name": "科创100", "industry": "宽基指数", "aliases": ("kc100", "科创100指数", "科创板100")},
    {"code": "000680.SH", "name": "科创综指", "industry": "宽基指数", "aliases": ("kczz", "科创板综指", "科创综合指数")},
    {"code": "899050.BJ", "name": "北证50", "industry": "宽基指数", "aliases": ("bz50", "北证50指数", "北交所50", "北50")},
    {"code": "000016.SH", "name": "上证50", "industry": "宽基指数", "aliases": ("sz50", "上证50指数")},
    {"code": "000300.SH", "name": "沪深300", "industry": "宽基指数", "aliases": ("hs300", "沪深300指数", "300指数")},
    {"code": "000905.SH", "name": "中证500", "industry": "宽基指数", "aliases": ("zz500", "中证500指数", "500指数")},
    {"code": "000852.SH", "name": "中证1000", "industry": "宽基指数", "aliases": ("zz1000", "中证1000指数", "1000指数")},
    {"code": "000510.SH", "name": "中证A500", "industry": "宽基指数", "aliases": ("zza500", "a500", "中证a500指数", "a500指数")},
    {"code": "399303.SZ", "name": "国证2000", "industry": "宽基指数", "aliases": ("gz2000", "zz2000", "中证2000", "中证2000指数", "国证2000指数", "2000指数")},
    {"code": "000906.SH", "name": "中证800", "industry": "宽基指数", "aliases": ("zz800", "中证800指数")},
    {"code": "000985.SH", "name": "中证全指", "industry": "宽基指数", "aliases": ("zzqz", "中证全指指数")},
    {"code": "399330.SZ", "name": "深证100", "industry": "宽基指数", "aliases": ("sz100", "深圳100", "深证100指数", "深圳100指数")},
    {"code": "399005.SZ", "name": "中小100", "industry": "宽基指数", "aliases": ("zx100", "中小板指", "中小板指数", "中小100指数")},
    {"code": "399673.SZ", "name": "创业板50", "industry": "宽基指数", "aliases": ("cyb50", "创50", "创业50", "创业板50指数")},
    {"code": "000922.SH", "name": "中证红利", "industry": "策略指数", "aliases": ("zzhl", "中证红利指数")},
    {"code": "000015.SH", "name": "红利指数", "industry": "策略指数", "aliases": ("hlzs", "上证红利", "上证红利指数")},
)

# Fallback core retail ETFs in case data/etf_universe.csv is absent in minimal environments
CORE_FALLBACK_ETFS: tuple[tuple[str, str], ...] = (
    ("510300.SH", "沪深300ETF华泰柏瑞"),
    ("510050.SH", "上证50ETF"),
    ("510500.SH", "中证500ETF"),
    ("512100.SH", "中证1000ETF南方"),
    ("159845.SZ", "中证1000ETF华夏"),
    ("560010.SH", "中证1000ETF广发"),
    ("159629.SZ", "中证1000ETF富国"),
    ("588000.SH", "科创50ETF"),
    ("588080.SH", "科创板50ETF"),
    ("159915.SZ", "创业板ETF"),
    ("159949.SZ", "创业板50ETF"),
    ("512050.SH", "A500ETF基金"),
    ("159338.SZ", "中证A500ETF"),
    ("563300.SH", "中证2000ETF"),
    ("159531.SZ", "中证2000ETF南方"),
    ("510880.SH", "红利ETF"),
    ("512890.SH", "红利低波ETF"),
    ("518880.SH", "黄金ETF"),
    ("513100.SH", "纳指ETF"),
    ("513500.SH", "标普500ETF"),
    ("513180.SH", "恒生科技指数ETF"),
    ("513130.SH", "恒生科技ETF"),
    ("512480.SH", "半导体ETF"),
    ("512880.SH", "证券ETF"),
    ("512010.SH", "医药ETF"),
)


def _index_revision() -> tuple:
    paths = (
        "data/market_snapshot.csv",
        "data/strong_stocks.csv",
        "data/breakout_stocks.csv",
        "data/etf_universe.csv",
        "data/strong_etfs.csv",
        "data/index_history.csv",
        "data/convertible/basic.json",
        "data/convertible/bond_daily.csv",
        "data/convertible.json",
        "data/limit_ladder.json",
        "data/limit_themes.json",
        "data/evening_plan/latest.json",
        "data/speculation/abnormal_windows.json",
    )
    return tuple(_resolve(p)[1] for p in paths)


def _build_indexes() -> tuple[list[dict], dict[str, dict]]:
    from stock_search import name_aliases
    from ladder_themes import attribution_for

    by_code: dict[str, dict] = {}
    hits: dict[str, dict] = {}

    def ensure_hit(code: str) -> dict:
        return hits.setdefault(code, {
            "badges": [],
            "themes": [],
            "reasons": [],
            "limit_times": None,
            "rps50": None,
            "breakout_level": None,
            "pools": [],
        })

    def upsert(code: str, name: str = "", industry: str = "", kind: str = "stock",
               close: float | None = None, pct_chg: float | None = None,
               amount: float | None = None, date: str = "",
               aliases: tuple[str, ...] = ()):
        code = norm_symbol(code)
        if not code:
            return
        cur = by_code.get(code)
        alias_set = tuple(a.casefold() for a in aliases if a)
        if not cur:
            initials, spelling = name_aliases(name or code)
            cur = {
                "code": code,
                "short": code.split(".")[0],
                "name": name or code,
                "industry": industry or "",
                "kind": kind,
                "close": round_num(close, 3 if kind == "etf" else 2),
                "pct_chg": round_num(pct_chg, 2),
                "amount": round_num(amount, 2),
                "date": str(date or ""),
                "initials": initials,
                "spelling": spelling,
                "aliases": alias_set,
            }
            by_code[code] = cur
        else:
            if name and (not cur["name"] or cur["name"] == cur["code"]):
                cur["name"] = name
                cur["initials"], cur["spelling"] = name_aliases(name)
            if industry and not cur["industry"]:
                cur["industry"] = industry
            if close is not None and cur["close"] is None:
                cur["close"] = round_num(close, 3 if cur["kind"] == "etf" else 2)
            if pct_chg is not None and cur["pct_chg"] is None:
                cur["pct_chg"] = round_num(pct_chg, 2)
            if amount is not None and cur["amount"] is None:
                cur["amount"] = round_num(amount, 2)
            if alias_set:
                cur["aliases"] = tuple(dict.fromkeys((*cur.get("aliases", ()), *alias_set)))

    # 0. Core broad-market & strategy indices (e.g. 上证指数 / 沪深300 / 中证1000 / 创业板指 / 科创50)
    idx_close_map: dict[str, tuple[float | None, str]] = {}
    idx_hist = load_csv("data/index_history.csv")
    if not idx_hist.empty:
        try:
            last_idx = idx_hist.iloc[-1]
            idx_dt = str(last_idx.get("date", "") or "")
            if "zz1000" in idx_hist.columns:
                idx_close_map["000852.SH"] = (round_num(last_idx.get("zz1000"), 2), idx_dt)
            if "zz500" in idx_hist.columns:
                idx_close_map["000905.SH"] = (round_num(last_idx.get("zz500"), 2), idx_dt)
        except Exception:
            pass
    for idx_meta in CORE_MARKET_INDICES:
        ic = idx_meta["code"]
        ic_close, ic_dt = idx_close_map.get(ic, (None, ""))
        upsert(
            code=ic,
            name=idx_meta["name"],
            industry=idx_meta.get("industry", "宽基指数"),
            kind="index",
            close=ic_close,
            date=ic_dt,
            aliases=idx_meta.get("aliases", ()),
        )

    # 1. Base universe from market_snapshot.csv
    snap = load_csv("data/market_snapshot.csv")
    if not snap.empty:
        for row in snap.itertuples(index=False):
            code = getattr(row, "ts_code", "")
            upsert(
                code=code,
                name=str(getattr(row, "name", "") or ""),
                industry=str(getattr(row, "industry", "") or ""),
                kind="stock",
                close=getattr(row, "close", None),
                amount=getattr(row, "amount", None),
                date=str(getattr(row, "date", "") or ""),
            )

    # 2a. Full exchange ETF universe + core retail ETF fallback
    etf_uni = load_csv("data/etf_universe.csv")
    if not etf_uni.empty:
        for row in etf_uni.itertuples(index=False):
            code = norm_symbol(getattr(row, "ts_code", ""))
            name = str(getattr(row, "name", "") or "")
            if not code or not name:
                continue
            upsert(
                code=code,
                name=name,
                industry="ETF",
                kind="etf",
                close=getattr(row, "close", None),
                pct_chg=getattr(row, "pct_chg", None),
                amount=getattr(row, "amount", None),
                date=str(getattr(row, "update_date", "") or ""),
            )
    for etf_code, etf_name in CORE_FALLBACK_ETFS:
        if etf_code not in by_code:
            upsert(code=etf_code, name=etf_name, industry="ETF", kind="etf")

    # 2b. Strong ETFs (adds RPS badges on top of full ETF universe)
    etfs = load_csv("data/strong_etfs.csv")
    if not etfs.empty:
        for row in etfs.itertuples(index=False):
            code = norm_symbol(getattr(row, "ts_code", ""))
            name = str(getattr(row, "name", "") or "")
            upsert(code=code, name=name, industry="ETF", kind="etf",
                   close=getattr(row, "price_now", None),
                   date=str(getattr(row, "更新日期", "") or ""))
            h = ensure_hit(code)
            rps50 = round_num(getattr(row, "RPS_50", None), 1)
            h["rps50"] = rps50
            h["badges"].append({"label": f"强势ETF RPS {rps50}" if rps50 else "强势ETF", "tone": "trend"})

    # 2c. Full listed convertible bonds (data/convertible/basic.json + bond_daily.csv + convertible.json)
    cb_basic = load_json("data/convertible/basic.json", {})
    cb_rows = cb_basic.get("rows") if isinstance(cb_basic, dict) else []
    if isinstance(cb_rows, list) and cb_rows:
        bond_latest: dict[str, dict[str, Any]] = {}
        bd = load_csv("data/convertible/bond_daily.csv")
        if not bd.empty and "ts_code" in bd.columns:
            try:
                if "date" in bd.columns:
                    bd_sorted = bd.sort_values("date")
                    bd_last = bd_sorted.drop_duplicates(subset=["ts_code"], keep="last")
                else:
                    bd_last = bd.drop_duplicates(subset=["ts_code"], keep="last")
                for brow in bd_last.itertuples(index=False):
                    bc = norm_symbol(getattr(brow, "ts_code", ""))
                    if bc:
                        bond_latest[bc] = {
                            "close": getattr(brow, "close", None),
                            "pct_chg": getattr(brow, "pct_chg", None),
                            "amount": getattr(brow, "amount", None),
                            "date": str(getattr(brow, "date", "") or ""),
                        }
            except Exception:
                pass

        cb_snap = load_json("data/convertible.json", {})
        cb_badges: dict[str, list[dict[str, str]]] = {}
        class_labels = {
            "double_low": ("双低转债", "signal"),
            "active": ("活跃转债", "hot"),
            "strong": ("强势转债", "trend"),
        }
        for ckey, bucket in (cb_snap.get("classes") or {}).items():
            b_rows = bucket.get("rows") if isinstance(bucket, dict) else bucket
            lbl, tone = class_labels.get(ckey, ("", "neutral"))
            if not lbl or not isinstance(b_rows, list):
                continue
            for item in b_rows:
                bc = norm_symbol(item.get("bond_code") or item.get("code") or "")
                if bc:
                    cb_badges.setdefault(bc, []).append({"label": lbl, "tone": tone})

        for row in cb_rows:
            if not isinstance(row, dict):
                continue
            if str(row.get("delist_date") or "").strip():
                continue
            code = norm_symbol(row.get("ts_code") or "")
            name = str(row.get("bond_short_name") or "").strip()
            if not code or not name:
                continue
            stk_name = str(row.get("stk_short_name") or "").strip()
            stk_code = norm_symbol(row.get("stk_code") or "")
            lat = bond_latest.get(code) or {}
            ind_label = f"可转债 · {stk_name}" if stk_name else "可转债"
            aliases = (stk_code.split(".")[0],) if stk_code else ()
            upsert(
                code=code,
                name=name,
                industry=ind_label,
                kind="bond",
                close=lat.get("close"),
                pct_chg=lat.get("pct_chg"),
                amount=lat.get("amount"),
                date=lat.get("date", ""),
                aliases=aliases,
            )
            if code in cb_badges:
                h = ensure_hit(code)
                h["badges"].extend(cb_badges[code])

    # 3. RPS strong stocks
    strong = load_csv("data/strong_stocks.csv")
    if not strong.empty:
        for row in strong.itertuples(index=False):
            code = norm_symbol(getattr(row, "ts_code", ""))
            name = str(getattr(row, "name", "") or "")
            ind = str(getattr(row, "细分行业", "") or "")
            upsert(code=code, name=name, industry=ind, kind="stock",
                   close=getattr(row, "price_now", None),
                   date=str(getattr(row, "更新日期", "") or ""))
            h = ensure_hit(code)
            rps50 = round_num(getattr(row, "RPS_50", None), 1)
            h["rps50"] = rps50
            h["badges"].append({"label": f"RPS50 {rps50}" if rps50 else "RPS强势", "tone": "trend"})

    # 4. Breakout stocks
    brk = load_csv("data/breakout_stocks.csv")
    if not brk.empty:
        for row in brk.itertuples(index=False):
            code = norm_symbol(getattr(row, "ts_code", ""))
            name = str(getattr(row, "name", "") or "")
            ind = str(getattr(row, "industry", "") or "")
            level = str(getattr(row, "level", "") or "").replace("🔥", "").strip()
            upsert(code=code, name=name, industry=ind, kind="stock",
                   close=getattr(row, "close", None),
                   pct_chg=getattr(row, "pct_chg", None),
                   date=str(getattr(row, "update_date", "") or ""))
            h = ensure_hit(code)
            h["breakout_level"] = level
            h["badges"].append({"label": level or "阶段新高突破", "tone": "trend"})

    # 5. Limit-up ladder & themes
    ladder = load_json("data/limit_ladder.json", {})
    themes_payload = load_json("data/limit_themes.json", {})
    ladder_date = str(ladder.get("date", "")).replace("-", "")
    for st_row in ladder.get("stocks") or []:
        code = norm_symbol(st_row.get("code", ""))
        name = str(st_row.get("name", "") or "")
        ind = str(st_row.get("industry", "") or "")
        lt = st_row.get("limit_times")
        upsert(code=code, name=name, industry=ind, kind="stock", date=ladder_date)
        h = ensure_hit(code)
        h["limit_times"] = lt
        h["badges"].append({"label": f"{lt}连板" if lt and int(lt) >= 2 else "涨停首板", "tone": "hot"})
        attr = attribution_for(code, ladder_date, themes_payload)
        if attr:
            if attr.get("theme"):
                h["themes"].append(attr["theme"])
            if attr.get("reason"):
                h["reasons"].append(attr["reason"])
        elif st_row.get("reason"):
            h["reasons"].append(str(st_row["reason"]))

    # 6. Evening plan 6 pools
    evening = load_json("data/evening_plan/latest.json", {})
    for pool_key, pool in (evening.get("pools") or {}).items():
        title = str(pool.get("title") or pool_key)
        for item in pool.get("items") or []:
            code = norm_symbol(item.get("code") or item.get("ts_code") or "")
            if not code:
                continue
            upsert(code=code, name=str(item.get("name", "") or ""),
                   industry=str(item.get("industry", "") or ""),
                   close=item.get("close"), pct_chg=item.get("pct_chg"))
            h = ensure_hit(code)
            if title not in h["pools"]:
                h["pools"].append(title)
                h["badges"].append({"label": title, "tone": "signal"})

    # Deduplicate badges
    for h in hits.values():
        seen = set()
        dedup = []
        for b in h["badges"]:
            key = b["label"]
            if key not in seen:
                seen.add(key)
                dedup.append(b)
        h["badges"] = dedup

    stocks = list(by_code.values())
    return stocks, hits


def _build_search_index(stocks: list[dict], hits: dict[str, dict]) -> tuple[dict[str, Any], list[dict]]:
    """Build pre-normalized tuples + 1-gram/2-gram inverted index for <0.2ms exact-equivalent search."""
    entries: list[tuple] = []
    gram1: dict[str, set[int]] = {}
    gram2: dict[str, set[int]] = {}

    def _index_text(idx: int, txt: str) -> None:
        if not txt:
            return
        L = len(txt)
        for i in range(L):
            ch = txt[i]
            s1 = gram1.get(ch)
            if s1 is None:
                gram1[ch] = {idx}
            else:
                s1.add(idx)
            if i + 1 < L:
                bg = txt[i:i + 2]
                s2 = gram2.get(bg)
                if s2 is None:
                    gram2[bg] = {idx}
                else:
                    s2.add(idx)

    for i, s in enumerate(stocks):
        code_l = s["code"].casefold()
        short_l = s["short"].casefold()
        name_l = s["name"].casefold()
        init_l = s["initials"]
        spell_l = s["spelling"]
        ind_l = s["industry"].casefold()
        aliases = s.get("aliases") or ()
        has_hit = 0 if s["code"] in hits else 1
        kind_bonus = 0 if s["kind"] == "index" else (2 + has_hit)
        amt = float(s.get("amount") or 0.0)
        out_item = {
            "code": s["code"], "name": s["name"], "industry": s["industry"],
            "kind": s["kind"], "close": s["close"], "pct_chg": s["pct_chg"],
            "badges": hits.get(s["code"], {}).get("badges", [])[:3],
        }
        entries.append((code_l, short_l, name_l, init_l, spell_l, ind_l, aliases, kind_bonus, -amt, out_item))
        for field in (code_l, name_l, init_l, spell_l, ind_l):
            _index_text(i, field)
        for a in aliases:
            _index_text(i, a)

    featured_stocks = [s for s in stocks if s["code"] in hits]
    featured_stocks.sort(key=lambda s: (-(hits[s["code"]].get("limit_times") or 0),
                                        -(hits[s["code"]].get("rps50") or 0),
                                        s["code"]))
    featured = [
        {
            "code": s["code"], "name": s["name"], "industry": s["industry"],
            "kind": s["kind"], "close": s["close"], "pct_chg": s["pct_chg"],
            "badges": hits.get(s["code"], {}).get("badges", [])[:2],
        }
        for s in featured_stocks[:40]
    ]
    return {"entries": entries, "gram1": gram1, "gram2": gram2}, featured


def get_indexes() -> tuple[list[dict], dict[str, dict]]:
    now = time.monotonic()
    with _lock:
        if _index_cache["stocks"] and (now - _index_cache["rev_ts"]) < 0.5:
            return _index_cache["stocks"], _index_cache["hits"]
    rev = _index_revision()
    with _lock:
        if _index_cache["rev"] == rev and _index_cache["stocks"]:
            _index_cache["rev_ts"] = now
            return _index_cache["stocks"], _index_cache["hits"]
    with _singleflight_lock("store:indexes"):
        with _lock:
            if _index_cache["rev"] == rev and _index_cache["stocks"]:
                _index_cache["rev_ts"] = time.monotonic()
                return _index_cache["stocks"], _index_cache["hits"]
        stocks, hits = _build_indexes()
        s_idx, featured = _build_search_index(stocks, hits)
        with _lock:
            _index_cache["rev"] = rev
            _index_cache["rev_ts"] = time.monotonic()
            _index_cache["stocks"] = stocks
            _index_cache["hits"] = hits
            _index_cache["search_idx"] = s_idx
            _index_cache["featured"] = featured
    return stocks, hits


def _get_searchable_sectors() -> list[dict]:
    """Build pinyin-searchable index of 124 SW L2 industries + ~450 Eastmoney DC concepts (cached 60s)."""
    from stock_search import name_aliases
    now = time.monotonic()
    with _lock:
        if _sector_search_cache["items"] and now - _sector_search_cache["ts"] < 60.0:
            return _sector_search_cache["items"]

    items: list[dict] = []
    seen: set[str] = set()

    # 1. 124 SW L2 industries from industry_signal/signal.json
    ind_sig = load_json("data/industry_signal/signal.json", {})
    thresholds = ind_sig.get("thresholds") or {"mv_pct_max": 30.0, "amt_pct_min": 80.0}
    mv_max = float(thresholds.get("mv_pct_max", 30.0))
    amt_min = float(thresholds.get("amt_pct_min", 80.0))
    for r in ind_sig.get("rows") or ind_sig.get("industries") or []:
        code = str(r.get("code") or "").strip().upper()
        name = str(r.get("name") or "").strip()
        if not code or not name or code in seen:
            continue
        seen.add(code)
        l1 = str(r.get("l1_name") or "").strip()
        mv_p = round_num(r.get("mv_pct"), 1)
        amt_p = round_num(r.get("amt_pct"), 1)
        pct = round_num(r.get("pct_chg"), 2)
        is_hit = bool(mv_p is not None and amt_p is not None and mv_p < mv_max and amt_p > amt_min)
        badges = []
        if is_hit:
            badges.append({"label": "低位高热命中", "tone": "signal"})
        elif mv_p is not None and amt_p is not None:
            badges.append({"label": f"市值{mv_p:.0f}% · 热度{amt_p:.0f}%", "tone": "neutral"})
        # Strip Roman numeral suffix for cleaner pinyin matching (e.g. 其他电子Ⅱ -> qtdz)
        clean_name = name.replace("Ⅱ", "").replace("Ⅲ", "").strip()
        initials, spelling = name_aliases(clean_name)
        items.append({
            "code": code,
            "short": code.split(".")[0],
            "_code_l": code.casefold(),
            "_short_l": code.split(".")[0].casefold(),
            "_name_l": name.casefold(),
            "name": name,
            "industry": f"申万二级 · {l1}" if l1 else "申万二级行业",
            "kind": "industry",
            "close": None,
            "pct_chg": pct,
            "badges": badges,
            "initials": initials,
            "spelling": spelling,
            "priority": 0 if is_hit else 1,
        })

    # 2. Eastmoney concepts: 10d rotation Top10 + full DC directory cache (~450 concepts)
    rot = load_json("data/sector_rotation/analysis.json", {})
    rot_by_code: dict[str, dict] = {}
    for i, r in enumerate(rot.get("top") or []):
        c = str(r.get("code") or "").split(".")[0].upper()
        if c:
            rot_by_code[c] = {**r, "rank": int(r.get("rank") or i + 1)}

    def _add_concept(code: str, name: str, meta: dict | None = None):
        key = code or name
        if not name or key in seen:
            return
        seen.add(key)
        clean_name = name.replace("概念", "").strip() or name
        init_full, spell_full = name_aliases(name)
        init_clean, spell_clean = name_aliases(clean_name)
        badges = []
        pct = None
        prio = 2
        if meta:
            pct = round_num(meta.get("pct_chg"), 2)
            p10 = round_num(meta.get("pct_10d"), 1)
            badges.append({"label": f"近10日轮动 #{meta['rank']}" + (f" ({p10:+.1f}%)" if p10 is not None else ""), "tone": "hot"})
            prio = 0
        items.append({
            "code": code or name,
            "short": (code or name).split(".")[0],
            "_code_l": (code or name).casefold(),
            "_short_l": (code or name).split(".")[0].casefold(),
            "_name_l": name.casefold(),
            "name": name,
            "industry": "东财概念板块",
            "kind": "concept",
            "close": None,
            "pct_chg": pct,
            "badges": badges,
            "initials": init_full,
            "initials_alt": init_clean,
            "spelling": spell_full + " " + spell_clean,
            "priority": prio,
        })

    for c, meta in rot_by_code.items():
        _add_concept(c, str(meta.get("name") or c), meta)

    base_cache = Path(os.environ.get("QP_CACHE_DIR") or (ROOT / "quantplay" / ".cache"))
    dc_dir_file = base_cache / "dc_members" / "_dc_index_dir.json"
    if dc_dir_file.exists():
        try:
            dc_data = json.loads(dc_dir_file.read_text(encoding="utf-8"))
            for row in dc_data.get("items") or []:
                c = str(row.get("code") or "").split(".")[0].upper()
                nm = str(row.get("name") or "").strip()
                if c and nm:
                    _add_concept(c, nm, rot_by_code.get(c))
        except Exception:
            pass

    with _lock:
        _sector_search_cache["ts"] = now
        _sector_search_cache["items"] = items
    return items


def search_universe(query: str, limit: int = 20) -> list[dict]:
    """Fast indexed local search over A-share stocks, ETFs, SW L2 industries, and Eastmoney concepts."""
    q = str(query or "").strip().casefold()
    stocks, hits = get_indexes()
    if not q:
        featured = _index_cache.get("featured") or []
        return [dict(it) for it in featured[:limit]]

    qkey = (_index_cache["rev"], q, limit)
    with _lock:
        qhit = _search_query_cache.get(qkey)
        if qhit is not None:
            _search_query_cache.move_to_end(qkey)
            return [dict(it) for it in qhit]

    # Build normalized query variants for common colloquial Chinese inputs
    # e.g. "深圳成指" -> "深证成指", "中证1000指数" -> "中证1000"
    q_variants: list[str] = [q]
    if "深圳" in q:
        q_variants.append(q.replace("深圳", "深证"))
    if q.endswith("指数") and len(q) > 2:
        stripped = q[:-2].strip()
        if stripped:
            q_variants.append(stripped)
            if "深圳" in stripped:
                q_variants.append(stripped.replace("深圳", "深证"))
    q_variants = list(dict.fromkeys(q_variants))

    scored: list[tuple[int, float, dict]] = []

    # 1. Match SW L2 industries & Eastmoney concepts (exact/prefix matches rise to top!)
    for sec in _get_searchable_sectors():
        code_l = sec.get("_code_l") or sec["code"].casefold()
        short_l = sec.get("_short_l") or sec["short"].casefold()
        name_l = sec.get("_name_l") or sec["name"].casefold()
        init_l = sec["initials"]
        init_alt = sec.get("initials_alt") or ""
        spell_l = sec["spelling"]

        rank = 99
        if short_l == q or code_l == q or name_l == q or init_l == q or (init_alt and init_alt == q):
            rank = 0
        elif short_l.startswith(q) or name_l.startswith(q) or init_l.startswith(q) or (init_alt and init_alt.startswith(q)):
            rank = 1
        elif q in name_l or q in code_l or q in init_l:
            rank = 2
        elif q in spell_l:
            rank = 3
        if rank < 99:
            kind_tie = 0 if sec["kind"] == "industry" else 1
            scored.append((rank * 10 + 1 + sec.get("priority", 1) + kind_tie, 0.0, {
                "code": sec["code"], "name": sec["name"], "industry": sec["industry"],
                "kind": sec["kind"], "close": None, "pct_chg": sec["pct_chg"],
                "badges": sec["badges"],
            }))

    # 2. Match broad indices, A-share stocks, full ETFs, and convertible bonds via 2-gram inverted index
    s_idx = _index_cache.get("search_idx")
    if s_idx is not None:
        entries = s_idx["entries"]
        gram1 = s_idx["gram1"]
        gram2 = s_idx["gram2"]
        cand_ids: set[int] = set()
        for qv in q_variants:
            L = len(qv)
            if L == 1:
                hit_s = gram1.get(qv)
                if hit_s:
                    cand_ids.update(hit_s)
            elif L >= 2:
                sets = [gram2.get(qv[i:i + 2]) for i in range(L - 1)]
                if all(sets):
                    sets.sort(key=len)
                    inter = sets[0].intersection(*sets[1:]) if len(sets) > 1 else sets[0]
                    cand_ids.update(inter)

        for idx in cand_ids:
            code_l, short_l, name_l, init_l, spell_l, ind_l, aliases, kind_bonus, neg_amt, out_item = entries[idx]
            rank = 99
            for qv in q_variants:
                if short_l == qv or code_l == qv or name_l == qv or init_l == qv or (aliases and any(a == qv for a in aliases)):
                    rank = 0
                    break
                elif short_l.startswith(qv) or name_l.startswith(qv) or init_l.startswith(qv) or (aliases and any(a.startswith(qv) for a in aliases)):
                    if rank > 1:
                        rank = 1
                elif qv in name_l or qv in code_l or qv in init_l or (aliases and any(qv in a for a in aliases)):
                    if rank > 2:
                        rank = 2
                elif qv in spell_l or qv in ind_l:
                    if rank > 3:
                        rank = 3
            if rank < 99:
                scored.append((rank * 10 + kind_bonus, neg_amt, dict(out_item)))

    scored.sort(key=lambda trio: (trio[0], trio[1], trio[2]["code"]))
    res = [item for _, _, item in scored[:limit]]
    with _lock:
        _search_query_cache[qkey] = res
        _search_query_cache.move_to_end(qkey)
        while len(_search_query_cache) > 512:
            _search_query_cache.popitem(last=False)
    return [dict(it) for it in res]
