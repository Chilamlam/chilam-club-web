/**
 * 盘中解析中栏上方的「关注概念 / 所有概念」（2026-10-14；10-17 加「所有概念」）：占中栏三分之一高度，下方三分之二是今日拉升精简表（11-03 起，原在左栏、下面是事件流）。
 * 标题行两个卡片 Tab，选哪个记在本机 itl-wc-view；没记过时有关注概念就开关注概念，一个都没有就开所有概念。
 * 两个视图列一样（11-03 用户定；11-04 加纯净版三列）：概念、涨幅、强度（下分「当前」与「15分变化」）、纯净版（下分「5分涨1%」「大涨」「涨停」）、
 * 跌停，关注概念另有行末取关叉（主力净流入一列 2026-11-05 用户定删掉：用处不大）。
 * 纯净版五列（2026-11-05 起表头不再有「纯净版」组，五列表头统一用青色底区分，WiFi 左边的问号讲口径）：竞价「抢」「砸」
 * （09:24:00 竞价虚拟价到 09:25 开盘涨幅抬升 / 下降 1 个百分点以上的只数，一天一个值，09:25 后就有，停在历史分钟也是这个值）
 * 与下面三列。大涨、涨停 09:25 竞价结束就出一点（按开盘价），那一点的「5分涨1%」留空；竞价阶段 09:20～09:24 也逐分钟出点
 * （按那一分钟末的竞价虚拟价，2026-11-05 晚，纯净版方案第十五节），跟随最新时显示最近一点，抢、砸那时还没有；回看的时间轴从 09:25 起，看不到这几分钟。
 * 纯净版三列（2026-11-04，P0-纯净版概念与灵敏指标）：只数这个一级概念的纯净版成员（主炒在这个方向的股，开盘前就绪）——
 * 5 分钟涨幅抬升超 1 个百分点、涨幅过涨停幅度七成（含涨停）、此刻封着涨停；取 /api/intraday_timeline/pure_breadth（计算层逐分钟写好的表），
 * 跟最新时取最新一分钟、随列表 30 秒一刷，停在某一分钟时取不晚于它的最近一分钟。原来按开盘啦全量成员数的「涨停」列被纯净版的涨停顶替；
 * 二级概念、纯净版里没有成员的概念写「—」。点这三列的表头排序就是强度榜。
 * 15分变化是题材强度最新一分钟比 15 分钟前，取自概念雷达 /api/concept_radar 的 kpl_strength_chg_15m（同整体情绪页概念雷达，红增绿减）；
 * 涨停、跌停家数也取概念雷达（一级二级都有）。强度「当前」与「15分变化」在全部一级概念里的前三名挂名次小标签（复用概念雷达那套，
 * 第 1 名酒红、2～3 名深紫；15分变化只给涨的排名）。
 * 「所有概念」是 /api/concept_list 的全部一级概念（同整体情绪页的概念列表），默认按强度降序；点表头三态排序（降 → 升 → 取消，
 * 取消回到强度降序，存 itl-wc-all-sort），点「强度」或「当前」都按强度排；点一行同样交给宿主。
 * 手动选了某一分钟或在轻量演练里时（宿主 setAsOf 给出那一分钟），「所有概念」改取那一刻的快照
 * /api/intraday_timeline/concept_snapshot（10-17：涨幅、强度、15分变化都取题材分钟事实表同一个 5 分钟档；
 * 分钟事实表没有涨跌停家数，这两列写「—」，不拿最新的家数顶替），标题行写「HH:MM 档」；回到实时（as_of 为空）再用最新的概念列表。
 * 「关注概念」视图同样跟分钟（2026-11-04 用户定）：数值取同一份快照里的这些概念（快照只有一级概念，关注的二级概念写「—」），名次也在快照里排。
 * 泳道右侧的强度急变标记（2026-11-04）：每次重画后从「所有概念」这一刻的行里挑出 15分变化涨、跌各前三（timeline_movers.js 的 pick），
 * 经 opts.onMovers({tradeDate, asOf, up, down}) 交给宿主画到主图泳道右边；名次和数值没变不重发，换分钟、换日期还没取到时不发（留着上一份）。
 * 为此停在历史分钟或演练时，不管当前开着哪个视图都取那一分钟的快照（原来只在「所有概念」视图取）。
 * 点了泳道右侧的标记时宿主调 reveal(代码)：切到「所有概念」，把那一行滚到表格区中间（排在最前面、上面不够时贴着表头），
 * 那一行同时按列成分股的概念高亮；列表或快照还没到时等画出来再滚（2026-11-04 用户定）。点「当前拉升」方片同样走 reveal。
 * 再点同一个收起（左栏退回原来的小 Tab）时，「所有概念」滚回定位前的位置（2026-11-20 用户定）。
 * 以下是「关注概念」视图：
 * 列表来自全站唯一的关注概念列表 ConceptWatchlistStore（2026-10-15 起与整体情绪页关注概念、龙头图题材筛选池关注区共用，
 * 全站概念右键菜单「加入关注概念」写入）；只按名字关注、没有概念代码的条目（只在龙头图生效）这里不列。
 * 概念带 L1 / L2 标签（以概念雷达为准）；涨幅、强度取 /api/concept_list（开盘啦一级概念的实时数值，历史日是那天的快照，
 * 二级概念没有、留「—」），15分变化、涨停、跌停取概念雷达。
 * 默认按存储里的顺序（拖动行调整）；点表头按该列排序（降 → 升 → 取消），拖动一行会取消排序、按拖完的顺序显示。
 * 点一行交给宿主：右栏上方的涨速榜换成这个概念的成分股，下方走势图换成这个概念（11-03 用户定，10-24～11-02 曾改为打开个股弹窗）；本面板阻止这次点击的默认行为，
 * 全站概念左键委托不再重复打开。行末的小叉直接取关（2026-10-15），右键概念名走全站菜单也能移除。
 * 搜索框（2026-10-14；11-06 起只在「关注概念」视图、表格上方单独一行，不占标题行）：输入概念名或代码，表格区换成匹配的概念（一级二级都有，候选取 /api/concept_name_index，
 * 第一次点进搜索框时按当前交易日取），点一条或回车加入关注；清空或按 Esc 回到表格。
 * 第三个视图「主线题材」（2026-11-06 用户定）：前一个研判日的主线、新苗头与其他题材，每条配上近期活跃股（原叫昨日核心股）的只数、容量与此刻的均开、均收、涨停与封单、跌停与封单，
 * 表格、取数与列设置在 timeline_mainline_themes.js，这里只接视图切换、标题行（这个视图里纯净版问号换成「列设置 ▾」与它自己的问号）、
 * 点击与跟随日期 / 分钟 / 前台状态；点一行同样交给宿主（opts.onPick 带 mainline 与同名开盘啦概念），左栏和点概念是同一张成分股表，默认停在近期活跃股（2026-12-02）。
 * 当前交易日盘中每 30 秒重取一次（只在本大 Tab 在前台时）；切回本大 Tab、浏览器回前台按 S3 规则 2：距上次成功取数不到 30 秒直接显示、
 * 按「上次 + 30 秒」接着取，超过、失败或换了交易日立即取（公共判断 utils/qp_panel_freshness.js）。
 */
window.IntradayTimelineWatchConcepts = (function () {
    'use strict';

    var LIST_URL = '/api/concept_list';
    var SORT_KEY = 'itl-wc-sort';
    // 两个视图列一样（11-03 用户定）：概念、涨幅、强度（当前 / 15分变化）、纯净版三列、跌停；关注概念另有行末取关叉
    var SORTABLE = {change_pct: 'desc', strength: 'desc', strength_chg_15m: 'desc', pure_aup: 'desc', pure_adn: 'desc',
                    pure_up5: 'desc', pure_big: 'desc', pure_zt: 'desc',
                    dt_cnt: 'desc'};
    var ALL_SORT_KEY = 'itl-wc-all-sort';
    var ALL_SORTABLE = SORTABLE;
    var VIEW_KEY = 'itl-wc-view';
    var VIEW_ORDER_KEY = 'itl-wc-view-order';
    // 卡片 Tab 默认从左到右：所有概念、主线题材、关注概念（2026-11-06 用户定）；右边一把锁，解锁后可拖动调顺序（11-20 用户定，
    // 公共组件 QPSubtabOrder，顺序存 VIEW_ORDER_KEY）
    var VIEWS = {all: '所有概念', main: '主线题材', watch: '关注概念'};
    var LIVE_MS = 30000;
    // 概念区高度（2026-11-05 用户定，复盘 13.19；11-26 起三个视图各一个）：标题行右边齿轮里三行，分别调切到所有概念、主线题材、
    // 关注概念时概念区的高度。默认所有概念、关注概念 500px，主线题材 900px（用户：主线题材要看全，所有概念只看前排）；
    // 改过的存本机 HEIGHTS_KEY（{视图: 像素}，只存和默认不同的），下面今日拉升表跟着上下让位（中栏按内容高，不挤压）
    var HEIGHTS_KEY = 'itl-wc-heights';
    var HEIGHT = {min: 150, max: 1600, step: 50, def: {all: 500, main: 900, watch: 500}};

    var INDEX_URL = '/api/concept_name_index';
    var SNAP_URL = '/api/intraday_timeline/concept_snapshot';
    var PURE_URL = '/api/intraday_timeline/pure_breadth';
    var MAX_TILES = 4;   // 「当前拉升」最多放几张方片（用户定：只看最强的，放不下放 3 张也行）
    var PURE_COLS = ['pure_aup', 'pure_adn', 'pure_up5', 'pure_big', 'pure_zt'];
    // WiFi 左边问号里的口径（2026-11-05 用户定：表头去掉「纯净版」组后在这里讲清）
    var PURE_HELP = '青色表头五列只数主炒在这个方向的股（纯净版）。\n'
        + '抢 / 砸：最后一分钟竞价里被抢高或砸低的只数。\n'
        + '5分涨1%：最近 5 分钟涨了 1 个点以上的只数。\n'
        + '大涨 / 涨停：涨幅过涨停七成的只数、封着涨停的只数。\n'
        + '名字格在呼吸的，是开盘主攻说到的方向。\n'
        + '当前拉升：此刻最强的几个方向，只说哪里在拉，不是买点。';

    function store() { return window.ConceptWatchlistStore || null; }
    /** 有概念代码的关注条目（这里按代码取数）。 */
    function codedWatched(S) { return S ? S.get().filter(function (c) { return c.code; }) : []; }
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
        });
    }
    function num(v) { return v == null || v === '' || isNaN(+v) ? null : +v; }
    function signCls(v) { return v == null || v === 0 ? '' : (v > 0 ? 'itl-up' : 'itl-down'); }
    function fmtPct(v) { return v == null ? '—' : (v >= 0 ? '+' : '') + v.toFixed(2) + '%'; }
    /** 强度档位（同整体情绪页概念列表的着色阈值）：4 极强紫、3 强红、2 较强橙、1 黄、0 灰。 */
    function strengthTier(s) { return s >= 20000 ? 4 : s >= 10000 ? 3 : s >= 5000 ? 2 : s >= 2000 ? 1 : 0; }

    /**
     * 关注列表配上数值。level 以雷达为准；雷达里没有时用加入时记下的；都没有时，在一级概念列表里的算 L1，列表已取到但不在里面的算 L2。
     */
    function buildRows(watched, list, radarRows, pureRows) {
        var byCode = {};
        var radar = {};
        var pure = pureMap(pureRows);
        (list || []).forEach(function (r) { byCode[String(r.concept_code)] = r; });
        (radarRows || []).forEach(function (r) { radar[String(r.concept_code)] = r; });
        var loaded = !!(list && list.length);
        return (watched || []).map(function (c, i) {
            var r = byCode[c.code] || null;
            var x = radar[c.code] || null;
            var level = x && (x.level === 'L1' || x.level === 'L2') ? x.level
                : c.level === 'L1' || c.level === 'L2' ? c.level : (r ? 'L1' : (loaded ? 'L2' : ''));
            return {code: c.code, name: (r && r.concept_name) || (x && x.concept_name) || c.name || c.code, level: level, order: i,
                    change_pct: r ? num(r.change_pct) : null, strength: r ? num(r.strength) : null,
                    strength_chg_15m: x ? num(x.kpl_strength_chg_15m) : null,
                    zt_cnt: x ? num(x.zt_cnt) : null, dt_cnt: x ? num(x.dt_cnt) : null,
                    pure_up5: pureOf(pure, c.code, 'up5'), pure_big: pureOf(pure, c.code, 'big'), pure_zt: pureOf(pure, c.code, 'zt'),
                    pure_aup: pureOf(pure, c.code, 'auction_up'), pure_adn: pureOf(pure, c.code, 'auction_down')};
        });
    }

    /** 纯净版三列按概念代码索引。 */
    function pureMap(pureRows) {
        var out = {};
        (pureRows || []).forEach(function (r) { if (r && r.concept_code) out[String(r.concept_code)] = r; });
        return out;
    }

    /** 快照行（自带 15 分钟变化、没有涨跌停家数）配上纯净版三列。 */
    function withPure(rows, pureRows) {
        var pure = pureMap(pureRows);
        return (rows || []).map(function (r) {
            return Object.assign({}, r, {pure_aup: pureOf(pure, r.concept_code, 'auction_up'), pure_adn: pureOf(pure, r.concept_code, 'auction_down'),
                                         pure_up5: pureOf(pure, r.concept_code, 'up5'), pure_big: pureOf(pure, r.concept_code, 'big'),
                                         pure_zt: pureOf(pure, r.concept_code, 'zt')});
        });
    }

    /** 某个概念的纯净版只数；没有这个概念（二级概念、纯净版里没有成员）为 null（写「—」）；有这个概念但这一项这一刻还没有
     *  （09:25 那一点的「5分涨1%」）为 ''（留空）。 */
    function pureOf(map, code, col) {
        var r = map[String(code || '')];
        if (!r) return null;
        var v = num(r[col]);
        return v == null && col === 'up5' ? '' : v;
    }

    /** 没排序按存储顺序；排序时空值总在最后。 */
    function orderRows(rows, sort) {
        var out = rows.slice();
        if (!sort) return out;
        out.sort(function (a, b) {
            var va = a[sort.col], vb = b[sort.col];
            if (va == null && vb == null) return a.order - b.order;
            if (va == null) return 1;
            if (vb == null) return -1;
            return sort.dir === 'asc' ? va - vb : vb - va;
        });
        return out;
    }

    /** 所有概念的行：一级概念列表的数值，配上概念雷达里同一概念的强度 15 分钟变化与涨停、跌停家数（雷达没有的留空）。 */
    function buildAllRows(list, radarRows, pureRows) {
        var radar = {};
        var pure = pureMap(pureRows);
        (radarRows || []).forEach(function (r) { radar[String(r.concept_code)] = r; });
        return (list || []).map(function (c) {
            var x = radar[String(c.concept_code)];
            return Object.assign({}, c, {strength_chg_15m: x ? num(x.kpl_strength_chg_15m) : null,
                                         zt_cnt: x ? num(x.zt_cnt) : null, dt_cnt: x ? num(x.dt_cnt) : null,
                                         pure_up5: pureOf(pure, c.concept_code, 'up5'), pure_big: pureOf(pure, c.concept_code, 'big'),
                                         pure_zt: pureOf(pure, c.concept_code, 'zt'),
                                         pure_aup: pureOf(pure, c.concept_code, 'auction_up'), pure_adn: pureOf(pure, c.concept_code, 'auction_down')});
        });
    }

    /**
     * 强度「当前」与「15分变化」的前三名（2026-11-03 用户定，只标前三）：col 降序，空值不算；onlyPositive 时只算大于 0 的
     * （15 分钟强度全在掉时不给名次）。返回 {概念代码: 名次}。名次在全部一级概念里排（所有概念那一份），关注概念里看到的是同一个名次。
     */
    function topRanks(rows, col, onlyPositive) {
        var ranked = (rows || []).map(function (r) { return {code: String(r.concept_code || ''), v: num(r[col])}; })
            .filter(function (x) { return x.code && x.v != null && (!onlyPositive || x.v > 0); })
            .sort(function (a, b) { return b.v - a.v; });
        var out = {};
        ranked.slice(0, 3).forEach(function (x, i) { out[x.code] = i + 1; });
        return out;
    }

    /** 名次小标签：复用概念雷达那套（第 1 名酒红、2～3 名深紫，白字 12px）。 */
    function rankTag(rank) {
        var R = window.ConceptRadar;
        return rank && R && typeof R.strengthRankTag === 'function' ? R.strengthRankTag(rank) : '';
    }

    /** 所有概念：没排序时按强度降序（同整体情绪页概念列表）；排序时空值总在最后，同值保持接口顺序。 */
    function orderAll(list, sort) {
        var s = sort || {col: 'strength', dir: 'desc'};
        return (list || []).map(function (r, i) { return {r: r, i: i}; }).sort(function (a, b) {
            var va = num(a.r[s.col]), vb = num(b.r[s.col]);
            if (va == null && vb == null) return a.i - b.i;
            if (va == null) return 1;
            if (vb == null) return -1;
            return (s.dir === 'asc' ? va - vb : vb - va) || a.i - b.i;
        }).map(function (x) { return x.r; });
    }

    function loadSort(key, sortable) {
        try {
            var s = JSON.parse(window.localStorage.getItem(key));
            return s && sortable[s.col] && (s.dir === 'asc' || s.dir === 'desc') ? s : null;
        } catch (e) { return null; }
    }

    function saveSort(key, sort) {
        try { window.localStorage.setItem(key, JSON.stringify(sort)); } catch (e) { /* 存不了只影响刷新后 */ }
    }

    function loadView() {
        try {
            var v = window.localStorage.getItem(VIEW_KEY);
            return VIEWS[v] ? v : null;
        } catch (e) { return null; }
    }

    /**
     * 搜索候选：名称索引（一级二级都有，带父级）为主，再补上已取到的一级列表和雷达里索引没有的概念。
     * 返回 [{code, name, level, parentName}]，同一代码只留一条。
     */
    function buildPool(index, list, radarRows) {
        var byCode = {};
        Object.keys(index || {}).forEach(function (name) {
            var it = index[name] || {};
            var code = String(it.concept_code || '');
            if (code && !byCode[code]) byCode[code] = {code: code, name: name, level: it.parent_code ? 'L2' : 'L1', parent: it.parent_code || ''};
        });
        (radarRows || []).forEach(function (r) {
            var code = String(r.concept_code || '');
            if (code && !byCode[code]) {
                byCode[code] = {code: code, name: r.concept_name || code, level: r.level === 'L2' ? 'L2' : 'L1', parent: r.parent_code || ''};
            }
        });
        (list || []).forEach(function (r) {
            var code = String(r.concept_code || '');
            if (code && !byCode[code]) byCode[code] = {code: code, name: r.concept_name || code, level: 'L1', parent: ''};
        });
        return Object.keys(byCode).map(function (code) {
            var c = byCode[code];
            var p = c.parent && byCode[c.parent];
            return {code: c.code, name: c.name, level: c.level, parentName: p ? p.name : ''};
        });
    }

    /** 名称或代码包含关键字（不分大小写）；排序：名称完全相同 → 名称开头匹配 → 其余，同档一级在前、名字短的在前。 */
    function searchPool(pool, query) {
        var q = String(query || '').trim().toLowerCase();
        if (!q) return [];
        var rank = function (c) {
            var n = c.name.toLowerCase();
            return n === q ? 0 : n.indexOf(q) === 0 ? 1 : 2;
        };
        return pool.filter(function (c) { return c.name.toLowerCase().indexOf(q) >= 0 || c.code.indexOf(q) >= 0; })
            .map(function (c) { return {c: c, r: rank(c)}; })
            .sort(function (a, b) {
                return a.r - b.r || (a.c.level === b.c.level ? 0 : a.c.level === 'L1' ? -1 : 1)
                    || a.c.name.length - b.c.name.length || (a.c.name < b.c.name ? -1 : a.c.name > b.c.name ? 1 : 0);
            })
            .map(function (x) { return x.c; });
    }

    class WatchPanel {
        /** opts.onPick({code, name, level})：点了一行；opts.onMovers(前三)：强度 15 分钟变化涨跌前三变了（见文件头）。 */
        constructor(host, opts) {
            this.host = host;
            this.opts = opts || {};
            this.list = [];
            this.radarRows = [];
            var CR = window.ConceptRadar;
            this.radarApi = CR && typeof CR.createInstance === 'function' ? CR.createInstance() : null;   // 只用它取数（带 ETag）
            this.listDate = null;   // 已取到的那份列表对应的交易日参数
            this.tradeDate = null;
            this.live = false;
            this.active = false;
            this.seq = 0;
            this.fresh = window.QPPanelFreshness.create({periodMs: LIVE_MS, marketHours: 'cn', identity: () => this.tradeDate || ''});
            this.picked = null;
            this._backTop = null;    // 「所有概念」定位前的滚动位置，取消选中时滚回去（见 reveal）
            this.sort = loadSort(SORT_KEY, SORTABLE);
            this.allSort = loadSort(ALL_SORT_KEY, ALL_SORTABLE);
            this.view = loadView() || (codedWatched(store()).length ? 'watch' : 'all');
            this.dragCode = '';
            this.debug = {};
            this.query = '';
            this.hits = [];
            this.hitIdx = 0;
            this.nameIndex = null;   // {date, items}：搜索候选
            this.asOf = null;        // 宿主给的分钟（HH:MM:SS）；空 = 看最新
            this.snap = null;        // {key: 交易日|分钟, data}：「所有概念」那一分钟的快照
            this.snapSeq = 0;
            this.pure = null;        // {key: 交易日|分钟（跟最新为空）, data}：纯净版三列
            this.pureSeq = 0;
            var ML = window.IntradayTimelineMainline;
            this.mainline = ML ? new ML.MainlinePanel({onPick: (c) => { if (this.opts.onPick) this.opts.onPick(c); },
                                                       onRows: (d, rows, day) => { if (this.opts.onMainlineRows) this.opts.onMainlineRows(d, rows, day); },
                                                       isShown: () => this.view === 'main', repaint: () => this.paint()}) : null;
            if (!this.mainline && this.view === 'main') this.view = 'all';
            // 标题行只建这一次，之后重画只改个数，正在输入的搜索框不会被刷新打断
            this.host.innerHTML = '<div class="itl-wc__tiles" hidden></div><div class="itl-wc__head"><div class="qp-card-tabs itl-wc__tabs" role="tablist" aria-label="概念视图">'
                + Object.keys(VIEWS).map((v) => '<button id="itl-wc-tab-' + v + '" type="button" class="qp-card-tab" role="tab"'
                    + ' aria-selected="false" aria-controls="itl-wc-panel" data-itl-wc-view="' + v + '">' + VIEWS[v] + '</button>').join('') + '</div>'
                + '<span class="itl-wc__meta"></span>'
                + (ML ? '<button type="button" class="qp-dropdown-toggle itl-ml__colsbtn" data-itl-ml-cols aria-expanded="false"'
                    + ' aria-haspopup="dialog" title="选择显示的列 / 拖动排序" hidden>列设置 ▾</button>'
                    + '<button type="button" class="qp-help-toggle itl-ml__help" data-qp-help data-qp-help-width="460" data-qp-help-text="'
                    + esc(ML.HELP) + '" aria-label="主线题材说明" hidden>?</button>' : '')
                + '<button type="button" class="qp-help-toggle itl-wc__purehelp" data-qp-help data-qp-help-text="' + esc(PURE_HELP) + '"'
                + ' aria-label="纯净版五列说明">?</button>'
                + (window.DebugPopover ? window.DebugPopover.iconHtml({}) : '') + '</div>'
                // 搜索框只在「关注概念」里（2026-11-06 用户定：不占标题行的宽度），在表格上方单独一行
                + '<div class="itl-wc__searchbar"><input class="itl-wc__search" type="search" placeholder="搜索概念，回车加入关注"'
                + ' autocomplete="off" spellcheck="false"></div>'
                + '<div id="itl-wc-panel" class="itl-wc__body" role="tabpanel"></div><div class="itl-wc__hits" hidden></div>';
            this.input = this.host.querySelector('.itl-wc__search');
            if (window.QPSubtabOrder) {
                window.QPSubtabOrder.attach(this.host.querySelector('.itl-wc__tabs'),
                    {key: VIEW_ORDER_KEY, idAttr: 'data-itl-wc-view', label: '概念视图', itemClass: 'qp-card-tab'});
            }
            this._buildGear();
            this._onClick = (event) => this._click(event);
            this.host.addEventListener('click', this._onClick);
            this._bindDrag();
            this._bindSearch();
            this._paintTabs();
            this._syncHead();
            // 标题行的两个问号（纯净版五列、主线题材）交给全站帮助浮层（原来没绑，悬停、点击都不出说明）
            if (window.HelpPopover && typeof window.HelpPopover.bind === 'function') window.HelpPopover.bind(this.host.querySelector('.itl-wc__head'));
            this._onChanged = () => this.paint();
            var S = store();
            if (S) window.document.addEventListener(S.CHANGED, this._onChanged);
            // 开盘主攻的卡变了（timeline_attack.js）：灯和置顶跟着重画
            this._onAttack = (event) => { if (!event.detail || event.detail.tradeDate === this.tradeDate) this.paint(); };
            window.document.addEventListener('itl:attack', this._onAttack);
            this.paint();
        }

        /** 跟着页面的交易日走：日期变了立即重取；live 为真时（当前交易日盘中）在前台每 30 秒重取。 */
        follow(tradeDate, live) {
            var changed = tradeDate !== this.tradeDate;
            this.tradeDate = tradeDate;
            this.live = !!live;
            if (changed) {
                this.list = []; this.radarRows = []; this.listDate = null; this.nameIndex = null; this.snap = null; this.pure = null; this.tiles = null;
                this._backTop = null;   // 换了交易日，定位前的位置不再有意义
                this._moversSig = '';   // 宿主换日期时清掉了泳道标记：新的一天取到后照发，哪怕和之前某次一样
                this.paint();
                if (this.query) this._loadIndex();
            }
            if (changed || (this.active && this.live && !this.fresh.isFresh())) this._load();
            if (changed) { this._ensureSnap(); this._loadPure(); }
            this._arm();
            if (this.mainline) this.mainline.follow(tradeDate, live);
        }

        /** 宿主所选的分钟：空 = 跟最新（概念列表），否则「所有概念」取那一分钟的快照。 */
        setAsOf(asOf) {
            asOf = asOf ? String(asOf).slice(0, 8) : null;
            if (this.mainline) this.mainline.setAsOf(asOf);
            if (asOf === this.asOf) return;
            this.asOf = asOf;
            if (!asOf) { this.snapSeq += 1; this._loadPure(); this.paint(); return; }
            this._ensureSnap();
            this._loadPure();
        }

        _pureKey() { return this.tradeDate ? this.tradeDate + '|' + (this.asOf || '') : ''; }

        /** 纯净版三列：跟最新时随列表重取，停在某一分钟时同一分钟只取一次；取不到留着上一份。 */
        async _loadPure() {
            var key = this._pureKey();
            if (!key || !window.QP || !window.QP.fetchJson || (this.asOf && this.pure && this.pure.key === key)) return;
            var seq = ++this.pureSeq;
            var url = PURE_URL + '?trade_date=' + encodeURIComponent(this.tradeDate) + (this.asOf ? '&as_of=' + encodeURIComponent(this.asOf) : '');
            var result;
            try {
                result = await window.QP.fetchJson(url, {raw: true});
            } catch (error) {
                result = null;
            }
            if (seq !== this.pureSeq || !result || result.success === false) return;
            this.pure = {key: key, data: result.data || {}};
            this.tiles = {tradeDate: this.tradeDate, data: this.pure.data.pull_tiles || null};
            this.paint();
        }

        /** 这一刻的纯净版三列行：只认当前交易日、当前分钟那一份（跟最新时允许是上一轮的）。 */
        _pureRows() {
            return this.pure && this.pure.key === this._pureKey() ? this.pure.data.rows || [] : [];
        }

        _snapKey() { return this.tradeDate && this.asOf ? this.tradeDate + '|' + this.asOf : ''; }

        /** 停在某一分钟时取那一分钟的快照（「所有概念」视图和泳道右侧的强度急变标记都用）；同一个交易日、同一分钟只取一次。 */
        async _ensureSnap() {
            var key = this._snapKey();
            if (!key || (this.snap && this.snap.key === key) || !window.QP || !window.QP.fetchJson) return;
            var seq = ++this.snapSeq;
            var url = SNAP_URL + '?trade_date=' + encodeURIComponent(this.tradeDate) + '&as_of=' + encodeURIComponent(this.asOf);
            var started = performance.now();
            this.paint();   // 换分钟时先留着上一分钟的快照，标题行写「加载中」
            var result;
            try {
                result = await window.QP.fetchJson(url, {raw: true});
            } catch (error) {
                result = null;
            }
            if (seq !== this.snapSeq) return;
            this.snap = {key: key, data: result && result.success !== false ? (result.data || {}) : {rows: [], empty_reason: '概念快照取数失败'}};
            this.debug = {apiMs: Math.round(performance.now() - started), url: url, fetchDate: null};
            this.paint();
        }

        /** 「所有概念」现在显示的行：快照模式取快照（还没取到时用上一分钟的），否则概念列表配上雷达的 15 分钟变化。 */
        _allRows() {
            if (this.asOf) return this.snap ? withPure(this.snap.data.rows || [], this._pureRows()) : [];
            return buildAllRows(this.list, this.radarRows, this._pureRows());
        }

        setActive(on) {
            this.active = !!on;
            if (this.mainline) this.mainline.setActive(on);
            this._arm();   // 跟实时时：不到门槛直接显示、超过立即取（qp_panel_freshness.js 的 arm）
        }

        /**
         * 定位到「所有概念」里的某个概念：切到这个视图，把那一行滚到表格区中间；这一行还没画出来时记下，画出来后再滚。
         * 定位前的滚动位置记下来（2026-11-20 用户定）：宿主取消选中（setPicked 由有到无，左栏退回原来的小 Tab）时滚回去。
         * 连着定位几次只记第一次之前的位置；本来不在「所有概念」视图时不记（切视图已经滚回顶部，也不替用户切回原视图）。
         */
        reveal(code) {
            code = code ? String(code) : '';
            if (!code) return;
            if (this._backTop == null && this.view === 'all') this._backTop = this.host.querySelector('.itl-wc__body').scrollTop;
            if (this.view !== 'all') this._setView('all');   // 切视图会重画并滚回顶部，所以先切、再记待定位的那一行
            this._revealCode = code;
            this._scrollToReveal();
        }

        /** 开盘主攻此刻亮的方向（timeline_attack.js）：{at} 跟这张表同一个时刻。 */
        _lit() {
            var attack = window.IntradayTimelineAttack;
            return attack ? attack.litAt({tradeDate: this.tradeDate, minute: this.asOf}) : [];
        }

        /**
         * Tab 上面的「当前拉升」一行（2026-11-07 用户定）：最左边全市场，后面此刻最强的几个方向，开盘主攻亮着的边框闪；
         * 不管停在哪个视图都看得到，点方片定位到所有概念里那一行并列成分股。多的放不下就不放（行高固定，排不下的换到第二行被裁掉）。
         * 换分钟时新的一份到之前留着上一份，这一行不闪。
         */
        _paintTiles() {
            var box = this.host.querySelector('.itl-wc__tiles');
            if (!box) return;
            var lit = this._lit();
            // 出现新方向时把所有概念滚回顶部（亮的方向在最上面）；灯灭或顺序不变时不动用户的滚动位置
            var seen = this._litNames || [];
            var fresh = lit.some(function (x) { return seen.indexOf(x.name) < 0; });
            this._litNames = lit.map(function (x) { return x.name; });
            if (fresh && this.view === 'all') {
                var body = this.host.querySelector('.itl-wc__body');
                if (body) body.scrollTop = 0;
                this._backTop = null;   // 已经替用户滚回顶部，取消选中时不再滚回定位前
            }
            var data = this.tiles && this.tiles.tradeDate === this.tradeDate ? this.tiles.data : null;
            box.hidden = !data;
            if (!data) { box.innerHTML = ''; return; }
            var level = {};
            lit.forEach(function (x) { level[x.name] = x.level; });
            var items = (data.items || []).slice(0, MAX_TILES);   // 后台已按此刻拉升强度排好；亮着的方向不插队，走弱了就让位给更强的
            var market = data.market;
            var head = function (x) { return '<b>' + esc(x.name) + '<span class="itl-tile__zt">涨停' + x.zt + '</span></b>'; };
            var line = function (x) {
                var up = x !== market && x.rate > market.rate ? ' itl-tile__up' : '';
                return '<span class="itl-tile__line">拉升' + (x.up == null ? '—' : x.up) + '只 <span class="' + up.trim() + '">' + Math.round(x.rate) + '%</span></span>';
            };
            box.innerHTML = '<span class="itl-tile__title">当前<br>拉升</span>'
                + '<div class="itl-tile itl-tile--market" title="' + esc('全市场 ' + market.n + ' 只股：此刻封着涨停 ' + market.zt + ' 只，5 分钟涨幅抬升超 1 个点的占 ' + market.rate + '%') + '">' + head(market) + line(market) + '</div>'
                + (items.length ? items.map(function (x) {
                    var lamp = level[x.name] ? ' itl-lamp itl-lamp--' + level[x.name] : '';
                    var tip = String(x.since || '').slice(0, 5) + ' 上片；强度分 ' + x.score + '（拉升强度、拉升只数、5 分钟大涨的名次平均，只比这一分钟）；5 分钟内新封或大涨 ' + x.big5 + ' 只（新封 ' + x.zt5 + '）；拉升强度 ' + x.up_z + '；成交额占比 '
                        + (x.share_d == null ? '—' : (x.share_d > 0 ? '+' : '') + x.share_d + ' 个点') + '；综合分第 ' + x.score_rank + '；成分股 ' + x.n + ' 只。点一下在所有概念定位并列成分股';
                    return '<button type="button" class="itl-tile' + lamp + '" data-itl-wc-tile="' + esc(x.code || '') + '" data-itl-wc-tile-name="' + esc(x.name) + '" title="' + esc(tip) + '">' + head(x) + line(x) + '</button>';
                }).join('') : '<span class="itl-tile__none">暂无</span>');
        }

        /** 把待定位的那一行滚到表头下方可见区域的正中（滚不到负数，排在前几名时就贴着表头）。 */
        _scrollToReveal() {
            var code = this._revealCode;
            if (!code || this.view !== 'all') return;
            var body = this.host.querySelector('.itl-wc__body');
            var tr = body && Array.from(body.querySelectorAll('tr[data-code]')).filter(function (r) { return r.getAttribute('data-code') === code; })[0];
            if (!tr) return;
            this._revealCode = null;
            var head = body.querySelector('thead');
            var headH = head ? head.offsetHeight : 0;
            var rowTop = tr.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
            var target = rowTop - headH - (body.clientHeight - headH - tr.offsetHeight) / 2;
            body.scrollTop = Math.max(0, Math.round(target));
        }

        /** 高亮宿主当前展示成分股的那个概念（null 取消）；由有到无时「所有概念」滚回定位前的位置（见 reveal）。 */
        setPicked(code) {
            var was = this.picked;
            this.picked = code ? String(code) : null;
            this.host.querySelectorAll('tr[data-code]').forEach((tr) => {
                tr.classList.toggle('is-picked', tr.getAttribute('data-code') === this.picked);
            });
            if (was && !this.picked && this._backTop != null) {
                var top = this._backTop;
                this._backTop = null;
                this._revealCode = null;   // 那一行还没画出来时记下的待定位作废，免得画出来又滚过去
                if (this.view === 'all') this.host.querySelector('.itl-wc__body').scrollTop = top;
            }
        }

        /**
         * 标题行的齿轮 + 概念区高度面板（面板挂在中栏上：概念区自己裁掉溢出，放里面会被盖住）。
         * 面板每个视图一行（标签 − 值 + 还原），行序跟卡片 Tab 当前的顺序；切视图时概念区换成那个视图的高度。
         */
        _buildGear() {
            var doc = window.document;
            this.heights = this._loadHeights();
            var head = this.host.querySelector('.itl-wc__head');
            var anchor = (this.host.closest && this.host.closest('.itl__mid')) || this.host.parentNode;
            if (!head || !anchor) { this._applyHeight(true); return; }
            var gear = doc.createElement('button');
            gear.type = 'button';
            gear.className = 'qp-dropdown-toggle qp-dropdown-toggle--icon itl-wc__gear';
            gear.title = '设置各视图的概念区高度';
            gear.setAttribute('aria-label', '设置各视图的概念区高度');
            gear.setAttribute('aria-expanded', 'false');
            // 图标同今日拉升表的齿轮（那个脚本在本文件之后加载，用到时再取）
            gear.innerHTML = (window.IntradayTimelineAbnLite && window.IntradayTimelineAbnLite.GEAR_SVG) || '⚙';
            var wifi = head.querySelector('.dbg-wifi-icon');
            head.insertBefore(gear, wifi || null);
            var pop = doc.createElement('div');
            pop.className = 'itl-abn__pop itl-wc__pop';
            pop.hidden = true;
            pop.setAttribute('role', 'group');
            pop.setAttribute('aria-label', '概念区高度');
            pop.innerHTML = Object.keys(VIEWS).map((v) => {
                var label = VIEWS[v] + '高度';
                return '<div class="itl-wc__hrow" data-itl-wc-hrow="' + v + '">'
                    + '<span class="itl-size__label">' + label + '</span>'
                    + '<button type="button" class="itl-size__btn" data-itl-wc-hview="' + v + '" data-itl-wc-hstep="-1" aria-label="' + label + '调矮 50px">−</button>'
                    + '<input type="number" class="itl-abn__hin" data-itl-wc-hval="' + v + '" min="' + HEIGHT.min + '" max="' + HEIGHT.max + '" step="' + HEIGHT.step + '"'
                    + ' aria-label="' + label + '（像素），回车生效" title="填像素高度，回车或点别处生效">'
                    + '<button type="button" class="itl-size__btn" data-itl-wc-hview="' + v + '" data-itl-wc-hstep="1" aria-label="' + label + '调高 50px">+</button>'
                    + '<button type="button" class="itl-size__btn itl-size__reset" data-itl-wc-hview="' + v + '" data-itl-wc-hstep="0"'
                    + ' title="回到默认 ' + HEIGHT.def[v] + 'px">还原</button></div>';
            }).join('');
            anchor.appendChild(pop);
            this.gear = gear;
            this.pop = pop;
            gear.addEventListener('click', () => this._togglePop(pop.hidden));
            pop.addEventListener('click', (event) => {
                var b = event.target && event.target.closest && event.target.closest('[data-itl-wc-hstep]');
                if (!b || b.disabled) return;
                var v = b.getAttribute('data-itl-wc-hview');
                var step = Number(b.getAttribute('data-itl-wc-hstep'));
                this._setHeight(v, step === 0 ? null : this._heightOf(v) + step * HEIGHT.step);
            });
            pop.addEventListener('change', (event) => {
                var hin = event.target && event.target.closest && event.target.closest('[data-itl-wc-hval]');
                if (!hin) return;
                var h = Math.round(Number(hin.value));
                if (String(hin.value).trim() === '' || !isFinite(h) || h <= 0) { this._fillPop(); return; }   // 清空或乱填：保持原值
                this._setHeight(hin.getAttribute('data-itl-wc-hval'), h);
            });
            pop.addEventListener('keydown', (event) => {
                if (event.key === 'Enter' && event.target.matches && event.target.matches('[data-itl-wc-hval]')) event.target.blur();
            });
            this._onDocDown = (event) => {
                if (!pop.hidden && !pop.contains(event.target) && !gear.contains(event.target)) this._togglePop(false);
            };
            this._onKey = (event) => { if (event.key === 'Escape' && !pop.hidden) { event.preventDefault(); this._togglePop(false); } };
            doc.addEventListener('mousedown', this._onDocDown, true);
            doc.addEventListener('keydown', this._onKey);
            this._applyHeight(true);
        }

        _loadHeights() {
            var out = {};
            try {
                var saved = JSON.parse(window.localStorage.getItem(HEIGHTS_KEY) || '{}') || {};
                Object.keys(VIEWS).forEach((v) => {
                    var h = Number(saved[v]);
                    if (h >= HEIGHT.min && h <= HEIGHT.max) out[v] = Math.round(h);
                });
            } catch (e) { /* 读不到本机存储就用默认高度 */ }
            return out;
        }

        _heightOf(view) {
            return this.heights[view] != null ? this.heights[view] : HEIGHT.def[view];
        }

        _togglePop(open) {
            this.pop.hidden = !open;
            this.gear.setAttribute('aria-expanded', open ? 'true' : 'false');
            this.gear.classList.toggle('is-open', !!open);
            if (open) {
                // 行序跟卡片 Tab 当前的顺序（Tab 可以解锁拖动换顺序）
                this.host.querySelectorAll('.itl-wc__tabs [data-itl-wc-view]').forEach((b) => {
                    var row = this.pop.querySelector('[data-itl-wc-hrow="' + b.getAttribute('data-itl-wc-view') + '"]');
                    if (row) this.pop.appendChild(row);
                });
                this._fillPop();
                var g = this.gear.getBoundingClientRect(), a = this.pop.offsetParent ? this.pop.offsetParent.getBoundingClientRect() : {top: 0};
                this.pop.style.top = Math.round(g.bottom - a.top + 4) + 'px';
            }
        }

        /** 改某个视图的高度；null 或等于默认值 = 回到默认（不存）。改的是当前视图时概念区立即跟着变。 */
        _setHeight(view, h) {
            if (!HEIGHT.def[view]) return;
            var next = h == null ? null : Math.max(HEIGHT.min, Math.min(HEIGHT.max, Math.round(h)));
            if (next == null || next === HEIGHT.def[view]) delete this.heights[view];
            else this.heights[view] = next;
            try {
                if (Object.keys(this.heights).length) window.localStorage.setItem(HEIGHTS_KEY, JSON.stringify(this.heights));
                else window.localStorage.removeItem(HEIGHTS_KEY);
            } catch (e) { /* 存不了只影响下次打开 */ }
            this._applyHeight();
        }

        /** 概念区按当前视图的高度画；高度变了通知页面（中栏高度变了，吸顶与右栏重新量尺寸），quiet 为真时（建页时）不通知。 */
        _applyHeight(quiet) {
            var h = this._heightOf(this.view) + 'px';
            var changed = this.host.style.height !== h;
            this.host.classList.add('is-sized');
            this.host.style.height = h;
            this._fillPop();
            if (changed && !quiet) window.dispatchEvent(new window.Event('resize'));
        }

        _fillPop() {
            if (!this.pop) return;
            this.pop.querySelectorAll('[data-itl-wc-hval]').forEach((hin) => {
                if (window.document.activeElement !== hin) hin.value = String(this._heightOf(hin.getAttribute('data-itl-wc-hval')));
            });
            this.pop.querySelectorAll('[data-itl-wc-hstep]').forEach((btn) => {
                var v = btn.getAttribute('data-itl-wc-hview');
                var step = Number(btn.getAttribute('data-itl-wc-hstep'));
                var shown = this._heightOf(v);
                btn.disabled = step > 0 ? shown >= HEIGHT.max : step < 0 ? shown <= HEIGHT.min : this.heights[v] == null;
            });
        }

        destroy() {
            this.seq += 1;
            this.fresh.disarm();
            if (this.mainline) this.mainline.destroy();
            if (this._onDocDown) window.document.removeEventListener('mousedown', this._onDocDown, true);
            if (this._onKey) window.document.removeEventListener('keydown', this._onKey);
            if (this.pop) this.pop.remove();
            this.host.removeEventListener('click', this._onClick);
            var S = store();
            if (S) window.document.removeEventListener(S.CHANGED, this._onChanged);
            window.document.removeEventListener('itl:attack', this._onAttack);
        }

        _arm() {
            if (this.active && this.live && this.tradeDate) this.fresh.arm(() => this._load());
            else this.fresh.disarm();
        }

        async _load() {
            if (!this.tradeDate || !window.QP || !window.QP.fetchJson) return;
            var seq = ++this.seq;
            var date = this.tradeDate;
            var url = LIST_URL + '?trade_date=' + encodeURIComponent(date);
            var started = performance.now();
            var token = this.fresh.begin();
            var radarJob = this.radarApi ? this.radarApi.fetchRadarData(date) : Promise.resolve(null);
            if (!this.asOf) this._loadPure();
            var result;
            var radar;
            try {
                result = await window.QP.fetchJson(url, {raw: true});
            } catch (error) {
                result = null;   // 取不到就留着上一份，下一轮再取
            }
            radar = await radarJob;   // 取不到返回 null
            this.fresh.done(token, !!result && result.success !== false);
            if (seq !== this.seq) return;
            if (radar && radar.rows) this.radarRows = radar.rows;
            if (!result || result.success === false) { this.paint(); return; }
            var data = result.data || {};
            this.list = data.list || [];
            this.listDate = date;
            this.debug = {apiMs: Math.round(performance.now() - started), url: url, fetchDate: data.fetch_date || null};
            this.paint();
        }

        paint() {
            var S = store();
            var watched = codedWatched(S);
            var body = this.host.querySelector('.itl-wc__body');
            var started = performance.now();
            var main = this.view === 'main' && this.mainline;
            if (main) {
                var mm = this.mainline.meta(), metaEl = this.host.querySelector('.itl-wc__meta');
                metaEl.textContent = mm[0];
                metaEl.title = mm[1];
                this.mainline.paint(body, this.picked);
            } else if (this.view === 'all') {
                this.host.querySelector('.itl-wc__meta').title = '';
                this._paintAll(body);
            } else {
                this.host.querySelector('.itl-wc__meta').title = '';
                this._paintWatch(body, watched);
            }
            if (window.DebugPopover && window.DebugPopover.attach) {
                var dbg = main ? this.mainline.debugInfo() : {api_ms: this.debug.apiMs, url: this.debug.url,
                                                             chart_meta: {concept_fetch_date: this.debug.fetchDate}};
                window.DebugPopover.attach(this.host, Object.assign(dbg, {render_ms: performance.now() - started, refresh_source: VIEWS[this.view]}));
            }
            if (this.query) this._setQuery(this.query, true);   // 列表、雷达刚取到或关注变了：候选与「已关注」跟着更新
            this._paintTiles();
            this._scrollToReveal();   // 点泳道标记时这一行还没画出来：画出来了就滚过去
            this._emitMovers();
        }

        /**
         * 这一刻的强度 15 分钟变化涨跌前三交给宿主（泳道右侧标记）：数据和「所有概念」那一列同一份；
         * 换了分钟或交易日、新的一份还没取到时不发，宿主留着上一份（演练里不一闪一闪）；名次和数值没变不重发。
         */
        _emitMovers() {
            var Movers = window.IntradayTimelineMovers;
            if (!Movers || !this.opts.onMovers || !this.tradeDate) return;
            var ready = this.asOf ? !!(this.snap && this.snap.key === this._snapKey())
                : !!(this.listDate && this.listDate === this.tradeDate && this.radarRows.length);
            if (!ready) return;
            var picked = Movers.pick(this._allRows());
            var movers = {tradeDate: this.tradeDate, asOf: this.asOf, up: picked.up, down: picked.down};
            var sig = Movers.signature(movers);
            if (sig === this._moversSig) return;
            this._moversSig = sig;
            this.opts.onMovers(movers);
        }

        _paintTabs() {
            this.host.querySelectorAll('[data-itl-wc-view]').forEach((b) => {
                var on = b.getAttribute('data-itl-wc-view') === this.view;
                b.classList.toggle('on', on);
                b.setAttribute('aria-selected', on ? 'true' : 'false');
                b.tabIndex = on ? 0 : -1;
            });
            this.host.querySelector('.itl-wc__body').setAttribute('aria-labelledby', 'itl-wc-tab-' + this.view);
        }

        _setView(view) {
            if (!VIEWS[view] || view === this.view) return;
            this.view = view;
            try { window.localStorage.setItem(VIEW_KEY, view); } catch (e) { /* 存不了只影响刷新后 */ }
            if (view !== 'watch' && this.query) { this.input.value = ''; this._setQuery(''); }
            this._backTop = null;   // 换了视图，定位前的位置不再有意义
            this._paintTabs();
            this._syncHead();
            this.paint();
            this._applyHeight();   // 每个视图各有高度（11-26 用户定）
            this.host.querySelector('.itl-wc__body').scrollTop = 0;
            this._ensureSnap();
        }

        /** 随视图换控件：搜索框只在「关注概念」；「主线题材」里藏纯净版问号，露出列设置与主线题材问号。 */
        _syncHead() {
            var main = this.view === 'main';
            var show = (sel, on) => { var el = this.host.querySelector(sel); if (el) el.hidden = !on; };
            show('.itl-wc__searchbar', this.view === 'watch');
            show('.itl-wc__purehelp', !main);
            show('.itl-ml__colsbtn', main);
            show('.itl-ml__help', main);
        }

        /**
         * 两个视图共用的两行表头：概念、涨幅、强度（下分当前、15分变化）、纯净版（下分三列）、跌停；关注概念另带行末取关那一列（空表头）。
         * 排序状态各记各的（关注概念 itl-wc-sort、所有概念 itl-wc-all-sort）。
         */
        _headHtml(table, sortNow, withDel) {
            var th = (col, label, attrs, noArrow) => this._th(col, label, table, sortNow, attrs, noArrow);
            var c = window.QP && window.QP.c ? window.QP.c : null;
            // 纯净版五列的表头色（设计体系青色）：写进表格的 CSS 变量，样式表里给这五个表头用
            var tone = c ? ' style="--itl-pure-bg:' + c('CYAN_PALE') + ';--itl-pure-fg:' + c('CYAN_HEAVY') + '"' : '';
            return '<thead' + tone + '><tr>' + th('name', '概念', ' rowspan="2"') + th('change_pct', '涨幅', ' rowspan="2"')
                + th('strength', '强度', ' colspan="2"', true)
                + '<th colspan="2" class="itl-wc__p" title="竞价 09:24 → 09:25 的变化（纯净版成员）">竞价</th>'
                + th('pure_up5', '5分<br>涨1%', ' rowspan="2" title="5 分钟涨幅抬升超过 1 个百分点的只数（纯净版成员，09:31 起）"')
                + th('pure_big', '大涨', ' rowspan="2" title="涨幅过涨停幅度七成的只数（纯净版成员，10cm 7%、20cm 14%，含涨停）"')
                + th('pure_zt', '涨停', ' rowspan="2" title="此刻封着涨停的只数（纯净版成员，炸板的不算）"')
                + th('dt_cnt', '跌停', ' rowspan="2"')
                + (withDel ? '<th class="itl-wc__del" rowspan="2"></th>' : '')
                + '</tr><tr>' + th('strength', '当前') + th('strength_chg_15m', '15分变化')
                + th('pure_aup', '抢', ' title="09:24 虚拟价到 09:25 开盘涨幅抬升 1 个百分点以上的只数"')
                + th('pure_adn', '砸', ' title="09:24 虚拟价到 09:25 开盘涨幅下降 1 个百分点以上的只数"') + '</tr></thead>';
        }

        /** 强度 15 分钟变化：红增绿减、0 浅灰、没有值留空；前三名后面挂名次小标签。 */
        _chgTd(chg, rank) {
            return '<td class="' + (chg === 0 ? 'itl-wc__zero' : signCls(chg)) + '">' + (chg == null ? '' : (chg > 0 ? '+' : '') + Math.round(chg))
                + rankTag(rank) + '</td>';
        }

        /** 强度当前值：按档着色，前三名后面挂名次小标签。 */
        _strengthTd(s, rank) {
            return '<td class="itl-wc__s' + (s == null ? '' : ' itl-wc__s--' + strengthTier(s)) + '">' + (s == null ? '—' : Math.round(s))
                + rankTag(rank) + '</td>';
        }

        /**
         * 所有概念：一级概念全列。停在历史分钟（快照）时分钟事实表里没有涨跌停家数，这两列写「—」，不拿最新的家数顶替。
         */
        _paintAll(body) {
            var list = this._allRows();
            var meta = list.length ? '共 ' + list.length + ' 个' : '';
            if (this.asOf) {
                var fresh = this.snap && this.snap.key === this._snapKey();
                var point = fresh && this.snap.data.point;
                meta = !fresh ? '加载中…' : point ? point.slice(0, 5) + ' 档 · ' + meta : '';
            }
            this.host.querySelector('.itl-wc__meta').textContent = meta;
            if (!list.length) {
                var reason = this.asOf ? (this.snap && this.snap.key === this._snapKey() && this.snap.data.empty_reason) || '概念快照加载中…'
                    : this.listDate && this.listDate === this.tradeDate ? '这一天没有概念数据' : '概念列表加载中…';
                body.innerHTML = '<div class="itl-empty">' + esc(reason) + '</div>';
                return;
            }
            var CM = window.ConceptContextMenu;
            var sRank = topRanks(list, 'strength'), cRank = topRanks(list, 'strength_chg_15m', true);
            var lit = {};
            this._lit().forEach(function (x) { lit[x.name] = x.level; });
            var levelOf = function (c) { return lit[c.concept_name] || 9; };
            // 亮的方向置顶（这张表很长，只亮不置顶看不到）：第一个方向、第二个方向，其余照排序
            var ordered = orderAll(list, this.allSort).map(function (c, i) { return [c, i]; }).sort(function (a, b) {
                return levelOf(a[0]) - levelOf(b[0]) || a[1] - b[1];
            }).map(function (x) { return x[0]; });
            body.innerHTML = '<table class="itl-wc__table itl-wc__table--all">' + this._headHtml(ALL_SORTABLE, this.allSort, false) + '<tbody>'
                + ordered.map((c) => {
                    var code = String(c.concept_code || '');
                    var name = c.concept_name || code;
                    var lamp = lit[name] ? ' itl-lamp itl-lamp--' + lit[name] : '';
                    var pct = num(c.change_pct), s = num(c.strength), chg = c.strength_chg_15m;
                    var attrs = CM && CM.nameAttr ? CM.nameAttr(name, code, 'L1')
                        : 'data-cn-name="' + esc(name) + '" data-cn-code="' + esc(code) + '"';
                    var rowCls = (code === this.picked ? 'is-picked' : '') + (lit[name] ? ' itl-wc__row--lit' : '');
                    return '<tr data-code="' + esc(code) + '"' + (rowCls ? ' class="' + rowCls.trim() + '"' : '') + ' title="点一下看成分股">'
                        + '<td class="itl-wc__name' + lamp + '"><span ' + attrs + '>' + esc(name) + '</span></td>'
                        + '<td class="' + signCls(pct) + '">' + fmtPct(pct) + '</td>'
                        + this._strengthTd(s, sRank[code])
                        + this._chgTd(chg, cRank[code])
                        + this._pureTds(c)
                        + this._countTd(num(c.dt_cnt), 'itl-down') + '</tr>';
                }).join('') + '</tbody></table>';
        }

        /** 关注概念视图的数据：(一级概念列表, 雷达那份)。停在某一分钟时两份都换成那一分钟的快照（快照没有涨跌停家数）。 */
        _watchSources() {
            if (!this.asOf) return [this.list, this.radarRows];
            var snapRows = this.snap ? this.snap.data.rows || [] : [];
            return [snapRows, snapRows.map(function (r) {
                return {concept_code: r.concept_code, concept_name: r.concept_name, level: 'L1',
                        kpl_strength_chg_15m: r.strength_chg_15m, zt_cnt: null, dt_cnt: null};
            })];
        }

        _paintWatch(body, watched) {
            var src = this._watchSources();
            var rows = orderRows(buildRows(watched, src[0], src[1], this._pureRows()), this.sort);
            var all = buildAllRows(src[0], src[1]);   // 名次在全部一级概念里排，同所有概念
            var ranks = {s: topRanks(all, 'strength'), c: topRanks(all, 'strength_chg_15m', true)};
            var meta = watched.length ? watched.length + ' 个' : '';
            if (this.asOf && watched.length) {
                var fresh = this.snap && this.snap.key === this._snapKey();
                var point = fresh && this.snap.data.point;
                meta = !fresh ? '加载中…' : (point ? point.slice(0, 5) + ' 档 · ' : '') + meta;
            }
            this.host.querySelector('.itl-wc__meta').textContent = meta;
            if (!watched.length) {
                body.innerHTML = '<div class="itl-empty">还没有关注概念：在上方搜索，或在任意地方右键概念名，选「加入关注概念」（和整体情绪页、龙头图共用一份）。</div>';
            } else {
                body.innerHTML = '<table class="itl-wc__table itl-wc__table--watch">' + this._headHtml(SORTABLE, this.sort, true)
                    + '<tbody>' + rows.map((r) => this._rowHtml(r, ranks)).join('') + '</tbody></table>';
            }
        }

        /** attrs 是额外的 th 属性（rowspan / colspan）；noArrow 用在分组表头上，排序箭头只标在子列。 */
        _th(col, label, table, sortNow, attrs, noArrow) {
            var cols = table || SORTABLE;
            var cur = table ? sortNow : this.sort;
            var sortable = !!cols[col];
            var on = sortable && cur && cur.col === col;
            var arrow = on && !noArrow ? (cur.dir === 'asc' ? ' ▲' : ' ▼') : '';
            var cls = (sortable ? 'itl-wc__sort' + (on ? ' is-on' : '') : '') + (PURE_COLS.indexOf(col) >= 0 ? ' itl-wc__p' : '');
            return '<th' + (attrs || '') + (cls.trim() ? ' class="' + cls.trim() + '"' : '') + (sortable ? ' data-itl-wc-sort="' + col + '"' : '')
                + '>' + label + arrow + '</th>';
        }

        _rowHtml(r, ranks) {
            var CM = window.ConceptContextMenu;
            var attrs = CM && CM.nameAttr ? CM.nameAttr(r.name, r.code, r.level)
                : 'data-cn-name="' + esc(r.name) + '" data-cn-code="' + esc(r.code) + '"';
            var lv = r.level ? '<span class="itl-wc__lv itl-wc__lv--' + r.level.toLowerCase() + '">' + r.level + '</span>' : '';
            var attack = window.IntradayTimelineAttack;
            var level = attack ? attack.levelOf(r.name, {tradeDate: this.tradeDate, minute: this.asOf}) : 0;
            var lamp = level ? ' itl-lamp itl-lamp--' + level : '';
            return '<tr data-code="' + esc(r.code) + '" draggable="true"' + (r.code === this.picked ? ' class="is-picked"' : '')
                + ' title="点一下看成分股；拖动行调整顺序">'
                + '<td class="itl-wc__name' + lamp + '">' + lv + '<span ' + attrs + '>' + esc(r.name) + '</span></td>'
                + '<td class="' + signCls(r.change_pct) + '">' + fmtPct(r.change_pct) + '</td>'
                + this._strengthTd(r.strength, ranks.s[r.code])
                + this._chgTd(r.strength_chg_15m, ranks.c[r.code])
                + this._pureTds(r)
                + this._countTd(r.dt_cnt, 'itl-down')
                + '<td class="itl-wc__del"><button type="button" class="itl-wc__x" data-itl-wc-del="' + esc(r.code) + '"'
                + ' title="取关" aria-label="取关 ' + esc(r.name) + '">×</button></td></tr>';
        }

        /** 纯净版五列：抢红、砸绿，其余三列红字，0 浅灰，没有这个概念写「—」，这一刻还没有的（09:25 的 5分涨1%）留空。 */
        _pureTds(r) {
            return this._countTd(r.pure_aup, 'itl-up') + this._countTd(r.pure_adn, 'itl-down')
                + this._countTd(r.pure_up5, 'itl-up') + this._countTd(r.pure_big, 'itl-up') + this._countTd(r.pure_zt, 'itl-up');
        }

        /** 涨停红、跌停绿（同概念雷达），0 家浅灰，没取到写「—」，''（这一刻还没有）留空。 */
        _countTd(n, cls) {
            if (n === '') return '<td></td>';
            if (n == null) return '<td>—</td>';
            return '<td class="' + (n > 0 ? cls : 'itl-wc__zero') + '">' + n + '</td>';
        }

        _click(event) {
            var tile = event.target.closest('[data-itl-wc-tile]');
            if (tile) {
                var tileCode = tile.getAttribute('data-itl-wc-tile');
                if (tileCode) {
                    this.reveal(tileCode);
                    if (this.opts.onPick) this.opts.onPick({code: tileCode, name: tile.getAttribute('data-itl-wc-tile-name'), level: 'L1'});
                }
                return;
            }
            var tab = event.target.closest('[data-itl-wc-view]');
            if (tab) { this._setView(tab.getAttribute('data-itl-wc-view')); return; }
            var colsBtn = event.target.closest('[data-itl-ml-cols]');
            if (colsBtn) { if (this.mainline) this.mainline.toggleCols(colsBtn); return; }
            if (this.view === 'main') {
                if (this.mainline && event.target.closest('.itl-wc__body')) this.mainline.click(event);
                return;
            }
            var hit = event.target.closest('[data-itl-wc-hit]');
            if (hit) { this._addHit(+hit.getAttribute('data-itl-wc-hit')); return; }
            var del = event.target.closest('[data-itl-wc-del]');
            if (del) {   // 取关：存储发变更事件，表格随之重画（全站共用的关注列表，另两处同步）
                var S0 = store();
                if (S0) S0.remove(del.getAttribute('data-itl-wc-del'));
                return;
            }
            var th = event.target.closest('[data-itl-wc-sort]');
            if (th) {
                var col = th.getAttribute('data-itl-wc-sort');
                var all = this.view === 'all';
                var def = (all ? ALL_SORTABLE : SORTABLE)[col];
                var s = all ? this.allSort : this.sort;
                var next = !s || s.col !== col ? {col: col, dir: def}
                    : s.dir === def ? {col: col, dir: def === 'desc' ? 'asc' : 'desc'} : null;
                if (all) { this.allSort = next; saveSort(ALL_SORT_KEY, next); } else { this.sort = next; saveSort(SORT_KEY, next); }
                this.paint();
                return;
            }
            var tr = event.target.closest('tr[data-code]');
            if (!tr || event.target.closest('.stock-name-link')) return;
            // 点一行由本面板交给盯盘页（右栏上方列成分股）：阻止默认，全站概念左键委托（打开个股弹窗）与盯盘页的点击处理就不再接手
            event.preventDefault();
            if (this.view === 'all') {
                var code = tr.getAttribute('data-code');
                var c = this._allRows().filter((r) => String(r.concept_code) === code)[0];
                if (c && this.opts.onPick) this.opts.onPick({code: code, name: c.concept_name || code, level: 'L1'});
                return;
            }
            var S = store();
            var item = codedWatched(S).filter((c) => c.code === tr.getAttribute('data-code'))[0] || null;
            if (item && this.opts.onPick) {
                var row = buildRows([item], this.list, this.radarRows, this._pureRows())[0];
                this.opts.onPick({code: row.code, name: row.name, level: row.level});
            }
        }

        _bindSearch() {
            var input = this.input;
            input.addEventListener('focus', () => this._loadIndex());
            input.addEventListener('input', () => this._setQuery(input.value));
            input.addEventListener('keydown', (e) => {
                if (e.isComposing || e.keyCode === 229) return;   // 输入法选字时的回车、方向键不归这里
                if (e.key === 'Escape') { input.value = ''; this._setQuery(''); input.blur(); return; }
                if (!this.hits.length) return;
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    var n = this.hits.length;
                    this.hitIdx = (this.hitIdx + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
                    this._paintHits();
                } else if (e.key === 'Enter') {
                    e.preventDefault();
                    this._addHit(this.hitIdx);
                }
            });
        }

        /** 取搜索候选：每个交易日取一次，取不到下次点进搜索框再取。 */
        async _loadIndex() {
            var date = this.tradeDate;
            if (!date || (this.nameIndex && this.nameIndex.date === date) || this._indexJob || !window.QP || !window.QP.fetchJson) return;
            this._indexJob = window.QP.fetchJson(INDEX_URL + '?trade_date=' + encodeURIComponent(date), {raw: true})
                .catch(function () { return null; });
            var result = await this._indexJob;
            this._indexJob = null;
            if (date !== this.tradeDate || !result || !result.success || !result.data) return;
            this.nameIndex = {date: date, items: result.data.items || {}};
            if (this.query) this._setQuery(this.query, true);
        }

        /** keep 为真时是候选或关注状态变了、关键字没变：保留键盘选中的位置。 */
        _setQuery(text, keep) {
            this.query = String(text || '').trim();
            var pool = buildPool(this.nameIndex && this.nameIndex.items, this.list, this.radarRows);
            this.hits = searchPool(pool, this.query);
            this.hitIdx = keep ? Math.min(this.hitIdx, Math.max(this.hits.length - 1, 0)) : 0;
            this.host.querySelector('.itl-wc__body').hidden = !!this.query;
            this.host.querySelector('.itl-wc__hits').hidden = !this.query;
            if (this.query) this._paintHits();
        }

        /** 搜索结果：L1 / L2 标签、概念名（二级带父级名）、右边「＋ 关注」或「已关注」。 */
        _paintHits() {
            var box = this.host.querySelector('.itl-wc__hits');
            var S = store();
            if (!this.hits.length) {
                var loading = !this.nameIndex && this._indexJob;
                box.innerHTML = '<div class="itl-empty">' + (loading ? '概念列表加载中…' : '没有匹配「' + esc(this.query) + '」的概念') + '</div>';
                return;
            }
            box.innerHTML = this.hits.map((c, i) => {
                var on = S && S.has(c.code);
                return '<div class="itl-wc__hit' + (i === this.hitIdx ? ' is-active' : '') + (on ? ' is-on' : '') + '" data-itl-wc-hit="' + i + '">'
                    + '<span class="itl-wc__lv itl-wc__lv--' + c.level.toLowerCase() + '">' + c.level + '</span>'
                    + '<span class="itl-wc__hit-name">' + esc(c.name) + '</span>'
                    + (c.parentName ? '<span class="itl-wc__hit-parent">' + esc(c.parentName) + '</span>' : '')
                    + '<span class="itl-wc__hit-act">' + (on ? '已关注' : '＋ 关注') + '</span></div>';
            }).join('');
            var active = box.querySelector('.is-active');
            if (active && active.scrollIntoView) active.scrollIntoView({block: 'nearest'});
        }

        /** 加入关注；已关注的不动。加完留在搜索结果里，可以接着加，存储变更会让结果重画成「已关注」。 */
        _addHit(i) {
            var c = this.hits[i];
            var S = store();
            if (!c || !S) return;
            this.hitIdx = i;
            if (!S.add({code: c.code, name: c.name, level: c.level})) this._paintHits();
        }

        /** 拖动一行放到另一行上：挪到那一行前面，并取消列排序（否则看不出拖动的效果）。 */
        _bindDrag() {
            var host = this.host;
            var clear = () => host.querySelectorAll('tr.is-drag-over').forEach((tr) => tr.classList.remove('is-drag-over'));
            host.addEventListener('dragstart', (e) => {
                var tr = e.target.closest && e.target.closest('tr[data-code]');
                if (!tr) return;
                this.dragCode = tr.getAttribute('data-code');
                tr.classList.add('is-dragging');
                if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', this.dragCode); }
            });
            host.addEventListener('dragover', (e) => {
                var tr = e.target.closest && e.target.closest('tr[data-code]');
                if (!tr || !this.dragCode || tr.getAttribute('data-code') === this.dragCode) return;
                e.preventDefault();
                clear();
                tr.classList.add('is-drag-over');
                if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
            });
            host.addEventListener('drop', (e) => {
                var tr = e.target.closest && e.target.closest('tr[data-code]');
                var source = this.dragCode;
                this.dragCode = '';
                clear();
                if (!tr || !source || tr.getAttribute('data-code') === source) return;
                e.preventDefault();
                this.sort = null;
                saveSort(SORT_KEY, null);
                var S = store();
                // 挪成了由存储发变更事件、表格随之重画；没挪成也要重画，排序已取消
                if (!(S && S.moveBefore(source, tr.getAttribute('data-code')))) this.paint();
            });
            host.addEventListener('dragend', () => {
                this.dragCode = '';
                clear();
                host.querySelectorAll('tr.is-dragging').forEach((tr) => tr.classList.remove('is-dragging'));
            });
        }
    }

    return {WatchPanel: WatchPanel, buildRows: buildRows, orderRows: orderRows, buildAllRows: buildAllRows, orderAll: orderAll, buildPool: buildPool, searchPool: searchPool};
})();
