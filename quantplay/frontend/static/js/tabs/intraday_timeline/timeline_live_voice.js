/**
 * 盘中解析 · 实盘语音的后台通道（tab_intraday_timeline.js 在页面打开时创建，一直活到页面关闭）。
 * 语音开关开着时，不管页面停在哪个大 Tab、顶部交易日选到哪一天、是否在演练或回看某一分钟、浏览器标签页是否在后台，
 * 都从当天数据仓（timeline_live_store.js，页面看当天时用的也是这一份）拿当前交易日的内容，交给播放器的实盘通道读新出现的事件与归因
 * （timeline_voice.js）。10-13 用户定：实盘提醒和回看历史、演练同时发生是常态，不能互相打断。
 *   - 不自己取整包（10-23 增量下发）：订阅数据仓，数据仓每次内容变了（页面 5 秒轮询、门铃、本通道的兜底）就拿到新内容，
 *     卡片和语音同时出现；页面在前台看当天时由它带着数据仓走，本通道只在数据仓太久没更新时兜底叫它同步一次；
 *   - 打开开关、换了交易日后的第一包只记下不读；只在盘中读（上一包或这一包的最后一分钟早于 15:00），
 *     收盘后当天被回放重写时条目会变，不当成新事件读出来；
 *   - 收盘后、非交易日每十分钟看一次，等下一个交易日；
 *   - 浏览器标签页切到后台照常取、照常播（10-13 用户定：语音播报是提醒，和页面刷新不是一类东西，不能因为切到后台就停）。
 *     兜底节奏（2026-11-02 网站性能第二轮，用户定：60 秒降级太久）：门铃能及时收到时（全站推送或只收门铃的推送连着）60 秒兜底一次，
 *     收不到时 10 秒取一次；A股休市（午休、开盘前）至少 60 秒。Chrome 会把后台页面里的定时器压到一分钟醒一次，所以检查定时器放在
 *     浏览器后台线程里（utils/qp_worker_timer.js），每 5 秒看一次、到点判断留半个检查间隔的余量；回到前台时再检查一次；
 *   - 门铃由数据仓自己听（开关开着时算"要数据"）；开关开着时向推送通道登记要报告门铃（QP.stream.wantReports），外网全站推送被拒时
 *     另开只收门铃的推送（nginx 外网限 50 条），门铃在写库后约 0.2 秒到；
 *   - 推送断线重连后补取一次（11-23 晚，盯盘提速方案第十节第 4 项）：订 QP.stream 的 onReportOpen（全站推送或只收门铃的那一条连上时调），
 *     断线那几秒里响过的门铃收不到，连上后叫数据仓同步一次；随机错开 0～500 毫秒（推送服务重启时全体页面同时重连）；
 *   - 游客没有实时权限（403）：数据仓记下后本通道不再叫它取；
 *   - 刷新页面后开关还开着：浏览器要等一次点击才允许出声，所以页面上第一次点击时顺带解锁播放器。
 * 这是全站「轮询挂在大 Tab 生命周期上、切走就停、后台标签页暂停」的例外（见前端架构铁律 9）：切走大 Tab、切到后台都要继续取，所以自己管定时器（放在后台线程里），只在关掉开关时停。
 */
window.IntradayTimelineLiveVoice = (function () {
    'use strict';

    var POLL_PUSH_MS = 60000;   // 门铃能及时收到时的兜底间隔
    var POLL_MS = 10000;        // 收不到门铃时的轮询间隔
    var IDLE_MS = 600000;       // 收盘后、非交易日十分钟看一次
    var CHECK_MS = 5000;        // 后台线程定时器多久检查一次
    var WANT_NAME = 'itl-voice';
    var REOPEN_JITTER_MS = 500; // 推送重连后补取的随机错开上限

    function stream() { return window.QP && window.QP.stream; }

    /** 盘中兜底间隔：门铃能及时收到 60 秒，收不到 10 秒；A股休市至少 60 秒（开盘一到回原节奏）。 */
    function pollMs() {
        var s = stream();
        var base = s && typeof s.reportsLive === 'function' && s.reportsLive() ? POLL_PUSH_MS : POLL_MS;
        var policy = window.QPRefreshPolicy;
        return policy && typeof policy.cnIdleInterval === 'function' ? policy.cnIdleInterval(base, policy.now()) : base;
    }

    /** 每 CHECK_MS 调一次 fn：优先放在后台线程里（切到后台不被压到一分钟），没有时退回页面里的 setInterval。 */
    function startTicker(fn) {
        if (window.QPWorkerTimer && typeof window.QPWorkerTimer.every === 'function') return window.QPWorkerTimer.every(CHECK_MS, fn);
        var id = window.setInterval(fn, CHECK_MS);
        return {usesWorker: false, stop: function () { window.clearInterval(id); }};
    }

    function isLive(data) {
        var s = data && data.summary;
        return !!(data && data.available && !data.drill && data.requested_date === data.trade_date
            && s && s.last_minute && s.last_minute < '15:00:00');
    }

    class LiveFeed {
        /** store：当天数据仓（不给就用页面共用的那个）。 */
        constructor(voice, store) {
            this.voice = voice;
            this.store = store || window.IntradayTimelineLiveStore.shared();
            this.day = null;        // 当前交易日（服务端解析「实时」得到）
            this.wasLive = false;   // 上一包是否在盘中
            this.active = true;     // 盘中或等第一分钟写出：按分钟兜底；否则十分钟看一次
            this.timer = null;
            this._onVisible = () => { this._tick(); };
            this._onFirstClick = () => this.voice.unlock();
            window.document.addEventListener('click', this._onFirstClick, {once: true, capture: true});
            this._off = this.store.subscribe((snap) => this._onStore(snap), {active: () => !!(this.timer && this.voice.prefs.on)});
            this.sync();
        }

        get denied() { return !!this.store.denied; }

        /** 开关变了之后调：开着就开始（第一包只记下不读），关了就停并忘掉见过的内容。 */
        sync() {
            if (!this.voice.prefs.on) {
                this._stop();
                this.voice.live.forget();
                return Promise.resolve();
            }
            if (this.timer) return Promise.resolve();
            this.active = true;
            this.wasLive = false;
            this.day = null;
            this.timer = startTicker(() => { this._tick(); });
            var s = stream();
            if (s && typeof s.wantReports === 'function') s.wantReports(WANT_NAME, true);
            if (s && typeof s.subscribe === 'function' && !this._offOpen) this._offOpen = s.subscribe({onReportOpen: () => this.reopened()});
            window.document.addEventListener('visibilitychange', this._onVisible);
            return this._poll();
        }

        destroy() {
            if (this._off) this._off();
            this._off = null;
            this._stop();
            window.document.removeEventListener('click', this._onFirstClick, {capture: true});
        }

        _stop() {
            if (this.timer) this.timer.stop();
            this.timer = null;
            var s = stream();
            if (s && typeof s.wantReports === 'function') s.wantReports(WANT_NAME, false);
            if (this._offOpen) this._offOpen();
            this._offOpen = null;
            if (this._reopenTimer) window.clearTimeout(this._reopenTimer);
            this._reopenTimer = null;
            window.document.removeEventListener('visibilitychange', this._onVisible);
        }

        /** 推送连上（含断线重连）：叫数据仓补同步一次，随机错开 0～REOPEN_JITTER_MS。 */
        reopened() {
            if (!this.timer || this.denied || this._reopenTimer) return;
            this._reopenTimer = window.setTimeout(() => {
                this._reopenTimer = null;
                if (this.timer && !this.denied && !this.store._inflight) this._poll();
            }, Math.random() * REOPEN_JITTER_MS);
        }

        /** 数据仓内容变了。 */
        _onStore(snap) {
            if (!this.timer || !this.voice.prefs.on || !snap || !snap.data) return;
            this._take(snap.data);
        }

        _take(data) {
            if (data.requested_date !== this.day) {
                this.day = data.requested_date;
                this.wasLive = false;
                this.voice.live.forget();
            }
            var live = isLive(data);
            this.active = live || !!data.pending;
            if (data.available) this.voice.live.observe(data, this.wasLive || live, {via: this.store.lastVia});
            this.wasLive = live;
        }

        /** 数据仓多久没拿到响应了：盘中满兜底间隔（pollMs）、收盘后满十分钟叫它同步一次（页面在前台轮询时数据仓一直是新的，这里不会触发）。 */
        _tick() {
            if (!this.timer || this.denied || this.store._inflight) return null;
            var wait = (this.active ? pollMs() : IDLE_MS) - CHECK_MS / 2;
            return Date.now() - this.store.lastAt >= wait ? this._poll() : null;
        }

        /** 叫数据仓同步；结束后把它手上的内容过一遍（数据仓内容没变时不发通知，刚打开开关的第一包靠这里记下）。 */
        _poll() {
            if (this.denied) return Promise.resolve();
            return this.store.sync().then(() => {
                var snap = this.store.current();
                if (snap && this.timer && this.voice.prefs.on) this._take(snap.data);
            }, () => { /* 403 由数据仓记下；其余失败（网络抖动、早间暂停）下一个兜底间隔再取 */ });
        }
    }

    return {LiveFeed: LiveFeed, isLive: isLive, pollMs: pollMs, CHECK_MS: CHECK_MS, POLL_MS: POLL_MS, POLL_PUSH_MS: POLL_PUSH_MS};
})();
