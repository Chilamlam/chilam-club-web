/**
 * 股指期权 · 两张走势图（tab_index_option.js 调用），版面参照盘中解析：上面分时，中间量能带（只有 A 股），下面题材泳道，共用一条时间轴。
 *   A 股图在分时与量能带之间按 setGap 让出一块，全市场量能（io_turnover.js）叠在上面，每次画完经 lane.afterRender 回调重摆（2026-11-02）。
 *   - A 股（AChart）：五只期权标的当日涨跌叠加（10-26 加沪深300，暗金色）；11:30 之后画各自的上午箱体（同色虚线）；指数类事件挂在对应线上（红点涨、绿点跌），
 *     重点事件再挂小标签（只挂结构性的：跌破或突破上午箱体、开盘区间、盘整后突破（10-26 第二期）、过热、午间拖累；同一分钟几只一起的并成一个。
 *     刷新日内新高新低（idx_new_extreme，每天七八次）不挂标签，事件点画成三角（新高朝上、新低朝下），一眼和急动的圆点分开。10-14 试过把并进三问结论的
 *     急动、单边也挂上，大行情日一天十来个，压住了线——急动只留事件点，结论时刻已有竖线）；
 *     三问结论的分钟画浅灰竖线，顶上一个紫色「结论」小块（离上一个不到 15 分钟的只画小紫点），点它展开左边那张结论卡片。
 *     两个箱体接力画、不同时出现：10:30～11:30 是开盘 60 分钟区间（09:31～10:30 的最高、最低，同色点线；破位是信号，打事件点、挂标签），
 *     11:30 以后是上午箱体（09:35～11:30，同色虚线）；悬停线或图例时连同自己的箱体一起突出，浮窗里写当时用的那个箱体。
 *     量能带一行一只标的：近 5 分钟成交相对参照水平放大多少（服务端给，参照与盘中解析量能带同一套），
 *     高于参照红、低于绿，放大到 50% 以上深红；悬停行名突出那条分时线，点行名选中（可多选），选中的线加粗。
 *     泳道按推手方向排（10-26）：科技权重、其他权重、国家队与防守三条 11 行（服务端 index_option_lanes 由异动事件给出色带，行固定都出），
 *     方向行名用主牵动标的的颜色，色带里写服务端给的"方向涨跌｜主牵动标的 贡献"；悬停方向色带列方向涨跌、对各标的的贡献、
 *     成员此刻涨跌与"每动 1% 各期权约动多少"（权重 × 有效杠杆）。色带上每条事件打一个菱形点。
 *   - 美股夜盘（UsChart）：盯盘池各组等权，相对美股昨收，横轴北京时间（服务端给 08:00～15:00）。泳道按产业链分创业板方向、科创板方向，
 *     色带是这一组成片急动的时段（服务端 us_moves），倍数大的深色并在线上挂「普跌 / 普涨」标签；外盘先动、午休外盘事件是菱形点。
 *     横轴和 A 股图对齐（10-15 用户：两张图同一时刻要在同一竖线上）：11:30 以前逐分钟对齐，每分钟宽度和 09:31 的位置取 A 股图的，
 *     泳道起点同 A 股是 09:31，分时区往左延伸到纵轴刻度放得下为止，多看一段开盘前。例外（11-19 用户：要看午间外盘走势）：
 *     11:31～15:00 这 210 分钟并进 A 股下午那 120 格（foldLunch）——午休 90 分钟占 36 格、灰底写「A股午休」，下午 120 分钟占 84 格，
 *     所以下午同一竖线上美股比 A 股早一些，只有 11:30 和 15:00 两处对齐；线尾「近15分钟」和色带涨跌按逐分钟原序列算。
 *     美股线尾标签更宽时撑开 A 股图的右边距，两张图 15:00 也对齐。
 * 横轴固定是整个交易时段（服务端给的 axis，还没到的分钟是空值），线从左往右长；「当前」取 last_minute（A 股）或最后一个有数的分钟（美股）。
 * 两张图共用 LaneChart：
 *   - 线尾写「名字 当日涨跌 / 近 15 分钟涨跌」，挤在一起时上下错开，右上角写这一格式的说明；图例实心圆点；
 *     右边距按线尾标签实际要的宽度算（盘中线还没走到头时标签落在图里，右边只留数值一列，10-15 用户：右边空白太多）；
 *   - 尺寸跟着容器走（ResizeObserver）：容器看不见（切到别的页、当天还没数据三栏隐藏）时不重算，免得宽度量成 0、
 *     回来后图被压得很窄（10-15 用户报的「切回来很窄、刷新才好」）；重新看得见时自动按新宽度重画；
 *     鼠标移到图例或线上只突出那一条，其余变淡；分时区高度、量能带总高由 Tab 的尺寸按钮给（model.lineH / model.volH），泳道每行固定高；
 *   - 色带：急动、成批急动、美股大幅急动深色，稳步与美股一般急动浅色；里面写这段的涨跌（写不下写在右边，压到下一段就不写）；
 *     菱形点取每行的 ``marks``（服务端给：A 股是色带里的每条事件，美股是外盘先动、午休外盘）；
 *   - 点击：点事件点、菱形点或重点标签选中那条事件（onPick(分钟, '分钟|事件key')）；点色带选中离鼠标最近的那条事件，
 *     色带里没有事件时选中色带结束那一分钟；
 *     点分时区其他位置只选中那一分钟（onPick(HH:MM, null)）。画布级点击先于系列点击触发，所以画布点击推迟一拍，系列点击先认领。
 *   - 重点标签在像素空间里摆（placeLabels，纯函数）：按重要性依次放，贴着点放不下就往外挪并画引线，再放不下就不挂（悬停仍能看到）。
 * WiFi 调试图标经 TabChartRenderer.attachDebugPopover 挂在每张图的卡片上。
 */
window.IndexOptionChart = (function () {
    'use strict';

    // 沪深300（10-26 加的第五条线）用暗金，和其余四条、涨红跌绿、选中竖线的橙色都分得开
    var INDEX_COLORS = {cyb: 'PINK_8', kc50: 'BLUE_HEAVY', zz1000: 'CYAN_HEAVY', sz50: 'GREY_PURPLE_10', hs300: 'GOLD_DARK'};
    // 创业板方向的光模块用创业板的粉色，科创板方向三组用蓝紫青一系
    var US_COLORS = {optical: 'PINK_8', memory: 'BLUE_HEAVY', chip: 'BLUE_PURPLE_DEFAULT', equip: 'CYAN_HEAVY'};
    var US_SHORT = {memory: '存储韩国'};
    var INDEX_NAMES = {cyb: '创业板', kc50: '科创50', zz1000: '中证1000', sz50: '上证50', hs300: '沪深300'};
    var INDEX_KEY_BY_NAME = {};
    Object.keys(INDEX_NAMES).forEach(function (k) { INDEX_KEY_BY_NAME[INDEX_NAMES[k]] = k; });
    var FONT = 14;          // 图里的文字（刻度之外）
    var LEGEND_H = 46;      // 图例 + 竖线顶端的标签（A股开盘、午休、结论）
    var LINE_H = 330;       // 分时区默认高度（Tab 的「走势图高」按钮改它）
    var AXIS_GAP = 30;      // 分时区下沿到下一块：放时间刻度
    var VOL_ROW_H = 26;     // 量能带每行默认高（Tab 的「量能高」按钮改的是整条带的总高）
    var VOL_GAP = 14;       // 量能带下沿到泳道
    var SLOT_H = 24;
    var ROW_COL = 84;       // 量能带、泳道的行名一列；外侧再一列是块名
    var LEFT = 164;
    var RIGHT_MIN = 72;     // 右边距：量能带、泳道右侧的数值一列；线尾标签放不下时按需加宽（rightFor）
    var RIGHT_MAX = 240;
    var BLOCK_NAME_WIDTH = 70;     // 泳道块名一列放得下的宽度（超过就折两行）
    var LANE_TARGET_RIGHT = 180;   // 泳道右侧「数值 + 牵动标的与权重」一列要的宽度（如「−0.62% 创业板（占24%）」）
    var TAIL_SPAN = 15;
    var VOL_MAX = 1.5;      // 量能带默认上沿 +150%、下沿 −60%；当天有超出的就放宽到当天最值（volRange），柱子不削平
    var VOL_MIN = -0.6;
    var VOL_HOT = 0.5;
    var KEY_TYPES = ['box_break', 'orb_break', 'idx_breakout', 'idx_overheat', 'weight_drag_noon'];
    var TRIANGLE_TYPES = {idx_new_extreme: 1, idx_breakout: 1};   // 新高新低与盘整突破的事件点画三角
    var LABEL_GAPS = [8, 34, 60, 86];   // 每档比标签高（22）多 4，往外挪一档就不再压着上一档
    var CN_COUNT = ['', '一', '两', '三', '四', '五'];
    var LINE_W = 1.5;       // 分时线平常的粗细；悬停、选中加粗到 LINE_W_BOLD（用户按 67%～75% 缩放看，1px 太淡）
    var LINE_W_BOLD = 2.5;
    var VOL_NAME_AXIS = 4;  // 量能带行名那根轴（yAxis 0 分时，1～3 泳道，4～6 量能带）
    var HEAD_H = 20;        // 「结论」小块
    var LINE_LEFT_MIN = 56; // 美股分时区往左延伸时给纵轴刻度留的最小宽度
    // 美股图 11:31～15:00 这 210 分钟并进 A 股下午那 120 格（11-19 用户）：午休 90 分钟占 LUNCH_SLOTS 格、灰底，下午 120 分钟占其余格，
    // 11:30 以前逐分钟和 A 股同一竖线、15:00 也对齐。格数取 12 的倍数，整点半点正好落在格尾（午休每 30 分钟、下午每 30 分钟都是整数格）
    var LUNCH_SLOTS = 36;
    var PM_SLOTS = 120 - LUNCH_SLOTS;

    function c(name) { return window.QP && QP.c ? QP.c(name) : '#888'; }
    function signColor(v) { return c(v > 0 ? 'RED_HEAVY' : v < 0 ? 'GREEN_HEAVY' : 'GREY_9'); }
    function fmt(v, digits) {
        return v === null || v === undefined || isNaN(v) ? '—' : (v > 0 ? '+' : '') + v.toFixed(digits === undefined ? 2 : digits) + '%';
    }
    function at(series, i) { return series && i >= 0 && i < series.length && series[i] !== undefined ? series[i] : null; }
    function lastIndex(series) {
        for (var i = (series || []).length - 1; i >= 0; i--) if (series[i] !== null && series[i] !== undefined) return i;
        return -1;
    }
    function dot(color) {
        return '<span style="display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:5px;background:' + color + '"></span>';
    }
    function usName(key, name) { return US_SHORT[key] || name; }
    function typeTitle(type, direction) {
        var P = window.IndexOptionPanels;
        return P && P.typeTitle ? P.typeTitle(type, direction) : type;
    }
    /** 标签文字估宽：中文按字号、其他按 0.58 倍字号。 */
    function textWidth(text, size) {
        var w = 0;
        String(text).split('').forEach(function (ch) { w += ch.charCodeAt(0) < 256 ? size * 0.58 : size; });
        return Math.ceil(w);
    }
    function volText(v) { return v === null || v === undefined ? '—' : (v > 0 ? '+' : '') + (v * 100).toFixed(0) + '%'; }

    var TONE = {u: 'RED_HEAVY', d: 'GREEN_HEAVY', f: 'GREY_9'};
    function tone(x) { return x > 0 ? 'u' : x < 0 ? 'd' : 'f'; }

    /** 线尾标签：名字（线的颜色）、当日涨跌 / 近 15 分钟涨跌。 */
    function tailLabel(name, series, color) {
        var i = lastIndex(series);
        var v = at(series, i);
        var d = i >= TAIL_SPAN && at(series, i - TAIL_SPAN) !== null ? v - series[i - TAIL_SPAN] : null;
        var rich = {n: {color: color, fontWeight: 'bold', fontSize: FONT, padding: [0, 5, 0, 0]},
                    m: {color: c('GREY_6'), fontSize: FONT, padding: [0, 3]}};
        Object.keys(TONE).forEach(function (k) {
            rich['v' + k] = {color: c(TONE[k]), fontSize: FONT, fontWeight: 'bold'};
            rich['s' + k] = {color: c(TONE[k]), fontSize: FONT};
        });
        var text = '{n|' + name + '}{v' + tone(v) + '|' + fmt(v) + '}{m|/}{s' + tone(d) + '|' + fmt(d) + '}';
        return {show: i >= 0, distance: 6, formatter: function () { return text; }, rich: rich};
    }

    function lineSeries(id, name, color, data, bold) {
        return {id: id, name: name, type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: data, symbol: 'none', connectNulls: true,
                triggerLineEvent: true, lineStyle: {width: bold ? LINE_W_BOLD : LINE_W, color: color}, itemStyle: {color: color},
                z: bold ? 4 : 3, emphasis: {focus: 'series', blurScope: 'coordinateSystem', lineStyle: {width: LINE_W_BOLD}},
                endLabel: tailLabel(name, data, color), labelLayout: {moveOverlap: 'shiftY'}};
    }

    function bandItem(bands, api) {
        var b = bands[api.value(3)];
        var a = api.coord([api.value(0), api.value(2)]);
        var z = api.coord([api.value(1), api.value(2)]);
        var size = api.size([1, 1]);
        var half = Math.max(size[0] / 2, 1);
        var h = Math.max(size[1] * 0.68, 8);
        var x0 = a[0] - half;
        var x1 = z[0] + half;
        var y = a[1] - h / 2;
        var up = b.band.direction > 0;
        var flat = !b.band.direction;    // 国家队宽基放量那 5 分钟价格没动：灰色
        var deep = !!b.band.strong;
        var fill = flat ? (deep ? 'GREY_6' : 'GREY_3') : (deep ? (up ? 'RED_7' : 'GREEN_7') : (up ? 'RED_1' : 'GREEN_1'));
        var children = [{type: 'rect', shape: {x: x0, y: y, width: Math.max(x1 - x0, 3), height: h, r: 3},
                         style: {fill: c(fill)}}];
        if (b.focus) {
            children.push({type: 'rect', shape: {x: x0 - 1.5, y: y - 1.5, width: Math.max(x1 - x0, 3) + 3, height: h + 3, r: 3},
                           style: {fill: 'none', stroke: c('ORANGE_VERY_HEAVY'), lineWidth: 2}});
        }
        var width = textWidth(b.label, FONT);
        // 色带里写字时让开菱形点：字压到点上就挪到这个点后面，挪完放不下就写到右边
        var tx = x0 + 6;
        (b.dots || []).map(function (x) { return api.coord([x, api.value(2)])[0]; }).sort(function (p, q) { return p - q; })
            .forEach(function (px) { if (px + 7 > tx && px - 7 < tx + width) tx = px + 9; });
        var inside = deep && tx + width <= x1 - 4;
        // 写在右边会压到同一行下一段色带时不写（悬停仍能看到）
        var room = b.next === null ? Infinity : api.coord([b.next, api.value(2)])[0] - half - x1;
        if (b.label && (inside || room >= width + 14)) {
            // 写在右边时让开色带末端的菱形点
            children.push({type: 'text', z2: 10, style: {text: b.label, x: inside ? tx : x1 + 10, y: y + h / 2,
                                                         fill: inside ? '#fff' : c(flat ? 'GREY_9' : (up ? 'RED_HEAVY' : 'GREEN_HEAVY')),
                                                         font: 'bold ' + FONT + 'px sans-serif', verticalAlign: 'middle', align: 'left'}});
        }
        return {type: 'group', children: children};
    }

    /**
     * 量能带的上下沿：默认 +150% / −60%，当天任何一行超出就放宽到当天最值（10-15 用户：10-13 午后创业板放到 +225%，
     * 封顶后 13:01～13:15 一段被削成平顶，看着像数据截断）。各行共用一个范围，柱子高低在行与行之间可比。
     */
    function volRange(rows) {
        var hi = VOL_MAX, lo = VOL_MIN;
        rows.forEach(function (r) {
            (r.values || []).forEach(function (v) {
                if (v === null || v === undefined || !isFinite(v)) return;
                if (v > hi) hi = v;
                if (v < lo) lo = v;
            });
        });
        return {hi: hi, lo: lo};
    }

    /** 量能带一根柱子（或一行的零线）：每行按 volRange 的上下沿分配高度，零线以上红、以下绿，放大 50% 以上深红。 */
    function volItem(api, range) {
        var hi = range.hi, lo = range.lo;
        var row = api.value(1);
        var center = api.coord([api.value(0), row]);
        var rowH = api.size([0, 1])[1];
        var usable = rowH - 6;
        var top = center[1] - rowH / 2 + 3;
        var zero = top + usable * hi / (hi - lo);
        if (api.value(3) === 1) {
            var end = api.coord([api.value(2), row]);
            return {type: 'line', shape: {x1: center[0], y1: zero, x2: end[0], y2: zero}, style: {stroke: c('GREY_2'), lineWidth: 1}};
        }
        var v = Math.max(lo, Math.min(hi, api.value(2)));
        var h = Math.abs(v) * usable / (hi - lo);
        var w = Math.max(api.size([1, 0])[0] * 0.75, 1);
        var fill = v >= VOL_HOT ? c('RED_HEAVY') : (v > 0 ? c('RED_3') : c('GREEN_3'));
        return {type: 'rect', shape: {x: center[0] - w / 2, y: v > 0 ? zero - h : zero, width: w, height: Math.max(h, 0.5)},
                style: {fill: fill}};
    }

    /**
     * 重点标签摆放（像素空间，纯函数）。``items`` 按重要性排好：{x, y, w, h, side}（side −1 放在点上方，1 放下方）；
     * ``bounds``：{left, right, top, bottom}。返回放下了的，带 ``box``（x, y, w, h）与 ``gap``（离点多远）。
     */
    function placeLabels(items, bounds) {
        var placed = [];
        var hit = function (a, b) { return a.x < b.x + b.w + 4 && b.x < a.x + a.w + 4 && a.y < b.y + b.h + 2 && b.y < a.y + a.h + 2; };
        items.forEach(function (it) {
            for (var k = 0; k < LABEL_GAPS.length; k++) {
                var gap = LABEL_GAPS[k];
                var y = it.side < 0 ? it.y - gap - it.h : it.y + gap;
                var x = Math.max(bounds.left, Math.min(bounds.right - it.w, it.x - it.w / 2));
                var box = {x: x, y: y, w: it.w, h: it.h};
                if (y < bounds.top || y + it.h > bounds.bottom) continue;
                if (placed.some(function (p) { return hit(p.box, box); })) continue;
                placed.push(Object.assign({}, it, {box: box, gap: gap}));
                return;
            }
        });
        return placed;
    }

    /** 线尾标签的纯文字（去掉富文本标记）。 */
    function plainTail(series) {
        var f = series.endLabel && series.endLabel.formatter;
        return String(typeof f === 'function' ? f() : '').replace(/\{[a-z]+\|([^}]*)\}/g, '$1');
    }

    /** 右边距：每条线的线尾标签宽度减去线头右边还剩的绘图宽度，取最大的，夹在 RIGHT_MIN～RIGHT_MAX。 */
    function rightFor(lines, axisLen, width) {
        var right = RIGHT_MIN;
        for (var pass = 0; pass < 2; pass++) {   // 右边距改了绘图宽度跟着变，再算一遍就稳定
            var plotW = Math.max(200, width - LEFT - right);
            var need = RIGHT_MIN;
            lines.forEach(function (s) {
                if (!s.endLabel || !s.endLabel.show) return;
                var w = textWidth(plainTail(s), FONT) + 30;   // 名字后、斜杠两侧的留白，离线头的距离与余量
                var last = lastIndex(s.data);
                var room = axisLen > 1 && last >= 0 ? (axisLen - 1 - last) / (axisLen - 1) * plotW : 0;
                need = Math.max(need, w - room);
            });
            right = Math.min(RIGHT_MAX, Math.ceil(need));
        }
        return right;
    }

    /**
     * 一张「分时（+ 量能带）+ 泳道」图。``pickable(minute)`` 决定点分时区能不能选那一分钟（美股夜盘 09:31 前不能选）。
     */
    function LaneChart(host, onPick, pickable) {
        this.host = host;
        this.onPick = onPick;
        this.pickable = pickable || function () { return true; };
        this.chart = window.echarts ? window.echarts.init(host) : null;
        this.model = null;
        this._claimed = false;
        var self = this;
        if (this.chart) {
            // 画布点击先于系列点击触发：推迟一拍，系列点击（事件点、菱形点）先认领
            this.chart.getZr().on('click', function (e) {
                var pt = [e.offsetX, e.offsetY];
                setTimeout(function () {
                    if (self._claimed) { self._claimed = false; return; }
                    self._click(pt);
                }, 0);
            });
            this.chart.on('click', function (params) {
                var row = self._rowLine(params);
                if (row) {
                    self._claimed = true;
                    if (self.model.onToggleLine) self.model.onToggleLine(row.key);
                    return;
                }
                var ev = params && params.data && params.data.ev;
                if (ev) self._pickEvent(ev);
            });
            // 悬停量能带行名、或悬停一条分时线：连同它的箱体、事件点一起突出（同名系列），其余变淡
            var hover = function (type) {
                return function (params) {
                    var row = self._rowLine(params);
                    var name = row ? row.line : (params && params.seriesType === 'line' && /-line$/.test(params.seriesId || '')
                        ? params.seriesName : null);
                    if (name) self.chart.dispatchAction({type: type, seriesName: name});
                };
            };
            this.chart.on('mouseover', hover('highlight'));
            this.chart.on('mouseout', hover('downplay'));
            if (typeof window.ResizeObserver === 'function') {
                var size = '';
                this._observer = new window.ResizeObserver(function (entries) {
                    var box = entries[0] && entries[0].contentRect;
                    if (!box || box.width < 1) return;   // 看不见时不重算
                    var now = Math.round(box.width) + 'x' + Math.round(box.height);
                    if (now === size) return;
                    size = now;
                    self.resize();
                });
                this._observer.observe(host);
            }
        }
    }

    /** 鼠标在量能带行名上：返回那一行（{key, line}），其余返回 null。 */
    LaneChart.prototype._rowLine = function (params) {
        var m = this.model;
        if (!m || !params || params.componentType !== 'yAxis' || params.yAxisIndex !== VOL_NAME_AXIS) return null;
        return (m.volRows || []).filter(function (r) { return r.key === params.value && r.line; })[0] || null;
    };

    LaneChart.prototype._pickEvent = function (ev) {
        this._claimed = true;
        if (this.onPick) this.onPick(ev.minute, ev.minute + '|' + ev.key);
    };

    LaneChart.prototype._click = function (pt) {
        var m = this.model;
        if (!m || !this.onPick) return;
        if (m.slots.length && this.chart.containPixel({gridIndex: 1}, pt)) {
            var v = this.chart.convertFromPixel({seriesId: 'lanes'}, pt);
            var x = Math.round(v[0]);
            var r = Math.round(v[1]);
            var hit = m.bands.filter(function (b) { return b.slot === r && x >= b.x0 - 1 && x <= b.x1 + 1; })[0];
            if (hit && hit.band.events.length) {
                // 吸附到这段里离鼠标最近的那条事件
                var best = null;
                hit.band.events.forEach(function (ev) {
                    var d = Math.abs((m.pos[ev.minute] === undefined ? hit.x1 : m.pos[ev.minute]) - x);
                    if (!best || d <= best.d) best = {ev: ev, d: d};
                });
                this.onPick(best.ev.minute, best.ev.minute + '|' + best.ev.key);
            } else if (hit && this.pickable(m.axis[hit.x1])) {
                this.onPick(m.axis[hit.x1], null);
            }
            return;
        }
        if (!this.chart.containPixel({gridIndex: 0}, pt)) return;
        var i = Math.round(this.chart.convertFromPixel({gridIndex: 0}, pt)[0]);
        var minute = m.axis[Math.max(0, Math.min(m.axis.length - 1, i))];
        if (minute && this.pickable(minute)) this.onPick(minute, null);
    };

    /** 泳道行与色带：行按泳道顺序展开（每条泳道第一行写泳道名），色带带上横轴下标、行号、标签与是否选中。 */
    function laneModel(model, pos) {
        var slots = [];
        var bands = [];
        var dots = [];
        (model.lanes || []).forEach(function (lane) {
            lane.rows.forEach(function (row, j) {
                var slot = slots.length;
                // 行名「光模块·创业板」：左边只写方向名，牵动的标的挪到右边数值旁边（左列只放得下 5 个字，10-26 用户报省略号）
                var full = String(model.rowName ? model.rowName(row) : row.name);
                var cut = full.indexOf('·');
                slots.push({key: row.key, name: cut > 0 ? full.slice(0, cut) : full, target: cut > 0 ? full.slice(cut + 1) : '',
                            lane: lane.name, first: j === 0});
                (row.marks || []).forEach(function (ev) {
                    if (pos[ev.minute] !== undefined) dots.push({x: pos[ev.minute], slot: slot, ev: ev});
                });
                row.bands.forEach(function (band, k) {
                    if (pos[band.start] === undefined || pos[band.end] === undefined) return;
                    var next = row.bands[k + 1];
                    var move = model.bandMove ? model.bandMove(row.key, pos[band.start], pos[band.end], band) : null;
                    var x0 = pos[band.start], x1 = pos[band.end];
                    bands.push({slot: slot, x0: x0, x1: x1, band: band, row: slots[slot],
                                dots: (row.marks || []).map(function (ev) { return pos[ev.minute]; })
                                    .filter(function (x) { return x !== undefined && x >= x0 && x <= x1; }),
                                next: next && pos[next.start] !== undefined ? pos[next.start] : null,
                                // 服务端给了字（方向行"方向涨跌｜主牵动标的 贡献"、红利防守行写哪一组）就用它，否则按这一行的走势算这段涨跌
                                label: band.label || (move === null ? '' : fmt(move)),
                                focus: !!model.focusKey && band.events.some(function (e) { return e.minute + '|' + e.key === model.focusKey; })});
                });
            });
        });
        return {slots: slots, bands: bands, dots: dots};
    }

    /** 左侧两列的类目轴（内侧行名、外侧块名）与右侧数值轴，泳道和量能带共用这一套写法。 */
    function rowAxes(gridIndex, rows, colorOf, valueOf) {
        var rich = {};
        rows.forEach(function (s, i) {
            var color = colorOf ? colorOf(s.key) : null;
            rich['r' + i] = {color: color || c('BLACK'), fontSize: FONT, fontWeight: color ? 'bold' : 'normal'};
            if (s.picked) {
                Object.assign(rich['r' + i], {backgroundColor: '#fff4e0', borderColor: color || c('GREY_5'), borderWidth: 1,
                                              borderRadius: 3, padding: [1, 4]});
            }
        });
        var valueRich = {};
        Object.keys(TONE).forEach(function (k) { valueRich[k] = {color: c(TONE[k]), fontSize: FONT}; });
        // 方向行牵动的标的：用这只标的的线色，左边留 8 像素和涨跌数字隔开（10-26 用户：灰字挤在数字上）
        valueRich.t = {color: c('GREY_9'), fontSize: FONT - 1, padding: [0, 0, 0, 8]};
        Object.keys(INDEX_NAMES).forEach(function (k) {
            valueRich['t_' + k] = {color: c(INDEX_COLORS[k]), fontSize: FONT - 1, fontWeight: 'bold', padding: [0, 0, 0, 8]};
        });
        var keys = rows.map(function (s) { return s.key; });
        return [
            {type: 'category', gridIndex: gridIndex, data: keys, inverse: true, position: 'left', axisTick: {show: false},
             axisLine: {show: false},
             triggerEvent: rows.some(function (s) { return s.line; }),
             axisLabel: {interval: 0, width: ROW_COL - 8, overflow: 'truncate', rich: rich,
                         formatter: function (v, i) { return rows[i] ? '{r' + i + '|' + rows[i].name + '}' : ''; }},
             splitLine: {show: true, interval: function (i) { return !!(rows[i] && rows[i].first) && i > 0; },
                         lineStyle: {color: c('GREY_2')}}},
            {type: 'category', gridIndex: gridIndex, data: rows.map(function (s) { return s.first ? s.lane : ''; }), inverse: true,
             position: 'left', offset: ROW_COL, axisTick: {show: false}, axisLine: {show: false}, splitLine: {show: false},
             // 块名一列只放得下 4 个字：更长的（如「国家队与防守」）在第 3 个字后折成两行，免得左边被截（10-26 用户报）
             // 按实际宽度判断（「中证1000」放得下不折）；折行时第一行对齐本组第一行、第二行落在第二行，不往上顶到上一组
             axisLabel: {interval: 0, fontSize: FONT, fontWeight: 'bold', color: c('BLACK'),
                         rich: {w: {fontSize: FONT, fontWeight: 'bold', color: c('BLACK'), lineHeight: 16, padding: [16, 0, 0, 0]}},
                         formatter: function (v) {
                             return v && textWidth(v, FONT) > BLOCK_NAME_WIDTH ? '{w|' + v.slice(0, 3) + '\n' + v.slice(3) + '}' : v;
                         }}},
            {type: 'category', gridIndex: gridIndex, data: keys, inverse: true, position: 'right',
             axisTick: {show: false}, axisLine: {show: false}, splitLine: {show: false},
             axisLabel: {interval: 0, rich: valueRich, formatter: function (v, i) {
                 var x = rows[i] && valueOf ? valueOf(rows[i].key) : null;
                 var value = x === null || x === undefined ? '' : '{' + tone(x) + '|' + (rows[i].text ? rows[i].text(x) : fmt(x)) + '}';
                 var key = rows[i] && rows[i].target ? INDEX_KEY_BY_NAME[rows[i].target.split('（')[0]] : null;   // 「创业板（占23%）」取标的名定颜色
                 var target = rows[i] && rows[i].target ? '{' + (key ? 't_' + key : 't') + '|' + rows[i].target + '}' : '';
                 return value + target;
             }}},
        ];
    }

    LaneChart.prototype.render = function (model) {
        if (!this.chart) return;
        var axis = model.axis;
        var pos = {};
        axis.forEach(function (m, i) { pos[m] = i; });
        // 横轴上没有的分钟（美股图的午休）落到指定分钟上，色带、菱形点、选中竖线都按它画
        Object.keys(model.alias || {}).forEach(function (m) { if (pos[model.alias[m]] !== undefined) pos[m] = pos[model.alias[m]]; });
        var lanes = laneModel(model, pos);
        var slots = lanes.slots;
        var bands = lanes.bands;
        var vol = model.volume || null;   // {rows: [{key, name, values}], valueOf(key)}
        this._lastModel = model;
        var lineH = model.lineH || LINE_H;
        // gapTop 起往下让出 model.gapH（A 股图的全市场量能，io_turnover.js 叠在这里），量能带和泳道跟着下移
        var gapTop = LEGEND_H + lineH + AXIS_GAP;
        var volTop = gapTop + (model.gapH || 0);
        var volH = vol ? (model.volH || VOL_ROW_H * vol.rows.length) : 0;
        var laneTop = vol ? volTop + volH + VOL_GAP : volTop;
        var rows = Math.max(slots.length, 1);
        var height = laneTop + SLOT_H * rows + 14;
        this.model = {axis: axis, pos: pos, slots: slots, bands: bands, keys: model.keys || [], lineH: lineH, gapTop: gapTop,
                      laneTop: laneTop, empty: slots.length ? '' : (model.emptyLanes || '暂无异动'), heads: model.heads || [],
                      volRows: vol ? vol.rows : [], onToggleLine: vol ? vol.onToggle : null,
                      xLabel: model.xLabel, xFormat: model.xFormat};
        if (this.host.style.height !== height + 'px') {
            this.host.style.height = height + 'px';
            if (this.host.clientWidth > 0 || !window.ResizeObserver) this.chart.resize();   // 看不见时等重新看得见再量
        }
        // layout：美股图按 A 股图对齐时给定的左右边距与起点（分时区、泳道各一个）；否则按线尾标签算右边距
        var layout = model.layout || null;
        var right = layout ? layout.right : Math.max(this.minRight || 0, this.needRight(model.lines || [], axis.length));
        // 泳道右边要放「数值 + 牵动标的」（如「−0.62% 科创50」），右边距至少留够这一列
        if (!layout && slots.some(function (s) { return s.target; })) right = Math.max(right, LANE_TARGET_RIGHT);
        var lineLeft = layout ? layout.lineLeft : LEFT;
        var laneLeft = layout ? layout.laneLeft : LEFT;
        Object.assign(this.model, {right: right, lineLeft: lineLeft, laneLeft: laneLeft});
        var sel = model.selected && pos[model.selected] !== undefined ? axis[pos[model.selected]] : null;
        var selLine = sel ? [{xAxis: sel, lineStyle: {color: c('ORANGE_VERY_HEAVY'), width: 1.5, type: 'solid'}, label: {show: false}}] : [];
        // 灰底时段（美股图的 A 股午休）：分时区写名字，泳道只铺底；悬停别的线时不跟着变淡
        var area = function (named) {
            return (model.areas || []).length ? {silent: true, animation: false, blur: {itemStyle: {opacity: 1}, label: {opacity: 1}},
                data: model.areas.map(function (a) {
                    return [{xAxis: a.from, itemStyle: {color: c('GREY_0')},
                             label: {show: named, position: 'top', formatter: a.label, fontSize: 13, color: c('GREY_9')}}, {xAxis: a.to}];
                })} : null;
        };
        var lines = model.lines.slice();
        if (lines.length) {
            lines[0] = Object.assign({}, lines[0], {markLine: {symbol: 'none', silent: true, animation: false,
                data: (model.marks || []).concat(selLine)}});
        }
        // 分时区的灰底挂在一个不进图例的空系列上：挂在第一条线上的话，点图例关掉那条线灰底也跟着没了
        var areaHost = area(true) ? [{id: 'areas', name: '', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: [], silent: true,
                                      markArea: area(true)}] : [];
        var tooltip = model.tooltip;
        var grids = [{left: lineLeft, right: right, top: LEGEND_H, height: lineH},
                     {left: laneLeft, right: right, top: laneTop, height: SLOT_H * rows}];
        var xAxes = [
            {type: 'category', data: axis, gridIndex: 0, boundaryGap: false, axisTick: {show: false},
             min: layout ? layout.lineMin : null, axisLine: {lineStyle: {color: c('GREY_3')}},
             axisLabel: {fontSize: 13, color: c('GREY_9'), interval: model.xLabel, formatter: model.xFormat}},
            {type: 'category', data: axis, gridIndex: 1, boundaryGap: false, axisTick: {show: false}, axisLine: {show: false},
             min: layout ? layout.laneMin : null, axisLabel: {show: false}},
        ];
        var yAxes = [
            // 指数日内常在 ±3% 以内，整数刻度会出现重复的标签，这里固定 1 位小数（百分比轴 0 位小数默认的例外）
            {type: 'value', gridIndex: 0, scale: true, splitNumber: 5, minInterval: 0.1,   // 开盘头几分钟幅度极小也不出重复刻度
             axisLabel: {fontSize: 13, color: c('GREY_9'), formatter: function (v) { return v.toFixed(1) + '%'; }},
             splitLine: {lineStyle: {color: c('GREY_1')}}},
        ].concat(rowAxes(1, slots, model.rowColor, model.rowValue));
        var lanesSeries = {
            id: 'lanes', name: '泳道', type: 'custom', xAxisIndex: 1, yAxisIndex: 1, clip: true, cursor: 'pointer',
            data: bands.map(function (b, i) { return [b.x0, b.x1, b.slot, i]; }), encode: {x: [0, 1], y: 2},
            renderItem: function (params, api) { return bandItem(bands, api); },
            markLine: {symbol: 'none', silent: true, animation: false, data: selLine}, markArea: area(false),
        };
        var laneDots = {
            id: 'lane-events', name: '泳道事件', type: 'scatter', xAxisIndex: 1, yAxisIndex: 1, symbol: 'diamond', symbolSize: 11,
            z: 6, cursor: 'pointer', itemStyle: {borderColor: '#fff', borderWidth: 1.5},
            data: lanes.dots.map(function (d) {
                return {value: [d.x, d.slot], ev: d.ev, itemStyle: {color: signColor(d.ev.direction)}};
            }),
        };
        var series = areaHost.concat(lines).concat(model.extra || []).concat([lanesSeries, laneDots]);
        if (vol) {
            grids.push({left: laneLeft, right: right, top: volTop, height: volH});
            xAxes.push({type: 'category', data: axis, gridIndex: 2, boundaryGap: false, axisTick: {show: false},
                        axisLine: {show: false}, axisLabel: {show: false}});
            var volRows = vol.rows.map(function (r, i) {
                return {key: r.key, name: r.name, lane: '量能', first: i === 0, text: volText, line: r.line, picked: r.picked};
            });
            yAxes = yAxes.concat(rowAxes(2, volRows, model.rowColor, vol.valueOf).map(function (a, k) {
                return k === 0 ? Object.assign(a, {splitLine: {show: false}}) : a;
            }));
            var data = [];
            var range = volRange(vol.rows);
            vol.rows.forEach(function (r, j) {
                data.push([0, j, axis.length - 1, 1]);
                r.values.forEach(function (v, i) { if (v !== null && v !== undefined) data.push([i, j, v, 0]); });
            });
            series.push({id: 'volume', name: '量能', type: 'custom', xAxisIndex: 2, yAxisIndex: 4, silent: true, clip: true,
                         data: data, encode: {x: 0, y: 1}, renderItem: function (params, api) { return volItem(api, range); },
                         markLine: {symbol: 'none', silent: true, animation: false, data: selLine}});
        }
        this.chart.setOption({
            animation: false,
            legend: {data: model.legend, top: 4, left: 'center', icon: 'circle', itemWidth: 10, itemHeight: 10,
                     textStyle: {fontSize: FONT}},
            grid: grids,
            axisPointer: {link: [{xAxisIndex: 'all'}], lineStyle: {color: c('GREY_5'), type: 'dashed'}},
            tooltip: {trigger: 'axis', confine: true, transitionDuration: 0, axisPointer: {type: 'line'},
                      backgroundColor: 'rgba(255,255,255,.97)', borderColor: c('GREY_3'),
                      textStyle: {fontSize: FONT, color: c('BLACK')}, extraCssText: 'max-width:540px;white-space:normal;',
                      formatter: function (params) {
                          var label = params && params[0] ? params[0].axisValue : null;
                          var i = pos[label];
                          if (i === undefined || !tooltip) return '';
                          return tooltip(i, bands.filter(function (b) { return b.x0 <= i && i <= b.x1; }));
                      }},
            xAxis: xAxes, yAxis: yAxes, series: series,
        }, true);
        this._decorate();
        if (window.TabChartRenderer && typeof window.TabChartRenderer.attachDebugPopover === 'function') {
            window.TabChartRenderer.attachDebugPopover(this.host.parentNode, {_meta: model.meta});
        }
        if (this.afterRender) this.afterRender(this.model);   // 叠在让出位置上的那一块按最新的边距、横轴重摆
        if (this.onLayout) this.onLayout();
    };

    /** 这些线的线尾标签要的右边距（按当前容器宽度）。 */
    LaneChart.prototype.needRight = function (lines, axisLen) {
        return rightFor(lines, axisLen, this.host.clientWidth || (this.chart.getWidth && this.chart.getWidth()) || 1100);
    };

    /** 右边距下限（美股图的线尾标签更宽时由它撑开 A 股图，两张图的 15:00 才在同一竖线上）；变了就重画。 */
    LaneChart.prototype.setMinRight = function (v) {
        if (this.minRight === v) return;
        this.minRight = v;
        if (this._lastModel && this.model) this.render(this._lastModel);
    };

    /** 分时区横轴两端的像素位置（相对页面），给美股图对齐用；没画或看不见时返回 null。 */
    LaneChart.prototype.geometry = function () {
        var m = this.model;
        if (!this.chart || !m || !m.axis.length || !this.host.clientWidth || !this.chart.convertToPixel) return null;
        var n = m.axis.length;
        var x0 = this.chart.convertToPixel({xAxisIndex: 0}, m.axis[0]);
        var x1 = this.chart.convertToPixel({xAxisIndex: 0}, m.axis[n - 1]);
        if (!isFinite(x0) || !isFinite(x1) || x1 <= x0) return null;
        var left = this.host.getBoundingClientRect().left;
        return {first: m.axis[0], last: m.axis[n - 1], n: n, x0: left + x0, x1: left + x1};
    };

    /** 画布尺寸定下来之后再摆的图形：线尾说明、泳道空行提示、「结论」小块、重点标签（像素空间）。 */
    LaneChart.prototype._decorate = function () {
        var m = this.model;
        if (!this.chart || !m) return;
        var self = this;
        var elements = [{type: 'text', id: 'tail-note', right: 8, top: LEGEND_H - 20,
                         style: {text: '线尾：当日 / 近15分钟', fill: c('GREY_9'), font: '13px sans-serif'}}];
        if (m.empty) {
            elements.push({type: 'text', id: 'lane-empty', left: (m.laneLeft || LEFT) + 8, top: m.laneTop + 4,
                           style: {text: m.empty, fill: c('GREY_9'), font: FONT + 'px sans-serif'}});
        }
        if (m.heads.length && this.chart.convertToPixel) {
            m.heads.forEach(function (h, n) {
                var x = self.chart.convertToPixel({xAxisIndex: 0, yAxisIndex: 0}, [h.x, 0]);
                if (!x || !isFinite(x[0])) return;
                var pick = function () { self._pickEvent(h.ev); };
                var w = textWidth('结论', 13) + 12;
                elements.push(h.show
                    ? {type: 'group', id: 'head-' + n, z: 21, cursor: 'pointer', onclick: pick, children: [
                        {type: 'rect', shape: {x: x[0] - w / 2, y: LEGEND_H - HEAD_H - 2, width: w, height: HEAD_H, r: 3},
                         style: {fill: c('BLUE_PURPLE_DEFAULT')}},
                        {type: 'text', style: {x: x[0], y: LEGEND_H - HEAD_H / 2 - 2, text: '结论', fill: '#fff', align: 'center',
                                               verticalAlign: 'middle', font: 'bold 13px sans-serif'}}]}
                    : {type: 'circle', id: 'head-' + n, z: 21, cursor: 'pointer', onclick: pick,
                       shape: {cx: x[0], cy: LEGEND_H - 6, r: 4}, style: {fill: c('BLUE_PURPLE_DEFAULT')}});
            });
        }
        if (m.keys.length && this.chart.convertToPixel) {
            var toPx = function (i, y) { return self.chart.convertToPixel({xAxisIndex: 0, yAxisIndex: 0}, [i, y]); };
            var corner = toPx(0, 0);
            var width = this.chart.getWidth ? this.chart.getWidth() : 0;
            var bounds = {left: m.lineLeft || LEFT, right: width - (m.right || RIGHT_MIN), top: LEGEND_H, bottom: LEGEND_H + m.lineH};
            var items = m.keys.map(function (k) {
                var px = toPx(k.x, k.y);
                return Object.assign({}, k, {x: px[0], y: px[1], w: textWidth(k.name + k.title, FONT) + 14, h: 22});
            }).filter(function (k) { return corner && isFinite(k.x) && isFinite(k.y); });
            placeLabels(items, bounds).forEach(function (p, n) {
                var ink = c(p.warn ? 'ORANGE_VERY_HEAVY' : (p.direction > 0 ? 'RED_HEAVY' : 'GREEN_HEAVY'));
                var edge = p.side < 0 ? p.box.y + p.box.h : p.box.y;
                var children = [];
                if (p.gap > LABEL_GAPS[0]) {
                    children.push({type: 'line', shape: {x1: p.x, y1: p.y, x2: p.box.x + p.box.w / 2, y2: edge},
                                   style: {stroke: ink, lineWidth: 1, opacity: 0.7}});
                }
                children.push({type: 'rect', shape: {x: p.box.x, y: p.box.y, width: p.box.w, height: p.box.h, r: 3},
                               style: {fill: '#fff', stroke: ink, lineWidth: 1}});
                children.push({type: 'text', style: {x: p.box.x + 7, y: p.box.y + p.box.h / 2, verticalAlign: 'middle',
                                                     text: '{n|' + p.name + '}{t|' + p.title + '}',
                                                     rich: {n: {fill: p.nameColor, fontWeight: 'bold', fontSize: FONT},
                                                            t: {fill: ink, fontWeight: 'bold', fontSize: FONT}}}});
                elements.push({type: 'group', id: 'key-' + n, z: 20, cursor: 'pointer', children: children,
                               onclick: function () {
                                   if (p.ev) { self._pickEvent(p.ev); return; }
                                   self._claimed = true;
                                   var minute = m.axis[p.minute];
                                   if (minute && self.pickable(minute) && self.onPick) self.onPick(minute, null);
                               }});
            });
        }
        this.chart.setOption({graphic: elements}, {replaceMerge: ['graphic']});
    };

    /** 按容器当前尺寸重画（右边距跟着宽度变）；容器看不见时不动。 */
    LaneChart.prototype.resize = function () {
        if (!this.chart || (this.host.clientWidth === 0 && this.host.isConnected && window.ResizeObserver)) return;
        this.chart.resize();
        if (this._lastModel) this.render(this._lastModel);
        else this._decorate();
    };

    LaneChart.prototype.clear = function (message) {
        if (!this.chart) return;
        this.model = null;
        this.chart.clear();
        this.host.setAttribute('data-empty', message);
    };

    // ── A 股 ─────────────────────────────────────────────
    function rangeLine(id, name, color, axis, y, from, to, type) {
        return {id: id, name: name, type: 'line', xAxisIndex: 0, yAxisIndex: 0, symbol: 'none', silent: true, z: 1,
                lineStyle: {color: color, type: type, width: 1, opacity: 0.7}, emphasis: {focus: 'series', blurScope: 'coordinateSystem'},
                data: axis.map(function (m) { return m >= from && m <= to ? y : null; })};
    }

    /**
     * 两个箱体接力：10:30～11:30 开盘 60 分钟区间（点线），11:30 以后上午箱体（虚线）。
     * 开盘区间破位是实盘进程出的信号（orb_break），和别的指数事件一样打事件点、挂重点标签，这里不再另画空心圈。
     */
    function boxSeries(item, axis, color) {
        var out = [];
        var orb = item.orb;
        if (orb) {
            out.push(rangeLine(item.key + '-orb0', item.name, color, axis, orb.lo, '10:30', '11:30', 'dotted'));
            out.push(rangeLine(item.key + '-orb1', item.name, color, axis, orb.hi, '10:30', '11:30', 'dotted'));
        }
        (item.box || []).forEach(function (y, k) {
            out.push(rangeLine(item.key + '-box' + k, item.name, color, axis, y, '11:31', '15:00', 'dashed'));
        });
        return out;
    }

    function rangeText(item, minute) {
        if (minute > '11:30' && item.box) return ' <span style="color:#6b7585">上午箱体</span> ' + fmt(item.box[0]) + '～' + fmt(item.box[1]);
        if (minute >= '10:30' && item.orb) {
            var b = item.orb['break'];
            return ' <span style="color:#6b7585">开盘区间</span> ' + fmt(item.orb.lo) + '～' + fmt(item.orb.hi)
                + (b && b.minute <= minute ? '（' + b.minute + (b.direction > 0 ? ' 突破' : ' 跌破') + '）' : '');
        }
        return '';
    }

    function eventDots(item, pos, events, color) {
        var data = events.filter(function (e) { return e.kind === 'index' && e.subject === item.key && pos[e.minute] !== undefined; })
            .map(function (e) {
                var tri = TRIANGLE_TYPES[e.type];
                return {value: [e.minute, item.pct[pos[e.minute]]], ev: e,
                        symbol: tri ? 'triangle' : 'circle', symbolSize: tri ? 11 : 9, symbolRotate: tri && e.direction < 0 ? 180 : 0,
                        itemStyle: {color: signColor(e.direction), borderColor: '#fff', borderWidth: 1}};
            });
        return {id: item.key + '-ev', name: item.name, type: 'scatter', xAxisIndex: 0, yAxisIndex: 0, symbolSize: 9, z: 5,
                cursor: 'pointer', data: data, itemStyle: {color: color}, emphasis: {focus: 'series', blurScope: 'coordinateSystem'}};
    }

    function isKey(e) { return e.kind === 'index' && KEY_TYPES.indexOf(e.type) >= 0; }

    /** 重点事件 → 标签：同类型同方向、相隔 2 分钟以内的几只并成一个（挂在第一只的点上），按时间先后摆。 */
    function keyLabels(data, pos) {
        var series = {};
        (data.indexes || []).forEach(function (item) { series[item.key] = item.pct; });
        var groups = [];
        (data.events || []).filter(function (e) { return isKey(e) && pos[e.minute] !== undefined && series[e.subject]; })
            .forEach(function (e) {
                var g = groups.filter(function (x) {
                    return x.type === e.type && x.direction === e.direction && Math.abs(pos[x.minute] - pos[e.minute]) <= 2;
                })[0];
                if (g) { if (g.subjects.indexOf(e.subject) < 0) g.subjects.push(e.subject); return; }
                groups.push({type: e.type, direction: e.direction, minute: e.minute, subjects: [e.subject], ev: e});
            });
        return groups.map(function (g) {
            var first = g.subjects[0];
            var n = g.subjects.length;
            var name = n === 1 ? (INDEX_NAMES[first] || first) + ' ' : (n === 2 ? g.subjects.map(function (k) { return INDEX_NAMES[k]; }).join('、') + ' '
                : CN_COUNT[n] + '只' + ((g.type === 'box_break' || g.type === 'orb_break') && n === Object.keys(series).length ? '齐' : ''));
            var rank = 0;
            return {x: pos[g.minute], minute: pos[g.minute], y: series[first][pos[g.minute]], name: name, title: typeTitle(g.type, g.direction),
                    nameColor: n <= 2 ? c(INDEX_COLORS[first] || 'GREY_9') : c('BLACK'), direction: g.direction,
                    warn: g.type === 'idx_overheat', side: g.direction > 0 || g.type === 'idx_overheat' ? -1 : 1, ev: g.ev, rank: rank};
        }).sort(function (a, b) { return a.rank - b.rank || a.x - b.x; });
    }

    /**
     * 悬停时方向行色带的明细（10-26）：方向这段涨跌、对各标的的贡献变化（这段起点到悬停分钟，百分点）、成员此刻涨跌，
     * 以及"这个方向每动 1%，各期权近月平值约动多少"（权重 × 有效杠杆，涨看认购、跌看认沽；杠杆用所选分钟的期权数据）。
     */
    function directionLines(data, bands, i, pos, options) {
        var dirs = {};
        (data.directions || []).forEach(function (d) { dirs[d.key] = d; });
        var series = {};
        (data.members || []).concat(data.stocks || []).forEach(function (m) { series[m.key] = m.pct; });
        var P = window.IndexOptionPanels;
        var html = [];
        bands.forEach(function (b) {
            var d = dirs[b.row.key];
            if (!d) return;
            var start = pos[b.band.start];
            var move = at(d.pct, i) !== null && at(d.pct, start) !== null ? d.pct[i] - d.pct[start] : null;
            var cons = (data.contribs || []).filter(function (x) { return x.direction === d.key; }).map(function (x) {
                var v = at(x.pct, i) !== null && at(x.pct, start) !== null ? x.pct[i] - x.pct[start] : null;
                return {name: INDEX_NAMES[x.index] || x.index, v: v};
            }).filter(function (x) { return x.v !== null; }).sort(function (a, b) { return Math.abs(b.v) - Math.abs(a.v); });
            var members = (d.members || []).map(function (m) { return {name: m.name, v: at(series[m.code], i)}; })
                .filter(function (m) { return m.v !== null; }).slice(0, 6);
            var sens = P && P.sensitivity ? P.sensitivity(d, options, b.band.direction).slice(0, 4) : [];
            html.push('<div>' + d.name + ' <b style="color:' + signColor(move) + '">' + fmt(move) + '</b>'
                      + ' <span style="color:#8a93a3">' + b.band.start + '～' + axisAt(data, i) + '</span></div>');
            if (cons.length) {
                html.push('<div style="color:#6b7585">贡献 ' + cons.map(function (x) {
                    return x.name + ' <span style="color:' + signColor(x.v) + '">' + (x.v > 0 ? '+' : '') + x.v.toFixed(2) + '</span>';
                }).join('、') + '</div>');
            }
            if (members.length) {
                html.push('<div style="color:#6b7585">成员 ' + members.map(function (m) {
                    return m.name + ' <span style="color:' + signColor(m.v) + '">' + fmt(m.v, 1) + '</span>';
                }).join('、') + '</div>');
            }
            if (sens.length) html.push('<div style="color:#6b7585">每动 1%：' + sens.map(P.sensText).join(' · ') + '</div>');
        });
        return html.length ? '<div style="margin-top:4px;color:#6b7585">推手方向</div>' + html.join('') : '';
    }

    function axisAt(data, i) { return (data.axis || [])[i] || ''; }

    function bandLines(bands) {
        if (!bands.length) return '';
        return '<div style="margin-top:4px;color:#6b7585">板块异动</div>' + bands.map(function (b) {
            var band = b.band;
            var ev = band.events[band.events.length - 1];
            var title = ev ? typeTitle(ev.type, band.direction) : (band.direction > 0 ? '普涨' : '普跌');
            var note = band.total ? '（' + band.total + ' 只里 ' + band.same + ' 只同向，' + band.z + ' 倍平常幅度）' : '';
            return '<div>' + b.row.name + ' <b style="color:' + signColor(band.direction) + '">' + title + ' ' + (b.label || '') + '</b>'
                + note + ' <span style="color:#8a93a3">' + band.start + '～' + band.end + '</span></div>' + etfLines(ev);
        }).join('');
    }

    /** 宽基ETF 行（国家队式放量）的悬停：逐组逐只列 5 分钟金额与平常的倍数。 */
    function etfLines(ev) {
        if (!ev || ev.type !== 'etf_team') return '';
        return (ev.groups || []).map(function (g) {
            return '<div style="color:#6b7585">' + g.name + '：' + (g.etfs || []).map(function (e) {
                var amt = e.amount >= 1e9 ? (e.amount / 1e8).toFixed(0) : (e.amount / 1e8).toFixed(1);
                return e.name + ' ' + amt + '亿' + (e.ratio ? '（' + e.ratio.toFixed(0) + ' 倍）' : '');
            }).join('、') + '</div>';
        }).join('');
    }

    /** 美股大幅急动 → 标签：同方向、时段有重叠的几组并成一个（挂在最早动的那组的峰值上），写「普跌 / 普涨」。 */
    function usKeyLabels(us, pos) {
        var byKey = {};
        (us.groups || []).forEach(function (g) { byKey[g.key] = g; });
        var groups = [];
        (us.lanes || []).forEach(function (lane) {
            lane.rows.forEach(function (row) {
                row.bands.forEach(function (band) {
                    var x = pos[band.peak], x0 = pos[band.start], x1 = pos[band.end];
                    if (!band.strong || x === undefined || !byKey[row.key]) return;
                    var g = groups.filter(function (o) { return o.direction === band.direction && x0 <= o.x1 && o.x0 <= x1; })[0];
                    if (g) {
                        g.keys.push(row.key);
                        g.x0 = Math.min(g.x0, x0);
                        g.x1 = Math.max(g.x1, x1);
                        return;
                    }
                    groups.push({x: x, x0: x0, x1: x1, direction: band.direction, keys: [row.key]});
                });
            });
        });
        return groups.map(function (g) {
            var first = g.keys[0];
            var n = g.keys.length;
            return {x: g.x, minute: g.x, y: at(byKey[first].pct, g.x), direction: g.direction, side: g.direction > 0 ? -1 : 1,
                    name: n === 1 ? usName(first, byKey[first].name) + ' ' : CN_COUNT[n] + '组', title: g.direction > 0 ? '普涨' : '普跌',
                    nameColor: n === 1 ? c(US_COLORS[first] || 'GREY_9') : c('BLACK'), ev: null, rank: 0};
        });
    }

    function AChart(host, onPick) {
        this.lane = new LaneChart(host, onPick);
        this.bold = {};     // 量能带点选的标的（可多选），这几条分时线加粗
        this.gapH = 0;      // 分时区与量能带之间让出的高度（全市场量能，setGap）
        this._args = null;
    }

    /** 分时区与量能带之间让出 h 像素（全市场量能收起 / 展开、调高度时由 io_turnover.js 调）；变了就重画。 */
    AChart.prototype.setGap = function (h) {
        if (this.gapH === h) return;
        this.gapH = h;
        if (this._args) this.render.apply(this, this._args);
    };

    /** 点量能带行名：选中或取消，重画。 */
    AChart.prototype.toggleLine = function (key) {
        if (this.bold[key]) delete this.bold[key];
        else this.bold[key] = true;
        if (this._args) this.render.apply(this, this._args);
    };

    /** ``options``：所选分钟（没选就是最新）的平值期权，悬停方向色带时算期权敏感度。 */
    AChart.prototype.render = function (data, picked, focusKey, lineH, volH, options) {
        this._args = [data, picked, focusKey, lineH, volH, options];
        var self = this;
        var axis = data.axis || [];
        var pos = {};
        axis.forEach(function (m, i) { pos[m] = i; });
        var events = data.events || [];
        var lines = [];
        var extra = [];
        (data.indexes || []).forEach(function (item) {
            var color = c(INDEX_COLORS[item.key] || 'GREY_6');
            lines.push(lineSeries(item.key + '-line', item.name, color, item.pct, !!self.bold[item.key]));
            extra = extra.concat(boxSeries(item, axis, color));
            extra.push(eventDots(item, pos, events, color));
        });
        var subjects = {};
        (data.groups || []).concat(data.baskets || []).concat(data.directions || []).forEach(function (g) { subjects[g.key] = g; });
        var indexes = {};
        (data.indexes || []).forEach(function (item) { indexes[item.key] = item; });
        var idx = picked && pos[picked] !== undefined ? pos[picked] : (pos[data.last_minute] !== undefined ? pos[data.last_minute] : axis.length - 1);
        // 三问结论竖线：顶上写「结论」，离上一个写了字的不到 15 分钟时只画线（挨着的两个字会叠在一起）
        var lastLabel = -99;
        var reads = events.filter(function (e) { return e.type === 'read' && pos[e.minute] !== undefined; }).map(function (e) {
            var show = pos[e.minute] - lastLabel >= 15;
            if (show) lastLabel = pos[e.minute];
            return {minute: e.minute, x: pos[e.minute], show: show, ev: e};
        });
        var colorOf = function (key) {
            var k = key.indexOf('basket_') === 0 ? key.slice(7) : key;
            if (subjects[key] && subjects[key].main) k = subjects[key].main;   // 方向行名用主牵动标的的颜色
            return INDEX_COLORS[k] ? c(INDEX_COLORS[k]) : null;
        };
        this.lane.render({
            axis: axis, lines: lines, extra: extra, legend: (data.indexes || []).map(function (i) { return i.name; }), lineH: lineH,
            volH: volH, gapH: this.gapH,
            marks: reads.map(function (r) {
                return {xAxis: r.minute, lineStyle: {color: c('GREY_3'), type: 'solid', width: 1}, label: {show: false}};
            }),
            heads: reads,
            keys: keyLabels(data, pos),
            volume: {rows: (data.indexes || []).map(function (item) {
                         return {key: item.key, name: item.name, values: item.vol || [], line: item.name, picked: !!self.bold[item.key]};
                     }),
                     valueOf: function (key) { return indexes[key] ? at(indexes[key].vol, idx) : null; },
                     onToggle: function (key) { self.toggleLine(key); }},
            lanes: data.lanes || [], selected: picked, focusKey: focusKey, meta: data._meta,
            emptyLanes: '推手方向、国家队与防守这一天还没有异动',
            rowColor: colorOf,
            rowValue: function (key) { return subjects[key] ? at(subjects[key].pct, idx) : null; },
            bandMove: function (key, i0, i1) {
                var s = subjects[key] && subjects[key].pct;
                return s && at(s, i0) !== null && at(s, i1) !== null ? s[i1] - s[i0] : null;
            },
            // 起点（09:31 那根，即开盘）也标出来，写成 09:30
            xLabel: function (i, v) { return i === 0 || /:(00|30)$/.test(v); },
            xFormat: function (v, i) { return i === 0 && v === '09:31' ? '09:30' : (v === '11:30' ? '11:30/13:00' : v); },
            tooltip: function (i, bands) {
                var html = ['<b>' + axis[i] + '</b>'];
                (data.indexes || []).forEach(function (item) {
                    var v = at(item.pct, i);
                    if (v === null) return;
                    var d5 = at(item.pct, i - 5) !== null ? v - item.pct[i - 5] : null;
                    html.push('<div>' + dot(c(INDEX_COLORS[item.key] || 'GREY_6')) + item.name + ' <b style="color:' + signColor(v) + '">'
                              + fmt(v) + '</b> <span style="color:#6b7585">5分</span> ' + fmt(d5)
                              + ' <span style="color:#6b7585">量能</span> ' + volText(at(item.vol, i))
                              + ' <span style="color:#6b7585">拖累</span> ' + fmt(at(item.drag, i))
                              + rangeText(item, axis[i])
                              + '</div>');
                });
                var here = events.filter(function (e) { return e.minute === axis[i] && e.kind === 'index'; });
                if (here.length) {
                    html.push('<div style="margin-top:4px;color:#6b7585">这一分钟</div>');
                    here.forEach(function (e) { html.push('<div style="color:' + signColor(e.direction) + '">' + e.speech + '</div>'); });
                }
                var dirBands = bands.filter(function (b) { return b.row.key.indexOf('dir_') === 0; });
                return html.join('') + directionLines(data, dirBands, i, pos, options || data.options || [])
                    + bandLines(bands.filter(function (b) { return b.row.key.indexOf('dir_') !== 0; }));
            },
        });
    };

    AChart.prototype.resize = function () { this.lane.resize(); };

    // ── 美股夜盘 ─────────────────────────────────────────
    /**
     * 这一分钟落在哪一格：午休 (11:30, 13:00] 与下午 (13:00, 15:00] 按并格算，其余一分钟一格。
     * 15:00 以后偶尔有一两分钟数（10-30 有 15:01）：并进 15:00 那格，否则横轴多出一格、15:00 和 A 股图对不上。
     */
    function slotOf(m) {
        var t = Number(m.slice(0, 2)) * 60 + Number(m.slice(3, 5));
        if (t > 690 && t <= 780) return 'L' + Math.ceil((t - 690) * LUNCH_SLOTS / 90);
        if (t > 780) return 'P' + Math.min(PM_SLOTS, Math.ceil((t - 780) * PM_SLOTS / 120));
        return m;
    }

    /**
     * 午休与下午并格：11:31～15:00 并成 120 格（和 A 股下午一样多），每格以格里最后一分钟命名、取格里最后一个有数的值
     * （盘中线尾就是最新一分钟）。其余分钟进 ``alias`` 指向所在格，色带、菱形点、选中竖线照常落位。
     * ``full`` 留着逐分钟的原序列：线尾「近15分钟」、色带涨跌按真实分钟算，不按格数。
     */
    function foldLunch(us) {
        var full = us.axis;
        var slots = [];
        full.forEach(function (m, i) {
            var id = slotOf(m);
            var last = slots[slots.length - 1];
            if (last && last.id === id) last.idx.push(i);
            else slots.push({id: id, idx: [i]});
        });
        // 格名取格里最后一分钟；15:00 那格里并进了 15:00 以后的分钟，仍叫 15:00
        var axis = slots.map(function (s) {
            var names = s.idx.map(function (i) { return full[i]; });
            return names.indexOf('15:00') >= 0 ? '15:00' : names[names.length - 1];
        });
        var alias = {};
        slots.forEach(function (s, k) { s.idx.forEach(function (i) { if (full[i] !== axis[k]) alias[full[i]] = axis[k]; }); });
        var fold = function (series) {
            return slots.map(function (s) {
                for (var j = s.idx.length - 1; j >= 0; j--) { var v = at(series, s.idx[j]); if (v !== null) return v; }
                return null;
            });
        };
        var withFold = function (rows) { return (rows || []).map(function (g) { return Object.assign({}, g, {pct: fold(g.pct), full: g.pct}); }); };
        var groups = withFold(us.groups);
        var lastFull = Math.max.apply(null, [-1].concat((us.groups || []).map(function (g) { return lastIndex(g.pct); })));
        var fullPos = {};
        full.forEach(function (m, i) { fullPos[m] = i; });
        return {axis: axis, groups: groups, members: withFold(us.members), alias: alias, fullPos: fullPos,
                asOf: lastFull >= 0 ? full[lastFull] : null};
    }

    function inLunch(m) { return m > '11:30' && m <= '13:00'; }

    /**
     * 按 A 股图对齐：同一分钟在同一竖线上、每分钟一样宽。泳道左边留行名，起点和 A 股一样是 09:31；
     * 分时区往左延伸到纵轴刻度放得下为止（08:00 放得下就从 08:00 起）。A 股图没画或横轴对不上时返回 null（按原样画）。
     */
    function alignLayout(geo, axis, host) {
        if (!geo) return null;
        var k0 = axis.indexOf(geo.first);
        var k1 = axis.indexOf(geo.last);
        if (k0 < 0 || k1 - k0 !== geo.n - 1) return null;
        var left = host.getBoundingClientRect().left;
        var px0 = geo.x0 - left;
        var px1 = geo.x1 - left;
        var step = (px1 - px0) / (geo.n - 1);
        var width = host.clientWidth;
        if (!(step > 0) || px0 < LINE_LEFT_MIN || px1 > width) return null;
        var lineMin = Math.max(0, k0 - Math.floor((px0 - LINE_LEFT_MIN) / step));
        return {lineLeft: px0 - (k0 - lineMin) * step, laneLeft: px0, right: width - px1, lineMin: lineMin, laneMin: k0};
    }

    /** ``align``：A 股图（AChart），横轴跟它对齐；A 股图重画（改宽度、换线尾）后美股图跟着重画。 */
    function UsChart(host, onPick, align) {
        var self = this;
        this.host = host;
        this.align = align || null;
        // 09:31 前、A 股午休里的分钟 A 股横轴上没有，点了不选（看浮窗）
        this.lane = new LaneChart(host, onPick, function (m) { return m >= '09:31' && !inLunch(m); });
        this._args = null;
        this._busy = false;
        this._geoKey = '';
        this.lane.resize = function () { self.resize(); };   // 容器尺寸变了要按 A 股图的新位置重算对齐
        if (this.align) {
            // A 股图每次重画都会回调这里；横轴位置没变就不重画
            this.align.lane.onLayout = function () {
                if (!self._args || self._busy || geoKey(self.align.lane.geometry(), self.host) === self._geoKey) return;
                self._render.apply(self, self._args);
            };
        }
    }

    function geoKey(geo, host) {
        return geo ? [geo.first, geo.last, geo.n, Math.round(geo.x0), Math.round(geo.x1),
                      Math.round(host.getBoundingClientRect().left), host.clientWidth].join('|') : '';
    }

    UsChart.prototype.render = function (us, picked, focusKey, meta, lineH) {
        this._args = [us, picked, focusKey, meta, lineH];
        this._render(us, picked, focusKey, meta, lineH);
    };

    UsChart.prototype._render = function (us, picked, focusKey, meta, lineH) {
        if (!us || !(us.axis || []).length) {
            if (this.align) this.align.lane.setMinRight(0);
            this.lane.clear('这一天没有美股夜盘数据');
            return;
        }
        this._busy = true;
        try {
            this._draw(us, picked, focusKey, meta, lineH);
        } finally {
            this._busy = false;
        }
    };

    UsChart.prototype._draw = function (us, picked, focusKey, meta, lineH) {
        this.host.removeAttribute('data-empty');
        var cut = foldLunch(us);
        var axis = cut.axis;
        var groups = cut.groups;
        var byKey = {};
        groups.forEach(function (g) { byKey[g.key] = g; });
        var members = {};
        cut.members.forEach(function (m) { (members[m.group] = members[m.group] || []).push(m); });
        var pos = {};
        axis.forEach(function (m, i) { pos[m] = i; });
        Object.keys(cut.alias).forEach(function (m) { pos[m] = pos[cut.alias[m]]; });
        var marks = pos['09:30'] === undefined ? [] : [{xAxis: '09:30', lineStyle: {color: c('GREY_3'), type: 'dashed', width: 1},
                                                        label: {show: true, formatter: 'A股开盘', fontSize: 13, color: c('GREY_9')}}];
        var areas = pos['11:30'] !== undefined && pos['13:00'] !== undefined && axis[pos['13:00']] === '13:00'
            ? [{from: '11:30', to: '13:00', label: 'A股午休'}] : [];
        var last = Math.max.apply(null, [-1].concat(groups.map(function (g) { return lastIndex(g.pct); })));
        var idx = picked && pos[picked] !== undefined ? pos[picked] : last;
        var lines = groups.map(function (g) {
            var name = usName(g.key, g.name);
            var color = c(US_COLORS[g.key] || 'GREY_6');
            // 线尾「当日 / 近15分钟」按逐分钟原序列算：并格后 15 格不是 15 分钟
            return Object.assign(lineSeries('us-' + g.key, name, color, g.pct), {endLabel: tailLabel(name, g.full, color)});
        });
        var layout = null;
        if (this.align) {
            // 线尾标签比 A 股图宽时撑开 A 股图的右边距，两张图的 15:00 才对得上
            this.align.lane.setMinRight(this.lane.needRight(lines, axis.length));
            var geo = this.align.lane.geometry();
            this._geoKey = geoKey(geo, this.host);
            layout = alignLayout(geo, axis, this.host);
        }
        this.lane.render({
            axis: axis, alias: cut.alias, layout: layout, legend: groups.map(function (g) { return usName(g.key, g.name); }), lineH: lineH,
            lines: lines,
            marks: marks, areas: areas, lanes: us.lanes || [], selected: picked, focusKey: focusKey,
            keys: usKeyLabels({groups: groups, lanes: us.lanes}, pos),
            meta: Object.assign({}, meta || {}, {source: 'core_data.us_overnight_minute + web_display.cn_index_option_event',
                                                 us_groups: groups.length, us_last_minute: cut.asOf,
                                                 aligned_to_a: !!layout, lunch_slots: areas.length ? LUNCH_SLOTS : 0,
                                                 pm_slots: areas.length ? PM_SLOTS : 0}),
            emptyLanes: '这一天美股盯盘组还没有成片急动',
            rowName: function (row) { return usName(row.key, row.name); },
            rowColor: function (key) { return c(US_COLORS[key] || 'GREY_9'); },
            // 选中某一分钟时按那一分钟的原值（并格后格尾可能晚一分钟），跟随最新时取线尾
            rowValue: function (key) {
                var g = byKey[key];
                if (!g) return null;
                return picked && cut.fullPos[picked] !== undefined ? at(g.full, cut.fullPos[picked]) : at(g.pct, idx);
            },
            // 色带这段的涨跌按真实起止分钟算（并格后格值差一两分钟）
            bandMove: function (key, i0, i1, band) {
                var s = byKey[key] && byKey[key].full;
                var a = cut.fullPos[band.start], b = cut.fullPos[band.end];
                return s && at(s, a) !== null && at(s, b) !== null ? s[b] - s[a] : null;
            },
            // 午休 36 格只有 A 股半小时的宽，12:00、12:30 会和 11:30 挤在一起，只标两头（时刻看浮窗）
            xLabel: function (i, v) { return /:(00|30)$/.test(v) && !(v > '11:30' && v < '13:00'); },
            tooltip: function (i, bands) {
                // 盘中最后一格还没走完：写最新那一分钟，不写格尾
                var head = i === last && cut.asOf && cut.asOf < axis[i] ? cut.asOf : axis[i];
                var html = ['<b>' + head + '</b>（北京时间' + (inLunch(axis[i]) ? '，A股午休' : '') + '）'];
                groups.forEach(function (g) {
                    var detail = (members[g.key] || []).map(function (m) { return m.name + ' ' + fmt(at(m.pct, i), 1); }).join('、');
                    html.push('<div>' + dot(c(US_COLORS[g.key] || 'GREY_6')) + usName(g.key, g.name) + ' <b style="color:'
                              + signColor(at(g.pct, i)) + '">' + fmt(at(g.pct, i)) + '</b> <span style="color:#8a93a3">' + detail + '</span></div>');
                });
                return html.join('') + bandLines(bands);
            },
        });
    };

    UsChart.prototype.resize = function () {
        var lane = this.lane;
        if (!this._args || !lane.chart) { LaneChart.prototype.resize.call(lane); return; }
        if (this.host.clientWidth === 0 && this.host.isConnected && window.ResizeObserver) return;
        lane.chart.resize();
        this._render.apply(this, this._args);
    };

    return {AChart: AChart, UsChart: UsChart, LaneChart: LaneChart, INDEX_COLORS: INDEX_COLORS, US_COLORS: US_COLORS,
            US_SHORT: US_SHORT, LINE_H: LINE_H, fmt: fmt, signColor: signColor, tailLabel: tailLabel, textWidth: textWidth,
            placeLabels: placeLabels, keyLabels: keyLabels};
})();
