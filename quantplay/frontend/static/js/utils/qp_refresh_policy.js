/**
 * QPRefreshPolicy — 全站取数节奏的公共规则（P0-QuantPlay网站性能与VPS接入 · S1/S3，2026-10-31）。
 *
 * 市场时钟：
 *   now()            = 本机时间 + 与服务器的时差。时差由 qp_fetch 从每个响应的 HTTP Date 头学习
 *                      （observeServerDate），本机时钟偏了几分钟也不会把竞价窗口判错；
 *   beijing(ms)      = 按 UTC+8 换算出北京日期、星期、当日秒数（不依赖浏览器所在时区，北京无夏令时）。
 *
 * 竞价窗口（isAuctionWindow）：北京时间周一至周五 09:15:00–09:35:00。
 *   前端只知道星期、不知道节假日：节假日的工作日会被当成窗口内（竞价页保持 5 秒、图表不刷），
 *   那天没有行情、也几乎没人在线，代价可以忽略；真正按交易日历挡请求的是服务端
 *   cn_stock/apps/web/qos/morning_protection.py。
 *
 * P2 新鲜度（p2MaxAgeMs / p2ReturnMaxAgeMs）：多日图等低频数据 60 秒一刷、竞价窗口内只在首次打开时取，
 * 切走又切回或重新滚进视野时超过 30 秒立即取（S3 规则 2、3）。
 *
 * A股休市时段（isCnMarketIdle / cnIdleInterval，第二轮 2026-11-02）：周一至周五 09:15 前、11:31–12:59、15:05 后
 *   以及周末，行情不变，声明了「按 A股交易时段」的页面与面板（BaseTab 的 marketHours: 'cn'、QPPanelFreshness 的
 *   marketHours: 'cn'）把刷新周期拉长到至少 60 秒；等待不越过下一个 09:15 / 13:00，开盘一到就回到原节奏。
 *   11:30、15:00 后各留一到五分钟让最后一笔行情与收盘定稿落地。节假日同竞价窗口，按工作日处理。
 *
 * 测试：_setNowForTest(fn) 注入假时钟（返回毫秒时间戳），传 null 恢复。
 * 对外：window.QPRefreshPolicy；node 沙箱可 require。
 */
(function () {
    'use strict';

    var BEIJING_OFFSET_MS = 8 * 3600 * 1000;
    var AUCTION_START_S = 9 * 3600 + 15 * 60;   // 09:15
    var AUCTION_END_S = 9 * 3600 + 35 * 60;     // 09:35（不含）
    // 服务器时差小于这个值时不更新：Date 头只到秒，网络往返也有抖动，小偏差不值得来回跳。
    var OFFSET_TOLERANCE_MS = 1500;
    // 级别刷新周期（总纲第五节）：P2 低频 60 秒；切走又切回时立即重取的门槛最多 30 秒（S3 规则 2）。
    var P2_PERIOD_MS = 60000;
    var RETURN_CAP_MS = 30000;
    // A股休市时段：11:31 起到 13:00、15:05 起到次日 09:15（09:15 前同样算休市）；休市时最慢 60 秒一刷。
    var CN_LUNCH_IDLE_S = 11 * 3600 + 31 * 60;
    var CN_AFTERNOON_S = 13 * 3600;
    var CN_CLOSE_IDLE_S = 15 * 3600 + 5 * 60;
    var CN_IDLE_PERIOD_MS = 60000;

    var _offsetMs = 0;
    var _nowForTest = null;

    function now() {
        if (_nowForTest) return _nowForTest();
        return Date.now() + _offsetMs;
    }

    /** 由取数层在收到响应时调用：dateHeader 是 HTTP Date 头原文，receivedAt 是本机收到时刻。 */
    function observeServerDate(dateHeader, receivedAt) {
        if (!dateHeader) return;
        var serverMs = Date.parse(dateHeader);
        if (!isFinite(serverMs)) return;
        // Date 头截断到秒，取该秒中点作为估计值。
        var sample = serverMs + 500 - (receivedAt == null ? Date.now() : receivedAt);
        if (Math.abs(sample - _offsetMs) > OFFSET_TOLERANCE_MS) _offsetMs = sample;
    }

    function pad2(value) {
        return (value < 10 ? '0' : '') + value;
    }

    /** 北京时间分解：{date:'YYYY-MM-DD', weekday:0-6(周日=0), seconds:当日秒数, ms:毫秒余数} */
    function beijing(ms) {
        var stamp = ms == null ? now() : ms;
        var d = new Date(stamp + BEIJING_OFFSET_MS);
        return {
            date: d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate()),
            weekday: d.getUTCDay(),
            seconds: d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds(),
            ms: d.getUTCMilliseconds(),
        };
    }

    function _isWeekday(parts) {
        return parts.weekday >= 1 && parts.weekday <= 5;
    }

    /** 是否处在竞价窗口（北京时间工作日 09:15–09:35）。 */
    function isAuctionWindow(ms) {
        var parts = beijing(ms);
        return _isWeekday(parts) && parts.seconds >= AUCTION_START_S && parts.seconds < AUCTION_END_S;
    }

    /** 距今天 09:15 还有多少毫秒；今天不是工作日或已过 09:15 时返回 Infinity。 */
    function msUntilAuctionStart(ms) {
        var parts = beijing(ms);
        if (!_isWeekday(parts) || parts.seconds >= AUCTION_START_S) return Infinity;
        return (AUCTION_START_S - parts.seconds) * 1000 - parts.ms;
    }

    /**
     * 竞价窗口内用 inWindowMs，窗口外用 outWindowMs；窗口外的等待不越过下一个 09:15，
     * 保证 09:15 一到就切回快节奏（最多晚 1 秒）。
     */
    function auctionAwareInterval(inWindowMs, outWindowMs, ms) {
        if (isAuctionWindow(ms)) return inWindowMs;
        var untilStart = msUntilAuctionStart(ms);
        return Math.max(1000, Math.min(outWindowMs, untilStart + 1));
    }

    /** 竞价窗口内从今天 09:15 到现在过了多少毫秒；窗口外返回 null。 */
    function _msSinceAuctionStart(ms) {
        if (!isAuctionWindow(ms)) return null;
        var parts = beijing(ms);
        return (parts.seconds - AUCTION_START_S) * 1000 + parts.ms;
    }

    /**
     * P2（低频）数据最多能用多旧的缓存：竞价窗口外 60 秒；窗口内只认今天 09:15 之后取过的那份
     * （即窗口内只在首次打开时取一次，昨天留下的缓存不算数）。
     */
    function p2MaxAgeMs(ms) {
        var sinceStart = _msSinceAuctionStart(ms);
        return sinceStart === null ? P2_PERIOD_MS : sinceStart;
    }

    /** 切回 / 重新可见时 P2 数据的立即重取门槛：min(60 秒, 30 秒) = 30 秒；竞价窗口内同 p2MaxAgeMs。 */
    function p2ReturnMaxAgeMs(ms) {
        var sinceStart = _msSinceAuctionStart(ms);
        return sinceStart === null ? Math.min(P2_PERIOD_MS, RETURN_CAP_MS) : sinceStart;
    }

    /** 是否处在 A股休市时段（北京时间工作日 09:15 前、11:31–13:00、15:05 后，以及周末）。 */
    function isCnMarketIdle(ms) {
        var parts = beijing(ms);
        if (!_isWeekday(parts)) return true;
        var s = parts.seconds;
        return s < AUCTION_START_S || (s >= CN_LUNCH_IDLE_S && s < CN_AFTERNOON_S) || s >= CN_CLOSE_IDLE_S;
    }

    /** 休市时距下一次开盘（今天 09:15 或 13:00）还有多少毫秒；收盘后、周末返回 Infinity，交易时段返回 0。 */
    function msUntilCnMarketActive(ms) {
        var parts = beijing(ms);
        if (!isCnMarketIdle(ms)) return 0;
        if (!_isWeekday(parts)) return Infinity;
        var s = parts.seconds;
        if (s < AUCTION_START_S) return (AUCTION_START_S - s) * 1000 - parts.ms;
        if (s >= CN_LUNCH_IDLE_S && s < CN_AFTERNOON_S) return (CN_AFTERNOON_S - s) * 1000 - parts.ms;
        return Infinity;
    }

    /**
     * 按 A股交易时段调整刷新周期：交易时段原样返回 baseMs；休市时拉长到至少 60 秒，但等待不越过下一次开盘
     * （开盘最多晚 1 秒回到原节奏），也不比 baseMs 更快。baseMs 不是正数（不自动刷新）时原样返回。
     */
    function cnIdleInterval(baseMs, ms) {
        if (!(baseMs > 0) || !isCnMarketIdle(ms)) return baseMs;
        var untilActive = msUntilCnMarketActive(ms);
        return Math.max(baseMs, Math.min(CN_IDLE_PERIOD_MS, untilActive + 1));
    }

    function _setNowForTest(fn) {
        _nowForTest = typeof fn === 'function' ? fn : null;
    }

    var api = {
        now: now,
        observeServerDate: observeServerDate,
        beijing: beijing,
        isAuctionWindow: isAuctionWindow,
        msUntilAuctionStart: msUntilAuctionStart,
        auctionAwareInterval: auctionAwareInterval,
        p2MaxAgeMs: p2MaxAgeMs,
        p2ReturnMaxAgeMs: p2ReturnMaxAgeMs,
        isCnMarketIdle: isCnMarketIdle,
        msUntilCnMarketActive: msUntilCnMarketActive,
        cnIdleInterval: cnIdleInterval,
        CN_IDLE_PERIOD_MS: CN_IDLE_PERIOD_MS,
        P2_PERIOD_MS: P2_PERIOD_MS,
        RETURN_CAP_MS: RETURN_CAP_MS,
        _setNowForTest: _setNowForTest,
    };
    if (typeof window !== 'undefined') window.QPRefreshPolicy = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
