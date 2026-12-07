/** 核心期权（2026-10-07）：原热门期权面板 realtime_panel.js 的整份复制（热门期权 2026-11-06 删除，本文件独立维护），主表与回放只看当日科技焦点池（接口 scope=focus），
 * 元素都在 #us-market-core-options-scope 之内；本地设置键独立，列配置/样式阈值/T 形列设置与核心期权共用。 */
window.UsMarketCoreOptionsPanel = (function () {
    'use strict';

    function escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function paletteColor(name) {
        return window.QP && typeof window.QP.c === 'function'
            ? window.QP.c(name) : 'currentColor';
    }

    function sessionLabel(value) {
        return ({pre: '盘前', regular: '盘中', after: '盘后', overnight: '夜盘', closed: '休市'})[value] || '未知';
    }

    function timeLabel(value) {
        if (!value) return '—';
        var date = new Date(value);
        if (Number.isNaN(date.getTime())) return String(value);
        return date.toLocaleString('zh-CN', {hour12: false});
    }

    function cacheSet(cache, key, value, limit) {
        if (cache.has(key)) cache.delete(key);
        cache.set(key, value);
        while (cache.size > limit) cache.delete(cache.keys().next().value);
    }

    var US_WATCHLIST_KEY = 'us-market-watchlist-codes-v1';

    function canonicalUsStockCode(value) {
        var code = String(value || '').trim().toUpperCase();
        if (!code) return '';
        return code.indexOf('US.') === 0 ? code : 'US.' + code;
    }

    function loadUsWatchlist() {
        try {
            var parsed = JSON.parse(localStorage.getItem(US_WATCHLIST_KEY) || '[]');
            return Array.isArray(parsed) ? parsed.map(function (value) {
                return canonicalUsStockCode(value);
            }).filter(Boolean) : [];
        } catch (_) { return []; }
    }

    function saveUsWatchlist(codes) {
        var unique = [];
        (codes || []).forEach(function (value) {
            var code = canonicalUsStockCode(value);
            if (code && unique.indexOf(code) < 0) unique.push(code);
        });
        try { localStorage.setItem(US_WATCHLIST_KEY, JSON.stringify(unique.slice(0, 100))); }
        catch (_) { /* 存储不可用时仅本次页面生效 */ }
        return unique.slice(0, 100);
    }

    function maxAvailableNumber(first, second) {
        var values = [first, second].map(function (value) {
            if (value === null || value === undefined || value === '') return null;
            var numberValue = Number(value);
            return Number.isFinite(numberValue) ? numberValue : null;
        }).filter(function (value) { return value !== null; });
        return values.length ? Math.max.apply(Math, values) : null;
    }

    var OPTION_TREND_COLUMNS = new Set([
        'tracked_prev_option_turnover', 'tracked_option_turnover',
        'tracked_call_turnover', 'tracked_put_turnover',
        'atm_call_pct_change', 'atm_call_pct_5m', 'atm_call_leverage_5m',
        'atm_put_pct_change', 'atm_put_pct_5m', 'atm_put_leverage_5m',
        'atm_expiry_date',
        'otm5_call_pct_change', 'otm5_call_pct_5m', 'otm5_call_pct_15m',
        'otm5_put_pct_change', 'otm5_put_pct_5m', 'otm5_put_pct_15m',
    ]);

    // 左侧核心期权表的涨幅/金额列只保存“角色字段”，右侧 T 形表则按
    // contract_code 展示完整合约。这里集中维护两者的映射，避免从列名
    // 猜测合约；历史日级行没有 *_code 时，保留 role 供详情 payload 回填。
    function hotOptionTrendTarget(column, row) {
        var match = String(column || '').match(/^(atm|otm5)_(call|put)_/);
        if (!match) return null;
        var role = match[1] + '_' + match[2];
        var code = row && row[role + '_code'];
        return {
            contractCode: code == null || code === '' ? null : String(code),
            optionSide: match[2].toUpperCase(),
            optionRole: role,
        };
    }

    function hotOptionBestAtmTarget(row) {
        if (!row) return null;
        var candidates = [{
            role: 'atm_call', side: 'CALL', value: finiteNumber(row.atm_call_pct_change),
            code: row.atm_call_code,
        }, {
            role: 'atm_put', side: 'PUT', value: finiteNumber(row.atm_put_pct_change),
            code: row.atm_put_code,
        }].filter(function (item) { return item.value !== null; });
        if (!candidates.length) return null;
        candidates.sort(function (left, right) {
            return right.value - left.value || (left.side === 'CALL' ? -1 : 1);
        });
        var best = candidates[0];
        return {
            contractCode: best.code == null || best.code === '' ? null : String(best.code),
            optionSide: best.side,
            optionRole: best.role,
        };
    }
    /**
     * 概念列配色元信息（对齐 A 股「昨概念」列，stock_style_units.js 的 prevConcept）：按当前显示行统计
     * 每个主概念的只数并排名；第一紫、第二橙、第三蓝，只有 1 只灰底黑字，其余按相邻概念组深灰紫/浅蓝交替。
     */
    function decorateConceptMeta(rows) {
        var counts = new Map();
        var order = [];
        rows.forEach(function (row) {
            var key = primaryConcept(row);
            if (!key) return;
            if (!counts.has(key)) { counts.set(key, 0); order.push(key); }
            counts.set(key, counts.get(key) + 1);
        });
        var ranked = order.slice().sort(function (a, b) {
            return counts.get(b) - counts.get(a) || order.indexOf(a) - order.indexOf(b);
        });
        var showRank = 0;
        var previous = null;
        rows.forEach(function (row) {
            var key = primaryConcept(row);
            if (key !== previous) { showRank += 1; previous = key; }
            row._core_concept = key;
            row._core_concept_count = key ? counts.get(key) : 0;
            row._core_concept_rank = key && counts.get(key) > 1 ? ranked.indexOf(key) + 1 : null;
            row._core_concept_show_rank = showRank;
        });
        return rows;
    }

    function coreConceptCell(value, row) {
        var key = row && row._core_concept;
        if (!key) return {text: '', color: paletteColor('GREY_6'), bg: ''};  // 空值留白不上底（2026-11-05 用户定）
        var count = row._core_concept_count || 0;
        var rank = row._core_concept_rank;
        var bg;
        var text = paletteColor('WHITE');
        if (count <= 1) { bg = paletteColor('GREY_2'); text = paletteColor('BLACK'); }
        else if (rank === 1) bg = paletteColor('PURPLE_6');
        else if (rank === 2) bg = paletteColor('ORANGE_6');
        else if (rank === 3) bg = paletteColor('BLUE_5');
        else bg = paletteColor(row._core_concept_show_rank % 2 === 0 ? 'GREY_PURPLE_6' : 'BLUE_2');
        var html = '<span title="' + escapeHtml(value || key) + '">' + escapeHtml(key)
            + '[' + count + ']</span>';
        return {text: html, color: text, bg: bg};
    }

    /** 行的主概念：焦点池方向的第一个（「概念」列以“、”分隔多个方向）；没有方向的行归「其他」排最后。 */
    function primaryConcept(row) {
        var text = String((row && row.focus_directions) || '').split('、')[0].trim();
        return text || '';
    }

    /**
     * 按概念归类的两种方式（2026-10-07 用户定名）：「概念均涨幅」按组内今收平均涨幅、「概念均盘前」
     * 按组内盘前平均涨幅，组从高到低排。值为排序用的行字段。
     */
    var CONCEPT_GROUP_MODES = [
        {value: 'close', label: '概念均涨幅', field: 'regular_close_pct'},
        {value: 'pre', label: '概念均盘前', field: 'pre_pct_change'},
    ];

    function conceptGroupMode(value) {
        return CONCEPT_GROUP_MODES.find(function (mode) { return mode.value === value; }) || null;
    }

    /**
     * 按概念归类（参照 A 股「概念(均收)+收」的复合排序）：概念组按组内 metricField 的平均值从高到低排；
     * 组内保持传入顺序，也就是当前表头排序（点「今收」即组内按今收排）。返回新数组，并给每行标上组序号、
     * 是否组首与组统计。
     */
    function groupRowsByConcept(rows, metricField) {
        metricField = metricField || 'regular_close_pct';
        var groups = new Map();
        (rows || []).forEach(function (row) {
            var key = primaryConcept(row);
            if (!groups.has(key)) groups.set(key, {key: key, rows: [], sum: 0, count: 0});
            var group = groups.get(key);
            group.rows.push(row);
            var metric = finiteNumber(row[metricField]);
            if (metric !== null) { group.sum += metric; group.count += 1; }
        });
        var ordered = Array.from(groups.values());
        ordered.forEach(function (group) { group.avg = group.count ? group.sum / group.count : null; });
        ordered.sort(function (a, b) {
            if (!a.key !== !b.key) return a.key ? -1 : 1;
            if (a.avg === null || b.avg === null) return a.avg === null ? (b.avg === null ? 0 : 1) : -1;
            return b.avg - a.avg;
        });
        var output = [];
        ordered.forEach(function (group, groupIndex) {
            group.rows.forEach(function (row, index) {
                output.push(Object.assign({}, row, {
                    _concept_group_index: groupIndex,
                    _concept_group_first: index === 0,
                    _concept_group_size: group.rows.length,
                    _concept_group_avg: group.avg,
                }));
            });
        });
        return output;
    }

    var HOT_QUICK_SORT_OPTIONS = [{
        label: 'ATM涨幅', value: 'atm_best_pct_change',
    }, {
        label: 'ATM涨幅5M', value: 'atm_best_pct_5m',
    }];
    /**
     * 核心期权的列配置 = 热门期权共用配置（realtime_style.js 的 hotOptions）+ 核心期权独有列
     * （2026-10-07）：「概念」= 焦点池方向（主线跟踪目录，与热力图同一套），「档位」= A档/B档/补位。
     * 数据由服务层按焦点池名单补在行上（focus_directions / focus_tier / focus_source）。
     */
    var CORE_EXTRA_COLUMNS = ['focus_directions', 'focus_tier', 'ai_signal', 'ai_last'];
    var CORE_DETAIL_VIEW_KEY = 'us-market-core-detail-view-v1';
    var CORE_KLINE_WIDTH_KEY = 'us-market-core-kline-width-v1';
    // 「AI信号」「AI末次」（2026-10-08，方案 10.6）：值由 AI 盯盘条（kline_ai_strip.js）在绘制前按股票汇总补到行上。
    var CORE_EXTRA_HEADS = {focus_directions: '概念', focus_tier: '档位', ai_signal: 'AI信号', ai_last: 'AI末次'};
    var AI_COLUMNS = ['ai_signal', 'ai_last'];
    var CORE_SOURCE_LABELS = {auto: '补位', manual: '手工', reference: '参照'};
    var coreHotStyleCache = null;

    function insertAfterKey(list, anchorKey, keys) {
        var output = (list || []).filter(function (key) { return keys.indexOf(key) < 0; });
        var index = output.indexOf(anchorKey);
        output.splice(index < 0 ? output.length : index + 1, 0, ...keys);
        return output;
    }

    function coreTierCell(value, row) {
        var source = row && row.focus_source;
        var text = value ? value + '档' : (CORE_SOURCE_LABELS[source] || '');
        return {text: text ? escapeHtml(text) : '—',
            color: paletteColor(value === 'A' ? 'RED_HEAVY' : value === 'B' ? 'BLACK' : 'GREY_NORMAL')};
    }

    /** 「AI信号」：多 N（红）空 N（绿），没有信号留空；悬停注明被复核撤回几条。
     *  点文字打开盯盘条的「全部」浮层并选中这只股票（kline_ai_strip.js 捕获 data-usm-ai-open，方案 10.9）；点空白处仍是整行行为。 */
    function aiSignalCell(row) {
        var item = row && row.ai_summary;
        if (!item) return {text: ''};
        var part = function (label, count, colorName) {
            return count ? '<span style="color:' + paletteColor(colorName) + '">' + label + count + '</span>' : '';
        };
        var note = '多信号 ' + item.long + ' 条、空信号 ' + item.short + ' 条'
            + (item.withdrawn ? '，其中被复核撤回 ' + item.withdrawn + ' 条' : '');
        return {text: '<span class="usm-ai-signal-link" data-usm-ai-open="' + escapeHtml(row.stock_code)
            + '" title="' + escapeHtml(note + '；点击查看这只股票的全部信号') + '">' + [part('多', item.long, 'RED_HEAVY'),
            part('空', item.short, 'GREEN_HEAVY')].filter(Boolean).join(' ') + '</span>', align: 'center'};
    }

    /** 「AI末次」：最后一次推送的美东时刻；距当前（实时 = 美东此刻，回放 = 游标）2 分钟内浅色底，超过 15 分钟灰字。 */
    function aiLastCell(row) {
        var item = row && row.ai_summary;
        if (!item) return {text: ''};
        var short = item.lastDir === '空';
        if (item.fresh === 'fresh') {
            return {text: escapeHtml(item.lastHm), align: 'center', color: paletteColor(short ? 'GREEN_HEAVY' : 'RED_HEAVY'),
                bg: paletteColor(short ? 'GREEN_PALE' : 'RED_PALE')};
        }
        return {text: escapeHtml(item.lastHm), align: 'center',
            color: paletteColor(item.fresh === 'stale' ? 'GREY_NORMAL' : 'BLACK')};
    }

    /** 代码列：市值 ≥1 万亿美元的代码用酒红色，与市值列最高档同色（2026-10-07 用户要求）；
     *  平值价差 > 15%（option_liquidity_low，方案第二十六节）在代码后加灰色「低」标签，悬停给出价差与每分钟成交额。 */
    var MEGA_CAP = 1e12;
    function lowLiquidityTag(row) {
        var spread = finiteNumber(row && row.atm_spread_10m);
        var turnover = finiteNumber(row && row.tracked_option_turnover);
        var minutes = finiteNumber(row && row.option_open_minutes);
        var perMinute = turnover !== null && minutes ? (turnover / 1e4 / minutes).toFixed(1) + '万美元' : '—';
        var note = '流动性差：平值认购、认沽最近 10 分钟买卖价差约 '
            + (spread === null ? '—' : (spread * 100).toFixed(0) + '%') + '（超过 15%，一买一卖成本高）；'
            + '今天在采 8 张合约平均每分钟成交 ' + perMinute;
        return ' <span title="' + escapeHtml(note) + '" style="color:' + paletteColor('GREY_NORMAL')
            + ';border:1px solid ' + paletteColor('GREY_NORMAL') + ';border-radius:3px;padding:0 2px;">低</span>';
    }
    function coreTickerCell(cell, row) {
        if (!cell) return cell;
        var cap = finiteNumber(row && row.market_cap);
        var output = cap === null || cap < MEGA_CAP ? cell : Object.assign({}, cell, {color: paletteColor('RED_WINE_DARK')});
        return row && row.option_liquidity_low ? Object.assign({}, output, {text: output.text + lowLiquidityTag(row)}) : output;
    }

    /**
     * 核心期权自己的默认列（2026-10-07 用户截图定；同日删「期权异动」，「形态」后面加「均线占比」「均线偏离」）：列设置面板 30 行（10 日单波排名、个股阶段涨幅各折叠成一行），
     * 默认显示 23 行；快捷显示沿用共用配置（10日单波排名、个股阶段涨幅、最近档到期）。只是默认值：
     * 已经存过列设置的浏览器不受影响，列设置面板里点「恢复默认」才变成这一套。成分股表跟主表共用。
     */
    function coreDefaultColumnOrder(base) {
        var groups = {};
        (base.QUICK_GROUPS || []).forEach(function (group) { groups[group.key] = group.fields || []; });
        var expand = function (keys) {
            return keys.reduce(function (output, key) { return output.concat(groups[key] || [key]); }, []);
        };
        return {
            order: expand(['wave_pct_10', 'wave_pct_30', 'wave_rank_10d', 'market_cap', 'prev_turnover',
                'tracked_call_turnover', 'tracked_put_turnover', 'atm_expiry_date',
                'watch', '盘前催化', 'focus_directions', 'name', 'focus_tier', 'ticker',
                'regular_close_pct', 'regular_open_pct_change', 'since_open_pct_change', 'stock_stage_pct',
                'current_price', 'stock_pct_5m', 'stock_pct_15m', 'ai_signal', 'ai_last', 'trend_score',
                'vwap_above_ratio', 'vwap_deviation',
                'atm_liquidity',
                'atm_call_pct_change', 'atm_call_pct_5m', 'atm_call_open_close_pct',
                'atm_put_pct_change', 'atm_put_pct_5m', 'atm_put_open_close_pct',
                'tracked_prev_option_turnover', 'tracked_option_turnover']),
            visible: ['market_cap', 'prev_turnover', 'watch', '盘前催化', 'focus_directions', 'name', 'focus_tier',
                'ticker', 'regular_close_pct', 'regular_open_pct_change', 'since_open_pct_change',
                'current_price', 'stock_pct_5m', 'stock_pct_15m', 'ai_signal', 'ai_last', 'trend_score',
                'vwap_above_ratio', 'vwap_deviation',
                'atm_liquidity',
                'atm_call_pct_change', 'atm_call_pct_5m', 'atm_put_pct_change', 'atm_put_pct_5m',
                'tracked_prev_option_turnover', 'tracked_option_turnover'],
        };
    }

    function coreHotStyle() {
        var base = window.UsMarketRealtimeStyle && window.UsMarketRealtimeStyle.hotOptions;
        if (!base) return base;
        if (coreHotStyleCache && coreHotStyleCache._base === base) return coreHotStyleCache;
        var defaults = coreDefaultColumnOrder(base);
        var all = insertAfterKey(base.COL_ORDER, 'name', CORE_EXTRA_COLUMNS);
        // 共用配置以后新增的列（核心期权默认列序里没有）接在末尾，不会丢。
        var colOrder = defaults.order.filter(function (key) { return all.indexOf(key) >= 0; })
            .concat(all.filter(function (key) { return defaults.order.indexOf(key) < 0; }));
        var heads = Object.assign({}, base.HEAD_MAP, CORE_EXTRA_HEADS);
        coreHotStyleCache = Object.assign({}, base, {
            _base: base,
            COL_ORDER: colOrder,
            HEAD_MAP: heads,
            COLUMN_DEFS: colOrder.map(function (key) { return {key: key, label: heads[key] || key}; }),
            DEFAULT_COLUMNS: defaults.visible.filter(function (key) { return colOrder.indexOf(key) >= 0; }),
            DEFAULT_COLUMN_ORDER: colOrder,
            SORTABLE: Object.assign({}, base.SORTABLE, {focus_directions: 'asc', focus_tier: 'asc',
                ai_signal: 'desc', ai_last: 'desc'}),
            // AI 两列与「形态」同属二次加工信号，表头用同一底色。
            headerBg: function (field) {
                if (typeof base.headerBg !== 'function') return '';
                return base.headerBg(AI_COLUMNS.indexOf(field) >= 0 ? 'trend_score' : field);
            },
            renderCell: function (field, value, row) {
                if (field === 'ai_signal') return aiSignalCell(row);
                if (field === 'ai_last') return aiLastCell(row);
                if (field === 'focus_directions') return coreConceptCell(value, row);
                if (field === 'focus_tier') return coreTierCell(value, row);
                if (field === 'ticker') return coreTickerCell(base.renderCell(field, value, row), row);
                return base.renderCell(field, value, row);
            },
        });
        return coreHotStyleCache;
    }

    /** 主表与成分股表的股票行：左键点行、右键股票名两个根节点委托共用（2026-10-07 成分股交互对齐）。 */
    var CORE_MEMBERS_HOST_SELECTOR = '#usm-core-members-table-host';
    var CORE_OVERVIEW_HOST_SELECTOR = '#usm-core-overview-table-host';
    var CORE_STOCK_ROW_HOSTS = ['#us-market-core-options-table-host', CORE_MEMBERS_HOST_SELECTOR,
        CORE_OVERVIEW_HOST_SELECTOR];
    /** 「盘前一览」的固定列（方案第三节）：「盘前催化」在该表表头叫「盘前消息」。 */
    var CORE_OVERVIEW_COLUMNS = ['ticker', 'name', 'focus_directions', 'focus_tier', 'current_price', 'market_cap',
        'prev_turnover', 'pre_pct_change', 'regular_open_pct_change', 'regular_close_pct', '盘前催化',
        'response_verdict'];
    var CORE_STOCK_ROW_SELECTOR = CORE_STOCK_ROW_HOSTS.map(function (host) {
        return host + ' tbody tr[data-stock-code]';
    }).join(', ');
    var CORE_STOCK_NAME_SELECTOR = CORE_STOCK_ROW_HOSTS.map(function (host) {
        return host + ' tbody tr[data-stock-code] td[data-col="name"] .us-market-realtime-stock';
    }).join(', ');

    /**
     * 题材热力图「成分股」表（core_theme_board.js）与主表完全对齐（2026-10-07 用户要求）：同一套列配置与渲染，
     * 只在「今收」后面多一列「跑赢大盘」（成员涨幅减大盘中位数）。排序记忆与主表分开。
     */
    var coreMemberStyleCache = null;
    function coreMemberStyle() {
        var base = coreHotStyle();
        if (!base) return null;
        if (coreMemberStyleCache && coreMemberStyleCache._core === base) return coreMemberStyleCache;
        coreMemberStyleCache = Object.assign({}, base, {
            _core: base,
            HEAD_MAP: Object.assign({}, base.HEAD_MAP, {excess: '跑赢大盘'}),
            SORTABLE: Object.assign({}, base.SORTABLE, {excess: 'desc'}),
            storageKey: 'us-market-core-theme-members-sort-v3',
            headerBg: function (field) {
                if (typeof base.headerBg !== 'function') return '';
                return base.headerBg(field === 'excess' ? 'regular_close_pct' : field);
            },
            renderCell: function (field, value, row) {
                if (field === 'excess') return base.renderCell('regular_close_pct', value, row);
                return base.renderCell(field, value, row);
            },
        });
        return coreMemberStyleCache;
    }

    /**
     * 成分股行整理成主表同款：实时口径的行（``_hot``）本来就是主表字段，只走主表同一套派生
     * （股5m/15m、ATM 最强、ATM 量能、今收、开收差、概念）；历史口径或取不到主表行的，
     * 把成分股自带的当日涨幅、今开换成主表字段名，其余列留空。盘前时当日涨幅是盘前涨幅。
     */
    function prepareMemberRows(rows, session) {
        var style = window.UsMarketRealtimeStyle && window.UsMarketRealtimeStyle.hotOptions;
        var prepared = (rows || []).map(function (row) {
            var next = Object.assign({}, row, {code: row.stock_code});
            if (row._hot) {
                next.stock_pct_5m = finiteNumber(row.stock_bar_pct_5m);
                next.stock_pct_15m = finiteNumber(row.stock_bar_pct_15m);
            } else if (session === 'pre') {
                next.pre_pct_change = finiteNumber(row.current_pct);
            } else {
                next.current_pct_change = finiteNumber(row.current_pct);
            }
            if (finiteNumber(next.regular_open_pct_change) === null) {
                next.regular_open_pct_change = finiteNumber(row.regular_open_pct);
            }
            next.atm_best_pct_change = maxAvailableNumber(next.atm_call_pct_change, next.atm_put_pct_change);
            next.atm_best_pct_5m = maxAvailableNumber(next.atm_call_pct_5m, next.atm_put_pct_5m);
            if (style) {
                style.attachAtmLiquidity(next);
                style.attachRegularClosePct(next, !row._hot && session !== 'pre');
            }
            return next;
        });
        decorateHotSinceOpenPct(prepared);
        return window.UsMarketTableStyle && typeof window.UsMarketTableStyle.enrichConcepts === 'function'
            ? window.UsMarketTableStyle.enrichConcepts(prepared) : prepared;
    }

    // 快捷列组与锚点列的真相源在 realtime_style.js 的 hotOptions 配置里
    // （与热门期权共用同一份）；这里只做取用与兜底，避免两处定义漂移。
    function hotLayoutConfig() {
        return coreHotStyle() || {};
    }
    var HOT_QUICK_GROUPS = Array.isArray(hotLayoutConfig().QUICK_GROUPS)
        ? hotLayoutConfig().QUICK_GROUPS : [];
    var HOT_WAVE_RANK_GROUP_KEY = (HOT_QUICK_GROUPS[0] || {}).key || 'wave_rank_10d';
    var HOT_STOCK_STAGE_GROUP_KEY = (HOT_QUICK_GROUPS[1] || {}).key || 'stock_stage_pct';
    var HOT_STOCK_STAGE_FIELDS = ((HOT_QUICK_GROUPS[1] || {}).fields
        || ['pre_pct_change', 'regular_pct_change',
            'after_pct_change', 'overnight_pct_change']).slice();
    var HOT_ANCHOR_COLUMNS = (Array.isArray(hotLayoutConfig().ANCHOR_COLUMNS)
        ? hotLayoutConfig().ANCHOR_COLUMNS : ['watch', 'ticker', 'name']).slice();
    var HOT_QUICK_COLUMN_DEFAULTS = Array.isArray(hotLayoutConfig().DEFAULT_QUICK_COLUMNS)
        && hotLayoutConfig().DEFAULT_QUICK_COLUMNS.length
        ? hotLayoutConfig().DEFAULT_QUICK_COLUMNS.slice()
        : [HOT_WAVE_RANK_GROUP_KEY, HOT_STOCK_STAGE_GROUP_KEY];
    var HOT_OPTIONS_FONT_SIZE_KEY = 'us-market-core-options-font-size-v1';
    // 2026-10-07 用户定：核心期权（主表、成分股、盘前一览、T 形看板）默认 13px；用户调过的字号照旧保留。
    var HOT_OPTIONS_FONT_DEFAULT = 13;
    var HOT_OPTIONS_FONT_MIN = 12;
    var HOT_OPTIONS_FONT_MAX = 20;
    // 整链分钟请求的复用窗口：实时日的分钟随批次推进（约 25 秒一批），只在
    // 一个批次周期内复用；历史日的分钟已经定稿，可以按 key 缓存更久。
    var OPTION_CHAIN_LIVE_REUSE_MS = 25000;
    var OPTION_CHAIN_HISTORY_REUSE_MS = 300000;
    // ATM 日涨幅和 5m 涨幅都把 Call / Put 合并到同一个候选池；日涨幅
    // 只要求为正，5m 还要求达到 5% 才有资格占用排名标签。
    var HOT_ATM_DAILY_PCT_RANK_FIELDS = [
        ['atm_call_pct_change', 'atm_call_pct_change_rank', 0],
        ['atm_put_pct_change', 'atm_put_pct_change_rank', 1],
    ];
    var HOT_ATM_5M_PCT_RANK_FIELDS = [
        ['atm_call_pct_5m', 'atm_call_pct_5m_rank', 0],
        ['atm_put_pct_5m', 'atm_put_pct_5m_rank', 1],
    ];
    var HOT_ATM_5M_RANK_MIN_PCT = 0.05;
    // 0 = 不限（核心期权 2026-10-07：焦点池只有几十只，默认全部显示）。
    /** 5 秒内再次点开同一只股票的 T 形看板，直接用上次结果（主循环也是 5 秒一轮，不会更旧）。 */
    var DETAIL_REUSE_MS = 5000;
    /**
     * 核心期权只有这几项筛选（2026-10-07 用户定，删掉了 ATM 涨幅门槛、形态、每分钟期权额与近 5 分钟均额
     * 四个筛选：焦点池只有几十只，全部展示）。「恢复默认」只恢复这几项：默认隐藏低流动性（昨日期权额
     * <1000 万美元），低价值期权默认不隐藏（2026-10-07 方案第二十节）；「查看全部」清掉全部筛选、显示 Top 100。
     */
    var CORE_DEFAULT_FILTERS = {limit: 100, hideLowValue: false, hideSmallCap: false, hideLowLiquidity: true};
    var CORE_SHOW_ALL_FILTERS = {limit: 100, hideLowValue: false, hideSmallCap: false, hideLowLiquidity: false};
    /** 筛选默认值换代标记：老配置没有它时，低价值与低流动性两项按新默认值取，不沿用旧默认存下的值。 */
    // liquidity-v2（2026-10-10）：低流动性下限从「昨日期权额（万美元）」换成「今天每分钟期权额（万美元）」，旧存值不沿用。
    var CORE_FILTER_MODEL = 'liquidity-v2';

    function finiteNumber(value) {
        var number = Number(value);
        return value !== null && value !== undefined && value !== ''
            && Number.isFinite(number) ? number : null;
    }



    function decorateHotAtmPctRanks(rows) {
        var source = Array.isArray(rows) ? rows : [];
        // Call/Put 的日涨幅也必须混合比较；同一股票的两个合约是两个
        // 独立候选，排名写回各自字段，供对应单元格显示标签。
        var rankedDaily = [];
        HOT_ATM_DAILY_PCT_RANK_FIELDS.forEach(function (pair) {
            var field = pair[0];
            var rankField = pair[1];
            var sideOrder = pair[2];
            source.forEach(function (row, index) {
                var value = Number(row && row[field]);
                if (Number.isFinite(value) && value > 0) {
                    rankedDaily.push({
                        row: row, index: index, value: value,
                        code: canonicalUsStockCode(row && row.stock_code),
                        rankField: rankField, sideOrder: sideOrder,
                    });
                }
                row[rankField] = null;
            });
        });
        rankedDaily.sort(function (left, right) {
            return right.value - left.value
                || left.code.localeCompare(right.code)
                || left.sideOrder - right.sideOrder
                || left.index - right.index;
        });
        rankedDaily.slice(0, 10).forEach(function (item, index) {
            item.row[item.rankField] = index + 1;
        });

        // Call/Put 的 5m 涨幅必须混合比较；同一股票的两个合约是两个
        // 独立候选，排名写回各自字段，供对应单元格显示标签。
        var ranked5m = [];
        HOT_ATM_5M_PCT_RANK_FIELDS.forEach(function (pair) {
            var field = pair[0];
            var rankField = pair[1];
            var sideOrder = pair[2];
            source.forEach(function (row, index) {
                var value = Number(row && row[field]);
                var code = canonicalUsStockCode(row && row.stock_code);
                if (Number.isFinite(value) && value >= HOT_ATM_5M_RANK_MIN_PCT) {
                    ranked5m.push({
                        row: row, index: index, value: value, code: code,
                        field: field, rankField: rankField, sideOrder: sideOrder,
                    });
                }
                row[rankField] = null;
            });
        });
        ranked5m.sort(function (left, right) {
            return right.value - left.value
                || left.code.localeCompare(right.code)
                || left.sideOrder - right.sideOrder
                || left.index - right.index;
        });
        ranked5m.slice(0, 10).forEach(function (item, index) {
            item.row[item.rankField] = index + 1;
        });
        return source;
    }

    /** 开收差：常规盘现价（收盘后为收盘价）相对常规盘开盘价，由“今收”与“今开”两个相对昨收的涨幅换算。 */
    function decorateHotSinceOpenPct(rows) {
        (Array.isArray(rows) ? rows : []).forEach(function (row) {
            var current = finiteNumber(row && row.regular_close_pct);
            var open = finiteNumber(row && row.regular_open_pct_change);
            row.since_open_pct_change = current === null || open === null || open <= -1
                ? null : (1 + current) / (1 + open) - 1;
        });
        return rows;
    }


    /** 低价值期权：判定与主表 ATM 灰底共用 realtime_style.js 的一份（方案第二十二节）。 */
    function isLowValueHotOption(row) {
        return window.UsMarketRealtimeStyle.hotOptions.isLowValueRow(row);
    }

    /**
     * 低流动性（2026-10-10 用户定，方案第二十六节；规则与 us_stock/domain/option_liquidity.py 同一套，改一处同步另一处）：
     * 看今天，不看昨天——这只股票此刻在采的最近到期 8 张合约今天的成交额合计（期权总额 tracked_option_turnover）
     * 低于「每分钟下限 × 已开盘分钟数」，开盘 2 小时后门槛封顶，开盘头 5 分钟不判断。已开盘分钟数由服务层按
     * 本批行情时刻 / 回放帧分钟补在行上（option_open_minutes）。每分钟下限默认 2 万美元，页面上可改。
     */
    var HOT_LOW_LIQUIDITY_DEFAULT_WAN = 2;
    var LOW_LIQUIDITY_WARMUP_MINUTES = 5;
    var LOW_LIQUIDITY_CAP_MINUTES = 120;
    /** 「低」标签另看价差（2026-10-10 用户定）：平值认购、认沽最近 10 分钟买卖价差中位数的平均（服务层补 atm_spread_10m）> 15%。 */
    var WIDE_SPREAD = 0.15;

    /** 当前门槛（美元）；开盘头 5 分钟或没有已开盘分钟数时返回 null（不判断）。 */
    function lowLiquidityThreshold(row, perMinuteWan) {
        var minutes = finiteNumber(row && row.option_open_minutes);
        if (minutes === null || minutes < LOW_LIQUIDITY_WARMUP_MINUTES) return null;
        return perMinuteWan * 1e4 * Math.min(minutes, LOW_LIQUIDITY_CAP_MINUTES);
    }

    /** 低流动性判定（不管来源）：今天在采合约成交额合计低于门槛；没采到期权或不判断的时段不算。 */
    function isLowLiquidityHotOption(row, perMinuteWan) {
        var threshold = lowLiquidityThreshold(row, perMinuteWan);
        var turnover = finiteNumber(row && row.tracked_option_turnover);
        return threshold !== null && turnover !== null && turnover < threshold;
    }

    /** 会被「隐藏低流动性」藏掉的：低流动性的自动补位股，今天进了期权成交额前 200 的不算。固定股、手工钉选只打「低」标签。 */
    function isHideableLowLiquidity(row, perMinuteWan) {
        return Boolean(row) && row.focus_source === 'auto' && !(Number(row.option_top200_count) > 0)
            && isLowLiquidityHotOption(row, perMinuteWan);
    }

    /** 「低」标签：开盘头 5 分钟不判断，之后平值价差 > 15%（与 option_liquidity.is_wide_spread 同一规则）。 */
    function isWideSpreadHotOption(row) {
        var spread = finiteNumber(row && row.atm_spread_10m);
        var minutes = finiteNumber(row && row.option_open_minutes);
        return spread !== null && minutes !== null && minutes >= LOW_LIQUIDITY_WARMUP_MINUTES && spread > WIDE_SPREAD;
    }

    /** 给每行补 option_liquidity_low（代码列的「低」标签读它，看价差），不管隐藏开没开；隐藏补位股仍按成交额。 */
    function decorateLowLiquidity(rows) {
        (rows || []).forEach(function (row) {
            if (row) row.option_liquidity_low = isWideSpreadHotOption(row);
        });
        return rows;
    }

    /** 隐藏低流动性：返回保留的行与被隐藏的数量；只藏自动补位股，关注的股票不隐藏。 */
    function filterHotLowLiquidity(rows, perMinuteWan, isWatched) {
        var hidden = 0;
        var kept = (Array.isArray(rows) ? rows : []).filter(function (row) {
            var hide = isHideableLowLiquidity(row, perMinuteWan)
                && !(typeof isWatched === 'function' && isWatched(row.stock_code));
            if (hide) hidden += 1;
            return !hide;
        });
        return {rows: kept, hidden: hidden};
    }

    var HOT_SMALL_CAP_DEFAULT_YI = 200;

    /** 小市值：正股市值 ≤ 阈值（亿美元）；市值缺失不算小市值。 */
    function isSmallCapHotOption(row, maxYi) {
        var cap = Number(row && row.market_cap);
        return row && row.market_cap != null && Number.isFinite(cap) && cap <= maxYi * 1e8;
    }

    /** 隐藏小市值：返回保留的行与被隐藏的数量；isWatched(code) 为真的行（关注）不隐藏。 */
    function filterHotSmallCap(rows, maxYi, isWatched) {
        var hidden = 0;
        var kept = (Array.isArray(rows) ? rows : []).filter(function (row) {
            var hide = isSmallCapHotOption(row, maxYi)
                && !(typeof isWatched === 'function' && isWatched(row.stock_code));
            if (hide) hidden += 1;
            return !hide;
        });
        return {rows: kept, hidden: hidden};
    }

    function normalizeSmallCapYi(value, fallback) {
        var number = Number(value);
        return value != null && value !== '' && Number.isFinite(number) && number >= 0
            ? number : fallback;
    }

    function hotColumnDefinitions() {
        var style = coreHotStyle();
        return style && Array.isArray(style.COLUMN_DEFS) ? style.COLUMN_DEFS : [];
    }

    function allHotColumns() {
        return hotColumnDefinitions().map(function (column) { return column.key; });
    }

    function defaultHotColumns() {
        var style = coreHotStyle();
        var all = allHotColumns();
        var configured = style && Array.isArray(style.DEFAULT_COLUMNS)
            ? style.DEFAULT_COLUMNS.filter(function (key) { return all.indexOf(key) >= 0; }) : [];
        return configured.length ? configured : all;
    }

    function defaultHotColumnOrder() {
        var style = coreHotStyle();
        var all = allHotColumns();
        var configured = style && Array.isArray(style.DEFAULT_COLUMN_ORDER)
            ? style.DEFAULT_COLUMN_ORDER.filter(function (key, index) {
                return all.indexOf(key) >= 0 && style.DEFAULT_COLUMN_ORDER.indexOf(key) === index;
            }) : [];
        all.forEach(function (key) {
            if (!configured.includes(key)) configured.push(key);
        });
        return configured.length ? configured : all;
    }

    /**
     * 核心期权面板首次打开的默认配置：筛选取 CORE_DEFAULT_FILTERS（Top 100、隐藏低价值期权），
     * 按 ATM 涨幅降序；列与快捷列取 realtime_style 的默认配置。「恢复默认」只恢复其中的筛选项。
     */
    function defaultHotSettings() {
        return {
            sortBy: 'atm_best_pct_change', order: 'desc',
            limit: CORE_DEFAULT_FILTERS.limit, rankBadgeTopN: 50,
            hideLowValue: CORE_DEFAULT_FILTERS.hideLowValue,
            hideSmallCap: CORE_DEFAULT_FILTERS.hideSmallCap,
            smallCapMaxYi: HOT_SMALL_CAP_DEFAULT_YI,
            hideLowLiquidity: CORE_DEFAULT_FILTERS.hideLowLiquidity,
            lowLiquidityMinWan: HOT_LOW_LIQUIDITY_DEFAULT_WAN,
            filterModel: CORE_FILTER_MODEL,
            conceptGroup: null,
            showWaveGroup: false,
            columns: defaultHotColumns(),
            columnOrder: normalizeHotColumnOrder(defaultHotColumnOrder()),
            quickColumns: HOT_QUICK_COLUMN_DEFAULTS.slice(),
            quickColumnModel: 'column-groups-v2',
            columnMigration: HOT_COLUMN_MIGRATION,
            columnPanelOpen: false,
        };
    }

    function normalizeHotColumns(value) {
        var keys = new Set(allHotColumns());
        var requested = Array.isArray(value) ? value : [];
        var columns = requested.filter(function (key, index) {
            return keys.has(key) && requested.indexOf(key) === index;
        });
        if (!columns.length) return defaultHotColumns();
        // 买方质量、关注和身份列是核心期权的固定锚点；关注列仍可拖动，
        // 但不能被列设置误删，确保任意时候都能快速切换自选状态。
        // 锚点清单与热门期权共用 hotOptions.ANCHOR_COLUMNS。
        HOT_ANCHOR_COLUMNS.forEach(function (required) {
            if (!keys.has(required) || columns.includes(required)) return;
            var defaultIndex = defaultHotColumns().indexOf(required);
            var insertAt = columns.findIndex(function (current) {
                return defaultHotColumns().indexOf(current) > defaultIndex;
            });
            columns.splice(insertAt < 0 ? columns.length : insertAt, 0, required);
        });
        var stageVisible = HOT_STOCK_STAGE_FIELDS.some(function (field) {
            return columns.includes(field);
        });
        if (stageVisible) {
            var stageIndex = columns.findIndex(function (field) {
                return HOT_STOCK_STAGE_FIELDS.includes(field);
            });
            columns = columns.filter(function (field) {
                return !HOT_STOCK_STAGE_FIELDS.includes(field);
            });
            columns.splice(stageIndex, 0, ...HOT_STOCK_STAGE_FIELDS);
        }
        return columns;
    }

    /** 后来新增的默认可见列：盘前催化、今开与替换5日均额的昨额，以及形态、开收差（均 2026-10-02）、ATM量能与今收（10-03）。 */
    var HOT_MIGRATED_DEFAULT_COLUMNS = [
        '盘前催化', 'regular_open_pct_change', 'prev_turnover',
        'trend_score', 'since_open_pct_change', 'atm_liquidity', 'regular_close_pct',
        // 核心期权独有列（2026-10-07）：此前已保存的核心期权配置里没有这两列，要补进默认位置。
        'focus_directions', 'focus_tier',
        // 均线占比、均线偏离（2026-10-07）：老配置里没有这两列，补进默认位置。
        'vwap_above_ratio', 'vwap_deviation',
        // AI信号、AI末次（2026-10-08，AI 盯盘）：老配置里没有这两列，补进默认位置。
        'ai_signal', 'ai_last',
    ];

    /**
     * 老配置迁移：把后来新增的默认可见列补进默认位置。
     *
     * 只有"老配置里从来没出现过这个键"（既不在 columns 也不在 columnOrder）才补进去——
     * 用户后来主动取消勾选时，键会留在 columnOrder 里，那时必须尊重他的选择。
     */
    /**
     * 一次性迁移（2026-10-07）：「趋势」「阶段」两列删除后「形态」恢复默认显示（当天上午曾被迁移隐藏）。
     * 老配置第一次加载时补回勾选并记下迁移标记；之后用户再手动取消会被保留。
     */
    var HOT_RESTORED_DEFAULT_COLUMNS = ['trend_score'];
    var HOT_COLUMN_MIGRATION = 'vwap-position-v1';

    function restoreDefaultColumns(columns, saved) {
        if (saved && saved.columnMigration === HOT_COLUMN_MIGRATION) return columns;
        var list = columns.slice();
        var order = defaultHotColumnOrder();
        HOT_RESTORED_DEFAULT_COLUMNS.forEach(function (key) {
            if (!allHotColumns().includes(key) || list.includes(key)) return;
            var wanted = order.indexOf(key);
            var insertAt = list.findIndex(function (current) { return order.indexOf(current) > wanted; });
            list.splice(insertAt < 0 ? list.length : insertAt, 0, key);
        });
        return list;
    }

    function migrateNewDefaultColumns(columns, saved) {
        var list = Array.isArray(columns) ? columns.slice() : [];
        var order = defaultHotColumnOrder();
        HOT_MIGRATED_DEFAULT_COLUMNS.forEach(function (key) {
            if (!allHotColumns().includes(key) || list.includes(key)) return;
            var mentioned = (Array.isArray(saved && saved.columns) && saved.columns.includes(key))
                || (Array.isArray(saved && saved.columnOrder) && saved.columnOrder.includes(key));
            if (mentioned) return;
            var wanted = order.indexOf(key);
            var insertAt = list.findIndex(function (current) {
                return order.indexOf(current) > wanted;
            });
            list.splice(insertAt < 0 ? list.length : insertAt, 0, key);
        });
        return list;
    }

    function normalizeHotColumnOrder(value) {
        var keys = allHotColumns();
        var requested = Array.isArray(value) ? value : [];
        var order = requested.filter(function (key, index) {
            return keys.indexOf(key) >= 0 && requested.indexOf(key) === index;
        });
        keys.forEach(function (key) {
            if (!order.includes(key)) order.push(key);
        });
        [
            keys.filter(function (key) { return /^rank_d\d+$/.test(key); }),
            HOT_STOCK_STAGE_FIELDS.filter(function (key) { return keys.includes(key); }),
        ].forEach(function (groupFields) {
            var firstIndex = order.findIndex(function (key) {
                return groupFields.includes(key);
            });
            if (firstIndex < 0) return;
            order = order.filter(function (key) { return !groupFields.includes(key); });
            order.splice(firstIndex, 0, ...groupFields);
        });
        return order;
    }

    function hotRankColumns() {
        return allHotColumns().filter(function (key) { return /^rank_d\d+$/.test(key); });
    }

    function normalizeHotQuickColumns(value, legacyModel) {
        var keys = new Set(allHotColumns());
        keys.add(HOT_WAVE_RANK_GROUP_KEY);
        keys.add(HOT_STOCK_STAGE_GROUP_KEY);
        if (!Array.isArray(value)) return HOT_QUICK_COLUMN_DEFAULTS.slice();
        var requested = value.map(function (key) {
            if (legacyModel && key === 'wave_pct_10') return HOT_WAVE_RANK_GROUP_KEY;
            if (HOT_STOCK_STAGE_FIELDS.includes(key)) return HOT_STOCK_STAGE_GROUP_KEY;
            return key;
        });
        return requested.filter(function (key, index) {
            return keys.has(key) && requested.indexOf(key) === index;
        });
    }

    function hotQuickFields(key) {
        var group = HOT_QUICK_GROUPS.find(function (item) {
            return item && item.key === key;
        });
        if (group && Array.isArray(group.fields) && group.fields.length) {
            return key === HOT_WAVE_RANK_GROUP_KEY
                ? hotRankColumns() : group.fields.slice();
        }
        if (key === HOT_WAVE_RANK_GROUP_KEY) return hotRankColumns();
        if (key === HOT_STOCK_STAGE_GROUP_KEY) return HOT_STOCK_STAGE_FIELDS.slice();
        return [key];
    }

    function hotQuickLabel(key) {
        var group = HOT_QUICK_GROUPS.find(function (item) {
            return item && item.key === key;
        });
        if (group && group.label) return group.label;
        if (key === HOT_WAVE_RANK_GROUP_KEY) return '10日单波排名';
        if (key === HOT_STOCK_STAGE_GROUP_KEY) return '个股阶段涨幅';
        var definition = hotColumnDefinitions().find(function (column) {
            return column.key === key;
        });
        return definition ? definition.label : key;
    }

    function hotPanelDefinitions(columnOrder, definitions) {
        var byKey = new Map(definitions.map(function (column) {
            return [column.key, column];
        }));
        var rankKeys = new Set(hotRankColumns());
        var rankGroupAdded = false;
        var stageKeys = new Set(HOT_STOCK_STAGE_FIELDS);
        var stageGroupAdded = false;
        var result = [];
        columnOrder.forEach(function (key) {
            if (rankKeys.has(key)) {
                if (!rankGroupAdded) {
                    result.push({
                        key: HOT_WAVE_RANK_GROUP_KEY,
                        label: '10日单波排名',
                        fields: hotRankColumns(),
                    });
                    rankGroupAdded = true;
                }
                return;
            }
            if (stageKeys.has(key)) {
                if (!stageGroupAdded) {
                    result.push({
                        key: HOT_STOCK_STAGE_GROUP_KEY,
                        label: '个股阶段涨幅',
                        fields: HOT_STOCK_STAGE_FIELDS.slice(),
                    });
                    stageGroupAdded = true;
                }
                return;
            }
            var column = byKey.get(key);
            if (column) result.push({
                key: column.key, label: column.label, fields: [column.key],
            });
        });
        return result;
    }

    function reorderHotColumnOrder(order, fromKey, targetKey, keyboard) {
        var next = normalizeHotColumnOrder(order);
        var sourceFields = hotQuickFields(fromKey).filter(function (key) {
            return next.includes(key);
        });
        var targetFields = new Set(hotQuickFields(targetKey));
        if (!sourceFields.length || !targetFields.size) return next;
        var movingDown = next.indexOf(sourceFields[0]) < next.findIndex(key => targetFields.has(key));
        next = next.filter(function (key) { return sourceFields.indexOf(key) < 0; });
        var targetIndex = next.findIndex(function (key) { return targetFields.has(key); });
        if (keyboard && movingDown && targetIndex >= 0) targetIndex += next.filter(key => targetFields.has(key)).length;
        next.splice(targetIndex < 0 ? next.length : targetIndex, 0, ...sourceFields);
        return normalizeHotColumnOrder(next);
    }

    class RealtimePanel {
        constructor(options) {
            this.options = options || {};
            this.hotRows = [];
            // 当前交易日的主表行是否已到（盘前一览在此之前显示「读取中」，不画只有名单的表）。
            this._hotDataReady = false;
            this.hotMeta = {};
            this._historicalHotBaseRows = new Map();
            this._historicalHotBasePayloads = new Map();
            this.detailCode = null;
            this.detailName = null;
            this._hotRequestId = 0;
            this._detailRequestId = 0;
            this._optionReplayRequestId = 0;
            this._optionReplayFrameRequestId = 0;
            // 同一交易日的回放帧是不可变的；拖回已看过的时点时直接复用，
            // 避免重复等待数据库查询。
            this._optionReplayFrameCache = new Map();
            this._optionReplayAxis = null;
            this._optionReplayAnomalies = [];
            // 异动点两态：未选个股看全市场（按分钟合并），选了个股只看该股。
            this._optionReplayGlobalAnomalies = [];
            this._optionReplayGlobalAnomalyDate = null;
            this._optionReplayGlobalAnomalyInflight = null;
            this._optionReplayRequestedIndex = null;
            this._optionReplayStockCode = null;
            this._optionReplayTradeDate = null;
            this._optionReplayLiveMode = false;
            this._optionReplayLiveChain = null;
            this._optionReplayLiveStock = null;
            this._optionReplayLiveBaseDetail = null;
            this._optionReplayLiveBaseStockCode = null;
            // 回放游标是“交易日 + 分钟时间戳”，不是某个股票轴里的数组下标。
            // 切换股票时复用这组全局分钟轴，才能继续查看同一时刻的其他标的。
            this._optionReplayGlobalMinutes = [];
            this._optionReplayGlobalTradeDate = null;
            this._optionReplayCursorMinute = null;
            this._optionReplayCursorTradeDate = null;
            // 同一股票 + 同一日期的初始化在途复用：重复入口不各自推进世代，
            // 失败后清空，下一次调用可以重新初始化。
            this._optionReplayInitInflight = null;
            // 同一股票 + 同一交易日的整链分钟请求共用一次：分钟回放轴与异动
            // 标记过去各发一次完全相同的请求（每次 3～10 秒，且两个查询同时
            // 申请 PG 动态共享内存）。实时日只在一个实时批次周期内复用，
            // 历史日按 key 缓存（历史分钟已定稿）。
            this._optionChainRequests = new Map();
            this._optionChainPayloads = new Map();
            // 辅助序列（异动事件 / 正股分钟 / 分钟整链）的后台状态：只更新异动标记
            // 与状态文案，不参与滑块启用，也不重置用户游标。
            this._optionReplayAuxState = null;
            this._optionReplayStatusBase = null;
            // 已提交并正在读取的目标分钟，与当前已渲染到 T 形的分钟分开记录：
            // 等待期间保留上一帧并说明它的时间，成功后才把显示标成目标分钟。
            this._optionReplayPendingMinute = null;
            this._optionReplayRenderedMinute = null;
            // 由本滑块发起的指针拖动状态：用于在元素范围外松手时补一次提交，
            // 正常 pointerup+change 路径不会重复提交。
            this._optionReplayPointerDrag = null;
            // 范围外松手兜底提交后，等待浏览器补发的同目标 change 一次性消费。
            this._optionReplayLateCommit = null;
            // 历史回放期间，日级核心期权响应仍可能从轮询或旧请求返回。
            // 先留在这里，不能让它覆盖用户正在看的分钟帧。
            this._pendingHotPayload = null;
            this._renderedHotUrl = null;
            this._hotCache = new Map();
            this._detailCache = new Map();
            // 打开 T 形看板的去重（2026-10-07 用户要求）：同一 URL 5 秒内再次点开直接用上次结果，不发请求。
            this._detailFetchedAt = new Map();
            this._debug = {hot: {}};
            this._optionTrendAutoSelectionPending = false;
            this._optionTrendManualSelection = false;
            this._optionTrendSelectedCode = null;
            this._optionTrendSelectionPending = false;
            this._optionTrendPreferredRole = null;
            this._optionTrendPreferredSide = null;
            this._detailSettings = this._loadOptionDetailSettings();
            this._optionTAmountSettings = window.UsMarketOptionTBoardSettings
                ? window.UsMarketOptionTBoardSettings.load() : {};
            this._applyOptionReplayWidth();
            this._optionTColumnSettings = window.UsMarketOptionTBoardColumns
                ? window.UsMarketOptionTBoardColumns.load() : {};
            this._detailPayload = null;
            this._usWatchlist = loadUsWatchlist();
            this._pinnedRows = new Map();
            this._alertDebugPopup = null;
            this._streamOff = null;
            this._streamTimer = null;
            this._hotRenderer = new StockTableRenderer(coreHotStyle());
            this.hotState = this._loadHotSettings();
            this._hotColumnPanelScrollTop = 0;
            this.hotOptionsFontSize = this._loadHotOptionsFontSize();
            this._applyHotOptionsFontSize();
            this._hotRenderer.setSort({
                col: this.hotState.sortBy, dir: this.hotState.order,
            });
            this._renderHotDisplayControls();
            this._syncHotLowValueToggle();
            this._applyOptionReplayStepColors();
            this._trend = null;
            this._initTrendController();
            this._bind();
            // 右侧面板吸顶贴在全站吸顶栏下方（原来 6px 会被吸顶栏盖住），K线视图超出窗口时框内滚动。
            this._onDetailStickyResize = this._syncDetailSticky.bind(this);
            window.addEventListener('resize', this._onDetailStickyResize);
            this._syncDetailSticky();
            var savedDetailView = null;
            try { savedDetailView = localStorage.getItem(CORE_DETAIL_VIEW_KEY); } catch (_) { /* 用默认 */ }
            this._applyDetailView(savedDetailView);
            if (window.HelpPopover && typeof window.HelpPopover.bind === 'function') {
                window.HelpPopover.bind(document.getElementById('us-market-core-options-scope'));
            }
            this._bindHotOptionsStyleSettings();
            this._bindOptionTBoardSettings();
            this._bindOptionTBoardColumns();
            var coreScope = document.getElementById('us-market-core-options-scope');
            if (coreScope) {
                // 按概念归类的交替底色与组分隔线（体系色）。
                coreScope.style.setProperty('--usm-concept-band-bg', paletteColor('GREY_0'));
                coreScope.style.setProperty('--usm-concept-group-line', paletteColor('GREY_4'));
                // 「期权前200」入口按钮的青色（与公共蓝色入口区分）。
                coreScope.style.setProperty('--usm-entry-cyan', paletteColor('CYAN_HEAVY'));
                coreScope.style.setProperty('--usm-entry-cyan-pale', paletteColor('CYAN_PALE'));
                coreScope.style.setProperty('--usm-entry-on', paletteColor('WHITE'));
            }
            // 左侧题材热力图 + 「核心期权 / 成分股」小 Tab（2026-10-07，core_theme_board.js）。
            this._themeBoard = window.UsMarketCoreThemeBoard
                ? new window.UsMarketCoreThemeBoard(document.getElementById('us-market-core-options-scope'), {
                    memberTable: () => this.memberTableConfig(),
                    onMembersPainted: () => this._renderHotDisplayControls(),
                    onViewChange: (view) => {
                        if (view === 'overview' && this._overview) this._overview.refresh(this._tradeDate() === '实时');
                    },
                }) : null;
            // 「盘前一览」小 Tab（2026-10-07，premarket_overview.js）：列、渲染与行交互都复用本面板主表。
            this._overview = window.UsMarketPremarketOverview
                ? new window.UsMarketPremarketOverview(document.getElementById('usm-core-view-overview'), {
                    config: () => this.overviewTableConfig(),
                }) : null;
            // AI 盯盘条（2026-10-08，kline_ai_strip.js）：交易日与回放游标由本面板提供，点条目复用主表打开个股的入口。
            this._aiStrip = window.UsMarketKlineAiStrip
                ? new window.UsMarketKlineAiStrip(document.getElementById('us-market-core-options-scope'), {
                    context: () => ({
                        tradeDate: this._tradeDate(),
                        cursor: this._hasActiveOptionReplayCursor() ? this._optionReplayCursorMinute : null,
                    }),
                    openSignal: (event) => this._openAiSignal(event),
                    showSignals: (code, marks) => this._showAiSignalMarks(code, marks),   // 点盯盘条：右侧打开并标箭头
                    onChange: () => { if (this.hotRows && this.hotRows.length) this._paintHotOptions(); },
                    conceptRows: () => this.hotRows || [],   // 浮层目录的概念列取主表同一来源（方案 10.13）
                    selectStock: (code) => this.selectStock(code, {scroll: true}),   // 点盯盘条：选中 + 滚到可见（10.14）
                    // 演练（方案 10.11）：把全局回放游标跳到当天 HH:MM，游标确实落到回放上才算成功。
                    seekMinute: (minute) => {
                        var day = this._optionReplayArchiveDate();
                        return Boolean(day) && this._seekOptionReplayMinute(day + ' ' + minute)
                            && this._hasActiveOptionReplayCursor();
                    },
                }) : null;
            // 左侧「盘面解读」（2026-10-10，sector_watch_panel.js）：板块 AI 盯盘卡片，与热力图共用位置；交易日、回放游标由本面板提供。
            // 实盘演练时它把全局回放游标推到演练时刻（与 AI 盯盘演练同一个跳转入口），右侧主表跟着跳。
            this._sectorWatch = window.UsMarketSectorWatch
                ? new window.UsMarketSectorWatch(document.getElementById('us-market-core-options-scope'), {
                    context: () => ({
                        tradeDate: this._tradeDate(),
                        cursor: this._hasActiveOptionReplayCursor() ? this._optionReplayCursorMinute : null,
                    }),
                    // 点卡片里的股票：选中并在右侧打开它，分时 / 5 分钟 K 上用箭头标出这张卡片每次变化的时刻（与 AI 盯盘信号同一套箭头）
                    openStock: (code, marks) => {
                        this.selectStock(code, {scroll: true});
                        if (marks && marks.length) this._showAiSignalMarks(code, marks);
                    },
                    seekMinute: (minute) => {
                        var day = this._optionReplayArchiveDate();
                        return Boolean(day) && this._seekOptionReplayMinute(day + ' ' + minute)
                            && this._hasActiveOptionReplayCursor();
                    },
                    // 回到最新：实时日退出分钟回放；历史日跳到当天最后一分钟
                    resetCursor: () => {
                        if (this._isRealtimeDate()) { this._returnToRealtimeOptionReplay(); return true; }
                        var minutes = this._optionReplayMinutes();
                        if (!minutes.length) return false;
                        this._commitOptionReplay(minutes.length - 1);
                        return true;
                    },
                    // 盘面解读里点板块或方向：右侧切到「成分股」列出这个方向（优先按方向键找，没有再按名字；热力图里没有的返回 false）
                    openBoard: (name, key) => {
                        var board = this._themeBoard;
                        if (!board) return false;
                        return Promise.resolve(board.ensureLoaded()).then(() => {
                            var themes = (board.data && board.data.themes) || [];
                            var theme = (key && themes.find((item) => item.key === key)) || themes.find((item) => item.name === name);
                            if (!theme) return false;
                            // 记下选中前右侧是哪个视图（连续点多个方向只记第一次），取消选中时回去
                            if (this._sectorWatchReturnView == null) this._sectorWatchReturnView = board.view;
                            board.select(theme.key, null);
                            return true;
                        });
                    },
                    // 点卡片、图标或色块时：这张卡片的领涨股在主表与成分股表里闪一会儿（复用 AI 盯盘条的闪烁）
                    flashStocks: (codes, dir) => {      // 标签在选中期间一直留着，取消选中时面板传空数组清掉
                        if (this._aiStrip && typeof this._aiStrip.flashStocks === 'function') {
                            this._aiStrip.flashStocks(codes, dir, {sticky: true});
                        }
                    },
                    // 演练的交易日和页面不是同一天（周末页面停在「实时」= 下一个交易日，演练的是最近一个交易日）：切到那一天
                    switchDate: (tradeDate) => typeof this.options.switchTradeDate === 'function'
                        && this.options.switchTradeDate(tradeDate),
                    // 盘面解读取消选中（Esc 或「✕ 选中」）：右侧还停在成分股就回到选中前的视图
                    closeBoard: () => {
                        var board = this._themeBoard;
                        var back = this._sectorWatchReturnView;
                        this._sectorWatchReturnView = null;
                        if (board && back && back !== 'members' && board.view === 'members') board.switchView(back);
                    },
                }) : null;
            this._initSelectedRow();
            this._hotColumnsOutsideHandler = (event) => {
                const host = document.getElementById('us-market-core-options-display-controls');
                const memberHost = this._memberControlsHost();
                if (!host || !this.hotState.columnPanelOpen || host.contains(event.target)
                        || (memberHost && memberHost.contains(event.target))) return;
                this.hotState.columnPanelOpen = false;
                this._saveHotSettings();
                this._renderHotDisplayControls();
            };
            document.addEventListener('pointerdown', this._hotColumnsOutsideHandler);
            this._alertDebugOutsideHandler = (event) => {
                var target = event.target;
                if (!this._alertDebugPopup || this._alertDebugPopup.contains(event.target)
                        || (target && typeof target.closest === 'function'
                            && target.closest('[data-usm-alert-debug]'))) return;
                this._closeAlertDebug();
            };
            this._alertDebugKeyHandler = (event) => {
                if (event.key === 'Escape') this._closeAlertDebug();
            };
            document.addEventListener('pointerdown', this._alertDebugOutsideHandler);
            document.addEventListener('keydown', this._alertDebugKeyHandler);
        }

        /**
         * 形态格点中的 K 线级别（方案 23.3）：先切右侧正股 K 线级别；这只股票已经在右侧显示时到此为止
         * （返回 true，不重开看板），否则返回 false，由调用方继续走打开股票的入口（show 按新级别取数）。
         */
        _openTrendInterval(stockCode, interval) {
            this._initTrendController();
            if (!this._trend) return false;
            this._applyDetailView('kline');
            if (this.detailCode === stockCode && this._trend.isShowing(stockCode)) {
                this._trend.setStockInterval(interval);
                return true;
            }
            this._trend.setStockInterval(interval, false);
            return false;
        }

        _initTrendController() {
            if (this._trend || !window.UsMarketOptionTrendChart) return;
            this._trend = new window.UsMarketOptionTrendChart.Controller({
                    stockSection: document.getElementById(
                        'us-market-core-option-stock-trend-section'),
                    contractSection: document.getElementById(
                        'us-market-core-option-contract-trend-section'),
                    dailyElement: document.getElementById('us-market-core-option-stock-daily-chart'),
                    turnoverElement: document.getElementById(
                        'us-market-core-option-stock-turnover-chart'),
                    ivElement: document.getElementById('us-market-core-option-stock-iv-chart'),
                    contractElement: document.getElementById(
                        'us-market-core-option-contract-intraday-chart'),
                    stockSettingsRoot: document.getElementById(
                        'us-market-core-option-stock-trend-settings'),
                    contractSettingsRoot: document.getElementById(
                        'us-market-core-option-contract-trend-settings'),
                    stockStatusElement: document.getElementById('us-market-core-options-scope').querySelector('[data-usm-option-stock-status]'),
                    contractStatusElement: document.getElementById('us-market-core-options-scope').querySelector(
                        '[data-usm-option-contract-status]'),
                    dailyTitleElement: document.getElementById(
                        'us-market-core-option-stock-daily-title'),
                    turnoverTitleElement: document.getElementById(
                        'us-market-core-option-stock-turnover-title'),
                    ivTitleElement: document.getElementById('us-market-core-option-stock-iv-title'),
                    stockPeriodRoot: document.getElementById('us-market-core-option-stock-period'),
                    // 右侧「K线」Tab（2026-10-07）：顶部分时图，宽度单独保存，默认 760、最窄 480。
                    minuteElement: document.getElementById('us-market-core-option-stock-minute-chart'),
                    minuteTitleElement: document.getElementById('us-market-core-option-stock-minute-title'),
                    widthKey: CORE_KLINE_WIDTH_KEY, defaultWidth: 760, minWidth: 480,
                    stockStatusHelpElement: document.getElementById('usm-kline-status-help'),
                    getTradeDate: () => this._tradeDate(),
                });
        }

        /** 吸顶偏移与可用高度按页面缩放前的 CSS 像素算（同题材热力图）。 */
        _syncDetailSticky() {
            var pane = document.getElementById('us-market-core-option-detail-pane');
            if (!pane) return;
            var header = document.querySelector('.tab-header');
            var zoom = parseFloat(document.documentElement.style.zoom) || 1;
            var top = (header ? header.offsetHeight : 0) + 8;
            var available = Math.max(320, Math.floor((window.innerHeight || 800) / zoom - top - 12));
            pane.style.setProperty('--usm-core-detail-top', top + 'px');
            pane.style.setProperty('--usm-core-detail-max-height', available + 'px');
        }

        /**
         * 右侧两个视图（2026-10-07 用户定）：期权T形看板 / K线，选择记在本机。点哪只股票两边都换成那只，
         * 只显示当前选中的视图；切到 K线 时图表容器刚变可见，下一帧按实际尺寸重算。
         */
        _applyDetailView(view) {
            this._detailView = view === 'kline' ? 'kline' : 'tboard';
            try { localStorage.setItem(CORE_DETAIL_VIEW_KEY, this._detailView); } catch (_) { /* 只影响下次默认 */ }
            var scope = document.getElementById('us-market-core-options-scope');
            if (!scope) return;
            scope.querySelectorAll('[data-usm-detail-view]').forEach((button) => {
                var active = button.getAttribute('data-usm-detail-view') === this._detailView;
                button.classList.toggle('active', active);
                button.setAttribute('aria-selected', active ? 'true' : 'false');
            });
            scope.querySelectorAll('[data-usm-detail-view-panel]').forEach((panel) => {
                panel.hidden = panel.getAttribute('data-usm-detail-view-panel') !== this._detailView;
            });
            if (this._detailView === 'kline' && this._trend) {
                var trend = this._trend;
                var resize = function () { trend.resize(); };
                if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(resize);
                else resize();
            }
        }

        /**
         * 点 AI 盯盘信号卡片（2026-10-08，方案 10.6）：历史日或回放中把游标跳到信号所在分钟（与全市场异动点同一入口），
         * 实时且未回放时不离开实时；之后同点盯盘条一样打开这只股票并标出信号时刻。
         */
        _openAiSignal(event) {
            if (!this._isRealtimeDate() || this._hasActiveOptionReplayCursor()) {
                this._seekOptionReplayMinute(this._optionReplayArchiveDate() + ' ' + event.et_minute);
            }
            this._showAiSignalMarks(event.stock_code, [{time: event.et_minute, dir: event.dir,
                text: event.dir + ' · ' + event.level + (event.pattern ? ' · ' + event.pattern : '')}]);
        }

        /**
         * 打开右侧这只股票并在正股分钟 K 与分时上用品红箭头标出 AI 盯盘信号时刻（2026-10-08 晚用户提）：切到 K 线视图；
         * 正股 K 线停在日 K 时切到 5 分钟（日 K 上看不到日内时刻）；已经打开的是同一只股票时不重开看板。
         */
        _showAiSignalMarks(code, marks) {
            var trend = this._trend;
            this._applyDetailView('kline');
            var showing = Boolean(trend && typeof trend.isShowing === 'function' && trend.isShowing(code));
            if (trend && trend.stockInterval === '1d' && typeof trend.setStockInterval === 'function') {
                trend.setStockInterval('5m', showing);   // 已打开时就地重取 5 分钟；没打开时交给下面的打开流程去取
            }
            // 不带 showTrend 时 openStock 会把正股 K 线区收起，右侧只剩空的看板（原来点信号卡片就是这样）。
            if (!showing) this.openStock(code, String(code).replace(/^US\./, ''), {showTrend: true});
            if (trend && typeof trend.setSignalMarks === 'function') trend.setSignalMarks(marks, code);
        }

        /**
         * 选中股票的公共入口（2026-10-08，方案 10.14）：主表、成分股表、盘前一览里这只股票所在行设为选中——股票名格深蓝底
         * 白色粗字，其余列淡蓝底（与题材热力图选中方向行同一淡蓝）。打开股票（openStock）、点盯盘条、点浮层卡片都走这里；
         * 选中一直跟着这只股票，表格重画、重排、游标变化后由观察器补回，直到选了别的股票。options.scroll 为 true 时滚到可见。
         */
        selectStock(code, options) {
            this._selectedStockCode = code ? canonicalUsStockCode(code) : null;
            this._applySelectedRow(Boolean(options && options.scroll));
        }

        _initSelectedRow() {
            var scope = document.getElementById('us-market-core-options-scope');
            if (scope) {
                scope.style.setProperty('--usm-row-selected-bg', paletteColor('BLUE_0'));
                scope.style.setProperty('--usm-row-selected-name-bg', paletteColor('BLUE_7'));
                scope.style.setProperty('--usm-row-selected-name-text', paletteColor('WHITE'));
            }
            if (typeof MutationObserver !== 'function') return;
            var pending = false;
            this._selectedRowObserver = new MutationObserver(() => {
                if (pending || !this._selectedStockCode) return;
                pending = true;
                var run = () => { pending = false; this._applySelectedRow(false); };
                if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run); else setTimeout(run, 0);
            });
            // 成分股表与盘前一览的表格宿主是后来才建的，所以观察整个核心期权容器（只看节点增删，改类名不会触发）。
            if (scope) this._selectedRowObserver.observe(scope, {childList: true, subtree: true});
        }

        _applySelectedRow(scroll) {
            var code = this._selectedStockCode;
            var target = null;
            document.querySelectorAll(CORE_STOCK_ROW_SELECTOR).forEach(function (row) {
                var selected = Boolean(code) && canonicalUsStockCode(row.dataset.stockCode) === code;
                if (row.classList.contains('usm-row-selected') !== selected) row.classList.toggle('usm-row-selected', selected);
                if (selected && !target && row.offsetParent !== null) target = row;
            });
            if (scroll && target && typeof target.scrollIntoView === 'function') {
                target.scrollIntoView({block: 'nearest', behavior: 'smooth'});
            }
        }

        _hotSettingsKey() {
            // v4 重新定义默认列为“核心期权核心列”；旧版把所有研究列一次性铺开，
            // 会让首次进入页面时横向滚动到很远才能看到代码和异动。
            return 'us-market-core-options-settings-v1';
        }

        _optionDetailSettingsKey() {
            // v2 起默认展示 ATM 上下全部档位；v1 里保存的“仅焦点”不再沿用，
            // 否则老用户会一直停在只剩 ATM / 虚5% 几行的焦点视图。
            return 'us-market-core-option-detail-settings-v1';
        }

        _loadOptionDetailSettings() {
            var defaults = {focusOnly: false, strikeWindow: 10};
            try {
                var saved = JSON.parse(
                    localStorage.getItem(this._optionDetailSettingsKey()) || '{}');
                var value = Number(saved.strikeWindow);
                return {
                    focusOnly: saved.focusOnly === true,
                    strikeWindow: Number.isFinite(value)
                        ? Math.max(1, Math.min(10, Math.round(value)))
                        : defaults.strikeWindow,
                };
            } catch (_) {
                return defaults;
            }
        }

        _saveOptionDetailSettings() {
            try {
                localStorage.setItem(this._optionDetailSettingsKey(),
                    JSON.stringify(this._detailSettings));
            } catch (_) { /* 存储不可用时仅本次页面生效 */ }
        }

        _syncOptionDetailSettingsControls() {
            var focus = document.getElementById('us-market-core-option-focus-only');
            var windowInput = document.getElementById('us-market-core-option-strike-window');
            if (focus) focus.checked = this._detailSettings.focusOnly;
            if (windowInput) windowInput.value = String(this._detailSettings.strikeWindow);
        }

        _applyOptionDetailSetting(control) {
            var settingKey = control && control.dataset.usmOptionDetailSetting;
            if (settingKey === 'focusOnly') {
                this._detailSettings.focusOnly = Boolean(control.checked);
            } else if (settingKey === 'strikeWindow') {
                var value = Number(control.value);
                this._detailSettings.strikeWindow = Number.isFinite(value)
                    ? Math.max(1, Math.min(10, Math.round(value))) : 10;
            } else {
                return;
            }
            this._saveOptionDetailSettings();
            this._syncOptionDetailSettingsControls();
            if (this._detailPayload) this.renderDetail(this._detailPayload, false);
        }

        _applyOptionReplayWidth() {
            var replay = document.getElementById('us-market-core-option-replay');
            if (!replay) return;
            var configured = Number(this._optionTAmountSettings
                && this._optionTAmountSettings.replayTimelineWidth);
            var width = Number.isFinite(configured)
                ? Math.max(820, Math.min(1800, configured)) : 1180;
            replay.style.setProperty('--usm-option-replay-width', Math.round(width) + 'px');
        }

        _loadHotSettings() {
            var defaults = defaultHotSettings();
            try {
                var raw = localStorage.getItem(this._hotSettingsKey());
                var saved = raw ? JSON.parse(raw) : null;
                if (!saved || typeof saved !== 'object') return defaults;
                var sortable = coreHotStyle().SORTABLE || {};
                var storedColumns = saved.columns && saved.columns.length
                    ? saved.columns : defaultHotColumns().filter((key) => {
                        const wave = coreHotStyle().waveColumns || [];
                        return saved.showWaveGroup !== false || !wave.includes(key);
                    });
                return {
                    sortBy: Object.prototype.hasOwnProperty.call(sortable, saved.sortBy)
                        ? saved.sortBy : defaults.sortBy,
                    order: saved.order === 'asc' || saved.order === 'desc'
                        ? saved.order : defaults.order,
                    limit: [10, 20, 30, 50, 100].includes(Number(saved.limit))
                        ? Number(saved.limit) : defaults.limit,
                    rankBadgeTopN: [10, 20, 30, 50].includes(Number(saved.rankBadgeTopN))
                        ? Number(saved.rankBadgeTopN) : defaults.rankBadgeTopN,
                    // 已删除的四个筛选（ATM 涨幅门槛、形态、两个分钟额门槛）的旧存值一律不读，不会把表滤空。
                    hideLowValue: saved.filterModel === CORE_FILTER_MODEL
                        && typeof saved.hideLowValue === 'boolean'
                        ? saved.hideLowValue : defaults.hideLowValue,
                    hideLowLiquidity: saved.filterModel === CORE_FILTER_MODEL
                        && typeof saved.hideLowLiquidity === 'boolean'
                        ? saved.hideLowLiquidity : defaults.hideLowLiquidity,
                    lowLiquidityMinWan: saved.filterModel === CORE_FILTER_MODEL
                        ? normalizeSmallCapYi(saved.lowLiquidityMinWan, defaults.lowLiquidityMinWan)
                        : defaults.lowLiquidityMinWan,
                    filterModel: CORE_FILTER_MODEL,
                    // 2026-10-03 新增：老配置没有这个键时按默认开启。
                    hideSmallCap: typeof saved.hideSmallCap === 'boolean'
                        ? saved.hideSmallCap : defaults.hideSmallCap,
                    smallCapMaxYi: normalizeSmallCapYi(saved.smallCapMaxYi, defaults.smallCapMaxYi),
                    // 旧版开关存的是 true，即今天的「概念均涨幅」。
                    conceptGroup: saved.conceptGroup === true ? 'close'
                        : conceptGroupMode(saved.conceptGroup) ? saved.conceptGroup : null,
                    showWaveGroup: saved.showWaveGroup === true,
                    columns: normalizeHotColumns(restoreDefaultColumns(
                        migrateNewDefaultColumns(storedColumns, saved), saved)),
                    columnMigration: HOT_COLUMN_MIGRATION,
                    columnOrder: normalizeHotColumnOrder(
                        migrateNewDefaultColumns(saved.columnOrder || storedColumns, saved)),
                    quickColumns: normalizeHotQuickColumns(
                        saved.quickColumns, saved.quickColumnModel !== 'column-groups-v2'),
                    quickColumnModel: 'column-groups-v2',
                    columnPanelOpen: saved.columnPanelOpen === true,
                };
            } catch (error) { /* 配置损坏或存储不可用时回安全默认值 */ }
            return defaults;
        }

        _saveHotSettings() {
            try {
                // 兼容字段跟随当前列配置即时落盘；否则一次点击会先保存旧的
                // showWaveGroup，刷新前后会出现短暂的双真相。
                var columns = normalizeHotColumns(this.hotState.columns);
                var waveFields = hotRankColumns();
                this.hotState.showWaveGroup = waveFields.length > 0
                    && waveFields.every((field) => columns.includes(field));
                delete this.hotState.showConcepts;
                this.hotState.quickColumnModel = 'column-groups-v2';
                localStorage.setItem(this._hotSettingsKey(), JSON.stringify(this.hotState));
            } catch (error) { /* 存储不可用时仅本次页面生效 */ }
        }

        _loadHotOptionsFontSize() {
            try {
                var value = Number(localStorage.getItem(HOT_OPTIONS_FONT_SIZE_KEY));
                if (Number.isInteger(value)
                        && value >= HOT_OPTIONS_FONT_MIN && value <= HOT_OPTIONS_FONT_MAX) {
                    return value;
                }
            } catch (_) { /* 存储不可用时回默认值 */ }
            return HOT_OPTIONS_FONT_DEFAULT;
        }

        _saveHotOptionsFontSize() {
            try {
                localStorage.setItem(HOT_OPTIONS_FONT_SIZE_KEY, String(this.hotOptionsFontSize));
            } catch (_) { /* 存储不可用时仅本次页面生效 */ }
        }

        _applyHotOptionsFontSize() {
            var size = this.hotOptionsFontSize + 'px';
            var workspace = document.getElementById('us-market-core-options-workspace');
            var detail = document.getElementById('us-market-core-option-detail-pane');
            [workspace, detail].forEach(function (element) {
                if (!element) return;
                element.style.setProperty('--usm-hot-options-font-size', size);
                element.dataset.usmHotFontSize = String(this.hotOptionsFontSize);
            }, this);
            var value = document.getElementById('us-market-core-options-scope').querySelector('[data-usm-hot-font-value]');
            if (value) value.textContent = size;
        }

        _applyHotOptionsLeftPanelWidth(value) {
            var group = document.querySelector('#UsTop30-tab .us-market-results-group');
            if (!group) return;
            var settingsApi = window.UsMarketHotOptionsStyleSettings;
            var normalized = settingsApi
                    && typeof settingsApi.normalizeLeftPanelWidth === 'function'
                ? settingsApi.normalizeLeftPanelWidth(value, 'auto') : 'auto';
            group.style.setProperty('--usm-hot-options-left-panel-width',
                normalized === 'auto' ? 'max-content' : normalized + 'px');
            group.dataset.usmHotOptionsLeftPanelWidth = normalized;
            document.querySelectorAll('[data-usm-hot-left-width]').forEach(function (control) {
                control.value = normalized === 'auto' ? '' : normalized;
            });
        }

        _saveHotOptionsLeftPanelWidth(value) {
            if (this._hotStyleSettingsController
                    && typeof this._hotStyleSettingsController.setLeftPanelWidth === 'function') {
                this._hotStyleSettingsController.setLeftPanelWidth(value);
                return;
            }
            var settingsApi = window.UsMarketHotOptionsStyleSettings;
            if (!settingsApi || typeof settingsApi.load !== 'function'
                    || typeof settingsApi.save !== 'function') return;
            var settings = settingsApi.load();
            settings.leftPanelWidth = value;
            var saved = settingsApi.save(settings);
            this._applyHotOptionsLeftPanelWidth(saved.leftPanelWidth);
        }

        _changeHotOptionsFontSize(delta) {
            var next = Math.max(HOT_OPTIONS_FONT_MIN, Math.min(
                HOT_OPTIONS_FONT_MAX, this.hotOptionsFontSize + Number(delta || 0)));
            if (next === this.hotOptionsFontSize) return;
            this.hotOptionsFontSize = next;
            this._saveHotOptionsFontSize();
            this._applyHotOptionsFontSize();
        }

        /**
         * 结果筛选区：一组橙色筛选（隐藏低价值期权、隐藏小市值），用公共选择组皮肤（SelectionControls，
         * 筛选类用橙色），选中即实心橙底，再点取消。「形态」筛选已于 2026-10-07 删除，形态列保留。
         */
        _renderHotResultFilters() {
            var host = document.getElementById('us-market-core-options-result-filters');
            if (!host || !window.SelectionControls
                    || typeof SelectionControls.buildGroup !== 'function') return;
            var hideOn = this.hotState.hideLowValue === true;
            var count = Number(this._hotLowValueHiddenCount);
            var hideRule = window.UsMarketRealtimeStyle.hotOptions.lowValueRuleText;
            var hideTitle = hideOn && Number.isFinite(count)
                ? '已隐藏 ' + count + ' 个' + hideRule + '；再点一次显示全部'
                : '隐藏' + hideRule;
            var liqOn = this.hotState.hideLowLiquidity === true;
            var liqWan = normalizeSmallCapYi(this.hotState.lowLiquidityMinWan, HOT_LOW_LIQUIDITY_DEFAULT_WAN);
            var liqCount = Number(this._hotLowLiquidityHiddenCount);
            var liqRule = '自动补位里低流动性的标的（今天期权成交额 < 每分钟' + liqWan
                + '万美元 × 已开盘分钟数，2 小时封顶，开盘头 5 分钟不判断；今天进了期权成交额前200的、关注的除外）。'
                + '固定股不隐藏。代码旁的「低」标签另看平值价差（最近 10 分钟 > 15%）';
            var liqTitle = liqOn && Number.isFinite(liqCount)
                ? '已隐藏 ' + liqCount + ' 个' + liqRule + '；再点一次显示全部'
                : '隐藏' + liqRule;
            var capOn = this.hotState.hideSmallCap === true;
            var capYi = normalizeSmallCapYi(this.hotState.smallCapMaxYi, HOT_SMALL_CAP_DEFAULT_YI);
            var capCount = Number(this._hotSmallCapHiddenCount);
            var capTitle = capOn && Number.isFinite(capCount)
                ? '已隐藏 ' + capCount + ' 个市值≤' + capYi + '亿美元的标的（关注的除外）；再点一次显示全部'
                : '隐藏市值≤' + capYi + '亿美元的标的（关注的除外）';
            host.style.setProperty('--usm-result-filter-inner-bg', paletteColor('ORANGE_0'));
            host.innerHTML = '<div class="qp-choice-group qp-choice-group--single qp-choice-group--orange'
                + ' us-market-hot-options-result-filters-box" role="group" aria-label="结果筛选">'
                + '<span class="qp-choice-heading">结果筛选</span>'
                + '<button type="button" class="qp-choice-item' + (liqOn ? ' selected' : '') + '"'
                + ' data-usm-hot-options-hide-low-liquidity aria-pressed="' + (liqOn ? 'true' : 'false') + '"'
                + ' title="' + escapeHtml(liqTitle) + '">隐藏低流动性</button>'
                + '<button type="button" class="qp-dropdown-toggle us-market-hot-options-small-cap-setting"'
                + ' data-usm-hot-options-low-liquidity-setting aria-haspopup="dialog" aria-expanded="false"'
                + ' title="设置今天每分钟期权额下限（万美元）">≥' + escapeHtml(String(liqWan)) + '万/分 ▾</button>'
                + '<button type="button" class="qp-choice-item' + (hideOn ? ' selected' : '') + '"'
                + ' data-usm-hot-options-hide-low-value aria-pressed="' + (hideOn ? 'true' : 'false') + '"'
                + ' title="' + escapeHtml(hideTitle) + '">隐藏低价值期权</button>'
                + '<button type="button" class="qp-choice-item' + (capOn ? ' selected' : '') + '"'
                + ' data-usm-hot-options-hide-small-cap aria-pressed="' + (capOn ? 'true' : 'false') + '"'
                + ' title="' + escapeHtml(capTitle) + '">隐藏小市值</button>'
                + '<button type="button" class="qp-dropdown-toggle us-market-hot-options-small-cap-setting"'
                + ' data-usm-hot-options-small-cap-setting aria-haspopup="dialog" aria-expanded="false"'
                + ' title="设置小市值阈值（亿美元）">≤' + escapeHtml(String(capYi)) + '亿 ▾</button>'
                + '</div>';
        }

        /** “≤N亿”入口：公共确认浮层带一个数字输入，保存即开启隐藏小市值。 */
        _openHotSmallCapSetting(anchor) {
            if (!window.QPConfirmPopover) return;
            var current = normalizeSmallCapYi(this.hotState.smallCapMaxYi, HOT_SMALL_CAP_DEFAULT_YI);
            QPConfirmPopover.open(anchor, {
                title: '隐藏小市值',
                message: '正股市值小于等于该值的标的不在主表展示；关注的股票不受影响。',
                input: {label: '市值 ≤', value: current, suffix: '亿美元', min: 0, step: 10},
                confirmText: '保存并开启',
                onConfirm: (value) => {
                    this.hotState.smallCapMaxYi = value;
                    this.hotState.hideSmallCap = true;
                    this._saveHotSettings();
                    this._paintHotOptions();
                },
            });
        }

        /** “≥N万”入口：公共确认浮层带一个数字输入，保存即开启隐藏低流动性。 */
        _openHotLowLiquiditySetting(anchor) {
            if (!window.QPConfirmPopover) return;
            var current = normalizeSmallCapYi(this.hotState.lowLiquidityMinWan, HOT_LOW_LIQUIDITY_DEFAULT_WAN);
            QPConfirmPopover.open(anchor, {
                title: '隐藏低流动性',
                message: '自动补位的股票今天期权成交额低于「该值 × 已开盘分钟数」（2 小时封顶）时不在主表展示；'
                    + '今天进了期权成交额前200的、关注的股票不受影响。固定股不隐藏；代码旁的「低」标签看平值价差，不受这里影响。',
                input: {label: '每分钟期权额 ≥', value: current, suffix: '万美元', min: 0, step: 0.5},
                confirmText: '保存并开启',
                onConfirm: (value) => {
                    this.hotState.lowLiquidityMinWan = value;
                    this.hotState.hideLowLiquidity = true;
                    this._saveHotSettings();
                    this._paintHotOptions();
                },
            });
        }

        _syncHotLowValueToggle(hiddenCount, smallCapHiddenCount, lowLiquidityHiddenCount) {
            if (hiddenCount !== undefined) this._hotLowValueHiddenCount = hiddenCount;
            if (smallCapHiddenCount !== undefined) this._hotSmallCapHiddenCount = smallCapHiddenCount;
            if (lowLiquidityHiddenCount !== undefined) this._hotLowLiquidityHiddenCount = lowLiquidityHiddenCount;
            this._renderHotResultFilters();
        }

        /** 回放“上一分钟 / 下一分钟”用实心蓝底按钮，颜色取体系色。 */
        _applyOptionReplayStepColors() {
            var replay = document.getElementById('us-market-core-option-replay');
            if (!replay) return;
            replay.style.setProperty('--usm-replay-step-bg', paletteColor('BLUE_7'));
            replay.style.setProperty('--usm-replay-step-hover', paletteColor('BLUE_8'));
            replay.style.setProperty('--usm-replay-step-text', paletteColor('WHITE'));
        }

        getHotOptionsFontControlsHtml() {
            return '<span class="us-market-hot-options-font-controls" aria-label="核心期权字号">'
                + '<button type="button" class="us-market-hot-options-font-btn" '
                + 'data-usm-hot-font-dec aria-label="缩小核心期权字号">A−</button>'
                + '<button type="button" class="us-market-hot-options-font-value" '
                + 'data-usm-hot-font-reset data-usm-hot-font-value '
                + 'aria-label="恢复核心期权默认字号" title="恢复默认字号">'
                + this.hotOptionsFontSize + 'px</button>'
                + '<button type="button" class="us-market-hot-options-font-btn" '
                + 'data-usm-hot-font-inc aria-label="放大核心期权字号">A+</button></span>'
                + '<label class="us-market-hot-options-width-controls">左侧宽度'
                + '<input type="number" min="600" max="4000" step="1" inputmode="numeric"'
                + ' data-usm-hot-left-width aria-label="核心期权左侧区域宽度（像素）"'
                + ' placeholder="自适应" value="' + this._hotOptionsLeftPanelWidthValue() + '"'
                + ' title="输入固定宽度，留空恢复自适应"><span>px</span></label>';
        }

        _hotOptionsLeftPanelWidthValue() {
            var settingsApi = window.UsMarketHotOptionsStyleSettings;
            var value = settingsApi && typeof settingsApi.load === 'function'
                ? settingsApi.load().leftPanelWidth : 'auto';
            return value === 'auto' ? '' : String(value);
        }

        _isUsWatched(stockCode) {
            return this._usWatchlist.indexOf(canonicalUsStockCode(stockCode)) >= 0;
        }

        /** 供同页其它美股表读取关注态（自选机制的唯一入口仍是本面板）。 */
        isWatched(stockCode) {
            return this._isUsWatched(stockCode);
        }

        _toggleUsWatchlist(stockCode, forceValue) {
            var code = canonicalUsStockCode(stockCode);
            if (!code) return false;
            var present = this._isUsWatched(code);
            var nextValue = forceValue == null ? !present : Boolean(forceValue);
            if (nextValue && !present) this._usWatchlist.unshift(code);
            if (!nextValue && present) {
                this._usWatchlist = this._usWatchlist.filter(function (item) { return item !== code; });
                this._pinnedRows.delete(code);
            }
            this._usWatchlist = saveUsWatchlist(this._usWatchlist);
            this._paintHotOptions();
            // 关注态是同一页面共享的配置：宿主若有其它美股表要同步星标，
            // 通过这个回调得知变化。
            if (typeof this.options.onWatchlistChange === 'function') {
                this.options.onWatchlistChange(code, nextValue);
            }
            return nextValue;
        }

        async _addWatchedStock(stockCode, stockName) {
            var code = canonicalUsStockCode(stockCode);
            if (!code) return;
            this._toggleUsWatchlist(code, true);
            // 主榜行来自最新完整候选池，字段比单股补行更完整，也会随批次刷新。
            // 股票已经在主榜时直接复用，避免一张较早的补行快照反向覆盖它。
            var pinned = (this.hotRows || []).find(function (row) {
                return canonicalUsStockCode(row.stock_code) === code;
            }) || this._pinnedRows.get(code);
            // 历史日不能用当前实时批次补一行，否则会把今天的期权额和涨幅
            // 混进目标日主表。历史日期先保留一个身份占位行，点击后由
            // option_detail 按目标日读取 T 型事实。
            if (!pinned && this._isRealtimeDate()) {
                try {
                    var payload = await QP.fetchJson('/api/us_market/realtime/hot_option_stock?'
                        + new URLSearchParams({stock_code: code}).toString(), {metrics: true});
                    if (payload && payload.available && payload.row) pinned = payload.row;
                } catch (_) { /* 当前没有实时批次时保留关注状态 */ }
            }
            if (!pinned) {
                pinned = {stock_code: code, ticker: code.replace(/^US\./, ''), name: stockName || code,
                    code: code, _watchlist_placeholder: true};
            }
            pinned.stock_code = pinned.stock_code || code;
            pinned.name = pinned.name || stockName || code;
            pinned.code = pinned.stock_code;
            this._pinnedRows.set(code, pinned);
            this._paintHotOptions();
        }

        _renderHotDisplayControls() {
            var host = document.getElementById('us-market-core-options-display-controls');
            if (!host || !window.SelectionControls
                    || typeof SelectionControls.buildGroup !== 'function') return;
            var previousPanel = host.querySelector('[data-usm-hot-columns-panel]');
            if (previousPanel) this._hotColumnPanelScrollTop = previousPanel.scrollTop || 0;
            var sortHtml = SelectionControls.buildGroup({
                kind: 'single',
                label: '排序方式',
                dataAttribute: 'data-usm-hot-quick-sort',
                items: HOT_QUICK_SORT_OPTIONS.map((item) => ({
                    label: item.label,
                    value: item.value,
                    selected: this.hotState.sortBy === item.value,
                })),
            });
            const definitions = hotColumnDefinitions();
            const columns = normalizeHotColumns(this.hotState.columns);
            this.hotState.columns = columns;
            // 旧版 v4 的布尔字段只保留作迁移/观察兼容，始终由当前
            // 列配置推导，避免快捷按钮和持久化状态出现两套真相。
            const waveFields = hotRankColumns();
            this.hotState.showWaveGroup = waveFields.length > 0
                && waveFields.every((field) => columns.includes(field));
            this.hotState.columnOrder = normalizeHotColumnOrder(
                this.hotState.columnOrder || columns);
            this.hotState.quickColumns = normalizeHotQuickColumns(
                this.hotState.quickColumns);
            const orderedDefinitions = hotPanelDefinitions(
                this.hotState.columnOrder, definitions);
            // 快捷开关按面板（表格）列序排，不按勾选先后（全站统一）。
            const quickKeys = QPColumnSettings.orderQuickKeys(this.hotState.quickColumns,
                orderedDefinitions.map((column) => column.key));
            const quickItems = quickKeys.map((key) => {
                const fields = hotQuickFields(key);
                return {
                    label: hotQuickLabel(key), value: key,
                    selected: fields.every((field) => columns.includes(field)),
                };
            });
            var groupHtml = quickItems.length ? SelectionControls.buildGroup({
                kind: 'multi',
                label: '列展示',
                dataAttribute: 'data-usm-hot-quick-column',
                items: quickItems,
            }) : '';
            const panelItems = QPColumnSettings.render({
                items: orderedDefinitions.map(column => ({key: column.key, label: column.label,
                    checked: column.fields.every(field => columns.includes(field)),
                    quick: this.hotState.quickColumns.includes(column.key)})),
                rowAttribute: 'data-usm-hot-column-item', inputAttribute: 'data-usm-hot-column-input',
                quickAttribute: 'data-usm-hot-column-quick', resetAttribute: 'data-usm-hot-columns-reset',
            });
            const panelOpen = this.hotState.columnPanelOpen === true;
            const columnHtml = '<span class="us-market-hot-options-columns-wrap">'
                + '<button type="button" class="us-market-hot-options-columns-toggle"'
                + ' data-usm-hot-columns-toggle aria-expanded="'
                + (panelOpen ? 'true' : 'false') + '" title="选择显示的列 / 拖动排序">列设置 ▾</button>'
                + '<span class="us-market-hot-options-columns-panel"'
                + (panelOpen ? '' : ' hidden') + ' data-usm-hot-columns-panel>'
                + panelItems + '</span></span>';
            var conceptGroupHtml = SelectionControls.buildGroup({
                kind: 'multi',
                label: '归类',
                dataAttribute: 'data-usm-core-concept-group',
                items: CONCEPT_GROUP_MODES.map((mode) => ({
                    label: mode.label, value: mode.value,
                    selected: this.hotState.conceptGroup === mode.value,
                })),
            });
            host.innerHTML = sortHtml + conceptGroupHtml + columnHtml + groupHtml;
            // 成分股小 Tab 只放「列设置」「列展示」，与主表共用同一份列配置（2026-10-07 用户要求对齐）。
            const memberHost = this._memberControlsHost();
            if (memberHost) memberHost.innerHTML = columnHtml + groupHtml;
            [host, memberHost].forEach((owner) => {
                const panel = owner && owner.querySelector('[data-usm-hot-columns-panel]');
                if (!panel) return;
                panel.scrollTop = this._hotColumnPanelScrollTop || 0;
                panel.addEventListener('scroll', () => {
                    this._hotColumnPanelScrollTop = panel.scrollTop || 0;
                });
                panel.addEventListener('qp-columns-move', (event) => {
                    const next = reorderHotColumnOrder(this.hotState.columnOrder, event.detail.from, event.detail.to, event.detail.keyboard);
                    this.hotState.columnOrder = next;
                    this.hotState.columns = next.filter(key => columns.includes(key));
                    this.hotState.columnPanelOpen = true;
                    this._saveHotSettings();
                    this._paintHotOptions();
                });
            });
            if (this._themeBoard) this._themeBoard.repaintMemberTable();
        }

        _memberControlsHost() {
            var scope = document.getElementById('us-market-core-options-scope');
            return scope && scope.querySelector('[data-usm-members-display-controls]');
        }

        /** 成分股表的列与渲染：主表当前可见列（含列设置里的顺序），在「今收」后插「跑赢大盘」。 */
        memberTableConfig() {
            var visible = new Set(normalizeHotColumns(this.hotState.columns));
            var cols = normalizeHotColumnOrder(this.hotState.columnOrder || this.hotState.columns)
                .filter((key) => visible.has(key));
            var at = cols.indexOf('regular_close_pct');
            cols.splice(at < 0 ? cols.length : at + 1, 0, 'excess');
            return {
                style: coreMemberStyle(),
                cols: cols,
                prepareRows: (rows, session) => {
                    var prepared = prepareMemberRows(rows, session).map((row) => Object.assign(row, {
                        _us_watched: this._isUsWatched(row.stock_code),
                    }));
                    return this._aiStrip ? this._aiStrip.decorateRows(prepared) : prepared;
                },
            };
        }

        /** 盘前一览的表：主表同一份列样式与行（不受主表筛选与显示数量影响），概念列与归类沿用主表。 */
        overviewTableConfig() {
            return {
                style: coreHotStyle(),
                cols: CORE_OVERVIEW_COLUMNS,
                rows: () => (this.hotRows || []).filter((row) => row.focus_source !== 'reference'),
                // 主表数据由核心期权工作区可见时的正常刷新负责（与当前小 Tab 无关），这里只看它到没到。
                ready: () => this._hotDataReady,
                group: (rows, grouped) => decorateConceptMeta(grouped ? groupRowsByConcept(rows, 'pre_pct_change') : rows),
            };
        }

        /** 查看全部：只清筛选条件，列设置、排序、字号不动（2026-10-07 用户要求）。 */
        _showAllHotRows() {
            Object.assign(this.hotState, CORE_SHOW_ALL_FILTERS);
            this._saveHotSettings();
            this._syncHotSelectControls();
            this._paintHotOptions();
        }

        /**
         * 恢复默认（2026-10-07 用户定）：只恢复选股的筛选项——显示数量、隐藏低流动性（默认开、1000 万）、
         * 隐藏低价值期权（默认关）、隐藏小市值与阈值；列设置、快捷列、排序、字号、左侧宽度、概念归类方式都不动。点了直接生效，不再二次确认。
         */
        _resetHotSettings() {
            Object.assign(this.hotState, CORE_DEFAULT_FILTERS, {
                smallCapMaxYi: HOT_SMALL_CAP_DEFAULT_YI, lowLiquidityMinWan: HOT_LOW_LIQUIDITY_DEFAULT_WAN,
            });
            this._saveHotSettings();
            this._syncHotSelectControls();
            this._paintHotOptions();
        }

        _syncHotSelectControls() {
            [
                ['us-market-core-options-limit', 'limit'],
                ['us-market-hot-options-rank-badge-top-n', 'rankBadgeTopN'],
            ].forEach(([id, key]) => {
                // 排名标签选择框由共用的样式设置模块生成，两个面板里 id 相同，只在本面板范围内找。
                var select = document.getElementById('us-market-core-options-scope').querySelector('#' + id);
                if (select) select.value = String(this.hotState[key]);
            });
        }

        _applyHotSort(nextSort) {
            this.hotState.sortBy = nextSort
                ? nextSort.col : 'tracked_option_turnover';
            this.hotState.order = nextSort ? nextSort.dir : 'desc';
            this._hotRenderer.setSort({
                col: this.hotState.sortBy, dir: this.hotState.order,
            });
            this._saveHotSettings();
            this._paintHotOptions();
        }

        _bindHotOptionsStyleSettings() {
            var settingsApi = window.UsMarketHotOptionsStyleSettings;
            var root = document.getElementById('us-market-core-options-scope');
            if (!settingsApi || !root || typeof settingsApi.bind !== 'function') return;
            var initialSettings = settingsApi.load();
            this._applyHotOptionsLeftPanelWidth(initialSettings.leftPanelWidth);
            this._hotStyleSettingsController = settingsApi.bind({
                root: root,
                trigger: root.querySelector('[data-usm-hot-options-style-settings]'),
                panel: root.querySelector('[data-usm-hot-options-style-settings-panel]'),
                initial: initialSettings,
                rankBadgeTopN: this.hotState.rankBadgeTopN,
                onRankBadgeChange: (value) => {
                    if (![10, 20, 30, 50].includes(value)) return;
                    this.hotState.rankBadgeTopN = value;
                    this._saveHotSettings();
                    this._paintHotOptions();
                },
                onChange: (settings) => {
                    this._applyHotOptionsLeftPanelWidth(settings.leftPanelWidth);
                    this._paintHotOptions();
                },
            });
        }

        _bindOptionTBoardSettings() {
            var settingsApi = window.UsMarketOptionTBoardSettings;
            var root = document.getElementById('us-market-core-options-scope');
            if (!settingsApi || !root || typeof settingsApi.bind !== 'function') return;
            this._optionTBoardSettingsController = settingsApi.bind({
                root: root,
                trigger: root.querySelector('[data-usm-option-t-style-settings]'),
                panel: root.querySelector('#us-market-core-option-t-style-settings-panel'),
                initial: this._optionTAmountSettings,
                onChange: (settings) => {
                    this._optionTAmountSettings = settings;
                    this._applyOptionReplayWidth();
                    if (this._detailPayload) this.renderDetail(this._detailPayload, false);
                },
            });
        }

        _bindOptionTBoardColumns() {
            var settingsApi = window.UsMarketOptionTBoardColumns;
            var root = document.getElementById('us-market-core-options-scope');
            if (!settingsApi || !root || typeof settingsApi.bind !== 'function') return;
            this._optionTColumnSettingsController = settingsApi.bind({
                trigger: root.querySelector('[data-usm-option-t-columns-toggle]'),
                panel: root.querySelector('[data-usm-option-t-columns-panel]'),
                quickRoot: root.querySelector('#us-market-core-option-t-display-controls'),
                initial: this._optionTColumnSettings,
                onChange: (settings) => {
                    this._optionTColumnSettings = settings;
                    if (this._detailPayload) this.renderDetail(this._detailPayload, false);
                },
            });
        }

        _bindOptionTBoardColumnDrag(host) {
            var controller = this._optionTColumnSettingsController;
            if (!controller || !host) return;
            var dragKey = null;
            host.querySelectorAll('[data-usm-option-t-column]').forEach((header) => {
                header.addEventListener('dragstart', (event) => {
                    dragKey = header.getAttribute('data-usm-option-t-column');
                    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
                });
                header.addEventListener('dragover', (event) => {
                    event.preventDefault();
                    header.classList.add('is-dragover');
                });
                header.addEventListener('dragleave', () => {
                    header.classList.remove('is-dragover');
                });
                header.addEventListener('drop', (event) => {
                    event.preventDefault();
                    header.classList.remove('is-dragover');
                    var targetKey = header.getAttribute('data-usm-option-t-column');
                    if (!dragKey || dragKey === targetKey) return;
                    controller.reorder(dragKey, targetKey);
                    dragKey = null;
                });
                header.addEventListener('dragend', () => {
                    header.classList.remove('is-dragover');
                    dragKey = null;
                });
            });
        }

        _captureApiDebug(slot, payload, rowCount) {
            var debug = this._debug[slot];
            debug.apiMs = payload && payload._api_ms != null ? payload._api_ms : null;
            debug.payloadKb = payload && payload._payload_kb != null
                ? payload._payload_kb : null;
            debug.rowCount = rowCount == null ? null : rowCount;
            debug.status = 200;
            this._captureRefreshDebug(slot);
        }

        _captureRefreshDebug(slot) {
            var debug = this._debug[slot] || (this._debug[slot] = {});
            if (!window.PanelHeader) return;
            var key = 'us-market-realtime:' + slot;
            var track = typeof PanelHeader.trackRefreshInterval === 'function'
                ? PanelHeader.trackRefreshInterval(key) : {intervalStr: null, nowTs: Date.now()};
            debug.intervalStr = track.intervalStr;
            debug.refreshAt = new Date(track.nowTs || Date.now()).toTimeString().slice(0, 8);
            debug.refreshCount = typeof PanelHeader.trackRefreshCount === 'function'
                ? PanelHeader.trackRefreshCount(key) : null;
        }

        _renderDebug(slot) {
            var debug = this._debug[slot] || {};
            var target = document.getElementById('us-market-core-options-debug');
            if (!target) return;
            target.innerHTML = window.PanelHeader
                    && typeof PanelHeader.buildDebugInfoHtml === 'function'
                ? PanelHeader.buildDebugInfoHtml({
                    timeText: debug.refreshAt ? '刷新 ' + debug.refreshAt : null,
                    refreshCount: debug.refreshCount,
                    intervalStr: debug.intervalStr,
                }) : '';
            this._attachDebugPopover(slot);
        }

        _attachDebugPopover(slot) {
            var title = document.getElementById('us-market-core-options-title-row');
            var icon = document.getElementById('us-market-core-options-wifi');
            var debug = this._debug[slot] || {};
            if (!title || !icon || !window.DebugPopover
                    || typeof DebugPopover.iconHtml !== 'function'
                    || typeof DebugPopover.attach !== 'function') return;
            var meta = this.hotMeta;
            icon.innerHTML = DebugPopover.iconHtml({
                delayS: meta && meta.age_seconds,
            });
            DebugPopover.attach(title, {
                api_ms: debug.apiMs,
                payload_kb: debug.payloadKb,
                render_ms: debug.renderMs,
                row_count: debug.rowCount,
                version: meta && (meta.batch_id || meta.data_version),
                req_status: debug.status,
            });
        }

        /** 核心期权（2026-10-07 整份复制自本面板）同在美股页根节点下，它的控件
         * 带同样的 data-usm-* 属性；落在其他期权面板作用域里的事件本面板不处理。 */
        _isForeignScopeEvent() {
            return false;
        }

        _bind() {
            var root = document.getElementById('us-market-core-options-scope');
            if (!root) return;
            this._clickHandler = (event) => {
                if (this._isForeignScopeEvent(event)) return;
                // 概念分析由 document 级 HotConceptPopup 委托处理，不能同时打开期权明细。
                if (event.target.closest('.hc-trigger')) return;
                var alertDebugTrigger = event.target.closest('[data-usm-alert-debug]');
                if (alertDebugTrigger) {
                    event.preventDefault();
                    event.stopPropagation();
                    this._showAlertDebug(alertDebugTrigger);
                    return;
                }
                var fontDec = event.target.closest('[data-usm-hot-font-dec]');
                var fontInc = event.target.closest('[data-usm-hot-font-inc]');
                var fontReset = event.target.closest('[data-usm-hot-font-reset]');
                if (fontDec || fontInc || fontReset) {
                    this._changeHotOptionsFontSize(fontDec ? -1 : (fontInc ? 1 : 0));
                    if (fontReset) {
                        this.hotOptionsFontSize = HOT_OPTIONS_FONT_DEFAULT;
                        this._saveHotOptionsFontSize();
                        this._applyHotOptionsFontSize();
                    }
                    return;
                }
                var watchCell = event.target.closest('td');
                var watchToggle = event.target.closest('[data-usm-watch-toggle]')
                    || (watchCell && watchCell.querySelector('[data-usm-watch-toggle]'));
                if (watchToggle && watchCell && watchCell.querySelector('[data-usm-watch-toggle]')) {
                    event.preventDefault();
                    event.stopPropagation();
                    var watchCode = watchToggle.dataset.usmWatchToggle;
                    if (this._isUsWatched(watchCode)) this._toggleUsWatchlist(watchCode, false);
                    else this._addWatchedStock(watchCode, watchToggle.dataset.stockName);
                    return;
                }
                var optionMetric = event.target.closest(
                    '.us-option-t-metric[data-contract-code]');
                if (optionMetric && this.detailCode && this._trend) {
                    event.preventDefault();
                    event.stopPropagation();
                    this._selectOptionTrendMetric(optionMetric, false);
                    return;
                }
                var replayPrev = event.target.closest('[data-usm-option-replay-prev]');
                var replayNext = event.target.closest('[data-usm-option-replay-next]');
                var replayLive = event.target.closest('[data-usm-option-replay-live]');
                if (replayLive) {
                    event.preventDefault();
                    event.stopPropagation();
                    this._returnToRealtimeOptionReplay();
                    return;
                }
                if (replayPrev || replayNext) {
                    event.preventDefault();
                    event.stopPropagation();
                    this._stepOptionReplay(replayPrev ? -1 : 1);
                    return;
                }
                var conceptGroupButton = event.target.closest('[data-usm-core-concept-group]');
                if (conceptGroupButton) {
                    // 两种归类二选一，再点一次当前选中的就取消归类。
                    var mode = conceptGroupButton.getAttribute('data-usm-core-concept-group');
                    this.hotState.conceptGroup = this.hotState.conceptGroup === mode ? null : mode;
                    this._saveHotSettings();
                    this._renderHotDisplayControls();
                    this._paintHotOptions();
                    return;
                }
                var hotQuickSort = event.target.closest('[data-usm-hot-quick-sort]');
                if (hotQuickSort) {
                    this._applyHotSort({
                        col: hotQuickSort.dataset.usmHotQuickSort, dir: 'desc',
                    });
                    return;
                }
                var hotSettingsReset = event.target.closest('[data-usm-hot-settings-reset]');
                if (hotSettingsReset) {
                    event.preventDefault();
                    event.stopPropagation();
                    this._resetHotSettings();
                            return;
                }
                if (event.target.closest('[data-usm-core-show-all]')) {
                    event.preventDefault();
                    this._showAllHotRows();
                    return;
                }
                var hotLowLiquidityToggle = event.target.closest(
                    '[data-usm-hot-options-hide-low-liquidity]');
                if (hotLowLiquidityToggle) {
                    event.preventDefault();
                    event.stopPropagation();
                    this.hotState.hideLowLiquidity = !this.hotState.hideLowLiquidity;
                    this._saveHotSettings();
                    this._paintHotOptions();
                    return;
                }
                var hotLowLiquiditySetting = event.target.closest(
                    '[data-usm-hot-options-low-liquidity-setting]');
                if (hotLowLiquiditySetting) {
                    event.preventDefault();
                    event.stopPropagation();
                    this._openHotLowLiquiditySetting(hotLowLiquiditySetting);
                    return;
                }
                var hotSmallCapToggle = event.target.closest(
                    '[data-usm-hot-options-hide-small-cap]');
                if (hotSmallCapToggle) {
                    event.preventDefault();
                    event.stopPropagation();
                    this.hotState.hideSmallCap = !this.hotState.hideSmallCap;
                    this._saveHotSettings();
                    this._paintHotOptions();
                    return;
                }
                var hotSmallCapSetting = event.target.closest(
                    '[data-usm-hot-options-small-cap-setting]');
                if (hotSmallCapSetting) {
                    event.preventDefault();
                    event.stopPropagation();
                    this._openHotSmallCapSetting(hotSmallCapSetting);
                    return;
                }
                var hotLowValueToggle = event.target.closest(
                    '[data-usm-hot-options-hide-low-value]');
                if (hotLowValueToggle) {
                    event.preventDefault();
                    event.stopPropagation();
                    this.hotState.hideLowValue = !this.hotState.hideLowValue;
                    this._saveHotSettings();
                    this._paintHotOptions();
                    return;
                }
                var hotColumnsToggle = event.target.closest('[data-usm-hot-columns-toggle]');
                if (hotColumnsToggle) {
                    this.hotState.columnPanelOpen = !this.hotState.columnPanelOpen;
                    this._saveHotSettings();
                    this._renderHotDisplayControls();
                    return;
                }
                var hotColumnsReset = event.target.closest('[data-usm-hot-columns-reset]');
                if (hotColumnsReset) {
                    event.preventDefault();
                    event.stopPropagation();
                    this.hotState.columns = defaultHotColumns();
                    this.hotState.columnOrder = normalizeHotColumnOrder(defaultHotColumnOrder());
                    this.hotState.quickColumns = HOT_QUICK_COLUMN_DEFAULTS.slice();
                    this.hotState.quickColumnModel = 'column-groups-v2';
                    this.hotState.columnPanelOpen = true;
                    this._saveHotSettings();
                    this._paintHotOptions();
                    return;
                }
                var hotColumnInput = event.target.closest('[data-usm-hot-column-input]');
                if (hotColumnInput && hotColumnInput.tagName === 'INPUT') {
                    var hotColumnKey = hotColumnInput.dataset.usmHotColumnInput;
                    var hotColumnFields = hotQuickFields(hotColumnKey);
                    var currentColumns = new Set(this.hotState.columns);
                    var nextOrder = normalizeHotColumnOrder(
                        this.hotState.columnOrder || this.hotState.columns);
                    if (hotColumnInput.checked) {
                        hotColumnFields.forEach((key) => currentColumns.add(key));
                    } else if (currentColumns.size > hotColumnFields.filter(
                            (key) => currentColumns.has(key)).length) {
                        hotColumnFields.forEach((key) => currentColumns.delete(key));
                    } else {
                        hotColumnInput.checked = true;
                        return;
                    }
                    this.hotState.columnOrder = nextOrder;
                    this.hotState.columns = normalizeHotColumns(nextOrder.filter(
                        (key) => currentColumns.has(key)));
                    this.hotState.columnPanelOpen = true;
                    this._saveHotSettings();
                    this._paintHotOptions();
                    return;
                }
                var hotQuickColumn = event.target.closest('[data-usm-hot-column-quick]');
                if (hotQuickColumn && hotQuickColumn.tagName === 'INPUT') {
                    var quickKey = hotQuickColumn.dataset.usmHotColumnQuick;
                    var quickColumns = this.hotState.quickColumns.slice();
                    if (hotQuickColumn.checked) {
                        if (!quickColumns.includes(quickKey)) quickColumns.push(quickKey);
                    } else {
                        quickColumns = quickColumns.filter((key) => key !== quickKey);
                    }
                    this.hotState.quickColumns = normalizeHotQuickColumns(quickColumns);
                    this.hotState.columnPanelOpen = true;
                    this._saveHotSettings();
                    this._paintHotOptions();
                    return;
                }
                var hotToggle = event.target.closest('[data-usm-hot-quick-column]');
                if (hotToggle) {
                    var toggleKey = hotToggle.dataset.usmHotQuickColumn;
                    var fields = hotQuickFields(toggleKey);
                    var enabled = !fields.every((field) => this.hotState.columns.includes(field));
                    if (fields.length) {
                        var quickVisible = new Set(this.hotState.columns);
                        fields.forEach((field) => {
                            if (enabled) quickVisible.add(field);
                            else quickVisible.delete(field);
                        });
                        var quickOrder = normalizeHotColumnOrder(
                            this.hotState.columnOrder || this.hotState.columns);
                        this.hotState.columns = normalizeHotColumns(quickOrder.filter(
                            (field) => quickVisible.has(field)));
                        this.hotState.columnOrder = quickOrder;
                    }
                    this._saveHotSettings();
                    this._paintHotOptions();
                    return;
                }
                var close = event.target.closest('[data-usm-option-close]');
                if (close) { this.closeDetail(); return; }
                var detailTab = event.target.closest('[data-usm-detail-view]');
                if (detailTab) {
                    this._applyDetailView(detailTab.getAttribute('data-usm-detail-view'));
                    return;
                }
                var detailSetting = event.target.closest('[data-usm-option-detail-setting]');
                if (detailSetting) {
                    this._applyOptionDetailSetting(detailSetting);
                    return;
                }
                var row = null;
                var isHotRow = false;
                // 成分股表（2026-10-07）与主表同一套交互：行数据取成分股当前画出来的那一行。
                row = event.target.closest(CORE_STOCK_ROW_SELECTOR);
                isHotRow = Boolean(row);
                var memberRow = Boolean(row && row.closest(CORE_MEMBERS_HOST_SELECTOR));
                var overviewRow = Boolean(row && row.closest(CORE_OVERVIEW_HOST_SELECTOR));
                if (row) {
                    var cell = event.target.closest('td[data-col]');
                    var isStockName = Boolean(isHotRow && cell && cell.dataset.col === 'name');
                    // 9R～今R 是核心期权候选池内的历史排名展示列，不是
                    // 期权明细入口；美股这里不能复用 A 股整行展开交互。
                    // 只拦截核心期权的排名列，其他非期权列仍保持 T 型看板行为。
                    var isHotRankColumn = Boolean(
                        isHotRow && cell && /^rank_d\d+$/.test(cell.dataset.col)
                    );
                    if (isHotRankColumn) return;
                    // 形态格点 5 分钟 / 15 分钟段（2026-10-08 方案 23.3）：右侧正股 K 线切到对应级别，
                    // 同一只已打开时只切级别；否则照常走下面点整行打开这只股票的入口。
                    var trendInterval = isHotRow && window.UsMarketRealtimeStyle
                        ? window.UsMarketRealtimeStyle.trendIntervalOf(event.target) : null;
                    if (trendInterval && this._openTrendInterval(row.dataset.stockCode, trendInterval)) return;
                    var hotRowData = null;
                    if (isHotRow) {
                        var hotCode = canonicalUsStockCode(row.dataset.stockCode);
                        hotRowData = memberRow
                            ? (this._themeBoard && this._themeBoard.memberRow(row.dataset.stockCode)) || null
                            : overviewRow
                            ? (this._overview && this._overview.row(row.dataset.stockCode)) || null
                            : (this.hotRows || []).find(function (item) {
                                return canonicalUsStockCode(item && item.stock_code) === hotCode;
                            }) || this._pinnedRows.get(hotCode) || null;
                    }
                    var optionTarget = isHotRow && cell
                        ? hotOptionTrendTarget(cell.dataset.col, hotRowData) : null;
                    if (isStockName) optionTarget = hotOptionBestAtmTarget(hotRowData);
                    var isOptionColumn = Boolean(
                        isHotRow && cell && (OPTION_TREND_COLUMNS.has(cell.dataset.col)
                            || optionTarget));
                    this.openStock(row.dataset.stockCode, row.dataset.stockName, {
                        reveal: !isStockName,
                        showTrend: isHotRow || isOptionColumn,
                        selectedOption: optionTarget,
                    });
                }
            };
            this._contextMenuHandler = (event) => {
                if (this._isForeignScopeEvent(event)) return;
                var stockName = event.target.closest
                    && event.target.closest(CORE_STOCK_NAME_SELECTOR);
                if (!stockName || typeof this.options.onStockNameContextMenu !== 'function') return;
                var row = stockName.closest('tr[data-stock-code]');
                event.preventDefault();
                event.stopPropagation();
                this.options.onStockNameContextMenu({
                    stockCode: row.dataset.stockCode,
                    stockName: row.dataset.stockName || stockName.textContent.trim(),
                    anchor: stockName,
                });
            };
            this._inputHandler = (event) => {
                if (this._isForeignScopeEvent(event)) return;
                if (event.target.matches && event.target.matches('[data-usm-option-replay-slider]')) {
                    // 用户重新输入（键盘或再次拖动）意味着上一轮兜底的迟到标记不再适用。
                    this._optionReplayLateCommit = null;
                    this._previewOptionReplay(Number(event.target.value));
                    return;
                }
            };
            this._changeHandler = (event) => {
                if (this._isForeignScopeEvent(event)) return;
                if (event.target.matches
                        && event.target.matches('[data-usm-option-replay-slider]')) {
                    var replayDrag = this._optionReplayPointerDrag;
                    if (replayDrag && !replayDrag.settled) replayDrag.committed = true;
                    this._commitOptionReplay(Number(event.target.value));
                    return;
                }
                var hotLeftWidth = event.target.closest
                    && event.target.closest('[data-usm-hot-left-width]');
                if (hotLeftWidth) {
                    this._saveHotOptionsLeftPanelWidth(hotLeftWidth.value || 'auto');
                    return;
                }
                var detailSetting = event.target.closest
                    && event.target.closest('[data-usm-option-detail-setting]');
                if (detailSetting) {
                    this._applyOptionDetailSetting(detailSetting);
                    return;
                }
                if (event.target.id === 'us-market-core-options-limit') {
                    const hotLimit = Number(event.target.value);
                    if (![10, 20, 30, 50, 100].includes(hotLimit)) return;
                    this.hotState.limit = hotLimit;
                    this._saveHotSettings();
                    this._paintHotOptions();
                    return;
                }
                if (event.target.id === 'us-market-hot-options-rank-badge-top-n') {
                    const rankBadgeTopN = Number(event.target.value);
                    if (![10, 20, 30, 50].includes(rankBadgeTopN)) return;
                    this.hotState.rankBadgeTopN = rankBadgeTopN;
                    this._saveHotSettings();
                    if (this._hotStyleSettingsController
                            && typeof this._hotStyleSettingsController.setRankBadgeTopN === 'function') {
                        this._hotStyleSettingsController.setRankBadgeTopN(rankBadgeTopN);
                    }
                    this._paintHotOptions();
                    return;
                }
                return;
            };
            root.addEventListener('click', this._clickHandler);
            root.addEventListener('contextmenu', this._contextMenuHandler);
            root.addEventListener('input', this._inputHandler);
            root.addEventListener('change', this._changeHandler);
            // 只认从本滑块开始的指针拖动；具体监听在拖动开始时才挂到 document，
            // 避免全局常驻监听，也不影响原生 range 行为。
            this._optionReplayPointerDownHandler = (event) => {
                if (this._isForeignScopeEvent(event)) return;
                var target = event.target;
                if (!target || !target.matches
                        || !target.matches('[data-usm-option-replay-slider]')) return;
                if (target.disabled) return;
                // 只接受主指针、左键：右键菜单与多指手势不启动回放拖动。
                if (event.isPrimary === false) return;
                if (event.button != null && event.button !== 0) return;
                this._beginOptionReplayPointerDrag(event, target);
            };
            root.addEventListener('pointerdown', this._optionReplayPointerDownHandler);
        }

        _selectOptionTrendMetric(optionMetric, automatic) {
            if (!optionMetric || !this._trend) return;
            var optionCode = optionMetric.dataset.contractCode;
            if (!optionCode) return;
            this._optionTrendSelectedCode = String(optionCode);
            if (!automatic) {
                this._optionTrendManualSelection = true;
                this._optionTrendAutoSelectionPending = false;
                this._optionTrendSelectionPending = false;
                this._optionTrendPreferredRole = null;
                this._optionTrendPreferredSide = optionMetric.dataset.optionSide || null;
            }
            var stockCode = optionMetric.dataset.stockCode || this.detailCode;
            var optionSide = optionMetric.dataset.optionSide || '';
            var host = document.getElementById('us-market-core-option-detail-host');
            if (host) {
                host.querySelectorAll('.us-option-t-metric.is-selected-focus, '
                    + '.us-option-t-metric.is-user-selected-focus')
                    .forEach((cell) => {
                        cell.classList.remove('is-selected-focus');
                        cell.classList.remove('is-user-selected-focus');
                    });
                if (!automatic) {
                    host.querySelectorAll('.us-option-t-metric.is-default-focus')
                        .forEach((cell) => cell.classList.remove('is-default-focus'));
                }
                host.querySelectorAll('.us-option-t-metric[data-contract-code]')
                    .forEach((cell) => {
                        if (cell.dataset.contractCode !== String(optionCode)) return;
                        if (optionSide && cell.dataset.optionSide !== optionSide) return;
                        cell.classList.add('is-selected-focus');
                        if (!automatic) cell.classList.add('is-user-selected-focus');
                    });
            }
            this._trend.showIntraday(stockCode, optionCode, optionSide + ' · ' + optionCode);
            if (typeof this._trend.setReplayCursor === 'function') {
                this._trend.setReplayCursor(this._hasActiveOptionReplayCursor()
                    ? this._optionReplayCursorMinute : null);
            }
        }

        _tradeDate() {
            if (typeof this.options.getTradeDate !== 'function') return '实时';
            return this.options.getTradeDate() || '实时';
        }

        _isRealtimeDate() {
            return this._tradeDate() === '实时';
        }

        _isOptionReplaySession() {
            // 2026-09-25 时间轴全局化后不再要求"已点开个股"：核心期权主表自己
            // 就能停在某个历史分钟（未选个股时按分钟读主表 as-of 帧）。
            // 实时日仍然只在用户真的把游标拖离最新分钟时才锁主表，否则保持
            // 实时跟随，让批次推送照常刷。
            var tradeDate = this._tradeDate();
            var contextReady = this.detailCode
                ? this._optionReplayStockCode === this.detailCode
                    && this._optionReplayTradeDate === tradeDate
                : this._optionReplayGlobalTradeDate === this._optionReplayArchiveDate();
            return Boolean(contextReady)
                && (tradeDate !== '实时'
                    || (this._optionReplayLiveMode && Boolean(this._optionReplayCursorMinute)));
        }

        _hasActiveOptionReplayCursor() {
            return this._isOptionReplaySession()
                && this._optionReplayCursorTradeDate === this._tradeDate()
                && Boolean(this._optionReplayCursorMinute);
        }

        _shouldRenderHotPayload(payload) {
            var meta = payload && payload._meta || {};
            // 只要焦点股票已经进入分钟回放会话（历史日或实时日暂停），
            // 主表的来源就必须锁定为 replay frame。普通批次可以缓存，但不能
            // 把当前分钟的 alert_level / alert_debug 和行集合抹掉。
            return !(this._isOptionReplaySession() && meta.replay !== true);
        }

        _hotUrl() {
            var params = new URLSearchParams({
                sort_by: 'tracked_option_turnover', order: 'desc', scope: 'focus',
                // 富途筛选接口已经确定候选池；服务端只返回一个安全上限，
                // “显示”数量在浏览器本地截取。
                limit: '100',
                trade_date: this._tradeDate(),
            });
            return '/api/us_market/realtime/hot_options?' + params.toString();
        }

        setTradeDate(tradeDate) {
            // 日期切换后，旧日期的焦点 T 形和分时图不应继续留在页面上。
            // 先关闭旧焦点，再清理回放游标，避免用户把旧数据误认成新日期。
            if (this.detailCode) this.closeDetail();
            this._hotRequestId += 1;
            this._detailRequestId += 1;
            this._optionReplayRequestId += 1;
            this._optionReplayFrameRequestId += 1;
            this._optionReplayFrameCache.clear();
            this._optionReplayRequestedIndex = null;
            this._optionReplayAxis = null;
            this._optionReplayAnomalies = [];
            this._optionReplayGlobalAnomalies = [];
            this._optionReplayGlobalAnomalyDate = null;
            this._optionReplayGlobalAnomalyInflight = null;
            this._optionReplayStockCode = null;
            this._optionReplayTradeDate = null;
            this._optionReplayInitInflight = null;
            this._optionReplayAuxState = null;
            this._optionReplayStatusBase = null;
            this._optionReplayPendingMinute = null;
            this._optionReplayRenderedMinute = null;
            this._cancelOptionReplayPointerDrag();
            this._optionReplayLiveMode = false;
            this._optionReplayLiveChain = null;
            this._optionReplayLiveStock = null;
            this._optionReplayLiveBaseDetail = null;
            this._optionReplayLiveBaseStockCode = null;
            this._optionReplayGlobalMinutes = [];
            this._optionReplayGlobalTradeDate = null;
            this._optionReplayCursorMinute = null;
            this._optionReplayCursorTradeDate = null;
            this._renderedHotUrl = null;
            // 日期切换时先让主工作区请求完成，再刷新已打开的焦点明细/四联图，
            // 避免与核心期权/实时榜请求同时争用实时接口。
            this._pendingDateBoundRefresh = true;
            this.hotRows = [];
            this._hotDataReady = false;
            // 关注行缓存只属于上一个日期；跨日继续复用会把旧日成交额
            // 伪装成当前历史日数据。关注名单本身仍保留，重新加载后再补行。
            this._pinnedRows.clear();
            this.hotMeta = {
                available: false,
                historical: tradeDate !== '实时',
                trade_date: tradeDate,
                state: tradeDate === '实时' ? 'waiting_for_batch' : 'historical_loading',
            };
            this._resetGlobalOptionReplayTimeline(tradeDate);
            this._paintHotOptions();
            if (this._themeBoard) {
                this._themeBoard.setTradeDate(tradeDate);
                if (this._isHotVisible()) this._themeBoard.ensureLoaded();
            }
            if (this._overview) this._overview.setTradeDate(tradeDate);
            if (window.UsMarketOptionTopOwners && this._isHotVisible()) {
                window.UsMarketOptionTopOwners.refresh(tradeDate);
            }
        }

        refreshDateBoundViews() {
            if (this._themeBoard && this._isHotVisible()) this._themeBoard.ensureLoaded();
            if (window.UsMarketOptionTopOwners && this._isHotVisible()) {
                window.UsMarketOptionTopOwners.refresh(this._tradeDate());
            }
            if (!this._pendingDateBoundRefresh) return;
            this._pendingDateBoundRefresh = false;
            if (this.detailCode) this.refreshDetail();
            if (this._trend && this._trend.code
                    && this._trend.stockSection && !this._trend.stockSection.hidden) {
                this._trend.refreshStock();
            }
        }

        async refreshHotOptions() {
            var requestId = ++this._hotRequestId;
            var url = this._hotUrl();
            try {
                var payload = await QP.fetchJson(url, {
                    metrics: true, etag: this._hotCache.has(url),
                });
                if (requestId !== this._hotRequestId || url !== this._hotUrl()) return false;
                if (window.AvailabilityNotice) window.AvailabilityNotice.clear(
                    document.getElementById('us-market-core-options-status'));
                if (payload === QP.NOT_MODIFIED) {
                    this._debug.hot.status = 304;
                    this._captureRefreshDebug('hot');
                    this._renderDebug('hot');
                    payload = this._hotCache.get(url);
                    if (payload && this._renderedHotUrl !== url) this.renderHotOptions(payload);
                    return false;
                }
                if (!payload) return false;
                cacheSet(this._hotCache, url, payload, 32);
                // 即使当前回放会话暂时禁止绘制，也要先保存同日的日级上下文，
                // 这样分钟帧合并时“期权昨额”等静态字段不会丢失。
                this._rememberHistoricalHotBase(payload);
                if (!this._shouldRenderHotPayload(payload)) {
                    this._pendingHotPayload = payload;
                    return false;
                }
                this.renderHotOptions(payload);
                return true;
            } catch (error) {
                if (requestId === this._hotRequestId) {
                    this._renderError(error && error.temporarilyUnavailable ? error.message : '核心期权榜刷新失败', 'hot');
                    if (error && error.temporarilyUnavailable && window.AvailabilityNotice) {
                        window.AvailabilityNotice.show(document.getElementById('us-market-core-options-status'),
                            error.message, Boolean(this._renderedHotUrl));
                    }
                }
                return false;
            }
        }

        _rememberHistoricalHotBase(payload) {
            var meta = payload && payload._meta || {};
            var tradeDate = meta.trade_date;
            if (!meta.historical || meta.replay || !tradeDate) return;
            var rows = Array.isArray(payload.rows) ? payload.rows : [];
            var map = new Map(rows.map(function (row) {
                return [canonicalUsStockCode(row.stock_code), Object.assign({}, row)];
            }));
            if (map.size) {
                this._historicalHotBaseRows.set(tradeDate, map);
                this._historicalHotBasePayloads.set(tradeDate, payload);
            }
        }

        _mergeReplayHotRows(rows, tradeDate) {
            // 回放主表必须服从当前分钟帧的事实集合。旧实现把历史日榜
            // TopN 整池补回来，再把没有分钟归档的股票渲染成空行；这既不
            // 是“当时过滤出来的标的”，也会把部分归档误显示成 50+ 个无行情标的。
            // 日级上下文若需要保留，应由后端在实际返回的分钟行中显式携带，
            // 不能通过扩大行集合来补齐。
            return (rows || []).map(function (row) {
                return Object.assign({}, row, {_replay_minute_available: true});
            });
        }

        async _ensureHistoricalHotBase(tradeDate) {
            if (this._historicalHotBaseRows.has(tradeDate)) return true;
            var payload = this._historicalHotBasePayloads.get(tradeDate);
            if (payload) {
                this._rememberHistoricalHotBase(payload);
                return this._historicalHotBaseRows.has(tradeDate);
            }
            await this.refreshHotOptions();
            return this._historicalHotBaseRows.has(tradeDate);
        }

        renderHotOptions(payload) {
            if (!payload || payload === QP.NOT_MODIFIED) return;
            var incomingMeta = payload._meta || {};
            var isReplay = incomingMeta.replay === true;
            // 实时日回放的业务选择仍是“实时”，但主表 as-of 帧必须带真实
            // 交易日；允许它通过日期闸门，其他历史日仍严格拒绝跨日响应。
            var liveReplayTradeDate = this._optionReplayLiveMode
                && this._optionReplayTradeDate === '实时'
                && this.hotMeta && this.hotMeta.trade_date;
            if (incomingMeta.historical
                    && incomingMeta.trade_date !== this._tradeDate()
                    && !(isReplay && liveReplayTradeDate
                        && incomingMeta.trade_date === liveReplayTradeDate)) return;
            if (!isReplay && !this._shouldRenderHotPayload(payload)) {
                this._rememberHistoricalHotBase(payload);
                this._pendingHotPayload = payload;
                return;
            }
            if (isReplay) this._pendingHotPayload = null;
            var sourceRowsForDebug = isReplay ? (payload.hot_rows || payload.rows || [])
                : (payload.rows || []);
            this._captureApiDebug('hot', payload, sourceRowsForDebug.length);
            if (!isReplay) {
                cacheSet(this._hotCache, this._hotUrl(), payload, 32);
                this._rememberHistoricalHotBase(payload);
            }
            var sourceRows = isReplay
                ? this._mergeReplayHotRows(payload.hot_rows || payload.rows || [], incomingMeta.trade_date)
                : (payload.rows || []);
            // 盘前催化：行日期取自响应里的 `catalyst` 摘要，详情由弹窗点开时按需取回
            // （响应不再带 catalyst_details）。缺表或当天没有批次时摘要给 enabled=false，
            // 列显示"未启用"，行情照常渲染。
            this._catalystDate = (payload.catalyst && payload.catalyst.trade_date)
                || incomingMeta.trade_date || '';
            if (window.UsCatalystStyle && typeof window.UsCatalystStyle.registerDetails === 'function') {
                window.UsCatalystStyle.registerDetails(this._catalystDate, payload.catalyst_details);
            }
            if (this._catalystDate) {
                sourceRows.forEach(function (row) { row._usCatalystDate = this._catalystDate; }, this);
            }
            var conceptRows = sourceRows.map(function (row) {
                var next = Object.assign({}, row, {code: row.stock_code});
                // 表头排序同值或缺值（盘前期权列全空）时的收口：按当前时段涨幅从高到低。盘前的
                // current_pct_change 还是上一交易日常规时段的涨幅，盘前一律用盘前涨幅。
                next.pct_chg = row.market_session === 'pre' || finiteNumber(row.current_pct_change) === null
                    ? finiteNumber(row.pre_pct_change) : finiteNumber(row.current_pct_change);
                // 主表股5m/股15m与下方原生K线同源；旧滚动字段仅留在后端计算链路。
                next.stock_pct_5m = finiteNumber(row.stock_bar_pct_5m);
                next.stock_pct_15m = finiteNumber(row.stock_bar_pct_15m);
                next.atm_best_pct_change = maxAvailableNumber(
                    next.atm_call_pct_change, next.atm_put_pct_change);
                next.atm_best_pct_5m = maxAvailableNumber(
                    next.atm_call_pct_5m, next.atm_put_pct_5m);
                window.UsMarketRealtimeStyle.hotOptions.attachAtmLiquidity(next);
                window.UsMarketRealtimeStyle.hotOptions.attachRegularClosePct(
                    next, Boolean(incomingMeta.historical && !isReplay));
                return next;
            }, this);
            this.hotRows = window.UsMarketTableStyle
                && typeof window.UsMarketTableStyle.enrichConcepts === 'function'
                ? window.UsMarketTableStyle.enrichConcepts(conceptRows) : conceptRows;
            this.hotMeta = payload._meta || {};
            this._hotDataReady = true;
            this._syncHotSelectControls();
            if (!isReplay) this._renderedHotUrl = this._hotUrl();
            this._paintHotOptions();
            // 盘前一览的行情列与主表同一批行：主表一更新就跟着重画。
            if (this._overview && this._overview.visible()) this._overview.paint();
            if (window.UsMarketHotBarCountdown) window.UsMarketHotBarCountdown.sync(this.hotMeta);
            // 日级主表数据（含 source_ts）到位后就能铺当日分钟轴：时间轴是热门
            // 期权工作区的常驻控件，不需要先点开某只个股。回放帧自身也会走到
            // 这里，但 isReplay 时轴已经就绪，重复调用只做幂等校正。
            this._applyGlobalOptionReplayAxis();
            this._syncThemePulse(isReplay ? incomingMeta.replay_ts : null);
        }

        /**
         * 题材热力图跟着主表走（方案第二十二节 22.3、第二十四节）：实时批次到了「5分 15分」取最新一轮；
         * 回放帧到了「5分 15分」、今天一列与停在今天的成分股都取不晚于该帧时刻的一轮；历史日期且没有游标时清掉。
         * 不另起轮询。
         */
        _syncThemePulse(replayTs) {
            if (!this._themeBoard || typeof this._themeBoard.syncCursor !== 'function' || !this._isHotVisible()) return;
            var cursor = replayTs || (this._hasActiveOptionReplayCursor() ? this._optionReplayCursorMinute : null);
            var day = this._optionReplayArchiveDate();
            if (cursor && day) {
                this._themeBoard.syncCursor({tradeDate: day, asOf: cursor});
            } else if (this._tradeDate() === '实时') {
                this._themeBoard.syncCursor({tradeDate: '实时'});
            } else {
                this._themeBoard.syncCursor(null);
            }
        }

        _paintHotOptions() {
            this._renderHotDisplayControls();
            this._renderHotResultFilters();
            var status = document.getElementById('us-market-core-options-status');
            var host = document.getElementById('us-market-core-options-table-host');
            if (!host || !status) return;
            host.removeAttribute('aria-busy');
            var renderStarted = performance.now();
            var meta = this.hotMeta || {};
            if (!meta.available) {
                if (meta.replay) {
                    var replayMinute = meta.replay_ts || meta.trade_date || this._tradeDate();
                    status.textContent = '分钟回溯 · ' + replayMinute + ' · 当前分钟无本地归档';
                    host.innerHTML = '<div class="us-market-empty">'
                        + '当前分钟没有已归档的核心期权数据。请拖到时间轴上标记为可用的分钟，'
                        + '系统不会用邻近分钟或日终数据代替这一帧。</div>';
                } else if (meta.historical) {
                    var historicalDate = meta.trade_date || this._tradeDate();
                    var loading = meta.state === 'historical_loading';
                    status.textContent = loading
                        ? '历史日额加载中 · ' + historicalDate
                        : '该交易日尚无核心期权日额归档 · ' + historicalDate;
                    host.innerHTML = '<div class="us-market-empty">'
                        + (loading ? '正在读取所选交易日的期权成交额'
                            : '该日没有已归档的期权成交额，不展示当前实时数据')
                        + '</div>';
                } else {
                    status.textContent = meta.state === 'stale'
                        ? '行情更新异常 · 实时数据已过期 · 最后更新 ' + timeLabel(meta.source_ts)
                        : '等待首个完整实时批次';
                    host.innerHTML = '<div class="us-market-empty">'
                        + (meta.state === 'stale'
                            ? '行情暂时没有更新，恢复后本页会自动刷新。'
                            : '正在等行情数据，到了会自动显示。')
                        + '</div>';
                }
                this._debug.hot.renderMs = performance.now() - renderStarted;
                this._renderDebug('hot');
                return;
            }
            var activeSort = {col: this.hotState.sortBy, dir: this.hotState.order};
            var rowMap = new Map((this.hotRows || []).map(function (row) {
                return [canonicalUsStockCode(row.stock_code), row];
            }));
            this._pinnedRows.forEach(function (row, code) {
                if (!this._isUsWatched(code)) return;
                var current = rowMap.get(code);
                if (current) {
                    // 主榜刷新行优先，并回写关注缓存；补行只负责主榜候选池外的股票。
                    this._pinnedRows.set(code, current);
                    return;
                }
                rowMap.set(code, row);
            }, this);
            var allRows = decorateLowLiquidity(decorateHotSinceOpenPct(Array.from(rowMap.values())));
            if (this._aiStrip) allRows = this._aiStrip.decorateRows(allRows);   // 「AI信号」「AI末次」两列
            var hiddenLowValueCount = this.hotState.hideLowValue
                ? allRows.filter(isLowValueHotOption).length : 0;
            var candidateRows = this.hotState.hideLowValue
                ? allRows.filter(function (row) { return !isLowValueHotOption(row); })
                : allRows;
            var smallCapYi = normalizeSmallCapYi(this.hotState.smallCapMaxYi, HOT_SMALL_CAP_DEFAULT_YI);
            var hiddenSmallCapCount = 0;
            if (this.hotState.hideSmallCap) {
                // 关注是用户的明确选择，不因市值被隐藏。
                var smallCap = filterHotSmallCap(candidateRows, smallCapYi,
                    (code) => this._isUsWatched(code));
                candidateRows = smallCap.rows;
                hiddenSmallCapCount = smallCap.hidden;
            }
            var hiddenLowLiquidityCount = 0;
            if (this.hotState.hideLowLiquidity) {
                var lowLiquidity = filterHotLowLiquidity(candidateRows,
                    normalizeSmallCapYi(this.hotState.lowLiquidityMinWan, HOT_LOW_LIQUIDITY_DEFAULT_WAN),
                    (code) => this._isUsWatched(code));
                candidateRows = lowLiquidity.rows;
                hiddenLowLiquidityCount = lowLiquidity.hidden;
            }
            // 排名针对当前看板候选池计算；开启低价值过滤后，被隐藏的行不再
            // 占用 Top10 名次，用户看到的标签始终是当前可见候选里的前十。
            decorateHotAtmPctRanks(candidateRows);
            this._syncHotLowValueToggle(hiddenLowValueCount, hiddenSmallCapCount, hiddenLowLiquidityCount);
            var sortedRows = this._hotRenderer.sortRows(candidateRows, activeSort);
            var groupMode = conceptGroupMode(this.hotState.conceptGroup);
            var conceptGrouped = Boolean(groupMode);
            var tableRows = sortedRows.slice(0, this.hotState.limit);
            // 归类在截取 TopN 之后做：显示的仍是当前排序下的前 N 行，只是按概念聚到一起。
            if (conceptGrouped) tableRows = groupRowsByConcept(tableRows, groupMode.field);
            var visibleRows = decorateConceptMeta(tableRows);
            var alertEnabled = !meta.historical || meta.replay;
            // 标题行状态只保留时点与过滤总数；各项筛选条件本身已经在筛选栏里可见。
            var filteredCount = allRows.length - candidateRows.length
                + tableRows.length - visibleRows.length;
            status.textContent = (meta.replay
                ? '分钟回放 · ' + (meta.replay_ts || meta.trade_date || this._tradeDate())
                : meta.historical
                ? '历史 · ' + (meta.trade_date || this._tradeDate())
                : sessionLabel(meta.market_session) + ' · ' + timeLabel(meta.source_ts))
                + ' · 已过滤 ' + filteredCount + ' 个';
            var rankBadgeTopN = this.hotState.rankBadgeTopN;
            var renderRows = visibleRows.map(function (row) {
                var next = Object.assign({}, row, {
                    _rank_badge_top_n: rankBadgeTopN,
                    _us_watched: this._isUsWatched(row.stock_code),
                });
                // 历史日级榜只有日终/短留存快照，不能把它伪装成某一分钟的
                // 实时异动；真正的闪电只在回放帧或实时批次显示。
                if (meta.historical && !meta.replay) {
                    next.alert_level = 0;
                    next.alert_reasons = [];
                    next.alert_reason_text = '';
                }
                return next;
            }, this);
            // 列设置中的顺序就是表格顺序；不能再用固定 COL_ORDER 过滤，否则拖动
            // 只会改变面板里的文字顺序，表头本身不会跟着移动。
            var visibleColumnSet = new Set(normalizeHotColumns(this.hotState.columns));
            var visibleCols = normalizeHotColumnOrder(
                this.hotState.columnOrder || this.hotState.columns).filter(
                    (key) => visibleColumnSet.has(key));
            host.innerHTML = this._hotRenderer.buildHtml({
                cols: visibleCols,
                rows: renderRows,
            }, activeSort, {
                preserveColumnOrder: true,
                prependCols: [
                    {header: '#', cell: function (_row, index) { return String(index + 1); }},
                ],
                rowAttrs: function (row) {
                    var level = Number(row.alert_level || 0);
                    var replayAnomaly = Boolean(row._replay_anomaly);
                    var replayMissing = meta.replay
                        && row._replay_minute_available === false;
                    var reasons = Array.isArray(row.alert_reasons)
                        ? row.alert_reasons.filter(Boolean).join('、') : '';
                    var alertQuality = row.alert_debug && row.alert_debug.alert_quality
                        ? row.alert_debug.alert_quality : 'normal';
                    var classes = [];
                    if (alertEnabled && replayAnomaly) {
                        classes.push('us-market-hot-options-alert');
                    }
                    if (alertQuality === 'low_liquidity') classes.push('is-alert-low-liquidity');
                    if (replayAnomaly) classes.push('is-replay-anomaly');
                    if (replayMissing) classes.push('is-replay-missing');
                    if (conceptGrouped) {
                        // 按概念归类时相邻概念组交替底色，组首行加分隔线，一眼分出组。
                        if (row._concept_group_index % 2 === 1) classes.push('usm-concept-band');
                        if (row._concept_group_first && row._concept_group_index > 0) {
                            classes.push('usm-concept-group-start');
                        }
                    }
                    var classAttr = classes.length ? ' class="' + classes.join(' ') + '"' : '';
                    var title = replayMissing ? ' title="当前分钟没有该标的的本地分钟归档"' : '';
                    return classAttr + title + ' data-alert-level="' + level
                        + '" data-alert-reasons="' + escapeHtml(reasons)
                        + '" data-alert-quality="' + escapeHtml(alertQuality)
                        + '" data-replay-minute-available="' + (replayMissing ? 'false' : 'true')
                        + '" data-stock-code="' + escapeHtml(row.stock_code)
                        + '" data-stock-name="' + escapeHtml(row.name || row.ticker || '') + '"';
                }.bind(this),
                rowsAlreadySorted: true,
                emptyMessage: '当前批次暂无已跟踪期权成交额',
            });
            this._hotRenderer.setSort({
                col: this.hotState.sortBy, dir: this.hotState.order,
            });
            this._hotRenderer.bindSortEvents(host, (nextSort) => {
                this._applyHotSort(nextSort);
            });
            this._debug.hot.renderMs = performance.now() - renderStarted;
            this._debug.hot.rowCount = renderRows.length;
            this._renderDebug('hot');
            this._attachHotDebugPopover();
        }

        _closeAlertDebug() {
            if (this._alertDebugPopup) this._alertDebugPopup.remove();
            this._alertDebugPopup = null;
        }

        _alertDebugNumber(value, digits) {
            var number = Number(value);
            if (!Number.isFinite(number)) return '—';
            return number.toFixed(digits == null ? 2 : digits);
        }

        _alertDebugPct(value) {
            var number = Number(value);
            return Number.isFinite(number) ? (number >= 0 ? '+' : '')
                + (number * 100).toFixed(2) + '%' : '—';
        }

        _showAlertDebug(trigger) {
            this._closeAlertDebug();
            var raw = trigger && trigger.getAttribute('data-alert-debug');
            var debug = {};
            try { debug = raw ? JSON.parse(raw) : {}; } catch (_) { debug = {}; }
            var row = trigger.closest('tr[data-stock-code]');
            var tickerCell = row && row.querySelector('td[data-col="ticker"]');
            var ticker = tickerCell ? tickerCell.textContent.trim() : '—';
            var level = Number(debug.level || trigger.dataset.alertLevel || 0);
            var checks = Array.isArray(debug.checks) ? debug.checks : [];
            var popup = document.createElement('section');
            popup.className = 'us-market-alert-debug-popover';
            popup.setAttribute('role', 'dialog');
            popup.setAttribute('aria-label', ticker + ' 异动调试信息');
            var scopeLabel = debug.scope === 'historical_minute_replay'
                ? '历史分钟回放' : debug.scope === 'historical_day' ? '历史日级' : '实时盘中';
            var reasonText = row && row.dataset.alertReasons
                ? row.dataset.alertReasons : '未达到异动提醒门槛';
            var source = debug.source || '当前响应未提供来源';
            popup.innerHTML = '<header><h3>' + escapeHtml(ticker || '股票')
                + ' · 异动等级 ' + escapeHtml(level) + '</h3>'
                + '<button type="button" data-usm-alert-debug-close aria-label="关闭">×</button></header>'
                + '<dl>'
                + '<dt>模式</dt><dd>' + escapeHtml(scopeLabel) + '</dd>'
                + '<dt>回放时间</dt><dd>' + escapeHtml(debug.replay_ts || '当前批次') + '</dd>'
                + '<dt>触发原因</dt><dd>' + escapeHtml(reasonText || '—') + '</dd>'
                + '<dt>正股 5m / 15m</dt><dd>' + escapeHtml(this._alertDebugPct(debug.stock_pct_5m))
                + ' / ' + escapeHtml(this._alertDebugPct(debug.stock_pct_15m)) + '</dd>'
                + '<dt>ATM 购 5m</dt><dd>' + escapeHtml(this._alertDebugPct(debug.call_pct_5m)) + '</dd>'
                + '<dt>ATM 沽 5m</dt><dd>' + escapeHtml(this._alertDebugPct(debug.put_pct_5m)) + '</dd>'
                + '<dt>方向一致期权</dt><dd>' + escapeHtml(debug.aligned_side || '—')
                + ' · ' + escapeHtml(this._alertDebugPct(debug.aligned_option_pct_5m)) + '</dd>'
                + '<dt>方向一致成交额</dt><dd>'
                + escapeHtml(Number.isFinite(Number(debug.aligned_turnover_5m))
                    ? Number(debug.aligned_turnover_5m).toLocaleString('en-US') + ' USD' : '—')
                + (debug.alert_quality === 'low_liquidity' ? ' · 低流动性轻提醒' : '') + '</dd>'
                + '<dt>方向一致弹性</dt><dd>'
                + escapeHtml(this._alertDebugNumber(debug.aligned_leverage_5m, 1)) + '×</dd>'
                + '<dt>IV / Delta</dt><dd>' + escapeHtml(this._alertDebugNumber(debug.iv, 3))
                + ' / ' + escapeHtml(this._alertDebugNumber(debug.delta, 3)) + '</dd>'
                + '</dl>'
                + '<div class="us-market-alert-debug-checks">'
                + (checks.length ? checks.map(function (item) {
                    return '<div>· ' + escapeHtml(item) + '</div>';
                }).join('') : '· 当前帧没有额外判定说明') + '</div>'
                + '<div class="us-market-alert-debug-note">数据源：' + escapeHtml(source)
                + '<br>这只是“当前时点的价格/弹性提醒”，不是 Gamma squeeze 结论；Gamma 需要可得的逐分钟 Greeks 或重新计算模型。</div>';
            popup.querySelector('[data-usm-alert-debug-close]').addEventListener('click', () => {
                this._closeAlertDebug();
            });
            document.body.appendChild(popup);
            this._alertDebugPopup = popup;
            var box = typeof window.computeAnchoredBox === 'function'
                ? window.computeAnchoredBox(trigger, {
                    width: 372, gap: 10, anchorVertical: true,
                    height: popup.offsetHeight || 360,
                }) : {left: 12, top: '12px', transform: 'none', width: 372, maxHeight: 600};
            popup.style.left = box.left + 'px';
            popup.style.top = box.top;
            popup.style.transform = box.transform;
            popup.style.width = box.width + 'px';
            popup.style.maxHeight = box.maxHeight + 'px';
            var scheduleFrame = typeof window.requestAnimationFrame === 'function'
                ? window.requestAnimationFrame.bind(window)
                : function (callback) { return window.setTimeout(callback, 0); };
            scheduleFrame(() => {
                if (!this._alertDebugPopup || this._alertDebugPopup !== popup) return;
                var next = typeof window.computeAnchoredBox === 'function'
                    ? window.computeAnchoredBox(trigger, {
                        width: 372, gap: 10, anchorVertical: true,
                        height: popup.offsetHeight || 360,
                    }) : box;
                popup.style.left = next.left + 'px';
                popup.style.top = next.top;
                popup.style.transform = next.transform;
                popup.style.width = next.width + 'px';
                popup.style.maxHeight = next.maxHeight + 'px';
            });
        }

        _attachHotDebugPopover() {
            this._attachDebugPopover('hot');
        }

        _renderError(message, slot) {
            var status = document.getElementById('us-market-core-options-status');
            if (status) status.textContent = message;
        }

        async openStock(stockCode, stockName, options) {
            if (!stockCode) return;
            options = options || {};
            this.selectStock(stockCode);       // 打开哪只就选中哪只（方案 10.14）
            var detailChanged = stockCode !== this.detailCode;
            var selectedOption = options.selectedOption || null;
            var replayTradeDate = this._tradeDate();
            var replayCursorActive = this._hasActiveOptionReplayCursor();
            var preserveReplay = replayCursorActive && !detailChanged;
            var switchInReplay = replayCursorActive && detailChanged;
            this.detailCode = stockCode;
            this.detailName = stockName || stockCode;
            if (detailChanged) {
                // T 形只展示批量快照；1 分钟图必须由用户明确点击某一档触发。
                this._optionTrendAutoSelectionPending = false;
                this._optionTrendManualSelection = false;
                this._optionTrendSelectedCode = null;
                this._optionTrendSelectionPending = false;
                this._optionTrendPreferredRole = null;
                this._optionTrendPreferredSide = null;
            }
            if (selectedOption && (selectedOption.contractCode || selectedOption.optionRole)) {
                this._optionTrendSelectedCode = selectedOption.contractCode
                    ? String(selectedOption.contractCode) : null;
                this._optionTrendPreferredRole = selectedOption.optionRole || null;
                this._optionTrendPreferredSide = selectedOption.optionSide || null;
                this._optionTrendManualSelection = true;
                this._optionTrendSelectionPending = true;
                this._optionTrendAutoSelectionPending = false;
            }
            this._syncOptionDetailSettingsControls();
            var pane = document.getElementById('us-market-core-option-detail-pane');
            var title = document.getElementById('us-market-core-option-detail-title');
            var date = document.getElementById('us-market-core-option-detail-date');
            var host = document.getElementById('us-market-core-option-detail-host');
            var quality = document.getElementById('us-market-core-option-catalog-quality');
            if (pane) pane.hidden = false;
            this._focusHeatmapThemes(stockCode);
            if (title) title.textContent = this.detailName + ' · 期权T形看板';
            var detailStock = document.getElementById('usm-detail-stock-name');
            if (detailStock) detailStock.textContent = this.detailName;
            if (date) date.textContent = this._isRealtimeDate() ? '实时' : this._tradeDate();
            if (quality) quality.hidden = true;
            // stale-while-revalidate：切换股票时保留旧 T 形 DOM，完整新响应到达后
            // 再原位替换。避免先清空主表/T形区造成整页闪白和高度跳变。
            if (host && !host.childElementCount) {
                host.innerHTML = '<div class="us-market-empty">期权列表加载中...</div>';
            }
            var trendPromise = Promise.resolve();
            this._initTrendController();
            if (this._trend) {
                if (options.showTrend) {
                    trendPromise = this._trend.show(stockCode, this.detailName);
                } else {
                    this._trend.hide();
                }
            }
            if (preserveReplay) {
                // 同一标的在分钟回放中重复点击时，不能再请求历史日终详情。
                // 该响应会把当前分钟 T 形看板覆盖成收盘快照；同时使仍在路上的
                // 旧详情请求失效，避免它稍后异步回写日终数据。
                this._detailRequestId += 1;
                this._applyPendingOptionTrendSelection();
                await trendPromise;
                return;
            }
            if (switchInReplay) {
                // 已经处于分钟回放时切换标的，直接读取同一日期 + 当前分钟的
                // 回放帧，不先请求历史日终详情，避免用户看到“先收盘、后回放”的闪切。
                this._detailRequestId += 1;
                if (host) {
                    host.innerHTML = '<div class="us-market-empty">正在读取 '
                        + escapeHtml(this._optionReplayMinuteLabel(
                            this._optionReplayCursorMinute)) + ' 分钟回放...</div>';
                }
                await Promise.all([
                    this._loadOptionReplay(stockCode, replayTradeDate), trendPromise,
                ]);
                return;
            }
            // 右侧 T 形看板在同一网格列原位展开。这里不能调用 scrollIntoView，
            // 否则浏览器会为了暴露右栏而纵向滚动，
            // 造成左侧股票列表头部突然顶到页面顶部。
            await Promise.all([this.refreshDetail({reuseRecent: true}), trendPromise]);
        }

        /** reuseRecent：用户点开时为 true，5 秒内取过同一 URL 就直接用缓存；定时刷新不走这条。 */
        async refreshDetail(options) {
            if (!this.detailCode) return;
            var code = this.detailCode;
            var requestId = ++this._detailRequestId;
            var params = new URLSearchParams({stock_code: code});
            if (!this._isRealtimeDate()) params.set('trade_date', this._tradeDate());
            var recentUrl = '/api/us_market/realtime/options?' + params.toString();
            var fetchedAt = this._detailFetchedAt.get(recentUrl);
            if (options && options.reuseRecent && this._detailCache.has(recentUrl)
                    && fetchedAt && Date.now() - fetchedAt < DETAIL_REUSE_MS
                    && !this._hasActiveOptionReplayCursor()) {
                this.renderDetail(this._detailCache.get(recentUrl), true);
                // 与正常取数后的步骤一致：同一股票的分钟回放轴照常建立（同股同日在途复用，不重复请求）。
                this._loadOptionReplay(code, this._tradeDate());
                return;
            }
            var url = '/api/us_market/realtime/options?' + params.toString();
            try {
                var payload = await QP.fetchJson(url, {
                    etag: this._detailCache.has(url),
                });
                if (requestId !== this._detailRequestId || code !== this.detailCode) return;
                var notModified = payload === QP.NOT_MODIFIED;
                if (notModified) payload = this._detailCache.get(url);
                if (!payload) return;
                cacheSet(this._detailCache, url, payload, 64);
                cacheSet(this._detailFetchedAt, url, Date.now(), 64);
                // 历史分钟回放期间，日终详情只是静态兜底数据，不能覆盖当前分钟帧。
                // 这条保护也覆盖日期切换后的 date-bound refresh，而不只是重复点同一行。
                var replayCursorActive = this._hasActiveOptionReplayCursor();
                if (!replayCursorActive) this.renderDetail(payload, notModified);
                if (!replayCursorActive) {
                    this._loadOptionReplay(code, this._tradeDate());
                }
            } catch (error) {
                if (requestId === this._detailRequestId) {
                    var host = document.getElementById('us-market-core-option-detail-host');
                    var meta = document.getElementById('us-market-core-option-detail-meta');
                    if (host && !this._detailPayload) {
                        host.innerHTML = '<div class="us-market-empty">期权列表刷新失败</div>';
                    }
                    if (meta) meta.textContent = '刷新失败 · 已保留原看板';
                }
            }
        }

        _resolveOptionTrendPreferredCode(rows) {
            if (this._optionTrendSelectedCode || !this._optionTrendPreferredRole) return;
            var role = this._optionTrendPreferredRole;
            var preferred = (rows || []).find(function (row) {
                return row && Array.isArray(row.roles)
                    && row.roles.indexOf(role) >= 0 && row.contract_code;
            });
            if (preferred) this._optionTrendSelectedCode = String(preferred.contract_code);
        }

        _findOptionTrendMetric(host, contractCode, optionSide) {
            if (!host || !contractCode) return null;
            var selected = null;
            host.querySelectorAll('.us-option-t-metric[data-contract-code]')
                .forEach(function (cell) {
                    if (selected || cell.dataset.contractCode !== String(contractCode)) return;
                    if (optionSide && cell.dataset.optionSide !== optionSide) return;
                    selected = cell;
                });
            return selected;
        }

        _applyPendingOptionTrendSelection() {
            var host = document.getElementById('us-market-core-option-detail-host');
            if (!host || !this._optionTrendSelectionPending) return false;
            this._resolveOptionTrendPreferredCode(
                this._detailPayload && this._detailPayload.rows || []);
            var metric = this._findOptionTrendMetric(
                host, this._optionTrendSelectedCode, this._optionTrendPreferredSide);
            this._optionTrendSelectionPending = false;
            if (!metric) return false;
            this._selectOptionTrendMetric(metric, false);
            return true;
        }

        renderDetail(payload, notModified) {
            var host = document.getElementById('us-market-core-option-detail-host');
            var meta = document.getElementById('us-market-core-option-detail-meta');
            var date = document.getElementById('us-market-core-option-detail-date');
            var qualityHost = document.getElementById('us-market-core-option-catalog-quality');
            if (!host || !meta) return;
            var rows = payload.rows || [];
            this._detailPayload = payload;
            var state = payload._meta || {};
            if (date) {
                var detailDate = state.trade_date || this._tradeDate();
                date.textContent = state.historical ? detailDate : '实时 · ' + detailDate;
            }
            var replayMinuteLabel = state.replay
                ? (state.replay_ts || payload.replay_ts || '—') : '';
            if (state.replay && !rows.length) {
                // 空回放帧的含义是“这一分钟没有归档到该标的的合约”，
                // 不是“这只股票没有期权覆盖”。两者混用会让用户以为选错了
                // 标的，也会把“换个分钟还有数据”误读成整只标的没数据。
                if (qualityHost) {
                    qualityHost.textContent = '';
                    qualityHost.hidden = true;
                }
                host.innerHTML = '<div class="us-market-empty">该分钟没有归档到 '
                    + escapeHtml(this.detailName || this.detailCode || '该标的')
                    + ' 的期权合约 · ' + escapeHtml(String(replayMinuteLabel))
                    + ' · 拖动时间轴可换一个分钟</div>';
                meta.textContent = '分钟回溯 · ' + replayMinuteLabel
                    + ' · 本分钟无该标的归档';
                return;
            }
            var visibleTColumns = (this._optionTColumnSettings.columnOrder || [])
                .filter((key) => this._optionTColumnSettings.columns.includes(key));
            var board = window.UsMarketOptionTBoard.render(payload, Object.assign({},
                this._detailSettings, {
                    amountSettings: this._optionTAmountSettings,
                    columns: visibleTColumns.length
                        ? visibleTColumns : this._optionTColumnSettings.columns,
                }));
            if (state.replay) {
                var greekStatus = state.greeks_available
                    ? ' · IV/Delta按 raw 快照 as-of' : ' · IV/Delta超出留存窗口';
                meta.textContent = board.summary + (board.summary ? ' · ' : '')
                    + '分钟回溯 · ' + (state.replay_ts || payload.replay_ts || '—')
                    + greekStatus;
            } else if (state.historical) {
                meta.textContent = board.summary + (board.summary ? ' · ' : '')
                    + '历史日终 · ' + (state.trade_date || this._tradeDate())
                    + ' · 5m/15m未归档';
            } else {
                // 标题不能只凭「常规盘开着」就写"期权实时"：逐行 live/age_seconds
                // 已经能说明这批报价里有多少是沿用的旧报价（数据源会给约 15 分钟
                // 延迟快照，写侧按源时间倒退沿用最后有效报价）。
                var liveFlagRows = rows.filter(function (row) {
                    return row && typeof row.live === 'boolean';
                });
                var liveRowCount = liveFlagRows.filter(function (row) {
                    return row.live === true;
                }).length;
                var sessionText = state.option_market_open ? '期权实时' : '期权最近有效报价';
                if (state.option_market_open && liveFlagRows.length
                        && liveRowCount === 0) {
                    sessionText = '期权报价延迟（沿用最近有效报价）';
                }
                meta.textContent = board.summary + (board.summary ? ' · ' : '')
                    + sessionLabel(state.market_session) + ' · '
                    + sessionText
                    + ' · ' + timeLabel(state.source_ts);
            }
            var quality = payload.catalog_quality || null;
            var duplicateCount = quality && Number(quality.duplicate_contract_count);
            if (qualityHost && duplicateCount > 0) {
                var qualityDate = quality.catalog_date || state.trade_date || this._tradeDate();
                var source = quality.source === 'futu' ? '富途' : (quality.source || '数据源');
                qualityHost.textContent = '数据源提示：' + qualityDate + ' ' + source
                    + '返回 ' + duplicateCount + ' 个重复合约代码，'
                    + '系统已自动去重后使用，不影响当前焦点期权展示。';
                qualityHost.hidden = false;
            } else if (qualityHost) {
                qualityHost.textContent = '';
                qualityHost.hidden = true;
            }
            host.innerHTML = board.html;
            this._bindOptionTBoardColumnDrag(host);
            this._resolveOptionTrendPreferredCode(rows);
            this._applyPendingOptionTrendSelection();
            // 不再自动选择默认合约分时；点击 T 形单元后才调用
            // /api/us_market/realtime/option_intraday。
            if (this._optionTrendSelectedCode) {
                host.querySelectorAll('.us-option-t-metric[data-contract-code]')
                    .forEach((cell) => {
                        if (cell.dataset.contractCode !== this._optionTrendSelectedCode) return;
                        if (this._optionTrendPreferredSide
                                && cell.dataset.optionSide !== this._optionTrendPreferredSide) return;
                        cell.classList.add('is-selected-focus');
                        if (this._optionTrendManualSelection) {
                            cell.classList.add('is-user-selected-focus');
                            cell.classList.remove('is-default-focus');
                        }
                    });
            }
        }

        _optionReplayParts() {
            var root = document.getElementById('us-market-core-option-replay');
            if (!root) return null;
            return {
                root: root,
                status: root.querySelector('[data-usm-option-replay-status]'),
                loading: root.querySelector('[data-usm-option-replay-loading]'),
                slider: root.querySelector('[data-usm-option-replay-slider]'),
                prev: root.querySelector('[data-usm-option-replay-prev]'),
                next: root.querySelector('[data-usm-option-replay-next]'),
                time: root.querySelector('[data-usm-option-replay-time]'),
                liveButton: root.querySelector('[data-usm-option-replay-live]'),
                info: root.querySelector('[data-qp-help="us-option-minute-replay-info"]'),
                progress: root.querySelector('[data-usm-option-replay-progress]'),
                coverage: root.querySelector('[data-usm-option-replay-coverage]'),
            };
        }

        _resetGlobalOptionReplayTimeline(tradeDate) {
            // 切日期时时间轴要立刻反映"正在等当日数据"，不能继续显示上一天的
            // 分钟与异动点；轴本身等主表数据（source_ts）到达后重建。
            var parts = this._optionReplayParts();
            if (parts && parts.slider) {
                parts.slider.disabled = true;
                parts.slider.min = '0';
                parts.slider.max = '0';
                parts.slider.value = '0';
            }
            if (parts && parts.time) parts.time.textContent = '--:--';
            this._optionReplayGlobalMinutes = [];
            this._optionReplayGlobalTradeDate = null;
            this._updateOptionReplayNavigation(0);
            this._renderOptionReplayStatus('正在读取 '
                + (tradeDate === '实时' ? '最新批次' : tradeDate) + ' 的分钟数据…');
        }

        _applyGlobalOptionReplayAxis() {
            // 全局时间轴：工作区可见 + 当日主表数据到位就铺满分钟轴，
            // 默认游标实时日停在最新批次分钟、历史日停在收盘（都是最后一格）。
            // 历史日顺带把收盘帧读进主表，切完日期不用再点个股。
            var parts = this._optionReplayParts();
            var axisDate = this._optionReplayArchiveDate();
            var sessionMinutes = this._optionReplaySessionMinutes();
            if (!parts || !parts.slider || !axisDate || !sessionMinutes.length) return false;
            var tradeDate = this._tradeDate();
            var minutes = this._mergeOptionReplayGlobalMinutes(axisDate, sessionMinutes);
            var preservedIndex = this._optionReplayCursorTradeDate === tradeDate
                && this._optionReplayCursorMinute
                ? minutes.indexOf(this._optionReplayCursorMinute) : -1;
            var index = this._optionReplayTimeline().defaultCursorIndex(minutes, preservedIndex);
            if (index < 0) return false;
            var firstPaint = this._optionReplayAxis == null || this._optionReplayRequestedIndex == null;
            parts.slider.disabled = false;
            parts.slider.min = '0';
            parts.slider.max = String(minutes.length - 1);
            parts.slider.value = String(index);
            this._optionReplayRequestedIndex = index;
            if (parts.time) parts.time.textContent = this._optionReplayMinuteLabel(minutes[index]);
            this._updateOptionReplayNavigation(index);
            this._loadGlobalReplayAnomalies(axisDate);
            parts.status.hidden = false;
            parts.coverage.hidden = false;
            parts.coverage.textContent = '当日分钟轴 ' + minutes.length + ' 个时点'
                + ' · 主表按分钟取不晚于该分钟的最近一批';
            if (tradeDate === '实时') {
                // 实时日保持"实时跟随"：只把滑块摆在最新批次分钟，不落游标，
                // 批次推送照常刷新主表；用户拖动时才建立回放会话。
                this._optionReplayLiveMode = true;
                var paused = this._optionReplayCursorMinute != null;
                if (parts.liveButton) {
                    parts.liveButton.hidden = !paused;
                    parts.liveButton.disabled = !paused;
                }
                // 已经拖走游标（暂停）时保留回放文案：批次刷新不能把它说成实时跟随。
                if (!paused) {
                    this._renderOptionReplayStatus('实时跟随 · 最新批次 '
                        + this._optionReplayMinuteLabel(minutes[index]));
                }
                return true;
            }
            if (preservedIndex >= 0) return true;
            this._optionReplayCursorMinute = minutes[index];
            this._optionReplayCursorTradeDate = tradeDate;
            if (firstPaint) this._seekGlobalOptionReplay(index);
            return true;
        }

        _loadGlobalReplayAnomalies(tradeDate) {
            // 未选个股时时间轴显示全市场异动；事件按交易日取一次即可。
            if (!tradeDate || this._optionReplayGlobalAnomalyDate === tradeDate) return;
            if (this._optionReplayGlobalAnomalyInflight === tradeDate) return;
            this._optionReplayGlobalAnomalyInflight = tradeDate;
            var self = this;
            Promise.resolve(QP.fetchJson(
                '/api/us_market/realtime/anomaly_events?trade_date='
                + encodeURIComponent(tradeDate), {metrics: true},
            )).then(function (payload) {
                if (self._optionReplayGlobalAnomalyInflight === tradeDate) {
                    self._optionReplayGlobalAnomalyInflight = null;
                }
                if (!payload || payload === QP.NOT_MODIFIED) return;
                var rows = Array.isArray(payload.rows) ? payload.rows : [];
                if (self._optionReplayArchiveDate() !== tradeDate) return;
                self._optionReplayGlobalAnomalyDate = tradeDate;
                self._optionReplayGlobalAnomalies = rows;
            }).catch(function () {
                if (self._optionReplayGlobalAnomalyInflight === tradeDate) {
                    self._optionReplayGlobalAnomalyInflight = null;
                }
            });
        }

        _syncStockReplayAnomalies(stockCode) {
            // 快速切股路径不跑整条辅助序列（那正是切标卡顿的来源），但异动点
            // 必须立刻可用：直接用已取到的当日全市场事件按股票过滤。派生事件
            // （整链 + 正股分钟）只在完整打开流程里补，合并优先级不变。
            var code = String(stockCode || '').toUpperCase();
            if (!code) return;
            var self = this;
            var keyOf = function (row) {
                return row.stock_code + '|' + self._optionReplayMinuteKey(
                    self._optionReplayEventMinute(row));
            };
            var byKey = new Map((self._optionReplayAnomalies || []).map(function (row) {
                return [keyOf(row), row];
            }));
            (self._optionReplayGlobalAnomalies || []).forEach(function (row) {
                if (String(row.stock_code || '').toUpperCase() !== code) return;
                var key = keyOf(row);
                if (!byKey.has(key)) byKey.set(key, row);
            });
            this._optionReplayAnomalies = Array.from(byKey.values());
        }

        _optionReplayTimeline() {
            var timeline = window.UsMarketHotReplayTimeline;
            if (!timeline) {
                // 时间轴规则只有一份实现；缺文件时明确失败，不静默降级成另一套。
                throw new Error('UsMarketHotReplayTimeline 未加载');
            }
            return timeline;
        }

        _optionReplayMinuteKey(value) {
            return this._optionReplayTimeline().minuteKey(value);
        }

        _optionReplayEventDetail(row) {
            return (row.anomaly_level || this._optionReplayAnomalyLevel(row)) + ' · 策略' + (row.strategy_code || 'A')
                + ' · 规则' + (row.rule_version || 'v2')
                + ' · 期权5m增量 '
                + (row.call_5m_delta_pp == null ? '—' : Math.round(row.call_5m_delta_pp) + 'pp')
                + ' · 正股5m '
                + (row.stock_pct_5m == null ? '—' : (Number(row.stock_pct_5m) * 100).toFixed(2) + '%')
                + ' · 新高' + (row.is_new_high ? '✓' : '—');
        }

        _optionReplayEventSummary(row) {
            var anomalyLevel = row.anomaly_level || this._optionReplayAnomalyLevel(row);
            var optionValue = row.call_5m_delta_pp == null
                ? NaN : Number(row.call_5m_delta_pp);
            var stockValue = row.stock_pct_5m == null ? NaN : Number(row.stock_pct_5m);
            var optionDelta = Number.isFinite(optionValue)
                ? (optionValue >= 0 ? '+' : '') + Math.round(optionValue) + 'pp' : '—';
            var stockDelta = Number.isFinite(stockValue)
                ? (stockValue >= 0 ? '+' : '') + (stockValue * 100).toFixed(2) + '%' : '—';
            return {
                reason: anomalyLevel + ' · 期权 5m 增量 ' + optionDelta,
                threshold: '分级阈值：P2≈30pp / P1≈100pp / P0≈150pp'
                    + ' · 正股 5m ' + stockDelta + '（仅作解释）'
                    + (row.adjacent_burst ? ' · 相邻档同步放量' : '')
                    + (row.is_new_high ? ' · 刷新30分钟高点' : ''),
            };
        }

        _optionReplayAnomalyLevel(row) {
            return this._optionReplayTimeline().anomalyLevel(row);
        }

        _optionReplayEventMinute(row) {
            return this._optionReplayTimeline().anomalyMinute(row);
        }

        _optionReplayMinuteIndex(value) {
            var target = this._optionReplayMinuteKey(value);
            if (!target) return -1;
            return this._optionReplayMinutes().findIndex(function (minute) {
                return this._optionReplayMinuteKey(minute) === target;
            }, this);
        }

        _optionReplayIndexRatio(index, minuteCount) {
            var count = Number(minuteCount) || 0;
            if (count <= 1) return 0.5;
            return Math.max(0, Math.min(1, Number(index) / (count - 1)));
        }

        _seekOptionReplayMinute(value) {
            var index = this._optionReplayMinuteIndex(value);
            if (index < 0) return false;
            this._commitOptionReplay(index);
            return true;
        }

        _computeReplayAnomalies(stockPayload, chainPayload, tradeDate, stockCode) {
            var stockBars = (stockPayload && stockPayload.minutes || []).map(function (bar) {
                return {
                    key: this._optionReplayMinuteKey(bar.minute_point),
                    bar: bar,
                };
            }, this).filter(function (item) {
                return item.key && item.bar.price != null
                    && Number.isFinite(Number(item.bar.price));
            }).sort(function (left, right) {
                return left.key.localeCompare(right.key);
            });
            var allContracts = (chainPayload && chainPayload.contracts || []).filter(function (contract) {
                return contract.option_type === 'CALL';
            });
            var nearestExpiry = allContracts.reduce(function (nearest, contract) {
                var expiry = String(contract.expiry_date || '').slice(0, 10);
                return !nearest || expiry < nearest ? expiry : nearest;
            }, '');
            var contracts = allContracts.filter(function (contract) {
                return String(contract.expiry_date || '').slice(0, 10) === nearestExpiry;
            });
            if (!stockBars.length || !contracts.length) return [];
            var callMaps = contracts.map(function (contract) {
                return {
                    contract: contract,
                    pct: new Map((contract.minutes || []).map(function (bar) {
                        return [this._optionReplayMinuteKey(bar.minute_point), bar.pct_change];
                    }, this)),
                };
            }, this);
            var events = [];
            var lastEventSerial = null;
            var lastEventLevel = null;
            var levelPriority = {P2: 1, P1: 2, P0: 3};
            stockBars.forEach(function (item, index) {
                if (index < 5) return;
                var key = item.key;
                var current = item.bar;
                var previous = stockBars[index - 5].bar;
                if (Number(previous.price) === 0) return;
                var previousKey = stockBars[index - 5].key;
                var stock5 = Number(current.price) / Number(previous.price) - 1;
                var hits = callMaps.map(function (item) {
                    var now = Number(item.pct.get(key));
                    var old = Number(item.pct.get(previousKey));
                    if (!Number.isFinite(now) || !Number.isFinite(old)) return null;
                    return {item: item, now: now, old: old, delta: (now - old) * 100};
                }).filter(Boolean);
                if (!hits.length) return;
                var maxHit = hits.reduce(function (best, hit) {
                    return !best || hit.delta > best.delta ? hit : best;
                }, null);
                var hitStrikes = new Set(hits.filter(function (hit) {
                    return hit.delta >= 30;
                }).map(function (hit) { return Number(hit.item.contract.strike_price); }));
                var adjacentRun = 0;
                var allStrikes = contracts.map(function (contract) {
                    return Number(contract.strike_price);
                }).filter(Number.isFinite);
                var adjacentBurst = Array.from(new Set(allStrikes))
                    .sort(function (a, b) { return a - b; }).some(function (strike) {
                        adjacentRun = hitStrikes.has(strike) ? adjacentRun + 1 : 0;
                        return adjacentRun >= 3;
                    });
                var delta = maxHit.delta;
                if (delta < 30 && !adjacentBurst) return;
                var anomalyLevel = adjacentBurst || delta >= 150 ? 'P0'
                    : delta >= 100 ? 'P1' : 'P2';
                var nowPct = maxHit.now;
                var oldPct = maxHit.old;
                var serialParts = key.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/);
                var eventSerial = serialParts
                    ? Date.UTC(Number(serialParts[1]), Number(serialParts[2]) - 1,
                        Number(serialParts[3]), Number(serialParts[4]), Number(serialParts[5]))
                    : null;
                // 与实时扫描器的 15 分钟 cooldown 对齐，避免最近到期档连续爬坡时
                // 每一分钟都打一个 A 点；但 P2→P1/P0 升级必须立即显示。
                var escalated = levelPriority[anomalyLevel] > (levelPriority[lastEventLevel] || 0);
                if (eventSerial != null && lastEventSerial != null
                        && eventSerial - lastEventSerial < 15 * 60 * 1000
                        && !escalated) return;
                if (eventSerial != null) lastEventSerial = eventSerial;
                lastEventLevel = anomalyLevel;
                events.push({
                    triggered_at: current.minute_point, stock_code: stockCode,
                    rule_version: 'v2_recent_expiry_p2p1p0', anomaly_level: anomalyLevel,
                    adjacent_burst: adjacentBurst, strategy_code: 'A',
                    call_5m_delta_pp: (nowPct - oldPct) * 100,
                    max_call_pct: nowPct * 100, max_call_pct_5m_ago: oldPct * 100,
                    stock_pct_5m: stock5, is_new_high: true,
                });
            }, this);
            return events;
        }

        _decorateReplayAnomalyRows(payload, minute) {
            var minuteIndex = this._optionReplayMinuteIndex(minute);
            var eventMap = new Map((this._optionReplayAnomalies || [])
                .filter(function (row) {
                    var eventIndex = this._optionReplayMinuteIndex(
                        this._optionReplayEventMinute(row));
                    return minuteIndex >= 0 && eventIndex >= 0
                        && eventIndex <= minuteIndex && minuteIndex - eventIndex < 15;
                }, this)
                .sort(function (left, right) {
                    return this._optionReplayMinuteIndex(this._optionReplayEventMinute(left))
                        - this._optionReplayMinuteIndex(this._optionReplayEventMinute(right));
                }.bind(this))
                .map(function (row) { return [row.stock_code, row]; }));
            if (!eventMap.size) return payload;
            var rows = (payload && (payload.hot_rows || payload.rows) || []).map(function (row) {
                var event = eventMap.get(row.stock_code);
                if (!event) return row;
                var next = Object.assign({}, row);
                var anomalyLevel = event.anomaly_level || this._optionReplayAnomalyLevel(event);
                var alertLevel = anomalyLevel === 'P0' ? 3 : anomalyLevel === 'P1' ? 2 : 1;
                next.anomaly_level = anomalyLevel;
                next.alert_level = alertLevel;
                next.alert_reasons = [this._optionReplayEventDetail(event)];
                next.alert_reason_text = next.alert_reasons[0];
                next.alert_debug = Object.assign({}, next.alert_debug, {
                    level: alertLevel, anomaly_level: anomalyLevel,
                    scope: 'historical_anomaly_event', strategy_code: 'A',
                    replay_ts: minute, event: event,
                });
                next._replay_anomaly = this._optionReplayMinuteIndex(
                    this._optionReplayEventMinute(event)) === minuteIndex;
                return next;
            }, this);
            return Object.assign({}, payload, {rows: rows, hot_rows: rows});
        }

        _optionReplayArchiveDate() {
            // 回放轴和回放帧都属于某个“真实交易日”：历史日期就是所选日期，
            // 实时日则取当前实时批次自己的交易日。实时日的业务标签虽然是
            // “实时”，但归档仍按真实交易日组织。这里如果混用“实时”当键，
            // 切标后把新标的分钟并入全局轴时会被判成跨日而整条清空，
            // 下一次切标就退回重建链路，既跳回最新分钟又慢。
            var tradeDate = this._tradeDate();
            if (tradeDate !== '实时') return tradeDate;
            var liveDate = String(this.hotMeta && this.hotMeta.trade_date || '').slice(0, 10);
            return /^\d{4}-\d{2}-\d{2}$/.test(liveDate) ? liveDate : null;
        }

        _optionReplaySessionMinutes() {
            // 当日分钟轴不必等整条期权链：常规盘每个分钟都有报价批次，轴可以
            // 直接由“开盘 → 当日最后一条数据的分钟”推出来。收盘归档轴要
            // 2～4 秒、期权链要 3～5 秒才给出分钟集合；历史日与实时日共用这条
            // 路径后，历史日也按该日自己的数据边界收尾（半日市自然停在半天收盘）。
            var tradeDate = this._optionReplayArchiveDate();
            var latest = this._optionReplayMinuteKey(this.hotMeta && this.hotMeta.source_ts);
            return this._optionReplayTimeline().rthMinutes(tradeDate, latest);
        }

        _optionReplayLocalRthMinutes() {
            return this._optionReplaySessionMinutes();
        }

        _optionReplayMinutes() {
            // 全局轴优先：该交易日的常规盘网格（∪ 已见个股归档分钟）。
            if (this._optionReplayGlobalTradeDate === this._optionReplayArchiveDate()
                    && Array.isArray(this._optionReplayGlobalMinutes)
                    && this._optionReplayGlobalMinutes.length) {
                return this._optionReplayGlobalMinutes;
            }
            var axis = this._optionReplayAxis || {};
            return Array.isArray(axis.available_minutes) ? axis.available_minutes : [];
        }

        _mergeOptionReplayGlobalMinutes(tradeDate, minutes) {
            // 全局轴按时间戳并集，不绑定某一只股票的缺口：个股归档分钟只在
            // 确实落在网格之外时才把轴撑开（例如收盘归档多出的那一分钟）。
            var incoming = Array.isArray(minutes) ? minutes.filter(Boolean) : [];
            if (!tradeDate) return [];
            if (this._optionReplayGlobalTradeDate !== tradeDate) {
                this._optionReplayGlobalTradeDate = tradeDate;
                this._optionReplayGlobalMinutes = [];
            }
            if (!incoming.length) return this._optionReplayGlobalMinutes;
            var merged = new Set(this._optionReplayGlobalMinutes);
            incoming.forEach(function (minute) { merged.add(minute); });
            this._optionReplayGlobalMinutes = Array.from(merged).sort();
            return this._optionReplayGlobalMinutes;
        }

        _updateOptionReplayInfo(extra) {
            var parts = this._optionReplayParts();
            if (!parts || !parts.info) return;
            this._optionReplayInfoExtra = extra;
            var axis = this._optionReplayAxis || {};
            var stockMinutes = Array.isArray(axis.available_minutes)
                ? axis.available_minutes : [];
            var globalMinutes = this._optionReplayMinutes();
            var ratio = Number(axis.coverage_ratio);
            var details = this.detailCode ? [
                '分钟覆盖：' + (Number.isFinite(ratio)
                    ? Math.round(ratio * 100) + '%' : '—')
                    + '（当前标的 ' + stockMinutes.length + '/'
                    + Number(axis.expected_minutes || 390) + '；当日分钟轴 '
                    + globalMinutes.length + ' 个时点）',
                '归档合约：' + Number(axis.contract_count || 0) + ' 张',
                '左侧核心期权成交额：日级聚焦合约汇总，不随分钟变化。',
            ] : [
                '当日分钟轴：常规盘开盘 → 当日最后一条数据的分钟，共 '
                    + globalMinutes.length + ' 个时点（半日市按当日收盘收尾）。',
                '未选个股：拖动时间轴只回放左侧主表。',
                '选了个股：时间轴同时驱动 T 形看板。',
            ];
            if (extra) details.push(String(extra));
            if (parts.coverage && parts.coverage.textContent) details.push('覆盖：' + parts.coverage.textContent);
            if (this._optionReplayStatusFull) details.push('状态：' + this._optionReplayStatusFull);
            parts.info.setAttribute('data-qp-help-text', details.join('\n'));
        }

        _optionReplayDebugLabel(hotPayload, elapsedMs) {
            var debug = hotPayload && hotPayload._meta
                ? hotPayload._meta.debug_timings_ms : null;
            var databaseMs = debug && Number.isFinite(Number(debug.total_ms))
                ? Number(debug.total_ms) : elapsedMs;
            return Number.isFinite(databaseMs)
                ? ' · 调试：总 ' + Math.round(databaseMs) + 'ms' : '';
        }

        _updateOptionReplayNavigation(index) {
            var parts = this._optionReplayParts();
            var minutes = this._optionReplayMinutes();
            if (!parts || !parts.slider || !minutes.length) {
                if (parts && parts.prev) parts.prev.disabled = true;
                if (parts && parts.next) parts.next.disabled = true;
                return;
            }
            var lastIndex = minutes.length - 1;
            var minuteIndex = Math.max(0, Math.min(
                lastIndex, Number.isFinite(Number(index)) ? Number(index) : 0));
            if (parts.prev) parts.prev.disabled = minuteIndex <= 0 || parts.slider.disabled;
            if (parts.next) parts.next.disabled = minuteIndex >= lastIndex || parts.slider.disabled;
        }

        _setOptionReplayLoading(loading) {
            var parts = this._optionReplayParts();
            if (!parts) return;
            parts.loading.hidden = !loading;
            parts.root.setAttribute('aria-busy', loading ? 'true' : 'false');
            this._updateOptionReplayNavigation(
                this._optionReplayRequestedIndex == null
                    ? parts.slider.value : this._optionReplayRequestedIndex);
        }

        _optionReplayMinuteLabel(minute) {
            return this._optionReplayTimeline().minuteLabel(minute);
        }

        _previewOptionReplay(index) {
            var parts = this._optionReplayParts();
            var minutes = this._optionReplayMinutes();
            if (!parts || !minutes.length || parts.slider.disabled) return;
            var lastIndex = minutes.length - 1;
            var minuteIndex = Math.max(0, Math.min(
                lastIndex, Number(index) || 0));
            this._optionReplayRequestedIndex = minuteIndex;
            // 预览只移动“待提交位置”，不改回放请求上下文：游标与已渲染帧都停在
            // 上一次提交的分钟，直到 change 提交时才建立新的回放请求上下文。
            parts.slider.value = String(minuteIndex);
            if (parts.time) parts.time.textContent = this._optionReplayMinuteLabel(
                minutes[minuteIndex]);
            this._updateOptionReplayNavigation(minuteIndex);
            this._updateOptionReplayInfo(
                '预览时间：' + minutes[minuteIndex]
                + '；当前显示：' + (this._optionReplayRenderedMinute || '—')
                + '；松开滑块后读取预览分钟的数据。');
        }

        _commitOptionReplay(index, options) {
            options = options || {};
            var parts = this._optionReplayParts();
            var minutes = this._optionReplayMinutes();
            if (!parts || !minutes.length || parts.slider.disabled) return;
            this._previewOptionReplay(index);
            var minuteIndex = this._optionReplayRequestedIndex;
            var minute = minutes[minuteIndex];
            var late = this._optionReplayLateCommit;
            if (late && late.minute === minute
                    && late.generation === this._optionReplayRequestId
                    && late.stockCode === this.detailCode
                    && late.tradeDate === this._tradeDate()) {
                // 这次 change 正是范围外松手兜底提交之后，浏览器补发的同一目标：
                // 消费标记并跳过——缓存命中时也不能重复走 seek 与主表读取。
                this._optionReplayLateCommit = null;
                return;
            }
            if (this._optionReplayPendingMinute === minute) {
                // 同一目标已在读取中（例如范围外松手的兜底提交之后，浏览器又补发了
                // 迟到的 change）：不重复发同一请求。失败时 pending 会被清空，
                // 所以用户明确重试、后续键盘或新拖动都不受影响。
                return;
            }
            // 提交即建立回放请求上下文（游标在此刻生效，用于挡住日终刷新），
            // 但显示状态仍标注上一帧，直到新帧真正渲染成功。
            this._optionReplayPendingMinute = minute;
            // 只有"范围外松手"的兜底提交才留下一次性迟到 change 标记：它允许被消费一次，
            // 且任何新的 input、按钮、拖动或上下文变化都会清掉它，失败时同样清掉，
            // 不会把后续同一分钟的明确提交永久吞掉。
            this._optionReplayLateCommit = options.fromPointerFallback ? {
                minute: minute,
                generation: this._optionReplayRequestId,
                stockCode: this.detailCode,
                tradeDate: this._tradeDate(),
            } : null;
            var shown = this._optionReplayRenderedMinute;
            this._renderOptionReplayStatus('分钟帧读取中 · 目标 ' + minute
                + (shown && shown !== minute ? ' · 当前显示 ' + shown : ''));
            this._setOptionReplayLoading(true);
            if (this._optionReplayLiveMode && this.detailCode
                    && this._optionReplayLiveBaseDetail) {
                this._seekLiveOptionReplay(minuteIndex);
            } else if (this.detailCode) {
                this._seekOptionReplay(minuteIndex);
            } else {
                // 未选个股：时间轴只驱动左侧主表（T 形没有标的可更新）。
                this._seekGlobalOptionReplay(minuteIndex);
            }
        }

        async _seekGlobalOptionReplay(index) {
            // 未选个股时的回放拖动：只读主表 as-of 帧。历史日切完日期就会用
            // 默认收盘分钟走一次这里，所以首屏状态也由它维护。
            var parts = this._optionReplayParts();
            var minutes = this._optionReplayMinutes();
            if (!parts || !minutes.length) return;
            var lastIndex = minutes.length - 1;
            var minuteIndex = Math.max(0, Math.min(lastIndex, Number(index) || 0));
            var minute = minutes[minuteIndex];
            var tradeDate = this._tradeDate();
            var axisDate = this._optionReplayArchiveDate();
            if (!axisDate) return;
            var requestId = this._optionReplayRequestId;
            var frameRequestId = ++this._optionReplayFrameRequestId;
            this._optionReplayPendingMinute = minute;
            this._optionReplayRequestedIndex = minuteIndex;
            this._optionReplayCursorMinute = minute;
            this._optionReplayCursorTradeDate = tradeDate;
            // 未选个股也要登记回放上下文日期：主表 as-of 帧的日期闸门按
            // "当前回放上下文 + 该帧的真实业务日"放行，实时日尤其需要。
            this._optionReplayTradeDate = tradeDate;
            parts.slider.value = String(minuteIndex);
            if (parts.time) parts.time.textContent = this._optionReplayMinuteLabel(minute);
            this._updateOptionReplayNavigation(minuteIndex);
            if (tradeDate === '实时') {
                // 实时日拖走游标后主表就暂停在回放分钟：重新进入实时回放模式
                // （挡住批次刷新），并给出回到实时的出口。
                this._optionReplayLiveMode = true;
                if (parts.liveButton) {
                    parts.liveButton.hidden = false;
                    parts.liveButton.disabled = false;
                }
            }
            var requestStartedAt = (typeof performance !== 'undefined'
                && performance.now ? performance.now() : Date.now());
            try {
                var payload = await QP.fetchJson(
                    '/api/us_market/realtime/hot_options_replay/frame?'
                    + new URLSearchParams({
                        trade_date: axisDate, minute: minute,
                        sort_by: 'tracked_option_turnover', order: 'desc', scope: 'focus',
                        limit: '100', turnover_top_n: '100',
                    }).toString(), {metrics: true},
                );
                if (requestId !== this._optionReplayRequestId
                        || frameRequestId !== this._optionReplayFrameRequestId
                        || tradeDate !== this._tradeDate()) return;
                if (!payload || payload === QP.NOT_MODIFIED) {
                    this._optionReplayPendingMinute = null;
                    this._renderOptionReplayStatus('分钟回溯 · 显示 ' + minute
                        + ' · 主表未返回该分钟数据');
                    return;
                }
                this._applyGlobalReplayFrame(payload, {
                    minute: minute, minuteIndex: minuteIndex, minutes: minutes,
                    requestStartedAt: requestStartedAt,
                });
            } catch (error) {
                if (requestId === this._optionReplayRequestId
                        && frameRequestId === this._optionReplayFrameRequestId) {
                    this._optionReplayPendingMinute = null;
                    console.error('主表分钟帧读取失败:', minute, error);
                    this._renderOptionReplayStatus('主表分钟帧读取失败 · 当前显示 '
                        + (this._optionReplayRenderedMinute || '上一帧'));
                }
            } finally {
                if (requestId === this._optionReplayRequestId
                        && frameRequestId === this._optionReplayFrameRequestId) {
                    this._setOptionReplayLoading(false);
                }
            }
        }

        _applyGlobalReplayFrame(payload, context) {
            // 未选个股的回放帧只更新主表与状态文案：T 形没有标的可更新，
            // 异动行仍按当前这一态（有游标分钟时是"已触发"）标注。
            var minute = context.minute;
            var rows = payload.hot_rows || payload.rows || [];
            var elapsed = (typeof performance !== 'undefined' && performance.now
                ? performance.now() : Date.now()) - context.requestStartedAt;
            var debugLabel = this._optionReplayDebugLabel(payload, elapsed);
            var minuteStockCount = Number(payload._meta
                && payload._meta.minute_stock_count || rows.length || 0);
            this._optionReplayRenderedMinute = minute;
            this._optionReplayPendingMinute = null;
            var decorated = this._decorateReplayAnomalyRows(payload, minute);
            this.renderHotOptions(Object.assign({}, decorated, {
                rows: decorated.hot_rows || decorated.rows,
            }));
            var coverageLabel = minuteStockCount > 0
                ? ' · 该分钟归档 ' + minuteStockCount + ' 股' : '';
            this._renderOptionReplayStatus('分钟回溯 · 显示 ' + minute
                + ' · ' + (context.minuteIndex + 1) + '/' + context.minutes.length
                + coverageLabel + debugLabel);
            this._updateOptionReplayInfo('当前显示：' + minute + coverageLabel
                + debugLabel);
        }

        /**
         * 记录一次从本滑块开始的指针拖动。监听只在拖动期间挂到 document（capture），
         * 松手立即摘除：正常路径的 change 与 pointerup 同轮到达，change 先提交并标记
         * committed，兜底任务随后看到标记就不再补发；元素范围外松手不会产生 change，
         * 兜底任务用滑块当前值补一次提交。
         */
        _beginOptionReplayPointerDrag(event, slider) {
            var self = this;
            this._cancelOptionReplayPointerDrag();
            var drag = {
                pointerId: event.pointerId == null ? null : Number(event.pointerId),
                generation: this._optionReplayRequestId,
                stockCode: this.detailCode,
                tradeDate: this._tradeDate(),
                slider: slider,
                committed: false,
                settled: false,
                ended: false,
                cancelled: false,
                timer: null,
            };
            this._optionReplayPointerDrag = drag;
            drag.onUp = function (upEvent) {
                if (self._optionReplayPointerDrag !== drag || drag.ended) return;
                if (drag.pointerId != null && upEvent && upEvent.pointerId != null
                        && Number(upEvent.pointerId) !== drag.pointerId) return;
                drag.ended = true;
                self._detachOptionReplayDragListeners(drag);
                // 释放瞬间就把目标值固定下来：后面的兜底任务不得读取之后的新拖动预览值。
                drag.releaseIndex = Number(slider.value);
                drag.timer = setTimeout(function () {
                    drag.timer = null;
                    self._settleOptionReplayPointerDrag(drag);
                }, 0);
            };
            drag.onCancel = function (cancelEvent) {
                if (self._optionReplayPointerDrag !== drag) return;
                if (drag.pointerId != null && cancelEvent && cancelEvent.pointerId != null
                        && Number(cancelEvent.pointerId) !== drag.pointerId) return;
                self._cancelOptionReplayPointerDrag();
            };
            document.addEventListener('pointerup', drag.onUp, true);
            document.addEventListener('mouseup', drag.onUp, true);
            document.addEventListener('pointercancel', drag.onCancel, true);
        }

        _detachOptionReplayDragListeners(drag) {
            if (!drag || drag.detached) return;
            drag.detached = true;
            document.removeEventListener('pointerup', drag.onUp, true);
            document.removeEventListener('mouseup', drag.onUp, true);
            document.removeEventListener('pointercancel', drag.onCancel, true);
        }

        /**
         * 切日、切股、关闭、销毁，以及开始新一次拖动时取消待提交的拖动：
         * 既覆盖"尚未松手"，也覆盖"已松手、兜底任务还没执行"的阶段——
         * 未执行的定时器会被清掉，旧回调随后因 identity 校验失败而放弃。
         */
        _cancelOptionReplayPointerDrag() {
            var drag = this._optionReplayPointerDrag;
            this._optionReplayPointerDrag = null;
            this._optionReplayLateCommit = null;
            if (!drag) return;
            drag.cancelled = true;
            drag.ended = true;
            drag.settled = true;
            if (drag.timer) {
                clearTimeout(drag.timer);
                drag.timer = null;
            }
            this._detachOptionReplayDragListeners(drag);
        }

        _settleOptionReplayPointerDrag(drag) {
            // 严格校验：只有"本次拖动仍是当前拖动、且未被取消/结算"才允许提交。
            // 第二次 pointerdown 会先取消旧拖动，因此它的兜底任务读不到新滑块值。
            if (this._optionReplayPointerDrag !== drag) return;
            if (drag.cancelled || drag.settled || drag.ended === false) return;
            this._optionReplayPointerDrag = null;
            drag.settled = true;
            if (drag.committed) return;
            if (drag.generation !== this._optionReplayRequestId) return;
            if (drag.stockCode !== this.detailCode
                    || drag.tradeDate !== this._tradeDate()) return;
            var parts = this._optionReplayParts();
            if (!parts || !parts.slider || parts.slider.disabled) return;
            var index = Number(drag.releaseIndex);
            if (!Number.isFinite(index)) return;
            this._commitOptionReplay(index, {fromPointerFallback: true});
        }

        _stepOptionReplay(delta) {
            var parts = this._optionReplayParts();
            var minutes = this._optionReplayMinutes();
            if (!parts || !minutes.length || parts.slider.disabled) return;
            this._optionReplayLateCommit = null;
            var current = this._optionReplayRequestedIndex == null
                ? Number(parts.slider.value) || 0 : this._optionReplayRequestedIndex;
            this._commitOptionReplay(current + Number(delta || 0));
        }

        _buildLiveOptionReplayFrame(minuteIndex) {
            var axis = this._optionReplayAxis || {};
            var minutes = this._optionReplayMinutes();
            var base = this._optionReplayLiveBaseDetail;
            if (!base || !minutes.length) return null;
            // 切换标的后，实时链和 T 形底座必须属于同一只股票。
            // 旧底座不能与新链按合约代码“碰巧”拼接，否则会显示上一只股票，
            // 或因代码完全不相交而得到空 T 形看板。
            var baseStockCode = base.stock_code || this._optionReplayLiveBaseStockCode;
            if (baseStockCode
                    && canonicalUsStockCode(baseStockCode) !== this.detailCode) return null;
            var minute = minutes[Math.max(0, Math.min(minutes.length - 1,
                Number(minuteIndex) || 0))];
            var contracts = new Map((this._optionReplayLiveChain
                && this._optionReplayLiveChain.contracts || []).map(function (contract) {
                return [String(contract.contract_code), contract];
            }));
            var rows = (base.rows || []).map(function (row) {
                var contract = contracts.get(String(row.contract_code));
                if (!contract || !Array.isArray(contract.minutes)) return null;
                var bars = contract.minutes.filter(function (bar) {
                    return this._optionReplayMinuteKey(bar.minute_point)
                        <= this._optionReplayMinuteKey(minute);
                }, this);
                var current = bars.length ? bars[bars.length - 1] : null;
                if (!current || current.close == null) return null;
                var previous5 = bars.length > 5 ? bars[bars.length - 6] : bars[0];
                var previous15 = bars.length > 15 ? bars[bars.length - 16] : bars[0];
                // 窗口成交额：链里实时快照行的 turnover 是当日累计额，相减即窗口增量；
                // 模拟分钟行是单根金额、口径不同，窗口内混入时留空不硬算。
                var windowAmount = function (count) {
                    var recent = bars.slice(-(count + 1));
                    if (recent.some(function (bar) {
                        return bar.data_source !== 'realtime_snapshot' || bar.turnover == null;
                    })) return null;
                    var base = bars.length > count ? recent[0].turnover : 0;
                    return Math.max(0, current.turnover - base);
                };
                var next = Object.assign({}, row, {
                    last_price: current.close,
                    pct_change: current.pct_change,
                    turnover: current.turnover,
                    volume: current.volume,
                    price_pct_5m: previous5 && previous5.close
                        ? current.close / previous5.close - 1 : null,
                    price_pct_15m: previous15 && previous15.close
                        ? current.close / previous15.close - 1 : null,
                    amount_delta_5m: windowAmount(5),
                    amount_delta_15m: windowAmount(15),
                    source_ts: current.minute_point,
                    live: false,
                    greeks_source: 'unavailable_asof',
                    implied_volatility: null,
                    delta: null,
                    gamma: null,
                    vega: null,
                    theta: null,
                    rho: null,
                });
                return next;
            }, this).filter(Boolean);
            var stock = this._optionReplayLiveStock || {};
            var stockMinutes = Array.isArray(stock.minutes) ? stock.minutes : [];
            var stockBar = stockMinutes.filter(function (bar) {
                return this._optionReplayMinuteKey(bar.minute_point)
                    <= this._optionReplayMinuteKey(minute);
            }, this).at(-1);
            return {
                available: rows.length > 0,
                stock_code: base.stock_code || this.detailCode,
                trade_date: axis.trade_date || this.hotMeta.trade_date,
                replay_ts: minute,
                rows: rows,
                count: rows.length,
                underlying_price: stockBar && stockBar.price != null
                    ? stockBar.price : base.underlying_price,
                underlying_pct_change: stockBar && stockBar.pct_change != null
                    ? stockBar.pct_change : base.underlying_pct_change,
                underlying_previous_close: stock.pre_close || base.underlying_previous_close,
                _meta: {
                    available: rows.length > 0, replay: true, historical: false,
                    live_replay: true, state: 'live_minute_replay',
                    trade_date: axis.trade_date || this.hotMeta.trade_date,
                    replay_ts: minute, greeks_available: false,
                },
            };
        }

        async _seekLiveOptionReplay(index) {
            var parts = this._optionReplayParts();
            var minutes = this._optionReplayMinutes();
            if (!parts || !minutes.length) return;
            var minuteIndex = Math.max(0, Math.min(
                minutes.length - 1, Number(index) || 0));
            var requestId = this._optionReplayRequestId;
            var frameRequestId = ++this._optionReplayFrameRequestId;
            var minute = minutes[minuteIndex];
            var replayTradeDate = String(this.hotMeta && this.hotMeta.trade_date || '').slice(0, 10);
            this._optionReplayRequestedIndex = minuteIndex;
            this._optionReplayCursorMinute = minutes[minuteIndex];
            this._optionReplayCursorTradeDate = '实时';
            parts.slider.value = String(minuteIndex);
            if (parts.time) parts.time.textContent = this._optionReplayMinuteLabel(minutes[minuteIndex]);
            if (parts.liveButton) {
                parts.liveButton.hidden = false;
                parts.liveButton.disabled = false;
            }
            this._updateOptionReplayNavigation(minuteIndex);
            this._setOptionReplayLoading(true);
            var requestStartedAt = typeof performance !== 'undefined' && performance.now
                ? performance.now() : Date.now();
            var frame = this._buildLiveOptionReplayFrame(minuteIndex);
            if (frame && Array.isArray(frame.rows) && frame.rows.length) {
                parts.status.textContent = '分钟回溯 · ' + minutes[minuteIndex]
                    + ' · 实时数据已暂停 · 主表读取中';
                this.renderDetail(frame, false);
            } else {
                frame = null;
                parts.status.textContent = '该分钟暂无该标的的本地归档';
            }
            // 实时链尚未覆盖当前焦点（例如切换到另一只股票后仍沿用原游标）
            // 时，按同一交易日 + 分钟读取本地 as-of T 形帧。这里仍然只读
            // 本地回放接口，不回退到富途或当前 latest；有本地链时则保留
            // 原有即时构建路径，避免实时归档尚未落库时出现闪空。
            if (!frame && /^\d{4}-\d{2}-\d{2}$/.test(replayTradeDate)) {
                QP.fetchJson('/api/us_market/realtime/option_replay/frame?'
                    + new URLSearchParams({stock_code: this.detailCode,
                        trade_date: replayTradeDate, minute: minute}).toString(),
                    {metrics: true}).then((payload) => {
                    if (requestId !== this._optionReplayRequestId
                            || frameRequestId !== this._optionReplayFrameRequestId
                            || this._optionReplayCursorTradeDate !== '实时'
                            || this._optionReplayCursorMinute !== minute
                            || this.detailCode == null) return;
                    if (!payload || !Array.isArray(payload.rows) || !payload.rows.length) return;
                    var state = Object.assign({}, payload._meta || {}, {
                        historical: false, replay: true, live_replay: true,
                        state: 'live_minute_replay', trade_date: replayTradeDate,
                        replay_ts: minute,
                    });
                    this.renderDetail(Object.assign({}, payload, {_meta: state}), false);
                    parts.status.textContent = '分钟回溯 · ' + minute
                        + ' · 实时数据已暂停';
                    this._updateOptionReplayInfo('当前分钟：' + minute);
                }).catch(() => {
                    // 热门主表请求仍会给出可见错误状态；焦点 T 形保持当前内容。
                    if (requestId === this._optionReplayRequestId
                            && frameRequestId === this._optionReplayFrameRequestId
                            && !frame) {
                        parts.status.textContent = '该分钟暂无该标的的本地归档';
                    }
                });
            }
            if (!/^\d{4}-\d{2}-\d{2}$/.test(replayTradeDate)) {
                this._setOptionReplayLoading(false);
                return;
            }
            // 实时日 T 形数据来自单股分钟链，主表则必须读取同一交易日、
            // 同一分钟的全市场 as-of 投影，不能从当前实时表或单股链推导。
            var hotFramePromise = QP.fetchJson(
                '/api/us_market/realtime/hot_options_replay/frame?'
                + new URLSearchParams({trade_date: replayTradeDate, minute: minute,
                    sort_by: 'tracked_option_turnover', order: 'desc', scope: 'focus', limit: '100'}).toString(),
                {metrics: true}).then(function (payload) {
                    return {ok: true, payload: payload};
                }, function (error) {
                    return {ok: false, error: error};
                });
            hotFramePromise.then((hotResult) => {
                if (requestId !== this._optionReplayRequestId
                        || frameRequestId !== this._optionReplayFrameRequestId
                        || this._optionReplayCursorTradeDate !== '实时'
                        || this._optionReplayCursorMinute !== minute
                        || this.detailCode == null) return;
                var hotFrame = hotResult && hotResult.ok ? hotResult.payload : null;
                var requestElapsed = (typeof performance !== 'undefined' && performance.now
                    ? performance.now() : Date.now()) - requestStartedAt;
                if (!hotResult || !hotResult.ok) {
                    parts.status.textContent = '分钟回溯 · ' + minute
                        + ' · 主表读取失败（焦点数据已更新）';
                    this._updateOptionReplayInfo('当前分钟：' + minute
                        + ' · 主表回放帧读取失败。');
                    this._setOptionReplayLoading(false);
                    return;
                }
                if (hotFrame && Array.isArray(hotFrame.hot_rows)) {
                    var decoratedHotFrame = this._decorateReplayAnomalyRows(hotFrame, minute);
                    this.renderHotOptions(Object.assign({}, decoratedHotFrame, {
                        rows: decoratedHotFrame.hot_rows || decoratedHotFrame.rows,
                    }));
                }
                var coverage = hotFrame && hotFrame._meta
                    ? ' · 主表实际归档 ' + Number(hotFrame._meta.minute_stock_count || 0) + ' 股'
                    : '';
                var debugLabel = this._optionReplayDebugLabel(hotFrame, requestElapsed);
                parts.status.textContent = '分钟回溯 · ' + minute
                    + ' · 实时数据已暂停' + coverage + debugLabel;
                this._updateOptionReplayInfo('当前分钟：' + minute + coverage + debugLabel);
                this._setOptionReplayLoading(false);
            });
        }

        _returnToRealtimeOptionReplay() {
            if (!this._optionReplayLiveMode) return;
            this._optionReplayRequestId += 1;
            this._optionReplayFrameRequestId += 1;
            this._optionReplayCursorMinute = null;
            this._optionReplayCursorTradeDate = null;
            if (this._trend) this._trend.setReplayCursor(null);
            var minutes = this._optionReplayMinutes();
            // 切回实时后重新建立当前股票的实时链；不能复用分钟回放期间
            // 可能为空、或属于上一只股票的底座。
            this._optionReplayLiveMode = false;
            this._optionReplayLiveChain = null;
            this._optionReplayLiveStock = null;
            this._optionReplayLiveBaseDetail = null;
            this._optionReplayLiveBaseStockCode = null;
            this._optionReplayStockCode = null;
            this._optionReplayTradeDate = null;
            this._optionReplayAxis = null;
            var index = Math.max(0, minutes.length - 1);
            this._optionReplayRequestedIndex = index;
            var parts = this._optionReplayParts();
            if (parts && parts.slider) parts.slider.value = String(index);
            if (parts && parts.time) parts.time.textContent = this._optionReplayMinuteLabel(minutes[index]);
            if (parts && parts.liveButton) {
                parts.liveButton.disabled = true;
                // 选了个股时实时链到达后会重新放出按钮；没选个股就不会再有
                // 那次回调，直接收起，避免留一个永远禁用的按钮。
                parts.liveButton.hidden = !this.detailCode;
            }
            if (parts && parts.status) {
                parts.status.textContent = '实时跟随 · ' + (minutes[index] || '等待最新分钟');
            }
            // 未选个股（时间轴全局化后很常见）：没有 T 形要恢复，只把主表放回
            // 实时跟随即可；轴与滑块停在最新批次分钟。
            if (this.detailCode && this._optionReplayLiveBaseDetail) {
                this.renderDetail(this._optionReplayLiveBaseDetail, false);
            }
            if (this.detailCode) this.refreshDetail();
            this.refreshHotOptions();
        }

        async _loadLiveOptionReplay(stockCode) {
            var parts = this._optionReplayParts();
            if (!parts || !stockCode) return;
            var tradeDate = String(this.hotMeta && this.hotMeta.trade_date || '').slice(0, 10);
            // 判定只看“实时日是否已经停在某个分钟”，不看全局轴当前有多长：
            // 新标的在该分钟没有归档时轴可能暂时为空，那种情况下更要保住游标，
            // 而不是退回重建链路把用户甩回最新分钟。
            var switchingLiveReplay = this._optionReplayLiveMode
                && this._optionReplayCursorTradeDate === '实时'
                && Boolean(this._optionReplayCursorMinute)
                && this._optionReplayStockCode !== stockCode;
            if (switchingLiveReplay) {
                // 实时日也要像历史日一样把游标视为全局状态：切换标的只换
                // T 形数据源，不重建轴、不跳到最新分钟。
                this._optionReplayStockCode = stockCode;
                this._optionReplayTradeDate = '实时';
                // 旧股票的实时链不能再作为新股票回到实时态的底座；新股票
                // 的 T 形由同一游标的本地 as-of 帧提供，回到实时时再正常刷新。
                this._optionReplayLiveChain = null;
                this._optionReplayLiveStock = null;
                this._optionReplayLiveBaseDetail = null;
                this._optionReplayLiveBaseStockCode = stockCode;
                this._syncStockReplayAnomalies(stockCode);
                parts.root.hidden = false;
                parts.status.hidden = false;
                parts.coverage.hidden = false;
                parts.progress.hidden = true;
                parts.slider.disabled = false;
                parts.slider.min = '0';
                var switchMinutes = this._optionReplayMinutes();
                if (switchMinutes.length) {
                    parts.slider.max = String(switchMinutes.length - 1);
                }
                var preservedIndex = switchMinutes.indexOf(this._optionReplayCursorMinute);
                if (preservedIndex < 0) {
                    preservedIndex = Math.max(0, Number(parts.slider.value) || 0);
                }
                this._optionReplayRequestedIndex = preservedIndex;
                parts.slider.value = String(preservedIndex);
                if (parts.time) parts.time.textContent = this._optionReplayMinuteLabel(
                    this._optionReplayCursorMinute);
                this._updateOptionReplayNavigation(preservedIndex);
                this._setOptionReplayLoading(true);
                // 与历史日切换标的完全对齐：只读同一分钟的单股 as-of 帧，
                // 不重复拉全市场主表帧，也不重建整条期权链。
                await this._seekOptionReplay(preservedIndex, null, {updateHot: false});
                // 轴只用于把新标的额外可用分钟并入全局轴，不能改写当前游标。
                var archiveDate = this._optionReplayArchiveDate() || tradeDate;
                if (/^\d{4}-\d{2}-\d{2}$/.test(archiveDate)) {
                    QP.fetchJson('/api/us_market/realtime/option_replay/axis?'
                        + new URLSearchParams({stock_code: stockCode,
                            trade_date: archiveDate}).toString())
                        .then((axis) => {
                            if (stockCode !== this.detailCode
                                    || this._optionReplayCursorTradeDate !== '实时'
                                    || !axis) return;
                            this._mergeOptionReplayGlobalMinutes(
                                archiveDate, axis.available_minutes || []);
                            var minutes = this._optionReplayMinutes();
                            var index = minutes.indexOf(this._optionReplayCursorMinute);
                            if (index < 0 || !parts.slider) return;
                            parts.slider.max = String(minutes.length - 1);
                            parts.slider.value = String(index);
                            this._optionReplayRequestedIndex = index;
                            this._updateOptionReplayNavigation(index);
                        }).catch(() => {});
                }
                return;
            }
            var sameReplay = this._optionReplayLiveMode
                && this._optionReplayStockCode === stockCode
                && this._optionReplayTradeDate === '实时'
                && this._optionReplayAxis
                && this._optionReplayAxis.available_minutes
                && this._optionReplayAxis.available_minutes.length;
            if (sameReplay) {
                // 实时批次推进时只更新时间轴尾部；没有暂停游标时，T 形仍由
                // 正常 detail 请求刷新，避免每个 tick 再拉一遍整条期权链。
                if (!this._hasActiveOptionReplayCursor()) {
                    var latestMinute = this._optionReplayMinuteKey(
                        this.hotMeta && this.hotMeta.source_ts);
                    var liveMinutes = this._optionReplayAxis.available_minutes;
                    var hasLatestMinute = latestMinute && liveMinutes.some(function (value) {
                        return this._optionReplayMinuteKey(value) === latestMinute;
                    }, this);
                    if (latestMinute && !hasLatestMinute) {
                        liveMinutes.push(latestMinute);
                        liveMinutes.sort();
                        this._optionReplayGlobalMinutes = liveMinutes;
                        this._optionReplayGlobalTradeDate = this._optionReplayArchiveDate();
                        var liveParts = this._optionReplayParts();
                        var liveIndex = liveMinutes.length - 1;
                        if (liveParts && liveParts.slider) {
                            liveParts.slider.max = String(liveIndex);
                            liveParts.slider.value = String(liveIndex);
                        }
                        if (liveParts && liveParts.time) {
                            liveParts.time.textContent = this._optionReplayMinuteLabel(latestMinute);
                        }
                        if (liveParts && liveParts.status) {
                            liveParts.status.textContent = '实时跟随 · ' + latestMinute;
                        }
                        this._updateOptionReplayNavigation(liveIndex);
                    }
                }
                return;
            }
            if (!/^\d{4}-\d{2}-\d{2}$/.test(tradeDate)) return;
            var requestId = ++this._optionReplayRequestId;
            this._optionReplayFrameRequestId += 1;
            this._optionReplayLiveMode = true;
            this._optionReplayStockCode = stockCode;
            this._optionReplayTradeDate = '实时';
            this._optionReplayAxis = null;
            parts.root.hidden = false;
            parts.status.hidden = false;
            parts.coverage.hidden = false;
            parts.progress.hidden = true;
            // 先用本地推算的 RTH 分钟轴把时间轴点亮：打开标的即可拖动，
            // 不必等期权链（3～5 秒）。等待期间拖动走本地 as-of 帧，链到达
            // 后再用真实分钟集合原位校正。
            var localMinutes = this._optionReplayLocalRthMinutes();
            parts.slider.min = '0';
            parts.slider.max = String(Math.max(0, localMinutes.length - 1));
            parts.slider.disabled = localMinutes.length === 0;
            if (localMinutes.length) {
                this._optionReplayAxis = {
                    available: true, available_minutes: localMinutes,
                    expected_minutes: 390,
                    coverage_ratio: localMinutes.length / 390,
                    contract_count: 0, trade_date: tradeDate,
                };
                this._optionReplayGlobalTradeDate = tradeDate;
                this._optionReplayGlobalMinutes = localMinutes;
                var localIndex = localMinutes.length - 1;
                this._optionReplayRequestedIndex = localIndex;
                parts.slider.value = String(localIndex);
                if (parts.time) {
                    parts.time.textContent = this._optionReplayMinuteLabel(
                        localMinutes[localIndex]);
                }
                parts.status.textContent = '实时跟随 · ' + localMinutes[localIndex];
            } else {
                parts.status.textContent = '正在读取实时分钟快照…';
            }
            parts.coverage.textContent = '实时分钟覆盖 —';
            this._updateOptionReplayNavigation(this._optionReplayRequestedIndex);
            if (parts.liveButton) { parts.liveButton.hidden = false; parts.liveButton.disabled = true; }
            try {
                var params = new URLSearchParams({stock_code: stockCode, trade_date: tradeDate});
                var responses = await Promise.all([
                    this._fetchOptionChainIntraday(stockCode, tradeDate),
                    QP.fetchJson('/api/us_market/realtime/stock_intraday?' + params.toString(),
                        {metrics: false}),
                ]);
                if (requestId !== this._optionReplayRequestId || stockCode !== this.detailCode) return;
                var chain = responses[0] || {};
                var stock = responses[1] || {};
                var minutes = Array.from(new Set((chain.contracts || []).flatMap(function (contract) {
                    return (contract.minutes || []).map(function (bar) { return bar.minute_point; });
                }))).filter(Boolean).sort();
                this._optionReplayLiveChain = chain;
                this._optionReplayLiveStock = stock;
                this._optionReplayLiveBaseDetail = this._detailPayload;
                this._optionReplayLiveBaseStockCode = stockCode;
                this._optionReplayAxis = {
                    available: minutes.length > 0, available_minutes: minutes,
                    expected_minutes: 390, coverage_ratio: minutes.length / 390,
                    contract_count: (chain.contracts || []).length,
                    trade_date: tradeDate,
                };
                // 全局轴按真实交易日归属，与历史日保持同一套键；
                // 这里若写“实时”，切标后并集新标的分钟时会把整条轴判成跨日清掉。
                this._optionReplayGlobalTradeDate = tradeDate;
                // 链只用于补充 coverage 与即时构建，分钟一律“并入”本地 RTH 轴：
                // 整链替换会把用户刚拖到的分钟挤出轴外，反而把游标甩回最新。
                this._mergeOptionReplayGlobalMinutes(tradeDate, minutes);
                var axisMinutes = this._optionReplayMinutes();
                parts.slider.min = '0';
                parts.slider.max = String(Math.max(0, axisMinutes.length - 1));
                parts.slider.disabled = axisMinutes.length === 0;
                // 用户在等待期间已经拖过时间轴时，校正轴不能把游标甩回最新分钟。
                var heldCursor = this._optionReplayCursorTradeDate === '实时'
                    && Boolean(this._optionReplayCursorMinute)
                    && axisMinutes.indexOf(this._optionReplayCursorMinute) >= 0;
                var index = heldCursor
                    ? axisMinutes.indexOf(this._optionReplayCursorMinute)
                    : Math.max(0, axisMinutes.length - 1);
                this._optionReplayRequestedIndex = index;
                if (parts.slider) parts.slider.value = String(index);
                if (parts.time) parts.time.textContent = this._optionReplayMinuteLabel(axisMinutes[index]);
                if (parts.status) parts.status.textContent = axisMinutes.length
                    ? (heldCursor ? '分钟回溯 · ' : '实时跟随 · ') + axisMinutes[index]
                    : '暂无实时分钟快照';
                if (parts.coverage) parts.coverage.textContent = '实时分钟覆盖 '
                    + Math.round((minutes.length / 390) * 100) + '% · '
                    + minutes.length + ' 个时点 · ' + (chain.contracts || []).length + ' 张';
                if (parts.liveButton) parts.liveButton.disabled = true;
                this._updateOptionReplayNavigation(index);
            } catch (_) {
                if (requestId === this._optionReplayRequestId) {
                    // 本地轴已经把时间轴点亮时，链失败只降级成“链不可用”：
                    // 回放仍由本地 as-of 帧提供，不能把整条控件藏掉。
                    parts.status.textContent = localMinutes.length
                        ? '实时跟随 · ' + localMinutes[localMinutes.length - 1]
                            + ' · 分钟链暂不可用（回放仍可用）'
                        : '实时分钟快照暂不可用';
                    if (!localMinutes.length) parts.root.hidden = true;
                }
            }
        }

        async _loadOptionReplay(stockCode, tradeDate) {
            var parts = this._optionReplayParts();
            if (!parts || !stockCode || !tradeDate) return;
            if (tradeDate === '实时') {
                await this._loadLiveOptionReplay(stockCode);
                return;
            }
            // 回放游标已经固定时，切换左侧标的只需要读取新的 T 形帧。
            // 主表仍然是同一 trade_date + minute 的快照，不应再次等待
            // 热门主表帧、日级上下文、异动轴和正股/期权辅助序列。
            // 这些请求原先被串在切股路径里，导致 T 形看板被最慢的主表
            // 查询拖到 2～3 秒才一起显示。
            if (this._optionReplayCursorTradeDate === tradeDate
                    && this._optionReplayCursorMinute
                    && Array.isArray(this._optionReplayGlobalMinutes)
                    && this._optionReplayGlobalMinutes.length
                    && this._optionReplayStockCode !== stockCode) {
                var fastRequestId = ++this._optionReplayRequestId;
                this._optionReplayFrameRequestId += 1;
                this._optionReplayStockCode = stockCode;
                this._optionReplayTradeDate = tradeDate;
                this._syncStockReplayAnomalies(stockCode);
                var previousAxis = this._optionReplayAxis || {};
                this._optionReplayAxis = Object.assign({}, previousAxis, {
                    available_minutes: this._optionReplayGlobalMinutes.slice(),
                });
                parts.root.hidden = false;
                parts.status.hidden = false;
                parts.coverage.hidden = false;
                parts.progress.hidden = true;
                parts.status.textContent = '分钟回放 · '
                    + this._optionReplayMinuteLabel(this._optionReplayCursorMinute)
                    + ' · 正在加载';
                parts.slider.disabled = false;
                parts.slider.min = '0';
                parts.slider.max = String(this._optionReplayGlobalMinutes.length - 1);
                var fastIndex = this._optionReplayGlobalMinutes.indexOf(
                    this._optionReplayCursorMinute);
                if (fastIndex < 0) fastIndex = 0;
                parts.slider.value = String(fastIndex);
                this._updateOptionReplayNavigation(fastIndex);
                this._setOptionReplayLoading(true);
                // 轴只用于补充覆盖率展示，放到后台更新，绝不阻塞当前 T 形帧。
                var axisPromise = QP.fetchJson('/api/us_market/realtime/option_replay/axis?'
                    + new URLSearchParams({stock_code: stockCode, trade_date: tradeDate}).toString())
                    .then((axis) => {
                        if (fastRequestId !== this._optionReplayRequestId
                                || stockCode !== this.detailCode
                                || tradeDate !== this._tradeDate()) return;
                        this._optionReplayAxis = axis || this._optionReplayAxis;
                        this._mergeOptionReplayGlobalMinutes(
                            tradeDate, axis && axis.available_minutes || []);
                        var mergedMinutes = this._optionReplayMinutes();
                        if (parts.slider && mergedMinutes.length) {
                            parts.slider.max = String(mergedMinutes.length - 1);
                            var mergedIndex = mergedMinutes.indexOf(
                                this._optionReplayCursorMinute);
                            if (mergedIndex >= 0) parts.slider.value = String(mergedIndex);
                            this._updateOptionReplayNavigation(
                                mergedIndex >= 0 ? mergedIndex : fastIndex);
                        }
                    }).catch(() => {});
                await this._seekOptionReplay(fastIndex, fastRequestId, {
                    updateHot: false,
                });
                // 轴请求与 T 形帧并行；帧已经先渲染，等待这里只是让切换
                // 调用完成时把新标的分钟轴也合并好，避免下一次拖动看到旧轴。
                await axisPromise;
                return;
            }
            // 真实分钟轴与必要上下文已经就绪、且仍是同一回放上下文时直接返回：
            // 重复进入不重发请求、不禁用控件、不重置游标。关闭重开、跨日、换股
            // 都会改写下面这些字段（换股另有 fast-path），因此不会误用旧状态。
            var sameReplay = this._optionReplayStockCode === stockCode
                && this._optionReplayTradeDate === tradeDate
                && stockCode === this.detailCode
                && tradeDate === this._tradeDate();
            if (sameReplay && this._optionReplayAxis
                    && Array.isArray(this._optionReplayAxis.available_minutes)
                    && this._optionReplayAxis.available_minutes.length) {
                return;
            }
            // 同一股票、同一日期的初始化仍在途时直接复用它：重复入口（回切股票、
            // 重复点击、日期控件回弹）不再各自推进世代，也不会把同一批重请求再打一遍。
            // 失败后 promise 会被清空，下一次调用可以重新初始化。
            var initKey = this._optionReplayInitKey(stockCode, tradeDate);
            var inflight = this._optionReplayInitInflight;
            if (inflight && inflight.key === initKey) return inflight.promise;
            var requestId = ++this._optionReplayRequestId;
            var frameRequestIdAtLoad = this._optionReplayFrameRequestId;
            this._optionReplayFrameRequestId += 1;
            this._optionReplayStockCode = stockCode;
            this._optionReplayTradeDate = tradeDate;
            this._optionReplayAxis = null;
            this._optionReplayAuxState = null;
            this._optionReplayStatusBase = null;
            this._optionReplayPendingMinute = null;
            this._optionReplayRenderedMinute = null;
            this._cancelOptionReplayPointerDrag();
            parts.root.hidden = false;
            parts.status.hidden = false;
            parts.coverage.hidden = false;
            parts.progress.hidden = false;
            this._renderOptionReplayStatus('正在读取本地分钟归档 · ' + tradeDate);
            parts.coverage.textContent = '本地分钟覆盖 —';
            if (this._optionReplayCursorTradeDate === tradeDate
                    && this._optionReplayCursorMinute && parts.time) {
                // 读取新标的的轴时，先保留旧标的正在看的全局时刻，避免视觉上闪回首分钟。
                parts.time.textContent = this._optionReplayMinuteLabel(
                    this._optionReplayCursorMinute);
            }
            this._updateOptionReplayInfo('正在读取当前日期的分钟归档。');
            parts.slider.disabled = true;
            if (parts.prev) parts.prev.disabled = true;
            if (parts.next) parts.next.disabled = true;
            this._setOptionReplayLoading(true);
            var self = this;
            var chain = {key: initKey, requestId: requestId, promise: null};
            this._optionReplayInitInflight = chain;
            chain.promise = this._runOptionReplayInit(stockCode, tradeDate, requestId,
                parts, frameRequestIdAtLoad).then(function (value) {
                if (self._optionReplayInitInflight === chain) {
                    self._optionReplayInitInflight = null;
                }
                return value;
            }, function () {
                // 初始化的具体失败状态已在内部写好；这里不再向 fire-and-forget
                // 的调用方抛异常，同时清空在途标记让失败后可以重试。
                if (self._optionReplayInitInflight === chain) {
                    self._optionReplayInitInflight = null;
                }
                return null;
            });
            return chain.promise;
        }

        _optionReplayInitKey(stockCode, tradeDate) {
            return String(stockCode) + '|' + String(tradeDate);
        }

        /**
         * 整链分钟请求的键：取数上下文 + 股票 + 交易日。
         *
         * 实时日与历史日是两个不同的上下文——实时日的分钟随批次增长，历史日的
         * 分钟已经定稿。同一只股票、同一个日期在两种上下文里读到的内容不同，
         * 不能互相复用（例如把某日先当历史日看过、再切回“实时”时，必须重新取
         * 一次当天的最新分钟轴）。
         */
        _optionChainRequestKey(stockCode, tradeDate, live) {
            return (live ? 'live|' : 'history|')
                + String(stockCode) + '|' + String(tradeDate);
        }

        /**
         * 取整链分钟数据：分钟回放轴与异动标记共用同一次请求（同一个 Promise）。
         *
         * 实时日的分钟会随批次推进，只在一个实时批次周期内复用；历史日的分钟
         * 已经定稿，按 key 缓存。失败不缓存，下一次调用照常重发；取消与降级由
         * 各调用方自己的世代判断处理，这里不改它们的语义。
         */
        _fetchOptionChainIntraday(stockCode, tradeDate) {
            var realtime = this._isRealtimeDate() || String(tradeDate) === '实时';
            var key = this._optionChainRequestKey(stockCode, tradeDate, realtime);
            var pending = this._optionChainRequests.get(key);
            if (pending) return pending;
            var ttl = realtime ? OPTION_CHAIN_LIVE_REUSE_MS
                : OPTION_CHAIN_HISTORY_REUSE_MS;
            var cached = this._optionChainPayloads.get(key);
            if (cached && Date.now() - cached.at <= ttl) {
                return Promise.resolve(cached.payload);
            }
            var self = this;
            var params = new URLSearchParams({
                stock_code: stockCode, trade_date: tradeDate,
            });
            var promise = QP.fetchJson(
                '/api/us_market/realtime/option_chain_intraday?' + params.toString(),
                {metrics: false}).then(function (payload) {
                self._optionChainRequests.delete(key);
                var usable = payload && payload.available !== false
                    && Array.isArray(payload.contracts) && payload.contracts.length;
                // 失败、不可用或空链不缓存：下一次调用照常重发，避免把一次
                // 失败固化成 25 秒内不再重试。
                if (usable) {
                    cacheSet(self._optionChainPayloads, key,
                        {at: Date.now(), payload: payload}, 24);
                }
                return payload;
            }, function (error) {
                self._optionChainRequests.delete(key);
                throw error;
            });
            this._optionChainRequests.set(key, promise);
            return promise;
        }

        /** 初始化回调的世代闸门：跨股、跨日、关闭、销毁后旧回调一律失效。 */
        _isCurrentOptionReplayInit(requestId, stockCode, tradeDate) {
            return requestId === this._optionReplayRequestId
                && stockCode === this.detailCode
                && stockCode === this._optionReplayStockCode
                && tradeDate === this._optionReplayTradeDate
                && tradeDate === this._tradeDate();
        }

        /**
         * 历史日回放初始化：只等「历史日额上下文 + 真实分钟轴」就解锁滑块并发首帧；
         * 辅助的异动事件、正股分钟、分钟整链全部移到后台，不再进入必等链。
         */
        async _runOptionReplayInit(stockCode, tradeDate, requestId, parts,
                                   frameRequestIdAtLoad) {
            var self = this;
            try {
                // 日额上下文与真实分钟轴互不依赖，同一批并行发起；
                // 日额失败只降级文案，不能当成“准备成功”。
                var hotState = {ready: false, error: null};
                var hotPromise = this._ensureHistoricalHotBase(tradeDate).then(
                    function (ready) {
                        hotState.ready = Boolean(ready);
                        return hotState;
                    },
                    function (error) {
                        hotState.error = error;
                        return hotState;
                    });
                var axisState = {axis: null, error: null};
                var axisPromise = QP.fetchJson('/api/us_market/realtime/option_replay/axis?'
                    + new URLSearchParams({stock_code: stockCode, trade_date: tradeDate}).toString())
                    .then(function (axis) {
                        axisState.axis = axis || null;
                        return axisState;
                    }, function (error) {
                        axisState.error = error;
                        return axisState;
                    });
                this._renderOptionReplayStatus(
                    '正在准备历史日额上下文与分钟轴 · ' + tradeDate);
                await Promise.all([hotPromise, axisPromise]);
                if (!this._isCurrentOptionReplayInit(requestId, stockCode, tradeDate)) return;
                var axis = axisState.axis;
                this._optionReplayAxis = axis || null;
                var stockMinutes = Array.isArray(axis && axis.available_minutes)
                    ? axis.available_minutes : [];
                this._mergeOptionReplayGlobalMinutes(tradeDate, stockMinutes);
                var minutes = this._optionReplayMinutes();
                var ratio = Number(axis && axis.coverage_ratio);
                parts.progress.value = Number.isFinite(ratio) ? ratio : 0;
                var coverageText = '本地分钟覆盖 '
                    + (Number.isFinite(ratio) ? Math.round(ratio * 100) + '%' : '—')
                    + ' · ' + Number(axis && axis.row_count || 0).toLocaleString('zh-CN') + ' 根'
                    + ' · 归档 ' + Number(axis && axis.contract_count || 0) + ' 张';
                if (!hotState.ready) coverageText += ' · 历史日额暂缺';
                parts.coverage.textContent = coverageText;
                if (!minutes.length) {
                    // 轴失败或该日确实没有本地归档：保持明确不可用，不生成 390 分钟假轴。
                    this._renderOptionReplayStatus(axisState.error
                        ? '分钟数据读取失败'
                        : '这一天没有分钟数据');
                    parts.slider.max = '0';
                    parts.slider.value = '0';
                    parts.slider.disabled = true;
                    if (parts.time) parts.time.textContent = '--:--';
                    this._optionReplayRequestedIndex = null;
                    this._updateOptionReplayNavigation(0);
                    this._updateOptionReplayInfo(axisState.error
                        ? '分钟轴读取失败，本日回放不可用。'
                        : '该日期没有本地分钟归档。');
                    return;
                }
                parts.slider.disabled = false;
                parts.slider.min = '0';
                parts.slider.max = String(minutes.length - 1);
                var preservedIndex = this._optionReplayCursorTradeDate === tradeDate
                    && this._optionReplayCursorMinute
                    ? minutes.indexOf(this._optionReplayCursorMinute) : -1;
                // 历史日首次打开时游标停在收盘（该日最后一个可用分钟）：用户切日期
                // 想看的是当天最终状态，从 09:30 起要拖四百格才到收盘。实时日不走
                // 这里（_loadLiveOptionReplay 自己停在最新批次分钟）。
                this._optionReplayRequestedIndex = preservedIndex >= 0
                    ? preservedIndex : minutes.length - 1;
                if (this._optionReplayCursorTradeDate !== tradeDate
                        || !this._optionReplayCursorMinute
                        || preservedIndex < 0) {
                    this._optionReplayCursorMinute = minutes[this._optionReplayRequestedIndex];
                    this._optionReplayCursorTradeDate = tradeDate;
                }
                parts.slider.value = String(this._optionReplayRequestedIndex);
                if (parts.time) parts.time.textContent = this._optionReplayMinuteLabel(
                    minutes[this._optionReplayRequestedIndex]);
                this._updateOptionReplayNavigation(this._optionReplayRequestedIndex);
                this._updateOptionReplayInfo(axis.available
                    ? '当前可用分钟轴已加载。' : '该日期没有本地分钟归档。');
                // 辅助序列在这里启动，但不进入本初始化的必等链。
                this._startOptionReplayAuxiliary(stockCode, tradeDate, requestId);
                this._renderOptionReplayStatus('分钟轴已就绪 · 正在加载 '
                    + this._optionReplayMinuteLabel(minutes[this._optionReplayRequestedIndex])
                    + ' 分钟帧');
                try {
                    await this._seekOptionReplay(this._optionReplayRequestedIndex, requestId);
                } catch (error) {
                    // 轴已经就绪时，首帧失败只说明这一分钟没有数据，不能把滑块重新锁死。
                    if (this._isCurrentOptionReplayInit(requestId, stockCode, tradeDate)) {
                        this._renderOptionReplayStatus('分钟帧读取失败 · 可拖动切换其它分钟');
                    }
                }
            } finally {
                if (requestId === this._optionReplayRequestId
                        && (this._optionReplayFrameRequestId === frameRequestIdAtLoad
                            || this._optionReplayFrameRequestId === frameRequestIdAtLoad + 1)) {
                    this._setOptionReplayLoading(false);
                }
            }
        }

        /**
         * 辅助序列：异动事件 / 正股分钟 / 分钟整链，有界并行、每条各自处理拒绝。
         * 结果只合并异动标记与辅助状态文案；不重置游标、不重画旧帧、不改滑块可用性。
         */
        _startOptionReplayAuxiliary(stockCode, tradeDate, requestId) {
            var self = this;
            var state = {requestId: requestId, pending: 3, failures: []};
            this._optionReplayAuxState = state;
            // 新上下文不把上一只股票/上一个日期的异动标记当底。
            this._optionReplayAnomalies = [];
            var params = new URLSearchParams({stock_code: stockCode, trade_date: tradeDate}).toString();
            var stockPayload;
            var chainPayload;
            var settle = function (label, failed) {
                if (!self._isCurrentOptionReplayInit(requestId, stockCode, tradeDate)) return;
                var current = self._optionReplayAuxState;
                if (!current || current.requestId !== requestId) return;
                current.pending = Math.max(0, current.pending - 1);
                if (failed && current.failures.indexOf(label) < 0) {
                    current.failures.push(label);
                }
                self._updateOptionReplayAuxStatus();
            };
            var storedRows = [];
            var derivedRows = [];
            // 与原实现相同的固定优先级：存储事件在前、派生事件在后，同股票同分钟
            // 由派生事件覆盖；合并结果不随两条来源的网络返回顺序变化。
            // 两个来源分开保存，先到的一方也能先显示，后来的一方按上面的顺序重排。
            var publishAnomalies = function () {
                if (!self._isCurrentOptionReplayInit(requestId, stockCode, tradeDate)) return;
                var eventMap = new Map();
                storedRows.concat(derivedRows).forEach(function (row) {
                    eventMap.set(row.stock_code + '|' + self._optionReplayMinuteKey(
                        self._optionReplayEventMinute(row)), row);
                });
                self._optionReplayAnomalies = Array.from(eventMap.values());
            };
            var computeReplayEvents = function () {
                if (stockPayload === undefined || chainPayload === undefined) return;
                if (!self._isCurrentOptionReplayInit(requestId, stockCode, tradeDate)) return;
                var rows = [];
                try {
                    rows = self._computeReplayAnomalies(
                        stockPayload, chainPayload, tradeDate, stockCode) || [];
                } catch (error) {
                    rows = [];
                }
                derivedRows = rows;
                publishAnomalies();
            };
            // 异动事件表先到就先用：整链慢或失败时这批已获取的事件照常显示。
            // 未选个股时时间轴已经按交易日取过全市场事件，这里直接复用，
            // 不再为选中的个股重复请求同一个交易日。
            var storedSource = this._optionReplayGlobalAnomalyDate === tradeDate
                ? Promise.resolve({rows: this._optionReplayGlobalAnomalies || []})
                : QP.fetchJson('/api/us_market/realtime/anomaly_events?trade_date='
                    + encodeURIComponent(tradeDate), {metrics: false});
            storedSource.then(function (payload) {
                if (!self._isCurrentOptionReplayInit(requestId, stockCode, tradeDate)) return;
                storedRows = payload && Array.isArray(payload.rows) ? payload.rows.filter(function (row) {
                    return String(row.stock_code || '').toUpperCase()
                        === String(stockCode).toUpperCase();
                }) : [];
                publishAnomalies();
            }).then(function () {
                settle('异动事件', false);
            }, function () {
                settle('异动事件', true);
            });
            QP.fetchJson('/api/us_market/realtime/stock_intraday?' + params, {metrics: false})
                .then(function (payload) {
                    stockPayload = payload || null;
                    computeReplayEvents();
                    settle('正股分钟', false);
                }, function () {
                    stockPayload = null;
                    computeReplayEvents();
                    settle('正股分钟', true);
                });
            // 整链与分钟回放轴共用同一次请求：同一股票同一交易日不再各发一次。
            this._fetchOptionChainIntraday(stockCode, tradeDate)
                .then(function (payload) {
                    chainPayload = payload || null;
                    computeReplayEvents();
                    settle('分钟整链', false);
                }, function () {
                    chainPayload = null;
                    computeReplayEvents();
                    settle('分钟整链', true);
                });
            this._updateOptionReplayAuxStatus();
        }

        /** 合并异动标记：storedEvents 与派生事件都走这里，先到先画、后到补全。 */
        _optionReplayAuxLabel() {
            var state = this._optionReplayAuxState;
            if (!state || state.requestId !== this._optionReplayRequestId) return '';
            if (state.pending > 0) return '异动信息加载中';
            return state.failures && state.failures.length
                ? '异动信息暂缺（' + state.failures.join('、') + '）' : '异动信息已加载';
        }

        _updateOptionReplayAuxStatus() {
            var label = this._optionReplayAuxLabel();
            if (!label) return;
            var state = this._optionReplayAuxState;
            this._updateOptionReplayInfo(state.pending > 0
                ? '异动信息加载中（异动事件 / 正股分钟 / 分钟整链）。'
                : (state.failures.length
                    ? '异动信息暂缺：' + state.failures.join('、') + '。已获取的内容照常显示。'
                    : '异动信息已加载。'));
            if (this._optionReplayStatusBase) {
                this._renderOptionReplayStatus(this._optionReplayStatusBase);
            }
        }

        /**
         * 状态栏统一出口：基础文案 + 辅助异动标签，避免各处文案互相覆盖。
         * 2026-10-08 晚用户定：回放下方这一行只显示耗时（「耗时 245ms」，读取中时保留上一次的值，不来回出现消失），
         * 完整状态写进旁边 i 说明的「状态」一行，并作为这段文字的悬停说明；读取失败、处理异常、当日无本地归档照常显示全文。本地分钟覆盖那段文字也只放进 i 说明（样式隐藏）。
         */
        _renderOptionReplayStatus(baseText) {
            var parts = this._optionReplayParts();
            if (!parts || !parts.status) return;
            this._optionReplayStatusBase = baseText;
            var label = this._optionReplayAuxLabel();
            var full = label ? baseText + ' · ' + label : baseText;
            this._optionReplayStatusFull = full;
            var elapsed = /总 (\d+)ms/.exec(full);
            if (elapsed) this._optionReplayElapsedText = '耗时 ' + elapsed[1] + 'ms';
            parts.status.textContent = /失败|异常|无本地/.test(full) ? full : (this._optionReplayElapsedText || '');
            parts.status.title = full;
            this._updateOptionReplayInfo(this._optionReplayInfoExtra);
        }

        async _seekOptionReplay(index, parentRequestId, options) {
            options = options || {};
            var updateHot = options.updateHot !== false;
            var axis = this._optionReplayAxis;
            var parts = this._optionReplayParts();
            var minutes = this._optionReplayMinutes();
            if (!axis || !parts || !minutes.length) return;
            var minuteIndex = Math.max(0, Math.min(
                minutes.length - 1, Number(index) || 0));
            var minute = minutes[minuteIndex];
            var requestId = parentRequestId || this._optionReplayRequestId;
            var frameRequestId = ++this._optionReplayFrameRequestId;
            var code = this.detailCode;
            // 游标本身仍按业务语义记录日期（历史日=所选日期，实时日=“实时”），
            // 但本地分钟归档按真实交易日读取：实时日也必须带上批次交易日。
            var tradeDate = this._tradeDate();
            var archiveDate = this._optionReplayArchiveDate() || tradeDate;
            this._optionReplayRequestedIndex = minuteIndex;
            this._optionReplayCursorMinute = minute;
            this._optionReplayCursorTradeDate = tradeDate;
            parts.slider.value = String(minuteIndex);
            if (parts.time) parts.time.textContent = this._optionReplayMinuteLabel(minute);
            this._updateOptionReplayNavigation(minuteIndex);
            this._setOptionReplayLoading(true);
            var requestStartedAt = typeof performance !== 'undefined' && performance.now
                ? performance.now() : Date.now();
            try {
                var frameUrl = '/api/us_market/realtime/option_replay/frame?'
                    + new URLSearchParams({stock_code: code, trade_date: archiveDate,
                        minute: minute}).toString();
                var cachedFrame = this._optionReplayFrameCache.get(frameUrl);
                var framePromise = cachedFrame ? Promise.resolve(cachedFrame)
                    : QP.fetchJson(frameUrl, {metrics: true}).then((payload) => {
                        this._optionReplayFrameCache.set(frameUrl, payload);
                        while (this._optionReplayFrameCache.size > 64) {
                            this._optionReplayFrameCache.delete(
                                this._optionReplayFrameCache.keys().next().value);
                        }
                        return payload;
                    });
                var hotFramePromise = updateHot ? QP.fetchJson(
                    '/api/us_market/realtime/hot_options_replay/frame?'
                    + new URLSearchParams({trade_date: archiveDate, minute: minute,
                        sort_by: 'tracked_option_turnover', order: 'desc', scope: 'focus',
                        // 回放也先取完整候选池，显示数量在本地截取。
                        limit: '100'}).toString(),
                    {metrics: true}).then(function (payload) {
                        return {ok: true, payload: payload};
                    }, function (error) {
                        // 先把拒绝转成值，避免焦点帧尚未返回时产生
                        // unhandled rejection；主表失败仍不影响焦点图先渲染。
                        return {ok: false, error: error};
                    }) : Promise.resolve({ok: true, payload: null});
                // 焦点 T 形帧只需几十行，先到先渲染；热门主表的全量 as-of
                // 查询较重，放到后台完成，不再阻塞用户拖动后的即时反馈。
                var frame;
                try {
                    frame = await framePromise;
                } catch (error) {
                    // 取数失败与“这一分钟确实没有归档”是两件事：真实原因留给控制台，
                    // 状态栏只给产品级提示，并继续显示上一帧。
                    if (requestId === this._optionReplayRequestId
                            && frameRequestId === this._optionReplayFrameRequestId
                            && code === this.detailCode) {
                        this._optionReplayPendingMinute = null;
                        this._optionReplayLateCommit = null;
                        console.error('分钟帧读取失败:', minute, error);
                        this._renderOptionReplayStatus('分钟帧读取失败 · 请重试或换一个分钟'
                            + (this._optionReplayRenderedMinute
                                ? ' · 当前显示 ' + this._optionReplayRenderedMinute : ''));
                    }
                    return;
                }
                if (requestId !== this._optionReplayRequestId
                        || frameRequestId !== this._optionReplayFrameRequestId
                        || code !== this.detailCode) return;
                var rowCount = Number(frame && frame.count || 0);
                var expectedCount = Number(
                    frame && frame.expected_contract_count
                        || axis.contract_count || 0);
                var coverageLabel = expectedCount > 0
                    ? ' · 本分钟 ' + rowCount + '/' + expectedCount + ' 张' : '';
                // 空帧与“数据不全”是两件事：前者这一分钟完全没有该标的的
                // 归档，后者归档了一部分。另外切标路径不会重读主表帧，
                // 状态栏不能一直挂着“主表读取中”。
                var coverageNote = rowCount === 0
                    ? ' · 本分钟无该标的归档'
                    : (expectedCount > 0 && rowCount < expectedCount
                        ? '（本分钟数据不全）' : '');
                var hotHint = updateHot ? ' · 主表读取中' : '';
                try {
                    this.renderDetail(frame, false);
                } catch (error) {
                    if (requestId === this._optionReplayRequestId
                            && frameRequestId === this._optionReplayFrameRequestId
                            && code === this.detailCode) {
                        this._optionReplayPendingMinute = null;
                        this._optionReplayLateCommit = null;
                        console.error('分钟帧渲染失败:', minute, error);
                        this._renderOptionReplayStatus('显示失败，请刷新重试 · 当前显示 '
                            + (this._optionReplayRenderedMinute || '上一帧'));
                    }
                    return;
                }
                this._optionReplayRenderedMinute = minute;
                this._optionReplayPendingMinute = null;
                this._renderOptionReplayStatus('分钟回溯 · 显示 ' + minute
                    + ' · ' + (minuteIndex + 1) + '/' + minutes.length
                    + coverageLabel + coverageNote + hotHint);
                if (this._trend && typeof this._trend.setReplayCursor === 'function') {
                    this._trend.setReplayCursor(minute);
                }
                this._updateOptionReplayInfo('当前显示：' + minute + coverageLabel
                    + coverageNote + hotHint);
                this._setOptionReplayLoading(false);

                if (!updateHot) return;
                // 主表与焦点 T 型共用同一 minute 游标。后端只返回该分钟
                // 实际归档到的股票；不把历史日终榜或当前 latest 混进来。
                hotFramePromise.then((hotResult) => {
                    if (requestId !== this._optionReplayRequestId
                            || frameRequestId !== this._optionReplayFrameRequestId
                            || code !== this.detailCode) return;
                    var hotFrame = hotResult && hotResult.ok ? hotResult.payload : null;
                    var hotCoverage = hotFrame && hotFrame._meta
                        ? Number(hotFrame._meta.minute_stock_count || 0) : 0;
                    var hotCoverageLabel = hotCoverage > 0
                        ? ' · 主表实际归档 ' + hotCoverage + ' 股' : '';
                    var requestElapsed = (typeof performance !== 'undefined'
                        && performance.now ? performance.now() : Date.now()) - requestStartedAt;
                    // 主表 as-of 帧属于同一分钟；但取数/渲染失败时焦点帧仍是上一分钟，
                    // 状态里的“显示”必须写实际渲染的分钟，不能写成目标分钟。
                    var shownMinute = this._optionReplayRenderedMinute || minute;
                    if (!hotResult || !hotResult.ok) {
                        this._renderOptionReplayStatus('分钟回溯 · 显示 ' + shownMinute
                            + ' · 主表读取失败（焦点数据已更新）');
                        return;
                    }
                    var debugLabel = this._optionReplayDebugLabel(hotFrame, requestElapsed);
                    this._renderOptionReplayStatus('分钟回溯 · 显示 ' + shownMinute
                        + ' · ' + (minuteIndex + 1) + '/' + minutes.length
                        + coverageLabel + coverageNote + hotCoverageLabel + debugLabel);
                    this._updateOptionReplayInfo('当前分钟：' + minute + coverageLabel
                        + hotCoverageLabel + debugLabel);
                    if (hotFrame && Array.isArray(hotFrame.hot_rows)) {
                        var decoratedHotFrame = this._decorateReplayAnomalyRows(hotFrame, minute);
                        this.renderHotOptions(Object.assign({}, decoratedHotFrame, {
                            rows: decoratedHotFrame.hot_rows || decoratedHotFrame.rows,
                        }));
                    }
                });
            } catch (error) {
                if (requestId === this._optionReplayRequestId
                        && frameRequestId === this._optionReplayFrameRequestId) {
                    this._optionReplayPendingMinute = null;
                    this._optionReplayLateCommit = null;
                    console.error('分钟帧处理异常:', minute, error);
                    this._renderOptionReplayStatus('分钟帧处理异常 · 当前显示 '
                        + (this._optionReplayRenderedMinute || '上一帧')
                        + ' · 详情见控制台');
                }
            } finally {
                if (requestId === this._optionReplayRequestId
                        && frameRequestId === this._optionReplayFrameRequestId) {
                    this._setOptionReplayLoading(false);
                }
            }
        }

        /**
         * 点开某只股票时，左侧题材热力图把它所属的方向行标成淡蓝底（2026-10-08 用户定）。
         * 方向取这只股票的「概念」列（焦点池的方向名，与热力图方向名同一份目录）；主表没有这一行时
         * 退到成分股表的行。
         */
        _focusHeatmapThemes(stockCode) {
            if (!this._themeBoard || typeof this._themeBoard.focusStockThemes !== 'function') return;
            var code = String(stockCode || '').toUpperCase();
            var row = stockCode ? (this.hotRows || []).find(function (item) {
                return String(item && item.stock_code || '').toUpperCase() === code;
            }) || this._themeBoard.memberRow(stockCode) : null;
            var names = String((row && row.focus_directions) || '').split('、');
            this._themeBoard.focusStockThemes(names);
            // 左侧切到「盘面解读」时同样标出来：走势图里这只股票所属方向的泳道（2026-10-10 晚用户定）
            if (this._sectorWatch && typeof this._sectorWatch.focusStockThemes === 'function') {
                this._sectorWatch.focusStockThemes(names);
            }
        }

        closeDetail() {
            this._focusHeatmapThemes(null);
            this.detailCode = null;
            this.detailName = null;
            this._detailPayload = null;
            this._detailRequestId += 1;
            this._optionReplayRequestId += 1;
            this._optionReplayFrameRequestId += 1;
            this._optionReplayFrameCache.clear();
            this._optionReplayAnomalies = [];
            this._optionReplayStockCode = null;
            this._optionReplayInitInflight = null;
            this._optionReplayAuxState = null;
            this._optionReplayStatusBase = null;
            this._optionReplayPendingMinute = null;
            // 时间轴是核心期权工作区的常驻控件：关闭个股只清掉 T 形相关的
            // 辅助状态，全局分钟轴、回放游标与全市场异动都保留，主表继续停在
            // 同一个分钟上。个股归档分钟不再单独持有，轴回到当日网格即可。
            this._cancelOptionReplayPointerDrag();
            this._optionReplayLiveChain = null;
            this._optionReplayLiveStock = null;
            this._optionReplayLiveBaseDetail = null;
            this._optionReplayLiveBaseStockCode = null;
            this._pendingHotPayload = null;
            this._optionTrendAutoSelectionPending = false;
            this._optionTrendManualSelection = false;
            this._optionTrendSelectedCode = null;
            this._optionTrendSelectionPending = false;
            this._optionTrendPreferredRole = null;
            this._optionTrendPreferredSide = null;
            if (this._trend) this._trend.destroy();
            this._trend = null;
            var pane = document.getElementById('us-market-core-option-detail-pane');
            if (pane) pane.hidden = true;
            // 时间轴不跟着隐藏，也不清游标：关闭个股后它继续驱动主表，
            // 异动点自动切回"全市场"这一态。个股轴对象要清掉（覆盖率信息
            // 属于已关闭的标的），全局分钟轴留在 _optionReplayGlobalMinutes。
            this._optionReplayAxis = null;
            this._renderOptionReplayStatus(this._optionReplayCursorMinute
                ? '分钟回溯 · 显示 ' + this._optionReplayCursorMinute
                    + ' · 已关闭 T 形，主表保持该分钟'
                : '拖动时间轴可回放主表任一分钟');
        }

        async refreshVisible() {
            var realtimeDate = this._isRealtimeDate();
            var results = await Promise.all([
                this._isHotVisible() && realtimeDate
                    && !this._hasActiveOptionReplayCursor()
                    ? this.refreshHotOptions() : Promise.resolve(false),
                this.detailCode && realtimeDate && !this._hasActiveOptionReplayCursor()
                    ? this.refreshDetail() : Promise.resolve(),
                this._isHotVisible() && realtimeDate && !this._hasActiveOptionReplayCursor()
                    && this._trend ? this._trend.refreshLiveStock() : Promise.resolve(),
                this._isHotVisible() && realtimeDate && !this._hasActiveOptionReplayCursor()
                    && this._trend ? this._trend.refreshLiveContract() : Promise.resolve(),
                this._isHotVisible() && window.UsMarketOptionTopOwners
                    ? window.UsMarketOptionTopOwners.refresh(this._tradeDate()) : Promise.resolve(),
                this._isHotVisible() && this._themeBoard
                    ? this._themeBoard.refresh(realtimeDate) : Promise.resolve(),
                Promise.resolve(this._isHotVisible() && this._overview && this._overview.visible()
                    ? this._overview.refresh(Boolean(realtimeDate)) : null),
            ]);
            return Boolean(results[0] || results[1]);
        }

        _isHotVisible() {
            var panel = document.getElementById('us-market-core-options-workspace');
            return Boolean(panel && !panel.hidden);
        }

        start() {
            if (this._streamOff || !window.QP || !QP.stream
                    || typeof QP.stream.subscribe !== 'function') return;
            this._streamOff = QP.stream.subscribe({onTick: () => {
                if (document.hidden || this._streamTimer) return;
                this._streamTimer = setTimeout(() => {
                    this._streamTimer = null;
                    this.refreshVisible().finally(() => {
                        if (typeof this.options.onTick === 'function') {
                            Promise.resolve(this.options.onTick()).catch(function () {});
                        }
                    });
                }, 250);
            }});
        }

        stop() {
            if (this._streamTimer) { clearTimeout(this._streamTimer); this._streamTimer = null; }
            if (this._streamOff) {
                try { this._streamOff(); } catch (error) { /* noop */ }
                this._streamOff = null;
            }
        }

        destroy() {
            if (this._onDetailStickyResize) window.removeEventListener('resize', this._onDetailStickyResize);
            this.stop();
            if (this._themeBoard) this._themeBoard.destroy();
            if (this._sectorWatch) this._sectorWatch.destroy();
            if (this._overview) this._overview.destroy();
            if (this._aiStrip) this._aiStrip.destroy();
            this._cancelOptionReplayPointerDrag();
            // 销毁后任何在途初始化/辅助回调都必须失效，不能再写回本实例。
            this._optionReplayRequestId += 1;
            this._optionReplayFrameRequestId += 1;
            this._optionReplayInitInflight = null;
            this._optionReplayAuxState = null;
            this._optionReplayStatusBase = null;
            this._optionReplayPendingMinute = null;
            this._optionReplayRenderedMinute = null;
            if (this._hotColumnsOutsideHandler) {
                document.removeEventListener('pointerdown', this._hotColumnsOutsideHandler);
                this._hotColumnsOutsideHandler = null;
            }
            if (this._alertDebugOutsideHandler) {
                document.removeEventListener('pointerdown', this._alertDebugOutsideHandler);
                this._alertDebugOutsideHandler = null;
            }
            if (this._alertDebugKeyHandler) {
                document.removeEventListener('keydown', this._alertDebugKeyHandler);
                this._alertDebugKeyHandler = null;
            }
            this._closeAlertDebug();
            var root = document.getElementById('us-market-core-options-scope');
            if (root && this._clickHandler) root.removeEventListener('click', this._clickHandler);
            if (root && this._contextMenuHandler) {
                root.removeEventListener('contextmenu', this._contextMenuHandler);
            }
            if (root && this._inputHandler) root.removeEventListener('input', this._inputHandler);
            if (root && this._changeHandler) root.removeEventListener('change', this._changeHandler);
            if (root && this._optionReplayPointerDownHandler) {
                root.removeEventListener('pointerdown', this._optionReplayPointerDownHandler);
            }
            if (this._hotStyleSettingsController) this._hotStyleSettingsController.destroy();
            this._hotStyleSettingsController = null;
            if (this._optionTBoardSettingsController) {
                this._optionTBoardSettingsController.destroy();
            }
            this._optionTBoardSettingsController = null;
            if (this._optionTColumnSettingsController) {
                this._optionTColumnSettingsController.destroy();
            }
            this._optionTColumnSettingsController = null;
            this._hotRenderer.destroy();
            this._hotCache.clear();
            this._detailCache.clear();
            if (this._trend) this._trend.destroy();
            this._trend = null;
        }
    }

    // 暴露纯派生规则供 DOM/回归测试复用；不改变面板实例的公开行为。
    RealtimePanel.decorateHotAtmPctRanks = decorateHotAtmPctRanks;
    RealtimePanel.isLowValueHotOption = isLowValueHotOption;
    RealtimePanel.decorateHotSinceOpenPct = decorateHotSinceOpenPct;
    RealtimePanel.filterHotSmallCap = filterHotSmallCap;
    RealtimePanel.filterHotLowLiquidity = filterHotLowLiquidity;
    RealtimePanel.decorateLowLiquidity = decorateLowLiquidity;
    RealtimePanel.coreHotStyle = coreHotStyle;
    RealtimePanel.prepareMemberRows = prepareMemberRows;
    // 概念列按只数着色（AI 盯盘「全部」浮层目录复用同一套，方案 10.13）。
    RealtimePanel.conceptStyle = {primaryConcept: primaryConcept, decorateConceptMeta: decorateConceptMeta,
        coreConceptCell: coreConceptCell};

    return RealtimePanel;
})();
