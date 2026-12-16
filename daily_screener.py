"""条件选股宽表：每晚生成一张「全市场一行一只」的预计算表，供 /api/v2/screener 在内存里筛选。

设计约束（见 docs/SCREENER.md）：
- 用户请求永远不直接调用 Tushare；所有上游请求都集中在这一步，约 60~80 次调用。
- 产物：data/screener/universe.csv.gz（宽表）+ data/screener/meta.json（日期、行业树、概念清单）。
- 区间涨幅不在这里算死：只存各窗口对照日的「前复权收盘价」，接口层按「收盘/盘中」两种口径
  现算，这样盘中用实时价也能得到口径一致的 N 日涨幅。
- 概念、涨停统计是增强字段：取不到时降级写空并在 meta.degraded 里标注，宽表本体照常落盘。
"""
from __future__ import annotations

import datetime as dt
import gzip
import json
import os
import sys
import time
from pathlib import Path

import pandas as pd

OUT_DIR = Path("data/screener")
UNIVERSE_PATH = OUT_DIR / "universe.csv.gz"
META_PATH = OUT_DIR / "meta.json"

# 区间涨幅窗口。盘中口径需要 N-1 偏移的对照价，收盘口径需要 N 偏移，两者都存。
RET_WINDOWS = (3, 5, 10, 20, 50, 60, 120, 250)
MAX_ANCHOR_BACK = 3
ZT_LOOKBACK = 20
DC_PAGE = 8000
DC_OFFSET_CAP = 100_000


def _pro():
    import tushare as ts

    token = os.getenv("TUSHARE_TOKEN") or os.getenv("QP_TUSHARE_TOKEN") or ""
    if not token:
        try:
            import tomllib

            sec = tomllib.loads(Path(".streamlit/secrets.toml").read_text(encoding="utf-8"))
            token = (sec.get("db") or {}).get("TUSHARE_TOKEN") or sec.get("TUSHARE_TOKEN") or ""
        except Exception:  # noqa: BLE001
            token = ""
    if not token:
        raise SystemExit("❌ 未配置 TUSHARE_TOKEN")
    return ts.pro_api(token)


pro = None


def call(fn_name: str, retries: int = 3, **kw) -> pd.DataFrame:
    last = None
    for i in range(retries):
        try:
            df = getattr(pro, fn_name)(**kw)
            return df if isinstance(df, pd.DataFrame) else pd.DataFrame()
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(1.5 * (i + 1))
    print(f"   ⚠️ {fn_name}{kw} 失败: {last}")
    return pd.DataFrame()


def trading_days(end: str) -> list[str]:
    start = (dt.datetime.strptime(end, "%Y%m%d") - dt.timedelta(days=420)).strftime("%Y%m%d")
    cal = call("trade_cal", exchange="", is_open="1", start_date=start, end_date=end)
    if cal.empty:
        return []
    return sorted(cal["cal_date"].astype(str).tolist(), reverse=True)


def daily_with_adj(date: str) -> pd.DataFrame:
    d = call("daily", trade_date=date, fields="ts_code,open,high,low,close,pre_close,pct_chg,amount")
    if d.empty:
        return d
    a = call("adj_factor", trade_date=date, fields="ts_code,adj_factor")
    if a.empty:
        return pd.DataFrame()
    return d.merge(a, on="ts_code", how="inner")


def fetch_concepts(dates: list[str]) -> tuple[dict[str, list[str]], list[dict], str]:
    """东财概念成分（dc_member 按交易日分页全量拉取），返回 code->[概念] 与概念清单。"""
    for date in dates[:3]:
        idx = call("dc_index", trade_date=date, fields="ts_code,name,idx_type")
        if idx.empty:
            continue
        idx = idx[idx["idx_type"].astype(str) == "概念板块"]
        names = dict(zip(idx["ts_code"], idx["name"]))
        # dc_member 按 ts_code 升序返回，offset 上限 100000。先按页拉到上限，
        # 再对「最后一页边界及之后」的概念逐个补拉，避免截断。
        frames, offset, truncated = [], 0, False
        while True:
            page = call("dc_member", trade_date=date, offset=offset, limit=DC_PAGE)
            if page.empty:
                break
            frames.append(page)
            if len(page) < DC_PAGE:
                break
            offset += DC_PAGE
            if offset + DC_PAGE > DC_OFFSET_CAP:
                truncated = True
                break
        if not frames:
            continue
        mem = pd.concat(frames, ignore_index=True)
        if truncated:
            boundary = str(mem["ts_code"].iloc[-1])
            mem = mem[mem["ts_code"] < boundary]
            rest = sorted(c for c in names if c >= boundary)
            print(f"   概念分页触顶，逐个补拉 {len(rest)} 个概念")
            extra = [call("dc_member", ts_code=c, trade_date=date) for c in rest]
            mem = pd.concat([mem, *[e for e in extra if not e.empty]], ignore_index=True)
        mem = mem[mem["ts_code"].isin(names)]
        by_code: dict[str, list[str]] = {}
        counts: dict[str, int] = {}
        for bk, code in zip(mem["ts_code"], mem["con_code"]):
            nm = str(names.get(bk) or "").strip()
            if not nm:
                continue
            lst = by_code.setdefault(str(code), [])
            if nm not in lst:
                lst.append(nm)
                counts[nm] = counts.get(nm, 0) + 1
        concepts = [{"name": k, "count": v} for k, v in sorted(counts.items(), key=lambda kv: -kv[1])]
        print(f"   概念：{len(concepts)} 个，成分 {len(mem)} 条（{date}）")
        return by_code, concepts, date
    return {}, [], ""


def fetch_sw() -> pd.DataFrame:
    frames, offset = [], 0
    while True:
        page = call("index_member_all", is_new="Y", offset=offset, limit=3000)
        if page.empty:
            break
        frames.append(page)
        if len(page) < 3000:
            break
        offset += 3000
    if not frames:
        return pd.DataFrame(columns=["ts_code", "sw_l1", "sw_l2", "sw_l3"])
    sw = pd.concat(frames, ignore_index=True).drop_duplicates("ts_code")
    return sw.rename(columns={"l1_name": "sw_l1", "l2_name": "sw_l2", "l3_name": "sw_l3"})[
        ["ts_code", "sw_l1", "sw_l2", "sw_l3"]
    ]


def main() -> int:
    global pro
    pro = _pro()
    t0 = time.time()
    today = (dt.datetime.utcnow() + dt.timedelta(hours=8)).strftime("%Y%m%d")
    cal = trading_days(today)
    if not cal:
        print("❌ 交易日历为空")
        return 1

    anchor_i, base = None, pd.DataFrame()
    for i in range(min(MAX_ANCHOR_BACK, len(cal))):
        base = daily_with_adj(cal[i])
        if not base.empty:
            anchor_i = i
            break
        print(f"   ⚠️ {cal[i]} 日线尚未发布，回退")
    if anchor_i is None:
        print("❌ 连续多日无日线，检查 token/额度")
        return 1
    days = cal[anchor_i:]
    anchor = days[0]
    print(f"📅 锚定交易日 {anchor}")
    degraded: list[str] = []

    df = base.rename(columns={"amount": "amount_k"}).copy()
    df["amount_yi"] = df["amount_k"] / 1e5  # 千元 -> 亿
    df["amplitude"] = (df["high"] - df["low"]) / df["pre_close"] * 100
    adj_now = df.set_index("ts_code")["adj_factor"]

    # 1. 各窗口对照日前复权收盘价（按锚定日复权因子折算）+ 昨日/前日涨幅
    offsets = sorted({1, 2} | {n for w in RET_WINDOWS for n in (w - 1, w)})
    for off in offsets:
        if off >= len(days):
            continue
        past = daily_with_adj(days[off])
        if past.empty:
            degraded.append(f"close_{off}")
            continue
        past = past.set_index("ts_code")
        qfq = past["close"] * past["adj_factor"] / adj_now.reindex(past.index)
        df[f"c_{off}"] = df["ts_code"].map(qfq)
        if off in (1, 2):
            df[f"pct_{off}"] = df["ts_code"].map(past["pct_chg"])

    # 2. 每日指标
    basic = call(
        "daily_basic",
        trade_date=anchor,
        fields="ts_code,turnover_rate,turnover_rate_f,volume_ratio,pe_ttm,pb,ps_ttm,dv_ttm,total_mv,circ_mv",
    )
    if not basic.empty:
        basic["total_mv_yi"] = basic.pop("total_mv") / 1e4
        basic["circ_mv_yi"] = basic.pop("circ_mv") / 1e4
        df = df.merge(basic, on="ts_code", how="left")
    else:
        degraded.append("daily_basic")

    # 3. 基础资料 + 申万行业
    sb = call("stock_basic", exchange="", list_status="L", fields="ts_code,name,area,industry,market,list_date")
    df = df.merge(sb, on="ts_code", how="inner")
    df = df.rename(columns={"industry": "ts_industry"})
    df["is_st"] = df["name"].astype(str).str.contains("ST", na=False).astype(int)
    sw = fetch_sw()
    if sw.empty:
        degraded.append("sw")
    df = df.merge(sw, on="ts_code", how="left")

    # 4. 融资融券标的
    ms = call("margin_secs", trade_date=anchor)
    df["is_margin"] = df["ts_code"].isin(set(ms.get("ts_code", []))).astype(int)
    if ms.empty:
        degraded.append("margin")

    # 5. 涨停：当日状态 + 近 N 日涨停次数
    zt_counts10: dict[str, int] = {}
    zt_counts20: dict[str, int] = {}
    today_lim = pd.DataFrame()
    for k, day in enumerate(days[:ZT_LOOKBACK]):
        lim = call("limit_list_d", trade_date=day, fields="ts_code,limit,limit_times,open_times,first_time")
        if lim.empty:
            if k == 0:
                degraded.append("limit_today")
            continue
        if k == 0:
            today_lim = lim
        ups = lim.loc[lim["limit"].astype(str) == "U", "ts_code"]
        for c in ups:
            zt_counts20[c] = zt_counts20.get(c, 0) + 1
            if k < 10:
                zt_counts10[c] = zt_counts10.get(c, 0) + 1
    if not today_lim.empty:
        tl = today_lim.drop_duplicates("ts_code").set_index("ts_code")
        df["limit_status"] = df["ts_code"].map(tl["limit"]).fillna("")
        df["limit_times"] = df["ts_code"].map(tl["limit_times"])
        df["open_times"] = df["ts_code"].map(tl["open_times"])
        df["first_time"] = df["ts_code"].map(tl["first_time"]).fillna("").astype(str).str.replace(r"\.0$", "", regex=True)
    df["zt_10"] = df["ts_code"].map(zt_counts10).fillna(0).astype(int)
    df["zt_20"] = df["ts_code"].map(zt_counts20).fillna(0).astype(int)
    df["one_word"] = ((df["high"] == df["low"]) & (df["pct_chg"].abs() >= 4.8)).astype(int)

    # 6. 概念
    concept_map, concepts, concept_date = fetch_concepts(days)
    if not concepts:
        degraded.append("concepts")
    df["concepts"] = df["ts_code"].map(lambda c: "|".join(concept_map.get(c, [])))

    keep = [
        "ts_code", "name", "area", "market", "list_date", "is_st", "is_margin",
        "ts_industry", "sw_l1", "sw_l2", "sw_l3", "concepts",
        "close", "pre_close", "pct_chg", "pct_1", "pct_2", "amount_yi", "amplitude",
        "turnover_rate", "turnover_rate_f", "volume_ratio", "pe_ttm", "pb", "ps_ttm", "dv_ttm",
        "total_mv_yi", "circ_mv_yi", "limit_status", "limit_times", "open_times", "first_time",
        "zt_10", "zt_20", "one_word",
    ] + [f"c_{o}" for o in offsets]
    out = df[[c for c in keep if c in df.columns]].copy()
    num_cols = out.select_dtypes("number").columns
    out[num_cols] = out[num_cols].round(4)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    tmp = UNIVERSE_PATH.with_suffix(".tmp")
    with gzip.open(tmp, "wt", encoding="utf-8", newline="") as fh:
        out.to_csv(fh, index=False)
    os.replace(tmp, UNIVERSE_PATH)

    tree: dict[str, dict[str, list[str]]] = {}
    for l1, l2, l3 in out[["sw_l1", "sw_l2", "sw_l3"]].dropna().drop_duplicates().itertuples(index=False):
        tree.setdefault(l1, {}).setdefault(l2, [])
        if l3 not in tree[l1][l2]:
            tree[l1][l2].append(l3)
    meta = {
        "version": 1,
        "date": anchor,
        "generated_at": (dt.datetime.utcnow() + dt.timedelta(hours=8)).isoformat(timespec="seconds"),
        "rows": int(len(out)),
        "offsets": offsets,
        "sw_tree": {k: {k2: sorted(v2) for k2, v2 in sorted(v.items())} for k, v in sorted(tree.items())},
        "areas": sorted(out["area"].dropna().astype(str).unique().tolist()),
        "markets": sorted(out["market"].dropna().astype(str).unique().tolist()),
        "concepts": concepts,
        "concept_date": concept_date,
        "degraded": degraded,
        "seconds": round(time.time() - t0, 1),
    }
    tmp = META_PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, META_PATH)
    print(f"✅ 选股宽表 {len(out)} 行 × {len(out.columns)} 列，{meta['seconds']}s，降级项：{degraded or '无'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
