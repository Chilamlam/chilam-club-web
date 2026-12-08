# AI 复盘的 MiniMax 接入

2026-12-08。将复盘答卷的模型调用与数据读取、答卷校验、归档、页面展示分开；生产配置选择 MiniMax，原 DeepSeek 配置仍可显式选择。

## 模型与频率

- 生产模型：`MiniMax-M4`，`reasoning_effort=medium`。任务为每天收盘后基于已发布站内数据生成一份结构化答卷，不随看盘页面每5分钟调用。
- 使用 OpenAI 兼容 Chat Completions，中国区地址 `https://api.minimax.cn/v1`；海外账户可显式配置 `https://api.minimax.io/v1`。
- M4 强制开启思考，省略思考档位会默认 max；本实现显式选 medium，上限12,288输出token（包含思考），连接/读取超时分别10/180秒。仅保存最终JSON、模型名、用量与耗时，不保存或展示思考过程。
- 同日数据库重试复用已校验的归档，不再次请求模型。限额返回75、配置/认证错误返回78，当前批次不立即重试；普通连接/服务错误保留编排器原有两次上限。
- 使用订阅Key不会自动回退到DeepSeek或按量付费Key。套餐仍有共享用量和速率限制，并非无限调用；官方建议生产工作负载用按量付费，本次按用户选择用于低频收盘复盘。

## 服务端配置

生产调度器读取 `/etc/chilam/batch-secrets.json`，以下值均为字符串：

| 配置名 | 生产值 |
| --- | --- |
| REVIEW_AI_PROVIDER | minimax |
| MINIMAX_API_BASE | https://api.minimax.cn/v1 |
| MINIMAX_MODEL | MiniMax-M4 |
| MINIMAX_REASONING_EFFORT | medium |
| MINIMAX_API_KEY | 仅服务端保存用户提供的订阅Key |

密钥不放Git、前端组件、测试夹具或归档；异常日志不输出响应正文、请求头或凭据。模型API地址仅接受官方区域地址，禁止携带凭据跨域重定向。

## 数据与质量

保留原有交易日约束、唯一站内数据依据、选项集合和文字检查。多选题只规范中英文分隔符或列表表示，各项仍必须逐字匹配选项。空结果、错误模型、截断、非法JSON或未达答卷质量条件均不覆盖已有答卷。文件先原子落盘，再幂等写入 `review_ai_answers`，页面从已有权限入口读取。

真实答卷暴露了旧上下文的题材选项错配：AI使用近10日榜单，用户表单使用当日涨幅榜。两边现统一调用 `daily_sector_rows`；缺少指数走势、平台位置等依据时仍允许“无法判断”，不能将格式完整等同于市场数据完备。

## 验证记录

- 服务端用新Key读取模型列表成功，包含MiniMax-M4。
- 首次真实12/07数据试生成成功：HTTP200、89.11秒、完整停止；发现多选分隔符和文字题输出格式差异，已针对性修正提示与规范化。
- 修正后第二次真实生成：141.884秒，13道可由AI作答的题全部通过，校验问题为0；输入6,143 token、输出11,636 token（含思考），合计17,779 token。
- 本地完整回归438项通过（6项按运行环境跳过），复盘/摘要/情绪探针通过，原创框架97/97端点与smoke通过。
- 最终模型调用、校验、发布与GitHub CI结果在上线后补充。

## 官方依据

- [MiniMax OpenAI兼容接口](https://platform.minimax.cn/docs/api-reference/text-openai-api)
- [M Plan 模型、额度与使用说明](https://platform.minimax.cn/docs/m-plan/faq)
