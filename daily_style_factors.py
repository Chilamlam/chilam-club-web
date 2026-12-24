# -*- coding: utf-8 -*-
"""三层市场风格与量化多空因子每日采集/回填跑批脚本。

三层数据产物（落盘至 data/portrait/，轻量小体积）：
  1. style_index_history.csv   : 19 只官方中证/国证风格指数（含大中小×成长价值六宫格、红利、市值全光谱，保留 500 天）
  2. sw_style_history.csv      : 16 只申万官方风格指数（估值/盈利质量/股价，保留 300 天）
  3. quant_factors_history.csv : 6 大零前视偏差多空量化因子（动量/反转/抱团/微盘/低波/高换手）+ Top50/100 成交占比（保留 260 天）
  4. style_latest.json         : 统一 6 轴市场风格基因图谱摘要与 60 日曲线

全市场个股日线中间缓存保存在 gitignore 目录 `quantplay/.cache/style_factor_raw/`，
首跑回填后，日常每日增量仅需极少 API 请求（约 20~25 次调用，10 秒内完成）。

用法：
  python daily_style_factors.py                # 常规增量（空库时自动回填：官方指数500d / 申万90d / 量化因子110d）
  python daily_style_factors.py --backfill 150 # 指定申万与量化因子回填窗口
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
import style_factors as sf
from update_schedule import beijing_now

ROOT = Path(__file__).resolve().parent
INDEX_HIST = ROOT / sf.INDEX_HIST_PATH
SW_HIST = ROOT / sf.SW_STYLE_HIST_PATH
QF_HIST = ROOT / sf.QUANT_FACTOR_HIST_PATH
STYLE_LATEST = ROOT / sf.STYLE_LATEST_PATH
RAW_CACHE_DIR = Path(os.environ.get("QP_CACHE_DIR") or (ROOT / "quantplay" / ".cache")) / "style_factor_raw"

MAX_INDEX_DAYS = 500
MAX_SW_DAYS = 300
MAX_QF_DAYS = 260
WARMUP_DAYS = 65  # 计算 T-60->T-6 中期动量所需最少历史前置交易日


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


def _call_retry(fn, retries: int = 3, sleep_base: float = 0.8, **kw) -> pd.DataFrame:
    last_exc = None
    for attempt in range(retries):
        try:
            df = fn(**kw)
            return df if isinstance(df, pd.DataFrame) else pd.DataFrame()
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
            if any(w in str(exc).lower() for w in ("权限", "积分", "token")):
                raise
            time.sleep(sleep_base * (attempt + 1))
    if last_exc:
        raise last_exc
    return pd.DataFrame()


def _open_dates(pro, cutoff: str, count: int) -> list[str]:
    start = (dt.datetime.strptime(cutoff, "%Y%m%d") - dt.timedelta(days=int(count * 1.65) + 40)).strftime("%Y%m%d")
    df = _call_retry(pro.trade_cal, exchange="SSE", start_date=start, end_date=cutoff, is_open="1")
    if df.empty:
        return []
    days = sorted(norm_date(d) for d in df["cal_date"].astype(str) if norm_date(d) <= cutoff)
    return days[-count:]


def _read_csv(path: Path) -> pd.DataFrame:
    if not path.is_file():
        return pd.DataFrame()
    try:
        df = pd.read_csv(path, dtype={"date": str, "ts_code": str})
        if "date" in df.columns:
            df["date"] = df["date"].map(norm_date)
        return df
    except Exception:
        return pd.DataFrame()


def _write_csv(path: Path, df: pd.DataFrame) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    df.to_csv(tmp, index=False, encoding="utf-8")
    tmp.replace(path)


# =====================================================================
# Layer 1: 19 只官方中证 / 国证风格指数
# =====================================================================
def update_official_indices(pro, cutoff: str, backfill_days: int = 0) -> pd.DataFrame:
    old = _read_csv(INDEX_HIST)
    need_days = MAX_INDEX_DAYS if (old.empty or backfill_days >= 200) else max(25, backfill_days)
    start = (dt.datetime.strptime(cutoff, "%Y%m%d") - dt.timedelta(days=int(need_days * 1.6) + 20)).strftime("%Y%m%d")

    frames: list[pd.DataFrame] = []
    ok_cnt = 0
    for meta in sf.OFFICIAL_STYLE_INDICES:
        code = meta["ts_code"]
        try:
            raw = _call_retry(
                pro.index_daily,
                ts_code=code,
                start_date=start,
                end_date=cutoff,
                fields="ts_code,trade_date,close,pct_chg,amount",
            )
            if raw.empty:
                continue
            part = pd.DataFrame({
                "date": raw["trade_date"].map(norm_date),
                "ts_code": raw["ts_code"].astype(str),
                "name": meta["name"],
                "close": pd.to_numeric(raw["close"], errors="coerce"),
                "pct_chg": pd.to_numeric(raw["pct_chg"], errors="coerce"),
                "amount_yi": pd.to_numeric(raw["amount"], errors="coerce") / 1e5,
            })
            part = part[(part["date"] != "") & (part["date"] <= cutoff) & part["close"].notna()]
            if not part.empty:
                frames.append(part)
                ok_cnt += 1
        except Exception as exc:
            print(f"  [!] 官方风格指数 {code} 拉取失败: {type(exc).__name__}", flush=True)
        time.sleep(0.08)

    if frames:
        fresh = pd.concat(frames, ignore_index=True)
        merged = pd.concat([old, fresh], ignore_index=True) if not old.empty else fresh
        merged = merged.drop_duplicates(["date", "ts_code"], keep="last").sort_values(["date", "ts_code"])
        keep_dates = sorted(merged["date"].unique())[-MAX_INDEX_DAYS:]
        merged = merged[merged["date"].isin(set(keep_dates))].reset_index(drop=True)
        _write_csv(INDEX_HIST, merged)
        print(f"Layer 1 官方风格指数：{ok_cnt}/{len(sf.OFFICIAL_STYLE_INDICES)} 只成功，共 {merged['date'].nunique()} 个交易日（至 {merged['date'].max()}）", flush=True)
        return merged
    return old


# =====================================================================
# Layer 2: 16 只申万官方风格指数（sw_daily 8018xx）
# =====================================================================
def update_sw_styles(pro, open_days: list[str], target_count: int) -> pd.DataFrame:
    old = _read_csv(SW_HIST)
    known = set(old["date"].unique()) if not old.empty else set()
    cand = open_days[-min(target_count, len(open_days)):]
    latest_d = cand[-1] if cand else ""
    to_fetch = [d for d in cand if d not in known or d == latest_d]
    codes = set(sf.SW_STYLE_INDICES.keys())

    frames: list[pd.DataFrame] = []
    for idx, td in enumerate(to_fetch):
        try:
            raw = _call_retry(pro.sw_daily, trade_date=td)
            if raw.empty:
                continue
            ret_days = {norm_date(x) for x in raw["trade_date"].astype(str)} - {""}
            if ret_days != {td}:
                continue
            sub = raw[raw["ts_code"].astype(str).isin(codes)].copy()
            if sub.empty:
                continue
            part = pd.DataFrame({
                "date": td,
                "ts_code": sub["ts_code"].astype(str),
                "name": sub["ts_code"].astype(str).map(lambda c: sf.SW_STYLE_INDICES[c]["name"]),
                "close": pd.to_numeric(sub["close"], errors="coerce"),
                "pct_chg": pd.to_numeric(sub["pct_change"], errors="coerce"),
                "amount_yi": pd.to_numeric(sub["amount"], errors="coerce") / 1e5,
                "pe": pd.to_numeric(sub["pe"], errors="coerce") if "pe" in sub.columns else float("nan"),
                "pb": pd.to_numeric(sub["pb"], errors="coerce") if "pb" in sub.columns else float("nan"),
            })
            frames.append(part)
        except Exception as exc:
            print(f"  [!] sw_daily({td}) 失败: {type(exc).__name__}", flush=True)
        if idx + 1 < len(to_fetch):
            time.sleep(0.12)

    if frames:
        fresh = pd.concat(frames, ignore_index=True)
        merged = pd.concat([old, fresh], ignore_index=True) if not old.empty else fresh
        merged = merged.drop_duplicates(["date", "ts_code"], keep="last").sort_values(["date", "ts_code"])
        keep_dates = sorted(merged["date"].unique())[-MAX_SW_DAYS:]
        merged = merged[merged["date"].isin(set(keep_dates))].reset_index(drop=True)
        _write_csv(SW_HIST, merged)
        print(f"Layer 2 申万风格指数：新增/刷新 {len(frames)} 日，共 {merged['date'].nunique()} 个交易日（至 {merged['date'].max()}）", flush=True)
        return merged
    print(f"Layer 2 申万风格指数：沿用已有 {old['date'].nunique() if not old.empty else 0} 日", flush=True)
    return old


# =====================================================================
# Layer 3: 6 大零前视偏差多空量化因子（带日截面本地压缩缓存）
# =====================================================================
def _load_st_codes(pro) -> set[str]:
    try:
        df = _call_retry(pro.stock_basic, exchange="", list_status="L", fields="ts_code,name")
        if df.empty:
            return set()
        mask = df["name"].astype(str).str.contains("ST|退", regex=True, na=False)
        return set(df.loc[mask, "ts_code"].astype(str))
    except Exception:
        return set()


def _fetch_and_cache_day_cross_section(pro, td: str, st_codes: set[str]) -> pd.DataFrame:
    RAW_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cache_file = RAW_CACHE_DIR / f"{td}.csv.gz"
    if cache_file.is_file():
        try:
            with gzip.open(cache_file, "rt", encoding="utf-8") as fh:
                return pd.read_csv(fh, dtype={"ts_code": str, "date": str})
        except Exception:
            pass

    d = _call_retry(pro.daily, trade_date=td, fields="ts_code,trade_date,close,pct_chg,amount")
    if d.empty:
        return pd.DataFrame()
    if {norm_date(x) for x in d["trade_date"].astype(str)} - {""} != {td}:
        return pd.DataFrame()
    a = _call_retry(pro.adj_factor, trade_date=td, fields="ts_code,adj_factor")
    b = _call_retry(pro.daily_basic, trade_date=td, fields="ts_code,total_mv,turnover_rate,turnover_rate_f")

    m = d[["ts_code", "close", "pct_chg", "amount"]].copy()
    if not a.empty:
        m = m.merge(a[["ts_code", "adj_factor"]], on="ts_code", how="left")
    else:
        m["adj_factor"] = 1.0
    if not b.empty:
        b = b.copy()
        b["turnover_rate"] = pd.to_numeric(b.get("turnover_rate_f"), errors="coerce").fillna(
            pd.to_numeric(b.get("turnover_rate"), errors="coerce")
        )
        m = m.merge(b[["ts_code", "total_mv", "turnover_rate"]], on="ts_code", how="left")
    else:
        m["total_mv"] = float("nan")
        m["turnover_rate"] = float("nan")

    m["date"] = td
    m["is_st"] = m["ts_code"].astype(str).isin(st_codes).astype(int)
    cols = ["date", "ts_code", "close", "pct_chg", "amount", "total_mv", "turnover_rate", "adj_factor", "is_st"]
    m = m[cols]

    tmp = cache_file.with_suffix(".tmp")
    with gzip.open(tmp, "wt", encoding="utf-8") as fh:
        m.to_csv(fh, index=False)
    tmp.replace(cache_file)
    return m


def update_quant_factors(pro, open_days: list[str], factor_days_target: int) -> pd.DataFrame:
    old = _read_csv(QF_HIST)
    known_factor_days = set(old["date"].unique()) if not old.empty else set()

    # 需要计算的目标因子日
    target_days = open_days[-min(factor_days_target, len(open_days)):]
    latest_d = target_days[-1] if target_days else ""
    missing_targets = [d for d in target_days if d not in known_factor_days or d == latest_d]
    if not missing_targets:
        print(f"Layer 3 量化多空因子：已最新（共 {len(old)} 日，至 {old['date'].max()}）", flush=True)
        return old

    # 为最早的待计算日往前预留 WARMUP_DAYS 个交易日（供 T-60 -> T-6 动量计算）
    earliest_target = missing_targets[0]
    try:
        idx_earliest = open_days.index(earliest_target)
    except ValueError:
        idx_earliest = 0
    panel_start_idx = max(0, idx_earliest - WARMUP_DAYS)
    needed_panel_days = open_days[panel_start_idx:]

    st_codes = _load_st_codes(pro)
    print(f"Layer 3 量化多空因子：需计算 {len(missing_targets)} 日（加载/拉取截面 {len(needed_panel_days)} 日）", flush=True)

    frames: list[pd.DataFrame] = []
    fetched_net = 0
    for td in needed_panel_days:
        cache_hit = (RAW_CACHE_DIR / f"{td}.csv.gz").is_file()
        try:
            day_df = _fetch_and_cache_day_cross_section(pro, td, st_codes)
            if not day_df.empty:
                frames.append(day_df)
            if not cache_hit:
                fetched_net += 1
                time.sleep(0.10)
        except Exception as exc:
            print(f"  [!] 全市场截面({td}) 拉取失败: {type(exc).__name__}", flush=True)

    if len(frames) < 15:
        print("Layer 3 量化多空因子：有效截面不足 15 日，保留旧文件", flush=True)
        return old

    panel = pd.concat(frames, ignore_index=True)
    fresh_qf = sf.compute_quant_factors_for_panel(panel, target_dates=missing_targets)
    if fresh_qf.empty:
        print("Layer 3 量化多空因子：本次未产出新因子行，保留旧文件", flush=True)
        return old

    merged = pd.concat([old, fresh_qf], ignore_index=True) if not old.empty else fresh_qf
    merged = merged.drop_duplicates("date", keep="last").sort_values("date").tail(MAX_QF_DAYS).reset_index(drop=True)
    _write_csv(QF_HIST, merged)
    print(
        f"Layer 3 量化多空因子：网络拉取 {fetched_net} 日截面，新增/刷新 {len(fresh_qf)} 日因子，"
        f"共归档 {len(merged)} 日（至 {merged['date'].max()}）",
        flush=True,
    )
    return merged


def main() -> int:
    parser = argparse.ArgumentParser(description="三层市场风格与量化多空因子采集与回填")
    parser.add_argument("--backfill", type=int, default=0, help="回填交易日数（申万风格与量化因子）")
    args = parser.parse_args()

    token = _resolve_token()
    if not token:
        print("风格因子未更新：缺少 TUSHARE_TOKEN，保留已有文件。", flush=True)
        return 2

    import tushare as ts

    pro = ts.pro_api(token, timeout=15)
    now = beijing_now()
    # sw_daily 约 18:30 更新；早于 18:30 锚定至昨日交易日
    ref = now - dt.timedelta(days=1) if (now.hour, now.minute) < (18, 30) else now
    cutoff = ref.strftime("%Y%m%d")

    old_sw = _read_csv(SW_HIST)
    old_qf = _read_csv(QF_HIST)

    sw_target = min(args.backfill, MAX_SW_DAYS) if args.backfill > 0 else (80 if old_sw.empty else 5)
    qf_target = min(args.backfill, 180) if args.backfill > 0 else (65 if old_qf.empty else 5)

    cal_need = max(sw_target, qf_target + WARMUP_DAYS) + 15
    try:
        open_days = _open_dates(pro, cutoff, cal_need)
    except Exception as exc:
        print(f"风格因子获取交易日历失败: {type(exc).__name__}", flush=True)
        return 3
    if not open_days:
        print("风格因子：交易日历为空", flush=True)
        return 2

    idx_df = update_official_indices(pro, cutoff, backfill_days=args.backfill)
    sw_df = update_sw_styles(pro, open_days, target_count=sw_target)
    qf_df = update_quant_factors(pro, open_days, factor_days_target=qf_target)

    summary = sf.build_style_summary(
        index_hist=idx_df,
        sw_style_hist=sw_df,
        quant_factor_hist=qf_df,
        generated_at=now.isoformat(),
    )
    STYLE_LATEST.parent.mkdir(parents=True, exist_ok=True)
    tmp = STYLE_LATEST.with_suffix(".tmp")
    tmp.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(STYLE_LATEST)

    print(
        f"市场风格基因图谱已更新至 {summary.get('date') or '—'} | "
        f"6轴完成 {len(summary.get('style_axes') or [])}/6 | 画像：{summary.get('style_headline')}",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
