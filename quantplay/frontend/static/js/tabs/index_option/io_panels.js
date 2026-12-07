/**
 * 股指期权 · 标的表（tab_index_option.js 调用，放在页面最右）：五只期权标的一行一只（10-26 加沪深300），都按所选分钟取值。
 *   列（11-03 用户定顺序）：个股贡献在最左（申赎清单权重 × 个股当日涨跌，把指数拖了、拉了几个点，每边列前几只；
 *   中证1000 成分分散，列推手方向的贡献；股名点开 K 线弹窗；这只标的里影响最大、到 0.5 个点的那个贡献数字加粗；表头问号讲怎么读）、标的（表头蓝底、整列极淡蓝底，一眼找到；名字用线的颜色，标最弱、最强；
 *   最强的也在跌时写「相对抗跌」，最弱的也在涨时写「相对滞涨」）、当日、5 分钟、15 分钟（5 分钟量能 11-03 去掉）、箱体位置（10:30～11:30 对开盘 60 分钟区间、之后对上午箱体；跌破、突破写哪一分钟）、权重拖累（加权 − 等权）、近月平值期权的剩余天
 *   （一只标的有 ETF 期权和股指期权两种时写「14天/2天」，杠杆、隐波也上下两行同一顺序）、认购与认沽的有效杠杆和今日涨跌、隐波。
 *   个股贡献 11-03 起取代原来固定的权重篮子 + 前两大权重股。最弱且下跌的那只认沽格、最强且上涨的那只认购格底色标出，对应"优先做哪只"。
 *   数字列点表头排序：降序 → 升序 → 取消（``sort`` 由 Tab 存本机）；两种期权的标的按第一种排。
 *   表按内容自然宽度排、不被右栏拉宽；同一交易日内列宽只增不减（11-09 用户定，见 holdColumnWidths）。
 *   点一行（11-17 第四轮）：下面的成分股涨速榜切到这只标的，这一行标出；点股名、表头、问号不算。
 * 另导出 typeTitle：事件类型 + 方向 → 卡片和色带上的短标题（事件流、走势图共用）；sensitivity：推手方向每动 1% 各期权约动多少
 * （走势图悬停与右栏方向事件共用）。
 * 涨红跌绿；颜色只经 QP.c 取。
 */
window.IndexOptionPanels = (function () {
    'use strict';

    function esc(text) {
        return String(text === null || text === undefined ? '' : text)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function c(name) { return window.QP && QP.c ? QP.c(name) : '#888'; }
    function signed(v, digits) {
        if (v === null || v === undefined || isNaN(v)) return '—';
        return (v > 0 ? '+' : '') + v.toFixed(digits === undefined ? 2 : digits) + '%';
    }
    function tone(v) { return v > 0 ? 'iow-up' : (v < 0 ? 'iow-down' : ''); }
    function pctSpan(v, digits) { return '<span class="' + tone(v) + '">' + signed(v, digits) + '</span>'; }
    function at(series, i) { return series && i >= 0 && i < series.length && series[i] !== undefined ? series[i] : null; }
    function diff(series, i, span) {
        var a = at(series, i - span), b = at(series, i);
        return a === null || b === null ? null : b - a;
    }
    function indexColor(key) {
        var colors = window.IndexOptionChart ? window.IndexOptionChart.INDEX_COLORS : {};
        return c(colors[key] || 'GREY_9');
    }

    var TITLES = {
        idx_burst: ['放量急拉', '放量急杀'], idx_hint: ['拉升苗头', '下杀苗头'], idx_trend: ['持续上涨', '持续下跌'],
        idx_overheat: ['过热', '过热'], idx_grind_down: ['缩量阴跌', '缩量阴跌'], weight_drag: ['权重托举', '权重拖累'],
        weight_drag_noon: ['午间托举', '午间拖累'], box_break: ['突破箱顶', '跌破箱底'], orb_break: ['突破开盘区间', '跌破开盘区间'], group_burst: ['集体急拉', '集体急杀'],
        group_trend: ['稳步上涨', '稳步下跌'], basket_move: ['成批急拉', '成批急杀'], weight_stock_move: ['急拉', '急杀'],
        weight_batch: ['集体拉升', '集体下杀'],
        us_lead: ['外盘急拉', '外盘急跌'], us_lunch: ['午休外盘走强', '午休外盘走弱'], news: ['快讯 · 利好', '快讯 · 利空'],
        read: ['三问结论', '三问结论'], dir_burst: ['方向急拉', '方向急跌'], dir_trend: ['方向稳步上涨', '方向稳步下跌'],
        idx_breakout: ['向上突破盘整', '跌破盘整'], idx_new_extreme: ['日内新高', '日内新低'],
        etf_team: ['宽基放量·在拉', '宽基放量·在压'], noon_brief: ['午后提示·偏多', '午后提示·偏空'],
        dir_flash: ['方向快讯·急拉', '方向快讯·急跌'],
        weight_gap: ['权重股利空', '权重股利空'], vwap_pm: ['下午冲离均价线', '下午跌离均价线'],
        idx_pulse: ['拉升苗头·秒级', '下杀苗头·秒级'], idx_surge: ['持续放量拉升', '持续放量下杀'],
    };
    /** 方向为 0 时的标题（快讯中性、宽基放量时价格没动、午后提示方向不明）。 */
    var FLAT_TITLES = {news: '快讯', etf_team: '宽基放量', noon_brief: '午后提示'};

    function typeTitle(type, direction) {
        var pair = TITLES[type];
        if (!pair) return type;
        if (!direction && FLAT_TITLES[type]) return FLAT_TITLES[type];
        return direction < 0 ? pair[1] : pair[0];
    }

    /**
     * 推手方向的期权敏感度："这个方向每动 1%，各期权近月平值约动多少 %" = 方向在该标的里的权重 × 当时的有效杠杆
     * （涨看认购、跌看认沽；杠杆取 ``options`` 里这只标的的近月行，ETF 期权与股指期权都有时各一行）。
     * 返回按敏感度降序的 [{key, label, weight, eff, sens, side}]；没有权重或期权数据的标的不出。
     */
    function sensitivity(dir, options, direction) {
        var side = direction < 0 ? 'put' : 'call';
        var out = [];
        Object.keys((dir && dir.weights) || {}).forEach(function (key) {
            var w = dir.weights[key];
            if (w === null || w === undefined) return;
            (options || []).filter(function (r) { return r.key === key && r.scope === 'near'; }).forEach(function (r) {
                var eff = r[side] ? r[side].eff : null;
                if (eff === null || eff === undefined) return;
                out.push({key: key, label: r.label, weight: w, eff: eff, sens: w / 100 * eff, side: side});
            });
        });
        return out.sort(function (a, b) { return b.sens - a.sens; });
    }

    /** 敏感度的一行文字：``创业板ETF认沽 6.6%``。 */
    function sensText(x) { return x.label + (x.side === 'put' ? '认沽' : '认购') + ' ' + x.sens.toFixed(1) + '%'; }

    /** 箱体列：10:30～11:30 看开盘 60 分钟区间，11:30 以后看上午箱体。 */
    function boxCell(item, i, minute, breaks) {
        var v = at(item.pct, i);
        if (minute >= '10:30' && minute <= '11:30' && item.orb && v !== null) {
            var o = item.orb, b = o['break'];
            var tip = ' title="开盘区间 = 09:31～10:30 的高低点 ' + signed(o.lo) + ' ～ ' + signed(o.hi) + '"';
            if (b && b.minute <= minute && (v < o.lo || v > o.hi)) {
                return '<span' + tip + '><b class="' + (v < o.lo ? 'iow-down">跌破' : 'iow-up">突破') + '开盘区间</b> ' + esc(b.minute) + '</span>';
            }
            return '<span' + tip + '>开盘区间内 · 离底 ' + (v - o.lo).toFixed(2) + '%</span>';
        }
        if (!item.box || minute <= '11:30') {
            return '<span class="iow-muted" title="10:30 起看开盘 60 分钟区间（09:31～10:30 的高低点），11:30 起看上午箱体（09:35～11:30）">—</span>';
        }
        if (v === null) return '';
        var lo = item.box[0], hi = item.box[1];
        var broke = breaks[item.key] || {};
        var range = ' title="上午箱体 ' + signed(lo) + ' ～ ' + signed(hi) + '"';
        if (v < lo) return '<span' + range + '><b class="iow-down">跌破箱底</b> ' + esc(broke[-1] || '') + '</span>';
        if (v > hi) return '<span' + range + '><b class="iow-up">突破箱顶</b> ' + esc(broke[1] || '') + '</span>';
        return '<span' + range + '>箱内 · 离底 ' + (v - lo).toFixed(2) + '%</span>';
    }

    /** 个股贡献列的门槛：贡献绝对值到这么多个点才列（与计算端 ``config.STOCK_CONTRIB_MIN`` 一致，计算端只为到过它的股建贡献行）。 */
    var CONTRIB_MIN = 0.1;
    /** 每边在格子里最多列几只：科创50 普跌日同一分钟能有十几只到 0.1 个点；列 3 只这一列宽约 600 像素、把整张表撑宽，
     *  2 只和原来「篮子 + 两只权重股」差不多宽。多出来的写「共 N 个」，悬停列出全部。 */
    var SHOW_PER_SIDE = 2;
    /** 成分分散、改列推手方向贡献的标的（与计算端 ``config.UNDERLYINGS`` 里 ``weights`` 为 False 的一致）。 */
    var DIRECTION_ONLY = {zz1000: true};
    /** 这只标的里贡献绝对值最大的那一个（不分拖、托）到这么多个点时，它的贡献数字加粗（11-03 用户定）。 */
    var STRONG_CONTRIB = 0.5;
    /** 「个股贡献」表头问号的说明（静态文案，经 HelpPopover 的 htmlByKey 通道）。 */
    var CONTRIB_HELP_KEY = 'iow-contrib-info';
    var CONTRIB_HELP_HTML = '<div class="qp-help-title">个股贡献</div>'
        + '<div class="qp-help-list">'
        + '<div class="qp-help-item"><span class="qp-help-key">拖 / 托</span><span class="qp-help-desc">把指数往下拖 / 往上托的股</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">百分比</span><span class="qp-help-desc">这只股今天涨跌多少</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">后面的数</span><span class="qp-help-desc">它让指数涨跌了几个点（权重 × 涨跌），能直接和指数涨跌比</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">粗体</span><span class="qp-help-desc">这只指数里影响最大、且到 0.5 个点的那只</span></div>'
        + '</div>'
        + '<div class="qp-help-note">例：中际旭创 −12.7% −1.41，就是它跌 12.7%、把创业板拖低 1.41 个点。</div>';

    function points(v) { return (v > 0 ? '+' : '') + v.toFixed(2); }

    /** 个股名字按全站板块规则上色（``QP_SU.nameColor``：主板黑、创业板粉、科创板蓝、北交所橙），点名字打开全站个股 K 线弹窗
     *  （``stock-name-link``，弹窗按格子上的 ``data-anchored-date`` / ``data-anchored-minute`` 取看板这天、在分时上标出所选分钟）；
     *  推手方向没有代码，不上色、不可点。 */
    function contribName(x) {
        if (!x.code) return esc(x.name);
        var color = window.QP_SU && QP_SU.nameColor ? QP_SU.nameColor(x.code) : '';
        return '<span class="stock-name-link" data-stock-code="' + esc(x.code) + '" data-stock-name="' + esc(x.name) + '"'
            + (color ? ' style="color:' + color + '"' : '') + '>' + esc(x.name) + '</span>';
    }

    /** 所选分钟这只标的的贡献项 [{name, code, c: 贡献（个点）, p: 个股当日涨跌或 null}]：个股贡献，中证1000 用推手方向贡献（没有代码）。 */
    function contribItems(data, key, i) {
        if (DIRECTION_ONLY[key]) {
            var dirName = {};
            (data.directions || []).forEach(function (d) { dirName[d.key] = d.name; });
            return (data.contribs || []).filter(function (x) { return x.index === key; })
                .map(function (x) { return {name: dirName[x.direction] || x.name, c: at(x.pct, i), p: null}; });
        }
        return (data.stock_contribs || []).filter(function (x) { return x.index === key; })
            .map(function (x) { return {name: x.name, code: x.code, c: at(x.pct, i), p: at(x.stock, i)}; });
    }

    /** 个股贡献格：拖累、托举各一行（指数在涨时托举在上），每行列前 SHOW_PER_SIDE 只「名字 个股涨跌 贡献」，悬停看全部。 */
    function weightCell(data, key, i, v, minute) {
        var what = DIRECTION_ONLY[key] ? '推手方向' : '个股';
        var source = DIRECTION_ONLY[key] ? (data.contribs || []).filter(function (x) { return x.index === key; }) : (data.stock_contribs || []);
        if (!source.length) {      // 没回补个股贡献的日子；推手方向 07-14 起才有
            return '<td class="iow-l iow-weights iow-muted" title="这一天没有' + what + '贡献数据">—</td>';
        }
        var all = contribItems(data, key, i).filter(function (x) { return x.c !== null && Math.abs(x.c) >= CONTRIB_MIN; });
        var top = all.reduce(function (best, x) { return !best || Math.abs(x.c) > Math.abs(best.c) ? x : best; }, null);
        if (top && Math.abs(top.c) < STRONG_CONTRIB) top = null;
        var sides = [['拖', all.filter(function (x) { return x.c < 0; }).sort(function (a, b) { return a.c - b.c; })],
                     ['托', all.filter(function (x) { return x.c > 0; }).sort(function (a, b) { return b.c - a.c; })]];
        if (v !== null && v > 0) sides.reverse();
        var tip = [what + '对指数的贡献 = 权重 × 当日涨跌，单位个点（格子里的小字），只列到 ' + CONTRIB_MIN + ' 个点的'
            + (DIRECTION_ONLY[key] ? '；中证1000 成分分散，单只个股很少到这个数，改列推手方向' : '')];
        var lines = sides.filter(function (s) { return s[1].length; }).map(function (s) {
            tip.push((s[0] === '拖' ? '拖累' : '托举') + ' ' + s[1].length + ' 个：' + s[1].map(function (x) {
                return x.name + (x.p === null ? '' : ' ' + signed(x.p, 1)) + ' ' + points(x.c);
            }).join('、'));
            var shown = s[1].slice(0, SHOW_PER_SIDE).map(function (x) {
                var num = x === top ? '<b>' + points(x.c) + '</b>' : points(x.c);
                return contribName(x) + (x.p === null ? '' : ' ' + pctSpan(x.p, 1)) + '<small class="' + tone(x.c) + '">' + num + '</small>';
            });
            var more = s[1].length > SHOW_PER_SIDE ? '<span class="iow-muted"> 共' + s[1].length + '个</span>' : '';
            return '<span class="iow-muted">' + s[0] + '</span> ' + shown.join('<span class="iow-sep">·</span>') + more;
        });
        var anchor = (data.trade_date ? ' data-anchored-date="' + esc(data.trade_date) + '"' : '')
            + (minute ? ' data-anchored-minute="' + esc(minute) + '"' : '');
        return '<td class="iow-l iow-weights"' + anchor + ' title="' + esc(tip.join('\n')) + '">'
            + (lines.length ? lines.join('<br>') : '<span class="iow-muted">' + what + '贡献都不到 ' + CONTRIB_MIN + ' 个点</span>') + '</td>';
    }

    function legs(near, side, hot) {
        return '<td class="iow-num iow-legs' + (hot ? ' iow-num--' + hot : '') + '">' + near.map(function (r) {
            var leg = r[side];
            if (!leg || leg.eff === null || leg.eff === undefined) return '—';
            return '<span title="' + esc(leg.name) + '"><b>' + leg.eff + '</b>'
                + (leg.pct === null || leg.pct === undefined ? '' : ' <small class="' + tone(leg.pct) + '">' + signed(leg.pct, 0) + '</small>')
                + '</span>';
        }).join('<br>') + '</td>';
    }

    function ivOf(r) {
        var ivs = [r.call && r.call.iv, r.put && r.put.iv].filter(function (x) { return x !== null && x !== undefined; });
        return ivs.length ? ivs.reduce(function (a, b) { return a + b; }, 0) / ivs.length : null;
    }

    function optionCells(near, hot) {
        if (!near.length) return '<td class="iow-muted iow-sep-l" colspan="4">没有平值期权数据</td>';
        var dte = near.map(function (r) {
            return r.dte === null ? '—' : '<span class="' + (r.dte <= 3 ? 'iow-dte--hot' : '') + '" title="' + esc(r.label) + '">' + r.dte + '天</span>';
        }).join('/');
        return '<td class="iow-num iow-sep-l">' + dte + '</td>'
            + legs(near, 'call', hot === 'call' ? 'up' : '') + legs(near, 'put', hot === 'put' ? 'down' : '')
            + '<td class="iow-num">' + near.map(function (r) { var v = ivOf(r); return v === null ? '—' : v.toFixed(1); }).join('<br>') + '</td>';
    }

    var COLUMNS = [
        {key: 'weights', title: '个股贡献', cls: 'iow-l',
         help: '<button type="button" class="qp-help-toggle" data-qp-help="' + CONTRIB_HELP_KEY + '" data-qp-help-width="380"'
             + ' aria-label="查看个股贡献说明">?</button>'},
        {key: 'name', title: '标的', cls: 'iow-l iow-col-name'}, {key: 'pct', title: '当日'}, {key: 'd5', title: '5分钟'}, {key: 'd15', title: '15分钟'},
        {key: 'box', title: '箱体', cls: 'iow-l', tip: '10:30～11:30 看开盘 60 分钟区间（09:31～10:30 的高低点），11:30 以后看上午箱体（09:35～11:30）'},
        {key: 'drag', title: '权重拖累', tip: '按 ETF 申赎清单加权的涨跌 − 成分股等权涨跌；负数表示权重股拖着指数更弱'},
        {key: 'dte', title: '剩余', cls: 'iow-sep-l', tip: '近月平值期权剩余天数；ETF 期权和股指期权都有时写「ETF/股指」'},
        {key: 'call', title: '认购杠杆'}, {key: 'put', title: '认沽杠杆'}, {key: 'iv', title: '隐波'},
    ];
    var SORTABLE = ['pct', 'd5', 'd15', 'drag', 'dte', 'call', 'put', 'iv'];

    /**
     * 列宽只增不减（11-09 用户定）：表按内容自然宽度排（紧凑），但个股贡献、箱体这类格子的字数每分钟在变，
     * 每次重画都按内容重排会让表左右伸缩。同一交易日内记住每列量到过的最大宽度，下次重画写回表头当下限
     * （自动表格布局里格子的 width 就是下限，内容更宽照样撑开）；换交易日清空重来。
     * 量的是计算样式里的实际列宽（不受 <html> 上 CSS zoom 影响，getBoundingClientRect 会被缩放），向上取整记下：
     * 写回整数后量到的正好是写回值，不会每轮悄悄变宽；减 0.02 吸收缩放下的换算误差。Tab 隐藏时量不到宽度，不记。
     */
    var colFloor = {date: null, widths: {}};

    function holdColumnWidths(host, date) {
        if (colFloor.date !== date) colFloor = {date: date, widths: {}};
        var ths = Array.prototype.slice.call(host.querySelectorAll('th[data-iow-col]'));
        ths.forEach(function (th) {
            var w = colFloor.widths[th.getAttribute('data-iow-col')];
            if (w) th.style.width = w + 'px';
        });
        ths.forEach(function (th) {
            var key = th.getAttribute('data-iow-col');
            var w = Math.ceil(parseFloat(window.getComputedStyle(th).width) - 0.02);
            if (w > 0 && w > (colFloor.widths[key] || 0)) colFloor.widths[key] = w;
        });
    }

    function headCell(col, sort) {
        var sortable = SORTABLE.indexOf(col.key) >= 0;
        var on = sortable && sort && sort.key === col.key;
        return '<th data-iow-col="' + col.key + '" class="' + (col.cls || '') + (sortable ? ' iow-sortable' : '') + (on ? ' is-sorted' : '') + '"'
            + (col.tip ? ' title="' + esc(col.tip) + '"' : '') + (sortable ? ' data-iow-sort="' + col.key + '"' : '') + '>'
            + esc(col.title) + (on ? '<span class="iow-sort">' + (sort.dir < 0 ? '▼' : '▲') + '</span>' : '') + (col.help || '') + '</th>';
    }

    /** 标的表。``breaks``：{指数键: {方向: 'HH:MM'}}，来自箱体事件；``sort``：{key, dir} 或 null；
     *  ``picked``：下面成分股涨速榜正在看的那只标的（这一行标出；点一行切换，11-17）。 */
    function renderBoard(host, data, i, minute, options, breaks, sort, picked, flashing) {
        var items = (data.indexes || []).map(function (item) {
            var near = options.filter(function (r) { return r.key === item.key && r.scope === 'near'; });
            var first = near[0] || {};
            return {item: item, near: near, pct: at(item.pct, i), d5: diff(item.pct, i, 5), d15: diff(item.pct, i, 15),
                    drag: at(item.drag, i), dte: first.dte === undefined ? null : first.dte,
                    call: first.call ? first.call.eff : null, put: first.put ? first.put.eff : null, iv: near.length ? ivOf(first) : null};
        });
        var values = items.map(function (x) { return x.pct; }).filter(function (v) { return v !== null; });
        var lo = Math.min.apply(null, values), hi = Math.max.apply(null, values);
        if (sort && SORTABLE.indexOf(sort.key) >= 0) {
            items = items.slice().sort(function (a, b) {
                var x = a[sort.key], y = b[sort.key];
                if (x === null || x === undefined) return 1;
                if (y === null || y === undefined) return -1;
                return (x - y) * sort.dir;
            });
        }
        var rows = items.map(function (x) {
            var item = x.item, v = x.pct;
            var weak = values.length > 1 && v === lo;
            var strong = values.length > 1 && v === hi;
            var tag = weak ? '<span class="iow-tag iow-tag--weak">' + (v > 0 ? '相对滞涨' : '最弱') + '</span>'
                : (strong ? '<span class="iow-tag iow-tag--strong">' + (v < 0 ? '相对抗跌' : '最强') + '</span>' : '');
            var hot = weak && v < 0 ? 'put' : (strong && v > 0 ? 'call' : '');
            // 这一分钟权重股成批异动的标的：这一行闪（flashing = {标的键: {dir, left}}，见 io_flash.js）
            var flash = flashing && flashing[item.key];
            return '<tr data-iow-index="' + esc(item.key) + '"' + (item.key === picked ? ' class="is-picked" aria-selected="true"' : '')
                + (flash ? ' data-iow-flash="' + (flash.dir > 0 ? 'up' : 'down') + '"' : '')
                + ' style="--iow-c:' + indexColor(item.key) + (flash ? ';--iow-flash-n:' + flash.left : '') + '">'
                + weightCell(data, item.key, i, v, minute)
                + '<td class="iow-l iow-name iow-col-name"><span class="iow-name__text">' + esc(item.name) + '</span>' + tag + '</td>'
                + '<td class="iow-num iow-pct">' + pctSpan(v) + '</td>'
                + '<td class="iow-num">' + pctSpan(x.d5) + '</td>'
                + '<td class="iow-num">' + pctSpan(x.d15) + '</td>'
                + '<td class="iow-l">' + boxCell(item, i, minute, breaks) + '</td>'
                + '<td class="iow-num' + (x.drag !== null && Math.abs(x.drag) >= 0.5 ? ' iow-strong' : '') + '">' + pctSpan(x.drag) + '</td>'
                + optionCells(x.near, hot) + '</tr>';
        }).join('');
        // 盘中每次刷新都整张重画：把上一版已绑好的问号按钮原样搬进新表头，开着的说明不会被刷新关掉
        var oldHelp = host.querySelector('[data-qp-help="' + CONTRIB_HELP_KEY + '"]');
        host.innerHTML = '<div class="iow-board__head"><span class="iow-board__title">期权标的</span>'
            + '<span class="iow-muted">' + esc(minute || '') + ' · 杠杆 = 指数每动 1%，近月平值期权约动几 %，旁边是期权今日涨跌 · 点一行看它的成分股</span></div>'
            + '<table class="iow-grid"><thead><tr>' + COLUMNS.map(function (col) { return headCell(col, sort); }).join('')
            + '</tr></thead><tbody>' + rows + '</tbody></table>';
        var slot = host.querySelector('[data-qp-help="' + CONTRIB_HELP_KEY + '"]');
        if (oldHelp && slot) slot.replaceWith(oldHelp);
        else if (slot && window.HelpPopover && HelpPopover.bind) HelpPopover.bind(host, {htmlByKey: {[CONTRIB_HELP_KEY]: CONTRIB_HELP_HTML}});
        holdColumnWidths(host, data.trade_date);
    }

    return {renderBoard: renderBoard, typeTitle: typeTitle, esc: esc, signed: signed, tone: tone, pctSpan: pctSpan,
            indexColor: indexColor, sensitivity: sensitivity, sensText: sensText};
})();
