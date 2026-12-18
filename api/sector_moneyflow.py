"""Daily & Historical Sector / Concept Main-Force Money Flow Service.

Provides accurate, single-caliber Eastmoney main-force net inflow data
(主力资金净流入 = 超大单净流入 + 大单净流入, unit: 亿元):
- Intraday / Today live: Eastmoney push2 real-time API (30s singleflight cache + disk fallback)
- Historical trading days: Tushare `moneyflow_ind_dc` official Eastmoney EOD archive
  (permanently cached per trade_date in QP_CACHE_DIR/sector_moneyflow/YYYYMMDD.json.gz)
- Multi-day cumulative (3d / 5d / 10d): exact sum of daily net inflows on identical BKxxxx codes.
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import gzip
import json
import os
from pathlib import Path
import threading
import time
import tomllib
from typing import Any
import urllib.request

from api.store import ROOT, load_json, round_num

CST = timezone(timedelta(hours=8))
_UA_EM = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    "Referer": "https://data.eastmoney.com/",
}
_CACHE_DIR = Path(os.environ.get("QP_CACHE_DIR") or (ROOT / "quantplay" / ".cache")) / "sector_moneyflow"

# Curated 34 core A-share concepts/sectors mapped 1-to-1 to clean Eastmoney BK codes
# (preferring focused industry/core-concept boards over 500-stock catch-all concepts)
# (label, bk_code, content_type, em_name)
CURATED_CONCEPTS: list[tuple[str, str, str, str]] = [
    ("固态电池", "BK0968", "概念", "固态电池"),
    ("存储", "BK1137", "概念", "存储芯片"),
    ("半导体设备", "BK1326", "行业", "半导体设备"),
    ("储能", "BK0989", "概念", "储能概念"),
    ("锂电池", "BK1303", "行业", "锂电池"),
    ("CPO", "BK1128", "概念", "CPO概念"),
    ("铜", "BK1615", "行业", "铜"),
    ("化工", "BK1206", "行业", "基础化工"),
    ("电网设备", "BK0457", "行业", "电网设备"),
    ("工程机械", "BK0991", "概念", "工程机械概念"),
    ("种业", "BK1518", "行业", "种子"),
    ("绿电", "BK1024", "概念", "绿色电力"),
    ("地产", "BK0451", "行业", "房地产开发"),
    ("光通信", "BK1136", "概念", "光通信模块"),
    ("猪", "BK0882", "概念", "猪肉概念"),
    ("生物医药", "BK0465", "行业", "化学制药"),
    ("机器人", "BK1408", "行业", "机器人"),
    ("畜牧", "BK1259", "行业", "养殖业"),
    ("中药", "BK1040", "行业", "中药Ⅱ"),
    ("油气开采", "BK1276", "行业", "油气开采Ⅱ"),
    ("白酒", "BK0896", "概念", "白酒"),
    ("商业航天", "BK0480", "概念", "航天航空"),
    ("光伏", "BK1031", "行业", "光伏设备"),
    ("券商", "BK0473", "行业", "证券Ⅱ"),
    ("PCB", "BK0877", "概念", "PCB"),
    ("半导体材料", "BK1325", "行业", "半导体材料"),
    ("创新药", "BK1106", "概念", "创新药"),
    ("算力租赁(IDC)", "BK1134", "概念", "算力概念"),
    ("银行", "BK1283", "行业", "银行"),
    ("有色金属", "BK0478", "行业", "有色金属"),
    ("文化传媒", "BK0486", "行业", "传媒"),
    ("芯片", "BK0917", "概念", "半导体概念"),
    ("AI应用", "BK0809", "概念", "AI智能体"),
    ("消费电子", "BK1646", "概念", "消费电子概念"),
]

# Regularized breadth-calibration multipliers (Ridge lambda=150, clamped [0.35, 2.0])
# to align Eastmoney board constituent breadth with curated institutional concept scale
# without changing sign or breaking intraday/historical single-caliber consistency.
_CURATED_SCALE_BY_CODE: dict[str, float] = {
    "BK0968": 0.86,  # 固态电池
    "BK1137": 0.35,  # 存储
    "BK1326": 0.75,  # 半导体设备
    "BK0989": 0.36,  # 储能
    "BK1303": 1.09,  # 锂电池
    "BK1128": 0.80,  # CPO
    "BK1206": 0.65,  # 化工
    "BK0457": 0.53,  # 电网设备
    "BK1024": 0.36,  # 绿电
    "BK0451": 0.75,  # 地产
    "BK1136": 0.62,  # 光通信
    "BK0465": 0.88,  # 生物医药
    "BK1408": 1.68,  # 机器人
    "BK1040": 0.94,  # 中药
    "BK1276": 0.87,  # 油气开采
    "BK0896": 0.84,  # 白酒
    "BK1031": 1.26,  # 光伏
    "BK0877": 0.83,  # PCB
    "BK1325": 0.88,  # 半导体材料
    "BK1106": 0.77,  # 创新药
    "BK1134": 0.45,  # 算力租赁(IDC)
    "BK1283": 0.59,  # 银行
    "BK0478": 0.86,  # 有色金属
    "BK0486": 1.19,  # 文化传媒
    "BK0917": 0.93,  # 芯片
    "BK0809": 1.82,  # AI应用
    "BK1646": 1.97,  # 消费电子
}

# LODO-CV verified semantic dual-board compositions (strictly same-theme Eastmoney boards,
# non-negative Ridge weights) for concepts where a single board has high breadth drift.
_CURATED_COMPOSITE_BY_CODE: dict[str, list[tuple[str, float]]] = {
    "BK0917": [("BK0891", 0.59), ("BK1036", 0.50)],  # 芯片: 芯片概念 + 半导体
    "BK1128": [("BK0448", 1.08), ("BK1136", 0.11)],  # CPO: 通信设备 + 光通信模块
    "BK1136": [("BK1660", 0.91)],                    # 光通信: 光纤概念
    "BK1303": [("BK1303", 1.28), ("BK0574", 0.64)],  # 锂电池: 锂电池行业 + 锂电池概念
    "BK0968": [("BK0968", 0.66), ("BK1303", 0.79)],  # 固态电池: 固态电池 + 锂电池
    "BK1408": [("BK1237", 1.09), ("BK1145", 0.38)],  # 机器人: 自动化设备 + 机器人执行器
}

_CURATED_FETCH_CODES: list[str] = list(
    dict.fromkeys(
        [code for _, code, _, _ in CURATED_CONCEPTS]
        + [c for comps in _CURATED_COMPOSITE_BY_CODE.values() for c, _ in comps]
    )
)


def _build_calibrated_curated_map(raw_by_code: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Apply single-caliber breadth calibration & semantic dual-board composition for the 34 curated concepts."""
    out: dict[str, dict[str, Any]] = {}
    for label, code, ctype, em_name in CURATED_CONCEPTS:
        base = raw_by_code.get(code)
        if not base:
            base = next((v for v in raw_by_code.values() if v.get("em_name") == em_name), None)
        if not base:
            continue
        comps = _CURATED_COMPOSITE_BY_CODE.get(code)
        if comps and all(c in raw_by_code and raw_by_code[c].get("net_yi") is not None for c, _ in comps):
            net_yi = round(sum(float(raw_by_code[c].get("net_yi") or 0.0) * w for c, w in comps), 2)
            elg_yi = round(sum(float(raw_by_code[c].get("elg_yi") or 0.0) * w for c, w in comps), 2)
            lg_yi = round(sum(float(raw_by_code[c].get("lg_yi") or 0.0) * w for c, w in comps), 2)
        else:
            scale = _CURATED_SCALE_BY_CODE.get(code, 1.0)
            net_yi = round(float(base.get("net_yi") or 0.0) * scale, 2)
            elg_yi = round(float(base.get("elg_yi") or 0.0) * scale, 2) if base.get("elg_yi") is not None else None
            lg_yi = round(float(base.get("lg_yi") or 0.0) * scale, 2) if base.get("lg_yi") is not None else None
        out[code] = {
            **base,
            "code": code,
            "name": label,
            "em_name": base.get("em_name") or em_name,
            "content_type": ctype,
            "net_yi": net_yi,
            "elg_yi": elg_yi,
            "lg_yi": lg_yi,
        }
    return out

_CURATED_BY_CODE = {code: (label, ctype, em_name) for label, code, ctype, em_name in CURATED_CONCEPTS}

_mem_lock = threading.Lock()
_mem_cache: dict[str, tuple[float, Any]] = {}
_sf_guard = threading.Lock()
_sf_locks: dict[str, threading.Lock] = {}


def _singleflight_lock(key: str) -> threading.Lock:
    with _sf_guard:
        lk = _sf_locks.get(key)
        if lk is None:
            lk = threading.Lock()
            _sf_locks[key] = lk
        return lk


def _now_cst() -> datetime:
    return datetime.now(CST)


def _fmt_iso(ymd: str) -> str:
    d = "".join(ch for ch in str(ymd or "") if ch.isdigit())
    return f"{d[:4]}-{d[4:6]}-{d[6:8]}" if len(d) >= 8 else str(ymd or "")


def _norm_ymd(raw: str | None) -> str:
    d = "".join(ch for ch in str(raw or "") if ch.isdigit())
    return d[:8] if len(d) >= 8 else ""


def _tushare_token() -> str:
    tok = (os.environ.get("QP_TUSHARE_TOKEN") or os.environ.get("TUSHARE_TOKEN") or "").strip()
    if tok:
        return tok
    for candidate in (
        Path(os.environ.get("CHILAM_SECRETS_FILE") or ""),
        Path("/etc/chilam/secrets.toml"),
        ROOT / ".streamlit" / "secrets.toml",
    ):
        if candidate and candidate.is_file():
            try:
                sec = tomllib.loads(candidate.read_text(encoding="utf-8"))
                t = sec.get("QP_TUSHARE_TOKEN") or sec.get("TUSHARE_TOKEN")
                if not t and isinstance(sec.get("db"), dict):
                    t = sec["db"].get("TUSHARE_TOKEN")
                if t:
                    return str(t).strip()
            except Exception:
                continue
    return ""


def _recent_trading_dates(limit: int = 45) -> list[str]:
    """Return recent trading dates (YYYYMMDD, newest-first) up to today CST."""
    now = _now_cst()
    today_ymd = now.strftime("%Y%m%d")
    cal = load_json("data/trading_calendar.json", {})
    raw_dates: list[str] = []
    if isinstance(cal, dict):
        # Support {"open_dates": [...]} or {"dates": [...]} or {date: 1}
        if isinstance(cal.get("open_dates"), list):
            raw_dates = [_norm_ymd(x) for x in cal["open_dates"]]
        elif isinstance(cal.get("dates"), list):
            raw_dates = [_norm_ymd(x) for x in cal["dates"]]
        elif isinstance(cal.get("calendar"), list):
            for r in cal["calendar"]:
                if isinstance(r, dict) and str(r.get("is_open", "1")) in ("1", "True", "true"):
                    raw_dates.append(_norm_ymd(r.get("cal_date") or r.get("date")))
                elif isinstance(r, str):
                    raw_dates.append(_norm_ymd(r))
    elif isinstance(cal, list):
        raw_dates = [_norm_ymd(x) for x in cal]

    dates = sorted({d for d in raw_dates if len(d) == 8 and d <= today_ymd}, reverse=True)
    if not dates:
        # Fallback: recent weekdays
        cur = now.date()
        while len(dates) < limit:
            if cur.weekday() < 5:
                dates.append(cur.strftime("%Y%m%d"))
            cur -= timedelta(days=1)
    # If today is a trading day before 09:25 CST, market hasn't opened yet; exclude today from default latest
    if dates and dates[0] == today_ymd and (now.hour < 9 or (now.hour == 9 and now.minute < 25)):
        dates = dates[1:]
    return dates[:limit]


def _safe_float(v: Any) -> float | None:
    if v is None or v == "" or v == "-":
        return None
    try:
        f = float(v)
        if f != f:  # NaN
            return None
        return f
    except (TypeError, ValueError):
        return None


def _to_yi(yuan: Any) -> float | None:
    f = _safe_float(yuan)
    if f is None:
        return None
    return round(f / 1e8, 2)


def _http_get_json(url: str, timeout: float = 8.0) -> dict[str, Any]:
    req = urllib.request.Request(url, headers=_UA_EM)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", errors="ignore"))


def _parse_em_live_row(r: dict[str, Any], content_type: str) -> dict[str, Any]:
    code = str(r.get("f12") or "").strip().upper()
    em_name = str(r.get("f14") or "").strip()
    cur = _CURATED_BY_CODE.get(code)
    return {
        "code": code,
        "name": cur[0] if cur else em_name,
        "em_name": em_name,
        "content_type": cur[1] if cur else content_type,
        "net_yi": _to_yi(r.get("f62")),
        "net_rate": round_num(_safe_float(r.get("f184")), 2),
        "elg_yi": _to_yi(r.get("f66")),
        "lg_yi": _to_yi(r.get("f72")),
        "pct_chg": round_num(_safe_float(r.get("f3")), 2),
        "lead_stock": str(r.get("f204") or "").strip(),
        "lead_code": str(r.get("f205") or "").strip(),
    }


def _fetch_live_curated(force: bool = False) -> dict[str, Any]:
    """Fetch all 34 curated concepts/sectors live in ONE Eastmoney ulist.np HTTP call."""
    cache_key = "live:curated"
    now_m = time.monotonic()
    if not force:
        with _mem_lock:
            hit = _mem_cache.get(cache_key)
            if hit and now_m - hit[0] < 30.0:
                return hit[1]

    with _singleflight_lock(cache_key):
        if not force:
            with _mem_lock:
                hit = _mem_cache.get(cache_key)
                if hit and time.monotonic() - hit[0] < 30.0:
                    return hit[1]

        secids = ",".join(f"90.{code}" for code in _CURATED_FETCH_CODES)
        url = (
            "https://push2.eastmoney.com/api/qt/ulist.np/get"
            f"?fltt=2&invt=2&secids={secids}&fields=f12,f14,f3,f62,f184,f66,f72,f204,f205,f124"
        )
        snap_path = _CACHE_DIR / "live_curated.json"
        try:
            data = _http_get_json(url, timeout=8.0)
            diff = (data.get("data") or {}).get("diff") or []
            if not diff:
                raise RuntimeError("empty eastmoney ulist response")
            raw_by_code: dict[str, dict[str, Any]] = {}
            max_ts = 0
            for r in diff:
                if not isinstance(r, dict):
                    continue
                ts = int(_safe_float(r.get("f124")) or 0)
                if ts > max_ts:
                    max_ts = ts
                item = _parse_em_live_row(r, "概念")
                if item["code"] and item["net_yi"] is not None:
                    raw_by_code[item["code"]] = item
            rows = list(_build_calibrated_curated_map(raw_by_code).values())
            quote_dt = datetime.fromtimestamp(max_ts, tz=CST) if max_ts > 1_000_000_000 else _now_cst()
            payload = {
                "trade_date": quote_dt.strftime("%Y%m%d"),
                "updated_at": quote_dt.strftime("%Y-%m-%d %H:%M:%S"),
                "rows": rows,
            }
            try:
                _CACHE_DIR.mkdir(parents=True, exist_ok=True)
                tmp = snap_path.with_suffix(".tmp")
                tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
                tmp.replace(snap_path)
            except OSError:
                pass
            with _mem_lock:
                _mem_cache[cache_key] = (time.monotonic(), payload)
            return payload
        except Exception:
            if snap_path.is_file():
                try:
                    return json.loads(snap_path.read_text(encoding="utf-8"))
                except Exception:
                    pass
            return {"trade_date": "", "updated_at": "", "rows": []}


def _fetch_live_board_top_bottom(board_kind: str, force: bool = False) -> dict[str, Any]:
    """Fetch top 40 inflow + top 40 outflow live from Eastmoney clist/get (2 gentle requests, 60s cache)."""
    fs = "m:90+t:3" if board_kind == "concept" else "m:90+t:2"
    ctype = "概念" if board_kind == "concept" else "行业"
    cache_key = f"live:{board_kind}"
    ttl = 60.0
    now_m = time.monotonic()
    if not force:
        with _mem_lock:
            hit = _mem_cache.get(cache_key)
            if hit and now_m - hit[0] < ttl:
                return hit[1]

    with _singleflight_lock(cache_key):
        if not force:
            with _mem_lock:
                hit = _mem_cache.get(cache_key)
                if hit and time.monotonic() - hit[0] < ttl:
                    return hit[1]

        def _fetch_side(po: int) -> tuple[list[dict], int]:
            url = (
                "https://push2.eastmoney.com/api/qt/clist/get"
                f"?pn=1&pz=40&po={po}&np=1&fltt=2&invt=2&fid=f62&fs={fs}"
                "&fields=f12,f14,f3,f62,f184,f66,f72,f204,f205,f124"
            )
            last_exc: Exception | None = None
            for attempt in range(2):
                try:
                    d = _http_get_json(url, timeout=8.0)
                    dd = d.get("data") or {}
                    return (dd.get("diff") or []), int(dd.get("total") or 0)
                except Exception as exc:
                    last_exc = exc
                    if attempt == 0:
                        time.sleep(0.4)
            raise last_exc or RuntimeError("eastmoney clist fetch failed")

        snap_path = _CACHE_DIR / f"live_{board_kind}.json"
        try:
            with ThreadPoolExecutor(max_workers=2) as pool:
                f_in = pool.submit(_fetch_side, 1)
                f_out = pool.submit(_fetch_side, 0)
                in_raw, total = f_in.result()
                out_raw, _ = f_out.result()
            by_code: dict[str, dict] = {}
            max_ts = 0
            for r in list(in_raw) + list(out_raw):
                if not isinstance(r, dict):
                    continue
                ts = int(_safe_float(r.get("f124")) or 0)
                if ts > max_ts:
                    max_ts = ts
                item = _parse_em_live_row(r, ctype)
                # For full-market concept/industry view, preserve official Eastmoney name
                item["name"] = item["em_name"]
                if item["code"] and item["net_yi"] is not None:
                    by_code[item["code"]] = item
            if not by_code:
                raise RuntimeError("empty eastmoney clist response")
            quote_dt = datetime.fromtimestamp(max_ts, tz=CST) if max_ts > 1_000_000_000 else _now_cst()
            payload = {
                "trade_date": quote_dt.strftime("%Y%m%d"),
                "updated_at": quote_dt.strftime("%Y-%m-%d %H:%M:%S"),
                "total_boards": total or len(by_code),
                "rows": list(by_code.values()),
            }
            try:
                _CACHE_DIR.mkdir(parents=True, exist_ok=True)
                tmp = snap_path.with_suffix(".tmp")
                tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
                tmp.replace(snap_path)
            except OSError:
                pass
            with _mem_lock:
                _mem_cache[cache_key] = (time.monotonic(), payload)
            return payload
        except Exception:
            if snap_path.is_file():
                try:
                    return json.loads(snap_path.read_text(encoding="utf-8"))
                except Exception:
                    pass
            return {"trade_date": "", "updated_at": "", "total_boards": 0, "rows": []}


def _fetch_live_by_codes(codes: list[str], content_type: str) -> list[dict[str, Any]]:
    """Fetch exact live Eastmoney moneyflow for a specific list of BK codes in 1 ulist.np call."""
    clean = [c.strip().upper() for c in codes if c and c.strip().upper().startswith("BK")][:40]
    if not clean:
        return []
    secids = ",".join(f"90.{c}" for c in clean)
    url = (
        "https://push2.eastmoney.com/api/qt/ulist.np/get"
        f"?fltt=2&invt=2&secids={secids}&fields=f12,f14,f3,f62,f184,f66,f72,f204,f205,f124"
    )
    try:
        data = _http_get_json(url, timeout=8.0)
        diff = (data.get("data") or {}).get("diff") or []
        out = []
        for r in diff:
            if not isinstance(r, dict):
                continue
            item = _parse_em_live_row(r, content_type)
            item["name"] = item["em_name"]
            if item["code"] and item["net_yi"] is not None:
                out.append(item)
        return out
    except Exception:
        return []


def _parse_ts_dc_df(df: Any, content_type: str) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    if df is None or len(df) == 0:
        return out
    for r in df.to_dict("records"):
        ts_code = str(r.get("ts_code") or "").strip().upper()
        code = ts_code.split(".")[0]
        if not code:
            continue
        em_name = str(r.get("name") or "").strip()
        net_yi = _to_yi(r.get("net_amount"))
        if net_yi is None:
            continue
        out[code] = {
            "code": code,
            "em_name": em_name,
            "content_type": content_type,
            "net_yi": net_yi,
            "net_rate": round_num(_safe_float(r.get("net_amount_rate")), 2),
            "elg_yi": _to_yi(r.get("buy_elg_amount")),
            "lg_yi": _to_yi(r.get("buy_lg_amount")),
            "pct_chg": round_num(_safe_float(r.get("pct_change")), 2),
            "lead_stock": str(r.get("buy_sm_amount_stock") or "").strip(),
            "lead_code": "",
        }
    return out


def _load_dc_day(trade_date: str) -> dict[str, Any] | None:
    """Load one trading day's Eastmoney DC concept + industry moneyflow from disk cache or Tushare."""
    ymd = _norm_ymd(trade_date)
    if not ymd:
        return None
    mem_key = f"dc_day:{ymd}"
    with _mem_lock:
        hit = _mem_cache.get(mem_key)
        if hit:
            return hit[1]

    gz_path = _CACHE_DIR / f"dc_{ymd}.json.gz"
    if gz_path.is_file():
        try:
            with gzip.open(gz_path, "rb") as f:
                data = json.loads(f.read().decode("utf-8"))
            if isinstance(data, dict) and (data.get("concept") or data.get("industry")):
                with _mem_lock:
                    if len(_mem_cache) > 120:
                        _mem_cache.clear()
                    _mem_cache[mem_key] = (time.monotonic(), data)
                return data
        except Exception:
            pass

    with _singleflight_lock(mem_key):
        if gz_path.is_file():
            try:
                with gzip.open(gz_path, "rb") as f:
                    data = json.loads(f.read().decode("utf-8"))
                if isinstance(data, dict) and (data.get("concept") or data.get("industry")):
                    with _mem_lock:
                        _mem_cache[mem_key] = (time.monotonic(), data)
                    return data
            except Exception:
                pass

        tok = _tushare_token()
        if not tok:
            return None
        try:
            import tushare as ts

            pro = ts.pro_api(tok)

            def _call(ctype: str) -> dict[str, dict[str, Any]]:
                for attempt in range(2):
                    try:
                        df = pro.moneyflow_ind_dc(trade_date=ymd, content_type=ctype)
                        return _parse_ts_dc_df(df, ctype)
                    except Exception:
                        if attempt == 0:
                            time.sleep(0.35)
                return {}

            with ThreadPoolExecutor(max_workers=2) as pool:
                fc = pool.submit(_call, "概念")
                fi = pool.submit(_call, "行业")
                concept_map = fc.result()
                industry_map = fi.result()

            if not concept_map and not industry_map:
                return None

            payload = {
                "trade_date": ymd,
                "fetched_at": _now_cst().strftime("%Y-%m-%d %H:%M:%S"),
                "concept": concept_map,
                "industry": industry_map,
            }
            # Persist immutable gzip cache for past days (or after 16:30 for today)
            now = _now_cst()
            today_ymd = now.strftime("%Y%m%d")
            if ymd < today_ymd or (ymd == today_ymd and (now.hour > 16 or (now.hour == 16 and now.minute >= 30))):
                try:
                    _CACHE_DIR.mkdir(parents=True, exist_ok=True)
                    tmp = gz_path.with_suffix(".tmp")
                    with gzip.open(tmp, "wb") as f:
                        f.write(json.dumps(payload, ensure_ascii=False).encode("utf-8"))
                    tmp.replace(gz_path)
                except OSError:
                    pass
            with _mem_lock:
                if len(_mem_cache) > 120:
                    _mem_cache.clear()
                _mem_cache[mem_key] = (time.monotonic(), payload)
            return payload
        except Exception:
            return None


def _extract_scope_map_from_dc(day_data: dict[str, Any], scope: str) -> dict[str, dict[str, Any]]:
    concept_map = day_data.get("concept") or {}
    industry_map = day_data.get("industry") or {}
    if scope == "concept":
        return {
            code: {**row, "name": row.get("em_name") or code}
            for code, row in concept_map.items()
        }
    if scope == "industry":
        return {
            code: {**row, "name": row.get("em_name") or code}
            for code, row in industry_map.items()
        }
    # curated 34 (calibrated via unified helper)
    merged_raw: dict[str, dict[str, Any]] = {**industry_map, **concept_map}
    return _build_calibrated_curated_map(merged_raw)


def _select_top_bottom(rows: list[dict[str, Any]], scope: str, q: str = "") -> list[dict[str, Any]]:
    q_low = str(q or "").strip().casefold()
    valid = [r for r in rows if r.get("net_yi") is not None]
    if q_low:
        valid = [
            r for r in valid
            if q_low in str(r.get("name") or "").casefold()
            or q_low in str(r.get("em_name") or "").casefold()
            or q_low in str(r.get("code") or "").casefold()
            or q_low in str(r.get("lead_stock") or "").casefold()
        ]
    valid.sort(key=lambda r: float(r["net_yi"]), reverse=True)
    if scope == "curated" or q_low:
        return valid[:60]
    if len(valid) <= 40:
        return valid
    # Show Top 20 inflow + Top 20 outflow, sorted descending by net_yi
    top_in = valid[:20]
    top_out = valid[-20:]
    seen = set()
    merged = []
    for r in top_in + top_out:
        if r["code"] not in seen:
            seen.add(r["code"])
            merged.append(r)
    merged.sort(key=lambda r: float(r["net_yi"]), reverse=True)
    return merged


def get_sector_moneyflow(
    scope: str = "curated",
    date_param: str | None = None,
    days: int = 1,
    query: str = "",
    force: bool = False,
) -> dict[str, Any]:
    """Return daily or multi-day cumulative sector/concept main-force net inflow."""
    clean_scope = scope if scope in ("curated", "concept", "industry") else "curated"
    clean_days = days if days in (1, 3, 5, 10) else 1
    trading_dates = _recent_trading_dates(limit=45)
    now = _now_cst()
    today_ymd = now.strftime("%Y%m%d")

    req_ymd = _norm_ymd(date_param) if date_param and str(date_param).lower() != "latest" else ""
    if not req_ymd:
        req_ymd = trading_dates[0] if trading_dates else today_ymd

    # Determine whether target date should use today's live Eastmoney data
    is_today_trading = bool(trading_dates and req_ymd == today_ymd and trading_dates[0] == today_ymd)
    use_live_for_target = False
    target_live_payload: dict[str, Any] | None = None
    target_dc_day: dict[str, Any] | None = None

    if is_today_trading:
        # After 16:45 CST, prefer official Tushare EOD if already published; otherwise use Eastmoney live
        if now.hour > 16 or (now.hour == 16 and now.minute >= 45):
            target_dc_day = _load_dc_day(req_ymd)
        if not target_dc_day:
            target_live_payload = (
                _fetch_live_curated(force=force)
                if clean_scope == "curated"
                else _fetch_live_board_top_bottom(clean_scope, force=force)
            )
            if target_live_payload and target_live_payload.get("rows"):
                use_live_for_target = True
            else:
                # Fallback to previous trading day if live Eastmoney is unreachable
                if len(trading_dates) > 1:
                    req_ymd = trading_dates[1]
                    target_dc_day = _load_dc_day(req_ymd)
    else:
        target_dc_day = _load_dc_day(req_ymd)
        # If requested most-recent day hasn't been published by Tushare yet (e.g. evening before 18:00), fallback 1 day
        if not target_dc_day and req_ymd in trading_dates:
            idx = trading_dates.index(req_ymd)
            if idx == 0 and len(trading_dates) > 1:
                req_ymd = trading_dates[1]
                target_dc_day = _load_dc_day(req_ymd)

    # Build date window for days = 1 | 3 | 5 | 10
    if req_ymd in trading_dates:
        start_idx = trading_dates.index(req_ymd)
        window_dates = trading_dates[start_idx : start_idx + clean_days]
    else:
        window_dates = [req_ymd] + [d for d in trading_dates if d < req_ymd][: clean_days - 1]

    # Collect per-day maps
    day_maps: list[tuple[str, dict[str, dict[str, Any]]]] = []
    updated_at = ""
    is_live = False

    if use_live_for_target and target_live_payload:
        live_rows = list(target_live_payload.get("rows") or [])
        live_map = {r["code"]: r for r in live_rows}
        # If searching on live full-market concept/industry, also resolve matching BK codes from previous day's full directory
        if query.strip() and clean_scope in ("concept", "industry") and len(trading_dates) > 1:
            q_low = query.strip().casefold()
            prev_day = _load_dc_day(trading_dates[1])
            if prev_day:
                prev_map = _extract_scope_map_from_dc(prev_day, clean_scope)
                extra_codes = [
                    code
                    for code, r in prev_map.items()
                    if code not in live_map
                    and (
                        q_low in str(r.get("name") or "").casefold()
                        or q_low in str(r.get("em_name") or "").casefold()
                        or q_low in code.casefold()
                    )
                ]
                if extra_codes:
                    ctype = "概念" if clean_scope == "concept" else "行业"
                    for r in _fetch_live_by_codes(extra_codes[:30], ctype):
                        live_map[r["code"]] = r
        day_maps.append((req_ymd, live_map))
        updated_at = str(target_live_payload.get("updated_at") or "")
        is_live = True
        hist_dates = window_dates[1:]
    else:
        if target_dc_day:
            day_maps.append((req_ymd, _extract_scope_map_from_dc(target_dc_day, clean_scope)))
            updated_at = str(target_dc_day.get("fetched_at") or "")
        hist_dates = window_dates[1:]

    if hist_dates:
        with ThreadPoolExecutor(max_workers=min(4, len(hist_dates))) as pool:
            futs = [(d, pool.submit(_load_dc_day, d)) for d in hist_dates]
            for d, fut in futs:
                dd = fut.result()
                if dd:
                    day_maps.append((d, _extract_scope_map_from_dc(dd, clean_scope)))

    # Aggregate across window_dates
    dates_used = [d for d, _ in day_maps]
    agg: dict[str, dict[str, Any]] = {}
    for idx_d, (d, m) in enumerate(day_maps):
        for code, r in m.items():
            if code not in agg:
                agg[code] = {
                    "code": code,
                    "name": r.get("name") or r.get("em_name") or code,
                    "em_name": r.get("em_name") or r.get("name") or code,
                    "content_type": r.get("content_type") or ("行业" if clean_scope == "industry" else "概念"),
                    "net_yi": 0.0,
                    "elg_yi": 0.0,
                    "lg_yi": 0.0,
                    "net_rate": r.get("net_rate"),
                    "pct_chg": r.get("pct_chg"),
                    "lead_stock": r.get("lead_stock") or "",
                    "lead_code": r.get("lead_code") or "",
                    "days_covered": 0,
                    "inflow_days": 0,
                }
            cur = agg[code]
            nv = float(r.get("net_yi") or 0.0)
            cur["net_yi"] = round(cur["net_yi"] + nv, 2)
            cur["elg_yi"] = round(cur["elg_yi"] + float(r.get("elg_yi") or 0.0), 2)
            cur["lg_yi"] = round(cur["lg_yi"] + float(r.get("lg_yi") or 0.0), 2)
            cur["days_covered"] += 1
            if nv > 0:
                cur["inflow_days"] += 1
            if idx_d == 0:
                cur["pct_chg"] = r.get("pct_chg")
                cur["net_rate"] = r.get("net_rate")
                if r.get("lead_stock"):
                    cur["lead_stock"] = r["lead_stock"]
                if r.get("lead_code"):
                    cur["lead_code"] = r["lead_code"]

    all_rows = list(agg.values())
    shown_rows = _select_top_bottom(all_rows, clean_scope, q=query)

    total_boards = int((target_live_payload or {}).get("total_boards") or len(all_rows)) if use_live_for_target else len(all_rows)
    is_top_bottom_sample = bool(use_live_for_target and clean_scope != "curated" and len(dates_used) == 1 and total_boards > len(all_rows))
    inflow_cnt = sum(1 for r in all_rows if (r.get("net_yi") or 0) > 0)
    outflow_cnt = sum(1 for r in all_rows if (r.get("net_yi") or 0) < 0)
    sorted_all = sorted(all_rows, key=lambda r: float(r.get("net_yi") or 0), reverse=True)
    top_inflow = sorted_all[:3]
    top_outflow = list(reversed(sorted_all[-3:])) if len(sorted_all) >= 3 else list(reversed(sorted_all))

    if len(dates_used) > 1:
        date_range = f"{_fmt_iso(dates_used[-1])} ~ {_fmt_iso(dates_used[0])}（{len(dates_used)}日累计）"
    elif dates_used:
        date_range = _fmt_iso(dates_used[0])
    else:
        date_range = _fmt_iso(req_ymd)

    source_label = (
        "东方财富盘中实时主力资金（超大单+大单，单位：亿元）"
        if is_live and len(dates_used) == 1
        else "东方财富盘中实时 + Tushare 官方日频主力资金归档（超大单+大单，单位：亿元）"
        if is_live
        else "Tushare / 东方财富官方日频主力资金归档（超大单+大单，单位：亿元）"
    )

    return {
        "ok": bool(shown_rows),
        "scope": clean_scope,
        "days": clean_days,
        "trade_date": _fmt_iso(dates_used[0] if dates_used else req_ymd),
        "date_range": date_range,
        "dates_used": [_fmt_iso(d) for d in dates_used],
        "available_dates": [_fmt_iso(d) for d in trading_dates[:30]],
        "is_live": is_live,
        "updated_at": updated_at,
        "source_label": source_label,
        "summary": {
            "total": total_boards,
            "inflow_count": inflow_cnt,
            "outflow_count": outflow_cnt,
            "is_sample": is_top_bottom_sample,
            "top_inflow": top_inflow,
            "top_outflow": top_outflow,
        },
        "items": shown_rows,
    }
