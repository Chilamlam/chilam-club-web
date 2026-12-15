"""Backfill up to 1 year (250 trading days) of exact 09:25 A-share call-auction snapshots via Tushare stk_auction.

Usage:
    python backfill_auction_history.py --days 250
    python backfill_auction_history.py --days 5 --force
"""
from __future__ import annotations

import argparse
from collections import Counter
import datetime as dt
import gzip
import json
import math
import os
from pathlib import Path
import re
import sys
import time
import tomllib

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from quantplay.server import intraday_data as I  # noqa: E402

CST = dt.timezone(dt.timedelta(hours=8))
A_SHARE_RE = re.compile(r"^(?:6\d{5}\.SH|[03]\d{5}\.SZ|[489]\d{5}\.BJ)$")


def _load_tushare_token() -> str:
    tok = os.environ.get("QP_TUSHARE_TOKEN") or os.environ.get("TUSHARE_TOKEN") or ""
    if tok:
        return tok.strip()
    for p in (
        Path(os.environ.get("QP_SECRETS_FILE", "")) if os.environ.get("QP_SECRETS_FILE") else None,
        Path("/etc/chilam/secrets.toml"),
        ROOT / ".streamlit" / "secrets.toml",
    ):
        if p and p.is_file():
            try:
                cfg = tomllib.loads(p.read_text(encoding="utf-8"))
                tok = cfg.get("QP_TUSHARE_TOKEN") or cfg.get("TUSHARE_TOKEN") or (cfg.get("db") or {}).get("TUSHARE_TOKEN") or ""
                if tok:
                    return str(tok).strip()
            except Exception:
                pass
    return ""


def _num(v) -> float | None:
    try:
        f = float(v)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


def _fmt_date(d: str) -> str:
    return f"{d[:4]}-{d[4:6]}-{d[6:]}" if len(d) == 8 else d


def _approx_limit_pct(ts_code: str, name: str) -> float | None:
    n = (name or "").upper()
    if "ST" in n or n.startswith(("N", "C", "退")):
        return None
    if ts_code.endswith(".BJ"):
        return None
    if ts_code.startswith(("300", "301", "688", "689")):
        return 19.85
    return 9.85


def _write_gz(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f".{os.getpid()}.tmp.gz")
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    with gzip.open(tmp, "wb", compresslevel=5) as f:
        f.write(raw)
    tmp.replace(path)


def backfill(days: int = 250, force: bool = False, delay: float = 0.25) -> int:
    import tushare as ts

    tok = _load_tushare_token()
    if not tok:
        print("ERROR: Missing TUSHARE_TOKEN", file=sys.stderr)
        return 1
    pro = ts.pro_api(tok)

    arch_dir = I.CACHE / "auction_history"
    arch_dir.mkdir(parents=True, exist_ok=True)
    idx_path = arch_dir / "summary_index.json"
    try:
        summary_index = json.loads(idx_path.read_text(encoding="utf-8")) if idx_path.is_file() else {}
        if not isinstance(summary_index, dict):
            summary_index = {}
    except Exception:
        summary_index = {}

    now = dt.datetime.now(CST)
    today = now.strftime("%Y%m%d")
    start = (now.date() - dt.timedelta(days=int(days * 1.65) + 30)).strftime("%Y%m%d")
    cal_df = pro.trade_cal(exchange="SSE", start_date=start, end_date=today, is_open="1")
    open_dates = sorted(str(x) for x in cal_df["cal_date"].tolist() if str(x) <= today)
    if (now.hour, now.minute) < (9, 25) and open_dates and open_dates[-1] == today:
        open_dates = open_dates[:-1]
    target_dates = open_dates[-days:]
    if not target_dates:
        print("No open dates found.")
        return 1

    # Load stock_basic metadata once
    basic_df = pro.stock_basic(exchange="", list_status="L", fields="ts_code,name,industry")
    basic_map: dict[str, dict] = {}
    for r in basic_df.to_dict("records"):
        c = str(r.get("ts_code") or "")
        if A_SHARE_RE.match(c):
            basic_map[c] = {"name": str(r.get("name") or c), "industry": str(r.get("industry") or "未分类")}
    # Include delisted/paused names gracefully so 1-year-old stocks still have names
    try:
        del_df = pro.stock_basic(exchange="", list_status="D", fields="ts_code,name,industry")
        for r in del_df.to_dict("records"):
            c = str(r.get("ts_code") or "")
            if c and c not in basic_map and A_SHARE_RE.match(c):
                basic_map[c] = {"name": str(r.get("name") or c), "industry": str(r.get("industry") or "未分类")}
    except Exception:
        pass

    # Process newest -> oldest so today & recent 30 days become usable within seconds
    prev_map = {target_dates[i]: (target_dates[i - 1] if i > 0 else "") for i in range(len(target_dates))}
    done = skipped = failed = 0
    latest_td = target_dates[-1]

    for td in reversed(target_dates):
        gz_path = arch_dir / f"{td}.json.gz"
        if not force and gz_path.is_file() and td in summary_index:
            skipped += 1
            continue

        try:
            df = pro.stk_auction(trade_date=td)
            if df is None or df.empty:
                failed += 1
                print(f"[{td}] empty stk_auction, skipping", flush=True)
                continue

            # Optional exact stk_limit & prior limit_list_d for recent 35 trading days (keeps backfill fast)
            limits_map: dict[str, tuple[float, float]] = {}
            prior_boards: dict[str, int] = {}
            is_recent = td >= target_dates[max(0, len(target_dates) - 35)]
            prev_td = prev_map.get(td, "")
            if is_recent:
                try:
                    ldf = pro.stk_limit(trade_date=td)
                    if ldf is not None and not ldf.empty:
                        for lr in ldf.to_dict("records"):
                            u_l, d_l = _num(lr.get("up_limit")), _num(lr.get("down_limit"))
                            if u_l and d_l:
                                limits_map[str(lr["ts_code"])] = (u_l, d_l)
                except Exception:
                    pass
                if prev_td:
                    try:
                        pdf = pro.limit_list_d(trade_date=prev_td, limit_type="U")
                        if pdf is not None and not pdf.empty:
                            for pr in pdf.to_dict("records"):
                                prior_boards[str(pr["ts_code"])] = int(_num(pr.get("limit_times")) or 1)
                    except Exception:
                        pass

            stocks = []
            pcts = []
            up = down = flat = up5 = down5 = lim_u = lim_d = 0
            total_amt_yi = 0.0
            ind_groups: dict[str, list[dict]] = {}

            for r in df.to_dict("records"):
                code = str(r.get("ts_code") or "")
                if not A_SHARE_RE.match(code):
                    continue
                price = _num(r.get("price"))
                pre_close = _num(r.get("pre_close"))
                if not price or price <= 0 or not pre_close or pre_close <= 0:
                    continue
                amt_yuan = _num(r.get("amount")) or 0.0
                amt_yi = round(amt_yuan / 1e8, 4)
                pct = round((price / pre_close - 1.0) * 100.0, 2)
                meta = basic_map.get(code) or {"name": code, "industry": "未分类"}
                name = meta["name"]
                ind = meta["industry"]
                trading = amt_yuan > 0 or price != pre_close

                lim_status = ""
                boards = None
                if code in limits_map:
                    u_l, d_l = limits_map[code]
                    if abs(price - u_l) < 0.006:
                        lim_status = "U"
                    elif abs(price - d_l) < 0.006:
                        lim_status = "D"
                else:
                    thr = _approx_limit_pct(code, name)
                    if thr is not None:
                        if pct >= thr:
                            lim_status = "U"
                        elif pct <= -thr:
                            lim_status = "D"

                pb = prior_boards.get(code, 0) if prior_boards else None
                if lim_status == "U":
                    lim_u += 1
                    boards = (pb or 0) + 1 if pb is not None else 1
                elif lim_status == "D":
                    lim_d += 1

                total_amt_yi += amt_yi
                if trading:
                    pcts.append(pct)
                    if pct > 0:
                        up += 1
                    elif pct < 0:
                        down += 1
                    else:
                        flat += 1
                    if pct >= 5.0:
                        up5 += 1
                    elif pct <= -5.0:
                        down5 += 1
                    if ind != "未分类":
                        ind_groups.setdefault(ind, []).append({"pct_chg": pct, "amount_yi": amt_yi, "limit_status": lim_status})

                stocks.append({
                    "ts_code": code,
                    "code": code.split(".")[0],
                    "name": name,
                    "industry": ind,
                    "price": round(price, 3),
                    "pre_close": round(pre_close, 3),
                    "pct_chg": pct,
                    "amount_yi": amt_yi,
                    "turnover_rate": round((_num(r.get("turnover_rate")) or 0.0) * 100.0, 3) if (_num(r.get("turnover_rate")) or 0.0) < 1.0 else round(_num(r.get("turnover_rate")) or 0.0, 3),
                    "volume_ratio": round(_num(r.get("volume_ratio")) or 0.0, 2) if r.get("volume_ratio") is not None else None,
                    "limit_status": lim_status,
                    "boards": boards,
                    "previous_boards": pb,
                    "trading": trading,
                })

            pcts.sort()
            med_pct = round(pcts[len(pcts) // 2], 2) if pcts else 0.0
            high_board = max([int(s["boards"]) for s in stocks if s.get("boards")] or [0])
            breadth_pct = round(100.0 * up / (up + down), 1) if (up + down) > 0 else 0.0
            sectors = [
                {
                    "name": k,
                    "count": len(v),
                    "pct_chg": round(sum(x["pct_chg"] for x in v) / len(v), 2),
                    "amount_yi": round(sum(x["amount_yi"] for x in v), 2),
                    "up": sum(1 for x in v if x["limit_status"] == "U"),
                    "up_ratio": round(100.0 * sum(1 for x in v if x["pct_chg"] > 0) / len(v), 1),
                }
                for k, v in ind_groups.items()
                if len(v) >= 5
            ]
            sectors.sort(key=lambda x: x["pct_chg"], reverse=True)

            summary = {
                "up": up,
                "down": down,
                "flat": flat,
                "breadth_pct": breadth_pct,
                "median_pct": med_pct,
                "amount_yi": round(total_amt_yi, 2),
                "up5": up5,
                "down5": down5,
                "limit_up": lim_u,
                "limit_down": lim_d,
                "high_board": high_board,
            }
            payload = {
                "version": 1,
                "trade_date": _fmt_date(td),
                "previous_date": prev_td,
                "collected_at": f"{_fmt_date(td)}T09:25:05+08:00",
                "quote_time": f"{_fmt_date(td)}T09:25:00+08:00",
                "source": "Tushare 09:25 集合竞价回溯",
                "summary": summary,
                "indexes": [],
                "sectors": sectors,
                "stocks": stocks,
            }
            _write_gz(gz_path, payload)
            if td == latest_td and not (I.CACHE / "market-auction-latest.json").is_file():
                I.write_file("market-auction-latest.json", payload)

            summary_index[td] = {
                "date": _fmt_date(td),
                **summary,
                "source": "tushare_backfill",
            }
            done += 1
            if done % 10 == 0 or done <= 5:
                I.write_file("auction_history/summary_index.json", dict(sorted(summary_index.items())[-260:]))
                print(f"[{td}] archived ({done}/{len(target_dates)}): amt={summary['amount_yi']}亿 up={up}/{down} ({breadth_pct}%) limU={lim_u} limD={lim_d}", flush=True)
            if delay > 0:
                time.sleep(delay)
        except Exception as exc:
            failed += 1
            print(f"[{td}] error: {exc}", flush=True)
            time.sleep(0.5)

    I.write_file("auction_history/summary_index.json", dict(sorted(summary_index.items())[-260:]))
    print(f"DONE: archived={done}, skipped={skipped}, failed={failed}, total_index={len(summary_index)}", flush=True)
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=250, help="Number of trading days to backfill (default 250 = ~1 year)")
    ap.add_argument("--force", action="store_true", help="Overwrite existing archived dates")
    ap.add_argument("--delay", type=float, default=0.22, help="Delay seconds between dates")
    args = ap.parse_args()
    return backfill(days=args.days, force=args.force, delay=args.delay)


if __name__ == "__main__":
    raise SystemExit(main())
