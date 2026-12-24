# -*- coding: utf-8 -*-
"""核心行业/主题 ETF 份额申赎每日采集脚本。

复用 `etf_flow_data.py` 已验证的上交所/深交所份额与天天基金同日净值/拆分核对路径，
独立落盘至 `data/portrait/sector_etf_flows.json`，不影响原有宽基 ETF 观测文件。

用法：
  python daily_sector_etf_flows.py              # 常规增量（首跑回填 45 天，日常补齐近 6 天）
  python daily_sector_etf_flows.py --backfill 90
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import io
import json
from pathlib import Path
import warnings

import pandas as pd

from data_freshness import norm_date
import etf_flow_data as efd
from market_watch import numeric
from market_watch_data import calendar, last_close_day
import sector_etf_flows as sef
from update_schedule import beijing_now

ROOT = Path(__file__).resolve().parent
PATH = ROOT / sef.OUT_PATH
POOL_CODES = set(sef.SECTOR_ETF_POOL.keys())


def _read_existing() -> dict:
    try:
        return json.loads(PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _sse_day_sector(date: str) -> list[dict]:
    formatted = f"{date[:4]}-{date[4:6]}-{date[6:]}"
    payload = efd.get(
        "https://query.sse.com.cn/commonQuery.do",
        dict(
            sqlId="COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L",
            STAT_DATE=formatted,
            isPagination="true",
            **{"pageHelp.pageSize": 10000, "pageHelp.pageNo": 1},
        ),
        efd.SSE,
    ).json()
    records = payload.get("result") or []
    page_help = payload.get("pageHelp") or {}
    total = page_help.get("total")
    if not records:
        if str(total or "0") == "0":
            raise ValueError("上交所份额尚未发布")
        raise ValueError("上交所份额分页不完整")
    if len(records) != int(total or -1):
        raise ValueError("上交所份额分页不完整")
    rows = []
    for r in records:
        if norm_date(r.get("STAT_DATE")) != date:
            raise ValueError("上交所份额日期不符")
        symbol = str(r.get("SEC_CODE")) + ".SH"
        shares = numeric(r.get("TOT_VOL"))
        if symbol in POOL_CODES and shares is not None and shares > 0:
            rows.append(dict(date=date, symbol=symbol, shares=shares * 10000, share_source="上交所"))
    if len({r["symbol"] for r in rows}) != len(rows):
        raise ValueError("上交所份额重复")
    return rows


def _szse_range_sector(start: str, end: str) -> list[dict]:
    def dashed(d: str) -> str:
        return f"{d[:4]}-{d[4:6]}-{d[6:]}"

    response = efd.get(
        "https://www.szse.cn/api/report/ShowReport",
        dict(
            SHOWTYPE="xlsx",
            CATALOGID="scsj_fund_jjgm",
            TABKEY="tab1",
            txtStart=dashed(start),
            txtEnd=dashed(end),
            jjlb="ETF",
        ),
        efd.SZSE,
    )
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", UserWarning)
        frame = pd.read_excel(io.BytesIO(response.content), engine="openpyxl")
    units = {"基金规模(份)": 1, "基金规模(万份)": 10000}
    col = next((c for c in units if c in frame), None)
    if not col or not {"日期", "基金代码"} <= set(frame):
        raise ValueError("深交所份额表头或单位变化")
    rows = []
    for r in frame.to_dict("records"):
        date = norm_date(str(r["日期"])[:10])
        code = numeric(r["基金代码"])
        if not date or code is None:
            continue
        if not start <= date <= end:
            raise ValueError("深交所份额日期不符")
        symbol = f"{int(code):06d}.SZ"
        shares = numeric(str(r[col]).replace(",", ""))
        if symbol in POOL_CODES and shares is not None and shares > 0:
            rows.append(dict(date=date, symbol=symbol, shares=shares * units[col], share_source="深交所"))
    if not rows or len({(r["date"], r["symbol"]) for r in rows}) != len(rows):
        raise ValueError("深交所份额缺失或重复")
    return rows


def collect(backfill: int = 0) -> dict:
    old = _read_existing()
    cutoff = last_close_day()
    cal = calendar()
    all_open = sorted({norm_date(d) for d in cal.get("open_dates", []) if norm_date(d) and norm_date(d) <= cutoff})
    count = min(backfill, 180) if backfill > 0 else (45 if not old.get("rows") else 6)
    days = all_open[-max(2, count):]
    if not days:
        raise ValueError("交易日历缺失")

    errors: list[str] = []
    shares: list[dict] = []
    navs: list[dict] = []
    splits: dict = dict(old.get("splits") or {})

    def safe(label: str, fn, *args):
        try:
            return fn(*args), None
        except Exception as exc:  # noqa: BLE001
            return [], f"{label}：{efd._error_summary(exc)}"

    with ThreadPoolExecutor(max_workers=4) as pool:
        for rows, err in pool.map(lambda d: safe("沪市行业ETF份额 " + d, _sse_day_sector, d), days):
            shares.extend(rows)
            if err:
                errors.append(err)

    for offset in range(0, len(days), 45):
        chunk = days[offset:offset + 45]
        rows, err = safe(f"深市行业ETF份额 {chunk[0]}—{chunk[-1]}", _szse_range_sector, chunk[0], chunk[-1])
        shares.extend(rows)
        if err:
            errors.append(err)

    symbols = sorted(POOL_CODES)
    with ThreadPoolExecutor(max_workers=4) as pool:
        for rows, err in pool.map(lambda c: safe("净值 " + c, efd.nav_history, c, days[0], cutoff), symbols):
            navs.extend(rows)
            if err:
                errors.append(err)
        for code, (val, err) in zip(symbols, pool.map(lambda c: safe("折算 " + c, efd.split_history, c, cutoff), symbols)):
            if not err:
                splits[code] = val
            else:
                splits.setdefault(code, dict(status="unavailable", dates=[]))
                errors.append(err)

    merged = {(r["date"], r["symbol"]): r for r in old.get("rows", []) if r.get("symbol") in POOL_CODES}
    for r in shares:
        key = (r["date"], r["symbol"])
        merged[key] = dict(merged.get(key, dict(nav=None)), **r)
    for r in navs:
        key = (r["date"], r["symbol"])
        if key in merged:
            merged[key]["nav"] = r["nav"]

    # 保留最近 180 个交易日，防止 JSON 体积无限膨胀
    keep_days = set(all_open[-180:])
    final_rows = [v for (d, _), v in sorted(merged.items()) if d in keep_days]
    flow_df = sef.daily_sector_flows(final_rows, all_open, cutoff, splits=splits)
    summary = sef.summarize_sector_etfs(flow_df)

    return {
        "version": 1,
        "collected_at": beijing_now().isoformat(),
        "cutoff": cutoff,
        "pool": sef.SECTOR_ETF_POOL,
        "rows": final_rows,
        "splits": splits,
        "summary": summary,
        "errors": errors,
        "status": "partial" if errors else "ok",
        "source": "份额：上交所/深交所；净值与折算：天天基金",
        "disclaimer": sef.DISCLAIMER,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="核心行业/主题 ETF 份额申赎采集")
    parser.add_argument("--backfill", type=int, default=0, help="历史回填交易日数（上限 180）")
    args = parser.parse_args()
    try:
        payload = collect(args.backfill)
    except Exception as exc:
        print(f"行业 ETF 份额采集失败：{type(exc).__name__}: {exc}", flush=True)
        return 3

    if not payload.get("rows"):
        print("行业 ETF 份额未取得任何有效记录，保留已有文件。", flush=True)
        for err in payload.get("errors", [])[:6]:
            print("  !", err, flush=True)
        return 2

    PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    tmp.replace(PATH)

    summary = payload.get("summary") or {}
    print(
        f"行业 ETF 份额已更新至 {summary.get('date') or '—'}：{len(payload['rows'])} 条观测，"
        f"{summary.get('count', 0)} 只 ETF，错误 {len(payload.get('errors') or [])} 条",
        flush=True,
    )
    return 2 if payload.get("errors") else 0


if __name__ == "__main__":
    raise SystemExit(main())
