/**
 * 盘中解析 · 个股卡（2026-10-23 用户定：个股实时监测；L2 intraday_market_read/stock_watch.py，方案「方案-个股优先播报与补涨收紧-CC.md」第四节）。
 * 实盘进程每 3 秒读新浪快照，找两类值得追的个股——近 5 日涨停过的再拉、冷门小盘股（近 5 日没涨停、流通 ≤50 亿、近期没爆过量、价格不高）爆量急拉，
 * 初筛后逐项加分（板块前排、题材一起拉、补涨、名字玄学、动能、弹性……），按总分分「重点关注 / 值得看 / 观察」三档。整包里的 stock_alerts：
 *   - 事件流里一只股一张卡（和事件、快讯按时间混排；「观察」档只出灰色一行，升到值得看才展开成整张），标题是股名、此刻涨幅和定性，下面一排加分标签、股性分，最后一行是最新追加的那句
 *     （封板、涨幅跨档、加分变多）；档位、分数、标签取游标那一刻的（后端按 notes 截断）；
 *   - 呼吸高亮（10-23 用户定）：卡片最近一次升档 / 出卡 / 封板在游标前 FRESH_MINUTES 分钟内，卡片外圈一明一暗；右栏个股表里同一只股的
 *     股名格也呼吸（nameHtml 给 timeline_table_style.js 用，按最近一次画事件流的那一包判断，两边同一刻；泳道上的个股气泡 10-26 用户定去掉）；它所属的方向卡（分钟节点认领它的大事件，或出卡前几分钟成员里有它的拉升大事件）也跟着呼吸
 *     （directionKeys 给 timeline_feed.js 用），左右、上下对得上；
 *   - 点股名打开全站个股详情（沿用事件卡片的个股芯片）。
 * 「观察」档只出卡、不念、不呼吸；语音在 timeline_voice.js（个股类）。
 * 方向先锋卡（kind=先锋，2026-11-04，L2 stock_pioneer.py）：逆势、领涨、首板三种，不看分数，标签处写「方向先锋·首板 · AI应用今天第一个板」；
 * 只有 10:30 前的首板是值得看（念），其余是观察档的灰色一行。已有卡的股出先锋时只追加一句（最后一行显示）。
 * 强烈关注（2026-11-05，L2 strong_focus.py，方案「方案-强烈关注个股卡-CC.md」）：卡片 notes 里有 sf_level=强烈关注 的那句（游标前回来的），
 * 档位旁多一个深酒红「强烈关注」标签，鼠标移上去或点一下弹出小框（全站 HelpPopover 节点通道）：一句话、方向、利好（大小·日期·类型）、
 * 身份、盘口、风险、走的哪条路；观察档的先锋卡升到强烈关注也展开成整张卡。事件流写进页面后要调 bindPopovers(根节点) 绑小框。
 * 个股表的「个股卡」列（2026-11-06 用户定：涨速跌速榜里直接看档位，不用再对上方的卡片表）：withLevels 给表格数据补 sa_level
 * （档位序号，强烈关注 4 > 重点关注 3 > 值得看 2 > 观察 1，排序用），levelCell 画档位小标签（颜色同事件流的个股卡，悬停看卡种、分数与最近一句）；
 * 和股名呼吸一样按最近一次画事件流的那一包判断，档位变了发 itl:stock-levels，个股表收到后重画。
 */
window.IntradayTimelineStockAlerts = (function () {
    'use strict';

    var FRESH_MINUTES = 3;
    var LEVEL_TONE = {'重点关注': 'focus', '值得看': 'watch', '观察': 'look'};
    var KIND_TEXT = {'A': '近期涨停再拉', 'B': '冷门小盘爆量', 'B苗头': '冷门小盘苗头', '先锋': '方向先锋', '急拉': '一分钟急拉'};   // 急拉 2026-11-11
    var PIONEER_KIND = '先锋';
    var STRONG = '强烈关注';
    var ROUTE_TEXT = {'A': '同方向前龙头＋利好＋盘口前三', 'B': '近期重磅利好＋盘口第一', 'A+B': '同方向前龙头＋近期重磅利好＋盘口第一'};
    var popNodes = {};        // 小框节点：键 → 节点（画卡时重建，bindPopovers 交给 HelpPopover）

    var Feed = function () { return window.IntradayTimelineFeed; };
    function esc(s) { return Feed().esc(s); }
    function pct(v) { return Feed().pctText(v); }

    function list(data) { return (data && data.stock_alerts) || []; }

    function minuteNo(t) {
        var p = String(t || '').split(':');
        var n = Number(p[0]) * 60 + Number(p[1]);
        return n >= 13 * 60 ? n - 90 : n;
    }

    /** 游标所在的分钟：演练 / 回看取游标，实盘取最后一个分钟行。 */
    function cursorOf(data) {
        if (data && data.drill && data.drill.as_of) return data.drill.as_of;
        var minutes = (data && data.minutes) || [];
        return minutes.length ? minutes[minutes.length - 1].minute_point : null;
    }

    /** 最近一次要念的那一步（出卡、升档、封板）的时刻；观察档没有。 */
    function lastLoud(alert) {
        var notes = alert.notes || [];
        for (var i = notes.length - 1; i >= 0; i--) {
            if (notes[i].say) return notes[i].t;
        }
        return null;
    }

    function fresh(alert, cursor) {
        var t = lastLoud(alert);
        if (!t || !cursor) return false;
        var gap = minuteNo(cursor) - minuteNo(t);
        return gap >= -1 && gap <= FRESH_MINUTES;
    }

    /** 右栏个股表要呼吸的股：{代码: 档位}。 */
    function freshCodes(data) {
        var cursor = cursorOf(data);
        var out = {};
        list(data).forEach(function (a) { if (fresh(a, cursor)) out[a.stock_code] = a.level; });
        return out;
    }

    // 方向卡跟着呼吸（10-23 用户定：个股卡呼吸时，它所属的那张方向卡一起呼吸，两边对得上）认的拉升大事件，同后端 stock_watch.FRONT_TYPES
    var FRONT_TYPES = ['急拉聚集', '强势聚集', '题材爆发', '大类启动', '扩散', '加强', '小题材共振', '启动跟进', '苗头'];
    var FRONT_LOOKBACK = 6;     // 出卡前几分钟内的方向卡算它的方向（后端板块前排看最近 5 分钟，留一分钟余量）

    function hasStock(ev, code) {
        var extra = ev.extra || {};
        if ((ev.stocks || []).some(function (s) { return s && s.code === code; })) return true;
        if ((extra.members || []).indexOf(code) >= 0) return true;
        return (extra.stock_groups || []).some(function (g) { return (g[1] || []).indexOf(code) >= 0; });
    }

    /**
     * 要跟着呼吸的方向卡：{事件键: 档位}。对每张正在呼吸的个股卡（观察档不算）找它的方向卡：
     * 分钟节点已经认领了它的那条大事件优先；没有就取出卡前 FRONT_LOOKBACK 分钟到游标之间、成员里有它的最近一条拉升大事件。
     */
    function directionKeys(data) {
        var cursor = cursorOf(data);
        var out = {};
        if (!cursor) return out;
        var events = (data.events || []).filter(function (ev) {
            return Number(ev.direction) === 1 && FRONT_TYPES.indexOf(ev.event_type) >= 0 && ev.minute_point <= cursor;
        });
        list(data).forEach(function (a) {
            if (a.level === '观察' || !fresh(a, cursor)) return;
            var settled = a.settled_event;
            var hit = settled ? events.filter(function (ev) {
                return ev.minute_point === settled.minute_point && ev.event_type === settled.event_type && hasStock(ev, a.stock_code);
            })[0] : null;
            if (!hit) {
                var from = minuteNo(a.data_time) - FRONT_LOOKBACK;
                var near = events.filter(function (ev) { return minuteNo(ev.minute_point) >= from && hasStock(ev, a.stock_code); });
                hit = near[near.length - 1];
            }
            if (!hit) return;
            var key = Feed().eventKey(hit);
            if (out[key] !== '重点关注') out[key] = a.level;
        });
        return out;
    }

    function tagsHtml(alert) {
        return '<div class="itl-sa__tags">' + (alert.tags || []).filter(function (t) { return t[1] > 0; }).map(function (t) {
            return '<span class="itl-sa__tag" title="加 ' + esc(t[1]) + ' 分">' + esc(t[0]) + '</span>';
        }).join('') + '<span class="itl-sa__chip-score" title="股性分：近 60 日涨停后次日高开或连板加分，被砸、大阴线、炸板扣分">股性分 '
            + esc(alert.chip == null ? '—' : alert.chip) + '</span></div>';
    }

    /** 最后一行显示的那一句：跳过强烈关注研判没升档的那句（sf_trigger 有、sf_level 没有，只留着对账，不上页面）。 */
    function lastLine(alert) {
        var notes = (alert.notes || []).filter(function (x) { return !(x.sf_trigger && x.sf_level !== STRONG); });
        if (notes.length < 2) return '';
        var n = notes[notes.length - 1];
        return '<div class="itl-ev__sub itl-sa__note">' + esc(String(n.t || '').slice(0, 5)) + '　' + esc(n.text) + '</div>';
    }

    /** 卡种那一格：先锋卡写「方向先锋·首板 · AI应用今天第一个板」（不看分数），其余写「冷门小盘爆量 · 12 分」。 */
    function kindLabel(alert) {
        if (alert.kind !== PIONEER_KIND) return (KIND_TEXT[alert.kind] || '') + ' · ' + alert.score + ' 分';
        var notes = alert.notes || [];
        for (var i = notes.length - 1; i >= 0; i--) {
            if (notes[i].pioneer) {
                var tag = (alert.tags || []).filter(function (t) { return t[1] > 0; }).map(function (t) { return t[0]; }).pop();
                return KIND_TEXT[PIONEER_KIND] + '·' + notes[i].pioneer + (tag ? ' · ' + tag : '');
            }
        }
        return KIND_TEXT[PIONEER_KIND];
    }

    /** 游标前最近一句强烈关注（没有为 null）；一天里升过强烈关注就一直带着标签。 */
    function strongOf(alert) {
        var notes = alert.notes || [];
        for (var i = notes.length - 1; i >= 0; i--) {
            if (notes[i].sf_level === STRONG) return notes[i];
        }
        return null;
    }

    function el(tag, className, text) {
        var node = document.createElement(tag);
        if (className) node.className = className;
        if (text != null) node.textContent = String(text);
        return node;
    }

    /** 强烈关注小框（textContent 建 DOM，接口数据不经过 innerHTML）。 */
    function strongNode(alert, n) {
        var box = el('div', 'itl-fc-pop itl-sf-pop');
        box.appendChild(el('div', 'qp-help-title', STRONG + ' · ' + alert.stock_name + ' ' + String(n.t || '').slice(0, 5)
            + (n.sf_headline ? '　' + n.sf_headline : '')));
        var line = function (label, text) {
            if (!text) return;
            var row = el('div', 'itl-fc-pop__line');
            row.appendChild(el('span', 'itl-sf-pop__label', label));
            row.appendChild(document.createTextNode(text));
            box.appendChild(row);
        };
        line('方向', (n.sf_mainline || '') + (n.sf_relation ? '（' + n.sf_relation + '）' : ''));
        var boosts = Array.isArray(n.sf_boosts) ? n.sf_boosts : [];
        if (boosts.length) {
            box.appendChild(el('div', 'itl-fc-pop__sub', '利好'));
            boosts.forEach(function (b) {
                if (!b || typeof b !== 'object') return;
                var row = el('div', 'itl-fc-pop__ev');
                row.appendChild(el('span', 'itl-sf-pop__size itl-sf-pop__size--' + (b.size === '大' ? 'big' : b.size === '中' ? 'mid' : 'small'),
                    (b.size || '') + (b.date ? '·' + b.date : '') + (b.kind ? ' ' + b.kind : '')));
                row.appendChild(document.createTextNode(b.text || ''));
                box.appendChild(row);
            });
        }
        line('身份', n.sf_identity);
        line('盘口', n.sf_tape);
        line('风险', n.sf_risk);
        if (n.sf_route) box.appendChild(el('div', 'itl-fc-pop__rule', '依据：' + (ROUTE_TEXT[n.sf_route] || n.sf_route)));
        return box;
    }

    /** 档位旁的「强烈关注」标签（可悬停、可点击固定小框）。 */
    function strongChip(alert) {
        var n = strongOf(alert);
        if (!n) return '';
        var key = 'itl-sf:' + alert.stock_code;
        popNodes[key] = strongNode(alert, n);
        return '<span class="itl-chip itl-chip--sa-strong" tabindex="0" role="button" data-qp-help="' + esc(key) + '"'
            + ' data-qp-help-width="440" aria-label="' + esc(STRONG + '：' + (n.sf_headline || '')) + '">' + STRONG + '</span>';
    }

    /** 事件流（整条或局部替换）写进页面后调：给强烈关注标签绑小框。 */
    function bindPopovers(root) {
        if (root && window.HelpPopover && typeof window.HelpPopover.bind === 'function') {
            window.HelpPopover.bind(root, {nodesByKey: popNodes});
        }
    }

    function amountText(v) {
        if (v == null) return '—';
        return v >= 1e8 ? (v / 1e8).toFixed(1) + '亿' : Math.round(v / 1e4) + '万';
    }

    /** 「观察」档只出灰色一行（10-23：开盘段冷门爆量一天几十张，整张卡会把事件流刷屏）；升到值得看再展开成整张卡。 */
    function lookLine(alert) {
        var chip = Feed().stockChip({code: alert.stock_code, name: alert.stock_name, pct_day: alert.pct_day, tags: []});
        return '<div class="itl-ev itl-ev--minor itl-sa-line" data-itl-stock-alert="' + esc(alert.stock_code) + '">'
            + '<div class="itl-ev__head"><span class="itl-ev__time">' + esc(String(alert.available_time || alert.data_time).slice(0, 8))
            + '</span><span class="itl-ev__minor-note">观察 ·</span>' + chip
            + '<span class="itl-ev__minor-note">' + esc(kindLabel(alert)) + '</span></div></div>';
    }

    function card(alert, cursor) {
        var strong = strongOf(alert);
        if (alert.level === '观察' && !strong) return lookLine(alert);
        var tone = LEVEL_TONE[alert.level] || 'look';
        var chip = Feed().stockChip({code: alert.stock_code, name: alert.stock_name, pct_day: alert.pct_day, tags: []});
        var share = alert.free_mv ? '，占流通盘 ' + (alert.amt1 / alert.free_mv * 100).toFixed(1) + '%' : '';
        return '<div class="itl-ev itl-sa itl-sa--' + tone + (strong ? ' itl-sa--strong' : '') + (fresh(alert, cursor) ? ' itl-sa--breath' : '') + '"'
            + ' data-itl-stock-alert="' + esc(alert.stock_code) + '">'
            + '<div class="itl-ev__head"><span class="itl-ev__time" title="出卡时刻（快照数据时刻 ' + esc(alert.data_time) + '）">'
            + esc(String(alert.available_time || alert.data_time).slice(0, 8)) + '</span>'
            + '<span class="itl-chip itl-chip--sa-' + tone + '">' + esc(alert.level) + '</span>' + strongChip(alert)
            + chip + '<span class="itl-ev__tag">' + esc(kindLabel(alert) + (alert.lane && alert.kind !== PIONEER_KIND ? ' · ' + alert.lane : ''))
            + '</span></div>'
            + '<div class="itl-ev__sub">出卡时 1 分钟 ' + esc(pct(alert.m1)) + '、5 分钟 ' + esc(pct(alert.m5))
            + '，1 分钟成交 ' + esc(amountText(alert.amt1)) + esc(share) + '</div>'
            + tagsHtml(alert) + lastLine(alert) + '</div>';
    }

    var lastData = null;      // 最近一次画事件流用的那一包（右栏个股表按它判断谁在呼吸，两边看到的是同一刻）
    var LEVEL_COL = 'sa_level';
    var LEVEL_RANK = {'强烈关注': 4, '重点关注': 3, '值得看': 2, '观察': 1};
    var LEVEL_SHORT = {'强烈关注': '强烈', '重点关注': '重点', '值得看': '值得看', '观察': '观察'};
    var LEVELS_EVENT = 'itl:stock-levels';
    var levelCache = {data: undefined, map: {}};
    var levelSig = null;

    /** 这一包里每只股此刻的档位：{代码: {level, rank, tone, tip}}；一天里升过强烈关注的按强烈关注（同卡片上的标签）。 */
    function levelMap() {
        if (levelCache.data === lastData) return levelCache.map;
        var map = {};
        list(lastData).forEach(function (a) {
            var strong = strongOf(a);
            var level = strong ? STRONG : a.level;
            if (!LEVEL_RANK[level]) return;
            var notes = a.notes || [];
            var last = notes.length ? notes[notes.length - 1] : null;
            map[a.stock_code] = {level: level, rank: LEVEL_RANK[level], tone: strong ? 'strong' : (LEVEL_TONE[level] || 'look'),
                                 tip: '个股卡 · ' + level + '（' + kindLabel(a) + '）'
                                     + (last && last.text ? '\n' + String(last.t || '').slice(0, 5) + ' ' + last.text : '')};
        });
        levelCache = {data: lastData, map: map};
        return map;
    }

    /** 档位有变化（新出卡、升降档、换了交易日）时通知个股表重画；放到下一轮事件循环，不在画事件流的过程中重画别的表。 */
    function notifyLevels() {
        var map = levelMap();
        var sig = Object.keys(map).sort().map(function (k) { return k + ':' + map[k].rank; }).join(',');
        if (sig === levelSig) return;
        levelSig = sig;
        window.setTimeout(function () { window.document.dispatchEvent(new window.CustomEvent(LEVELS_EVENT)); }, 0);
    }

    /** 给个股表数据补上「个股卡」列（列加在最后，显示位置由列序决定）。 */
    function withLevels(data) {
        var map = levelMap();
        var cols = (data.cols || []).filter(function (x) { return x !== LEVEL_COL; }).concat([LEVEL_COL]);
        var rows = (data.rows || []).map(function (row) {
            var x = map[row.code];
            return Object.assign({}, row, {sa_level: x ? x.rank : null});
        });
        return Object.assign({}, data, {cols: cols, rows: rows});
    }

    /** 「个股卡」格（StockTableRenderer 的 renderCell 用）：没有卡的股留白。 */
    function levelCell(row) {
        var x = levelMap()[row && row.code];
        if (!x) return {text: '', color: '', bg: '', bold: false, fontSize: null};
        return {text: '<span class="itl-chip itl-chip--sa-' + x.tone + ' itl-chip--cell" title="' + esc(x.tip) + '">'
                    + esc(LEVEL_SHORT[x.level]) + '</span>', color: '', bg: '', bold: false, fontSize: null};
    }

    /** 右栏个股表的股名格：这只股此刻在呼吸就包一层（档位颜色 + 一明一暗）。 */
    function nameHtml(code, html) {
        var level = lastData ? freshCodes(lastData)[code] : null;
        if (!level) return html;
        return '<span class="itl-sa-name itl-sa-name--' + (LEVEL_TONE[level] || 'look') + ' itl-sa--breath" title="个股卡 · '
            + esc(level) + '">' + html + '</span>';
    }

    /** 事件流里的个股卡条目：t 取它落在的分钟节点，同分钟里排在事件前面。 */
    function streamEntries(data) {
        lastData = data;
        notifyLevels();
        var cursor = cursorOf(data);
        return list(data).map(function (a, i) {
            return {t: a.node_minute, seq: 200000 + i, html: card(a, cursor)};
        });
    }

    /**
     * 事件流里单张个股卡（或观察档那一行）的 HTML，和 streamEntries 出的一样（呼吸按这一包的游标判断）；
     * 局部重画只替换变了的那几张时用（timeline_live_host.js），替换完调 markPainted 把右栏股名呼吸的判断换成这一包。
     */
    function cardHtml(alert, data) {
        return card(alert, cursorOf(data));
    }

    /** 记下"最近一次画事件流的那一包"（按需替换事件流里的卡时，代替 streamEntries 做这件事）。 */
    function markPainted(data) {
        lastData = data;
        notifyLevels();
    }

    return {streamEntries: streamEntries, freshCodes: freshCodes, fresh: fresh, cursorOf: cursorOf,
            directionKeys: directionKeys, cardHtml: cardHtml, markPainted: markPainted, bindPopovers: bindPopovers,
            strongOf: strongOf, nameHtml: nameHtml, withLevels: withLevels, levelCell: levelCell, LEVEL_COL: LEVEL_COL,
            LEVELS_EVENT: LEVELS_EVENT, FRESH_MINUTES: FRESH_MINUTES};
})();
