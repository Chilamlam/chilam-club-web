/**
 * 盘中解析 · 泳道右侧的「15 分钟强度急变」标记（2026-11-04 用户定）：全部一级概念里题材强度 15 分钟变化涨得最多的前三、
 * 跌得最多的前三，挂在主图泳道的右边，涨第一、跌第一外圈有一圈闪烁的光，一眼看出眼下哪条赛道拉得最急、砸得最急。
 *
 * 数据和中栏「所有概念」那一列「15分变化」是同一份（timeline_watch_concepts.js 算好名次后经 onMovers 交给宿主，宿主转给主图）：
 * 跟最新时取概念列表 + 概念雷达的 kpl_strength_chg_15m，手动停在某一分钟或轻量演练时取那一分钟的概念快照，
 * 所以演练里每走一步，标记跟着换成那一刻的前三。只算大于 0 的涨、小于 0 的跌，不足三个就少挂几个。
 *
 * 挂在哪一行（place，纯函数）：
 *   1. 泳道某一行的题材名和概念名相同（比较前去掉末尾「概念」二字，机器人概念 ↔ 机器人）→ 那一行；
 *   2. 某个大类名和概念名相同 → 这个大类的第一行；
 *   3. 都没有时按开盘啦代码找：这个概念出现在哪个大类的事件里最多（同样多取排在前面的大类），挂到这个大类里出现最多的那一行；
 *   4. 想挂的那一行已经被别的标记占了，往下找同大类的空行，再不行找离它最近的空行；
 *   5. 还对不上的（比如「业绩增长」这类泳道里没有的概念）堆在泳道区底部的空行，描虚线边、悬停写「未进泳道」；
 *      空行不够时排到泳道下方另起的几行（主图跟着加高）。
 * 先摆涨第一、跌第一，再摆第二、第三，好位置留给最急的。涨停泳道（行是涨停股）不挂。
 *
 * 画法：标记是主图 graphic 里的圆角框 + 文字（elements），第 1 名实底白字、2～3 名浅底深字，涨红跌绿；
 * 光圈是叠在画布上的一层 HTML（Halos），ECharts 的 graphic 做不了持续动画；按「方向 + 概念」给光圈编号，
 * 主图每次重画只挪位置、动画不重启，换了第一名才换一个新光圈（重启的那一下正好提示「换人了」）。
 * 点标记交给宿主（主图的 onMover），左栏切到「成分股」列它（2026-11-05 晚用户定，再点收起）；悬停的说明由主图写到画布的 title 上。
 */
window.IntradayTimelineMovers = (function () {
    'use strict';

    var TOP_N = 3;
    var FONT = 12;
    var BADGE_H = 18;
    var NAME_MAX = 4;   // 名字最多写几个字，超出截断（悬停看全名）

    function num(v) { return v == null || v === '' || isNaN(+v) ? null : +v; }
    function normName(s) { return String(s || '').replace(/概念$/, ''); }

    /**
     * 从一级概念的行里挑出前三：rows 每行 {concept_code, concept_name, strength_chg_15m, strength}。
     * 同值按代码排，结果稳定。返回 {up: [...], down: [...]}，每项 {code, name, v, strength, rank, dir}。
     */
    function pick(rows) {
        var list = (rows || []).map(function (r) {
            return {code: String(r.concept_code || ''), name: r.concept_name || String(r.concept_code || ''),
                    v: num(r.strength_chg_15m), strength: num(r.strength)};
        }).filter(function (x) { return x.code && x.v != null && x.v !== 0; });
        var byCode = function (a, b) { return a.code < b.code ? -1 : a.code > b.code ? 1 : 0; };
        var up = list.filter(function (x) { return x.v > 0; }).sort(function (a, b) { return (b.v - a.v) || byCode(a, b); });
        var down = list.filter(function (x) { return x.v < 0; }).sort(function (a, b) { return (a.v - b.v) || byCode(a, b); });
        var tag = function (arr, dir) {
            return arr.slice(0, TOP_N).map(function (x, i) { return Object.assign({}, x, {rank: i + 1, dir: dir}); });
        };
        return {up: tag(up, 1), down: tag(down, -1)};
    }

    /** 签名：同一组名次与数值不重发、不重画。 */
    function signature(m) {
        if (!m) return '';
        var part = function (arr) { return (arr || []).map(function (x) { return x.code + ':' + x.v; }).join(','); };
        return [m.tradeDate || '', m.asOf || '', part(m.up), part(m.down)].join('|');
    }

    /** 每个概念代码在各大类、各行的事件里出现了几次（事件带开盘啦概念代码）。 */
    function codeHits(ctx) {
        var lanes = {};
        var rows = {};
        (ctx.episodes || []).forEach(function (ep) {
            var i = ctx.slotOf ? ctx.slotOf[ep.id] : null;
            var slot = i != null ? ctx.slots[i] : null;
            if (!slot) return;
            (ep.events || []).forEach(function (ev) {
                (ev.concepts || []).forEach(function (c) {
                    var code = String(c.code || '');
                    if (!code) return;
                    var l = lanes[code] = lanes[code] || {};
                    l[slot.lane] = (l[slot.lane] || 0) + 1;
                    var r = rows[code] = rows[code] || {};
                    r[i] = (r[i] || 0) + 1;
                });
            });
        });
        return {lanes: lanes, rows: rows};
    }

    /**
     * 把前三摆到泳道的行上。ctx 是主图 prepare 出来的 {slots, slotOf, episodes}；movers 是 pick 的结果。
     * 返回 {items: [{m, row, matched}], overflow}：row 是行号（大于等于行数的是泳道下方另起的行），matched 为假是「未进泳道」；
     * overflow 是另起了几行。
     */
    function place(ctx, movers) {
        var out = {items: [], overflow: 0};
        if (!ctx || ctx.zt || !movers) return out;
        var slots = ctx.slots || [];
        var n = slots.length;
        var laneRows = {};
        var laneOrder = [];
        slots.forEach(function (s, i) {
            if (!laneRows[s.lane]) { laneRows[s.lane] = []; laneOrder.push(s.lane); }
            laneRows[s.lane].push(i);
        });
        var hits = codeHits(ctx);
        var used = {};
        var free = function (i) { return i >= 0 && i < n && !used[i]; };
        /** 这个大类里的行，按这个概念在行里出现的次数从多到少（同样多按行号）。 */
        var rowsOfLane = function (lane, code) {
            var count = hits.rows[code] || {};
            return (laneRows[lane] || []).slice().sort(function (a, b) { return ((count[b] || 0) - (count[a] || 0)) || (a - b); });
        };
        var nearestFree = function (from) {
            for (var d = 1; d < n; d += 1) {
                if (free(from + d)) return from + d;
                if (free(from - d)) return from - d;
            }
            return null;
        };
        var target = function (m) {
            var name = normName(m.name);
            var row = null;
            slots.forEach(function (s, i) { if (row == null && s.theme && normName(s.theme) === name) row = i; });
            if (row != null) {
                var sameLane = [row].concat(laneRows[slots[row].lane].filter(function (i) { return i !== row; }));
                return {rows: sameLane, home: row};
            }
            var lane = laneOrder.filter(function (l) { return normName(l) === name; })[0] || null;
            if (!lane) {
                var byLane = hits.lanes[m.code] || {};
                lane = laneOrder.filter(function (l) { return byLane[l]; })
                    .sort(function (a, b) { return (byLane[b] - byLane[a]) || (laneOrder.indexOf(a) - laneOrder.indexOf(b)); })[0] || null;
            }
            if (!lane) return null;
            var list = lane === normName(m.name) ? laneRows[lane] : rowsOfLane(lane, m.code);
            return {rows: list, home: list[0]};
        };
        var up = movers.up || [];
        var down = movers.down || [];
        var order = [];
        for (var k = 0; k < TOP_N; k += 1) {
            if (up[k]) order.push(up[k]);
            if (down[k]) order.push(down[k]);
        }
        var loose = [];
        order.forEach(function (m) {
            var t = target(m);
            var row = t ? t.rows.filter(free)[0] : null;
            if (t && row == null) row = nearestFree(t.home);
            if (row == null) { loose.push(m); return; }
            used[row] = true;
            out.items.push({m: m, row: row, matched: true});
        });
        // 对不上的从泳道区最底下的空行往上放，空行不够时排到泳道下方另起的行
        var spare = [];
        for (var i = n - 1; i >= 0; i -= 1) if (!used[i]) spare.push(i);
        loose.forEach(function (m) {
            var row = spare.length ? spare.shift() : n + out.overflow++;
            out.items.push({m: m, row: row, matched: false});
        });
        return out;
    }

    /** 数值写法：带正负号的整数。 */
    function valueText(v) { return (v > 0 ? '+' : '') + Math.round(v); }

    /** 悬停说明。 */
    function title(item) {
        var m = item.m;
        return '15 分钟强度变化 ' + (m.dir > 0 ? '涨幅' : '跌幅') + '第 ' + m.rank + ' · ' + m.name + ' ' + valueText(m.v)
            + (m.strength != null ? '（当前强度 ' + Math.round(m.strength) + '）' : '')
            + (item.matched ? '' : ' · 未进泳道') + ' · 点一下列它的成分股';
    }

    /** 名字截到 NAME_MAX 个字（去掉末尾「概念」）。 */
    function shortName(name) {
        var s = normName(name) || String(name || '');
        return s.length > NAME_MAX ? s.slice(0, NAME_MAX) : s;
    }

    function colors(m) {
        var up = m.dir > 0;
        var heavy = QP.c(up ? 'RED_HEAVY' : 'GREEN_HEAVY');
        return m.rank === 1 ? {fill: heavy, text: QP.c('WHITE'), stroke: heavy}
            : {fill: QP.c(up ? 'RED_PALE' : 'GREEN_PALE'), text: heavy, stroke: QP.c(up ? 'RED_LIGHT' : 'GREEN_LIGHT')};
    }

    /**
     * 主图 graphic 元素。geo = {x: 标记左边的像素位置, maxW: 最多多宽, rowY(行号) → 那一行中线的像素, textWidth(文字, 字号)}；
     * onClick(item) 点了某个标记。返回 {elements, boxes, halos}：boxes 给主图认悬停（{x, y, w, h, title}），
     * halos 给 Halos 摆光圈（只有第一名）。
     */
    function elements(placed, geo, onClick) {
        var els = [];
        var boxes = [];
        var halos = [];
        ((placed && placed.items) || []).forEach(function (item) {
            var m = item.m;
            var value = valueText(m.v);
            var name = shortName(m.name);
            var text = name + ' ' + value;
            while (name.length > 1 && geo.textWidth(text, FONT) > geo.maxW) { name = name.slice(0, -1); text = name + ' ' + value; }
            var w = Math.min(geo.textWidth(text, FONT), geo.maxW);
            var y = geo.rowY(item.row);
            var c = colors(m);
            var box = {x: geo.x, y: y - BADGE_H / 2, w: w, h: BADGE_H, title: title(item)};
            els.push({type: 'group', z: 22, cursor: 'pointer', key: 'itl-mover-' + m.dir + '-' + m.rank,
                      onclick: function () { if (onClick) onClick(item); },
                      children: [
                          {type: 'rect', shape: {x: box.x, y: box.y, width: w, height: BADGE_H, r: 4},
                           style: {fill: c.fill, stroke: c.stroke, lineWidth: 1, lineDash: item.matched ? null : [3, 2]}},
                          {type: 'text', style: {text: text, x: box.x + w / 2, y: y, fill: c.text, font: 'bold ' + FONT + 'px sans-serif',
                                                 align: 'center', verticalAlign: 'middle'}},
                      ]});
            boxes.push(box);
            if (m.rank === 1) halos.push({key: (m.dir > 0 ? 'up|' : 'down|') + m.code, dir: m.dir, x: box.x, y: box.y, w: w, h: BADGE_H});
        });
        return {elements: els, boxes: boxes, halos: halos};
    }

    /**
     * 第一名外圈的闪烁光圈：叠在画布上的一层（不接鼠标），按画布像素摆。同一个编号的光圈只挪位置，动画不重启。
     */
    class Halos {
        constructor(canvas) {
            this.canvas = canvas;
            this.layer = null;
            this.els = {};
        }

        paint(halos) {
            var list = halos || [];
            if (!this.layer && !list.length) return;
            if (!this.layer) {
                this.layer = document.createElement('div');
                this.layer.className = 'itl-mover-halos';
                this.canvas.parentNode.insertBefore(this.layer, this.canvas.nextSibling);
            }
            var c = this.canvas;
            this.layer.style.cssText = 'position:absolute;pointer-events:none;z-index:3;left:' + c.offsetLeft + 'px;top:' + c.offsetTop
                + 'px;width:' + c.offsetWidth + 'px;height:' + c.offsetHeight + 'px;';
            var keep = {};
            list.forEach((h) => {
                keep[h.key] = true;
                var el = this.els[h.key];
                if (!el) {
                    el = document.createElement('span');
                    el.className = 'itl-mover-halo itl-mover-halo--' + (h.dir > 0 ? 'up' : 'down');
                    el.style.setProperty('--itl-halo', QP.c(h.dir > 0 ? 'RED_HEAVY' : 'GREEN_HEAVY'));
                    this.layer.appendChild(el);
                    this.els[h.key] = el;
                }
                el.style.left = (h.x - 2) + 'px';
                el.style.top = (h.y - 2) + 'px';
                el.style.width = (h.w + 4) + 'px';
                el.style.height = (h.h + 4) + 'px';
            });
            Object.keys(this.els).forEach((key) => {
                if (keep[key]) return;
                this.els[key].remove();
                delete this.els[key];
            });
        }

        clear() { this.paint([]); }
    }

    return {pick: pick, place: place, elements: elements, signature: signature, normName: normName, Halos: Halos,
            BADGE_H: BADGE_H, TOP_N: TOP_N};
})();
