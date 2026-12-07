/**
 * QPPanelFreshness — 页面里各自取数的面板的「上次成功取数 + 对齐定时器」（P0-QuantPlay网站性能与VPS接入 · S3 规则 2，2026-10-31）。
 *
 * BaseTab 管一级 Tab 这一层（canReuseOnReturn / resumeWithoutLoad）；一页里还有自己起轮询的面板（A股盯盘的涨速榜、
 * 重点关注、概念雷达、右栏筛选表等），它们重新露出来、浏览器标签页回前台时用这里同一套判断，不再各写一套：
 *   - 记录：begin() 记下这次取数的身份（identity()：地址 / 交易日 / 参数 / 回放时点拼成的串）与开始时刻（市场时钟），
 *     done(token, ok) 结算；只认最后一次开始的那个，失败清空记录；
 *   - 新鲜：isFresh() = 身份没变、距上次成功取数（或同身份在途请求的开始时刻）不到门槛 min(刷新周期, 30 秒)；
 *     第一次、上次失败、身份变了（换交易日、进出回放、改参数）一律不新鲜 → 立即取；
 *   - 定时：arm(onTick) 开始轮询，第一轮排在「上次取数时刻 + 周期」（不新鲜时当场调一次 onTick）；之后每轮一个周期，
 *     每次 begin() 都把下一轮重新对齐到「这次开始 + 周期」。所以面板重新露出来时：不到门槛直接显示已有内容、
 *     最多晚一个周期；超过门槛立即取。disarm() 停。
 *   - 浏览器标签页在后台时定时器这一轮跳过（铁律 9：后台标签暂停轮询）；回前台时不新鲜就立即补一轮，新鲜就等下一轮。
 * 时钟统一用 QPRefreshPolicy.now()（沙箱可注入假时钟），没有时用 Date.now()。
 * A股休市（第二轮 2026-11-02）：create 时传 marketHours: 'cn' 的面板，休市时周期拉长到至少 60 秒
 * （QPRefreshPolicy.cnIdleInterval，开盘一到回原节奏）；资讯类面板（题材催化、个股原因等午休也会更新的）不传。
 *
 * 不适用：两路语音的后台通道与告警浮球（切走也要继续取，自己管定时器、传 pagePerf:false，见前端架构铁律 9）。
 *
 * 另有 doorbell(opts)：推送门铃触发的反拉按页面定时刷新同一节奏限频、周期内的门铃合并成一次（竞价页两块面板在用）。
 *
 * 用法：
 *   this.fresh = QPPanelFreshness.create({periodMs: 5000, identity: () => this._url()});
 *   const token = this.fresh.begin();  … 成功 this.fresh.done(token, true)；失败 this.fresh.done(token, false)
 *   露出来且在跟实时：this.fresh.arm(() => this._load())；藏起来或不跟实时：this.fresh.disarm()
 */
(function () {
    'use strict';

    var RETURN_CAP_MS = 30000;   // 立即重取门槛的上限（S3 规则 2：门槛 = min(刷新周期, 30 秒)）

    function clockNow() {
        var policy = typeof window !== 'undefined' ? window.QPRefreshPolicy : null;
        return policy && typeof policy.now === 'function' ? policy.now() : Date.now();
    }

    function pageHidden() {
        return typeof document !== 'undefined' && !!document.hidden;
    }

    class PanelFreshness {
        /**
         * opts.periodMs：刷新周期（毫秒，或返回毫秒的函数）；opts.identity()：这份数据的身份串；opts.onTick：同 arm 的参数；
         * opts.marketHours：'cn' 按 A股交易时段（休市拉长到至少 60 秒）。
         */
        constructor(opts) {
            var o = opts || {};
            this._period = o.periodMs;
            this._marketHours = o.marketHours || null;
            this._identity = typeof o.identity === 'function' ? o.identity : function () { return ''; };
            this._onTick = typeof o.onTick === 'function' ? o.onTick : null;
            this.lastOk = null;     // {identity, at}：上次成功取数
            this.pending = null;    // {identity, at, id}：最后一次开始、还没结算的取数
            this._seq = 0;
            this.armed = false;
            this._timer = null;
            this._onVisible = () => {
                if (!pageHidden() && this.armed && !this.isFresh()) this._fire('visible');
            };
        }

        period() {
            var p = typeof this._period === 'function' ? this._period() : this._period;
            if (!(p > 0)) return 0;
            var policy = typeof window !== 'undefined' ? window.QPRefreshPolicy : null;
            return this._marketHours === 'cn' && policy ? policy.cnIdleInterval(p, clockNow()) : p;
        }

        /** 立即重取门槛 = min(刷新周期, 30 秒)；没有周期时按 30 秒。 */
        threshold() {
            var p = this.period();
            return Math.min(p > 0 ? p : RETURN_CAP_MS, RETURN_CAP_MS);
        }

        identity() {
            return String(this._identity());
        }

        /** 一次取数开始：返回结算用的 token；轮询中则把下一轮对齐到「现在 + 周期」。 */
        begin() {
            var token = {identity: this.identity(), at: clockNow(), id: ++this._seq};
            this.pending = token;
            if (this.armed) this._schedule(this.period());
            return token;
        }

        /** 结算：只认最后一次开始的那个；ok 为假（失败、取回来没画上）清空记录，下次露出来立即取。 */
        done(token, ok) {
            if (!token) return;
            if (this.pending && this.pending.id === token.id) this.pending = null;
            if (token.id !== this._seq) return;
            this.lastOk = ok ? {identity: token.identity, at: token.at} : null;
        }

        /** 手上的内容作废（例如被清空）：下次露出来立即取。 */
        invalidate() {
            this.lastOk = null;
        }

        /** 当前身份的参照时刻：同身份的在途请求优先（它回来就是新的），其次上次成功取数。 */
        _ref() {
            var id = this.identity();
            if (this.pending && this.pending.identity === id) return this.pending;
            return this.lastOk && this.lastOk.identity === id ? this.lastOk : null;
        }

        isFresh() {
            var ref = this._ref();
            return !!ref && clockNow() - ref.at < this.threshold();
        }

        /** 距下一轮还有多久：按参照时刻 + 周期；没有参照（第一次、失败、身份变了）为 0。 */
        dueIn() {
            var ref = this._ref();
            var p = this.period();
            if (!ref) return 0;
            return Math.min(p, Math.max(0, ref.at + p - clockNow()));
        }

        /**
         * 开始轮询（已在轮询时不动）：新鲜就排在「参照时刻 + 周期」；不新鲜当场来一轮（同步调 onTick，
         * 浏览器标签页在后台时跳过、回前台再补）。调用方先发起的取数会记成在途，所以「先取再 arm」不会重复取。
         */
        arm(onTick) {
            if (typeof onTick === 'function') this._onTick = onTick;
            if (this.armed) return;
            this.armed = true;
            if (typeof document !== 'undefined' && document.addEventListener) {
                document.addEventListener('visibilitychange', this._onVisible);
            }
            if (this.isFresh()) this._schedule(this.dueIn());
            else this._fire('arm');
        }

        disarm() {
            this.armed = false;
            if (this._timer) clearTimeout(this._timer);
            this._timer = null;
            if (typeof document !== 'undefined' && document.removeEventListener) {
                document.removeEventListener('visibilitychange', this._onVisible);
            }
        }

        _schedule(delayMs) {
            if (this._timer) clearTimeout(this._timer);
            this._timer = setTimeout(() => this._fire('timer'), Math.max(0, delayMs));
        }

        /** reason：timer 定时到点 / arm 开始时不新鲜 / visible 回前台时不新鲜。 */
        _fire(reason) {
            if (reason === 'timer') this._timer = null;
            if (!this.armed) return;
            this._schedule(this.period());
            if (reason !== 'visible' && pageHidden()) return;
            if (this._onTick) this._onTick(reason);
        }
    }

    /**
     * 门铃限频（2026-10-31，S3 降频遗漏补齐）：推送门铃（QP.stream 的 onTick）触发的反拉和页面定时刷新同一节奏——
     * 距上次取数（定时刷新或门铃，都算）满一个周期才取；周期内到达的门铃合并成「上次 + 周期」那一刻的一次。
     * opts.intervalMs()：当前周期（毫秒，可随时段变）；opts.lastAt()：上次取数开始的时刻（市场时钟，没有为 0）；
     * opts.fire()：真正去取（可见性等守卫由调用方在 fire 里自己判断）。返回 {ring(), cancel(), pending()}。
     */
    function doorbell(opts) {
        var timer = null;
        return {
            ring: function () {
                if (timer) return;   // 已经排着一次：这次门铃并进去
                var wait = (Number(opts.lastAt()) || 0) + opts.intervalMs() - clockNow();
                if (wait <= 0) { opts.fire(); return; }
                timer = setTimeout(function () { timer = null; opts.fire(); }, wait);
            },
            cancel: function () {
                if (timer) clearTimeout(timer);
                timer = null;
            },
            pending: function () { return !!timer; },
        };
    }

    var api = {
        PanelFreshness: PanelFreshness,
        RETURN_CAP_MS: RETURN_CAP_MS,
        create: function (opts) { return new PanelFreshness(opts); },
        doorbell: doorbell,
        now: clockNow,
    };
    if (typeof window !== 'undefined') window.QPPanelFreshness = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
