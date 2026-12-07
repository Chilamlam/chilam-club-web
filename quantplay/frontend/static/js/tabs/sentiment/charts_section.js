// 图表区 — render() 图表调度 / zoom 控件 / 龙种表 / 图表级别 Tab（R1 Phase 6 从 tab_sentiment.js 模块 D+F 原样迁出）
// 模式与其他 sentiment/ 拆分模块同构：壳在 render() 头部调 ChartsSection.render(data, ctx)，
// setTimeout 内调 ChartsSection.initLevelTabs()；本模块不碰 BaseTab——图表渲染经
// ctx.renderChart / ctx.getChartKey 回壳转发（方案 §四 耦合点约定）。
//
// 搬家军规（R1 方案 §二）：逐行原样迁移——
// - SentimentTab.prototype.render 本体留壳，只变薄为调度（原 hot_concept_popup monkey-patch 约束已于 R1.5-P7 解除，改显式调用）
// - 概念雷达块 / sector 内容路由不属于本模块，仍在壳 render() 内、于本模块 render 之后执行
//   （迁出块彼此容器独立：fly-dragons / 日内拉升题材 移到雷达与 sector 内容之前执行，无交叉依赖）
// - localStorage key（sentiment-chart-level）/ DOM id 一个不变
//
// 对外接口（壳调用点一一对应）：
//   render(data, ctx)    壳 render() 头部调用（原 render 图表调度区 + 龙种表）
//   initLevelTabs()      render() setTimeout 内调用（原 _initChartLevelTabs，内部幂等）
window.ChartsSection = (function () {
    'use strict';

    var _ctx = null;    // 壳上下文（renderChart / getChartKey），render 时注入；点击回调经它渲染

    // ====== 状态（原 SentimentTab 实例变量原样迁入） ======
    // 图表级别 Tab（多日图 / 日内图）：localStorage 读取从构造器提前到脚本加载时，
    // 首个读方 _initChartLevelTabs 远在其后且中间无写方，行为等价。
    var _chartLevelStorageKey = 'sentiment-chart-level';
    var _validChartLevels = ['多日图', '竞价解读', '日内图', '概念雷达', '关注概念'];
    var _savedChartLevel = localStorage.getItem(_chartLevelStorageKey);
    // 2026-10-09 该 Tab 由「盘前关注」改名「竞价解读」，旧选择沿用
    if (_savedChartLevel === '盘前关注') _savedChartLevel = '竞价解读';
    // 2026-10-13 删掉「概念资金流」「概念反查」两个 Tab（概念反查挪到个股 K 线弹窗右上角），上次停在那里的回到多日图
    // 2026-10-19 删掉「盘前新催化」Tab（新催化日报只留在后端给终极复盘当材料），上次停在那里的同样回到多日图
    var _currentChartLevel = _validChartLevels.indexOf(_savedChartLevel) >= 0
        ? _savedChartLevel : '多日图';
    if (_savedChartLevel !== _currentChartLevel) {
        localStorage.setItem(_chartLevelStorageKey, _currentChartLevel);
    }
    var _chartLevelTabsInitialized = false;
    // 龙种表只走 V2（DragonsV2Panel）——老 DataFrameViewer 渲染路径、_dragonMode 切换态、
    // localStorage 迁移垫片已全部物理删除（2026-07-10 走查Q7-3，观察期随 Q5 提前结束）。
    var _dragonModeTabsInited = false;
    // R6-P2：级别数据缓存（切级别 stale-while-revalidate）+ 在途去重（§五B）
    var _levelDataCache = {};   // {级别: 上次该级别完整 data}
    var _levelInflight = {};    // {级别: true} 同级别在途请求去重
    var _multiDaySettings = null;
    // 多日图九张图是 P2（S1 第 3 条）：滚出视野时主轮询不取，重新滚进视野时数据超过门槛再补取。
    // 新鲜度与可见性跟踪在 chart_level_freshness.js；模块缺席时按「可见、不新鲜」处理（= 旧行为）。
    var _dayWatch = null;

    function _levelIdentity() {
        var tradeDate = _ctx ? (_ctx.getTradeDate() || '') : '';
        var replay = window.QP && window.QP.replaySignature ? window.QP.replaySignature() : 'off';
        return tradeDate + '::' + replay;
    }

    function _markLevelFetched(level) {
        if (window.ChartLevelFreshness) window.ChartLevelFreshness.mark(level, _levelIdentity());
    }

    function _isLevelFresh(level, maxAgeMs) {
        return !!window.ChartLevelFreshness
            && window.ChartLevelFreshness.isFresh(level, _levelIdentity(), maxAgeMs);
    }
    // 切 tab 布局稳定：锚定 + 按需高度补偿（运行时精确测量缺口，零跳变、零常驻留白、零魔法常量）

    /**
     * 首行三块：整体情绪指标表、全市场涨跌分布与涨跌停（两张图同一个面板）。主轮询每轮调；「情」「简」开关切换时也调
     * （mood_ref_switch.js，四个页面共用；收起、简版期间对应的块不取数，切回来立即补）。
     */
    function _renderSummaryBand() {
        const tabRoot = document.getElementById('sentiment-tab');
        const getContainer = (id) => tabRoot ? tabRoot.querySelector(`#${id}`) : null;

        // 渲染全市场情绪数据
        // S6-2：前端渲染（纯读 Metric 表，北极星=monitor 不加载额外 OmniDayK）。
        // 链路：MoodSummaryPanel 独立 fetch /api/mood_summary JSON + 前端 StockTableRenderer 渲染 + WiFi 图标。
        // 老 HTML 兜底（data.MoodSummary_rt）已删（2026-07-10 走查Q6：不维护双链路，失败展示空态）。
        const moodSummaryContainer = getContainer('mood-summary-container');
        if (moodSummaryContainer) {
            if (window.MoodSummaryPanel && typeof window.MoodSummaryPanel.render === 'function') {
                // 异步 fetch + 渲染（不阻塞其他图表）
                var _msCtx = { getTradeDate: _ctx.getTradeDate };
                window.MoodSummaryPanel.render(_msCtx).catch(function (e) {
                    console.error('[MoodSummaryPanel] 渲染失败:', e);
                    moodSummaryContainer.innerHTML = '<div style="padding: 20px; text-align: center; color: #666;">全市场情绪数据加载失败，下轮自动重试</div>';
                });
            } else {
                moodSummaryContainer.innerHTML = '<div style="padding: 20px; text-align: center; color: #666;">全市场情绪数据加载中...</div>';
            }
        }

        // 首屏右侧市场横截面独立取数；root 不存在即处于旧版开关分支，零行为变化。
        if (document.getElementById('sentiment-market-overview')
                && window.MarketOverviewPanel) {
            window.MarketOverviewPanel.render({
                getTradeDate: _ctx.getTradeDate,
                onActiveReasonClick: function (row) {
                    if (window.ConceptSection && ConceptSection.openActiveReason) {
                        ConceptSection.openActiveReason(row, _ctx);
                    }
                },
            });
        }
    }

    // 「情」「简」开关切换（可能是在别的页面点的）：整体情绪页在前台就立即补画首行
    if (window.MoodRefSwitch) {
        window.MoodRefSwitch.onChange(function () {
            const tab = document.getElementById('sentiment-tab');
            if (_ctx && tab && tab.offsetParent !== null) _renderSummaryBand();
        });
    }

    /** render() 图表调度区（原 SentimentTab.render 头部图表块 + 龙种表原样迁入） */
    function _renderCharts(data) {
        const tabRoot = document.getElementById('sentiment-tab');
        const getContainer = (id) => tabRoot ? tabRoot.querySelector(`#${id}`) : null;

        _renderSummaryBand();

        // R6-P2：13 张级别图表抽出为 _renderLevelCharts（主轮询与切级别拉取共用）。
        // data 只含当前级别字段（后端 chart_level 按需下发），隐藏级别 if 守卫自动跳过 → 隐藏级别不再 setOption。
        _renderLevelCharts(data);

        // 独立接口的级别也随主轮询刷新；只调当前可见面板，不另起常驻计时器。
        if (_currentChartLevel === '竞价解读' && window.AiMarketReadPanel) {
            window.AiMarketReadPanel.render(
                getContainer('chart-level-ai-read-content'), _ctx.getTradeDate() || '');
        }
        if (_currentChartLevel === '关注概念' && data.WatchedConceptRadar_rt) {
            _levelDataCache['概念雷达'] = {ConceptRadar_rt: data.WatchedConceptRadar_rt};
            _renderWatchedConcepts();
        }

        // 渲染前排龙种表（V2 唯一路径：DragonsV2Panel，真 C 裸 JSON + 前端 QP_SU 着色；
        // 老 DataFrameViewer 路径已删——2026-07-10 走查Q7-3）
        const flyDragonsContainer = getContainer('fly-dragons-container');

        _initDragonModeTabs(flyDragonsContainer);

        // 同步 visibility：主轮询每轮兜底对齐；V2 面板在 title bar 自建按钮，隐藏静态 HTML 老按钮
        const v2Root = document.getElementById('dragons-v2-container');
        flyDragonsContainer.style.display = 'none';
        if (v2Root) v2Root.style.display = 'block';
        var mdTrendBtn = document.getElementById('market-dragon-trend-btn');
        if (mdTrendBtn) mdTrendBtn.style.display = 'none';
        if (window.DragonsV2Panel) {
            DragonsV2Panel.render({ getTradeDate: _ctx.getTradeDate });
        }

        // R6-P2：缓存当前级别数据供切级别 stale-while-revalidate（主轮询 data 即当前级别）
        if (_currentChartLevel) _levelDataCache[_currentChartLevel] = data;
    }

    /** R6-P2：级别图表渲染（主轮询与切级别拉取共用）。
     *  data 只含当前级别字段（后端 chart_level 按需下发），隐藏级别字段缺失 → if 守卫跳过，不 setOption。
     *  切级别拉取回来只调本函数重渲染图表，不碰常驻块（龙种表等），避免 DataFrameViewer 重建丢状态。 */
    function _renderLevelCharts(data) {
        const tabRoot = document.getElementById('sentiment-tab');
        const getContainer = (id) => tabRoot ? tabRoot.querySelector(`#${id}`) : null;

        // ====== 渲染日内级别 Tab 图表 ======
        // 全市场量能：新版在首屏常驻，旧版仍在日内图；模板保证容器 ID 全页唯一。
        const allMarketTurnoverSumAndDiffChartContainer = getContainer('AllMarketTurnoverSumAndDiffChart-container');
        const isTurnoverDataValid = data.AllMarketTurnoverSumAndDiffChart_Web
            && typeof data.AllMarketTurnoverSumAndDiffChart_Web === 'object';
        if (allMarketTurnoverSumAndDiffChartContainer && isTurnoverDataValid) {
            _ctx.renderChart(
                'allMarketTurnoverSumAndDiffChartSentiment',
                allMarketTurnoverSumAndDiffChartContainer,
                data.AllMarketTurnoverSumAndDiffChart_Web,
                _ctx.getChartKey('allMarketTurnoverSumAndDiffChart')
            );
            if (window.MarketOverviewPanel && MarketOverviewPanel.syncSizes) {
                setTimeout(MarketOverviewPanel.syncSizes, 0);
            }
        }

        // ── 涨停金额数量 / 连板梯队 三件套 ──
        const lineUiIntradayZtAmountCntContainer = getContainer('LineUiIntradayZtAmountCnt-container');
        if (lineUiIntradayZtAmountCntContainer && data.json_LineUi_IntradayZtAmountCnt) {
            _ctx.renderChart('lineUiIntradayZtAmountCntSentiment', lineUiIntradayZtAmountCntContainer,
                data.json_LineUi_IntradayZtAmountCnt, _ctx.getChartKey('lineUiIntradayZtAmountCnt'));
        }
        const lineUiDaysZtAmountCntContainer = getContainer('LineUiDaysZtAmountCnt-container');
        if (lineUiDaysZtAmountCntContainer && data.json_LineUi_DaysZtAmountCnt) {
            _ctx.renderChart('lineUiDaysZtAmountCntSentiment', lineUiDaysZtAmountCntContainer,
                data.json_LineUi_DaysZtAmountCnt, _ctx.getChartKey('lineUiDaysZtAmountCnt'));
        }
        const barUiLbZtAmountContainer = getContainer('BarUiLbZtAmount-container');
        if (barUiLbZtAmountContainer && data.json_BarUi_LbZtAmount) {
            _ctx.renderChart('barUiLbZtAmountSentiment', barUiLbZtAmountContainer,
                data.json_BarUi_LbZtAmount, _ctx.getChartKey('barUiLbZtAmount'));
        }
        const barUiZtCntAndHeightContainer = getContainer('BarUiZtCntAndHeight-container');
        if (barUiZtCntAndHeightContainer && data.json_BarUi_ZtCntAndHeight) {
            _ctx.renderChart('barUiZtCntAndHeightSentiment', barUiZtCntAndHeightContainer,
                data.json_BarUi_ZtCntAndHeight, _ctx.getChartKey('barUiZtCntAndHeight'));
        }

        // 渲染日内主力流入折线图（在日内级别 tab 中）
        const lineUiIntradayThemeStrengthContainer = getContainer('LineUiIntradayThemeStrength-container');
        if (lineUiIntradayThemeStrengthContainer && data.json_line_ui_日内主力流入图_rt) {
            _ctx.renderChart(
                'lineUiIntradayThemeStrengthChartSentiment',
                lineUiIntradayThemeStrengthContainer,
                data.json_line_ui_日内主力流入图_rt,
                _ctx.getChartKey('lineUiIntradayThemeStrengthChart')
            );
        }

        // 渲染日内题材强度折线图（在日内主力流入图正下方）
        const lineUiIntradayThemeStrengthV3Container = getContainer('LineUiIntradayThemeStrengthV3-container');
        if (lineUiIntradayThemeStrengthV3Container && data.json_line_ui_日内题材强度图_rt) {
            _ctx.renderChart(
                'lineUiIntradayThemeStrengthV3ChartSentiment',
                lineUiIntradayThemeStrengthV3Container,
                data.json_line_ui_日内题材强度图_rt,
                _ctx.getChartKey('lineUiIntradayThemeStrengthV3Chart')
            );
        }

        // 渲染日内级别 tab 内的题材强股数分钟线图（2026-07-12 从柱状图改为线图，新 key 与旧柱状图并存）
        const barUiConceptIntradayStrongCntMinuteDayTabContainer = getContainer('BarUiConceptIntradayStrongCnt-Minute-V3-DayTab-container');
        if (barUiConceptIntradayStrongCntMinuteDayTabContainer && data.json_bar_ui_ConceptIntradayStrongCnt_Minute_Line_rt) {
            _ctx.renderChart(
                'barUiConceptIntradayStrongCntMinuteChartDayTabSentiment',
                barUiConceptIntradayStrongCntMinuteDayTabContainer,
                data.json_bar_ui_ConceptIntradayStrongCnt_Minute_Line_rt,
                _ctx.getChartKey('barUiConceptIntradayStrongCntMinuteChartDayTab')
            );
        }

        // 渲染全市场赚亏钱效应图表
        const barUiMarketEarnLossContainer = getContainer('BarUiMarketEarnLoss-container');
        if (barUiMarketEarnLossContainer && data.json_bar_ui_全市场赚亏钱效应_rt) {
            _ctx.renderChart(
                'barUiMarketEarnLossChartSentiment',
                barUiMarketEarnLossContainer,
                data.json_bar_ui_全市场赚亏钱效应_rt,
                _ctx.getChartKey('barUiMarketEarnLossChart')
            );
        }

        // 渲染3日大涨大跌数图表
        const barUiCnt3DaysBigPctUpDownContainer = getContainer('BarUiCnt3DaysBigPctUpDown-container');
        if (barUiCnt3DaysBigPctUpDownContainer && data.json_bar_ui_3日大涨大跌数_rt) {
            _ctx.renderChart(
                'barUiCnt3DaysBigPctUpDownChartSentiment',
                barUiCnt3DaysBigPctUpDownContainer,
                data.json_bar_ui_3日大涨大跌数_rt,
                _ctx.getChartKey('barUiCnt3DaysBigPctUpDownChart')
            );
        }

        // 渲染概念赚钱效应图表
        const barUiConceptTopEarnContainer = getContainer('BarUiConceptTopEarn-container');
        if (barUiConceptTopEarnContainer && data.json_bar_ui_概念赚钱效应_rt) {
            TabChartRenderer.renderConceptEarnLossChart(
                barUiConceptTopEarnContainer,
                data.json_bar_ui_概念赚钱效应_rt,
                true,
                'SentimentEarn',
                _ctx.getChartKey('barUiConceptEarnLossEarn')
            );
        }

        // 渲染概念亏钱效应图表
        const barUiConceptTopLossContainer = getContainer('BarUiConceptTopLoss-container');
        if (barUiConceptTopLossContainer && data.json_bar_ui_概念亏钱效应_rt) {
            TabChartRenderer.renderConceptEarnLossChart(
                barUiConceptTopLossContainer,
                data.json_bar_ui_概念亏钱效应_rt,
                false,
                'SentimentLoss',
                _ctx.getChartKey('barUiConceptEarnLossLoss')
            );
        }

        // 渲染偏离前排趋势图图表
        const barUiConceptTopAbnCtnContainer = getContainer('BarUiConceptTopAbnCtn-container');
        if (barUiConceptTopAbnCtnContainer && data.json_bar_ui_ConceptTopAbnCtn_rt) {
            TabChartRenderer.renderConceptTopAbnCtnChart(
                barUiConceptTopAbnCtnContainer,
                data.json_bar_ui_ConceptTopAbnCtn_rt,
                'barUiConceptTopAbnCtnChartSentiment',
                _ctx.getChartKey('barUiConceptTopAbnCtnChart')
            );
        }

        // 渲染九转题材数量图表
        const barUiNineTurnContainer = getContainer('BarUiNineTurn-container');
        if (barUiNineTurnContainer && data.json_bar_ui_NintTurnCtn) {
            TabChartRenderer.renderConceptTopAbnCtnChart(
                barUiNineTurnContainer,
                data.json_bar_ui_NintTurnCtn,
                'barUiNineTurnChartSentiment',
                _ctx.getChartKey('barUiNineTurnChart')
            );
        }

        // ── 无数据清场（2026-07-10 推全线上修复）──
        // 上面各图的 if 守卫在字段 falsy 时静默跳过 → 切历史日期且后端明确返回 null（无数据/
        // 生成失败）时，屏上会残留上一视图（如实时=今天）的旧图，日期完全对不上、极具误导性。
        // 这里对"字段已下发但为 null"的多日图统一清场：销毁旧实例 + 画"当日无数据"占位。
        // 字段 undefined = 该级别本次未下发（R6-P2 按需下发），保持现状不动。
        const GHOST_HTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;min-height:160px;color:#999;font-size:20px;font-weight:bold;">当日无数据</div>';
        [
            ['json_bar_ui_全市场赚亏钱效应_rt', 'BarUiMarketEarnLoss-container', 'barUiMarketEarnLossChart'],
            ['json_bar_ui_3日大涨大跌数_rt', 'BarUiCnt3DaysBigPctUpDown-container', 'barUiCnt3DaysBigPctUpDownChart'],
            ['json_bar_ui_概念赚钱效应_rt', 'BarUiConceptTopEarn-container', 'barUiConceptEarnLossEarn'],
            ['json_bar_ui_概念亏钱效应_rt', 'BarUiConceptTopLoss-container', 'barUiConceptEarnLossLoss'],
            ['json_bar_ui_ConceptTopAbnCtn_rt', 'BarUiConceptTopAbnCtn-container', 'barUiConceptTopAbnCtnChart'],
            ['json_bar_ui_NintTurnCtn', 'BarUiNineTurn-container', 'barUiNineTurnChart'],
            ['json_LineUi_DaysZtAmountCnt', 'LineUiDaysZtAmountCnt-container', 'lineUiDaysZtAmountCnt'],
            ['json_BarUi_LbZtAmount', 'BarUiLbZtAmount-container', 'barUiLbZtAmount'],
            ['json_BarUi_ZtCntAndHeight', 'BarUiZtCntAndHeight-container', 'barUiZtCntAndHeight'],
        ].forEach(function (t) {
            var field = t[0], containerId = t[1], keyName = t[2];
            if (!(field in data) || data[field]) return;   // 未下发 / 有数据 → 上面原逻辑已处理
            var c = getContainer(containerId);
            if (!c) return;
            try {
                if (typeof ChartManager !== 'undefined' && _ctx) ChartManager.destroyChart(_ctx.getChartKey(keyName));
            } catch (_) { /* 旧实例不存在时忽略 */ }
            c.innerHTML = GHOST_HTML;
        });

        // 多日图九张图的绘图区左右对齐（隐藏级别内的图自动跳过）
        if (window.MultiDayChartAlign) {
            window.MultiDayChartAlign.align(getContainer('chart-level-day-content'));
        }
    }

    /** R6-P3：渲染某级别完整载荷 = 13 图 + 概念雷达（雷达渲染在壳，经 ctx.renderRadar 转发）。
     *  切级别显缓存 / 切级别拉取回来共用；主轮询的雷达由壳 render() 直接调 renderRadar，不走这里。 */
    function _renderLevelPayload(data) {
        _renderLevelCharts(data);
        if (_ctx && typeof _ctx.renderRadar === 'function') _ctx.renderRadar(data);
    }

    // ==================== 龙种表 V2 容器 ====================

    /** 建 V2 容器（推全定稿 2026-07-10：龙种表只走 V2，老/新切换条已撤，本函数只负责容器注入）。
     *  V2 容器插在 .fly-dragons-layout 内部、#fly-dragons-container 之后——作为 flex 子项
     *  与按钮、图容器同级，避免隐藏 layout 导致按钮和图一起消失。 */
    function _initDragonModeTabs(flyDragonsContainer) {
        if (_dragonModeTabsInited) return;
        if (!flyDragonsContainer) return;
        var layout = flyDragonsContainer.parentElement;
        if (!layout) return;
        // 已经注入过则跳过（防 DOM 重建后重复）
        if (document.getElementById('dragons-v2-container')) { _dragonModeTabsInited = true; return; }

        // 建 V2 容器；持久化子结构：_paint() 只替换 #dragons-v2-content 的 innerHTML，按钮和图不受影响
        var v2Root = document.createElement('div');
        v2Root.id = 'dragons-v2-container';
        v2Root.style.display = 'block';
        var v2Content = document.createElement('div');
        v2Content.id = 'dragons-v2-content';
        v2Root.appendChild(v2Content);
        // 插入到 layout 内部（#fly-dragons-container 之后、按钮之前）
        flyDragonsContainer.parentNode.insertBefore(v2Root, flyDragonsContainer.nextSibling);

        // 老表容器隐藏（模式固定 'new'，老渲染路径不可达）
        flyDragonsContainer.style.display = 'none';

        _dragonModeTabsInited = true;
    }

    // ==================== 图表级别 Tab（日线级别/日内级别） ====================

    /** 初始化图表级别 tab 切换事件 */
    function _initChartLevelTabs() {
        if (_chartLevelTabsInitialized) return;
        _chartLevelTabsInitialized = true;
        _initMultiDaySettings();
        _observeDayView();

        // 图表级别小 Tab 可锁定后拖动排序（公共组件 QPSubtabOrder，顺序 key 与龙虎榜等页面相互独立）。
        // 点击切换仍走下方 #chart-level-tab-bar 的事件委托；attach 内部幂等，拖动后的误点击由它吞掉。
        const chartLevelBar = document.getElementById('chart-level-tabs');
        if (chartLevelBar && window.QPSubtabOrder) {
            window.QPSubtabOrder.attach(chartLevelBar,
                {key: 'sentiment-chart-level-order', idAttr: 'data-level', label: '图表级别'});
        }

        // 恢复上次选择的 tab 的 active 状态
        document.querySelectorAll('#chart-level-tabs [data-level]').forEach(btn => {
            var selected = btn.dataset.level === _currentChartLevel;
            btn.classList.toggle('active', selected);
            btn.classList.remove('on');
            btn.setAttribute('aria-selected', selected ? 'true' : 'false');
            btn.setAttribute('tabindex', selected ? '0' : '-1');
        });

        // 切换到上次保存的 tab 内容
        _switchChartLevelContent(_currentChartLevel);

        // 独立接口级别（竞价解读）的首次加载和后续刷新统一由 render() 调度。
        // 如果初始级别是关注概念，手动触发本地渲染
        if (_currentChartLevel === '关注概念') {
            _renderWatchedConcepts();
        }

        // 事件委托：监听 chart-level-tab-bar 的 click 事件
        const tabBar = document.getElementById('chart-level-tab-bar');
        if (!tabBar) {
            console.warn('SentimentTab: chart-level-tab-bar not found');
            return;
        }
        tabBar.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-level]');
            if (btn) {
                _onSwitchChartLevel(btn.dataset.level);
            }
        });
    }

    /** 图表级别 tab 切换事件（R6-P2：先显缓存 stale-while-revalidate + 立即拉一次该级别）
     *  切 tab 布局稳定：动态 ratchet（区域高度只升不降）——量下切走 tab 的占高，切入内容
     *  不足则用 min-height 撑到等高。区域高度不降 ⇒ 文档高度不降 ⇒ 永不钳位、下方内容
     *  （概念面板/sector 表）纹丝不动。代价：短 tab 下方留白、水位收敛到会话内最高 tab。
     *  决策记录见 切tab跳变-解决方案-Fable.md §八（替代一轮的 deficit 按需补偿）。 */
    function _onSwitchChartLevel(level) {
        if (level === _currentChartLevel) return;

        var prevY = window.scrollY;                        // ① 切换前记录（旧布局下的合法值）
        var outgoing = _getLevelContentEl(_currentChartLevel);
        var incoming = _getLevelContentEl(level);
        var holdH = outgoing ? outgoing.offsetHeight : 0;  // ② 切走 tab 当前占高（含其 ratchet 水位，先量再切）

        if (incoming) incoming.style.minHeight = '';       // ③ 清切入 tab 旧水位，切换后量自然高
        _currentChartLevel = level;
        localStorage.setItem(_chartLevelStorageKey, level);

        // 更新 tab 按钮 active 状态
        document.querySelectorAll('#chart-level-tabs [data-level]').forEach(btn => {
            var selected = btn.dataset.level === level;
            btn.classList.toggle('active', selected);
            btn.classList.remove('on');
            btn.setAttribute('aria-selected', selected ? 'true' : 'false');
            btn.setAttribute('tabindex', selected ? '0' : '-1');
        });

        _switchChartLevelContent(level);                   // ④ display:none/block 切换

        // ⑤ ratchet：切入内容自然高不足切走占高时，min-height 撑到等高（读 offsetHeight 强制同步 layout）
        if (incoming && holdH > incoming.offsetHeight) {
            incoming.style.minHeight = holdH + 'px';
        }

        window.scrollTo(0, prevY);                         // ⑥ 兜底恢复（区域高度不降，理论上已无钳位）
        // 全程同步、一个任务内完成 → 浏览器只 paint 最终态 → 页面所有可见内容零移动

        // R6-P2：先用上轮缓存立即渲染该级别（stale-while-revalidate，无缓存则空等拉取回来）
        var cacheShown = _isCurrentLevelCache(level, _levelDataCache[level]);
        if (cacheShown) {
            _renderLevelPayload(_levelDataCache[level]);
        }
        // 切换后触发可见区域内的 ECharts 重新计算尺寸（display 从 none 恢复需重算）
        _resizeVisibleCharts(level);

        // S3 规则 2：切回的级别距上次取数不到门槛（P2：30 秒；竞价窗口内当天取过就算）就只显示缓存，
        // 交给主轮询按节奏更新；没有缓存、交易日或回放变了、超过门槛立即取。
        var policy = window.QPRefreshPolicy;
        var returnMaxAge = policy ? policy.p2ReturnMaxAgeMs() : undefined;
        if (level === '多日图') {
            _fetchLevel(level, {maxAgeMs: returnMaxAge});   // 九张图的新鲜度按 URL 判断
        } else if (!cacheShown || !_isLevelFresh(level, returnMaxAge)) {
            _fetchLevel(level);
        }

        // 竞价解读：独立模块按交易日取 AI 解读（同一日期只取一次）
        if (level === '竞价解读' && typeof window.AiMarketReadPanel !== 'undefined') {
            window.AiMarketReadPanel.render(document.getElementById('chart-level-ai-read-content'), _ctx.getTradeDate() || '');
        }
    }

    function _initMultiDaySettings() {
        var root = document.getElementById('multiday-chart-settings-root');
        if (!root || !window.MultiDayChartSettings || _multiDaySettings) return;
        _multiDaySettings = window.MultiDayChartSettings.init({
            root: root,
            onDaysChange: function () { _fetchLevel('多日图'); },
            onWidthChange: function (multiplier) {
                var content = document.getElementById('chart-level-day-content');
                if (content) content.style.setProperty('--multiday-chart-width-multiplier', multiplier);
                if (_currentChartLevel === '多日图') _resizeVisibleCharts('多日图');
            }
        });
        if (_multiDaySettings) {
            var content = document.getElementById('chart-level-day-content');
            if (content) content.style.setProperty(
                '--multiday-chart-width-multiplier', _multiDaySettings.getWidthMultiplier());
        }
    }

    function _getMultiDayShowDays() {
        return _multiDaySettings ? _multiDaySettings.getShowDays() : 15;
    }

    function _isCurrentLevelCache(level, data) {
        return !!data && (level !== '多日图'
            || !data._multidayShowDays || data._multidayShowDays === _getMultiDayShowDays());
    }

    /** 返回指定级别对应的内容区 DOM 元素 */
    function _getLevelContentEl(level) {
        var id = level === '多日图' ? 'chart-level-day-content'
            : level === '竞价解读' ? 'chart-level-ai-read-content'
            : level === '日内图' ? 'chart-level-intraday-content'
            : level === '概念雷达' ? 'chart-level-radar-content'
            : level === '关注概念' ? 'chart-level-watched-concepts-content'
            : null;
        return id ? document.getElementById(id) : null;
    }

    /** R6-P2：切级别拉取该级别图表（只要图表不要 sector）。§五B：在途去重 + 无条件落缓存 + 渲染守卫。
     *  走查0703：概念雷达级别改打独立接口 /api/concept_radar（经 ConceptRadar.fetchRadarData，
     *  挂 ETag+缓存）——主接口对显式 chart_level 已不再下发雷达数据。 */
    /** 多日图区域进出视野（滚动、切级别、切大 Tab 都会触发）；重新可见且数据过了门槛就补取一次。 */
    function _observeDayView() {
        if (_dayWatch || !window.ChartLevelFreshness) return;
        _dayWatch = window.ChartLevelFreshness.watchVisibility(
            document.getElementById('chart-level-day-content'), function () {
                var tabRoot = document.getElementById('sentiment-tab');
                var tabActive = !tabRoot || tabRoot.classList.contains('active');
                if (!tabActive || _currentChartLevel !== '多日图' || !_ctx) return;
                var policy = window.QPRefreshPolicy;
                _fetchLevel('多日图', {maxAgeMs: policy ? policy.p2ReturnMaxAgeMs() : undefined});
            });
    }

    /**
     * opts.maxAgeMs：多日图手上缓存在这个年龄内就不发请求、不重画（P2 新鲜度，见 ChartEndpointClient）。
     * 不传 = 立即取（切换天数、首次打开）。
     */
    function _fetchLevel(level, opts) {
        // 纯本地渲染的级别，不走网络：ConceptRadar 本地数据筛关注概念
        if (level === '关注概念') { _renderWatchedConcepts(); return; }
        // 竞价解读走自己的独立 API（AiMarketReadPanel 模块自行取数渲染）
        if (level === '竞价解读') return;
        var showDays = level === '多日图' ? _getMultiDayShowDays() : null;
        var inflightKey = level === '多日图' ? level + ':' + showDays : level;
        if (_levelInflight[inflightKey]) return;            // 同窗口在途去重（切天数允许并发）
        if (typeof window.QP === 'undefined' || !_ctx) return;
        _levelInflight[inflightKey] = true;
        const tradeDate = _ctx.getTradeDate() || '';
        const _onPayload = (data) => {
            _levelInflight[inflightKey] = false;
            if (!data || data._chartGroupFromCache) return;   // 整组来自缓存：图上已是这份数据
            _levelDataCache[level] = data;                 // §五B：无条件落缓存（白来的新鲜度）
            if (tradeDate === (_ctx.getTradeDate() || '')) _markLevelFetched(level);
            // §五B 渲染守卫：仅当该级别仍是当前可见级别 + trade_date 未变，才写 DOM（切走/切日期只落缓存）
            if (level === _currentChartLevel && tradeDate === (_ctx.getTradeDate() || '')
                    && _isCurrentLevelCache(level, data)) {
                _renderLevelPayload(data);
                _resizeVisibleCharts(level);
            }
        };
        if (level === '概念雷达' && typeof window.ConceptRadar !== 'undefined' && window.ConceptRadar.fetchRadarData) {
            // 雷达独立接口返回裸 payload，包回级别载荷形状（_renderLevelPayload 经壳 renderRadar 消费该字段）
            window.ConceptRadar.fetchRadarData(tradeDate)
                .then(payload => _onPayload(payload ? { ConceptRadar_rt: payload } : null))
                .catch(() => { _levelInflight[inflightKey] = false; });
            return;
        }
        // 只下发常驻组件 + 该级别图表（sector 表由主轮询/切 sector 独立维护）。
        const url = '/api/sentiment?trade_date=' + encodeURIComponent(tradeDate)
            + '&chart_level=' + encodeURIComponent(level);
        const _fetchLegacyLevel = () => window.QP.fetchJson(url, { silent403: true })
            .then(_onPayload)
            .catch(() => { _levelInflight[inflightKey] = false; });
        if (level === '多日图' && window.ChartEndpointClient
            && window.ChartEndpointClient.isEnabled('sentiment_day')) {
            window.ChartEndpointClient.fetchGroup('sentiment_day', tradeDate, {
                showDays: showDays, maxAgeMs: opts && opts.maxAgeMs})
                .then(_onPayload)
                .catch((error) => {
                    console.warn('[chart-endpoint] 多日图切级别失败，回退聚合接口:', error);
                    _fetchLegacyLevel();
                });
            return;
        }
        _fetchLegacyLevel();
    }

    /** 切换图表级别 tab 内容的显示/隐藏 */
    function _switchChartLevelContent(level) {
        var dayContent = document.getElementById('chart-level-day-content');
        var intradayContent = document.getElementById('chart-level-intraday-content');
        var radarContent = document.getElementById('chart-level-radar-content');
        var watchedContent = document.getElementById('chart-level-watched-concepts-content');
        var aiReadContent = document.getElementById('chart-level-ai-read-content');
        if (!dayContent || !intradayContent) return;

        // 五选一显示，其余隐藏
        function setVisible(element, visible) {
            if (!element) return;
            element.style.display = visible ? '' : 'none';
            element.hidden = !visible;
            element.setAttribute('aria-hidden', visible ? 'false' : 'true');
        }
        setVisible(dayContent, level === '多日图');
        setVisible(intradayContent, level === '日内图');
        setVisible(radarContent, level === '概念雷达');
        setVisible(watchedContent, level === '关注概念');
        setVisible(aiReadContent, level === '竞价解读');
    }

    /** 切级别后对刚显现的 ECharts 触发一次 resize。
     *  R6-P3：其"主要存在理由"（旧模式隐藏容器照常渲染 → display:none 下尺寸失真）已随 P1/P2 消除——
     *  图表现在只在级别可见时渲染，且 chart_manager 的 ResizeObserver 会在 display none→'' 尺寸变化时
     *  自动 chart.resize()。本调用保留为切换瞬间的补充安全网（idempotent、无害），不再是必需补丁。 */
    function _resizeVisibleCharts(level) {
        // 概念雷达、竞价解读是纯 HTML，无 ECharts 实例
        const contentId = level === '多日图' ? 'chart-level-day-content'
            : level === '日内图' ? 'chart-level-intraday-content' : null;
        if (!contentId) return;
        const content = document.getElementById(contentId);
        if (!content) return;

        // 延迟执行，等待 DOM 渲染完成
        setTimeout(() => {
            const chartContainers = content.querySelectorAll('.chart-container');
            chartContainers.forEach(container => {
                // 通过 ECharts 实例的自动调整机制触发布局重算
                const chart = echarts.getInstanceByDom(container);
                if (chart) {
                    try { chart.resize(); } catch (e) { /* 单个图表调整失败不影响其他图表 */ }
                }
            });
        }, 50);
    }

    // ==================== 日内强股数图控制按钮组 ====================

    /**
     * 初始化控制按钮组（放大/缩小 + 聚焦尾盘）。
     * 放在折叠 toggle 下方、图表上方，左对齐。
     * 折叠时自动隐藏（CSS 控制）。
     */
    function _initZoomToggleForIntradayStrongChart() {
        const container = document.getElementById('BarUiConceptIntradayStrongCnt-Minute-V3-DayTab-container');
        if (!container) return;

        let controls = container.querySelector('.chart-zoom-controls');
        if (!controls) {
            controls = document.createElement('div');
            controls.className = 'chart-zoom-controls';

            // 放大/缩小按钮
            const sizeBtn = document.createElement('button');
            sizeBtn.className = 'zoom-size-btn';
            sizeBtn.textContent = '放大';
            sizeBtn.dataset.enlarged = 'false';
            sizeBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                _toggleChartSize(container, sizeBtn);
            });
            controls.appendChild(sizeBtn);

            // 聚焦尾盘按钮
            const zoomBtn = document.createElement('button');
            zoomBtn.className = 'zoom-toggle-btn';
            zoomBtn.textContent = '聚焦最新';
            zoomBtn.dataset.zoomed = 'false';
            zoomBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                _toggleIntradayStrongZoom(container, zoomBtn);
            });
            controls.appendChild(zoomBtn);

            // 按钮组用 position: absolute 悬浮在 chart 上方，append 到末尾即可
            container.appendChild(controls);
        }

        // 每轮渲染后，如果之前 zoom 聚焦过，同步修改 dataZoom
        const zoomBtn = controls.querySelector('.zoom-toggle-btn');
        if (zoomBtn && zoomBtn.dataset.zoomed === 'true') {
            _applyZoomToIntradayStrongChart(container, 75, 100);
        }
    }

    /** 切换图表大小 (800×500 ↔ 1500×550) */
    function _toggleChartSize(container, btn) {
        const isEnlarged = btn.dataset.enlarged === 'true';
        const chartContainer = container.querySelector('.chart-container');
        if (!chartContainer) return;

        if (isEnlarged) {
            // 缩回到默认大小（清除 inline style，让 CSS 的 !important 恢复控制）
            btn.dataset.enlarged = 'false';
            btn.classList.remove('active');
            container.style.width = '';
            container.style.maxWidth = '';
            chartContainer.style.height = '';
        } else {
            // 放大到 1900×700
            btn.dataset.enlarged = 'true';
            btn.classList.add('active');
            // 用 setProperty + important 覆盖 CSS 的 width: 800px !important
            container.style.setProperty('width', '1900px', 'important');
            container.style.maxWidth = 'none';  // 解除 CSS 的 max-width:100% 限制
            chartContainer.style.height = '700px';
        }

        // ResizeObserver 会自动触发 chart.resize()
    }

    /** 切换 zoom 范围 (0,100) ↔ (75,100) */
    function _toggleIntradayStrongZoom(container, btn) {
        const isZoomed = btn.dataset.zoomed === 'true';
        if (isZoomed) {
            // 恢复到全览
            btn.dataset.zoomed = 'false';
            btn.classList.remove('active');
            _applyZoomToIntradayStrongChart(container, 0, 100);
        } else {
            // 聚焦到尾盘（75-100）
            btn.dataset.zoomed = 'true';
            btn.classList.add('active');
            _applyZoomToIntradayStrongChart(container, 75, 100);
        }
    }

    /**
     * 通过直接修改 chart option 设置 dataZoom 范围。
     * 不依赖 dispatchAction（因为 dispatchAction 不持久化到 option 中，
     * 且用 requestAnimationFrame 会引入闪动）。
     */
    function _applyZoomToIntradayStrongChart(container, start, end) {
        const chartContainer = container.querySelector('.chart-container');
        if (!chartContainer) return;
        const chart = echarts.getInstanceByDom(chartContainer);
        if (!chart) return;
        try {
            // 直接 setOption 修改 dataZoom，merge 模式下只覆盖 start/end
            chart.setOption({
                dataZoom: [{ start: start, end: end }]
            });
        } catch (e) {
            // 图表实例可能尚未就绪，静默跳过
        }
    }

    /** 渲染「关注概念」Tab：从雷达缓存数据中筛出已关注概念，复用 ConceptRadar 渲染器。
     *  无关注概念时显示空状态提示。 */
    function _renderWatchedConcepts() {
        var container = document.getElementById('watched-concepts-container');
        if (!container) return;
        var CS = window.ConceptWatchlistStore;
        if (!CS) { container.innerHTML = '<div style="padding:16px;color:#888;">ConceptWatchlistStore 未加载</div>'; return; }
        var watched = CS.get();
        if (!watched || watched.length === 0) {
            container.innerHTML = '<div style="padding:24px;text-align:center;color:#888;">'
                + '暂无关注概念<br><span style="font-size:13px;">任意地方右键概念名 → 加入关注概念（和A股盯盘、龙头图共用一份）</span></div>';
            return;
        }
        // 从雷达缓存取全量数据
        var radarPayload = _levelDataCache['概念雷达'];
        if (!radarPayload || !radarPayload.ConceptRadar_rt) {
            // 缓存未命中 → 异步拉取雷达数据（fetch 后会再次触发 _renderWatchedConcepts）
            var tradeDate = _ctx ? _ctx.getTradeDate() || '' : '';
            if (typeof window.ConceptRadar !== 'undefined' && window.ConceptRadar.fetchRadarData) {
                container.innerHTML = '<div style="padding:16px;color:#888;">加载中...</div>';
                window.ConceptRadar.fetchRadarData(tradeDate).then(function (payload) {
                    if (payload) {
                        _levelDataCache['概念雷达'] = { ConceptRadar_rt: payload };
                        _renderWatchedConcepts();
                    }
                }).catch(function () {
                    container.innerHTML = '<div style="padding:16px;color:#c0392b;">加载失败</div>';
                });
            }
            return;
        }
        var radarData = radarPayload.ConceptRadar_rt;
        if (!radarData || !radarData.rows) {
            container.innerHTML = '<div style="padding:16px;color:#888;">雷达数据暂未就绪</div>';
            return;
        }
        // 筛出已关注的概念；被关注的 L2 的父 L1 也带进来（显示灰色父名前缀 + tree_l1 树状展开）
        var watchedCodes = {};
        watched.forEach(function (c) { watchedCodes[c.code] = true; });
        var radarRowsByCode = {};
        radarData.rows.forEach(function (r) { radarRowsByCode[r.concept_code] = r; });
        // 顺序以关注存储为准；level 以当天雷达为准，兼容历史数据里未保存 level 的条目。
        var manualL1OrderCodes = watched.map(function (c) { return c.code; }).filter(function (code) {
            return radarRowsByCode[code] && radarRowsByCode[code].level === 'L1';
        });
        var draggableL1Codes = {};
        manualL1OrderCodes.forEach(function (code) { draggableL1Codes[code] = true; });
        // 收集需要连带引入的父 L1 code
        var extraParentCodes = {};
        radarData.rows.forEach(function (r) {
            if (r.level !== 'L1' && r.parent_code && watchedCodes[r.concept_code]) {
                extraParentCodes[r.parent_code] = true;
            }
        });
        var filteredRows = radarData.rows.filter(function (r) {
            return watchedCodes[r.concept_code] || extraParentCodes[r.concept_code];
        });
        if (filteredRows.length === 0) {
            container.innerHTML = '<div style="padding:24px;text-align:center;color:#888;">'
                + '已关注的概念今日未出现在雷达数据中</div>';
            return;
        }
        // 构造子集 payload 交给 ConceptRadar 渲染
        var subsetPayload = {
            has_data: true,
            trade_date: radarData.trade_date,
            written_at: radarData.written_at,
            _meta: radarData._meta,
            total_count: filteredRows.length,
            rows: filteredRows,
        };
        if (typeof window.ConceptRadar !== 'undefined') {
            window.ConceptRadar.render(container, subsetPayload, {
                // 点一行打开个股弹窗「概念进来」（2026-10-24，不再切到概念成分股）
                onConceptActivate: function (concept) {
                    if (typeof window.ConceptSection !== 'undefined') window.ConceptSection.openInPopup(concept, _ctx);
                },
                // 存储改动后自己发 concept-watchlist-changed，下面的监听负责重画
                onRemoveWatch: function (code) { CS.remove(code); },
                onReorderL1: function (sourceCode, targetCode) {
                    CS.moveL1Before(sourceCode, targetCode, manualL1OrderCodes);
                },
            }, {
                title: '关注概念',
                titleIcon: '⭐',
                noTopN: true,
                forceRender: true,
                storageNamespace: 'watched-',
                showUnfollowColumn: true,
                removableConceptCodes: watchedCodes,
                draggableL1Codes: draggableL1Codes,
                manualL1OrderCodes: manualL1OrderCodes,
            });
        }
    }

    // 监听关注列表变更（全站共用一份：右键加入、本面板取关、A股盯盘或龙头图里增删 → 立即刷新关注概念面板）
    document.addEventListener('concept-watchlist-changed', function () {
        if (_currentChartLevel === '关注概念') _renderWatchedConcepts();
    });

    return {
        /** 壳 render() 头部调用：图表调度区 + 龙种表（ctx 每轮注入，点击回调经模块 _ctx 渲染） */
        render: function (data, ctx) { _ctx = ctx; _renderCharts(data); },
        /** 独立图表晚到时只提交当前级别，不再次触发股票表/情绪摘要取数。 */
        applyLevelPayload: function (level, data) {
            if (level !== _currentChartLevel) return;
            if (data && Object.keys(data).length) _markLevelFetched(level === '关注概念' ? '概念雷达' : level);
            _levelDataCache[level] = Object.assign({}, _levelDataCache[level] || {}, data);
            if (level === '关注概念' && data.WatchedConceptRadar_rt) {
                _levelDataCache['概念雷达'] = {ConceptRadar_rt: data.WatchedConceptRadar_rt};
                _renderWatchedConcepts();
            } else {
                _renderLevelPayload(data);
            }
        },
        /** render() setTimeout 内调用（原 _initChartLevelTabs，内部幂等） */
        initLevelTabs: function () { _initChartLevelTabs(); },
        /** R6-P2：壳 fetchData 读当前级别拼进 /api/sentiment?chart_level=，后端按需下发可见级别 */
        getCurrentLevel: function () { return _currentChartLevel; },
        /** 当前多日图窗口；功能开关关闭时固定为原有 15 天。 */
        getMultiDayShowDays: function () { return _getMultiDayShowDays(); },
        /** 某级别图表区是否在视野里（目前只跟踪多日图；其他级别按可见处理）。壳的主轮询据此跳过 P2 取数。 */
        isLevelInView: function (level) { return level !== '多日图' || !_dayWatch || _dayWatch.isVisible(); },
        /** 壳的主轮询取到某级别（日内图随主接口、雷达随独立接口）后登记取数时刻，供切级别与 P2 节奏判断。 */
        markLevelFetched: function (level, ctx) { if (ctx) _ctx = ctx; _markLevelFetched(level); },
        /** 某级别是否在 maxAgeMs 内取过（同交易日、同回放时点）。ctx 同 render（首轮渲染前也能判断）。 */
        isLevelFresh: function (level, maxAgeMs, ctx) { if (ctx) _ctx = ctx; return _isLevelFresh(level, maxAgeMs); },
    };
})();
