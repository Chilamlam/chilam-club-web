# -*- coding: utf-8 -*-
"""
收盘摘要组装层（纯 stdlib + pandas，禁止 import streamlit / 禁止联网）

读取已生成的收盘数据，使用 narrative 的同一份正文服务网页和推送。
跨日及相对强弱比较规则见 REVIEW_CONTENT.md；旧产物中的结论性文字不直接复用。
个性化段落放最前，接力样本和榜单附在明细；缺失项集中列出。

输出两种形态：
  build_markdown() → 邮件 / 企业微信 markdown 消息
  build_plain()    → 短文本渠道（Server酱 title、短信预览）
"""
from __future__ import annotations

import json
import os

import pandas as pd

import narrative
import sentiment as sm

DERIVED_PATH = os.path.join("data", "sentiment", "derived.json")
PERF_PATH = os.path.join("data", "scorecard", "performance.json")
STRONG_CSV = os.path.join("data", "strong_stocks.csv")
BREAKOUT_CSV = os.path.join("data", "breakout_stocks.csv")
LADDER_PATH = os.path.join("data", "limit_ladder.json")
SNAPSHOT_CSV = os.path.join("data", "market_snapshot.csv")
INDUSTRY_SIGNAL_PATH = os.path.join("data", "industry_signal", "signal.json")
EVENING_PLAN_PATH = os.path.join("data", "evening_plan", "latest.json")
ABNORMAL_MONITOR_PATH = os.path.join("data", "speculation", "abnormal_monitor.json")
PORTRAIT_PATH = os.path.join("data", "portrait", "latest.json")
SENTIMENT_CSV = os.path.join("data", "market_sentiment.csv")
SITE_URL = "https://chilam.club"

DEFAULT_PUSH_PREFS = {
    "watchlist": True,
    "watchlist_notices": True,
    "market_portrait": True,
    "relay_temp": True,
    "abnormal": True,
    "mainline": True,
    "pools_summary": True,
    "scorecard": True,
}

DISCLAIMER = ("本摘要由收盘后自动计算生成，仅为客观盘面与风险红线整理，"
              "不含个股推荐、目标价、买卖点或仓位建议，不构成投资建议。")


def _load_json(path: str):
    if not os.path.exists(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def _load_csv(path: str):
    if not os.path.exists(path):
        return None
    try:
        return pd.read_csv(path)
    except Exception:
        return None


def _bare(code) -> str:
    return str(code).strip().upper().split(".")[0]


# ================= 各段落 =================

def section_phase(derived: dict | None) -> tuple[str, str | None]:
    """情绪周期定位。返回 (markdown, 缺失原因)。"""
    if not derived or derived.get("status") == "failed":
        return "", "情绪派生指标未生成"
    ph = derived.get("phase") or {}
    if ph.get("status") != "ok":
        return "", f"周期定位不可用（{ph.get('reason', '未知')}）"

    promo = ((derived.get("promotion") or {}).get("rates") or {}).get("1进2") or {}
    prem = derived.get("premium") or {}
    gap = derived.get("ladder_gap") or {}

    lines = [f"### 📍 连板统计档位：**{ph['phase']}**", ""]
    # 判定基准必须跟着结论一起播报：同一个「退潮期」在固定阈值和自适应阈值下
    # 含义完全不同，读者看不到基准就无法判断这个标签值不值得信。
    th = ph.get("thresholds") or {}
    if th.get("note"):
        lines.append(f"- 档位基准：{th['note']}")
    if promo:
        lines.append(f"- 1进2 晋级率 **{promo['rate'] * 100:.1f}%**"
                     f"（{promo['promoted']}/{promo['base']}）"
                     )
    if prem.get("status") in ("ok", "insufficient"):
        lines.append(f"- 昨日连板股今日中位涨幅 **{prem['median_pct']:+.2f}%**"
                     f"，上涨占比 {prem['win_rate'] * 100:.0f}%（{prem['n']} 只）")
    if gap.get("status") == "ok":
        lines.append(f"- 梯队最高 **{gap['max_height']} 板**，"
                     + (f"断层于 {gap['gaps']} 板" if gap.get("gaps") else "梯队连续")
                     + f"，今日涨停 {gap['total']} 家")
    # 周期定位的免责声明必须跟着周期一起走——它出现的地方就是最容易被当成
    # 操作指令的地方，脱开声明单独播报"发酵期"极易被读成"可以进场"。
    lines += ["", "_档位只描述连板样本的统计位置，未验证其预测收益的能力。_"]
    return "\n".join(lines), None


def section_plan(derived: dict | None) -> tuple[str, str | None]:
    """模型明细用的次日收盘核对项，不读取旧产物中的结论性文案。"""
    d = derived or {}
    plan = sm.verification_plan(d.get("promotion") or {}, d.get("ladder_gap") or {},
                                d.get("premium") or {}, d.get("breadth") or {})
    if not plan:
        return "", "次日收盘核对数据缺失"
    lines = ["### 🔎 次日收盘核对", ""]
    for i, it in enumerate(plan, 1):
        lines.append(f"**{i}. {it.get('指标', '')}**")
        lines.append(f"　今日基准：`{it.get('今日基准', '—')}`")
        lines.append(f"　收盘后比较：{it.get('验证条件', '—')}")
        lines.append("")
    return "\n".join(lines).rstrip(), None


def section_relay_temperature(derived: dict | None) -> tuple[str, str | None]:
    """新版四维短线接力温度 + 盘面广度与量能（10 秒定调次日节奏）。"""
    if not derived or derived.get("status") == "failed":
        return "", "情绪派生指标未生成"

    breadth = derived.get("breadth") or {}
    rt = derived.get("relay_temperature") if isinstance(derived.get("relay_temperature"), dict) else None
    gap = derived.get("ladder_gap") or {}

    # 量能 20 日均量比（来自 market_sentiment.csv）
    vol_str = ""
    df_s = _load_csv(SENTIMENT_CSV)
    if df_s is not None and not df_s.empty and "total_amount_yi" in df_s.columns:
        df_s = df_s.sort_values("date")
        amt = pd.to_numeric(df_s["total_amount_yi"].iloc[-1], errors="coerce")
        prev20 = pd.to_numeric(df_s["total_amount_yi"].iloc[:-1].tail(20), errors="coerce").dropna()
        if pd.notna(amt):
            amt_s = f"{amt / 10000:.2f} 万亿" if amt >= 10000 else f"{amt:.0f} 亿"
            if len(prev20) >= 5 and float(prev20.mean()) > 0:
                vol_str = f"成交 **{amt_s}**（较 20 日均量 **{amt / float(prev20.mean()):.2f}x**）"
            else:
                vol_str = f"成交 **{amt_s}**"

    lines: list[str] = []
    if rt and rt.get("status") == "ok":
        hr = (rt.get("components") or {}).get("high_relay") or {}
        lc = (rt.get("components") or {}).get("loss_control") or {}
        dv = (rt.get("components") or {}).get("divergence") or {}
        bh = (rt.get("components") or {}).get("broken_high") or {}
        lines.append(f"### 🌡️ 盘面与短线接力温度：**{rt['score']}℃ · {rt['label']}**")
        lines.append("")
        if breadth.get("status") == "ok":
            up_r = (breadth.get("up_ratio") or 0) * 100
            lines.append(
                f"- **全市场广度**：上涨 **{breadth['up']}** / 下跌 **{breadth['down']}**（上涨占比 {up_r:.1f}%，中位 **{breadth['median_pct']:+.2f}%**）"
                + (f"；{vol_str}" if vol_str else "")
            )
        if hr:
            intra_s = f"{hr['multi_intraday_med']:+.2f}%" if hr.get("multi_intraday_med") is not None else "—"
            lines.append(
                f"- **高标换手接力**：换手晋级 **{hr.get('turnover_promoted', 0)}/{hr.get('turnover_pool', 0)}**"
                + (f"（另有 {hr['one_word_promoted']} 只一字）" if hr.get("one_word_promoted") else "")
                + f"，昨连板日内承接中位 **{intra_s}**"
            )
        if lc and dv:
            lines.append(
                f"- **分化与亏钱效应**：昨涨停红盘率 **{dv.get('all_red_rate', 0):.0f}%**、"
                f"大面率 **{lc.get('all_big_loss_rate', 0):.1f}%**（昨连板大面 {lc.get('multi_big_loss_rate', 0):.1f}%，"
                f"{dv.get('div_label', '')} P75-P25={dv.get('iqr_pct', 0):.1f}%）"
            )
        if bh and bh.get("count"):
            lines.append(f"- **断板高标次日反馈**：中位 **{bh['median_pct']:+.2f}%**（{bh['count']} 只）")
        if rt.get("cap_reason"):
            lines.append(f"- ⚠️ **风控封顶触发**：{rt['cap_reason']}")
    else:
        ph = derived.get("phase") or {}
        prem = derived.get("premium") or {}
        lines.append(f"### 🌡️ 盘面与接力体感：**{ph.get('phase') or '观察'}**")
        lines.append("")
        if breadth.get("status") == "ok":
            lines.append(f"- **全市场广度**：上涨 **{breadth['up']}** / 下跌 **{breadth['down']}**，中位 **{breadth['median_pct']:+.2f}%**" + (f"；{vol_str}" if vol_str else ""))
        if prem.get("status") in ("ok", "insufficient"):
            lines.append(f"- **昨日连板今日表现**：中位 **{prem['median_pct']:+.2f}%**，红盘率 {prem['win_rate'] * 100:.0f}%（{prem['n']} 只）")

    if gap.get("status") == "ok":
        lines.append(
            f"- **空间高度**：今日涨停 **{gap['total']}** 家，最高 **{gap['max_height']} 板**"
            + (f"（{gap['gaps']} 板断层）" if gap.get("gaps") else "（梯队连续）")
        )
    lines.append(f"- 👉 [查看四维温度拆解与90日情绪曲线]({SITE_URL}/market?tab=sentiment)")
    return "\n".join(lines), None


def section_abnormal_monitor() -> tuple[str, str | None]:
    """全市场严重异动监管红线（明日可触 / 今日压线 / 近期触发次日反馈）。"""
    abn = _load_json(ABNORMAL_MONITOR_PATH)
    if not abn or not isinstance(abn, dict):
        return "", "全市场严重异动扫描未生成"

    tom = abn.get("tomorrow_watch") or []
    tod = abn.get("today_watch") or []
    rec = abn.get("recent_triggers") or []
    pin = [r for r in tod if r.get("room_pct") is not None and float(r["room_pct"]) <= 1.5 and not r.get("triggered_today")]

    lines = [f"### 🚨 严重异动与监管红线（{abn.get('date') or '最新'}）", ""]
    if tom:
        lines.append(f"- **明日涨停可触严重异动（{len(tom)} 只）**：")
        for r in tom[:5]:
            lines.append(
                f"  · **{r['name']}**（`{r['code']}`）收 {r['close']} → 明日 **+{r['trigger_pct']:.2f}%**（`{r['trigger_price']}`）触发 `{r['rule']}`"
            )
    else:
        lines.append("- **明日涨停可触严重异动**：全市场 0 只")

    if pin:
        pin_txt = "、".join(
            f"**{r['name']}**（距 `{r['rule']}` 仅剩 {r['room_pct']:.2f}% / 触发价 {r['trigger_price']}）"
            for r in pin[:4]
        )
        lines.append(f"- **今日精准压线卡异动（≤1.5%）**：{pin_txt}")
    elif tod:
        lines.append(f"- **今日涨停可触严重异动**：共 {len(tod)} 只，无 ≤1.5% 极限压线标的")

    if rec:
        rec_parts = []
        for r in rec[:4]:
            np_str = f"次日 **{r['next_day_pct']:+.2f}%**" if r.get("next_day_pct") is not None else "待次日验证"
            rec_parts.append(f"{r['name']}({r['trigger_date'][5:]} {np_str})")
        lines.append(f"- **近期触发次日反馈**：" + " · ".join(rec_parts))

    hot_cnt = len(abn.get("hot_deviations") or [])
    lines.append(f"- 👉 [查看全市场严重异动与 {hot_cnt} 只热门股偏离雷达]({SITE_URL}/stocks?tab=abnormal)")
    return "\n".join(lines), None


def section_watchlist(
    watchlist: list[str] | None,
    pct_map: dict | None,
    notices_map: dict[str, list[dict]] | None = None,
    include_notices: bool = True,
) -> tuple[str, str | None]:
    """
    「你的自选池今日体检」——VIP 独家个性化段落，放最前面。
    整合：今日涨跌 + 严重异动红线警报 + 站内信号命中（连板/RPS/新高/战法池）+ 当日官方公告防雷。
    """
    if not watchlist:
        return "", None
    if not pct_map:
        return "", "自选股今日涨幅数据缺失"

    rows = []
    snap = _load_csv(SNAPSHOT_CSV)
    name_map = {}
    if snap is not None and not snap.empty:
        name_map = {_bare(c): str(n) for c, n in zip(snap["ts_code"], snap["name"])}

    # Pre-index abnormal monitor, ladder, RPS, breakout, and evening pools by bare code
    abn = _load_json(ABNORMAL_MONITOR_PATH) or {}
    abn_alerts: dict[str, str] = {}
    for r in abn.get("tomorrow_watch") or []:
        b = _bare(r.get("code"))
        abn_alerts[b] = f"明日 +{r['trigger_pct']:.2f}%({r['trigger_price']}) 触{r['rule']}"
    for r in abn.get("today_watch") or []:
        b = _bare(r.get("code"))
        if r.get("room_pct") is not None and float(r["room_pct"]) <= 1.5:
            prev_s = abn_alerts.get(b, "")
            abn_alerts[b] = f"今日压线仅差 {r['room_pct']:.2f}%" + (f"；{prev_s}" if prev_s else "")

    sig_hits: dict[str, list[str]] = {}
    ladder = _load_json(LADDER_PATH) or {}
    for s in ladder.get("stocks") or []:
        b = _bare(s.get("code"))
        lt = int(s.get("limit_times") or 1)
        sig_hits.setdefault(b, []).append(f"{lt}连板" if lt >= 2 else "涨停首板")

    df_rps = _load_csv(STRONG_CSV)
    if df_rps is not None and not df_rps.empty and "ts_code" in df_rps.columns:
        for r in df_rps.itertuples(index=False):
            b = _bare(getattr(r, "ts_code", ""))
            rps50 = getattr(r, "RPS_50", None)
            if pd.notna(rps50):
                sig_hits.setdefault(b, []).append(f"RPS50 {float(rps50):.1f}")

    df_brk = _load_csv(BREAKOUT_CSV)
    if df_brk is not None and not df_brk.empty and "ts_code" in df_brk.columns:
        for r in df_brk.itertuples(index=False):
            b = _bare(getattr(r, "ts_code", ""))
            lv = str(getattr(r, "level", "") or "").replace("🔥", "").strip()
            sig_hits.setdefault(b, []).append(lv or "阶段新高")

    ep_data = _load_json(EVENING_PLAN_PATH) or {}
    for pkey, pool in (ep_data.get("pools") or {}).items():
        ptitle = str(pool.get("title") or pkey).split("（")[0]
        for it in pool.get("items") or []:
            b = _bare(it.get("code") or it.get("ts_code"))
            if b:
                sig_hits.setdefault(b, []).append(ptitle)

    wl_bare = []
    for code in watchlist:
        b = _bare(code)
        if not b or b in wl_bare:
            continue
        wl_bare.append(b)
        v = pct_map.get(b)
        if v is None:
            continue
        rows.append({"code": b, "name": name_map.get(b, b), "pct": float(v)})
    if not rows:
        return "", "自选股均未匹配到今日行情"

    df = pd.DataFrame(rows).sort_values("pct", ascending=False)
    med = float(df["pct"].median())
    up = int((df["pct"] > 0).sum())
    lines = [
        f"### ⭐ 你的池子今日体检（{len(df)} 只）",
        "",
        f"中位涨跌 **{med:+.2f}%**，{up} 涨 / {len(df) - up} 平跌",
        "",
    ]
    head = df.head(3)
    tail = df.tail(3) if len(df) > 3 else df.iloc[0:0]
    lines.append("- **最强**：" + "　".join(f"{r['name']} {r['pct']:+.2f}%" for _, r in head.iterrows()))
    if not tail.empty:
        lines.append("- **最弱**：" + "　".join(f"{r['name']} {r['pct']:+.2f}%" for _, r in tail.iterrows()))

    # 1) Abnormal redline hits in watchlist
    wl_abn = [f"**{name_map.get(b, b)}**（{abn_alerts[b]}）" for b in wl_bare if b in abn_alerts]
    if wl_abn:
        lines.append("- ⚠️ **自选监管异动警报**：" + "；".join(wl_abn[:4]))

    # 2) Sitewide signal hits in watchlist
    wl_sig_lines = []
    for b in wl_bare:
        tags = list(dict.fromkeys(sig_hits.get(b) or []))[:3]
        if tags:
            wl_sig_lines.append(f"{name_map.get(b, b)}（{' / '.join(tags)}）")
    if wl_sig_lines:
        lines.append("- ✨ **站内信号命中**：" + "；".join(wl_sig_lines[:6]))

    # 3) Official exchange notices for watchlist stocks (anti-minefield!)
    if include_notices and notices_map:
        notice_lines = []
        for b in wl_bare[:10]:
            items = notices_map.get(b) or []
            if items:
                top_n = items[0]
                t_str = str(top_n.get("title") or "").strip()
                d_str = str(top_n.get("date") or "")[-5:]
                if t_str:
                    notice_lines.append(f"**{name_map.get(b, b)}**[{d_str}]：{t_str[:42]}")
        if notice_lines:
            lines.append("- 📢 **自选最新交易所公告（防雷速览）**：")
            for nl in notice_lines[:5]:
                lines.append(f"  · {nl}")

    lines.append(f"- 👉 [打开个人自选体检与研究档案]({SITE_URL}/watchlist)")
    return "\n".join(lines), None


def section_pools_summary() -> tuple[str, str | None]:
    """去噪后的战法池与榜单结构汇总（不刷屏罗列股票代码，避免噪音与荐股观感）。"""
    parts = []
    plan = _load_json(EVENING_PLAN_PATH) or {}
    pools = plan.get("pools") or {}
    if pools:
        pool_counts = []
        for pkey, pool in pools.items():
            title = str(pool.get("title") or pkey).split("（")[0]
            cnt = int(pool.get("count") or len(pool.get("items") or []))
            if cnt > 0:
                pool_counts.append(f"{title} **{cnt}** 只")
        if pool_counts:
            parts.append("- **六大战法池触发分布**：" + " · ".join(pool_counts[:6]))

    df = _load_csv(STRONG_CSV)
    if df is not None and not df.empty and "更新日期" in df.columns:
        latest = str(df["更新日期"].astype(str).max())
        cur = df[df["更新日期"].astype(str) == latest]
        new_cnt = int((cur["初次入选"].astype(str) == latest).sum()) if "初次入选" in cur.columns else 0
        parts.append(f"- **趋势强度榜（{latest}）**：RPS50 强势池 **{len(cur)}** 只（今日新进 **{new_cnt}** 只）")

    bk = _load_csv(BREAKOUT_CSV)
    if bk is not None and not bk.empty and "update_date" in bk.columns:
        bl = str(bk["update_date"].astype(str).max())
        bcur = bk[bk["update_date"].astype(str) == bl]
        if not bcur.empty:
            parts.append(f"- **阶段新高突破池**：今日 **{len(bcur)}** 只")

    if not parts:
        return "", "战法池与榜单汇总缺失"

    parts.append(f"- 👉 [前往选股实验室按行业/RPS/连板自行筛选]({SITE_URL}/stocks)")
    return "\n".join(["### 🎯 战法与榜单结构分布（去噪汇总）", ""] + parts), None


def section_new_picks() -> tuple[str, str | None]:
    """今日新进榜标的（只报"新增"，已经在榜的不重复播报）。"""
    df = _load_csv(STRONG_CSV)
    if df is None or df.empty or "更新日期" not in df.columns:
        return "", "RPS 榜单缺失"
    latest = str(df["更新日期"].astype(str).max())
    cur = df[df["更新日期"].astype(str) == latest]
    if cur.empty:
        return "", "RPS 榜单无当日数据"

    parts = []
    if "初次入选" in cur.columns:
        new = cur[cur["初次入选"].astype(str) == latest]
        if not new.empty:
            names = "　".join(f"{r['name']}({r.get('细分行业', '-')})"
                              for _, r in new.head(8).iterrows())
            parts.append(f"- RPS 强势榜今日新进 **{len(new)}** 只：{names}"
                         + ("…" if len(new) > 8 else ""))
        else:
            parts.append("- RPS 强势榜今日无新进标的（存量轮动）")

    bk = _load_csv(BREAKOUT_CSV)
    if bk is not None and not bk.empty and "update_date" in bk.columns:
        bl = str(bk["update_date"].astype(str).max())
        bcur = bk[bk["update_date"].astype(str) == bl]
        if not bcur.empty:
            parts.append(f"- 阶段新高突破池 **{len(bcur)}** 只"
                         + (f"（榜单日期 {bl}）" if bl != latest else ""))

    if not parts:
        return "", "榜单变动无法计算"
    return "\n".join([f"### 🎯 榜单变动（{latest}）", ""] + parts), None


def section_industry_signal() -> tuple[str, str | None]:
    """行业「低市值占比 + 高资金热度」信号段落。

    渲染逻辑不写在这里：它需要与站内/其它渠道保持完全一致，两处实现必然漂移，
    故统一走行业信号计算层的 signal_markdown（纯 pandas，无 IO 无网络）。
    """
    sig = _load_json(INDUSTRY_SIGNAL_PATH)
    if not sig:
        return "", "行业信号未生成"
    try:
        import industry_signal as isig  # noqa: PLC0415
    except Exception as exc:  # noqa: BLE001
        return "", f"行业信号渲染失败（{type(exc).__name__}）"
    return isig.signal_markdown(sig, include_disclaimer=False)


def section_evening_plan(watchlist: list[str] | None = None) -> tuple[str, str | None]:
    """晚间六大战法池与周期特殊法则（含 VIP 自选股战法共振诊断）。"""
    plan = _load_json(EVENING_PLAN_PATH)
    if not plan:
        return "", "晚间战法池未生成"
    try:
        import evening_plan as ep  # noqa: PLC0415
    except Exception as exc:  # noqa: BLE001
        return "", f"晚间战法池渲染失败（{type(exc).__name__}）"
    return ep.evening_plan_markdown(plan, watchlist=watchlist, include_disclaimer=False)


def section_market_portrait(expected_date: str = "") -> tuple[str, str | None]:
    """市场形象与三层风格坐标定调段（纯客观统计，同日对齐才展示，缺文件不阻塞旧流程）。"""
    portrait = _load_json(PORTRAIT_PATH)
    if not isinstance(portrait, dict) or portrait.get("status") != "ok":
        return "", None
    p_date = str(portrait.get("date") or "").replace("-", "")
    exp = str(expected_date or "").replace("-", "")
    if exp and p_date and p_date < exp:
        # 遵守 REVIEW_CONTENT.md 跨日约束：旧日市场形象不混入新日摘要
        return "", None

    regime = portrait.get("regime_summary") or {}
    label = str(regime.get("label") or "").strip()
    if not label:
        return "", None

    lines = [f"### 🧭 市场形象与风格坐标：**{label}**", ""]

    sg = portrait.get("style_genome") or {}
    headline = str(sg.get("style_headline") or "").strip()
    if headline:
        lines.append(f"- **当前风格基因**：{headline}")
    turns = sg.get("turning_signals") or []
    if turns:
        lines.append(f"- **风格边际拐点**：{'；'.join(str(x) for x in turns[:2])}")

    cons = portrait.get("consensus_and_blindspots") or {}
    conc = cons.get("concentration") or {}
    crowded = [x.get("name") for x in (cons.get("crowded_consensus") or []) if x.get("name")][:3]
    blinds = [x.get("name") for x in (cons.get("blindspots") or []) if x.get("name")][:3]
    c_parts = []
    if conc.get("cr5_amt_share") is not None and conc.get("cr5_pct_250") is not None:
        c_parts.append(f"CR5 占比 **{conc['cr5_amt_share']}%**（近250日 {conc['cr5_pct_250']}% 分位）")
    if crowded:
        c_parts.append(f"高拥挤：{'、'.join(crowded)}")
    if blinds:
        c_parts.append(f"盲区异动：{'、'.join(blinds)}")
    if c_parts:
        lines.append(f"- **拥挤与盲区**：{' · '.join(c_parts)}")

    anc = portrait.get("contextual_anchors") or {}
    fals = [f"{x['name']}({x['pct_chg']:+.1f}%)" for x in (anc.get("falsification_anchors") or [])[:3] if x.get("name") and x.get("pct_chg") is not None]
    ices = [f"{x['name']}({x['pct_chg']:+.1f}%)" for x in (anc.get("icebreaker_anchors") or [])[:3] if x.get("name") and x.get("pct_chg") is not None]
    if fals or ices:
        a_parts = []
        if fals:
            a_parts.append(f"松动锚 {'、'.join(fals)}")
        if ices:
            a_parts.append(f"破冰锚 {'、'.join(ices)}")
        lines.append(f"- **语境锚定反馈**：{' · '.join(a_parts)}")

    met = regime.get("met_count")
    tot = regime.get("total_checks")
    posture = str(regime.get("posture_note") or "").strip()
    if met is not None and tot:
        lines.append(f"- **观察边界核对**：满足 **{met}/{tot}** 项客观条件" + (f"（{posture}）" if posture else ""))

    lines.append(f"- 👉 [进入首页查看完整 6 轴风格曲线与自选反身性自检]({SITE_URL}/)")
    return "\n".join(lines), None


def section_scorecard(perf: dict | None) -> tuple[str, str | None]:
    """
    战绩快报——把"我们过去说的话准不准"主动放进推送里。
    这是反直觉但必要的：主动公示准确率（包括难看的）比只报喜更能换来续费。
    """
    if not perf or perf.get("status") == "failed":
        return "", f"战绩归档不可用（{(perf or {}).get('reason', '未生成')}）"
    strats = perf.get("strategies") or {}
    lines = []
    for _, v in strats.items():
        h = (v.get("horizons") or {}).get("5") or {}
        if h.get("status") != "ok":
            continue
        acc = h.get("direction_accuracy")
        pct = float(h["alpha_median"]) * 100
        lines.append(f"- {v.get('label')}：5日超额中位数 **{pct:+.2f}%**"
                     f"，跑赢基准比例 {acc * 100:.0f}%（样本 {h['n']} 条）"
                     if acc is not None else
                     f"- {v.get('label')}：5日超额中位数 **{pct:+.2f}%**"
                     f"（样本 {h['n']} 条）")
    if not lines:
        return "", f"暂无可核对且到期的榜单记录（{perf.get('reason', '归档积累中')}）"
    return "\n".join(
        ["### 📊 榜单历史超额公示（对沪深300）", ""]
        + lines
        + [
            "",
            f"👉 [查看完整复盘与战绩曲线]({SITE_URL}/review) · [盘后出重磅公告？一键 AI 催化归因]({SITE_URL}/market?tab=mining)",
        ]
    ), None


# ================= 组装 =================

def build_markdown(
    watchlist: list[str] | None = None,
    pct_map: dict | None = None,
    prefs: dict[str, bool] | None = None,
    notices_map: dict[str, list[dict]] | None = None,
) -> dict:
    """
    返回 {"title","markdown","plain","missing":[...],"has_content":bool}
    新版 v2 决策简报结构（严格不荐股，支持按用户偏好开关各模块）：
      1. 你的池子今日体检（自选涨跌 + 异动红线 + 站内信号 + 官方公告防雷）
      2. 盘面与四维短线接力温度（替代旧 1进2 口径）
      3. 严重异动与监管红线（明日可触 / 今日压线 / 近期反馈）
      4. 主线延续度 & 申万二级低位高热行业
      5. 战法池与榜单去噪汇总（附深链接回站筛选）
      6. 榜单历史超额公示 + 盘后一键 AI 挖掘入口
    """
    cfg = {**DEFAULT_PUSH_PREFS, **(prefs or {})}
    derived = _load_json(DERIVED_PATH)
    perf = _load_json(PERF_PATH)
    date = (derived or {}).get("date") or ""
    date_disp = (f"{date[:4]}-{date[4:6]}-{date[6:]}" if len(date) == 8 else (date or "今日"))

    missing = []
    blocks = []
    story = narrative.build_narrative(
        derived, _load_json(narrative.SECTOR_PATH), _load_json(LADDER_PATH),
        breadth_history=_load_csv(narrative.BREADTH_HISTORY),
        sector_history=_load_csv(narrative.SECTOR_HISTORY),
        calendar=_load_json(narrative.CALENDAR_PATH),
    )

    # Assemble mainline & low-MV industry block cleanly
    def _section_mainline() -> tuple[str, str | None]:
        parts = []
        rot = _load_json(narrative.SECTOR_PATH) or {}
        top_rot = rot.get("top") or []
        ov = rot.get("overlap_count")
        ov_den = rot.get("overlap_denominator") or 10
        if top_rot:
            verdict_lbl = (rot.get("verdict") or {}).get("label") or ""
            ov_str = f"Top10 与上日重合 **{ov}/{ov_den}**" + (f"（{verdict_lbl}）" if verdict_lbl else "") if ov is not None else ""
            if ov_str:
                parts.append(f"- **主线延续度**：{ov_str}")
            top3 = " · ".join(f"**{r['name']}**（10日 {r['pct_10d']:+.1f}% / 今日 {r['pct_chg']:+.1f}%）" for r in top_rot[:3])
            parts.append(f"- **近 10 日强势概念前三**：{top3}")
        ind_md, _ = section_industry_signal()
        if ind_md:
            # Keep only the core hit lines cleanly
            hit_lines = [ln for ln in ind_md.splitlines() if ln.startswith("- **")]
            if hit_lines:
                parts.append("- **申万二级「低位高热」命中**：")
                parts.extend("  " + ln for ln in hit_lines[:3])
            else:
                parts.append("- **申万二级「低位高热」命中**：今日 0 个行业满足严选阈值")
        if not parts:
            return "", "主线轮动与行业信号缺失"
        parts.append(f"- 👉 [点看强势概念成分股]({SITE_URL}/market?tab=themes) · [申万 124 行业象限图]({SITE_URL}/market?tab=industry)")
        return "\n".join(["### 🔥 主线延续度 & 行业低位高热", ""] + parts), None

    ordered_sections = []
    if cfg.get("watchlist", True):
        ordered_sections.append(
            section_watchlist(
                watchlist,
                pct_map,
                notices_map=notices_map,
                include_notices=bool(cfg.get("watchlist_notices", True)),
            )
        )
    if cfg.get("market_portrait", True):
        ordered_sections.append(section_market_portrait(expected_date=date))
    if cfg.get("relay_temp", True):
        ordered_sections.append(section_relay_temperature(derived))
    if cfg.get("abnormal", True):
        ordered_sections.append(section_abnormal_monitor())
    if cfg.get("mainline", True):
        ordered_sections.append(_section_mainline())
    if cfg.get("pools_summary", True):
        ordered_sections.append(section_pools_summary())
    if cfg.get("scorecard", True):
        ordered_sections.append(section_scorecard(perf))

    details = []
    for md, miss in ordered_sections:
        if md:
            blocks.append(md)
            if not md.startswith(("### ⭐", "### 🌡️")):
                details.append(md)
        if miss:
            missing.append(miss)

    title = f"【Chilam Club】{date_disp} 盘后决策简报"
    body = [f"# {date_disp} 盘后决策简报", ""]
    body += ["\n\n---\n\n".join(blocks)] if blocks else \
            ["今日关键数据未能全部生成，本次不做任何结论性播报。"]
    if missing:
        body += ["", "---", "", "**本次缺失（非「无事发生」，是数据未取到）**：",
                 "\n".join(f"- {m}" for m in missing)]
    body += ["", "---", "", f"_{DISCLAIMER}_"]

    md_text = "\n".join(body)
    return {
        "title": title,
        "markdown": md_text,
        "plain": build_plain(derived, perf, missing),
        "missing": missing,
        "has_content": bool(blocks),
        "date": date,
        "generated_at": (derived or {}).get("generated_at", ""),
        "narrative": story,
        "detail_markdown": "\n\n---\n\n".join(details),
    }


def build_plain(derived: dict | None, perf: dict | None,
                missing: list[str] | None = None) -> str:
    """短文本通知栏预览：一屏看完接力温度 + 广度 + 异动 + 高度。"""
    if not derived or derived.get("status") == "failed":
        return "今日情绪派生指标未生成，无结论性播报。"
    parts = []
    rt = derived.get("relay_temperature") if isinstance(derived.get("relay_temperature"), dict) else None
    if rt and rt.get("status") == "ok":
        parts.append(f"接力温度 {rt['score']}℃({rt['label']})")
    breadth = derived.get("breadth") or {}
    if breadth.get("status") == "ok":
        parts.append(f"上涨 {breadth['up']}/{breadth['down']}")
    gap = derived.get("ladder_gap") or {}
    if gap.get("status") == "ok":
        parts.append(f"最高 {gap['max_height']} 板")
    abn = _load_json(ABNORMAL_MONITOR_PATH) or {}
    tom_n = len(abn.get("tomorrow_watch") or [])
    if tom_n:
        parts.append(f"明日异动 {tom_n} 只")
    if missing:
        parts.append(f"({len(missing)} 项缺失)")
    return " | ".join(parts) if parts else "关键指标缺失，无结论性播报。"
