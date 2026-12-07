/**
 * 股指期权 · 「刚发生」的闪烁（2026-11-17 第四轮第二期，方案 docs/需求&专项/__归档_需求&专项/P0-股指盯盘第四轮-成分股涨速榜与权重异动/方案-CC.md 3.3）。
 * 三处共用：两张权重股表里这一分钟刚触发单只异动的行、标的表里这一分钟权重股成批异动的那只标的。
 *   - 闪约 SECONDS 秒、涨红跌绿的淡底呼吸，然后自己停（动画次数写在行上，不靠定时器摘类）；
 *   - 表会整张重画：每个键（哪天、哪只、哪一分钟、哪个方向）记下第一次出现的时刻，重画时只给剩下的次数，不会每画一次从头闪 20 秒；
 *     离开这一分钟再回来算新出现，再闪一次；
 *   - 什么时候闪：当天跟随最新、轻量演练走到这一分钟时闪；翻看历史分钟不闪（异动格本身有底色）。
 *     当天实时第一次画只记下不闪（同语音：打开页面时已经在那儿的不算新的）。
 * 判定都在后端（权重股异动表、成批异动事件），这里只管闪。
 */
window.IndexOptionFlash = (function () {
    'use strict';

    var SECONDS = 20;      // 闪多久
    var PERIOD = 1.3;      // 一次呼吸多少秒（同 A股盯盘股名呼吸；样式里的动画时长要和它一致）

    function Tracker() {
        this.start = {};       // 键 → 第一次出现的时刻（毫秒；0 = 只记不闪）
        this.primed = false;   // 当天实时已经画过第一次
    }

    /**
     * 这次画出来的「这一分钟刚发生」的键 → 还要闪几下（不用闪的不在结果里）。
     * opts.active：此刻该不该闪（跟随最新或演练）；opts.live：是不是当天跟随最新（第一次只记不闪）；opts.now 测试用。
     */
    Tracker.prototype.update = function (keys, opts) {
        opts = opts || {};
        var now = opts.now === undefined ? Date.now() : opts.now;
        var prime = !!opts.live && !this.primed;
        var old = this.start;
        var next = {};
        var out = {};
        if (!opts.active) keys = [];     // 不该闪的时候不记：之后进演练、回到跟随最新走到这一分钟，照样算新出现
        (keys || []).forEach(function (key) {
            var started = Object.prototype.hasOwnProperty.call(old, key) ? old[key] : (prime ? 0 : now);
            next[key] = started;
            var left = Math.ceil((SECONDS * 1000 - (now - started)) / (PERIOD * 1000));
            if (started && left > 0) out[key] = left;
        });
        this.start = next;
        if (opts.live) this.primed = true;
        return out;
    };

    /** 行上的属性：方向（up / down）与还要闪几下；``left`` 没有时返回空串。 */
    function attrs(direction, left) {
        return left ? 'data-iow-flash="' + (direction > 0 ? 'up' : 'down') + '" style="--iow-flash-n:' + left + '"' : '';
    }

    return {Tracker: Tracker, attrs: attrs, SECONDS: SECONDS, PERIOD: PERIOD};
})();
