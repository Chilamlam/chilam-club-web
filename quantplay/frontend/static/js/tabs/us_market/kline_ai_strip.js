/** 核心期权「AI 盯盘条」（2026-10-08，P0-美股K线AI盯盘 S2 Demo）。
 *
 * 位置：核心期权「核心期权 / 成分股 / 盘前一览」小 Tab 上方（模板 `[data-usm-ai-strip]`；2026-10-10 晚与分钟回放、收线倒计时一起挪到小 Tab 上方，三个视图共用）。
 * - 盯盘条（方案 10.14 起是走马灯）：同股同方向的推送合并成一条，按最近一次提醒从新到旧、最新在最左，最多两行、
 *   放得下几条放几条（盯盘条只跟随表格宽度，不撑宽版面，10-08 晚用户反馈）；
 *   每条「时间（三档新旧）· 首次时刻 · 股票 · 多/空 · 重点/提醒 · 形态」，新条目从左滑入；被 High 复核改过的条目末尾带
 *   「纠正 / 升级 / 降级」小标记，悬停看复核理由；条末「全部 N ▾」打开锚定浮层（公共 computeAnchoredBox，固定定位）：
 *   左目录是表格「概念 | 代码 | 多 | 空 | 重点 | 末次」（概念取主表同一来源、按目录内只数着色，复用主表方向列的着色函数；
 *   点表头排序、存本机），右边每条推送 / 复核一张卡片（标题行「时间 · 代码 · 类型」，下面是内容），时间按距当前时刻
 *   1 分钟内 / 1～3 分钟 / 更早分三档，3 分钟内卡片实线、更早虚线；点目录行只看这只股票（方案 10.6、10.13）。
 *   浮层开着时实时每 15 秒重画，回放 / 演练跟游标重画。
 * - 点盯盘条：不跳时间，交给宿主 selectStock 把主表 / 成分股表这只股票设为选中并滚到可见，同时打开「全部」浮层选中它，
 *   ESC 关浮层、选中保留；并交给宿主 showSignals 在右侧打开这只股票，正股分钟 K 与分时上用品红箭头标出这一条的全部提醒时刻
 *   （10-08 晚）。点浮层卡片：交给宿主 openSignal——回放中把游标跳到信号时刻，实时中不离开实时；同样打开 K 线、标箭头。
 * - 主表「AI信号」「AI末次」两列：宿主绘制前调 decorateRows 补值，口径同浮层目录；事件或游标变化时 onChange 通知宿主重画。
 * - 闪烁：推送或升级后 30 秒内，这只股票在主表与成分股表的代码和名字双呼吸（多红空绿，取体系色）；纠正不闪。
 *   表格每轮重画会冲掉样式，所以用 MutationObserver 在重画后补上，动画次数按剩余秒数算。
 * - 时钟：实时日每 20 秒取一次 `/api/us_market/kline_ai/events?trade_date=实时`（美东口径）；分钟回放下只显示
 *   不晚于游标分钟的事件，游标落到的那一分钟出现的推送 / 升级会闪，悬浮球只显示列表、不响。
 * - 悬浮球：每次刷新把当前可见事件交给 `AlertFloatingBall.setUsKlineAiEvents`（实时带语音，回放不带）。
 * - 演练（方案 10.11，`kline_ai_rehearsal.js`）：回放日游标按所选速度自动前进，本模块把游标新跨过的事件按实时路径
 *   交给悬浮球（未读、闪横条、语音，新鲜度按游标时钟算），表格闪烁只闪游标这一分钟新跨过的，按跨过时的墙钟走实时那支
 *   （墙钟 10 秒或游标再进 3 分钟，先到为准，方案 10.14）；开始与每次跳转时
 *   当前可见事件整体记为历史（只进列表、不响不闪）。停止后悬浮球恢复演练前的实时列表并清空语音队列。
 * 宿主 `core_options_panel.js` 负责创建本模块并提供 context()（交易日与回放游标）、openSignal(event)、onChange()
 * 与 seekMinute(交易日内 HH:MM，跳全局回放游标，演练用)。
 */
window.UsMarketKlineAiStrip = (function () {
    'use strict';

    var POLL_MS = 20000;
    var FLASH_MS = 30000;
    var BREATH_MS = 1500;
    var REHEARSAL_FLASH_MS = 10000;   // 演练：新推送闪 10 秒或游标再进 3 分钟，先到为准（方案 10.14）
    var REHEARSAL_FLASH_MINUTES = 3;
    var EXTRA_FLASH_MS = 10000;        // 别处要求的临时闪烁（盘面解读点卡片闪领涨股）默认 10 秒
    var EXTRA_TAG_MS = 30000;          // 不要求一直留着时，闪完后「领涨 / 领跌」小标签再留一会儿，共 30 秒
    var MARQUEE_ROWS = 2;              // 走马灯最多两行，第三行起的条目去掉（在「全部」里看）
    var MARQUEE_PER_ROW = 5;           // 每行最多 5 条（2026-10-10 用户定：6 条会把右侧内容往右挤），满 5 条强制换行
    var TABLE_HOSTS = ['#us-market-core-options-table-host', '[data-usm-theme-members]'];
    var REVIEW_KINDS = {'纠正': 'correct', '升级': 'up', '降级': 'down', '恢复': 'restore'};

    function escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function color(name) {
        return window.QP && typeof window.QP.c === 'function' ? window.QP.c(name) : '';
    }

    function ticker(code) {
        return String(code || '').replace(/^US\./, '');
    }

    /** 回放游标 'YYYY-MM-DD HH:MM:SS' → 'HH:MM'；没有游标返回 null。 */
    function cursorMinute(cursor) {
        var match = String(cursor || '').match(/(\d{2}:\d{2})/);
        return cursor && match ? match[1] : null;
    }

    function visibleEvents(events, minute) {
        return (events || []).filter(function (event) { return !minute || event.et_minute <= minute; });
    }

    /** 推送条目（新的在前），每条挂上最近一次复核。 */
    function pushItems(events) {
        var reviews = {};
        (events || []).forEach(function (event) {
            if (event.kind !== '推送' && event.push_id != null) reviews[event.push_id] = event;
        });
        return (events || []).filter(function (event) { return event.kind === '推送'; })
            .map(function (event) { return Object.assign({}, event, {review: reviews[event.id] || null}); })
            .sort(function (a, b) { return b.ts - a.ts || b.id - a.id; });
    }

    /** 需要闪烁的股票：{code: {dir, remainingMs}}。实时按墙钟 30 秒（windowMs 可改）；回放按游标所在分钟。 */
    function flashTargets(events, options) {
        var out = {};
        var windowMs = options.windowMs || FLASH_MS;
        (events || []).forEach(function (event) {
            if (event.kind !== '推送' && event.kind !== '升级') return;
            var remaining = null;
            if (options.minute) {
                if (event.et_minute === options.minute) remaining = FLASH_MS;
            } else if (options.now - event.ts < windowMs && options.now >= event.ts) {
                remaining = windowMs - (options.now - event.ts);
            }
            // labels：闪的时候代码后面挂的小标签（个股 K 线信号写「信号」，描边样式）
            if (remaining !== null) {
                out[event.stock_code] = {dir: event.dir, remainingMs: remaining,
                    labels: [{text: '信号', dir: event.dir, solid: false}]};
            }
        });
        return out;
    }

    /**
     * 别处要求闪的股票并进来（盘面解读点卡片时闪它的领涨股）：没过期的才算。
     * extra：{code: {dir, flashUntil, until(墙钟毫秒)}}——闪到 flashUntil，小标签（领涨 / 领跌，实心样式）留到 until
     * （until 可以是 Infinity：选中期间一直留着）。这只股票同时有个股信号在闪时两个标签都挂，先领涨 / 领跌、后信号
     * （用户 10-10 晚定），闪烁取时间长的那个。返回新对象，不改入参。
     */
    function mergeExtraFlash(targets, extra, now) {
        var out = Object.assign({}, targets);
        Object.keys(extra || {}).forEach(function (code) {
            var item = extra[code];
            if (item.until <= now) return;
            // 点名有先后：多只时写「领涨1、领涨2…」，一眼看出谁是第一顺位（用户 10-10 晚）；只有一只不带序号
            var lead = {text: (item.dir === '空' ? '领跌' : '领涨') + (item.rank ? item.rank : ''), dir: item.dir, solid: true};
            var remaining = Math.max(item.flashUntil - now, 0);
            var signal = out[code];
            out[code] = signal ? {dir: signal.dir, remainingMs: Math.max(signal.remainingMs, remaining), labels: [lead].concat(signal.labels || [])}
                : {dir: item.dir, remainingMs: remaining, labels: [lead]};
        });
        return out;
    }

    /** 代码后面的小标签：领涨、领跌（实心）/ 信号（描边），各按自己的方向多红空绿；一只股票可以挂两个。 */
    function flashTagsHtml(target) {
        return (target.labels || []).map(function (label) {
            return '<span class="usm-ai-flash-tag ' + (label.solid ? 'is-solid' : 'is-outline') + (label.dir === '空' ? ' is-short' : ' is-long')
                + '" data-usm-ai-flash-tag>' + escapeHtml(label.text) + '</span>';
        }).join('');
    }

    function flashTagsKey(target) {
        return (target.labels || []).map(function (label) { return label.text + (label.dir === '空' ? '-' : '+'); }).join('|');
    }

    var FRESH_SEC = 120;
    var STALE_SEC = 900;
    var DIR_SORT_KEY = 'us-market-kline-ai-dir-sort-v2';   // v2：目录改表格后按列排序 {key, desc}（方案 10.13）
    var DIR_SORT_KEYS = {concept: 1, long: 1, short: 1, key: 1, last: 1, total: 1};
    var NOW_SEC = 60;            // 浮层时间三档：1 分钟内强调、1～3 分钟强调色、更早灰色
    var RECENT_SEC = 180;
    var POPOVER_REFRESH_MS = 15000;

    function secondsOfDay(text) {
        var parts = String(text || '').split(':').map(Number);
        return parts.length >= 2 && parts.every(isFinite) ? parts[0] * 3600 + parts[1] * 60 + (parts[2] || 0) : NaN;
    }

    /** 美东此刻是当天第几秒（实时口径的「当前时刻」）。 */
    function newYorkSeconds(now) {
        var text = new Intl.DateTimeFormat('en-GB', {timeZone: 'America/New_York', hour: '2-digit',
            minute: '2-digit', second: '2-digit', hour12: false}).format(new Date(now));
        return secondsOfDay(text);
    }

    /** 新旧：距当前时刻 2 分钟内 fresh（浅色底），超过 15 分钟 stale（灰字），其余 normal。 */
    function freshness(ageSec) {
        if (ageSec === null || !isFinite(ageSec)) return '';
        return ageSec <= FRESH_SEC ? 'fresh' : ageSec > STALE_SEC ? 'stale' : 'normal';
    }

    /** 按股票汇总推送：多 / 空次数（被复核撤回的照样计入，另记撤回数）、最后一次推送的时刻与方向。 */
    function summarize(events, nowSec) {
        var out = {};
        (events || []).forEach(function (event) {
            var item = out[event.stock_code] || (out[event.stock_code] = {code: event.stock_code, long: 0, short: 0,
                withdrawn: 0, keyPush: 0, keyUp: 0, lastSec: -1, lastHm: '', lastDir: ''});
            if (event.kind === '纠正') { item.withdrawn += 1; return; }
            // 重点 = 重点级推送 + 复核「升级为重点」（第一版把恢复也记成升级，detail 以「复核恢复」开头，不算升级）。
            if (event.kind === '升级' && event.level === '重点' && !/^复核恢复/.test(event.detail || '')) item.keyUp += 1;
            if (event.kind !== '推送') return;
            if (event.level === '重点') item.keyPush += 1;
            if (event.dir === '空') item.short += 1; else item.long += 1;
            var sec = secondsOfDay(event.et_second);
            if (sec >= item.lastSec) { item.lastSec = sec; item.lastHm = event.et_minute; item.lastDir = event.dir; }
        });
        Object.keys(out).forEach(function (code) {
            var item = out[code];
            if (!item.long && !item.short) { delete out[code]; return; }
            item.total = item.long + item.short;
            item.key = item.keyPush + item.keyUp;
            item.ageSec = isFinite(nowSec) ? Math.max(0, nowSec - item.lastSec) : null;
            item.fresh = freshness(item.ageSec);
        });
        return out;
    }

    function tagHtml(text, kind, title) {
        return '<span class="usm-ai-tag is-' + kind + '"' + (title ? ' title="' + escapeHtml(title) + '"' : '') + '>'
            + escapeHtml(text) + '</span>';
    }

    /**
     * 走马灯条目（方案 10.14）：推送按「同股同方向」合并，最近一次提醒在前，记下全部提醒时刻；
     * 每组挂最近那条推送的最近一次复核。结果按最近一次提醒从新到旧。
     */
    function marqueeGroups(events) {
        var groups = {};
        var order = [];
        pushItems(events).forEach(function (item) {
            var key = item.stock_code + '|' + item.dir;
            var group = groups[key];
            if (!group) {
                group = groups[key] = Object.assign({}, item, {key: key, times: []});
                order.push(group);
            }
            group.times.push(item.et_minute);
        });
        return order;
    }

    function itemHtml(item, nowSec, entering) {
        var dirClass = item.dir === '空' ? 'is-short' : 'is-long';
        var review = item.review;
        var badge = review ? '<span class="usm-ai-badge is-' + REVIEW_KINDS[review.kind] + '">'
            + escapeHtml(review.kind) + '</span>' : '';
        var times = item.times.slice().reverse();
        var title = ticker(item.stock_code) + ' ' + item.dir + ' · ' + item.level + '\n提醒时刻：' + times.join('、')
            + '\n' + (item.reason || '') + (review ? '\n复核 ' + review.et_second + '：' + review.kind
            + (review.detail ? '（' + review.detail + '）' : '') + (review.reason ? '\n' + review.reason : '') : '');
        var withdrawn = review && review.kind === '纠正' ? ' is-withdrawn' : '';
        var level = review && review.kind !== '纠正' ? review.level : item.level;
        var first = times.length > 1 ? '<span class="usm-ai-first">首 ' + escapeHtml(times[0]) + '</span>' : '';
        return '<button type="button" class="usm-ai-item ' + dirClass + (level === '重点' ? ' is-key' : '') + withdrawn
            + (entering ? ' is-entering' : '') + '" data-usm-ai-code="' + escapeHtml(item.stock_code)
            + '" data-usm-ai-id="' + item.id + '" title="' + escapeHtml(title) + '">'
            + timeHtml(item.et_minute, timeTier(nowSec - secondsOfDay(item.et_second))) + first
            + '<span class="usm-ai-ticker">' + escapeHtml(ticker(item.stock_code)) + '</span>'
            + '<span class="usm-ai-dir">' + escapeHtml(item.dir) + '</span>'
            + '<span class="usm-ai-level">' + escapeHtml(level) + '</span>'
            + '<span class="usm-ai-pattern">' + escapeHtml(item.pattern || '') + '</span>' + badge + '</button>';
    }

    /** 浮层时间三档：now（1 分钟内）/ recent（1～3 分钟）/ old（更早），以「当前时刻」为准。 */
    function timeTier(ageSec) {
        if (ageSec === null || !isFinite(ageSec)) return 'old';
        return ageSec <= NOW_SEC ? 'now' : ageSec <= RECENT_SEC ? 'recent' : 'old';
    }

    function timeHtml(text, tier) {
        return '<span class="usm-ai-when is-' + tier + '">' + (tier === 'now' ? '<i class="usm-ai-when-dot"></i>' : '')
            + escapeHtml(text) + '</span>';
    }

    /** 一条消息一张卡片：标题行「时间 · 代码 · 类型小标签 · 形态名（加粗）」，第二行起是理由 / 复核说明；新旧决定边框与字色。 */
    function cardHtml(event, review, nowSec) {
        var isReview = event.kind !== '推送';
        var tags = isReview
            ? tagHtml('复核·' + event.kind + (event.detail ? '（' + event.detail + '）' : ''), REVIEW_KINDS[event.kind])
            : tagHtml(event.dir, event.dir === '空' ? 'short' : 'long') + tagHtml(event.level,
                event.level === '重点' ? (event.dir === '空' ? 'short-key' : 'long-key') : 'plain')
                + (review ? tagHtml('复核·' + review.kind, REVIEW_KINDS[review.kind],
                    review.et_second + (review.detail ? ' ' + review.detail : '')) : '');
        var tier = timeTier(nowSec - secondsOfDay(event.et_second));
        var pattern = event.pattern ? '<span class="usm-ai-card-pattern">' + escapeHtml(event.pattern) + '</span>' : '';
        var body = event.reason || '';
        return '<button type="button" class="usm-ai-card is-' + tier + (isReview ? ' is-review' : '')
            + '" data-usm-ai-code="' + escapeHtml(event.stock_code) + '" data-usm-ai-id="' + event.id + '">'
            + '<span class="usm-ai-card-head">' + timeHtml(event.et_second, tier)
            + '<span class="usm-ai-ticker">' + escapeHtml(ticker(event.stock_code)) + '</span>' + tags + pattern + '</span>'
            + (body ? '<span class="usm-ai-card-body">' + escapeHtml(body) + '</span>' : '') + '</button>';
    }

    var DIR_COLUMNS = [{key: 'concept', label: '概念'}, {key: 'code', label: '代码'}, {key: 'long', label: '多'},
        {key: 'short', label: '空'}, {key: 'key', label: '重点'}, {key: 'last', label: '末次'}];

    /** 目录排序：默认多 + 空合计降序、再按末次；概念按该方向在目录里的只数、再按方向名。 */
    function sortDirectory(items, sort) {
        var sign = sort.desc ? -1 : 1;
        var value = function (item) {
            return sort.key === 'last' ? item.lastSec : sort.key === 'total' ? item.total : item[sort.key];
        };
        return items.slice().sort(function (a, b) {
            if (sort.key === 'concept') {
                return sign * ((a.conceptCount - b.conceptCount) || String(b.concept).localeCompare(String(a.concept)))
                    || b.total - a.total;
            }
            return sign * (value(a) - value(b)) || b.total - a.total || b.lastSec - a.lastSec;
        });
    }

    function directoryRowHtml(item, active) {
        var note = item.withdrawn ? '（其中被复核撤回 ' + item.withdrawn + ' 条）' : '';
        var concept = item.conceptCell;
        var count = function (value, kind, title) {
            return '<td class="usm-ai-num"' + (value ? ' title="' + escapeHtml(title) + '"' : '') + '>'
                + (value ? '<span class="usm-ai-count is-' + kind + '">' + value + '</span>' : '') + '</td>';
        };
        return '<tr class="usm-ai-dir-row' + (active ? ' is-active' : '') + '" data-usm-ai-dir="' + escapeHtml(item.code) + '">'
            + '<td class="usm-ai-concept"' + (concept ? ' style="background:' + concept.bg + ';color:' + concept.color + '"' : '')
            + '>' + (concept ? concept.text : '—') + '</td>'
            + '<td class="usm-ai-ticker">' + escapeHtml(ticker(item.code)) + '</td>'
            + count(item.long, 'long', '多信号 ' + item.long + ' 条' + note)
            + count(item.short, 'short', '空信号 ' + item.short + ' 条' + note)
            + count(item.key, 'key', '重点级推送 ' + item.keyPush + ' 次，复核升级为重点 ' + item.keyUp + ' 次')
            + '<td>' + timeHtml(item.lastHm, item.tier) + '</td></tr>';
    }

    var HELP_HTML = '<div class="qp-help-title">AI 盯盘</div>'
        + '<div class="qp-help-intro">开盘头两小时每分钟让模型看一遍 5 分钟 K 线，出现新形态就提醒一次。</div>'
        + '<div class="qp-help-list">'
        + '<div class="qp-help-item"><span class="qp-help-key">盯盘条</span><span class="qp-help-desc">同一只股同一方向的提醒合成一条，点一条打开它的 K 线和提醒时刻。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">全部</span><span class="qp-help-desc">按股票汇总所有提醒，点一行只看这只股。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">闪烁</span><span class="qp-help-desc">刚推送的股票在表里闪 30 秒，多红空绿。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">回放 / 演练</span><span class="qp-help-desc">回放只显示游标之前的提醒，演练会让游标自己往前走并播报。</span></div>'
        + '</div><div class="qp-help-note">只说正在走什么形态，不代表之后还会涨。</div>';
    if (window.HelpPopover && typeof window.HelpPopover.register === 'function') {
        window.HelpPopover.register('us-market-kline-ai-info', HELP_HTML);
    }

    class Strip {
        constructor(scope, options) {
            this.scope = scope;
            this.options = options || {};
            this.host = scope ? scope.querySelector('[data-usm-ai-strip]') : null;
            this.events = [];
            this.loadedDay = null;
            this.contextKey = null;
            this.filter = '';
            this.popover = null;
            this.lastPoll = 0;
            this.extraFlash = {};          // 别处要求临时闪的股票（flashStocks）：{code: {dir, until}}
            this.rehearsalSeen = null;     // 演练中已交给悬浮球的事件号（含开始 / 跳转时记为历史的）
            this.rehearsalCrossed = {};    // 演练中新跨过的事件号 → 跨过时的墙钟毫秒（表格闪烁用）
            if (!this.host) return;
            this.rehearsal = window.UsMarketKlineAiRehearsal && typeof this.options.seekMinute === 'function'
                ? new window.UsMarketKlineAiRehearsal({
                    context: () => this._context(),
                    seek: (minute) => this.options.seekMinute(minute),
                    onState: (state) => this._onRehearsal(state),
                }) : null;
            this._applyColors();
            this.host.addEventListener('click', (event) => this._onClick(event));
            // 主表 / 成分股表「AI信号」格子里的文字：在容器捕获阶段拦下，打开浮层并选中这只股票，
            // 不让整行的点击委托（打开 T 形看板）再执行（方案 10.9）。
            this._signalLink = (event) => {
                var link = event.target.closest && event.target.closest('[data-usm-ai-open]');
                if (!link || this.host.contains(link)) return;
                event.stopPropagation();
                event.preventDefault();
                this.focusStock(link.dataset.usmAiOpen);
            };
            this.scope.addEventListener('click', this._signalLink, true);
            this._outside = (event) => {
                var link = event.target.closest && event.target.closest('[data-usm-ai-open]');
                if (this.popover && !link && !this.popover.contains(event.target) && !this.host.contains(event.target)) {
                    this._closePopover();
                }
            };
            document.addEventListener('pointerdown', this._outside);
            this._keydown = (event) => { if (event.key === 'Escape') this._closePopover(); };   // 选中行保留
            document.addEventListener('keydown', this._keydown);
            this._resize = () => this._refit();
            window.addEventListener('resize', this._resize);
            document.addEventListener('scroll', this._resize, true);   // 捕获阶段：页面和内部容器的横向滚动都算
            // 盯盘条宽度跟随表格：切视图、表格列变化、热力图收起都会改宽度，不触发窗口事件，所以盯住盯盘条自身尺寸
            this._sizeObserver = typeof ResizeObserver === 'function' && this.host
                ? new ResizeObserver(() => this._refit()) : null;
            if (this._sizeObserver) this._sizeObserver.observe(this.host);
            this._observer = typeof MutationObserver === 'function'
                ? new MutationObserver(() => this._scheduleDecorate()) : null;
            this._observeTables();
            this._timer = setInterval(() => this._tick(), 1000);
            this._tick();
        }

        /** 体系色写成 CSS 变量；浮层挂在 body 上、不在核心期权容器里，所以也要单独写一份。 */
        _applyColors(target) {
            target = target || this.scope;
            var vars = {'--usm-ai-long': 'RED_HEAVY', '--usm-ai-short': 'GREEN_HEAVY', '--usm-ai-long-pale': 'RED_PALE',
                '--usm-ai-short-pale': 'GREEN_PALE', '--usm-ai-muted': 'GREY_6', '--usm-ai-line': 'GREY_3',
                '--usm-ai-correct': 'GREY_HEAVY', '--usm-ai-up': 'ORANGE_HEAVY', '--usm-ai-down': 'BLUE_HEAVY',
                '--usm-ai-restore': 'GREY_PURPLE_8', '--usm-ai-text': 'BLACK'};
            Object.keys(vars).forEach((key) => {
                var value = color(vars[key]);
                if (value) target.style.setProperty(key, value);
            });
        }

        _context() {
            var context = typeof this.options.context === 'function' ? this.options.context() || {} : {};
            var minute = cursorMinute(context.cursor);
            var realtime = !context.tradeDate || context.tradeDate === '实时';
            return {realtime: realtime, day: realtime ? '实时' : String(context.tradeDate), minute: minute,
                key: (realtime ? '实时' : context.tradeDate) + '|' + (minute || '')};
        }

        _tick() {
            var context = this._context();
            var now = Date.now();
            var dayChanged = context.day !== this.loadedDay;
            var hidden = typeof document !== 'undefined' && document.hidden;   // 页面不可见只暂停实时轮询
            var poll = context.realtime && !hidden && now - this.lastPoll >= POLL_MS;
            if (dayChanged || poll) {
                this.lastPoll = now;
                this._load(context.day);
            }
            if (context.key !== this.contextKey) {
                this.contextKey = context.key;
                this.render();
            } else {
                this._decorate();     // 实时日按墙钟更新闪烁剩余时间
                // 浮层开着时实时每 15 秒重画一次，时间三档与卡片边框跟着当前美东时间走；回放 / 演练跟游标重画。
                if (context.realtime && now - (this._stripAt || 0) >= POPOVER_REFRESH_MS) {
                    var current = visibleEvents(this.events, context.minute);
                    this._renderItems(current, context);
                    if (this.popover) this._renderPopover(current);
                }
            }
            if (this.rehearsal) this.rehearsal.mount(context);   // 放在重画之后：重画里切实时会先停掉演练
        }

        _load(day) {
            if (!window.QP || typeof window.QP.fetchJson !== 'function') return Promise.resolve();
            var url = '/api/us_market/kline_ai/events?trade_date=' + encodeURIComponent(day);
            var dayChanged = day !== this.loadedDay;
            if (dayChanged) { this.loadedDay = day; this.events = []; this.eventsKey = ''; }
            return window.QP.fetchJson(url, {silent403: true, pagePerf: false}).then((data) => {
                if (this.loadedDay !== day || !data || !Array.isArray(data.events)) return;
                var last = data.events[data.events.length - 1];
                var key = data.events.length + ':' + (last ? last.id : '');
                if (key === this.eventsKey) return;          // 轮询拿到同一份事件：不重画、不通知宿主
                this.eventsKey = key;
                this.events = data.events;
                this.render();
            }).catch(() => { /* 下一轮再取；盯盘条保持上一份 */ });
        }

        render() {
            if (!this.host) return;
            var context = this._context();
            if (this.rehearsal) this.rehearsal.sync(context);   // 切日停止、拖游标记为跳转
            var visible = visibleEvents(this.events, context.minute);
            this._renderItems(visible, context);
            if (this.popover) this._renderPopover(visible);
            this._publish(visible, context);     // 先交悬浮球：演练要在这里记下新跨过的事件，闪烁才有依据
            this._decorate();
            if (typeof this.options.onChange === 'function') this.options.onChange();   // 宿主重画主表的两列
        }

        /**
         * 走马灯（方案 10.14）：同股同方向合并、最近一次提醒在最左，最多两行、每行最多 5 条，宽度不够时两行内放得下几条
         * 放几条（放不下的在「全部」里）；
         * 新出现的条目从左滑入，时间按 1 / 3 分钟分三档。实时每 15 秒单独重画一次，让时间档位跟着走。
         */
        _renderItems(visible, context) {
            var nowSec = this._nowSec(context);
            var groups = marqueeGroups(visible);
            var previous = this._shownKeys;
            var shown = {};
            var body = groups.length ? groups.slice(0, MARQUEE_ROWS * MARQUEE_PER_ROW).map(function (group, index) {
                var key = group.key + '|' + group.id;
                shown[key] = true;
                var rowBreak = index > 0 && index % MARQUEE_PER_ROW === 0 ? '<span class="usm-ai-row-break"></span>' : '';
                return rowBreak + itemHtml(group, nowSec, Boolean(previous) && !previous[key]);
            }).join('') : '<span class="usm-ai-empty">' + (context.minute ? context.minute + ' 前暂无提示' : '今天暂无提示')
                + '</span>';
            this._shownKeys = shown;
            var sums = summarize(visible, nowSec);
            var fresh = Object.keys(sums).some(function (code) { return sums[code].fresh === 'fresh'; });
            var more = '<button type="button" class="usm-ai-more" data-usm-ai-more aria-haspopup="dialog">全部 '
                + visible.length + ' ▾' + (fresh ? '<span class="usm-ai-more-dot" title="2 分钟内有新推送"></span>' : '')
                + '</button>';
            this.host.innerHTML = '<span class="usm-ai-items">' + body + '</span>' + more;
            this._fitItems();
            this._stripAt = Date.now();
        }

        /**
         * 放不下的条目整条去掉（不留半截）：条目自动换行，排到第三行的连同后面更旧的一起去掉，保证新的在前、顺序不断。
         * 换行宽度按用户实际看得到的宽度算：盯盘条右边界与视口右边界取小，页面横向滚动或窗口比表格窄时，条目在看得到的
         * 范围内换行，「全部」按钮紧跟其后也留在可见范围内。盯盘条本身的宽度由样式跟随表格，不参与撑宽版面。没有布局信息时不动。
         */
        _fitItems() {
            var box = this.host.querySelector('.usm-ai-items');
            if (!box || !box.clientWidth) return;
            var host = this.host.getBoundingClientRect();
            var visibleRight = Math.min(host.right, window.innerWidth);
            this._fitKey = this._visibleKey();
            box.style.maxWidth = '';
            if (visibleRight < host.right) {
                var rect = box.getBoundingClientRect();
                var tail = host.right - rect.right;   // 「全部」按钮与间距占的宽度
                box.style.maxWidth = Math.max(0, visibleRight - tail - rect.left) + 'px';
            }
            var nodes = Array.from(box.querySelectorAll('.usm-ai-item'));
            var rows = [];
            var cut = nodes.findIndex(function (node, index) {
                if (rows.indexOf(node.offsetTop) < 0) rows.push(node.offsetTop);   // offsetTop 不受滑入动画位移影响
                return index > 0 && rows.length > MARQUEE_ROWS;
            });
            if (cut > 0) nodes.slice(cut).forEach(function (node) { node.remove(); });
        }

        /** 盯盘条左边界与可见右边界（盯盘条右边界与视口右边界取小），变了才需要重新换行裁剪。 */
        _visibleKey() {
            var host = this.host.getBoundingClientRect();
            return Math.round(host.left) + '|' + Math.round(Math.min(host.right, window.innerWidth));
        }

        /** 窗口缩放、页面或容器横向滚动后，可见宽度变了才重画走马灯（每帧最多一次）。 */
        _refit() {
            if (this._refitPending || !this.host) return;
            this._refitPending = true;
            var run = () => {
                this._refitPending = false;
                var box = this.host.querySelector('.usm-ai-items');
                if (!box || !box.clientWidth) return;
                if (this._visibleKey() !== this._fitKey) {
                    var context = this._context();
                    this._renderItems(visibleEvents(this.events, context.minute), context);
                }
            };
            if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run); else setTimeout(run, 0);
        }

        /** 「当前时刻」是当天第几秒：回放取游标分钟的末尾，实时取美东此刻。 */
        _nowSec(context) {
            context = context || this._context();
            return context.minute ? secondsOfDay(context.minute + ':59') : newYorkSeconds(Date.now());
        }

        /** 当前可见事件按股票汇总（回放只算游标前），主表两列与浮层目录共用。 */
        summaries() {
            var context = this._context();
            return summarize(visibleEvents(this.events, context.minute), this._nowSec(context));
        }

        /** 给表格行补「AI信号」「AI末次」两列的值（返回新对象，不改输入）；排序值：信号数相同再比最近时刻。 */
        decorateRows(rows) {
            var sums = this.summaries();
            return (rows || []).map(function (row) {
                var item = sums[row && row.stock_code];
                return Object.assign({}, row, item ? {ai_signal: item.total + item.lastSec / 100000,
                    ai_last: item.lastSec, ai_summary: item} : {ai_signal: null, ai_last: null, ai_summary: null});
            });
        }

        _publish(visible, context) {
            var ball = window.AlertFloatingBall;
            var rehearsing = this.rehearsal && this.rehearsal.active();
            if (rehearsing) this._trackRehearsal(visible);
            if (ball && typeof ball.setUsKlineAiEvents === 'function') {
                ball.setUsKlineAiEvents(visible, {live: rehearsing || (context.realtime && !context.minute),
                    minute: context.minute, rehearsal: rehearsing ? {reset: this._rehearsalReset,
                        nowSec: this._nowSec(context)} : null});
            }
            this._rehearsalReset = false;
        }

        /** 演练：开始或跳转后把当前可见事件全部记为历史；之后游标新跨过的事件记下跨过时刻，供表格闪烁走实时那支。 */
        _trackRehearsal(visible) {
            this._rehearsalReset = this.rehearsal.takeReset() || !this.rehearsalSeen;
            if (this._rehearsalReset) {
                this.rehearsalSeen = {};
                this.rehearsalCrossed = {};
            }
            var now = Date.now();
            visible.forEach((event) => {
                if (this.rehearsalSeen[event.id]) return;
                this.rehearsalSeen[event.id] = true;
                if (!this._rehearsalReset) this.rehearsalCrossed[event.id] = now;
            });
        }

        _onRehearsal(state) {
            if (state === 'start' || state === 'tick') {
                if (state === 'start') this.contextKey = null;   // 起点就是当前游标时也要立即按演练口径重画
                this._tick();
            } else if (state === 'stop') {
                this.rehearsalSeen = null;
                this.rehearsalCrossed = {};
                var ball = window.AlertFloatingBall;
                if (ball && typeof ball.setUsKlineAiRehearsal === 'function') ball.setUsKlineAiRehearsal(false);
                this.contextKey = null;      // 下一秒按回放口径重画，悬浮球回到只读列表
            }
        }

        _onClick(event) {
            var more = event.target.closest('[data-usm-ai-more]');
            if (more) {
                if (this.popover) this._closePopover(); else { this.filter = ''; this._openPopover(more); }
                return;
            }
            // 点盯盘条（方案 10.14）：不跳时间，主表与成分股表这只股票设为选中并滚到可见，同时打开「全部」浮层选中它；
            // 10-08 晚起同时在右侧打开这只股票，分钟 K 与分时上用品红箭头标出这一条的全部提醒时刻。
            var item = event.target.closest('[data-usm-ai-code]');
            if (!item) return;
            var code = item.dataset.usmAiCode;
            if (typeof this.options.selectStock === 'function') this.options.selectStock(code);
            this.focusStock(code);
            if (typeof this.options.showSignals === 'function') {
                this.options.showSignals(code, this._signalMarks(code, Number(item.dataset.usmAiId)));
            }
        }

        /** 被点的走马灯条目（同股同方向合并）里每次提醒一个箭头：时刻、方向，以及「多 · 重点 · 形态」。 */
        _signalMarks(code, id) {
            var context = this._context();
            var group = marqueeGroups(visibleEvents(this.events, context.minute)).find(function (item) {
                return item.stock_code === code && item.id === id;
            });
            if (!group) return [];
            var level = group.review && group.review.kind !== '纠正' ? group.review.level : group.level;
            var text = group.dir + ' · ' + level + (group.pattern ? ' · ' + group.pattern : '');
            return group.times.map(function (time) { return {time: time, dir: group.dir, text: text}; });
        }

        /** 点信号：切到核心期权视图，交给宿主跳时间（回放）或标 K 线（实时）并打开个股，再定位主表行。 */
        _openSignal(id) {
            var event = this.events.find(function (item) { return item.id === id; });
            if (!event) return;
            var tab = this.scope.querySelector('[data-usm-core-view="options"]');
            if (tab && !tab.classList.contains('active')) tab.click();
            if (typeof this.options.openSignal === 'function') this.options.openSignal(event);
            else if (typeof this.options.openStock === 'function') this.options.openStock(event.stock_code);
            var row = this.scope.querySelector('#us-market-core-options-table-host tr[data-stock-code="'
                + event.stock_code + '"]');
            if (row && typeof row.scrollIntoView === 'function') row.scrollIntoView({block: 'center', behavior: 'smooth'});
        }

        /** 打开「全部」浮层并在目录里选中这只股票；浮层已开着就直接切过去。 */
        focusStock(code) {
            this.filter = code;
            if (this.popover) {
                this._renderPopover(visibleEvents(this.events, this._context().minute));
                return;
            }
            var anchor = this.host && this.host.querySelector('[data-usm-ai-more]');
            if (anchor) this._openPopover(anchor);
        }

        _dirSort() {
            try {
                var saved = JSON.parse(localStorage.getItem(DIR_SORT_KEY) || 'null');
                if (saved && DIR_SORT_KEYS[saved.key]) return {key: saved.key, desc: saved.desc !== false};
            } catch (_) { /* 用默认 */ }
            return {key: 'total', desc: true};
        }

        /** 点表头：换列默认降序，同一列再点反向；存本机。 */
        _toggleSort(key) {
            var current = this._dirSort();
            var next = {key: key, desc: current.key === key ? !current.desc : true};
            try { localStorage.setItem(DIR_SORT_KEY, JSON.stringify(next)); } catch (_) { /* 只影响本次 */ }
        }

        _openPopover(anchor) {
            var popover = document.createElement('div');
            popover.className = 'usm-ai-popover';
            popover.setAttribute('role', 'dialog');
            popover.setAttribute('aria-label', 'AI 盯盘全部信号');
            popover.addEventListener('click', (event) => {
                var sort = event.target.closest('[data-usm-ai-sort]');
                var dir = event.target.closest('[data-usm-ai-dir]');
                var row = event.target.closest('[data-usm-ai-id]');
                if (sort) {
                    this._toggleSort(sort.dataset.usmAiSort);
                } else if (dir) {
                    var code = dir.dataset.usmAiDir;
                    this.filter = !code || code === this.filter ? '' : code;
                } else if (row) {
                    this._openSignal(Number(row.dataset.usmAiId));
                    return;
                } else {
                    return;
                }
                this._renderPopover(visibleEvents(this.events, this._context().minute));
            });
            document.body.appendChild(popover);
            this.popover = popover;
            this._renderPopover(visibleEvents(this.events, this._context().minute));
            var width = Math.min(940, window.innerWidth - 24);
            if (typeof window.computeAnchoredBox !== 'function') return;
            var box = window.computeAnchoredBox(anchor, {width: width, anchorBelow: true, verticalGap: 6, height: 460});
            // 纵向与缩放补偿用公共锚定定位；横向改成浮层右边与「全部」按钮右边对齐、向左展开，放不下时收回可视区（方案 10.9）。
            var zoom = box.zoom || 1;
            var viewport = window.innerWidth / zoom;
            var left = Math.max(8, Math.min(anchor.getBoundingClientRect().right / zoom - box.width, viewport - box.width - 8));
            popover.style.cssText = 'position:fixed; left:' + left + 'px; top:' + box.top + '; transform:'
                + box.transform + '; width:' + box.width + 'px; max-height:' + box.maxHeight + 'px;';
            this._applyColors(popover);      // cssText 会清掉之前写的变量，放在它之后
        }

        /** 目录各行：汇总 + 概念（主表同一来源，按该方向在目录里的只数着色，复用主表方向列的着色函数）。 */
        _directoryItems(sums, nowSec) {
            var style = window.UsMarketCoreOptionsPanel && window.UsMarketCoreOptionsPanel.conceptStyle;
            var source = typeof this.options.conceptRows === 'function' ? this.options.conceptRows() || [] : [];
            var byCode = {};
            source.forEach(function (row) { if (row && row.stock_code) byCode[row.stock_code] = row; });
            var items = Object.keys(sums).map(function (code) {
                var item = Object.assign({}, sums[code]);
                item.focus_directions = byCode[code] ? byCode[code].focus_directions || '' : '';
                item.concept = style ? style.primaryConcept(item) : '';
                item.tier = timeTier(nowSec - item.lastSec);
                return item;
            });
            var counts = {};
            items.forEach(function (item) { if (item.concept) counts[item.concept] = (counts[item.concept] || 0) + 1; });
            items.forEach(function (item) { item.conceptCount = counts[item.concept] || 0; });
            return {items: items, style: style};
        }

        /** 浮层 = 左目录表格（概念 | 代码 | 多 | 空 | 重点 | 末次，点表头排序，点一行只看这只）+ 右边消息卡片。 */
        _renderPopover(visible) {
            var nowSec = this._nowSec();
            var sums = summarize(visible, nowSec);
            var sort = this._dirSort();
            var built = this._directoryItems(sums, nowSec);
            var items = sortDirectory(built.items, sort);
            if (built.style) {
                built.style.decorateConceptMeta(items);       // 按排好的顺序算只数排名与相邻组交替色
                items.forEach(function (item) {
                    item.conceptCell = item.concept ? built.style.coreConceptCell(item.focus_directions, item) : null;
                });
            }
            if (this.filter && !sums[this.filter]) this.filter = '';
            var reviews = {};
            visible.forEach(function (event) { if (event.kind !== '推送' && event.push_id != null) reviews[event.push_id] = event; });
            var rows = visible.filter((event) => !this.filter || event.stock_code === this.filter)
                .slice().sort(function (a, b) { return b.ts - a.ts || b.id - a.id; });
            var head = DIR_COLUMNS.map(function (column) {
                if (column.key === 'code') return '<th>' + column.label + '</th>';
                var active = sort.key === column.key;
                return '<th class="is-sortable' + (active ? ' is-active' : '') + '" data-usm-ai-sort="' + column.key
                    + '" aria-sort="' + (active ? (sort.desc ? 'descending' : 'ascending') : 'none') + '">' + column.label
                    + (active ? (sort.desc ? ' ▼' : ' ▲') : '') + '</th>';
            }).join('');
            var keep = this._popoverScroll();
            this.popover.innerHTML = '<div class="usm-ai-popover-head"><strong>AI 盯盘 · 全部 ' + visible.length
                + ' 条</strong></div><div class="usm-ai-popover-body"><aside class="usm-ai-directory" aria-label="按股票汇总">'
                + '<div class="usm-ai-dir-head"><span>共 ' + items.length + ' 只</span>'
                + '<button type="button" class="usm-ai-dir-all' + (this.filter ? '' : ' is-active')
                + '" data-usm-ai-dir="">全部</button></div>'
                + '<table class="usm-ai-dir-table"><thead><tr>' + head + '</tr></thead><tbody>'
                + items.map((item) => directoryRowHtml(item, item.code === this.filter)).join('')
                + '</tbody></table></aside><div class="usm-ai-popover-list">'
                + (rows.length ? rows.map(function (event) {
                    return cardHtml(event, event.kind === '推送' ? reviews[event.id] : null, nowSec);
                }).join('') : '<div class="usm-ai-empty">暂无</div>') + '</div></div>';
            this._popoverScroll(keep);
            this._popoverAt = Date.now();
        }

        /** 重画前记下两栏的滚动位置，重画后放回（实时每 15 秒、演练每分钟都会重画）。 */
        _popoverScroll(restore) {
            var parts = ['.usm-ai-directory', '.usm-ai-popover-list'].map((selector) => this.popover.querySelector(selector));
            if (!restore) return parts.map(function (node) { return node ? node.scrollTop : 0; });
            parts.forEach(function (node, index) { if (node) node.scrollTop = restore[index]; });
            return restore;
        }

        _closePopover() {
            if (this.popover) this.popover.remove();
            this.popover = null;
        }

        /**
         * 让几只股票在主表与成分股表里闪一会儿（盘面解读点卡片、图标或色块时闪这张卡片的领涨股，2026-10-10 晚用户定：
         * 个股信号只在信号那一分钟闪，直接跳到别的分钟看不出谁在领涨）。dir：'多' 红、'空' 绿；再调用会替换上一批。
         * 闪的同时代码后面挂「领涨 / 领跌」小标签（sticky 时一直留到下一次调用，否则闪完再留一会儿）；个股信号的闪烁挂
         * 「信号」，两者同时有就都挂。
         */
        flashStocks(codes, dir, options) {
            var now = Date.now();
            var flashMs = (options && options.ms) || EXTRA_FLASH_MS;
            // sticky：标签一直留到下一次调用（盘面解读选中期间留着，取消选中时传空数组清掉）；否则闪完再留一会儿
            var until = options && options.sticky ? Infinity : now + Math.max(flashMs, EXTRA_TAG_MS);
            this.extraFlash = {};
            (codes || []).forEach((code, index) => {
                this.extraFlash[code] = {dir: dir === '空' ? '空' : '多', flashUntil: now + flashMs, until: until,
                    rank: codes.length > 1 ? index + 1 : 0};      // 按传入顺序（模型点名的先后）编号
            });
            // 上一批的闪烁样式先去掉，让新的一批从头闪
            TABLE_HOSTS.forEach((selector) => {
                var host = this.scope.querySelector(selector);
                if (!host) return;
                host.querySelectorAll('.usm-ai-flash').forEach(function (node) {
                    node.classList.remove('usm-ai-flash');
                    node.style.removeProperty('--usm-ai-breaths');
                });
            });
            this._decorate();
        }

        _observeTables() {
            if (!this._observer) return;
            TABLE_HOSTS.forEach((selector) => {
                var node = this.scope.querySelector(selector);
                if (node) this._observer.observe(node, {childList: true, subtree: true});
            });
        }

        _scheduleDecorate() {
            if (this._decoratePending) return;
            this._decoratePending = true;
            var run = () => { this._decoratePending = false; this._decorate(); };
            if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run); else setTimeout(run, 0);
        }

        /** 给主表与成分股表里需要闪的股票加双呼吸；动画次数按剩余时间算，表格重画后由观察器补上。 */
        _decorate() {
            var context = this._context();
            var visible = visibleEvents(this.events, context.minute);
            var crossed = this.rehearsalCrossed;
            // 演练（方案 10.14）：新跨过的推送 / 升级按跨过时的墙钟闪 10 秒，或游标再前进 3 分钟就停，先到为准；
            // 走的仍是实时那支（剩余时间算动画次数）。实时盘中仍是 30 秒。
            var nowMinute = secondsOfDay(context.minute) / 60;
            var targets = this.rehearsal && this.rehearsal.active()
                ? flashTargets(visible.filter(function (event) {
                    return crossed[event.id] && nowMinute - secondsOfDay(event.et_minute) / 60 < REHEARSAL_FLASH_MINUTES;
                }).map(function (event) {
                    return Object.assign({}, event, {ts: crossed[event.id]});
                }), {minute: null, now: Date.now(), windowMs: REHEARSAL_FLASH_MS})
                : flashTargets(visible, {minute: context.minute, now: Date.now()});
            targets = mergeExtraFlash(targets, this.extraFlash, Date.now());
            TABLE_HOSTS.forEach((selector) => {
                var host = this.scope.querySelector(selector);
                if (!host) return;
                host.querySelectorAll('.usm-ai-flash').forEach(function (node) {
                    var row = node.closest('tr[data-stock-code]');
                    var target = row && targets[row.dataset.stockCode];
                    if (!target || target.remainingMs <= 0) {      // 不该闪了（或只剩标签）
                        node.classList.remove('usm-ai-flash');
                        node.style.removeProperty('--usm-ai-breaths');
                    }
                });
                // 小标签（用户 10-10 晚：闪的时候说明为什么闪）：不在目标里的去掉，标签组合变了的整组重挂
                host.querySelectorAll('[data-usm-ai-flash-tags]').forEach(function (group) {
                    var row = group.closest('tr[data-stock-code]');
                    var target = row && targets[row.dataset.stockCode];
                    if (!target || group.getAttribute('data-usm-ai-flash-tags') !== flashTagsKey(target)) group.remove();
                });
                Object.keys(targets).forEach(function (code) {
                    var target = targets[code];
                    var breaths = Math.max(1, Math.ceil(target.remainingMs / BREATH_MS));
                    host.querySelectorAll('tr[data-stock-code="' + code + '"]').forEach(function (row) {
                        row.querySelectorAll('.us-market-realtime-ticker, .us-market-realtime-stock').forEach(function (node) {
                            node.style.setProperty('--usm-alert-tone', target.dir === '空'
                                ? 'var(--usm-ai-short)' : 'var(--usm-ai-long)');
                            if (target.remainingMs > 0 && !node.classList.contains('usm-ai-flash')) {
                                node.style.setProperty('--usm-ai-breaths', String(breaths));
                                node.classList.add('usm-ai-flash');
                            }
                        });
                        var ticker = row.querySelector('.us-market-realtime-ticker');
                        if (ticker && !row.querySelector('[data-usm-ai-flash-tags]')) {
                            ticker.insertAdjacentHTML('afterend', '<span class="usm-ai-flash-tags" data-usm-ai-flash-tags="'
                                + escapeHtml(flashTagsKey(target)) + '">' + flashTagsHtml(target) + '</span>');
                        }
                    });
                });
            });
        }

        destroy() {
            if (this.rehearsal) this.rehearsal.destroy();
            if (this._timer) clearInterval(this._timer);
            if (this._observer) this._observer.disconnect();
            if (this._sizeObserver) this._sizeObserver.disconnect();
            document.removeEventListener('pointerdown', this._outside);
            document.removeEventListener('keydown', this._keydown);
            window.removeEventListener('resize', this._resize);
            document.removeEventListener('scroll', this._resize, true);
            if (this._signalLink) this.scope.removeEventListener('click', this._signalLink, true);
            this._closePopover();
        }
    }

    Strip.helpers = {cursorMinute: cursorMinute, visibleEvents: visibleEvents, pushItems: pushItems, marqueeGroups: marqueeGroups,
        flashTargets: flashTargets, summarize: summarize, freshness: freshness, mergeExtraFlash: mergeExtraFlash};
    return Strip;
})();
