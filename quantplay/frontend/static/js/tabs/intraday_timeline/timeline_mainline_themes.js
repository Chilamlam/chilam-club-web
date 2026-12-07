/**
 * 盘中解析中栏「主线题材」小 Tab（2026-11-06 用户定）：挂在「关注概念 / 所有概念」旁边（timeline_watch_concepts.js 的第三个视图，
 * 表格画在同一个表格区里）。每行一条题材：前一个研判日的主线、新苗头，以及近几天当过主线或苗头、观察池里还在观察的其他题材；
 * 默认顺序同主线跟踪目录（主线：第一主线在前、其余按阶段从强到弱；新苗头：带提醒的在前；其他：最近点名的在前）。
 * 列（默认顺序，标题行「列设置 ▾」可勾显隐、拖动排序，存本机 itl-ml-cols-v1）：类型、昨状态在题材左边，题材右边是它的近期活跃股
 * （2026-12-02 前叫昨日核心股，改名免得和「主线题材」混）此刻的
 * 只数、容量（核心股前一交易日成交额合计，亿，2026-11-12 用户定）、均开（平均开盘涨幅）、均收（平均此刻涨幅）、涨停（数）、涨停封单（封着涨停那几只的封单合计）、跌停（数）、跌停封单（有跌停才有）。
 * 题材列必显。表格按内容宽度紧凑显示，不铺满中栏（2026-11-06 用户定：列不多，铺满太稀）。
 * 昨状态（2026-11-07 用户定改名：这是前一个研判日的判断，不表示今天）：主线写研判的阶段（主升、高位分歧……；第一主线在类型列挂「第一」），苗头带提醒的写「提醒」，其他留空。
 * 只数 = 点开后左栏「近期活跃股」的行数（名单规则在后端 core_watch.py，与主线周期报告页同一份）；名单取自上一个研判日，
 * 「其他」里那天挑不出股的取它最近一次被点名那天，题材名悬停写明。
 * 题材名右键走全站概念菜单（加入关注概念等，按名字识别开盘啦概念）。
 * 点一行交给宿主（opts.onPick，带后端按名字对上的同名开盘啦概念 codes）：左栏「成分股」列这条题材，和点所有概念、关注概念是同一张表，
 * 没在表里选过小 Tab 时停在「近期活跃股」（名字右边多「昨日角色」），也能切纯净版、开盘啦全量（2026-12-02 用户定）；再点收起。
 * 点表头排序（存 itl-ml-sort），取消回到默认顺序（2026-11-06 用户定）：只数、容量、涨停、涨停封单、跌停、跌停封单只看从大到小（降 → 取消）；
 * 均开、均收两头都看（降 → 升 → 取消）。
 * 取数 /api/intraday_timeline/mainline_themes：当前交易日跟随最新时带 live=1，每 10 秒按 ETag 重验（没变回 304 不重画），只在本大 Tab 在前台时取；
 * 停在某一分钟取那一分钟（同一分钟只取一次）；开着竞价快照回溯时带回溯时点；历史日取那天收盘。
 */
window.IntradayTimelineMainline = (function () {
    'use strict';

    var URL = '/api/intraday_timeline/mainline_themes';
    var LIVE_MS = 10000;
    var SORT_KEY = 'itl-ml-sort';
    var COLS_KEY = 'itl-ml-cols-v1';
    // 列定义：key、表头、能否排序（默认方向；both 为真时降 → 升 → 取消，否则降 → 取消）、悬停说明
    var COLS = [
        {key: 'kind', label: '类型'},
        {key: 'stage', label: '昨状态', title: '前一个研判日写的状态，不是今天的：主线写研判的阶段，苗头带提醒的写「提醒」'},
        {key: 'label', label: '题材', required: true},
        {key: 'count', label: '只数', sort: 'desc', title: '近期活跃股只数（点开后左栏「近期活跃股」的行数）'},
        {key: 'cap', label: '容量', sort: 'desc', title: '近期活跃股前一交易日的成交额合计（亿）'},
        {key: 'avg_open', label: '均开', sort: 'desc', both: true, title: '近期活跃股开盘涨幅的平均（停在某一分钟时取 09:25 那一分钟）'},
        {key: 'avg_pct', label: '均收', sort: 'desc', both: true, title: '近期活跃股此刻涨幅的平均（有行情的才算）'},
        {key: 'zt_cnt', label: '涨停', sort: 'desc', title: '近期活跃股此刻封着涨停的只数（炸板不算）'},
        {key: 'zt_seal', label: '涨停封单', head: '涨停<br>封单', sort: 'desc', title: '封着涨停那几只的封单合计'},
        {key: 'dt_cnt', label: '跌停', sort: 'desc', title: '近期活跃股此刻封着跌停的只数'},
        {key: 'dt_seal', label: '跌停封单', head: '跌停<br>封单', sort: 'desc', title: '封着跌停那几只的封单合计'},
    ];
    var KEYS = COLS.map(function (c) { return c.key; });
    var BY_KEY = {};
    COLS.forEach(function (c) { BY_KEY[c.key] = c; });
    var KIND_ORDER = {'主线': 0, '新苗头': 1, '其他': 2};
    var KIND_COLOR = {'主线': 'RED_WINE_DARK', '新苗头': 'ORANGE_HEAVY', '其他': 'GREY_8'};
    // 阶段字色：越强越红，退潮绿（同主线周期页面的阶段口径，色值走体系色）
    var STAGE_COLOR = {'高潮': 'PURPLE_HEAVY', '主升': 'RED_HEAVY', '高位分歧': 'ORANGE_HEAVY', '分歧': 'ORANGE_HEAVY', '确认主线': 'RED_NORMAL',
                       '发酵': 'ORANGE_NORMAL', '修复': 'ORANGE_NORMAL', '萌芽': 'BLUE_HEAVY', '退潮': 'GREEN_HEAVY'};
    var HELP = '前一天研判出的主线、新苗头和还在观察的题材。\n'
        + '「近期活跃股」是这条题材昨天点名、涨停或值得接着盯的股，后面几列只算这批股。\n'
        + '点一行，左栏列出这条题材的成分股，默认看近期活跃股，也能切纯净版、开盘啦全量。';

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch];
        });
    }
    function color(name) { return window.QP && window.QP.c ? window.QP.c(name) : ''; }
    function num(v) { return v == null || v === '' || isNaN(+v) ? null : +v; }
    function mmdd(d) { return String(d || '').slice(5); }

    /** 行的选择身份：和成分股表、高亮共用（盯盘页的 conceptPick.code）。 */
    function pickCode(id) { return 'ml:' + id; }

    function loadJson(key) {
        try { return JSON.parse(window.localStorage.getItem(key)); } catch (e) { return null; }
    }
    function saveJson(key, value) {
        try {
            if (value == null) window.localStorage.removeItem(key);
            else window.localStorage.setItem(key, JSON.stringify(value));
        } catch (e) { /* 存不了只影响刷新后 */ }
    }

    function loadSort() {
        var s = loadJson(SORT_KEY);
        return s && BY_KEY[s.col] && BY_KEY[s.col].sort && (s.dir === 'asc' || s.dir === 'desc') ? s : null;
    }

    /** 列设置：{order, hidden}；存的列序对齐当前列定义（新加的列插回默认位置），题材列不能藏。 */
    function loadCols() {
        var saved = loadJson(COLS_KEY) || {};
        var CS = window.QPColumnSettings;
        var order = CS && CS.normalizeOrder ? CS.normalizeOrder(saved.order, KEYS) : KEYS.slice();
        var hidden = (Array.isArray(saved.hidden) ? saved.hidden : []).filter(function (k) { return BY_KEY[k] && !BY_KEY[k].required; });
        return {order: order, hidden: hidden};
    }

    function visibleCols(cols) {
        return cols.order.filter(function (k) { return cols.hidden.indexOf(k) < 0; });
    }

    /** 默认顺序就是接口顺序；排序时空值总在最后，同值保持默认顺序。 */
    function orderRows(rows, sort) {
        var list = (rows || []).map(function (r, i) { return {r: r, i: i}; });
        if (sort) {
            list.sort(function (a, b) {
                var va = num(a.r[sort.col]), vb = num(b.r[sort.col]);
                if (va == null && vb == null) return a.i - b.i;
                if (va == null) return 1;
                if (vb == null) return -1;
                return (sort.dir === 'asc' ? va - vb : vb - va) || a.i - b.i;
            });
        }
        return list.map(function (x) { return x.r; });
    }

    /** 各列的格子 HTML（td 整格）。 */
    function cellHtml(key, r, baseDay) {
        if (key === 'kind') {
            // 第一主线的「第一」标在类型这一列（状态列最宽，挂在那里会把表撑出中栏）
            var top = r.is_top ? '<span class="itl-ml__top" style="background:' + color('RED_WINE_DARK') + '" title="第一主线">第一</span>' : '';
            return '<td class="itl-ml__kind" style="color:' + color(KIND_COLOR[r.kind] || 'GREY_8') + '">' + esc(r.kind) + top + '</td>';
        }
        if (key === 'stage') {
            // 主线写接口给的 stage_tag：修复当天（阶段还留在分歧）写「修复」，同周期图的格子和目录；悬停照旧是阶段·子周期原文
            var text = r.kind === '主线' ? r.stage_tag || r.stage : r.alert ? '提醒' : '';
            var c = r.kind === '主线' ? STAGE_COLOR[text] || 'GREY_9' : 'RED_HEAVY';
            return '<td class="itl-ml__stage"' + (r.sub_stage ? ' title="' + esc(r.stage + '·' + r.sub_stage) + '"' : '') + '>'
                + (text ? '<span style="color:' + color(c) + '">' + esc(text) + '</span>' : '') + '</td>';
        }
        if (key === 'label') {
            var tip = (r.direction || r.label) + (r.day && baseDay && r.day !== baseDay ? '\n名单取自 ' + r.day + '（那天最后一次被点名）' : '');
            var old = r.day && baseDay && r.day !== baseDay ? '<span class="itl-ml__old">' + esc(mmdd(r.day)) + '</span>' : '';
            // 题材名打全站概念标记（只给名字）：右键「加入关注概念」，菜单按名字到开盘啦概念库找代码，找不到时按名字关注（只在龙头图生效）
            var CM = window.ConceptContextMenu;
            var attrs = CM && CM.nameAttr ? CM.nameAttr(r.label, '', '') : 'data-cn-name="' + esc(r.label) + '"';
            return '<td class="itl-wc__name" title="' + esc(tip) + '"><span ' + attrs + '>' + esc(r.label) + '</span>' + old + '</td>';
        }
        if (key === 'count') return '<td>' + (r.count == null ? '' : r.count) + '</td>';
        if (key === 'cap') {
            // 容量：亿，最多一位小数（整数不补 .0）
            var cap = num(r.cap);
            return '<td>' + (cap == null ? '' : esc(String(+(cap / 1e8).toFixed(1))) + '亿') + '</td>';
        }
        if (key === 'avg_pct' || key === 'avg_open') {
            var v = num(r[key]);
            if (v == null) return '<td></td>';
            return '<td class="' + (v > 0 ? 'itl-up' : v < 0 ? 'itl-down' : 'itl-wc__zero') + '">' + (v >= 0 ? '+' : '') + (v * 100).toFixed(2) + '%</td>';
        }
        if (key === 'zt_seal' || key === 'dt_seal') {
            // 同全站封单格（StyleUnit tsFdAmount）：涨停按封单大小紫红阶，跌停绿底
            var su = window.QP_SU && window.QP_SU.tsFdAmount;
            var cell = su && num(r[key]) ? su(r[key], {zt_dt_status: key === 'zt_seal' ? 'zt' : 'dt'}) : null;
            return cell && cell.text ? '<td><span class="itl-ml__seal" style="color:' + cell.color + ';background:' + cell.bg + '">' + esc(cell.text) + '</span></td>'
                : '<td></td>';
        }
        var n = num(r[key]);
        if (n == null) return '<td></td>';
        // 涨停、跌停数：有数字时加粗、大一号（2026-11-06 用户定），0 灰色不加粗；只数不加粗
        if (key === 'count') return '<td>' + n + '</td>';
        return '<td class="' + (n > 0 ? 'itl-ml__cnt ' + (key === 'dt_cnt' ? 'itl-down' : 'itl-up') : 'itl-wc__zero') + '">' + n + '</td>';
    }

    class MainlinePanel {
        /** opts.onPick({code, name, mainline, title, codes})：点了一行；opts.onRows(交易日参数, 行, 这份表的交易日)：换了一份表
         *  （宿主据此给成分股表配近期活跃股、在换交易日时保持选中的题材；交易日参数是「实时」时第三个参数是实际日期）；
         *  opts.isShown()：这个视图此刻是否在中栏显示；opts.repaint()：数据到了请宿主重画。 */
        constructor(opts) {
            this.opts = opts || {};
            this.tradeDate = null;
            this.live = false;
            this.active = false;
            this.asOf = null;
            this.data = null;        // {key, payload}
            this.seq = 0;
            this.sort = loadSort();
            this.cols = loadCols();
            this.debug = {};
            this.lastUrl = '';
            this.fresh = window.QPPanelFreshness.create({periodMs: LIVE_MS, marketHours: 'cn', identity: () => this._key()});
            this._onReplay = () => { if (this.tradeDate) this._load(); };
            window.addEventListener('qp:replay-change', this._onReplay);
        }

        static helpText() { return HELP; }

        _replayPoint() {
            var r = window.qpReplay;
            return r && r.enabled && r.snapshotTime ? String(r.snapshotTime) : '';
        }

        _key() { return this.tradeDate ? [this.tradeDate, this.asOf || '', this.live ? 'live' : '', this._replayPoint()].join('|') : ''; }

        _url() {
            var q = '?trade_date=' + encodeURIComponent(this.tradeDate);
            var replay = this._replayPoint();
            if (replay && !this.asOf) return URL + q + '&snapshot_time=' + encodeURIComponent(replay);
            if (this.asOf) return URL + q + '&as_of=' + encodeURIComponent(this.asOf);
            return URL + q + (this.live ? '&live=1' : '');
        }

        follow(tradeDate, live) {
            var changed = tradeDate !== this.tradeDate || !!live !== this.live;
            this.tradeDate = tradeDate;
            this.live = !!live;
            if (changed) { this.data = null; this._load(); }
            else if (this.active && this._polling() && !this.fresh.isFresh()) this._load();
            this._arm();
        }

        setAsOf(asOf) {
            asOf = asOf ? String(asOf).slice(0, 8) : null;
            if (asOf === this.asOf) return;
            this.asOf = asOf;
            if (this.tradeDate) this._load();
            this._arm();
        }

        setActive(on) {
            this.active = !!on;
            this._arm();
        }

        _polling() { return this.live && !this.asOf && !this._replayPoint(); }

        _arm() {
            if (this.active && this._polling() && this.tradeDate) this.fresh.arm(() => this._load());
            else this.fresh.disarm();
        }

        destroy() {
            this.seq += 1;
            this.fresh.disarm();
            window.removeEventListener('qp:replay-change', this._onReplay);
            this._closeCols();
            if (this.colsPop) this.colsPop.remove();
            if (this._onColsDown) window.document.removeEventListener('mousedown', this._onColsDown, true);
        }

        async _load() {
            if (!this.tradeDate || !window.QP || !window.QP.fetchJson) return;
            var seq = ++this.seq;
            var key = this._key();
            var url = this._url();
            var reuse = !!(this.data && this.data.key === key && this.lastUrl === url);
            var started = performance.now();
            var token = this.fresh.begin();
            var payload;
            try {
                payload = await window.QP.fetchJson(url, {etag: reuse});
            } catch (error) {
                this.fresh.done(token, false);
                if (seq === this.seq && !(this.data && this.data.key === key)) {
                    this.data = {key: key, payload: null, error: '主线题材取数失败，稍后自动重试'};
                    this._repaint();
                }
                return;
            }
            this.fresh.done(token, true);
            if (seq !== this.seq) return;
            if (window.QP.NOT_MODIFIED && payload === window.QP.NOT_MODIFIED) return;   // 304：没变
            this.lastUrl = url;
            this.data = {key: key, payload: payload || {rows: []}};
            this.debug = {apiMs: Math.round(performance.now() - started), url: url};
            this._repaint();
            if (this.opts.onRows) this.opts.onRows(this.tradeDate, (payload && payload.rows) || [], (payload && payload.trade_date) || null);
        }

        _repaint() {
            if (this.opts.isShown && this.opts.isShown() && this.opts.repaint) this.opts.repaint();
        }

        _payload() { return this.data && this.data.key === this._key() ? this.data.payload : null; }

        /** 标题行右侧的元信息（中栏窄，只写名单所属研判日；停在某一分钟或竞价回溯时再写时点）：[文字, 悬停说明]。 */
        meta() {
            var p = this._payload();
            if (!p) return [this.data && this.data.error ? '' : '加载中…', ''];
            var at = p.replay ? '回溯 ' + String(p.replay).slice(0, 5) : p.as_of ? String(p.as_of).slice(0, 5) : '';
            var tip = (p.base_day ? p.base_day + ' 收盘研判的名单，' : '') + (p.rows || []).length + ' 条题材；行情'
                + (p.replay ? '取竞价回溯 ' + p.replay : p.as_of ? '取 ' + p.as_of + ' 这一分钟' : p.live ? '实时，每 10 秒刷新' : '取这天收盘');
            return [(p.base_day ? mmdd(p.base_day) + ' 研判' : '') + (at ? ' · ' + at : ''), tip];
        }

        paint(body, picked) {
            var p = this._payload();
            if (!p) {
                body.innerHTML = '<div class="itl-empty">' + esc((this.data && this.data.error) || '主线题材加载中…') + '</div>';
                return;
            }
            var rows = p.rows || [];
            if (!rows.length) {
                body.innerHTML = '<div class="itl-empty">' + esc(p.base_day ? '前一个研判日没有主线、苗头或在观察的题材'
                    : '这一天之前还没有主线周期研判') + '</div>';
                return;
            }
            var cols = visibleCols(this.cols);
            var head = cols.map((k) => {
                var c = BY_KEY[k], on = this.sort && this.sort.col === k;
                var arrow = on ? (this.sort.dir === 'asc' ? ' ▲' : ' ▼') : '';
                return '<th' + (c.sort ? ' class="itl-wc__sort' + (on ? ' is-on' : '') + '" data-itl-ml-sort="' + k + '"' : '')
                    // 两个「封单」表头折成两行（静态文字），省出中栏宽度
                    + (c.title ? ' title="' + esc(c.title) + '"' : '') + '>' + (c.head || esc(c.label)) + arrow + '</th>';
            }).join('');
            var lastKind = null;
            var grouped = !this.sort;
            body.innerHTML = '<table class="itl-wc__table itl-ml__table"><thead><tr>' + head + '</tr></thead><tbody>'
                + orderRows(rows, this.sort).map((r) => {
                    var code = pickCode(r.id);
                    var cls = (code === picked ? 'is-picked' : '') + (grouped && lastKind !== null && r.kind !== lastKind ? ' itl-ml__sep' : '');
                    lastKind = r.kind;
                    return '<tr data-code="' + esc(code) + '"' + (cls.trim() ? ' class="' + cls.trim() + '"' : '') + ' title="点一下在左栏看这条题材的成分股">'
                        + cols.map(function (k) { return cellHtml(k, r, p.base_day); }).join('') + '</tr>';
                }).join('') + '</tbody></table>';
        }

        /** 中栏点击交给这里；处理了返回 true。 */
        click(event) {
            var th = event.target.closest('[data-itl-ml-sort]');
            if (th) {
                var col = th.getAttribute('data-itl-ml-sort'), def = BY_KEY[col].sort, s = this.sort;
                this.sort = !s || s.col !== col ? {col: col, dir: def}
                    : s.dir === def && BY_KEY[col].both ? {col: col, dir: def === 'desc' ? 'asc' : 'desc'} : null;
                saveJson(SORT_KEY, this.sort);
                this._repaint();
                return true;
            }
            var tr = event.target.closest('tr[data-code]');
            if (!tr) return false;
            event.preventDefault();
            var p = this._payload();
            var code = tr.getAttribute('data-code');
            var r = p && (p.rows || []).filter(function (x) { return pickCode(x.id) === code; })[0];
            if (r && this.opts.onPick) {
                this.opts.onPick({code: code, name: r.label, title: r.label, mainline: r.id, mainlineDay: r.day,
                                  codes: r.kpl && r.kpl.code ? [String(r.kpl.code)] : []});
            }
            return true;
        }

        // ── 列设置（公共 QPColumnSettings 面板，挂 body 上、贴着按钮下沿；概念区裁掉溢出，放里面会被盖住） ──

        toggleCols(btn) {
            if (!window.QPColumnSettings || !btn) return;
            if (this.colsPop && !this.colsPop.hidden) { this._closeCols(); return; }
            this.colsBtn = btn;
            this._ensureCols();
            this._renderCols();
            this.colsPop.hidden = false;
            btn.setAttribute('aria-expanded', 'true');
            var zoom = parseFloat(window.document.documentElement.style.zoom) || 1;
            var rect = btn.getBoundingClientRect();
            var maxLeft = (window.innerWidth - this.colsPop.getBoundingClientRect().width) / zoom - 8;
            this.colsPop.style.left = Math.max(8, Math.min(rect.left / zoom, maxLeft)) + 'px';
            this.colsPop.style.top = (rect.bottom / zoom + 5) + 'px';
            if (window.QPEscStack && window.QPEscStack.push) window.QPEscStack.push(this.colsPop, () => this._closeCols());
        }

        _closeCols() {
            if (!this.colsPop || this.colsPop.hidden) return;
            this.colsPop.hidden = true;
            if (this.colsBtn) this.colsBtn.setAttribute('aria-expanded', 'false');
            if (window.QPEscStack && window.QPEscStack.remove) window.QPEscStack.remove(this.colsPop);
        }

        _ensureCols() {
            if (this.colsPop) return;
            var pop = this.colsPop = window.document.createElement('div');
            pop.className = 'itl-fc-cols itl-ml-cols';
            pop.hidden = true;
            window.document.body.appendChild(pop);
            var changed = (state) => {
                this.cols = state;
                saveJson(COLS_KEY, state);
                this._renderCols();
                this._repaint();
            };
            pop.addEventListener('change', (event) => {
                var input = event.target.closest && event.target.closest('[data-itl-ml-col]');
                if (!input) return;
                var key = input.getAttribute('data-itl-ml-col');
                var hidden = this.cols.hidden.filter(function (k) { return k !== key; });
                if (!input.checked) hidden.push(key);
                changed({order: this.cols.order, hidden: hidden});
            });
            pop.addEventListener('qp-columns-move', (event) => {
                var d = event.detail || {};
                if (d.from && d.to) changed({order: window.QPColumnSettings.moveKey(this.cols.order, d.from, d.to), hidden: this.cols.hidden});
            });
            pop.addEventListener('qp-columns-reset', () => changed({order: KEYS.slice(), hidden: []}));
            this._onColsDown = (event) => {
                if (!this.colsPop || this.colsPop.hidden || pop.contains(event.target)) return;
                if (this.colsBtn && this.colsBtn.contains(event.target)) return;
                this._closeCols();
            };
            window.document.addEventListener('mousedown', this._onColsDown, true);
        }

        _renderCols() {
            var top = this.colsPop.scrollTop || 0;
            var hidden = this.cols.hidden;
            this.colsPop.innerHTML = window.QPColumnSettings.render({
                items: this.cols.order.map(function (k) {
                    return {key: k, label: BY_KEY[k].label, checked: hidden.indexOf(k) < 0, required: !!BY_KEY[k].required};
                }),
                inputAttribute: 'data-itl-ml-col',
            });
            this.colsPop.scrollTop = top;
        }

        debugInfo() {
            var p = this._payload();
            return {api_ms: this.debug.apiMs, url: this.debug.url, chart_meta: p ? p._meta || {} : {}};
        }
    }

    return {MainlinePanel: MainlinePanel, orderRows: orderRows, loadCols: loadCols, visibleCols: visibleCols, cellHtml: cellHtml,
            pickCode: pickCode, COLS: COLS, HELP: HELP};
})();
