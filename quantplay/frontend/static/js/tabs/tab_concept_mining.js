/**
 * 题材挖掘（2026-10-24 由「概念挖掘」改名）：题材深度解析报告，以及选开盘啦概念看同时沾这几个概念的股。
 *
 * 两个紫色小 Tab：「题材深度解析」（原「挖掘报告」）在左、默认进它，「多概念交集查询」（原「概念交集股」）在右（2026-10-24 改名换位）；
 * 记住用户最后选的那个。小 Tab 条固定在最上面并吸顶在网站导航下沿（2026-11-03 用户要：往下翻也一直看得到），
 * 选概念区收进「多概念交集查询」里面，切换时小 Tab 条的位置不动。
 * - 多概念交集查询：选概念区（三个概念输入框、一个地名输入框、最近选过、近期强概念、清空），最多三个开盘啦一级概念，默认取交集
 *   （/api/concept_cross/members），列配置与筛选在 tabs/concept_mining_members.js。地名（省或市，2026-11-03 加）在选了概念时只在前端收窄行，
 *   不重新取数；没选概念只选地名时（2026-11-04 加）向接口取这个地域的全部个股。表里带地域与国资两列。
 * - 题材深度解析：只读。左边一列卡片目录列出全部报告（tabs/concept_mining_dig.js）：题材深度解析与早先的多题材挖掘
 *   （题材深挖 Skill 发布，整页 HTML 画进 Shadow DOM，报告自带顶栏，WiFi 图标插在顶栏里）；两个概念的交集股报告
 *   （概念挖掘 Skill 生成，cn_stock/L2_compute/concept_cross/cli.py，/api/concept_cross/report，右边是标题栏、筛选和表格）。
 *   网页没有提交入口，这个页面不轮询。
 * 点"最近选过"或"近期强概念"会填进当前高亮的输入框；最近选过只存在本机浏览器。筛选都只在前端收窄行。
 */
const CM_HELP_REPORT_ITEMS = '<div class="qp-help-item"><span class="qp-help-key">题材深度解析</span><span class="qp-help-desc">一条正在炒的主线怎么炒过来的、各分支现状和还没启动的补涨股，报告在后台生成。</span></div>'
    + '<div class="qp-help-item"><span class="qp-help-key">交集股报告</span><span class="qp-help-desc">两个概念都沾的补涨股，模型逐只写理由并挑出推荐。</span></div>'
    + '<div class="qp-help-item"><span class="qp-help-key">候选</span><span class="qp-help-desc">一个概念有硬证据、另一个概念也对得上的股。</span></div>';
const CM_HELP_REPORT_NOTE = '<div class="qp-help-note">推荐由模型结合盘子、筹码、股性挑出，其余候选都留在表里。</div>';
const _cmHelpMap = () => ({
    'cm-how': '<div class="qp-help-title">多概念交集查询怎么用</div>'
        + '<div class="qp-help-intro">两个概念都在走强时，找同时沾这两个概念、适合补涨的股。</div>'
        + '<div class="qp-help-list">'
        + '<div class="qp-help-item"><span class="qp-help-key">选概念</span><span class="qp-help-desc">输入框里搜开盘啦一级概念，或点「最近选过」「近期强概念」，再点一次取消。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">地名</span><span class="qp-help-desc">填省或市，只留公司在那儿的股；「国资」列是央企或地方国资。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">多概念交集查询</span><span class="qp-help-desc">最多选三个概念，默认找同时沾这几个概念的股，可以切成并集。</span></div>'
        + CM_HELP_REPORT_ITEMS + '</div>' + CM_HELP_REPORT_NOTE,
    'cm-chips': '<div class="qp-help-title">盘子与筹码</div>'
        + '<div class="qp-help-list">'
        + '<div class="qp-help-item"><span class="qp-help-key">自流值</span><span class="qp-help-desc">自由流通市值，补涨一般做 30 亿以内，10～20 亿最合适。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">近60日筹码</span><span class="qp-help-desc">放量大阴线、涨停次日被砸、炸板的次数，越多上方套牢盘越重。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">量能比</span><span class="qp-help-desc">近 10 天成交比之前大多少，1.5 倍以上说明资金已经提前进来。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">离高点</span><span class="qp-help-desc">离近半年最高收盘还差多少。</span></div>'
        + '</div>',
});
const CM_GRADE_RANK = Object.freeze({'正宗': 0, '沾边': 1, '蹭概念': 2});

function _cmEsc(value) {
    return String(value == null ? '' : value).replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function _cmHelp(key, label, width) {
    return '<button type="button" class="qp-help-toggle" data-qp-help="' + key + '" data-qp-help-width="' + width
        + '" aria-label="' + label + '" aria-expanded="false">?</button>';
}

/** 报告表与成分股表共用的单元格渲染。 */
function _cmShared() {
    const SU = window.QP_SU, c = window.QP.c;
    const text = (value, color, extra) => Object.assign({text: value, color: color || c('GREY_8'), bg: '', bold: false}, extra || {});
    return {
        text: text,
        ztCell: (v) => text(v || 0, v >= 2 ? c('RED_6') : c('GREY_8'), {bold: v >= 2}),
        cells: {
            chip_short: (v) => text(v === '无套牢事件' ? '' : _cmEsc(v), c('GREEN_6')),
            vol_ratio: (v) => (v == null ? text('-') : text(Number(v).toFixed(1) + '倍', v >= 1.5 ? c('ORANGE_8') : c('GREY_8'), {bold: v >= 1.5})),
            off_high: (v) => (v == null ? text('-') : text((v * 100).toFixed(0) + '%')),
            pct_10d: (v) => SU.intervalPctChg(v),
            pct_30d: (v) => SU.intervalPctChg(v),
        },
    };
}

function _cmStyleConfig(aName, bName) {
    const WS = window.WatchlistStyle, c = window.QP.c;
    const shared = _cmShared();
    const text = shared.text;
    const cells = Object.assign({}, shared.cells, {
        picked: (v) => text(v ? '★' : '', c('RED_6'), {bold: true}),
        grade: (v) => text(_cmEsc(v || '未评'), v === '正宗' ? c('RED_6') : (v === '沾边' ? c('ORANGE_8') : c('GREY_NORMAL')), {bold: v === '正宗'}),
        // 推荐理由只有少数几只有，单独占一列会让其余行空着一大格，所以并在概念逻辑下面。
        logic: (v, row) => text('<span class="cm-cell-text">' + _cmEsc(v)
            + (row.picked && row.reason ? '<span class="cm-cell-reason"><b>推荐理由：</b>' + _cmEsc(row.reason) + '</span>' : '')
            + '</span>', c('BLACK'), {align: 'left'}),
        zt_a: shared.ztCell,
        zt_b: shared.ztCell,
    });
    return {
        COL_ORDER: ['picked', 'name', 'free_mv', 'turnover', 'grade', 'logic', 'chip_short', 'vol_ratio', 'off_high',
            'pct_chg', 'pct_10d', 'pct_30d', 'zt_a', 'zt_b'],
        HEAD_MAP: {
            picked: '荐', name: '名字', free_mv: '自流值', grade: '关联', logic: '概念逻辑（推荐的附理由）',
            chip_short: '近60日筹码', vol_ratio: '量能比', off_high: '离高点', pct_chg: '今收', pct_10d: '10日', pct_30d: '30日',
            zt_a: '因' + _cmEsc(aName) + '涨停', zt_b: '因' + _cmEsc(bName) + '涨停', turnover: '金额',
        },
        SORTABLE: {picked: 'desc', free_mv: 'asc', grade: 'asc', vol_ratio: 'asc', off_high: 'asc', pct_chg: 'desc',
            pct_10d: 'desc', pct_30d: 'desc', zt_a: 'desc', zt_b: 'desc', turnover: 'desc'},
        renderCell: (col, val, row) => (cells[col] ? cells[col](val, row) : WS.renderCell(col, val, row)),
        sortValueExtractor: (col, val) => (col === 'picked' ? (val ? 1 : 0) : (col === 'grade' ? (CM_GRADE_RANK[val] != null ? CM_GRADE_RANK[val] : 9) : val)),
        headerBg: () => '',
        storageKey: 'concept-mining',
        thPadding: '2px 4px',
        tdPadding: '2px 3px',
    };
}

// 小 Tab 选择：默认题材深度解析，记住用户最后选的；2026-10-24 换成 v2 键，旧键里存的多是原来默认的交集股，不沿用
const CM_MODE_KEY = 'concept-mining-mode-v2';
const CM_HISTORY_KEY = 'concept-mining-history';
const CM_COMBINE_KEY = 'concept-mining-combine';
const CM_HISTORY_MAX = 10;
// 两张个股表的换手开关各记本机（题材深度解析的交集股、多概念交集查询的成分股）
const CM_TURNOVER_REPORT = 'concept-mining';
const CM_TURNOVER_MEMBERS = 'concept-mining-members';

function _cmLoad(key, fallback) {
    try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch (_) { return fallback; }
}

function _cmSave(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {}
}

class ConceptMiningTab extends BaseTab {
    constructor() {
        super('ConceptMining', {apiUrl: '/api/concept_cross/options', refreshInterval: 15000});
        this._options = null;
        this._help = _cmHelpMap();
        this._mode = _cmLoad(CM_MODE_KEY, 'report') === 'members' ? 'members' : 'report';
        this._slots = {members: [null, null, null]};
        this._target = {members: 0};     // 点概念按钮时填进哪个框
        this._history = _cmLoad(CM_HISTORY_KEY, []).slice(0, CM_HISTORY_MAX);
        this._place = '';                     // 地名（省或市），和所选概念一样只存在内存里
        this._sel = null;                     // 正在看的报告：交集股 {asof, a, b}，题材挖掘 {kind: 'dig', date, id}
        this._report = null;
        this._members = null;
        this._renderer = null;
        this._rendererKey = null;
        this._filters = {scope: 'all', mv: 'all', grade: 'all', clean: false, calm: false, active: false};
        this._mfilters = {combine: _cmLoad(CM_COMBINE_KEY, 'inter') === 'union' ? 'union' : 'inter',
            mv: 'all', clean: false, calm: false, zt: false, core: false, soe: false};
        this._lastUrl = null;
        this._lastRenderMs = null;
        // 窗口变宽变窄时网站导航会换行、高度变了，小 Tab 条和左侧目录的吸顶位置跟着改
        this._onResize = () => this._syncSticky();
        if (typeof window !== 'undefined') window.addEventListener('resize', this._onResize);
    }

    /** 小 Tab 条吸顶在网站导航（.tab-header）下沿；目录吸顶在小 Tab 条下沿（ConceptMiningDig.stickyTop 已把两者都算进去）。 */
    _syncSticky() {
        const host = document.getElementById('concept-mining-subtabs');
        if (!host) return;
        const header = Array.prototype.find.call(document.querySelectorAll('.tab-header'), (el) => !!el.offsetParent);
        host.style.setProperty('--cm-subtabs-top', (header ? Math.ceil(header.getBoundingClientRect().height) : 0) + 'px');
        const catalog = document.getElementById('concept-mining-catalog');
        if (catalog && !catalog.hidden && window.ConceptMiningDig) catalog.style.top = (window.ConceptMiningDig.stickyTop() + 8) + 'px';
    }

    handleParamsChange() { this._sel = null; this._report = null; this._members = null; this.load(false); }

    /** 只有多概念交集查询在用实时行情时才轮询；正在输入概念时不刷，免得重绘打断输入。 */
    shouldAutoRefresh() {
        const m = this._members;
        if (this._mode !== 'members' || !m || !m.quote_date || m.quote_date === m.trade_date) return false;
        if (this.getTradeDateParam() !== '实时') return false;
        const active = typeof document !== 'undefined' ? document.activeElement : null;
        const run = typeof document !== 'undefined' ? document.getElementById('concept-mining-run') : null;
        return !(active && active.tagName === 'INPUT' && run && run.contains(active));
    }

    async fetchData() {
        const options = await window.QP.fetchJson(this.buildApiUrl());
        let report = null, members = null;
        if (this._mode === 'report') {
            if (!this._sel) this._sel = window.ConceptMiningDig.defaultSel(options.reports, options.dig_reports);
            if (window.ConceptMiningDig.isDig(this._sel)) {
                this._lastUrl = window.ConceptMiningDig.url(this._sel);
                report = await window.QP.fetchJson(this._lastUrl, {metrics: true});
                report._kind = 'dig';
            } else if (this._sel) {
                this._lastUrl = '/api/concept_cross/report?' + new URLSearchParams(this._sel).toString();
                report = await window.QP.fetchJson(this._lastUrl, {metrics: true});
            }
        } else {
            const codes = this._slots.members.filter(Boolean);
            if (codes.length || this._place) {
                // 选了概念时地名只在前端收窄；没选概念时按地名取这个地域的全部个股
                const pick = codes.length ? {codes: codes.join(',')} : {place: this._place};
                this._lastUrl = '/api/concept_cross/members?' + new URLSearchParams(Object.assign({asof: options.asof, trade_date: this.getTradeDateParam()}, pick)).toString();
                members = await window.QP.fetchJson(this._lastUrl, {metrics: true});
            }
        }
        return {options: options, report: report, members: members};
    }

    render(data) {
        this._options = data.options;
        this._report = data.report;
        this._members = data.members;
        this._renderSubtabs();
        this._renderRun();
        this._renderCatalog();
        if (this._mode === 'report') this._renderReport();
        else this._renderMembers();
    }

    // ── 选概念区 ──────────────────────────────────────────

    _concept(code) {
        return ((this._options && this._options.concepts) || []).find((x) => x.code === code) || null;
    }

    /** 交集股只认一级概念：二级的换成它的一级。 */
    _forMode(code) {
        const hit = this._concept(code);
        if (!hit || hit.level === 'L1') return hit ? hit.code : null;
        const parent = this._options.concepts.find((x) => x.level === 'L1' && x.name === hit.parent);
        return parent ? parent.code : null;
    }

    _chipItems(codes) {
        const slots = this._slots[this._mode];
        const seen = new Set();
        return codes.map((code) => this._forMode(code)).filter((code) => code && !seen.has(code) && seen.add(code))
            .map((code) => ({value: code, label: this._concept(code).name, selected: slots.includes(code)}));
    }

    _renderRun() {
        const host = document.getElementById('concept-mining-run');
        const options = this._options;
        if (!host || !options) return;
        host.hidden = this._mode === 'report';
        if (this._mode === 'report') {
            host.innerHTML = '';
            return;
        }
        const mode = this._mode;
        const slots = this._slots[mode];
        const usable = options.concepts.filter((x) => x.level === 'L1');
        const dataList = usable.map((x) => '<option value="' + _cmEsc(x.name) + '" label="'
            + _cmEsc((x.parent ? x.parent + ' › ' : '') + x.name + ' · ' + x.stock_cnt + '只') + '"></option>').join('');
        const inputs = slots.map((code, i) => '<input type="search" class="cm-run__input' + (i === this._target[mode] ? ' cm-run__input--target' : '')
            + '" data-cm-slot="' + i + '" list="cm-concept-list" placeholder="概念' + '一二三'[i] + '，可打字搜索" value="'
            + _cmEsc(code ? (this._concept(code) || {}).name : '') + '">').join('<span class="cm-run__cross">+</span>');
        const chipGroup = (label, attr, codes) => {
            const items = this._chipItems(codes);
            return items.length ? '<div class="cm-row">' + SelectionControls.buildGroup({
                kind: 'multi', label: label, dataAttribute: attr, items: items}) + '</div>' : '';
        };
        host.innerHTML = '<div class="cm-run" style="--cm-border:' + QP.c('GREY_3') + ';--cm-accent:' + QP.c('PURPLE_8')
            + ';--cm-on-accent:' + QP.c('WHITE') + ';">'
            + '<span class="cm-run__label">截止 ' + _cmEsc(options.asof) + ' 收盘</span>' + inputs
            + '<datalist id="cm-concept-list">' + dataList + '</datalist>'
            + '<span class="cm-run__cross">@</span><input type="search" class="cm-run__input cm-run__input--place" id="cm-place"'
            + ' list="cm-place-list" placeholder="地名：省或市，如山东" value="' + _cmEsc(this._place) + '">'
            + '<datalist id="cm-place-list">' + (options.places || []).map((x) => '<option value="' + _cmEsc(x.name) + '" label="'
                + _cmEsc((x.parent ? x.parent + ' › ' : '') + x.name + ' · ' + x.cnt + '只') + '"></option>').join('') + '</datalist>'
            + '<button type="button" class="cm-run__clear" id="cm-clear">清空</button>'
            + _cmHelp('cm-how', '查看多概念交集查询说明', 560)
            + '<span class="cm-run__status" id="cm-run-status"></span></div>'
            + chipGroup('最近选过', 'data-cm-pick', this._history)
            + chipGroup('近期强概念', 'data-cm-pick', options.hot.map((x) => x.code));
        this._bindRun(host);
    }

    _bindRun(host) {
        const mode = this._mode;
        const byName = {};
        this._options.concepts.filter((x) => x.level === 'L1').forEach((x) => { byName[x.name] = x.code; });
        host.querySelectorAll('[data-cm-slot]').forEach((input) => {
            const slot = Number(input.getAttribute('data-cm-slot'));
            input.addEventListener('focus', () => {
                this._target[mode] = slot;
                host.querySelectorAll('[data-cm-slot]').forEach((el) => el.classList.toggle('cm-run__input--target', el === input));
            });
            const accept = (final) => {
                const value = input.value.trim();
                if (!value) return this._setSlot(slot, null);
                if (byName[value]) return this._setSlot(slot, byName[value]);
                if (final) input.value = '';
            };
            input.addEventListener('input', () => { if (!input.value.trim() || byName[input.value.trim()]) accept(false); });
            input.addEventListener('change', () => accept(true));
        });
        host.querySelectorAll('[data-cm-pick]').forEach((button) => button.addEventListener('click', () => {
            this._pickCode(button.getAttribute('data-cm-pick'));
        }));
        this._bindPlace(host.querySelector('#cm-place'));
        host.querySelector('#cm-clear').addEventListener('click', () => {
            this._slots[mode] = this._slots[mode].map(() => null);
            this._place = '';
            this._target[mode] = 0;
            this._afterSlotsChange();
        });
        if (window.HelpPopover) window.HelpPopover.bind(host, {htmlByKey: this._help});
    }

    /** 地名框：打字对上某个省或市（去掉省、市后缀比较）就生效，清空就取消；选了概念时只重画表，没选概念时重新取这个地域的个股。 */
    _bindPlace(input) {
        if (!input) return;
        const M = window.ConceptMiningMembers;
        const byNorm = {};
        ((this._options && this._options.places) || []).forEach((x) => {
            const key = M.normPlace(x.name);
            if (!byNorm[key]) byNorm[key] = x.name;
        });
        const apply = (final) => {
            const hit = byNorm[M.normPlace(input.value)];
            const next = input.value.trim() ? (hit || null) : '';
            if (next === null) {
                if (final) input.value = this._place;
                return;
            }
            if (next === this._place) return;
            this._place = next;
            if (final) input.value = next;
            if (this._mode !== 'members') return;
            if (!this._slots.members.some(Boolean)) this.load(false);
            else if (this._members) this._renderMembers();
        };
        input.addEventListener('input', () => apply(false));
        input.addEventListener('change', () => apply(true));
    }

    /** 点概念按钮：已选的取消；否则填进高亮的框，高亮移到下一个空框。 */
    _pickCode(code) {
        const slots = this._slots[this._mode];
        const at = slots.indexOf(code);
        if (at >= 0) {
            slots[at] = null;
            this._target[this._mode] = at;
            return this._afterSlotsChange();
        }
        this._setSlot(this._target[this._mode], code);
    }

    _setSlot(slot, code) {
        const mode = this._mode;
        const slots = this._slots[mode];
        if (slots[slot] === code) return;
        if (code && slots.includes(code)) slots[slots.indexOf(code)] = null;
        slots[slot] = code;
        if (code) {
            this._history = [code].concat(this._history.filter((x) => x !== code)).slice(0, CM_HISTORY_MAX);
            _cmSave(CM_HISTORY_KEY, this._history);
            const next = slots.findIndex((x, i) => !x && i !== slot);
            this._target[mode] = next >= 0 ? next : slot;
        }
        this._afterSlotsChange();
    }

    _afterSlotsChange() {
        if (this._mode === 'members') this.load(false);
        else this._renderRun();
    }

    _renderSubtabs() {
        const host = document.getElementById('concept-mining-subtabs');
        const panel = document.getElementById('concept-mining-panel');
        if (!host || !panel) return;
        host.hidden = false;
        const tabs = [['report', '题材深度解析'], ['members', '多概念交集查询']];
        // 两个都是高级功能，统一用紫色（公共小 Tab 通过 --sector-color 换色）。
        const purple = ' style="--sector-color:' + QP.c('PURPLE_8') + ';"';
        host.innerHTML = '<div class="qp-subtabs" role="tablist" aria-label="题材挖掘视图">' + tabs.map(([view, label]) =>
            '<button id="cm-tab-' + view + '" type="button"' + purple + ' class="qp-subtab' + (this._mode === view ? ' active' : '')
            + '" role="tab" aria-selected="' + (this._mode === view) + '" aria-controls="concept-mining-panel" data-view="'
            + view + '">' + label + '</button>').join('') + '</div>';
        panel.setAttribute('aria-labelledby', 'cm-tab-' + this._mode);
        this._syncSticky();
        host.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => {
            const view = button.getAttribute('data-view');
            if (view === this._mode) return;
            this._mode = view;
            _cmSave(CM_MODE_KEY, view);
            this.load(false);
        }));
    }

    // ── 题材深度解析 ──────────────────────────────────────

    _hosts() {
        return {head: document.getElementById('concept-mining-report'), table: document.getElementById('concept-mining-table')};
    }

    _message(text) {
        const {head, table} = this._hosts();
        if (head) head.innerHTML = '';
        if (!table) return;
        table.innerHTML = '';
        if (window.EmptyState && window.EmptyState.render) window.EmptyState.render(table, {message: text});
        else table.textContent = text;
    }

    /**
     * 两张个股表共用一个渲染器槽位。turnoverKey：这张表的换手开关记本机用的表名（2026-11-27 用户：所有个股表都加换手，
     * 默认不选）；开关变了就重建渲染器。
     */
    _useRenderer(key, config, turnoverKey) {
        const FT = window.FreeTurnoverColumn;
        const withTurnover = Boolean(FT && turnoverKey && FT.isQuickOn(turnoverKey));
        const fullKey = key + '|' + (withTurnover ? 't' : '');
        if (this._rendererKey !== fullKey) {
            if (this._renderer && this._renderer.destroy) this._renderer.destroy();
            this._renderer = new StockTableRenderer(withTurnover ? FT.quickStyle(config(), turnoverKey) : config());
            this._rendererKey = fullKey;
        }
        return this._renderer;
    }

    /** 表头工具区的「列展示 · 换手」按钮；表头宿主两种小 Tab 共用，点了按当前小 Tab 重画。 */
    _turnoverQuick(head, turnoverKey) {
        const FT = window.FreeTurnoverColumn;
        if (!FT) return '';
        FT.bindQuick(head, () => (this._mode === 'members' ? this._renderMembers() : this._renderReport()));
        return FT.quickHtml(turnoverKey);
    }

    /** 左侧卡片目录：只在「题材深度解析」显示，吸顶在网站导航下面，随报告滚动停住。 */
    _renderCatalog() {
        const host = document.getElementById('concept-mining-catalog');
        if (!host) return;
        host.hidden = this._mode !== 'report';
        if (host.hidden) {
            host.innerHTML = '';
            return;
        }
        const options = this._options || {};
        const Dig = window.ConceptMiningDig;
        host.innerHTML = Dig.catalogHtml(options.reports, options.dig_reports, this._sel);
        host.style.top = (Dig.stickyTop() + 8) + 'px';
        Dig.bindCatalog(host, options.reports, options.dig_reports, (sel) => { this._sel = sel; this.load(false); });
    }

    _renderReport() {
        const {head, table} = this._hosts();
        if (!head || !table) return;
        const report = this._report;
        if (!report || report.status === 'none') return this._message('还没有报告。报告在后台生成，生成后会出现在左边的目录里。');
        if (report._kind === 'dig') return this._paintDig(head, table, report);
        if (report.status !== 'done') return this._message(report.a_name + ' × ' + report.b_name + '：这份报告还没有生成完。');
        this._paintReport(head, table, report);
    }

    /** 题材报告：整页正文画进 Shadow DOM。报告自带顶栏（页名、日期、题材、发布时间），不再另起标题行；WiFi 图标插进顶栏。
     *  表格渲染器用不上，先销毁，免得残留的排序委托留在表格区。 */
    _paintDig(head, table, report) {
        const started = performance.now();
        if (this._renderer && this._renderer.destroy) this._renderer.destroy();
        this._renderer = null;
        this._rendererKey = null;
        head.innerHTML = '';
        const delayStats = PanelHeader.calcDelayStats(report._meta, Date.now());
        const wifiHtml = window.DebugPopover ? window.DebugPopover.iconHtml({delayS: delayStats ? delayStats.p50_s : null}) : '';
        const shadow = window.ConceptMiningDig.paint(table, report, wifiHtml);
        this._lastRenderMs = performance.now() - started;
        if (shadow) this._attachDebug(shadow, report, delayStats);
    }

    _filteredRows(rows) {
        const f = this._filters;
        return rows.filter((row) => {
            const mv = row.free_mv == null ? null : row.free_mv / 1e8;
            if (f.scope === 'picked' && !row.picked) return false;
            if (f.mv === 'le30' && !(mv != null && mv <= 30)) return false;
            if (f.mv === '10to20' && !(mv != null && mv >= 10 && mv <= 20)) return false;
            if (f.mv === 'le10' && !(mv != null && mv <= 10)) return false;
            if (f.grade === 'solid' && row.grade === '蹭概念') return false;
            if (f.grade === 'pure' && row.grade !== '正宗') return false;
            if (f.clean && row.chip_short !== '无套牢事件') return false;
            if (f.calm && !(row.vol_ratio != null && row.vol_ratio < 1.5)) return false;
            if (f.active && !(row.zt_a >= 2 || row.zt_b >= 2)) return false;
            return true;
        });
    }

    _paintReport(host, tableHost, report) {
        const doc = report.doc || {};
        const started = performance.now();
        const renderer = this._useRenderer('report|' + report.asof + '|' + report.a_code + '|' + report.b_code,
            () => _cmStyleConfig(doc.a.name, doc.b.name), CM_TURNOVER_REPORT);
        const all = (doc.rows || []).slice().sort((x, y) => (Number(y.picked) - Number(x.picked))
            || ((x.free_mv == null ? Infinity : x.free_mv) - (y.free_mv == null ? Infinity : y.free_mv)));
        const rows = this._filteredRows(all);
        tableHost.innerHTML = renderer.buildHtml({cols: report.cols, rows: rows, trade_date: report.asof}, renderer.getSort(), {
            prependCols: [{header: '#', cell: (_row, index) => index + 1}],
            emptyMessage: '没有符合筛选条件的候选，放宽上面的筛选试试',
        });
        renderer.bindSortEvents(tableHost, () => this._paintReport(host, tableHost, report));
        this._lastRenderMs = performance.now() - started;
        this._paintSummary(host, report, all.length, rows.length);
    }

    _titleBar(titleText, tradeDate, timeText, payload, rowCount) {
        const delayStats = PanelHeader.calcDelayStats(payload._meta, Date.now());
        const wifiHtml = window.DebugPopover ? window.DebugPopover.iconHtml({delayS: delayStats ? delayStats.p50_s : null}) : '';
        return {
            delayStats: delayStats,
            html: PanelHeader.buildTitleBar({
                titleText: titleText, tradeDate: tradeDate, layout: 'inline', timeText: timeText,
                apiMs: payload._api_ms != null ? payload._api_ms : payload.elapsed_ms, renderMs: this._lastRenderMs,
                rowCount: rowCount, wifiHtml: wifiHtml,
            }),
        };
    }

    _attachDebug(host, payload, delayStats) {
        if (!window.DebugPopover) return;
        const meta = window.QP && window.QP.fetchMeta && this._lastUrl ? window.QP.fetchMeta(this._lastUrl) : null;
        window.DebugPopover.attach(host, {
            api_ms: payload._api_ms != null ? payload._api_ms : payload.elapsed_ms, payload_kb: payload._payload_kb,
            render_ms: this._lastRenderMs, delay_stats: delayStats, req_status: meta ? meta.status : null,
        });
    }

    _single(label, attr, value, items, help) {
        return SelectionControls.buildGroup({
            kind: 'single', tone: 'orange', label: label, dataAttribute: attr, labelAfterHtml: help || '',
            items: items.map((item) => ({value: item[0], label: item[1], selected: value === item[0]})),
        });
    }

    _bindFilters(host, filters, singles, repaint) {
        singles.forEach(([attr, field]) => {
            host.querySelectorAll('[' + attr + ']').forEach((button) => button.addEventListener('click', () => {
                filters[field] = button.getAttribute(attr);
                repaint();
            }));
        });
        host.querySelectorAll('[data-cm-toggle]').forEach((button) => button.addEventListener('click', () => {
            const field = button.getAttribute('data-cm-toggle');
            filters[field] = !filters[field];
            repaint();
        }));
    }

    _paintSummary(host, report, total, shown) {
        const doc = report.doc || {};
        const f = this._filters;
        const title = this._titleBar(doc.a.name + ' × ' + doc.b.name + ' 交集股', report.asof,
            '生成于 ' + String(doc.generated_at || '').slice(5, 16).replace('T', ' '), report, total);
        const side = (s) => '<div><span class="cm-facts__name">' + _cmEsc(s.name) + '</span>：成分 ' + s.members + ' 只；近 3 日因它涨停 '
            + s.hot_stocks + ' 只，这些股身上偏多的概念：' + _cmEsc(Object.keys(s.hot || {}).slice(0, 12).join('、') || '无') + '</div>';
        const picked = (doc.rows || []).filter((row) => row.picked).length;
        host.innerHTML = title.html
            + (doc.overview ? '<div class="cm-overview" style="--cm-accent:' + QP.c('PURPLE_8') + ';--cm-soft:' + QP.c('PURPLE_1') + ';">' + _cmEsc(doc.overview) + '</div>' : '')
            + '<div class="cm-facts">' + side(doc.a) + side(doc.b) + '</div>'
            + '<div class="cm-row">'
            + this._single('范围', 'data-cm-scope', f.scope, [['all', '全部候选 ' + total], ['picked', '只看推荐 ' + picked]])
            + this._single('自流值', 'data-cm-mv', f.mv, [['all', '不限'], ['le30', '30亿以内'], ['10to20', '10～20亿'], ['le10', '10亿以内']],
                _cmHelp('cm-chips', '查看盘子与筹码说明', 520))
            + this._single('关联', 'data-cm-grade', f.grade, [['all', '不限'], ['solid', '不含蹭概念'], ['pure', '只看正宗']])
            + SelectionControls.buildGroup({
                kind: 'multi', label: '筹码与股性', dataAttribute: 'data-cm-toggle',
                items: [{value: 'clean', label: '近60日无套牢事件', selected: f.clean},
                    {value: 'calm', label: '近10日未放量', selected: f.calm},
                    {value: 'active', label: '近一年因其一涨停≥2次', selected: f.active}],
            })
            + this._turnoverQuick(host, CM_TURNOVER_REPORT)
            + '<span class="cm-count">显示 ' + shown + ' / ' + total + ' 只</span></div>';
        this._bindFilters(host, this._filters, [['data-cm-scope', 'scope'], ['data-cm-mv', 'mv'], ['data-cm-grade', 'grade']],
            () => this._renderReport());
        if (window.HelpPopover) window.HelpPopover.bind(host, {htmlByKey: this._help});
        this._attachDebug(host, report, title.delayStats);
    }

    // ── 概念成分股 ────────────────────────────────────────

    _renderMembers() {
        const {head, table} = this._hosts();
        if (!head || !table) return;
        const data = this._members;
        if (!data) return this._message('选一个开盘啦一级概念，就列出它的成分股；最多选三个，默认取交集，可切到并集；后面的地名框可再按省或市收窄，只选地名就列出这个地域的全部个股。');
        if (!data.trade_date) return this._message('截止日前还没有概念成分股数据（每天收盘后计算）。');
        const M = window.ConceptMiningMembers;
        const started = performance.now();
        const renderer = this._useRenderer('members|' + data.concepts.map((x) => x.code).join(','),
            () => M.styleConfig(data.concepts, _cmShared()), CM_TURNOVER_MEMBERS);
        const all = M.defaultOrder(data.rows || []);
        const rows = M.filterRows(all, Object.assign({}, this._mfilters, {place: this._place}), data.concepts.length);
        table.innerHTML = renderer.buildHtml({cols: data.cols, rows: rows, trade_date: data.trade_date}, renderer.getSort(), {
            prependCols: [{header: '#', cell: (_row, index) => index + 1}],
            emptyMessage: '没有符合筛选条件的股，放宽上面的筛选试试',
        });
        renderer.bindSortEvents(table, () => this._renderMembers());
        this._lastRenderMs = performance.now() - started;
        const f = this._mfilters;
        const joiner = f.combine === 'union' ? ' ∪ ' : ' ∩ ';
        const quoteDate = data.quote_date || data.trade_date;
        const timeText = quoteDate !== data.trade_date
            ? '行情 ' + quoteDate + ' 实时，成分、涨停次数、筹码取 ' + data.trade_date + ' 收盘'
            : (data.trade_date === data.asof ? '' : '截止日没有数据，显示 ' + data.trade_date);
        const titleText = data.concepts.length
            ? data.concepts.map((x) => x.name).join(joiner) + ' 成分股' + (this._place ? ' · ' + this._place : '')
            : this._place + ' 个股';
        const title = this._titleBar(titleText, quoteDate, timeText, data, all.length);
        head.innerHTML = title.html + '<div class="cm-row">'
            + (data.concepts.length > 1 ? this._single('多个概念', 'data-cm-combine', f.combine,
                [['inter', '交集（每个概念都沾）'], ['union', '并集（沾任一个）']]) : '')
            + this._single('自流值', 'data-cm-mmv', f.mv, [['all', '不限'], ['le30', '30亿以内'], ['10to20', '10～20亿'], ['le10', '10亿以内']],
                _cmHelp('cm-chips', '查看盘子与筹码说明', 520))
            + SelectionControls.buildGroup({
                kind: 'multi', label: '筛选', dataAttribute: 'data-cm-toggle',
                items: (data.concepts.length ? [{value: 'core', label: '只看主炒或主标签', selected: f.core}] : [])
                    .concat([{value: 'soe', label: '只看国资', selected: f.soe}])
                    .concat(data.concepts.length ? [{value: 'zt', label: '近一年因所选概念涨停过', selected: f.zt}] : [])
                    .concat([{value: 'clean', label: '近60日无套牢事件', selected: f.clean},
                        {value: 'calm', label: '近10日未放量', selected: f.calm}]),
            })
            + this._turnoverQuick(head, CM_TURNOVER_MEMBERS)
            + '<span class="cm-count">显示 ' + rows.length + ' / ' + all.length + ' 只</span></div>';
        this._bindFilters(head, this._mfilters, [['data-cm-mmv', 'mv'], ['data-cm-combine', 'combine']], () => {
            _cmSave(CM_COMBINE_KEY, this._mfilters.combine);
            this._renderMembers();
        });
        if (window.HelpPopover) window.HelpPopover.bind(head, {htmlByKey: this._help});
        this._attachDebug(head, data, title.delayStats);
    }

    destroy() {
        if (typeof window !== 'undefined') window.removeEventListener('resize', this._onResize);
        if (this._renderer && this._renderer.destroy) this._renderer.destroy();
        this._renderer = null;
        super.destroy();
    }
}

if (typeof window !== 'undefined') window.ConceptMiningTab = ConceptMiningTab;
