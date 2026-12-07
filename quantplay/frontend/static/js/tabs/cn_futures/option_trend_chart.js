/** 国内期货热门期权：T 形盘选中合约的日内走势与模型 Greeks。 */
window.CnFuturesOptionTrendChart = (function () {
    'use strict';

    var HEIGHT_KEY = 'cn-futures-option-contract-chart-height-v1';
    var WIDTH_KEY = 'cn-futures-option-contract-chart-width-v1';
    var DEFAULT_HEIGHT = 690;
    var DEFAULT_WIDTH = 1180;

    function loadNumber(key, fallback, minimum, maximum) {
        var value = fallback;
        try {
            var stored = window.localStorage.getItem(key);
            if (stored != null && stored !== '' && isFinite(Number(stored))) value = Number(stored);
        } catch (_) { /* 存储不可用时使用本次默认值 */ }
        return Math.max(minimum, Math.min(maximum, value));
    }

    function saveNumber(key, value) {
        try { window.localStorage.setItem(key, String(value)); } catch (_) { /* noop */ }
    }

    class Controller {
        constructor(options) {
            options = options || {};
            this.section = options.section;
            this.element = options.element;
            this.atmElement = options.atmElement;
            this.onAtmResize = options.onAtmResize;
            this.atmHeight = loadNumber('cn-futures-option-atm-daily-height-v1', 300, 220, 620);
            this.settingsRoot = options.settingsRoot;
            this.statusElement = options.statusElement;
            this.titleElement = options.titleElement;
            this.height = loadNumber(HEIGHT_KEY, DEFAULT_HEIGHT, 560, 1100);
            this.width = loadNumber(WIDTH_KEY, DEFAULT_WIDTH, 760, 1800);
            this.chart = null;
            this.payload = null;
            this.productKey = null;
            this.contractCode = null;
            this.label = null;
            this.tradeDate = null;
            this.snapshotTime = null;
            this.requestId = 0;
            this._onResize = this.resize.bind(this);
            window.addEventListener('resize', this._onResize);
            this._applySize();
            this._settings = this._createSettings();
        }

        _applySize() {
            if (this.section) this.section.style.width = this.width + 'px';
            if (this.element) this.element.style.height = this.height + 'px';
            if (this.atmElement) {
                this.atmElement.style.height = this.atmHeight + 'px';
                this.atmElement.parentElement.style.width = this.width + 'px';
            }
            if (this.onAtmResize) this.onAtmResize();
        }

        _createSettings() {
            var self = this;
            if (!window.DragonTrendSettings || !this.settingsRoot) return null;
            return window.DragonTrendSettings.create({
                root: this.settingsRoot,
                idPrefix: 'cn-futures-contract-trend',
                title: '右侧走势图设置',
                triggerLabel: '设置右侧走势图',
                showNameSlot: false,
                separateSizeFields: true,
                heightGroups: [
                    {key: 'contract', inputId: 'cn-futures-contract-chart-height',
                        label: '日内图高度', value: this.height, min: 560, max: 1100, step: 20},
                    {key: 'atm', inputId: 'cn-futures-option-atm-daily-height',
                        label: 'ATM 日 K 高度', value: this.atmHeight, min: 220, max: 620, step: 20},
                ],
                widthInputId: 'cn-futures-contract-chart-width',
                width: this.width, defaultWidth: DEFAULT_WIDTH,
                minWidth: 760, maxWidth: 1800, widthStep: 50, widthLabel: '共用宽度',
                onHeightChange: function (height, key) {
                    if (key === 'atm') {
                        saveNumber('cn-futures-option-atm-daily-height-v1', height);
                        self.atmHeight = height;
                        self._applySize();
                        return;
                    }
                    self.height = height;
                    saveNumber(HEIGHT_KEY, height);
                    self._applySize();
                    self._renderChart();
                },
                onWidthChange: function (width) {
                    self.width = width;
                    saveNumber(WIDTH_KEY, width);
                    self._applySize();
                    self.resize();
                },
            });
        }

        _url() {
            var params = new URLSearchParams({
                product_key: this.productKey,
                contract_code: this.contractCode,
                trade_date: this.tradeDate || '',
            });
            if (this.snapshotTime) params.set(
                'cn_futures_snapshot_time', this.snapshotTime);
            return '/api/cn_futures/hot_options/option_intraday?' + params.toString();
        }

        async show(productKey, contractCode, label, tradeDate, snapshotTime) {
            if (!productKey || !contractCode) return;
            var changed = String(productKey) !== this.productKey
                || String(contractCode) !== this.contractCode
                || String(snapshotTime || '') !== String(this.snapshotTime || '');
            this.productKey = String(productKey);
            this.contractCode = String(contractCode);
            this.label = label || this.contractCode;
            this.tradeDate = tradeDate || null;
            this.snapshotTime = snapshotTime || null;
            this.requestId += 1;
            var requestId = this.requestId;
            if (this.section) this.section.hidden = false;
            if (changed) {
                this.payload = null;
                if (this.chart) {
                    this.chart.dispose();
                    this.chart = null;
                }
                if (this.element) {
                    this.element.innerHTML = '<div class="us-market-empty">日内数据读取中…</div>';
                }
            }
            if (this.titleElement) this.titleElement.textContent = this.label + ' · 日内走势';
            if (this.statusElement) this.statusElement.textContent = this.label + ' · 读取中…';
            try {
                var payload = await window.QP.fetchJson(this._url(), {
                    metrics: false, cache: 'no-store',
                });
                if (requestId !== this.requestId) return;
                this.payload = payload || null;
                this._renderChart();
                var bars = payload && payload.intraday && payload.intraday.bars || [];
                var meta = payload && payload._meta || {};
                var greekText = meta.greeks_is_model
                    ? ' · IV/Delta/Gamma 为 Black-76 模型重建' : '';
                var interval = Number(meta.bar_interval_minutes) || 5;
                if (this.statusElement) this.statusElement.textContent = this.label + ' · '
                    + (bars.length ? bars.length + ' 个 ' + interval + ' 分钟点' : '暂无分钟数据')
                    + greekText;
            } catch (_) {
                if (requestId === this.requestId && this.statusElement) {
                    this.statusElement.textContent = this.label + ' · 日内数据读取失败';
                }
            }
        }

        _renderChart() {
            if (!this.element) return;
            var bars = this.payload && this.payload.intraday && this.payload.intraday.bars || [];
            if (!bars.length || !window.echarts || !window.UsMarketOptionTrendChart) {
                if (this.chart) {
                    this.chart.dispose();
                    this.chart = null;
                }
                this.element.innerHTML = '<div class="us-market-empty">当天尚无该合约分时快照</div>';
                return;
            }
            this.element.innerHTML = '';
            if (!this.chart) this.chart = window.echarts.init(this.element);
            this.chart.setOption(window.UsMarketOptionTrendChart.buildIntradayOption(
                this.payload, this.height), true);
        }

        clear(options) {
            this.requestId += 1;
            this.productKey = null;
            this.contractCode = null;
            this.label = null;
            this.tradeDate = null;
            this.snapshotTime = null;
            this.payload = null;
            if (this.chart) {
                this.chart.dispose();
                this.chart = null;
            }
            if (this.section && !(options && options.preserveLayout)) this.section.hidden = true;
            if (this.element) {
                this.element.innerHTML = '<div class="us-market-empty">点击 T 形表中的期权档位查看日内走势</div>';
            }
            if (this.statusElement) this.statusElement.textContent = '点击 T 形表中的期权档位';
        }

        resize() {
            if (this.chart && !this.chart.isDisposed()) this.chart.resize();
        }

        destroy() {
            this.requestId += 1;
            window.removeEventListener('resize', this._onResize);
            if (this._settings && this._settings.destroy) this._settings.destroy();
            if (this.chart) this.chart.dispose();
            this.chart = null;
            this.payload = null;
            if (this.section) this.section.hidden = true;
        }
    }

    return {Controller: Controller};
})();
