/**
 * 盘中时间轴 · 突发新题材 / 题材强启动卡与启动观察（2026-12-01 专项 261201-盯盘突发新题材启动捕捉，实施计划步骤 5）。
 *   - 近期没炒过的题材一大片放量拉升时出（L2 intraday_market_read.theme_launch），用「强烈关注」那套深酒红样式（.itl-sa--strong）；
 *     标题是题材名（带细分方向），两枚标签：冷热（新 / 试盘后 / 较早热过，近期热过的写「近期热过」）、大盘（逆市 / 顺市强，平常不写）；
 *     正文一行事实，下面半路名单三栏（已封板的、涨幅靠前未封的、动过但涨幅还小的），末尾一行说明它不是买点。
 *   - 启动观察（出卡后 90 分钟的状态：站住、回踩、再起、涨停潮成形、未见首板、失败、到期）是一行小卡；念的状态（站住、再起、
 *     涨停潮成形）用深酒红字，失败用灰绿，只显示的灰。
 * 只出现在事件流里：分时图的事件点与标签、泳道色带、所选分钟的方向行都不算这三类（owns 给那几处排除用）。
 * 由 timeline_feed.eventCard 调用；点名个股复用全站个股名字链接（.stock-name-link + data-stock-code）。
 */
window.IntradayTimelineLaunch = (function () {
    'use strict';

    var CARD_TYPES = ['突发新题材', '题材强启动'];
    var WATCH_TYPE = '启动观察';
    var NOTE = '这类信号之后约六成会出涨停，照着买平均不赚';
    var STRONG_STATUS = {'站住': 1, '再起': 1, '涨停潮成形': 1};
    var COLUMNS = [['sealed', '已封板'], ['front', '涨幅靠前未封'], ['early', '动过但涨幅还小']];

    function F() { return window.IntradayTimelineFeed; }
    function esc(s) { return F().esc(s); }
    function owns(ev) { return !!ev && (CARD_TYPES.indexOf(ev.event_type) >= 0 || ev.event_type === WATCH_TYPE); }
    function isCard(ev) { return !!ev && CARD_TYPES.indexOf(ev.event_type) >= 0; }
    function launchOf(ev) { return ((ev && ev.extra) || {}).launch || {}; }
    function watchOf(ev) { return ((ev && ev.extra) || {}).launch_watch || {}; }

    function heatTag(x) {
        if (x.recent_hot) return '近期热过';
        if (x.recent_card_ago) return x.recent_card_ago + ' 个交易日前启动过';   // 近几日出过卡、改叫题材强启动的不再标「新」（12-02）
        return x.heat_tag || '';
    }

    function basisText(x) {
        var parts = [x.n + ' 只同时放量拉升（成分 ' + x.size + ' 只，占 ' + Math.round((x.share || 0) * 100) + '%）',
                     '超额分 ' + Number(x.z || 0).toFixed(1), '已封板 ' + (x.sealed_n || 0) + ' 只',
                     '前 5 日因它涨停 ' + (x.zt_prev5 || 0) + ' 只',
                     x.hot_gap >= 99 ? '20 天内没有独立走强' : x.hot_gap + ' 天前独立走强过'];
        if (x.market_pct != null) parts.push('全市场均涨 ' + F().pctText(x.market_pct / 100, 2));
        return parts.join(' · ');
    }

    function nameLink(s) {
        var pct = s.pct == null ? '' : '<span class="itl-stk__pct ' + (s.pct > 0 ? 'itl-up' : s.pct < 0 ? 'itl-down' : '') + '">'
            + F().pctText(s.pct / 100) + '</span>';
        return '<span class="itl-stk"><span class="stock-name-link itl-stk__name" data-stock-code="' + esc(s.code) + '">'
            + esc(s.name) + '</span>' + pct + '</span>';
    }

    function halfwayHtml(x) {
        var half = x.halfway || {};
        var cols = COLUMNS.map(function (c) {
            var list = half[c[0]] || [];
            return '<div class="itl-launch__col"><span class="itl-launch__col-head">' + c[1] + '</span>'
                + (list.length ? list.map(nameLink).join('') : '<span class="itl-launch__none">无</span>') + '</div>';
        });
        return '<div class="itl-launch__half">' + cols.join('') + '</div>';
    }

    function cardHtml(ev, data, opts) {
        opts = opts || {};
        var x = launchOf(ev);
        var tags = [heatTag(x), x.market_tag].filter(Boolean).map(function (t) {
            return '<span class="itl-ev__tag">' + esc(t) + '</span>';
        }).join('');
        return '<div class="itl-ev itl-sa--strong itl-ev--launch-card' + (opts.active ? ' itl-ev--active' : '') + (opts.focus ? ' itl-ev--focus' : '')
            + '" data-itl-minute="' + esc(ev.minute_point) + '" data-anchored-minute="' + F().hhmm(ev.minute_point)
            + '" data-itl-ev="' + esc(F().eventKey(ev)) + '" role="button" tabindex="0">'
            + '<div class="itl-ev__head"><span class="itl-ev__time" title="生成时刻（这一分钟的解读写出的时刻）">'
            + F().producedText(ev, ev.minute_point) + '</span>'
            + '<span class="itl-chip itl-chip--launch-strong">' + esc(ev.event_type) + '：' + esc(x.title || (ev.themes || [])[0] || '') + '</span>'
            + tags + '</div>'
            + '<div class="itl-ev__sub">' + esc(basisText(x)) + '</div>'
            + halfwayHtml(x)
            + '<div class="itl-launch__note">' + NOTE + '</div></div>';
    }

    function watchHtml(ev, opts) {
        opts = opts || {};
        var w = watchOf(ev);
        var status = w.status || ev.kind || '';
        var tone = STRONG_STATUS[status] ? 'is-strong' : status === '失败' ? 'is-fail' : 'is-quiet';
        var tail = String(ev.text || '').split('｜').slice(1).join('｜');
        return '<div class="itl-ev itl-ev--minor itl-launch-watch ' + tone + (opts.active ? ' itl-ev--active' : '') + (opts.focus ? ' itl-ev--focus' : '')
            + '" data-itl-minute="' + esc(ev.minute_point) + '" data-anchored-minute="' + F().hhmm(ev.minute_point)
            + '" data-itl-ev="' + esc(F().eventKey(ev)) + '" role="button" tabindex="0">'
            + '<div class="itl-ev__head"><span class="itl-ev__time">' + F().producedText(ev, ev.minute_point) + '</span>'
            + '<span class="itl-launch-watch__title">' + esc((w.title || (ev.themes || [])[0] || '') + ' ' + status) + '</span>'
            + '<span class="itl-ev__minor-note">' + esc(tail) + '</span></div></div>';
    }

    function render(ev, data, opts) {
        return isCard(ev) ? cardHtml(ev, data, opts) : watchHtml(ev, opts);
    }

    return {CARD_TYPES: CARD_TYPES.slice(), WATCH_TYPE: WATCH_TYPE, owns: owns, isCard: isCard, render: render};
})();
