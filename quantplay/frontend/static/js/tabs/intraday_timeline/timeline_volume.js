/**
 * 盘中解析 · 量能带（主图 timeline_chart.js 调用，画在上证分时与大类泳道之间，和它们共用同一条分钟时间轴）。
 * 数据是整包里的 watch（后端 intraday_timeline_watch.py）：全市场量能逐分钟、关键指数逐分钟、量能与题材资金事件。
 * 从上到下三层：
 *   - 表头一行：右边上证50 / 创业板 / 科创50 / 中证1000 的当日涨跌（涨红跌绿），默认写最新一分钟，鼠标在图上移动时跟着悬停的分钟变。
 *     左边原来的「时刻 · 累计量能 · 预计全天 · 状态 · 涨跌家数」已去掉（10-14 用户：和分时图的时间标签挤在一起，量能只看核心的，
 *     并进下方「全市场量能」那一行的当前、预计全天、昨日、涨跌）。
 *   - 标记两行：下面一行是量能状态变化（放量苗头 / 加速放量↑ / 持续10分 / 放量结束 / 转缩量…，颜色随方向，只打标记不播报的是虚线框）；
 *     上面一行是题材主力资金（「通信+11亿」「芯片翻红」，同一档同方向并成一个；急拐播报的加粗带底色）。
 *     两行按重要性依次摆，自己那一行放不下就挪到另一行，再放不下就不挂（悬停和左侧事件流里仍看得到）。点标记选中那一分钟并定位到卡片。
 *   - 柱子：每分钟一根，高度是最近 5 分钟的成交相对「参照水平」放大了多少（开盘头几分钟窗口不够时用 3 分钟、1 分钟的）。
 *     量比本身是和近五日同时段的中位数比；参照水平（每行的 ref，后端给）取"平常水平"和"今天自己最近一小时的水平"里较低的那个，
 *     所以清淡的日子柱子按今天自己的水平画，突然放大会冒头；普通和放量的日子和"比平常多多少"是一回事。放量中参照冻结在这一轮开始时。
 *     高于参照是红、低于是绿，放量中的分钟用深红；纵轴默认到 +150%，当天超过时按当天最大值往上取整放大（2026-11-04 用户定，不再封顶），封底 −60%。
 * 本文件只出配置和图形元素（纯函数），不持有图表实例；主图负责把它们并进同一张画布、处理点击与重画。
 * 依赖：QP.c。
 */
window.IntradayTimelineVolume = (function () {
    'use strict';

    var TOP_GAP = 12;      // 分时区下沿到表头的留白
    var HEAD_H = 22;
    var TAG_H = 20;        // 标记一行的高度
    var TAG_ROWS = 2;
    var BAND_H = 58;
    var SECTION_H = TOP_GAP + HEAD_H + TAG_H * TAG_ROWS + BAND_H;
    var Y_MAX = 150;       // 纵轴上沿的默认值，当天超过时按 Y_STEP 取整放大（axisMax）
    var Y_STEP = 50;
    var Y_MIN = -60;
    var STATE_NAMES = {idle: '常态', surge: '放量中', ended: '放量后'};
    var FLOW_WORD = {flip_red: '翻红', flip_green: '翻绿', giveback: '回吐'};
    var LABEL_RANK = {accel: 0, end: 1, shrink: 2, open: 3, further: 4, sustain: 5, hint: 6, weaken: 9};
    var UP_WORDS = ['上攻', '反弹', '流入'];
    var DOWN_WORDS = ['下杀', '回落', '流出'];

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
        });
    }
    function has(v) { return v != null && !isNaN(v); }
    /** 量比（小数）→「+110%」。 */
    function ratioText(v) { return has(v) ? (v > 0 ? '+' : '') + (v * 100).toFixed(0) + '%' : '—'; }
    /** 指数涨跌（百分点）→「+1.14%」。 */
    function pointText(v, digits) { return has(v) ? (v > 0 ? '+' : '') + Number(v).toFixed(digits == null ? 2 : digits) + '%' : '—'; }
    function estimateText(v) { return has(v) ? (v / 1e12).toFixed(2) + ' 万亿' : '—'; }
    function amountText(v) {
        if (!has(v)) return '';
        var abs = Math.abs(v);
        return (v > 0 ? '+' : '−') + (abs >= 10 ? abs.toFixed(0) : abs.toFixed(1)) + '亿';
    }
    function signColor(v) { return QP.c(v > 0 ? 'RED_HEAVY' : v < 0 ? 'GREEN_HEAVY' : 'GREY_7'); }
    /** 方向词 → 颜色：上攻、反弹、流入红；下杀、回落、流出绿；滞涨、止跌橙。 */
    function dirColor(direction) {
        if (UP_WORDS.indexOf(direction) >= 0) return QP.c('RED_HEAVY');
        if (DOWN_WORDS.indexOf(direction) >= 0) return QP.c('GREEN_HEAVY');
        return QP.c('ORANGE_HEAVY');
    }
    function textWidth(text, size) {
        var w = 0;
        String(text).split('').forEach(function (ch) { w += ch.charCodeAt(0) < 256 ? size * 0.58 : size; });
        return Math.ceil(w);
    }

    /** 整包 → 量能带用的查找表；这一天没有量能数据返回 null（主图就不画这一块）。 */
    function prepare(data) {
        var w = data && data.watch;
        if (!w || !w.available || !(w.minutes || []).length) return null;
        var rowAt = {};
        w.minutes.forEach(function (row) { rowAt[row.t] = row; });
        var eventsAt = {};
        (w.events || []).forEach(function (ev) { (eventsAt[ev.seen_minute] = eventsAt[ev.seen_minute] || []).push(ev); });
        var idx = w.indexes || {};
        return {rowAt: rowAt, eventsAt: eventsAt, events: w.events || [], last: w.minutes[w.minutes.length - 1].t,
                keys: idx.keys || [], names: idx.names || {}, sources: idx.sources || {}, idxAt: idx.rows || {}};
    }

    /** 量比相对参照水平的放大幅度（小数）；参照缺失按平常水平。 */
    function ownRatio(ratio, ref) {
        if (!has(ratio)) return null;
        var base = 1 + (has(ref) ? ref : 0);
        return base > 0 ? (1 + ratio) / base - 1 : null;
    }

    /** 这一分钟柱子的高度（百分数）：5 分钟成交相对参照水平放大多少，窗口不够时退到 3 分钟、1 分钟。 */
    function barValue(row) {
        if (!row) return null;
        var v = ownRatio(has(row.r5) ? row.r5 : has(row.r3) ? row.r3 : row.r1, row.ref);
        return has(v) ? v * 100 : null;
    }

    function barColor(row, value) {
        if (value >= 0) return QP.c(row.state === 'surge' ? 'RED_HEAVY' : 'RED_3');
        return QP.c(value <= -15 ? 'GREEN_7' : 'GREEN_3');
    }

    /** 纵轴上沿（百分数）：至少 Y_MAX，当天柱子更高时往上取整，柱子不被截平。 */
    function axisMax(vctx, axis) {
        var top = Y_MAX;
        axis.forEach(function (t) {
            var v = barValue(vctx.rowAt[t]);
            if (v != null && v > top) top = v;
        });
        return Math.ceil(top / Y_STEP) * Y_STEP;
    }

    /**
     * 量能带的坐标区、坐标轴与系列，由主图并进它的配置。
     * layout：{top 分时区下沿, left, right, gridIndex, xAxisIndex, yAxisIndex, xAxisBase 主图的横轴配置, selLine 选中分钟的竖线}。
     */
    function parts(vctx, axis, layout) {
        var bars = [];
        axis.forEach(function (t) {
            var row = vctx.rowAt[t];
            var v = barValue(row);
            if (v == null) { bars.push(null); return; }
            bars.push({value: Math.max(Y_MIN, v), itemStyle: {color: barColor(row, v)}});
        });
        var refLine = function (y, text, dashed) {
            return {yAxis: y, lineStyle: {color: QP.c(dashed ? 'GREY_3' : 'GREY_5'), type: dashed ? 'dashed' : 'solid', width: 1},
                    label: {show: true, position: 'end', formatter: text, fontSize: 12, color: QP.c('GREY_7'), distance: 4}};
        };
        return {
            grid: {left: layout.left, right: layout.right, top: layout.top + TOP_GAP + HEAD_H + TAG_H * TAG_ROWS, height: BAND_H},
            xAxis: Object.assign({}, layout.xAxisBase, {gridIndex: layout.gridIndex, axisLine: {show: false},
                                                         axisLabel: Object.assign({}, layout.xAxisBase.axisLabel, {show: false})}),
            yAxis: {type: 'value', gridIndex: layout.gridIndex, min: Y_MIN, max: axisMax(vctx, axis),
                    axisLabel: {show: false}, axisLine: {show: false}, axisTick: {show: false}, splitLine: {show: false}},
            series: [
                {name: '量能', type: 'bar', xAxisIndex: layout.xAxisIndex, yAxisIndex: layout.yAxisIndex, data: bars,
                 barCategoryGap: '12%', cursor: 'pointer',
                 markLine: {silent: true, symbol: 'none', animation: false,
                            data: [refLine(0, '参照', false), refLine(100, '多一倍', true)].concat(layout.selLine || [])}},
            ],
        };
    }

    function stateText(ev) {
        var type = ev.event_type;
        var arrow = UP_WORDS.indexOf(ev.direction) >= 0 ? '↑' : DOWN_WORDS.indexOf(ev.direction) >= 0 ? '↓' : '';
        if (type === 'hint') return '放量苗头' + arrow;
        if (type === 'accel') return '加速放量' + arrow;
        if (type === 'sustain') return '持续' + ((ev.detail || {}).elapsed || '') + '分' + arrow;
        if (type === 'further') return '进一步放量' + arrow;
        if (type === 'end') return '放量结束';
        if (type === 'shrink') return '转缩量';
        if (type === 'weaken') return '减弱';
        if (type === 'open') return '开盘' + ((ev.detail || {}).volume || '放量');
        return '';   // 量能跟踪只更新解读，不挂标记
    }

    function flowText(ev) {
        return (ev.subject || '') + (FLOW_WORD[ev.event_type] || amountText(ev.amount));
    }

    /** 题材资金标记：同一档同方向并成一个，同一题材只留第一条，最多写两个题材。 */
    function flowGroups(vctx) {
        var groups = {};
        var order = [];
        vctx.events.forEach(function (ev) {
            if (ev.chain !== 'flow' || !(ev.mark || ev.voice)) return;
            var id = ev.seen_minute + '|' + (ev.amount > 0 ? 1 : -1);
            if (!groups[id]) { groups[id] = {t: ev.seen_minute, up: ev.amount > 0, events: [], seen: {}}; order.push(id); }
            var g = groups[id];
            if (g.seen[ev.subject]) return;
            g.seen[ev.subject] = true;
            g.events.push(ev);
        });
        return order.map(function (id) {
            var g = groups[id];
            var voiced = g.events.filter(function (ev) { return ev.voice; });
            var lead = voiced[0] || g.events[0];
            var shown = voiced.concat(g.events.filter(function (ev) { return !ev.voice; })).slice(0, 2);
            return {t: g.t, ev: lead, sharp: voiced.length > 0, up: g.up, text: shown.map(flowText).join(' ')};
        });
    }

    /** 两行标记的候选，按重要性排好：先量能状态（播报的在前），再急拐的资金，最后其余资金标记。 */
    function labelCandidates(vctx, pos) {
        var out = [];
        vctx.events.forEach(function (ev) {
            if (ev.chain !== 'volume' || pos[ev.seen_minute] == null) return;
            var text = stateText(ev);
            if (!text) return;
            var color = dirColor(ev.direction);
            out.push({ev: ev, x: pos[ev.seen_minute], text: text, row: 1, color: color, border: color, dash: !ev.voice,
                      bold: true, rank: (LABEL_RANK[ev.event_type] == null ? 7 : LABEL_RANK[ev.event_type]) + (ev.voice ? 0 : 4)});
        });
        flowGroups(vctx).forEach(function (g) {
            if (pos[g.t] == null) return;
            var color = QP.c(g.up ? 'RED_HEAVY' : 'GREEN_HEAVY');
            out.push({ev: g.ev, x: pos[g.t], text: g.text, row: 0, color: color, border: g.sharp ? color : null,
                      fill: g.sharp ? QP.c(g.up ? 'RED_PALE' : 'GREEN_PALE') : null, bold: g.sharp, rank: g.sharp ? 3.5 : 12});
        });
        return out.map(function (c, i) { return Object.assign(c, {seq: i}); })
            .sort(function (a, b) { return (a.rank - b.rank) || (a.seq - b.seq); });
    }

    /**
     * 在像素空间里摆两行标记（纯函数）。cands 带 ax（这一分钟的横向像素）与 w（文字宽）；
     * bounds：{left, right, top 第一行的上沿}。返回摆得下的，带 box 与所在行。
     */
    function layoutLabels(cands, bounds) {
        var rows = [[], []];
        var placed = [];
        cands.forEach(function (c) {
            var x = Math.max(bounds.left, Math.min(bounds.right - c.w, c.ax - c.w / 2));
            [c.row, 1 - c.row].some(function (row) {
                var clash = rows[row].some(function (b) { return x < b.x + b.w + 4 && b.x < x + c.w + 4; });
                if (clash) return false;
                var box = {x: x, y: bounds.top + row * TAG_H + 1, w: c.w, h: TAG_H - 3};
                rows[row].push(box);
                placed.push(Object.assign({}, c, {box: box, at: row}));
                return true;
            });
        });
        return placed;
    }

    /** 表头一行的图形元素（都带固定 id：悬停换分钟时只更新它们）。geom：{left, right, y 这一行的中线}。 */
    function headElements(vctx, t, geom) {
        var els = [];
        var x = geom.right;
        var at = vctx.idxAt[t] || {};
        vctx.keys.filter(function (key) { return key !== 'sh'; }).reverse().forEach(function (key) {
            var pct = (at[key] || [])[0];
            els.push({type: 'text', id: 'itl-vol-idx-v-' + key, z: 21, silent: true, style: {
                text: pointText(pct), x: x, y: geom.y, fill: signColor(pct), font: 'bold 13px sans-serif',
                align: 'right', verticalAlign: 'middle'}});
            x -= 58;
            var name = vctx.names[key] || key;
            els.push({type: 'text', id: 'itl-vol-idx-n-' + key, z: 21, silent: true, style: {
                text: name, x: x, y: geom.y, fill: QP.c('GREY_7'), font: '13px sans-serif',
                align: 'right', verticalAlign: 'middle'}});
            x -= textWidth(name, 13) + 14;
        });
        return els;
    }

    /** 量能带在当前画布上的像素位置。 */
    function geometry(chart, axisLength, layout) {
        var toPx = function (x, y) { return chart.convertToPixel({xAxisIndex: layout.xAxisIndex, yAxisIndex: layout.yAxisIndex}, [x, y]); };
        var bandTop = toPx(0, Y_MIN)[1] - BAND_H;   // 纵轴上沿随当天最大值变，下沿固定，从下沿往上量
        return {toPx: toPx, left: toPx(0, 0)[0], right: toPx(axisLength - 1, 0)[0], bandTop: bandTop,
                tagTop: bandTop - TAG_H * TAG_ROWS, y: bandTop - TAG_H * TAG_ROWS - HEAD_H / 2};
    }

    /** 量能带的全部图形元素：左侧标题、表头一行、两行标记。onLabel(分钟, 事件键)。 */
    function graphics(chart, vctx, ctx, layout, headMinute, onLabel) {
        var g = geometry(chart, ctx.axis.length, layout);
        var mid = g.bandTop + BAND_H / 2;
        var els = [
            {type: 'text', z: 21, silent: true, style: {text: '量能', x: g.left - 16, y: mid - 9, fill: QP.c('BLACK'),
                                                        font: 'bold 16px sans-serif', align: 'right', verticalAlign: 'middle'}},
            {type: 'text', z: 21, silent: true, style: {text: '5分钟放大', x: g.left - 16, y: mid + 11, fill: QP.c('GREY_7'),
                                                        font: '12px sans-serif', align: 'right', verticalAlign: 'middle'}},
        ].concat(headElements(vctx, headMinute || vctx.last, g));
        var cands = labelCandidates(vctx, ctx.pos).map(function (c) {
            return Object.assign(c, {ax: g.toPx(c.x, 0)[0], w: textWidth(c.text, 12) + 10});
        });
        var placed = layoutLabels(cands, {left: g.left - 10, right: g.right + 10, top: g.tagTop});
        var lower = placed.filter(function (p) { return p.at === 1; }).map(function (p) { return p.box; });
        placed.forEach(function (p) {
            var b = p.box;
            var children = [];
            // 引线从标记下沿连到柱子顶上；上面一行的标记正下方有别的标记时不画，免得穿过去
            var blocked = p.at === 0 && lower.some(function (box) { return p.ax >= box.x - 2 && p.ax <= box.x + box.w + 2; });
            if (!blocked) {
                children.push({type: 'line', shape: {x1: p.ax, y1: b.y + b.h, x2: p.ax, y2: g.bandTop + 2},
                               style: {stroke: p.color, lineWidth: 1, opacity: 0.55}, silent: true});
            }
            if (p.border || p.fill) {
                children.push({type: 'rect', shape: {x: b.x, y: b.y, width: b.w, height: b.h, r: 3},
                               style: {fill: p.fill || 'rgba(255,255,255,.95)', stroke: p.border || 'transparent', lineWidth: 1,
                                       lineDash: p.dash ? [4, 3] : null}});
            }
            children.push({type: 'text', style: {text: p.text, x: b.x + b.w / 2, y: b.y + b.h / 2, fill: p.color,
                                                 font: (p.bold ? 'bold ' : '') + '12px sans-serif', align: 'center',
                                                 verticalAlign: 'middle', stroke: p.border || p.fill ? null : '#fff',
                                                 lineWidth: p.border || p.fill ? 0 : 3}});
            els.push({type: 'group', z: 20, cursor: 'pointer', children: children,
                      onclick: function () { onLabel(p.ev.seen_minute, p.ev.key); }});
        });
        return els;
    }

    /**
     * 悬停卡片最后的量能一行（2026-11-30 用户定，原来的三五行只留一行）：这一分钟有量能状态信号时写它（播报的在前），
     * 没有但有题材资金信号时写资金（最多两条），都没有写「和平常比」那一句。这一天没有量能数据返回空串。
     */
    function tipLine(vctx, t) {
        var row = vctx && vctx.rowAt[t];
        var here = ((vctx && vctx.eventsAt[t]) || []).filter(function (ev) { return ev.chain === 'volume' || ev.voice || ev.mark; });
        var vol = here.filter(function (ev) { return ev.chain === 'volume' && ev.speech; })
            .sort(function (a, b) { return (b.voice ? 1 : 0) - (a.voice ? 1 : 0); });
        var flow = here.filter(function (ev) { return ev.chain !== 'volume' && ev.speech; })
            .sort(function (a, b) { return (b.voice ? 1 : 0) - (a.voice ? 1 : 0); });
        var body;
        if (vol.length) {
            body = '<b>量能</b> <span style="color:' + dirColor(vol[0].direction) + '">' + esc(vol[0].speech) + '</span>';
        } else if (flow.length) {
            body = '<b>题材资金</b> ' + flow.slice(0, 2).map(function (ev) {
                return '<span style="color:' + signColor(ev.amount) + '">' + esc(ev.speech) + '</span>';
            }).join('　');
        } else if (row) {
            body = '<b>量能</b> 和平常比 1分 ' + ratioText(row.r1) + ' · 3分 ' + ratioText(row.r3) + ' · 5分 ' + ratioText(row.r5)
                + ' · ' + esc(STATE_NAMES[row.state] || row.state || '');
        } else {
            return '';
        }
        return '<div class="itl-tip__vol itl-tip__vol--line">' + body + '</div>';
    }

    return {SECTION_H: SECTION_H, Y_MAX: Y_MAX, Y_MIN: Y_MIN, STATE_NAMES: STATE_NAMES, prepare: prepare, parts: parts,
            graphics: graphics, headElements: headElements, geometry: geometry, labelCandidates: labelCandidates,
            layoutLabels: layoutLabels, flowGroups: flowGroups, stateText: stateText, flowText: flowText, tipLine: tipLine,
            barValue: barValue, ownRatio: ownRatio, dirColor: dirColor, signColor: signColor, ratioText: ratioText,
            pointText: pointText, estimateText: estimateText, amountText: amountText, textWidth: textWidth};
})();
