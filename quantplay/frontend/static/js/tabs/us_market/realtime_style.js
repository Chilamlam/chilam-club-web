/** 美股实时/期权表：复用 StockTableRenderer 与 QP_SU 的统一涨跌色。 */
window.UsMarketRealtimeStyle = (function () {
    'use strict';

    var c = function (name) { return window.QP.c(name); };
    var HOT_OPTIONS_DEFAULT_THRESHOLDS = {
        amountBlueMaxWan: 10,
        amountOrangeMaxWan: 100,
        amountPurpleMaxWan: 1000,
        atmNegativeBackgroundPct: 50,
        atmNegativeMediumPct: 75,
        atmNegativeDeepPct: 100,
        atmPositiveTextMaxPct: 50,
        atmPositiveLightMaxPct: 100,
        atmPositiveMediumMaxPct: 200,
        atmPositiveDeepMaxPct: 500,
    };
    var HOT_OPTIONS_AMOUNT_KEYS = [
        'amountBlueMaxWan', 'amountOrangeMaxWan', 'amountPurpleMaxWan',
    ];
    var HOT_OPTIONS_NEGATIVE_KEYS = [
        'atmNegativeBackgroundPct', 'atmNegativeMediumPct', 'atmNegativeDeepPct',
    ];
    var HOT_OPTIONS_POSITIVE_KEYS = [
        'atmPositiveTextMaxPct', 'atmPositiveLightMaxPct',
        'atmPositiveMediumMaxPct', 'atmPositiveDeepMaxPct',
    ];
    var hotOptionsColors = {
        amountBlue: c('BLUE_HEAVY'), amountOrange: c('ORANGE_HEAVY'),
        amountPurple: c('PURPLE_HEAVY'), amountWine: c('RED_WINE_DARK'),
        atmNegativeText: c('GREEN_HEAVY'), atmNegativeLight: c('GREEN_2'),
        atmNegativeMedium: c('GREEN_6'), atmNegativeDeep: c('GREEN_9'),
        atmPositiveText: c('RED_HEAVY'), atmPositiveLight: c('RED_2'),
        atmPositiveMedium: c('RED_5'), atmPositiveDeep: c('RED_8'),
        atmPositivePurple: c('PURPLE_HEAVY'),
    };

    function nonNegativeFiniteNumber(value, fallback) {
        var number = Number(value);
        return String(value == null ? '' : value).trim() !== ''
            && Number.isFinite(number) && number >= 0 ? number : fallback;
    }

    function normalizeThresholds(settings, fallback) {
        var source = settings && typeof settings === 'object' ? settings : {};
        var base = fallback && typeof fallback === 'object'
            ? fallback : HOT_OPTIONS_DEFAULT_THRESHOLDS;
        var result = {};
        function normalizeAscending(keys) {
            var previous = null;
            keys.forEach(function (key) {
                var value = nonNegativeFiniteNumber(source[key], base[key]);
                if (previous != null && value <= previous) value = previous + 0.01;
                result[key] = value;
                previous = value;
            });
        }
        normalizeAscending(HOT_OPTIONS_AMOUNT_KEYS);
        normalizeAscending(HOT_OPTIONS_NEGATIVE_KEYS);
        normalizeAscending(HOT_OPTIONS_POSITIVE_KEYS);
        return result;
    }

    var hotOptionsStyleSettings = normalizeThresholds(HOT_OPTIONS_DEFAULT_THRESHOLDS);

    function setHotOptionsStyleSettings(settings) {
        hotOptionsStyleSettings = normalizeThresholds(settings, hotOptionsStyleSettings);
    }

    function escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function finiteOrNull(value) {
        var n = Number(value);
        return value == null || value === '' || !Number.isFinite(n) ? null : n;
    }

    /**
     * 均线占比（2026-10-07 用户定）：常规盘开盘以来每分钟取该分钟最后一笔快照价，收在分时均价
     * （累计成交额 ÷ 累计成交量，同富途分时均线）上方的分钟数占全部分钟的比例；规则在后端
     * us_stock/domain/stock_vwap_position.py。≥90% 淡红底、≤10% 淡绿底，表示多空站得稳；
     * 不满 5 个分钟样本时只显示数字、不上底色。
     */
    var VWAP_STABLE_HIGH = 0.9;
    var VWAP_STABLE_LOW = 0.1;
    var VWAP_MIN_COLORED_SAMPLES = 5;

    function vwapAboveRatio(value, row) {
        var ratio = finiteOrNull(value);
        var samples = Number(row && row.vwap_samples) || 0;
        if (ratio == null || !samples) return {text: '—', color: c('GREY_6'), align: 'center'};
        var above = Math.round(ratio * samples);
        var title = ' title="' + escapeHtml('开盘以来 ' + samples + ' 个分钟收盘采样，' + above
            + ' 个在分时均线上方；≥90% 淡红底、≤10% 淡绿底（满 5 个样本才上色）') + '"';
        var cell = {text: '<span' + title + '>' + Math.round(ratio * 100) + '%</span>',
            color: c('GREY_8'), align: 'right'};
        if (samples < VWAP_MIN_COLORED_SAMPLES) return cell;
        if (ratio >= VWAP_STABLE_HIGH) return Object.assign(cell, {color: c('RED_HEAVY'), bg: c('RED_PALE')});
        if (ratio <= VWAP_STABLE_LOW) return Object.assign(cell, {color: c('GREEN_HEAVY'), bg: c('GREEN_PALE')});
        return cell;
    }

    /** 均线偏离：现价相对分时均价的百分比，(现价 − 均价) ÷ 均价，红正绿负。 */
    function vwapDeviation(value, row) {
        var n = finiteOrNull(value);
        if (n == null) return {text: '—', color: c('GREY_6'), align: 'center'};
        var vwap = finiteOrNull(row && row.vwap_price);
        var price = finiteOrNull(row && row.vwap_last_price);
        var tip = vwap == null ? '' : ' title="' + escapeHtml('现价 ' + (price == null ? '—' : price.toFixed(2))
            + '，分时均价 ' + vwap.toFixed(2)) + '"';
        return {text: '<span' + tip + '>' + (n >= 0 ? '+' : '') + (n * 100).toFixed(2) + '%</span>',
            color: n > 0 ? c('RED_HEAVY') : n < 0 ? c('GREEN_HEAVY') : c('GREY_8'), align: 'right'};
    }

    function ticker(value, row) {
        var text = row && (row.ticker || row.stock_code)
            || String(value || '').replace(/^US\./, '');
        return {
            text: '<span class="us-market-realtime-ticker">'
                + escapeHtml(text) + '</span>',
            color: QP_SU.nameColor(row && row.stock_code), bold: true, align: 'left',
            padding: '1px 3px',
        };
    }

    function stockName(value) {
        return {
            text: '<span class="us-market-realtime-stock">'
                + escapeHtml(value || '—') + '</span>', color: c('BLACK'),
            bold: false, align: 'left', padding: '1px 3px',
        };
    }

    function watch(value, row) {
        var code = String(row && (row.stock_code || row.ticker) || value || '')
            .trim().toUpperCase();
        if (code && code.indexOf('US.') !== 0) code = 'US.' + code;
        var watched = Boolean(row && row._us_watched);
        var starStyle = watched
            ? ' style="color:' + escapeHtml(c('ORANGE_HEAVY')) + ';"' : '';
        var label = String(row && (row.ticker || code) || code);
        var stockName = String(row && row.name || '').trim();
        return {
            text: '<button type="button" class="us-market-hot-options-star'
                + (watched ? ' is-watched' : '') + '"' + starStyle
                + ' data-usm-watch-toggle="' + escapeHtml(code)
                + '"' + (stockName ? ' data-stock-name="' + escapeHtml(stockName) + '"' : '')
                + ' aria-label="' + (watched ? '取消关注' : '关注') + ' '
                + escapeHtml(label)
                + '" aria-pressed="' + (watched ? 'true' : 'false') + '">'
                + (watched ? '★' : '☆') + '</button>',
            color: c('BLACK'), align: 'center', padding: '1px 2px',
        };
    }

    function plain(value) {
        return {text: value == null || value === '' ? '—' : escapeHtml(value), color: c('BLACK')};
    }

    function expiry(value, row) {
        var text = value ? String(value).slice(5, 10) : '—';
        var dte = row && (row.atm_dte != null ? row.atm_dte : row.dte);
        if (dte != null) text += ' (' + String(dte) + 'D)';
        var dteNumber = Number(dte);
        var color = Number.isFinite(dteNumber) && dteNumber <= 1
            ? c('BLUE_HEAVY') : c('BLACK');
        return {text: text, color: color};
    }

    function optionTurnoverText(number) {
        var absolute = Math.abs(number);
        if (absolute >= 100000000) return (number / 100000000).toFixed(2) + '亿';
        var digits = absolute >= 1000000 ? 0 : absolute >= 100000 ? 1 : 2;
        var factor = Math.pow(10, digits);
        var tenThousands = Math.trunc((number / 10000) * factor) / factor;
        return tenThousands.toFixed(digits) + '万';
    }

    function optionTurnoverColor(number) {
        var absolute = Math.abs(number);
        var blueMax = hotOptionsStyleSettings.amountBlueMaxWan * 10000;
        var orangeMax = hotOptionsStyleSettings.amountOrangeMaxWan * 10000;
        var purpleMax = hotOptionsStyleSettings.amountPurpleMaxWan * 10000;
        if (absolute >= purpleMax) return hotOptionsColors.amountWine;
        if (absolute >= orangeMax) return hotOptionsColors.amountPurple;
        if (absolute >= blueMax) return hotOptionsColors.amountOrange;
        return hotOptionsColors.amountBlue;
    }

    /** 期权专用 ATM 日涨跌：小幅变化用字体色，超过阈值才启用背景色。 */
    function optionDailyPctChange(value) {
        var number = Number(value);
        if (value == null || value === '' || !Number.isFinite(number)) {
            return {text: '', color: c('BLACK'), bg: ''};  // 空值留白不上底（2026-11-05 用户定）
        }
        var text = (number >= 0 ? '+' : '') + (number * 100).toFixed(2) + '%';
        if (number === 0) return {text: text, color: c('GREY_8'), bg: c('WHITE')};
        if (number < 0) {
            // 下跌是过滤噪声的弱信号：统一绿字白底，不再让深色块抢走
            // 正涨幅和排名标签的视觉焦点。保留负值颜色语义，不改变数值口径。
            return {
                text: text, color: hotOptionsColors.atmNegativeText, bg: c('WHITE'),
            };
        }
        var positiveTextMax = hotOptionsStyleSettings.atmPositiveTextMaxPct / 100;
        var positiveLightMax = hotOptionsStyleSettings.atmPositiveLightMaxPct / 100;
        var positiveMediumMax = hotOptionsStyleSettings.atmPositiveMediumMaxPct / 100;
        var positiveDeepMax = hotOptionsStyleSettings.atmPositiveDeepMaxPct / 100;
        // strong：中红及以上的档（中红、深红、紫）。ATM购日 / 沽日两列不铺底色时用它决定加不加粗。
        if (number > positiveDeepMax) {
            return {
                text: text, color: c('WHITE'),
                bg: hotOptionsColors.atmPositivePurple, strong: true,
            };
        }
        if (number > positiveMediumMax) {
            return {
                text: text, color: c('WHITE'),
                bg: hotOptionsColors.atmPositiveDeep, strong: true,
            };
        }
        if (number > positiveLightMax) {
            return {
                text: text, color: c('WHITE'),
                bg: hotOptionsColors.atmPositiveMedium, strong: true,
            };
        }
        if (number > positiveTextMax) {
            return {
                text: text, color: c('WHITE'),
                bg: hotOptionsColors.atmPositiveLight,
            };
        }
        return {text: text, color: hotOptionsColors.atmPositiveText, bg: c('WHITE')};
    }

    function optionPctRankBadge(row, rankField, value) {
        var rank = Number(row && row[rankField]);
        if (!Number.isInteger(rank) || rank < 1 || rank > 10) return '';
        // 5m 排名是 Call/Put 混合候选池；低于 5% 的涨幅即使带有旧排名
        // 字段也不展示，避免历史缓存或单独调用渲染器时漏出无意义标签。
        if (String(rankField || '').endsWith('_pct_5m_rank')) {
            var pctField = String(rankField).replace(/_rank$/, '');
            var pctValue = Number(value);
            if (!Number.isFinite(pctValue)) pctValue = Number(row && row[pctField]);
            if (!Number.isFinite(pctValue) || pctValue < 0.05) return '';
        }
        var background = rank === 1 ? c('RED_WINE_DARK')
            : rank === 2 ? c('PURPLE_HEAVY')
                : rank === 3 ? c('ORANGE_HEAVY')
                    : rank === 4 ? c('BLUE_HEAVY') : c('GREY_PURPLE_6');
        var foreground = c('WHITE');
        return '<span class="us-market-option-turnover-rank us-market-option-pct-rank"'
            + ' style="background:' + background + ';color:' + foreground + '"'
            + ' title="正涨幅排名第' + rank + '">' + rank + '</span>';
    }

    /**
     * ATM 涨幅四列：共享一个表头，单元格内保持“涨幅/排名”和“金额”两列对齐。
     * plain（ATM购日 / 沽日两列，2026-10-10 晚用户定）：不铺底色，原来该铺的底色改当字色，中红及以上（中红、深红、紫）
     * 才加粗——视觉重点让给 ATM购5m / 沽5m 的色块。
     */
    function optionAtmPctChange(value, row, rankField, amountField, partialField, plain) {
        var rendered = optionDailyPctChange(value);
        var number = Number(value);
        var text = '';
        var partial = Boolean(row && row[partialField]);
        var pctTitle = partial ? '开盘后部分窗口，未满完整分钟数' : '';
        if (rendered.text === '—' || !Number.isFinite(number)) {
            text = rendered.text;
        } else {
            var spanStyle = 'display:inline-block;padding:0 2px;';
            if (number > 0 && rendered.bg && rendered.bg !== c('WHITE')) {
                spanStyle += plain ? 'color:' + rendered.bg + ';font-weight:' + (rendered.strong ? 700 : 400) + ';'
                    : 'background:' + rendered.bg + ';color:' + rendered.color + ';';
            } else {
                spanStyle += 'color:' + rendered.color + ';';
            }
            text = '<span class="us-market-hot-options-pct-value" style="'
                + spanStyle + '"' + (pctTitle ? ' title="' + pctTitle + '"' : '')
                + '>' + rendered.text + '</span>';
        }
        var rank = optionPctRankBadge(row, rankField, value);
        var amount = row && row[amountField];
        var amountNumber = Number(amount);
        var amountText = '';
        if (amount !== null && amount !== undefined && amount !== ''
                && Number.isFinite(amountNumber)) {
            amountText = '<span class="us-market-hot-options-amount-value" style="color:'
                + optionTurnoverColor(amountNumber) + '">' + optionTurnoverText(amountNumber)
                + '</span>';
        }
        // 金额是复合列的固定右子列；即使当前分钟暂无金额也保留破折号，
        // 让所有行的分隔线和数字列保持同一条竖向基线。
        var signal = text + (rank ? ' ' + rank : '');
        if (!amountField) return {text: signal, color: c('BLACK'), bg: c('WHITE'), align: 'right', padding: '0 2px'};
        var amount = amountText || '<span class="us-market-hot-options-amount-value is-empty">—</span>';
        return {
            text: '<span class="us-market-hot-options-atm-composite">'
                + '<span class="us-market-hot-options-atm-signal">' + signal + '</span>'
                + '<span class="us-market-hot-options-atm-amount" title="当日累计成交额">'
                + amount + '</span>'
                + '</span>',
            color: c('BLACK'), bg: c('WHITE'), align: 'right', padding: '0 2px',
        };
    }

    /** 低价值豁免一：任一边 ATM 5 分钟涨幅达到该值就不算低价值（2026-10-08 方案第二十二节由 10% 放宽到 5%）。 */
    var LOW_VALUE_5M_EXEMPT_PCT = 0.05;
    var LOW_VALUE_RULE_TEXT = 'ATM购日和ATM沽日同时下跌、两边 ATM 5 分钟涨幅都不到 '
        + Math.round(LOW_VALUE_5M_EXEMPT_PCT * 100) + '%、且当前没有正在走的形态（形成中 / 当下 5m / 当下 15m）的标的';

    /** 低价值豁免二：当前命中任一形态（形成中、当下 5m、当下 15m）；只出现过、已结束的不算。 */
    function hasActiveTrend(row) {
        return Boolean(row && (row.trend_forming || row.trend_now || row.trend_now_15m));
    }

    /**
     * 低价值期权：平值认购、平值认沽当日同时下跌，且不满足任一豁免。
     * 主表 ATM 四列灰底与热门期权 / 核心期权「隐藏低价值期权」过滤共用这一个判定，口径只有一份。
     * 当日到期合约早盘常常购沽一起跌，正股从水下往上爬时平值认购当日仍为负、5 分钟却在大涨，
     * 或者正股正在走连阳形态（10-07 10:13 的美光、闪迪），这些都不算低价值。
     */
    function isLowValueAtmRow(row) {
        var callDaily = Number(row && row.atm_call_pct_change);
        var putDaily = Number(row && row.atm_put_pct_change);
        if (!(Number.isFinite(callDaily) && Number.isFinite(putDaily) && callDaily < 0 && putDaily < 0)) {
            return false;
        }
        if (hasActiveTrend(row)) return false;
        return ![row.atm_call_pct_5m, row.atm_put_pct_5m].some(function (value) {
            var number = Number(value);
            return value != null && value !== '' && Number.isFinite(number) && number >= LOW_VALUE_5M_EXEMPT_PCT;
        });
    }

    /** 不隐藏低价值期权时，低价值行的 ATM 四列（购日、购5m、沽日、沽5m）铺灰底，一眼看出（2026-10-07 用户要求）。 */
    function markLowValueAtm(cell, row) {
        if (!cell || !isLowValueAtmRow(row)) return cell;
        return Object.assign({}, cell, {bg: c('GREY_2')});
    }

    function optionTurnoverRankBadge(row, rankField, topNOverride) {
        var rank = Number(row && row[rankField]);
        var configuredTopN = Number(row && row._rank_badge_top_n);
        var topN = Number(topNOverride);
        if (![10, 20, 30, 50].includes(topN)) {
            topN = [10, 20, 30, 50].indexOf(configuredTopN) >= 0
                ? configuredTopN : 30;
        }
        if (!Number.isInteger(rank) || rank < 1 || rank > topN) return '';
        var background = rank === 1 ? c('RED_WINE_DARK')
            : rank === 2 ? c('PURPLE_HEAVY')
                : rank === 3 ? c('ORANGE_HEAVY')
                    : rank === 4 ? c('BLUE_HEAVY')
                        : rank <= 10 ? c('GREY_PURPLE_6')
                            : rank <= 20 ? c('GREY_PURPLE_3') : c('GREY_1');
        var foreground = rank <= 20 ? c('WHITE') : c('GREY_PURPLE_8');
        return '<span class="us-market-option-turnover-rank" style="background:'
            + background + ';color:' + foreground + '">' + rank + '</span>';
    }

    /**
     * 期权总额排名相对期权昨额排名的升降（用户 2026-10-03 定）：名次前进红 ↑、后退绿 ↓，
     * 只在期权总额本身显示了排名标签（进了排名标签 TopN）时才标；持平、缺任一名次或没有
     * 排名标签时留同宽空位，保证整列金额右对齐。箭头沿用 TextUtil 的 ↑ ↓。
     */
    function optionTurnoverRankMove(row) {
        var today = Number(row && row.tracked_option_turnover_rank);
        var previous = Number(row && row.tracked_prev_option_turnover_rank);
        var known = optionTurnoverRankBadge(row, 'tracked_option_turnover_rank') !== ''
            && Number.isInteger(today) && today > 0
            && Number.isInteger(previous) && previous > 0;
        if (!known || today === previous) {
            return '<span class="us-market-option-rank-move" aria-hidden="true"></span>';
        }
        var up = today < previous;
        var title = '期权额排名 昨 ' + previous + ' → 今 ' + today + '，'
            + (up ? '前进 ' : '后退 ') + Math.abs(previous - today) + ' 名';
        return '<span class="us-market-option-rank-move" style="color:'
            + c(up ? 'RED_HEAVY' : 'GREEN_HEAVY') + '" title="' + title + '">'
            + (up ? '↑' : '↓') + '</span>';
    }

    function optionTurnover(value, row, rankField, topNOverride) {
        if (value == null || value === '') {
            return {text: '—', color: c('BLACK'), align: 'right', padding: '1px 3px'};
        }
        var number = Number(value);
        if (!Number.isFinite(number)) {
            return {text: '—', color: c('BLACK'), align: 'right', padding: '1px 3px'};
        }
        return {
            text: optionTurnoverText(number)
                + (rankField ? optionTurnoverRankBadge(row, rankField, topNOverride) : ''),
            color: optionTurnoverColor(number), align: 'right', padding: '1px 3px',
        };
    }

    // ATM量能（2026-10-03 用户定）：ATM 购 + 沽合计的今日成交额与当前 5m 成交额，
    // 一列看清该股期权流动性。5m 沿用主表金额阈值，另加 ≤2 万灰字；日额单独分档，
    // 按 09-28~10-02 主表前 50 行盘中分布校准：午盘前后约 1 成灰、3~4 成蓝、3~4 成橙、
    // 1 成紫、2~5% 酒红。调研见 docs/调研报告集散地/2026-10-02-美股热门期权形态与放量信号。
    var ATM_LIQUIDITY_5M_GREY_MAX = 20000;
    var ATM_LIQUIDITY_DAY_TIERS = [
        {below: 50000, color: 'GREY_7'},
        {below: 300000, color: 'BLUE_HEAVY'},
        {below: 2000000, color: 'ORANGE_HEAVY'},
        {below: 10000000, color: 'PURPLE_HEAVY'},
    ];

    function sumAvailable(left, right) {
        var values = [left, right].filter(function (value) {
            return value != null && value !== '' && Number.isFinite(Number(value));
        }).map(Number);
        return values.length ? values.reduce(function (a, b) { return a + b; }, 0) : null;
    }

    /** 给行补 ATM量能字段（排序与渲染都读它）：购 + 沽，两侧都缺才为空。 */
    function attachAtmLiquidity(row) {
        if (!row) return row;
        row.atm_liquidity = sumAvailable(row.atm_call_turnover, row.atm_put_turnover);
        row.atm_liquidity_5m = sumAvailable(row.atm_call_turnover_5m, row.atm_put_turnover_5m);
        return row;
    }

    /**
     * 今收（2026-10-03 用户定，取代“实时”列）：只看常规盘涨幅，盘中随行情走、收盘后
     * 定格，与“开收差”同一口径；盘前、夜盘还没有今天的常规盘，显示空。
     * 实时与分钟回放取 regular_pct_change（服务端已按时段遮掉未开始的时段）；
     * 历史日没有它时用日 K 收盘涨幅（即常规盘收盘）。
     */
    function attachRegularClosePct(row, historical) {
        if (!row) return row;
        var regular = row.regular_pct_change;
        var hasRegular = regular != null && regular !== '' && Number.isFinite(Number(regular));
        row.regular_close_pct = hasRegular ? Number(regular)
            : historical && row.current_pct_change != null ? Number(row.current_pct_change) : null;
        return row;
    }

    function atmLiquidityDayColor(number) {
        for (var i = 0; i < ATM_LIQUIDITY_DAY_TIERS.length; i += 1) {
            if (number < ATM_LIQUIDITY_DAY_TIERS[i].below) return c(ATM_LIQUIDITY_DAY_TIERS[i].color);
        }
        return c('RED_WINE_DARK');
    }

    function atmLiquidity5mColor(number) {
        return number <= ATM_LIQUIDITY_5M_GREY_MAX ? c('GREY_7') : optionTurnoverColor(number);
    }

    function atmLiquidityPart(value, colorOf, title) {
        var number = Number(value);
        if (value == null || value === '' || !Number.isFinite(number)) {
            return '<span class="is-empty" title="' + title + '">—</span>';
        }
        return '<span title="' + title + '" style="color:' + colorOf(number) + '">'
            + optionTurnoverText(number) + '</span>';
    }

    function atmLiquidity(value, row) {
        return {
            text: '<span class="us-market-hot-options-atm-liquidity">'
                + atmLiquidityPart(value, atmLiquidityDayColor, 'ATM 购+沽 今日成交额')
                + atmLiquidityPart(row && row.atm_liquidity_5m, atmLiquidity5mColor,
                    'ATM 购+沽 当前 5 分钟成交额（每 5 分钟整点重新累计）')
                + '</span>',
            color: c('BLACK'), bg: c('WHITE'), align: 'right', padding: '0 2px',
        };
    }

    /**
     * 股5m / 股15m 分档着色（2026-10-02 用户定，10-08 方案第二十二节加档）：
     * 未到淡档 = 红/绿字白底；淡档 = RED_0/GREEN_0 底配红/绿字；浅档 = RED_5/GREEN_5 底白字；
     * 深档 = 深红/深绿底白字；涨幅到紫档 = 中紫底白字，跌幅超过深档一律深绿。
     * 5m：淡 0.3% / 浅 1% / 深 2% / 紫 3%。
     * 15m：淡 0.5% / 浅 1% / 深与紫同为 1.5%（涨到 1.5% 直接紫底，跌到 1.5% 深绿）。
     */
    var STOCK_INTERVAL_TIERS = {
        stock_pct_5m: {pale: 0.003, light: 0.01, deep: 0.02, purple: 0.03},
        stock_pct_15m: {pale: 0.005, light: 0.01, deep: 0.015, purple: 0.015},
    };

    function stockIntervalPct(field) {
        var tiers = STOCK_INTERVAL_TIERS[field];
        return function (value) {
            var n = Number(value);
            if (value == null || value === '' || !Number.isFinite(n)) {
                return {text: '-', color: c('GREY_6'), align: 'center'};
            }
            var text = (n >= 0 ? '+' : '') + (n * 100).toFixed(2) + '%';
            var size = Math.abs(n);
            var up = n > 0;
            if (n === 0) return {text: text, color: c('GREY_8')};
            if (up && size >= tiers.purple) return {text: text, color: c('WHITE'), bg: c('PURPLE_6')};
            if (size >= tiers.deep) {
                return {text: text, color: c('WHITE'), bg: up ? c('RED_9') : c('GREEN_9')};
            }
            if (size >= tiers.light) {
                return {text: text, color: c('WHITE'), bg: up ? c('RED_5') : c('GREEN_5')};
            }
            var cell = {text: text, color: up ? c('RED_HEAVY') : c('GREEN_HEAVY')};
            if (size >= tiers.pale) cell.bg = up ? c('RED_0') : c('GREEN_0');
            return cell;
        };
    }

    function signedPctText(n) {
        return (n >= 0 ? '+' : '') + (n * 100).toFixed(2) + '%';
    }

    /**
     * 开收差（现价相对常规盘开盘价）分档：<3% 红绿字白底，3% 浅红/浅绿底，5% 深红/深绿底，
     * 涨 8% 中紫底，跌超过 5% 一律深绿。阈值按 5 个交易日主表实测：≥3% 约两成行、≥5% 约一成。
     */
    var SINCE_OPEN_TIERS = {light: 0.03, deep: 0.05, purple: 0.08};
    function sinceOpenPct(value) {
        var n = Number(value);
        if (value == null || value === '' || !Number.isFinite(n)) {
            return {text: '-', color: c('GREY_6'), align: 'center'};
        }
        var size = Math.abs(n);
        var up = n > 0;
        var text = signedPctText(n);
        if (n === 0) return {text: text, color: c('GREY_8')};
        if (up && size >= SINCE_OPEN_TIERS.purple) {
            return {text: text, color: c('WHITE'), bg: c('PURPLE_6')};
        }
        if (size >= SINCE_OPEN_TIERS.deep) {
            return {text: text, color: c('WHITE'), bg: up ? c('RED_9') : c('GREEN_9')};
        }
        if (size >= SINCE_OPEN_TIERS.light) {
            return {text: text, color: c('WHITE'), bg: up ? c('RED_4') : c('GREEN_4')};
        }
        return {text: text, color: up ? c('RED_HEAVY') : c('GREEN_HEAVY')};
    }

    /** 只用红绿字、白底的涨跌幅（背景信息列，不抢视觉）。 */
    function pctTextOnly(value) {
        var n = Number(value);
        if (value == null || value === '' || !Number.isFinite(n)) {
            return {text: '-', color: c('GREY_6'), align: 'center'};
        }
        var color = n > 0 ? c('RED_HEAVY') : (n < 0 ? c('GREEN_HEAVY') : c('GREY_8'));
        return {text: signedPctText(n), color: color};
    }

    /**
     * 今收（2026-10-07 用户定）：涨跌 0.5% 以内只用红绿字白底，避免平盘附近一片浅色底；
     * 涨幅 0.5%~2% 淡红底、2%~5% 深红底、5% 及以上中紫底（均白字）；跌幅沿用 QP_SU.pctChg 的分档底色。
     */
    var REGULAR_CLOSE_QUIET_PCT = 0.005;
    var REGULAR_CLOSE_UP_TIERS = [[0.05, 'PURPLE_6'], [0.02, 'RED_4'], [REGULAR_CLOSE_QUIET_PCT, 'RED_0']];
    function regularClosePct(value, row) {
        var n = Number(value);
        if (value == null || value === '' || !Number.isFinite(n)) return QP_SU.pctChg(value, row);
        if (Math.abs(n) < REGULAR_CLOSE_QUIET_PCT) return pctTextOnly(value);
        if (n < 0) return QP_SU.pctChg(value, row);
        for (var i = 0; i < REGULAR_CLOSE_UP_TIERS.length; i++) {
            if (n >= REGULAR_CLOSE_UP_TIERS[i][0]) {
                return {text: signedPctText(n), color: c('WHITE'), bg: c(REGULAR_CLOSE_UP_TIERS[i][1])};
            }
        }
        return pctTextOnly(value);
    }

    /**
     * 盘前（2026-10-07 用户定）：涨跌 2% 以内只用红绿字白底；2% 及以上沿用今收的底色分档
     * （涨 2%~5% 深红底、5% 及以上中紫底，跌幅用 QP_SU.pctChg 的分档底色），让盘前大涨大跌一眼可见。
     */
    var PRE_MARKET_QUIET_PCT = 0.02;
    function preMarketPct(value, row) {
        var n = Number(value);
        if (value == null || value === '' || !Number.isFinite(n) || Math.abs(n) < PRE_MARKET_QUIET_PCT) {
            return pctTextOnly(value);
        }
        return regularClosePct(value, row);
    }

    /** 今开：红绿字白底；跳空 ≥5%（约占主表 5%）加淡灰底，提醒开盘已大幅跳空。 */
    var REGULAR_OPEN_GAP_PCT = 0.05;
    function regularOpenPct(value) {
        var cell = pctTextOnly(value);
        var n = Number(value);
        if (value != null && value !== '' && Math.abs(n) >= REGULAR_OPEN_GAP_PCT) cell.bg = c('GREY_1');
        return cell;
    }

    /**
     * 昨额（上一交易日正股成交额，美元）分档（用户 2026-10-03 定，配色与市值列同一套）：
     * ≤1 亿灰底白字，(1, 5] 亿黑、(5, 15] 亿蓝、(15, 40] 亿橙、(40, 100) 亿紫、≥100 亿酒红（不加粗）。
     * 中间三道按 09-08~10-02 主表前 50 行校准：昨额与市值的对数相关约 0.79，各市值档的昨额中位数
     * 约为 4 / 10 / 15 / 23 / 28 / 104 亿；按此分档灰约 1%、黑 14%、蓝 33%、橙 32%、紫 11%、酒红 10%，
     * 昨额颜色比市值颜色高两档以上（如 SNDK 市值 2763 亿、昨额 242 亿）即是异常活跃。
     */
    var PREV_TURNOVER_TIERS = [
        {max: 1e8, color: 'WHITE', bg: 'GREY_8'},
        {max: 5e8, color: 'BLACK'},
        {max: 15e8, color: 'BLUE_HEAVY'},
        {max: 40e8, color: 'ORANGE_HEAVY'},
        {below: 100e8, color: 'PURPLE_HEAVY'},
        {below: Infinity, color: 'RED_WINE_DARK'},
    ];

    function prevTurnover(value, row) {
        var cell = QP_SU.turnover(value, row);
        var n = Number(value);
        if (value == null || value === '' || !Number.isFinite(n)) return cell;
        var tier = PREV_TURNOVER_TIERS.find(function (item) {
            return item.max != null ? n <= item.max : n < item.below;
        });
        cell.color = c(tier.color);
        cell.bg = c(tier.bg || 'WHITE');
        cell.bold = false;
        return cell;
    }

    /** 形态种类 → 标签：5x3 → 5×3，step5x4 → 碎步5×4，stair5x6 → 阶梯5×6，15x2 → 15×2。 */
    function trendKindLabel(kind) {
        var match = /^(stair|step)?(\d+)x(\d+)$/.exec(String(kind || ''));
        if (!match) return String(kind || '').replace('x', '×');
        var prefix = match[1] === 'stair' ? '阶梯' : match[1] === 'step' ? '碎步' : '';
        return prefix + match[2] + '×' + match[3];
    }

    /** 15×N 停顿那根（2026-10-08 用户定：两根强 K 之间允许夹一根守住的停顿 K）后缀「停顿中」。 */
    function trendKindText(pattern) {
        return trendKindLabel(pattern.kind) + (pattern.pause ? ' 停顿中' : '');
    }

    /** 5×2 / 5×3 括号里是最大一根的幅度；碎步、阶梯、15×N 单根小，括号里是整段累计幅度。 */
    function trendLabel(pattern) {
        var kind = String(pattern.kind || '');
        var useSum = /^(stair|step|15x)/.test(kind) && pattern.sum_pct != null;
        var pct = Number(useSum ? pattern.sum_pct : pattern.max_pct) * 100;
        return trendKindText(pattern) + '(' + pct.toFixed(1) + '%)';
    }

    /**
     * 形态格里可点的一段（2026-10-08 方案 23.3）：5 分钟形态与 15×N 各是一段，点哪段就打开这只股票并把
     * 右侧正股 K 线切到对应级别；``data-usm-trend-interval`` 由两个主表的点击委托读取（见 trendIntervalOf）。
     */
    function trendSegment(interval, title, inner, attrs) {
        var hint = '点击查看 ' + (interval === '15m' ? '15' : '5') + ' 分钟 K 线';
        attrs = attrs || {};
        return '<span' + (attrs.cls ? ' class="' + attrs.cls + '"' : '') + ' data-usm-trend-interval="' + interval
            + '" style="cursor:pointer;' + (attrs.style || '') + '" title="'
            + escapeHtml((title ? title + ' · ' : '') + hint) + '">' + inner + '</span>';
    }

    /** 点击目标落在形态格的哪一段：返回 '5m' / '15m'，没点到形态段返回 null。 */
    function trendIntervalOf(target) {
        var segment = target && target.closest ? target.closest('[data-usm-trend-interval]') : null;
        var interval = segment && segment.getAttribute('data-usm-trend-interval');
        return interval === '5m' || interval === '15m' ? interval : null;
    }

    /** 15×N 断开后保留的最近一次（2026-10-08 用户定）：灰字「15×5 · 10:45」，悬停给当日段数。 */
    function trendLast15mHtml(row) {
        var last15 = row && row.trend_last_15m;
        if (!last15 || row.trend_now_15m) return '';
        var count = Number(row.trend_episodes_15m) || 0;
        return trendSegment('15m',
            '15 分钟最近一次：' + last15.end + ' 收线' + (count ? ' · 今日 15 分钟出现 ' + count + ' 段' : ''),
            trendKindLabel(last15.kind) + ' · ' + last15.end,
            {cls: 'us-market-trend-secondary', style: 'color:' + c('GREY_6')});
    }

    /** 15×N 配色（2026-10-07 用户定）：上涨紫色，下跌加粗绿字。 */
    function trend15mStyle(pattern) {
        var up = Number(pattern.dir) > 0;
        return 'color:' + (up ? c('PURPLE_HEAVY') : c('GREEN_HEAVY')) + ';font-weight:' + (up ? 400 : 700);
    }

    /**
     * 形态：形成中（本根 5m 未收线，从本根开始就判）红/绿字加虚线框；当下正在走的红/绿加粗带底色；
     * 只出现过的灰字，收线时间放在悬停提示里。同时成立的 15×N 跟在后面，上涨紫色、下跌加粗绿字；
     * 15×N 断开后跟一个灰字「15×N · 收线时间」（2026-10-08），停顿那根写「15×N 停顿中」。
     */
    function trendPattern(value, row) {
        var forming = row && row.trend_forming;
        var now = row && row.trend_now;
        var now15 = row && row.trend_now_15m;
        var last = row && row.trend_last;
        var episodes = Number(row && row.trend_episodes) || 0;
        var colorOf = function (pattern) {
            return Number(pattern.dir) > 0 ? c('RED_HEAVY') : c('GREEN_HEAVY');
        };
        var history = episodes > 0 ? '今日出现 ' + episodes + ' 段' : '';
        if (forming) {
            return {
                text: trendSegment('5m', '形成中：本根 5m ' + forming.end + ' 收线，收线前走坏会自动撤销'
                        + (history ? ' · ' + history : ''), trendLabel(forming),
                    {cls: 'us-market-trend-forming', style: 'border-color:' + colorOf(forming)}),
                color: colorOf(forming), align: 'left', padding: '1px 3px',
            };
        }
        var last15Html = trendLast15mHtml(row);
        if (now) {
            var extra = now15
                ? ' ' + trendSegment('15m', '当下 15m 连续同向：' + now15.end + ' 收线', '+' + trendKindText(now15),
                    {cls: 'us-market-trend-secondary', style: trend15mStyle(now15)})
                : (last15Html ? ' ' + last15Html : '');
            return {
                text: trendSegment('5m', '当下：' + now.end + ' 收线 · ' + history, trendLabel(now)) + extra,
                color: colorOf(now), bg: Number(now.dir) > 0 ? c('RED_0') : c('GREEN_0'),
                align: 'left', padding: '1px 3px',
            };
        }
        if (now15) {
            return {
                text: trendSegment('15m', '当下 15m 连续同向：' + now15.end + ' 收线'
                    + (history ? ' · ' + history : ''), trendLabel(now15), {style: trend15mStyle(now15)}),
                color: Number(now15.dir) > 0 ? c('PURPLE_HEAVY') : c('GREEN_HEAVY'),
                bold: Number(now15.dir) < 0, align: 'left', padding: '1px 3px',
            };
        }
        if (last) {
            return {
                text: trendSegment('5m', '最近一次：' + last.end + ' 收线 · ' + history, trendLabel(last))
                    + (last15Html ? ' ' + last15Html : ''),
                color: c('GREY_6'), align: 'left', padding: '1px 3px',
            };
        }
        if (last15Html) {
            return {text: last15Html, color: c('GREY_6'), align: 'left', padding: '1px 3px'};
        }
        return {text: '—', color: c('GREY_6'), align: 'center'};
    }

    var commonField = {
        ticker: ticker,
        name: stockName,
        // 现价不按价位分色（用户 2026-10-02 定），统一蓝字，和蓝底表头呼应。
        current_price: function (value) {
            var n = Number(value);
            if (value == null || value === '' || !Number.isFinite(n)) {
                return {text: '-', color: c('GREY_8')};
            }
            return {text: n.toFixed(2), color: c('BLUE_HEAVY')};
        },
        current_pct_change: QP_SU.pctChg,
        stock_pct_5m: stockIntervalPct('stock_pct_5m'),
        stock_pct_15m: stockIntervalPct('stock_pct_15m'),
        pre_pct_change: QP_SU.pctChg,
        regular_pct_change: QP_SU.pctChg,
        after_pct_change: QP_SU.pctChg,
        overnight_pct_change: QP_SU.pctChg,
        atm_call_pct_change: QP_SU.pctChg,
        atm_call_pct_5m: QP_SU.intervalPctChg,
        atm_call_pct_15m: QP_SU.intervalPctChg,
        atm_put_pct_change: QP_SU.pctChg,
        atm_put_pct_5m: QP_SU.intervalPctChg,
        atm_put_pct_15m: QP_SU.intervalPctChg,
        atm_best_pct_change: QP_SU.pctChg,
        atm_best_pct_5m: QP_SU.intervalPctChg,
        atm_best_pct_15m: QP_SU.intervalPctChg,
        otm5_call_pct_change: QP_SU.pctChg,
        otm5_call_pct_5m: QP_SU.intervalPctChg,
        otm5_call_pct_15m: QP_SU.intervalPctChg,
        otm5_put_pct_change: QP_SU.pctChg,
        otm5_put_pct_5m: QP_SU.intervalPctChg,
        otm5_put_pct_15m: QP_SU.intervalPctChg,
        atm_turnover: QP_SU.turnover,
        atm_call_turnover: QP_SU.turnover,
        atm_put_turnover: QP_SU.turnover,
        otm5_call_turnover: QP_SU.turnover,
        otm5_put_turnover: QP_SU.turnover,
        atm_expiry_date: expiry,
    };
    var hotOptionField = Object.assign({}, commonField, {
        watch: watch,
        regular_open_pct_change: regularOpenPct,
        since_open_pct_change: sinceOpenPct,
        regular_close_pct: regularClosePct,
        // 盘中/盘后/夜盘：背景信息，只用红绿字、白底（用户 2026-10-02 定）；盘前大涨大跌加底色（2026-10-07）。
        pre_pct_change: preMarketPct,
        regular_pct_change: pctTextOnly,
        after_pct_change: pctTextOnly,
        overnight_pct_change: pctTextOnly,
        trend_score: trendPattern,
        vwap_above_ratio: vwapAboveRatio,
        vwap_deviation: vwapDeviation,
        atm_liquidity: atmLiquidity,
        market_cap: QP_SU.freeMv,
        prev_turnover: prevTurnover,
        tracked_prev_option_turnover: function (value, row) {
            return optionTurnover(value, row, 'tracked_prev_option_turnover_rank');
        },
        tracked_option_turnover: function (value, row) {
            var cell = optionTurnover(value, row, 'tracked_option_turnover_rank');
            if (cell.text !== '—') cell.text += optionTurnoverRankMove(row);
            return cell;
        },
        tracked_call_turnover: function (value, row) {
            return optionTurnover(value, row, null);
        },
        tracked_put_turnover: function (value, row) {
            return optionTurnover(value, row, null);
        },
        atm_call_pct_change: function (value, row) {
            return markLowValueAtm(optionAtmPctChange(value, row, 'atm_call_pct_change_rank',
                null, 'atm_call_pct_change_partial', true), row);
        },
        atm_call_pct_5m: function (value, row) {
            return markLowValueAtm(optionAtmPctChange(value, row, 'atm_call_pct_5m_rank',
                null, 'atm_call_pct_5m_partial'), row);
        },
        atm_put_pct_change: function (value, row) {
            return markLowValueAtm(optionAtmPctChange(value, row, 'atm_put_pct_change_rank',
                null, 'atm_put_pct_change_partial', true), row);
        },
        atm_put_pct_5m: function (value, row) {
            return markLowValueAtm(optionAtmPctChange(value, row, 'atm_put_pct_5m_rank',
                null, 'atm_put_pct_5m_partial'), row);
        },
        // ATM 购/沽开收差（2026-10-07 用户提）：ATM 合约最新价相对当日开盘价，着色与 ATM购日/沽日同一套分档，不带排名标签。
        atm_call_open_close_pct: function (value, row) {
            return optionAtmPctChange(value, row, null, null, null);
        },
        atm_put_open_close_pct: function (value, row) {
            return optionAtmPctChange(value, row, null, null, null);
        },
    });
    var hotOptionRankCols = [];
    for (var hotRankDay = 9; hotRankDay >= 0; hotRankDay -= 1) {
        hotOptionRankCols.push('rank_d' + hotRankDay);
    }
    // 盘前/盘中/盘后/夜盘四列折叠成一个快捷列组。
    var HOT_STOCK_STAGE_FIELDS = [
        'pre_pct_change', 'regular_pct_change',
        'after_pct_change', 'overnight_pct_change',
    ];
    // 快捷列组：热门期权与核心期权共用同一份定义（键、名称、字段）。
    var HOT_QUICK_GROUPS = [
        {key: 'wave_rank_10d', label: '10日单波排名', fields: hotOptionRankCols.slice()},
        {key: 'stock_stage_pct', label: '个股阶段涨幅', fields: HOT_STOCK_STAGE_FIELDS.slice()},
    ];
    // 锚点列：可以拖、可以取消勾选，但规范化时会被补回，保证表格始终有身份列。
    var HOT_ANCHOR_COLUMNS = ['watch', 'ticker', 'name'];
    var hotOptionWaveCols = ['wave_pct_10', 'wave_pct_30'].concat(hotOptionRankCols);
    var hotOptionBeforeName = hotOptionWaveCols.concat(['market_cap']);
    var hotOptionHeads = {
        watch: '关注', ticker: '代码', name: '股票', market_cap: '市值', current_price: '现价', regular_open_pct_change: '今开', since_open_pct_change: '开收差', regular_close_pct: '今收',
        trend_score: '形态', vwap_above_ratio: '均线占比', vwap_deviation: '均线偏离', atm_liquidity: 'ATM量能',
        pre_pct_change: '盘前%', regular_pct_change: '盘中%',
        after_pct_change: '盘后%', overnight_pct_change: '夜盘%',
        stock_pct_5m: '股5m', stock_pct_15m: '股15m',
        tracked_prev_option_turnover: '期权昨额',
        tracked_option_turnover: '期权总额',
        tracked_call_turnover: '购总额',
        tracked_put_turnover: '沽总额',
        atm_call_pct_5m: 'ATM购5m', atm_call_pct_change: 'ATM购日',
        atm_put_pct_5m: 'ATM沽5m', atm_put_pct_change: 'ATM沽日',
        atm_call_open_close_pct: 'ATM购开收差', atm_put_open_close_pct: 'ATM沽开收差',
        atm_expiry_date: '最近档到期',
    };
    hotOptionBeforeName.forEach(function (field) {
        hotOptionHeads[field] = UsMarketTableStyle.HEAD_MAP[field];
    });
    hotOptionHeads.prev_turnover = '昨额';
    hotOptionHeads['盘前催化'] = '盘前催化';
    // 完整列序 = “所有可选列”的顺序，也是列设置面板的行序与表格列序。
    // 用户 2026-09-23 截图定稿、2026-10-02 再定：28 行（排名十列与个股阶段涨幅四列各折叠成一行），
    // 热门期权与核心期权共用这一份默认配置，改这里两处一起变。
    var hotOptionDefaultOrder = [
        'wave_pct_10', 'wave_pct_30',
    ].concat(hotOptionRankCols).concat([
        'market_cap', 'prev_turnover',
        'tracked_call_turnover', 'tracked_put_turnover',
        // 最近档到期默认不显示，但打开时放在关注左侧，并默认进快捷显示（用户 2026-10-02 定）。
        'atm_expiry_date',
        'watch', '盘前催化', 'ticker', 'name',
        'regular_open_pct_change', 'since_open_pct_change', 'regular_close_pct',
    ]).concat(HOT_STOCK_STAGE_FIELDS).concat([
        // 用户 2026-10-02 定稿：信号列紧跟正股 5m/15m，放在 ATM 列之前；
        // 10-03 删“期权5m额”，原位换成 ATM量能（ATM 购+沽 日额与 5m 额）；
        // 10-07 删“期权异动”，形态后加“均线占比”“均线偏离”。
        'current_price', 'stock_pct_5m', 'stock_pct_15m',
        'trend_score', 'vwap_above_ratio', 'vwap_deviation', 'atm_liquidity',
        'atm_call_pct_change', 'atm_call_pct_5m', 'atm_call_open_close_pct',
        'atm_put_pct_change', 'atm_put_pct_5m', 'atm_put_open_close_pct',
        // 10-03 用户截图定：期权昨额、期权总额移到最右。
        'tracked_prev_option_turnover', 'tracked_option_turnover',
    ]);
    var hotOptionCols = hotOptionDefaultOrder.slice();
    var hotOptionSortable = {};
    hotOptionCols.forEach(function (field) {
        if (field === '盘前催化') return;
        hotOptionSortable[field] = field === 'name' || field === 'ticker'
            || field === 'atm_expiry_date'
            || hotOptionRankCols.indexOf(field) >= 0 ? 'asc' : 'desc';
    });
    // “实时”列已改为“今收”，current_pct_change 仍留在白名单里，已保存的该排序配置恢复时不被丢弃。
    hotOptionSortable.current_pct_change = 'desc';
    // 快捷排序不新增表格列，但必须进 renderer 白名单，才能持久化状态。
    hotOptionSortable.atm_best_pct_change = 'desc';
    hotOptionSortable.atm_best_pct_5m = 'desc';

    function hotOptionHeaderBg(field) {
        if (field === 'market_cap') return c('GREY_NORMAL');
        if (field === 'prev_turnover') return c('GREY_NORMAL');
        if (field === '盘前催化') return c('BLUE_0');
        if (hotOptionBeforeName.indexOf(field) >= 0) {
            return UsMarketTableStyle.headerBg(field);
        }
        // 形态与均线占比/偏离是二次加工的重点信号，表头统一中橙（用户 2026-10-02 定）。
        if (field === 'trend_score' || field === 'vwap_above_ratio' || field === 'vwap_deviation') {
            return c('ORANGE_NORMAL');
        }
        if (field === 'atm_liquidity') return c('PURPLE_3');
        if (field === 'watch' || field === 'ticker' || field === 'name'
                || field === 'current_price' || field === 'regular_open_pct_change'
                || field === 'since_open_pct_change'
                || field === 'regular_close_pct' || field === 'stock_pct_5m'
                || field === 'stock_pct_15m' || field === 'atm_expiry_date') {
            return c('BLUE_3');
        }
        if (field === 'pre_pct_change' || field === 'regular_pct_change'
                || field === 'after_pct_change' || field === 'overnight_pct_change') {
            return c('YELLOW_NORMAL');
        }
        if (field.indexOf('tracked_') === 0) return c('PURPLE_3');
        if (field.indexOf('atm_call') === 0) return c('RED_0');
        if (field.indexOf('atm_put') === 0) return c('GREEN_0');
        return c('GREY_NORMAL');
    }

    return {
        trendKindLabel: trendKindLabel,
        trendKindText: trendKindText,
        trendIntervalOf: trendIntervalOf,
        setHotOptionsStyleSettings: setHotOptionsStyleSettings,
        getHotOptionsStyleSettings: function () {
            return Object.assign({}, hotOptionsStyleSettings);
        },
        getHotOptionsStyleDefaults: function () {
            return Object.assign({}, HOT_OPTIONS_DEFAULT_THRESHOLDS);
        },
        hotOptions: {
            COL_ORDER: hotOptionCols, HEAD_MAP: hotOptionHeads,
            COLUMN_DEFS: hotOptionCols.map(function (field) {
                return {key: field, label: hotOptionHeads[field] || field};
            }),
            // 首屏默认 21 列（用户 2026-09-23 截图定稿，2026-10-02 在“实时”前加“今开”，10-03 “实时”改为“今收”，
            // 同日再加“形态”“开收差”；10-03 “期权5m额”换成“ATM量能”）；排名、阶段涨幅、
            // 最近到期档、购/沽总额和概念都不主动占用首屏宽度。
            DEFAULT_COLUMNS: [
                'market_cap', 'prev_turnover',
                'watch', '盘前催化', 'ticker', 'name',
                'regular_open_pct_change', 'since_open_pct_change', 'regular_close_pct',
                'current_price',
                'stock_pct_5m', 'stock_pct_15m',
                'trend_score', 'vwap_above_ratio', 'vwap_deviation', 'atm_liquidity',
                'atm_call_pct_change', 'atm_call_pct_5m',
                'atm_put_pct_change', 'atm_put_pct_5m',
                'tracked_prev_option_turnover', 'tracked_option_turnover',
            ],
            DEFAULT_COLUMN_ORDER: hotOptionDefaultOrder,
            QUICK_GROUPS: HOT_QUICK_GROUPS,
            DEFAULT_QUICK_COLUMNS: HOT_QUICK_GROUPS.map(function (group) {
                return group.key;
            }).concat(['atm_expiry_date']),
            ANCHOR_COLUMNS: HOT_ANCHOR_COLUMNS.slice(),
            SORTABLE: hotOptionSortable,
            waveColumns: hotOptionWaveCols.slice(),
            renderCell: function (field, value, row) {
                if (field === 'prev_turnover') {
                    return hotOptionField.prev_turnover(value, row);
                }
                if (field === '盘前催化') {
                    return window.UsCatalystStyle
                        ? window.UsCatalystStyle.renderCell(value, row)
                        : plain('');
                }
                if (hotOptionBeforeName.indexOf(field) >= 0) {
                    return UsMarketTableStyle.renderCell(field, value, row);
                }
                return (hotOptionField[field] || plain)(value, row);
            },
            // 其它金额列（如国内期货标的总额/五日均额）也要复用期权金额
            // 的格式、色阶和排名标签，只替换排名字段与 TopN 口径。
            renderTurnover: optionTurnover,
            renderRankBadge: optionTurnoverRankBadge,
            // ATM购日/沽日的正涨幅排名标签（前 10），期权前200 浮层的平值最强复用。
            renderPctRankBadge: optionPctRankBadge,
            renderAtmPctChange: optionAtmPctChange,
            // ATM购日/沽日的涨幅分档（不含排名标签），T 形 5m/15m 复用。
            atmPctStyle: optionDailyPctChange,
            attachAtmLiquidity: attachAtmLiquidity,
            attachRegularClosePct: attachRegularClosePct,
            // 低价值期权判定与规则文字：主表灰底、热门期权与核心期权的「隐藏低价值期权」共用。
            isLowValueRow: isLowValueAtmRow,
            lowValueRuleText: LOW_VALUE_RULE_TEXT,
            headerBg: hotOptionHeaderBg,
            sortCycle: 'tri', thPadding: '0 1px', tdPadding: '1px 0',
        },
    };
})();
