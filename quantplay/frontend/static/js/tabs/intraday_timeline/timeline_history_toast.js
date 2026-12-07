/**
 * A股盯盘、股指盯盘共用的回看条（tab_intraday_timeline.js、tab_index_option.js 调用；2026-10-15 起，11-30 改成带时间轴的一行，
 * 12-02 两页共用）。看盘时手动停到了某一分钟（点了事件、主图、上一分钟等，不再跟随最新），从顶部吸顶区（A 股交易日条）下沿弹出
 * 这一条，一直留着，点「回到实时」或按 Esc 回到实时后才收起。当天实时、历史日、A股盯盘的两种演练都用它；轻量演练拖演练条不算手动停。
 *
 * 两页共用（2026-12-02 用户定）：在一页停到某一分钟，切到另一页时那一页也停到这一分钟、弹出同一条回看条（比如在 A股盯盘回看
 * 10:35，切到股指盯盘看同一刻期权标的怎么走）；在任一页点「回到实时」或按 Esc，两页都回到实时。共用的只有交易日和分钟，
 * 由下面的 review 记着：各页在用户选分钟、回到实时时写，切到前台、数据画好时读并跟过去；演练不读也不写；顶部换了交易日作废。
 *
 * 位置：左沿紧挨整体情绪指标标题行的「5天」下拉右边、右沿到整体情绪指标那块的右沿（不够 DOCK_MIN_WIDTH 时往右伸），
 * 两页顶部都是同一组整体情绪三块，所以回看条在两页的位置一样。弹出后位置固定（fixed，往下滚也挂在吸顶区下沿，不吸不跳；
 * 只在窗口尺寸变了、页面横向滚动时重新对齐那两条边）。
 * 一行：「● 回看 HH:MM」分钟时间轴「上一分钟」「下一分钟」「回到实时」（12-02 用户定：两个翻分钟按钮挨着放在「回到实时」左边，
 * 来回翻分钟时鼠标不用挪远；用文字不用 ◀ ▶，那像播放键）。上一分钟 / 下一分钟只在宿主给了 onStep 时出现，到头时变灰。
 * 时间轴：整天 09:30～15:00 按交易分钟等距排（午休不占地方，11:30 与 13:00 同一处），有数据的那一段填琥珀色；
 * 鼠标在轴上移动时，轴上方浮出橙底「HH:MM」小方块并在轨道画橙色竖线（同顶部日期轴的悬停），吸到最近一个有数据的分钟，
 * 同时告诉宿主（onHover），A股盯盘据此在主图的分时、量能带、泳道上画一根对齐的蓝色虚线（11-30 用户定）；
 * 点一下或拖动松手选中那一分钟（同在主图上点那一分钟）；轴获得焦点后 ← / → 挪一分钟，Home / End 到第一分钟 / 最新一分钟。
 *
 * 配色用浅琥珀底、深琥珀字，显眼但不浓。
 * Esc：只在回看条露着时生效；焦点在输入框里、或页面上开着右键菜单 / 弹窗时不抢（那时 Esc 是关它们的）。
 *   接入 QPEscStack 的弹层（个股弹窗、概念走势、右键菜单、帮助浮层、时间轴各张卡片等）由它在 window 捕获阶段先关掉最上面一层并拦下按键，
 *   本模块收不到；没接入的弹层靠下面 OVERLAYS 判断，并且在捕获阶段先记下按键那一刻有没有弹层开着——
 *   有的弹层在页面加载时就挂了 Esc 监听、排在本模块前面，等本模块执行时它已经把自己关了（10-25 个股弹窗就是这样把回放一起退了）。
 */
window.IntradayTimelineHistoryToast = (function () {
    'use strict';

    var DOCK_GAP = 4;           // 离吸顶区下沿的距离（px）
    var DOCK_LEFT_GAP = 8;      // 左沿离「5天」下拉右沿的距离（px）
    var DOCK_MIN_WIDTH = 760;   // 最窄宽度（px）：再窄时间轴就不好拖了
    var TIP_GAP = 6;            // 悬停小方块下沿离轨道上沿的距离（px）
    /** 时间轴下方写字的刻度：每半小时一个，午休那一处写「11:30/13:00」。 */
    var AXIS_LABELS = ['09:30', '10:00', '10:30', '11:00', '11:30', '13:30', '14:00', '14:30', '15:00'];

    /**
     * 页面上开着会被 Esc 关掉的东西时，Esc 留给它们：概念右键菜单、近期催化弹窗、Tab 颜色菜单、封单增长弹窗、补涨悬停卡片、
     * 帮助浮层、概念走势弹窗、热门概念弹窗、个股详情弹窗、市场龙头弹窗，以及标了 role="dialog" 的其他弹窗。
     * 它们各自在 document 上听 Esc，先后顺序不定，所以要在捕获阶段（任何 document 监听之前）先看它们开着没有，而不是指望它们先处理。
     */
    var OVERLAYS = ['.cn-ctx-menu', '.usmc-popup-host', '.sector-color-menu', '.bsg-popup-anchor', '.itl-cu-card',
                    '.qp-help-popover.is-open', '#cmp-popup', '#hot-concept-popup', '#stock-market-popup',
                    '#market-dragon-popup', '[role="dialog"]'].join(', ');

    /**
     * 两页共用的回看分钟（文件头）：{param: 写的时候顶部交易日选的值（「实时」或日期）, date: 那一页数据的交易日 YYYY-MM-DD,
     * minute: HH:MM}，没在回看时都是 null。param 是各页 getTradeDateParam() 的值，两页共用顶部同一个交易日。
     * read(交易日, 顶部选的值)：
     *   - 顶部换过交易日（和写的时候不一样）：记着的作废，返回 null（回到实时；切回原来的日期也不会再跳回旧分钟）；
     *   - 没在回看：null；
     *   - 记的是这一天：那一分钟（HH:MM）；
     *   - 记的是别的交易日（本页手上还是换日期以前的数据，切过来时整包还在路上）：undefined，调用方先不动，等新数据画好再读。
     * write(交易日, 分钟, 顶部选的值)：用户在某一页选了分钟（HH:MM 或 HH:MM:SS）时写；分钟为空表示回到实时。
     */
    var reviewState = {param: null, date: null, minute: null};
    var review = {
        read: function (tradeDate, param) {
            if (reviewState.minute && reviewState.param !== param) reviewState = {param: null, date: null, minute: null};
            if (!reviewState.minute) return null;
            return reviewState.date === tradeDate ? reviewState.minute : undefined;
        },
        write: function (tradeDate, minute, param) {
            var m = minute && tradeDate ? String(minute).slice(0, 5) : null;
            reviewState = m ? {param: param, date: tradeDate, minute: m} : {param: null, date: null, minute: null};
        },
    };

    function visible(el) {
        if (!el || el.hidden || !el.getClientRects().length) return false;
        var style = window.getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none';
    }

    function overlayOpen() {
        return Array.prototype.some.call(window.document.querySelectorAll(OVERLAYS), visible);
    }

    /** 吸顶导航的下沿（导航高度随窗口宽度换行变化，每次显示时现量）；量不到时贴着窗口顶。 */
    function headerBottom() {
        var header = Array.prototype.filter.call(window.document.querySelectorAll('.tab-header'), function (h) {
            return h.offsetParent && window.getComputedStyle(h).position === 'sticky';
        })[0];
        return header ? Math.ceil(header.getBoundingClientRect().bottom) : 0;
    }

    function editable(el) {
        return !!(el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || '')));
    }

    function pad2(n) { return (n < 10 ? '0' : '') + n; }

    /** 宿主没给分钟轴时的整天交易分钟：09:30～11:30、13:01～15:00（同 A股盯盘 /day 接口的 axis）。 */
    function defaultAxis() {
        var out = [];
        [[570, 690], [781, 900]].forEach(function (span) {
            for (var t = span[0]; t <= span[1]; t += 1) out.push(pad2(Math.floor(t / 60)) + ':' + pad2(t % 60) + ':00');
        });
        return out;
    }

    class HistoryToast {
        /**
         * opts.onBack()：点「回到实时」或按 Esc；opts.onStep(delta)：点「上一分钟」（-1）/「下一分钟」（+1），不给就不出这两个按钮；
         * opts.dock：{anchor() → 左沿紧挨的元素（「5天」下拉），edge() → 右沿对齐的元素（整体情绪指标那块）}；
         * opts.onPick(minute)：在时间轴上点选 / 拖动松手选中的分钟（HH:MM:SS）；
         * opts.onHover(minute | null)：时间轴上悬停或拖动中指着的分钟变了（移出、收起时给 null），宿主据此在主图上画对齐的竖线。
         */
        constructor(opts) {
            this.onBack = (opts && opts.onBack) || function () {};
            this.onStep = (opts && opts.onStep) || null;
            this.onPick = (opts && opts.onPick) || null;
            this.onHover = (opts && opts.onHover) || null;
            this._hovered = null;     // 时间轴上正悬停（或拖动中指着）的分钟，变了才告诉宿主
            this.dock = (opts && opts.dock) || {};
            this.el = null;
            this.tip = null;
            this.shown = false;
            this._axis = [];
            this._axisAt = {};
            this._axisKey = '';
            this._points = [];
            this._pointIdx = [];
            this._selected = null;
            this._preview = null;     // 拖动中（还没松手）指着的分钟
            this._dragging = false;
            this._scrollX = 0;
            this._onMove = (event) => {
                if (!this.shown) return;
                // 弹出后位置固定：竖向滚动不动，只在窗口尺寸变了、页面横向滚动时重新对齐两条边
                if (event && event.type === 'scroll' && window.scrollX === this._scrollX) return;
                this._hover(null);
                this._place(true);
            };
            this._overlayAtKey = false;
            this._onKeyCapture = (event) => {
                if (event.key === 'Escape') this._overlayAtKey = this.shown && overlayOpen();
            };
            this._onKey = (event) => {
                if (!this.shown || event.key !== 'Escape' || event.defaultPrevented || editable(event.target)) return;
                if (this._overlayAtKey || overlayOpen()) return;
                event.preventDefault();
                this.onBack();
            };
            window.addEventListener('keydown', this._onKeyCapture, true);
            window.document.addEventListener('keydown', this._onKey);
        }

        /** 一行：「● 回看 HH:MM」时间轴「上一分钟」「下一分钟」「回到实时」，外加挂在 body 上的悬停小方块（不被吸顶区盖住）。 */
        _ensure() {
            if (this.el) return this.el;
            var el = window.document.createElement('div');
            el.className = 'itl-history-toast';
            el.setAttribute('role', 'status');
            el.innerHTML = '<div class="itl-history-toast__line"><span class="itl-history-toast__dot" aria-hidden="true"></span>'
                + '<span class="itl-history-toast__text"></span></div>'
                + '<div class="itl-history-axis" tabindex="0" role="slider" aria-label="拖动选择要回看的分钟">'
                + '<div class="itl-history-axis__inner"><div class="itl-history-axis__rail"><div class="itl-history-axis__avail"></div></div>'
                + '<div class="itl-history-axis__ticks"></div><div class="itl-history-axis__mark" hidden></div>'
                + '<div class="itl-history-axis__thumb"></div></div></div>'
                + (this.onStep ? '<button type="button" class="itl-history-toast__step" data-step="-1">上一分钟</button>'
                    + '<button type="button" class="itl-history-toast__step" data-step="1">下一分钟</button>' : '')
                + '<button type="button" class="itl-history-toast__back" title="按 Esc 也能回到实时">回到实时</button>';
            el.querySelector('.itl-history-toast__back').addEventListener('click', () => this.onBack());
            el.querySelectorAll('.itl-history-toast__step').forEach((btn) => {
                btn.addEventListener('click', () => { if (this.onStep) this.onStep(Number(btn.getAttribute('data-step'))); });
            });
            window.document.body.appendChild(el);
            var tip = window.document.createElement('div');
            tip.className = 'itl-history-axis-tip';
            tip.hidden = true;
            window.document.body.appendChild(tip);
            this.el = el;
            this.tip = tip;
            this._bindAxis(el.querySelector('.itl-history-axis'));
            return el;
        }

        /** 时间轴的鼠标与键盘：移动只出悬停小方块；按下开始拖，松手选中；← / → 挪一分钟，Home / End 到头。 */
        _bindAxis(axis) {
            axis.addEventListener('pointerdown', (event) => {
                if (event.button !== undefined && event.button !== 0) return;
                var minute = this._snap(event.clientX);
                if (!minute) return;
                event.preventDefault();
                this._dragging = true;
                this._preview = minute;
                if (typeof axis.setPointerCapture === 'function' && event.pointerId !== undefined) {
                    try { axis.setPointerCapture(event.pointerId); } catch (e) { /* 拿不到捕获时照样能点选 */ }
                }
                if (typeof axis.focus === 'function') axis.focus({preventScroll: true});
                this._renderThumb();
                this._hover(minute);
            });
            axis.addEventListener('pointermove', (event) => {
                var minute = this._snap(event.clientX);
                if (!minute) return;
                if (this._dragging && minute !== this._preview) { this._preview = minute; this._renderThumb(); }
                this._hover(minute);
            });
            axis.addEventListener('pointerup', () => {
                if (!this._dragging) return;
                var minute = this._preview;
                this._dragging = false;
                this._preview = null;
                if (minute && minute !== this._selected && this.onPick) this.onPick(minute);
                else this._renderThumb();
            });
            axis.addEventListener('pointercancel', () => {
                this._dragging = false;
                this._preview = null;
                this._renderThumb();
                this._hover(null);
            });
            axis.addEventListener('pointerleave', () => { if (!this._dragging) this._hover(null); });
            axis.addEventListener('keydown', (event) => {
                var key = event.key;
                if ((key === 'ArrowLeft' || key === 'ArrowRight') && this.onStep) {
                    event.preventDefault();
                    this.onStep(key === 'ArrowLeft' ? -1 : 1);
                } else if ((key === 'Home' || key === 'End') && this._points.length && this.onPick) {
                    event.preventDefault();
                    var minute = this._points[key === 'Home' ? 0 : this._points.length - 1];
                    if (minute !== this._selected) this.onPick(minute);
                }
            });
        }

        /** 分钟在整天分钟轴上的序号；不在轴上（如 09:25）时取轴上比它早的分钟数，夹在两头之间。 */
        _index(minute) {
            var at = this._axisAt[minute];
            if (at !== undefined) return at;
            var n = this._axis.filter(function (t) { return t < minute; }).length;
            return Math.min(Math.max(n, 0), this._axis.length - 1);
        }

        /** 分钟在轴上的位置（0～1）。 */
        _frac(minute) {
            var last = this._axis.length - 1;
            return last > 0 ? this._index(minute) / last : 0;
        }

        /** 鼠标横坐标 → 最近一个有数据的分钟（没有数据时返回 null）。 */
        _snap(clientX) {
            if (!this._points.length || !this.el) return null;
            var inner = this.el.querySelector('.itl-history-axis__inner');
            var rect = inner.getBoundingClientRect();
            if (!(rect.width > 0)) return null;
            var f = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
            var target = f * (this._axis.length - 1);
            var idx = this._pointIdx;
            var lo = 0;
            var hi = idx.length - 1;
            while (lo < hi) {   // 第一个序号 ≥ target 的有数据分钟
                var mid = (lo + hi) >> 1;
                if (idx[mid] < target) lo = mid + 1;
                else hi = mid;
            }
            var best = lo > 0 && Math.abs(idx[lo - 1] - target) <= Math.abs(idx[lo] - target) ? lo - 1 : lo;
            return this._points[best];
        }

        /** 换分钟轴与有数据的分钟（每次 show 都给，刻度只在轴变了时重画）。 */
        _setScale(scale, minute) {
            var axis = scale && Array.isArray(scale.axis) && scale.axis.length > 1 ? scale.axis : defaultAxis();
            var key = axis.length + '|' + axis[0] + '|' + axis[axis.length - 1];
            if (key !== this._axisKey) {
                this._axis = axis.slice();
                this._axisAt = {};
                this._axis.forEach((t, i) => { this._axisAt[t] = i; });
                this._axisKey = key;
                this._renderTicks();
            }
            var points = ((scale && scale.points) || []).filter(Boolean).slice().sort();
            this._points = points;
            this._pointIdx = points.map((t) => this._index(t));
            this._selected = minute;
            var avail = this.el.querySelector('.itl-history-axis__avail');
            var a = points.length ? this._frac(points[0]) : 0;
            var b = points.length ? this._frac(points[points.length - 1]) : 0;
            avail.style.left = (a * 100).toFixed(3) + '%';
            avail.style.width = (Math.max(b - a, 0) * 100).toFixed(3) + '%';
            this.el.querySelector('.itl-history-axis').setAttribute('aria-valuetext', String(minute || '').slice(0, 5));
            if (!this._dragging) this._renderThumb();
        }

        _renderTicks() {
            var html = '';
            AXIS_LABELS.forEach((label) => {
                var at = this._axisAt[label + ':00'];
                if (at === undefined) return;
                var left = (at / (this._axis.length - 1) * 100).toFixed(3);
                html += '<span class="itl-history-axis__tick" style="left:' + left + '%"><i></i><b>'
                    + (label === '11:30' ? '11:30/13:00' : label) + '</b></span>';
            });
            this.el.querySelector('.itl-history-axis__ticks').innerHTML = html;
        }

        _renderThumb() {
            var minute = this._preview || this._selected;
            if (!minute) return;
            this.el.querySelector('.itl-history-axis__thumb').style.left = (this._frac(minute) * 100).toFixed(3) + '%';
        }

        /** 悬停小方块与轨道竖线：minute 为空时收起。小方块挂在 body 上，浮在轨道上方，左右不出窗口。 */
        _hover(minute) {
            if (!this.tip) return;
            if ((minute || null) !== this._hovered) {
                this._hovered = minute || null;
                if (this.onHover) this.onHover(this._hovered);
            }
            var mark = this.el.querySelector('.itl-history-axis__mark');
            if (!minute) { this.tip.hidden = true; mark.hidden = true; return; }
            var f = this._frac(minute);
            mark.hidden = false;
            mark.style.left = (f * 100).toFixed(3) + '%';
            var text = minute.slice(0, 5);
            if (this.tip.textContent !== text) this.tip.textContent = text;
            this.tip.hidden = false;
            var inner = this.el.querySelector('.itl-history-axis__inner').getBoundingClientRect();
            var rail = this.el.querySelector('.itl-history-axis__rail').getBoundingClientRect();
            var w = this.tip.offsetWidth;
            var cx = inner.left + f * inner.width;
            var x = Math.min(window.innerWidth - w - 4, Math.max(4, cx - w / 2));
            this.tip.style.left = Math.round(x) + 'px';
            this.tip.style.top = Math.round(rail.top - TIP_GAP - this.tip.offsetHeight) + 'px';
            this.tip.style.setProperty('--itl-tip-arrow', Math.min(w - 5, Math.max(5, cx - x)).toFixed(1) + 'px');
        }

        /**
         * 位置（文件头）：吸顶区下沿下方，左沿紧挨「5天」下拉右边，右沿到整体情绪指标那块的右沿。
         * 显示期间每次刷新都对一遍（布局没变就是原位）；那两块正在重画、一时量不到时保持原位，不跳到兜底位置——
         * 只有刚弹出、窗口尺寸变了、横向滚动时（force）才用兜底：没有「5天」下拉时左沿取那块的左沿，那块也没有时贴窗口左边。
         */
        _place(force) {
            var el = this.el;
            var anchor = this.dock.anchor ? this.dock.anchor() : null;
            var edge = this.dock.edge ? this.dock.edge() : null;
            var ar = anchor && visible(anchor) ? anchor.getBoundingClientRect() : null;
            var er = edge && visible(edge) ? edge.getBoundingClientRect() : null;
            if (!force && (!ar || !er)) return;
            var left = ar ? ar.right + DOCK_LEFT_GAP : (er ? er.left : 8);
            var right = er ? er.right : left + DOCK_MIN_WIDTH;
            right = Math.min(Math.max(right, left + DOCK_MIN_WIDTH), window.innerWidth - 8);
            left = Math.max(8, Math.min(left, right - DOCK_MIN_WIDTH));
            el.style.left = Math.round(left) + 'px';
            el.style.width = Math.round(right - left) + 'px';
            el.style.top = (headerBottom() + DOCK_GAP) + 'px';
            this._scrollX = window.scrollX;
        }

        /**
         * minute：所看的分钟（HH:MM:SS）；为空时收起。steps：{prev, next} 能不能再往前 / 往后挪（不给当作都能）。
         * scale：{axis: 整天分钟轴（不给用 09:30～15:00 的交易分钟）, points: 有数据的分钟}，都是 HH:MM:SS，画时间轴用。
         */
        show(minute, steps, scale) {
            var el = this._ensure();
            el.querySelector('.itl-history-toast__text').textContent = '回看 ' + String(minute || '').slice(0, 5);
            el.querySelectorAll('.itl-history-toast__step').forEach(function (btn) {
                var key = btn.getAttribute('data-step') === '-1' ? 'prev' : 'next';
                btn.disabled = !!steps && !steps[key];
            });
            this._setScale(scale, minute);
            this._place(!this.shown);
            if (this.shown) return;
            this.shown = true;
            window.addEventListener('scroll', this._onMove, true);
            window.addEventListener('resize', this._onMove);
            void el.offsetWidth;   // 先按收起的样子排一次版，再加 show 才有淡入的过渡
            el.classList.add('show');
        }

        hide() {
            if (!this.shown) return;
            this.shown = false;
            this._dragging = false;
            this._preview = null;
            window.removeEventListener('scroll', this._onMove, true);
            window.removeEventListener('resize', this._onMove);
            if (this.el) this.el.classList.remove('show');
            if (this.tip) this._hover(null);
        }

        destroy() {
            this.hide();
            window.removeEventListener('keydown', this._onKeyCapture, true);
            window.document.removeEventListener('keydown', this._onKey);
            if (this.el && this.el.parentNode) this.el.parentNode.removeChild(this.el);
            if (this.tip && this.tip.parentNode) this.tip.parentNode.removeChild(this.tip);
            this.el = null;
            this.tip = null;
        }
    }

    return {HistoryToast: HistoryToast, review: review};
})();
