/**
 * QPFetchQueue — 页面级取数排队器（P0-QuantPlay网站性能与VPS接入 · S3 规则 1，2026-10-31）。
 *
 * 由 qp_fetch.js 的 QP.fetchJson 调用，业务代码一般不直接用。规则：
 *   - 每个请求带优先级 P0 / P1 / P2（classify 按地址判定，调用方可用 opts.priority 覆盖）；
 *   - 每个页面（一级 Tab 实例，美股几个工作区共用一页）同时在途最多 4 个；空出来先发 P0，再 P1，最后 P2，同级先来先发；
 *   - P2 等这一页切进来后的 P0、P1 首轮请求都回来才放行（最多等 5 秒，防饿死）；
 *     「所在区域可见才取」由调用方判断（例如多日图的 IntersectionObserver），不在这里做；
 *   - 切到别的页面（activate）时，旧页面还在排队、没发出去的请求直接丢掉：Promise 以
 *     name='AbortError'、qpDropped=true 的错误结束。调用方不要把它当失败报错（BaseTab 已静默处理）；
 *     页面记下「有请求被丢弃」，切回来时 BaseTab 据此立即重取（wasDroppedSince）。
 *     已经发出去的请求照常收完、照常进各自缓存（不中途取消）。
 *
 * 不进排队器的请求（qp_fetch 判断）：opts.pagePerf === false 的后台 / 全局组件请求
 * （两路语音、告警浮球、会话检查等），opts.queue === false，以及不在主页面（没有一级 Tab 控制器）的页面。
 *
 * 对外：window.QPFetchQueue；node 沙箱可 require。
 */
(function () {
    'use strict';

    var MAX_INFLIGHT_PER_PAGE = 4;
    var P2_HOLD_MAX_MS = 5000;
    var RANK = {P0: 0, P1: 1, P2: 2};

    // 优先级归属（总纲第五节）。没列到的接口一律 P1。
    var P0_PREFIXES = ['/api/intraday_timeline', '/api/index_option'];   // A股盯盘、股指盯盘
    var AUCTION_P0_PREFIXES = ['/api/bid_', '/api/cn_ai_market_read/day'];   // 竞价页四张表、竞价解读
    // 今日拉升、今日涨停、昨日涨停、前排龙种：竞价窗口内 P0，其他时间 P1
    var AUCTION_P0_FILTER_KEYS = ['intraday_abn', 'today_zt', 'prev_zt_perform', 'top20_dragons'];
    var P2_PREFIXES = ['/api/chart/', '/api/concept_radar'];   // 多日图九张图、概念雷达 / 关注概念

    var _pages = new Map();
    var _activePage = null;

    // 与 BaseTab 的「上次取数时刻」用同一个市场时钟，wasDroppedSince 才能直接比较
    function _now() {
        var policy = typeof window !== 'undefined' ? window.QPRefreshPolicy : null;
        return policy ? policy.now() : Date.now();
    }

    function _path(url) {
        var text = String(url || '');
        var start = text.indexOf('/api/');
        return start >= 0 ? text.slice(start) : text;
    }

    function _startsWithAny(path, prefixes) {
        return prefixes.some(function (prefix) { return path.indexOf(prefix) === 0; });
    }

    function _inAuctionWindow() {
        var policy = typeof window !== 'undefined' ? window.QPRefreshPolicy : null;
        return !!(policy && policy.isAuctionWindow());
    }

    /** 按地址判定优先级。 */
    function classify(url) {
        var path = _path(url);
        if (_startsWithAny(path, P0_PREFIXES)) return 'P0';
        if (_startsWithAny(path, P2_PREFIXES)) return 'P2';
        var auctionCritical = _startsWithAny(path, AUCTION_P0_PREFIXES);
        if (!auctionCritical && path.indexOf('/api/filter_table') === 0) {
            var match = /[?&]filter_key=([^&#]+)/.exec(path);
            auctionCritical = !!match && AUCTION_P0_FILTER_KEYS.indexOf(decodeURIComponent(match[1])) >= 0;
        }
        if (auctionCritical) return _inAuctionWindow() ? 'P0' : 'P1';
        return 'P1';
    }

    function _page(key) {
        var page = _pages.get(key);
        if (!page) {
            page = {key: key, inflight: 0, highPending: 0, queue: [], firstRoundDone: false,
                activatedAt: _now(), droppedAt: 0, holdTimer: null, settleTimer: null};
            _pages.set(key, page);
        }
        return page;
    }

    function _droppedError() {
        var error = new Error('页面已切走，排队中的请求已取消');
        error.name = 'AbortError';
        error.qpDropped = true;
        return error;
    }

    /** 首轮判定放到下一个宏任务：P0/P1 回来后紧接着渲染又发的 P0/P1 也算首轮。 */
    function _checkFirstRound(page) {
        if (page.firstRoundDone || page.highPending > 0 || page.settleTimer) return;
        page.settleTimer = setTimeout(function () {
            page.settleTimer = null;
            if (page.highPending > 0 || page.firstRoundDone) return;
            page.firstRoundDone = true;
            _pump(page);
        }, 0);
    }

    function _p2Allowed(page) {
        return page.firstRoundDone || _now() - page.activatedAt >= P2_HOLD_MAX_MS;
    }

    function _pickNext(page) {
        var best = -1;
        for (var i = 0; i < page.queue.length; i++) {
            var entry = page.queue[i];
            if (entry.priority === 'P2' && !_p2Allowed(page)) continue;
            if (best < 0 || RANK[entry.priority] < RANK[page.queue[best].priority]) best = i;
        }
        return best;
    }

    function _armHoldTimer(page) {
        if (page.holdTimer || page.firstRoundDone) return;
        var hasP2 = page.queue.some(function (entry) { return entry.priority === 'P2'; });
        if (!hasP2) return;
        var wait = Math.max(0, page.activatedAt + P2_HOLD_MAX_MS - _now());
        page.holdTimer = setTimeout(function () {
            page.holdTimer = null;
            _pump(page);
        }, wait);
    }

    function _pump(page) {
        while (page.inflight < MAX_INFLIGHT_PER_PAGE) {
            var index = _pickNext(page);
            if (index < 0) break;
            _start(page, page.queue.splice(index, 1)[0]);
        }
        _armHoldTimer(page);
    }

    function _start(page, entry) {
        page.inflight += 1;
        var done = function () {
            page.inflight -= 1;
            if (entry.priority !== 'P2') {
                page.highPending -= 1;
                _checkFirstRound(page);
            }
            _pump(page);
        };
        var request;
        try {
            request = Promise.resolve(entry.start());
        } catch (error) {
            request = Promise.reject(error);
        }
        request.then(function (value) { done(); entry.resolve(value); },
            function (error) { done(); entry.reject(error); });
    }

    /**
     * 在 pageKey 这一页按 priority 排队执行 start()（返回 Promise 的真正取数函数）。
     * 返回的 Promise 与 start() 的结果一致；排队期间页面被切走则以 qpDropped 错误结束。
     */
    function run(pageKey, priority, start) {
        var page = _page(pageKey);
        var level = RANK[priority] === undefined ? 'P1' : priority;
        return new Promise(function (resolve, reject) {
            if (level !== 'P2') page.highPending += 1;
            page.queue.push({priority: level, start: start, resolve: resolve, reject: reject});
            _pump(page);
        });
    }

    /** 切到 pageKey 这一页：其他页面排队中的请求全部丢弃；这一页重新开始「首轮」。 */
    function activate(pageKey) {
        _pages.forEach(function (page, key) {
            if (key === pageKey || !page.queue.length) return;
            var dropped = page.queue.splice(0, page.queue.length);
            page.droppedAt = _now();
            dropped.forEach(function (entry) {
                if (entry.priority !== 'P2') page.highPending -= 1;
                entry.reject(_droppedError());
            });
        });
        if (_activePage === pageKey) return;
        _activePage = pageKey;
        var page = _page(pageKey);
        page.activatedAt = _now();
        page.firstRoundDone = false;
        _checkFirstRound(page);
    }

    /** 这一页在 sinceMs（市场时钟毫秒）之后有没有排队请求被丢弃过。 */
    function wasDroppedSince(pageKey, sinceMs) {
        var page = _pages.get(pageKey);
        return !!page && page.droppedAt > 0 && page.droppedAt >= (sinceMs || 0);
    }

    /** 调试 / 沙箱用：某页当前的在途与排队数。 */
    function stats(pageKey) {
        var page = _pages.get(pageKey);
        if (!page) return {inflight: 0, queued: 0, firstRoundDone: false};
        return {inflight: page.inflight, queued: page.queue.length, firstRoundDone: page.firstRoundDone};
    }

    var api = {
        classify: classify,
        run: run,
        activate: activate,
        wasDroppedSince: wasDroppedSince,
        stats: stats,
        MAX_INFLIGHT_PER_PAGE: MAX_INFLIGHT_PER_PAGE,
        P2_HOLD_MAX_MS: P2_HOLD_MAX_MS,
    };
    if (typeof window !== 'undefined') window.QPFetchQueue = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
