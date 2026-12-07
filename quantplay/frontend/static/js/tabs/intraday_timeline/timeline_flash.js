/**
 * 盘中解析 · 快讯（2026-10-16 用户定：盘中解析提速；L2 intraday_market_read/flash.py，方案 提速方案-15秒快讯与分钟定稿-CC.md）。
 * 实盘进程每 15 秒检测一次最近 60 秒的同题材急拉，先出一张快讯卡并播报，整分钟走完由分钟解读认领或作废。整包里的 flashes：
 *   - 待确认（pending）：事件流最上面一张快讯卡（红字红框带虚线，标「快讯 · 待确认」，出卡时刻精确到秒）（原来右栏卡片区跟随最新时也排在第一行，11-06 卡片区去掉）；
 *     后续检测这批股只数变多时卡片就地更新；模型补的一句判断回来后卡片下面多一行（先出卡、模型后补，10-16 用户定）；
 *   - 已确认（confirmed）：不再单独成卡，认领它的那条事件卡片上多一行「快讯 09:37:36 先报」（两张合成一张）；
 *   - 未延续（expired）：收成灰色一行，不播报（10-16 用户定：静默，避免和别的播报抢声道）。
 * 卡片上的个股是快讯的急拉股：名字后面写 60 秒涨幅，点名字打开全站个股详情（同事件卡片）。
 */
window.IntradayTimelineFlash = (function () {
    'use strict';

    var Feed = function () { return window.IntradayTimelineFeed; };
    function esc(s) { return Feed().esc(s); }
    function pct(v) { return Feed().pctText(v); }

    function nameOf(flash) { return ((flash.model_doc || {}).name) || flash.theme_name || ''; }
    function list(data) { return (data && data.flashes) || []; }
    function pending(data) { return list(data).filter(function (f) { return f.status === 'pending'; }); }
    function byNo(data, no) { return list(data).filter(function (f) { return f.flash_no === no; })[0] || null; }

    /** 快讯点名个股的样子：沿用事件卡片的个股芯片（当日涨幅、涨停标签），后面补 60 秒涨幅。 */
    function stocksHtml(flash) {
        return '<div class="itl-ev__stocks">' + (flash.stocks || []).map(function (s) {
            var chip = Feed().stockChip({code: s.code, name: s.name, pct_day: s.pct, tags: s.tags || []});
            return chip.replace(/<\/span>$/, '<span class="itl-kx__d60">60秒' + esc(pct(s.d60)) + '</span></span>');
        }).join('') + '</div>';
    }

    function modelLine(flash) {
        if (!flash.model_read) return '';
        var kind = (flash.model_doc || {}).kind;
        return '<div class="itl-ev__sub itl-kx__read">' + (kind ? '<b>' + esc(kind) + '</b>　' : '') + esc(flash.model_read) + '</div>';
    }

    function card(flash) {
        return '<div class="itl-ev itl-ev--kx" data-itl-flash="' + esc(flash.flash_no) + '" style="--itl-ev-color:' + QP.c('RED_HEAVY') + '">'
            + '<div class="itl-ev__head"><span class="itl-ev__time" title="出卡时刻（行情数据时刻 ' + esc(flash.data_time) + '）">'
            + esc(flash.available_time || flash.data_time) + '</span>'
            + '<span class="itl-chip itl-chip--kx">' + esc(nameOf(flash)) + ' 急拉</span>'
            + '<span class="itl-ev__tag">' + esc((flash.sector || '') + ' · 快讯 · 待确认') + '</span></div>'
            + '<div class="itl-ev__sub">' + esc(flash.n) + ' 只核心股 60 秒内一起拉，整分钟走完确认</div>'
            + modelLine(flash) + stocksHtml(flash) + '</div>';
    }

    function expiredLine(flash) {
        return '<div class="itl-ev itl-ev--minor itl-ev--kx-off" data-itl-flash="' + esc(flash.flash_no) + '">'
            + '<div class="itl-ev__head"><span class="itl-ev__time">' + esc(flash.available_time || flash.data_time) + '</span>'
            + '<span class="itl-ev__minor-note">快讯 · ' + esc(nameOf(flash)) + '急拉，没有延续</span></div></div>';
    }

    /** 事件流里的快讯条目（和事件、量能卡片按时间混排）：t 取它落在的分钟节点，排在同分钟事件前面。 */
    function streamEntries(data) {
        return list(data).filter(function (f) { return f.status !== 'confirmed'; }).map(function (f, i) {
            return {t: f.node_minute, seq: 100000 + i, html: f.status === 'pending' ? card(f) : expiredLine(f)};
        });
    }

    /** 认领了快讯的事件卡片上那一行：「快讯 09:37:36 先报：晨曦航空、长城军工、北方长龙」。 */
    function badgeHtml(ev, data) {
        var link = (ev.extra || {}).flash;
        if (!link) return '';
        var flash = byNo(data, link.flash_no) || {};
        var names = (flash.stocks || []).slice(0, 3).map(function (s) { return s.name; }).join('、');
        return '<div class="itl-ev__sub itl-kx__badge" title="这条事件确认了分钟内先发出的快讯">快讯 '
            + esc(flash.available_time || link.data_time || '') + ' 先报' + (names ? '：' + esc(names) : '') + '</div>';
    }

    return {pending: pending, byNo: byNo, streamEntries: streamEntries, badgeHtml: badgeHtml, nameOf: nameOf};
})();
