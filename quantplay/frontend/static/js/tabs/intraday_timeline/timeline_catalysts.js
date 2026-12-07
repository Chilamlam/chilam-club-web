/**
 * 盘中解析 · 题材近期催化卡（S3，2026-10-16；同日下午按用户意见从个股级挪到题材级）。一张卡、几个入口，内容一致
 * （原来右栏方向卡片每一行的「催化」格 2026-11-06 随方向卡片去掉）：
 *   1. 主图泳道：行首的题材名、合用行里色带后面的题材名，这个题材有还有效的催化时后面画「催」（timeline_chart.js 画），
 *      移上去弹卡、点一下钉住；
 *   2. 左栏换成某个题材或概念的成分股时（点事件、点概念、点统一概念、点泳道），成分股表标题后面有还有效的催化时
 *      出一个「催 N 条」按钮（新催化紫底「新催」），点了才在成分股表左边展开同样的卡（Dock），点卡外任何地方或「关闭」收起
 *      （10-21 用户定：原先换题材就自动展开，挡主图）；
 *   另有左栏事件卡片底部的催化行（timeline_feed.js 画），点了弹同一张卡。
 * 卡片内容：这一分钟还有效的强催化。对上几个题材时按题材分段（最近有消息的在前），每段按今天盘中 / 今天盘前 / 昨天 / N 天前分组，
 * 写时刻、标题、理由和有效到哪天；段尾列这个题材开盘前的核心个股（/api/intraday_timeline/theme_card，同一题材同一天取一次）。
 * 新催化（10-16 用户定）：上一个交易日收盘（15:00）之后发布的——今天的、昨天收盘后的——算新催化。有新催化的题材，格子和泳道上的
 * 标记写紫底「新催」（只有旧的写「催」），卡片里这几条前面标紫色「新」。起点由接口给（fresh_since，按交易日历）。
 * 变成「新催」时亮一分钟（10-16 用户定：新挂上催化要吸引目光）：泳道上的标记外圈一圈紫色光晕慢慢一明一暗；
 * 只在看着的时候变的才亮——这一天催化数据到了以后第一次画时已经是「新催」的只记下不亮（打开页面不会满屏闪），
 * 演练往前走变成「新催」的照样亮。盘中出了「新催化」事件（已在动的题材挂上新消息，L2 new_catalyst.py）时宿主立刻重取催化，不等一分钟。
 *
 * 数据是 /api/intraday_timeline/theme_catalysts：交易日用得到的题材强催化（新闻挂题材读出来的「消息 + 强挂靠」），每条带发布、可得、
 * 过期三个时刻，按所在分钟截：可得时刻晚于这一分钟的不显示，这一分钟已过期的也不显示（10-16 用户提议：催化有过期时间）。
 * 名字找题材：先认题材标准名，再认归并键（keyOf 是 L2 theme_lib/normalize.py 里 key_of 的镜像：冰雪产业、冰雪经济都归到「冰雪」）。
 * 当天还在盘中时每分钟最多重取一次（后端按阅读结果的版本缓存）；催化到了、核心个股到了都发 itl:catalysts，主图、Dock 各自重画。
 * 浮层挂在 body 上、position: fixed，用公共 computeAnchoredBox 定位：触发点在屏幕左半边往右展开、右半边往左展开，上下离屏幕边
 * 至少 100px（超出就卡内滚动）；悬停打开的移开就收（移进卡里不收），点开的再点同一处、点外面、按 Esc 或点「关闭」收起。
 * 尺寸（10-16 用户定）：浮层和成分股表左边的框同一个宽度、同一个字号，卡片标题行「宽 − +」「字 − +」调，记在本机
 * （itl-cat-card-v1）；默认宽 690px（原 460 的 1.5 倍）、正文 16px，每条催化的标题和理由各占一行、放不下省略（悬停看全文）。
 */
window.IntradayTimelineCatalysts = (function () {
    'use strict';

    var API_URL = '/api/intraday_timeline/theme_catalysts';
    var CARD_URL = '/api/intraday_timeline/theme_card';
    var EVENT = 'itl:catalysts';
    var DOCK_EVENT = 'itl:cat-dock';   // 成分股表左边的催化框开合变了、换了题材
    var REFRESH_MS = 60000;
    var SIZE_KEY = 'itl-cat-card-v1';
    var SIZE = {w: {min: 460, max: 1400, step: 60, def: 690}, fs: {min: 14, max: 24, step: 1, def: 16}};
    var EDGE_Y = 100;               // 浮层离屏幕上下边至少这么多
    var HOVER_OPEN_MS = 120, HOVER_CLOSE_MS = 220;
    var BADGE = {old: {text: '催', w: 16}, new: {text: '新催', w: 28}};   // 泳道上的小框：字与宽度
    var FLASH_MS = 60000, FLASH_CYCLE_MS = 2000;   // 变成「新催」后亮多久、一明一暗一次多久
    // 与 normalize.py 的 _SUFFIXES 同序
    var SUFFIXES = ['概念股', '概念', '板块', '题材', '产业链', '产业', '行业', '方向', '赛道', '涨价', '经济', '股'];

    var days = {};       // 交易日 → {news, themes, names: 编号 → 名, byName: 名 → 编号, keys: 归并键 → 编号, fresh: 新催化起点（毫秒）, open, at}
    var loading = {};
    var cores = {};      // 交易日|题材 → 核心个股 [{code, name, zt_60d}]；正在取时是 'loading'
    var pop = null, popKey = '', pinned = false, popOwner = null, popAnchor = null;
    var docks = [];
    var size = loadSize();
    var marks = {};      // 交易日 → {ready: 看过一遍了, state: {名字: 档位}, until: {名字: 亮到几时（毫秒）}}
    var openTimer = null, closeTimer = null, bound = false;

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
        });
    }

    function clampSize(key, value) {
        var r = SIZE[key];
        var v = Math.round(Number(value));
        return isFinite(v) ? Math.max(r.min, Math.min(r.max, v)) : r.def;
    }

    function loadSize() {
        var raw = null;
        try { raw = JSON.parse(window.localStorage.getItem(SIZE_KEY) || 'null'); } catch (e) { raw = null; }
        return {w: clampSize('w', raw && raw.w != null ? raw.w : SIZE.w.def), fs: clampSize('fs', raw && raw.fs != null ? raw.fs : SIZE.fs.def)};
    }

    /** 宽度与字号写到卡片根元素上：正文、标题（+2）、辅助（−2）三档字号走变量，子元素只引用变量。 */
    function applySize(el) {
        el.style.width = size.w + 'px';
        el.style.setProperty('--itl-cat-fs', size.fs + 'px');
        el.style.setProperty('--itl-cat-fs-title', (size.fs + 2) + 'px');
        el.style.setProperty('--itl-cat-fs-meta', (size.fs - 2) + 'px');
    }

    /** 标题行「宽 − +」「字 − +」：step 是 'w+' / 'w-' / 'f+' / 'f-'；改完记本机，开着的浮层和框一起换。 */
    function resize(step) {
        var key = step.charAt(0) === 'w' ? 'w' : 'fs';
        size[key] = clampSize(key, size[key] + (step.charAt(1) === '+' ? 1 : -1) * SIZE[key].step);
        try { window.localStorage.setItem(SIZE_KEY, JSON.stringify(size)); } catch (e) { /* 存不了只影响下次打开 */ }
        if (pop) { applySize(pop); if (popAnchor) place(popAnchor); }
        docks.forEach(function (dock) { dock._paint(); });
    }

    function sizeHtml() {
        var btn = function (step, text, label) {
            return '<button type="button" class="itl-cat-size__btn" data-itl-cat-size="' + step + '" aria-label="' + label + '">' + text + '</button>';
        };
        return '<span class="itl-cat-size" role="group" aria-label="卡片尺寸">'
            + '<span class="itl-cat-size__lbl">宽</span>' + btn('w-', '−', '变窄') + btn('w+', '+', '变宽')
            + '<span class="itl-cat-size__lbl">字</span>' + btn('f-', '−', '字号变小') + btn('f+', '+', '字号变大') + '</span>';
    }

    function notify(tradeDate) {
        window.document.dispatchEvent(new window.CustomEvent(EVENT, {detail: {tradeDate: tradeDate}}));
    }

    /** 题材名的归并键：'冰雪经济概念' → '冰雪'；'ＰＣＢ板块' → 'PCB'（normalize.py key_of 的镜像）。 */
    function keyOf(name) {
        var text = String(name || '');
        if (text.normalize) text = text.normalize('NFKC');
        text = text.trim().replace(/\s+/g, '').toUpperCase().replace(/[（(][^)）]*[)）]/g, '');
        var changed = true;
        while (changed) {
            changed = false;
            SUFFIXES.forEach(function (suffix) {
                if (text.slice(-suffix.length) === suffix && text.length - suffix.length >= 2) {
                    text = text.slice(0, -suffix.length);
                    changed = true;
                }
            });
        }
        return text;
    }

    /** 取某一天的催化：取过就不再取；那一天还在盘中（后端读到的时刻早于 15:00）时隔一分钟可再取一次；force 时立刻再取
     *  （宿主看到新的「新催化」事件时用）。 */
    function ensure(tradeDate, force) {
        if (!tradeDate || loading[tradeDate] || !window.QP || !window.QP.fetchJson) return;
        var d = days[tradeDate];
        if (d && !force && !(d.open && Date.now() - d.at >= REFRESH_MS)) return;
        loading[tradeDate] = true;
        Promise.resolve(window.QP.fetchJson(API_URL + '?trade_date=' + encodeURIComponent(tradeDate), {raw: true, pagePerf: false}))
            .then(function (res) {
                var data = res && res.success ? res.data : null;
                if (!data || !data.available) return;
                var until = String((data._meta && data._meta.until) || '');
                var names = data.names || {};
                var byName = {};
                Object.keys(names).forEach(function (id) { byName[names[id]] = id; });
                days[tradeDate] = {news: data.news || {}, themes: data.themes || {}, names: names, byName: byName,
                                   keys: data.keys || {}, fresh: data.fresh_since ? Date.parse(data.fresh_since) : null,
                                   at: Date.now(), open: until < tradeDate + 'T15:00'};
                notify(tradeDate);
            })
            .catch(function () { /* 下次画的时候再取 */ })
            .then(function () { delete loading[tradeDate]; });
    }

    /** 表格所在的时刻（毫秒）：有分钟按分钟；没有分钟（实时）取现在，但不晚于那一天收盘。 */
    function cursorMs(at) {
        var m = at && at.minute ? String(at.minute).slice(0, 8) : '';
        if (m.length === 5) m += ':00';
        if (m) return Date.parse(at.tradeDate + 'T' + m + '+08:00');
        return Math.min(Date.now(), Date.parse(at.tradeDate + 'T15:00:00+08:00'));
    }

    /** 这个题材在 at 那一刻还有效的强催化：[{id, title, why, published, available, expires}]，新的在前。 */
    function validAt(themeId, at) {
        var d = at && days[at.tradeDate];
        if (!d || !themeId) return [];
        var t = cursorMs(at);
        return (d.themes[themeId] || []).map(function (pair) {
            var n = d.news[pair[0]];
            return n ? {id: pair[0], title: n[0], published: n[1], available: n[2], expires: n[3], why: pair[1]} : null;
        }).filter(function (x) { return x && Date.parse(x.available) <= t && t < Date.parse(x.expires); });
    }

    /** spec = {title, names: [题材或概念名], ids: [题材编号]} → 有催化数据的题材编号（去重，保持先后）。 */
    function idsOf(spec, tradeDate) {
        var d = days[tradeDate];
        if (!d || !spec) return [];
        var out = [];
        var add = function (id) { if (id && d.themes[id] && out.indexOf(id) < 0) out.push(id); };
        (spec.ids || []).forEach(add);
        (spec.names || []).forEach(function (name) { if (name) add(d.byName[name] || d.keys[keyOf(name)]); });
        return out;
    }

    /** 卡片的各段：[{id, name, list}]，只留这一刻有还有效催化的题材，最近有消息的在前。 */
    function sections(spec, at) {
        if (!at || !days[at.tradeDate]) return [];
        var d = days[at.tradeDate];
        return idsOf(spec, at.tradeDate).map(function (id) {
            return {id: id, name: d.names[id] || id, list: validAt(id, at)};
        }).filter(function (s) { return s.list.length; }).sort(function (a, b) {
            return Date.parse(b.list[0].published) - Date.parse(a.list[0].published);
        });
    }

    /** 新催化：上一个交易日收盘之后发布的。 */
    function isFresh(x, tradeDate) {
        var d = days[tradeDate];
        return !!(d && d.fresh != null && Date.parse(x.published) >= d.fresh);
    }

    /** 这一刻还有效的催化条数（几个题材挂同一条新闻算一条）；fresh 为真时只数新催化。0 = 没有。 */
    function count(spec, at, fresh) {
        var seen = {};
        sections(spec, at).forEach(function (s) {
            s.list.forEach(function (x) { if (!fresh || isFresh(x, at.tradeDate)) seen[x.id] = true; });
        });
        return Object.keys(seen).length;
    }

    /** 标记档位：'new' 有新催化，'old' 只有旧的，'' 没有。 */
    function stateOf(spec, at) {
        if (!sections(spec, at).length) return '';
        return count(spec, at, true) ? 'new' : 'old';
    }

    function badgeWidth(state) { return (BADGE[state] || BADGE.old).w; }

    /** 记下名字这一刻的档位；变成「新催」（从无或「催」）且这一天已经看过一遍时亮 FLASH_MS。返回还要亮多少毫秒（0 = 不亮）。 */
    function track(tradeDate, name, state) {
        var m = marks[tradeDate] || (marks[tradeDate] = {ready: false, state: {}, until: {}});
        var before = m.state[name] || '';
        m.state[name] = state;
        var now = Date.now();
        if (m.ready && state === 'new' && before !== 'new') m.until[name] = now + FLASH_MS;
        if (state !== 'new') delete m.until[name];
        return Math.max((m.until[name] || 0) - now, 0);
    }

    /** 这一天的标记看过一遍了：催化数据到了以后的第一次画完调；之后变成「新催」的才亮。 */
    function settle(tradeDate) { if (days[tradeDate] && marks[tradeDate]) marks[tradeDate].ready = true; }

    /** 几个名字里还要亮最久的那个（毫秒）。 */
    function flashLeft(tradeDate, names) {
        var m = marks[tradeDate];
        var now = Date.now();
        return (names || []).reduce(function (left, name) { return Math.max(left, ((m && m.until[name]) || 0) - now); }, 0);
    }

    /** 光晕动画的内联样式：接着上一次的相位亮（重画时不从头来），亮到 left 毫秒后停。 */
    function glowStyle(left) {
        var spent = FLASH_MS - left;
        return 'animation-delay:-' + (spent % FLASH_CYCLE_MS) + 'ms;animation-iteration-count:' + Math.max(Math.ceil(left / FLASH_CYCLE_MS), 1);
    }

    /** 发布时刻相对交易日的说法：今天盘中、今天盘前、昨天、N 天前（自然日）。发布时刻带 +08:00，前 10 位就是北京日期。 */
    function whenOf(published, tradeDate) {
        var diff = Math.round((Date.parse(tradeDate + 'T00:00:00+08:00') - Date.parse(String(published).slice(0, 10) + 'T00:00:00+08:00'))
            / 86400000);
        if (diff <= 0) return String(published).slice(11, 16) >= '09:30' ? '今天盘中' : '今天盘前';
        return diff === 1 ? '昨天' : diff + ' 天前';
    }

    function shortWhen(published, tradeDate) {
        var w = whenOf(published, tradeDate);
        return w === '今天盘中' ? '盘中' : w === '今天盘前' ? '盘前' : w === '昨天' ? '昨' : w.replace(' ', '');
    }

    /** 触发点上记下卡片要的东西（标题、题材、交易日、分钟）；hover 为真时是悬停弹卡，点击照常交给所在的行。 */
    function popAttrs(spec, at, hover) {
        var data = {t: spec.title || '', ids: spec.ids || [], names: spec.names || [], d: at.tradeDate, m: at.minute || ''};
        return ' data-itl-cat="' + esc(JSON.stringify(data)) + '"' + (hover ? ' data-itl-cat-hover="1"' : '');
    }

    /** 核心个股：同一题材同一天取一次，到了发 itl:catalysts 让开着的卡重画。 */
    function loadCore(tradeDate, themeId) {
        var k = tradeDate + '|' + themeId;
        if (cores[k] || !window.QP || !window.QP.fetchJson) return;
        cores[k] = 'loading';
        var url = CARD_URL + '?trade_date=' + encodeURIComponent(tradeDate) + '&theme_id=' + encodeURIComponent(themeId);
        Promise.resolve(window.QP.fetchJson(url, {pagePerf: false}))
            .then(function (card) { cores[k] = (card && card.core) || []; })
            .catch(function () { cores[k] = []; })
            .then(function () { notify(tradeDate); });
    }

    function stockLink(m) {
        var color = window.QP_SU && window.QP_SU.nameColor ? window.QP_SU.nameColor(m.code) : '';
        return '<span class="stock-name-link itl-tc__stk" data-stock-code="' + esc(m.code) + '" data-stock-name="' + esc(m.name)
            + '" data-stock-market="A"' + (color ? ' style="color:' + color + '"' : '') + '>' + esc(m.name) + '</span>'
            + (m.zt_60d ? '<span class="itl-tc__muted" title="近 60 个交易日因这个题材涨停的次数">' + m.zt_60d + '</span>' : '');
    }

    function coreHtml(tradeDate, themeId) {
        var list = cores[tradeDate + '|' + themeId];
        if (!Array.isArray(list)) return '<div class="itl-cat-pop__core itl-tc__muted">核心个股读取中…</div>';
        if (!list.length) return '';
        return '<div class="itl-cat-pop__core"><span class="itl-cat-pop__key">核心</span>' + list.map(stockLink).join('、') + '</div>';
    }

    /** 一个题材的一段：按今天盘中 / 今天盘前 / 昨天 / N 天前分组，段尾列核心个股。 */
    function sectionHtml(sec, at, named) {
        var groups = [], byWhen = {};
        sec.list.forEach(function (x) {
            var w = whenOf(x.published, at.tradeDate);
            if (!byWhen[w]) { byWhen[w] = []; groups.push(w); }
            byWhen[w].push(x);
        });
        var body = groups.map(function (w) {
            var recent = w === '今天盘中' || w === '今天盘前' || w === '昨天';
            return '<div class="itl-cat-pop__grp"><div class="itl-cat-pop__label">' + esc(w) + '</div>' + byWhen[w].map(function (x) {
                var time = recent ? x.published.slice(11, 16) : x.published.slice(5, 10) + ' ' + x.published.slice(11, 16);
                var why = '理由：' + (x.why || '-') + ' · 有效到 ' + x.expires.slice(5, 10);
                return '<div class="itl-cat-pop__item"><div class="itl-cat-pop__line" title="' + esc(x.title) + '">'
                    + (isFresh(x, at.tradeDate) ? '<span class="itl-cat-pop__new">新</span>' : '')
                    + '<span class="itl-cat-pop__time">' + esc(time) + '</span> ' + esc(x.title) + '</div>'
                    + '<div class="itl-cat-pop__why" title="' + esc(why) + '">' + esc(why) + '</div></div>';
            }).join('') + '</div>';
        }).join('');
        return '<div class="itl-cat-pop__sec">' + (named ? '<div class="itl-cat-pop__theme">' + esc(sec.name) + '</div>' : '')
            + body + coreHtml(at.tradeDate, sec.id) + '</div>';
    }

    /** 卡片内容。没有还有效的催化时是一个小框「近期暂无催化」。 */
    function cardHtml(spec, at) {
        var secs = sections(spec, at);
        var title = spec.title || (secs[0] && secs[0].name) || '';
        if (!secs.length) {
            return '<div class="itl-cat-pop__none"><b>' + esc(title) + '</b> '
                + (days[at.tradeDate] ? '近期暂无催化' : '催化读取中…') + '</div>';
        }
        secs.forEach(function (s) { loadCore(at.tradeDate, s.id); });
        var named = secs.length > 1 || secs[0].name !== title;
        return '<div class="itl-tc__head itl-cat-card__head"><b class="itl-tc__name" title="' + esc(title) + '">' + esc(title) + '</b>'
            + '<span class="itl-cat-card__info">' + (at.minute ? esc(String(at.minute).slice(0, 5)) + ' 时' : '') + '还有效的催化 '
            + count(spec, at) + ' 条' + (count(spec, at, true) ? '，新催化 ' + count(spec, at, true) + ' 条' : '') + '</span>'
            + sizeHtml() + '<button type="button" class="itl-tc__close" data-itl-cat-close aria-label="关闭">×</button></div>'
            + '<div class="itl-tc__body">' + secs.map(function (s) { return sectionHtml(s, at, named); }).join('')
            + '<div class="itl-tc__foot">只列和这条题材关系紧的新闻，过了有效期就不再列；「新」是上一个交易日收盘后发的；'
            + '核心个股是开盘前定好的这条题材的核心股。</div></div>';
    }

    // ── 浮层 ────────────────────────────────────────────

    function clearTimers() {
        window.clearTimeout(openTimer);
        window.clearTimeout(closeTimer);
        openTimer = closeTimer = null;
    }

    function close() {
        clearTimers();
        if (pop && window.QPEscStack) window.QPEscStack.remove(pop);
        if (pop && pop.parentNode) pop.parentNode.removeChild(pop);
        pop = null;
        popKey = '';
        pinned = false;
        popOwner = null;
        popAnchor = null;
    }

    /** 摆浮层：触发点在屏幕左半边往右展开、右半边往左展开；从触发点下沿往下放，放不下往上翻，上下离屏幕边至少 EDGE_Y。 */
    function place(anchor) {
        var zoom = parseFloat(document.documentElement.style.zoom) || 1;
        var vh = window.innerHeight / zoom;
        var maxHeight = Math.max(vh - 2 * EDGE_Y, 160);
        var h = Math.min(pop.scrollHeight || 220, maxHeight);
        var box = typeof window.computeAnchoredBox === 'function' ? window.computeAnchoredBox(anchor, {
            width: size.w, gap: 8, sideThreshold: 0.5, anchorBelow: true, verticalGap: 4, height: h,
        }) : {left: 8, top: EDGE_Y + 'px'};
        pop.style.left = box.left + 'px';
        pop.style.top = Math.max(EDGE_Y, Math.min(parseFloat(box.top) || EDGE_Y, vh - EDGE_Y - h)) + 'px';
        pop.style.maxHeight = maxHeight + 'px';
        pop.style.visibility = '';
    }

    function keyFor(spec, at) { return JSON.stringify([spec.title, spec.ids, spec.names, at.tradeDate, at.minute]); }

    /**
     * 打开卡片。anchor 是触发元素，或画布上的一块（{getBoundingClientRect, owner: 画布元素}）；pin 为真时是点开的（钉住）。
     * 同一张已经开着时只更新钉住状态。
     */
    function show(anchor, spec, at, pin) {
        clearTimers();
        var key = keyFor(spec, at);
        if (pop && popKey === key) { pinned = pinned || !!pin; return; }
        close();
        popKey = key;
        pinned = !!pin;
        popOwner = anchor.owner || null;
        popAnchor = anchor;
        pop = document.createElement('div');
        pop.className = 'itl-tc itl-cat-pop itl-cat-card';
        applySize(pop);
        pop.setAttribute('role', 'dialog');
        pop.setAttribute('aria-label', '题材催化');
        pop.style.position = 'fixed';
        pop.style.visibility = 'hidden';
        pop._spec = spec;
        pop._at = at;
        pop.innerHTML = cardHtml(spec, at);
        pop.addEventListener('mouseenter', function () { window.clearTimeout(closeTimer); });
        pop.addEventListener('mouseleave', function () { if (!pinned) scheduleClose(); });
        document.body.appendChild(pop);
        if (window.QPEscStack) window.QPEscStack.push(pop, close);   // Esc 只关最上面一层
        place(anchor);
        if (!days[at.tradeDate]) ensure(at.tradeDate);
    }

    function scheduleClose() {
        window.clearTimeout(closeTimer);
        closeTimer = window.setTimeout(function () { if (!pinned) close(); }, HOVER_CLOSE_MS);
    }

    /** 鼠标移到触发点上：稍等一下再开（划过不弹）；已经有钉住的卡时不换。 */
    function hoverIn(anchor, spec, at) {
        window.clearTimeout(closeTimer);
        if (pop && pinned) return;
        window.clearTimeout(openTimer);
        openTimer = window.setTimeout(function () { show(anchor, spec, at, false); }, HOVER_OPEN_MS);
    }

    function hoverOut() {
        window.clearTimeout(openTimer);
        if (pop && !pinned) scheduleClose();
    }

    /** 点触发点：同一张钉住的再点收起，否则钉住打开。 */
    function toggle(anchor, spec, at) {
        if (pop && pinned && popKey === keyFor(spec, at)) close(); else show(anchor, spec, at, true);
    }

    /** 画布自己的点击（没点在「催」上）：从这块画布打开的卡收起。 */
    function dismiss(owner) { if (pop && popOwner === owner) close(); }

    function triggerOf(el) {
        var raw = el.getAttribute('data-itl-cat');
        var data;
        try { data = JSON.parse(raw); } catch (e) { return null; }
        return {spec: {title: data.t, ids: data.ids || [], names: data.names || []}, at: {tradeDate: data.d, minute: data.m}};
    }

    function bind() {
        if (bound || !window.document) return;
        bound = true;
        document.addEventListener('click', function (event) {
            var target = event.target;
            if (!target || !target.closest) return;
            if (pop && pop.contains(target)) {
                var step = target.closest('[data-itl-cat-size]');
                if (target.closest('[data-itl-cat-close]')) close();
                else if (step) { pinned = true; resize(step.getAttribute('data-itl-cat-size')); }   // 调过尺寸就钉住
                return;
            }
            var el = target.closest('[data-itl-cat]');
            if (el && !el.hasAttribute('data-itl-cat-hover')) {
                var trig = triggerOf(el);
                event.stopPropagation();     // 事件卡片上的催化行不触发卡片本身的选中
                if (trig) toggle(el, trig.spec, trig.at);
                return;
            }
            if (pop && !(popOwner && popOwner.contains(target))) close();   // 画布上的点击由画布判断（见 dismiss）
        }, true);
        document.addEventListener('mouseover', function (event) {
            var el = event.target && event.target.closest ? event.target.closest('[data-itl-cat-hover]') : null;
            if (!el || el.contains(event.relatedTarget)) return;
            var trig = triggerOf(el);
            if (trig) hoverIn(el, trig.spec, trig.at);
        });
        document.addEventListener('mouseout', function (event) {
            var el = event.target && event.target.closest ? event.target.closest('[data-itl-cat-hover]') : null;
            if (el && !el.contains(event.relatedTarget)) hoverOut();
        });
        // 卡开着时数据到了（第一次取、盘中重取、核心个股到了）：重画，高度变了按原触发点重摆
        document.addEventListener(EVENT, function () {
            if (!pop || !pop._spec) return;
            pop.innerHTML = cardHtml(pop._spec, pop._at);
            if (popAnchor && (popAnchor.owner || popAnchor.isConnected)) place(popAnchor);
        });
    }

    /**
     * 主图泳道上的「催」/「新催」（ECharts graphic 元素）：state 是 stateOf 的档位；pos = {x: 小框左端, y: 中线}（画布像素）；
     * hit 给了就用它当触发区（行首整格题材名 {x, w, h}），否则触发区是小框外扩一圈。移上去弹卡、点一下钉住。owner 是画布元素
     * （卡片定位、「点画布别处收卡」用），onClick 在画布自己的点击之前执行。
     */
    function badge(state, pos, hit, spec, at, owner, onClick) {
        var look = BADGE[state] || BADGE.old;
        var fresh = state === 'new';
        var size = 16, w = look.w;
        var box = hit ? {x: hit.x, y: pos.y - hit.h / 2, w: hit.w, h: hit.h} : {x: pos.x - 3, y: pos.y - size / 2 - 3, w: w + 6, h: size + 6};
        var anchor = {owner: owner, getBoundingClientRect: function () {
            var r = owner.getBoundingClientRect();
            var k = owner.offsetWidth ? r.width / owner.offsetWidth : 1;   // 站内缩放时画布像素与屏幕像素的比例
            return {left: r.left + box.x * k, top: r.top + box.y * k, right: r.left + (box.x + box.w) * k,
                    bottom: r.top + (box.y + box.h) * k, width: box.w * k, height: box.h * k};
        }};
        return {type: 'group', z: 22, children: [
            {type: 'rect', silent: true, shape: {x: pos.x, y: pos.y - size / 2, width: w, height: size, r: 3},
             style: fresh ? {fill: window.QP.c('PURPLE_9'), stroke: window.QP.c('PURPLE_9'), lineWidth: 1}
                 : {fill: window.QP.c('ORANGE_0'), stroke: window.QP.c('GOLD_DARK'), lineWidth: 1}},
            {type: 'text', silent: true, style: {text: look.text, x: pos.x + w / 2, y: pos.y + 1,
                                                fill: window.QP.c(fresh ? 'WHITE' : 'HEAT_AMBER'),
                                                font: 'bold 12px sans-serif', align: 'center', verticalAlign: 'middle'}},
            {type: 'rect', cursor: 'pointer', shape: {x: box.x, y: box.y, width: box.w, height: box.h}, style: {fill: 'rgba(0,0,0,0)'},
             onmouseover: function () { hoverIn(anchor, spec, at); },
             onmouseout: function () { hoverOut(); },
             onclick: function () { if (onClick) onClick(); toggle(anchor, spec, at); }},
        ]};
    }

    // ── 成分股表左边的催化框 ──────────────────────────────

    /**
     * 成分股表左边（盖在主图右侧）的那张卡；host 是涨速榜 / 跌速榜 / 成分股共用的那块面板，框跟着面板显隐（切到别的右栏小 Tab 时一起藏起）。
     * 默认收着，点成分股表标题后面的「催」按钮（buttonHtml，带 data-itl-theme-cat）展开、再点收起；点卡外任何地方、「关闭」、
     * Esc 都收起；换了题材也收起。开合变化发 DOCK_EVENT，成分股表据此重画按钮。
     * 宽度、字号与浮层同一份；高度最多到离屏幕下边 EDGE_Y，超出卡内滚动。
     */
    class Dock {
        constructor(host) {
            this.el = document.createElement('div');
            this.el.className = 'itl-cat-dock itl-cat-card';
            this.el.hidden = true;
            host.appendChild(this.el);
            docks.push(this);
            this.spec = null;
            this.at = null;
            this.key = '';
            this.opened = false;
            this.el.addEventListener('click', (event) => {
                var step = event.target.closest('[data-itl-cat-size]');
                if (step) { resize(step.getAttribute('data-itl-cat-size')); return; }
                if (event.target.closest('[data-itl-cat-close]')) this.setOpen(false);
            });
            // 按钮的开合由 toggle 管；卡里的点击（含调尺寸后重画、已脱离文档的旧节点）不算点外面
            this._onOutside = (event) => {
                var target = event.target;
                if (!this.opened || !target || !target.closest) return;
                if (target.closest('[data-itl-theme-cat]') || this.el.contains(target) || !target.isConnected) return;
                this.setOpen(false);
            };
            window.document.addEventListener('click', this._onOutside, true);
            this._onData = () => this._paint();
            window.document.addEventListener(EVENT, this._onData);
        }

        /** spec 为空时收起；同一组题材换分钟（盘中跟随最新）不算换题材，开着的框照样开着、内容跟着换。 */
        show(spec, at) {
            var key = spec ? JSON.stringify([spec.title, spec.ids, spec.names, at && at.tradeDate]) : '';
            var changed = key !== this.key;
            if (changed) this.opened = false;
            this.key = key;
            this.spec = spec;
            this.at = at;
            if (spec && at) ensure(at.tradeDate);
            this._paint();
            if (changed) this._notify();
        }

        /** 当前题材这一分钟还有效的催化：{n: 条数, fresh: 是否有新催化}；没有题材或没有催化时 n 为 0。 */
        summary() {
            if (!this.spec || !this.at) return {n: 0, fresh: false};
            return {n: count(this.spec, this.at), fresh: count(this.spec, this.at, true) > 0};
        }

        /** 成分股表标题后面的按钮：有还有效的催化才出，开着时带 is-on。 */
        buttonHtml() {
            var sum = this.summary();
            if (!sum.n) return '';
            var left = sum.fresh ? flashLeft(this.at.tradeDate, this.spec.names) : 0;
            return '<button type="button" class="itl-theme__cat' + (this.opened ? ' is-on' : '') + '" data-itl-theme-cat'
                + ' aria-expanded="' + (this.opened ? 'true' : 'false') + '" title="' + (this.opened ? '收起' : '展开') + '这个题材的近期催化">'
                + '<span class="itl-cat__badge' + (sum.fresh ? ' is-new' : '') + (left ? ' is-flash" style="' + glowStyle(left) : '') + '">'
                + (sum.fresh ? '新催' : '催') + '</span>' + sum.n + ' 条</button>';
        }

        toggle() { this.setOpen(!this.opened); }

        setOpen(on) {
            on = !!on && !!(this.spec && this.at);
            if (on === this.opened) return;
            this.opened = on;
            if (window.QPEscStack) {   // Esc 只关最上面一层
                if (on) window.QPEscStack.push(this.el, () => this.setOpen(false));
                else window.QPEscStack.remove(this.el);
            }
            this._paint();
            this._notify();
        }

        _notify() { window.document.dispatchEvent(new CustomEvent(DOCK_EVENT)); }

        _paint() {
            var on = !!(this.spec && this.at) && this.opened;
            this.el.hidden = !on;
            if (!on) { this.el.innerHTML = ''; return; }
            var empty = !sections(this.spec, this.at).length;
            this.el.classList.toggle('is-empty', empty);
            applySize(this.el);
            if (empty) this.el.style.width = '';   // 「近期暂无催化」的小框按内容宽
            this.el.innerHTML = cardHtml(this.spec, this.at);
            var zoom = parseFloat(document.documentElement.style.zoom) || 1;
            var top = this.el.getBoundingClientRect().top / zoom;
            this.el.style.maxHeight = Math.max(window.innerHeight / zoom - top - EDGE_Y, 160) + 'px';
        }
    }

    bind();
    return {ensure: ensure, keyOf: keyOf, validAt: validAt, idsOf: idsOf, sections: sections, count: count, isFresh: isFresh,
            stateOf: stateOf, badgeWidth: badgeWidth, track: track, settle: settle, flashLeft: flashLeft, glowStyle: glowStyle,
            whenOf: whenOf,
            shortWhen: shortWhen, cardHtml: cardHtml, popAttrs: popAttrs, badge: badge, show: show,
            hoverIn: hoverIn, hoverOut: hoverOut, toggle: toggle, dismiss: dismiss, close: close, resize: resize,
            size: function () { return {w: size.w, fs: size.fs}; }, Dock: Dock, EVENT: EVENT, DOCK_EVENT: DOCK_EVENT};
})();
