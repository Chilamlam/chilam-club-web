/** 核心期权「盘面解读」上方的走势图：QQQ 走势 + 方向行情段色带（2026-10-10 晚重做，对标 A 股盘中时间轴）。
 *
 * 一张 ECharts 画布上下两块，共用美东 09:30～12:00 的分钟横轴：
 *   - 上：QQQ 当天走势（较昨收 %，浅色面积，右轴是 QQQ 价格），SPY 灰色虚线作对照。每段行情开始（启动 / 弱转强）的那一分钟
 *     在线上打一个点；只有重点（弱转强 / 强转弱，或幅度 2 个点以上）挂「★ 时刻 方向 类型」标签（实色底白字，用户 10-10 晚：
 *     重要的才标出来），其余只留点，悬停能看到；
 *     标签按像素避让摆放（avoidLayout：贴近点、不压曲线、不压已放的、放不下只留点；原是 A 股时间轴的算法，2026-11-30 搬来）。
 *   - 下：方向色带。每个方向一条泳道，泳道上画程序段台账算出的「行情段」（us_stock/domain/sector_segments.py）：
 *     红 = 拉升段、绿 = 打压段；起点到减弱点是深色，减弱之后变浅；段上写类型、阶段与幅度（如「空转多 → 持续走强 +2.88 ★」），
 *     写不下就写在段右边。泳道底下一条细线是这个方向每分钟的近 5 分钟超额变化（红涨绿跌），看段与段之间的起伏。
 *     「只看有行情」亮着（默认）时只放焦点池方向里出过段的、以及其他方向的重点段；点灭放全部方向。
 *     段上还标出卡片的每一次变化（用户 10-10 晚：卡片太多看不过来，在色带上标出哪里出过卡片更新）：新开圆、确认或进入
 *     持续阶段方块（重点卡片的这一步五角星）、减弱三角、结束灰菱形；鼠标放上去（热区比图标大）图标放大，提示框换成那次变化
 *     时的整张卡片。默认泳道顺序沿用读模型（焦点池方向在前、同组按第一段开始先后）；「按跑赢大盘」按此刻相对市场的超额从强到弱，「按新鲜度」按最近半小时卡片变化的得分。
 * 悬停提示框挂在 body 上、贴着盘面解读整块的右边弹出（用户 10-10 晚：不要盖住走势和色带，可以盖右侧个股）。
 * 回看（回放游标）时整天已经走出来的部分照样画，游标处画橙线；游标之后不蒙白、图标不变淡（10-10 晚用户：蒙白让人以为没点上）。
 * 选中（点标签、点、色块、变化点或泳道名）：标签外套蓝框、点描蓝边，泳道整行浅蓝底、泳道名蓝底白字，这一段加深色实线框。
 * 点击（用户 10-10 晚：点节点、点说明文字、点卡片都要跳到那个时刻）：
 *   点事件点、标签或卡片变化点 → onPickEvent({t, board, key, seg})；点行情段 → onPickSegment({t: 鼠标所在分钟, board, key, seg})；
 *   点泳道名 → onPickBoard({board, key})（不跳时刻，右侧按当前时刻列成分股）；点空白处 → onPickMinute(HH:MM)。
 *   宿主负责跳回放游标、打开成分股。
 * 泳道名按方向里核心期权标的的最高档位着色（A 档酒红、B 档橙、补位蓝、没有黑色，读 lane.core）；setCoreOnly 只留有核心标的的方向。
 * 数据是 /api/us_market/sector_watch/day 的 timeline（index / lanes / events / marks / until）与 as_of。
 * 依赖：echarts、QP.c、IntradayTimelineChart（只借 textWidth 估字宽，可缺省）、TabChartRenderer（WiFi 调试图标）。
 */
(function (root) {
    'use strict';

    var OPEN = 9 * 60 + 30;
    var CLOSE = 12 * 60;
    var INDEX_HEIGHT = 230;
    var LANE_GAP = 26;
    var LANE_HEIGHT = 26;
    var BAR_HEIGHT = 16;                 // 段上的字 13px（字号红线：不用 12px 及以下），色条跟着高 1px
    var GRID_LEFT = 100;
    var GRID_RIGHT = 64;                 // 右侧留给 QQQ 价格轴与泳道得分列（列头「跑赢大盘」四个字）
    var LABEL_H = 20;
    var HEAT_STEPS = [0.15, 0.4, 0.8];   // 近 5 分钟超额变化分档（%）
    var UP_KINDS = {'集体拉升': 1, '空转多': 1, '持续走强': 1};
    var ENDED = {'结束': 1, '失效': 1};
    var STAR = 'path://M50,2 L62,36 L98,37 L69,59 L80,94 L50,73 L20,94 L31,59 L2,37 L38,36 Z';
    var MARK_HIT = 22;                   // 卡片变化点的悬停热区直径（像素），比图标大，好放鼠标
    // 新鲜度得分（用户 10-10 晚定）：最近 FRESH_MINUTES 分钟（半小时）里这个方向每次卡片变化按图标计分后求和——
    // 新开 1、确认或进入持续 2、重点卡片的这一步（五角星）3、减弱 -1、结束 -1（减弱先定 -0.5，用户嫌作用太小改 -1）。
    var FRESH_MINUTES = 30;
    var FRESH_POINTS = {'新开': 1, '加强': 2, '重点加强': 3, '减弱': -1, '结束': -1};

    function c(name) { return root.QP && typeof root.QP.c === 'function' ? root.QP.c(name) : '#999'; }
    function hhmm(t) { return String(t || '').slice(0, 5); }
    function minuteNo(t) { var p = String(t).split(':'); return Number(p[0]) * 60 + Number(p[1]); }
    function label(no) { return String(Math.floor(no / 60)).padStart(2, '0') + ':' + String(no % 60).padStart(2, '0'); }
    function esc(value) {
        return String(value == null ? '' : value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
    function signed(v) { return v == null ? '—' : (v > 0 ? '+' : '') + Number(v).toFixed(2) + '%'; }

    var AXIS = [];
    for (var m = OPEN; m <= CLOSE; m++) AXIS.push(label(m));

    /** 分钟 → 横轴序号；超出盯盘时段的夹到两端。 */
    function pos(t) { return Math.max(0, Math.min(AXIS.length - 1, minuteNo(t) - OPEN)); }

    function textWidth(text, size) {
        var shared = root.IntradayTimelineChart && root.IntradayTimelineChart.textWidth;
        if (typeof shared === 'function') return shared(text, size);
        var px = size || 13, w = 0;
        String(text).split('').forEach(function (ch) { w += ch.charCodeAt(0) < 256 ? px * 0.58 : px; });
        return Math.ceil(w) + 12;
    }

    function palette(dir) {
        return dir > 0 ? {strong: c('RED_5'), weak: c('RED_1'), ink: c('RED_HEAVY')}
            : {strong: c('GREEN_5'), weak: c('GREEN_1'), ink: c('GREEN_HEAVY')};
    }

    /** QQQ 在某一分钟的涨幅：落在两根收线之间按直线插值，晚于最后一根取最后一根。 */
    function valueAt(points, t) {
        if (!points || !points.length) return null;
        var x = minuteNo(t);
        for (var i = 0; i < points.length; i++) {
            var px = minuteNo(points[i].t);
            if (px === x) return points[i].pct;
            if (px > x) {
                if (!i) return points[0].pct;
                var a = points[i - 1], ax = minuteNo(a.t);
                return a.pct + (points[i].pct - a.pct) * (x - ax) / (px - ax);
            }
        }
        return points[points.length - 1].pct;
    }

    /** 段上写的字：类型（进入持续阶段再接「→ 持续走强」）+ 超额幅度 + 重点 ★。 */
    function segmentText(seg) {
        return seg.kind + (seg.stage ? ' → ' + seg.stage : '') + ' ' + signed(seg.dir * seg.gain).replace('%', '')
            + (seg.key ? ' ★' : '');
    }

    /**
     * 卡片变化点的图标（用户 10-10 晚定：图标别太多，五角星只给重点）：新开 = 圆，确认或进入持续阶段 = 方块，
     * 其中重点卡片的这一步 = 五角星，减弱 = 三角，结束 = 菱形（灰）。
     */
    function markShape(m) {
        if (ENDED[m.status]) return {symbol: 'diamond', size: 10, name: '结束'};
        if (m.status === '减弱') return {symbol: 'triangle', size: 10, name: '减弱'};
        if (m.no === 1) return {symbol: 'circle', size: 10, name: '新开'};
        return m.level === '重点' ? {symbol: STAR, size: 15, name: '重点加强'} : {symbol: 'rect', size: 9, name: '加强'};
    }

    /**
     * 各方向在某一分钟的新鲜度得分：{方向名: {score, last}}，只算 (t - FRESH_MINUTES, t] 里的卡片变化；
     * last 是窗口里最近一次变化的时刻（同分时新的排前面）。
     */
    function freshScores(marks, t) {
        var end = minuteNo(t);
        var out = {};
        (marks || []).forEach(function (m) {
            var at = minuteNo(hhmm(m.t));
            if (at > end || at <= end - FRESH_MINUTES) return;
            var item = out[m.board] || (out[m.board] = {score: 0, last: ''});
            item.score += FRESH_POINTS[markShape(m).name] || 0;
            if (hhmm(m.t) > item.last) item.last = hhmm(m.t);
        });
        return out;
    }

    /** 泳道在某一分钟的跑赢大盘得分 = 那一分钟（没有就取之前最近一分钟）相对市场的超额；没有数据排最后。 */
    function laneScore(lane, t) {
        var heat = (lane.heat || []).filter(function (p) { return p[0] <= t; });
        return heat.length ? heat[heat.length - 1][1] : -Infinity;
    }

    /** 悬停卡片变化点时，提示框就是这张卡片在那次变化时的样子（贴在盘面解读整块的右边）。 */
    function markHtml(m) {
        var dir = UP_KINDS[m.kind] ? 1 : -1;
        var col = palette(dir);
        var ended = ENDED[m.status];
        var chips = function (label, codes) {
            return codes && codes.length ? '<span style="color:' + c('GREY_9') + '">' + label + '</span> '
                + codes.map(esc).join(' ') + '　' : '';
        };
        return '<div class="usm-swc-tip" style="min-width:260px;border-left:4px solid ' + (ended ? c('GREY_4') : col.strong)
            + ';padding-left:8px">'
            + '<div><b style="color:' + c('BLUE_7') + '">' + esc(hhmm(m.t)) + '</b>　<b style="font-size:15px">' + esc(m.board)
            + '</b>　<span style="padding:0 6px;border-radius:3px;color:#fff;background:' + (ended ? c('GREY_6') : col.strong) + '">'
            + esc(m.kind) + '</span> ' + esc(m.status) + (m.level === '重点' ? '　<b style="color:' + c('PURPLE_6') + '">重点</b>' : '')
            + '</div>'
            + '<div style="margin-top:4px;font-weight:600">' + esc(m.title) + '</div>'
            + '<div style="margin-top:2px">' + esc(m.body) + '</div>'
            + '<div style="margin-top:4px;font-weight:600">' + chips('领', m.leaders) + chips('跟', m.followers) + chips('掉', m.laggards)
            + '</div>'
            + '<div style="margin-top:4px;font-size:13px;color:' + c('GREY_9') + '">这张卡片第 ' + m.no + ' / ' + m.count
            + ' 次变化 · 首次出现 ' + esc(hhmm(m.first_time)) + ' · 点一下整页跳到这个时刻</div></div>';
    }

    /**
     * 鼠标在泳道上时的提示（用户 10-10 晚：别列出所有方向，只看鼠标所在这条）：这一分钟落在哪一段、这一刻卡片的样子
     * （这一段里不晚于这一分钟的最近一次变化）；不在任何段里就只写方向名和「这一分钟没有行情」。
     */
    function laneTipHtml(ctx, lane, t) {
        if (!lane) return '';
        var heat = (lane.heat || []).filter(function (p) { return p[0] <= t; });
        var x = heat.length ? heat[heat.length - 1][1] : null;
        var head = '<div><b style="color:' + c('BLUE_7') + '">' + esc(t) + '</b>　<b style="font-size:15px;color:'
            + coreColor(lane.core) + '">' + esc(lane.board) + '</b>　<span style="color:' + c('GREY_9') + '">相对市场 '
            + signed(x) + (lane.core ? ' · 核心标的 ' + lane.core.n + ' 只' : '') + '</span></div>';
        var seg = ctx.segs.filter(function (s) {
            return s.board === lane.board && hhmm(s.start) <= t && t <= hhmm(s.end || ctx.until || '12:00');
        })[0];
        if (!seg) {
            return '<div class="usm-swc-tip" style="min-width:240px">' + head + '<div style="margin-top:6px;padding:8px;border:1px dashed '
                + c('GREY_4') + ';border-radius:4px;color:' + c('GREY_9') + '">这一分钟没有行情或信号</div></div>';
        }
        var col = palette(seg.dir);
        var weak = seg.weak && t >= seg.weak;
        var html = '<div class="usm-swc-tip" style="min-width:260px;border-left:4px solid ' + col.strong + ';padding-left:8px">' + head
            + '<div style="margin-top:4px"><span style="color:' + col.ink + ';font-weight:600">' + esc(segmentText(seg)) + '</span>　'
            + esc(seg.start + ' 起') + (weak ? '，' + esc(seg.weak) + ' 减弱' : '') + (seg.end && seg.end <= t ? '，已结束' : '') + '</div>';
        var mark = (ctx.marks || []).filter(function (m) { return m.seg === seg.id && hhmm(m.t) <= t; }).pop();
        if (mark) {
            html += '<div style="margin-top:6px;padding-top:6px;border-top:1px dashed ' + c('GREY_3') + '">'
                + '<div><b style="color:' + c('BLUE_7') + '">' + esc(hhmm(mark.t)) + '</b> 卡片 ' + esc(mark.kind + ' · ' + mark.status)
                + (mark.level === '重点' ? '　<b style="color:' + c('PURPLE_6') + '">重点</b>' : '') + '</div>'
                + '<div style="font-weight:600">' + esc(mark.title) + '</div><div>' + esc(mark.body) + '</div>'
                + (mark.leaders && mark.leaders.length ? '<div style="font-weight:600"><span style="color:' + c('GREY_9') + '">领</span> '
                    + mark.leaders.map(esc).join(' ') + '</div>' : '') + '</div>';
        } else {
            html += '<div style="margin-top:4px;color:' + c('GREY_9') + '">这一段还没有出卡片（不在盯的方向，或还没到出卡片的条件）</div>';
        }
        return html + '</div>';
    }

    /** 近 5 分钟超额变化的细线：相邻同档并成一段。 */
    function heatRuns(heat) {
        var runs = [];
        (heat || []).forEach(function (p, i) {
            var d = i >= 5 ? p[1] - heat[i - 5][1] : 0;
            var a = Math.abs(d);
            var level = (a >= HEAT_STEPS[2] ? 3 : a >= HEAT_STEPS[1] ? 2 : a >= HEAT_STEPS[0] ? 1 : 0) * (d < 0 ? -1 : 1);
            var x = pos(p[0]);
            var last = runs[runs.length - 1];
            if (last && last.level === level && last.end === x) last.end = x + 1;
            else runs.push({start: x, end: x + 1, level: level});
        });
        return runs;
    }

    function heatColor(level) {
        return {'3': c('RED_5'), '2': c('RED_1'), '1': c('RED_PALE'), '0': c('GREY_1'),
                '-1': c('GREEN_PALE'), '-2': c('GREEN_1'), '-3': c('GREEN_5')}[String(level)];
    }

    /**
     * 泳道名颜色（用户 10-10 晚）：方向里核心期权标的的最高档位——A 档酒红、B 档橙、补位蓝；一只都没有的黑色。
     */
    function coreColor(core) {
        if (!core) return '#333';
        return core.top === 'A' ? c('RED_WINE_DARK') : core.top === 'B' ? c('ORANGE_HEAVY') : c('BLUE_HEAVY');
    }

    /**
     * coreOnly（「只看核心期权」）：在「只看有行情」挑出来的泳道里，只留有核心期权标的的方向。
     * sort：'beat'（「按跑赢大盘」）按此刻（回看时是游标那一分钟）相对市场的超额从强到弱排；'fresh'（「按新鲜度」）按最近
     * 半小时卡片变化的得分从高到低排，同分最近有变化的在前、再按跑赢大盘；时间轴走、顺序跟着变。
     * 其他值沿用读模型的顺序：焦点池方向在前，同组按当天第一段行情开始的先后，没出过段的排后面。
     */
    function prepare(data, showAll, coreOnly, sort) {
        var timeline = data.timeline || {};
        var index = timeline.index || {};
        var lanes = (timeline.lanes || []).filter(function (lane) {
            if (coreOnly && !lane.core) return false;
            return showAll || (lane.focus && lane.segments.length) || lane.segments.some(function (s) { return s.key; });
        });
        // 得分取哪一分钟：回看时是游标那一分钟，否则是最新一分钟；每条泳道右侧都写出来（用户 10-10 晚：排了序却看不到得分）
        var at = data.as_of ? hhmm(data.as_of) : timeline.until ? hhmm(timeline.until) : '12:00';
        var fresh = freshScores(timeline.marks, at);
        var freshOf = function (lane) { return fresh[lane.board] || {score: 0, last: ''}; };
        if (sort === 'beat' || sort === 'fresh') {
            lanes = lanes.map(function (lane, i) { return {lane: lane, beat: laneScore(lane, at), fresh: freshOf(lane), i: i}; })
                .sort(function (a, b) {
                    if (sort === 'fresh') {
                        if (b.fresh.score !== a.fresh.score) return b.fresh.score - a.fresh.score;
                        if (b.fresh.last !== a.fresh.last) return b.fresh.last > a.fresh.last ? 1 : -1;
                    }
                    return b.beat - a.beat || a.i - b.i;
                }).map(function (item) { return item.lane; });
        }
        var segs = [];
        var runs = [];
        lanes.forEach(function (lane, li) {
            lane.segments.forEach(function (seg) { segs.push(Object.assign({lane: li, board: lane.board, dirKey: lane.key}, seg)); });
            heatRuns(lane.heat).forEach(function (r) { runs.push(Object.assign({lane: li}, r)); });
        });
        var shown = {};
        var laneOf = {};
        lanes.forEach(function (lane, li) { shown[lane.key] = true; laneOf[lane.board] = li; });
        // 卡片变化点：只画泳道里显示了的方向；落在哪一段由时刻找（点了跳过去、框出这一段）
        var marks = (timeline.marks || []).filter(function (m) { return laneOf[m.board] != null; }).map(function (m) {
            var lane = laneOf[m.board];
            var t = hhmm(m.t);
            var seg = segs.filter(function (sg) {
                return sg.lane === lane && hhmm(sg.start) <= t && t <= hhmm(sg.end || timeline.until || '12:00');
            })[0];
            return Object.assign({}, m, {lane: lane, x: pos(t), key: lanes[lane].key, seg: seg ? seg.id : null});
        });
        var qqq = index.QQQ || [];
        // 走势图上的点：每段开始（启动 / 弱转强）那一分钟；只画泳道里显示了的方向
        var opens = (timeline.events || []).filter(function (e) { return shown[e.key] && (e.type === '启动' || e.type === '转势'); })
            .slice().reverse().map(function (e) {
                var seg = segs.filter(function (s) { return s.id === e.seg; })[0];
                return {t: e.t, x: pos(e.t), y: valueAt(qqq, e.t), board: e.board, key: e.key, seg: e.seg, dir: e.dir,
                        kind: e.kind, important: Boolean(seg && seg.key), focus: e.focus};
            }).filter(function (e) { return e.y != null; });
        return {qqq: qqq, spy: index.SPY || [], base: (index.base || {}).QQQ || null, lanes: lanes,
                total: (timeline.lanes || []).length, segs: segs, runs: runs, opens: opens, events: timeline.events || [],
                marks: marks, hover: {mark: null, lane: null}, scoreAt: at, sort: sort === 'fresh' ? 'fresh' : sort === 'beat' ? 'beat' : null,
                scores: lanes.map(function (lane) { return laneScore(lane, at); }),
                fresh: lanes.map(function (lane) { return freshOf(lane).score; }),
                cursor: data.as_of ? hhmm(data.as_of) : null, until: timeline.until ? hhmm(timeline.until) : null};
    }

    function lineData(points) {
        var out = AXIS.map(function () { return null; });
        points.forEach(function (p) { out[pos(p.t)] = p.pct; });
        return out;
    }

    function tooltipHtml(ctx, t) {
        var html = '<div class="usm-swc-tip"><b>' + esc(t) + '</b>　QQQ ' + signed(valueAt(ctx.qqq, t))
            + '　<span style="color:' + c('GREY_9') + '">SPY ' + signed(valueAt(ctx.spy, t)) + '</span>';
        ctx.events.filter(function (e) { return e.t === t; }).forEach(function (e) {
            html += '<div><span style="color:' + palette(e.dir).ink + ';font-weight:600">' + (e.seg_key ? '★ ' : '● ')
                + esc(e.board + ' ' + e.type + ' · ' + e.kind) + '</span></div>';
        });
        var live = ctx.segs.filter(function (s) { return hhmm(s.start) <= t && t <= hhmm(s.end || ctx.until || '12:00'); });
        if (live.length) {
            html += '<div style="margin-top:4px;color:' + c('GREY_9') + '">进行中的行情段（幅度是相对市场的超额）</div>';
            live.forEach(function (s) {
                var weak = s.weak && t >= s.weak;
                html += '<div><span style="color:' + palette(s.dir).ink + ';font-weight:600">' + esc(s.board) + '</span>　'
                    + esc(segmentText(s)) + '　' + esc(s.start + ' 起') + (weak ? '，' + esc(s.weak) + ' 减弱' : '') + '</div>';
            });
        }
        return html + '</div>';
    }

    /** 一段行情：起点到减弱点深色，之后浅色。段上写字，写不下写在段右边（右边也放不下就只靠悬停看）。 */
    /**
     * part = 'bar'：色条与选中框；part = 'text'：段上的字。字单独一个系列、叠在卡片变化图标上面，并描一圈底色
     * （段内的字描色条色、段外的字描白色）：图标线条经过字时被盖住，字始终看得清（用户 10-10 晚：图标压字）。
     */
    function segmentItem(ctx, focus, params, api, part) {
        var seg = ctx.segs[api.value(3)];
        var a = api.coord([api.value(0), api.value(2)]);
        var b = api.coord([api.value(1), api.value(2)]);
        var x0 = a[0], x1 = Math.max(b[0], a[0] + 4);
        var y = a[1] - BAR_HEIGHT / 2 - 3;
        var col = palette(seg.dir);
        var weakX = seg.weak ? Math.max(x0, Math.min(x1, api.coord([pos(seg.weak), api.value(2)])[0])) : x1;
        // 选中的段只加深色实线框，别的段不变暗（用户 10-10 晚，参照 A 股盘中时间轴）
        var picked = focus && (focus.seg === seg.id || (!focus.seg && focus.board === seg.board));
        if (part === 'text') {
            var area = params && params.coordSys;       // 网格右边界：段右边的字不能伸到右侧得分列上
            var limit = area ? area.x + area.width : Infinity;
            return {type: 'group', children: segmentLabel(ctx, seg, api, x0, x1, y, weakX, col, limit)};
        }
        var children = [
            {type: 'rect', shape: {x: x0, y: y, width: Math.max(weakX - x0, 0), height: BAR_HEIGHT, r: [3, 0, 0, 3]},
             style: {fill: col.strong}},
            {type: 'rect', shape: {x: weakX, y: y, width: Math.max(x1 - weakX, 0), height: BAR_HEIGHT, r: [0, 3, 3, 0]},
             style: {fill: col.weak}},
        ];
        if (picked) {
            children.push({type: 'rect', shape: {x: x0 - 1, y: y - 1, width: x1 - x0 + 2, height: BAR_HEIGHT + 2, r: 3},
                           style: {fill: 'none', stroke: col.ink, lineWidth: 2}});
        }
        return {type: 'group', children: children};
    }

    /**
     * 段上写的字：整句写得下写在段内深色部分，否则写在段右边（不能压到下一段，也不能伸出网格压到得分列），再否则写在
     * 整段里（含减弱后的浅色部分，字有色条色描边）；都放不下退一步只写幅度（如「-1.20 ★」，10-10 晚用户：短段没有数字
     * 看不懂）；再放不下才不写（悬停能看到）。
     */
    function segmentLabel(ctx, seg, api, x0, x1, y, weakX, col, limit) {
        var next = ctx.segs.filter(function (s) { return s.lane === seg.lane && s.start > seg.start; })[0];
        var room = (next ? api.coord([pos(next.start), api.value(2)])[0] : (limit == null ? Infinity : limit)) - x1;
        var text = null, inside = false;
        [segmentText(seg), signed(seg.dir * seg.gain).replace('%', '') + (seg.key ? ' ★' : '')].some(function (candidate) {
            var w = textWidth(candidate, 13);
            if (weakX - x0 >= w) { text = candidate; inside = true; return true; }
            if (room >= w + 6) { text = candidate; return true; }
            if (x1 - x0 >= w) { text = candidate; inside = true; return true; }
            return false;
        });
        if (!text) return [];
        return [{type: 'text', silent: true, style: {text: text, x: inside ? x0 + 5 : x1 + 4, y: y + BAR_HEIGHT / 2,
            fill: inside ? c('WHITE') : col.ink, stroke: inside ? col.strong : c('WHITE'), lineWidth: 3,
            font: 'bold 13px sans-serif', verticalAlign: 'middle', align: 'left'}}];
    }

    function heatItem(ctx, params, api) {
        var run = ctx.runs[api.value(3)];
        var a = api.coord([api.value(0), api.value(2)]);
        var b = api.coord([api.value(1), api.value(2)]);
        return {type: 'rect', shape: {x: a[0], y: a[1] + LANE_HEIGHT / 2 - 5, width: Math.max(b[0] - a[0], 1), height: 3},
                style: {fill: heatColor(run.level)}};
    }

    function buildOption(ctx, focus) {
        var nums = ctx.qqq.concat(ctx.spy).map(function (p) { return p.pct; });
        var lo = nums.length ? Math.min.apply(null, nums.concat([0])) : -0.5;
        var hi = nums.length ? Math.max.apply(null, nums.concat([0])) : 0.5;
        var pad = Math.max((hi - lo) * 0.45, 0.15);   // 上下留白给标签
        var laneTop = 14 + INDEX_HEIGHT + LANE_GAP;
        // 游标在盯盘时段之后（历史日默认停在收盘 16:00）不画游标线：它会被夹到最右边，标签还压住得分列头
        var cursorX = ctx.cursor && minuteNo(ctx.cursor) <= CLOSE ? pos(ctx.cursor) : null;
        var cursorLine = cursorX == null ? [] : [{xAxis: cursorX, lineStyle: {color: c('ORANGE_HEAVY'), width: 1.5, type: 'solid'},
            label: {show: true, formatter: ctx.cursor, position: 'start', color: c('ORANGE_HEAVY'), fontSize: 13}}];
        var xBase = {type: 'category', data: AXIS, boundaryGap: false, axisTick: {show: false},
            axisLine: {lineStyle: {color: c('GREY_3')}},
            axisLabel: {fontSize: 13, color: c('GREY_9'), interval: function (i, v) { return /:(00|30)$/.test(v); }}};
        var dots = ctx.opens.map(function (o) {
            var picked = focus && focus.seg === o.seg;
            return {value: [o.x, o.y], ev: o, symbolSize: (o.important ? 12 : 8) + (picked ? 4 : 0),
                    itemStyle: {color: palette(o.dir).strong, borderColor: picked ? c('BLUE_7') : c('WHITE'), borderWidth: picked ? 2.5 : 1.5}};
        });
        var segData = ctx.segs.map(function (s, i) { return [pos(s.start), pos(s.end || ctx.until || '12:00'), s.lane, i]; });
        var runData = ctx.runs.map(function (r, i) { return [r.start, r.end, r.lane, i]; });
        var laneCore = {};
        var laneScoreOf = {};
        var byFresh = ctx.sort === 'fresh';      // 右侧那一列写什么：按新鲜度排时写新鲜度得分，否则写跑赢大盘得分
        ctx.lanes.forEach(function (l, i) {
            laneCore[l.board] = l.core || null;
            laneScoreOf[l.board] = byFresh ? (ctx.fresh || [])[i] : (ctx.scores || [])[i];
        });
        // 选中（点了标签、点、色块或泳道名）：这条泳道整行铺浅蓝底、泳道名蓝底白字，这一段加框（用户 10-10 晚：
        // 不要蒙白纱，把点中的说明、泳道和色块高亮出来）
        var boardNames = ctx.lanes.map(function (l) { return l.board; });
        var pickedLane = focus && focus.board ? boardNames.indexOf(focus.board) : -1;
        // 右侧点开的那只股票所属的方向（宿主给，只标显示出来的泳道）：整行淡蓝底加细边框，泳道名用自身颜色做底、白字
        var stockLanes = (ctx.stockBoards || []).map(function (name) { return boardNames.indexOf(name); })
            .filter(function (i) { return i >= 0 && i !== pickedLane; });
        var laneBands = (pickedLane < 0 ? [] : [[0, AXIS.length - 1, pickedLane, 0]])
            .concat(stockLanes.map(function (i) { return [0, AXIS.length - 1, i, 1]; }));
        var stockRich = {};
        stockLanes.forEach(function (i) {
            stockRich['stock' + i] = {color: c('WHITE'), backgroundColor: coreColor(ctx.lanes[i].core), borderRadius: 3,
                padding: [2, 4], fontSize: 13, fontWeight: 'bold'};
        });
        // 卡片变化点画在段的中线上（段比泳道中线高 3px）；看得见的图标不响应鼠标，鼠标交给下面那层更大的透明热区
        var markData = (ctx.marks || []).map(function (m) {
            var shape = markShape(m);
            var ink = ENDED[m.status] ? c('GREY_6') : palette(UP_KINDS[m.kind] ? 1 : -1).ink;
            return {value: [m.x, m.lane], symbol: shape.symbol, symbolSize: shape.size, symbolOffset: [0, -3],
                    // 透明底、深色描边、整体半透明（用户 10-10 晚：白底图标压在段上的白字上，字看不清）：
                    // 能看出形状，底下的字也透得过来；悬停时用描边同色填满实心并放大（白芯压在白字上看不出形状）
                    itemStyle: {color: 'rgba(255,255,255,0)', borderColor: ink, borderWidth: 1.6, opacity: 0.65},
                    emphasis: {itemStyle: {color: ink, borderColor: ink, opacity: 1}}};
        });
        var hitData = (ctx.marks || []).map(function (m, i) { return {value: [m.x, m.lane], index: i}; });
        return {
            animation: false,
            grid: [{left: GRID_LEFT, right: GRID_RIGHT, top: 14, height: INDEX_HEIGHT},
                {left: GRID_LEFT, right: GRID_RIGHT, top: laneTop, height: LANE_HEIGHT * Math.max(ctx.lanes.length, 1)}],
            axisPointer: {link: [{xAxisIndex: 'all'}], lineStyle: {color: c('GREY_5'), type: 'dashed'}},
            // 提示框挂到 body（必须在第一次 setOption 就给：ECharts 只在首次建提示框时看这一项，之后改了也不会挪；
            // 留在图里会被可滚动的盘面解读整块裁掉），位置由图表实例给（贴着盘面解读整块的右边）
            tooltip: {trigger: 'axis', appendToBody: true, confine: false, position: ctx.tipPosition || null,
                transitionDuration: 0, axisPointer: {type: 'line'},
                backgroundColor: 'rgba(255,255,255,.97)', borderColor: c('GREY_3'), textStyle: {fontSize: 13, color: '#333'},
                extraCssText: 'white-space:normal;',      // 宽度由内容自己定（文字提示限 440px，变化卡片和下面的卡片同宽）
                formatter: function (items) {
                    // 变化图标的提示：宿主给了卡片渲染（盘面解读面板复用板块事件卡片）就用它，否则用内置的简版
                    if (ctx.hover && ctx.hover.mark) return ctx.markCard ? ctx.markCard(ctx.hover.mark) : markHtml(ctx.hover.mark);
                    if (ctx.hover && ctx.hover.lane != null) {
                        var at = String(((items || [])[0] || {}).axisValue || '');
                        return /^\d\d:\d\d$/.test(at) ? laneTipHtml(ctx, ctx.lanes[ctx.hover.lane], at) : '';
                    }
                    var first = (items || [])[0];
                    var t = first ? String(first.axisValue || '') : '';
                    return /^\d\d:\d\d$/.test(t) ? tooltipHtml(ctx, t) : '';
                }},
            xAxis: [Object.assign({}, xBase, {gridIndex: 0, axisLabel: Object.assign({}, xBase.axisLabel, {show: false})}),
                Object.assign({}, xBase, {gridIndex: 1})],
            yAxis: [
                // 指数日内振幅常在 ±1% 以内，保留 2 位小数（UI-CHART-001 百分比轴默认 0 位的例外，与 A 股盘中时间轴一致）
                {type: 'value', gridIndex: 0, min: lo - pad, max: hi + pad, splitNumber: 4,
                    axisLabel: {fontSize: 13, color: c('GREY_9'), formatter: function (v) { return v.toFixed(2) + '%'; }},
                    splitLine: {lineStyle: {color: c('GREY_1')}}},
                // 右侧 QQQ 价格轴：与左侧涨幅轴同一刻度（价格 = 昨收 ×（1 + 涨幅））
                {type: 'value', gridIndex: 0, position: 'right', min: lo - pad, max: hi + pad, splitNumber: 4,
                    axisLabel: {fontSize: 13, color: c('GREY_9'), formatter: function (v) {
                        return ctx.base ? (ctx.base * (1 + v / 100)).toFixed(1) : ''; }},
                    splitLine: {show: false}},
                // 泳道名：按方向里核心期权标的的最高档位着色，没有的黑色
                {type: 'category', gridIndex: 1, data: ctx.lanes.map(function (l) { return l.board; }), inverse: true,
                    axisTick: {show: false}, axisLine: {show: false}, triggerEvent: true,
                    axisLabel: {fontSize: 13, fontWeight: 'bold', width: GRID_LEFT - 8, overflow: 'truncate',
                        color: function (v) { return coreColor(laneCore[v]); },
                        formatter: function (v) {
                            if (focus && v === focus.board) return '{picked|' + v + '}';
                            var i = boardNames.indexOf(v);
                            return stockRich['stock' + i] ? '{stock' + i + '|' + v + '}' : v;
                        },
                        rich: Object.assign({picked: {color: c('WHITE'), backgroundColor: c('BLUE_7'), borderRadius: 3,
                            padding: [2, 4], fontSize: 13, fontWeight: 'bold'}}, stockRich)},
                    splitLine: {show: true, lineStyle: {color: c('GREY_1')}}},
                // 泳道右侧一列：此刻（回看时是游标那一分钟）的得分，红正绿负。按新鲜度排时写新鲜度得分（整数），
                // 否则写跑赢大盘得分 = 相对市场的累计超额（%）
                {type: 'category', gridIndex: 1, position: 'right', data: ctx.lanes.map(function (l) { return l.board; }),
                    inverse: true, axisTick: {show: false}, axisLine: {show: false}, splitLine: {show: false},
                    name: byFresh ? '新鲜度' : '跑赢大盘', nameLocation: 'start', nameGap: 6,
                    nameTextStyle: {fontSize: 13, color: c('GREY_9'), align: 'left'},
                    axisLabel: {fontSize: 13, margin: 6,
                        formatter: function (v) {
                            var x = laneScoreOf[v];
                            if (x == null || !isFinite(x)) return '—';
                            return byFresh ? (x > 0 ? '+' : '') + x : signed(x).replace('%', '');
                        },
                        color: function (v) { var x = laneScoreOf[v]; return !isFinite(x) || !x ? c('GREY_9') : palette(x > 0 ? 1 : -1).ink; }}},
            ],
            series: [
                {name: 'SPY', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: lineData(ctx.spy), connectNulls: true,
                    showSymbol: false, lineStyle: {width: 1, color: c('GREY_5'), type: 'dashed'}, silent: true},
                // silent：曲线下的面积是个可点的图形、层级又比标签高，摆在曲线下方的标签会被它截走点击（10-10 晚用户报
                // 「09:51 金融科技」点了没反应），在面积里点空白处跳时刻也会失效；悬停提示按横轴触发，不依赖它接收鼠标
                {name: 'QQQ', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: lineData(ctx.qqq), connectNulls: true,
                    silent: true, showSymbol: false, lineStyle: {width: 2, color: c('BLUE_HEAVY')},
                    areaStyle: {origin: 'start', color: {type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [
                        {offset: 0, color: 'rgba(0,102,255,0.16)'}, {offset: 1, color: 'rgba(0,102,255,0.01)'}]}},
                    markLine: {silent: true, symbol: 'none', animation: false,
                        data: [{yAxis: 0, lineStyle: {color: c('GREY_4'), type: 'dashed', width: 1}, label: {show: false}}]
                            .concat(cursorLine)},
                },
                {name: '事件', type: 'scatter', xAxisIndex: 0, yAxisIndex: 0, data: dots, z: 5, cursor: 'pointer'},
                {name: '选中泳道', type: 'custom', xAxisIndex: 1, yAxisIndex: 2, silent: true, z: 1,
                    data: laneBands, encode: {x: [0, 1], y: 2},
                    renderItem: function (params, api) {
                        var a = api.coord([api.value(0), api.value(2)]);
                        var b = api.coord([api.value(1), api.value(2)]);
                        var ofStock = api.value(3) === 1;
                        return {type: 'rect', shape: {x: a[0], y: a[1] - LANE_HEIGHT / 2 + (ofStock ? 1 : 0), width: b[0] - a[0],
                            height: LANE_HEIGHT - (ofStock ? 2 : 0)},
                            style: ofStock ? {fill: c('BLUE_0'), stroke: c('BLUE_5'), lineWidth: 1} : {fill: c('BLUE_0')}};
                    }},
                {name: '超额变化', type: 'custom', xAxisIndex: 1, yAxisIndex: 2, data: runData, encode: {x: [0, 1], y: 2},
                    silent: true, renderItem: function (params, api) { return heatItem(ctx, params, api); }},
                {name: '行情段', type: 'custom', xAxisIndex: 1, yAxisIndex: 2, data: segData, encode: {x: [0, 1], y: 2},
                    cursor: 'pointer', z: 3, renderItem: function (params, api) { return segmentItem(ctx, focus, params, api, 'bar'); },
                    markLine: {silent: true, symbol: 'none', animation: false, data: cursorLine.map(function (d) {
                        return Object.assign({}, d, {label: {show: false}}); })}},
                {name: '行情段文字', type: 'custom', xAxisIndex: 1, yAxisIndex: 2, data: segData, encode: {x: [0, 1], y: 2},
                    silent: true, z: 6, renderItem: function (params, api) { return segmentItem(ctx, focus, params, api, 'text'); }},
                {name: '卡片变化', type: 'scatter', xAxisIndex: 1, yAxisIndex: 2, data: markData, z: 5, silent: true,
                    emphasis: {scale: 1.8}},
                {name: '卡片变化热区', type: 'scatter', xAxisIndex: 1, yAxisIndex: 2, data: hitData, z: 7, cursor: 'pointer',
                    symbol: 'circle', symbolSize: MARK_HIT, symbolOffset: [0, -3], itemStyle: {color: 'rgba(0,0,0,0)'},
                    emphasis: {disabled: true}},
            ],
        };
    }

    function overlaps(a, b, pad) {
        return a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
    }

    /** 点到框的最近距离。 */
    function boxDistance(x, y, box) {
        var dx = Math.max(box.x - x, 0, x - (box.x + box.w));
        var dy = Math.max(box.y - y, 0, y - (box.y + box.h));
        return Math.sqrt(dx * dx + dy * dy);
    }

    var LABEL_GAPS = [4, 16, 28, 40, 54, 70, 88];   // 标签离点的几档距离（像素）

    /** 一个标签的所有候选位置（上下各几档 × 左右偏移，以及贴在点的左右两侧），按离点的距离排，偏好一侧略优先。 */
    function labelSlots(c) {
        var w = c.w;
        var h = c.h || LABEL_H;
        var out = [];
        [c.side, -c.side].forEach(function (side, si) {
            LABEL_GAPS.forEach(function (gap) {
                [0, -(w / 2 + 6), w / 2 + 6, -w, w, -(w * 1.5 + 12), w * 1.5 + 12].forEach(function (dx) {
                    var box = {x: c.ax + dx - w / 2, w: w, h: h, y: side < 0 ? c.ay - gap - h : c.ay + gap};
                    out.push({box: box, below: side > 0, cost: boxDistance(c.ax, c.ay, box) + si * 6});
                });
            });
        });
        [1, -1].forEach(function (lr) {
            [0, -16, 16, -32, 32].forEach(function (dy) {
                var box = {x: lr > 0 ? c.ax + 8 : c.ax - 8 - w, w: w, h: h, y: c.ay - h / 2 + dy};
                out.push({box: box, below: dy > 0, cost: boxDistance(c.ax, c.ay, box) + 2});
            });
        });
        return out.sort(function (a, b) { return a.cost - b.cost; });
    }

    /**
     * 像素空间摆标签（纯函数；2026-11-30 A 股盘中时间轴换成「立在发生那一分钟上」的两套摆法后，这套找空位的算法只剩本图在用，搬到这里）。cands 已按重要性排好，每个带锚点像素 ax/ay、宽 w、偏好方向 side（-1 上 / 1 下）；
     * curve 是曲线各点像素 [[x, y]...]；bounds = {left, right, top, bottom}。
     * 每个标签在所有候选位置里挑离点最近、且不压已放的标签、不压曲线、不出边界的一个（10-09 晚用户：标签离点太远，
     * 斜着放在左下角就能近很多）；离点超过 10px 的画引线；实在放不下的丢掉（只留点）。
     * reserved 是事先占好、标签不能压的框（如分时线末端的点位涨幅），可不传。
     */
    function avoidLayout(cands, curve, bounds, reserved) {
        var placed = [];
        var boxes = (reserved || []).slice();
        cands.forEach(function (c) {
            var slots = labelSlots(c);
            for (var k = 0; k < slots.length; k++) {
                var box = slots[k].box;
                if (box.x < bounds.left || box.x + box.w > bounds.right || box.y < bounds.top
                        || box.y + box.h > bounds.bottom) continue;
                if (boxes.some(function (b) { return overlaps(box, b, 3); })) continue;
                if (curve.some(function (p) {
                    return p[0] >= box.x - 2 && p[0] <= box.x + box.w + 2 && p[1] >= box.y - 3 && p[1] <= box.y + box.h + 3;
                })) continue;
                boxes.push(box);
                placed.push(Object.assign({}, c, {box: box, leader: boxDistance(c.ax, c.ay, box) > 10, below: slots[k].below}));
                return;
            }
        });
        return placed;
    }

    /** 标签：只给重点段的起点挂，在当前画布尺寸下按像素摆（avoidLayout 找空位），返回 graphic 元素，按时间先后摆。 */
    function labelGraphics(chart, ctx, onEvent, focus) {
        if (!ctx.opens.length) return [];
        var toPx = function (x, y) { return chart.convertToPixel({xAxisIndex: 0, yAxisIndex: 0}, [x, y]); };
        var curve = [];
        AXIS.forEach(function (t, i) {
            var v = valueAt(ctx.qqq, t);
            if (v != null && minuteNo(t) <= minuteNo(ctx.until || '12:00')) curve.push(toPx(i, v));
        });
        var y0 = chart.getOption().yAxis[0];
        var top = toPx(0, y0.max)[1], bottom = toPx(0, y0.min)[1];
        var left = toPx(0, 0)[0], right = toPx(AXIS.length - 1, 0)[0];
        var cands = ctx.opens.filter(function (o) { return o.important; }).map(function (o) {
            var px = toPx(o.x, o.y);
            var col = palette(o.dir);
            var text = '★ ' + hhmm(o.t) + ' ' + o.board + ' ' + o.kind;
            return {ev: o, key: o.seg, text: text, ax: px[0], ay: px[1], w: textWidth(text, 13), h: LABEL_H,
                    side: o.dir > 0 ? -1 : 1, color: c('WHITE'), border: col.strong, fill: col.strong};
        }).sort(function (a, b) { return minuteNo(a.ev.t) - minuteNo(b.ev.t); });
        var placed = avoidLayout(cands, curve, {left: left - 10, right: right + 10, top: top + 2, bottom: bottom - 2});
        return placed.map(function (p) {
            var b = p.box;
            var picked = focus && focus.seg === p.ev.seg;
            var z = picked ? 21 : 20;      // 层级要写在每个图形上：只写在组上，里面的图形不会继承，会被系列图形盖住点击
            var children = [];
            if (p.leader) {
                var ex = Math.max(b.x, Math.min(b.x + b.w, p.ax));
                var ey = Math.max(b.y, Math.min(b.y + b.h, p.ay));
                children.push({type: 'line', z: z, shape: {x1: p.ax, y1: p.ay, x2: ex, y2: ey},
                               style: {stroke: p.border, lineWidth: 1}, silent: true});
            }
            if (picked) {   // 选中的标签外面再套一圈蓝框
                children.push({type: 'rect', z: z, shape: {x: b.x - 3, y: b.y - 3, width: b.w + 6, height: b.h + 6, r: 5},
                               style: {fill: 'none', stroke: c('BLUE_7'), lineWidth: 2}, silent: true});
            }
            children.push({type: 'rect', z: z, shape: {x: b.x, y: b.y, width: b.w, height: b.h, r: 3},
                           style: {fill: p.fill || 'rgba(255,255,255,.95)', stroke: p.border, lineWidth: 1}});
            children.push({type: 'text', z: z, style: {text: p.text, x: b.x + b.w / 2, y: b.y + b.h / 2, fill: p.color,
                                                 font: 'bold 13px sans-serif', align: 'center', verticalAlign: 'middle'}});
            return {type: 'group', z: z, cursor: 'pointer', children: children,
                    onclick: function () { onEvent(p.ev); }};
        });
    }

    function totalHeight(ctx) { return 14 + INDEX_HEIGHT + LANE_GAP + LANE_HEIGHT * Math.max(ctx.lanes.length, 1) + 30; }

    class SectorWatchChart {
        constructor(container, options) {
            this.container = container;
            this.options = options || {};
            this.canvas = container && container.querySelector('[data-usm-swc-canvas]');
            this.chart = null;
            this.ctx = null;
            this.data = null;
            this.focus = null;
            this.showAll = Boolean(this.options.showAll);
            this.coreOnly = Boolean(this.options.coreOnly);
            this.sort = this.options.sort || null;
            this.stockBoards = this.options.stockBoards || [];
            this._onResize = () => { if (this.chart) { this.chart.resize(); this._drawLabels(); } };
            this._tipPosition = (point, params, dom, rect, size) => this._tipAt(point, size);
            root.addEventListener('resize', this._onResize);
        }

        _emit(name, value) {
            if (value != null && typeof this.options[name] === 'function') this.options[name](value);
        }

        /**
         * 提示框放在盘面解读整块（没有就用图表容器）右边外侧 8px，纵向跟着鼠标、收在窗口内。
         * ECharts 要的是相对图表画布左上角的坐标（CSS 像素），所以按两者的屏幕位置换算；网站内置 CSS zoom 时屏幕位置要 ÷zoom
         * 换回 CSS 像素（与公共锚定浮层 computeAnchoredBox 同一口径），否则缩放后提示框会压回色带上。
         */
        _tipAt(point, size) {
            var zoom = parseFloat(root.document.documentElement.style.zoom) || 1;
            var panel = (this.container.closest && this.container.closest('.usm-sector-watch')) || this.container;
            var box = panel.getBoundingClientRect();
            var origin = this.chart.getDom().getBoundingClientRect();
            var height = ((size && size.contentSize && size.contentSize[1]) || 0) * zoom;
            var top = origin.top + point[1] * zoom - height / 2;
            top = Math.max(8, Math.min(top, root.innerHeight - height - 8));
            return [(box.right + 8 - origin.left) / zoom, (top - origin.top) / zoom];
        }

        _minuteAt(offsetX) {
            var x = this.chart.convertFromPixel({xAxisIndex: 0}, offsetX);
            return x == null || isNaN(x) ? null : AXIS[Math.max(0, Math.min(AXIS.length - 1, Math.round(x)))];
        }

        _pickEvent(ev) {
            this._emit('onPickEvent', {t: hhmm(ev.t), board: ev.board, key: ev.key, seg: ev.seg});
        }

        _ensureChart() {
            if (this.chart || !this.canvas || !root.echarts) return;
            this.chart = root.echarts.init(this.canvas);
            this.chart.on('click', (e) => {
                if (!this.ctx || e.componentType !== 'series') return;
                if (e.seriesName === '事件' && e.data && e.data.ev) {
                    this._pickEvent(e.data.ev);
                } else if (e.seriesName === '卡片变化热区') {
                    var mark = this.ctx.marks[e.data.index];
                    this._emit('onPickEvent', {t: hhmm(mark.t), board: mark.board, key: mark.key, seg: mark.seg});
                } else if (e.seriesName === '行情段') {
                    var seg = this.ctx.segs[e.data[3]];
                    var t = (e.event && this._minuteAt(e.event.offsetX)) || hhmm(seg.start);
                    this._emit('onPickSegment', {t: t, board: seg.board, key: seg.dirKey, seg: seg.id});
                }
            });
            // 点泳道名：交出方向名与方向键（按键找成分股更准）
            // 实测按「yAxis」过滤不住，点色块也会进来（e.value 是色块的数据数组），这里再按组件类型挡一次
            this.chart.on('click', 'yAxis', (e) => {
                if (e.componentType !== 'yAxis' || typeof e.value !== 'string') return;
                var lane = this.ctx && this.ctx.lanes.filter((l) => l.board === e.value)[0];
                this._emit('onPickBoard', {board: e.value, key: lane ? lane.key : null});
            });
            // 悬停卡片变化点：图标放大，提示框换成这张卡片（提示框按 hideTip 清掉上一份内容后在点上重新弹出）
            this.chart.on('mouseover', {seriesName: '卡片变化热区'}, (e) => this._hoverMark(e.data.index));
            this.chart.on('mouseout', {seriesName: '卡片变化热区'}, () => this._hoverMark(null));
            // 点空白处选中那一分钟。只认没落在任何图形上的点击（ECharts 画布级点击先于系列点击触发，A 股时间轴 10-10 踩过）
            // 鼠标在泳道区：记下在哪条泳道，提示框只讲这一条；换了泳道（同一分钟上下移动 ECharts 不会重画提示）就清掉重弹
            this.chart.getZr().on('mousemove', (e) => {
                if (!this.ctx || this.ctx.hover.mark) return;
                var lane = this._laneAt(e.offsetX, e.offsetY, true);
                var index = lane ? this.ctx.lanes.indexOf(lane) : null;
                if (index === this.ctx.hover.lane) return;
                this.ctx.hover.lane = index;
                this.chart.dispatchAction({type: 'hideTip'});
                this.chart.dispatchAction({type: 'showTip', x: e.offsetX, y: e.offsetY});
            });
            this.chart.getZr().on('globalout', () => { if (this.ctx) this.ctx.hover.lane = null; });
            this.chart.getZr().on('click', (e) => {
                if (e.target || !this.ctx) return;
                // 点在泳道名那一列：ECharts 对截断显示的轴标签，点击判定位置和画出来的位置对不上（10-10 晚实测点文字没反应），
                // 这里按纵坐标自己换算是哪条泳道
                var lane = this._laneAt(e.offsetX, e.offsetY);
                if (lane) { this._emit('onPickBoard', {board: lane.board, key: lane.key}); return; }
                var point = [e.offsetX, e.offsetY];
                if (!this.chart.containPixel({gridIndex: 0}, point) && !this.chart.containPixel({gridIndex: 1}, point)) return;
                this._emit('onPickMinute', this._minuteAt(e.offsetX));
            });
        }

        /** 某个像素对应的泳道：默认只认泳道名那一列（画布左边到网格左边），anyX 时整行都算；不在泳道范围返回 null。 */
        _laneAt(x, y, anyX) {
            if ((!anyX && x >= GRID_LEFT) || !this.ctx.lanes.length) return null;
            var first = this.chart.convertToPixel({yAxisIndex: 2}, 0);
            if (first == null || isNaN(first)) return null;
            var index = Math.round((y - first) / LANE_HEIGHT);
            return index >= 0 && index < this.ctx.lanes.length && Math.abs(y - first - index * LANE_HEIGHT) <= LANE_HEIGHT / 2
                ? this.ctx.lanes[index] : null;
        }

        _hoverMark(index) {
            if (!this.chart || !this.ctx) return;
            var mark = index == null ? null : this.ctx.marks[index];
            if (this._hovered != null) this.chart.dispatchAction({type: 'downplay', seriesName: '卡片变化', dataIndex: this._hovered});
            this._hovered = mark ? index : null;
            this.ctx.hover.mark = mark;
            this.chart.dispatchAction({type: 'hideTip'});
            if (!mark) return;
            this.chart.dispatchAction({type: 'highlight', seriesName: '卡片变化', dataIndex: index});
            var px = this.chart.convertToPixel({xAxisIndex: 1, yAxisIndex: 2}, [mark.x, mark.lane]);
            if (px) this.chart.dispatchAction({type: 'showTip', x: px[0], y: px[1] - 3});
        }

        _drawLabels() {
            if (!this.chart || !this.ctx) return;
            var labels = labelGraphics(this.chart, this.ctx, (ev) => this._pickEvent(ev), this.focus);
            this.chart.setOption({graphic: {elements: labels}}, {replaceMerge: ['graphic']});
        }

        render(data, focus) {
            if (!this.canvas) return;
            this.data = data || {};
            this.ctx = prepare(this.data, this.showAll, this.coreOnly, this.sort);
            this._hovered = null;          // 整张图重画，之前放大的图标已经不在了
            this.focus = focus || null;
            this.canvas.style.height = totalHeight(this.ctx) + 'px';
            this._ensureChart();
            if (!this.chart) return;
            this.chart.resize();
            // 悬停提示不盖住走势和色带（用户 10-10 晚）：贴着盘面解读整块的右边显示，可以盖住右侧个股表
            this.ctx.tipPosition = this._tipPosition;
            this.ctx.stockBoards = this.stockBoards;
            this.ctx.markCard = typeof this.options.markCard === 'function' ? this.options.markCard : null;
            this.chart.setOption(buildOption(this.ctx, this.focus), true);
            this._drawLabels();
            if (root.TabChartRenderer && typeof root.TabChartRenderer.attachDebugPopover === 'function') {
                root.TabChartRenderer.attachDebugPopover(this.container, {_meta: {
                    source: '/api/us_market/sector_watch/day', trade_date: this.data.trade_date, mode: this.data.mode,
                    until: (this.data.timeline || {}).until, as_of: this.data.as_of, qqq_points: this.ctx.qqq.length,
                    lanes: this.ctx.lanes.length + ' / ' + this.ctx.total, segments: this.ctx.segs.length}});
            }
        }

        /** 右侧点开的股票所属的方向名（宿主给）；变了才重画。 */
        setStockBoards(names) {
            var next = names || [];
            if (JSON.stringify(next) === JSON.stringify(this.stockBoards)) return;
            this.stockBoards = next;
            if (this.data) this.render(this.data, this.focus);
        }

        /** 排序方式：'beat' 按跑赢大盘、'fresh' 按新鲜度、其他为默认顺序。 */
        setSort(sort) {
            this.sort = sort || null;
            if (this.data) this.render(this.data, this.focus);
        }

        setCoreOnly(coreOnly) {
            this.coreOnly = Boolean(coreOnly);
            if (this.data) this.render(this.data, this.focus);
        }

        setShowAll(showAll) {
            this.showAll = Boolean(showAll);
            if (this.data) this.render(this.data, this.focus);
        }

        resize() { this._onResize(); }

        dispose() {
            root.removeEventListener('resize', this._onResize);
            if (this.chart) this.chart.dispose();
            this.chart = null;
        }
    }

    root.UsMarketSectorWatchChart = SectorWatchChart;
    root.UsMarketSectorWatchChart.prepare = prepare;
    root.UsMarketSectorWatchChart.buildOption = buildOption;
    root.UsMarketSectorWatchChart.valueAt = valueAt;
    root.UsMarketSectorWatchChart.heatRuns = heatRuns;
    root.UsMarketSectorWatchChart.segmentText = segmentText;
    root.UsMarketSectorWatchChart.markShape = markShape;
    root.UsMarketSectorWatchChart.freshScores = freshScores;
    root.UsMarketSectorWatchChart.coreColor = coreColor;
    root.UsMarketSectorWatchChart.markHtml = markHtml;
    root.UsMarketSectorWatchChart.laneTipHtml = laneTipHtml;
})(typeof window !== 'undefined' ? window : globalThis);
