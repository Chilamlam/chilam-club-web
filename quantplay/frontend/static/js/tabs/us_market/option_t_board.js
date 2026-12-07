/** 美股期权 T 形看板：把同一最近到期日的 CALL / PUT 镜像为紧凑矩阵。 */
window.UsMarketOptionTBoard = (function () {
    'use strict';

    // 定义顺序即默认列序（用户 2026-10-03 截图定）：价格、今收、5m、15m、今开、开收差、量、IV、OI。
    var COLUMN_DEFS = [
        {key: 'price', field: 'last_price', label: '价格', kind: 'price'},
        {key: 'pct_change', field: 'pct_change', label: '今收', kind: 'thresholdPct', compositeAmount: true},
        {key: 'price_pct_5m', field: 'price_pct_5m', label: '5m', kind: 'windowPct',
            amountField: 'amount_delta_5m', amountTitle: '最近5分钟成交额'},
        {key: 'price_pct_15m', field: 'price_pct_15m', label: '15m', kind: 'windowPct',
            amountField: 'amount_delta_15m', amountTitle: '最近15分钟成交额'},
        {key: 'open_pct', field: 'open_pct', label: '今开', kind: 'openPct'},
        {key: 'open_close_pct', field: 'open_close_pct', label: '开收差', kind: 'thresholdPct'},
        {key: 'volume', field: 'volume', label: '量', kind: 'integer'},
        {key: 'implied_volatility', field: 'implied_volatility', label: 'IV', kind: 'iv'},
        {key: 'open_interest', field: 'open_interest', label: 'OI', kind: 'integer'},
    ];
    var COLUMN_BY_KEY = {};
    COLUMN_DEFS.forEach(function (column) { COLUMN_BY_KEY[column.key] = column; });
    // 默认显示前 6 列，量 / IV / OI 默认只进快捷显示。
    var DEFAULT_COLUMN_KEYS = ['price', 'pct_change', 'price_pct_5m', 'price_pct_15m',
        'open_pct', 'open_close_pct'];
    // 灰色只作用于 5m/15m 窗口金额：≤2 万弱化成中灰字（用户 2026-10-03 定），蓝色及以上阈值不变。
    var AMOUNT_DEFAULTS = {
        amountGreyMaxWan: 2,
        amountBlueMaxWan: 5,
        amountOrangeMaxWan: 50,
        amountPurpleMaxWan: 500,
    };

    function c(name) { return window.QP.c(name); }

    function escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function finite(value) {
        if (value == null || value === '') return null;
        var number = Number(value);
        return Number.isFinite(number) ? number : null;
    }

    function openPctCell(value) {
        var number = finite(value);
        if (number == null) return {text: '—', color: c('GREY_8'), bg: c('WHITE')};
        var color = number === 0 ? c('BLACK')
            : number > 0 ? c('RED_HEAVY') : c('GREEN_HEAVY');
        return {
            text: (number > 0 ? '+' : '') + (number * 100).toFixed(1) + '%',
            color: color, bg: c('WHITE'),
        };
    }

    // 美股期权报价的展示精度按美元美分处理；底层仍保留原始浮点值用于涨跌计算。
    function priceCell(value) {
        var number = finite(value);
        return {
            text: number == null ? '—' : number.toFixed(2),
            color: number == null ? c('GREY_8') : c('BLACK'),
            bg: '',
        };
    }

    // 逐行时效文案：读侧给的 age_seconds 是「这条报价距现在多久」。
    function ageText(seconds) {
        var value = finite(seconds);
        if (value == null) return '—';
        if (value < 60) return Math.round(value) + '秒';
        if (value < 3600) return Math.round(value / 60) + '分钟';
        return (value / 3600).toFixed(1) + '小时';
    }

    // 纽约时区当天日期：时效文案必须按行情所在地的业务日判断，不能拿浏览器
    // 本地日期比较（跨日看盘时北京已经第二天、纽约还在同一天）。
    function newYorkToday() {
        try {
            return new Intl.DateTimeFormat('en-CA', {
                timeZone: 'America/New_York',
                year: 'numeric', month: '2-digit', day: '2-digit',
            }).format(new Date());
        } catch (error) {
            return null;
        }
    }

    // 逐行时效只对「今天、真实实时」的详情有意义：历史日终与分钟回放的行
    // live=false 表示「这份数据不是实时快照」，而不是「报价过期」，跨日快照
    // 同理不能拿昨天的报价说今天的时效。
    function freshnessEligible(payload) {
        var meta = payload && payload._meta ? payload._meta : {};
        if (meta.historical || meta.replay) return false;
        var tradeDate = meta.trade_date
            ? String(meta.trade_date).slice(0, 10) : '';
        if (!tradeDate) return true;
        var today = newYorkToday();
        return !today || tradeDate === today;
    }

    function amountText(value) {
        var number = finite(value);
        if (number == null) return '—';
        var absolute = Math.abs(number);
        if (absolute >= 100000000) return (number / 100000000).toFixed(2) + '亿';
        var digits = absolute >= 1000000 ? 0 : absolute >= 100000 ? 1 : 2;
        return (number / 10000).toFixed(digits) + '万';
    }

    function normalizeAmountSettings(source) {
        source = source && typeof source === 'object' ? source : {};
        var result = {};
        var previous = null;
        ['amountGreyMaxWan', 'amountBlueMaxWan', 'amountOrangeMaxWan', 'amountPurpleMaxWan'].forEach(function (key) {
            var value = Number(source[key]);
            if (!Number.isFinite(value) || value < 0) value = AMOUNT_DEFAULTS[key];
            if (previous != null && value <= previous) value = previous + 0.01;
            result[key] = value;
            previous = value;
        });
        return result;
    }

    function amountColor(value, settings) {
        var amountWan = value / 10000;
        if (amountWan < settings.amountBlueMaxWan) return c('BLUE_HEAVY');
        if (amountWan < settings.amountOrangeMaxWan) return c('ORANGE_HEAVY');
        if (amountWan < settings.amountPurpleMaxWan) return c('PURPLE_HEAVY');
        return c('RED_WINE_DARK');
    }

    /** 5m/15m 窗口金额：≤灰色上限用中灰字，其余同当日金额色阶。 */
    function windowAmountColor(value, settings) {
        return value / 10000 <= settings.amountGreyMaxWan ? c('GREY_7') : amountColor(value, settings);
    }

    function formatMetric(metric, row, amountSettings) {
        if (!row) return {text: '—', color: c('GREY_8'), bg: ''};
        var lastPrice = finite(row.last_price);
        var openPrice = finite(row.open_price);
        var previousClose = finite(row.prev_close_price);
        var value = metric.field === 'open_pct'
            ? (openPrice > 0 && previousClose > 0 ? openPrice / previousClose - 1 : null)
            : metric.field === 'open_close_pct'
                ? (lastPrice != null && openPrice > 0 ? lastPrice / openPrice - 1 : null)
                : row[metric.field];
        if (metric.kind === 'price') return priceCell(value);
        if (metric.kind === 'openPct') return openPctCell(value);
        if (metric.kind === 'thresholdPct') return atmAlignedPctCell(value);
        var number = finite(value);
        if (number == null) return {text: '—', color: c('GREY_8'), bg: ''};
        if (metric.kind === 'amount') {
            return {text: amountText(number), color: amountColor(number, amountSettings), bg: ''};
        }
        if (metric.kind === 'iv') {
            return {text: (number * 100).toFixed(1) + '%', color: c('BLACK'), bg: ''};
        }
        return {text: Math.round(number).toLocaleString('zh-CN'), color: c('BLACK'), bg: ''};
    }

    /**
     * 今收、开收差的涨幅着色与主表 ATM购日/沽日同一套分档（含齿轮里的阈值设置，2026-10-07 用户定）：
     * 原来超过 200% 直接紫色，比主表激进（主表 360% 只到红色档）。
     */
    function atmAlignedPctCell(value) {
        return finite(value) == null ? {text: '—', color: c('GREY_8'), bg: c('WHITE')}
            : window.UsMarketRealtimeStyle.hotOptions.atmPctStyle(finite(value));
    }

    function compositePctCell(value, row, amountSettings) {
        var pct = atmAlignedPctCell(value);
        var pctStyle = 'color:' + pct.color + ';';
        if (pct.bg) pctStyle += 'background:' + pct.bg + ';';
        var amount = finite(row && row.turnover);
        var amountColorValue = amount == null ? c('GREY_8')
            : amountColor(amount, amountSettings);
        var amountHtml = '<span class="us-option-t-composite-amount" style="color:'
            + amountColorValue + ';">' + amountText(amount) + '</span>';
        return {
            text: '',
            html: '<span class="us-option-t-composite">'
                + '<span class="us-option-t-composite-signal" style="'
                + pctStyle + '">' + escapeHtml(pct.text) + '</span>'
                + '<span class="us-option-t-composite-amount-wrap"'
                + ' title="当日累计成交额；分钟回放时为截至所选分钟的累计额">'
                + amountHtml + '</span>'
                + '</span>',
            color: c('BLACK'), bg: '',
        };
    }

    /**
     * 5m/15m 复合格：左子列涨幅、右子列同窗口成交额。
     * 涨幅染色与热门期权主表 ATM购日/沽日共用同一套分档（含齿轮里的阈值设置），
     * 但不带排名标签，因此直接把涨幅子列整块铺成对应底色。
     */
    function windowPctCell(metric, row, amountSettings) {
        var value = finite(row && row[metric.field]);
        var pct = value == null
            ? {text: '—', color: c('GREY_8'), bg: ''}
            : window.UsMarketRealtimeStyle.hotOptions.atmPctStyle(value);
        var pctStyle = 'color:' + pct.color + ';';
        if (pct.bg) pctStyle += 'background:' + pct.bg + ';';
        var partial = row && row[metric.field + '_partial'];
        var amount = finite(row && row[metric.amountField]);
        var amountColorValue = amount == null ? c('GREY_8')
            : windowAmountColor(amount, amountSettings);
        return {
            text: '',
            html: '<span class="us-option-t-composite">'
                + '<span class="us-option-t-composite-signal is-filled" style="'
                + pctStyle + '"'
                + (partial ? ' title="开盘后部分窗口，未满完整分钟数"' : '')
                + '>' + escapeHtml(pct.text) + '</span>'
                + '<span class="us-option-t-composite-amount-wrap" title="'
                + escapeHtml(metric.amountTitle) + '">'
                + '<span class="us-option-t-composite-amount" style="color:'
                + amountColorValue + ';">' + amountText(amount) + '</span></span>'
                + '</span>',
            color: c('BLACK'), bg: '',
        };
    }

    function cellHtml(metric, row, side, stockCode, amountSettings, highlighted, defaultFocus) {
        var cell = metric.compositeAmount
            ? compositePctCell(row && row[metric.field], row, amountSettings)
            : metric.kind === 'windowPct'
                ? windowPctCell(metric, row, amountSettings)
                : formatMetric(metric, row, amountSettings);
        var style = 'color:' + cell.color + ';';
        if (cell.bg) style += 'background:' + cell.bg + ';';
        var contractCode = row && row.contract_code ? row.contract_code : '';
        var attrs = contractCode
            ? ' data-contract-code="' + escapeHtml(contractCode) + '"'
                + ' data-stock-code="' + escapeHtml(stockCode || row.stock_code || '') + '"'
                + ' data-option-side="' + escapeHtml(side.toUpperCase()) + '"'
                + (defaultFocus ? ' data-default-focus="true"' : '')
            : '';
        if (cell.title) attrs += ' title="' + escapeHtml(cell.title) + '"';
        var body = cell.html != null ? cell.html : escapeHtml(cell.text);
        return '<td class="us-option-t-metric us-option-t-' + side
            + (highlighted ? ' is-replay-highlight' : '')
            + (defaultFocus ? ' is-default-focus' : '')
            + '" data-metric="' + metric.field + '"' + attrs + ' style="' + style + '">'
            + body + '</td>';
    }

    function normalizeColumns(source) {
        var requested = Array.isArray(source) ? source
            : source && Array.isArray(source.columns) ? source.columns : DEFAULT_COLUMN_KEYS;
        var result = [];
        requested.forEach(function (key) {
            var normalized = String(key || '');
            if (COLUMN_BY_KEY[normalized] && result.indexOf(normalized) < 0) {
                result.push(normalized);
            }
        });
        return result.length ? result : DEFAULT_COLUMN_KEYS.slice();
    }

    function strikeKey(value) {
        var number = finite(value);
        return number == null ? String(value || '') : String(number);
    }

    function nearestExpiryRows(rows) {
        var expiries = rows.map(function (row) { return String(row.expiry_date || ''); })
            .filter(Boolean).sort();
        var nearest = expiries[0] || '';
        return {
            expiry: nearest,
            rows: nearest ? rows.filter(function (row) {
                return String(row.expiry_date || '') === nearest;
            }) : rows.slice(),
        };
    }

    function pairRows(rows) {
        var pairs = new Map();
        rows.forEach(function (row) {
            var key = strikeKey(row.strike_price);
            if (!pairs.has(key)) pairs.set(key, {
                strike: finite(row.strike_price), call: null, put: null,
            });
            var pair = pairs.get(key);
            if (String(row.option_type || '').toUpperCase() === 'CALL') pair.call = row;
            if (String(row.option_type || '').toUpperCase() === 'PUT') pair.put = row;
        });
        return Array.from(pairs.values()).sort(function (left, right) {
            if (left.strike == null) return 1;
            if (right.strike == null) return -1;
            return left.strike - right.strike;
        });
    }

    /**
     * 用期权目录补全行权价（2026-10-07 用户定，取代按需加采）：服务端 ``strike_ladder`` 给出最近到期日
     * 现价上下各 10 档的行权价，已采合约没覆盖的档位补一个空行——只有行权价与目标涨幅，没有行情。
     * 到期日与当前看板的到期日不一致时不补。
     */
    function mergeStrikeLadder(pairs, ladder, expiry) {
        if (!ladder || !Array.isArray(ladder.strikes) || !sameDay(ladder.expiry_date, expiry)) return pairs;
        var keys = new Set(pairs.map(function (pair) { return strikeKey(pair.strike); }));
        var merged = pairs.slice();
        ladder.strikes.forEach(function (strike) {
            var key = strikeKey(strike);
            if (keys.has(key) || finite(strike) == null) return;
            keys.add(key);
            merged.push({strike: finite(strike), call: null, put: null, strikeOnly: true});
        });
        return merged.sort(function (left, right) {
            if (left.strike == null) return 1;
            if (right.strike == null) return -1;
            return left.strike - right.strike;
        });
    }

    /** 到期日比较：接口里的日期可能是 "2026-10-07" 或带星期的 HTTP 日期串，统一成年月日再比。 */
    function sameDay(left, right) {
        var day = function (value) {
            var text = String(value || '');
            if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
            var parsed = new Date(text);
            return isNaN(parsed.getTime()) ? text : parsed.toISOString().slice(0, 10);
        };
        return Boolean(left) && Boolean(right) && day(left) === day(right);
    }

    function roleRow(rows, role, side) {
        return rows.find(function (row) {
            var roles = Array.isArray(row.roles) ? row.roles : [];
            return String(row.option_type || '').toUpperCase() === side
                && roles.indexOf(role) >= 0;
        }) || null;
    }

    function fallbackOtmRow(rows, side) {
        var candidates = rows.filter(function (row) {
            if (String(row.option_type || '').toUpperCase() !== side) return false;
            return (Array.isArray(row.roles) ? row.roles : []).some(function (role) {
                return /^otm\d+_(call|put)$/i.test(String(role));
            });
        });
        candidates.sort(function (left, right) {
            var leftRole = (left.roles || []).find(function (role) {
                return /^otm\d+_(call|put)$/i.test(String(role));
            });
            var rightRole = (right.roles || []).find(function (role) {
                return /^otm\d+_(call|put)$/i.test(String(role));
            });
            var leftRank = leftRole ? Number(String(leftRole).match(/otm(\d+)/i)[1]) : Infinity;
            var rightRank = rightRole ? Number(String(rightRole).match(/otm(\d+)/i)[1]) : Infinity;
            return leftRank - rightRank;
        });
        return candidates[0] || null;
    }

    function defaultFocusRow(rows) {
        // 当前美股期权结果层把“虚一档”标记为 otm5_*（5% 虚值窗口），
        // 先按明确角色取值，再兼容未来更细的 otm1/otm2 等角色。
        var call = roleRow(rows, 'otm5_call', 'CALL') || fallbackOtmRow(rows, 'CALL');
        var put = roleRow(rows, 'otm5_put', 'PUT') || fallbackOtmRow(rows, 'PUT');
        var callPct = call && finite(call.pct_change);
        var putPct = put && finite(put.pct_change);
        if (callPct == null && putPct == null) return null;
        if (callPct == null) return put;
        if (putPct == null) return call;
        return callPct >= putPct ? call : put;
    }

    function rootStyle() {
        return [
            '--usopt-call-bg:' + c('WHITE'),
            // 表头三区（用户 2026-10-03 定）：CALL 淡红、PUT 淡绿、行权中轴淡蓝。
            '--usopt-call-head:' + c('RED_0'),
            '--usopt-call-text:' + c('BLACK'),
            '--usopt-put-bg:' + c('WHITE'),
            '--usopt-put-head:' + c('GREEN_0'),
            '--usopt-put-text:' + c('BLACK'),
            '--usopt-axis-bg:' + c('BLUE_2'),
            '--usopt-axis-head:' + c('BLUE_0'),
            '--usopt-axis-text:' + c('BLUE_HEAVY'),
            '--usopt-target-up:' + c('RED_HEAVY'),
            '--usopt-target-down:' + c('GREEN_HEAVY'),
            '--usopt-target-flat:' + c('BLACK'),
            '--usopt-border:' + c('GREY_PURPLE_3'),
            '--usopt-spot:' + c('BLUE_HEAVY'),
            '--usopt-replay-call:' + c('ORANGE_HEAVY'),
            '--usopt-replay-put:' + c('BLUE_HEAVY'),
        ].join(';');
    }

    function headers(columns) {
        var callMetrics = columns.slice().reverse();
        return '<thead><tr class="us-option-t-group-head">'
            + '<th colspan="' + columns.length + '" class="us-option-t-call-group">CALL · 购</th>'
            + '<th colspan="2" class="us-option-t-axis-group">行权中轴</th>'
            + '<th colspan="' + columns.length + '" class="us-option-t-put-group">PUT · 沽</th>'
            + '</tr><tr>'
            + callMetrics.map(function (key) {
                return '<th class="us-option-t-call" draggable="true"'
                    + ' data-usm-option-t-column="' + key + '" title="拖动排序">'
                    + COLUMN_BY_KEY[key].label + '</th>';
            }).join('')
            + '<th class="us-option-t-axis">行权价</th>'
            + '<th class="us-option-t-axis">对应今涨</th>'
            + columns.map(function (key) {
                return '<th class="us-option-t-put" draggable="true"'
                    + ' data-usm-option-t-column="' + key + '" title="拖动排序">'
                    + COLUMN_BY_KEY[key].label + '</th>';
            }).join('')
            + '</tr></thead>';
    }

    function spotSeparator(spot, pctChange, columnCount) {
        var change = finite(pctChange);
        var changeText = change == null ? '—'
            : (change > 0 ? '+' : '') + (change * 100).toFixed(2) + '%';
        var changeClass = change == null ? ''
            : change > 0 ? ' is-up' : change < 0 ? ' is-down' : ' is-flat';
        return '<tr class="us-option-t-spot-row"><td colspan="' + columnCount + '"></td>'
            + '<td colspan="2"><span>正股现价 ' + escapeHtml(spot.toFixed(2))
            + '<span class="us-option-t-spot-change' + changeClass + '">'
            + escapeHtml(changeText) + '</span></span></td>'
            + '<td colspan="' + columnCount + '"></td></tr>';
    }

    function pairHtml(pair, previousClose, isAtm, stockCode, amountSettings, columns,
        defaultFocusContractCode) {
        var callMetrics = columns.slice().reverse();
        var targetPct = pair.strike != null && previousClose != null && previousClose > 0
            ? pair.strike / previousClose - 1 : null;
        var target = targetPct == null ? '—'
            : (targetPct > 0 ? '+' : '') + (targetPct * 100).toFixed(2) + '%';
        var targetClass = targetPct == null ? ''
            : (targetPct > 0 ? ' is-up' : targetPct < 0 ? ' is-down' : '');
        var callHighlight = pair.call && pair.call.replay_highlight === 'call_otm_acceleration';
        var putHighlight = pair.put && pair.put.replay_highlight === 'put_otm_acceleration';
        var callDefaultFocus = Boolean(pair.call && pair.call.contract_code
            && pair.call.contract_code === defaultFocusContractCode);
        var putDefaultFocus = Boolean(pair.put && pair.put.contract_code
            && pair.put.contract_code === defaultFocusContractCode);
        var rowClasses = [];
        if (isAtm) rowClasses.push('is-atm');
        if (pair.strikeOnly) rowClasses.push('is-strike-only');
        if (callHighlight) rowClasses.push('is-replay-highlight-call');
        if (putHighlight) rowClasses.push('is-replay-highlight-put');
        return '<tr' + (rowClasses.length ? ' class="' + rowClasses.join(' ') + '"' : '') + '>'
            + callMetrics.map(function (key) {
                return cellHtml(COLUMN_BY_KEY[key], pair.call, 'call', stockCode,
                    amountSettings, callHighlight, callDefaultFocus);
            }).join('')
            + '<td class="us-option-t-strike">'
            + (pair.strike == null ? '—' : escapeHtml(pair.strike.toFixed(2))) + '</td>'
            + '<td class="us-option-t-target' + targetClass + '">' + target + '</td>'
            + columns.map(function (key) {
                return cellHtml(COLUMN_BY_KEY[key], pair.put, 'put', stockCode,
                    amountSettings, putHighlight, putDefaultFocus);
            }).join('')
            + '</tr>';
    }

    function render(payload, settings) {
        settings = settings || {};
        var amountSettings = normalizeAmountSettings(settings.amountSettings);
        var columns = normalizeColumns(settings.columns);
        var focusOnly = settings.focusOnly !== false;
        var strikeWindow = Math.max(1, Math.min(10, Number(settings.strikeWindow) || 10));
        var sourceRows = Array.isArray(payload && payload.rows) ? payload.rows : [];
        if (!sourceRows.length) {
            return {html: '<div class="us-market-empty">该股票尚未建立期权覆盖</div>', summary: ''};
        }
        var scoped = nearestExpiryRows(sourceRows);
        var displayRows = focusOnly ? scoped.rows.filter(function (row) {
            var roles = Array.isArray(row.roles) ? row.roles : [];
            return roles.some(function (role) {
                return ['atm_call', 'atm_put', 'otm5_call', 'otm5_put'].indexOf(role) >= 0;
            });
        }) : scoped.rows;
        if (focusOnly && !displayRows.length) displayRows = scoped.rows.slice();
        var pairs = pairRows(displayRows);
        if (!focusOnly) pairs = mergeStrikeLadder(pairs, payload.strike_ladder, scoped.expiry);
        var defaultFocus = defaultFocusRow(displayRows);
        var defaultFocusContractCode = defaultFocus && defaultFocus.contract_code
            ? String(defaultFocus.contract_code) : null;
        var spot = finite(payload.underlying_price);
        var previousClose = finite(payload.underlying_previous_close);
        var spotPctChange = finite(payload.underlying_pct_change);
        if (spotPctChange == null && spot != null && previousClose != null
                && previousClose > 0) {
            spotPctChange = spot / previousClose - 1;
        }
        var atmIndex = -1;
        if (spot != null && pairs.length) {
            var bestDistance = Infinity;
            pairs.forEach(function (pair, index) {
                if (pair.strike == null) return;
                var distance = Math.abs(pair.strike - spot);
                if (distance < bestDistance) { bestDistance = distance; atmIndex = index; }
            });
        }
        if (!focusOnly && atmIndex >= 0) {
            pairs = pairs.slice(
                Math.max(0, atmIndex - strikeWindow),
                Math.min(pairs.length, atmIndex + strikeWindow + 1));
            atmIndex = Math.min(strikeWindow, pairs.length - 1);
        }
        var boundary = spot == null ? -1 : pairs.findIndex(function (pair) {
            return pair.strike != null && pair.strike >= spot;
        });
        if (boundary < 0 && spot != null) boundary = pairs.length;
        var body = '';
        pairs.forEach(function (pair, index) {
            if (index === boundary) {
                body += spotSeparator(spot, spotPctChange, columns.length);
            }
            body += pairHtml(pair, previousClose, index === atmIndex, payload.stock_code,
                amountSettings, columns, defaultFocusContractCode);
        });
        if (boundary === pairs.length) {
            body += spotSeparator(spot, spotPctChange, columns.length);
        }
        var first = scoped.rows[0] || {};
        var dte = first.dte;
        var expiryLabel = scoped.expiry ? scoped.expiry.slice(5, 10) : '—';
        var replayHighlights = payload && payload.replay_highlights;
        var highlightText = replayHighlights && (replayHighlights.call_count || replayHighlights.put_count)
            ? ' · 同步放大区 '
                + (replayHighlights.call_count ? 'CALL ' + replayHighlights.call_count + '档' : '')
                + (replayHighlights.call_count && replayHighlights.put_count ? ' / ' : '')
                + (replayHighlights.put_count ? 'PUT ' + replayHighlights.put_count + '档' : '')
            : '';
        // 逐行时效提示：读侧已经为每个合约算出 live 与 age_seconds，标题不能
        // 只凭「常规盘开着」就宣称实时。这里按行汇总，让沿用旧报价的档位在
        // 标题里显式暴露，不额外改变表格布局。历史/回放与跨日快照不算时效，
        // 它们的 live=false 不是「报价过期」。
        var liveCount = 0;
        var staleCount = 0;
        var oldestAge = null;
        if (freshnessEligible(payload)) {
            displayRows.forEach(function (row) {
                if (!row || typeof row.live !== 'boolean') return;
                if (row.live) {
                    liveCount += 1;
                } else {
                    staleCount += 1;
                }
                var age = finite(row.age_seconds);
                if (age != null && (oldestAge == null || age > oldestAge)) oldestAge = age;
            });
        }
        var freshnessText = '';
        if (liveCount + staleCount > 0) {
            if (staleCount === 0) {
                freshnessText = ' · 报价实时 ' + liveCount + ' 张';
            } else {
                freshnessText = ' · 实时 ' + liveCount + ' 张 / 报价过期 ' + staleCount + ' 张'
                    + (oldestAge != null ? '（最旧 ' + ageText(oldestAge) + '）' : '');
            }
        }
        var summary = '最近档到期 ' + expiryLabel + (dte != null ? ' · DTE ' + dte : '')
            + ' · ' + (focusOnly ? '焦点' : 'ATM±' + strikeWindow)
            + ' · ' + pairs.length + '档 / ' + displayRows.length + '张' + highlightText
            + freshnessText;
        return {
            html: '<div class="us-option-t-board" style="' + rootStyle() + '">'
                + '<table class="us-option-t-table" aria-label="焦点期权T型看板">'
                + headers(columns) + '<tbody>' + body + '</tbody></table></div>',
            summary: summary,
            defaultFocusContractCode: defaultFocusContractCode,
        };
    }

    return {
        render: render,
        normalizeAmountSettings: normalizeAmountSettings,
        amountDefaults: function () { return Object.assign({}, AMOUNT_DEFAULTS); },
        columnDefinitions: function () { return COLUMN_DEFS.map(function (column) {
            return Object.assign({}, column);
        }); },
        defaultColumns: function () { return DEFAULT_COLUMN_KEYS.slice(); },
        normalizeColumns: normalizeColumns,
    };
})();

window.UsMarketOptionTBoardColumns = (function () {
    'use strict';

    var STORAGE_KEY = 'us-market-option-t-board-columns-v2';
    var LEGACY_STORAGE_KEY = 'us-market-option-t-board-columns-v1';
    var DEFAULT_QUICK_COLUMNS = ['pct_change', 'price_pct_5m', 'volume',
        'implied_volatility', 'open_interest'];

    function definitions(allowedColumns) {
        var result = window.UsMarketOptionTBoard
            ? window.UsMarketOptionTBoard.columnDefinitions() : [];
        if (!Array.isArray(allowedColumns) || !allowedColumns.length) return result;
        return result.filter(function (column) {
            return allowedColumns.indexOf(column.key) >= 0;
        });
    }

    function allKeys(allowedColumns) {
        return definitions(allowedColumns).map(function (column) { return column.key; });
    }

    function defaultColumns(allowedColumns) {
        return window.UsMarketOptionTBoard
            ? window.UsMarketOptionTBoard.defaultColumns().filter(function (key) {
                return !Array.isArray(allowedColumns) || !allowedColumns.length
                    || allowedColumns.indexOf(key) >= 0;
            }) : [];
    }

    function normalize(source, allowedColumns) {
        var value = Array.isArray(source) ? {columns: source} : source;
        value = value && typeof value === 'object' ? value : {};
        var keys = allKeys(allowedColumns);
        var requested = Array.isArray(value.columns)
            ? value.columns : defaultColumns(allowedColumns);
        var columns = [];
        requested.forEach(function (key) {
            var normalized = String(key || '');
            if (keys.indexOf(normalized) >= 0 && columns.indexOf(normalized) < 0) {
                columns.push(normalized);
            }
        });
        if (!columns.length) columns = defaultColumns(allowedColumns);
        var requestedOrder = Array.isArray(value.columnOrder) ? value.columnOrder : keys;
        var columnOrder = [];
        requestedOrder.concat(keys).forEach(function (key) {
            var normalized = String(key || '');
            if (keys.indexOf(normalized) >= 0 && columnOrder.indexOf(normalized) < 0) {
                columnOrder.push(normalized);
            }
        });
        var requestedQuick = Array.isArray(value.quickColumns)
            ? value.quickColumns : DEFAULT_QUICK_COLUMNS;
        var quickColumns = [];
        requestedQuick.forEach(function (key) {
            var normalized = String(key || '');
            if (keys.indexOf(normalized) >= 0 && quickColumns.indexOf(normalized) < 0) {
                quickColumns.push(normalized);
            }
        });
        return {columns: columns, columnOrder: columnOrder,
            quickColumns: quickColumns, panelOpen: Boolean(value.panelOpen)};
    }

    function clone(source, allowedColumns) {
        var value = normalize(source, allowedColumns);
        return {columns: value.columns.slice(), columnOrder: value.columnOrder.slice(),
            quickColumns: value.quickColumns.slice(), panelOpen: value.panelOpen};
    }

    function load(storageKey, allowedColumns) {
        storageKey = storageKey || STORAGE_KEY;
        try {
            var raw = window.localStorage.getItem(storageKey)
                || (storageKey === STORAGE_KEY
                    ? window.localStorage.getItem(LEGACY_STORAGE_KEY) : null);
            return normalize(raw ? JSON.parse(raw) : null, allowedColumns);
        } catch (_) {
            return normalize(null, allowedColumns);
        }
    }

    function save(source, storageKey, allowedColumns) {
        var value = normalize(source, allowedColumns);
        storageKey = storageKey || STORAGE_KEY;
        try { window.localStorage.setItem(storageKey, JSON.stringify(value)); }
        catch (_) { /* 存储不可用时仅本次页面生效 */ }
        return clone(value, allowedColumns);
    }

    function orderedKeys(settings, allowedColumns) {
        return normalize(settings, allowedColumns).columnOrder.slice();
    }

    function escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function panelHtml(settings, allowedColumns) {
        var labels = {};
        definitions(allowedColumns).forEach(function (column) { labels[column.key] = column.label; });
        return QPColumnSettings.render({
            items: orderedKeys(settings, allowedColumns).map(function (key) {
                return {key: key, label: labels[key] || key,
                    checked: settings.columns.includes(key), quick: settings.quickColumns.includes(key)};
            }),
            rowAttribute: 'data-usm-option-t-column-item', inputAttribute: 'data-usm-option-t-column-toggle',
            quickAttribute: 'data-usm-option-t-column-quick',
        });
    }

    function reorder(source, fromKey, targetKey, allowedColumns, keyboard) {
        var value = clone(source, allowedColumns);
        var from = value.columnOrder.indexOf(fromKey);
        var target = value.columnOrder.indexOf(targetKey);
        if (from < 0 || target < 0 || from === target) return value;
        var moved = value.columnOrder.splice(from, 1)[0];
        if (!keyboard && from < target) target -= 1;
        value.columnOrder.splice(target, 0, moved);
        return value;
    }

    function bind(options) {
        options = options || {};
        var trigger = options.trigger;
        var panel = options.panel;
        var quickRoot = options.quickRoot;
        var storageKey = options.storageKey || STORAGE_KEY;
        var allowedColumns = Array.isArray(options.allowedColumns)
            ? options.allowedColumns.slice() : null;
        if (!trigger || !panel) return null;
        var settings = normalize(
            options.initial || load(storageKey, allowedColumns), allowedColumns);

        function renderPanel() {
            panel.innerHTML = panelHtml(settings, allowedColumns);
        }

        function onMove(event) {
            apply(reorder(settings, event.detail.from, event.detail.to, allowedColumns, event.detail.keyboard), true);
        }
        // 恢复默认：调用方可传自己的默认配置（国内期货 T 形盘有独立默认）；不传则用美股默认。
        function onReset() {
            var next = normalize(options.defaults || null, allowedColumns);
            next.panelOpen = settings.panelOpen;
            apply(next, true);
        }

        function renderQuick() {
            if (!quickRoot) return;
            var labels = {};
            definitions(allowedColumns).forEach(function (column) { labels[column.key] = column.label; });
            quickRoot.innerHTML = orderedKeys(settings, allowedColumns).filter(function (key) {
                return settings.quickColumns.indexOf(key) >= 0;
            }).map(function (key) {
                var active = settings.columns.indexOf(key) >= 0;
                return '<button type="button" class="us-market-option-t-quick-button'
                    + (active ? ' is-active' : '') + '" data-usm-option-t-quick-toggle="'
                    + escapeHtml(key) + '" aria-pressed="' + (active ? 'true' : 'false')
                    + '">' + escapeHtml(labels[key] || key) + '</button>';
            }).join('');
            quickRoot.hidden = !settings.quickColumns.length;
        }

        function notify() {
            if (typeof options.onChange === 'function') {
                options.onChange(clone(settings, allowedColumns));
            }
        }

        function apply(next, persist) {
            settings = normalize(next, allowedColumns);
            if (persist) save(settings, storageKey, allowedColumns);
            renderPanel();
            renderQuick();
            notify();
        }

        function setOpen(open, persist) {
            settings.panelOpen = Boolean(open);
            panel.hidden = !settings.panelOpen;
            trigger.setAttribute('aria-expanded', settings.panelOpen ? 'true' : 'false');
            if (persist !== false) save(settings, storageKey, allowedColumns);
        }

        function onTrigger(event) {
            event.stopPropagation();
            setOpen(panel.hidden);
        }

        function onPanelClick(event) { event.stopPropagation(); }

        function onPanelChange(event) {
            var input = event.target.closest('[data-usm-option-t-column-toggle]');
            var quickInput = event.target.closest('[data-usm-option-t-column-quick]');
            if (!input && !quickInput) return;
            var next = clone(settings, allowedColumns);
            if (quickInput) {
                var quickKey = quickInput.getAttribute('data-usm-option-t-column-quick');
                if (quickInput.checked) {
                    if (next.quickColumns.indexOf(quickKey) < 0) next.quickColumns.push(quickKey);
                } else {
                    next.quickColumns = next.quickColumns.filter(function (key) {
                        return key !== quickKey;
                    });
                }
            } else {
                var key = input.getAttribute('data-usm-option-t-column-toggle');
                if (input.checked) {
                    if (next.columns.indexOf(key) < 0) next.columns.push(key);
                } else {
                    if (next.columns.length <= 1) {
                        input.checked = true;
                        return;
                    }
                    next.columns = next.columns.filter(function (column) { return column !== key; });
                }
            }
            apply(next, true);
        }

        function onQuickClick(event) {
            var button = event.target.closest('[data-usm-option-t-quick-toggle]');
            if (!button) return;
            var key = button.getAttribute('data-usm-option-t-quick-toggle');
            var next = clone(settings, allowedColumns);
            if (next.columns.indexOf(key) >= 0) {
                if (next.columns.length <= 1) return;
                next.columns = next.columns.filter(function (column) { return column !== key; });
            } else {
                next.columns.push(key);
            }
            apply(next, true);
        }

        function onPointerDown(event) {
            if (panel.hidden || panel.contains(event.target) || trigger.contains(event.target)) return;
            setOpen(false);
        }

        function onKeyDown(event) { if (event.key === 'Escape') setOpen(false); }

        renderPanel();
        renderQuick();
        setOpen(settings.panelOpen, false);
        trigger.addEventListener('click', onTrigger);
        panel.addEventListener('qp-columns-move', onMove);
        panel.addEventListener('qp-columns-reset', onReset);
        panel.addEventListener('click', onPanelClick);
        panel.addEventListener('change', onPanelChange);
        if (quickRoot) quickRoot.addEventListener('click', onQuickClick);
        document.addEventListener('pointerdown', onPointerDown);
        document.addEventListener('keydown', onKeyDown);
        return {
            getSettings: function () { return clone(settings, allowedColumns); },
            setSettings: function (next, persist) { apply(next, persist !== false); },
            reorder: function (fromKey, targetKey) {
                var next = reorder(settings, fromKey, targetKey, allowedColumns);
                if (next.columnOrder.join('|') === settings.columnOrder.join('|')) {
                    return clone(settings, allowedColumns);
                }
                apply(next, true);
                return clone(settings, allowedColumns);
            },
            setOpen: setOpen,
            destroy: function () {
                trigger.removeEventListener('click', onTrigger);
                panel.removeEventListener('qp-columns-move', onMove);
                panel.removeEventListener('qp-columns-reset', onReset);
                panel.removeEventListener('click', onPanelClick);
                panel.removeEventListener('change', onPanelChange);
                if (quickRoot) quickRoot.removeEventListener('click', onQuickClick);
                document.removeEventListener('pointerdown', onPointerDown);
                document.removeEventListener('keydown', onKeyDown);
                setOpen(false, false);
            },
        };
    }

    return {
        STORAGE_KEY: STORAGE_KEY,
        defaults: function () { return normalize({columns: defaultColumns(), panelOpen: false}); },
        normalize: normalize,
        load: load,
        save: save,
        bind: bind,
    };
})();

window.UsMarketOptionTBoardSettings = (function () {
    'use strict';

    var STORAGE_KEY = 'us-market-option-t-board-amount-settings-v1';
    var KEYS = ['amountGreyMaxWan', 'amountBlueMaxWan', 'amountOrangeMaxWan', 'amountPurpleMaxWan'];
    var DEFAULTS = {
        amountGreyMaxWan: 2,
        amountBlueMaxWan: 5,
        amountOrangeMaxWan: 50,
        amountPurpleMaxWan: 500,
        replayTimelineWidth: 1180,
    };

    function clone(value) { return Object.assign({}, value || {}); }

    function normalize(source) {
        source = source && typeof source === 'object' ? source : {};
        var result = {};
        var previous = null;
        KEYS.forEach(function (key) {
            var value = Number(source[key]);
            if (!Number.isFinite(value) || value < 0) value = DEFAULTS[key];
            if (previous != null && value <= previous) value = previous + 0.01;
            result[key] = value;
            previous = value;
        });
        var replayWidth = Number(source.replayTimelineWidth);
        result.replayTimelineWidth = Number.isFinite(replayWidth)
            ? Math.max(820, Math.min(1800, Math.round(replayWidth / 20) * 20))
            : DEFAULTS.replayTimelineWidth;
        return result;
    }

    function paletteColor(name) {
        return window.QP && typeof window.QP.c === 'function'
            ? window.QP.c(name) : '';
    }

    function formatNumber(value) { return String(Number(value)); }

    function thresholdInput(key, settings, label) {
        return '<input class="us-market-hot-options-threshold-input" type="number"'
            + ' min="0" step="any" value="' + formatNumber(settings[key]) + '"'
            + ' data-usm-option-t-style-threshold="' + key + '"'
            + ' aria-label="' + label + '">';
    }

    function fieldHtml(label, colorName, description, key, settings) {
        var color = paletteColor(colorName);
        return '<div class="us-market-hot-options-threshold-row">'
            + '<span class="us-market-hot-options-fixed-swatch"'
            + (color ? ' style="--usm-hot-options-fixed-color:' + color + '"' : '')
            + ' aria-hidden="true"></span>'
            + '<b class="us-market-hot-options-threshold-label">' + label + '</b>'
            + '<span class="us-market-hot-options-threshold-range">'
            + description(settings, key) + '</span></div>';
    }

    function panelHtml(settings) {
        return '<div class="us-market-hot-options-style-header">'
            + '<div><strong>T形看板设置</strong>'
            + '<small>金额阈值和回放条宽度修改后立即生效，并保存在当前浏览器。</small></div>'
            + '<button type="button" class="us-market-hot-options-style-close"'
            + ' data-usm-option-t-style-close aria-label="关闭 T 形看板设置">×</button></div>'
            + '<section class="us-market-hot-options-style-section">'
            + '<div class="us-market-hot-options-style-section-head">'
            + '<strong>分钟回放条</strong>'
            + '<small>固定外框宽度；切换个股时，时间轴、异动点和覆盖比例都不再伸缩。</small></div>'
            + '<label class="us-market-option-replay-width-setting">回放条宽度'
            + '<input type="number" min="820" max="1800" step="20" value="'
            + formatNumber(settings.replayTimelineWidth) + '"'
            + ' data-usm-option-replay-width aria-label="回放条宽度（像素）">'
            + '<span>px（820–1800）</span></label></section>'
            + '<section class="us-market-hot-options-style-section is-amount">'
            + '<div class="us-market-hot-options-style-section-head">'
            + '<strong>期权成交额（单位：万元）</strong>'
            + '<small>当前默认阈值为 2 / 5 / 50 / 500 万元，酒红色表示达到最高档；灰色只用于 5m、15m 金额。</small></div>'
            + '<div class="us-market-hot-options-threshold-grid">'
            + fieldHtml('灰色', 'GREY_7', function (value) {
                return '5m/15m 金额 ≤ ' + thresholdInput('amountGreyMaxWan', value,
                    '灰色金额上限') + ' 万元';
            }, 'amountGreyMaxWan', settings)
            + fieldHtml('蓝色', 'BLUE_HEAVY', function (value) {
                return '金额小于 ' + thresholdInput('amountBlueMaxWan', value,
                    '蓝色金额上限') + ' 万元（5m/15m 为大于灰色上限）';
            }, 'amountBlueMaxWan', settings)
            + fieldHtml('橙色', 'ORANGE_HEAVY', function (value) {
                return '金额 ≥ ' + formatNumber(value.amountBlueMaxWan) + ' 万元，且小于 '
                    + thresholdInput('amountOrangeMaxWan', value, '橙色金额上限') + ' 万元';
            }, 'amountOrangeMaxWan', settings)
            + fieldHtml('紫色', 'PURPLE_HEAVY', function (value) {
                return '金额 ≥ ' + formatNumber(value.amountOrangeMaxWan) + ' 万元，且小于 '
                    + thresholdInput('amountPurpleMaxWan', value, '紫色金额上限') + ' 万元';
            }, 'amountPurpleMaxWan', settings)
            + fieldHtml('酒红色', 'RED_WINE_DARK', function (value) {
                return '金额 ≥ ' + formatNumber(value.amountPurpleMaxWan) + ' 万元';
            }, null, settings)
            + '</div></section>'
            + '<div class="us-market-hot-options-style-footer">'
            + '<button type="button" class="us-market-hot-options-style-reset"'
            + ' data-usm-option-t-style-reset>恢复默认设置</button>'
            + '<span>阈值必须从小到大排列；颜色固定为系统色板。</span></div>';
    }

    function load() {
        var settings = clone(DEFAULTS);
        try {
            var raw = window.localStorage.getItem(STORAGE_KEY);
            if (raw) settings = JSON.parse(raw);
        } catch (_) { /* 存储不可用时回退默认值 */ }
        return normalize(settings);
    }

    function save(settings) {
        var normalized = normalize(settings);
        try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized)); }
        catch (_) { /* 存储不可用时仅本次页面生效 */ }
        return normalized;
    }

    function bind(options) {
        options = options || {};
        var root = options.root;
        var trigger = options.trigger;
        var panel = options.panel;
        if (!root || !trigger || !panel) return null;
        var settings = normalize(options.initial || load());
        var originalParent = panel.parentNode;
        var originalNextSibling = panel.nextSibling;

        function panelWidth() {
            var zoom = parseFloat(document.documentElement.style.zoom) || 1;
            var viewportWidth = (Number(window.innerWidth) || 1280) / zoom;
            return Math.min(panel.scrollWidth || panel.offsetWidth || 620,
                Math.max(320, viewportWidth - 16));
        }

        function positionPanel() {
            if (panel.hidden) return;
            panel.style.width = 'max-content';
            var width = panelWidth();
            var box = typeof window.computeAnchoredBox === 'function'
                ? window.computeAnchoredBox(trigger, {
                    width: width, gap: 12, anchorVertical: true,
                    height: panel.offsetHeight || panel.scrollHeight || 360,
                }) : {left: 8, top: '8px', transform: 'none', width: width, maxHeight: null};
            panel.style.left = box.left + 'px';
            panel.style.top = box.top;
            panel.style.transform = box.transform;
            panel.style.width = box.width + 'px';
            if (box.maxHeight) panel.style.maxHeight = box.maxHeight + 'px';
        }

        function renderPanel() { panel.innerHTML = panelHtml(settings); }
        function setOpen(open) {
            panel.hidden = !open;
            trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
            if (open) { renderPanel(); positionPanel(); }
        }
        function apply(next, persist) {
            settings = normalize(next);
            if (persist) save(settings);
            renderPanel();
            if (!panel.hidden) positionPanel();
            if (typeof options.onChange === 'function') options.onChange(clone(settings));
        }
        function onTrigger(event) { event.stopPropagation(); setOpen(panel.hidden); }
        function onPanelClick(event) {
            if (event.target.closest('[data-usm-option-t-style-close]')) {
                setOpen(false);
            } else if (event.target.closest('[data-usm-option-t-style-reset]')) {
                apply(DEFAULTS, true);
            }
        }
        function onPanelChange(event) {
            var replayWidthInput = event.target.closest('[data-usm-option-replay-width]');
            if (replayWidthInput) {
                var widthSettings = clone(settings);
                widthSettings.replayTimelineWidth = replayWidthInput.value;
                apply(widthSettings, true);
                return;
            }
            var input = event.target.closest('[data-usm-option-t-style-threshold]');
            if (!input || !Object.prototype.hasOwnProperty.call(settings, input.dataset.usmOptionTStyleThreshold)) {
                return;
            }
            var next = clone(settings);
            next[input.dataset.usmOptionTStyleThreshold] = input.value;
            apply(next, true);
        }
        function onPointerDown(event) {
            if (panel.hidden || panel.contains(event.target) || trigger.contains(event.target)) return;
            setOpen(false);
        }
        function onKeyDown(event) { if (event.key === 'Escape') setOpen(false); }

        renderPanel();
        panel.hidden = true;
        panel.setAttribute('aria-label', 'T 形看板设置');
        if (panel.parentNode !== document.body) document.body.appendChild(panel);
        trigger.addEventListener('click', onTrigger);
        panel.addEventListener('click', onPanelClick);
        panel.addEventListener('change', onPanelChange);
        document.addEventListener('pointerdown', onPointerDown);
        document.addEventListener('keydown', onKeyDown);
        window.addEventListener('resize', positionPanel);
        return {
            getSettings: function () { return clone(settings); },
            setOpen: setOpen,
            destroy: function () {
                trigger.removeEventListener('click', onTrigger);
                panel.removeEventListener('click', onPanelClick);
                panel.removeEventListener('change', onPanelChange);
                document.removeEventListener('pointerdown', onPointerDown);
                document.removeEventListener('keydown', onKeyDown);
                window.removeEventListener('resize', positionPanel);
                setOpen(false);
                if (originalParent) originalParent.insertBefore(panel, originalNextSibling);
            },
        };
    }

    return {STORAGE_KEY: STORAGE_KEY, defaults: function () { return clone(DEFAULTS); },
        normalize: normalize, load: load, save: save, bind: bind};
})();
