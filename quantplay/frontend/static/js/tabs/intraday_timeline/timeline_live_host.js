/**
 * 盘中解析 · 当天数据仓的页面接入（混入 IntradayTimelineTab.prototype；方案「方案-盯盘页增量下发与实时提速-CC.md」5.4）。
 * 数据仓本身（取整包、取补丁、合并、核对、门铃）在 timeline_live_store.js；这里只管页面这一侧：
 *   - 什么时候走数据仓（_usesStore）：顶部交易日是「实时」或数据仓已知的当天日期（服务端认出的当天具体日期也算），不在演练，有实时权限；
 *     看历史日期、两种演练照旧直接取整包（Tab 壳的 fetchData）；
 *   - 数据仓内容变了（_onStore）：记下这之后变了哪些段，本大 Tab 在前台、标签页可见时当场画，否则等下一次 load（切回来、回到前台）再画；
 *   - 怎么画（_consumeStore）：手上已是数据仓的上一版、且之后只变了个股卡、盘面快卡（stock_alerts、pulse_cards、quiet）时局部重画（_renderLight），否则整页重画；
 *     手上已是最新一版什么都不做（"内容版本没变不重画"按纪元.版本）；
 *   - 局部重画：换上新数据（沿用上一包按别的段算好的派生字段），主图只换上新数据（timeline_chart.js 的 setStockAlerts）；事件流只替换对象变了的
 *     个股卡、快卡节点，方向卡呼吸只切换类（_patchStream），做不了（新出的卡、未归因小 Tab 等）再整条重画事件流；
 *     右栏股名呼吸跟下一次涨速榜刷新（股名格按最近一次画事件流的那一包判断）；新句子由后台语音从同一个数据仓拿。
 *     主图、泳道、卡片区、成分股表不动，跟随、选中、展开不变。
 *   - 切走又切回（S3 规则 2，2026-10-31）：看当天实时时，数据仓最近一次成功同步也算本页的取数时刻（lastFreshLoad）——
 *     语音开着时数据仓在后台按门铃与每分钟兜底同步，切回本页不再额外取，直接把数据仓手上的最新内容画上（onResumeWithoutLoad）；
 *     本页自己的记录身份变了（交易日、回放）或上次失败照旧立即取。语音关着时数据仓离开期间不动，按本页自己的记录判断。
 */
window.IntradayTimelineLiveHost = (function () {
    'use strict';

    // 数据仓的补丁只改了这几段时局部重画（个股卡、盘面快卡与"不念"名单）
    var LIGHT_SEGMENTS = ['stock_alerts', 'pulse_cards', 'quiet'];
    // 页面按别的段算好挂在整包上的派生字段：局部重画时沿用上一包的
    var DERIVED = ['_episodes', '_attribByAnchor', '_attribByEvent'];

    var methods = {
        /** 顶部交易日看的是当天实时（「实时」，或数据仓已知的当天日期），不在演练，数据仓可用。 */
        _usesStore() {
            const st = this.liveStore;
            if (!st || st.denied || this.drilling) return false;
            const p = this.getTradeDateParam();
            return p === '实时' || (!!st.day && p === st.day) || (!!this._liveDay && p === this._liveDay);
        },

        /**
         * BaseTab 切回判断与定时对齐读的「上次成功取数」：本页自己的记录与数据仓最近一次成功同步取较新的那个
         * （只在看当天实时、本页记录身份没变、数据仓手上有内容且上次同步没失败时）。数据仓的时刻按它自己的时钟记，按「距今多久」换算到市场时钟。
         */
        lastFreshLoad() {
            const own = this._lastLoadOk;
            const st = this.liveStore;
            if (!own || own.identity !== this.loadIdentity() || !st || st.error || !st.lastAt || !st.data || !this._usesStore()) return own;
            const policy = window.QPRefreshPolicy;
            const storeNow = typeof st._now === 'function' ? st._now() : Date.now();
            const storeAt = (policy ? policy.now() : Date.now()) - (storeNow - st.lastAt);
            return storeAt > own.at ? {at: storeAt, identity: own.identity} : own;
        },

        /** 切回且不立即取：离开期间数据仓同步来的新内容（语音开着时）当场画上；涨停泳道到了 20 秒也补取一次。 */
        onResumeWithoutLoad() {
            if (this._usesStore()) this._consumeStore();
            if (this._ztSync) this._ztSync();
        },

        /** 门铃来时数据仓要不要为本页同步：本大 Tab 在前台、浏览器标签页可见、看的是当天实时。 */
        _wantsStore() {
            return !!(this._tabActive && !window.document.hidden && this._usesStore());
        },

        /** 数据仓内容变了：记下变了哪些段；本页此刻在看当天实时且在前台就画，不在前台的等下一次 load（切回来、回到前台时）再画。 */
        _onStore(snap) {
            const pend = this._storePending || (this._storePending = {full: false, changed: new Set()});
            pend.full = pend.full || snap.full;
            snap.changed.forEach((k) => pend.changed.add(k));
            if (this._wantsStore()) this._consumeStore();
        },

        /**
         * 把数据仓的最新内容画上：页面手上已经是数据仓的上一版、且这之后只变了个股卡、快卡（stock_alerts、pulse_cards、quiet）时局部重画，否则整页重画。
         * 手上已经是最新一版时什么都不做（"内容版本没变不重画"，按纪元.版本，见 render）。
         */
        _consumeStore() {
            const st = this.liveStore;
            const snap = st && st.current();
            if (!snap) return;
            const pend = this._storePending || {full: true, changed: new Set()};
            this._storePending = null;
            if (this._storeSeq === snap.seq && this.data) return;
            const light = this._storeSeq !== null && !pend.full && pend.changed.size > 0
                && Array.from(pend.changed).every((k) => LIGHT_SEGMENTS.indexOf(k) >= 0)
                && this.data && this.data.available && snap.data.available && !this.drilling
                && this.data.trade_date === snap.data.trade_date;
            this._fromStore = true;
            try {
                if (light) this._renderLight(snap.data);
                else this.render(snap.data);
            } finally {
                this._fromStore = false;
            }
            this._storeSeq = snap.seq;
        },

        /**
         * 局部重画（只变了个股卡、快卡）：换上新数据（沿用上一包按别的段算好的派生字段），重画事件流（含未归因计数）与泳道个股气泡；
         * 右栏股名呼吸跟下一次涨速榜刷新（股名格按最近一次画事件流的那一包判断）。新句子由后台语音从数据仓拿（订阅同一个数据仓）。
         * 主图、泳道、卡片区、成分股表不动，跟随、选中、展开不变。
         */
        _renderLight(data) {
            const prev = this.data;
            DERIVED.forEach((k) => { if (k in prev) data[k] = prev[k]; });
            data._attrOpen = this.attrOpen;
            this.data = data;
            this._lastSig = this._sigOf(data);
            if (window.IntradayTimelineAttack) window.IntradayTimelineAttack.setCards(data.trade_date, data.pulse_cards);   // 开盘主攻的卡走这条路，灯要跟上
            // 先画气泡（要读画布几何量）、再写事件流 DOM：读写不交错，免得浏览器为读几何量当场把整条事件流重新排版
            if (this.chart) this.chart.setStockAlerts(data);
            if (!this._patchStream(prev, data)) this._renderStream();
        },

        /**
         * 事件流按需替换（10-23 主控实测：765 张卡整条重写 42ms）：数据仓的补丁是结构共享的，没改的个股卡还是同一个对象，
         * 只为对象变了的卡重新出 HTML、替换 data-itl-stock-alert=<代码> 那个节点；方向卡跟着呼吸（directionKeys）的差异只切换类。
         * 做不了时返回 false，调用方整条重画：在「未归因」小 Tab 下、有新出的卡或少了卡、卡的先后变了、变了的卡换了所在分钟
         * （位置会变）、找不到对应节点。
         */
        _patchStream(prev, data) {
            const SA = window.IntradayTimelineStockAlerts;
            const PC = window.IntradayTimelinePulseCards;
            const stream = this.root && this.root.querySelector('.itl-stream');
            if (!SA || !SA.cardHtml || !stream || this.sideTab === 'open') return false;
            const swaps = [];
            const alerts = this._swapsOf(stream, prev.stock_alerts, data.stock_alerts, 'stock_code', 'data-itl-stock-alert',
                (a) => SA.cardHtml(a, data));
            if (!alerts) return false;
            swaps.push(...alerts);
            if (prev.pulse_cards !== data.pulse_cards) {
                const cards = PC ? this._swapsOf(stream, prev.pulse_cards, data.pulse_cards, 'card_id', 'data-itl-pulse-card',
                    (c) => PC.cardHtml(c)) : null;
                if (!cards) return false;
                swaps.push(...cards);
            }
            const before = SA.directionKeys(prev);
            const after = SA.directionKeys(data);
            const flips = Object.keys(Object.assign({}, before, after)).filter((k) => (k in before) !== (k in after));
            const cards = flips.map((k) => stream.querySelector(`.itl-ev[data-itl-ev="${CSS.escape(k)}"]`));
            if (cards.some((el) => !el)) return false;
            const tpl = document.createElement('template');
            swaps.forEach(([node, html]) => {
                tpl.innerHTML = html;
                const fresh = tpl.content.firstElementChild;
                if (fresh) node.replaceWith(fresh);
            });
            flips.forEach((k, i) => cards[i].classList.toggle('itl-sa--breath', k in after));
            SA.markPainted(data);   // 右栏股名呼吸按这一包判断
            if (SA.bindPopovers && swaps.length) SA.bindPopovers(stream);   // 换上来的个股卡「强烈关注」标签绑小框
            return true;
        },

        /**
         * 一段卡片（个股卡按代码、快卡按卡号）里对象变了的那几张：返回 [[事件流里的节点, 新 HTML], ...]；
         * 条数变了、先后变了、换了所在分钟、找不到节点时返回 null（调用方整条重画事件流）。
         */
        _swapsOf(stream, olds, news, idKey, attr, htmlOf) {
            olds = olds || [];
            news = news || [];
            if (olds.length !== news.length) return null;
            const out = [];
            for (let i = 0; i < news.length; i++) {
                const a = olds[i];
                const b = news[i];
                if (a === b) continue;
                if (!a || !b || a[idKey] !== b[idKey] || a.node_minute !== b.node_minute) return null;
                const node = stream.querySelector(`[${attr}="${CSS.escape(String(b[idKey]))}"]`);
                if (!node) return null;
                out.push([node, htmlOf(b)]);
            }
            return out;
        },
    };

    return {apply: function (proto) { Object.assign(proto, methods); }, LIGHT_SEGMENTS: LIGHT_SEGMENTS};
})();
