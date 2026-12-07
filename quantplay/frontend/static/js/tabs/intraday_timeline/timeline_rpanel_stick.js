/**
 * A 股盯盘右栏下方小 Tab 面板的「标题、工具栏、表头吸住，只滚表体」（2026-11-09 晚用户定）。
 * 面板（.itl-rpanel--ft / --review）是块内唯一的滚动区；各面板的内容由不同的共享组件画（筛选表、前排龙种、我的关注、竞价异动股、
 * 潜在补涨、竞价题材成分股），DOM 各不一样，所以这里不改组件，按统一规则找出「表格上方的那几块」让它们吸住：
 *   - 找面板里第一张看得见的表，沿它往上到面板的每一层，收集排在它前面的、看得见的、非绝对定位的兄弟块，按文档顺序排好；
 *   - 第一块吸在滚动区上沿（top = -面板上内边距，顺带盖住那条会透出表格行的内边距），后面每块 top = 上一块 top + 上一块高度，
 *     只量高度、不量位置，所以面板滚着时内容重画也算得一样；块加 itl-rstick（白底、层级，样式在 tab_intraday_timeline.css）；
 *   - 表头紧贴最后一块下沿：写进面板的 CSS 变量 --itl-rhead，CSS 让面板里所有 thead 吸在这个位置（thead 每次重画是新节点，变量放在稳定的面板上）。
 * 重算时机：面板内容增删（MutationObserver，组件每次刷新会重画标题、工具栏和表）、面板尺寸变化（工具栏换行）、切小 Tab；隐藏的面板跳过。
 * 涨速跌速榜不走这里：它本来就是表头区固定、表格区自己滚，表头吸顶只靠 CSS。
 * 用法：var stick = IntradayTimelineRpanelStick.create(rpanelsEl); stick.sync()（切小 Tab 后）; stick.destroy()。
 */
window.IntradayTimelineRpanelStick = (function () {
    'use strict';

    var PANEL_SEL = '.itl-rpanel--ft, .itl-rpanel--review';
    var STICK_CLASS = 'itl-rstick';

    function visible(el) {
        return !el.hidden && el.getClientRects().length > 0;
    }

    /** 表格上方要吸住的块（文档顺序）；找不到表时返回 null。 */
    function headPieces(panel) {
        var table = Array.prototype.find.call(panel.querySelectorAll('table'), visible);
        if (!table) return null;
        var pieces = [];
        for (var node = table; node && node !== panel; node = node.parentElement) {
            for (var s = node.previousElementSibling; s; s = s.previousElementSibling) {
                var pos = window.getComputedStyle(s).position;
                if (pos === 'absolute' || pos === 'fixed' || !visible(s)) continue;   // 加载遮罩、弹出层不算
                pieces.push(s);
            }
        }
        pieces.sort(function (a, b) {
            return a.compareDocumentPosition(b) & window.Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
        });
        return pieces;
    }

    /** 给一个面板排一次：各块的吸附位置与表头位置。 */
    function layout(panel) {
        var pieces = headPieces(panel);
        Array.prototype.forEach.call(panel.querySelectorAll('.' + STICK_CLASS), function (el) {
            if (!pieces || pieces.indexOf(el) < 0) {
                el.classList.remove(STICK_CLASS);
                el.style.top = '';
            }
        });
        if (!pieces) {
            panel.style.removeProperty('--itl-rhead');
            return;
        }
        var top = -(parseFloat(window.getComputedStyle(panel).paddingTop) || 0);
        pieces.forEach(function (el) {
            el.classList.add(STICK_CLASS);
            var v = top + 'px';
            if (el.style.top !== v) el.style.top = v;
            top += el.getBoundingClientRect().height;
        });
        var head = top + 'px';
        if (panel.style.getPropertyValue('--itl-rhead') !== head) panel.style.setProperty('--itl-rhead', head);
    }

    function Stick(root) {
        this.root = root;
        var self = this;
        this._mo = typeof window.MutationObserver === 'function'
            ? new window.MutationObserver(function () { self.sync(); }) : null;
        if (this._mo) this._mo.observe(root, {childList: true, subtree: true});
        this._ro = typeof window.ResizeObserver === 'function'
            ? new window.ResizeObserver(function () { self.sync(); }) : null;
        if (this._ro) Array.prototype.forEach.call(root.querySelectorAll(PANEL_SEL), function (p) { self._ro.observe(p); });
        this.sync();
    }

    /**
     * 重排看得见的面板。直接排、不等下一帧：两个观察器的回调本来就在绘制之前、一批变化只回调一次，
     * 等 requestAnimationFrame 的话浏览器标签页在后台时不触发，切回来会先闪一帧没吸住的样子。
     */
    Stick.prototype.sync = function () {
        if (!this.root) return;
        Array.prototype.forEach.call(this.root.querySelectorAll(PANEL_SEL), function (p) {
            if (visible(p)) layout(p);
        });
    };

    Stick.prototype.destroy = function () {
        if (this._mo) this._mo.disconnect();
        if (this._ro) this._ro.disconnect();
        this.root = null;
    };

    return {
        create: function (root) { return root ? new Stick(root) : null; },
        layout: layout,
    };
})();
