# Chilam.club 产品与工程路线图

> 更新日期：2026-12-18  
> 事实基准：基于本机 (`main @ 65e5c71`)、GitHub (`Chilamlam/chilam-club-web`) 与生产服务器 (`https://chilam.club`) 三端实测盘点制定。  
> 说明：旧的单项清单见 [TODO_ROADMAP.md](TODO_ROADMAP.md)；本文件作为当前唯一主路线图，随里程碑持续更新。

---

## 1. 当前三端基线（2026-12-18 实测）

- **主入口与架构**：React/Vite v2 + Starlette API 已正式接管 `https://chilam.club`（8 大核心页面：驾驶舱、竞价、盘面/题材、选股、复盘、自选、工具箱、管理台），腾讯云首尔主机通过 Caddy 反向代理 `127.0.0.1:8000`。
- **代码同步**：本机与 GitHub `origin/main` 均在 `65e5c71`；生产前端静态资源与本机 `web/dist`（12-16 构建）一致，选股器 Phase 1（`/api/v2/screener/meta`，5577 股宽表 + 盘中实时融合）已上线运行。
- **数据与跑批**：生产早盘（07:17）、晚间主批（18:37）、竞价定格（09:25）、盘中 30s 实时守护进程及 `server-data-backup` 自动备份均健康在线（9 大核心模块均无 `stale` / `degraded`）。
- **Agent Hub**：9 个结构化研究工具 + Streamable HTTP MCP (`/mcp`) + API Key 鉴权 + 200 次/天 Beta 配额 + JSONL 遥测均已上线，前端入口目前处于 **Dark Launch**（`SHOW_AGENT_ENTRY = false`，仅 `?agent_preview=1` 可见）。
- **已知技术债**：GitHub Actions `Review content checks` 连续失败（`tools_probe_digest.py` 仍校验旧版复盘段落名，未适配 v2 六段式简报）；`data/screener/` 未加入 `.gitignore`。

---

## 2. 阶段规划

### 阶段 0：立刻收口与止血（当前进行）

| ID | 任务 | 状态 | 目标与验收标准 |
|---|---|---|---|
| S0-01 | 建立新版 `ROADMAP.md` 并清理旧草案 | 已完成 | 已落盘本文件并移除 `HUMAN_AGENT_ROADMAP.md`。 |
| S0-02 | 补齐 `.gitignore` 规则 | 已完成 | 已将本地生成的 `data/screener/` 纳入忽略列表。 |
| S0-03 | 修复 GitHub CI 红灯 | 已完成 | 已更新 `tools_probe_digest.py` 适配 v2 六段式简报（162/162 通过），待提交推送触发 GitHub Actions 复核。 |
| S0-04 | 核对 12-17 批处理修复上线 | 待确认 | 确认 `fcddbea` / `dcb4062` / `65e5c71`（CFTC、两融、ETF 资金流重试）已同步首尔服务器并观察 1 个交易日跑批结果。 |

### 阶段 1：核心新能力从“可用”到“好用 & 可变现”（1~2 周）

| ID | 任务 | 状态 | 目标与验收标准 |
|---|---|---|---|
| S1-01 | 选股器 Phase 2 | 已完成（待发布） | 已补齐站内信号因子（今日新进 RPS、阶段新高突破、六大战法池、严重异动红线）+ 50日涨幅 + 仅看自选；新增云端方案持久化（`GET/PUT /api/v2/screener/presets`，免费 3 套 / VIP 20 套，含排序与显示列）；结果表支持勾选与批量加自选、标的站内信号徽章。 |
| S1-02 | Agent Hub 结束 Dark Launch，进入 Public Beta | 待开始 | 用真实客户端（Claude / Cursor / DeepSeek）完成盘中+盘后 9 工具端到端核验后，开启 `SHOW_AGENT_ENTRY = true` 正式放出前端入口，通过遥测跟踪留存与调用质量。 |
| S1-03 | 核心 API 元数据轻量对齐 | 待开始 | 为 `/api/v2/themes`、`/api/v2/stocks`、`/api/v2/review` 补齐顶层统一的 `trade_date` / `asof`，与驾驶舱、竞价、选股器、板块资金流保持一致。 |
| S1-04 | 盘面与搜索联动打磨 | 待开始 | 打磨「板块资金流面板」「7 天快讯智能搜索」与驾驶舱/题材页之间的跳转与筛选联动体验。 |

### 阶段 2：留存、主动提醒与运维可视（2~4 周）

| ID | 任务 | 状态 | 目标与验收标准 |
|---|---|---|---|
| S2-01 | 主动预警与推送补全 | 待开始 | 在现有 WxPusher + 每日邮件基础上，补齐自选股异动触发、极端情绪预警（如跌停潮/破万亿）及可选飞书/企微 Webhook（承接原 `TODO_ROADMAP.md` 遗留项）。 |
| S2-02 | 研究—自选—复盘闭环打通 | 待开始 | 选股器/战法池候选支持一键加入次日复盘计划，自动记录 T+1 / T+5 跟踪表现。 |
| S2-03 | 管理台生产健康总览 | 待开始 | 在 `/admin` 直接展示服务器 `batch / morning / health / backup` 状态与 Agent 调用遥测，无需 SSH 即可巡检全链路健康。 |

### 阶段 3：长期演进（数据驱动，按真实反馈排期）

| ID | 任务 | 状态 | 目标与验收标准 |
|---|---|---|---|
| S3-01 | 旧 Streamlit 正式退役 | 待开始 | 盘点 `api/` 与 `run_daily.py` 对 `app.py`/`pages/` 的残留引用，确认无运行时依赖后停用 8501 端口，释放服务器内存。 |
| S3-02 | Agent 进阶生态 | 待开始 | 依据 Public Beta 后的真实调用数据，再决定是否建设“可保存 Agent 工作流”或“用户本地持仓 Connector”。 |

---

## 3. 维护原则

- **以生产事实为准**：状态变更必须基于代码、测试或公网/服务器可复核结果，不凭旧文档推断。
- **小步快跑**：每个任务保持明确验收标准，完成后及时更新状态表。
