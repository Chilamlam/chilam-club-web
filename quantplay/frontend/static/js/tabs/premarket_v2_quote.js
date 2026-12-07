/**
 * A股盘前纪要新版（cn_premarket_v2）行情局部刷新：**控制器**（状态机 / 请求 / 生命周期）。
 *
 * 背景：报告 HTML 由后端一次性返回，经 tab_ai_review 的 shadow.innerHTML 注入
 * Shadow DOM，归档正文里的 <script> 不会执行；因此行情由本文件独立轮询
 *   GET /api/premarket_v2/quotes?report_date=YYYY-MM-DD&report_version=N
 *
 * 模块拆分（2026-09-13）：
 *   premarket_v2_quote_phase.js —— 纯函数：阶段判定 / 延迟 / 时间与列标题；
 *   premarket_v2_quote_view.js  —— 纯 DOM：状态条 / 列标题 / 单元格 patch / 行数据与排序；
 *   本文件                      —— 状态机：可见性、定时、请求、超时、取消、身份校验。
 *
 * 硬约束：
 * 1. 只做局部 patch（由 View 执行），绝不重建 table/tbody/tr；
 * 2. 阶段一律按北京时间判定，与浏览器本地时区无关；
 * 3. 任何时刻最多一个在途请求；每次请求都建 AbortController，3 秒超时；
 *    隐藏 / 切走 / 切报告 / 销毁都要 abort 在途请求并清计时器；
 * 4. 即使 fetch 替身不响应 abort，超时后也必须释放请求槽并在有界延迟后恢复，
 *    晚到响应经 seq + identity 双重校验丢弃。
 *
 * 对外接口：
 *   window.PremarketV2Quote.mount(shadowRoot, identity)  // 新报告 HTML 注入后调用
 *   window.PremarketV2Quote.unmount()                    // 清定时器 + 中止在途请求
 *   window.PremarketV2Quote.isMounted()
 *   window.PremarketV2Quote.refreshNow()                 // 手动/测试用立即刷新
 *
 * _debug（只读钩子 + 假时钟注入，测试断言用）：
 *   computePhase(reportDate, now) / resolveDelay(base, backoff) / phases
 *   setNow(provider) / resetNow() / tick(reason) / snapshot() / inflight()
 */
window.PremarketV2Quote = (function () {
    'use strict';

    var Phase = window.PremarketV2QuotePhase;
    var View = window.PremarketV2QuoteView;

    // 依赖缺失时静默降级：不抛错打断整页脚本，只在控制台留线索。
    if (!Phase || !View) {
        if (window.console && typeof window.console.error === 'function') {
            window.console.error('[premarket_v2_quote] 缺少 Phase/View 依赖模块，报价刷新已停用');
        }
        return {
            mount: function () { return false; },
            unmount: function () { },
            isMounted: function () { return false; },
            refreshNow: function () { return Promise.resolve(false); },
            _debug: {},
        };
    }

    var REQUEST_TIMEOUT_MS = 3000;     // 单次报价请求硬超时（毫秒）
    var DEFAULT_RETRY_MS = 10000;      // 拿不到 Retry-After 时的默认退避
    var HISTORY_MAX_RETRY = 2;         // 历史报告失败后的有限重试次数
    var LUNCH_MAX_READS = 3;           // 午休补读上限（含首次）：本阶段不轮询
    var LOADING_TEXT = '历史报告行情加载中…';

    var state = {
        mounted: false,
        identity: null,
        root: null,
        url: '',
        reportDate: '',
        reportVersion: '1',
        generatedPhase: '',
        timer: null,
        requestSeq: 0,
        inflightPromise: null,
        inflightToken: null,
        inflightController: null,
        inflightTimer: null,
        etagReady: false,
        historyRequested: false,
        historyAttempts: 0,
        lunchReads: 0,
        closedRequested: false,
        forceStopped: false,
        backoffUntil: 0,
        failureCount: 0,
        plan: null,
        statusText: '',
        statusName: 'idle',
        statusKind: 'idle',
        lastRequestUrl: '',
        lastFailed: false,
        staleFlag: false,
        lastPayload: null,
        payloadFresh: false,
    };

    var _debug = {
        requestCount: 0,
        lastRequestUrl: '',
        lastRetryAfterMs: null,
        lastError: null,
        lastResult: null,
        lastPatch: null,
        nextDelayMs: null,
        statusText: '',
        plan: null,
        requestTimeoutMs: REQUEST_TIMEOUT_MS,
    };

    var API = {
        mount: mount,
        unmount: unmount,
        isMounted: isMounted,
        refreshNow: refreshNow,
        _debug: _debug,
    };

    var _visibilityBound = false;
    var _nowProvider = null;

    function _nowMs() {
        return _nowProvider ? _nowProvider() : Date.now();
    }

    function _now() {
        return new Date(_nowMs());
    }

    function _nowClock() {
        return Phase.beijing(_now()).time;
    }

    function _isHidden() {
        return !!(window.document && window.document.hidden === true);
    }

    // ── 定时器 ──────────────────────────────────────────────────────────────
    function _clearTimer() {
        if (state.timer != null) {
            window.clearTimeout(state.timer);
            state.timer = null;
        }
        _debug.nextDelayMs = null;
    }

    function _schedule(delayMs) {
        _clearTimer();
        if (!state.mounted) return;
        if (delayMs == null || !isFinite(delayMs)) return;
        var wait = Math.max(0, Math.round(delayMs));
        _debug.nextDelayMs = wait;
        state.timer = window.setTimeout(function () {
            state.timer = null;
            _tick('timer');
        }, wait);
    }

    function _scheduleFromPlan(plan, fallbackMs) {
        var base = (plan && typeof plan.delayMs === 'number') ? plan.delayMs : null;
        if (base == null && typeof fallbackMs === 'number') base = fallbackMs;
        var backoff = state.backoffUntil > _nowMs() ? state.backoffUntil - _nowMs() : 0;
        _schedule(Phase.resolveDelay(base, backoff));
    }

    // ── 状态条 ──────────────────────────────────────────────────────────────
    function _setStatus(text, stateName, kind) {
        state.statusText = text;
        if (stateName) state.statusName = stateName;
        if (kind) state.statusKind = kind;
        _debug.statusText = text;
        View.setStatus(state.root, text, stateName);
    }

    function _planSnapshot(plan) {
        if (!plan) return null;
        return {
            relation: plan.relation,
            phase: plan.phase,
            beijingDate: plan.beijingDate,
            beijingTime: plan.beijingTime,
            beijingSeconds: plan.beijingSeconds,
            shouldRequest: plan.shouldRequest,
            delayMs: plan.delayMs,
            note: plan.note,
        };
    }

    /**
     * 四列标题随阶段更新（一律不带日期）：有响应时以后端 phase 为准，否则用本地阶段映射。
     * 旧 v1/v2 归档重新打开时也走这里，被改写成短表头。
     */
    function _updateLabels(plan, body) {
        if (!state.root) return;
        var phase = (body && body.phase) ? String(body.phase) : Phase.apiPhase(plan ? plan.phase : '');
        View.updateColumnLabels(state.root, Phase.columnLabels(phase));
    }

    /** 重新计算当前阶段（响应处理也要用最新阶段，不能吃 mount 时的旧 plan）。 */
    function _refreshPlan() {
        var plan = Phase.computePhase(state.reportDate, _now());
        state.plan = plan;
        _debug.plan = _planSnapshot(plan);
        return plan;
    }

    // ── 阶段驱动 ────────────────────────────────────────────────────────────
    function _tick(reason) {
        if (!state.mounted) return;
        var plan = _refreshPlan();
        var fresh = state.payloadFresh;
        state.payloadFresh = false;

        // 可见性优先：任何阶段（history / 19:30 后 / 午休都算）不可见就不请求、不留定时器。
        if (_isHidden()) {
            _clearTimer();
            _debug.nextDelayMs = null;
            return;
        }

        _updateLabels(plan, fresh ? state.lastPayload : null);

        if (state.forceStopped) {
            _setStatus(Phase.TEXT.stopped, state.staleFlag ? 'stale' : 'ok', 'plan');
            _clearTimer();
            return;
        }
        if (plan.phase === Phase.PHASE.UNKNOWN || plan.phase === Phase.PHASE.FUTURE) {
            _setStatus(plan.note, 'idle', 'plan');
            _clearTimer();
            return;
        }
        if (plan.phase === Phase.PHASE.HISTORY) {
            _historyTick();
            return;
        }
        if (plan.phase === Phase.PHASE.STOPPED) {
            _stoppedTick();
            return;
        }
        if (plan.phase === Phase.PHASE.PRE_OPEN || plan.phase === Phase.PHASE.LUNCH_BREAK) {
            // 开盘前与午休：不轮询，纯本地定时到下一个时点。
            if (!fresh) _setStatus(plan.note, 'idle', 'plan');
            if (plan.phase === Phase.PHASE.LUNCH_BREAK && _lunchNeedsRead()) {
                // 午休期间打开或刷新页面时，页面上还没有任何当日行情：补读一次
                // 上午的收盘数据，不能把「本阶段不轮询」做成「整个午休两列都是占位符」。
                var lunchBackoff = state.backoffUntil > _nowMs() ? state.backoffUntil - _nowMs() : 0;
                if (lunchBackoff > 0) {
                    _schedule(lunchBackoff);        // 退避中：等退避结束再补，不紧密重试
                    return;
                }
                state.lunchReads += 1;
                _request(false);
                return;                             // 响应回来再由同一分支决定排程
            }
            _scheduleFromPlan(plan, null);
            return;
        }
        // 有 payload / 报错 / 304 的状态条不能被阶段说明盖掉，等下一次响应再更新。
        if (!fresh && state.statusKind !== 'payload' && state.statusKind !== 'error'
                && state.statusKind !== 'not-modified') {
            _setStatus(plan.note, 'idle', 'plan');
        }
        if (plan.shouldRequest && reason !== 'response' && !state.inflightPromise) {
            _request(false);
        }
        _scheduleFromPlan(plan, null);
    }

    /** 午休补读条件：还没有当日行情、当前没有在途请求、补读次数未用完。 */
    function _lunchNeedsRead() {
        if (state.lastPayload) return false;        // 从上午盘滚进来的，数据已在页面上
        if (state.inflightPromise) return false;
        return state.lunchReads < LUNCH_MAX_READS;
    }

    /** 历史报告：只读一次；失败按退避有限重试，退避或次数用完就停。 */
    function _historyTick() {
        if (state.historyAttempts === 0) {
            state.historyAttempts = 1;
            state.historyRequested = true;
            _setStatus(LOADING_TEXT, 'idle', 'plan');
            _request(false);
            return;
        }
        if (state.lastFailed && state.historyAttempts <= HISTORY_MAX_RETRY) {
            var retryIn = state.backoffUntil > _nowMs() ? state.backoffUntil - _nowMs() : 0;
            if (retryIn > 0) {
                _schedule(retryIn);
                return;
            }
            state.historyAttempts += 1;
            _request(false);
            return;
        }
        _clearTimer();      // 读到了 / 退避用完：停止，不再排程
    }

    /** 报告日=今天且已过 19:30：首次也要读一次收盘行情，然后停止（不能零请求）。 */
    function _stoppedTick() {
        if (!state.closedRequested) {
            state.closedRequested = true;
            _setStatus(Phase.TEXT.closedReading, 'idle', 'plan');
            _request(false);
            return;
        }
        if (state.statusKind === 'payload' && state.statusText) {
            // 保留行情入库 / 检查时间，只补一句已停止追踪（重复 tick 不重复追加）。
            var text = state.statusText;
            if (text.indexOf(Phase.TEXT.stopped) < 0) text += ' · ' + Phase.TEXT.stopped;
            _setStatus(text, state.statusName, 'payload');
        } else if (state.statusKind !== 'error' && !state.inflightPromise) {
            _setStatus(Phase.TEXT.stopped, state.staleFlag ? 'stale' : 'ok', 'plan');
        }
        _clearTimer();
    }

    function _bindVisibility() {
        if (_visibilityBound) return;
        var doc = window.document;
        if (!doc || typeof doc.addEventListener !== 'function') return;
        doc.addEventListener('visibilitychange', function () {
            if (!state.mounted) return;
            if (_isHidden()) {
                // 隐藏：立刻中止在途请求并清计时器，回前台再补一次。
                _abortInflight('hidden');
                _clearTimer();
                _debug.nextDelayMs = null;
                return;
            }
            _tick('visible');
        });
        _visibilityBound = true;
    }

    // ── 请求 ────────────────────────────────────────────────────────────────
    function _buildUrl() {
        var url = String(state.url || '');
        var extra = [];
        if (url.indexOf('report_date=') < 0) {
            extra.push('report_date=' + encodeURIComponent(state.reportDate));
        }
        if (url.indexOf('report_version=') < 0) {
            extra.push('report_version=' + encodeURIComponent(state.reportVersion));
        }
        if (!extra.length) return url;
        return url + (url.indexOf('?') >= 0 ? '&' : '?') + extra.join('&');
    }

    function _isCurrent(seq, identity) {
        return state.mounted === true
            && seq === state.requestSeq
            && identity === state.identity;
    }

    function _newAbortController() {
        var Ctor = window.AbortController;
        if (typeof Ctor !== 'function') return null;
        try {
            return new Ctor();
        } catch (error) {
            return null;
        }
    }

    /** 中止在途请求：清计时器 + abort signal + 作废晚到响应（seq 递增）。 */
    function _abortInflight(reason) {
        var token = state.inflightToken;
        state.inflightPromise = null;
        state.inflightToken = null;
        state.inflightController = null;
        state.inflightTimer = null;
        state.requestSeq += 1;
        if (!token) return false;
        token.finished = true;
        token.reason = reason || '';
        if (token.timer != null) {
            window.clearTimeout(token.timer);
            token.timer = null;
        }
        if (token.controller && typeof token.controller.abort === 'function') {
            try {
                token.controller.abort();
            } catch (error) { /* abort 失败不影响后续轮询 */ }
        }
        return true;
    }

    function _request(isManual) {
        if (!state.mounted) return Promise.resolve(false);
        if (state.inflightPromise) return state.inflightPromise;   // 任何时刻最多一个在途
        var seq = ++state.requestSeq;
        var identity = state.identity;
        var url = _buildUrl();
        var controller = _newAbortController();
        var token = {
            finished: false,
            timer: null,
            controller: controller,
            seq: seq,
            reason: '',
        };
        var opts = {
            signal: controller ? controller.signal : undefined,
            etag: state.etagReady === true,   // 只有本次 mount 成功过一次才带 If-None-Match
            cache: 'no-store',
            metrics: true,
            silent403: true,
        };
        state.lastRequestUrl = url;
        _debug.requestCount += 1;
        _debug.lastRequestUrl = url;

        function settle() {
            if (token.finished) return false;
            token.finished = true;
            if (token.timer != null) {
                window.clearTimeout(token.timer);
                token.timer = null;
            }
            if (state.inflightToken === token) {
                state.inflightPromise = null;
                state.inflightToken = null;
                state.inflightController = null;
                state.inflightTimer = null;
            }
            return true;
        }

        var request;
        try {
            request = (window.QP && typeof window.QP.fetchJson === 'function')
                ? window.QP.fetchJson(url, opts)
                : Promise.reject(new Error('QP.fetchJson 未就绪'));
        } catch (error) {
            request = Promise.reject(error);
        }

        var promise = Promise.resolve(request).then(function (payload) {
            if (!settle()) return false;                      // 已超时/已取消：晚到响应直接丢
            if (!_isCurrent(seq, identity)) return false;
            _handlePayload(payload);
            if (isManual) state.historyRequested = true;
            _tick('response');
            return true;
        }, function (error) {
            if (!settle()) return false;
            if (!_isCurrent(seq, identity)) return false;
            _handleFailure(error);
            if (isManual) state.historyRequested = true;
            _tick('response');
            return false;
        });

        state.inflightPromise = promise;
        state.inflightToken = token;
        state.inflightController = controller;
        token.timer = window.setTimeout(function () {
            // 3 秒到点：先 abort 掉真实 fetch，再释放请求槽。
            // 即使替身 fetch 忽略 abort、Promise 永不 settle，这里也必须释放请求槽并恢复轮询。
            if (token.finished) return;
            if (controller && typeof controller.abort === 'function') {
                try {
                    controller.abort();
                } catch (error) { /* abort 失败不影响后续轮询 */ }
            }
            if (!settle()) return;
            state.requestSeq += 1;                            // 作废晚到响应（双重校验）
            _handleFailure({timeout: true, message: '报价请求超过 ' + REQUEST_TIMEOUT_MS + 'ms 未返回'});
            _debug.lastResult = 'timeout';
            if (state.mounted) _tick('response');
        }, REQUEST_TIMEOUT_MS);
        state.inflightTimer = token.timer;
        return promise;
    }

    /** QP.fetchJson 默认解包信封返回 data；这里兼容「整信封」与「已解包」两种形态。 */
    function _unwrap(payload) {
        if (!payload || typeof payload !== 'object') return null;
        if (payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)) {
            return payload.data;
        }
        if (payload.quotes || payload.report_date || payload.phase) return payload;
        return null;
    }

    /** 09:30 之前「今日涨幅」一律留空；后端 phase 说还没开盘时同理。 */
    function _currentHidden(plan, body) {
        var phase = String((body && body.phase) || '');
        if (phase === Phase.API_PHASE.PREMARKET || phase === Phase.API_PHASE.FUTURE) return true;
        if (!plan || plan.relation !== 'today') return false;
        return plan.phase === Phase.PHASE.PRE_OPEN || plan.phase === Phase.PHASE.CALL_AUCTION;
    }

    function _handlePayload(payload) {
        if (window.QP && payload === window.QP.NOT_MODIFIED) {
            _handleNotModified();
            return;
        }
        var body = _unwrap(payload);
        if (!body) {
            _handleFailure(new Error('报价响应缺少 data'));
            return;
        }
        _refreshPlan();       // 覆盖 mount 时的旧 plan：阶段可能已经推进（如 09:30 / 15:00）
        // 身份校验：报告日 / 版本 / 报告 ID / 报价代码摘要必须与 DOM 完全一致。
        var mismatch = View.identityMismatch(View.readIdentity(state.root), body);
        if (mismatch) {
            state.lastFailed = true;
            state.statusKind = 'error';
            state.statusName = 'error';
            _debug.lastResult = 'identity-mismatch';
            _debug.lastPatch = null;
            _debug.lastError = {status: null, message: '响应身份与当前报告不一致：' + mismatch};
            var text = '行情暂不可用 · 检查 ' + _nowClock();
            state.statusText = text;
            _debug.statusText = text;
            View.setStatus(state.root, text, 'error');
            return;                                            // 不 patch 任何单元格
        }
        state.backoffUntil = 0;
        state.failureCount = 0;
        state.etagReady = true;
        state.lastFailed = false;
        state.staleFlag = body.stale === true;
        state.lastPayload = body;
        state.payloadFresh = true;
        _debug.lastResult = 'ok';
        _debug.lastPatch = View.patchQuotes(state.root, body.quotes, {
            hideCurrent: _currentHidden(state.plan, body),
        });
        View.reapplySorts(state.root);
        _updateLabels(state.plan, body);
        if (_shouldStopTracking(body)) {
            state.forceStopped = true;
            _setStatus(Phase.TEXT.stopped, 'ok', 'plan');
            return;
        }
        var status = View.composeStatus({
            phaseLabel: body.phase_label,
            updatedAt: Phase.formatClockFromIso(body.quote_updated_at),
            checkedAt: Phase.formatClockFromIso(body.checked_at) || _nowClock(),
            stale: body.stale === true,
            showNotFinal: body.is_final === false && Phase.isFinalPhase(body.phase),
        });
        _setStatus(status.text, status.state, 'payload');
    }

    /** 304：行情无变化。保持上一次 payload 与新鲜度（stale 不允许被清成 ok）。 */
    function _handleNotModified() {
        state.backoffUntil = 0;
        state.failureCount = 0;
        state.etagReady = true;
        state.lastFailed = false;
        _debug.lastResult = 'not-modified';
        _debug.lastPatch = null;
        var body = state.lastPayload;
        var status = View.composeStatus({
            notModified: true,
            phaseLabel: body ? body.phase_label : '',
            updatedAt: body ? Phase.formatClockFromIso(body.quote_updated_at) : null,
            checkedAt: _nowClock(),
            stale: state.staleFlag === true,
            showNotFinal: !!(body && body.is_final === false && Phase.isFinalPhase(body.phase)),
        });
        _setStatus(status.text, status.state, 'not-modified');
    }

    /** 15:00–19:30：当 is_final 或「无缺失且全部行已定稿」时提前停止。
     *  竞价/盘中阶段即使 is_final 也不提前停，避免漏掉后续更新。 */
    function _shouldStopTracking(body) {
        if (!state.plan || state.plan.phase !== Phase.PHASE.POST_CLOSE) return false;
        if (body.is_final === true) return true;
        var quotes = (body.quotes && typeof body.quotes === 'object') ? body.quotes : {};
        var codes = Object.keys(quotes);
        if (!codes.length) return false;                       // 空报价不当作全部定稿
        if (body.missing_codes && body.missing_codes.length) return false;
        return codes.every(function (code) {
            return !!(quotes[code] && quotes[code].is_final === true);
        });
    }

    /** 失败只更新状态条（文案不含表名 / SQL / 堆栈），已有数值保持不变。 */
    function _handleFailure(error) {
        var retryMs = _retryAfterMs(error);
        var backoff = retryMs != null ? retryMs : DEFAULT_RETRY_MS;
        state.backoffUntil = _nowMs() + backoff;
        state.failureCount += 1;
        state.lastFailed = true;
        _debug.lastRetryAfterMs = retryMs;
        _debug.lastResult = 'error';
        _debug.lastError = {
            status: (error && error.status != null) ? error.status : null,
            timeout: !!(error && error.timeout),
            message: _safeErrorMessage(error),
        };
        _setStatus(View.composeStatus({error: true, checkedAt: _nowClock()}).text, 'error', 'error');
    }

    /** 诊断信息只进 _debug，不进页面；截断长度，避免把整段后端异常带进前端。 */
    function _safeErrorMessage(error) {
        if (!error) return 'unknown';
        var message = (error && error.message) ? String(error.message) : String(error);
        message = message.replace(/\s+/g, ' ').trim();
        return message.length > 200 ? (message.slice(0, 200) + '…') : message;
    }

    /** 读取 Retry-After（秒）。QP.fetchJson 当前不透出 headers，拿不到就退回默认退避。 */
    function _retryAfterMs(error) {
        if (!error) return null;
        var raw = null;
        var headers = error.headers;
        if (headers) {
            if (typeof headers.get === 'function') {
                raw = headers.get('Retry-After') || headers.get('retry-after');
            } else if (typeof headers === 'object') {
                raw = (headers['Retry-After'] != null) ? headers['Retry-After'] : headers['retry-after'];
            }
        }
        if (raw == null && error.retryAfter != null) raw = error.retryAfter;
        if (raw == null && error.retry_after != null) raw = error.retry_after;
        if (raw == null) return null;
        var seconds = Number(raw);
        if (!isFinite(seconds) || seconds <= 0) return null;
        return Math.round(seconds * 1000);
    }

    // ── 生命周期 ────────────────────────────────────────────────────────────
    function _locateRoot(shadowRoot) {
        if (typeof shadowRoot.matches === 'function'
                && shadowRoot.matches('[data-pmv2-quote-url]')) {
            return shadowRoot;
        }
        return shadowRoot.querySelector('.pmv2[data-pmv2-quote-url]')
            || shadowRoot.querySelector('[data-pmv2-quote-url]');
    }

    /** 挂载：完全重置状态（含 etagReady / historyRequested / closedRequested / forceStopped），
     *  保证同一份报告重复 mount 也能重新拉取并 patch。 */
    function mount(shadowRoot, identity) {
        unmount();
        if (!shadowRoot || typeof shadowRoot.querySelector !== 'function') return false;
        var root = _locateRoot(shadowRoot);
        if (!root) return false;
        var domIdentity = View.readIdentity(root);
        if (!domIdentity.url) return false;        // 无报价地址：整块 no-op

        state.mounted = true;
        state.root = root;
        state.identity = (identity == null) ? '' : String(identity);
        state.url = domIdentity.url;
        state.reportDate = domIdentity.reportDate || '';
        state.reportVersion = domIdentity.reportVersion || '1';
        state.generatedPhase = domIdentity.generatedPhase || '';
        state.statusKind = 'idle';
        _bindVisibility();
        _tick('mount');
        return true;
    }

    function unmount() {
        _abortInflight('unmount');
        _clearTimer();
        state.mounted = false;
        state.identity = null;
        state.root = null;
        state.url = '';
        state.reportDate = '';
        state.reportVersion = '1';
        state.generatedPhase = '';
        state.etagReady = false;
        state.historyRequested = false;
        state.historyAttempts = 0;
        state.lunchReads = 0;
        state.closedRequested = false;
        state.forceStopped = false;
        state.backoffUntil = 0;
        state.failureCount = 0;
        state.plan = null;
        state.statusText = '';
        state.statusName = 'idle';
        state.statusKind = 'idle';
        state.lastRequestUrl = '';
        state.lastFailed = false;
        state.staleFlag = false;
        state.lastPayload = null;
        state.payloadFresh = false;
        _debug.nextDelayMs = null;
        _debug.statusText = '';
        _debug.plan = null;
    }

    function isMounted() {
        return state.mounted === true;
    }

    function refreshNow() {
        if (!state.mounted || _isHidden()) return Promise.resolve(false);
        return _request(true);
    }

    // ── _debug 钩子 ─────────────────────────────────────────────────────────
    _debug.computePhase = Phase.computePhase;
    _debug.resolveDelay = Phase.resolveDelay;
    _debug.phases = Phase.PHASE;
    _debug.setNow = function (provider) {
        _nowProvider = (typeof provider === 'function') ? provider : null;
    };
    _debug.resetNow = function () {
        _nowProvider = null;
    };
    /** 测试驱动：手动触发一次阶段 tick（默认按定时器唤醒语义）。 */
    _debug.tick = function (reason) {
        _tick(reason || 'timer');
    };
    _debug.inflight = function () {
        return state.inflightPromise != null;
    };
    _debug.snapshot = function () {
        return {
            mounted: state.mounted,
            identity: state.identity,
            reportDate: state.reportDate,
            reportVersion: state.reportVersion,
            generatedPhase: state.generatedPhase,
            phase: state.plan ? state.plan.phase : null,
            statusText: state.statusText,
            requestCount: _debug.requestCount,
            nextDelayMs: _debug.nextDelayMs,
            lastRetryAfterMs: _debug.lastRetryAfterMs,
            backoffMs: state.backoffUntil > _nowMs() ? state.backoffUntil - _nowMs() : 0,
            lastRequestUrl: state.lastRequestUrl,
            etagReady: state.etagReady,
            forceStopped: state.forceStopped,
            plan: _planSnapshot(state.plan),
            inflight: state.inflightPromise != null,
            historyRequested: state.historyRequested,
            lunchReads: state.lunchReads,
            closedRequested: state.closedRequested,
        };
    };

    return API;
})();
