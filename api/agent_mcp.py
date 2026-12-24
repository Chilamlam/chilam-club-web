"""MCP (Streamable HTTP JSON-RPC 2.0) + Agent-First REST + Discovery routes for Chilam Club.

Zero extra third-party runtime dependencies: mounts directly onto the existing Starlette
application in ``api/app.py`` and dispatches into ``api/agent_core.py``.

Supports:
- POST /mcp & GET /mcp          : Standard MCP Streamable HTTP (tools, resources, prompts)
- GET  /llms.txt                : LLM-readable capability & data-provenance index
- GET  /.well-known/mcp.json    : Machine-readable MCP discovery manifest
- GET  /api/agent/v1/tools.json : OpenAI / DeepSeek function-calling tool schema bundle
- POST /api/agent/v1/call/{name}: Unified function-call dispatcher for DeepSeek / custom harnesses
- Convenience REST endpoints under /api/agent/v1/*
"""
from __future__ import annotations

import asyncio
import json
import time
from typing import Any

from starlette.requests import Request
from starlette.responses import JSONResponse, PlainTextResponse, Response
from starlette.routing import Route

from api import agent_auth, agent_core, agent_onboarding, auth_web, fast_json, store

SERVER_NAME = "chilam-club-agent"
SERVER_VERSION = "0.1.0"
SUPPORTED_MCP_VERSIONS = ("2025-03-26", "2024-11-05")


# ==================== Auth & Tiered Quota Guard ====================

def _check_agent_auth(request: Request, *, consume_quota: bool = False) -> JSONResponse | None:
    _, err = agent_auth.authorize_agent_request(request, consume_quota=consume_quota)
    return err


def _json_resp(payload: Any, status_code: int = 200) -> Response:
    return Response(
        content=fast_json.dumps_bytes(payload),
        status_code=status_code,
        media_type="application/json",
        headers={"Cache-Control": "no-store"},
    )


# ==================== MCP Resources & Prompts ====================

MCP_RESOURCES: list[dict[str, Any]] = [
    {
        "uri": "chilam://market/today-regime",
        "name": "今日市场体制与四维接力温度",
        "description": "最新 A 股盘面情绪指纹、涨跌广度、量能倍数、主线延续度与资金摘要。",
        "mimeType": "application/json",
    },
    {
        "uri": "chilam://market/portrait",
        "name": "市场形象与三层风格基因图谱",
        "description": "四档市场形象定性、6轴风格基因、国证六宫格、6大量化多空因子、CR5/CR10拥挤与盲区、20只行业ETF申赎、龙虎榜公开席位推手与语境锚定标的。",
        "mimeType": "application/json",
    },
    {
        "uri": "chilam://themes/latest",
        "name": "最新同花顺题材归因与六大战法池",
        "description": "最新收盘连板天梯、同花顺涨停题材归因与冻结的 6 大晚间战法池。",
        "mimeType": "application/json",
    },
    {
        "uri": "chilam://methodology/playbooks",
        "name": "五类交易风格 Playbook 与纪律护栏",
        "description": "趋势跟随、分歧修复、题材接力、基本面研究、ETF 轮动的结构化触发/失效/反证模板。",
        "mimeType": "application/json",
    },
    {
        "uri": "chilam://guide/llms",
        "name": "Chilam Club Agent 使用指南与口径约束",
        "description": "工具能力清单、防未来函数口径说明与缺失值语义约定。",
        "mimeType": "text/markdown",
    },
    {
        "uri": "chilam://convertible/latest",
        "name": "最新可转债投机台与 10 日涨幅前二统计",
        "description": "全市场可转债 A/B/C/N 分类、成交额活跃榜、双低与 10 日前二隔夜/日内统计。",
        "mimeType": "application/json",
    },
]

MCP_PROMPTS: list[dict[str, Any]] = [
    {
        "name": "daily_postmarket_review",
        "description": "盘后四步复盘 SOP：先定市场体制 → 查主线与异动红线 → 筛战法池 → 输出带失效条件的次日观察预案并质检。",
        "arguments": [
            {"name": "trade_date", "description": "可选，YYYY-MM-DD 或 YYYYMMDD，留空复盘最新交易日。", "required": False},
        ],
    },
    {
        "name": "stock_bull_bear_debate",
        "description": "个股多空反证研讨：整合全息研报包、异动边界与所属体制，强制给出正方依据、反方证伪与可成交性约束。",
        "arguments": [
            {"name": "symbol", "description": "股票代码或中文名称，如 300703 或 创源股份。", "required": True},
        ],
    },
    {
        "name": "regime_strategy_research",
        "description": "带市场体制过滤的策略假设检验：提出可证伪假设 → 运行事件研究回测 → 拆解分情绪表现与最差亏损案例。",
        "arguments": [
            {"name": "pool", "description": "策略池，如 rps / breakout / pool_10am_first / pool_2b_pk。", "required": False},
            {"name": "hypothesis", "description": "要检验的具体研究假设。", "required": False},
        ],
    },
    {
        "name": "intraday_sentinel_watch",
        "description": "半实时盘中哨兵巡检：检查接力温度突变、高标炸板/核按钮、严重异动贴线及用户自选触发/失效价位，只在真有异动时提醒。",
        "arguments": [
            {"name": "watchlist", "description": "逗号分隔的自选股代码或名称，如 300703,002242。", "required": False},
            {"name": "rules", "description": "分号分隔的触发/失效规则，如 300703:above=19.5,below=17.2。", "required": False},
        ],
    },
    {
        "name": "news_catalyst_link",
        "description": "快讯与行情联动研判：拉取最新快讯/官方公告，将核心催化关键词零幻觉映射到站内行业、概念与梯队，检验消息面是否获盘面资金认可。",
        "arguments": [
            {"name": "query", "description": "可选，关注的新闻主题或股票，留空扫最新实时快讯。", "required": False},
        ],
    },
    {
        "name": "fundamental_deep_dive",
        "description": "基本面与估值深度体检：核查近8季营收/扣非/ROE/经营现金流与自由现金流、历史PE估值分位带、官方公告与宏观ERP坐标。",
        "arguments": [
            {"name": "symbol", "description": "股票代码或中文名称，如 002242 或 贵州茅台。", "required": True},
        ],
    },
]


def _render_llms_txt(base_url: str = "https://chilam.club") -> str:
    base = base_url.rstrip("/")
    lines = [
        "# Chilam Club — Agent-Native A-Share Review & Quant Research Hub",
        "",
        "> 面向个人投资者与 AI Agent 的结构化 A 股复盘、异动红线推演与防未来函数事件研究工具站。",
        "> 本站不提供纯 K 线买卖信号，核心优势在于：**四维接力温度体制指纹 + 防未来函数每日归档 + 交易所异动红线硬计算 + 分体制事件研究回测 + 反幻觉纪律护栏**。",
        "",
        "## 接入入口",
        f"- **Remote MCP (Streamable HTTP)**: `{base}/mcp`",
        f"- **MCP Discovery Manifest**: `{base}/.well-known/mcp.json`",
        f"- **OpenAI / DeepSeek Function-Calling Tool Schema**: `{base}/api/agent/v1/tools.json`",
        f"- **Unified Tool Call Endpoint**: `POST {base}/api/agent/v1/call/{{tool_name}}`",
        "",
        f"## 核心工具清单（{len(agent_core.TOOL_SPECS)} 个高信噪比工具）",
    ]
    for spec in agent_core.TOOL_SPECS:
        lines.append(f"- `{spec['name']}`: {spec['description']}")
    lines.extend([
        "",
        "## 强制数据口径与防幻觉规则（Agent 必须遵守）",
        "0. **【最高优先级】时间诚实，禁止跨日张冠李戴**：先核对 `meta.freshness_verdict`、`meta.trade_date` 与 `meta.clock_time`。若为 `stale_archive` 或存在 `meta.agent_warning`，必须首句告知用户数据截止日期，绝不可把历史归档说成“今天实时盘面”。",
        "1. **先看体制再看个股**：任何复盘、个股研判或策略验证前，先调用 `get_market_regime` 确认当前生态。",
        "2. **严格防未来函数（Point-in-Time）**：传入历史 `trade_date` 时，工具仅读取当日及以前归档，绝不前填缺失值或偷看未来；`null` 表示缺失而非 `0`。",
        "3. **硬规则禁止心算**：凡涉及 10 日 100% / 30 日 200% / 3 日偏离异动边界，必须调用 `calc_abnormal_boundary`，严禁模型自行心算。",
        "4. **反幸存者偏差**：汇报 `run_pool_event_study` 结果时，必须同时报告样本覆盖率、缺失价数量、交易成本假设以及 `worst_5` 最差亏损案例。",
        "5. **快讯↔行情联动与基本面事实核验**：遇到突发消息或问盘面催化原因时，调用 `get_news_and_catalysts` 做新闻+公告+盘面零幻觉接地，交叉检验消息是否获资金认可；基本面研究调用 `get_fundamental_valuation` 核对近8季现金流收现质量、历史PE分位与官方公告。",
        "6. **输出前强制纪律质检**：形成正式个股研讨或策略方案后，建议调用 `get_methodology_and_lint(action='lint')` 检查是否遗漏失效条件、流动性边界或夹带主观资金臆测词。",
        "",
        "## 免责声明",
        agent_core.DISCLAIMER,
        "",
    ])
    return "\n".join(lines)


def _read_mcp_resource(uri: str, base_url: str) -> dict[str, Any]:
    if uri == "chilam://market/today-regime":
        payload = agent_core.get_market_regime()
        return {"uri": uri, "mimeType": "application/json", "text": json.dumps(payload, ensure_ascii=False)}
    if uri == "chilam://market/portrait":
        payload = agent_core.get_market_portrait_tool()
        return {"uri": uri, "mimeType": "application/json", "text": json.dumps(payload, ensure_ascii=False)}
    if uri == "chilam://themes/latest":
        payload = agent_core.get_theme_and_pools(limit=15)
        return {"uri": uri, "mimeType": "application/json", "text": json.dumps(payload, ensure_ascii=False)}
    if uri == "chilam://methodology/playbooks":
        payload = agent_core.get_methodology_and_lint(action="search", limit=5)
        return {"uri": uri, "mimeType": "application/json", "text": json.dumps(payload, ensure_ascii=False)}
    if uri == "chilam://guide/llms":
        return {"uri": uri, "mimeType": "text/markdown", "text": _render_llms_txt(base_url)}
    if uri == "chilam://convertible/latest":
        payload = agent_core.get_convertible_bonds(limit=15, include_patterns=True)
        return {"uri": uri, "mimeType": "application/json", "text": json.dumps(payload, ensure_ascii=False)}
    raise KeyError(f"Unknown resource URI: {uri}")


def _build_mcp_prompt(name: str, args: dict[str, Any]) -> dict[str, Any]:
    if name == "daily_postmarket_review":
        td = str(args.get("trade_date") or "").strip()
        td_hint = f"日期 `{td}`" if td else "最新交易日"
        text = (
            f"请作为严谨的 A 股复盘研究助手，基于 Chilam Club 工具完成 {td_hint} 的盘后复盘：\n"
            f"1. 调用 `get_market_portrait()` 与 `get_market_regime(trade_date={td!r})` 确定当日市场形象、6 轴风格基因/拐点、拥挤与盲区、语境锚定标的以及四维接力温度；\n"
            f"2. 调用 `get_theme_and_pools(trade_date={td!r}, limit=15)` 获取同花顺涨停题材归因、连板天梯与 6 大晚间战法池；\n"
            f"3. 调用 `calc_abnormal_boundary()` 检查当前高标与明日临近严重异动红线的标的；\n"
            f"4. 综合以上事实，输出结构化复盘报告：市场体制结论、前 3 主线及高标约束、2~3 个次日观察方向（每项必须写明触发条件、失效条件、流动性边界）；\n"
            f"5. 最终调用 `get_methodology_and_lint(action='lint', draft_text=...)` 对你的结论做纪律质检，消除主观资金臆测与确定性承诺后再交付。"
        )
        return {"description": "盘后四步复盘 SOP", "messages": [{"role": "user", "content": {"type": "text", "text": text}}]}

    if name == "stock_bull_bear_debate":
        sym = str(args.get("symbol") or "").strip() or "300703"
        text = (
            f"请对标的 `{sym}` 进行一次严格的「多空反证式」个股研讨：\n"
            f"1. 先调用 `get_market_regime()` 明确当前市场大环境与接力温度；\n"
            f"2. 调用 `get_stock_dossier(symbol={sym!r}, include_news=True)` 获取全息研报包（历史入池、涨停轨迹、行业信号、可转债、7日新闻）；\n"
            f"3. 调用 `calc_abnormal_boundary(symbol={sym!r}, assume_index_chg=0.0)` 核对普通/严重异动价位红线与同题材扩散同伴；\n"
            f"4. 按「客观事实清单 → 支持观察的依据 → 核心反证与风险点 → 明确触发条件与失效条件 → 流动性/异动约束」五段输出；\n"
            f"5. 调用 `get_methodology_and_lint(action='lint', draft_text=...)` 自检通过后再输出。"
        )
        return {"description": "个股多空反证研讨", "messages": [{"role": "user", "content": {"type": "text", "text": text}}]}

    if name == "regime_strategy_research":
        pool = str(args.get("pool") or "rps").strip()
        hyp = str(args.get("hypothesis") or f"检验 {pool} 策略池在不同市场上涨占比环境下的 T+1/T+3/T+5 净收益表现").strip()
        text = (
            f"请基于 Chilam Club 防未来函数归档数据，检验以下策略研究假设：{hyp}\n"
            f"1. 调用 `run_pool_event_study(pool={pool!r}, horizon_days=[1, 3, 5])` 获取基准全样本统计与分市场体制拆解；\n"
            f"2. 根据分体制差异，再跑 1~2 组带 `up_ratio_min` / `up_ratio_max` 或 `max_rank` 的对照实验；\n"
            f"3. 报告中必须同时列出：样本数、价格覆盖率与缺失数、扣费后均值/中位数、盈亏比，以及 `worst_5` 最差亏损案例分析；\n"
            f"4. 给出诚实的结论（哪些环境有效、哪些环境失效、是否存在一字板不可成交等样本边界），禁止夸大胜率。"
        )
        return {"description": "带市场体制过滤的策略假设检验", "messages": [{"role": "user", "content": {"type": "text", "text": text}}]}

    if name == "intraday_sentinel_watch":
        wl = str(args.get("watchlist") or "").strip()
        rl = str(args.get("rules") or "").strip()
        text = (
            f"请作为我的半实时盘中哨兵，调用 `get_intraday_watch(watchlist={wl!r}, rules={rl!r})` 检查当前盘面：\n"
            f"1. 若 `should_wake_agent=false`，仅用一句话简短报平安（写明当前时段、最新快照时间与接力温度）；\n"
            f"2. 若 `should_wake_agent=true`，逐条用大白话列出高优先级告警（情绪/炸板率突变、高标核按钮、异动贴线、自选触发或失效位），"
            f"并对触警标的补查 `get_stock_dossier` 与 `get_news_and_catalysts` 核对催化事实与公告（严禁给出买卖建议）。"
        )
        return {"description": "半实时盘中哨兵巡检", "messages": [{"role": "user", "content": {"type": "text", "text": text}}]}

    if name == "news_catalyst_link":
        q = str(args.get("query") or "").strip()
        text = (
            f"请基于 Chilam Club 完成一次「快讯 ↔ 行情」联动研判（主题：{q or '最新全市场快讯'}）：\n"
            f"1. 调用 `get_news_and_catalysts(query={q!r}, auto_ground=True)` 拉取站内快讯流/7日滚动新闻与盘面接地结果；\n"
            f"2. 从快讯中筛出真正具备行业或个股催化价值的 2~3 条核心事实，再把提炼出的申万行业/概念传入 `get_news_and_catalysts(ground_industries=..., ground_concepts=...)` 核对站内真实行业涨跌、拥挤度、涨停梯队与 RPS 表现；\n"
            f"3. 明确区分「消息催化+盘面资金共振」与「消息利好但盘面无承接/高估拥挤」两类情况，严禁编造股票代码或给出买卖指令。"
        )
        return {"description": "快讯与行情联动研判", "messages": [{"role": "user", "content": {"type": "text", "text": text}}]}

    if name == "fundamental_deep_dive":
        sym = str(args.get("symbol") or "").strip() or "002242"
        text = (
            f"请作为严谨的基本面与估值研究员，对 `{sym}` 做一次事实体检：\n"
            f"1. 调用 `get_fundamental_valuation(symbol={sym!r}, pe_years=3, include_macro=True, include_notices=True)` 获取近8季财务三表核心指标、现金流收现质量、业绩预告、3年PE估值分位带、交易所公告与宏观ERP；\n"
            f"2. 调用 `get_news_and_catalysts(symbol={sym!r})` 与 `get_stock_dossier(symbol={sym!r})` 核对近7日事实进展与二级市场筹码/行业位置；\n"
            f"3. 按「经营增长与现金流核验 → 估值历史分位与红旗风险 → 最新公告/事实发展 → 待证伪假设与失效条件」四段汇报；对站内未收录的财报附注（如客户集中度/应收账龄）如实标明需核对财报原文，严禁编造数字。"
        )
        return {"description": "基本面与估值深度体检", "messages": [{"role": "user", "content": {"type": "text", "text": text}}]}

    raise KeyError(f"Unknown prompt: {name}")


# ==================== MCP Streamable HTTP Endpoint ====================

def _rpc_result(req_id: Any, result: Any) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


def _rpc_error(req_id: Any, code: int, message: str, data: Any = None) -> dict[str, Any]:
    err: dict[str, Any] = {"code": code, "message": message}
    if data is not None:
        err["data"] = data
    return {"jsonrpc": "2.0", "id": req_id, "error": err}


async def _handle_single_rpc(msg: dict[str, Any], base_url: str, ctx: dict[str, Any] | None = None) -> dict[str, Any] | None:
    req_id = msg.get("id")
    method = str(msg.get("method") or "")
    params = msg.get("params") if isinstance(msg.get("params"), dict) else {}

    # JSON-RPC Notification (no id)
    if method.startswith("notifications/"):
        return None

    if method == "initialize":
        req_ver = str(params.get("protocolVersion") or SUPPORTED_MCP_VERSIONS[0])
        neg_ver = req_ver if req_ver in SUPPORTED_MCP_VERSIONS else SUPPORTED_MCP_VERSIONS[0]
        return _rpc_result(req_id, {
            "protocolVersion": neg_ver,
            "capabilities": {
                "tools": {"listChanged": False},
                "resources": {"subscribe": False, "listChanged": False},
                "prompts": {"listChanged": False},
            },
            "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
            "instructions": (
                "Chilam Club A股复盘与量化投研工具站。先调用 get_market_portrait 与 get_market_regime 获取市场形象、6轴风格基因、拥挤盲区、语境锚定标的与接力温度；"
                "异动边界必须调 calc_abnormal_boundary 禁止心算；策略检验调 run_pool_event_study 并汇报最差案例；"
                "半实时宽基ETF量比/IM贴水与LSI流动性压力指数调 get_institution_radar；实时指数与ETF期权链/PCR/筹码箱体与策略规划调 get_index_options；"
                "宽基指数与个股实时分时/5分K/15分K及脉冲波段调 get_intraday_chart；可转债活跃榜与10日统计调 get_convertible_bonds；"
                "正式输出前建议用 get_methodology_and_lint(action='lint') 自检纪律。"
            ),
        })

    if method == "ping":
        return _rpc_result(req_id, {})

    if method == "tools/list":
        tools = [
            {
                "name": t["name"],
                "description": t["description"],
                "inputSchema": t["inputSchema"],
            }
            for t in agent_core.TOOL_SPECS
        ]
        return _rpc_result(req_id, {"tools": tools})

    if method == "tools/call":
        name = str(params.get("name") or "")
        arguments = dict(params.get("arguments")) if isinstance(params.get("arguments"), dict) else {}
        if name not in agent_core.TOOL_MAP:
            return _rpc_error(req_id, -32602, f"Unknown tool: {name}")
        t0 = time.monotonic()
        if name == "get_methodology_and_lint":
            act = str(arguments.get("action") or "search").strip().lower()
            tier = (ctx or {}).get("tier") or "guest"
            if act != "lint" and not arguments.get("draft_text"):
                ok_m, used_m, lim_m = agent_auth.consume_methodology_search_quota((ctx or {}).get("quota_key") or "guest:anon", tier)
                if not ok_m:
                    err_msg = f"今日方法论检索额度已达上限（{tier} {lim_m} 次/日），登录生成个人 API Key 可提升额度，或改用 action='lint' 质检。"
                    agent_auth.record_agent_call(channel="mcp", tool=name, ctx=ctx, elapsed_ms=0.5, ok=False, args=arguments, error=err_msg)
                    return _rpc_result(req_id, {
                        "content": [{"type": "text", "text": json.dumps({"ok": False, "tool": name, "error": err_msg}, ensure_ascii=False)}],
                        "isError": True,
                    })
            arguments["_caller_tier"] = tier
        try:
            result = await asyncio.to_thread(agent_core.dispatch_tool, name, arguments)
            agent_auth.record_agent_call(
                channel="mcp", tool=name, ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0,
                ok=True, result=result, args=arguments,
            )
            text = fast_json.dumps_str(result)
            return _rpc_result(req_id, {
                "content": [{"type": "text", "text": text}],
                "structuredContent": result,
                "isError": False,
            })
        except Exception as exc:
            agent_auth.record_agent_call(
                channel="mcp", tool=name, ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0,
                ok=False, args=arguments, error=f"{type(exc).__name__}: {exc}",
            )
            err_payload = {"ok": False, "tool": name, "error": f"{type(exc).__name__}: {exc}"}
            return _rpc_result(req_id, {
                "content": [{"type": "text", "text": json.dumps(err_payload, ensure_ascii=False)}],
                "isError": True,
            })

    if method == "resources/list":
        return _rpc_result(req_id, {"resources": MCP_RESOURCES})

    if method == "resources/read":
        uri = str(params.get("uri") or "")
        try:
            item = await asyncio.to_thread(_read_mcp_resource, uri, base_url)
            return _rpc_result(req_id, {"contents": [item]})
        except KeyError as exc:
            return _rpc_error(req_id, -32602, str(exc))

    if method == "prompts/list":
        return _rpc_result(req_id, {"prompts": MCP_PROMPTS})

    if method == "prompts/get":
        pname = str(params.get("name") or "")
        pargs = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
        try:
            res = _build_mcp_prompt(pname, pargs)
            return _rpc_result(req_id, res)
        except KeyError as exc:
            return _rpc_error(req_id, -32602, str(exc))

    return _rpc_error(req_id, -32601, f"Method not found: {method}")


async def endpoint_mcp(request: Request) -> Response:
    base_url = str(request.base_url).rstrip("/")
    if request.method == "GET":
        auth_err = await asyncio.to_thread(_check_agent_auth, request, consume_quota=False)
        if auth_err:
            return auth_err
        return _json_resp({
            "service": SERVER_NAME,
            "version": SERVER_VERSION,
            "transport": "streamable-http",
            "protocol_versions": list(SUPPORTED_MCP_VERSIONS),
            "tools": [t["name"] for t in agent_core.TOOL_SPECS],
            "resources": [r["uri"] for r in MCP_RESOURCES],
            "prompts": [p["name"] for p in MCP_PROMPTS],
            "llms_txt": f"{base_url}/llms.txt",
            "openai_tools_url": f"{base_url}/api/agent/v1/tools.json",
        })

    if request.method == "DELETE":
        return Response(status_code=204)

    try:
        body = await request.json()
    except Exception:
        return _json_resp(_rpc_error(None, -32700, "Parse error: invalid JSON"), status_code=400)

    # Only charge daily quota when MCP request actually invokes tools/call or resources/read
    calls_data = False
    if isinstance(body, dict) and body.get("method") in ("tools/call", "resources/read"):
        calls_data = True
    elif isinstance(body, list) and any(isinstance(x, dict) and x.get("method") in ("tools/call", "resources/read") for x in body):
        calls_data = True

    ctx, auth_err = await asyncio.to_thread(agent_auth.authorize_agent_request, request, consume_quota=calls_data)
    if auth_err:
        return auth_err

    # Support both single JSON-RPC object and batch array
    if isinstance(body, list):
        if not body:
            return _json_resp(_rpc_error(None, -32600, "Invalid Request: empty batch"), status_code=400)
        responses = []
        for item in body:
            if not isinstance(item, dict):
                responses.append(_rpc_error(None, -32600, "Invalid Request"))
                continue
            r = await _handle_single_rpc(item, base_url, ctx)
            if r is not None:
                responses.append(r)
        if not responses:
            return Response(status_code=202)
        return _json_resp(responses)

    if not isinstance(body, dict):
        return _json_resp(_rpc_error(None, -32600, "Invalid Request"), status_code=400)

    r = await _handle_single_rpc(body, base_url, ctx)
    if r is None:
        return Response(status_code=202)
    return _json_resp(r)


# ==================== Discovery & Agent REST Endpoints ====================

def endpoint_llms_txt(request: Request) -> PlainTextResponse:
    base_url = str(request.base_url).rstrip("/")
    return PlainTextResponse(_render_llms_txt(base_url), media_type="text/markdown; charset=utf-8")


def endpoint_well_known_mcp(request: Request) -> JSONResponse:
    base_url = str(request.base_url).rstrip("/")
    return _json_resp({
        "name": SERVER_NAME,
        "version": SERVER_VERSION,
        "description": "Chilam Club Agent-Native A-Share Review, Abnormal-Boundary & Regime Backtest Hub",
        "mcp_url": f"{base_url}/mcp",
        "transport": "streamable-http",
        "auth": "optional_bearer_api_key",
        "llms_txt": f"{base_url}/llms.txt",
        "openai_tools_schema": f"{base_url}/api/agent/v1/tools.json",
        "tools": [t["name"] for t in agent_core.TOOL_SPECS],
    })


def endpoint_agent_tools_schema(request: Request) -> JSONResponse:
    base_url = str(request.base_url).rstrip("/")
    return _json_resp({
        "service": SERVER_NAME,
        "version": SERVER_VERSION,
        "call_endpoint_template": f"{base_url}/api/agent/v1/call/{{tool_name}}",
        "mcp_endpoint": f"{base_url}/mcp",
        "openai_tools": agent_core.list_openai_tools(),
        "mcp_tools": [
            {"name": t["name"], "description": t["description"], "inputSchema": t["inputSchema"]}
            for t in agent_core.TOOL_SPECS
        ],
    })


async def endpoint_agent_call_tool(request: Request) -> JSONResponse:
    ctx, auth_err = await asyncio.to_thread(agent_auth.authorize_agent_request, request, consume_quota=True)
    if auth_err:
        return auth_err
    name = request.path_params["tool_name"]
    if name not in agent_core.TOOL_MAP:
        return _json_resp(
            {"ok": False, "error": f"Unknown tool: {name}", "available_tools": list(agent_core.TOOL_MAP.keys())},
            status_code=404,
        )
    try:
        raw = await request.body()
        args = json.loads(raw.decode("utf-8")) if raw.strip() else {}
        if not isinstance(args, dict):
            return _json_resp({"ok": False, "error": "Request body must be a JSON object"}, status_code=400)
    except Exception:
        return _json_resp({"ok": False, "error": "Invalid JSON body"}, status_code=400)

    t0 = time.monotonic()
    if name == "get_methodology_and_lint":
        act = str(args.get("action") or "search").strip().lower()
        tier = (ctx or {}).get("tier") or "guest"
        if act != "lint" and not args.get("draft_text"):
            ok_m, used_m, lim_m = agent_auth.consume_methodology_search_quota((ctx or {}).get("quota_key") or "guest:anon", tier)
            if not ok_m:
                err_msg = f"今日方法论检索额度已达上限（{tier} {lim_m} 次/日），登录生成个人 API Key 可提升额度，或改用 action='lint' 质检。"
                agent_auth.record_agent_call(channel="rest_call", tool=name, ctx=ctx, elapsed_ms=0.5, ok=False, args=args, error=err_msg)
                return _json_resp({"ok": False, "tool": name, "error": err_msg}, status_code=429)
        args = {**args, "_caller_tier": tier}
    try:
        res = await asyncio.to_thread(agent_core.dispatch_tool, name, args)
        agent_auth.record_agent_call(
            channel="rest_call", tool=name, ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0,
            ok=True, result=res, args=args,
        )
        return _json_resp(res)
    except Exception as exc:
        agent_auth.record_agent_call(
            channel="rest_call", tool=name, ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0,
            ok=False, args=args, error=f"{type(exc).__name__}: {exc}",
        )
        return _json_resp({"ok": False, "tool": name, "error": f"{type(exc).__name__}: {exc}"}, status_code=500)


async def endpoint_rest_market_regime(request: Request) -> JSONResponse:
    ctx, auth_err = await asyncio.to_thread(agent_auth.authorize_agent_request, request, consume_quota=True)
    if auth_err:
        return auth_err
    td = request.query_params.get("date") or request.query_params.get("trade_date")
    inc_cap = request.query_params.get("capital", "1") != "0"
    t0 = time.monotonic()
    res = await asyncio.to_thread(agent_core.get_market_regime, td, inc_cap)
    agent_auth.record_agent_call(channel="rest", tool="get_market_regime", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, result=res, args={"trade_date": td})
    return _json_resp(res)


async def endpoint_rest_themes_pools(request: Request) -> JSONResponse:
    ctx, auth_err = await asyncio.to_thread(agent_auth.authorize_agent_request, request, consume_quota=True)
    if auth_err:
        return auth_err
    td = request.query_params.get("date") or request.query_params.get("trade_date")
    pool = request.query_params.get("pool")
    theme = request.query_params.get("theme")
    limit = int(request.query_params.get("limit", "20") or 20)
    t0 = time.monotonic()
    res = await asyncio.to_thread(agent_core.get_theme_and_pools, td, pool, theme, limit)
    agent_auth.record_agent_call(channel="rest", tool="get_theme_and_pools", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, result=res, args={"trade_date": td, "pool": pool, "theme": theme})
    return _json_resp(res)


async def endpoint_rest_abnormal(request: Request) -> JSONResponse:
    ctx, auth_err = await asyncio.to_thread(agent_auth.authorize_agent_request, request, consume_quota=True)
    if auth_err:
        return auth_err
    sym = request.query_params.get("symbol")
    asof = request.query_params.get("asof")
    idx_chg = float(request.query_params.get("assume_index_chg", "0") or 0)
    daily_raw = request.query_params.get("assume_daily_chg")
    daily_chg = float(daily_raw) if daily_raw not in (None, "") else None
    inc_cand = request.query_params.get("candidates", "1") != "0"
    t0 = time.monotonic()
    res = await asyncio.to_thread(agent_core.calc_abnormal_boundary, sym, asof, idx_chg, daily_chg, inc_cand)
    agent_auth.record_agent_call(channel="rest", tool="calc_abnormal_boundary", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, result=res, args={"symbol": sym, "asof": asof})
    return _json_resp(res)


async def endpoint_rest_stock_dossier(request: Request) -> JSONResponse:
    ctx, auth_err = await asyncio.to_thread(agent_auth.authorize_agent_request, request, consume_quota=True)
    if auth_err:
        return auth_err
    sym = request.path_params["symbol"]
    inc_live = request.query_params.get("live", "0") == "1"
    inc_news = request.query_params.get("news", "0") == "1"
    inc_lhb = request.query_params.get("lhb", "0") == "1"
    t0 = time.monotonic()
    res = await asyncio.to_thread(agent_core.get_stock_dossier, sym, inc_live, inc_news, inc_lhb)
    agent_auth.record_agent_call(channel="rest", tool="get_stock_dossier", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, result=res, args={"symbol": sym})
    return _json_resp(res)


async def endpoint_rest_event_study(request: Request) -> JSONResponse:
    ctx, auth_err = await asyncio.to_thread(agent_auth.authorize_agent_request, request, consume_quota=True)
    if auth_err:
        return auth_err
    try:
        raw = await request.body()
        args = json.loads(raw.decode("utf-8")) if raw.strip() else {}
    except Exception:
        return _json_resp({"ok": False, "error": "Invalid JSON body"}, status_code=400)
    args_d = args if isinstance(args, dict) else {}
    t0 = time.monotonic()
    res = await asyncio.to_thread(agent_core.dispatch_tool, "run_pool_event_study", args_d)
    agent_auth.record_agent_call(channel="rest", tool="run_pool_event_study", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, result=res, args=args_d)
    return _json_resp(res)


async def endpoint_rest_methodology(request: Request) -> JSONResponse:
    ctx, auth_err = await asyncio.to_thread(agent_auth.authorize_agent_request, request, consume_quota=True)
    if auth_err:
        return auth_err
    tier = (ctx or {}).get("tier") or "guest"
    if request.method == "POST":
        try:
            args = await request.json()
        except Exception:
            return _json_resp({"ok": False, "error": "Invalid JSON body"}, status_code=400)
        args_d = dict(args) if isinstance(args, dict) else {}
        act = str(args_d.get("action") or "search").strip().lower()
        if act != "lint" and not args_d.get("draft_text"):
            ok_m, _, lim_m = agent_auth.consume_methodology_search_quota((ctx or {}).get("quota_key") or "guest:anon", tier)
            if not ok_m:
                err_msg = f"今日方法论检索额度已达上限（{tier} {lim_m} 次/日），登录生成个人 API Key 可提升额度。"
                agent_auth.record_agent_call(channel="rest", tool="get_methodology_and_lint", ctx=ctx, elapsed_ms=0.5, ok=False, args=args_d, error=err_msg)
                return _json_resp({"ok": False, "error": err_msg}, status_code=429)
        args_d["_caller_tier"] = tier
        t0 = time.monotonic()
        res = await asyncio.to_thread(agent_core.dispatch_tool, "get_methodology_and_lint", args_d)
        agent_auth.record_agent_call(channel="rest", tool="get_methodology_and_lint", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, result=res, args=args_d)
        return _json_resp(res)
    ok_m, _, lim_m = agent_auth.consume_methodology_search_quota((ctx or {}).get("quota_key") or "guest:anon", tier)
    if not ok_m:
        err_msg = f"今日方法论检索额度已达上限（{tier} {lim_m} 次/日），登录生成个人 API Key 可提升额度。"
        agent_auth.record_agent_call(channel="rest", tool="get_methodology_and_lint", ctx=ctx, elapsed_ms=0.5, ok=False, args={"action": "search"}, error=err_msg)
        return _json_resp({"ok": False, "error": err_msg}, status_code=429)
    args = {
        "action": "search",
        "query": request.query_params.get("q") or request.query_params.get("query"),
        "style": request.query_params.get("style"),
        "limit": int(request.query_params.get("limit", "5") or 5),
        "_caller_tier": tier,
    }
    t0 = time.monotonic()
    res = await asyncio.to_thread(agent_core.dispatch_tool, "get_methodology_and_lint", args)
    agent_auth.record_agent_call(channel="rest", tool="get_methodology_and_lint", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, result=res, args=args)
    return _json_resp(res)


async def endpoint_rest_intraday_watch(request: Request) -> JSONResponse:
    ctx, auth_err = await asyncio.to_thread(agent_auth.authorize_agent_request, request, consume_quota=True)
    if auth_err:
        return auth_err
    if request.method == "POST":
        try:
            raw = await request.body()
            args = json.loads(raw.decode("utf-8")) if raw.strip() else {}
        except Exception:
            return _json_resp({"ok": False, "error": "Invalid JSON body"}, status_code=400)
        args_d = args if isinstance(args, dict) else {}
        t0 = time.monotonic()
        res = await asyncio.to_thread(agent_core.dispatch_tool, "get_intraday_watch", args_d)
        agent_auth.record_agent_call(channel="rest", tool="get_intraday_watch", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, result=res, args=args_d)
        return _json_resp(res)
    qp = request.query_params
    args: dict[str, Any] = {
        "watchlist": qp.get("watchlist"),
        "rules": qp.get("rules"),
        "session_id": qp.get("session_id") or "default",
        "fetch_live_watchlist": qp.get("live", "1") != "0",
        "only_if_alert": qp.get("only_if_alert", "0") == "1",
        "reset_session": qp.get("reset", "0") == "1",
    }
    for qk, ak in (
        ("temp_delta", "temp_delta_threshold"),
        ("broken_rate", "broken_rate_threshold"),
        ("abnormal_room", "abnormal_room_pct"),
    ):
        if qp.get(qk) not in (None, ""):
            args[ak] = float(qp[qk])
    t0 = time.monotonic()
    res = await asyncio.to_thread(agent_core.dispatch_tool, "get_intraday_watch", args)
    agent_auth.record_agent_call(channel="rest", tool="get_intraday_watch", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, result=res, args=args)
    return _json_resp(res)


# ==================== Web UI Personal API Key & Onboarding Status ====================

async def endpoint_web_agent_status(request: Request) -> JSONResponse:
    base_url = str(request.base_url).rstrip("/")
    user = auth_web.current_user(request)
    if not user:
        ctx, _ = await asyncio.to_thread(agent_auth.authorize_agent_request, request, consume_quota=False)
        q_key = (ctx or {}).get("quota_key") or "guest:anon"
        return _json_resp({
            "logged_in": False,
            "tier": "guest",
            "quota": agent_auth.get_quota_status(q_key, "guest"),
            "tiers": agent_auth.AGENT_TIERS,
            "keys": [],
            "key_table_ready": False,
            "key_note": "未登录体验访客限 60 次/日；免费注册登录并生成个人专属密钥即可立升 200 次/日（基础会员 600 / 专业版 3000 次/日）并解锁完整方法论检索。",
            "onboarding": agent_onboarding._make_onboarding_prompts(base_url),
            "mcp_url": f"{base_url}/mcp",
            "setup_url": f"{base_url}/agent-setup.md",
            "tools_schema_url": f"{base_url}/api/agent/v1/tools.json",
            "llms_txt_url": f"{base_url}/llms.txt",
        })

    profile = await asyncio.to_thread(auth_web.build_user_profile, user)
    tier = agent_auth._tier_from_profile(profile)
    keys, ready, note = await asyncio.to_thread(agent_auth.list_user_keys, user["user_id"])
    return _json_resp({
        "logged_in": True,
        "tier": tier,
        "quota": agent_auth.get_quota_status(f"user:{user['user_id']}", tier),
        "tiers": agent_auth.AGENT_TIERS,
        "keys": keys,
        "key_table_ready": ready,
        "key_note": note,
        "onboarding": agent_onboarding._make_onboarding_prompts(base_url),
        "mcp_url": f"{base_url}/mcp",
        "setup_url": f"{base_url}/agent-setup.md",
        "tools_schema_url": f"{base_url}/api/agent/v1/tools.json",
        "llms_txt_url": f"{base_url}/llms.txt",
    })


async def endpoint_web_agent_create_key(request: Request) -> JSONResponse:
    user = auth_web.current_user(request)
    if not user:
        return _json_resp({"ok": False, "error": "请先登录账号后再生成个人密钥"}, status_code=401)
    try:
        raw = await request.body()
        body = json.loads(raw.decode("utf-8")) if raw.strip() else {}
    except Exception:
        body = {}
    name = str(body.get("name") or "我的 Agent 密钥") if isinstance(body, dict) else "我的 Agent 密钥"
    rec, err = await asyncio.to_thread(agent_auth.create_user_key, user["user_id"], name)
    if err or not rec:
        return _json_resp({"ok": False, "error": err or "创建失败"}, status_code=400)
    return _json_resp({"ok": True, "key": rec})


async def endpoint_web_agent_revoke_key(request: Request) -> JSONResponse:
    user = auth_web.current_user(request)
    if not user:
        return _json_resp({"ok": False, "error": "请先登录账号"}, status_code=401)
    key_id = request.path_params["key_id"]
    ok, msg = await asyncio.to_thread(agent_auth.revoke_user_key, user["user_id"], key_id)
    return _json_resp({"ok": ok, "message": msg}, status_code=200 if ok else 400)


async def endpoint_rest_news_catalysts(request: Request) -> JSONResponse:
    ctx, auth_err = await asyncio.to_thread(agent_auth.authorize_agent_request, request, consume_quota=True)
    if auth_err:
        return auth_err
    qp = request.query_params
    args = {
        "query": qp.get("q") or qp.get("query"),
        "keywords": qp.get("keywords"),
        "symbol": qp.get("symbol"),
        "mode": qp.get("mode") or "auto",
        "hours": int(qp.get("hours", "24") or 24),
        "auto_ground": qp.get("ground", "1") != "0",
        "limit": int(qp.get("limit", "15") or 15),
    }
    t0 = time.monotonic()
    res = await asyncio.to_thread(agent_core.dispatch_tool, "get_news_and_catalysts", args)
    agent_auth.record_agent_call(channel="rest", tool="get_news_and_catalysts", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, result=res, args=args)
    return _json_resp(res)


async def endpoint_rest_fundamental(request: Request) -> JSONResponse:
    ctx, auth_err = await asyncio.to_thread(agent_auth.authorize_agent_request, request, consume_quota=True)
    if auth_err:
        return auth_err
    qp = request.query_params
    args = {
        "symbol": qp.get("symbol"),
        "pe_years": int(qp.get("pe_years", "3") or 3),
        "include_macro": qp.get("macro", "1") != "0",
        "include_notices": qp.get("notices", "1") != "0",
        "include_gurus": qp.get("gurus", "0") == "1",
    }
    t0 = time.monotonic()
    res = await asyncio.to_thread(agent_core.dispatch_tool, "get_fundamental_valuation", args)
    agent_auth.record_agent_call(channel="rest", tool="get_fundamental_valuation", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, result=res, args=args)
    return _json_resp(res)


async def endpoint_rest_workflow(request: Request) -> JSONResponse:
    ctx, err = await asyncio.to_thread(agent_auth.authorize_agent_request, request, consume_quota=True)
    if err:
        return err
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}
    t0 = time.monotonic()
    res = await asyncio.to_thread(agent_core.dispatch_tool, "run_research_workflow", body)
    agent_auth.record_agent_call(channel="rest", tool="run_research_workflow", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, result=res, args=body)
    return _json_resp(res)


async def endpoint_rest_institution_radar(request: Request) -> JSONResponse:
    ctx, err = await asyncio.to_thread(agent_auth.authorize_agent_request, request, consume_quota=True)
    if err:
        return err
    qp = request.query_params
    args = {
        "include_rebalance": qp.get("rebalance", "0") in ("1", "true", "yes"),
        "rebalance_index": (qp.get("index") or "000300.SH").strip().upper(),
    }
    t0 = time.monotonic()
    res = await asyncio.to_thread(agent_core.dispatch_tool, "get_institution_radar", args)
    agent_auth.record_agent_call(channel="rest", tool="get_institution_radar", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, result=res, args=args)
    return _json_resp(res)


async def endpoint_rest_convertible(request: Request) -> JSONResponse:
    ctx, err = await asyncio.to_thread(agent_auth.authorize_agent_request, request, consume_quota=True)
    if err:
        return err
    qp = request.query_params
    args: dict[str, Any] = {
        "sort_by": qp.get("sort_by") or qp.get("sort") or "amount",
        "bond_class": qp.get("bond_class") or qp.get("class"),
        "min_amount_yi": float(qp.get("min_amount_yi") or qp.get("min_amount") or 0),
        "max_double_low": float(qp["max_double_low"]) if qp.get("max_double_low") not in (None, "") else None,
        "symbol": qp.get("symbol") or qp.get("q"),
        "include_patterns": qp.get("patterns", "1") != "0",
        "limit": int(qp.get("limit", "15") or 15),
    }
    t0 = time.monotonic()
    res = await asyncio.to_thread(agent_core.dispatch_tool, "get_convertible_bonds", args)
    agent_auth.record_agent_call(channel="rest", tool="get_convertible_bonds", ctx=ctx, elapsed_ms=(time.monotonic() - t0) * 1000.0, ok=True, result=res, args=args)
    return _json_resp(res)


async def endpoint_admin_agent_telemetry(request: Request) -> JSONResponse:
    user = auth_web.current_user(request)
    if not user or not user.get("is_admin"):
        return _json_resp({"ok": False, "error": "需要管理员权限"}, status_code=403)
    days = int(request.query_params.get("days", "7") or 7)
    data = await asyncio.to_thread(agent_auth.get_agent_telemetry, days)
    return _json_resp(data)


def get_agent_routes() -> list[Route]:
    return [
        *agent_onboarding.get_onboarding_routes(),
        Route("/llms.txt", endpoint_llms_txt, methods=["GET"]),
        Route("/.well-known/mcp.json", endpoint_well_known_mcp, methods=["GET"]),
        Route("/mcp", endpoint_mcp, methods=["GET", "POST", "DELETE"]),
        Route("/api/agent/v1/tools.json", endpoint_agent_tools_schema, methods=["GET"]),
        Route("/api/agent/v1/call/{tool_name:str}", endpoint_agent_call_tool, methods=["POST"]),
        Route("/api/agent/v1/market-regime", endpoint_rest_market_regime, methods=["GET"]),
        Route("/api/agent/v1/themes-pools", endpoint_rest_themes_pools, methods=["GET"]),
        Route("/api/agent/v1/abnormal", endpoint_rest_abnormal, methods=["GET"]),
        Route("/api/agent/v1/stocks/{symbol:str}/dossier", endpoint_rest_stock_dossier, methods=["GET"]),
        Route("/api/agent/v1/backtest/event-study", endpoint_rest_event_study, methods=["POST"]),
        Route("/api/agent/v1/methodology", endpoint_rest_methodology, methods=["GET", "POST"]),
        Route("/api/agent/v1/intraday/watch", endpoint_rest_intraday_watch, methods=["GET", "POST"]),
        Route("/api/agent/v1/news-catalysts", endpoint_rest_news_catalysts, methods=["GET"]),
        Route("/api/agent/v1/fundamental", endpoint_rest_fundamental, methods=["GET"]),
        Route("/api/agent/v1/workflow", endpoint_rest_workflow, methods=["POST"]),
        Route("/api/agent/v1/institution-radar", endpoint_rest_institution_radar, methods=["GET"]),
        Route("/api/agent/v1/convertible", endpoint_rest_convertible, methods=["GET"]),
        Route("/api/v2/agent/status", endpoint_web_agent_status, methods=["GET"]),
        Route("/api/v2/agent/keys", endpoint_web_agent_create_key, methods=["POST"]),
        Route("/api/v2/agent/keys/{key_id:str}", endpoint_web_agent_revoke_key, methods=["DELETE"]),
        Route("/api/v2/admin/agent-telemetry", endpoint_admin_agent_telemetry, methods=["GET"]),
    ]
