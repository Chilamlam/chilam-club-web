/**
 * 股指期权 · 左栏卡片的细节小弹框（tab_index_option.js 调用）。2026-11-17 第四轮第一期：右栏原来的「这一分钟的事件」卡片区和相关个股表
 * 去掉了（卡片只在左列，右栏下面换成成分股涨速榜 io_members.js），原来放在那里的三样细节改成卡片上的「详」小弹框
 * （全站 HelpPopover 的节点通道：鼠标停上去看，点一下固定，从按钮侧下方展开、不盖住这张卡片；左边卡片本身仍然不展开，10-15 用户定）：
 *   - 外盘事件：各组动得最多的美股（组、美股、窗口涨跌、相对昨收）；
 *   - 快讯：发布时间、分级理由、标题与原文；
 *   - 方向事件（方向急动、方向稳步、方向快讯）：期权对应表——标的、方向在里面的权重、这段贡献、期权、每动 1% 约动多少
 *     （权重 × 那一分钟的有效杠杆，涨看认购、跌看认沽），按敏感度降序。
 *   - 权重股成批异动（11-17 第二期）：同向异动的这批股——权重、3 分钟涨跌、是平常的几倍、对标的的贡献。
 * 其余事件没有「详」。另导出 codesOf：一条事件涉及的 A 股代码（成分股涨速榜用它把这几只淡底标出）。
 * bindFeed 每次事件流重画后调用：给这一版卡片上的「详」挂上内容（事件流整块重画，开着的小弹框会随之关掉）。
 */
window.IndexOptionDetail = (function () {
    'use strict';

    var P = function () { return window.IndexOptionPanels; };
    var F = function () { return window.IndexOptionFeed; };
    var CH = function () { return window.IndexOptionChart || {US_SHORT: {}}; };

    function esc(text) { return P().esc(text); }
    function keyOf(e) { return e.minute + '|' + e.key; }

    /** 一条事件涉及的 A 股代码（去重，按事件里的顺序）。 */
    function codesOf(e) {
        var d = e.detail || {};
        var out = [];
        if (e.kind === 'stock' && e.subject) out.push(e.subject);
        (d.members || []).concat(d.contrib || []).concat(d.leaders || []).concat(d.stocks || []).forEach(function (x) { if (x.code) out.push(x.code); });
        return out.filter(function (code, i) { return /^(SH|SZ|BJ)\./.test(code) && out.indexOf(code) === i; });
    }

    function usTable(e) {
        var rows = [];
        F().usGroups(e).forEach(function (g) {
            (g.members || []).forEach(function (m, k) {
                rows.push('<tr><td class="iow-l">' + (k ? '' : esc(CH().US_SHORT[g.key] || g.name)) + '</td><td class="iow-l">' + esc(m.name)
                          + '</td><td>' + P().pctSpan(m.move, 2) + '</td><td>' + P().pctSpan(m.pct, 2) + '</td></tr>');
            });
        });
        if (!rows.length) return '<div class="iow-muted iow-detail__empty">这条外盘事件没有记成员</div>';
        return '<table class="iow-grid iow-detail__us"><thead><tr><th class="iow-l">组</th><th class="iow-l">美股</th><th>窗口涨跌</th>'
            + '<th>相对昨收</th></tr></thead><tbody>' + rows.join('') + '</tbody></table>';
    }

    function newsBlock(e) {
        var d = e.detail || {};
        return '<div class="iow-detail__news"><div class="iow-muted">' + esc(d.published || '') + ' 财联社'
            + (d.cls_level ? '（' + esc(d.cls_level) + '级）' : '') + (d.why ? ' · ' + esc(d.why) : '') + '</div>'
            + '<div class="iow-detail__news-title">' + esc(d.title || e.speech) + '</div>'
            + (d.content && d.content !== d.title ? '<div>' + esc(d.content) + '</div>' : '') + '</div>';
    }

    /**
     * 方向事件（方向急动、方向稳步）的期权对应表：标的、方向在里面的权重、这段贡献、期权、"方向每动 1% 约动多少"
     * （权重 × 那一分钟的有效杠杆，涨看认购、跌看认沽），按敏感度降序；最上面一行是优先看的那只。
     */
    function directionTable(e, data, options) {
        var dir = (data.directions || []).filter(function (d) { return d.key === e.subject; })[0];
        if (!dir) return '<div class="iow-muted iow-detail__empty">这一天没有这个方向的权重表</div>';
        var contrib = {};
        ((e.detail || {}).indexes || []).forEach(function (x) { contrib[x.key] = x.contrib; });
        var sens = P().sensitivity(dir, options, e.direction);
        var names = {cyb: '创业板', kc50: '科创50', zz1000: '中证1000', sz50: '上证50', hs300: '沪深300'};
        var seen = {};
        var rows = sens.map(function (x) {
            seen[x.key] = true;
            return '<tr><td class="iow-l">' + esc(names[x.key] || x.key) + '</td><td>' + x.weight.toFixed(1) + '%</td><td>'
                + (contrib[x.key] === undefined ? '—' : P().signed(contrib[x.key], 2).replace('%', '')) + '</td><td class="iow-l">'
                + esc(x.label + (x.side === 'put' ? '认沽' : '认购')) + '</td><td>' + x.eff + '</td><td><b>' + x.sens.toFixed(1)
                + '%</b></td></tr>';
        });
        Object.keys(dir.weights || {}).filter(function (k) { return !seen[k]; }).forEach(function (k) {
            rows.push('<tr><td class="iow-l">' + esc(names[k] || k) + '</td><td>' + dir.weights[k].toFixed(1) + '%</td><td>'
                      + (contrib[k] === undefined ? '—' : P().signed(contrib[k], 2).replace('%', ''))
                      + '</td><td class="iow-l iow-muted" colspan="3">没有期权数据</td></tr>');
        });
        return '<div class="iow-detail__head"><span class="iow-detail__title">' + esc(dir.name) + ' · 每动 1% 各期权约动多少</span>'
            + '<span class="iow-muted">权重 × 有效杠杆</span></div>'
            + '<table class="iow-grid iow-detail__dir"><thead><tr><th class="iow-l">标的</th><th>权重</th><th>这段贡献</th>'
            + '<th class="iow-l">期权</th><th>杠杆</th><th>每动 1%</th></tr></thead><tbody>' + rows.join('') + '</tbody></table>';
    }

    /** 权重股成批异动：同向异动的这批股——权重、这 3 分钟涨跌、是平常的几倍、对标的的贡献（个点），按贡献从大到小。 */
    function batchTable(e) {
        var d = e.detail || {};
        var up = e.direction > 0;
        var rows = (d.stocks || []).map(function (x) {
            return '<tr><td class="iow-l">' + esc(x.name) + '</td><td>' + Number(x.weight).toFixed(2) + '%</td><td>' + P().pctSpan(x.move, 2)
                + '</td><td>' + (x.times === null || x.times === undefined ? '—' : Number(x.times).toFixed(1) + ' 倍') + '</td><td><b class="'
                + (x.contrib > 0 ? 'iow-up' : 'iow-down') + '">' + (x.contrib >= 0 ? '+' : '') + Number(x.contrib).toFixed(3) + '</b></td></tr>';
        });
        var volume = d.vol_ratio === null || d.vol_ratio === undefined ? '' : ' · 成交是此前半小时平常的 ' + Number(d.vol_ratio).toFixed(1) + ' 倍';
        return '<div class="iow-detail__head"><span class="iow-detail__title">' + esc(d.index_name || '') + ' 前 ' + (d.top || 20) + ' 大里 '
            + (d.count || rows.length) + ' 只同' + (up ? '拉' : '杀') + '</span><span class="iow-muted">占这 ' + (d.top || 20) + ' 只权重的 '
            + Math.round((d.share || 0) * 100) + '%' + volume + '</span></div>'
            + '<table class="iow-grid iow-detail__dir"><thead><tr><th class="iow-l">股票</th><th>权重</th><th>3 分钟涨跌</th>'
            + '<th>平常的几倍</th><th>贡献(个点)</th></tr></thead><tbody>' + rows.join('') + '</tbody></table>';
    }

    var HELP_PREFIX = 'iow-more:';

    /** 这条事件有没有细节小弹框。 */
    function hasDetail(e) {
        return !!e && (e.kind === 'us' || e.kind === 'news' || e.kind === 'direction'
                       || (e.type === 'weight_batch' && ((e.detail || {}).stocks || []).length > 0));
    }

    /** 卡片上的「详」按钮（没有细节的事件返回空串）。 */
    function moreButton(e) {
        if (!hasDetail(e)) return '';
        return '<button type="button" class="qp-help-toggle iow-ev__more" data-qp-help="' + esc(HELP_PREFIX + keyOf(e)) + '"'
            + ' data-qp-help-width="' + (e.kind === 'news' ? 460 : 520) + '" data-qp-help-placement="below" aria-label="查看这条的细节">详</button>';
    }

    /** 细节小弹框的内容；``options`` 是所选分钟的平值期权（方向事件算敏感度）。 */
    function detailHtml(e, data, options) {
        if (!hasDetail(e)) return '';
        if (e.kind === 'us') return usTable(e);
        if (e.kind === 'news') return newsBlock(e);
        if (e.type === 'weight_batch') return batchTable(e);
        return directionTable(e, data, options || data.options || []);
    }

    /** 事件流重画后：给每个「详」挂上这一版的内容（外部数据都已转义，节点由本模块自己拼）。 */
    function bindFeed(host, data, options) {
        if (!host || !data || !window.HelpPopover || typeof window.HelpPopover.bind !== 'function') return;
        var byKey = {};
        (data.events || []).forEach(function (e) { if (hasDetail(e)) byKey[HELP_PREFIX + keyOf(e)] = e; });
        var nodes = {};
        host.querySelectorAll('[data-qp-help^="' + HELP_PREFIX + '"]').forEach(function (trigger) {
            var key = trigger.getAttribute('data-qp-help');
            var e = byKey[key];
            if (!e || nodes[key]) return;
            var node = window.document.createElement('div');
            node.className = 'iow-more';
            node.innerHTML = detailHtml(e, data, options);
            nodes[key] = node;
        });
        window.HelpPopover.bind(host, {nodesByKey: nodes});
    }

    return {codesOf: codesOf, hasDetail: hasDetail, moreButton: moreButton, detailHtml: detailHtml, bindFeed: bindFeed};
})();
