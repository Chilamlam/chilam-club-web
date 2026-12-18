---
name: chilam-a-share-review
description: 接入 Chilam Club 的 A 股结构化复盘、异动红线计算、防未来函数事件研究回测与反幻觉纪律质检工具。用于盘后复盘、个股多空研讨、题材接力推演和分市场体制策略回测。
---

# Chilam Club A 股投研与复盘 Agent Skill

本 Skill 让你的 Agent 接入 Chilam Club（本地 `http://127.0.0.1:8000` 或线上 `https://chilam.club`）的二阶结构化数据与确定性计算引擎，**避免纯行情幻觉、避免未来函数、避免异动规则心算错误**。

## 接入方式（任选其一）

### 方式 1：MCP Streamable HTTP（Claude / Cursor / Antigravity / OpenClaw / 支持 MCP 的 DeepSeek Harness）
```json
{
  "mcpServers": {
    "chilam-club": {
      "url": "http://127.0.0.1:8000/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_KEY_IF_ENABLED"
      }
    }
  }
}
```
> 本地开发未设置 `CHILAM_AGENT_API_KEY` 时可省略 `headers`。

### 方式 2：DeepSeek / OpenAI Function-Calling Harness（原生 HTTP）
1. 拉取标准 `tools` Schema：`GET http://127.0.0.1:8000/api/agent/v1/tools.json`（取 `openai_tools` 字段直接传给 DeepSeek API 的 `tools` 参数）。
2. 当模型触发 `tool_calls` 时，统一转发到：`POST http://127.0.0.1:8000/api/agent/v1/call/{tool_name}`，Body 为 JSON 参数对象。
3. 完整可直接运行的示例脚本见 `docs/agent/deepseek_harness_example.py`。

### 方式 3：命令行 CLI（适合带 Shell 工具的 Coding Agent / DeepSeek Harness）
```bash
python tools_agent_cli.py regime
python tools_agent_cli.py pools --pool pool_10am_first --limit 10
python tools_agent_cli.py abnormal --symbol 300703 --index-chg 0
python tools_agent_cli.py dossier --symbol 002242
python tools_agent_cli.py backtest --pool rps --up-min 45 --horizons 1,3,5
python tools_agent_cli.py watch --watchlist 300703,002242 --rule "300703:above=19.5,below=17.2"
python tools_agent_cli.py news --query "半导体"
python tools_agent_cli.py fundamental --symbol 002242
python tools_agent_cli.py lint --text "待检查的研报草稿..."
```
> 使用线上零依赖单文件客户端 `chilam_agent.py` 时，支持追加 `--format md` 直接输出精简 Markdown 摘要，并支持一键并发工作流 `python chilam_agent.py workflow --type daily_review --format md`。

---

## 10 大核心工具与强制工作流

1. **`get_market_regime`（第一步必调）**
   - 先定“市场天气指纹”：四维接力温度、涨跌家数与上涨占比、20 日量比、1进2/高位晋级率、Top10 主线延续重合度、融资与宽基 ETF 资金。
   - 传 `trade_date`（如 `2026-11-25`）时严格防未来函数（Point-in-Time）。

2. **`get_theme_and_pools`**
   - 获取同花顺涨停题材归因、连板天梯与冻结的 6 大晚间战法池（`pool_10am_first`、`pool_2b_pk`、`pool_ice_rebound`、`pool_ma6_pullback`、`pool_rubbing_breakout`、`pool_trend_catchup`）以及 `rps` / `breakout` / `etf`。

3. **`calc_abnormal_boundary`（严禁心算异动！）**
   - 精确推演主板/创业板 3 日偏离、10 日 100%、30 日 200% 严重异动价位红线、5 日滚动到期日、可选连续涨跌幅路径及同题材扩散同伴。
   - 不传 `symbol` 时返回全市场/高标异动扫描摘要。

4. **`get_stock_dossier`**
   - 一次拉齐单股精简全息包：行情快照、站内命中标签、历史入池与涨停轨迹、申万二级行业信号位置、异动红线摘要、关联可转债，以及可选 7 日新闻/龙虎榜。

5. **`run_pool_event_study`**
   - 对站内归档战法池运行带市场体制过滤（`up_ratio_min/max`、`limit_up_min/max`、`max_rank`）的事件研究回测，返回扣费后 T+1/T+3/T+5 胜率、均值/中位数、盈亏比、分情绪档位拆解与 `worst_5` 最差亏损案例。

6. **`get_methodology_and_lint`**
   - `action="search"`：查 181 篇复盘方法论与 5 大交易风格 Playbook 模板；
   - `action="lint"`：输出正式研报/策略结论前做反幻觉与纪律质检。

7. **`get_intraday_watch`（半实时看盘哨兵，零 Token 差分过滤）**
   - 基于 5 分钟/30 秒全市场共享快照与自选行情，自动检测：接力温度突变、炸板率飙升、昨日连板高标炸板/核按钮、严重异动贴线、盘中实时领涨行业，以及用户自选触发/失效价位。
   - **最佳实践**：配合 `python chilam_agent.py watch --watchlist ... --rule "..." --loop 300 --exit-on-alert` 后台静默巡检，只有 `should_wake_agent=true` 时才唤醒大模型向用户汇报，不浪费 Token。

8. **`get_news_and_catalysts`（快讯、官方公告与行情联动）**
   - 拉取站内实时快讯、按关键词检索 7 日滚动新闻库、抓取个股交易所官方公告（业绩/合同/增减持/问询函），并调用零幻觉 `ground_catalyst_to_market` 把新闻直接联动到真实申万行业、概念轮动、涨停梯队、RPS 与 ETF，核验消息是否被盘面资金买单。

9. **`get_fundamental_valuation`（基本面财报、PE 估值带与宏观 ERP）**
   - 面向基本面/价值/成长研究：提供个股近 8 季核心财务三表指标（营收/归母/扣非同比、ROE、毛利率、负债率、经营现金流、自由现金流估算、净现比与自动红旗体检）、业绩预告、实时 PE/PB/PS/股息率、近 3~5 年 PE(TTM) 历史分位带、官方公告，以及沪深 300 股债性价比 ERP、全球大类资产、124 个申万二级行业拥挤度与大师 13F 持仓。

10. **`run_research_workflow`（多步结构化研究工作流一键编排）**
    - 支持 `daily_review`（大盘体制 + 主线战法池 + 盘中哨兵）、`stock_deep_dive`（个股档案 + 异动红线 + 新闻催化 + 基本面估值）、`pool_audit`（策略池事件研究反幸存者偏差审计 + 体制匹配）三条并发工作流，一次返回多维事实、统一日期与网页回链。

---

## 必须遵守的研究纪律（防幻觉铁律）

- **【最高优先级】时间诚实，严禁跨日张冠李戴**：每次调用后先核对 `meta.freshness_verdict`、`meta.trade_date`、`meta.clock_time` 和 `meta.agent_warning`。若为 `stale_archive`（如本地测试环境归档未同步），必须在回答第一句明示“站内最新数据仅更新至 YYYY-MM-DD，非今日实时盘面”，严禁把旧日期数据说成“今天市场在炒什么”。
- **绝不把 `null` 当 `0`**：站内归档中缺失字段保持 `null`，禁止脑补。
- **绝不混源与偷看未来**：同花顺涨停归因不代表全概念成分；历史复盘严格止于 `trade_date`。
- **绝不报喜不报忧**：汇报任何事件研究回测时，必须一并列出**样本覆盖率、缺失价格数、交易成本假设、分体制差异和 `worst_5` 亏损案例**。
- **所有个股研讨必须包含四要素**：数据截止口径 + 触发确认条件 + 明确失效/反证条件 + 流动性/异动风险边界；禁用“主力洗盘、必涨、目标价、建议买入”等主观臆测或收益承诺表述。
