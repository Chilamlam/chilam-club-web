/** 独立加载已发布 T 形盘与多日图，版本未变时不重绘。 */
window.CnFuturesDetailLoader = class {
    constructor(tab) {
        this.tab = tab;
        this.generation = 0;
        this.urls = {};
        this.controllers = {};
        this.pending = {};
        this.identity = null;
        this.deferredSeries = null;
    }

    cancel() {
        this.generation += 1;
        this.deferredSeries = null;
        this.urls = {};
        Object.values(this.controllers).forEach(controller => controller.abort());
        this.controllers = {};
        this.pending = {};
    }

    load(productKey) {
        const tab = this.tab;
        const identity = tab.tradeDate + ':' + productKey;
        if (this.identity !== identity) {
            this.cancel();
            this.urls = {};
            this.identity = identity;
            tab._detailPayload = null;
            if (tab._contractTrend) tab._contractTrend.clear({preserveLayout: true});
            ['cn-futures-option-t-board-host', 'cn-futures-underlying-trend-section'].forEach(id => {
                const element = document.getElementById(id);
                if (element) {
                    // 换品种时保留占位，避免整页变短导致浏览器夹紧滚动位置。
                    if (!element.hidden && id === 'cn-futures-option-t-board-host') element.style.minHeight = Math.max(
                        element.getBoundingClientRect().height, parseFloat(element.style.minHeight) || 0) + 'px';
                    if (id === 'cn-futures-underlying-trend-section') element.classList.add('is-loading');
                    else element.style.visibility = 'hidden';
                    element.setAttribute('aria-busy', 'true');
                }
            });
            const pane = document.getElementById('cn-futures-option-detail-pane');
            if (pane) pane.hidden = false;
            const status = document.getElementById('cn-futures-option-detail-meta');
            if (status) status.textContent = productKey + ' · 详情加载中…';
        }
        const generation = this.generation;
        const params = new URLSearchParams({product_key: productKey});
        if (tab.tradeDate !== '实时') params.set('trade_date', tab.tradeDate);
        const tasks = [this._fetch('snapshot', params.toString(), generation, payload => {
            tab._detailPayload = payload;
            tab._replayContext = null;
            tab._renderDetail(payload);
            const board = document.getElementById('cn-futures-option-t-board-host');
            if (board) {
                board.hidden = false;
                board.style.visibility = '';
                board.removeAttribute('aria-busy');
            }
            const pane = document.getElementById('cn-futures-option-detail-pane');
            if (pane) pane.hidden = false;
            // 回放轴不阻塞 T 形盘；快照没有变化则不会重载轴。
            tab._replay.load(productKey, payload._meta && payload._meta.trade_date,
                {realtime: tab.tradeDate === '实时'});
        })];
        const seriesParams = new URLSearchParams(params);
        seriesParams.set('daily_days', String(tab._charts.period || 90));
        const fetchSeries = () => this._fetch('series', seriesParams.toString(), generation, payload => {
            if (generation !== this.generation) return;
            tab._charts.render(payload);
            const status = document.getElementById('cn-futures-option-trend-status');
            if (status) status.textContent = (payload.product_name || productKey)
                + ' · ' + (payload._meta && payload._meta.trade_date || tab.tradeDate)
                + ' · 最近 ' + (tab._charts.period || 90) + ' 日';
            const section = document.getElementById('cn-futures-underlying-trend-section');
            if (section) {
                section.hidden = false;
                section.style.visibility = '';
                section.classList.remove('is-loading');
                section.removeAttribute('aria-busy');
            }
            tab._charts.resize();
        });
        tab._charts.onExpand = () => {
            if (this.deferredSeries) {
                const pending = this.deferredSeries;
                this.deferredSeries = null;
                pending();
            }
        };
        if (tab._charts.hasVisibleChart()) {
            this.deferredSeries = null;
            tasks.push(fetchSeries());
        } else {
            this.deferredSeries = fetchSeries;
        }
        return Promise.all(tasks);
    }

    _fetch(kind, query, generation, render) {
        const url = '/api/cn_futures/hot_options/' + kind + '?' + query;
        if (this.pending[kind] && this.pending[kind].url === url) return this.pending[kind].promise;
        if (this.controllers[kind]) this.controllers[kind].abort();
        const controller = new AbortController();
        this.controllers[kind] = controller;
        const request = {url};
        this.pending[kind] = request;
        request.promise = this._run(kind, request, controller, generation, render);
        return request.promise;
    }

    async _run(kind, request, controller, generation, render) {
        const status = document.getElementById(kind === 'snapshot'
            ? 'cn-futures-option-detail-meta' : 'cn-futures-option-trend-status');
        try {
            const payload = await QP.fetchJson(request.url, {metrics: true,
                etag: this.urls[kind] === request.url, signal: controller.signal});
            if (generation !== this.generation || this.pending[kind] !== request) return;
            if (QP.NOT_MODIFIED && payload === QP.NOT_MODIFIED) return;
            render(payload);
            this.urls[kind] = request.url;
            if (status && payload._meta && payload._meta.publication_state === 'stale') {
                status.textContent += ' · 显示上次完整数据，新数据正在生成';
            }
        } catch (error) {
            if (generation !== this.generation || this.pending[kind] !== request || error.name === 'AbortError') return;
            delete this.urls[kind];
            if (status) status.textContent = kind === 'snapshot'
                ? '期权快照正在准备或读取失败，请刷新重试' : '历史图表正在准备或读取失败，请刷新重试';
        } finally {
            if (this.pending[kind] === request) delete this.pending[kind];
        }
    }
};
