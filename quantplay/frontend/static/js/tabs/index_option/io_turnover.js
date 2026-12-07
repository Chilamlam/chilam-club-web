/**
 * 股指期权 · A 股走势图里分时与量能带之间的「全市场量能」（2026-11-02 用户定：从 A股盯盘搬过来，可展开，默认收起）。
 * 整块复用盘中解析的 IntradayTimelineTurnover.Pane：同一句「当前 X亿（±） · 预计全天 X亿（±） · 昨日 X亿」、同一张今日 / 昨日累计量能
 * + 量能差的图、同一个取图接口（/api/chart/AllMarketTurnoverSumAndDiffChart_Web，带 ETag）。这里只管摆放：
 *   - A 股图（io_chart.js 的 AChart）按 setGap 在分时区下沿（时间刻度那一行之后）让出高度，量能带和泳道跟着下移；
 *   - A 股图每次画完回调 _place（lane.afterRender），按这一次的坐标区左右边距与横轴把这一块叠到让出的位置上，
 *     每一分钟和上面的分时、下面的量能带上下对齐；
 *   - 展开状态记在本机 iow-vol-turnover-open（和 A股盯盘分开记，缺省收起），高度记在 iow-vol-turnover-height；
 *   - 宿主（tab_index_option.js）每次画 A 股图前 setView 给交易日、演练截止分钟和选中分钟；当天盘中每 10 秒调 refresh()。
 * 依赖：IntradayTimelineTurnover（timeline_turnover.js，随本页按需加载）、QP.c。
 */
window.IndexOptionTurnover = (function () {
    'use strict';

    var OPEN_KEY = 'iow-vol-turnover-open';
    var HEIGHT_KEY = 'iow-vol-turnover-height';
    var AFTER = 6;   // 这一块下沿到量能带的留白

    function T() { return window.IntradayTimelineTurnover; }

    function loadOpen() {
        try { return window.localStorage.getItem(OPEN_KEY) === '1'; } catch (e) { return false; }
    }
    function saveOpen(open) {
        try { window.localStorage.setItem(OPEN_KEY, open ? '1' : '0'); } catch (e) { /* 存不了就只在本页生效 */ }
    }

    class Slot {
        /** chart：A 股图（AChart）；card：它所在的卡片（定位容器，这一块挂在里面）。 */
        constructor(chart, card) {
            this.chart = chart;
            this.open = loadOpen();
            this.view = null;
            this.pane = new (T().Pane)(card, {heightKey: HEIGHT_KEY, onToggle: () => this.toggle(), onHeight: () => this._reserve()});
            this.fresh = this.pane.fresh;   // 宿主的 10 秒轮询用（arm / disarm）
            chart.lane.afterRender = (model) => this._place(model);
            this._reserve();
        }

        /** 让 A 股图按当前展开状态与高度让位（变了它会重画，重画完回调 _place）。 */
        _reserve() {
            this.chart.setGap(T().sectionHeight(this.open, HEIGHT_KEY) + AFTER);
        }

        toggle() {
            this.open = !this.open;
            saveOpen(this.open);
            this._reserve();
        }

        /** view：{tradeDate, asOf 演练截止分钟（可空）, selected 选中分钟（可空）}。 */
        setView(view) {
            this.view = view;
        }

        _place(model) {
            var v = this.view;
            if (!v || !model || !model.axis || !model.axis.length) { this.pane.hide(); return; }
            var anchor = this.chart.lane.host;
            this.pane.show({
                open: this.open, anchor: anchor, dy: model.gapTop + T().GAP,
                width: anchor.clientWidth || 1000, height: T().sectionHeight(this.open, HEIGHT_KEY) - T().GAP,
                tradeDate: v.tradeDate, axis: model.axis,
                xAxisBase: {boundaryGap: false,
                            axisLabel: {fontSize: 13, color: window.QP.c('GREY_9'), interval: model.xLabel, formatter: model.xFormat}},
                gridLeft: model.lineLeft, gridRight: model.right, asOf: v.asOf, selected: v.selected,
                estimate: null,   // 股指盯盘没有 A股盯盘量能带那一列，预计全天用接口给的（演练时不写）
            });
        }

        refresh() { this.pane.refresh(); }

        dispose() {
            this.fresh.disarm();
            this.pane.dispose();
        }
    }

    return {Slot: Slot, OPEN_KEY: OPEN_KEY, HEIGHT_KEY: HEIGHT_KEY};
})();
