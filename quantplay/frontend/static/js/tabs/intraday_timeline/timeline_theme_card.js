/**
 * 盘中时间轴 · 题材卡片（2026-10-15，自建题材库 S1）：点小题材共振卡片上的题材名（data-itl-theme-card）弹出。
 * 内容是交易日开盘前题材库重建的结果（/api/intraday_timeline/theme_card）：身份证（层级、类型、大类、新旧档位、上次活跃、沉睡天数）、
 * 历次轮次、核心层与一般层成员、开盘前 30 天的最近消息（开盘前已过期的新闻挂题材消息灰着写「已过期」，10-16）。同一题材同一天只取一次。
 * 挂在 body 上、position: fixed，用公共的 computeAnchoredBox 定位（已处理站内缩放）；再点题材名、点卡片外面、按 Esc 或点「关闭」收起。
 * 成员名字是公共个股名字链接，点击由全站个股详情弹窗接管。
 */
window.IntradayTimelineThemeCard = (function () {
    'use strict';

    var API_URL = '/api/intraday_timeline/theme_card';
    var WIDTH = 460, MAX_HEIGHT = 560;
    var cache = {};
    var pop = null, key = '', bound = false;

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
        });
    }

    function stockLink(m) {
        var color = window.QP_SU && QP_SU.nameColor ? QP_SU.nameColor(m.code) : '';
        return '<span class="stock-name-link itl-tc__stk" data-stock-code="' + esc(m.code) + '" data-stock-name="' + esc(m.name)
            + '" data-stock-market="A"' + (color ? ' style="color:' + color + '"' : '') + '>' + esc(m.name) + '</span>'
            + (m.zt_60d ? '<span class="itl-tc__muted" title="近 60 个交易日因这个题材涨停的次数">' + m.zt_60d + '</span>' : '');
    }

    function row(label, html) {
        return html ? '<div class="itl-tc__row"><span class="itl-tc__key">' + label + '</span><span class="itl-tc__val">' + html + '</span></div>' : '';
    }

    /** 卡片内容（card 来自题材卡片接口）。 */
    function cardHtml(card) {
        if (!card || !card.found) return '<div class="itl-tc__empty">题材库里没有这个题材当天的资料</div>';
        var idParts = [card.level === 2 && card.parent ? '二级 · 上级 ' + esc(card.parent) : '一级', esc(card.kind || ''), esc(card.family || '')]
            .filter(Boolean).join(' · ');
        var state = [esc(card.novelty_note || card.novelty || ''),
                     card.last_burst_date ? '上次活跃 ' + esc(card.last_burst_date) : '',
                     card.dormant_days != null ? '距今 ' + card.dormant_days + ' 个交易日' : '',
                     card.burst_days_60 ? '近 60 日批量涨停 ' + card.burst_days_60 + ' 天' : ''].filter(Boolean).join('；');
        var eps = (card.episodes || []).map(function (ep) {
            return esc(ep[0].slice(0, 7)) + (ep[1] && ep[1] !== ep[0] ? '（' + esc(ep[0].slice(5)) + '～' + esc(ep[1].slice(5)) + '）' : '')
                + ' ' + ep[2] + ' 只';
        }).join('　');
        var core = (card.core || []).map(stockLink).join('、');
        var general = (card.general || []).map(stockLink).join('、')
            + (card.general_total > (card.general || []).length ? '<span class="itl-tc__muted"> 等 ' + card.general_total + ' 只</span>' : '');
        var news = (card.catalysts || []).map(function (c) {
            return '<li' + (c[3] ? ' class="is-expired"' : '') + '><span class="itl-tc__muted">' + esc(String(c[0]).slice(5)) + ' ' + esc(c[1])
                + '</span> ' + esc(c[2]) + (c[3] ? '<span class="itl-tc__muted">（已过期）</span>' : '') + '</li>';
        }).join('');
        return '<div class="itl-tc__head"><b class="itl-tc__name">' + esc(card.name) + '</b><span class="itl-tc__muted">' + idParts + '</span>'
            + '<button type="button" class="itl-tc__close" data-itl-theme-card-close aria-label="关闭">×</button></div>'
            + '<div class="itl-tc__body">'
            + row('状态', state)
            + row('轮次', eps)
            + row('核心 ' + (card.core || []).length, core || '<span class="itl-tc__muted">-</span>')
            + row('一般', general)
            + (news ? '<div class="itl-tc__row"><span class="itl-tc__key">消息</span><ul class="itl-tc__news">' + news + '</ul></div>' : '')
            + '<div class="itl-tc__foot">名字后的数字是近 60 个交易日因这个题材涨停的次数；开盘前按当时能拿到的资料整理，盘中不变</div></div>';
    }

    function close() {
        if (pop && window.QPEscStack) window.QPEscStack.remove(pop);
        if (pop && pop.parentNode) pop.parentNode.removeChild(pop);
        pop = null;
        key = '';
    }

    function place(trigger) {
        var box = typeof window.computeAnchoredBox === 'function' ? window.computeAnchoredBox(trigger, {
            width: WIDTH, gap: 8, anchorBelow: true, verticalGap: 4, height: Math.min(pop.offsetHeight || 240, MAX_HEIGHT),
        }) : {left: 8, top: '8px', width: WIDTH, maxHeight: MAX_HEIGHT};
        pop.style.left = box.left + 'px';
        pop.style.top = box.top;
        pop.style.width = box.width + 'px';
        pop.style.maxHeight = Math.min(box.maxHeight, MAX_HEIGHT) + 'px';
        pop.style.visibility = '';
    }

    function open(trigger) {
        var themeId = trigger.getAttribute('data-itl-theme-card');
        var tradeDate = trigger.getAttribute('data-itl-theme-date') || '';
        var k = tradeDate + '|' + themeId;
        close();
        key = k;
        pop = document.createElement('div');
        pop.className = 'itl-tc';
        pop.setAttribute('role', 'dialog');
        pop.setAttribute('aria-label', '题材卡片');
        pop.style.position = 'fixed';
        pop.style.visibility = 'hidden';
        pop.innerHTML = cache[k] ? cardHtml(cache[k]) : '<div class="itl-tc__empty">读取中…</div>';
        document.body.appendChild(pop);
        if (window.QPEscStack) window.QPEscStack.push(pop, close);   // Esc 只关最上面一层
        place(trigger);
        if (cache[k] || !window.QP || !window.QP.fetchJson) return;
        var url = API_URL + '?trade_date=' + encodeURIComponent(tradeDate) + '&theme_id=' + encodeURIComponent(themeId);
        window.QP.fetchJson(url, {pagePerf: false}).then(function (data) {
            cache[k] = data;
            if (pop && key === k) {
                pop.innerHTML = cardHtml(data);
                if (trigger.isConnected) place(trigger);
            }
        }).catch(function () {
            if (pop && key === k) pop.innerHTML = '<div class="itl-tc__empty">题材卡片读取失败</div>';
        });
    }

    function bind() {
        if (bound) return;
        bound = true;
        document.addEventListener('click', function (event) {
            var target = event.target;
            if (!target || !target.closest) return;
            var trigger = target.closest('[data-itl-theme-card]');
            if (trigger) {
                var k = (trigger.getAttribute('data-itl-theme-date') || '') + '|' + trigger.getAttribute('data-itl-theme-card');
                if (pop && key === k) close(); else open(trigger);
                return;
            }
            if (target.closest('[data-itl-theme-card-close]')) { close(); return; }
            if (pop && !pop.contains(target)) close();
        });
    }

    bind();
    return {cardHtml: cardHtml, open: open, close: close, isOpen: function () { return !!pop; }};
})();
