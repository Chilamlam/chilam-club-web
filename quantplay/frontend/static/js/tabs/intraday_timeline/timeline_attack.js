/**
 * 盘中盯盘 · 开盘主攻的呼吸灯（2026-11-07 用户定，方案 docs/需求&专项/__归档_需求&专项/261107-盘中重点信号/方案-CC.md 第七、十一节）。
 * 规则在后台（L2 intraday_market_read/open_attack.py），这里只从整包的盘面快卡（kind=开盘主攻）查此刻该亮谁：
 *   - 一张卡念出来后亮 LIT_SECONDS 秒；同一方向以最新一张为准；
 *   - 最多亮 MAX_LIT 个方向：最新说的第一个方向（level 1，亮得最明显），上一个第二个方向（level 2，淡一档）；
 *   - 演练或回看按游标算，实时按北京时间算，和卡片、语音一个时刻。
 * 谁用：「所有概念」「关注概念」的概念行（亮的方向在所有概念里置顶）、Tab 上面的「当前拉升」方片（亮的边框闪）、涨速榜和今日拉升的「拉升概念」格。
 * 卡变了发 itl:attack（概念表重画），同时发 itl:pull（涨速榜重画）。
 */
window.IntradayTimelineAttack = (function () {
    'use strict';

    var KIND = '开盘主攻';
    var EVENT = 'itl:attack';
    var PULL_EVENT = 'itl:pull';
    var LIT_SECONDS = 600;
    var MAX_LIT = 2;
    var days = {};        // 交易日 → 这天的卡（按数据时刻）
    var keys = {};        // 交易日 → 卡号指纹（没变就不广播）

    function secOf(t) {
        var p = String(t || '').split(':');
        return Number(p[0]) * 3600 + Number(p[1]) * 60 + Number(p[2] || 0);
    }

    function nowSec() {
        var policy = window.QPRefreshPolicy;
        if (policy && policy.beijing) return policy.beijing().seconds;
        var d = new Date(Date.now() + 8 * 3600 * 1000);
        return d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
    }

    /** 页面拿到某一天的整包（或演练截到游标的包）时调用；开盘主攻的卡变了就广播。 */
    function setCards(tradeDate, cards) {
        if (!tradeDate) return;
        var rows = (cards || []).filter(function (c) { return c && c.kind === KIND; }).slice().sort(function (a, b) {
            return secOf(a.data_time) - secOf(b.data_time);
        });
        var key = rows.map(function (c) { return c.card_id; }).join('|');
        days[tradeDate] = rows;
        if (keys[tradeDate] === key) return;
        keys[tradeDate] = key;
        [EVENT, PULL_EVENT].forEach(function (name) {
            window.document.dispatchEvent(new window.CustomEvent(name, {detail: {tradeDate: tradeDate}}));
        });
    }

    /** at = {tradeDate, minute}（minute 为空是实时）→ 此刻亮的方向 [{name, code, level, time, title, text}]，第一个方向在前。 */
    function litAt(at) {
        var rows = at && at.tradeDate ? days[at.tradeDate] : null;
        if (!rows || !rows.length) return [];
        var minute = at.minute ? String(at.minute) : '';
        var ref = minute ? secOf(minute.length === 5 ? minute + ':00' : minute) : nowSec();
        var out = [], seen = {};
        for (var i = rows.length - 1; i >= 0 && out.length < MAX_LIT; i--) {
            var card = rows[i], extra = card.extra || {}, name = extra.concept || card.lane;
            var gap = ref - secOf(card.data_time);
            if (gap < 0) continue;
            if (seen[name]) continue;
            seen[name] = true;
            if (gap >= LIT_SECONDS) continue;
            out.push({name: name, code: extra.code || '', level: out.length + 1, time: String(card.data_time).slice(0, 5),
                      title: card.title || name, text: card.text || ''});
        }
        return out;
    }

    /** 这个方向此刻的灯：0 不亮，1 第一个方向，2 第二个方向。 */
    function levelOf(name, at) {
        var lit = litAt(at);
        for (var i = 0; i < lit.length; i++) if (lit[i].name === name) return lit[i].level;
        return 0;
    }

    return {setCards: setCards, litAt: litAt, levelOf: levelOf, EVENT: EVENT, KIND: KIND, LIT_SECONDS: LIT_SECONDS, MAX_LIT: MAX_LIT};
})();
