/**
 * 舆情（2026-10-12 全量开放）：某个交易日收盘后，论坛里大家对个股看多、看空的观点和理由。
 * 页面上不出现数据来源的名字，观点也不链到原帖（用户定：来源不对会员展示）。
 *
 * 数据：GET /api/opinion/board?trade_date=（只读 L3 core_data.stock_opinion_daily；当天 20:00、24:00 各更新一轮，周末与节假日的帖子归节前最后一个交易日）。
 * 页面：
 * - 左栏：开盘啦一级概念，按热度排；横条长度 = 热度，红 / 绿 / 灰三段 = 看多 / 看空 / 观望人次占比。点一下只看这个概念，
 *   再点一下或点「全部」退出。左栏是全天口径，不随右侧筛选变化。
 * - 右栏：一只股一行，不选概念时每只股只出现一次。看多、看空、观望、属性·玄学四列的格子里只放"标签×人数"
 *   （固定词表，服务端打好），最多两行；鼠标移到标签上弹出这个标签下的具体观点（tabs/opinion_item_popover.js），
 *   每格第一个"N 条"是这一格的全部观点。行情列（10/30 日偏离、昨连、今连、今开、今收、封单）的相对顺序同「昨日涨停」表，
 *   热度与多、空、观紧跟在名字右边；今开、今收、封单、次开、次收是白底语义色字，昨连、今连只有 5 板及以上才带底色。
 *   「属性 · 玄学」「补涨股」两列紧跟在行情列右边。标签默认是白底带边框；只有龙头、补涨、预期差三类各用一种底色标出来（地位共识与四个观点列都是）。
 *   选了概念后，只留命中的观点，再按留下的观点重算这只股的多、空、观、热度和各格子的标签人数。
 *   选了论证角度后不减少行：四个观点列只显示命中角度的观点，没有命中的股这四列留空；选两个及以上角度时，
 *   每个角度的标签单独成组，底色与工具栏上该角度的按钮一致。
 *   「补涨股」一列只有观点日 10 日偏离够高的强势股才有（门槛由接口给）：列出大家说"是它的补涨"的股和人次，
 *   悬停看原话；它是全天口径，不随筛选变化。
 *   找词：鼠标移到方向、地位共识和四个观点列里的任意一个词上，表里相同的词一起高亮；点一下把这个词固定成一种底色，
 *   最多同时固定 5 个，工具栏同一行里列出已固定的词，可逐个取消或一键清空。
 * - 工具栏（一行）：立场（有人看多 / 有人看空 / 多空分歧）、论证角度（多选）、只看命中股、已固定的词。
 *   「只看命中股」打开后，只留命中任意一个所选角度或固定词的股；什么都没选时不起作用。立场、角度、只看命中股记在本机浏览器。
 * 页面每 5 分钟复查一次；服务端按数据版本缓存，没有新数据时几乎不花时间。
 */
const OP_HELP = Object.freeze({
    'op-how': '<div class="qp-help-title">舆情怎么看</div>'
        + '<div class="qp-help-intro">收盘后论坛里谁看多、谁看空哪只股，理由是什么；每晚更新两轮。</div>'
        + '<div class="qp-help-list">'
        + '<div class="qp-help-item"><span class="qp-help-key">哪些帖子</span><span class="qp-help-desc">只留对具体个股说了看法和理由的帖子，晒持仓、罗列涨停的不算。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">热度</span><span class="qp-help-desc">讨论的帖子越多、看的人越多，热度越高。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">多 / 空 / 观</span><span class="qp-help-desc">多少人次看多、看空、观望，观望一般是有条件才参与。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">标签</span><span class="qp-help-desc">每条观点打几个短标签，比如「龙头×35」就是 35 条观点这么说，鼠标移上去看原话。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">论证角度</span><span class="qp-help-desc">选了角度，只显示从这个角度说的观点。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">找词</span><span class="qp-help-desc">鼠标移到词上同词高亮，点一下固定，最多固定 5 个。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">只看命中股</span><span class="qp-help-desc">打开后只留命中你选的角度或词的股。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">补涨股</span><span class="qp-help-desc">大家明确说是「它的补涨」的股，后面是说的人次。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">地位共识</span><span class="qp-help-desc">大家给这只股的短线定位里，说得最多的三个。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">概念</span><span class="qp-help-desc">按作者说的归到开盘啦一级概念，对不上的归「未归类」。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">行情列</span><span class="qp-help-desc">都是观点那天的数，次开、次收是第二天的表现，用来对照观点准不准。</span></div>'
        + '</div><div class="qp-help-note">★ 是作者重点推荐，「精」是精华帖；观点由模型转述，仅供参考。</div>',
    'op-hit': '<div class="qp-help-title">只看命中股</div>'
        + '<div class="qp-help-intro">打开后只留命中你选的角度或词的股，没选任何角度或词时不起作用。</div>',
});

const OP_STATE_KEY = 'opinion-filters-v1';
const OP_TABLE_KEY = 'opinion-board';   // 换手开关记本机用的表名（同表格排序的 storageKey）
const OP_LOGIC_TYPES = ['短线地位', '预期差/催化', '产业链/基本面', '技术/资金', '套利', '资金切换', '商品联动', '属性/玄学', '其他'];
const OP_STANCES = [['all', '全部'], ['bull', '有人看多'], ['bear', '有人看空'], ['split', '多空分歧']];
const OP_STANCE_KEY = Object.freeze({'看多': 'bull', '看空': 'bear', '观望': 'watch'});
const OP_MODE_TEXT = Object.freeze({bull: '看多', bear: '看空', watch: '观望', attr: '属性 · 玄学'});
const OP_STANCE_SHORT = Object.freeze({'看多': '多', '看空': '空', '观望': '观'});
const OP_UNCLASSIFIED = '未归类';
// 同时选两个及以上论证角度时，每个角度固定用一种底色（工具栏按钮与格子里该角度的标签同色）；顺序同 OP_LOGIC_TYPES
const OP_TYPE_COLORS = ['PURPLE_LIGHT', 'ORANGE_LIGHT', 'BLUE_LIGHT', 'PINK_1', 'CYAN_LIGHT', 'YELLOW_NORMAL', 'GREEN_LIGHT', 'RED_1', 'GREY_3'];
// 只有这三类标签带底色（地位共识与四个观点列都是），其余标签白底带边框
const OP_MARK = Object.freeze({'总龙头': 'lead', '龙头': 'lead', '补涨龙': 'bz', '补涨': 'bz', '预期差': 'gap'});
// 点词固定时依次使用的底色，最多同时固定这么多个
const OP_PICK_COLORS = ['YELLOW_NORMAL', 'CYAN_LIGHT', 'PINK_2', 'ORANGE_NORMAL', 'BLUE_LIGHT'];

function _opTypeColor(type) {
    return window.QP.c(OP_TYPE_COLORS[OP_LOGIC_TYPES.indexOf(type)] || 'GREY_3');
}

function _opEsc(value) {
    return String(value == null ? '' : value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function _opLoadState() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(OP_STATE_KEY) || 'null'); } catch (_) { saved = null; }
    saved = saved || {};
    return {
        stance: OP_STANCES.some((s) => s[0] === saved.stance) ? saved.stance : 'all',
        types: Array.isArray(saved.types) ? saved.types.filter((t) => OP_LOGIC_TYPES.includes(t)) : [],
        hitOnly: saved.hitOnly === true,
    };
}

function _opSaveState(state) {
    try { localStorage.setItem(OP_STATE_KEY, JSON.stringify(state)); } catch (_) {}
}

/** 一组观点 → [[标签, 人数]...]，只数 keepGroup 认可的类别，按人数降序。 */
function _opTagCounts(items, tagGroups, keepGroup) {
    const counts = {};
    items.forEach((item) => (item.tags || []).forEach((tag) => {
        if (keepGroup(tagGroups[tag])) counts[tag] = (counts[tag] || 0) + 1;
    }));
    return Object.entries(counts).sort((a, b) => b[1] - a[1]);
}

/** 某一格（看多 / 看空 / 观望 / 属性玄学）对应的观点；标签为空表示这一格的全部。纯函数。 */
function opinionCellItems(items, mode, tag, tagGroups) {
    const inMode = mode === 'attr'
        ? (item) => !!item.attr || (item.tags || []).some((x) => tagGroups[x] === '属性')
        : (item) => OP_STANCE_KEY[item.stance] === mode;
    return items.filter((item) => inMode(item) && (!tag || (item.tags || []).includes(tag)));
}

/**
 * 按当前筛选重算每只股；纯函数，便于沙箱测试。
 * 概念决定留下哪些观点，多空观、热度、地位共识按留下的观点算；论证角度默认不减少行，只决定四个观点列里显示哪些观点
 * （``shown``），没有命中角度的股这四列为空。选两个及以上角度时，每格另带 ``groups``：[[角度, [[标签, 人数]...]]...]。
 * ``state.hitOnly`` 打开且选了角度或固定了词（``picked``）时，只留命中的股：有命中角度的观点，或这一行里显示了任意一个固定词。
 */
function opinionViewRows(stocks, concept, state, tagGroups, picked) {
    tagGroups = tagGroups || {};
    picked = picked || [];
    const hitOnly = state.hitOnly && (state.types.length || picked.length);
    const keep = (item) => !concept || item.concepts.includes(concept);
    const ofType = (item, type) => item.types.some((t) => t.split(':')[0] === type);
    const rows = [];
    (stocks || []).forEach((stock) => {
        const items = stock.items.filter(keep);
        if (!items.length) return;
        const count = {bull: 0, bear: 0, watch: 0};
        let heat = 0;
        items.forEach((item) => {
            count[OP_STANCE_KEY[item.stance]] += 1;
            heat += item.weight;
        });
        if (state.stance === 'bull' && !count.bull) return;
        if (state.stance === 'bear' && !count.bear) return;
        if (state.stance === 'split' && !(count.bull && count.bear)) return;
        const shown = state.types.length ? items.filter((item) => state.types.some((type) => ofType(item, type))) : items;
        const cells = {};
        ['bull', 'bear', 'watch', 'attr'].forEach((mode) => {
            const part = opinionCellItems(shown, mode, null, tagGroups);
            const keepGroup = mode === 'attr' ? (g) => g === '属性' : (g) => g && g !== '属性';
            cells[mode] = {n: part.length, tags: _opTagCounts(part, tagGroups, keepGroup)};
            if (state.types.length > 1) {
                cells[mode].groups = state.types.map((type) => [type,
                    _opTagCounts(part.filter((item) => ofType(item, type)), tagGroups, keepGroup)]).filter((g) => g[1].length);
            }
        });
        const roles = _opTagCounts(items, tagGroups, (g) => g === '地位').slice(0, 3);
        if (hitOnly && !(state.types.length && shown.length)) {
            // 固定词是否命中，以这一行实际显示出来的词为准：四个观点列的标签、地位共识、方向
            const words = new Set(_opShownConcepts(stock.concepts, picked).concat(roles.map((r) => r[0])));
            Object.keys(cells).forEach((mode) => cells[mode].tags.forEach((pair) => words.add(pair[0])));
            if (!picked.some((word) => words.has(word))) return;
        }
        rows.push(Object.assign({}, stock, count, {
            heat: Math.round(heat * 10) / 10, shown: shown, cells: cells,
            roles: roles,
            bull_items: cells.bull.n, bear_items: cells.bear.n, watch_items: cells.watch.n, attr_items: cells.attr.n,
        }));
    });
    return rows.sort((a, b) => b.heat - a.heat);
}

/** 固定的词排到前面（其余保持原顺序），免得被"最多四个 / 最多两行"挡在看不见的地方。 */
function _opPickedFirst(list, nameOf, picked) {
    if (!picked || !picked.length) return list;
    return list.filter((x) => picked.includes(nameOf(x))).concat(list.filter((x) => !picked.includes(nameOf(x))));
}

/** 方向一列实际显示的概念：去掉「未归类」，固定的词排前，最多四个。 */
function _opShownConcepts(concepts, picked) {
    return _opPickedFirst((concepts || []).filter((name) => name !== OP_UNCLASSIFIED), (name) => name, picked).slice(0, 4);
}

function _opItemHtml(item, mode) {
    const by = '<span class="op-item__by" title="' + _opEsc(item.title + ' · 浏览 ' + item.views + ' · 评论 ' + item.replies) + '">— '
        + _opEsc(item.author) + (item.best ? '<span class="op-item__best">精</span>' : '') + '</span>';
    const stance = '<span class="op-stance op-stance--' + OP_STANCE_KEY[item.stance] + '">' + (OP_STANCE_SHORT[item.stance] || '') + '</span>';
    if (mode === 'attr') return '<div class="op-item">' + stance + _opEsc(item.attr || item.reason) + by + '</div>';
    const cond = item.condition
        ? (mode === 'watch' ? '<div class="op-item__cond">条件：' + _opEsc(item.condition) + '</div>'
            : '<span class="op-item__cond">（' + _opEsc(item.condition) + '）</span>')
        : '';
    return '<div class="op-item">' + (mode === 'bz' ? stance : '')
        + (item.strength >= 3 ? '<span class="op-item__star" title="重点推荐">★</span>' : '')
        + (item.position ? '<span class="op-item__pos">' + _opEsc(item.position) + '：</span>' : '')
        + _opEsc(item.reason) + cond + by + '</div>';
}

/**
 * 一格的标签：开头"N 条"是全部观点，后面按人数排的"标签×人数"；超过两行的部分由样式裁掉，仍可从"N 条"看到。
 * 同时选了多个论证角度时按角度分组，每组用该角度的底色。标签带 data-op-word，供悬停高亮与点词固定。
 */
function _opCellHtml(row, mode, tagGroups, picked) {
    const cell = row.cells[mode];
    if (!cell.n) return '';
    const key = (tag, type) => _opEsc(row.code + '|' + mode + '|' + tag + (type ? '|' + type : ''));
    const chip = (pair, type) => '<button type="button" class="op-chip' + (OP_MARK[pair[0]] ? ' op-mark-' + OP_MARK[pair[0]] : '') + '"'
        + (type ? ' data-op-bg="' + _opEsc(_opTypeColor(type)) + '" title="' + _opEsc(type) + '"' : '')
        + ' data-op-word="' + _opEsc(pair[0]) + '" data-op-nopin data-op-pop="' + key(pair[0], type) + '" aria-expanded="false">'
        + _opEsc(pair[0]) + (pair[1] > 1 ? '×' + pair[1] : '') + '</button>';
    const body = cell.groups
        ? cell.groups.map((group) => _opPickedFirst(group[1], (pair) => pair[0], picked).map((pair) => chip(pair, group[0])).join('')).join('')
        : _opPickedFirst(cell.tags, (pair) => pair[0], picked).map((pair) => chip(pair, '')).join('');
    return '<span class="op-cell op-cell--chips' + (mode === 'attr' ? ' op-cell--attr' : '') + '">'
        + '<button type="button" class="op-chip op-chip--all" data-op-pop="' + key('', '') + '" aria-expanded="false">' + cell.n + ' 条</button>'
        + body + '</span>';
}

/** 「补涨股」格：大家说是这只股补涨的股，按人次排；最多两行。 */
function _opBzHtml(row) {
    const list = row.bz || [];
    if (!list.length) return '';
    return '<span class="op-cell op-cell--chips op-cell--bz">' + list.map((x) => '<button type="button" class="op-chip" data-op-pop="'
        + _opEsc(row.code + '|bz|' + x.code) + '" aria-expanded="false">' + _opEsc(x.name) + (x.n > 1 ? '×' + x.n : '') + '</button>').join('')
        + '</span>';
}

function _opStyleConfig(hasNext, activeConcept, tagGroups, getPicked) {
    const SU = window.QP_SU, WS = window.WatchlistStyle, c = window.QP.c;
    const text = (value, extra) => Object.assign({text: value, color: c('BLACK'), bg: '', bold: false}, extra || {});
    const num = (key) => (v) => text(v ? String(v) : '', {color: c(key), bold: v > 0});
    const chips = (mode) => (v, row) => text(_opCellHtml(row, mode, tagGroups, getPicked()), {align: 'left'});
    // 行情列降噪：把全站看盘表的底色转成字色、固定白底（同 SU.pctChgTextOnly 的做法）
    const asText = (r) => Object.assign({}, r, {color: r.bg || r.color || c('GREY_8'), bg: c('WHITE')});
    const cells = {
        heat: (v) => text(Number(v).toFixed(1), {bold: true}),
        bull: num('RED_6'), bear: num('GREEN_6'), watch: num('GREY_8'),
        prev_lb: (v, row) => SU.prevLb(v, row), today_lb: (v, row) => SU.todayLb(v, row),   // 昨、今连板炸板写「炸」（2026-11-13）
        pct_open: (v) => asText(SU.pctOpen(v)),
        pct_chg: (v, row) => SU.pctChgTextOnly(v, row),
        ts_fd_amount: (v, row) => asText(SU.tsFdAmount(v, row)),
        next_pct_open: (v) => (v == null ? text('') : asText(SU.pctOpen(v))),
        next_pct_chg: (v, row) => (v == null ? text('')
            : SU.pctChgTextOnly(v, Object.assign({}, row, {zt_dt_status: row.next_zt_dt_status}))),
        roles: (v) => text('<span class="op-cell op-cell--tags">' + v.map((r) => '<span class="op-badge' + (OP_MARK[r[0]] ? ' op-mark-' + OP_MARK[r[0]] : '') + '" data-op-word="' + _opEsc(r[0]) + '">'
            + _opEsc(r[0]) + (r[1] > 1 ? '×' + r[1] : '') + '</span>').join('') + '</span>'),
        concepts: (v) => text('<span class="op-cell op-cell--tags">' + _opShownConcepts(v, getPicked())
            .map((name) => '<button type="button" class="op-badge op-badge--concept' + (name === activeConcept ? ' is-active' : '')
                + '" data-op-word="' + _opEsc(name) + '">' + _opEsc(name) + '</button>').join('') + '</span>'),
        bull_items: chips('bull'), bear_items: chips('bear'), watch_items: chips('watch'), attr_items: chips('attr'),
        bz: (v, row) => text(_opBzHtml(row), {align: 'left'}),
    };
    // 行情列的相对顺序同「昨日涨停」表（10/30 日偏离 → 名字 → 昨连 → 今连 → 今开 → 今收 → 封单），着色与表头沿用全站看盘表；
    // 热度与多、空、观紧跟名字。
    const order = ['offset_10d', 'offset_30d', 'name', 'heat', 'bull', 'bear', 'watch', 'prev_lb', 'today_lb', 'pct_open', 'pct_chg',
        'ts_fd_amount'].concat(hasNext ? ['next_pct_open', 'next_pct_chg'] : [])
        .concat(['attr_items', 'bz', 'roles', 'concepts', 'bull_items', 'bear_items', 'watch_items']);
    const ownHead = {heat: '热度', bull: '多', bear: '空', watch: '观', next_pct_open: '次开', next_pct_chg: '次收',
        bz: '补涨股', roles: '地位共识', concepts: '方向', bull_items: '看多', bear_items: '看空', watch_items: '观望 · 条件', attr_items: '属性 · 玄学'};
    const ownBg = {bull_items: c('RED_0'), bear_items: c('GREEN_0'), attr_items: c('PURPLE_1'), bz: c('ORANGE_3')};
    const lbBg = {prev_lb: c('BLUE_3'), today_lb: c('ORANGE_NORMAL')};   // 连板子列：昨蓝今橙
    return {
        COL_ORDER: order,
        // 昨连、今连合成「连板」双层表头（昨左今右，2026-11-10 用户定，全站个股表统一）
        HEAD_MAP: Object.assign({}, WS.HEAD_MAP, ownHead, {prev_lb: '昨', today_lb: '今'}),
        HEADER_GROUPS: [{label: '连板', columns: ['prev_lb', 'today_lb'], bg: '', leafThPadding: '0 3px'}],   // 总表头白底、子列今橙昨蓝，连板子列表头左右各 3px（2026-11-10 用户）
        SORTABLE: Object.assign({}, WS.SORTABLE, {prev_lb: 'desc', today_lb: 'desc', heat: 'desc', bull: 'desc', bear: 'desc',
            watch: 'desc', next_pct_open: 'desc', next_pct_chg: 'desc', bz: 'desc', bull_items: 'desc', bear_items: 'desc', watch_items: 'desc',
            attr_items: 'desc'}),
        renderCell: (col, val, row) => (cells[col] ? cells[col](val, row) : WS.renderCell(col, val, row)),
        // 补涨股按"说它是龙头的总人次"排，其余沿用看盘表的取值（封单列无封单时回退今收）
        sortValueExtractor: (col, val, row) => (col === 'bz' ? (val || []).reduce((sum, x) => sum + x.n, 0)
            : WS.sortValueExtractor(col, val, row)),
        headerBg: (col) => ownBg[col] || lbBg[col] || (ownHead[col] ? '' : WS.headerBg(col)),
        storageKey: 'opinion-board',
        thPadding: '3px 6px',
        tdPadding: '3px 5px',
    };
}

class OpinionTab extends BaseTab {
    constructor() {
        super('Opinion', {refreshInterval: 300000, apiUrl: '/api/opinion/board'});
        this._data = null;
        this._concept = null;
        this._state = _opLoadState();
        this._renderer = null;
        this._rendererKey = null;
        this._lastUrl = null;
        this._lastRenderMs = null;
        this._rowsByCode = {};        // 当前画出来的行，标签浮层按代码取观点
        this._dataParam = null;       // 当前整份数据对应的顶部日期参数（可能是"实时"）
        this._pendingParam = null;
        this._picked = [];            // 点词固定的词（最多 OP_PICK_COLORS.length 个），顺序即底色顺序；不落本机存储
        this._pickedColor = {};       // 词 → 固定时分到的底色，取消别的词不会让它变色
    }

    handleParamsChange() { this._concept = null; this.load(false); }

    async fetchData() {
        // 同一天复查时带上已有数据的版本：没变化服务端只回 {changed:false}，不重发整份观点
        const param = this.getTradeDateParam();
        const sameDay = this._data && this._dataParam === param;
        this._pendingParam = param;
        this._lastUrl = this.buildApiUrl() + (sameDay && this._data.version
            ? '&client_version=' + encodeURIComponent(this._data.version) : '');
        return window.QP.fetchJson(this._lastUrl, {metrics: true});
    }

    render(data) {
        if (data && data.changed === false && this._data) {
            this._paintHead(document.querySelectorAll('#opinion-table tbody tr').length);
            return;
        }
        this._data = data;
        this._dataParam = this._pendingParam;
        const concepts = (data && data.concepts) || [];
        if (this._concept && !concepts.some((x) => x.name === this._concept)) this._concept = null;
        this._paintToolbar();
        this._paintConcepts();
        this._paintTable();
    }

    _host(id) { return document.getElementById(id); }

    _vars() {
        const c = window.QP.c;
        return '--op-bull:' + c('RED_6') + ';--op-bear:' + c('GREEN_6') + ';--op-muted:' + c('GREY_8') + ';--op-line:' + c('GREY_3')
            + ';--op-hover:' + c('GREY_2') + ';--op-accent:' + c('PURPLE_8') + ';--op-accent-soft:' + c('PURPLE_1')
            + ';--op-link:' + c('BLUE_7') + ';--op-on-accent:' + c('WHITE') + ';--op-surface:' + c('WHITE')
            + ';--op-mark-lead:' + c('RED_1') + ';--op-mark-bz:' + c('ORANGE_3')
            + ';--op-mark-gap:' + c('BLUE_1') + ';--op-hl:' + c('YELLOW_LIGHT')
            + ';--op-eta-bg:' + c('BLUE_8') + ';--op-eta-fg:' + c('WHITE') + ';--op-ink:' + c('HEAT_INK')
            + ';--op-note:' + c('HEAT_ACCENT') + ';--op-note-bg:' + c('HEAT_FLAT') + ';';
    }

    /**
     * 日期后的一句说明。顶部选「实时」时：观点所属日的下一交易日已到（盘中或盘后）就是"前一日的舆情，配今日实时行情"；
     * 下一交易日还没到（当晚刚出的观点）就说明次开、次收要等开盘。选了具体日期时只说次开、次收对照哪天。
     */
    _dateNote(data) {
        if (!data.trade_date) return '';
        const next = data.next_trade_date;
        if (this._dataParam === '实时') {
            const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
            if (next && next <= today) return '前一日的舆情 · 用于看今日实时行情';
            return '今日收盘后的舆情' + (next ? ' · 次开、次收 ' + next.slice(5) + ' 开盘后显示' : '');
        }
        return next ? '次开、次收对照 ' + next.slice(5) + ' 走势' : '';
    }

    _paintHead(rowCount) {
        const host = this._host('opinion-head');
        const data = this._data;
        if (!host || !data) return;
        const s = data.summary || {};
        const note = this._dateNote(data);
        const delayStats = PanelHeader.calcDelayStats(data._meta, Date.now());
        const wifiHtml = window.DebugPopover ? window.DebugPopover.iconHtml({delayS: delayStats ? delayStats.p50_s : null}) : '';
        const shownDate = data.trade_date || data.requested_date || '';
        const titleHtml = '<span class="op-title"><span class="op-title__name">论坛舆情</span>'
            + (shownDate ? '<span class="op-title__date">' + _opEsc(shownDate) + '</span>' : '')
            + (note ? '<span class="op-title__note">' + _opEsc(note) + '</span>' : '') + '</span>';
        const title = PanelHeader.buildTitleBar({
            titleHtml: titleHtml, layout: 'inline',
            apiMs: data._api_ms, renderMs: this._lastRenderMs, rowCount: rowCount, wifiHtml: wifiHtml,
        });
        const sum = data.trade_date ? '<span class="op-head__sum"><span><b>' + s.posts + '</b> 帖</span><span><b>' + s.authors
            + '</b> 位作者</span><span><b>' + s.stocks + '</b> 只股</span><span class="op-bull">多 <b>' + s.bull + '</b></span>'
            + '<span class="op-bear">空 <b>' + s.bear + '</b></span><span class="op-watch">观 <b>' + s.watch + '</b></span>'
            + (s.updated_at ? '<span class="op-head__upd">更新于 ' + _opEsc(s.updated_at) + '</span>' : '') + '</span>' : '';
        // 两轮任务的预计产出时刻：20:00 开跑约 20 分钟出首版，0:00 那轮约 10 分钟补夜间新帖并刷新热度（见 cron 任务 tgb_opinion_*）
        const eta = '<span class="op-head__eta">每晚约 20:20 出首版 · 0:10 补齐夜间新帖</span>';
        host.innerHTML = '<div class="op-head" style="' + this._vars() + '">' + title + sum + eta
            + '<button type="button" class="qp-help-toggle" data-qp-help="op-how" data-qp-help-width="520" aria-label="舆情说明" aria-expanded="false">?</button></div>';
        if (window.HelpPopover) window.HelpPopover.bind(host, {htmlByKey: OP_HELP});
        if (window.DebugPopover) {
            const meta = window.QP.fetchMeta && this._lastUrl ? window.QP.fetchMeta(this._lastUrl) : null;
            window.DebugPopover.attach(host, {api_ms: data._api_ms, payload_kb: data._payload_kb, render_ms: this._lastRenderMs,
                delay_stats: delayStats, req_status: meta ? meta.status : null});
        }
    }

    _paintToolbar() {
        const host = this._host('opinion-toolbar');
        if (!host) return;
        const st = this._state;
        host.innerHTML = '<div class="op-toolbar" style="' + this._vars() + '">'
            + SelectionControls.buildGroup({kind: 'single', tone: 'orange', label: '立场', dataAttribute: 'data-op-stance',
                items: OP_STANCES.map((s) => ({value: s[0], label: s[1], selected: st.stance === s[0]}))})
            + SelectionControls.buildGroup({kind: 'multi', label: '论证角度', dataAttribute: 'data-op-type',
                items: OP_LOGIC_TYPES.map((t) => ({value: t, label: t, selected: st.types.includes(t)}))})
            + SelectionControls.buildGroup({kind: 'multi', bare: true, dataAttribute: 'data-op-hit',
                items: [{value: '1', label: '只看命中股', selected: st.hitOnly}]})
            + '<button type="button" class="qp-help-toggle" data-qp-help="op-hit" data-qp-help-width="360" aria-label="只看命中股说明" aria-expanded="false">?</button>'
            // 换手（2026-11-27 用户：所有个股表都加，默认不选）：放在固定的词前面，固定的词增减不挤动它
            + (window.FreeTurnoverColumn ? window.FreeTurnoverColumn.quickHtml(OP_TABLE_KEY) : '')
            + '<span class="op-picked" id="opinion-picked"></span>'
            + '<span class="op-status" id="opinion-status"></span></div>';
        if (window.HelpPopover) window.HelpPopover.bind(host, {htmlByKey: OP_HELP});
        // 同时选了两个及以上角度：按钮换成各自角度的底色，和格子里该角度的标签对上
        if (st.types.length > 1) {
            host.querySelectorAll('[data-op-type].selected').forEach((b) => {
                b.style.background = _opTypeColor(b.getAttribute('data-op-type'));
                b.style.color = window.QP.c('BLACK');
            });
        }
        this._paintPicked();
        const save = () => { _opSaveState(this._state); this._paintToolbar(); this._paintTable(); };
        host.querySelectorAll('[data-op-stance]').forEach((b) => b.addEventListener('click', () => {
            this._state.stance = b.getAttribute('data-op-stance'); save();
        }));
        host.querySelectorAll('[data-op-type]').forEach((b) => b.addEventListener('click', () => {
            const t = b.getAttribute('data-op-type');
            this._state.types = st.types.includes(t) ? st.types.filter((x) => x !== t) : st.types.concat([t]);
            save();
        }));
        host.querySelectorAll('[data-op-hit]').forEach((b) => b.addEventListener('click', () => {
            this._state.hitOnly = !this._state.hitOnly; save();
        }));
        if (window.FreeTurnoverColumn) window.FreeTurnoverColumn.bindQuick(host, () => { this._paintToolbar(); this._paintTable(); });
    }

    _paintStatus(rowCount) {
        const host = this._host('opinion-status');
        if (!host) return;
        if (!this._concept) { host.textContent = ''; return; }
        host.innerHTML = '只看「' + _opEsc(this._concept) + '」：' + rowCount + ' 只'
            + '<button type="button" class="op-status__exit" data-op-exit>显示全部</button>';
        host.title = '只看「' + this._concept + '」';
        host.querySelector('[data-op-exit]').addEventListener('click', () => this._selectConcept(null));
    }

    /** 筛选栏里的已固定词（和论证角度同一行，没有固定词时留一句提示占位）：点词取消这一个，「清空」全部取消。 */
    _paintPicked() {
        const host = this._host('opinion-picked');
        if (!host) return;
        const label = '<span class="op-picked__label">固定的词</span>';
        if (!this._picked.length) { host.innerHTML = label + '<span class="op-picked__note">点表里的词固定，最多 ' + OP_PICK_COLORS.length + ' 个</span>'; return; }
        host.innerHTML = label + this._picked.map((word) => '<button type="button" class="op-chip is-picked"'
            + ' style="background:' + this._pickedColor[word] + '" data-op-unpick="' + _opEsc(word) + '" title="点一下取消">' + _opEsc(word) + ' ×</button>').join('')
            + '<button type="button" class="op-status__exit" data-op-clear>清空</button>'
            + (this._picked.length >= OP_PICK_COLORS.length ? '<span class="op-picked__note">已满 ' + OP_PICK_COLORS.length + ' 个</span>' : '');
        host.querySelectorAll('[data-op-unpick]').forEach((b) => b.addEventListener('click', () => this._togglePick(b.getAttribute('data-op-unpick'))));
        host.querySelector('[data-op-clear]').addEventListener('click', () => { this._picked = []; this._pickedColor = {}; this._afterPick(); });
    }

    _togglePick(word) {
        if (this._picked.includes(word)) {
            this._picked = this._picked.filter((x) => x !== word);
            delete this._pickedColor[word];
        } else {
            if (this._picked.length >= OP_PICK_COLORS.length) return;
            const used = Object.values(this._pickedColor);
            this._pickedColor[word] = OP_PICK_COLORS.map((name) => window.QP.c(name)).find((color) => !used.includes(color));
            this._picked = this._picked.concat([word]);
        }
        this._afterPick();
    }

    _afterPick() {
        this._paintPicked();
        // 重画表格：固定的词要排到格子前面，「只看命中股」打开时还会改变留下哪些股
        this._paintTable();
    }

    /** 给表里所有词上底色：固定的词用它分到的颜色，其余回到自己的底色（多角度时是角度色，否则交给样式表）。 */
    _applyWords(host) {
        if (!host) return;
        host.querySelectorAll('[data-op-word]').forEach((el) => {
            const color = this._pickedColor[el.getAttribute('data-op-word')];
            el.style.background = color || el.getAttribute('data-op-bg') || '';
            el.classList.toggle('is-picked', !!color);
        });
    }

    /** 悬停某个词时，表里相同的词一起高亮；word 为空表示取消。 */
    _hoverWord(host, word) {
        if (this._hoverWordNow === word) return;
        this._hoverWordNow = word;
        host.querySelectorAll('[data-op-word]').forEach((el) => {
            el.classList.toggle('is-same', !!word && el.getAttribute('data-op-word') === word);
        });
    }

    _selectConcept(name) {
        this._concept = name && name !== this._concept ? name : null;
        this._paintConcepts();
        this._paintTable();
    }

    _paintConcepts() {
        const host = this._host('opinion-concepts');
        const data = this._data;
        if (!host || !data) return;
        const list = data.concepts || [];
        const max = Math.max(1, ...list.map((x) => x.heat));
        const s = data.summary || {};
        const all = '<button type="button" class="op-concept' + (this._concept ? '' : ' is-active') + '" data-op-concept="" aria-pressed="'
            + (!this._concept) + '"><span class="op-concept__name">全部</span><span class="op-concept__cnt">' + (s.stocks || 0) + ' 只</span></button>';
        host.style.cssText = this._vars();
        host.innerHTML = all + list.map((x) => {
            const total = Math.max(1, x.bull + x.bear + x.watch);
            const width = (x.heat / max) * 100;
            const seg = (n, color) => '<i style="width:' + (width * n / total).toFixed(2) + '%;background:' + color + '"></i>';
            return '<button type="button" class="op-concept' + (this._concept === x.name ? ' is-active' : '') + '" data-op-concept="'
                + _opEsc(x.name) + '" aria-pressed="' + (this._concept === x.name) + '" title="' + _opEsc(x.name + ' · 热度 ' + x.heat + ' · ' + x.posts + ' 帖') + '">'
                + '<span class="op-concept__name">' + _opEsc(x.name) + '</span><span class="op-concept__heat">' + x.heat.toFixed(0) + '</span>'
                + '<span class="op-concept__bar">' + seg(x.bull, 'var(--op-bull)') + seg(x.bear, 'var(--op-bear)') + seg(x.watch, 'var(--op-muted)') + '</span>'
                + '<span class="op-concept__nums"><span class="op-bull">多 ' + x.bull + '</span> · <span class="op-bear">空 ' + x.bear
                + '</span> · <span class="op-watch">观 ' + x.watch + '</span></span><span class="op-concept__cnt">' + x.stocks + ' 只</span>'
                + '<span class="op-concept__top">' + x.top.map(_opEsc).join(' · ') + '</span></button>';
        }).join('');
        host.querySelectorAll('[data-op-concept]').forEach((b) => b.addEventListener('click', () => {
            this._selectConcept(b.getAttribute('data-op-concept') || null);
        }));
    }

    _paintTable() {
        const host = this._host('opinion-table');
        const data = this._data;
        if (!host || !data) return;
        // 标签底色全靠 --op-* 变量；表格宿主与左栏是兄弟节点，要自己带一份
        host.style.cssText = this._vars();
        const started = performance.now();
        if (!data.trade_date) {
            host.innerHTML = '';
            const dates = data.dates || [];
            const notYet = dates.length && data.requested_date >= dates[dates.length - 1];
            const message = notYet ? data.requested_date + ' 的舆情还没出。'
                : dates.length ? data.requested_date + ' 及以前没有舆情数据（从 ' + dates[dates.length - 1] + ' 开始采集）。'
                    : '还没有舆情数据。每个交易日 20:00 后出第一轮。';
            if (window.EmptyState && window.EmptyState.render) window.EmptyState.render(host, {message: message});
            else host.textContent = message;
            this._paintHead(0);
            this._paintStatus(0);
            return;
        }
        if (window.OpinionItemPopover) window.OpinionItemPopover.close();
        const tagGroups = data.tag_groups || {};
        const rows = opinionViewRows(data.stocks, this._concept, this._state, tagGroups, this._picked);
        this._rowsByCode = {};
        rows.forEach((row) => { this._rowsByCode[row.code] = row; });
        const hasNext = (data.stocks || []).some((x) => x.next_pct_chg != null || x.next_pct_open != null);
        const FT = window.FreeTurnoverColumn;
        const withTurnover = Boolean(FT && FT.isQuickOn(OP_TABLE_KEY));
        const styleOf = () => {
            const style = _opStyleConfig(hasNext, this._concept, tagGroups, () => this._picked);
            return withTurnover ? FT.quickStyle(style, OP_TABLE_KEY) : style;
        };
        const key = (hasNext ? 'n' : '-') + '|' + (this._concept || '') + '|' + (withTurnover ? 't' : '');
        if (this._rendererKey !== key) {
            const sort = this._renderer ? this._renderer.getSort() : null;
            if (this._renderer && this._renderer.destroy) this._renderer.destroy();
            this._renderer = new StockTableRenderer(styleOf());
            if (sort) this._renderer.setSort(sort);
            this._rendererKey = key;
        }
        // 成交额只给表格组件现算换手用（不在列序里，不显示）
        const cols = styleOf().COL_ORDER.concat(withTurnover ? ['turnover'] : []);
        host.innerHTML = this._renderer.buildHtml({cols: cols, rows: rows, trade_date: data.trade_date}, this._renderer.getSort(), {
            prependCols: [{header: '#', cell: (_row, index) => index + 1}],
            emptyMessage: '没有符合筛选条件的观点，放宽上面的筛选试试',
        });
        this._renderer.bindSortEvents(host, () => this._paintTable());
        this._bindTable(host);
        this._hoverWordNow = null;
        this._applyWords(host);
        this._lastRenderMs = performance.now() - started;
        this._paintHead(rows.length);
        this._paintStatus(rows.length);
    }

    /** 标签浮层的内容：这只股、这一格、这个标签下的观点原话。 */
    _popContent(trigger) {
        const parts = (trigger.getAttribute('data-op-pop') || '').split('|');
        const row = (this._rowsByCode || {})[parts[0]];
        if (!row) return null;
        const mode = parts[1], tag = parts[2] || null, type = parts[3] || null;
        if (mode === 'bz') {
            // 补涨股：到那只补涨股自己的观点里，找说"是这只龙头的补涨"的那几条（全天口径，不受筛选影响）
            const follower = ((this._data && this._data.stocks) || []).find((x) => x.code === tag);
            const said = follower ? follower.items.filter((item) => item.leader === row.code) : [];
            if (!said.length) return null;
            return {title: row.name + ' 的补涨 · ' + follower.name + '（' + said.length + ' 条）',
                html: said.map((item) => _opItemHtml(item, 'bz')).join(''), style: this._vars()};
        }
        // 多角度分组里的标签只看这个角度下的观点
        const items = opinionCellItems(row.shown, mode, tag, (this._data && this._data.tag_groups) || {})
            .filter((item) => !type || item.types.some((t) => t.split(':')[0] === type));
        if (!items.length) return null;
        return {
            title: row.name + ' · ' + OP_MODE_TEXT[mode] + (type ? ' · ' + type : '') + (tag ? ' · ' + tag : '') + '（' + items.length + ' 条）',
            html: items.map((item) => _opItemHtml(item, mode)).join(''),
            style: this._vars(),
        };
    }

    _bindTable(host) {
        if (host._opBound) return;
        host._opBound = true;
        const wordOf = (event) => {
            const el = event.target.closest ? event.target.closest('[data-op-word]') : null;
            return el ? el.getAttribute('data-op-word') : null;
        };
        host.addEventListener('click', (event) => { const word = wordOf(event); if (word) this._togglePick(word); });
        host.addEventListener('mouseover', (event) => this._hoverWord(host, wordOf(event)));
        host.addEventListener('mouseleave', () => this._hoverWord(host, null));
        if (window.OpinionItemPopover) window.OpinionItemPopover.bind(host, (trigger) => this._popContent(trigger));
    }
}

if (typeof window !== 'undefined') {
    window.OpinionTab = OpinionTab;
    window.opinionViewRows = opinionViewRows;
    window.opinionCellItems = opinionCellItems;
}
