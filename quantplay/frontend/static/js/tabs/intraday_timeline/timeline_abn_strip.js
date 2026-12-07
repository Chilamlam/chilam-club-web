/**
 * A股盯盘中栏今日拉升精简表上方的「题材条」（2026-11-30 用户定，方案 docs/需求&专项/261130-今日拉升竞价与开盘过渡/方案-Fable.md 第四节）：
 * 归类排序那一行下面、表格上面一行色条，写着前几名题材的名字和只数，不用往下翻表就看得出此刻哪些题材攒的拉升股多。
 *
 * 位置：插在公共筛选表视图（FilterTableView）的工具栏与表格区之间，固定占一行（定高）；没有数据时这一行留空，表格不上下跳。
 *   视图重画只换表格区和工具栏的内容，不动这一行；宿主每次画表后（含实时行情叠加后的重画）调 mount 确认它还在原位。
 * 数什么：表里当前显示的行，按表格当前归类用的那一列（默认昨概念，取 FilterTableStyles.itl_abn_lite 的 conceptSort.conceptField）
 *   数只数，只数与表里概念格后面的家数一致；从多到少排，同数按在表里先出现的在前（和表里概念名次的算法一致，颜色才对得上）。
 *   另数每个题材里此刻涨停（含一字）的只数。
 * 怎么画（当天下午用户两轮改定：空间都给有板块效应的前几名题材，其余只在末尾写一句「其他 N」；不写总数——表最多 200 行，总数总是 200 没意义。
 *   名字用题材短名模块 timeline_concept_short.js（与分布条共用），末尾「其他」两个字复用分布条 timeline_speed_breadth.js 导出的 OTHER）：
 *   - 色条只画标了名的题材：每只股一样宽，格宽严格按只数比例（只用 flex 权重，不为写字撑宽任何一格）；
 *     一只股的宽度 = 能用的宽度 ÷ 标了名的总只数，最多 UNIT_MAX 像素（只数少时条相应变短，不铺满）；
 *   - 标哪些：至少 2 只的题材从多到少逐个加，加到再加一个就有格子写不下字为止（加一个会让每格都变窄）；
 *     停下之后，剩下有涨停的题材按涨停只数从多到少（同数按表里名次）再逐个试，加上它所有格子仍写得下就加（用户定：涨停多的优先上条）；
 *   - 每格写什么，从好到差试：「名字 只数」→ 只写名字，字号从 13 逐级缩到 10（FONT_STEPS，窄格子字小一点）；
 *     再写不下就换简称表里的应急简称（消费电子 → 消电，光通信 → 光通），再从 13 号试到 10 号；没有应急简称的不机械截断，写不下就不上条；
 *   - 名字去掉结尾的「概念」、最多 4 个字宽，超宽的按短名规则或简称表缩（华为概念 → 华为，汽车零部件 → 汽车零件），
 *     全名、只数和涨停只数在悬停说明里；不加粗、行高收紧；
 *   - 其余的股（只有 1 只的题材、放不下的题材）不画色块，条的末尾写一句灰字「其他 N」；末尾按三位数留出这句的宽度，色条长短不随它变；
 *   - 颜色按题材在表里的名次：前三同表里概念名次（第一紫、第二橙、第三蓝，TOP_COLORS），第四名起浅橙、浅蓝两色交替（REST_COLORS），
 *     用浅色重复是为了突出前排（用户定：后面的不多也不重要）；不用灰色、绿色和酒红（绿色在全站表示不好，酒红是比紫色还强的颜色）。
 * 点击：格子带 data-cn-name（同表里概念格），点一格由盯盘页的概念左键处理（左栏列出这个概念的成分股），右键是全站概念菜单。
 */
window.IntradayTimelineAbnStrip = (function () {
    'use strict';

    var MIN_COUNT = 2;       // 至少这么多只的题材才上条
    var UNIT_MAX = 20;       // 一只股最多多宽（像素）：只数少时条跟着变短
    var FONT_PX = 13;        // 格子里的正常字号（同分布条）
    // 写不下时逐级缩小（用户定：窄格子字小一点）。ui-contract-exception: 图内密集标记（UI-TYPE-001 例外），全名、只数在悬停说明里
    var FONT_STEPS = [13, 12, 11, 10];
    var COUNT_GAP_EM = 0.3;  // 名字和只数之间的空（样式里 <i> 的 margin-left 同值）
    var GAP = 6;             // 色条和末尾「其他 N」之间的空（样式里 column-gap 同值）
    var OTHER_DIGITS = 3;    // 末尾「其他 N」按几位数留宽（表最多 200 行）
    var DEFAULT_FIELD = 'recent_zt_reason_kpl_no_today';
    var ZT_STATUS = {zt: true, zt_yz: true};   // 此刻涨停（含一字），同后端 ZtDtStatus.zt / zt_yz
    // 题材按名次的颜色（全站色板的色名；ink 是浅底上改用的深色字，不写就是白字），2026-11-30 用户定：
    //   前三个同表里概念名次第一、二、三的颜色（QP_SU.prevConcept：PURPLE_6 / ORANGE_6 / BLUE_5），两边对得上；
    //   第四名起两个浅色交替（后面的题材不多也不重要，用浅色重复把前排衬出来）；
    //   不用灰色、绿色（全站表示不好）、酒红（全站是比紫色还强的颜色）。
    var TOP_COLORS = [{bg: 'PURPLE_6'}, {bg: 'ORANGE_6'}, {bg: 'BLUE_5'}];
    var REST_COLORS = [{bg: 'ORANGE_3', ink: 'HEAT_INK'}, {bg: 'BLUE_2', ink: 'HEAT_ACCENT'}];

    function breadth() { return window.IntradayTimelineSpeedBreadth; }

    function qc(name) { return window.QP && window.QP.c ? window.QP.c(name) : ''; }

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
        });
    }

    /** 一格左右留白合计：正常字号 6（同分布条），缩小后逐级收窄。 */
    function padOf(px) { return px >= 13 ? 6 : (px >= 12 ? 4 : 2); }

    /** 写下「名字 只数」要多宽（含留白）：textWidth(text, px) 量字宽，count 传 null 是只写名字。 */
    function needOf(textWidth) {
        return function (label, count, px) {
            return Math.ceil(textWidth(label, px) + (count == null ? 0 : COUNT_GAP_EM * px + textWidth(String(count), px))) + padOf(px);
        };
    }

    /** 概念格的值 → 概念名；没有概念（空、「-」、无概念股的「-代码」占位）返回空串。同表里数家数的口径（TableUtils.enrichPrevConceptRank）。 */
    function conceptName(value) {
        var name = value && typeof value === 'object' ? value.concept : value;
        name = name == null ? '' : String(name).trim();
        return !name || name.charAt(0) === '-' ? '' : name;
    }

    /** 表里的行（按显示顺序）→ [{name, count, zt}]：只数多的在前，同数按在表里先出现的在前；zt 是其中此刻涨停的只数。 */
    function groupRows(rows, field) {
        var map = {};
        var list = [];
        (rows || []).forEach(function (row, i) {
            var name = conceptName(row && row[field]);
            if (!name) return;
            var g = map[name];
            if (!g) { g = map[name] = {name: name, count: 0, zt: 0, first: i}; list.push(g); }
            g.count += 1;
            if (ZT_STATUS[row.zt_dt_status]) g.zt += 1;
        });
        return list.sort(function (a, b) { return b.count - a.count || a.first - b.first; })
            .map(function (g) { return {name: g.name, count: g.count, zt: g.zt}; });
    }

    /** 题材名 → 色板项：按 groups 里的名次，前三取 TOP_COLORS、其后 REST_COLORS 交替（传全部题材，没上条的不挪别人的颜色）。 */
    function colorsOf(groups) {
        var colors = {};
        (groups || []).forEach(function (g, i) {
            colors[g.name] = i < TOP_COLORS.length ? TOP_COLORS[i] : REST_COLORS[(i - TOP_COLORS.length) % REST_COLORS.length];
        });
        return colors;
    }

    /** 有涨停的题材按涨停只数从多到少排（同数保持 groups 里的名次）。 */
    function byZt(groups) {
        return (groups || []).map(function (g, i) { return {g: g, i: i}; })
            .filter(function (x) { return (x.g.zt || 0) > 0; })
            .sort(function (a, b) { return b.g.zt - a.g.zt || a.i - b.i; })
            .map(function (x) { return x.g; });
    }

    /** w 宽的格子写什么：{label, px, show: 'full' | 'name'}；怎么都写不下返回 null。 */
    function fitCell(w, name, count, need) {
        var labels = window.IntradayTimelineConceptShort.labels(name);
        for (var i = 0; i < labels.length; i++) {
            for (var j = 0; j < FONT_STEPS.length; j++) {
                var px = FONT_STEPS[j];
                if (i === 0 && w >= need(labels[i], count, px)) return {label: labels[i], px: px, show: 'full'};
                if (w >= need(labels[i], null, px)) return {label: labels[i], px: px, show: 'name'};
            }
        }
        return null;
    }

    /** 这几个题材一起上条：{unit, cells}；有一格写不下返回 null。chosen 按名次排。 */
    function tryCells(chosen, width, need) {
        var sum = chosen.reduce(function (acc, g) { return acc + g.count; }, 0);
        var unit = Math.min(UNIT_MAX, width / sum);
        var cells = [];
        for (var i = 0; i < chosen.length; i++) {
            var g = chosen[i];
            var fit = fitCell(unit * g.count, g.name, g.count, need);
            if (!fit) return null;
            cells.push({name: g.name, label: fit.label, px: fit.px, show: fit.show, count: g.count, zt: g.zt || 0});
        }
        return {unit: unit, cells: cells};
    }

    /**
     * 上条的题材与每格写什么：{unit, named, cells: [{name, label, px, show, count, zt}], other}。
     * groups 是 groupRows 的结果（按名次），total 是表里一共多少只（含没有概念的），width 是色条能用的宽度（像素），
     * need(label, count, px) 返回在 px 字号下写下「名字 只数」要多宽（含留白）。
     * 色条总长 = unit × named；other = total − named，只在末尾写字，不占色条。
     */
    function layout(groups, total, width, need) {
        var res = {unit: 0, named: 0, cells: [], other: total > 0 ? total : 0};
        if (!(width > 0)) return res;
        var rank = {};
        (groups || []).forEach(function (g, i) { rank[g.name] = i; });
        var byRank = function (a, b) { return rank[a.name] - rank[b.name]; };
        var pool = (groups || []).filter(function (g) { return g.count >= MIN_COUNT; });
        var chosen = [];
        var best = null;
        var i = 0;
        for (; i < pool.length; i++) {
            var trial = tryCells(chosen.concat([pool[i]]), width, need);
            if (!trial) break;
            chosen.push(pool[i]);
            best = trial;
        }
        byZt(pool.slice(i)).forEach(function (g) {
            var set = chosen.concat([g]).sort(byRank);
            var trial = tryCells(set, width, need);
            if (!trial) return;
            chosen = set;
            best = trial;
        });
        if (!best) return res;
        res.unit = best.unit;
        res.cells = best.cells;
        res.named = chosen.reduce(function (acc, g) { return acc + g.count; }, 0);
        res.other = Math.max(0, (total || 0) - res.named);
        return res;
    }

    class Strip {
        /** opts.field()：表格此刻归类用的那一列（默认昨概念）。 */
        constructor(opts) {
            this.opts = opts || {};
            this.el = window.document.createElement('div');
            this.el.className = 'itl-abn-strip';
            this.rows = null;
            this.tableWrap = null;
            this.html = null;
            this.widths = {};
            this.paintedWidth = null;
            if (window.ResizeObserver) {
                this.observer = new window.ResizeObserver(() => {
                    if (Math.abs(this._width() - (this.paintedWidth || 0)) > 1) this.paint();
                });
            }
        }

        /** 放进视图：工具栏下面、表格区上面；已经在那儿就不动。 */
        mount(viewRoot) {
            var wrap = viewRoot && viewRoot.querySelector ? viewRoot.querySelector(':scope > .filter-table-view__table') : null;
            if (!wrap) return;
            if (this.el.nextElementSibling !== wrap || this.el.parentNode !== viewRoot) viewRoot.insertBefore(this.el, wrap);
            if (this.observer && this.tableWrap !== wrap) {
                if (this.tableWrap) this.observer.unobserve(this.tableWrap);
                this.observer.observe(wrap);
            }
            this.tableWrap = wrap;
        }

        /** 宿主每次画完表调：rows 是表里显示的行（按显示顺序）。 */
        update(rows, tableWrap) {
            this.rows = rows || [];
            if (tableWrap) this.tableWrap = tableWrap;
            this.paint();
        }

        /** 这一天没有数据、取数失败：这一行留空（高度不变）。 */
        clear() {
            this.rows = null;
            this.paint();
        }

        destroy() {
            if (this.observer) this.observer.disconnect();
            this.el.remove();
        }

        /** 能用的宽度：表格实际宽度，表格比表格区宽（横向滚动）时按看得见的宽度。 */
        _width() {
            var wrap = this.tableWrap;
            var table = wrap && wrap.querySelector ? wrap.querySelector('table') : null;
            var w = table ? table.offsetWidth : 0;
            var visible = wrap ? wrap.clientWidth : 0;
            return visible > 0 ? Math.min(w, visible) : w;
        }

        /** 一段文字在 px 字号下有多宽（像素）；没有画布时按中文一个字号宽、其余 0.6 个字号估（同分布条）。 */
        _textWidth(text, px) {
            px = px || FONT_PX;
            var id = px + '|' + text;
            if (this.widths[id] != null) return this.widths[id];
            if (this._ctx === undefined) {
                this._ctx = null;
                try {
                    var canvas = window.document.createElement('canvas');
                    this._ctx = canvas.getContext && canvas.getContext('2d');
                    this._family = (window.getComputedStyle(this.el).fontFamily) || 'sans-serif';
                } catch (e) { this._ctx = null; }   // 没有画布：走估算
            }
            var width = 0;
            if (this._ctx) {
                this._ctx.font = px + 'px ' + this._family;
                width = this._ctx.measureText(text).width;
            }
            if (!width) {
                for (var i = 0; i < text.length; i++) width += text.charCodeAt(i) > 255 ? px : px * 0.6;
            }
            this.widths[id] = width;
            return width;
        }

        /** 末尾「其他 N」留多宽：按 OTHER_DIGITS 位数留（N 变了色条长短不跟着变）。 */
        _otherSlot() {
            return Math.ceil(this._textWidth(breadth().OTHER) + COUNT_GAP_EM * FONT_PX + OTHER_DIGITS * this._textWidth('0'));
        }

        _segsHtml(res, colors) {
            return res.cells.map(function (g) {
                var entry = colors[g.name] || {};
                var tip = g.name + '：' + g.count + ' 只' + (g.zt > 0 ? '，涨停 ' + g.zt + ' 只' : '');
                return '<span class="itl-breadth__seg itl-abn-strip__seg" data-cn-name="' + esc(g.name) + '" style="flex:' + g.count
                    + ' 1 0;background:' + qc(entry.bg) + (entry.ink ? ';color:' + qc(entry.ink) : '')
                    + (g.px !== FONT_PX ? ';font-size:' + g.px + 'px' : '') + '" title="' + esc(tip) + '">' + esc(g.label)
                    + (g.show === 'full' ? '<i>' + g.count + '</i>' : '') + '</span>';
            });
        }

        paint() {
            var width = this._width();
            this.paintedWidth = width;
            var html = '';
            if (this.rows) {
                var field = (this.opts.field && this.opts.field()) || DEFAULT_FIELD;
                var need = needOf((text, px) => this._textWidth(text, px));
                var groups = groupRows(this.rows, field);
                var res = layout(groups, this.rows.length, Math.max(0, width - this._otherSlot() - GAP), need);
                var colors = colorsOf(groups);
                if (res.cells.length) {
                    html += '<span class="itl-abn-strip__segs" style="width:' + (res.unit * res.named).toFixed(2) + 'px">'
                        + this._segsHtml(res, colors).join('') + '</span>';
                }
                if (res.other > 0) {
                    html += '<span class="itl-abn-strip__other" title="' + esc('其余 ' + res.other + ' 只：只有 1 只的题材和条上放不下的题材') + '">'
                        + breadth().OTHER + '<i>' + res.other + '</i></span>';
                }
            }
            if (html === this.html) return;   // 没变不动节点，悬停说明不闪
            this.html = html;
            this.el.innerHTML = html;
        }
    }

    return {Strip: Strip, groupRows: groupRows, layout: layout, fitCell: fitCell, needOf: needOf,
            conceptName: conceptName, byZt: byZt, colorsOf: colorsOf, TOP_COLORS: TOP_COLORS, REST_COLORS: REST_COLORS,
            UNIT_MAX: UNIT_MAX, MIN_COUNT: MIN_COUNT, FONT_STEPS: FONT_STEPS};
})();
