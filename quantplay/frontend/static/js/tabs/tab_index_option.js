/**
 * A 股「股指期权」Tab（P0-股指期权看盘 · 第一版 2026-10-14，10-14 晚改版）。回答三个问题：此刻哪只期权标的在主涨主跌、为什么、优先做哪只。
 *   - 左栏事件流（index_option/io_feed.js）：三问结论（每个进语音的分钟一条）、指数与权重信号、美股夜盘、快讯；卡片点了只选中、不展开；
 *   - 两张走势图（index_option/io_chart.js），中间一栏上下同宽：A 股五只标的分时（10-26 加沪深300）+ 重点事件标签 + 量能带 +
 *     推手方向泳道（科技权重、其他权重、国家队与防守 11 行），
 *     下面美股夜盘分组 + 外盘泳道；标题旁宽度（两张一起）、走势图高度（两张各自）、A 股量能带高度的增减（存本机 ``iow-chart-size``）；
 *   - 标的表（index_option/io_panels.js）在最右：五只标的一行一只——个股贡献在最左（11-03，点股名开个股 K 线弹窗）、标的（蓝底）、
 *     涨跌、上午箱体、权重拖累、近月平值期权剩余天与有效杠杆；涨跌、杠杆这些数字列可点表头排序（存本机 ``iow-board-sort``），窗口放不下时往右伸出去；
 *     下面是个股区的两个小 Tab（2026-11-17，选哪个记在本机 ``iow-stock-tab``，默认异动权重股；只取正在看的那一张）：
 *     异动权重股（index_option/io_movers.js）——四只标的里权重 ≥1% 的股中最近 15 分钟急拉或急杀过的，带所属ETF，上面按标的数只数；
 *     成分股涨速榜（index_option/io_members.js）——点标的表的一行，列那只标的权重最大的 50 只成分股在所选分钟的行情，
 *     列同 5 分钟涨速榜 + 持仓占比、贡献；左栏选中的事件涉及的个股在表里标出。外盘成员、快讯原文、方向事件的期权对应表
 *     在左栏卡片的「详」小弹框里（index_option/io_detail.js）；
 *   - 语音：播放器与后台通道全站加载（index_option/io_voice.js + io_live_voice.js），不在本页也照常播；开关只在左下角通知中心
 *     （2026-12-02 页面标题行整行去掉，同 A股盯盘 11-30），本页只把「正在播」的那句写在事件流小 Tab 右边，演练也用同一个播放器；
 *     通知中心的卡片点过来时调 locate() 选中那条；
 *   - 轻量演练：入口在 A 股走势图标题行的尺寸按钮右边（12-02），进入后演练条换下尺寸按钮、图的位置不变；演练条复用盘中解析的
 *     IntradayTimelineDrill.DrillBar，每走一步取 /day?as_of=那一分钟，新出现的卡片闪一下，
 *     播报排队在 index_option/io_drill.js（重点一定播完再走、其余过时不播）；演练期间不轮询，退出后取回最新。
 * 取数：/api/index_option/day 一次带回一天（日期跟 A 股顶部交易日走），默认跟随最新一分钟。看当天实时时走当天数据仓
 * （IntradayTimelineLiveStore.shared('iow')，和 A股盯盘同一套，2026-10-23）：第一次取整包、之后只取补丁；股指期权看盘进程
 * 写完美股夜盘、写完一分钟都推门铃（report=index_option），本页在前台时收到就同步，一两秒内上页面；15 秒轮询兜底（没变化时
 * 只回一个很小的空补丁）。数据仓的内容真变了才画：只变了期权杠杆只重画标的表，只变了美股夜盘只重画美股图，其余整页重画。
 * 看历史日期、演练时照旧直接取整包。
 * 点图上任意位置、点事件卡片选中某一分钟，标的表换成那一分钟的值（期权另取 /options）；
 * 点色带选中这段最后一条事件，事件流滚到它；右栏下方的成分股涨速榜换成那一分钟的行情。选了分钟就停在那一分钟（当天实时、历史日都算，
 * 演练不算），顶部弹出和 A股盯盘共用的回看条（timeline_history_toast.js）：分钟时间轴、「上一分钟」「下一分钟」「回到实时」，
 * 按 Esc 也回到实时；停着的分钟两页共用——在 A股盯盘停到 10:35 再切过来，本页也停到 10:35（12-02 用户定，见 _writeReview / _readReview）。
 */
// 页面说明拆到就近的问号（2026-12-02 页面标题行去掉，原来那一个问号拆成三个）：事件流小 Tab 后面、A 股走势图标题后面、「轻量演练」后面。
// 走势图那个讲图上标记（原来标题右边那句）、泳道怎么分组（10-26 用户：上证50 下面只有有色，看不明白，要能查各指数的权重构成；
// 权重是 10-26 申赎清单按市值算的，逐日小变）。
const IOW_HELP_ITEM = (key, desc) => `<div class="qp-help-item"><span class="qp-help-key">${key}</span><span class="qp-help-desc">${desc}</span></div>`;
const IOW_HELP = {
    'iow-help-events': '<div class="qp-help-title">事件流</div>'
        + '<div class="qp-help-intro">盘中发生的事，点一张卡片看那一分钟：走势图、标的表和右下的个股都换成那一分钟的。</div>'
        + '<div class="qp-help-list">'
        + IOW_HELP_ITEM('三问结论', '到关键位置时，模型用一句话说谁在主涨主跌、为什么、优先看哪只的认购或认沽。')
        + IOW_HELP_ITEM('程序短句', '不等模型、程序直接播的提示，比如哪个方向急跌、优先看哪只认沽。')
        + IOW_HELP_ITEM('方向快讯', '方向一急动就先播，比分钟流程早几秒到一分钟。')
        + IOW_HELP_ITEM('国家队宽基', '宽基 ETF 突然放大量时提示，只报事实，别当止跌信号。')
        + IOW_HELP_ITEM('午后提示', '12:58 一条，总结午休时外盘和消息，说下午偏多还是偏空。')
        + IOW_HELP_ITEM('盘面信号', '放量急动、持续单边、跌破或突破箱体这类卡片，点一张看相关个股。')
        + IOW_HELP_ITEM('美股夜盘', '盘中美股夜盘相关几组怎么走，外盘先动时会提示。')
        + IOW_HELP_ITEM('快讯', '财联社电报里可能影响期权标的的消息，重要的直接播。')
        + '</div>',
    'iow-lane-info': '<div class="qp-help-title">图上标记与泳道</div>'
        + '<div class="qp-help-intro">紫色「结论」点开看那一分钟的结论，点线是开盘一小时的区间，虚线是上午的箱体。'
        + '泳道里每个方向放在它占权重最大的那只指数下面，右边写它在那只指数里占多少。</div>'
        + '<div class="qp-help-list">'
        + IOW_HELP_ITEM('创业板', '光模块 23%、电池 15%、PCB元器件 9%、券商 7%，其余较散。')
        + IOW_HELP_ITEM('科创50', '半导体制造 33%、算力芯片 28%，其余较小。')
        + IOW_HELP_ITEM('上证50', '银行 19%、红利防守 17%、白酒约 10%、算力芯片 9%、有色 8%，真正推它涨的多是算力芯片和有色。')
        + IOW_HELP_ITEM('沪深300', '银行 14%、红利防守 10%，其余比较分散。')
        + IOW_HELP_ITEM('中证1000', '很分散，主要看它自己的线和量能。')
        + IOW_HELP_ITEM('国家队与防守', '宽基 ETF、券商、银行和红利防守（保险、高股息、煤炭、电力、石油石化）。')
        + '</div>',
    'iow-help-drill': '<div class="qp-help-title">轻量演练</div>'
        + '<div class="qp-help-intro">把这一天按分钟重放，每一步只看得到那一分钟以前的内容，新出现的卡片闪一下并播报。'
        + '从正在看的那一分钟开始（跟着实时时从开盘开始），点「开始」才往前走；有没有声音看左下角通知中心的语音开关。</div>',
};
// 走势图尺寸：宽度是上下两张图那一栏（两张同宽）；ah / uh 是两张图各自分时区的高度，av 是 A 股量能带的总高（美股没有量能带）。
// 泳道每行固定高，不参与调整。记在本机浏览器里。
const IOW_SIZE_KEY = 'iow-chart-size';
const IOW_SIZE = {
    w: {def: 1100, step: 80, min: 720, max: 1840},
    ah: {def: 330, step: 40, min: 210, max: 690},
    uh: {def: 290, step: 40, min: 170, max: 650},
    av: {def: 104, step: 24, min: 80, max: 224},
};
// 右栏个股区看哪个小 Tab（movers 异动权重股 / members 成分股），记在本机
const IOW_STOCK_TAB_KEY = 'iow-stock-tab';
// 标的表的表头排序（{key, dir}，dir −1 降序 / 1 升序；null 是默认顺序）
const IOW_SORT_KEY = 'iow-board-sort';
// 当天数据仓（通用模块 timeline_live_store.js）：接口地址、门铃报告名（股指期权看盘进程每写完一批发一条）
const IOW_LIVE = {api: '/api/index_option/day?trade_date=' + encodeURIComponent('实时'), report: 'index_option', label: '股指盯盘', audit: 'iow'};
// 数据仓只变了这几段时局部重画：期权杠杆只重画标的表，美股夜盘只重画美股图（泳道在美股段里）
const IOW_LIGHT = ['options', 'us'];

class IndexOptionTab extends BaseTab {
    constructor() {
        // 当天走数据仓：门铃一响就同步，15 秒轮询只是兜底（没变化时服务端只回一个很小的空补丁）
        super('IndexOption', {refreshInterval: 15000, apiUrl: '/api/index_option/day', marketHours: 'cn'});
        this.data = null;
        this.minute = null;          // 选中的分钟（HH:MM）；null 表示跟随最新
        this.filter = 'all';
        this.focusKey = null;        // 选中的事件（'分钟|key'），左栏卡片高亮，它涉及的个股在右栏成分股表里标出
        this.options = null;         // 所选分钟的平值期权（null 时用整包里最新的）
        this._optSeq = 0;
        this.drilling = false;       // 轻量演练进行中
        this.drillSeen = null;       // 演练上一步已经出现过的事件
        this._drillSeq = 0;
        this.fresh = null;           // 演练这一步新出现的事件
        // 标的表里「这一分钟权重股成批异动」那一行的闪烁（io_flash.js）
        this.batchFlash = window.IndexOptionFlash ? new window.IndexOptionFlash.Tracker() : null;
        this.root = document.getElementById('content-container-IndexOption');
        if (!this.root) return;
        // 顶部市场概览左边的「情」「简」开关（2026-11-29，四个页面共用，mood_ref_switch.js）：别处点了也跟着变，在前台就立即补取
        if (window.MoodRefSwitch) {
            window.MoodRefSwitch.apply(this.root);
            this._offMoodRef = window.MoodRefSwitch.onChange(() => { if (this._tabActive) this._renderMarketRef(); });
        }
        this.size = this._loadSize();
        this.sort = this._loadSort();
        this.board = this.root.querySelector('[data-iow-board]');
        this.feed = this.root.querySelector('#iow-feed');
        this.blank = this.root.querySelector('.iow-blank');
        this.body = this.root.querySelector('.iow__body');
        const chartHost = this.root.querySelector('[data-iow-chart]');
        const usHost = this.root.querySelector('[data-iow-us]');
        if (window.IndexOptionChart) {
            const onPick = (m, key) => this._pick(m, key, !!key);
            this.chart = new window.IndexOptionChart.AChart(chartHost, onPick);
            this.usChart = new window.IndexOptionChart.UsChart(usHost, onPick, this.chart);   // 横轴对齐 A 股图
            // 分时与量能带之间的全市场量能（复用 A股盯盘那一块，index_option/io_turnover.js）
            this.turnover = window.IndexOptionTurnover && window.IntradayTimelineTurnover
                ? new window.IndexOptionTurnover.Slot(this.chart, chartHost.closest('[data-iow-card]')) : null;
        }
        const live = window.IndexOptionLiveVoice;
        this.liveVoice = live ? (live.instance || live.boot()) : null;   // 全站后台通道：盘中按 20 秒取当天播报并读
        this.voice = this.liveVoice ? this.liveVoice.voice
            : (window.IndexOptionVoice ? new window.IndexOptionVoice.Announcer() : null);
        if (this.voice) this.voice.onState = (state, text) => this._paintVoiceNow(state, text);
        this._pendingLocate = null;
        this.root.addEventListener('click', (event) => this._onClick(event));
        this.root.addEventListener('keydown', (event) => {
            if ((event.key === 'Enter' || event.key === ' ') && event.target.closest('[data-iow-ev]') && !event.target.closest('button')) {
                event.preventDefault();
                this._onClick(event);
            }
        });
        if (window.HelpPopover && typeof window.HelpPopover.bind === 'function') {
            window.HelpPopover.bind(this.root, {htmlByKey: IOW_HELP});
        }
        this._onResize = () => { if (this.chart) this.chart.resize(); if (this.usChart) this.usChart.resize(); };
        window.addEventListener('resize', this._onResize);
        this._applySize();
        const drillHost = this.root.querySelector('[data-iow-drillbar]');
        if (drillHost && window.IntradayTimelineDrill) {
            this.drillBar = new window.IntradayTimelineDrill.DrillBar(drillHost, {
                onSeek: (t, reason) => this._drillTo(t, reason),
                onPlay: () => { if (this.voice) this.voice.unlock(); },
                onExit: () => this._exitDrill(),
            });
        }
        this.speech = this.voice && window.IndexOptionDrill ? new window.IndexOptionDrill.DrillSpeech(this.voice) : null;
        // 成分股涨速榜：看哪只标的记在本机（点标的表的一行切换）
        const membersHost = this.root.querySelector('[data-iow-members]');
        this.members = membersHost && window.IndexOptionMembers ? new window.IndexOptionMembers.Table(membersHost) : null;
        this.pickedIndex = window.IndexOptionMembers ? window.IndexOptionMembers.loadPick() : null;
        const moversHost = this.root.querySelector('[data-iow-movers]');
        this.movers = moversHost && window.IndexOptionMovers ? new window.IndexOptionMovers.Table(moversHost) : null;
        this.stockTab = this._loadStockTab();
        this._applyStockTab();
        // 当天数据仓（一种页面一个）：本页看当天实时时从它拿（整包 + 补丁）
        this.liveStore = window.IntradayTimelineLiveStore && window.IntradayTimelinePatch
            ? window.IntradayTimelineLiveStore.shared('iow', IOW_LIVE) : null;
        this._storeSeq = null;        // 页面手上画的是数据仓第几版（null = 手上不是数据仓的内容，如历史日、演练）
        this._storePending = null;    // 上次画完之后数据仓又变了哪些段 {full, changed:Set}
        this._liveDay = null;         // 服务端认出的当天具体日期（顶部选的是今天的具体日期时也走数据仓）
        this._offStore = this.liveStore
            ? this.liveStore.subscribe((snap) => this._onStore(snap), {active: () => this._wantsStore()}) : null;
    }

    /**
     * 看当天实时：叫数据仓同步（整包或补丁），同步完由 _consumeStore 按变了哪些段局部或整页重画，这里返回 NOT_MODIFIED 让 render 跳过。
     * 其余（历史日、演练退出后数据仓用不上）：直接取整包。
     */
    async fetchData() {
        if (this._usesStore()) {
            await this.liveStore.sync({page: true});
            this._consumeStore();
            return window.QP.NOT_MODIFIED;
        }
        const data = await window.QP.fetchJson(this.buildApiUrl(), {metrics: true});
        if (data && data.live && data.requested_date) this._liveDay = data.requested_date;   // 下一次起走数据仓
        return data;
    }

    /**
     * 盘中实时：数据还没到 15:00；看当天时还没写出第一分钟（开盘前）也轮询，等第一分钟（数据仓收到门铃会立刻取，
     * 轮询只是兜底，没变化时只回一个很小的空补丁）。历史日不轮询。
     */
    shouldAutoRefresh() {
        if (this.drilling || !this.data) return false;
        return this.data.available ? this.data.last_minute < '15:00' : this._usesStore();
    }

    /** 看当天走数据仓、门铃连着时，更新由推送立刻送到，15 秒轮询只是兜底（顶栏写「实时推送」）。 */
    isPushBacked() {
        const stream = window.QP && window.QP.stream;
        return this._usesStore() && !!(stream && typeof stream.reportsLive === 'function' && stream.reportsLive());
    }

    /** 顶部交易日看的是当天实时（「实时」，或数据仓 / 服务端认出的当天日期），不在演练，数据仓可用。 */
    _usesStore() {
        const st = this.liveStore;
        if (!st || st.denied || this.drilling) return false;
        const p = this.getTradeDateParam();
        return p === '实时' || (!!st.day && p === st.day) || (!!this._liveDay && p === this._liveDay);
    }

    /** 门铃来时数据仓要不要为本页同步：本大 Tab 在前台、浏览器标签页可见、看的是当天实时。 */
    _wantsStore() {
        return !!(this._tabActive && !window.document.hidden && this._usesStore());
    }

    /** 数据仓内容变了：记下变了哪些段；本页此刻在前台看当天就画，否则等下一次 load（切回来、回到前台）再画。 */
    _onStore(snap) {
        const pend = this._storePending || (this._storePending = {full: false, changed: new Set()});
        pend.full = pend.full || snap.full;
        snap.changed.forEach((k) => pend.changed.add(k));
        if (this._wantsStore()) this._consumeStore();
    }

    /**
     * 把数据仓的最新内容画上：手上已经是数据仓的上一版、且这之后只变了期权杠杆或美股夜盘时局部重画，否则整页重画；
     * 手上已是最新一版时什么都不做（没变化不重画）。
     */
    _consumeStore() {
        const snap = this.liveStore && this.liveStore.current();
        if (!snap) return;
        const pend = this._storePending || {full: true, changed: new Set()};
        this._storePending = null;
        if (this._storeSeq === snap.seq && this.data) return;
        const light = this._storeSeq !== null && !pend.full && pend.changed.size > 0
            && Array.from(pend.changed).every((k) => IOW_LIGHT.indexOf(k) >= 0)
            && !!(this.data && this.data.available && snap.data.available) && this.data.trade_date === snap.data.trade_date;
        this._fromStore = true;
        try {
            if (light) this._renderLight(snap.data, pend.changed);
            else this.render(snap.data);
        } finally {
            this._fromStore = false;
        }
        this._storeSeq = snap.seq;
    }

    /** 局部重画：只变了期权杠杆时只重画标的表（选中了历史分钟时标的表用那一分钟的期权，不用重画），只变了美股夜盘时只重画美股图。 */
    _renderLight(data, changed) {
        this.data = data;
        if (changed.has('options') && !this.options) this._paintBoard();
        if (changed.has('us') && this.usChart) this.usChart.render(this.data.us, this.minute, this.focusKey, this.data._meta, this.size.uh);
    }

    load(showLoadingState = null) {
        this._renderMarketRef();
        return super.load(showLoadingState);
    }

    /**
     * 顶部市场概览（2026-11-02，同 A股盯盘的 _renderMarketRef）：整体情绪指标、全市场涨跌分布、涨跌停与炸板三块。
     * 跟顶部交易日走，随本页每次取数一起刷新（15 秒轮询与门铃）；各自去重在途请求，分钟统计带 ETag。
     * 停在某一分钟时三块都换成那一分钟的值（12-02 起同 A股盯盘，两页共用回看分钟时顶部也一致），整体情绪指标标题旁写那一分钟；
     * 画好后回看条重新对齐一次（标题多了分钟，「5天」下拉会右移）。
     */
    _renderMarketRef() {
        const ref = this.root && this.root.querySelector('.iow-market-ref');
        if (!ref) return;
        if (!this.refMood && window.MoodSummaryPanel && window.MoodSummaryPanel.create) {
            this.refMood = window.MoodSummaryPanel.create({
                getContainer: () => document.getElementById('iow-mood-summary'),
                daysKey: 'mood-summary-days-iow', trackKey: 'mood-summary-iow',
                getReplayMinute: () => this._marketAsOf(),
            });
        }
        if (!this.refOverview && window.MarketOverviewPanel && window.MarketOverviewPanel.mount) {
            this.refOverview = window.MarketOverviewPanel.mount(ref);
        }
        this._refAsOf = this._marketAsOf();
        const ctx = {getTradeDate: () => this.getTradeDateParam(), getReplayMinute: () => this._marketAsOf()};
        if (this.refMood) {
            this.refMood.render(ctx).then(() => this._paintHistoryToast())
                .catch((e) => console.error('[股指盯盘·整体情绪指标] 渲染失败:', e));
        }
        if (this.refOverview) this.refOverview.render(ctx);
    }

    /** 顶部市场概览看哪一分钟（同 A股盯盘的 _tableAsOf）：停在某一分钟时是那一分钟（HH:MM:00），跟随最新、演练时为空（取最新）。 */
    _marketAsOf() {
        return this.minute && !this.drilling && this.data && this.data.available ? `${this.minute}:00` : null;
    }

    startAutoRefresh() {
        super.startAutoRefresh();
        this._tabActive = true;
        setTimeout(this._onResize, 0);   // 隐藏期间图表宽度是 0，切回来要重新量
        this._readReview();   // 在 A股盯盘停到了某一分钟（或回到了实时）：本页跟过去
        this._paintHistoryToast();
        this._turnoverPoll(true);
    }

    stopAutoRefresh() {
        super.stopAutoRefresh();
        this._tabActive = false;
        this._paintHistoryToast();   // 切走本大 Tab 时收起回看条
        this._turnoverPoll(false);
    }

    /**
     * 全市场量能的 10 秒轮询（同 A股盯盘，按上次取数对齐）：A 股图只在整包有新内容时重画，不能只靠它带着取；
     * 不在盘中、演练、浏览器标签页在后台时这一轮跳过。
     */
    _turnoverPoll(on) {
        const fresh = this.turnover && this.turnover.fresh;
        if (fresh && on) fresh.arm(() => this._refreshTurnover());
        else if (fresh) fresh.disarm();
    }

    _refreshTurnover() {
        const live = !!(this.data && this.data.available && this.data.last_minute < '15:00') || this._usesStore();
        if (live && !this.drilling && !window.document.hidden && this.turnover) this.turnover.refresh();
    }

    render(data) {
        if (window.QP && data === window.QP.NOT_MODIFIED) return;   // 数据仓已经画过（或内容没变）
        if (!this._fromStore) this._storeSeq = null;                // 手上不再是数据仓的内容（历史日、直接取的整包）
        if (this.drilling) this._exitDrill(false);   // 演练中换了交易日或手动刷新：退出演练，按新数据显示
        const changedDay = !this.data || this.data.trade_date !== data.trade_date;
        this.data = data;
        if (changedDay) { this.minute = null; this.focusKey = null; this.options = null; }
        if (!data.available) {
            this.body.hidden = true;
            this.blank.hidden = false;
            const last = (data.days || [])[0];
            this.blank.textContent = `${data.trade_date} 暂无股指期权看盘数据` + (last ? `（最近有数据的是 ${last}）` : '');
            this._paintHistoryToast();
            return;
        }
        this.body.hidden = false;
        this.blank.hidden = true;
        this._paint();
        if (this._pendingLocate) this.locate(this._pendingLocate[0], this._pendingLocate[1]);
        this._readReview();   // 第一次打开本页、或切过来时整包还在路上：数据到了再跟上 A股盯盘停着的分钟
    }

    _axis() { return (this.data && this.data.axis) || []; }

    _current() { return this.minute || (this.data && this.data.last_minute) || null; }

    _breaks() {
        const out = {};
        (this.data.events || []).forEach((e) => {
            if (e.type !== 'box_break') return;
            out[e.subject] = out[e.subject] || {};
            out[e.subject][e.direction] = out[e.subject][e.direction] || e.minute;
        });
        return out;
    }

    _paint() {
        this._paintBoard();
        // 全市场量能跟着 A 股图摆：交易日、演练截止分钟（数据已截到这一分钟）、选中分钟要在画图之前给
        if (this.turnover) {
            this.turnover.setView({tradeDate: this.data.trade_date, asOf: this.drilling ? this.data.last_minute : null,
                                   selected: this.minute});
        }
        if (this.chart) this.chart.render(this.data, this.minute, this.focusKey, this.size.ah, this.size.av, this.options || this.data.options || []);
        if (this.usChart) this.usChart.render(this.data.us, this.minute, this.focusKey, this.data._meta, this.size.uh);
        this._paintFeed();
        this._paintMembers();
        if (this._marketAsOf() !== (this._refAsOf || null)) this._renderMarketRef();   // 换了所看的分钟：顶部三块立即换成那一分钟的
        this._paintHistoryToast();
    }

    /** 左栏事件流与卡片上的「详」。 */
    _paintFeed() {
        if (window.IndexOptionFeed) window.IndexOptionFeed.render(this.feed, this.data.events, this.filter, this.minute, this.focusKey, this.fresh);
        if (window.IndexOptionDetail) window.IndexOptionDetail.bindFeed(this.feed, this.data, this.options || this.data.options || []);
    }

    /** 标的表：所选分钟（跟随时是最后一分钟）的值；期权用所选分钟另取的（跟随时用整包里最新的）。 */
    _paintBoard() {
        const P = window.IndexOptionPanels;
        if (!P) return;
        const minute = this._current();
        P.renderBoard(this.board, this.data, this._axis().indexOf(minute), minute, this.options || this.data.options || [],
            this._breaks(), this.sort, this.pickedIndex, this._batchFlashing(minute));
    }

    /** 当天跟随最新（没选分钟、不在演练、数据还没到收盘）。 */
    _followLive() {
        return !this.minute && !this.drilling && this._usesStore() && this.data.last_minute < '15:00';
    }

    /**
     * 这一分钟权重股成批异动的标的 → 标的表那一行闪（{标的键: {dir, left}}）。跟随最新或演练时才闪，实时第一次画只记不闪。
     * 同一只标的同一分钟两个方向都有时（几乎不会）留后一条。
     */
    _batchFlashing(minute) {
        if (!this.batchFlash) return {};
        const day = this.data.trade_date;
        const keyOf = (e) => [day, e.parent, e.minute, e.direction].join('|');
        const hits = (this.data.events || []).filter((e) => e.type === 'weight_batch' && e.minute === minute && e.parent);
        const live = this._followLive();
        const left = this.batchFlash.update(hits.map(keyOf), {active: live || this.drilling, live});
        const out = {};
        hits.forEach((e) => { if (left[keyOf(e)]) out[e.parent] = {dir: e.direction, left: left[keyOf(e)]}; });
        return out;
    }

    /**
     * 右栏个股区：只画正在看的那个小 Tab（另一张不取数）。分钟是所选分钟（跟随时是最后一分钟），分钟或标的变了才重取（模块自己判断）；
     * 演练时分钟就是演练走到的那一分钟，接口只用那一分钟及以前的数据。
     *   - 异动权重股：这一分钟往前 15 分钟里异动过的权重股；这一分钟刚异动、权重够大的行闪约 20 秒（两张表都是，见 io_flash.js）；
     *   - 成分股涨速榜：所选标的的成分股，左栏选中的事件涉及的个股在表里标出。
     */
    _paintMembers() {
        // 当天跟随最新：请求不带分钟，在看的页面共用服务端同一份结果。flash：这一分钟刚异动的行该不该闪（跟随最新或演练）
        const followLive = this._followLive();
        const flash = followLive || this.drilling;
        if (this.stockTab === 'movers') {
            if (this.movers) this.movers.show({tradeDate: this.data.trade_date, minute: this._current(), followLive, flash});
            return;
        }
        if (!this.members || !this.pickedIndex) return;
        const D = window.IndexOptionDetail;
        const ev = this.focusKey ? this._eventByKey(this.focusKey) : null;
        this.members.show({tradeDate: this.data.trade_date, indexKey: this.pickedIndex, minute: this._current(), followLive, flash,
                           hitCodes: ev && D ? D.codesOf(ev) : []});
    }

    _loadStockTab() {
        try {
            return window.localStorage.getItem(IOW_STOCK_TAB_KEY) === 'members' ? 'members' : 'movers';
        } catch (e) { return 'movers'; }
    }

    /** 按当前小 Tab 显示对应的那张表、标出选中的按钮。 */
    _applyStockTab() {
        this.root.querySelectorAll('[data-iow-stock-tab]').forEach((btn) => {
            const on = btn.getAttribute('data-iow-stock-tab') === this.stockTab;
            btn.classList.toggle('active', on);
            btn.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        const movers = this.root.querySelector('[data-iow-movers]');
        const members = this.root.querySelector('[data-iow-members]');
        if (movers) movers.hidden = this.stockTab !== 'movers';
        if (members) members.hidden = this.stockTab !== 'members';
    }

    /** 切个股区的小 Tab：记在本机，画切过去的那张（另一张留着上次的内容，切回来时分钟变了会重取）。 */
    _setStockTab(tab) {
        if (tab !== 'movers' && tab !== 'members') return;
        if (tab === this.stockTab) return;
        this.stockTab = tab;
        try { window.localStorage.setItem(IOW_STOCK_TAB_KEY, tab); } catch (e) { /* 存不了只影响下次打开 */ }
        this._applyStockTab();
        if (this.data && this.data.available) this._paintMembers();
    }

    /** 点标的表的一行：成分股涨速榜切到这只标的（记在本机），个股区同时切到「成分股」小 Tab。 */
    _pickIndex(key) {
        const M = window.IndexOptionMembers;
        if (!M || M.INDEX_KEYS.indexOf(key) < 0) return;
        const changed = key !== this.pickedIndex;
        if (changed) {
            this.pickedIndex = key;
            M.savePick(key);
        }
        if (this.stockTab !== 'members') { this._setStockTab('members'); if (!changed) return; }
        if (changed && this.data && this.data.available) { this._paintBoard(); this._paintMembers(); }
    }

    /**
     * 回看条（2026-12-02 用户定：原标题行右边的「上一分钟 / 下一分钟」、回到实时与状态一并去掉，改用和 A股盯盘共用的那一条，
     * timeline_history_toast.js）：停到某一分钟时（当天实时、历史日都算，演练不算）从顶部吸顶区下沿弹出，位置同 A股盯盘——
     * 左沿紧挨整体情绪指标的「5天」下拉、右沿到那块的右沿；带分钟时间轴（点选、拖动松手选中，同在图上点那一分钟）、
     * 「上一分钟」「下一分钟」（到头变灰）、「回到实时」（按 Esc 也行）。时间轴两页都按 09:30～15:00 画，看起来是同一条。
     */
    _paintHistoryToast() {
        if (!this.historyToast && window.IntradayTimelineHistoryToast) {
            const mood = () => this.root.querySelector('#iow-mood-summary');
            this.historyToast = new window.IntradayTimelineHistoryToast.HistoryToast({
                onBack: () => this._followLatest(),
                onStep: (delta) => this._step(delta),
                onPick: (minute) => this._pick(String(minute).slice(0, 5), ''),
                dock: {anchor: () => { const m = mood(); return m && m.querySelector('.ms-days-select'); }, edge: mood}});
        }
        if (!this.historyToast) return;
        if (this._tabActive && this.data && this.data.available && this.minute && !this.drilling) {
            const last = this.data.last_minute;
            this.historyToast.show(`${this.minute}:00`, {prev: !!this._stepTarget(-1), next: !!this._stepTarget(1)},
                                   {points: this._axis().filter((t) => t <= last).map((t) => `${t}:00`)});
        } else {
            this.historyToast.hide();
        }
    }

    /**
     * 两页共用的回看分钟（2026-12-02 用户定，见 timeline_history_toast.js 文件头）：用户在本页选了分钟或回到实时时写，
     * 切到 A股盯盘时那一页跟到同一分钟。演练不写；跟着共用分钟走的那一下（_readReview）也不写，
     * 免得本页缺那一分钟数据、取了前一分钟时把共用的改掉。
     */
    _writeReview() {
        const R = window.IntradayTimelineHistoryToast;
        if (!R || !R.review || this.drilling || this._readingReview || !this.data || !this.data.trade_date) return;
        R.review.write(this.data.trade_date, this.minute, this.getTradeDateParam());
    }

    /**
     * 跟上共用的回看分钟（在 A股盯盘停到某一分钟或回到了实时，再切过来时）：本页在前台、有数据、不在演练时，共用的和本页的不一样就跟过去——
     * 有分钟就像在图上点了它一样选中（本页还没有那一分钟时取它之前最近的一分钟），没有就回到实时。切到前台时、每次画完整包后各调一次。
     */
    _readReview() {
        const R = window.IntradayTimelineHistoryToast;
        if (!R || !R.review || this._readingReview || !this._tabActive || this.drilling || !this.data || !this.data.available) return;
        const want = R.review.read(this.data.trade_date, this.getTradeDateParam());
        const mine = this.minute || null;
        if (want === undefined || want === mine) return;   // undefined：记的是别的交易日（本页数据还没换过来），等画好新数据再读
        const before = want ? this._axis().filter((t) => t <= want && t <= this.data.last_minute) : [];
        const target = before.length ? before[before.length - 1] : null;
        if (want && (!target || target === mine)) return;   // 本页没有更早的分钟，或已经停在能取到的那一分钟
        this._readingReview = true;
        try {
            if (target) this._pick(target, '');
            else this._followLatest();
        } finally {
            this._readingReview = false;
        }
    }

    /** 选中一分钟（点图、点事件卡片、回看条上点选或翻分钟、通知中心点过来）：停在这一分钟，点「回到实时」或按 Esc 才回到跟随
     *  （12-02 起同 A股盯盘，选到最新一分钟也停住，不再自动回到跟随）。``focusKey`` 是要选中的事件（'分钟|key'，'' 取消），
     *  ``scroll`` 时事件流滚到它（点图上的点、色带时）。分钟不在 A 股时间轴上（盘前的快讯、外盘）或还没到（横轴是整个交易时段）时
     *  保持当前分钟，只选中事件。 */
    _pick(minute, focusKey, scroll) {
        if (!this.data || !minute) return;
        if (this._axis().indexOf(minute) < 0 || minute > this.data.last_minute) minute = this.minute || this.data.last_minute;
        this.minute = minute;
        this._writeReview();   // A股盯盘切过来时停到同一分钟
        if (focusKey !== null && focusKey !== undefined) this.focusKey = focusKey || null;
        const ev = focusKey ? this._eventByKey(focusKey) : null;
        if (ev && window.IndexOptionFeed && !window.IndexOptionFeed.accepts(this.filter, ev)) {
            this._setFilter(this.root.querySelector('[data-iow-feed="all"]'));
        }
        this.feed.dataset.autoscroll = focusKey === null || focusKey === undefined || scroll ? '1' : '0';
        this._loadOptions(minute);
        this._paint();
    }

    async _loadOptions(minute) {
        const seq = ++this._optSeq;
        if (!this.minute) { this.options = null; return; }
        const url = `/api/index_option/options?trade_date=${encodeURIComponent(this.data.trade_date)}&minute=${minute}`;
        try {
            const rows = await window.QP.fetchJson(url);
            if (seq !== this._optSeq) return;
            this.options = Array.isArray(rows) ? rows : null;
            this._paint();
        } catch (e) {
            console.warn('股指期权：取所选分钟的平值期权失败', e);
        }
    }

    /** 回到实时：跟随最新一分钟、取消选中，事件流滚回顶部；A股盯盘也跟着回到实时（两页共用回看条，见 _writeReview）。 */
    _followLatest() {
        this.minute = null;
        this.focusKey = null;
        this.options = null;
        this._optSeq++;
        this._writeReview();
        this.feed.dataset.autoscroll = '0';
        if (this.data && this.data.available) this._paint();
        this.feed.scrollTop = 0;
    }

    /** 从当前分钟往前或往后挪一分钟（不越过数据实际到的那一分钟）；到头返回 null。 */
    _stepTarget(delta) {
        const axis = this._axis();
        if (!this.data || !this.data.available || !axis.length) return null;
        const last = axis.indexOf(this.data.last_minute);
        const end = last < 0 ? axis.length - 1 : last;
        const i = axis.indexOf(this._current());
        const next = (i < 0 ? end : i) + delta;
        return next >= 0 && next <= end && next !== i ? axis[next] : null;
    }

    /** 回看条上的「上一分钟 / 下一分钟」（时间轴获得焦点时 ← / →）：和在图上点那一分钟一样（标的表、成分股涨速榜换成那一分钟的）；到头不动。 */
    _step(delta) {
        const target = this._stepTarget(delta);
        if (target) this._pick(target, '');
    }

    _loadSize() {
        const size = {};
        Object.keys(IOW_SIZE).forEach((k) => { size[k] = IOW_SIZE[k].def; });
        try {
            const saved = JSON.parse(window.localStorage.getItem(IOW_SIZE_KEY) || '{}');
            Object.keys(size).forEach((k) => {
                const v = Number(saved[k]);
                if (v >= IOW_SIZE[k].min && v <= IOW_SIZE[k].max) size[k] = v;
            });
        } catch (e) { /* 读不到本机存储就用默认尺寸 */ }
        return size;
    }

    /** 按当前尺寸设走势图那一栏的宽度，刷新按钮上的数值与可用状态；高度在下次重画时生效。 */
    _applySize() {
        const charts = this.root.querySelector('[data-iow-charts]');
        if (charts) charts.style.flexBasis = `${this.size.w}px`;
        this.root.querySelectorAll('[data-iow-size-val]').forEach((el) => {
            el.textContent = String(this.size[el.getAttribute('data-iow-size-val')]);
        });
        this.root.querySelectorAll('[data-iow-size]').forEach((btn) => {
            const [k, step] = btn.getAttribute('data-iow-size').split(':');
            if (k === 'reset') {
                btn.disabled = Object.keys(IOW_SIZE).every((key) => this.size[key] === IOW_SIZE[key].def);
            } else {
                btn.disabled = Number(step) > 0 ? this.size[k] >= IOW_SIZE[k].max : this.size[k] <= IOW_SIZE[k].min;
            }
        });
    }

    _changeSize(btn) {
        const [k, step] = btn.getAttribute('data-iow-size').split(':');
        if (k === 'reset') {
            Object.keys(IOW_SIZE).forEach((key) => { this.size[key] = IOW_SIZE[key].def; });
        } else {
            const c = IOW_SIZE[k];
            this.size[k] = Math.max(c.min, Math.min(c.max, this.size[k] + Number(step) * c.step));
        }
        try { window.localStorage.setItem(IOW_SIZE_KEY, JSON.stringify(this.size)); } catch (e) { /* 存不了只影响下次打开 */ }
        this._applySize();
        if (this.data && this.data.available) this._paint();
        this._onResize();
    }

    _loadSort() {
        try {
            const saved = JSON.parse(window.localStorage.getItem(IOW_SORT_KEY) || 'null');
            if (saved && typeof saved.key === 'string' && (saved.dir === 1 || saved.dir === -1)) return saved;
        } catch (e) { /* 读不到就按默认顺序 */ }
        return null;
    }

    /** 标的表表头排序：降序 → 升序 → 取消，记在本机。 */
    _changeSort(key) {
        const now = this.sort && this.sort.key === key ? this.sort.dir : 0;
        this.sort = now === 0 ? {key, dir: -1} : (now === -1 ? {key, dir: 1} : null);
        try { window.localStorage.setItem(IOW_SORT_KEY, JSON.stringify(this.sort)); } catch (e) { /* 存不了只影响下次打开 */ }
        if (this.data && this.data.available) this._paint();
    }

    _onClick(event) {
        const sizeBtn = event.target.closest('[data-iow-size]');
        if (sizeBtn) { this._changeSize(sizeBtn); return; }
        const sortTh = event.target.closest('[data-iow-sort]');
        if (sortTh) { this._changeSort(sortTh.getAttribute('data-iow-sort')); return; }
        const stockTab = event.target.closest('[data-iow-stock-tab]');
        if (stockTab) { this._setStockTab(stockTab.getAttribute('data-iow-stock-tab')); return; }
        // 标的表的一行：切成分股涨速榜（点股名开 K 线、点问号看说明不算）
        const indexRow = event.target.closest('[data-iow-board] tr[data-iow-index]');
        if (indexRow && !event.target.closest('.stock-name-link, button, a')) {
            this._pickIndex(indexRow.getAttribute('data-iow-index'));
            return;
        }
        // 成批异动卡片上的「同一分钟另有 N 条同向信号」：展开或收起，只重画事件流（不算选中这张卡片）
        const fold = event.target.closest('[data-iow-fold]');
        if (fold && window.IndexOptionFeed) {
            const prevScroll = this.feed.scrollTop;
            window.IndexOptionFeed.toggleFold(fold.getAttribute('data-iow-fold'), fold.getAttribute('aria-expanded') === 'true');
            this.feed.dataset.autoscroll = '0';
            if (this.data && this.data.available) this._paintFeed();
            this.feed.scrollTop = prevScroll;
            return;
        }
        const play = event.target.closest('[data-iow-play]');
        if (play) {
            const ev = this._eventByKey(play.getAttribute('data-iow-play'));
            if (ev && this.voice) { this.voice.unlock(); this.voice.say(ev); }
            return;
        }
        const card = event.target.closest('[data-iow-ev]');
        if (card) {
            const key = card.getAttribute('data-iow-ev');
            const minute = card.getAttribute('data-iow-min');
            this._pick(minute, key, false);
            return;
        }
        const tab = event.target.closest('[data-iow-feed]');
        if (tab) {
            this._setFilter(tab);
            if (this.data && this.data.available) this._paint();
            return;
        }
        if (event.target.closest('[data-iow-drill-enter]')) this._enterDrill();
    }

    _setFilter(tab) {
        if (!tab) return;
        this.filter = tab.getAttribute('data-iow-feed');
        this.root.querySelectorAll('[data-iow-feed]').forEach((btn) => {
            const on = btn === tab;
            btn.classList.toggle('active', on);
            btn.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        this.feed.setAttribute('aria-labelledby', tab.id);
    }

    /** 进入轻量演练：停在所选分钟（跟随最新时停在开盘），点演练条上的「开始」才往前走。 */
    _enterDrill() {
        if (this.drilling || !this.drillBar || !this.data || !this.data.available) return;
        const axis = this._axis().slice();
        const start = this.minute || axis[0];
        this.drilling = true;
        this.drillDate = this.data.trade_date;
        this.drillSeen = null;
        if (this.voice) this.voice.stop();   // 停下正在读的实盘播报，演练自己的排队另算
        this.minute = null;
        this.focusKey = null;
        this.options = null;
        this._optSeq++;
        this._toggleDrill(true);
        this.drillBar.enter(axis, this.data.last_minute, start);
    }

    /** 演练取数：那一分钟盘中能看到的内容（后端按 as_of 截断）。自动前进时新出现的卡片闪一下并排队播，
     *  返回的 Promise 等重点播完才落定（演练条等它再走下一步）；拖动、上/下1分钟时清掉没播的，读落点那一分钟的。 */
    async _drillTo(t, reason) {
        if (!this.drilling || !t) return;
        const seq = ++this._drillSeq;
        const params = new URLSearchParams({trade_date: this.drillDate, as_of: t});
        let data;
        try {
            data = await window.QP.fetchJson(`${this.apiUrl}?${params.toString()}`);
        } catch (error) {
            if (seq === this._drillSeq) this._drillNote(`演练取数失败：${(error && error.message) || error}`, true);
            return;
        }
        if (seq !== this._drillSeq || !this.drilling) return;
        const keyOf = (e) => `${e.minute}|${e.key}`;
        const events = data.events || [];
        const fresh = new Set(this.drillSeen && reason === 'tick' ? events.map(keyOf).filter((k) => !this.drillSeen.has(k)) : []);
        this.drillSeen = new Set(events.map(keyOf));
        this.data = data;
        this._storeSeq = null;   // 手上是演练截断的包：退出演练时数据仓的内容要整页重画
        this.minute = null;
        this.options = null;
        this.fresh = fresh;
        this.feed.dataset.autoscroll = '0';
        this._paint();
        this.feed.scrollTop = 0;
        if (this.voice && !this.voice.on) this._drillNote('语音关着，在左下角通知中心打开');
        if (!this.speech || !this.voice.on) return;
        if (reason === 'tick') return this.speech.push(events.filter((e) => fresh.has(keyOf(e))), this.drillBar.idx);
        this.speech.clear();
        this.speech.push(events.filter((e) => e.minute === t), this.drillBar.idx);
    }

    /** 退出演练：停声音、收起演练条；``reload`` 时取回最新数据（演练期间轮询照常跳过，见 shouldAutoRefresh）。 */
    _exitDrill(reload = true) {
        if (!this.drilling) return;
        this.drilling = false;
        this._drillSeq++;
        this.fresh = null;
        this.drillBar.exit();
        if (this.speech) this.speech.clear();
        this._toggleDrill(false);
        if (reload) this.load(false);
    }

    /** 进出演练：演练条换下 A 股走势图标题行里的尺寸按钮与「轻量演练」（同 A股盯盘工具行，图的位置不变），退出时换回来。 */
    _toggleDrill(on) {
        const bar = this.root.querySelector('[data-iow-drillbar]');
        if (bar) bar.hidden = !on;
        const tools = this.root.querySelector('[data-iow-tools]');
        if (tools) tools.hidden = on;
    }

    /** 演练条上的提示（语音关着、取数失败）：写进演练条「已走完」那一格，演练条走下一步时自己换掉（同 A股盯盘的 _statusError）。 */
    _drillNote(text, error) {
        const el = this.root.querySelector('[data-iow-drillbar] [data-itl-drill-note]');
        if (!el) return;
        el.textContent = text;
        el.title = text;
        el.classList.toggle('is-error', !!error);
    }

    _eventByKey(key) {
        return ((this.data && this.data.events) || []).find((e) => `${e.minute}|${e.key}` === key) || null;
    }

    /** 正在播的那一句：写在事件流小 Tab 右边（放不下时截断，鼠标停上去看全句）。 */
    _paintVoiceNow(state, text) {
        const el = this.root.querySelector('[data-iow-voice-now]');
        if (!el) return;
        el.textContent = state === 'playing' ? `正在播：${text}` : '';
        el.title = el.textContent;
    }

    /** 通知中心的卡片点过来：选中那一分钟、那条事件（数据还没到就等第一次渲染后再选）。 */
    locate(minute, key) {
        if (!this.data || !this.data.available) { this._pendingLocate = [minute, key]; return; }
        this._pendingLocate = null;
        this._pick(minute, key, true);
    }

    destroy() {
        if (this.drilling) this._exitDrill(false);
        if (this._offMoodRef) this._offMoodRef();
        if (this._offStore) this._offStore();
        this._offStore = null;
        if (this.historyToast) this.historyToast.destroy();
        this.historyToast = null;
        if (this.turnover) this.turnover.dispose();
        super.destroy();
        window.removeEventListener('resize', this._onResize);
    }
}

window.IndexOptionTab = IndexOptionTab;
