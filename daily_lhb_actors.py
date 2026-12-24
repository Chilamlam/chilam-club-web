# -*- coding: utf-8 -*-
"""龙虎榜公开席位结构每日跑批脚本。

从 Tushare `top_inst(trade_date=td)` 按交易日拉取全市场龙虎榜席位明细，
去重归类后增量落盘至：
  - data/portrait/lhb_actors_history.csv（保留近 120 个交易日）
  - data/portrait/lhb_actors_latest.json

用法：
  python daily_lhb_actors.py              # 常规增量（首跑回填 25 天，日常补齐近 5 天缺口）
  python daily_lhb_actors.py --backfill 60
"""
from __future__ import annotations

import argparse
import datetime as dt
import gzip
import json
import os
from pathlib import Path
import time
import tomllib

import pandas as pd

from data_freshness import norm_date
import lhb_actors as la
from update_schedule import beijing_now

ROOT = Path(__file__).resolve().parent
HISTORY_PATH = ROOT / la.HISTORY_PATH
LATEST_PATH = ROOT / la.LATEST_PATH
MAX_HISTORY_DAYS = 120
REQUEST_SLEEP = 0.28


def _resolve_token() -> str:
    token = (os.getenv("TUSHARE_TOKEN") or os.getenv("QP_TUSHARE_TOKEN") or "").strip()
    if token:
        return token
    local_tok = ROOT / "quantplay" / "server" / ".local_token"
    if local_tok.is_file():
        t = local_tok.read_text(encoding="utf-8").strip()
        if t:
            return t
    sec_path = ROOT / ".streamlit" / "secrets.toml"
    if sec_path.is_file():
        try:
            sec = tomllib.loads(sec_path.read_text(encoding="utf-8"))
            token = str((sec.get("db") or {}).get("TUSHARE_TOKEN") or sec.get("TUSHARE_TOKEN") or "").strip()
        except Exception:
            token = ""
    return token


def _load_stock_meta() -> dict[str, dict[str, str]]:
    """优先从本地 screener 宽表读取标的 name / sw_l1 / sw_l2 映射，不额外消耗 API 额度。"""
    meta: dict[str, dict[str, str]] = {}
    uni = ROOT / "data" / "screener" / "universe.csv.gz"
    if uni.is_file():
        try:
            with gzip.open(uni, "rt", encoding="utf-8") as fh:
                df = pd.read_csv(fh, usecols=["ts_code", "name", "sw_l1", "sw_l2", "ts_industry"], dtype=str)
            for r in df.fillna("").to_dict("records"):
                meta[r["ts_code"]] = {
                    "name": r["name"],
                    "sw_l1": r["sw_l1"],
                    "sw_l2": r["sw_l2"] or r["ts_industry"],
                    "industry": r["ts_industry"],
                }
            return meta
        except Exception:
            pass
    snap = ROOT / "data" / "market_snapshot.csv"
    if snap.is_file():
        try:
            df = pd.read_csv(snap, dtype=str).fillna("")
            for r in df.to_dict("records"):
                code = r.get("ts_code") or ""
                if code:
                    meta[code] = {
                        "name": r.get("name") or code,
                        "sw_l1": "",
                        "sw_l2": r.get("industry") or "",
                        "industry": r.get("industry") or "",
                    }
        except Exception:
            pass
    return meta


def _trading_dates(pro, cutoff: str, count: int) -> list[str]:
    cal_file = ROOT / "data" / "trading_calendar.json"
    if cal_file.is_file():
        try:
            cal = json.loads(cal_file.read_text(encoding="utf-8"))
            opens = sorted(norm_date(d) for d in (cal.get("open_dates") or []) if norm_date(d) and norm_date(d) <= cutoff)
            if len(opens) >= count:
                return opens[-count:]
        except Exception:
            pass
    start = (dt.datetime.strptime(cutoff, "%Y%m%d") - dt.timedelta(days=max(90, count * 2))).strftime("%Y%m%d")
    df = pro.trade_cal(exchange="", start_date=start, end_date=cutoff, is_open="1")
    if df is None or df.empty:
        return []
    opens = sorted(norm_date(d) for d in df["cal_date"].astype(str) if norm_date(d) <= cutoff)
    return opens[-count:]


def _fetch_top_inst(pro, trade_date: str) -> pd.DataFrame | None:
    last_exc = None
    for attempt in range(3):
        try:
            df = pro.top_inst(trade_date=trade_date)
            if df is None or df.empty:
                return pd.DataFrame()
            # 严格校验返回日期，防止接口静默忽略参数返回错日数据
            if "trade_date" in df.columns:
                days = {norm_date(d) for d in df["trade_date"].astype(str)} - {""}
                if days and days != {trade_date}:
                    print(f"[!] top_inst({trade_date}) 返回异常日期 {sorted(days)}，拒收", flush=True)
                    return None
            return df
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
            if any(w in str(exc).lower() for w in ("权限", "积分", "token")):
                print(f"[!] top_inst({trade_date}) 权限不足或凭据错误（{type(exc).__name__}）", flush=True)
                return None
            time.sleep(1.0 * (attempt + 1))
    print(f"[!] top_inst({trade_date}) 失败：{type(last_exc).__name__}", flush=True)
    return None


def main() -> int:
    parser = argparse.ArgumentParser(description="龙虎榜公开席位结构日更归档")
    parser.add_argument("--backfill", type=int, default=0, help="历史回填交易日数（上限 120）")
    args = parser.parse_args()

    token = _resolve_token()
    if not token:
        print("龙虎榜席位结构未更新：缺少 TUSHARE_TOKEN，保留已有文件。", flush=True)
        return 2

    import tushare as ts

    pro = ts.pro_api(token, timeout=15)
    now = beijing_now()
    # 交易所龙虎榜一般 17:30 后披露完整；早于 17:30 只拉至前一交易日
    ref = now - dt.timedelta(days=1) if (now.hour, now.minute) < (17, 30) else now
    cutoff = ref.strftime("%Y%m%d")

    old = la.load_history(str(HISTORY_PATH))
    known_dates = set(old["date"].astype(str)) if not old.empty else set()
    stock_meta = _load_stock_meta()

    target_n = min(args.backfill, MAX_HISTORY_DAYS) if args.backfill > 0 else (25 if old.empty else 5)
    try:
        cand_days = _trading_dates(pro, cutoff, target_n)
    except Exception as exc:
        print(f"龙虎榜席位结构获取交易日历失败：{type(exc).__name__}", flush=True)
        return 3
    if not cand_days:
        print("龙虎榜席位结构：交易日历为空", flush=True)
        return 2

    # 始终重拉最近 1 个交易日（防止昨日初版不完整），更早日期已归档则跳过
    latest_cand = cand_days[-1]
    to_fetch = [d for d in cand_days if d not in known_dates or d == latest_cand]
    print(f"龙虎榜席位归档：计划检查 {len(to_fetch)} 个交易日（区间 {cand_days[0]}~{cand_days[-1]}）", flush=True)

    new_rows: list[dict] = []
    latest_detail: dict | None = None
    errors = 0

    for idx, td in enumerate(to_fetch):
        raw = _fetch_top_inst(pro, td)
        if raw is None:
            errors += 1
            continue
        if raw.empty:
            print(f"  - {td}: 无龙虎榜记录或尚未披露", flush=True)
            continue
        row, detail = la.summarize_day(raw, td, stock_meta=stock_meta)
        if row:
            new_rows.append(row)
            if latest_detail is None or td >= str(latest_detail.get("date") or ""):
                latest_detail = detail
            print(
                f"  + {td}: 上榜 {row['stock_count']} 只 | 机构净买 {row['inst_net_yi']:+.2f}亿 | 陆股通净买 {row['nb_net_yi']:+.2f}亿",
                flush=True,
            )
        if idx + 1 < len(to_fetch):
            time.sleep(REQUEST_SLEEP)

    if new_rows:
        merged = pd.concat([old, pd.DataFrame(new_rows)], ignore_index=True)
        merged = merged.drop_duplicates(subset=["date"], keep="last").sort_values("date").tail(MAX_HISTORY_DAYS)
        merged = merged[la.HISTORY_COLS].reset_index(drop=True)
    else:
        merged = old

    if merged.empty:
        print("龙虎榜席位结构：未取得任何有效交易日数据，不覆盖归档。", flush=True)
        return 2

    # 若最新日已在旧归档里且本次未刷新 latest_detail，尝试保留旧 JSON 里同日的标的/行业明细
    if latest_detail is None and LATEST_PATH.is_file():
        try:
            prev_json = json.loads(LATEST_PATH.read_text(encoding="utf-8"))
            if norm_date((prev_json.get("latest") or {}).get("date")) == str(merged.iloc[-1]["date"]):
                latest_detail = prev_json.get("latest")
        except Exception:
            pass

    payload = la.build_latest_payload(merged, latest_detail=latest_detail)
    payload["generated_at"] = now.isoformat()
    payload["source"] = "tushare.top_inst"

    HISTORY_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp_csv = HISTORY_PATH.with_suffix(".tmp")
    merged.to_csv(tmp_csv, index=False, encoding="utf-8")
    tmp_csv.replace(HISTORY_PATH)

    tmp_json = LATEST_PATH.with_suffix(".tmp")
    tmp_json.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp_json.replace(LATEST_PATH)

    print(
        f"龙虎榜席位结构已更新至 {payload['date']}（共归档 {payload['archive_days']} 个交易日，本次新增/刷新 {len(new_rows)} 日）",
        flush=True,
    )
    return 2 if errors > 0 and not new_rows else 0


if __name__ == "__main__":
    raise SystemExit(main())
