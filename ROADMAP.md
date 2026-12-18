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
| S0-04 | 核对 12-17 批处理修复上线 | 已完成 | 已 SSH 实测首尔主机，确认 `20261217-65e5c71` 已在线且随后已原子切流至 `20261218-ac4a804`。 |

### 阶段 1：核心新能力从“可用”到“好用 & 可变现”（1~2 周）

| ID | 任务 | 状态 | 目标与验收标准 |
|---|---|---|---|
| S1-01 | 选股器 Phase 2 | 已完成 | 已推送 `5193422`：站内信号因子、仅看自选、云端方案持久化（免费 3 套 / VIP 20 套）、批量加自选与标的信号徽章。 |
| S1-02 | Agent Hub 结束 Dark Launch，进入 Public Beta | 已完成 | 已完成公网 9 工具 + MCP 端到端实测（10/10 200 OK），已开启 `SHOW_AGENT_ENTRY = true` 正式放出前端入口。 |
| S1-03 | 核心 API 元数据轻量对齐 | 已完成 | 已为 `/api/v2/themes`、`/api/v2/stocks`、`/api/v2/review` 补齐顶层统一的 `trade_date` 与 `asof` 字段。 |
| S1-04 | 盘面与搜索联动打磨 | 已完成 | 已打通：资金流明细表领涨股直通个股研究抽屉、资金流板块一键带入条件选股器（`?concept=` / `?sw_l2=`）、Ctrl+K 搜索概念/行业快捷直达资金流（`?scope=&q=`）与选股器。 |

### 阶段 2：留存、主动提醒与运维可视（已完成）

| ID | 任务 | 状态 | 目标与验收标准 |
|---|---|---|---|
| S2-01 | 主动预警与推送补全 | 已完成 | 新增 [api/alerts.py](api/alerts.py) 与 `/api/v2/member/alerts*`（支持飞书 / 企业微信 / 钉钉官方 HTTPS 白名单 Webhook、自选涨跌/异动红线/全市场普跌与成交额预警阈值、触发预览与一键测试推送），并在「会员与推送」页上线自助配置 UI。 |
| S2-02 | 研究—自选—复盘闭环打通 | 已完成 | 新增 `/api/v2/review/plans` 云端/本地双同步，支持从条件选股与晚间战法池一键加入「我的次日复盘跟踪清单」，自动拉取实时/收盘价计算入池后 T+N 涨跌幅，并支持触发/失效条件与状态管理。 |
| S2-03 | 管理台生产健康总览 | 已完成 | 新增 `/api/v2/admin/ops-health` 并在 `/admin` 上线「生产健康 & 遥测」Tab，集中展示当前 Release、9 大模块与选股宽表新鲜度、服务器 `batch/morning/health/backup` 状态及近 7 日 Agent 调用遥测。 |

### 阶段 3：长期演进（已完成）

| ID | 任务 | 状态 | 目标与验收标准 |
|---|---|---|---|
| S3-01 | 旧 Streamlit 正式退役 | 已完成 | 已核验 `api/`、`run_daily.py`、`daily_*.py` 对旧 Streamlit 页面/模块运行时依赖为 0；首尔生产主机 `chilam.service`（8501）已确认 `inactive` 且 `disabled`，Caddy 仅反代 v2 `127.0.0.1:8000`，内存可用 2.28 GiB。 |
| S3-02 | Agent 进阶生态 | 已完成 | 上线 Agent Hub Tool #10 `run_research_workflow`（MCP + `POST /api/agent/v1/workflow`），提供 `daily_review` / `stock_deep_dive` / `pool_audit` 三条并发多步结构化研究工作流与网页档案回链。 |

---

## 3. 维护原则

- **以生产事实为准**：状态变更必须基于代码、测试或公网/服务器可复核结果，不凭旧文档推断。
- **小步快跑**：每个任务保持明确验收标准，完成后及时更新状态表。
