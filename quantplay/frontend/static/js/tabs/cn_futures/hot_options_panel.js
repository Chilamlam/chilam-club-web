/** 国内期货热门期权主表：配置、关注、排序与焦点品种联动。 */
window.CnFuturesHotOptionsPanel = (function () {
    'use strict';

    var SETTINGS_KEY = 'cn-futures-hot-options-settings-v1';
    var WATCHLIST_KEY = 'cn-futures-watchlist-symbols-v1';
    var FONT_KEY = 'cn-futures-hot-options-font-size-v1';
    var FONT_MIN = 12;
    var FONT_MAX = 20;
    var FONT_DEFAULT = 14;
    // Top N 只控制全局排名后的成员数；表头排序在已选成员内完成。
    var DISPLAY_LIMIT = 10;
    var DEFAULT_QUICK_COLUMNS = [];

    function escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function timeLabel(value) {
        if (!value) return '—';
        var text = String(value);
        var date = new Date(text);
        if (!Number.isNaN(date.getTime())) {
            return new Intl.DateTimeFormat('zh-CN', {
                timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
                hour: '2-digit', minute: '2-digit', hour12: false,
            }).format(date).replace('/', '-').replace('/', ' ');
        }
        return text.length >= 16 ? text.slice(5, 16).replace('T', ' ') : text;
    }

    function normalizeColumns(columns) {
        var allowed = window.CnFuturesRealtimeStyle.COL_ORDER;
        var result = [];
        (Array.isArray(columns) ? columns : window.CnFuturesRealtimeStyle.DEFAULT_COLUMNS).forEach(function (field) {
            if (allowed.indexOf(field) >= 0 && result.indexOf(field) < 0) result.push(field);
        });
        return result.length ? result : window.CnFuturesRealtimeStyle.DEFAULT_COLUMNS.slice();
    }

    function normalizeOrder(order) {
        var allowed = window.CnFuturesRealtimeStyle.COL_ORDER;
        var result = [];
        (Array.isArray(order) ? order : []).concat(allowed).forEach(function (field) {
            if (allowed.indexOf(field) >= 0 && result.indexOf(field) < 0) result.push(field);
        });
        return result;
    }

    function normalizeQuickColumns(columns) {
        var allowed = window.CnFuturesRealtimeStyle.COL_ORDER;
        var result = [];
        (Array.isArray(columns) ? columns : DEFAULT_QUICK_COLUMNS).forEach(function (field) {
            if (allowed.indexOf(field) >= 0 && result.indexOf(field) < 0) result.push(field);
        });
        return result;
    }

    function migrateIvOrder(order, version) {
        var result = normalizeOrder(order);
        if (version === 2) return result;
        [['atm_iv', 'iv_percentile_30d'], ['iv_percentile_30d', 'iv_change_1d_pp'],
            ['iv_change_5d_pp', 'iv_change_5d_pct']].forEach(function (pair) {
            result.splice(result.indexOf(pair[1]), 1);
            result.splice(result.indexOf(pair[0]) + 1, 0, pair[1]);
        });
        return result;
    }

    class Panel {
        constructor(options) {
            this.options = options || {};
            this.host = document.getElementById('cn-futures-hot-options-table-host');
            this.status = document.getElementById('cn-futures-hot-options-status');
            this.infoButton = document.getElementById('cn-futures-freshness-info');
            this.infoDialog = document.getElementById('cn-futures-freshness-dialog');
            this.infoFontSize = 16;
            try {
                var savedInfoSize = Number(localStorage.getItem('cn-futures-info-font-size-v1'));
                if (Number.isFinite(savedInfoSize) && savedInfoSize >= 14) this.infoFontSize = Math.min(24, savedInfoSize);
            } catch (_) { /* 禁用存储时仍允许本次调节。 */ }
            this._changeInfoFont = (event) => {
                var control = event.target.closest('[data-cnf-info-font]');
                if (!control || !this.infoDialog.contains(control)) return;
                this.infoFontSize = Math.max(14, Math.min(24, this.infoFontSize + Number(control.dataset.cnfInfoFont)));
                this._applyInfoFont();
                try { localStorage.setItem('cn-futures-info-font-size-v1', String(this.infoFontSize)); }
                catch (_) { /* 存储失败不影响弹窗操作。 */ }
            };
            if (this.infoDialog) this.infoDialog.addEventListener('click', this._changeInfoFont);
            this._applyInfoFont();
            this.infoSort = null;
            this._sortInfo = (event) => {
                var header = event.target.closest('[data-cnf-time-sort]');
                if (!header || !this.infoDialog.contains(header)) return;
                if (event.type === 'keydown') {
                    if (!['Enter', ' '].includes(event.key)) return;
                    event.preventDefault();
                }
                var key = header.dataset.cnfTimeSort;
                this.infoSort = !this.infoSort || this.infoSort.key !== key
                    ? {key: key, direction: 'desc'} : this.infoSort.direction === 'desc'
                        ? {key: key, direction: 'asc'} : null;
                this._paintInfo();
            };
            if (this.infoDialog) {
                this.infoDialog.addEventListener('click', this._sortInfo);
                this.infoDialog.addEventListener('keydown', this._sortInfo);
            }
            this._openInfo = () => {
                this._paintInfo();
                if (this.infoDialog && !this.infoDialog.open) this.infoDialog.showModal();
            };
            this._closeInfoOnBackdrop = (event) => {
                if (event.target !== this.infoDialog) return;
                var rect = this.infoDialog.getBoundingClientRect();
                if (event.clientX < rect.left || event.clientX > rect.right
                        || event.clientY < rect.top || event.clientY > rect.bottom) this.infoDialog.close();
            };
            if (this.infoButton) this.infoButton.addEventListener('click', this._openInfo);
            if (this.infoDialog) this.infoDialog.addEventListener('click', this._closeInfoOnBackdrop);
            this.sortSelect = document.getElementById('cn-futures-hot-options-sort');
            this.limitSelect = document.getElementById('cn-futures-hot-options-limit');
            this.minimumInput = document.getElementById('cn-futures-min-turnover');
            this.columnsToggle = document.getElementById('cn-futures-columns-toggle');
            this.columnsPanel = document.getElementById('cn-futures-columns-panel');
            this.root = document.getElementById('CnFutures-tab');
            this.renderer = new StockTableRenderer(window.CnFuturesRealtimeStyle);
            this.state = this._loadSettings();
            if (this.state.atmColumnsVersion !== 1) {
                [['atm_call_pct_change', 'atm_call_turnover'], ['atm_put_pct_change', 'atm_put_turnover']].forEach((pair) => {
                    if (this.state.columns.includes(pair[0]) && !this.state.columns.includes(pair[1])) this.state.columns.push(pair[1]);
                    this.state.columnOrder = this.state.columnOrder.filter(field => field !== pair[1]);
                    this.state.columnOrder.splice(this.state.columnOrder.indexOf(pair[0]) + 1, 0, pair[1]);
                });
                this.state.atmColumnsVersion = 1;
                this._saveSettings();
            }
            this.amountColors = window.CnFuturesAmountSettings.load();
            this.rows = [];
            this.meta = {};
            this.totalCount = 0;
            this.displayStatus = '';
            this.selectedProductKey = null;
            this.watchlist = this._loadWatchlist();
            this.fontSize = this._loadFontSize();
            this._bind();
            this._syncControls();
            this._renderColumnsPanel();
            this._renderQuickControls();
            this._applyFont();
            this.amountSettings = window.CnFuturesAmountSettings.bind({
                trigger: document.getElementById('cn-futures-amount-settings-toggle'),
                panel: document.getElementById('cn-futures-amount-settings-panel'),
                onChange: (settings) => { this.amountColors = settings; this.paint(); },
            });
        }

        _loadSettings() {
            var defaults = {
                rankSortBy: 'tracked_option_turnover', rankOrder: 'desc',
                tableSortBy: 'tracked_option_turnover', tableOrder: 'desc',
                sortBy: 'tracked_option_turnover', order: 'desc', limit: DISPLAY_LIMIT,
                columns: window.CnFuturesRealtimeStyle.DEFAULT_COLUMNS.slice(),
                columnOrder: window.CnFuturesRealtimeStyle.COL_ORDER.slice(),
                quickColumns: DEFAULT_QUICK_COLUMNS.slice(),
                columnPanelOpen: false,
                ivColumnsVersion: 2,
                atmColumnsVersion: 1, minTurnoverYi: 50, minTurnoverDefaultsVersion: 2,
            };
            try {
                var saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
                if (!saved || typeof saved !== 'object') return defaults;
                var sortable = window.CnFuturesRealtimeStyle.SORTABLE;
                var rankSorts = ['tracked_prev_option_turnover', 'tracked_option_turnover',
                    'underlying_turnover', 'atm_daily_pct_change', 'iv_warming', 'iv_change_5d_pct'];
                var validSort = function (value) {
                    return Object.prototype.hasOwnProperty.call(sortable, value)
                        || value === 'universe_rank';
                };
                var legacySort = validSort(saved.sortBy)
                    ? saved.sortBy : defaults.rankSortBy;
                return {
                    rankSortBy: rankSorts.indexOf(saved.rankSortBy) >= 0 ? saved.rankSortBy : defaults.rankSortBy,
                    rankOrder: saved.rankOrder === 'asc' ? 'asc'
                        : saved.order === 'asc' ? 'asc' : 'desc',
                    tableSortBy: validSort(saved.tableSortBy) ? saved.tableSortBy : legacySort,
                    tableOrder: saved.tableOrder === 'asc' ? 'asc'
                        : saved.order === 'asc' ? 'asc' : 'desc',
                    // 保留旧字段，避免其它页面脚本读取旧设置时失效。
                    sortBy: legacySort,
                    order: saved.order === 'asc' ? 'asc' : 'desc',
                    limit: [10, 20, 30, 50, 105].includes(Number(saved.limit))
                        ? Number(saved.limit) : DISPLAY_LIMIT,
                    columns: normalizeColumns(saved.ivColumnsVersion === 2 ? saved.columns
                        : (Array.isArray(saved.columns) ? saved.columns : defaults.columns).concat(
                            (saved.ivColumnsVersion === 1 ? [] :
                                ['atm_iv', 'iv_change_5d_pp', 'iv_rhythm_5d', 'iv_start_percentile']).concat(
                                    ['iv_percentile_30d', 'iv_change_1d_pp', 'iv_change_5d_pct']))),
                    columnOrder: migrateIvOrder(saved.columnOrder, saved.ivColumnsVersion),
                    quickColumns: normalizeQuickColumns(saved.quickColumns),
                    columnPanelOpen: saved.columnPanelOpen === true,
                    ivColumnsVersion: 2,
                    atmColumnsVersion: saved.atmColumnsVersion === 1 ? 1 : 0,
                    minTurnoverDefaultsVersion: 2,
                    minTurnoverYi: saved.minTurnoverYi == null
                        || saved.minTurnoverDefaultsVersion !== 2 && Number(saved.minTurnoverYi) === 0
                        ? 50 : Number.isFinite(Number(saved.minTurnoverYi)) && Number(saved.minTurnoverYi) >= 0
                            ? Number(saved.minTurnoverYi) : 50,
                };
            } catch (_) { return defaults; }
        }

        _sortRows(rows, sort) {
            if (!sort || sort.col !== 'iv_warming') return this.renderer.sortRows(rows, sort);
            // 可解释的分组顺序：数据质量通过、符合持续升温、5日相对升幅。
            return rows.slice().sort(function (a, b) {
                var quality = Number(Boolean(b.iv_trend_quality)) - Number(Boolean(a.iv_trend_quality));
                var warming = Number(Boolean(b.iv_warming)) - Number(Boolean(a.iv_warming));
                var left = a.iv_change_5d_pct, right = b.iv_change_5d_pct;
                var change = left == null ? (right == null ? 0 : 1)
                    : right == null ? -1 : right - left;
                return quality || warming || change || String(a.product_key).localeCompare(String(b.product_key));
            });
        }

        _saveSettings() {
            try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.state)); }
            catch (_) { /* 浏览器禁用存储时仅本次生效 */ }
        }

        _loadWatchlist() {
            try {
                var values = JSON.parse(localStorage.getItem(WATCHLIST_KEY) || '[]');
                return Array.isArray(values) ? values.map(String) : [];
            } catch (_) { return []; }
        }

        _saveWatchlist() {
            try { localStorage.setItem(WATCHLIST_KEY, JSON.stringify(this.watchlist)); }
            catch (_) { /* ignore */ }
        }

        _loadFontSize() {
            try {
                var value = Number(localStorage.getItem(FONT_KEY));
                return Number.isInteger(value) && value >= FONT_MIN && value <= FONT_MAX
                    ? value : FONT_DEFAULT;
            } catch (_) { return FONT_DEFAULT; }
        }

        _applyFont() {
            if (this.root) this.root.style.setProperty(
                '--cnf-hot-options-font-size', this.fontSize + 'px');
            var value = this.root && this.root.querySelector('[data-cnf-font-reset]');
            if (value) value.textContent = this.fontSize + 'px';
            try { localStorage.setItem(FONT_KEY, String(this.fontSize)); }
            catch (_) { /* ignore */ }
        }

        _changeFont(delta) {
            this.fontSize = Math.max(FONT_MIN, Math.min(
                FONT_MAX, this.fontSize + Number(delta || 0)));
            this._applyFont();
        }

        _syncControls() {
            if (this.minimumInput) this.minimumInput.value = this.state.minTurnoverYi || '';
            if (this.sortSelect) this.sortSelect.value = this.state.rankSortBy + ':' + this.state.rankOrder;
            if (this.limitSelect) this.limitSelect.value = String(this.state.limit);
            if (this.columnsToggle) this.columnsToggle.setAttribute(
                'aria-expanded', this.state.columnPanelOpen ? 'true' : 'false');
            if (this.columnsPanel) this.columnsPanel.hidden = !this.state.columnPanelOpen;
        }

        _bind() {
            this._onColumnsMove = (event) => {
                var order = this.state.columnOrder.slice();
                var from = order.indexOf(event.detail.from), to = order.indexOf(event.detail.to);
                if (from < 0 || to < 0) return;
                order.splice(to, 0, order.splice(from, 1)[0]);
                this.state.columnOrder = order;
                this._saveSettings();
                this._renderColumnsPanel();
                this._renderQuickControls();
                this.paint();
            };
            if (this.columnsPanel) this.columnsPanel.addEventListener('qp-columns-move', this._onColumnsMove);
            this._onMinimumChange = () => {
                var value = Number(this.minimumInput.value);
                if (!Number.isFinite(value) || value < 0) {
                    this.minimumInput.setCustomValidity('请输入大于或等于0的金额');
                    this.minimumInput.reportValidity();
                    return;
                }
                this.minimumInput.setCustomValidity('');
                this.state.minTurnoverYi = value;
                this._saveSettings();
                this.paint();
            };
            if (this.minimumInput) this.minimumInput.addEventListener('input', this._onMinimumChange);
            this._onHostClick = (event) => {
                var star = event.target.closest('[data-cnf-watch-toggle]');
                if (star) {
                    event.stopPropagation();
                    this._toggleWatch(star.getAttribute('data-cnf-watch-toggle'));
                    return;
                }
                var row = event.target.closest('tr[data-product-key]');
                if (row) this.select(row.getAttribute('data-product-key'), true);
            };
            this._onSortChange = () => {
                var parts = String(this.sortSelect.value || '').split(':');
                this.state.rankSortBy = parts[0] || 'tracked_option_turnover';
                this.state.rankOrder = parts[1] === 'asc' ? 'asc' : 'desc';
                // 选择新的全局排名时，默认也按该排名展示这批成员；之后
                // 点击表头只改变 tableSort，不会重新请求或改变 Top N 成员。
                this.state.tableSortBy = this.state.rankSortBy;
                this.state.tableOrder = this.state.rankOrder;
                this.state.sortBy = this.state.rankSortBy;
                this.state.order = this.state.rankOrder;
                this._saveSettings();
                this._syncControls();
                this.paint();
            };
            this._onLimitChange = () => {
                var value = Number(this.limitSelect && this.limitSelect.value);
                if (![10, 20, 30, 50, 105].includes(value)) return;
                this.state.limit = value;
                this._saveSettings();
                this._syncControls();
                this.paint();
            };
            this._onColumnsToggle = (event) => {
                event.stopPropagation();
                this.state.columnPanelOpen = !this.state.columnPanelOpen;
                this._saveSettings();
                this._syncControls();
            };
            this._onColumnsChange = (event) => {
                var quickInput = event.target.closest('[data-cnf-column-quick]');
                if (quickInput) {
                    var quickField = quickInput.getAttribute('data-cnf-column-quick');
                    if (quickInput.checked && this.state.quickColumns.indexOf(quickField) < 0) {
                        this.state.quickColumns.push(quickField);
                    } else if (!quickInput.checked) {
                        this.state.quickColumns = this.state.quickColumns.filter(function (value) {
                            return value !== quickField;
                        });
                    }
                    this._saveSettings();
                    this._renderColumnsPanel();
                    this._renderQuickControls();
                    return;
                }
                var input = event.target.closest('[data-cnf-column-toggle]');
                if (!input) return;
                var field = input.getAttribute('data-cnf-column-toggle');
                if (input.checked && this.state.columns.indexOf(field) < 0) {
                    this.state.columns.push(field);
                } else if (!input.checked) {
                    if (this.state.columns.length <= 1) { input.checked = true; return; }
                    this.state.columns = this.state.columns.filter(function (value) {
                        return value !== field;
                    });
                }
                this._saveSettings();
                this._renderColumnsPanel();
                this._renderQuickControls();
                this.paint();
            };
            this._onOutside = (event) => {
                if (!this.state.columnPanelOpen || !this.columnsPanel || !this.columnsToggle) return;
                if (this.columnsPanel.contains(event.target)
                        || this.columnsToggle.contains(event.target)) return;
                this.state.columnPanelOpen = false;
                this._saveSettings();
                this._syncControls();
            };
            this._onFontClick = (event) => {
                if (event.target.closest('[data-cnf-font-dec]')) this._changeFont(-1);
                if (event.target.closest('[data-cnf-font-inc]')) this._changeFont(1);
                if (event.target.closest('[data-cnf-font-reset]')) {
                    this.fontSize = FONT_DEFAULT;
                    this._applyFont();
                }
                if (event.target.closest('[data-cnf-hot-columns-reset]')) {
                    this.state.columns = window.CnFuturesRealtimeStyle.DEFAULT_COLUMNS.slice();
                    this.state.columnOrder = window.CnFuturesRealtimeStyle.COL_ORDER.slice();
                    this.state.quickColumns = DEFAULT_QUICK_COLUMNS.slice();
                    this._saveSettings();
                    this._renderColumnsPanel();
                    this._renderQuickControls();
                    this.paint();
                    return;
                }
                var quickButton = event.target.closest('[data-cnf-hot-quick-toggle]');
                if (quickButton) {
                    var quickField = quickButton.getAttribute('data-cnf-hot-quick-toggle');
                    var next = this.state.columns.slice();
                    if (next.indexOf(quickField) >= 0) {
                        if (next.length <= 1) return;
                        next = next.filter(function (value) { return value !== quickField; });
                    } else {
                        next.push(quickField);
                    }
                    this.state.columns = next;
                    this._saveSettings();
                    this._renderColumnsPanel();
                    this._renderQuickControls();
                    this.paint();
                }
            };
            if (this.host) this.host.addEventListener('click', this._onHostClick);
            if (this.sortSelect) this.sortSelect.addEventListener('change', this._onSortChange);
            if (this.limitSelect) this.limitSelect.addEventListener('change', this._onLimitChange);
            if (this.columnsToggle) this.columnsToggle.addEventListener('click', this._onColumnsToggle);
            if (this.columnsPanel) this.columnsPanel.addEventListener('change', this._onColumnsChange);
            if (this.root) this.root.addEventListener('click', this._onFontClick);
            document.addEventListener('pointerdown', this._onOutside);
        }

        _renderColumnsPanel() {
            if (!this.columnsPanel) return;
            var selected = new Set(normalizeColumns(this.state.columns));
            this.state.columns = Array.from(selected);
            this.state.columnOrder = normalizeOrder(this.state.columnOrder);
            this.state.quickColumns = normalizeQuickColumns(this.state.quickColumns);
            this.columnsPanel.innerHTML = QPColumnSettings.render({
                items: this.state.columnOrder.map(field => ({key: field,
                    label: window.CnFuturesRealtimeStyle.COLUMN_LABELS[field] || field,
                    checked: selected.has(field), quick: this.state.quickColumns.includes(field)})),
                rowAttribute: 'data-cnf-column-item', inputAttribute: 'data-cnf-column-toggle',
                quickAttribute: 'data-cnf-column-quick', resetAttribute: 'data-cnf-hot-columns-reset',
            });
            this._syncControls();
        }

        _renderQuickControls() {
            var host = this.root && this.root.querySelector(
                '#cn-futures-hot-options-display-controls');
            if (!host) return;
            var labels = window.CnFuturesRealtimeStyle.COLUMN_LABELS || {};
            var quickKeys = QPColumnSettings.orderQuickKeys(
                normalizeQuickColumns(this.state.quickColumns), normalizeOrder(this.state.columnOrder));
            host.innerHTML = quickKeys.map(function (field) {
                var active = this.state.columns.indexOf(field) >= 0;
                return '<button type="button" class="us-market-option-t-quick-button'
                    + (active ? ' is-active' : '') + '" data-cnf-hot-quick-toggle="'
                    + escapeHtml(field) + '" aria-pressed="' + (active ? 'true' : 'false')
                    + '">' + escapeHtml(labels[field] || field) + '</button>';
            }, this).join('');
            host.hidden = !this.state.quickColumns.length;
        }

        async fetchData(tradeDate, signal) {
            // 全池只按日期取数，Top N 与初筛排序统一在 paint 中完成。
            // 若请求先截断，切换到更大的 Top N 或另一种初筛就会漏成员。
            var params = new URLSearchParams({
                limit: '0', sort_by: 'universe_rank', order: 'asc',
            });
            if (tradeDate && tradeDate !== '实时') params.set('trade_date', tradeDate);
            var url = '/api/cn_futures/hot_options?' + params.toString();
            var payload = await QP.fetchJson(url,
                {metrics: true, signal: signal, etag: this._renderedUrl === url});
            if (!(QP.NOT_MODIFIED && payload === QP.NOT_MODIFIED)) {
                payload._requestUrl = url;
            }
            return payload;
        }

        render(payload) {
            // 渲染异常时不能把响应标为已显示，否则下次304会永久复用空表。
            this._renderedUrl = null;
            this.rows = (payload && payload.rows || []).filter(function (row) {
                return Number(row.option_count) > 0;
            }).map(function (row) {
                return Object.assign({}, row, {code: row.stock_code,
                    _rank_badge_top_n: this.state.limit});
            }, this);
            // 在完整品种池的副本上排名，Top N、关注置顶与表头排序不改变角标。
            ['iv_change_1d_pp', 'iv_change_5d_pp', 'underlying_turnover', 'avg_turnover_5d',
                'tracked_option_turnover', 'tracked_prev_option_turnover'].forEach((field) => {
                var ranked = this.rows.filter(function (row) {
                    row[field + '_rank'] = null;
                    return typeof row[field] === 'number' && Number.isFinite(row[field]);
                }).sort(function (a, b) { return b[field] - a[field]; });
                ranked.forEach(function (row, index) {
                    row[field + '_rank'] = index > 0 && row[field] === ranked[index - 1][field]
                        ? ranked[index - 1][field + '_rank'] : index + 1;
                });
            });
            this.meta = payload && payload._meta || {};
            this.totalCount = this.rows.length;
            if (!this.selectedProductKey
                    || !this.rows.some((row) => row.product_key === this.selectedProductKey)) {
                this.selectedProductKey = this.rows.length ? this.rows[0].product_key : null;
            }
            this.paint();
            this._renderedUrl = payload && payload._requestUrl;
            return this.selectedProductKey;
        }

        _watched(productKey) { return this.watchlist.indexOf(productKey) >= 0; }

        _toggleWatch(productKey) {
            if (!productKey) return;
            if (this._watched(productKey)) {
                this.watchlist = this.watchlist.filter(function (value) {
                    return value !== productKey;
                });
            } else {
                this.watchlist.unshift(productKey);
            }
            this._saveWatchlist();
            this.paint();
        }

        select(productKey, notify) {
            if (!productKey || this.selectedProductKey === productKey && !notify) return;
            this.selectedProductKey = productKey;
            this._paintSelection();
            if (notify && typeof this.options.onSelect === 'function') {
                this.options.onSelect(productKey);
            }
        }

        _paintSelection() {
            if (!this.host) return;
            this.host.querySelectorAll('tr[data-product-key]').forEach((row) => {
                row.classList.toggle('is-selected',
                    row.getAttribute('data-product-key') === this.selectedProductKey);
            });
        }

        paint() {
            if (!this.host || !this.status) return;
            if (!this.meta.available) {
                this.infoSummary = '';
                this.displayStatus = this.meta.state === 'empty_catalog'
                    ? '尚无未到期最近月目录' : '等待期货期权 5 分钟事实';
                if (this.status.textContent !== this.displayStatus) this.status.textContent = this.displayStatus;
                this.host.innerHTML = '<div class="us-market-empty">当前没有可展示的国内期货热门期权数据</div>';
                return;
            }
            var activeSort = {col: this.state.tableSortBy, dir: this.state.tableOrder};
            var eligible = this.rows.filter((row) => this.state.minTurnoverYi === 0
                || row.underlying_turnover != null && row.underlying_turnover >= this.state.minTurnoverYi * 100000000);
            var rows = this._sortRows(eligible, {
                col: this.state.rankSortBy, dir: this.state.rankOrder,
            });
            if (Number(this.state.limit) !== 105) rows = rows.slice(0, Number(this.state.limit) || DISPLAY_LIMIT);
            rows = this._sortRows(rows, activeSort);
            rows = rows.map((row) => Object.assign({}, row, {_amountColors: this.amountColors}));
            var watchOrder = new Map(this.watchlist.map(function (value, index) {
                return [value, index];
            }));
            rows.sort(function (left, right) {
                var leftRank = watchOrder.has(left.product_key) ? watchOrder.get(left.product_key) : Infinity;
                var rightRank = watchOrder.has(right.product_key) ? watchOrder.get(right.product_key) : Infinity;
                return leftRank - rightRank;
            });
            if (rows.length && !rows.some((row) => row.product_key === this.selectedProductKey)) {
                this.select(rows[0].product_key, true);
            }
            var visible = new Set(normalizeColumns(this.state.columns));
            var cols = normalizeOrder(this.state.columnOrder).filter(function (field) {
                return visible.has(field);
            });
            this.host.innerHTML = this.renderer.buildHtml({cols: cols, rows: rows}, activeSort, {
                preserveColumnOrder: true,
                prependCols: [
                    {header: '#', cell: function (_row, index) {
                        return String(index + 1);
                    }},
                    {header: '关注', thStyle: 'width:34px;padding:0;',
                     tdStyle: 'width:34px;padding:0;', cell: function (row) {
                        var watched = this._watched(row.product_key);
                        return '<button type="button" class="us-market-hot-options-star '
                            + 'cn-futures-watch-star'
                            + (watched ? ' is-watched' : '') + '" data-cnf-watch-toggle="'
                            + escapeHtml(row.product_key) + '" aria-pressed="'
                            + (watched ? 'true' : 'false') + '">' + (watched ? '★' : '☆')
                            + '</button>';
                     }.bind(this)},
                ],
                rowAttrs: function (row) {
                    return 'data-product-key="' + escapeHtml(row.product_key)
                        + '" data-underlying-symbol="' + escapeHtml(row.stock_code)
                        + '" title="最近月 ' + escapeHtml(row.contract_month || '')
                        + (row.amount_is_estimate ? ' · 成交额含估算' : '') + '"';
                },
                rowsAlreadySorted: true,
                emptyMessage: '当前没有符合条件的期货品种',
            });
            this.renderer.setSort(activeSort);
            this.renderer.bindSortEvents(this.host, (nextSort) => {
                this.state.tableSortBy = nextSort ? nextSort.col : 'universe_rank';
                this.state.tableOrder = nextSort ? nextSort.dir : 'asc';
                this._saveSettings();
                this._syncControls();
                this.paint();
            });
            var estimateCount = rows.filter(function (row) { return row.amount_is_estimate; }).length;
            var update = this.meta.scheduled_update;
            var freshness = this.meta.futures_freshness || {};
            this.infoSummary = (this.meta.trade_date || '—') + ' · 显示 ' + rows.length
                + ' / 达标 ' + eligible.length + ' / 期权品种 ' + this.totalCount
                + (estimateCount ? ' · ' + estimateCount + '个品种成交额含估算' : '')
                + this._filteredProductsLabel()
                + (this.meta.publication_state === 'stale'
                    ? ' · 新批次尚未发布，显示上次完整数据' : '');
            this.displayStatus = '最新更新 ' + timeLabel(freshness.updated_at)
                + (update ? (update.daily_state === 'partial' ? '（日K阶段数据）' : '（日K收盘数据）') : '')
                + ' · 最新期货K线 ' + timeLabel(freshness.kline_at);
            if (this.status.textContent !== this.displayStatus) this.status.textContent = this.displayStatus;
            if (this.infoDialog && this.infoDialog.open) this._paintInfo();
            this._paintSelection();
        }

        _applyInfoFont() {
            if (!this.infoDialog) return;
            this.infoDialog.style.setProperty('--cnf-info-font-size', this.infoFontSize + 'px');
            this.infoDialog.querySelector('[data-cnf-info-font-value]').textContent = this.infoFontSize + 'px';
            this.infoDialog.querySelector('[data-cnf-info-font="-1"]').disabled = this.infoFontSize <= 14;
            this.infoDialog.querySelector('[data-cnf-info-font="1"]').disabled = this.infoFontSize >= 24;
        }

        _paintInfo() {
            if (!this.infoDialog) return;
            var freshness = this.meta.futures_freshness || {};
            var note = this.infoDialog.querySelector('[data-cnf-freshness-note]');
            note.textContent = [this.infoSummary, freshness.error,
                !freshness.rows ? '该页面尚无品种时间明细，请刷新或等待新批次。' : '',
                ].filter(Boolean).join(' · ');
            var body = this.infoDialog.querySelector('[data-cnf-freshness-rows]');
            var rows = (freshness.rows || []).slice();
            var sort = this.infoSort;
            this.infoDialog.querySelectorAll('[data-cnf-time-sort]').forEach(function (header) {
                header.setAttribute('aria-sort', sort && header.dataset.cnfTimeSort === sort.key
                    ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none');
            });
            if (sort) rows.sort(function (left, right) {
                var a = sort.key === 'name' ? String(left.name || '') : Date.parse(left[sort.key]);
                var b = sort.key === 'name' ? String(right.name || '') : Date.parse(right[sort.key]);
                var missingA = sort.key === 'name' ? !a : !Number.isFinite(a);
                var missingB = sort.key === 'name' ? !b : !Number.isFinite(b);
                if (missingA || missingB) return Number(missingA) - Number(missingB);
                var difference = sort.key === 'name' ? a.localeCompare(b, 'zh-CN') : a - b;
                return sort.direction === 'asc' ? difference : -difference;
            });
            body.innerHTML = rows.map(function (row) {
                return '<tr><td>' + escapeHtml(row.name) + ' ' + escapeHtml(row.product_key) + '</td>'
                    + ['daily_kline_close_at', 'daily_updated_at', 'kline_close_at', 'minute_updated_at']
                        .map(function (key) {
                            var isEnd = key === 'daily_kline_close_at' || key === 'kline_close_at';
                            var label = key === 'daily_kline_close_at' && !row[key] ? '未记录' : timeLabel(row[key]);
                            return '<td style="color:' + escapeHtml(QP.c(isEnd ? 'BLUE_HEAVY' : 'GREY_7'))
                                + '">' + escapeHtml(label) + '</td>';
                        }).join('') + '</tr>';
            }).join('') || '<tr><td colspan="5">暂无可核验的品种时间明细</td></tr>';
        }

        _filteredProductsLabel() {
            var products = Array.isArray(this.meta.filtered_products)
                ? this.meta.filtered_products : [];
            if (!products.length) return '';
            var labels = products.map(function (item) {
                var reason = item && item.reason === 'expired_catalog'
                    ? '已到期' : '证券指数期权';
                return (item && item.product_key || '未知品种') + ' ' + reason;
            });
            return ' · 已过滤 ' + labels.join('、');
        }

        destroy() {
            if (this.infoDialog) this.infoDialog.removeEventListener('click', this._changeInfoFont);
            if (this.infoDialog) {
                this.infoDialog.removeEventListener('click', this._sortInfo);
                this.infoDialog.removeEventListener('keydown', this._sortInfo);
            }
            if (this.infoButton) this.infoButton.removeEventListener('click', this._openInfo);
            if (this.infoDialog) this.infoDialog.removeEventListener('click', this._closeInfoOnBackdrop);
            if (this.infoDialog && this.infoDialog.open) this.infoDialog.close();
            if (this.columnsPanel) this.columnsPanel.removeEventListener('qp-columns-move', this._onColumnsMove);
            if (this.amountSettings) this.amountSettings.destroy();
            if (this.minimumInput) this.minimumInput.removeEventListener('input', this._onMinimumChange);
            if (this.host) this.host.removeEventListener('click', this._onHostClick);
            if (this.sortSelect) this.sortSelect.removeEventListener('change', this._onSortChange);
            if (this.limitSelect) this.limitSelect.removeEventListener('change', this._onLimitChange);
            if (this.columnsToggle) this.columnsToggle.removeEventListener('click', this._onColumnsToggle);
            if (this.columnsPanel) this.columnsPanel.removeEventListener('change', this._onColumnsChange);
            if (this.root) this.root.removeEventListener('click', this._onFontClick);
            document.removeEventListener('pointerdown', this._onOutside);
            if (this.renderer) this.renderer.destroy();
        }
    }

    return {Panel: Panel, SETTINGS_KEY: SETTINGS_KEY, WATCHLIST_KEY: WATCHLIST_KEY};
})();
