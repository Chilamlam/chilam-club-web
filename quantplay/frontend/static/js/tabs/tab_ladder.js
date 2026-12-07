/** 涨停梯队 Tab：结构化 JSON 控制器；矩阵渲染见 ladder/ladder_renderer.js。 */
class LadderTab extends BaseTab {
    constructor() {
        super('Ladder', {refreshInterval: 10000, apiUrl: '/api/ladder_data', marketHours: 'cn'});
        this.storageKey = 'ladder-tab-sub';
        const stored = localStorage.getItem(this.storageKey);
        this.currentSub = stored === 'prev' ? 'prev' : 'today';
        this._payloadByUrl = new Map();
        this._requestSeq = 0;
    }

    buildApiUrl() {
        const params = new URLSearchParams({
            trade_date: this.getTradeDateParam(),
            sub_tab: this.currentSub,
        });
        return `${this.apiUrl}?${params.toString()}`;
    }

    async fetchData() {
        const url = this.buildApiUrl();
        const requestSeq = ++this._requestSeq;
        const started = performance.now();
        const cached = this._payloadByUrl.get(url);
        const response = await QP.fetchJson(url, {
            metrics: true,
            etag: !!cached,
        });
        if (requestSeq !== this._requestSeq) return {stale: true};

        const notModified = response === QP.NOT_MODIFIED;
        const payload = notModified ? cached : response;
        if (!payload) throw new Error('ETag 返回 304，但本 URL 没有可复用梯队数据');
        if (!notModified) this._payloadByUrl.set(url, payload);
        return {
            payload,
            url,
            apiMs: Math.round(performance.now() - started),
            notModified,
        };
    }

    handleParamsChange() {
        this.load(false);
    }

    render(result) {
        if (!result || result.stale) return;
        const container = document.getElementById('ladder-table-container');
        if (!container) return;
        const payload = result.payload || result;
        LadderRenderer.render(container, payload, {
            apiMs: result.apiMs,
            url: result.url,
            notModified: result.notModified,
        });
        this._initSubTabs();
        this._syncSubTabState();
    }

    _syncSubTabState() {
        document.querySelectorAll('#ladder-tab-bar [data-ladder]').forEach((button) => {
            const selected = button.dataset.ladder === this.currentSub;
            button.classList.toggle('active', selected);
            button.classList.remove('on');
            button.setAttribute('aria-selected',
                selected ? 'true' : 'false');
            button.setAttribute('tabindex', selected ? '0' : '-1');
        });
        const panel = document.getElementById('ladder-content-area');
        if (panel) {
            panel.hidden = false;
            panel.setAttribute('aria-hidden', 'false');
            panel.setAttribute('aria-labelledby', this.currentSub === 'prev'
                ? 'ladder-tab-prev' : 'ladder-tab-today');
        }
    }

    _initSubTabs() {
        if (this._subTabsInitialized) return;
        const bar = document.getElementById('ladder-tab-bar');
        if (!bar) return;
        bar.addEventListener('click', (event) => {
            const button = event.target.closest('[data-ladder]');
            if (!button) return;
            const sub = button.dataset.ladder;
            if (!['today', 'prev'].includes(sub) || sub === this.currentSub) return;
            this.currentSub = sub;
            localStorage.setItem(this.storageKey, sub);
            this._syncSubTabState();
            this._loadSubData();
        });
        this._subTabsInitialized = true;
        this._syncSubTabState();
    }

    async _loadSubData() {
        const container = document.getElementById('ladder-table-container');
        if (container) LadderRenderer.renderState(container, 'loading');
        try {
            const result = await this.fetchData();
            this.render(result);
        } catch (error) {
            if (error && error.guestLimited) return;
            if (container) LadderRenderer.renderState(container, 'error');
        }
    }
}

if (typeof window !== 'undefined') window.LadderTab = LadderTab;
