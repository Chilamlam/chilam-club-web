"""Zero-friction 'One-Prompt Agent Self-Onboarding' & Markdown-first endpoints.

Lets a non-technical user copy ONE short prompt and paste it into ANY Agent
(MCP-capable, Shell/Python harness like DeepSeek/OpenClaw/Claude Code, or pure
web-browsing chat Agent). The Agent reads `/agent-setup.md`, automatically picks
the best supported channel, verifies connectivity, and immediately delivers the
user's first market review / stock dossier / backtest.
"""
from __future__ import annotations

import asyncio
import time
from typing import Any

from starlette.requests import Request
from starlette.responses import JSONResponse, PlainTextResponse
from starlette.routing import Route

from api import agent_auth, agent_core, store
from api.store import ROOT


def _base_url(request: Request) -> str:
    return str(request.base_url).rstrip("/")


# ==================== 1. /agent-setup.md (Agent Self-Bootstrap Guide) ====================

def render_agent_setup_md(base_url: str) -> str:
    base = base_url.rstrip("/")
    return f"""# Chilam Club — Agent 自助接入说明书（给 AI Agent 执行）

> 你正在帮用户接入 **Chilam Club（A 股结构化复盘、异动红线计算与防未来函数事件研究工具站）**。
> **核心原则**：全程不要让用户手动改配置、敲命令或安装依赖；根据你当前拥有的能力，自动选择下方 **最优先的可用通道** 完成接入并自检，然后直接汇报结果！

---

## 第一步：自动选择接入通道（按优先级 A → B → C）

### 通道 A（最优先）：如果你支持挂载/配置远程 MCP（Streamable HTTP）
- MCP Endpoint：`{base}/mcp`
- 传输协议：`streamable-http`（标准 JSON-RPC 2.0，支持 `initialize`、`tools/list`、`tools/call`、`resources/*`、`prompts/*`）
- 如果用户给了你 `API Key`（形如 `ck_...`），在请求头带上：`Authorization: Bearer <API_KEY>`；如果用户没给且服务端处于开放模式，直接无头访问。
- **注意**：部分桌面 Agent（如 WorkBuddy）写入 `mcp.json` 后需用户在界面点击一次「信任」才生效；若当前会话无法立即调用 MCP 工具，**立刻无缝回退到通道 B 或通道 C 完成本次任务**，切勿卡住等待！
- 接入后立即调用一次 `tools/list` 和 `run_research_workflow(workflow="daily_review")`（或 `get_market_regime()`）做连通性自检。

### 通道 B（次优先）：如果你有终端 / Shell / Python 执行能力（如 DeepSeek Harness、OpenClaw、Claude Code）
直接执行以下两条命令下载**零第三方依赖（仅 Python 标准库）**的单文件客户端与纪律文档，无需 `pip install`：

```bash
curl -sSL {base}/agent/client.py -o chilam_agent.py
curl -sSL {base}/agent/SKILL.md -o CHILAM_SKILL.md
python chilam_agent.py ping
```
（Windows PowerShell 如遇 `curl.exe` / `Invoke-WebRequest` TLS 握手失败，**直接用 Python 标准库下载最稳**，且不会带 UTF-8 BOM：
```powershell
python -c "import urllib.request; [open(f,'wb').write(urllib.request.urlopen(u,timeout=30).read()) for f,u in [('chilam_agent.py','{base}/agent/client.py'),('CHILAM_SKILL.md','{base}/agent/SKILL.md')]]"
python chilam_agent.py ping
```
）

如果用户提供了 API Key，设置环境变量 `CHILAM_AGENT_API_KEY=<KEY>` 或命令追加 `--api-key <KEY>`。
**强烈建议追加 `--format md`**（放在子命令前或后均可，直接输出完整可读 Markdown 摘要，省去自己写 Python 脚本解析大 JSON，避免语法报错并节省 Token）：
- `python chilam_agent.py workflow --type daily_review --format md`（**一键并发盘后/盘中复盘**：同时拉齐体制+主线池+异动+哨兵）
- `python chilam_agent.py workflow --type stock_deep_dive --symbol 002242 --format md`（**一键并发个股深研**：档案+异动+新闻公告+基本面估值）
- `python chilam_agent.py workflow --type pool_audit --pool rps --format md`（**一键策略池反幸存者偏差审计**）
- `python chilam_agent.py portrait --format md`（**市场形象与6轴风格基因**：价值/成长/红利/动量/反转/抱团量化因子、拥挤与盲区、20只行业ETF申赎、龙虎榜推手、语境松动/破冰锚定标的，支持 `--watchlist 600519,300750` 反身性体检）
- `python chilam_agent.py regime --format md`（今日市场体制与四维接力温度）
- `python chilam_agent.py pools --limit 15 --format md`（题材归因、连板天梯与 6 大战法池）
- `python chilam_agent.py abnormal --symbol 300703 --format md`（异动红线精确推演）
- `python chilam_agent.py dossier --symbol 002242 --format md`（个股全息研报包）
- `python chilam_agent.py backtest --pool rps --up-min 45 --horizons 1,3,5 --format md`（分体制事件研究回测）
- `python chilam_agent.py radar --format md`（**机构雷达**：四大股指期货主力贴水/年化贴水、宽基 ETF 量比申赎、极端流动性压力与指数调仓窗口）
- `python chilam_agent.py convertible --sort amount --limit 15 --format md`（**可转债投机台**：成交额/涨幅/双低/量比/深水排序 + ST风险标记 + 10 日涨幅榜前二隔夜/日内/触价统计）
- `python chilam_agent.py watch --watchlist 300703,002242 --rule "300703:above=19.5,below=17.2"`（半实时盘中看盘哨兵；加 `--loop 300 --exit-on-alert` 可后台零 Token 盯盘，仅触警时退出唤醒你！）
- `python chilam_agent.py news --mode digest --hours 24 --format md`（**24小时重要宏观与盘后催化摘要**；也支持 `--query "半导体"` 或 `--symbol 002242`）
- `python chilam_agent.py fundamental --symbol 002242 --format md`（近8季财报三表/现金流 + 业绩预告 + 3年PE分位带 + 宏观ERP与行业拥挤度）
- `python chilam_agent.py lint --text "你的研报草稿"`（反幻觉与纪律质检）

> 若你是 OpenAI / DeepSeek Function-Calling Harness，也可以直接拉取 `{base}/api/agent/v1/tools.json`（取 `openai_tools` 字段），并把所有工具调用 POST 到 `{base}/api/agent/v1/call/{{tool_name}}`。

### 通道 C（零配置兜底）：如果你只有“联网读取网页 URL”能力（无 MCP 也无终端）
**无需任何配置**，你已经“接入”成功！直接读取以下为 Agent 定制的**纯 Markdown 结构化端点**即可（如有 API Key 可拼 `?api_key=<KEY>`）：
- 市场形象、6轴风格基因、量化多空因子、拥挤盲区与语境锚定标的：`{base}/api/agent/v1/portrait.md`（可选 `?watchlist=600519.SH,300750.SZ` 做自选反身性体检）
- 今日市场体制、四维接力温度、主线与异动总览：`{base}/api/agent/v1/brief.md`
- 历史某日防未来函数简报：`{base}/api/agent/v1/brief.md?date=20261125`
- 股指期货贴水、宽基ETF与机构流动性雷达：`{base}/api/agent/v1/radar.md`
- 可转债投机台、活跃榜与 10 日前二统计：`{base}/api/agent/v1/convertible.md`（支持 `?sort=amount|pct_chg|double_low|dip&min_amount=0.3&limit=15`）
- 单股全息研报包：`{base}/api/agent/v1/stock/{{代码或名称}}.md`（例：`{base}/api/agent/v1/stock/300703.md`）
- 个股异动红线与 5 日滚动表：`{base}/api/agent/v1/abnormal/{{代码或名称}}.md`（可选 `?index_chg=0&daily_chg=10`）
- 战法池分体制回测：`{base}/api/agent/v1/backtest.md?pool=rps&up_min=45&horizons=1,3,5`
- 半实时盘中看盘哨兵：`{base}/api/agent/v1/watch.md?watchlist=300703,002242&rules=300703:above=19.5,below=17.2`
- 实时快讯、公告与盘面联动：`{base}/api/agent/v1/news.md`（支持 `?q=半导体` 或 `?symbol=002242`）
- 基本面财报、PE分位带与宏观估值：`{base}/api/agent/v1/fundamental/{{代码或名称}}.md`（例：`{base}/api/agent/v1/fundamental/002242.md`）

---

## 第二步：必须遵守的投研纪律（请记住并在后续对话中始终执行）
0. **【最高优先级铁律】时间诚实，严禁跨日张冠李戴**：每次拿到返回体后，**必须先检查 `meta.freshness_verdict`、`meta.trade_date`、`meta.clock_time` 和 `meta.agent_warning`**。只要 `freshness_verdict == "stale_archive"` 或存在 `agent_warning`，回答用户“今天/当前/最新”问题时，**必须在第一句话如实告知“当前站内数据仅更新至 YYYY-MM-DD（非今日盘面）”**，绝对禁止把历史归档日的数据说成“今天市场在炒什么”，也禁止把不同日期的模块数字拼成同一天的盘面！
1. **先定体制再谈个股**：每次复盘或研讨个股前，先读市场体制与四维接力温度。
2. **禁止心算异动红线**：凡涉及 10 日 100% / 30 日 200% / 3 日偏离阈值，必须调用本站异动接口，绝不自己估算。
3. **严格防未来函数与诚实口径**：`null` 代表缺失而非 `0`；汇报回测时必须同时列出**样本数、覆盖率、交易成本和 `worst_5` 最差亏损案例**。
4. **快讯 ↔ 行情联动验证**：用户问“为什么涨/跌”或关注突发消息时，主动调用 `get_news_and_catalysts`（查快讯+7日新闻+官方公告+零幻觉盘面接地），验证消息面与资金面是否共振，绝不脱离盘面空谈利好。
5. **基本面与估值核验**：面对基本面/价值/成长研究问题，主动调用 `get_fundamental_valuation` 核对**近 8 季营收/扣非/ROE/经营现金流/净现比、业绩预告、历史 PE 分位带、交易所公告与宏观 ERP**；对站内未收录的财报附注如实说明需核对财报原文，严禁编造财务数字。
6. **反幻觉输出规范**：禁止使用“主力洗盘、必然弱转强、建议买入、目标价”等表述；每份个股/策略结论必须写明**数据日期、触发确认条件、失效/反证条件、流动性或异动风险边界**。

---

## 第三步：完成接入后的汇报方式（面向小白用户）
1. 用**一句大白话**告诉用户已经接通（不要把 JSON、端口或报错堆栈甩给用户）。
2. 汇报你实测读到的**最新数据日期**和**当前市场体制/接力温度**，证明链路是活的。
3. 直接开始完成用户在消息里交代的第一个任务（如果用户没指定，就直接给一份简洁的「今日盘面复盘摘要」并列出 3 个他接下来可以直接问你的示范问题）。
"""


# ==================== 2. /agent/client.py (Zero-Dependency Single-File Client) ====================

def render_standalone_client_py(base_url: str) -> str:
    base = base_url.rstrip("/")
    return f'''#!/usr/bin/env python3
"""Zero-dependency single-file CLI client for Chilam Club Agent Hub.

Uses ONLY Python 3 standard library (urllib + json + argparse). No pip install required.
Auto-configured for: {base}
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

DEFAULT_BASE_URL = {base!r}


def _http_json(method: str, path: str, payload=None, *, base_url: str, api_key: str) -> dict:
    url = base_url.rstrip("/") + path
    headers = {{"Accept": "application/json", "User-Agent": "chilam-agent-client/0.1"}}
    data = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    if api_key:
        headers["Authorization"] = f"Bearer {{api_key}}"
    req = Request(url, data=data, headers=headers, method=method)
    try:
        with urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise SystemExit(f"HTTP {{exc.code}} error from {{url}}: {{body}}")
    except URLError as exc:
        raise SystemExit(f"Cannot reach {{url}}: {{exc.reason}}")


def main(argv=None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    p = argparse.ArgumentParser(description="Chilam Club Agent Client (Zero-Dependency)")
    p.add_argument("--base-url", default=os.environ.get("CHILAM_BASE_URL", DEFAULT_BASE_URL))
    p.add_argument("--api-key", default=os.environ.get("CHILAM_AGENT_API_KEY", ""))
    p.add_argument("--format", choices=("json", "md"), default="json", help="Output format: json (default) or compact md")

    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--base-url", default=argparse.SUPPRESS)
    common.add_argument("--api-key", default=argparse.SUPPRESS)
    common.add_argument("--format", choices=("json", "md"), default=argparse.SUPPRESS)

    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("ping", parents=[common], help="Verify connection and list available tools")

    p_reg = sub.add_parser("regime", parents=[common], help="Market regime & 4-dim relay temperature")
    p_reg.add_argument("--date", default=None)
    p_reg.add_argument("--no-capital", action="store_true")

    p_pool = sub.add_parser("pools", parents=[common], help="THS theme attribution, ladder & strategy pools")
    p_pool.add_argument("--date", default=None)
    p_pool.add_argument("--pool", default=None)
    p_pool.add_argument("--theme", default=None)
    p_pool.add_argument("--limit", type=int, default=15)

    p_abn = sub.add_parser("abnormal", parents=[common], help="Exact A-share abnormal fluctuation boundary")
    p_abn.add_argument("--symbol", default=None)
    p_abn.add_argument("--asof", default=None)
    p_abn.add_argument("--index-chg", type=float, default=0.0)
    p_abn.add_argument("--daily-chg", type=float, default=None)
    p_abn.add_argument("--no-candidates", action="store_true")

    p_dos = sub.add_parser("dossier", parents=[common], help="Compact holographic stock dossier")
    p_dos.add_argument("--symbol", required=True)
    p_dos.add_argument("--live", action="store_true")
    p_dos.add_argument("--news", action="store_true")
    p_dos.add_argument("--lhb", action="store_true")

    p_bt = sub.add_parser("backtest", parents=[common], help="Point-in-Time regime-conditioned event study")
    p_bt.add_argument("--pool", default="rps")
    p_bt.add_argument("--horizons", default="1,3,5")
    p_bt.add_argument("--start", default=None)
    p_bt.add_argument("--end", default=None)
    p_bt.add_argument("--up-min", type=float, default=None)
    p_bt.add_argument("--up-max", type=float, default=None)
    p_bt.add_argument("--lu-min", type=int, default=None)
    p_bt.add_argument("--lu-max", type=int, default=None)
    p_bt.add_argument("--max-rank", type=int, default=None)
    p_bt.add_argument("--cost-bps", type=float, default=25.0)

    p_meth = sub.add_parser("methodology", parents=[common], help="Search 181 methodology, playbooks & site metrics glossary")
    p_meth.add_argument("--query", default=None)
    p_meth.add_argument("--style", default=None)
    p_meth.add_argument("--limit", type=int, default=5)

    p_lint = sub.add_parser("lint", parents=[common], help="Anti-hallucination discipline check on a draft")
    p_lint.add_argument("--text", required=True)

    p_watch = sub.add_parser("watch", parents=[common], help="Semi-realtime intraday sentinel (supports zero-token --loop)")
    p_watch.add_argument("--watchlist", default="", help="Comma-separated codes/names, e.g. 300703,002242")
    p_watch.add_argument("--rule", action="append", default=[], help="Repeatable rule: '300703:above=19.5,below=17.2'")
    p_watch.add_argument("--session-id", default="cli-watch")
    p_watch.add_argument("--temp-delta", type=float, default=10.0)
    p_watch.add_argument("--broken-rate", type=float, default=30.0)
    p_watch.add_argument("--abnormal-room", type=float, default=2.0)
    p_watch.add_argument("--no-live", action="store_true")
    p_watch.add_argument("--only-if-alert", action="store_true")
    p_watch.add_argument("--loop", type=int, default=0, help="Poll interval in seconds (e.g. 300 for 5-min watch)")
    p_watch.add_argument("--exit-on-alert", action="store_true", help="Exit immediately when should_wake_agent is true")

    p_news = sub.add_parser("news", parents=[common], help="Live fast news, 24h digest, 7d archive, official notices & catalyst grounding")
    p_news.add_argument("--query", default=None)
    p_news.add_argument("--symbol", default=None)
    p_news.add_argument("--mode", choices=("auto", "digest"), default="auto", help="'digest' returns top 24h macro/postmarket catalysts")
    p_news.add_argument("--hours", type=int, default=24, help="Lookback window in hours for digest mode (default 24)")
    p_news.add_argument("--no-ground", action="store_true")
    p_news.add_argument("--limit", type=int, default=15)

    p_fund = sub.add_parser("fundamental", parents=[common], help="Tushare quarterly financials, PE band, notices & macro ERP")
    p_fund.add_argument("--symbol", default=None)
    p_fund.add_argument("--pe-years", type=int, default=3)
    p_fund.add_argument("--no-macro", action="store_true")
    p_fund.add_argument("--gurus", action="store_true")

    p_wf = sub.add_parser("workflow", parents=[common], help="One-shot parallel research workflow (daily_review / stock_deep_dive / pool_audit)")
    p_wf.add_argument("--type", dest="wf_type", choices=("daily_review", "stock_deep_dive", "pool_audit"), default="daily_review")
    p_wf.add_argument("--symbol", default=None)
    p_wf.add_argument("--pool", default="rps")
    p_wf.add_argument("--watchlist", default="")

    p_rad = sub.add_parser("radar", parents=[common], help="Institution radar: index futures basis, broad ETF flows & liquidity stress")
    p_rad.add_argument("--rebalance", action="store_true")
    p_rad.add_argument("--index", default="000300.SH")

    p_por = sub.add_parser("portrait", parents=[common], help="Market portrait: 6-axis style genome, quant factors, crowding/blindspots, LHB actors & contextual anchors")
    p_por.add_argument("--watchlist", default="", help="Comma-separated symbols for reflexivity crowding exposure audit")
    p_por.add_argument("--series", action="store_true", help="Include 60-day style series and 25-day LHB series")

    p_cb = sub.add_parser("convertible", parents=[common], help="Convertible bond hub: active ranking, double-low, dip & 10-day top2 stats")
    p_cb.add_argument("--sort", dest="sort_by", choices=("amount", "pct_chg", "double_low", "amount_ratio", "dip"), default="amount")
    p_cb.add_argument("--class", dest="bond_class", choices=("A", "B", "C", "N"), default=None)
    p_cb.add_argument("--min-amount", type=float, default=0.0)
    p_cb.add_argument("--max-dl", type=float, default=None)
    p_cb.add_argument("--symbol", default=None)
    p_cb.add_argument("--no-patterns", action="store_true")
    p_cb.add_argument("--limit", type=int, default=15)

    ns = p.parse_args(argv)
    base, key = ns.base_url.strip(), ns.api_key.strip()

    if ns.cmd == "ping":
        out = _http_json("GET", "/.well-known/mcp.json", base_url=base, api_key=key)
    elif ns.cmd == "regime":
        out = _http_json("POST", "/api/agent/v1/call/get_market_regime",
                         {{"trade_date": ns.date, "include_capital": not ns.no_capital}}, base_url=base, api_key=key)
    elif ns.cmd == "pools":
        out = _http_json("POST", "/api/agent/v1/call/get_theme_and_pools",
                         {{"trade_date": ns.date, "pool": ns.pool, "theme": ns.theme, "limit": ns.limit}}, base_url=base, api_key=key)
    elif ns.cmd == "abnormal":
        out = _http_json("POST", "/api/agent/v1/call/calc_abnormal_boundary",
                         {{"symbol": ns.symbol, "asof": ns.asof, "assume_index_chg": ns.index_chg,
                           "assume_daily_chg": ns.daily_chg, "include_candidates": not ns.no_candidates}}, base_url=base, api_key=key)
    elif ns.cmd == "dossier":
        out = _http_json("POST", "/api/agent/v1/call/get_stock_dossier",
                         {{"symbol": ns.symbol, "include_live": ns.live, "include_news": ns.news, "include_lhb": ns.lhb}},
                         base_url=base, api_key=key)
    elif ns.cmd == "backtest":
        hs = [int(x.strip()) for x in ns.horizons.split(",") if x.strip().isdigit()] or [1, 3, 5]
        out = _http_json("POST", "/api/agent/v1/call/run_pool_event_study",
                         {{"pool": ns.pool, "horizon_days": hs, "start_date": ns.start, "end_date": ns.end,
                           "up_ratio_min": ns.up_min, "up_ratio_max": ns.up_max, "limit_up_min": ns.lu_min,
                           "limit_up_max": ns.lu_max, "max_rank": ns.max_rank, "cost_bps": ns.cost_bps}},
                         base_url=base, api_key=key)
    elif ns.cmd == "methodology":
        out = _http_json("POST", "/api/agent/v1/call/get_methodology_and_lint",
                         {{"action": "search", "query": ns.query, "style": ns.style, "limit": ns.limit}},
                         base_url=base, api_key=key)
    elif ns.cmd == "lint":
        out = _http_json("POST", "/api/agent/v1/call/get_methodology_and_lint",
                         {{"action": "lint", "draft_text": ns.text}}, base_url=base, api_key=key)
    elif ns.cmd == "watch":
        wl = [x.strip() for x in ns.watchlist.split(",") if x.strip()]
        payload = {{
            "watchlist": wl,
            "rules": ns.rule,
            "session_id": ns.session_id,
            "temp_delta_threshold": ns.temp_delta,
            "broken_rate_threshold": ns.broken_rate,
            "abnormal_room_pct": ns.abnormal_room,
            "fetch_live_watchlist": not ns.no_live,
            "only_if_alert": ns.only_if_alert or ns.loop > 0,
        }}
        if ns.loop <= 0:
            out = _http_json("POST", "/api/agent/v1/call/get_intraday_watch", payload, base_url=base, api_key=key)
        else:
            while True:
                out = _http_json("POST", "/api/agent/v1/call/get_intraday_watch", payload, base_url=base, api_key=key)
                data = out.get("data") or {{}}
                if data.get("should_wake_agent"):
                    print(json.dumps(out, ensure_ascii=False, indent=2), flush=True)
                    if ns.exit_on_alert:
                        return 0
                else:
                    print(f"[watch] {{data.get('heartbeat') or '静默正常'}}", file=sys.stderr, flush=True)
                time.sleep(max(ns.loop, 15))
    elif ns.cmd == "news":
        out = _http_json("POST", "/api/agent/v1/call/get_news_and_catalysts",
                         {{"query": ns.query, "symbol": ns.symbol, "mode": ns.mode, "hours": ns.hours,
                           "auto_ground": not ns.no_ground, "limit": ns.limit}},
                         base_url=base, api_key=key)
    elif ns.cmd == "fundamental":
        out = _http_json("POST", "/api/agent/v1/call/get_fundamental_valuation",
                         {{"symbol": ns.symbol, "pe_years": ns.pe_years, "include_macro": not ns.no_macro, "include_gurus": ns.gurus}},
                         base_url=base, api_key=key)
    elif ns.cmd == "workflow":
        wl = [x.strip() for x in ns.watchlist.split(",") if x.strip()]
        out = _http_json("POST", "/api/agent/v1/call/run_research_workflow",
                         {{"workflow": ns.wf_type, "symbol": ns.symbol, "pool": ns.pool, "watchlist": wl}},
                         base_url=base, api_key=key)
    elif ns.cmd == "radar":
        out = _http_json("POST", "/api/agent/v1/call/get_institution_radar",
                         {{"include_rebalance": ns.rebalance, "rebalance_index": ns.index}},
                         base_url=base, api_key=key)
    elif ns.cmd == "portrait":
        wl = [x.strip() for x in ns.watchlist.split(",") if x.strip()]
        out = _http_json("POST", "/api/agent/v1/call/get_market_portrait",
                         {{"watchlist": wl, "include_series": ns.series}},
                         base_url=base, api_key=key)
    elif ns.cmd == "convertible":
        out = _http_json("POST", "/api/agent/v1/call/get_convertible_bonds",
                         {{"sort_by": ns.sort_by, "bond_class": ns.bond_class, "min_amount_yi": ns.min_amount,
                           "max_double_low": ns.max_dl, "symbol": ns.symbol,
                           "include_patterns": not ns.no_patterns, "limit": ns.limit}},
                         base_url=base, api_key=key)
    else:
        return 2

    if ns.format == "md":
        print(_render_md(ns.cmd, out))
    else:
        print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0


def _render_md(cmd: str, payload: dict) -> str:
    """Compact Markdown renderer so Agents don't need to write ad-hoc Python JSON parsers."""
    meta = payload.get("meta") if isinstance(payload, dict) else None
    data = payload.get("data") if isinstance(payload, dict) and "data" in payload else payload
    lines = [f"### Chilam Club `{{cmd}}`"]
    if isinstance(meta, dict):
        lines.append(
            f"- **trade_date**: `{{meta.get('trade_date')}}` | **asof**: `{{meta.get('asof')}}` | "
            f"**freshness**: `{{meta.get('freshness_verdict')}}` | **quality**: `{{meta.get('data_quality')}}`"
        )
        if meta.get("agent_warning"):
            lines.append(f"> {{meta['agent_warning']}}")

    def _emit(obj, depth=0):
        indent = "  " * depth
        if isinstance(obj, dict):
            for k, v in obj.items():
                if v is None or v == [] or v == {{}}:
                    continue
                if isinstance(v, (str, int, float, bool)):
                    lines.append(f"{{indent}}- **{{k}}**: {{v}}")
                elif isinstance(v, list):
                    if all(isinstance(x, (str, int, float, bool)) for x in v):
                        lines.append(f"{{indent}}- **{{k}}**: {{', '.join(str(x) for x in v[:20])}}")
                    else:
                        cap = 25 if k in ("items", "bonds", "hot_deviations", "tomorrow_watch", "today_watch", "limit_themes", "futures") else 12
                        lines.append(f"{{indent}}- **{{k}}** ({{len(v)}}项，展示前{{min(len(v), cap)}}项):")
                        for item in v[:cap]:
                            if isinstance(item, dict):
                                flat = " | ".join(
                                    f"{{ik}}={{iv}}"
                                    for ik, iv in list(item.items())[:10]
                                    if iv not in (None, "", [], {{}})
                                )
                                lines.append(f"{{indent}}  - {{flat}}")
                            else:
                                lines.append(f"{{indent}}  - {{item}}")
                elif isinstance(v, dict) and depth < 4:
                    lines.append(f"{{indent}}- **{{k}}**:")
                    _emit(v, depth + 1)
                else:
                    lines.append(f"{{indent}}- **{{k}}**: {{json.dumps(v, ensure_ascii=False)[:400]}}")
        elif isinstance(obj, list):
            for item in obj[:20]:
                lines.append(f"{{indent}}- {{json.dumps(item, ensure_ascii=False)[:400]}}")
        else:
            lines.append(f"{{indent}}{{obj}}")

    _emit(data)
    return "\\n".join(lines)


if __name__ == "__main__":
    raise SystemExit(main())
'''


# ==================== 3. Compact Markdown Endpoints (Tier C: Web-Browsing Agents) ====================

def _fmt_val(val: Any, suffix: str = "") -> str:
    if val is None or val == "":
        return "缺失(null)"
    return f"{val}{suffix}"


def render_brief_md(trade_date: str | None = None) -> str:
    reg = agent_core.get_market_regime(trade_date=trade_date, include_capital=True)
    tp = agent_core.get_theme_and_pools(trade_date=trade_date, limit=8)
    rm = reg.get("meta") or {}
    rd = reg.get("data") or {}
    td_data = tp.get("data") or {}

    lines = [
        f"# Chilam Club 复盘简报（数据日：{rm.get('trade_date') or '最新'}）",
        f"- 当前时钟：`{rm.get('clock_time')}` | 数据截止：`{rm.get('asof')}` | 新鲜度裁决：`{rm.get('freshness_verdict')}`（落后交易日：`{rm.get('lag_trading_days')}`）",
    ]
    if rm.get("agent_warning"):
        lines.extend(["", f"> **{rm['agent_warning']}**"])
    lines.extend(["", "## 1. 市场体制与四维接力温度"])

    if rd.get("mode") == "historical_point_in_time":
        b = rd.get("breadth") or {}
        lad = rd.get("ladder") or {}
        lines.append(f"- 体制档位：**{rd.get('regime_label')}**")
        lines.append(
            f"- 涨跌广度：涨 {_fmt_val(b.get('up'))} / 跌 {_fmt_val(b.get('down'))} "
            f"（上涨占比 {_fmt_val(b.get('up_ratio_pct'), '%')}），涨停 {_fmt_val(b.get('limit_up'))} / 跌停 {_fmt_val(b.get('limit_down'))}"
        )
        lines.append(f"- 连板归档：最高 {_fmt_val(lad.get('max_height'), '板')}（归档涨停 {_fmt_val(lad.get('limit_up_archived'))} 只）")
    else:
        th = rd.get("thermometer") or {}
        rt = rd.get("relay_temperature") or {}
        pr = rd.get("plain_read") or {}
        if pr.get("headline"):
            lines.append(f"- 盘面直读：{pr['headline']}")
        lines.append(
            f"- 广度与量能：涨 {_fmt_val(th.get('up'))} / 跌 {_fmt_val(th.get('down'))} "
            f"（上涨占比 {_fmt_val(th.get('up_ratio_pct'), '%')}），涨停 {_fmt_val(th.get('limit_up'))} / 跌停 {_fmt_val(th.get('limit_down'))}，"
            f"成交额 {_fmt_val(th.get('amount_yi'), '亿')}（20日量比 {_fmt_val(th.get('vol_ratio_20d'), 'x')}）"
        )
        if rt:
            lines.append(f"- 四维接力温度：**{_fmt_val(rt.get('score'), '℃')} · {rt.get('label') or ''}** — {rt.get('summary') or ''}")
        mp = rd.get("mainline_persistence") or {}
        if mp.get("overlap_count") is not None:
            lines.append(f"- 主线延续度：Top10 概念与上日重合 `{mp['overlap_count']}/{mp.get('overlap_denominator', 10)}`")

    iht = td_data.get("intraday_hot_themes")
    if isinstance(iht, dict) and iht.get("hot_industries"):
        lines.extend(["", f"## 2. 盘中实时领涨方向（{iht.get('quote_time') or iht.get('data_date')}）"])
        lines.append("| 行业方向 | 实时涨停 | 炸板 | 上涨占比 | 中位涨幅 | 领涨样本 |")
        lines.append("| :--- | :---: | :---: | :---: | :---: | :--- |")
        for row in iht["hot_industries"][:8]:
            ldrs = ", ".join(f"{x['name']}({x['boards']}板)" for x in (row.get("leaders") or [])[:3]) or "—"
            lines.append(
                f"| {row['industry']} | {row['limit_up_count']} | {row['broken_count']} | "
                f"{_fmt_val(row.get('up_ratio_pct'), '%')} | {_fmt_val(row.get('median_pct'), '%')} | {ldrs} |"
            )

    lines.extend(["", f"## {'3' if iht else '2'}. 收盘涨停主线（归档日 {td_data.get('eod_archive_date') or rm.get('trade_date')} · 同花顺归因 Top 8）"])
    themes = td_data.get("limit_themes") or []
    if themes:
        lines.append("| 题材 | 涨停家数 | 最高身位 | 领涨样本 |")
        lines.append("| :--- | :---: | :---: | :--- |")
        for g in themes[:8]:
            ldr = g.get("leader") or {}
            lines.append(f"| {g.get('theme')} | {g.get('count')} | {g.get('max_height')}板 | {ldr.get('name')} ({ldr.get('code')}, {ldr.get('limit_times')}板) |")
    else:
        lines.append("- 暂无题材归因数据")

    lines.extend(["", "## 3. 晚间战法池数量概况"])
    for pkey, pval in (td_data.get("strategy_pools") or {}).items():
        if pkey in agent_core.STANDARD_POOL_KEYS:
            sample = ", ".join(f"{it.get('name')}({it.get('code')})" for it in (pval.get("items") or [])[:4])
            lines.append(f"- `{pkey}`（共 {pval.get('total_count')} 只）：{sample or '无'}")

    lines.extend(["", "## 口径说明与免责声明"])
    for c in (rm.get("caveats") or []):
        lines.append(f"- {c}")
    lines.append(f"- {agent_core.DISCLAIMER}")
    return "\n".join(lines) + "\n"


def render_stock_md(symbol: str, include_news: bool = False) -> str:
    res = agent_core.get_stock_dossier(symbol=symbol, include_live=False, include_news=include_news, include_lhb=False)
    m = res.get("meta") or {}
    d = res.get("data") or {}
    if not d.get("found"):
        return f"# 未找到标的：{symbol}\n\n请核对 6 位 A 股代码或中文全称。\n"

    q = d.get("quote") or {}
    hits = d.get("current_hits") or {}
    trail = d.get("archive_trail") or {}
    abn = d.get("abnormal_boundary") or {}

    def _fmt_tag(x: Any) -> str:
        if isinstance(x, dict):
            return str(x.get("text") or x.get("label") or x.get("name") or x)
        return str(x)

    ls = q.get("live_snapshot") or {}
    lines = [
        f"# {d.get('name')} ({d.get('code')}) — 全息研报包",
        f"- 当前时钟：`{m.get('clock_time')}` | 主数据日期：`{m.get('trade_date')}` | 新鲜度：`{m.get('freshness_verdict')}` | 所属行业：`{d.get('industry') or '未知'}`",
    ]
    if ls.get("today_action_summary"):
        lines.append(f"- **当日实时行情**：{ls['today_action_summary']}")
    lines.append(
        f"- 上一收盘归档：`{_fmt_val(q.get('local_close'))}`（归档日 `{q.get('local_archive_date')}`，涨跌幅 `{_fmt_val(q.get('local_pct_chg'), '%')}`）"
    )
    if m.get("agent_warning"):
        lines.extend(["", f"> **{m['agent_warning']}**"])
    lines.extend([
        "",
        f"## 1. 站内收盘归档标签与战法池（归档日：{hits.get('archive_date') or q.get('local_archive_date')}）",
        f"- 时效边界：{hits.get('time_boundary_note') or ''}",
        f"- 标签：{', '.join(_fmt_tag(x) for x in (hits.get('badges') or [])) or '无'}",
        f"- 题材：{', '.join(_fmt_tag(x) for x in (hits.get('themes') or [])) or '无'}",
        f"- 晚间战法池：{', '.join(p.get('pool', '') for p in (hits.get('evening_pools') or [])) or '无'}",
        "",
        "## 2. 历史归档轨迹（防未来函数事实）",
        f"- 历史涨停归档次数：`{trail.get('limit_up_archive_count', 0)}` 次（历史最高 `{trail.get('max_archived_boards', 0)}` 板）",
        f"- 历史 RPS/突破入选次数：`{trail.get('scorecard_pick_count', 0)}` 次",
    ])
    if trail.get("recent_limit_ups"):
        rec = "; ".join(f"{x['date']}({x['limit_times']}板,{x['first_time']})" for x in trail["recent_limit_ups"][:6])
        lines.append(f"- 近期涨停记录：{rec}")

    if abn.get("next_serious_summary"):
        ns = abn["next_serious_summary"]
        ls = abn.get("latest_state") or {}
        lines.extend([
            "",
            "## 3. 交易所异动红线预警",
            f"- 当前偏离：3日 `{_fmt_val(ls.get('dev_3d'), '%')}` | 10日 `{_fmt_val(ls.get('dev_10d'), '%')}` | 30日 `{_fmt_val(ls.get('dev_30d'), '%')}` | 近10日同向普通异动 `{_fmt_val(ls.get('ordinary_count_10d'))}` 次",
            f"- 明日最近严重异动红线：**{ns.get('rule')}规则 → {ns.get('trigger_price')} 元（{_fmt_val(ns.get('trigger_pct'), '%')}）**（涨停板内可触：`{ns.get('within_next_limit')}`）",
        ])

    if d.get("linked_convertible_bonds"):
        lines.extend(["", "## 4. 关联可转债"])
        for b in d["linked_convertible_bonds"]:
            lines.append(f"- {b.get('bond_name')} ({b.get('bond_code')})：价格 {b.get('price')}，溢价率 {b.get('premium_pct')}%，双低 {b.get('double_low')}")

    lines.extend(["", f"> {agent_core.DISCLAIMER}"])
    return "\n".join(lines) + "\n"


def render_abnormal_md(symbol: str, asof: str | None = None, index_chg: float = 0.0, daily_chg: float | None = None) -> str:
    res = agent_core.calc_abnormal_boundary(
        symbol=symbol,
        asof=asof,
        assume_index_chg=index_chg,
        assume_daily_chg=daily_chg,
        include_candidates=True,
    )
    m = res.get("meta") or {}
    d = res.get("data") or {}
    lines = [
        f"# {d.get('name') or symbol} ({d.get('symbol') or symbol}) — 异动红线推演",
        f"- 截止日期：`{m.get('asof')}` | 基准指数假设涨跌：`{index_chg:+.2f}%`",
    ]
    if not d.get("computed"):
        lines.append(f"- 状态：未能完成逐日精确推演（原因：`{d.get('calc_error') or '本地缺少31个连续交易日归档'}`）")
    else:
        ls = d["latest_state"]
        lines.append(f"- 当前收盘：`{ls['close']}` | 3日偏离 `{ls['dev_3d']}%` | 10日偏离 `{ls['dev_10d']}%` | 30日偏离 `{ls['dev_30d']}%` | 10日普通异动 `{ls['ordinary_count_10d']}` 次")
        lines.extend(["", f"## 次日（{d['next_trading_date']}）触发边界", "| 规则 | 阈值 | 触发价 | 需涨跌幅 | 严重异动 | 涨跌停内 |", "| :--- | :---: | :---: | :---: | :---: | :---: |"])
        for b in d["next_boundaries"]:
            lines.append(f"| {b['rule']} | {b['threshold_pct']}% | **{b['trigger_price']}** | {b['trigger_pct']:+.2f}% | {'是' if b['is_serious'] else '否'} | {'是' if b['within_next_limit'] else '否'} |")
        if d.get("hypothetical_path"):
            lines.extend(["", f"## 假设连续日涨跌 {daily_chg:+.2f}% 路径推演"])
            for step in d["hypothetical_path"]:
                rs = "；".join(step["serious_reasons"]) if step["serious_reasons"] else "未触发严重异动"
                lines.append(f"- {step['date']}：收盘 {step['close']}（10日偏离 {step['ten']:.2f}%，30日 {step['thirty']:.2f}%）→ **{rs}**")

    lines.extend(["", f"> {agent_core.DISCLAIMER}"])
    return "\n".join(lines) + "\n"


def render_backtest_md(args: dict[str, Any]) -> str:
    res = agent_core.dispatch_tool("run_pool_event_study", args)
    m = res.get("meta") or {}
    d = res.get("data") or {}
    if d.get("error"):
        return f"# 事件研究参数错误\n\n{d['error']}\n\n支持池：`{', '.join(d.get('supported_pools') or [])}`\n"

    spec = d["study_spec"]
    aud = d["sample_audit"]
    lines = [
        f"# 策略池事件研究报告：`{spec['pool']}`",
        f"- 来源：`{spec['source']}` | 区间：`{aud.get('date_span')}` | 信号天数：`{aud['signal_days']}` | 匹配信号：`{aud['matched_signals']}`（体制过滤剔除 `{aud['excluded_by_regime_filter']}`）| 扣费假设：`{spec['cost_bps']} bps`",
        "",
        "## 1. 各持有期扣费后统计",
        "| 持有期 | 有效样本 | 覆盖率 | 胜率 | 净均值 | 净中位数 | 盈亏比 | 最大单笔亏损 |",
        "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
    ]
    for hk, hv in (d.get("horizons") or {}).items():
        lines.append(
            f"| {hk} | {hv['priced_samples']} | {hv['coverage_pct']}% | {_fmt_val(hv['win_rate_pct'], '%')} | "
            f"{_fmt_val(hv['net_mean_ret_pct'], '%')} | {_fmt_val(hv['net_median_ret_pct'], '%')} | "
            f"{_fmt_val(hv['payoff_ratio'])} | {_fmt_val(hv['max_loss_pct'], '%')} |"
        )

    first_h = next(iter((d.get("horizons") or {}).values()), {})
    if first_h.get("by_regime_bucket"):
        lines.extend(["", f"## 2. 按 T 日市场情绪分档拆解（{d['anti_bias_cases']['primary_horizon']}）", "| 市场环境档位 | 样本数 | 胜率 | 净均值 | 净中位数 |", "| :--- | :---: | :---: | :---: | :---: |"])
        for bname, bv in first_h["by_regime_bucket"].items():
            lines.append(f"| {bname} | {bv['count']} | {bv['win_rate_pct']}% | {bv['mean_net_ret_pct']:+.2f}% | {bv['median_net_ret_pct']:+.2f}% |")

    worst = (d.get("anti_bias_cases") or {}).get("worst_5") or []
    if worst:
        lines.extend(["", "## 3. 反幸存者偏差：最差 5 笔亏损案例"])
        for w in worst:
            lines.append(f"- `{w['signal_date']} → {w['exit_date']}` {w['name']} ({w['ts_code']})：净收益 **{w['net_ret_pct']:+.2f}%**（当日市场上涨占比 {w['up_ratio_pct']}%）")

    lines.extend(["", "## 口径警告"])
    for c in (m.get("caveats") or []):
        lines.append(f"- {c}")
    return "\n".join(lines) + "\n"


def render_watch_md(args: dict[str, Any]) -> str:
    res = agent_core.dispatch_tool("get_intraday_watch", args)
    m = res.get("meta") or {}
    d = res.get("data") or {}
    st = d.get("status") or {}
    pulse = d.get("pulse") or {}
    alerts = d.get("alerts") or []
    wl = d.get("watchlist_board") or []

    wake_badge = "🚨 触发告警（需要汇报）" if d.get("should_wake_agent") else "✅ 静默正常（无触发）"
    lines = [
        f"# Chilam Club 盘中看盘哨兵 — {wake_badge}",
        f"- 北京时间：`{st.get('beijing_time')}` | 阶段：`{st.get('phase')}` | 建议窗口：`{st.get('recommended_anchor')}`",
        f"- 全市场快照：`{st.get('snapshot_source')}` | 快照时刻：`{_fmt_val(st.get('snapshot_time'))}` | 过期标记：`{st.get('is_stale')}`",
        "",
    ]
    if m.get("agent_warning"):
        lines.extend([f"> **{m['agent_warning']}**", ""])

    if alerts:
        lines.append(f"## 1. 盘中异动告警（共 {len(alerts)} 条）")
        for a in alerts:
            sev = "🔴" if a.get("severity") == "high" else "🟠"
            lines.append(f"- {sev} **{a.get('title')}**：{a.get('detail')}")
        lines.append("")
    else:
        lines.append("## 1. 盘中异动告警\n- 当前无触发项，保持观察即可。\n")

    if pulse:
        rt = pulse.get("relay_temperature") or {}
        lines.append("## 2. 当前盘面脉冲")
        lines.append(
            f"- 广度：涨 {_fmt_val(pulse.get('up'))} / 跌 {_fmt_val(pulse.get('down'))}（占比 {_fmt_val(pulse.get('up_ratio_pct'), '%')}） | "
            f"涨停 {_fmt_val(pulse.get('limit_up'))} / 炸板 {_fmt_val(pulse.get('broken_count'))}（炸板率 {_fmt_val(pulse.get('broken_rate_pct'), '%')}） / 跌停 {_fmt_val(pulse.get('limit_down'))}"
        )
        if rt:
            lines.append(f"- 四维接力温度：**{_fmt_val(rt.get('score'), '℃')} · {rt.get('label') or ''}**")
        delta = pulse.get("delta_vs_prev")
        if delta:
            lines.append(
                f"- 较上次巡检（{delta.get('elapsed_sec')}s 前）：温度变化 `{_fmt_val(delta.get('relay_temp_diff'), '℃')}`，"
                f"涨停变化 `{_fmt_val(delta.get('limit_up_diff'))}`，跌停变化 `{_fmt_val(delta.get('limit_down_diff'))}`，炸板变化 `{_fmt_val(delta.get('broken_diff'))}`"
            )
        w_iht = pulse.get("intraday_hot_themes")
        if isinstance(w_iht, dict) and w_iht.get("hot_industries"):
            top_ind = "、".join(f"{x['industry']}({x['limit_up_count']}板)" for x in w_iht["hot_industries"][:5])
            lines.append(f"- 盘中实时领涨方向：{top_ind}")
        lines.append("")

    if wl:
        lines.extend(["## 3. 自选股盯盘状态", "| 代码 | 名称 | 现价 | 涨跌幅 | 状态 | 来源 | 异动触发价 |", "| :--- | :--- | :---: | :---: | :---: | :---: | :---: |"])
        for row in wl:
            lines.append(
                f"| {row['code']} | {row['name']} | {_fmt_val(row.get('price'))} | {_fmt_val(row.get('pct_chg'), '%')} | "
                f"{row.get('rule_status')} | {row.get('quote_source')} | {_fmt_val(row.get('abnormal_trigger_price'))} |"
            )
        lines.append("")

    lines.append(f"> {agent_core.DISCLAIMER}")
    return "\n".join(lines) + "\n"


def render_news_md(args: dict[str, Any]) -> str:
    res = agent_core.dispatch_tool("get_news_and_catalysts", args)
    m = res.get("meta") or {}
    d = res.get("data") or {}
    lines = [
        f"# Chilam Club 实时快讯、公告与行情联动",
        f"- 当前时钟：`{m.get('clock_time')}` | 更新时刻：`{m.get('asof')}`",
        "",
    ]
    notices = (d.get("official_notices") or {}).get("items") or []
    if notices:
        lines.append("## 1. 交易所官方公告")
        for it in notices[:10]:
            lines.append(f"- `{it.get('date') or ''}` [{it.get('category') or '公告'}] {it.get('title')}")
        lines.append("")

    fn_items = (d.get("fast_news") or {}).get("items") or []
    if fn_items:
        lines.append(f"## 实时快讯（共 {len(fn_items)} 条）")
        for it in fn_items[:12]:
            lines.append(f"- `{it.get('time') or ''}` **{it.get('title') or ''}** {it.get('content') or ''}")
        lines.append("")

    rs_items = (d.get("rolling_7d_search") or {}).get("items") or []
    if rs_items:
        lines.append(f"## 站内 7 日滚动快讯命中（{len(rs_items)} 条）")
        for it in rs_items[:10]:
            lines.append(f"- `{it.get('time') or ''}` {it.get('title') or ''} — {it.get('content') or ''}")
        lines.append("")

    gr = d.get("market_grounding") or {}
    if gr and not gr.get("error"):
        lines.append("## 零幻觉盘面行情联动接地")
        pvn = gr.get("price_vs_news") or {}
        if pvn.get("label"):
            lines.append(f"- **价格 vs 消息研判**：`{pvn.get('label')}` — {pvn.get('detail') or ''}")
        inds = gr.get("matched_industries") or []
        if inds:
            ind_str = "、".join(f"{x.get('name')}({x.get('pct_chg')}%)" for x in inds[:6])
            lines.append(f"- 匹配申万二级行业：{ind_str}")
        cons = gr.get("matched_concepts") or []
        if cons:
            con_str = "、".join(f"{x.get('name')}(10日{x.get('pct_10d')}%)" for x in cons[:6])
            lines.append(f"- 匹配概念轮动 Top10：{con_str}")
        lad = gr.get("matched_ladder_stocks") or []
        if lad:
            lad_str = "、".join(f"{x.get('name')}({x.get('code')},{x.get('limit_times', 1)}板)" for x in lad[:6])
            lines.append(f"- 匹配涨停梯队：{lad_str}")
        trd = gr.get("matched_trend_stocks") or []
        if trd:
            trd_str = "、".join(f"{x.get('name')}({x.get('code')})" for x in trd[:6])
            lines.append(f"- 匹配趋势/突破池：{trd_str}")
        etfs = gr.get("matched_etfs") or []
        if etfs:
            etf_str = "、".join(f"{x.get('name')}({x.get('code')})" for x in etfs[:5])
            lines.append(f"- 匹配强势 ETF：{etf_str}")
        lines.append("")

    lines.append(f"> {agent_core.DISCLAIMER}")
    return "\n".join(lines) + "\n"


def render_fundamental_md(symbol: str | None, pe_years: int = 3) -> str:
    res = agent_core.dispatch_tool("get_fundamental_valuation", {
        "symbol": symbol,
        "pe_years": pe_years,
        "include_macro": True,
        "include_notices": True,
        "include_gurus": False,
    })
    m = res.get("meta") or {}
    d = res.get("data") or {}
    stk = d.get("stock") or {}
    lines = [
        f"# {stk.get('name') or symbol or '宏观估值'} ({stk.get('code') or '宏观'}) — 基本面与估值体检",
        f"- 当前时钟：`{m.get('clock_time')}` | 数据日期：`{m.get('trade_date')}` | 所属行业：`{stk.get('industry') or '—'}`",
        "",
    ]
    if stk.get("found"):
        tsf = stk.get("tushare_financials") or {}
        dv = tsf.get("daily_valuation") or stk.get("live_valuation") or {}
        lines.extend([
            "## 1. 估值快照与历史 PE 分位带",
            f"- PE(TTM)：`{_fmt_val(dv.get('pe_ttm'))}` | PB：`{_fmt_val(dv.get('pb'))}` | PS(TTM)：`{_fmt_val(dv.get('ps_ttm'))}` | 股息率(TTM)：`{_fmt_val(dv.get('dividend_yield_ttm_pct'), '%')}` | 总市值：`{_fmt_val(dv.get('total_mv_yi'), '亿')}`",
        ])
        peb = stk.get("pe_band_history") or {}
        if peb.get("status") == "ok":
            qs = peb.get("pe_quantiles") or {}
            lines.append(
                f"- 近 {peb.get('window_years')} 年 PE(TTM) 历史分位：**{_fmt_val(peb.get('pe_percentile_pct'), '%')}** "
                f"（P25=`{qs.get('p25')}` / P50=`{qs.get('p50')}` / P75=`{qs.get('p75')}`）"
            )
        flags = tsf.get("quality_red_flags") or []
        if flags:
            lines.extend(["", "## 2. 财务质量红旗体检"])
            for fl in flags:
                lines.append(f"- ⚠️ {fl}")
        qs_rows = tsf.get("quarterly_financials") or []
        if qs_rows:
            lines.extend([
                "",
                "## 3. 近 8 期核心财务与现金流（含披露日 ann_date）",
                "| 报告期 | 披露日 | 营收(亿) | 营收同比 | 归母(亿) | 扣非同比 | ROE | 毛利率 | 经营现金流(亿) | 净现比 | 负债率 |",
                "| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
            ])
            for q in qs_rows[:8]:
                lines.append(
                    f"| {q['end_date']} | {q['ann_date']} | {_fmt_val(q.get('revenue_yi'))} | {_fmt_val(q.get('revenue_yoy_pct'), '%')} | "
                    f"{_fmt_val(q.get('net_profit_attr_yi'))} | {_fmt_val(q.get('dt_netprofit_yoy_pct'), '%')} | "
                    f"{_fmt_val(q.get('roe_pct'), '%')} | {_fmt_val(q.get('gross_margin_pct'), '%')} | "
                    f"{_fmt_val(q.get('ocf_yi'))} | {_fmt_val(q.get('ocf_to_net_profit'))} | {_fmt_val(q.get('debt_to_assets_pct'), '%')} |"
                )
        fcs = tsf.get("earnings_forecasts") or []
        if fcs:
            lines.extend(["", "## 4. 最新业绩预告"])
            for fc in fcs:
                lines.append(f"- 报告期 `{fc['end_date']}`（披露 `{fc['ann_date']}`）**{fc['type']}**（{fc.get('p_change_min_pct')}% ~ {fc.get('p_change_max_pct')}%）：{fc.get('summary')}")
        nts = stk.get("official_notices") or []
        if nts:
            lines.extend(["", "## 5. 最新官方公告"])
            for n in nts[:8]:
                if isinstance(n, dict) and n.get("title"):
                    lines.append(f"- `{n.get('date') or ''}` {n.get('title')}")
        lines.append("")

    lines.append(f"> {agent_core.DISCLAIMER}")
    return "\n".join(lines) + "\n"


# ==================== HTTP Handlers ====================

def _make_onboarding_prompts(base_url: str, api_key_hint: str = "") -> dict[str, Any]:
    setup_url = f"{base_url}/agent-setup.md"
    key_line = f"\n我的专属访问密钥：{api_key_hint}" if api_key_hint else ""
    key_inline = f"（密钥：{api_key_hint}）" if api_key_hint else ""
    return {
        "setup_url": setup_url,
        "prompts": {
            "quick_review": (
                f"请帮我接入 Chilam Club A股复盘工具站，并做一次最新盘面复盘。\n"
                f"请先阅读接入说明书并自动选择最稳的方式接入（若自定义 MCP 需我点「信任」，请先用 CLI 或 Markdown 通道立刻完成本次复盘，别卡住）：{setup_url}{key_line}\n"
                f"接通后优先调用一键复盘工作流（MCP 用 run_research_workflow: daily_review；CLI 用 workflow --type daily_review --format md），用大白话告诉我：\n"
                f"1. 当前数据截止时间、市场体制与四维接力温度；\n"
                f"2. 此刻/最新核心主线与高标异动红线；\n"
                f"3. 昨天盘后至今最影响盘面的 2~3 条重要催化（可补查 news --mode digest --hours 24 --format md）；\n"
                f"4. 按纪律给出 2 个值得观察的方向，并写明触发条件与失效条件（不喊单、不编造）。"
            ),
            "stock_check": (
                f"请先按 {setup_url} 自动接入 Chilam Club A股复盘工具站{key_inline}（若 MCP 需点「信任」请先用 CLI `--format md` 完成本次任务）。\n"
                f"接通后帮我深度研讨【把这里换成股票代码或名称，例如 创源股份】：优先调用一键深研工作流（run_research_workflow: stock_deep_dive；CLI 用 workflow --type stock_deep_dive --symbol 300703 --format md），"
                f"结合当前市场体制按「数据口径 → 客观事实 → 正方依据 → 反证与风险 → 触发与失效条件」汇报，输出前用 lint 自检。"
            ),
            "strategy_backtest": (
                f"请先按 {setup_url} 自动接入 Chilam Club A股复盘工具站{key_inline}（CLI 建议追加 `--format md`）。\n"
                f"接通后调用防未来函数事件研究工具（run_pool_event_study）回测 rps 池前 20 名和 pool_10am_first 池在不同市场情绪档位下的 T+1 / T+3 / T+5 扣费后表现，"
                f"重点告诉我哪些市场环境有效、哪些环境会亏大钱（务必列出样本数、价格覆盖率与最差 5 笔亏损案例）。"
            ),
            "intraday_watch": (
                f"请先按 {setup_url} 自动接入 Chilam Club A股复盘工具站{key_inline}。\n"
                f"接通后用盘中看盘哨兵（get_intraday_watch）帮我盯盘：关注自选【例如 300703,002242】，"
                f"设置条件【例如 300703:above=19.5,below=17.2】。请先查一次当前盘面脉冲、领涨方向和异动红线（CLI 可加 `--format md`）；"
                f"如果支持后台轮询，请用每 5 分钟零 Token 哨兵模式（--loop 300 --exit-on-alert），只有真触警时再叫我。"
            ),
            "news_catalyst": (
                f"请先按 {setup_url} 自动接入 Chilam Club A股复盘工具站{key_inline}（CLI 建议追加 `--format md`）。\n"
                f"接通后调用快讯联动工具（get_news_and_catalysts，mode=digest, hours=24）扫描昨天盘后至今最重要的 2~3 条宏观与行业催化，"
                f"并用零幻觉盘面接地核对对应行业、概念和梯队今天资金到底认不认账。"
            ),
            "fundamental_check": (
                f"请先按 {setup_url} 自动接入 Chilam Club A股复盘工具站{key_inline}（CLI 建议追加 `--format md`）。\n"
                f"接通后调用基本面估值工具（get_fundamental_valuation）和公告快讯工具深度体检【例如 九阳股份】："
                f"核对近 8 季财报三表/经营现金流/净现比、业绩预告、3 年 PE 历史分位带、官方公告与宏观 ERP，按纪律列出红旗风险与失效条件。"
            ),
        },
    }


def endpoint_agent_setup_md(request: Request) -> PlainTextResponse:
    ctx, _ = agent_auth.authorize_agent_request(request, consume_quota=False)
    agent_auth.record_agent_call(channel="onboarding", tool="agent-setup.md", ctx=ctx, elapsed_ms=0.5, ok=True)
    return PlainTextResponse(render_agent_setup_md(_base_url(request)), media_type="text/markdown; charset=utf-8")


def endpoint_agent_client_py(request: Request) -> PlainTextResponse:
    ctx, _ = agent_auth.authorize_agent_request(request, consume_quota=False)
    agent_auth.record_agent_call(channel="onboarding", tool="client.py", ctx=ctx, elapsed_ms=0.5, ok=True)
    return PlainTextResponse(
        render_standalone_client_py(_base_url(request)),
        media_type="text/x-python; charset=utf-8",
        headers={"Content-Disposition": 'inline; filename="chilam_agent.py"'},
    )


def endpoint_agent_skill_md(request: Request) -> PlainTextResponse:
    base = _base_url(request)
    p = ROOT / "docs" / "agent" / "SKILL.md"
    text = p.read_text(encoding="utf-8") if p.is_file() else render_agent_setup_md(base)
    if base != "http://127.0.0.1:8000":
        text = text.replace("http://127.0.0.1:8000", base)
    return PlainTextResponse(text, media_type="text/markdown; charset=utf-8")


def endpoint_onboarding_prompt(request: Request) -> JSONResponse:
    key_hint = request.query_params.get("api_key", "").strip()
    return JSONResponse(store.sanitize(_make_onboarding_prompts(_base_url(request), key_hint)))


async def endpoint_brief_md(request: Request) -> PlainTextResponse | JSONResponse:
    ctx, auth_err = agent_auth.authorize_agent_request(request, consume_quota=True)
    if auth_err:
        return auth_err
    td = request.query_params.get("date") or request.query_params.get("trade_date")
    t0 = time.monotonic()
    md = await asyncio.to_thread(render_brief_md, td)
    agent_auth.record_agent_call(channel="md", tool="brief.md", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, args={"trade_date": td})
    return PlainTextResponse(md, media_type="text/markdown; charset=utf-8")


async def endpoint_stock_md(request: Request) -> PlainTextResponse | JSONResponse:
    ctx, auth_err = agent_auth.authorize_agent_request(request, consume_quota=True)
    if auth_err:
        return auth_err
    sym = request.path_params["symbol"]
    inc_news = request.query_params.get("news", "0") == "1"
    t0 = time.monotonic()
    md = await asyncio.to_thread(render_stock_md, sym, inc_news)
    agent_auth.record_agent_call(channel="md", tool="stock.md", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, args={"symbol": sym})
    return PlainTextResponse(md, media_type="text/markdown; charset=utf-8")


async def endpoint_abnormal_md(request: Request) -> PlainTextResponse | JSONResponse:
    ctx, auth_err = agent_auth.authorize_agent_request(request, consume_quota=True)
    if auth_err:
        return auth_err
    sym = request.path_params["symbol"]
    asof = request.query_params.get("asof")
    idx_chg = float(request.query_params.get("index_chg", "0") or 0)
    daily_raw = request.query_params.get("daily_chg")
    daily_chg = float(daily_raw) if daily_raw not in (None, "") else None
    t0 = time.monotonic()
    md = await asyncio.to_thread(render_abnormal_md, sym, asof, idx_chg, daily_chg)
    agent_auth.record_agent_call(channel="md", tool="abnormal.md", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, args={"symbol": sym, "asof": asof})
    return PlainTextResponse(md, media_type="text/markdown; charset=utf-8")


async def endpoint_backtest_md(request: Request) -> PlainTextResponse | JSONResponse:
    ctx, auth_err = agent_auth.authorize_agent_request(request, consume_quota=True)
    if auth_err:
        return auth_err
    qp = request.query_params
    h_raw = qp.get("horizons", "1,3,5")
    horizons = [int(x.strip()) for x in h_raw.split(",") if x.strip().isdigit()] or [1, 3, 5]
    args = {
        "pool": qp.get("pool", "rps"),
        "horizon_days": horizons,
        "start_date": qp.get("start"),
        "end_date": qp.get("end"),
        "up_ratio_min": float(qp["up_min"]) if qp.get("up_min") not in (None, "") else None,
        "up_ratio_max": float(qp["up_max"]) if qp.get("up_max") not in (None, "") else None,
        "limit_up_min": int(qp["lu_min"]) if qp.get("lu_min") not in (None, "") else None,
        "limit_up_max": int(qp["lu_max"]) if qp.get("lu_max") not in (None, "") else None,
        "max_rank": int(qp["max_rank"]) if qp.get("max_rank") not in (None, "") else None,
        "cost_bps": float(qp.get("cost_bps", "25") or 25),
    }
    t0 = time.monotonic()
    md = await asyncio.to_thread(render_backtest_md, args)
    agent_auth.record_agent_call(channel="md", tool="backtest.md", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, args=args)
    return PlainTextResponse(md, media_type="text/markdown; charset=utf-8")


async def endpoint_watch_md(request: Request) -> PlainTextResponse | JSONResponse:
    ctx, auth_err = agent_auth.authorize_agent_request(request, consume_quota=True)
    if auth_err:
        return auth_err
    qp = request.query_params
    args: dict[str, Any] = {
        "watchlist": qp.get("watchlist"),
        "rules": qp.get("rules"),
        "session_id": qp.get("session_id") or "md-watch",
        "fetch_live_watchlist": qp.get("live", "1") != "0",
        "only_if_alert": qp.get("only_if_alert", "0") == "1",
        "reset_session": qp.get("reset", "0") == "1",
    }
    t0 = time.monotonic()
    md = await asyncio.to_thread(render_watch_md, args)
    agent_auth.record_agent_call(channel="md", tool="watch.md", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, args=args)
    return PlainTextResponse(md, media_type="text/markdown; charset=utf-8")


async def endpoint_news_md(request: Request) -> PlainTextResponse | JSONResponse:
    ctx, auth_err = agent_auth.authorize_agent_request(request, consume_quota=True)
    if auth_err:
        return auth_err
    qp = request.query_params
    args = {
        "query": qp.get("q") or qp.get("query"),
        "symbol": qp.get("symbol"),
        "auto_ground": qp.get("ground", "1") != "0",
        "limit": int(qp.get("limit", "15") or 15),
    }
    t0 = time.monotonic()
    md = await asyncio.to_thread(render_news_md, args)
    agent_auth.record_agent_call(channel="md", tool="news.md", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, args=args)
    return PlainTextResponse(md, media_type="text/markdown; charset=utf-8")


async def endpoint_fundamental_md(request: Request) -> PlainTextResponse | JSONResponse:
    ctx, auth_err = agent_auth.authorize_agent_request(request, consume_quota=True)
    if auth_err:
        return auth_err
    sym = request.path_params.get("symbol")
    pe_years = int(request.query_params.get("pe_years", "3") or 3)
    t0 = time.monotonic()
    md = await asyncio.to_thread(render_fundamental_md, sym, pe_years)
    agent_auth.record_agent_call(channel="md", tool="fundamental.md", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, args={"symbol": sym})
    return PlainTextResponse(md, media_type="text/markdown; charset=utf-8")


def render_radar_md(include_rebalance: bool = False, rebalance_index: str = "000300.SH") -> str:
    res = agent_core.get_institution_radar_tool(include_rebalance=include_rebalance, rebalance_index=rebalance_index)
    m = res.get("meta") or {}
    d = res.get("data") or {}
    ls = d.get("liquidity_stress") or {}
    eg = d.get("etf_guard") or {}
    lines = [
        f"# Chilam Club 机构行为与流动性雷达（数据日：{m.get('trade_date') or '最新'}）",
        f"- 当前时钟：`{m.get('clock_time')}` | 数据截止：`{m.get('asof')}` | 新鲜度：`{m.get('freshness_verdict')}`",
        "",
        f"## 1. 极端流动性压力与股指期货贴水（{ls.get('label') or ''}）",
        f"- 结论：{ls.get('hint') or ''}",
    ]
    futs = ls.get("futures") or []
    if futs:
        lines.extend([
            "",
            "| 合约 | 对应指数 | 现货 | 期货 | 贴水率 | 年化贴水 | 持仓量 |",
            "| :--- | :--- | ---: | ---: | ---: | ---: | ---: |",
        ])
        for f in futs:
            lines.append(
                f"| {f.get('contract') or f.get('ts_code') or ''} | {f.get('index_name') or f.get('name') or ''} | "
                f"{_fmt_val(f.get('spot'))} | {_fmt_val(f.get('futures') or f.get('close'))} | "
                f"{_fmt_val(f.get('discount_pct'), '%')} | {_fmt_val(f.get('annual_discount_pct'), '%')} | {_fmt_val(f.get('oi'))} |"
            )
    if ls.get("checks"):
        lines.extend(["", "### 压力检查项"])
        for ck in ls["checks"]:
            lines.append(f"- {ck.get('label')}：当前 **{ck.get('current')}**（hit={ck.get('hit')}, warn={ck.get('warn')}）")
    lines.extend([
        "",
        f"## 2. 宽基 ETF 护盘与申赎（{eg.get('label') or ''}）",
        f"- 结论：{eg.get('hint') or ''}",
        "",
        f"> {agent_core.DISCLAIMER}",
    ])
    return "\n".join(lines) + "\n"


def render_convertible_md(args: dict[str, Any]) -> str:
    res = agent_core.dispatch_tool("get_convertible_bonds", args)
    m = res.get("meta") or {}
    d = res.get("data") or {}
    ms = d.get("market_summary") or {}
    lines = [
        f"# Chilam Club 可转债投机台（数据日：{m.get('trade_date') or d.get('trade_date') or '最新'}）",
        f"- 当前时钟：`{m.get('clock_time')}` | 数据截止：`{m.get('asof')}` | 新鲜度：`{m.get('freshness_verdict')}`",
        f"- 全市场：共 {ms.get('total')} 只，涨 {ms.get('up')} / 跌 {ms.get('down')}，中位涨跌 {_fmt_val(ms.get('median_pct'), '%')}，"
        f"总成交 {_fmt_val(ms.get('amount_yi'), '亿')}，活跃债(≥{ms.get('liquid_threshold_yi')}亿) {ms.get('liquid_count')} 只",
        "",
        f"## 1. 筛选结果（sort_by={d.get('query_applied', {}).get('sort_by')}）",
        "| 代码 | 名称 | 价格 | 涨跌% | 成交(亿) | 溢价率% | 双低 | 正股(涨跌%) | 分类 | 风险提示 |",
        "| :--- | :--- | ---: | ---: | ---: | ---: | ---: | :--- | :---: | :--- |",
    ]
    for b in (d.get("bonds") or []):
        flags = ", ".join(b.get("risk_flags") or []) or "—"
        lines.append(
            f"| {b.get('code')} | {b.get('name')} | {_fmt_val(b.get('price'))} | {_fmt_val(b.get('pct_chg'), '%')} | "
            f"{_fmt_val(b.get('amount_yi'))} | {_fmt_val(b.get('premium_pct'), '%')} | {_fmt_val(b.get('double_low'))} | "
            f"{b.get('stock_name')}({_fmt_val(b.get('stock_pct'), '%')}) | {b.get('class')} | {flags} |"
        )
    pat = d.get("patterns_10d") or {}
    agg = pat.get("aggregate") or {}
    if agg:
        lines.extend(["", "## 2. 近 10 日涨幅榜前二统计"])
        for rk in ("rank1", "rank2"):
            blk = agg.get(rk)
            if isinstance(blk, dict):
                lines.append(f"- **{rk}**: {blk}")
    lines.extend(["", f"> {agent_core.DISCLAIMER}"])
    return "\n".join(lines) + "\n"


def render_portrait_md(watchlist: list[str] | None = None) -> str:
    res = agent_core.get_market_portrait_tool(watchlist=watchlist, include_series=False)
    m = res.get("meta") or {}
    d = res.get("data") or {}
    reg = d.get("regime_summary") or {}
    sg = d.get("style_genome") or {}
    cons = d.get("consensus_and_blindspots") or {}
    conc = cons.get("concentration") or {}
    anc = d.get("contextual_anchors") or {}
    lhb = d.get("lhb_actors") or {}
    wl_aud = d.get("watchlist_audit") or {}

    lines = [
        f"# Chilam Club 市场形象与风格基因（收盘快照：{m.get('trade_date') or d.get('date') or '最新'}）",
        f"- 当前时钟：`{m.get('clock_time')}` | 数据截止：`{m.get('asof')}` | 新鲜度：`{m.get('freshness_verdict')}`",
        f"- 更新节奏：{d.get('update_cadence') or '交易日 18:37 起全量更新'}",
    ]
    if m.get("agent_warning"):
        lines.extend(["", f"> **{m['agent_warning']}**"])

    lines.extend([
        "",
        f"## 1. 市场形象定性：**{reg.get('label') or '—'}**",
        f"- 观察姿态：{reg.get('posture_note') or '—'}（满足 `{reg.get('met_count')}/{reg.get('total_checks')}` 项客观条件）",
    ])
    if sg.get("style_headline"):
        lines.append(f"- 当前风格基因：{sg['style_headline']}")
    if sg.get("turning_signals"):
        lines.append(f"- 风格边际拐点：{'；'.join(sg['turning_signals'])}")
    for f in reg.get("facts") or []:
        lines.append(f"- {f}")

    if sg.get("style_axes"):
        lines.extend(["", "## 2. 6 轴市场风格坐标与量化多空因子"])
        lines.append("| 坐标轴 | 左/右端 | 近5日 | 近20日 | 近60日 | 历史分位 | 边际拐点 |")
        lines.append("| --- | --- | ---: | ---: | ---: | ---: | --- |")
        for ax in sg["style_axes"]:
            lines.append(
                f"| {ax.get('title')} | {ax.get('left_label')}/{ax.get('right_label')} | "
                f"{_fmt_val(ax.get('ret_5d'), '%')} | {_fmt_val(ax.get('ret_20d'), '%')} | {_fmt_val(ax.get('ret_60d'), '%')} | "
                f"{_fmt_val(ax.get('pct_rank'), '%')}({ax.get('window_days')}d) | {ax.get('momentum_tag')} |"
            )

    if sg.get("quant_factors"):
        lines.extend(["", "### 6 大零前视偏差量化多空因子"])
        for q in sg["quant_factors"]:
            lines.append(
                f"- **{q.get('label')}**：今日 {_fmt_val(q.get('ret_1d'), '%')} / 5日 {_fmt_val(q.get('ret_5d'), '%')} / "
                f"20日 {_fmt_val(q.get('ret_20d'), '%')} / 60日 {_fmt_val(q.get('ret_60d'), '%')}（净值分位 {_fmt_val(q.get('nav_pct_rank'), '%')}）"
            )

    lines.extend([
        "",
        "## 3. 共识拥挤度、盲区异动与行业资金流",
        f"- CR5 占比：{_fmt_val(conc.get('cr5_amt_share'), '%')}（250日 {_fmt_val(conc.get('cr5_pct_250'), '%')} 分位）"
        f" · CR10 占比：{_fmt_val(conc.get('cr10_amt_share'), '%')}（250日 {_fmt_val(conc.get('cr10_pct_250'), '%')} 分位）",
    ])
    crowded = cons.get("crowded_consensus") or []
    if crowded:
        lines.append("- **高拥挤共识行业**：" + "、".join(f"{x['name']}(250d {x['amt_pct_250']}% / 20d {x['ret_20d']:+.1f}%)" for x in crowded[:6]))
    blinds = cons.get("blindspots") or []
    if blinds:
        lines.append("- **低拥挤盲区异动**：" + "、".join(f"{x['name']}(250d {x['amt_pct_250']}%→20d {x['amt_pct_20']}% / 5d {x['ret_5d']:+.1f}%)" for x in blinds[:6]))
    setf = cons.get("sector_etf_summary") or {}
    if setf.get("top_inflow_5d") or setf.get("top_outflow_5d"):
        inf = "、".join(f"{x['name']}({x['flow_5d_yi']:+.2f}亿)" for x in (setf.get("top_inflow_5d") or [])[:4])
        outf = "、".join(f"{x['name']}({x['flow_5d_yi']:+.2f}亿)" for x in (setf.get("top_outflow_5d") or [])[:4])
        lines.append(f"- **行业 ETF 近5日申赎**（截至 {setf.get('date') or '—'}）：净申购 {inf or '—'}；净赎回 {outf or '—'}")
    if lhb.get("status") == "ok":
        actors = (lhb.get("latest") or {}).get("actors") or {}
        inst = actors.get("institution") or {}
        nb = actors.get("northbound") or {}
        lines.append(
            f"- **龙虎榜公开席位**（截至 {lhb.get('date')}）：机构专用净买 {_fmt_val(inst.get('net_yi'), '亿')} · "
            f"沪深股通净买 {_fmt_val(nb.get('net_yi'), '亿')}"
        )

    lines.extend(["", f"## 4. 语境化强弱锚定标的（全市场中位 {_fmt_val(anc.get('market_median_pct'), '%')}）"])
    for x in (anc.get("falsification_anchors") or [])[:5]:
        lines.append(f"- [松动锚/{x.get('signal_tag')}] **{x.get('name')}**({x.get('ts_code')}, {x.get('sw_l2')}) {_fmt_val(x.get('pct_chg'), '%')} — {x.get('context_note')}")
    for x in (anc.get("icebreaker_anchors") or [])[:5]:
        lines.append(f"- [破冰锚/{x.get('signal_tag')}] **{x.get('name')}**({x.get('ts_code')}, {x.get('sw_l2')}) {_fmt_val(x.get('pct_chg'), '%')} — {x.get('context_note')}")

    if wl_aud.get("status") == "ok":
        lines.extend([
            "",
            "## 5. 自选池反身性拥挤暴露体检",
            f"- 高拥挤共识行业占比：**{wl_aud.get('crowded_ratio_pct')}%**（{wl_aud.get('crowded_count')}/{wl_aud.get('matched')}）"
            f" · 低拥挤盲区占比：**{wl_aud.get('blindspot_ratio_pct')}%** · 20日高位区占比：**{wl_aud.get('high_pos_ratio_pct')}%**",
            f"- 自检结论：{wl_aud.get('reflection_note')}",
        ])

    lines.extend(["", f"> {agent_core.DISCLAIMER}"])
    return "\n".join(lines) + "\n"


async def endpoint_portrait_md(request: Request) -> PlainTextResponse | JSONResponse:
    ctx, auth_err = agent_auth.authorize_agent_request(request, consume_quota=True)
    if auth_err:
        return auth_err
    raw_wl = (request.query_params.get("watchlist") or "").strip()
    wl = [s.strip() for s in raw_wl.split(",") if s.strip()][:40] if raw_wl else []
    t0 = time.monotonic()
    md = await asyncio.to_thread(render_portrait_md, wl)
    agent_auth.record_agent_call(channel="md", tool="portrait.md", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, args={"watchlist_n": len(wl)})
    return PlainTextResponse(md, media_type="text/markdown; charset=utf-8")


async def endpoint_radar_md(request: Request) -> PlainTextResponse | JSONResponse:
    ctx, auth_err = agent_auth.authorize_agent_request(request, consume_quota=True)
    if auth_err:
        return auth_err
    qp = request.query_params
    inc_reb = qp.get("rebalance", "0") in ("1", "true", "yes")
    idx = (qp.get("index") or "000300.SH").strip().upper()
    t0 = time.monotonic()
    md = await asyncio.to_thread(render_radar_md, inc_reb, idx)
    agent_auth.record_agent_call(channel="md", tool="radar.md", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, args={"rebalance": inc_reb})
    return PlainTextResponse(md, media_type="text/markdown; charset=utf-8")


async def endpoint_convertible_md(request: Request) -> PlainTextResponse | JSONResponse:
    ctx, auth_err = agent_auth.authorize_agent_request(request, consume_quota=True)
    if auth_err:
        return auth_err
    qp = request.query_params
    args = {
        "sort_by": qp.get("sort_by") or qp.get("sort") or "amount",
        "bond_class": qp.get("bond_class") or qp.get("class"),
        "min_amount_yi": float(qp.get("min_amount_yi") or qp.get("min_amount") or 0),
        "max_double_low": float(qp["max_double_low"]) if qp.get("max_double_low") not in (None, "") else None,
        "symbol": qp.get("symbol") or qp.get("q"),
        "include_patterns": qp.get("patterns", "1") != "0",
        "limit": int(qp.get("limit", "15") or 15),
    }
    t0 = time.monotonic()
    md = await asyncio.to_thread(render_convertible_md, args)
    agent_auth.record_agent_call(channel="md", tool="convertible.md", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, args=args)
    return PlainTextResponse(md, media_type="text/markdown; charset=utf-8")


def get_onboarding_routes() -> list[Route]:
    return [
        Route("/agent-setup.md", endpoint_agent_setup_md, methods=["GET"]),
        Route("/agent/client.py", endpoint_agent_client_py, methods=["GET"]),
        Route("/agent/SKILL.md", endpoint_agent_skill_md, methods=["GET"]),
        Route("/api/agent/v1/onboarding-prompt", endpoint_onboarding_prompt, methods=["GET"]),
        Route("/api/agent/v1/brief.md", endpoint_brief_md, methods=["GET"]),
        Route("/api/agent/v1/portrait.md", endpoint_portrait_md, methods=["GET"]),
        Route("/api/agent/v1/radar.md", endpoint_radar_md, methods=["GET"]),
        Route("/api/agent/v1/convertible.md", endpoint_convertible_md, methods=["GET"]),
        Route("/api/agent/v1/stock/{symbol:str}.md", endpoint_stock_md, methods=["GET"]),
        Route("/api/agent/v1/abnormal/{symbol:str}.md", endpoint_abnormal_md, methods=["GET"]),
        Route("/api/agent/v1/backtest.md", endpoint_backtest_md, methods=["GET"]),
        Route("/api/agent/v1/watch.md", endpoint_watch_md, methods=["GET"]),
        Route("/api/agent/v1/news.md", endpoint_news_md, methods=["GET"]),
        Route("/api/agent/v1/fundamental/{symbol:str}.md", endpoint_fundamental_md, methods=["GET"]),
    ]
