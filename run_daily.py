"""每日跑批编排器（工作流薄壳化的核心）。

存在的理由
----------
GitHub 的 PAT 若不带 `workflow` scope，就**改不了** `.github/workflows/*.yml`
（git push 被明确拒绝，Contents API 与 Git Data API 均返回 404，四条路全封）。
于是每次新增跑批脚本、调整步骤顺序、加一个 secret，都要人工去网页端粘贴 yml。

解法不是去要更大的权限，而是让 yml 不再承载任何会变的东西：
  - 步骤清单、顺序、依赖、入参、超时、失败语义 → 全部下沉到本文件（普通 .py，可自由推送）
  - secrets → 由 yml 一次性以 `toJSON(secrets)` 整体透传，新增 secret 无需改 yml
  - 数据新鲜度自检 → 下沉到本文件，新增产物无需改 yml
这样 yml 只剩「装环境 → 跑本文件 → 提交 data/」三件永不变的事。

失败语义
--------
原 yml 给每个跑批步骤都加了 `continue-on-error: true`——任一脚本异常都不能中断
后续步骤，否则当日全量数据都不落地。本文件必须完整复刻这一点：
  - 每个步骤独立捕获异常与非零退出码，记录后继续
  - 编排器自身**永不抛出、永远 exit 0**，保证 yml 里的提交步骤一定会执行
  - 非零退出码以 `::warning::` 注解透出，在 Actions 页面可见但不标红失败
  - 每个步骤带独立超时，避免单个脚本挂死吃掉整个 job 的时间预算

用法
----
    python run_daily.py                  # 常规增量跑批
    BACKFILL_DAYS=40 python run_daily.py # 带历史回溯（各步骤按自身能力上限截顶）
    python run_daily.py --only sentiment,digest   # 只跑指定步骤（调试用）
    python run_daily.py --list           # 只打印步骤清单，不执行

退出码：恒为 0（失败语义通过日志注解表达，不通过退出码，理由见上）。
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time

REPO_ROOT = os.path.dirname(os.path.abspath(__file__))

# 回溯模式：
#   none       —— 不支持回溯，忽略 BACKFILL_DAYS
#   inline     —— 带 --backfill N 跑一次即可（脚本内部会把当日增量一并做掉）
#   extra_pass —— 先带 --backfill N 跑一次补历史，再不带参数跑一次做当日增量
BACKFILL_NONE = "none"
BACKFILL_INLINE = "inline"
BACKFILL_EXTRA_PASS = "extra_pass"

# ---------------------------------------------------------------------------
# 步骤清单：顺序即依赖顺序，改这里就等于改工作流，不必再碰 yml
#
# 顺序约束（打乱会静默产出残缺数据，务必保留注释）：
#   sentiment  必须在 market_monitor 之后 —— 依赖它产出的 limit_ladder.json
#   scorecard  必须在所有榜单之后         —— 读当日 strong_stocks / breakout / strong_etfs
#   digest     必须在 sentiment+scorecard 之后 —— 读它们的产物组装文本
#
# backfill_cap 是「接口能力上限」而非偏好值：
#   sentiment 走东财涨停池按 date 取历史，实测只能回溯约 15 个交易日，更早返回 tc=0，
#   填再大也拿不到数据，故在此截顶，避免白跑几十次请求。
#   scorecard 用 tushare 重建 RPS 榜，无此限制。
# ---------------------------------------------------------------------------
STEPS: list[dict] = [
    {"key": "calendar", "script": "daily_trading_calendar.py", "label": "交易日历",
     "backfill": BACKFILL_NONE, "timeout": 60},
    {"key": "market_lake", "script": "daily_market_lake.py", "label": "本地行情数据湖增量同步",
     "backfill": BACKFILL_NONE, "timeout": 600},
    {"key": "index_constituents", "script": "daily_index_constituents.py", "label": "宽基指数成分股缓存",
     "backfill": BACKFILL_NONE, "timeout": 120},
    {"key": "funding", "script": "daily_funding.py", "label": "融资余额与资金证据",
     "backfill": BACKFILL_NONE, "timeout": 90},
    {"key": "market_observatory", "script": "daily_market_observatory.py", "label": "期货贴水、ETF成交与海外市场归档",
     "backfill": BACKFILL_NONE, "timeout": 600},
    {"key": "etf_flows", "script": "daily_etf_flows.py", "label": "宽基ETF份额申赎与融资结构",
     "backfill": BACKFILL_INLINE, "backfill_cap": 400, "timeout": 900},
    {"key": "sector_etf_flows", "script": "daily_sector_etf_flows.py", "label": "核心行业ETF份额申赎",
     "backfill": BACKFILL_INLINE, "backfill_cap": 180, "timeout": 600},
    {"key": "lhb_actors", "script": "daily_lhb_actors.py", "label": "龙虎榜公开席位主体结构",
     "backfill": BACKFILL_INLINE, "backfill_cap": 120, "timeout": 600},
    {"key": "style_factors", "script": "daily_style_factors.py", "label": "三层市场风格与量化多空因子",
     "backfill": BACKFILL_INLINE, "backfill_cap": 180, "timeout": 1200},
    {"key": "cta_positions", "script": "daily_cta_positions.py", "label": "CFTC基金持仓与发布日历",
     "backfill": BACKFILL_NONE, "timeout": 300},
    {"key": "expire_orders", "script": "daily_expire_orders.py", "label": "订单过期清理",
     "backfill": BACKFILL_NONE, "timeout": 300},
    {"key": "rps", "script": "daily_rps_pro.py", "label": "RPS 强势股",
     "backfill": BACKFILL_NONE, "timeout": 1800},
    {"key": "etf", "script": "daily_etf_pro.py", "label": "ETF 榜单",
     "backfill": BACKFILL_NONE, "timeout": 1200},
    {"key": "market_monitor", "script": "daily_market_monitor.py", "label": "全市场监控",
     "backfill": BACKFILL_NONE, "timeout": 1800},
    {"key": "ladder_themes", "script": "daily_ladder_themes.py", "label": "连板题材归因",
     "backfill": BACKFILL_NONE, "timeout": 90},
    {"key": "speculation", "script": "daily_speculation.py", "label": "投机与套利",
     "backfill": BACKFILL_NONE, "timeout": 1200},
    {"key": "abnormal_windows", "script": "daily_abnormal_windows.py", "label": "异动窗口案例日线",
     "backfill": BACKFILL_NONE, "timeout": 180},
    {"key": "theme_relay", "script": "daily_theme_relay.py", "label": "题材接力预案资料",
     "backfill": BACKFILL_NONE, "timeout": 240},
    # 可转债分类与十日模式统计：读自己归档的转债/正股日线，首次跑批回补 35 个交易日。
    # 与 speculation 无依赖，放在其后只为日志顺序，失败不会影响 ETF 部分。
    {"key": "convertible", "script": "daily_convertible.py", "label": "可转债分类与统计",
     "backfill": BACKFILL_NONE, "timeout": 900},
    {"key": "guru", "script": "daily_guru_loader.py", "label": "强势股区间偏离",
     "backfill": BACKFILL_NONE, "timeout": 900},
    {"key": "radar", "script": "daily_radar.py", "label": "异动雷达",
     "backfill": BACKFILL_NONE, "timeout": 1200},
    {"key": "snapshot", "script": "daily_snapshot.py", "label": "行情快照",
     "backfill": BACKFILL_NONE, "timeout": 1200},
    # 条件选股宽表：约 60~100 次 Tushare 调用，产物供 /api/v2/screener 常驻内存筛选。
    # 非核心产物，失败只会让选股页沿用上一份宽表，不阻塞发布。
    {"key": "screener", "script": "daily_screener.py", "label": "条件选股宽表",
     "backfill": BACKFILL_NONE, "timeout": 900},
    {"key": "breakout", "script": "daily_breakout.py", "label": "阶段新高突破池",
     "backfill": BACKFILL_NONE, "timeout": 1200},
    {"key": "sector_rotation", "script": "daily_sector_rotation.py", "label": "板块轮动",
     "backfill": BACKFILL_NONE, "timeout": 600},
    # 行业信号走 tushare sw_daily（按交易日取当日全量，一次请求 439 条），
    # 与各榜单/情绪都无依赖，位置只影响日志可读性。
    # 回填 250 个交易日 = 250 次请求，是唯一能在一次跑批里补齐分位窗口的路径；
    # 已被归档且截面完整的日期会跳过，故重复触发不会重复拉取。
    {"key": "industry_signal", "script": "daily_industry_signal.py", "label": "行业信号",
     "backfill": BACKFILL_INLINE, "backfill_cap": 600, "timeout": 2400},
    {"key": "sentiment", "script": "daily_sentiment.py", "label": "情绪派生指标",
     "backfill": BACKFILL_INLINE, "backfill_cap": 15, "timeout": 1800},
    {"key": "scorecard", "script": "daily_scorecard.py", "label": "战绩归档与绩效",
     "backfill": BACKFILL_EXTRA_PASS, "timeout": 2400},
    # 市场形象派生引擎：汇总 screener / industry_signal / sentiment / scorecard / lhb_actors / sector_etf_flows，
    # 纯本地派生（零外部网络依赖），必须在上述上游全部落地后执行。
    {"key": "market_portrait", "script": "daily_market_portrait.py", "label": "市场形象与共识切换派生",
     "backfill": BACKFILL_NONE, "timeout": 180},
    {"key": "evening_plan", "script": "daily_evening_plan.py", "label": "晚间战法池与次日计划",
     "backfill": BACKFILL_NONE, "timeout": 900},
    {"key": "candidate_archive", "script": "daily_candidate_archive.py", "label": "完整候选名单归档",
     "backfill": BACKFILL_NONE, "timeout": 120},
    {"key": "digest", "script": "daily_digest.py", "label": "收盘摘要与推送",
     "backfill": BACKFILL_NONE, "timeout": 900},
    {"key": "review_ai", "script": "daily_review_ai.py", "label": "复盘 AI 答卷",
     "backfill": BACKFILL_NONE, "timeout": 300, "no_retry_codes": [75, 78]},
    {"key": "review_score", "script": "daily_review_score.py", "label": "复盘答卷回验",
     "backfill": BACKFILL_NONE, "timeout": 300},
]

# 数据新鲜度自检：(标签, 单行 python 表达式脚本)。
# 下沉到此处的理由与步骤表相同——新增产物只改 .py，不必再动 yml。
FRESHNESS: list[tuple[str, str]] = [
    ("CFTC基金持仓", "import json;d=json.load(open('data/observatory/cta_positions.json',encoding='utf-8'));"
                   "print(d.get('status'),'| 最近查新',d.get('checked_at'),'| 持仓日',"
                   "{k:v.get('latest') for k,v in d.get('sources',{}).items()},'| 记录',len(d.get('rows') or []))"),
    ("ETF份额与申赎", "import json;d=json.load(open('data/observatory/etf_flows.json',encoding='utf-8'));"
                   "r=d.get('rows') or [];print(d.get('status'),'| 份额截至',max((x['date'] for x in r),default='—'),"
                   "'| ETF',len({x['symbol'] for x in r}),'| 记录',len(r),'| 未取得',len(d.get('errors') or []))"),
    ("市场情绪", "import pandas as pd;d=pd.read_csv('data/market_sentiment.csv');"
                 "print(d.iloc[-1].to_dict())"),
    # 日期列名两张表不一致（RPS 是中文「更新日期」，突破池是 update_date），
    # 写死单一列名会静默显示「—」，让人误以为数据没日期戳，故各自取真实列名。
    ("RPS 强势股", "import pandas as pd;d=pd.read_csv('data/strong_stocks.csv');"
                   "print('行数', len(d), '| 更新日期', d.iloc[-1]['更新日期'])"),
    ("突破池", "import pandas as pd;d=pd.read_csv('data/breakout_stocks.csv');"
               "print('行数', len(d), '| 更新日期', d.iloc[-1]['update_date'])"),
    ("连板天梯", "import json;d=json.load(open('data/limit_ladder.json',encoding='utf-8'));"
                 "print(d['date'],'涨停',d['total_count'],'家 最高',d['max_height'],'板')"),
    ("可转债快照", "import json;d=json.load(open('data/convertible.json',encoding='utf-8'));"
                   "c=d.get('classes') or {};p=d.get('patterns') or {};"
                   "print(d.get('date','—'),'| A',(c.get('A') or {}).get('count',0),"
                   "'B',(c.get('B') or {}).get('count',0),'C',(c.get('C') or {}).get('count',0),"
                   "'N',(c.get('N') or {}).get('count',0),'| 模式窗口',"
                   "(p.get('window') or {}).get('days',0),'天')"),
    ("情绪派生", "import json;d=json.load(open('data/sentiment/derived.json',encoding='utf-8'));"
                 "p=d.get('phase') or {};print(d['status'],d['date'],'归档',d['archive_days'],"
                 "'天 | 周期',p.get('phase','—'),'| 基准',(p.get('thresholds') or {}).get('method','—'),'| 验证条件',len(d.get('verification_plan') or []),'条')"),
    ("战绩绩效", "import json;d=json.load(open('data/scorecard/performance.json',encoding='utf-8'));"
                 "a=d.get('archive') or {};print(d['status'],'| 区间',a.get('date_from','—'),'~',"
                 "a.get('date_to','—'),a.get('trade_days','—'),'个交易日 | 策略',"
                 "len(d.get('strategies') or {}),'个')"),
    ("收盘摘要", "import json;d=json.load(open('data/digest/latest.json',encoding='utf-8'));"
                 "print(d['date'],'有内容' if d['has_content'] else '无内容','| 缺失',"
                 "len(d.get('missing') or []),'项 |',d['plain'][:80])"),
    ("板块轮动", "import json;d=json.load(open('data/sector_rotation/analysis.json',encoding='utf-8'));"
                 "print(d['status'],d.get('date','—'),'| 重合',d.get('overlap_count','—'),"
                 "'| 判读',d.get('verdict',{}).get('label','—'),'| Top',len(d.get('top') or []))"),
    ("行业信号", "import json;d=json.load(open('data/industry_signal/signal.json',encoding='utf-8'));"
                 "print(d['status'],d.get('date','—'),'| 行业',d.get('industry_count','—'),"
                 "'个 | 分位窗口',d.get('mv_window_actual','—'),'/',d.get('amt_window_actual','—'),"
                 "'| 命中',d.get('hits_count','—'))"),
    ("行业回顾", "import json;d=json.load(open('data/industry_signal/history_hits.json',encoding='utf-8'));"
                 "print(d['status'],d.get('first_date','—'),'~',d.get('last_date','—'),'| 满窗',"
                 "d.get('trade_days_scanned','—'),'天（跳过',d.get('skipped_short_window','—'),"
                 "'天）| 命中',d.get('total_hits','—'),'次 | 空命中',d.get('empty_days','—'),'天')"),
    ("晚间战法池", "import json;d=json.load(open('data/evening_plan/latest.json',encoding='utf-8'));"
                   "print(d['status'],d.get('date','—'),'| 战法候选',d.get('total_candidates',0),'只 | 法则',"
                   "len((d.get('cycle_and_laws') or {}).get('active_laws') or []),'条')"),
    ("龙虎榜席位结构", "import json;d=json.load(open('data/portrait/lhb_actors_latest.json',encoding='utf-8'));"
                       "a=((d.get('latest') or {}).get('actors') or {}).get('institution') or {};"
                       "print(d.get('status'),d.get('date','—'),'| 归档',d.get('archive_days',0),'天 | 机构净买',a.get('net_yi','—'),'亿')"),
    ("行业ETF申赎", "import json;d=json.load(open('data/portrait/sector_etf_flows.json',encoding='utf-8'));"
                    "s=d.get('summary') or {};print(d.get('status'),s.get('date','—'),'| ETF',s.get('count',0),'只 | 观测',len(d.get('rows') or []),'条')"),
    ("市场风格基因", "import json;d=json.load(open('data/portrait/style_latest.json',encoding='utf-8'));"
                     "print(d.get('status'),d.get('date','—'),'| 坐标轴',len(d.get('style_axes') or []),'/6 |',d.get('style_headline','—'))"),
    ("市场形象快照", "import json;d=json.load(open('data/portrait/latest.json',encoding='utf-8'));"
                     "r=d.get('regime_summary') or {};p=(d.get('paradigms') or {}).get('dominant') or {};"
                     "print(d.get('status'),d.get('date','—'),'| 形象',r.get('label','—'),'| 占优',p.get('label','—'),'| 缺失',len(d.get('missing') or []),'项')"),
]


# ---------------------------------------------------------------------------
# secrets 整体注入
# ---------------------------------------------------------------------------
def inject_secrets() -> list[str]:
    """把 yml 用 `toJSON(secrets)` 整体透传进来的 JSON 展开成环境变量。

    这是「新增 secret 不必改 yml」的关键：原先每加一个 DIGEST_xxx 都要在 yml 的
    env 块里手写一行，而 PAT 改不了 yml，等于每次都要人工介入。改为整体透传后，
    用户只需在 GitHub Secrets 页面新增条目，代码侧自动可见。

    安全：只回显键名，绝不回显值。GitHub 本身也会对日志里的 secret 值做打码，
    但不能依赖它——本函数从不把值写进任何输出。
    已存在的环境变量不覆盖（便于本地调试时用真实环境变量顶替）。
    """
    raw = os.environ.pop("ALL_SECRETS", "").strip()
    if not raw:
        return []
    try:
        data = json.loads(raw)
    except Exception as exc:  # noqa: BLE001
        print(f"::warning::ALL_SECRETS 解析失败（{type(exc).__name__}），"
              f"请检查 yml 是否写成 toJSON(secrets)")
        return []
    if not isinstance(data, dict):
        return []
    injected = []
    for k, v in data.items():
        if k in ("github_token", "GITHUB_TOKEN"):
            continue  # 由 actions/checkout 自行处理，不必也不该二次注入
        if v is None or v == "" or os.environ.get(k):
            continue
        os.environ[k] = str(v)
        injected.append(k)
    return sorted(injected)


# ---------------------------------------------------------------------------
# 步骤执行
# ---------------------------------------------------------------------------
def run_one(script: str, args: list[str], timeout: int) -> tuple[int, float]:
    """跑一个脚本，实时透传输出，返回 (退出码, 耗时秒)。

    超时不视为致命：杀掉进程、记 124（沿用 GNU timeout 惯例）后让编排继续，
    否则一个挂死的接口就能让当日全部数据不落地。
    """
    cmd = [sys.executable, "-u", script, *args]
    t0 = time.time()
    try:
        proc = subprocess.run(cmd, cwd=REPO_ROOT, timeout=timeout, check=False)
        return proc.returncode, time.time() - t0
    except subprocess.TimeoutExpired:
        print(f"::warning::{script} 超时 {timeout}s，已终止（后续步骤继续）")
        return 124, time.time() - t0
    except Exception as exc:  # noqa: BLE001
        print(f"::warning::{script} 启动失败：{type(exc).__name__}: {exc}")
        return 125, time.time() - t0


def plan_passes(step: dict, backfill: int) -> list[list[str]]:
    """根据回溯模式决定这个步骤要跑几趟、每趟带什么参数。"""
    mode = step.get("backfill", BACKFILL_NONE)
    if backfill <= 0 or mode == BACKFILL_NONE:
        return [[]]
    cap = step.get("backfill_cap")
    n = min(backfill, cap) if cap else backfill
    if cap and backfill > cap:
        print(f"[i] {step['label']}：回溯天数 {backfill} 超出接口能力上限，截顶为 {n}")
    if mode == BACKFILL_INLINE:
        return [["--backfill", str(n)]]
    # extra_pass：先补历史，再做当日增量
    return [["--backfill", str(n)], []]


def check_freshness() -> None:
    """逐项打印产物新鲜度。任何一项读失败只警告，不影响整体。"""
    print("\n" + "=" * 60)
    print("数据新鲜度自检")
    print("=" * 60)
    for label, snippet in FRESHNESS:
        try:
            proc = subprocess.run([sys.executable, "-c", snippet], cwd=REPO_ROOT,
                                  capture_output=True, text=True, timeout=120,
                                  encoding="utf-8", errors="replace")
            out = (proc.stdout or "").strip() or (proc.stderr or "").strip().splitlines()[-1:]
            out = out if isinstance(out, str) else (out[0] if out else "无输出")
            print(f"-- {label}: {out}")
        except Exception as exc:  # noqa: BLE001
            print(f"-- {label}: 读取失败 {type(exc).__name__}")


# 跨产物日期一致性判据：(标签, 相对路径, 取值方式)。
# 取值方式同看门狗：json:<key> / csv:<列名>（CSV 取最后一行）。
DATE_PROBES: list[tuple[str, str, str]] = [
    ("市场情绪", "data/market_sentiment.csv", "csv:date"),
    ("RPS 强势股", "data/strong_stocks.csv", "csv:更新日期"),
    ("突破池", "data/breakout_stocks.csv", "csv:update_date"),
    ("ETF 榜单", "data/strong_etfs.csv", "csv:更新日期"),
    ("连板天梯", "data/limit_ladder.json", "json:date"),
    ("连板题材归因", "data/limit_themes.json", "json:date"),
    ("可转债快照", "data/convertible.json", "json:date"),
    ("收盘摘要", "data/digest/latest.json", "json:date"),
    # 板块轮动必须入列：2026-09-03 它在 Actions 上连续三班取数失败，页面停在
    # 09-02 无人报警——因为之前它不在一致性判据里，掉队了没机器点名。
    ("板块轮动", "data/sector_rotation/analysis.json", "json:date"),
    # 行业信号每次跑批都会写 signal.json，它的 date 是本步骤自己锚定的交易日；
    # 与批内其它产物不一致即说明本步骤没跑到当日（或归档残缺被拒收后沿用旧信号）。
    ("行业信号", "data/industry_signal/signal.json", "json:date"),
    # 历史回顾的 last_date 取「最后一个分位窗口满额的交易日」，也就是归档的最后一个
    # 交易日。它和 signal.json 的 date 由同一份归档算出，理应恒等——所以这条入列后，
    # 一旦归档没更新而 signal 更新了（或反过来），机器会点名，不必等人比对两个文件。
    ("行业回顾", "data/industry_signal/history_hits.json", "json:last_date"),
    ("晚间战法池", "data/evening_plan/latest.json", "json:date"),
]


def _probe_date(path: str, spec: str) -> str:
    """取产物日期，压成 YYYYMMDD。只用 stdlib：这段必须在最坏情况下也能跑。"""
    import csv as _csv
    import re as _re

    full = os.path.join(REPO_ROOT, path)
    if not os.path.exists(full):
        raise FileNotFoundError(path)
    kind, _, key = spec.partition(":")
    with open(full, encoding="utf-8-sig") as f:
        if kind == "json":
            raw = json.load(f).get(key)
        else:
            rows = list(_csv.DictReader(f))
            if not rows:
                raise ValueError("无数据行")
            if key not in rows[-1]:
                raise KeyError(f"缺列 {key}（实际：{','.join(rows[-1].keys())[:60]}）")
            raw = rows[-1][key]
    digits = _re.sub(r"\D", "", str(raw or ""))[:8]
    if len(digits) != 8:
        raise ValueError(f"取不出日期：{raw!r}")
    return digits


def check_date_consistency() -> int:
    """比对各产物的数据日期，落后的必须在跑批日志里被明确点名。

    为什么单独做这一步：2026-09-01 那天 RPS 连续三班扑空，`strong_stocks.csv`
    停在 08-31，而同一批其它产物全是 09-01。当时上面那份「数据新鲜度自检」
    照样把每行打印出来了 —— 但人得逐行用眼睛比日期才能看出问题，
    汇总里也没有任何异常标记。判据必须由机器给出结论，而不是把原始行摊给人看。

    基准取「本批产物里最新的那个日期」，不引交易日历：跑批过零点、周末、
    节假日都会让「今天」不等于「最新交易日」，跟日历比必然误报；而同一次跑批的
    产物本该同日，用批内最大值当基准能精确抓出「某一步单独失败」。

    返回落后的产物数量（0 = 全部一致）。不改变编排器恒 exit 0 的语义。
    """
    print("\n" + "=" * 60)
    print("跨产物日期一致性")
    print("=" * 60)
    got: dict[str, str] = {}
    for label, path, spec in DATE_PROBES:
        try:
            got[label] = _probe_date(path, spec)
        except Exception as exc:  # noqa: BLE001
            print(f"-- {label:10} 取不到日期：{type(exc).__name__}: {exc}")
    if not got:
        print("::warning::所有产物都取不到日期，无法判断新鲜度")
        return 0

    ref = max(got.values())
    stale = []
    for label, d in got.items():
        if d < ref:
            stale.append((label, d))
            print(f"-- {label:10} {d}  ❌ 落后（批内最新 {ref}）")
        else:
            print(f"-- {label:10} {d}  ✅")
    if stale:
        detail = "、".join(f"{l}({d})" for l, d in stale)
        print(f"::warning::日期落后的产物：{detail}；批内最新 {ref}。"
              f"这说明对应步骤本次没有成功产出，需要补跑该步骤。")
    return len(stale)


def main() -> int:
    argv = sys.argv[1:]
    only = None
    if "--only" in argv:
        i = argv.index("--only")
        if len(argv) > i + 1:
            only = {s.strip() for s in argv[i + 1].split(",") if s.strip()}

    if "--list" in argv:
        for s in STEPS:
            cap = s.get("backfill_cap")
            print(f"{s['key']:16} {s['script']:26} {s['label']:12} "
                  f"回溯={s['backfill']}{f'(≤{cap})' if cap else ''} 超时={s['timeout']}s")
        return 0

    injected = inject_secrets()
    if injected:
        print(f"[secrets] 已注入 {len(injected)} 项：{', '.join(injected)}")
    else:
        print("[secrets] 未收到 ALL_SECRETS（本地运行或 yml 未透传），使用现有环境变量")

    raw_bf = (os.environ.get("BACKFILL_DAYS") or "0").strip()
    try:
        backfill = max(0, int(raw_bf))
    except ValueError:
        print(f"::warning::BACKFILL_DAYS='{raw_bf}' 不是整数，按 0 处理")
        backfill = 0
    print(f"[config] BACKFILL_DAYS={backfill}"
          f"{'（回溯模式）' if backfill else '（仅当日增量）'}"
          f"{f' | 仅跑 {sorted(only)}' if only else ''}")

    results: list[tuple[str, int, float]] = []
    for step in STEPS:
        if only and step["key"] not in only:
            continue
        if not os.path.isfile(os.path.join(REPO_ROOT, step["script"])):
            print(f"::warning::{step['script']} 不存在，跳过（步骤表与仓库不一致）")
            results.append((step["label"], 127, 0.0))
            continue
        for args in plan_passes(step, backfill):
            tag = f"{step['label']}{' [回溯]' if args else ''}"
            print("\n" + "=" * 60)
            print(f">>> {tag}  ({step['script']} {' '.join(args)})")
            print("=" * 60, flush=True)
            code, secs = run_one(step["script"], args, step["timeout"])
            results.append((tag, code, secs))
            if code != 0:
                # 非零不中断：这是原 yml 里 continue-on-error 的等价语义。
                # 用 ::warning:: 而非 ::error::，避免把「已知的部分缺失」标成 job 失败。
                print(f"::warning::{tag} 退出码 {code}（不阻断后续步骤）")
    return finish(results)


def finish(results: list[tuple[str, int, float]]) -> int:
    check_freshness()
    stale_n = check_date_consistency()
    print("\n" + "=" * 60)
    print("跑批汇总")
    print("=" * 60)
    for label, code, secs in results:
        mark = "OK  " if code == 0 else f"E{code:<3}"
        print(f"[{mark}] {label:20} {secs:6.1f}s")
    bad = [r for r in results if r[1] != 0]
    print(f"\n共 {len(results)} 趟，{len(results) - len(bad)} 成功，{len(bad)} 异常")
    if bad:
        print("::warning::异常步骤：" + "、".join(f"{l}({c})" for l, c, _ in bad))
    # 退出码 0 不代表数据都对：日期落后必须在汇总末尾再喊一次。
    # 2026-09-01 的教训是「汇总全 [OK] + 榜单停在昨天」，人只看汇总就会被骗。
    if stale_n:
        print(f"::warning::⚠️ 有 {stale_n} 项产物日期落后于本批最新日期，"
              f"详见上方「跨产物日期一致性」，退出码 0 不代表数据完整")
    # 恒返回 0：yml 后面还要提交 data/，编排器绝不能因部分失败而阻断落盘。
    return 0


if __name__ == "__main__":
    sys.exit(main())


