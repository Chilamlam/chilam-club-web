/**
 * 盘中解析 · 两种演练的调度（混入 IntradayTimelineTab.prototype；Tab 壳只管渲染，演练的进出、取数、语音在这里）。
 *   - 轻量演练（timeline_drill.js 的演练条）：回看库里已有的结果，每一步取 /day?as_of=那一分钟（后端截到那一刻能看到的内容）；
 *     自动前进读这一步新出现的；拖动、上/下1分钟停在某一分钟时，那一分钟有事件就直接读出来（调语音用）。
 *     个股表（今日拉升、今日涨停、前排龙种等）跟着回到那一分钟：主页面 _syncTableAsOf 把分钟交给它们，地址带 replay_minute（后端现拼那一分钟的帧）。
 *   - 实盘演练（timeline_live_drill.js 的演练条，本机调试用）：起后台进程逐分钟真实调模型写调试表，
 *     页面每秒取 /day?dataset=drill（游标 = 调试表里最后写下的那一分钟），像看实盘一样跟随最新、只读新出现的；
 *     右栏个股快照也读调试表（dataset=drill）。退出时停掉进程，免得在后台继续花 Token。
 *     往回看（拖演练条上的时间轴、点卡片或主图选了别的分钟）就暂停：通知进程停在下一分钟之前、停止轮询；拖时间轴时取
 *     /day?dataset=drill&as_of=那一分钟（右栏涨速榜跟着切）。拖到最右、点顶部提示里的「回到实时」或按 Esc 通知进程继续、恢复轮询，
 *     继续后第一次取到的只记下不读（暂停期间看过的不重复读）。
 *     切到别的大 Tab 只停页面轮询、后台进程照跑，切回来恢复轮询（切走期间写下的只记下不读）；进程只在点「停止」「退出演练」、
 *     切了日期、或刷新 / 关闭页面时停。刷新或关闭时带上本页起的那一场的进程号发停止（sendBeacon，卸载时普通请求会被浏览器丢掉），
 *     别的页面后来新开的一场不受影响。
 *   - 轻量演练走补丁（10-23 增量下发「一·续」）：手上的包正是同一天上一步游标那一刻的轻量演练包时，请求带 since_as_of=<上一步游标>，
 *     服务端把两个游标的截断比对成补丁 {delta:true, drill_since, patches}，用 timeline_patch.js 合并到上一步的包上；
 *     对不上（游标不是手上那一刻、合并抛错、条数不对、合完游标不是这一步）就不带 since_as_of 重取整包。
 * 两种演练的演练条都和尺寸按钮占同一行，进入时换下尺寸按钮，主图不跳。点事件卡片时直接读这一条（两种演练都有，实盘不读）。
 * 演练的语音只走播放器的演练通道（voice.drill）：进出演练、拖动、暂停只清演练自己的，实盘那条通道照常播当天盘中新出现的。
 */
window.IntradayTimelineDrillHost = (function () {
    'use strict';

    var LIVE_POLL_MS = 1000;
    var LIVE_API = '/api/intraday_timeline/live_drill/';

    var methods = {
        _paintDrillEntry() {
            const ok = !!(this.data && (this.data.available || (this.data.drill && this.data.drill.mode === 'live'))
                && (this.data.axis || []).length);
            this.root.querySelectorAll('[data-itl-drill-enter]').forEach((btn) => { btn.disabled = !ok && !this.drilling; });
            // 实盘演练只在 MacBook 本机调试服务里能起进程：服务端随数据告诉页面（live_drill_enabled），线上页面不露出入口
            const live = this.root.querySelector('[data-itl-drill-enter="live"]');
            if (live && this.data) live.hidden = !this.data.live_drill_enabled;
            // 演练按钮后面的问号：实盘演练入口露出时才讲它（2026-11-30）；换了 key 要重绑，帮助浮层才换内容
            const help = this.root.querySelector('.itl-help-drill');
            const key = live && !live.hidden ? 'itl-help-drill' : 'itl-help-drill-light';
            if (help && help.getAttribute('data-qp-help') !== key) {
                help.setAttribute('data-qp-help', key);
                if (this._bindHelp) this._bindHelp(help.parentElement);
            }
        },

        _isLiveDrill() {
            return this.drilling && this.drillMode === 'live';
        },

        /** 进入演练：mode = light 轻量演练（停在开盘不自动播放）/ live 实盘演练（显示上一次的调试数据，点开始才跑）。 */
        _enterDrill(mode) {
            if (this.drilling || !this.data || !this.data.trade_date) return;
            // 刚切了交易日、整天的包还在路上：等它回来再进，否则会拿上一个日期进演练
            if (this._loadPromise) { this._loadPromise.then(() => this._enterDrill(mode)); return; }
            if (mode === 'light' && (!this.drill || !this.data.available)) return;
            if (mode === 'live' && !this.liveBar) return;
            this.drilling = true;
            this.drillMode = mode === 'live' ? 'live' : 'light';
            this.drillDate = this.data.trade_date;
            this._drillParam = this.getTradeDateParam();   // 回到本 Tab 时据此判断日期变没变（变了才退出演练）
            this.follow = true;
            this._drillRaw = null;
            if (this.voice) this.voice.drill.forget();   // 进演练后的第一包只记下不读
            if (this.stocks) this.stocks.close();
            if (this.chart && this.chart.setMovers) this.chart.setMovers(null);   // 泳道右侧的强度急变标记等演练那一分钟的快照到了再画
            this._toggleDrillBar(true);
            this._paintVoice();
            if (this.drillMode === 'light') {
                const full = this.data.drill ? this.data.drill.full_last_minute : (this.data.summary || {}).last_minute;
                this.drill.enter(this.data.axis, full, this.data.axis[0]);
                return;
            }
            this._livePaused = false;
            this._liveTimerOn();
        },

        _liveTimerOn() {
            if (this._liveTimer) window.clearInterval(this._liveTimer);
            this._livePoll();
            this._liveTimer = window.setInterval(() => { if (!document.hidden) this._livePoll(); }, LIVE_POLL_MS);
        },

        _liveTimerOff() {
            if (this._liveTimer) window.clearInterval(this._liveTimer);
            this._liveTimer = null;
        },

        /** 实盘演练往回看：暂停进程（停在下一分钟之前）、停轮询、清掉积压的播报。 */
        _livePause() {
            if (!this._isLiveDrill() || this._livePaused) return;
            this._livePaused = true;
            this._liveTimerOff();
            if (this.voice) this.voice.drill.silence();
            if (this.data && this.data.drill && (this.data.drill.runner || {}).running) {
                this._livePost('pause', {}).catch((error) => this._statusError(`暂停失败：${error.message}`));
            }
        },

        /** 回到实时：通知进程继续、恢复轮询；继续后第一次取到的只记下不读。 */
        _liveResume() {
            if (!this._isLiveDrill()) return;
            this._livePaused = false;
            this.follow = true;
            this._liveQuietOnce = true;
            this._livePost('resume', {}).catch(() => { /* 进程已停：无事可继续 */ });
            this._liveTimerOn();
        },

        /** 拖实盘演练的时间轴：拖到最后写下的那一分钟就是回到实时，否则暂停并取那一分钟能看到的内容。 */
        async _liveSeek(t) {
            const drill = (this.data && this.data.drill) || {};
            const last = drill.full_last_minute || drill.as_of;
            if (!last || t >= last) { this._liveResume(); return; }
            this._livePause();
            const seq = ++this._drillSeq;
            const params = new URLSearchParams({trade_date: this.drillDate, dataset: 'drill', as_of: t});
            let data;
            try {
                data = await window.QP.fetchJson(`${this.apiUrl}?${params.toString()}`, {metrics: true});
            } catch (error) {
                if (seq === this._drillSeq) this._statusError(`回看取数失败：${(error && error.message) || error}`);
                return;
            }
            if (seq !== this._drillSeq || !this._isLiveDrill() || !this._livePaused) return;
            this.follow = true;
            if (this.voice) this.voice.drill.silence();
            this._announce = false;
            this.render(data);
            if (this.voice) this.voice.drill.say(this.voice.itemsAt(this.data, t));
        },

        /**
         * 退出演练；reload=true 时重新取整天（实盘继续轮询）。实盘演练退出时停掉后台进程；
         * keepRunner=true 只退页面不发停止（页面卸载时：本页起的那一场已由 _liveRelease 带进程号停掉，别人起的不该停）。
         */
        _exitDrill(reload, keepRunner) {
            if (!this.drilling) return;
            if (this.drillMode === 'live') {
                this._liveTimerOff();
                this._livePaused = false;
                if (!keepRunner) {
                    this._livePid = null;
                    this._livePost('stop', {}).catch(() => { /* 没开起来或已停：无事可停 */ });
                }
            } else {
                this.drill.exit();
            }
            this.drilling = false;
            this._drillRaw = null;
            this._drillSeq += 1;
            this._syncTableAsOf();   // 表回到跟顶部交易日
            this._toggleDrillBar(false);
            if (this.stocks) this.stocks.close();
            if (this.voice) this.voice.drill.forget();
            if (this.chart && this.chart.setMovers) this.chart.setMovers(null);   // 回到最新：标记等概念面板交来最新的一份
            this.follow = true;
            if (reload) this.load(false);
        },

        _toggleDrillBar(on) {
            const size = this.root.querySelector('.itl-size');
            const light = this.root.querySelector('.itl-drill');
            const live = this.root.querySelector('.itl-livedrill');
            if (size) size.hidden = on;
            if (light) light.hidden = !(on && this.drillMode === 'light');
            if (live) live.hidden = !(on && this.drillMode === 'live');
            this.root.classList.toggle('itl--drill', on);
        },

        /**
         * 轻量演练取数：那一分钟盘中能看到的内容（后端截断）；自动前进读新出现的，拖动或上/下1分钟读落点那一分钟的。
         * 手上有上一步的干净包时只取两个游标之间的补丁（见文件头）。
         */
        async _drillTo(t, reason) {
            if (!this.drilling || !t) return;
            const seq = ++this._drillSeq;
            let data;
            try {
                data = await this._drillFetch(t);
            } catch (error) {
                if (seq === this._drillSeq) this._statusError(`演练取数失败：${(error && error.message) || error}`);
                return;
            }
            if (seq !== this._drillSeq || !this.drilling) return;
            this._drillRaw = Object.assign({}, data);   // 渲染会往包上挂派生字段，留一份干净的顶层给下一步合并
            if (reason !== 'tick') {
                this.follow = true;
                if (this.voice) this.voice.drill.silence();
            }
            this._announce = reason === 'tick' && !(this.drill && !this.drill.playing);   // 取数途中点了暂停：这一步只显示、不念
            this.render(data);
            if (reason !== 'tick' && this.voice) this.voice.drill.say(this.voice.itemsAt(this.data, t));
        },

        /** 轻量演练某一步的包：能接上一步就取补丁合并，否则（或合不上）取整包。 */
        async _drillFetch(t) {
            const base = this._drillRaw;
            const ok = !!(base && base.drill && base.drill.mode === 'light' && base.drill.as_of && base.trade_date === this.drillDate
                && window.IntradayTimelinePatch);
            const params = new URLSearchParams({trade_date: this.drillDate, as_of: t});
            if (ok) params.set('since_as_of', base.drill.as_of);
            const resp = await window.QP.fetchJson(`${this.apiUrl}?${params.toString()}`, {metrics: true});
            if (!resp || resp.delta !== true) return resp;
            const merged = ok ? this._mergeDrill(base, resp, t) : null;
            if (merged) return merged;
            params.delete('since_as_of');
            return window.QP.fetchJson(`${this.apiUrl}?${params.toString()}`, {metrics: true});
        },

        /** 把两个游标之间的补丁合到上一步的包上；接不上返回 null。 */
        _mergeDrill(base, resp, t) {
            const Patch = window.IntradayTimelinePatch;
            if (resp.drill_since !== base.drill.as_of) return null;
            let data;
            try {
                data = Patch.apply(base, resp.patches || []).data;
            } catch (error) {
                console.warn('[A股盯盘·轻量演练] 补丁合不上，改取整包：', error && error.message);
                return null;
            }
            const counts = resp.counts || (resp.live && resp.live.counts) || null;
            if (counts && Patch.checkCounts(data, counts).length) return null;
            if (!data.drill || data.drill.as_of !== t) return null;
            data = Object.assign({}, data);
            ['trade_date', 'requested_date', 'live_drill_enabled', '_meta'].forEach((k) => { if (k in resp) data[k] = resp[k]; });
            return data;
        },

        /** 实盘演练：取调试表里最新写下的那一刻（上一次还没回来就跳过这一拍，不叠请求）。 */
        async _livePoll() {
            if (!this._isLiveDrill() || this._livePolling || this._livePaused || this._liveAway) return;
            const seq = ++this._drillSeq;
            const params = new URLSearchParams({trade_date: this.drillDate, dataset: 'drill'});
            let data;
            this._livePolling = true;
            try {
                data = await window.QP.fetchJson(`${this.apiUrl}?${params.toString()}`, {metrics: true});
            } catch (error) {
                if (seq === this._drillSeq) this._statusError(`实盘演练取数失败：${(error && error.message) || error}`);
                return;
            } finally {
                this._livePolling = false;
            }
            if (seq !== this._drillSeq || !this._isLiveDrill() || this._livePaused || this._liveAway) return;
            this._announce = !this._liveQuietOnce;
            this._liveQuietOnce = false;
            this.render(data);
        },

        async _livePost(action, body) {
            const response = await window.fetch(LIVE_API + action, {
                method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
            });
            const json = await response.json().catch(() => ({}));
            if (!response.ok || json.success === false) throw new Error(json.message || `HTTP ${response.status}`);
            return json.data;
        },

        /** 开始实盘演练（点击里调用：顺带解锁语音）。之后来的每一条都是新的，全部要读。 */
        async _liveStart(start, pace) {
            if (this.voice) this.voice.unlock();
            try {
                const status = await this._livePost('start', {trade_date: this.drillDate, start: start, pace: pace});
                this._livePid = (status && status.pid) || null;
            } catch (error) {
                this._statusError(`实盘演练没开起来：${error.message}`);
                return;
            }
            this.follow = true;
            this._livePaused = false;
            this._liveQuietOnce = false;
            if (this.voice) { this.voice.drill.silence(); this.voice.drill.startFresh(); }
            this._liveTimerOn();
        },

        async _liveStop() {
            this._livePid = null;
            try {
                await this._livePost('stop', {});
            } catch (error) {
                this._statusError(`停止失败：${error.message}`);
            }
            this._livePaused = false;
            this._liveTimerOn();
        },

        /** 刷新或关闭页面：带进程号停掉本页起的那一场（别的页面后来新开的不受影响）。可重复调用。 */
        _liveRelease() {
            const pid = this._livePid;
            this._livePid = null;
            if (!pid) return;
            const body = JSON.stringify({pid: pid});
            const beacon = window.navigator && typeof window.navigator.sendBeacon === 'function'
                && window.navigator.sendBeacon(LIVE_API + 'stop', new Blob([body], {type: 'application/json'}));
            if (!beacon) {
                window.fetch(LIVE_API + 'stop', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: body,
                                                 keepalive: true}).catch(() => { /* 页面已在卸载，停不掉由服务端兜底 */ });
            }
        },

        /** 切走本 Tab：实盘演练只停页面轮询，后台进程照跑。 */
        _drillAway() {
            if (!this._isLiveDrill()) return;
            this._liveAway = true;
            this._liveTimerOff();
        },

        /** 切回本 Tab：实盘演练没在往回看就恢复轮询，切走期间写下的只记下不读（免得回来一口气读一串）。 */
        _drillBack() {
            this._liveAway = false;
            if (!this._isLiveDrill() || this._livePaused || this._liveTimer) return;
            this._liveQuietOnce = true;
            this._liveTimerOn();
        },

        /**
         * 演练里点个股卡、盘面快卡、快讯、归因卡：直接念这一张（10-24 用户定，调播报用；方向卡在主页面的点击里另外处理）。
         * 点个股名字是开 K 线、点归因的展开收起只是展开，都不念。返回是否念了。
         */
        _drillSayCard(target) {
            if (!this.drilling || !this.voice || target.closest('.stock-name-link, [data-itl-attr-toggle]')) return false;
            const kinds = [['stock', 'data-itl-stock-alert'], ['pulse', 'data-itl-pulse-card'], ['flash', 'data-itl-flash'],
                           ['attr', 'data-itl-attr']];
            for (const [kind, attr] of kinds) {
                const el = target.closest('[' + attr + ']');
                if (el && this.root.contains(el)) {
                    return this.voice.drill.say(this.voice.cardItems(this.data, kind, el.getAttribute(attr))).length > 0;
                }
            }
            return false;
        },

        /** 演练出错（取数失败、进程没开起来、暂停停止失败）：写进正在用的演练条（2026-11-30 标题行去掉后由那里挪来）；
         *  轻量演练写在「已走完」那格，实盘演练写在状态那格（下一次取到演练状态时换回正常状态）。 */
        _statusError(text) {
            const live = this.drillMode === 'live';
            const el = this.root.querySelector(live ? '.itl-livedrill [data-itl-live-state]' : '.itl-drill [data-itl-drill-note]');
            if (!el) return;
            el.textContent = text;
            el.title = text;
            el.classList.add('is-error');
        },
    };

    return {apply: function (proto) { Object.assign(proto, methods); }};
})();
