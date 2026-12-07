/** 美股热门期权：左侧正股多日图组 + 右侧单合约日内图。 */
(function (root) {
    'use strict';

    var STOCK_DAILY_HEIGHT_KEY = 'us-market-option-stock-charts-daily-height-v1';
    var STOCK_TURNOVER_HEIGHT_KEY = 'us-market-option-stock-charts-turnover-height-v1';
    var STOCK_IV_HEIGHT_KEY = 'us-market-option-stock-charts-iv-height-v1';
    var STOCK_MINUTE_HEIGHT_KEY = 'us-market-option-stock-charts-minute-height-v1';
    var DEFAULT_MINUTE_HEIGHT = 320;
    var STOCK_WIDTH_KEY = 'us-market-option-stock-charts-width-v1';
    var STOCK_PERIOD_KEY = 'us-market-option-stock-charts-period-v1';
    var CONTRACT_HEIGHT_KEY = 'us-market-option-contract-chart-height-v1';
    var CONTRACT_WIDTH_KEY = 'us-market-option-contract-chart-width-v1';
    var LEGACY_DAILY_HEIGHT_KEY = 'us-market-option-trend-kline-height-v1';
    var LEGACY_TURNOVER_HEIGHT_KEY = 'us-market-option-trend-turnover-height-v1';
    var LEGACY_IV_HEIGHT_KEY = 'us-market-option-trend-iv-height-v1';
    var LEGACY_WIDTH_KEY = 'us-market-option-trend-width-v1';
    var LEGACY_PERIOD_KEY = 'us-market-option-trend-period-v1';
    var DEFAULT_STOCK_HEIGHTS = {daily: 360, turnover: 300, iv: 300};
    var DEFAULT_STOCK_WIDTH = 1180;
    var DEFAULT_CONTRACT_HEIGHT = 690;
    var DEFAULT_CONTRACT_WIDTH = 1180;
    var DEFAULT_PERIOD = 120;
    var STOCK_INTERVAL_KEY = 'us-market-option-stock-interval-v1';
    var STOCK_SHOW_ALL_BARS_KEY = 'us-market-option-stock-show-all-bars-v1';
    var PERIODS = [30, 60, 90, 120, 240, 500, 750, 1000];
    var STOCK_CHART_TOGGLES = [
        {key: 'minute', elementProp: 'minuteElement', titleProp: 'minuteTitleElement'},
        {key: 'daily', elementProp: 'dailyElement', titleProp: 'dailyTitleElement'},
        {key: 'turnover', elementProp: 'turnoverElement', titleProp: 'turnoverTitleElement'},
        {key: 'iv', elementProp: 'ivElement', titleProp: 'ivTitleElement'},
    ];
    var stockChartGroupSequence = 0;
    /** 尺寸重算不带过渡动画：图表在隐藏的视图里先按 0 宽度建好，切出来时直接按实际宽度画，不从左往右滑。 */
    var NO_ANIMATION = {animation: {duration: 0}};
    var DAILY_LEGEND_ICONS = {
        candle: 'path://M7 0H9V4H13V12H9V16H7V12H3V4H7Z',
        volume: 'path://M1 9H5V16H1ZM6 5H10V16H6ZM11 1H15V16H11Z',
    };

    function color(name) {
        return root.QP && typeof root.QP.c === 'function'
            ? root.QP.c(name) : 'currentColor';
    }

    function numberOrNull(value) {
        if (value == null || value === '') return null;
        var number = Number(value);
        return isFinite(number) ? number : null;
    }

    // TqSdk/Futu 在无有效行情时可能返回 99999 一类哨兵值。
    // 这类值不能进入价格、Greeks 或昨收的坐标范围，否则会把 Y 轴
    // 拉到 99999；成交额等业务数值仍使用 numberOrNull 原样保留。
    var INVALID_QUOTE_SENTINELS = {
        99999: true, '-99999': true, 999999: true, '-999999': true,
    };

    function quoteNumberOrNull(value) {
        var number = numberOrNull(value);
        return number != null && !INVALID_QUOTE_SENTINELS[number]
            ? number : null;
    }

    function escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function money(value) {
        var number = numberOrNull(value);
        if (number == null) return '—';
        if (root.QP && typeof root.QP.moneyCn === 'function') return root.QP.moneyCn(number, 1);
        return String(Math.round(number));
    }

    function fixed(value, digits) {
        var number = numberOrNull(value);
        return number == null ? '—' : number.toFixed(digits == null ? 2 : digits);
    }

    function pct(value) {
        var number = numberOrNull(value);
        return number == null ? '—' : (number * 100).toFixed(2) + '%';
    }

    function boldValue(value) {
        return '<b>' + escapeHtml(value) + '</b>';
    }

    function coloredPctValue(value) {
        var number = numberOrNull(value);
        if (number == null) return escapeHtml('—');
        var colorName = number > 0 ? 'RED_8'
            : (number < 0 ? 'GREEN_8' : 'GREY_PURPLE_8');
        return '<b style="color:' + escapeHtml(color(colorName)) + '">'
            + escapeHtml(pct(number)) + '</b>';
    }

    function dateLabel(value) {
        return String(value == null ? '' : value).slice(5, 10);
    }

    function cloneXAxis(source, gridIndex, dates, showLabel) {
        return Object.assign({}, source || {}, {
            gridIndex: gridIndex,
            data: dates,
            axisLabel: Object.assign({}, source && source.axisLabel, {
                show: showLabel,
                color: color('GREY_PURPLE_8'),
                hideOverlap: false,
                rotate: showLabel ? 45 : 0,
                margin: showLabel ? 14 : 8,
                formatter: showLabel ? dateLabel : undefined,
            }),
        });
    }

    function buildTooltip(bars, trendByDate, targetDate) {
        return function (params) {
            params = Array.isArray(params) ? params : [params];
            var index = params.length ? params[0].dataIndex : null;
            var bar = index == null ? null : bars[index];
            if (!bar) return '';
            var trend = trendByDate[bar.trade_date] || {};
            var target = bar.trade_date === targetDate ? ' · 目标日' : '';
            return '<strong>' + escapeHtml(bar.trade_date + target) + '</strong>'
                + '<br>开 / 高：' + escapeHtml(fixed(bar.open)) + ' / ' + escapeHtml(fixed(bar.high))
                + '<br>低 / 收：' + escapeHtml(fixed(bar.low)) + ' / ' + escapeHtml(fixed(bar.close))
                + '<br>正股涨跌：' + escapeHtml(pct(bar.pct_chg))
                + '<br>正股成交量：' + escapeHtml(money(bar.volume))
                + '<br>正股成交额：' + escapeHtml(money(bar.turnover))
                + '<br>期权总额：' + escapeHtml(money(trend.tracked_option_turnover))
                + '<br>Call总额：' + escapeHtml(money(trend.tracked_call_turnover))
                + '<br>Put总额：' + escapeHtml(money(trend.tracked_put_turnover))
                + '<br>ATM Call IV：' + escapeHtml(pct(trend.atm_call_iv))
                + '<br>ATM Put IV：' + escapeHtml(pct(trend.atm_put_iv))
                + '<br>ATM Call Delta：' + escapeHtml(pct(trend.atm_call_delta))
                + '<br>ATM Put Delta：' + escapeHtml(pct(trend.atm_put_delta));
        };
    }

    function dailyTrendContext(payload) {
        var byDate = Object.create(null);
        var rows = payload && payload.option_trend && payload.option_trend.rows || [];
        rows.forEach(function (row) { byDate[row.trade_date] = row; });
        return {
            bars: payload && payload.daily && payload.daily.bars || [],
            byDate: byDate,
        };
    }

    function hoveredTrendRow(context, params) {
        params = Array.isArray(params) ? params : [params];
        var index = params.length ? params[0].dataIndex : null;
        var bar = index == null ? null : context.bars[index];
        if (!bar) return null;
        return {
            tradeDate: bar.trade_date,
            trend: context.byDate[bar.trade_date] || {},
        };
    }

    function buildDailyTurnoverTooltip(payload) {
        var context = dailyTrendContext(payload);
        return function (params) {
            var point = hoveredTrendRow(context, params);
            if (!point) return '';
            return '<strong>' + escapeHtml(point.tradeDate) + '</strong>'
                + '<br>Call总额：' + boldValue(money(point.trend.tracked_call_turnover))
                + '<br>Put总额：' + boldValue(money(point.trend.tracked_put_turnover));
        };
    }

    function buildDailyIvTooltip(payload) {
        var context = dailyTrendContext(payload);
        return function (params) {
            var point = hoveredTrendRow(context, params);
            if (!point) return '';
            return '<strong>' + escapeHtml(point.tradeDate) + '</strong>'
                + '<br>ATM Call IV：' + escapeHtml(pct(point.trend.atm_call_iv))
                + '<br>ATM Put IV：' + escapeHtml(pct(point.trend.atm_put_iv));
        };
    }

    function buildStockDailyTooltip(payload) {
        var bars = payload && payload.daily && payload.daily.bars || [];
        var targetDate = payload && payload.target_trade_date;
        return function (params) {
            params = Array.isArray(params) ? params : [params];
            var index = params.length ? params[0].dataIndex : null;
            var bar = index == null ? null : bars[index];
            if (!bar) return '';
            var target = bar.trade_date === targetDate ? ' · 目标日' : '';
            return '<strong>' + escapeHtml(bar.trade_date + target) + '</strong>'
                + '<br>开 / 高：' + escapeHtml(fixed(bar.open))
                + ' / ' + escapeHtml(fixed(bar.high))
                + '<br>低 / 收：' + escapeHtml(fixed(bar.low))
                + ' / ' + escapeHtml(fixed(bar.close))
                + '<br>涨跌幅：' + coloredPctValue(bar.pct_chg)
                + '<br>成交量：' + escapeHtml(money(bar.volume))
                + '<br>成交额：' + boldValue(money(bar.turnover));
        };
    }

    function buildOption(payload) {
        payload = payload || {};
        var base = root.StockMarketCharts.buildDailyOption(payload);
        var bars = payload.daily && payload.daily.bars || [];
        var dates = bars.map(function (bar) { return bar.trade_date; });
        var trendByDate = {};
        var trendRows = payload.option_trend && payload.option_trend.rows || [];
        trendRows.forEach(function (row) { trendByDate[row.trade_date] = row; });
        var callTurnover = dates.map(function (day) {
            return numberOrNull((trendByDate[day] || {}).tracked_call_turnover);
        });
        var putTurnover = dates.map(function (day) {
            return numberOrNull((trendByDate[day] || {}).tracked_put_turnover);
        });
        var callIv = dates.map(function (day) {
            var value = numberOrNull((trendByDate[day] || {}).atm_call_iv);
            return value == null ? null : value * 100;
        });
        var putIv = dates.map(function (day) {
            var value = numberOrNull((trendByDate[day] || {}).atm_put_iv);
            return value == null ? null : value * 100;
        });
        var callDelta = dates.map(function (day) {
            var value = numberOrNull((trendByDate[day] || {}).atm_call_delta);
            return value == null ? null : value * 100;
        });
        var putDelta = dates.map(function (day) {
            var value = numberOrNull((trendByDate[day] || {}).atm_put_delta);
            return value == null ? null : value * 100;
        });
        var sourceXAxis = base.xAxis && base.xAxis[0] || {};
        var heights = arguments[1] && arguments[1].heights;
        if (heights) {
            var top = 52;
            base.grid = ['kline', 'volume', 'turnover', 'iv'].map(function (key) {
                var grid = {left: 18, right: 72, top: top, height: heights[key]};
                top += heights[key] + 18;
                return grid;
            });
            base.gridBottom = top + 12;
        } else {
            base.grid = [
                {left: 18, right: 72, top: '7%', height: '35%'},
                {left: 18, right: 72, top: '48%', height: '10%'},
                {left: 18, right: 72, top: '64%', height: '10%'},
                {left: 18, right: 72, top: '80%', height: '10%'},
            ];
        }
        base.xAxis = [0, 1, 2, 3].map(function (gridIndex) {
            return cloneXAxis(sourceXAxis, gridIndex, dates, gridIndex === 3);
        });
        base.yAxis = [
            Object.assign({}, base.yAxis[0], {name: '正股 K 线', gridIndex: 0}),
            Object.assign({}, base.yAxis[1], {name: '正股量', gridIndex: 1}),
            {
                name: '期权总额', scale: true, gridIndex: 2, position: 'right', splitNumber: 2,
                axisLine: {show: false}, axisTick: {show: false},
                axisLabel: {color: color('GREY_PURPLE_8'), formatter: money},
                splitLine: {show: false},
            },
            {
                name: 'ATM IV', scale: true, gridIndex: 3, position: 'right', splitNumber: 2,
                axisLine: {show: false}, axisTick: {show: false},
                axisLabel: {color: color('GREY_PURPLE_8'), formatter: function (value) {
                    return fixed(value, 0) + '%';
                }},
                splitLine: {show: false},
            },
            {
                name: 'Delta', scale: true, gridIndex: 3, position: 'left', splitNumber: 2,
                axisLine: {show: false}, axisTick: {show: false},
                axisLabel: {color: color('GREY_PURPLE_8'), formatter: function (value) {
                    return fixed(value, 0) + '%';
                }},
                splitLine: {show: false},
            },
        ];
        base.axisPointer = {link: [{xAxisIndex: [0, 1, 2, 3]}]};
        (base.dataZoom || []).forEach(function (zoom) {
            zoom.xAxisIndex = [0, 1, 2, 3];
        });
        base.tooltip.formatter = buildTooltip(bars, trendByDate, payload.target_trade_date);
        base.legend = {
            top: 5, right: 72,
            data: ['日K', '成交量', 'Call总额', 'Put总额',
                'ATM Call IV', 'ATM Put IV', 'ATM Call Delta', 'ATM Put Delta'],
            textStyle: {color: color('GREY_PURPLE_8')},
        };
        base.series[0].xAxisIndex = 0;
        base.series[0].yAxisIndex = 0;
        base.series[1].xAxisIndex = 1;
        base.series[1].yAxisIndex = 1;
        base.series.push({
            name: 'Call总额', type: 'bar', stack: 'option-turnover', xAxisIndex: 2, yAxisIndex: 2,
            data: callTurnover, barMaxWidth: 13,
            itemStyle: {color: color('RED_8'), opacity: 0.72},
        }, {
            name: 'Put总额', type: 'bar', stack: 'option-turnover', xAxisIndex: 2, yAxisIndex: 2,
            data: putTurnover, barMaxWidth: 13,
            itemStyle: {color: color('GREEN_8'), opacity: 0.72},
        }, {
            name: 'ATM Call IV', type: 'line', xAxisIndex: 3, yAxisIndex: 3,
            data: callIv, showSymbol: false, connectNulls: false,
            lineStyle: {color: color('ORANGE_HEAVY'), width: 1.7},
            itemStyle: {color: color('ORANGE_HEAVY')},
        }, {
            name: 'ATM Put IV', type: 'line', xAxisIndex: 3, yAxisIndex: 3,
            data: putIv, showSymbol: false, connectNulls: false,
            lineStyle: {color: color('BLUE_HEAVY'), width: 1.7},
            itemStyle: {color: color('BLUE_HEAVY')},
        }, {
            name: 'ATM Call Delta', type: 'line', xAxisIndex: 3, yAxisIndex: 4,
            data: callDelta, showSymbol: false, connectNulls: false,
            lineStyle: {color: color('RED_HEAVY'), width: 1.2, type: 'dashed'},
            itemStyle: {color: color('RED_HEAVY')},
        }, {
            name: 'ATM Put Delta', type: 'line', xAxisIndex: 3, yAxisIndex: 4,
            data: putDelta, showSymbol: false, connectNulls: false,
            lineStyle: {color: color('GREEN_HEAVY'), width: 1.2, type: 'dashed'},
            itemStyle: {color: color('GREEN_HEAVY')},
        });
        return base;
    }

    function intradayTime(value) {
        var text = String(value == null ? '' : value);
        var match = text.match(/(?:T|\s)(\d{2}:\d{2})/);
        return match ? match[1] : text.slice(0, 5);
    }

    var INTRADAY_START_MINUTE = 9 * 60 + 30;
    var INTRADAY_END_MINUTE = 16 * 60;

    function intradaySessionTimes() {
        var times = [];
        for (var minute = INTRADAY_START_MINUTE;
            minute <= INTRADAY_END_MINUTE; minute += 1) {
            var hour = Math.floor(minute / 60);
            var rest = minute % 60;
            times.push(String(hour).padStart(2, '0') + ':'
                + String(rest).padStart(2, '0'));
        }
        return times;
    }

    function buildIntradayOption(payload, chartHeight) {
        payload = payload || {};
        chartHeight = Math.max(560, Number(chartHeight) || DEFAULT_CONTRACT_HEIGHT);
        var scale = function (value) { return Math.round(value * chartHeight / 690); };
        var intraday = payload.intraday || {};
        var bars = Array.isArray(intraday.bars) ? intraday.bars : [];
        var byTime = Object.create(null);
        bars.forEach(function (bar) {
            var time = intradayTime(bar.query_time_point || bar.observed_at);
            if (!time) return;
            var next = Object.assign({}, bar, {display_time: time});
            byTime[time] = next;
        });
        // 国内期货使用交易所自己的日盘/夜盘时间轴；美股继续使用默认 09:30–16:00。
        var suppliedTimes = Array.isArray(intraday.session_times)
            ? intraday.session_times.map(function (value) { return String(value); })
                .filter(Boolean) : [];
        var times = suppliedTimes.length ? suppliedTimes : intradaySessionTimes();
        var points = times.map(function (time) {
            return byTime[time] || {display_time: time};
        });
        var prices = points.map(function (bar) { return quoteNumberOrNull(bar.close_m); });
        var preClose = quoteNumberOrNull(intraday.pre_close);
        var changes = prices.map(function (value) {
            return value == null || preClose == null || preClose === 0
                ? null : value / preClose - 1;
        });
        var replayMinute = payload.replay_minute || null;
        var replayTime = replayMinute ? intradayTime(replayMinute) : '';
        var replayIndex = replayTime ? times.indexOf(replayTime) : -1;
        var replayPoint = replayIndex >= 0 ? points[replayIndex] : null;
        var replayPrice = replayIndex >= 0 ? prices[replayIndex] : null;
        var replayChange = replayIndex >= 0 ? changes[replayIndex] : null;
        var replayTurnover = replayPoint
            ? numberOrNull(replayPoint.turnover_m) : null;
        var priceValues = prices.filter(function (value) { return value != null; });
        if (preClose != null) priceValues.push(preClose);
        var priceMin = priceValues.length ? Math.min.apply(null, priceValues) : null;
        var priceMax = priceValues.length ? Math.max.apply(null, priceValues) : null;
        if (priceMin != null && priceMax != null) {
            var priceSpan = priceMax - priceMin;
            var pricePadding = priceSpan > 0
                ? priceSpan * 0.05 : Math.max(Math.abs(priceMin) * 0.01, 0.01);
            priceMin -= pricePadding;
            priceMax += pricePadding;
        }
        var changeAxisMin = preClose && priceMin != null
            ? (priceMin / preClose - 1) * 100 : null;
        var changeAxisMax = preClose && priceMax != null
            ? (priceMax / preClose - 1) * 100 : null;
        var iv = points.map(function (bar) {
            var value = quoteNumberOrNull(bar.iv_m);
            return value == null ? null : value * 100;
        });
        var delta = points.map(function (bar) {
            var value = quoteNumberOrNull(bar.delta_m);
            return value == null ? null : value * 100;
        });
        var gamma = points.map(function (bar) { return quoteNumberOrNull(bar.gamma_m); });
        var palette = root.StockMarketCharts && root.StockMarketCharts.buildPalette
            ? root.StockMarketCharts.buildPalette() : {
                surface: color('WHITE'), grid: color('GREY_3'), ink: color('BLACK'),
                muted: color('GREY_PURPLE_8'),
                up: color('RED_8'), down: color('GREEN_8'), soft: color('GREY_0'),
            };
        var replayCursorColor = color('BLUE_HEAVY');
        var replayChangeText = replayChange == null ? '—'
            : (replayChange >= 0 ? '+' : '') + (replayChange * 100).toFixed(2) + '%';
        var replayLabelText = '涨幅 ' + replayChangeText
            + '\n分钟成交额 ' + money(replayTurnover);
        var replayMarkLineData = replayIndex >= 0 ? [{
            xAxis: replayTime,
            lineStyle: {color: replayCursorColor, width: 1.4, type: 'dashed', opacity: .9},
            label: {show: false},
        }] : [];
        var replayPriceMarkLineData = replayIndex >= 0 ? [{
            xAxis: replayTime,
            lineStyle: {color: replayCursorColor, width: 1.4, type: 'dashed', opacity: .9},
            label: {show: true, formatter: replayTime, position: 'insideEndTop',
                color: replayCursorColor, fontSize: 11},
        }] : [];
        var replayMarkPointData = replayIndex >= 0 && replayPrice != null ? [{
            name: '回放时刻', coord: [replayTime, replayPrice],
            symbol: 'triangle', symbolRotate: 180, symbolSize: [14, 10],
            itemStyle: {color: replayCursorColor, borderColor: palette.surface, borderWidth: 1},
            label: {show: true, position: 'top', distance: 7,
                formatter: replayLabelText, color: replayCursorColor, fontSize: 12,
                fontWeight: 'bold', lineHeight: 16,
                backgroundColor: palette.surface, borderColor: replayCursorColor,
                borderWidth: 1, borderRadius: 2, padding: [2, 4]},
        }] : [];
        // 五个子图共用同一时间轴，但每个网格都保留自己的标题/图例空间。
        // 最后一层额外留出 X 轴刻度高度，避免 Gamma 图的刻度被容器裁掉。
        var grids = [
            {left: 58, right: 76, top: scale(30), height: scale(220)},
            {left: 58, right: 64, top: scale(270), height: scale(82)},
            {left: 58, right: 64, top: scale(370), height: scale(82)},
            {left: 58, right: 64, top: scale(470), height: scale(82)},
            {left: 58, right: 64, top: scale(570), height: scale(90)},
        ];
        var legend = function (name, top) {
            return {
                left: 'center', top: scale(top),
                data: [{name: name, icon: 'circle'}],
                itemWidth: 10, itemHeight: 10,
                selectedMode: false,
                textStyle: {color: palette.muted, fontSize: 12},
            };
        };
        return {
            animation: false, backgroundColor: palette.surface,
            grid: grids,
            axisPointer: {link: [{xAxisIndex: [0, 1, 2, 3, 4]}]},
            tooltip: {trigger: 'axis', confine: true, transitionDuration: 0,
                axisPointer: {type: 'cross'}, formatter: function (params) {
                params = Array.isArray(params) ? params : [params];
                var index = params.length ? params[0].dataIndex : -1;
                var point = index >= 0 ? points[index] : null;
                if (!point) return '';
                var change = changes[index];
                var changeColor = change == null ? palette.muted
                    : (change >= 0 ? palette.up : palette.down);
                var changeText = change == null ? '—'
                    : (change >= 0 ? '+' : '') + (change * 100).toFixed(2) + '%';
                var line = function (label, value) {
                    return '<div><span style="color:' + palette.muted + '">' + label
                        + '</span> ' + value + '</div>';
                };
                var html = '<div class="us-market-option-intraday-tooltip"><strong>'
                    + escapeHtml(point.display_time || '') + '</strong>'
                    + line('价格', '<b>' + escapeHtml(fixed(prices[index])) + '</b>')
                    + line('涨跌幅', '<b style="color:' + changeColor + '">'
                        + escapeHtml(changeText) + '</b>')
                    + line('分钟量', escapeHtml(money(point.volume_m)))
                    + line('分钟成交额', escapeHtml(money(point.turnover_m)));
                if (iv[index] != null) html += line('IV', fixed(iv[index], 2) + '%');
                if (delta[index] != null) html += line('Delta', fixed(delta[index], 2) + '%');
                if (gamma[index] != null) html += line('Gamma', fixed(gamma[index], 4));
                return html + '</div>';
            }},
            xAxis: [{type: 'category', data: times, boundaryGap: false,
                axisLabel: {show: false}, axisLine: {lineStyle: {color: palette.grid}},
                axisTick: {show: false}},
                {type: 'category', gridIndex: 1, data: times, boundaryGap: true,
                    axisLabel: {color: palette.muted, interval: 29, hideOverlap: true},
                    axisLine: {lineStyle: {color: palette.grid}}, axisTick: {show: false}},
                {type: 'category', gridIndex: 2, data: times, boundaryGap: false,
                    axisLabel: {show: false}, axisLine: {lineStyle: {color: palette.grid}}, axisTick: {show: false}},
                {type: 'category', gridIndex: 3, data: times, boundaryGap: false,
                    axisLabel: {show: false}, axisLine: {lineStyle: {color: palette.grid}}, axisTick: {show: false}},
                {type: 'category', gridIndex: 4, data: times, boundaryGap: false,
                    axisLabel: {show: true, color: palette.muted, interval: 29, hideOverlap: true},
                    axisLine: {lineStyle: {color: palette.grid}}, axisTick: {show: false}}],
            yAxis: [{type: 'value', scale: true, splitNumber: 4,
                min: priceMin, max: priceMax,
                axisLabel: {color: palette.muted}, splitLine: {lineStyle: {color: palette.grid, type: 'dashed'}}},
                {type: 'value', gridIndex: 1, scale: true, splitNumber: 2,
                    axisLabel: {color: palette.muted}, splitLine: {show: false}},
                {type: 'value', gridIndex: 2, scale: true, splitNumber: 2,
                    axisLabel: {color: palette.muted, formatter: '{value}%'}, splitLine: {show: false}},
                {type: 'value', gridIndex: 3, scale: true, splitNumber: 2,
                    axisLabel: {color: palette.muted, formatter: '{value}%'}, splitLine: {show: false}},
                {type: 'value', gridIndex: 4, scale: true, splitNumber: 2,
                    axisLabel: {color: palette.muted}, splitLine: {show: false}},
                {type: 'value', gridIndex: 0, position: 'right', scale: true,
                    show: changeAxisMin != null && changeAxisMax != null,
                    min: changeAxisMin, max: changeAxisMax, splitNumber: 4,
                    axisLabel: {color: palette.muted, formatter: function (value) {
                        var number = Number(value);
                        if (!isFinite(number)) return '—';
                        return (number > 0 ? '+' : '') + number.toFixed(2) + '%';
                    }},
                    axisLine: {show: false}, axisTick: {show: false},
                    splitLine: {show: false}}],
            legend: [legend('期权价格', 34), legend('分钟量', 274), legend('IV', 374),
                legend('Delta', 474), legend('Gamma', 574)],
            series: [{name: '期权价格', type: 'line', data: prices, showSymbol: false,
                connectNulls: true, lineStyle: {color: palette.ink, width: 1.7},
                areaStyle: {color: palette.soft, opacity: .25},
                markLine: {silent: true, symbol: 'none', data: (preClose == null ? [] : [{
                    yAxis: preClose, label: {show: true, formatter: '昨收'},
                }]).concat(replayPriceMarkLineData)},
                markPoint: {silent: true, data: replayMarkPointData}},
                {name: '分钟量', type: 'bar', xAxisIndex: 1, yAxisIndex: 1,
                    data: points.map(function (bar) {
                        return {value: numberOrNull(bar.volume_m) || 0,
                            itemStyle: {color: preClose != null && numberOrNull(bar.close_m) < preClose
                                ? palette.down : palette.up, opacity: .55}};
                    }), barMaxWidth: 7,
                    markLine: {silent: true, symbol: 'none', data: replayMarkLineData}},
                {name: 'IV', type: 'line', xAxisIndex: 2, yAxisIndex: 2,
                    data: iv, showSymbol: false, connectNulls: false,
                    lineStyle: {color: color('ORANGE_HEAVY'), width: 1.5},
                    markLine: {silent: true, symbol: 'none', data: replayMarkLineData}},
                {name: 'Delta', type: 'line', xAxisIndex: 3, yAxisIndex: 3,
                    data: delta, showSymbol: false, connectNulls: false,
                    lineStyle: {color: color('BLUE_HEAVY'), width: 1.5},
                    markLine: {silent: true, symbol: 'none', data: replayMarkLineData}},
                {name: 'Gamma', type: 'line', xAxisIndex: 4, yAxisIndex: 4,
                    data: gamma, showSymbol: false, connectNulls: false,
                    lineStyle: {color: color('PURPLE_HEAVY'), width: 1.5},
                    markLine: {silent: true, symbol: 'none', data: replayMarkLineData}}],
        };
    }

    /**
     * 十字线在左右纵轴上的小标签（2026-10-08 晚用户提）：价格保留两位小数；高于昨收红底、低于绿底、持平灰底，白字。
     * axisPointer 的标签底色不能按数值传函数，所以整块标签设透明，底色放在富文本片段上。
     */
    function stockPointerLabel(formatValue, preClose) {
        var box = function (name) {
            return {color: color('WHITE'), backgroundColor: color(name), padding: [3, 5], borderRadius: 2};
        };
        return {
            backgroundColor: 'transparent', padding: 0, shadowBlur: 0,
            rich: {up: box('RED_8'), down: box('GREEN_8'), flat: box('GREY_PURPLE_8')},
            formatter: function (params) {
                var price = Number(params.value);
                var tone = preClose == null || !isFinite(price) || price === preClose ? 'flat'
                    : price > preClose ? 'up' : 'down';
                return '{' + tone + '|' + formatValue(price) + '}';
            },
        };
    }

    function addStockChangeAxis(option, preClose) {
        var priceAxis = option.yAxis[0];
        priceAxis.position = 'left';
        preClose = numberOrNull(preClose);
        if (preClose != null && preClose <= 0) preClose = null;
        priceAxis.axisPointer = Object.assign({}, priceAxis.axisPointer, {
            label: stockPointerLabel(function (price) { return isFinite(price) ? price.toFixed(2) : '—'; }, preClose),
        });
        if (preClose == null) return;
        var formatChange = function (price) {
            var change = (Number(price) / preClose - 1) * 100;
            if (!isFinite(change)) return '—';
            // 分时振幅常在几个百分点内，取整会出现重复刻度；10% 以内保留一位小数。
            var rounded = Math.abs(change) < 10 ? Math.round(change * 10) / 10 : Math.round(change);
            if (rounded === 0) rounded = 0;
            return (rounded > 0 ? '+' : '') + rounded + '%';
        };
        var axisIndex = option.yAxis.length;
        // 两轴共用价格数值域，右侧仅换算标签，缩放后仍逐刻度对应。
        option.yAxis.push(Object.assign({}, priceAxis, {
            gridIndex: 0, position: 'right',
            axisLabel: Object.assign({}, priceAxis.axisLabel, {
                formatter: formatChange, fontSize: 14,
                color: function (price) {
                    var change = Number(price) - preClose;
                    return color(change > 0 ? 'RED_8' : change < 0 ? 'GREEN_8' : 'GREY_PURPLE_8');
                },
            }),
            axisPointer: {label: stockPointerLabel(formatChange, preClose)},
            splitLine: {show: false},
        }));
        // 隐形系列只让 ECharts 按同一批可见数据自动计算右轴范围；不参与交互。
        // K 线复制蜡烛，分时复制价格线，两轴的数据范围才完全一致。
        var mirror = {
            name: '涨跌幅刻度', type: option.series[0].type, xAxisIndex: 0, yAxisIndex: axisIndex,
            data: option.series[0].data, silent: true,
            itemStyle: {opacity: 0}, emphasis: {disabled: true},
            tooltip: {show: false}, animation: false,
        };
        if (mirror.type === 'line') {
            mirror.showSymbol = false;
            mirror.connectNulls = option.series[0].connectNulls;
            mirror.lineStyle = {opacity: 0};
        }
        option.series.push(mirror);
    }

    function buildStockDailyOption(payload, chartHeight) {
        payload = payload || {};
        var option = root.StockMarketCharts.buildDailyOption(payload);
        chartHeight = Math.max(260, Number(chartHeight) || DEFAULT_STOCK_HEIGHTS.daily);
        var drawableHeight = Math.max(190, chartHeight - 78);
        var klineHeight = Math.round(drawableHeight * 0.72);
        var volumeHeight = drawableHeight - klineHeight - 12;
        var volumeTop = 28 + klineHeight + 12;
        option.animation = false;
        option.grid = [
            {left: 50, right: 52, top: 28, height: klineHeight},
            {left: 50, right: 52, top: volumeTop, height: volumeHeight},
        ];
        (option.xAxis || []).forEach(function (axis, index) {
            axis.gridIndex = index;
            axis.axisLabel = Object.assign({}, axis.axisLabel || {}, {
                show: index === 1, color: color('GREY_PURPLE_8'),
                formatter: dateLabel, hideOverlap: true,
            });
        });
        (option.yAxis || []).forEach(function (axis, index) { axis.gridIndex = index; });
        var targetBar = (payload.daily && payload.daily.bars || []).find(function (bar) {
            return bar.trade_date === payload.target_trade_date;
        });
        addStockChangeAxis(option, targetBar && targetBar.last_close);
        option.axisPointer = {link: [{xAxisIndex: [0, 1]}]};
        (option.dataZoom || []).forEach(function (zoom) { zoom.xAxisIndex = [0, 1]; });
        option.tooltip = Object.assign({}, option.tooltip, {
            formatter: buildStockDailyTooltip(payload),
        });
        var neutralLegend = color('GREY_PURPLE_8');
        option.legend = {
            top: 2,
            left: 'center',
            selectedMode: false,
            itemWidth: 13,
            itemHeight: 13,
            data: [
                {name: '日K', icon: DAILY_LEGEND_ICONS.candle},
                {name: '成交量', icon: DAILY_LEGEND_ICONS.volume},
            ],
            itemStyle: {color: neutralLegend, borderColor: neutralLegend},
            formatter: function (name) {
                return name === '日K' ? '日K · 涨红跌绿' : '成交量 · 随K涨跌';
            },
            textStyle: {color: neutralLegend, fontSize: 12},
        };
        return option;
    }

    function buildDailyTurnoverOption(payload) {
        payload = payload || {};
        var full = buildOption(payload);
        var selected = (full.series || []).filter(function (series) {
            return ['Call总额', 'Put总额'].indexOf(series.name) >= 0;
        }).map(function (series) {
            var copy = Object.assign({}, series);
            copy.xAxisIndex = 0;
            copy.yAxisIndex = 0;
            return copy;
        });
        return {
            animation: false,
            backgroundColor: full.backgroundColor,
            tooltip: Object.assign({}, full.tooltip, {
                formatter: buildDailyTurnoverTooltip(payload),
            }),
            axisPointer: {link: [{xAxisIndex: [0]}]},
            grid: [{left: 58, right: 58, top: 42, bottom: 42}],
            xAxis: [Object.assign({}, full.xAxis[2], {gridIndex: 0,
                axisLabel: Object.assign({}, full.xAxis[2].axisLabel,
                    {show: true, rotate: 0, hideOverlap: true})})],
            yAxis: [Object.assign({}, full.yAxis[2], {gridIndex: 0})],
            dataZoom: (full.dataZoom || []).map(function (zoom) {
                return Object.assign({}, zoom, {xAxisIndex: [0]});
            }),
            legend: {top: 8, left: 'center', data: ['Call总额', 'Put总额'],
                textStyle: {color: color('GREY_PURPLE_8'), fontSize: 12}},
            series: selected,
        };
    }

    function buildDailyIvOption(payload) {
        payload = payload || {};
        var full = buildOption(payload);
        var names = ['ATM Call IV', 'ATM Put IV'];
        var selected = (full.series || []).filter(function (series) {
            return names.indexOf(series.name) >= 0;
        }).map(function (series) {
            return Object.assign({}, series, {xAxisIndex: 0, yAxisIndex: 0});
        });
        return {
            animation: false,
            backgroundColor: full.backgroundColor,
            tooltip: Object.assign({}, full.tooltip, {
                formatter: buildDailyIvTooltip(payload),
            }),
            axisPointer: {link: [{xAxisIndex: [0]}]},
            grid: [{left: 58, right: 58, top: 48, bottom: 42}],
            xAxis: [Object.assign({}, full.xAxis[3], {gridIndex: 0,
                axisLabel: Object.assign({}, full.xAxis[3].axisLabel,
                    {show: true, rotate: 0, hideOverlap: true})})],
            yAxis: [Object.assign({}, full.yAxis[3], {gridIndex: 0})],
            dataZoom: (full.dataZoom || []).map(function (zoom) {
                return Object.assign({}, zoom, {xAxisIndex: [0]});
            }),
            legend: {
                top: 10,
                left: 'center',
                itemWidth: 10,
                itemHeight: 10,
                data: names.map(function (name) { return {name: name, icon: 'circle'}; }),
                textStyle: {color: color('GREY_PURPLE_8'), fontSize: 12},
            },
            series: selected,
        };
    }

    /** 分时价格线上标最高、最低点相对昨收的涨跌幅，红涨绿跌。 */
    function intradayExtremeMarks(times, prices, preClose) {
        if (preClose == null || preClose <= 0) return [];
        var high = -1;
        var low = -1;
        prices.forEach(function (price, index) {
            if (price == null) return;
            if (high < 0 || price > prices[high]) high = index;
            if (low < 0 || price < prices[low]) low = index;
        });
        if (high < 0) return [];
        var mark = function (index, position) {
            var change = prices[index] / preClose - 1;
            var tone = color(change > 0 ? 'RED_8' : change < 0 ? 'GREEN_8' : 'GREY_PURPLE_8');
            return {
                name: position === 'top' ? '最高' : '最低', coord: [times[index], prices[index]],
                symbol: 'circle', symbolSize: 6, itemStyle: {color: tone},
                label: {show: true, position: position, distance: 6, color: tone,
                    fontWeight: 'bold', fontSize: 13,
                    formatter: (change > 0 ? '+' : '') + (change * 100).toFixed(2) + '%'},
            };
        };
        return high === low ? [mark(high, 'top')] : [mark(high, 'top'), mark(low, 'bottom')];
    }

    /**
     * 正股分时：价格线 + 分时均价线（橙，累计成交额 ÷ 累计成交量）+ 分钟量，左价格右涨跌幅。
     * chartHeight 不传时沿用个股弹窗的固定尺寸；回放游标存在且不显示全部时，游标之后留空。
     */
    function buildStockIntradayOption(payload, chartHeight, replayMinute, showAll, signalMarks) {
        payload = payload || {};
        var rows = Array.isArray(payload.minutes) ? payload.minutes : [];
        var byTime = Object.create(null);
        rows.forEach(function (row) {
            var time = intradayTime(row.minute_point || row.query_time_point);
            if (time) byTime[time] = row;
        });
        var times = intradaySessionTimes();
        var cursor = replayMinute && !showAll ? intradayTime(replayMinute) : '';
        var points = times.map(function (time) {
            return cursor && time > cursor ? {} : byTime[time] || {};
        });
        var prices = points.map(function (row) { return numberOrNull(row.price); });
        var vwaps = points.map(function (row) { return numberOrNull(row.vwap); });
        var volumes = points.map(function (row) { return numberOrNull(row.volume) || 0; });
        var hasVwap = vwaps.some(function (value) { return value != null; });
        var preClose = numberOrNull(payload.pre_close);
        // AI 盯盘信号落在信号那一分钟（分时是逐分钟的，不用像 K 线那样找收线的那根）。
        var signalByTime = Object.create(null);
        (Array.isArray(signalMarks) ? signalMarks : []).forEach(function (mark) {
            var time = intradayTime(mark && mark.time);
            if (time) (signalByTime[time] = signalByTime[time] || []).push(mark);
        });
        var palette = root.StockMarketCharts && root.StockMarketCharts.buildPalette
            ? root.StockMarketCharts.buildPalette() : {
                surface: color('WHITE'), grid: color('GREY_3'), ink: color('BLACK'),
                muted: color('GREY_PURPLE_8'), up: color('RED_8'), down: color('GREEN_8'),
            };
        var height = numberOrNull(chartHeight);
        var priceHeight = height ? Math.max(140, Math.round((height - 72) * 0.74)) : 210;
        var volumeTop = 28 + priceHeight + 16;
        var volumeHeight = height ? Math.max(40, height - volumeTop - 28) : 72;
        var option = {
            animation: false, backgroundColor: palette.surface,
            tooltip: {trigger: 'axis', confine: true, transitionDuration: 0,
                // 十字线（2026-10-08 晚用户提）：与 5 分钟 K 同样带水平线，左右纵轴各显示价格 / 涨跌幅。
                axisPointer: {type: 'cross', snap: true,
                    crossStyle: {color: palette.muted, type: 'dashed'}, lineStyle: {color: palette.muted, type: 'dashed'}},
                formatter: function (params) {
                    params = Array.isArray(params) ? params : [params];
                    var index = params.length ? params[0].dataIndex : -1;
                    var row = index >= 0 ? points[index] : null;
                    var price = index >= 0 ? prices[index] : null;
                    var vwap = index >= 0 ? vwaps[index] : null;
                    var change = price == null || !preClose ? null : price / preClose - 1;
                    return '<strong>' + escapeHtml(times[index] || '') + '</strong>'
                        + '<br>价格：' + escapeHtml(fixed(price))
                        + '<br>涨跌幅：' + escapeHtml(change == null ? '—'
                            : (change >= 0 ? '+' : '') + (change * 100).toFixed(2) + '%')
                        + (hasVwap ? '<br>均价：' + escapeHtml(fixed(vwap))
                            + (price != null && vwap ? '（偏离 ' + (price >= vwap ? '+' : '')
                                + escapeHtml(pct(price / vwap - 1)) + '）' : '')
                            : '')
                        + '<br>分钟量：' + escapeHtml(money(row && row.volume))
                        + '<br>分钟成交额：' + escapeHtml(money(row && row.turnover))
                        + (signalByTime[times[index]] || []).map(aiSignalTooltipLine).join('');
                }},
            grid: [{left: 50, right: 52, top: 28, height: priceHeight},
                {left: 50, right: 52, top: volumeTop, height: volumeHeight}],
            axisPointer: {link: [{xAxisIndex: [0, 1]}]},
            xAxis: [{type: 'category', data: times, boundaryGap: false,
                axisLabel: {show: false}, axisTick: {show: false},
                axisLine: {lineStyle: {color: palette.grid}}},
                {type: 'category', gridIndex: 1, data: times, boundaryGap: true,
                    axisLabel: {color: palette.muted, interval: 59, hideOverlap: true},
                    axisTick: {show: false}, axisLine: {lineStyle: {color: palette.grid}}}],
            yAxis: [{type: 'value', scale: true, splitNumber: 4,
                axisLabel: {color: palette.muted},
                splitLine: {lineStyle: {color: palette.grid, type: 'dashed'}}},
                {type: 'value', gridIndex: 1, scale: true, splitNumber: 2,
                    axisLabel: {color: palette.muted}, splitLine: {show: false}}],
            legend: {top: 2, right: 52, data: ['正股价格'].concat(hasVwap ? ['均价'] : []).concat(['分钟量']),
                textStyle: {color: palette.muted, fontSize: 12}},
            series: [{name: '正股价格', type: 'line', data: prices, showSymbol: false,
                connectNulls: true, lineStyle: {color: color('BLUE_HEAVY'), width: 1.7},
                itemStyle: {color: color('BLUE_HEAVY')},
                markLine: {silent: true, symbol: 'none', data: preClose == null ? []
                    : [{yAxis: preClose, label: {show: true, formatter: '昨收'}}]},
                markPoint: {silent: true, data: intradayExtremeMarks(times, prices, preClose).concat(
                    Object.keys(signalByTime).reduce(function (out, time) {
                        var index = times.indexOf(time);
                        if (index < 0 || prices[index] == null) return out;
                        return out.concat(signalByTime[time].map(function (mark) {
                            return aiSignalArrow(mark, [time, prices[index]], 14);
                        }));
                    }, []))}},
                {name: '分钟量', type: 'bar', xAxisIndex: 1, yAxisIndex: 1,
                    data: volumes, barMaxWidth: 7,
                    itemStyle: {color: color('GREY_PURPLE_8'), opacity: .5}}],
        };
        if (hasVwap) {
            option.series.push({name: '均价', type: 'line', data: vwaps, showSymbol: false,
                connectNulls: true, lineStyle: {color: color('ORANGE_HEAVY'), width: 1.3},
                itemStyle: {color: color('ORANGE_HEAVY')}, z: 3});
            // 左右两轴各自自动取范围时只看价格线，均价略出价格范围会被裁掉；这里按两条线统一定范围。
            var values = prices.concat(vwaps).filter(function (value) { return value != null; });
            if (values.length) {
                var low = Math.min.apply(null, values);
                var high = Math.max.apply(null, values);
                var pad = Math.max((high - low) * 0.05, high * 0.001);
                option.yAxis[0].min = +(low - pad).toFixed(4);
                option.yAxis[0].max = +(high + pad).toFixed(4);
            }
        }
        // 与 5 分钟K 同一套双轴：左价格、右相对昨收的涨跌幅。
        addStockChangeAxis(option, preClose);
        return option;
    }

    function aggregateStockIntraday(payload, interval, replayMinute, showAllBars) {
        payload = payload || {};
        var step = interval === '15m' ? 15 : 5;
        var preClose = numberOrNull(payload.pre_close);
        var cursor = replayMinute ? intradayTime(replayMinute) : '';
        // 仅消费后台落库的富途原生 OHLC。旧 minutes 快照不能还原真实高低价。
        var rows = payload.interval === interval && Array.isArray(payload.bars) ? payload.bars : [];
        var bars = rows.filter(function (row) {
            var time = intradayTime(row.time_key);
            var parts = time.split(':');
            var endMinute = parts.length === 2
                ? Number(parts[0]) * 60 + Number(parts[1]) : NaN;
            var cursorParts = cursor.split(':');
            var cursorMinute = cursorParts.length === 2
                ? Number(cursorParts[0]) * 60 + Number(cursorParts[1]) : NaN;
            var started = isFinite(endMinute) && isFinite(cursorMinute)
                // 游标落在整点时，显示刚结束的 K，不提前展示下一根刚开槽的 K。
                ? endMinute - step < cursorMinute : false;
            return /^\d{2}:\d{2}$/.test(time)
                && ['open', 'high', 'low', 'close'].every(function (key) {
                    return numberOrNull(row[key]) != null;
                }) && (showAllBars || !cursor || started);
        }).map(function (row) {
            var label = intradayTime(row.time_key);
            var parts = label.split(':');
            var start = Number(parts[0]) * 60 + Number(parts[1]) - step;
            return {
                trade_date: label, interval_time: label,
                open: row.open, high: row.high, low: row.low, close: row.close,
                volume: row.volume, turnover: row.turnover, is_final: row.is_final,
                last_close: preClose,
                pct_chg: row.open > 0 ? row.close / row.open - 1 : null,
                amplitude: row.low > 0 ? row.high / row.low - 1 : null,
                _first_minute: String(Math.floor(start / 60)).padStart(2, '0') + ':'
                    + String(start % 60).padStart(2, '0'), _last_minute: label,
            };
        });
        return {bars: bars, preClose: preClose, step: step};
    }

    /**
     * 形态标记（后端 trend_marks：每段 5m 形态、每段 15×N 第一次成立的那根 K 的结束时间，``period`` 区分）。
     * 15m 图落到包含该时刻的 15m 蜡烛，5m 图落到同一结束时刻的 5m 蜡烛；回放时只显示游标前已收盘的标记。
     */
    function stockTrendMarks(payload, interval, bars, replayMinute, showAllBars) {
        var marks = Array.isArray(payload && payload.trend_marks) ? payload.trend_marks : [];
        var cursor = replayMinute ? intradayTime(replayMinute) : '';
        var toMinute = function (text) {
            var parts = String(text || '').split(':');
            return parts.length === 2 ? Number(parts[0]) * 60 + Number(parts[1]) : NaN;
        };
        var cursorMinute = toMinute(cursor);
        var byLabel = Object.create(null);
        bars.forEach(function (bar) { if (bar) byLabel[bar.trade_date] = bar; });
        return marks.map(function (mark) {
            var minute = toMinute(mark && mark.time);
            if (!isFinite(minute)) return null;
            if (cursor && !showAllBars && isFinite(cursorMinute) && minute > cursorMinute) return null;
            var labelMinute = interval === '15m'
                ? 570 + Math.ceil((minute - 570) / 15) * 15 : minute;
            var label = String(Math.floor(labelMinute / 60)).padStart(2, '0') + ':'
                + String(labelMinute % 60).padStart(2, '0');
            var bar = byLabel[label];
            if (!bar) return null;
            var kind = String(mark.kind || '');
            // 碎步、阶梯、15×N 单根小，提示里写整段累计幅度；标签与主表「形态」列同一套。
            var useSum = /^(stair|step|15x)/.test(kind) && mark.sum_pct != null;
            var pctValue = Number(useSum ? mark.sum_pct : mark.max_pct) * 100;
            var style = root.UsMarketRealtimeStyle;
            return {
                label: label, bar: bar, dir: Number(mark.dir), period: mark.period === '15m' ? '15m' : '5m',
                text: (style && style.trendKindLabel ? style.trendKindLabel(kind) : kind.replace('x', '×'))
                    + (isFinite(pctValue) ? '(' + pctValue.toFixed(1) + '%)' : '')
                    + ' · ' + mark.time + ' 收线',
            };
        }).filter(Boolean);
    }

    /** 形态标记配色：5m 形态橘色，15×N 紫色（2026-10-08 用户定，紫色系区分 15 分钟）。 */
    function trendMarkColor(mark) {
        return mark && mark.period === '15m' ? 'PURPLE_HEAVY' : 'ORANGE_HEAVY';
    }

    /** AI 盯盘信号箭头的颜色：品红（2026-10-08 晚用户定；橘色已是 5 分钟形态、紫色是 15 分钟形态、蓝色是回放游标）。 */
    var AI_SIGNAL_COLOR = 'PINK_HEAVY';

    /**
     * AI 盯盘信号时刻（2026-10-08，核心期权点盯盘条或信号卡片时由宿主 setSignalMarks 传入）落到哪根 K：
     * 按「不晚于该时刻收线的那根」落位，如 09:43 落在 09:45 那根 5m K、09:46 落在 10:00 那根 15m K。
     * 返回 [{label, mark}]，mark 原样带回（time / dir / text）。
     */
    function stockSignalSlots(marks, interval) {
        var step = interval === '15m' ? 15 : 5;
        return (Array.isArray(marks) ? marks : []).map(function (mark) {
            var parts = String(mark && mark.time || '').split(':');
            var minute = Number(parts[0]) * 60 + Number(parts[1]);
            if (!isFinite(minute)) return null;
            var slot = 570 + Math.max(step, Math.ceil((minute - 570) / step) * step);
            var label = String(Math.floor(slot / 60)).padStart(2, '0') + ':' + String(slot % 60).padStart(2, '0');
            return {label: label, mark: mark};
        }).filter(Boolean);
    }

    /** 悬停提示里的一行：「AI 盯盘信号时刻 09:43 · 多 · 重点 · 形态」，品红加粗。标记来自别处（如「盘面解读」卡片）时用它的 source 作开头。 */
    function aiSignalTooltipLine(mark) {
        return '<br><span style="color:' + color(AI_SIGNAL_COLOR) + ';font-weight:700">'
            + escapeHtml(mark.source ? mark.source + ' ' : 'AI 盯盘信号时刻 ')
            + escapeHtml(mark.time || '') + (mark.text ? ' · ' + escapeHtml(mark.text) : '') + '</span>';
    }

    /**
     * 品红箭头（替代原来的紫色竖虚线）：做多信号标在 K 线 / 价格下方、箭头朝上，做空标在上方、箭头朝下。
     * coord 由调用方给（K 线用这根的低点 / 高点，分时用这一分钟的价格）；offset 为离锚点的像素距离。
     */
    function aiSignalArrow(mark, coord, offset) {
        var up = mark.dir !== '空';
        return {
            name: 'AI盯盘信号', coord: coord,
            symbol: 'arrow', symbolRotate: up ? 0 : 180, symbolSize: [12, 16],
            symbolOffset: [0, up ? offset : -offset],
            itemStyle: {color: color(AI_SIGNAL_COLOR), borderColor: color('WHITE'), borderWidth: 1},
            label: {show: false},
        };
    }

    function buildStockIntervalOption(payload, interval, chartHeight, replayMinute, showAllBars, signalMarks) {
        payload = payload || {};
        var aggregate = aggregateStockIntraday(payload, interval, replayMinute, showAllBars);
        var byTime = Object.create(null);
        aggregate.bars.forEach(function (bar) { byTime[bar.interval_time] = bar; });
        // 横轴占满当天交易时段；空槽只用于定位，不能合成 OHLC 或成交量。
        // expected_count 来自后台交易日历，半日市相应缩短到实际收盘。
        var periodCount = numberOrNull(payload.expected_count);
        if (!Number.isInteger(periodCount) || periodCount <= 0
                || periodCount * aggregate.step > 390) {
            periodCount = 390 / aggregate.step;
        }
        // 15m K 使用 5m 的日内槽位作为横轴占位，避免三倍宽的蜡烛间距。
        var axisStep = 5;
        var count = interval === '15m' ? periodCount * 3 : periodCount;
        var times = [];
        for (var slot = 0; slot <= count; slot += 1) {
            var minute = 9 * 60 + 30 + slot * axisStep;
            times.push(String(Math.floor(minute / 60)).padStart(2, '0') + ':'
                + String(minute % 60).padStart(2, '0'));
        }
        var bars = times.map(function (time) { return byTime[time] || null; });
        var chartPayload = {daily: {bars: bars.map(function (bar, index) {
            return bar || {trade_date: times[index], open: null, high: null,
                low: null, close: null, volume: null};
        }), initial_start_index: 0,
            initial_end_index: Math.max(0, bars.length - 1)},
            target_trade_date: null};
        var option = root.StockMarketCharts.buildDailyOption(chartPayload);
        chartHeight = Math.max(260, Number(chartHeight) || DEFAULT_STOCK_HEIGHTS.daily);
        var drawableHeight = Math.max(190, chartHeight - 78);
        var klineHeight = Math.round(drawableHeight * 0.72);
        var volumeHeight = drawableHeight - klineHeight - 12;
        var volumeTop = 28 + klineHeight + 12;
        option.animation = false;
        option.grid = [{left: 50, right: 52, top: 28, height: klineHeight},
            {left: 50, right: 52, top: volumeTop, height: volumeHeight}];
        option.xAxis.forEach(function (axis, index) {
            axis.id = ['us-stock-intraday', payload.stock_code, payload.trade_date,
                interval, index].join(':');
            axis.gridIndex = index;
            axis.min = 0;
            axis.max = times.length - 1;
            axis.axisLabel = Object.assign({}, axis.axisLabel || {}, {
                show: index === 1, color: color('GREY_PURPLE_8'),
                formatter: function (value) { return String(value || ''); },
                hideOverlap: true, showMinLabel: true, showMaxLabel: true,
            });
        });
        option.yAxis.forEach(function (axis, index) { axis.gridIndex = index; });
        addStockChangeAxis(option, aggregate.preClose);
        option.axisPointer = {link: [{xAxisIndex: [0, 1]}]};
        option.dataZoom.forEach(function (zoom) { zoom.xAxisIndex = [0, 1]; });
        option.tooltip = Object.assign({}, option.tooltip, {
            formatter: function (params) {
                params = Array.isArray(params) ? params : [params];
                var bar = bars[params.length ? params[0].dataIndex : -1];
                if (!bar) return '';
                var target = replayMinute && bar._first_minute <= intradayTime(replayMinute)
                    && intradayTime(replayMinute) <= bar._last_minute ? ' · 回放时刻' : '';
                return '<strong>' + escapeHtml(bar.interval_time + target) + '</strong>'
                    + '<br>常规盘 · 前复权' + (bar.is_final ? '' : ' · 本根更新中')
                    + '<br>开 / 高：' + escapeHtml(fixed(bar.open)) + ' / ' + escapeHtml(fixed(bar.high))
                    + '<br>低 / 收：' + escapeHtml(fixed(bar.low)) + ' / ' + escapeHtml(fixed(bar.close))
                    + '<br>本根涨跌幅：' + coloredPctValue(bar.pct_chg)
                    + '<br>振幅：' + escapeHtml(pct(bar.amplitude))
                    + '<br>本根成交量：' + escapeHtml(money(bar.volume))
                    + '<br>本根成交额：' + escapeHtml(money(bar.turnover))
                    + (trendByLabel[bar.trade_date] || []).map(function (mark) {
                        return '<br><span style="color:' + color(trendMarkColor(mark)) + ';font-weight:700">'
                            + (mark.period === '15m' ? '15分钟形态成立：' : '形态成立：')
                            + escapeHtml(mark.text) + '</span>';
                    }).join('')
                    + (signalByLabel[bar.trade_date] || []).map(aiSignalTooltipLine).join('');
            },
        });
        var trendMarks = stockTrendMarks(payload, interval, bars, replayMinute, showAllBars);
        var signalSlots = stockSignalSlots(signalMarks, interval);
        var signalByLabel = Object.create(null);
        signalSlots.forEach(function (slot) { (signalByLabel[slot.label] = signalByLabel[slot.label] || []).push(slot.mark); });
        var trendByLabel = Object.create(null);
        trendMarks.forEach(function (mark) { (trendByLabel[mark.label] = trendByLabel[mark.label] || []).push(mark); });
        var replayTime = replayMinute ? intradayTime(replayMinute) : '';
        var replayIndex = -1;
        bars.some(function (bar, index) {
            if (bar && bar._first_minute <= replayTime && replayTime <= bar._last_minute) {
                replayIndex = index; return true;
            }
            return false;
        });
        if (replayIndex >= 0) {
            var replayBar = bars[replayIndex];
            option.series[0].markPoint = {silent: true, data: [{
                name: '回放时刻', coord: [replayBar.trade_date, replayBar.high],
                symbol: 'triangle', symbolRotate: 180, symbolSize: [14, 10],
                // markPoint 锚点在 K 线高点；上移半个三角形高度再留 10px 空隙。
                symbolOffset: [0, -15],
                itemStyle: {color: color('BLUE_HEAVY')},
                label: {show: true, position: 'right', distance: 10, formatter: replayTime,
                    color: color('BLUE_HEAVY'), fontWeight: 'bold'},
            }]};
        }
        if (trendMarks.length) {
            var markData = (option.series[0].markPoint && option.series[0].markPoint.data) || [];
            option.series[0].markPoint = {silent: true, data: markData.concat(trendMarks.map(function (mark) {
                var up = mark.dir > 0;
                // 连阳标在蜡烛下方朝上，连阴标在上方朝下；5m 形态橘色、15×N 紫色（2026-10-08），
                // 与回放时刻的蓝色区分。同一根上两种都有时 15×N 再往外错开一个三角形。
                var offset = mark.period === '15m' ? 22 : 12;
                return {
                    name: mark.period === '15m' ? '15分钟形态' : '形态',
                    coord: [mark.label, up ? mark.bar.low : mark.bar.high],
                    symbol: 'triangle', symbolRotate: up ? 0 : 180, symbolSize: [10, 8],
                    symbolOffset: [0, up ? offset : -offset],
                    itemStyle: {color: color(trendMarkColor(mark))}, label: {show: false},
                };
            }))};
        }
        signalSlots.forEach(function (slot) {
            var bar = byTime[slot.label];
            if (!bar) return;
            var markData = (option.series[0].markPoint && option.series[0].markPoint.data) || [];
            // 形态三角离 K 线 12 / 22px，箭头放在更外侧，三种同时出现也不叠。
            option.series[0].markPoint = {silent: true, data: markData.concat([aiSignalArrow(slot.mark,
                [slot.label, slot.mark.dir === '空' ? bar.high : bar.low], 38)])};
        });
        option.legend = {top: 2, left: 'center', selectedMode: false,
            data: [{name: interval === '5m' ? '5分钟K' : '15分钟K', icon: DAILY_LEGEND_ICONS.candle},
                {name: '成交量', icon: DAILY_LEGEND_ICONS.volume}],
            textStyle: {color: color('GREY_PURPLE_8'), fontSize: 12}};
        option.series[0].name = interval === '5m' ? '5分钟K' : '15分钟K';
        // 15m 的一个真实蜡烛跨越三个 5m 横轴槽位，宽度按槽位比例给（240% = 三格的八成）：
        // 原来写死 38 像素，图宽调到 760 时三格不足 38 像素，相邻蜡烛叠在一起（2026-10-07）。
        option.series[0].barMaxWidth = interval === '15m' ? undefined : 16;
        option.series[0].barWidth = interval === '15m' ? '240%' : undefined;
        option.series[1].barMaxWidth = interval === '15m' ? 36 : 13;
        return option;
    }

    function loadNumber(key, fallback, minimum, maximum, choices, legacyKey) {
        var value = fallback;
        try {
            var stored = root.localStorage.getItem(key);
            if (stored == null && legacyKey) stored = root.localStorage.getItem(legacyKey);
            if (stored != null && stored !== '' && isFinite(Number(stored))) value = Number(stored);
        } catch (_) { /* noop */ }
        if (choices && choices.indexOf(value) < 0) return fallback;
        return Math.max(minimum, Math.min(maximum, value));
    }

    function saveNumber(key, value) {
        try { root.localStorage.setItem(key, String(value)); } catch (_) { /* noop */ }
    }

    function loadBoolean(key, fallback) {
        try {
            var stored = root.localStorage.getItem(key);
            if (stored === 'true') return true;
            if (stored === 'false') return false;
        } catch (_) { /* noop */ }
        return fallback;
    }

    function saveBoolean(key, value) {
        try { root.localStorage.setItem(key, value ? 'true' : 'false'); } catch (_) { /* noop */ }
    }

    function Controller(options) {
        options = options || {};
        this.stockSection = options.stockSection;
        this.contractSection = options.contractSection;
        this.dailyElement = options.dailyElement;
        this.turnoverElement = options.turnoverElement;
        this.ivElement = options.ivElement;
        // 分时图（2026-10-07 核心期权右侧「K线」Tab）：传了容器才启用，热门期权不传、行为不变。
        this.minuteElement = options.minuteElement || null;
        this.minuteTitleElement = options.minuteTitleElement || null;
        this.contractElement = options.contractElement;
        this.stockSettingsRoot = options.stockSettingsRoot;
        this.contractSettingsRoot = options.contractSettingsRoot;
        this.stockStatusElement = options.stockStatusElement;
        // 可选：把状态文字同步进一个帮助按钮（核心期权 K线视图把说明收进「i」，2026-10-07 用户要求）。
        this.stockStatusHelpElement = options.stockStatusHelpElement || null;
        this.contractStatusElement = options.contractStatusElement;
        this.dailyTitleElement = options.dailyTitleElement;
        this.turnoverTitleElement = options.turnoverTitleElement;
        this.ivTitleElement = options.ivTitleElement;
        this.stockPeriodRoot = options.stockPeriodRoot;
        this.getTradeDate = options.getTradeDate || function () { return '实时'; };
        this.stockHeights = {
            daily: loadNumber(STOCK_DAILY_HEIGHT_KEY, DEFAULT_STOCK_HEIGHTS.daily,
                260, 700, null, LEGACY_DAILY_HEIGHT_KEY),
            turnover: loadNumber(STOCK_TURNOVER_HEIGHT_KEY, DEFAULT_STOCK_HEIGHTS.turnover,
                220, 620, null, LEGACY_TURNOVER_HEIGHT_KEY),
            iv: loadNumber(STOCK_IV_HEIGHT_KEY, DEFAULT_STOCK_HEIGHTS.iv,
                220, 620, null, LEGACY_IV_HEIGHT_KEY),
        };
        if (this.minuteElement) {
            this.stockHeights.minute = loadNumber(STOCK_MINUTE_HEIGHT_KEY, DEFAULT_MINUTE_HEIGHT, 220, 620);
        }
        // 宽度可按宿主区分：核心期权右侧 K 线 Tab 用自己的存储键与更小的下限（默认 760，可调到 480）。
        this.widthKey = options.widthKey || STOCK_WIDTH_KEY;
        this.defaultWidth = options.defaultWidth || DEFAULT_STOCK_WIDTH;
        this.minWidth = options.minWidth || 900;
        this.stockWidth = loadNumber(this.widthKey, this.defaultWidth, this.minWidth, 1800, null,
            options.widthKey ? null : LEGACY_WIDTH_KEY);
        this.contractHeight = loadNumber(CONTRACT_HEIGHT_KEY, DEFAULT_CONTRACT_HEIGHT, 560, 1100);
        this.contractWidth = loadNumber(CONTRACT_WIDTH_KEY, DEFAULT_CONTRACT_WIDTH, 760, 1800);
        this.period = loadNumber(STOCK_PERIOD_KEY, DEFAULT_PERIOD,
            30, 1000, PERIODS, LEGACY_PERIOD_KEY);
        this.code = null;
        this.name = null;
        // 最近一次请求的标的名称。没有日 K 时保留旧标题，但数据稍后补齐
        // 后仍能恢复成这次请求的真实标的名。
        this._requestedName = null;
        this.contractCode = null;
        this.contractLabel = null;
        this.dailyPayload = null;
        this.stockIntradayPayload = null;
        this.stockInterval = '1d';
        this.showAllStockBars = loadBoolean(STOCK_SHOW_ALL_BARS_KEY, true);
        try {
            var savedInterval = root.localStorage.getItem(STOCK_INTERVAL_KEY);
            if (['1d', '5m', '15m'].indexOf(savedInterval) >= 0) this.stockInterval = savedInterval;
        } catch (_) { /* noop */ }
        this.contractPayload = null;
        this.replayMinute = null;
        this.stockRequestId = 0;
        this.contractRequestId = 0;
        this._liveContractDue = 0;
        this._liveContractPending = false;
        this.minutePayload = null;
        this.minuteRequestId = 0;
        this.charts = {minute: null, daily: null, turnover: null, iv: null, contract: null};
        this.stockChartGroup = 'us-market-option-stock-trend-'
            + (++stockChartGroupSequence);
        this.cache = new Map();
        this._onResize = this.resize.bind(this);
        root.addEventListener('resize', this._onResize);
        this._applySize();
        this._initStockChartToggles();
        this._createStockSettings();
        this._createContractSettings();
        this._initStockPeriodControl();
    }

    Controller.prototype._initStockPeriodControl = function () {
        var self = this;
        if (!this.stockPeriodRoot) return;
        var selected = this.stockPeriodRoot.querySelector('input[value="' + this.stockInterval + '"]');
        if (selected) selected.checked = true;
        this.stockPeriodRoot.addEventListener('change', function (event) {
            var input = event.target;
            // 热门期权与核心期权两组单选的 name 不同（同名会串成一组），监听已限定在本组内。
            if (!input || input.type !== 'radio') return;
            if (['1d', '5m', '15m'].indexOf(input.value) < 0) return;
            self.setStockInterval(input.value);
        });
    };

    /**
     * 切换正股 K 线级别（日 K / 5 分钟 / 15 分钟），同步单选、记住选择。``refresh=false`` 用于随后
     * 马上 show() 新股票的场景（show 自己会按新级别取数），避免多发一次请求。
     * 2026-10-08 方案 23.3：主表形态格点 5 分钟段 / 15 分钟段也走这里。
     */
    Controller.prototype.setStockInterval = function (interval, refresh) {
        if (['1d', '5m', '15m'].indexOf(interval) < 0) return;
        var changed = interval !== this.stockInterval;
        this.stockInterval = interval;
        var input = this.stockPeriodRoot
            && this.stockPeriodRoot.querySelector('input[value="' + interval + '"]');
        if (input) input.checked = true;
        try { root.localStorage.setItem(STOCK_INTERVAL_KEY, interval); } catch (_) { /* noop */ }
        if (changed && refresh !== false && this.code) this.refreshStock();
    };

    /** 右侧正股 K 线当前是否正显示这只股票（同一只再点形态格时只切级别、不重开看板）。 */
    Controller.prototype.isShowing = function (code) {
        return Boolean(code && this.code === code && this.stockSection && !this.stockSection.hidden);
    };

    Controller.prototype._applySize = function () {
        if (this.stockSection) this.stockSection.style.width = this.stockWidth + 'px';
        if (this.contractSection) this.contractSection.style.width = this.contractWidth + 'px';
        if (this.dailyElement) this.dailyElement.style.height = this.stockHeights.daily + 'px';
        if (this.turnoverElement) {
            this.turnoverElement.style.height = this.stockHeights.turnover + 'px';
        }
        if (this.ivElement) this.ivElement.style.height = this.stockHeights.iv + 'px';
        if (this.minuteElement) this.minuteElement.style.height = this.stockHeights.minute + 'px';
        if (this.contractElement) this.contractElement.style.height = this.contractHeight + 'px';
    };

    Controller.prototype._resizeStockChart = function (key) {
        var chart = this.charts[key];
        if (chart && typeof chart.resize === 'function') chart.resize(NO_ANIMATION);
    };

    Controller.prototype._syncStockChartToggle = function (spec) {
        var element = this[spec.elementProp];
        var titleElement = this[spec.titleProp];
        var card = element && element.parentElement;
        var button = card && card.querySelector('.chart-toggle-btn');
        if (!button) return;
        var collapsed = element.style.display === 'none';
        var title = titleElement && titleElement.textContent || '图表';
        button.textContent = collapsed ? '▶' : '▼';
        button.title = '点击' + (collapsed ? '展开' : '折叠') + title;
        button.setAttribute('aria-expanded', String(!collapsed));
        button.setAttribute('aria-label', button.title);
    };

    Controller.prototype._initStockChartToggles = function () {
        var self = this;
        if (!root.TabChartRenderer
                || typeof root.TabChartRenderer.initChartToggle !== 'function') return;
        STOCK_CHART_TOGGLES.forEach(function (spec) {
            var element = self[spec.elementProp];
            var titleElement = self[spec.titleProp];
            var card = element && element.parentElement;
            if (!element || !card) return;
            root.TabChartRenderer.initChartToggle(card, element.id,
                titleElement && titleElement.textContent || '', {
                    target: element,
                    onExpand: function () {
                        var resize = function () { self._resizeStockChart(spec.key); };
                        if (typeof root.requestAnimationFrame === 'function') {
                            root.requestAnimationFrame(resize);
                        } else resize();
                    },
                });
            var button = card.querySelector('.chart-toggle-btn');
            if (!button) return;
            button.dataset.usmStockChartToggle = spec.key;
            button.setAttribute('role', 'button');
            button.setAttribute('tabindex', '0');
            button.setAttribute('aria-controls', element.id);
            button.addEventListener('click', function () {
                self._syncStockChartToggle(spec);
            });
            button.addEventListener('keydown', function (event) {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                button.click();
            });
            self._syncStockChartToggle(spec);
        });
    };

    Controller.prototype._syncStockChartToggles = function () {
        STOCK_CHART_TOGGLES.forEach(this._syncStockChartToggle.bind(this));
    };

    Controller.prototype._createStockSettings = function () {
        var self = this;
        if (!root.DragonTrendSettings || !this.stockSettingsRoot) return;
        this.stockSettings = root.DragonTrendSettings.create({
            root: this.stockSettingsRoot, idPrefix: 'us-market-option-stock-trend',
            title: '个股多日图设置', triggerLabel: '设置个股多日图尺寸',
            showNameSlot: false, heightLabel: '图表高度',
            separateSizeFields: true, widthBeforeHeights: true,
            heightGroups: (this.minuteElement ? [{key: 'minute', inputId: 'us-market-option-stock-minute-height',
                label: '分时高度', value: this.stockHeights.minute, min: 220, max: 620, step: 20}] : []).concat([
                {key: 'daily', inputId: 'us-market-option-stock-daily-height',
                    label: '日K高度', value: this.stockHeights.daily,
                    min: 260, max: 700, step: 20},
                {key: 'turnover', inputId: 'us-market-option-stock-turnover-height',
                    label: '期权日总额高度', value: this.stockHeights.turnover,
                    min: 220, max: 620, step: 20},
                {key: 'iv', inputId: 'us-market-option-stock-iv-height',
                    label: 'IV高度', value: this.stockHeights.iv,
                    min: 220, max: 620, step: 20},
            ]),
            widthInputId: 'us-market-option-stock-trend-width',
            width: this.stockWidth, defaultWidth: this.defaultWidth,
            minWidth: this.minWidth, maxWidth: 1800, widthStep: 20, widthLabel: '总宽度',
            period: this.period, defaultPeriod: DEFAULT_PERIOD,
            periodInputId: 'us-market-option-stock-trend-period',
            periodOptions: PERIODS, periodLabel: 'K线周期',
            toggleGroups: [{key: 'showAllBars',
                inputId: 'us-market-option-stock-show-all-bars',
                label: '显示全部K线', checked: this.showAllStockBars}],
            onHeightChange: function (height, key) {
                if (!self.stockHeights[key]) return;
                self.stockHeights[key] = height;
                saveNumber({daily: STOCK_DAILY_HEIGHT_KEY, minute: STOCK_MINUTE_HEIGHT_KEY,
                    turnover: STOCK_TURNOVER_HEIGHT_KEY, iv: STOCK_IV_HEIGHT_KEY}[key], height);
                self._applySize(); self.resize();
                if (key === 'minute') self._renderMinute();
                if (key === 'daily' && self.dailyPayload) {
                    self._setChart('daily', self.dailyElement,
                        self.stockInterval === '1d'
                            ? buildStockDailyOption(self.dailyPayload, self.stockHeights.daily)
                            : buildStockIntervalOption(self.stockIntradayPayload,
                                self.stockInterval, self.stockHeights.daily, self.replayMinute,
                                self.showAllStockBars, self._signalMarksFor()));
                }
            },
            onWidthChange: function (width) {
                self.stockWidth = width; saveNumber(self.widthKey, width);
                self._applySize(); self.resize();
            },
            onPeriodChange: function (period) {
                self.period = period; saveNumber(STOCK_PERIOD_KEY, period); self.refreshStock();
            },
            onToggleChange: function (checked, key) {
                if (key !== 'showAllBars') return;
                self.showAllStockBars = checked;
                saveBoolean(STOCK_SHOW_ALL_BARS_KEY, checked);
                self._renderMinute();
                if (self.stockIntradayPayload && self.dailyElement
                        && self.stockInterval !== '1d') {
                    self._setChart('daily', self.dailyElement,
                        buildStockIntervalOption(self.stockIntradayPayload, self.stockInterval,
                            self.stockHeights.daily, self.replayMinute, self.showAllStockBars, self._signalMarksFor()));
                }
            },
        });
    };

    Controller.prototype._createContractSettings = function () {
        var self = this;
        if (!root.DragonTrendSettings || !this.contractSettingsRoot) return;
        this.contractSettings = root.DragonTrendSettings.create({
            root: this.contractSettingsRoot, idPrefix: 'us-market-option-contract-trend',
            title: '期权日内图设置', triggerLabel: '设置期权日内图尺寸',
            showNameSlot: false,
            heightGroups: [{key: 'contract', inputId: 'us-market-option-contract-chart-height',
                label: '日内图高度', value: this.contractHeight,
                min: 560, max: 1100, step: 20}],
            widthInputId: 'us-market-option-contract-chart-width',
            width: this.contractWidth, defaultWidth: DEFAULT_CONTRACT_WIDTH,
            minWidth: 760, maxWidth: 1800, widthStep: 50, widthLabel: '日内图宽度',
            onHeightChange: function (height) {
                self.contractHeight = height; saveNumber(CONTRACT_HEIGHT_KEY, height);
                self._applySize();
                if (self.contractPayload) {
                    self._setChart('contract', self.contractElement,
                        buildIntradayOption(self._contractChartPayload(self.contractPayload),
                            self.contractHeight));
                } else self.resize();
            },
            onWidthChange: function (width) {
                self.contractWidth = width; saveNumber(CONTRACT_WIDTH_KEY, width);
                self._applySize(); self.resize();
            },
        });
    };

    Controller.prototype._dailyUrl = function () {
        var params = new URLSearchParams({
            code: this.code, market: 'US', trade_date: this.getTradeDate() || '实时',
            count: String(this.period),
        });
        return '/api/stock_market_chart?' + params.toString();
    };

    Controller.prototype._stockIntradayUrl = function () {
        var params = new URLSearchParams({
            stock_code: this.code, trade_date: this.getTradeDate() || '实时',
            interval: this.stockInterval,
        });
        return '/api/us_market/realtime/stock_intraday?' + params.toString();
    };

    Controller.prototype._setStockStatus = function (text) {
        if (this.stockStatusElement) this.stockStatusElement.textContent = text;
        if (this.stockStatusHelpElement) this.stockStatusHelpElement.setAttribute('data-qp-help-text', text);
    };

    Controller.prototype._minuteUrl = function () {
        var params = new URLSearchParams({
            stock_code: this.code, trade_date: this.getTradeDate() || '实时',
        });
        return '/api/us_market/realtime/stock_intraday?' + params.toString();
    };

    /** 分时图独立取数、独立渲染：失败只影响分时这一张，保留已画的图。 */
    Controller.prototype._refreshMinute = async function () {
        if (!this.minuteElement || !this.code) return;
        var code = this.code;
        var requestId = ++this.minuteRequestId;
        try {
            var payload = await this._fetchCached(this._minuteUrl());
            if (requestId !== this.minuteRequestId || code !== this.code) return;
            this.minutePayload = payload || null;
            this._renderMinute();
        } catch (error) {
            if (requestId !== this.minuteRequestId) return;
            console.warn('[us-option-trend] 分时读取失败，保留原图', error);
            if (!this.charts.minute && this.minuteElement) {
                this.minuteElement.innerHTML = '<div class="us-market-empty">分时暂时读取失败</div>';
            }
        }
    };

    Controller.prototype._renderMinute = function () {
        if (!this.minuteElement) return;
        var payload = this.minutePayload;
        var hasData = payload && Array.isArray(payload.minutes) && payload.minutes.some(function (row) {
            return numberOrNull(row.price) != null;
        });
        if (this.minuteTitleElement) {
            this.minuteTitleElement.textContent = (this.name || this._requestedName || '') + ' 分时';
        }
        if (!hasData || !root.echarts) {
            if (this.charts.minute && typeof this.charts.minute.dispose === 'function') this.charts.minute.dispose();
            this.charts.minute = null;
            this.minuteElement.innerHTML = '<div class="us-market-empty">该日暂无常规盘分时'
                + '（盘前尚未开盘，或超出本地快照留存期）</div>';
            return;
        }
        this._setChart('minute', this.minuteElement, buildStockIntradayOption(payload,
            this.stockHeights.minute, this.replayMinute, this.showAllStockBars, this._signalMarksFor()));
    };

    Controller.prototype._contractIntradayUrl = function () {
        var params = new URLSearchParams({
            contract_code: this.contractCode, stock_code: this.code,
            trade_date: this.getTradeDate() || '实时',
        });
        return '/api/us_market/realtime/option_intraday?' + params.toString();
    };

    Controller.prototype._contractChartPayload = function (payload) {
        return Object.assign({}, payload || {}, {
            replay_minute: this.replayMinute || null,
        });
    };

    /** AI 盯盘信号标记只属于打开它的那只股票；切到别的股票后不再显示。分钟 K 与分时两张图都标。 */
    Controller.prototype.setSignalMarks = function (marks, code) {
        this.signalMarks = {code: code || this.code, list: Array.isArray(marks) ? marks : []};
        if (this.minutePayload && this.code === this.signalMarks.code) this._renderMinute();
        if (this.stockInterval !== '1d' && this.stockIntradayPayload && this.dailyElement) {
            this._setChart('daily', this.dailyElement,
                buildStockIntervalOption(this.stockIntradayPayload, this.stockInterval,
                    this.stockHeights.daily, this.replayMinute, this.showAllStockBars, this._signalMarksFor()));
        }
    };

    Controller.prototype._signalMarksFor = function () {
        return this.signalMarks && this.signalMarks.code === this.code ? this.signalMarks.list : null;
    };

    // 分钟回放与合约日内图共享同一个时间游标。图表已经加载时原位重绘，
    // 不重新请求合约数据；尚未加载时先保存游标，下一次 renderContract 会带入标记。
    Controller.prototype.setReplayCursor = function (minute) {
        this.replayMinute = minute ? String(minute) : null;
        if (this.minutePayload) this._renderMinute();
        if (this.stockInterval !== '1d' && this.stockIntradayPayload && this.dailyElement) {
            this._setChart('daily', this.dailyElement,
                buildStockIntervalOption(this.stockIntradayPayload, this.stockInterval,
                    this.stockHeights.daily, this.replayMinute, this.showAllStockBars, this._signalMarksFor()));
        }
        if (this.charts.contract && this.contractPayload && this.contractElement) {
            this._setChart('contract', this.contractElement,
                buildIntradayOption(this._contractChartPayload(this.contractPayload),
                    this.contractHeight));
        }
    };

    Controller.prototype.show = function (code, name) {
        var changed = code !== this.code;
        var previousName = this.name;
        var previousTitles = {
            daily: this.dailyTitleElement && this.dailyTitleElement.textContent,
            turnover: this.turnoverTitleElement && this.turnoverTitleElement.textContent,
            iv: this.ivTitleElement && this.ivTitleElement.textContent,
        };
        this.code = code;
        this._requestedName = name || code;
        this._applySize();
        this._syncStockChartToggles();
        if (this.stockSection) this.stockSection.hidden = false;
        if (this.contractSection) this.contractSection.hidden = false;
        if (changed) {
            this.contractRequestId += 1;
            this.stockIntradayPayload = null;
            this.minutePayload = null;
            this.contractCode = null;
            this.contractLabel = null;
            this.replayMinute = null;
            if (this.contractStatusElement) {
                this.contractStatusElement.textContent = '点击 T 形表中的期权档位';
            }
            this._resetContractChart();
        }
        var pending = this.refreshStock();
        var requestId = this.stockRequestId;
        return pending.then(function (payload) {
            // 被新的选股或自动刷新替代的请求不能弹出“缺少日K”。
            if (code !== this.code || requestId !== this.stockRequestId) return payload;
            var bars = payload && payload.daily && payload.daily.bars || [];
            var available = this.stockInterval === '1d'
                ? Boolean(payload && payload.available && bars.length)
                : Boolean(this.stockIntradayPayload
                    && this.stockIntradayPayload.available
                    && this.stockIntradayPayload.bars
                    && this.stockIntradayPayload.bars.length);
            if (available && this._requestedName) {
                this.name = this._requestedName;
                if (this.dailyTitleElement) {
                    this.dailyTitleElement.textContent = this.name
                        + (this.stockInterval === '5m' ? ' 5分钟 K'
                            : this.stockInterval === '15m' ? ' 15分钟 K' : '日 K');
                }
            }
            if (!available) {
                // 只在当前选中的周期确实不可用时提示；5/15 分钟 K 已有独立
                // 数据链路，不能因为日 K 缺失而误报“缺少日K”。
                this.name = previousName;
                if (this.dailyTitleElement && previousTitles.daily != null) {
                    this.dailyTitleElement.textContent = previousTitles.daily;
                }
                if (this.turnoverTitleElement && previousTitles.turnover != null) {
                    this.turnoverTitleElement.textContent = previousTitles.turnover;
                }
                if (this.ivTitleElement && previousTitles.iv != null) {
                    this.ivTitleElement.textContent = previousTitles.iv;
                }
                if (!(payload && payload._error) && root.showQpToast) {
                    var periodLabel = this.stockInterval === '5m' ? '5分钟K'
                        : this.stockInterval === '15m' ? '15分钟K' : '日K';
                    root.showQpToast((this._requestedName || code)
                        + ' 缺少' + periodLabel + '数据');
                }
            }
            return payload;
        }.bind(this));
    };

    Controller.prototype.showIntraday = function (code, contractCode, label) {
        var stockPromise = code !== this.code
            ? this.show(code, this._requestedName || this.name || code) : Promise.resolve();
        this.code = code || this.code;
        this.contractCode = contractCode;
        this.contractLabel = label || contractCode;
        this._applySize();
        if (this.stockSection) this.stockSection.hidden = false;
        if (this.contractSection) this.contractSection.hidden = false;
        return Promise.all([stockPromise, this.refreshContract()]);
    };

    Controller.prototype._fetchCached = async function (url) {
        var cached = this.cache.get(url);
        var payload = await root.QP.fetchJson(url, {metrics: false, etag: Boolean(cached)});
        if (payload === root.QP.NOT_MODIFIED) return cached;
        if (payload) {
            this.cache.set(url, payload);
            while (this.cache.size > 32) this.cache.delete(this.cache.keys().next().value);
        }
        return payload;
    };

    Controller.prototype.refreshLiveStock = async function () {
        if (!this.code
                || this.getTradeDate() !== '实时' || this.replayMinute
                || !this.stockSection || this.stockSection.hidden) return;
        var now = Date.now();
        if (this._liveStockPending || now < (this._liveStockDue || 0)) return;
        // 有分时图时日K模式也 30 秒刷一次（分时随盘走；日K/期权多日图走 ETag，没变化不重画）。
        this._liveStockDue = now + (this.stockInterval === '1d' && !this.minuteElement ? 300000 : 30000);
        this._liveStockPending = true;
        try {
            return await this.refreshStock();
        } finally {
            this._liveStockPending = false;
        }
    };

    Controller.prototype.refreshStock = async function () {
        if (!this.code) return;
        var code = this.code;
        var requestId = ++this.stockRequestId;
        this._setStockStatus('更新中，保留当前图表');
        this._refreshMinute();
        var dailyPromise = this._fetchCached(this._dailyUrl()).then(function (value) {
            return {value: value, error: null};
        }, function (error) {
            return {value: null, error: error};
        });
        if (requestId !== this.stockRequestId || code !== this.code) return;
        if (this.stockInterval === '1d') {
            var dailyResult = await dailyPromise;
            var payload = dailyResult.value;
            var dailyError = dailyResult.error;
            if (requestId !== this.stockRequestId || code !== this.code) return;
            if (dailyError) {
                this._setStockStatus('日K更新失败，已保留原图');
                return {_error: true};
            }
            this.stockIntradayPayload = null;
            if (payload && payload.available
                    && Array.isArray(payload.daily && payload.daily.bars)
                    && payload.daily.bars.length && this._requestedName) {
                this.name = this._requestedName;
            }
            this._renderStock(payload);
            return payload;
        }

        // 分钟 K 与日 K 是两条独立的可用性链路。日 K 缺失或暂时失败时，
        // 仍应继续读取分钟接口；两条请求并行发出，避免 5/15 分钟模式
        // 先无谓等待日 K 再开始真正要显示的分钟数据。
        var results = await Promise.all([
            dailyPromise,
            this._fetchCached(this._stockIntradayUrl()).then(function (value) {
                return {value: value, error: null};
            }, function (error) {
                return {value: null, error: error};
            }),
        ]);
        var payload = results[0].value;
        var dailyError = results[0].error;
        var intraday = results[1].value;
        var intradayError = results[1].error;
        if (requestId !== this.stockRequestId || code !== this.code) return;
        if (intradayError) {
            var previous = this.stockIntradayPayload;
            var requestedDay = this.getTradeDate() || '实时';
            var canKeep = previous && previous.stock_code === code
                && previous.interval === this.stockInterval
                && (requestedDay === '实时' || previous.trade_date === requestedDay);
            this._renderStock(payload || this.dailyPayload, canKeep ? previous : null);
            this._setStockStatus(canKeep ? 'K线更新失败，暂时保留上次数据' : 'K线暂时读取失败');
            return {_error: true};
        }
        this.stockIntradayPayload = intraday;
        if (payload && payload.available
                && Array.isArray(payload.daily && payload.daily.bars)
                && payload.daily.bars.length && this._requestedName) {
            this.name = this._requestedName;
        }
        this._renderStock(payload, intraday);
        if (dailyError && intradayError) this._setStockStatus('K线更新失败，已保留原图');
        return dailyError && !intraday ? {_error: true} : payload;
    };

    Controller.prototype.refreshContract = async function () {
        if (!this.code || !this.contractCode) return;
        var code = this.code;
        var contractCode = this.contractCode;
        var requestId = ++this.contractRequestId;
        if (this.getTradeDate() === '实时' && !this.replayMinute) {
            this._liveContractDue = Date.now() + 30000;
        }
        if (this.contractStatusElement) {
            this.contractStatusElement.textContent = this.contractLabel + ' · 更新中，保留当前图表';
        }
        try {
            var payload = await root.QP.fetchJson(this._contractIntradayUrl(), {
                metrics: false, cache: 'no-store',
            });
            if (requestId !== this.contractRequestId || code !== this.code
                    || contractCode !== this.contractCode) return;
            this._renderContract(payload);
        } catch (error) {
            if (requestId === this.contractRequestId && this.contractStatusElement) {
                this.contractStatusElement.textContent = error && error.temporarilyUnavailable
                    ? error.message : this.contractLabel + ' · 更新失败，已保留原图';
            }
        }
    };

    Controller.prototype.refreshLiveContract = async function () {
        if (!this.code || !this.contractCode
                || this.getTradeDate() !== '实时' || this.replayMinute
                || !this.contractSection || this.contractSection.hidden) return;
        var now = Date.now();
        if (this._liveContractPending || now < this._liveContractDue) return;
        this._liveContractPending = true;
        try {
            return await this.refreshContract();
        } finally {
            this._liveContractPending = false;
        }
    };

    Controller.prototype._setChart = function (key, element, option) {
        if (!element || !root.echarts) return null;
        if (!this.charts[key]) {
            element.innerHTML = '';
            this.charts[key] = root.echarts.init(element);
        }
        // 同标的、日期和分钟周期的重绘保留用户缩放；新上下文默认展示全天。
        var chart = this.charts[key];
        if (key === 'daily' && this.stockInterval !== '1d' && chart.getOption) {
            var previous = chart.getOption();
            if (previous && previous.xAxis && previous.xAxis[0]
                    && previous.xAxis[0].id === option.xAxis[0].id) {
                (option.dataZoom || []).forEach(function (zoom, index) {
                    var saved = previous.dataZoom && previous.dataZoom[index];
                    if (saved && saved.startValue != null && saved.endValue != null) {
                        zoom.startValue = saved.startValue;
                        zoom.endValue = saved.endValue;
                    }
                });
            }
        }
        // 2026-10-02 正股K线“每只都画不出、刷新就好”：容器隐藏时初始化的实例宽度为 0，
        // 之后换股重绘仍是 0 宽；容器已可见时先按当前尺寸校正。
        if (typeof chart.getWidth === 'function' && element.clientWidth > 0
                && element.clientHeight > 0
                && (chart.getWidth() < 1 || chart.getHeight() < 1)) {
            chart.resize(NO_ANIMATION);
        }
        try {
            chart.setOption(option, true);
        } catch (error) {
            // ECharts 绘制中途抛错后实例会拒绝后续所有 setOption；销毁重建一次。
            console.error('[us-option-trend] ' + key + ' 图绘制失败，重建图表实例', error);
            chart.dispose();
            element.innerHTML = '';
            chart = this.charts[key] = root.echarts.init(element);
            chart.setOption(option, true);
        }
        return chart;
    };

    Controller.prototype._connectStockCharts = function () {
        if (!root.echarts || typeof root.echarts.connect !== 'function') return;
        var keys = this.stockInterval === '1d' ? ['daily', 'turnover', 'iv'] : ['turnover', 'iv'];
        if (this.stockInterval !== '1d' && this.charts.daily) this.charts.daily.group = '';
        if (!keys.every(function (key) { return Boolean(this.charts[key]); }, this)) return;
        keys.forEach(function (key) {
            this.charts[key].group = this.stockChartGroup;
        }, this);
        root.echarts.connect(this.stockChartGroup);
    };

    Controller.prototype._renderStock = function (dailyPayload, intradayPayload) {
        this.dailyPayload = dailyPayload || null;
        if (this.dailyTitleElement && this.name) {
            this.dailyTitleElement.textContent = this.name
                + (this.stockInterval === '5m' ? ' 5分钟 K'
                    : this.stockInterval === '15m' ? ' 15分钟 K' : '日 K');
        }
        var bars = dailyPayload && dailyPayload.daily && dailyPayload.daily.bars || [];
        var dailyAvailable = Boolean(
            dailyPayload && dailyPayload.available && bars.length && root.echarts);
        var intervalAvailable = this.stockInterval === '1d'
            ? dailyAvailable : Boolean(intradayPayload && intradayPayload.available
                && intradayPayload.interval === this.stockInterval
                && Array.isArray(intradayPayload.bars)
                && intradayPayload.bars.length && root.echarts);
        if (this.stockInterval === '1d' && dailyAvailable) {
            this._setChart('daily', this.dailyElement,
                buildStockDailyOption(dailyPayload, this.stockHeights.daily));
        } else if (this.stockInterval !== '1d' && intervalAvailable) {
            this._setChart('daily', this.dailyElement,
                buildStockIntervalOption(intradayPayload, this.stockInterval,
                    this.stockHeights.daily, this.replayMinute, this.showAllStockBars, this._signalMarksFor()));
        } else if (this.dailyElement && !this.charts.daily) {
            this.dailyElement.innerHTML = '<div class="us-market-empty">'
                + (this.stockInterval === '1d' ? '暂无可用正股日线' : '该日期暂无可用分钟归档')
                + '</div>';
        } else if (this.stockInterval !== '1d' && this.dailyElement) {
            if (this.charts.daily && typeof this.charts.daily.dispose === 'function') {
                this.charts.daily.dispose();
            }
            this.charts.daily = null;
            this.dailyElement.innerHTML = '<div class="us-market-empty">'
                + (this.stockInterval === '1d' ? '暂无可用正股日线' : '该日期暂无可用分钟归档')
                + '</div>';
        }
        if (dailyAvailable) {
            this._setChart('turnover', this.turnoverElement,
                buildDailyTurnoverOption(dailyPayload));
            this._setChart('iv', this.ivElement, buildDailyIvOption(dailyPayload));
            if (this.stockInterval === '1d') this._connectStockCharts();
            else if (root.echarts && typeof root.echarts.disconnect === 'function') {
                root.echarts.disconnect(this.stockChartGroup);
            }
        } else if (!this.charts.daily && this.dailyElement) {
            this.dailyElement.innerHTML = '<div class="us-market-empty">暂无可用正股日线</div>';
        }
        if (!dailyAvailable && !this.charts.turnover && this.turnoverElement) {
            this.turnoverElement.innerHTML = '<div class="us-market-empty">暂无 Call / Put 日总额</div>';
        }
        if (!dailyAvailable && !this.charts.iv && this.ivElement) {
            this.ivElement.innerHTML = '<div class="us-market-empty">暂无 ATM IV 多日数据</div>';
        }
        var scope = dailyPayload && dailyPayload.option_trend
            && dailyPayload.option_trend.coverage_scope;
        var metrics = dailyPayload && dailyPayload.target_metrics || {};
        var waveText = [];
        if (numberOrNull(metrics.wave_pct_10) != null) {
            waveText.push('10日单波 ' + pct(metrics.wave_pct_10));
        }
        if (numberOrNull(metrics.wave_pct_30) != null) {
            waveText.push('30日单波 ' + pct(metrics.wave_pct_30));
        }
        if (this.stockStatusElement) {
            var intervalLabel = this.stockInterval === '5m' ? '5分钟K'
                : this.stockInterval === '15m' ? '15分钟K' : '';
            var intervalCoverage = intervalLabel && intradayPayload && intradayPayload.available
                ? ' · 常规盘/前复权 · ' + intradayPayload.count + '/' + intradayPayload.expected_count + '根'
                    + (intradayPayload._meta && intradayPayload._meta.source_ts
                        ? ' · 更新 ' + new Date(intradayPayload._meta.source_ts).toLocaleTimeString('zh-CN', {hour12: false}) : '')
                : '';
            this._setStockStatus(dailyAvailable
                ? bars.length + '日 · '
                    + (scope === 'tracked_focus_contracts'
                        ? '期权额为已跟踪焦点合约，非全链' : '期权日额')
                    + (waveText.length ? ' · ' + waveText.join(' · ') : '')
                    + (intervalLabel ? ' · ' + intervalLabel
                        + (intervalAvailable ? intervalCoverage : '不可用') : '')
                : (intervalLabel && intervalAvailable
                    ? intervalLabel + intervalCoverage + ' · 日K历史暂不可用'
                    : '正股日线暂不可用'));
            if (intervalLabel && intradayPayload && !intradayPayload.interval) {
                this._setStockStatus('真实分钟K线读取尚未启用，请更新看盘服务后刷新');
            }
        }
    };

    Controller.prototype._resetContractChart = function () {
        if (this.charts.contract && typeof this.charts.contract.dispose === 'function') {
            this.charts.contract.dispose();
        }
        this.charts.contract = null;
        this.contractPayload = null;
        if (this.contractElement) {
            this.contractElement.innerHTML = '<div class="us-market-empty">'
                + '点击 T 形表中的期权档位查看日内走势</div>';
        }
    };

    Controller.prototype._renderContract = function (payload) {
        var bars = payload && payload.intraday && payload.intraday.bars || [];
        if (!payload || !payload.available || !bars.length || !root.echarts) {
            if (!this.charts.contract && this.contractElement) {
                this.contractElement.innerHTML = '<div class="us-market-empty">当天尚无该合约分时快照</div>';
            }
            if (this.contractStatusElement) {
                this.contractStatusElement.textContent = this.contractLabel + ' · 暂无分时数据';
            }
            return;
        }
        this.contractPayload = payload;
        this._setChart('contract', this.contractElement,
            buildIntradayOption(this._contractChartPayload(payload), this.contractHeight));
        if (this.contractStatusElement) {
            this.contractStatusElement.textContent = this.contractLabel + ' · '
                + bars.length + ' 个分钟点';
        }
    };

    Controller.prototype.resize = function () {
        Object.keys(this.charts).forEach(function (key) {
            var chart = this.charts[key];
            if (chart && typeof chart.resize === 'function') chart.resize(NO_ANIMATION);
        }, this);
    };

    Controller.prototype._disposeCharts = function () {
        if (root.echarts && typeof root.echarts.disconnect === 'function') {
            root.echarts.disconnect(this.stockChartGroup);
        }
        Object.keys(this.charts).forEach(function (key) {
            var chart = this.charts[key];
            if (chart && typeof chart.dispose === 'function') chart.dispose();
            this.charts[key] = null;
        }, this);
    };

    Controller.prototype.hide = function () {
        this.stockRequestId += 1;
        this.contractRequestId += 1;
        this._disposeCharts();
        this.contractCode = null;
        this._liveContractDue = 0;
        this._liveContractPending = false;
        this.dailyPayload = null;
        this.stockIntradayPayload = null;
        this.minutePayload = null;
        this.minuteRequestId += 1;
        this.contractPayload = null;
        this.replayMinute = null;
        if (this.stockSection) this.stockSection.hidden = true;
        if (this.contractSection) this.contractSection.hidden = true;
    };

    Controller.prototype.destroy = function () {
        this.hide();
        if (this.stockSettings && this.stockSettings.destroy) this.stockSettings.destroy();
        if (this.contractSettings && this.contractSettings.destroy) {
            this.contractSettings.destroy();
        }
        this.stockSettings = null;
        this.contractSettings = null;
        this.cache.clear();
        root.removeEventListener('resize', this._onResize);
    };

    root.UsMarketOptionTrendChart = {
        buildOption: buildOption,
        buildStockDailyOption: buildStockDailyOption,
        buildDailyTurnoverOption: buildDailyTurnoverOption,
        buildDailyIvOption: buildDailyIvOption,
        buildStockIntradayOption: buildStockIntradayOption,
        aggregateStockIntraday: aggregateStockIntraday,
        buildStockIntervalOption: buildStockIntervalOption,
        stockSignalSlots: stockSignalSlots,
        buildIntradayOption: buildIntradayOption,
        Controller: Controller,
    };
}(window));
