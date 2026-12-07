/**
 * 表格上屏回执（QPTableReceipt，盯盘表格实时性实施计划步骤 4，接口约定 D，2026-11-26）：A股盯盘五张重点表
 * （涨速跌速榜 speed、今日拉升 pull、前排龙种 leader、昨日涨停 zt_yday、今日涨停 zt_today）每次把新数据画上屏，
 * 从数据的行情时刻到上屏晚了多少秒，攒成「从页面打开到现在」的分档累计值，每 10 秒一批报给 POST /api/table/receipt，
 * 收盘体检算中位与 90 分位、Admin「API 看板 → 表格及时性」显示、越线或明显变化报 Mavis。
 * 回执先于叠加器上线，留下改动前的基线。
 *
 * 不拖慢渲染：渲染处只调 record（内存里加数，不碰网络）；发送用独立定时器、浏览器空闲时 sendBeacon，
 * 不等回复、失败不重试（每批是累计值，下一批自然补齐）；起点随机错开 0～10 秒；没记过数不发；页面切走或关闭时补发。
 *
 * 钟：延迟 =（上屏时浏览器钟 ＋ 服务端时差）− 行情时刻。服务端时差由全站取数模块 qp_fetch.js 收到响应时调
 * observeServer 记下（响应头 X-QP-Server-Ms），取最近几次里最大的（网络在途最短的那次），与语音回执同一做法；
 * 渲染处已有按服务端钟校正过的上屏时刻（如行情列接口回的服务端此刻）就传 shownMs。还没校准过钟时只计次数不计分档。
 *
 * 渲染处怎么用（表名、类别不在白名单的直接忽略）：
 *   QPTableReceipt.record('speed', 'num',   {dataMs})                    // 叠加器换了数字
 *   QPTableReceipt.record('pull',  'enter', {dataMs, codes: ['SZ.300750']})   // 新进表的股（按股计数）
 *   QPTableReceipt.record('zt_today', 'full', {dataMs, codes: 全部行的代码})   // 整表重画；codes 可省
 *   info.live === false 时不记（回放、历史日、演练）；行情时刻比此刻旧 10 分钟以上只计「太旧」、不进分档。
 * 「语音念到 → 表里出现」：语音念到个股（个股提示、启动跟进快卡、涨停播报）时调
 *   QPTableReceipt.voiceSaid(['SZ.300750'])
 * 念到时已在涨速榜或今日涨停里记 already；之后第一次出现在这两张表（新进表或整表的 codes 里）记出现用时；
 * 两分钟内没出现记 miss。这一项两边都是浏览器自己的钟，不需要校准。
 * 只在用户此刻看得到这两张表时才进这三项：页面在前台，并且涨速榜或今日涨停最近 60 秒内上过屏（record 被调过，任意类别）；
 * 否则记 noview（念到时没开着表）。2026-11-30 起这样分：11-27、11-30 两天九成念到都是「两分钟没出现」，
 * 主要是页面当时在别的 Tab、别的小 Tab 或在后台，根本没开着这两张表，不是表格慢。
 * 只在浏览器里用；测试沙箱可以传 window 替身。
 */
window.QPTableReceipt = (function () {
    'use strict';

    var URL = '/api/table/receipt';
    var TABLES = ['speed', 'pull', 'leader', 'zt_yday', 'zt_today'];
    var KINDS = ['num', 'enter', 'full'];
    var COUNTS = ['n', 'neg', 'old', 'noclock'];
    var VOICE_TABLES = ['speed', 'zt_today'];
    // 分档上界（秒），与服务端 table_timeliness.BINS 一致
    var BINS = [1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 10, 12, 15, 20, 30, 60];
    var BATCH_MS = 10 * 1000;
    var OLD_S = 600;
    var NEG_TOLERANCE_S = 1;      // 钟差半个往返以内的负值当 0
    var VOICE_WAIT_MS = 120 * 1000;
    var VIEW_RECENT_MS = 60 * 1000;   // 涨速榜或今日涨停最近这么久内上过屏，才算「念到时开着表」
    var PENDING_LIMIT = 300;
    var PRESENT_LIMIT = 2000;
    var OFFSET_KEEP = 20;
    var CODE_MAX = 16;

    var page = makePageId();
    var offsets = [];
    var t = {};
    var voice = {hit: 0, already: 0, miss: 0, noview: 0, h: emptyHist()};
    var voiceUsed = false;
    var present = {};          // 表 → {代码: true}
    var lastShown = {};        // 表 → 最近一次上屏的浏览器钟（只记涨速榜与今日涨停）
    var pending = {};          // 代码 → 念到时浏览器钟
    var pendingOrder = [];
    var dirty = false;
    var timers = [];

    VOICE_TABLES.forEach(function (tb) { present[tb] = {}; lastShown[tb] = null; });

    function makePageId() {
        var s = '';
        var chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
        for (var i = 0; i < 12; i += 1) s += chars.charAt(Math.floor(Math.random() * chars.length));
        return s;
    }

    function emptyHist() {
        var h = [];
        for (var i = 0; i <= BINS.length; i += 1) h.push(0);
        return h;
    }

    function browserKind() {
        var ua = (window.navigator && window.navigator.userAgent) || '';
        if (/Mobi|Android|iPhone|iPad/.test(ua)) return 'mobile';
        if (/Edg\//.test(ua)) return 'edge';
        if (/Firefox\//.test(ua)) return 'firefox';
        if (/Chrome\//.test(ua)) return 'chrome';
        if (/Safari\//.test(ua)) return 'safari';
        return 'other';
    }

    function binOf(seconds) {
        for (var i = 0; i < BINS.length; i += 1) if (seconds < BINS[i]) return i;
        return BINS.length;
    }

    function now() { return Date.now(); }
    function num(v) { return typeof v === 'number' && isFinite(v) ? v : null; }

    function cell(table, kind) {
        if (!t[table]) t[table] = {};
        if (!t[table][kind]) {
            var c = {h: emptyHist()};
            COUNTS.forEach(function (k) { c[k] = 0; });
            t[table][kind] = c;
        }
        return t[table][kind];
    }

    function cleanCodes(codes) {
        if (!codes || typeof codes.length !== 'number') return [];
        var out = [];
        for (var i = 0; i < codes.length; i += 1) {
            var c = codes[i];
            if (typeof c === 'string' && c && c.length <= CODE_MAX) out.push(c);
        }
        return out;
    }

    /* ── 钟 ── */

    function observeServer(serverMs, receivedAt) {
        var s = Number(serverMs);
        if (!isFinite(s) || s <= 0) return;
        var r = num(receivedAt) !== null ? receivedAt : now();
        offsets.push(s - r);
        if (offsets.length > OFFSET_KEEP) offsets.shift();
    }

    function serverNow() {
        return offsets.length ? now() + Math.max.apply(null, offsets) : null;
    }

    /* ── 渲染处调的记数函数 ── */

    function record(table, kind, info) {
        if (TABLES.indexOf(table) < 0 || KINDS.indexOf(kind) < 0) return;
        info = info || {};
        if (info.live === false) return;
        var codes = cleanCodes(info.codes);
        var weight = kind === 'enter' ? (codes.length || 1) : 1;
        var c = cell(table, kind);
        c.n += weight;
        dirty = true;
        if (Object.prototype.hasOwnProperty.call(lastShown, table)) lastShown[table] = now();
        trackPresence(table, kind, codes);
        var dataMs = num(info.dataMs);
        var shown = num(info.shownMs) !== null ? info.shownMs : serverNow();
        if (dataMs === null) return;
        if (shown === null) { c.noclock += weight; return; }
        var lag = (shown - dataMs) / 1000;
        if (lag > OLD_S) { c.old += weight; return; }
        if (lag < -NEG_TOLERANCE_S) { c.neg += weight; return; }
        c.h[binOf(Math.max(lag, 0))] += weight;
    }

    function trackPresence(table, kind, codes) {
        if (!present[table] || kind === 'num') return;
        if (kind === 'full' && codes.length) present[table] = {};
        var set = present[table];
        var t0 = now();
        codes.forEach(function (code) {
            if (Object.keys(set).length < PRESENT_LIMIT) set[code] = true;
            if (Object.prototype.hasOwnProperty.call(pending, code)) {
                voice.hit += 1;
                voice.h[binOf(Math.max(t0 - pending[code], 0) / 1000)] += 1;
                delete pending[code];
                dirty = true;
            }
        });
    }

    function onScreen(code) {
        return VOICE_TABLES.some(function (tb) { return present[tb][code]; });
    }

    function tablesInView(t0) {
        var doc = window.document;
        if (doc && doc.hidden) return false;
        return VOICE_TABLES.some(function (tb) { return lastShown[tb] !== null && t0 - lastShown[tb] <= VIEW_RECENT_MS; });
    }

    function voiceSaid(codes) {
        var t0 = now();
        var inView = tablesInView(t0);
        cleanCodes(typeof codes === 'string' ? [codes] : codes).forEach(function (code) {
            if (Object.prototype.hasOwnProperty.call(pending, code)) return;   // 同一只等着出现时又念到，不重复算
            voiceUsed = true;
            dirty = true;
            if (!inView) { voice.noview += 1; return; }
            if (onScreen(code)) { voice.already += 1; return; }
            pending[code] = t0;
            pendingOrder.push(code);
            if (pendingOrder.length > PENDING_LIMIT) {
                var drop = pendingOrder.shift();
                if (Object.prototype.hasOwnProperty.call(pending, drop)) { delete pending[drop]; voice.miss += 1; }
            }
        });
    }

    function expirePending() {
        var cutoff = now() - VOICE_WAIT_MS;
        pendingOrder = pendingOrder.filter(function (code) {
            if (!Object.prototype.hasOwnProperty.call(pending, code)) return false;
            if (pending[code] > cutoff) return true;
            delete pending[code];
            voice.miss += 1;
            dirty = true;
            return false;
        });
    }

    /* ── 发送 ── */

    function snapshot() {
        var out = {page: page, browser: browserKind(), t: {}};
        Object.keys(t).forEach(function (table) {
            out.t[table] = {};
            Object.keys(t[table]).forEach(function (kind) {
                var c = t[table][kind], copy = {h: c.h.slice()};
                COUNTS.forEach(function (k) { copy[k] = c[k]; });
                out.t[table][kind] = copy;
            });
        });
        if (voiceUsed) out.v = {hit: voice.hit, already: voice.already, miss: voice.miss, noview: voice.noview, h: voice.h.slice()};
        return out;
    }

    function send(reason) {
        expirePending();
        if (!dirty) return false;
        var body = JSON.stringify(snapshot());
        var nav = window.navigator;
        dirty = false;
        try {
            if (nav && typeof nav.sendBeacon === 'function') {
                return nav.sendBeacon(URL, new window.Blob([body], {type: 'application/json'}));
            }
            if (typeof window.fetch === 'function') {
                window.fetch(URL, {method: 'POST', body: body, keepalive: true, headers: {'Content-Type': 'application/json'}})
                    .catch(function () { /* 下一批是累计值，自然补齐 */ });
                return true;
            }
        } catch (e) { /* 发不出去就等下一批 */ }
        dirty = true;
        return false;
    }

    function whenIdle(fn) {
        if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(fn, {timeout: 5000});
        else window.setTimeout(fn, 0);
    }

    function start() {
        if (timers.length) return;
        var offset = Math.floor(Math.random() * BATCH_MS);
        timers.push(window.setTimeout(function () {
            whenIdle(function () { send('periodic'); });
            timers.push(window.setInterval(function () { whenIdle(function () { send('periodic'); }); }, BATCH_MS));
        }, offset + BATCH_MS));
        var leave = function () { send('leave'); };
        if (window.addEventListener) window.addEventListener('pagehide', leave);
        if (window.document && window.document.addEventListener) {
            window.document.addEventListener('visibilitychange', function () { if (window.document.hidden) leave(); });
        }
    }

    start();

    return {record: record, voiceSaid: voiceSaid, observeServer: observeServer, serverNow: serverNow,
            TABLES: TABLES.slice(), KINDS: KINDS.slice(),
            _send: send, _snapshot: snapshot, _page: function () { return page; }};
})();
