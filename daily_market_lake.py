"""Wave-0 daily Market Lake ingestion step (runs once per night after calendar).

Populates the shared local rolling Parquet store (`market_lake`) so downstream
batch scripts (`daily_breakout`, `daily_radar`, `daily_screener`, `daily_style_factors`, etc.)
read locally with 0 redundant Tushare calls.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import sys
import time

import tushare as ts

import market_lake
from data_freshness import norm_date
from update_schedule import beijing_now

ROOT = Path(__file__).resolve().parent


def main() -> int:
    token = (os.environ.get("TUSHARE_TOKEN") or os.environ.get("QP_TUSHARE_TOKEN") or "").strip()
    if not token:
        print("[market_lake] 未配置 TUSHARE_TOKEN，跳过数据湖增量同步。")
        return 0

    cal_path = ROOT / "data" / "trading_calendar.json"
    if not cal_path.is_file():
        print("[market_lake] 缺少 data/trading_calendar.json，跳过。")
        return 0
    cal = json.loads(cal_path.read_text(encoding="utf-8"))
    open_dates = sorted(d for d in (cal.get("open_dates") or []) if norm_date(d) == d)
    if not open_dates:
        print("[market_lake] 交易日历为空，跳过。")
        return 0

    target = norm_date(os.environ.get("CHILAM_DIGEST_DATE"))
    if not target:
        now = beijing_now()
        today = now.strftime("%Y%m%d")
        cutoff = today if (now.hour, now.minute) >= (15, 10) else open_dates[-1]
        elig = [d for d in open_dates if d <= cutoff]
        target = elig[-1] if elig else open_dates[-1]

    ts.set_token(token)
    pro = ts.pro_api()
    t0 = time.perf_counter()
    stats = market_lake.sync_daily_lake(pro, open_dates, target_date=target)
    elapsed = time.perf_counter() - t0
    print(f"[market_lake] target={target} calls={stats.get('calls', 0)} elapsed={elapsed:.2f}s tables={stats.get('tables')}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
