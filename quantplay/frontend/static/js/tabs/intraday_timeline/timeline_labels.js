/**
 * 盘中解析 · 分时图上的事件标签怎么挑、怎么摆（2026-11-30 用户定，方案见 docs/需求&专项/261130-题材走势标签排版与小苗头/）。
 * 主图 timeline_chart.js 挑出候选（labelCandidates：同一文字 20 分钟不重复、同一段行情不挂更弱的）之后交给这里；挑选与摆位
 * 都是纯函数，像素坐标由主图量好传进来。
 *
 * 核心规则：标签的左右位置只由发生时间决定——左边线立在自己那一分钟上（右端伸出坐标区时改成右边线对准），挤了只往上下摞，
 * 上下也摆不下就按大小取舍、只在分时线上留点；一条垂直细线从标签连到分时线上的点。
 *   - 大小（strength）：普涨普跌最大；拉升卡看整包 speed_seats（出卡那一分钟涨速榜前 50 里这张卡的大类占几只，键同事件键
 *     「分钟#序号」）；没有这个数的（下跌方向、09:31 以前等没有榜的分钟、老数据）和暗线（按名字、地域、国资归的，不按大类）
 *     退回卡自带的达标只数（front.n → label_dist 第一名 → 1）；涨停泳道的「XX涨停 N」按只数 N；轮动、北交所排最后。
 *   - 挑选（pick）：榜上明确 0 只的拉升卡不挂（没有这个数不算 0）；开盘段（不晚于 OPEN_END）榜上不到 OPEN_MIN_SEATS 只的拉升卡也不挂；
 *     大市值拉升（千亿权重股涨得慢，常进不了涨速榜）和暗线不受这两条限制。同一方向（大类 + 涨跌，轮动看轮到的方向）QUIET_MINUTES 分钟内
 *     已经挂过的不再挂，后来的是题材爆发、前面那个不是时照挂。分钟差按时间轴下标算（午休不计）。
 *   - 上下留白（frame）：分时区从上到下 = 上方留白 ROWS_UP 个标签行高 + 分时线区 + 下方留白 ROWS_DN 个行高，行高 ROW_H 像素、标签高 LABEL_H；
 *     分时区调矮时分时线区至少留 CURVE_MIN，不够就减上方留白，最少 MIN_ROWS_UP 个行高。主图按 axisRange 定纵轴，让分时线只落在分时线区，
 *     上下留白就是标签往外摞的空间。
 *   - 摆位（layout，「贴线」，11-30 晚用户定为唯一摆法）：按大小逐个从分时线上那个点往外（拉升、普涨、轮动、北交所往上，下跌往下）
 *     找第一个不压分时线、不压别的标签的高度，范围是整个分时区；出了分时区就不挂。
 * 悬停加重（hover / hotDot）：鼠标停在标签上时直接改这一组的图形元素——框描边 2px、引线 2px 不透明、分时线上的点显出实心圆、
 *   整组叠到别的标签上面；移出或移到别的标签时复原。不重新摆位、不重建标签（重建会换掉鼠标下的元素，进出事件来回触发）。
 */
window.IntradayTimelineLabels = (function () {
    'use strict';

    var ROWS_UP = 4;
    var ROWS_DN = 2;
    var MIN_ROWS_UP = 2;
    var ROW_H = 20;
    var LABEL_H = 18;
    var CURVE_MIN = 120;     // 分时线区最少这么高
    var CURVE_PAD = 10;      // 分时线离分时线区上下沿的留白
    var QUIET_MINUTES = 15;  // 同一方向这么多分钟内只挂一个
    // 开盘 15 分钟榜上不到 2 只的拉升卡不挂：近 30 个交易日开盘 15 分钟里榜上 0～1 只的卡事后超额新封只有 0.09，2～3 只是 0.84
    var OPEN_END = '09:45:00';
    var OPEN_MIN_SEATS = 2;
    var ZT_DEFAULT_N = 3;    // 涨停泳道标签拿不到只数时按 3（一拨到第 3 只才挂）

    function typeOf(c) { return (c.ev && c.ev.event_type) || ''; }
    function isBoard(c) { return typeOf(c).indexOf('北交') === 0; }
    function has(obj, k) { return !!obj && k != null && Object.prototype.hasOwnProperty.call(obj, k) && obj[k] != null; }

    /** 这张卡用不用「榜上占几只」这把尺子：普涨普跌、轮动、北交所、涨停泳道标签不用；暗线按名字、地域、国资归，不按大类，也不用。 */
    function usesSeats(c) {
        var type = typeOf(c);
        return !c.zt && type !== '普涨普跌' && type !== '轮动' && type !== '暗线' && !isBoard(c);
    }

    /** 榜上占几只：整包里有这张卡的键时返回只数，没有（或这张卡不用这把尺子）返回 null（不知道，不当成 0）。 */
    function seatsOf(c, seats) { return usesSeats(c) && has(seats, c.key) ? Number(seats[c.key]) : null; }

    /** 榜上门槛管不管这张卡：只管拉升方向；大市值拉升（千亿权重股涨得慢，常进不了涨速榜）不管，大小仍按榜上只数排。 */
    function gated(c) { return usesSeats(c) && typeOf(c) !== '大市值拉升' && (c.ev || {}).direction > 0; }

    /** 这个标签有多大（只用来排谁先摆、谁离分时线近）。 */
    function strength(c, seats) {
        if (typeOf(c) === '普涨普跌') return 1000;
        if (c.zt) return c.n != null ? Number(c.n) : ZT_DEFAULT_N;   // 「XX涨停 N」按只数，和榜上只数同一量级比
        if (typeOf(c) === '轮动' || isBoard(c)) return -1;
        var n = seatsOf(c, seats);
        if (n != null) return n;
        var ex = (c.ev && c.ev.extra) || {};
        if (ex.front && ex.front.n != null) return Number(ex.front.n);
        var top = (ex.label_dist || [])[0];
        return top && top[1] != null ? Number(top[1]) : 1;
    }

    /** 同一方向的键：大类 + 涨跌，轮动看它轮到的方向；普涨普跌、北交所、涨停泳道标签没有方向，不受同方向限制。 */
    function dirKey(c) {
        var ev = c.ev || {};
        if (c.zt || isBoard(c) || typeOf(c) === '普涨普跌') return null;
        if (typeOf(c) === '轮动') return ev.to_sector ? ev.to_sector + '|1' : null;
        return ev.sector ? ev.sector + '|' + (ev.direction < 0 ? -1 : 1) : null;
    }

    /** 榜上门槛：明确 0 只的不挂；开盘段（不晚于 OPEN_END）不到 OPEN_MIN_SEATS 只的不挂。没有这个数、或门槛不管的照常挂。 */
    function passSeats(c) {
        if (!gated(c) || c.seats == null) return true;
        if (c.seats <= 0) return false;
        return !(String((c.ev || {}).minute_point || '') <= OPEN_END && c.seats < OPEN_MIN_SEATS);
    }

    /**
     * 在主图挑出的候选上再加两条：榜上门槛（passSeats）；同一方向 quiet 分钟内只挂一个（爆发升级例外）。
     * cands 每项带 ev、key、x（时间轴下标）；返回按时间排好、带 strength 的新数组。
     */
    function pick(cands, seats, quiet) {
        var gap = quiet == null ? QUIET_MINUTES : quiet;
        var last = {};
        var list = (cands || []).map(function (c) { return Object.assign({}, c, {strength: strength(c, seats), seats: seatsOf(c, seats)}); });
        return list.filter(passSeats).sort(function (a, b) { return (a.x - b.x) || (b.strength - a.strength); }).filter(function (c) {
            var k = dirKey(c);
            if (!gap || !k) return true;
            var prev = last[k];
            var burst = typeOf(c) === '题材爆发';
            if (prev && c.x - prev.x < gap && !(burst && !prev.burst)) return false;
            last[k] = {x: c.x, burst: burst};
            return true;
        });
    }

    /** 分时区的上下留白：top 是分时区上沿像素，height 是分时区高度；rowsUp / rowsDn 是上下留白各占几个标签行高。 */
    function frame(top, height) {
        var up = ROWS_UP;
        while (up > MIN_ROWS_UP && height - (up + ROWS_DN) * ROW_H < CURVE_MIN) up -= 1;
        return {top: top, bottom: top + height, rowsUp: up, rowsDn: ROWS_DN,
                curveTop: top + up * ROW_H, curveBottom: top + height - ROWS_DN * ROW_H};
    }

    /** 分时区纵轴的上下限：最高点落在分时线区上沿往下 CURVE_PAD、最低点落在下沿往上 CURVE_PAD（左侧涨幅轴与右侧点位轴共用）。 */
    function axisRange(lo, hi, f) {
        var a = Math.max(lo, hi) - Math.min(lo, hi) < 0.1 ? (lo + hi) / 2 : null;
        var low = a == null ? Math.min(lo, hi) : a - 0.05;
        var high = a == null ? Math.max(lo, hi) : a + 0.05;
        var above = f.curveTop + CURVE_PAD - f.top;
        var below = f.bottom - (f.curveBottom - CURVE_PAD);
        var inner = Math.max(f.bottom - f.top - above - below, 1);
        var unit = (high - low) / inner;
        return {min: low - below * unit, max: high + above * unit};
    }

    /** 标签的横向位置：左边线对准锚点；伸出 right 时改成右边线对准。c 带 ax（锚点像素）、w（宽）。 */
    function spanOf(c, right) {
        var flip = c.ax + c.w > right;
        return {x: flip ? c.ax - c.w : c.ax, flip: flip};
    }

    function byStrength(list) {
        return list.slice().sort(function (a, b) { return (b.strength - a.strength) || (a.x - b.x); });
    }

    function boxOf(c, s, y, up) {
        return {c: c, x: s.x, y: y, w: c.w, h: LABEL_H, ax: c.ax, ay: c.ay, up: up, flip: s.flip};
    }

    function hit(boxes, b) {
        return boxes.filter(function (o) {
            return b.x < o.x + o.w + 3 && o.x < b.x + b.w + 3 && b.y < o.y + o.h + 2 && o.y < b.y + b.h + 2;
        })[0] || null;
    }

    /**
     * 算标签位置（贴线）：f 为 frame；cands 已经 pick 过、带像素 ax / ay / w 和 up（true 往上摞）；curve 是分时线各点像素 [[x, y]...]；
     * right 是坐标区右沿；reserved 是事先占好的框（分时线末端的「点位 涨幅」）。
     * 按大小逐个放，从分时线往外找第一个不压线、不压别人的高度，出了分时区就不挂。返回放上的框 [{c, x, y, w, h, ax, ay, up, flip}]，按时间排。
     */
    function layout(cands, f, curve, right, reserved) {
        var boxes = [];
        var taken = (reserved || []).slice();
        var extreme = function (x0, x1, up) {
            var best = null;
            (curve || []).forEach(function (p) {
                if (p[0] < x0 - 2 || p[0] > x1 + 2) return;
                best = best == null ? p[1] : (up ? Math.min(best, p[1]) : Math.max(best, p[1]));
            });
            return best;
        };
        byStrength(cands).forEach(function (c) {
            var s = spanOf(c, right);
            var edge = extreme(s.x, s.x + c.w, c.up);
            if (edge == null) edge = c.ay;
            var y = c.up ? Math.min(edge, c.ay) - 7 - LABEL_H : Math.max(edge, c.ay) + 7;
            for (var guard = 0; guard < 80; guard++) {
                if (c.up ? y < f.top : y + LABEL_H > f.bottom) return;
                var box = {x: s.x, y: y, w: c.w, h: LABEL_H};
                var o = hit(taken, box);
                if (!o) {
                    var placed = boxOf(c, s, y, c.up);
                    boxes.push(placed);
                    taken.push(placed);
                    return;
                }
                y = c.up ? o.y - LABEL_H - 2 : o.y + o.h + 2;
            }
        });
        return boxes.sort(function (a, b) { return a.c.x - b.c.x; });
    }

    /* ---------- 悬停加重（2026-11-30 用户定）：鼠标停在标签上，框描边 2px、引线 2px 且不透明、分时线上那个点显出实心圆，
     *            整组叠到别的标签上面；位置、宽高、字号不变。直接改这一组的图形元素，不重新摆位、不重建标签。 ---------- */

    var HOT = {lead: 'itl-lead', box: 'itl-box', dot: 'itl-dot'};   // 主图 labelGraphics 给一组里三样起的名字
    var HOT_LINE = 2;
    var HOT_Z2 = 100;   // 整组抬高这么多，压过旁边的标签
    var DOT_Z = 20;     // 分时线上那个点的层级（分时线、事件点都在 10 以下）
    // 标签的引线、框、字的层级：组上写的 z 不会传给子元素，不写就是 0，落在分时线到零轴的浅填充（层级 3、接鼠标）下面——
    // 夹在分时线和零轴之间的标签会点不中、悬停不加重（11-30 晚默认改贴线时真 ECharts 沙箱拦到），所以每个子元素自己写
    var LABEL_Z = 20;

    /**
     * 分时线上那个点：同一组里默认隐藏，悬停时显出来；颜色用标签边框色，实心直径 12、外面 2px 白边。
     * 组上写的 z 不会传给子元素（实测子元素是 0，分时线是 3），点自己给 DOT_Z，压在分时线上面。
     */
    function hotDot(ax, ay, color) {
        return {type: 'circle', name: HOT.dot, silent: true, invisible: true, z: DOT_Z, shape: {cx: ax, cy: ay, r: 7},
                style: {fill: color, stroke: '#fff', lineWidth: 2}};
    }

    /** 鼠标事件落在哪个标签组上（事件目标是标签框，组是它的父元素）；桩里直接调回调、没有图形元素时返回 null。 */
    function hotGroup(e) {
        var g = e && e.target && e.target.parent;
        return g && g.childOfName && g.childOfName(HOT.box) ? g : null;
    }

    /** 加重或复原一组；第一次加重时记下原样（引线的线宽与不透明度），复原时照原样写回。 */
    function setHot(g, on) {
        var lead = g.childOfName(HOT.lead);
        var box = g.childOfName(HOT.box);
        var dot = g.childOfName(HOT.dot);
        var base = g.__itlBase || (g.__itlBase = {lead: lead ? {lineWidth: lead.style.lineWidth, opacity: lead.style.opacity} : null,
                                                  box: box ? box.style.lineWidth : null});
        if (lead) lead.setStyle(on ? {lineWidth: HOT_LINE, opacity: 1} : base.lead);
        if (box) box.setStyle('lineWidth', on ? HOT_LINE : base.box);
        if (dot) dot.invisible = !on;
        g.eachChild(function (el) {
            if (el.__itlZ2 == null) el.__itlZ2 = el.z2 || 0;
            el.z2 = el.__itlZ2 + (on ? HOT_Z2 : 0);
            el.markRedraw();
        });
    }

    /** 鼠标进（e 为事件）或出（e 为 null）：先复原上一个，再加重这一个；返回现在加重着的组（没有为 null）。 */
    function hover(prev, e) {
        var next = hotGroup(e);
        if (prev && prev !== next) setHot(prev, false);
        if (next && next !== prev) setHot(next, true);
        return next;
    }

    return {ROWS_UP: ROWS_UP, ROWS_DN: ROWS_DN, MIN_ROWS_UP: MIN_ROWS_UP, ROW_H: ROW_H, LABEL_H: LABEL_H, CURVE_MIN: CURVE_MIN,
            QUIET_MINUTES: QUIET_MINUTES, OPEN_END: OPEN_END, OPEN_MIN_SEATS: OPEN_MIN_SEATS,
            strength: strength, pick: pick, frame: frame, axisRange: axisRange, spanOf: spanOf, layout: layout,
            HOT: HOT, HOT_LINE: HOT_LINE, LABEL_Z: LABEL_Z, hotDot: hotDot, hover: hover};
})();
