/**
 * 盘中解析 · 量能带下方的「全市场量能」（整体情绪页「量能 & 活跃题材」里那张今日 / 昨日累计量能 + 量能差的图）。
 * 主图在量能带和大类泳道之间让出一块位置，这里把它叠在让出的位置上，分收起、展开两种样子：
 *   - 顶上一行：左边是「▸ / ▾ 全市场量能」按钮，右边写「当前 X亿（±X亿，±X%） · 预计全天 X亿（±X亿，±X%） · 昨日 X亿」
 *     （当前比昨日同一分钟、预计全天比昨日全天；配色见 summaryParts）。收起、展开都是这一行，位置不变（10-15 用户定）。
 *   - 展开：那张图整块摆在这一行下面，左轴名「总量能」和三个图例在图的顶上；这一行右端（WiFi 图标左边）是高度 − / +，
 *     按像素调图的高度（默认 340px，每档 10px，不含顶上这一行）。
 *   - 数据走统一取图接口 /api/chart/AllMarketTurnoverSumAndDiffChart_Web（ChartEndpointClient，带 ETag），和整体情绪页同一份；
 *     收起时也取，因为那一行要用到当前和昨日的成交额。预计全天取量能带同一个数（量能链路按近 20 日分钟分布外推）。
 *   - 宽度等于主图画布，坐标区左右边距与主图一致，横轴裁成主图同一条 241 分钟轴（09:30～11:30、13:01～15:00，
 *     原图 09:20～09:29 的集合竞价几分钟不画），所以每一分钟和上面的分时、量能柱上下对齐；
 *   - 演练截到某一分钟时，今日量能和量能差只画到那一分钟（昨日是开盘前已知的，照常整条），原图挑的标注点不画。
 *   - 当天盘中宿主每 10 秒调一次 refresh()（10-15 用户定：盘中解析全部接实时；主图只在整包有新内容时才重画，不能只靠它带着取），
 *     带 ETag，没变是 304。上次成功取数与对齐定时器用公共的 utils/qp_panel_freshness.js（this.fresh，宿主 arm / disarm）：
 *     切回本大 Tab、浏览器回前台按 S3 规则 2，距上次成功取数不到 10 秒不取、按「上次 + 10 秒」接着取，超过或上次失败立即取。
 * 叠放位置写成内联样式，不依赖样式表（静态文件版本号按 Web 进程算一次，旧样式表可能还在浏览器缓存里，10-14 用户遇到过图掉到泳道下面）。
 * 展开状态与高度记在浏览器本地。
 * 股指盯盘也用这一块（2026-11-02，index_option/io_turnover.js）：叠在 A 股走势图的分时与量能带之间，展开状态由它自己记，
 * 高度用另一个存储键（Pane 的 opts.heightKey），横轴留白跟它的主图（boundaryGap false）。
 * 后端在原图里放了 _turnover_summary（当前、昨日全天、预计全天），整体情绪页那张图图例下面也写同一句（all_market_turnover_sum_and_diff_chart.py）。
 * 依赖：echarts、QP.c、EChartsFactory（把后端下发的 formatter 字符串转成函数）、ChartEndpointClient、TabChartRenderer（WiFi 调试图标与右上角控件区）。
 */
window.IntradayTimelineTurnover = (function () {
    'use strict';

    var DATA_KEY = 'AllMarketTurnoverSumAndDiffChart_Web';
    var STORE_KEY = 'itl-vol-turnover-open';
    var HEIGHT_KEY = 'itl-vol-turnover-height';
    var HEIGHT = {def: 340, step: 10, min: 150, max: 1000};   // 展开时图的高度（像素）
    var GAP = 8;                      // 量能带下沿到这一块的留白
    var STRIP_H = 32;                 // 顶上那一行（按钮 + 那句话）的高度，收起、展开都有
    var TOP_ROW = 16;                 // 图里图例那一行的中线（相对图的上沿）
    var GRID_TOP = 36;                // 图区上沿（相对图的上沿）
    var REFRESH_MS = 10000;           // 同一天两次取数的最短间隔（主图每次重画、宿主的实时定时都会叫到这里；同整体情绪页 10 秒）
    var _heights = {};                // 高度按存储键分开记（A股盯盘一份、股指盯盘一份）

    function hhmm(t) { return String(t || '').slice(0, 5); }
    function has(v) { return v != null && !isNaN(v); }

    function loadOpen() {
        try { return localStorage.getItem(STORE_KEY) === '1'; } catch (e) { return false; }
    }
    function saveOpen(open) {
        try { localStorage.setItem(STORE_KEY, open ? '1' : '0'); } catch (e) { /* 存不了就只在本页生效 */ }
    }

    /** 展开时图的高度；key 是存储键（缺省 A股盯盘那一份）。 */
    function height(key) {
        key = key || HEIGHT_KEY;
        if (_heights[key] == null) {
            try {
                var v = Number(localStorage.getItem(key));
                _heights[key] = v >= HEIGHT.min && v <= HEIGHT.max ? v : HEIGHT.def;
            } catch (e) { _heights[key] = HEIGHT.def; }
        }
        return _heights[key];
    }
    /** 高度调一档（step 为 ±1），返回调完的像素。 */
    function stepHeight(step, key) {
        key = key || HEIGHT_KEY;
        _heights[key] = Math.max(HEIGHT.min, Math.min(HEIGHT.max, height(key) + step * HEIGHT.step));
        try { localStorage.setItem(key, String(_heights[key])); } catch (e) { /* 存不了就只在本页生效 */ }
        return _heights[key];
    }

    /** 主图要让出的高度（含上方留白）：顶上一行，展开时再加图的高度。 */
    function sectionHeight(open, key) { return GAP + STRIP_H + (open ? height(key) : 0); }

    function yi(v) { return Math.round(v / 1e8) + '亿'; }

    /** 「（±X亿，±X%）」：value 比 base 多多少亿、多百分之几，连同色调（多红、少绿）。 */
    function diffPart(value, base) {
        var d = value - base;
        var sign = function (x) { return x > 0 ? '+' : x < 0 ? '-' : ''; };
        var pct = (value / base - 1) * 100;
        return {text: '（' + sign(d) + yi(Math.abs(d)) + '，' + sign(pct) + Math.abs(pct).toFixed(1) + '%）',
                tone: d > 0 ? 'up' : d < 0 ? 'down' : ''};
    }

    /**
     * 「当前 X亿（±X亿，±X%） · 预计全天 X亿（±X亿，±X%） · 昨日 X亿」那一句（纯函数），拆成段：{text, tone}：
     * 当前的金额橙色，括号是比昨日同一分钟（yesterdayNow）；预计全天的金额黑色，括号（比昨日全天）多红、少绿；
     * 「昨日 X亿」整段灰色；其余黑色（10-14 用户定配色，10-15 补齐两个括号，11-16 预计全天的金额改黑色：括号有红绿就够了）。
     * cut 是演练截止分钟（可空）。三个数都没有时返回空数组。与后端 all_market_turnover_sum_and_diff_chart.summary_parts 同一口径。
     */
    function summaryParts(current, estimate, yesterday, cut, yesterdayNow) {
        var parts = [];
        var sep = function () { if (parts.length) parts.push({text: ' · '}); };
        var ok = function (v) { return has(v) && v > 0; };
        if (ok(current)) {
            parts.push({text: '当前 '});
            parts.push({text: yi(current), tone: 'cur'});
            if (ok(yesterdayNow)) parts.push(diffPart(current, yesterdayNow));
        }
        if (ok(estimate)) {
            sep();
            parts.push({text: '预计全天 '});
            if (ok(yesterday)) {
                parts.push({text: yi(estimate)});
                parts.push(diffPart(estimate, yesterday));
            } else {
                parts.push({text: yi(estimate)});
            }
        }
        if (ok(yesterday)) { sep(); parts.push({text: '昨日 ' + yi(yesterday), tone: 'grey'}); }
        if (parts.length && cut) parts.push({text: ' · 截到 ' + cut});
        return parts;
    }

    var TONES = {n: 'BLACK', cur: 'ORANGE_HEAVY', up: 'RED_HEAVY', down: 'GREEN_HEAVY', grey: 'GREY_7'};
    function toneColor(tone) { return QP.c(TONES[tone] || TONES.n); }

    function partsHtml(parts) {
        return parts.map(function (p) {
            return '<span style="color:' + toneColor(p.tone) + '">' + p.text.replace(/[&<>]/g, function (c) {
                return {'&': '&amp;', '<': '&lt;', '>': '&gt;'}[c];
            }) + '</span>';
        }).join('');
    }

    /**
     * 后端原图配置 → 对齐主图的配置（纯函数，不改入参）。
     * layout：{left, right 坐标区左右边距, xAxisBase 主图横轴配置（取同样的刻度间隔与 11:30/13:00 写法）,
     *          asOf 演练截止分钟（HH:MM:SS，可空）, selected 选中分钟（可空）}。
     * 标题和后端写在图里的那句话都不画（由图外顶上一行的按钮和那句话代替）；图的顶上是左轴名「总量能」和三个图例。
     */
    function alignOption(raw, axis, layout) {
        var option = JSON.parse(JSON.stringify(raw));
        delete option._meta;
        delete option._turnover_summary;
        var xAxis = Array.isArray(option.xAxis) ? option.xAxis[0] : option.xAxis;
        var src = ((xAxis && xAxis.data) || []).map(hhmm);
        var at = {};
        src.forEach(function (t, i) { at[t] = i; });
        var labels = axis.map(hhmm);
        var cut = layout.asOf ? hhmm(layout.asOf) : null;
        (option.series || []).forEach(function (s) {
            var keepAll = /_昨日$/.test(String(s.name || ''));   // 昨日那条是开盘前已知的
            var data = s.data || [];
            s.data = labels.map(function (t) {
                var i = at[t];
                if (i == null || (cut && !keepAll && t > cut)) return null;
                return data[i] == null ? null : data[i];
            });
            if (s.markPoint) {
                s.markPoint.data = cut ? [] : (s.markPoint.data || []).filter(function (p) {
                    return p.coord && labels.indexOf(String(p.coord[0])) >= 0;
                });
            }
        });
        var base = layout.xAxisBase || {};
        option.xAxis = Object.assign({}, xAxis, {
            data: labels, boundaryGap: base.boundaryGap !== false,   // 跟主图走（盘中解析 true，股指盯盘 false）
            axisTick: {show: false},
            axisLabel: Object.assign({}, base.axisLabel || {}, {rotate: 0}),
        });
        option.grid = Object.assign({}, option.grid, {left: layout.left, right: layout.right, containLabel: false,
                                                      top: GRID_TOP, bottom: 28});
        option.title = {show: false};
        // 左轴名「总量能」从坐标区左沿往右写；右轴名不写（图例里的「量能差」就是右轴）
        var yAxes = Array.isArray(option.yAxis) ? option.yAxis : [option.yAxis];
        yAxes.forEach(function (y, i) {
            if (!y) return;
            if (i === 0) {
                y.nameLocation = 'end';
                y.nameGap = GRID_TOP - TOP_ROW - 6;
                y.nameTextStyle = Object.assign({}, y.nameTextStyle, {align: 'left', fontSize: 13, fontWeight: 'bold'});
            } else {
                y.name = '';
            }
        });
        if (option.legend) {
            option.legend = Object.assign({}, option.legend, {left: layout.left + 56, top: TOP_ROW - 7,
                                                              itemGap: 10, textStyle: {fontSize: 13, fontWeight: 'bold'}});
        }
        option.graphic = [];
        var bar = (option.series || []).filter(function (s) { return s.type === 'bar'; })[0];
        var sel = layout.selected ? hhmm(layout.selected) : null;
        if (bar && sel && labels.indexOf(sel) >= 0) {
            bar.markLine = {silent: true, symbol: 'none', animation: false, label: {show: false},
                            data: [{xAxis: sel, lineStyle: {color: QP.c('ORANGE_HEAVY'), width: 1.5, type: 'solid'}}]};
        }
        option.animation = false;
        return option;
    }

    /** 今日线最后一个有值的点，连同昨日线同一分钟的值：{today, yesterday}。 */
    function lastPair(series) {
        var pick = function (pattern) {
            var s = (series || []).filter(function (x) { return pattern.test(String(x.name || '')); })[0];
            return (s && s.data) || [];
        };
        var today = pick(/_今日$/), yest = pick(/_昨日$/);
        for (var i = today.length - 1; i >= 0; i--) {
            if (today[i] != null) return {today: today[i], yesterday: yest[i] == null ? null : yest[i]};
        }
        return {today: null, yesterday: null};
    }

    /** 叠在主图上的那一块：show 摆位置并（按需）取数重画，hide 藏起来。 */
    class Pane {
        /** opts.onToggle() 点「全市场量能」按钮；opts.onHeight() 高度调了一档。两者主图都要按新高度重排。
         *  opts.heightKey 高度的存储键（缺省 A股盯盘那一份；股指盯盘另记一份）。 */
        constructor(host, opts) {
            this.host = host;
            this.heightKey = (opts && opts.heightKey) || HEIGHT_KEY;
            this.onToggle = (opts && opts.onToggle) || null;
            this.onHeight = (opts && opts.onHeight) || null;
            this.el = null;
            this.chart = null;
            this.raw = null;
            this.rawDate = null;
            this.seq = 0;
            this.view = null;
            this.fresh = window.QPPanelFreshness.create({periodMs: REFRESH_MS, marketHours: 'cn', identity: () => (this.view && this.view.tradeDate) || ''});
        }

        _ensureEl() {
            if (this.el) return;
            this.el = document.createElement('div');
            this.el.className = 'itl-turnover';
            this.el.innerHTML = '<div class="itl-turnover__head">'
                + '<button type="button" class="itl-turnover__toggle" data-itl-tv-toggle aria-expanded="false"></button>'
                + '<span class="itl-turnover__sum"></span></div>'
                + '<div class="itl-turnover__canvas"></div><div class="itl-turnover__msg" hidden></div>';
            // 叠放位置是功能的一部分，写成内联样式（见文件头）。顶上一行固定，图（和提示）整块摆在它下面
            Object.assign(this.el.style, {position: 'absolute', zIndex: '2'});
            this.el.querySelector('.itl-turnover__head').style.cssText = 'position:absolute;left:8px;top:0;height:'
                + STRIP_H + 'px;display:flex;align-items:center;gap:12px;z-index:3;pointer-events:none;';
            // height:auto 必写：样式表里画布是 height:100%，不压掉的话画布按整块高度画、往下多出顶上那一行，
            // 横轴刻度压到下面的泳道 / 量能带上（2026-11-02 发现）
            var below = 'position:absolute;left:0;right:0;bottom:0;top:' + STRIP_H + 'px;height:auto;';
            this.el.querySelector('.itl-turnover__canvas').style.cssText = below;
            this.el.querySelector('.itl-turnover__msg').style.cssText = below;
            this.el.querySelector('[data-itl-tv-toggle]').addEventListener('click', () => { if (this.onToggle) this.onToggle(); });
            this.host.appendChild(this.el);
            this.sizeEl = document.createElement('span');
            this.sizeEl.className = 'itl-turnover__size';
            this.sizeEl.innerHTML = '<button type="button" data-itl-tv-h="-1" aria-label="全市场量能图变矮">−</button>'
                + '<span data-itl-tv-h-val></span>'
                + '<button type="button" data-itl-tv-h="1" aria-label="全市场量能图加高">+</button>';
            this.sizeEl.addEventListener('click', (e) => {
                var btn = e.target.closest && e.target.closest('[data-itl-tv-h]');
                if (!btn || btn.disabled) return;
                stepHeight(Number(btn.getAttribute('data-itl-tv-h')), this.heightKey);
                this._paintHeight();
                if (this.onHeight) this.onHeight();
            });
            // 放进右上角统一控件区，排在 WiFi 图标（order 20）左边
            if (window.TabChartRenderer && TabChartRenderer.attachTopRightControl) {
                TabChartRenderer.attachTopRightControl(this.el, this.sizeEl, 15);
            } else {
                this.el.appendChild(this.sizeEl);
            }
            this._paintHeight();
        }

        _paintHeight() {
            var v = height(this.heightKey);
            this.sizeEl.querySelector('[data-itl-tv-h-val]').textContent = '高度 ' + v + 'px';
            this.sizeEl.querySelectorAll('[data-itl-tv-h]').forEach(function (btn) {
                btn.disabled = Number(btn.getAttribute('data-itl-tv-h')) > 0 ? v >= HEIGHT.max : v <= HEIGHT.min;
            });
        }

        /**
         * view：{open 是否展开, anchor 主图画布, dy 相对画布上沿往下多少, width, height 像素, tradeDate, axis, xAxisBase,
         *        gridLeft, gridRight, asOf, selected, estimate 预计全天额（元，可空）}。
         */
        show(view) {
            this._ensureEl();
            this.view = view;
            // 位置按画布相对主图外框的偏移算，外框必须先是定位容器（同样不依赖样式表），否则偏移量是相对更外层算的
            if (window.getComputedStyle(this.host).position === 'static') this.host.style.position = 'relative';
            var style = this.el.style;
            style.display = '';
            style.top = (view.anchor.offsetTop + view.dy) + 'px';
            style.left = view.anchor.offsetLeft + 'px';
            style.width = view.width + 'px';
            style.height = view.height + 'px';
            var toggle = this.el.querySelector('[data-itl-tv-toggle]');
            // 箭头占固定宽度：▸ 和 ▾ 字宽不同，不固定的话展开、收起时右边那句话会左右挪一点
            toggle.innerHTML = '<span style="display:inline-block;width:1em">' + (view.open ? '▾' : '▸') + '</span>全市场量能';
            toggle.setAttribute('aria-expanded', view.open ? 'true' : 'false');
            toggle.title = view.open ? '收起全市场量能图' : '展开全市场量能图';
            this.el.classList.toggle('is-open', !!view.open);
            this.el.querySelector('.itl-turnover__canvas').style.display = view.open ? '' : 'none';
            this.sizeEl.style.display = view.open ? '' : 'none';
            if (this.chart && view.open) this.chart.resize();
            var stale = this.rawDate !== view.tradeDate || !this.fresh.isFresh();
            this._paint();
            if (stale) this._fetch(view.tradeDate);
        }

        /** 宿主的实时定时：摆着、不在演练时，过了刷新间隔就重取（没变是 304）。 */
        refresh() {
            var v = this.view;
            if (!v || v.asOf || !v.tradeDate || this.fresh.isFresh()) return;
            this._fetch(v.tradeDate);
        }

        hide() {
            this.view = null;
            if (this.el) this.el.style.display = 'none';
        }

        _message(text) {
            var msg = this.el.querySelector('.itl-turnover__msg');
            msg.textContent = text || '';
            msg.hidden = !text || !(this.view && this.view.open);
        }

        _fetch(tradeDate) {
            var client = window.ChartEndpointClient;
            if (!client || !tradeDate) return;
            var seq = ++this.seq;
            var token = this.fresh.begin();
            client.fetchChart(DATA_KEY, tradeDate).then((raw) => {
                this.fresh.done(token, true);
                if (seq !== this.seq) return;
                this.raw = raw && raw.xAxis ? raw : null;
                this.rawDate = tradeDate;
                if (this.view && this.view.tradeDate === tradeDate) this._paint();
            }).catch((err) => {
                this.fresh.done(token, false);   // 失败了下次重画再试
                if (seq !== this.seq) return;
                if (this.view && !this.raw) this._message('全市场量能图暂时取不到：' + ((err && err.message) || err));
            });
        }

        _paint() {
            var v = this.view;
            if (!v || !this.el) return;
            var raw = this.raw && this.rawDate === v.tradeDate ? this.raw : null;
            var option = raw ? alignOption(raw, v.axis, {left: v.gridLeft, right: v.gridRight, xAxisBase: v.xAxisBase,
                                                          asOf: v.asOf, selected: v.selected}) : null;
            // 当前取裁过的今日线（演练时截到游标），括号比的是昨日线同一分钟；昨日取后端给的全天额（图上的昨日线盘中
            // 只画到今天走到的分钟），预计全天优先用量能带同一分钟的数，没有时用后端给的（演练时不用，那是最新的数）
            var known = (raw && raw._turnover_summary) || {};
            var cut = v.asOf ? hhmm(v.asOf) : null;
            var pair = option ? lastPair(option.series) : {today: null, yesterday: null};
            var parts = summaryParts(pair.today,
                                     has(v.estimate) ? v.estimate : (cut ? null : known.estimate),
                                     has(known.yesterday) ? known.yesterday : null,
                                     cut, pair.yesterday);
            // 那句话收起、展开都写在按钮右边，位置不变
            this.el.querySelector('.itl-turnover__sum').innerHTML = partsHtml(parts);
            if (!v.open) return;
            if (!raw) { this._message(this.rawDate === v.tradeDate ? '当日无量能对比数据' : '加载中…'); return; }
            this._message('');
            window.EChartsFactory.processFormatters(option);
            if (!this.chart) this.chart = echarts.init(this.el.querySelector('.itl-turnover__canvas'));
            this.chart.setOption(option, true);
            if (window.TabChartRenderer && typeof window.TabChartRenderer.attachDebugPopover === 'function') {
                window.TabChartRenderer.attachDebugPopover(this.el, raw);
            }
        }

        dispose() {
            if (this.chart) this.chart.dispose();
            this.chart = null;
            if (this.el && this.el.parentNode) this.el.parentNode.removeChild(this.el);
            this.el = null;
        }
    }

    return {Pane: Pane, GAP: GAP, STRIP_H: STRIP_H, DATA_KEY: DATA_KEY, HEIGHT: HEIGHT, loadOpen: loadOpen, saveOpen: saveOpen,
            height: height, stepHeight: stepHeight, sectionHeight: sectionHeight, alignOption: alignOption,
            summaryParts: summaryParts};
})();
