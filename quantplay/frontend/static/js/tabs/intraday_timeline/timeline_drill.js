/**
 * 盘中时间轴 · 演练条（tab_intraday_timeline.js 调用）：把选中的交易日按分钟重走一遍，尽量还原盘中当时看到的样子。
 * 演练条和主图上方的尺寸按钮占同一行：进入演练时换下尺寸按钮，主图位置不变。
 *   - 播放：每隔所选秒数（1/2/3/5/10 秒）把游标往前推所选分钟数（1/2/5 分钟），推到这天最后一分钟自动停；
 *   - 拖动进度条或点「上1分钟 / 下1分钟」（两个按钮挨着放在进度条左边）：先暂停，停在那一分钟看；点「恢复」从那里继续往前走；
 *   - 游标沿交易时段的分钟轴走（11:30 后直接到 13:01）。
 * 本模块只管游标与控件；取那一刻的数据、渲染和语音由宿主在 onSeek(t, reason) 里做（reason：tick 自动前进 / seek 拖动或跳转），
 * onSeek 返回 Promise，自动前进在上一步渲染完以后才排下一步，网络慢时不会叠请求。速度与步长记在本机。
 */
window.IntradayTimelineDrill = (function () {
    'use strict';

    var STORE_KEY = 'itl-drill-v1';
    var INTERVALS = [1, 2, 3, 5, 10];
    var STEPS = [1, 2, 5];
    var DRAG_DEBOUNCE_MS = 120;

    function loadPrefs() {
        var prefs = {interval: 2, step: 1};
        try {
            var saved = JSON.parse(window.localStorage.getItem(STORE_KEY) || '{}');
            if (INTERVALS.indexOf(saved.interval) >= 0) prefs.interval = saved.interval;
            if (STEPS.indexOf(saved.step) >= 0) prefs.step = saved.step;
        } catch (e) { /* 读不到本机存储就用默认 */ }
        return prefs;
    }

    function options(list, current, unit) {
        return list.map(function (v) {
            return '<option value="' + v + '"' + (v === current ? ' selected' : '') + '>' + v + ' ' + unit + '</option>';
        }).join('');
    }

    class DrillBar {
        /** handlers：onSeek(t, reason) → Promise、onPlay()（开始或恢复播放时，在点击里调用）、onPause()（点「暂停」时：宿主清掉演练还没读完的播报，
         *  10-24 用户定——暂停多半是要停下来做别的事）、onExit()。语音开关只在标题行，演练条不重复放。 */
        constructor(host, handlers) {
            this.host = host;
            this.handlers = handlers || {};
            this.prefs = loadPrefs();
            this.axis = [];
            this.maxIdx = 0;
            this.idx = 0;
            this.playing = false;
            this.started = false;
            this.active = false;
            this.timer = null;
            this.dragTimer = null;
            this.runId = 0;
            this.host.innerHTML = '<span class="itl-drill__badge">轻量演练</span>'
                + '<button type="button" class="itl-drill__btn itl-drill__play" data-itl-drill="toggle"></button>'
                + '<label class="itl-drill__opt">每<select data-itl-drill-interval aria-label="几秒走一步">'
                + options(INTERVALS, this.prefs.interval, '秒') + '</select>走<select data-itl-drill-step aria-label="每步几分钟">'
                + options(STEPS, this.prefs.step, '分钟') + '</select></label>'
                + '<button type="button" class="itl-drill__btn itl-drill__step" data-itl-drill="prev">上1分钟</button>'
                + '<button type="button" class="itl-drill__btn itl-drill__step" data-itl-drill="next">下1分钟</button>'
                + '<input type="range" class="itl-drill__slider" data-itl-drill-slider min="0" max="0" value="0" aria-label="演练时间">'
                + '<span class="itl-drill__time" data-itl-drill-time>--:--</span>'
                + '<span class="itl-drill__note" data-itl-drill-note></span>'
                + '<button type="button" class="itl-drill__btn itl-drill__exit" data-itl-drill="exit">退出演练</button>';
            this.host.addEventListener('click', (event) => {
                var btn = event.target.closest('[data-itl-drill]');
                if (!btn) return;
                var action = btn.getAttribute('data-itl-drill');
                if (action === 'toggle' && this.playing) {
                    this.pause();
                    if (this.handlers.onPause) this.handlers.onPause();
                } else if (action === 'toggle') this.play();
                else if (action === 'prev' || action === 'next') this._jump(this.idx + (action === 'next' ? 1 : -1));
                else if (action === 'exit' && this.handlers.onExit) this.handlers.onExit();
            });
            this.host.addEventListener('input', (event) => {
                if (!event.target.matches('[data-itl-drill-slider]')) return;
                // 拖动中：先暂停、只更新时间，停手 120 毫秒或松手（change）后才取数
                var value = Number(event.target.value);   // 先读：暂停会按旧位置重画进度条
                this.pause();
                this.idx = value;
                this._paint();
                if (this.dragTimer) window.clearTimeout(this.dragTimer);
                this.dragTimer = window.setTimeout(() => this._seek(), DRAG_DEBOUNCE_MS);
            });
            this.host.addEventListener('change', (event) => {
                var t = event.target;
                if (t.matches('[data-itl-drill-slider]')) { this._jump(Number(t.value)); return; }
                if (t.matches('[data-itl-drill-interval]')) this.prefs.interval = Number(t.value);
                else if (t.matches('[data-itl-drill-step]')) this.prefs.step = Number(t.value);
                else return;
                try { window.localStorage.setItem(STORE_KEY, JSON.stringify(this.prefs)); } catch (e) { /* 只影响下次 */ }
                if (this.playing) this._schedule(0);
            });
        }

        get current() { return this.axis[this.idx] || null; }

        /** 进入演练：axis 是交易时段分钟轴，lastMinute 是这天最后一分钟（盘中演练当天时只能走到这里），停在 start 不自动播放。 */
        enter(axis, lastMinute, start) {
            this.axis = (axis || []).slice();
            var last = this.axis.indexOf(lastMinute);
            this.maxIdx = last >= 0 ? last : this.axis.length - 1;
            this.idx = Math.max(0, Math.min(this.maxIdx, this.axis.indexOf(start)));
            this.active = true;
            this.started = false;
            this.playing = false;
            var slider = this.host.querySelector('[data-itl-drill-slider]');
            slider.max = String(this.maxIdx);
            return this._seek();
        }

        exit() {
            this.active = false;
            this.pause();
            this.runId += 1;
        }

        play() {
            if (!this.active) return;
            if (this.idx >= this.maxIdx) this.idx = 0;   // 到头后再点播放从开盘重来
            this.playing = true;
            this.started = true;
            if (this.handlers.onPlay) this.handlers.onPlay();
            this._paint();
            this._schedule(this.prefs.interval * 1000);
        }

        pause() {
            this.playing = false;
            if (this.timer) window.clearTimeout(this.timer);
            this.timer = null;
            this._paint();
        }

        _schedule(delay) {
            if (this.timer) window.clearTimeout(this.timer);
            var run = ++this.runId;
            this.timer = window.setTimeout(() => this._tick(run), delay);
        }

        async _tick(run) {
            if (!this.playing || run !== this.runId) return;
            var began = Date.now();
            this.idx = Math.min(this.maxIdx, this.idx + this.prefs.step);
            this._paint();
            try {
                if (this.handlers.onSeek) await this.handlers.onSeek(this.current, 'tick');
            } catch (e) { /* 取数失败由宿主提示；演练照常往前走 */ }
            if (!this.playing || run !== this.runId) return;
            if (this.idx >= this.maxIdx) { this.pause(); return; }
            this._schedule(Math.max(0, this.prefs.interval * 1000 - (Date.now() - began)));
        }

        /** 能否往 delta 方向挪一分钟。 */
        canStep(delta) { return delta > 0 ? this.idx < this.maxIdx : this.idx > 0; }

        /** 挪一分钟（主图上方的上一分钟 / 下一分钟在演练里也走这里）：同演练条的上 / 下1分钟，先暂停。 */
        step(delta) { return this._jump(this.idx + (delta > 0 ? 1 : -1)); }

        _jump(idx) {
            this.pause();
            this.idx = Math.max(0, Math.min(this.maxIdx, idx));
            this._paint();
            return this._seek();
        }

        _seek() {
            if (this.dragTimer) window.clearTimeout(this.dragTimer);
            this.dragTimer = null;
            this._paint();
            return this.handlers.onSeek ? Promise.resolve(this.handlers.onSeek(this.current, 'seek')) : Promise.resolve();
        }

        _paint() {
            var play = this.host.querySelector('[data-itl-drill="toggle"]');
            play.textContent = this.playing ? '暂停' : (this.started ? '恢复' : '开始');
            play.classList.toggle('is-playing', this.playing);
            this.host.querySelector('[data-itl-drill-slider]').value = String(this.idx);
            this.host.querySelector('[data-itl-drill-time]').textContent = String(this.current || '--:--').slice(0, 5);
            this.host.querySelector('[data-itl-drill="prev"]').disabled = this.idx <= 0;
            this.host.querySelector('[data-itl-drill="next"]').disabled = this.idx >= this.maxIdx;
            var note = this.host.querySelector('[data-itl-drill-note]');
            note.textContent = this.idx >= this.maxIdx && this.started ? '已走完' : '';
            note.title = '';
            note.classList.remove('is-error');   // 宿主写进来的出错提示（_statusError）走下一步时换掉
        }
    }

    return {DrillBar: DrillBar};
})();
