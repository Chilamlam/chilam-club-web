/**
 * 股指期权 · 右栏的「异动权重股」综合表（tab_index_option.js 调用，2026-11-17 第四轮，
 * 方案 docs/需求&专项/__归档_需求&专项/P0-股指盯盘第四轮-成分股涨速榜与权重异动/方案-CC.md）。
 *   - 只列此刻值得看的权重股：创业板、科创50、上证50、沪深300 里权重 ≥1% 的成分股（约 80 只的观察池）中，最近 15 分钟
 *     急拉或急杀过的（3 分钟涨跌到它自己平常的 2.5 倍且不小于 0.3%）；默认按所属ETF 归组排（用户 11-17：按 ETF 的种类划分）。
 *   - 拉升、下杀分成上下两张表（11-17 用户定）：各自一行汇总当表头——「拉升 38 只」+ 按标的数出「科创50 24 只 · 占权重 76%」，
 *     占权重最大的排最前，一眼看出主拉、主砸的是哪只；下面是这个方向的股。拉升永远在上；某个方向没有股时只留那一行汇总。
 *     点一个标的只看它的股（两张表一起筛），再点取消（不记忆）。两张表共用一份排序与列设置。
 *   - 列与样式同 5 分钟涨速榜（IntradayTimelineTableStyle + StockTableRenderer），名字右边多两列；表头右边有「列设置 ▾」
 *     （io_columns.js：本表自己一份，封单、封流比、涨停时间、连板默认收起）：
 *       所属ETF：这只股在哪几只标的里，一只一个小色块（颜色是走势图上那只标的的线色）——名字、权重、当日把那只标的拉了或拖了几个点；
 *                权重不到 1% 的色块变淡，贡献到 0.1 个点的数字加粗；一行最多两个色块，属于三只以上的折到第二行（11-17 用户定）；
 *       异动：哪一分钟、这 3 分钟涨跌多少、是平常的几倍；涨红跌绿，最近 2 分钟内的整格带底色。
 *   - 行内闪烁（11-17 第二期，io_flash.js）：这一分钟刚触发异动、最大权重 ≥2% 的股整行呼吸约 20 秒（涨红跌绿）；
 *     同一时刻闪得越多就是越集中的集体拉升。跟随最新或演练时才闪，翻看历史分钟不闪。
 *   - 取数 /api/index_option/movers（分钟）：分钟变了才取，取的时候原表不清空，迟到的响应按序号丢弃；
 *     当天跟随最新时请求不带分钟（在看的页面共用服务端同一份），服务端先回了上一分钟的隔几秒补取一次；还没有数据的下次重画再取。
 * 排序：没点过表头时按标的归组（同概念列的归类排序）——每只股归到它权重最大的那只标的，异动只数多的标的排前面，组内按权重从大到小；
 *   点「异动」表头按时刻排（刚动的在上），点「所属ETF」表头也是归组；点过的记在本机（iow-movers_sort）。
 */
window.IndexOptionMovers = (function () {
    'use strict';

    var API = '/api/index_option/movers';
    var STORAGE_KEY = 'iow-movers';
    var EXTRA = ['iow_etfs', 'iow_move'];
    var SMALL_WEIGHT = 1;      // 权重不到这么多（%）的所属标的色块变淡
    var STRONG_CONTRIB = 0.1;  // 贡献到这么多个点的数字加粗
    var FRESH_MINUTES = 2;     // 异动在最近这么多分钟内的，异动格带底色
    var RETRY_MS = 4000;
    var ETFS_PER_LINE = 2;     // 所属ETF 格里一行最多几个色块
    var FLASH_WEIGHT = 2;      // 最大的那个权重到这么多（%）的股，刚触发异动时整行闪；不到的只有异动格带底色

    function c(name) { return window.QP && window.QP.c ? window.QP.c(name) : '#888'; }
    function esc(text) {
        return String(text === null || text === undefined ? '' : text)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function num(v) { return v === null || v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v); }
    function indexColor(key) { return window.IndexOptionPanels ? window.IndexOptionPanels.indexColor(key) : '#888'; }
    function minutesOf(hhmm) { return Number(String(hhmm).slice(0, 2)) * 60 + Number(String(hhmm).slice(3, 5)); }
    function signed(n, digits) { return (n >= 0 ? '+' : '') + n.toFixed(digits); }

    /** 所属ETF 格：一只标的一个色块「名字 权重 贡献」；一行最多 ETFS_PER_LINE 个，多的折到下一行。 */
    function etfCell(tags) {
        var chips = (tags || []).map(function (tag) {
            var contrib = num(tag.contrib);
            var tone = contrib === null ? '' : (contrib > 0 ? ' iow-up' : (contrib < 0 ? ' iow-down' : ''));
            var value = contrib === null ? '' : '<small class="iow-etf__c' + tone + (Math.abs(contrib) >= STRONG_CONTRIB ? ' is-strong' : '') + '">'
                + signed(contrib, 2) + '</small>';
            return '<span class="iow-etf' + (tag.weight < SMALL_WEIGHT ? ' is-small' : '') + '" style="--iow-c:' + indexColor(tag.key) + '"'
                + ' title="' + esc(tag.name + '：权重 ' + tag.weight.toFixed(2) + '%' + (contrib === null ? '' : '，当日贡献 ' + signed(contrib, 2) + ' 个点')) + '">'
                + esc(tag.name) + ' <b>' + tag.weight.toFixed(tag.weight >= 10 ? 1 : 2) + '%</b>' + value + '</span>';
        });
        var lines = [];
        for (var i = 0; i < chips.length; i += ETFS_PER_LINE) {
            lines.push('<span class="iow-etfs__line">' + chips.slice(i, i + ETFS_PER_LINE).join('') + '</span>');
        }
        return {text: '<span class="iow-etfs">' + lines.join('') + '</span>', color: c('GREY_9'), bg: '', bold: false, fontSize: null, align: 'left'};
    }

    /** 异动格：「11:00 +1.32% 2.9倍」；``at`` 是这张表的分钟（HH:MM），最近 FRESH_MINUTES 分钟内的带底色。 */
    function moveCell(row, at) {
        var move = num(row && row.iow_move);
        if (move === null) return {text: '', color: c('GREY_8'), bg: '', bold: false, fontSize: null};
        var up = move > 0;
        var fresh = at && row.iow_move_minute && minutesOf(at) - minutesOf(row.iow_move_minute) < FRESH_MINUTES;
        var text = esc(row.iow_move_minute || '') + ' <b>' + signed(move, 2) + '%</b> ' + (num(row.iow_times) === null ? '' : Number(row.iow_times).toFixed(1) + '倍');
        if (fresh) return {text: text, color: c('WHITE'), bg: c(up ? 'RED_5' : 'GREEN_6'), bold: false, fontSize: null};
        return {text: text, color: c(up ? 'RED_9' : 'GREEN_8'), bg: '', bold: false, fontSize: null};
    }

    function styleFor(at) {
        var T = window.IntradayTimelineTableStyle;
        var base = T ? T.build({interval_pct_chg: '涨'}, STORAGE_KEY, at) : null;
        if (!base) return null;
        var order = base.COL_ORDER.filter(function (col) { return EXTRA.indexOf(col) < 0; });
        var i = order.indexOf('name');
        order.splice.apply(order, [i < 0 ? 0 : i + 1, 0].concat(EXTRA));
        var baseRender = base.renderCell;
        var baseSortValue = base.sortValueExtractor;
        var baseHeaderBg = base.headerBg;
        return Object.assign({}, base, {
            COL_ORDER: order,
            HEAD_MAP: Object.assign({}, base.HEAD_MAP, {iow_etfs: '所属ETF', iow_move: '异动'}),
            SORTABLE: Object.assign({}, base.SORTABLE, {iow_etfs: 'desc', iow_move: 'desc'}),
            headerBg: function (field) {
                if (EXTRA.indexOf(field) >= 0) return c('ORANGE_0');
                return baseHeaderBg ? baseHeaderBg(field) : '';
            },
            // 所属ETF 按标的归组排（_mountTables 给每行算好的 _iowGroup：只数多的组在前、组内按权重）；异动按时刻排（同一分钟倍数大的在前）
            sortValueExtractor: function (col, val, row) {
                if (col === 'iow_etfs') return row ? (row._iowGroup != null ? row._iowGroup : num(row.iow_weight)) : null;
                if (col === 'iow_move') return row && row.iow_move_minute ? minutesOf(row.iow_move_minute) * 100 + Math.min(num(row.iow_times) || 0, 99) : null;
                return baseSortValue ? baseSortValue(col, val, row) : val;
            },
            renderCell: function (col, val, row) {
                if (col === 'iow_etfs') return etfCell(val);
                if (col === 'iow_move') return moveCell(row, at && at.minute);
                return baseRender(col, val, row);
            },
        });
    }

    var GROUP_ORDER = ['kc50', 'cyb', 'sz50', 'hs300'];

    /**
     * 给每行算「所属ETF」表头的排序值：每只股归到它权重最大的那只标的，这张表（拉升或下杀）里只数多的标的排前面
     * （只数一样按 GROUP_ORDER），组内按权重从大到小。返回新行（不改接口给的行）。
     */
    function withGroups(rows) {
        var main = function (row) { return ((row.iow_etfs || [])[0] || {}).key || ''; };
        var count = {};
        rows.forEach(function (row) { count[main(row)] = (count[main(row)] || 0) + 1; });
        return rows.map(function (row) {
            var key = main(row);
            var order = GROUP_ORDER.indexOf(key);
            return Object.assign({}, row, {_iowGroup: count[key] * 1e6 + (GROUP_ORDER.length - (order < 0 ? GROUP_ORDER.length : order)) * 1e4
                + Math.min(num(row.iow_weight) || 0, 9999)});
        });
    }

    function buildUrl(view) {
        var params = new URLSearchParams({trade_date: view.tradeDate});
        if (view.minute && !view.followLive) params.set('minute', view.minute);
        return API + '?' + params.toString();
    }

    /** 汇总条的一行：「拉升 38 只」+ 各标的色块（只数、占权重），点色块只看那只标的。 */
    function summaryLine(label, side, tone, filter) {
        var chips = (side.by_index || []).map(function (item) {
            return '<button type="button" class="iow-sum__chip' + (filter === item.key ? ' is-on' : '') + '" data-iow-etf-filter="' + esc(item.key) + '"'
                + ' style="--iow-c:' + indexColor(item.key) + '" aria-pressed="' + (filter === item.key ? 'true' : 'false') + '"'
                + ' title="这几只在' + esc(item.name) + '里权重都到 1%，合计占它 ' + item.weight + '%；点一下只看' + esc(item.name) + '的">'
                + esc(item.name) + ' <b>' + item.count + '</b> 只<small>占权重 ' + item.weight + '%</small></button>';
        }).join('');
        return '<div class="iow-sum__line"><span class="iow-sum__k iow-sum__k--' + tone + '">' + label + ' <b>' + side.count + '</b> 只</span>'
            + (chips || '<span class="iow-muted">—</span>') + '</div>';
    }

    var SIDES = [{key: 'up', label: '拉升', sign: 1}, {key: 'down', label: '下杀', sign: -1}];

    function sideOf(data, key) {
        return ((data.summary || {})[key]) || {count: 0, by_index: []};
    }

    function ruleText(data) {
        return '四只标的里权重 ≥1% 的 ' + data.pool_size + ' 只股中，最近 ' + data.window + ' 分钟急拉或急杀过的（3 分钟涨跌到自己平常的 2.5 倍），按所属ETF 归组';
    }

    class Table {
        constructor(host) {
            this.host = host;
            this.seq = 0;
            this.view = null;       // {tradeDate, minute, followLive}
            this.key = null;
            this.data = null;
            this.filter = null;     // 只看哪只标的（null 全部）
            this.renderers = [];    // 拉升、下杀各一张表
            this.flash = window.IndexOptionFlash ? new window.IndexOptionFlash.Tracker() : null;
            this._apiMs = null;
            this._url = '';
            this.host.innerHTML = '<div class="iow-members__head"><span class="iow-members__title">异动权重股</span></div>'
                + '<div class="iow-muted iow-members__empty">加载中…</div>';
            this.host.addEventListener('click', (event) => {
                var chip = event.target.closest('[data-iow-etf-filter]');
                if (!chip || !this.host.contains(chip)) return;
                var key = chip.getAttribute('data-iow-etf-filter');
                this.filter = this.filter === key ? null : key;
                this._paint();
            });
            var R = window.IntradayTimelineReasons;
            if (R) {
                window.document.addEventListener(R.EVENT, (event) => {
                    if (!this.host.isConnected || this.host.hidden || !this.data || !this.data.available) return;
                    if ((event.detail && event.detail.tradeDate !== this.data.trade_date) || R.popOpen(this.host)) return;
                    this._paint();
                });
            }
            if (window.IndexOptionColumns) {
                window.IndexOptionColumns.watch('movers', this.host, () => this._columns(), () => this._paint());
            }
        }

        /** 本表的列设置上下文（公共组件没加载好时为 null：表照常画，没有列设置）。 */
        _columns() {
            return window.IndexOptionColumns ? window.IndexOptionColumns.context('movers', styleFor(null)) : null;
        }

        _destroyRenderer() {
            this.renderers.forEach(function (renderer) { if (renderer && renderer.destroy) renderer.destroy(); });
            this.renderers = [];
        }

        /** 这一分钟刚触发异动、权重够大的行 → 还要闪几下（{代码: 次数}）；跟随最新或演练时才闪，实时第一次画只记不闪（io_flash.js）。 */
        _flashing(data, at) {
            var F = window.IndexOptionFlash;
            if (!F || !this.flash) return {};
            var keyOf = function (row) { return [data.trade_date, row.code, row.iow_move_minute, row.iow_dir].join('|'); };
            var fresh = (data.rows || []).filter(function (row) {
                return row.iow_move_minute && row.iow_move_minute === at.minute && num(row.iow_weight) >= FLASH_WEIGHT;
            });
            var view = this.view || {};
            var left = this.flash.update(fresh.map(keyOf), {active: !!view.flash, live: !!view.followLive});
            var out = {};
            fresh.forEach(function (row) { if (left[keyOf(row)]) out[row.code] = left[keyOf(row)]; });
            return out;
        }

        /** view：{tradeDate, minute（HH:MM）, followLive（当天跟随最新）, flash（此刻该不该闪）}。分钟变了才重取。 */
        show(view) {
            var key = [view.tradeDate, view.minute || ''].join('|');
            this.view = view;
            if (key === this.key) return Promise.resolve();
            this.key = key;
            return this._fetch(view, key);
        }

        async _fetch(view, key, retried) {
            var seq = ++this.seq;
            var note = this.host.querySelector('[data-iow-members-state]');
            if (note) note.textContent = '加载中…';
            var url = buildUrl(view);
            var started = performance.now();
            var data;
            try {
                data = await window.QP.fetchJson(url, {metrics: true});
            } catch (error) {
                if (seq !== this.seq) return;
                this.key = null;
                var state = this.host.querySelector('[data-iow-members-state]');
                if (state) state.textContent = '取异动权重股失败：' + ((error && error.message) || error);
                return;
            }
            if (seq !== this.seq || key !== this.key) return;
            this.data = data;
            this._apiMs = performance.now() - started;
            this._url = url;
            this._paint();
            if (!data.available) { this.key = null; return; }
            var got = String(data.minute_point || '').slice(0, 5);
            if (view.followLive && view.minute && got && got < view.minute && !retried) {
                window.setTimeout(() => { if (key === this.key && seq === this.seq) this._fetch(view, key, true); }, RETRY_MS);
            }
        }

        /**
         * 表头一行：标题、选股规则的问号（2026-12-02 用户定：原来标题右边那句规则太长，把「列设置」挤到第二行，收进问号）、分钟、
         * 加载状态，最右边列设置与调试图标。``rule`` 是问号里的规则说明（没有数据时不出问号）。
         */
        _head(data, rule) {
            var when = data && data.minute_point ? String(data.trade_date || '').slice(5, 10) + ' ' + String(data.minute_point).slice(0, 5) : '';
            return '<div class="iow-members__head"><span class="iow-members__title">异动权重股</span>'
                + (rule ? '<button type="button" class="qp-help-toggle" data-qp-help data-qp-help-text="' + esc(rule) + '"'
                    + ' data-qp-help-width="360" aria-label="查看异动权重股怎么选">?</button>' : '')
                + '<span class="iow-muted">' + esc(when) + '</span>'
                + '<span class="iow-muted" data-iow-members-state></span>'
                + '<span class="iow-members__tools">' + (window.IndexOptionColumns ? window.IndexOptionColumns.controlsHtml(this._columns()) : '')
                + (window.DebugPopover ? window.DebugPopover.iconHtml({}) : '') + '</span></div>';
        }

        /** 盘中每分钟整块重画：把上一版已绑好的问号原样搬进新表头（开着的说明不被刷新关掉），说明换成这一版的；第一次画时绑定。 */
        _keepHelp(oldHelp) {
            var slot = this.host.querySelector('.iow-members__head [data-qp-help-text]');
            if (!slot) return;
            if (oldHelp) {
                oldHelp.setAttribute('data-qp-help-text', slot.getAttribute('data-qp-help-text'));
                slot.replaceWith(oldHelp);
            } else if (window.HelpPopover && window.HelpPopover.bind) {
                window.HelpPopover.bind(slot.parentNode);
            }
        }

        _rows() {
            var rows = (this.data && this.data.rows) || [];
            var filter = this.filter;
            if (!filter) return rows;
            return rows.filter(function (row) {
                return (row.iow_etfs || []).some(function (tag) { return tag.key === filter && tag.weight >= SMALL_WEIGHT; });
            });
        }

        _paint() {
            var data = this.data;
            if (!data) return;
            this._destroyRenderer();
            if (!data.available) {
                this.host.innerHTML = this._head(data) + '<div class="iow-muted iow-members__empty">' + esc(data.note || '这一分钟没有数据') + '</div>';
                return;
            }
            // 筛的那只标的这一分钟已经没有异动股了：取消筛选，免得空着
            if (this.filter && !this._rows().length) this.filter = null;
            var rows = this._rows();
            var filter = this.filter;
            var at = {tradeDate: data.trade_date, minute: String(data.minute_point || '').slice(0, 5)};
            var style = styleFor(at);
            var ready = !!style && typeof StockTableRenderer !== 'undefined';
            var started = performance.now();
            // 拉升、下杀各一块：一行汇总当表头，下面是这个方向的表；拉升永远在上
            var blocks = SIDES.map(function (side) {
                var mine = rows.filter(function (row) { return (row.iow_dir > 0 ? 1 : -1) === side.sign; });
                var body = !mine.length ? ''
                    : (ready ? '<div class="iow-members__table" data-iow-side="' + side.key + '" data-anchored-minute="' + esc(at.minute) + '"></div>'
                        : '<div class="iow-muted iow-members__empty">表格组件未就绪</div>');
                return '<div class="iow-side iow-side--' + side.key + '">' + summaryLine(side.label, sideOf(data, side.key), side.key, filter) + body + '</div>';
            }).join('');
            var oldHelp = this.host.querySelector('.iow-members__head [data-qp-help-text]');
            this.host.innerHTML = this._head(data, ruleText(data)) + blocks
                + (rows.length ? '' : '<div class="iow-muted iow-members__empty">最近 ' + data.window + ' 分钟没有权重股异动</div>');
            this._keepHelp(oldHelp);
            if (window.IndexOptionColumns) window.IndexOptionColumns.bind(this.host, this._columns());
            if (!ready || !rows.length) return;
            this._mountTables(style, data, rows, at);
            if (window.DebugPopover && window.DebugPopover.attach) {
                window.DebugPopover.attach(this.host, {
                    api_ms: data._api_ms != null ? data._api_ms : this._apiMs, payload_kb: data._payload_kb,
                    render_ms: performance.now() - started, chart_meta: data._meta, url: this._url,
                });
            }
        }

        /** 画拉升、下杀两张表：同一份排序（存本机）与列设置；点任一张的表头，两张一起按新排序重画。 */
        _mountTables(style, data, rows, at) {
            var R = window.IntradayTimelineReasons;
            var C = window.IndexOptionColumns;
            var ctx = this._columns();
            var cols = data.cols || [];
            if (R) {
                R.ensure(data.trade_date, false);
                var withReason = R.withColumn({cols: cols, rows: rows}, at);
                cols = withReason.cols;
                rows = withReason.rows;
            }
            var host = this.host;
            var tables = SIDES.map(function (side) {
                var tableHost = host.querySelector('[data-iow-side="' + side.key + '"]');
                if (!tableHost) return null;
                // 没点过表头时的默认顺序：这个方向的股按标的归组（只数多的标的在前、组内按权重）
                var mine = withGroups(rows.filter(function (row) { return (row.iow_dir > 0 ? 1 : -1) === side.sign; }))
                    .sort(function (a, b) { return b._iowGroup - a._iowGroup; });
                return {host: tableHost, renderer: new StockTableRenderer(style), rows: mine};
            }).filter(Boolean);
            this.renderers = tables.map(function (t) { return t.renderer; });
            var F = window.IndexOptionFlash;
            var self = this;
            var paintAll = function () {
                var flashing = self._flashing(data, at);       // 每次重画重新算剩余次数
                tables.forEach(function (t) {
                    var opts = {emptyMessage: '最近没有权重股异动',
                                rowAttrs: function (row) {
                                    return 'data-iow-dir="' + (row.iow_dir > 0 ? 'up' : 'down') + '"'
                                        + (flashing[row.code] && F ? ' ' + F.attrs(row.iow_dir, flashing[row.code]) : '');
                                }};
                    var columnOrder = C ? C.order(ctx, cols) : null;
                    if (columnOrder) opts.columnOrder = columnOrder;
                    t.host.innerHTML = t.renderer.buildHtml({cols: cols, rows: t.rows, row_count: t.rows.length, trade_date: data.trade_date},
                        t.renderer.getSort(), opts);
                    if (C) C.apply(t.host, ctx);
                    if (R) R.bind(t.host);
                });
            };
            paintAll();
            tables.forEach(function (t) { t.renderer.bindSortEvents(t.host, paintAll); });
        }
    }

    return {Table: Table, styleFor: styleFor, withGroups: withGroups, etfCell: etfCell, moveCell: moveCell, buildUrl: buildUrl,
            ruleText: ruleText, summaryLine: summaryLine, RETRY_MS: RETRY_MS};
})();
