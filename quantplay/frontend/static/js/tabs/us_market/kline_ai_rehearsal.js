/** 核心期权「AI 盯盘演练」（2026-10-08，P0-美股K线AI盯盘 方案 10.11）。
 *
 * 用途：盘前在回放日把实时效果完整走一遍——全局回放游标按所选速度自动前进，游标新跨过的盯盘事件按实时路径处理
 * （悬浮球计未读、闪横条、排队播语音；表格闪烁），不调模型、不花钱。
 * - 入口：回放日在核心期权分钟回放控件第二行（`.us-market-option-replay-meta`，可换行，不会被第一行的定宽网格截断）
 *   放「演练」按钮，点开锚定浮层选起始时间（游标在 09:30～11:30 内取游标，否则 09:30）与速度（每 2 / 5 / 10 秒推进
 *   1 分钟，速度存本机）；演练中换成「暂停 / 继续」「停止」和速度切换，速度随时可调、立即生效（方案 10.14）。
 * - 时钟：演练时钟就是回放游标。本模块记住自己最后一次推到的分钟（expected）；游标与它不一致说明用户拖了游标或点信号
 *   跳了时间，记为「跳转」：从新位置继续，并让盯盘条把新位置之前的事件当成历史（只进列表、不响不闪）。
 * - 结束：切到实时、换交易日、点停止或推到回放轴末尾时停止，通知盯盘条恢复原状态（悬浮球实时列表、清空语音队列）。
 * 宿主是盯盘条 `kline_ai_strip.js`：提供 context()（与盯盘条同一份交易日与游标）、seek(HH:MM)（跳全局回放游标，
 * 成功返回 true）与 onState(state)（'start' / 'tick' / 'jump' / 'pause' / 'resume' / 'stop'）。
 */
window.UsMarketKlineAiRehearsal = (function () {
    'use strict';

    var SPEEDS = [2, 5, 10];
    var DEFAULT_SPEED = 5;
    var SETTINGS_KEY = 'us-market-kline-ai-rehearsal-v1';
    var AI_OPEN = '09:30';
    var AI_CLOSE = '11:30';
    var MAX_GAP = 10;      // 回放轴缺分钟时最多往后找 10 分钟，找不到算到了末尾

    function escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function addMinutes(hhmm, delta) {
        var parts = String(hhmm || '').split(':').map(Number);
        if (parts.length < 2 || !parts.every(isFinite)) return null;
        var total = parts[0] * 60 + parts[1] + delta;
        if (total < 0 || total >= 24 * 60) return null;
        return String(Math.floor(total / 60)).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0');
    }

    /** 起始时间默认值：游标落在 AI 盯盘时段（09:30～11:30）内取游标，否则 09:30（历史日默认游标在收盘）。 */
    function defaultStart(minute) {
        return minute && minute >= AI_OPEN && minute <= AI_CLOSE ? minute : AI_OPEN;
    }

    function loadSpeed() {
        try {
            var saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
            return SPEEDS.indexOf(Number(saved.speed)) >= 0 ? Number(saved.speed) : DEFAULT_SPEED;
        } catch (_) { return DEFAULT_SPEED; }
    }

    function saveSpeed(speed) {
        try { localStorage.setItem(SETTINGS_KEY, JSON.stringify({speed: speed})); } catch (_) { /* 只影响下次默认 */ }
    }

    function ball() {
        return window.AlertFloatingBall || null;
    }

    class Rehearsal {
        constructor(options) {
            this.options = options || {};
            this.state = null;            // null（未演练）/ 'running' / 'paused'
            this.day = null;
            this.expected = null;         // 本模块最后一次推到的游标分钟 HH:MM
            this.speed = loadSpeed();
            this.resetPending = false;
            this.message = '';
            this.popover = null;
            this._timer = null;
            this.host = null;
            this._outside = (event) => {
                if (this.popover && !this.popover.contains(event.target)
                        && !(this.host && this.host.contains(event.target))) this._closePopover();
            };
            this._keydown = (event) => { if (event.key === 'Escape') this._closePopover(); };
            document.addEventListener('pointerdown', this._outside);
            document.addEventListener('keydown', this._keydown);
        }

        active() {
            return Boolean(this.state);
        }

        /** 盯盘条取一次「是否要把当前可见事件重置为历史」：开始与每次跳转后各一次。 */
        takeReset() {
            var pending = this.resetPending;
            this.resetPending = false;
            return pending;
        }

        /**
         * 每次盯盘条重画（以及本模块推进前）对一次表：切实时 / 换日 → 停止；游标不是自己推到的分钟 → 跳转，
         * 从新位置继续并重新计时。返回 'idle' / 'stop' / 'jump' / 'tick'。
         */
        sync(context) {
            if (!this.state) return 'idle';
            if (!context || context.realtime || context.day !== this.day) {
                this.stop('已切换日期或回到实时，演练结束');
                return 'stop';
            }
            if (context.minute && context.minute !== this.expected) {
                this.expected = context.minute;
                this.resetPending = true;
                if (this.state === 'running') this._schedule();
                this.render();
                return 'jump';
            }
            return 'tick';
        }

        start(startMinute, speed) {
            var context = this._context();
            if (!context || context.realtime) return false;
            this.speed = SPEEDS.indexOf(Number(speed)) >= 0 ? Number(speed) : this.speed;
            saveSpeed(this.speed);
            var target = this._seekFrom(startMinute || defaultStart(context.minute), 0);
            if (!target) {
                this.message = '回放轴上没有 ' + startMinute + ' 这一分钟，请等轴加载完再试';
                this.render();
                return false;
            }
            this.day = context.day;
            this.expected = target;
            this.state = 'running';
            this.resetPending = true;
            this.message = '';
            this._closePopover();
            this._schedule();
            this._emit('start');
            this.render();
            return true;
        }

        pause() {
            if (this.state !== 'running') return;
            this.state = 'paused';
            this._clearTimer();
            this._emit('pause');
            this.render();
        }

        resume() {
            if (this.state !== 'paused') return;
            this.state = 'running';
            this._schedule();
            this._emit('resume');
            this.render();
        }

        /** 演练中切换速度：立即按新间隔计时，不重开、不清已播的提示；选择存本机。 */
        setSpeed(speed) {
            if (SPEEDS.indexOf(Number(speed)) < 0) return;
            this.speed = Number(speed);
            saveSpeed(this.speed);
            if (this.state === 'running') this._schedule();
            this.render();
        }

        stop(message) {
            if (!this.state) return;
            this.state = null;
            this.day = null;
            this.expected = null;
            this.resetPending = false;
            this.message = message || '';
            this._clearTimer();
            this._emit('stop');
            this.render();
        }

        /** 推进一分钟；推进前先对表，用户刚跳过时间就只认新位置、本轮不再前进。 */
        _advance() {
            if (this.state !== 'running') return;
            var result = this.sync(this._context());
            if (result === 'stop') return;
            if (result === 'jump') { this._emit('tick'); return; }
            var next = this._seekFrom(this.expected, 1);
            if (!next) { this.stop('已推到回放轴末尾，演练结束'); return; }
            this._emit('tick');
            this.render();
        }

        /** 从 base 往后 offset 分钟起找回放轴上存在的分钟并跳过去；先记 expected 再跳，宿主同步改游标时不会被误判为跳转。 */
        _seekFrom(base, offset) {
            for (var step = offset; step <= offset + MAX_GAP; step += 1) {
                var minute = addMinutes(base, step);
                if (!minute) return null;
                var previous = this.expected;
                this.expected = minute;
                if (typeof this.options.seek === 'function' && this.options.seek(minute)) return minute;
                this.expected = previous;
            }
            return null;
        }

        _schedule() {
            this._clearTimer();
            this._timer = setInterval(() => this._advance(), this.speed * 1000);
        }

        _clearTimer() {
            if (this._timer) clearInterval(this._timer);
            this._timer = null;
        }

        _context() {
            return typeof this.options.context === 'function' ? this.options.context() : null;
        }

        _emit(state) {
            if (typeof this.options.onState === 'function') this.options.onState(state);
        }

        /** 控件挂到分钟回放控件右侧；只在回放日（非实时）显示。宿主每秒调用，DOM 没变化时不重写。 */
        mount(context) {
            var meta = document.querySelector('#us-market-core-option-replay .us-market-option-replay-meta');
            if (!meta) return;
            if (!this.host || !meta.contains(this.host)) {
                this.host = document.createElement('span');
                this.host.className = 'usm-ai-rh';
                this.host.addEventListener('click', (event) => this._onClick(event));
                meta.insertBefore(this.host, meta.firstChild);
                this._renderedKey = null;
            }
            this.host.hidden = !this.state && (!context || context.realtime);
            this.render();
        }

        render() {
            if (!this.host) return;
            var key = (this.state || '') + '|' + this.expected + '|' + this.speed + '|' + this.message;
            if (key === this._renderedKey) return;
            this._renderedKey = key;
            var note = this.message ? '<span class="usm-ai-rh-note">' + escapeHtml(this.message) + '</span>' : '';
            if (!this.state) {
                this.host.innerHTML = '<button type="button" class="usm-ai-rh-btn" data-usm-ai-rh="open"'
                    + ' aria-haspopup="dialog" title="把游标按实时节奏自动往前推，盯盘提示按实时处理（播报、未读、闪烁）">演练</button>'
                    + note;
                return;
            }
            var running = this.state === 'running';
            var speed = this.speed;
            var speeds = window.SelectionControls && typeof window.SelectionControls.buildGroup === 'function'
                ? window.SelectionControls.buildGroup({label: '每分钟', kind: 'single', dataAttribute: 'data-usm-ai-rh-speed-now',
                    items: SPEEDS.map(function (value) {
                        return {value: String(value), label: value + ' 秒', selected: value === speed};
                    })}) : '';
            this.host.innerHTML = '<span class="usm-ai-rh-state">演练 ' + escapeHtml(this.expected || '') + '</span>'
                + '<button type="button" class="usm-ai-rh-btn is-on" data-usm-ai-rh="'
                + (running ? 'pause' : 'resume') + '" title="演练中：每 ' + this.speed + ' 秒推进 1 分钟">'
                + (running ? '暂停演练' : '继续演练') + '</button>'
                + '<button type="button" class="usm-ai-rh-btn" data-usm-ai-rh="stop" title="停止演练，悬浮球恢复演练前的状态">停止</button>'
                + speeds;
        }

        _onClick(event) {
            var pick = event.target.closest('[data-usm-ai-rh-speed-now]');
            if (pick) { this.setSpeed(pick.dataset.usmAiRhSpeedNow); return; }
            var button = event.target.closest('[data-usm-ai-rh]');
            if (!button) return;
            var action = button.dataset.usmAiRh;
            if (action === 'open') {
                if (this.popover) this._closePopover(); else this._openPopover(button);
            } else if (action === 'pause') {
                this.pause();
            } else if (action === 'resume') {
                this.resume();
            } else if (action === 'stop') {
                this.stop('');
            }
        }

        _voiceState() {
            var instance = ball() && ball()._instance;
            return instance ? Boolean(instance._voiceOn) : null;
        }

        _openPopover(anchor) {
            var context = this._context() || {};
            var popover = document.createElement('div');
            popover.className = 'usm-ai-rh-popover';
            popover.setAttribute('role', 'dialog');
            popover.setAttribute('aria-label', 'AI 盯盘演练设置');
            var speed = this.speed;
            var group = window.SelectionControls && typeof window.SelectionControls.buildGroup === 'function'
                ? window.SelectionControls.buildGroup({label: '每推进 1 分钟用', kind: 'single',
                    dataAttribute: 'data-usm-ai-rh-speed', items: SPEEDS.map(function (value) {
                        return {value: String(value), label: value + ' 秒', selected: value === speed};
                    })}) : '';
            popover.innerHTML = '<div class="usm-ai-rh-title">AI 盯盘演练</div>'
                + '<label class="usm-ai-rh-field">起始时间（美东）<input type="time" step="60" min="09:30" max="16:00"'
                + ' value="' + defaultStart(context.minute) + '" data-usm-ai-rh-start></label>'
                + '<div class="usm-ai-rh-field">' + group + '</div>'
                + '<div class="usm-ai-rh-voice" data-usm-ai-rh-voice></div>'
                + '<div class="usm-ai-rh-desc">游标按所选速度自动往前走，主表、K 线、热力图和成分股照常跟随；新跨过的推送和升级'
                + '按实时处理：悬浮球计未读、横条闪烁、排队播报，表格里这只股票闪 10 秒（游标再进 3 分钟就停）；演练中可随时改速度；撤销、降级、恢复只标出、不响。'
                + '拖游标或点信号跳时间后从新位置继续。不调模型、不写入本机保存的实时列表，停止后恢复原样。</div>'
                + '<div class="usm-ai-rh-actions"><button type="button" class="usm-ai-rh-btn is-on" data-usm-ai-rh-go>开始演练</button>'
                + '<button type="button" class="usm-ai-rh-btn" data-usm-ai-rh-cancel>取消</button></div>';
            popover.addEventListener('click', (event) => {
                var pick = event.target.closest('[data-usm-ai-rh-speed]');
                if (pick) {
                    speed = Number(pick.dataset.usmAiRhSpeed);
                    popover.querySelectorAll('[data-usm-ai-rh-speed]').forEach(function (node) {
                        var selected = Number(node.dataset.usmAiRhSpeed) === speed;
                        node.classList.toggle('selected', selected);
                        node.setAttribute('aria-checked', String(selected));
                    });
                } else if (event.target.closest('[data-usm-ai-rh-voice-on]')) {
                    if (ball() && typeof ball().setVoiceOn === 'function') ball().setVoiceOn(true);
                    this._renderVoice();
                } else if (event.target.closest('[data-usm-ai-rh-go]')) {
                    var input = popover.querySelector('[data-usm-ai-rh-start]');
                    this.start(input && input.value ? input.value.slice(0, 5) : AI_OPEN, speed);
                } else if (event.target.closest('[data-usm-ai-rh-cancel]')) {
                    this._closePopover();
                }
            });
            document.body.appendChild(popover);
            this.popover = popover;
            this._renderVoice();
            if (typeof window.computeAnchoredBox !== 'function') return;
            var box = window.computeAnchoredBox(anchor, {width: 380, anchorBelow: true, verticalGap: 6, height: 300});
            var zoom = box.zoom || 1;
            var left = Math.max(8, Math.min(anchor.getBoundingClientRect().left / zoom,
                window.innerWidth / zoom - box.width - 8));
            popover.style.cssText = 'position:fixed; left:' + left + 'px; top:' + box.top + '; transform:'
                + box.transform + '; width:' + box.width + 'px; max-height:' + box.maxHeight + 'px;';
        }

        /** 语音开关在悬浮球里，默认关；演练前提示一下当前状态，关着时给一个打开入口。 */
        _renderVoice() {
            var node = this.popover && this.popover.querySelector('[data-usm-ai-rh-voice]');
            if (!node) return;
            var on = this._voiceState();
            node.innerHTML = on === null ? '悬浮球未加载，演练时不会播报'
                : on ? '悬浮球语音播报：开' : '悬浮球语音播报：关（关着听不到播报）'
                    + '<button type="button" class="usm-ai-rh-btn" data-usm-ai-rh-voice-on>打开语音</button>';
        }

        _closePopover() {
            if (this.popover) this.popover.remove();
            this.popover = null;
        }

        destroy() {
            this.stop('');
            this._closePopover();
            document.removeEventListener('pointerdown', this._outside);
            document.removeEventListener('keydown', this._keydown);
            if (this.host) this.host.remove();
        }
    }

    Rehearsal.helpers = {addMinutes: addMinutes, defaultStart: defaultStart, SPEEDS: SPEEDS};
    return Rehearsal;
})();
