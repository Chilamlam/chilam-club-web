# 量化研究台

2026-12-07操作路径重构：固定导航为市场总览、题材研究、个股筛选、复盘计划，另设工作台和自选跟踪；期货期权、海外市场、资讯工具放在“其他市场与工具”。进入研究组件时保留主站侧栏，右侧只显示当前任务的视图。原“补充研究”拆回所属任务，26个原路由和15个研究视图均保留。

唯一导航配置是开发源 `server/workflow.json`，同步至 `quantplay/server/workflow.json`。主站 `navigation.py` 和独立台 `build_shell.py` 都读此配置。主站URL可用 `?view=🔬 量化研究台&research_tab=Ladder&research_date=2026-12-04` 打开具体页面和日期；旧view参数仍然有效。

返回按钮恢复之前的任务、视图及研究日期；研究表格的搜索、排序、板块/题材筛选与分页存当前浏览器会话，重置按钮恢复默认条件。组件跨页链接同步主站选中状态，过期桥接导航不能覆盖较新的主站命令。研究日期控制研究组件，其他数据页按自身数据日期展示。

页面内容已按用途拆分：竞价看昨涨停开盘承接，梯队看连板阶梯与同股晋级，异动看窗口阈值与公告，图鉴看各题材三个维度的代表股。四页默认指标、列、筛选和样本各自配置。情绪、复盘、观点分别展示情绪剖面、今昨核对、待复核笔记，不再重复股票大表；CSV按页面内容导出。复盘目录不会再触发Tab跳转。

“主线跟踪”新增周期图、题材深度、节点日历、题材明细四视图：10/20/60交易日的逐日归因与行情，市场指标条、代表股收益线、题材热图、状态公式、日期下钻、相关新闻与原文入口、未来会议和经济日程、题材/类型/关键词筛选。新闻是标题关联，不认定涨停因果；日历保留采集时间，源端未提供首次发布时间。

业务源在quantplay-local，运行 `python -X utf8 server/sync_to_chilam.py` 同步本目录quantplay包，然后重启Streamlit。运行不依赖兄弟目录或8600。数据请求经服务端只读桥接，凭据不进浏览器。

真实配置：QP_TUSHARE_TOKEN或TUSHARE_TOKEN放环境或Streamlit secrets，兼容主站已有的`[db].TUSHARE_TOKEN`；环境变量优先。QP_DATA_PROVIDER默认real。QP_CACHE_DIR需可写，生产用/var/lib/chilam/quantplay-cache；页面和collector共用。私有token和缓存不进入发布manifest。

已取得：日线/复权/自由流值、开盘啦和同花顺归因、异动公告、腾讯日期核验指数/股票分钟。Tushare分钟限频，公开分钟需按日归档，历史缺失不以最新替代。竞价过程未取得；期权无盘口/IV/Greeks；美股限频可能未就绪。事实报告未调用LLM；研究观点存当前浏览器。

偏离采用复权区间收益减分类指数收益、枚举10/30交易日窗口，严重公告次日重置是假设（未核验停复牌）。普通异动次数是模拟；触线天数不是安全天数。当前概念成员不是历史时点成员。

部署文件：deploy/chilam.service加入共享缓存环境，deploy/chilam-research.service和timer提供收盘采集。collector支持 `python -m quantplay.server.collect_research --minutes --themes --secrets-file /etc/chilam/secrets.toml`，兼容顶层和`[db]`下的Tushare键。按既有release流程先在服务器验证，再切换版本并启用定时采集。

本地检查：`python -X utf8 -m unittest tests.test_quantplay tests.test_navigation tests.test_review_runtime`；`git diff --check`。源项目另有97接口、smoke、39个数据测试、38布局场景、23交互场景和17项主站真实联调。业务区别与题材工作区检查同时通过HTTP与主站组件执行。97/97是契约完整性，不是97个真实数据集。

详细交接、字段公式、已知限制、验证与部署说明在开发源docs/。生产版本以服务器`RELEASE_COMMIT`为准；应用代码回滚保留共享数据与凭据。

客户可从侧栏“产品反馈”提交意见，研究台反馈自动包含任务、视图和研究日期；后台已有反馈收件箱。发布验收不提交真实测试反馈、不触发客户推送。

导航专项验收：`node server/verify_navigation.js`，包含任务导航、返回、URL、研究日期、筛选恢复、组件与原生页往返和手机布局。

2026-12-07视觉统一：`assets/site_design_system.css` 与研究台 `design_system.css` 使用相同色彩、字体和圆角。主站保留固定侧栏和任务视图；组件隐藏内部导航，只保留数据工具栏。样式和业务脚本链接带内容哈希，修改后须重新生成shell并同步。
