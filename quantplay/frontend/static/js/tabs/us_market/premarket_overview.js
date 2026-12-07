/* 核心期权「盘前一览」小 Tab（2026-10-07，方案 docs/需求&专项/__归档_需求&专项/P0-美股核心期权盘前一览与AI解盘编排/ 第三节）。
 *
 * 焦点池约 48 只一张表，列固定：代码、股票、概念、档位、现价、市值、昨额、盘前、今开、今收、盘前消息、市场反应。
 * - 行情列与「盘前消息」直接用核心期权主表已在浏览器里的同一批行（宿主 rows() 提供），随主表实时刷新；
 *   「盘前消息」就是主表「盘前催化」列（焦点池股票用焦点池逐股研判的结论），点标签弹同一张催化卡片；
 * - 入选理由、概念画像、焦点池研判状态与「市场反应」来自 /api/us_market/premarket_overview（按交易日取，
 *   实时日期跟门铃最多每分钟重取一次，ETag 跟实时批次）；市场反应的判定在后端（与盘前报告「核心个股」同一口径）；
 * - 默认按概念归类（组按组内盘前平均涨幅排，沿用核心期权「概念均盘前」），组内按表头排序；
 * - 顶部「全部 / 只看有消息 / 利好 / 利空」切换（按代表消息的方向），选择记在本机；
 * - 「列设置」（2026-10-07）：公共列设置面板，可选列 = 核心期权主表全部列（10 日排名除外）+ 市场反应，
 *   默认就是上面这套固定列；显隐与顺序只存本表自己的键，不影响核心期权主表。
 * 表格渲染、列样式、行交互（左键点行开 T 形看板、右键股票名）都复用核心期权主表（宿主 config()）。
 */
(function (root) {
    'use strict';

    var API = '/api/us_market/premarket_overview';
    var FILTER_KEY = 'us-market-core-overview-filter-v1';
    var GROUP_KEY = 'us-market-core-overview-group-v1';
    var COLUMNS_KEY = 'us-market-core-overview-columns-v1';
    /** 股票身份列必显（同主表锚点列）。 */
    var REQUIRED_COLUMNS = ['ticker', 'name'];
    // 实时日期跟门铃最多每分钟重取一次（市场反应随行情变；ETag 跟实时批次走，没变就是 304）。
    var REFRESH_MS = 60 * 1000;
    var FILTERS = [
        {value: 'all', label: '全部'}, {value: 'news', label: '只看有消息'},
        {value: 'bull', label: '利好'}, {value: 'bear', label: '利空'},
    ];
    var TONE_COLOR = {up: 'RED_HEAVY', down: 'GREEN_HEAVY', warn: 'ORANGE_HEAVY', muted: 'GREY_HEAVY'};

    function color(name) { return root.QP && typeof root.QP.c === 'function' ? root.QP.c(name) : ''; }

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch];
        });
    }

    function readSetting(key, fallback) {
        try {
            var value = root.localStorage && root.localStorage.getItem(key);
            return value == null ? fallback : value;
        } catch (_) {
            return fallback;
        }
    }

    function writeSetting(key, value) {
        try {
            if (root.localStorage) root.localStorage.setItem(key, value);
        } catch (_) { /* 无痕窗口存不了，只影响下次打开的默认值 */ }
    }

    function headlineOf(row) {
        var label = row && row['盘前催化'];
        return (label && label.headline) || {};
    }

    /** 筛选：按代表消息的方向；「只看有消息」= 有标签（含中性）。 */
    function matchesFilter(row, filter) {
        var headline = headlineOf(row);
        if (filter === 'news') return Boolean(headline.tag);
        if (filter === 'bull') return headline.direction === 'bullish';
        if (filter === 'bear') return headline.direction === 'bearish';
        return true;
    }

    /** 档位格的悬停说明：入选理由 + 一句话定位 + 核心概念（来自原「核心个股」Tab 的数据）。 */
    function tierTitle(info) {
        if (!info) return '';
        var lines = [];
        if (info.reason) lines.push('入选理由：' + info.reason);
        if (info.positioning) lines.push('定位：' + info.positioning);
        (info.concepts || []).forEach(function (item) {
            if (item.name) lines.push('· ' + item.name + (item.logic ? '：' + item.logic : ''));
        });
        if (info.focus_label) {
            lines.push('盘前消息：' + info.focus_label
                + (info.material_count != null ? '（送研判材料 ' + info.material_count + ' 条）' : ''));
        }
        return lines.join('\n');
    }

    /**
     * 盘前一览的列样式 = 宿主给的主表样式 + 「市场反应」列；档位格加悬停说明。
     * 「盘前催化」列表头在这里叫「盘前消息」（方案里的名字），渲染仍是同一个标签。
     */
    function overviewStyle(base, getData) {
        return Object.assign({}, base, {
            _overviewBase: base,
            HEAD_MAP: Object.assign({}, base.HEAD_MAP, {'盘前催化': '盘前消息', response_verdict: '市场反应'}),
            SORTABLE: Object.assign({}, base.SORTABLE, {response_verdict: 'asc'}),
            storageKey: 'us-market-core-overview-sort-v1',
            headerBg: function (field) {
                if (typeof base.headerBg !== 'function') return '';
                return base.headerBg(field === 'response_verdict' ? 'regular_close_pct' : field);
            },
            renderCell: function (field, value, row) {
                if (field === 'response_verdict') {
                    var labels = (getData() || {}).verdict_labels || {};
                    var item = labels[value];
                    if (!item) return {text: '', align: 'center'};
                    return {text: esc(item.text), color: color(TONE_COLOR[item.tone] || 'GREY_HEAVY'), align: 'center'};
                }
                var cell = base.renderCell(field, value, row);
                if (field === 'focus_tier' && cell && row._overview) {
                    var tip = tierTitle(row._overview);
                    if (tip) cell = Object.assign({}, cell, {text: '<span class="usm-overview-tier" title="'
                        + esc(tip) + '">' + cell.text + '</span>'});
                }
                return cell;
            },
        });
    }

    /** 列设置的状态：order = 全部可选列的顺序，visible = 显示的列；没存过或存坏了就用宿主给的默认列。 */
    function loadColumnState(choices, defaults) {
        var keys = choices.map(function (item) { return item.key; });
        var saved = null;
        try { saved = JSON.parse(readSetting(COLUMNS_KEY, 'null')); } catch (_) { saved = null; }
        var order = saved && Array.isArray(saved.order) ? saved.order.filter(function (key, index, list) {
            return keys.indexOf(key) >= 0 && list.indexOf(key) === index;
        }) : defaults.slice();
        keys.forEach(function (key) { if (order.indexOf(key) < 0) order.push(key); });
        var visible = saved && Array.isArray(saved.visible)
            ? saved.visible.filter(function (key) { return keys.indexOf(key) >= 0; }) : defaults.slice();
        REQUIRED_COLUMNS.forEach(function (key) {
            if (keys.indexOf(key) >= 0 && visible.indexOf(key) < 0) visible.push(key);
        });
        return {order: order, visible: visible};
    }

    class PremarketOverview {
        /**
         * @param host 小 Tab 面板根节点
         * @param options.config()  → {style, cols, rows, ready, group(rows, grouped)}：主表样式、本表列、当前主表行、
         *        主表行是否已到、概念整理（grouped 为真时按概念归类，否则只补「概念」列的组信息）
         * @param options.onPainted() 画完表后回调（宿主据此重绑交互）
         */
        constructor(host, options) {
            this.host = host;
            this.options = options || {};
            this.tradeDate = null;
            this.data = null;
            this.loadedAt = 0;
            this.request = 0;
            this.filter = readSetting(FILTER_KEY, 'all');
            this.grouped = readSetting(GROUP_KEY, '1') !== '0';
            this.renderer = null;
            this._styleBase = null;
            this._rows = new Map();
            this.columns = null;
            this.columnsOpen = false;
            this._onClick = this._handleClick.bind(this);
            this._onChange = this._handleChange.bind(this);
            this._onMove = this._handleMove.bind(this);
            this._onReset = this._handleReset.bind(this);
            this._onOutside = function (event) {
                var wrap = this.host && this.host.querySelector('[data-usm-overview-columns]');
                if (!this.columnsOpen || !wrap || wrap.contains(event.target)) return;
                this.columnsOpen = false;
                this._paintColumns();
            }.bind(this);
            if (host) {
                host.addEventListener('click', this._onClick);
                host.addEventListener('change', this._onChange);
                host.addEventListener('qp-columns-move', this._onMove);
                host.addEventListener('qp-columns-reset', this._onReset);
            }
            if (root.document) root.document.addEventListener('pointerdown', this._onOutside);
        }

        /** 可选列：主表全部列（10 日排名除外，表头沿用本表叫法）+ 默认列里主表没有的（市场反应）。 */
        _columnChoices(config) {
            var style = overviewStyle(config.style, function () { return null; });
            var keys = ((config.style && config.style.COLUMN_DEFS) || []).map(function (item) { return item.key; })
                .filter(function (key) { return !/^rank_d\d+$/.test(key); });
            (config.cols || []).forEach(function (key) { if (keys.indexOf(key) < 0) keys.push(key); });
            return keys.map(function (key) { return {key: key, label: style.HEAD_MAP[key] || key}; });
        }

        _ensureColumns(config) {
            if (this.columns && this._columnChoiceList) return;
            this._columnChoiceList = this._columnChoices(config);
            this._defaultCols = (config.cols || []).slice();
            this.columns = loadColumnState(this._columnChoiceList, this._defaultCols);
        }

        _saveColumns() {
            writeSetting(COLUMNS_KEY, JSON.stringify(this.columns));
        }

        /** 当前显示的列（按列设置里的顺序）。 */
        visibleColumns() {
            if (!this.columns) return [];
            var visible = this.columns.visible;
            return this.columns.order.filter(function (key) { return visible.indexOf(key) >= 0; });
        }

        _paintColumns() {
            var wrap = this.host && this.host.querySelector('[data-usm-overview-columns]');
            if (!wrap || !this.columns || !root.QPColumnSettings) return;
            var labels = {};
            this._columnChoiceList.forEach(function (item) { labels[item.key] = item.label; });
            var visible = this.columns.visible;
            wrap.innerHTML = '<button type="button" class="us-market-hot-options-columns-toggle"'
                + ' data-usm-overview-columns-toggle aria-expanded="' + (this.columnsOpen ? 'true' : 'false')
                + '" title="选择显示的列 / 拖动排序">列设置 ▾</button>'
                + '<span class="us-market-hot-options-columns-panel"' + (this.columnsOpen ? '' : ' hidden') + '>'
                + root.QPColumnSettings.render({
                    items: this.columns.order.map(function (key) {
                        return {key: key, label: labels[key] || key, checked: visible.indexOf(key) >= 0,
                            required: REQUIRED_COLUMNS.indexOf(key) >= 0};
                    }),
                    rowAttribute: 'data-usm-overview-column-item', inputAttribute: 'data-usm-overview-column-input',
                    resetAttribute: 'data-usm-overview-columns-reset',
                }) + '</span>';
        }

        _handleChange(event) {
            var input = event.target && event.target.closest && event.target.closest('[data-usm-overview-column-input]');
            if (!input || !this.columns) return;
            var key = input.getAttribute('data-usm-overview-column-input');
            var visible = this.columns.visible.filter(function (item) { return item !== key; });
            if (input.checked) visible.push(key);
            this.columns.visible = visible;
            this._saveColumns();
            this._repaintTable();
        }

        _handleMove(event) {
            var detail = event.detail || {};
            if (!this.columns || !detail.from || !detail.to || detail.from === detail.to) return;
            var order = this.columns.order.filter(function (key) { return key !== detail.from; });
            var to = order.indexOf(detail.to);
            var from = this.columns.order.indexOf(detail.from);
            var target = this.columns.order.indexOf(detail.to);
            // 往下拖放到目标之后，往上拖放到目标之前（与主表列设置一致）。
            order.splice(to < 0 ? order.length : (from < target ? to + 1 : to), 0, detail.from);
            this.columns.order = order;
            this._saveColumns();
            this._paintColumns();
            this._repaintTable();
        }

        _handleReset() {
            if (!this._columnChoiceList) return;
            var keys = this._columnChoiceList.map(function (item) { return item.key; });
            var order = this._defaultCols.slice();
            keys.forEach(function (key) { if (order.indexOf(key) < 0) order.push(key); });
            this.columns = {order: order, visible: this._defaultCols.slice()};
            this._saveColumns();
            this._paintColumns();
            this._repaintTable();
        }

        /** 只重画表格（列设置变化时），不重建标题、筛选与列设置面板。 */
        _repaintTable() {
            var config = typeof this.options.config === 'function' ? this.options.config() : null;
            if (!config || !this.data || this.data._error) return;
            var rows = this.mergedRows(config.rows());
            this._paintTable(config, rows.filter(function (row) { return matchesFilter(row, this.filter); }, this));
        }

        setTradeDate(tradeDate) {
            if (tradeDate === this.tradeDate) return;
            this.tradeDate = tradeDate;
            this.data = null;
            this.loadedAt = 0;
            this.request += 1;
            if (this.visible()) this.paint();
        }

        visible() {
            return Boolean(this.host && !this.host.hidden);
        }

        /** 切到本小 Tab 或实时门铃：没数据就取，实时日期超过一分钟就重取；表格总是按主表最新行重画。 */
        refresh(isRealtime) {
            var stale = !this.data || (isRealtime && Date.now() - this.loadedAt > REFRESH_MS);
            if (stale) this.load();
            if (this.visible()) this.paint();
        }

        load() {
            if (!root.QP || typeof root.QP.fetchJson !== 'function') return Promise.resolve();
            var requestId = ++this.request;
            var url = API + '?' + new URLSearchParams({trade_date: this.tradeDate || '实时'}).toString();
            this.loadedAt = Date.now();
            return root.QP.fetchJson(url, {metrics: false}).then(function (data) {
                if (requestId !== this.request) return;
                this.data = data || null;
                if (this.visible()) this.paint();
            }.bind(this)).catch(function (error) {
                if (requestId !== this.request) return;
                console.warn('[us_market] 盘前一览读取失败', error);
                if (!this.data) this.data = {rows: [], _error: true};
                if (this.visible()) this.paint();
            }.bind(this));
        }

        /** 宿主左键点行时取行数据（T 形看板定位合约用）。 */
        row(stockCode) {
            return this._rows.get(stockCode) || null;
        }

        /** 名单行 × 主表行：名单决定有哪些股票（历史日期按那天的名单），主表行给行情与盘前消息。 */
        mergedRows(liveRows) {
            var live = new Map((liveRows || []).map(function (row) { return [row.stock_code, row]; }));
            return ((this.data && this.data.rows) || []).map(function (info) {
                var base = live.get(info.stock_code) || {
                    stock_code: info.stock_code, ticker: info.ticker, code: info.stock_code, name: info.name,
                    focus_directions: (info.directions || []).join('、'), focus_tier: info.tier,
                    focus_source: info.source,
                };
                return Object.assign({}, base, {_overview: info, response_verdict: info.verdict || ''});
            });
        }

        _counts(rows) {
            var counts = {all: rows.length, news: 0, bull: 0, bear: 0};
            rows.forEach(function (row) {
                FILTERS.slice(1).forEach(function (item) {
                    if (matchesFilter(row, item.value)) counts[item.value] += 1;
                });
            });
            return counts;
        }

        paint() {
            if (!this.host) return;
            var config = typeof this.options.config === 'function' ? this.options.config() : null;
            if (!this.data) {
                this.host.innerHTML = '<div class="usm-theme-members-empty">读取中…</div>';
                if (!this.request || !this.loadedAt) this.load();
                return;
            }
            if (this.data._error) {
                this.host.innerHTML = '<div class="usm-theme-members-empty">盘前一览暂不可用</div>';
                return;
            }
            if (!config || !config.style || typeof StockTableRenderer !== 'function') return;
            if (typeof config.ready === 'function' && !config.ready()) {
                // 主表行（价格、市值、昨额、盘前）还没到：先显示读取中，到了由宿主重画，不画只有名单的表。
                this.host.innerHTML = '<div class="usm-theme-members-empty">读取中…</div>';
                return;
            }
            this._ensureColumns(config);
            var rows = this.mergedRows(config.rows());
            var counts = this._counts(rows);
            // 骨架只建一次：实时刷新只重画标题、筛选计数与表格，列设置面板保持原样（拖动、勾选中不被打断）。
            if (!this.host.querySelector('[data-usm-overview-table]')) {
                this.host.innerHTML = '<div class="us-market-realtime-title-row" data-usm-overview-title></div>'
                    + '<div class="us-market-hot-options-config-row usm-overview-filter-row">'
                    + '<span data-usm-overview-filters></span>'
                    + '<span class="us-market-hot-options-columns-wrap" data-usm-overview-columns></span></div>'
                    + '<div id="usm-core-overview-table-host" class="us-market-realtime-table-host"'
                    + ' data-usm-overview-table></div>';
                this._paintColumns();
            }
            this.host.querySelector('[data-usm-overview-filters]').innerHTML = this._filterHtml(counts);
            this._paintTitle(rows);
            this._paintTable(config, rows.filter(function (row) {
                return matchesFilter(row, this.filter);
            }, this));
        }

        _filterHtml(counts) {
            if (!root.SelectionControls) return '';
            var filter = root.SelectionControls.buildGroup({
                kind: 'single', tone: 'orange', label: '盘前消息', dataAttribute: 'data-usm-overview-filter',
                items: FILTERS.map(function (item) {
                    return {label: item.label + ' ' + counts[item.value], value: item.value,
                        selected: this.filter === item.value};
                }, this),
            });
            var group = root.SelectionControls.buildGroup({
                kind: 'multi', label: '归类', dataAttribute: 'data-usm-overview-group',
                items: [{label: '概念均盘前', value: 'pre', selected: this.grouped}],
            });
            return filter + group;
        }

        _paintTitle(rows) {
            var host = this.host.querySelector('[data-usm-overview-title]');
            if (!host) return;
            var data = this.data || {};
            var focus = data.focus || {};
            var note = !focus.enabled ? '焦点池逐股研判未运行，盘前消息为通用逐股催化'
                : focus.window_kind === 'focus_supplement' ? '焦点池逐股研判 · 事后补作'
                : focus.window_kind === 'focus_late' ? '焦点池逐股研判 · 含开盘前增量' : '焦点池逐股研判';
            var right = '<span class="us-market-realtime-meta">' + esc(rows.length + ' 只 · ' + note) + '</span>'
                + '<span data-usm-overview-debug></span>';
            host.innerHTML = root.PanelHeader && typeof root.PanelHeader.buildTitleBar === 'function'
                ? root.PanelHeader.buildTitleBar({titleText: '盘前一览', tradeDate: data.trade_date || '',
                    tradeDatePrefix: data.requested === '实时' ? '实时 · ' : '', rightExtraHtml: right})
                : '<strong>盘前一览 ' + esc(data.trade_date || '') + '</strong>' + right;
            this._attachDebug(rows.length);
        }

        _paintTable(config, rows) {
            var host = this.host.querySelector('[data-usm-overview-table]');
            if (!host) return;
            if (!this.renderer || this._styleBase !== config.style) {
                var sort = this.renderer && this.renderer.getSort();
                this.renderer = new StockTableRenderer(overviewStyle(config.style, function () { return this.data; }
                    .bind(this)));
                this._styleBase = config.style;
                if (sort) this.renderer.setSort(sort);
                else if (!this.renderer.getSort()) this.renderer.setSort({col: 'pre_pct_change', dir: 'desc'});
            }
            this._rows = new Map(rows.map(function (row) { return [row.stock_code, row]; }));
            var paint = function () {
                var sorted = this.renderer.sortRows(rows, this.renderer.getSort());
                var shown = typeof config.group === 'function' ? config.group(sorted, this.grouped) : sorted;
                host.innerHTML = this.renderer.buildHtml({cols: this.visibleColumns(), rows: shown,
                    trade_date: (this.data || {}).trade_date}, this.renderer.getSort(), {
                    preserveColumnOrder: true,
                    // 已按表头排序再按概念归类，渲染器不能再排一遍（否则归类被打散）。
                    rowsAlreadySorted: true,
                    prependCols: [{header: '#', cell: function (_row, index) { return String(index + 1); }}],
                    rowAttrs: function (row) {
                        var classes = [];
                        if (this.grouped && row._concept_group_index % 2 === 1) classes.push('usm-concept-band');
                        if (this.grouped && row._concept_group_first && row._concept_group_index > 0) {
                            classes.push('usm-concept-group-start');
                        }
                        // 与主表、成分股表同样带股票代码与名称：左键点行、右键股票名由核心期权面板的根节点委托处理。
                        var reasons = Array.isArray(row.alert_reasons) ? row.alert_reasons.filter(Boolean).join('、') : '';
                        return (classes.length ? 'class="' + classes.join(' ') + '" ' : '')
                            + 'data-stock-code="' + esc(row.stock_code) + '" data-stock-name="'
                            + esc(row.name || row.ticker || '') + '" data-alert-level="' + esc(Number(row.alert_level || 0))
                            + '" data-alert-reasons="' + esc(reasons) + '"';
                    }.bind(this),
                    emptyMessage: this.filter === 'all' ? '这一天没有焦点池名单' : '没有符合条件的股票',
                });
                this.renderer.bindSortEvents(host, paint);
                if (typeof this.options.onPainted === 'function') this.options.onPainted(host);
            }.bind(this);
            paint();
        }

        _attachDebug(rowCount) {
            var icon = this.host.querySelector('[data-usm-overview-debug]');
            var title = this.host.querySelector('[data-usm-overview-title]');
            if (!icon || !title || !root.DebugPopover || typeof root.DebugPopover.iconHtml !== 'function'
                    || typeof root.DebugPopover.attach !== 'function') return;
            var data = this.data || {};
            icon.innerHTML = root.DebugPopover.iconHtml({delayS: null});
            root.DebugPopover.attach(title, {
                trade_date: data.trade_date || '—',
                refresh_time: this.loadedAt ? new Date(this.loadedAt).toLocaleTimeString() : '—',
                refresh_source: data.requested === '实时' ? 'sse' : 'poll', req_status: 200,
                payload_kb: Math.round(JSON.stringify(data).length / 102.4) / 10,
                row_count: rowCount,
            });
        }

        _handleClick(event) {
            var target = event.target;
            if (!target || !target.closest) return;
            var columnsToggle = target.closest('[data-usm-overview-columns-toggle]');
            if (columnsToggle && this.host.contains(columnsToggle)) {
                this.columnsOpen = !this.columnsOpen;
                this._paintColumns();
                return;
            }
            var filter = target.closest('[data-usm-overview-filter]');
            if (filter && this.host.contains(filter)) {
                this.filter = filter.getAttribute('data-usm-overview-filter');
                writeSetting(FILTER_KEY, this.filter);
                this.paint();
                return;
            }
            var group = target.closest('[data-usm-overview-group]');
            if (group && this.host.contains(group)) {
                this.grouped = !this.grouped;
                writeSetting(GROUP_KEY, this.grouped ? '1' : '0');
                this.paint();
            }
        }

        destroy() {
            if (this.host) {
                this.host.removeEventListener('click', this._onClick);
                this.host.removeEventListener('change', this._onChange);
                this.host.removeEventListener('qp-columns-move', this._onMove);
                this.host.removeEventListener('qp-columns-reset', this._onReset);
            }
            if (root.document) root.document.removeEventListener('pointerdown', this._onOutside);
            this.request += 1;
        }
    }

    root.UsMarketPremarketOverview = PremarketOverview;
    root.UsMarketPremarketOverview._test = {matchesFilter: matchesFilter, tierTitle: tierTitle,
        overviewStyle: overviewStyle};
})(window);
