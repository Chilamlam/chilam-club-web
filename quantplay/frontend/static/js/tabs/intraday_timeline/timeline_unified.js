/**
 * 盘中解析 · 个股统一概念（S2，2026-10-15 用户定）：右栏三张个股表（涨速榜、个股快照、题材成分股）名字左边的「统一概念」一列。
 * 2026-10-25 用户定（专项「P0-个股弹窗-概念区域统一优化/方案-CC.md」5.1）：盘中盯盘的三张表不再显示这一列（withColumn 没人调了），
 *   底稿与变化表照旧取，留给之后别处查词（labelAt）用；表格样式里统一概念那一列的渲染（timeline_table_style.js）随之不生效。
 * 一只股一个词：和开盘前的开盘啦概念同名的不加标记，点开列开盘啦成分股；题材库自己归纳的词后加小字「自」，
 * 点开列题材库成分股（带核心 / 一般）。染色同昨概念：按这张表里同一个词的家数，第一紫、第二橙、第三蓝，只有 1 只灰底。
 *
 * 2026-10-23 起规则在后台（用户定：一处定稿，网页、个股监测、回溯同一份；L3 intraday_market_read/unified_concept.py）：
 *   - 开盘前底稿：/api/intraday_timeline/unified_concepts（一天一份）；
 *   - 盘中改写（卡片点到、往上卷、跟上来的成员）由后台按当天事件算成变化表，随整包下发 data.unified.changes
 *     （代码 → [[时刻, 词, 题材编号, 开盘啦编号, 来源, 原因, 原因时刻, 原因类型], ...]），演练的整包已截到游标；
 *   - 这里只查表：某只股在某一分钟的词 = 变化表里不晚于这一分钟的最后一条，没有就用底稿。改写规则不在前端，别在这里加。
 * 底稿或变化表到了 / 变了，发 itl:unified，三张表各自重画。10 个交易日逐股逐分钟对拍过（与原前端规则 106 万项全部一致）。
 */
window.IntradayTimelineUnified = (function () {
    'use strict';

    var API_URL = '/api/intraday_timeline/unified_concepts';
    var EVENT = 'itl:unified';
    var COL = 'unified_concept';

    var days = {};        // 交易日 → {labels, items} / 'loading'
    var tables = {};      // 交易日 → 变化表（代码 → 行）
    var keys = {};        // 交易日 → 变化表指纹（没变就不广播）

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
        });
    }

    function notify(tradeDate) {
        window.document.dispatchEvent(new window.CustomEvent(EVENT, {detail: {tradeDate: tradeDate}}));
    }

    /** 取某一天的底稿（取过或正在取就不再取）；到了广播。 */
    function ensure(tradeDate) {
        if (!tradeDate || days[tradeDate] || !window.QP || !window.QP.fetchJson) return;
        days[tradeDate] = 'loading';
        Promise.resolve(window.QP.fetchJson(API_URL + '?trade_date=' + encodeURIComponent(tradeDate), {raw: true}))
            .then(function (res) {
                var d = res && res.success ? res.data : null;
                if (!d || !d.available) { delete days[tradeDate]; return; }   // 还没生成：下次再取
                days[tradeDate] = {labels: d.labels || [], items: d.items || {}};
                notify(tradeDate);
            })
            .catch(function () { delete days[tradeDate]; });
    }

    /** 页面拿到某一天的整包（或演练截到游标的包）时调用：换上它的变化表，变了就广播。 */
    function setUnified(tradeDate, unified) {
        var changes = (unified && unified.changes) || {};
        var codes = Object.keys(changes);
        var n = 0, last = '';
        codes.forEach(function (code) {
            var rows = changes[code];
            n += rows.length;
            var t = rows[rows.length - 1][0];
            if (t > last) last = t;
        });
        var key = codes.length + '|' + n + '|' + last;
        tables[tradeDate] = changes;
        if (keys[tradeDate] === key) return;
        keys[tradeDate] = key;
        notify(tradeDate);
    }

    function cutOf(minute) {
        var limit = minute ? String(minute).slice(0, 8) : '';
        return limit.length === 5 ? limit + ':00' : limit;
    }

    /**
     * 这只股在 at.minute（含）那一刻的统一概念：{name, theme_id, kpl_code, source: 'kpl'|'self', why}；没有返回 null。
     * why = {kind: 'hit'|'rollup'|'member'|'base', minute, type}。at = {tradeDate, minute}，minute 为空表示不截断（实时）。
     */
    function labelAt(code, at) {
        if (!code || !at || !at.tradeDate) return null;
        var limit = cutOf(at.minute);
        var rows = (tables[at.tradeDate] || {})[code] || [];
        var row = null;
        for (var i = rows.length - 1; i >= 0; i--) {
            if (!limit || rows[i][0] <= limit) { row = rows[i]; break; }
        }
        if (row) {
            return {name: row[1], theme_id: row[2] || null, kpl_code: row[3] || null, source: row[4],
                    why: {kind: row[5], minute: row[6], type: row[7]}};
        }
        var d = days[at.tradeDate];
        var idx = d && d !== 'loading' ? d.items[code] : undefined;
        var label = idx == null ? null : d.labels[idx];
        if (!label) return null;
        return {name: label.name, theme_id: label.theme_id || null, kpl_code: label.kpl_code || null,
                source: label.kpl_code ? 'kpl' : 'self', why: {kind: 'base'}};
    }

    function sourceWord(label) { return label.source === 'kpl' ? '开盘啦' : '自总结'; }

    function whyText(label) {
        var why = label.why || {kind: 'base'};
        if (why.kind === 'base') return '开盘前底稿';
        if (why.kind === 'rollup') return String(why.minute).slice(0, 5) + ' ' + why.type + '出卡，这只股正在动、属于它，往上卷';
        return String(why.minute).slice(0, 5) + ' ' + why.type + (why.kind === 'hit' ? '点到' : '出卡，作为它的成员跟上来');
    }

    /** 格子里的内容：词[家数]，自建的再加小字「自」；可点（Tab 壳按 data-itl-uc-* 打开成分股）。 */
    function cellHtml(label, count) {
        if (!label) return '';
        return '<span class="itl-uc is-' + label.source + '" data-itl-uc-name="' + esc(label.name) + '"'
            + ' data-itl-uc-theme="' + esc(label.theme_id || '') + '" data-itl-uc-kpl="' + esc(label.kpl_code || '') + '"'
            + ' title="' + esc('点击在上方列出「' + label.name + '」的成分股（' + sourceWord(label) + '；' + whyText(label) + '）') + '">'
            + esc(label.name) + (count != null ? '[' + count + ']' : '')
            + (label.source === 'kpl' ? '' : '<span class="itl-uc__src">自</span>') + '</span>';
    }

    /** 给表格数据补上统一概念一列（排在名字后面，题材库成分股表排在层级后面）；不改传入的对象。 */
    function withColumn(data, at) {
        var cols = (data.cols || []).filter(function (c) { return c !== COL; });
        var anchor = cols.indexOf('theme_tier') >= 0 ? 'theme_tier' : 'name';
        var i = cols.indexOf(anchor);
        cols.splice(i >= 0 ? i + 1 : cols.length, 0, COL);
        var rows = (data.rows || []).map(function (row) {
            var label = labelAt(row.code, at);
            var extra = {};
            extra[COL] = label ? label.name : '';
            return Object.assign({}, row, extra);
        });
        return Object.assign({}, data, {cols: cols, rows: rows, row_count: rows.length});
    }

    return {ensure: ensure, setUnified: setUnified, labelAt: labelAt, cellHtml: cellHtml, withColumn: withColumn,
            sourceWord: sourceWord, EVENT: EVENT, COL: COL};
})();
