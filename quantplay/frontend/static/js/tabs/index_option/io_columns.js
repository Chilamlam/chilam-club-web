/**
 * 股指期权 · 右栏两张权重股表的列设置（2026-11-17 用户定：封流比、涨停时间、连板这些大票用不上的列要能隐藏，默认就收起）。
 * 用全站 A 股个股表那套「列设置 ▾」（FilterTableColumns → QPColumnSettings 公共面板）：勾显隐、拖动排序、放进表头快捷开关、恢复默认。
 *   - 两张表各存各的：异动权重股 iow-movers-columns、成分股 iow-members-columns（本机）；
 *   - 开关沿用涨速榜那一套（10/30日偏离、近10日10偏排名、安全、今开、开收差、封流比、涨停时间、连板、5分钟、1分钟、异动原因……），
 *     本页自己加：封单（涨速榜里它是普通列，这里要默认收起，所以做成开关）、持仓占比、贡献、异动（成分股表）、所属ETF、异动（综合表）；
 *     涨速榜独有的拉升概念、个股卡两个开关不要（这两张表没有这两列）；
 *   - 默认收起：封单、封流比、涨停时间、连板（用户点名）、今开、开收差（用户 11-17 存进全站默认时收起的），以及涨速榜本来就默认收起的那些；表头不放快捷开关，只有「列设置 ▾」一个按钮；
 *   - 设置变了发 iow:stock-columns（detail.which = members / movers，detail.reordered 表示列序变了要整表重画）。
 * 依赖：FilterTableColumns（全站）、IntradayTimelineSpeed（它的 columnContext('speed') 里有整理好的涨速榜开关清单）。
 * 这两样没加载好时 context 返回 null，表照常画、只是没有列设置。
 */
window.IndexOptionColumns = (function () {
    'use strict';

    var EVENT = 'iow:stock-columns';
    var STORE = {members: 'iow-members-columns', movers: 'iow-movers-columns'};
    // 本页默认收起的涨速榜开关（用户点名的封流比、涨停时间、连板，加上他 11-17 存进全站默认时自己收起的今开、开收差；其余沿用涨速榜自己的默认）
    var HIDE = ['fd_free_ratio_pair', 'zt_time_pair', 'prev_lb', 'itl_open', 'itl_open_close'];
    // 这两张表没有对应列的涨速榜开关
    var DROP = ['itl_pull', 'itl_card'];
    var FD_TOGGLE = {name: '封单', key: 'iow_fd_amount', columns: ['ts_fd_amount'], default_checked: false, default_quick: false};
    var OWN = {
        members: [{name: '持仓占比', key: 'iow_weight', columns: ['iow_weight'], default_checked: true, default_quick: false},
                  {name: '贡献', key: 'iow_contrib_pair', columns: ['iow_contrib', 'iow_contrib_5m'], default_checked: true, default_quick: false},
                  {name: '异动', key: 'iow_move', columns: ['iow_move'], default_checked: true, default_quick: false}],
        movers: [{name: '所属ETF', key: 'iow_etfs', columns: ['iow_etfs'], default_checked: true, default_quick: false},
                 {name: '异动', key: 'iow_move', columns: ['iow_move'], default_checked: true, default_quick: false}],
    };
    var contexts = {};

    function baseToggles() {
        var S = window.IntradayTimelineSpeed;
        var ctx = S && S.columnContext ? S.columnContext('speed') : null;
        return ctx ? ctx.styleConfig.columnDisplayLocalToggles : null;
    }

    /** 这张表的开关清单：涨速榜的开关（去掉没有对应列的、点名的几个默认收起、都不进快捷开关）+ 封单 + 本表自己的列。 */
    function toggles(which, base) {
        var managed = {};
        var list = base.filter(function (t) { return DROP.indexOf(t.key) < 0; }).map(function (t) {
            (t.columns || []).forEach(function (col) { managed[col] = true; });
            // 换手（2026-11-27 用户：全站个股表默认收起、放进快捷开关）照涨速榜那份，其余不进快捷开关
            var quick = t.key === 'free_turnover' && t.default_quick;
            return Object.assign({}, t, {default_quick: !!quick}, HIDE.indexOf(t.key) >= 0 ? {default_checked: false} : {});
        });
        if (!managed.ts_fd_amount) list.push(FD_TOGGLE);
        return list.concat(OWN[which]);
    }

    /**
     * 这张表（members / movers）的列设置上下文；``style`` 是这张表的表格样式（要它的 COL_ORDER 与 HEAD_MAP）。
     * 公共组件没加载好返回 null。
     */
    function context(which, style) {
        if (contexts[which]) return contexts[which];
        var base = baseToggles();
        if (!base || !style || !window.FilterTableColumns || !STORE[which]) return null;
        contexts[which] = {
            id: 'iow-columns-' + which, filterKey: 'iow_' + which, required: ['name'],
            styleConfig: {storageKey: STORE[which], COL_ORDER: style.COL_ORDER.slice(), HEAD_MAP: style.HEAD_MAP,
                          columnToggles: [], columnDisplayLocalToggles: toggles(which, base)},
            onChange: function (info) {
                window.document.dispatchEvent(new window.CustomEvent(EVENT, {detail: {which: which, reordered: !!(info && info.reordered)}}));
            },
        };
        return contexts[which];
    }

    /** 表头工具区里的「列设置 ▾」；画完表头后要调 bind。 */
    function controlsHtml(ctx) {
        return ctx ? window.FilterTableColumns.controlsHtml(ctx) : '';
    }

    function bind(container, ctx) {
        if (ctx && container) window.FilterTableColumns.bind(container, ctx);
    }

    /** 渲染用的列序（buildHtml 的 columnOrder）：用户拖过按他的，没拖过返回 null（按样式的默认列序）。 */
    function order(ctx, cols) {
        return ctx ? window.FilterTableColumns.orderCols(ctx, cols) : null;
    }

    /** 按当前设置显隐 host 里每张表的列。 */
    function apply(host, ctx) {
        if (!host || !ctx || typeof StockTableRenderer === 'undefined') return;
        host.querySelectorAll('table').forEach(function (table) { window.FilterTableColumns.apply(table, ctx); });
    }

    /** 订阅这张表的列设置变化：列序变了调 repaint，否则只按新设置显隐。返回取消订阅的函数。 */
    function watch(which, host, getCtx, repaint) {
        var handler = function (event) {
            var detail = (event && event.detail) || {};
            if (detail.which !== which || !host.isConnected) return;
            if (detail.reordered) repaint();
            else apply(host, getCtx());
        };
        window.document.addEventListener(EVENT, handler);
        return function () { window.document.removeEventListener(EVENT, handler); };
    }

    return {context: context, controlsHtml: controlsHtml, bind: bind, order: order, apply: apply, watch: watch, toggles: toggles,
            EVENT: EVENT, STORE: STORE};
})();
