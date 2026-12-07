/**
 * 盘中时间轴 · 涨停泳道（2026-10-22 S2；timeline_chart.js 在「涨停泳道」模式下调用，和异动泳道共用分时、量能带和分钟轴）。
 * 数据是 /api/intraday_timeline/zt_lanes 的涨停台账：逐股（触板股、破 -5% 的昨日涨停股）+ 涨跌停事件。逐股字段在触板那一分钟就定了，
 * 事件带分钟，这里只用不晚于游标的部分（演练时游标是演练分钟，其余时候是最新）。
 *
 * 一张图怎么读（方案 docs/盯盘与竞价自进化/盘中盯盘/涨停先锋图-调研与方案-CC.md 第四节）：
 *   - 最上面一行「节奏」：每分钟新触板（紫柱向上）、新炸板（绿柱向下）、昨日涨停新破 -5%（浅绿柱向下）。
 *   - 一行一个大类（当天触板 ≥2 只，或上一交易日的主线有触板），按当天第一只触板的时间排；只有一只的收进最底下「零散」。
 *     行首外侧写大类名、内侧写「触板数/此刻封着的只数」。
 *   - 每只触板股一个小点，横坐标是触板那一分钟（竞价封住的画小方块、在第一列）：实心紫 = 此刻封着，空心 = 已打开；左边细线拉到急拉那一分钟；
 *     一分钟里竖着最多放 3 个，再多往右挪到最近的空位（packRow），扎堆的地方堆成一小片，看得出密度；悬停挪过的点，浮层仍按它真实的那一分钟；
 *     炸板的分钟打绿叉；段内第 9 只起（后排）画淡。昨日涨停股破 -5% 在它昨天题材那一行打绿 ▼，跌停时加深加大。
 *   - 一拨（相邻触板 ≤3 分钟）≥2 只时，最后一只右边写「涨停N 竞价K 首封X 先拉Y」（先拉和首封是同一只时不写）；放不下时只写「涨停N」。
 *     一个大类里有两拨以上时拨名字前加 ①②③，展开行的「首封 / 先拉」带同一个编号。
 *   - 一段（≤15 分钟）≥2 只时这一行垫浅红底；段里多数此刻没封着时底色变灰绿。
 *   - 点大类名（或「零散」）展开成一股一行（再点收起）：急拉到触板一条细线，之后封着的时段实心紫条、打开的时段空心条，炸板打绿叉，
 *     行尾标「竞价 / 首封 / 先拉 / 后排」；点股名打开个股详情。
 *   - 分时图上：一拨到第 3 只时在那一分钟挂紫色小标签「军工涨停N」。
 *   - 悬停某一分钟：这一分钟有动作的股按泳道分块（和图上的行同序），块内按时分秒排；鼠标所在那条泳道整块高亮（10-22 用户定）。
 *   - 行高 ROW_HEIGHT（32px），比异动泳道（22px）高：涨停泳道的行少，点、叉、柱子跟着放大。
 *   - 点触板点或拨名字（10-26）：pickOf 给出 {minute, codes, title}，主图交给宿主在右栏下方列这一拨
 *     （点拨名字列整拨、选中这拨最后一只触板的分钟；点点列这拨到它为止的几只、选中它触板的分钟；零散行与不成拨的点只列它自己）。
 *   - 拨名字右边放不下（15:00 附近、或压到下一拨）时改写到这拨第一只的左边（10-26 用户：右端的拨名字被截）。
 *   - 没有台账、或截到游标还没有触板时，在「节奏」行中间写一句提示（emptyNote，10-26）。
 * 纯函数 prepare 不碰 DOM，便于沙箱测试；图形元素由 renderItem 画。依赖 QP.c。
 */
window.IntradayTimelineZtLanes = (function () {
    'use strict';

    var RHYTHM = '节奏';
    var LOOSE = '零散';
    var OTHER = '其他';
    var BACK_RANK = 9;
    var FLAG_SIZE = 3;
    var AUCTION = '09:25:00';
    var SERIES = '涨停泳道';
    var EV_ORDER = {touch: 0, seal: 1, reseal: 1, break: 2, dt: 3, down5: 4};
    //: 行高：涨停泳道的行比异动泳道少，行高一些、点和柱子跟着放大（10-22 用户：挤在一起难看）
    var ROW_HEIGHT = 32;
    //: 收起行里的点：半径、竖排三个位置（像素，相对行中线）、往右挪一格的距离（10-22 用户：点太大、早盘一挤看不出密不密集）
    var DOT_R = 3;
    var LANES_Y = [0, -9, 9];
    var STEP = 7;
    var MAX_SPILL = 40;

    function hhmm(t) { return String(t || '').slice(0, 5); }
    function hms(t) { return String(t || '').slice(0, 8); }
    function axisMinute(t) { var s = hms(t); return s === AUCTION ? '09:30:00' : s; }
    function seen(t, cursor) { return !!t && (!cursor || hms(t) <= cursor); }
    function textWidth(text, px) {
        var w = 0;
        String(text).split('').forEach(function (ch) { w += ch.charCodeAt(0) < 256 ? px * 0.58 : px; });
        return Math.ceil(w) + 8;
    }
    function esc(s) {
        return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    /** 每只股到游标为止的封板过程：{sealed 此刻封着, firstSeal, breaks[], spans[{from, to, sealed}], dt, events[]}。 */
    function timelines(events, cursor) {
        var by = {};
        (events || []).filter(function (e) { return seen(e.minute_point, cursor); }).sort(function (a, b) {
            return hms(a.minute_point) < hms(b.minute_point) ? -1 : hms(a.minute_point) > hms(b.minute_point) ? 1
                : (EV_ORDER[a.event] || 0) - (EV_ORDER[b.event] || 0);
        }).forEach(function (e) {
            var s = by[e.stock_code] = by[e.stock_code] || {sealed: false, firstSeal: null, breaks: [], spans: [], dt: false, events: []};
            var t = hms(e.minute_point);
            s.events.push(e);
            var open = function (sealed) {
                var last = s.spans[s.spans.length - 1];
                if (last && last.to == null) last.to = t;
                s.spans.push({from: t, to: null, sealed: sealed});
            };
            if (e.event === 'touch') open(false);
            else if (e.event === 'seal' || e.event === 'reseal') {
                s.sealed = true;
                if (!s.firstSeal) s.firstSeal = t;
                open(true);
            } else if (e.event === 'break') {
                s.sealed = false;
                s.breaks.push(t);
                open(false);
            } else if (e.event === 'dt') s.dt = true;
        });
        return by;
    }

    /** 大类 → 行：触板 ≥2 只或主线大类有触板的单独一行，其余进「零散」；按第一只触板时间排，一样早按兜底顺序。 */
    function laneRows(touch, order) {
        var by = {};
        touch.forEach(function (s) { (by[s.lane] = by[s.lane] || []).push(s); });
        var own = Object.keys(by).filter(function (lane) {
            return lane !== OTHER && (by[lane].length >= 2 || by[lane].some(function (s) { return s.hot_lane; }));
        });
        var rank = function (lane) { var i = (order || []).indexOf(lane); return i < 0 ? 999 : i; };
        var first = function (lane) { return by[lane].reduce(function (m, s) { return hms(s.first_minute) < m ? hms(s.first_minute) : m; }, '99'); };
        own.sort(function (a, b) { return first(a) < first(b) ? -1 : first(a) > first(b) ? 1 : rank(a) - rank(b); });
        return {own: own, by: by};
    }

    function byRank(a, b) {
        return ((a.lane_rank || 999) - (b.lane_rank || 999)) || (hms(a.first_minute) < hms(b.first_minute) ? -1 : 1);
    }

    /**
     * 台账 + 游标 → 画图要的东西。opts：cursor（HH:MM:SS，空 = 用全部）、expanded（{大类: true}）、pos（轴分钟 → 下标）、
     * endPos（时段条画到的下标）、pxPerSlot（一格多少像素，排拨名字用）、order（大类兜底顺序）。
     * 返回 {slots, slotOf, items, flags, heads, tl, stocks}；slots 的每项 {lane, label, first, theme, kind, code}。
     */
    function prepare(zt, opts) {
        opts = opts || {};
        var cursor = opts.cursor ? hms(opts.cursor) : null;
        var expanded = opts.expanded || {};
        var stocks = ((zt && zt.stocks) || []).filter(function (s) { return seen(s.first_minute, cursor); });
        var tl = timelines(zt && zt.events, cursor);
        var touch = stocks.filter(function (s) { return s.role === 'touch'; });
        var downs = stocks.filter(function (s) { return s.role === 'prev_down'; });
        var rows = laneRows(touch, opts.order);
        var ownSet = {};
        rows.own.forEach(function (lane) { ownSet[lane] = true; });
        var out = {slots: [], slotOf: {}, items: [], flags: [], heads: {}, tl: tl, stocks: stocks, pos: opts.pos || {},
                   home: {}, burstOf: {}};
        out.slots.push({lane: RHYTHM, label: RHYTHM, first: true, theme: '触板/炸板', kind: 'rhythm'});
        rhythmItems(out, touch, downs, tl);
        var note = opts.note || (zt && zt.available && !stocks.length ? '截至这一分钟还没有触板' : '');
        if (note && opts.notePos != null) push(out, {kind: 'note', x0: opts.notePos, x1: opts.notePos, slot: 0, text: note});
        rows.own.forEach(function (lane) {
            var members = rows.by[lane].slice().sort(byRank);
            var laneDowns = downs.filter(function (s) { return s.lane === lane; });
            addGroup(out, lane, members, laneDowns, expanded[lane], opts, 'lane');
        });
        var loose = touch.filter(function (s) { return !ownSet[s.lane]; }).sort(function (a, b) {
            return hms(a.first_minute) < hms(b.first_minute) ? -1 : 1;
        });
        var looseDowns = downs.filter(function (s) { return !ownSet[s.lane]; });
        if (loose.length || looseDowns.length) addGroup(out, LOOSE, loose, looseDowns, expanded[LOOSE], opts, 'loose');
        return out;
    }

    /** 一组行（一个大类或「零散」）：收起时一行，展开时一行 + 一股一行。 */
    function addGroup(out, lane, members, downs, open, opts, kind) {
        var sealedNow = members.filter(function (s) { return (out.tl[s.stock_code] || {}).sealed; }).length;
        var row = out.slots.length;
        out.heads[lane] = {touch: members.length, sealed: sealedNow, open: !!open};
        out.slots.push({lane: lane, label: lane, first: true, kind: kind, open: !!open,
                        theme: kind === 'loose' ? members.length + '只' : members.length + '/' + sealedNow});
        out.slotOf['zt:' + lane] = row;
        var bursts = kind === 'lane' ? numberBursts(burstsOf(members, out.tl)) : [];
        members.forEach(function (s) { out.home[s.stock_code + '|touch'] = lane; });
        downs.forEach(function (s) { out.home[s.stock_code + '|prev_down'] = lane; });
        bursts.forEach(function (b) { b.members.forEach(function (s) { out.burstOf[s.stock_code] = b; }); });
        var pps = opts.pxPerSlot || 4;
        var place = packRow(out, members, downs, pps);
        if (kind === 'lane') segItems(out, members, row, place, pps);
        members.forEach(function (s) { dotItems(out, s, row, kind === 'lane', place[s.stock_code + '|touch']); });
        downs.forEach(function (s) { downItem(out, s, row, place[s.stock_code + '|prev_down']); });
        if (kind === 'lane') burstItems(out, bursts, row, pps, place, opts.maxPx);
        if (!open) return;
        members.forEach(function (s) {
            var r = out.slots.length;
            out.slots.push({lane: lane, label: '', first: false, kind: 'stock', code: s.stock_code, theme: s.stock_name || s.stock_code});
            stockRowItems(out, s, r, bursts, opts);
        });
        downs.forEach(function (s) {
            var r = out.slots.length;
            out.slots.push({lane: lane, label: '', first: false, kind: 'stock', code: s.stock_code, theme: s.stock_name || s.stock_code});
            downItem(out, s, r);
        });
    }

    function xOf(out, t) { var x = out.pos[axisMinute(t)]; return x == null ? null : x; }

    function push(out, item) { if (item.x0 != null) out.items.push(item); }

    /** 节奏行：每分钟新触板、新炸板、昨日涨停新破 -5% 的只数。 */
    function rhythmItems(out, touch, downs, tl) {
        var at = {};
        var bump = function (t, key) { var x = xOf(out, t); if (x == null) return; (at[x] = at[x] || {touch: 0, brk: 0, down: 0})[key] += 1; };
        touch.forEach(function (s) { bump(s.first_minute, 'touch'); });
        downs.forEach(function (s) { bump(s.first_minute, 'down'); });
        Object.keys(tl).forEach(function (code) { tl[code].breaks.forEach(function (t) { bump(t, 'brk'); }); });
        var max = 1;
        Object.keys(at).forEach(function (x) { max = Math.max(max, at[x].touch, at[x].brk + at[x].down); });
        Object.keys(at).forEach(function (x) {
            push(out, {kind: 'rhythm', x0: Number(x), x1: Number(x), slot: 0, n: at[x], max: max});
        });
    }

    /** 一个大类里的拨：按台账的拨号分组（拨号在触板那一刻就定了）；首封 = 这拨盘中第一个封住的，先拉 = 最早急拉的。 */
    function burstsOf(members, tl) {
        var by = {};
        members.forEach(function (s) { (by[s.burst_no] = by[s.burst_no] || []).push(s); });
        return Object.keys(by).map(function (no) {
            var list = by[no].sort(function (a, b) { return (a.burst_rank || 0) - (b.burst_rank || 0); });
            var intraday = list.filter(function (s) { return hms(s.first_minute) !== AUCTION; });
            var sealer = null;
            intraday.forEach(function (s) {
                var f = (tl[s.stock_code] || {}).firstSeal;
                if (f && (!sealer || f < sealer.t)) sealer = {t: f, s: s};
            });
            var puller = null;
            intraday.forEach(function (s) {
                if (s.sharp_minute && (!puller || hms(s.sharp_minute) < hms(puller.sharp_minute))) puller = s;
            });
            return {no: Number(no), members: list, auction: list.length - intraday.length,
                    sealer: sealer ? sealer.s : null, puller: puller && (!sealer || puller !== sealer.s) ? puller : null};
        }).sort(function (a, b) { return a.no - b.no; });
    }

    /** 一个大类里有两拨以上 ≥2 只的拨时，按先后给这些拨编号 ①②③（拨名字和展开行的「首封 / 先拉」带上，分得清是哪一拨的）。 */
    function numberBursts(bursts) {
        var big = bursts.filter(function (b) { return b.members.length >= 2; });
        if (big.length > 1) big.forEach(function (b, i) { b.mark = i < 20 ? String.fromCharCode(0x2460 + i) : '(' + (i + 1) + ')'; });
        return bursts;
    }

    /**
     * 收起行里每个点放在哪：按时间先后（触板先、昨涨停破位后）给每个点找位置，先试它自己那一分钟的中间、上、下三格，
     * 三格都被左右 STEP 像素内的点占了就往右挪一格再试。返回 {代码|身份: {dx, dy}}（像素）。
     * 一分钟约 4 像素、点径 6 像素，所以相邻几分钟的点会上下交错；同一分钟扎堆时堆成一小片往右长，越密越宽，一眼看得出密度。
     */
    function packRow(out, members, downs, pps) {
        var taken = [];
        var place = {};
        var list = members.map(function (s) { return {s: s, key: s.stock_code + '|touch'}; })
            .concat(downs.map(function (s) { return {s: s, key: s.stock_code + '|prev_down'}; }));
        list.forEach(function (one) {
            var x = xOf(out, one.s.first_minute);
            if (x == null) return;
            var base = x * pps;
            for (var c = 0; c <= MAX_SPILL; c++) {
                var px = base + c * STEP;
                for (var v = 0; v < LANES_Y.length; v++) {
                    var hit = taken.some(function (t) { return t.v === v && Math.abs(t.px - px) < STEP; });
                    if (!hit || c === MAX_SPILL) {
                        taken.push({px: px, v: v});
                        place[one.key] = {dx: px - base, dy: LANES_Y[v]};
                        return;
                    }
                }
            }
        });
        return place;
    }

    function segItems(out, members, row, place, pps) {
        var by = {};
        members.forEach(function (s) { (by[s.seg_no] = by[s.seg_no] || []).push(s); });
        Object.keys(by).forEach(function (no) {
            var list = by[no];
            if (list.length < 2) return;
            var xs = list.map(function (s) { return xOf(out, s.first_minute); }).filter(function (x) { return x != null; });
            if (!xs.length) return;
            var open = list.filter(function (s) { return !(out.tl[s.stock_code] || {}).sealed; }).length;
            var x1 = Math.max.apply(null, xs);
            push(out, {kind: 'seg', x0: Math.min.apply(null, xs), x1: x1, slot: row, dx1: spillPast(out, list, x1, place, pps),
                       broken: open * 2 > list.length, size: list.length});
        });
    }

    /** 一批点里最右边那个超出 x1 那一分钟多少像素（拨名字、段底色跟着往右让）。 */
    function spillPast(out, list, x1, place, pps) {
        var right = 0;
        list.forEach(function (s) {
            var x = xOf(out, s.first_minute);
            var p = place[s.stock_code + '|touch'];
            if (x != null && p) right = Math.max(right, x * pps + p.dx - x1 * pps);
        });
        return right;
    }

    /** 收起的大类行里一只股：急拉细线 + 触板点（位置见 packRow；竞价封住的画小方块）+ 炸板绿叉。 */
    function dotItems(out, s, row, laneRow, p) {
        var x = xOf(out, s.first_minute);
        if (x == null) return;
        p = p || {dx: 0, dy: 0};
        var state = out.tl[s.stock_code] || {};
        var faded = laneRow && (s.seg_rank || 0) >= BACK_RANK;
        var sx = s.sharp_minute ? xOf(out, s.sharp_minute) : null;
        if (sx != null && sx < x) push(out, {kind: 'line', x0: sx, x1: x, dx1: p.dx, slot: row, dy: p.dy, faded: faded});
        push(out, {kind: 'dot', x0: x, x1: x, dx: p.dx, slot: row, dy: p.dy, sealed: !!state.sealed, faded: faded, code: s.stock_code,
                   auction: hms(s.first_minute) === AUCTION});
        (state.breaks || []).forEach(function (t) {
            var bx = xOf(out, t);
            if (bx != null) push(out, {kind: 'cross', x0: bx, x1: bx, slot: row, dy: p.dy, faded: faded, code: s.stock_code, small: true});
        });
    }

    function downItem(out, s, row, p) {
        var x = xOf(out, s.first_minute);
        p = p || {dx: 0, dy: 0};
        push(out, {kind: 'down', x0: x, x1: x, dx: p.dx, dy: p.dy, slot: row, dt: !!(out.tl[s.stock_code] || {}).dt, code: s.stock_code});
    }

    /**
     * 拨名字：「涨停N 竞价K 首封X 先拉Y」写在这拨最后一只右边；压到同一行下一拨或超出画布右边（maxPx，相对坐标区左边的像素）时
     * 退成「涨停N」，还放不下就改写到这拨第一只的左边（不压前一拨的名字和点），都放不下才不写；到第 3 只时分时图挂标签。
     */
    function burstItems(out, bursts, row, pxPerSlot, place, maxPx) {
        var usedRight = 0;   // 这一行已经占到的最右像素（前面拨的名字、点）
        bursts.forEach(function (b, i) {
            var xs = b.members.map(function (s) { return xOf(out, s.first_minute); }).filter(function (x) { return x != null; });
            if (!xs.length) return;
            var lane = b.members[0].lane;
            if (b.members.length >= FLAG_SIZE) {
                var third = b.members.map(function (s) { return hms(s.first_minute); }).sort()[FLAG_SIZE - 1];
                out.flags.push({t: axisMinute(third), text: lane + '涨停' + b.members.length, lane: lane, n: b.members.length});
            }
            if (b.members.length < 2) {   // 单只不写名字，但它的点占着位置，后面拨的名字往左写时不压它
                usedRight = Math.max(usedRight, Math.max.apply(null, xs) * pxPerSlot + spillPast(out, b.members, Math.max.apply(null, xs), place || {}, pxPerSlot) + 4);
                return;
            }
            var next = bursts[i + 1];
            var nextX = next ? Math.min.apply(null, next.members.map(function (s) { return xOf(out, s.first_minute); })
                .filter(function (x) { return x != null; }).concat([1e9])) : 1e9;
            var end = Math.max.apply(null, xs);
            var count = (b.mark || '') + '涨停' + b.members.length;
            var full = count + (b.auction ? ' 竞价' + b.auction : '')
                + (b.sealer ? ' 首封' + b.sealer.stock_name : '') + (b.puller ? ' 先拉' + b.puller.stock_name : '');
            var spill = spillPast(out, b.members, end, place || {}, pxPerSlot);
            var room = (nextX - end - 1) * pxPerSlot - spill;
            if (maxPx) room = Math.min(room, maxPx - end * pxPerSlot - spill - 10);
            var fit = function (width) { return textWidth(full, 13) <= width ? full : textWidth(count, 13) <= width ? count : ''; };
            var text = fit(room);
            var start = Math.min.apply(null, xs);
            if (text) {
                push(out, {kind: 'burst', x0: end, x1: end, dx: spill, slot: row, text: text, burst: b});
                usedRight = end * pxPerSlot + spill + 10 + textWidth(text, 13);
            } else {
                text = fit(start * pxPerSlot - usedRight - 14);
                if (text) push(out, {kind: 'burst', x0: start, x1: start, slot: row, text: text, burst: b, left: true});
                usedRight = end * pxPerSlot + spill;
            }
        });
    }

    /** 展开后一股一行：急拉细线、封着 / 打开的时段条、炸板绿叉、行尾标记。 */
    function stockRowItems(out, s, row, bursts, opts) {
        var x = xOf(out, s.first_minute);
        if (x == null) return;
        var state = out.tl[s.stock_code] || {spans: [], breaks: []};
        var sx = s.sharp_minute ? xOf(out, s.sharp_minute) : null;
        if (sx != null && sx < x) push(out, {kind: 'line', x0: sx, x1: x, slot: row, dy: 0});
        var end = opts.endPos != null ? opts.endPos : x;
        state.spans.forEach(function (sp) {
            var a = xOf(out, sp.from);
            var b = sp.to ? xOf(out, sp.to) : end;
            if (a == null || b == null) return;
            if (sp.to && b <= a) return;   // 同一分钟里触板就封住：没有打开的时段
            push(out, {kind: 'bar', x0: a, x1: sp.to ? b - 1 : b, slot: row, sealed: sp.sealed});
        });
        state.breaks.forEach(function (t) {
            var bx = xOf(out, t);
            if (bx != null) push(out, {kind: 'cross', x0: bx, x1: bx, slot: row, dy: 0});
        });
        var b = bursts.filter(function (one) { return one.members.indexOf(s) >= 0; })[0];
        var tags = [];
        if (hms(s.first_minute) === AUCTION) tags.push('竞价');
        if (b && b.sealer === s && b.members.length >= 2) tags.push((b.mark || '') + '首封');
        if (b && b.puller === s) tags.push((b.sealer === s ? '' : b.mark || '') + '先拉');
        if ((s.seg_rank || 0) >= BACK_RANK) tags.push('后排');
        if (tags.length) push(out, {kind: 'tag', x0: Math.max(end, x), x1: Math.max(end, x), slot: row, text: tags.join('·')});
    }

    /** 画一个图形元素（ECharts custom 系列的 renderItem 调）。段底色、急拉线、时段条不接鼠标：点在上面等于点空白处，选中鼠标所在的分钟。 */
    function renderItem(item, api) {
        if (!item) return null;
        var a = api.coord([item.x0, item.slot]);
        var b = api.coord([item.x1, item.slot]);
        var band = api.size([1, 1]);
        var y = a[1] + (item.dy || 0);
        var cx = a[0] + (item.dx || 0);
        var opacity = item.faded ? 0.42 : 1;
        var purple = QP.c('PURPLE_HEAVY');
        if (item.kind === 'seg') {
            var h = Math.max(band[1] * 0.86, 10);
            return {type: 'rect', z2: 0, silent: true, shape: {x: a[0] - 6, y: a[1] - h / 2, width: b[0] - a[0] + (item.dx1 || 0) + 12, height: h, r: 3},
                    style: {fill: item.broken ? QP.c('GREEN_PALE') : 'rgba(255,204,204,.55)'}};
        }
        if (item.kind === 'line') {
            return {type: 'line', z2: 1, silent: true, shape: {x1: a[0], y1: y, x2: b[0] + (item.dx1 || 0), y2: y},
                    style: {stroke: QP.c('PURPLE_3'), lineWidth: 1.2, opacity: opacity}};
        }
        if (item.kind === 'dot') {
            var dotStyle = {fill: item.sealed ? purple : '#fff', stroke: purple, lineWidth: 1.2, opacity: opacity};
            if (item.auction) {   // 竞价就封住的：小方块
                return {type: 'rect', z2: 3, shape: {x: cx - DOT_R, y: y - DOT_R, width: DOT_R * 2, height: DOT_R * 2}, style: dotStyle};
            }
            return {type: 'circle', z2: 3, shape: {cx: cx, cy: y, r: DOT_R}, style: dotStyle};
        }
        if (item.kind === 'cross') {
            var c = item.small ? 2.5 : 4;
            // z2 要写在两条线上：组上的 z2 不传给子元素，展开行里会被时段条盖住
            return {type: 'group', children: [
                {type: 'line', z2: 4, shape: {x1: a[0] - c, y1: y - c, x2: a[0] + c, y2: y + c}, style: {stroke: QP.c('GREEN_7'), lineWidth: 1.8, opacity: opacity}},
                {type: 'line', z2: 4, shape: {x1: a[0] - c, y1: y + c, x2: a[0] + c, y2: y - c}, style: {stroke: QP.c('GREEN_7'), lineWidth: 1.8, opacity: opacity}},
            ]};
        }
        if (item.kind === 'down') {
            var r = item.dt ? 5 : 3.8;
            return {type: 'polygon', z2: 3, shape: {points: [[cx - r, y - r * 0.8], [cx + r, y - r * 0.8], [cx, y + r]]},
                    style: {fill: QP.c(item.dt ? 'GREEN_HEAVY' : 'GREEN_6')}};
        }
        if (item.kind === 'bar') {
            var bh = Math.max(Math.round(band[1] * 0.34), 8);
            return {type: 'rect', z2: 2, silent: true, shape: {x: a[0] - band[0] / 2, y: y - bh / 2, width: Math.max(b[0] - a[0] + band[0], 2), height: bh},
                    style: item.sealed ? {fill: purple} : {fill: '#fff', stroke: QP.c('PURPLE_4'), lineWidth: 1}};
        }
        if (item.kind === 'note') {
            return {type: 'text', z2: 6, silent: true, style: {text: item.text, x: a[0], y: y, align: 'center', verticalAlign: 'middle',
                                                              fill: QP.c('GREY_7'), font: '13px sans-serif'}};
        }
        if (item.kind === 'burst' && item.left) {   // 右边放不下：写在这拨第一只的左边
            return {type: 'text', z2: 6, style: {text: item.text, x: a[0] - band[0] / 2 - 7, y: y, verticalAlign: 'middle', align: 'right',
                                                  fill: QP.c('PURPLE_9'), stroke: '#fff', lineWidth: 3,
                                                  font: 'bold 13px sans-serif'}};   // ui-contract-exception: 图内密集标记
        }
        if (item.kind === 'burst' || item.kind === 'tag') {
            // 行尾标记画在 15:00 右边的留白里（只有 72px，放「③先拉·后排」要 12px 字；悬停有 13px 的完整说明，见 tipHtml）
            var tag = item.kind === 'tag';
            return {type: 'text', z2: 6, style: {text: item.text, x: cx + band[0] / 2 + (tag ? 3 : 7), y: y, verticalAlign: 'middle',
                                                  align: 'left', fill: QP.c(tag && item.text === '后排' ? 'GREY_8' : 'PURPLE_9'),
                                                  // 白边：拨名字可能压在后面的叉、▼ 上，字照样看得清
                                                  stroke: '#fff', lineWidth: 3,
                                                  font: 'bold ' + (tag ? 12 : 13) + 'px sans-serif'}};   // ui-contract-exception: 图内密集标记
        }
        if (item.kind === 'rhythm') {
            var half = Math.max(band[1] / 2 - 2, 4);
            var w = Math.max(band[0] * 0.7, 1.5);
            var unit = half / item.max;
            var kids = [];
            if (item.n.touch) kids.push({type: 'rect', shape: {x: a[0] - w / 2, y: a[1] - item.n.touch * unit, width: w, height: item.n.touch * unit},
                                         style: {fill: purple}});
            if (item.n.brk) kids.push({type: 'rect', shape: {x: a[0] - w / 2, y: a[1], width: w, height: item.n.brk * unit},
                                       style: {fill: QP.c('GREEN_7')}});
            if (item.n.down) kids.push({type: 'rect', shape: {x: a[0] - w / 2, y: a[1] + item.n.brk * unit, width: w, height: item.n.down * unit},
                                        style: {fill: QP.c('GREEN_2')}});
            return {type: 'group', z2: 2, children: kids};
        }
        return null;
    }

    /** ECharts 系列：坐标区与泳道同一组（横轴 1、纵轴 2）。 */
    function series(zctx) {
        return [{name: SERIES, type: 'custom', xAxisIndex: 1, yAxisIndex: 2, cursor: 'pointer',
                 data: zctx.items.map(function (it, i) { return [it.x0, it.x1, it.slot, i]; }),
                 encode: {x: [0, 1], y: 2}, clip: false,
                 renderItem: function (params, api) { return renderItem(zctx.items[api.value(3)], api); }}];
    }

    var VERB_COLOR = {zt: 'PURPLE_HEAVY', touch: 'PURPLE_6', brk: 'GREEN_7', down: 'GREEN_HEAVY'};

    function verbHtml(text, tone) {
        return '<span class="itl-tip__ztverb" style="color:' + QP.c(VERB_COLOR[tone]) + '">' + esc(text) + '</span>';
    }

    /** 触板股这一分钟的动作：触板就封住 = 涨停，触板没封住、封住、回封、炸板。返回 {time, key, html} 或 null。 */
    function touchLine(zctx, s, evs, minute, loose) {
        var has = {};
        evs.forEach(function (e) { has[e.event] = e; });
        if (!has.touch && !has.seal && !has.reseal && !has.break) return null;
        var label = minute === '09:30:00' && hms(s.first_minute) === AUCTION ? AUCTION : minute;
        var sec = has.touch && s.first_sec ? hms(s.first_sec) : null;
        var parts = [];
        var verb;
        var tone = 'zt';
        if (has.touch) {
            tone = has.seal ? 'zt' : 'touch';
            verb = verbHtml(hms(s.first_minute) === AUCTION ? '竞价涨停' : has.seal ? '涨停' : '触板没封住', tone);
        } else if (has.seal) verb = verbHtml('封住', 'zt') + '（' + hhmm(s.first_minute) + ' 触板）';
        else if (has.reseal) verb = verbHtml('回封', 'zt');
        else {
            tone = 'brk';
            verb = verbHtml(has.break.seq > 1 ? '第' + has.break.seq + '次炸板' : '炸板', tone);
        }
        if (has.touch) {
            if (s.sharp_minute && hms(s.sharp_minute) < hms(s.first_minute)) parts.push(hhmm(s.sharp_minute) + ' 急拉');
            if (s.low_pct != null && hms(s.first_minute) !== AUCTION) parts.push('从 ' + Number(s.low_pct).toFixed(1) + '% 拉 ' + Number(s.run_pct).toFixed(1) + ' 个点');
            if (s.prev_board_desc) parts.push('昨' + esc(s.prev_board_desc));
            if (s.leader_role) parts.push('终审' + esc(s.leader_role));
            var b = zctx.burstOf[s.stock_code];
            if (b && b.members.length >= 2) {
                parts.push((b.mark || '') + '拨第' + s.burst_rank + '只' + (b.sealer === s ? '·首封' : '') + (b.puller === s ? '·先拉' : ''));
            }
            if ((s.seg_rank || 0) >= BACK_RANK) parts.push('后排');
        }
        return {tone: tone, key: (sec || hms(label)) + s.stock_code, code: s.stock_code,
                html: '<span class="itl-tip__zttime">' + (sec || hhmm(label)) + '</span> <b>' + esc(s.stock_name) + '</b>'
                      + (loose ? '<span class="itl-tip__ztlane-tag">' + esc(s.lane) + '</span>' : '') + ' ' + verb
                      + (parts.length ? '<span class="itl-tip__ztmore"> · ' + parts.join(' · ') + '</span>' : '')};
    }

    /** 昨日涨停股这一分钟跌破 -5% 或跌停。 */
    function downLine(s, evs, minute, loose) {
        var has = {};
        evs.forEach(function (e) { has[e.event] = e; });
        if (!has.down5 && !has.dt) return null;
        var text = has.dt ? (has.down5 ? '跌破 -5% 并跌停' : '跌停') : '跌破 -5%';
        return {tone: 'down', key: hms(minute) + 'z' + s.stock_code, code: s.stock_code,
                html: '<span class="itl-tip__zttime">' + hhmm(minute) + '</span> <b>' + esc(s.stock_name) + '</b>'
                      + (loose ? '<span class="itl-tip__ztlane-tag">' + esc(s.lane) + '</span>' : '') + ' '
                      + verbHtml('▼ ' + text, 'down') + '<span class="itl-tip__ztmore"> · 昨日涨停'
                      + (s.prev_board_desc ? '（' + esc(s.prev_board_desc) + '）' : '') + '</span>'};
    }

    /**
     * 悬停那一分钟：这一分钟有动作（触板、封住、回封、炸板、昨涨停破 -5%、跌停）的股，按泳道分块（块的先后和图上的行一样），
     * 块内按时间排（有开盘啦秒的按秒，没有的排在这一分钟末尾）。hover = {lane, code}：鼠标所在的泳道整块高亮（展开行再高亮那只股），
     * 这一分钟那条泳道没有动作时也列出这块、写「这一分钟没有涨停、炸板」。
     */
    function tipHtml(zctx, t, hover) {
        if (!zctx) return '';
        var minute = hms(t);
        var blocks = {};
        var byCode = {};
        zctx.stocks.forEach(function (s) { (byCode[s.stock_code] = byCode[s.stock_code] || {})[s.role] = s; });
        Object.keys(byCode).forEach(function (code) {
            var evs = ((zctx.tl[code] || {}).events || []).filter(function (e) { return axisMinute(e.minute_point) === minute; });
            if (!evs.length) return;
            var rows = byCode[code];
            var add = function (s, line) {
                if (!s || !line) return;
                var home = zctx.home[s.stock_code + '|' + s.role] || LOOSE;
                (blocks[home] = blocks[home] || []).push(line);
            };
            if (rows.touch) add(rows.touch, touchLine(zctx, rows.touch, evs, minute, zctx.home[code + '|touch'] === LOOSE));
            var downRow = rows.prev_down || rows.touch;
            if (downRow) add(downRow, downLine(downRow, evs, minute, zctx.home[code + '|' + downRow.role] === LOOSE));
        });
        var hoverLane = hover && hover.lane;
        var order = zctx.slots.filter(function (sl) { return sl.kind === 'lane' || sl.kind === 'loose'; }).map(function (sl) { return sl.lane; });
        var html = order.filter(function (lane) { return blocks[lane] || lane === hoverLane; }).map(function (lane) {
            var lines = (blocks[lane] || []).sort(function (a, b) { return a.key < b.key ? -1 : a.key > b.key ? 1 : 0; });
            var count = {zt: 0, touch: 0, brk: 0, down: 0};
            lines.forEach(function (l) { count[l.tone] += 1; });
            var sum = [['zt', '封板'], ['touch', '触板没封'], ['brk', '炸板'], ['down', '昨涨停破位']].filter(function (k) { return count[k[0]]; })
                .map(function (k) { return verbHtml(k[1] + ' ' + count[k[0]], k[0]); }).join(' · ');
            var body = lines.length ? lines.map(function (l) {
                return '<div class="itl-tip__ztline' + (hover && hover.code === l.code ? ' is-on' : '') + '">' + l.html + '</div>';
            }).join('') : '<div class="itl-tip__ztline itl-tip__ztnone">这一分钟没有涨停、炸板</div>';
            return '<div class="itl-tip__ztblock' + (lane === hoverLane ? ' is-on' : '') + '"><div class="itl-tip__zthead"><b>' + esc(lane)
                + '</b>' + (sum ? '<span>' + sum + '</span>' : '') + '</div>' + body + '</div>';
        }).join('');
        return html ? '<div class="itl-tip__zt">' + html + '</div>' : '';
    }

    /**
     * 没有台账时「节奏」行中间写的提示（zt = /zt_lanes 的包，null = 还没取到）；有台账返回空串。
     * 当天：盘中由盘中解读进程每 15 秒写一次，进程没开时收盘后 16:05 才有；历史日：收盘后 16:05 生成。
     */
    function emptyNote(zt) {
        if (!zt) return '涨停数据还没取到，取到后自动画上';
        if (zt.available) return '';
        if (zt.today) return '今天的涨停还没出来，09:25 起每 15 秒更新，最晚收盘后 16:05 补齐';
        return '这一天没有涨停数据';
    }

    /**
     * 点了触板点或拨名字：右栏要列的那批股 {minute, codes, title}；别的图形（叉、▼、底色）返回 null，照旧只选中那一分钟。
     * 拨名字：整拨，分钟取这拨最后一只触板的分钟；大类行里的点：这拨里不晚于它触板的几只，分钟取它触板的分钟；
     * 零散行的点、不成拨（一拨只有它一只）的点：只列它自己。
     */
    function pickOf(zctx, axis, index) {
        var it = zctx && zctx.items[index];
        if (!it) return null;
        var lane = (zctx.slots[it.slot] || {}).lane;
        var codes = function (list) { return list.map(function (s) { return s.stock_code; }); };
        if (it.kind === 'burst') {
            var all = it.burst.members;
            var last = all.map(function (s) { return axisMinute(s.first_minute); }).sort().pop();
            return {minute: last, codes: codes(all), title: lane + ' ' + (it.burst.mark || '') + '涨停' + all.length, lane: lane};
        }
        if (it.kind !== 'dot' || !it.code) return null;
        var s = zctx.stocks.filter(function (one) { return one.stock_code === it.code && one.role === 'touch'; })[0];
        if (!s) return null;
        var minute = axis[it.x0] || axisMinute(s.first_minute);
        var b = zctx.burstOf[s.stock_code];
        var upto = b && b.members.length >= 2 ? b.members.filter(function (m) { return axisMinute(m.first_minute) <= minute; }) : [];
        if (upto.length >= 2) {
            return {minute: minute, codes: codes(upto), title: lane + ' ' + (b.mark || '') + '涨停' + upto.length
                    + (upto.length < b.members.length ? '（这拨共' + b.members.length + '只）' : ''), lane: lane};
        }
        return {minute: minute, codes: [s.stock_code], title: (s.lane || lane) + ' · ' + (s.stock_name || s.stock_code) + ' 触板', lane: lane};
    }

    /** 某个图形元素对应的分钟（点击用）：拨名字取这拨第一只触板的分钟，其余取元素起点。 */
    function minuteOf(zctx, axis, index) {
        var it = zctx && zctx.items[index];
        if (!it) return null;
        if (it.kind === 'burst') return axisMinute(it.burst.members[0].first_minute);
        return axis[it.x0] || null;
    }

    return {prepare: prepare, series: series, renderItem: renderItem, tipHtml: tipHtml, minuteOf: minuteOf, timelines: timelines,
            pickOf: pickOf, emptyNote: emptyNote,
            SERIES: SERIES, RHYTHM: RHYTHM, LOOSE: LOOSE, ROW_HEIGHT: ROW_HEIGHT};
})();
