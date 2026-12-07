/**
 * Tab基类 - 封装公共的tab逻辑
 * 提供刷新管理、加载状态、错误处理等公共功能
 */

/**
 * BaseTab基类
 * 所有tab都应该继承此类
 */
class BaseTab {
    /**
     * 构造函数
     * @param {string} tabName - Tab名称（对应data-tab属性值）
     * @param {object} config - 配置选项
     *   - {number|null} refreshInterval - 自动刷新间隔（毫秒），null表示不自动刷新
     *   - {string} apiUrl - API接口地址（可选，子类可覆盖fetchData方法）
     *   - {string} marketHours - 'cn'：按 A股交易时段刷新，休市时（09:15 前、11:31–12:59、15:05 后、周末）
     *       周期拉长到至少 60 秒（QPRefreshPolicy.cnIdleInterval）；不写则全天按原周期（美股、期货等交易时间不同的页面）
     */
    constructor(tabName, config = {}) {
        this.tabName = tabName;
        this.refreshInterval = config.refreshInterval || null;
        this.apiUrl = config.apiUrl || null;
        this.marketHours = config.marketHours || null;

        // 内部状态
        this.timer = null;
        // S1：同一 Tab 的手动刷新、定时刷新和回前台补刷共用一条在途 load。
        // 子类仍可并行请求互不依赖的接口，但不会重复执行整个 Tab 的取数/渲染。
        this._loadPromise = null;
        this._onVisibilityChange = null;  // R6-P4：visibilitychange 监听句柄（与 timer 同生命周期，绑在 start、解在 stop）
        // S3 规则 2：上次成功取数 {at: 开始时刻(市场时钟), identity: loadIdentity()}；失败 / 被丢弃时清空
        this._lastLoadOk = null;
        this._lifecycleActive = false;   // startAutoRefresh 与 stopAutoRefresh 之间 = 本 Tab 正在前台
        // 切回时一律立即重取（不走规则 2）的页面置 true：离开时拆掉、只有 load 才重建内容的页面用
        this.reloadOnReturn = false;

        // DOM元素ID
        this.loadingId = `loading-${tabName}`;
        this.contentId = `content-container-${tabName}`;
    }

    /**
     * 生成当前Tab的图表实例key，避免手写命名空间前缀
     * @param {string} localChartKey - 图表局部key
     * @returns {string}
     */
    getChartKey(localChartKey) {
        return `${this.tabName}::${localChartKey}`;
    }

    /**
     * 获取数据（抽象方法，子类必须实现）
     * @returns {Promise<object>} - 返回数据对象
     */
    async fetchData() {
        throw new Error('fetchData方法必须在子类中实现');
    }

    /**
     * 渲染数据（抽象方法，子类必须实现）
     * @param {object} data - 数据对象
     */
    render(data) {
        throw new Error('render方法必须在子类中实现');
    }

    _render_data_to_element(data_html, element_id, loading_hint_name) {
        /**
         一个便利方法
         */
        const container = document.getElementById(element_id)
        if (container) {
            if (data_html) {
                container.innerHTML = data_html;
            } else {
                container.innerHTML = `<div style="padding: 20px; text-align: center; color: #666;">${loading_hint_name}数据加载中...</div>`;
            }
        }
    }

    /* —— 图表渲染 5 方法：真相源在 utils/tab_chart_renderer.js（R1.5-P4 消重为薄委托，
       该文件必须先于本文件加载）。方法名/签名保持不变，子类与调用点零改动。—— */

    /** 从 ECharts 数据中提取标题 */
    _extractChartTitle(echartsData) {
        return TabChartRenderer.extractChartTitle(echartsData);
    }

    /**
     * 确保图表容器存在，并返回真实图表DOM
     * @param {HTMLElement} container - 外层容器
     * @param {string} chartId - 图表元素ID
     * @param {string} chartName - 图表友好名称（从 ECharts title 取）
     * @returns {HTMLElement|null}
     */
    ensureChartContainer(container, chartId, chartName = '') {
        return TabChartRenderer.ensureChartContainer(container, chartId, chartName);
    }

    /** 为图表容器添加折叠/展开开关 */
    _initChartToggle(container, chartId, chartName = '') {
        return TabChartRenderer.initChartToggle(container, chartId, chartName);
    }

    /**
     * 渲染Bar图表（通用）
     * @param {string} chartId - 图表元素ID
     * @param {HTMLElement} container - 外层容器
     * @param {string|object} echartsData - ECharts配置
     * @param {string|null} chartKey - 图表实例key（可选）
     */
    renderBarChart(chartId, container, echartsData, chartKey = null) {
        return TabChartRenderer.renderBarChart(chartId, container, echartsData, chartKey);
    }

    /**
     * 渲染带统一formatter和容错逻辑的图表
     * @param {HTMLElement} container - 外层容器
     * @param {string|object} echartsData - ECharts配置
     * @param {object} config - 渲染配置
     */
    renderFormattedBarChart(container, echartsData, config = {}) {
        return TabChartRenderer.renderFormattedBarChart(container, echartsData, config);
    }

    /**
     * 显示加载状态
     */
    showLoading() {
        const loadingEl = document.getElementById(this.loadingId);
        const contentEl = document.getElementById(this.contentId);

        if (loadingEl) {
            loadingEl.style.display = 'block';
        }
        if (contentEl) {
            contentEl.style.display = 'none';
        }
    }

    /**
     * 隐藏加载状态
     */
    hideLoading() {
        const loadingEl = document.getElementById(this.loadingId);
        const contentEl = document.getElementById(this.contentId);

        if (loadingEl) {
            loadingEl.style.display = 'none';
        }
        if (contentEl) {
            contentEl.style.display = 'block';
        }
    }

    /**
     * 显示错误信息
     * @param {Error|string} error - 错误对象或错误消息
     */
    showError(error) {
        const contentEl = document.getElementById(this.contentId);
        if (!contentEl) return;

        if (error && error.temporarilyUnavailable) {
            // 隐藏旧画面而不销毁组件；恢复后还原原有 hidden 状态，避免串改折叠偏好。
            if (this._morningPauseView && this._morningPauseView.notice.parentNode !== contentEl) {
                this._clearMorningPause();
            }
            if (!this._morningPauseView) {
                const children = Array.from(contentEl.children).map(element => ({element,
                    hidden: element.hidden, display: element.style.getPropertyValue('display'),
                    priority: element.style.getPropertyPriority('display')}));
                children.forEach(item => {
                    item.element.hidden = true;
                    item.element.style.setProperty('display', 'none', 'important');
                });
                const notice = document.createElement('p');
                notice.setAttribute('role', 'status');
                contentEl.prepend(notice);
                this._morningPauseView = {children, notice};
            }
            this._morningPauseView.notice.textContent = error.message;
            if (window.AvailabilityNotice) window.AvailabilityNotice.show(
                this._morningPauseView.notice, error.message, false);
            this.hideLoading();
            return;
        }

        const errorMessage = error instanceof Error ? error.message : error;

        // 只有在内容为空时才显示错误信息，否则保持上一次的内容
        if (!contentEl.innerHTML || contentEl.innerHTML.trim() === '') {
            contentEl.innerHTML = `<div style="padding: 20px; text-align: center; color: #dc3545;">数据获取失败: ${errorMessage}</div>`;
        }

        this.hideLoading();
    }

    _clearMorningPause() {
        if (!this._morningPauseView) return;
        this._morningPauseView.children.forEach(item => {
            item.element.hidden = item.hidden;
            if (item.display) item.element.style.setProperty('display', item.display, item.priority);
            else item.element.style.removeProperty('display');
        });
        this._morningPauseView.notice.remove();
        this._morningPauseView = null;
    }

    /**
     * 检查内容是否已存在（用于判断是否需要显示loading）
     * @returns {boolean} - 内容是否存在
     */
    hasContent() {
        const contentEl = document.getElementById(this.contentId);
        return contentEl && contentEl.innerHTML && contentEl.innerHTML.trim() !== '';
    }

    /**
     * 加载数据并渲染
     * @param {boolean} showLoadingState - 是否显示加载状态（默认：仅在首次加载时显示）
     * @returns {Promise<boolean>} - 是否加载成功
     */
    async _loadOnce(showLoadingState = null) {
        try {
            // 如果未指定showLoadingState，则根据内容是否存在自动判断
            // 只有在首次加载（内容为空）时才显示loading，避免刷新时闪烁
            if (showLoadingState === null) {
                showLoadingState = !this.hasContent();
            }

            if (showLoadingState) {
                this.showLoading();
            }

            // 获取数据。顶栏「数据 / 耗时」由取数层 QPPagePerf 按当前页这一轮请求统一统计，
            // 这里不再按 fetchData 估算（很多页面的数据由各面板自己取，fetchData 只拉目录）。
            const data = await this.fetchData();

            // TODO: API延迟和最终延迟暂未加上实际功能，先隐藏，后续实现后再放开
            // // 端到端「最终延迟」：单独 fetch server_time 算 now−server_time（fire-and-forget，失败静默降级）
            // if (typeof updateEndToEndLatency === 'function') {
            //     updateEndToEndLatency();
            // }

            // 渲染数据
            this._clearMorningPause();
            this.render(data);

            // 更新最后更新时间（如果存在全局函数）
            if (typeof updateLastUpdateTime === 'function') {
                updateLastUpdateTime();
            }

            // 显示成功状态（如果存在全局函数）
            if (typeof showRefreshStatus === 'function') {
                showRefreshStatus('success', '刷新成功');
            }

            // 确保loading被隐藏（无论是否显示了loading）
            // 因为首次加载后，loading应该被隐藏
            this.hideLoading();
            return true;

        } catch (error) {
            if (error && error.temporarilyUnavailable) {
                this.showError(error);
                return false;
            }
            // 登录系统 V1：游客受限已弹 toast，不在容器报错、不报"刷新失败"；
            // S3：页面切走时排队中的请求被取数层丢弃（qpDropped），同样静默——切回来会立即重取
            if (error && (error.guestLimited || error.qpDropped)) {
                this.hideLoading();
                return false;
            }
            console.error(`Tab ${this.tabName} 加载失败:`, error);
            this.showError(error);

            // 显示失败状态（如果存在全局函数）
            if (typeof showRefreshStatus === 'function') {
                showRefreshStatus('error', '刷新失败');
            }

            // 只有在显示了loading的情况下才隐藏它
            const loadingEl = document.getElementById(this.loadingId);
            if (loadingEl && loadingEl.style.display !== 'none') {
                this.hideLoading();
            }

            return false;
        }
    }

    /**
     * 加载数据并渲染；同一时刻只保留一个完整 load。
     * 后续调用复用现有 Promise，避免 interval 与 visibilitychange 重叠。
     */
    load(showLoadingState = null) {
        if (this._loadPromise) return this._loadPromise;
        const startedAt = this._clockNow();
        const identity = this.loadIdentity();
        // S3 规则 2：定时器按「这次取数时刻 + 周期」重新排（手动刷新、切日期、切回立即取都会对齐）
        if (this._refreshArmed) this._scheduleRefresh(this.refreshPeriod());
        const request = this._loadOnce(showLoadingState);
        this._loadPromise = request;
        request.then((ok) => {
            if (this._loadPromise === request) this._loadPromise = null;
            // 只记前台完成的成功取数：后台期间完成的 load 可能被页面的「可见才画」守卫跳过渲染
            this._lastLoadOk = ok === true && this._lifecycleActive ? {at: startedAt, identity} : null;
        }, () => {
            if (this._loadPromise === request) this._loadPromise = null;
            this._lastLoadOk = null;
        });
        return request;
    }

    _clockNow() {
        const policy = typeof window !== 'undefined' ? window.QPRefreshPolicy : null;
        return policy ? policy.now() : Date.now();
    }

    /**
     * 「同一份数据」的身份：交易日 + 回放时点。身份变了切回来必须立即取（S3 规则 2 的例外）。
     * 页面还有别的会改变数据的参数（图表级别、展示天数等）时子类覆盖、把它们加进来。
     */
    loadIdentity() {
        const replay = typeof window !== 'undefined' && window.QP && typeof window.QP.replaySignature === 'function'
            ? window.QP.replaySignature() : 'off';
        return JSON.stringify([this.getTradeDateParam(), replay]);
    }

    /**
     * S3 规则 2：切走又切回（切大 Tab、浏览器标签页回前台）时能否不立即取、直接显示已有内容。
     * 可以 = 上次取数成功、交易日与回放时点没变、离开期间这一页没有排队请求被丢弃、
     * 距上次取数不到门槛 min(刷新周期, 30 秒)。第一次打开、上次失败一律立即取。
     */
    canReuseOnReturn() {
        const record = this.lastFreshLoad();
        if (!record || this.reloadOnReturn || record.identity !== this.loadIdentity()) return false;
        const queue = typeof window !== 'undefined' ? window.QPFetchQueue : null;
        if (queue && queue.wasDroppedSince(this.tabName, record.at)) return false;
        const interval = this.refreshPeriod();
        const threshold = Math.min(interval > 0 ? interval : BaseTab.RETURN_THRESHOLD_CAP_MS,
            BaseTab.RETURN_THRESHOLD_CAP_MS);
        return this._clockNow() - record.at < threshold;
    }

    /**
     * 「上次成功取数」记录 {at: 市场时钟, identity}，切回判断与定时对齐都读它。默认就是本 Tab 自己 load 的记录；
     * 数据另有来源在后台保持新鲜的页面覆盖它（A股盯盘：语音开着时当天数据仓在后台同步，见 timeline_live_host.js）。
     */
    lastFreshLoad() {
        return this._lastLoadOk;
    }

    /** 下一轮定时刷新距现在多久：按上次成功取数时刻 + 周期对齐，没有记录时等一个整周期。 */
    _alignedRefreshDelay(interval) {
        const record = this.lastFreshLoad();
        if (!record) return interval;
        return Math.min(interval, Math.max(0, record.at + interval - this._clockNow()));
    }

    /**
     * 切回时按规则 2 不立即取：保留已有内容，定时器按「上次取数时刻 + 周期」接着走。
     * 离开时拆掉了部分内容的页面覆盖 onResumeWithoutLoad 把它恢复（不应整页重取）。
     * reason：'tab' = 切大 Tab 切回来（会先经过 stopAutoRefresh）；'visible' = 浏览器标签页回前台。
     */
    resumeWithoutLoad(reason = 'tab') {
        const interval = this.refreshPeriod();
        if (this._refreshArmed && interval > 0) this._scheduleRefresh(this._alignedRefreshDelay(interval));
        this.onResumeWithoutLoad(reason);
    }

    onResumeWithoutLoad(reason) {}

    /**
     * 当前是否允许自动刷新。
     * 默认只在顶部交易日是「实时」时刷新：历史日期的数据不会再变，定时重取只是白跑（2026-11-28 全站排查定）。
     * 子类可覆盖此钩子按自己的条件暂停定时请求（如数据已到 15:00 收盘）；手动 load 不受影响。
     * 顶栏「N秒后刷新」每秒读它一次（refreshStatus），返回 false 时顶栏写「不自动刷新」，所以这里不要做重活。
     * @returns {boolean}
     */
    shouldAutoRefresh() {
        const param = this.getTradeDateParam();
        return !param || param === '实时';
    }

    /**
     * 这一页的实时数据是否由服务器推送送达、定时刷新只是兜底（顶栏写「实时推送」）。
     * 默认否；A股盯盘、股指盯盘看当天且推送连着时覆盖为 true。
     */
    isPushBacked() {
        return false;
    }

    /**
     * 顶栏刷新状态（app_main_tab_v3.js 每秒读一次，2026-11-28）：反映这一页定时器的真实状态，不另起计数器。
     *   {mode: 'off'}                      — 不定时刷新（没配周期、历史日期、已收盘等 shouldAutoRefresh 为 false）
     *   {mode: 'poll', leftSec, periodSec, baseSec, idle, push}
     *       leftSec 距下一轮定时刷新的秒数（按真实排好的定时器算）；idle = A股休市把周期拉长了（periodSec > baseSec）；
     *       push = 实时数据靠推送，定时刷新是兜底。
     */
    refreshStatus() {
        const period = this.refreshPeriod();
        if (!this._refreshArmed || !(period > 0) || !this.shouldAutoRefresh()) return {mode: 'off'};
        const base = this.getRefreshInterval();
        const left = this._nextTickAt ? Math.max(0, Math.ceil((this._nextTickAt - Date.now()) / 1000))
            : Math.round(period / 1000);
        return {
            mode: 'poll',
            leftSec: left,
            periodSec: Math.round(period / 1000),
            baseSec: Math.round((base > 0 ? base : period) / 1000),
            idle: base > 0 && period > base,
            push: this.isPushBacked(),
        };
    }

    /**
     * 当前这一轮的刷新周期（毫秒）。默认就是构造时的 refreshInterval；
     * 节奏随时段变化的页面覆盖它（例如竞价页：竞价窗口 5 秒、其他时间 30 秒）。
     * 定时器每一轮都重新读一次，所以时段切换不需要重启轮询。
     */
    getRefreshInterval() {
        return this.refreshInterval;
    }

    /**
     * 定时器、切回门槛实际用的周期：getRefreshInterval() 之上叠加 A股休市拉长（marketHours: 'cn' 的页面）。
     * 子类改节奏仍覆盖 getRefreshInterval()，不要覆盖这里。
     */
    refreshPeriod() {
        const base = this.getRefreshInterval();
        const policy = typeof window !== 'undefined' ? window.QPRefreshPolicy : null;
        return this.marketHours === 'cn' && policy ? policy.cnIdleInterval(base, policy.now()) : base;
    }

    /** 定时器重排后让顶栏立即按新状态重画一次（顶栏本身每秒读 refreshStatus，这里只是不等那一秒）。 */
    _restartCountdown() {
        if (typeof renderRefreshStatus === 'function') renderRefreshStatus();
    }

    /** 下一轮定时刷新排在 delayMs 之后（单个 setTimeout 链，每轮重新取周期）。 */
    _scheduleRefresh(delayMs) {
        if (this.timer) clearTimeout(this.timer);
        const delay = Math.max(0, delayMs);
        this._nextTickAt = Date.now() + delay;
        this.timer = setTimeout(() => this._onRefreshTick(), delay);
    }

    _onRefreshTick() {
        this.timer = null;
        this._nextTickAt = null;
        if (!this._refreshArmed) return;
        const interval = this.refreshPeriod();
        if (!(interval > 0)) return;
        this._scheduleRefresh(interval);
        // R6-P4：后台标签(document.hidden)暂停主轮询——省流量+省渲染；回前台由 visibilitychange 处理
        if (typeof document !== 'undefined' && document.hidden) return;
        if (!this.shouldAutoRefresh()) return;
        // 标记「这次 load 由定时器发起」：fetchData 同步阶段可用 isTimerLoad() 读到，
        // 据此给 P2 请求带定时刷新标识（S3 规则 3）；首次打开、手动刷新、切回都不是定时器发起
        this._timerLoadDepth = (this._timerLoadDepth || 0) + 1;
        try {
            this.load(false); // 不显示loading，避免刷新时闪烁
        } finally {
            this._timerLoadDepth -= 1;
        }
        this._restartCountdown(interval);
    }

    /** 当前这次 load 是否由定时刷新发起（只在 fetchData 的同步阶段有意义）。 */
    isTimerLoad() {
        return (this._timerLoadDepth || 0) > 0;
    }

    /**
     * 启动自动刷新
     */
    startAutoRefresh() {
        // 停止之前的刷新
        this.stopAutoRefresh();

        // 如果配置了刷新间隔，启动自动刷新
        // 自动刷新时不显示loading，避免闪烁（load方法会自动判断）
        this._lifecycleActive = true;
        const interval = this.refreshPeriod();
        if (interval && interval > 0) {
            this._restartCountdown(interval);
            this._refreshArmed = true;
            // 按上次取数时刻 + 周期排第一轮；随后若立即 load，load 会重新对齐
            this._scheduleRefresh(this._alignedRefreshDelay(interval));

            // 回前台（S3 规则 2，改写 R6-P4 的「回前台立即刷一次」）：离开不到门槛 min(周期, 30 秒)
            // 且交易日 / 回放没变、上次成功，就不立即取、定时器接着走；否则立即取。
            this._onVisibilityChange = () => {
                if (typeof document === 'undefined' || document.hidden || !this.shouldAutoRefresh()) return;
                if (this.canReuseOnReturn()) {
                    this.resumeWithoutLoad('visible');
                    return;
                }
                this.load(false);
                this._restartCountdown(this.refreshPeriod());
            };
            if (typeof document !== 'undefined' && document.addEventListener) {
                document.addEventListener('visibilitychange', this._onVisibilityChange);
            }
        }
    }

    /**
     * 停止自动刷新
     */
    stopAutoRefresh() {
        this._refreshArmed = false;
        this._lifecycleActive = false;
        this._nextTickAt = null;
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        // R6-P4：解绑 visibilitychange（与 timer 同生命周期）——切走后仍监听会致多 tab 叠加、泄漏
        if (this._onVisibilityChange && typeof document !== 'undefined' && document.removeEventListener) {
            document.removeEventListener('visibilitychange', this._onVisibilityChange);
            this._onVisibilityChange = null;
        }
        // 注意：不停止倒计时，因为可能由其他tab使用
    }

    /**
     * 手动刷新
     */
    async manualRefresh() {
        return await this.load(true);
    }

    /**
     * 销毁tab（清理资源）
     */
    destroy() {
        this._clearMorningPause();
        this.stopAutoRefresh();
    }

    /**
     * 获取全局日期选择器的当前值
     */
    getTradeDateParam() {
        return (typeof window !== 'undefined' && window.globalDateSlider && window.globalDateSlider.getValue()) ||
            (typeof localStorage !== 'undefined' && localStorage.getItem('global-date-slider')) || '';
    }

    /**
     * 构建带 trade_date 的 API URL（子类可覆盖以添加更多参数）
     */
    buildApiUrl() {
        const tradeDate = this.getTradeDateParam();
        const params = new URLSearchParams({ trade_date: tradeDate });
        return `${this.apiUrl}?${params.toString()}`;
    }

    /**
     * 获取默认的fetchData实现（使用apiUrl，自动附带 trade_date）
     * 子类可以直接使用或覆盖
     * R2-P1：容错真身已搬家至 utils/qp_fetch.js（QP.fetchJson，须先于本文件加载），
     * 本方法保留为薄委托——方法名/签名/返回值不变，子类零改动。
     */
    async fetchDataFromApi() {
        if (!this.apiUrl) {
            throw new Error(`Tab ${this.tabName} 未配置apiUrl`);
        }

        const url = this.buildApiUrl ? this.buildApiUrl() : `${this.apiUrl}?trade_date=${this.getTradeDateParam()}`;
        return QP.fetchJson(url);
    }
}

// 切走又切回时「立即刷新门槛」的上限（S3 规则 2：门槛 = min(刷新周期, 30 秒)）
BaseTab.RETURN_THRESHOLD_CAP_MS = 30000;

// 导出到全局作用域
if (typeof window !== 'undefined') {
    window.BaseTab = BaseTab;
}
