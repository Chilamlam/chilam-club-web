/* 核心期权：左侧题材热力图 + 右侧「核心期权 / 成分股 / 盘前一览」小 Tab（2026-10-07）。
 *
 * 方向、每格取值与共振标记与主线跟踪的「主线地图」同一套（us_stock/theme_tracker/radar.py）：
 * 每格 = 方向成员当天平均涨幅减去全市场流动股涨幅中位数，±0.5/1.5/3/5% 分档红绿；
 * 共振 = 平均跑赢 ≥3% 且六成以上成员跑赢 2%，集体下跌反向。最近 20 个交易日来自主线跟踪的日表，
 * 今天一列由实时进程按批计算。点方向名看今天的成分股，点任一格看那一天的成分股。
 * 方案与接口约定：docs/需求&专项/__归档_需求&专项/P0-美股期权热门聚焦/方案-题材热力图-CC.md。
 *
 * 本模块只管热力图、小 Tab 切换与成分股表；核心期权表本身仍归 core_options_panel.js。
 * 宿主（核心期权面板）在切日、实时门铃时调用 setTradeDate / refresh；主表每画一帧（实时批次或回放分钟）调用
 * syncCursor：「5分 15分」列跟着更新（方案-CC.md 第二十二节 22.3 / 22.6）；回放游标变了还按游标重取热力图，
 * 今天一列（今均收、格子颜色、涨幅最大 / 最小成员）与停在今天的成分股都只用不晚于游标的数据，取不到显示「—」，
 * 回放期间实时门铃不刷新热力图（方案-CC.md 第二十四节）。
 */
(function (root) {
    'use strict';

    var HEATMAP_API = '/api/us_market/theme_heatmap';
    var MEMBERS_API = '/api/us_market/theme_members';
    var PULSE_API = '/api/us_market/theme_pulse';
    /**
     * 分钟级集体异动阈值（2026-10-08 方案第二十二节 22.3 / 22.6）：「当日」版面「5分 15分」列两个数各自判断、各自闪背景。
     * 红 / 绿档约为 10-07 常规盘全部方向 × 分钟的 98 分位（5 分钟 ±0.4%、15 分钟 ±0.8%）；
     * 紫 / 深绿档取红 / 绿档的 2 倍（5 分钟 ±0.8%、15 分钟 ±1.6%）。变化由写入任务每轮算好落表，这里只比阈值。
     */
    var PULSE_THRESHOLDS = {d5: 0.004, d15: 0.008};
    var PULSE_STRONG_THRESHOLDS = {d5: 0.008, d15: 0.016};
    /** 分档与主线地图一致：|x| < 0.5% 为平，之后 0.5/1.5/3/5% 四档。 */
    var BUCKETS = [0.005, 0.015, 0.03, 0.05];
    var TIER_LABELS = {main: '一级主线', branch: '二级主线', emerging: '新启动', fading: '退潮',
        weak: '持续承压', watch: '观察'};
    /**
     * 最右一列可切换（2026-10-07 用户定）：「20日」= 20 日累计强度；「今均收」= 最后一列那天方向成员的平均涨幅，
     * 实时日期盘前是盘前涨幅、开盘后是盘中涨幅、收盘后停在收盘；历史日期是那天收盘。盘后、夜盘不算。
     */
    var VALUE_MODES = {s20: '20日', today: '今均收'};
    var VALUE_MODE_KEY = 'us-market-core-heatmap-value-mode';
    var SESSION_TIPS = {pre: '盘前平均涨幅（相对前收）', regular: '盘中平均涨幅（收盘后停在收盘）',
        close: '收盘平均涨幅'};

    function loadValueMode() {
        try {
            return root.localStorage && root.localStorage.getItem(VALUE_MODE_KEY) === 'today' ? 'today' : 's20';
        } catch (_) {
            return 's20';
        }
    }

    function saveValueMode(mode) {
        try {
            if (root.localStorage) root.localStorage.setItem(VALUE_MODE_KEY, mode);
        } catch (_) { /* 无痕窗口等场景存不了，只影响下次打开的默认值 */ }
    }

    /**
     * 版面切换（2026-10-07 用户定）：「近20日」= 完整 20 日热力图；「当日」= 只留最后 5 天的格子，最右固定为今均收，
     * 再跟两列：该方向当天涨幅最大、最小的成员（只看计入强度的成员）及其涨幅，涨幅与今均收同一时段
     * （盘前为盘前涨幅、盘中为盘中涨幅、其他时段停在常规盘收盘），给右侧核心期权和 T 形看板让出宽度。
     */
    var LAYOUTS = {range: '近20日', day: '当日'};
    var LAYOUT_KEY = 'us-market-core-heatmap-layout';
    var DAY_LAYOUT_DAYS = 5;

    function loadLayout() {
        try {
            return root.localStorage && root.localStorage.getItem(LAYOUT_KEY) === 'day' ? 'day' : 'range';
        } catch (_) {
            return 'range';
        }
    }

    var HEATMAP_OPEN_KEY = 'us-market-core-heatmap-open-v1';

    /** 热力图展开 / 收起的记忆（2026-10-07）：默认展开；存储不可用时按展开。 */
    function loadHeatmapOpen() {
        try {
            return !(root.localStorage && root.localStorage.getItem(HEATMAP_OPEN_KEY) === '0');
        } catch (_) {
            return true;
        }
    }

    function saveHeatmapOpen(open) {
        try {
            if (root.localStorage) root.localStorage.setItem(HEATMAP_OPEN_KEY, open ? '1' : '0');
        } catch (_) { /* 存不了只影响下次打开的默认值 */ }
    }

    function saveLayout(layout) {
        try {
            if (root.localStorage) root.localStorage.setItem(LAYOUT_KEY, layout);
        } catch (_) { /* 存不了只影响下次打开的默认值 */ }
    }

    /**
     * 首尾股只显示代码（名称在悬停说明里，2026-10-07 用户要求省空间），代码按焦点池档位上色：A 档酒红、B 档橙、其余在池（补位、手工）蓝、池外深灰（2026-10-07 用户定）。
     * 回放时取不到（游标时刻没有快照，或方向成员核对不上）显示「—」，不拿收盘值补。
     */
    function extremeCell(item, kind, replay) {
        if (!item) {
            return replay ? '<td class="ext" title="回放：游标时刻取不到这个方向成员的当时涨幅">—</td>'
                : '<td class="ext"></td>';
        }
        var source = item.focus_source;
        var tone = item.focus_tier === 'A' ? 'a' : item.focus_tier === 'B' ? 'b'
            : source && source !== 'reference' ? 'x' : 'out';
        var value = num(item.pct);
        var tip = (kind === 'top' ? '当天涨幅最大：' : '当天涨幅最小：') + item.ticker + ' ' + (item.name || '')
            + ' ' + pct(value, 2) + '（与今均收同一时段：盘前为盘前涨幅，盘中为盘中涨幅，其他时段为常规盘收盘）';
        return '<td class="ext" title="' + esc(tip) + '"><span class="tk ' + tone + '">' + esc(item.ticker)
            + '</span><span class="pc '
            + (value > 0 ? 'up' : value < 0 ? 'down' : '') + '">' + esc(pct(value, 1)) + '</span></td>';
    }

    /** 单个数的闪烁档：'up' 红 / 'up2' 紫 / 'down' 绿 / 'down2' 深绿 / null（没过阈值或没数）。field 为 d5 或 d15。 */
    function pulseTier(value, field) {
        var n = num(value);
        if (n === null || Math.abs(n) < PULSE_THRESHOLDS[field]) return null;
        var strong = Math.abs(n) >= PULSE_STRONG_THRESHOLDS[field];
        return n > 0 ? (strong ? 'up2' : 'up') : (strong ? 'down2' : 'down');
    }

    /** 「5分 15分」列内容：两个数各带正负号、两位小数，空格隔开；达到阈值的那个数带闪烁档类名。 */
    function pulseCellHtml(item) {
        var part = function (field) {
            var value = num(item && item[field]);
            var tier = pulseTier(value, field);
            return '<span class="pv' + (tier ? ' is-pulse p-' + tier : '') + (value > 0 ? ' up' : value < 0 ? ' down' : '')
                + '">' + esc(pct(value, 2)) + '</span>';
        };
        return part('d5') + ' ' + part('d15');
    }

    var PULSE_RULE_TIP = '闪烁阈值：5 分钟 ±' + (PULSE_THRESHOLDS.d5 * 100).toFixed(1) + '% 红/绿、±'
        + (PULSE_STRONG_THRESHOLDS.d5 * 100).toFixed(1) + '% 紫/深绿；15 分钟 ±' + (PULSE_THRESHOLDS.d15 * 100).toFixed(1)
        + '% 红/绿、±' + (PULSE_STRONG_THRESHOLDS.d15 * 100).toFixed(1) + '% 紫/深绿';

    /** 方向（悬停说明的「集体拉升 / 下杀」标签用）：'up' / 'down' / null（没过阈值或没数）。 */
    function pulseDirection(item) {
        var d5 = num(item && item.d5);
        var d15 = num(item && item.d15);
        if (d5 !== null && Math.abs(d5) >= PULSE_THRESHOLDS.d5) return d5 > 0 ? 'up' : 'down';
        if (d15 !== null && Math.abs(d15) >= PULSE_THRESHOLDS.d15) return d15 > 0 ? 'up' : 'down';
        return null;
    }

    /** 悬停说明里追加的一段：「5 分钟 +0.44% · 15 分钟 +0.69%（集体拉升）」；两档都没数返回空串。 */
    function pulseTip(item) {
        var d5 = num(item && item.d5);
        var d15 = num(item && item.d15);
        if (d5 === null && d15 === null) return '';
        var dir = pulseDirection(item);
        return '5 分钟 ' + pct(d5, 2) + ' · 15 分钟 ' + pct(d15, 2)
            + (dir === 'up' ? '（集体拉升）' : dir === 'down' ? '（集体下杀）' : '');
    }

    function color(name) { return root.QP && typeof root.QP.c === 'function' ? root.QP.c(name) : ''; }

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch];
        });
    }

    function num(value) {
        if (value === null || value === undefined || value === '') return null;
        var number = Number(value);
        return Number.isFinite(number) ? number : null;
    }

    function pct(value, digits) {
        var number = num(value);
        if (number === null) return '—';
        return (number > 0 ? '+' : '') + (number * 100).toFixed(digits == null ? 1 : digits) + '%';
    }

    function shortDay(iso) {
        var text = String(iso || '');
        return text.length >= 10 ? Number(text.slice(5, 7)) + '/' + Number(text.slice(8, 10)) : text;
    }

    /** 分档类名与主线地图一致：c-0 平、c-u1..4 跑赢、c-d1..4 跑输、c-na 无数据。 */
    function bucket(x) {
        var value = num(x);
        if (value === null) return 'c-na';
        var size = Math.abs(value);
        if (size < BUCKETS[0]) return 'c-0';
        var level = size < BUCKETS[1] ? 1 : size < BUCKETS[2] ? 2 : size < BUCKETS[3] ? 3 : 4;
        return (value > 0 ? 'c-u' : 'c-d') + level;
    }

    /** 颜色与主线跟踪的主线地图同一套柔和红绿，登记在体系色板（HEAT_*），由 JS 注入 CSS 变量。 */
    function applyPalette(element) {
        if (!element) return;
        var map = {
            '--usm-map-up1': 'HEAT_UP_1', '--usm-map-up2': 'HEAT_UP_2', '--usm-map-up3': 'HEAT_UP_3',
            '--usm-map-up4': 'HEAT_UP_4', '--usm-map-dn1': 'HEAT_DN_1', '--usm-map-dn2': 'HEAT_DN_2',
            '--usm-map-dn3': 'HEAT_DN_3', '--usm-map-dn4': 'HEAT_DN_4', '--usm-map-nil': 'HEAT_FLAT',
            '--usm-map-accent': 'HEAT_ACCENT', '--usm-map-amber': 'HEAT_AMBER',
            '--usm-map-surface': 'WHITE', '--usm-map-muted': 'GREY_HEAVY', '--usm-map-line': 'GREY_1',
            '--usm-map-up': 'RED_HEAVY', '--usm-map-down': 'GREEN_HEAVY',
            // 「5分 15分」闪烁底色（22.6，10-08 用户看效果后改）：同一色系在淡、深两档之间慢慢来回，
            // 两档都够浅，文字固定黑色，任何时刻都看得清。
            '--usm-pulse-up-lo': 'RED_0', '--usm-pulse-up-hi': 'RED_3',
            '--usm-pulse-up2-lo': 'PURPLE_1', '--usm-pulse-up2-hi': 'PURPLE_4',
            '--usm-pulse-dn-lo': 'GREEN_0', '--usm-pulse-dn-hi': 'GREEN_3',
            '--usm-pulse-dn2-lo': 'GREEN_2', '--usm-pulse-dn2-hi': 'GREEN_6',
            '--usm-pulse-ink': 'BLACK',
            // 方向名左边的焦点池档位只数：A 酒红、B 橙、补位蓝（2026-10-07 用户定）。
            '--usm-map-cnt-a': 'RED_WINE_DARK', '--usm-map-cnt-b': 'ORANGE_HEAVY', '--usm-map-cnt-extra': 'BLUE_HEAVY',
            // 主表点开某只股票时，它所属方向那一行的底色（2026-10-08 用户定：淡蓝，不盖红绿方块）。
            '--usm-map-stock-theme': 'BLUE_0',
        };
        Object.keys(map).forEach(function (key) {
            var value = color(map[key]);
            if (value) element.style.setProperty(key, value);
        });
    }

    /** 方向里焦点池 A档-B档-补位的只数；方向里没有焦点池股票就留空。 */
    function focusCountCell(counts) {
        if (!counts) return '<td class="cnt"></td>';
        var title = '焦点池：A档 ' + counts.a + ' 只、B档 ' + counts.b + ' 只、补位 ' + counts.extra + ' 只';
        // 三个数字各占固定宽度，0 只留空位不写数字，上下行对齐（2026-10-07 用户定）。
        var slot = function (cls, value) {
            return '<span class="' + cls + '">' + (Number(value) > 0 ? esc(value) : '') + '</span>';
        };
        return '<td class="cnt" title="' + esc(title) + '">' + slot('a', counts.a) + '-'
            + slot('b', counts.b) + '-' + slot('x', counts.extra) + '</td>';
    }

    /** 结构照搬主线跟踪 report_template.html 的 renderMap（表头日期、大类行、层级标记、20 日列、图例）。 */
    function valueCell(theme, mode, sessionTip) {
        if (mode === 'today') {
            var mean = num(theme.today && theme.today.mean_pct);
            return '<td class="val ' + (mean > 0 ? 'up' : mean < 0 ? 'down' : '') + '" title="'
                + esc(theme.name + ' · ' + sessionTip) + '">'
                + esc(pct(mean, 1)) + '</td>';
        }
        var s20 = num(theme.s20);
        return '<td class="val ' + (s20 > 0 ? 'up' : s20 < 0 ? 'down' : '') + '">' + esc(pct(s20, 0)) + '</td>';
    }

    /**
     * 标题行接「QQQ x% · SPY x%」，涨红跌绿；盘前取盘前涨幅，盘中、收盘后与历史日取常规时段涨幅
     * （实时日期由美股实时服务每轮顺带采集）。读模型拿不到时写「—」，悬停说明原因。
     */
    function benchmarkHtml(benchmarks) {
        if (!Array.isArray(benchmarks) || !benchmarks.length) return '';
        return benchmarks.map(function (item) {
            var value = num(item.pct);
            var cls = value === null ? 'bm' : value > 0 ? 'bm up' : value < 0 ? 'bm down' : 'bm';
            return ' · <span class="' + cls + '"' + (value === null && item.note ? ' title="' + esc(item.note) + '"' : '')
                + '>' + esc(item.ticker) + ' ' + esc(pct(value, 2)) + '</span>';
        }).join('');
    }

    /** 回放标题：「回放 10:09:58 · 大盘中位数 -1.06%」；游标时刻没有轮次时写明取不到。 */
    function replayLabel(data) {
        if (!data.as_of_et) return '回放 ' + shortDay(data.trade_date) + ' · 游标时刻没有方向强度';
        return '回放 ' + shortDay(data.trade_date) + ' ' + data.as_of_et + (data.session === 'pre' ? ' 盘前' : '')
            + ' · 大盘中位数 ' + pct(data.market && data.market.median_pct, 2);
    }

    function heatmapHtml(data, selected, valueMode, layout) {
        var dayLayout = layout === 'day';
        var mode = dayLayout || valueMode === 'today' ? 'today' : 's20';
        var replay = Boolean(data && data.replay);
        var session = (data && data.session) || 'close';
        var sessionTip = replay
            ? (data.as_of_et ? (SESSION_TIPS[session] || '') + ' · 回放：取不晚于游标的一轮（' + data.as_of_et + '）'
                : '回放：游标时刻没有方向强度')
            : (SESSION_TIPS[session] || SESSION_TIPS.close);
        var dates = (data && data.dates) || [];
        if (dayLayout) dates = dates.slice(-DAY_LAYOUT_DAYS);
        var themes = (data && data.themes) || [];
        if (!themes.length || !dates.length) {
            return '<div class="usm-theme-heatmap-empty">暂无热力图数据</div>';
        }
        var familyNames = {};
        ((data && data.families) || []).forEach(function (item) { familyNames[item.key] = item.name; });
        var last = dates.length - 1;
        var head = '<tr><td class="cnt"></td><td></td>' + dates.map(function (day, index) {
            // 只标第 1、6、11、16 个和最后一个日期，写成“月/日”；日期文字不撑宽格子。
            // 当日版面格子收窄后 5 个日期会重叠，只标第一天和今天（2026-10-07 用户定）。
            var show = dayLayout ? (index === 0 || index === last)
                : (index % 5 === 0 && last - index >= 3) || index === last;
            var text = index === last && data.live ? '今' : shortDay(day);
            return '<td class="dl' + (index === last ? ' last' : '') + '">'
                + (show ? '<span>' + esc(text) + '</span>' : '') + '</td>';
        }).join('') + (dayLayout
            ? '<td class="vh" title="' + esc(sessionTip) + '">' + VALUE_MODES.today + '</td>'
                + '<td class="eh ph" title="' + esc(PULSE_RULE_TIP) + '">5分 15分</td>'
                + '<td class="eh">涨幅最大</td><td class="eh">涨幅最小</td>'
            : '<td class="vh"><button type="button" data-usm-heat-value-toggle title="'
                + esc(mode === 'today' ? sessionTip + ' · 点击切回 20 日强度'
                    : '20 日累计强度 · 点击切到今天的平均涨幅') + '">' + VALUE_MODES[mode] + '</button></td>')
            + '</tr>';
        var family = null;
        var body = themes.map(function (theme) {
            var rows = '';
            if (theme.family !== family) {
                family = theme.family;
                rows += '<tr><td class="fam" colspan="' + (dates.length + (dayLayout ? 6 : 3)) + '">'
                    + esc(familyNames[family] || family || '') + '</td></tr>';
            }
            var byDay = {};
            (theme.cells || []).forEach(function (cell) { byDay[cell.d] = cell; });
            var key = esc(theme.key);
            var picked = selected && selected.theme === theme.key;
            // 整行可点（2026-10-07 用户定）：点日期方块看那一天，点方向名、首尾股、数值等非方块区域都看今天的成分股。
            rows += '<tr data-usm-heat-theme="' + key + '" data-usm-heat-name="' + esc(theme.name) + '"'
                + (picked ? ' class="is-picked"' : '') + '>'
                + focusCountCell(theme.focus_counts)
                + '<td class="lbl">'
                // 方向名限宽 7em、超出省略（2026-10-07 用户定，两种版面都适用），悬停说明开头写全名。
                + '<button type="button" data-usm-heat-theme="' + key + '" title="'
                + esc(theme.name + ' · ' + (theme.tier_label || TIER_LABELS[theme.tier] || '')
                    + (theme.state_label ? ' · ' + theme.state_label : '') + ' · 点开看成分股') + '">'
                + '<i class="mk ' + esc(theme.tier || 'watch') + '"></i><span class="nm">' + esc(theme.name)
                + '</span></button></td>';
            rows += dates.map(function (day) {
                var cell = byDay[day];
                var cls = 'cell ' + bucket(cell && cell.x) + (cell && cell.ru ? ' ru' : '')
                    + (cell && cell.rd ? ' rd' : '') + (picked && selected.date === day ? ' is-selected' : '');
                if (!cell || num(cell.x) === null) return '<td class="' + cls + '"></td>';
                var tip = shortDay(day) + ' ' + theme.name + '：跑赢大盘 ' + pct(cell.x)
                    + (cell.ru ? ' · 板块共振' : '') + (cell.rd ? ' · 集体下跌' : '') + '（点开看当天成分股）';
                return '<td class="' + cls + '" data-usm-heat-theme="' + key + '" data-usm-heat-date="'
                    + esc(day) + '" title="' + esc(tip) + '"></td>';
            }).join('');
            rows += valueCell(theme, mode, sessionTip);
            if (dayLayout) {
                var extremes = theme.extremes || {};
                // 「5分 15分」紧跟今均收（22.6）：内容与闪烁由 refreshPulse → _applyPulse 填，这里先放「— —」。
                rows += '<td class="pulse" data-usm-heat-pulse="' + key + '">' + pulseCellHtml(null) + '</td>'
                    + extremeCell(extremes.top, 'top', replay) + extremeCell(extremes.bottom, 'bottom', replay);
            }
            rows += '</tr>';
            return rows;
        }).join('');
        var market = (data && data.market) || {};
        var layoutTabs = '<div class="qp-card-tabs usm-map-layout" role="tablist" aria-label="热力图版面">'
            + Object.keys(LAYOUTS).map(function (key) {
                var active = (dayLayout ? 'day' : 'range') === key;
                return '<button type="button" class="qp-card-tab' + (active ? ' active' : '') + '" role="tab"'
                    + ' aria-selected="' + active + '" aria-controls="usm-theme-heatmap-grid"'
                    + ' data-usm-heat-layout="' + key + '">' + LAYOUTS[key] + '</button>';
            }).join('') + '</div>';
        return '<div class="usm-map-head"><strong>题材热力图</strong>'
            + '<button type="button" class="qp-help-toggle" data-qp-help="us-core-theme-heatmap-info"'
            + ' data-qp-help-width="420" aria-label="题材热力图说明">?</button>' + layoutTabs
            + '<small>' + (replay ? esc(replayLabel(data))
                : data.live ? (session === 'pre' ? '盘前' : '实时') + ' · 大盘中位数 '
                + esc(pct(market.median_pct, 2))
                : esc(shortDay(data.trade_date)))
            + benchmarkHtml(data.benchmarks) + '</small></div>'
            + '<div id="usm-theme-heatmap-grid" class="usm-map-scroll" role="tabpanel"><table><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>'
            + '<div class="usm-map-legend"><span>跑输 <span class="sw"><i class="c-d4"></i><i class="c-d3"></i>'
            + '<i class="c-d2"></i><i class="c-d1"></i><i class="c-0"></i><i class="c-u1"></i><i class="c-u2"></i>'
            + '<i class="c-u3"></i><i class="c-u4"></i></span> 跑赢（±0.5/1.5/3/5%）</span>'
            + '<span><span class="sw"><i class="cell c-u3 ru"></i></span> 共振</span>'
            + '<span><span class="sw"><i class="cell c-d3 rd"></i></span> 集体下跌</span>'
            + (dayLayout ? '<span title="' + esc(PULSE_RULE_TIP) + '"><span class="pv is-pulse p-up up">+0.44%</span>'
                + ' 5分 / 15分 涨幅异动闪烁</span>' : '')
            + '<span><i class="mk main"></i> 一级 <i class="mk branch"></i> 二级 <i class="mk emerging"></i> 新启动 '
            + '<i class="mk fading"></i> 退潮 <i class="mk weak"></i> 承压</span>'
            + '<span>方向名左边 <b class="cnt-a">A</b>-<b class="cnt-b">B</b>-<b class="cnt-x">补</b>：焦点池各档只数</span></div>';
    }

    /**
     * 成分股小 Tab 与核心期权主表完全对齐（2026-10-07 用户要求）：标题栏用公共 PanelHeader（紫色标题 + 日期），
     * 下面一行是与主表共用的「列设置」「列展示」（由核心期权面板渲染，改一处两张表一起变），表格的列、渲染、
     * 行整理都取自核心期权面板（options.memberTable），没有期权数据的股票期权列留空。
     * 行上带 data-stock-code / data-stock-name：左键点行、右键股票名由核心期权面板的根节点委托处理，与主表一致。
     */
    class CoreThemeBoard {
        constructor(scope, options) {
            this.scope = scope;
            this.options = options || {};
            this.heatmapHost = scope && scope.querySelector('[data-usm-theme-heatmap]');
            this.heatmapWrap = scope && scope.querySelector('[data-usm-theme-heatmap-wrap]');
            this.membersHost = scope && scope.querySelector('[data-usm-theme-members]');
            this.data = null;
            this.members = null;
            this.selected = null;
            this.view = 'options';
            this.heatmapRequest = 0;
            this.membersRequest = 0;
            this.pulse = null;
            this.pulseRequest = 0;
            this.asOf = null;
            this.memberRenderer = null;
            this._memberStyleBase = null;
            this.valueMode = loadValueMode();
            this.layout = loadLayout();
            this._onClick = this._handleClick.bind(this);
            if (scope) scope.addEventListener('click', this._onClick);
            applyPalette(this.heatmapHost);
            this._applyHeatmapOpen(loadHeatmapOpen());
            this._registerHelp();
            // 热力图吸顶（2026-10-07 用户要求，同主线跟踪的主线地图）：页面下滑时顶在全站吸顶区下方，
            // 右侧核心期权 / 成分股继续滚动。偏移量 = 吸顶区高度，窗口或吸顶区尺寸变化时重算。
            this._onResize = this._syncSticky.bind(this);
            root.addEventListener('resize', this._onResize);
            var header = root.document && root.document.querySelector('.tab-header');
            if (header && typeof root.ResizeObserver === 'function') {
                this._headerObserver = new root.ResizeObserver(this._onResize);
                this._headerObserver.observe(header);
            }
            this._syncSticky();
        }

        /** 吸顶偏移与可用高度都按页面缩放前的 CSS 像素算（站点按 67%～75% 缩放使用）。 */
        _syncSticky() {
            if (!this.heatmapHost || !root.document) return;
            var header = root.document.querySelector('.tab-header');
            var zoom = parseFloat(root.document.documentElement.style.zoom) || 1;
            var top = (header ? header.offsetHeight : 0) + 8;
            var available = Math.max(240, Math.floor((root.innerHeight || 800) / zoom - top - 12));
            // 吸顶在外壳上（圆钮与热力图一起吸顶），变量写外壳，热力图继承可用高度。
            var sticky = this.heatmapWrap || this.heatmapHost;
            sticky.style.setProperty('--usm-heatmap-sticky-top', top + 'px');
            sticky.style.setProperty('--usm-heatmap-max-height', available + 'px');
        }

        /** 热力图展开 / 收起：收起后外壳只剩「热」字圆钮，右侧两张表占满宽度。 */
        _applyHeatmapOpen(open) {
            this.heatmapOpen = open;
            if (!this.heatmapWrap) return;
            this.heatmapWrap.classList.toggle('is-collapsed', !open);
            var button = this.heatmapWrap.querySelector('[data-usm-heatmap-toggle]');
            if (!button) return;
            button.classList.toggle('active', open);
            button.setAttribute('aria-expanded', open ? 'true' : 'false');
            button.title = open ? '收起题材热力图' : '展开题材热力图';
        }

        _registerHelp() {
            if (!root.HelpPopover || typeof root.HelpPopover.register !== 'function') return;
            root.HelpPopover.register('us-core-theme-heatmap-info',
                '<div class="qp-help-title">题材热力图</div>'
                + '<div class="qp-help-intro">每格是这个方向当天跑赢大盘多少，和主线跟踪同一套方向。</div>'
                + '<div class="qp-help-list">'
                + '<div class="qp-help-item"><span class="qp-help-key">每格</span><span class="qp-help-desc">这个方向当天比大盘强多少，涨红跌绿。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">白点 / 空心圈</span><span class="qp-help-desc">白点是方向里大部分股一起强（共振），空心圈是一起弱。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">最后一列</span><span class="qp-help-desc">今天盘中实时的强弱，历史日是收盘。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">5分 15分</span><span class="qp-help-desc">方向最近 5 分钟、15 分钟涨了多少，突然动起来会闪。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">20日 / 今均收</span><span class="qp-help-desc">点表头切换：近 20 天累计强度，或今天方向成员的平均涨幅。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">近20日 / 当日</span><span class="qp-help-desc">切换版面，当日只看最近 5 天和今天涨得最多最少的成员。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">点击</span><span class="qp-help-desc">点日期方块看那天的成分股，点这一行看今天的成分股。</span></div>'
                + '</div>');
        }

        /** 切日只清状态，不取数；工作区可见时由宿主调用 ensureLoaded（不在后台白拉热力图）。 */
        setTradeDate(tradeDate) {
            if (tradeDate === this.tradeDate) return;
            this.tradeDate = tradeDate;
            this.data = null;
            this.selected = null;
            this.members = null;
            this.heatmapRequest += 1;
            this.membersRequest += 1;
            this.pulse = null;
            this.pulseRequest += 1;
            this.asOf = null;
            this._loading = null;
            if (this.heatmapHost) this.heatmapHost.innerHTML = '';
            this._paintMembers();
        }

        ensureLoaded() {
            if (this.data || this._loading) return this._loading || Promise.resolve();
            this._loading = this.refreshHeatmap().finally(function () { this._loading = null; }.bind(this));
            return this._loading;
        }

        /** 实时门铃：热力图与（停在今天的）成分股表跟着刷新；历史日期、回放游标期间不自动刷新。 */
        refresh(isRealtime) {
            if (!isRealtime || this.asOf) return Promise.resolve();
            var jobs = [this.refreshHeatmap()];
            if (this.view === 'members' && this.selected && this.selected.live) jobs.push(this.refreshMembers());
            return Promise.all(jobs);
        }

        refreshHeatmap() {
            if (!this.heatmapHost || !root.QP || typeof root.QP.fetchJson !== 'function') return Promise.resolve();
            var requestId = ++this.heatmapRequest;
            var params = {trade_date: this.tradeDate || '实时'};
            if (this.asOf) params.as_of = this.asOf;
            var url = HEATMAP_API + '?' + new URLSearchParams(params).toString();
            return root.QP.fetchJson(url, {metrics: false}).then(function (data) {
                if (requestId !== this.heatmapRequest) return;
                this.data = data || null;
                this._paintHeatmap();
            }.bind(this)).catch(function (error) {
                if (requestId !== this.heatmapRequest) return;
                console.warn('[us_market] 题材热力图读取失败', error);
                if (!this.data) this.heatmapHost.innerHTML = '<div class="usm-theme-heatmap-empty">题材热力图暂不可用</div>';
            }.bind(this));
        }

        /**
         * 主表每画一帧调用（宿主唯一挂点，不另起轮询）：context 同 refreshPulse。「5分 15分」列照常更新；
         * 回放游标变了（含进出回放）就按新游标重取热力图，停在今天的成分股也换到新游标（方案-CC.md 第二十四节）。
         */
        syncCursor(context) {
            var asOf = (context && context.asOf) || null;
            var jobs = [this.refreshPulse(context)];
            if (asOf !== this.asOf) {
                this.asOf = asOf;
                if (this.data || this._loading) jobs.push(this.refreshHeatmap());
                var picked = this.selected;
                if (picked && (picked.asOf || picked.live || (asOf && this._isLastDay(picked.date)))) {
                    picked.asOf = asOf && this._isLastDay(picked.date) ? asOf : null;
                    if (this.view === 'members') jobs.push(this.refreshMembers());
                }
            }
            return Promise.all(jobs);
        }

        _isLastDay(day) {
            var dates = (this.data && this.data.dates) || [];
            return Boolean(day) && day === dates[dates.length - 1];
        }

        /**
         * 闪圈取数：context = {tradeDate: '实时'} 跟实时最新一轮；{tradeDate: 'YYYY-MM-DD', asOf: 游标分钟} 跟回放；
         * null 表示历史日期且无游标，清掉闪圈。只更新最后一列的圈，不重画热力图。
         */
        refreshPulse(context) {
            var requestId = ++this.pulseRequest;
            if (!context || !root.QP || typeof root.QP.fetchJson !== 'function') {
                this.pulse = null;
                this._applyPulse();
                return Promise.resolve();
            }
            var params = {trade_date: context.tradeDate || '实时'};
            if (context.asOf) params.as_of = context.asOf;
            var url = PULSE_API + '?' + new URLSearchParams(params).toString();
            return root.QP.fetchJson(url, {metrics: false}).then(function (data) {
                if (requestId !== this.pulseRequest || data === root.QP.NOT_MODIFIED) return;
                this.pulse = data || null;
                this._applyPulse();
            }.bind(this)).catch(function (error) {
                if (requestId !== this.pulseRequest) return;
                console.warn('[us_market] 题材分钟异动读取失败', error);
                this.pulse = null;
                this._applyPulse();
            }.bind(this));
        }

        /** 按当前数据填「5分 15分」列并设闪烁档；闪圈日期不是热力图最后一列时整列「—」。 */
        _applyPulse() {
            if (!this.heatmapHost) return;
            var dates = (this.data && this.data.dates) || [];
            var pulse = this.pulse;
            var themes = pulse && pulse.trade_date === dates[dates.length - 1] ? (pulse.themes || {}) : {};
            this.heatmapHost.querySelectorAll('td[data-usm-heat-pulse]').forEach(function (cell) {
                var item = themes[cell.getAttribute('data-usm-heat-pulse')];
                cell.innerHTML = pulseCellHtml(item);
                var tip = pulseTip(item);
                cell.setAttribute('title', (tip ? tip + ' · ' : '') + PULSE_RULE_TIP);
            });
        }

        refreshMembers() {
            if (!this.selected || !root.QP || typeof root.QP.fetchJson !== 'function') return Promise.resolve();
            var requestId = ++this.membersRequest;
            var picked = this.selected;
            var params = {theme: picked.theme, trade_date: picked.live && !picked.asOf ? '实时' : picked.date};
            if (picked.asOf) params.as_of = picked.asOf;
            var url = MEMBERS_API + '?' + new URLSearchParams(params).toString();
            return root.QP.fetchJson(url, {metrics: false}).then(function (data) {
                if (requestId !== this.membersRequest) return;
                this.members = data || null;
                this._paintMembers();
            }.bind(this)).catch(function (error) {
                if (requestId !== this.membersRequest) return;
                console.warn('[us_market] 成分股读取失败', error);
                this.members = {rows: [], _error: true};
                this._paintMembers();
            }.bind(this));
        }

        /** 选中方向与日期；date 为空表示热力图最后一列（实时日期即今天盘中）。 */
        select(themeKey, date) {
            var dates = (this.data && this.data.dates) || [];
            var lastDay = dates[dates.length - 1] || null;
            var day = date || lastDay;
            this.selected = {theme: themeKey, date: day,
                live: Boolean(this.data && this.data.live && day === lastDay),
                // 回放时点开今天那一格：成分股按同一游标取当时涨幅（期权列为空）
                asOf: this.asOf && day === lastDay ? this.asOf : null};
            this.members = null;
            this._paintHeatmap();
            this.switchView('members');
            this._paintMembers();
            return this.refreshMembers();
        }

        switchView(view) {
            this.view = view === 'members' || view === 'overview' ? view : 'options';
            if (!this.scope) return;
            this.scope.querySelectorAll('[data-usm-core-view]').forEach(function (tab) {
                var active = tab.getAttribute('data-usm-core-view') === this.view;
                tab.classList.toggle('active', active);
                tab.setAttribute('aria-selected', active ? 'true' : 'false');
            }, this);
            this.scope.querySelectorAll('[data-usm-core-view-panel]').forEach(function (panel) {
                panel.hidden = panel.getAttribute('data-usm-core-view-panel') !== this.view;
            }, this);
            // 「盘前一览」由核心期权面板持有（表格复用主表配置），切过去时由宿主取数并画表。
            if (typeof this.options.onViewChange === 'function') this.options.onViewChange(this.view);
        }

        _themeName(key) {
            var theme = ((this.data && this.data.themes) || []).find(function (item) { return item.key === key; });
            return theme ? theme.name : key;
        }

        _paintHeatmap() {
            if (!this.heatmapHost) return;
            this.heatmapHost.innerHTML = heatmapHtml(this.data, this.selected, this.valueMode, this.layout);
            this.heatmapHost.classList.toggle('is-day-layout', this.layout === 'day');
            if (root.HelpPopover && typeof root.HelpPopover.bind === 'function') root.HelpPopover.bind(this.heatmapHost);
            this._applyStockThemes(false);
            this._applyPulse();
        }

        /**
         * 主表或成分股表点开某只股票时，把它所属的方向行（按「概念」列的方向名对热力图方向名）标成淡蓝底，
         * 方便一眼找到今天的平均涨幅（2026-10-08 用户定）；底色只盖方向名、只数与右侧数值格，不盖红绿方块。
         * 传空数组清除。重画热力图后自动重新标上；目标行不在热力图可视范围内时滚到能看见。
         */
        focusStockThemes(names) {
            this._stockThemes = (names || []).map(function (name) { return String(name || '').trim(); })
                .filter(Boolean);
            this._applyStockThemes(true);
        }

        _applyStockThemes(reveal) {
            if (!this.heatmapHost) return;
            var names = this._stockThemes || [];
            var first = null;
            this.heatmapHost.querySelectorAll('tr[data-usm-heat-name]').forEach(function (row) {
                var on = names.indexOf(row.getAttribute('data-usm-heat-name')) >= 0;
                row.classList.toggle('is-stock-theme', on);
                if (on && !first) first = row;
            });
            // 热力图自身是纵向滚动容器（吸顶后限高）；目标行在可视区外时滚到容器上部三分之一处。
            var scroller = this.heatmapHost;
            if (!reveal || !first || typeof first.getBoundingClientRect !== 'function') return;
            var box = scroller.getBoundingClientRect();
            var rect = first.getBoundingClientRect();
            if (rect.top < box.top || rect.bottom > box.bottom) {
                scroller.scrollTop = Math.max(0, scroller.scrollTop + rect.top - box.top - box.height / 3);
            }
        }

        _paintMembers() {
            if (!this.membersHost) return;
            if (!this.selected) {
                this.membersHost.innerHTML = '<div class="usm-theme-members-empty">在左侧热力图点一个方向（或某一天的格子），这里列出它的成分股。</div>';
                return;
            }
            var data = this.members;
            var body = !data ? '<div class="usm-theme-members-empty">读取中…</div>'
                : data._error ? '<div class="usm-theme-members-empty">成分股暂不可用</div>' : '';
            this.membersHost.innerHTML = '<div class="us-market-realtime-title-row" data-usm-members-title></div>'
                + '<div class="us-market-hot-options-config-row us-market-hot-options-display-row"'
                + ' aria-label="成分股列展示"><div data-usm-members-display-controls></div></div>'
                + (body || '<div id="usm-core-members-table-host" class="us-market-realtime-table-host"'
                    + ' data-usm-members-table></div>');
            this._paintMembersTitle();
            // 列设置 / 列展示由核心期权面板渲染进来，渲染完会回调 repaintMemberTable 画表。
            if (typeof this.options.onMembersPainted === 'function') this.options.onMembersPainted();
            else this.repaintMemberTable();
        }

        _paintMembersTitle() {
            var host = this.membersHost && this.membersHost.querySelector('[data-usm-members-title]');
            if (!host) return;
            var picked = this.selected;
            var data = this.members || {};
            var rows = data.rows || [];
            var name = (data.theme && data.theme.name) || this._themeName(picked.theme);
            var stats = '';
            if (rows.length) {
                var values = rows.map(function (row) { return num(row.current_pct); })
                    .filter(function (value) { return value !== null; });
                var mean = values.length ? values.reduce(function (a, b) { return a + b; }, 0) / values.length : null;
                stats = rows.length + ' 只 · 平均' + (data.session === 'pre' ? '盘前 ' : ' ') + pct(mean, 2);
            }
            var right = '<span class="us-market-realtime-meta">' + esc(stats) + '</span>'
                + '<span data-usm-members-debug></span>';
            var day = (data.trade_date) || picked.date || '';
            host.innerHTML = root.PanelHeader && typeof root.PanelHeader.buildTitleBar === 'function'
                ? root.PanelHeader.buildTitleBar({
                    titleText: '「' + name + '」成分股', tradeDate: day,
                    tradeDatePrefix: data.replay ? '回放 ' + (data.as_of_et || '游标时刻无快照') + ' · '
                        : picked.live ? (data.session === 'pre' ? '实时盘前 · ' : '实时 · ') : '',
                    rightExtraHtml: right,
                })
                : '<strong>「' + esc(name) + '」成分股 ' + esc(day) + '</strong>' + right;
        }

        /** 只重画表格（列设置变化、主表刷新时由核心期权面板调用）。 */
        repaintMemberTable() {
            if (!this.membersHost || !this.selected || !this.members || this.members._error) return;
            var host = this.membersHost.querySelector('[data-usm-members-table]');
            var config = typeof this.options.memberTable === 'function' ? this.options.memberTable() : null;
            if (!host || !config || !config.style) return;
            // StockTableRenderer 是顶层 class 声明，不挂在 window 上，只能按全局名取。
            if (typeof StockTableRenderer !== 'function') return;
            if (!this.memberRenderer || this._memberStyleBase !== config.style) {
                var sort = this.memberRenderer && this.memberRenderer.getSort();
                this.memberRenderer = new StockTableRenderer(config.style);
                this._memberStyleBase = config.style;
                // 没点过表头时默认按今收从高到低，先看方向里谁最强（盘前按盘前）。
                if (sort) this.memberRenderer.setSort(sort);
                else if (!this.memberRenderer.getSort()) {
                    this.memberRenderer.setSort({col: 'regular_close_pct', dir: 'desc'});
                }
            }
            var data = this.members;
            var session = data.session;
            var rows = config.prepareRows(data.rows || [], session);
            // 核心期权面板的左键 / 右键委托按股票代码取行数据（memberRow）。
            this._memberRows = rows;
            var paint = function () {
                var sort = this.memberRenderer.getSort();
                // 盘前没有今收：按今收排序时改按盘前排，不改动存下的排序。
                if (session === 'pre' && sort && sort.col === 'regular_close_pct') {
                    sort = Object.assign({}, sort, {col: 'pre_pct_change'});
                }
                host.innerHTML = this.memberRenderer.buildHtml({cols: config.cols, rows: rows,
                    trade_date: data.trade_date}, sort, {
                    preserveColumnOrder: true,
                    prependCols: [{header: '#', cell: function (_row, index) { return String(index + 1); }}],
                    rowAttrs: function (row) {
                        // 20 日均额或股价不达标的成员只展示、不计入方向强度，置灰。
                        var classes = [row.in_focus ? 'usm-theme-member-focus' : '',
                            row.in_strength === false ? 'usm-theme-member-outside' : ''].filter(Boolean);
                        // 与主表同样带股票代码、名称与异动原因：点击、右键、异动调试由核心期权面板的根节点委托统一处理。
                        var reasons = Array.isArray(row.alert_reasons) ? row.alert_reasons.filter(Boolean).join('、') : '';
                        return (classes.length ? 'class="' + classes.join(' ') + '"'
                            + (row.in_strength === false ? ' title="流动性不达标：只展示，不计入方向强度"' : '') : '')
                            + ' data-stock-code="' + esc(row.stock_code) + '" data-stock-name="'
                            + esc(row.name || row.ticker || '') + '" data-alert-level="' + esc(Number(row.alert_level || 0))
                            + '" data-alert-reasons="' + esc(reasons) + '"';
                    },
                    emptyMessage: '这个方向当天没有成分股数据',
                });
                this.memberRenderer.bindSortEvents(host, paint);
            }.bind(this);
            paint();
            this._attachMembersDebug(rows.length);
        }

        /** 成分股表当前画出来的某只股票的行（整理后与主表同款字段）；没有返回 null。 */
        memberRow(stockCode) {
            var code = String(stockCode || '').toUpperCase();
            return (this._memberRows || []).find(function (row) {
                return String(row && row.stock_code || '').toUpperCase() === code;
            }) || null;
        }

        _attachMembersDebug(rowCount) {
            var icon = this.membersHost.querySelector('[data-usm-members-debug]');
            var title = this.membersHost.querySelector('[data-usm-members-title]');
            if (!icon || !title || !root.DebugPopover || typeof root.DebugPopover.iconHtml !== 'function'
                    || typeof root.DebugPopover.attach !== 'function') return;
            var data = this.members || {};
            var meta = data._meta || {};
            icon.innerHTML = root.DebugPopover.iconHtml({delayS: null});
            root.DebugPopover.attach(title, {
                trade_date: data.trade_date || this.selected.date || '—',
                refresh_time: meta.as_of || '—',
                refresh_source: this.selected.live && !this.selected.asOf ? 'sse' : 'poll', req_status: 200,
                payload_kb: Math.round(JSON.stringify(data).length / 102.4) / 10,
                row_count: rowCount,
            });
        }

        _handleClick(event) {
            var target = event.target;
            if (!target || !target.closest) return;
            var openToggle = target.closest('[data-usm-heatmap-toggle]');
            if (openToggle && this.heatmapWrap && this.heatmapWrap.contains(openToggle)) {
                this._applyHeatmapOpen(!this.heatmapOpen);
                saveHeatmapOpen(this.heatmapOpen);
                return;
            }
            var layoutButton = target.closest('[data-usm-heat-layout]');
            if (layoutButton && this.heatmapHost && this.heatmapHost.contains(layoutButton)) {
                this.layout = layoutButton.getAttribute('data-usm-heat-layout') === 'day' ? 'day' : 'range';
                saveLayout(this.layout);
                this._paintHeatmap();
                return;
            }
            var toggle = target.closest('[data-usm-heat-value-toggle]');
            if (toggle && this.heatmapHost && this.heatmapHost.contains(toggle)) {
                this.valueMode = this.valueMode === 'today' ? 's20' : 'today';
                saveValueMode(this.valueMode);
                this._paintHeatmap();
                return;
            }
            var tab = target.closest('[data-usm-core-view]');
            if (tab && this.scope.contains(tab)) {
                this.switchView(tab.getAttribute('data-usm-core-view'));
                return;
            }
            var cell = target.closest('[data-usm-heat-theme]');
            if (cell && this.heatmapHost && this.heatmapHost.contains(cell)) {
                this.select(cell.getAttribute('data-usm-heat-theme'), cell.getAttribute('data-usm-heat-date'));
            }
        }

        destroy() {
            if (this.scope) this.scope.removeEventListener('click', this._onClick);
            if (this._onResize) root.removeEventListener('resize', this._onResize);
            if (this._headerObserver) this._headerObserver.disconnect();
            this.heatmapRequest += 1;
            this.membersRequest += 1;
            this.pulseRequest += 1;
        }
    }

    root.UsMarketCoreThemeBoard = CoreThemeBoard;
    root.UsMarketCoreThemeBoard._test = {bucket: bucket, heatmapHtml: heatmapHtml, pulseDirection: pulseDirection,
        pulseTier: pulseTier, pulseTip: pulseTip, PULSE_THRESHOLDS: PULSE_THRESHOLDS,
        PULSE_STRONG_THRESHOLDS: PULSE_STRONG_THRESHOLDS};
})(window);
