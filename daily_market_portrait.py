# -*- coding: utf-8 -*-
"""市场形象与共识切换每日派生跑批脚本。

读取站内已落盘的数据产物（零新增外部网络依赖），产出：
  - data/portrait/latest.json          : 完整 5 段式市场形象快照
  - data/portrait/style_history.csv    : 7 大赚钱范式每日中位涨跌与衰减斜率时序归档
  - data/portrait/regime_history.csv   : 每日市场形象状态与集中度/广度时序归档
"""
from __future__ import annotations

import gzip
import json
from pathlib import Path
from typing import Any

import pandas as pd

from data_freshness import norm_date
import industry_signal as isig
import lhb_actors as la
import market_portrait as mp
import sector_etf_flows as sef
import style_factors as sf
from update_schedule import beijing_now

ROOT = Path(__file__).resolve().parent
OUT_LATEST = ROOT / mp.LATEST_PATH
OUT_STYLE_HIST = ROOT / mp.STYLE_HISTORY_PATH
OUT_REGIME_HIST = ROOT / mp.REGIME_HISTORY_PATH
MAX_HISTORY_ROWS = 260


def _load_json(rel: str) -> dict[str, Any]:
    p = ROOT / rel
    if not p.is_file():
        return {}
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _load_csv(rel: str) -> pd.DataFrame:
    p = ROOT / rel
    if not p.is_file():
        return pd.DataFrame()
    try:
        return pd.read_csv(p, dtype={"date": str})
    except Exception:
        return pd.DataFrame()


def _load_screener() -> tuple[pd.DataFrame, str]:
    uni = ROOT / "data" / "screener" / "universe.csv.gz"
    meta = _load_json("data/screener/meta.json")
    s_date = norm_date(meta.get("date"))
    if not uni.is_file():
        return pd.DataFrame(), s_date
    try:
        with gzip.open(uni, "rt", encoding="utf-8") as fh:
            df = pd.read_csv(fh, dtype={"ts_code": str})
        return df, s_date
    except Exception:
        return pd.DataFrame(), s_date


def _append_style_history(portrait: dict[str, Any]) -> int:
    s_date = norm_date((portrait.get("source_dates") or {}).get("screener") or portrait.get("date"))
    items = (portrait.get("paradigms") or {}).get("items") or []
    if not s_date or not items:
        return 0
    new_rows = [
        {
            "date": s_date,
            "key": it["key"],
            "label": it["label"],
            "sample_count": it["sample_count"],
            "ret_1d_med": it["ret_1d_med"],
            "ret_3d_med": it["ret_3d_med"],
            "ret_5d_med": it["ret_5d_med"],
            "ret_10d_med": it["ret_10d_med"],
            "ret_20d_med": it["ret_20d_med"],
            "decay_slope": it["decay_slope"],
            "status_label": it["status_label"],
        }
        for it in items
    ]
    old = pd.read_csv(OUT_STYLE_HIST, dtype={"date": str}) if OUT_STYLE_HIST.is_file() else pd.DataFrame()
    merged = pd.concat([old, pd.DataFrame(new_rows)], ignore_index=True)
    merged["date"] = merged["date"].map(norm_date)
    merged = merged.drop_duplicates(subset=["date", "key"], keep="last").sort_values(["date", "key"])
    keep_dates = sorted(merged["date"].unique())[-MAX_HISTORY_ROWS:]
    merged = merged[merged["date"].isin(set(keep_dates))]
    OUT_STYLE_HIST.parent.mkdir(parents=True, exist_ok=True)
    tmp = OUT_STYLE_HIST.with_suffix(".tmp")
    merged.to_csv(tmp, index=False, encoding="utf-8")
    tmp.replace(OUT_STYLE_HIST)
    return int(merged["date"].nunique())


def _append_regime_history(portrait: dict[str, Any]) -> int:
    asof = norm_date(portrait.get("date"))
    reg = portrait.get("regime_summary") or {}
    if not asof or not reg.get("code"):
        return 0
    conc = (portrait.get("consensus_and_blindspots") or {}).get("concentration") or {}
    anc = portrait.get("contextual_anchors") or {}
    dom = (portrait.get("paradigms") or {}).get("dominant") or {}
    row = {
        "date": asof,
        "regime_code": reg.get("code"),
        "regime_label": reg.get("label"),
        "dominant_paradigm": dom.get("label") or "",
        "cr5_amt_share": conc.get("cr5_amt_share"),
        "cr5_pct_250": conc.get("cr5_pct_250"),
        "crowded_count": len((portrait.get("consensus_and_blindspots") or {}).get("crowded_consensus") or []),
        "blindspot_count": len((portrait.get("consensus_and_blindspots") or {}).get("blindspots") or []),
        "falsification_count": len(anc.get("falsification_anchors") or []),
        "icebreaker_count": len(anc.get("icebreaker_anchors") or []),
        "met_checks": reg.get("met_count"),
    }
    old = pd.read_csv(OUT_REGIME_HIST, dtype={"date": str}) if OUT_REGIME_HIST.is_file() else pd.DataFrame()
    merged = pd.concat([old, pd.DataFrame([row])], ignore_index=True)
    merged["date"] = merged["date"].map(norm_date)
    merged = merged.drop_duplicates(subset=["date"], keep="last").sort_values("date").tail(MAX_HISTORY_ROWS)
    OUT_REGIME_HIST.parent.mkdir(parents=True, exist_ok=True)
    tmp = OUT_REGIME_HIST.with_suffix(".tmp")
    merged.to_csv(tmp, index=False, encoding="utf-8")
    tmp.replace(OUT_REGIME_HIST)
    return int(len(merged))


def main() -> int:
    now = beijing_now()
    screener_df, screener_date = _load_screener()
    ind_hist = isig.load_history(str(ROOT / "data" / "industry_signal" / "history.csv"))
    market_sent = _load_csv("data/market_sentiment.csv")
    index_hist = _load_csv("data/index_history.csv")
    margin_hist = _load_csv("data/funding/margin_history.csv")
    sent_derived = _load_json("data/sentiment/derived.json")
    sc_perf = _load_json("data/scorecard/performance.json")
    sec_rot = _load_json("data/sector_rotation/analysis.json")
    etf_flows_raw = _load_json("data/observatory/etf_flows.json")
    sec_etf_raw = _load_json(sef.OUT_PATH)
    futures_raw = _load_json("data/observatory/futures.json")
    lhb_latest = _load_json(la.LATEST_PATH)
    abn_events = _load_json("data/speculation/abnormal_events.json")
    style_latest = _load_json(sf.STYLE_LATEST_PATH)

    portrait = mp.build_market_portrait(
        screener_df=screener_df,
        screener_date=screener_date,
        industry_hist=ind_hist,
        market_sent_df=market_sent,
        index_hist_df=index_hist,
        margin_hist_df=margin_hist,
        sentiment_derived=sent_derived,
        scorecard_perf=sc_perf,
        sector_rotation=sec_rot,
        etf_flows_raw=etf_flows_raw,
        sector_etf_raw=sec_etf_raw,
        futures_raw=futures_raw,
        lhb_latest=lhb_latest,
        abnormal_events=abn_events,
        style_latest=style_latest,
        generated_at=now.isoformat(),
    )

    if portrait.get("status") != "ok":
        print("市场形象派生失败：核心输入数据为空，未覆盖产物。", flush=True)
        return 2

    style_days = _append_style_history(portrait)
    regime_days = _append_regime_history(portrait)
    portrait["archive"] = {"style_days": style_days, "regime_days": regime_days}

    OUT_LATEST.parent.mkdir(parents=True, exist_ok=True)
    tmp = OUT_LATEST.with_suffix(".tmp")
    tmp.write_text(json.dumps(portrait, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(OUT_LATEST)

    reg = portrait.get("regime_summary") or {}
    dom = (portrait.get("paradigms") or {}).get("dominant") or {}
    anc = portrait.get("contextual_anchors") or {}
    print(
        f"市场形象已更新至 {portrait['date']} | 状态：{reg.get('label')} | "
        f"占优范式：{dom.get('label') or '—'} | "
        f"松动锚 {len(anc.get('falsification_anchors') or [])} / 破冰锚 {len(anc.get('icebreaker_anchors') or [])} | "
        f"缺失 {len(portrait.get('missing') or [])} 项",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
