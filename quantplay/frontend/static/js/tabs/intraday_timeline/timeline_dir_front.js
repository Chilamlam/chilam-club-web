/**
 * 盘中解析 · 涨速跌速表淡底标出的纯净版个股池（2026-11-05 第十二节；11-06 方向卡片去掉后只剩这一件，用户定：方向卡片直接删）。
 * 点事件、泳道色带、涨停泳道时，宿主（tab_intraday_timeline.js 的 _applyMarks）把这次选中的异动股在涨速跌速表里淡底标出，经 keepPure 筛：
 *   - 纯净版成员：/api/intraday_timeline/pure_members（core_data.stock_pure_concept_daily 里生效日 = 这个交易日的那一版，开盘前就绪，
 *     盘中、回看、演练同一份），一个交易日取一次；那一版还没有时 10 分钟后再试，期间按开盘啦口径（不筛）。
 *   - 个股池（见 bodiesOf）：查询有后台成员（事件后台定的成员）就用后台成员，不筛；没有后台成员时（泳道色带那段行情、模型读出的资金动向）
 *     只留纯净版里方向是这个概念的股，纯净版也对不上（二级概念、纯净版没有的新题材）再按开盘啦概念。
 *   - 回看、演练按游标那一分钟的个股包，不带出之后的数据。
 * 用法：IntradayTimelineDirFront.keepPure(codes, query, tradeDate, onReady, bundle) → 留下的代码；pureOf(tradeDate, onReady)。
 * （文件名沿用原来的「方向卡片前排」，按需加载清单与沙箱都认这个名字。）
 */
window.IntradayTimelineDirFront = (function () {
    'use strict';

    var PURE_URL = '/api/intraday_timeline/pure_members';
    var PURE_RETRY_MS = 10 * 60 * 1000;

    function body(code) { return String(code || '').split('.').pop(); }

    // ── 纯净版成员（按交易日缓存：{at, ready, map: {概念代码: Set(数字主体)}}） ──
    var pureCache = {};
    var pureWaiters = {};

    /** 这一天的纯净版成员；还没取到返回 null，取到后调 onReady。那一版还没有（ready 为 false）时 10 分钟后再试。 */
    function pureOf(tradeDate, onReady) {
        var day = String(tradeDate || '').slice(0, 10);
        if (!day) return null;
        var hit = pureCache[day];
        if (hit && (hit.ready || Date.now() - hit.at < PURE_RETRY_MS)) return hit.ready ? hit.map : null;
        if (onReady) (pureWaiters[day] = pureWaiters[day] || []).push(onReady);
        if (hit && hit.loading) return null;
        if (!window.QP || !window.QP.fetchJson) return null;
        pureCache[day] = {at: Date.now(), ready: false, map: null, loading: true};
        window.QP.fetchJson(PURE_URL + '?trade_date=' + encodeURIComponent(day), {raw: true, silent403: true}).then(function (res) {
            var data = res && res.success ? res.data : null;
            var map = null;
            if (data && data.ready) {
                map = {};
                Object.keys(data.members || {}).forEach(function (code) { map[code] = new Set((data.members[code] || []).map(String)); });
            }
            pureCache[day] = {at: Date.now(), ready: !!map, map: map, loading: false};
            var waiters = pureWaiters[day] || [];
            delete pureWaiters[day];
            if (map) waiters.forEach(function (fn) { fn(); });
        }, function (error) {
            pureCache[day] = {at: Date.now(), ready: false, map: null, loading: false};
            delete pureWaiters[day];
            console.warn('[A股盯盘·淡底标出] 纯净版成员取数失败，先按开盘啦口径', error);
        });
        return null;
    }

    /**
     * 这次查询要的数字主体：{bodies, pure, backend, members, allowed}，按优先级（2026-11-05 主控据子5 的排查定）：
     *   1. 有后台成员（查询带 members：事件后台按前一天炒作卡主炒等口径定的成员）——用它，另加事件点名（查询的 include）；
     *   2. 没有后台成员：codes 是这一行自己的开盘啦概念（没给时用查询里的），纯净版里有的概念取它的纯净版成员 ∩
     *      这一分钟这个方向的达标股，对不上的那部分按开盘啦概念的达标股；
     *   3. 纯净版没到或一个都对不上：按开盘啦概念 / 板块的达标股（同 timeline_stocks.js 的 localPayload）。
     */
    function bodiesOf(dir, q, pure, codes) {
        var out = new Set();
        if (q.members && q.members.length) {
            q.members.forEach(function (c) { if (c) out.add(body(c)); });
            var allowed = new Set(out);
            (q.include || []).forEach(function (c) { if (c) allowed.add(body(c)); });
            return {bodies: out, pure: false, backend: true, members: [], allowed: allowed};
        }
        var concepts = (codes && codes.length ? codes : (q.concepts || [])).map(String);
        var matched = pure && concepts.length ? concepts.filter(function (c) { return pure[c]; }) : [];
        if (!matched.length) {
            (dir.hits || []).forEach(function (h) {
                if ((!concepts.length || concepts.indexOf(String(h.concept_code)) >= 0) && (!q.sector || h.sector === q.sector)) {
                    (h.bodies || []).forEach(function (b) { out.add(b); });
                }
            });
            return {bodies: out, pure: false, members: []};
        }
        var moving = new Set(dir.bodies || (dir.rows || []).map(function (r) { return body(r.code); }));
        matched.forEach(function (c) { pure[c].forEach(function (b) { if (moving.has(b)) out.add(b); }); });
        (dir.hits || []).forEach(function (h) {
            var code = String(h.concept_code);
            if (concepts.indexOf(code) >= 0 && matched.indexOf(code) < 0) (h.bodies || []).forEach(function (b) { out.add(b); });
        });
        return {bodies: out, pure: true, members: matched};
    }

    /** 一只股是否在池里：用后台成员时要在成员或事件点名里；用了纯净版时要是这个概念的纯净版成员（或对不上那部分的达标股）。 */
    function namedIn(s, info, pure) {
        if (info.backend) return info.allowed.has(body(s.code));
        if (!info.pure) return true;
        var b = body(s.code);
        return info.bodies.has(b) || info.members.some(function (c) { return pure[c].has(b); });
    }

    /**
     * 涨速跌速表淡底标出的那批股：用了纯净版的查询只留池里的（纯净版成员没到时原样返回）。
     * query 是 timeline_stocks.js 那次的查询，bundle 是那一分钟的个股包（有就按 bodiesOf 判，没有时只在概念全部对得上纯净版时筛）；
     * onReady：纯净版成员这一次才到时回调（宿主重标）。
     */
    function keepPure(codes, query, tradeDate, onReady, bundle) {
        if (!codes || !query) return codes;
        if (query.members && query.members.length) return codes;   // 有后台成员：淡底标出本来就是这一批
        var own = (query.cardConcepts || []).map(String);
        var pure = pureOf(tradeDate, onReady);
        if (!pure) return codes;
        var dir = bundle && bundle.dirs ? bundle.dirs[String(query.direction)] : null;
        if (dir) {
            var info = bodiesOf(dir, query, pure, own);
            return info.pure ? codes.filter(function (c) { return namedIn({code: c}, info, pure); }) : codes;
        }
        var concepts = own.length ? own : (query.concepts || []).map(String);
        if (!concepts.length || !concepts.every(function (c) { return pure[c]; })) return codes;
        return codes.filter(function (c) { return concepts.some(function (m) { return pure[m].has(body(c)); }); });
    }

    return {pureOf: pureOf, keepPure: keepPure, _resetPure: function () { pureCache = {}; pureWaiters = {}; }};
})();
