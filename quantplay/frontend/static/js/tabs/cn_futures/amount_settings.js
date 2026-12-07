/** 国内期货金额配色：复用热门期权浮层皮肤与公共锚定定位，配置独立保存。 */
window.CnFuturesAmountSettings = (function () {
    'use strict';
    var KEY = 'cn-futures-amount-colors-v1';
    var DEFAULTS = window.CnFuturesRealtimeStyle.AMOUNT_DEFAULTS;
    function valid(value) {
        return value && Object.keys(DEFAULTS).every(function (key) {
            return typeof value[key] === 'number' && Number.isFinite(value[key]) && value[key] >= 0;
        }) && value.futuresB > value.futuresA && value.optionsB > value.optionsA;
    }
    function load() {
        try {
            var saved = JSON.parse(localStorage.getItem(KEY));
            // 旧试用默认值升级为用户确认值，其余自定义区间保持不变。
            if (saved && saved.futuresA === 100 && saved.futuresB === 500
                    && saved.optionsA === 1000 && saved.optionsB === 10000) return Object.assign({}, DEFAULTS);
            if (valid(saved)) return Object.assign({}, saved);
        } catch (_) { /* 存储不可用时使用默认值。 */ }
        return Object.assign({}, DEFAULTS);
    }
    function bind(options) {
        var trigger = options.trigger, panel = options.panel;
        if (!trigger || !panel) return null;
        var settings = load(), parent = panel.parentNode, next = panel.nextSibling;
        function section(label, prefix, unit, description) {
            var inputs = ['A', 'B'].map(function (key) {
                var name = prefix + key;
                return '<label>' + key + ' <input class="us-market-hot-options-threshold-input" type="number"'
                    + ' min="0" step="any" data-cnf-amount="' + name + '" value="' + settings[name] + '"'
                    + ' aria-label="' + label + key + '阈值（' + unit + '）"> ' + unit + '</label>';
            }).join('　');
            return '<section class="us-market-hot-options-style-section"><strong>' + label + '</strong>'
                + '<p>' + description + '</p><div>' + inputs + '</div><p>'
                + '<span style="color:' + QP.c('BLUE_HEAVY') + '">≤ A 蓝色</span>　'
                + '<span style="color:' + QP.c('ORANGE_HEAVY') + '">A～B 橘色</span>　'
                + '<span style="color:' + QP.c('RED_WINE_DARK') + '">≥ B 酒红色</span></p></section>';
        }
        function render() {
            panel.innerHTML = '<div class="us-market-hot-options-style-section-head"><strong>金额文字配色</strong>'
                + '<button type="button" data-cnf-amount-close>关闭</button></div>'
                + section('期货金额', 'futures', '亿', '总额、五日均额')
                + section('期权金额', 'options', '万', '期权昨额、期权总额、购总额、沽总额及 ATM 成交额')
                + '<p data-cnf-amount-error role="status"></p><button type="button" data-cnf-amount-reset>恢复默认</button>';
        }
        function position() {
            if (panel.hidden) return;
            var box = window.computeAnchoredBox(trigger, {width: 520, gap: 8, anchorVertical: true,
                height: panel.offsetHeight || 330});
            Object.assign(panel.style, {left: box.left + 'px', top: box.top,
                transform: box.transform, width: box.width + 'px', maxHeight: box.maxHeight + 'px'});
        }
        function open(value) {
            panel.hidden = !value;
            trigger.setAttribute('aria-expanded', String(value));
            if (value) { render(); position(); }
        }
        function save() {
            try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch (_) { /* 仍在当前页面生效。 */ }
            options.onChange(Object.assign({}, settings));
        }
        function change(event) {
            if (!event.target.matches('[data-cnf-amount]')) return;
            var proposed = {};
            panel.querySelectorAll('[data-cnf-amount]').forEach(function (input) {
                proposed[input.dataset.cnfAmount] = input.value.trim() === '' ? NaN : Number(input.value);
            });
            var error = panel.querySelector('[data-cnf-amount-error]');
            if (!valid(proposed)) { error.textContent = '请输入非负数，且每组 B 必须大于 A；当前仍使用上次有效配置。'; return; }
            settings = proposed;
            error.textContent = '';
            save();
        }
        function triggerClick() { open(panel.hidden); }
        function panelClick(event) {
            if (event.target.closest('[data-cnf-amount-close]')) open(false);
            if (event.target.closest('[data-cnf-amount-reset]')) {
                settings = Object.assign({}, DEFAULTS); render(); save(); position();
            }
        }
        function outside(event) {
            if (!panel.hidden && !panel.contains(event.target) && !trigger.contains(event.target)) open(false);
        }
        function keydown(event) { if (event.key === 'Escape') open(false); }
        document.body.appendChild(panel);
        trigger.addEventListener('click', triggerClick);
        panel.addEventListener('change', change);
        panel.addEventListener('click', panelClick);
        document.addEventListener('pointerdown', outside);
        document.addEventListener('keydown', keydown);
        window.addEventListener('resize', position);
        window.addEventListener('scroll', position, true);
        open(false);
        return {getSettings: function () { return Object.assign({}, settings); }, destroy: function () {
            trigger.removeEventListener('click', triggerClick);
            panel.removeEventListener('change', change);
            panel.removeEventListener('click', panelClick);
            document.removeEventListener('pointerdown', outside);
            document.removeEventListener('keydown', keydown);
            window.removeEventListener('resize', position);
            window.removeEventListener('scroll', position, true);
            open(false);
            parent.insertBefore(panel, next && next.parentNode === parent ? next : null);
        }};
    }
    return {bind: bind, load: load, DEFAULTS: DEFAULTS};
})();
