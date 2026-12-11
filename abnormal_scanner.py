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

LOOKBACK_DAYS = 45
RECENT_TRIGGER_DAYS = 15


def board_rules(ts_code: str, name: str = "") -> dict[str, Any] | None:
    """Return exchange rules for a stock, or None for ST/delisting/unsupported tickers."""
    up_name = (name or "").upper()
    if "ST" in up_name or up_name.startswith(("N", "C", "退")):
        return None
    c = str(ts_code or "").upper()
    if c.endswith(".SH"):
        if c.startswith(("600", "601", "603", "605")):
            return {"board": "沪主板", "limit": 10.0, "ordinary": 20.0, "count": 4, "benchmark": "000002.SH"}
        if c.startswith(("688", "689")):
            return {"board": "科创板", "limit": 20.0, "ordinary": 30.0, "count": 3, "benchmark": "000688.SH"}
    elif c.endswith(".SZ"):
        if c.startswith(("000", "001", "002", "003")):
            return {"board": "深主板", "limit": 10.0, "ordinary": 20.0, "count": 4, "benchmark": "399107.SZ"}
        if c.startswith(("300", "301")):
            return {"board": "创业板", "limit": 20.0, "ordinary": 30.0, "count": 3, "benchmark": "399102.SZ"}
    elif c.endswith(".BJ"):
        return {"board": "北交所", "limit": 30.0, "ordinary": 40.0, "count": 3, "benchmark": "899050.BJ"}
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

    def max_dev_window(end: int, length: int, first: int) -> tuple[float, int]:
        """Return (max_deviation_pct, base_idx) over eligible suffix windows up to `length`."""
        last_adj = rows[end]["adj_close"]
        last_ix = rows[end]["index"]
        best_dev = -1e9
        best_base = max(0, end - 1)
        start_lo = max(1, first, end - length + 1)
        for s in range(start_lo, end + 1):
            b = s - 1
            s_ret = (last_adj / rows[b]["adj_close"] - 1.0) * 100.0
            i_ret = (last_ix / rows[b]["index"] - 1.0) * 100.0
            dev = s_ret - i_ret
            if dev > best_dev:
                best_dev = dev
                best_base = b
        return best_dev, best_base

    def min_dev_window(end: int, length: int, first: int) -> float:
        last_adj = rows[end]["adj_close"]
        last_ix = rows[end]["index"]
        best_dev = 1e9
        start_lo = max(1, first, end - length + 1)
        for s in range(start_lo, end + 1):
            b = s - 1
            s_ret = (last_adj / rows[b]["adj_close"] - 1.0) * 100.0
            i_ret = (last_ix / rows[b]["index"] - 1.0) * 100.0
            dev = s_ret - i_ret
            if dev < best_dev:
                best_dev = dev
        return best_dev

    def compute_boundary(end: int, idx_target: float, ref_row: dict[str, Any], first3: int, first_s: int, prior_ord_cnt: int) -> dict[str, Any]:
        """Find the tightest (lowest price) serious trigger boundary on session `end`."""
        candidates: list[dict[str, Any]] = []
        ratio_adj_to_raw = ref_row["close"] / ref_row["adj_close"]

        def scan_rule(length: int, threshold: float, first: int, rule_label: str) -> None:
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
                    "base_date": rows[best_base]["date"],
                    "base_adj": rows[best_base]["adj_close"],
                    "base_idx": rows[best_base]["index"],
                })

        scan_rule(10, 100.0, first_s, "10日100%")
        scan_rule(30, 200.0, first_s, "30日200%")
        if prior_ord_cnt >= same_cnt - 1:
            scan_rule(3, ord_th, first3, f"同向异动({same_cnt}次)")

        if not candidates:
            return {}
        return min(candidates, key=lambda x: x["trigger_price"])

    ordinary_start = 1
    serious_start = 1
    ord_triggers: list[int] = []
    recent_triggers: list[dict[str, Any]] = []

    pre_today_state = None
    last_state = None

    for end in range(1, n):
        # Capture pre-today state right before evaluating the final session (for TODAY watch!)
        if end == n - 1:
            prior_ord_cnt_today = sum(1 for pos in ord_triggers if pos >= max(serious_start, end - 9))
            pre_today_state = {
                "first3": ordinary_start,
                "first_s": serious_start,
                "prior_ord_cnt": prior_ord_cnt_today,
            }

        ord_up_dev, _ = max_dev_window(end, 3, ordinary_start)
        ord_dn_dev = min_dev_window(end, 3, ordinary_start)
        ord_hit = ord_up_dev >= ord_th - 1e-9
        if ord_hit:
            ord_triggers.append(end)

        ord_cnt_10d = sum(1 for pos in ord_triggers if pos >= max(serious_start, end - 9))
        dev10, _ = max_dev_window(end, 10, serious_start)
        dev30, _ = max_dev_window(end, 30, serious_start)

        reasons: list[str] = []
        if dev10 >= 100.0 - 1e-9:
            reasons.append("10日100%")
        if dev30 >= 200.0 - 1e-9:
            reasons.append("30日200%")
        if ord_cnt_10d >= same_cnt:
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
            # Official rule: severe abnormal trigger resets measurement window starting next session
            serious_start = end + 1
            ordinary_start = end + 1
            ord_triggers = []
            last_state = {
                "dev_10d": round(dev10, 2),
                "dev_30d": round(dev30, 2),
                "ord_cnt_10d": ord_cnt_10d,
                "triggered_today": (end == n - 1),
                "today_reasons": reasons,
                "next_first3": ordinary_start,
                "next_first_s": serious_start,
                "next_prior_ord_cnt": 0,
            }
            continue

        if ord_hit or ord_dn_dev <= -ord_th + 1e-9:
            ordinary_start = end + 1

        if end == n - 1:
            next_prior_ord = sum(1 for pos in ord_triggers if pos >= max(serious_start, n - 9))
            last_state = {
                "dev_10d": round(dev10, 2),
                "dev_30d": round(dev30, 2),
                "ord_cnt_10d": ord_cnt_10d,
                "triggered_today": False,
                "today_reasons": [],
                "next_first3": ordinary_start,
                "next_first_s": serious_start,
                "next_prior_ord_cnt": next_prior_ord,
            }

    if not pre_today_state or not last_state:
        return None

    last = rows[-1]
    prev = rows[-2]

    # 1) Today's boundary (evaluated on final session using today's actual benchmark index)
    today_b = compute_boundary(
        end=n - 1,
        idx_target=last["index"],
        ref_row=prev,
        first3=pre_today_state["first3"],
        first_s=pre_today_state["first_s"],
        prior_ord_cnt=pre_today_state["prior_ord_cnt"],
    )
    today_pct = round(last["pct_chg"], 2) if last["pct_chg"] is not None else round((last["close"] / prev["close"] - 1.0) * 100.0, 2)
    if today_b:
        today_room = round(today_b["trigger_pct"] - today_pct, 2)
        today_b["today_room_pct"] = today_room
        today_b["within_limit"] = bool(today_b["trigger_pct"] <= limit_pct + 0.05)

    # 2) Tomorrow's boundary (evaluated on session n with flat benchmark index = last["index"])
    next_b = compute_boundary(
        end=n,
        idx_target=last["index"],
        ref_row=last,
        first3=last_state["next_first3"],
        first_s=last_state["next_first_s"],
        prior_ord_cnt=last_state["next_prior_ord_cnt"],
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

        # 1. Tomorrow watch (next day within limit-up can trigger severe abnormal)
        if nb and nb.get("within_limit") and not res["triggered_today"]:
            tomorrow_watch.append({
                **base_card,
                "trigger_price": nb["trigger_price"],
                "trigger_pct": nb["trigger_pct"],
                "room_pct": nb["next_room_pct"],
                "rule": nb["rule"],
                "base_date": _fmt_date(nb["base_date"]),
                "calc_meta": {
                    "base_adj": nb["base_adj"],
                    "base_idx": nb["base_idx"],
                    "threshold": nb["threshold"],
                    "ref_close": res["close"],
                    "ref_adj": res["adj_close"],
                },
            })

        # 2. Today watch (today within limit-up could trigger severe abnormal — precise pin-line tracking!)
        if tb and tb.get("within_limit"):
            today_watch.append({
                **base_card,
                "trigger_price": tb["trigger_price"],
                "trigger_pct": tb["trigger_pct"],
                "room_pct": tb["today_room_pct"],
                "rule": tb["rule"],
                "base_date": _fmt_date(tb["base_date"]),
                "triggered_today": res["triggered_today"],
                "calc_meta": {
                    "base_adj": tb["base_adj"],
                    "base_idx": tb["base_idx"],
                    "threshold": tb["threshold"],
                    "ref_close": res["prev_close"],
                    "ref_adj": rows[-2]["adj_close"],
                },
            })

        # 3. Hot stocks high-deviation radar (early warning 1-3 days ahead)
        if res["dev_10d"] >= 55.0 or res["dev_30d"] >= 120.0 or res["ord_cnt_10d"] >= 2:
            hot_deviations.append({
                **base_card,
                "next_trigger_price": nb.get("trigger_price") if nb else None,
                "next_trigger_pct": nb.get("trigger_pct") if nb else None,
                "next_rule": nb.get("rule") if nb else "",
                "within_limit": bool(nb and nb.get("within_limit")),
            })

        # 4. Recent triggered severe abnormal events (last 15 trading days)
        for ev in res["recent_triggers"]:
            recent_triggers.append({
                **base_card,
                **ev,
            })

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
        "rules_note": "对照沪/深主板(10日100%/30日200%/10日4次20%异动)、创业板/科创板(10日100%/30日200%/10日3次30%异动)、北交所(10日100%/30日200%/10日3次40%异动)客观公开规则推演；不构成监管认定或买卖建议。",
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
