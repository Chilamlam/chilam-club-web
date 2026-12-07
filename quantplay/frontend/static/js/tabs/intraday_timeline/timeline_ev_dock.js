/**
 * 盘中解析 · 事件流块（2026-11-05 起在页面最右边竖着一列；2026-11-11 用户定：挪到右栏最上面成一条宽行，一眼看到最新的两张卡片就够，
 * 卡片一列、每张占满这一行的宽度，内容横着排、卡片矮）。只管这一块的版面，事件流的内容、点卡片选分钟、
 * 「事件流 / 未归因」小 Tab 仍由宿主（tab_intraday_timeline.js 的 _renderStream）画：
 *   - 位置：右栏最上面一块，宽度跟右栏，下面直接是涨速跌速榜那排小 Tab；小 Tab 那一行下面是卡片区，新的在上，定高（--itl-evdock-h），
 *     平常露出两张卡，更早的在块内往下滚；内容特别多的卡最高不超过卡片区（样式在 tab_intraday_timeline.css），展开后是完整的卡片；
 *   - 展开：「展开」把卡片区从这一行往下展开到视口底部、留出左下角通知中心按钮的位置，盖在下面的表上，块内上下滚动，方便回看整天的事件；
 *     占位块大小不变，下面的版面不动。再点「收起」回到一行。展开状态不记忆，刷新后是收起；不绑 Esc（本页 Esc 是「回到实时」）；
 *   - 高度：小 Tab 那一行右端一个齿轮（公共图标按钮），面板照今日拉升表那个：减、手动输入（回车或点别处生效）、加、还原；
 *     一档 20px、80～480px，存本机 itl-evdock-h，默认 170px（一张带说明行的卡加一张普通卡正好露全）；点外面收起，Esc 走全站 QPEscStack；
 *   - 无数据的日子（「暂未生成」看板）整块隐藏（三栏本身也隐藏）。
 * 用法：var dock = new IntradayTimelineEvDock.EvDock(dockEl); dock.setBlank(true); dock.destroy()。
 */
window.IntradayTimelineEvDock = (function () {
    'use strict';

    var BOTTOM_GAP = 12;      // 展开后底边离视口底的留白
    var NOTICE_FALLBACK = 64; // 量不到通知中心按钮时给它留的高度
    var HEIGHT = {key: 'itl-evdock-h', def: 170, min: 80, max: 480, step: 20};

    function clampH(v) {
        var n = Math.round(Number(v));
        return isFinite(n) && n > 0 ? Math.min(HEIGHT.max, Math.max(HEIGHT.min, n)) : HEIGHT.def;
    }

    function readH() {
        try {
            var v = window.localStorage.getItem(HEIGHT.key);
            return v == null ? HEIGHT.def : clampH(v);
        } catch (e) { return HEIGHT.def; }   // 读不了按默认
    }

    /** 左下角通知中心按钮（alert_floating_ball.js）的上沿；没有或不可见时返回 null。 */
    function noticeTop() {
        var els = ['afb-bar', 'afb-mini-ball'].map(function (id) { return document.getElementById(id); });
        var tops = els.filter(function (el) {
            return el && typeof el.getBoundingClientRect === 'function' && el.getClientRects().length;
        }).map(function (el) { return el.getBoundingClientRect().top; }).filter(function (t) { return t > 0; });
        return tops.length ? Math.min.apply(null, tops) : null;
    }

    function EvDock(el) {
        this.el = el;
        this.col = el.querySelector('.itl-evcol');
        this.btn = el.querySelector('[data-itl-ev-expand]');
        this.expanded = false;
        this.height = readH();
        this.gear = el.querySelector('[data-itl-ev-gear]');
        this.pop = this._buildPop();
        this.hin = this.pop ? this.pop.querySelector('[data-itl-ev-hval]') : null;
        this._applyH();
        var self = this;
        if (this.btn) this.btn.addEventListener('click', function () { self.setExpanded(!self.expanded); });
        this._onH = function (event) {
            var t = event.target;
            if (!t || !t.closest) return;
            if (t.closest('[data-itl-ev-gear]')) { self.togglePop(self.pop && self.pop.hidden); return; }
            var b = t.closest('[data-itl-ev-h]');
            if (b && el.contains(b)) {
                var step = Number(b.getAttribute('data-itl-ev-h'));
                self.setHeight(step === 0 ? HEIGHT.def : self.height + step * HEIGHT.step);
            }
        };
        this._onDown = function (event) {
            if (!self.pop || self.pop.hidden || self.pop.contains(event.target) || (self.gear && self.gear.contains(event.target))) return;
            self.togglePop(false);
        };
        window.document.addEventListener('mousedown', this._onDown, true);
        el.addEventListener('click', this._onH);
        if (this.hin) {
            this.hin.min = HEIGHT.min;
            this.hin.max = HEIGHT.max;
            this.hin.step = HEIGHT.step;
            this.hin.addEventListener('change', function () {
                var v = Math.round(Number(self.hin.value));
                if (String(self.hin.value).trim() === '' || !isFinite(v) || v <= 0) { self._applyH(); return; }   // 清空或乱填：保持原值
                self.setHeight(v);
            });
            this.hin.addEventListener('keydown', function (event) { if (event.key === 'Enter') self.hin.blur(); });
        }
        this._onWin = function () { self._schedule(); };
        window.addEventListener('resize', this._onWin);
        window.addEventListener('scroll', this._onWin, {passive: true});
    }

    /** 滚动、窗口变化一帧只算一次（只有展开时要重算高度）。 */
    EvDock.prototype._schedule = function () {
        if (!this.expanded || this._raf) return;
        var self = this;
        var raf = window.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); };
        this._raf = 1;
        raf(function () { self._raf = 0; self.sync(); });
    };

    EvDock.prototype.sync = function () {
        if (this.el.hidden || !this.el.getClientRects().length) return;
        if (this.expanded) this._fit();
    };

    /** 高度面板：同今日拉升表的齿轮面板（标签、−、数字、+、还原一行），挂在块上、盖在卡片区上方。 */
    EvDock.prototype._buildPop = function () {
        if (!this.gear) return null;
        var AL = window.IntradayTimelineAbnLite;
        if (AL && AL.GEAR_SVG) this.gear.innerHTML = AL.GEAR_SVG;
        var pop = window.document.createElement('div');
        pop.className = 'itl-abn__pop itl-evdock__pop';
        pop.hidden = true;
        pop.setAttribute('role', 'group');
        pop.setAttribute('aria-label', '事件流高度');
        pop.innerHTML = '<span class="itl-size__label">事件流高度</span>'
            + '<button type="button" class="itl-size__btn" data-itl-ev-h="-1" aria-label="变矮 ' + HEIGHT.step + 'px">−</button>'
            + '<input type="number" class="itl-abn__hin" data-itl-ev-hval min="' + HEIGHT.min + '" max="' + HEIGHT.max + '" step="' + HEIGHT.step + '"'
            + ' aria-label="事件流高度（像素），回车生效" title="填像素高度，回车或点别处生效">'
            + '<button type="button" class="itl-size__btn" data-itl-ev-h="1" aria-label="加高 ' + HEIGHT.step + 'px">+</button>'
            + '<button type="button" class="itl-size__btn itl-size__reset" data-itl-ev-h="0" title="回到默认 ' + HEIGHT.def + 'px">还原</button>';
        this.el.appendChild(pop);
        return pop;
    };

    EvDock.prototype.togglePop = function (open) {
        if (!this.pop) return;
        this.pop.hidden = !open;
        if (this.gear) {
            this.gear.setAttribute('aria-expanded', open ? 'true' : 'false');
            this.gear.classList.toggle('is-open', !!open);
        }
        var stack = window.QPEscStack;
        if (open) {
            this._applyH();
            if (stack && stack.push) stack.push(this.pop, () => this.togglePop(false));
        } else if (stack && stack.remove) {
            stack.remove(this.pop);
        }
    };

    EvDock.prototype.setHeight = function (h) {
        this.height = clampH(h);
        try { window.localStorage.setItem(HEIGHT.key, String(this.height)); } catch (e) { /* 存不了只影响下次打开 */ }
        this._applyH();
    };

    EvDock.prototype._applyH = function () {
        this.el.style.setProperty('--itl-evdock-h', this.height + 'px');
        if (this.hin && window.document.activeElement !== this.hin) this.hin.value = String(this.height);
    };

    /** 展开高度：从这一块的上沿到视口底，减去通知中心按钮占的高度；不低于收起时的高度。 */
    EvDock.prototype._fit = function () {
        if (!this.col) return;
        var rect = this.el.getBoundingClientRect();
        var nt = noticeTop();
        var bottom = (nt != null ? nt : window.innerHeight - NOTICE_FALLBACK) - BOTTOM_GAP;
        this.col.style.height = Math.max(Math.round(rect.height), Math.round(bottom - rect.top)) + 'px';
    };

    EvDock.prototype.setExpanded = function (on) {
        this.expanded = !!on;
        this.el.classList.toggle('is-expanded', this.expanded);
        if (this.btn) {
            this.btn.textContent = this.expanded ? '收起' : '展开';
            this.btn.setAttribute('aria-expanded', this.expanded ? 'true' : 'false');
            this.btn.title = this.expanded ? '收回到原来的高度' : '向下展开到页面底部，方便回看整天的事件';
        }
        if (this.expanded) this.sync();
        else if (this.col) this.col.style.height = '';
    };

    /** 无数据的日子（「暂未生成」看板）整块不显示，并收回展开。 */
    EvDock.prototype.setBlank = function (blank) {
        this.el.hidden = !!blank;
        if (blank && this.expanded) this.setExpanded(false);
    };

    EvDock.prototype.destroy = function () {
        this.el.removeEventListener('click', this._onH);
        window.document.removeEventListener('mousedown', this._onDown, true);
        if (this.pop && window.QPEscStack && window.QPEscStack.remove) window.QPEscStack.remove(this.pop);
        window.removeEventListener('resize', this._onWin);
        window.removeEventListener('scroll', this._onWin);
    };

    return {EvDock: EvDock, HEIGHT: HEIGHT};
})();
