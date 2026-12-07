/** 热门期权表：金额与涨跌阈值设置面板，以及浏览器本地持久化。 */
window.UsMarketHotOptionsStyleSettings = (function () {
    'use strict';

    var STORAGE_KEY = 'us-market-hot-options-style-settings-v2';
    var FALLBACK_DEFAULTS = {
        amountBlueMaxWan: 10,
        amountOrangeMaxWan: 100,
        amountPurpleMaxWan: 1000,
        atmNegativeBackgroundPct: 50,
        atmNegativeMediumPct: 75,
        atmNegativeDeepPct: 100,
        atmPositiveTextMaxPct: 50,
        atmPositiveLightMaxPct: 100,
        atmPositiveMediumMaxPct: 200,
        atmPositiveDeepMaxPct: 500,
        leftPanelWidth: '1750',
    };
    var LEFT_PANEL_WIDTH_MIN = 600;
    var LEFT_PANEL_WIDTH_MAX = 4000;
    var AMOUNT_KEYS = [
        'amountBlueMaxWan', 'amountOrangeMaxWan', 'amountPurpleMaxWan',
    ];
    var NEGATIVE_KEYS = [
        'atmNegativeBackgroundPct', 'atmNegativeMediumPct', 'atmNegativeDeepPct',
    ];
    var POSITIVE_KEYS = [
        'atmPositiveTextMaxPct', 'atmPositiveLightMaxPct',
        'atmPositiveMediumMaxPct', 'atmPositiveDeepMaxPct',
    ];
    var AMOUNT_FIELDS = [
        {key: 'amountBlueMaxWan', color: 'BLUE_HEAVY', label: '蓝色',
            rangeHtml: function (settings) {
                return '金额小于 ' + thresholdInput(this.key, settings, '蓝色金额上限')
                    + ' 万元';
            }},
        {key: 'amountOrangeMaxWan', color: 'ORANGE_HEAVY', label: '橙色',
            rangeHtml: function (settings) {
                return '金额 ≥ ' + formatNumber(settings.amountBlueMaxWan) + ' 万元，且小于 '
                    + thresholdInput(this.key, settings, '橙色金额上限') + ' 万元';
            }},
        {key: 'amountPurpleMaxWan', color: 'PURPLE_HEAVY', label: '紫色',
            rangeHtml: function (settings) {
                return '金额 ≥ ' + formatNumber(settings.amountOrangeMaxWan) + ' 万元，且小于 '
                    + thresholdInput(this.key, settings, '紫色金额上限') + ' 万元';
            }},
        {key: null, color: 'RED_WINE_DARK', label: '酒红色',
            rangeHtml: function (settings) {
                return '金额 ≥ ' + formatNumber(settings.amountPurpleMaxWan) + ' 万元';
            }},
    ];
    var POSITIVE_FIELDS = [
        {key: 'atmPositiveTextMaxPct', color: 'RED_HEAVY', label: '红字白底',
            rangeHtml: function (settings) {
                return '涨幅 ≤ ' + thresholdInput(this.key, settings, '红字涨幅上限') + '%';
            }},
        {key: 'atmPositiveLightMaxPct', color: 'RED_2', label: '淡红底',
            rangeHtml: function (settings) {
                return formatNumber(settings.atmPositiveTextMaxPct) + '% < 涨幅 ≤ '
                    + thresholdInput(this.key, settings, '淡红背景上限') + '%';
            }},
        {key: 'atmPositiveMediumMaxPct', color: 'RED_5', label: '中红底',
            rangeHtml: function (settings) {
                return formatNumber(settings.atmPositiveLightMaxPct) + '% < 涨幅 ≤ '
                    + thresholdInput(this.key, settings, '中红背景上限') + '%';
            }},
        {key: 'atmPositiveDeepMaxPct', color: 'RED_8', label: '深红底',
            rangeHtml: function (settings) {
                return formatNumber(settings.atmPositiveMediumMaxPct) + '% < 涨幅 ≤ '
                    + thresholdInput(this.key, settings, '深红背景上限') + '%';
            }},
        {key: null, color: 'PURPLE_HEAVY', label: '紫色底',
            rangeHtml: function (settings) {
                return '涨幅 > ' + formatNumber(settings.atmPositiveDeepMaxPct) + '%';
            }},
    ];

    function clone(settings) {
        return Object.assign({}, settings || {});
    }

    function defaultSettings() {
        var defaults;
        if (window.UsMarketRealtimeStyle
                && typeof window.UsMarketRealtimeStyle.getHotOptionsStyleDefaults
                    === 'function') {
            defaults = clone(window.UsMarketRealtimeStyle.getHotOptionsStyleDefaults());
        } else {
            defaults = clone(FALLBACK_DEFAULTS);
        }
        defaults.leftPanelWidth = FALLBACK_DEFAULTS.leftPanelWidth;
        return defaults;
    }

    function nonNegativeFiniteNumber(value, fallback) {
        var number = Number(value);
        return String(value == null ? '' : value).trim() !== ''
            && Number.isFinite(number) && number >= 0 ? number : fallback;
    }

    function normalizeLeftPanelWidth(value, fallback) {
        function parse(source) {
            var raw = String(source == null ? '' : source).trim().toLowerCase();
            if (!raw || raw === 'auto') return 'auto';
            var number = Number(raw);
            if (!Number.isFinite(number)) return null;
            return String(Math.round(Math.max(
                LEFT_PANEL_WIDTH_MIN, Math.min(LEFT_PANEL_WIDTH_MAX, number))));
        }
        var normalized = parse(value);
        if (normalized != null) return normalized;
        normalized = parse(fallback);
        return normalized == null ? FALLBACK_DEFAULTS.leftPanelWidth : normalized;
    }

    function normalize(settings) {
        var source = settings && typeof settings === 'object' ? settings : {};
        var fallback = defaultSettings();
        var result = {};
        function normalizeAscending(keys) {
            var previous = null;
            keys.forEach(function (key) {
                var value = nonNegativeFiniteNumber(source[key], fallback[key]);
                if (previous != null && value <= previous) value = previous + 0.01;
                result[key] = value;
                previous = value;
            });
        }
        normalizeAscending(AMOUNT_KEYS);
        normalizeAscending(NEGATIVE_KEYS);
        normalizeAscending(POSITIVE_KEYS);
        result.leftPanelWidth = normalizeLeftPanelWidth(
            source.leftPanelWidth, fallback.leftPanelWidth);
        return result;
    }

    function formatNumber(value) {
        return String(Number(value));
    }

    function escapeAttribute(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/"/g, '&quot;')
            .replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    function paletteColor(name) {
        var value = window.QP && typeof window.QP.c === 'function'
            ? window.QP.c(name) : null;
        if (!/^#[0-9a-f]{6}$/i.test(String(value || ''))
                && window.QP_PALETTE && window.QP_PALETTE[name]) {
            value = window.QP_PALETTE[name];
        }
        return /^#[0-9a-f]{6}$/i.test(String(value || '')) ? String(value).toLowerCase() : '';
    }

    function thresholdInput(key, settings, label) {
        return '<input class="us-market-hot-options-threshold-input" type="number"'
            + ' min="0" step="any" value="' + escapeAttribute(formatNumber(settings[key])) + '"'
            + ' data-usm-hot-style-threshold="' + escapeAttribute(key) + '"'
            + ' aria-label="' + escapeAttribute(label) + '">';
    }

    function thresholdFieldHtml(field, settings) {
        var color = paletteColor(field.color);
        var colorStyle = color ? ' style="--usm-hot-options-fixed-color:' + color + '"' : '';
        return '<div class="us-market-hot-options-threshold-row">'
            + '<span class="us-market-hot-options-fixed-swatch"' + colorStyle
            + ' aria-hidden="true"></span>'
            + '<b class="us-market-hot-options-threshold-label">' + field.label + '</b>'
            + '<span class="us-market-hot-options-threshold-range">'
            + field.rangeHtml(settings) + '</span></div>';
    }

    function sectionHtml(title, description, fields, settings, className) {
        return '<section class="us-market-hot-options-style-section ' + className + '">'
            + '<div class="us-market-hot-options-style-section-head">'
            + '<strong>' + title + '</strong><small>' + description + '</small></div>'
            + '<div class="us-market-hot-options-threshold-grid">'
            + fields.map(function (field) { return thresholdFieldHtml(field, settings); }).join('')
            + '</div></section>';
    }

    function panelHtml(settings, rankBadgeTopN) {
        var rankTopN = [10, 20, 30, 50].indexOf(Number(rankBadgeTopN)) >= 0
            ? Number(rankBadgeTopN) : 30;
        var fixedDownTextColor = paletteColor('GREEN_HEAVY') || '#267347';
        return '<div class="us-market-hot-options-style-header">'
            + '<div><strong>热门期权样式设置</strong>'
            + '<small>颜色固定，可调整左侧宽度和阈值；修改后立即生效并自动保存在当前浏览器。</small></div>'
            + '<button type="button" class="us-market-hot-options-style-close"'
            + ' data-usm-hot-style-close aria-label="关闭热门期权样式设置">×</button></div>'
            + '<div class="us-market-hot-options-rank-setting">'
            + '<label for="us-market-hot-options-rank-badge-top-n">排名标签</label>'
            + '<select id="us-market-hot-options-rank-badge-top-n"'
            + ' aria-label="期权昨额与期权总额排名标签数量">'
            + '<option value="10"' + (rankTopN === 10 ? ' selected' : '') + '>前 10 名</option>'
            + '<option value="20"' + (rankTopN === 20 ? ' selected' : '') + '>前 20 名</option>'
            + '<option value="30"' + (rankTopN === 30 ? ' selected' : '') + '>前 30 名</option>'
            + '<option value="50"' + (rankTopN === 50 ? ' selected' : '') + '>前 50 名</option>'
            + '</select></div>'
            + '<div class="us-market-hot-options-panel-width-setting">'
            + '<label for="us-market-hot-options-left-panel-width">左侧区域宽度</label>'
            + '<span class="us-market-hot-options-panel-width-input-wrap">'
            + '<input id="us-market-hot-options-left-panel-width" type="number"'
            + ' min="' + LEFT_PANEL_WIDTH_MIN + '" max="' + LEFT_PANEL_WIDTH_MAX + '" step="1"'
            + ' inputmode="numeric" placeholder="自适应" data-usm-hot-left-width'
            + ' value="' + (settings.leftPanelWidth === 'auto'
                ? '' : escapeAttribute(settings.leftPanelWidth)) + '"'
            + ' aria-label="热门期权左侧区域宽度（像素）"><span>px</span></span>'
            + '<small>输入 ' + LEFT_PANEL_WIDTH_MIN + '～' + LEFT_PANEL_WIDTH_MAX
            + ' 像素；留空为自适应。固定后右侧区域不会随表格内容变动。</small></div>'
            + sectionHtml('一、期权金额文字颜色',
                '金额单位为万元；三道输入分别控制蓝色、橙色和紫色的金额上限。',
                AMOUNT_FIELDS, settings, 'is-amount')
            + '<div class="us-market-hot-options-style-divider"></div>'
            + '<section class="us-market-hot-options-style-section is-atm">'
            + '<div class="us-market-hot-options-style-section-head">'
            + '<strong>二、ATM购 / 沽日涨幅</strong>'
            + '<small>涨跌幅按百分比输入；下跌固定绿字白底，仅调整上涨的文字色与背景色分界。</small></div>'
            + '<div class="us-market-hot-options-atm-grid">'
            + '<div class="us-market-hot-options-atm-side"><h4>下跌（固定）</h4>'
            + '<div class="us-market-hot-options-threshold-grid">'
            + '<div class="us-market-hot-options-threshold-row us-market-hot-options-fixed-rule">'
            + '<span class="us-market-hot-options-fixed-swatch" style="background:#fff;" aria-hidden="true"></span>'
            + '<b class="us-market-hot-options-threshold-label" style="color:' + fixedDownTextColor + '">绿字白底</b>'
            + '<span class="us-market-hot-options-threshold-range">所有负值统一弱化，不显示背景色</span>'
            + '</div></div></div>'
            + '<div class="us-market-hot-options-atm-side"><h4>上涨</h4>'
            + '<div class="us-market-hot-options-threshold-grid">'
            + POSITIVE_FIELDS.map(function (field) {
                return thresholdFieldHtml(field, settings);
            }).join('') + '</div></div></div></section>'
            + '<div class="us-market-hot-options-style-footer">'
            + '<button type="button" class="us-market-hot-options-style-reset"'
            + ' data-usm-hot-style-reset>恢复默认设置</button>'
            + '<span>阈值必须从小到大排列；颜色固定为系统色板。</span></div>';
    }

    function load() {
        var result = defaultSettings();
        try {
            var raw = localStorage.getItem(STORAGE_KEY);
            if (raw) result = normalize(JSON.parse(raw));
        } catch (error) { /* 配置损坏或存储不可用时回安全默认值 */ }
        return normalize(result);
    }

    function save(settings) {
        var normalized = normalize(settings);
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
        } catch (error) { /* 存储不可用时仅本次页面生效 */ }
        return normalized;
    }

    function applyToRenderer(settings) {
        if (window.UsMarketRealtimeStyle
                && typeof window.UsMarketRealtimeStyle.setHotOptionsStyleSettings === 'function') {
            window.UsMarketRealtimeStyle.setHotOptionsStyleSettings(settings);
        }
    }

    function bind(options) {
        options = options || {};
        var root = options.root;
        var trigger = options.trigger || (root && root.querySelector(
            '[data-usm-hot-options-style-settings]'));
        var panel = options.panel || (root && root.querySelector(
            '[data-usm-hot-options-style-settings-panel]'));
        if (!root || !trigger || !panel) return null;

        var settings = normalize(options.initial || load());
        applyToRenderer(settings);
        var originalParent = panel.parentNode;
        var originalNextSibling = panel.nextSibling;

        function renderPanel() {
            panel.innerHTML = panelHtml(settings, options.rankBadgeTopN);
        }

        function panelWidth() {
            var zoom = parseFloat(document.documentElement.style.zoom) || 1;
            var viewportWidth = (Number(window.innerWidth) || 1280) / zoom;
            var available = Math.max(320, viewportWidth - 16);
            var natural = panel.scrollWidth || panel.offsetWidth || 760;
            return Math.min(natural, available);
        }

        function positionPanel() {
            if (panel.hidden) return;
            panel.style.width = 'max-content';
            var width = panelWidth();
            if (typeof window.computeAnchoredBox !== 'function') {
                panel.style.left = '8px';
                panel.style.top = '8px';
                panel.style.transform = 'none';
                panel.style.width = width + 'px';
                return;
            }
            var box = window.computeAnchoredBox(trigger, {
                width: width,
                gap: 12,
                anchorVertical: true,
                height: panel.offsetHeight || panel.scrollHeight || 640,
            });
            panel.style.left = box.left + 'px';
            panel.style.top = box.top;
            panel.style.transform = box.transform;
            panel.style.width = box.width + 'px';
            panel.style.maxHeight = box.maxHeight + 'px';
        }

        function setOpen(open) {
            panel.hidden = !open;
            trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
            if (open) {
                renderPanel();
                positionPanel();
            }
        }

        function apply(nextSettings, persist) {
            settings = normalize(nextSettings);
            applyToRenderer(settings);
            if (persist) save(settings);
            renderPanel();
            if (!panel.hidden) positionPanel();
            if (typeof options.onChange === 'function') options.onChange(clone(settings));
        }

        function onTrigger(event) {
            event.stopPropagation();
            setOpen(panel.hidden);
        }

        function onPanelClick(event) {
            var close = event.target.closest('[data-usm-hot-style-close]');
            if (close) {
                setOpen(false);
                return;
            }
            var reset = event.target.closest('[data-usm-hot-style-reset]');
            if (reset) apply(defaultSettings(), true);
        }

        function onPanelChange(event) {
            var widthInput = event.target.closest('#us-market-hot-options-left-panel-width');
            if (widthInput) {
                var nextWidth = clone(settings);
                nextWidth.leftPanelWidth = widthInput.value || 'auto';
                apply(nextWidth, true);
                return;
            }
            var rankSelect = event.target.closest('#us-market-hot-options-rank-badge-top-n');
            if (rankSelect) {
                if (typeof options.onRankBadgeChange === 'function') {
                    options.onRankBadgeChange(Number(rankSelect.value));
                }
                return;
            }
            var input = event.target.closest('[data-usm-hot-style-threshold]');
            if (!input) return;
            var key = input.dataset.usmHotStyleThreshold;
            if (!Object.prototype.hasOwnProperty.call(settings, key)) return;
            var next = clone(settings);
            next[key] = input.value;
            apply(next, true);
        }

        function onPointerDown(event) {
            if (panel.hidden || panel.contains(event.target) || trigger.contains(event.target)) return;
            setOpen(false);
        }

        function onKeyDown(event) {
            if (event.key === 'Escape') setOpen(false);
        }

        renderPanel();
        panel.hidden = true;
        panel.setAttribute('aria-label', '热门期权样式设置');
        if (panel.parentNode !== document.body) document.body.appendChild(panel);

        trigger.addEventListener('click', onTrigger);
        panel.addEventListener('click', onPanelClick);
        panel.addEventListener('change', onPanelChange);
        document.addEventListener('pointerdown', onPointerDown);
        document.addEventListener('keydown', onKeyDown);
        window.addEventListener('resize', positionPanel);

        return {
            getSettings: function () { return clone(settings); },
            setLeftPanelWidth: function (value) {
                var next = clone(settings);
                next.leftPanelWidth = value;
                apply(next, true);
            },
            setRankBadgeTopN: function (value) {
                options.rankBadgeTopN = value;
                renderPanel();
                if (!panel.hidden) positionPanel();
            },
            setOpen: setOpen,
            destroy: function () {
                trigger.removeEventListener('click', onTrigger);
                panel.removeEventListener('click', onPanelClick);
                panel.removeEventListener('change', onPanelChange);
                document.removeEventListener('pointerdown', onPointerDown);
                document.removeEventListener('keydown', onKeyDown);
                window.removeEventListener('resize', positionPanel);
                setOpen(false);
                if (originalParent) {
                    var nextSibling = originalNextSibling
                        && originalNextSibling.parentNode === originalParent
                        ? originalNextSibling : null;
                    originalParent.insertBefore(panel, nextSibling);
                }
            },
        };
    }

    return {
        STORAGE_KEY: STORAGE_KEY,
        LEFT_PANEL_WIDTH_MIN: LEFT_PANEL_WIDTH_MIN,
        LEFT_PANEL_WIDTH_MAX: LEFT_PANEL_WIDTH_MAX,
        defaults: defaultSettings,
        normalizeLeftPanelWidth: normalizeLeftPanelWidth,
        normalize: normalize,
        load: load,
        save: save,
        bind: bind,
    };
})();
