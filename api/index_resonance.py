"""指数共振选股引擎（盘中半实时 1 分钟滚动聚合 + 盘后复盘）。

核心逻辑：
1. 监控 6 大宽基指数：上证50、沪深300、中证500、中证1000、创业板指、科创50。
2. 复用盘中 30s 实时采集器落盘轻量 1 分钟切片（指数 + 成分股价格/涨跌幅/成交额/涨跌停状态）。
3. 按指数自适应双因子（稳健相对放量 + 波动率标准化动量 + 分指数绝对下限）动态聚合 2~8 分钟向上/向下放量脉冲。
4. 同时间窗（±1 分钟重叠）多指数同向脉冲合并为共振事件，按共振指数数量与跨风格广度分 L1 / L2 / L3 置信度。
5. 穿透对应成分股：
   - 向上脉冲：区间涨幅 Top 10 + 区间首触涨停并封死的情绪载体（附收盘/当前封板验证）。
   - 向下脉冲：区间跌幅 Top 10 + 跌停/炸板跳水拖累载体 + 同一区间逆势抗跌/拉升 Top 10。
"""
from __future__ import annotations

import datetime as dt
import gzip
import json
import math
import os
from pathlib import Path
import statistics
import threading
import time
from typing import Any

from api import store

CST = dt.timezone(dt.timedelta(hours=8))

RESONANCE_INDEXES: list[dict[str, Any]] = [
    {
        "ts_code": "000016.SH",
        "tx_code": "sh000016",
        "etf_code": "510050.SH",
        "etf_name": "上证50ETF",
        "name": "上证50",
        "short": "上证50",
        "cap_group": "large",
        "min_wave_pct": 0.22,
        "etf_min_wave_pct": 0.14,
        "default_sigma_1m": 0.055,
    },
    {
        "ts_code": "000300.SH",
        "tx_code": "sh000300",
        "etf_code": "510300.SH",
        "etf_name": "沪深300ETF",
        "name": "沪深300",
        "short": "沪深300",
        "cap_group": "large",
        "min_wave_pct": 0.22,
        "etf_min_wave_pct": 0.14,
        "default_sigma_1m": 0.060,
    },
    {
        "ts_code": "000905.SH",
        "tx_code": "sh000905",
        "etf_code": "510500.SH",
        "etf_name": "中证500ETF",
        "name": "中证500",
        "short": "中证500",
        "cap_group": "mid",
        "min_wave_pct": 0.34,
        "etf_min_wave_pct": 0.20,
        "default_sigma_1m": 0.085,
    },
    {
        "ts_code": "000852.SH",
        "tx_code": "sh000852",
        "etf_code": "512100.SH",
        "etf_name": "中证1000ETF",
        "name": "中证1000",
        "short": "中证1000",
        "cap_group": "small",
        "min_wave_pct": 0.38,
        "etf_min_wave_pct": 0.22,
        "default_sigma_1m": 0.105,
    },
    {
        "ts_code": "399006.SZ",
        "tx_code": "sz399006",
        "etf_code": "159915.SZ",
        "etf_name": "创业板ETF",
        "name": "创业板指",
        "short": "创业板指",
        "cap_group": "growth",
        "min_wave_pct": 0.40,
        "etf_min_wave_pct": 0.22,
        "default_sigma_1m": 0.125,
    },
    {
        "ts_code": "000688.SH",
        "tx_code": "sh000688",
        "etf_code": "588000.SH",
        "etf_name": "科创50ETF",
        "name": "科创50",
        "short": "科创50",
        "cap_group": "growth",
        "min_wave_pct": 0.42,
        "etf_min_wave_pct": 0.24,
        "default_sigma_1m": 0.135,
    },
]

INDEX_BY_TS = {item["ts_code"]: item for item in RESONANCE_INDEXES}
INDEX_BY_TX = {item["tx_code"]: item for item in RESONANCE_INDEXES}

CONSTITUENTS_FILE = store.DATA_DIR / "index_constituents.json"
CONSTITUENTS_TTL_DAYS = 7
MAX_RETAINED_DAYS = 30

_const_lock = threading.Lock()
_const_mem: dict[str, Any] = {"mtime": None, "data": None}
_tape_write_lock = threading.Lock()
_last_written_key: dict[str, str] = {}  # trade_date -> "HH:MM:quote_time"
_tape_read_cache: dict[str, tuple[tuple[int, int], list[dict[str, Any]]]] = {}
_daily_read_cache: dict[str, tuple[tuple[int, int], dict[str, Any]]] = {}


def default_cache_dir() -> Path:
    env = os.environ.get("QP_CACHE_DIR")
    if env:
        return Path(env)
    return store.ROOT / "quantplay" / ".cache"


def _minute_to_int(hhmm: str) -> int:
    try:
        h, m = hhmm.split(":")[:2]
        return int(h) * 60 + int(m)
    except Exception:
        return -1


def _bare_code(code: Any) -> str:
    s = str(code or "").strip().upper()
    if "." in s:
        return s.split(".")[0]
    if s.startswith(("SH", "SZ", "BJ")) and len(s) >= 8:
        return s[2:8]
    return s[:6]


def _normalize_ts_code(code: Any) -> str:
    s = str(code or "").strip().upper()
    if "." in s and len(s) >= 9:
        return s[:9]
    bare = _bare_code(s)
    if len(bare) != 6 or not bare.isdigit():
        return ""
    if bare.startswith(("6", "9")):
        return f"{bare}.SH"
    if bare.startswith(("0", "2", "3")):
        return f"{bare}.SZ"
    if bare.startswith(("4", "8")):
        return f"{bare}.BJ"
    return f"{bare}.SH"


def _atomic_write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp")
    tmp.write_text(
        json.dumps(store.sanitize(payload), ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    tmp.replace(path)


# ==================== 1. 指数成分股缓存 ====================

def _fetch_constituents_tushare() -> dict[str, list[str]]:
    token = os.environ.get("TUSHARE_TOKEN") or os.environ.get("QP_TUSHARE_TOKEN") or ""
    if not token:
        local_tok = store.ROOT / "quantplay" / "server" / ".local_token"
        if local_tok.is_file():
            token = local_tok.read_text(encoding="utf-8").strip()
    if not token:
        return {}
    try:
        import tushare as ts
        pro = ts.pro_api(token)
    except Exception:
        return {}

    now = dt.datetime.now(CST)
    end_d = now.strftime("%Y%m%d")
    start_d = (now - dt.timedelta(days=45)).strftime("%Y%m%d")
    out: dict[str, list[str]] = {}
    for spec in RESONANCE_INDEXES:
        idx_code = spec["ts_code"]
        try:
            df = pro.index_weight(index_code=idx_code, start_date=start_d, end_date=end_d)
            if df is None or df.empty:
                continue
            latest_td = str(df["trade_date"].astype(str).max())
            sub = df[df["trade_date"].astype(str) == latest_td]
            codes = sorted({_normalize_ts_code(c) for c in sub["con_code"].tolist() if _normalize_ts_code(c)})
            if len(codes) >= 30:
                out[idx_code] = codes
        except Exception:
            continue
    return out


def _fetch_constituents_akshare(missing_codes: list[str]) -> dict[str, list[str]]:
    if not missing_codes:
        return {}
    try:
        import akshare as ak
    except Exception:
        return {}
    out: dict[str, list[str]] = {}
    for idx_code in missing_codes:
        bare = idx_code.split(".")[0]
        df = None
        try:
            if bare in ("000016", "000300", "000905", "000852", "000688"):
                df = ak.index_stock_cons_csindex(symbol=bare)
            else:
                df = ak.index_stock_cons(symbol=bare)
        except Exception:
            try:
                df = ak.index_stock_cons(symbol=bare)
            except Exception:
                df = None
        if df is None or df.empty:
            continue
        col = next((c for c in df.columns if "成分券代码" in str(c) or "品种代码" in str(c) or "code" in str(c).lower()), None)
        if not col:
            continue
        codes = sorted({_normalize_ts_code(c) for c in df[col].tolist() if _normalize_ts_code(c)})
        if len(codes) >= 30:
            out[idx_code] = codes
    return out


def load_index_constituents(force_refresh: bool = False, allow_network: bool = True) -> dict[str, Any]:
    """加载 6 大宽基指数成分股（7 天磁盘缓存，离线时自动降级返回缓存或空结构）。"""
    with _const_lock:
        disk_data: dict[str, Any] | None = None
        if CONSTITUENTS_FILE.is_file():
            try:
                mtime = CONSTITUENTS_FILE.stat().st_mtime
                if _const_mem["mtime"] == mtime and _const_mem["data"] is not None:
                    disk_data = _const_mem["data"]
                else:
                    disk_data = json.loads(CONSTITUENTS_FILE.read_text(encoding="utf-8"))
                    _const_mem["mtime"] = mtime
                    _const_mem["data"] = disk_data
            except Exception:
                disk_data = None

        if disk_data and not force_refresh:
            updated_at = str(disk_data.get("updated_at") or "")
            fresh = False
            try:
                ts_dt = dt.datetime.fromisoformat(updated_at)
                if ts_dt.tzinfo is None:
                    ts_dt = ts_dt.replace(tzinfo=CST)
                fresh = (dt.datetime.now(CST) - ts_dt).days < CONSTITUENTS_TTL_DAYS
            except Exception:
                fresh = False
            covered = sum(1 for s in RESONANCE_INDEXES if len((disk_data.get("constituents") or {}).get(s["ts_code"], [])) >= 30)
            if fresh and covered >= len(RESONANCE_INDEXES):
                return disk_data

        if not allow_network:
            return disk_data or {"updated_at": None, "constituents": {}, "union": []}

    # Network fetch outside lock
    fetched: dict[str, list[str]] = {}
    fetched.update(_fetch_constituents_tushare())
    missing = [s["ts_code"] for s in RESONANCE_INDEXES if s["ts_code"] not in fetched]
    if missing:
        fetched.update(_fetch_constituents_akshare(missing))

    existing_map = (disk_data or {}).get("constituents") or {}
    merged: dict[str, list[str]] = {}
    for s in RESONANCE_INDEXES:
        code = s["ts_code"]
        if fetched.get(code):
            merged[code] = fetched[code]
        elif existing_map.get(code):
            merged[code] = existing_map[code]

    if not merged:
        return disk_data or {"updated_at": None, "constituents": {}, "union": []}

    union_codes = sorted({c for arr in merged.values() for c in arr})
    payload = {
        "updated_at": dt.datetime.now(CST).isoformat(),
        "counts": {k: len(v) for k, v in merged.items()},
        "union_count": len(union_codes),
        "constituents": merged,
        "union": union_codes,
    }
    try:
        _atomic_write_json(CONSTITUENTS_FILE, payload)
        with _const_lock:
            _const_mem["mtime"] = CONSTITUENTS_FILE.stat().st_mtime
            _const_mem["data"] = payload
    except Exception:
        pass
    return payload


# ==================== 2. 1 分钟轻量盘口切片录制与读取 ====================

def _tape_dir(cache_dir: Path | None = None) -> Path:
    return (cache_dir or default_cache_dir()) / "resonance_tape"


def _daily_dir(cache_dir: Path | None = None) -> Path:
    return (cache_dir or default_cache_dir()) / "resonance_daily"


def _extract_minute_str(snapshot: dict[str, Any]) -> str:
    qt = str(snapshot.get("quote_time") or snapshot.get("collected_at") or "")
    if len(qt) >= 16 and qt[10] in ("T", " "):
        return qt[11:16]
    return dt.datetime.now(CST).strftime("%H:%M")


def record_minute_tape(snapshot: dict[str, Any], cache_dir: Path | None = None) -> dict[str, Any] | None:
    """由盘中 30s 守护进程调用：落盘 1 分钟切片并实时更新当日共振结果。"""
    if not isinstance(snapshot, dict) or snapshot.get("is_auction"):
        return None
    trade_date = str(snapshot.get("trade_date") or "").strip()
    td_key = trade_date.replace("-", "")
    if len(td_key) != 8 or not td_key.isdigit():
        return None

    minute = _extract_minute_str(snapshot)
    if not ("09:30" <= minute <= "11:32" or "13:00" <= minute <= "15:02"):
        return None

    quote_time = str(snapshot.get("quote_time") or snapshot.get("collected_at") or "")
    dedupe_key = f"{minute}|{quote_time}"
    with _tape_write_lock:
        if _last_written_key.get(td_key) == dedupe_key:
            return None

        idx_frame: dict[str, list[Any]] = {}
        for row in snapshot.get("indexes") or []:
            tx = str(row.get("tx_code") or "")
            if tx not in INDEX_BY_TX:
                continue
            price = row.get("price")
            pct = row.get("pct_chg")
            amt = row.get("amount_yi")
            if price is None or pct is None:
                continue
            idx_frame[INDEX_BY_TX[tx]["ts_code"]] = [
                round(float(price), 3),
                round(float(pct), 3),
                round(float(amt or 0.0), 4),
            ]
        if len(idx_frame) < 3:
            return None

        # Only record union of 6 index constituents when known (~1800 stocks), else all active stocks
        const_info = load_index_constituents(force_refresh=False, allow_network=False)
        union_set = set(const_info.get("union") or [])
        stock_frame: dict[str, list[Any]] = {}
        stock_meta: dict[str, list[str]] = {}
        for row in snapshot.get("stocks") or []:
            ts_code = str(row.get("ts_code") or "")
            if not ts_code or not row.get("trading", True):
                continue
            if union_set and ts_code not in union_set:
                continue
            p = row.get("price")
            pct = row.get("pct_chg")
            if p is None or pct is None:
                continue
            stock_frame[ts_code] = [
                round(float(p), 3),
                round(float(pct), 2),
                round(float(row.get("amount_yi") or 0.0), 4),
                str(row.get("limit_status") or ""),
            ]
            stock_meta[ts_code] = [
                str(row.get("name") or ts_code[:6]),
                str(row.get("industry") or "未分类"),
            ]

        tdir = _tape_dir(cache_dir)
        tdir.mkdir(parents=True, exist_ok=True)
        tape_path = tdir / f"{td_key}.jsonl"
        rec = {
            "t": minute,
            "qt": quote_time,
            "idx": idx_frame,
            "stk": stock_frame,
        }
        with tape_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(rec, ensure_ascii=False, separators=(",", ":")) + "\n")

        meta_path = tdir / f"{td_key}_meta.json"
        if stock_meta and (not meta_path.is_file() or minute in ("09:31", "13:01", "15:00")):
            _atomic_write_json(meta_path, stock_meta)

        _last_written_key[td_key] = dedupe_key

        # Retention cleanup
        for old_tape in sorted(tdir.glob("????????.jsonl"))[:-MAX_RETAINED_DAYS]:
            old_tape.unlink(missing_ok=True)
            (tdir / f"{old_tape.stem}_meta.json").unlink(missing_ok=True)

    # Recompute daily resonance snapshot (fast, <30ms)
    return recompute_and_save_daily_resonance(
        trade_date=trade_date,
        cache_dir=cache_dir,
        phase=str(snapshot.get("phase") or "交易中"),
        asof=quote_time,
    )


def load_minute_tape(trade_date: str, cache_dir: Path | None = None) -> tuple[list[dict[str, Any]], dict[str, list[str]]]:
    """读取并按分钟去重（同分钟取最新一条）返回按时间升序排列的分钟帧。"""
    td_key = trade_date.replace("-", "")
    tdir = _tape_dir(cache_dir)
    jsonl_path = tdir / f"{td_key}.jsonl"
    gz_path = tdir / f"{td_key}.jsonl.gz"
    meta_path = tdir / f"{td_key}_meta.json"

    stock_meta: dict[str, list[str]] = {}
    if meta_path.is_file():
        try:
            stock_meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except Exception:
            stock_meta = {}

    target = jsonl_path if jsonl_path.is_file() else (gz_path if gz_path.is_file() else None)
    if target is None:
        return [], stock_meta

    try:
        st = target.stat()
        rev = (st.st_mtime_ns, st.st_size)
        cached = _tape_read_cache.get(str(target))
        if cached and cached[0] == rev:
            return cached[1], stock_meta
    except OSError:
        return [], stock_meta

    by_min: dict[str, dict[str, Any]] = {}
    opener = gzip.open if target.suffix == ".gz" else open
    try:
        with opener(target, "rt", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                except ValueError:
                    continue
                t = str(rec.get("t") or "")
                if len(t) == 5 and ":" in t:
                    by_min[t] = rec
    except Exception:
        return [], stock_meta

    frames = [by_min[k] for k in sorted(by_min.keys())]
    if len(_tape_read_cache) > 8:
        _tape_read_cache.clear()
    _tape_read_cache[str(target)] = (rev, frames)
    return frames, stock_meta


# ==================== 3. 自适应脉冲识别与多指数共振引擎 ====================

def _median(vals: list[float]) -> float:
    return float(statistics.median(vals)) if vals else 0.0


def _mad_sigma(vals: list[float]) -> float:
    if len(vals) < 3:
        return 0.0
    med = _median(vals)
    abs_dev = [abs(v - med) for v in vals]
    return 1.4826 * _median(abs_dev)


def detect_index_pulses(
    bars: list[dict[str, Any]],
    spec: dict[str, Any],
    sigma_prior: float | None = None,
) -> list[dict[str, Any]]:
    """对单个宽基指数的 1 分钟序列识别显著放量向上/向下脉冲波段（动态 2~8 分钟聚合）。

    bars 每项结构: {"t": "13:30", "price": 6200.5, "pct_chg": 0.45, "amount_yi": 1820.4}
    """
    if len(bars) < 4:
        return []

    prior = float(sigma_prior if sigma_prior and sigma_prior > 0 else spec["default_sigma_1m"])
    min_floor = float(spec["min_wave_pct"])

    # 1. Build 1-minute returns & incremental turnover, respecting lunch break
    steps: list[dict[str, Any]] = []
    for i in range(1, len(bars)):
        prev_b = bars[i - 1]
        cur_b = bars[i]
        m_prev = _minute_to_int(prev_b["t"])
        m_cur = _minute_to_int(cur_b["t"])
        gap = m_cur - m_prev
        is_session_break = gap <= 0 or gap > 10  # e.g. 11:30 -> 13:00 (90 min)
        p0 = float(prev_b["price"])
        p1 = float(cur_b["price"])
        if p0 <= 0 or p1 <= 0:
            continue
        ret = (p1 / p0 - 1.0) * 100.0
        a0 = float(prev_b.get("amount_yi") or 0.0)
        a1 = float(cur_b.get("amount_yi") or 0.0)
        # Incremental amount normalized per minute when gap is 2-3 min
        d_amt = max(0.0, a1 - a0) / max(1, min(gap, 5)) if not is_session_break else 0.0
        steps.append({
            "bar_idx": i,
            "prev_bar_idx": i - 1,
            "t": cur_b["t"],
            "t_prev": prev_b["t"],
            "price": p1,
            "prev_price": p0,
            "pct_chg": float(cur_b.get("pct_chg") or 0.0),
            "ret": ret,
            "d_amt": d_amt,
            "session_break": is_session_break,
            "is_opening": cur_b["t"] < "09:36",
        })

    if len(steps) < 3:
        return []

    # 2. Adaptive intraday volatility sigma_i
    normal_rets = [s["ret"] for s in steps if not s["session_break"] and not s["is_opening"]]
    day_mad = _mad_sigma(normal_rets) if len(normal_rets) >= 12 else prior
    sigma_i = max(prior * 0.75, 0.5 * prior + 0.5 * day_mad)

    # 3. Robust rolling volume baseline (past 20 min excluding opening spike)
    for idx, s in enumerate(steps):
        if s["session_break"]:
            s["vol_ratio"] = 0.0
            s["vol_z"] = 0.0
            continue
        lookback: list[float] = []
        j = idx - 1
        while j >= 0 and len(lookback) < 20:
            if not steps[j]["session_break"] and steps[j]["d_amt"] > 0:
                if s["is_opening"] or not steps[j]["is_opening"]:
                    lookback.append(steps[j]["d_amt"])
            j -= 1
        if len(lookback) < 3:
            # Early morning fallback: compare against all available non-zero bars
            lookback = [x["d_amt"] for x in steps[:idx] if x["d_amt"] > 0][-10:]
        if not lookback:
            s["vol_ratio"] = 1.0
            s["vol_z"] = 0.0
        else:
            med = _median(lookback)
            mad = max(_mad_sigma(lookback), 0.25 * med, 1e-6)
            s["vol_ratio"] = s["d_amt"] / max(med, 1e-6)
            s["vol_z"] = (s["d_amt"] - med) / mad

    # 4. Dynamic wave aggregation (2~8 min rolling, or extreme 1-min spike)
    pulses: list[dict[str, Any]] = []
    n = len(steps)
    i = 0
    while i < n:
        s = steps[i]
        if s["session_break"] or abs(s["ret"]) < 0.04:
            i += 1
            continue
        is_vol_seed = s["vol_ratio"] >= 1.50 or s["vol_z"] >= 1.80
        if not is_vol_seed:
            i += 1
            continue

        direction = "up" if s["ret"] > 0 else "down"
        sign = 1.0 if direction == "up" else -1.0
        wave_indices = [i]
        pauses = 0
        j = i + 1
        while j < n and len(wave_indices) < 8:
            nxt = steps[j]
            if nxt["session_break"]:
                break
            signed_ret = sign * nxt["ret"]
            if signed_ret > 0.02 and (nxt["vol_ratio"] >= 1.25 or nxt["vol_z"] >= 1.20 or signed_ret >= sigma_i):
                wave_indices.append(j)
                pauses = 0
                j += 1
            elif signed_ret >= -0.05 and pauses == 0 and j + 1 < n and not steps[j + 1]["session_break"] and (sign * steps[j + 1]["ret"] > 0.04):
                # Allow a single brief pause minute when next minute resumes strongly
                wave_indices.append(j)
                pauses += 1
                j += 1
            else:
                break

        # Trim trailing pause minute if any
        while len(wave_indices) > 1 and sign * steps[wave_indices[-1]]["ret"] <= 0:
            wave_indices.pop()

        first_s = steps[wave_indices[0]]
        last_s = steps[wave_indices[-1]]
        k = len(wave_indices)
        wave_ret = (last_s["price"] / first_s["prev_price"] - 1.0) * 100.0
        abs_ret = abs(wave_ret)
        avg_vol_ratio = sum(steps[idx]["vol_ratio"] for idx in wave_indices) / k
        peak_vol_ratio = max(steps[idx]["vol_ratio"] for idx in wave_indices)
        peak_vol_z = max(steps[idx]["vol_z"] for idx in wave_indices)
        wave_amt_yi = sum(steps[idx]["d_amt"] for idx in wave_indices)
        z_price = abs_ret / (sigma_i * math.sqrt(max(k, 1)))
        is_opening = first_s["is_opening"]

        floor_req = min_floor * (1.35 if is_opening else 1.0)
        vol_req_avg = 1.85 if is_opening else 1.45
        vol_req_peak = 2.05 if is_opening else 1.65

        confirmed = False
        if k >= 2:
            confirmed = (
                abs_ret >= floor_req
                and z_price >= 1.9
                and avg_vol_ratio >= vol_req_avg
                and (peak_vol_ratio >= vol_req_peak or peak_vol_z >= 2.0)
            )
        elif k == 1:
            # Single-minute extreme shock
            confirmed = (
                abs_ret >= floor_req * 1.45
                and z_price >= 2.7
                and peak_vol_ratio >= 2.3
            )

        if confirmed and (sign * wave_ret > 0):
            pulses.append({
                "index_code": spec["ts_code"],
                "tx_code": spec["tx_code"],
                "index_name": spec["name"],
                "cap_group": spec["cap_group"],
                "direction": direction,
                "t_base": first_s["t_prev"],
                "t_start": first_s["t"],
                "t_end": last_s["t"],
                "duration_min": k,
                "start_price": round(first_s["prev_price"], 3),
                "end_price": round(last_s["price"], 3),
                "wave_pct": round(wave_ret, 2),
                "end_day_pct": round(last_s["pct_chg"], 2),
                "avg_vol_ratio": round(avg_vol_ratio, 2),
                "peak_vol_ratio": round(peak_vol_ratio, 2),
                "peak_vol_z": round(peak_vol_z, 2),
                "price_z": round(z_price, 2),
                "sigma_1m": round(sigma_i, 4),
                "wave_amount_yi": round(wave_amt_yi, 2),
                "is_opening": is_opening,
            })
            i = wave_indices[-1] + 1
        else:
            i += 1

    return pulses


_etf_live_lock = threading.Lock()
_etf_live_cache: tuple[float, dict[str, Any]] | None = None


def detect_etf_volume_pulses(
    points: list[dict[str, Any]],
    spec: dict[str, Any],
) -> list[dict[str, Any]]:
    """针对核心宽基 ETF 的 1 分钟分时检测主力/机构放量扫货或放量砸盘脉冲。

    解决「没人能直接买指数，机构/国家队都是扫货宽基 ETF」导致指数层成交额被成分股稀释、
    脉冲长期为 0 的痛点。
    """
    if len(points) < 8:
        return []

    steps: list[dict[str, Any]] = []
    for i in range(1, len(points)):
        prev_p = points[i - 1]
        cur_p = points[i]
        t_prev = str(prev_p.get("t") or "")
        t_cur = str(cur_p.get("t") or "")
        m_prev = _minute_to_int(t_prev)
        m_cur = _minute_to_int(t_cur)
        gap = m_cur - m_prev
        is_break = gap <= 0 or gap > 10
        p0 = float(prev_p.get("price") or 0.0)
        p1 = float(cur_p.get("price") or 0.0)
        if p0 <= 0 or p1 <= 0:
            continue
        vol = float(cur_p.get("vol") or 0.0)
        amt = float(cur_p.get("amount") or 0.0)
        metric_vol = amt if amt > 0 else vol
        ret = (p1 / p0 - 1.0) * 100.0
        steps.append({
            "t": t_cur,
            "t_prev": t_prev,
            "price": p1,
            "prev_price": p0,
            "pct_chg": float(cur_p.get("pct_chg") or 0.0),
            "ret": ret,
            "vol": metric_vol,
            "session_break": is_break,
            "is_opening": t_cur < "09:36",
        })

    if len(steps) < 6:
        return []

    # Robust rolling 20-minute median volume baseline (skip opening 5 minutes for normal session)
    for idx, s in enumerate(steps):
        if s["session_break"] or s["vol"] <= 0:
            s["vol_ratio"] = 0.0
            s["vol_z"] = 0.0
            continue
        lb: list[float] = []
        j = idx - 1
        while j >= 0 and len(lb) < 20:
            if not steps[j]["session_break"] and steps[j]["vol"] > 0:
                if s["is_opening"] or not steps[j]["is_opening"]:
                    lb.append(steps[j]["vol"])
            j -= 1
        if len(lb) < 4:
            lb = [x["vol"] for x in steps[:idx] if x["vol"] > 0][-10:]
        if not lb:
            s["vol_ratio"] = 1.0
            s["vol_z"] = 0.0
        else:
            med = _median(lb)
            mad = max(_mad_sigma(lb), 0.25 * med, 1e-6)
            s["vol_ratio"] = s["vol"] / max(med, 1e-6)
            s["vol_z"] = (s["vol"] - med) / mad

    etf_min_wave = float(spec.get("etf_min_wave_pct") or 0.18)
    sigma_prior = float(spec.get("default_sigma_1m") or 0.08)
    pulses: list[dict[str, Any]] = []
    n = len(steps)
    i = 0
    while i < n:
        s = steps[i]
        if s["session_break"] or s["is_opening"]:
            i += 1
            continue
        # Seed: significant ETF volume surge (>= 2.6x rolling median)
        if s["vol_ratio"] < 2.6:
            i += 1
            continue

        wave = [i]
        j = i + 1
        while j < n and len(wave) < 6:
            nxt = steps[j]
            if nxt["session_break"]:
                break
            if nxt["vol_ratio"] >= 1.8:
                wave.append(j)
                j += 1
            else:
                break

        first_s = steps[wave[0]]
        last_s = steps[wave[-1]]
        k = len(wave)
        wave_ret = (last_s["price"] / first_s["prev_price"] - 1.0) * 100.0
        max_up_ret = max(steps[idx]["ret"] for idx in wave)
        max_dn_ret = min(steps[idx]["ret"] for idx in wave)
        avg_vr = sum(steps[idx]["vol_ratio"] for idx in wave) / k
        peak_vr = max(steps[idx]["vol_ratio"] for idx in wave)
        peak_vz = max(steps[idx]["vol_z"] for idx in wave)

        # Two confirmation modes:
        # (A) Massive institutional ETF sweep / support absorption (peak >= 3.5x)
        # (B) Clear volume-backed directional move (peak >= 2.6x and |wave_ret| >= etf_min_wave)
        is_massive_sweep = peak_vr >= 3.5
        is_dir_surge = peak_vr >= 2.6 and abs(wave_ret) >= etf_min_wave
        if not (is_massive_sweep or is_dir_surge):
            i = wave[-1] + 1
            continue

        # Determine buy vs sell direction (for flat/absorption sweeps, check net ret or strongest tick)
        if wave_ret >= 0.02:
            direction = "up"
        elif wave_ret <= -0.08:
            direction = "down"
        else:
            direction = "up" if abs(max_up_ret) >= abs(max_dn_ret) else "down"

        etf_name = spec.get("etf_name") or spec["name"]
        etf_code = spec.get("etf_code") or spec["ts_code"]
        action_txt = "放量买入" if direction == "up" else "放量砸盘"
        if is_massive_sweep and direction == "up" and wave_ret < etf_min_wave:
            action_txt = "巨量扫货托底"
        trigger_label = f"{etf_name} {peak_vr:.1f}x {action_txt}"

        # Cooldown merge if within 2 minutes of previous same-direction pulse
        if (
            pulses
            and pulses[-1]["direction"] == direction
            and _minute_to_int(first_s["t"]) - _minute_to_int(pulses[-1]["t_end"]) <= 2
        ):
            prev_p = pulses[-1]
            prev_p["t_end"] = last_s["t"]
            prev_p["duration_min"] = max(1, _minute_to_int(prev_p["t_end"]) - _minute_to_int(prev_p["t_start"]) + 1)
            prev_p["end_price"] = round(last_s["price"], 3)
            prev_p["wave_pct"] = round((last_s["price"] / prev_p["start_price"] - 1.0) * 100.0, 2)
            prev_p["peak_vol_ratio"] = round(max(prev_p["peak_vol_ratio"], peak_vr), 2)
            prev_p["avg_vol_ratio"] = round(max(prev_p["avg_vol_ratio"], avg_vr), 2)
            prev_p["trigger_label"] = f"{etf_name} {prev_p['peak_vol_ratio']:.1f}x {action_txt}"
            i = wave[-1] + 1
            continue

        z_price = abs(wave_ret) / (sigma_prior * math.sqrt(max(k, 1)))
        pulses.append({
            "index_code": spec["ts_code"],
            "tx_code": spec["tx_code"],
            "index_name": spec["name"],
            "etf_code": etf_code,
            "etf_name": etf_name,
            "source_type": "etf_volume",
            "trigger_label": trigger_label,
            "cap_group": spec["cap_group"],
            "direction": direction,
            "t_base": first_s["t_prev"],
            "t_start": first_s["t"],
            "t_end": last_s["t"],
            "duration_min": k,
            "start_price": round(first_s["prev_price"], 3),
            "end_price": round(last_s["price"], 3),
            "wave_pct": round(wave_ret, 2),
            "end_day_pct": round(last_s["pct_chg"], 2),
            "avg_vol_ratio": round(avg_vr, 2),
            "peak_vol_ratio": round(peak_vr, 2),
            "peak_vol_z": round(peak_vz, 2),
            "price_z": round(max(z_price, min(4.0, peak_vr / 2.0)), 2),
            "sigma_1m": round(sigma_prior, 4),
            "wave_amount_yi": 0.0,
            "is_opening": False,
        })
        i = wave[-1] + 1

    return pulses


def _fetch_live_etf_pulses(force: bool = False) -> dict[str, Any]:
    """Concurrently fetch 1-min intraday charts for the 6 core broad-base ETFs and detect volume pulses."""
    global _etf_live_cache
    now = time.monotonic()
    if not force:
        with _etf_live_lock:
            if _etf_live_cache and now - _etf_live_cache[0] < 25.0:
                return _etf_live_cache[1]

    from concurrent.futures import ThreadPoolExecutor, as_completed
    from api import resilient_feeds

    pulses: list[dict[str, Any]] = []
    etf_quotes: dict[str, dict[str, Any]] = {}
    latest_td = ""
    latest_min = ""
    max_pts = 0

    def _one(spec: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
        ch = resilient_feeds.fetch_intraday_chart(spec["etf_code"], period="min", force=force)
        return spec, ch

    with ThreadPoolExecutor(max_workers=6) as ex:
        futs = [ex.submit(_one, s) for s in RESONANCE_INDEXES]
        for fut in as_completed(futs):
            try:
                spec, ch = fut.result()
                pts = ch.get("points") or []
                if len(pts) > max_pts:
                    max_pts = len(pts)
                if ch.get("trade_date") and not latest_td:
                    latest_td = str(ch["trade_date"])
                if pts and pts[-1].get("t") and pts[-1]["t"] > latest_min:
                    latest_min = str(pts[-1]["t"])
                etf_quotes[spec["ts_code"]] = {
                    "etf_code": spec["etf_code"],
                    "etf_name": spec["etf_name"],
                    "price": ch.get("price"),
                    "pct_chg": ch.get("pct_chg"),
                }
                pulses.extend(detect_etf_volume_pulses(pts, spec))
            except Exception:
                continue

    out = {
        "trade_date": latest_td,
        "latest_minute": latest_min,
        "points_count": max_pts,
        "pulses": pulses,
        "etf_quotes": etf_quotes,
    }
    with _etf_live_lock:
        _etf_live_cache = (now, out)
    return out


def _style_tag_for_indexes(index_pulses: list[dict[str, Any]]) -> str:
    caps = {p["cap_group"] for p in index_pulses}
    codes = {p["index_code"] for p in index_pulses}
    if len(codes) == 1:
        return f"{index_pulses[0]['index_name']}独立脉冲"
    if "large" in caps and ("small" in caps or "growth" in caps):
        return "全市场大小盘共振"
    if caps == {"large"}:
        return "大盘蓝筹权重共振"
    if caps == {"growth"}:
        return "双创科技成长共振"
    if caps.issubset({"mid", "small", "growth"}):
        return "中小盘成长共振"
    return "多宽基同向共振"


def merge_resonance_events(single_pulses: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """将同方向、时间窗口重叠（允许 ±1 分钟错峰）的单指数脉冲合并为共振事件并评定置信度。"""
    if not single_pulses:
        return []

    events: list[dict[str, Any]] = []
    for direction in ("up", "down"):
        sub = [p for p in single_pulses if p["direction"] == direction]
        sub.sort(key=lambda x: (_minute_to_int(x["t_start"]), _minute_to_int(x["t_end"])))
        groups: list[list[dict[str, Any]]] = []
        for pulse in sub:
            ps = _minute_to_int(pulse["t_start"])
            pe = _minute_to_int(pulse["t_end"])
            placed = False
            for grp in groups:
                gs = min(_minute_to_int(x["t_start"]) for x in grp)
                ge = max(_minute_to_int(x["t_end"]) for x in grp)
                # Overlap with +-1 minute tolerance
                if ps <= ge + 1 and pe >= gs - 1:
                    # Avoid duplicate same index in one event unless contiguous
                    if all(x["index_code"] != pulse["index_code"] for x in grp):
                        grp.append(pulse)
                        placed = True
                        break
            if not placed:
                groups.append([pulse])

        for grp in groups:
            grp.sort(key=lambda x: abs(x["wave_pct"]), reverse=True)
            t_base = min((x["t_base"] for x in grp), key=_minute_to_int)
            t_start = min((x["t_start"] for x in grp), key=_minute_to_int)
            t_end = max((x["t_end"] for x in grp), key=_minute_to_int)
            dur = max(1, _minute_to_int(t_end) - _minute_to_int(t_start) + 1)
            cnt = len(grp)
            avg_vol = sum(x["avg_vol_ratio"] for x in grp) / cnt
            avg_pz = sum(x["price_z"] for x in grp) / cnt
            caps = {x["cap_group"] for x in grp}
            cross_cap = ("large" in caps) and bool(caps & {"mid", "small", "growth"})

            if cnt >= 3:
                level = "L3"
                base_score = 84 + min(10, (cnt - 3) * 3) + (3 if cross_cap else 0)
            elif cnt == 2:
                level = "L2"
                base_score = 66 + (4 if cross_cap else 0)
            else:
                level = "L1"
                base_score = 48

            bonus = min(10, int(max(0.0, avg_vol - 1.6) * 4 + max(0.0, avg_pz - 2.2) * 2.5))
            score = min(99, max(45, base_score + bonus))
            if any(x.get("is_opening") for x in grp) and cnt == 1:
                score = max(42, score - 6)

            eid = f"{direction}_{t_start.replace(':', '')}_{t_end.replace(':', '')}_{cnt}"
            etf_triggers = [
                x["trigger_label"]
                for x in grp
                if x.get("trigger_label")
            ]
            events.append({
                "event_id": eid,
                "direction": direction,
                "t_base": t_base,
                "t_start": t_start,
                "t_end": t_end,
                "duration_min": dur,
                "resonance_count": cnt,
                "confidence_level": level,
                "confidence_score": score,
                "style_tag": _style_tag_for_indexes(grp),
                "is_opening": all(x.get("is_opening") for x in grp),
                "lead_index": grp[0]["index_name"],
                "lead_index_code": grp[0]["index_code"],
                "lead_etf_code": grp[0].get("etf_code"),
                "lead_etf_name": grp[0].get("etf_name"),
                "etf_triggers": etf_triggers,
                "lead_wave_pct": grp[0]["wave_pct"],
                "avg_vol_ratio": round(avg_vol, 2),
                "avg_price_z": round(avg_pz, 2),
                "indexes": grp,
            })

    events.sort(key=lambda x: (_minute_to_int(x["t_end"]), x["confidence_score"]), reverse=True)
    return events


# ==================== 4. 成分股情绪载体与逆势抗跌提取 ====================

def extract_event_carriers(
    event: dict[str, Any],
    frames_by_min: dict[str, dict[str, Any]],
    latest_frame: dict[str, Any],
    constituents_map: dict[str, list[str]],
    stock_meta: dict[str, list[str]],
    top_n: int = 10,
) -> dict[str, Any]:
    """根据共振事件起止时间，对参与指数的成分股计算区间涨跌幅、封板状态及收盘/当前验证。"""
    sorted_mins = sorted(frames_by_min.keys())
    if not sorted_mins:
        return {
            "top_carriers": [],
            "sealed_carriers": [],
            "limit_down_or_broken": [],
            "resilient_carriers": [],
            "constituent_count": 0,
        }

    def _pick_frame(target_min: str) -> dict[str, Any]:
        if target_min in frames_by_min:
            return frames_by_min[target_min]
        t_val = _minute_to_int(target_min)
        best = min(sorted_mins, key=lambda m: abs(_minute_to_int(m) - t_val))
        return frames_by_min[best]

    f_base = _pick_frame(event["t_base"])
    f_end = _pick_frame(event["t_end"])
    stk_base = f_base.get("stk") or {}
    stk_end = f_end.get("stk") or {}
    stk_latest = latest_frame.get("stk") or {}

    # Map stock -> list of participating index names
    stock_to_indexes: dict[str, list[str]] = {}
    for idx_pulse in event.get("indexes") or []:
        ic = idx_pulse["index_code"]
        iname = idx_pulse["index_name"]
        for c in constituents_map.get(ic) or []:
            stock_to_indexes.setdefault(c, []).append(iname)

    # Fallback if constituents not loaded yet: use all stocks in frames
    if not stock_to_indexes:
        for c in stk_end.keys():
            stock_to_indexes[c] = [event.get("lead_index") or "全市场"]

    rows: list[dict[str, Any]] = []
    for ts_code, idx_names in stock_to_indexes.items():
        b_rec = stk_base.get(ts_code)
        e_rec = stk_end.get(ts_code)
        if not b_rec or not e_rec:
            continue
        p0, pct0, amt0, st0 = float(b_rec[0]), float(b_rec[1]), float(b_rec[2]), str(b_rec[3] or "")
        p1, pct1, amt1, st1 = float(e_rec[0]), float(e_rec[1]), float(e_rec[2]), str(e_rec[3] or "")
        if p0 <= 0 or p1 <= 0:
            continue
        interval_pct = round((p1 / p0 - 1.0) * 100.0, 2)
        interval_amt = round(max(0.0, amt1 - amt0), 3)

        l_rec = stk_latest.get(ts_code) or e_rec
        p_latest, pct_latest, st_latest = float(l_rec[0]), float(l_rec[1]), str(l_rec[3] or "")

        meta = stock_meta.get(ts_code) or [ts_code[:6], "未分类"]
        hit_up_in_wave = (st1 == "U" and st0 != "U")
        still_sealed = (st_latest == "U")
        hit_down_in_wave = (st1 == "D" and st0 != "D")
        broken_in_wave = (st0 == "U" and st1 != "U")

        rows.append({
            "ts_code": ts_code,
            "code": ts_code[:6],
            "name": meta[0],
            "industry": meta[1],
            "indexes": idx_names,
            "interval_pct": interval_pct,
            "interval_amount_yi": interval_amt,
            "start_pct": round(pct0, 2),
            "end_pct": round(pct1, 2),
            "latest_pct": round(pct_latest, 2),
            "end_price": round(p1, 2),
            "latest_price": round(p_latest, 2),
            "status_at_start": st0,
            "status_at_end": st1,
            "status_latest": st_latest,
            "hit_limit_up_in_wave": hit_up_in_wave,
            "still_sealed_latest": still_sealed,
            "hit_limit_down_in_wave": hit_down_in_wave,
            "broken_in_wave": broken_in_wave,
        })

    direction = event["direction"]
    if direction == "up":
        top_carriers = sorted(
            rows,
            key=lambda r: (r["interval_pct"], 1 if r["hit_limit_up_in_wave"] else 0, r["interval_amount_yi"]),
            reverse=True,
        )[:top_n]
        sealed_carriers = sorted(
            [r for r in rows if r["hit_limit_up_in_wave"]],
            key=lambda r: (1 if r["still_sealed_latest"] else 0, r["interval_pct"], r["interval_amount_yi"]),
            reverse=True,
        )[:20]
        return {
            "constituent_count": len(rows),
            "top_carriers": top_carriers,
            "sealed_carriers": sealed_carriers,
            "limit_down_or_broken": [],
            "resilient_carriers": [],
        }

    # Downward pulse: both drag/panic carriers AND counter-trend resilient carriers
    top_carriers = sorted(
        rows,
        key=lambda r: (r["interval_pct"], -r["interval_amount_yi"]),
    )[:top_n]
    limit_down_or_broken = sorted(
        [r for r in rows if r["hit_limit_down_in_wave"] or r["broken_in_wave"]],
        key=lambda r: (1 if r["hit_limit_down_in_wave"] else 0, -r["interval_pct"]),
        reverse=True,
    )[:20]
    resilient_carriers = sorted(
        [r for r in rows if r["interval_pct"] > 0.15],
        key=lambda r: (r["interval_pct"], 1 if r["hit_limit_up_in_wave"] else 0, r["interval_amount_yi"]),
        reverse=True,
    )[:top_n]
    return {
        "constituent_count": len(rows),
        "top_carriers": top_carriers,
        "sealed_carriers": [],
        "limit_down_or_broken": limit_down_or_broken,
        "resilient_carriers": resilient_carriers,
    }


# ==================== 5. 全天汇总计算与对外查询 ====================

def compute_daily_resonance(
    trade_date: str,
    frames: list[dict[str, Any]],
    stock_meta: dict[str, list[str]],
    constituents_map: dict[str, list[str]],
    phase: str = "盘后复盘",
    asof: str = "",
) -> dict[str, Any]:
    """根据完整或实时 1 分钟帧序列计算当日全部宽基脉冲、共振事件与情绪载体。"""
    frames_by_min = {f["t"]: f for f in frames if f.get("t")}
    latest_frame = frames[-1] if frames else {}

    single_pulses: list[dict[str, Any]] = []
    index_overview: list[dict[str, Any]] = []

    for spec in RESONANCE_INDEXES:
        ts_code = spec["ts_code"]
        bars: list[dict[str, Any]] = []
        for f in frames:
            rec = (f.get("idx") or {}).get(ts_code)
            if not rec or len(rec) < 3:
                continue
            bars.append({
                "t": f["t"],
                "price": float(rec[0]),
                "pct_chg": float(rec[1]),
                "amount_yi": float(rec[2]),
            })
        pulses = detect_index_pulses(bars, spec)
        single_pulses.extend(pulses)
        last_bar = bars[-1] if bars else None
        last_pulse = pulses[-1] if pulses else None
        index_overview.append({
            "ts_code": ts_code,
            "tx_code": spec["tx_code"],
            "name": spec["name"],
            "cap_group": spec["cap_group"],
            "constituent_count": len(constituents_map.get(ts_code) or []),
            "price": last_bar["price"] if last_bar else None,
            "pct_chg": last_bar["pct_chg"] if last_bar else None,
            "amount_yi": last_bar["amount_yi"] if last_bar else None,
            "up_pulses": sum(1 for p in pulses if p["direction"] == "up"),
            "down_pulses": sum(1 for p in pulses if p["direction"] == "down"),
            "last_pulse": {
                "direction": last_pulse["direction"],
                "t_start": last_pulse["t_start"],
                "t_end": last_pulse["t_end"],
                "wave_pct": last_pulse["wave_pct"],
            } if last_pulse else None,
        })

    events = merge_resonance_events(single_pulses)
    for ev in events:
        carriers = extract_event_carriers(ev, frames_by_min, latest_frame, constituents_map, stock_meta)
        ev.update(carriers)

    up_events = [e for e in events if e["direction"] == "up"]
    down_events = [e for e in events if e["direction"] == "down"]
    l3_events = [e for e in events if e["confidence_level"] == "L3"]
    l2_events = [e for e in events if e["confidence_level"] == "L2"]

    return {
        "trade_date": trade_date,
        "asof": asof or (latest_frame.get("qt") if latest_frame else "") or "",
        "phase": phase,
        "tape_minutes": len(frames),
        "latest_minute": latest_frame.get("t") if latest_frame else None,
        "constituents_ready": sum(1 for s in RESONANCE_INDEXES if len(constituents_map.get(s["ts_code"]) or []) >= 30),
        "summary": {
            "total_events": len(events),
            "up_events": len(up_events),
            "down_events": len(down_events),
            "l3_events": len(l3_events),
            "l2_events": len(l2_events),
            "total_sealed_carriers": sum(len(e.get("sealed_carriers") or []) for e in up_events),
        },
        "indexes": index_overview,
        "events": events,
        "methodology": {
            "window": "1 分钟切片动态滚动聚合（2~8 分钟波段，跨午休自动分段）",
            "volume_rule": "区间增量成交额较前 20 分钟滑动中位数放量 ≥ 1.6x 且峰值 ≥ 1.8x（或稳健 Z ≥ 2.2）",
            "momentum_rule": "按各指数自适应 1 分钟波动率标准化 |Δr|/(σ·√k) ≥ 2.2，叠加下限（上证50/沪深300 ≥ 0.25%，中证500/1000/创指/科创50 ≥ 0.38%~0.48%）",
            "confidence_rule": "L1 单指数脉冲 | L2 2 指数同向重叠共振 | L3 ≥3 指数强共振（跨大小盘额外加权）",
        },
    }


def recompute_and_save_daily_resonance(
    trade_date: str,
    cache_dir: Path | None = None,
    phase: str = "交易中",
    asof: str = "",
) -> dict[str, Any]:
    frames, stock_meta = load_minute_tape(trade_date, cache_dir=cache_dir)
    const_info = load_index_constituents(force_refresh=False, allow_network=False)
    constituents_map = const_info.get("constituents") or {}
    payload = compute_daily_resonance(
        trade_date=trade_date,
        frames=frames,
        stock_meta=stock_meta,
        constituents_map=constituents_map,
        phase=phase,
        asof=asof,
    )
    ddir = _daily_dir(cache_dir)
    td_key = trade_date.replace("-", "")
    _atomic_write_json(ddir / f"{td_key}.json", payload)
    _atomic_write_json((cache_dir or default_cache_dir()) / "resonance-latest.json", payload)

    # Retention cleanup
    for old_f in sorted(ddir.glob("????????.json"))[:-MAX_RETAINED_DAYS]:
        old_f.unlink(missing_ok=True)
    return payload


def list_available_dates(cache_dir: Path | None = None) -> list[str]:
    ddir = _daily_dir(cache_dir)
    if not ddir.is_dir():
        return []
    dates: list[str] = []
    for p in sorted(ddir.glob("????????.json"), reverse=True):
        s = p.stem
        if len(s) == 8 and s.isdigit():
            dates.append(f"{s[:4]}-{s[4:6]}-{s[6:8]}")
    return dates


def _read_daily_file(path: Path) -> dict[str, Any] | None:
    if not path.is_file():
        return None
    try:
        st = path.stat()
        rev = (st.st_mtime_ns, st.st_size)
        hit = _daily_read_cache.get(str(path))
        if hit and hit[0] == rev:
            return hit[1]
        data = json.loads(path.read_text(encoding="utf-8"))
        if len(_daily_read_cache) > 12:
            _daily_read_cache.clear()
        _daily_read_cache[str(path)] = (rev, data)
        return data
    except Exception:
        return None


def get_resonance_payload(
    trade_date: str | None = None,
    direction: str | None = None,
    index_code: str | None = None,
    min_level: str | None = None,
    cache_dir: Path | None = None,
) -> dict[str, Any]:
    """API 读取入口：读取当日/指定交易日的指数共振结果，并融合当前实时指数行情。"""
    cdir = cache_dir or default_cache_dir()
    available = list_available_dates(cdir)
    target_data: dict[str, Any] | None = None

    if trade_date:
        td_key = trade_date.replace("-", "")
        target_data = _read_daily_file(_daily_dir(cdir) / f"{td_key}.json")
    else:
        target_data = _read_daily_file(cdir / "resonance-latest.json")
        if target_data is None and available:
            td_key = available[0].replace("-", "")
            target_data = _read_daily_file(_daily_dir(cdir) / f"{td_key}.json")

    if target_data is None:
        # Build clean empty payload with live index quotes if available
        live_snap = _read_daily_file(cdir / "market-live.json") or {}
        live_idx_map = {str(r.get("tx_code") or ""): r for r in (live_snap.get("indexes") or [])}
        const_info = load_index_constituents(force_refresh=False, allow_network=False)
        cmap = const_info.get("constituents") or {}
        idx_list = []
        for spec in RESONANCE_INDEXES:
            lr = live_idx_map.get(spec["tx_code"]) or {}
            idx_list.append({
                "ts_code": spec["ts_code"],
                "tx_code": spec["tx_code"],
                "name": spec["name"],
                "cap_group": spec["cap_group"],
                "constituent_count": len(cmap.get(spec["ts_code"]) or []),
                "price": lr.get("price"),
                "pct_chg": lr.get("pct_chg"),
                "amount_yi": lr.get("amount_yi"),
                "up_pulses": 0,
                "down_pulses": 0,
                "last_pulse": None,
            })
        target_data = {
            "trade_date": live_snap.get("trade_date") or dt.datetime.now(CST).strftime("%Y-%m-%d"),
            "asof": live_snap.get("quote_time") or "",
            "phase": live_snap.get("phase") or "等待盘中采集",
            "tape_minutes": 0,
            "latest_minute": None,
            "constituents_ready": sum(1 for s in RESONANCE_INDEXES if len(cmap.get(s["ts_code"]) or []) >= 30),
            "summary": {
                "total_events": 0,
                "up_events": 0,
                "down_events": 0,
                "l3_events": 0,
                "l2_events": 0,
                "total_sealed_carriers": 0,
            },
            "indexes": idx_list,
            "events": [],
            "methodology": {
                "window": "1 分钟切片动态滚动聚合（2~8 分钟波段，跨午休自动分段）",
                "volume_rule": "区间增量成交额较前 20 分钟滑动中位数放量 ≥ 1.6x 且峰值 ≥ 1.8x（或稳健 Z ≥ 2.2）",
                "momentum_rule": "按各指数自适应 1 分钟波动率标准化 |Δr|/(σ·√k) ≥ 2.2，叠加下限（上证50/沪深300 ≥ 0.25%，中证500/1000/创指/科创50 ≥ 0.38%~0.48%）",
                "confidence_rule": "L1 单指数脉冲 | L2 2 指数同向重叠共振 | L3 ≥3 指数强共振（跨大小盘额外加权）",
            },
        }

    # Overlay live 6-core-ETF volume pulses for today's session (dual-track: ETF sweep + index resonance)
    today_str = dt.datetime.now(CST).strftime("%Y-%m-%d")
    is_today_view = (not trade_date) or (trade_date == today_str)
    if is_today_view:
        try:
            etf_live = _fetch_live_etf_pulses(force=False)
            etf_pulses = etf_live.get("pulses") or []
            if etf_pulses:
                # Combine existing index pulses + live ETF volume pulses (dedupe same index within +-2 min)
                existing_single: list[dict[str, Any]] = []
                for ev in target_data.get("events") or []:
                    for p in ev.get("indexes") or []:
                        if p.get("source_type") != "etf_volume":
                            existing_single.append(dict(p))

                merged_single = list(existing_single)
                for ep in etf_pulses:
                    es = _minute_to_int(ep["t_start"])
                    ee = _minute_to_int(ep["t_end"])
                    matched = None
                    for ex_p in merged_single:
                        if ex_p.get("index_code") == ep["index_code"] and ex_p.get("direction") == ep["direction"]:
                            if _minute_to_int(ex_p["t_start"]) <= ee + 2 and _minute_to_int(ex_p["t_end"]) >= es - 2:
                                matched = ex_p
                                break
                    if matched is not None:
                        matched["etf_code"] = ep["etf_code"]
                        matched["etf_name"] = ep["etf_name"]
                        matched["trigger_label"] = ep["trigger_label"]
                        matched["peak_vol_ratio"] = max(float(matched.get("peak_vol_ratio") or 0), float(ep["peak_vol_ratio"]))
                    else:
                        merged_single.append(ep)

                rebuilt_events = merge_resonance_events(merged_single)
                # Extract carriers from today's tape if available
                td_for_tape = str(target_data.get("trade_date") or etf_live.get("trade_date") or today_str)
                frames, stock_meta = load_minute_tape(td_for_tape, cache_dir=cdir)
                frames_by_min = {f["t"]: f for f in frames if f.get("t")}
                latest_frame = frames[-1] if frames else {}
                cmap = (load_index_constituents(force_refresh=False, allow_network=False).get("constituents") or {})
                for ev in rebuilt_events:
                    ev.update(
                        extract_event_carriers(
                            event=ev,
                            frames_by_min=frames_by_min,
                            latest_frame=latest_frame,
                            constituents_map=cmap,
                            stock_meta=stock_meta,
                            top_n=10,
                        )
                    )

                # Update summary & per-index counts
                idx_cards = [dict(x) for x in (target_data.get("indexes") or [])]
                etf_q = etf_live.get("etf_quotes") or {}
                for card in idx_cards:
                    tc = card.get("ts_code")
                    spec_m = INDEX_BY_TS.get(tc)
                    if spec_m:
                        card["etf_code"] = spec_m.get("etf_code")
                        card["etf_name"] = spec_m.get("etf_name")
                    if tc in etf_q:
                        card["etf_pct_chg"] = etf_q[tc].get("pct_chg")
                    card["up_pulses"] = sum(1 for p in merged_single if p.get("index_code") == tc and p.get("direction") == "up")
                    card["down_pulses"] = sum(1 for p in merged_single if p.get("index_code") == tc and p.get("direction") == "down")

                target_data = {
                    **target_data,
                    "trade_date": target_data.get("trade_date") or etf_live.get("trade_date") or today_str,
                    "tape_minutes": max(int(target_data.get("tape_minutes") or 0), int(etf_live.get("points_count") or 0)),
                    "latest_minute": target_data.get("latest_minute") or etf_live.get("latest_minute"),
                    "indexes": idx_cards,
                    "events": rebuilt_events,
                    "summary": {
                        "total_events": len(rebuilt_events),
                        "up_events": sum(1 for e in rebuilt_events if e["direction"] == "up"),
                        "down_events": sum(1 for e in rebuilt_events if e["direction"] == "down"),
                        "l3_events": sum(1 for e in rebuilt_events if e["confidence_level"] == "L3"),
                        "l2_events": sum(1 for e in rebuilt_events if e["confidence_level"] == "L2"),
                        "total_sealed_carriers": sum(len(e.get("sealed_carriers") or []) for e in rebuilt_events),
                    },
                    "methodology": {
                        **(target_data.get("methodology") or {}),
                        "volume_rule": "双轨监测：6 大核心宽基 ETF（510050/510300/510500/512100/159915/588000）1 分钟放量 ≥ 2.6x~3.5x 扫货/托底脉冲 + 宽基指数放量动量共振",
                    },
                }
        except Exception:
            pass

    # Filter copy
    result = dict(target_data)
    events = list(result.get("events") or [])
    if direction in ("up", "down"):
        events = [e for e in events if e.get("direction") == direction]
    if index_code:
        norm = index_code.strip().upper()
        events = [
            e for e in events
            if any(p.get("index_code") == norm or p.get("index_name") == index_code for p in (e.get("indexes") or []))
        ]
    if min_level in ("L2", "L3"):
        allowed = {"L3"} if min_level == "L3" else {"L2", "L3"}
        events = [e for e in events if e.get("confidence_level") in allowed]

    result["events"] = events
    result["available_dates"] = available
    return store.sanitize(result)
