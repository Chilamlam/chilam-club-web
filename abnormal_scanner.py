"""Full-market A-share severe abnormal fluctuation scanner (沪/深主板、创业板、科创板、北交所).

Replicates official exchange abnormal price-deviation rules across all ~5,300 A-share stocks:
  - 沪主板 (600/601/603/605.SH): ±10%, benchmark 000002.SH, 3d ±20%, 10d 4x same-dir / 10d 100% / 30d 200%
  - 深主板 (000/001/002/003.SZ): ±10%, benchmark 399107.SZ, 3d ±20%, 10d 4x same-dir / 10d 100% / 30d 200%
  - 创业板 (300/301.SZ):         ±20%, benchmark 399102.SZ, 3d ±30%, 10d 3x same-dir / 10d 100% / 30d 200%
  - 科创板 (688/689.SH):         ±20%, benchmark 000688.SH, 3d ±30%, 10d 3x same-dir / 10d 100% / 30d 200%
  - 北交所 (920/83/87/43.BJ):    ±30%, benchmark 899050.BJ, 3d ±40%, 10d 3x same-dir / 10d 100% / 30d 200%

Uses an incremental 45-trading-day local cache so daily EOD updates cost only 2 Tushare
market calls + 5 tiny index calls (~2s total) instead of re-fetching full history.
All calculations are based solely on public exchange rules and price history; not regulatory decisions.
"""
from __future__ import annotations

from decimal import Decimal, ROUND_HALF_UP
import datetime as dt
import json
import math
import os
from pathlib import Path
import re
import threading
import time
from typing import Any

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / "data" / "speculation"
OUT_PATH = DATA_DIR / "abnormal_monitor.json"
HIST_CACHE_PATH = DATA_DIR / "abn_market_cache.csv.gz"
IDX_CACHE_PATH = DATA_DIR / "abn_index_cache.json"

BENCHMARKS = {
    "000002.SH": "上证A指",
    "399107.SZ": "深证A指",
    "399102.SZ": "创业板综",
    "000688.SH": "科创50",
    "899050.BJ": "北证50",
}

_BENCHMARK_TX_CODES = {
    "000002.SH": "sh000002",
    "399107.SZ": "sz399107",
    "399102.SZ": "sz399102",
    "000688.SH": "sh000688",
    "899050.BJ": "bj899050",
}
_TX_TO_BENCHMARK = {v: k for k, v in _BENCHMARK_TX_CODES.items()}

RULES_NOTE = (
    "对照沪/深主板(10日100%/30日200%/10日4次20%异动)、"
    "创业板/科创板(10日100%/30日200%/10日3次30%异动)、"
    "北交所(10日100%/30日200%/10日3次40%异动)客观公开规则推演"
    "（区分沪市3日逐日偏离累加与10日/30日独立重置、深市区间复利与同步清零）；不构成监管认定或买卖建议。"
)

LOOKBACK_DAYS = 45
RECENT_TRIGGER_DAYS = 15

_CACHE_LOCK = threading.Lock()
_HIST_MEMO: dict[str, Any] = {"rev": None, "data": None}
_LIVE_BENCH_MEMO: dict[str, Any] = {"date": "", "is_closing": False, "ts": 0.0, "values": {}}
_OVERLAY_MEMO: dict[str, Any] = {"key": None, "ts": 0.0, "has_fallback": False, "payload": None}


def board_rules(ts_code: str, name: str = "") -> dict[str, Any] | None:
    """Return exchange rules for a stock, or None for ST/delisting/unsupported tickers.

    Exchange differences encoded here:
    - SSE (沪主板 / 科创板):
        * `ordinary_sum_mode=True`: 3-day ordinary deviation uses arithmetic sum of daily deviations.
        * `reset_independent=True`: 10d-100%, 30d-200%, and 10d same-dir counts reset independently
          on trigger (triggering 10d-100% does NOT wipe the rolling 30d-200% window).
    - SZSE (深主板 / 创业板) & BSE (北交所):
        * `ordinary_sum_mode=False`: 3d/10d/30d all use compound period return difference.
        * `reset_independent=False`: triggering any severe abnormal resets 10d, 30d, and
          ordinary-count windows together from the next session.
    """
    up_name = (name or "").upper()
    if "ST" in up_name or up_name.startswith(("N", "C", "退")):
        return None
    c = str(ts_code or "").upper()
    if c.endswith(".SH"):
        if c.startswith(("600", "601", "603", "605")):
            return {
                "exchange": "SSE",
                "board": "沪主板",
                "limit": 10.0,
                "ordinary": 20.0,
                "count": 4,
                "benchmark": "000002.SH",
                "ordinary_sum_mode": True,
                "reset_independent": True,
            }
        if c.startswith(("688", "689")):
            return {
                "exchange": "SSE",
                "board": "科创板",
                "limit": 20.0,
                "ordinary": 30.0,
                "count": 3,
                "benchmark": "000688.SH",
                "ordinary_sum_mode": True,
                "reset_independent": True,
            }
    elif c.endswith(".SZ"):
        if c.startswith(("000", "001", "002", "003")):
            return {
                "exchange": "SZSE",
                "board": "深主板",
                "limit": 10.0,
                "ordinary": 20.0,
                "count": 4,
                "benchmark": "399107.SZ",
                "ordinary_sum_mode": False,
                "reset_independent": False,
            }
        if c.startswith(("300", "301")):
            return {
                "exchange": "SZSE",
                "board": "创业板",
                "limit": 20.0,
                "ordinary": 30.0,
                "count": 3,
                "benchmark": "399102.SZ",
                "ordinary_sum_mode": False,
                "reset_independent": False,
            }
    elif c.endswith(".BJ"):
        return {
            "exchange": "BSE",
            "board": "北交所",
            "limit": 30.0,
            "ordinary": 40.0,
            "count": 3,
            "benchmark": "899050.BJ",
            "ordinary_sum_mode": False,
            "reset_independent": False,
        }
    return None


def _round_price(val: float) -> float:
    return float(Decimal(str(val)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def _fmt_date(d: str) -> str:
    s = str(d or "").replace("-", "")
    return f"{s[:4]}-{s[4:6]}-{s[6:8]}" if len(s) == 8 else str(d or "")


def _load_tushare_token() -> str:
    tok = os.environ.get("TUSHARE_TOKEN", "").strip()
    if tok:
        return tok
    for p in (Path("/etc/chilam/batch-secrets.json"), ROOT / "batch-secrets.json"):
        if p.exists():
            try:
                sec = json.loads(p.read_text(encoding="utf-8"))
                tok = str(sec.get("TUSHARE_TOKEN") or "").strip()
                if tok:
                    return tok
            except Exception:
                pass
    return ""


def _load_stock_meta(pro) -> dict[str, dict[str, str]]:
    """Map ts_code -> {name, industry, list_date, theme} using local files + Tushare basic."""
    meta: dict[str, dict[str, str]] = {}
    basic_csv = ROOT / "data" / "stock_basic.csv"
    if basic_csv.exists():
        try:
            df = pd.read_csv(basic_csv, dtype=str).fillna("")
            for r in df.to_dict("records"):
                code = str(r.get("ts_code") or "").strip().upper()
                if code:
                    meta[code] = {
                        "name": str(r.get("name") or ""),
                        "industry": str(r.get("industry") or ""),
                        "list_date": str(r.get("list_date") or ""),
                        "theme": "",
                    }
        except Exception:
            pass

    if pro is not None and len(meta) < 4000:
        try:
            df = pro.stock_basic(exchange="", list_status="L", fields="ts_code,name,industry,list_date")
            if df is not None and not df.empty:
                for r in df.to_dict("records"):
                    code = str(r.get("ts_code") or "").strip().upper()
                    if code:
                        meta[code] = {
                            "name": str(r.get("name") or ""),
                            "industry": str(r.get("industry") or ""),
                            "list_date": str(r.get("list_date") or ""),
                            "theme": "",
                        }
        except Exception:
            pass

    # Overlay latest limit-up themes if available
    lt_path = ROOT / "data" / "limit_themes.json"
    if lt_path.exists():
        try:
            lt = json.loads(lt_path.read_text(encoding="utf-8"))
            items = lt.get("items") or lt.get("by_code") or {}
            if isinstance(items, dict):
                for raw_c, info in items.items():
                    if not isinstance(info, dict):
                        continue
                    c = str(raw_c).strip().upper()
                    th = str(info.get("theme") or "").split("+")[0].split("、")[0].strip()
                    if not th or len(th) > 10:
                        continue
                    for k in (c, f"{c}.SH", f"{c}.SZ", f"{c}.BJ"):
                        if k in meta:
                            meta[k]["theme"] = th
        except Exception:
            pass
    return meta


def _update_caches(pro, target_days: list[str]) -> tuple[pd.DataFrame, dict[str, dict[str, float]]]:
    """Incrementally fetch missing trading days for all stocks + 5 benchmark indexes."""
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    keep_set = set(target_days)

    # 1. Stock daily + adj_factor rolling cache
    if HIST_CACHE_PATH.exists():
        try:
            hist = pd.read_csv(HIST_CACHE_PATH, dtype={"trade_date": str, "ts_code": str})
            hist = hist[hist["trade_date"].isin(keep_set)].copy()
        except Exception:
            hist = pd.DataFrame(columns=["trade_date", "ts_code", "close", "pre_close", "pct_chg", "adj_close"])
    else:
        hist = pd.DataFrame(columns=["trade_date", "ts_code", "close", "pre_close", "pct_chg", "adj_close"])

    existing_dates = set(hist["trade_date"].unique()) if not hist.empty else set()
    missing_dates = [d for d in target_days if d not in existing_dates]

    new_frames = []
    if missing_dates:
        print(f"📡 拉取 {len(missing_dates)} 个交易日全市场行情（增量缓存）: {missing_dates[0]} .. {missing_dates[-1]}")
        for idx, dk in enumerate(missing_dates):
            try:
                d_df = pro.daily(trade_date=dk, fields="ts_code,trade_date,close,pre_close,pct_chg")
                if d_df is None or d_df.empty:
                    continue
                a_df = pro.adj_factor(trade_date=dk, fields="ts_code,trade_date,adj_factor")
                if a_df is not None and not a_df.empty:
                    m = d_df.merge(a_df[["ts_code", "adj_factor"]], on="ts_code", how="left")
                    m["adj_factor"] = pd.to_numeric(m["adj_factor"], errors="coerce").fillna(1.0)
                else:
                    m = d_df.copy()
                    m["adj_factor"] = 1.0
                m["close"] = pd.to_numeric(m["close"], errors="coerce")
                m["pre_close"] = pd.to_numeric(m["pre_close"], errors="coerce")
                m["pct_chg"] = pd.to_numeric(m["pct_chg"], errors="coerce")
                m["adj_close"] = m["close"] * m["adj_factor"]
                m = m.dropna(subset=["close", "adj_close"])
                m = m[m["close"] > 0]
                new_frames.append(m[["trade_date", "ts_code", "close", "pre_close", "pct_chg", "adj_close"]])
                if len(missing_dates) > 5 and (idx + 1) % 10 == 0:
                    print(f"   进度 {idx + 1}/{len(missing_dates)} ({dk})")
                if len(missing_dates) > 10:
                    time.sleep(0.12)
            except Exception as e:
                print(f"   ⚠️ {dk} 行情拉取失败: {e}")

    if new_frames:
        hist = pd.concat([hist] + new_frames, ignore_index=True)
        hist = hist.drop_duplicates(subset=["trade_date", "ts_code"], keep="last")
        hist = hist[hist["trade_date"].isin(keep_set)].sort_values(["trade_date", "ts_code"])
        tmp = HIST_CACHE_PATH.with_suffix(".tmp.gz")
        hist.to_csv(tmp, index=False, compression="gzip")
        tmp.replace(HIST_CACHE_PATH)

    # 2. Benchmark index daily cache
    idx_map: dict[str, dict[str, float]] = {}
    if IDX_CACHE_PATH.exists():
        try:
            idx_map = json.loads(IDX_CACHE_PATH.read_text(encoding="utf-8"))
        except Exception:
            idx_map = {}

    start_d, end_d = target_days[0], target_days[-1]
    need_idx_save = False
    for b_code in BENCHMARKS:
        b_series = idx_map.get(b_code) or {}
        if end_d not in b_series or len([d for d in target_days if d in b_series]) < len(target_days) - 2:
            try:
                idf = pro.index_daily(ts_code=b_code, start_date=start_d, end_date=end_d, fields="trade_date,close")
                if idf is not None and not idf.empty:
                    b_series = {
                        str(r["trade_date"]): float(r["close"])
                        for r in idf.to_dict("records")
                        if pd.notna(r.get("close")) and float(r["close"]) > 0
                    }
                    idx_map[b_code] = b_series
                    need_idx_save = True
            except Exception as e:
                print(f"   ⚠️ 基准指数 {b_code} 拉取失败: {e}")
    if need_idx_save:
        tmp_i = IDX_CACHE_PATH.with_suffix(".tmp")
        tmp_i.write_text(json.dumps(idx_map, ensure_ascii=False), encoding="utf-8")
        tmp_i.replace(IDX_CACHE_PATH)

    return hist, idx_map


def _daily_dev(rows: list[dict[str, Any]], k: int) -> float:
    """Single-session deviation (%) on bar `k` vs `k-1` using ex-dividend adjusted close."""
    s_ret = (rows[k]["adj_close"] / rows[k - 1]["adj_close"] - 1.0) * 100.0
    i_ret = (rows[k]["index"] / rows[k - 1]["index"] - 1.0) * 100.0
    return s_ret - i_ret


def _max_dev_window(
    rows: list[dict[str, Any]],
    end: int,
    length: int,
    first: int,
    *,
    sum_mode: bool = False,
) -> tuple[float, int]:
    """Return (max_deviation_pct, base_idx) over eligible suffix windows up to `length`.

    - `sum_mode=False`: compound period return diff `(adj[end]/adj[b]-1) - (idx[end]/idx[b]-1)`.
    - `sum_mode=True` (SSE 3-day ordinary): arithmetic sum of daily deviations `sum_{k=s..end} dev[k]`.
    """
    start_lo = max(1, first, end - length + 1)
    best_dev = -1e9
    best_base = max(0, end - 1)
    if sum_mode:
        acc = 0.0
        for s in range(end, start_lo - 1, -1):
            acc += _daily_dev(rows, s)
            if acc > best_dev:
                best_dev = acc
                best_base = s - 1
        return best_dev, best_base

    last_adj = rows[end]["adj_close"]
    last_ix = rows[end]["index"]
    for s in range(start_lo, end + 1):
        b = s - 1
        s_ret = (last_adj / rows[b]["adj_close"] - 1.0) * 100.0
        i_ret = (last_ix / rows[b]["index"] - 1.0) * 100.0
        dev = s_ret - i_ret
        if dev > best_dev:
            best_dev = dev
            best_base = b
    return best_dev, best_base


def _min_dev_window(
    rows: list[dict[str, Any]],
    end: int,
    length: int,
    first: int,
    *,
    sum_mode: bool = False,
) -> float:
    start_lo = max(1, first, end - length + 1)
    best_dev = 1e9
    if sum_mode:
        acc = 0.0
        for s in range(end, start_lo - 1, -1):
            acc += _daily_dev(rows, s)
            if acc < best_dev:
                best_dev = acc
        return best_dev

    last_adj = rows[end]["adj_close"]
    last_ix = rows[end]["index"]
    for s in range(start_lo, end + 1):
        b = s - 1
        s_ret = (last_adj / rows[b]["adj_close"] - 1.0) * 100.0
        i_ret = (last_ix / rows[b]["index"] - 1.0) * 100.0
        dev = s_ret - i_ret
        if dev < best_dev:
            best_dev = dev
    return best_dev


def _compute_boundary_common(
    rows: list[dict[str, Any]],
    end: int,
    idx_target: float,
    ref_row: dict[str, Any],
    first3: int,
    start_10d: int,
    start_30d: int,
    prior_ord_cnt: int,
    rules: dict[str, Any],
    *,
    n0: int | None = None,
) -> dict[str, Any]:
    """Find the tightest (lowest price) serious trigger boundary on session `end`."""
    ord_th = float(rules["ordinary"])
    same_cnt = int(rules["count"])
    ord_sum_mode = bool(rules.get("ordinary_sum_mode", False))
    candidates: list[dict[str, Any]] = []
    ratio_adj_to_raw = ref_row["close"] / ref_row["adj_close"]

    def _fmt_base_date(b_idx: int) -> str:
        if n0 is not None:
            return _fmt_date(rows[b_idx]["date"]) if b_idx < n0 else f"模拟T+{b_idx - n0 + 1}"
        return rows[b_idx]["date"]

    def scan_compound(length: int, threshold: float, first: int, rule_label: str) -> None:
        start_lo = max(1, first, end - length + 1)
        if start_lo > end:
            return
        best_p = float("inf")
        best_base = start_lo - 1
        for s in range(start_lo, end + 1):
            b = s - 1
            idx_ret = idx_target / rows[b]["index"] - 1.0
            req_adj = rows[b]["adj_close"] * (1.0 + threshold / 100.0 + idx_ret)
            req_raw = req_adj * ratio_adj_to_raw
            if req_raw < best_p:
                best_p = req_raw
                best_base = b
        if math.isfinite(best_p) and best_p > 0:
            tick = _round_price(best_p)
            pct = (tick / ref_row["close"] - 1.0) * 100.0
            candidates.append({
                "rule": rule_label,
                "threshold": threshold,
                "trigger_price": tick,
                "trigger_pct": round(pct, 2),
                "base_date": _fmt_base_date(best_base),
                "base_adj": rows[best_base]["adj_close"],
                "base_idx": rows[best_base]["index"],
            })

    def scan_ord_sum(length: int, threshold: float, first: int, rule_label: str) -> None:
        """SSE 3-day ordinary boundary via arithmetic sum of daily deviations."""
        start_lo = max(1, first, end - length + 1)
        if start_lo > end:
            return
        idx_day_ret = (idx_target / ref_row["index"] - 1.0) * 100.0
        best_p = float("inf")
        best_base = end - 1
        prior_sum = 0.0
        # Walk backwards from s = end down to start_lo
        for s in range(end, start_lo - 1, -1):
            if s < end:
                prior_sum += _daily_dev(rows, s)
            req_day_pct = threshold - prior_sum + idx_day_ret
            req_raw = ref_row["close"] * (1.0 + req_day_pct / 100.0)
            if req_raw < best_p:
                best_p = req_raw
                best_base = s - 1
        if math.isfinite(best_p) and best_p > 0:
            tick = _round_price(best_p)
            pct = (tick / ref_row["close"] - 1.0) * 100.0
            candidates.append({
                "rule": rule_label,
                "threshold": threshold,
                "trigger_price": tick,
                "trigger_pct": round(pct, 2),
                "base_date": _fmt_base_date(best_base),
                "base_adj": rows[best_base]["adj_close"],
                "base_idx": rows[best_base]["index"],
            })

    scan_compound(10, 100.0, start_10d, "10日100%")
    scan_compound(30, 200.0, start_30d, "30日200%")
    if prior_ord_cnt >= same_cnt - 1:
        if ord_sum_mode:
            scan_ord_sum(3, ord_th, first3, f"同向异动({same_cnt}次)")
        else:
            scan_compound(3, ord_th, first3, f"同向异动({same_cnt}次)")

    if not candidates:
        return {}
    return min(candidates, key=lambda x: x["trigger_price"])


def _eval_stock_series(
    rows: list[dict[str, Any]],
    rules: dict[str, Any],
    recent_cutoff: str,
) -> dict[str, Any] | None:
    """
    Replay official exchange abnormal fluctuation windows on one stock's aligned daily bars.
    Each row: {date, close, pre_close, pct_chg, adj_close, index}.
    Returns today_watch_info, tomorrow_watch_info, hot_info, and recent_triggers.
    """
    n = len(rows)
    if n < 6:
        return None

    limit_pct = float(rules["limit"])
    ord_th = float(rules["ordinary"])
    same_cnt = int(rules["count"])
    ord_sum_mode = bool(rules.get("ordinary_sum_mode", False))
    reset_indep = bool(rules.get("reset_independent", False))

    ordinary_start = 1
    start_10d = 1
    start_30d = 1
    start_ord_cnt = 1
    ord_triggers: list[int] = []
    recent_triggers: list[dict[str, Any]] = []

    pre_today_state = None
    last_state = None

    for end in range(1, n):
        # Capture pre-today state right before evaluating the final session (for TODAY watch!)
        if end == n - 1:
            prior_ord_cnt_today = sum(1 for pos in ord_triggers if pos >= max(start_ord_cnt, end - 9))
            pre_today_state = {
                "first3": ordinary_start,
                "start_10d": start_10d,
                "start_30d": start_30d,
                "prior_ord_cnt": prior_ord_cnt_today,
            }

        ord_up_dev, _ = _max_dev_window(rows, end, 3, ordinary_start, sum_mode=ord_sum_mode)
        ord_dn_dev = _min_dev_window(rows, end, 3, ordinary_start, sum_mode=ord_sum_mode)
        ord_hit = ord_up_dev >= ord_th - 1e-9
        if ord_hit:
            ord_triggers.append(end)

        ord_cnt_10d = sum(1 for pos in ord_triggers if pos >= max(start_ord_cnt, end - 9))
        dev10, _ = _max_dev_window(rows, end, 10, start_10d, sum_mode=False)
        dev30, _ = _max_dev_window(rows, end, 30, start_30d, sum_mode=False)

        hit_10d = dev10 >= 100.0 - 1e-9
        hit_30d = dev30 >= 200.0 - 1e-9
        hit_cnt = ord_cnt_10d >= same_cnt

        reasons: list[str] = []
        if hit_10d:
            reasons.append("10日100%")
        if hit_30d:
            reasons.append("30日200%")
        if hit_cnt:
            reasons.append(f"同向异动({same_cnt}次)")

        if reasons:
            if rows[end]["date"] >= recent_cutoff:
                next_pct = round(rows[end + 1]["pct_chg"], 2) if end + 1 < n and rows[end + 1]["pct_chg"] is not None else None
                recent_triggers.append({
                    "trigger_date": _fmt_date(rows[end]["date"]),
                    "rule": " / ".join(reasons),
                    "dev_10d": round(dev10, 2),
                    "dev_30d": round(dev30, 2),
                    "trigger_day_pct": round(rows[end]["pct_chg"], 2) if rows[end]["pct_chg"] is not None else None,
                    "next_day_pct": next_pct,
                    "close": round(rows[end]["close"], 2),
                })

            # Reset rules differ by exchange:
            # - SZSE/BSE: any severe trigger resets 10d, 30d, and ordinary-count windows together.
            # - SSE: 10d-100%, 30d-200%, and 10d-count reset independently (10d hit does NOT wipe 30d).
            if reset_indep:
                if hit_10d:
                    start_10d = end + 1
                if hit_30d:
                    start_30d = end + 1
                if hit_cnt:
                    start_ord_cnt = end + 1
                    ord_triggers = []
                if ord_hit or ord_dn_dev <= -ord_th + 1e-9 or hit_cnt:
                    ordinary_start = end + 1
            else:
                start_10d = end + 1
                start_30d = end + 1
                start_ord_cnt = end + 1
                ordinary_start = end + 1
                ord_triggers = []

            next_prior_ord = sum(1 for pos in ord_triggers if pos >= max(start_ord_cnt, n - 9))
            last_state = {
                "dev_10d": round(dev10, 2),
                "dev_30d": round(dev30, 2),
                "ord_cnt_10d": ord_cnt_10d,
                "triggered_today": (end == n - 1),
                "today_reasons": reasons,
                "next_first3": ordinary_start,
                "next_start_10d": start_10d,
                "next_start_30d": start_30d,
                "next_start_ord_cnt": start_ord_cnt,
                "next_prior_ord_cnt": next_prior_ord,
            }
            continue

        if ord_hit or ord_dn_dev <= -ord_th + 1e-9:
            ordinary_start = end + 1

        if end == n - 1:
            next_prior_ord = sum(1 for pos in ord_triggers if pos >= max(start_ord_cnt, n - 9))
            last_state = {
                "dev_10d": round(dev10, 2),
                "dev_30d": round(dev30, 2),
                "ord_cnt_10d": ord_cnt_10d,
                "triggered_today": False,
                "today_reasons": [],
                "next_first3": ordinary_start,
                "next_start_10d": start_10d,
                "next_start_30d": start_30d,
                "next_start_ord_cnt": start_ord_cnt,
                "next_prior_ord_cnt": next_prior_ord,
            }

    if not pre_today_state or not last_state:
        return None

    last = rows[-1]
    prev = rows[-2]

    # 1) Today's boundary (evaluated on final session using today's actual benchmark index)
    today_b = _compute_boundary_common(
        rows=rows,
        end=n - 1,
        idx_target=last["index"],
        ref_row=prev,
        first3=pre_today_state["first3"],
        start_10d=pre_today_state["start_10d"],
        start_30d=pre_today_state["start_30d"],
        prior_ord_cnt=pre_today_state["prior_ord_cnt"],
        rules=rules,
    )
    today_pct = round(last["pct_chg"], 2) if last["pct_chg"] is not None else round((last["close"] / prev["close"] - 1.0) * 100.0, 2)
    if today_b:
        today_room = round(today_b["trigger_pct"] - today_pct, 2)
        today_b["today_room_pct"] = today_room
        today_b["within_limit"] = bool(today_b["trigger_pct"] <= limit_pct + 0.05)

    # 2) Tomorrow's boundary (evaluated on session n with flat benchmark index = last["index"])
    next_b = _compute_boundary_common(
        rows=rows,
        end=n,
        idx_target=last["index"],
        ref_row=last,
        first3=last_state["next_first3"],
        start_10d=last_state["next_start_10d"],
        start_30d=last_state["next_start_30d"],
        prior_ord_cnt=last_state["next_prior_ord_cnt"],
        rules=rules,
    )
    if next_b:
        next_b["next_room_pct"] = next_b["trigger_pct"]
        next_b["within_limit"] = bool(next_b["trigger_pct"] <= limit_pct + 0.05)

    return {
        "close": round(last["close"], 2),
        "prev_close": round(prev["close"], 2),
        "pct_chg": today_pct,
        "adj_close": last["adj_close"],
        "dev_10d": last_state["dev_10d"],
        "dev_30d": last_state["dev_30d"],
        "ord_cnt_10d": last_state["ord_cnt_10d"],
        "same_dir_limit": same_cnt,
        "triggered_today": last_state["triggered_today"],
        "today_reasons": last_state["today_reasons"],
        "today_boundary": today_b,
        "next_boundary": next_b,
        "recent_triggers": recent_triggers,
        "_state": {
            "ordinary_start": last_state["next_first3"],
            "serious_start": last_state["next_start_10d"],
            "start_10d": last_state["next_start_10d"],
            "start_30d": last_state["next_start_30d"],
            "start_ord_cnt": last_state["next_start_ord_cnt"],
            "ord_triggers": list(ord_triggers),
        },
    }


def _limit_up_price(prev_close: float, limit_pct: float) -> float:
    return _round_price(float(Decimal(str(prev_close)) * (Decimal("1") + Decimal(str(limit_pct)) / Decimal("100"))))


def simulate_bypass_plan(
    rows: list[dict[str, Any]],
    rules: dict[str, Any],
    ord_triggers_init: list[int],
    serious_start_init: int,
    ordinary_start_init: int,
    wait_pct: float = 0.0,
    max_wait: int = 5,
    index_pct: float = 0.0,
    max_boards_cap: int = 4,
    start_10d_init: int | None = None,
    start_30d_init: int | None = None,
    start_ord_cnt_init: int | None = None,
) -> dict[str, Any]:
    """Simulate waiting/pressing `x = 0..max_wait` trading days at `wait_pct` daily change,
    then rallying at consecutive limit-ups without triggering severe abnormal fluctuation.

    - Respects SSE vs SZSE exchange differences (3d ordinary sum vs compound; independent 10d/30d reset).
    - Caps board simulation at `max_boards_cap` (default 4, shown as `3板+`) so far-from-redline stocks
      do not produce unrealistic 7-9 board (+99.9%) theoretical roll-off numbers.
    - Returns absolute achievable board counts in `summary`.
    """
    limit_pct = float(rules["limit"])
    ord_th = float(rules["ordinary"])
    same_cnt = int(rules["count"])
    ord_sum_mode = bool(rules.get("ordinary_sum_mode", False))
    n0 = len(rows)
    base_close = float(rows[-1]["close"])

    s10_init = serious_start_init if start_10d_init is None else start_10d_init
    s30_init = serious_start_init if start_30d_init is None else start_30d_init
    scnt_init = serious_start_init if start_ord_cnt_init is None else start_ord_cnt_init

    steps: list[dict[str, Any]] = []
    for x in range(0, max_wait + 1):
        wrows = [dict(r) for r in rows]
        ord_triggers = list(ord_triggers_init)
        s10_start = s10_init
        s30_start = s30_init
        scnt_start = scnt_init
        o_start = ordinary_start_init

        # 1) Simulate x waiting/pressing days
        wait_triggered = False
        for d in range(1, x + 1):
            prev = wrows[-1]
            nxt_close = max(0.01, _round_price(prev["close"] * (1.0 + wait_pct / 100.0)))
            nxt_adj = prev["adj_close"] * (nxt_close / prev["close"])
            nxt_ix = prev["index"] * (1.0 + index_pct / 100.0)
            wrows.append({
                "date": f"W+{d}",
                "close": nxt_close,
                "pre_close": prev["close"],
                "pct_chg": (nxt_close / prev["close"] - 1.0) * 100.0,
                "adj_close": nxt_adj,
                "index": nxt_ix,
            })
            end_i = len(wrows) - 1
            ord_up, _ = _max_dev_window(wrows, end_i, 3, o_start, sum_mode=ord_sum_mode)
            ord_dn = _min_dev_window(wrows, end_i, 3, o_start, sum_mode=ord_sum_mode)
            ord_hit = ord_up >= ord_th - 1e-9
            if ord_hit:
                ord_triggers.append(end_i)
            cnt_10 = sum(1 for pos in ord_triggers if pos >= max(scnt_start, end_i - 9))
            d10, _ = _max_dev_window(wrows, end_i, 10, s10_start, sum_mode=False)
            d30, _ = _max_dev_window(wrows, end_i, 30, s30_start, sum_mode=False)
            if d10 >= 100.0 - 1e-9 or d30 >= 200.0 - 1e-9 or cnt_10 >= same_cnt:
                wait_triggered = True
                break
            if ord_hit or ord_dn <= -ord_th + 1e-9:
                o_start = end_i + 1

        wait_end_close = float(wrows[-1]["close"])
        wait_cum_pct = round((wait_end_close / base_close - 1.0) * 100.0, 2)

        if wait_triggered:
            steps.append({
                "wait_days": x,
                "wait_end_price": round(wait_end_close, 2),
                "wait_cum_pct": wait_cum_pct,
                "max_boards": 0,
                "boards_capped": False,
                "max_safe_pct": 0.0,
                "max_safe_price": round(wait_end_close, 2),
                "from_now_pct": wait_cum_pct,
                "blocking_rule": "横盘期即触异动",
                "blocking_base_date": "",
                "note": "期间已触发异动",
            })
            continue

        # 2) Simulate consecutive limit-up boards starting at x + 1
        max_boards = 0
        boards_capped = False
        blocking_rule = ""
        blocking_base = ""
        max_safe_price = wait_end_close
        prev_ord_before_rally = sum(1 for pos in ord_triggers if pos >= max(scnt_start, len(wrows) - 9))

        for b_step in range(1, max_boards_cap + 1):
            prev = wrows[-1]
            end_i = len(wrows)
            nxt_ix = prev["index"] * (1.0 + index_pct / 100.0)
            prior_ord = sum(1 for pos in ord_triggers if pos >= max(scnt_start, end_i - 9))
            bnd = _compute_boundary_common(
                rows=wrows,
                end=end_i,
                idx_target=nxt_ix,
                ref_row=prev,
                first3=o_start,
                start_10d=s10_start,
                start_30d=s30_start,
                prior_ord_cnt=prior_ord,
                rules=rules,
                n0=n0,
            )
            lim_p = _limit_up_price(prev["close"], limit_pct)

            if bnd and bnd["trigger_price"] <= lim_p + 1e-6:
                safe_p = max(0.01, _round_price(bnd["trigger_price"] - 0.01))
                if b_step == 1:
                    max_safe_price = safe_p
                else:
                    max_safe_price = max(prev["close"], safe_p)
                blocking_rule = bnd["rule"]
                blocking_base = bnd["base_date"]
                break

            # Full limit-up board is safe!
            max_boards = b_step
            max_safe_price = lim_p
            nxt_adj = prev["adj_close"] * (lim_p / prev["close"])
            wrows.append({
                "date": f"R+{b_step}",
                "close": lim_p,
                "pre_close": prev["close"],
                "pct_chg": (lim_p / prev["close"] - 1.0) * 100.0,
                "adj_close": nxt_adj,
                "index": nxt_ix,
            })
            ord_up, _ = _max_dev_window(wrows, end_i, 3, o_start, sum_mode=ord_sum_mode)
            if ord_up >= ord_th - 1e-9:
                ord_triggers.append(end_i)
                o_start = end_i + 1
        else:
            boards_capped = True
            blocking_rule = f"空间充裕(≥{max_boards_cap}板)"
            blocking_base = ""

        max_safe_pct = round((max_safe_price / wait_end_close - 1.0) * 100.0, 1)
        from_now_pct = round((max_safe_price / base_close - 1.0) * 100.0, 1)

        # Describe window roll-off delta relative to x - 1
        note = ""
        if x == 0:
            note = f"不绕直接拉 · 当前10日普通异动{prev_ord_before_rally}次"
        else:
            prev_step = steps[-1]
            board_diff = max_boards - prev_step["max_boards"]
            pct_diff = round(max_safe_pct - prev_step["max_safe_pct"], 1)
            if boards_capped and prev_step.get("boards_capped"):
                note = "距红线较远，空间充裕"
            elif board_diff > 0:
                note = f"空间释放：多出 +{board_diff} 板（+{pct_diff:.1f}%）"
            elif pct_diff >= 3.0:
                note = f"安全空间扩大 +{pct_diff:.1f}%"
            elif blocking_rule and blocking_rule == prev_step.get("blocking_rule"):
                note = f"仍受 {blocking_rule} 制约"
            else:
                note = f"约束切至 {blocking_rule}" if blocking_rule else "窗口顺延"

        steps.append({
            "wait_days": x,
            "wait_end_price": round(wait_end_close, 2),
            "wait_cum_pct": wait_cum_pct,
            "max_boards": max_boards,
            "boards_capped": boards_capped,
            "max_safe_pct": max_safe_pct,
            "max_safe_price": round(max_safe_price, 2),
            "from_now_pct": from_now_pct,
            "blocking_rule": blocking_rule,
            "blocking_base_date": blocking_base,
            "note": note,
        })

    # Extract concise, realistic absolute-board headline expectation for trading dashboard
    s0 = steps[0]
    mode_verb = "绕" if abs(wait_pct) < 1e-6 else f"压({wait_pct:+.0f}%/日)"

    if s0["max_boards"] >= 3:
        # Already has >=3 safe limit-up boards without waiting -> far from severe redline
        if s0["boards_capped"]:
            summary = "暂无需绕 · 可涨3板+"
        else:
            summary = f"暂无需绕 · 可涨{s0['max_boards']}板 (+{s0['max_safe_pct']:.1f}%)"
        best_x = 0
        improved = False
    else:
        best = None
        for s in steps[1:]:
            if s["max_boards"] > s0["max_boards"] or (s0["max_boards"] == 0 and s["max_safe_pct"] >= s0["max_safe_pct"] + 5.0):
                best = s
                break
        if best is None:
            best_cand = max(steps[1:], key=lambda item: (item["max_boards"], item["max_safe_pct"]), default=None)
            if best_cand and (best_cand["max_boards"] > s0["max_boards"] or best_cand["max_safe_pct"] >= s0["max_safe_pct"] + 5.0):
                best = best_cand

        if best is not None:
            if best["boards_capped"]:
                summary = f"再{mode_verb}{best['wait_days']}天 → 可涨3板+"
            elif best["max_boards"] >= 1:
                summary = f"再{mode_verb}{best['wait_days']}天 → 可涨{best['max_boards']}板 (+{best['max_safe_pct']:.1f}%)"
            else:
                summary = f"再{mode_verb}{best['wait_days']}天 → 空间扩至 +{best['max_safe_pct']:.1f}%"
            best_x = best["wait_days"]
            improved = True
        elif s0["max_boards"] >= 1:
            summary = f"明日即可涨{s0['max_boards']}板 (+{s0['max_safe_pct']:.1f}%)"
            best_x = 0
            improved = False
        else:
            summary = f"近{max_wait}日难绕出（{s0['blocking_rule'] or '偏离'}锁死）"
            best_x = 0
            improved = False

    return {
        "wait_pct": round(wait_pct, 2),
        "index_pct": round(index_pct, 2),
        "summary": summary,
        "best_x": best_x,
        "improved": improved,
        "base_boards": s0["max_boards"],
        "base_safe_pct": s0["max_safe_pct"],
        "steps": steps,
    }


def compute_bypass_scenarios(
    rows: list[dict[str, Any]],
    rules: dict[str, Any],
    state: dict[str, Any],
    presets: tuple[float, ...] = (0.0, -2.0, -4.0),
    max_wait: int = 5,
) -> dict[str, Any]:
    """Precompute bypass plans for flat (0%) and small-pullback press (-2%, -4%) modes."""
    out: dict[str, Any] = {}
    s_default = int(state.get("serious_start") or 1)
    for wp in presets:
        key = "0" if abs(wp) < 1e-6 else f"{wp:g}"
        out[key] = simulate_bypass_plan(
            rows=rows,
            rules=rules,
            ord_triggers_init=state.get("ord_triggers") or [],
            serious_start_init=s_default,
            ordinary_start_init=int(state.get("ordinary_start") or 1),
            wait_pct=wp,
            max_wait=max_wait,
            start_10d_init=int(state.get("start_10d") or s_default),
            start_30d_init=int(state.get("start_30d") or s_default),
            start_ord_cnt_init=int(state.get("start_ord_cnt") or s_default),
        )
    return out


def _stat_sig(path: Path) -> tuple[int, int] | None:
    try:
        st = path.stat()
        return (st.st_mtime_ns, st.st_size)
    except OSError:
        return None


def _norm_ts_code(raw: str) -> str:
    code = str(raw or "").strip().upper()
    if "." not in code and len(code) == 6 and code.isdigit():
        if code.startswith(("6", "9")):
            return f"{code}.SH"
        if code.startswith(("4", "8")):
            return f"{code}.BJ"
        return f"{code}.SZ"
    return code


def _load_cached_history() -> dict[str, Any] | None:
    """Load & pre-index the 45-day full-market cache in compact tuples (memoized by file mtime+size)."""
    h_sig = _stat_sig(HIST_CACHE_PATH)
    i_sig = _stat_sig(IDX_CACHE_PATH)
    if h_sig is None or i_sig is None:
        return None
    rev = (
        h_sig,
        i_sig,
        _stat_sig(ROOT / "data" / "stock_basic.csv"),
        _stat_sig(ROOT / "data" / "limit_themes.json"),
    )
    with _CACHE_LOCK:
        if _HIST_MEMO["rev"] == rev and _HIST_MEMO["data"] is not None:
            return _HIST_MEMO["data"]

    try:
        hist = pd.read_csv(HIST_CACHE_PATH, dtype={"trade_date": str, "ts_code": str})
        if hist.empty:
            return None
        idx_map = json.loads(IDX_CACHE_PATH.read_text(encoding="utf-8"))
        if not isinstance(idx_map, dict):
            return None
    except Exception:
        return None

    hist = hist.sort_values(["ts_code", "trade_date"])
    avail_days = sorted(str(d) for d in hist["trade_date"].dropna().unique())
    if not avail_days:
        return None
    asof_raw = avail_days[-1]
    tail11_cutoff = avail_days[-11] if len(avail_days) >= 11 else avail_days[0]

    by_code: dict[str, list[tuple[str, float, float, float | None, float]]] = {}
    stats_by_code: dict[str, tuple[str, float, float, float, float]] = {}

    cur_code = ""
    cur_rows: list[tuple[str, float, float, float | None, float]] = []
    min_t11 = float("inf")
    min_all = float("inf")
    max_all = 0.0

    def _flush() -> None:
        if not cur_code or not cur_rows:
            return
        by_code[cur_code] = cur_rows
        last_d, _, _, _, last_adj = cur_rows[-1]
        eff_t11 = min_t11 if math.isfinite(min_t11) else last_adj
        stats_by_code[cur_code] = (last_d, last_adj, eff_t11, min_all, max_all)

    for r in hist.itertuples(index=False):
        c = str(r.ts_code)
        d = str(r.trade_date)
        cl = float(r.close)
        pc = float(r.pre_close) if pd.notna(r.pre_close) else cl
        pct = float(r.pct_chg) if pd.notna(r.pct_chg) else None
        adj = float(r.adj_close)
        if not (math.isfinite(cl) and cl > 0 and math.isfinite(adj) and adj > 0):
            continue
        if c != cur_code:
            _flush()
            cur_code = c
            cur_rows = []
            min_t11 = float("inf")
            min_all = float("inf")
            max_all = 0.0
        cur_rows.append((d, cl, pc, pct, adj))
        if d >= tail11_cutoff and adj < min_t11:
            min_t11 = adj
        if adj < min_all:
            min_all = adj
        if adj > max_all:
            max_all = adj
    _flush()

    meta = _load_stock_meta(None)
    data = {
        "rev": rev,
        "asof_raw": asof_raw,
        "avail_days": avail_days,
        "by_code": by_code,
        "stats_by_code": stats_by_code,
        "idx_map": idx_map,
        "meta": meta,
    }
    with _CACHE_LOCK:
        _HIST_MEMO["rev"] = rev
        _HIST_MEMO["data"] = data
    return data


def _fetch_tencent_benchmarks(missing_ts_codes: list[str], live_td: str) -> dict[str, float]:
    """Fetch same-day benchmark index prices from Tencent qt.gtimg.cn (1 tiny HTTP call)."""
    tx_codes = [_BENCHMARK_TX_CODES[c] for c in missing_ts_codes if c in _BENCHMARK_TX_CODES]
    if not tx_codes:
        return {}
    try:
        import requests
        resp = requests.get(
            "https://qt.gtimg.cn/q=" + ",".join(tx_codes),
            timeout=(3, 6),
            headers={"User-Agent": "Mozilla/5.0"},
        )
        resp.raise_for_status()
        resp.encoding = "gbk"
    except Exception:
        return {}

    found: dict[str, float] = {}
    for code, body in re.findall(r'v_([\w.]+)="([^"]*)"', resp.text):
        ts_code = _TX_TO_BENCHMARK.get(code)
        if not ts_code:
            continue
        parts = body.split("~")
        if len(parts) < 31:
            continue
        stamp_day = str(parts[30] or "")[:8]
        if live_td and stamp_day != live_td:
            continue
        try:
            px = float(parts[3])
        except (TypeError, ValueError):
            continue
        if math.isfinite(px) and px > 0:
            found[ts_code] = px
    return found


def _resolve_live_benchmarks(
    live_snap: dict[str, Any] | None,
    live_td: str,
    idx_map: dict[str, dict[str, float]],
    is_closing: bool = False,
) -> tuple[dict[str, float], list[str]]:
    """Resolve today's 5 official abnormal benchmark index values from live_snap or Tencent."""
    out: dict[str, float] = {}
    if isinstance(live_snap, dict):
        for bucket_key in ("benchmark_indexes", "indexes"):
            for item in live_snap.get(bucket_key) or []:
                if not isinstance(item, dict):
                    continue
                ts_code = str(item.get("ts_code") or "").strip().upper()
                if ts_code not in BENCHMARKS:
                    tx = str(item.get("tx_code") or item.get("code") or "").strip().lower()
                    ts_code = _TX_TO_BENCHMARK.get(tx, "")
                if ts_code not in BENCHMARKS:
                    continue
                qt = str(item.get("quote_time") or "").replace("-", "")[:8]
                if qt and live_td and qt != live_td:
                    continue
                try:
                    px = float(item.get("price") or item.get("close") or 0)
                except (TypeError, ValueError):
                    continue
                if math.isfinite(px) and px > 0:
                    out[ts_code] = px

    missing = [c for c in BENCHMARKS if c not in out]
    if missing:
        now_m = time.monotonic()
        with _CACHE_LOCK:
            memo = _LIVE_BENCH_MEMO
            ttl = 3600.0 if (is_closing and memo["is_closing"] and len(memo["values"]) == len(BENCHMARKS)) else 20.0
            if memo["date"] == live_td and (now_m - memo["ts"]) < ttl:
                for c in missing:
                    if c in memo["values"]:
                        out[c] = memo["values"][c]
        still_missing = [c for c in BENCHMARKS if c not in out]
        if still_missing:
            fetched = _fetch_tencent_benchmarks(still_missing, live_td)
            if fetched:
                out.update(fetched)
                with _CACHE_LOCK:
                    vals = dict(_LIVE_BENCH_MEMO["values"]) if _LIVE_BENCH_MEMO["date"] == live_td else {}
                    vals.update(out)
                    _LIVE_BENCH_MEMO.update(date=live_td, is_closing=bool(is_closing), ts=now_m, values=vals)

    fallback_codes: list[str] = []
    for c in BENCHMARKS:
        if c not in out:
            b_series = idx_map.get(c) or {}
            if b_series:
                last_d = max(b_series.keys())
                out[c] = float(b_series[last_d])
                fallback_codes.append(c)
    return out, fallback_codes


def _append_stock_buckets(
    ts_code: str,
    info: dict[str, str],
    rules: dict[str, Any],
    rows: list[dict[str, Any]],
    res: dict[str, Any],
    tomorrow_watch: list[dict[str, Any]],
    today_watch: list[dict[str, Any]],
    hot_deviations: list[dict[str, Any]],
    recent_triggers: list[dict[str, Any]],
) -> None:
    """Populate the 4 monitor buckets for one evaluated stock (shared by EOD & live overlay)."""
    base_card = {
        "code": ts_code,
        "name": info["name"] or ts_code,
        "industry": info["industry"] or "",
        "theme": info["theme"] or info["industry"] or "",
        "board": rules["board"],
        "limit_pct": rules["limit"],
        "benchmark": rules["benchmark"],
        "benchmark_name": BENCHMARKS.get(rules["benchmark"], ""),
        "close": res["close"],
        "prev_close": res["prev_close"],
        "pct_chg": res["pct_chg"],
        "dev_10d": res["dev_10d"],
        "dev_30d": res["dev_30d"],
        "ord_cnt_10d": res["ord_cnt_10d"],
        "same_dir_limit": res["same_dir_limit"],
    }

    tb = res["today_boundary"]
    nb = res["next_boundary"]

    need_bypass = bool(
        (nb and nb.get("within_limit") and not res["triggered_today"])
        or (tb and tb.get("within_limit"))
        or (res["dev_10d"] >= 55.0 or res["dev_30d"] >= 120.0 or res["ord_cnt_10d"] >= 2)
    )
    bypass_scenarios = (
        compute_bypass_scenarios(rows, rules, res["_state"])
        if need_bypass
        else {}
    )

    if nb and nb.get("within_limit") and not res["triggered_today"]:
        tomorrow_watch.append({
            **base_card,
            "trigger_price": nb["trigger_price"],
            "trigger_pct": nb["trigger_pct"],
            "room_pct": nb["next_room_pct"],
            "rule": nb["rule"],
            "base_date": _fmt_date(nb["base_date"]),
            "bypass": bypass_scenarios,
            "calc_meta": {
                "base_adj": nb["base_adj"],
                "base_idx": nb["base_idx"],
                "threshold": nb["threshold"],
                "ref_close": res["close"],
                "ref_adj": res["adj_close"],
            },
        })

    if tb and tb.get("within_limit"):
        today_watch.append({
            **base_card,
            "trigger_price": tb["trigger_price"],
            "trigger_pct": tb["trigger_pct"],
            "room_pct": tb["today_room_pct"],
            "rule": tb["rule"],
            "base_date": _fmt_date(tb["base_date"]),
            "triggered_today": res["triggered_today"],
            "bypass": bypass_scenarios,
            "calc_meta": {
                "base_adj": tb["base_adj"],
                "base_idx": tb["base_idx"],
                "threshold": tb["threshold"],
                "ref_close": res["prev_close"],
                "ref_adj": rows[-2]["adj_close"],
            },
        })

    if res["dev_10d"] >= 55.0 or res["dev_30d"] >= 120.0 or res["ord_cnt_10d"] >= 2:
        hot_deviations.append({
            **base_card,
            "next_trigger_price": nb.get("trigger_price") if nb else None,
            "next_trigger_pct": nb.get("trigger_pct") if nb else None,
            "next_rule": nb.get("rule") if nb else "",
            "within_limit": bool(nb and nb.get("within_limit")),
            "bypass": bypass_scenarios,
        })

    for ev in res["recent_triggers"]:
        recent_triggers.append({
            **base_card,
            **ev,
        })


def overlay_live_scan(
    live_snap: dict[str, Any] | None,
    *,
    is_closing: bool = False,
) -> dict[str, Any] | None:
    """Recompute the full-market abnormal monitor by appending today's live/closing snapshot
    onto the 45-day Tushare history cache (`abn_market_cache.csv.gz` + `abn_index_cache.json`).

    Uses ex-dividend-safe adjusted close `prev_adj * (price / pre_close)` and all 5 official
    exchange benchmark indexes. Memoized by `(cache_rev, live_td, collected_at, is_closing)`.
    Returns None if the local cache is missing or already covers `live_td`.
    """
    if not isinstance(live_snap, dict) or not live_snap.get("stocks"):
        return None
    live_td = str(live_snap.get("trade_date") or "").replace("-", "")[:8]
    if len(live_td) != 8 or not live_td.isdigit():
        return None

    cache = _load_cached_history()
    if cache is None or live_td <= cache["asof_raw"]:
        return None

    collected_at = str(live_snap.get("collected_at") or "")
    quote_time = str(live_snap.get("quote_time") or "")
    memo_key = (cache["rev"], live_td, collected_at, quote_time, bool(is_closing))
    now_m = time.monotonic()
    with _CACHE_LOCK:
        if _OVERLAY_MEMO["key"] == memo_key and _OVERLAY_MEMO["payload"] is not None:
            if not _OVERLAY_MEMO["has_fallback"] or (now_m - _OVERLAY_MEMO["ts"]) < 30.0:
                return _OVERLAY_MEMO["payload"]

    idx_map = cache["idx_map"]
    bench_today, fallback_codes = _resolve_live_benchmarks(live_snap, live_td, idx_map, is_closing=is_closing)
    stats_by_code = cache["stats_by_code"]
    by_code = cache["by_code"]
    meta = cache["meta"]

    candidates: list[tuple[str, float, float, float, float, str, str]] = []
    for r in live_snap.get("stocks") or []:
        if not isinstance(r, dict):
            continue
        if "trading" in r and not r["trading"]:
            continue
        ts_code = _norm_ts_code(r.get("ts_code") or r.get("code") or "")
        if not ts_code or ts_code not in stats_by_code:
            continue
        try:
            price = float(r.get("price") or 0)
            pre_close = float(r.get("pre_close") or 0)
        except (TypeError, ValueError):
            continue
        if not (math.isfinite(price) and price > 0 and math.isfinite(pre_close) and pre_close > 0):
            continue
        raw_pct = r.get("pct_chg")
        try:
            pct_chg = float(raw_pct) if raw_pct is not None else round((price / pre_close - 1.0) * 100.0, 2)
        except (TypeError, ValueError):
            pct_chg = round((price / pre_close - 1.0) * 100.0, 2)
        _, last_adj, min_t11, min_all, max_all = stats_by_code[ts_code]
        today_adj = last_adj * (price / pre_close)
        if not (math.isfinite(today_adj) and today_adj > 0):
            continue
        min12 = today_adj if today_adj < min_t11 else min_t11
        min_a = today_adj if today_adj < min_all else min_all
        max_a = today_adj if today_adj > max_all else max_all
        r12 = (today_adj / min12 - 1.0) * 100.0 if min12 > 0 else 0.0
        r_all = (max_a / min_a - 1.0) * 100.0 if min_a > 0 else 0.0
        if r12 >= 28.0 or r_all >= 65.0:
            candidates.append((
                ts_code,
                price,
                pre_close,
                pct_chg,
                today_adj,
                str(r.get("name") or ""),
                str(r.get("industry") or ""),
            ))

    avail_days_live = cache["avail_days"] + [live_td]
    recent_cutoff = avail_days_live[-RECENT_TRIGGER_DAYS] if len(avail_days_live) >= RECENT_TRIGGER_DAYS else avail_days_live[0]

    tomorrow_watch: list[dict[str, Any]] = []
    today_watch: list[dict[str, Any]] = []
    hot_deviations: list[dict[str, Any]] = []
    recent_triggers: list[dict[str, Any]] = []

    for ts_code, price, pre_close, pct_chg, today_adj, live_name, live_ind in candidates:
        info = meta.get(ts_code) or {"name": live_name or ts_code, "industry": live_ind, "list_date": "", "theme": ""}
        if not info.get("name") and live_name:
            info = {**info, "name": live_name}
        rules = board_rules(ts_code, info["name"])
        if not rules:
            continue
        hist_tuples = by_code.get(ts_code)
        if not hist_tuples or len(hist_tuples) < 9:
            continue
        b_series = idx_map.get(rules["benchmark"]) or {}
        b_today = bench_today.get(rules["benchmark"])
        if b_today is None or b_today <= 0:
            continue

        rows: list[dict[str, Any]] = []
        for d, cl, pc, pct, adj in hist_tuples[-(LOOKBACK_DAYS - 1):]:
            ix = b_series.get(d)
            if ix is None or ix <= 0:
                continue
            rows.append({
                "date": d,
                "close": cl,
                "pre_close": pc,
                "pct_chg": pct,
                "adj_close": adj,
                "index": float(ix),
            })
        rows.append({
            "date": live_td,
            "close": price,
            "pre_close": pre_close,
            "pct_chg": pct_chg,
            "adj_close": today_adj,
            "index": float(b_today),
        })
        if len(rows) < 10:
            continue

        res = _eval_stock_series(rows, rules, recent_cutoff)
        if not res:
            continue
        _append_stock_buckets(
            ts_code, info, rules, rows, res,
            tomorrow_watch, today_watch, hot_deviations, recent_triggers,
        )

    tomorrow_watch.sort(key=lambda x: (x["room_pct"], -x["dev_10d"]))
    today_watch.sort(key=lambda x: (x["room_pct"], -x["dev_10d"]))
    hot_deviations.sort(key=lambda x: (x["next_trigger_pct"] if x["next_trigger_pct"] is not None else 999.0, -x["dev_10d"]))
    recent_triggers.sort(key=lambda x: (x["trigger_date"], x["dev_10d"]), reverse=True)

    now_cst = dt.datetime.now(dt.timezone(dt.timedelta(hours=8)))
    payload = {
        "version": 2,
        "date": _fmt_date(live_td),
        "date_raw": live_td,
        "base_eod_date": _fmt_date(cache["asof_raw"]),
        "generated_at": now_cst.strftime("%Y-%m-%d %H:%M:%S"),
        "data_source": "fast_close" if is_closing else "live_recalc",
        "benchmark_fallback": fallback_codes,
        "scanned_candidates": len(candidates),
        "rules_note": RULES_NOTE,
        "counts": {
            "tomorrow_watch": len(tomorrow_watch),
            "today_watch": len(today_watch),
            "hot_deviations": len(hot_deviations),
            "recent_triggers": len(recent_triggers),
        },
        "tomorrow_watch": tomorrow_watch[:60],
        "today_watch": today_watch[:60],
        "hot_deviations": hot_deviations[:80],
        "recent_triggers": recent_triggers[:60],
    }
    with _CACHE_LOCK:
        _OVERLAY_MEMO.update(
            key=memo_key,
            ts=now_m,
            has_fallback=bool(fallback_codes),
            payload=payload,
        )
    return payload


def simulate_symbol_bypass(
    ts_code: str,
    wait_pct: float = 0.0,
    index_pct: float = 0.0,
    max_wait: int = 5,
    name: str = "",
    live_snap: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """On-demand bypass simulator for any A-share stock with arbitrary wait_pct / index_pct.
    Reads local abn_market_cache.csv.gz first (plus today's live/closing snapshot if newer);
    falls back to live kline fetch when cache is absent.
    """
    code = _norm_ts_code(ts_code)

    cache = _load_cached_history()
    meta = cache["meta"] if cache is not None else _load_stock_meta(None)
    info = meta.get(code) or {"name": name or code, "industry": "", "theme": ""}
    disp_name = name or info.get("name") or code
    rules = board_rules(code, disp_name)
    if not rules:
        return {"ok": False, "error": "该证券暂不支持普通主板/双创/北交所异动推演（如 ST 或新股）。", "code": code}

    rows: list[dict[str, Any]] = []
    source = ""

    # 1) Try local full-market abnormal cache first (fast, exact Tushare adj_factor)
    if cache is not None and code in cache["by_code"]:
        try:
            idx_map = cache["idx_map"]
            b_series = idx_map.get(rules["benchmark"]) or {}
            for d, cl, pc, pct, adj in cache["by_code"][code]:
                ix = b_series.get(d)
                if ix is None or ix <= 0:
                    continue
                rows.append({
                    "date": d,
                    "close": cl,
                    "pre_close": pc,
                    "pct_chg": pct,
                    "adj_close": adj,
                    "index": float(ix),
                })
            if len(rows) >= 9:
                source = "abn_market_cache"
                # Append today's live/closing bar when market-live.json is newer than cache!
                snap = live_snap
                if snap is None:
                    try:
                        from quantplay.server import intraday_data as _live_mod
                        snap = _live_mod.read_file("market-live.json")
                    except Exception:
                        snap = None
                live_td = str((snap or {}).get("trade_date") or "").replace("-", "")[:8]
                if snap and len(live_td) == 8 and live_td > rows[-1]["date"]:
                    live_row = next(
                        (
                            r for r in (snap.get("stocks") or [])
                            if isinstance(r, dict)
                            and _norm_ts_code(r.get("ts_code") or r.get("code") or "") == code
                        ),
                        None,
                    )
                    if live_row and ("trading" not in live_row or live_row["trading"]):
                        px = float(live_row.get("price") or 0)
                        pc = float(live_row.get("pre_close") or 0)
                        if math.isfinite(px) and px > 0 and math.isfinite(pc) and pc > 0:
                            is_closing = str(snap.get("phase") or "") == "收盘"
                            bench_today, _ = _resolve_live_benchmarks(snap, live_td, idx_map, is_closing=is_closing)
                            b_today = bench_today.get(rules["benchmark"])
                            if b_today and b_today > 0:
                                raw_pct = live_row.get("pct_chg")
                                pct_v = float(raw_pct) if raw_pct is not None else round((px / pc - 1.0) * 100.0, 2)
                                rows.append({
                                    "date": live_td,
                                    "close": px,
                                    "pre_close": pc,
                                    "pct_chg": pct_v,
                                    "adj_close": rows[-1]["adj_close"] * (px / pc),
                                    "index": float(b_today),
                                })
                                source = "abn_market_cache+live"
        except Exception:
            rows = []

    # 2) Fallback to live/cached daily kline via resilient_feeds
    if len(rows) < 10:
        try:
            from api.resilient_feeds import fetch_kline_and_tech
            stk_k = fetch_kline_and_tech(code, period="day", count=60, with_tech=False)
            idx_k = fetch_kline_and_tech(rules["benchmark"], period="day", count=60, with_tech=False)
            idx_by_d = {
                str(b.get("date") or "").replace("-", ""): float(b["close"])
                for b in (idx_k.get("bars") or [])
                if b.get("date") and b.get("close")
            }
            tmp_rows = []
            prev_c = None
            for b in (stk_k.get("bars") or []):
                dk = str(b.get("date") or "").replace("-", "")
                c = float(b.get("close") or 0)
                ix = idx_by_d.get(dk)
                if not dk or c <= 0 or ix is None or ix <= 0:
                    continue
                pct = ((c / prev_c - 1.0) * 100.0) if prev_c else 0.0
                tmp_rows.append({
                    "date": dk,
                    "close": c,
                    "pre_close": prev_c or c,
                    "pct_chg": pct,
                    "adj_close": c,
                    "index": ix,
                })
                prev_c = c
            if len(tmp_rows) >= 10:
                rows = tmp_rows[-LOOKBACK_DAYS:]
                source = "live_kline_fallback"
        except Exception as e:
            return {"ok": False, "error": f"行情拉取失败：{e}", "code": code}

    if len(rows) < 10:
        return {"ok": False, "error": "有效连续交易日不足 10 天，无法完成异动推演。", "code": code}

    recent_cutoff = rows[max(0, len(rows) - RECENT_TRIGGER_DAYS)]["date"]
    ev = _eval_stock_series(rows, rules, recent_cutoff)
    if not ev:
        return {"ok": False, "error": "异动窗口初始化失败。", "code": code}

    plan = simulate_bypass_plan(
        rows=rows,
        rules=rules,
        ord_triggers_init=ev["_state"]["ord_triggers"],
        serious_start_init=ev["_state"]["serious_start"],
        ordinary_start_init=ev["_state"]["ordinary_start"],
        wait_pct=max(-10.0, min(5.0, float(wait_pct))),
        max_wait=max(1, min(8, int(max_wait))),
        index_pct=max(-5.0, min(5.0, float(index_pct))),
        start_10d_init=ev["_state"].get("start_10d"),
        start_30d_init=ev["_state"].get("start_30d"),
        start_ord_cnt_init=ev["_state"].get("start_ord_cnt"),
    )
    return {
        "ok": True,
        "code": code,
        "name": disp_name,
        "board": rules["board"],
        "limit_pct": rules["limit"],
        "benchmark": rules["benchmark"],
        "benchmark_name": BENCHMARKS.get(rules["benchmark"], ""),
        "asof": _fmt_date(rows[-1]["date"]),
        "close": ev["close"],
        "dev_10d": ev["dev_10d"],
        "dev_30d": ev["dev_30d"],
        "ord_cnt_10d": ev["ord_cnt_10d"],
        "same_dir_limit": ev["same_dir_limit"],
        "source": source,
        "plan": plan,
    }


def run_scan(expected_date: str | None = None) -> dict[str, Any]:
    """Run full-market severe abnormal fluctuation scan and write abnormal_monitor.json."""
    token = _load_tushare_token()
    if not token:
        raise RuntimeError("未配置 TUSHARE_TOKEN，无法执行全市场异动扫描")

    import tushare as ts
    pro = ts.pro_api(token)

    now_cst = dt.datetime.now(dt.timezone(dt.timedelta(hours=8)))
    end_key = (expected_date or now_cst.strftime("%Y%m%d")).replace("-", "")
    start_key = (dt.datetime.strptime(end_key, "%Y%m%d") - dt.timedelta(days=110)).strftime("%Y%m%d")

    cal = pro.trade_cal(exchange="SSE", start_date=start_key, end_date=end_key, is_open="1", fields="cal_date")
    open_days = sorted(str(x) for x in cal["cal_date"].tolist())
    # If running before 15:10 on a trading day, exclude today so EOD bars are complete
    if not expected_date and open_days and open_days[-1] == now_cst.strftime("%Y%m%d") and now_cst.hour * 60 + now_cst.minute < 15 * 60 + 10:
        open_days = open_days[:-1]

    target_days = open_days[-LOOKBACK_DAYS:]
    if len(target_days) < 15:
        raise RuntimeError(f"交易日历覆盖不足（仅 {len(target_days)} 天）")

    meta = _load_stock_meta(pro)
    hist, idx_map = _update_caches(pro, target_days)
    if hist.empty:
        raise RuntimeError("全市场日线缓存为空")

    asof_raw = str(hist["trade_date"].max())
    avail_days = sorted(d for d in hist["trade_date"].unique() if d <= asof_raw)
    recent_cutoff = avail_days[-RECENT_TRIGGER_DAYS] if len(avail_days) >= RECENT_TRIGGER_DAYS else avail_days[0]

    # Fast vectorized pre-filter (~5300 -> ~350 active momentum stocks, zero false negatives)
    latest_df = hist[hist["trade_date"] == asof_raw][["ts_code", "adj_close"]].rename(columns={"adj_close": "cur_adj"})
    tail12 = hist[hist["trade_date"] >= (avail_days[-12] if len(avail_days) >= 12 else avail_days[0])]
    min12 = tail12.groupby("ts_code")["adj_close"].min().rename("min12")
    min_all = hist.groupby("ts_code")["adj_close"].min().rename("min_all")
    max_all = hist.groupby("ts_code")["adj_close"].max().rename("max_all")
    cand_df = latest_df.set_index("ts_code").join([min12, min_all, max_all])
    cand_df["r12"] = (cand_df["cur_adj"] / cand_df["min12"] - 1.0) * 100.0
    cand_df["r_all"] = (cand_df["max_all"] / cand_df["min_all"] - 1.0) * 100.0
    # Also include stocks with any 10-day spike in last 15 days (for recent_triggers)
    candidate_codes = set(cand_df[(cand_df["r12"] >= 28.0) | (cand_df["r_all"] >= 65.0)].index.tolist())

    sub = hist[hist["ts_code"].isin(candidate_codes)].sort_values(["ts_code", "trade_date"])

    tomorrow_watch: list[dict[str, Any]] = []
    today_watch: list[dict[str, Any]] = []
    hot_deviations: list[dict[str, Any]] = []
    recent_triggers: list[dict[str, Any]] = []

    for ts_code, grp in sub.groupby("ts_code", sort=False):
        info = meta.get(ts_code) or {"name": ts_code, "industry": "", "list_date": "", "theme": ""}
        rules = board_rules(ts_code, info["name"])
        if not rules:
            continue
        # Skip brand-new IPOs (first 5 trading sessions have no ordinary price limit)
        if len(grp) < 10:
            continue
        b_series = idx_map.get(rules["benchmark"]) or {}
        rows = []
        for r in grp.itertuples(index=False):
            ix = b_series.get(r.trade_date)
            if ix is None or ix <= 0:
                continue
            rows.append({
                "date": r.trade_date,
                "close": float(r.close),
                "pre_close": float(r.pre_close) if pd.notna(r.pre_close) else float(r.close),
                "pct_chg": float(r.pct_chg) if pd.notna(r.pct_chg) else None,
                "adj_close": float(r.adj_close),
                "index": float(ix),
            })
        if len(rows) < 10 or rows[-1]["date"] != asof_raw:
            continue

        res = _eval_stock_series(rows, rules, recent_cutoff)
        if not res:
            continue

        _append_stock_buckets(
            ts_code, info, rules, rows, res,
            tomorrow_watch, today_watch, hot_deviations, recent_triggers,
        )

    tomorrow_watch.sort(key=lambda x: (x["room_pct"], -x["dev_10d"]))
    today_watch.sort(key=lambda x: (x["room_pct"], -x["dev_10d"]))
    hot_deviations.sort(key=lambda x: (x["next_trigger_pct"] if x["next_trigger_pct"] is not None else 999.0, -x["dev_10d"]))
    recent_triggers.sort(key=lambda x: (x["trigger_date"], x["dev_10d"]), reverse=True)

    payload = {
        "version": 2,
        "date": _fmt_date(asof_raw),
        "date_raw": asof_raw,
        "generated_at": now_cst.strftime("%Y-%m-%d %H:%M:%S"),
        "scanned_candidates": len(candidate_codes),
        "rules_note": RULES_NOTE,
        "counts": {
            "tomorrow_watch": len(tomorrow_watch),
            "today_watch": len(today_watch),
            "hot_deviations": len(hot_deviations),
            "recent_triggers": len(recent_triggers),
        },
        "tomorrow_watch": tomorrow_watch[:60],
        "today_watch": today_watch[:60],
        "hot_deviations": hot_deviations[:80],
        "recent_triggers": recent_triggers[:60],
    }

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    tmp = OUT_PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(OUT_PATH)
    print(
        f"✅ 全市场严重异动扫描完成 ({payload['date']}): "
        f"明日可触 {len(tomorrow_watch)} 只 | 今日可触 {len(today_watch)} 只 | "
        f"高偏离热门 {len(hot_deviations)} 只 | 近15日已触发 {len(recent_triggers)} 条"
    )
    return payload


if __name__ == "__main__":
    target = os.environ.get("CHILAM_DIGEST_DATE")
    run_scan(expected_date=target)
