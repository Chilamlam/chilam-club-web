"""市场形象台（Market Portrait）后端服务层。

读取 `data/portrait/latest.json` 及配套时序归档（`style_history.csv`、`regime_history.csv`、
`lhb_actors_latest.json`、`sector_etf_flows.json`），支持：
  - 按 mtime 热重载，请求路径零外部网络调用；
  - 若 `data/portrait/latest.json` 尚未生成，自动就地基于本地归档兜底合成；
  - 支持传入用户 `watchlist` 实时计算「反身性自检（拥挤共识暴露度体检）」。
"""
from __future__ import annotations

import gzip
import threading
from typing import Any

import pandas as pd

from api.store import ROOT, load_csv, load_json, sanitize
from data_freshness import norm_date
import industry_signal as isig
import lhb_actors as la
import market_portrait as mp
import sector_etf_flows as sef
import style_factors as sf
from update_schedule import beijing_now

_LOCK = threading.Lock()
_SCREENER_CACHE: tuple[float, pd.DataFrame] | None = None
_HIST_CACHE: tuple[tuple, dict[str, Any]] = ((), {})


def _get_screener_df() -> pd.DataFrame:
    """Reuse api.screener's mtime-cached base DataFrame to eliminate duplicate 5,500-row RAM copies."""
    try:
        from api import screener as _scr
        with _scr._lock:
            base = _scr._load_base()
        if base is not None:
            return base
    except Exception:
        pass
    global _SCREENER_CACHE
    uni = ROOT / "data" / "screener" / "universe.csv.gz"
    if not uni.is_file():
        return pd.DataFrame()
    mtime = uni.stat().st_mtime
    with _LOCK:
        if _SCREENER_CACHE is not None and _SCREENER_CACHE[0] == mtime:
            return _SCREENER_CACHE[1]
    try:
        with gzip.open(uni, "rt", encoding="utf-8") as fh:
            df = pd.read_csv(fh, dtype={"ts_code": str})
    except Exception:
        return pd.DataFrame()
    with _LOCK:
        _SCREENER_CACHE = (mtime, df)
    return df


def _load_or_build_portrait(force: bool = False) -> dict[str, Any]:
    if not force:
        cached = load_json(mp.LATEST_PATH, {})
        if isinstance(cached, dict) and cached.get("status") == "ok":
            return dict(cached)

    # 兜底：若尚未跑过 daily_market_portrait.py，则基于本地现有文件现场合成
    screener_df = _get_screener_df()
    meta = load_json("data/screener/meta.json", {})
    ind_hist = isig.load_history(str(ROOT / "data" / "industry_signal" / "history.csv"))
    return mp.build_market_portrait(
        screener_df=screener_df,
        screener_date=norm_date(meta.get("date")),
        industry_hist=ind_hist,
        market_sent_df=load_csv("data/market_sentiment.csv"),
        index_hist_df=load_csv("data/index_history.csv"),
        margin_hist_df=load_csv("data/funding/margin_history.csv"),
        sentiment_derived=load_json("data/sentiment/derived.json", {}),
        scorecard_perf=load_json("data/scorecard/performance.json", {}),
        sector_rotation=load_json("data/sector_rotation/analysis.json", {}),
        etf_flows_raw=load_json("data/observatory/etf_flows.json", {}),
        sector_etf_raw=load_json(sef.OUT_PATH, {}),
        futures_raw=load_json("data/observatory/futures.json", {}),
        lhb_latest=load_json(la.LATEST_PATH, {}),
        abnormal_events=load_json("data/speculation/abnormal_events.json", {}),
        style_latest=load_json(sf.STYLE_LATEST_PATH, {}),
        generated_at=beijing_now().isoformat(),
    )


def _load_history_series() -> dict[str, Any]:
    global _HIST_CACHE
    from api import store as _store
    rev = (_store._resolve(mp.STYLE_HISTORY_PATH)[1], _store._resolve(mp.REGIME_HISTORY_PATH)[1])
    with _LOCK:
        if _HIST_CACHE[0] == rev and _HIST_CACHE[1]:
            return _HIST_CACHE[1]
    style_df = load_csv(mp.STYLE_HISTORY_PATH)
    regime_df = load_csv(mp.REGIME_HISTORY_PATH)

    style_dates: list[str] = []
    style_series: dict[str, list[dict[str, Any]]] = {}
    if style_df is not None and not style_df.empty and {"date", "key"} <= set(style_df.columns):
        sdf = style_df.copy()
        sdf["date"] = sdf["date"].map(norm_date)
        sdf = sdf[sdf["date"] != ""].sort_values("date")
        recent_dates = sorted(sdf["date"].unique().tolist())[-30:]
        style_dates = recent_dates
        sub = sdf[sdf["date"].isin(set(recent_dates))]
        for k, grp in sub.groupby("key"):
            style_series[str(k)] = [
                {
                    "date": str(r["date"]),
                    "ret_5d_med": mp._r(r.get("ret_5d_med")),
                    "ret_10d_med": mp._r(r.get("ret_10d_med")),
                    "decay_slope": mp._r(r.get("decay_slope"), 3),
                }
                for r in grp.to_dict("records")
            ]

    regime_series: list[dict[str, Any]] = []
    if regime_df is not None and not regime_df.empty and "date" in regime_df.columns:
        rdf = regime_df.copy()
        rdf["date"] = rdf["date"].map(norm_date)
        rdf = rdf[rdf["date"] != ""].sort_values("date").tail(30)
        for r in rdf.to_dict("records"):
            regime_series.append({
                "date": str(r["date"]),
                "regime_code": str(r.get("regime_code") or ""),
                "regime_label": str(r.get("regime_label") or ""),
                "dominant_paradigm": str(r.get("dominant_paradigm") or ""),
                "cr5_pct_250": mp._r(r.get("cr5_pct_250"), 1),
                "falsification_count": int(r["falsification_count"]) if pd.notna(r.get("falsification_count")) else 0,
                "icebreaker_count": int(r["icebreaker_count"]) if pd.notna(r.get("icebreaker_count")) else 0,
            })

    out = {
        "style_dates": style_dates,
        "style_series": style_series,
        "regime_series": regime_series,
    }
    with _LOCK:
        _HIST_CACHE = (rev, out)
    return out


def get_market_portrait_payload(
    watchlist: list[str] | None = None,
    force_refresh: bool = False,
    include_history: bool = True,
    include_header: bool = False,
) -> dict[str, Any]:
    """组装 `/api/v2/portrait` 响应载荷。"""
    portrait = _load_or_build_portrait(force=force_refresh)

    wl_clean = [str(x).strip().upper() for x in (watchlist or []) if str(x).strip()]
    watchlist_audit = (
        mp.audit_watchlist_exposure(wl_clean, _get_screener_df(), portrait)
        if wl_clean
        else {"status": "empty", "matched": 0, "requested": 0, "items": []}
    )

    payload: dict[str, Any] = {
        **portrait,
        "watchlist_audit": watchlist_audit,
    }
    if include_history:
        payload["history"] = _load_history_series()
    if include_header:
        from api import services as _svc
        payload["header"] = _svc.get_cockpit_header()
    return payload
