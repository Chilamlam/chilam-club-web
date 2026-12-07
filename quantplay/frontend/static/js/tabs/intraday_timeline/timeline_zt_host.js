/**
 * 盘中解析 · 主图泳道的「异动泳道 / 涨停泳道」切换（2026-10-22 S2，混入 IntradayTimelineTab.prototype）。
 *   - 切换按钮放在「上一分钟 / 下一分钟」左边（公共单选组 SelectionControls，紫色 = 模式选择），选择记在本机浏览器里；
 *   - 切到涨停泳道时取 /api/intraday_timeline/zt_lanes（涨停台账，一次一天）交给主图：历史日每个交易日只取一次；
 *     当天随整包重画时最多每 20 秒重取一次（带 ETag，台账没变服务端回 304）；演练不另取，主图按演练分钟截。
 *   - 门铃（2026-10-26 接实时）：盘中解读进程的涨停台账线程每 15 秒按已走完的分钟重算，内容变了写库并推门铃
 *     （报告名 zt_ledger，和整包门铃 market_read 分开，不触发整包与语音重取）；本 Tab 在前台、看着当天、停在涨停泳道时收到就立刻重取。
 *     上面那条随整包重画的重取照跑，是门铃断了时的兜底。
 *   - 点触板点或拨名字（2026-10-26）：选中那一分钟，右栏下方列这一拨的股（点拨名字列整拨、点点列这拨到它为止的几只），
 *     走 _pick 的 zt 选项（tab_intraday_timeline.js 的 _syncRight 按它开个股表）。
 * 泳道怎么画见 timeline_zt_lanes.js，接进主图见 timeline_chart.js（setLaneMode / setZt）。
 */
window.IntradayTimelineZtHost = (function () {
    'use strict';

    var MODE_KEY = 'itl-lane-mode-v1';
    var API = '/api/intraday_timeline/zt_lanes';
    var LIVE_REFETCH_MS = 20000;
    var BELL_REPORT = 'zt_ledger';
    var MODES = [
        {value: 'band', label: '异动泳道', title: '按大类画题材的拉升、打压色带（看拉伸）'},
        {value: 'zt', label: '涨停泳道', title: '按大类画每只触板股：谁先拉、谁先封、谁炸了、哪一拨涨停最集中'},
    ];

    var methods = {
        _ztInit() {
            this.laneMode = this._ztLoadMode();
            this._zt = null;
            this._ztAt = 0;
            const nav = this.root && this.root.querySelector('.itl-nav');
            if (nav && window.SelectionControls) {
                const box = document.createElement('span');
                box.className = 'itl-lanemode';
                nav.insertBefore(box, nav.firstChild);
                box.addEventListener('click', (event) => {
                    const btn = event.target.closest('[data-itl-lane-mode]');
                    if (btn) this._ztSetMode(btn.getAttribute('data-itl-lane-mode'));
                });
                this._ztBox = box;
                this._ztPaint();
            }
            if (this.chart) this.chart.setLaneMode(this.laneMode);
            if (window.QP && window.QP.stream) {
                this._ztOffBell = window.QP.stream.subscribe({onReport: (payload) => this._ztBell(payload)});
            }
        },

        _ztDestroy() {
            if (this._ztOffBell) this._ztOffBell();
            this._ztOffBell = null;
        },

        /** 涨停台账门铃：本 Tab 在前台、看着当天实时、停在涨停泳道、页面没藏到后台时立刻重取（不等 20 秒）。 */
        _ztBell(payload) {
            if (!payload || payload.report !== BELL_REPORT || this.laneMode !== 'zt' || !this._tabActive) return;
            if (window.document.hidden || !this.data || this.data.drill || this.drilling) return;
            if (payload.trade_date !== this.data.trade_date || !(typeof this._isLive === 'function' && this._isLive(this.data))) return;
            this._ztSync(true);
        },

        /** 点了触板点或拨名字（主图交来 {minute, codes, title}）：选中那一分钟，右栏下方列这批股。 */
        _ztPick(hit) {
            if (!hit || !hit.minute || !hit.codes || !hit.codes.length) return;
            const query = {minute: hit.minute, direction: 1, members: hit.codes, include: hit.codes, title: hit.title};
            this._pick(hit.minute, null, 'zt', null, {zt: query});
        },

        _ztLoadMode() {
            try {
                return window.localStorage.getItem(MODE_KEY) === 'zt' ? 'zt' : 'band';
            } catch (e) {
                return 'band';   // 读不到本机存储时用默认
            }
        },

        _ztPaint() {
            if (!this._ztBox) return;
            this._ztBox.innerHTML = window.SelectionControls.buildGroup({
                kind: 'single', bare: true, dataAttribute: 'data-itl-lane-mode',
                items: MODES.map((m) => Object.assign({selected: m.value === this.laneMode}, m)),
            });
        },

        _ztSetMode(mode) {
            const next = mode === 'zt' ? 'zt' : 'band';
            if (next === this.laneMode) return;
            this.laneMode = next;
            try { window.localStorage.setItem(MODE_KEY, next); } catch (e) { /* 存不了只影响下次打开 */ }
            this._ztPaint();
            if (this.chart) this.chart.setLaneMode(next);
            this._ztSync();
        },

        /** 主图重画之后调：涨停泳道模式下按需取台账（同一天已经取过、当天不到 20 秒的不重取；force：门铃到了，立刻取）。 */
        async _ztSync(force) {
            const date = this.data && this.data.trade_date;
            if (this.laneMode !== 'zt' || !this.chart || !date || this.data.drill) return;
            const live = typeof this._isLive === 'function' && this._isLive(this.data);
            const have = this._zt && this._zt.trade_date === date;
            if (have && (!live || (!force && Date.now() - this._ztAt < LIVE_REFETCH_MS))) {
                if (this.chart.zt !== this._zt) this.chart.setZt(this._zt);
                return;
            }
            if (this._ztLoading === date) return;
            this._ztLoading = date;
            try {
                const url = `${API}?${new URLSearchParams({trade_date: date}).toString()}`;
                const data = await window.QP.fetchJson(url, {etag: !!have});
                this._ztAt = Date.now();
                if (data === window.QP.NOT_MODIFIED || !data) return;
                this._zt = data;
                if (this.data && this.data.trade_date === date) this.chart.setZt(data);
            } catch (error) {
                this._ztAt = Date.now();   // 取失败：泳道留空，下次重画再试
            } finally {
                this._ztLoading = null;
            }
        },
    };

    return {apply: function (proto) { Object.assign(proto, methods); }};
})();
