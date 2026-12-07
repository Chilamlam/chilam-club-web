/** QuantPlay 一级 Tab：国内期货 → 热门期权。 */
(function () {
    'use strict';

    function applyPalette(root) {
        if (!root || !window.QP || typeof window.QP.c !== 'function') return;
        var tokens = {
            '--cnf-row-hover': 'BLUE_0',
            '--cnf-row-selected': 'BLUE_1',
            '--cnf-row-selected-line': 'BLUE_5',
            '--cnf-watch': 'ORANGE_HEAVY',
            '--cnf-muted': 'GREY_7',
            '--cnf-accent': 'BLUE_7',
        };
        Object.keys(tokens).forEach(function (property) {
            root.style.setProperty(property, window.QP.c(tokens[property]));
        });
    }

    class CnFuturesTab extends BaseTab {
        constructor() {
            super('CnFutures', {refreshInterval: 10000});
            applyPalette(document.getElementById('CnFutures-tab'));
            this.tradeDate = '实时';
            this._pageLoader = new window.CnFuturesPageLoader(this);
            this._publishedDetailLoader = new window.CnFuturesDetailLoader(this);
            this._datesLoaded = false;
            this.dateSlider = null;
            this._replayContext = null;
            this._replayPinned = false;
            this._replayPinnedProductKey = null;
            this._replaySnapshotTime = null;
            this._detailRequestId = 0;
            this._detailPayload = null;
            this._anomalySendRequestId = 0;
            this._anomalyDebugButton = document.querySelector(
                '[data-cnf-anomaly-debug-send]');
            this._anomalyDebugStatus = document.querySelector(
                '[data-cnf-anomaly-status]');
            this._panel = new window.CnFuturesHotOptionsPanel.Panel({
                onLimitChange: () => this.load(false),
                onSelect: (productKey) => {
                    // 切换品种不应把用户已经选中的分钟悄悄改回最新。
                    // 新品种没有完全相同的闭合点时，由回放控制器选择不晚于原游标的最近点。
                    var wasPinned = this._replayPinned;
                    var snapshotTime = this._replaySnapshotTime;
                    if (wasPinned && snapshotTime) {
                        this._replayPinnedProductKey = productKey;
                        this._detailRequestId += 1;
                        if (this._replay && typeof this._replay.cancelPending === 'function') {
                            this._replay.cancelPending();
                        }
                    } else {
                        this._clearReplayPin();
                    }
                    this._loadDetail(productKey, {snapshotTime: snapshotTime});
                },
            });
            this._charts = new window.CnFuturesDashboardCharts.Controller({
                dailyElement: document.getElementById('cn-futures-daily-chart'),
                turnoverElement: document.getElementById('cn-futures-turnover-chart'),
                ivElement: document.getElementById('cn-futures-iv-chart'),
                optionDailyElement: document.getElementById('cn-futures-option-atm-daily-chart'),
                section: document.getElementById('cn-futures-underlying-trend-section'),
                settingsRoot: document.getElementById('cn-futures-underlying-trend-settings'),
                onPeriodChange: () => {
                    if (this._panel && this._panel.selectedProductKey) {
                        this._clearReplayPin();
                        this._loadDetail(this._panel.selectedProductKey);
                    }
                },
            });
            this._contractTrend = window.CnFuturesOptionTrendChart
                ? new window.CnFuturesOptionTrendChart.Controller({
                    section: document.getElementById(
                        'cn-futures-option-contract-trend-section'),
                    element: document.getElementById('cn-futures-contract-intraday-chart'),
                    atmElement: document.getElementById('cn-futures-option-atm-daily-chart'),
                    onAtmResize: () => this._charts.resize(),
                    settingsRoot: document.getElementById('cn-futures-contract-trend-settings'),
                    statusElement: document.getElementById(
                        'cn-futures-option-contract-trend-status'),
                    titleElement: document.getElementById('cn-futures-contract-trend-title'),
                }) : null;
            this._optionTColumnSettings = {
                columns: ['price', 'pct_change', 'price_pct_5m', 'price_pct_15m',
                    'turnover', 'volume'],
                columnOrder: ['price', 'pct_change', 'open_pct', 'open_close_pct',
                    'price_pct_5m', 'price_pct_15m', 'turnover', 'volume'],
                quickColumns: ['price', 'pct_change', 'price_pct_5m',
                    'price_pct_15m', 'turnover', 'volume'],
                panelOpen: false,
            };
            // 恢复默认回到上面这套国内期货默认，不跟随美股 T 形看板的默认列。
            this._optionTColumnDefaults = JSON.parse(JSON.stringify(this._optionTColumnSettings));
            this._bindOptionTBoardColumns();
            this._bindOptionTrendMetricClicks();
            this._focusOnly = document.getElementById('cn-futures-option-focus-only');
            // 国内期货默认展示完整 T 形链，焦点过滤必须由用户主动打开。
            if (this._focusOnly) this._focusOnly.checked = false;
            this._strikeWindow = document.getElementById('cn-futures-option-strike-window');
            this._onDetailSetting = () => this._renderTBoard();
            if (this._focusOnly) this._focusOnly.addEventListener('change', this._onDetailSetting);
            if (this._strikeWindow) this._strikeWindow.addEventListener('change', this._onDetailSetting);
            this._replay = new window.CnFuturesOptionReplay.Controller({
                getDailyDays: () => this._charts && this._charts.period || 90,
                onLive: () => this._goRealtime(),
                onPin: (context) => this._pinReplay(context),
                onFrame: (payload, context) => {
                    if (!context || context.productKey !== this._panel.selectedProductKey) return;
                    this._detailPayload = payload;
                    this._replayContext = context;
                    this._renderDetail(payload, context);
                },
            });
            this._bindAnomalyDebug();
            this._bindReplayInfo();
        }

        load(showLoadingState) {
            return this._pageLoader.load(showLoadingState);
        }

        async fetchData(signal) {
            await this._ensureDates();
            if (signal && signal.aborted) throw new DOMException('日期已切换', 'AbortError');
            return this._panel.fetchData(this.tradeDate, signal);
        }

        shouldAutoRefresh() {
            // 历史交易日是静态回看，不需要被 10 秒轮询反复重载；实时日期仍保持主表刷新。
            return this.tradeDate === '实时';
        }

        async _ensureDates() {
            return this._pageLoader.ensureDates();
        }

        async _loadDates() {
            var payload = await QP.fetchJson('/api/cn_futures/hot_options/dates', {metrics: true});
            if (this._pageLoader.destroyed) return;
            var dates = (payload && payload.data_list || []).slice();
            var options = dates.slice();
            if (window.qpRole !== 'guest' && options.length) options.push('实时');
            var latest = options[options.length - 1] || '实时';
            var container = document.getElementById('cn-futures-date-slider-container');
            var input = document.getElementById('cn-futures-date-slider');
            if (container) container.setAttribute('data-date-options', JSON.stringify(options));
            if (input) {
                input.min = '0';
                input.max = String(Math.max(0, options.length - 1));
                input.value = String(Math.max(0, options.length - 1));
                input.disabled = options.length < 2;
            }
            if (!options.length) {
                if (this.dateSlider) this.dateSlider.destroy();
                this.dateSlider = null;
                this._datesLoaded = false;
                return;
            }
            if (typeof window.DateSlider !== 'function') {
                this.tradeDate = latest;
                this._datesLoaded = options.length > 0;
                return;
            }
            this.dateSlider = new window.DateSlider('cn-futures-date-slider', {
                storageKey: 'cn-futures-date-slider',
                defaultValue: latest,
                latestLabel: window.qpRole === 'guest' ? '最新' : '实时',
                onChange: (tradeDate) => {
                    if (!tradeDate || tradeDate === this.tradeDate) return;
                    this.tradeDate = tradeDate;
                    this._clearReplayPin();
                    this._replayContext = null;
                    // 日期切换必须使详情、T 形盘和下方图表一起失效，
                    // 防止同一品种复用上一交易日的旧 payload。
                    this._detailPayload = null;
                    if (this._contractTrend) this._contractTrend.clear();
                    ['cn-futures-hot-options-table-host', 'cn-futures-option-detail-pane',
                        'cn-futures-underlying-trend-section'].forEach(function (id) {
                        var element = document.getElementById(id);
                        if (element) element.hidden = true;
                    });
                    this.load(false);
                },
            });
            this.tradeDate = this.dateSlider.getValue() || latest;
            this._datesLoaded = options.length > 0;
        }

        _goRealtime() {
            this._clearReplayPin();
            this._replayContext = null;
            if (this.dateSlider) {
                var hasRealtime = Array.isArray(this.dateSlider.dateOptions)
                    && this.dateSlider.dateOptions.indexOf('实时') >= 0;
                if (hasRealtime && this.dateSlider.getValue() !== '实时') {
                    this.dateSlider.goRealtime();
                    return;
                }
                this.tradeDate = hasRealtime ? '实时' : (this.dateSlider.getValue() || '实时');
                this.load(false);
                return;
            }
            this.tradeDate = '实时';
            this.load(false);
        }

        _pinReplay(context) {
            this._publishedDetailLoader.cancel();
            var productKey = context && context.productKey;
            if (!productKey) return;
            this._replaySnapshotTime = context.snapshotTime || null;
            if (!this._replayPinned || this._replayPinnedProductKey !== productKey) {
                this._replayPinned = true;
                this._replayPinnedProductKey = productKey;
                // 让用户的分钟操作优先于已经在途的普通详情刷新。
                this._detailRequestId += 1;
                if (this._replay && typeof this._replay.cancelPending === 'function') {
                    this._replay.cancelPending();
                }
            }
        }

        _clearReplayPin() {
            this._publishedDetailLoader.cancel();
            this._replayPinned = false;
            this._replayPinnedProductKey = null;
            this._replaySnapshotTime = null;
            this._detailRequestId += 1;
            if (this._detailAbort) this._detailAbort.abort();
            if (this._replay && typeof this._replay.cancelPending === 'function') {
                this._replay.cancelPending();
            }
        }

        render(payload, options) {
            var savedScrollY = window.scrollY;
            var previousSelected = this._panel.selectedProductKey;
            var selected = this._panel.render(payload);
            var selectionChanged = previousSelected !== selected;
            if (selected && (!this._replayPinned || selectionChanged)
                    && (!(options && options.detailStarted) || selectionChanged)) {
                if (selectionChanged) this._clearReplayPin();
                this._loadDetail(selected);
            }
            requestAnimationFrame(() => {
                this._charts.resize();
                if (this._contractTrend) this._contractTrend.resize();
                if (Math.abs(window.scrollY - savedScrollY) > 2) {
                    window.scrollTo(window.scrollX, savedScrollY);
                }
            });
        }

        async _loadDetail(productKey, replayOptions) {
            if (!productKey) return;
            replayOptions = replayOptions || {};
            if (!replayOptions.snapshotTime && !this._replayPinned) {
                return this._publishedDetailLoader.load(productKey);
            }
            if (this._detailAbort) this._detailAbort.abort();
            this._detailAbort = new AbortController();
            var requestId = ++this._detailRequestId;
            var pane = document.getElementById('cn-futures-option-detail-pane');
            var trend = document.getElementById('cn-futures-underlying-trend-section');
            var meta = document.getElementById('cn-futures-option-detail-meta');
            var savedScrollY = window.scrollY;
            var sameProduct = this._detailPayload
                && this._detailPayload.product_key === productKey;
            if (pane) pane.hidden = false;
            if (trend) trend.hidden = false;
            if (this._contractTrend && !sameProduct) this._contractTrend.clear();
            if (meta) meta.textContent = '详情加载中…';
            try {
                var detailParams = new URLSearchParams({
                        product_key: productKey,
                        daily_days: String(this._charts && this._charts.period || 90),
                    });
                if (this.tradeDate !== '实时') detailParams.set('trade_date', this.tradeDate);
                var payload = await QP.fetchJson('/api/cn_futures/hot_options/detail?'
                    + detailParams.toString(),
                    {metrics: true, signal: this._detailAbort.signal});
                if (requestId !== this._detailRequestId
                        || productKey !== this._panel.selectedProductKey) return;
                this._detailPayload = payload;
                this._replayContext = null;
                this._renderDetail(payload);
                this._replay.load(productKey, payload._meta && payload._meta.trade_date, {
                    realtime: this.tradeDate === '实时',
                    snapshotTime: this._replayPinned
                        && this._replayPinnedProductKey === productKey
                        ? (replayOptions.snapshotTime || this._replaySnapshotTime) : null,
                });
                requestAnimationFrame(() => {
                    if (Math.abs(window.scrollY - savedScrollY) > 2) {
                        window.scrollTo(window.scrollX, savedScrollY);
                    }
                });
            } catch (error) {
                if (requestId !== this._detailRequestId) return;
                if (meta) meta.textContent = '详情读取失败';
                var host = document.getElementById('cn-futures-option-t-board-host');
                if (host) host.innerHTML = '<div class="us-market-empty">期权详情读取失败，请稍后重试</div>';
            }
        }

        _renderDetail(payload, replayContext) {
            if (replayContext && this._contractTrend) this._contractTrend.clear();
            var label = (payload.product_name || payload.product_id || '') + ' · '
                + (payload.underlying_symbol || '');
            var title = document.getElementById('cn-futures-option-detail-title');
            var date = document.getElementById('cn-futures-option-detail-date');
            var meta = document.getElementById('cn-futures-option-detail-meta');
            var trendStatus = document.getElementById('cn-futures-option-trend-status');
            var dailyTitle = document.getElementById('cn-futures-daily-title');
            var turnoverTitle = document.getElementById('cn-futures-turnover-title');
            var ivTitle = document.getElementById('cn-futures-iv-title');
            if (title) title.textContent = label + ' · 最近月期权 T 形看板';
            var replayTime = replayContext && replayContext.snapshotTime;
            var replayLabel = replayTime && window.CnFuturesOptionReplay
                && typeof window.CnFuturesOptionReplay.minuteLabel === 'function'
                ? window.CnFuturesOptionReplay.minuteLabel(replayTime) : replayTime;
            if (date) date.textContent = replayTime
                ? '回放 ' + replayLabel : '到期 ' + (payload.expiry_date || '—');
            if (meta) meta.textContent = (payload._meta && payload._meta.trade_date || '—')
                + ' · ' + (payload._meta && payload._meta.option_count || 0) + '张'
                + (payload._meta && payload._meta.amount_has_estimate ? ' · 成交额含估算' : '')
                + (replayContext && replayContext.snapshotTime ? ' · 分钟回放' : '');
            this._detailMetaBase = meta ? meta.textContent : '';
            this._renderAnomalyDebug(payload, replayContext);
            var coverage = payload._meta && payload._meta.coverage || {};
            var underlyingDays = coverage.underlying && coverage.underlying.trade_days;
            var optionDays = coverage.options && coverage.options.trade_days;
            if (trendStatus && payload.daily_bars) trendStatus.textContent = label + ' · 最近合约日K / 最近月期权日额'
                + (underlyingDays != null ? ' · 标的 ' + underlyingDays + ' 个交易日事实' : '')
                + (optionDays != null ? ' · 期权 ' + optionDays + ' 个交易日事实' : '');
            if (dailyTitle) (dailyTitle.querySelector('[data-cnf-daily-label]') || dailyTitle).textContent
                = (payload.underlying_symbol || '最近合约') + ' 日 K';
            if (turnoverTitle) turnoverTitle.textContent = (payload.contract_month || '最近月')
                + ' 购 / 沽日总额';
            if (ivTitle) ivTitle.textContent = (payload.contract_month || '最近月')
                + ' ATM 隐含波动率（CALL / PUT）· 回补区间 IVR';
            if (payload.daily_bars) this._charts.render(payload);
            this._renderTBoard();
            requestAnimationFrame(() => {
                this._charts.resize();
                if (this._contractTrend) this._contractTrend.resize();
            });
        }

        _bindAnomalyDebug() {
            if (!this._anomalyDebugButton) return;
            this._onAnomalyDebugSend = async () => {
                if (!window.QP || typeof QP.debugOn !== 'function' || !QP.debugOn()) return;
                var events = this._detailPayload && this._detailPayload.anomaly_events || [];
                var event = events[0];
                if (!event) return;
                var requestId = ++this._anomalySendRequestId;
                this._anomalyDebugButton.disabled = true;
                if (this._anomalyDebugStatus) {
                    this._anomalyDebugStatus.hidden = false;
                    this._anomalyDebugStatus.textContent = '飞书调试消息发送中…';
                }
                this._refreshReplayInfo();
                try {
                    var context = this._replayContext || {};
                    var result = await QP.fetchJson(
                        '/api/cn_futures/hot_options/anomaly/send', {
                            method: 'POST',
                            cache: 'no-store',
                            body: JSON.stringify({
                                product_key: this._detailPayload.product_key,
                                event_id: event.event_id,
                                snapshot_time: context.snapshotTime || null,
                            }),
                        });
                    if (requestId !== this._anomalySendRequestId) return;
                    if (this._anomalyDebugStatus) {
                        this._anomalyDebugStatus.hidden = false;
                        this._anomalyDebugStatus.textContent = result && result.sent
                            ? '已发送 · 可在飞书查看格式' : '发送失败';
                    }
                    this._refreshReplayInfo();
                } catch (_) {
                    if (requestId === this._anomalySendRequestId
                            && this._anomalyDebugStatus) {
                        this._anomalyDebugStatus.hidden = false;
                        this._anomalyDebugStatus.textContent = '发送失败，请查看服务日志';
                    }
                    this._refreshReplayInfo();
                } finally {
                    if (requestId === this._anomalySendRequestId) {
                        this._anomalyDebugButton.disabled = false;
                    }
                }
            };
            this._anomalyDebugButton.addEventListener('click', this._onAnomalyDebugSend);
        }

        _bindReplayInfo() {
            var root = document.getElementById('CnFutures-tab');
            if (root && window.HelpPopover && typeof window.HelpPopover.bind === 'function') {
                window.HelpPopover.bind(root);
            }
        }

        _refreshReplayInfo() {
            if (this._replay && typeof this._replay.refreshInfo === 'function') {
                this._replay.refreshInfo();
            }
        }

        _renderAnomalyDebug(payload, replayContext) {
            if (!this._anomalyDebugButton) return;
            var debugOn = window.QP && typeof QP.debugOn === 'function' && QP.debugOn();
            var events = payload && payload.anomaly_events || [];
            var event = events[0];
            var replayRoot = document.getElementById('cn-futures-option-replay');
            if (replayRoot) replayRoot.classList.toggle('is-anomaly-active', Boolean(event));
            this._anomalyDebugButton.hidden = !(debugOn && event);
            this._anomalyDebugButton.disabled = false;
            if (!this._anomalyDebugStatus) return;
            if (!event) {
                this._anomalyDebugStatus.hidden = true;
                this._anomalyDebugStatus.textContent = '';
                this._refreshReplayInfo();
                return;
            }
            this._anomalyDebugStatus.hidden = false;
            var estimate = event.amount_is_estimate ? '估算金额' : '精确金额';
            var closed = event.bar_is_closed ? '已闭合' : '未闭合（第三分钟临时）';
            this._anomalyDebugStatus.textContent = '异动已触发 · '
                + (event.option_class || '') + ' ' + ((Number(event.option_return || 0) * 100).toFixed(1))
                + '% · ' + estimate + ' · ' + closed
                + (replayContext ? ' · 当前回放时点' : '');
            this._refreshReplayInfo();
        }

        _bindOptionTrendMetricClicks() {
            var host = document.getElementById('cn-futures-option-t-board-host');
            if (!host) return;
            this._onOptionMetricClick = (event) => {
                var metric = event.target.closest('.us-option-t-metric[data-contract-code]');
                if (!metric || !this._detailPayload || !this._contractTrend) return;
                event.preventDefault();
                event.stopPropagation();
                host.querySelectorAll('.us-option-t-metric.is-selected-focus').forEach((cell) => {
                    cell.classList.remove('is-selected-focus');
                });
                metric.classList.add('is-selected-focus');
                var side = metric.getAttribute('data-option-side') || '';
                var code = metric.getAttribute('data-contract-code');
                this._showOptionTrendMetric(metric, false, side, code);
            };
            host.addEventListener('click', this._onOptionMetricClick);
        }

        _showOptionTrendMetric(metric, automatic, side, code) {
            if (!metric || !this._detailPayload || !this._contractTrend) return;
            side = side || metric.getAttribute('data-option-side') || '';
            code = code || metric.getAttribute('data-contract-code');
            if (!code) return;
            var host = document.getElementById('cn-futures-option-t-board-host');
            if (host) {
                host.querySelectorAll('.us-option-t-metric.is-selected-focus').forEach((cell) => {
                    cell.classList.remove('is-selected-focus');
                });
                if (!automatic) {
                    host.querySelectorAll('.us-option-t-metric.is-default-focus').forEach((cell) => {
                        cell.classList.remove('is-default-focus');
                    });
                }
            }
            metric.classList.add('is-selected-focus');
            var context = this._replayContext || {};
            var meta = this._detailPayload._meta || {};
            this._contractTrend.show(
                this._detailPayload.product_key,
                code,
                side + ' · ' + code,
                context.tradeDate || meta.trade_date,
                context.snapshotTime || meta.snapshot_time || null,
            );
        }

        _renderTBoard() {
            var host = document.getElementById('cn-futures-option-t-board-host');
            if (!host || !this._detailPayload || !window.UsMarketOptionTBoard) return;
            var strikeWindow = Math.max(1, Math.min(
                10, Number(this._strikeWindow && this._strikeWindow.value) || 10));
            var settings = this._optionTColumnSettingsController
                ? this._optionTColumnSettingsController.getSettings()
                : this._optionTColumnSettings;
            var visibleColumns = (settings.columnOrder || []).filter(function (key) {
                return (settings.columns || []).indexOf(key) >= 0;
            });
            var result = window.UsMarketOptionTBoard.render(this._detailPayload, {
                focusOnly: Boolean(this._focusOnly && this._focusOnly.checked),
                strikeWindow: strikeWindow,
                columns: visibleColumns.length ? visibleColumns : this._optionTColumnSettings.columns,
            });
            host.innerHTML = result.html;
            // 与美股热门期权一致：T 形盘加载后自动打开一个焦点合约的
            // 日内价格、IV、Delta、Gamma 图；用户点击其他档位后再切换焦点。
            if (this._contractTrend && !this._contractTrend.contractCode) {
                var focusCode = result.defaultFocusContractCode;
                if (!focusCode) {
                    var rows = this._detailPayload.rows || [];
                    var focus = rows.find(function (row) {
                        return (row.roles || []).indexOf('atm_call') >= 0;
                    }) || rows.find(function (row) {
                        return (row.roles || []).indexOf('atm_put') >= 0;
                    }) || rows[0];
                    focusCode = focus && focus.contract_code;
                }
                if (focusCode) {
                    var focusMetric = Array.from(host.querySelectorAll(
                        '.us-option-t-metric[data-contract-code]')).find(function (metric) {
                        return metric.getAttribute('data-contract-code') === String(focusCode);
                    });
                    if (focusMetric) this._showOptionTrendMetric(focusMetric, true);
                }
            }
            var meta = document.getElementById('cn-futures-option-detail-meta');
            if (meta) meta.textContent = (this._detailMetaBase || '')
                + (result.summary ? ' · ' + result.summary : '');
        }

        destroy() {
            super.destroy();
            this._pageLoader.destroy();
            this._publishedDetailLoader.cancel();
            if (this._detailAbort) this._detailAbort.abort();
            this._detailRequestId += 1;
            this._anomalySendRequestId += 1;
            if (this._panel) this._panel.destroy();
            if (this._charts) this._charts.destroy();
            if (this._contractTrend) this._contractTrend.destroy();
            if (this._focusOnly) this._focusOnly.removeEventListener('change', this._onDetailSetting);
            if (this._strikeWindow) this._strikeWindow.removeEventListener('change', this._onDetailSetting);
            if (this._optionTColumnSettingsController) this._optionTColumnSettingsController.destroy();
            if (this._replay) this._replay.destroy();
            if (this._anomalyDebugButton && this._onAnomalyDebugSend) {
                this._anomalyDebugButton.removeEventListener('click', this._onAnomalyDebugSend);
            }
            var host = document.getElementById('cn-futures-option-t-board-host');
            if (host && this._onOptionMetricClick) {
                host.removeEventListener('click', this._onOptionMetricClick);
            }
        }

        _bindOptionTBoardColumns() {
            var api = window.UsMarketOptionTBoardColumns;
            var root = document.getElementById('CnFutures-tab');
            if (!api || !root || typeof api.bind !== 'function') return;
            this._optionTColumnSettingsController = api.bind({
                trigger: root.querySelector('#cn-futures-option-t-columns-toggle'),
                panel: root.querySelector('#cn-futures-option-t-columns-panel'),
                quickRoot: root.querySelector('#cn-futures-option-t-display-controls'),
                initial: this._optionTColumnSettings,
                defaults: this._optionTColumnDefaults,
                storageKey: 'cn-futures-option-t-board-columns-v1',
                allowedColumns: this._optionTColumnSettings.columnOrder,
                onChange: (settings) => {
                    this._optionTColumnSettings = settings;
                    if (this._detailPayload) this._renderTBoard();
                },
            });
            if (this._optionTColumnSettingsController) {
                this._optionTColumnSettings = this._optionTColumnSettingsController.getSettings();
            }
        }
    }

    window.CnFuturesTab = CnFuturesTab;
})();
