/**
 * 刷新让路（2026-12-02 用户定）：用户正展开着一块区域里的下拉框、弹出菜单或问号说明时，这块区域的定时刷新先不重画，
 * 收起后立刻用最新数据补画一次。
 *
 * 起因：前排龙种每次刷新都把整块面板（含工具栏里的「显示数量」下拉框）用 innerHTML 重写一遍。用户刚点开下拉框、
 * 还没来得及选，刷新就把这个下拉框元素删了，浏览器跟着把弹出的选项列表收起——表现是“经常选不中”。A股盯盘副本叠实时
 * 行情每几秒重画一次，最容易撞上。整体情绪天数、盯盘涨速榜前 N 名、各个股表标题行的排名口径菜单、表头问号说明都是同一回事。
 *
 * 用法（在会整块重画、且区域里有下拉框或弹出菜单的绘制入口第一行）：
 *     if (window.QPRefreshHold && QPRefreshHold.defer(host, function () { paint(); })) return;
 *   host 是这次要重画的区域；返回 true 表示用户正在这块里展开着东西，本次不画，收起后自动调一次 fn
 *   （同一 host 只记最后一次，key 可选，默认就是 host）。用户操作引起的重画照常走这条路：选中选项、点菜单项时下拉框
 *   已经收起，不会被拦。
 *
 * 认作“正展开着”的三种：
 *   1. 原生下拉框 <select> 的选项列表开着：浏览器不提供“是否展开”，这里按事件推断——按下下拉框算展开；选中（change）、
 *      失焦、按别处、Esc/Tab/回车、展开 0.3 秒后鼠标移动超过 6 像素（列表开着时浏览器不把鼠标移动交给页面）都算收起；
 *   2. 问号说明开着（.qp-help-toggle[aria-expanded="true"]）：说明浮层挂在问号上，问号被重画掉浮层就关了；
 *   3. 带 data-qp-refresh-hold 的弹出按钮 aria-expanded="true"：菜单画在按钮旁边、跟着区域一起重画的（排名口径）。
 *      菜单挂在 body 上、重画后照样保留的（列设置面板、恢复默认菜单、尺寸齿轮）不要加这个标记——它们里面的改动
 *      本身就要触发重画，加了反而会把改动拦住。
 * 兜底：同一块最多让路 30 秒，过了照常重画，免得开着说明走开后数据一直停着。
 *
 * 规则见 quantplay-web-dev 踩坑台账「定时刷新整块重画，把用户正展开着的下拉框、菜单、问号说明删掉」与 UI 契约 UI-STATE-002。
 */
window.QPRefreshHold = (function () {
    'use strict';

    if (window.QPRefreshHold) return window.QPRefreshHold;

    var MAX_HOLD_MS = 30000;
    var POLL_MS = 250;
    var SELECT_SETTLE_MS = 300;   // 展开后这段时间内的鼠标移动不算收起（按下到列表弹出之间的抖动）
    var SELECT_MOVE_PX = 6;
    var HOLD_SELECTOR = '.qp-help-toggle[aria-expanded="true"], [data-qp-refresh-hold][aria-expanded="true"]';
    var IS_MAC = /Mac/i.test((window.navigator && (window.navigator.platform || window.navigator.userAgent)) || '');

    var _select = null;         // 推断中正展开着的原生下拉框
    var _selectAt = 0;
    var _selectX = 0;
    var _selectY = 0;
    var _pending = new Map();   // key → {host, fn, since}
    var _pollTimer = null;
    var _running = false;       // 正在补画：补画里的再次 defer 不拦，免得超时兜底后又被拦回去

    function _now() { return Date.now(); }

    function _popupSelect(target) {
        var el = target && target.closest ? target.closest('select') : null;
        if (!el || el.disabled || el.multiple || el.size > 1) return null;
        return el;
    }

    function _openSelect(el, event) {
        _select = el;
        _selectAt = _now();
        _selectX = event && typeof event.clientX === 'number' ? event.clientX : 0;
        _selectY = event && typeof event.clientY === 'number' ? event.clientY : 0;
    }

    function _closeSelect() {
        if (!_select) return;
        _select = null;
        _flushSoon();
    }

    /** host 里是否有用户正展开着的东西。 */
    function busy(host) {
        if (!host || !host.querySelector) return false;
        if (_select) {
            if (!_select.isConnected) _select = null;
            else if (host.contains(_select)) return true;
        }
        return !!host.querySelector(HOLD_SELECTOR);
    }

    /** 正展开着就记下 fn、返回 true（本次不画）；否则返回 false，调用方照常画。 */
    function defer(host, fn, key) {
        if (_running || typeof fn !== 'function' || !busy(host)) return false;
        var k = key || host;
        var prev = _pending.get(k);
        _pending.set(k, {host: host, fn: fn, since: prev ? prev.since : _now()});
        _ensurePoll();
        return true;
    }

    function _flush() {
        if (!_pending.size) { _stopPoll(); return; }
        var due = [];
        _pending.forEach(function (item, k) {
            if (!item.host.isConnected) { _pending.delete(k); return; }
            if (!busy(item.host) || _now() - item.since >= MAX_HOLD_MS) {
                _pending.delete(k);
                due.push(item);
            }
        });
        due.forEach(function (item) {
            _running = true;
            try { item.fn(); } catch (e) { console.error('[QPRefreshHold] 补画失败', e); }
            finally { _running = false; }
        });
        if (!_pending.size) _stopPoll();
    }

    function _flushSoon() {
        if (_pending.size) setTimeout(_flush, 0);   // 等这次事件的处理函数先改完状态（如新的显示数量）再补画
    }

    function _ensurePoll() {
        if (!_pollTimer) _pollTimer = setInterval(_flush, POLL_MS);
    }

    function _stopPoll() {
        if (_pollTimer) { clearInterval(_pollTimer); _pollTimer = null; }
    }

    function _onPointerDown(event) {
        var el = _popupSelect(event.target);
        if (el) { _openSelect(el, event); return; }
        _closeSelect();
    }

    function _onKeyDown(event) {
        var el = _popupSelect(event.target);
        var key = event.key;
        if (el && (key === ' ' || ((key === 'ArrowDown' || key === 'ArrowUp') && (event.altKey || IS_MAC)))) {
            _openSelect(el, null);
            _selectAt = 0;   // 键盘展开：之后的鼠标移动照常算收起
            return;
        }
        if (_select && (key === 'Escape' || key === 'Tab' || key === 'Enter')) _closeSelect();
    }

    function _onMouseMove(event) {
        if (!_select || _now() - _selectAt < SELECT_SETTLE_MS) return;
        if (Math.abs(event.clientX - _selectX) > SELECT_MOVE_PX || Math.abs(event.clientY - _selectY) > SELECT_MOVE_PX) {
            _closeSelect();
        }
    }

    function _onSelectDone(event) {
        if (_select && event.target === _select) _closeSelect();
    }

    var doc = window.document;
    var down = window.PointerEvent ? 'pointerdown' : 'mousedown';
    doc.addEventListener(down, _onPointerDown, true);
    doc.addEventListener('keydown', _onKeyDown, true);
    doc.addEventListener('mousemove', _onMouseMove, true);
    doc.addEventListener('change', _onSelectDone, true);
    doc.addEventListener('focusout', _onSelectDone, true);
    doc.addEventListener('visibilitychange', function () { if (doc.hidden) _closeSelect(); });

    return {defer: defer, busy: busy, MAX_HOLD_MS: MAX_HOLD_MS};
})();
