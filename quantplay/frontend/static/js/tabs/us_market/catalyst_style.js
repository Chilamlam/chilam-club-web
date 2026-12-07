/**
 * 美股「盘前催化」列渲染。
 *
 * 单元格直接显示代表消息的标签（2026-10-07 用户定）：重点写「重大利好 / 重大利空」，一般写「利好 / 利空」，
 * 弱信号写「弱利好 / 弱利空」，中性与待核验都写「中性」，没有消息留空；点标签仍弹出原来的催化卡片。
 * 代表消息与级别由后端读模型给出（``盘前催化.headline``：新消息优先、级别由 catalyst_contract.grade 推出），
 * 前端只负责上色。颜色比 V6 报告的标签淡：重大 = 很浅底色 + 深色字，一般 = 只有字色，弱信号 = 更淡的
 * 红 / 绿字（2026-10-07 用户定，原为灰字），中性与待核验 = 灰字；涨红跌绿，全部取体系色（``QP.c()``）。
 * 标签后跟「利好数 / 利空数」（2026-10-07 用户定）：计数取读模型 ``盘前催化.counts``，与标签同一份事件
 * （焦点池股票是逐股研判的卡片），三档合计、中性不计；有方向的消息不足 2 条时不显示，没有的一边写灰色 0。
 * 完整消息、理由与来源点开时由 UsCatalystPopup 按需取回。
 */
window.UsCatalystStyle = (function () {
    'use strict';

    var FIELD = '盘前催化';
    var HEAD = '盘前催化';

    var STATUS_TEXT = {
        ready: '', partial: '部分', pending: '未分析',
        failed: '失败', empty: '无消息', disabled: '未启用',
    };

    function c(name) { return window.QP && window.QP.c ? window.QP.c(name) : ''; }

    function escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function isEnabled() {
        return !!(window.UsCatalystPopup && typeof window.UsCatalystPopup.register === 'function');
    }

    /** 把响应级详情注册进弹窗目录；面板每次渲染后调用一次。 */
    function registerDetails(date, details) {
        if (!isEnabled() || !date) return;
        window.UsCatalystPopup.register(date, details);
        window.UsCatalystPopup.bind();
    }

    function _label(row) {
        var value = row && row[FIELD];
        return value && typeof value === 'object' ? value : null;
    }

    function _ticker(row) {
        var code = String((row && (row.ticker || row.code || row.stock_code)) || '');
        return code.indexOf('US.') === 0 ? code.slice(3) : code;
    }

    /** 标签配色：方向 × 级别；中性、待核验是灰字，弱信号是比一般档更淡的红 / 绿字。 */
    function tagStyle(headline) {
        var direction = headline.direction;
        var tier = headline.tier || 'normal';
        if (direction !== 'bullish' && direction !== 'bearish') {
            return {color: c('GREY_HEAVY'), bg: '', bold: false};
        }
        var bull = direction === 'bullish';
        if (tier === 'weak') {
            return {color: c(bull ? 'RED_NORMAL' : 'GREEN_6'), bg: '', bold: false};
        }
        if (tier === 'key') {
            return {color: c(bull ? 'CATALYST_BULL_INK' : 'CATALYST_BEAR_INK'),
                bg: c(bull ? 'CATALYST_BULL_BG' : 'CATALYST_BEAR_BG'), bold: true};
        }
        return {color: c(bull ? 'RED_HEAVY' : 'GREEN_HEAVY'), bg: '', bold: false};
    }

    /** 「利好数 / 利空数」：有方向的消息不足 2 条不显示；数为 0 的一边灰色。 */
    function countsHtml(counts) {
        var bull = Number((counts || {}).bullish) || 0;
        var bear = Number((counts || {}).bearish) || 0;
        if (bull + bear < 2) return '';
        var part = function (value, color) {
            return '<span style="color:' + c(value > 0 ? color : 'GREY_HEAVY') + '">' + value + '</span>';
        };
        return '<span class="usmc-counts" title="利好 ' + bull + ' 条 / 利空 ' + bear + ' 条（中性不计）">'
            + part(bull, 'RED_HEAVY') + '<span style="color:' + c('GREY_HEAVY') + '"> / </span>'
            + part(bear, 'GREEN_HEAVY') + '</span>';
    }

    /** 有代表消息就显示标签并提供弹窗入口；没有消息留空。 */
    function renderCell(_value, row) {
        var label = _label(row);
        var ticker = _ticker(row);
        var date = String((row && (row._usCatalystDate || row.trade_date)) || '');
        var headline = (label && label.headline) || {};
        if (!ticker || !date || !label || !(Number(label.total) > 0) || !headline.tag) {
            return { text: '', color: '', align: 'center' };
        }
        var tip = (headline.title || '') + (label.focus && label.focus.label ? '（焦点池逐股研判）' : '');
        var html = '<button type="button" class="usmc-trigger" data-usm-catalyst-code="'
            + escapeHtml(ticker) + '" data-usm-catalyst-date="' + escapeHtml(date) + '"'
            + ' data-usm-catalyst-reason="' + escapeHtml(label.reason || '') + '"'
            + ' title="' + escapeHtml(tip) + '"'
            + ' aria-label="' + escapeHtml(ticker + headline.tag) + '，查看盘前催化详情">'
            + escapeHtml(headline.tag) + '</button>' + countsHtml(label.counts);
        return Object.assign({ text: html, fontSize: 13, align: 'center' }, tagStyle(headline));
    }

    return {
        FIELD: FIELD,
        HEAD: HEAD,
        COLUMN: FIELD,
        renderCell: renderCell,
        tagStyle: tagStyle,
        countsHtml: countsHtml,
        registerDetails: registerDetails,
        statusText: STATUS_TEXT,
    };
})();
