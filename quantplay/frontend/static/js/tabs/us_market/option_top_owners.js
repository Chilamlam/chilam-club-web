/* 核心期权：期权前 200 按正股汇总（2026-10-07，方案第十四、十六节）。
 *
 * 两份名单：成交额榜（富途期权排行，个股、0～7 天到期、按成交额前 200）与涨幅榜（富途期权筛选，
 * 0～7 天、现价≥0.30、当日额≥3 万、涨幅≥30%，按涨幅前 200，去 ETF 与杂音）。浮层顶部切换视图：
 * 「成交额」只看成交额榜；「成交额+涨幅」两份名单按合约去重合并后按正股汇总，合约数拆成「额 n / 涨 n」，
 * 占比按合并合计。视图记在 localStorage，第一次打开默认「成交额+涨幅」。
 * 每只股票另有平值最强：平值认购与认沽里当日涨幅更大的一边（每边要求当日额≥3 万，平值不够时用上下 2 档
 * 内最近的达标合约），涨幅前加 C / P 小标签，悬停看实际行权价、到期日与成交额。后端读模型
 * us_stock/L4_read_model/option_top_owners_reader.py，盘中两份名单各约 10 秒一轮。
 * 第十七节（2026-10-07）：成交额后带名单内成交额排名标签（复用「期权总额」那一种，前 30），平值最强带
 * 正涨幅排名标签（复用 ATM 购日/沽日那一种，前 10）；新增个股涨幅列；列显隐与列序走公共 QPColumnSettings
 * （默认方向在股票左边）；平值最强、成交额、个股涨幅三列点表头三态排序（降→升→默认，空值永远最后）；
 * 最好名次里额≤3、涨≤5 的那一段加浅底色。
 * 浮层顶部固定在离视口顶 30px，最高为视口高减 60px，超出时浮层内滚动、表头吸顶；横向按按钮锚定。
 * 宽度按表格内容自适应，上限视口宽减左右各 30px；放不下时先压缩名称、方向列，不出横向滚动条。
 * 按钮放在「列展示」右边，点开浮层不改变主表位置；点股票打开 K 线弹窗。
 * 实时日期随实时门铃刷新（接口带 ETag，数据没变只回 304）；历史日期取那天最后一轮，同一天同一视图只取一次。
 */
(function () {
    'use strict';

    var API = '/api/us_market/option_top_owners';
    var VIEW_KEY = 'us-market-option-top-view-v1';
    var VIEWS = [{key: 'turnover', label: '成交额'}, {key: 'combined', label: '成交额+涨幅'}];
    var DEFAULT_VIEW = 'combined';
    var TAB_ID_PREFIX = 'us-market-option-top-view-';
    var PANEL_ID = 'us-market-option-top-panel';
    var SOURCE_LABELS = {auto: '补位', manual: '手工'};
    var TIER_ORDER = ['A', 'B', 'extra', 'outside'];
    var TIER_NAMES = {A: 'A档', B: 'B档', extra: '补位', outside: '池外'};
    var TIER_COLORS = {A: 'RED_WINE_DARK', B: 'ORANGE_HEAVY', extra: 'BLUE_HEAVY', outside: 'GREY_NORMAL'};
    var COLUMNS_KEY = 'us-market-option-top-columns-v1';
    var POPOVER_MARGIN = 30;  // 浮层离视口四边至少 30px（物理像素）
    /** 宽度放不下时依次压缩名称、方向这类长文本列（省略号 + 悬停全文）的档位，见 CSS is-tight-1/2。 */
    var TIGHT_LEVELS = ['', 'is-tight-1', 'is-tight-2'];
    var TURNOVER_BADGE_TOP_N = 30;
    /** 可配置的列（# 固定最前，不参与列设置）；默认列序把方向放在股票左边。sortValue 有值的列可点表头排序。 */
    var COLUMNS = [
        {key: 'directions', label: '方向'},
        {key: 'stock', label: '股票', required: true},
        {key: 'name', label: '名称'},
        {key: 'stock_pct', label: '个股涨幅', sortValue: function (row) { return row.stock_pct; }},
        {key: 'tier', label: '档位'},
        {key: 'atm', label: '平值最强', sortValue: function (row) { return row.atm_pct; }},
        {key: 'contracts', label: '合约数'},
        {key: 'turnover', label: '成交额', sortValue: function (row) { return row.turnover; }},
        {key: 'share', label: '占比'},
        {key: 'rank', label: '最好名次'},
    ];
    var COLUMN_KEYS = COLUMNS.map(function (column) { return column.key; });
    var state = {rows: [], meta: null, tradeDate: null, view: readView(), loadedKey: null, inflight: null,
        popover: null, trigger: null, columns: readColumns(), columnsOpen: false, sort: null};

    /** 列设置：{order, hidden}，只认白名单里的列；新增列补在末尾；必显列不能隐藏。 */
    function normalizeColumns(raw) {
        var order = (raw && Array.isArray(raw.order) ? raw.order : []).filter(function (key, index, list) {
            return COLUMN_KEYS.indexOf(key) >= 0 && list.indexOf(key) === index;
        });
        COLUMN_KEYS.forEach(function (key) { if (order.indexOf(key) < 0) order.push(key); });
        var hidden = (raw && Array.isArray(raw.hidden) ? raw.hidden : []).filter(function (key) {
            var column = columnDef(key);
            return column && !column.required;
        });
        return {order: order, hidden: hidden};
    }

    function readColumns() {
        var raw = null;
        try { raw = JSON.parse(window.localStorage.getItem(COLUMNS_KEY) || 'null'); } catch (error) { raw = null; }
        return normalizeColumns(raw);
    }

    function saveColumns() {
        try { window.localStorage.setItem(COLUMNS_KEY, JSON.stringify(state.columns)); } catch (error) { /* 只在本页记住 */ }
    }

    function columnDef(key) {
        for (var i = 0; i < COLUMNS.length; i += 1) if (COLUMNS[i].key === key) return COLUMNS[i];
        return null;
    }

    function visibleColumns() {
        return state.columns.order.filter(function (key) { return state.columns.hidden.indexOf(key) < 0; })
            .map(columnDef);
    }

    /** 上次选的视图；存储不可用或值不在白名单时用默认「成交额+涨幅」。 */
    function readView() {
        var value = null;
        try { value = window.localStorage.getItem(VIEW_KEY); } catch (error) { value = null; }
        return VIEWS.some(function (item) { return item.key === value; }) ? value : DEFAULT_VIEW;
    }

    function saveView(view) {
        try { window.localStorage.setItem(VIEW_KEY, view); } catch (error) { /* 无痕模式等：只在本页记住 */ }
    }

    function stateKey(day, view) { return day + '|' + view; }

    function combined() { return state.view === 'combined'; }

    function color(name) { return window.QP && QP.c ? QP.c(name) : ''; }

    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch];
        });
    }

    /** 美元金额 → 万/亿，与热门期权金额列（realtime_style.js optionTurnoverText）同一位数与截断规则。 */
    function money(value) {
        var number = Number(value);
        if (!Number.isFinite(number)) return '—';
        var absolute = Math.abs(number);
        if (absolute >= 100000000) return (number / 100000000).toFixed(2) + '亿';
        var digits = absolute >= 1000000 ? 0 : absolute >= 100000 ? 1 : 2;
        var factor = Math.pow(10, digits);
        return (Math.trunc((number / 10000) * factor) / factor).toFixed(digits) + '万';
    }

    function share(ratio) {
        var number = Number(ratio);
        return Number.isFinite(number) ? (number * 100).toFixed(1) + '%' : '—';
    }

    /** 焦点池档位分组：A档、B档、补位（含手工），不在当日焦点池的算池外。 */
    function tierKey(row) {
        if (row.focus_tier === 'A' || row.focus_tier === 'B') return row.focus_tier;
        return row.focus_source ? 'extra' : 'outside';
    }

    function tierLabel(row) {
        if (row.focus_tier === 'A' || row.focus_tier === 'B') return row.focus_tier + '档';
        return row.focus_source ? (SOURCE_LABELS[row.focus_source] || '补位') : '池外';
    }

    /** 合约数：合并视图拆成两份名单各自的只数（同一合约两份都在时两边都算）。 */
    function contractsText(row) {
        if (!combined()) return String(row.contracts == null ? '—' : row.contracts);
        return '额 ' + (row.turnover_contracts || 0) + ' / 涨 ' + (row.gain_contracts || 0);
    }

    function realtimeStyle() {
        return window.UsMarketRealtimeStyle && window.UsMarketRealtimeStyle.hotOptions;
    }

    /** 名单内排名：成交额按当前视图的汇总额；平值最强只给正涨幅排。结果写在行副本上，供复用的排名标签读取。 */
    function withRanks(rows) {
        var copies = rows.map(function (row) { return Object.assign({}, row); });
        function rank(field, value, keep) {
            copies.filter(function (row) { return keep(Number(value(row))); })
                .sort(function (a, b) { return Number(value(b)) - Number(value(a)); })
                .forEach(function (row, index) { row[field] = index + 1; });
        }
        rank('_turnover_rank', function (row) { return row.turnover; }, Number.isFinite);
        rank('_atm_pct_rank', function (row) { return row.atm_pct; }, function (n) { return Number.isFinite(n) && n > 0; });
        return copies;
    }

    /** 点表头排序：降序 → 升序 → 默认顺序；空值永远排最后，同值保持默认顺序。 */
    function sortedRows(rows) {
        var sort = state.sort;
        var column = sort && columnDef(sort.key);
        if (!column || !column.sortValue) return rows;
        var sign = sort.dir === 'asc' ? 1 : -1;
        return rows.map(function (row, index) {
            var raw = column.sortValue(row);
            var value = Number(raw);
            return {row: row, index: index, value: value,
                missing: raw == null || raw === '' || !Number.isFinite(value)};
        }).sort(function (a, b) {
            if (a.missing !== b.missing) return a.missing ? 1 : -1;
            if (a.missing || a.value === b.value) return a.index - b.index;
            return sign * (a.value - b.value);
        }).map(function (item) { return item.row; });
    }

    /** 平值最强：C（红）/ P（绿）加粗字 + 当日涨幅（涨红跌绿）+ 正涨幅排名标签；整列靠左。悬停看实际用的合约。 */
    function atmHtml(row) {
        var value = Number(row.atm_pct);
        if (!row.atm_side || row.atm_pct == null || !Number.isFinite(value)) return '—';
        var call = row.atm_side === 'CALL';
        var text = (value > 0 ? '+' : '') + (value * 100).toFixed(Math.abs(value) >= 1 ? 0 : 1) + '%';
        var style = realtimeStyle();
        var badge = style && style.renderPctRankBadge ? style.renderPctRankBadge(row, '_atm_pct_rank', value) : '';
        return '<span class="us-market-option-top-side" style="color:' + color(call ? 'RED_HEAVY' : 'GREEN_HEAVY')
            + '">' + (call ? 'C' : 'P') + '</span>'
            + '<span style="color:' + color(value >= 0 ? 'RED_HEAVY' : 'GREEN_HEAVY') + '">' + escapeHtml(text)
            + '</span>' + (badge ? ' ' + badge : '');
    }

    function atmTitle(row) {
        if (!row.atm_side || row.atm_pct == null) return '';
        var call = row.atm_side === 'CALL';
        return (row.atm_shifted ? '平值成交额不足 3 万，改用相邻档' : '平值') + (call ? '认购' : '认沽')
            + (row.atm_strike != null ? ' · 行权价 ' + row.atm_strike : '')
            + (row.atm_expiry ? ' · ' + String(row.atm_expiry).slice(5, 10) + ' 到期' : '')
            + (row.atm_turnover != null ? ' · 成交额 ' + money(row.atm_turnover) : '') + ' · 当日涨幅';
    }

    /** 成交额 + 名单内成交额排名标签（前 30，与核心期权「期权总额」同一个标签）。 */
    function turnoverHtml(row) {
        var style = realtimeStyle();
        var badge = style && style.renderRankBadge
            ? style.renderRankBadge(row, '_turnover_rank', TURNOVER_BADGE_TOP_N) : '';
        return escapeHtml(money(row.turnover)) + badge;
    }

    /** 个股涨幅：格式与配色同核心期权的个股涨幅列（QP_SU.pctChg）。 */
    function stockPctCell(row) {
        var value = row.stock_pct;
        if (value == null || !Number.isFinite(Number(value)) || !window.QP_SU || !window.QP_SU.pctChg) {
            return '<td class="is-num">—</td>';
        }
        var cell = window.QP_SU.pctChg(Number(value), row);
        return '<td class="is-num"><span class="us-market-option-top-pct" style="color:' + escapeHtml(cell.color)
            + (cell.bg ? ';background:' + escapeHtml(cell.bg) : '') + '">' + escapeHtml(cell.text) + '</span></td>';
    }

    /** 最好名次：额≤3、涨≤5 的那一段加浅底色（额浅橙、涨浅红），字色不变。 */
    function rankHtml(row) {
        function part(prefix, rank, limit, bg) {
            var text = escapeHtml(prefix + rank);
            return rank <= limit ? '<span class="us-market-option-top-rank-hit" style="background:' + color(bg)
                + '">' + text + '</span>' : text;
        }
        if (!combined()) return row.best_rank == null ? '—' : part('', row.best_rank, 3, 'ORANGE_1');
        var parts = [];
        if (row.best_rank != null) parts.push(part('额', row.best_rank, 3, 'ORANGE_1'));
        if (row.best_gain_rank != null) parts.push(part('涨', row.best_gain_rank, 5, 'RED_0'));
        return parts.length ? parts.join(' ') : '—';
    }

    function tierSpan(key, text) {
        return '<span style="color:' + color(TIER_COLORS[key]) + (key === 'A' ? ';font-weight:700' : '')
            + '">' + escapeHtml(text) + '</span>';
    }

    /** 表头下的一行：各档位成交额占前 200 合计的比例。 */
    function summaryHtml(rows) {
        var sums = {A: 0, B: 0, extra: 0, outside: 0};
        rows.forEach(function (row) { sums[tierKey(row)] += Number(row.share) || 0; });
        return '<p class="us-market-option-top-summary">' + TIER_ORDER.map(function (key) {
            return tierSpan(key, TIER_NAMES[key] + ' ' + share(sums[key]));
        }).join(' · ') + '</p>';
    }

    /** 长文本包一层可截断的块：表格单元格本身的 max-width 在自动表格布局里不生效。 */
    function clipped(text) {
        return '<span class="us-market-option-top-clip">' + escapeHtml(text) + '</span>';
    }

    function cellHtml(key, row) {
        var directions = Array.isArray(row.directions) ? row.directions.join('、') : (row.directions || '');
        switch (key) {
            case 'directions': return '<td class="is-dir" title="' + escapeHtml(directions) + '">'
                + clipped(directions || '—') + '</td>';
            case 'stock': return '<td class="is-stock"><button type="button" data-usm-option-top-open="'
                + escapeHtml(row.stock_code) + '">' + escapeHtml(row.ticker || row.stock_code) + '</button></td>';
            case 'name': return '<td class="is-name" title="' + escapeHtml(row.name) + '">' + clipped(row.name || '')
                + '</td>';
            case 'stock_pct': return stockPctCell(row);
            case 'tier': return '<td>' + tierSpan(tierKey(row), tierLabel(row)) + '</td>';
            case 'atm': return '<td class="is-left" title="' + escapeHtml(atmTitle(row)) + '">' + atmHtml(row) + '</td>';
            case 'contracts': return '<td class="is-num">' + escapeHtml(contractsText(row)) + '</td>';
            case 'turnover': return '<td class="is-num">' + turnoverHtml(row) + '</td>';
            case 'share': return '<td class="is-num">' + escapeHtml(share(row.share)) + '</td>';
            case 'rank': return '<td class="is-num">' + rankHtml(row) + '</td>';
            default: return '<td></td>';
        }
    }

    function headTitle(key) {
        if (key === 'atm') return '平值认购与平值认沽里当日涨幅更大的一边；每边要求当日成交额≥3万，平值不够时用上下2档内最近的达标合约；标签是名单内正涨幅排名';
        if (key === 'contracts' && combined()) return '额：在成交额榜里的合约数；涨：在涨幅榜里的合约数（两份都在的合约两边都算）';
        if (key === 'turnover') return '标签是名单内成交额排名（前 30）';
        if (key === 'share') return '占' + (combined() ? '两份名单合并后' : '成交额榜') + '成交额合计的比例';
        if (key === 'stock_pct') return '正股当日涨幅';
        return '';
    }

    function headHtml(column) {
        var title = headTitle(column.key);
        var attrs = (title ? ' title="' + escapeHtml(title) + '"' : '') + (column.key === 'atm' ? ' class="is-left' : ' class="')
            + (column.sortValue ? ' is-sortable"' : '"');
        if (!column.sortValue) return '<th' + attrs + '>' + escapeHtml(column.label) + '</th>';
        var active = state.sort && state.sort.key === column.key ? state.sort.dir : null;
        return '<th' + attrs + ' data-usm-option-top-sort="' + column.key + '" aria-sort="'
            + (active === 'asc' ? 'ascending' : active === 'desc' ? 'descending' : 'none') + '">'
            + escapeHtml(column.label) + '<span class="us-market-option-top-sort-mark">'
            + (active === 'asc' ? '▲' : active === 'desc' ? '▼' : '') + '</span></th>';
    }

    function rowsHtml(rows) {
        if (!rows.length) {
            return '<p class="us-market-option-top-empty">这一天还没有期权前200数据。</p>';
        }
        var columns = visibleColumns();
        var body = sortedRows(withRanks(rows)).map(function (row, index) {
            return '<tr><td class="is-num">' + (index + 1) + '</td>'
                + columns.map(function (column) { return cellHtml(column.key, row); }).join('') + '</tr>';
        }).join('');
        return '<table class="us-market-option-top-table"><thead><tr><th>#</th>'
            + columns.map(headHtml).join('') + '</tr></thead><tbody>' + body + '</tbody></table>';
    }

    function columnsPanelHtml() {
        var hidden = state.columns.hidden;
        var settings = window.QPColumnSettings ? window.QPColumnSettings.render({
            hint: '勾选显示 · 拖动排序（# 固定在最前）',
            items: state.columns.order.map(function (key) {
                var column = columnDef(key);
                return {key: key, label: column.label, checked: hidden.indexOf(key) < 0, required: !!column.required};
            }),
        }) : '';
        return '<span class="us-market-option-top-columns-wrap"><button type="button" class="qp-dropdown-toggle'
            + (state.columnsOpen ? ' is-open' : '') + '" data-usm-option-top-columns-toggle aria-expanded="'
            + state.columnsOpen + '" title="选择显示的列 / 拖动排序">列设置 ▾</button>'
            + '<div class="us-market-option-top-columns"' + (state.columnsOpen ? '' : ' hidden') + '>'
            + settings + '</div></span>';
    }

    function trigger() { return document.querySelector('[data-usm-option-top]'); }

    function renderCount() {
        var button = trigger();
        if (!button) return;
        var count = button.querySelector('[data-usm-option-top-count]');
        var loaded = state.loadedKey !== null && state.loadedKey === stateKey(state.tradeDate, state.view);
        // 只数带「只」字：只写数字会和「200」连读成「2000」。
        if (count) count.textContent = loaded ? state.rows.length + '只' : '—';
        button.disabled = !loaded;
    }

    /** 采集时刻（UTC ISO）→ 北京时间 时:分:秒。 */
    function stampText(iso) {
        var time = iso ? new Date(iso) : null;
        if (!time || isNaN(time.getTime())) return '—';
        var bj = new Date(time.getTime() + 8 * 3600 * 1000);
        return bj.toISOString().slice(11, 19) + ' 北京';
    }

    function viewTabsHtml() {
        return '<div class="qp-card-tabs us-market-option-top-views" role="tablist" aria-label="期权前200名单">'
            + VIEWS.map(function (item) {
                var active = item.key === state.view;
                // 两个视图共用一个内容区：都指向同一个面板，面板的 aria-labelledby 跟当前视图走。
                return '<button type="button" role="tab" id="' + TAB_ID_PREFIX + item.key + '" aria-controls="'
                    + PANEL_ID + '" class="qp-card-tab' + (active ? ' on' : '')
                    + '" aria-selected="' + active + '" tabindex="' + (active ? '0' : '-1')
                    + '" data-usm-option-top-view="' + item.key + '">' + escapeHtml(item.label) + '</button>';
            }).join('') + '</div>';
    }

    function titleText(meta) {
        if (!combined()) return '期权成交额前 ' + (meta.contract_count || 0) + ' 合约 · ' + state.rows.length + ' 只股票';
        return '成交额+涨幅 ' + (meta.contract_count || 0) + ' 合约（额 ' + (meta.turnover_contract_count || 0)
            + ' / 涨 ' + (meta.gain_contract_count || 0) + '）· ' + state.rows.length + ' 只股票';
    }

    function paint() {
        if (!state.popover) return;
        var meta = state.meta || {};
        var loaded = state.loadedKey === stateKey(state.tradeDate, state.view);
        // 历史日期的涨幅榜取自当天期权筛选快照最后一整轮（盘中表 2026-10-08 起才有涨幅榜）。
        var source = combined() && meta.gain_source === 'option_screen_snapshot'
            ? '<p class="us-market-option-top-note">涨幅榜取自当天期权筛选快照的最后一整轮，按同一套条件复核。</p>' : '';
        state.popover.innerHTML = '<div class="us-market-option-top-toolbar">' + viewTabsHtml() + columnsPanelHtml()
            + '</div><section id="' + PANEL_ID + '" role="tabpanel" aria-labelledby="'
            + TAB_ID_PREFIX + state.view + '">' + (loaded
            ? '<header class="us-market-option-top-head"><strong>' + escapeHtml(titleText(meta)) + '</strong>'
                + '<span>合计 ' + escapeHtml(money(meta.total_turnover)) + ' · 采集 ' + escapeHtml(stampText(meta.as_of))
                + '</span></header>' + source + (state.rows.length ? summaryHtml(state.rows) : '') + rowsHtml(state.rows)
            : '<p class="us-market-option-top-empty">读取中…</p>') + '</section>';
        place();
    }

    /**
     * 宽度按内容自适应：先按表格自然宽度（含竖向滚动条占的宽度）摆，上限视口宽减左右各 30px；
     * 放不下时依次压缩名称、方向列，不出横向滚动条。返回 CSS px 宽度。
     */
    function fitWidth(popover, maxWidth) {
        var width = maxWidth;
        for (var level = 0; level < TIGHT_LEVELS.length; level += 1) {
            TIGHT_LEVELS.forEach(function (name, index) {
                if (name) popover.classList.toggle(name, index === level);
            });
            popover.style.width = 'max-content';
            // 竖向滚动条会挤占内容宽度：内容被挤出的那一截补回去
            var need = popover.offsetWidth + Math.max(0, popover.scrollWidth - popover.clientWidth);
            width = Math.min(need, maxWidth);
            if (need <= maxWidth) break;
        }
        return width;
    }

    /** 顶部固定在离视口顶 30px，最高视口高减 60px；宽度按内容自适应；横向按按钮锚定，离视口左右至少 30px。 */
    function place() {
        var popover = state.popover;
        if (!popover || !state.trigger || typeof window.computeAnchoredBox !== 'function') return;
        var zoom = parseFloat(document.documentElement.style.zoom) || 1;
        var edge = Math.round(POPOVER_MARGIN / zoom);
        var maxWidth = Math.floor(window.innerWidth / zoom) - edge * 2;
        // 先定高度，竖向滚动条是否出现取决于它
        popover.style.maxHeight = Math.round((window.innerHeight - POPOVER_MARGIN * 2) / zoom) + 'px';
        var width = fitWidth(popover, maxWidth);
        var box = window.computeAnchoredBox(state.trigger, {width: width, gap: 8, edge: edge,
            vMargin: POPOVER_MARGIN * 2});
        popover.style.left = box.left + 'px';
        popover.style.top = edge + 'px';
        popover.style.transform = 'none';
        popover.style.width = width + 'px';
        popover.style.maxHeight = box.maxHeight + 'px';
    }

    function onOutside(event) {
        if (!state.popover) return;
        if (state.popover.contains(event.target) || (state.trigger && state.trigger.contains(event.target))) return;
        close();
    }

    function onKey(event) { if (event.key === 'Escape') close(); }

    function close() {
        if (state.popover) state.popover.remove();
        state.popover = null;
        if (state.trigger) state.trigger.setAttribute('aria-expanded', 'false');
        document.removeEventListener('pointerdown', onOutside, true);
        document.removeEventListener('keydown', onKey, true);
        window.removeEventListener('resize', place);
    }

    function onColumnToggle(event) {
        var key = event.target && event.target.getAttribute && event.target.getAttribute('data-qp-column-visible');
        var column = key && columnDef(key);
        if (!column || column.required) return;
        var hidden = state.columns.hidden.filter(function (item) { return item !== key; });
        if (!event.target.checked) hidden.push(key);
        state.columns = normalizeColumns({order: state.columns.order, hidden: hidden});
        saveColumns();
        paint();
    }

    function onColumnMove(event) {
        var detail = event.detail || {};
        var order = state.columns.order.slice();
        var from = order.indexOf(detail.from);
        var to = order.indexOf(detail.to);
        if (from < 0 || to < 0) return;
        order.splice(to, 0, order.splice(from, 1)[0]);
        state.columns = normalizeColumns({order: order, hidden: state.columns.hidden});
        saveColumns();
        paint();
    }

    function onColumnReset() {
        state.columns = normalizeColumns(null);
        saveColumns();
        paint();
    }

    /** 表头三态排序：同一列 降序 → 升序 → 默认；换列从降序开始。 */
    function toggleSort(key) {
        var current = state.sort && state.sort.key === key ? state.sort.dir : null;
        state.sort = current === null ? {key: key, dir: 'desc'} : current === 'desc' ? {key: key, dir: 'asc'} : null;
        paint();
    }

    function open(button) {
        close();
        state.trigger = button;
        var popover = document.createElement('div');
        popover.className = 'us-market-option-top-popover';
        popover.setAttribute('role', 'dialog');
        popover.setAttribute('aria-label', '期权前200按股票');
        document.body.appendChild(popover);
        state.popover = popover;
        // 列设置组件只发布事件、不改数据：显隐走原生 change，重排与恢复默认走自定义事件。
        popover.addEventListener('change', onColumnToggle);
        popover.addEventListener('qp-columns-move', onColumnMove);
        popover.addEventListener('qp-columns-reset', onColumnReset);
        paint();
        button.setAttribute('aria-expanded', 'true');
        window.addEventListener('resize', place);
        document.addEventListener('pointerdown', onOutside, true);
        document.addEventListener('keydown', onKey, true);
    }

    function openStock(code, anchor) {
        if (!window.StockMarketPopup) return;
        window.StockMarketPopup.open({
            code: code, name: String(code).replace(/^US\./, ''), market: 'US',
            anchoredDate: null, relativeTradeDays: 0, anchor: anchor,
        });
    }

    /** 切视图：记住选择，换成这个视图的数据（没取过就取，取到前显示读取中）。 */
    function setView(view) {
        if (view === state.view || !VIEWS.some(function (item) { return item.key === view; })) return;
        state.view = view;
        saveView(view);
        renderCount();
        paint();
        refresh(state.tradeDate);
    }

    document.addEventListener('click', function (event) {
        var sortHead = event.target.closest && event.target.closest('[data-usm-option-top-sort]');
        if (sortHead) {
            toggleSort(sortHead.getAttribute('data-usm-option-top-sort'));
            return;
        }
        var columnsToggle = event.target.closest && event.target.closest('[data-usm-option-top-columns-toggle]');
        if (columnsToggle) {
            state.columnsOpen = !state.columnsOpen;
            paint();
            return;
        }
        var tab = event.target.closest && event.target.closest('[data-usm-option-top-view]');
        if (tab) {
            setView(tab.getAttribute('data-usm-option-top-view'));
            return;
        }
        var stock = event.target.closest && event.target.closest('[data-usm-option-top-open]');
        if (stock) {
            openStock(stock.getAttribute('data-usm-option-top-open'), stock);
            return;
        }
        var button = event.target.closest && event.target.closest('[data-usm-option-top]');
        if (!button || button.disabled) return;
        if (state.popover) close(); else open(button);
    });

    /** 由核心期权面板在可见刷新时调用：实时日期每次都取（ETag 兜底），历史日期同一天同一视图只取一次。 */
    function refresh(tradeDate) {
        var day = tradeDate || '实时';
        if (day !== state.tradeDate) {
            state.tradeDate = day;
            state.rows = [];
            state.meta = null;
            state.loadedKey = null;
            close();
            renderCount();
        }
        var view = state.view;
        var key = stateKey(day, view);
        if (day !== '实时' && state.loadedKey === key) return Promise.resolve();
        if (state.inflight && state.inflight.key === key) return state.inflight.promise;
        var url = API + '?trade_date=' + encodeURIComponent(day) + '&view=' + encodeURIComponent(view);
        var promise = QP.fetchJson(url, {metrics: false}).then(function (data) {
            if (state.tradeDate !== day || state.view !== view) return;  // 迟到响应不覆盖新日期或新视图
            state.rows = (data && data.rows) || [];
            state.meta = (data && data._meta) || null;
            state.loadedKey = key;
            renderCount();
            paint();
        }).catch(function (error) {
            console.warn('[us_market] 期权前200读取失败', error);
        }).finally(function () {
            if (state.inflight && state.inflight.promise === promise) state.inflight = null;
        });
        state.inflight = {key: key, promise: promise};
        return promise;
    }

    window.UsMarketOptionTopOwners = {
        refresh: refresh,
        close: close,
        _test: {money: money, share: share, tierLabel: tierLabel, setView: setView, state: state, place: place,
            fitWidth: fitWidth},
    };
})();
