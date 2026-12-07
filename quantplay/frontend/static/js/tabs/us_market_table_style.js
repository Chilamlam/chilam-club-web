/** 美股成分股：严格复用整体情绪 StockTableRenderer / QP_SU 视觉语义。 */
window.UsMarketTableStyle = (function () {
    'use strict';

    var c = function (name) { return window.QP.c(name); };
    var META_CONCEPT_ORDER = {'昨日强势股': 1, 'ARK持仓': 2};
    var rankColumns = [];
    for (var day = 9; day >= 0; day -= 1) rankColumns.push('rank_d' + day);

    function escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function conceptBadge(name, meta) {
        if (isMetaConcept(name)) {
            return '<span class="us-market-concept-badge is-meta" '
                + 'style="display:inline-block;margin-right:2px;padding:1px 2px;'
                + 'white-space:nowrap;color:' + c('GREY_8') + ';">' + escapeHtml(name) + '</span>';
        }
        meta = meta || {};
        var rankColors = {
            1: 'RED_WINE_DARK',
            2: 'PURPLE_HEAVY',
            3: 'ORANGE_HEAVY',
            4: 'BLUE_HEAVY',
        };
        var bg = c(rankColors[meta.rank] || 'GREY_2');
        var textColor = meta.rank >= 1 && meta.rank <= 4 ? c('WHITE') : c('BLACK');
        var text = meta.count != null
            ? String(name) + '[' + String(meta.count) + ']' : String(name);
        var css = 'display:inline-block;margin-right:2px;padding:1px 2px;white-space:nowrap;'
            + 'color:' + textColor + ';background:' + bg + ';';
        return '<span class="us-market-concept-badge" style="' + css + '">'
            + escapeHtml(text) + '</span>';
    }

    function isMetaConcept(name) {
        return Object.prototype.hasOwnProperty.call(META_CONCEPT_ORDER, name);
    }

    function renderConcepts(value, row) {
        var concepts = Array.isArray(value) ? value : [];
        var meta = row._usConceptMeta || {};
        var max = Number(row._usConceptsMax) || 3;
        var perRow = Number(row._usConceptsPerRow) || 3;
        var ordinary = concepts.filter(function (name) { return !isMetaConcept(name); });
        var selected = ordinary.concat(concepts.filter(isMetaConcept)).slice(0, max);
        var lines = [];
        for (var index = 0; index < selected.length; index += perRow) {
            lines.push('<span class="us-market-concept-line">'
                + selected.slice(index, index + perRow).map(function (name) {
                    return conceptBadge(name, meta[name]);
                }).join('') + '</span>');
        }
        var html = lines.join('');
        return {
            text: html || conceptBadge('-', {}),
            color: c('BLACK'),
            align: 'left',
            padding: '1px 2px',
        };
    }

    function renderName(value, row) {
        var ticker = escapeHtml(row.ticker || row.code || '');
        var company = escapeHtml(value || '');
        var code = escapeHtml(row.code || '');
        var title = escapeHtml((row.ticker || '') + ' ' + (value || ''));
        return {
            text: '<span class="stock-name-link us-market-stock-name" data-stock-code="'
                + code + '" data-stock-name="' + title + '" data-stock-market="US" title="' + title + '">'
                + '<b>' + ticker + '</b>' + (company ? '<span>' + company + '</span>' : '')
                + '</span>',
            color: QP_SU.nameColor(row.code),
            bold: true,
            align: 'left',
            padding: '1px 3px',
        };
    }

    function renderSession(value) {
        var labels = {
            pre: '盘前', regular: '盘中', after: '盘后', overnight: '夜盘',
            closed: '休市', missing: '—',
        };
        var text = labels[String(value || '').toLowerCase()] || '—';
        return {
            text: text,
            color: c(value === 'regular' ? 'RED_HEAVY' : 'BLUE_HEAVY'),
            bg: c('WHITE'),
        };
    }

    function renderAtmBest(value, row, field) {
        var rendered = (field === 'atm_best_pct_change'
            ? QP_SU.pctChg : QP_SU.intervalPctChg)(value, row);
        var sideField = field === 'atm_best_pct_change'
            ? 'atm_best_side' : 'atm_best_side_' + field.replace('atm_best_pct_', '');
        var side = row && row[sideField] === 'PUT' ? '沽' : (
            row && row[sideField] === 'CALL' ? '购' : '');
        if (side && rendered && rendered.text != null) rendered.text = side + ' ' + rendered.text;
        return rendered;
    }

    function renderLeverage(value) {
        if (value == null || value === '') return QP_SU.plain(null);
        var number = Number(value);
        if (!Number.isFinite(number)) return QP_SU.plain(null);
        return {
            text: number.toFixed(number >= 10 ? 1 : 2) + '×',
            color: c(number >= 5 ? 'RED_HEAVY' : 'ORANGE_HEAVY'),
            bold: number >= 5,
        };
    }

    // 美股市值分档（用户 2026-10-03 定，单位美元）：<200 亿灰底白字弱化（起因 MARA 约 48 亿
    // 进了热门期权主表）；之上只用字色、白底，沿用金额色阶的递进顺序：
    // 200~500 亿黑、500~2000 亿蓝、2000~5000 亿橙、5000 亿~1 万亿紫、≥1 万亿酒红加粗。
    var US_MARKET_CAP_TIERS = [
        {below: 200e8, color: 'WHITE', bg: 'GREY_8'},
        {below: 500e8, color: 'BLACK'},
        {below: 2000e8, color: 'BLUE_HEAVY'},
        {below: 5000e8, color: 'ORANGE_HEAVY'},
        {below: 10000e8, color: 'PURPLE_HEAVY'},
        {below: Infinity, color: 'RED_WINE_DARK', bold: true},
    ];

    function renderMarketCap(value, row) {
        var cell = QP_SU.freeMv(value, row);
        var number = Number(value);
        if (value == null || value === '' || !Number.isFinite(number)) return cell;
        var tier = US_MARKET_CAP_TIERS.find(function (item) { return number < item.below; });
        cell.color = c(tier.color);
        cell.bg = c(tier.bg || 'WHITE');
        cell.bold = Boolean(tier.bold);
        return cell;
    }

    var FIELD = {
        market_cap: renderMarketCap,
        turnover: QP_SU.turnover,
        wave_pct_10: QP_SU.offset10,
        wave_pct_30: QP_SU.offset30,
        concepts_display: renderConcepts,
        name: renderName,
        concept_analysis: QP_SU.hotConceptTrigger,
        // 盘前催化：单元格只放“查看”，方向、日期与来源交给 UsCatalystPopup。
        '盘前催化': function (value, row) {
            return window.UsCatalystStyle
                ? window.UsCatalystStyle.renderCell(value, row)
                : QP_SU.plain('');
        },
        current_pct_change: QP_SU.pctChg,
        price_session: renderSession,
        current_price: QP_SU.price,
        stock_pct_5m: QP_SU.intervalPctChg,
        stock_pct_15m: QP_SU.intervalPctChg,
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
        atm_leverage_5m: renderLeverage,
        atm_leverage_15m: renderLeverage,
        atm_turnover: QP_SU.turnover,
    };
    rankColumns.forEach(function (column) { FIELD[column] = QP_SU.rankD; });

    var HEAD_MAP = {
        market_cap: '市值',
        turnover: '金额',
        wave_pct_10: '10日单波',
        wave_pct_30: '30日单波',
        concepts_display: '概念',
        name: '名字',
        concept_analysis: '概念分析',
        '盘前催化': '盘前催化',
        current_pct_change: '实时',
        price_session: '时段',
        current_price: '实时价',
        stock_pct_5m: '股5m',
        stock_pct_15m: '股15m',
        pre_pct_change: '盘前%',
        regular_pct_change: '盘中%',
        after_pct_change: '盘后%',
        overnight_pct_change: '夜盘%',
        atm_call_pct_change: 'ATM购日',
        atm_call_pct_5m: 'ATM购5m',
        atm_call_pct_15m: 'ATM购15m',
        atm_put_pct_change: 'ATM沽日',
        atm_put_pct_5m: 'ATM沽5m',
        atm_put_pct_15m: 'ATM沽15m',
        atm_best_pct_change: 'ATM最强日',
        atm_best_pct_5m: 'ATM最强5m',
        atm_best_pct_15m: 'ATM最强15m',
        atm_leverage_5m: 'ATM杠杆5m',
        atm_leverage_15m: 'ATM杠杆15m',
        atm_turnover: 'ATM日额',
    };
    rankColumns.forEach(function (column) {
        var value = Number(column.replace('rank_d', ''));
        HEAD_MAP[column] = value === 0 ? '今R' : value + 'R';
    });

    // Top N 入选由独立下拉框决定；表头只在已选小集合内本地排序。
    var SORTABLE = {
        market_cap: 'desc', turnover: 'desc', wave_pct_10: 'desc',
        wave_pct_30: 'desc', current_pct_change: 'desc',
        stock_pct_5m: 'desc', stock_pct_15m: 'desc',
        pre_pct_change: 'desc', regular_pct_change: 'desc',
        after_pct_change: 'desc', overnight_pct_change: 'desc',
        atm_best_pct_change: 'desc', atm_best_pct_5m: 'desc',
        atm_best_pct_15m: 'desc', atm_leverage_5m: 'desc',
        atm_leverage_15m: 'desc',
        atm_call_pct_change: 'desc', atm_call_pct_5m: 'desc',
        atm_call_pct_15m: 'desc', atm_put_pct_change: 'desc',
        atm_put_pct_5m: 'desc', atm_put_pct_15m: 'desc',
        atm_turnover: 'desc',
    };
    rankColumns.forEach(function (column) { SORTABLE[column] = 'asc'; });

    function renderCell(field, value, row) {
        if (field === 'atm_best_pct_change' || field === 'atm_best_pct_5m'
                || field === 'atm_best_pct_15m') return renderAtmBest(value, row, field);
        return (FIELD[field] || QP_SU.plain)(value, row);
    }

    function headerBg(field) {
        if (field === 'price_session' || field === 'current_price') return c('BLUE_3');
        if (field === 'stock_pct_5m' || field === 'stock_pct_15m') {
            return c('ORANGE_NORMAL');
        }
        if (field === 'pre_pct_change' || field === 'regular_pct_change'
                || field === 'after_pct_change' || field === 'overnight_pct_change') {
            return c('YELLOW_NORMAL');
        }
        if (field.indexOf('atm_call_') === 0) return c('RED_0');
        if (field.indexOf('atm_put_') === 0) return c('GREEN_0');
        if (field.indexOf('atm_best_') === 0 || field.indexOf('atm_leverage_') === 0) {
            return c('PURPLE_3');
        }
        if (field === 'atm_turnover') return c('PURPLE_3');
        if (field === 'market_cap') return c('GREY_NORMAL');
        if (field === 'turnover' || field === 'current_pct_change') return c('ORANGE_NORMAL');
        if (field === 'wave_pct_10' || field === 'wave_pct_30') return c('YELLOW_HEAVY');
        if (field === 'concepts_display' || rankColumns.indexOf(field) >= 0) return c('BLUE_3');
        if (field === '盘前催化') return c('BLUE_0');
        return '';
    }

    function enrichConcepts(rows) {
        var counts = {};
        rows.forEach(function (row) {
            (row.concepts_display || []).forEach(function (name) {
                if (isMetaConcept(name)) return;
                counts[name] = (counts[name] || 0) + 1;
            });
        });
        var ordered = Object.keys(counts).sort(function (left, right) {
            return counts[right] - counts[left] || left.localeCompare(right);
        });
        var meta = {};
        ordered.forEach(function (name, index) {
            meta[name] = {rank: index + 1, count: counts[name], showRank: index + 1};
        });
        rows.forEach(function (row) {
            row._usConceptMeta = meta;
            row.concepts_display = (row.concepts_display || []).slice().sort(function (left, right) {
                var leftMeta = isMetaConcept(left);
                var rightMeta = isMetaConcept(right);
                if (leftMeta !== rightMeta) return leftMeta ? 1 : -1;
                if (leftMeta) return META_CONCEPT_ORDER[left] - META_CONCEPT_ORDER[right];
                return (counts[right] || 0) - (counts[left] || 0) || left.localeCompare(right);
            });
        });
        return rows;
    }

    return {
        COL_ORDER: ['market_cap', 'turnover', 'price_session', 'current_price',
            'stock_pct_5m', 'stock_pct_15m',
            'pre_pct_change', 'regular_pct_change', 'after_pct_change',
            'overnight_pct_change', 'wave_pct_10', 'wave_pct_30']
            .concat(rankColumns)
            .concat(['concept_analysis', 'name', '盘前催化', 'current_pct_change',
                'atm_best_pct_change', 'atm_best_pct_5m', 'atm_leverage_5m',
                'atm_best_pct_15m', 'atm_leverage_15m',
                'atm_call_pct_change', 'atm_call_pct_5m', 'atm_call_pct_15m',
                'atm_put_pct_change', 'atm_put_pct_5m', 'atm_put_pct_15m',
                'atm_turnover', 'concepts_display']),
        HEAD_MAP: HEAD_MAP,
        SORTABLE: SORTABLE,
        renderCell: renderCell,
        headerBg: headerBg,
        storageKey: 'us-market-leaderboard',
        sortCycle: 'tri',
        thPadding: '0 1px',
        tdPadding: '1px 0',
        rankColumns: rankColumns,
        isMetaConcept: isMetaConcept,
        conceptBadge: conceptBadge,
        enrichConcepts: enrichConcepts,
    };
})();
