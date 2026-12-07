/**
 * 股指期权 · 左栏事件流（tab_index_option.js 调用），新的在上，卡片样式参照盘中解析：
 *   - 首行：时刻、主角名字（期权标的用线的颜色、美股组用夜盘图的颜色）、方向色块标题（涨红跌绿，过热橙色，结论靛蓝）、淡色补充标签，
 *     进语音的带 ▶，并进结论的标「已并入结论」；左边框颜色跟方向走；
 *   - 推手方向事件（方向急动、方向稳步，10-26）主角名用主牵动标的的颜色，补充标签写牵动哪几只标的；
 *   - 正文一句话；三问结论另起三行：主涨主跌（标的名上色）、原因、优先（认购红底、认沽绿底）；
 *   - 卡片不展开（10-15 用户定）：点一下只选中（高亮），这一分钟的全部事件卡片和相关个股表在右栏（io_detail.js），
 *     左边不再列成分股、贡献股、领涨行业这些细节；正文超过两行截断，悬停看全文。
 *   - 方向快讯（10-26 第四期，实盘每 15 秒检测）首行右侧写认领状态：待确认 / 已确认（哪一分钟的方向急动）/ 未延续（卡片变淡）；
 *     被快讯认领的方向急动写"快讯 HH:MM:SS 已报"（这条不再念）。
 *   - 权重股成批异动（11-17 第四轮第二期，weight_batch）主角是那只标的的权重股，补充标签写放没放量、是不是跟在方向急动之后；
 *     「详」里是这批同向异动的股（io_detail.js）。同一分钟同方向的其它盘面信号（不少于 3 条时）收到这张卡片下面，
 *     卡片底部一行「同一分钟另有 N 条同向信号 ▸ 展开」，点开在它下面缩进列出；选中的事件被收着时自动展开。
 *   - 国家队宽基（10-26 第二期）主角写放量的组，补充标签写成长 ETF 跟没跟；午后提示（12:58）没有主角，补充标签写"午休"。
 * 筛选：全部 / 结论（含午后提示）/ 盘面（含国家队宽基）/ 外盘 / 快讯（图上点的事件不在当前筛选里时，Tab 先切回「全部」，见 accepts）。
 * 演练时刚出现的卡片带 is-new，闪一下底色。
 */
window.IndexOptionFeed = (function () {
    'use strict';

    var P = function () { return window.IndexOptionPanels; };
    var CH = function () { return window.IndexOptionChart || {INDEX_COLORS: {}, US_COLORS: {}, US_SHORT: {}}; };
    var FILTERS = {
        all: function () { return true; },
        read: function (e) { return e.type === 'read' || e.type === 'noon_brief'; },
        signal: function (e) { return ['index', 'group', 'basket', 'stock', 'direction', 'etf'].indexOf(e.kind) >= 0; },
        us: function (e) { return e.kind === 'us'; },
        news: function (e) { return e.kind === 'news'; },
    };
    var INDEX_BY_NAME = {'创业板': 'cyb', '科创50': 'kc50', '中证1000': 'zz1000', '上证50': 'sz50', '沪深300': 'hs300'};
    var INDEX_NAME = {cyb: '创业板', kc50: '科创50', zz1000: '中证1000', sz50: '上证50', hs300: '沪深300'};
    // 组在泳道里落在哪一行（10-26 起：券商、银行单列，保险并进红利防守）
    var LANE_OF = {broker: '券商', bank: '银行', insurance: '红利防守', dividend: '红利防守', coal: '红利防守', power: '红利防守',
                   oil: '红利防守'};

    function c(name) { return window.QP && QP.c ? QP.c(name) : '#888'; }
    function esc(text) { return P().esc(text); }

    function tone(e) {
        if (e.type === 'read') return 'read';
        if (e.type === 'idx_overheat') return 'warn';
        return e.direction > 0 ? 'up' : (e.direction < 0 ? 'down' : 'flat');
    }

    function edgeColor(e) {
        return c({read: 'BLUE_PURPLE_DEFAULT', warn: 'ORANGE_VERY_HEAVY', up: 'RED_HEAVY', down: 'GREEN_HEAVY', flat: 'GREY_5'}[tone(e)]);
    }

    function nameChip(text, color) {
        return '<span class="iow-name" style="--iow-c:' + color + '">' + esc(text) + '</span>';
    }

    function indexChip(name) {
        var key = INDEX_BY_NAME[name];
        return key ? nameChip(name, P().indexColor(key)) : nameChip(name, c('GREY_9'));
    }

    function usGroups(e) { return ((e.detail || {}).groups || []); }

    /** 主角：期权标的、组、权重篮子与权重股、美股组、快讯影响的标的。 */
    function actors(e) {
        var d = e.detail || {};
        if (e.kind === 'index') return nameChip(e.subject_name || INDEX_NAME[e.subject] || e.subject, P().indexColor(e.subject));
        if (e.kind === 'basket') return nameChip((e.subject_name || '').replace('权重股', '权重'), P().indexColor(e.parent));
        if (e.kind === 'stock') return nameChip(e.subject_name || e.subject, P().indexColor(e.parent));
        if (e.kind === 'group') return nameChip(e.subject_name || e.subject, c('GREY_PURPLE_10'));
        // 推手方向：名字用主牵动标的（parent）的颜色
        if (e.kind === 'direction') return nameChip(e.subject_name || e.subject, P().indexColor(e.parent));
        if (e.kind === 'etf') {
            // 组和期权标的同名的（沪深300、上证50、创业板、科创50、中证1000）用那条线的颜色，其余灰
            return (d.groups || []).map(function (g) {
                return nameChip(g.name + 'ETF', INDEX_NAME[g.key] ? P().indexColor(g.key) : c('GREY_9'));
            }).join('');
        }
        if (e.kind === 'us') {
            return usGroups(e).map(function (g) {
                return nameChip(CH().US_SHORT[g.key] || g.name, c(CH().US_COLORS[g.key] || 'GREY_9'));
            }).join('');
        }
        if (e.kind === 'news') {
            var targets = (d.targets || []).filter(function (t) { return INDEX_BY_NAME[t]; });
            return targets.length >= 4 ? nameChip('全部标的', c('GREY_9')) : targets.map(indexChip).join('');
        }
        return '';
    }

    /** 首行的淡色补充标签。 */
    function sideTag(e) {
        var d = e.detail || {};
        var text = '';
        if (e.type === 'box_break' || e.type === 'orb_break') {
            text = (d.earlier || []).length ? '此前已有标的破' : ((d.together || []).length ? '同一分钟一起破' : '第一个破');
        } else if (e.kind === 'news') {
            text = ['财联社' + (d.cls_level ? ' ' + d.cls_level + '级' : ''), d.timing, d.strength ? '强度 ' + d.strength : '']
                .filter(Boolean).join(' · ');
        } else if (e.kind === 'group') {
            text = LANE_OF[e.subject] || '';
        } else if (e.kind === 'direction') {
            // 跟着动的标的（方向急动是满足条件的那几只，方向稳步是贡献最大的一只）
            var idx = (d.indexes || []).slice(0, e.type === 'dir_trend' ? 1 : 5).map(function (x) { return INDEX_NAME[x.key] || x.name; });
            text = idx.length ? '牵动 ' + idx.join('、') : '';
        } else if (e.type === 'us_lunch') {
            text = '11:30～13:00';
        } else if (e.kind === 'etf') {
            text = d.growth ? (d.growth.followed ? '成长 ETF 也在放量' : '成长 ETF 没跟') : '';
        } else if (e.type === 'noon_brief') {
            text = '午休';
        } else if (e.type === 'weight_batch') {
            // 成批且放量才进语音；前 3 分钟内同向的方向急动已经报过的写出来
            text = [d.loud ? '放量' : '没有放量', d.after_dir ? d.after_dir.name + '急动之后' : ''].filter(Boolean).join(' · ');
        }
        return text ? '<span class="iow-ev__tag">' + esc(text) + '</span>' : '';
    }

    function pickChip(text) {
        var cls = /沽/.test(text) ? 'down' : (/购/.test(text) ? 'up' : 'flat');
        return '<span class="iow-pick iow-pick--' + cls + '">' + esc(text) + '</span>';
    }

    function readBody(e) {
        var d = e.detail || {};
        if (!d.model) return '';
        var rows = [];
        if (d.lead) {
            rows.push('<div><span class="iow-ev__k">主' + esc(d.lead_direction || '') + '</span>'
                      + d.lead.split(/[、，,]/).map(function (x) { return indexChip(x.trim()); }).join('') + '</div>');
        }
        if (d.why) rows.push('<div><span class="iow-ev__k">原因</span>' + esc(d.why) + '</div>');
        if (d.pick) rows.push('<div><span class="iow-ev__k">优先</span>' + pickChip(d.pick) + '</div>');
        return '<div class="iow-ev__read">' + rows.join('') + '</div>';
    }

    /** 方向快讯的认领状态与被认领的方向急动（10-26 第四期）；其余事件返回空串。 */
    function flashTag(e) {
        var d = e.detail || {};
        if (e.type === 'dir_flash') {
            var text = d.status === 'confirmed' ? '已确认' + (d.claimed_by ? ' · ' + d.claimed_by + ' 方向急动' : '')
                : (d.status === 'expired' ? '未延续' : '待确认');
            return '<span class="iow-ev__merged" data-iow-flash="' + esc(d.status || 'pending') + '">' + esc(text) + '</span>';
        }
        if (e.type === 'dir_burst' && d.flash) return '<span class="iow-ev__merged">快讯 ' + esc(d.flash) + ' 已报</span>';
        return '';
    }

    // ── 收卡（11-17 第四轮第二期）：同一波行情被指数急动、苗头、方向急动、权重股急拉、开盘区间突破几套判定各报一遍，
    //    一分钟能出十来张同向的卡片。这一分钟有权重股成批异动时，同方向的其它盘面信号收到它下面，左栏只留这一张 ──
    var FOLD_KINDS = ['index', 'group', 'basket', 'stock', 'direction'];
    var FOLD_MIN = 3;        // 不足这么多条不收（收了省不了地方，反而多点一下）
    var openFolds = {};      // 主卡片 '分钟|key' → 用户点开（true）或收起（false）；没点过的看选中的事件在不在里面

    function keyOf(e) { return e.minute + '|' + e.key; }

    /**
     * 哪些卡片收到哪张成批异动卡片下面：``{groups: {主卡片键: [被收的事件]}, hidden: {被收的事件键: 主卡片键}}``。
     * 只收同一分钟、同方向的盘面信号（指数、板块、权重、方向），结论、快讯、外盘和别的标的的成批异动不收；
     * 同一分钟同方向两只标的都成批时收到排在前面的那张下面。
     */
    function foldPlan(list) {
        var heads = {};
        list.forEach(function (e) {
            var slot = e.minute + '|' + e.direction;
            if (e.type === 'weight_batch' && e.direction && !heads[slot]) heads[slot] = e;
        });
        var groups = {}, hidden = {};
        list.forEach(function (e) {
            var head = heads[e.minute + '|' + e.direction];
            if (!head || e.type === 'weight_batch' || e.type === 'read' || FOLD_KINDS.indexOf(e.kind) < 0) return;
            (groups[keyOf(head)] = groups[keyOf(head)] || []).push(e);
        });
        Object.keys(groups).forEach(function (key) {
            if (groups[key].length < FOLD_MIN) { delete groups[key]; return; }
            groups[key].forEach(function (e) { hidden[keyOf(e)] = key; });
        });
        return {groups: groups, hidden: hidden};
    }

    /** 点主卡片上的「同一分钟另有 N 条同向信号」：展开或收起（``open`` 是点之前的状态）。调用方随后重画事件流。 */
    function toggleFold(key, open) { openFolds[key] = !open; }

    function foldLine(key, fold) {
        return '<button type="button" class="iow-ev__fold" data-iow-fold="' + esc(key) + '" aria-expanded="' + (fold.open ? 'true' : 'false') + '">'
            + '同一分钟另有 ' + fold.count + ' 条同向信号 ' + (fold.open ? '▾ 收起' : '▸ 展开') + '</button>';
    }

    /** ``fold``：这张是主卡片时 {count, open}；``folded``：这张是被收着、展开后画出来的。 */
    function card(e, picked, focused, isNew, fold, folded) {
        var d = e.detail || {};
        var key = e.minute + '|' + e.key;
        var merged = d.voice_origin
            ? '<span class="iow-ev__merged">' + (d.muted_by ? '离 ' + esc(d.muted_by) + ' 结论太近，未单独播' : '已并入结论') + '</span>'
            : flashTag(e);
        var classes = ['iow-ev', 'iow-ev--' + e.kind];
        if (e.type === 'dir_flash' && d.status === 'expired') classes.push('is-stale');
        if (e.minute === picked) classes.push('is-picked');
        if (focused) classes.push('is-focus');
        if (isNew) classes.push('is-new');
        if (folded) classes.push('iow-ev--folded');
        return '<div class="' + classes.join(' ') + '" role="button" tabindex="0" data-iow-ev="' + esc(key) + '" data-iow-min="'
            + esc(e.minute) + '" style="--iow-ev-color:' + edgeColor(e) + '">'
            + '<div class="iow-ev__head"><span class="iow-ev__t">' + esc(e.minute) + '</span>'
            + (window.IndexOptionDetail ? window.IndexOptionDetail.moreButton(e) : '') + actors(e)
            + '<span class="iow-chip iow-chip--' + tone(e) + '">' + esc(P().typeTitle(e.type, e.direction)) + '</span>' + sideTag(e)
            + (e.voice ? '<button type="button" class="iow-ev__play" data-iow-play="' + esc(key) + '" aria-label="播放这条">▶</button>' : '')
            + merged + '</div>'
            + '<div class="iow-ev__text" title="' + esc(e.speech) + '">' + esc(e.speech) + '</div>'
            + (e.type === 'read' ? readBody(e) : '') + (fold ? foldLine(key, fold) : '') + '</div>';
    }

    /** 事件的数据时刻（HH:MM:SS）：秒级事件取明细里的 ``data_time``，其余取所在分钟收盘那一刻。 */
    function atOf(e) {
        var t = e.detail && e.detail.data_time;
        return t ? String(t).slice(0, 8) : String(e.minute || '').slice(0, 5) + ':00';
    }

    /** ``focusKey``：选中的事件（'分钟|key'）；``fresh``：演练时这一分钟新出现的事件 key 集合。 */
    function render(host, events, filter, picked, focusKey, fresh) {
        var test = FILTERS[filter] || FILTERS.all;
        // 新的分钟在上；同一分钟里三问结论排最前，其余按数据时刻新的在上（11-23：秒级苗头与确认、方向快讯带数据时刻，
        // 原来按写库先后排，后出的确认排在苗头下面；分钟流程的事件没有数据时刻，算这一分钟收盘那一刻，排在秒级的上面），同时刻保持原顺序
        var list = (events || []).filter(test).map(function (e, i) { return {e: e, i: i, t: atOf(e)}; }).sort(function (a, b) {
            if (a.e.minute !== b.e.minute) return a.e.minute < b.e.minute ? 1 : -1;
            var ra = a.e.type === 'read' ? 0 : 1, rb = b.e.type === 'read' ? 0 : 1;
            if (ra !== rb) return ra - rb;
            if (a.t !== b.t) return a.t < b.t ? 1 : -1;
            return a.i - b.i;
        }).map(function (x) { return x.e; });
        var plan = foldPlan(list);
        var focusHead = focusKey ? plan.hidden[focusKey] : null;      // 选中的事件被收着：那张主卡片自动展开
        var html = [];
        var one = function (e, fold, folded) {
            var key = keyOf(e);
            return card(e, picked, focusKey === key, !!(fresh && fresh.has(key)), fold, folded);
        };
        list.forEach(function (e) {
            var key = keyOf(e);
            if (plan.hidden[key]) return;                               // 跟在主卡片后面画
            var kids = plan.groups[key];
            if (!kids) { html.push(one(e)); return; }
            var open = openFolds[key] === undefined ? focusHead === key : openFolds[key];
            html.push(one(e, {count: kids.length, open: open}));
            if (open) kids.forEach(function (kid) { html.push(one(kid, null, true)); });
        });
        host.innerHTML = list.length ? html.join('')
            : '<div class="iow-muted iow-feed__empty">这一类还没有事件</div>';
        var target = host.querySelector('.is-focus') || host.querySelector('.is-picked');
        if (target && host.dataset.autoscroll === '1') scrollInto(host, target);
    }

    /** 只滚事件流自己（不带动整页）：目标不在可视范围内时把它移到中间。 */
    function scrollInto(host, target) {
        var box = host.getBoundingClientRect();
        var card = target.getBoundingClientRect();
        if (card.top >= box.top && card.bottom <= box.bottom + 1) return;
        host.scrollTop += (card.top - box.top) - (host.clientHeight - card.height) / 2;
    }

    function accepts(filter, e) { return (FILTERS[filter] || FILTERS.all)(e); }

    return {render: render, accepts: accepts, actors: actors, sideTag: sideTag, flashTag: flashTag, tone: tone, edgeColor: edgeColor, readBody: readBody,
            usGroups: usGroups, foldPlan: foldPlan, toggleFold: toggleFold, FOLD_MIN: FOLD_MIN};
})();
