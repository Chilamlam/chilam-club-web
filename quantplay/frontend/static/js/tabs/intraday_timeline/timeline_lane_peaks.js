/**
 * 盘中解析 · 题材泳道拉升色带的「高潮」档（2026-11-30 用户定，方案 docs/需求&专项/261130-泳道色带高潮档/方案-Fable.md 第四节）：
 * 拉升色带分三档——酒红 = 这条泳道的题材强度 15 分钟涨了 5000 以上（高潮），红 = 在走，浅红 = 减弱了还没结束。
 *
 * 时段来自 /day 的 lane_peaks（{泳道: [[起始分钟, 结束分钟], ...]}，闭区间；口径在后端 services/intraday_timeline_lane_peak.py：
 * 泳道里各开盘啦一级概念的 15 分钟强度变化取最大，升到 5000 进入、回落到 4000 以下退出，演练按游标重算）。
 *   - cells(lanePeaks, pos)：换算成轴上的下标区间 {泳道: [[起, 止], ...]}，起止对不上轴的那一段跳过；没有这个字段时是空对象。
 *   - rects(spans, ep, band, color)：只对拉升、已确认、非小幅异动的色带，把这条泳道的高潮时段与色带深色部分
 *     （起点到减弱前一分钟，没减弱到终点）的交集画成矩形，返回主图 custom 系列的 rect 图形元素数组。
 *     band 是这段色带在轴上的位置与像素换算：{start, end, weak（减弱那一格的下标，没减弱给 null）, x(i)（第 i 格中心的像素），
 *     half（半格宽）, y, h}；起止像素同两块底色（格心 ± 半格），贴着色带左端时沿用左端圆角，其余直角（深色那块右侧本来就是直角）。
 * 调用方：timeline_chart.js 的 prepare（cells）与 episodeItem（rects），酒红块画在两块底色之上、选中描边之下；
 * 本模块是可缺省的，没加载时主图不画酒红、其余照常。
 * 依赖：QP.c（颜色由调用方取好 RED_WINE_DARK 传进来，这里不写色值）。
 */
window.IntradayTimelineLanePeaks = (function () {
    'use strict';

    function cells(lanePeaks, pos) {
        var out = {};
        Object.keys(lanePeaks || {}).forEach(function (lane) {
            (lanePeaks[lane] || []).forEach(function (span) {
                var lo = span && pos[span[0]], hi = span && pos[span[1]];
                if (lo == null || hi == null || hi < lo) return;
                (out[lane] = out[lane] || []).push([lo, hi]);
            });
        });
        return out;
    }

    function rects(spans, ep, band, color) {
        if (!spans || !spans.length || !(ep.direction > 0) || !ep.confirmed || ep.minor) return [];
        var deepEnd = band.weak != null ? Math.min(band.weak - 1, band.end) : band.end;
        var out = [];
        spans.forEach(function (span) {
            var lo = Math.max(band.start, span[0]), hi = Math.min(deepEnd, span[1]);
            if (lo > hi) return;
            var x = band.x(lo) - band.half;
            out.push({type: 'rect', shape: {x: x, y: band.y, width: Math.max(band.x(hi) + band.half - x, 0), height: band.h,
                                            r: lo === band.start ? [3, 0, 0, 3] : 0},
                      style: {fill: color}});
        });
        return out;
    }

    return {cells: cells, rects: rects};
})();
