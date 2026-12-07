/**
 * 盘中盯盘 · 涨速跌速榜的「拉升概念 / 打压概念」（2026-11-06 用户定，方案「docs/盯盘与竞价自进化/盘中盯盘/方案-拉升概念-CC.md」）：
 * 一只股一个开盘啦一级概念名，表里按它归组排序，代替昨概念；分组只按一级，二级看「异动原因」列。
 *
 * 规则在后台（L3 intraday_market_read/pull_concept.py），这里只查表，别在这里加规则：
 *   - 开盘前底稿：/api/intraday_timeline/pull_concepts（一天一份：近 20 个交易日最新炒作卡的一级，没有用纯净版方向）；
 *   - 盘中改写：播报点到的股（题材类卡与快讯认全部成员、大类卡只认点名股）由后台算成变化表，随整包下发
 *     data.pull.up / data.pull.down（代码 → [[时刻, 一级, 卡片类型, 卡片题材], ...]），演练的整包已截到游标；
 *   - 榜内归并（2026-11-11 用户定，只在拉升那张表里）：榜上这只股的候选方向已经成组就归过去，不等播报点名。它在变化表里是
 *     卡片类型「榜内归并」、卡片题材那一格写榜上只数的一行，查表照旧，只有悬停说明写法不同（tipOf）；
 *   - 某只股在某一刻的词 = 这个方向的变化表里不晚于这一刻的最后一条，没有就用底稿。
 * 底稿或变化表到了 / 变了，发 itl:pull，涨速跌速榜重画。格子染色同昨概念（表格组件把这一列当次概念列算家数名次，
 * timeline_table_style.js），点格子由盯盘页切左栏「成分股」列这个方向（同点昨概念）。
 * 组内二级细化（2026-12-02 用户定，方案「docs/需求&专项/__归档_需求&专项/261202-拉升概念跟不上此刻主炒方向/」，规则在 L3 pull_refine.py）：只在拉升方向，
 *   整包 data.pull.sub_up（代码 → [[时刻, 二级或空, 来源, 只数, 所属一级], ...]）是叠在一级上的细化表。某一刻的词 = 先按上面查一级，
 *   再看细化表里不晚于这一刻的最后一条：二级非空、且它记的一级就是此刻的一级，写二级；空行（这一波退了）或一级已经换了，仍写一级。
 *   查到的对象同时带一级（l1），呼吸灯照旧按一级判断；格子名字超宽时用公共短名（timeline_concept_short.js），这一列定宽；
 *   点表头归组时同一个一级的二级组和一级组挨着（_pullFamilyOrder，表格的排序取值见 timeline_table_style.js）。
 * 播报淡底（2026-11-06 用户定）：整包 data.pull.named_up / named_down 是每张卡点到的股（卡片键 → [时刻, 真实出卡时刻, [代码…]]，
 * 和改写同一套口径），namedAt 给出此刻 SAY_SECONDS 秒内被播报点到的股——实时按真实出卡时刻对北京时间，回看与演练按游标往前数；
 * 整包不念名单 data.quiet 里的卡不算（只显示不念）。涨速跌速榜每次画表时按它给行加淡底（timeline_speed.js）。
 */
window.IntradayTimelinePull = (function () {
    'use strict';

    var API_URL = '/api/intraday_timeline/pull_concepts';
    var EVENT = 'itl:pull';
    var COL = 'pull_concept';
    var FALLBACK_FIELD = 'recent_zt_reason_kpl_no_today';   // 昨概念
    var META = '_pull';          // 行上附带的整条词（来源、时刻），格子悬停说明用
    var GROUP_TYPE = '榜内归并';   // 变化表里榜内归并那一行的卡片类型（后台 pull_concept.GROUP_TYPE）
    var SRC_CORE = '核心';        // 细化表里题材库核心层带入那一行的来源（后台 pull_refine.SRC_CORE）
    var FAMILY = '_pullFamilyOrder';   // 行上的归组次序：同一个一级的二级组与一级组挨着（大的一族在前）

    var SAY_SECONDS = 60;
    var bases = {};       // 交易日 → {代码: 一级} / 'loading'
    var named = {};       // 交易日 → {up: 卡片键 → 行, down: …}
    var quiets = {};      // 交易日 → 不念的卡片键集合
    var tables = {};      // 交易日 → {up: 变化表, down: 变化表, sub: 拉升方向的二级细化表}
    var keys = {};        // 交易日 → 变化表指纹（没变就不广播）

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
        });
    }

    function notify(tradeDate) {
        window.document.dispatchEvent(new window.CustomEvent(EVENT, {detail: {tradeDate: tradeDate}}));
    }

    /** 取某一天的底稿（取过或正在取就不再取）；到了广播。还没生成（available 为假）下次再取。 */
    function ensure(tradeDate) {
        if (!tradeDate || bases[tradeDate] || !window.QP || !window.QP.fetchJson) return;
        bases[tradeDate] = 'loading';
        Promise.resolve(window.QP.fetchJson(API_URL + '?trade_date=' + encodeURIComponent(tradeDate), {raw: true}))
            .then(function (res) {
                var d = res && res.success ? res.data : null;
                if (!d || !d.available) { delete bases[tradeDate]; return; }
                bases[tradeDate] = d.items || {};
                notify(tradeDate);
            })
            .catch(function () { delete bases[tradeDate]; });
    }

    function fingerprint(changes) {
        var codes = Object.keys(changes || {});
        var n = 0, last = '';
        codes.forEach(function (code) {
            var rows = changes[code] || [];
            n += rows.length;
            var t = rows.length ? rows[rows.length - 1][0] : '';
            if (t > last) last = t;
        });
        return codes.length + '|' + n + '|' + last;
    }

    /** 页面拿到某一天的整包（或演练截到游标的包）时调用：换上两张变化表、细化表与播报点到的股（quiet 是整包的不念名单），变了就广播。 */
    function setPull(tradeDate, pull, quiet) {
        if (!tradeDate) return;
        var next = {up: (pull && pull.up) || {}, down: (pull && pull.down) || {}, sub: (pull && pull.sub_up) || {}};
        named[tradeDate] = {up: (pull && pull.named_up) || {}, down: (pull && pull.named_down) || {}};
        quiets[tradeDate] = new Set(quiet || []);
        var key = fingerprint(next.up) + '#' + fingerprint(next.down) + '#' + fingerprint(next.sub) + '#' + Object.keys(named[tradeDate].up).length
            + '/' + Object.keys(named[tradeDate].down).length;
        tables[tradeDate] = next;
        if (keys[tradeDate] === key) return;
        keys[tradeDate] = key;
        notify(tradeDate);
    }

    function cutOf(minute) {
        var limit = minute ? String(minute).slice(0, 8) : '';
        return limit.length === 5 ? limit + ':00' : limit;
    }

    /** 一张变化表里这只股不晚于 limit 的最后一行（limit 为空取最新一行）。 */
    function lastRow(rows, limit) {
        for (var i = (rows || []).length - 1; i >= 0; i--) {
            if (!limit || rows[i][0] <= limit) return rows[i];
        }
        return null;
    }

    /** 只按一级查：变化表不晚于这一刻的最后一条，没有就用底稿。 */
    function firstLevelAt(code, at, direction, limit) {
        var table = tables[at.tradeDate] || {};
        var row = lastRow(((direction === 'down' ? table.down : table.up) || {})[code], limit);
        if (row) return {name: row[1], l1: row[1], why: {minute: row[0], type: row[2], title: row[3] || ''}};
        var base = bases[at.tradeDate];
        var name = base && base !== 'loading' ? base[code] : null;
        return name ? {name: name, l1: name, why: null} : null;
    }

    /**
     * 这只股在 at.minute（含）那一刻的词：{name, l1, why[, sub]}。l1 是所属一级（没细化时就是 name）；why 为 null 是开盘前底稿，
     * 否则 {minute, type, title}（一级是哪张卡点到的）；细化成二级时多一个 sub = {minute, src, count}（几点起、成批还是核心带入、
     * 同组几只写这个二级）。没有返回 null。at = {tradeDate, minute}，minute 为空表示不截断（实时）；direction 'down' 查打压那张表
     * （不细化），其余查拉升。
     */
    function labelAt(code, at, direction) {
        if (!code || !at || !at.tradeDate) return null;
        var limit = cutOf(at.minute);
        var first = firstLevelAt(code, at, direction, limit);
        if (!first || direction === 'down') return first;
        var row = lastRow(((tables[at.tradeDate] || {}).sub || {})[code], limit);
        if (!row || !row[1] || row[4] !== first.l1) return first;
        return Object.assign({}, first, {name: row[1], sub: {minute: row[0], src: row[2], count: row[3]}});
    }

    function secOf(t) {
        var p = String(t || '').split(':');
        return Number(p[0]) * 3600 + Number(p[1]) * 60 + Number(p[2] || 0);
    }

    /** 此刻的北京时间（秒）：全站时钟按服务器 Date 头校准过，没加载时用本机时钟。 */
    function nowSec() {
        var policy = window.QPRefreshPolicy;
        if (policy && policy.beijing) return policy.beijing().seconds;
        var d = new Date(Date.now() + 8 * 3600 * 1000);
        return d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
    }

    /**
     * 此刻 SAY_SECONDS 秒内被播报点到的股（代码数字主体的集合）：at.minute 为空是实时，按真实出卡时刻对北京时间；
     * 否则是回看 / 演练，按卡片时刻对游标往前数。不念的卡不算。
     */
    function namedAt(at, direction) {
        var out = new Set();
        if (!at || !at.tradeDate) return out;
        var day = named[at.tradeDate];
        var rows = day ? (direction === 'down' ? day.down : day.up) : null;
        if (!rows) return out;
        var quiet = quiets[at.tradeDate] || new Set();
        var live = !at.minute;
        var ref = live ? nowSec() : secOf(cutOf(at.minute));
        Object.keys(rows).forEach(function (key) {
            if (quiet.has(key)) return;
            var row = rows[key];
            var gap = ref - secOf(live ? row[1] : row[0]);
            if (gap < 0 || gap >= SAY_SECONDS) return;
            (row[2] || []).forEach(function (code) { out.add(String(code).split('.').pop()); });
        });
        return out;
    }

    /** 悬停说明：这个词怎么来的，以及点了会怎样。 */
    function tipOf(label, direction) {
        var word = direction === 'down' ? '打压概念' : '拉升概念';
        var why = label.why;
        var sub = label.sub;
        var from = sub ? subTip(label)
            : label.fallback ? '这只股没有拉升概念（近 20 日没有炒作卡，也不在纯净版主炒里），这里用昨概念'
            : why && why.type === GROUP_TYPE ? String(why.minute).slice(0, 5) + ' 榜上这个方向已有 ' + why.title + ' 只，并入'
            : why ? String(why.minute).slice(0, 5) + ' ' + why.type + (why.title ? '「' + why.title + '」' : '') + '点到'
            : '开盘前底稿（近期炒作卡的一级，没有用纯净版方向）';
        return word + '「' + label.name + '」：' + from + '。点击在左栏列出这个方向的成分股';
    }

    /** 细化成二级的悬停说明：所属一级、几点起、同组几只写这个二级；核心带入的写明是题材库核心股。 */
    function subTip(label) {
        var sub = label.sub;
        var head = String(sub.minute).slice(0, 5) + ' 起榜上「' + label.l1 + '」组有 ' + sub.count + ' 只的异动原因写' + label.name;
        return head + (sub.src === SRC_CORE ? '，这只是题材库' + label.name + '的核心股，一起写二级' : '，写二级')
            + '；一级是「' + label.l1 + '」';
    }

    /** 格子里显示的名字：超宽的用盯盘公共短名（不机械截断），整名留在 data-cn-name 与悬停说明里。 */
    function shortName(name) {
        var S = window.IntradayTimelineConceptShort;
        return S && S.short ? S.short(name) : name;
    }

    /** 格子里的内容：词[本表家数]；带 data-cn-name，概念右键菜单照常可用。开盘主攻亮着的方向格子呼吸（label.lamp，timeline_attack.js）。 */
    function cellHtml(label, count, direction) {
        if (!label) return '';
        var lamp = label.lamp ? ' class="itl-lamp itl-lamp--' + label.lamp + ' itl-lamp--fill"' : '';
        return '<span' + lamp + ' data-cn-name="' + esc(label.name) + '" title="' + esc(tipOf(label, direction)) + '">'
            + esc(shortName(label.name)) + (count != null ? '[' + count + ']' : '') + '</span>';
    }

    /** 开盘主攻的呼吸灯只亮在拉升方向，按一级判断（细化成二级的格子看它所属的一级）。 */
    function lampOf(label, at, direction) {
        var attack = window.IntradayTimelineAttack;
        return attack && direction !== 'down' ? attack.levelOf(label.l1 || label.name, at) : 0;
    }

    /**
     * 归组次序（点表头按拉升概念排时用）：按一级分族，族按总只数从多到少（同数按一级名），族内各组按只数从多到少（同数按名字），
     * 编成从 1 起的序号，越小越靠前；这样细化出来的二级组和它的一级组挨着。没有词的行不编号。
     */
    function familyOrder(rows) {
        var fam = {}, own = {};   // 一级 → 族里总只数；一级 → {词: 只数}
        rows.forEach(function (row) {
            var label = row[META];
            if (!label) return;
            var l1 = label.l1 || label.name;
            fam[l1] = (fam[l1] || 0) + 1;
            own[l1] = own[l1] || {};
            own[l1][label.name] = (own[l1][label.name] || 0) + 1;
        });
        var byCountName = function (counts) {
            return function (a, b) { return counts[b] - counts[a] || (a < b ? -1 : a > b ? 1 : 0); };
        };
        var order = {}, n = 0;
        Object.keys(fam).sort(byCountName(fam)).forEach(function (l1) {
            order[l1] = {};
            Object.keys(own[l1]).sort(byCountName(own[l1])).forEach(function (name) { order[l1][name] = ++n; });
        });
        rows.forEach(function (row) {
            var label = row[META];
            row[FAMILY] = label ? order[label.l1 || label.name][label.name] : null;
        });
    }

    /** 给表格数据补上这一列（值是词，供归组排序与家数统计；整条词放在行的 _pull 上）；不改传入的对象。 */
    function withColumn(data, at, direction) {
        var cols = (data.cols || []).filter(function (c) { return c !== COL; });
        cols.push(COL);
        var rows = (data.rows || []).map(function (row) {
            var label = labelAt(row && row.code, at, direction);
            var extra = {};
            extra[COL] = label ? label.name : '';
            extra[META] = label ? Object.assign({direction: direction, lamp: lampOf(label, at, direction)}, label) : null;
            return Object.assign({}, row, extra);
        });
        familyOrder(rows);
        return Object.assign({}, data, {cols: cols, rows: rows, row_count: rows.length});
    }

    /**
     * 今日拉升精简表的拉升概念列（2026-11-07 用户定）：没有拉升概念的股退回昨概念（约 4% 的股，见 tipOf）；家数和名次按这张表自己算，
     * 这张表主分组是昨概念、行不按拉升概念挨着，所以颜色按词的名次定（同一个词一个色），点表头时大组在前（_pullSort）。
     */
    function withLiteColumn(data, at) {
        var out = withColumn(data, at, 'up');
        var counts = {};
        out.rows.forEach(function (row) {
            if (!row[META]) {
                var prev = row[FALLBACK_FIELD];
                var name = prev && typeof prev === 'string' && prev.charAt(0) !== '-' ? prev : '';
                if (name) {
                    row[COL] = name;
                    row[META] = {direction: 'up', name: name, why: null, fallback: true, lamp: 0};
                }
            }
            if (row[META]) counts[row[META].name] = (counts[row[META].name] || 0) + 1;
        });
        var ranks = {};
        Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a] || (a < b ? -1 : 1); })
            .forEach(function (name, i) { ranks[name] = i + 1; });
        out.rows.forEach(function (row) {
            var label = row[META];
            row._pullCount = label ? counts[label.name] : null;
            row._pullRank = label ? ranks[label.name] : null;
            row._pullSort = label ? 1e6 - ranks[label.name] : null;
        });
        return out;
    }

    /** 今日拉升表拉升概念格：词[家数]，染色同昨概念（第一紫、第二橙、第三蓝，只有 1 只灰底）。 */
    function liteCell(row) {
        var label = row && row[META];
        if (!label) return {text: '', color: '', bg: '', bold: false, fontSize: 12};
        var su = window.QP_SU && window.QP_SU.prevConcept;
        var paint = su ? su(label.name, {_prevConceptRank: row._pullRank, _prevConceptCount: row._pullCount, _prevConceptShowRank: row._pullRank}) : null;
        return {text: cellHtml(label, row._pullCount, 'up'), color: paint ? paint.color : '', bg: paint ? paint.bg : '', bold: false, fontSize: 12};
    }

    return {ensure: ensure, setPull: setPull, labelAt: labelAt, cellHtml: cellHtml, withColumn: withColumn, withLiteColumn: withLiteColumn, liteCell: liteCell, tipOf: tipOf,
            namedAt: namedAt, SAY_SECONDS: SAY_SECONDS, EVENT: EVENT, COL: COL, META: META, FAMILY: FAMILY};
})();
