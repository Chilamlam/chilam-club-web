/**
 * 龙头图 Tab（二期 · ECharts 版）— 薄壳：取数 + ChartManager 渲染调度。
 *
 * 工具栏控件：
 *   窗口(20/30/40...)/口径(10日/30日) → 改了重新取数（load）
 *   图内点图设置：布局/连线模式/散点着色/圆点大小/图高 → 纯前端 rerender/resize
 *   宽/高 → 改容器 CSS + ECharts resize
 *   自动宽度 → 开关与窗口联动在 DragonMapWidthControl，算出的宽度仍写回 #dm-width
 */
const DRAGON_MAP_HELP = {
    'dragon-map-trend-config': [
        '<div class="qp-help-title">窗口、宽度与龙头池</div>',
        '<div class="qp-help-list">',
        '<div class="qp-help-item"><strong>窗口：</strong>',
        '<span class="qp-help-desc">左栏几张图看最近多少个交易日。</span></div>',
        '<div class="qp-help-item"><strong>宽度：</strong>',
        '<span class="qp-help-desc">左栏有多宽，太窄会被上面的题材筛选区挡住。</span></div>',
        '<div class="qp-help-item"><strong>自动宽度：</strong>',
        '<span class="qp-help-desc">按窗口天数自动定宽度，手动改只在当前有效。</span></div>',
        '<div class="qp-help-item"><strong>TOP 50/100 前排：</strong>',
        '<span class="qp-help-desc">每天按偏离排名前 50 或 100 的股票。</span></div>',
        '<div class="qp-help-item"><strong>TOP 50/100 强龙：</strong>',
        '<span class="qp-help-desc">前排里当天日内也强的那些。</span></div>',
        '<div class="qp-help-item"><strong>点概念色块：</strong>',
        '<span class="qp-help-desc">只突出这个概念的股票，其他变淡。</span></div>',
        '</div>',
    ].join(''),
    'dragon-map-point-color': [
        '<div class="qp-help-title">散点着色</div>',
        '<div class="qp-help-list">',
        '<div class="qp-help-item"><strong>默认灰：</strong>',
        '<span class="qp-help-desc">圆点都是灰的，只看排名和轨迹。</span></div>',
        '<div class="qp-help-item"><strong>当天涨幅：</strong>',
        '<span class="qp-help-desc">按入榜当天的涨幅上色。</span></div>',
        '<div class="qp-help-item"><strong>次日收盘涨幅：</strong>',
        '<span class="qp-help-desc">看入榜第二天的表现，绿多说明在退潮，红多说明还在延续。</span></div>',
        '<div class="qp-help-item"><strong>颜色：</strong>',
        '<span class="qp-help-desc">红涨、绿跌、灰色是没有数据。</span></div>',
        '<div class="qp-help-item"><strong>淡化红绿点：</strong>',
        '<span class="qp-help-desc">把圆点调淡，曲线看得更清楚。</span></div>',
        '</div>',
    ].join(''),
    'dragon-map-main3': [
        '<div class="qp-help-title">主板多次进前三连线</div>',
        '<div class="qp-help-intro">看最近谁反复冲进主板前三，反复进的更可能是龙头。</div>',
        '<div class="qp-help-list">',
        '<div class="qp-help-item"><strong>怎么算：</strong>',
        '<span class="qp-help-desc">最近 10 个交易日里，主板股进强势排名前三的天数够门槛就连线。</span></div>',
        '<div class="qp-help-item"><strong>门槛：</strong>',
        '<span class="qp-help-desc">默认 2 次，调高连线就少。</span></div>',
        '<div class="qp-help-item"><strong>只看主板：</strong>',
        '<span class="qp-help-desc">只算 60、00 开头的股票。</span></div>',
        '<div class="qp-help-item"><strong>整段画出：</strong>',
        '<span class="qp-help-desc">某天达标过就把整段轨迹画出来，不代表每天都达标。</span></div>',
        '</div>',
    ].join(''),
};

class DragonMapTab extends BaseTab {
    constructor() {
        // 与整体情绪页统一为 10 秒刷新；历史日期由 shouldAutoRefresh 暂停轮询。
        super('DragonMap', {refreshInterval: 10000, marketHours: 'cn'});
        this._uiBound = false;
        this._data = null;
        this._chartKey = 'DragonMap::main';

        // 六期：持久选择的唯一真相源；右表、卡片和图表都只读取这个 Map。
        this._selectedStocks = new Map();
        this._selectionColors = new Map();
        this._selectionColorIndex = 0;
        this._selectionHighlightEnabled = true;
        this._selectionPanel = null;
        this._rightPanel = null;
        this._dateMenu = null;
        this._rightPanelDatasetKey = null;
        this._conceptDistribution = null;
        this._topicPool = null;
        this._conceptFilter = null;
        // 工具栏「自动宽度」：计算、开关与监听都在 DragonMapWidthControl，壳只转发应用。
        this._widthControl = null;
        // 只记录前排/强龙两张概念图的单选，用于点图过滤卡；与题材池多选正交。
        this._pointConceptSelection = null;
        this._pointSettingsUi = null;
        this._conceptSettingsUi = null;
        this._conceptAttributionHelpUi = null;
        this._leftViewportUi = null;
        // 五期：hover 列高亮的 rAF 节流标志（合并同帧多次 mousemove）
        this._dayRafPending = false;
        this._lastMoveX = null;
        this._lastDayDi = -1;
        this._selectedDate = null;
        this._currentHoverPoint = null;
        this._lastHoverX = null;
        this._lastHoverY = null;
        // 回放快速前后切换时，只允许最后发出的主图请求落画。
        this._replayRequestSeq = 0;
        // 工具栏/齿轮控件的已绑定监听登记表（destroy 时逐条解绑）。
        this._boundEvents = [];
        // main3 计次载荷不可用的提示只报一次，避免 10 秒轮询反复弹。
        this._main3DataNoticeShown = false;

        // 走势图实例与控件引用。10 厘米强势龙单独一张卡片，10/30 日龙保留双 grid 卡片；
        // 两者共用同一次接口响应，并共同参与日期 hover 联动。
        this._strong10cmDragonChart = null;
        //   _dragonTrendChart = QPLineChart.createWithControls 返回的 echarts 实例（供 4 图联动 dispatchAction）。
        //   _dragonTrendControls = 同返回的 controls 对象（setNameMode/toggleZoom，destroy 时用）。
        this._dragonTrendChart = null;
        this._dragonTrendControls = null;
        this._strong10cmDragonTrendControls = null;
        this._strong10cmDragonTrendSettings = null;
        this._dragonTrendSettings = null;
    }

    /** Tab 激活时同步左栏高度；轮询生命周期统一交给 BaseTab。 */
    startAutoRefresh() {
        super.startAutoRefresh();
        this._syncLeftColumnViewportHeight();
    }

    stopAutoRefresh() {
        super.stopAutoRefresh();
        if (this._rightPanel && this._rightPanel.suspend) this._rightPanel.suspend();
    }

    /** 切回时按 S3 规则 2 不整页重取：离开时右栏「竞价强势」面板被拆掉了，只把右栏当前 Tab 取回来。 */
    onResumeWithoutLoad(reason) {
        if (reason === 'tab' && this._rightPanel && this._rightPanel.refreshCurrent) this._rightPanel.refreshCurrent();
    }

    /** 历史日期只响应用户切换/手动刷新，不参与定时轮询。 */
    shouldAutoRefresh() {
        return this.getTradeDateParam() === '实时';
    }

    // 四期：多选连线调色板（15 色，与 echart_builder.js LEADER_COLORS 同风格但独立）
    static get SEL_COLORS() {
        return ['#ea580c', '#7c3aed', '#0ea5e9', '#16a34a', '#db2777',
            '#d97706', '#4f46e5', '#0891b2', '#65a30d', '#9333ea',
            '#dc2626', '#0284c7', '#ca8a04', '#be185d', '#15803d'];
    }

    // 龙头图场景四块图共用的水平绘图区：右侧为走势图末端股票名预留空间。
    static get PLOT_GRID() {
        return {left: 72, right: 130};
    }

    static get CHART_TYPOGRAPHY() {
        return {
            titleFontSize: 14,
            legendFontSize: 12,
            xAxisFontSize: 11,
            yAxisFontSize: 12,
        };
    }

    static selectedDateColor() {
        return window.QP && typeof window.QP.c === 'function'
            ? window.QP.c('ORANGE_HEAVY') : undefined;
    }

    /** 计算带首尾半格留白的类目日期轴像素高亮。 */
    static dayBandPixelRect(chartWidth, chartHeight, dayIndex, dayCount, grid) {
        chartWidth = Number(chartWidth);
        chartHeight = Number(chartHeight);
        dayIndex = Number(dayIndex);
        dayCount = Math.floor(Number(dayCount));
        grid = grid || {};
        if (!isFinite(chartWidth) || !isFinite(chartHeight)
                || !Number.isInteger(dayIndex) || dayCount <= 0
                || dayIndex < 0 || dayIndex >= dayCount) return null;
        var left = Number(grid.left) || 0;
        var right = Number(grid.right) || 0;
        var top = Number(grid.top) || 0;
        var bottom = Number(grid.bottom) || 0;
        var plotWidth = Math.max(0, chartWidth - left - right);
        var plotHeight = Math.max(0, chartHeight - top - bottom);
        if (!plotWidth || !plotHeight) return null;
        var slotWidth = plotWidth / dayCount;
        var bandWidth = slotWidth * 0.9;
        var center = left + (dayIndex + 0.5) * slotWidth;
        var x = center - bandWidth / 2;
        var clean = function (value) { return Number(value.toFixed(6)); };
        return {x: clean(x), y: clean(top), width: clean(bandWidth), height: clean(plotHeight)};
    }

    static categoryDateAxisLabel(days, selectedDate) {
        var fontSize = DragonMapTab.CHART_TYPOGRAPHY.xAxisFontSize;
        var selected = selectedDate == null ? '' : String(selectedDate);
        return {
            rotate: 45,
            fontSize: fontSize,
            formatter: function (value, index) {
                var date = days && days[index] ? String(days[index]) : '';
                if (!date) return '';
                var token = selected && date === selected ? 'selected' : 'normal';
                return '{' + token + '|' + String(value).slice(-5) + '}';
            },
            rich: {
                normal: {color: '#475569', fontSize: fontSize, fontWeight: 500},
                selected: {
                    color: DragonMapTab.selectedDateColor(),
                    fontSize: fontSize,
                    fontWeight: 700,
                },
            },
        };
    }

    /** 左栏各图统一复用整体情绪多日图的标题 + 三角折叠交互。 */
    static get COLLAPSIBLE_CHARTS() {
        return [
            {panelId: 'dm-earnloss-panel', areaId: 'dm-earnloss-area',
                chartId: 'dragon-map-collapse-earnloss', title: '全市场赚亏效应'},
            {panelId: 'dm-leader-relay-panel', areaId: 'dm-leader-relay-area',
                chartId: 'dragon-map-collapse-leader-relay', title: '跨周期脉络 · 主板龙头图'},
            {panelId: 'dm-main-chart-panel', areaId: 'dm-chart-area',
                // 点阵图降级为按需查看：没点过开关时默认收起（2026-09-25 用户定），跨周期脉络图是主视图。
                chartId: 'dragon-map-collapse-main', title: '龙头图', defaultCollapsed: true},
            {panelId: 'dm-concept-l1-panel', areaId: 'dm-concept-l1-area',
                chartId: 'dragon-map-collapse-concept-l1', title: '前排概念分布'},
            {panelId: 'dm-concept-strong-panel', areaId: 'dm-concept-strong-area',
                chartId: 'dragon-map-collapse-concept-strong', title: '强龙概念分布'},
            {panelId: 'dm-todayzt-concept-panel', areaId: 'dm-todayzt-concept-area',
                chartId: 'dragon-map-collapse-todayzt-concept', title: '今日涨停概念分布'},
            {panelId: 'dm-rolling5-concept-panel', areaId: 'dm-rolling5-concept-area',
                chartId: 'dragon-map-collapse-rolling5-concept', title: '近五日题材累计'},
            {panelId: 'dm-strong10cm-dragon-panel', areaId: 'dm-strong10cm-dragon-area',
                chartId: 'dragon-map-collapse-strong-10cm', title: '10厘米强势龙头走势'},
            {panelId: 'dm-dragontrend-panel', areaId: 'dm-dragontrend-area',
                chartId: 'dragon-map-collapse-trend', title: '全市场10/30日龙头走势'},
        ];
    }

    static metricSpec(value) {
        var raw = String(value || 'offset_10d:50');
        if (raw === 'offset_10d' || raw === 'offset_30d') raw += ':50';
        var match = /^(offset_(10d|30d)):(50|100)$/.exec(raw);
        if (!match) match = /^(offset_(10d)):(50)$/.exec('offset_10d:50');
        var metric = match[1];
        var topN = parseInt(match[3], 10);
        return {
            metric: metric,
            topN: topN,
            label: (metric === 'offset_30d' ? '30日偏离' : '10日偏离') + '前' + topN,
        };
    }

    static normalizeConceptHeight(value) {
        var parsed = parseInt(value, 10);
        if (!isFinite(parsed)) return DragonMapTab.DEFAULT_CONCEPT_HEIGHT;
        return Math.max(240, Math.min(900, parsed));
    }

    /** 「至少进入前三」阈值归一化：只允许 2～10，非法值回落 2（口径真相在 strong_track.js）。 */
    static main3Threshold(value) {
        var track = DragonMapTab.strongTrack();
        if (track && typeof track.normalizeThreshold === 'function') {
            return track.normalizeThreshold(value);
        }
        var parsed = parseInt(value, 10);
        if (!isFinite(parsed)) return 2;
        return Math.max(2, Math.min(10, parsed));
    }

    /** 自动连线/序列身份的唯一逻辑模块（未加载时停用自动线，绝不退回图上重新排名）。 */
    static strongTrack() {
        return (typeof window !== 'undefined' && window.DragonMapStrongTrack)
            ? window.DragonMapStrongTrack : null;
    }

    static get DEFAULT_CONCEPT_HEIGHT() { return 400; }

    static normalizeMainHeight(value) {
        var parsed = parseInt(String(value == null ? '' : value).replace(/px$/i, ''), 10);
        if (!isFinite(parsed)) return 560;
        return Math.max(300, Math.min(1400, parsed));
    }

    /** 左列最小宽度：低于它左侧图列几乎不可见，且顶部题材筛选区会压住工具栏输入框，
     *  导致「宽」再也调不回来；取值与右栏面板 720px 最小宽度对齐。 */
    static get MIN_CHART_WIDTH() { return 720; }

    /** 左列默认宽度（与模板 dm-width 初始值、CSS 变量兜底一致）。 */
    static get DEFAULT_CHART_WIDTH() { return '1000px'; }

    /** 左列宽度归一化：纯数字补 px；非法值兜底默认宽；px 值低于最小宽度时钳到最小宽度，
     *  保证左图列与顶部题材筛选区永远可见、可以再次调宽（历史遗留的 0 会被自动钳回）。
     *  相对单位（% / vh / vw）无法按像素钳制，但 0 同样会让整列塌没，直接兜底默认宽。 */
    static normalizeWidth(value) {
        var raw = String(value == null ? '' : value).trim();
        var match = /^(\d+(?:\.\d+)?)(px|%|vh|vw)?$/.exec(raw);
        if (!match) return DragonMapTab.DEFAULT_CHART_WIDTH;
        var num = Number(match[1]);
        var unit = match[2] || 'px';
        if (unit === 'px') return Math.max(DragonMapTab.MIN_CHART_WIDTH, num) + 'px';
        return num > 0 ? raw : DragonMapTab.DEFAULT_CHART_WIDTH;
    }

    static remainingViewportHeight(viewportHeight, top, bottomGap) {
        var available = Number(viewportHeight) - Math.max(0, Number(top) || 0) -
            Math.max(0, Number(bottomGap) || 0);
        return Math.max(1, Math.floor(available));
    }

    _metricSpec() {
        return DragonMapTab.metricSpec(this._val('dm-metric', 'offset_10d:50'));
    }

    _memberSortSpec() {
        return {col: this._metricSpec().metric === 'offset_30d' ? 'offset_30d' : 'offset_10d', dir: 'desc'};
    }

    _withMemberSort(selection) {
        return selection ? Object.assign({}, selection, {sort: this._memberSortSpec()}) : selection;
    }

    /** 当前主图响应的逐日实际点集；顺序与当前偏离值降序一致，供右栏精确切片。 */
    _mainMemberSelection(date) {
        var metricSpec = this._metricSpec();
        var days = (this._data && this._data.days) || [];
        var stocks = (this._data && this._data.stocks) || [];
        var codesByDate = {};
        days.forEach(function (day) {
            var dateStr = String(day);
            var entries = [];
            stocks.forEach(function (stock) {
                var point = (stock.points || []).find(function (item) {
                    return String(item.date) === dateStr;
                });
                if (!point || !stock.code) return;
                entries.push({
                    code: String(stock.code),
                    value: Number(point.value),
                    rank: Number(point.rank),
                });
            });
            entries.sort(function (a, b) {
                var av = isFinite(a.value) ? a.value : -Infinity;
                var bv = isFinite(b.value) ? b.value : -Infinity;
                if (av !== bv) return bv - av;
                var ar = isFinite(a.rank) ? a.rank : Infinity;
                var br = isFinite(b.rank) ? b.rank : Infinity;
                if (ar !== br) return ar - br;
                return a.code.localeCompare(b.code);
            });
            codesByDate[dateStr] = entries.map(function (entry) { return entry.code; });
        });
        var anchoredDate = date ? String(date) : '';
        return {
            source: 'main',
            key: metricSpec.metric + ':' + metricSpec.topN,
            name: metricSpec.label,
            date: anchoredDate,
            codes: (codesByDate[anchoredDate] || []).slice(),
            codesByDate: codesByDate,
            sort: this._memberSortSpec(),
        };
    }

    /** 强龙概念图某日的全部强龙点；代码全集由概念统计响应显式提供。 */
    _strongMemberSelection(date) {
        var metricSpec = this._metricSpec();
        var data = this._conceptDistribution && this._conceptDistribution.getData
            ? this._conceptDistribution.getData() : null;
        var days = (data && data.days) || [];
        var index = window.DragonMapMemberConceptIndex;
        var codesByDate = {};
        days.forEach(function (day) {
            var dateStr = String(day);
            codesByDate[dateStr] = index && index.pointCodesFor
                ? index.pointCodesFor(data, 'strong', dateStr) : [];
        });
        var anchoredDate = date ? String(date) : '';
        return {
            source: 'strong',
            key: metricSpec.metric + ':' + metricSpec.topN + ':strong',
            name: metricSpec.label + '强龙',
            date: anchoredDate,
            codes: (codesByDate[anchoredDate] || []).slice(),
            codesByDate: codesByDate,
            sort: this._memberSortSpec(),
        };
    }

    _conceptDayMemberSelection(selection) {
        if (!selection || !selection.date) return null;
        if (selection.source === 'strong') return this._strongMemberSelection(selection.date);
        if (selection.source === 'main') return this._mainMemberSelection(selection.date);
        return null;
    }

    _initOnce() {
        if (this._uiBound) return;
        var root = document.getElementById('DragonMap-tab');
        if (!root) return;
        this._uiBound = true;
        if (window.HelpPopover) {
            window.HelpPopover.bind(root, {htmlByKey: DRAGON_MAP_HELP});
        }

        // 走势设置先创建动态 #dm-dt-height，再恢复所有控件状态。
        this._initDragonTrendSettings();
        this._restoreControls();
        this._initWidthControl();
        if (window.ToggleSwitch) window.ToggleSwitch.injectStyles();
        this._syncPointViewUi();
        this._syncLineModeUi();
        this._applyConceptHeights();
        this._applyDragonTrendHeight(this._val('dm-dt-height', 620), false);
        this._initPointSettings();
        this._initConceptSettings();
        this._initConceptAttributionHelp();
        this._initLeftColumnViewportSizing();
        this._initChartToggles();
        if (window.ConceptContextMenu && typeof window.ConceptContextMenu.init === 'function') {
            // 龙头图可被持久化为首个 Tab，不能依赖整体情绪页先初始化全局概念委托。
            window.ConceptContextMenu.init();
        }
        // 窗口/口径 → 重新取数 + 持久化
        this._bind('dm-window', 'change', () => { this._persist(); this.load(); });
        this._bind('dm-metric', 'change', () => { this._persist(); this.load(); });
        // 布局/连线模式/着色/圆点大小 → 纯前端 rerender + 持久化
        this._bind('dm-view', 'change', () => {
            this._syncPointViewUi(); this._syncLineModeUi(); this._persist();
            if (!this._isBarsView() && this._checked('dm-cycle-labels') &&
                    this._data && !this._data.daily_cycles) this.load();
            else this.rerender();
        });
        this._bind('dm-bars-main-board', 'change', () => { this._persist(); this.rerender(); });
        this._bind('dm-line-mode', 'change', () => {
            this._persist();
            this._syncLineModeUi();
            this._syncMain3DataNotice(this._data);
            this.rerender();
        });
        this._bind('dm-main3-threshold', 'change', () => { this._persist(); this.rerender(); });
        this._bind('dm-dot-dim', 'change', () => { this._persist(); this.rerender(); });
        this._bind('dm-cycle-labels', 'change', () => {
            this._persist();
            if (this._checked('dm-cycle-labels')) this.load();
            else this.rerender();
        });
        this._bind('dm-color', 'change', () => { this._persist(); this.rerender(); });
        this._bind('dm-circle', 'input', () => { this._persist(); this.rerender(); });
        // 宽/高 → 改容器尺寸 + resize ECharts + 持久化
        this._bind('dm-width', 'input', () => { this._persist(); this._resizeChart(); });
        // 提交（失焦/回车）时把宽度钳回合法区间并写回输入框：历史存的 0 不会一直留在框里。
        this._bind('dm-width', 'change', () => {
            var input = document.getElementById('dm-width');
            if (input) input.value = DragonMapTab.normalizeWidth(input.value);
            this._persist();
            this._resizeChart();
        });
        this._bind('dm-height', 'input', () => { this._persist(); this._resizeChart(); });
        ['dm-concept-l1-height', 'dm-concept-strong-height',
            'dm-todayzt-concept-height', 'dm-rolling5-height'].forEach((id) => {
            this._bind(id, 'change', () => {
                this._markConceptHeightUserSet(id);
                this._resizeConceptCharts();
                this._persist();
            });
        });
        this._selectionPanel = window.DragonMapSelectionPanel.create({
            rootId: 'dm-selection-panel',
            onRemove: (code) => this._removeSelectedStock(code),
            onClear: () => this._clearSelectedStocks(),
            onClearConcept: () => {
                if (this._conceptDistribution && this._conceptDistribution.clearSelection) {
                    this._conceptDistribution.clearSelection();
                }
            },
            onHighlightChange: (enabled) => this._setSelectionHighlight(enabled),
        });
        if (window.DragonMapTopicPool) {
            this._topicPool = window.DragonMapTopicPool.create({
                onChange: () => {
                    if (this._rightPanel && this._rightPanel.refreshTopicFilter) {
                        this._rightPanel.refreshTopicFilter();
                    }
                },
                onSelectionChange: (snapshot) => {
                    if (this._rightPanel && this._rightPanel.setTopicSelection) {
                        this._rightPanel.setTopicSelection(snapshot);
                    }
                },
                onCurrentTabFilterToggle: (enabled) => {
                    if (this._rightPanel && this._rightPanel.setTopicFilterEnabled) {
                        this._rightPanel.setTopicFilterEnabled(enabled);
                    }
                },
                onNotice: (message) => this._showNotice(message),
            });
            this._topicPool.init();
        }
        this._rightPanel = window.DragonMapRightPanel.create({
            rootId: 'dm-day-panel',
            contentId: 'dm-panel-content',
            isVisible: () => {
                const root = document.getElementById('DragonMap-tab');
                return !root || root.classList.contains('active');
            },
            onToggleStock: (row) => this._toggleSelectedStock(row),
            isStockSelected: (code) => this._selectedStocks.has(code),
            canSelectStock: (code) => this._hasTrack(code),
            filterTopicRows: (rows) => this._topicPool
                ? this._topicPool.filterRows(rows) : (rows || []).slice(),
            onRemoveTopic: (name) => this._topicPool
                && this._topicPool.removeSelection(name),
            onClearTopics: () => this._topicPool
                && this._topicPool.clearSelections(),
            onTopicFilterContextChange: (context) => {
                if (this._topicPool && this._topicPool.setTargetContext) {
                    this._topicPool.setTargetContext(context);
                }
            },
            onNotice: (message) => this._showNotice(message),
        });
        this._rightPanel.init();
        if (this._topicPool && this._rightPanel.setTopicSelection) {
            this._rightPanel.setTopicSelection(this._topicPool.snapshot());
        }
        if (window.DragonMapConceptDistribution) {
            this._conceptDistribution = window.DragonMapConceptDistribution.create({
                plotGrid: DragonMapTab.PLOT_GRID,
                titleFontSize: DragonMapTab.CHART_TYPOGRAPHY.titleFontSize,
                xAxisFontSize: DragonMapTab.CHART_TYPOGRAPHY.xAxisFontSize,
                yAxisFontSize: DragonMapTab.CHART_TYPOGRAPHY.yAxisFontSize,
                selectedDate: this._selectedDate,
                selectedDateColor: DragonMapTab.selectedDateColor(),
                // 点图单概念高亮与右表题材池多选正交；只接受前排/强龙两图。
                onFilterChange: (filter, selection) => {
                    this._applyPointConceptFilter(filter, selection);
                },
                onMemberSelection: (selection) => {
                    if (selection && selection.date) {
                        this._selectDate(selection.date, selection.dayIndex);
                    }
                    if (selection && selection.name && this._topicPool
                            && this._topicPool.selectOnly) {
                        this._topicPool.selectOnly(selection.name, selection.date);
                    } else if (selection && selection.date && this._rightPanel
                            && this._rightPanel.setDate) {
                        this._rightPanel.setDate(selection.date);
                    }
                },
                onDaySelection: (selection) => {
                    if (selection && selection.date) {
                        this._selectDate(selection.date, selection.dayIndex);
                        if (this._topicPool && this._topicPool.setDate) {
                            this._topicPool.setDate(selection.date);
                        }
                        if (this._rightPanel && this._rightPanel.setDate) {
                            this._rightPanel.setDate(selection.date);
                        }
                    }
                },
                onDayHover: (di) => {
                    if (this._lastDayDi === di) return;
                    this._syncAllDayHover(di);
                },
                onTopicContextMenu: (topic, event) => {
                    // 统一概念右键菜单（关注/筛选均可加入或移除）；key 即后端 concept_code
                    if (window.ConceptContextMenu) {
                        window.ConceptContextMenu.show(event, {
                            code: (topic && topic.key) || '',
                            name: (topic && topic.name) || '',
                            level: '',
                            source: 'dragon-map-concept',
                        });
                    }
                },
            });
            this._conceptDistribution.init();
        }
        if (window.DragonMapDateMenu) {
            this._dateMenu = window.DragonMapDateMenu.create({
                getDays: () => this._data && this._data.days ? this._data.days : [],
                onNotice: (message) => this._showNotice(message),
            });
        }
        // 跨周期脉络面板：取数与联动全部在新模块里，壳只转发日期/悬停/右键与折叠开关。
        if (window.DragonMapLeaderRelayPanel) {
            this._leaderRelayPanel = window.DragonMapLeaderRelayPanel.create({
                panelId: 'dm-leader-relay-panel', areaId: 'dm-leader-relay-area',
                hostId: 'dm-leader-relay-host', statusId: 'dm-leader-relay-status',
                gridLeft: DragonMapTab.PLOT_GRID.left, gridRight: DragonMapTab.PLOT_GRID.right,
                getParams: () => ({
                    tradeDate: this.getTradeDateParam(),
                    windowDays: this._val('dm-window', 15),
                }),
                getSelectedDate: () => this._selectedDate,
                onSelectDay: (date, dayIndex) => this._onDateButtonClick(dayIndex),
                onHoverDay: (date, dayIndex) => this._syncAllDayHover(dayIndex),
                onDateContextMenu: (spec) => {
                    if (this._dateMenu) {
                        this._dateMenu.show({date: spec.date, clientX: spec.clientX, clientY: spec.clientY});
                    }
                },
            });
            this._leaderRelayPanel.init();
        }
        this._syncSelectionUi();
    }

    _initChartToggles() {
        if (!window.TabChartRenderer || !window.TabChartRenderer.initChartToggle) return;
        DragonMapTab.COLLAPSIBLE_CHARTS.forEach((spec) => {
            var panel = document.getElementById(spec.panelId);
            var area = document.getElementById(spec.areaId);
            if (!panel || !area) return;
            window.TabChartRenderer.initChartToggle(panel, spec.chartId, spec.title, {
                target: area,
                defaultCollapsed: Boolean(spec.defaultCollapsed),
                onExpand: () => {
                    if (this._leaderRelayPanel && spec.areaId === 'dm-leader-relay-area') {
                        this._leaderRelayPanel.setExpanded(true);
                    }
                    if (this._conceptDistribution && this._conceptDistribution.refreshViews
                            && spec.areaId.indexOf('concept') >= 0) {
                        this._conceptDistribution.refreshViews();
                    }
                    var resize = () => this._resizeChart();
                    if (typeof window.requestAnimationFrame === 'function') {
                        window.requestAnimationFrame(resize);
                    } else {
                        resize();
                    }
                },
                onCollapse: () => {
                    if (this._leaderRelayPanel && spec.areaId === 'dm-leader-relay-area') {
                        this._leaderRelayPanel.setExpanded(false);
                    }
                    this._setPointSettingsOpen(false);
                    this._setConceptSettingsOpen(null, false);
                    this._setConceptAttributionHelpOpen(null, false);
                    if (this._dragonTrendSettings && this._dragonTrendSettings.setOpen) {
                        this._dragonTrendSettings.setOpen(false);
                    }
                    if (this._strong10cmDragonTrendSettings && this._strong10cmDragonTrendSettings.setOpen) {
                        this._strong10cmDragonTrendSettings.setOpen(false);
                    }
                },
            });
        });
    }

    _initLeftColumnViewportSizing() {
        if (this._leftViewportUi) return;
        var onResize = () => this._syncLeftColumnViewportHeight();
        this._leftViewportUi = {onResize: onResize};
        window.addEventListener('resize', onResize);
        this._syncLeftColumnViewportHeight();
    }

    _syncLeftColumnViewportHeight() {
        var leftCol = document.querySelector('#dragon-map-page .dm-left-col');
        var page = document.getElementById('dragon-map-page');
        if (!leftCol || !leftCol.getBoundingClientRect || !page || !page.style) return;
        var toolbar = page.querySelector ? page.querySelector('.dm-toolbar') : null;
        var tabHeader = document.querySelector ? document.querySelector('.tab-header') : null;
        var stickyTop = 0;
        if (tabHeader && tabHeader.getBoundingClientRect) {
            var headerRect = tabHeader.getBoundingClientRect();
            if (headerRect && isFinite(Number(headerRect.bottom))) {
                stickyTop = Math.max(0, Number(headerRect.bottom));
            }
        }
        page.style.setProperty('--dm-toolbar-sticky-top', Math.round(stickyTop) + 'px');
        if (toolbar) {
            var toolbarHeight = Number(toolbar.offsetHeight);
            if (isFinite(toolbarHeight) && toolbarHeight > 0) {
                page.style.setProperty('--dm-toolbar-height', Math.round(toolbarHeight) + 'px');
            }
        }
        var rect = leftCol.getBoundingClientRect();
        if (!rect || !isFinite(Number(rect.top))) return;
        var height = DragonMapTab.remainingViewportHeight(window.innerHeight, rect.top, 12);
        // 页面根节点是共享真相源：左侧图列和右侧表格使用完全相同的剩余视口高度。
        page.style.setProperty('--dm-workspace-height', height + 'px');
    }

    _destroyLeftColumnViewportSizing() {
        var state = this._leftViewportUi;
        if (!state) return;
        window.removeEventListener('resize', state.onResize);
        var page = document.getElementById('dragon-map-page');
        if (page && page.style) page.style.removeProperty('--dm-workspace-height');
        this._leftViewportUi = null;
    }

    /** 自动宽度：算法、开关、窗口联动与临时态都在 DragonMapWidthControl。
     *  这里只在宽度真正变化时刷新容器与各图（含概念图与走势图）。 */
    _initWidthControl() {
        if (this._widthControl || !window.DragonMapWidthControl) return;
        this._widthControl = window.DragonMapWidthControl.create({
            onChange: (applyWidth) => { this._persist(); if (applyWidth) this._resizeChart(); },
        });
        this._widthControl.init();
    }

    _destroyWidthControl() {
        if (this._widthControl) this._widthControl.destroy();
        this._widthControl = null;
    }

    /** 所有要记忆化的控件 id 清单。 */
    static get CONTROL_IDS() {
        return ['dm-window', 'dm-metric', 'dm-view', 'dm-line-mode', 'dm-color', 'dm-circle',
            'dm-width', 'dm-height', 'dm-dt-height',
            'dm-main3-threshold', 'dm-dot-dim', 'dm-bars-main-board', 'dm-cycle-labels',
            'dm-concept-l1-height', 'dm-concept-strong-height', 'dm-todayzt-concept-height',
            'dm-rolling5-height'];
    }

    static get CONCEPT_HEIGHT_IDS() {
        return ['dm-concept-l1-height', 'dm-concept-strong-height',
            'dm-todayzt-concept-height', 'dm-rolling5-height'];
    }

    _markConceptHeightUserSet(id) {
        if (DragonMapTab.CONCEPT_HEIGHT_IDS.indexOf(id) < 0) return;
        var key = 'dm-concept-height-user-set';
        var state = {};
        try { state = JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch (e) { state = {}; }
        state[id] = true;
        try { localStorage.setItem(key, JSON.stringify(state)); } catch (e) { /* 静默 */ }
    }

    _applyConceptHeights() {
        [['dm-concept-l1-height', 'dm-concept-l1-panel'],
            ['dm-concept-strong-height', 'dm-concept-strong-panel'],
            ['dm-todayzt-concept-height', 'dm-todayzt-concept-panel'],
            ['dm-rolling5-height', 'dm-rolling5-concept-panel']].forEach(function (ids) {
            var input = document.getElementById(ids[0]);
            var panel = document.getElementById(ids[1]);
            if (!input || !panel) return;
            var height = DragonMapTab.normalizeConceptHeight(input.value);
            input.value = height;
            panel.style.height = height + 'px';
        });
    }

    _resizeConceptCharts() {
        this._applyConceptHeights();
        if (this._conceptDistribution) this._conceptDistribution.resize();
    }

    /** 从 localStorage 恢复控件状态。 */
    _restoreControls() {
        var KEY = 'dm-controls';
        var saved = {};
        try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { saved = {}; }
        var conceptHeightUserSet = {};
        try {
            conceptHeightUserSet = JSON.parse(
                localStorage.getItem('dm-concept-height-user-set') || '{}'
            ) || {};
        } catch (e) { conceptHeightUserSet = {}; }
        // 旧版本会在用户改动其他控件时一并保存 340px；没有“主动设置过”标记的 340
        // 视为历史默认值，迁移到新的 400px 默认。用户明确改过的值保持不动。
        DragonMapTab.CONCEPT_HEIGHT_IDS.forEach(function (id) {
            if (String(saved[id]) === '340' && conceptHeightUserSet[id] !== true) {
                saved[id] = DragonMapTab.DEFAULT_CONCEPT_HEIGHT;
            }
        });
        // 旧 checkbox 状态一次性迁移到连线下拉；新字段存在时始终优先。
        if (saved['dm-line-mode'] == null && saved['dm-leaders'] != null) {
            saved['dm-line-mode'] = saved['dm-leaders'] ? 'main3' : 'none';
        }
        // 「到过第一连线」已被「主板多次进前三」替换：旧值直接迁移，语义跟随新口径。
        if (saved['dm-line-mode'] === 'leaders') saved['dm-line-mode'] = 'main3';
        if (saved['dm-line-mode'] === 'all') saved['dm-line-mode'] = 'none';
        if (saved['dm-view'] && ['A', 'B', 'C', 'next-bars'].indexOf(saved['dm-view']) < 0) saved['dm-view'] = 'B';
        if (saved['dm-color'] && ['none', 'pct', 'next'].indexOf(saved['dm-color']) < 0) saved['dm-color'] = 'next';
        this._scatterColor = ['none', 'pct', 'next'].indexOf(saved['dm-scatter-color']) >= 0
            ? saved['dm-scatter-color'] : (saved['dm-color'] || 'next');
        this._barsViewActive = false;
        DragonMapTab.CONTROL_IDS.forEach(function (id) {
            if (saved[id] == null) return;
            var el = document.getElementById(id);
            if (!el) return;
            if (el.type === 'checkbox') el.checked = saved[id] === true;
            else if (id === 'dm-width') el.value = DragonMapTab.normalizeWidth(saved[id]);
            else if (id === 'dm-height') el.value = DragonMapTab.normalizeMainHeight(saved[id]);
            else if (id === 'dm-main3-threshold') {
                el.value = String(DragonMapTab.main3Threshold(saved[id]));
            } else if (id === 'dm-metric') {
                var spec = DragonMapTab.metricSpec(saved[id]);
                el.value = spec.metric + ':' + spec.topN;
            } else el.value = saved[id];
        });
        // 恢复柱视图时，先恢复之前的散点颜色，再由视图同步强制显示 next。
        var color = document.getElementById('dm-color');
        if (color && saved['dm-view'] === 'next-bars') color.value = this._scatterColor;
    }

    /** 把所有控件状态写进 localStorage。 */
    _persist() {
        var KEY = 'dm-controls';
        var state = {};
        DragonMapTab.CONTROL_IDS.forEach(function (id) {
            var el = document.getElementById(id);
            if (!el) return;
            state[id] = el.type === 'checkbox' ? el.checked : el.value;
        });
        state['dm-scatter-color'] = this._isBarsView() ? this._scatterColor : this._val('dm-color', 'next');
        // 自动宽度开关与其它控件同存 dm-controls（模板里不是输入控件，单独登记）。
        state['dm-width-auto'] = this._widthControl ? this._widthControl.isAuto() : false;
        try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* 静默 */ }
    }

    _bind(id, evt, fn) {
        var e = document.getElementById(id);
        if (!e) return;
        e.addEventListener(evt, fn);
        // 记名登记：destroy 时必须逐条解绑，避免切走 Tab 后旧闭包继续持有实例。
        this._boundEvents.push({element: e, event: evt, handler: fn});
    }

    _unbindAll() {
        (this._boundEvents || []).forEach(function (entry) {
            entry.element.removeEventListener(entry.event, entry.handler);
        });
        this._boundEvents = [];
    }

    /** main3 模式缺少可用计次载荷时提示一次：避免用户把「一条线都没画」误解成「没有股票达标」。
     *  载荷恢复可用后重置标记，下一轮异常可以再次提示。 */
    _syncMain3DataNotice(data) {
        if (this._isBarsView()) return;
        if (!data || this._val('dm-line-mode', 'none') !== 'main3') return;
        var track = DragonMapTab.strongTrack();
        if (track && track.windowSpec(data)) {
            this._main3DataNoticeShown = false;
            return;
        }
        if (this._main3DataNoticeShown) return;
        this._main3DataNoticeShown = true;
        this._showNotice('主板进前三计次数据不可用，已暂停自动连线');
    }

    /** 「至少进入前三」只在主板多次进前三模式下出现；其余模式隐藏但保留已选阈值。
     *  弹层正开着时同步重算锚定位置——阈值行显隐会改面板高度。 */
    _syncLineModeUi() {
        var row = document.getElementById('dm-main3-threshold-row');
        if (!row) return;
        row.hidden = this._isBarsView() || this._val('dm-line-mode', 'none') !== 'main3';
        if (this._pointSettingsUi && !this._pointSettingsUi.panel.hidden) {
            this._positionPointSettings();
        }
    }

    _isBarsView() { return this._val('dm-view', 'B') === 'next-bars'; }

    /** 临时禁用仅散点有意义的设置，但保留用户的值供返回时恢复。 */
    _syncPointViewUi() {
        var bars = this._isBarsView();
        var color = document.getElementById('dm-color');
        if (color) {
            if (bars && !this._barsViewActive) {
                this._scatterColor = ['none', 'pct', 'next'].indexOf(color.value) >= 0 ? color.value : 'next';
            }
            if (bars) color.value = 'next';
            else if (this._barsViewActive) color.value = this._scatterColor || 'next';
        }
        this._barsViewActive = bars;
        ['dm-line-mode', 'dm-main3-threshold', 'dm-color', 'dm-circle', 'dm-dot-dim', 'dm-cycle-labels'].forEach(function (id) {
            var control = document.getElementById(id);
            if (control) control.disabled = bars;
        });
        ['dm-bars-main-board-row', 'dm-bars-note'].forEach(function (id) {
            var row = document.getElementById(id);
            if (row) row.hidden = !bars;
        });
        if (bars) {
            if (this._leaveTimer) clearTimeout(this._leaveTimer);
            this._leaveTimer = null;
            this._currentHoverCode = null;
            this._currentHoverPoint = null;
            this._hideStockTip();
        }
    }

    _val(id, dflt) {
        var e = document.getElementById(id);
        var v = e ? e.value : '';
        return (v === '' || v == null) ? dflt : v;
    }

    _checked(id) {
        var e = document.getElementById(id);
        return e ? e.checked : false;
    }

    async fetchData() {
        this._initOnce();
        var requestSeq = ++this._replayRequestSeq;
        var metricSpec = this._metricSpec();
        var url = '/api/dragon_map?window_days=' + encodeURIComponent(this._val('dm-window', 15)) +
            '&metric=' + encodeURIComponent(metricSpec.metric) +
            '&top_n=' + metricSpec.topN +
            '&trade_date=' + encodeURIComponent(this.getTradeDateParam());   // 日历进度条联动
        if (this._checked('dm-cycle-labels') && !this._isBarsView()) url += '&include_cycle=1';
        var mainRequest = QP.fetchJson(url);
        // 概念柱图与点图只共享筛选参数，不依赖点图响应；同时取数，
        // 不再把主图下载、渲染时间叠加到四张柱图的等待时间上。
        if (this._conceptDistribution) {
            this._conceptDistribution.load({
                windowDays: this._val('dm-window', 15),
                metric: metricSpec.metric,
                topN: metricSpec.topN,
                tradeDate: this.getTradeDateParam(),
            });
        }
        var data = await mainRequest;
        return requestSeq === this._replayRequestSeq
            ? data : {__dragonMapStaleRequest: true};
    }

    render(data) {
        if (data && data.__dragonMapStaleRequest) return;
        this._data = data;
        this._syncLeftColumnViewportHeight();
        if (!data || !data.stocks) {
            var status = document.getElementById('dm-status');
            if (status) status.textContent = '无数据';
            return;
        }
        var visibleDays = (data.days || []).map(String);
        if (this._selectedDate && visibleDays.indexOf(this._selectedDate) < 0) {
            this._selectedDate = null;
            if (this._conceptDistribution && this._conceptDistribution.setSelectedDate) {
                this._conceptDistribution.setSelectedDate(null);
            }
        }
        // 已选列表只响应用户的行点击、单卡删除和清空动作。日期/数据窗口变化时，
        // 当前没有轨迹的股票只是不画线，不能替用户从列表中删除。
        var status = document.getElementById('dm-status');
        if (status) {
            status.textContent = 'OK: ' + (data.stocks.length) + ' 只票, ' +
                (data.days ? data.days.length : 0) + ' 天' +
                (data.trade_date ? ' · 基准 ' + data.trade_date : '') +
                (data.is_trading ? ' · 🔴盘中实时' : '');
        }
        this._syncMain3DataNotice(data);
        this.rerender();
        this._renderEarnLossChart();
        this._renderDragonTrendChart();   // 走势图异步 fetch+渲染，不阻塞主图
        // 跨周期脉络随后台轮询/切日期/切窗口一起原位刷新；折叠状态下模块内部直接跳过请求。
        if (this._leaderRelayPanel) this._leaderRelayPanel.refresh();
        if (this._selectionPanel) {
            this._renderSelectionPanel();
        }
        var latestDate = data.days && data.days.length
            ? String(data.days[data.days.length - 1])
            : (data.trade_date ? String(data.trade_date) : '');
        // 后台主图刷新不得把用户已经锚定的历史日拨回窗口末日。右栏与题材池
        // 始终共用同一个显式选中日期；只有未选过日期时才落到最新日。
        var activeDate = this._selectedDate || latestDate;
        if (this._rightPanel) {
            var datasetKey = data.trade_date || latestDate;
            var datasetChanged = latestDate && this._rightPanelDatasetKey !== datasetKey;
            if (datasetChanged) {
                this._rightPanelDatasetKey = datasetKey;
                this._rightPanel.setDate(activeDate);
            } else {
                this._rightPanel.refreshSelection();
            }
            // 日期未变的轮询也要刷新当前可见右栏 Tab；隐藏 Tab 不发请求。
            // setDate 已包含首次/日期切换加载，因此这里只补同日期刷新。
            if (!datasetChanged && this._rightPanel.refreshCurrent) {
                this._rightPanel.refreshCurrent();
            }
        }
        if (this._topicPool && activeDate) this._topicPool.setDate(activeDate);
    }

    _initPointSettings() {
        if (this._pointSettingsUi) return;
        var trigger = document.getElementById('dm-point-settings-trigger');
        var panel = document.getElementById('dm-point-settings');
        var close = document.getElementById('dm-point-settings-close');
        if (!trigger || !panel || !close) return;
        var self = this;
        var onTrigger = function () { self._setPointSettingsOpen(panel.hidden); };
        var onClose = function () { self._setPointSettingsOpen(false); };
        var onPointerDown = function (event) {
            if (panel.hidden) return;
            var target = event && event.target;
            if (panel.contains(target) || trigger.contains(target)) return;
            self._setPointSettingsOpen(false);
        };
        var onKeydown = function (event) {
            if (event && event.key === 'Escape') self._setPointSettingsOpen(false);
        };
        var onResize = function () {
            if (!panel.hidden) self._positionPointSettings();
        };
        this._pointSettingsUi = {trigger: trigger, panel: panel, close: close,
            onTrigger: onTrigger, onClose: onClose, onPointerDown: onPointerDown,
            onKeydown: onKeydown, onResize: onResize};
        trigger.addEventListener('click', onTrigger);
        close.addEventListener('click', onClose);
        document.addEventListener('pointerdown', onPointerDown);
        document.addEventListener('keydown', onKeydown);
        window.addEventListener('resize', onResize);
        this._setPointSettingsOpen(false);
    }

    _setPointSettingsOpen(open) {
        var ui = this._pointSettingsUi;
        if (!ui) return;
        open = !!open;
        ui.panel.hidden = !open;
        ui.trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
        ui.trigger.setAttribute('aria-label', open ? '关闭点图设置' : '打开点图设置');
        if (open) this._positionPointSettings();
    }

    _positionPointSettings() {
        var ui = this._pointSettingsUi;
        if (!ui) return;
        var panel = ui.panel;
        if (typeof window.computeAnchoredBox === 'function') {
            // 面板高度随「主板多次进前三」阈值行展开而变化，按实际内容高度锚定才不会跑偏。
            var box = window.computeAnchoredBox(ui.trigger, {
                width: 300, gap: 10, sideThreshold: 0,
                anchorVertical: true, height: Number(panel.offsetHeight) || 344, vMargin: 24,
            });
            panel.style.left = box.left + 'px';
            panel.style.right = 'auto';
            panel.style.top = box.top;
            panel.style.transform = box.transform || 'none';
            panel.style.width = box.width + 'px';
            panel.style.maxHeight = box.maxHeight + 'px';
            return;
        }
        panel.style.left = 'auto';
        panel.style.right = '56px';
        panel.style.top = '12px';
        panel.style.transform = 'none';
    }

    _destroyPointSettings() {
        var ui = this._pointSettingsUi;
        if (!ui) return;
        ui.trigger.removeEventListener('click', ui.onTrigger);
        ui.close.removeEventListener('click', ui.onClose);
        document.removeEventListener('pointerdown', ui.onPointerDown);
        document.removeEventListener('keydown', ui.onKeydown);
        window.removeEventListener('resize', ui.onResize);
        ui.panel.hidden = true;
        this._pointSettingsUi = null;
    }

    _initConceptSettings() {
        if (this._conceptSettingsUi) return;
        var self = this;
        var items = ['l1', 'strong', 'today_zt', 'rolling5'].map(function (key) {
            var prefix = key === 'rolling5' ? 'dm-rolling5' : 'dm-concept-' + key;
            var trigger = document.getElementById(prefix + '-settings-trigger');
            var panel = document.getElementById(prefix + '-settings-panel');
            var close = document.getElementById(prefix + '-settings-close');
            return trigger && panel && close
                ? {key: key, trigger: trigger, panel: panel, close: close} : null;
        }).filter(Boolean);
        if (!items.length) return;
        items.forEach(function (ui) {
            ui.onTrigger = function () {
                var open = ui.panel.hidden;
                self._setPointSettingsOpen(false);
                self._setConceptAttributionHelpOpen(null, false);
                self._setConceptSettingsOpen(ui.key, open);
            };
            ui.onClose = function () {
                self._setConceptAttributionHelpOpen(null, false);
                self._setConceptSettingsOpen(null, false);
            };
            ui.trigger.addEventListener('click', ui.onTrigger);
            ui.close.addEventListener('click', ui.onClose);
        });
        var onPointerDown = function (event) {
            var target = event && event.target;
            var inside = items.some(function (ui) {
                return !ui.panel.hidden && (ui.panel.contains(target) || ui.trigger.contains(target));
            });
            if (!inside) self._setConceptSettingsOpen(null, false);
        };
        var onKeydown = function (event) {
            if (event && event.key === 'Escape') self._setConceptSettingsOpen(null, false);
        };
        var onResize = function () {
            var openUi = items.find(function (ui) { return !ui.panel.hidden; });
            if (openUi) self._positionConceptSettings(openUi);
        };
        this._conceptSettingsUi = {items: items, onPointerDown: onPointerDown,
            onKeydown: onKeydown, onResize: onResize};
        document.addEventListener('pointerdown', onPointerDown);
        document.addEventListener('keydown', onKeydown);
        window.addEventListener('resize', onResize);
        this._setConceptSettingsOpen(null, false);
    }

    _setConceptSettingsOpen(key, open) {
        var state = this._conceptSettingsUi;
        if (!state) return;
        state.items.forEach(function (ui) {
            var active = !!open && ui.key === key;
            ui.panel.hidden = !active;
            ui.trigger.setAttribute('aria-expanded', active ? 'true' : 'false');
            ui.trigger.setAttribute('aria-label', (active ? '关闭' : '打开') +
                (ui.key === 'l1' ? '一级概念图设置'
                    : (ui.key === 'strong' ? '强势概念图设置'
                        : (ui.key === 'today_zt' ? '今日涨停概念图设置' : '近五日题材统计图设置'))));
        });
        if (open) {
            var activeUi = state.items.find(function (ui) { return ui.key === key; });
            if (activeUi) this._positionConceptSettings(activeUi);
        }
    }

    _positionConceptSettings(ui) {
        if (!ui) return;
        if (typeof window.computeAnchoredBox === 'function') {
            var box = window.computeAnchoredBox(ui.trigger, {
                width: 360, gap: 10, sideThreshold: 0,
                anchorVertical: true, height: 176, vMargin: 24,
            });
            ui.panel.style.left = box.left + 'px';
            ui.panel.style.right = 'auto';
            ui.panel.style.top = box.top;
            ui.panel.style.transform = box.transform || 'none';
            ui.panel.style.width = box.width + 'px';
            ui.panel.style.maxHeight = box.maxHeight + 'px';
            return;
        }
        ui.panel.style.left = 'auto';
        ui.panel.style.right = '56px';
        ui.panel.style.top = '10px';
        ui.panel.style.transform = 'none';
    }

    _destroyConceptSettings() {
        var state = this._conceptSettingsUi;
        if (!state) return;
        state.items.forEach(function (ui) {
            ui.trigger.removeEventListener('click', ui.onTrigger);
            ui.close.removeEventListener('click', ui.onClose);
            ui.panel.hidden = true;
        });
        document.removeEventListener('pointerdown', state.onPointerDown);
        document.removeEventListener('keydown', state.onKeydown);
        window.removeEventListener('resize', state.onResize);
        this._conceptSettingsUi = null;
    }

    _initConceptAttributionHelp() {
        if (this._conceptAttributionHelpUi) return;
        var triggers = ['l1', 'strong'].map(function (key) {
            return document.getElementById('dm-concept-' + key + '-attribution-help');
        }).filter(Boolean);
        var panel = document.getElementById('dm-concept-attribution-help-panel');
        var close = document.getElementById('dm-concept-attribution-help-close');
        if (!triggers.length || !panel || !close) return;
        if (window.HelpPopover && typeof window.HelpPopover.decorate === 'function') {
            window.HelpPopover.decorate(panel);
        }
        var self = this;
        triggers.forEach(function (trigger) {
            trigger._dmAttributionHelpClick = function () {
                self._setConceptAttributionHelpOpen(trigger, panel.hidden);
            };
            trigger.addEventListener('click', trigger._dmAttributionHelpClick);
        });
        var onClose = function () { self._setConceptAttributionHelpOpen(null, false); };
        var onPointerDown = function (event) {
            if (panel.hidden) return;
            var target = event && event.target;
            if (panel.contains(target) || triggers.some(function (trigger) {
                return trigger.contains(target);
            })) return;
            self._setConceptAttributionHelpOpen(null, false);
        };
        var onKeydown = function (event) {
            if (event && event.key === 'Escape') self._setConceptAttributionHelpOpen(null, false);
        };
        var onResize = function () {
            var active = triggers.find(function (trigger) {
                return trigger.getAttribute('aria-expanded') === 'true';
            });
            if (!panel.hidden && active) self._positionConceptAttributionHelp(active);
        };
        this._conceptAttributionHelpUi = {triggers: triggers, panel: panel, close: close,
            onClose: onClose, onPointerDown: onPointerDown, onKeydown: onKeydown, onResize: onResize};
        close.addEventListener('click', onClose);
        document.addEventListener('pointerdown', onPointerDown);
        document.addEventListener('keydown', onKeydown);
        window.addEventListener('resize', onResize);
        this._setConceptAttributionHelpOpen(null, false);
    }

    _setConceptAttributionHelpOpen(trigger, open) {
        var state = this._conceptAttributionHelpUi;
        if (!state) return;
        open = !!open && !!trigger;
        state.panel.hidden = !open;
        state.triggers.forEach(function (item) {
            item.setAttribute('aria-expanded', open && item === trigger ? 'true' : 'false');
        });
        if (open) {
            this._setPointSettingsOpen(false);
            this._positionConceptAttributionHelp(trigger);
        }
    }

    _positionConceptAttributionHelp(trigger) {
        var state = this._conceptAttributionHelpUi;
        if (!state || !trigger) return;
        if (typeof window.computeAnchoredBox === 'function') {
            var box = window.computeAnchoredBox(trigger, {
                width: 380, gap: 10, sideThreshold: 0, anchorVertical: true,
                height: state.panel.offsetHeight || 360, vMargin: 16,
            });
            state.panel.style.left = box.left + 'px';
            state.panel.style.right = 'auto';
            state.panel.style.top = box.top;
            state.panel.style.transform = box.transform || 'none';
            state.panel.style.width = box.width + 'px';
            state.panel.style.maxHeight = box.maxHeight + 'px';
            return;
        }
        state.panel.style.left = 'auto';
        state.panel.style.right = '32px';
        state.panel.style.top = '72px';
        state.panel.style.transform = 'none';
    }

    _destroyConceptAttributionHelp() {
        var state = this._conceptAttributionHelpUi;
        if (!state) return;
        state.triggers.forEach(function (trigger) {
            trigger.removeEventListener('click', trigger._dmAttributionHelpClick);
            delete trigger._dmAttributionHelpClick;
            trigger.setAttribute('aria-expanded', 'false');
        });
        state.close.removeEventListener('click', state.onClose);
        document.removeEventListener('pointerdown', state.onPointerDown);
        document.removeEventListener('keydown', state.onKeydown);
        window.removeEventListener('resize', state.onResize);
        state.panel.hidden = true;
        this._conceptAttributionHelpUi = null;
    }

    /** 全市场赚亏效应柱状图（龙头图下方，同天数同宽度，对比着看）。
     *  数据来自后端返回的 earn_loss（market_daily_metrics 的隔日盈/亏 + 日内盈/亏）。
     *  涨红跌绿铁律：赚钱红/亏钱绿。金额单位元，tooltip 按「亿」展示。 */
    _renderEarnLossChart() {
        if (typeof ChartManager === 'undefined') return;
        var area = document.getElementById('dm-earnloss-area');
        if (!area || !this._data || !this._data.earn_loss) return;
        var el = this._data.earn_loss;
        var days = this._data.days || [];
        var xLabels = days.map(function (d) { return String(d).slice(5); });
        var plotGrid = DragonMapTab.PLOT_GRID;
        // 4 系列：隔日盈(红)/隔日亏(绿)/日内盈(红浅)/日内亏(绿浅)，单位转亿（÷1e8）
        var toYi = function (v) { return v != null ? v / 1e8 : null; };
        var option = {
            animation: false,
            title: { text: '全市场赚亏效应', left: 'center', textStyle: {
                fontSize: DragonMapTab.CHART_TYPOGRAPHY.titleFontSize,
                color: '#475569', fontWeight: 600,
            } },
            tooltip: {
                // 浮层不显示；日期背景由显式 graphic 绘制，宽度与首尾半格日期槽位严格一致。
                showContent: false,
                trigger: 'axis', confine: true,
                backgroundColor: 'rgba(255,255,255,0.96)', borderColor: '#e2e8f0', borderWidth: 1,
                textStyle: { color: '#1e293b', fontSize: 12 },
                axisPointer: { type: 'none' },
                formatter: function (params) {
                    if (!params || !params.length) return '';
                    var di = params[0].dataIndex;
                    var dateStr = days[di] ? String(days[di]) : '';
                    var rows = params.map(function (p) {
                        var v = p.value;
                        return '<tr><td style="padding:1px 8px 1px 0;">' + p.marker + p.seriesName +
                            '</td><td style="padding:1px 0 1px 12px;text-align:right;color:' + p.color + ';">' +
                            (v != null ? (v >= 0 ? '+' : '') + v.toFixed(1) + ' 亿' : '—') + '</td></tr>';
                    }).join('');
                    return '<div style="font-weight:600;margin-bottom:4px;">' + dateStr.slice(5) + '</div>' +
                        '<table style="font-size:12px;border-collapse:collapse;">' + rows + '</table>';
                },
            },
            legend: { top: 24, textStyle: {
                fontSize: DragonMapTab.CHART_TYPOGRAPHY.legendFontSize,
                color: '#64748b',
            } },
            // 与主龙头图、10日龙、30日龙使用同一水平绘图区；top 保留标题和 legend 空间。
            grid: { left: plotGrid.left, right: plotGrid.right, top: 56, bottom: 65 },
            xAxis: {
                type: 'category', data: xLabels, boundaryGap: true,
                axisLabel: DragonMapTab.categoryDateAxisLabel(days, this._selectedDate),
                axisLine: { lineStyle: { color: '#cbd5e1' } },
            },
            yAxis: {
                type: 'value',
                name: '盈亏额(亿)', nameLocation: 'end',
                nameTextStyle: { color: '#475569',
                    fontSize: DragonMapTab.CHART_TYPOGRAPHY.yAxisFontSize,
                    fontWeight: 600, padding: [0, 0, 6, 0] },
                axisLabel: { color: '#475569',
                    fontSize: DragonMapTab.CHART_TYPOGRAPHY.yAxisFontSize,
                    fontWeight: 600, formatter: function (v) { return Math.round(v); } },
                axisLine: { lineStyle: { color: '#cbd5e1' } },
                splitLine: { lineStyle: { color: '#f1f5f9' } },
            },
            series: [
                { name: '隔日盈', type: 'bar', stack: 'earn-loss', clip: false, data: el.map(function (e) { return toYi(e.prev_earn); }),
                  itemStyle: { color: '#dc2626' }, barWidth: '60%' },
                { name: '隔日亏', type: 'bar', stack: 'earn-loss', clip: false, data: el.map(function (e) { return toYi(e.prev_loss); }),
                  itemStyle: { color: '#16a34a' } },
                { name: '日内盈', type: 'bar', stack: 'earn-loss', clip: false, data: el.map(function (e) { return toYi(e.intraday_earn); }),
                  itemStyle: { color: '#f87171' } },
                { name: '日内亏', type: 'bar', stack: 'earn-loss', clip: false, data: el.map(function (e) { return toYi(e.intraday_loss); }),
                  itemStyle: { color: '#4ade80' } },
            ],
        };
        ChartManager.createChartByElement('DragonMap::earnloss', area, option);
        this._bindEarnLossDateSelection();
        if (this._lastDayDi >= 0) this._syncEarnLossHighlight(this._lastDayDi);
    }

    _bindEarnLossDateSelection() {
        if (typeof ChartManager === 'undefined') return;
        var chart = ChartManager.getChart('DragonMap::earnloss');
        if (!chart || !chart.getZr || chart._dmDateSelectionBound) return;
        var zr = chart.getZr();
        if (!zr || !zr.on) return;
        chart._dmDateSelectionBound = true;
        var self = this;
        var dayIndexAt = function (offsetX) {
            var rawIndex = chart.convertFromPixel({xAxisIndex: 0}, offsetX);
            if (Array.isArray(rawIndex)) rawIndex = rawIndex[0];
            var dayIndex = Math.round(rawIndex);
            return isFinite(dayIndex) && self._data && self._data.days
                && dayIndex >= 0 && dayIndex < self._data.days.length ? dayIndex : -1;
        };
        zr.on('mousemove', function (event) {
            if (!event) return;
            var dayIndex = dayIndexAt(event.offsetX);
            if (dayIndex >= 0 && self._lastDayDi !== dayIndex) self._syncAllDayHover(dayIndex);
        });
        zr.on('mouseout', function () {
            if (self._lastDayDi !== -1) self._syncAllDayHover(-1);
        });
        zr.on('click', function (event) {
            if (!event) return;
            var dayIndex = dayIndexAt(event.offsetX);
            if (dayIndex < 0) return;
            self._onDateButtonClick(dayIndex);
        });
    }

    /** 全市场龙头走势图（左侧列底部两张卡片，复用情绪页弹窗共享图组件）。
     *  10 厘米强势龙头单线在今日涨停概念图之后，10/30 日双 grid 图之前；
     *  两张卡片只取一次市场龙头接口并按同一日期窗口对齐。
     *  数据走独立 API /api/market_dragon_trend?days=N&trade_date=基准日，取回后按龙头图 days
     *  去做日期 join 对齐（保证 4 图联动时 dataIndex 指向同一天）。
     *  渲染复用 ConceptMetricsPopup.renderDragonChart（= _renderDragonCombinedChart）。
     *  与情绪页弹窗的差异（通过 options 覆盖）：
     *    - zoomToggle:false 去掉放大按钮（窄列场景宽度统一跟随 dm-width，不需单独放大）；
     *    - dataZoom:false 去掉 slider/inside 缩放，鼠标在图上滚动时让页面正常上下滚；
     *    - baseWidth:null 宽度跟随容器，与上方龙头图/赚亏图同宽；
     *    - compactLayout:true 紧凑布局（每片 title + legend 共用安全带，避开相邻日期轴）。
     *  名字策略与图片高度收进标题带齿轮弹层。 */
    /** 读走势图高度输入框（#dm-dt-height），带范围兜底。 */
    _getDragonTrendHeight() {
        if (this._dragonTrendSettings && this._dragonTrendSettings.getHeight) {
            return this._dragonTrendSettings.getHeight();
        }
        var v = parseInt(this._val('dm-dt-height', 620), 10);
        if (isNaN(v) || v < 300) v = 300;
        if (v > 1400) v = 1400;
        return v;
    }

    _initDragonTrendSettings() {
        if (!window.DragonTrendSettings) return;
        if (!this._strong10cmDragonTrendSettings) {
            var strongRoot = document.getElementById('dm-strong10cm-dragon-panel');
            if (strongRoot) {
                this._strong10cmDragonTrendSettings = window.DragonTrendSettings.create({
                    root: strongRoot,
                    idPrefix: 'dm-strong10cm-dt',
                    variant: 'name',
                    title: '10厘米强势龙头走势设置',
                    triggerLabel: '打开10厘米强势龙头走势设置',
                });
            }
        }
        if (!this._dragonTrendSettings) {
            var root = document.getElementById('dm-dragontrend-panel');
            if (!root) return;
            this._dragonTrendSettings = window.DragonTrendSettings.create({
                root: root,
                idPrefix: 'dm-dt',
                variant: 'height',
                heightInputId: 'dm-dt-height',
                height: 620,
                onHeightChange: (value) => this._applyDragonTrendHeight(value),
            });
        }
    }

    _applyDragonTrendHeight(value, shouldPersist) {
        var height = window.DragonTrendSettings
            ? window.DragonTrendSettings.normalizeHeight(value, 620)
            : Math.max(300, Math.min(1400, parseInt(value, 10) || 620));
        var input = document.getElementById('dm-dt-height');
        var area = document.getElementById('dm-dragontrend-area');
        if (input) input.value = height;
        if (area) area.style.height = height + 'px';
        if (shouldPersist !== false) this._persist();
        if (this._dragonTrendChart && !this._dragonTrendChart.isDisposed()) {
            try { this._dragonTrendChart.resize(); } catch (e) {}
        }
    }

    _destroyDragonTrendSettings() {
        if (this._strong10cmDragonTrendSettings && this._strong10cmDragonTrendSettings.destroy) {
            this._strong10cmDragonTrendSettings.destroy();
        }
        this._strong10cmDragonTrendSettings = null;
        if (this._dragonTrendSettings && this._dragonTrendSettings.destroy) {
            this._dragonTrendSettings.destroy();
        }
        this._dragonTrendSettings = null;
    }

    async _renderDragonTrendChart() {
        var area = document.getElementById('dm-dragontrend-area');
        var strongArea = document.getElementById('dm-strong10cm-dragon-area');
        if (!area || !strongArea) return;
        // 先销毁旧实例（切天数/重渲染时避免重复堆叠 + 释放旧 echarts）
        this._destroyDragonTrendChart();

        var CMP = window.ConceptMetricsPopup;
        if (!CMP || typeof CMP.renderDragonChart !== 'function') return;

        // 天数沿用龙头图当前天数（与工具栏 dm-window 一致），确保日期范围对齐
        var days = (this._data && this._data.days) ? this._data.days.length : parseInt(this._val('dm-window', 15), 10) || 15;

        var resp;
        try {
            var url = '/api/market_dragon_trend?days=' + encodeURIComponent(days);
            var tradeDate = this._data && this._data.trade_date ? String(this._data.trade_date) : '';
            if (tradeDate) url += '&trade_date=' + encodeURIComponent(tradeDate);
            resp = await QP.fetchJson(url);
        } catch (e) { return; }
        if (!resp || !resp.has_data || !resp.dates || !resp.dates.length) {
            area.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:#999;font-size:13px;">走势图无数据</div>';
            strongArea.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:#999;font-size:13px;">走势图无数据</div>';
            return;
        }

        // ── 日期 join：以龙头图 days 为基准对齐走势图数据 ──
        // 龙头图 days 与走势图 dates 可能不完全重合（不同数据源反推交易日），直接用走势图 dates
        // 会导致 4 图联动时 dataIndex 指错天。这里按龙头图 days 重建走势图的 dates/数据数组：
        //   龙头图有、走势图有 → 取走势图数据
        //   龙头图有、走势图无 → 该天填 null（点位缺失，不报错）
        //   龙头图无、走势图有 → 丢弃（走势图宽度跟随龙头图，多余日期无意义）
        var aligned = this._alignDragonTrendToDays(resp);

        var plotGrid = DragonMapTab.PLOT_GRID;
        var typography = DragonMapTab.CHART_TYPOGRAPHY;
        var selectedDateColor = DragonMapTab.selectedDateColor();
        var strongRet = CMP.renderDragonChart(strongArea, aligned, {
            rgHostSelector: this._strong10cmDragonTrendSettings
                ? this._strong10cmDragonTrendSettings.nameHostSelector
                : '#dm-strong10cm-dt-name-host',
            title10cmStrong: '10厘米强势龙头走势',
            showStrong10cm: true,
            // 独立卡片只画新增的单线，不再重复下方 10 日、30 日分市场走势。
            showMarketGroups: false,
            baseWidth: null,
            zoomedWidth: null,
            baseHeight: 340,
            zoomedHeight: 340,
            zoomToggle: false,
            dataZoom: false,
            onZoom: function () {},
            compactLayout: true,
            showPointSymbols: true,
            pointSymbol: 'emptyCircle',
            pointSymbolSize: 4,
            gridLeft: plotGrid.left,
            gridRight: plotGrid.right,
            titleFontSize: typography.titleFontSize,
            legendFontSize: typography.legendFontSize,
            xAxisFontSize: typography.xAxisFontSize,
            yAxisFontSize: typography.yAxisFontSize,
            xAxisBoundaryGap: true,
            zoomed: false,
            selectedDate: this._selectedDate,
            selectedDateColor: selectedDateColor,
        });
        if (strongRet && strongRet.chart) {
            this._strong10cmDragonChart = strongRet.chart;
            this._strong10cmDragonTrendControls = strongRet.controls || null;
            this._bindDragonTrendDateSelection(this._strong10cmDragonChart, [0]);
        }

        var ret = CMP.renderDragonChart(area, aligned, {
            rgHostSelector: this._dragonTrendSettings
                ? this._dragonTrendSettings.nameHostSelector
                : '#dm-dt-name-host',
            title10d: '龙头走势 · 10日龙（全市场分市场）',
            title30d: '龙头走势 · 30日龙（全市场分市场）',
            // 宽度跟随容器（不写死），与上方龙头图/赚亏图同宽（受 dm-width 控制）。
            baseWidth: null,
            zoomedWidth: null,
            // 高度跟随用户输入（走势图下方的 dm-dt-height 输入框），默认 620。
            baseHeight: this._getDragonTrendHeight(),
            zoomedHeight: this._getDragonTrendHeight(),
            // 不需要放大按钮（嵌入窄列，宽度统一跟随 dm-width）。
            zoomToggle: false,
            // 嵌入长页面时不占用滚轮；整体情绪弹窗等其他入口仍使用共享组件默认 dataZoom。
            dataZoom: false,
            // 无同行兄弟图，覆盖情绪页默认的 onZoom（隐藏兄弟 cell）行为。
            onZoom: function () {},
            // 紧凑布局：每片 title + legend 共用单行安全带，避开上片日期并尽量保留曲线高度。
            compactLayout: true,
            showPointSymbols: true,
            pointSymbol: 'emptyCircle',
            pointSymbolSize: 4,
            gridLeft: plotGrid.left,
            gridRight: plotGrid.right,
            titleFontSize: typography.titleFontSize,
            legendFontSize: typography.legendFontSize,
            xAxisFontSize: typography.xAxisFontSize,
            yAxisFontSize: typography.yAxisFontSize,
            xAxisBoundaryGap: true,
            zoomed: false,
            selectedDate: this._selectedDate,
            selectedDateColor: selectedDateColor,
            // 末端名字不做 Y 方向固定错位——让每个名字紧跟各自曲线终点（position:'right', offset:0）。
            // 避免固定阶梯 offset 把名字推离终点、甚至按市场顺序遮盖涨幅更高的线。
            endLabelYOffset: { main: 0, cyb: 0, kcb: 0, bj: 0 },
        });
        // renderDragonChart 透传 createWithControls 的 {chart, controls}，存起来供联动/销毁用
        if (ret && ret.chart) {
            this._dragonTrendChart = ret.chart;
            this._dragonTrendControls = ret.controls || null;
            this._bindDragonTrendDateSelection(this._dragonTrendChart, [0, 1]);
        }
    }

    /** 把走势图 API 返回的数据按龙头图 days 重新对齐。
     *  返回 {dates, dragon_by_market_10d, dragon_by_market_30d}，dates === 龙头图 days（保证 dataIndex 一致）。
     *  走势图缺失的日期，dragon_by_market_* 对应位置填 null。 */
    _alignDragonTrendToDays(resp) {
        var myDays = (this._data && this._data.days) ? this._data.days.map(String) : [];
        if (!myDays.length) {
            // 兜底：龙头图没 days 时直接用走势图原数据（不 join）
            return resp;
        }
        // 走势图 dates → index 映射（用 String 统一类型）
        var srcMap = {};
        var srcDates = (resp.dates || []).map(String);
        for (var i = 0; i < srcDates.length; i++) { srcMap[srcDates[i]] = i; }

        var arr10 = resp.dragon_by_market_10d || [];
        var arr30 = resp.dragon_by_market_30d || [];
        var arrStrong10cm = resp.dragon_10cm_strong || [];
        var out10 = [], out30 = [], outStrong10cm = [];
        for (var d = 0; d < myDays.length; d++) {
            var si = srcMap[myDays[d]];
            if (si != null) {
                out10.push(arr10[si] != null ? arr10[si] : null);
                out30.push(arr30[si] != null ? arr30[si] : null);
                outStrong10cm.push(arrStrong10cm[si] != null ? arrStrong10cm[si] : null);
            } else {
                out10.push(null);
                out30.push(null);
                outStrong10cm.push(null);
            }
        }
        return {
            has_data: true,
            dates: myDays,
            dragon_10cm_strong: outStrong10cm,
            dragon_by_market_10d: out10,
            dragon_by_market_30d: out30,
        };
    }

    /** 销毁走势图 echarts 实例 + 清 controls host。 */
    _destroyDragonTrendChart() {
        [this._strong10cmDragonChart, this._dragonTrendChart].forEach(function (chart) {
            if (chart && !chart.isDisposed()) {
                try { chart.dispose(); } catch (e) {}
            }
        });
        this._strong10cmDragonChart = null;
        this._dragonTrendChart = null;
        this._strong10cmDragonTrendControls = null;
        this._dragonTrendControls = null;
        // 清空 controls host（RadioGroup/zoom 按钮是 createWithControls 注入的 DOM，dispose 不含）
        ['#dm-strong10cm-dt-name-host', '#dm-dt-name-host', '#dm-dt-zoom-host'].forEach(function (sel) {
            var h = document.querySelector(sel);
            if (h) h.innerHTML = '';
        });
    }

    /** 当前渲染参数。 */
    _renderOpts() {
        var plotGrid = DragonMapTab.PLOT_GRID;
        return {
            view: this._val('dm-view', 'B'),
            onlyMainBoard: this._checked('dm-bars-main-board'),
            lineMode: this._val('dm-line-mode', 'none'),
            main3Threshold: DragonMapTab.main3Threshold(this._val('dm-main3-threshold', 2)),
            colorMode: this._val('dm-color', 'next'),
            circleSize: parseInt(this._val('dm-circle', 8), 10) || 8,
            highlightCode: this._currentHoverCode || null,
            selectedCodes: Array.from(this._selectedStocks.keys()),
            codeColors: this._selectedCodeColors(),
            dimUnselected: this._selectionHighlightEnabled,
            dimDots: this._checked('dm-dot-dim'),
            showCycleLabels: this._checked('dm-cycle-labels'),
            conceptFilter: this._conceptFilter,
            chartHeight: parseInt(this._val('dm-height', 560), 10) || 560,
            gridLeft: plotGrid.left,
            gridRight: plotGrid.right,
            titleFontSize: DragonMapTab.CHART_TYPOGRAPHY.titleFontSize,
            xAxisFontSize: DragonMapTab.CHART_TYPOGRAPHY.xAxisFontSize,
            yAxisFontSize: DragonMapTab.CHART_TYPOGRAPHY.yAxisFontSize,
            selectedDate: this._selectedDate,
            selectedDateColor: DragonMapTab.selectedDateColor(),
        };
    }

    rerender() {
        if (!this._data) return;
        if (!window.DragonMapEChart) return;
        this._syncPointViewUi();
        var area = document.getElementById('dm-chart-area');
        if (!area) return;
        this._applySize(area);
        var option = window.DragonMapEChart.buildOption(this._data, this._renderOpts());
        if (typeof ChartManager !== 'undefined') {
            ChartManager.createChartByElement(this._chartKey, area, option);
            this._bindDayInteraction();   // hover 列：整列高亮 band + 赚亏图联动；click 列：选这天
            this._bindDotHover();         // hover 散点：单票跨日连线 + 当前选中日期详情浮层
            if (this._lastDayDi >= 0) this._highlightDay(this._lastDayDi);
        }
    }

    /** hover 列 → ① 画整列高亮 band（±0.45，盖住三子列簇）② 联动赚亏效应图 tooltip。
     *  用 ECharts getZr().on('mousemove') 取鼠标像素 X → convertFromValue 反查数据 X → round 得 dayIdx。
     *  比 updateAxisPointer 更可靠（tooltip 关掉后该事件不触发）。
     *
     *  五期 rAF 节流：mousemove 每像素触发，原先每次列变都做 setOption(markArea)+跨实例 dispatchAction，
     *  列边界抖动反复横跳 → 卡顿。现 mousemove 只记录最新 offsetX 并标 dirty，由 rAF 每帧最多合并处理一次。
     *  mouseout 同样走 rAF 队尾。交互行为不变（高亮、联动、日期按钮全保留）。 */
    _bindDayInteraction() {
        if (typeof ChartManager === 'undefined') return;
        var chart = ChartManager.getChart(this._chartKey);
        if (chart && this._dateMenu) this._dateMenu.bindChart(chart);
        if (!chart || chart._dmDayBound) return;
        chart._dmDayBound = true;
        var self = this;
        var zr = chart.getZr();
        if (!zr) return;

        // 把"计算列 + 高亮 + 联动"打包成 rAF 任务，同帧多次 mousemove 只跑最后一次
        var scheduleRaf = function () {
            if (self._dayRafPending) return;
            self._dayRafPending = true;
            requestAnimationFrame(function () {
                self._dayRafPending = false;
                self._processDayHover();
            });
        };

        zr.on('mousemove', function (e) {
            self._lastMoveX = e.offsetX;   // 只记录，不做重活
            scheduleRaf();
        });
        zr.on('mouseout', function () {
            // 离开图表：清空 lastMoveX 触发清除流程
            self._lastMoveX = null;
            scheduleRaf();
        });
        // 点击主点图某列只切右栏日期，保留右栏当前 Tab 与上下文。
        // 复用 convertFromPixel 把点击像素 X 反查为 dayIdx，再调 _onDateButtonClick 走完整联动：
        // 高亮列 + 同步左侧各图 + 刷新右栏当前 Tab 的目标日期。
        zr.on('click', function (e) {
            var pt = chart.convertFromPixel({ xAxisIndex: 0 }, e.offsetX);
            if (pt == null || isNaN(pt)) return;
            var di = Math.round(pt);
            if (di < 0 || di >= (self._data.days ? self._data.days.length : 0)) return;
            self._onDateButtonClick(di);
        });
    }

    /** rAF 回调：读最新鼠标位置 → 算列 → 变化才高亮+联动。每帧最多一次。 */
    _processDayHover() {
        var chart = (typeof ChartManager !== 'undefined') ? ChartManager.getChart(this._chartKey) : null;
        if (!chart) return;
        var mx = this._lastMoveX;
        if (mx == null) {
            // mouseout：清除
            if (this._lastDayDi !== -1) this._syncAllDayHover(-1);
            return;
        }
        var pt = chart.convertFromPixel({ xAxisIndex: 0 }, mx);
        if (pt == null || isNaN(pt)) return;
        var di = Math.round(pt);
        if (di < 0 || di >= (this._data.days ? this._data.days.length : 0)) return;
        if (this._lastDayDi === di) return;   // 同一列不重复刷
        this._syncAllDayHover(di);
    }

    _highlightDay(di) {
        if (typeof ChartManager === 'undefined') return;
        var chart = ChartManager.getChart(this._chartKey);
        if (!chart) return;
        if (this._isBarsView()) {
            chart.setOption(window.DragonMapNextDayBars.dayBandOption(chart, di));
            return;
        }
        var dayCount = this._data && this._data.days ? this._data.days.length : 0;
        var range = window.DragonMapConceptDistribution
            && typeof window.DragonMapConceptDistribution.dayBandRange === 'function'
            ? window.DragonMapConceptDistribution.dayBandRange(di, dayCount) : null;
        if (!range) return;
        chart.setOption({
            series: [{
                name: '_dmDayBand', markArea: {
                    silent: true,
                    itemStyle: { color: 'rgba(234,88,12,0.10)' },
                    data: [[{ xAxis: range[0] }, { xAxis: range[1] }]],
                },
            }],
        });
    }

    _clearDayHighlight() {
        if (typeof ChartManager === 'undefined') return;
        var chart = ChartManager.getChart(this._chartKey);
        if (!chart) return;
        if (this._isBarsView()) {
            chart.setOption(window.DragonMapNextDayBars.dayBandOption(chart, -1));
            return;
        }
        chart.setOption({
            series: [{ name: '_dmDayBand', markArea: { silent: true, itemStyle: { color: 'rgba(0,0,0,0)' }, data: [] } }],
        });
    }

    /** 龙头图、赚亏图、两个概念图、双层龙头走势图和跨周期脉络共用同一个日期 hover。 */
    _syncAllDayHover(di) {
        if (di >= 0 && (!this._data || !this._data.days || di >= this._data.days.length)) return;
        this._lastDayDi = di;
        if (di >= 0) this._highlightDay(di);
        else this._clearDayHighlight();
        this._syncEarnLossHighlight(di);
        this._syncDragonTrendHighlight(di);
        if (this._conceptDistribution && this._conceptDistribution.setDayHover) {
            this._conceptDistribution.setDayHover(di);
        }
        if (this._leaderRelayPanel) {
            const days = (this._data && this._data.days) || [];
            this._leaderRelayPanel.setHoverDate(di >= 0 && days[di] ? String(days[di]) : null);
        }
    }

    _selectDate(date, dayIndex) {
        if (date == null || date === '') return;
        this._selectedDate = String(date);
        this._applySelectedDateVisuals();
        if (this._leaderRelayPanel) this._leaderRelayPanel.setSelectedDate(this._selectedDate);
        // 日期点击发生在鼠标仍停留于同一散点时，ECharts 不一定重新派发 mouseover；
        // 主动刷新浮层，避免它继续显示切日前的日期和指标。
        if (this._currentHoverPoint && this._currentHoverCode) {
            this._showStockTip(this._currentHoverPoint, this._lastHoverX, this._lastHoverY);
        }
        if (Number.isInteger(dayIndex)) this._syncAllDayHover(dayIndex);
    }

    _applySelectedDateVisuals() {
        var days = this._data && this._data.days ? this._data.days.map(String) : [];
        if (!days.length) return;
        if (this._conceptDistribution && this._conceptDistribution.setSelectedDate) {
            this._conceptDistribution.setSelectedDate(this._selectedDate);
        }
        if (typeof ChartManager !== 'undefined') {
            var mainChart = ChartManager.getChart(this._chartKey);
            if (mainChart && window.DragonMapEChart) {
                var mainOption = window.DragonMapEChart.buildOption(this._data, this._renderOpts());
                mainChart.setOption({xAxis: mainOption.xAxis});
            }
            var earnLossChart = ChartManager.getChart('DragonMap::earnloss');
            if (earnLossChart) {
                earnLossChart.setOption({
                    xAxis: {axisLabel: DragonMapTab.categoryDateAxisLabel(days, this._selectedDate)},
                });
            }
        }
        this._applyTrendSelectedDate(this._strong10cmDragonChart, 1, days);
        this._applyTrendSelectedDate(this._dragonTrendChart, 2, days);
    }

    _applyTrendSelectedDate(chart, axisCount, days) {
        if (!chart || (chart.isDisposed && chart.isDisposed()) || !chart.setOption) return;
        var labels = [];
        for (var i = 0; i < axisCount; i++) {
            labels.push({axisLabel: DragonMapTab.categoryDateAxisLabel(days, this._selectedDate)});
        }
        chart.setOption({xAxis: labels});
    }

    /** 选中主点图某天：高亮左侧全部图，只切右栏日期并保留当前 Tab。 */
    _onDateButtonClick(di) {
        if (di < 0 || !this._data || !this._data.days || di >= this._data.days.length) return;
        this._selectDate(this._data.days[di], di);
        if (this._topicPool && this._topicPool.setDate) {
            this._topicPool.setDate(String(this._data.days[di]));
        }
        if (this._rightPanel && this._rightPanel.setDate) {
            this._rightPanel.setDate(String(this._data.days[di]));
        }
    }

    /** 同步赚亏效应图的高亮到对应日期槽位；首尾均完整落在 grid 内。 */
    _syncEarnLossHighlight(di) {
        if (typeof ChartManager === 'undefined') return;
        var ec = ChartManager.getChart('DragonMap::earnloss');
        if (!ec) return;
        var graphicId = '_dmEarnLossDayBand';
        if (di < 0) {
            ec.setOption({graphic: [{id: graphicId, $action: 'remove'}]});
            return;
        }
        var dayCount = this._data && this._data.days ? this._data.days.length : 0;
        var rect = DragonMapTab.dayBandPixelRect(
            ec.getWidth(), ec.getHeight(), di, dayCount,
            {left: DragonMapTab.PLOT_GRID.left, right: DragonMapTab.PLOT_GRID.right,
                top: 56, bottom: 65});
        if (!rect) return;
        ec.setOption({graphic: [{
            id: graphicId, type: 'rect', silent: true, z: 0,
            shape: rect, style: {fill: 'rgba(234,88,12,0.06)'},
        }]});
    }

    /** 同步走势图（10厘米强势单线 + 10/30日双 grid）的高亮到对应日期列。
     *  走势图内部双 grid 已靠 axisPointer.link:[{xAxisIndex:'all'}] 自动联动（hover 上片 → 下片同日十字线），
     *  外部只需对任一 xAxis 触发一次 showTip。di 已通过 _alignDragonTrendToDays 与龙头图对齐，指向同一天。
     *  di >= 0 → showTip 触发双 grid 联动高亮；di < 0 → hideTip 清除。 */
    _syncDragonTrendHighlight(di) {
        [this._strong10cmDragonChart, this._dragonTrendChart].forEach(function (ec) {
            if (!ec || ec.isDisposed()) return;
            if (di >= 0) {
                ec.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: di });
            } else {
                ec.dispatchAction({ type: 'hideTip' });
            }
        });
    }

    /** 走势图点击日期：与主点图同样只更新右侧当前 Tab 的日期，不改 Tab 或成员上下文。
     *  仅接受实际 grid 内的点击，避免标题、图例和图表外空白误触发日期跳转。 */
    _bindDragonTrendDateSelection(chart, gridIndexes) {
        if (!chart || !chart.getZr || chart._dmDateSelectionBound) return;
        var zr = chart.getZr();
        if (!zr || !zr.on) return;
        chart._dmDateSelectionBound = true;
        var self = this;
        zr.on('click', function (event) {
            if (!event) return;
            var pixel = [event.offsetX, event.offsetY];
            var activeGridIndex = (gridIndexes || [0]).find(function (gridIndex) {
                return !chart.containPixel || chart.containPixel({gridIndex: gridIndex}, pixel);
            });
            if (activeGridIndex === undefined) return;
            // 共享双图的每个 grid 都绑定自己同序号的 xAxis。必须按命中的 grid 反查，
            // 才能让 30 日图的点击不依赖 10 日图的坐标轴。
            var rawIndex = chart.convertFromPixel({xAxisIndex: activeGridIndex}, event.offsetX);
            if (Array.isArray(rawIndex)) rawIndex = rawIndex[0];
            var dayIndex = Math.round(rawIndex);
            if (!isFinite(dayIndex) || !self._data || !self._data.days
                    || dayIndex < 0 || dayIndex >= self._data.days.length) return;
            self._onDateButtonClick(dayIndex);
        });
    }

    /** 当前窗口是否存在可绘制轨迹。 */
    _hasTrack(code) {
        if (!code || !this._data || !this._data.stocks) return false;
        return this._data.stocks.some(function (stock) {
            return stock && stock.code === code && stock.points && stock.points.length;
        });
    }

    _trackStock(code) {
        if (!this._data || !this._data.stocks) return null;
        return this._data.stocks.find(function (stock) { return stock && stock.code === code; }) || null;
    }

    /** 右表行点击的唯一选择入口：选中、取消、重新选中严格一进一出。 */
    _toggleSelectedStock(row) {
        var code = row && row.code;
        if (!code) return false;
        if (this._selectedStocks.has(code)) {
            this._selectedStocks.delete(code);
        } else {
            if (!this._hasTrack(code)) {
                this._showNotice('当前窗口没有这只股票的轨迹，未加入选择');
                return false;
            }
            this._selectedStocks.set(code, this._makeSelectedStock(row));
        }
        this._syncSelectionUi();
        return true;
    }

    _makeSelectedStock(row) {
        var code = row.code;
        var track = this._trackStock(code) || {};
        var color = this._selectionColors.get(code);
        if (!color) {
            color = DragonMapTab.SEL_COLORS[this._selectionColorIndex % DragonMapTab.SEL_COLORS.length];
            this._selectionColors.set(code, color);
            this._selectionColorIndex++;
        }
        return {
            type: 'stock',
            code: code,
            name: row.name || track.name || code,
            color: color,
        };
    }

    _removeSelectedStock(code) {
        if (!this._selectedStocks.delete(code)) return;
        this._syncSelectionUi();
    }

    _clearSelectedStocks() {
        if (!this._selectedStocks.size) return;
        this._selectedStocks.clear();
        this._syncSelectionUi();
    }

    _setSelectionHighlight(enabled) {
        this._selectionHighlightEnabled = enabled !== false;
        this._syncSelectionUi();
    }

    _selectedCodeColors() {
        var colors = {};
        this._selectedStocks.forEach(function (stock, code) { colors[code] = stock.color; });
        return colors;
    }

    _syncSelectionUi() {
        this._renderSelectionPanel();
        if (this._rightPanel) this._rightPanel.refreshSelection();
        this._refreshHighlight(this._currentHoverCode || null, true);
    }

    _renderSelectionPanel() {
        if (!this._selectionPanel) return;
        this._selectionPanel.render(
            Array.from(this._selectedStocks.values()),
            this._selectionHighlightEnabled,
            this._pointConceptSelection);
    }

    /** 前排/强龙概念图的单选只控制点图，不读写题材池多选。 */
    _applyPointConceptFilter(filter, selection) {
        var source = selection && selection.source;
        var accepted = !!filter && !!selection
            && (source === 'main' || source === 'strong');
        this._conceptFilter = accepted ? filter : null;
        this._pointConceptSelection = accepted ? {
            name: selection.name,
            source: source,
        } : null;
        this._renderSelectionPanel();
        this.rerender();
    }

    _showNotice(message) {
        if (window.showQpToast) {
            window.showQpToast(message);
            return;
        }
        var status = document.getElementById('dm-status');
        if (status) status.textContent = message;
    }

    /** hover 命中对象 → 股票代码。散点/名字/自动线/手选线/hover 预览线全部收口在这里，
     *  保证「名字、曲线、散点」三处悬停聚焦同一只股票，不会各写一套判定。 */
    _hoverCodeFromParams(params) {
        if (!params) return null;
        var track = DragonMapTab.strongTrack();
        var seriesName = params.seriesName;
        var stockSeries = track ? track.STOCK_SERIES : '个股';
        var hoverSeries = track ? track.HOVER_SERIES : '_dmHoverLine';
        var labelSeries = track ? track.LABEL_SERIES : '_dmLeaderLabels';
        if (seriesName === stockSeries) {
            var point = params.data && params.data[2];
            return point && point.code ? point.code : null;
        }
        if (seriesName === labelSeries) {
            return params.data && params.data.code ? params.data.code : null;
        }
        if (seriesName === hoverSeries) {
            // 预览线只可能属于当前 hover 的股票（没有轨迹时才生成）。
            return this._currentHoverCode || null;
        }
        return track ? track.codeFromSeriesName(seriesName) : null;
    }

    /** hover 曲线/名字时按当前锚定日期组装详情行，与右栏表格保持同一天。 */
    _seriesHoverPoint(code) {
        var stock = this._trackStock(code);
        if (!stock) return null;
        var data = this._data;
        var days = (data && Array.isArray(data.days)) ? data.days.map(String) : [];
        var anchor = this._selectedDate ? String(this._selectedDate)
            : (days.length ? days[days.length - 1] : '');
        var rows = (anchor && window.DragonMapEChart
            && typeof window.DragonMapEChart.getDayList === 'function')
            ? window.DragonMapEChart.getDayList(data, days.indexOf(anchor)) : [];
        var matched = (rows || []).find(function (row) {
            return String(row && row.code || '') === String(code);
        });
        if (matched) return matched;
        return {
            code: code,
            name: stock.name || code,
            concept: stock.concept || '',
            date: anchor,
            rank: null, value: null, pctChg: null, nextPct: null,
        };
    }

    /** hover 散点/曲线/名字 → ① 该票跨日连线 + 每点标偏离值 + 其他圆点/轨迹线淡化
     *                ② 跟随鼠标弹窗显示该票详情（股票名/题材/当天涨幅/次日涨幅）。
     *  闪烁根治：_refreshHighlight 的 setOption 会重建散点图形元素，ECharts 下一轮 mousemove
     *  检测到"鼠标下方元素变了"→ 触发 mouseout(A)→mouseover(A) 假循环。防 code 变化挡不住它
     *  （元素变了即便 code 同也算"新 enter"）。解法：延迟恢复——mouseout 后不立即 refresh(null)，
     *  启动 80ms 计时器；若期间收到 mouseover（就是 setOption 重建触发的假 mouseout→mouseover 配对），
     *  取消计时器、不做任何恢复，抖动被吸收。真正移到空白 80ms 后才恢复（用户无感）。
     *  六期：轨迹线本身可命中，所以「散点→曲线→名字」之间移动属于同股往返，不会清线重画。 */
    _bindDotHover() {
        if (typeof ChartManager === 'undefined') return;
        var chart = ChartManager.getChart(this._chartKey);
        if (!chart) return;
        if (this._isBarsView()) {
            if (chart._dmDotHandlers && chart.off) {
                chart.off('mouseover', chart._dmDotHandlers.over);
                chart.off('mouseout', chart._dmDotHandlers.out);
            }
            chart._dmDotHandlers = null;
            chart._dmHoverBound = false;
            return;
        }
        if (chart._dmHoverBound) return;
        chart._dmHoverBound = true;
        this._currentHoverCode = null;
        this._leaveTimer = null;
        var self = this;
        var track = DragonMapTab.strongTrack();
        var stockSeries = track ? track.STOCK_SERIES : '个股';
        var onOver = function (params) {
            if (self._isBarsView()) return;
            var code = self._hoverCodeFromParams(params);
            if (!code) return;
            // 收到 mouseover = 鼠标仍在同一只股票的元素上，取消任何待执行的"延迟恢复"（吸收假 mouseout）
            if (self._leaveTimer) { clearTimeout(self._leaveTimer); self._leaveTimer = null; }
            if (self._currentHoverCode === code) return;   // 同一只票不重复 refresh
            // 散点自带完整点位；曲线/名字只有代码，按当前锚定日期补当天行情。
            var point = params.seriesName === stockSeries
                ? (params.data && params.data[2]) : self._seriesHoverPoint(code);
            if (!point) return;
            self._currentHoverCode = code;
            self._currentHoverPoint = point;
            self._refreshHighlight(code);
            var mx = null, my = null;
            if (params.event && params.event.event) { mx = params.event.event.clientX; my = params.event.event.clientY; }
            self._lastHoverX = mx;
            self._lastHoverY = my;
            self._showStockTip(point, mx, my);
        };
        var onOut = function (params) {
            if (self._isBarsView()) return;
            // 从 A 滑到 B：A 的 mouseout 不该清 B——若离开的不是当前高亮 code 直接忽略
            var leftCode = self._hoverCodeFromParams(params);
            if (leftCode && self._currentHoverCode && leftCode !== self._currentHoverCode) return;
            // 延迟恢复：80ms 内若收到 mouseover（假循环的另一半），会被上面取消，不真恢复
            if (self._leaveTimer) clearTimeout(self._leaveTimer);
            self._leaveTimer = setTimeout(function () {
                self._leaveTimer = null;
                self._currentHoverCode = null;
                self._currentHoverPoint = null;
                self._lastHoverX = null;
                self._lastHoverY = null;
                self._refreshHighlight(null);   // 回到手动「淡化红绿点」开关状态
                self._hideStockTip();
            }, 80);
        };
        chart._dmDotHandlers = {over: onOver, out: onOut};
        chart.on('mouseover', onOver);
        chart.on('mouseout', onOut);
    }

    /**
     * 单票浮层的数据必须跟右侧表格的当前锚定日期一致。
     * 鼠标所在的散点可能属于窗口末日（例如 8/28），而用户已经点击了
     * 左图的 8/26；此时不能继续展示散点自身的 8/28 行。
     */
    _stockTipData(point) {
        point = point || {};
        var selectedDate = this._selectedDate ? String(this._selectedDate) : '';
        var data = this._data;
        if (!selectedDate || !data || !Array.isArray(data.days)
                || !window.DragonMapEChart
                || typeof window.DragonMapEChart.getDayList !== 'function') {
            return point;
        }
        var days = data.days.map(String);
        var dayIndex = days.indexOf(selectedDate);
        if (dayIndex < 0) return point;
        var rows = window.DragonMapEChart.getDayList(data, dayIndex) || [];
        var code = String(point.code || '').trim().toUpperCase();
        var matched = rows.find(function (row) {
            return String(row && row.code || '').trim().toUpperCase() === code;
        });
        // 股票在目标日没有入榜时，也要明确停留在目标日，不能回退到鼠标点日期。
        return matched || Object.assign({}, point, {
            date: selectedDate,
            rank: null,
            value: null,
            pctChg: null,
            nextPct: null,
        });
    }

    /** 单票详情弹窗：跟随鼠标（position:fixed），显示当前选中日期的
     *  股票名/代码/日期/题材/当天涨幅/次日涨幅；和右侧常驻榜单保持同日。 */
    _showStockTip(d, mx, my) {
        var tip = document.getElementById('dm-stock-tip');
        if (!tip) return;
        d = this._stockTipData(d);
        var E = window.DragonMapEChart;
        var pcCol = E.pctColor(d.pctChg), npCol = E.pctColor(d.nextPct);
        var esc = function (value) {
            return String(value == null ? '' : value).replace(/[&<>\"]/g, function (char) {
                return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[char];
            });
        };
        var fmt = function (v) { return v != null ? (v >= 0 ? '+' : '') + v.toFixed(1) + '%' : '—'; };
        tip.innerHTML =
            '<div class="dm-stock-tip__title">' + esc(d.name) +
                ' <span class="dm-stock-tip__code">' + esc(d.code) + '</span></div>' +
            '<div class="dm-stock-tip__date">日期：' + esc(d.date || this._selectedDate || '—') + '</div>' +
            (d.concept ? '<div class="dm-stock-tip__concept">题材：' + esc(d.concept) + '</div>' : '') +
            '<div class="dm-stock-tip__metrics">' +
                '<span>当天涨幅 <b style="color:' + pcCol + ';">' + fmt(d.pctChg) + '</b></span>' +
                '<span>次日涨幅 <b style="color:' + npCol + ';">' + fmt(d.nextPct) + '</b></span>' +
            '</div>';
        // 定位：默认鼠标右下 +12px，靠右边缘翻到左侧
        var x = mx, y = my;
        if (x == null || y == null) { x = 60; y = 60; }
        x += 12; y += 12;
        var pw = tip.offsetWidth || 220, vw = window.innerWidth;
        if (x + pw > vw - 8) x = mx - pw - 12;
        tip.style.left = x + 'px';
        tip.style.top = y + 'px';
        tip.style.display = 'block';
    }

    _hideStockTip() {
        var tip = document.getElementById('dm-stock-tip');
        if (tip) tip.style.display = 'none';
    }

    /** 按高亮 code 重刷 option：淡化其他 + 画命中票连线 + 标注，一次 buildOption+setOption。
     *  传 null = 恢复全部（无淡化、无连线，但持久选中线保留）。
     *  notMerge 参数（五期修复反勾选线残留 bug）：
     *    - false（默认，hover 路径用）：merge 模式，性能好，但不会删除"上次有、这次没有"的 series。
     *    - true（勾选/反勾选路径用）：完全替换，确保反勾选时 _dmSelLine_xxx series 被删掉、线消失。
     *      buildOption 每次全量重算所有 series，notMerge:true 语义最清晰，不依赖 ECharts merge 细节。 */
    _refreshHighlight(code, notMerge) {
        if (this._isBarsView()) return;
        if (typeof ChartManager === 'undefined' || !window.DragonMapEChart || !this._data) return;
        var chart = ChartManager.getChart(this._chartKey);
        if (!chart) return;
        var opts = this._renderOpts();
        opts.highlightCode = code || null;
        var option = window.DragonMapEChart.buildOption(this._data, opts);
        chart.setOption(option, notMerge ? { notMerge: true } : undefined);
    }

    _applySize(area) {
        var normalizedWidth = DragonMapTab.normalizeWidth(this._val('dm-width', DragonMapTab.DEFAULT_CHART_WIDTH));
        var h = DragonMapTab.normalizeMainHeight(this._val('dm-height', 560));
        // 宽度写在页面根节点：左栏与顶部题材筛选区都从同一变量读取。
        var page = document.getElementById('dragon-map-page');
        if (page && page.style && page.style.setProperty) {
            page.style.setProperty('--dm-left-fixed-width', normalizedWidth);
        } else {
            area.style.width = normalizedWidth;
        }
        area.style.height = h + 'px';
    }

    /** 宽/高输入改变 → 改容器 + resize ECharts（不用重建 option）。 */
    _resizeChart() {
        var area = document.getElementById('dm-chart-area');
        if (!area) return;
        this._applySize(area);
        if (typeof ChartManager !== 'undefined') {
            var chart = ChartManager.getChart(this._chartKey);
            if (chart) {
                chart.resize();
                if (this._isBarsView() && this._lastDayDi >= 0) this._highlightDay(this._lastDayDi);
            }
            var earnLossChart = ChartManager.getChart('DragonMap::earnloss');
            if (earnLossChart) {
                earnLossChart.resize();
                if (this._lastDayDi >= 0) this._syncEarnLossHighlight(this._lastDayDi);
            }
            if (this._conceptDistribution) this._conceptDistribution.resize();
        }
        // 走势图是 QPLineChart 实例（不进 ChartManager），直接 resize。
        // 宽度跟随 .dm-left-col（CSS width:100%），resize 后 ECharts 读容器新宽自适应。
        [this._strong10cmDragonChart, this._dragonTrendChart].forEach(function (chart) {
            if (chart && !chart.isDisposed()) {
                try { chart.resize(); } catch (e) {}
            }
        });
    }

    destroy() {
        this._replayRequestSeq += 1;
        // hover 延迟恢复计时器必须先清：否则 destroy 后 80ms 回调会再触碰已销毁的图表。
        if (this._leaveTimer) {
            clearTimeout(this._leaveTimer);
            this._leaveTimer = null;
        }
        this._currentHoverCode = null;
        this._currentHoverPoint = null;
        this._unbindAll();
        this._destroyLeftColumnViewportSizing();
        this._destroyWidthControl();
        this._destroyConceptAttributionHelp();
        this._destroyConceptSettings();
        this._destroyPointSettings();
        super.destroy();
        if (this._selectionPanel) this._selectionPanel.destroy();
        if (this._rightPanel) this._rightPanel.destroy();
        if (this._topicPool) this._topicPool.destroy();
        if (this._dateMenu) this._dateMenu.destroy();
        if (this._conceptDistribution) this._conceptDistribution.destroy();
        if (this._leaderRelayPanel) this._leaderRelayPanel.destroy();
        this._selectionPanel = null;
        this._rightPanel = null;
        this._topicPool = null;
        this._dateMenu = null;
        this._conceptDistribution = null;
        this._leaderRelayPanel = null;
        this._conceptFilter = null;
        this._pointConceptSelection = null;
        this._destroyDragonTrendChart();   // 走势图实例 + controls host 清理
        this._destroyDragonTrendSettings();
        if (typeof ChartManager !== 'undefined') {
            ChartManager.destroyChart(this._chartKey);
            ChartManager.destroyChart('DragonMap::earnloss');
        }
    }
}

if (typeof window !== 'undefined') {
    window.DragonMapTab = DragonMapTab;
}
