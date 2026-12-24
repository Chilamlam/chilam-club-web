"""Unified local rolling Parquet Market Lake (Wave-0 single-fetch store).

Replaces 1,500-3,500 redundant per-step / per-stock Tushare API calls per night with:
- 1 incremental daily fetch of cross-sectional tables (`daily`, `adj_factor`, `daily_basic`, `limit_list`, `stock_basic`)
- Atomic rolling 270-session Parquet storage via `pyarrow`
- Zero-network, sub-second columnar reads for `daily_breakout`, `daily_radar`, `daily_screener`, `daily_style_factors`, etc.
"""
from __future__ import annotations

import os
from pathlib import Path
import threading
import time
from typing import Any

import pandas as pd

ROOT = Path(__file__).resolve().parent


def lake_dir() -> Path:
    custom = os.environ.get("CHILAM_MARKET_LAKE_DIR")
    if custom:
        return Path(custom)
    qp = os.environ.get("QP_CACHE_DIR")
    if qp:
        return Path(qp) / "market_lake"
    return ROOT / "quantplay" / ".cache" / "market_lake"


def _table_path(name: str) -> Path:
    return lake_dir() / f"{name}.parquet"


def _write_parquet_atomic(name: str, df: pd.DataFrame) -> Path:
    d = lake_dir()
    d.mkdir(parents=True, exist_ok=True)
    target = d / f"{name}.parquet"
    tmp = target.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp.parquet")
    df.to_parquet(tmp, index=False, compression="zstd")
    os.replace(tmp, target)
    return target


def existing_dates(name: str) -> list[str]:
    p = _table_path(name)
    if not p.is_file():
        return []
    try:
        df = pd.read_parquet(p, columns=["trade_date"])
        if df.empty or "trade_date" not in df.columns:
            return []
        return sorted(df["trade_date"].astype(str).dropna().unique().tolist())
    except Exception:
        return []


def has_coverage(name: str, end_date: str, min_days: int = 60) -> bool:
    dates = existing_dates(name)
    if not dates:
        return False
    elig = [d for d in dates if d <= str(end_date)]
    return len(elig) >= min_days and elig[-1] == str(end_date)


def load_table(
    name: str,
    *,
    start_date: str | None = None,
    end_date: str | None = None,
    columns: list[str] | None = None,
) -> pd.DataFrame:
    p = _table_path(name)
    if not p.is_file():
        return pd.DataFrame()
    filters = []
    if start_date:
        filters.append(("trade_date", ">=", str(start_date)))
    if end_date:
        filters.append(("trade_date", "<=", str(end_date)))
    try:
        return pd.read_parquet(p, columns=columns, filters=filters or None)
    except Exception:
        try:
            df = pd.read_parquet(p, columns=columns)
            if "trade_date" in df.columns:
                td = df["trade_date"].astype(str)
                if start_date:
                    df = df[td >= str(start_date)]
                if end_date:
                    df = df[td <= str(end_date)]
            return df
        except Exception:
            return pd.DataFrame()


def load_daily_window(
    end_date: str,
    n_days: int = 260,
    columns: list[str] | None = None,
) -> pd.DataFrame:
    """Load the trailing `n_days` trading sessions up to `end_date` from local Parquet (<0.15s)."""
    dates = [d for d in existing_dates("daily") if d <= str(end_date)]
    if not dates:
        return pd.DataFrame()
    start_d = dates[max(0, len(dates) - n_days)]
    return load_table("daily", start_date=start_d, end_date=str(end_date), columns=columns)


def upsert_dated_table(name: str, new_df: pd.DataFrame, *, keep_days: int = 270) -> int:
    """Merge new cross-sectional rows into rolling Parquet table and prune older than keep_days."""
    if new_df is None or new_df.empty or "trade_date" not in new_df.columns:
        return 0
    new_df = new_df.copy()
    new_df["trade_date"] = new_df["trade_date"].astype(str)
    old_df = load_table(name)
    if not old_df.empty and "trade_date" in old_df.columns:
        old_df["trade_date"] = old_df["trade_date"].astype(str)
        new_dates = set(new_df["trade_date"].unique().tolist())
        merged = pd.concat([old_df[~old_df["trade_date"].isin(new_dates)], new_df], ignore_index=True)
    else:
        merged = new_df
    all_dates = sorted(merged["trade_date"].unique().tolist())
    if len(all_dates) > keep_days:
        cutoff = all_dates[-keep_days]
        merged = merged[merged["trade_date"] >= cutoff].reset_index(drop=True)
    _write_parquet_atomic(name, merged)
    return len(merged)


def upsert_snapshot_table(name: str, df: pd.DataFrame) -> int:
    if df is None or df.empty:
        return 0
    _write_parquet_atomic(name, df.reset_index(drop=True))
    return len(df)


def sync_daily_lake(
    pro: Any,
    open_dates: list[str],
    *,
    target_date: str,
    seed_days: int = 260,
    max_backfill_per_run: int = 30,
) -> dict[str, Any]:
    """Incrementally ingest missing trading dates (normal nightly run: 1 day = ~5 Tushare calls).

    On first boot with an empty lake, caps initial backfill per run to `max_backfill_per_run`
    unless `CHILAM_LAKE_FULL_SEED=1` is set so regular nightly timeouts are never exceeded.
    """
    elig = sorted(d for d in open_dates if str(d) <= str(target_date))
    if not elig:
        return {"ok": False, "reason": "no_open_dates"}
    window = elig[-seed_days:]
    full_seed = os.environ.get("CHILAM_LAKE_FULL_SEED") == "1"

    def _missing(tbl: str, win: list[str]) -> list[str]:
        have = set(existing_dates(tbl))
        miss = [d for d in win if d not in have]
        if not full_seed and len(miss) > max_backfill_per_run:
            # Always prioritize the most recent dates first (incl. target_date)
            miss = miss[-max_backfill_per_run:]
        return miss

    stats: dict[str, Any] = {"target_date": target_date, "calls": 0, "tables": {}}

    # 1. stock_basic (1 call/day)
    try:
        sb = pro.stock_basic(
            exchange="",
            list_status="L",
            fields="ts_code,symbol,name,area,industry,market,list_date,list_status",
        )
        stats["calls"] += 1
        if sb is not None and not sb.empty:
            stats["tables"]["stock_basic"] = upsert_snapshot_table("stock_basic", sb)
    except Exception as exc:
        stats["tables"]["stock_basic"] = f"error:{type(exc).__name__}"

    # 2. Cross-sectional dated tables
    specs = [
        ("daily", window, lambda d: pro.daily(trade_date=d)),
        ("adj_factor", window[-120:], lambda d: pro.adj_factor(trade_date=d)),
        ("daily_basic", window[-70:], lambda d: pro.daily_basic(
            trade_date=d,
            fields="ts_code,trade_date,turnover_rate,turnover_rate_f,volume_ratio,pe,pe_ttm,pb,ps,ps_ttm,dv_ratio,dv_ttm,total_mv,circ_mv",
        )),
        ("limit_list", window[-30:], lambda d: pro.limit_list_d(trade_date=d)),
    ]

    for tbl, win, fetcher in specs:
        miss = _missing(tbl, win)
        if not miss:
            stats["tables"][tbl] = {"fetched": 0, "cached": True}
            continue
        chunks: list[pd.DataFrame] = []
        for d in miss:
            try:
                df = fetcher(d)
                stats["calls"] += 1
                if df is not None and not df.empty:
                    chunks.append(df)
                if len(miss) > 5:
                    time.sleep(0.15)
            except Exception:
                continue
        if chunks:
            total_rows = upsert_dated_table(tbl, pd.concat(chunks, ignore_index=True), keep_days=max(len(win) + 10, 40))
            stats["tables"][tbl] = {"fetched": len(chunks), "rows": total_rows}
        else:
            stats["tables"][tbl] = {"fetched": 0}

    stats["ok"] = True
    return stats
