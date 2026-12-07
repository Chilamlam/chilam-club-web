/**
 * 盘中解析 · 量能与题材资金的事件卡片（timeline_feed.js 的事件流调用；主图上的量能带在 timeline_volume.js）。
 * 数据是整包里的 watch.events（后端 intraday_timeline_watch.py），和个股题材事件是两条独立链路，按时间混排在同一条事件流里：
 *   - 量能事件：浅灰蓝底卡片，标题是「状态 · 方向」（加速放量 · 上攻），正文是播报句（模型写的；模型没用上时是程序拼的句子），
 *     下面一行是量比和领动指数（清淡日的事件是按今天自己的水平判的，这一行先写"比今天此前放大多少"，括号里是和平常比的量比），
 *     再下面是模型点出的方向与指数。只更新解读、不播报的「量能跟踪」「放量减弱」是一两行的小卡片。
 *   - 题材资金事件：播报的（金额大且急拐）是卡片；其余只打标记的，同一档并成一行小卡片。
 *   - 原先分钟详情里的「量能与题材资金」明细（多出的成交按方向、指数成分股、板块的分布等）已撤掉（10-14 用户定：盘中顾不上看这类细节）。
 * 卡片沿用事件卡片的类（.itl-ev、data-itl-ev、data-itl-minute），点卡片和点个股题材事件一样选中那一分钟；
 * 事件键是 `w:链路:分钟#序号`，和个股题材事件的 `分钟#序号` 不会撞。
 * 依赖：QP.c、IntradayTimelineVolume（文字格式与配色）。
 */
window.IntradayTimelineWatch = (function () {
    'use strict';

    var COMPACT_TYPES = ['update', 'weaken'];   // 只更新解读的量能事件：小卡片
    var SEQ_BASE = 1000000;                     // 同一分钟里排在个股题材事件上面

    var Vol = function () { return window.IntradayTimelineVolume; };
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
        });
    }
    function hhmm(t) { return String(t || '').slice(0, 5); }
    function has(v) { return v != null && !isNaN(v); }

    function events(data) {
        var w = data && data.watch;
        return (w && w.available && w.events) || [];
    }

    function eventByKey(data, key) {
        return events(data).filter(function (ev) { return ev.key === key; })[0] || null;
    }

    /** 卡片主标题的色调（沿用事件卡片的 itl-chip--up / down / flat / early-*）。 */
    function tone(ev) {
        var color = ev.chain === 'volume' ? Vol().dirColor(ev.direction) : Vol().signColor(ev.amount);
        var up = color === QP.c('RED_HEAVY');
        var down = color === QP.c('GREEN_HEAVY');
        if (ev.chain === 'volume' && ev.event_type === 'hint') return up ? 'early-up' : down ? 'early-down' : 'flat';
        return up ? 'up' : down ? 'down' : 'flat';
    }

    function color(ev) {
        return ev.chain === 'volume' ? Vol().dirColor(ev.direction) : Vol().signColor(ev.amount);
    }

    function title(ev) {
        if (ev.chain === 'volume') {
            if (ev.event_type === 'open') return '开盘' + ((ev.detail || {}).volume || '放量') + (ev.direction ? ' · ' + ev.direction : '');
            return ev.type_name + (ev.direction ? ' · ' + ev.direction : '');
        }
        var names = [ev.subject].concat(((ev.detail || {}).companions || []).map(function (c) { return c.name; }));
        return names.filter(Boolean).join('、') + ' ' + (ev.detail && ev.detail.sharp ? '主力资金急拐' + ev.direction : ev.type_name);
    }

    /** 量能卡片的数字行：量比与领动指数。 */
    function volumeLine(ev) {
        var V = Vol();
        var d = ev.detail || {};
        var parts = [];
        if (ev.event_type === 'open') parts.push('开盘以来累计量能 ' + V.ratioText(d.cum_ratio));
        else if (ev.event_type === 'shrink') parts.push('15分钟量比 ' + V.ratioText(ev.r15));
        else if (has(d.level) && d.level <= -0.05 && has(d.own_r3)) {
            // 清淡日：事件是按今天自己的水平判的，先写相对这个水平放大多少
            parts.push('3分钟比今天此前放大 ' + V.ratioText(d.own_r3) + '（和平常比 ' + V.ratioText(ev.r3) + '）');
        } else parts.push('3分钟量比 ' + V.ratioText(ev.r3), '5分钟 ' + V.ratioText(ev.r5));
        if (ev.lead_name && has(ev.lead_move)) {
            var span = d.since_start ? '放量以来' : ev.event_type === 'open' ? '当日' : '十分钟';
            parts.push(ev.lead_name + span + ' ' + V.pointText(ev.lead_move));
        }
        if (d.diverged) parts.push('指数分化');
        return parts.join(' · ');
    }

    function flowLine(ev) {
        var V = Vol();
        var d = ev.detail || {};
        var parts = [ev.subject + ' 五分钟 ' + V.amountText(ev.amount) + (has(d.cum) ? '（当日累计 ' + V.amountText(d.cum) + '）' : '')];
        (d.companions || []).forEach(function (c) { parts.push(c.name + ' ' + V.amountText(c.delta)); });
        return parts.join(' · ');
    }

    function focusLine(ev) {
        var dirs = ev.focus_directions || [];
        var idx = ev.focus_indexes || [];
        if (!dirs.length && !idx.length) return '';
        var chips = function (list) { return list.map(function (x) { return '<span class="itl-wev__chip">' + esc(x) + '</span>'; }).join(''); };
        return '<div class="itl-wev__focus">' + (dirs.length ? '<span class="itl-wev__k">方向</span>' + chips(dirs) : '')
            + (idx.length ? '<span class="itl-wev__k">指数</span>' + chips(idx) : '') + '</div>';
    }

    function attrs(ev, opts, extra) {
        return 'class="itl-ev itl-wev itl-wev--' + ev.chain + (extra || '') + (opts.active ? ' itl-ev--active' : '')
            + (opts.focus ? ' itl-ev--focus' : '') + '" data-itl-minute="' + esc(ev.seen_minute) + '" data-itl-ev="' + esc(ev.key)
            + '" role="button" tabindex="0" style="--itl-ev-color:' + color(ev) + '"';
    }

    function head(ev, chain) {
        return '<div class="itl-ev__head"><span class="itl-ev__time" title="这条事件看到数据的那一分钟">' + hhmm(ev.seen_minute) + '</span>'
            + '<span class="itl-chip itl-chip--' + tone(ev) + '">' + esc(title(ev)) + '</span>'
            + '<span class="itl-ev__tag">' + chain + '</span>'
            + (ev.voice ? '' : '<span class="itl-ev__tag" title="只在量能带上打标记，不语音播报">不播报</span>') + '</div>';
    }

    /** 一条事件的卡片。opts：active 所在分钟被选中、focus 这条被选中。 */
    function card(ev, data, opts) {
        opts = opts || {};
        if (ev.chain === 'volume') {
            if (COMPACT_TYPES.indexOf(ev.event_type) >= 0 && !ev.voice) {
                return '<div ' + attrs(ev, opts, ' itl-ev--minor') + '>' + head(ev, '量能')
                    + '<div class="itl-wev__say itl-wev__say--minor">' + esc(ev.speech) + '</div></div>';
            }
            return '<div ' + attrs(ev, opts) + '>' + head(ev, '量能')
                + '<div class="itl-wev__say">' + esc(ev.speech) + '</div>'
                + '<div class="itl-ev__sub">' + esc(volumeLine(ev)) + '</div>' + focusLine(ev) + '</div>';
        }
        return '<div ' + attrs(ev, opts) + '>' + head(ev, '题材资金')
            + '<div class="itl-wev__say">' + esc(ev.speech) + '</div>'
            + '<div class="itl-ev__sub">' + esc(flowLine(ev)) + '</div></div>';
    }

    /** 同一档里只打标记的题材资金：并成一行小卡片。 */
    function markLine(list, opts) {
        var first = list[0];
        return '<div ' + attrs(first, opts, ' itl-ev--minor') + '><div class="itl-ev__head">'
            + '<span class="itl-ev__time">' + hhmm(first.seen_minute) + '</span><span class="itl-ev__tag">题材资金</span>'
            + list.map(function (ev) {
                return '<span class="itl-wev__mark" style="color:' + color(ev) + '">' + esc(ev.speech) + '</span>';
            }).join('') + '</div></div>';
    }

    /** 这一分钟只打标记的题材资金事件（已经被同一档播报卡片带上的题材不再重复）。 */
    function marksAt(list) {
        var told = {};
        list.filter(function (ev) { return ev.chain === 'flow' && ev.voice; }).forEach(function (ev) {
            told[ev.subject] = true;
            ((ev.detail || {}).companions || []).forEach(function (c) { told[c.name] = true; });
        });
        var seen = {};
        return list.filter(function (ev) {
            if (ev.chain !== 'flow' || ev.voice || !ev.mark || told[ev.subject] || seen[ev.subject]) return false;
            seen[ev.subject] = true;
            return true;
        });
    }

    /** 事件流里的条目：[{t, seq, html}]，由事件流和个股题材事件一起按时间排。 */
    function streamEntries(data, selectedMinute, focusKey) {
        var byMinute = {};
        var order = [];
        events(data).forEach(function (ev) {
            if (!byMinute[ev.seen_minute]) { byMinute[ev.seen_minute] = []; order.push(ev.seen_minute); }
            byMinute[ev.seen_minute].push(ev);
        });
        var out = [];
        order.forEach(function (t, i) {
            var list = byMinute[t];
            var active = t === selectedMinute;
            var marks = marksAt(list);
            if (marks.length) {
                out.push({t: t, seq: SEQ_BASE + i * 10, html: markLine(marks, {
                    active: active, focus: marks.some(function (ev) { return ev.key === focusKey; })})});
            }
            list.filter(function (ev) { return ev.chain === 'volume' || ev.voice; }).forEach(function (ev, n) {
                out.push({t: t, seq: SEQ_BASE + i * 10 + 1 + n, html: card(ev, data, {active: active, focus: ev.key === focusKey})});
            });
        });
        return out;
    }

    return {events: events, eventByKey: eventByKey, card: card, streamEntries: streamEntries,
            title: title, tone: tone, volumeLine: volumeLine, marksAt: marksAt};
})();
