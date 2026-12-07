/**
 * A 股「龙虎榜」Tab（P0-龙虎榜席位画像，2026-10-05）：五个小 Tab。
 *   - 今日解读：收盘后生成的龙虎榜资金动向日报（先总后分：标题、总述、要点 → 钱去了哪 → 谁在动 → 明天看什么 → 要避开什么 → 昨日回看），
 *     HTML 自带样式，放进 Shadow DOM 显示，不受主站样式影响；股票名点开右侧抽屉看它的龙虎榜（2026-11-24 起不再弹 K 线，K 线在抽屉头部点名字看），当天上榜的股票名后多一个小「榜」字，
 *     点开报告右侧的抽屉看这只票当天的龙虎榜（与个股榜同一套抽屉内容，抽屉里点资金就地看档案）；席位手感榜名单里的名字点开看这个席位买入那天的龙虎榜，
 *     抽屉里标出这个席位（2026-11-24）；报告里的资金 / 席位名也在这个抽屉里看档案；报告宽度由标题行「宽度 − / +」调，
 *     默认 1300，记在 localStorage 'lhb-report-width-v1'；
 *   - 个股榜：当天每只上榜股一行，按"谁的钱"拆开净买入，附大资金动作（大体量游资名单里的资金与其他千万级游资的多日动作）、风险（三板组标签可悬停看轨迹）；
 *     筛选「大体量游资」= 名单里的资金当天上榜，「我的关注」= 关注的资金 / 席位当天买卖过（取 /api/lhb/subscriptions）；
 *     选「大体量游资」时表格上方出名单表（/api/lhb/day 的 funds，名单由用户定期人工更新），一行一个资金，勾选后只看勾选的资金；
 *     对手盘、上榜原因默认收起，在「列展示」里打开（记在 localStorage 'lhb-board-cols'）。
 *     点一行在表格右侧的抽屉里看这只票：对手盘、资金动作、当天买卖席位、近 20 个上榜日的资金账本；× 或再点同一行关闭。
 *   - 龙头选手（2026-11-13）：在周期图认定的龙头上出手多、反复做的席位，按选手或按龙头看；见 tabs/lhb/lhb_leader_views.js，
 *     本文件只建它的控制器（this.leaders）并把点击、抽屉、日期变化转给它；切到时才取 /api/lhb/leaders。
 *   - 营业部 / 我的关注席位：见 tabs/lhb/lhb_seat_views.js；切到时才取 /api/lhb/seats、/api/lhb/subscriptions。
 * 营业部 / 我的关注席位 / 龙头选手表里的操作芯片、档案里「每笔上榜买卖」的一行（2026-11-24 起都含股票名，K 线在个股抽屉头部点名字看）点开这只票那一天的龙虎榜，左上角「← 席位名」或按 Esc 回到档案（2026-11-13；个股榜的抽屉除外，它跟着所选的行走）。
 * 所有个股抽屉的小图下面是这只票前后的上榜日（之前 5 个、之后 4 个，不晚于页面所选那天），点一个换看那天的席位，日 K 那一列加淡底色、分时换成那天（2026-11-24）。
 * 任何地方的资金 / 席位名（带 data-lhb-holder：今日解读里、个股榜的资金动作、抽屉里的席位与账本、档案里的换席位）点击都打开它的档案
 *（/api/lhb/archive）：个股榜、今日解读在各自右侧抽屉就地打开（个股榜可返回个股），营业部 / 我的关注席位在当前视图的抽屉里打开。
 * 取数：/api/lhb/day（一次带回解读与个股榜），/api/lhb/stock（点行时按需）。日期跟 A 股顶部交易日走，所选日期没有数据时显示之前最近一天。
 * 数据每天收盘后写一次，轮询间隔 5 分钟只为当天晚上数据落地后能自动出现。视图记在 localStorage 'lhb-view'。
 * 标题行的 A− / 百分比 / A+ 调字号：对标题行以下的视图做 CSS zoom（默认 115%），记在 localStorage 'lhb-zoom-v1'。
 */
const LHB_HELP_KEY = 'lhb-tab-info';
const LHB_HELP_HTML = '<div class="qp-help-title">龙虎榜 Tab</div>'
    + '<div class="qp-help-list">'
    + '<div class="qp-help-item"><span class="qp-help-key">今日解读</span><span class="qp-help-desc">收盘后 AI 写的龙虎榜总结：钱去了哪、谁在动、明天看什么、要避开什么。股票名带紫、橘、蓝框的是当前场内热门（偏离名次前排或 60 日趋势新高），名字后的小「榜」表示当天上榜。点股票名在右边看它的龙虎榜（那天没上榜就看之前最近一次）；席位手感榜里点名字，看这个席位买入那天的。K 线在右边抽屉顶上点名字看。</span></div>'
    + '<div class="qp-help-item"><span class="qp-help-key">版本</span><span class="qp-help-desc">同一天 Gemini、DeepSeek 两版都有时出现，可切换对比；默认 Gemini，记住你上次选的。</span></div>'
    + '<div class="qp-help-item"><span class="qp-help-key">个股榜</span><span class="qp-help-desc">每只上榜股的钱按游资、量化、机构这些拆开，点一行看对手盘和资金账本。右边小图下面一行是这只票前后的上榜日，点一个换看那天的席位，日 K 那天加底色。</span></div>'
    + '<div class="qp-help-item"><span class="qp-help-key">龙头选手</span><span class="qp-help-desc">经常在龙头上出手、反复做的席位，只说明谁做得深，不是买入信号。</span></div>'
    + '<div class="qp-help-item"><span class="qp-help-key">营业部</span><span class="qp-help-desc">今天上榜的营业部，点一行看它近三个月的档案。</span></div>'
    + '<div class="qp-help-item"><span class="qp-help-key">我的关注席位</span><span class="qp-help-desc">在档案里点了关注的资金或席位，这里看它今天买卖了什么。</span></div>'
    + '</div><div class="qp-help-note">龙虎榜只公布上榜当天的前五席位，没看到卖出不等于还拿着。</div>';
if (typeof window !== 'undefined' && window.HelpPopover && typeof window.HelpPopover.register === 'function') {
    window.HelpPopover.register(LHB_HELP_KEY, LHB_HELP_HTML);
}

const LHB_FILTERS = [['all', '全部'], ['zt', '涨停'], ['focus', '大体量游资'], ['mine', '我的关注'], ['risk', '有风险']];
const LHB_COLS_KEY = 'lhb-board-cols';
const LHB_VIEWS = ['report', 'leaders', 'board', 'seats', 'subs'];
// 表格 + 右侧档案抽屉的三个视图：营业部、我的关注席位、龙头选手
const LHB_SIDE_VIEWS = ['seats', 'subs', 'leaders'];
// 字号：标题行以下的内容整体按比例缩放（px 写死的表格、抽屉、今日解读报告一起变）；默认 115%，比原先大一档
const LHB_ZOOM = {key: 'lhb-zoom-v1', value: 115, min: 90, max: 170, step: 5};
// 今日解读宽度（视图缩放前的像素）：默认 1300，比原先报告自带的 1500 上限窄，右边留给个股龙虎榜抽屉（2026-10-19 用户定）
const LHB_WIDTH = {key: 'lhb-report-width-v1', value: 1300, min: 800, max: 2400, step: 50};
// 今日解读看哪一版（deepseek / gemini），2026-11-22 Gemini 并排版试跑起
const LHB_VARIANT_KEY = 'lhb-report-variant-v1';
// 放进今日解读 Shadow DOM 的补充样式：宽度改由外层控制；股票名后的「榜」是一个小方块的可点字（2026-11-24 由「龙虎榜」三个字缩成一个字：
// 日报里多数票都上榜，一段话里重复十几次是版面最大的噪音）
const LHB_REPORT_EXTRA_CSS = '<style>.lhb{max-width:none}'
    + '.lhb .lhb-open{margin-left:3px;font-size:12px;line-height:15px;font-weight:400;color:#284a97;border:1px solid #c9d3e8;border-radius:3px;'
    + 'padding:0 2px;cursor:pointer;white-space:nowrap;vertical-align:1px}'
    + '.lhb .lhb-open:hover,.lhb .lhb-open.is-active{color:#fff;background:#284a97;border-color:#284a97}</style>';

const LHB_SEAT_STYLE = {
    COL_ORDER: ['holder', 'category', 'style', 'buy', 'sell', 'net', 'action'],
    HEAD_MAP: {holder: '席位 / 资金', category: '类别', style: '风格', list_window: '榜', buy: '买入', sell: '卖出', net: '净买', action: '动作'},
    SORTABLE: {},
};
const LHB_HISTORY_STYLE = {
    COL_ORDER: ['trade_date', 'holder', 'category', 'net', 'action'],
    HEAD_MAP: {trade_date: '日期', holder: '资金', category: '类别', net: '净买', action: '动作'},
    SORTABLE: {},
};

function _lhbEsc(v) {
    return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function _lhbMoney(v) {
    const n = Number(v);
    if (v == null || isNaN(n)) return '';
    const text = Math.abs(n) >= 1e8 ? (n / 1e8).toFixed(2) + '亿' : (n / 1e4).toFixed(0) + '万';
    return (n > 0 ? '+' : '') + text;
}

function _lhbSigned(v, extraCls) {
    const n = Number(v) || 0;
    return '<b class="' + (n > 0 ? 'lhb-up' : n < 0 ? 'lhb-down' : '') + (extraCls ? ' ' + extraCls : '') + '">' + _lhbMoney(n) + '</b>';
}

function _lhbSimpleStyle(base) {
    const SU = window.QP_SU;
    const c = (n) => window.QP.c(n);
    return Object.assign({}, base, {
        renderCell: function (field, val, row) {
            if (field === 'buy' || field === 'sell') return SU.cell(Number(val) ? _lhbMoney(val).replace('+', '') : '—');
            if (field === 'net') {
                const n = Number(val) || 0;
                return SU.cell(_lhbMoney(n), n > 0 ? c('RED_8') : c('GREEN_8'), '', Math.abs(n) >= 3e7);
            }
            if (field === 'list_window') return SU.cell(Number(val) === 3 ? '三日' : '');
            if (field === 'category') return SU.cell(_lhbEsc(window.LhbSeatViews.catLabel(val)));
            if (field === 'trade_date') return SU.cell(String(val || '').slice(5));
            if (field === 'holder') {
                const seat = row.seat && row.seat !== val ? '<span class="lhb-drawer__seat">' + _lhbEsc(row.seat) + '</span>' : '';
                const name = row.category === '机构' || row.category === '北向'
                    ? _lhbEsc(val) : '<span class="lhb-link" data-lhb-holder="' + _lhbEsc(val) + '">' + _lhbEsc(val) + '</span>';
                return SU.cell('<span class="lhb-drawer__holder">' + name + seat + '</span>');
            }
            return SU.cell(_lhbEsc(val));
        },
        headerBg: () => '',
        sortValueExtractor: (col, val) => val,
        showRowNumber: false,
        tdPadding: '2px 6px',
        thPadding: '2px 6px',
    });
}

/** 当天买卖席位分两段：买入前五按买入额、卖出前五按卖出额从大到小（同一天有多个单日上榜原因时可能超过五个），合计写在段标题右边；最后是全部上榜席位的买入、卖出与净买。
 * 两段是两张表，渲染后由 _lhbAlignSides 把同一列设成两表里较宽的那个宽度，上下列对齐。
 * 同时在两张前五里的席位两段都出现（side = 买卖）。沪市只上一张前五的席位另一边多为 0，显示「—」。 */
function _lhbSeatSides(renderer, seats, focus) {
    const sum = (rows, f) => rows.reduce((a, r) => a + (Number(r[f]) || 0), 0);
    const part = (side, field, title, emptyText) => {
        const rows = seats.filter((r) => r.side === side || r.side === '买卖').sort((a, b) => (Number(b[field]) || 0) - (Number(a[field]) || 0));
        const table = renderer.buildHtml({cols: LHB_SEAT_STYLE.COL_ORDER, rows: rows}, null, {emptyMessage: emptyText, rowAttrs: _lhbFocusRow(focus)});
        // 合计写在段标题右边（2026-10-19 用户：视觉更集中），不再单独占一行压在表格下面
        return '<div class="lhb-drawer__sub">' + title + '<span class="lhb-drawer__subtotal">合计 <b>'
            + _lhbMoney(sum(rows, field)).replace('+', '') + '</b></span></div><div class="lhb-drawer__side">' + table + '</div>';
    };
    const buy = sum(seats, 'buy');
    const sell = sum(seats, 'sell');
    return part('买', 'buy', '买入席位', '没有买入席位') + part('卖', 'sell', '卖出席位', '没有卖出席位')
        + '<div class="lhb-drawer__total lhb-drawer__total--all">全部上榜席位：买入 <b>' + _lhbMoney(buy).replace('+', '') + '</b> · 卖出 <b>'
        + _lhbMoney(sell).replace('+', '') + '</b> · 净买 ' + _lhbSigned(buy - sell) + '</div>';
}

/** 全站个股代码（SZ.002242）→ 龙虎榜用的代码（002242.SZ）。 */
function _lhbTsCode(siteCode) {
    const parts = String(siteCode || '').split('.');
    return parts.length === 2 ? parts[1] + '.' + parts[0] : String(siteCode || '');
}

/** 抽屉表格里标出「从哪个席位点进来的」那一行（席位名或资金名对得上就算）。 */
function _lhbFocusRow(focus) {
    return (row) => (focus && (row.seat === focus || row.holder === focus) ? ' class="lhb-row--focus"' : '');
}

/** 抽屉日期条一格：日期，下面是点进来的那个席位当天在这只票上的净买（没上榜空着）。 */
function _lhbDayButton(d, st) {
    const date = String(d.date);
    const net = d.focus_net == null ? null : Number(d.focus_net);
    const cls = 'lhb-day' + (date === st.selected ? ' is-sel' : '') + (date === st.anchor ? ' is-anchor' : '');
    const tip = date + (date === st.anchor ? '（打开时的那一天，日 K 上的「目标日」）' : '')
        + (st.focus ? (net == null ? ' · ' + st.focus + ' 这天没上榜' : ' · ' + st.focus + ' 这天净买 ' + _lhbMoney(net)) : '');
    const sub = st.focus ? '<i class="' + (net > 0 ? 'lhb-up' : net < 0 ? 'lhb-down' : '') + '">' + (net == null ? '' : _lhbMoney(net)) + '</i>' : '';
    return '<button type="button" class="' + cls + '" data-lhb-day="' + _lhbEsc(date) + '" title="' + _lhbEsc(tip) + '">'
        + _lhbEsc(date.slice(5)) + sub + '</button>';
}

/** 买入、卖出两张席位表的列对齐：逐列取两表表头单元格宽度的较大值，写回两表的表头（列宽由表头决定）。 */
function _lhbAlignSides(container) {
    const tables = Array.from(container.querySelectorAll('.lhb-drawer__side table'));
    const heads = tables.map((t) => (t.tHead && t.tHead.rows[0] ? Array.from(t.tHead.rows[0].cells) : []));
    if (heads.length < 2 || heads.some((h) => h.length !== heads[0].length)) return;
    heads.forEach((h) => h.forEach((c) => { c.style.width = ''; c.style.minWidth = ''; }));
    const widths = heads[0].map((_, i) => Math.max(...heads.map((h) => h[i].getBoundingClientRect().width)));
    // getBoundingClientRect 量到的是视图缩放后的宽度，写回样式要换回缩放前的像素
    const zoom = widths.length ? heads[0][0].getBoundingClientRect().width / (heads[0][0].offsetWidth || 1) : 1;
    heads.forEach((h) => h.forEach((c, i) => {
        const w = Math.ceil(widths[i] / (zoom || 1)) + 'px';
        c.style.width = w;
        c.style.minWidth = w;
    }));
}

class LhbTab extends BaseTab {
    constructor() {
        super('Lhb', {refreshInterval: 300000, apiUrl: '/api/lhb/day'});
        this.view = LhbTab.savedView();
        this.filter = 'all';
        this.optionalCols = LhbTab.savedCols();
        this.data = null;
        this.renderer = null;
        this.detailRenderers = null;
        this.detailCode = null;
        this.loadedReportKey = null;
        this._lastRenderMs = null;
        this.seatMode = LhbTab.saved('lhb-seat-mode', 'seat');
        this.seatCategory = '全部';
        this.seatsData = null;
        this.seatsRenderer = null;
        this.subsData = null;
        this.subsKey = null;
        this.fundPick = new Set();
        this.archiveHolder = null;
        // 营业部 / 我的关注席位里点「今日操作」的某只票：在该视图自己的抽屉里看这只票（{code, date, name}），档案页可「← 返回」它
        this.sideStock = {seats: null, subs: null, report: null, leaders: null};
        // 从档案的某笔买卖点进个股龙虎榜时，记下要返回的资金 / 席位（按抽屉分），以及那份档案的买卖行（抽屉头部取名称、涨幅用）
        this.backHolder = {};
        // 个股榜抽屉从某只票点进档案时记下那只票（{code, date, name}），档案左上角「← 名字」回到它
        this.boardFrom = null;
        this.archiveTrades = [];
        this.leaders = window.LhbLeaderViews ? window.LhbLeaderViews.create(this) : null;
        this.miniCharts = {};
        // 各抽屉正在看的个股：{code, anchor 打开时那天, selected 日期条选中的那天, focus 点进来的席位, row, days 上榜日, token}
        this.detailState = {};
        this.scrollByView = {};
        this.zoom = LhbTab.savedZoom();
        this.reportWidth = LhbTab.savedNumber(LHB_WIDTH);
        // 今日解读版本（2026-11-22 Gemini 并排版试跑；2026-11-23 主人定切 Gemini 首选，没点过的默认 Gemini）：记住用户选的；
        // 某天没有 Gemini 版时临时显示 DeepSeek，不改写这个选择
        this.reportVariant = LhbTab.saved(LHB_VARIANT_KEY, 'gemini') === 'deepseek' ? 'deepseek' : 'gemini';
        const host = document.getElementById('content-container-Lhb');
        if (host) {
            if (window.QPSubtabOrder) {
                window.QPSubtabOrder.attach(host.querySelector('.qp-subtabs'),
                    {key: 'lhb-subtab-order', idAttr: 'data-lhb-view', label: '龙虎榜'});
            }
            host.addEventListener('click', (event) => this._onClick(event));
            if (window.HelpPopover && typeof window.HelpPopover.bind === 'function') {
                window.HelpPopover.bind(host, {htmlByKey: {[LHB_HELP_KEY]: LHB_HELP_HTML}});
            }
        }
        this._showView();
        this._applyZoom();
        this._applyWidth();
        this._onResize = () => this._syncSticky();
        window.addEventListener('resize', this._onResize);
        // 切到本 Tab 时小 Tab 行从隐藏变为有尺寸、顶部导航换行变高，都会触发重量，吸顶位置随之更新
        if (host && typeof window.ResizeObserver === 'function') {
            this._stickyObserver = new window.ResizeObserver(() => this._syncSticky());
            const head = host.querySelector('.lhb-tab__head');
            if (head) this._stickyObserver.observe(head);
            document.querySelectorAll('.tab-header').forEach((h) => this._stickyObserver.observe(h));
        }
    }

    static savedZoom() {
        const n = Number(LhbTab.saved(LHB_ZOOM.key, LHB_ZOOM.value));
        return Number.isFinite(n) && n >= LHB_ZOOM.min && n <= LHB_ZOOM.max ? n : LHB_ZOOM.value;
    }

    static savedNumber(spec) {
        const n = Number(LhbTab.saved(spec.key, spec.value));
        return Number.isFinite(n) && n >= spec.min && n <= spec.max ? n : spec.value;
    }

    _applyWidth() {
        const host = document.getElementById('content-container-Lhb');
        if (!host) return;
        host.style.setProperty('--lhb-report-width', this.reportWidth + 'px');
        const reset = host.querySelector('[data-lhb-width="0"]');
        if (reset) reset.textContent = String(this.reportWidth);
    }

    _bumpWidth(dir) {
        const next = dir === 0 ? LHB_WIDTH.value : this.reportWidth + dir * LHB_WIDTH.step;
        this.reportWidth = Math.min(LHB_WIDTH.max, Math.max(LHB_WIDTH.min, next));
        try { window.localStorage.setItem(LHB_WIDTH.key, String(this.reportWidth)); } catch (_) {}
        this._applyWidth();
    }

    _applyZoom() {
        const host = document.getElementById('content-container-Lhb');
        if (!host) return;
        host.style.setProperty('--lhb-zoom', String(this.zoom / 100));
        host.style.setProperty('--lhb-unzoom', String(100 / this.zoom));
        const reset = host.querySelector('[data-lhb-zoom="0"]');
        if (reset) reset.textContent = this.zoom + '%';
    }

    /**
     * 右侧抽屉吸顶在页面顶部吸顶导航（.tab-header）的下沿，不再被导航盖住表头（2026-10-17 用户反馈）。
     * 导航高度随窗口宽度换行变化，量出来写进 --lhb-sticky-top（本 Tab 的小 Tab 行也吸顶在这里）；小 Tab 行高度写进 --lhb-head-h，
     * 抽屉吸在它下面；抽屉所在区域下方的页面留白写进 --lhb-sticky-gap，
     * 抽屉最大高度扣掉它，拉到页面最底时抽屉被区域底边往上推也不会钻到导航下面。本 Tab 隐藏时不量。样式见 tab_lhb.css。
     */
    _syncSticky() {
        const host = document.getElementById('content-container-Lhb');
        if (!host || typeof window.getComputedStyle !== 'function' || !host.getClientRects().length) return;
        const header = Array.prototype.filter.call(document.querySelectorAll('.tab-header'), (h) => (
            h.offsetParent && window.getComputedStyle(h).position === 'sticky'))[0];
        host.style.setProperty('--lhb-sticky-top', `${header ? Math.ceil(header.getBoundingClientRect().height) : 0}px`);
        const head = host.querySelector('.lhb-tab__head');
        host.style.setProperty('--lhb-head-h', `${head ? Math.ceil(head.getBoundingClientRect().height) : 0}px`);
        const wrap = host.querySelector('.lhb-tab__view:not([hidden]) .lhb-board-wrap');
        if (wrap) {
            const gap = document.documentElement.scrollHeight - (wrap.getBoundingClientRect().bottom + window.scrollY);
            host.style.setProperty('--lhb-sticky-gap', `${Math.max(0, Math.ceil(gap))}px`);
        }
    }

    _bumpZoom(dir) {
        const next = dir === 0 ? LHB_ZOOM.value : this.zoom + dir * LHB_ZOOM.step;
        this.zoom = Math.min(LHB_ZOOM.max, Math.max(LHB_ZOOM.min, next));
        try { window.localStorage.setItem(LHB_ZOOM.key, String(this.zoom)); } catch (_) {}
        this._applyZoom();
    }

    static savedView() {
        const v = LhbTab.saved('lhb-view', 'report');
        return LHB_VIEWS.indexOf(v) >= 0 ? v : 'report';
    }

    static saved(key, fallback) {
        try {
            return window.localStorage.getItem(key) || fallback;
        } catch (_) {
            return fallback;
        }
    }

    static savedCols() {
        try {
            const saved = JSON.parse(window.localStorage.getItem(LHB_COLS_KEY) || '{}');
            return saved && typeof saved === 'object' ? saved : {};
        } catch (_) {
            return {};
        }
    }

    async fetchData() {
        this._lastUrl = this.buildApiUrl();
        const res = await window.QP.fetchJson(this._lastUrl, {metrics: true});
        return res && res.data ? res.data : res;
    }

    hasContent() {
        return Boolean(this.data);
    }

    render(data) {
        const prevDate = this.data && this.data.trade_date;
        this.data = data || {};
        if (prevDate && prevDate !== this.data.trade_date) {
            this._closeDetail(false);
            this.seatsData = null;
            this.subsData = null;
            if (this.leaders) this.leaders.reset();
            this._closeArchive();
        }
        this._renderStatus();
        this._renderReport();
        this._renderBoard();
        if (this.filter === 'mine') this._ensureSubs().then(() => this._renderBoard());
        this._loadActiveView();
        this._applyPendingFocus();
    }

    /** 别的页面要求打开某只票（AI 解盘终极复盘的「去龙虎榜」）：先记下，取到那一天的数据后再打开。 */
    static focusStock(tsCode, tradeDate) {
        LhbTab.pendingFocus = {code: tsCode, date: String(tradeDate || '').slice(0, 10)};
    }

    /** 数据是要求的那一天就切到个股榜、打开这只票的抽屉并把它滚到视野里；日期对不上（那天没有龙虎榜）就放弃。 */
    _applyPendingFocus() {
        const focus = LhbTab.pendingFocus;
        if (!focus || !this.data || !this.data.trade_date) return;
        LhbTab.pendingFocus = null;
        if (focus.date && String(this.data.trade_date).slice(0, 10) !== focus.date) return;
        if (this.view !== 'board') this._switchView('board');
        this._openDetail(focus.code);
        const row = document.querySelector('#lhb-board-table tr[data-lhb-code="' + focus.code + '"]');
        if (row && typeof row.scrollIntoView === 'function') row.scrollIntoView({block: 'center'});
    }

    _onClick(event) {
        const zoom = event.target.closest('[data-lhb-zoom]');
        if (zoom) {
            this._bumpZoom(Number(zoom.getAttribute('data-lhb-zoom')));
            return;
        }
        const width = event.target.closest('[data-lhb-width]');
        if (width) {
            this._bumpWidth(Number(width.getAttribute('data-lhb-width')));
            return;
        }
        const variant = event.target.closest('[data-lhb-variant]');
        if (variant) {
            this.reportVariant = variant.getAttribute('data-lhb-variant') === 'gemini' ? 'gemini' : 'deepseek';
            try { window.localStorage.setItem(LHB_VARIANT_KEY, this.reportVariant); } catch (_) {}
            this._renderReport();
            return;
        }
        const dayBtn = event.target.closest('.lhb-drawer [data-lhb-day]');
        if (dayBtn) {
            this._selectDetailDay(this._drawerWhere(dayBtn), dayBtn.getAttribute('data-lhb-day'));
            return;
        }
        const tab = event.target.closest('[data-lhb-view]');
        if (tab) {
            this._switchView(tab.getAttribute('data-lhb-view'));
            return;
        }
        const sub = event.target.closest('[data-lhb-sub]');
        if (sub) {
            const on = window.LhbSeatViews.toggleSub(sub.getAttribute('data-lhb-sub'));
            sub.classList.toggle('is-on', on);
            sub.textContent = on ? '★ 已关注' : '☆ 关注';
            this.subsData = null;
            if (this.filter === 'mine') this._renderBoard();
            return;
        }
        const pick = event.target.closest('[data-lhb-fund-pick]');
        if (pick) {
            const holder = pick.getAttribute('data-lhb-fund-pick');
            if (this.fundPick.has(holder)) this.fundPick.delete(holder); else this.fundPick.add(holder);
            this._renderBoard();
            return;
        }
        if (event.target.closest('[data-lhb-fund-clear]')) {
            this.fundPick.clear();
            this._renderBoard();
            return;
        }
        const stock = event.target.closest('[data-lhb-stock]');
        // 营业部 / 我的关注席位 / 龙头选手里的操作芯片：整个芯片（含股票名，2026-11-24 用户：看席位的操作时点股票直接看它的龙虎榜，
        // K 线在个股抽屉头部点名字看）在抽屉里看这只票那天的龙虎榜；所在行的资金 / 席位当作点进来的席位，抽屉里标出它每天的买卖
        if (stock && LHB_SIDE_VIEWS.indexOf(this.view) >= 0) {
            event.stopPropagation();
            const s = this.sideStock[this.view];
            const code = stock.getAttribute('data-lhb-stock');
            const date = stock.getAttribute('data-lhb-stock-date') || this.data.trade_date;
            const seatRow = stock.closest('tr[data-lhb-row-holder]');
            if (s && s.code === code && s.date === date) this._closeArchive();
            else this._openDetail(code, this.view, date, null, {focus: seatRow ? seatRow.getAttribute('data-lhb-row-holder') : null});
            return;
        }
        const back = event.target.closest('[data-lhb-back]');
        if (back) {
            const where = this._drawerWhere(back);
            const s = where === 'board' ? this.boardFrom : this.sideStock[where];
            if (s) this._openDetail(s.code, where, s.date, null, {name: s.name, focus: s.focus});
            return;
        }
        const backHolder = event.target.closest('[data-lhb-back-holder]');
        if (backHolder) {
            this._backToArchive(this._drawerWhere(backHolder));
            return;
        }
        // 档案里的每笔买卖：整行（含股票名，2026-11-24 用户：龙虎榜 Tab 里点股票都打开它的龙虎榜，K 线在个股抽屉头部点名字看）
        // 都在同一个抽屉里看这只票那天的龙虎榜，左上角可回到档案；个股榜的抽屉也一样
        const tradeRow = event.target.closest('.lhb-drawer tr[data-lhb-trade-stock]');
        if (tradeRow && !event.target.closest('th')) {
            event.stopPropagation();
            if (this.archiveHolder) {
                const nameEl = tradeRow.querySelector('[data-stock-name]');
                this._openDetail(tradeRow.getAttribute('data-lhb-trade-stock'), this._drawerWhere(tradeRow),
                    tradeRow.getAttribute('data-lhb-trade-date'), this.archiveHolder, {name: nameEl ? nameEl.getAttribute('data-stock-name') : null});
            }
            return;
        }
        const holder = event.target.closest('[data-lhb-holder]');
        if (holder) {
            event.stopPropagation();
            // 今日解读右侧抽屉里的资金 / 席位就地看档案（可返回这只票），不跳到「营业部」
            const inReport = this.view === 'report' && holder.closest('#lhb-report-drawer');
            this.openArchive(holder.getAttribute('data-lhb-holder'), this.view === 'board' ? 'board' : inReport ? 'report' : null);
            return;
        }
        if (this.view === 'leaders' && this.leaders && this.leaders.onClick(event)) return;
        const mode = event.target.closest('[data-lhb-seat-mode]');
        if (mode) {
            this.seatMode = mode.getAttribute('data-lhb-seat-mode');
            try { window.localStorage.setItem('lhb-seat-mode', this.seatMode); } catch (_) {}
            this._renderSeats();
            return;
        }
        const cat = event.target.closest('[data-lhb-seat-cat]');
        if (cat) {
            this.seatCategory = cat.getAttribute('data-lhb-seat-cat');
            this._renderSeats();
            return;
        }
        const seatRow = event.target.closest('#lhb-seats-table tr[data-lhb-row-holder], #lhb-subs-table tr[data-lhb-row-holder], '
            + '#lhb-leaders-table tr[data-lhb-row-holder]');
        if (seatRow && !event.target.closest('th')) {
            this.sideStock[this.view] = null;
            this.openArchive(seatRow.getAttribute('data-lhb-row-holder'), null);
            return;
        }
        const filter = event.target.closest('[data-lhb-filter]');
        if (filter) {
            this.filter = filter.getAttribute('data-lhb-filter');
            this._renderBoard();
            if (this.filter === 'mine') this._ensureSubs().then(() => this._renderBoard());
            return;
        }
        const col = event.target.closest('[data-lhb-col]');
        if (col) {
            const key = col.getAttribute('data-lhb-col');
            this.optionalCols[key] = !this.optionalCols[key];
            try { window.localStorage.setItem(LHB_COLS_KEY, JSON.stringify(this.optionalCols)); } catch (_) {}
            this._renderBoard();
            return;
        }
        if (event.target.closest('[data-lhb-close]')) {
            if (event.target.closest('#lhb-board-detail')) this._closeDetail(true);
            else this._closeArchive();
            return;
        }
        if (event.target.closest('[data-lhb-tag], th')) return;
        const row = event.target.closest('#lhb-board-table tr[data-lhb-code]');
        // 其余地方的股票名（龙头选手按龙头的名字等）：在当前视图的抽屉里看它的龙虎榜，那天没上榜就看之前最近一次；
        // 抽屉头部的名字除外，那里点开全站个股弹窗看 K 线。个股榜的行里点名字同点这一行
        const nameLink = event.target.closest('.stock-name-link[data-stock-code]');
        if (nameLink && !nameLink.closest('.lhb-drawer__head')) {
            event.stopPropagation();
            if (!row) {
                this._openStockName(nameLink);
                return;
            }
        }
        if (!row) return;
        const code = row.getAttribute('data-lhb-code');
        if (code === this.detailCode) this._closeDetail(true);
        else this._openDetail(code);
    }

    /** 股票名（带全站个股代码）在抽屉里看它的龙虎榜：日子取名字上锚定的那天（没有就页面那天），那天没上榜看之前最近一次上榜。 */
    _openStockName(link) {
        const where = link.closest('.lhb-drawer') ? this._drawerWhere(link)
            : (this.view === 'board' || LHB_SIDE_VIEWS.indexOf(this.view) >= 0 ? this.view : 'report');
        const code = _lhbTsCode(link.getAttribute('data-stock-code'));
        const date = String(link.getAttribute('data-anchored-date') || this.data.trade_date).slice(0, 10);
        const open = where === 'board' ? this.detailCode : (this.sideStock[where] && this.sideStock[where].code);
        if (open === code && !this.archiveHolder) {
            if (where === 'board') this._closeDetail(true);
            else this._closeArchive();
            return;
        }
        this._openDetail(code, where, date, null, {name: link.getAttribute('data-stock-name'), nearest: true});
    }

    _showView() {
        document.querySelectorAll('#content-container-Lhb [data-lhb-view]').forEach((b) => {
            const on = b.getAttribute('data-lhb-view') === this.view;
            b.classList.toggle('active', on);
            b.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        LHB_VIEWS.forEach((v) => {
            const el = document.getElementById('lhb-view-' + v);
            if (el) el.hidden = this.view !== v;
        });
        const width = document.querySelector('#content-container-Lhb .lhb-width');
        if (width) width.hidden = this.view !== 'report';
        this._renderVariantSwitch();
    }

    /** 切小 Tab 时记下当前视图的页面滚动位置，切回来恢复到原处（2026-10-19 用户：回到今日解读不要跳回最顶上）。 */
    _switchView(view) {
        if (view !== this.view) this.scrollByView[this.view] = window.scrollY;
        this.view = view;
        try { window.localStorage.setItem('lhb-view', view); } catch (_) {}
        this._showView();
        this._loadActiveView();
        const y = this.scrollByView[view];
        if (y != null) window.requestAnimationFrame(() => window.scrollTo(window.scrollX, y));
    }

    _loadActiveView() {
        if (!this.data || !this.data.trade_date) return;
        if (this.view === 'seats' && !this.seatsData) this._loadSeats();
        if (this.view === 'subs') this._loadSubs();
        if (this.view === 'leaders' && this.leaders) this.leaders.load();
    }

    async _loadSeats() {
        const url = '/api/lhb/seats?' + new URLSearchParams({trade_date: this.data.trade_date}).toString();
        const res = await window.QP.fetchJson(url);
        this.seatsData = res && res.data ? res.data : res;
        this._renderSeats();
    }

    _renderSeats() {
        const controls = document.getElementById('lhb-seats-controls');
        const container = document.getElementById('lhb-seats-table');
        const V = window.LhbSeatViews;
        if (!controls || !container || !V || !this.seatsData) return;
        if (!this.seatsRenderer) this.seatsRenderer = new StockTableRenderer(V.SEAT_STYLE);
        const rows = V.seatRows(this.seatsData, this.seatMode, this.seatCategory);
        container.innerHTML = this.seatsRenderer.buildHtml({cols: V.SEAT_STYLE.COL_ORDER, rows: rows}, this.seatsRenderer.getSort(), {
            rowAttrs: (row) => (row.archive ? ' data-lhb-row-holder="' + _lhbEsc(row.holder) + '"' : '')
                + ' class="lhb-board__row' + (row.holder === this.archiveHolder ? ' lhb-board__row--active' : '') + '"',
            emptyMessage: '没有符合条件的营业部',
        });
        this.seatsRenderer.bindSortEvents(container, () => this._renderSeats());
        this._markStockChips('seats');
        const title = PanelHeader.buildTitleBar({
            titleText: '龙虎榜营业部', tradeDate: this.seatsData.trade_date, layout: 'inline', rowCount: rows.length,
            wifiHtml: window.DebugPopover ? window.DebugPopover.iconHtml({delayS: null}) : '',
        });
        const modeGroup = SelectionControls.buildGroup({
            kind: 'single', label: '看法', dataAttribute: 'data-lhb-seat-mode',
            items: [{value: 'seat', label: '按席位', selected: this.seatMode === 'seat'},
                {value: 'fund', label: '按资金（同一笔钱的多个席位合并）', selected: this.seatMode === 'fund'}],
        });
        const catGroup = SelectionControls.buildGroup({
            kind: 'single', label: '类别', dataAttribute: 'data-lhb-seat-cat',
            items: V.CATEGORIES.map((c) => ({value: c, label: V.catLabel(c), selected: this.seatCategory === c})),
        });
        controls.innerHTML = title + '<div class="lhb-board__controls">' + modeGroup + catGroup + '</div>';
        if (window.DebugPopover) window.DebugPopover.attach(controls, {});
    }

    /** 关注的资金 / 席位当天的动作（「我的关注席位」视图与个股榜「我的关注」筛选共用）；关注列表或日期变了才重取。 */
    async _ensureSubs() {
        const V = window.LhbSeatViews;
        if (!V || !this.data || !this.data.trade_date) return null;
        const holders = V.subs();
        const key = this.data.trade_date + '|' + holders.join('|');
        if (this.subsData && this.subsKey === key) return this.subsData;
        if (!holders.length) {
            this.subsData = {trade_date: this.data.trade_date, items: []};
        } else {
            const url = '/api/lhb/subscriptions?' + new URLSearchParams({trade_date: this.data.trade_date, holders: holders.join('|')}).toString();
            const res = await window.QP.fetchJson(url);
            this.subsData = res && res.data ? res.data : res;
        }
        this.subsKey = key;
        return this.subsData;
    }

    async _loadSubs() {
        const host = document.getElementById('lhb-subs-list');
        const V = window.LhbSeatViews;
        if (!host || !V) return;
        const data = await this._ensureSubs();
        if (data) this._renderSubs();
    }

    _renderSubs() {
        const host = document.getElementById('lhb-subs-list');
        const V = window.LhbSeatViews;
        if (!host || !V || !this.subsData) return;
        const rows = V.subsRows(this.subsData);
        if (!rows.length) {
            host.innerHTML = V.EMPTY_SUBS;
            return;
        }
        if (!this.subsRenderer) this.subsRenderer = new StockTableRenderer(V.SUBS_STYLE);
        const title = PanelHeader.buildTitleBar({
            titleText: '我的关注席位', tradeDate: this.subsData.trade_date, layout: 'inline', rowCount: rows.length,
            wifiHtml: window.DebugPopover ? window.DebugPopover.iconHtml({delayS: null}) : '',
        });
        host.innerHTML = title + '<div id="lhb-subs-table">' + this.subsRenderer.buildHtml({cols: V.SUBS_STYLE.COL_ORDER, rows: rows},
            this.subsRenderer.getSort(), {
                rowAttrs: (row) => ' data-lhb-row-holder="' + _lhbEsc(row.holder) + '" class="lhb-board__row'
                    + (row.holder === this.archiveHolder ? ' lhb-board__row--active' : '') + '"',
            }) + '</div>';
        this.subsRenderer.bindSortEvents(host.querySelector('#lhb-subs-table'), () => this._renderSubs());
        this._markStockChips('subs');
        if (window.DebugPopover) window.DebugPopover.attach(host, {});
    }

    /** 关注的资金 / 席位当天买卖过的股票代码；还没取到返回 null。 */
    _mineCodes() {
        const d = this.subsData;
        if (!d || !this.data || this.subsKey !== this.data.trade_date + '|' + window.LhbSeatViews.subs().join('|')) return null;
        const codes = new Set();
        (d.items || []).forEach((x) => { if (x.today) (x.trades || []).forEach((t) => codes.add(t.ts_code)); });
        return codes;
    }

    _archiveDrawer(where) {
        return document.getElementById({board: 'lhb-board-detail', subs: 'lhb-subs-drawer', report: 'lhb-report-drawer',
            leaders: 'lhb-leaders-drawer'}[where]
            || 'lhb-seats-drawer');
    }

    /** 某个元素在哪个抽屉里：'board' / 'seats' / 'subs'。 */
    _drawerWhere(el) {
        const drawer = el.closest('.lhb-drawer');
        const id = drawer ? drawer.id : '';
        return {'lhb-seats-drawer': 'seats', 'lhb-subs-drawer': 'subs', 'lhb-report-drawer': 'report', 'lhb-leaders-drawer': 'leaders'}[id] || 'board';
    }

    _disposeMini(where) {
        if (this.miniCharts[where]) this.miniCharts[where].dispose();
        this.miniCharts[where] = null;
    }

    /** 营业部 / 我的关注席位表里，正在右侧抽屉里看的那只票高亮。 */
    _markStockChips(where) {
        const host = document.getElementById({subs: 'lhb-subs-table', leaders: 'lhb-leaders-table'}[where] || 'lhb-seats-table');
        if (!host) return;
        const s = this.sideStock[where];
        host.querySelectorAll('[data-lhb-stock]').forEach((el) => el.classList.toggle('is-active', Boolean(s)
            && el.getAttribute('data-lhb-stock') === s.code && (el.getAttribute('data-lhb-stock-date') || this.data.trade_date) === s.date));
    }

    /** 今日解读里，正在右侧抽屉里看的那只票，名字后的「榜」高亮。 */
    _markReportStocks() {
        const host = document.getElementById('lhb-report-host');
        const shadow = host && host.shadowRoot;
        if (!shadow) return;
        const s = this.sideStock.report;
        shadow.querySelectorAll('[data-lhb-report-stock]').forEach((el) => el.classList.toggle('is-active',
            Boolean(s) && el.getAttribute('data-lhb-report-stock') === s.code
            && (el.getAttribute('data-lhb-stock-date') || this.data.trade_date) === s.date));
    }

    /** 今日解读里当天上榜的股票，名字（及其后的当天涨幅）后面加一个「榜」，点开右侧抽屉看这只票当天的龙虎榜。
     *  席位手感榜「命中的龙头」这类名单（容器带 data-no-board-link）不加，名单只看名字和热门框。 */
    _addReportStockLinks(shadow) {
        const codes = new Map((this.data.rows || []).map((r) => [r.code, r.ts_code]));
        shadow.querySelectorAll('.stock-name-link[data-stock-code]').forEach((link) => {
            const tsCode = codes.get(link.getAttribute('data-stock-code'));
            if (!tsCode || link.closest('[data-no-board-link]')) return;
            const next = link.nextElementSibling;
            const after = next && next.classList.contains('pc') ? next : link;
            after.insertAdjacentHTML('afterend', '<span class="lhb-open" data-lhb-report-stock="' + _lhbEsc(tsCode)
                + '" title="在右侧看这只票当天的龙虎榜">榜</span>');
        });
    }

    /** 从档案点进个股龙虎榜之后，回到那份档案（左上角的返回按钮与 Esc 都走这里）。 */
    _backToArchive(where) {
        const holder = this.backHolder[where];
        if (!holder) return;
        this.backHolder[where] = null;
        this.sideStock[where] = null;
        this.openArchive(holder, where, false);
    }

    /** 抽屉显示「从档案点进来的个股」时登记 Esc = 返回档案；其余状态取消登记（Esc 交还给页面上别的弹层）。 */
    _syncDrawerEsc(where, drawer) {
        if (!window.QPEscStack || !drawer) return;
        if (this.backHolder[where]) window.QPEscStack.push(drawer, () => this._backToArchive(where));
        else window.QPEscStack.remove(drawer);
    }

    _closeArchive() {
        this.archiveHolder = null;
        this.backHolder = {};
        this.sideStock = {seats: null, subs: null, report: null, leaders: null};
        ['seats', 'subs', 'report', 'leaders'].forEach((k) => { this._disposeMini(k); this.detailState[k] = null; });
        ['lhb-seats-drawer', 'lhb-subs-drawer', 'lhb-report-drawer', 'lhb-leaders-drawer'].forEach((id) => {
            const el = document.getElementById(id);
            if (el && window.QPEscStack) window.QPEscStack.remove(el);
            if (el) { el.hidden = true; el.innerHTML = ''; }
        });
        if (this.seatsData) this._renderSeats();
        if (this.subsData) this._renderSubs();
        if (this.leaders) this.leaders.render();
        this._markReportStocks();
    }

    /** 打开资金 / 席位档案：个股榜里就地替换抽屉（可返回个股）；关注席位页在它自己的抽屉；其他地方切到「营业部」。
     *  fromStock=false：从个股回到档案（左上角「← 席位名」）时不再记「从哪只票来」，档案头部不出返回个股的按钮。 */
    async openArchive(holder, where, fromStock = true) {
        if (!holder || !this.data || !this.data.trade_date) return;
        let target = where;
        if (!target) {
            target = this.view === 'subs' || this.view === 'leaders' ? this.view : 'seats';
            if (this.view !== target) this._switchView(target);
        }
        const drawer = this._archiveDrawer(target);
        if (!drawer) return;
        if (target === 'board') {
            const st = fromStock ? this.detailState.board : null;
            this.boardFrom = st ? {code: st.code, date: st.anchor, name: st.row && st.row.name, focus: st.focus} : null;
        }
        this._disposeMini(target);
        this.detailState[target] = null;
        this.backHolder[target] = null;
        this._syncDrawerEsc(target, drawer);
        this.archiveHolder = holder;
        if (target === 'seats' && this.seatsData) this._renderSeats();
        if (target === 'subs' && this.subsData) this._renderSubs();
        if (target === 'leaders' && this.leaders) this.leaders.render();
        drawer.hidden = false;
        this._syncSticky();
        drawer.innerHTML = '<div class="lhb-drawer__loading">加载 ' + _lhbEsc(holder) + ' 的档案…</div>';
        const url = '/api/lhb/archive?' + new URLSearchParams({trade_date: this.data.trade_date, holder: holder}).toString();
        const res = await window.QP.fetchJson(url);
        if (this.archiveHolder !== holder) return;
        const data = res && res.data ? res.data : res;
        const row = target === 'board' ? this.boardFrom : this.sideStock[target];
        this.archiveTrades = data.trades || [];
        drawer.innerHTML = window.LhbSeatViews.archiveHtml(data, {backLabel: row ? row.name : null, linkTrades: true});
        drawer.scrollTop = 0;
    }

    _renderStatus() {
        const el = document.getElementById('lhb-tab-status');
        if (!el) return;
        const d = this.data;
        if (!d.trade_date) {
            el.textContent = `${d.requested_date || '所选日期'} 的龙虎榜还没出（每个交易日晚上公布后生成）`;
            return;
        }
        el.textContent = `${d.trade_date} 收盘 · 上榜 ${d.rows.length} 只 · 三板组标签 ${d.tags.length} 只`;
    }

    _renderReport() {
        const host = document.getElementById('lhb-report-host');
        if (!host) return;
        let shadow = host.shadowRoot;
        if (!shadow) {
            shadow = host.attachShadow({mode: 'open'});
            // 解读里的资金 / 席位名（data-lhb-holder）点击打开档案；股票名点击在右侧抽屉看它的龙虎榜。
            // 报告在 Shadow DOM 里，document 上的全局委托拿不到点击来源，这里显式把锚点交给公共弹窗。
            shadow.addEventListener('click', (event) => {
                // 顶部节导航（2026-11-24）：Shadow DOM 里的 #锚点不会滚动外层页面，这里按 id 找到那一节再滚过去
                const jump = event.target.closest && event.target.closest('[data-lhb-jump]');
                if (jump) {
                    const target = shadow.getElementById(jump.getAttribute('data-lhb-jump'));
                    if (target) target.scrollIntoView({behavior: 'smooth', block: 'start'});
                    return;
                }
                // 资金 / 席位名：就在报告右侧的抽屉里看它的档案，不切到「营业部」；再点同一个收起
                const el = event.target.closest && event.target.closest('[data-lhb-holder]');
                if (el) {
                    const holder = el.getAttribute('data-lhb-holder');
                    const drawer = document.getElementById('lhb-report-drawer');
                    if (this.archiveHolder === holder && drawer && !drawer.hidden) {
                        this._closeArchive();
                        return;
                    }
                    this.sideStock.report = null;
                    this._markReportStocks();
                    this.openArchive(holder, 'report');
                    return;
                }
                // 名字后的「榜」看当天的龙虎榜；席位手感榜名单里的名字（带买入日）看这个席位买入那天的龙虎榜，抽屉里标出这个席位
                const open = event.target.closest && event.target.closest('[data-lhb-report-stock]');
                if (open) {
                    const code = open.getAttribute('data-lhb-report-stock');
                    const date = open.getAttribute('data-lhb-stock-date') || this.data.trade_date;
                    const hits = open.closest('[data-lhb-focus-seat]');
                    const s = this.sideStock.report;
                    if (s && s.code === code && s.date === date && !this.archiveHolder) this._closeArchive();
                    else this._openDetail(code, 'report', date, null, {name: open.getAttribute('data-lhb-stock-name'),
                        focus: hits ? hits.getAttribute('data-lhb-focus-seat') : null});
                    return;
                }
                // 其余股票名：右侧抽屉看它报告那天的龙虎榜（那天没上榜看之前最近一次），不弹 K 线（2026-11-24 用户）
                const stock = event.target.closest && event.target.closest('.stock-name-link[data-stock-code]');
                if (stock) this._openStockName(stock);
            });
        }
        // 11-30 起 Gemini 首选：当天只有 Gemini 版解读时（report 为空）不管选过哪版都显示 Gemini
        const useGemini = Boolean(this.data.report_gemini) && (this.reportVariant === 'gemini' || !this.data.report);
        const report = useGemini ? this.data.report_gemini : this.data.report;
        this._renderVariantSwitch();
        const key = report ? `${this.data.trade_date}:${useGemini ? 'gemini' : 'deepseek'}:${report.version}` : `none:${this.data.trade_date}`;
        if (key === this.loadedReportKey) return;
        this.loadedReportKey = key;
        shadow.innerHTML = report
            ? LHB_REPORT_EXTRA_CSS + report.html
            : '<div style="padding:16px;color:#888;font-size:15px;">这一天的龙虎榜解读还没有生成（每个交易日晚上龙虎榜公布后生成）。</div>';
        if (report) this._addReportStockLinks(shadow);
        if (this.sideStock.report) this._closeArchive();
    }

    /** 版本切换：只在今日解读、且当天两版都有时显示（11-30 起多数日子只有 Gemini 版）；按钮高亮实际显示的那一版。 */
    _renderVariantSwitch() {
        const box = document.querySelector('#content-container-Lhb .lhb-variant');
        if (!box) return;
        const has = Boolean(this.data && this.data.report_gemini && this.data.report);
        box.hidden = this.view !== 'report' || !has;
        const shown = has && this.reportVariant === 'gemini' ? 'gemini' : 'deepseek';
        box.querySelectorAll('[data-lhb-variant]').forEach((b) => {
            const on = b.getAttribute('data-lhb-variant') === shown;
            b.classList.toggle('is-active', on);
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
    }

    _filteredRows() {
        const rows = this.data.rows || [];
        if (this.filter === 'zt') return rows.filter((r) => r.today_lb > 0);
        if (this.filter === 'focus') {
            const picks = this.fundPick;
            if (picks.size) return rows.filter((r) => (r.focus || []).some((f) => f.kind === '关注资金' && picks.has(f.holder)));
            return rows.filter((r) => Number(r.focus_net) || (r.focus || []).some((f) => f.kind === '关注资金'));
        }
        if (this.filter === 'mine') {
            const codes = this._mineCodes();
            return codes ? rows.filter((r) => codes.has(r.ts_code)) : [];
        }
        if (this.filter === 'risk') return rows.filter((r) => (r.risks || []).length || (r.lhb_tags || []).length);
        return rows;
    }

    _visibleCols() {
        const hidden = new Set(window.LhbBoardStyle.OPTIONAL_COLS.filter((c) => !this.optionalCols[c.key]).map((c) => c.key));
        return window.LhbBoardStyle.COL_ORDER.filter((c) => !hidden.has(c));
    }

    _renderBoard() {
        const controls = document.getElementById('lhb-board-controls');
        const container = document.getElementById('lhb-board-table');
        if (!controls || !container || typeof StockTableRenderer === 'undefined' || !window.LhbBoardStyle) return;
        const start = performance.now();
        const withTurnover = Boolean(this.optionalCols.free_turnover);
        if (!this.renderer || this._rendererTurnover !== withTurnover) {
            // 换手列开关变了就换一份列配置重建渲染器（排序记在本机，重建不丢）
            this.renderer = new StockTableRenderer(window.LhbBoardStyle.withFreeTurnover(withTurnover));
            this._rendererTurnover = withTurnover;
        }
        const sort = this.renderer.getSort();
        const rows = this._filteredRows();
        container.innerHTML = this.renderer.buildHtml({cols: this._visibleCols(), rows: rows, trade_date: this.data.trade_date},
            sort, {
                rowAttrs: (row) => ' data-lhb-code="' + _lhbEsc(row.ts_code) + '" class="lhb-board__row'
                    + (row.ts_code === this.detailCode ? ' lhb-board__row--active' : '') + '"',
                emptyMessage: this._boardEmptyMessage(),
            });
        this.renderer.bindSortEvents(container, () => this._renderBoard());
        this._lastRenderMs = performance.now() - start;
        this._renderControls(controls, rows.length);
        this._renderFunds();
    }

    _boardEmptyMessage() {
        if (!this.data.trade_date) return '这一天的龙虎榜还没出';
        if (this.filter !== 'mine') return '没有符合条件的上榜股';
        if (!window.LhbSeatViews.subs().length) return '还没有关注的席位：在任何资金或席位的档案里点「☆ 关注」';
        return this._mineCodes() ? '你关注的资金 / 席位今天没有上榜' : '加载关注的席位…';
    }

    /** 资金名 → 当天在个股榜上的只数与净买（只算大资金动作里名单内的资金）。 */
    _fundToday() {
        const today = {};
        (this.data.rows || []).forEach((r) => (r.focus || []).forEach((f) => {
            if (f.kind !== '关注资金') return;
            const t = today[f.holder] || (today[f.holder] = {n: 0, net: 0});
            t.n += 1;
            t.net += Number(f.net) || 0;
        }));
        return today;
    }

    /** 筛选「大体量游资」时表格上方的名单表：一行一个资金，当天上榜的排前面；勾选后个股榜只看勾选的资金，不勾选看全部。 */
    _renderFunds() {
        const host = document.getElementById('lhb-board-funds');
        if (!host) return;
        const funds = this.data.funds || [];
        host.hidden = this.filter !== 'focus' || !funds.length;
        if (host.hidden) return;
        const today = this._fundToday();
        const listed = funds.filter((f) => today[f.holder]).sort((a, b) => today[b.holder].net - today[a.holder].net);
        const ordered = listed.concat(funds.filter((f) => !today[f.holder]));
        const picked = ordered.filter((f) => this.fundPick.has(f.holder)).length;
        const row = (f) => {
            const t = today[f.holder];
            const on = this.fundPick.has(f.holder);
            // 名单与最近上榜日取自最新的档案快照；看历史日期时晚于那天的上榜日不显示，免得把之后的事写进当天
            const seen = f.last_seen && String(f.last_seen) <= String(this.data.trade_date) ? _lhbEsc(String(f.last_seen).slice(5)) : '';
            const seats = f.seats.length > 1 || f.seats[0] !== f.holder ? f.seats.map((x) => String(x).split('·').pop()).join('、') : '';
            return '<tr class="' + (on ? 'is-picked' : '') + (t ? '' : ' is-quiet') + '" title="' + _lhbEsc(f.note) + '">'
                + '<td><input type="checkbox" data-lhb-fund-pick="' + _lhbEsc(f.holder) + '"' + (on ? ' checked' : '')
                + ' aria-label="只看 ' + _lhbEsc(f.holder) + '"></td>'
                + '<td class="lhb-funds__name"><span class="lhb-link" data-lhb-holder="' + _lhbEsc(f.holder) + '">' + _lhbEsc(f.holder) + '</span></td>'
                + '<td>' + _lhbEsc(f.kind) + '</td>'
                + '<td class="lhb-funds__seats">' + _lhbEsc(seats) + '</td>'
                + '<td class="lhb-funds__num">' + (t ? t.n + ' 只' : '—') + '</td>'
                + '<td class="lhb-funds__num">' + (t ? _lhbSigned(t.net) : '') + '</td>'
                + '<td class="lhb-funds__num">' + (t ? '当天' : seen) + '</td></tr>';
        };
        host.innerHTML = '<div class="lhb-funds__head"><b>大体量游资名单</b><span class="lhb-drawer__meta">' + funds.length + ' 个 · 当天上榜 '
            + listed.length + ' 个 · 名单定期人工更新 · 勾选只看勾选的资金</span>'
            + (picked ? '<button type="button" class="lhb-drawer__back" data-lhb-fund-clear>清除勾选（已选 ' + picked + ' 个）</button>' : '') + '</div>'
            + '<table class="lhb-funds__table"><thead><tr><th></th><th>资金</th><th>类型</th><th>席位</th><th>当天上榜</th><th>当天净买</th><th>最近上榜</th></tr></thead>'
            + '<tbody>' + ordered.map(row).join('') + '</tbody></table>';
    }

    _renderControls(container, count) {
        const d = this.data;
        const wifiHtml = window.DebugPopover ? window.DebugPopover.iconHtml({delayS: null}) : '';
        const title = PanelHeader.buildTitleBar({
            titleText: '龙虎榜个股榜',
            tradeDate: d.trade_date,
            layout: 'inline',
            renderMs: this._lastRenderMs,
            rowCount: count,
            wifiHtml: wifiHtml,
        });
        const filterGroup = SelectionControls.buildGroup({
            kind: 'single',
            label: '筛选',
            dataAttribute: 'data-lhb-filter',
            items: LHB_FILTERS.map(([value, label]) => ({value: value, label: label, selected: this.filter === value})),
        });
        const colGroup = SelectionControls.buildGroup({
            kind: 'multi',
            label: '列展示',
            dataAttribute: 'data-lhb-col',
            items: window.LhbBoardStyle.OPTIONAL_COLS.map((c) => ({value: c.key, label: c.label, selected: Boolean(this.optionalCols[c.key])})),
        });
        container.innerHTML = title + '<div class="lhb-board__controls">' + filterGroup + colGroup + '</div>';
        if (window.DebugPopover) {
            const meta = window.QP && window.QP.fetchMeta && this._lastUrl ? window.QP.fetchMeta(this._lastUrl) : null;
            window.DebugPopover.attach(container, {
                render_ms: this._lastRenderMs,
                version: meta ? meta.etag : null,
                req_status: meta ? meta.status : null,
            });
        }
    }

    _closeDetail(repaint) {
        this.detailCode = null;
        this.detailState.board = null;
        this.backHolder.board = null;
        this.boardFrom = null;
        this._disposeMini('board');
        const drawer = document.getElementById('lhb-board-detail');
        if (drawer && window.QPEscStack) window.QPEscStack.remove(drawer);
        if (drawer) {
            drawer.hidden = true;
            drawer.innerHTML = '';
        }
        if (repaint) this._renderBoard();
    }

    _drawerHead(row, backHolder) {
        const pct = Number(row.pct_chg) || 0;
        const back = backHolder ? '<button type="button" class="lhb-drawer__back" data-lhb-back-holder="' + _lhbEsc(backHolder)
            + '" title="回到这份档案（Esc）">← ' + _lhbEsc(String(backHolder).split('·').pop()) + '</button>' : '';
        const tags = window.LhbTag ? window.LhbTag.html(row.lhb_tags) : '';
        const name = window.LhbSeatViews.stockLink(row.ts_code, row.name, row.trade_date || this.data.trade_date);
        return '<div class="lhb-drawer__head"><div>' + back + '<b class="lhb-drawer__name">' + name + '</b>'
            + '<span class="lhb-drawer__code">' + _lhbEsc(row.ts_code) + '</span>'
            // 龙头选手里点「做过的龙头」看的是之前某天的榜，手头没有那天的涨幅与归因，只写日期，不显示成 0.00% · 无归因
            + (row.pct_chg == null ? '<span class="lhb-drawer__meta">' + _lhbEsc(row.trade_date || '') + ' 的龙虎榜</span>'
                : '<span class="' + (pct > 0 ? 'lhb-up' : pct < 0 ? 'lhb-down' : '') + '">' + (pct > 0 ? '+' : '') + (pct * 100).toFixed(2) + '%</span>'
                + '<span class="lhb-drawer__meta">' + _lhbEsc(row.position || '') + ' · ' + _lhbEsc(row.concept || '无归因')
                + (row.list_window === '三日' ? ' · 三日榜' : '') + '</span>') + tags + '</div>'
            + '<button type="button" class="lhb-drawer__close" data-lhb-close aria-label="关闭">×</button></div>';
    }

    _drawerFocus(row) {
        const items = (row.focus || []).map((f) => {
            const track = (f.track || []).map((t) => String(t.date).slice(4, 6) + '-' + String(t.date).slice(6) + ' ' + _lhbMoney(t.net)).join(' → ');
            const cost = f.cost ? ' · 成本≈' + f.cost + (f.pnl != null ? '（' + (f.pnl > 0 ? '+' : '') + (f.pnl * 100).toFixed(1) + '%）' : '') : '';
            return '<div class="lhb-drawer__focus"><div><b class="lhb-link" data-lhb-holder="' + _lhbEsc(f.holder) + '">' + _lhbEsc(f.holder) + '</b>'
                + (f.action ? ' <span class="lhb-chip lhb-chip--' + ({'新进': 'buy', '加仓': 'buy', '回补': 'buy', '做T': 't'}[f.action] || 'sell') + '">'
                    + _lhbEsc(f.action) + '</span>' : '')
                + ' ' + _lhbSigned(f.net) + '</div><div class="lhb-drawer__track">' + _lhbEsc(track) + _lhbEsc(cost) + '</div></div>';
        }).join('');
        return items ? '<div class="lhb-drawer__sec">大资金动作</div>' + items : '';
    }

    /** 抽屉头部用的这只票的信息：当天的个股榜里有就用它；「我的关注席位」里没在当天上榜的票，用那一笔买卖自带的名称、涨幅与位置。 */
    _stockRow(tsCode, date, hintName) {
        if (!date || date === this.data.trade_date) {
            const row = (this.data.rows || []).find((r) => r.ts_code === tsCode);
            if (row) return row;
        }
        const pools = [];
        ((this.seatsData && this.seatsData.seats) || []).forEach((x) => pools.push(x.stocks || []));
        ((this.subsData && this.subsData.items) || []).forEach((x) => pools.push(x.trades || []));
        if (this.leaders) this.leaders.stockPool().forEach((list) => pools.push(list));
        pools.push(this.archiveTrades || []);
        for (const list of pools) {
            const t = list.find((x) => x.ts_code === tsCode && (!date || !x.trade_date || x.trade_date === date));
            if (t) return {name: t.name, ts_code: tsCode, pct_chg: t.pct, position: t.position, concept: t.concept,
                list_window: t.three ? '三日' : '一日', trade_date: date};
        }
        return {name: hintName || tsCode, ts_code: tsCode, trade_date: date};
    }

    /**
     * 在右侧抽屉看一只票当天的龙虎榜：个股榜（where='board'）点行，营业部 / 我的关注席位 / 龙头选手（'seats' / 'subs' / 'leaders'）点操作或龙头芯片里的票，
     * 今日解读（'report'）点名字后的「榜」或席位手感榜名单里的名字。
     * 头部下面一左一右是日 K 与分时小图（tabs/lhb/lhb_stock_charts.js），小图下面一行是这只票前后的上榜日（2026-11-24 用户：之前 5 个、之后 4 个，
     * 不晚于页面所选的那天），点一个就在下面看那天的席位，日 K 那一列加淡底色、分时换成那天；打开时的那一天（目标日）一直标着。
     * 再往下是对手盘、大资金动作、买卖席位与资金账本。对手盘与大资金动作来自页面那天的个股榜，看的不是那天就不显示这两段。
     * backHolder：从某份档案的「每笔上榜买卖」点进来时传那份档案的资金 / 席位，头部左上角出「← 席位名」，点它或按 Esc 回到档案。
     * opts.focus：点进来的那个资金 / 席位（席位手感榜的席位、档案的资金），各天的席位表里标出它，日期条下方写它当天的净买；
     * opts.name：手头没有这只票当天行情时，头部用的名字。
     */
    async _openDetail(tsCode, where = 'board', date = null, backHolder = null, opts = {}) {
        const drawer = this._archiveDrawer(where);
        if (!drawer || !tsCode) return;
        const day = date || this.data.trade_date;
        const row = this._stockRow(tsCode, day, opts.name);
        const token = {};
        // backHolder：从这份档案的某笔买卖点进来的，头部给返回按钮、Esc 返回；表里那一行保持选中
        this.archiveHolder = backHolder;
        this.backHolder[where] = backHolder;
        this._syncDrawerEsc(where, drawer);
        if (where === 'board') {
            this.detailCode = tsCode;
            this._detailToken = token;
            this._renderBoard();
        } else {
            this.sideStock[where] = {code: tsCode, date: day, name: row.name, focus: opts.focus || null, token: token};
            if (where === 'seats' && this.seatsData) this._renderSeats();
            if (where === 'subs' && this.subsData) this._renderSubs();
            if (where === 'leaders' && this.leaders) this.leaders.render();
            if (where === 'report') this._markReportStocks();
        }
        const st = {code: tsCode, anchor: day, selected: day, focus: opts.focus || backHolder || null, row: row, days: [], token: token};
        this.detailState[where] = st;
        drawer.hidden = false;
        this._syncSticky();
        this._disposeMini(where);
        drawer.innerHTML = this._drawerHead(row, backHolder) + '<div class="lhb-drawer__charts"></div>'
            + '<div class="lhb-drawer__days" hidden></div>'
            + '<div class="lhb-drawer__body"><div class="lhb-drawer__loading">加载席位明细…</div></div>';
        drawer.scrollTop = 0;
        if (window.LhbStockCharts) this.miniCharts[where] = window.LhbStockCharts.mount(drawer.querySelector('.lhb-drawer__charts'), tsCode, day);
        const detail = await this._fetchStockDay(tsCode, day, st.focus, true, opts.nearest);
        if (this.detailState[where] !== st) return;
        const actual = String(detail.trade_date || day);
        if (actual !== day) {
            // 那天没上榜，改看之前最近一次上榜的日子：头部、小图、表里的选中都换成那天
            st.anchor = st.selected = actual;
            st.row = this._stockRow(tsCode, actual, opts.name);
            if (this.sideStock[where]) this.sideStock[where].date = actual;
            const head = drawer.querySelector('.lhb-drawer__head');
            if (head) head.outerHTML = this._drawerHead(st.row, backHolder);
            this._disposeMini(where);
            if (window.LhbStockCharts) this.miniCharts[where] = window.LhbStockCharts.mount(drawer.querySelector('.lhb-drawer__charts'), tsCode, actual);
            if (where === 'report') this._markReportStocks();
        }
        st.days = detail.board_days || [];
        this._renderDays(where);
        this._renderDetailBody(where, detail, st.anchor);
    }

    async _fetchStockDay(tsCode, day, focus, withDays, nearest) {
        const q = {trade_date: day, ts_code: tsCode};
        if (withDays) {
            q.until = this.data.trade_date;
            if (focus) q.focus = focus;
        }
        if (nearest) q.nearest = '1';
        const res = await window.QP.fetchJson('/api/lhb/stock?' + new URLSearchParams(q).toString());
        return (res && res.data ? res.data : res) || {};
    }

    /** 小图下面的上榜日期条；只有一天上榜就不显示。 */
    _renderDays(where) {
        const st = this.detailState[where];
        const el = this._archiveDrawer(where).querySelector('.lhb-drawer__days');
        if (!st || !el) return;
        el.hidden = st.days.length <= 1;
        if (el.hidden) return;
        const note = st.focus ? '<span class="lhb-days__note">下排是 ' + _lhbEsc(String(st.focus).split('·').pop()) + ' 当天净买</span>' : '';
        el.innerHTML = '<span class="lhb-days__label">上榜日</span>' + st.days.map((d) => _lhbDayButton(d, st)).join('') + note;
    }

    /** 日期条点了某一天：日 K 加底色、分时换那天，下面的席位明细换成那天（取数期间留着上一天的内容、变淡，不清空）。 */
    async _selectDetailDay(where, date) {
        const st = this.detailState[where];
        if (!st || !date || st.selected === date) return;
        st.selected = date;
        const token = {};
        st.dayToken = token;
        this._renderDays(where);
        if (this.miniCharts[where]) this.miniCharts[where].select(date);
        const body = this._archiveDrawer(where).querySelector('.lhb-drawer__body');
        if (body) body.classList.add('is-stale');
        const detail = await this._fetchStockDay(st.code, date, st.focus, false);
        if (this.detailState[where] !== st || st.dayToken !== token) return;
        this._renderDetailBody(where, detail, date);
    }

    _renderDetailBody(where, detail, day) {
        const st = this.detailState[where];
        const body = this._archiveDrawer(where).querySelector('.lhb-drawer__body');
        if (!st || !body) return;
        if (!this.detailRenderers) {
            this.detailRenderers = {
                seats: new StockTableRenderer(_lhbSimpleStyle(LHB_SEAT_STYLE)),
                history: new StockTableRenderer(_lhbSimpleStyle(LHB_HISTORY_STYLE)),
            };
        }
        const seats = (detail.seats || []).length ? _lhbSeatSides(this.detailRenderers.seats, detail.seats, st.focus)
            : '<div class="lhb-drawer__meta">没有席位明细</div>';
        const history = this.detailRenderers.history.buildHtml(
            {cols: LHB_HISTORY_STYLE.COL_ORDER, rows: detail.history || []}, null,
            {emptyMessage: '近 20 个上榜日没有游资大额买卖', rowAttrs: _lhbFocusRow(st.focus)});
        // 对手盘、大资金动作、上榜原因来自页面那天的个股榜
        const pageRow = day === this.data.trade_date ? (this.data.rows || []).find((r) => r.ts_code === st.code) : null;
        const cp = pageRow && pageRow.counterparty ? window.LhbBoardStyle.counterpartyHtml(pageRow.counterparty)
            : '<span class="lhb-drawer__meta">双方都没有千万级的资金</span>';
        body.classList.remove('is-stale');
        body.innerHTML = (pageRow ? '<div class="lhb-drawer__sec">对手盘（各类资金净买卖 ≥1000 万）</div><div class="lhb-drawer__cp">' + cp + '</div>'
            + this._drawerFocus(pageRow) : '')
            + '<div class="lhb-drawer__sec">' + (day === this.data.trade_date ? '当天买卖席位' : _lhbEsc(day) + ' 买卖席位') + '</div>' + seats
            + '<div class="lhb-drawer__sec">近 20 个上榜日的游资账本（净买卖 ≥500 万' + (day === this.data.trade_date ? '' : '，截至 ' + _lhbEsc(day.slice(5))) + '）</div>' + history
            + (pageRow && pageRow.list_reason ? '<div class="lhb-drawer__sec">上榜原因</div><div class="lhb-drawer__meta">' + _lhbEsc(pageRow.list_reason) + '</div>' : '');
        _lhbAlignSides(body);
    }

    destroy() {
        Object.keys(this.miniCharts).forEach((k) => this._disposeMini(k));
        if (this._onResize) window.removeEventListener('resize', this._onResize);
        if (this._stickyObserver) this._stickyObserver.disconnect();
        if (this.renderer && this.renderer.destroy) this.renderer.destroy();
        if (this.seatsRenderer && this.seatsRenderer.destroy) this.seatsRenderer.destroy();
        if (this.subsRenderer && this.subsRenderer.destroy) this.subsRenderer.destroy();
        if (this.leaders) this.leaders.destroy();
        this.renderer = null;
        this.seatsRenderer = null;
        this.subsRenderer = null;
        super.destroy();
    }
}

if (typeof window !== 'undefined') window.LhbTab = LhbTab;
