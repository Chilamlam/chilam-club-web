/**
 * 股指期权 · 轻量演练的播报排队（tab_index_option.js 调用）。演练条本身复用盘中解析的 IntradayTimelineDrill.DrillBar
 * （每几秒走几分钟、上/下1分钟、拖进度条、退出），每走一步 Tab 按「截到这一分钟」重新取一次整天数据，把新出现的事件交给这里排队播。
 * 排队规则（10-14 用户定）：
 *   - 重点（进语音的三问结论）一定播：push 返回的 Promise 要等重点都播完才落定，演练条等它落定才走下一步，所以时间会停住等结论；
 *   - 其余卡片（没并入结论的盘面信号、外盘、快讯）有空才播，重点排在它们前面；演练已经走到下一步、它还没轮到的就不播了，
 *     只播当下这一步出现的；
 *   - 已并入结论的原信号不单独播（结论里已经说了）。
 * 拖动、跳转、退出演练时 clear()：停下正在播的、清空排队，等着的演练条也放行。
 */
window.IndexOptionDrill = (function () {
    'use strict';

    function important(e) { return !!e.voice; }
    function speakable(e) {
        var d = e.detail || {};
        return !!e.speech && (e.voice || !(d.voice_origin && !d.muted_by));
    }

    /** ``player``：有 play(事件, 播完回调) 与 stop() 的播放器（io_voice.js 的 Announcer）。 */
    function DrillSpeech(player) {
        this.player = player;
        this.queue = [];        // [{e, at}]：at 是它出现的那一步
        this.playing = null;
        this.at = 0;
        this.run = 0;           // clear() 之后，之前那一条的播完回调作废
        this.waiters = [];
    }

    /** 演练走到第 ``at`` 步，这一步新出现 ``events``。返回的 Promise 在重点都播完后落定。 */
    DrillSpeech.prototype.push = function (events, at) {
        var self = this;
        this.at = at;
        (events || []).forEach(function (e) { if (speakable(e)) self.queue.push({e: e, at: at}); });
        this._next();
        return this.settled();
    };

    DrillSpeech.prototype.settled = function () {
        if (!this._holding()) return Promise.resolve();
        var self = this;
        return new Promise(function (resolve) { self.waiters.push(resolve); });
    };

    DrillSpeech.prototype.clear = function () {
        this.run += 1;
        this.queue = [];
        this.playing = null;
        if (this.player) this.player.stop();
        this._release();
    };

    DrillSpeech.prototype._holding = function () {
        return !!(this.playing && important(this.playing)) || this.queue.some(function (x) { return important(x.e); });
    };

    DrillSpeech.prototype._release = function () {
        var waiters = this.waiters;
        this.waiters = [];
        waiters.forEach(function (resolve) { resolve(); });
    };

    /** 播下一条：重点先播；其余只播当下这一步出现的，演练已经走过去的丢掉。 */
    DrillSpeech.prototype._next = function () {
        if (this.playing || !this.player) return;
        var at = this.at;
        this.queue = this.queue.filter(function (x) { return important(x.e) || x.at >= at; });
        if (!this.queue.length) return;
        var k = this.queue.findIndex(function (x) { return important(x.e); });
        var item = this.queue.splice(k < 0 ? 0 : k, 1)[0];
        var self = this;
        var run = this.run;
        this.playing = item.e;
        this.player.play(item.e, function () {
            if (run !== self.run) return;
            self.playing = null;
            self._next();
            if (!self._holding()) self._release();
        });
    };

    return {DrillSpeech: DrillSpeech, speakable: speakable};
})();
