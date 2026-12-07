/**
 * 盘中解析 · 盘面快卡（2026-10-23 播报聚焦第二版，方案「方案-播报聚焦第二版-CC.md」3.2、5.1）。
 * 盘中解读进程的个股监测线程（1 秒一轮）秒级判断三类盘面信号，写快卡表，整包顶层 pulse_cards（按 card_id 逐行合并）：
 *   - 最高板状态：昨日连板最高的股与主线龙头的翻红、冲板、封板（地天板）、炸板、跌破；
 *     北交所封板（11-05 起取代逐分钟的「北交封板」事件）同一套判定，卡种仍是最高板、extra.why = 北交所，标签显示「北交所」；
 *   - 同方向涨停潮：同一大类 10 分钟内 ≥4 只第一次触板且占全市场一半以上，按触板先后列出这一拨；
 *   - 涨速集中：五分钟涨速前 10 里同一大类 ≥5 只，只当方向卡的亮点（say=否），事件流里只出一行灰字；
 *   - 开盘主攻（2026-11-07，开盘主攻线程写，见 timeline_attack.js）：09:31～09:45 市场在打哪个方向，酒红，概念行和拉升概念格同时呼吸。
 * 事件流里和个股卡一样按分钟节点混排（同分钟排在个股卡、事件前面）；颜色走体系色（QP.c）：封板与涨停潮紫色、其余拉升红、走弱绿。
 * 语音在 timeline_voice.js（「盘面」组最前，文本由后端给）。
 */
window.IntradayTimelinePulseCards = (function () {
    'use strict';

    var Feed = function () { return window.IntradayTimelineFeed; };
    function esc(s) { return Feed().esc(s); }

    function list(data) { return (data && data.pulse_cards) || []; }

    /** 卡片主色：涨停潮、封板（含地天板）紫色（涨停一律紫），走弱方向绿，其余拉升红。 */
    function colorOf(card) {
        if (card.kind === '开盘主攻') return QP.c('RED_WINE_DARK');
        var text = String(card.title || '') + String(card.text || '');
        if (card.kind === '涨停潮' || /封板|地天板/.test(text)) return QP.c('PURPLE_HEAVY');
        return Number(card.direction) < 0 ? QP.c('GREEN_HEAVY') : QP.c('RED_HEAVY');
    }

    function stocksHtml(card) {
        var chips = (card.stocks || []).filter(function (s) { return s && s.name; }).map(function (s) {
            var chip = Feed().stockChip({code: s.code, name: s.name, pct_day: s.pct, tags: []});
            return s.tag ? chip + '<span class="itl-pc__stock-tag">' + esc(s.tag) + '</span>' : chip;
        });
        return chips.length ? '<div class="itl-ev__stocks itl-pc__stocks">' + chips.join('') + '</div>' : '';
    }

    /** 卡片标签：北交所封板显示「北交所」，其余显示卡种。 */
    function kindLabel(card) {
        return (card.extra && card.extra.why === '北交所') ? '北交所' : (card.kind || '盘面');
    }

    function timeOf(card) { return String(card.available_time || card.data_time || '').slice(0, 8); }

    /** 不念的快卡（涨速集中）只出一行灰字：时刻、类别、标题。 */
    function quietLine(card) {
        return '<div class="itl-ev itl-ev--minor itl-pc-line" data-itl-pulse-card="' + esc(card.card_id) + '">'
            + '<div class="itl-ev__head"><span class="itl-ev__time">' + esc(timeOf(card)) + '</span>'
            + '<span class="itl-ev__minor-note">' + esc(kindLabel(card) + ' · ' + (card.title || card.text || '')) + '</span></div></div>';
    }

    function card(c) {
        if (!c.say) return quietLine(c);
        var color = colorOf(c), label = kindLabel(c);
        return '<div class="itl-ev itl-pc" style="--itl-ev-color:' + esc(color) + '" data-itl-pulse-card="' + esc(c.card_id) + '">'
            + '<div class="itl-ev__head"><span class="itl-ev__time" title="出卡时刻（数据时刻 ' + esc(c.data_time || '') + '）">'
            + esc(timeOf(c)) + '</span>'
            + '<span class="itl-chip itl-pc__kind" style="background:' + esc(color) + '">' + esc(label) + '</span>'
            + '<span class="itl-pc__title">' + esc(c.title || '') + '</span>'
            + (c.lane && c.lane !== label && c.kind !== '开盘主攻' ? '<span class="itl-ev__tag">' + esc(c.lane) + '</span>' : '') + '</div>'
            + (c.text && c.text !== c.title ? '<div class="itl-ev__sub">' + esc(c.text) + '</div>' : '')
            + stocksHtml(c) + '</div>';
    }

    /** 事件流里的快卡条目：t 取它落在的分钟节点，同分钟里排在个股卡、事件前面。 */
    function streamEntries(data) {
        return list(data).map(function (c, i) {
            return {t: c.node_minute, seq: 300000 + i, html: card(c)};
        });
    }

    /** 单张快卡的 HTML（局部重画只替换变了的那几张时用，timeline_live_host.js）。 */
    function cardHtml(c) { return card(c); }

    return {streamEntries: streamEntries, cardHtml: cardHtml, colorOf: colorOf};
})();
