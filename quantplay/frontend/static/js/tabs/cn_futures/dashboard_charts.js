/** 国内期货热门期权：最近期货合约日 K 与最近月购沽日额。 */
window.CnFuturesDashboardCharts = (function () {
    'use strict';

    var DAILY_HEIGHT_KEY = 'cn-futures-underlying-daily-height-v1';
    var TURNOVER_HEIGHT_KEY = 'cn-futures-underlying-turnover-height-v1';
    var IV_HEIGHT_KEY = 'cn-futures-underlying-iv-height-v1';
    var OPTION_DAILY_HEIGHT_KEY = 'cn-futures-option-atm-daily-height-v1';
    var WIDTH_KEY = 'cn-futures-underlying-trend-width-v1';
    var PERIOD_KEY = 'cn-futures-underlying-trend-period-v1';
    var IV_BASIS_KEY = 'cn-futures-iv-basis-v1';
    var PERIODS = [60, 90, 120, 180];
    var CHART_GROUP = 'cn-futures-underlying-trend';

    function finite(value) {
        var number = Number(value);
        return value == null || value === '' || !Number.isFinite(number) ? null : number;
    }

    function c(name) { return window.QP.c(name); }

    function money(value) {
        var number = finite(value);
        if (number == null) return '—';
        if (Math.abs(number) >= 1e8) return (number / 1e8).toFixed(2) + '亿';
        return (number / 1e4).toFixed(Math.abs(number) >= 1e6 ? 0 : 1) + '万';
    }

    function pct(value) {
        var number = finite(value);
        return number == null ? '—' : (number * 100).toFixed(2) + '%';
    }

    function fixed(value) {
        var number = finite(value);
        return number == null ? '—' : number.toFixed(2);
    }

    function ivLabel(value) {
        var number = finite(value);
        return number == null ? '—' : (number * 100).toFixed(2) + '%';
    }

    function escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function rowPct(rows, index) {
        var row = rows[index];
        var previous = index > 0 ? rows[index - 1] : null;
        var close = finite(row && row.close);
        var previousClose = finite(previous && previous.close);
        return close == null || previousClose == null || previousClose === 0
            ? null : close / previousClose - 1;
    }

    function pctHtml(value) {
        var number = finite(value);
        if (number == null) return '—';
        var color = number > 0 ? c('RED_8') : number < 0 ? c('GREEN_8') : c('GREY_PURPLE_8');
        return '<b style="color:' + escapeHtml(color) + '">' + escapeHtml(pct(number)) + '</b>';
    }

    function loadNumber(key, fallback, minimum, maximum) {
        var value = fallback;
        try {
            var stored = window.localStorage.getItem(key);
            if (stored != null && stored !== '' && isFinite(Number(stored))) value = Number(stored);
        } catch (_) { /* noop */ }
        return Math.max(minimum, Math.min(maximum, value));
    }

    function saveNumber(key, value) {
        try { window.localStorage.setItem(key, String(value)); } catch (_) { /* noop */ }
    }

    function loadText(key, fallback) {
        try { return window.localStorage.getItem(key) || fallback; } catch (_) { return fallback; }
    }

    function saveText(key, value) {
        try { window.localStorage.setItem(key, value); } catch (_) { /* noop */ }
    }

    class Controller {
        constructor(options) {
            this.dailyElement = options.dailyElement;
            this.turnoverElement = options.turnoverElement;
            this.ivElement = options.ivElement;
            this.optionDailyElement = options.optionDailyElement;
            this.section = options.section;
            this.settingsRoot = options.settingsRoot;
            this.onPeriodChange = options.onPeriodChange;
            this.dailyHeight = loadNumber(DAILY_HEIGHT_KEY, 360, 260, 700);
            this.turnoverHeight = loadNumber(TURNOVER_HEIGHT_KEY, 300, 220, 620);
            this.ivHeight = loadNumber(IV_HEIGHT_KEY, 280, 220, 620);
            this.optionDailyHeight = loadNumber(OPTION_DAILY_HEIGHT_KEY, 300, 220, 620);
            this.width = loadNumber(WIDTH_KEY, 1180, 900, 1800);
            this.period = loadNumber(PERIOD_KEY, 60, 60, 180);
            if (PERIODS.indexOf(this.period) < 0) this.period = 60;
            this.dailyChart = null;
            this.turnoverChart = null;
            this.ivChart = null;
            this.optionDailyChart = null;
            this.optionDailySide = 'CALL';
            this.ivBasis = loadText(IV_BASIS_KEY, 'standard') === 'trading'
                ? 'trading' : 'standard';
            this.showAtmIv = true;
            this.underlyingIvVisible = {
                standard: loadText('cn-futures-daily-iv-standard-v1', '1') !== '0',
                trading: loadText('cn-futures-daily-iv-trading-v1', '0') === '1',
            };
            this._toggleReady = false;
            this._resize = () => this.resize();
            window.addEventListener('resize', this._resize);
            this._applySize();
            this._settings = this._createSettings();
            this._initChartToggles();
            this._initOptionSideToggle();
            this._initUnderlyingIvToggle();
            this._initIvBasisToggle();
        }

        _ivValue(row, field) {
            if (!row) return null;
            var key = this.ivBasis === 'trading' ? field + '_trading_day' : field;
            return finite(row[key]);
        }

        _ivBasisLabel() {
            return this.ivBasis === 'trading' ? '短期限 IV' : '标准 IV';
        }

        _initIvBasisToggle() {
            var title = document.getElementById('cn-futures-iv-title');
            if (!title || (this._ivBasisControls && this._ivBasisControls.parentNode)) return;
            var controls = document.createElement('div');
            controls.className = 'cn-futures-chart-controls cn-futures-iv-basis-controls';
            controls.setAttribute('aria-label', '隐含波动率计算口径');
            controls.innerHTML = '<button type="button" class="cn-futures-atm-iv-toggle" data-iv-basis="standard"'
                + ' title="Black-76；实际自然时间除以365，适合历史研究">标准 IV</button>'
                + '<button type="button" class="cn-futures-atm-iv-toggle" data-iv-basis="trading"'
                + ' title="Black-76；剩余交易日除以365，用于接近期货通口径">短期限 IV</button>';
            title.after(controls);
            this._ivBasisControls = controls;
            var self = this;
            var refresh = function () {
                controls.querySelectorAll('[data-iv-basis]').forEach(function (button) {
                    var active = button.dataset.ivBasis === self.ivBasis;
                    button.classList.toggle('is-active', active);
                    button.setAttribute('aria-pressed', String(active));
                });
            };
            controls.querySelectorAll('[data-iv-basis]').forEach(function (button) {
                button.addEventListener('click', function () {
                    self.ivBasis = button.dataset.ivBasis === 'trading' ? 'trading' : 'standard';
                    saveText(IV_BASIS_KEY, self.ivBasis);
                    refresh();
                    self._renderIv(self._ivRows || []);
                    self._renderOptionDaily(self._optionDailyRows || []);
                });
            });
            refresh();
        }

        _initUnderlyingIvToggle() {
            var title = document.getElementById('cn-futures-daily-title');
            if (!title) return;
            if (this._underlyingControls && this._underlyingControls.parentNode) return;
            var controls = document.createElement('div');
            controls.className = 'cn-futures-daily-iv-controls';
            var label = document.createElement('span');
            label.dataset.cnfDailyLabel = '1';
            label.textContent = (title.querySelector('[data-cnf-daily-label]') || title).textContent;
            title.textContent = '';
            title.appendChild(label);
            controls.innerHTML = '<button type="button" class="cn-futures-atm-iv-toggle"'
                + ' data-underlying-iv-toggle="standard" title="平值购沽IV均值；Black-76，实际自然时间/365">标准 IV</button>'
                + '<button type="button" class="cn-futures-atm-iv-toggle"'
                + ' data-underlying-iv-toggle="trading" title="平值购沽IV均值；Black-76，剩余交易日/365">短期 IV</button>';
            title.appendChild(controls);
            this._underlyingControls = controls;
            controls.querySelectorAll('button').forEach((button) => {
                var basis = button.dataset.underlyingIvToggle;
                var refresh = () => {
                    button.classList.toggle('is-active', this.underlyingIvVisible[basis]);
                    button.setAttribute('aria-pressed', String(this.underlyingIvVisible[basis]));
                };
                button.onclick = () => {
                    this.underlyingIvVisible[basis] = !this.underlyingIvVisible[basis];
                    saveText('cn-futures-daily-iv-' + basis + '-v1', this.underlyingIvVisible[basis] ? '1' : '0');
                    refresh();
                    this._renderDaily(this._dailyRows || []);
                };
                refresh();
            });
        }

        _initChartToggles() {
            if (this._toggleReady || !window.TabChartRenderer) return;
            var self = this;
            var specs = [
                [this.dailyElement, '期货日K'], [this.turnoverElement, '期权购沽额'],
                [this.ivElement, 'ATM隐波'], [this.optionDailyElement, 'ATM期权日K'],
            ];
            specs.forEach(function (item) {
                var el = item[0], card = el && el.closest('.us-market-option-trend-chart-card');
                if (card && el.id && window.TabChartRenderer.initChartToggle) {
                    window.TabChartRenderer.initChartToggle(card, el.id, item[1], {
                        target: el,
                        onExpand: function () {
                            if (typeof self.onExpand === 'function') self.onExpand();
                            var chart = el === self.dailyElement ? self.dailyChart
                                : el === self.turnoverElement ? self.turnoverChart
                                : el === self.ivElement ? self.ivChart : self.optionDailyChart;
                            if (chart && !chart.isDisposed()) chart.resize();
                        },
                    });
                }
            });
            this._toggleReady = true;
        }

        _initOptionSideToggle() {
            var title = document.getElementById('cn-futures-option-atm-daily-title');
            if (!title) return;
            title.dataset.cnSideToggle = '1';
            title.innerHTML = '最近月 ATM 期权日 K：'
                + '<button type="button" class="cn-futures-atm-side is-active" data-side="CALL">看涨</button>'
                + '<button type="button" class="cn-futures-atm-side" data-side="PUT">看跌</button>'
                + '<button type="button" class="cn-futures-atm-iv-toggle is-active" data-iv-toggle="1" aria-pressed="true">平值隐波（估算）</button>';
            var self = this;
            title.querySelectorAll('[data-side]').forEach(function (button) {
                button.addEventListener('click', function () {
                    self.optionDailySide = button.dataset.side;
                    title.querySelectorAll('[data-side]').forEach(function (item) {
                        item.classList.toggle('is-active', item === button);
                    });
                    self._renderOptionDaily(self._optionDailyRows || []);
                });
            });
            var ivButton = title.querySelector('[data-iv-toggle]');
            ivButton.addEventListener('click', function () {
                self.showAtmIv = !self.showAtmIv;
                ivButton.classList.toggle('is-active', self.showAtmIv);
                ivButton.setAttribute('aria-pressed', String(self.showAtmIv));
                self._renderOptionDaily(self._optionDailyRows || []);
            });
        }

        _applySize() {
            if (this.section) this.section.style.width = this.width + 'px';
            if (this.dailyElement) this.dailyElement.style.height = this.dailyHeight + 'px';
            if (this.turnoverElement) this.turnoverElement.style.height = this.turnoverHeight + 'px';
            if (this.ivElement) this.ivElement.style.height = this.ivHeight + 'px';
        }

        _createSettings() {
            var self = this;
            if (!window.DragonTrendSettings || !this.settingsRoot) return null;
            return window.DragonTrendSettings.create({
                root: this.settingsRoot,
                idPrefix: 'cn-futures-underlying-trend',
                title: '期货标的图设置',
                triggerLabel: '设置期货标的图',
                showNameSlot: false,
                separateSizeFields: true,
                widthBeforeHeights: true,
                heightGroups: [
                    {key: 'daily', inputId: 'cn-futures-underlying-daily-height',
                        label: '日 K 高度', value: this.dailyHeight,
                        min: 260, max: 700, step: 20},
                    {key: 'turnover', inputId: 'cn-futures-underlying-turnover-height',
                        label: '成交额高度', value: this.turnoverHeight,
                        min: 220, max: 620, step: 20},
                    {key: 'iv', inputId: 'cn-futures-underlying-iv-height',
                        label: 'IV 高度', value: this.ivHeight,
                        min: 220, max: 620, step: 20},
                ],
                widthInputId: 'cn-futures-underlying-trend-width',
                width: this.width, defaultWidth: 1180,
                minWidth: 900, maxWidth: 1800, widthStep: 50, widthLabel: '总宽度',
                period: this.period, defaultPeriod: 60,
                periodInputId: 'cn-futures-underlying-trend-period',
                periodOptions: PERIODS, periodLabel: 'K线周期',
                onHeightChange: function (height, key) {
                    if (key === 'daily') {
                        self.dailyHeight = height; saveNumber(DAILY_HEIGHT_KEY, height);
                    } else if (key === 'turnover') {
                        self.turnoverHeight = height; saveNumber(TURNOVER_HEIGHT_KEY, height);
                    } else if (key === 'iv') {
                        self.ivHeight = height; saveNumber(IV_HEIGHT_KEY, height);
                    }
                    self._applySize();
                    if (key === 'daily') self._renderDaily(self._dailyRows || []);
                    if (key === 'turnover') self._renderTurnover(self._turnoverRows || []);
                    if (key === 'iv') self._renderIv(self._ivRows || []);
                    self.resize();
                },
                onWidthChange: function (width) {
                    self.width = width; saveNumber(WIDTH_KEY, width);
                    self._applySize(); self.resize();
                },
                onPeriodChange: function (period) {
                    period = Number(period);
                    if (PERIODS.indexOf(period) < 0) return;
                    self.period = period;
                    saveNumber(PERIOD_KEY, period);
                    if (typeof self.onPeriodChange === 'function') {
                        self.onPeriodChange(period);
                    }
                },
            });
        }

        _chart(element, current) {
            if (!element || !window.echarts) return null;
            if (current && !current.isDisposed()) return current;
            return window.echarts.init(element, null, {renderer: 'canvas'});
        }

        render(payload) {
            this._initUnderlyingIvToggle();
            this._dailyRows = payload && payload.daily_bars || [];
            this._turnoverRows = payload && payload.option_turnover_daily || [];
            this._ivRows = payload && payload.atm_iv_daily || [];
            this._optionDailyRows = payload && payload.atm_option_daily || [];
            this._renderDaily(payload && payload.daily_bars || []);
            this._renderTurnover(payload && payload.option_turnover_daily || []);
            this._renderIv(payload && payload.atm_iv_daily || []);
            this._renderOptionDaily(payload && payload.atm_option_daily || []);
        }

        hasVisibleChart() {
            return [this.dailyElement, this.turnoverElement, this.ivElement, this.optionDailyElement]
                .some(element => element && !element.hidden && element.style.display !== 'none');
        }

        _renderDaily(rows) {
            if (!this.dailyElement) return;
            if (!rows.length) {
                if (this.dailyChart) { this.dailyChart.dispose(); this.dailyChart = null; }
                this.dailyElement.innerHTML = '<div class="cn-futures-empty">暂无最近合约日 K</div>';
                return;
            }
            if (!this.dailyChart) this.dailyElement.innerHTML = '';
            this.dailyChart = this._chart(this.dailyElement, this.dailyChart);
            var dates = rows.map(function (row) { return row.trade_date; });
            var candles = rows.map(function (row) {
                return [finite(row.open), finite(row.close), finite(row.low), finite(row.high)];
            });
            var amounts = rows.map(function (row) { return finite(row.amount); });
            var ivByDate = Object.create(null);
            (this._ivRows || []).forEach(function (row) {
                ivByDate[row.trade_date] = row;
            });
            var ivValues = dates.map(function (date) { return finite((ivByDate[date] || {}).iv_mid); });
            var shortIvValues = dates.map(function (date) { return finite((ivByDate[date] || {}).iv_mid_trading_day); });
            var last = rows[rows.length - 1];
            this.dailyChart.group = CHART_GROUP;
            this.dailyChart.setOption({
                animation: false,
                tooltip: {
                    trigger: 'axis', confine: true, transitionDuration: 0,
                    axisPointer: {
                        type: 'cross', snap: true,
                        crossStyle: {color: c('GREY_PURPLE_8'), type: 'dashed'},
                    },
                    formatter: function (params) {
                        params = Array.isArray(params) ? params : [params];
                        var index = params.length ? params[0].dataIndex : -1;
                        var row = index >= 0 ? rows[index] : null;
                        if (!row) return '';
                        var turnover = (this._turnoverByDate || {})[row.trade_date] || {};
                        var change = rowPct(rows, index);
                        var previousClose = index > 0 ? finite(rows[index - 1].close) : null;
                        var priceValue = function (v) {
                            var numeric = finite(v);
                            var tone = previousClose == null || numeric == null ? c('BLACK')
                                : (numeric >= previousClose ? c('RED_8') : c('GREEN_7'));
                            return '<span style="color:' + tone + '">' + escapeHtml(fixed(v)) + '</span>';
                        };
                        var value = function (v, color) {
                            return '<span style="color:' + (color || c('BLACK')) + '">' + escapeHtml(fixed(v)) + '</span>';
                        };
                        return '<strong>' + escapeHtml(row.trade_date || '') + '</strong>'
                            + '<br>开 / 高：' + priceValue(row.open) + ' / ' + priceValue(row.high)
                            + '<br>低 / 收：' + priceValue(row.low) + ' / ' + priceValue(row.close)
                            + '<br>涨跌幅：' + pctHtml(change)
                            + '<br>成交量：' + escapeHtml(money(row.volume))
                            + '<br>成交额：<b>' + escapeHtml(money(row.amount)) + '</b>'
                            + (this.underlyingIvVisible.standard ? '<br>标准 IV：<span style="color:' + c('PURPLE_7') + '">' + escapeHtml(ivLabel(ivValues[index])) + '</span>' : '')
                            + (this.underlyingIvVisible.trading ? '<br>短期 IV：<span style="color:' + c('BLUE_7') + '">' + escapeHtml(ivLabel(shortIvValues[index])) + '</span>' : '')
                            + '<br>购总额：' + escapeHtml(money(turnover.tracked_call_turnover))
                            + '<br>沽总额：' + escapeHtml(money(turnover.tracked_put_turnover));
                    }.bind(this),
                },
                legend: {top: 3, data: ['日K', '成交额']},
                grid: [
                    {left: 62, right: 125, top: 38, height: '60%'},
                    {left: 62, right: 125, top: '76%', height: '15%'},
                ],
                xAxis: [
                    {type: 'category', data: dates, boundaryGap: true,
                     axisLine: {onZero: false}, axisLabel: {fontSize: 12}},
                    {type: 'category', gridIndex: 1, data: dates, boundaryGap: true,
                     axisLabel: {show: false}, axisTick: {show: false}},
                ],
                yAxis: [
                    {scale: true, splitArea: {show: true}},
                    {scale: true, gridIndex: 1, splitNumber: 2,
                     axisLabel: {formatter: function (value) {
                         return money(value);
                     }}},
                    {type: 'value', gridIndex: 0, position: 'right', scale: true,
                     show: this.underlyingIvVisible.standard || this.underlyingIvVisible.trading, splitLine: {show: false},
                     axisLabel: {formatter: ivLabel},
                     axisPointer: {label: {formatter: function (params) {
                         return ivLabel(params.value);
                     }}}},
                ],
                axisPointer: {link: [{xAxisIndex: [0, 1]}]},
                dataZoom: [
                    {type: 'inside', xAxisIndex: [0, 1], start: 0, end: 100,
                        zoomOnMouseWheel: true, moveOnMouseWheel: false,
                        moveOnMouseMove: true, preventDefaultMouseMove: true},
                    {type: 'slider', xAxisIndex: [0, 1], start: 0, end: 100,
                        height: 18, bottom: 3, brushSelect: false,
                        showDataShadow: false, borderColor: c('GREY_3'),
                        fillerColor: c('GREY_1')},
                ],
                series: [
                    {name: '日K', type: 'candlestick', data: candles,
                     itemStyle: {color: 'transparent', color0: c('GREEN_7'),
                                 borderColor: c('RED_8'), borderColor0: c('GREEN_7')},
                     markLine: {symbol: ['none', 'none'], silent: true,
                         lineStyle: {color: finite(last.close) < finite(last.open) ? c('GREEN_7') : c('RED_8'), type: 'dashed'},
                         label: {position: 'end', formatter: '收盘 ' + fixed(last.close)},
                         data: finite(last.close) == null ? [] : [{yAxis: finite(last.close)}]}},
                    {name: '成交额', type: 'bar', xAxisIndex: 1, yAxisIndex: 1,
                     data: rows.map(function (row, index) {
                         var close = finite(row.close);
                         var open = finite(row.open);
                         return {
                             value: amounts[index],
                             itemStyle: {color: close != null && open != null && close < open
                                 ? c('GREEN_7') : c('RED_8'), opacity: 0.58},
                         };
                     }), barMaxWidth: 13},
                    {name: '标准 IV', type: 'line', yAxisIndex: 2,
                     data: this.underlyingIvVisible.standard ? ivValues : [],
                     showSymbol: false, connectNulls: false,
                     itemStyle: {color: c('PURPLE_7')}, lineStyle: {width: 2},
                     endLabel: {show: this.underlyingIvVisible.standard, formatter: function (p) { return '标准 ' + ivLabel(p.value); }},
                     labelLayout: {moveOverlap: 'shiftY'}},
                    {name: '短期 IV', type: 'line', yAxisIndex: 2,
                     data: this.underlyingIvVisible.trading ? shortIvValues : [],
                     showSymbol: false, connectNulls: false,
                     itemStyle: {color: c('BLUE_7')}, lineStyle: {width: 2, type: 'dashed'},
                     endLabel: {show: this.underlyingIvVisible.trading, formatter: function (p) { return '短期 ' + ivLabel(p.value); }},
                     labelLayout: {moveOverlap: 'shiftY'}},
                ],
            }, true);
            this.dailyElement.style.height = this.dailyHeight + 'px';
        }

        _renderTurnover(rows) {
            if (!this.turnoverElement) return;
            if (!rows.length) {
                if (this.turnoverChart) { this.turnoverChart.dispose(); this.turnoverChart = null; }
                this.turnoverElement.innerHTML = '<div class="cn-futures-empty">暂无最近月期权日额</div>';
                return;
            }
            if (!this.turnoverChart) this.turnoverElement.innerHTML = '';
            this.turnoverChart = this._chart(this.turnoverElement, this.turnoverChart);
            this.turnoverChart.group = CHART_GROUP;
            var dailyDates = (this._dailyRows || []).map(function (row) { return row.trade_date; });
            var dates = dailyDates.length ? dailyDates : rows.map(function (row) { return row.trade_date; });
            var byDate = Object.create(null);
            rows.forEach(function (row) { byDate[row.trade_date] = row; });
            this._turnoverByDate = byDate;
            var alignedRows = dates.map(function (date) { return byDate[date] || {trade_date: date}; });
            this.turnoverChart.setOption({
                animation: false,
                tooltip: {trigger: 'axis', confine: true, transitionDuration: 0,
                    axisPointer: {type: 'cross', snap: true}, formatter: function (items) {
                        var index = items && items.length ? items[0].dataIndex : -1;
                        var row = index >= 0 ? alignedRows[index] : null;
                        if (!row) return '';
                        return '<strong>' + escapeHtml(row.trade_date || '') + '</strong>'
                            + '<br>购总额：<b>' + escapeHtml(money(row.tracked_call_turnover)) + '</b>'
                            + '<br>沽总额：<b>' + escapeHtml(money(row.tracked_put_turnover)) + '</b>';
                    }},
                axisPointer: {link: [{xAxisIndex: [0]}]},
                legend: {top: 5, data: ['购总额', '沽总额']},
                grid: {left: 62, right: 125, top: 44, bottom: 52},
                xAxis: {type: 'category', data: dates, min: 'dataMin', max: 'dataMax',
                    axisLabel: {fontSize: 12, hideOverlap: true}},
                yAxis: {type: 'value', axisLabel: {formatter: money},
                        splitLine: {lineStyle: {color: c('GREY_2')}}},
                dataZoom: [
                    {type: 'inside', xAxisIndex: [0], start: 0, end: 100,
                        zoomOnMouseWheel: true, moveOnMouseWheel: false,
                        moveOnMouseMove: true, preventDefaultMouseMove: true},
                    {type: 'slider', xAxisIndex: [0], start: 0, end: 100,
                        height: 18, bottom: 3, brushSelect: false,
                        showDataShadow: false, borderColor: c('GREY_3'),
                        fillerColor: c('GREY_1')},
                ],
                series: [
                    {name: '购总额', type: 'bar', stack: 'total',
                     data: alignedRows.map(function (row) { return finite(row.tracked_call_turnover); }),
                     itemStyle: {color: c('RED_8')}},
                    {name: '沽总额', type: 'bar', stack: 'total',
                     data: alignedRows.map(function (row) { return finite(row.tracked_put_turnover); }),
                     itemStyle: {color: c('GREEN_7')}},
                ],
            }, true);
            this.turnoverElement.style.height = this.turnoverHeight + 'px';
            if (window.echarts && typeof window.echarts.connect === 'function'
                    && this.dailyChart && this.turnoverChart) {
                window.echarts.connect(CHART_GROUP);
            }
        }

        _renderIv(rows) {
            if (!this.ivElement) return;
            if (!rows.length) {
                if (this.ivChart) { this.ivChart.dispose(); this.ivChart = null; }
                this.ivElement.innerHTML = '<div class="cn-futures-empty">暂无最近月 ATM IV 事实</div>';
                return;
            }
            if (!this.ivChart) this.ivElement.innerHTML = '';
            this.ivChart = this._chart(this.ivElement, this.ivChart);
            var dates = rows.map(function (row) { return row.trade_date; });
            var call = rows.map(function (row) { return this._ivValue(row, 'call_iv'); }, this);
            var put = rows.map(function (row) { return this._ivValue(row, 'put_iv'); }, this);
            var mid = rows.map(function (row) { return this._ivValue(row, 'iv_mid'); }, this);
            var ivr = rows.map(function (row) { return this._ivValue(row, 'ivr_1y'); }, this);
            var basisLabel = this._ivBasisLabel();
            this.ivChart.setOption({
                animation: false,
                tooltip: {
                    trigger: 'axis', confine: true, transitionDuration: 0,
                    formatter: function (params) {
                        params = Array.isArray(params) ? params : [params];
                        var index = params.length ? params[0].dataIndex : -1;
                        var row = index >= 0 ? rows[index] : null;
                        if (!row) return '';
                        return '<strong>' + escapeHtml(row.trade_date || '') + '</strong>'
                            + '<br>口径：' + escapeHtml(basisLabel)
                            + '<br>CALL IV：' + escapeHtml(ivLabel(call[index]))
                            + '<br>PUT IV：' + escapeHtml(ivLabel(put[index]))
                            + '<br>ATM IV 均值：' + escapeHtml(ivLabel(mid[index]))
                            + '<br>IVR（回补区间）：' + escapeHtml(ivLabel(ivr[index]));
                    },
                },
                legend: {top: 3, data: ['CALL IV', 'PUT IV', 'ATM IV 均值（估算）']},
                grid: {left: 62, right: 78, top: 38, bottom: 30},
                xAxis: {type: 'category', data: dates, boundaryGap: false,
                        axisLabel: {fontSize: 12}},
                yAxis: {type: 'value', scale: true,
                        axisLabel: {formatter: function (value) { return ivLabel(value); }}},
                dataZoom: [
                    {type: 'inside', start: 0, end: 100, zoomOnMouseWheel: true,
                     moveOnMouseWheel: false, moveOnMouseMove: true,
                     preventDefaultMouseMove: true},
                    {type: 'slider', start: 0, end: 100, height: 18, bottom: 3,
                     brushSelect: false, showDataShadow: false,
                     borderColor: c('GREY_3'), fillerColor: c('GREY_1')},
                ],
                series: [
                    {name: 'CALL IV', type: 'line', showSymbol: false, connectNulls: false,
                     data: call, itemStyle: {color: c('RED_8')}, lineStyle: {width: 2}},
                    {name: 'PUT IV', type: 'line', showSymbol: false, connectNulls: false,
                     data: put, itemStyle: {color: c('GREEN_7')}, lineStyle: {width: 2}},
                    {name: 'ATM IV 均值（估算）', type: 'line', showSymbol: false, connectNulls: false,
                     data: mid, itemStyle: {color: c('BLUE_7')}, lineStyle: {type: 'dashed'}},
                ],
            }, true);
            this.ivElement.style.height = this.ivHeight + 'px';
        }

        _renderOptionDaily(rows) {
            if (!this.optionDailyElement) return;
            if (!rows.length) {
                if (this.optionDailyChart) { this.optionDailyChart.dispose(); this.optionDailyChart = null; }
                this.optionDailyElement.innerHTML = '<div class="cn-futures-empty">暂无 ATM 期权日 K 事实</div>';
                return;
            }
            if (!this.optionDailyChart) this.optionDailyElement.innerHTML = '';
            this.optionDailyChart = this._chart(this.optionDailyElement, this.optionDailyChart);
            var dates = rows.map(function (row) { return row.trade_date; });
            var call = rows.map(function (row) {
                return [finite(row.call_open), finite(row.call_close),
                    finite(row.call_low), finite(row.call_high)];
            });
            var put = rows.map(function (row) {
                return [finite(row.put_open), finite(row.put_close),
                    finite(row.put_low), finite(row.put_high)];
            });
            var side = this.optionDailySide === 'PUT' ? put : call;
            var ivByDate = Object.create(null);
            (this._ivRows || []).forEach(function (row) {
                ivByDate[row.trade_date] = this._ivValue(row, 'iv_mid');
            }, this);
            var iv = dates.map(function (date) { return finite(ivByDate[date]); });
            this.optionDailyChart.setOption({
                animation: false,
                tooltip: {trigger: 'axis', confine: true, transitionDuration: 0,
                    axisPointer: {type: 'cross', snap: true}, formatter: function (items) {
                        items = Array.isArray(items) ? items : [items];
                        var index = items.length ? items[0].dataIndex : -1;
                        var row = index >= 0 ? rows[index] : null;
                        if (!row) return '';
                        var close = this.optionDailySide === 'PUT' ? row.put_close : row.call_close;
                        var previous = this.optionDailySide === 'PUT' ? row.put_previous_close : row.call_previous_close;
                        var high = this.optionDailySide === 'PUT' ? row.put_high : row.call_high;
                        var low = this.optionDailySide === 'PUT' ? row.put_low : row.call_low;
                        var volume = this.optionDailySide === 'PUT' ? row.put_volume : row.call_volume;
                        var change = function (value) {
                            return finite(value) == null || finite(previous) == null || !previous
                                ? '—' : pct((finite(value) / finite(previous)) - 1);
                        };
                        return '<strong>' + escapeHtml(row.trade_date || '') + '</strong>'
                            + '<br>行权价：' + escapeHtml(fixed(row.strike_price))
                            + '<br>合约：' + escapeHtml(this.optionDailySide === 'PUT'
                                ? (row.put_symbol || '—') : (row.call_symbol || '—'))
                            + '<br>' + (this.optionDailySide === 'PUT' ? 'PUT' : 'CALL')
                            + ' 开盘：' + escapeHtml(fixed(this.optionDailySide === 'PUT' ? row.put_open : row.call_open))
                            + '<br>收盘：' + escapeHtml(fixed(close)) + '（涨跌 ' + escapeHtml(change(close)) + '）'
                            + '<br>最高：' + escapeHtml(fixed(high)) + '（' + escapeHtml(change(high)) + '）'
                            + '<br>最低：' + escapeHtml(fixed(low)) + '（' + escapeHtml(change(low)) + '）'
                            + '<br>成交量：' + escapeHtml(money(volume))
                            + '<br>平值隐波：' + escapeHtml(ivLabel(ivByDate[row.trade_date]));
                    }.bind(this)},
                legend: {top: 3, data: [this.optionDailySide === 'PUT' ? 'ATM PUT 日K' : 'ATM CALL 日K'].concat(this.showAtmIv ? ['平值隐波'] : [])},
                grid: {left: 62, right: 78, top: 38, bottom: 30},
                xAxis: {type: 'category', data: dates, boundaryGap: true,
                    axisLabel: {fontSize: 12}},
                yAxis: [{type: 'value', scale: true,
                    axisLabel: {formatter: fixed}},
                    {type: 'value', scale: true, position: 'right',
                     axisLabel: {formatter: ivLabel}}],
                dataZoom: [
                    {type: 'inside', start: 0, end: 100, zoomOnMouseWheel: true,
                     moveOnMouseWheel: false, moveOnMouseMove: true,
                     preventDefaultMouseMove: true},
                    {type: 'slider', start: 0, end: 100, height: 18, bottom: 3,
                     brushSelect: false, showDataShadow: false,
                     borderColor: c('GREY_3'), fillerColor: c('GREY_1')},
                ],
                series: [
                    {name: this.optionDailySide === 'PUT' ? 'ATM PUT 日K' : 'ATM CALL 日K', type: 'candlestick', data: side,
                     itemStyle: {color: 'transparent', color0: c('GREEN_7'),
                                 borderColor: c('RED_8'), borderColor0: c('GREEN_7')},
                     markPoint: {symbol: 'circle', symbolSize: 5, data: [{coord: [dates.length - 1, side[side.length - 1] && side[side.length - 1][1]]}],
                         label: {show: true, formatter: function () {
                             var last = side[side.length - 1];
                             return '收盘 ' + fixed(last && last[1]);
                         }, color: c('RED_8'), position: 'right'}}},
                    {name: '平值隐波', type: 'line', yAxisIndex: 1, show: this.showAtmIv, data: iv,
                     showSymbol: false, connectNulls: false,
                     itemStyle: {color: c('PURPLE_7')}, lineStyle: {width: 2},
                     markPoint: {symbol: 'circle', symbolSize: 7, data: [{coord: [dates.length - 1, iv[iv.length - 1]]}],
                         label: {show: true, formatter: function () {
                             return 'IV ' + ivLabel(iv[iv.length - 1]);
                         }, color: c('PURPLE_7'), position: 'right'}}},
                ],
            }, true);
            this.optionDailyElement.style.height = this.optionDailyHeight + 'px';
        }

        resize() {
            if (this.dailyChart && !this.dailyChart.isDisposed()) this.dailyChart.resize();
            if (this.turnoverChart && !this.turnoverChart.isDisposed()) this.turnoverChart.resize();
            if (this.ivChart && !this.ivChart.isDisposed()) this.ivChart.resize();
            if (this.optionDailyChart && !this.optionDailyChart.isDisposed()) this.optionDailyChart.resize();
        }

        destroy() {
            window.removeEventListener('resize', this._resize);
            if (this._underlyingControls) this._underlyingControls.remove();
            if (this.dailyChart) this.dailyChart.dispose();
            if (this.turnoverChart) this.turnoverChart.dispose();
            if (this.ivChart) this.ivChart.dispose();
            if (this.optionDailyChart) this.optionDailyChart.dispose();
            if (this._settings && this._settings.destroy) this._settings.destroy();
            this.dailyChart = null;
            this.turnoverChart = null;
            this.ivChart = null;
            this.optionDailyChart = null;
        }
    }

    return {Controller: Controller};
})();
