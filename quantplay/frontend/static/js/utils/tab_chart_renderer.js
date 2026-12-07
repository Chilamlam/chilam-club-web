/**
 * Tab图表渲染工具
 * 仅承载“具体业务语义”的图表渲染方法
 */
(function (win) {
    /**
     * 从 ECharts 数据中提取标题
     */
    function extractChartTitle(echartsData) {
        if (!echartsData) return '';
        try {
            const data = typeof echartsData === 'string' ? JSON.parse(echartsData) : echartsData;
            return data?.title?.text || data?.title || '';
        } catch (e) {
            return '';
        }
    }

    function ensureChartContainer(container, chartId, chartName = '') {
        if (!container) return null;

        let chartContainer = document.getElementById(chartId);
        if (!chartContainer) {
            // 设置齿轮可能先于首轮图表数据注册；清空占位容器时暂存统一控件区，
            // 避免异步先后顺序导致业务控件被 innerHTML='' 一并删除。
            const topActions = container.querySelector('.chart-top-actions');
            if (topActions && topActions.parentNode === container) {
                container.removeChild(topActions);
            }
            container.innerHTML = '';
            const chartDiv = document.createElement('div');
            chartDiv.className = 'chart-container';
            chartDiv.id = chartId;
            container.appendChild(chartDiv);
            if (topActions) container.appendChild(topActions);
            chartContainer = chartDiv;
        }
        // 添加折叠开关（必须在 innerHTML='' 之后，否则会被清掉）
        initChartToggle(container, chartId, chartName);
        return chartContainer;
    }

    /**
     * 为图表容器添加折叠/展开开关。
     * options.target 可指定实际隐藏的图表节点；不传时保持原有 .chart-container 行为。
     * options.onExpand 在目标重新可见后触发，供 ECharts 宿主主动 resize。
     * options.onCollapse 在目标隐藏后触发，供宿主关闭设置弹层。
     * options.defaultCollapsed 只决定「从没点过开关」时的初始状态；用户点过一次后按其记忆，不传时默认展开。
     */
    function initChartToggle(container, chartId, chartName = '', options = {}) {
        if (!container || container.querySelector('.chart-toggle-btn')) return;

        const storageKey = 'chart-toggle-' + chartId;
        const stored = localStorage.getItem(storageKey);
        const isCollapsed = stored === null ? Boolean(options.defaultCollapsed) : stored === 'true';
        const chartTarget = options.target || container.querySelector('.chart-container');
        let displayName = chartName ||
            chartId.replace(/(Chart|container|Container|sentiment|Sentiment)/g, '').trim() ||
            '图表';
        // 去掉末尾的生成时间（格式：YYYY-MM-DD HH:MM:SS），只保留图表名+数据日期
        displayName = displayName.replace(/\s+(?:·\s*)?\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}$/, '');

        const btn = document.createElement('div');
        btn.className = 'chart-toggle-btn';
        btn.innerHTML = displayName + (isCollapsed ? ' ▶<span class="toggle-hint">展开</span>' : ' ▼');
        btn.title = isCollapsed ? '点击展开' : '点击折叠';

        container.style.position = 'relative';

        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const chartDiv = chartTarget || container.querySelector('.chart-container');
            if (!chartDiv) return;
            const nowCollapsed = chartDiv.style.display === 'none';
            chartDiv.style.display = nowCollapsed ? '' : 'none';
            container.classList.toggle('chart-collapsed', !nowCollapsed);
            btn.innerHTML = displayName + (nowCollapsed ? ' ▼' : ' ▶<span class="toggle-hint">展开</span>');
            btn.title = nowCollapsed ? '点击折叠' : '点击展开';
            localStorage.setItem(storageKey, String(!nowCollapsed));
            if (nowCollapsed && typeof options.onExpand === 'function') {
                options.onExpand();
            }
            if (!nowCollapsed && typeof options.onCollapse === 'function') {
                options.onCollapse();
            }
        });

        container.appendChild(btn);

        if (isCollapsed) {
            const chartDiv = chartTarget || container.querySelector('.chart-container');
            if (chartDiv) chartDiv.style.display = 'none';
            container.classList.add('chart-collapsed');
            btn.innerHTML = displayName + ' ▶<span class="toggle-hint">展开</span>';
        }
    }

    function renderBarChart(chartId, container, echartsData, chartKey = null) {
        const title = extractChartTitle(echartsData);
        const chartContainer = ensureChartContainer(container, chartId, title);
        if (!chartContainer) return;

        EChartsFactory.createBarChart(chartId, chartContainer, echartsData, {
            disableAnimation: true,
            autoCreateContainer: false,
            containerClass: 'chart-container',
            chartKey: chartKey || chartId
        });

        _syncChartPipelineBadge(container, echartsData);

        // S5-2：图表链路 WiFi 调试图标（仅 echartsData._meta 存在时注入；受全局 debugOn() 开关控制）
        // 复用表格 DebugPopover 组件：iconHtml 生成图标 HTML（debugOn 关时返回空串），attach 绑定点击弹面板。
        _attachChartDebugPopover(container, echartsData);
    }

    /** ECharts 右上角统一控件区：业务标签、WiFi、设置按钮都在同一 flex 容器内排布。 */
    function _ensureChartTopActions(container) {
        if (!container) return null;
        var actions = container.querySelector('.chart-top-actions');
        if (actions) return actions;
        actions = document.createElement('div');
        actions.className = 'chart-top-actions';
        container.style.position = container.style.position || 'relative';
        container.appendChild(actions);
        return actions;
    }

    /** 注册可选业务控件（例如齿轮）；默认排在标签和 WiFi 之后。 */
    function attachTopRightControl(container, control, order) {
        if (!container || !control) return null;
        var actions = _ensureChartTopActions(container);
        control.style.order = String(order == null ? 30 : order);
        actions.appendChild(control);
        return actions;
    }

    /** 新旧链路可辨识徽标：只认后端显式 pipeline 契约，不按图名/V3 后缀猜测。 */
    function _syncChartPipelineBadge(container, echartsData) {
        if (!container) return;
        var oldBadge = container.querySelector('.chart-pipeline-badge');
        if (oldBadge) oldBadge.remove();

        var data = echartsData;
        if (typeof data === 'string') {
            try { data = JSON.parse(data); } catch (e) { return; }
        }
        var meta = data && data._meta;
        if (!win.QP || typeof win.QP.debugOn !== 'function' || !win.QP.debugOn()) return;
        if (!meta || meta.pipeline !== 'l3_pg_on_demand') return;

        var actions = _ensureChartTopActions(container);
        var badge = document.createElement('span');
        badge.className = 'chart-pipeline-badge';
        badge.title = 'L3 PG指标表按需生成';
        badge.innerHTML = 'PG新链路';
        badge.style.order = '10';
        actions.appendChild(badge);
    }

    /**
     * S5-2：给图表容器注入 WiFi 调试图标（进入右上角统一控件区），绑定 DebugPopover 弹出面板。
     * _meta 由 /api/chart/<key> 路由注入（ChartOnDemandService.get_or_generate_with_meta 产出），
     * 或由 _get_chart_data_of_type PG 缓存命中时注入（S6 调试修复）。
     * 无 _meta / DebugPopover 未加载 / 调试开关关 → 零行为变化（与表格侧同语义）。
     */
    function _attachChartDebugPopover(container, echartsData) {
        if (!container) return;
        var _oldIcon = container.querySelector('.dbg-chart-wifi-wrap');
        if (_oldIcon) _oldIcon.parentNode.removeChild(_oldIcon);  // 重渲染去重/Debug 关闭时清理
        if (!echartsData) return;
        let _meta = null;
        if (typeof echartsData === 'object') _meta = echartsData._meta;
        else if (typeof echartsData === 'string') {
            try { _meta = JSON.parse(echartsData)._meta; } catch (e) { return; }
        }
        if (!_meta || typeof window.DebugPopover === 'undefined') return;

        // 取 cache_updated_at 算延迟（决定图标颜色：绿<10s/橙<60s/红≥60s）
        var _delayS = null;
        if (_meta.cache_updated_at) {
            var _cacheMs = Date.parse(_meta.cache_updated_at.replace(' ', 'T').replace(/([+-]\d{2}):\d{2}$/, '$1$2'));
            if (!isNaN(_cacheMs)) _delayS = (Date.now() - _cacheMs) / 1000;
        }
        var _iconHtml = window.DebugPopover.iconHtml({ delayS: _delayS });
        if (!_iconHtml) return;  // debugOn 关 → 空串 → 不渲染（零感知）

        // 统一进入右上角 flex 控件区；标签/WiFi/齿轮不再各自计算 right 偏移。
        var actions = _ensureChartTopActions(container);
        var wrapHtml = '<span class="dbg-chart-wifi-wrap">'
            + _iconHtml + '</span>';
        actions.insertAdjacentHTML('beforeend', wrapHtml);
        var wifiWrap = actions.querySelector('.dbg-chart-wifi-wrap');
        if (wifiWrap) wifiWrap.style.order = '20';

        // attachOpts：refresh_time 用组件自带 _attachedAt；chart_meta 透传 _meta 供面板展示
        var _attachOpts = {
            chart_meta: _meta,
            api_ms: echartsData._api_ms,
            payload_kb: echartsData._payload_kb,
            render_ms: echartsData._render_ms,
        };
        window.DebugPopover.attach(container, _attachOpts);
    }

    function renderFormattedBarChart(container, echartsData, config = {}) {
        const chartId = config.chartId;
        if (!chartId) return;

        try {
            let option = EChartsFactory.parseEChartsData(echartsData);
            EChartsFactory.processFormatters(option);

            option.animation = false;
            option.animationDuration = 0;
            option.animationEasing = 'linear';

            if (config.tooltipValueType) {
                option.tooltip = option.tooltip || {};
                option.tooltip.formatter = EchartsFormatterUtil.createTooltipFormatterShowRankNameAmount({
                    sortDesc: config.tooltipSortDesc !== false,
                    valueType: config.tooltipValueType
                });
            }

            if (config.useLabelNameFormatter && option.series) {
                option.series.forEach(seriesItem => {
                    if (seriesItem.label) {
                        seriesItem.label.formatter = EchartsFormatterUtil.formatLabelName;
                    }
                });
            }

            renderBarChart(chartId, container, option, config.chartKey || chartId);
        } catch (error) {
            console.error(config.errorLogPrefix || '渲染图表失败:', error);
            if (container) {
                const chartKey = config.chartKey || chartId;
                ChartManager.destroyChart(chartKey);
                container.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:#999;font-size:20px;font-weight:bold;">当日无数据</div>';
            }
        }
    }

    win.TabChartRenderer = {
        // 通用渲染原语（单一真相源）：base_tab.js 的同名方法薄委托到这里（R1.5-P4 消重），
        // 本文件必须先于 base_tab.js 加载
        extractChartTitle,
        ensureChartContainer,
        initChartToggle,
        renderBarChart,
        renderFormattedBarChart,
        // S6-3：暴露 WiFi 调试图标注入，供绕过 renderBarChart 的专用渲染函数调用。
        // 新 chart 渲染函数应优先走 renderBarChart（自动注入）；只有用 EChartsFactory.createLineChart 等
        // 专用渲染时才需手动调本方法。echartsData 必须含 _meta（走 _get_chart_data_of_type 新 PG 链路即有）。
        attachDebugPopover: _attachChartDebugPopover,
        attachTopRightControl: attachTopRightControl,
        renderConceptEarnLossChart(container, echartsData, isEarn, chartIdSuffix, chartKey = null) {
            const chartId = `barUiConceptEarnLossChart${chartIdSuffix}`;
            renderFormattedBarChart(container, echartsData, {
                chartId,
                chartKey: chartKey || chartId,
                tooltipValueType: 'amount',
                tooltipSortDesc: isEarn,
                useLabelNameFormatter: true,
                errorLogPrefix: '渲染概念赚亏钱效应图表失败:'
            });
        },
        renderConceptTopAbnCtnChart(container, echartsData, chartId = null, chartKey = null) {
            const uniqueChartElementId = chartId || (container && container.id ? container.id.replace('-container', 'Chart') : 'barUiConceptTopAbnCtnChart');
            renderFormattedBarChart(container, echartsData, {
                chartId: uniqueChartElementId,
                chartKey: chartKey || uniqueChartElementId,
                tooltipValueType: 'count',
                tooltipSortDesc: true,
                useLabelNameFormatter: true,
                errorLogPrefix: '渲染数量类图表失败:'
            });
        }
    };
})(window);
