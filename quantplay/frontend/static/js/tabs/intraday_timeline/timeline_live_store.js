/**
 * 盯盘页 · 当天数据仓（方案「方案-盯盘页增量下发与实时提速-CC.md」5.4 与第八节；通用模块，一种页面一个）。
 * 只管"当天实时"那一份整包，接口地址、门铃报告名、日志前缀由构造参数给（opts.api / opts.report / opts.label）：
 *   - A股盯盘：IntradayTimelineLiveStore.shared()（缺省参数：/api/intraday_timeline/day、门铃 market_read），
 *     页面（看当天时）和后台语音（timeline_live_voice.js）都从这里拿，不各取各的整包；
 *   - 股指盯盘：IntradayTimelineLiveStore.shared('iow', {api: '/api/index_option/day?trade_date=实时', report: 'index_option'})
 *     （tab_index_option.js；后台语音仍读轻量的 /broadcasts，见 index_option/io_live_voice.js）。
 *   - 第一次取整包（api，响应带 live:{epoch, rev}），之后带 since=<纪元>.<版本> 取补丁
 *     （{delta:true, live:{epoch, rev, counts}, patches:[{rev, ops}]}），用 timeline_patch.js 就地合并；
 *     没有 live 字段的响应（开盘前空框架、服务端退回整包）当整包处理，下一次不带 since；
 *   - 同一时刻只发一个请求，期间又被叫了就等它回来再补一次（门铃一响好几下只多取一次）；
 *   - 合并完按 live.counts 核对各段条数，对不上、纪元变了、版本接不上、合并抛错都立刻改取整包；
 *   - 每天对一次账（2026-11-02 网站性能第二轮，替代原来每 30 分钟取一次整包对齐——那条占了当天整包流量的约八成）：
 *     每个数据仓每天在 11:35–12:50 之间随机挑一刻（合过至少 20 次补丁之后，错过午休就在之后第一次同步时），先同步到最新版本、
 *     紧接着取一次整包，版本号一致才逐段比（不比 live、_meta 这类每次回复才有的字段）；不一致当场换上整包并通知订阅者，
 *     结果报给 /api/intraday_timeline/patch_audit（每日网站体检读出来，不一致经 Mavis 报给主人；不一致时带差异明细 diffDetail：
 *     多出 / 缺少哪几行、顺序是否不同、哪几行哪些字段两边各是什么值，2026-11-03 Mavis #150 加）；两次请求之间版本变了就下一次再试，
 *     三次都没对上记「跳过」；
 *   - 收到本页的门铃（QP.stream 的 onReport，report=opts.report、当天）就同步一次——只在有订阅者"此刻要数据"时
 *     （页面在前台看当天、或语音开关开着）；补丁内容有变时顺手换上这次响应的 _meta（调试图标看到的是最新一版）；
 *     门铃触发的请求带 fresh=1（服务端不复用写库前查的来源版本）。门铃一响所有开着语音的页面同一刻来取，第一个请求触发
 *     服务端重建，其余的拿到上一版（_meta.result_stale）——不是页面自己 5 秒轮询发起的同步拿到上一版时，约 1 秒后再取一次
 *     （随机错开 0～0.4 秒，连续最多 STALE_RETRY_MAX 次），不用等下一次门铃或 60 秒兜底
 *     （2026-11-03 网站性能第二轮复核：后台语音约一半的门铃取数拿到上一版，之后中位要等 29 秒）；
 *   - 每次内容真变了（补丁里有操作，或整包换了版本）通知订阅者 (snap)：
 *       snap = {data: 顶层浅拷贝, changed: [变了的段，按操作路径第一级], full: 是否整包, seq, live: {epoch, rev}}；
 *     数据仓自己那份只由它自己改；给每个订阅者的是各自一份顶层浅拷贝（页面会往上挂 _episodes、_attribByAnchor 这类派生字段，
 *     不能回流到数据仓、也不能被下一个补丁带着走）。整包内容版本没变（开盘前空框架重复）不通知。
 *   - 游客没有实时权限（403）：记下 denied，之后不再取（页面看当天时改走自己直接取整包的老路，提示照旧）。
 * 取数一律走 QP.fetchJson；后台发起的（语音、门铃）带 silent403 且不计入顶栏耗时，页面发起的计入顶栏（metrics）。
 * 定时：数据仓自己不起周期定时器——页面 5 秒轮询、后台语音兜底都是叫它同步，只有"拿到上一版后补取一次"是一次性的短定时
 * （在取数回来的回调里起，不是一串连着的定时器，Chrome 后台不会把它压到一分钟）；门铃订阅随页面常驻
 * （同 timeline_live_voice.js，是前端架构铁律 9「轮询挂大 Tab 生命周期」的语音例外的一部分）。
 */
window.IntradayTimelineLiveStore = (function () {
    'use strict';

    var API = '/api/intraday_timeline/day?trade_date=' + encodeURIComponent('实时');
    var REPORT = 'market_read';
    var LABEL = 'A股盯盘';
    // 每天对一次账：11:35–12:50 之间随机挑一刻；合过至少这么多次补丁才对；版本在两次请求之间变了最多再试几次
    var AUDIT_FROM_S = 11 * 3600 + 35 * 60;
    var AUDIT_TO_S = 12 * 3600 + 50 * 60;
    var AUDIT_MIN_DELTAS = 20;
    var AUDIT_MAX_TRIES = 3;
    var AUDIT_API = '/api/intraday_timeline/patch_audit';
    // 拿到上一版（服务端正在建新一版）后多久再取、随机错开多少、连续最多再取几次（重建中位约 1 秒、p90 约 4 秒）
    var STALE_RETRY_MS = 1000;
    var STALE_RETRY_JITTER_MS = 400;
    var STALE_RETRY_MAX = 6;
    // 每次回复才有、不属于数据仓内容的字段（对账时不比）；以下划线开头的同样不比（取数层注入的耗时、体积等）
    var ENVELOPE = {live: true, requested_date: true, live_drill_enabled: true};

    function Patch() { return window.IntradayTimelinePatch; }

    function liveOf(data) {
        var live = data && data.live;
        return live && live.epoch != null && live.rev != null ? {epoch: String(live.epoch), rev: Number(live.rev)} : null;
    }

    // 小数相对误差在这以内算相同：夸克手机浏览器解析 17 位有效数字的小数时，同一段文本在补丁和整包里偶尔差末位
    // （2026-11-03、11-04 都是同一台手机，Mavis #165），这不是合并错误，页面只显示到小数点后一两位也看不出来。
    var FLOAT_TOLERANCE = 1e-12;

    function nearlySameFloat(a, b) {
        if (typeof a !== 'number' || typeof b !== 'number' || Number.isInteger(a) || Number.isInteger(b)) return false;
        return Math.abs(a - b) <= FLOAT_TOLERANCE * Math.max(Math.abs(a), Math.abs(b));
    }

    /** 两个 JSON 值是否相同（对象不看键的先后，数组看顺序，小数容忍解析带来的末位误差）。 */
    function sameJson(a, b) {
        if (a === b || nearlySameFloat(a, b)) return true;
        if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
        if (Array.isArray(a) !== Array.isArray(b)) return false;
        if (Array.isArray(a)) {
            if (a.length !== b.length) return false;
            for (var i = 0; i < a.length; i++) if (!sameJson(a[i], b[i])) return false;
            return true;
        }
        var ka = Object.keys(a).filter((k) => a[k] !== undefined);
        var kb = Object.keys(b).filter((k) => b[k] !== undefined);
        if (ka.length !== kb.length) return false;
        for (var j = 0; j < ka.length; j++) {
            if (!Object.prototype.hasOwnProperty.call(b, ka[j]) || !sameJson(a[ka[j]], b[ka[j]])) return false;
        }
        return true;
    }

    /** 对账：手上合并出来的内容与整包逐段（顶层字段）比，返回不一致的段名（每次回复才有的字段不比）。 */
    function diffSegments(local, full) {
        var keys = {};
        Object.keys(local || {}).concat(Object.keys(full || {})).forEach((k) => {
            if (!ENVELOPE[k] && k.charAt(0) !== '_') keys[k] = true;
        });
        return Object.keys(keys).filter((k) => !sameJson((local || {})[k], (full || {})[k])).sort();
    }

    // 对账不一致时的差异明细（2026-11-03 Mavis #150：只报段名的话，补丁过了 2 小时保留期就查不出是哪几行哪几个字段）。
    // 列表段按行的键对齐（键与服务端补丁登记表 REGISTRY 一致；没登记的段按位置比），每段最多列几行、每行几个字段，值截断。
    var ROW_KEYS = {
        minutes: ['minute_point'], events: ['minute_point', 'event_no'], minor_ends: ['minute_point', 'event_no'],
        heat: ['minute_point', 'sector', 'direction'], index: ['t'], segments: ['seg_id'],
        attributions: ['event_minute', 'event_no'], flashes: ['flash_no'], stock_alerts: ['stock_code'], pulse_cards: ['card_id'],
    };
    var DETAIL_ROWS = 3;
    var DETAIL_FIELDS = 4;
    var DETAIL_IDS = 5;
    var DETAIL_CHARS = 160;

    function clip(v) {
        var s = v === undefined ? 'undefined' : JSON.stringify(v);
        return s.length > DETAIL_CHARS ? s.slice(0, DETAIL_CHARS) + '…' : s;
    }

    function isPlain(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }

    /** a、b 之间不同的叶子字段（路径 + 两边的值），最多 DETAIL_FIELDS 个；数组按位置往下比。 */
    function fieldDiffs(a, b, path, out) {
        if (out.length >= DETAIL_FIELDS || sameJson(a, b)) return out;
        if (isPlain(a) && isPlain(b)) {
            Object.keys(Object.assign({}, a, b)).forEach((k) => fieldDiffs(a[k], b[k], path ? path + '.' + k : k, out));
            return out;
        }
        if (Array.isArray(a) && Array.isArray(b)) {
            if (a.length !== b.length) out.push({path: path + '.length', local: a.length, full: b.length});
            for (var i = 0; i < Math.max(a.length, b.length) && out.length < DETAIL_FIELDS; i++) {
                fieldDiffs(a[i], b[i], path + '[' + i + ']', out);
            }
            return out;
        }
        out.push({path: path, local: clip(a), full: clip(b)});
        return out;
    }

    function rowId(row, keys) {
        return keys.map((k) => (row && row[k] !== undefined ? row[k] : null)).join('|');
    }

    /** 一段的差异：列表段给条数、手上多出 / 缺少的行、顺序是否不同、内容不同的行数与前几行的字段差异；其余给字段差异。 */
    function segmentDetail(name, local, full) {
        var keys = ROW_KEYS[name];
        var rowsOk = keys && Array.isArray(local) && Array.isArray(full)
            && local.concat(full).every((r) => isPlain(r));
        if (!rowsOk) return {seg: name, fields: fieldDiffs(local, full, '', [])};
        var at = (rows) => {
            var m = new Map();
            rows.forEach((r) => m.set(rowId(r, keys), r));
            return m;
        };
        var mine = at(local);
        var theirs = at(full);
        var common = local.map((r) => rowId(r, keys)).filter((id) => theirs.has(id));
        var changed = common.filter((id) => !sameJson(mine.get(id), theirs.get(id)));
        return {
            seg: name, n_local: local.length, n_full: full.length,
            extra: local.map((r) => rowId(r, keys)).filter((id) => !theirs.has(id)).slice(0, DETAIL_IDS),
            missing: full.map((r) => rowId(r, keys)).filter((id) => !mine.has(id)).slice(0, DETAIL_IDS),
            order: common.join('\n') !== full.map((r) => rowId(r, keys)).filter((id) => mine.has(id)).join('\n'),
            changed: changed.length,
            rows: changed.slice(0, DETAIL_ROWS).map((id) => ({id: id, fields: fieldDiffs(mine.get(id), theirs.get(id), '', [])})),
        };
    }

    /** 对账不一致的几段各自的差异明细（上报给服务端存进不一致样本）。 */
    function diffDetail(local, full, segments) {
        return (segments || []).map((k) => segmentDetail(k, (local || {})[k], (full || {})[k]));
    }

    /** 北京时间的日期与当日秒数（市场时钟，按服务器时间校准）；没有刷新策略模块时返回 null。 */
    function marketParts() {
        var policy = window.QPRefreshPolicy;
        return policy ? policy.beijing(policy.now()) : null;
    }

    class LiveStore {
        /**
         * opts.api（当天整包地址，带 trade_date=实时；缺省 A股盯盘）、opts.report（门铃报告名，缺省 market_read）、
         * opts.label（日志前缀）、opts.fetchJson（测试注入）、opts.now（测试注入时钟）、opts.bell=false 不订门铃、
         * opts.audit（对账上报用的数据仓名：A股盯盘 itl、股指盯盘 iow；缺省 itl，传 false 不对账）、
         * opts.market（测试注入：返回 {date, seconds} 的北京时间）、opts.random（测试注入：对账时刻、补取错开的随机数）、
         * opts.setTimeout / opts.clearTimeout（测试注入：拿到上一版后补取用的一次性定时器）。
         */
        constructor(opts) {
            var o = opts || {};
            this.api = o.api || API;
            this.report = o.report || REPORT;
            this.label = o.label || LABEL;
            this._fetch = o.fetchJson || ((url, fo) => window.QP.fetchJson(url, fo));
            this._now = o.now || (() => Date.now());
            this.data = null;        // 数据仓自己那份（只由本类改）
            this.live = null;        // {epoch, rev}；null = 下一次取整包
            this.day = null;         // 当前交易日（服务端解析「实时」得到）
            this.seq = 0;            // 内容每真变一次加一（订阅者据此判断"上次画的是不是最新"）
            this.lastAt = 0;         // 最近一次拿到响应的时刻（后台语音据此决定要不要兜底取）
            this.deltasSinceFull = 0;   // 上次整包之后合过几次补丁（对账至少要合过 AUDIT_MIN_DELTAS 次）
            this.auditKey = o.audit === false ? null : (o.audit || 'itl');
            this._market = o.market || marketParts;
            this._random = o.random || Math.random;
            this._audit = {day: null, at: 0, tries: 0, done: false, result: null};
            this.denied = false;
            this.error = null;       // 最近一次失败（成功后清空）
            this.stats = {full: 0, delta: 0, fallback: 0};
            this._subs = [];
            this._inflight = null;
            this._again = false;
            this._againPage = false;
            this._againFresh = false;
            this._lastStale = false;  // 最近一次回复是不是上一版（服务端正在建新一版）
            this._retryTimer = null;  // 拿到上一版后的补取
            this._retryCount = 0;     // 连续拿到上一版、已补取了几次
            this._setTimeout = o.setTimeout || ((fn, ms) => window.setTimeout(fn, ms));
            this._clearTimeout = o.clearTimeout || ((id) => window.clearTimeout(id));
            this._cv = null;          // 没有 live 字段的整包按内容版本判断变没变
            this._offBell = o.bell !== false && window.QP && window.QP.stream
                ? window.QP.stream.subscribe({onReport: (p) => this.ring(p)}) : null;
        }

        /**
         * 订阅：fn(snap) 在内容变了时调；opts.active() 为真表示此刻要实时数据（门铃据此决定要不要同步）。返回退订函数。
         */
        subscribe(fn, opts) {
            var sub = {fn: fn, active: (opts && opts.active) || (() => true)};
            this._subs.push(sub);
            return () => { this._subs = this._subs.filter((s) => s !== sub); };
        }

        /** 当前内容（顶层浅拷贝）；还没有返回 null。 */
        current() {
            return this.data ? this._snap([], true) : null;
        }

        /** 门铃：当天的这一页数据有更新（报告名 = opts.report），有人要数据就同步。 */
        ring(payload) {
            if (!payload || payload.report !== this.report || this.denied) return;
            if (this.day && payload.trade_date && payload.trade_date !== this.day) return;
            if (!this._subs.some((s) => s.active())) return;
            this.sync({fresh: true}).catch(() => { /* 门铃触发的失败等下一次门铃或轮询 */ });
        }

        /**
         * 同步一次（opts.page=true：页面发起，计入顶栏耗时、403 照常提示；opts.fresh=true：门铃触发，带 fresh=1）。
         * 同一时刻只发一个请求；在途时再叫，等它回来再补一次，返回的 Promise 在补的那次完成后才结算。
         * 成功结算为 current()，失败抛最后一次的错。不是页面发起的同步拿到上一版时，约 1 秒后再补取（见文件头）。
         */
        sync(opts) {
            var page = !!(opts && opts.page);
            var fresh = !!(opts && opts.fresh);
            if (this.denied) return Promise.reject(this.error || Object.assign(new Error('没有实时权限'), {status: 403}));
            if (this._inflight) {
                this._again = true;
                this._againPage = this._againPage || page;
                this._againFresh = this._againFresh || fresh;
                return this._inflight;
            }
            var run = async () => {
                var lastError = null;
                var asPage = page;
                var asFresh = fresh;
                for (;;) {
                    this._again = false;
                    this._againPage = false;
                    this._againFresh = false;
                    try {
                        await this._once(asPage, false, asFresh);
                        lastError = null;
                    } catch (error) {
                        lastError = error;
                        if (this.denied) break;
                    }
                    if (!this._again) break;
                    asPage = this._againPage;
                    asFresh = this._againFresh;
                }
                if (lastError) throw lastError;
                this._afterSync(asPage);
                await this._maybeAudit();
                return this.current();
            };
            var p = run();
            this._inflight = p;
            var clear = () => { if (this._inflight === p) this._inflight = null; };
            p.then(clear, clear);
            return p;
        }

        destroy() {
            if (this._offBell) this._offBell();
            this._offBell = null;
            this._subs = [];
            if (this._retryTimer !== null) this._clearTimeout(this._retryTimer);
            this._retryTimer = null;
        }

        // ── 内部 ──

        _url(full, fresh) {
            var url = full || !this.live || !this.data
                ? this.api : this.api + '&since=' + encodeURIComponent(this.live.epoch + '.' + this.live.rev);
            return fresh ? url + '&fresh=1' : url;
        }

        /**
         * 一次同步结束后：拿到的是上一版（服务端正在建新一版）、且不是页面自己轮询发起的、有人要数据、连续补取没超过上限，
         * 就约 1 秒后再取一次（带 fresh）；拿到新版就清零计数。
         */
        _afterSync(page) {
            if (!this._lastStale) {
                this._retryCount = 0;
                return;
            }
            if (page || this._retryTimer !== null || this._retryCount >= STALE_RETRY_MAX) return;
            if (!this._subs.some((s) => s.active())) return;
            this._retryCount += 1;
            var delay = STALE_RETRY_MS + Math.floor(this._random() * STALE_RETRY_JITTER_MS);
            this._retryTimer = this._setTimeout(() => {
                this._retryTimer = null;
                if (this.denied || !this._subs.some((s) => s.active())) return;
                this.sync({fresh: true}).catch(() => { /* 补取失败等下一次门铃或轮询 */ });
            }, delay);
        }

        _fetchOpts(page) {
            return page ? {metrics: true} : {silent403: true, pagePerf: false};
        }

        async _once(page, forceFull, fresh) {
            var resp;
            try {
                resp = await this._fetch(this._url(forceFull, fresh), this._fetchOpts(page));
            } catch (error) {
                this.error = error;
                if (error && (error.status === 403 || error.guestLimited)) this.denied = true;
                throw error;
            }
            this.lastAt = this._now();
            this.lastVia = fresh ? 'bell' : 'poll';   // 这次是门铃（含门铃后补取）还是轮询取到的：语音回执记「新事件靠门铃还是轮询看到」
            this.error = null;
            this._lastStale = !!(resp && resp._meta && resp._meta.result_stale);
            if (!resp || resp === (window.QP && window.QP.NOT_MODIFIED)) return;
            if (resp.delta === true) {
                if (this._takeDelta(resp)) return;
                this.stats.fallback += 1;
                if (forceFull) return;   // 刚取过整包还接不上：不再死循环，等下一次
                await this._once(page, true, fresh);
                return;
            }
            this._takeFull(resp);
        }

        /** 整包：换掉数据仓那份；内容版本（纪元.版本，没有时看内容版本号）没变就不通知（force：对账不一致时照样通知）。 */
        _takeFull(resp, force) {
            var live = liveOf(resp);
            var cv = (resp._meta && resp._meta.content_version) || null;
            var dayChanged = resp.requested_date !== this.day;
            var same = !dayChanged && this.data && (live
                ? this.live && this.live.epoch === live.epoch && this.live.rev === live.rev
                : !this.live && cv && cv === this._cv);
            this.stats.full += 1;
            this.data = resp;
            this.live = live;
            this.day = resp.requested_date || null;
            this._cv = live ? null : cv;
            this.deltasSinceFull = 0;
            if (same && !force) return;
            this.seq += 1;
            this._emit(Object.keys(resp), true);
        }

        /** 补丁：纪元相同、版本连续才合并；合完核对条数。接不上返回 false（调用方改取整包）。 */
        _takeDelta(resp) {
            var live = liveOf(resp);
            if (!live || !this.live || !this.data || live.epoch !== this.live.epoch) return false;
            if (resp.requested_date && resp.requested_date !== this.day) return false;
            var rev = this.live.rev;
            var patches = (resp.patches || []).filter((p) => Number(p.rev) > rev);
            for (var i = 0; i < patches.length; i++) {
                if (Number(patches[i].rev) !== rev + 1 + i) return false;   // 中间缺了版本
            }
            var last = patches.length ? Number(patches[patches.length - 1].rev) : rev;
            if (last !== live.rev) return false;
            var merged;
            try {
                merged = Patch().apply(this.data, patches);
            } catch (error) {
                console.warn('[' + this.label + '·数据仓] 补丁合不上，改取整包：', error && error.message);
                return false;
            }
            var bad = Patch().checkCounts(merged.data, (resp.live && resp.live.counts) || {});
            if (bad.length) {
                console.warn('[' + this.label + '·数据仓] 合并后条数对不上，改取整包：', bad.join('，'));
                return false;
            }
            this.stats.delta += 1;
            this.deltasSinceFull += 1;
            this.live = live;
            var data = merged.data;   // 没有操作时就是原对象：数据仓自己那份，订阅者手上是各自的浅拷贝，原地改顶层的 live 不影响他们
            data.live = {epoch: live.epoch, rev: live.rev};
            if (!merged.changed.length) return true;
            if (resp.trade_date) data.trade_date = resp.trade_date;
            if (resp.requested_date) data.requested_date = resp.requested_date;
            if (resp._meta) data._meta = resp._meta;   // 调试图标看到的是这一版的构建信息
            this.data = data;
            this.seq += 1;
            this._emit(merged.changed, false);
            return true;
        }

        /**
         * 每天对一次账（见文件头）：到了今天挑的那一刻、合过足够多的补丁、今天还没对过，就在这次同步之后对一次。
         * 在 sync 的同一个在途请求里跑，不会和别的同步交错改数据仓。
         */
        async _maybeAudit() {
            if (!this.auditKey || this.denied || !this.live || !this.data || !this.day) return;
            if (this.deltasSinceFull < AUDIT_MIN_DELTAS) return;
            var now = this._market();
            if (!now || now.date !== this.day) return;
            var a = this._audit;
            if (a.day !== this.day) {
                a = this._audit = {day: this.day, tries: 0, done: false, result: null,
                                   at: AUDIT_FROM_S + Math.floor(this._random() * (AUDIT_TO_S - AUDIT_FROM_S))};
            }
            if (a.done || now.seconds < a.at) return;
            await this._runAudit(a);
        }

        async _runAudit(a) {
            a.tries += 1;
            var local = this.data;
            var localLive = this.live;
            var resp = null;
            try {
                resp = await this._fetch(this.api, {silent403: true, pagePerf: false});
            } catch (error) {
                resp = null;
            }
            var live = liveOf(resp);
            if (!resp || resp.delta === true || !live || live.epoch !== localLive.epoch || live.rev !== localLive.rev) {
                // 两次请求之间版本变了（或取失败）：手上的不动，下一次同步再试
                if (a.tries >= AUDIT_MAX_TRIES) this._finishAudit(a, 'skipped', [], localLive);
                return;
            }
            var bad = diffSegments(local, resp);
            var detail = bad.length ? diffDetail(local, resp, bad) : [];
            this._finishAudit(a, bad.length ? 'mismatch' : 'ok', bad, localLive, detail);
            if (!bad.length) return;
            console.warn('[' + this.label + '·数据仓] 对账不一致，换上整包：', bad.join('，'), detail);
            this._takeFull(resp, true);
        }

        _finishAudit(a, result, segments, live, detail) {
            a.done = true;
            a.result = result;
            var body = JSON.stringify({store: this.auditKey, result: result, segments: segments,
                                       epoch: live.epoch, rev: live.rev, deltas: this.deltasSinceFull, detail: detail || []});
            this._fetch(AUDIT_API, {method: 'POST', body: body, silent403: true, pagePerf: false})
                .catch(() => { /* 上报失败只少一条计数，不影响页面 */ });
        }

        _snap(changed, full) {
            return {data: Object.assign({}, this.data), changed: changed.slice(), full: !!full, seq: this.seq,
                    live: this.live ? {epoch: this.live.epoch, rev: this.live.rev} : null};
        }

        _emit(changed, full) {
            this._subs.slice().forEach((s) => {
                try {
                    s.fn(this._snap(changed, full));
                } catch (error) {
                    console.error('[' + this.label + '·数据仓] 订阅者处理失败：', error);
                }
            });
        }
    }

    var stores = {};

    return {
        LiveStore: LiveStore,
        API: API,
        AUDIT_API: AUDIT_API,
        AUDIT_MIN_DELTAS: AUDIT_MIN_DELTAS,
        diffSegments: diffSegments,
        diffDetail: diffDetail,
        /**
         * 一种页面一个（按名字）：不给名字是 A股盯盘那个（页面与后台语音共用）；股指盯盘用 shared('iow', {api, report, label})。
         * opts 只在第一次建的时候用。
         */
        shared: function (name, opts) {
            var key = name || 'itl';
            return stores[key] || (stores[key] = new LiveStore(opts));
        },
        /** 测试用：丢掉共用的那个（不给名字时全部丢掉）。 */
        resetShared: function (name) {
            Object.keys(stores).forEach(function (key) {
                if (name && key !== name) return;
                stores[key].destroy();
                delete stores[key];
            });
        },
    };
})();
