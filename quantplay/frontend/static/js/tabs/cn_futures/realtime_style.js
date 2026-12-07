/** 国内期货热门期权表：复用美股热门期权的单元格色板与密度。 */
window.CnFuturesRealtimeStyle = (function () {
    'use strict';

    var base = window.UsMarketRealtimeStyle.hotOptions;
    var amountDefaults = {futuresA: 50, futuresB: 500, optionsA: 3000, optionsB: 10000};
    var cols = [
        'atm_expiry_date',
        'ticker', 'name', 'current_pct_change', 'current_price',
        'underlying_turnover', 'avg_turnover_5d',
        'stock_pct_5m', 'stock_pct_15m',
        'tracked_prev_option_turnover', 'tracked_option_turnover',
        'tracked_call_turnover', 'tracked_put_turnover',
        'atm_call_pct_change', 'atm_call_turnover', 'atm_put_pct_change', 'atm_put_turnover',
        'atm_iv', 'iv_percentile_30d', 'iv_change_1d_pp',
        'iv_change_5d_pp', 'iv_change_5d_pct', 'iv_rhythm_5d', 'iv_start_percentile',
    ];
    var defaults = cols.filter(function (field) {
        return field !== 'stock_pct_5m' && field !== 'stock_pct_15m';
    });
    var heads = Object.assign({}, base.HEAD_MAP, {
        ticker: '最近合约', name: '品种', current_pct_change: '当日',
        current_price: '现价', underlying_turnover: '总额',
        avg_turnover_5d: '五日均额', stock_pct_5m: '5m',
        stock_pct_15m: '15m', tracked_prev_option_turnover: '期权昨额',
        tracked_option_turnover: '期权总额', tracked_call_turnover: '购总额',
        tracked_put_turnover: '沽总额', tracked_call_turnover_5m: '购额5m',
        atm_call_pct_change: '涨跌幅', atm_call_turnover: '成交额',
        atm_put_pct_change: '涨跌幅', atm_put_turnover: '成交额', atm_expiry_date: '最近档到期',
        atm_iv: '数值', iv_percentile_30d: '分位30日', iv_change_1d_pp: '今日IVΔpp',
        iv_change_5d_pp: 'Δpp', iv_change_5d_pct: 'Δ%',
        iv_rhythm_5d: '5日节奏', iv_start_percentile: '起步分位数',
    });
    var sortable = {};
    cols.forEach(function (field) {
        sortable[field] = ['ticker', 'name', 'atm_expiry_date'].indexOf(field) >= 0
            ? 'asc' : 'desc';
    });
    sortable.universe_rank = 'asc';
    sortable.atm_daily_pct_change = 'desc';
    sortable.iv_warming = 'desc';
    sortable.iv_change_5d_pct = 'desc';

    function signed(value) {
        return (value > 0 ? '+' : '') + Number(value).toFixed(2);
    }

    function directionColor(value) {
        return window.QP.c(value > 0 ? 'RED_HEAVY' : value < 0 ? 'GREEN_HEAVY' : 'GREY_7');
    }

    function renderCell(field, value, row) {
        if (field === 'name') {
            var name = String(value == null ? '' : value).replace(/\s*[（(][^（）()]*[）)]/g, '').trim();
            var renderedName = base.renderCell(field, name, row);
            renderedName.bold = true;
            return renderedName;
        }
        if (field === 'current_pct_change') {
            var change = Number(value);
            if (value == null || value === '' || !Number.isFinite(change)) {
                return {text: '—', color: window.QP.c('GREY_7'), bg: window.QP.c('WHITE')};
            }
            // 期货当日波幅使用独立阈值；原始值为比例，3%对应0.03。
            var background = change >= 0.05 ? 'PURPLE_5' : change >= 0.03 ? 'RED_5'
                : change <= -0.05 ? 'GREEN_9' : change <= -0.03 ? 'GREEN_5' : 'WHITE';
            return {text: (change >= 0 ? '+' : '') + (change * 100).toFixed(2) + '%',
                bg: window.QP.c(background), color: background === 'WHITE'
                    ? directionColor(change) : window.QP.c('WHITE')};
        }
        if (field === 'atm_call_pct_change' || field === 'atm_put_pct_change') {
            return base.renderAtmPctChange(value, row, field + '_rank');
        }
        if (['underlying_turnover', 'avg_turnover_5d', 'tracked_prev_option_turnover',
            'tracked_option_turnover', 'tracked_call_turnover', 'tracked_put_turnover',
            'atm_call_turnover', 'atm_put_turnover'].indexOf(field) >= 0) {
            var rendered = base.renderTurnover(value, row, field + '_rank', 30);
            var settings = row._amountColors || amountDefaults;
            var futures = field === 'underlying_turnover' || field === 'avg_turnover_5d';
            var unit = futures ? 100000000 : 10000;
            var a = settings[futures ? 'futuresA' : 'optionsA'] * unit;
            var b = settings[futures ? 'futuresB' : 'optionsB'] * unit;
            if (value != null && Number.isFinite(Number(value))) rendered.color = window.QP.c(
                Number(value) <= a ? 'BLUE_HEAVY' : Number(value) >= b ? 'RED_WINE_DARK' : 'ORANGE_HEAVY');
            return rendered;
        }
        if (field === 'atm_iv' || field === 'iv_start_percentile' || field === 'iv_percentile_30d') {
            return {text: value == null ? '—' : Number(value).toFixed(field === 'atm_iv' ? 2 : 0) + '%',
                color: window.QP.c('BLACK')};
        }
        if (['iv_change_1d_pp', 'iv_change_5d_pp', 'iv_change_5d_pct'].indexOf(field) >= 0) {
            var badge = value != null && field !== 'iv_change_5d_pct'
                ? base.renderRankBadge(row, field + '_rank', 30) : '';
            return {text: value == null ? '—' : signed(value) + (field === 'iv_change_5d_pct' ? '%' : 'pp') + badge,
                color: directionColor(value)};
        }
        if (field === 'iv_rhythm_5d') {
            if (!Array.isArray(value) || value.length !== 5) {
                return {text: '—', color: window.QP.c('GREY_7')};
            }
            var label = value.map(function (step) { return step > 0 ? '涨' : step < 0 ? '跌' : '平'; }).join('、');
            var upDays = Number(row.iv_up_days_5d);
            // 标签仅强调上涨次数；持续升温初筛仍使用后端的完整规则。
            var countStyle = upDays >= 4 ? ' style="background-color:'
                + window.QP.c(upDays === 5 ? 'PURPLE_9' : 'ORANGE_9')
                + ';color:' + window.QP.c('WHITE') + ';font-weight:600"' : '';
            return {text: '<span class="cnf-iv-rhythm"><span class="cnf-iv-steps" role="img" aria-label="由早到晚：' + label + '">'
                + value.map(function (step) {
                    return '<span class="cnf-iv-step" aria-hidden="true" style="background-color:'
                        + window.QP.c(step > 0 ? 'RED_2' : step < 0 ? 'GREEN_2' : 'GREY_3') + '"></span>';
                }).join('') + '</span><span class="cnf-iv-count"' + countStyle + '>' + upDays + '/5</span></span>',
                color: window.QP.c('BLACK')};
        }
        if (field === 'atm_expiry_date') {
            var days = row && row.atm_expiry_days;
            return {
                text: value ? String(value).slice(5, 10) + (days == null ? '' : ' · ' + Number(days) + '天') : '—',
                color: days != null && days <= 7 ? window.QP.c('BLUE_5') : window.QP.c('BLACK'),
            };
        }
        return base.renderCell(field, value, row);
    }

    function headerBg(field) {
        if (['name', 'current_pct_change', 'current_price',
            'underlying_turnover', 'avg_turnover_5d'].indexOf(field) >= 0) {
            return window.QP.c('ORANGE_LIGHT');
        }
        if (field.indexOf('tracked_') === 0) return window.QP.c('PURPLE_3');
        return base.headerBg(field);
    }

    return {
        AMOUNT_DEFAULTS: amountDefaults,
        COL_ORDER: cols,
        DEFAULT_COLUMNS: defaults,
        HEAD_MAP: heads,
        COLUMN_LABELS: Object.assign({}, heads, {atm_iv: 'IV数值', iv_percentile_30d: 'IV分位30日',
            iv_change_5d_pp: '5日IVΔpp', iv_change_5d_pct: '5日IVΔ%',
            atm_call_pct_change: 'ATM购日涨跌幅', atm_call_turnover: 'ATM购日成交额',
            atm_put_pct_change: 'ATM沽日涨跌幅', atm_put_turnover: 'ATM沽日成交额'}),
        HEADER_GROUPS: [{label: 'IV', columns: ['atm_iv', 'iv_percentile_30d']},
            {label: '5日IV', columns: ['iv_change_5d_pp', 'iv_change_5d_pct']},
            {label: 'ATM购日', columns: ['atm_call_pct_change', 'atm_call_turnover']},
            {label: 'ATM沽日', columns: ['atm_put_pct_change', 'atm_put_turnover']}],
        SORTABLE: sortable,
        sortValueExtractor: function (field, value, row) {
            return field === 'iv_rhythm_5d' ? row.iv_up_days_5d : value;
        },
        renderCell: renderCell,
        headerBg: headerBg,
        sortCycle: 'tri',
        thPadding: '0 1px',
        tdPadding: '1px 0',
        storageKey: 'cn-futures-hot-options-table-v1',
    };
})();
