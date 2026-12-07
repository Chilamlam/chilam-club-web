/**
 * 股指期权 · 右栏标的表下面的「成分股涨速榜」（tab_index_option.js 调用，2026-11-17 第四轮第一期，
 * 方案 docs/需求&专项/__归档_需求&专项/P0-股指盯盘第四轮-成分股涨速榜与权重异动/方案-CC.md）。
 *   - 点标的表的一行切到那只标的（选哪只记在本机 iow-members-index，没选过是科创50）：列它权重最大的 50 只成分股在所选分钟的行情；
 *     中证1000 成分太分散，列这一分钟 5 分钟贡献最大的 50 只。
 *   - 列与样式同 A股盯盘的 5 分钟涨速榜（IntradayTimelineTableStyle + StockTableRenderer），名字右边多三列；表头右边有「列设置 ▾」
 *     （io_columns.js：本表自己一份，封单、封流比、涨停时间、连板默认收起，11-17 用户定）：
 *     持仓占比（默认按它从大到小；≥5% 淡橙底加粗、2%～5% 加粗、<1% 灰字）、贡献「当日 / 5分钟」（权重 × 涨跌，单位是指数的个点；
 *     够大的加粗、再大的红绿底）、异动（11-17 第二期：这只股最近 15 分钟里的单只异动——哪一分钟、3 分钟涨跌、平常的几倍，同异动权重股表）。
 *   - 行内闪烁（11-17 第二期，io_flash.js）：这一分钟刚触发单只异动、在这只标的里权重 ≥2% 的股整行呼吸约 20 秒（涨红跌绿）；
 *     同一时刻闪得越多就是越集中的集体拉升。权重不到 2% 的不闪，只有异动格带底色。跟随最新或演练时才闪。5 分钟、1 分钟两组每只股都有数、涨跌都有（接口自己从分钟事实算，不看上没上涨速榜）。
 *   - 异动原因列同涨速榜（timeline_reasons.js）：盘中问过 AI 的用 AI 原因，其余用开盘前底稿（炒作卡主炒或纯净版方向）。
 *   - 取数 /api/index_option/members（标的 + 分钟）：标的或分钟变了才取，取的时候原表不清空；迟到的响应按序号丢弃。
 *     当天跟随最新时一分钟取一次（数据本身按分钟出）：请求不带分钟，由服务端取最后一分钟——几个在看的页面共用同一份结果，
 *     新一分钟刚出来时服务端可能先回上一分钟的，这时隔 RETRY_MS 再取一次（只补一次）；选了历史分钟、演练时按那一分钟取。
 *     接口回「还没有数据」时不记这次的键，下次重画再取（开盘前、权重表还没写时会自己好）。
 *   - hitCodes：左栏选中的事件涉及的个股，在表里淡底标出（不改行序）。
 * 排序：没点过表头时按接口给的顺序（持仓占比，中证1000 是 5 分钟贡献）；点过的记在本机（iow-members_sort）。
 */
window.IndexOptionMembers = (function () {
    'use strict';

    var API = '/api/index_option/members';
    var STORAGE_KEY = 'iow-members';
    var PICK_KEY = 'iow-members-index';
    var DEFAULT_INDEX = 'kc50';
    var INDEX_KEYS = ['cyb', 'kc50', 'zz1000', 'sz50', 'hs300'];
    var EXTRA = ['iow_weight', 'iow_contrib', 'iow_contrib_5m', 'iow_move'];
    var NUMERIC = ['iow_weight', 'iow_contrib', 'iow_contrib_5m'];
    var FLASH_WEIGHT = 2;   // 在这只标的里权重到这么多（%）的股，刚触发单只异动时整行闪；不到的只有异动格带底色
    // 持仓占比分档（%）与贡献分档（个点）：[加粗, 底色]
    var WEIGHT_BIG = 5, WEIGHT_MID = 2, WEIGHT_SMALL = 1;
    var CONTRIB_TIERS = {iow_contrib: [0.1, 0.3], iow_contrib_5m: [0.03, 0.1]};
    var RETRY_MS = 4000;   // 跟随最新时服务端先回了上一分钟的：隔这么久再取一次

    function c(name) { return window.QP && window.QP.c ? window.QP.c(name) : '#888'; }
    function esc(text) {
        return String(text === null || text === undefined ? '' : text)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function num(v) { return v === null || v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v); }
    function cell(text, color, bg, bold) { return {text: text, color: color, bg: bg || '', bold: !!bold, fontSize: null}; }

    function loadPick() {
        try {
            var saved = window.localStorage.getItem(PICK_KEY);
            return INDEX_KEYS.indexOf(saved) >= 0 ? saved : DEFAULT_INDEX;
        } catch (e) { return DEFAULT_INDEX; }
    }
    function savePick(key) {
        try { window.localStorage.setItem(PICK_KEY, key); } catch (e) { /* 存不了只影响下次打开 */ }
    }

    /** 持仓占比格：一位小数；占比大的醒目、小的灰。 */
    function weightCell(val) {
        var n = num(val);
        if (n === null) return cell('', c('GREY_8'));
        var text = n.toFixed(n >= 10 ? 1 : 2) + '%';
        if (n >= WEIGHT_BIG) return cell(text, c('BLACK'), c('ORANGE_3'), true);
        if (n >= WEIGHT_MID) return cell(text, c('BLACK'), '', true);
        return cell(text, n >= WEIGHT_SMALL ? c('GREY_9') : c('GREY_7'));
    }

    /** 贡献格（个点，带正负号两位小数）：不到加粗档只用红绿字，到了加粗，到底色档红绿底白字；几乎为 0 的灰字。 */
    function contribCell(col, val) {
        var n = num(val);
        if (n === null) return cell('', c('GREY_8'));
        var tiers = CONTRIB_TIERS[col];
        var size = Math.abs(n);
        var text = (n >= 0 ? '+' : '') + n.toFixed(2);
        if (size < 0.005) return cell(text, c('GREY_7'));
        if (size >= tiers[1]) return cell(text, c('WHITE'), c(n > 0 ? 'RED_5' : 'GREEN_6'), true);
        return cell(text, c(n > 0 ? 'RED_9' : 'GREEN_8'), '', size >= tiers[0]);
    }

    /** 异动列的排序值：按时刻（刚动的在前），同一分钟倍数大的在前；没有异动的排最后。 */
    function moveSortValue(row) {
        if (!row || !row.iow_move_minute) return null;
        var hhmm = String(row.iow_move_minute);
        return (Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))) * 100 + Math.min(num(row.iow_times) || 0, 99);
    }

    /** 涨速榜那份表格样式上加四列（名字右边）：持仓占比、贡献两列（双层表头）、异动。组件没加载好返回 null。 */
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
            HEAD_MAP: Object.assign({}, base.HEAD_MAP, {iow_weight: '持仓占比', iow_contrib: '当日', iow_contrib_5m: '5分钟', iow_move: '异动'}),
            SORTABLE: Object.assign({}, base.SORTABLE, {iow_weight: 'desc', iow_contrib: 'desc', iow_contrib_5m: 'desc', iow_move: 'desc'}),
            HEADER_GROUPS: (base.HEADER_GROUPS || []).concat([
                {label: '贡献(个点)', columns: ['iow_contrib', 'iow_contrib_5m'], bg: '', edge: '2px solid ' + c('BLACK')}]),
            headerBg: function (field) {
                if (EXTRA.indexOf(field) >= 0) return c('ORANGE_0');
                return baseHeaderBg ? baseHeaderBg(field) : '';
            },
            sortValueExtractor: function (col, val, row) {
                if (NUMERIC.indexOf(col) >= 0) return num(val);
                if (col === 'iow_move') return moveSortValue(row);
                return baseSortValue ? baseSortValue(col, val, row) : val;
            },
            renderCell: function (col, val, row) {
                if (col === 'iow_weight') return weightCell(val);
                // 异动格和异动权重股表同一个画法（哪一分钟、3 分钟涨跌、平常的几倍；最近 2 分钟内的带底色）
                if (col === 'iow_move') return window.IndexOptionMovers ? window.IndexOptionMovers.moveCell(row, at && at.minute) : cell('', c('GREY_8'));
                if (col === 'iow_contrib' || col === 'iow_contrib_5m') return contribCell(col, val);
                return baseRender(col, val, row);
            },
        });
    }

    function buildUrl(view) {
        var params = new URLSearchParams({trade_date: view.tradeDate, index: view.indexKey});
        if (view.minute && !view.followLive) params.set('minute', view.minute);
        return API + '?' + params.toString();
    }

    /** 标题后面那句规则：列的是哪些股、占多少权重、怎么排。 */
    function ruleText(data) {
        if (data.picked_by === 'contrib_5m') {
            return '成分太分散，列这一分钟 5 分钟贡献最大的 ' + data.rows.length + ' 只（共 ' + data.total + ' 只成分股）';
        }
        return '权重最大的 ' + data.rows.length + ' 只，合计占 ' + data.coverage_pct + '%，默认按持仓占比排';
    }

    /** 规则句后面的缺口说明（沪深300 等：申赎清单里凑不够一手的高价小权重股不在表里）。 */
    function gapHtml(data) {
        return data.gap_note ? '<span class="iow-muted iow-members__gap">' + esc(data.gap_note) + '</span>' : '';
    }

    class Table {
        constructor(host) {
            this.host = host;
            this.seq = 0;
            this.view = null;        // {tradeDate, indexKey, minute, hitCodes}
            this.key = null;         // 已取（或在取）的 交易日|标的|分钟
            this.data = null;
            this.renderer = null;
            this.flash = window.IndexOptionFlash ? new window.IndexOptionFlash.Tracker() : null;
            this._apiMs = null;
            this._url = '';
            this.host.innerHTML = '<div class="iow-members__head"><span class="iow-members__title">成分股涨速榜</span></div>'
                + '<div class="iow-muted iow-members__empty">点上面标的表的一行，这里列那只标的权重最大的成分股。</div>';
            var R = window.IntradayTimelineReasons;
            if (R) {
                window.document.addEventListener(R.EVENT, (event) => {
                    if (!this.host.isConnected || !this.data || !this.data.available) return;
                    if ((event.detail && event.detail.tradeDate !== this.data.trade_date) || R.popOpen(this.host)) return;
                    this._paint();
                });
            }
            if (window.IndexOptionColumns) {
                window.IndexOptionColumns.watch('members', this.host, () => this._columns(), () => this._paint());
            }
        }

        /** 本表的列设置上下文（公共组件没加载好时为 null：表照常画，没有列设置）。 */
        _columns() {
            return window.IndexOptionColumns ? window.IndexOptionColumns.context('members', styleFor(null)) : null;
        }

        _destroyRenderer() {
            if (this.renderer && this.renderer.destroy) this.renderer.destroy();
            this.renderer = null;
        }

        /**
         * 这一分钟刚触发单只异动、在这只标的里权重够大的行 → 还要闪几下（{代码: 次数}）。
         * 跟随最新或演练时才闪（view.flash），实时第一次画只记不闪；见 io_flash.js。
         */
        _flashing(data, at) {
            var F = window.IndexOptionFlash;
            if (!F || !this.flash) return {};
            var keyOf = function (row) { return [data.trade_date, data.index_key, row.code, row.iow_move_minute, row.iow_dir].join('|'); };
            var fresh = (data.rows || []).filter(function (row) {
                return row.iow_move_minute && row.iow_move_minute === at.minute && num(row.iow_weight) >= FLASH_WEIGHT;
            });
            var view = this.view || {};
            var left = this.flash.update(fresh.map(keyOf), {active: !!view.flash, live: !!view.followLive});
            var out = {};
            fresh.forEach(function (row) { if (left[keyOf(row)]) out[row.code] = {dir: row.iow_dir, left: left[keyOf(row)]}; });
            return out;
        }

        /** view：{tradeDate, indexKey, minute（HH:MM，可空）, followLive（当天跟随最新）, flash（此刻该不该闪）, hitCodes（要标出的个股代码）}。标的或分钟变了才重取。 */
        show(view) {
            var key = [view.tradeDate, view.indexKey, view.minute || ''].join('|');
            var hitChanged = !this.view || (this.view.hitCodes || []).join(',') !== (view.hitCodes || []).join(',');
            this.view = view;
            if (key === this.key) {
                if (hitChanged && this.data && this.data.available) this._paint();
                return Promise.resolve();
            }
            this.key = key;
            return this._fetch(view, key);
        }

        async _fetch(view, key, retried) {
            var seq = ++this.seq;
            var note = this.host.querySelector('[data-iow-members-state]');
            if (note) note.textContent = '加载中…';     // 原表不清空，取回来再换
            var url = buildUrl(view);
            var started = performance.now();
            var data;
            try {
                data = await window.QP.fetchJson(url, {metrics: true});
            } catch (error) {
                if (seq !== this.seq) return;
                this.key = null;                          // 下次重画再试
                var state = this.host.querySelector('[data-iow-members-state]');
                if (state) state.textContent = '取成分股失败：' + ((error && error.message) || error);
                return;
            }
            if (seq !== this.seq || key !== this.key) return;
            this.data = data;
            this._apiMs = performance.now() - started;
            this._url = url;
            this._paint();
            if (!data.available) { this.key = null; return; }   // 还没有数据：不记这次的键，下次重画再取
            // 跟随最新：服务端先回了上一分钟的那份（新的还在算），隔几秒再取一次
            var got = String(data.minute_point || '').slice(0, 5);
            if (view.followLive && view.minute && got && got < view.minute && !retried) {
                window.setTimeout(() => { if (key === this.key && seq === this.seq) this._fetch(view, key, true); }, RETRY_MS);
            }
        }

        _head(data, rest) {
            var view = this.view || {};
            var name = (data && data.index_name) || '';
            var when = data && data.minute_point ? String(data.trade_date || '').slice(5, 10) + ' ' + String(data.minute_point).slice(0, 5) : '';
            return '<div class="iow-members__head"><span class="iow-members__title" style="--iow-c:'
                + (window.IndexOptionPanels ? window.IndexOptionPanels.indexColor(view.indexKey) : '') + '">' + esc(name) + ' 成分股涨速榜</span>'
                + '<span class="iow-muted">' + esc(when) + '</span>' + (rest || '')
                + '<span class="iow-muted" data-iow-members-state></span>'
                + '<span class="iow-members__tools">' + (window.IndexOptionColumns ? window.IndexOptionColumns.controlsHtml(this._columns()) : '')
                + (window.DebugPopover ? window.DebugPopover.iconHtml({}) : '') + '</span></div>';
        }

        _paint() {
            var data = this.data;
            if (!data) return;
            this._destroyRenderer();
            if (!data.available) {
                this.host.innerHTML = this._head(data) + '<div class="iow-muted iow-members__empty">' + esc(data.note || '这一分钟没有成分股数据') + '</div>';
                return;
            }
            var at = {tradeDate: data.trade_date, minute: String(data.minute_point || '').slice(0, 5)};
            var style = styleFor(at);
            if (!style || typeof StockTableRenderer === 'undefined') {
                this.host.innerHTML = this._head(data) + '<div class="iow-muted iow-members__empty">表格组件未就绪</div>';
                return;
            }
            var started = performance.now();
            this.host.innerHTML = this._head(data, '<span class="iow-muted">' + esc(ruleText(data)) + '</span>' + gapHtml(data))
                + '<div class="iow-members__table" data-anchored-minute="' + esc(at.minute) + '"></div>';
            if (window.IndexOptionColumns) window.IndexOptionColumns.bind(this.host, this._columns());
            this._mountTable(this.host.querySelector('.iow-members__table'), style, data, at);
            if (window.DebugPopover && window.DebugPopover.attach) {
                window.DebugPopover.attach(this.host, {
                    api_ms: data._api_ms != null ? data._api_ms : this._apiMs, payload_kb: data._payload_kb,
                    render_ms: performance.now() - started, chart_meta: data._meta, url: this._url,
                });
            }
        }

        _mountTable(tableHost, style, data, at) {
            var R = window.IntradayTimelineReasons;
            var rows = data.rows || [];
            var cols = data.cols || [];
            if (R) {
                R.ensure(data.trade_date, false);
                var withReason = R.withColumn({cols: cols, rows: rows}, at);
                cols = withReason.cols;
                rows = withReason.rows;
            }
            var hits = {};
            ((this.view && this.view.hitCodes) || []).forEach(function (code) { hits[code] = true; });
            var renderer = this.renderer = new StockTableRenderer(style);
            var C = window.IndexOptionColumns;
            var F = window.IndexOptionFlash;
            var ctx = this._columns();
            var self = this;
            var paintTable = function () {
                var flashing = self._flashing(data, at);       // 每次重画重新算剩余次数（点表头排序也会重画）
                var opts = {emptyMessage: '这一分钟没有成分股行情',
                            rowAttrs: function (row) {
                                var flash = flashing[row.code];
                                return [hits[row.code] ? 'data-iow-hit="1"' : '', flash && F ? F.attrs(flash.dir, flash.left) : '']
                                    .filter(Boolean).join(' ');
                            }};
                var columnOrder = C ? C.order(ctx, cols) : null;       // 用户拖过列序才有
                if (columnOrder) opts.columnOrder = columnOrder;
                tableHost.innerHTML = renderer.buildHtml({cols: cols, rows: rows, row_count: rows.length, trade_date: data.trade_date},
                    renderer.getSort(), opts);
                if (C) C.apply(tableHost, ctx);
                if (R) R.bind(tableHost);
            };
            paintTable();
            renderer.bindSortEvents(tableHost, paintTable);
        }
    }

    return {Table: Table, loadPick: loadPick, savePick: savePick, styleFor: styleFor, weightCell: weightCell, contribCell: contribCell,
            FLASH_WEIGHT: FLASH_WEIGHT,
            buildUrl: buildUrl, ruleText: ruleText, RETRY_MS: RETRY_MS, INDEX_KEYS: INDEX_KEYS, DEFAULT_INDEX: DEFAULT_INDEX, PICK_KEY: PICK_KEY};
})();
