"""Thread-safe mtime-cached artifact store, stock search index, and cross-pool hit index."""
from __future__ import annotations

import json
import math
import os
from pathlib import Path
import threading
from typing import Any

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "data"

_lock = threading.Lock()
_csv_cache: dict[str, tuple[tuple[int, int], pd.DataFrame]] = {}
_json_cache: dict[str, tuple[tuple[int, int], Any]] = {}
_text_cache: dict[str, tuple[tuple[int, int], str]] = {}
_index_cache: dict[str, Any] = {"rev": None, "stocks": [], "hits": {}}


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


def search_universe(query: str, limit: int = 20) -> list[dict]:
    """Fast local search over A-share stocks, ETFs, and hot concepts (code / name / pinyin)."""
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
            scored.append((rank * 10 + has_hit, s))

    scored.sort(key=lambda pair: (pair[0], pair[1]["code"]))
    return [
        {
            "code": s["code"], "name": s["name"], "industry": s["industry"],
            "kind": s["kind"], "close": s["close"], "pct_chg": s["pct_chg"],
            "badges": hits.get(s["code"], {}).get("badges", [])[:3],
        }
        for _, s in scored[:limit]
    ]
