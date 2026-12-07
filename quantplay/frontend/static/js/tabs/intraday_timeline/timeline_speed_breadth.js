/**
 * 盘中盯盘 · 右栏的「涨跌分布条」（2026-11-19 用户定）。
 * 看涨速时看不到跌速、看跌速时看不到涨速，页面又放不下两张表，所以加两行：上一行涨、下一行跌，
 * 一眼看出此刻涨的多还是跌的多、两边的主体各是哪些方向，需要时点一下切过去。
 * 位置（当天下午用户定）：不放在涨速跌速榜里，放在事件流和下面那排小 Tab 之间，是右栏的一个独立区块——停在别的小 Tab 时也看得到；
 *   所以它自己取数、自己轮询，时钟由宿主给（follow / seek，同涨速跌速榜），窗口（1 / 5 分钟）跟涨速跌速榜表头选的走。
 * （第一版是一行、中轴左涨右跌，小方向撑宽到写得下名字；当天午间用户改成两行，并定下「宽度必须严格按只数比例」：
 *   第一版里 PCB概念 16 只画得比通信 22 只还宽，不符合直觉，要杜绝。）
 *
 * 数什么：区间涨跌过线的**全部**股（去 ST），不是榜上那前 N 名——榜每个方向最多 50 只，行情一急两边都是 50，
 *   看不出谁多。代码取自 /api/intraday_timeline/speed_breadth。
 *   当天实时和涨速跌速榜看**同一个节点**（2026-11-23 改：原来只读闭合分钟，榜上一片拉升、条要等这一分钟收完再过几秒才变，
 *   用户看到条比榜晚十几秒到一分钟）：服务端每个方向按榜的规则在「正在走的这一分钟」和「最近闭合分钟」里挑一个（sides 里写着用了哪个）。
 *   实时每 REFRESH_MS 问一次（同涨速跌速榜），带上手里那份的版本（have），没变服务端只回「没变」。
 *   回看 / 演练带 as_of（不晚于它的最近闭合分钟），历史日取那天最后一个节点，都不轮询。
 * 怎么归组：每只股查「拉升概念 / 打压概念」（timeline_pull.js 的 labelAt，和表里那一列同一份表、同一个时点），查不到的算「其他」。
 * 怎么画（都是用户原话定的，改之前先看 pick 上的说明）：
 *   - 每行最左是合计数，只写字不上色块（涨红字、跌绿字）：行首写「涨速」「跌速」（用户定：让人知道是涨速榜、跌速榜的统计），
 *     这两个字加粗、靠左上下对齐，数字靠右对齐，
 *     两行占同样宽，色条从同一条竖线起；
 *   - **宽度严格按只数比例**：两行共用一把尺（一只股在两行里一样宽），行内每格的宽度 = 只数 ÷ 这一行的合计，不为了写字撑宽任何一格；
 *     尺子：满格代表「多的一边的只数」，但不少于 FULL_MIN 只——只数少的时候条跟着短，不再把二三十只也画满整行（用户定：
 *     总共不到一百只时压窄）；FULL_MIN 取 60 是让最小的一组（3 只）在默认宽度下还写得下两个字的名字；
 *   - 每行最多标前 5 个方向，只数越多越靠左；不到 3 只的并进「其他」，「其他」在最右；
 *   - 名字最多 4 个字宽、去掉结尾的「概念」（机器人概念 → 机器人，PCB概念 → PCB），超宽的按题材短名规则缩（timeline_concept_short.js，
 *     汽车零部件 → 汽车零件，VR/AR/MR → VR），全名在悬停说明里；
 *   - 格子里写不下「名字 只数」就只写名字，名字也写不下的并进「其他」（比如 800 只里 700 只是芯片，别的方向就不标了）；
 *   - 字不加粗、行高收紧（用户要紧凑）；
 *   - 颜色按名次（assignColors）：先看涨跌哪边只数多，多的那一行按名次上色——涨多时同表格里概念名次的颜色（第一紫、第二橙、第三蓝，
 *     第四灰紫、第五淡蓝），跌多时第一用冷色（绿、青、靛蓝……紫色看多了像好事，跌的主体不用它）；另一行里同名的方向跟着用同一个色，
 *     只有它自己有的方向从它那套颜色里接着取；「其他」中灰底白字；
 *   - 两行的总宽度是固定的（用户定：不跟下面的表格变）：默认 WIDTH.def，右边一个齿轮调（减、手动输入、加、还原，同事件流高度那个面板），存本机。
 * 点击：点上一行切涨速、点下一行切跌速（opts.onPick，宿主切到「涨速跌速榜」小 Tab 并换方向）；不切题材。
 */
window.IntradayTimelineSpeedBreadth = (function () {
    'use strict';

    var API_URL = '/api/intraday_timeline/speed_breadth';
    var TOP = 5;             // 每行最多标几个方向
    var MIN_COUNT = 3;       // 不到这么多只的并进「其他」
    var TOTAL_GAP = 6;       // 合计数和色条之间的空
    var SEG_PAD = 6;         // 一格左右留白合计
    var FONT_PX = 13;
    var TOTAL_PX = 15;       // 行首合计数的字号
    var LABEL_PX = 14;       // 行首「涨速」「跌速」两个字的字号（加粗）
    var OTHER = '其他';
    var CACHE_MAX = 30;
    var REFRESH_MS = 5000;         // 实时多久问一次（同涨速跌速榜；写侧五六秒重发一次正在走的这一分钟，问到「没变」很便宜）
    var FULL_MIN = 60;             // 满格至少代表多少只：多的一边不到这么多时，条按比例变短
    // 两行的总宽度（含行首合计数）：固定值，齿轮调，存本机。原先跟涨速跌速榜表格的宽度走、存 itl-breadth-width，用户改成固定后换了键
    var WIDTH = {key: 'itl-breadth-w', def: 1000, min: 400, max: 2400, step: 40};

    function clampW(v) {
        var n = Math.round(Number(v));
        return isFinite(n) && n > 0 ? Math.min(WIDTH.max, Math.max(WIDTH.min, n)) : WIDTH.def;
    }

    function readW() {
        try {
            var v = window.localStorage.getItem(WIDTH.key);
            return v == null ? WIDTH.def : clampW(v);
        } catch (e) { return WIDTH.def; }   // 读不了按默认
    }
    // 方向的颜色（全站色板的色名；ink 是浅底上改用的深色字，不写就是白字）。两套互不重复，两行最多各 5 个方向也够分：
    //   涨多时多的一行用 up：前三个就是表格里概念名次第一、二、三的颜色（QP_SU.prevConcept：PURPLE_6 / ORANGE_6 / BLUE_5），第四灰紫、第五淡蓝；
    //   跌多时多的一行用 down：冷色打头。
    // 第五个放浅色（用户定）：它紧挨着灰色的「其他」，原先第五是灰紫、和「其他」太像，换成浅色隔开；两套同一个排法。
    var PALETTES = {
        up: [{bg: 'PURPLE_6'}, {bg: 'ORANGE_6'}, {bg: 'BLUE_5'}, {bg: 'GREY_PURPLE_6'}, {bg: 'BLUE_2', ink: 'HEAT_ACCENT'}],
        down: [{bg: 'GREEN_7'}, {bg: 'CYAN_HEAVY'}, {bg: 'BLUE_PURPLE_DEFAULT'}, {bg: 'GREY_PURPLE_9'}, {bg: 'GREEN_2', ink: 'CATALYST_BEAR_INK'}],
    };
    var OTHER_BG = 'GREY_7';   // 「其他」：中灰底白字（用户定：要比浅灰明显，但 GREY_9 又太深）
    var Pull = function () { return window.IntradayTimelinePull; };

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
        });
    }

    function qc(name) { return window.QP && window.QP.c ? window.QP.c(name) : ''; }

    /** 一批代码按 labelOf(code) 归组：{total, groups: [{name, count}]（只数多的在前，同数按名字），unlabeled}。 */
    function groupsOf(codes, labelOf) {
        var counts = {};
        var unlabeled = 0;
        (codes || []).forEach(function (code) {
            var name = labelOf(code);
            if (!name) { unlabeled += 1; return; }
            counts[name] = (counts[name] || 0) + 1;
        });
        var groups = Object.keys(counts).map(function (name) { return {name: name, count: counts[name]}; })
            .sort(function (a, b) { return b.count - a.count || (a.name < b.name ? -1 : 1); });
        return {total: (codes || []).length, groups: groups, unlabeled: unlabeled};
    }

    /**
     * 两行色条各画多长（占满格的比例）：满格代表 max(多的一边, FULL_MIN) 只，两行都严格按只数比例；没有的一行是 0。
     * 多的一边够 FULL_MIN 只时它画满；不够时两行都短，一眼看得出此刻涨跌的股本来就不多。
     */
    function rowShares(up, down) {
        var max = Math.max(up || 0, down || 0, FULL_MIN);
        var share = function (n) { return n > 0 ? n / max : 0; };
        return {up: share(up || 0), down: share(down || 0)};
    }

    /** 格子里写的名字：题材短名的正常写法（timeline_concept_short.js：去掉结尾的「概念」，超过 4 个字宽的按规则或简称表缩）。 */
    function shortName(name) { return window.IntradayTimelineConceptShort.short(name); }

    /**
     * 一行标哪些方向、每格写什么：{named: [{name, label, count, show}], other, otherShow}。width 是这一行色条的长度（像素），
     * need(label, count) 返回写下「名字 只数」要多宽（含留白），count 传 null 是只写名字。
     * 每格的宽度严格是 width × 只数 ÷ total，这里只决定格子里写什么，不改宽度：
     *   1. 候选：只数前 TOP 个、每个不少于 MIN_COUNT 只；
     *   2. show = 'full' 写「名字 只数」；写不下就 'name' 只写名字；名字也写不下就停——它和后面更小的一起并进「其他」
     *      （不跳过它去标更小的，免得小的有名字、大的没有）；
     *   3. 「其他」同样按宽度：'full'、'name'（只写「其他」）或 'none'（不写字）。
     */
    function pick(groups, total, width, need) {
        var named = [];
        var fit = function (label, count) {
            var w = total ? width * count / total : 0;
            return w >= need(label, count) ? 'full' : (w >= need(label, null) ? 'name' : 'none');
        };
        (groups || []).slice(0, TOP).some(function (g) {
            if (g.count < MIN_COUNT) return true;
            var label = shortName(g.name);
            var show = fit(label, g.count);
            if (show === 'none') return true;
            named.push({name: g.name, label: label, count: g.count, show: show});
            return false;
        });
        var other = (total || 0) - named.reduce(function (acc, g) { return acc + g.count; }, 0);
        return {named: named, other: other, otherShow: other > 0 ? fit(OTHER, other) : 'none'};
    }

    /**
     * 给两行要画的方向定颜色：返回 名字 → 色板项（{bg, ink}）。upNamed / downNamed 是两行各自要标的方向（只数多的在前）。
     * 只数多的那一行（一样多算涨）按名次取它那套颜色；另一行里同名的方向用同一个色，它独有的方向从它自己那套里按名次取还没用过的。
     */
    function assignColors(upNamed, downNamed, upTotal, downTotal) {
        var colors = {};
        var used = {};
        var take = function (named, palette, spare) {
            var pool = palette.concat(spare);
            (named || []).forEach(function (g) {
                if (colors[g.name]) return;
                var entry = pool.filter(function (e) { return !used[e.bg]; })[0] || palette[palette.length - 1];
                used[entry.bg] = true;
                colors[g.name] = entry;
            });
        };
        var downFirst = (downTotal || 0) > (upTotal || 0);
        if (downFirst) { take(downNamed, PALETTES.down, PALETTES.up); take(upNamed, PALETTES.up, PALETTES.down); }
        else { take(upNamed, PALETTES.up, PALETTES.down); take(downNamed, PALETTES.down, PALETTES.up); }
        return colors;
    }

    class Breadth {
        /** opts.onPick(direction)：用户点了某一行（'up' / 'down'），宿主切到涨速跌速榜并换方向。 */
        constructor(host, opts) {
            this.host = host;
            this.opts = opts || {};
            this.tradeDate = null;
            this.mode = 'realtime';     // realtime / replay
            this.asOf = null;           // 回看、演练的时点
            this.live = false;          // 当天且不在演练：轮询
            this.active = false;        // 所在的大 Tab 在前台
            this.windowMinutes = 5;
            this.direction = null;      // 涨速跌速榜此刻显示的方向；右栏停在别的小 Tab 时为 null
            this.data = null;           // 接口回来的这一分钟
            this.dataIdentity = null;
            this.seq = 0;
            this.loading = false;
            this.cache = new Map();     // 不轮询的口径（回看某一分钟、历史日）：身份 → 数据
            this.html = null;
            this.widths = {};
            this.host.innerHTML = '<div class="itl-breadth"></div>'
                + '<button type="button" class="qp-dropdown-toggle qp-dropdown-toggle--icon itl-breadth__gear" data-itl-breadth-gear'
                + ' aria-expanded="false" aria-haspopup="dialog" title="设置涨跌分布条宽度" aria-label="设置涨跌分布条宽度">⚙</button>';
            this.el = this.host.firstChild;
            this.width = readW();
            this.gear = this.host.querySelector('[data-itl-breadth-gear]');
            this.pop = this._buildPop();
            this.win = this.pop.querySelector('[data-itl-breadth-wval]');
            this._applyWidth();
            // 上次成功取数 + 对齐定时器（S3 规则 2，同涨速跌速榜）：身份 = 交易日、窗口、时钟
            this.fresh = window.QPPanelFreshness.create({periodMs: REFRESH_MS, marketHours: 'cn', identity: () => this._identity()});
            this.host.addEventListener('click', (event) => {
                var t = event.target;
                if (t.closest('[data-itl-breadth-gear]')) { this.togglePop(this.pop.hidden); return; }
                var step = t.closest('[data-itl-breadth-w]');
                if (step) {
                    var n = Number(step.getAttribute('data-itl-breadth-w'));
                    this.setWidth(n === 0 ? WIDTH.def : this.width + n * WIDTH.step);
                    return;
                }
                var row = t.closest('[data-itl-breadth-dir]');
                if (row && this.opts.onPick) this.opts.onPick(row.getAttribute('data-itl-breadth-dir'));
            });
            this.win.addEventListener('change', () => {
                var v = Math.round(Number(this.win.value));
                if (String(this.win.value).trim() === '' || !isFinite(v) || v <= 0) { this._applyWidth(); return; }   // 清空或乱填：保持原值
                this.setWidth(v);
            });
            this.win.addEventListener('keydown', (event) => { if (event.key === 'Enter') this.win.blur(); });
            // 点面板外面收起
            this._onDown = (event) => {
                if (this.pop.hidden || this.pop.contains(event.target) || this.gear.contains(event.target)) return;
                this.togglePop(false);
            };
            window.document.addEventListener('mousedown', this._onDown, true);
            this._onPull = () => { if (this.host.isConnected) this.paint(); };
            if (Pull()) window.document.addEventListener(Pull().EVENT, this._onPull);
            // 自己变宽变窄时重算哪些名字放得下
            if (window.ResizeObserver) {
                this.observer = new window.ResizeObserver(() => {
                    if (Math.abs(this.el.clientWidth - (this.paintedWidth || 0)) > 1) this.paint();
                });
                this.observer.observe(this.el);
            }
            this.paint();
        }

        destroy() {
            this.seq += 1;
            this.active = false;
            this.fresh.disarm();
            if (Pull()) window.document.removeEventListener(Pull().EVENT, this._onPull);
            if (this.observer) this.observer.disconnect();
            window.document.removeEventListener('mousedown', this._onDown, true);
            if (window.QPEscStack && window.QPEscStack.remove) window.QPEscStack.remove(this.pop);
        }

        /** 宽度面板：同事件流高度的齿轮面板（标签、−、数字、+、还原一行）。 */
        _buildPop() {
            var AL = window.IntradayTimelineAbnLite;
            if (AL && AL.GEAR_SVG) this.gear.innerHTML = AL.GEAR_SVG;
            var pop = window.document.createElement('div');
            pop.className = 'itl-abn__pop itl-breadth__pop';
            pop.hidden = true;
            pop.setAttribute('role', 'group');
            pop.setAttribute('aria-label', '涨跌分布条宽度');
            pop.innerHTML = '<span class="itl-size__label">条的宽度</span>'
                + '<button type="button" class="itl-size__btn" data-itl-breadth-w="-1" aria-label="变窄 ' + WIDTH.step + 'px">−</button>'
                + '<input type="number" class="itl-abn__hin" data-itl-breadth-wval min="' + WIDTH.min + '" max="' + WIDTH.max + '" step="' + WIDTH.step + '"'
                + ' aria-label="涨跌分布条宽度（像素），回车生效" title="填像素宽度，回车或点别处生效">'
                + '<button type="button" class="itl-size__btn" data-itl-breadth-w="1" aria-label="加宽 ' + WIDTH.step + 'px">+</button>'
                + '<button type="button" class="itl-size__btn itl-size__reset" data-itl-breadth-w="0" title="回到默认 ' + WIDTH.def + 'px">还原</button>';
            this.host.appendChild(pop);
            return pop;
        }

        togglePop(open) {
            this.pop.hidden = !open;
            this.gear.setAttribute('aria-expanded', open ? 'true' : 'false');
            this.gear.classList.toggle('is-open', !!open);
            var stack = window.QPEscStack;
            if (open) {
                this._applyWidth();
                if (stack && stack.push) stack.push(this.pop, () => this.togglePop(false));
            } else if (stack && stack.remove) {
                stack.remove(this.pop);
            }
        }

        /** 两行的总宽度（像素）：夹在 WIDTH.min～max，存本机；右栏比它窄时按右栏的宽度画（样式里 max-width）。 */
        setWidth(width) {
            this.width = clampW(width);
            try { window.localStorage.setItem(WIDTH.key, String(this.width)); } catch (e) { /* 存不了只影响下次打开 */ }
            this._applyWidth();
        }

        _applyWidth() {
            this.el.style.width = this.width + 'px';
            if (this.win && window.document.activeElement !== this.win) this.win.value = String(this.width);
            if (!window.ResizeObserver) this.paint();   // 有观察器时由条自己的宽度变化触发重画
        }

        /** 跟随某个交易日：live = 当天且不在演练（实时轮询），否则取那天最后一个闭合分钟。 */
        follow(tradeDate, live) {
            var changed = tradeDate !== this.tradeDate || this.mode !== 'realtime' || !!live !== this.live;
            this.tradeDate = tradeDate;
            this.mode = 'realtime';
            this.asOf = null;
            this.live = !!live;
            if (changed || !this.data) this._load();
            this._syncTimer();
        }

        /** 回看、演练：取不晚于 asOf 的最近闭合分钟。 */
        seek(tradeDate, asOf) {
            var same = tradeDate === this.tradeDate && this.mode === 'replay' && asOf === this.asOf;
            this.tradeDate = tradeDate;
            this.mode = 'replay';
            this.asOf = asOf;
            this.live = false;
            this._syncTimer();
            if (!same || !this.data) this._load();
        }

        /** 窗口（1 / 5 分钟）跟涨速跌速榜表头选的走。 */
        setWindow(minutes) {
            var m = Number(minutes) === 1 ? 1 : 5;
            if (m === this.windowMinutes) return;
            this.windowMinutes = m;
            this._load();
        }

        /** 所在的大 Tab 切走时 active 为假：不轮询也不取数；回来时藏着期间换过口径的补取，跟实时的按门槛判断。 */
        setActive(active) {
            this.active = !!active;
            if (this.active && this._stale) this._load();
            this._syncTimer();
        }

        /** 涨速跌速榜此刻显示的方向（只影响哪一行的合计数带下划线）；右栏停在别的小 Tab 时传 null，两行都不带。 */
        setDirection(direction) {
            var dir = direction === 'down' ? 'down' : (direction === 'up' ? 'up' : null);
            if (dir === this.direction) return;
            this.direction = dir;
            this.paint();
        }

        _identity() {
            return [this.tradeDate, this.windowMinutes, this.mode, this.asOf || ''].join('|');
        }

        /** 实时且看得见时轮询（qp_panel_freshness.js：后台标签页跳过，休市拉长）。 */
        _syncTimer() {
            if (!this.active || !this.live || this.mode !== 'realtime') { this.fresh.disarm(); return; }
            this.fresh.arm(() => { if (!this.loading) this._load(); });
        }

        _load() {
            if (!this.tradeDate) return;
            if (!this.active) { this._stale = true; return; }
            this._stale = false;
            var identity = this._identity();
            var polling = this.live && this.mode === 'realtime';
            if (!polling && this.cache.has(identity)) { this._take(identity, this.cache.get(identity)); return; }
            // 手里那份是不是同一个口径的：是就带上它的版本，没变服务端只回「没变」
            var same = !!this.data && this.dataIdentity === identity;
            var params = new URLSearchParams({trade_date: this.tradeDate, window_minutes: String(this.windowMinutes)});
            if (this.mode === 'replay' && this.asOf) params.set('as_of', this.asOf);
            if (same && this.data.version) params.set('have', this.data.version);
            var seq = ++this.seq;
            var token = this.fresh.begin();
            this.loading = true;
            Promise.resolve(window.QP.fetchJson(API_URL + '?' + params.toString(), {silent403: true})).then((data) => {
                if (seq !== this.seq) return;
                this.loading = false;
                this.fresh.done(token, !!data);
                if (!data || data.unchanged) return;
                if (!data.available) {   // 还没有闭合分钟（开盘前）：同一口径留着手里的，换了口径清空
                    if (!same) this._take(identity, null);
                    return;
                }
                if (!polling) {
                    this.cache.set(identity, data);
                    if (this.cache.size > CACHE_MAX) this.cache.delete(this.cache.keys().next().value);
                }
                this._take(identity, data);
            }).catch(() => {
                if (seq !== this.seq) return;
                this.loading = false;
                this.fresh.done(token, false);
            });
        }

        _take(identity, data) {
            this.data = data;
            this.dataIdentity = identity;
            this.paint();
        }

        /** 一段文字按条里的字体有多宽（像素）；没有画布时按中文一个字号宽、其余 0.6 个字号估。 */
        _textWidth(text, px) {
            var id = px + '|' + text;
            if (this.widths[id] != null) return this.widths[id];
            var width = null;
            if (this._ctx === undefined) {
                this._ctx = null;
                try {
                    var canvas = window.document.createElement('canvas');
                    this._ctx = canvas.getContext && canvas.getContext('2d');
                    this._family = (window.getComputedStyle(this.el).fontFamily) || 'sans-serif';
                } catch (e) { this._ctx = null; }
            }
            if (this._ctx) {
                this._ctx.font = px + 'px ' + this._family;
                width = this._ctx.measureText(text).width;
            }
            if (!width) {
                width = 0;
                for (var i = 0; i < text.length; i++) width += text.charCodeAt(i) > 255 ? px : px * 0.6;
            }
            this.widths[id] = width;
            return width;
        }

        _side(direction, codes, width) {
            var P = Pull();
            // 查拉升概念的时点（同涨速跌速榜）：实时不截断，回看、演练、历史日截到这一分钟
            var data = this.data;
            var at = data ? {tradeDate: data.trade_date, minute: this.mode === 'replay' || !this.live ? data.minute_point : ''} : null;
            var grouped = groupsOf(codes, function (code) {
                var label = P && at ? P.labelAt(code, at, direction) : null;
                return label ? label.name : '';
            });
            var need = (label, count) => Math.ceil(this._textWidth(label, FONT_PX)
                + (count == null ? 0 : 4 + this._textWidth(String(count), FONT_PX))) + SEG_PAD;
            var picked = pick(grouped.groups, grouped.total, width, need);
            return {total: grouped.total, named: picked.named, other: picked.other, otherShow: picked.otherShow};
        }

        /** 一行的格子：宽度只由 flex 的只数权重定（严格按比例），不设最小宽度。colors 是 assignColors 的结果。 */
        _segHtml(side, word, colors) {
            var segs = side.named.map(function (g) {
                var pct = side.total ? Math.round(g.count / side.total * 100) : 0;
                var entry = colors[g.name] || {bg: OTHER_BG};
                return '<span class="itl-breadth__seg" style="flex:' + g.count + ' 1 0;background:' + qc(entry.bg)
                    + (entry.ink ? ';color:' + qc(entry.ink) : '') + '" title="' + esc(g.name + '：' + g.count + ' 只，占' + word + '的 ' + pct + '%')
                    + '">' + esc(g.label) + (g.show === 'full' ? '<i>' + g.count + '</i>' : '') + '</span>';
            });
            if (side.other > 0) {
                segs.push('<span class="itl-breadth__seg itl-breadth__seg--other" style="flex:' + side.other + ' 1 0;background:' + qc(OTHER_BG) + '" title="'
                    + esc('其余 ' + side.other + ' 只：不到 ' + MIN_COUNT + ' 只的方向、排在前 ' + TOP + ' 以外或写不下名字的方向，和没有归到方向的股')
                    + '">' + (side.otherShow === 'none' ? '' : OTHER + (side.otherShow === 'full' ? '<i>' + side.other + '</i>' : '')) + '</span>');
            }
            return segs;
        }

        _rowHtml(direction, word, text, side, share, colors, tip) {
            var color = qc(direction === 'down' ? 'GREEN_HEAVY' : 'RED_HEAVY');
            return '<div class="itl-breadth__row itl-breadth__row--' + direction + (this.direction === direction ? ' is-on' : '') + '"'
                + ' data-itl-breadth-dir="' + direction + '" title="' + esc(tip) + '">'
                + '<span class="itl-breadth__total" style="color:' + color + '"><b>' + word + '速</b><i>' + esc(text) + '</i></span>'
                + '<span class="itl-breadth__track"><span class="itl-breadth__segs" style="width:' + (share * 100).toFixed(2) + '%">'
                + this._segHtml(side, word, colors).join('') + '</span></span></div>';
        }

        paint() {
            var data = this.data;
            var up = data ? data.up || [] : [];
            var downOk = !data || data.down_available !== false;
            var down = data && downOk ? data.down || [] : [];
            var upText = data ? String(up.length) : '–';
            var downText = !data ? '–' : (downOk ? String(down.length) : '未生成');
            var totalWidth = (label, text) => Math.ceil(this._textWidth(label, LABEL_PX) + 4 + this._textWidth(text, TOTAL_PX)) + 4;
            // 两行的合计数占同样宽，色条从同一条竖线起
            var totalW = Math.max(totalWidth('涨速', upText), totalWidth('跌速', downText));
            var shares = rowShares(up.length, down.length);
            var width = this.el.clientWidth;
            this.paintedWidth = width;
            var track = Math.max(0, width - totalW - TOTAL_GAP);
            var upSide = this._side('up', up, track * shares.up);
            var downSide = this._side('down', down, track * shares.down);
            var colors = assignColors(upSide.named, downSide.named, up.length, down.length);
            var win = (data && data.window_minutes) || this.windowMinutes;
            var pct = data && data.threshold_pct != null ? data.threshold_pct : 1;
            // 这一行用的节点：正在走的这一分钟写到数据时刻，闭合分钟写「这一分钟收完时」（sides 缺了按 minute_point，同旧接口）
            var when = function (direction) {
                var side = data && data.sides && data.sides[direction];
                if (side && side.live) return '截至 ' + String(side.at || '').slice(0, 8) + '（这一分钟还没收完）';
                var point = String((side && side.point) || (data && data.minute_point) || '').slice(0, 5);
                return point + ' 这一分钟收完时';
            };
            var tip = function (direction, word, n, board) {
                if (!data) return '点击切到' + board;
                return when(direction) + '，' + win + ' 分钟' + word + '超 ' + pct + '% 的共 ' + n + ' 只（全市场、不含 ST，不止榜上这前几十名）。点击切到' + board;
            };
            var html = this._rowHtml('up', '涨', upText, upSide, shares.up, colors, tip('up', '涨', up.length, '涨速榜'))
                + this._rowHtml('down', '跌', downText, downSide, shares.down, colors,
                                downOk ? tip('down', '跌', down.length, '跌速榜') : '这一天没有生成跌幅数据。点击切到跌速榜');
            var columns = totalW + 'px';
            if (html === this.html && columns === this.columns) return;   // 没变不动节点，悬停说明不闪
            this.html = html;
            this.columns = columns;
            this.el.style.setProperty('--itl-breadth-total', columns);
            this.el.innerHTML = html;
        }
    }

    return {Breadth: Breadth, REFRESH_MS: REFRESH_MS, FULL_MIN: FULL_MIN, WIDTH: WIDTH, groupsOf: groupsOf, pick: pick, rowShares: rowShares, shortName: shortName, assignColors: assignColors, PALETTES: PALETTES,
            TOP: TOP, MIN_COUNT: MIN_COUNT, OTHER: OTHER};
})();
