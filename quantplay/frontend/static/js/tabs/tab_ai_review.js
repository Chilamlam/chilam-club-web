/**
 * AI 复盘工作台：自然日 × 固定时间位 × 模型/报告版本。
 * A 股与美股各有一个一级 Tab（AiReview / UsAiReview），各自只看本市场报告，
 * 日期条按本市场开市日由后端算好；两个实例共用同一套 DOM 结构（模板宏生成）。
 */
const AIR_WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const AIR_SETTINGS = {
    // 每份报告各自的字号与宽度（2026-10-17 用户定：去掉工作台统一的字号 / 宽度 / 上一份下一份工具条，
    // 由每份报告在自己版面里调），按报告类型记在本机；旧的统一设置（legacy）作为各报告的初始值。
    view: {
        key: 'airReportViewsV1',
        fs: {value: 22, min: 13, max: 40, step: 1, legacy: 'airWorkbenchFontPixels'},
        // 宽度与主线题材日报同一套规则：1040–2560、步长 80，0 表示满屏（加到最宽再加 = 满屏）
        w: {value: 1400, min: 1040, max: 2560, step: 80, legacy: 'airWorkbenchWidth'},
    },
    // 美股「AI复盘」（原「盘前情报」）自带日期条并记住所选日期；A 股 AI 解盘用全站 A 股交易日条（2026-10-17 用户定），不另记。
    date: {cn: 'airWorkbenchAnchorDate', us: 'airWorkbenchAnchorDateUs'},
    // 用户最后一次点选的报告类型（2026-10-18 用户定）：刷新与跳日期都恢复它；某天没有这份报告时临时显示别的，
    // 但不改记住的类型，跳到有这份报告的日期时自动回到它。
    activeReport: {cn: 'airActiveReportKey', us: 'airActiveReportKeyUs'},
    // 美股 AI复盘每天第一次进来（2026-12-02 用户定）：跳到最新日期，先开终极盘前一览，还没出就开节点时间线；
    // 当时盘前一览还没出的，等它出来后第一次进来再跳过去打开它（同日追加）。除这两次外，同一天再进来保留上次的日期、报告和阅读位置。
    // dayKey 记哪天（北京时间）已经做过第一次跳转，premarketKey 记哪天已经打开过最新日期的盘前一览。A 股跟全站交易日条走，不在此列。
    dailyLatest: {us: {dayKey: 'airDailyLatestDayUs', premarketKey: 'airDailyPremarketDayUs',
                       premarket: 'us_ultimate_premarket', fallback: 'us_node_timeline'}},
    // 美股盘前 V6 催化弹窗的字号比例（相对"催化"列正文；2026-09-27 用户要求可调）。
    briefPopScale: {key: 'airUsBriefPopScaleV1', steps: [0.8, 0.9, 1, 1.1, 1.2, 1.35, 1.5, 1.7, 1.9]},
    // 催化详情停靠卡片（2026-09-30）：与报告的间距、可用宽度的下限（放不下退回原生弹窗）与上限。
    briefDock: {gap: 16, minWidth: 360, maxWidth: 760},
    // 终极复盘右侧目录自己的字号与宽度（像素，2026-10-17 用户定：正文、目录各管各的；字号参照主线题材日报目录）。
    toc: {
        key: 'airUltimateTocV1',
        fs: {value: 16, min: 12, max: 24, step: 1},
        // 实际不会窄于「目录」标题那一行（标题 + 字号、宽度按钮），见 _applyToc
        w: {value: 380, min: 220, max: 640, step: 20},
    },
};
// 时间轴上的关键节点（2026-10-17 用户定）：不是报告、不可点，只帮读者对上一天的节奏。
// 美股（2026-11-05 改成 AI复盘时间轴）这条轴上的时刻一律是美东时间，节点名里写明。
const AIR_TIMELINE_MARKS = {
    cn: [{time: '09:15', label: '开盘'}, {time: '15:00', label: '收盘'}],
    us: [{time: '09:30', label: '美东开盘'}, {time: '16:00', label: '美东收盘'}],
};
// 固定入口卡（kind=timeline，2026-11-08 用户定：节点时间线从「主线跟踪」搬来）：不是某个时刻的报告，放在轴的最左、
// 用日历图标代替圆点、不显示时刻，和后面的报告之间用一道竖线隔开、不连虚线。轴放不下会换行，最左的位置不随报告多少移动。
const AIR_PINNED_KIND = 'timeline';
const AIR_CALENDAR_ICON = '<svg class="air-tl-cal" viewBox="0 0 16 16" aria-hidden="true" focusable="false">'
    + '<rect x="1.75" y="2.75" width="12.5" height="11.5" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/>'
    + '<path d="M1.75 6.25h12.5M5 1.25v3M11 1.25v3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>'
    + '<circle cx="5" cy="9" r="1" fill="currentColor"/><circle cx="8" cy="9" r="1" fill="currentColor"/>'
    + '<circle cx="11" cy="9" r="1" fill="currentColor"/><circle cx="5" cy="11.75" r="1" fill="currentColor"/>'
    + '<circle cx="8" cy="11.75" r="1" fill="currentColor"/></svg>';
/** 版本按钮放在报告顶栏里的报告（终极复盘类，渲染器声明了 data-air-view-slot 顶栏）。 */
const AIR_HEAD_VERSIONS = /ultimate|weekend_news/;
/** 版本按钮交给嵌入页画在它自己顶栏里的报告（2026-11-30 用户定：节点时间线同一天有两版时，版本按钮放在页面顶栏控件最右边，不单独占一行）。 */
const AIR_FRAME_VERSIONS = /mainline_timeline/;
const AIR_REPORT_COMPAT = `<style data-air-workbench-compat>
:host{display:block;width:100%;max-width:none;min-width:0;font-size:var(--air-workbench-fs,20px)}
:host(.air-report-host--dock){background:transparent}
.rv,.pmr{width:var(--air-w,1280px);max-width:none;min-width:0}
.pmr.pmr-v2{width:var(--air-w,1280px)!important;max-width:none!important}
.pmr-v2-pool,.pmr-v2-stock-card,.pmr-v2-bottom{width:100%}
.pmr-v2-directions{grid-template-columns:repeat(2,minmax(0,1fr))}
@media(max-width:1000px){.pmr-v2-directions{grid-template-columns:1fr}}
.rv-stocks{display:grid;grid-template-columns:minmax(0,1fr);gap:6px}
.rv table.rv-stock-table{table-layout:fixed;min-width:760px}
.rv table.rv-stock-table th:nth-child(1){width:176px}
.rv table.rv-stock-table th:nth-child(2){width:88px}
.rv table.rv-stock-table th:nth-child(3){width:148px}
.rv table.rv-stock-table th:nth-child(4),.rv table.rv-stock-table th:nth-child(5){width:88px}
.rv table.rv-stock-table th:last-child{width:auto}
.rv .jy-stock-heading{flex-wrap:wrap;white-space:normal}
.lk-stock{max-width:100%}.lk-stock span{overflow-wrap:anywhere}
.air-view{display:inline-flex;align-items:center;gap:4px;color:#7a8494;font:13px/1 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;white-space:nowrap;letter-spacing:0}
.air-view button{min-width:26px;height:24px;padding:0 6px;border:1px solid #dde2ea;border-radius:6px;background:#fff;color:#284a97;font:inherit;font-family:Menlo,Consolas,monospace;cursor:pointer}
.air-view button:hover{background:#e6ecf8}
.air-view .k{margin-right:2px}
.air-view .sep{width:1px;height:16px;background:#dde2ea;margin:0 4px}
.air-view input.v{width:4.6em;height:24px;padding:0 4px;border:1px solid #dde2ea;border-radius:6px;background:#fff;color:#17202c;font:inherit;font-family:Menlo,Consolas,monospace;text-align:center}
.air-view input.v:focus{outline:2px solid #284a97;outline-offset:0}
.page-head .cutoff .air-view,.brief-head-clock .air-view{display:flex;justify-content:flex-end;margin-top:8px}
.rv-why .air-view{float:right;margin:0 0 4px 16px}
.air-view-versions{display:inline-flex;align-items:center;gap:5px;margin-left:12px;padding-left:12px;border-left:1px solid var(--line,#dde2ea);font:13px/1 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;white-space:nowrap}
.air-view-versions[hidden]{display:none}
.air-view-versions .air-versions-label{color:var(--muted,#7a8494)}
.air-view-versions .air-node-version-list{display:inline-flex;gap:5px}
.air-view-versions .air-node-version{min-height:24px;padding:0 8px;border:1px solid var(--line,#dde2ea);border-radius:12px;background:var(--surface,#fff);color:var(--muted,#5b6472);font:inherit;cursor:pointer;white-space:nowrap}
.air-view-versions .air-node-version:hover{border-color:var(--accent,#284a97)}
.air-view-versions .air-node-version.selected{border-color:var(--accent,#284a97);background:var(--accent-soft,#e6ecf8);color:var(--accent,#284a97);font-weight:700}
.air-view-versions .air-version-flag{margin-left:5px;padding:0 5px;border:1px solid var(--line,#dde2ea);border-radius:8px;background:var(--surface,#fff);color:var(--muted,#7a8494);font-size:12px;font-weight:400;cursor:help}
.air-view-row{display:flex;justify-content:flex-end;padding:6px 8px 0}
</style>`;

class AiReviewTab extends BaseTab {
    constructor(tabName = 'AiReview', market = 'cn') {
        super(tabName, {apiUrl: '/api/ai_review/workbench', refreshInterval: 15000});
        this.market = market;
        this._rootSel = `#${tabName}-tab`;
        // 模板宏按市场生成 id 前缀：A 股沿用 air，美股为 air-us。
        this._idPrefix = market === 'us' ? 'air-us' : 'air';
        this._dateKey = AIR_SETTINGS.date[market] || AIR_SETTINGS.date.cn;
        this._activeReportKey = AIR_SETTINGS.activeReport[market] || AIR_SETTINGS.activeReport.cn;
        this.state = {
            anchorDate: this._usesGlobalDate() ? this._globalDate() : this._saved(this._dateKey, ''),
            activeKey: null,
            preferredKey: this._saved(this._activeReportKey, ''),
            reports: [],
            calendarDates: [],
            selections: {},
            views: this._loadViews(),
        };
        this._summarySequence = 0;
        this._detailSequence = 0;
        this._loadPromise = null;
        this._loadDate = null;
        this._detailCache = new Map();
        this._detailRequests = new Map();
        // 记录每个报告版本上一次看到的展示模板标记：盘前成品读时重画，
        // 详情缓存键要带上它，否则换了模板仍会命中旧 HTML。
        this._layoutByVersion = new Map();
        this._renderedPremarketIdentity = null;
        this._renderedPremarketHtml = null;
        this._renderedPremarketData = null;
        this._premarketSorts = {};
        this._dateSlider = null;
        this._dateWeekdayBound = false;
        this._frameMessagesBound = false;
        this._frameView = null;
        // 阅读区当前显示的是哪份报告（记阅读位置用，存取见 ai_review_scroll_memory.js）；加载中、提示、空态时为空
        this._scrollKey = '';
        this._scrollTimer = null;
        // 今天第一次进来、等目录回来后要挑的报告（AIR_SETTINGS.dailyLatest 那条）；用户先动了日期或报告就作废
        this._dailyLatest = null;
        // 正在看最新日期的盘前一览出没出（_probePremarket）；用户先动了日期或报告就作废
        this._premarketProbe = null;
        this._applyPalette();
        this._bind();
        this._applyDisplaySettings();
        const reader = document.querySelector(`${this._rootSel} .air-reader`);
        if (reader) reader.dataset.market = market;
    }

    /** A 股与美股已分开，A 股 AI 解盘直接对齐 A 股交易日，跟其他 A 股页面共用顶部交易日条（2026-10-17 用户定）。 */
    _usesGlobalDate() {
        return this.market === 'cn';
    }

    /** 全站交易日条当前值；「实时」交给后端按今天处理（周末、节假日回退到上一个交易日）。 */
    _globalDate() {
        const slider = window.globalDateSlider;
        const value = slider && typeof slider.getValue === 'function' ? slider.getValue() : '';
        return value && value !== '实时' ? value : '';
    }

    _todayText() {
        try {
            const parts = new Intl.DateTimeFormat('en', {
                timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
            }).formatToParts(new Date());
            const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
            return `${values.year}-${values.month}-${values.day}`;
        } catch (_) {
            return new Date().toISOString().slice(0, 10);
        }
    }

    _isLiveCnPremarket(report) {
        return Boolean(report && report.report_key === 'cn_premarket_brief'
            && String(report.anchor_date || '').slice(0, 10) === this._todayText());
    }

    shouldAutoRefresh() {
        const active = this.state.reports.find(
            (report) => report.report_key === this.state.activeKey,
        );
        // 美股盘前消息汇总出稿窗口的自动刷新随它 2026-11-21 停止生成一并删除（今天不再有这张卡）
        return this._isLiveCnPremarket(active);
    }

    /**
     * A股盘前纪要新版：报价由独立模块做局部刷新（约10秒），不能走整报告重载。
     * 这里只负责在渲染完成 / 切回 Tab / 切走 Tab 时起停它；新模块缺失时静默降级。
     */
    _unmountPremarketV2Quote() {
        if (window.PremarketV2Quote && typeof window.PremarketV2Quote.unmount === 'function') {
            window.PremarketV2Quote.unmount();
        }
        if (window.LinkageQuote && typeof window.LinkageQuote.unmount === 'function') {
            window.LinkageQuote.unmount();
        }
    }

    _mountPremarketV2Quote(identity, data) {
        this._unmountPremarketV2Quote();
        if (!data) return;
        const shadow = this._shadow();
        if (!shadow) return;
        const key = identity || this._renderedPremarketIdentity || '';
        if (data.report_key === 'cn_premarket_v2') {
            if (!window.PremarketV2Quote || typeof window.PremarketV2Quote.mount !== 'function') return;
            window.PremarketV2Quote.mount(shadow, `${key}|${data.report_version || ''}|${data.generated_at || ''}`);
            return;
        }
        // 美股→A股联动早报：同一套局部刷新，只回填题材表里的「今开盘 / 今收盘」两列。
        // anchor_date 就是该报告对应的 A 股交易日，报价日以它为准，不用候选池日期。
        if (data.report_key === 'us_to_cn_morning') {
            if (!window.LinkageQuote || typeof window.LinkageQuote.mount !== 'function') return;
            window.LinkageQuote.mount(shadow, {
                reportDate: data.anchor_date || '',
                reportVersion: data.report_version || '',
            });
        }
    }

    /**
     * 工作台高度 = 窗口高度 − 工作台上沿 − 下方页面留白，让整页刚好不能滚：顶部时间轴一直在原位，
     * 滚动只发生在报告正文与目录里（2026-10-26 用户报：原先固定扣 118px，整页还能多滚约 40px，时间轴被带着上移）。
     * 导航高度随窗口宽度换行变化，所以按实际位置量；本 Tab 隐藏时不量。
     */
    _fitPage() {
        const page = document.querySelector(`${this._rootSel} .air-page`);
        if (!page || !page.getClientRects().length) return;
        const rect = page.getBoundingClientRect();
        const container = page.closest('.container');
        const gap = container ? Math.max(0, container.getBoundingClientRect().bottom - rect.bottom) : 0;
        const height = Math.floor(window.innerHeight - (rect.top + window.scrollY) - gap);
        page.style.setProperty('--air-page-h', `${Math.max(560, height)}px`);
        // 阅读区高度跟着变了，报告里吸顶目录的最大高度（--air-host-h）同步更新
        const host = document.getElementById(`${this._idPrefix}-report-host`);
        if (host && host.clientHeight > 0) host.style.setProperty('--air-host-h', `${host.clientHeight}px`);
    }

    /** 主控制器每次切进本 Tab（含刷新页面落在本 Tab）都先调 startAutoRefresh，再决定复用还是 load。 */
    startAutoRefresh() {
        this._armDailyLatest();
        super.startAutoRefresh();
        this._fitPage();
        this._restoreScrollOnShow();
        if (this._renderedPremarketIdentity) {
            this._mountPremarketV2Quote(this._renderedPremarketIdentity, this._renderedPremarketData);
        }
    }

    stopAutoRefresh() {
        super.stopAutoRefresh();
        this._unmountPremarketV2Quote();
        // 切去别的 Tab 前当场记一次：滚动记录有 200ms 节流，Tab 隐藏后就量不到了
        this._recordScroll();
    }

    /**
     * 今天第一次进本 Tab：丢掉记住的日期，让后端按今天给出最新日期（今天不在日期条上时回退到更早的最近一天），
     * 报告等目录回来后由 _pickDailyLatestReport 挑；当场记下今天已跳过。
     * 今天已经跳过、但还没打开过最新日期的盘前一览：先看一眼它出没出（_probePremarket），出了才跳，没出保留现场。
     */
    _armDailyLatest() {
        const rule = AIR_SETTINGS.dailyLatest[this.market];
        if (!rule || this._usesGlobalDate()) return;
        const today = this._todayText();
        if (this._saved(rule.dayKey, '') !== today) {
            this._save(rule.dayKey, today);
            this._premarketProbe = null;
            this._dailyLatest = rule;
            this.state.anchorDate = '';
        } else if (!this._dailyLatest && this._saved(rule.premarketKey, '') !== today) {
            this._probePremarket(rule);
        }
    }

    /** 跳最新日期时不复用切走前的旧目录，一定重新取。 */
    canReuseOnReturn() {
        return !this._dailyLatest && super.canReuseOnReturn();
    }

    /** 最新日期先开盘前一览，没出开节点时间线，记成选中的报告类型；都没有就按原来的默认。 */
    _pickDailyLatestReport() {
        const rule = this._dailyLatest;
        this._dailyLatest = null;
        const ready = (key) => this.state.reports.some((item) => item.report_key === key && !this._isPlaceholder(item));
        if (ready(rule.premarket)) {
            this._remember(rule.premarket);
            this._save(rule.premarketKey, this._todayText());
        } else if (ready(rule.fallback)) {
            this._remember(rule.fallback);
        }
    }

    /**
     * 另取一份最新日期的目录（不动当前显示），盘前一览出了就换成它并打开盘前一览；没出、取失败或用户这期间动了日期或报告就什么都不做。
     * 切进来时按旧日期发出的目录与正文请求随之作废，不会回头盖掉。
     */
    async _probePremarket(rule) {
        if (window.qpGuestRestrictionsActive) return;
        const token = {};
        this._premarketProbe = token;
        let data = null;
        try {
            data = await this._fetchWorkbenchJson(
                `/api/ai_review/workbench?${new URLSearchParams({market: this.market})}`, {cache: 'no-store'});
        } catch (_) {
            data = null;
        }
        if (this._premarketProbe !== token) return;
        this._premarketProbe = null;
        const reports = Array.isArray(data && data.reports) ? data.reports : [];
        if (!reports.some((item) => item.report_key === rule.premarket && !this._isPlaceholder(item))) return;
        this._summarySequence += 1;
        this._detailSequence += 1;
        this._dailyLatest = rule;
        this._renderSummary(data);
    }

    /**
     * 用户自己先动了日期或报告：不再替他挑报告、也不再跳去盘前一览。打断的是今天第一次跳转的，今天就不再自动跳
     * （否则下次进来又被拉去盘前一览）；只是打断「看一眼盘前一览出没出」的，下次进来照常再看。
     */
    _cancelDailyLatest() {
        if (this._dailyLatest) this._save(this._dailyLatest.premarketKey, this._todayText());
        this._dailyLatest = null;
        this._premarketProbe = null;
    }

    /** 用户自己在最新日期点开了盘前一览：今天不用再替他跳。 */
    _notePremarketOpened(key) {
        const rule = AIR_SETTINGS.dailyLatest[this.market];
        const dates = this.state.calendarDates || [];
        if (rule && key === rule.premarket && dates.length && this.state.anchorDate === dates[dates.length - 1]) {
            this._save(rule.premarketKey, this._todayText());
        }
    }

    destroy() {
        this._unmountPremarketV2Quote();
        if (typeof super.destroy === 'function') super.destroy();
    }

    _saved(key, fallback) {
        try { return localStorage.getItem(key) || fallback; } catch (_) { return fallback; }
    }

    _save(key, value) {
        try { localStorage.setItem(key, String(value)); } catch (_) { /* 无痕模式降级 */ }
    }

    _savedNumber(key, fallback) {
        const raw = this._saved(key, '');
        if (raw === '') return fallback;
        const value = Number(raw);
        return Number.isFinite(value) ? value : fallback;
    }

    _applyPalette() {
        const root = document.querySelector(`${this._rootSel} .air-page`);
        if (!root || !window.QP || typeof window.QP.c !== 'function') return;
        const c = (name) => window.QP.c(name);
        const colors = {
            '--air-brand-soft': c('ORANGE_0'), '--air-panel': c('WHITE'),
            '--air-soft': c('GREY_1'), '--air-line': c('GREY_2'),
            '--air-line-strong': c('GREY_4'), '--air-text': c('BLACK'),
            '--air-text-2': c('GREY_PURPLE_8'), '--air-muted': c('GREY_8'),
            '--air-cn': c('RED_WINE_DARK'), '--air-cn-soft': c('RED_0'),
            '--air-us': c('BLUE_HEAVY'), '--air-us-soft': c('BLUE_0'),
            '--air-warn': c('YELLOW_HEAVY'), '--air-success': c('GREEN_HEAVY'),
        };
        Object.entries(colors).forEach(([key, value]) => root.style.setProperty(key, value));
    }

    _bind() {
        const root = document.querySelector(this._rootSel);
        if (!root) return;
        window.addEventListener('resize', () => this._fitPage());
        // 读者滚动正文时记下位置；嵌入报告页（iframe）自己滚，加载完由 _enterFrame 另挂
        const host = document.getElementById(`${this._idPrefix}-report-host`);
        if (host) host.addEventListener('scroll', () => this._scheduleScrollRecord(), {passive: true});
        root.addEventListener('click', (event) => {
            const version = event.target.closest('[data-air-report-version]');
            if (version) {
                event.stopPropagation();
                this._selectVersion(
                    version.dataset.airReportVersion,
                    version.dataset.airVersion,
                );
                return;
            }
            const model = event.target.closest('[data-air-report-model]');
            if (model) {
                event.stopPropagation();
                this._selectModel(model.dataset.airReportModel, model.dataset.airModel);
                return;
            }
            const node = event.target.closest('[data-air-report-key]');
            if (node) { this._activate(node.dataset.airReportKey); return; }
        });
        root.addEventListener('keydown', (event) => {
            if (event.target.closest('button')) return;
            const node = event.target.closest('[data-air-report-key]');
            if (node && (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault();
                this._activate(node.dataset.airReportKey);
            }
        });
    }

    async load(showLoadingState = null) {
        if (this._loadPromise && this._loadDate === this.state.anchorDate) return this._loadPromise;
        const active = this.state.reports.find((item) => item.report_key === this.state.activeKey);
        const request = showLoadingState === false && this._isLiveCnPremarket(active)
            ? this._loadActiveReport() : this._loadOnce(showLoadingState);
        this._loadPromise = request;
        this._loadDate = this.state.anchorDate;
        try {
            return await request;
        } finally {
            if (this._loadPromise === request) this._loadPromise = null;
        }
    }

    async _fetchWorkbenchJson(url, options) {
        const controller = new AbortController();
        let timer;
        const timeout = new Promise((resolve, reject) => {
            timer = setTimeout(() => {
                reject(Object.assign(new Error('报告请求超时'), {timeout: true}));
                controller.abort();
            }, 30000);
        });
        try {
            return await Promise.race([
                QP.fetchJson(url, {...options, signal: controller.signal}), timeout,
            ]);
        } finally {
            clearTimeout(timer);
        }
    }

    async _loadOnce() {
        const sequence = ++this._summarySequence;
        if (this._usesGlobalDate()) {
            const date = this._globalDate();
            if (date !== this._requestedGlobalDate) {
                // 切日期立即使旧正文请求失效，避免新目录返回前旧正文抢先覆盖阅读区。
                if (this._requestedGlobalDate !== undefined) {
                    this._detailSequence += 1;
                    this._renderReaderLoading();
                }
                this._requestedGlobalDate = date;
            }
            this.state.anchorDate = date;
        }
        if (window.qpGuestRestrictionsActive && window.qpGuestMaxDate
                && (!this.state.anchorDate
                    || this.state.anchorDate > window.qpGuestMaxDate
                    || (window.qpGuestMinDate && this.state.anchorDate < window.qpGuestMinDate))) {
            this.state.anchorDate = window.qpGuestMaxDate;
        }
        const params = new URLSearchParams({market: this.market});
        if (this.state.anchorDate) {
            params.set('anchor_date', this.state.anchorDate);
            params.set('trade_date', this.state.anchorDate);
        }
        try {
            const data = await this._fetchWorkbenchJson(
                `/api/ai_review/workbench?${params}`,
                {cache: 'no-store'},
            );
            if (sequence !== this._summarySequence) return false;
            this._renderSummary(data || {});
            return true;
        } catch (error) {
            if (sequence !== this._summarySequence) return false;
            this._renderFatal(error && error.guestLimited
                ? '当前账号无权读取该日期的报告，请检查登录状态或选择可访问日期'
                : error && error.timeout ? '报告目录加载超时，请切换日期重试'
                : '加载 AI 复盘目录失败，请稍后再试');
            return false;
        }
    }

    _renderSummary(data) {
        this.state.anchorDate = data.anchor_date || this.state.anchorDate;
        this.state.reports = Array.isArray(data.reports) ? data.reports : [];
        // 日期条可选日期由后端按「今天 / A股或美股交易日 / 确有报告」算好，前端不再自行推算。
        this.state.calendarDates = Array.isArray(data.calendar_dates) ? data.calendar_dates : [];
        this._syncSelections();
        if (this._dailyLatest) this._pickDailyLatestReport();
        if (!this._usesGlobalDate()) {
            this._save(this._dateKey, this.state.anchorDate);
            this._setupDateSlider(this.state.calendarDates, this.state.anchorDate);
        }
        this._renderDirectory();
    }

    _syncSelections() {
        this.state.reports.forEach((report) => {
            const saved = this.state.selections[report.report_key] || {};
            const model = (report.models || []).find((item) => item.key === saved.modelKey)
                || (report.models || []).find((item) => item.key === report.model_key)
                || (report.models || [])[0];
            if (!model) return;
            const versions = model.versions || [];
            let version = null;
            if (saved.userPicked) {
                // 用户亲手切过版本：同一天精确匹配版本，跨天优先按模型名匹配（如手动切去看 DeepSeek），
                // 当天没有该模型时临时回退到后端默认优先版（如 Neon），且不覆写用户偏好。
                if (saved.anchorDate && saved.anchorDate === report.anchor_date) {
                    version = versions.find((item) => String(item.report_version) === String(saved.reportVersion));
                }
                if (!version && saved.modelGroup) {
                    version = versions.find((item) => item.model_group === saved.modelGroup);
                }
                if (!version && !saved.modelGroup) {
                    version = versions.find((item) => String(item.report_version) === String(saved.reportVersion));
                }
            }
            if (!version) version = versions[0] || null;
            report.model_key = model.key;
            report.model_label = model.label;
            report.versions = versions;
            report.report_version = version ? version.report_version : null;
            report.generated_at = version ? version.generated_at : model.latest_generated_at;
            report.status = model.key === 'v2-demo'
                ? 'demo' : this._isBackfilled(report) ? 'backfilled' : 'ready';
        });
    }

    _setupDateSlider(dates, selected) {
        if (!this._dateSlider) {
            this._dateSlider = new DateSlider(`${this._idPrefix}-date-slider`, {
                storageKey: this._dateKey,
                defaultValue: selected,
                latestLabel: '最新',
                guard: (value) => this._guestDateGuard(value),
                onChange: (value) => this._selectDate(value, false),
            });
        }
        this._dateSlider.setDateOptions(dates);
        this._dateSlider.setValue(selected, false);
        if (!this._dateWeekdayBound && this._dateSlider.input) {
            this._dateSlider.input.addEventListener('input', () => {
                this._renderDateWeekday(this._dateSlider.getValue());
            });
            this._dateWeekdayBound = true;
        }
        this._renderDateWeekday(selected);
    }

    _renderDateWeekday(value) {
        const valueEl = document.querySelector(`${this._rootSel} #${this._idPrefix}-date-slider-value`);
        if (!valueEl || !valueEl.parentNode) return;
        let weekday = valueEl.parentNode.querySelector('[data-air-date-weekday]');
        if (!weekday) {
            weekday = document.createElement('span');
            weekday.className = 'air-date-weekday';
            weekday.dataset.airDateWeekday = 'true';
            valueEl.parentNode.insertBefore(weekday, valueEl.nextSibling);
        }
        const parsed = value ? this._parseDate(value) : null;
        weekday.textContent = parsed ? AIR_WEEKDAYS[parsed.getDay()] : '';
    }

    _parseDate(value) {
        const [year, month, day] = String(value).split('-').map(Number);
        return new Date(year, month - 1, day, 12);
    }

    _selectDate(value, syncSlider) {
        if (!value || value === this.state.anchorDate) return;
        const blocked = this._guestDateGuard(value);
        if (blocked) {
            if (window.showQpToast) window.showQpToast(blocked.message);
            return;
        }
        this._cancelDailyLatest();
        this.state.anchorDate = value;
        // 切日期立即使旧正文请求失效，避免新目录返回前旧正文抢先覆盖阅读区。
        this._detailSequence += 1;
        this._renderReaderLoading();
        // 日期切换时优先恢复用户记住的报告类型；新日期没有它时 _renderDirectory 临时回退，
        // 记住的类型不变，再跳到有它的日期会自动回来。
        this._save(this._dateKey, value);
        this._renderDateWeekday(value);
        if (syncSlider && this._dateSlider) this._dateSlider.setValue(value, false);
        this.load();
    }

    _guestDateGuard(value) {
        if (!window.qpGuestRestrictionsActive) return null;
        if (window.qpGuestMaxDate && value > window.qpGuestMaxDate) {
            return {blocked: true, message: '最新数据仅供小圈会员使用'};
        }
        if (window.qpGuestMinDate && value < window.qpGuestMinDate) {
            return {blocked: true, message: '全量历史数据仅供小圈会员使用'};
        }
        return null;
    }

    _filteredReports() {
        const reports = this.state.reports;
        // 时间位可调整，展示顺序按时刻稳定排序，不依赖注册表的历史位置。
        // sort_time（2026-11-22）：周一挂的上周末消息一览显示「周日 18:00」，按它排在盘前几张卡前面
        return reports.slice().sort((left, right) => String(left.sort_time || left.slot_time || '')
            .localeCompare(String(right.sort_time || right.slot_time || '')));
    }

    _renderDirectory() {
        const reports = this._filteredReports();
        const readableReports = reports.filter((item) => !this._isPlaceholder(item));
        const timeline = document.querySelector(`${this._rootSel} [data-air-timeline]`);
        if (!reports.length) {
            this.state.activeKey = null;
            if (timeline) timeline.innerHTML = '<div class="air-strip-empty">当前日期没有报告，可以切换日期查看。</div>';
            this._renderEmptyReader();
            return;
        }
        const readable = (key) => Boolean(key) && readableReports.some((item) => item.report_key === key);
        // 一天几份的报告（题材深度解析，键是「类型:报告 id」）换了日期 id 就不同：记住的是这一类，就打开这天的第一份
        const preferred = this.state.preferredKey;
        const kin = preferred ? readableReports.find((item) => this._reportFamily(item.report_key) === this._reportFamily(preferred)) : null;
        if (readable(preferred)) this.state.activeKey = preferred;
        else if (kin) this.state.activeKey = kin.report_key;
        else if (!readable(this.state.activeKey)) {
            // 没点选过时默认第一份报告；固定入口（节点时间线）只在用户点过它、或当天只有它时才默认打开
            const first = readableReports.find((item) => item.kind !== AIR_PINNED_KIND) || readableReports[0];
            this.state.activeKey = first ? first.report_key : null;
        }
        if (timeline) timeline.innerHTML = this._timelineHtml(reports);
        this._renderVersions(readableReports);
        this._applyDisplaySettings();
        if (this.state.activeKey) this._loadActiveReport();
        else this._renderEmptyReader();
    }

    _versionButtonsHtml(item) {
        const versions = [...(item.versions || [])].sort(
            (a, b) => String(a.generated_at || '').localeCompare(String(b.generated_at || '')));
        return versions.map((version) => {
            const head = version.display_label
                ? this._escape(version.display_label)
                : `${this._versionLabel(version.report_version)}${version.note ? ` · ${this._escape(version.note)}` : ''}`;
            return `<button type="button" class="air-node-version${String(version.report_version) === String(item.report_version) ? ' selected' : ''}"`
                + ` data-air-report-version="${this._escape(item.report_key)}" data-air-version="${this._escape(version.report_version)}">`
                + `${head}`
                + ` · ${this._time(version.generated_at)}`
                // 材料包不干净（隔天补建等，2026-11-14）：灰色小标签，悬停看原因
                + `${version.pack_flag ? `<span class="air-version-flag" title="${this._escape(version.pack_note || version.pack_flag)}">${this._escape(version.pack_flag)}</span>` : ''}</button>`;
        }).join('');
    }

    /** 报告卡片与关键节点（开盘 / 收盘）按时刻合并成一条轴；同一时刻关键节点排在报告前面。固定入口卡放最左，后面一道竖线。 */
    _timelineHtml(reports) {
        const pinned = reports.filter((item) => item.kind === AIR_PINNED_KIND);
        const marks = (AIR_TIMELINE_MARKS[this.market] || []).map((mark) => ({time: mark.time, html: (
            `<div class="air-tl-mark" role="listitem" aria-label="${this._escape(`${mark.time} ${mark.label}`)}">`
            + `<span class="air-tl-mark-time">${this._escape(mark.time)}</span>${this._escape(mark.label)}</div>`), order: 0}));
        const nodes = reports.filter((item) => item.kind !== AIR_PINNED_KIND)
            .map((item) => ({time: String(item.sort_time || item.slot_time || ''), html: this._nodeHtml(item), order: 1}));
        const axis = marks.concat(nodes)
            .sort((left, right) => left.time.localeCompare(right.time) || left.order - right.order)
            .map((entry) => entry.html).join('');
        if (!pinned.length) return axis;
        return pinned.map((item) => this._nodeHtml(item)).join('') + '<span class="air-tl-sep" aria-hidden="true"></span>' + axis;
    }

    /** 不可点开的占位卡片：今天待生成（pending）、未生成（missing）、美股休市（closed）、开发中（planned）。 */
    _isPlaceholder(item) {
        return ['pending', 'missing', 'closed', 'planned'].includes(item && item.status);
    }

    _nodeHtml(item) {
        const active = item.report_key === this.state.activeKey;
        const pending = this._isPlaceholder(item);
        // 2026-10-18 用户定：卡片不放问号（点进去就知道是什么），用途放到悬停提示；
        // 语料卡（kind=corpus）灰底、右上灰字「语料」，终极复盘（kind=ultimate）标题酒红，让人一眼知道主要看哪几份
        const hover = item.purpose ? `${item.title}：${item.purpose}` : item.title;
        const kind = item.kind ? ` data-kind="${this._escape(item.kind)}"` : '';
        return `<div class="air-tl${active ? ' active' : ''}" role="listitem"`
            + ` data-air-report-key="${this._escape(item.report_key)}" data-market="${this._escape(item.market)}"`
            + ` data-status="${this._escape(item.status)}"${kind}`
            + `${pending ? ' aria-disabled="true"' : ` tabindex="0" aria-current="${active}"`}`
            + ` title="${this._escape(hover)}">`
            + `<span class="air-tl-head">${item.kind === AIR_PINNED_KIND ? AIR_CALENDAR_ICON
                : `<span class="air-tl-dot" aria-hidden="true"></span><span class="air-tl-time">${this._escape(item.slot_time)}</span>`}`
            + `<span class="air-tl-name">${this._escape(item.short_title || item.title)}</span>`
            + `${item.kind === 'corpus' ? '<span class="air-tl-kind">语料</span>' : ''}</span>`
            + `<span class="air-tl-gen">${this._escape(this._generatedLabel(item))}</span></div>`;
    }

    _generatedLabel(item) {
        if (item.status === 'pending') return '暂未生成';
        if (item.status === 'missing') return '未生成';
        if (item.status === 'closed') return '美股休市';
        if (item.status === 'planned') return '开发中';
        if (!item.generated_at) return '--:-- 生成';
        if (item.status === 'demo') return `开发中 · ${this._time(item.generated_at)}生成`;
        if (this._isBackfilled(item)) {
            const match = String(item.generated_at).match(/^\d{4}-(\d{2})-(\d{2})\s+(\d{2}:\d{2})/);
            return match ? `${Number(match[1])}/${Number(match[2])} ${match[3]}生成` : `${this._time(item.generated_at)}生成`;
        }
        return `${this._time(item.generated_at)}生成`;
    }

    _versionLabel(value) {
        // 版本标签规则（2026-09-11 用户反馈：c-v1 显示成 "V1"、news-deepseek-v2 直接显示原始名，
        // 导致新旧两版分不清）。统一约定：
        //   c-v1 / d-v1 …    → C-V1 / D-V1（单字母就是结构代，必须留在版本号开头）
        //   news-deepseek-v2 → V2（媒体/厂商前缀不入标签）
        //   纯数字            → V<数字>
        //   其他              → 原样显示
        // 2026-09-15 用户反馈：字母要加在版本号上，不是加在卡片标题后面——D 系落在
        // "-v数字" 那条通用规则里会退化成 "V1"，跟 C 系历史版分不出来。这里统一成
        // 跟报告页头徽标一样的 C-V1 / D-V1 写法。
        const raw = String(value || '').trim();
        if (!raw) return '版本';
        const research = raw.match(/^d-v(\d+)-research$/i);
        if (research) return `深挖 V${research[1]}`;
        // 催化分级测试版（2026-10-01）：不能落进"-vN"通用规则显示成"V2"，会与正式版本号混淆。
        if (/^d-v6-catalyst-v\d+$/i.test(raw)) return '催化分级测试版';
        if (/^\d+$/.test(raw)) return `V${raw}`;
        const series = raw.match(/^([a-z])-v(\d+)$/i);
        if (series) return `${series[1].toUpperCase()}-V${series[2]}`;
        const suffix = raw.match(/-v(\d+)$/i);
        if (suffix) return `V${suffix[1]}`;
        return this._escape(raw);
    }

    _isBackfilled(item) {
        const generatedDay = String(item.generated_at || '').slice(0, 10);
        return Boolean(generatedDay && generatedDay !== item.anchor_date);
    }

    _time(value) {
        return (String(value || '').match(/(\d{2}:\d{2})(?::\d{2})?/) || [])[1] || '--:--';
    }

    _activate(key) {
        const report = this.state.reports.find((item) => item.report_key === key);
        if (!report || this._isPlaceholder(report)) return;
        this._remember(key);
        this._renderDirectory();
    }

    /** 用户亲手点选的报告类型才记住；日期缺这份报告时的临时回退不经过这里。 */
    _remember(key) {
        this._cancelDailyLatest();
        this._notePremarketOpened(key);
        this.state.activeKey = key;
        this.state.preferredKey = key;
        this._save(this._activeReportKey, key);
    }

    _selectModel(reportKey, modelKey) {
        const report = this.state.reports.find((item) => item.report_key === reportKey);
        const model = report && (report.models || []).find((item) => item.key === modelKey);
        if (!report || !model) return;
        report.model_key = model.key;
        report.model_label = model.label;
        report.versions = model.versions || [];
        const latest = report.versions[0] || {};
        report.report_version = latest.report_version || null;
        report.generated_at = latest.generated_at || model.latest_generated_at;
        report.status = model.key === 'v2-demo'
            ? 'demo' : this._isBackfilled(report) ? 'backfilled' : 'ready';
        this.state.selections[reportKey] = {modelKey, reportVersion: report.report_version};
        this._remember(reportKey);
        this._renderDirectory();
    }

    _selectVersion(reportKey, versionValue) {
        const report = this.state.reports.find((item) => item.report_key === reportKey);
        const version = report && (report.versions || []).find(
            (item) => String(item.report_version) === String(versionValue),
        );
        if (!report || !version) return;
        report.report_version = version.report_version;
        report.generated_at = version.generated_at;
        report.status = report.model_key === 'v2-demo'
            ? 'demo' : this._isBackfilled(report) ? 'backfilled' : 'ready';
        this.state.selections[reportKey] = {
            modelKey: report.model_key,
            reportVersion: report.report_version,
            modelGroup: version.model_group || '',
            anchorDate: report.anchor_date || this.state.anchorDate || '',
            userPicked: true,
        };
        this._remember(reportKey);
        this._renderDirectory();
    }

    /**
     * 版本小按钮（2026-10-17）：只有一个版本时不显示；按生成时间从早到晚排。
     * 终极复盘类报告（盘前、午间、收盘、周末消息一览，A 股与美股）放进报告自己的顶栏、宽度控件右边（2026-11-12 用户定：
     * 正式版与 Opus 版在标题行就能切换）；节点时间线是 iframe 嵌入的页面，把版本清单发给它、由它画在自己的顶栏里（2026-11-30）；
     * 其他报告仍是正文上方单独一行。报告每次重画后都要再调一次，顶栏里的位置才会填上。
     */
    _renderVersions(reports) {
        const row = document.querySelector(`${this._rootSel} [data-air-versions]`);
        const report = (reports || []).find((item) => item.report_key === this.state.activeKey);
        const many = Boolean(report && (report.versions || []).length > 1);
        const html = many
            ? `<span class="air-versions-label">版本</span><span class="air-node-version-list">${this._versionButtonsHtml(report)}</span>` : '';
        const inReport = Boolean(report && AIR_HEAD_VERSIONS.test(report.report_key));
        const host = document.getElementById(`${this._idPrefix}-report-host`);
        const slot = host && host.shadowRoot ? host.shadowRoot.querySelector('[data-air-view-versions]') : null;
        if (slot) {
            slot.hidden = !(inReport && many);
            slot.innerHTML = inReport ? html : '';
        }
        const inFrame = Boolean(report && AIR_FRAME_VERSIONS.test(report.report_key));
        this._sendFrameVersions(inFrame ? report : null);
        if (!row) return;
        row.hidden = inReport || inFrame || !many;
        row.innerHTML = inReport || inFrame ? '' : html;
    }

    /** 嵌入页自己画版本按钮（节点时间线）：把版本清单发过去，页面每次加载完再补发一次；只有一版时发空清单，页面就不显示。 */
    _sendFrameVersions(report) {
        const versions = report ? [...(report.versions || [])].sort(
            (a, b) => String(a.generated_at || '').localeCompare(String(b.generated_at || ''))) : [];
        this._frameVersions = report ? {
            type: 'air:versions',
            items: versions.length > 1 ? versions.map((version) => ({
                value: String(version.report_version),
                label: `${version.display_label || `${this._versionLabel(version.report_version)}${version.note ? ` · ${version.note}` : ''}`}`
                    + ` · ${this._time(version.generated_at)}`,
                selected: String(version.report_version) === String(report.report_version),
            })) : [],
        } : null;
        const frame = this._currentFrame();
        if (this._frameVersions && frame && frame.contentWindow) frame.contentWindow.postMessage(this._frameVersions, window.location.origin);
    }

    _reportIdentity(report) {
        if (!report) return '';
        return [report.anchor_date, report.report_key, report.model_key, report.report_version]
            .map((value) => (value === null || value === undefined ? '' : String(value)))
            .join('|');
    }

    _detailKey(report) {
        const fields = [report.anchor_date, report.report_key, report.model_key, report.report_version];
        // 同一版本号会原地更新的报告：带上生成时刻，更新后不命中旧缓存（节点时间线 21:10 随终极复盘再生成一次）
        // 美股节点时间线（2026-11-22）同理：先写程序底稿、Gemini 写完原地覆盖
        // 题材深度解析重发时也是同一个报告 id 原地覆盖
        if (['us_premarket_news_summary', 'cn_mainline_timeline', 'us_node_timeline', 'cn_theme_deep']
            .includes(this._reportFamily(report.report_key))) fields.push(report.generated_at || '');
        // 盘前成品是读时按当前渲染器重画的：同一份 payload 换模板后若仍按生成时间
        // 命中缓存，页面会继续显示旧布局。模板标记随详情一起下发，记在版本上。
        const layout = this._layoutByVersion.get(
            `${report.report_key}|${report.report_version || ''}`);
        if (layout) fields.push(layout);
        return fields.join('|');
    }

    async _loadActiveReport() {
        const sequence = ++this._detailSequence;
        const report = this.state.reports.find((item) => item.report_key === this.state.activeKey);
        if (!report) { this._renderEmptyReader(); return; }
        const cacheKey = this._detailKey(report);
        const live = this._isLiveCnPremarket(report);
        if (!live && this._detailCache.has(cacheKey)) {
            this._renderReport(this._detailCache.get(cacheKey), cacheKey);
            return;
        }
        if (!live || !this._shadow() || !this._shadow().querySelector('.pmc')) {
            this._renderReaderLoading();
        }
        const params = new URLSearchParams({
            anchor_date: report.anchor_date,
            trade_date: report.anchor_date,
            report_key: report.report_key,
            model_key: report.model_key,
        });
        if (live) params.set('_live', String(Date.now()));
        if (report.report_version !== null && report.report_version !== undefined
                && String(report.report_version) !== '') {
            params.set('report_version', String(report.report_version));
        }
        try {
            let request = this._detailRequests.get(cacheKey);
            if (!request) {
                request = this._fetchWorkbenchJson(
                    `/api/ai_review/workbench/report?${params}`,
                    live ? {cache: 'no-store'} : undefined,
                ).finally(() => this._detailRequests.delete(cacheKey));
                this._detailRequests.set(cacheKey, request);
            }
            const data = await request;
            if (sequence !== this._detailSequence) return;
            // 模板标记要在比较缓存键之前记下来：它属于"这次取到的是哪一代成品"，
            // 下一次打开同一版本时，缓存键才会跟着模板走。
            if (data && data.layout) {
                this._layoutByVersion.set(`${data.report_key}|${data.report_version || ''}`, data.layout);
            }
            // 缓存键可能因为刚记下的模板标记而变化，那是本次请求自己造成的，不是"用户切走了"：
            // 只要还是同一份报告同一版本，就照常渲染，否则首屏会停在加载态。
            if (this._reportIdentity(report) !== this._reportIdentity(this.state.reports.find(
                (item) => item.report_key === this.state.activeKey))) return;
            // 响应中的模板标记已更新，写缓存与渲染必须使用更新后的同一个键。
            const resolvedKey = this._detailKey(report);
            // 美股盘前 V6 在交易时段内叠加了实时的盘中/盘后涨跌（data.live_quotes），
            // 不留内存副本，再次打开时重新取，避免看到几分钟前的行情。
            if (!live && data && !data.live_quotes
                    && ['pg', 'demo', 'catalog', 'archive'].includes(data.from) && data.html) {
                this._detailCache.set(resolvedKey, data);
                // 归档正文可达数 MB，长时间翻阅历史时只保留最近八份。
                while (this._detailCache.size > 8) {
                    this._detailCache.delete(this._detailCache.keys().next().value);
                }
            }
            this._renderReport(data || {}, resolvedKey);
        } catch (error) {
            if (sequence !== this._detailSequence) return;
            this._renderReaderMessage(error && error.guestLimited
                ? '当前账号无权读取这份报告，请检查登录状态或选择可访问日期'
                : error && error.timeout ? '报告正文加载超时，请再次点击卡片重试'
                : '加载这份报告失败，请稍后再试');
        }
    }

    _shadow() {
        const host = document.getElementById(`${this._idPrefix}-report-host`);
        if (!host) return null;
        if (host.shadowRoot) return host.shadowRoot;
        const shadow = host.attachShadow({mode: 'open'});
        this._bindViewInputs(shadow);
        // 美股终极收盘复盘的主线地图：点格子在右栏看那一天的成分股（公共小部件，2026-11-13）
        if (window.ReportHeatDrill) window.ReportHeatDrill.bind(shadow);
        // A 股终极复盘的个股表（新苗头、昨天启动题材、梯队同梯队表）点表头排序（公共小部件，2026-11-13）
        if (window.ReportTableSort) window.ReportTableSort.bind(shadow);
        shadow.addEventListener('click', (event) => {
            const path = event.composedPath && event.composedPath();
            const inner = path && path[0];
            const popFont = inner && inner.closest
                ? inner.closest('[data-brief-pop-fs]') : null;
            if (popFont) {
                this._stepBriefPopScale(shadow, popFont.getAttribute('data-brief-pop-fs'));
                return;
            }
            // 美股盘前 V6「催化」详情（2026-09-30/10-01 用户要求）：不弹遮挡表格的居中弹窗，
            // 改为固定在视口垂直居中、紧贴报告右边缘；点空白不关，点另一条才换。
            // 取消 click 默认行为即可拦下 popovertarget 的原生弹出。
            const dockClose = inner && inner.closest
                ? inner.closest('.brief-pop-docked .brief-pop-close') : null;
            if (dockClose) {
                event.preventDefault();
                this._closeBriefDock(shadow);
                return;
            }
            const catalyst = inner && inner.closest
                ? inner.closest('.brief-cat-trigger[popovertarget]') : null;
            if (catalyst && this._dockBriefPop(shadow, catalyst)) {
                event.preventDefault();
                return;
            }
            // 催化卡片里主稿事件卡右上角的"跳到事件卡 / 返回原位置"（2026-10-01 用户要求）。
            const storyGoto = inner && inner.closest ? inner.closest('[data-pmr-goto]') : null;
            if (storyGoto) {
                event.preventDefault();
                this._toggleStoryGoto(shadow, storyGoto);
                return;
            }
            // 盘前报告重点清单的「详情」：报告在 Shadow DOM 里，浏览器的 #锚点 找不到目标，
            // 且会改写页面地址；这里拦下来在 shadowRoot 内滚动到对应事件卡。
            const jump = inner && inner.closest ? inner.closest('[data-pmr-jump]') : null;
            if (jump) {
                event.preventDefault();
                const target = shadow.getElementById(jump.getAttribute('data-pmr-jump'));
                // 终极复盘的目录与「看展开」直接跳过去，不要滑动动画（2026-10-17 用户要求）
                if (target) {
                    const revealed = this._revealTarget(target);
                    this._scrollToTarget(target, jump.closest('.ur') ? 'auto' : 'smooth');
                    if (jump.closest('.ur')) this._markJumpTarget(shadow, target);
                    if (revealed && this._updateTocActive) this._updateTocActive();
                }
                return;
            }
            const headVersion = inner && inner.closest ? inner.closest('[data-air-report-version]') : null;
            if (headVersion) {
                event.preventDefault();
                this._selectVersion(headVersion.getAttribute('data-air-report-version'), headVersion.getAttribute('data-air-version'));
                return;
            }
            const viewStep =inner && inner.closest ? inner.closest('[data-air-view]') : null;
            if (viewStep) {
                event.preventDefault();
                this._stepView(viewStep.getAttribute('data-air-view'), Number(viewStep.getAttribute('data-air-view-step')));
                return;
            }
            const tocStep = inner && inner.closest ? inner.closest('[data-ur-toc]') : null;
            if (tocStep) {
                event.preventDefault();
                this._stepToc(shadow, tocStep.getAttribute('data-ur-toc'), Number(tocStep.getAttribute('data-ur-toc-step')));
                return;
            }
            // 终极复盘龙虎榜一章的「去龙虎榜」（2026-10-17）：切到 A 股龙虎榜 Tab、交易日换成报告日，打开这只票的席位抽屉。
            const lhbGoto = inner && inner.closest ? inner.closest('[data-lhb-goto]') : null;
            if (lhbGoto) {
                event.preventDefault();
                this._gotoLhb(lhbGoto.getAttribute('data-lhb-goto'),
                    lhbGoto.getAttribute('data-lhb-date') || this.state.anchorDate);
                return;
            }
            const variant = inner && inner.closest
                ? inner.closest('[data-pmr-variant]') : null;
            if (variant) {
                const view = variant.getAttribute('data-pmr-variant');
                shadow.querySelectorAll('[data-pmr-variant]').forEach((tab) => {
                    const active = tab.getAttribute('data-pmr-variant') === view;
                    tab.classList.toggle('active', active);
                    tab.setAttribute('aria-selected', active ? 'true' : 'false');
                });
                shadow.querySelectorAll('[data-pmr-panel]').forEach((panel) => {
                    panel.hidden = panel.getAttribute('data-pmr-panel') !== view;
                });
                // 停靠卡片在浏览器顶层，不随所在面板隐藏：切到「生成细节」时先收起。
                if (view !== 'main') this._closeBriefDock(shadow);
                const targetId = variant.getAttribute('aria-controls');
                shadow.querySelectorAll('[role="tabpanel"]').forEach((panel) => {
                    if (panel.id && targetId) panel.hidden = panel.id !== targetId;
                });
                return;
            }
            const header = inner && inner.closest ? inner.closest('th') : null;
            // 报告内通用列头排序（V6 两张表）：列协议由渲染器给出，
            // th[data-sort-key][data-sort-type] + 每个 td 的 data-sort-value。
            const sortableHead = header && header.hasAttribute('data-sort-key')
                ? header : null;
            if (sortableHead) {
                this._toggleReportSort(sortableHead.closest('table'), sortableHead);
                return;
            }
            const sortButton = header && header.querySelector
                ? header.querySelector('[data-pmc-sort]') : null;
            if (sortButton) {
                const table = sortButton.closest('table');
                if (!table || !table.tBodies[0]) return;
                const key = sortButton.getAttribute('data-pmc-sort');
                const current = sortButton.getAttribute('data-direction');
                // 三态：未排序 → 降序 → 升序 → 恢复默认顺序（data-pmc-order）。
                const direction = current === 'desc' ? 'asc' : current === 'asc' ? '' : 'desc';
                const theme = table.getAttribute('data-pmc-theme') || '';
                // 同 theme 的「重点 / 其余」两张表各自同步排序（后端表头 title 也是这个契约）。
                const siblings = theme
                    ? Array.from(shadow.querySelectorAll(`table[data-pmc-theme="${theme}"]`))
                    : [table];
                siblings.forEach((item) => this._sortPremarketTable(item, key, direction));
                this._premarketSorts[`${this._renderedPremarketIdentity}|${theme}`] = {key, direction};
                return;
            }
            const stock = inner && inner.closest
                ? inner.closest('.lk-stock[data-stock-code],.pmr-stock[data-stock-code],[data-stock-code][data-stock-market]')
                : null;
            if (!stock || !window.StockMarketPopup || typeof window.StockMarketPopup.open !== 'function') return;
            window.StockMarketPopup.open({
                code: stock.getAttribute('data-stock-code'),
                name: stock.getAttribute('data-stock-name') || '',
                market: stock.getAttribute('data-stock-market') || 'A',
                anchoredDate: stock.getAttribute('data-anchored-date') || this.state.anchorDate,
                relativeTradeDays: 0,
                // 报告位于 Shadow DOM，document.body 的全局委托拿不到点击来源；
                // 显式把锚点交给公共弹窗，左栏只捕获当前概念/当前表格的股票。
                anchor: stock,
            });
        });
        // 窗口宽度变了或页面横向滚动，报告右边缘在视口里的位置随之变化：重算停靠卡片（放不下就收起）。
        window.addEventListener('resize', () => this._layoutBriefDock(shadow));
        document.addEventListener('scroll', () => this._layoutBriefDock(shadow), {capture: true, passive: true});
        shadow.addEventListener('keydown', (event) => {
            const tab = event.target && event.target.closest
                ? event.target.closest('[data-pmr-variant]') : null;
            if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            const tabs = Array.from(shadow.querySelectorAll('[data-pmr-variant]'));
            const current = tabs.indexOf(tab);
            if (current < 0) return;
            const next = event.key === 'Home' ? 0
                : event.key === 'End' ? tabs.length - 1
                : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
            event.preventDefault();
            tabs[next].focus();
            tabs[next].click();
        });
        return shadow;
    }

    /**
     * 去龙虎榜：全局交易日换成报告日（不触发当前页重载），把要打开的票交给龙虎榜 Tab，再切过去；
     * 龙虎榜取到那一天的数据后自己切到个股榜、打开这只票的抽屉（LhbTab.focusStock）。
     */
    _gotoLhb(tsCode, tradeDate) {
        const controller = window._tabPageController;
        if (!tsCode || !controller || !window.LhbTab || typeof window.LhbTab.focusStock !== 'function') return;
        if (tradeDate && window.globalDateSlider && typeof window.globalDateSlider.setValue === 'function') {
            window.globalDateSlider.setValue(tradeDate, false);
        }
        window.LhbTab.focusStock(tsCode, tradeDate);
        controller.switchTab('Lhb');
    }

    /**
     * 报告内表格的通用列头排序（2026-09-26，V6 两张表）：
     * 渲染器给 `table[data-sortable]`，列头给 `th[data-sort-key][data-sort-type]`，
     * 每个单元格给 `td[data-sort-value]`（数值原值；缺值空串）。这是报告通用能力，
     * 不写死美股——任何模板只要按这套属性输出就自动可排序。
     *
     * 缺值（空串/非有限值）无论升降都排最后；`dir`（催化方向）按数值排；
     * 折叠区里的行同样参与排序，排完按新位置重新标记第 N 行起的隐藏行。
     */
    /**
     * 终极复盘的长段落先露 10 行（渲染器包成 `.ur-clamp`，复选框管展开收起）。
     * 渲染器只按字数判断，实际放不放得下要看当前宽度和字号：放得下的加 `is-fit` 藏掉「展开全文」。
     * 宽度、字号变了元素尺寸会变，用 ResizeObserver 重算；已展开的不动。
     */
    _watchClamps(shadow) {
        if (this._clampObserver) this._clampObserver.disconnect();
        this._clampObserver = null;
        const bodies = shadow ? Array.from(shadow.querySelectorAll('.ur-clamp-b')) : [];
        if (!bodies.length || typeof ResizeObserver !== 'function') return;
        const fit = (body) => {
            const box = body.parentElement;
            const toggle = box.querySelector('.ur-clamp-t');
            if (toggle && toggle.checked) return;
            box.classList.remove('is-fit');
            box.classList.toggle('is-fit', body.scrollHeight <= body.clientHeight + 1);
        };
        this._clampObserver = new ResizeObserver((entries) => entries.forEach((entry) => fit(entry.target)));
        bodies.forEach((body) => this._clampObserver.observe(body));
    }

    _bindSortableTables(shadow) {
        if (!shadow) return;
        shadow.querySelectorAll('table[data-sortable] th[data-sort-key]').forEach((th) => {
            th.setAttribute('role', 'button');
            th.setAttribute('tabindex', '0');
            if (!th.hasAttribute('aria-sort')) th.setAttribute('aria-sort', 'none');
        });
    }

    /**
     * 把一条催化详情停靠到报告右侧（2026-09-30 用户要求，10-01 改为视口居中）。
     *
     * 内容直接复制渲染器已经画好的原生弹窗（同一份 HTML，字号调节协议不变），以
     * `popover="manual"` 放进浏览器顶层：像原弹窗一样在视口里垂直居中、上下留白、
     * 内容过长时卡片内部滚动，不随正文滚动；水平方向紧贴报告右边缘，不盖住两张表。
     * manual 类型不会因点空白或按 Esc 自动关闭，只在点另一条催化时换内容。
     * 右侧空白不够 `briefDock.minWidth` 时返回 false，调用方不拦截，仍走原生弹窗。
     */
    _dockBriefPop(shadow, trigger) {
        const source = shadow.getElementById(trigger.getAttribute('popovertarget'));
        const panel = trigger.closest('.pmr-panel') || trigger.closest('.pmr');
        if (!source || !panel || this._briefDockWidth(panel) < AIR_SETTINGS.briefDock.minWidth) return false;
        let dock = panel.querySelector(':scope > .brief-pop-docked');
        if (!dock) {
            dock = document.createElement('aside');
            dock.className = 'brief-pop brief-pop-docked';
            dock.setAttribute('popover', 'manual');
            panel.appendChild(dock);
        }
        dock.innerHTML = source.innerHTML;
        dock.scrollTop = 0;
        dock.setAttribute('aria-label', source.getAttribute('aria-label') || '催化详情');
        dock.dataset.briefDockFor = source.id;
        shadow.querySelectorAll('.brief-row-active').forEach((row) => row.classList.remove('brief-row-active'));
        const row = trigger.closest('tr, .focus-row');
        if (row) row.classList.add('brief-row-active');
        this._applyBriefPopScale(shadow, this._briefPopScale());
        this._layoutBriefDock(shadow);
        if (!dock.matches(':popover-open')) dock.showPopover();
        return true;
    }

    _flash(node) {
        if (!node) return;
        node.classList.remove('is-flash');
        void node.offsetWidth;  // 重新触发同一段动画
        node.classList.add('is-flash');
        setTimeout(() => node.classList.remove('is-flash'), 1500);
    }

    /** 从某个元素往上找真正在滚动的容器；跨过 Shadow DOM 边界，找不到就是整页。 */
    _scrollerOf(node) {
        let current = node;
        while (current) {
            current = current.parentNode || current.host || null;
            if (!current || current === document) break;
            if (current instanceof Element) {
                const overflow = getComputedStyle(current).overflowY;
                if ((overflow === 'auto' || overflow === 'scroll') && current.scrollHeight > current.clientHeight) {
                    return current;
                }
            }
        }
        return document.scrollingElement || document.documentElement;
    }

    /**
     * 只滚动目标所在的那个滚动容器，把目标顶部对齐到容器上沿（扣掉目标的 scroll-margin-top）。
     * 不用 scrollIntoView：它会把所有祖先滚动容器连同整页一起滚，报告上方本该固定的
     * 时间轴卡片会被顶出视口（2026-10-17 用户报：点目录跳转后时间轴卡片被推上去）。
     */
    _scrollToTarget(target, behavior, scroller = this._scrollerOf(target)) {
        const pageScroller = document.scrollingElement || document.documentElement;
        const sticky = this._stickyOffset(target);
        if (scroller === pageScroller) {
            if (sticky !== null) target.style.scrollMarginTop = `${sticky}px`;
            target.scrollIntoView({behavior, block: 'start'});
            return;
        }
        const margin = sticky !== null ? sticky : (parseFloat(getComputedStyle(target).scrollMarginTop) || 0);
        const top =target.getBoundingClientRect().top - scroller.getBoundingClientRect().top
            + scroller.scrollTop - margin;
        scroller.scrollTo({top: Math.max(0, top), behavior});
    }

    /**
     * 终极复盘吸顶顶栏要让出的高度：按顶栏实际高度量，再留一点间距；不是这类报告返回 null。
     * 顶栏高度随字号变，写死的 scroll-margin 字号一大就挡内容，只有一两行的条目会整个藏在顶栏后面（2026-11-07 用户报）。
     */
    _stickyOffset(node) {
        const root = node && node.getRootNode ? node.getRootNode() : null;
        const bar = root && root.querySelector ? root.querySelector('.ur-top') : null;
        return bar ? bar.getBoundingClientRect().height + 10 : null;
    }

    /**
     * 终极复盘目录跳到某条题材、方向时，给落点卡片选中效果，留到下一次跳转（2026-11-07 用户要求）。
     * 跳到整章（`.ur-sec`）只清掉上一次的选中，不把整章都框起来。
     */
    _markJumpTarget(shadow, target) {
        shadow.querySelectorAll('.ur-selected').forEach((el) => el.classList.remove('ur-selected'));
        // 章节和小节标题（目录里的分组行跳过来的）只跳不描边，描边只给卡片和条目（2026-11-14 用户定）
        if (!target.matches('.ur-sec, h2, h3, h4, .ur-drv-h')) target.classList.add('ur-selected');
    }

    /**
     * 催化卡片里"跳到事件卡 ↓ / 返回原位置 ↑"：第一次点记住左侧报告当前滚动位置并滚到事件卡，
     * 按钮变成"返回原位置"；再点滚回去。卡片停靠在浏览器顶层、不随正文滚动，所以来回都不用重新打开卡片。
     */
    _toggleStoryGoto(shadow, button) {
        const reset = () => {
            button.removeAttribute('data-state');
            button.textContent = '跳到事件卡 ↓';
        };
        if (button.getAttribute('data-state') === 'back') {
            const saved = this._storyGotoReturn;
            this._storyGotoReturn = null;
            if (saved) saved.scroller.scrollTo({top: saved.top, behavior: 'smooth'});
            reset();
            return;
        }
        const target = shadow.getElementById(button.getAttribute('data-pmr-goto'));
        if (!target) return;
        const scroller = this._scrollerOf(target);
        this._storyGotoReturn = {scroller, top: scroller.scrollTop};
        this._scrollToTarget(target, 'smooth', scroller);
        this._flash(target);
        button.setAttribute('data-state', 'back');
        button.textContent = '返回原位置 ↑';
    }

    /** 报告右侧还剩多少宽度可放停靠卡片（扣掉两侧间距）。 */
    _briefDockWidth(panel) {
        const host = document.getElementById(`${this._idPrefix}-report-host`);
        const report = panel.closest('.pmr') || panel;
        if (!host) return 0;
        const hostRight = host.getBoundingClientRect().left + host.clientWidth;
        return hostRight - report.getBoundingClientRect().right - AIR_SETTINGS.briefDock.gap * 2;
    }

    /** 按报告右边缘摆放停靠卡片（视口坐标）；改宽度、窗口缩放、横向滚动后都会重算。 */
    _layoutBriefDock(shadow) {
        const dock = shadow && shadow.querySelector('.brief-pop-docked');
        if (!dock) return;
        const panel = dock.parentElement;
        const report = panel.closest('.pmr') || panel;
        const available = this._briefDockWidth(panel);
        if (available < AIR_SETTINGS.briefDock.minWidth) {
            this._closeBriefDock(shadow);
            return;
        }
        const {gap, maxWidth} = AIR_SETTINGS.briefDock;
        dock.style.left = `${report.getBoundingClientRect().right + gap}px`;
        dock.style.width = `${Math.min(maxWidth, available)}px`;
    }

    _closeBriefDock(shadow) {
        if (!shadow) return;
        shadow.querySelectorAll('.brief-pop-docked').forEach((dock) => dock.remove());
        shadow.querySelectorAll('.brief-row-active').forEach((row) => row.classList.remove('brief-row-active'));
    }

    /** V6 催化弹窗字号比例：只认白名单档位，读不到或被篡改就回到 1（=催化列正文字号）。 */
    _briefPopScale() {
        const value = this._savedNumber(AIR_SETTINGS.briefPopScale.key, 1);
        return AIR_SETTINGS.briefPopScale.steps.includes(value) ? value : 1;
    }

    _applyBriefPopScale(shadow, scale) {
        if (!shadow) return;
        shadow.querySelectorAll('.pmr').forEach((node) => {
            node.style.setProperty('--brief-pop-scale', String(scale));
        });
        const label = `${Math.round(scale * 100)}%`;
        shadow.querySelectorAll('.brief-pop-fs-label').forEach((node) => {
            node.textContent = label;
        });
    }

    _stepBriefPopScale(shadow, action) {
        const steps = AIR_SETTINGS.briefPopScale.steps;
        const index = steps.indexOf(this._briefPopScale());
        let next = 1;
        if (action === 'up') next = steps[Math.min(steps.length - 1, index + 1)];
        else if (action === 'down') next = steps[Math.max(0, index - 1)];
        this._save(AIR_SETTINGS.briefPopScale.key, next);
        this._applyBriefPopScale(shadow, next);
    }

    _toggleReportSort(table, header) {
        if (!table || !table.tBodies[0] || !header) return;
        const key = header.getAttribute('data-sort-key');
        if (!key) return;
        const type = header.getAttribute('data-sort-type') || 'text';
        // 首次点击：文本列升序（A→Z）、数值与方向列降序（先看最大/最强）。
        const initial = type === 'text' ? 'asc' : 'desc';
        const current = header.getAttribute('data-sort-dir');
        const direction = current === initial ? (initial === 'asc' ? 'desc' : 'asc') : initial;
        this._sortReportTable(table, header, key, type, direction);
    }

    _reportSortValue(row, header, key, type) {
        // 表头可能有合并格（如「期权昨额/排名」占两格）：按 colspan 累计换算成数据行的格序。
        let columnIndex = -1;
        let offset = 0;
        for (const cell of header.parentNode.cells) {
            if (cell === header) { columnIndex = offset; break; }
            offset += cell.colSpan || 1;
        }
        const cell = columnIndex >= 0 ? row.cells[columnIndex] : null;
        const raw = cell ? cell.getAttribute('data-sort-value') : '';
        if (raw === undefined || raw === null || raw === '') return null;
        if (type === 'text') return String(raw);
        const value = Number(raw);
        return Number.isFinite(value) ? value : null;
    }

    _sortReportTable(table, header, key, type, direction) {
        const body = table.tBodies[0];
        table.querySelectorAll('th[data-sort-key]').forEach((item) => {
            item.removeAttribute('data-sort-dir');
            item.setAttribute('aria-sort', 'none');
        });
        header.setAttribute('data-sort-dir', direction);
        header.setAttribute('aria-sort', direction === 'asc' ? 'ascending' : 'descending');
        const indexOf = new Map(Array.from(body.rows).map((row, index) => [row, index]));
        const rows = Array.from(body.rows).sort((left, right) => {
            const a = this._reportSortValue(left, header, key, type);
            const b = this._reportSortValue(right, header, key, type);
            if (a === null && b === null) return indexOf.get(left) - indexOf.get(right);
            if (a === null) return 1;
            if (b === null) return -1;
            let result = type === 'text'
                ? String(a).localeCompare(String(b), 'zh')
                : a - b;
            if (result === 0) return indexOf.get(left) - indexOf.get(right);
            return direction === 'asc' ? result : -result;
        });
        rows.forEach((row) => body.appendChild(row));
        // 第二张表的折叠行：排序只在当前页面生效，但折叠边界要跟着新顺序走，
        // 否则"展开其余 N 只"会展开成任意 N 行。
        const overflowFrom = Number(table.getAttribute('data-overflow-from')) || 0;
        if (overflowFrom > 0) {
            Array.from(body.rows).forEach((row, index) => {
                row.classList.toggle('brief-overflow', index >= overflowFrom);
            });
        }
    }

    /**
     * 盘前纪要行情表排序：三态（默认 → 降序 → 升序 → 恢复默认 data-pmc-order）。
     * 比较函数里 '' / 缺失 / 非有限值一律排最后（两个都空时按 data-pmc-order），
     * 0 必须与 null 区分开；与 premarket_v2_quote_view.js 的 compareQuoteRows 同一套语义
     * （两个模块各自独立，交叉一致性由 DOM 测试断言）。
     */
    _sortPremarketTable(table, key, direction) {
        if (!table || !table.tBodies[0]) return;
        table.querySelectorAll('[data-pmc-sort]').forEach((button) => {
            button.removeAttribute('data-direction');
            button.setAttribute('aria-sort', 'none');
        });
        const body = table.tBodies[0];
        const sortButton = table.querySelector(`[data-pmc-sort="${key}"]`);
        if (!direction || !sortButton) {
            Array.from(body.rows)
                .sort((a, b) => this._premarketOrder(a) - this._premarketOrder(b))
                .forEach((row) => body.appendChild(row));
            return;
        }
        sortButton.setAttribute('data-direction', direction);
        sortButton.setAttribute('aria-sort', direction === 'asc' ? 'ascending' : 'descending');
        const dataKey = {
            yesterday_pct: 'pmcYesterday', offset_10d: 'pmcOffset',
            auction_open: 'pmcAuction', current_pct: 'pmcCurrent',
        }[key];
        if (!dataKey) return;
        const rows = Array.from(body.rows);
        const indexMap = new Map(rows.map((row, index) => [row, index]));
        rows.sort((a, b) => this._comparePremarketRows(a, b, dataKey, direction, indexMap))
            .forEach((row) => body.appendChild(row));
    }

    /** 默认顺序：data-pmc-order 为主、data-default-order 兜底，都缺时按当前行序。 */
    _premarketOrder(row, indexMap) {
        const raw = row.dataset.pmcOrder !== undefined && row.dataset.pmcOrder !== ''
            ? row.dataset.pmcOrder
            : (row.dataset.defaultOrder === undefined ? '' : row.dataset.defaultOrder);
        if (raw !== '') {
            const value = Number(raw);
            if (Number.isFinite(value)) return value;
        }
        return indexMap && indexMap.has(row) ? indexMap.get(row) : 0;
    }

    /** 空值永远排最后：'' / 缺失 / 非有限值统一当 null，0 保留为 0。 */
    _comparePremarketRows(a, b, dataKey, direction, indexMap) {
        const read = (row) => {
            const raw = row.dataset[dataKey];
            if (raw === undefined || raw === null || raw === '') return null;
            const value = Number(raw);
            return Number.isFinite(value) ? value : null;
        };
        const av = read(a);
        const bv = read(b);
        if (av === null && bv === null) {
            return this._premarketOrder(a, indexMap) - this._premarketOrder(b, indexMap);
        }
        if (av === null) return 1;
        if (bv === null) return -1;
        if (av === bv) {
            return this._premarketOrder(a, indexMap) - this._premarketOrder(b, indexMap);
        }
        return direction === 'asc' ? av - bv : bv - av;
    }

    _renderReport(data, identity = null) {
        if (data && data.from === 'iframe' && data.iframe_src) {
            this._renderFrame(data);
            return;
        }
        if ((!data || !['pg', 'demo', 'catalog', 'archive'].includes(data.from)) || !data.html) {
            this._renderReaderMessage('这份报告当前没有可读正文');
            return;
        }
        const shadow = this._shadow();
        if (!shadow) return;
        const currentIdentity = identity || [
            data.anchor_date, data.report_key, data.model_key, data.report_version,
        ].join('|');
        if (currentIdentity === this._renderedPremarketIdentity
                && data.html === this._renderedPremarketHtml) {
            this._applyDisplaySettings();
            // 同一份报告重挂（切走 Tab / 切回同一报告命中缓存）也要重新起报价刷新，
            // 否则行情模块会停在上一次 unmount 的状态。
            this._mountPremarketV2Quote(currentIdentity, data);
            return;
        }
        const savedSorts = currentIdentity === this._renderedPremarketIdentity
            ? {...this._premarketSorts} : {};
        this._leaveReader();
        shadow.innerHTML = data.html + AIR_REPORT_COMPAT;
        this._mountViewControls(shadow);
        // 带催化详情的报告（美股盘前 V6）让阅读区铺满右侧，停靠卡片才有地方放；报告本身宽度不变。
        this._setBriefDockHost(Boolean(shadow.querySelector('.brief-cat-trigger')));
        // V6 两张表的列头排序由渲染器声明的 data-sort-* 属性驱动（报告通用能力）。
        this._bindSortableTables(shadow);
        this._watchClamps(shadow);
        this._applyBriefPopScale(shadow, this._briefPopScale());
        // 历史脉络统一在龙头图查看；兼容已归档正文，保留当日周期判断与说明。
        shadow.querySelectorAll('.rv-cycle-history').forEach((section) => section.remove());
        if (window.JiuyanReport) window.JiuyanReport.init(shadow.querySelector('.jy-report'), currentIdentity);
        shadow.querySelectorAll('table[data-pmc-theme]').forEach((table) => {
            const theme = table.getAttribute('data-pmc-theme') || '';
            const saved = savedSorts[`${currentIdentity}|${theme}`];
            if (saved) this._sortPremarketTable(table, saved.key, saved.direction);
        });
        this._renderedPremarketIdentity = currentIdentity;
        this._renderedPremarketHtml = data.html;
        this._renderedPremarketData = data;
        this._applyDisplaySettings();
        this._mountPremarketV2Quote(currentIdentity, data);
        this._bindTocSpy();
        this._renderVersions(this.state.reports);
        // 版面（字号、宽度、目录宽、顶栏版本按钮）都定了再回到上次看到的位置
        this._enterReader(this._activeScrollKey());
    }

    /** 阅读位置的键：市场 + 当前这份报告（归属日、报告键、模型、版本）；同一版本原地更新（节点时间线晚上再生成一次）沿用同一个键。 */
    _activeScrollKey() {
        const report = this.state.reports.find((item) => item.report_key === this.state.activeKey);
        return report ? `${this.market}|${this._reportIdentity(report)}` : '';
    }

    /** 量下阅读区这份报告看到的位置；本 Tab 隐藏时量不到，不记。嵌入报告页（iframe）量它自己的窗口，回到原位置之前不记。 */
    _recordScroll() {
        const memory = window.AirScrollMemory;
        const host = this._scrollKey ? document.getElementById(`${this._idPrefix}-report-host`) : null;
        if (!memory || !host || !host.getClientRects().length) return;
        const frame = this._currentFrame();
        if (frame) {
            if (frame.dataset.airFrameReady && frame.contentWindow) memory.save(this._scrollKey, {top: frame.contentWindow.scrollY});
            return;
        }
        memory.save(this._scrollKey, {top: host.scrollTop, ...memory.foldState(host.shadowRoot)});
    }

    _scheduleScrollRecord() {
        if (this._scrollTimer) return;
        this._scrollTimer = setTimeout(() => { this._scrollTimer = null; this._recordScroll(); }, 200);
    }

    /** 正文要被换掉之前：当场记下这份报告看到的位置；之后到换上新正文为止不再记（换正文时滚动条被夹回顶部的那一下不算）。 */
    _leaveReader() {
        this._recordScroll();
        this._scrollKey = '';
    }

    /**
     * 换上正文之后回到这份报告上次看到的位置（2026-11-30 用户定，超过 3 天没看的从顶部开始）：先照原样展开折叠块、
     * 把「展开全文」量好，高度定了再滚；没记过就在顶部。本 Tab 隐藏时排不了版，滚动留给切回来时的 _restoreScrollOnShow。
     */
    _enterReader(key) {
        this._scrollKey = key;
        const memory = window.AirScrollMemory;
        const host = document.getElementById(`${this._idPrefix}-report-host`);
        if (!memory || !host || !host.shadowRoot) return;
        const saved = memory.get(key);
        if (saved) memory.restoreFolds(host.shadowRoot, saved);
        if (!host.getClientRects().length) return;
        if (saved && saved.top > 0) memory.fitClamps(host.shadowRoot);
        host.scrollTop = saved ? saved.top : 0;
        if (this._updateTocActive) this._updateTocActive();
    }

    /**
     * 嵌入报告页（节点时间线等）加载完：回到上次看到的位置（报告页自己滚，量它的窗口）；没记过就停在报告页自己的默认位置。
     * 报告页加载完后可能再改一次版面（如切到日报视图），2 秒内每 150ms 对一次，读者一动手就停。
     */
    _enterFrame(frame, key) {
        const win = frame.contentWindow;
        if (!win || this._currentFrame() !== frame || this._scrollKey !== key) return;
        win.addEventListener('scroll', () => this._scheduleScrollRecord(), {passive: true});
        const saved = window.AirScrollMemory ? window.AirScrollMemory.get(key) : null;
        let stopped = false;
        const stop = () => { stopped = true; frame.dataset.airFrameReady = '1'; };
        if (!saved || !(saved.top > 0)) { stop(); return; }
        ['wheel', 'touchstart', 'keydown', 'mousedown'].forEach((type) => win.addEventListener(type, stop, {passive: true}));
        const apply = (left) => {
            if (stopped || this._currentFrame() !== frame) return;
            if (Math.abs(win.scrollY - saved.top) > 2) win.scrollTo(0, saved.top);
            if (left > 0) setTimeout(() => apply(left - 1), 150);
            else stop();
        };
        apply(13);
    }

    /** 切回本 Tab：浏览器可能在 Tab 隐藏期间把阅读区滚动归零，按记下的位置补回来（位置没变就不动）。 */
    _restoreScrollOnShow() {
        const memory = window.AirScrollMemory;
        const host = this._scrollKey ? document.getElementById(`${this._idPrefix}-report-host`) : null;
        const saved = memory && host && host.getClientRects().length ? memory.get(this._scrollKey) : null;
        if (!saved) return;
        const frame = this._currentFrame();
        if (frame) {
            const win = frame.contentWindow;
            if (win && frame.dataset.airFrameReady && Math.abs(win.scrollY - saved.top) > 2) win.scrollTo(0, saved.top);
            return;
        }
        if (Math.abs(host.scrollTop - saved.top) <= 2) return;
        memory.fitClamps(host.shadowRoot);
        host.scrollTop = saved.top;
    }

    /** 目标藏在折叠的 details 里时先逐层打开，避免目录跳转滚到 0。 */
    _revealTarget(target) {
        let opened = false;
        let node = target && target.parentElement;
        while (node) {
            if (String(node.tagName || '').toUpperCase() === 'DETAILS' && !node.open) {
                node.open = true;
                opened = true;
            }
            node = node.parentElement;
        }
        return opened;
    }

    /** 元素位于未展开的 details 内部（且不是它自己的 summary）：不可见，rect 全是 0，不参与目录跟随高亮。 */
    _isInClosedDetails(node) {
        let cur = node;
        while (cur && cur.parentElement) {
            const parent = cur.parentElement;
            if (String(parent.tagName || '').toUpperCase() === 'DETAILS' && !parent.open
                    && String(cur.tagName || '').toUpperCase() !== 'SUMMARY') {
                return true;
            }
            cur = parent;
        }
        return false;
    }

    /**
     * 报告右侧目录跟随阅读位置高亮（2026-10-17 终极复盘起）：报告在 Shadow DOM 里，自带脚本不执行，由工作台代劳。
     * 协议：目录项 `[data-pmr-jump="<章节 id>"]`，章节是同 id 的元素；滚动时取顶部已越过阅读区上沿的最后一章，
     * 给它的目录项加 `.active`。只对带 `.ur-toc` 的报告生效，宿主滚动监听只挂一次。
     */
    _bindTocSpy() {
        const host = document.getElementById(`${this._idPrefix}-report-host`);
        const shadow = host && host.shadowRoot;
        if (!shadow) return;
        this._applyToc(shadow);
        const update = () => {
            const links = Array.from(shadow.querySelectorAll('.ur-toc [data-pmr-jump]'));
            if (!links.length) return;
            // 终极复盘吸顶顶栏的高度加跳转留的间距，再留一点余量，跳过去的那条算已到达
            const sticky = this._stickyOffset(links[0]);
            const edge = host.getBoundingClientRect().top + (sticky !== null ? sticky + 3 : 70);
            let current = links[0];
            let lastVisible = links[0];
            links.forEach((link) => {
                const target = shadow.getElementById(link.getAttribute('data-pmr-jump'));
                if (!target || this._isInClosedDetails(target)) return;
                lastVisible = link;
                if (target.getBoundingClientRect().top <= edge) current = link;
            });
            if (host.scrollTop + host.clientHeight >= host.scrollHeight - 4) current = lastVisible;
            links.forEach((link) => link.classList.toggle('active', link === current));
        };
        this._updateTocActive = update;
        if (!shadow._urDetailsToggleBound && typeof shadow.addEventListener === 'function') {
            shadow._urDetailsToggleBound = true;
            shadow.addEventListener('toggle', () => {
                if (this._updateTocActive) this._updateTocActive();
            }, true);
        }
        if (!this._tocSpyBound) {
            this._tocSpyBound = true;
            // 窗口高度变了，目录的最大高度跟着阅读区可见高度走
            window.addEventListener('resize', () => this._applyDisplaySettings());
            let pending = false;
            host.addEventListener('scroll', () => {
                if (pending) return;
                pending = true;
                // 用定时器节流而不是 requestAnimationFrame：页面在后台时后者不触发，切回来目录会停在旧章节
                setTimeout(() => { pending = false; update(); }, 60);
            }, {passive: true});
        }
        update();
    }

    /** 终极复盘目录自己的字号与宽度（像素，按目录头的按钮调，记在本机）。 */
    _tocView() {
        let saved = {};
        try { saved = JSON.parse(this._saved(AIR_SETTINGS.toc.key, '{}')) || {}; } catch (_) { saved = {}; }
        const pick = (field) => {
            const {value, min, max} = AIR_SETTINGS.toc[field];
            const own = Number(saved[field]);
            return Number.isFinite(own) && saved[field] !== null && saved[field] !== '' ? Math.min(max, Math.max(min, Math.round(own))) : value;
        };
        return {fs: pick('fs'), w: pick('w')};
    }

    _applyToc(shadow) {
        const root = shadow.querySelector('.ur');
        if (!root || !shadow.querySelector('.ur-toc')) return;
        const {fs, w} = this._tocView();
        root.style.setProperty('--ur-toc-fs', `${fs}px`);
        root.style.setProperty('--ur-toc-w', `${w}px`);
        const label = (field, value) => shadow.querySelectorAll(`[data-ur-toc-value="${field}"]`).forEach((el) => { el.textContent = `${value}px`; });
        label('fs', fs);
        const widthInputs = shadow.querySelectorAll('[data-ur-toc-input="w"]');
        widthInputs.forEach((el) => { el.value = String(w); });
        // 标题那一行是目录的最小宽度（样式里目录列不小于内容最小宽度）：设得更窄时按实际宽度显示并记下，免得数值和看到的不一致。
        // 先填好数值再量，数值本身也占这一行的宽度
        const actual = Math.round(shadow.querySelector('.ur-toc').getBoundingClientRect().width);
        if (actual > w) {
            root.style.setProperty('--ur-toc-w', `${actual}px`);
            widthInputs.forEach((el) => { el.value = String(actual); });
            this._save(AIR_SETTINGS.toc.key, JSON.stringify({fs, w: actual}));
        }
    }

    _inputToc(shadow, field, raw) {
        const cfg = AIR_SETTINGS.toc[field];
        const value = Number(String(raw || '').trim());
        if (cfg && Number.isFinite(value) && value > 0) {
            const current = this._tocView();
            current[field] = Math.min(cfg.max, Math.max(cfg.min, Math.round(value)));
            this._save(AIR_SETTINGS.toc.key, JSON.stringify(current));
        }
        this._applyToc(shadow);
    }

    /** direction 为 0 时恢复默认。 */
    _stepToc(shadow, field, direction) {
        const cfg = AIR_SETTINGS.toc[field];
        if (!cfg) return;
        const current = this._tocView();
        current[field] = direction === 0 ? cfg.value
            : Math.min(cfg.max, Math.max(cfg.min, current[field] + Math.sign(direction) * cfg.step));
        this._save(AIR_SETTINGS.toc.key, JSON.stringify(current));
        this._applyToc(shadow);
    }

    _renderEmptyReader() {
        this._detailSequence += 1;
        this._renderVersions([]);
        const date = this._escape(this.state.anchorDate || '所选日期');
        this._renderReaderMessage(this._usesGlobalDate()
            ? `<strong>${date}暂无报告</strong>`
            : `<strong>${date}暂无报告</strong>`, true);
    }

    _setBriefDockHost(enabled) {
        const host = document.getElementById(`${this._idPrefix}-report-host`);
        if (!host) return;
        host.classList.toggle('air-report-host--dock', enabled);
        // 每条正文渲染路径都先经过这里：一并退出嵌入报告页（iframe）模式，由 _renderFrame 需要时再打开
        host.classList.remove('air-report-host--frame');
    }

    /**
     * 自包含报告页（昨夜美股表现，2026-10-17 并入；主线题材日报 10-18 下线）：阅读区整宽整高放一个 iframe，页面自己滚动。
     * 同一地址不重复加载；加载完按详情给的视图消息（frame_view）固定到日报视图。
     */
    _renderFrame(data) {
        const shadow = this._shadow();
        const host = document.getElementById(`${this._idPrefix}-report-host`);
        if (!shadow || !host) return;
        const current = shadow.querySelector('iframe[data-air-frame]');
        const same = Boolean(current && current.getAttribute('src') === data.iframe_src);
        if (!same) this._leaveReader();
        this._setBriefDockHost(false);
        this._unmountPremarketV2Quote();
        host.classList.add('air-report-host--frame');
        if (!this._frameMessagesBound) {
            // 第一次嵌入报告页时才监听它的消息（点个股、Esc）
            this._frameMessagesBound = true;
            window.addEventListener('message', (event) => this._handleFrameMessage(event));
        }
        if (same) return;
        this._renderedPremarketIdentity = null;
        this._renderedPremarketHtml = null;
        this._renderedPremarketData = null;
        shadow.innerHTML = '<style>:host{display:block;height:100%}iframe{display:block;width:100%;height:100%;border:0}</style>';
        const frame = document.createElement('iframe');
        frame.dataset.airFrame = '1';
        frame.title = data.title || '';
        this._frameView = data.frame_view || null;
        const scrollKey = this._activeScrollKey();
        this._scrollKey = scrollKey;
        frame.addEventListener('load', () => {
            if (frame.contentWindow && this._frameView) frame.contentWindow.postMessage(this._frameView, window.location.origin);
            if (frame.contentWindow && this._frameVersions) frame.contentWindow.postMessage(this._frameVersions, window.location.origin);
            this._enterFrame(frame, scrollKey);
        });
        frame.setAttribute('src', data.iframe_src);
        shadow.appendChild(frame);
    }

    _currentFrame() {
        const shadow = this._shadow();
        return shadow ? shadow.querySelector('iframe[data-air-frame]') : null;
    }

    /** 嵌入的报告页发来的消息：点个股用全站个股弹窗打开；Esc 关主站弹窗，没有可关的再交回报告页。 */
    _handleFrameMessage(event) {
        const frame = this._currentFrame();
        if (!frame || event.source !== frame.contentWindow || event.origin !== window.location.origin) return;
        const data = event.data || {};
        const helper = window.CnThemeTrackerTab;
        // 报告页回报的视图（ctt:state / utt:state）不是要固定的那个，就再切回去
        const view = this._frameView;
        if (view && data.type === view.type.replace(':set-tab', ':state') && data.tab !== view.tab) {
            frame.contentWindow.postMessage(view, window.location.origin);
        }
        if (data.type === 'ctt:open-stock' && helper) helper.openStockPopup(data);
        // 节点时间线顶栏里点了另一个版本：照主站版本按钮的做法切过去（整页按那一版重新嵌入）
        if (data.type === 'air:select-version') {
            const report = this.state.reports.find((item) => item.report_key === this.state.activeKey);
            if (report && AIR_FRAME_VERSIONS.test(report.report_key)) this._selectVersion(report.report_key, data.value);
        }
        if (data.type === 'ust:open-stock') this._openUsStockFromFrame(data);
        if (data.type === 'ctt:escape' && !(helper && helper.closePopups())) {
            event.source.postMessage({type: 'ctt:escape-unhandled'}, window.location.origin);
        }
    }

    /** 美股节点时间线（2026-11-22）里点代码：用全站个股弹窗按美股打开，同一个节点里的其他代码作为左栏同组。 */
    _openUsStockFromFrame(data) {
        const popup = window.StockMarketPopup;
        const valid = (code) => /^[A-Z][A-Z0-9.\-]{0,6}$/.test(String(code || ''));
        if (!popup || typeof popup.open !== 'function' || !valid(data.code)) return;
        const day = /^\d{4}-\d{2}-\d{2}$/.test(String(data.date || '')) ? String(data.date) : undefined;
        const items = (Array.isArray(data.peers) ? data.peers : []).filter((p) => valid(p.code))
            .map((p) => ({code: `US.${p.code}`, name: String(p.name || p.code), market: 'US', pctText: '—'}));
        const selectedIndex = items.findIndex((item) => item.code === `US.${data.code}`);
        popup.open({
            code: `US.${data.code}`, name: data.name || data.code, market: 'US', anchoredDate: day, relativeTradeDays: 0,
            listContext: items.length > 1 && selectedIndex >= 0 ? {kind: 'group', label: '同一节点的代码', items, selectedIndex} : undefined,
        });
        const active = document.activeElement;
        if (active && active.tagName === 'IFRAME') active.blur();
    }

    _renderReaderLoading() {
        this._leaveReader();
        this._setBriefDockHost(false);
        this._unmountPremarketV2Quote();
        // 正文即将被提示覆盖；保留身份以恢复排序，但不能再视作已显示正文。
        this._renderedPremarketHtml = null;
        this._renderedPremarketData = null;
        const shadow = this._shadow();
        if (shadow) shadow.innerHTML = '<style>:host{display:block}.air-reader-loading{padding:80px 24px;color:var(--air-muted);font:14px/1.7 Arial,"PingFang SC","Microsoft YaHei",sans-serif;text-align:center}</style><div class="air-reader-loading">报告正文加载中…</div>';
    }

    _renderReaderMessage(message, trusted = false) {
        this._leaveReader();
        this._setBriefDockHost(false);
        this._unmountPremarketV2Quote();
        this._renderedPremarketHtml = null;
        this._renderedPremarketData = null;
        const shadow = this._shadow();
        if (!shadow) return;
        shadow.innerHTML = `<style>:host{display:block;font-family:Arial,"PingFang SC","Microsoft YaHei",sans-serif}.air-reader-empty{display:grid;place-items:center;min-height:560px;color:var(--air-muted);font-size:14px;line-height:1.7;text-align:center}.air-reader-empty strong{display:block;margin-bottom:8px;color:var(--air-text-2);font-size:18px}</style>`
            + `<div class="air-reader-empty">${trusted ? message : this._escape(message)}</div>`;
    }

    _renderFatal(message) {
        this._detailSequence += 1;
        this.state.reports = [];
        this._renderReaderMessage(message);
        const timeline = document.querySelector(`${this._rootSel} [data-air-timeline]`);
        if (timeline) timeline.innerHTML = `<div class="air-strip-empty">${this._escape(message)}</div>`;
    }

    _loadViews() {
        try {
            const views = JSON.parse(this._saved(AIR_SETTINGS.view.key, '{}'));
            return views && typeof views === 'object' ? views : {};
        } catch (_) {
            return {};
        }
    }

    _clampView(field, value) {
        const {min, max} = AIR_SETTINGS.view[field];
        if (field === 'w' && Number(value) === 0) return 0;
        return Math.min(max, Math.max(min, Math.round(value)));
    }

    /**
     * 报告类型：卡片键去掉「:报告 id」。题材深度解析一天几份（`cn_theme_deep:<id>`），字号宽度和「记住看哪类」都按类型算，
     * 不按某一份记。其余报告的键本身就是类型。
     */
    _reportFamily(reportKey) {
        return String(reportKey || '').split(':')[0];
    }

    /** 某类报告的字号（px）与宽度（px）：自己调过的优先，其次沿用旧的统一设置，最后是默认值。 */
    _viewFor(reportKey) {
        const own = (reportKey && this.state.views[this._reportFamily(reportKey)]) || {};
        const pick = (field) => {
            const cfg = AIR_SETTINGS.view[field];
            const value = Number.isFinite(Number(own[field])) && own[field] !== null && own[field] !== ''
                ? Number(own[field]) : this._savedNumber(cfg.legacy, cfg.value);
            return this._clampView(field, value);
        };
        return {fs: pick('fs'), w: pick('w')};
    }

    _stepView(field, direction) {
        const key = this.state.activeKey;
        if (!key || !AIR_SETTINGS.view[field]) return;
        const current = this._viewFor(key);
        const cfg = AIR_SETTINGS.view[field];
        const d = Math.sign(direction);
        let next;
        if (d === 0) next = cfg.value;
        else if (field === 'w' && current.w === 0) next = d < 0 ? cfg.max : 0;
        else if (field === 'w' && current.w + d * cfg.step > cfg.max) next = 0;
        else next = this._clampView(field, current[field] + d * cfg.step);
        this._setView(field, next);
    }

    _setView(field, value) {
        const key = this.state.activeKey;
        if (!key) return;
        const current = this._viewFor(key);
        this.state.views = {...this.state.views, [this._reportFamily(key)]: {...current, [field]: this._clampView(field, value)}};
        this._save(AIR_SETTINGS.view.key, JSON.stringify(this.state.views));
        this._applyDisplaySettings();
    }

    /** 宽度输入框：清空、「满屏」或超过上限 = 满屏，其余按像素夹在范围内（与主线题材日报一致）。 */
    _inputView(raw) {
        const text = String(raw || '').trim();
        const value = Number(text);
        const {max} = AIR_SETTINGS.view.w;
        if (text === '' || text === '满屏' || value > max) this._setView('w', 0);
        else if (Number.isFinite(value) && value >= 0) this._setView('w', value);
        else this._applyDisplaySettings();
    }

    /**
     * 把字号、宽度按钮放进报告自己的版面（报告在 Shadow DOM 里、自带脚本不执行，由工作台放置并处理点击）：
     * 报告声明了 `[data-air-view-slot]` 就放那里（终极复盘在目录头），否则放进已知版式的页头，都没有就在报告顶上右对齐放一行。
     */
    /** 报告里宽度输入框（正文、终极复盘目录）：改完回车或离开即生效，回车只负责失焦，双击恢复默认。 */
    _bindViewInputs(shadow) {
        const target = (event) => {
            const inner = event.composedPath ? event.composedPath()[0] : event.target;
            return inner && inner.closest ? inner.closest('[data-air-view-input], [data-ur-toc-input]') : null;
        };
        shadow.addEventListener('change', (event) => {
            const input = target(event);
            if (!input) return;
            if (input.hasAttribute('data-air-view-input')) this._inputView(input.value);
            else this._inputToc(shadow, input.getAttribute('data-ur-toc-input'), input.value);
        });
        shadow.addEventListener('keydown', (event) => {
            const input = target(event);
            if (input && event.key === 'Enter') input.blur();
        });
        shadow.addEventListener('dblclick', (event) => {
            const input = target(event);
            if (!input) return;
            if (input.hasAttribute('data-air-view-input')) this._setView('w', AIR_SETTINGS.view.w.value);
            else this._stepToc(shadow, input.getAttribute('data-ur-toc-input'), 0);
        });
    }

    _mountViewControls(shadow) {
        if (!shadow || shadow.querySelector('.air-view')) return;
        const slot = shadow.querySelector('[data-air-view-slot]')
            || shadow.querySelector('.page-head .cutoff, .brief-head-clock, .rv-why');
        const fsLabel = (slot && slot.getAttribute('data-air-view-fs-label')) || '字号';
        const widthLabel = (slot && slot.getAttribute('data-air-view-width-label')) || '宽度';
        const {w} = AIR_SETTINGS.view;
        // 与主线题材日报顶栏同一交互：A− / 当前字号（点一下恢复默认）/ A+；宽度 − / 可输入的像素值（清空回车 = 满屏，双击恢复默认）/ +
        const controls = document.createElement('span');
        controls.className = 'air-view';
        controls.innerHTML = (
            `<button type="button" data-air-view="fs" data-air-view-step="-1" aria-label="缩小字号">A−</button>`
            + `<button type="button" class="air-view-value" data-air-view="fs" data-air-view-step="0" data-air-view-value="fs" aria-label="恢复默认字号" title="恢复默认字号"></button>`
            + `<button type="button" data-air-view="fs" data-air-view-step="1" aria-label="放大字号">A+</button>`
            + `<span class="sep"></span><span class="k">${widthLabel}</span>`
            + `<button type="button" data-air-view="w" data-air-view-step="-1" aria-label="收窄版面">−</button>`
            + `<input class="v" data-air-view-input="w" inputmode="numeric" aria-label="版面宽度（像素）"`
            + ` title="版面宽度（像素，${w.min}–${w.max}；清空回车 = 满屏；双击恢复默认 ${w.value}）">`
            + `<button type="button" data-air-view="w" data-air-view-step="1" aria-label="加宽版面" title="加到最宽为满屏">+</button>`);
        controls.setAttribute('aria-label', `${fsLabel}与${widthLabel}`);
        if (slot && slot.classList.contains('rv-why')) slot.prepend(controls);
        else if (slot) {
            slot.appendChild(controls);
            // 报告声明的顶栏槽位（终极复盘）：宽度控件右边留版本按钮的位置，由 _renderVersions 填
            if (slot.hasAttribute('data-air-view-slot')) {
                const versions = document.createElement('span');
                versions.className = 'air-view-versions';
                versions.setAttribute('data-air-view-versions', '');
                versions.hidden = true;
                slot.appendChild(versions);
            }
        }
        else {
            const first = Array.from(shadow.children).find((el) => !['STYLE', 'LINK', 'SCRIPT'].includes(el.tagName));
            const row = document.createElement('div');
            row.className = 'air-view-row';
            row.appendChild(controls);
            if (first) first.prepend(row); else shadow.appendChild(row);
        }
    }

    _applyDisplaySettings() {
        const host = document.getElementById(`${this._idPrefix}-report-host`);
        const {fs, w: savedWidth} = this._viewFor(this.state.activeKey);
        // 满屏（0）= 阅读区当前宽度；窗口变化时随 resize 重算
        const w = savedWidth || Math.max(AIR_SETTINGS.view.w.min, (host && host.clientWidth) || AIR_SETTINGS.view.w.value);
        if (host) {
            host.style.setProperty('--air-report-width', `${w}px`);
            host.style.setProperty('--air-w', `${w}px`);
            host.style.setProperty('--air-workbench-fs', `${fs}px`);
            host.style.setProperty('--air-fs', `${fs}px`);
            host.style.setProperty('--cnus-fs', `${fs}px`);
            host.style.setProperty('--cnus-w', `${w}px`);
            host.style.setProperty('--us-premarket-fs', `${fs}px`);
            // 满屏标记：带右侧目录的报告（终极复盘）据此让正文 = 阅读区宽度 − 目录宽度
            host.toggleAttribute('data-air-full', !savedWidth);
        }
        const shadow = host && host.shadowRoot;
        if (!shadow) return;
        shadow.querySelectorAll('[data-air-view-value="fs"]').forEach((el) => { el.textContent = `${fs}px`; });
        shadow.querySelectorAll('[data-air-view-input="w"]').forEach((el) => { el.value = savedWidth ? String(savedWidth) : '满屏'; });
        // 报告里吸顶的目录按阅读区可见高度定最大高度，保证目录最下面的条目总能点到
        if (host.clientHeight > 0) host.style.setProperty('--air-host-h', `${host.clientHeight}px`);
        this._layoutBriefDock(shadow);
    }

    _escape(value) {
        return String(value == null ? '' : value)
            .replaceAll('&', '&amp;').replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;').replaceAll('"', '&quot;')
            .replaceAll("'", '&#39;');
    }
}

/** 美股「AI复盘」（2026-11-05 由「盘前情报」改名，时间轴：盘前消息汇总 → 终极盘前一览 → 主线题材日报 → 终极收盘复盘）：同一工作台，只看美股报告，日期条按美股开市日。 */
class UsAiReviewTab extends AiReviewTab {
    constructor() {
        super('UsAiReview', 'us');
    }
}

if (typeof window !== 'undefined') {
    window.AiReviewTab = AiReviewTab;
    window.UsAiReviewTab = UsAiReviewTab;
}
