/**
 * 盘中解析 · 左栏「成分股」小 Tab 的题材成分股表，以及点事件、泳道时用的「方向行」（tab_intraday_timeline.js 调用，2026-10-14 起；
 * 11-04 起成分股表在「成分股」小 Tab 里，11-05 这个小 Tab 挪到左栏）。
 *   - 方向行（buildCards）：所选分钟里在动的方向——程序判定的事件（大类启动、题材爆发、小幅异动……）和模型读出的资金动向；
 *     同一方向、同一泳道（大类）、对上同一批开盘啦概念的事件和资金动向并成一行（一行只放一个大类，10-16 用户定），按重要程度排：
 *     重点（大类启动、题材爆发、急拉聚集、强势聚集、大市值拉升、启动跟进、小题材共振、普涨普跌、轮动）> 一般 > 次要（减弱、结束、小幅异动）。
 *     2026-11-06 起页面上不再画这些行（用户定：方向卡片直接删，听语音、看涨速跌速表就够；原来的卡片区与紧凑版一窄列的来历见
 *     「方案-右栏重排-CC.md」第九、十二节）。它只在宿主内部当「选中了哪个方向」用：点事件流里的事件或分时图上的标签（_eventCardId）、
 *     点泳道某一分钟（_laneCard）时找到这一分钟对应的那一行，themeQuery 列左栏成分股（开盘啦一级或二级概念，后端按名字对齐），
 *     stockQuery 是在涨速跌速表里淡底标出的那批异动股，catalystSpec 给成分股旁的题材催化卡。
 *   - 题材成分股（ThemeBoard）：取 /api/intraday_timeline/theme_members——这些概念的成分股在所选分钟的时点行情，
 *     已涨停的按封单排在前面、其余按当日涨幅从高到低，最多 50 只。表格样式同涨速榜（timeline_table_style.js），
 *     列设置是自己那一份（timeline_speed.js 的 columnContext('theme')，11-05 起不和涨速榜共用），没有区间与方向的切换；每次打开、每次点选事件、泳道或概念
 *     （同一组概念也算）都回到封单排序（10-16 用户定），点表头排序只在这一次查看里有效；同一个题材只是换时点（竞价快照回溯、回看或演练换分钟）
     不算新的查看，排序和滚动位置都保留（2026-11-07 用户定），换交易日时看的还是同一个题材也一样。迟到的响应按请求序号丢弃。
 *     这块高度固定（同涨速榜的上限）；换概念取数时不清空，原表格上盖一层半透明的「加载中」，取回来再换，下方不跟着挤（10-14）。
 *     实时（10-15 用户定：盘中解析和整体情绪页一样接实时数据）：当前交易日开盘前（含竞价）和盘中跟随最新时，宿主给 query.live，
 *     接口改读实时快照，表头写「竞价 / 实时 + 快照时刻」；和整体情绪页的概念成分股一样，收到行情推送（QP.stream）就静默重取
 *     （最快 TICK_MS 一次），另有 LIVE_MS 一次的轮询兜底，都只在宿主说本大 Tab 在前台时取，不盖「加载中」，保留滚动与排序。
 *     实时查询换分钟（整包每分钟重画）不算换查询，不重取。切回本大 Tab（宿主调 resume）、浏览器回前台按 S3 规则 2：
 *     距上次成功取数不到 10 秒直接显示、按「上次 + 10 秒」接着轮询，超过或上次失败立即取（公共判断 utils/qp_panel_freshness.js）。
 *     竞价快照回溯（2026-10-19 用户定）：开着顶部「竞价快照回溯」时，点概念（关注概念、所有概念、概念雷达、统一概念、泳道名字）
 *     列出的成分股回到那个竞价时点——宿主给 query.replay（回溯时点，同时作 minute），地址带 snapshot_time，表头写「竞价回溯 HH:MM」；
 *     点事件、点泳道某一分钟仍按那一分钟取。
 *     题材库（S2，2026-10-15；10-17 用户定同名只列一份）：查询带 theme_id 时多一列层级（这只股是不是题材库这个题材的核心 / 一般）。
 *     异动原因（2026-10-26 用户定）：原来的「近期催化」列换成 AI 异动原因（timeline_reasons.js，拉升方向才有；实时跟最新时不截，
 *     其余截到所选分钟）；原因到了就重画，原因小框开着时实时重取与重画都跳过这一轮。
 *     带了开盘啦概念就列开盘啦成分股（题材库和开盘啦同名就是同一个题材，不再给两份切换），只有题材库题材时才列题材库的成员。
 *     三个小 Tab（2026-12-02 用户定：中栏所有概念、关注概念、主线题材点进去是同一张成分股表，这些题材本来就是同一批题材）：
 *     标题行「纯净版 / 开盘啦全量 / 近期活跃股」。纯净版只列主炒在这个方向的股（2026-11-04 P0-纯净版概念与灵敏指标，每天收盘后归类、
 *     开盘前就绪）；开盘啦全量是开盘啦的全部成分股；近期活跃股是中栏主线题材那一条的名单（研判点名的、观察池里那天涨停炸板的、
 *     值得接着盯的，全部列出，名字右边多「昨日角色」列；原叫昨日核心股，这里改名，免得和中栏「主线题材」小 Tab 混）。
 *     查询带 concepts（开盘啦概念）才能选前两个，带 mainline（主线题材编号，宿主按开盘啦概念代码对上主线题材表的那一行）才能选近期活跃股；
 *     选不了的照样占位、置灰，悬停写原因（按钮位置不随题材变）。
 *     选哪个：用户点过就记在本机 itl-member-tab（全站一份，不分入口；不进站点默认配置），这次能选就用它；没点过或这次选不了，
 *     按入口给默认——从主线题材点进来（查询带 defaultTab: 'main'）是近期活跃股，其余入口是开盘啦全量。选不了只是临时回退，记着的不改，
 *     能选了再回到它。纯净版没有成员或当天还没算好时表格里写明原因，不自动换成全量。
 *     ST 概念（ST板块、ST摘帽）例外（2026-11-25 用户定）：成分股照列 ST 股，纯净版不含 ST，接口只给全量并带 st_concept，纯净版置灰、开盘啦全量选中。
 *     小 Tab 后面的问号只讲三个名单各是什么（2026-12-02 用户定，原来「共 N 只」后面那个讲涨停家数、排序的问号去掉）。
 *     标题行（2026-12-02 用户定）：标题后面紧跟日期时刻（同标题的粗字、定宽）、共 N 只，再是催（占固定的位）、小 Tab 与问号，
 *     最后归类排序与列设置连成一组（折行时一起换到下一行，归类排序始终在列设置左边）；WiFi 钉在块的右上角；标题区和表格上方的留白收紧，
 *     选择组保持公共高度（和列设置按钮一样高，不另外压矮）。
 *     归类排序（2026-12-02 用户定，同主线周期「当天个股」表）：列设置左边一组「归类排序方式」，目前只有「昨连板」——按昨天的连板数
 *     从高到低分组，组内默认按封单、点表头只在组内排；默认不选，再点一次取消，选择存本机 itl-member-group，三个小 Tab 共用。
 *     个股卡（2026-11-06）：名字右边「个股卡」列，同涨速榜（timeline_stock_alerts.js 的 withLevels），档位变了重画。
 */
window.IntradayTimelineDirections = (function () {
    'use strict';

    var API_URL = '/api/intraday_timeline/theme_members';
    var STORAGE_KEY = 'intraday-timeline-theme';
    var TAB_KEY = 'itl-member-tab';   // 成分股三个小 Tab 里用户点过哪个（全站一份）；没点过时按入口给默认（见文件头）
    var TABS = {pure: '纯净版', kpl: '开盘啦全量', main: '近期活跃股'};
    var TAB_ORDER = ['pure', 'kpl', 'main'];
    var MAJOR = ['大类启动', '题材爆发', '急拉聚集', '强势聚集', '大市值拉升', '启动跟进', '小题材共振', '普涨普跌', '轮动'];
    var MINOR = ['减弱', '结束', '小幅异动'];
    // 小 Tab 后面问号的说明（2026-12-02 用户定：讲清三个名单各是什么，简单明了）。股多时只列一部分的规则在后端 concept_member_pick
    var TABS_HELP = '<div class="qp-help-intro">中栏所有概念、关注概念、主线题材里点任意一个题材，都在这张表里看它的成分股。</div>'
        + '<div class="qp-help-list">'
        + '<div class="qp-help-item"><span class="qp-help-key">纯净版</span><span class="qp-help-desc">只列主炒这个方向的股；挂着这个概念、平时炒别的方向的不列。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">开盘啦全量</span><span class="qp-help-desc">和开盘啦里这个概念的成分股一样。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">近期活跃股</span><span class="qp-help-desc">主线跟踪里这条题材的成分股，就是最近在这条题材里活跃的股。</span></div>'
        + '</div><div class="qp-help-note">纯净版、开盘啦全量的股多时，只列有封单的和涨幅、偏离靠前的。</div>';
    var GROUP_KEY = 'itl-member-group';    // 归类排序选了什么（存 StockSortStrategies 的分组模式，空串 = 不归类）
    var GROUP_PREV_LB = 'group_prev_lb';   // 昨连板（同 StockSortStrategies.CONCEPT_MODES.PREV_LB）
    var LIVE_MS = 10000;   // 实时成分股表的轮询兜底间隔（同整体情绪页 10 秒）
    var TICK_MS = 4000;    // 行情推送触发的重取，最快多久一次
    var DEFAULT_SORT = {col: 'ts_fd_amount', dir: 'desc'};   // 成分股表每次打开都按封单排
    var REP_LIMIT = 5;
    var LEVELS_EVENT = 'itl:stock-levels';   // 个股卡档位变了（timeline_stock_alerts.js 发），成分股表重画「个股卡」列   // 拉升事件的点名会补上 5 分钟涨幅第一、成交第一（10-14 晚），多出两只

    var Feed = function () { return window.IntradayTimelineFeed; };
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
        });
    }

    function tierOf(type) { return MAJOR.indexOf(type) >= 0 ? 1 : MINOR.indexOf(type) >= 0 ? 3 : 2; }
    function signOf(ev) { return ev.direction ? (ev.direction > 0 ? 1 : -1) : (ev.kind === '普跌' ? -1 : 1); }
    function hasCounts(list) { return (list || []).some(function (c) { return c.n > 0 || c.prev > 0; }); }
    /** 事件自己数的只数：前排统计 > 小幅异动 > 急拉聚集 > 强势聚集 > 小题材共振与暗线的命中只数 > 成员数（大市值拉升记这一板块过线的千亿股）。 */
    function ownCount(ev) {
        var x = ev.extra || {};
        return (x.front && x.front.n) || x.minor_n || x.rush_n || x.cluster_n || x.hit_n || (x.members || []).length || 0;
    }
    function maxN(counts) { return (counts || []).reduce(function (m, c) { return Math.max(m, c.n || 0); }, 0); }
    function codesOf(list) { return (list || []).map(function (c) { return c.code; }); }
    /** 事件和资金动向是不是同一个泳道；有一边没定泳道（轮动、对不上概念的方向）时不挡。 */
    function sameLane(ev, d) { return !ev.lane || !d.lane || ev.lane === d.lane; }

    /**
     * 事件这一行的家数：题材爆发本来就按开盘啦概念的家数判定，列各概念「上一分钟 → 这一分钟」；其余事件按它自己数的只数
     * （小幅异动、强势聚集、大类事件数的是概念库主炒，和开盘啦概念的家数对不上，硬列会出现「锂电池 3→0」配「小幅拉升」）。
     */
    function eventCard(ev, data) {
        var own = ev.event_type === '题材爆发' ? 0 : ownCount(ev);
        var counts = !own && hasCounts(ev.counts) ? ev.counts : [];
        return {id: 'ev:' + Feed().eventKey(ev), tier: tierOf(ev.event_type), sign: signOf(ev), event: ev, direction: null,
                title: Feed().headline(ev, data._episodes), tone: Feed().tone(ev), color: Feed().color(ev),
                tag: ev.event_type, counts: counts, own: counts.length ? 0 : (own || ownCount(ev)),
                reps: (ev.stocks || []).filter(function (x) { return x && x.code; }).slice(0, REP_LIMIT),
                concepts: (ev.concepts || []).slice(), basis: ''};
    }

    function directionCard(d, index) {
        var sign = d.action === '拉升' ? 1 : -1;
        return {id: 'dir:' + index, tier: 2, sign: sign, event: null, direction: d, dirIndex: index,
                title: d.name + ' ' + (d.action || ''), tone: sign > 0 ? 'up' : 'down', color: '',
                tag: '资金动向', counts: d.counts || [], own: 0, reps: (d.reps || []).slice(0, REP_LIMIT),
                concepts: (d.concepts || []).slice(), basis: d.basis || ''};
    }

    /** 资金动向并进同方向、概念有交集的事件那一行：补上依据、代表股、概念，事件没有家数时用资金动向的。 */
    function absorb(card, d, index) {
        var have = codesOf(card.concepts);
        card.direction = d;
        card.dirIndex = index;
        card.tag += ' · 资金动向';
        card.basis = d.basis || '';
        (d.concepts || []).forEach(function (c) { if (have.indexOf(c.code) < 0) card.concepts.push(c); });
        if (!card.counts.length && !card.own && hasCounts(d.counts)) card.counts = d.counts;
        var names = card.reps.map(function (x) { return x.name; });
        (d.reps || []).forEach(function (x) {
            if (card.reps.length < REP_LIMIT && names.indexOf(x.name) < 0) card.reps.push(x);
        });
    }

    /** 所选分钟的全部方向行，已按重要程度排好。 */
    function buildCards(data, minutePoint) {
        if (!data || !minutePoint) return [];
        var L = window.IntradayTimelineLaunch;      // 突发新题材两种卡与启动观察只在事件流里（2026-12-01）
        var cards = (data.events || []).filter(function (ev) { return ev.minute_point === minutePoint && !(L && L.owns(ev)); })
            .map(function (ev) { return eventCard(ev, data); });
        var minute = Feed().minuteRow(data, minutePoint);
        ((minute && minute.directions) || []).forEach(function (d, i) {
            var sign = d.action === '拉升' ? 1 : -1;
            var codes = codesOf(d.concepts);
            var host = cards.filter(function (c) {
                return c.event && !c.direction && c.sign === sign && sameLane(c.event, d)
                    && codesOf(c.concepts).some(function (x) { return codes.indexOf(x) >= 0; });
            })[0];
            if (host) absorb(host, d, i); else cards.push(directionCard(d, i));
        });
        return cards.map(function (c, i) { c.order = i; return c; }).sort(function (a, b) {
            return (a.tier - b.tier) || ((Math.max(maxN(b.counts), b.own)) - Math.max(maxN(a.counts), a.own)) || (a.order - b.order);
        });
    }

    /**
     * 这一行对应的题材（「催化」列和成分股表左边的催化框用，见 timeline_catalysts.js）：事件点名的题材（小题材共振、启动跟进
     * 带题材库编号）、资金动向的方向名、对上的开盘啦概念，按名字找题材库里的同名题材。
     */
    function catalystSpec(card) {
        var ev = card.event;
        var names = [];
        var add = function (name) { if (name && names.indexOf(name) < 0) names.push(name); };
        if (ev) (ev.lane_themes || ev.themes || []).forEach(add);   // 只取本泳道的题材（后端按大类筛过）
        if (card.direction) add(card.direction.name);
        (card.concepts || []).forEach(function (c) { add(c.name); });
        var themeId = ev && (ev.extra || {}).theme_id;
        return {title: names[0] || card.title, names: names, ids: themeId ? [themeId] : []};
    }

    /** 选中一行时左栏成分股表的查询：这一分钟、这一行对上的概念；小题材共振带上题材库这个题材（有同名开盘啦概念时列开盘啦、
     *  层级标题材库，没有时列题材库成员）；一个都没对上返回 null。 */
    function themeQuery(card, minutePoint) {
        var ev = card.event;
        var themeId = ev && (ev.event_type === '小题材共振' || ev.event_type === '启动跟进') && (ev.extra || {}).theme_id;
        if (themeId) {
            var name = (ev.themes || [])[0] || card.title;
            var same = (card.concepts || []).filter(function (c) { return c.name === name; });
            return {minute: minutePoint, direction: card.sign, concepts: codesOf(same), theme_id: themeId, title: name};
        }
        if (!card.concepts.length) return null;
        return {minute: minutePoint, direction: card.sign, concepts: codesOf(card.concepts),
                title: card.concepts.map(function (c) { return c.name; }).join('、')};
    }

    /** 选中一行时要在涨速跌速表里淡底标出的异动股查询：有事件按事件本身，只有资金动向按它的题材。 */
    function stockQuery(card, data, minutePoint) {
        if (card.event) return Feed().stockQuery(card.event, data);
        var d = card.direction;
        var codes = (d.hit_codes || []).length ? d.hit_codes : (d.codes || []);
        return codes.length ? {minute: minutePoint, direction: card.sign, concepts: codes, include: [], title: card.title, note: '资金动向'} : null;
    }

    /** 今/昨概念格的悬停说明（三张表共用）。 */
    function conceptTitle(name) { return '点击在上方列出「' + name + '」的成分股'; }

    /**
     * 宿主点中的东西（conceptPick）→ 成分股表列哪几个开盘啦概念：主线题材列它的同名概念（没有为空）；
     * 统一概念有开盘啦概念列它、没有为空（列题材库成员）；其余是点中的那个或那几个。
     */
    function pickCodes(pick) {
        if (!pick) return [];
        if (pick.fromMain) return (pick.codes || []).slice();
        return pick.codes || (pick.themeId ? (pick.kpl ? [pick.kpl] : []) : [pick.code]);
    }

    /** 只列一个开盘啦概念、它又是中栏主线题材表（rows）某一条的同名概念时，返回这条主线题材的编号；否则 null。 */
    function mainlineOf(rows, codes) {
        if (!rows || !codes || codes.length !== 1) return null;
        var code = String(codes[0]);
        var hit = rows.filter(function (r) { return r.kpl && String(r.kpl.code) === code; })[0];
        return hit ? hit.id : null;
    }

    /** 中栏主线题材的一行 → 宿主的选择（同点这一行；code 同 timeline_mainline_themes.js 的 pickCode，中栏据此高亮）。 */
    function mainPick(row) {
        return {code: 'ml:' + row.id, name: row.label, title: row.label, fromMain: true, mainline: row.id,
                codes: row.kpl && row.kpl.code ? [String(row.kpl.code)] : []};
    }

    /**
     * 用户点的那条主线题材（want）在这份主线题材表（rows，换了交易日的那天）里该列什么（2026-11-06 用户定：连续几天看同一条题材）：
     * 有就列它；没有时它有同名开盘啦概念就接着列这个概念（近期活跃股置灰），没有就临时列当天第一条。
     * 和现在列的（cur）一样、或表是空的返回 null。
     */
    function fitMainPick(cur, want, rows) {
        var hit = rows.filter(function (r) { return r.id === want.mainline; })[0];
        var next = hit ? mainPick(hit)
            : (want.codes || []).length ? Object.assign({}, want, {mainline: null})
            : rows[0] ? mainPick(rows[0]) : null;
        if (!next || (next.mainline === cur.mainline && String(next.codes) === String(cur.codes || []))) return null;
        return next;
    }

    /** 归类排序：选了「昨连板」返回它的分组模式，没选返回空串。 */
    function groupMode() {
        try { return window.localStorage.getItem(GROUP_KEY) === GROUP_PREV_LB ? GROUP_PREV_LB : ''; } catch (e) { return ''; }
    }

    /** 列设置左边的「归类排序方式」（公共单选组，同主线周期当天个股表）：目前只有「昨连板」，选中的再点一次取消。 */
    function groupSortHtml() {
        var SC = window.SelectionControls;
        if (!SC || typeof SC.buildGroup !== 'function') return '';
        return SC.buildGroup({
            kind: 'single', label: '归类排序方式', dataAttribute: 'data-itl-member-group',
            items: [{label: '昨连板', value: GROUP_PREV_LB, selected: groupMode() === GROUP_PREV_LB,
                     title: '按昨天的连板数从高到低分组；组内默认按封单，点表头只在组内排。再点一次取消'}],
        });
    }

    /** 用户在成分股小 Tab 里点过哪个（pure / kpl / main）；没点过返回 null。 */
    function savedTab() {
        try {
            var v = window.localStorage.getItem(TAB_KEY);
            return TABS[v] ? v : null;
        } catch (e) { return null; }
    }

    function saveTab(tab) {
        try { window.localStorage.setItem(TAB_KEY, tab); } catch (e) { /* 存不了只影响刷新后 */ }
    }

    /** 三个小 Tab 这次能不能选：纯净版、开盘啦全量要有开盘啦概念，近期活跃股要对得上中栏主线题材的一条。 */
    function tabsOf(q) {
        var kpl = (q.concepts || []).length > 0;
        return {pure: kpl, kpl: kpl, main: !!q.mainline};
    }

    /**
     * 这次列哪一份：用户点过且这次能选就用它；否则按入口（从主线题材点进来 defaultTab 为 main，其余开盘啦全量），
     * 入口默认选不了时退到开盘啦全量、再退到近期活跃股；三个都选不了（只有题材库的题材）列题材库成员（lib）。
     */
    function viewOf(q) {
        var ok = tabsOf(q);
        var saved = savedTab();
        if (saved && ok[saved]) return saved;
        var order = [q.defaultTab === 'main' ? 'main' : 'kpl', 'kpl', 'main'];
        return order.filter(function (t) { return ok[t]; })[0] || 'lib';
    }

    /** 标题行上选中的是哪个：ST 概念要纯净版时接口给的是全量，显示成开盘啦全量。 */
    function shownTab(q, payload) {
        var view = viewOf(q);
        return view === 'pure' && payload && payload.st_concept ? 'kpl' : view;
    }

    /** 选不了的小 Tab 悬停写原因。 */
    function offReason(tab, q, st) {
        var name = '「' + (q.title || '') + '」';
        if (tab === 'main') {
            return (q.concepts || []).length > 1 ? '这次列的是几个概念合在一起，对不上中栏主线题材的某一条'
                : name + '不在中栏主线题材表里，没有近期活跃股';
        }
        return tab === 'pure' && st ? 'ST 概念的纯净版不含 ST 股，这里只有开盘啦全量' : name + '在开盘啦里没有同名概念';
    }

    function buildUrl(tradeDate, q) {
        // 实时不带分钟：行情本来就是此刻的，地址不随整包换分钟而变，重取时 ETag 才用得上（版本没变服务端回 304）
        // 近期活跃股只带主线题材编号；纯净版、开盘啦全量带开盘啦概念（带了题材库题材时用来填层级列）；只有题材库题材时列它的成员
        var view = viewOf(q);
        var which = view === 'main' ? {mainline: q.mainline}
            : Object.assign(view === 'lib' ? {} : {concepts: q.concepts.join(',')}, q.theme_id ? {theme_id: q.theme_id} : {});
        var params = new URLSearchParams(Object.assign(q.live ? {trade_date: tradeDate, direction: String(q.direction)}
            : {trade_date: tradeDate, minute: q.minute, direction: String(q.direction)}, which));
        if (q.drill) {   // 演练：行情、偏离和其余展示列都取那一分钟现拼的帧，收盘快照不参与
            params.set('drill', '1');
            params.set('replay_minute', q.minute);
        }
        if (q.live) params.set('live', '1');
        if (view === 'pure') params.set('members', 'pure');
        if (q.replay) params.set('snapshot_time', q.replay);   // 竞价快照回溯：后端按这个时点绑回放，minute 即回溯时点
        return API_URL + '?' + params.toString();
    }

    /**
     * 表头标题后面的「纯净版 / 开盘啦全量 / 近期活跃股」：三个都占位，选不了的置灰（ST 概念接口只给全量，纯净版置灰、开盘啦全量选中）；
     * 只有题材库题材时写「（题材库）」。
     */
    function viewHtml(q, payload) {
        if (viewOf(q) === 'lib') return '<span class="itl-theme__src">（题材库）</span>';
        var st = !!(payload && payload.st_concept);
        var ok = tabsOf(q);
        if (st) ok.pure = false;
        var cur = shownTab(q, payload);
        // 名单切换钮（同一张表换成员名单，不是切面板）：按钮组 + aria-pressed，外观用公共卡片 Tab
        return '<span class="qp-card-tabs itl-theme__mode" role="group" aria-label="成分股名单">'
            + TAB_ORDER.map(function (t) {
                var on = t === cur;
                return '<button type="button" class="qp-card-tab' + (on ? ' on' : '') + '" aria-pressed="' + (on ? 'true' : 'false') + '"'
                    + (ok[t] ? '' : ' disabled title="' + esc(offReason(t, q, st)) + '"')
                    + ' data-itl-theme-members="' + t + '">' + TABS[t] + '</button>';
            }).join('') + '</span>'
            + '<button type="button" class="qp-help-toggle" data-qp-help="itl-member-tabs" aria-label="查看三个名单的说明">?</button>';
    }

    /** 成分股表「看的是哪个题材」：不含时点（分钟、回溯时点、实时）与交易日。 */
    function viewIdentity(q) {
        return JSON.stringify([q.concepts || [], q.theme_id || '', q.mainline || '', q.direction]);
    }

    class ThemeBoard {
        /**
         * opts.isActive：宿主大 Tab 是否在前台（竞价阶段定时重取用）；opts.catalyst：返回成分股表左边的催化框
         * （timeline_catalysts.js 的 Dock），标题后面的「催」按钮由它出、点了由它开合。
         */
        constructor(host, opts) {
            this.host = host;
            this.isActive = (opts && opts.isActive) || function () { return true; };
            this.catalyst = (opts && opts.catalyst) || function () { return null; };
            this.seq = 0;
            this.key = null;
            this.query = null;
            this.payload = null;
            this.renderer = null;
            this.debug = {};
            this.colWidths = {};   // 这个视图里每列出现过的最大宽度（按字段名）：同一视图定时重画时只增不减，列宽不来回跳（11-05 用户定）
            this._widthKey = null; // 列宽记录属于哪个视图（_viewKey）；换了视图清掉重记，免得被别的概念的长内容撑松（11-05 修正）
            this.fresh = window.QPPanelFreshness.create({periodMs: LIVE_MS, marketHours: 'cn', identity: () => this.key || ''});
            this.host.innerHTML = '<div class="itl-speed__head"></div><div class="itl-speed__table"></div>';
            var speed = window.IntradayTimelineSpeed;
            this.host.addEventListener('click', (event) => {
                if (event.target.closest('[data-itl-colset]') && speed && speed.togglePanel) speed.togglePanel(this.host);
                var dock = event.target.closest('[data-itl-theme-cat]') ? this.catalyst() : null;
                if (dock) dock.toggle();
                var group = event.target.closest('[data-itl-member-group]');
                if (group && this.query) {
                    var mode = group.getAttribute('data-itl-member-group');
                    try { window.localStorage.setItem(GROUP_KEY, groupMode() === mode ? '' : mode); } catch (e) { /* 存不了只影响刷新后 */ }
                    if (this.payload) this._paintTable(true);   // 不重取：手上这份按新的归类重画，排序与滚动保留
                    else this._paintHead(this._state);
                    return;
                }
                var tab = event.target.closest('[data-itl-theme-members]');
                if (tab && this.query && !tab.disabled) {
                    var next = tab.getAttribute('data-itl-theme-members');
                    // 点的就是正在显示的那个（包括选不了用户记着的、临时回退出来的那个）：不算换，不重取，也不改记着的选择
                    if (!TABS[next] || next === shownTab(this.query, this.payload)) return;
                    saveTab(next);
                    this.key = null;   // 换了名单地址就变了：重取（表头点过的排序在这次查看里保留）
                    this.open(this.tradeDate, this.query);
                }
            });
            // 催化数据到了、催化框开合或换了题材：只重画表头（按钮的有无、条数与开合状态），WiFi 图标重新绑上这次的调试信息
            this._onCatalyst = () => {
                if (!this.host.isConnected || !this.query) return;
                this._paintHead(this._state);
                if (this._debugOpts && window.DebugPopover && window.DebugPopover.attach) window.DebugPopover.attach(this.host, this._debugOpts);
            };
            var Cat = window.IntradayTimelineCatalysts;
            if (Cat) {
                window.document.addEventListener(Cat.EVENT, this._onCatalyst);
                window.document.addEventListener(Cat.DOCK_EVENT, this._onCatalyst);
            }
            // 列设置是成分股自己那一份（11-05 复盘 13.6：不和涨速榜共用）：改了显隐就跟着显隐，拖了列序整表重画
            this._onColumns = (event) => {
                if (!this.host.isConnected || !this.query || !speed || !speed.onColumns) return;
                speed.onColumns('theme', event, () => this._paintTable(true), this.host.querySelector('.itl-speed__table'));
            };
            if (speed && speed.COLUMNS_EVENT) window.document.addEventListener(speed.COLUMNS_EVENT, this._onColumns);
            this._onReasons = (event) => {
                var R = window.IntradayTimelineReasons;
                var day = (this.payload && this.payload.trade_date) || this.tradeDate;
                if (!this.host.isConnected || !this.query || !this.payload || (event.detail && event.detail.tradeDate !== day)) return;
                if (R && R.popOpen(this.host)) return;
                this._paintTable(true);
            };
            if (window.IntradayTimelineReasons) window.document.addEventListener(window.IntradayTimelineReasons.EVENT, this._onReasons);
            // 个股卡档位变了（11-06「个股卡」列）：同异动原因，保留排序与滚动重画
            this._onLevels = () => {
                var R = window.IntradayTimelineReasons;
                if (!this.host.isConnected || !this.query || !this.payload || (R && R.popOpen(this.host))) return;
                this._paintTable(true);
            };
            window.document.addEventListener(LEVELS_EVENT, this._onLevels);
        }

        isOpen() { return !!this.query; }

        /**
         * 同一分钟同一个方向重复打开（如轮询重绘）不重取；实时查询不看分钟（行情本来就是此刻的）。
         * opts.fresh：用户刚点选了卡片或概念——同一组概念不重取，但排序回到封单（10-16 用户定）。
         */
        open(tradeDate, query, opts) {
            var key = JSON.stringify([tradeDate, query.live ? Object.assign({}, query, {minute: null}) : query, viewOf(query)]);
            if (key === this.key) {
                this.query = query;
                if (opts && opts.fresh && this.payload) this._paintTable(false);
                return;
            }
            // 用户点选或换了题材才算新的查看；在途期间又换时点也不丢这个标记（表还没画，上一个题材的排序不能带过来）
            if ((opts && opts.fresh) || !this.query || viewIdentity(this.query) !== viewIdentity(query)) this.newView = true;
            this.key = key;
            this.query = query;
            this.tradeDate = tradeDate;
            this.payload = null;
            this._paintHead('加载中…');
            this._setLoading(true);
            this.host.setAttribute('data-anchored-minute', String(query.minute || '').slice(0, 5));
            this._load(tradeDate, query);
            this._syncTimer();
        }

        /** 实时查询：订阅行情推送并开轮询兜底（按「上次取数 + 10 秒」对齐）；换成按分钟的查询或关闭时都停掉。 */
        _syncTimer() {
            var want = !!(this.query && this.query.live);
            if (want && !this.fresh.armed) {
                this.fresh.arm(() => this._liveReload(LIVE_MS));
                var stream = window.QP && window.QP.stream;
                this._off = stream && typeof stream.subscribe === 'function'
                    ? stream.subscribe({scope: 'IntradayTimeline', onTick: () => this._liveReload(TICK_MS)}) : null;
            } else if (!want && this.fresh.armed) {
                this.fresh.disarm();
                if (this._off) this._off();
                this._off = null;
            }
        }

        /** 宿主大 Tab 切回前台时调：实时查询距上次成功取数超过门槛（或上次失败）立即重取，否则等对齐的下一轮。 */
        resume() {
            if (this.query && this.query.live && !this.fresh.isFresh()) this._liveReload(0);
        }

        _liveReload(minGap) {
            if (!this.query || !this.query.live || this._busy || !this.isActive()) return;
            if (window.IntradayTimelineReasons && window.IntradayTimelineReasons.popOpen(this.host)) return;   // 原因小框开着：等下一次
            if (Date.now() - (this.loadedAt || 0) < minGap - 500) return;
            this._load(this.tradeDate, this.query);
        }

        /**
         * 加载中：盖在表格区上（从表头下沿到底），旧表格留在下面不清空，版面不动。
         * 右栏常比窗口宽（表格列多、整页横向滚动），圆环放在这块此刻露在窗口里那一段的正中，而不是整块的正中。
         */
        _setLoading(on) {
            var old = this.host.querySelector('.itl-loading');
            if (!on) { if (old) old.remove(); return; }
            var head = this.host.querySelector('.itl-speed__head');
            var el = old || window.document.createElement('div');
            el.className = 'itl-loading';
            el.setAttribute('role', 'status');
            el.innerHTML = '<span class="itl-loading__box"><span class="itl-loading__ring" aria-hidden="true"></span>'
                + '<span class="itl-loading__text">加载中</span></span>';
            el.style.top = (head ? head.offsetHeight : 0) + 'px';
            if (!old) this.host.appendChild(el);
            var rect = this.host.getBoundingClientRect();
            var shownLeft = Math.max(rect.left, 0);
            var shownRight = Math.min(rect.right, window.innerWidth || rect.right);
            var box = el.querySelector('.itl-loading__box');
            var mid = shownRight > shownLeft ? (shownLeft + shownRight) / 2 - rect.left : rect.width / 2;
            box.style.marginLeft = Math.max(0, Math.round(mid - box.offsetWidth / 2)) + 'px';
        }

        /** 还没选概念时（左栏切到「成分股」但没点过概念、卡片或泳道）在表格区写一行提示；已经列着成分股时不动。 */
        showIdle(message) {
            if (this.query) return;
            this.host.querySelector('.itl-speed__head').innerHTML = '<span class="itl-speed__title">成分股</span>';
            this.host.querySelector('.itl-speed__table').innerHTML = '<div class="itl-empty">' + esc(message) + '</div>';
        }

        close() {
            this.seq += 1;
            this.key = null;
            this.query = null;
            this.payload = null;
            this._debugOpts = null;
            this._syncTimer();
            this._setLoading(false);
            this._destroyRenderer();
            this.host.querySelector('.itl-speed__head').innerHTML = '';
            this.host.querySelector('.itl-speed__table').innerHTML = '';
        }

        destroy() {
            this.close();
            var speed = window.IntradayTimelineSpeed;
            if (speed && speed.COLUMNS_EVENT) window.document.removeEventListener(speed.COLUMNS_EVENT, this._onColumns);
            var Cat = window.IntradayTimelineCatalysts;
            if (Cat) {
                window.document.removeEventListener(Cat.EVENT, this._onCatalyst);
                window.document.removeEventListener(Cat.DOCK_EVENT, this._onCatalyst);
            }
            if (window.IntradayTimelineReasons) window.document.removeEventListener(window.IntradayTimelineReasons.EVENT, this._onReasons);
            window.document.removeEventListener(LEVELS_EVENT, this._onLevels);
        }

        _destroyRenderer() {
            if (this.renderer && this.renderer.destroy) this.renderer.destroy();
            this.renderer = null;
        }

        async _load(tradeDate, query) {
            var seq = ++this.seq;
            var url = buildUrl(tradeDate, query);
            var started = performance.now();
            var payload;
            this._busy = true;
            this.loadedAt = Date.now();
            var token = this.fresh.begin();
            var reuse = !!(this.payload && this.debug && this.debug.url === url);   // 手上正是这个地址上次的响应才带 ETag
            try {
                payload = await window.QP.fetchJson(url, {metrics: true, etag: reuse});
            } catch (error) {
                this.fresh.done(token, false);
                this._busy = false;
                if (seq === this.seq) {
                    this._setLoading(false);
                    this._paintHead('取题材成分股失败：' + (error && error.message || error));
                }
                return;
            }
            this._busy = false;
            this.fresh.done(token, true);
            if (seq !== this.seq) return;
            if (window.QP.NOT_MODIFIED && payload === window.QP.NOT_MODIFIED) { this._setLoading(false); return; }   // 304：没变
            var reload = !!this.payload || !this.newView;   // 实时静默重取、同一题材换时点：保留排序与滚动位置
            this.payload = payload || {cols: [], rows: []};
            this.debug = {apiMs: this.payload._api_ms != null ? this.payload._api_ms : Math.round(performance.now() - started),
                          payloadKb: this.payload._payload_kb, url: url};
            this._paintTable(reload);
        }

        /**
         * 标题行日期时刻后面的「共 N 只」（12-02 用户定：挨着标题和日期，和成分股最相关）；三个名单的说明在小 Tab 后面的问号里。
         * 它后面就是催和小 Tab，所以只写短字、占定宽：加载中写「加载中…」，失败写「加载失败」、原文放悬停说明；
         * 没有成分股的原因（纯净版没算好等）表格里已经写了，这里照常写只数，长句不进这一行，免得把后面的小 Tab 挤走。
         */
        _metaHtml(stateText) {
            var p = this.payload;
            if (stateText === '加载中…' || (!stateText && !p)) return '<span class="itl-stocks__meta">加载中…</span>';
            if (stateText) return '<span class="itl-stocks__meta" title="' + esc(stateText) + '">加载失败</span>';
            return '<span class="itl-stocks__meta"><span class="itl-theme__count">共 ' + esc(p.member_count || 0) + ' 只</span></span>';
        }

        /**
         * 视图身份：交易日、概念（或题材库题材）、方向、纯净版 / 开盘啦全量、跟随最新还是停在某分钟、竞价回溯。
         * 同一视图里只是定时重取或分钟往前走，列宽保持；任一项变了算新视图。
         */
        _viewKey() {
            var q = this.query || {};
            return JSON.stringify([this.tradeDate, q.concepts || [], q.theme_id || '', q.mainline || '', q.title || '', q.direction,
                                   viewOf(q), !!q.live, q.replay || '']);
        }

        /**
         * 列宽只增不减，但只在同一个视图里（11-05 修正：原来整个页面都不清，换过几个概念后每列都被历史上最长的内容撑宽，表越用越松）：
         * 换了视图先清掉记录，按这一次的内容重新量；同一视图量这一次每个表头的宽度，和记下的最大值比，表头写 min-width。
         * 藏起来的列不量（宽 0）。量到的就是内容本身的宽度：表格按内容最紧凑、不铺满区域（2026-11-26 起，UI-LAYOUT-004），
         * 原先铺满区域时要在量之前临时去掉铺满（11-13），否则某一轮表偏窄就把撑宽的部分记成每列的下限，表一直松。
         */
        _holdWidths(host) {
            var ths = host.querySelectorAll('thead tr:first-child th[data-col]');
            var key = this._viewKey();
            if (key !== this._widthKey) {
                this._widthKey = key;
                this.colWidths = {};
            }
            var widths = this.colWidths;
            ths.forEach(function (th) {
                var col = th.getAttribute('data-col');
                var w = th.offsetWidth;
                if (col && w > (widths[col] || 0)) widths[col] = w;
            });
            ths.forEach(function (th) {
                var w = widths[th.getAttribute('data-col')];
                if (w) th.style.minWidth = w + 'px';
            });
        }

        _paintHead(stateText) {
            var head = this.host.querySelector('.itl-speed__head');
            var q = this.query;
            if (!head || !q) return;
            this._state = stateText || '';
            var dock = this.catalyst();
            var speed = window.IntradayTimelineSpeed;
            var day = String((this.payload && this.payload.trade_date) || this.tradeDate || '').slice(5, 10);
            var snap = this.payload && this.payload.snapshot_time;
            // 盘中跟随最新写「实时」，快照时刻放在悬停说明里；竞价阶段写「竞价」加快照时刻（每秒在变）；停在某一分钟写那一分钟
            var at = q.replay ? '竞价回溯 ' + String(q.replay).slice(0, 5)
                : q.live ? (q.preopen ? '竞价' + (snap ? ' ' + snap : '') : '实时') : String(q.minute || '').slice(0, 5);
            // 一行（2026-11-05 用户定：列设置别单独一行，放回标题这一行省空间；13.17 曾改成两行）：标题，紧跟日期时刻（12-02 用户定：
            // 和标题同样的粗字）与共 N 只，催，三个小 Tab 与问号，接着归类排序、列设置与列展示快捷开关（三者包成一组，折行时一起走，
            // 归类排序不会被单独留在上一行）。日期时刻、共 N 只、催各占定宽的位：实时与点选分钟来回切、只数变了、催化条数变了、
            // 换题材后催化晚到或没有催化时，后面的小 Tab 都不挪（UI 契约：可点的控件不许被挤位）。
            // 放不下时整行折行，不用横向滚动：13.11 给标题区加过横向滚动，它在定高的成分股块里成了可以被压到 0 高的滚动容器，按钮被挤扁（13.18）。
            // WiFi 不进这一行，钉在块的右上角（12-02 用户定：同全站表格放右上角，折行时也在第一行）
            var wifi = window.DebugPopover ? window.DebugPopover.iconHtml({}) : '';
            var keepHelp = head.querySelector('[data-qp-help="itl-member-tabs"]');
            head.innerHTML = '<div class="itl-theme__row">'
                + '<span class="itl-speed__title">' + esc(q.title) + ' 成分股</span>'
                + '<span class="itl-speed__state itl-theme__when"' + (q.live && !q.preopen && snap ? ' title="快照 ' + esc(snap) + '"' : '') + '>'
                + esc((day ? day + ' ' : '') + at) + '</span>'
                + this._metaHtml(stateText)
                + (dock ? '<span class="itl-theme__catslot">' + dock.buttonHtml() + '</span>' : '')
                + viewHtml(q, this.payload)
                + '<span class="itl-theme__tools">' + groupSortHtml()
                + (speed && speed.columnsHtml ? speed.columnsHtml('theme') : '') + '</span></div>'
                + (wifi ? '<span class="itl-theme__wifi">' + wifi + '</span>' : '');
            // 盘中每次取到新数据都重画这一行：问号沿用原来那个按钮，开着的说明不被刷新关掉（浮层发现按钮离开页面就收起，12-02 修）
            var help = head.querySelector('[data-qp-help="itl-member-tabs"]');
            if (keepHelp && help) help.replaceWith(keepHelp);
            if (speed && speed.bindColumns) speed.bindColumns(head, 'theme');
            if (window.HelpPopover && window.HelpPopover.bind) window.HelpPopover.bind(head, {htmlByKey: {'itl-member-tabs': TABS_HELP}});
        }

        /** 归类排序选了「昨连板」时返回分好组的新数组（不改入参）：昨连板数从高到低，组内按当前表头排序、没排序时按封单分层；没选返回 null。 */
        _groupRows(data, sort) {
            var S = window.StockSortStrategies;
            var mode = groupMode();
            if (!mode || !S || typeof S.sortConceptGroups !== 'function' || !this.renderer) return null;
            var renderer = this.renderer;
            return S.sortConceptGroups(renderer.prepareRows(data.rows || [], data.cols || []),
                {conceptMode: mode, withinGroupSortFn: sort ? function (rs) { return renderer.sortRows(rs, sort); } : null});
        }

        _paintTable(reload) {
            var payload = this.payload;
            var q = this.query;
            this._paintHead();
            this._setLoading(false);
            var host = this.host.querySelector('.itl-speed__table');
            var style = window.IntradayTimelineTableStyle && window.IntradayTimelineTableStyle.build(
                {interval_pct_chg: q.direction > 0 ? '涨' : '跌'}, STORAGE_KEY,
                {tradeDate: payload.trade_date || this.tradeDate, minute: q.minute});
            if (!style || typeof StockTableRenderer === 'undefined') {
                host.innerHTML = '<div class="itl-empty">表格组件未就绪</div>';
                return;
            }
            var started = performance.now();
            var rows = payload.rows || [];
            var data = {cols: payload.cols || [], rows: rows, row_count: rows.length, trade_date: payload.trade_date};
            // 统一概念不在盘中盯盘的三张表里显示（2026-10-25 用户定，方案 5.1）；拉升方向补上异动原因（10-26）
            var R = window.IntradayTimelineReasons;
            var day = payload.trade_date || this.tradeDate;
            if (R && q.direction > 0 && day) {
                var liveNow = !!(q.live && !q.replay);
                R.ensure(day, liveNow);
                data = R.withColumn(data, {tradeDate: day, minute: liveNow ? '' : q.minute});
                rows = data.rows;
            }
            var SA = window.IntradayTimelineStockAlerts;   // 「个股卡」列（11-06）
            if (SA && SA.withLevels) {
                data = SA.withLevels(data);
                rows = data.rows;
            }
            var sort = reload && this.renderer ? this.renderer.getSort() : null;
            this.newView = false;
            var scrollTop = host.scrollTop;
            this._destroyRenderer();
            this.renderer = new StockTableRenderer(style);
            // 每次打开都按封单排（10-16 用户定：有封单的按封单、其余按今收，同接口给的顺序，表头标出排序列）；
            // 实时静默重取时沿用这次查看里点过的排序
            if (this.renderer.setSort) this.renderer.setSort(sort || DEFAULT_SORT);
            else this.renderer.clearSort();
            var speed = window.IntradayTimelineSpeed;
            var paint = () => {
                var sort = this.renderer.getSort();
                var grouped = this._groupRows(data, sort);
                host.innerHTML = this.renderer.buildHtml(grouped ? Object.assign({}, data, {rows: grouped}) : data, sort,
                    {emptyMessage: payload.empty_reason || '这些题材这一分钟没有成分股行情',
                     columnOrder: speed && speed.columnOrder ? speed.columnOrder('theme', data.cols) : null,
                     prependCols: speed && speed.rowNumberCols ? speed.rowNumberCols() : [], rowsAlreadySorted: !!grouped});
                if (speed && speed.applyColumns) speed.applyColumns(host, 'theme');
                this._holdWidths(host);
                if (R) R.bind(host);
                if (window.TableUtils && TableUtils.markPrevConceptCells) TableUtils.markPrevConceptCells(host, rows, null, (window.IntradayTimelineDirections || {}).conceptTitle);
                if (host.querySelector('[data-bid-catalyst-code]') && window.BiddingV2Panel
                        && typeof BiddingV2Panel.bindCatalystEvents === 'function') {
                    BiddingV2Panel.bindCatalystEvents(host, rows, payload.trade_date, null,
                                                      {source: 'recent', replayPoint: q.minute});
                }
            };
            paint();
            host.scrollTop = reload ? scrollTop : 0;   // 换了概念从头看（加载期间旧表格没清空，滚动位置还在）
            this.renderer.bindSortEvents(host, paint);
            this._debugOpts = {
                api_ms: this.debug.apiMs, payload_kb: this.debug.payloadKb, render_ms: performance.now() - started,
                chart_meta: payload._meta, url: this.debug.url, refresh_source: q.source || '点事件或泳道',
            };
            if (window.DebugPopover && window.DebugPopover.attach) window.DebugPopover.attach(this.host, this._debugOpts);
        }
    }

    return {buildCards: buildCards, themeQuery: themeQuery, stockQuery: stockQuery,
            catalystSpec: catalystSpec, buildUrl: buildUrl, viewOf: viewOf, tabsOf: tabsOf, savedTab: savedTab, conceptTitle: conceptTitle,
            pickCodes: pickCodes, mainlineOf: mainlineOf, mainPick: mainPick, fitMainPick: fitMainPick,
            ThemeBoard: ThemeBoard, TAB_KEY: TAB_KEY, GROUP_KEY: GROUP_KEY};
})();
