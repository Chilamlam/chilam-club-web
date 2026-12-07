/**
 * 盘中解析 · 右栏「涨速跌速榜」的尺寸齿轮（2026-11-05 用户定；11-06 方向卡片列去掉后挂在涨速跌速表表头工具区最右边；11-09 晚起只调宽度）：
 * 点开调涨速跌速榜的宽度；面板照中栏今日拉升表那个齿轮（减、手动输入、加，回车或点别处生效，「还原」回默认），存本机 itl-rwatch-size
 * （原来的方向小栏宽度、表高度两项不再读）。
 *   - 默认：宽度按表格内容（同原来），面板里显示当前实际值；高度不再可调（2026-11-09 晚用户定）：右栏下方小 Tab 区吸顶、高一屏，
 *     涨速跌速榜占满这块的高度，表在块内上下滚；
 *   - 设了宽度后表在块里横向滚动（不设时按内容定宽、不滚）；
 *   - 齿轮按钮由涨速跌速表每次重画表头时带上（宿主给 SpeedBoard 的 opts.headExtra 返回 gearHtml），面板挂在 .itl-rwatch 上、不随表头重画；
 *     面板右边缘对齐齿轮（齿轮在表头最右边），点面板外面收起，Esc 走全站 QPEscStack 一次退一层。
 * 用法：var size = new IntradayTimelineWatchSize.WatchSize(rwatchEl); size.syncGear()（表头重画后）; size.destroy()。
 */
window.IntradayTimelineWatchSize = (function () {
    'use strict';

    var STORE_KEY = 'itl-rwatch-size';
    var GEAR_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"'
        + ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle>'
        + '<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21'
        + 'a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15'
        + 'a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06'
        + 'A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06'
        + 'a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>';
    // w 涨速跌速榜宽；def 为 null 表示按内容（不写行内尺寸）
    var SPEC = {
        w: {label: '涨速跌速榜宽度', def: null, min: 400, max: 3000, step: 50},
    };
    var KEYS = ['w'];

    function gearHtml() {
        return '<button type="button" class="qp-dropdown-toggle qp-dropdown-toggle--icon itl-rwatch__gear" data-itl-rw-gear'
            + ' aria-expanded="false" aria-haspopup="dialog" title="设置涨速跌速榜宽度" aria-label="设置涨速跌速榜宽度">'
            + ((window.IntradayTimelineAbnLite && window.IntradayTimelineAbnLite.GEAR_SVG) || GEAR_SVG) + '</button>';   // 图标同中栏两个齿轮
    }

    function load() {
        var out = {w: null};
        try {
            var saved = JSON.parse(window.localStorage.getItem(STORE_KEY) || '{}') || {};
            KEYS.forEach(function (k) {
                var v = Number(saved[k]);
                if (isFinite(v) && v >= SPEC[k].min && v <= SPEC[k].max) out[k] = Math.round(v);
            });
        } catch (e) { /* 读不了按默认 */ }
        return out;
    }

    function WatchSize(el) {
        this.el = el;
        this.speed = el.querySelector('.itl-speed');
        this.size = load();
        this.open = false;
        var doc = window.document;
        var pop = doc.createElement('div');
        pop.className = 'itl-abn__pop itl-rwatch__pop';
        pop.hidden = true;
        pop.setAttribute('role', 'group');
        pop.setAttribute('aria-label', '涨速跌速榜尺寸');
        pop.innerHTML = KEYS.map(function (k) {
            var s = SPEC[k];
            return '<span class="itl-size__label">' + s.label + '</span>'
                + '<button type="button" class="itl-size__btn" data-itl-rw-step="-1" data-itl-rw-key="' + k + '" aria-label="' + s.label + '减 ' + s.step + 'px">−</button>'
                + '<input type="number" class="itl-abn__hin" data-itl-rw-val="' + k + '" min="' + s.min + '" max="' + s.max + '" step="' + s.step + '"'
                + ' aria-label="' + s.label + '（像素），回车生效" title="填像素，回车或点别处生效">'
                + '<button type="button" class="itl-size__btn" data-itl-rw-step="1" data-itl-rw-key="' + k + '" aria-label="' + s.label + '加 ' + s.step + 'px">+</button>';
        }).join('') + '<button type="button" class="itl-size__btn itl-size__reset" data-itl-rw-reset title="回到默认（按表格内容）">还原</button>';
        el.appendChild(pop);
        this.pop = pop;
        var self = this;
        this._onClick = function (event) {
            var t = event.target;
            if (!t || !t.closest) return;
            if (t.closest('[data-itl-rw-gear]')) { self.toggle(!self.open); return; }
            var step = t.closest('[data-itl-rw-step]');
            if (step && pop.contains(step)) {
                var k = step.getAttribute('data-itl-rw-key');
                self.set(k, self.current(k) + Number(step.getAttribute('data-itl-rw-step')) * SPEC[k].step);
                return;
            }
            if (t.closest('[data-itl-rw-reset]')) self.reset();
        };
        el.addEventListener('click', this._onClick);
        this._onChange = function (event) {
            var input = event.target.closest && event.target.closest('[data-itl-rw-val]');
            if (!input) return;
            var v = Math.round(Number(input.value));
            if (String(input.value).trim() === '' || !isFinite(v) || v <= 0) { self._fill(); return; }   // 清空或乱填：保持原值
            self.set(input.getAttribute('data-itl-rw-val'), v);
        };
        pop.addEventListener('change', this._onChange);
        pop.addEventListener('keydown', function (event) {
            if (event.key === 'Enter' && event.target.matches && event.target.matches('[data-itl-rw-val]')) event.target.blur();
        });
        this._onDocDown = function (event) {
            if (!self.open || pop.contains(event.target) || (event.target.closest && event.target.closest('[data-itl-rw-gear]'))) return;
            self.toggle(false);
        };
        doc.addEventListener('mousedown', this._onDocDown, true);
        this.apply();
    }

    /** 当前实际值（没设过时量页面上的）。 */
    WatchSize.prototype.current = function (k) {
        if (this.size[k] != null) return this.size[k];
        var el = this.speed;
        var v = el ? el.offsetWidth : 0;
        return v || SPEC[k].min;
    };

    WatchSize.prototype.set = function (k, v) {
        if (!SPEC[k]) return;
        this.size[k] = Math.max(SPEC[k].min, Math.min(SPEC[k].max, Math.round(v)));
        this._save();
        this.apply();
    };

    WatchSize.prototype.reset = function () {
        this.size = {w: null};
        this._save();
        this.apply();
    };

    WatchSize.prototype._save = function () {
        try { window.localStorage.setItem(STORE_KEY, JSON.stringify(this.size)); } catch (e) { /* 存不了只影响下次打开 */ }
    };

    WatchSize.prototype.apply = function () {
        if (this.speed) {
            this.speed.style.width = this.size.w != null ? this.size.w + 'px' : '';
            this.speed.classList.toggle('is-wsized', this.size.w != null);
        }
        this._fill();
    };

    WatchSize.prototype._fill = function () {
        var self = this;
        Array.prototype.forEach.call(this.pop.querySelectorAll('[data-itl-rw-val]'), function (input) {
            if (window.document.activeElement !== input) input.value = String(self.current(input.getAttribute('data-itl-rw-val')));
        });
    };

    WatchSize.prototype.toggle = function (open) {
        this.open = !!open;
        this.pop.hidden = !this.open;
        this.syncGear();
        var stack = window.QPEscStack;
        if (this.open) {
            this._fill();
            var gear = this.el.querySelector('[data-itl-rw-gear]');
            if (gear) {   // 面板右边缘对齐齿轮（齿轮在表头最右边，左对齐会伸出右栏）
                var g = gear.getBoundingClientRect(), a = this.el.getBoundingClientRect();
                this.pop.style.top = Math.round(g.bottom - a.top + 4) + 'px';
                this.pop.style.left = Math.max(0, Math.round(g.right - a.left - this.pop.offsetWidth)) + 'px';
            }
            if (stack && stack.push) stack.push(this.pop, () => this.toggle(false));
        } else if (stack && stack.remove) {
            stack.remove(this.pop);
        }
    };

    /** 表头重画后（齿轮按钮是新的）：按钮的开合状态补上。 */
    WatchSize.prototype.syncGear = function () {
        var gear = this.el.querySelector('[data-itl-rw-gear]');
        if (!gear) return;
        gear.setAttribute('aria-expanded', this.open ? 'true' : 'false');
        gear.classList.toggle('is-open', this.open);
    };

    WatchSize.prototype.destroy = function () {
        this.el.removeEventListener('click', this._onClick);
        window.document.removeEventListener('mousedown', this._onDocDown, true);
        if (window.QPEscStack && window.QPEscStack.remove) window.QPEscStack.remove(this.pop);
        this.pop.remove();
    };

    return {WatchSize: WatchSize, gearHtml: gearHtml, SPEC: SPEC, STORE_KEY: STORE_KEY};
})();
