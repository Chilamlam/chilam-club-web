/**
 * 高位异动 V2：PG 结构化双场景数据 + StockTableRenderer。
 * 刷新节奏（2026-11-30 主人定省流量）：跟当天实时时北京时间 09:45 前、14:50（含）后每 10 秒，09:45–14:50 之间每 30 秒，
 * 14:50 一到立即回到 10 秒（getRefreshInterval）；休市拉长、后台不刷、切走停刷、历史日不自动刷新仍按 BaseTab。
 * 回归 abn_scenario_v2_refresh_cadence_sandbox.js。
 */
const ABN_SCENARIO_V2_HELP = Object.freeze({
    'abn-sort-modes': '<div class="qp-help-title">归类排序方式</div>'
        + '<div class="qp-help-intro">按概念分组，点表头只在组内排序。</div>'
        + '<div class="qp-help-list">'
        + '<div class="qp-help-item"><span class="qp-help-key">概念数</span><span class="qp-help-desc">股票越多的概念排越前，组内按封单排。</span></div>'
        + '</div><div class="qp-help-note">再点一次「概念数」取消分组。</div>',
    'abn-column-toggles': '<div class="qp-help-title">列展示开关</div>'
        + '<div class="qp-help-intro">两个开关只管显示不显示，不影响计算。</div>'
        + '<div class="qp-help-list">'
        + '<div class="qp-help-item"><span class="qp-help-key">30日偏离·近10日排名</span><span class="qp-help-desc">显示最近 10 天的 30 日偏离排名，数越小越靠前。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">若今涨停推演</span><span class="qp-help-desc">每格多一行「今封」，和「现收」对比看今天封板后会怎样。</span></div>'
        + '</div>',
});

// 刷新节奏（2026-11-30 主人定省流量）：跟当天实时时北京时间 09:45 前、14:50（含）后 10 秒，09:45–14:50 之间 30 秒
const ABN_FAST_MS = 10000;
const ABN_SLOW_MS = 30000;
const ABN_SLOW_FROM_S = 9 * 3600 + 45 * 60;   // 09:45
const ABN_SLOW_TO_S = 14 * 3600 + 50 * 60;    // 14:50（不含，14:50 起回到 10 秒）

const ABN_CONCEPT_SORT_KEY = 'abn-scenario-v2_sortmode';
const ABN_SORT_MODE_NONE = '__none__';

function _loadAbnConceptMode() {
    const countMode = window.StockSortStrategies
        && window.StockSortStrategies.CONCEPT_MODES
        && window.StockSortStrategies.CONCEPT_MODES.COUNT;
    if (!countMode) return null;
    try {
        const stored = localStorage.getItem(ABN_CONCEPT_SORT_KEY);
        if (stored === ABN_SORT_MODE_NONE) return null;
        return stored === countMode ? stored : null;
    } catch (_) { return null; }
}

function _saveAbnConceptMode(mode) {
    try { localStorage.setItem(ABN_CONCEPT_SORT_KEY, mode || ABN_SORT_MODE_NONE); } catch (_) {}
}

function _abnScenarioHelpButton(key, label, width) {
    return '<button type="button" class="qp-help-toggle" data-qp-help="' + key
        + '" data-qp-help-width="' + width + '" aria-label="' + label
        + '" aria-expanded="false">?</button>';
}

class AbnScenarioV2Tab extends BaseTab {
    constructor() {
        // 10 秒是基础周期；交易时段中段放到 30 秒见 getRefreshInterval（休市拉长到至少 60 秒照旧由 marketHours: 'cn' 叠加）
        super('AbnScenarioV2', {
            refreshInterval: ABN_FAST_MS,
            apiUrl: '/api/abn_scenario_v2_content',
            marketHours: 'cn',
        });
        this._data = null;
        this._renderer = null;
        this._version = null;
        this._sortMode = _loadAbnConceptMode();
        this._showRank30 = localStorage.getItem('abn-v2-rank30') === '1';
        this._showLimitPath = localStorage.getItem('abn-v2-limit-path') === '1';
        // 换手（2026-11-27 用户：所有个股表都要有，默认不选）：列展示里一个按钮，选择记本机
        this._showFreeTurnover = localStorage.getItem('abn-v2-free-turnover') === '1';
        this._lastUrl = null;
        this._lastResponse = null;
        this._lastRenderMs = null;
        this._refreshInfo = null;
        this._hasResponse = false;
    }

    /**
     * 本轮刷新周期（BaseTab 每排一轮定时都重新读，2026-11-30 主人定）：跟当天实时时北京时间（市场时钟 QPRefreshPolicy.beijing，
     * 不看浏览器所在时区）09:45 前与 14:50（含）后 10 秒——开盘前段与尾盘要快；09:45–14:50 之间 30 秒，但这一轮的等待不越过 14:50，
     * 14:50 一到（最多晚 1 毫秒）就回到 10 秒。看历史日期时不自动刷新（shouldAutoRefresh），这里按 10 秒返回只用于切回门槛。
     */
    getRefreshInterval() {
        const policy = window.QPRefreshPolicy;
        const param = this.getTradeDateParam();
        if ((param && param !== '实时') || !policy || typeof policy.beijing !== 'function') return ABN_FAST_MS;
        const parts = policy.beijing(policy.now());
        if (parts.seconds < ABN_SLOW_FROM_S || parts.seconds >= ABN_SLOW_TO_S) return ABN_FAST_MS;
        const untilFast = (ABN_SLOW_TO_S - parts.seconds) * 1000 - parts.ms + 1;
        return Math.min(ABN_SLOW_MS, untilFast);
    }

    handleParamsChange() { this.load(false); }
    async fetchData() {
        this._lastUrl = this.buildApiUrl();
        return await window.QP.fetchJson(this._lastUrl, {metrics: true});
    }

    buildApiUrl() {
        const params = new URLSearchParams({trade_date: this.getTradeDateParam()});
        if (this._version != null) params.set('version', this._version);
        return this.apiUrl + '?' + params.toString();
    }

    render(data) {
        if (data && data.version != null) this._version = data.version;
        var track = PanelHeader.trackRefreshInterval('abn-scenario-v2');
        this._refreshInfo = {
            intervalStr: track.intervalStr,
            nowTs: track.nowTs,
            refreshCount: PanelHeader.trackRefreshCount('abn-scenario-v2'),
            refreshSource: this._hasResponse ? 'poll' : 'init',
        };
        this._hasResponse = true;
        this._lastResponse = Object.assign({}, this._lastResponse || this._data || {}, data || {});
        if (data && data.changed === false) {
            const controls = document.getElementById('abn-scenario-v2-controls');
            if (controls) this._renderControls(controls);
            return;
        }
        this._data = data;
        this._paint();
    }

    _paint() {
        const data = this._data || {cols: [], rows: []};
        const container = document.getElementById('abn-scenario-v2-table-container');
        const controls = document.getElementById('abn-scenario-v2-controls');
        const style = window.FilterTableStyles && window.FilterTableStyles.abn_scenario_v2;
        if (!container || !controls || !style || typeof StockTableRenderer === 'undefined') return;

        const renderStart = performance.now();
        if (!this._renderer) this._renderer = new StockTableRenderer(style);

        const visibleCols = (data.cols || []).filter((col) => {
            if (!this._showRank30 && /^rank30_d\d+$/.test(col)) return false;
            return col !== 'turnover';
        });
        // 换手 = 成交额 ÷ 自流值，由表格组件现算：打开时把成交额放进列清单（不显示，只供现算），关着不放、换手列就不出
        if (this._showFreeTurnover && (data.rows || []).some((row) => row && row.turnover != null)) visibleCols.push('turnover');
        const headerSort = this._renderer.getSort();
        const preparedRows = this._renderer.prepareRows(data.rows || [], visibleCols);
        const rows = this._sortRows(preparedRows, headerSort).map((row) => Object.assign({}, row, {
            _abn_show_limit_path: this._showLimitPath,
        }));
        const view = Object.assign({}, data, {cols: visibleCols, rows: rows});
        container.innerHTML = this._renderer.buildHtml(view, headerSort, {
            prependCols: [{header: '#', cell: (_row, index) => index + 1}],
            rowsAlreadySorted: Boolean(this._sortMode),
        }) || '<div style="padding:16px;color:#888;">V2 数据尚未写入</div>';
        this._renderer.bindSortEvents(container, () => {
            this._paint();
        });
        this._lastRenderMs = performance.now() - renderStart;
        this._renderControls(controls);
        if (window.HelpPopover) window.HelpPopover.bind(container);
    }

    _renderControls(container) {
        const data = this._lastResponse || this._data || {};
        const refresh = this._refreshInfo || {
            intervalStr: null, nowTs: Date.now(), refreshCount: null, refreshSource: null,
        };
        const delayStats = PanelHeader.calcDelayStats(data._meta, refresh.nowTs);
        const wifiHtml = window.DebugPopover
            ? window.DebugPopover.iconHtml({delayS: delayStats ? delayStats.p50_s : null}) : '';
        const apiMs = data._api_ms != null ? data._api_ms : data.elapsed_ms;
        const payloadKb = data._payload_kb != null ? data._payload_kb : data.payload_kb;
        const nowHms = new Date(refresh.nowTs).toTimeString().slice(0, 8);
        const titleHtml = PanelHeader.buildTitleBar({
            titleText: '高位异动 V2',
            tradeDate: data.trade_date || (this._data && this._data.trade_date),
            layout: 'inline',
            timeText: '刷新 ' + nowHms,
            refreshCount: refresh.refreshCount,
            intervalStr: refresh.intervalStr,
            apiMs: apiMs,
            renderMs: this._lastRenderMs,
            rowCount: this._data && this._data.row_count,
            wifiHtml: wifiHtml,
        });
        const modes = [[window.StockSortStrategies.CONCEPT_MODES.COUNT, '概念数']];
        const sortGroup = SelectionControls.buildGroup({
            kind: 'single',
            label: '归类排序方式',
            labelAfterHtml: _abnScenarioHelpButton('abn-sort-modes', '查看排序方式说明', 560),
            dataAttribute: 'data-abn-sort',
            items: modes.map(([value, label]) => ({
                value: value,
                label: label,
                selected: this._sortMode === value,
            })),
        });
        const toggleGroup = SelectionControls.buildGroup({
            kind: 'multi',
            label: '列展示',
            labelAfterHtml: _abnScenarioHelpButton('abn-column-toggles', '查看列展示说明', 520),
            dataAttribute: 'data-abn-toggle',
            items: [
                {value: 'rank30', label: '30日偏离·近10日排名', selected: this._showRank30},
                {value: 'limit', label: '若今涨停推演', selected: this._showLimitPath},
                {value: 'free_turnover', label: '换手', selected: this._showFreeTurnover},
            ],
        });
        container.innerHTML = titleHtml
            + '<div class="abn-scenario-v2-control-row" style="display:flex;align-items:center;'
            + 'justify-content:flex-start;gap:6px;margin-bottom:6px;white-space:nowrap;flex-wrap:wrap;">'
            + sortGroup + toggleGroup + '</div>';
        container.querySelectorAll('[data-abn-sort]').forEach((button) => {
            button.addEventListener('click', () => {
                const mode = button.getAttribute('data-abn-sort');
                this._sortMode = this._sortMode === mode ? null : mode;
                _saveAbnConceptMode(this._sortMode);
                this._paint();
            });
        });
        container.querySelector('[data-abn-toggle="rank30"]').addEventListener('click', () => {
            this._showRank30 = !this._showRank30;
            localStorage.setItem('abn-v2-rank30', this._showRank30 ? '1' : '0');
            this._paint();
        });
        container.querySelector('[data-abn-toggle="free_turnover"]').addEventListener('click', () => {
            this._showFreeTurnover = !this._showFreeTurnover;
            localStorage.setItem('abn-v2-free-turnover', this._showFreeTurnover ? '1' : '0');
            this._paint();
        });
        container.querySelector('[data-abn-toggle="limit"]').addEventListener('click', () => {
            this._showLimitPath = !this._showLimitPath;
            localStorage.setItem('abn-v2-limit-path', this._showLimitPath ? '1' : '0');
            this._paint();
        });
        if (window.HelpPopover) {
            window.HelpPopover.bind(container, {htmlByKey: ABN_SCENARIO_V2_HELP});
        }
        if (window.DebugPopover) {
            const requestMeta = window.QP && window.QP.fetchMeta && this._lastUrl
                ? window.QP.fetchMeta(this._lastUrl) : null;
            window.DebugPopover.attach(container, {
                api_ms: apiMs,
                payload_kb: payloadKb,
                render_ms: this._lastRenderMs,
                delay_stats: delayStats,
                version: requestMeta ? requestMeta.etag : data.version,
                req_status: requestMeta ? requestMeta.status : null,
                req_changed_false: data.changed === false,
                refresh_source: refresh.refreshSource,
            });
        }
    }

    _sortRows(input, headerSort) {
        const rows = input.slice();
        if (!this._sortMode) return rows;
        return window.StockSortStrategies.sortConceptGroups(rows, {
            conceptField: 'recent_zt_reason_kpl_no_today',
            conceptMode: this._sortMode,
            withinGroupSortFn: headerSort && this._renderer
                ? (groupRows) => this._renderer.sortRows(groupRows, headerSort)
                : null,
        });
    }

    destroy() {
        if (this._renderer && this._renderer.destroy) this._renderer.destroy();
        this._renderer = null;
        super.destroy();
    }
}

if (typeof window !== 'undefined') window.AbnScenarioV2Tab = AbnScenarioV2Tab;
