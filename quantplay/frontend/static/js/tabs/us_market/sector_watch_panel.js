/** 核心期权左侧「盘面解读」（2026-10-10，P0-美股盘中板块AI盯盘）。
 *
 * 位置：核心期权左侧外壳里，和题材热力图共用一块位置，顶部小 Tab「热力图 / 盘面解读」切换（本模块是这组小 Tab 的唯一所有者，
 * 选择存本机）。版面（2026-10-10 晚用户定：走势图放在盘面解读上方，少占地方；宽度自己设，右侧原版面不变）从上到下：
 *   - 标题行：数据来源与截到的时刻、说明问号、「回到最新」（回看某一刻时才出现）、宽度输入框（存本机，留空恢复默认）、
 *     「走势」收起按钮、「实盘演练」入口（只在本机调试服务里露出）；
 *   - 走势（sector_watch_chart.js）：QQQ 走势 + 方向行情段色带（段由程序段台账算，2026-10-10 晚改）。点事件点或它的标签、
 *     点行情段 = 整页跳到那个时刻、右侧列出这个方向、色带上框出这一段；点泳道名 = 打开那个方向；点空白处 = 跳到那一分钟；
 *     「只看有行情」开关切换泳道（存本机）；按钮分两行按用途分色（10-10 晚：第一行整块操作，第二行管走势与泳道）；
 *   - 点卡片（空白处或板块名）：整页跳到这张卡片首次出现的时刻（用户 10-10 晚），卡片加框、色带上框出这个方向，
 *     右侧切到「成分股」列出这个板块（宿主 openBoard）；
 *   - 回看某一刻（用户 10-10 晚定）：点卡片首次出现的时刻、或展开「变化 N 次」后点某一次变化，整页（全局回放游标）跳到那个时刻，
 *     左边卡片、此刻盘面切到那一刻的快照，走势图上后面已经走出来的部分照样留着；
 *   - 取消选中（10-10 晚）：Esc、走势图标题行的「✕ 选中 …」、再点同一张卡片，卡片与色带去框，右侧回到选中前的视图（宿主 closeBoard）；
 * 整块一起纵向滚动（10-10 晚用户定：走势展开时卡片被挤到底下只剩一小条），标题行吸顶：
 *   - 此刻盘面（模型最近一轮写的一句话，安静时程序按模板写）不在本面板里：常驻在右侧 AI 盯盘条上方（模板
 *     [data-usm-sw-market-bar]，10-10 晚用户定），左边切到热力图、右边切到别的视图时都在，所以只要核心期权工作区开着
 *     本模块就取数。句子里的方向名按此刻偏多 / 偏空标红绿（在拉升段红、打压段绿，不在段里看跑赢大盘得分），多空用词按词表标红绿；
 *   - 预算与耗时：调用次数、Token、折合 DeepSeek 官方价的花费、各档最近一次与中位耗时；点开看最近每一次分析的明细；
 *   - 卡片：每张卡片一个板块一件事，同一张卡片的后续变化原地更新；按首次出现的时刻排，最新的在最上面（用户 10-10 定），
 *     已失效的留在原位置、变灰。标题行醒目写首次出现时刻，旁边小字写最近一次更新；点股票代码交给宿主打开这只股票，
 *     并在它的分时 / 5 分钟 K 上用箭头标出这张卡片每次变化的时刻（宿主 openStock(code, marks)）；点「变化 N 次」看历史。
 * 数据：GET /api/us_market/sector_watch/day（trade_date 跟顶部交易日，回放游标作为 as_of——卡片等按它切快照，走势与色带不截；
 * 实盘演练带 dataset=drill）。
 * 实时日与演练时轮询（实时 10 秒、演练 3 秒），历史日只在切日或游标变化时取。
 * 实盘演练：POST /drill/start（起点、倍速）起后台进程现场调模型，页面跟着最新结果走；「停止」结束进程，「退出演练」回到正常数据。
 *   演练进行中，全局回放游标跟着演练时刻走（右侧主表、走势一起跳到那一分钟）；「暂停」让演练停在原地（POST /drill/pause），
 *   用户自己拖动回放游标也会自动暂停，此时面板按游标显示那一刻的演练结果；「继续」从停下的位置接着走，游标跳回演练时刻。
 * 语音播报（2026-10-12）：看实盘最新时，每次取到数据把卡片的新开与状态 / 类型变化（data.feed）交给悬浮球
 *   `AlertFloatingBall.setUsSectorWatchFeed`（widgets/alert_floating_ball_us.js），由它计未读、闪横条、排队播报。
 * 宿主 core_options_panel.js 提供 context()（交易日与回放游标）、openStock(code, marks)、seekMinute(HH:MM)（跳全局回放游标，
 * 成功返回 true）、resetCursor()（回到最新）、openBoard(板块名)（右侧切到成分股并列出这个方向，热力图里没有时返回 false）
 * 、closeBoard()（取消选中时右侧回到选中前的视图）、switchDate(日期)（演练和页面不是同一天时把页面交易日切过去）
 * 与 flashStocks(代码数组, '多'|'空')（点卡片、图标或色块时让领涨股在右侧表格里闪一会儿）。
 */
(function (root) {
    'use strict';

    var API = '/api/us_market/sector_watch/';
    var VIEW_KEY = 'us-market-core-left-view-v1';
    var DRILL_KEY = 'us-market-sector-watch-drill-v1';
    var CHART_KEY = 'us-market-sector-watch-chart-v1';
    var WIDTH_KEY = 'us-market-sector-watch-width-v1';
    var ALL_LANES_KEY = 'us-market-sector-watch-all-lanes-v1';
    var CORE_ONLY_KEY = 'us-market-sector-watch-core-only-v1';
    var SORT_KEY = 'us-market-sector-watch-sort-v1';       // 'beat' 按跑赢大盘、'fresh' 按新鲜度、null 默认顺序
    var SORTS = {beat: 1, fresh: 1};
    var DEFAULT_WIDTH = 640;
    var MIN_WIDTH = 420;
    var MAX_WIDTH = 1800;
    var POLL_LIVE_MS = 10000;
    var POLL_DRILL_MS = 3000;
    var UP_KINDS = {'集体拉升': 1, '空转多': 1, '持续走强': 1};
    var DOWN_KINDS = {'集体杀跌': 1, '多转空': 1, '持续走弱': 1};
    var MODE_LABELS = {live: '实盘', replay: '用例回放', drill: '实盘演练'};
    var TIER_LABELS = {fast: '快轮', review: '复核', event: '写字', program: '程序'};
    var ENDED = {'失效': 1, '结束': 1};

    function esc(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function color(name) { return root.QP && typeof root.QP.c === 'function' ? root.QP.c(name) : ''; }

    function kindTone(kind) { return UP_KINDS[kind] ? 'up' : DOWN_KINDS[kind] ? 'down' : 'flat'; }

    function yuan(value) {
        if (value == null || !isFinite(value)) return '—';
        return '¥' + (value >= 0.1 ? Number(value).toFixed(2) : Number(value).toFixed(4));
    }

    function wan(value) { return (Number(value || 0) / 1e4).toFixed(1) + ' 万'; }

    function load(key, fallback) {
        try {
            var raw = root.localStorage && root.localStorage.getItem(key);
            return raw == null ? fallback : JSON.parse(raw);
        } catch (_) { return fallback; }
    }

    function save(key, value) {
        try { if (root.localStorage) root.localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* 存不了只影响下次默认值 */ }
    }

    /** 回放游标 'YYYY-MM-DD HH:MM:SS' → 'HH:MM'。 */
    function cursorMinute(cursor) {
        var match = String(cursor || '').match(/(\d{2}:\d{2})/);
        return cursor && match ? match[1] : null;
    }

    function chipsHtml(label, codes, cls) {
        if (!codes || !codes.length) return '';
        return '<span class="usm-sw-role">' + label + '</span>' + codes.map(function (code) {
            return '<button type="button" class="usm-sw-stock ' + cls + '" data-usm-sw-stock="' + esc(code) + '">'
                + esc(code) + '</button>';
        }).join('');
    }

    function cardHtml(card, fresh, openHistory, focused) {
        var dead = Boolean(ENDED[card.status]);
        var history = card.history || [];
        var updated = card.last_time !== card.first_time
            ? '<span class="usm-sw-updated" title="最近一次更新（美东）">更新 ' + esc(card.last_time.slice(0, 5)) + '</span>' : '';
        var html = '<article class="usm-sw-card is-' + kindTone(card.kind) + (dead ? ' is-dead' : '')
            + (card.level === '重点' && !dead ? ' is-key' : '') + (fresh ? ' is-fresh' : '') + (focused ? ' is-focus' : '')
            + '" data-usm-sw-card="' + card.card_no + '">'
            + '<header><button type="button" class="usm-sw-clock usm-sw-seek" data-usm-sw-seek="' + esc(card.first_time.slice(0, 5))
            + '" title="这件事首次出现的时刻（美东）；点一下整页跳到这个时刻">' + esc(card.first_time.slice(0, 5)) + '</button>'
            + '<button type="button" class="usm-sw-board" data-usm-sw-board="' + esc(card.board) + '" title="右侧列出这个板块的成分股">'
            + esc(card.board) + '</button>'
            + '<span class="usm-sw-kind">' + esc(card.kind) + '</span>'
            + '<span class="usm-sw-status is-' + esc(card.status) + '">' + esc(card.status) + '</span>'
            + (card.level === '重点' ? '<span class="usm-sw-level">重点</span>' : '') + updated + '</header>'
            + '<div class="usm-sw-title">' + esc(card.title) + '</div>'
            + '<div class="usm-sw-body">' + esc(card.body) + '</div>'
            + '<div class="usm-sw-stocks">' + chipsHtml('领涨', card.leaders, 'is-lead')
            + chipsHtml('跟风', card.followers, 'is-follow') + chipsHtml('掉队', card.laggards, 'is-lag');
        if (history.length > 1) {
            html += '<button type="button" class="usm-sw-history-toggle" data-usm-sw-history="' + card.card_no
                + '" aria-expanded="' + (openHistory ? 'true' : 'false') + '">变化 ' + history.length + ' 次'
                + (openHistory ? ' ▴' : ' ▾') + '</button>';
        }
        html += '</div>';
        if (openHistory && history.length > 1) {
            html += '<ol class="usm-sw-history">' + history.slice().reverse().map(function (item) {
                return '<li class="usm-sw-seek" data-usm-sw-seek="' + esc(item.time.slice(0, 5))
                    + '" title="点一下整页跳到这个时刻，看当时的快照"><span class="usm-sw-clock">' + esc(item.time.slice(0, 8)) + '</span>'
                    + '<span class="usm-sw-tier">' + esc(TIER_LABELS[item.tier] || item.tier) + '</span>'
                    + '<span class="usm-sw-status is-' + esc(item.status) + '">' + esc(item.kind + ' · ' + item.status)
                    + '</span><span class="usm-sw-history-text">' + esc(item.title) + '：' + esc(item.body) + '</span></li>';
            }).join('') + '</ol>';
        }
        return html + '</article>';
    }

    // 此刻盘面一句话里的多空用词（用户 10-10 晚：一眼看出多空）。只收不容易有歧义的词，带否定或「收窄」含义的不收。
    var UP_WORDS = ['空转多', '集体拉升', '持续走强', '拉升', '走强', '转强', '领涨', '上攻', '反弹', '新高', '放量上涨', '微涨', '上涨'];
    var DOWN_WORDS = ['多转空', '集体杀跌', '持续走弱', '杀跌', '走弱', '转弱', '领跌', '回落', '下挫', '跳水', '承压', '新低', '微跌', '下跌'];

    /**
     * 方向名此刻偏多还是偏空（1 / -1 / 0）：那一分钟落在行情段里就看这一段是拉升还是打压；不在段里看跑赢大盘得分，
     * ±0.5 个点以内算中性。数据都是程序算的，不靠猜词。
     */
    function boardTone(lane, minute) {
        var seg = (lane.segments || []).filter(function (item) {
            return String(item.start).slice(0, 5) <= minute && minute <= String(item.end || '99:99').slice(0, 5);
        })[0];
        if (seg) return seg.dir > 0 ? 1 : -1;
        var heat = (lane.heat || []).filter(function (p) { return p[0] <= minute; });
        var x = heat.length ? heat[heat.length - 1][1] : 0;
        return x >= 0.5 ? 1 : x <= -0.5 ? -1 : 0;
    }

    /**
     * 此刻盘面一句话上色：句子里出现的方向名按 boardTone 标红 / 绿（中性的只加粗），多空用词按词表标红 / 绿。
     * 先整句转义再套标签；长的名字先匹配（「AI 网络与互联」不会被「AI」截断）。
     */
    function marketHtml(text, lanes, minute) {
        var tones = {};
        (lanes || []).forEach(function (lane) { tones[lane.board] = boardTone(lane, minute); });
        var words = {};
        UP_WORDS.forEach(function (word) { words[word] = 1; });
        DOWN_WORDS.forEach(function (word) { words[word] = -1; });
        var keys = Object.keys(tones).concat(Object.keys(words)).filter(Boolean).sort(function (a, b) { return b.length - a.length; });
        if (!keys.length) return esc(text);
        var pattern = new RegExp(keys.map(function (key) { return esc(key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('|'), 'g');
        return esc(text).replace(pattern, function (hit) {
            var isBoard = Object.prototype.hasOwnProperty.call(tones, hit);
            var tone = isBoard ? tones[hit] : words[hit];
            return '<span class="usm-sw-tone' + (isBoard ? ' is-board' : '') + (tone > 0 ? ' is-up' : tone < 0 ? ' is-down' : '')
                + '">' + hit + '</span>';
        });
    }

    function statsHtml(data, open) {
        var stats = data.stats;
        if (!stats) return '';
        var total = stats.total;
        var tierText = function (label, part) {
            if (!part.calls) return label + ' 0 次';
            return label + ' ' + part.calls + ' 次' + (part.failed ? '（失败 ' + part.failed + '）' : '')
                + ' · 最近 ' + (part.seconds_last == null ? '—' : part.seconds_last + ' 秒')
                + ' / 中位 ' + (part.seconds_median == null ? '—' : part.seconds_median + ' 秒');
        };
        var tiers = Object.keys(stats.tiers || {}).filter((tier) => stats.tiers[tier].calls || tier !== 'fast');
        var html = '<div class="usm-sw-stats"><div class="usm-sw-stats-line">'
            + '<span class="usm-sw-budget" title="不论实际走哪条线路，都按 DeepSeek 官方价折算">折合官方价 <b>'
            + yuan(total.official_yuan) + '</b></span>'
            + '<span title="按实际线路计费：GOAT 套餐记 0，落到官方才计费">实际 ' + yuan(total.cost_yuan) + '</span>'
            + '<span>输入 ' + wan(total.input) + '（缓存 ' + wan(total.cached) + '）/ 输出 ' + wan(total.output) + '</span>'
            + '<button type="button" class="usm-sw-stats-toggle" data-usm-sw-stats aria-expanded="' + (open ? 'true' : 'false')
            + '">每次耗时' + (open ? ' ▴' : ' ▾') + '</button></div>'
            + '<div class="usm-sw-stats-line">' + tiers.map((tier) => '<span>' + tierText(TIER_LABELS[tier] || tier,
                stats.tiers[tier]) + '</span>').join('') + '</div>';
        if (open) {
            html += '<table class="usm-sw-rounds"><thead><tr><td>时刻</td><td>档</td><td>耗时</td><td>输入 / 输出</td>'
                + '<td>折合</td><td>线路</td></tr></thead><tbody>' + (stats.recent || []).map(function (r) {
                    return '<tr class="' + (r.status === 'ok' ? '' : 'is-failed') + '" title="' + esc(r.reason || r.error) + '">'
                        + '<td>' + esc(r.time) + '</td><td>' + esc(TIER_LABELS[r.tier] || r.tier) + '</td>'
                        + '<td>' + (r.status === 'ok' ? (r.seconds == null ? '—' : r.seconds + ' 秒') : '失败') + '</td>'
                        + '<td>' + r.input + ' / ' + r.output + '</td><td>' + yuan(r.official_yuan) + '</td>'
                        + '<td>' + esc(String(r.route || '').indexOf('commandcode') === 0 ? 'GOAT' : r.route === 'deepseek' ? '官方' : (r.route || '—'))
                        + '</td></tr>';
                }).join('') + '</tbody></table>';
        }
        return html + '</div>';
    }

    /**
     * 演练条里的模型调用一行（用户 10-10 晚）：演练是现场真实调模型，写出最近一次调用的时刻、耗时、费用，和这次演练累计的
     * 次数与费用。费用写实际计费（官方线路按量计费；走套餐线路记 0），括号里是统一折合官方价。
     */
    function drillCostHtml(stats) {
        if (!stats || !stats.total.calls) {
            return '<div class="usm-sw-drill-cost">模型调用：还没有（卡片有变化时才调模型，安静时程序自己写）</div>';
        }
        var last = (stats.recent || [])[0];
        var total = stats.total;
        var lastText = !last ? '' : '最近一次 <b>' + esc(last.time) + '</b> '
            + (last.status === 'ok' ? '耗时 <b>' + (last.seconds == null ? '—' : last.seconds + ' 秒') + '</b> · 费用 <b>'
                + yuan(last.cost_yuan) + '</b>' : '<b>失败</b>') + '　';
        return '<div class="usm-sw-drill-cost">模型调用：' + lastText + '累计 <b>' + total.calls + '</b> 次'
            + (total.failed ? '（失败 ' + total.failed + '）' : '') + ' · 费用 <b>' + yuan(total.cost_yuan) + '</b>'
            + '<span title="不论实际走哪条线路，都按 DeepSeek 官方价折算">（折合官方价 ' + yuan(total.official_yuan) + '）</span></div>';
    }

    class SectorWatchPanel {
        constructor(scope, options) {
            this.scope = scope;
            this.options = options || {};
            this.wrap = scope && scope.querySelector('[data-usm-theme-heatmap-wrap]');
            this.host = scope && scope.querySelector('[data-usm-sector-watch]');
            this.heatmap = scope && scope.querySelector('[data-usm-theme-heatmap]');
            // 此刻盘面一句话常驻在右侧 AI 盯盘条上方（用户 10-10 晚），不在本面板外框里；有它在就一直取数
            this.marketBar = scope && scope.querySelector('[data-usm-sw-market-bar]');
            this.tabs = scope ? Array.prototype.slice.call(scope.querySelectorAll('[data-usm-left-view]')) : [];
            this.view = load(VIEW_KEY, 'heatmap') === 'watch' ? 'watch' : 'heatmap';
            this.data = null;
            this.drilling = false;
            this.followMinute = null;   // 演练跟随：最后一次把回放游标推到的分钟；游标被拖离它就说明用户自己动了
            this.drillPrefs = Object.assign({start: '09:31', speed: 6}, load(DRILL_KEY, {}));
            this.statsOpen = false;
            this.historyOpen = {};
            this.focus = null;            // 选中的卡片号：卡片加框
            this.chartFocus = null;       // 走势图上框出的：{seg: 行情段号} 或 {board: 方向名}
            this.chartOpen = load(CHART_KEY, true) !== false;
            this.allLanes = load(ALL_LANES_KEY, false) === true;
            this.coreOnly = load(CORE_ONLY_KEY, false) === true;
            this.sort = SORTS[load(SORT_KEY, null)] ? load(SORT_KEY, null) : null;
            this.width = Number(load(WIDTH_KEY, null)) || null;
            this.chartSignature = null;
            this.notice = null;
            this.request = 0;
            this.signature = null;
            this.seen = null;          // 上一次画的卡片 → 最近变化时刻，用来标出刚变化的卡片
            this.error = null;
            this._onClick = this._handleClick.bind(this);
            this._onChange = this._handleChange.bind(this);
            this._onKeydown = this._handleKeydown.bind(this);
            if (!this.host) return;
            scope.addEventListener('click', this._onClick);
            scope.addEventListener('change', this._onChange);
            // 捕获阶段：「AI 盯盘 · 全部」浮层等开着时 Esc 先归它们关，本模块不抢
            root.document.addEventListener('keydown', this._onKeydown, true);
            this._buildSkeleton();
            this._applyWidth();
            this._applyPalette();
            this._registerHelp();
            this._applyView();
            this._timer = root.setInterval(() => this._tick(), 1000);
            this._lastFetch = 0;
        }

        /** 骨架只建一次：标题行（含宽度输入框，重画会打断输入）与走势图不跟着数据重建，只有下面的卡片区每次重画。 */
        _buildSkeleton() {
            // 按钮分两行、按用途分色（用户 10-10 晚）：第一行管整块——回到最新（动作，蓝实心）、实盘演练（模式，紫）、
            // 宽度与走势图开关（版面，灰，亮着 = 展开）；第二行管走势与泳道——当前选中（浅蓝）、只看核心期权 / 只看有行情（筛选，橙）、
            // 按跑赢大盘 / 按新鲜度（排序，青，二选一）。筛选与排序都是选中态开关：亮着 = 生效。
            this.host.innerHTML = '<div class="usm-sw-head"><strong>盘面解读</strong>'
                + '<button type="button" class="qp-help-toggle" data-qp-help="us-sector-watch-info" data-qp-help-width="920"'
                + ' aria-label="盘面解读说明">?</button><small data-usm-sw-meta></small>'
                + '<button type="button" class="qp-dropdown-toggle usm-sw-btn--action" data-usm-sw-reset hidden'
                + ' title="回看结束，回到最新">回到最新</button>'
                + '<button type="button" class="qp-dropdown-toggle usm-sw-btn--mode usm-sw-drill-enter" data-usm-sw-drill="enter" hidden'
                + ' title="把这一天从选定起点重新走一遍，现场调模型">实盘演练</button>'
                + '<label class="usm-sw-width" title="盘面解读这块的宽度，留空恢复默认（' + DEFAULT_WIDTH + 'px）">宽'
                + '<input type="number" min="' + MIN_WIDTH + '" max="' + MAX_WIDTH + '" step="10" inputmode="numeric"'
                + ' data-usm-sw-width aria-label="盘面解读宽度（像素）" placeholder="' + DEFAULT_WIDTH + '"'
                + ' value="' + (this.width || '') + '"><span>px</span></label>'
                + '<button type="button" class="qp-dropdown-toggle usm-sw-btn--layout" data-usm-sw-chart-toggle aria-pressed="true"'
                + ' title="亮着：展开下面的走势图；点灭收起（按钮行保留）">走势图</button>'
                + '</div><div data-usm-sw-top></div>'
                + '<div class="usm-sw-chart" data-usm-sw-chart><div class="usm-sw-chart-head"><strong>走势</strong>'
                // 图例收进问号（用户 10-10 晚：一行字放不下、被截断）
                + '<button type="button" class="qp-help-toggle" data-qp-help="us-sector-watch-chart-legend"'
                + ' data-qp-help-width="840" aria-label="走势图例">?</button><span class="usm-sw-chart-spacer"></span>'
                + '<button type="button" class="qp-dropdown-toggle usm-sw-btn--select usm-sw-clear" data-usm-sw-clear hidden'
                + ' title="取消选中（Esc 也可以），右侧回到选中前的视图"></button>'
                + '<button type="button" class="qp-dropdown-toggle usm-sw-btn--filter" data-usm-sw-core-only aria-pressed="false"'
                + ' title="亮着：泳道与卡片只留有核心期权标的的方向；再点一下看全部">只看核心期权</button>'
                + '<button type="button" class="qp-dropdown-toggle usm-sw-btn--filter" data-usm-sw-all-lanes aria-pressed="false"'
                + ' title="亮着：只放今天出过行情段的方向（焦点池方向里出过段的，加上其他方向里的重点段）；'
                + '不亮：放全部方向（包括今天一直跟着大盘、没走出行情段的）">只看有行情</button>'
                + '<button type="button" class="qp-dropdown-toggle usm-sw-btn--sort" data-usm-sw-sort="beat" aria-pressed="false"'
                + ' title="亮着：泳道按此刻（回看时是游标那一分钟）的跑赢大盘得分从强到弱排，右侧一列显示这个得分；'
                + '和「按新鲜度」二选一，再点一下回到默认顺序">按跑赢大盘</button>'
                + '<button type="button" class="qp-dropdown-toggle usm-sw-btn--sort" data-usm-sw-sort="fresh" aria-pressed="false"'
                + ' title="亮着：泳道按最近半小时卡片变化的得分从高到低排（新开 1、确认 2、重点 3、减弱 -1、结束 -1），右侧一列显示这个得分；'
                + '和「按跑赢大盘」二选一，再点一下回到默认顺序">按新鲜度</button>'
                // WiFi 调试图标由图表挂进这个控件区（公共 chart-top-actions 已存在就复用），和按钮排在同一行、不再叠在按钮上
                + '<span class="chart-top-actions usm-sw-chart-actions"></span></div>'
                + '<div class="usm-sw-chart-canvas" data-usm-swc-canvas></div></div>'
                + '<div class="usm-sw-main" data-usm-sw-main></div>';
            this.main = this.host.querySelector('[data-usm-sw-main]');
            this.top = this.host.querySelector('[data-usm-sw-top]');
            this.chartHost = this.host.querySelector('[data-usm-sw-chart]');
            this.chart = root.UsMarketSectorWatchChart ? new root.UsMarketSectorWatchChart(this.chartHost, {
                showAll: this.allLanes,
                coreOnly: this.coreOnly,
                sort: this.sort,
                stockBoards: this.stockBoards || [],
                onPickEvent: (pick) => this._pickChart(pick),
                onPickSegment: (pick) => this._pickChart(pick),
                onPickBoard: (pick) => this._pickLane(pick),
                onPickMinute: (minute) => this._seek(minute),
                markCard: (mark) => this._markCardHtml(mark),
            }) : null;
            if (root.HelpPopover && typeof root.HelpPopover.bind === 'function') root.HelpPopover.bind(this.host);
            this._applyChartOpen();
        }

        _applyChartOpen() {
            // 收起只收图，第二行按钮保留（筛选同时管卡片，收起后也要能切）
            this.host.querySelector('[data-usm-swc-canvas]').hidden = !this.chartOpen;
            var toggle = this.host.querySelector('[data-usm-sw-chart-toggle]');
            toggle.classList.toggle('active', this.chartOpen);       // 选中态开关（用户 10-10 晚）：亮着 = 展开
            toggle.setAttribute('aria-pressed', this.chartOpen ? 'true' : 'false');
            Array.prototype.forEach.call(this.host.querySelectorAll('[data-usm-sw-sort]'), (button) => {
                var on = button.getAttribute('data-usm-sw-sort') === this.sort;
                button.classList.toggle('active', on);
                button.setAttribute('aria-pressed', on ? 'true' : 'false');
            });
            var core = this.host.querySelector('[data-usm-sw-core-only]');
            core.classList.toggle('active', this.coreOnly);
            core.setAttribute('aria-pressed', this.coreOnly ? 'true' : 'false');
            var only = this.host.querySelector('[data-usm-sw-all-lanes]');
            only.classList.toggle('active', !this.allLanes);
            only.setAttribute('aria-pressed', this.allLanes ? 'false' : 'true');
            if (this.chartOpen) { this.chartSignature = null; this._paintChart(); }
        }

        _applyWidth() {
            this.host.style.width = (this.width || DEFAULT_WIDTH) + 'px';
            if (this.chart) this.chart.resize();
        }

        _seek(minute) {
            if (minute && typeof this.options.seekMinute === 'function') this.options.seekMinute(minute);
        }

        /** 这张卡片每次变化（新开、状态或类型变化）的时刻，给个股走势图标箭头。 */
        _cardMarks(card) {
            var last = null;
            return (card.history || []).filter((item) => {
                var changed = !last || last.kind !== item.kind || (last.status !== item.status && item.status !== '更新');
                last = item;
                return changed;
            }).map((item) => ({time: item.time.slice(0, 5), dir: DOWN_KINDS[item.kind] ? '空' : '多',
                text: card.board + ' ' + item.kind + ' · ' + item.status, source: '盘面解读'}));
        }

        _paintChart() {
            if (!this.chart || !this.chartOpen || !this.visible()) return;
            var data = this.data || {};
            var signature = JSON.stringify([data.trade_date, data.mode, data.as_of, data.timeline, this.chartFocus, this.allLanes,
                this.width]);
            if (signature === this.chartSignature) return;
            this.chartSignature = signature;
            this.chart.render(data, this.chartFocus);
        }

        /** 走势图上点了事件点、标签或行情段：整页跳到那个时刻，框出这一段，右侧列出这个方向。 */
        _pickChart(pick) {
            this.chartFocus = {seg: pick.seg || null, board: pick.board};
            this.chartSignature = null;
            this._paintChart();
            this._paintHead(this.data || {});
            this._seek(pick.t);
            this._openBoard(pick.board, pick.key);
            // 这个方向在那一刻的卡片点名的领涨股，在右侧表格里闪一会儿并挂标签：取不晚于那一分钟的最近一次变化；
            // 那一分钟之前还没出卡片（点说明标签跳到段起点，卡片晚一两分钟才出）就取之后最近的一次，否则点的位置不同
            // 有时有标签有时没有（用户 10-10 晚报不稳定）
            var marks = (((this.data || {}).timeline || {}).marks || []).filter((m) => m.board === pick.board);
            var mark = marks.filter((m) => String(m.t).slice(0, 5) <= pick.t).pop()
                || marks.filter((m) => String(m.t).slice(0, 5) > pick.t)[0];
            this._flashLeaders(mark ? mark.leaders : [], mark ? mark.kind : null);
        }

        /**
         * 领涨股闪烁（用户 10-10 晚：个股 K 线信号只在信号那一分钟闪，直接跳到卡片时刻看不出模型点名的领涨是谁）：
         * 交给宿主在主表与成分股表里闪约 10 秒，拉升类红、打压类绿；代码后面的「领涨 / 领跌」标签在选中期间一直留着，
         * 取消选中（或选了别的）才换掉。
         */
        _flashLeaders(leaders, kind) {
            if (typeof this.options.flashStocks !== 'function') return;
            // 没有领涨股也照样调用：把上一次选中留下的标签清掉
            this.options.flashStocks((leaders || []).map((code) => 'US.' + code), DOWN_KINDS[kind] ? '空' : '多');
        }

        /** 点泳道名（用户 10-10 晚）：不跳时刻，右侧按当前时刻（实时就是实时，回放就是游标那一刻）列出这个方向的成分股；Esc 可退出。 */
        _pickLane(pick) {
            this.chartFocus = {seg: null, board: pick.board};
            this.chartSignature = null;
            this._paintChart();
            this._paintHead(this.data || {});
            this._openBoard(pick.board, pick.key);
        }

        /**
         * 鼠标放到色带上的变化图标时弹出的卡片（用户 10-10 晚：直接复用下面板块事件的卡片，宽度和样式都一样）：
         * 内容是那一次变化时的类型、状态、标题、正文与领涨跟风掉队。提示框挂在 body 上、不在本面板里，体系色变量要带过去。
         */
        _markCardHtml(mark) {
            var card = {card_no: mark.card_no, board: mark.board, kind: mark.kind, status: mark.status, level: mark.level,
                title: mark.title, body: mark.body, leaders: mark.leaders || [], followers: mark.followers || [],
                laggards: mark.laggards || [], first_time: mark.t, last_time: mark.t, history: []};
            var vars = '';
            for (var i = 0; i < this.host.style.length; i++) {
                var name = this.host.style[i];
                if (name.indexOf('--') === 0) vars += name + ':' + this.host.style.getPropertyValue(name) + ';';
            }
            var main = this.host.querySelector('[data-usm-sw-main]');
            var width = Math.max(360, (main && main.clientWidth) || (this.width || DEFAULT_WIDTH) - 24);
            return '<div class="usm-sw-tipcard" style="' + vars + 'width:' + width + 'px">' + cardHtml(card, false, false, false)
                + '<div class="usm-sw-tipcard-foot">这张卡片第 ' + mark.no + ' / ' + mark.count + ' 次变化 · 首次出现 '
                + esc(String(mark.first_time || '').slice(0, 5)) + ' · 点图标整页跳到这个时刻</div></div>';
        }

        /**
         * 右侧点开某只股票时（宿主调用，与热力图标方向行同一入口）：走势图里它所属方向的泳道标成选中的样子
         * （整行淡蓝底加边框、泳道名用自身颜色做底白字）；只标当前筛选后显示出来的泳道。传空数组清除。
         */
        focusStockThemes(names) {
            this.stockBoards = (names || []).map((name) => String(name || '').trim()).filter(Boolean);
            if (this.chart) this.chart.setStockBoards(this.stockBoards);
        }

        /** 方向名 → 方向里的核心期权标的（读泳道的 core），「只看核心期权」筛卡片用。 */
        _coreBoards() {
            var out = {};
            (((this.data || {}).timeline || {}).lanes || []).forEach((lane) => { if (lane.core) out[lane.board] = lane.core; });
            return out;
        }

        /** 点卡片：整页跳到这张卡片首次出现的时刻，卡片加框、色带上框出这个方向，右侧列出这个板块；再点一次取消选中（不跳）。 */
        _focusCard(no) {
            var card = ((this.data && this.data.cards) || []).find((c) => c.card_no === Number(no));
            if (!card) return;
            if (this.focus === card.card_no) { this.clearFocus(); return; }
            this.focus = card.card_no;
            this.chartFocus = card.board === '全市场' ? null : {board: card.board};
            this.chartSignature = null;
            this.signature = null;
            this._paint();
            this._seek(card.first_time.slice(0, 5));
            if (card.board !== '全市场') this._openBoard(card.board);
            this._flashLeaders(card.leaders, card.kind);
        }

        /**
         * 取消选中（用户 10-10 晚提：选中后没有退出方式）：卡片去框、色带去框，右侧从「成分股」回到选中前的视图。
         * 入口：Esc、走势图标题行的「✕ 选中 …」按钮、再点一次同一张卡片。游标不动，回到最新另有按钮。
         */
        clearFocus() {
            var had = this.focus != null || Boolean(this.chartFocus);
            this.focus = null;
            this.chartFocus = null;
            this.chartSignature = null;
            this.signature = null;
            this._paint();
            if (had && typeof this.options.closeBoard === 'function') this.options.closeBoard();
            if (had) this._flashLeaders([], null);       // 领涨 / 领跌标签只在选中期间留着
            return had;
        }

        _focusLabel() {
            if (this.chartFocus && this.chartFocus.board) return this.chartFocus.board;
            var card = this.focus == null ? null : ((this.data && this.data.cards) || []).find((c) => c.card_no === this.focus);
            return card ? card.board : null;
        }

        _handleKeydown(event) {
            if (event.key !== 'Escape' || !this.visible() || (this.focus == null && !this.chartFocus)) return;
            var target = event.target;
            if (target && target.closest && target.closest('input, textarea, select, [contenteditable="true"]')) return;
            // 页面上常驻着隐藏的帮助浮层，只认看得见的
            var open = Array.prototype.some.call(root.document.querySelectorAll('.usm-ai-popover, .qp-help-popover'),
                (node) => !node.hidden && node.getClientRects().length > 0);   // 浮层是固定定位，offsetParent 恒为空，不能用它判断
            if (open) return;
            this.clearFocus();
        }

        _openBoard(board, key) {
            if (typeof this.options.openBoard !== 'function' || board === '全市场') return;
            Promise.resolve(this.options.openBoard(board, key)).then((ok) => {
                if (ok !== false) return;
                this.notice = '右侧成分股里没有「' + board + '」这个方向';
                this.signature = null;
                this._paint();
                root.setTimeout(() => { this.notice = null; this.signature = null; this._paint(); }, 4000);
            });
        }

        _applyPalette() {
            var set = (name, value) => { if (value) this.host.style.setProperty(name, value); };
            set('--usm-sw-up', color('RED_5'));
            set('--usm-sw-down', color('GREEN_5'));
            set('--usm-sw-key', color('PURPLE_6'));
            set('--usm-sw-muted', color('GREY_6'));
            set('--usm-sw-line', color('GREY_4'));
            set('--usm-sw-soft', color('GREY_0'));
            set('--usm-sw-on', color('WHITE'));
            set('--usm-sw-link', color('BLUE_5'));
            set('--usm-sw-warn', color('ORANGE_6'));
            set('--usm-sw-clock', color('BLUE_7'));
            set('--usm-sw-up-ink', color('RED_HEAVY'));
            set('--usm-sw-down-ink', color('GREEN_HEAVY'));
            set('--usm-sw-select', color('BLUE_0'));
            set('--usm-sw-sort', color('CYAN_HEAVY'));
            set('--usm-sw-ink', color('GREY_9'));
        }

        _registerHelp() {
            if (!root.HelpPopover || typeof root.HelpPopover.register !== 'function') return;
            root.HelpPopover.register('us-sector-watch-chart-legend',
                '<div class="qp-help-title">走势图例</div><div class="qp-help-list">'
                + '<div class="qp-help-item"><span class="qp-help-key">图标</span><span class="qp-help-desc"><b>○</b> 新出一段行情，<b>□</b> 确认或持续，<b>☆</b> 重点，<b>△</b> 减弱，<b>◇</b> 结束；红是拉、绿是砸，点一下跳到那个时刻。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">上方曲线</span><span class="qp-help-desc">蓝线是 QQQ、灰虚线是 SPY，每段行情开始的那一分钟在线上打点。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">色带</span><span class="qp-help-desc">每个方向一条泳道，红拉绿砸，带 ★ 的是重点。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">泳道名颜色</span><span class="qp-help-desc">方向里核心期权标的的档位，酒红 A 档、橙 B 档、蓝是补位，点名字看成分股。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">跑赢大盘得分</span><span class="qp-help-desc">这个方向今天比大盘强多少，3% 以上就算很强。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">新鲜度得分</span><span class="qp-help-desc">最近半小时有没有新变化，分越高说明刚有新动静，负分是在减弱。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">色块上的数字</span><span class="qp-help-desc">这一段行情比大盘多走了几个点，2 个点以上算重点。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">泳道顺序</span><span class="qp-help-desc">默认按焦点池和出现先后排，也可以按跑赢大盘或新鲜度排。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">退出选中</span><span class="qp-help-desc">按 Esc 或再点一次同一张卡片。</span></div>'
                + '</div>');
            root.HelpPopover.register('us-sector-watch-info',
                '<div class="qp-help-title">盘面解读</div>'
                + '<div class="qp-help-intro">程序盯着各方向比大盘强还是弱，认出一段段行情开卡片，AI 只负责写字和点名领涨。</div>'
                + '<div class="qp-help-list">'
                + '<div class="qp-help-item"><span class="qp-help-key">卡片</span><span class="qp-help-desc">一张卡片是一个方向的一段行情，比如「加密货币 · 空转多」，后面的变化在原卡片上更新。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">走势与色带</span><span class="qp-help-desc">上面是 QQQ 和 SPY，下面每个方向一条泳道，色条就是一段行情，点它跳到那个时刻。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">领涨 / 跟风 / 掉队</span><span class="qp-help-desc">涨得好又先动的是领涨，跟上来的是跟风，没跟上的是掉队。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">语音播报</span><span class="qp-help-desc">卡片新开或状态变化时念一句，开关和个股 AI 盯盘共用。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">开盘头 10 分钟</span><span class="qp-help-desc">09:40 前只有一张「全市场」卡片，之后才出板块卡片。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">预算与耗时</span><span class="qp-help-desc">「折合官方价」按 DeepSeek 官方价算，「实际」是真实花的钱。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">回放与演练</span><span class="qp-help-desc">拖分钟回看某一刻，实盘演练是把某一天现场重跑一遍。</span></div>'
                + '</div>');
        }

        // ---- 小 Tab（本模块是唯一所有者） ----
        _applyView() {
            var watch = this.view === 'watch';
            this.tabs.forEach((tab) => {
                var active = tab.getAttribute('data-usm-left-view') === this.view;
                tab.classList.toggle('active', active);
                tab.setAttribute('aria-selected', active ? 'true' : 'false');
            });
            if (this.heatmap) this.heatmap.hidden = watch;
            this.host.hidden = !watch;
            if (watch) { this.chartSignature = null; this.refresh(true); }
        }

        switchView(view) {
            this.view = view === 'watch' ? 'watch' : 'heatmap';
            save(VIEW_KEY, this.view);
            this._applyView();
        }

        visible() {
            return this.view === 'watch' && this.host && !this.host.hidden && this.host.offsetParent !== null
                && !(this.wrap && this.wrap.classList.contains('is-collapsed'));
        }

        // ---- 取数 ----
        _context() {
            var ctx = (typeof this.options.context === 'function' ? this.options.context() : null) || {};
            return {tradeDate: ctx.tradeDate || '实时', cursor: cursorMinute(ctx.cursor)};
        }

        _drillState() {
            var drill = (this.drilling && this.data && this.data.drill) || {};
            return {running: Boolean(drill.running), paused: Boolean(drill.running && drill.paused)};
        }

        /** 取数键：演练跟随时游标是本模块自己推的，不算换了查询；暂停后才按游标查。 */
        _keyOf(ctx) {
            var state = this._drillState();
            var following = this.drilling && state.running && !state.paused;
            return ctx.tradeDate + '|' + (following ? '' : (ctx.cursor || '')) + '|' + (this.drilling ? 'drill' : '');
        }

        /** 要不要取数：左边切在「盘面解读」，或右侧那行常驻的此刻盘面看得见（核心期权这个工作区开着）。 */
        _active() {
            return this.visible() || Boolean(this.marketBar && this.marketBar.parentNode && this.marketBar.parentNode.offsetParent !== null);
        }

        _tick() {
            if (!this._active()) return;
            var ctx = this._context();
            var state = this._drillState();
            if (this.drilling && state.running && !state.paused && this.followMinute && ctx.cursor
                    && ctx.cursor !== this.followMinute) {
                this._setPaused(true);     // 用户拖了回放游标：演练停在原地，面板按游标显示
                return;
            }
            var key = this._keyOf(ctx);
            var live = this.drilling || (ctx.tradeDate === '实时' && !ctx.cursor);
            var due = Date.now() - this._lastFetch >= (this.drilling ? POLL_DRILL_MS : POLL_LIVE_MS);
            if (key !== this._key || (live && due)) this.refresh(key !== this._key);
        }

        /** 卡片的新开与状态 / 类型变化交给悬浮球的「盘面解读」页签（未读、闪横条、语音）：只在看实盘最新时给，
         *  回看某一刻、历史日与实盘演练不给。 */
        _publish(data, ctx, asOf) {
            var ball = root.AlertFloatingBall;
            if (!ball || typeof ball.setUsSectorWatchFeed !== 'function') return;
            ball.setUsSectorWatchFeed(data.feed || [],
                {live: !this.drilling && !asOf && ctx.tradeDate === '实时' && data.mode === 'live'});
        }

        refresh(reset) {
            if (!this.host || !root.QP || typeof root.QP.fetchJson !== 'function') return Promise.resolve();
            var ctx = this._context();
            this._key = this._keyOf(ctx);
            this._lastFetch = Date.now();
            if (reset) { this.seen = null; this.signature = null; }
            var state = this._drillState();
            var asOf = this.drilling ? (state.paused ? ctx.cursor : null) : ctx.cursor;
            var url = API + 'day?trade_date=' + encodeURIComponent(ctx.tradeDate) + (this.drilling ? '&dataset=drill' : '')
                + (asOf ? '&as_of=' + encodeURIComponent(asOf) : '');
            var seq = ++this.request;
            return root.QP.fetchJson(url, {metrics: false}).then((data) => {
                if (seq !== this.request || !data || typeof data !== 'object') return;
                this.error = null;
                this.data = data;
                this._publish(data, ctx, asOf);
                this._follow();
                this._paint();
            }).catch((error) => {
                if (seq !== this.request) return;
                this.error = (error && error.message) || '取数失败';
                this._paint();
            });
        }

        /** 演练进行中：把全局回放游标推到演练最新一轮的分钟，右侧主表与走势跟着跳。 */
        _follow() {
            var state = this._drillState();
            if (!state.running || state.paused || typeof this.options.seekMinute !== 'function') return;
            // 跟「演练走到的最新一轮」（程序每 30 秒一轮），不是「最近一次模型调用」：安静的时候不调模型，
            // 跟后者的话两次卡片变化之间时间轴停着不动，刚开始还没调过模型时根本不推（10-10 晚用户报）
            var until = ((this.data && this.data.timeline) || {}).until;
            var minute = until ? until.slice(0, 5) : null;
            if (!minute || minute === this.followMinute) return;
            var ok = this.options.seekMinute(minute);
            this.followMinute = ok ? (this._context().cursor || minute) : null;
            if (!ok) this._alignDate();
        }

        /**
         * 时间轴推不动、而页面停在「实时」：页面的「实时」和演练不是同一天（周末「实时」指向下一个交易日，那天没有分钟数据，
         * 演练跑的是最近一个交易日）。把页面交易日切到演练那一天，下一轮取数时时间轴就能跟上（用户 10-10 晚报）。
         * 每个演练日只切一次，切不了（清单里没有这一天）就提示一句。
         */
        _alignDate() {
            var day = this.data && this.data.trade_date;
            if (!day || this._context().tradeDate !== '实时' || this._alignedDate === day) return;
            this._alignedDate = day;
            var ok = typeof this.options.switchDate === 'function' && this.options.switchDate(day);
            this.notice = ok ? '页面交易日已切到 ' + day + '（演练的那一天），右侧时间轴跟着演练走'
                : '右侧时间轴没跟上：页面停在「实时」，和演练的 ' + day + ' 不是同一天，请手动把交易日切到 ' + day;
            this.signature = null;
            root.setTimeout(() => { this.notice = null; this.signature = null; this._paint(); }, 6000);
        }

        _setPaused(paused) {
            if (!paused) this.followMinute = null;   // 继续：下一次取数时游标跳回演练时刻
            return this._post('pause', {paused: paused}).then(() => {
                // 先按新状态记下，紧接着这次取数就按游标（暂停）或不带游标（继续）去取，不必等下一轮
                if (this.data && this.data.drill) this.data.drill.paused = paused;
                return this.refresh(true);
            }, (error) => {
                this.error = '演练' + (paused ? '暂停' : '继续') + '失败：' + error.message;
                this.signature = null;
                this._paint();
                this.error = null;
            });
        }

        // ---- 绘制 ----
        _paint() {
            var data = this.data || {};
            var stats = data.stats;
            var drill = data.drill || {};
            this._paintHead(data);
            this._paintMarketBar(data);
            var signature = JSON.stringify([data.mode, data.as_of, (data.cards || []).map((c) => [c.card_no, c.last_time, c.status]),
                data.market && data.market.time, data.boards_time, stats && stats.total.calls, drill.running, drill.paused, drill.exit_code,
                drill.last_line, this.statsOpen, this.historyOpen, this.drilling, this.error, data.drill_enabled, this.focus,
                this.notice, this.chartOpen, this.coreOnly]);
            this._paintChart();
            if (signature === this.signature) return;
            this.signature = signature;
            var seen = this.seen;
            var fresh = (card) => Boolean(seen) && seen[card.card_no] !== card.last_time;
            var cores = this.coreOnly ? this._coreBoards() : null;
            var cards = (data.cards || []).filter((c) => !cores || c.board === '全市场' || cores[c.board]);
            this.top.innerHTML = (this.drilling ? this._drillBarHtml(data) : '')
                + (this.notice ? '<div class="usm-sw-notice">' + esc(this.notice) + '</div>' : '');
            var html = '';
            if (this.error) html += '<div class="usm-sw-empty">' + esc(this.error) + '</div>';
            else if (!data.available) {
                html += '<div class="usm-sw-empty">' + (this.drilling ? '演练还没有结果：点「开始」后稍等几秒。'
                    : '这一天没有盘面解读记录。盯盘时段是美东 09:31～12:00。') + '</div>';
            } else {
                // 此刻盘面一句话挪到右侧 AI 盯盘条上方常驻（_paintMarketBar）；板块涨跌小格已删（用户 10-10 晚）
                html += statsHtml(data, this.statsOpen)
                    + '<div class="usm-sw-section">板块事件 ' + cards.length + ' 件 · 最新的在上'
                    + (cores ? ' · 只看核心期权（藏起 ' + ((data.cards || []).length - cards.length) + ' 件）' : '') + '</div>'
                    + (cards.length ? cards.map((c) => cardHtml(c, fresh(c), this.historyOpen[c.card_no], c.card_no === this.focus)).join('')
                        : '<div class="usm-sw-empty">还没有板块事件。</div>');
            }
            var top = this.host.scrollTop;      // 整块一起滚（用户 10-10 晚定），重画后留在原位置
            this.main.innerHTML = html;
            this.host.scrollTop = top;
            this.seen = {};
            cards.forEach((c) => { this.seen[c.card_no] = c.last_time; });
        }

        /**
         * 右侧常驻的此刻盘面一句话：时刻 + 句子（方向名按此刻偏多 / 偏空、多空用词按词表标红绿）。没有记录时不隐藏，
         * 写「暂无行情评论」占住这一行（用户 10-10 晚：隐藏的话整个版面会往上缩、来回跳）。
         * 这一行不在本面板外框里，体系色变量单独写一份。
         */
        _paintMarketBar(data) {
            var bar = this.marketBar;
            if (!bar) return;
            var market = data.available && !this.error ? data.market : null;
            var key = !market ? 'empty' : market.time + '|' + market.text + '|' + ((data.timeline || {}).until || '') + '|'
                + (this.drilling ? 'drill' : '');
            if (key === this._marketKey) return;
            this._marketKey = key;
            if (!this._marketPalette) {
                this._marketPalette = true;
                [['--usm-sw-up-ink', 'RED_HEAVY'], ['--usm-sw-down-ink', 'GREEN_HEAVY'], ['--usm-sw-clock', 'BLUE_7'],
                    ['--usm-sw-line', 'GREY_4'], ['--usm-sw-soft', 'GREY_0'], ['--usm-sw-key', 'PURPLE_6'], ['--usm-sw-on', 'WHITE'],
                    ['--usm-sw-muted', 'GREY_6']]
                    .forEach((pair) => { var value = color(pair[1]); if (value) bar.style.setProperty(pair[0], value); });
            }
            if (!market) {
                bar.innerHTML = '<span class="usm-sw-market-bar-title">盘面</span><span class="usm-sw-market-bar-empty">暂无行情评论</span>';
                return;
            }
            bar.innerHTML = '<span class="usm-sw-market-bar-title">盘面</span>'
                + (this.drilling ? '<span class="usm-sw-drill-badge">演练</span>' : '')
                + '<span class="usm-sw-clock">' + esc(market.time.slice(0, 5)) + '</span><span class="usm-sw-market-bar-text">'
                + marketHtml(market.text, (data.timeline || {}).lanes, market.time.slice(0, 5)) + '</span>';
        }

        /** 标题行只改文字与显隐（骨架里的宽度输入框不能跟着重建，否则正在输入会被打断）。 */
        _paintHead(data) {
            var stats = data.stats;
            var meta = [];
            if (data.mode) meta.push(MODE_LABELS[data.mode] || data.mode);
            if (data.trade_date) meta.push(data.trade_date.slice(5));
            var until = ((data.timeline || {}).until || '').slice(0, 5);
            var reviewing = Boolean(data.as_of && until && data.as_of.slice(0, 5) < until);   // 历史日游标默认停在收盘，不算回看
            if (reviewing) meta.push('回看 ' + data.as_of.slice(0, 5));
            else if (until) meta.push('更新到 ' + (data.timeline.until || '').slice(0, 8));
            this.host.querySelector('[data-usm-sw-meta]').textContent = meta.join(' · ');
            this.host.querySelector('[data-usm-sw-reset]').hidden = !(reviewing
                && typeof this.options.resetCursor === 'function' && !(this.drilling && this._drillState().running));
            this.host.querySelector('[data-usm-sw-drill="enter"]').hidden = !(data.drill_enabled && !this.drilling);
            var clear = this.host.querySelector('[data-usm-sw-clear]');
            var label = this._focusLabel();
            clear.hidden = !label;
            clear.textContent = label ? '✕ 选中「' + label + '」' : '';
        }

        _drillBarHtml(data) {
            var drill = data.drill || {};
            var speeds = data.speed_choices || [1, 2, 6, 12, 30];
            var state = drill.running ? (drill.paused ? '已暂停' : '运行中') : drill.exit_code == null ? '未开始'
                : drill.stopped ? '已停止' : drill.exit_code === 0 ? '已跑完' : '出错：' + (drill.last_line || '见日志');
            var session = data.session || {start: '09:31', end: '12:00'};
            return '<div class="usm-sw-drill"><span class="usm-sw-drill-badge">实盘演练</span>'
                + '<label>起点<input type="time" data-usm-sw-drill-start min="' + esc(session.start) + '" max="' + esc(session.end)
                + '" step="60" value="' + esc(this.drillPrefs.start) + '"' + (drill.running ? ' disabled' : '') + '></label>'
                + '<label>空档<select data-usm-sw-drill-speed aria-label="没有模型调用时按几倍速走"' + (drill.running ? ' disabled' : '') + '>'
                + speeds.map((v) => '<option value="' + v + '"' + (Number(v) === Number(this.drillPrefs.speed) ? ' selected' : '')
                    + '>' + v + ' 倍速</option>').join('') + '</select></label>'
                + '<button type="button" class="qp-dropdown-toggle' + (drill.running ? ' active' : '') + '" data-usm-sw-drill="toggle">'
                + (drill.running ? '停止' : '开始') + '</button>'
                + (drill.running ? '<button type="button" class="qp-dropdown-toggle' + (drill.paused ? ' active' : '')
                    + '" data-usm-sw-drill="' + (drill.paused ? 'resume' : 'pause') + '">' + (drill.paused ? '继续' : '暂停')
                    + '</button>' : '')
                + '<span class="usm-sw-drill-state" title="' + esc(drill.log || '') + '">' + esc(state) + '</span>'
                + '<button type="button" class="qp-dropdown-toggle" data-usm-sw-drill="exit">退出演练</button>'
                + drillCostHtml(data.stats)
                + '<div class="usm-sw-drill-note">' + (drill.paused
                    ? '已暂停：拖回放游标看任意时刻的演练结果，点「继续」从停下的位置接着走（已经发出的分析会等它回来）。'
                    : '现场调模型，会清掉这一天上一次的演练结果；模型思考期间按真实速度走。回放游标跟着演练走，拖动它会自动暂停。')
                + '</div></div>';
        }

        // ---- 交互 ----
        _post(action, body) {
            return root.fetch(API + 'drill/' + action, {
                method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body || {}),
            }).then((response) => response.json().catch(() => ({})).then((json) => {
                if (!response.ok || json.success === false) throw new Error(json.message || ('HTTP ' + response.status));
                return json.data;
            }));
        }

        _handleChange(event) {
            var widthInput = event.target.closest && event.target.closest('[data-usm-sw-width]');
            if (widthInput) {
                var value = Number(widthInput.value);
                this.width = widthInput.value === '' || !isFinite(value) ? null
                    : Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(value)));
                widthInput.value = this.width || '';
                save(WIDTH_KEY, this.width);
                this._applyWidth();
                this.chartSignature = null;
                this._paintChart();
                return;
            }
            var start = event.target.closest && event.target.closest('[data-usm-sw-drill-start]');
            var speed = event.target.closest && event.target.closest('[data-usm-sw-drill-speed]');
            if (start && /^\d\d:\d\d$/.test(start.value)) this.drillPrefs.start = start.value;
            if (speed) this.drillPrefs.speed = Number(speed.value);
            if (start || speed) save(DRILL_KEY, this.drillPrefs);
        }

        _handleClick(event) {
            var target = event.target;
            if (!target || typeof target.closest !== 'function') return;
            var tab = target.closest('[data-usm-left-view]');
            if (tab) { this.switchView(tab.getAttribute('data-usm-left-view')); return; }
            if (!this.host.contains(target)) return;
            var stock = target.closest('[data-usm-sw-stock]');
            if (stock) {
                var owner = stock.closest('[data-usm-sw-card]');
                var card = owner && ((this.data && this.data.cards) || [])
                    .find((c) => c.card_no === Number(owner.getAttribute('data-usm-sw-card')));
                if (typeof this.options.openStock === 'function') {
                    this.options.openStock('US.' + stock.getAttribute('data-usm-sw-stock'), card ? this._cardMarks(card) : null);
                }
                return;
            }
            var seek = target.closest('[data-usm-sw-seek]');
            if (seek) { this._seek(seek.getAttribute('data-usm-sw-seek')); return; }
            if (target.closest('[data-usm-sw-clear]')) { this.clearFocus(); return; }
            if (target.closest('[data-usm-sw-reset]')) {
                if (typeof this.options.resetCursor === 'function') this.options.resetCursor();
                return;
            }
            if (target.closest('[data-usm-sw-chart-toggle]')) {
                this.chartOpen = !this.chartOpen;
                save(CHART_KEY, this.chartOpen);
                this._applyChartOpen();
                return;
            }
            var sortButton = target.closest('[data-usm-sw-sort]');
            if (sortButton) {      // 两种排序二选一，点亮着的那个回到默认顺序
                var mode = sortButton.getAttribute('data-usm-sw-sort');
                this.sort = this.sort === mode ? null : mode;
                save(SORT_KEY, this.sort);
                if (this.chart) this.chart.setSort(this.sort);
                this._applyChartOpen();
                return;
            }
            if (target.closest('[data-usm-sw-core-only]')) {
                this.coreOnly = !this.coreOnly;
                save(CORE_ONLY_KEY, this.coreOnly);
                if (this.chart) this.chart.setCoreOnly(this.coreOnly);
                this.signature = null;
                this._applyChartOpen();
                this._paint();
                return;
            }
            if (target.closest('[data-usm-sw-all-lanes]')) {
                this.allLanes = !this.allLanes;
                save(ALL_LANES_KEY, this.allLanes);
                if (this.chart) this.chart.setShowAll(this.allLanes);
                this._applyChartOpen();
                return;
            }
            var boardBtn = target.closest('[data-usm-sw-board]');
            if (boardBtn && !boardBtn.closest('[data-usm-sw-card]')) { this._openBoard(boardBtn.getAttribute('data-usm-sw-board')); return; }
            var history = target.closest('[data-usm-sw-history]');
            if (history) {
                var no = history.getAttribute('data-usm-sw-history');
                this.historyOpen[no] = !this.historyOpen[no];
                this._paint();
                return;
            }
            if (target.closest('[data-usm-sw-stats]')) { this.statsOpen = !this.statsOpen; this._paint(); return; }
            var drill = target.closest('[data-usm-sw-drill]');
            if (drill) { this._drillAction(drill.getAttribute('data-usm-sw-drill')); return; }
            // 点卡片本身（板块名或空白处）：选中这张卡片，再点一次取消
            var cardEl = target.closest('[data-usm-sw-card]');
            if (cardEl && !target.closest('a, input, select')) this._focusCard(cardEl.getAttribute('data-usm-sw-card'));
        }

        _drillAction(action) {
            if (action === 'enter') {
                this.drilling = true; this.data = null; this.followMinute = null; this._alignedDate = null;
                this.refresh(true);
                return;
            }
            if (action === 'pause' || action === 'resume') { this._setPaused(action === 'pause'); return; }
            if (action === 'exit') {
                var running = this.data && this.data.drill && this.data.drill.running;
                var leave = () => { this.drilling = false; this.data = null; this.followMinute = null; this.refresh(true); };
                if (running) this._post('stop').then(leave, leave); else leave();
                return;
            }
            var ctx = this._context();
            var isRunning = this.data && this.data.drill && this.data.drill.running;
            this.followMinute = null;
            var call = isRunning ? this._post('stop')
                : this._post('start', {trade_date: ctx.tradeDate, start: this.drillPrefs.start, speed: this.drillPrefs.speed});
            call.then(() => this.refresh(!isRunning), (error) => {
                this.error = '演练' + (isRunning ? '停止' : '开始') + '失败：' + error.message;
                this.signature = null;
                this._paint();
                this.error = null;
            });
        }

        destroy() {
            if (this._timer) root.clearInterval(this._timer);
            if (this.chart) this.chart.dispose();
            if (this.scope) {
                this.scope.removeEventListener('click', this._onClick);
                this.scope.removeEventListener('change', this._onChange);
            }
            root.document.removeEventListener('keydown', this._onKeydown, true);
        }
    }

    root.UsMarketSectorWatch = SectorWatchPanel;
})(typeof window !== 'undefined' ? window : globalThis);
