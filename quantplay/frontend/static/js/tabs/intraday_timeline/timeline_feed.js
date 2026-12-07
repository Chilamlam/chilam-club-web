/**
 * 盘中时间轴 · 事件模型、事件流与分钟详情（tab_intraday_timeline.js 调用；主图 timeline_chart.js 也用这里的标题、配色和"大类行情段"）。
 *   - 大类行情段（episodes）：同一大类同一方向从启动（或被轮动吸收的启动）到结束的一段，标签取最具体的题材名；
 *   - 事件卡片：题材 + 方向是主标题（红/绿底色高亮），事件类型和大类是旁边的淡标签；点名个股按全站板块配色；
 *     「展开个股」按钮带上这条事件对应的题材与分钟，交给 Tab 去取完整个股列表；
 *   - 分钟详情：只留时刻、上证和一句话盘面（10-14）；这一分钟的事件与资金动向在右栏卡片区（timeline_directions.js），
 *     归因在事件流里事件自己的卡片上（timeline_attrib.js）。
 *   - 事件流里还混排着量能、题材资金两条链路的事件卡片，卡片本身由 timeline_watch.js 出。
 * 点名个股渲染成公共个股名字链接（.stock-name-link + data-stock-code），点击由全站个股详情弹窗接管；
 * 事件卡片带 data-anchored-minute，弹窗的分时图上用箭头标出事件发生的那一分钟。
 * 配色：拉升红、打压绿（大类启动、题材爆发同为深色）；苗头橙（打压方向浅绿）；轮动靛蓝；北交所蓝；普涨普跌按方向；
 *       减弱用浅色、结束灰；小幅异动红橙（打压浅绿，灰底一两行的小卡片，泳道上同色浅色带）。全部经 QP.c / QP_SU 取色。
 */
window.IntradayTimelineFeed = (function () {
    'use strict';

    var RANK = ['大类启动', '题材爆发', '急拉聚集', '强势聚集', '大市值拉升', '启动跟进', '小题材共振', '新催化', '轮动', '普涨普跌', '苗头', '暗线', '北交所异动', '北交封板', '北交前排', '扩散', '加强', '开盘概览', '减弱', '结束', '小幅异动'];
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
        });
    }
    function hhmm(t) { return String(t || '').slice(0, 5); }
    function pctText(v, digits) {
        if (v == null || isNaN(v)) return '';
        var n = v * 100;
        return (n > 0 ? '+' : '') + n.toFixed(digits == null ? 1 : digits) + '%';
    }
    function dirWord(d) { return d > 0 ? '拉升' : d < 0 ? '下跌' : ''; }
    /**
     * 跌方向卡的说法（10-24 用户定，标题去掉「打压」）：L2 出卡时定稿的形态 extra.down_shape（杀跌 / 冲高回落 / 回调），
     * 网页只读不另判；没有这个字段的老卡（10-24 以前写的）和减弱、结束写「下跌」。
     */
    var DOWN_SHAPES = {'杀跌': 1, '冲高回落': 1, '回调': 1};
    var MINOR_DOWN = {'杀跌': '小幅杀跌', '冲高回落': '小幅回落', '回调': '小幅回调'};
    function downShape(ev) {
        var s = ev && ev.direction < 0 ? ((ev.extra || {}).down_shape || '') : '';
        return DOWN_SHAPES[s] ? s : '';
    }
    function downWord(ev) { return downShape(ev) || '下跌'; }
    function moveWord(ev) { return ev.direction < 0 ? downWord(ev) : dirWord(ev.direction); }
    var EPISODE_IDLE_MINUTES = 10;
    var OTHER_LANE = '其他';
    function minuteNo(t) { var p = String(t).split(':'); return Number(p[0]) * 60 + Number(p[1]); }
    /** 两个时点之间隔了几分钟（午休不算）。 */
    function minuteGap(a, b) {
        var x = minuteNo(a);
        var y = minuteNo(b);
        var lunch = (x <= 690 && y >= 780) ? 90 : 0;
        return y - x - lunch;
    }
    function extraOf(ev) { return (ev && ev.extra) || {}; }
    /** 题材层事件：题材爆发，强势聚集（涨速前排里同一主炒扎堆、常带高位股；10-10 加），急拉聚集（同题材核心股一分钟内一起急拉；10-16 加），
     *  大市值拉升（同一板块的千亿股成批拉升；10-15 加）。
     *  都按所属大类落泳道、按题材开行情段。 */
    function hugeCap(ev) { return ev.event_type === '大市值拉升'; }
    /** 自建题材库的两类（10-15）：小题材共振（题材核心股几只一起动）、暗线（名字、地域、国资这类属性一起拉升）。 */
    function themeLib(ev) { return ev.event_type === '小题材共振'; }
    function darkLine(ev) { return ev.event_type === '暗线'; }
    /** 启动跟进（10-15 S3）：出过卡的小题材之后一只只触板时再报，写「第几板」。 */
    function launchFollow(ev) { return ev.event_type === '启动跟进'; }
    /** 水下反弹：小题材共振出卡时这批股中位涨幅为负（不叫沉睡再起，不算新概念启动）。 */
    function underwater(ev) { return themeLib(ev) && extraOf(ev).shape === '水下'; }
    /** 盘中新催化（10-16 S3）：已经在泳道上动过的题材盘中挂上新的强催化（L2 new_catalyst.py），紫色、第一次出现时外圈闪几下。 */
    function newCatalyst(ev) { return ev.event_type === '新催化'; }
    /** 新概念启动（播报优先级的头一类）：不在水下的小题材共振，和它之后的启动跟进。 */
    function newLaunch(ev) { return (themeLib(ev) && !underwater(ev)) || launchFollow(ev); }
    function rankText(ev) {
        var r = extraOf(ev).ranks || [];
        var pool = extraOf(ev).pool === 'self' ? '核心池' : '';      // 自建题材数的是核心池（2026-11-25），免得被看成大方向第几个
        return r.length ? pool + '第' + r[0] + (r.length > 1 ? '～' + r[r.length - 1] : '') + '板' : '触板';
    }
    /** 启动跟进的题材名：自建题材前面带上泳道（「医药·医疗」），开盘啦同名概念照写。 */
    function followTheme(ev) {
        var theme = (ev.themes || []).slice(0, 1).join('');
        var lane = laneName(ev);
        return extraOf(ev).pool === 'self' && lane && lane !== '其他' && lane !== theme ? lane + '·' + theme : theme;
    }
    /** 大方向今天第几个涨停（L2 ``lane_board_rank``，一字板、连板都算）：「医药今天第 20 个」「医药今天已有 20 个」。 */
    function laneRankText(ev) {
        var x = extraOf(ev);
        return x.lane_n ? laneName(ev) + '今天' + (x.lane_in ? '第 ' : '已有 ') + x.lane_n + ' 个' : '';
    }
    function isMinor(ev) { return ev.event_type === '小幅异动'; }
    function themeLevel(ev) {
        return ev.event_type === '题材爆发' || ev.event_type === '强势聚集' || ev.event_type === '急拉聚集' || hugeCap(ev) || themeLib(ev) || darkLine(ev)
            || launchFollow(ev);
    }
    var NOVELTY_HEAD = {'全新': '新题材共振', '沉睡': '沉睡再起'};
    function firstBurst(ev) { return ev.event_type === '题材爆发' && (extraOf(ev).first_today || []).length > 0; }
    /**
     * 大类事件标题用的题材：优先取这一分钟达标股的主炒分布（和看涨速榜时数概念分布的做法一致）——第一名，
     * 加上只数不少于第一名一半的，最多 3 个（与后端 named_stocks.head_labels 同一规则）；没有分布时退回开盘啦题材名。
     */
    function headThemes(ev) {
        var dist = extraOf(ev).label_dist || [];
        if (dist.length) {
            return dist.slice(0, 3).filter(function (d) { return d[1] * 2 >= dist[0][1]; }).map(function (d) { return d[0]; });
        }
        return (ev.themes || []).slice(0, 2);
    }
    function distText(ev) {
        var dist = extraOf(ev).label_dist || [];
        return dist.length ? '主炒：' + dist.map(function (d) { return d[0] + ' ' + d[1]; }).join(' · ') : '';
    }
    function eventKey(ev) { return ev.minute_point + '#' + ev.event_no; }
    function isBj(code) { return String(code || '').indexOf('BJ.') === 0; }

    function rank(ev) {
        var i = RANK.indexOf(ev.event_type);
        return i < 0 ? RANK.length : i;
    }

    function color(ev) {
        var type = ev.event_type;
        if (type === '轮动') return QP.c('BLUE_PURPLE_DEFAULT');
        if (type === '北交所异动' || type === '北交封板' || type === '北交前排') return QP.c('BLUE_HEAVY');
        if (type === '苗头') return QP.c(ev.direction > 0 ? 'ORANGE_7' : 'GREEN_4');
        if (type === '小幅异动') return QP.c(ev.direction < 0 ? 'HEAT_DN_3' : 'HEAT_UP_3');
        if (type === '题材爆发' || type === '强势聚集' || type === '急拉聚集') return QP.c(ev.direction > 0 ? 'RED_HEAVY' : 'GREEN_HEAVY');
        if (hugeCap(ev)) return QP.c('RED_WINE_DARK');   // 千亿股集体拉升：酒红，和强势聚集、题材爆发区分开
        if (underwater(ev)) return QP.c('GREY_6');         // 水下反弹：灰，不抢眼
        if (themeLib(ev) || launchFollow(ev)) return QP.c('GOLD_DARK');   // 小题材共振、启动跟进：暗金
        if (darkLine(ev)) return QP.c('CYAN_HEAVY');      // 暗线：青色
        if (newCatalyst(ev)) return QP.c('PURPLE_9');     // 盘中新催化：紫，和泳道上的「新催」同色
        if (type === '开盘概览') return QP.c('GREY_PURPLE_6');
        if (type === '普涨普跌') return QP.c(ev.kind === '普跌' ? 'GREEN_7' : 'RED_7');
        if (type === '结束') return QP.c('GREY_5');
        var up = ev.direction > 0;
        if (type === '减弱') return QP.c(up ? 'RED_4' : 'GREEN_4');
        if (type === '大类启动') return QP.c(up ? 'RED_HEAVY' : 'GREEN_HEAVY');
        return QP.c(up ? 'RED_7' : 'GREEN_7');
    }

    /** 主标题的色调：tone 决定卡片主标题底色（CSS 类 itl-chip--up/down/rot/bj/flat）。 */
    function tone(ev) {
        var type = ev.event_type;
        if (type === '轮动') return 'rot';
        if (type === '北交所异动' || type === '北交封板' || type === '北交前排') return 'bj';
        if (type === '苗头') return ev.direction > 0 ? 'early-up' : 'early-down';
        if (type === '小幅异动') return ev.direction < 0 ? 'minor-down' : 'minor';
        if (type === '强势聚集' || type === '急拉聚集' || hugeCap(ev)) return 'burst-up';
        if (underwater(ev)) return 'theme-lib-weak';
        if (themeLib(ev)) return 'theme-lib';
        if (launchFollow(ev)) return 'theme-lib itl-chip--launch';
        if (darkLine(ev)) return 'dark-line';
        if (newCatalyst(ev)) return 'new-cat';
        if (type === '题材爆发') return (ev.direction > 0 ? 'burst-up' : 'burst-down') + (firstBurst(ev) ? ' itl-chip--burst-first' : '');
        if (type === '开盘概览') return 'flat';
        if (type === '普涨普跌') return ev.kind === '普跌' ? 'broad-down' : 'broad-up';
        if (type === '结束') return 'flat';
        return ev.direction > 0 ? 'up' : 'down';
    }

    /** 事件落在哪条大类泳道：大类事件看大类，跨大类轮动看去向，北交所事件落北交所。 */
    function laneOf(ev) {
        if (ev.level === 'board') return ev.sector || '北交所';
        if (ev.level !== 'sector') return null;
        if (ev.event_type === '轮动' && ev.to_sector && ev.kind !== '大类内') return ev.to_sector;
        return ev.sector;
    }

    function textBody(ev) {
        var head = String(ev.text || '').split('｜')[0];
        return head.indexOf('：') >= 0 ? head.slice(head.indexOf('：') + 1) : head;
    }

    /** 事件拿来和行情段对题材的名字：题材爆发取它爆发的那几个题材，其余大类事件取主炒分布靠前的（headThemes）。 */
    function identityThemes(ev) {
        return themeLevel(ev) ? (ev.themes || []).slice(0, 3) : headThemes(ev);
    }

    /**
     * 行情段（泳道上的一条色带）：某个大类里、同一方向、同一批题材从冒头到结束的一段。
     *   - 开一段：大类启动、苗头、题材爆发（题材爆发是题材层事件，按它所属的大类落到对应泳道）。
     *     起点就是事件那一分钟，色带名取这条事件的题材，所以分时图上的每个启动、爆发、苗头标签，
     *     正下方都有一条同名色带（或者落在一条已经在走的同题材色带里）。
     *   - 并进已有的段：同大类、同方向、题材有交集，且那一段还没安静超过 10 分钟。题材对不上就另开一段
     *     （10-10 用户：午前的风电苗头和午后的锂电池杀跌被连成一条"风电"色带，色带对不上标签）。
     *   - 扩散、加强、减弱是对大类整体说的：题材对不上时记在最近一段已启动的行情上，不另开。
     *   - 同题材又一次大类启动：上一段到前一分钟为止，另开一段。
     *     同一分钟同大类同方向的第二张大类启动（别的大类按主炒挪过来的卡，如 11-02 09:38 汽车、军工两张都挪到机器人）不算又一次，
     *     并进同一段（原先另开一段，和前一段叠成两层，泳道多出一行空白行）。
     *   - 「结束」事件只收此刻还在走的段（没收掉、离上次动静不超过 10 分钟）：先收最近一段已启动的，没有就收最近一段带大类层
     *     事件的（只有扩散、加强的段），都没有就不接到任何色带上（11-30 起；原先不看安静多久，14:08 消费电子的结束接到 11:06
     *     大类启动那段上，把它从 11:16 拉到 14:08，多画 82 分钟）。
     *   - 结束时间取段内事件引用的题材段（题材爆发按概念代码找它所在的题材段）最晚结束时间、最后一条事件、「结束」事件三者中最晚的。
     * confirmed = 段里有过大类启动或题材爆发（色带用深色）；只有苗头的段用浅色并标「苗头」。
     * 小幅异动自成一段（minor，浅红橙色带、打压浅绿，不和大事件的段合并）：从开段那一分钟画到收尾记录（data.minor_ends 里
     * 同大类、同方向名、同动作、开段分钟对得上的那一条的 extra.run_last）；这个方向最近一段还没收尾的画到数据里最后一分钟。
     * 泳道（ep.lane，10-16 用户定）：按事件那批股的主炒（开盘啦一级概念）定，服务端给每条事件标好 ev.lane（L3 lane_map）。
     * 同大类里主炒不同的事件不并进同一段（军工的加强不接到通信那一段上）；看不出主炒的事件（轮动、没有题材的结束）不限泳道，
     * 跟着所在大类的段走。整段都看不出主炒时：大类名本身是泳道名的（医药、金融…）用它，否则进「其他」。
     * 段名（泳道里按段名分行，见 timeline_chart.laneSlots）由 nameEpisodes 统一：「X」和「X概念」写成开盘啦原名「X概念」；
     * 没有题材名的段借同泳道最近一段的题材名，不再拿大类名当段名（11-02 机器人泳道又出现「机器人」「机器人概念」两行）。
     */
    function buildEpisodes(data) {
        var segs = data.segments || [];
        var segEnd = {};
        segs.forEach(function (s) { segEnd[s.seg_id] = s.end_minute || s.last_minute; });
        var axisPos = {};
        (data.axis || []).forEach(function (t, i) { axisPos[t] = i; });
        var episodes = [];
        function create(sector, direction, t, lane) {
            var ep = {id: sector + '|' + direction + '|' + t + '|' + episodes.length, sector: sector, direction: direction,
                      lane: lane || null, start: t, end: t, themes: [], match: [], events: [], weakAt: null, closed: false,
                      confirmed: false, launched: false};
            episodes.push(ep);
            return ep;
        }
        /** 这个大类这个方向上还在走的段（没被收掉、离上次动静不超过 10 分钟），按开始时间从早到晚；给了泳道只要同泳道或还没定泳道的。 */
        function live(sector, direction, t, lane) {
            return episodes.filter(function (ep) {
                return !ep.minor && ep.sector === sector && ep.direction === direction && !ep.closed
                    && minuteGap(ep.end, t) <= EPISODE_IDLE_MINUTES && (!lane || !ep.lane || ep.lane === lane);
            });
        }
        function burstEnd(ev) {
            var codes = extraOf(ev).concepts || [];
            var end = ev.minute_point;
            segs.forEach(function (s) {
                var last = s.end_minute || s.last_minute;
                if (codes.indexOf(s.concept_code) >= 0 && s.direction === ev.direction
                        && s.start_minute <= ev.minute_point && ev.minute_point <= last && last > end) end = last;
            });
            return end;
        }
        var minorRuns = {};   // 大类|方向名|动作 → 这一天开过的小段，按开段先后
        (data.events || []).forEach(function (ev) {
            var type = ev.event_type;
            if (isMinor(ev)) {
                var mep = create(ev.sector, ev.direction, ev.minute_point, ev.lane);
                mep.minor = true;
                mep.themes = mep.match = (ev.themes || []).slice(0, 1);
                mep.events.push(ev);
                var runKey = ev.sector + '|' + mep.themes[0] + '|' + (ev.direction < 0 ? -1 : 1);
                (minorRuns[runKey] = minorRuns[runKey] || []).push(mep);
                return;
            }
            var burst = themeLevel(ev);
            if (ev.level !== 'sector' && !burst) return;
            var t = ev.minute_point;
            if (type === '轮动') {
                ((ev.extra && ev.extra.consumes) || []).forEach(function (c) {
                    if (c[0] !== '大类启动') return;
                    var running = live(c[1], c[2], t);
                    var started = running[running.length - 1] || create(c[1], c[2], t);
                    started.events.push(ev);
                    started.confirmed = started.launched = true;
                    started.launchAt = t;
                    if (t > started.end) started.end = t;
                });
                return;
            }
            if (!ev.sector || !ev.direction) return;
            var mine = episodes.filter(function (e) { return !e.minor && e.sector === ev.sector && e.direction === ev.direction; });
            if (type === '结束') {
                // 「结束」事件是大类层对这一轮行情的正式收尾，只收此刻还在走的段（没收掉、离上次动静不超过 10 分钟，口径同 live）：
                // 先取最近一段已启动的，没有就取最近一段带大类层事件的（只有扩散、加强的段），都没有就不接到任何色带上
                // （结束事件照旧留在事件流里）。11-30 用户反馈：原先不看段多久没动静，14:08 消费电子的结束本该收 14:05 扩散开的那段，
                // 却接到 11:06 大类启动那段上，把它从 11:16 拉到 14:08，泳道上多画 82 分钟
                var opened = mine.filter(function (e) { return !e.closed && minuteGap(e.end, t) <= EPISODE_IDLE_MINUTES; });
                var last = opened.filter(function (e) { return e.launched; }).pop()
                    || opened.filter(function (e) { return e.events.some(function (x) { return x.level === 'sector'; }); }).pop();
                if (last) { last.events.push(ev); last.end = t; last.closed = true; }
                return;
            }
            var names = identityThemes(ev);
            var opener = type === '大类启动' || type === '苗头' || burst;
            // 开段的事件只找同泳道的段；扩散、加强、减弱是对大类整体说的，先找同泳道的，没有再按原来的规则接到同大类的段上
            // （它们的主炒分布常常只有两三只、不代表这段行情换了泳道）
            var running = live(ev.sector, ev.direction, t, opener ? ev.lane : null);
            var sameLane = running.filter(function (e) { return !ev.lane || !e.lane || e.lane === ev.lane; });
            var nameHit = function (e) {
                return !e.match.length || !names.length || names.some(function (n) { return e.match.indexOf(n) >= 0; });
            };
            var launchedIn = function (list) { return list.filter(function (e) { return e.launched; }).pop(); };
            var ep = sameLane.filter(nameHit).pop() || (opener ? null : running.filter(nameHit).pop()) || null;
            if (!ep && !opener) {
                ep = launchedIn(sameLane) || launchedIn(running) || sameLane[sameLane.length - 1] || running[running.length - 1] || null;
            }
            if (ep && type === '大类启动' && ep.launched && ep.launchAt !== t) {
                var before = (data.axis || [])[axisPos[t] - 1];
                if (before && before >= ep.start && before < ep.end) ep.end = before;
                ep.closed = true;
                ep = null;
            }
            if (!ep) ep = create(ev.sector, ev.direction, t, ev.lane);
            if (!ep.lane && ev.lane) ep.lane = ev.lane;
            ep.events.push(ev);
            if (type !== '苗头') ep.confirmed = true;
            if (type === '大类启动') { ep.launched = true; ep.launchAt = t; }
            if (!ep.match.length) ep.match = names.slice();
            if (!ep.themes.length && names.length) ep.themes = names.slice(0, 2);
            if (type === '减弱' && !ep.weakAt) ep.weakAt = t;
            if (type === '加强' || type === '扩散' || burst) ep.weakAt = null;
            (ev.seg_ids || []).forEach(function (id) { if (segEnd[id] && segEnd[id] > ep.end) ep.end = segEnd[id]; });
            if (burst && burstEnd(ev) > ep.end) ep.end = burstEnd(ev);
            if (t > ep.end) ep.end = t;
        });
        // 同一个方向一天会开好几段小段：收尾记录带着它那一段的开段分钟（run_start），按它收对那一段；对不上（老数据没有
        // run_start、或实盘和重算差一分钟）就收开在 run_last 之前、还没收尾的最近一段。10-12 收盘后重算出 96 段，
        // 原先每个方向只记最近一段，更早的段收不到尾、全画到收盘，一个大类排出四十行
        (data.minor_ends || []).forEach(function (end) {
            var open = (minorRuns[end.sector + '|' + (end.themes || [])[0] + '|' + (end.direction < 0 ? -1 : 1)] || [])
                .filter(function (r) { return !r.closed; });
            var x = extraOf(end);
            if (!x.run_last) return;
            var mep = open.filter(function (r) { return r.start === x.run_start; })[0]
                || open.filter(function (r) { return r.start <= x.run_last; }).pop();
            if (!mep) return;
            mep.end = x.run_last;
            mep.closed = true;
        });
        // 没有收尾记录的小段：只有这个方向最近开的那一段可能还在走（下面画到最后一分钟）；更早的只画开段那一分钟
        Object.keys(minorRuns).forEach(function (key) {
            minorRuns[key].slice(0, -1).forEach(function (r) { r.closed = true; });
        });
        var lastMinute = (data.minutes || []).length ? data.minutes[data.minutes.length - 1].minute_point : null;
        var laneNames = data.lanes || [];
        episodes.forEach(function (ep) {
            if (!ep.lane) ep.lane = laneNames.indexOf(ep.sector) >= 0 ? ep.sector : OTHER_LANE;
            if (ep.minor && !ep.closed && lastMinute && lastMinute > ep.end) ep.end = lastMinute;
        });
        nameEpisodes(episodes);
        return episodes;
    }

    /** 两段之间隔了几分钟，有重叠为 0。 */
    function episodeGap(a, b) {
        return Math.max(0, minuteGap(a.end, b.start), minuteGap(b.end, a.start));
    }

    /**
     * 定段名（ep.label 色带后面写的、ep.short 泳道里分行用的）：
     *   - 「X」和「X概念」是同一个题材：都写开盘啦原名「X概念」（10-19 概念库主炒名一度去掉「概念」二字，机器人泳道分成两行）；
     *   - 没有题材名的段（轮动吃掉的大类启动、看不出主炒的扩散减弱另开的段）借同泳道离它最近的一段的题材名，同方向优先：
     *     原先退回写大类名，大类名和开盘啦概念名不一样的泳道（机器人 / 机器人概念）就多出一行（10-28、10-30、11-02 砸机器人的轮动）；
     *     泳道里没有带题材名的段才写大类名。「其他」泳道里题材五花八门，不借，照旧写「其他」。
     */
    function nameEpisodes(episodes) {
        var seen = {};
        episodes.forEach(function (ep) { ep.themes.forEach(function (n) { seen[n] = true; }); });
        episodes.forEach(function (ep) {
            ep.themes = ep.themes.map(function (n) { return seen[n + '概念'] ? n + '概念' : n; })
                .filter(function (n, i, list) { return list.indexOf(n) === i; });
        });
        var named = episodes.filter(function (ep) { return ep.themes.length; });
        episodes.forEach(function (ep) {
            if (ep.themes.length || ep.lane === OTHER_LANE) return;
            var donor = named.filter(function (x) { return x.lane === ep.lane; }).sort(function (a, b) {
                return ((a.direction !== ep.direction) - (b.direction !== ep.direction))
                    || (episodeGap(a, ep) - episodeGap(b, ep)) || (minuteNo(a.start) - minuteNo(b.start));
            })[0];
            if (donor) ep.themes = donor.themes.slice(0, 1);
        });
        episodes.forEach(function (ep) {
            ep.label = ep.themes.length ? ep.themes.join('、') : ep.lane;
            ep.short = ep.themes.length ? ep.themes[0] : ep.lane;
        });
    }

    /** 事件所在大类行情段（没有返回 null）。 */
    function episodeOf(ev, episodes) {
        for (var i = 0; i < episodes.length; i++) {
            if (episodes[i].events.indexOf(ev) >= 0) return episodes[i];
        }
        return null;
    }

    /** 主标题：具体题材 + 方向（大类事件）；轮动写去向；北交所写个股或集体异动；普涨普跌、开盘概览写原文。 */
    function headline(ev, episodes) {
        var type = ev.event_type;
        if (ev.level === 'sector' && type !== '轮动') {
            var themes = headThemes(ev);
            if (!themes.length) {
                var ep = episodeOf(ev, episodes || []);
                themes = ep && ep.themes.length ? ep.themes : [ev.sector];
            }
            return themes.join('、') + ' ' + moveWord(ev);
        }
        if (type === '轮动') return textBody(ev).replace(/（[^（）]*）$/, '');
        if (type === '北交前排' || type === '北交封板') {
            var s = (ev.stocks || [])[0];
            return s ? s.name + ' ' + pctText(s.pct_day) : textBody(ev);
        }
        if (type === '北交所异动') return '北交所集体' + dirWord(ev.direction);
        if (type === '强势聚集') return (ev.themes || []).slice(0, 2).join('、') + ' 异动拉升';
        if (type === '急拉聚集') return (ev.themes || []).slice(0, 1).join('') + ' 急拉';
        if (hugeCap(ev)) return (ev.themes || []).slice(0, 1).join('') + ' 大市值' + (ev.kind || '拉升');
        // 卡片区一行是"标题 + 类型名"，标题里不再带"小题材共振""暗线"，免得重复
        if (underwater(ev)) return (ev.themes || []).slice(0, 1).join('') + ' 水下反弹';
        if (themeLib(ev)) return (ev.themes || []).slice(0, 1).join('') + ' ' + (NOVELTY_HEAD[extraOf(ev).novelty] || '共振');
        if (launchFollow(ev)) return followTheme(ev) + ' ' + rankText(ev);
        if (darkLine(ev)) return (ev.themes || []).slice(0, 1).join('');
        if (newCatalyst(ev)) return (ev.themes || []).slice(0, 3).join('、') + ' 新催化';
        if (type === '小幅异动') return (ev.themes || []).slice(0, 1).join('') + ' '
            + (ev.direction < 0 ? (MINOR_DOWN[downShape(ev)] || '小幅下跌') : '小幅拉升');
        if (type === '题材爆发') return (ev.themes || []).slice(0, 2).join('、') + ' ' + (ev.direction < 0 ? downWord(ev) : (ev.kind || '爆发'));
        if (type === '普涨普跌') return ev.kind || textBody(ev);
        if (type === '开盘概览') return '开盘概览';
        return textBody(ev);
    }

    /** 淡标签里写的归属：事件的泳道（主炒对应的开盘啦一级概念），看不出主炒的写大类。 */
    function laneName(ev) { return ev.lane || ev.sector; }

    /** 旁边的淡标签：泳道 + 事件类型，或补充说明。 */
    function sideTag(ev) {
        var type = ev.event_type;
        if (ev.level === 'sector' && type !== '轮动') {
            var prefix = (ev.extra && ev.extra.prefix) || '';
            return prefix + laneName(ev) + ' · ' + type;
        }
        if (type === '轮动') return ev.kind === '大类内' ? (ev.sector + '内轮动') : '跨大类轮动';
        if (type === '北交前排') return /逼近封板/.test(ev.text || '') ? '北交前排 · 逼近封板' : '北交前排';
        if (type === '北交封板') return '北交封板';
        if (type === '小幅异动') return laneName(ev) + ' · 小幅异动';
        if (newCatalyst(ev)) return '在动的题材盘中挂上新消息';
        if (hugeCap(ev)) return laneName(ev) + ' · 千亿股集体' + (ev.kind || '拉升');
        if (themeLib(ev)) {
            var x = extraOf(ev);
            return laneName(ev) + ' · 核心 ' + x.core_n + ' 只动了 ' + x.hit_n + ' 只' + (x.shape === '强' ? ' · 红盘近日内新高' : '')
                + (x.round ? ' · ' + x.round + ' 那一轮的股' : (x.last_round ? ' · 上一轮 ' + x.last_round : ''));
        }
        if (launchFollow(ev)) {
            var f = extraOf(ev);
            var laneRank = laneRankText(ev);
            return laneName(ev) + ' · 启动跟进 · ' + String(f.card_minute || '').slice(0, 5) + ' 出卡' + (f.others_n ? ' · 同批 ' + f.others_n + ' 只里 '
                + f.still_n + ' 只还在走' : '') + (laneRank ? ' · ' + laneRank : '');
        }
        if (darkLine(ev)) return '暗线 · ' + extraOf(ev).hit_n + ' 只一起拉升 · ' + extraOf(ev).strong_n + ' 只涨超 7%';
        if (type === '强势聚集') return laneName(ev) + ' · 强势聚集' + ((extraOf(ev).leaders || []).length ? ' · 高位股带队' : '');
        if (type === '急拉聚集') return laneName(ev) + ' · 急拉聚集（1 分钟）';
        if (type === '题材爆发') return laneName(ev) + ' · 题材' + (ev.kind || '爆发') + (firstBurst(ev) ? ' · 当天首次' : '');
        if (type === '北交所异动') {
            var m = /(\d+) 只 5 分钟达标，占全市场\S*达标 (\d+%)/.exec(ev.text || '');
            return m ? m[1] + ' 只 · 占 ' + m[2] : '北交所异动';
        }
        if (type === '普涨普跌') return textBody(ev).replace(/^全市场 /, '');
        return type;
    }

    /** 主标题下面那一行：多出来的题材、北交前排的理由、开盘概览的内容。 */
    function subLine(ev) {
        var type = ev.event_type;
        if (type === '北交前排' || type === '北交封板') {
            var m = /（([^（）]*)）\s*$/.exec(textBody(ev));
            return m ? m[1] : '';
        }
        if (type === '苗头') return '还没到大类启动的门槛：达标家数短时间翻倍、模型已点名';
        if (type === '强势聚集' || type === '急拉聚集' || type === '小幅异动' || hugeCap(ev)) return String(ev.text || '').split('｜')[1] || '';
        if (themeLib(ev)) {
            var lib = extraOf(ev);
            return [(lib.parallel || []).length ? '并行题材：' + lib.parallel.slice(0, 3).join('、') : '',
                    (lib.idle || []).length ? '核心里还没动：' + lib.idle.join('、') : ''].filter(Boolean).join('；');
        }
        if (darkLine(ev)) return '不属于这一分钟正在动的产业题材';
        if (launchFollow(ev)) {
            var lf = extraOf(ev);
            var boards = (lf.new_boards || []).map(function (b) { return b.name + (b.sealed ? '涨停' : '触板'); }).join('、');
            return [boards, (lf.broken || []).length ? '炸板：' + lf.broken.join('、') : ''].filter(Boolean).join('；');
        }
        if (type === '题材爆发') {
            return [String(ev.text || '').split('｜')[1] || '', distText(ev)].filter(Boolean).join('；');
        }
        if (ev.level === 'sector' && type !== '轮动') {
            var modelNames = extraOf(ev).model_names || [];
            return [distText(ev), modelNames.length ? '解读为：' + modelNames.join('、') : ''].filter(Boolean).join('；');
        }
        // 开盘概览（2026-11-04 起）是一段话：今天什么盘、情绪、主线、强弱；更早的行写的是启动过的方向清单
        if (type === '开盘概览') return extraOf(ev).overview ? String(ev.text || '') : (ev.themes || []).join('、');
        return '';
    }

    function pctSpan(v) {
        return '<span class="' + (v > 0 ? 'itl-up' : v < 0 ? 'itl-down' : '') + '">' + pctText(v) + '</span>';
    }

    /**
     * 异动卡片的前排行（10-12 用户定）：这批达标股的只数与当日涨幅中位（看得出是真拉还是水下反弹），
     * 已涨停或大涨（20cm ≥15%、10cm ≥8%）的前排，同主炒此刻涨停几只（涨停还少时前排最值得看，首板窗口），20cm 领先单独点出。
     * 打压方向（10-12 晚）：领跌（跌停或大跌）与板内跌停只数，没有首板与 20cm 领先。
     */
    function frontLine(ev) {
        var f = extraOf(ev).front;
        if (!f) return '';
        var up = f.direction !== -1;
        var parts = ['达标 ' + f.n + ' 只 · 涨幅中位 ' + pctSpan(f.median_pct)];
        if ((f.stocks || []).length) {
            parts.push((up ? '前排 ' : '领跌 ') + f.stocks.map(function (s) {
                return esc(s.name) + ' ' + pctSpan(s.pct_day) + (s.cm === 20 ? ' 20cm' : '') + (s.zt ? ' 封' : '');
            }).join('、'));
        }
        parts.push(up ? '板内涨停 ' + f.zt_n + ' 只' + (f.zt_n === 0 ? '（首板未出）' : '') : '板内跌停 ' + f.zt_n + ' 只');
        if (f.lead_20cm) parts.push('<b>20cm 领先</b>');
        return '<div class="itl-ev__front">' + parts.join('｜') + '</div>';
    }

    /**
     * 近期催化分布：这批达标股的近期催化（与看盘表"近期催化"列同口径）按只数排，写播报简称、悬停看正式名称；
     * 第一名够"重点方向"（占同批一半以上或 8 只以上，后端判定）时加粗并标出，语音也只播这种。
     */
    function catalystLine(ev) {
        var dist = extraOf(ev).catalyst_dist || [];
        if (!dist.length) return '';
        var hit = extraOf(ev).catalyst_focus;
        var items = dist.map(function (d, i) {
            var text = esc(d[2] || d[0]) + ' ' + d[1];
            var tip = ' title="' + esc(d[0]) + '"';
            return hit && i === 0 ? '<b' + tip + '>' + text + '（重点方向）</b>' : '<span' + tip + '>' + text + '</span>';
        });
        return '<div class="itl-ev__cat">近期催化：' + items.join(' · ') + '</div>';
    }

    /**
     * 题材关联催化（10-16 S3）：小题材共振出卡那一刻这个题材还有效的强催化（新的在前，最多 3 条；题材本身没有时是上级的一条），
     * 启动跟进卡沿用出卡时那一份的前两条。点一行弹出这个题材在这一分钟的催化卡（timeline_catalysts.js，与卡片区、泳道同一张）。
     * 后端算过（extra 里有 catalysts）却一条都没有的小题材共振写"近期无催化"——多半是盘面轮动，不是消息驱动。
     */
    function themeCatalystLine(ev, data) {
        if (!themeLib(ev) && !launchFollow(ev) && !newCatalyst(ev)) return '';
        var x = extraOf(ev);
        if (!Array.isArray(x.catalysts)) return '';
        if (!x.catalysts.length) return themeLib(ev) ? '<div class="itl-ev__tcat is-none">近期无催化</div>' : '';
        var tradeDate = data.trade_date || ev.trade_date || '';
        var cat = window.IntradayTimelineCatalysts;
        var name = (ev.themes || [])[0] || '';
        var ids = x.theme_ids || (x.theme_id ? [x.theme_id] : []);
        var attrs = cat && ids.length
            ? cat.popAttrs({title: name, ids: ids, names: (ev.themes || []).slice()}, {tradeDate: tradeDate, minute: ev.minute_point}) : '';
        var rows = x.catalysts.map(function (c) {
            var when = cat && c.published_at ? cat.shortWhen(c.published_at, tradeDate) + ' ' + String(c.at || '').slice(6) : c.at;
            return '<div class="itl-ev__tcat-row"' + attrs + ' role="button" tabindex="0" title="' + esc(c.why ? '理由：' + c.why : '') + '">'
                + '<span class="itl-ev__tcat-when">' + esc(when) + '</span>'
                + (c.via ? '<span class="itl-ev__tcat-via">上级「' + esc(c.via) + '」</span>' : '') + esc(c.title) + '</div>'
                + (newCatalyst(ev) && c.why ? '<div class="itl-ev__tcat-why">理由：' + esc(c.why) + '</div>' : '');
        }).join('');
        return '<div class="itl-ev__tcat">' + rows + '</div>';
    }

    /** 关联催化的标签：有催化未响应（红）、盘中新消息（橙），写在卡片标题行最后。 */
    function catalystTag(ev) {
        var tag = (themeLib(ev) && !underwater(ev)) ? extraOf(ev).catalyst_tag : null;
        return tag ? '<span class="itl-ev__ctag' + (tag === '盘中新消息' ? ' is-live' : '') + '">' + esc(tag) + '</span>' : '';
    }

    function stockChip(s) {
        var tags = (s.tags || []).map(function (tag) {
            var cls = tag === '涨停' ? 'itl-tag--zt' : tag === '跌停' ? 'itl-tag--dt'
                : tag === '北交前排' ? 'itl-tag--bj' : tag === '大市值' ? 'itl-tag--big' : (tag === '千亿市值' || tag === '5000亿市值' || tag === '万亿市值') ? 'itl-tag--huge'
                : (tag === '大涨' || tag === '逼近涨停') ? 'itl-tag--surge' : tag === '20cm领涨' ? 'itl-tag--lead'
                : (tag === '大跌' || tag === '逼近跌停') ? 'itl-tag--plunge' : (tag === '昨涨停' || tag === '前日涨停') ? 'itl-tag--recent' : '';
            return '<span class="itl-tag ' + cls + '">' + esc(tag) + '</span>';
        }).join('');
        var pct = s.pct_day == null ? '' : '<span class="itl-stk__pct ' + (s.pct_day > 0 ? 'itl-up' : s.pct_day < 0 ? 'itl-down' : '')
            + '">' + pctText(s.pct_day) + '</span>';
        var nameColor = window.QP_SU && QP_SU.nameColor ? QP_SU.nameColor(s.code) : '';
        return '<span class="itl-stk"><span class="stock-name-link itl-stk__name" data-stock-code="' + esc(s.code)
            + '" data-stock-name="' + esc(s.name) + '" data-stock-market="A"'
            + (nameColor ? ' style="color:' + nameColor + '"' : '') + '>' + esc(s.name) + '</span>' + pct + tags + '</span>';
    }

    function stockChips(stocks) {
        var list = (stocks || []).filter(function (s) { return s && typeof s === 'object' && s.code; });
        return list.length ? '<div class="itl-ev__stocks">' + list.map(stockChip).join('') + '</div>' : '';
    }

    /**
     * 点卡片展开个股的查询条件：方向与分钟取事件本身，点名个股一并带上保证在列。
     *   - 大类事件、北交前排：事件引用的题材段的概念代码；
     *   - 「结束」事件：这段大类行情里各事件引用过的题材，在结束那一分钟还剩的达标股；
     *   - 轮动：拉升那一侧（有引用题材段就用题材段，否则用去向大类）；
     *   - 北交所异动：北交所大类；普涨普跌：这一分钟全部达标股；开盘概览：全部达标股（11-04 以前的行：列出的第一个方向所在大类）。
     */
    function stockQuery(ev, data) {
        var type = ev.event_type;
        var include = (ev.stocks || []).map(function (s) { return s.code; }).filter(Boolean);
        var direction = ev.direction || (ev.kind === '普跌' ? -1 : 1);
        var base = {minute: ev.minute_point, direction: direction, include: include,
                    title: headline(ev, data._episodes)};
        var segById = {};
        (data.segments || []).forEach(function (s) { segById[s.seg_id] = s; });
        var codesOf = function (ids) {
            return Array.from(new Set((ids || []).map(function (id) { return segById[id] && segById[id].concept_code; })
                .filter(Boolean)));
        };
        if (type === '普涨普跌') return Object.assign(base, {all: true});
        if (themeLevel(ev) && (extraOf(ev).concepts || []).length) return Object.assign(base, {concepts: extraOf(ev).concepts});
        if (type === '北交所异动') return Object.assign(base, {sector: '北交所'});
        if (type === '开盘概览') {
            var first = String((ev.themes || [])[0] || '').split('·');
            if (first.length < 2) return Object.assign(base, {all: true});
            return Object.assign(base, {sector: first[0], direction: first[1] === '打压' ? -1 : 1});
        }
        if (type === '结束') {
            var ep = episodeOf(ev, data._episodes || []);
            var ids = [];
            (ep ? ep.events : [ev]).forEach(function (e) { ids = ids.concat(e.seg_ids || []); });
            var codes = codesOf(ids);
            return codes.length ? Object.assign(base, {concepts: codes}) : Object.assign(base, {sector: ev.sector});
        }
        if ((extraOf(ev).members || []).length) return Object.assign(base, {members: extraOf(ev).members});
        var own = codesOf(ev.seg_ids);
        if (own.length) return Object.assign(base, {concepts: own});
        if (type === '轮动') return Object.assign(base, {direction: 1, sector: ev.to_sector || ev.sector});
        if (type === '北交前排' || type === '北交封板') return Object.assign(base, {sector: '北交所'});
        return Object.assign(base, {sector: ev.sector});
    }

    /**
     * 点泳道色带上没有事件的位置：列这段行情的题材在那一分钟的达标股（看一段行情中途怎么变化）。
     * 题材取段内各事件引用过的、和这段同方向的题材段，爆发题材，以及大类事件对上的开盘啦概念（色带上写的名字就是它）；
     * 一个都没有就按大类列。轮动事件引用的是被拉那一侧的题材段，并进打压段时按方向滤掉
     * （10-21 用户：点机器人打压的色带，右下列出的是军工、芯片）。
     */
    function episodeQuery(ep, data, t) {
        var segById = {};
        (data.segments || []).forEach(function (s) { segById[s.seg_id] = s; });
        var codes = [];
        ep.events.forEach(function (ev) {
            (ev.seg_ids || []).forEach(function (id) {
                var seg = segById[id];
                if (seg && (seg.direction == null || seg.direction === ep.direction)) codes.push(seg.concept_code);
            });
            if (themeLevel(ev)) codes = codes.concat(extraOf(ev).concepts || []);
            else if (ev.level === 'sector' && ev.event_type !== '轮动' && ev.direction === ep.direction) {
                codes = codes.concat((ev.concepts || []).map(function (c) { return c.code; }));
            }
        });
        codes = Array.from(new Set(codes.filter(Boolean)));
        var base = {minute: t, direction: ep.direction, include: [],
                    title: ep.label + ' ' + dirWord(ep.direction)};
        return codes.length ? Object.assign(base, {concepts: codes}) : Object.assign(base, {sector: ep.sector});
    }

    /** 生成时刻（时分秒）：服务端给的 produced_time，没有就用分钟节点。 */
    function producedText(row, fallback) {
        return String((row && row.produced_time) || fallback || '').slice(0, 8);
    }

    /** 演练时卡片右下角的「耗时 · 费用」（没调模型的分钟、非演练返回空串）。 */
    function costTag(data, seconds, yuan) {
        if (!data || !data.drill || yuan == null) return '';
        var y = Number(yuan);
        return '<span class="itl-cost">' + (seconds != null ? Number(seconds).toFixed(1) + '秒 · ' : '')
            + '¥' + (y >= 0.1 ? y.toFixed(2) : y.toFixed(4)) + '</span>';
    }

    function minuteRow(data, t) {
        if (!data._minuteByT) {
            data._minuteByT = {};
            (data.minutes || []).forEach(function (m) { data._minuteByT[m.minute_point] = m; });
        }
        return data._minuteByT[t] || null;
    }

    /** 小幅异动：灰底一两行的小卡片（时刻 · 题材小幅拉升 · 一句计数），下一行最多两只个股。 */
    function minorCard(ev, opts) {
        return '<div class="itl-ev itl-ev--minor' + (opts.active ? ' itl-ev--active' : '') + (opts.focus ? ' itl-ev--focus' : '')
            + '" data-itl-minute="' + esc(ev.minute_point) + '" data-anchored-minute="' + hhmm(ev.minute_point)
            + '" data-itl-ev="' + esc(eventKey(ev)) + '" role="button" tabindex="0" style="--itl-ev-color:' + color(ev) + '">'
            + '<div class="itl-ev__head"><span class="itl-ev__time" title="生成时刻（这一分钟的解读写出的时刻）">'
            + producedText(ev, ev.minute_point) + '</span>'
            + '<span class="itl-chip itl-chip--' + tone(ev) + '">' + esc(headline(ev)) + '</span>'
            + '<span class="itl-ev__minor-note">' + esc(subLine(ev)) + '</span></div>'
            + stockChips(ev.stocks) + '</div>';
    }

    /** 主标题文字；小题材共振的题材名可以点，弹出题材卡片（timeline_theme_card.js）。 */
    function chipText(ev, data) {
        var text = esc(headline(ev, data._episodes));
        var themeId = extraOf(ev).theme_id;
        if (!(themeLib(ev) || launchFollow(ev)) || !themeId || !(ev.themes || []).length) return text;
        var name = esc(ev.themes[0]);
        return '<span class="itl-ev__theme-link" data-itl-theme-card="' + esc(themeId) + '" data-itl-theme-date="'
            + esc(data.trade_date || ev.trade_date || '') + '" title="点开看题材卡片" role="button" tabindex="0">' + name + '</span>'
            + text.slice(name.length);
    }

    function eventCard(ev, data, opts) {
        opts = opts || {};
        if (isMinor(ev)) return minorCard(ev, opts);
        if (window.IntradayTimelineLaunch && window.IntradayTimelineLaunch.owns(ev)) return window.IntradayTimelineLaunch.render(ev, data, opts);
        var sub = subLine(ev);
        var actions = (ev.board_actions || []).length
            ? '<div class="itl-ev__actions">' + esc(ev.board_actions.join('、')) + '</div>' : '';
        var key = eventKey(ev);
        var row = minuteRow(data, ev.minute_point);
        var cost = row ? costTag(data, row.model_seconds, row.yuan) : '';
        var glow = opts.glow != null ? ' itl-ev--glow' : '';
        var breath = opts.breath ? ' itl-sa--breath' : '';    // 它名下有正在呼吸的个股卡（timeline_stock_alerts.directionKeys）
        return '<div class="itl-ev' + (opts.active ? ' itl-ev--active' : '') + (opts.focus ? ' itl-ev--focus' : '') + breath
            + (newLaunch(ev) ? ' itl-ev--launch' : '') + (newCatalyst(ev) ? ' itl-ev--catalyst' : '') + glow
            + '" data-itl-minute="' + esc(ev.minute_point) + '" data-anchored-minute="' + hhmm(ev.minute_point)
            + '" data-itl-ev="' + esc(key)
            + '" role="button" tabindex="0" style="--itl-ev-color:' + color(ev)
            + (glow ? ';animation-delay:-' + Math.round(opts.glow) + 'ms' : '') + '">'
            + '<div class="itl-ev__head"><span class="itl-ev__time" title="生成时刻（这一分钟的解读写出的时刻）">'
            + producedText(ev, ev.minute_point) + '</span>'
            + '<span class="itl-chip itl-chip--' + tone(ev) + '">' + chipText(ev, data) + '</span>'
            + '<span class="itl-ev__tag">' + esc(sideTag(ev)) + '</span>' + catalystTag(ev) + '</div>'
            + (sub ? '<div class="itl-ev__sub">' + esc(sub) + '</div>' : '')
            + (window.IntradayTimelineFlash ? window.IntradayTimelineFlash.badgeHtml(ev, data) : '')
            + frontLine(ev) + catalystLine(ev) + themeCatalystLine(ev, data)
            + actions + stockChips(ev.stocks)
            + (cost ? '<div class="itl-ev__foot" title="这一分钟模型解读的用时与折合费用">' + cost + '</div>' : '')
            + (window.IntradayTimelineAttrib ? window.IntradayTimelineAttrib.cardFor(ev, data, opts) : '') + '</div>';
    }

    /** 事件流：个股题材事件、量能与题材资金事件（timeline_watch.js）、快讯（timeline_flash.js）、个股卡（timeline_stock_alerts.js）
     *  按时间混排，新的在上；同一分钟里个股卡、快讯、量能与资金排在上面。 */
    /**
     * 新概念启动、盘中新催化的卡第一次出现时外圈缓缓闪几下（10-15 用户定：出来时显眼一点，其他卡不闪；新催化 10-16 加，紫色）。按交易日记下每张卡第一次出现的时刻；
     * 第一次画这一天时已有的卡只记下不闪（打开历史日不会满屏闪）；闪的这几秒里事件流重画（演练每步、轮询），用负的动画延迟接着闪。
     */
    var GLOW_MS = 7200;
    var glowSeen = {};
    function glowDelays(data) {
        var date = data.trade_date || '';
        var keys = (data.events || []).filter(function (ev) { return newLaunch(ev) || newCatalyst(ev); }).map(eventKey);
        var now = Date.now();
        var seen = glowSeen[date];
        if (!seen) {
            seen = glowSeen[date] = {};
            keys.forEach(function (k) { seen[k] = 0; });
            return {};
        }
        var out = {};
        keys.forEach(function (k) {
            if (!(k in seen)) seen[k] = now;
            if (seen[k] && now - seen[k] < GLOW_MS) out[k] = now - seen[k];
        });
        return out;
    }

    function renderStream(container, data, selectedMinute, focusKey) {
        var glow = glowDelays(data);
        var breath = window.IntradayTimelineStockAlerts ? window.IntradayTimelineStockAlerts.directionKeys(data) : {};
        var items = (data.events || []).map(function (ev, i) {
            var key = eventKey(ev);
            return {t: ev.minute_point, seq: i,
                    html: eventCard(ev, data, {active: ev.minute_point === selectedMinute, focus: key === focusKey,
                                               glow: key in glow ? glow[key] : null, breath: key in breath})};
        });
        if (window.IntradayTimelineWatch) items = items.concat(window.IntradayTimelineWatch.streamEntries(data, selectedMinute, focusKey));
        // 快讯（10-16）：待确认的整张卡、没延续的灰色一行；已确认的并进认领它的事件卡片（badgeHtml），不单列
        if (window.IntradayTimelineFlash) items = items.concat(window.IntradayTimelineFlash.streamEntries(data));
        // 个股卡（10-23）：近期涨停再拉、冷门小盘爆量，一只股一张，同分钟排在事件前面
        if (window.IntradayTimelineStockAlerts) items = items.concat(window.IntradayTimelineStockAlerts.streamEntries(data));
        // 盘面快卡（10-23 播报聚焦第二版）：最高板状态、同方向涨停潮、涨速集中，同分钟排在个股卡与事件前面
        if (window.IntradayTimelinePulseCards) items = items.concat(window.IntradayTimelinePulseCards.streamEntries(data));
        if (!items.length) {
            container.innerHTML = '<div class="itl-empty">这一天还没有事件</div>';
            return;
        }
        items.sort(function (a, b) { return a.t < b.t ? 1 : (a.t > b.t ? -1 : b.seq - a.seq); });
        container.innerHTML = items.map(function (item) { return item.html; }).join('');
        if (window.IntradayTimelineStockAlerts && window.IntradayTimelineStockAlerts.bindPopovers) {
            window.IntradayTimelineStockAlerts.bindPopovers(container);      // 个股卡「强烈关注」标签的小框
        }
    }

    /**
     * 分钟详情：只留时刻、上证和模型的一句话盘面（10-14 用户定：这块空出来另有用途）。
     * 这一分钟的事件、资金动向都在右栏卡片区，量能明细和正在活跃的题材段盘中顾不上看，不再列。
     */
    function renderDetail(container, data, t, indexAt) {
        var minute = minuteRow(data, t);
        var head = container.querySelector('.itl-detail__head');
        var read = container.querySelector('.itl-detail__read');
        if (!t || !minute) {
            head.innerHTML = '';
            read.textContent = '点图上任意位置或左侧事件，查看那一分钟的盘面';
            return;
        }
        var p = indexAt && indexAt[t];
        head.innerHTML = '<span class="itl-detail__time">' + hhmm(t) + '</span>'
            + (p ? '<span>上证 ' + p.level.toFixed(2) + ' <b class="' + (p.pct >= 0 ? 'itl-up' : 'itl-down') + '">'
                + pctText(p.pct, 2) + '</b></span>' : '');
        read.textContent = minute.market_read || '（这一分钟没有模型解读）';
    }

    return {TYPES: RANK.slice(), rank: rank, color: color, tone: tone, laneOf: laneOf, headline: headline, sideTag: sideTag,
            headThemes: headThemes, downShape: downShape, downWord: downWord,
            buildEpisodes: buildEpisodes, eventKey: eventKey, stockQuery: stockQuery, episodeQuery: episodeQuery, stockChip: stockChip,
            renderStream: renderStream, renderDetail: renderDetail, pctText: pctText, hhmm: hhmm, esc: esc, isBj: isBj,
            producedText: producedText, costTag: costTag, minuteRow: minuteRow, newLaunch: newLaunch};
})();
