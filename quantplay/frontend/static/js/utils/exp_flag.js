/**
 * QP.expOn — 全局「试验功能」开关（对偶 QP.debugOn）。
 *
 * 用途：控制还没做完、做了一半的功能在线上先不展示。与 debug 的区别：
 *   - debug（QP.debugOn）：调试信息（WiFi 图标/耗时面板），面向开发排查；
 *   - exp  （QP.expOn  ）：试验功能的整体可见性，面向未上线功能收口。
 *
 * URL 带 ?exp=1 → 持久化 localStorage['qp-exp']='1'（之后免带参数）；?exp=0 → 清除。
 * QP.expOn() 读 localStorage 是否为 '1'。默认关：普通访客零感知试验功能。
 *
 * 零 FOUC：试验 Tab 的导航按钮是 HTML 静态渲染的（不像 debug 图标由 JS 动态挂），
 * 若等 JS 遍历隐藏会出现「先显示再消失」闪现。本文件在加载时（同步 <script>，早于
 * Tab 按钮渲染）立即注入 CSS：exp 关 → [data-exp]{display:none!important}；exp 开 → 不注入，
 * 元素按原生 display 显示。后续 JS 注册 Tab 时再二次跳过（防御 URL hash 直达）。
 *
 * 接入：给需要受控的元素加 data-exp 属性即可（导航按钮 / Tab 注册项标记 'exp'）。
 * 将来功能上线要摘开关：删本文件 + 去掉元素上的 data-exp + TAB_REGISTRY 里的 'exp' 标记。
 */
(function () {
    'use strict';
    var KEY = 'qp-exp';

    // URL 带 ?exp=1/0 时落地/清除持久标记（localStorage/URL 不可用则静默，expOn 恒 false）
    try {
        if (typeof window !== 'undefined' && window.location) {
            var params = new URLSearchParams(window.location.search);
            if (params.has('exp')) {
                var v = params.get('exp');
                if (v === '1') localStorage.setItem(KEY, '1');
                else if (v === '0') localStorage.removeItem(KEY);
            }
        }
    } catch (e) { /* 探测性操作，失败无害：expOn 恒 false，普通访客零感知 */ }

    function expOn() {
        try { return localStorage.getItem(KEY) === '1'; } catch (e) { return false; }
    }

    // 零 FOUC：exp 关时注入隐藏样式（同步执行，早于 Tab 按钮渲染，无闪现）
    try {
        if (typeof document !== 'undefined' && !expOn()) {
            var style = document.createElement('style');
            style.id = 'qp-exp-hide';
            style.textContent = '[data-exp]{display:none!important}';
            (document.head || document.documentElement).appendChild(style);
        }
    } catch (e) { /* 注入失败则降级为 JS 遍历隐藏（略有闪现但不影响功能） */ }

    if (typeof window !== 'undefined') {
        window.QP = window.QP || {};
        window.QP.expOn = expOn;
    }
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = { expOn: expOn };   // node 沙箱验证脚本用，浏览器无感
    }
})();
