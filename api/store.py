"""Thread-safe mtime-cached artifact store, stock search index, and cross-pool hit index."""
from __future__ import annotations

import json
import math
import os
from pathlib import Path
import threading
import time
from typing import Any

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "data"

_lock = threading.Lock()
_csv_cache: dict[str, tuple[tuple[int, int], pd.DataFrame]] = {}
_json_cache: dict[str, tuple[tuple[int, int], Any]] = {}
_text_cache: dict[str, tuple[tuple[int, int], str]] = {}
_index_cache: dict[str, Any] = {"rev": None, "stocks": [], "hits": {}}
_sector_search_cache: dict[str, Any] = {"ts": 0.0, "items": []}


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
            return hit[1]
    try:
        df = pd.read_csv(path, dtype={"ts_code": str, "code": str})
    except (OSError, ValueError, pd.errors.ParserError):
        return pd.DataFrame()
    with _lock:
        if len(_csv_cache) > 96:
            _csv_cache.clear()
        _csv_cache[key] = (rev, df)
    return df


def load_json(rel_path: str, default: Any = None) -> Any:
    path, rev = _resolve(rel_path)
    if rev is None:
        return {} if default is None else default
    key = str(path)
    with _lock:
        hit = _json_cache.get(key)
        if hit and hit[0] == rev:
            return hit[1]
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {} if default is None else default
    with _lock:
        if len(_json_cache) > 128:
            _json_cache.clear()
        _json_cache[key] = (rev, data)
    return data


def load_text(rel_path: str) -> str:
    path, rev = _resolve(rel_path)
    if rev is None:
        return ""
    key = str(path)
    with _lock:
        hit = _text_cache.get(key)
        if hit and hit[0] == rev:
            return hit[1]
    try:
        txt = path.read_text(encoding="utf-8")
    except OSError:
        return ""
    with _lock:
        if len(_text_cache) > 96:
            _text_cache.clear()
        _text_cache[key] = (rev, txt)
    return txt


def norm_symbol(raw: Any) -> str:
    """Normalize 6-digit / SH / SZ / BJ symbols to 000001.SZ format."""
    from decision_workbench import symbol_id
    return symbol_id(raw, equity=True) or str(raw or "").strip().upper()


def _index_revision() -> tuple:
    paths = (
        "data/market_snapshot.csv",
        "data/strong_stocks.csv",
        "data/breakout_stocks.csv",
        "data/strong_etfs.csv",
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
               amount: float | None = None, date: str = ""):
        code = norm_symbol(code)
        if not code:
            return
        cur = by_code.get(code)
        if not cur:
            initials, spelling = name_aliases(name or code)
            cur = {
                "code": code,
                "short": code.split(".")[0],
                "name": name or code,
                "industry": industry or "",
                "kind": kind,
                "close": round_num(close, 2),
                "pct_chg": round_num(pct_chg, 2),
                "amount": round_num(amount, 2),
                "date": str(date or ""),
                "initials": initials,
                "spelling": spelling,
            }
            by_code[code] = cur
        else:
            if name and (not cur["name"] or cur["name"] == cur["code"]):
                cur["name"] = name
                cur["initials"], cur["spelling"] = name_aliases(name)
            if industry and not cur["industry"]:
                cur["industry"] = industry
            if close is not None and cur["close"] is None:
                cur["close"] = round_num(close, 2)
            if pct_chg is not None and cur["pct_chg"] is None:
                cur["pct_chg"] = round_num(pct_chg, 2)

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

    # 2. Strong ETFs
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


def get_indexes() -> tuple[list[dict], dict[str, dict]]:
    rev = _index_revision()
    with _lock:
        if _index_cache["rev"] == rev and _index_cache["stocks"]:
            return _index_cache["stocks"], _index_cache["hits"]
    stocks, hits = _build_indexes()
    with _lock:
        _index_cache["rev"] = rev
        _index_cache["stocks"] = stocks
        _index_cache["hits"] = hits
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
    """Fast local search over A-share stocks, ETFs, SW L2 industries, and Eastmoney concepts."""
    q = str(query or "").strip().casefold()
    stocks, hits = get_indexes()
    if not q:
        # Return curated popular / active stocks when query is empty
        featured = [s for s in stocks if s["code"] in hits]
        featured.sort(key=lambda s: (-(hits[s["code"]].get("limit_times") or 0),
                                     -(hits[s["code"]].get("rps50") or 0),
                                     s["code"]))
        return [
            {
                "code": s["code"], "name": s["name"], "industry": s["industry"],
                "kind": s["kind"], "close": s["close"], "pct_chg": s["pct_chg"],
                "badges": hits.get(s["code"], {}).get("badges", [])[:2],
            }
            for s in featured[:limit]
        ]

    scored: list[tuple[int, dict]] = []

    # 1. Match SW L2 industries & Eastmoney concepts (exact/prefix matches rise to top!)
    for sec in _get_searchable_sectors():
        code_l = sec["code"].casefold()
        short_l = sec["short"].casefold()
        name_l = sec["name"].casefold()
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
            scored.append((rank * 10 + sec.get("priority", 1) + kind_tie, {
                "code": sec["code"], "name": sec["name"], "industry": sec["industry"],
                "kind": sec["kind"], "close": None, "pct_chg": sec["pct_chg"],
                "badges": sec["badges"],
            }))

    # 2. Match A-share stocks & ETFs
    for s in stocks:
        code_l = s["code"].casefold()
        short_l = s["short"].casefold()
        name_l = s["name"].casefold()
        init_l = s["initials"]
        spell_l = s["spelling"]
        ind_l = s["industry"].casefold()

        rank = 99
        if short_l == q or code_l == q or name_l == q or init_l == q:
            rank = 0
        elif short_l.startswith(q) or name_l.startswith(q) or init_l.startswith(q):
            rank = 1
        elif q in name_l or q in code_l or q in init_l:
            rank = 2
        elif q in spell_l or q in ind_l:
            rank = 3
        if rank < 99:
            has_hit = 0 if s["code"] in hits else 1
            scored.append((rank * 10 + 2 + has_hit, {
                "code": s["code"], "name": s["name"], "industry": s["industry"],
                "kind": s["kind"], "close": s["close"], "pct_chg": s["pct_chg"],
                "badges": hits.get(s["code"], {}).get("badges", [])[:3],
            }))

    scored.sort(key=lambda pair: (pair[0], pair[1]["code"]))
    return [item for _, item in scored[:limit]]
