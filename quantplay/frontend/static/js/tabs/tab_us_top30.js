/**
 * 美股页：独立交易日 + 两个工作区（核心期权 / 主线雷达）。
 * 2026-11-06 删除热门期权与主线跟踪两个工作区：用户只做板块级大机会、不做日内期权；主线题材日报挂在 AI复盘时间轴上。
 * 两个工作区对应顶部两个美股一级 Tab（「核心个股」于 2026-10-07 并入核心期权「盘前一览」小 Tab 后删除）：主控制器切 Tab 时调用 setWorkspace，
 * 当前工作区与其持久化由主控制器负责，本类只按工作区取数与渲染。美股「AI复盘」是独立 Tab。
 */
class UsTop30Tab extends BaseTab {
    static get WORKSPACES() {
        return ['core-options', 'theme-radar'];
    }

    constructor() {
        super('UsTop30', {refreshInterval: 30000});
        this.state = {
            dates: [], tradeDate: null,
            workspaceTab: 'core-options',
        };
        this._datesLoaded = false;
        this._boardRequestId = 0;
        this._dateReloadPending = false;
        this._dateReloadTimer = null;
        this._dateReloadPromise = null;
        this._loadGeneration = 0;
        this._destroyed = false;
        const optionPanelOptions = {
            getTradeDate: () => this.state.tradeDate,
            // 面板请求切交易日（盘面解读实盘演练：页面停在「实时」而演练的是最近一个交易日时，切过去时间轴才跟得上）。
            // 清单里没有这一天返回 false。
            switchTradeDate: (tradeDate) => {
                if (!this.dateSlider || (this.state.dates || []).indexOf(tradeDate) < 0) return false;
                this.dateSlider.setValue(tradeDate);
                return this.state.tradeDate === tradeDate;
            },
            onStockNameContextMenu: ({stockCode, stockName, anchor}) => {
                if (!window.StockMarketPopup) return;
                window.StockMarketPopup.open({
                    code: stockCode, name: stockName || stockCode,
                    market: 'US', anchoredDate: this._anchoredDate(),
                    relativeTradeDays: 0, anchor,
                });
            },
        };
        // 核心期权（2026-10-07）：原热门期权面板的整份复制，只看当日科技焦点池。
        // 实时门铃后的整页刷新（主线雷达）原由热门期权面板触发，2026-11-06 热门期权删除后改由核心期权面板触发。
        this._core = typeof UsMarketCoreOptionsPanel === 'function'
            ? new UsMarketCoreOptionsPanel(Object.assign({onTick: () => this._refreshLiveTables()}, optionPanelOptions)) : null;
        this._themeRadar = typeof UsMarketThemeRadarPanel === 'function'
            ? new UsMarketThemeRadarPanel(document.getElementById(
                'us-market-theme-radar-workspace')) : null;
        this._renderHeaders();
        this._bind();
        this._applyWorkspaceDom();
    }

    _bind() {
        const root = document.getElementById('UsTop30-tab');
        if (!root) return;
        root.addEventListener('click', (event) => {
            const stock = event.target.closest('.us-market-stock-name[data-stock-code]');
            if (stock && window.StockMarketPopup) {
                event.stopPropagation();
                window.StockMarketPopup.open({
                    code: stock.dataset.stockCode,
                    name: stock.dataset.stockName || stock.textContent.trim(),
                    market: 'US', anchoredDate: this._anchoredDate(),
                    relativeTradeDays: 0, anchor: stock,
                });
                return;
            }
        });
    }

    /**
     * 交易日清单：后端已按游客窗口过滤，这里的区间过滤是第二道防线
     * （后端未过滤或窗口参数变化时仍不让滑条出现选中即 403 的日期）。
     * 过滤后为空说明游客窗口内没有美股交易日（例如那几天全是美股假期），
     * 走空态文案，不再请求任何行情接口。
     */
    async _ensureDates() {
        if (this._datesLoaded) return;
        const payload = await QP.fetchJson('/api/us_market/dates');
        let dates = (payload && payload.data_list) || [];
        if (window.qpRole === 'guest') {
            const hi = window.qpGuestMaxDate;
            const lo = window.qpGuestMinDate;
            dates = dates.filter((day) => (!hi || day <= hi) && (!lo || day >= lo));
        }
        this.state.dates = dates.slice().reverse();
        const canUseRealtime = window.qpRole !== 'guest';
        if (canUseRealtime && this.state.dates.length) this.state.dates.push('实时');
        const latest = this.state.dates[this.state.dates.length - 1] || null;
        const container = document.getElementById('us-market-date-slider-container');
        const input = document.getElementById('us-market-date-slider');
        if (container) container.setAttribute('data-date-options', JSON.stringify(this.state.dates));
        if (input) {
            input.min = '0';
            input.max = String(Math.max(0, this.state.dates.length - 1));
            input.value = String(Math.max(0, this.state.dates.length - 1));
            input.disabled = this.state.dates.length < 2;
        }
        this.dateSlider = new DateSlider('us-market-date-slider', {
            storageKey: 'us-market-date-slider',
            defaultValue: latest,
            latestLabel: canUseRealtime ? '实时' : '最新',
            fisheye: true,  // 与 A 股交易日条同一套鱼眼刻度：悬停在轴上方显示日期、点了才展开（2026-11-29 用户定）
            onChange: (tradeDate) => {
                if (!tradeDate || tradeDate === this.state.tradeDate) return;
                this.state.tradeDate = tradeDate;
                if (this._core) this._core.setTradeDate(tradeDate);
                if (this._themeRadar) this._themeRadar.setTradeDate(tradeDate);
                if (this._focusStocks) this._focusStocks.setTradeDate(tradeDate);
                this._renderHeaders();
                this._reloadForTradeDate();
            },
        });
        this.state.tradeDate = this.dateSlider.getValue() || latest;
        if (this._core) this._core.setTradeDate(this.state.tradeDate);
        if (this._themeRadar) this._themeRadar.setTradeDate(this.state.tradeDate);
        if (this._focusStocks) this._focusStocks.setTradeDate(this.state.tradeDate);
        this._datesLoaded = true;
        this._renderHeaders();
        // Tab 控制器先启动刷新、后加载数据：首次进入时交易日要到这里才确定，
        // 被推迟的轮询与实时推送订阅在此补启动（离开 Tab 时已被 stopAutoRefresh 撤销）。
        if (this._autoRefreshPending && this.state.tradeDate) this.startAutoRefresh();
    }

    /**
     * 日期切换后的取数：不再等旧的在途轮询。
     *
     * 基类的 load() 会把同一时刻的多个请求合并成一条在途请求，切走那一刻如果
     * 轮询（或回前台补刷、手动刷新）正在取旧日期，切换引发的取数会被直接复用来
     * 旧日期、新日期没人去取。上一版是"等在途结束再补发"，代价是用户要白等
     * 旧请求（实时热门期权实测 8 秒级）跑完。现在改成：
     *   - 切日立刻为最新选择发起一次取数，旧请求继续挂着、其响应由日期闸门丢弃；
     *   - 连续快速切日用短防抖合并，只取最后一次选择；
     *   - 至多一次"切日取数"在途，在途期间再来切换只登记一次补发（有界，不随点击发散）；
     *   - 这条取数走 _loadOnce，不占用也不改写基类的 _loadPromise 所有权。
     */
    _reloadForTradeDate() {
        if (this._dateReloadTimer) clearTimeout(this._dateReloadTimer);
        this._dateReloadTimer = setTimeout(() => {
            this._dateReloadTimer = null;
            this._startDateReload();
        }, UsTop30Tab.DATE_RELOAD_DEBOUNCE_MS);
    }

    _startDateReload() {
        if (this._destroyed) return;
        if (this._dateReloadPromise) {
            // 已经有一次切日取数在途：只登记"还要再来一次"，等它结束再发。
            this._dateReloadPending = true;
            return;
        }
        this._dateReloadPending = false;
        // 新世代：旧的轮询即使随后成功/失败，也不再拥有任何副作用。
        const context = {generation: ++this._loadGeneration, date: null};
        const request = this._runLoad(context, false);
        this._dateReloadPromise = request;
        request.then(() => this._finishDateReload(request),
            () => this._finishDateReload(request));
    }

    _finishDateReload(request) {
        if (this._dateReloadPromise === request) this._dateReloadPromise = null;
        if (this._destroyed) {
            this._dateReloadPending = false;
            return;
        }
        if (this._dateReloadPending) this._startDateReload();
    }

    /** 连续选日的合并窗口：只取最后一次选择，避免每次点击都发一轮请求。 */
    static get DATE_RELOAD_DEBOUNCE_MS() { return 120; }

    _anchoredDate() {
        return this.state.tradeDate === '实时' ? null : this.state.tradeDate;
    }

    _hotOptionsHeaderDate(panel = this._core) {
        if (this.state.tradeDate !== '实时') return this.state.tradeDate || '';
        const metaDate = panel && panel.hotMeta ? panel.hotMeta.trade_date : null;
        const latestDate = this.state.dates.length >= 2
            ? this.state.dates[this.state.dates.length - 2] : null;
        return metaDate || latestDate || '实时';
    }

    static _timeLabel(value) {
        if (!value) return '—';
        const time = new Date(value);
        return Number.isNaN(time.getTime())
            ? String(value) : time.toLocaleString('zh-CN', {hour12: false});
    }

    /**
     * 美股页自有的取数控制器：统一拥有加载态、错误提示、暂停视图与刷新提示
     * 这些副作用，并按"请求上下文"（世代 / 日期 / 销毁）隔离迟到结果。
     *
     * 为什么需要：切日不再等旧轮询，旧请求可能在新日期已经显示之后才成功或失败。
     * 基类 _loadOnce 的成功分支会清暂停视图、报"刷新成功"，失败分支会 showError
     * 隐藏当前内容——两者都会踩到新世代的状态。这里只在同一个 load()/_runLoad()
     * 路径上收口，不新建第二条取数链；_loadPromise 仍按基类同一套语义维护。
     */
    load(showLoadingState = null) {
        if (this._loadPromise) return this._loadPromise;
        const context = {generation: ++this._loadGeneration, date: null};
        const request = this._runLoad(context, showLoadingState);
        this._loadPromise = request;
        request.then(() => {
            if (this._loadPromise === request) this._loadPromise = null;
        }, () => {
            if (this._loadPromise === request) this._loadPromise = null;
        });
        return request;
    }

    _isCurrentLoadContext(context) {
        if (!context || this._destroyed) return false;
        if (context.generation !== this._loadGeneration) return false;
        // 日期还没确定（日期清单本身失败、首屏还没定下交易日）时仍算当前世代，
        // 否则首屏的真实失败会被误判成"旧日期失败"而吞掉。
        return context.date == null || context.date === this.state.tradeDate;
    }

    async _runLoad(context, showLoadingState = null) {
        const isCurrent = () => this._isCurrentLoadContext(context);
        const needLoading = showLoadingState === null
            ? !this.hasContent() : Boolean(showLoadingState);
        try {
            if (needLoading) this.showLoading();
            const data = await this.fetchData(context);
            // 迟到成功：不渲染、不清暂停、不报刷新成功。顶栏数据/耗时由取数层统一统计。
            if (!isCurrent()) return false;
            this._clearMorningPause();
            this.render(data);
            if (typeof updateLastUpdateTime === 'function') updateLastUpdateTime();
            if (typeof showRefreshStatus === 'function') showRefreshStatus('success', '刷新成功');
            this.hideLoading();
            return true;
        } catch (error) {
            // 迟到失败：不 showError、不动当前世代的错误/加载/提示状态。
            if (!isCurrent()) return false;
            if (error && error.temporarilyUnavailable) {
                this.showError(error);
                return false;
            }
            if (error && error.guestLimited) {
                // 公共接口已经就游客限制给过提示：这里只收加载态，不再报错、不报刷新失败。
                this.hideLoading();
                return false;
            }
            console.error(`Tab ${this.tabName} 加载失败:`, error);
            this.showError(error);
            if (typeof showRefreshStatus === 'function') showRefreshStatus('error', '刷新失败');
            this.hideLoading();
            return false;
        }
    }

    async fetchData(context = null) {
        const requestId = ++this._boardRequestId;
        await this._ensureDates();
        // 日期确定之后才登记，世代判定才能区分"首屏初始化失败"与"旧日期迟到失败"。
        if (context) context.date = this.state.tradeDate;
        if (!this.state.tradeDate) {
            // 游客窗口内没有美股交易日：不发任何行情请求，由 render 展示范围空态；
            // 非游客（日期源异常）保持原有空返回行为。
            return {
                trade_date: null,
                _requestId: requestId,
                _noTradeDates: window.qpRole === 'guest',
            };
        }
        const [coreOptions, themeRadar] = await Promise.all([
            this.state.workspaceTab === 'core-options' && this._core
                ? QP.fetchJson(this._core._hotUrl(), {metrics: true})
                    .catch((error) => {
                        console.error('核心期权接口暂时不可用:', error);
                        return null;
                    })
                : Promise.resolve(null),
            this.state.workspaceTab === 'theme-radar' && this._themeRadar
                ? this._themeRadar.fetchData()
                : Promise.resolve(null),
        ]);
        return {
            trade_date: this.state.tradeDate,
            coreOptions,
            themeRadar,
            _requestId: requestId,
        };
    }

    static _escape(value) {
        return String(value == null ? '' : value)
            .replaceAll('&', '&amp;').replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;').replaceAll('"', '&quot;')
            .replaceAll("'", '&#39;');
    }

    static _helpHtmlByKey() {
        return {
            'us-core-options-help': '<div class="qp-help-title">核心期权面板说明</div>'
                + '<div class="qp-help-intro">只盯当天的科技焦点池，看哪些股的期权在被猛买。</div>'
                + '<div class="qp-help-list">'
                + '<div class="qp-help-item"><span class="qp-help-key">焦点池</span><span class="qp-help-desc">36 只固定科技股，再按最近期权成交补最多 12 只，一天内不变。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">刷新频率</span><span class="qp-help-desc">平值附近的期权大约 5 秒一刷，远一点的约 20 秒。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">低价值过滤</span><span class="qp-help-desc">打开后，认购认沽当天都在跌的标的先藏起来。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">点击联动</span><span class="qp-help-desc">点左表期权的涨幅或金额，右边 T 形看板高亮这张合约并展开它的走势。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key us-market-hot-help-alert"><span class="us-market-hot-help-chip is-strong">爆</span> / <span class="us-market-hot-help-chip is-light">升</span></span><span class="qp-help-desc">红「爆购」是期权买方正在猛冲，橙「升购」是在升温，认沽一侧用绿色。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">成交额</span><span class="qp-help-desc">只算最近到期、平值和 5% 虚值附近几档，不是整条期权链。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">历史与回放</span><span class="qp-help-desc">选历史日只看当天存下的数据，点异动点跳到那一分钟。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">设置</span><span class="qp-help-desc">列设置、字号和筛选各自记住。</span></div>'
                + '</div>',
        };
    }

    _renderHeaders() {
        // 核心期权标题行重建时保留实时面板刚写入的状态/调试内容，避免被静态占位文案覆盖。
        const coreTitle = document.getElementById('us-market-core-options-title-row');
        const coreStatus = document.getElementById('us-market-core-options-status');
        const coreDebug = document.getElementById('us-market-core-options-debug');
        const coreWifi = document.getElementById('us-market-core-options-wifi');
        const coreStatusText = coreStatus && coreStatus.textContent
            ? coreStatus.textContent : '等待实时批次';
        const coreDebugHtml = coreDebug ? coreDebug.innerHTML : '';
        const coreWifiHtml = coreWifi ? coreWifi.innerHTML : '';
        if (coreTitle && this._core) {
            const isRealtime = this.state.tradeDate === '实时';
            coreTitle.innerHTML = PanelHeader.buildTitleBar({
                titleText: '核心期权',
                tradeDate: this._hotOptionsHeaderDate(this._core),
                tradeDatePrefix: isRealtime ? '实时 · ' : '',
                titleAfterHtml: '<button type="button" class="qp-help-toggle" '
                    + 'data-qp-help="us-core-options-help" data-qp-help-width="620" '
                    + 'aria-label="查看核心期权说明">?</button>',
                rightExtraHtml: '<span id="us-market-core-options-status" '
                    + 'class="us-market-realtime-meta">'
                    + UsTop30Tab._escape(coreStatusText) + '</span>'
                    + this._core.getHotOptionsFontControlsHtml()
                    + '<span id="us-market-core-options-debug" class="us-market-debug-info">'
                    + coreDebugHtml + '</span>'
                    + '<span id="us-market-core-options-wifi">'
                    + coreWifiHtml + '</span>',
            });
            this._core._applyHotOptionsFontSize();
        }
        if (window.HelpPopover) HelpPopover.bind(document.getElementById('UsTop30-tab'), {
            htmlByKey: UsTop30Tab._helpHtmlByKey(),
        });
    }

    /**
     * 主控制器切到某个美股一级 Tab 时调用。
     * fetch=false 用于"从别的 Tab 切进美股页"：只摆好工作区，取数交给随后的 load()，
     * 避免同一工作区被切换逻辑和整页加载各请求一遍；同在美股页内切换时 fetch=true。
     */
    setWorkspace(name, {fetch = true} = {}) {
        const next = UsTop30Tab.WORKSPACES.includes(name) ? name : 'core-options';
        const changed = this.state.workspaceTab !== next;
        this.state.workspaceTab = next;
        this._applyWorkspaceDom();
        if (next !== 'core-options' && this._core && this._core.detailCode) {
            this._core.closeDetail();
        }
        if (fetch) this._activateWorkspace(next, changed);
    }

    _applyWorkspaceDom() {
        const next = this.state.workspaceTab;
        document.querySelectorAll('#UsTop30-tab [data-usm-workspace-panel]').forEach((panel) => {
            panel.hidden = panel.dataset.usmWorkspacePanel !== next;
        });
    }

    /**
     * 游客可见窗口内没有美股交易日时的范围空态：显示固定文案、收起工作区，
     * 取代此前「首屏空白 + 403 提示」。日期恢复可用时自动还原。
     */
    _setGuestWindowEmpty(visible) {
        const empty = document.getElementById('us-market-guest-empty');
        if (empty) empty.hidden = !visible;
        const results = document.querySelector('#UsTop30-tab .us-market-results-group');
        if (results) results.style.display = visible ? 'none' : '';
    }

    _activateWorkspace(next, changed) {
        // 没有可用交易日（游客窗口内暂无美股数据 / 日期源异常）时不派发任何工作区取数，
        // 否则子面板会拿空日期回退成「实时」请求，又撞回游客限制提示。
        if (!this.state.tradeDate) return;
        if (next === 'core-options' && changed && this._core) {
            // 首次切入时标题先于接口返回渲染；接口回来后补上当前实时批次对应的业务日期，避免一直显示“实时”占位。
            this._core.refreshHotOptions().then(() => {
                if (this.state.workspaceTab === 'core-options') this._renderHeaders();
            });
        }
        if (next === 'theme-radar' && changed && this.state.tradeDate && this._themeRadar) {
            this._themeRadar.refresh();
        }
    }

    async _refreshLiveTables() {
        if (this.state.tradeDate !== '实时') return;
        if (this.state.workspaceTab === 'theme-radar' && this._themeRadar) {
            await this._themeRadar.refresh();
        }
    }

    shouldAutoRefresh() {
        // 历史日期是只读回放上下文。BaseTab 的整页轮询会重新请求并重绘
        // 热门期权、主线雷达和标题，既没有实时价值，还会与分钟回放游标竞争。
        // 切回“实时”后该钩子立即恢复，SSE/兜底轮询照常工作。
        return this.state.tradeDate === '实时';
    }

    /**
     * 响应是否属于当前选中的交易日。
     *
     * 日期切换后，切走那一刻已经在途的旧日期响应会晚一步到达。它既不能反写
     * 日期状态，也不能把旧日期的热门期权、主线雷达重绘到已经切到新日期的
     * 页面上；否则用户会看到"控件停在所选历史日、面板却是实时"的自相矛盾画面。
     * 交易日尚未确定（首屏还没选出日期）时放行，交给调用方原有逻辑处理。
     */
    _isCurrentTradeDatePayload(payload) {
        const incoming = payload ? payload.trade_date : null;
        const current = this.state.tradeDate;
        if (incoming == null || current == null) return true;
        return String(incoming) === String(current);
    }

    render(data) {
        if (data._requestId != null && data._requestId !== this._boardRequestId) return;
        if (!this._isCurrentTradeDatePayload(data)) return;
        if (data._noTradeDates) {
            this._setGuestWindowEmpty(true);
            this.hideLoading();
            return;
        }
        this._setGuestWindowEmpty(false);
        // 日期状态只由日期控件决定；响应里的日期最多用于首屏兜底（当前为空时）。
        this.state.tradeDate = this.state.tradeDate || data.trade_date || null;
        this._renderHeaders();
        if (data.coreOptions && this._core) this._core.renderHotOptions(data.coreOptions);
        if (data.themeRadar && this._themeRadar) this._themeRadar.render(data.themeRadar);
        if (this._core) this._core.refreshDateBoundViews();
        this._renderHeaders();
    }

    startAutoRefresh() {
        // 没有可用交易日时不启动轮询与实时面板：子面板会把空日期回退成「实时」请求。
        // 交易日清单还没加载完时记下待启动，由 _ensureDates 定下日期后补启动；
        // 清单已加载但确实没有日期（游客窗口为空）则保持不启动。
        if (!this.state.tradeDate) {
            this._autoRefreshPending = !this._datesLoaded;
            return;
        }
        this._autoRefreshPending = false;
        super.startAutoRefresh();
        if (this._core) this._core.start();
    }

    stopAutoRefresh() {
        this._autoRefreshPending = false;
        super.stopAutoRefresh();
        // 离开美股一级 Tab 时立即收起核心期权的 T 形面板，不让它残留在下一次切回时。
        if (this._core) {
            this._core.stop();
            if (this._core.detailCode) this._core.closeDetail();
        }
    }

    destroy() {
        // 标记销毁，让"切日补发"不再落到已经废弃的实例上。
        this._destroyed = true;
        this._dateReloadPending = false;
        if (this._dateReloadTimer) {
            clearTimeout(this._dateReloadTimer);
            this._dateReloadTimer = null;
        }
        this._dateReloadPromise = null;
        if (this._core) this._core.destroy();
        if (this._themeRadar) this._themeRadar.destroy();
        if (this._focusStocks) this._focusStocks.destroy();
        super.destroy();
    }
}

if (typeof window !== 'undefined') window.UsTop30Tab = UsTop30Tab;
