/**
 * 盘中时间轴 · 实盘演练条（tab_intraday_timeline.js 调用；本机调试用）。
 * 和轻量演练（timeline_drill.js，只回看库里已有的结果）不同：实盘演练每分钟真实调用模型、按实盘规则做归因，
 * 结果写调试表 debug_drill.*，页面像看实盘一样跟着最新写下的那一分钟走，语音只读新出现的。
 *   - 起点（默认 09:30，可从盘中任一分钟开始省 Token）、每几秒走一分钟（5/10/20/30/60 秒；60 秒就是实盘节奏）；
 *   - 「开始」起后台演练进程（POST /api/intraday_timeline/live_drill/start，会先清掉这一天的旧调试数据），「停止」结束它；
 *   - 时间轴（开始与退出之间，和轻量演练一样）：从起点到最后写下的那一分钟，往回拖就暂停演练、停在那一分钟看
 *     （右栏涨速榜同时切到那一分钟）；拖到最右、点顶部提示里的「回到实时」或按 Esc 继续往前推；
 *   - 进程状态写在条上（运行中 / 已暂停 / 已停止 / 已跑完；进程报错时显示日志里最后一行有内容的话）；费用写在标题行。
 * 本模块只管控件；取数、渲染、语音由宿主在 handlers 里做：onStart(start, pace)、onStop()、onExit()、onSeek(t)（拖动停手后）。
 * 语音开关只在标题行。
 */
window.IntradayTimelineLiveDrill = (function () {
    'use strict';

    var STORE_KEY = 'itl-live-drill-v1';
    var PACES = [5, 10, 20, 30, 60];

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
        });
    }

    function loadPrefs() {
        var prefs = {start: '09:30', pace: 10};
        try {
            var saved = JSON.parse(window.localStorage.getItem(STORE_KEY) || '{}');
            if (/^\d\d:\d\d$/.test(saved.start || '')) prefs.start = saved.start;
            if (PACES.indexOf(saved.pace) >= 0) prefs.pace = saved.pace;
        } catch (e) { /* 读不到本机存储就用默认 */ }
        return prefs;
    }

    function yuan(v) {
        return v == null ? '--' : '¥' + (v >= 0.1 ? v.toFixed(2) : v.toFixed(4));
    }

    class LiveDrillBar {
        constructor(host, handlers) {
            this.host = host;
            this.handlers = handlers || {};
            this.prefs = loadPrefs();
            this.running = false;
            this.host.innerHTML = '<span class="itl-drill__badge">实盘演练</span>'
                + '<label class="itl-drill__opt">起点<input type="time" class="itl-livedrill__start" data-itl-live-start'
                + ' min="09:30" max="15:00" step="60" value="' + esc(this.prefs.start) + '"></label>'
                + '<label class="itl-drill__opt">每<select data-itl-live-pace aria-label="几秒走一分钟">'
                + PACES.map((v) => '<option value="' + v + '"' + (v === this.prefs.pace ? ' selected' : '') + '>' + v + ' 秒</option>').join('')
                + '</select>走一分钟</label>'
                + '<button type="button" class="itl-drill__btn itl-drill__play" data-itl-live="toggle">开始</button>'
                + '<input type="range" class="itl-drill__slider" data-itl-live-slider min="0" max="0" value="0" disabled'
                + ' aria-label="实盘演练时间轴：往回拖暂停并停在那一分钟看">'
                + '<span class="itl-drill__time" data-itl-live-time>--:--</span>'
                + '<span class="itl-livedrill__state" data-itl-live-state>未开始</span>'
                + '<button type="button" class="itl-drill__btn itl-drill__exit" data-itl-live="exit">退出演练</button>';
            this.host.addEventListener('click', (event) => {
                var btn = event.target.closest('[data-itl-live]');
                if (!btn) return;
                var action = btn.getAttribute('data-itl-live');
                if (action === 'toggle') {
                    if (this.running) { if (this.handlers.onStop) this.handlers.onStop(); }
                    else if (this.handlers.onStart) this.handlers.onStart(this.prefs.start, this.prefs.pace);
                } else if (action === 'exit' && this.handlers.onExit) {
                    this.handlers.onExit();
                }
            });
            this.axis = [];
            this.dragUntil = 0;
            this.dragTimer = null;
            var slider = this.host.querySelector('[data-itl-live-slider]');
            slider.addEventListener('input', () => {
                var t = this.axis[Number(slider.value)];
                this.host.querySelector('[data-itl-live-time]').textContent = t ? t.slice(0, 5) : '--:--';
                this.dragUntil = Date.now() + 1500;   // 拖动中轮询别把滑块拽回去
                window.clearTimeout(this.dragTimer);
                this.dragTimer = window.setTimeout(() => { if (t && this.handlers.onSeek) this.handlers.onSeek(t); }, 150);
            });
            this.host.addEventListener('change', (event) => {
                var t = event.target;
                if (t.matches('[data-itl-live-start]') && /^\d\d:\d\d$/.test(t.value)) this.prefs.start = t.value;
                else if (t.matches('[data-itl-live-pace]')) this.prefs.pace = Number(t.value);
                else return;
                try { window.localStorage.setItem(STORE_KEY, JSON.stringify(this.prefs)); } catch (e) { /* 只影响下次 */ }
            });
        }

        /**
         * 按演练包刷新：runner 是进程状态，as_of 是正在看的分钟，full_last_minute 是最后写下的分钟；
         * axis 是交易时段分钟轴，first 是第一条写下的分钟（时间轴从这里开始）；reviewing 表示正在往回看（已暂停）。
         */
        update(drill, axis, first, reviewing) {
            var runner = (drill && drill.runner) || {};
            this.running = !!runner.running;
            var play = this.host.querySelector('[data-itl-live="toggle"]');
            play.textContent = this.running ? '停止' : '开始';
            play.classList.toggle('is-playing', this.running);
            this.host.querySelectorAll('[data-itl-live-start], [data-itl-live-pace]').forEach((el) => { el.disabled = this.running; });
            var last = drill && (drill.full_last_minute || drill.as_of);
            var at = drill && drill.as_of ? '跑到 ' + String(last).slice(0, 5) : '还没写下第一分钟';
            this._paintSlider(axis || [], first, last, drill && drill.as_of);
            // 点「停止」是强行结束进程，退出码非 0 也不算出错；出错时显示日志里最后一行有内容的话（服务端已跳过 Python 警告）
            var failed = !this.running && !runner.stopped && runner.exit_code != null && runner.exit_code !== 0;
            var state = this.running ? (reviewing || runner.paused ? '已暂停 · ' + at + '，点「回到实时」继续' : '运行中 · ' + at)
                : failed ? '进程出错退出：' + (runner.last_line || '看日志')
                : runner.stopped ? '已停止 · ' + at
                : runner.exit_code === 0 ? '已跑完 · ' + at
                : '未开始';
            var stateEl = this.host.querySelector('[data-itl-live-state]');
            stateEl.textContent = state;
            stateEl.title = (runner.log_tail || []).join('\n') + (runner.log ? '\n日志：' + runner.log : '');
            stateEl.classList.toggle('is-error', failed);
        }

        _paintSlider(axis, first, last, asOf) {
            this.axis = axis;
            var slider = this.host.querySelector('[data-itl-live-slider]');
            var lo = first ? axis.indexOf(first) : -1;
            var hi = last ? axis.indexOf(last) : -1;
            slider.disabled = lo < 0 || hi < 0;
            if (slider.disabled || Date.now() < this.dragUntil) return;
            slider.min = String(lo);
            slider.max = String(hi);
            var idx = asOf ? axis.indexOf(asOf) : hi;
            slider.value = String(idx < 0 ? hi : idx);
            this.host.querySelector('[data-itl-live-time]').textContent = (axis[Number(slider.value)] || '--:--').slice(0, 5);
        }
    }

    return {LiveDrillBar: LiveDrillBar, yuan: yuan};
})();
