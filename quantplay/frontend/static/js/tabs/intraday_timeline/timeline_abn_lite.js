/**
 * A股盯盘中栏下方常驻的「今日拉升」精简表（2026-11-03 用户定）：盘中一直看得见，主要看哪些题材已经攒了很多拉升股。
 *   - 数据与整体情绪页的今日拉升同一个接口（/api/filter_table?filter_key=intraday_abn，带今概念）；表样式是
 *     FilterTableStyles.itl_abn_lite：列为昨概念、拉升概念（11-07 用户定，timeline_pull.js 补值，没有拉升概念的股退回昨概念）、今概念（默认收起）、安全、名字、今收、封单、封流比（今 / 昨，11-16 起同涨速榜）、5分钟（涨 / 额 / 占流，11-12 起复合列；11-16 起涨一位小数、额一律亿两位）、价格、自流值、昨连、股性（5m涨 = 最近闭合分钟的 5 分钟滚动涨跌，
 *     5m额 是同一窗口的成交额、后面跟它占自流值的比例（11-06），都与涨速榜同源，|涨跌| < 1% 的股为空），
 *     不放序号；11-07 用户定放「列设置 ▾」（公共 FilterTableColumns，显隐与列序存本机 itl-abn-lite_*）；归类排序只有概念数、概念十日龙，按昨概念分组，默认概念数，选择记在本机。
 *   - 刷新同右栏筛选表（timeline_right_tabs.js）：本大 Tab 在前台时每 10 秒带 ETag 重验（没变回 304 不重画），另订行情推送，
 *     行情一变就重验（同一地址最快 5 秒一次）。省流量（2026-11-30 主人定）：跟当天实时时北京时间 10:00 起同一地址最快 10 秒一次
 *     （10 点前是买前排的窗口，仍 5 秒）；10 秒定时轮询本身按上次取数 + 周期对齐，到点直接取、不再被这道间隔挡掉；
 *     行情层报有股进出表时排到间隔满的那一刻取一次，同一刻定时轮询已经取过就不再取。回放、演练、点选历史分钟、历史日仍 5 秒；
 *     切回本大 Tab、浏览器回前台按 S3 规则 2（公共判断 utils/qp_panel_freshness.js），
 *     浏览器在后台时跳过。日期跟顶部交易日；竞价快照回溯开关或时点一变立即重取（请求经 QP.fetchJson 自动带回溯时点）；
 *     回溯开着时宿主不给分钟（11-27 用户定：竞价优先），关掉回溯回到点选过的分钟。
 *     轻量演练（2026-11-04）与点选历史分钟（11-06）：宿主 setAsOf 给出那一分钟，地址带 replay_minute，成员、排序、数值都是那一分钟的；
 *     同一分钟的表不会变，不轮询；新一分钟的表到之前留着上一分钟的，不闪「加载中」。
 *   - 点表里的昨概念、今概念由宿主（tab_intraday_timeline.js）处理：左栏「成分股」列这个概念的成分股，不弹窗。
 *   - 右上角齿轮（2026-11-04 用户）：点开调整个中栏的宽度（上面的关注概念跟着变），存本机 itl-mid-width；默认值与 CSS 的 .itl__mid 一致。
 *     同一个面板里调本表高度（2026-11-04 用户）：默认 2400px（大约一次看完 120～150 只）；− / + 一次 50px，也可以直接填，存本机 itl-abn-height。
 *     中栏因此按内容高、不再固定一屏，比一屏高时随页面往下拉（吸顶自然失效），「还原」回到 2400。
 *   - 上屏回执（2026-11-26 盯盘表格实时性）：看当天实时时每张新表画上屏经 timeline_receipt.js 记整表与新进表（公共表名 pull）。
 *   - 实时行情叠加器（同一专项，stock_filter/qp_quote_overlay.js）：看当天实时时两次整表之间约 3 秒换一次现价、涨幅、涨停、封单、
 *     「5分钟」等数字，按当前归类排序重排、只换变了的格子，鼠标停在表上时暂缓；拿到上一版整表约 1 秒后补取一次。
 *   - 成员口径（2026-11-30，规则在后端 filter_intraday_abn.py）：竞价 09:15～09:30 是竞价涨幅 ≥4% 的全部股；开盘 09:30～09:35
 *     严口径不够时用「在拉、还没拉够 5 个点」的股补到约竞价结束时的长度，09:33 起逐分钟收、09:35 起只剩严口径；页面不用管，跟着接口画。
 *   - 题材条（同日，timeline_abn_strip.js）：归类排序那一行下面、表格上面固定一行，每次画表后（含行情叠加后的重画）用同一份行更新；
 *     没有数据时这一行留空，表格不上下跳。点一格同点表里的概念格。
 * 宿主负责：setVisible 跟随大 Tab 的启停（startAutoRefresh / stopAutoRefresh），refresh 在换交易日后调用，destroy 在 Tab 销毁时调用。
 */
window.IntradayTimelineAbnLite = (function () {
    'use strict';

    var FILTER_KEY = 'intraday_abn';   // 取数用的筛选表
    var STYLE_KEY = 'itl_abn_lite';    // 渲染用的表样式（FilterTableStyles 里登记）
    var REFRESH_MS = 10000;
    var MIN_GAP_MS = 5000;   // 同一个地址两次请求的最小间隔（行情推送很密时不跟着每次都取）
    // 跟当天实时、北京时间 10:00（含）起的最小间隔（2026-11-30 主人定省流量：10 点前是买前排的窗口保持 5 秒）
    var MIN_GAP_LATE_MS = 10000;
    var LATE_FROM_S = 10 * 3600;
    var VIEW_ID = 'itl-abn-lite';
    var MID_WIDTH_KEY = 'itl-mid-width';
    var MID_WIDTH = {def: 530, min: 430, max: 800, step: 20};
    var ABN_HEIGHT_KEY = 'itl-abn-height';
    var ABN_HEIGHT = {def: 2400, min: 200, max: 6000, step: 50};
    var GEAR_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"' +
        ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.38a2 2 0 0 0-.73-2.73l-.15-.09a2 2 0 0 1-1-1.74v-.51a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"></path>' +
        '<circle cx="12" cy="12" r="3"></circle></svg>';

    function loadMidWidth() {
        try {
            var v = Number(window.localStorage.getItem(MID_WIDTH_KEY));
            if (v >= MID_WIDTH.min && v <= MID_WIDTH.max) return v;
        } catch (e) { /* 读不到本机存储就用默认宽度 */ }
        return MID_WIDTH.def;
    }

    function loadAbnHeight() {
        try {
            var v = Number(window.localStorage.getItem(ABN_HEIGHT_KEY));
            if (v >= ABN_HEIGHT.min && v <= ABN_HEIGHT.max) return v;
        } catch (e) { /* 读不到本机存储就用默认高度 */ }
        return ABN_HEIGHT.def;
    }

    function now() { return window.performance && window.performance.now ? window.performance.now() : Date.now(); }

    // 竞价快照回溯的时点不在 URL 里（QP.fetchJson 发请求时才拼上），去重、在途与 ETag 复用都按「URL + 回放签名」认同一份数据
    function requestKey(url) {
        var sig = window.QP && typeof window.QP.replaySignature === 'function' ? window.QP.replaySignature() : 'off';
        return url + '|' + sig;
    }

    function conceptTitle(name) { return '点击在左栏列出「' + name + '」的成分股'; }

    /** 表格此刻归类用的那一列（表样式 itl_abn_lite 的归类配置，默认昨概念）：题材条按它数只数。 */
    function liteConceptField() {
        var style = window.FilterTableStyles && window.FilterTableStyles[STYLE_KEY];
        return (style && style.conceptSort && style.conceptSort.conceptField) || 'recent_zt_reason_kpl_no_today';
    }

    class AbnLite {
        /** host = 中栏下方的 .itl-abn；opts = {getTradeDate()} */
        constructor(host, opts) {
            this.host = host;
            this.opts = opts || {};
            this.visible = false;
            this.asOf = null;       // 轻量演练所在的分钟（HH:MM:SS）；空 = 跟顶部交易日
            this.last = null;       // {key, data}：最近一次成功的响应，同地址同回放时点再取时做 ETag 重验
            this.seq = 0;
            this.inflight = '';
            this.startedAt = null;  // {key, t}：最近一次发请求的地址 + 回放签名与时刻
            this._off = null;
            var el = window.document.createElement('div');
            el.id = VIEW_ID;
            el.className = 'itl-abn__view';
            host.appendChild(el);
            this.view = window.FilterTableView ? window.FilterTableView.create({rootId: VIEW_ID, prefix: VIEW_ID}) : null;
            this.overlay = null;
            this.overlay = this._registerOverlay();   // 实时行情叠加器（2026-11-26 盯盘表格实时性步骤 8）
            this.midWidth = loadMidWidth();
            this.abnHeight = loadAbnHeight();
            this._buildGear();
            this._applyMidWidth();
            this._applyAbnHeight();
            if (this.view) this.view.showMessage('加载中…');
            // 题材条：视图的工具栏、表格区由上面这次 showMessage 建好，插在两者之间（UI-LAYOUT-003：固定占一行，表格不因它跳动）
            var Strip = window.IntradayTimelineAbnStrip;
            this.strip = Strip && this.view ? new Strip.Strip({field: liteConceptField}) : null;
            if (this.strip) this.strip.mount(el);
            this.fresh = window.QPPanelFreshness.create({
                periodMs: REFRESH_MS, marketHours: 'cn', identity: () => requestKey(this._url()),
            });
            // 先按回溯状态开关实时行情叠加器再取数：打开回溯后的第一张表不叠此刻的行情（同右栏筛选表）
            this._onReplay = () => { this._syncOverlay(); this.refresh(); };
            window.addEventListener('qp:replay-change', this._onReplay);
            // 拉升概念的底稿或变化表、开盘主攻的灯变了：用手上的表重画这一列，不重取
            this._onPull = () => { if (this.last && this.last.data && this.view) this._paint(this.last.data, {refreshSource: 'poll'}); };
            if (window.IntradayTimelinePull) window.document.addEventListener(window.IntradayTimelinePull.EVENT, this._onPull);
        }

        /** 宿主大 Tab 显示 / 隐藏时调用。显示时不到门槛不取、超过立即取（arm 里判断）。 */
        setVisible(on) {
            this.visible = !!on;
            this._syncTimer();
            this._syncOverlay();
            if (this.visible && this.asOf) this.refresh();   // 看不见期间演练可能换了分钟（同一分钟不会重取）
        }

        /** 轻量演练的分钟（宿主调）：变了立即取那一分钟的表；空 = 回到跟顶部交易日。 */
        setAsOf(asOf) {
            var next = asOf ? String(asOf).slice(0, 8) : null;
            if (next === this.asOf) return;
            this.asOf = next;
            this._syncTimer();
            this._syncOverlay();
            this.refresh();
        }

        /**
         * 看得见时取数：同一地址在最小间隔（_gapMs：5 秒，跟当天实时 10 点起 10 秒）内不重复取；换了交易日或回放时点立即取。
         * opts.due：这次是排在「上次取数 + 间隔」那一刻的（定时轮询、有股进出表排的那一次），不再按间隔挡——
         * 否则到点时差几毫秒不满 10 秒会被挡掉，要等下一轮、变成 20 秒才取一次。
         */
        refresh(opts) {
            if (!this.visible || window.document.hidden || !this.view) return Promise.resolve();
            var url = this._url();
            var started = this.startedAt;
            if (this.asOf && this.last && this.last.key === requestKey(url)) return Promise.resolve();   // 同一分钟的表不会变
            var due = !!(opts && opts.due);
            if (!due && started && started.key === requestKey(url) && Date.now() - started.t < this._gapMs()) return Promise.resolve();
            return this._load(url);
        }

        /** 同一地址两次请求的最小间隔：跟当天实时且北京时间（市场时钟，不看浏览器所在时区）10:00 起 10 秒，其余 5 秒。 */
        _gapMs() {
            var policy = window.QPRefreshPolicy;
            if (!this._live() || !policy || typeof policy.beijing !== 'function') return MIN_GAP_MS;
            return policy.beijing().seconds >= LATE_FROM_S ? MIN_GAP_LATE_MS : MIN_GAP_MS;
        }

        destroy() {
            this.visible = false;
            this._syncTimer();
            if (this.overlay) this.overlay.dispose();
            this.overlay = null;
            if (this.gapTimer) window.clearTimeout(this.gapTimer);
            this.gapTimer = null;
            this.seq += 1;
            window.removeEventListener('qp:replay-change', this._onReplay);
            if (window.IntradayTimelinePull) window.document.removeEventListener(window.IntradayTimelinePull.EVENT, this._onPull);
            window.document.removeEventListener('mousedown', this._onDocDown, true);
            window.document.removeEventListener('keydown', this._onKey);
            if (this.gear) this.gear.remove();
            if (this.pop) this.pop.remove();
            if (this.strip) this.strip.destroy();
            this.strip = null;
            if (this.view) this.view.destroy();
            this.view = null;
            this.last = null;
        }

        /** 右上角齿轮 + 中栏宽度面板（面板在表格视图之外，重画表格不影响它的开合）。 */
        _buildGear() {
            var doc = window.document;
            var gear = doc.createElement('button');
            gear.type = 'button';
            gear.className = 'qp-dropdown-toggle qp-dropdown-toggle--icon itl-abn__gear';
            gear.title = '设置中栏宽度与表格高度';
            gear.setAttribute('aria-label', '设置中栏宽度与表格高度');
            gear.setAttribute('aria-expanded', 'false');
            gear.innerHTML = GEAR_SVG;
            var pop = doc.createElement('div');
            pop.className = 'itl-abn__pop';
            pop.hidden = true;
            pop.setAttribute('role', 'group');
            pop.setAttribute('aria-label', '中栏宽度与表格高度');
            pop.innerHTML = '<span class="itl-size__label">中栏宽度</span>' +
                '<button type="button" class="itl-size__btn" data-itl-mid-step="-1" aria-label="中栏变窄">−</button>' +
                '<span class="itl-size__val" data-itl-mid-val></span>' +
                '<button type="button" class="itl-size__btn" data-itl-mid-step="1" aria-label="中栏加宽">+</button>' +
                '<button type="button" class="itl-size__btn itl-size__reset" data-itl-mid-step="0">还原</button>' +
                '<span class="itl-size__label">表格高度</span>' +
                '<button type="button" class="itl-size__btn" data-itl-abn-step="-1" aria-label="表格调矮 50px">−</button>' +
                '<input type="number" class="itl-abn__hin" data-itl-abn-val min="' + ABN_HEIGHT.min + '" max="' + ABN_HEIGHT.max +
                '" step="' + ABN_HEIGHT.step + '" aria-label="表格高度（像素），回车生效" title="填像素高度，回车或点别处生效">' +
                '<button type="button" class="itl-size__btn" data-itl-abn-step="1" aria-label="表格调高 50px">+</button>' +
                '<button type="button" class="itl-size__btn itl-size__reset" data-itl-abn-step="0" title="恢复默认 2400">还原</button>';
            this.host.appendChild(gear);
            this.host.appendChild(pop);
            this.gear = gear;
            this.pop = pop;
            gear.addEventListener('click', () => this._togglePop(pop.hidden));
            pop.addEventListener('click', (event) => {
                var btn = event.target && event.target.closest && event.target.closest('[data-itl-mid-step]');
                if (btn && !btn.disabled) this._changeMidWidth(Number(btn.getAttribute('data-itl-mid-step')));
                var hb = event.target && event.target.closest && event.target.closest('[data-itl-abn-step]');
                if (hb && !hb.disabled) this._stepAbnHeight(Number(hb.getAttribute('data-itl-abn-step')));
            });
            var hin = pop.querySelector('[data-itl-abn-val]');
            hin.addEventListener('change', () => this._typeAbnHeight(hin.value));
            hin.addEventListener('keydown', (event) => { if (event.key === 'Enter') hin.blur(); });
            this._onDocDown = (event) => {
                if (!pop.hidden && !pop.contains(event.target) && !gear.contains(event.target)) this._togglePop(false);
            };
            this._onKey = (event) => { if (event.key === 'Escape' && !pop.hidden) this._togglePop(false); };
            doc.addEventListener('mousedown', this._onDocDown, true);
            doc.addEventListener('keydown', this._onKey);
        }

        _togglePop(open) {
            this.pop.hidden = !open;
            this.gear.setAttribute('aria-expanded', open ? 'true' : 'false');
            this.gear.classList.toggle('is-open', !!open);
            if (open) this._placeGear();
        }

        /** 齿轮对齐到「归类排序方式」那一行的右端，面板贴在齿轮下方。 */
        _placeGear() {
            var toolbar = this.host.querySelector('.filter-table-view__toolbar');
            if (toolbar && toolbar.offsetHeight) {
                var top = toolbar.offsetTop + Math.max(0, (toolbar.offsetHeight - this.gear.offsetHeight) / 2);
                this.gear.style.top = Math.round(top) + 'px';
            }
            this.pop.style.top = (this.gear.offsetTop + this.gear.offsetHeight + 4) + 'px';
        }

        _changeMidWidth(step) {
            var v = step === 0 ? MID_WIDTH.def : this.midWidth + step * MID_WIDTH.step;
            this.midWidth = Math.max(MID_WIDTH.min, Math.min(MID_WIDTH.max, v));
            try { window.localStorage.setItem(MID_WIDTH_KEY, String(this.midWidth)); } catch (e) { /* 存不了只影响下次打开 */ }
            this._applyMidWidth();
            window.dispatchEvent(new window.Event('resize'));   // 右栏跟着变宽变窄，让图表与吸顶重新量尺寸
        }

        _applyMidWidth() {
            var mid = this.host.closest ? this.host.closest('.itl__mid') : null;
            if (mid) { mid.style.flexBasis = this.midWidth + 'px'; mid.style.width = this.midWidth + 'px'; }
            var val = this.pop.querySelector('[data-itl-mid-val]');
            if (val) val.textContent = String(this.midWidth);
            this.pop.querySelectorAll('[data-itl-mid-step]').forEach((btn) => {
                var step = Number(btn.getAttribute('data-itl-mid-step'));
                btn.disabled = step > 0 ? this.midWidth >= MID_WIDTH.max
                    : step < 0 ? this.midWidth <= MID_WIDTH.min : this.midWidth === MID_WIDTH.def;
            });
        }

        /** − / + 一次 50px，0 = 还原默认。 */
        _stepAbnHeight(step) {
            this._setAbnHeight(step === 0 ? ABN_HEIGHT.def : this.abnHeight + step * ABN_HEIGHT.step);
        }

        _typeAbnHeight(text) {
            var v = Math.round(Number(text));
            if (String(text).trim() === '' || !isFinite(v) || v <= 0) { this._applyAbnHeight(); return; }   // 清空或乱填：保持原值
            this._setAbnHeight(v);
        }

        _setAbnHeight(v) {
            this.abnHeight = Math.max(ABN_HEIGHT.min, Math.min(ABN_HEIGHT.max, v));
            try {
                if (this.abnHeight !== ABN_HEIGHT.def) window.localStorage.setItem(ABN_HEIGHT_KEY, String(this.abnHeight));
                else window.localStorage.removeItem(ABN_HEIGHT_KEY);
            } catch (e) { /* 存不了只影响下次打开 */ }
            this._applyAbnHeight();
            window.dispatchEvent(new window.Event('resize'));   // 中栏高度变了，吸顶与右栏重新量尺寸
        }

        _applyAbnHeight() {
            var h = this.abnHeight;
            var mid = this.host.closest ? this.host.closest('.itl__mid') : null;
            if (mid) mid.classList.add('is-abn-fixed');
            this.host.style.height = h + 'px';
            var hin = this.pop.querySelector('[data-itl-abn-val]');
            if (hin && window.document.activeElement !== hin) hin.value = String(h);
            this.pop.querySelectorAll('[data-itl-abn-step]').forEach((btn) => {
                var step = Number(btn.getAttribute('data-itl-abn-step'));
                btn.disabled = step > 0 ? h >= ABN_HEIGHT.max : step < 0 ? h <= ABN_HEIGHT.min : h === ABN_HEIGHT.def;
            });
        }

        _syncTimer() {
            this.fresh.disarm();
            if (this._off) this._off();
            this._off = null;
            if (!this.visible || this.asOf) return;   // 演练里每分钟的表由宿主换分钟时取，不用轮询
            // 定时到点（why === 'timer'）排在「上次取数 + 10 秒」，不再按最小间隔挡；露出来、回前台照旧按间隔判断
            this.fresh.arm((why) => { this.refresh({due: why === 'timer'}); });
            var stream = window.QP && window.QP.stream;
            if (stream && typeof stream.subscribe === 'function') {
                this._off = stream.subscribe({scope: 'IntradayTimeline', onTick: () => this.refresh()});
            }
        }

        _tradeDate() {
            return (this.opts.getTradeDate && this.opts.getTradeDate()) || '';
        }

        _url() {
            return '/api/filter_table?filter_key=' + FILTER_KEY + '&trade_date=' + encodeURIComponent(this._tradeDate())
                + (this.asOf ? '&replay_minute=' + encodeURIComponent(this.asOf) : '')
                // 叠加器管数字时带 quote_overlay=1：服务端版本号不看行情列，只差行情列时回 304（步骤 14，和子4 约定）
                + (window.QPQuoteOverlay && this._live() ? '&quote_overlay=1' : '');
        }

        _load(url) {
            if (!window.QP || !window.QP.fetchJson) return Promise.resolve();
            var key = requestKey(url);
            if (this.inflight === key) return Promise.resolve();
            var last = this.last;
            var reuse = !!(last && last.key === key && last.data);
            if (!reuse) {
                // 换了日期或回放时点：上一张表留着、变淡（showLoading），新表到了整体替换，不先清空（UI-LAYOUT-003 取数不塌）；
                // 演练一分钟一分钟走时原样留着（标题行写着是哪一分钟），不变淡
                if (last && last.data && !this.asOf) this.view.showLoading();
                this.last = null;
            }
            var seq = ++this.seq;
            this.inflight = key;
            this.startedAt = {key: key, t: Date.now()};
            var token = this.fresh.begin();
            var started = now();
            return window.QP.fetchJson(url, {etag: reuse}).then((data) => {
                if (seq !== this.seq || !this.view) return;
                this.inflight = '';
                this.fresh.done(token, true);
                var apiMs = Math.round(now() - started);
                if (data === window.QP.NOT_MODIFIED) {
                    this.view.updatePresentation({presentation: {apiMs: apiMs, requestUrl: url, refreshSource: 'poll'}});
                    return;
                }
                data = data || {cols: [], rows: []};
                this.last = {key: key, data: data};
                this._paint(data, {
                    apiMs: apiMs, requestUrl: url, renderStart: now(),
                    payloadKb: data.payload_kb || data._payload_kb,
                    changedFalse: data.changed === false,
                    refreshSource: reuse ? 'poll' : 'init',
                });
                // 上屏回执（2026-11-26 盯盘表格实时性步骤 4）：看当天实时时新数据画上屏记一条，演练、点选历史分钟、历史日不记
                var R = window.IntradayTimelineReceipt;
                if (R && this._live()) R.full('intraday_abn_lite', 'mid:intraday_abn_lite', data.updated_at, data.trade_date, data.rows);
                else if (R) R.reset('mid:intraday_abn_lite');
                this._syncOverlay();
                // 拿到的是上一版（result_stale）：约 1 秒后补取一次
                if (data.result_stale && this._live()) {
                    window.setTimeout(() => { if (this.visible) { this.startedAt = null; this.refresh(); } }, 1000);
                }
            }).catch((error) => {
                if (seq !== this.seq || !this.view) return;
                this.inflight = '';
                this.fresh.done(token, false);
                if (error && error.guestLimited) return;
                if (this.last) return;
                this.view.showMessage('加载失败：' + ((error && error.message) || '未知错误'), 'error');
                if (this.strip) this.strip.clear();
            });
        }

        /** 跟当天实时：顶部是「实时」、不在演练或点选的分钟、不在竞价回放。 */
        _live() {
            var replay = window.QP && typeof window.QP.replaySignature === 'function' ? window.QP.replaySignature() : 'off';
            return this._tradeDate() === '实时' && !this.asOf && replay === 'off';
        }

        _registerOverlay() {
            var O = window.QPQuoteOverlay;
            if (!O) return null;
            return O.register({
                table: 'pull',
                codes: () => ((this.last && this.last.data && this.last.data.rows) || []).map((row) => row && row.code).filter(Boolean),
                repaint: () => { if (this.last && this.last.data && this.view) this._paint(this.last.data, null, true); },
                hoverEl: () => this.host,
                onOmni: () => { if (this.visible) this.refresh(); },
                // 行情层报的今日拉升成员版本和手上那张表不一样（有股进出表）就取整表，同一地址最快按 _gapMs 的间隔一次
                members: {key: FILTER_KEY, current: () => (this.last && this.last.data && this.last.data.members_version) || null},
                onMembers: () => this._refreshAfterGap(),
            });
        }

        /**
         * 有股进出表：间隔满了立即取，没满排到「上次取数 + 间隔」那一刻（只排一个）。到点时如果这期间已经取过一次
         * （10 点后间隔与 10 秒定时轮询同长，常是同一刻），新成员已在那一次里，不再取。
         */
        _refreshAfterGap() {
            if (!this.visible) return;
            var since = this.startedAt;
            var wait = since ? this._gapMs() - (Date.now() - since.t) : 0;
            if (wait <= 0) { this.refresh(); return; }
            if (this.gapTimer) return;
            this.gapTimer = window.setTimeout(() => {
                this.gapTimer = null;
                if (this.visible && this.startedAt === since) this.refresh({due: true});
            }, wait);
        }

        _syncOverlay() {
            if (this.overlay) this.overlay.setActive(this.visible && this._live());
        }

        _paint(data, presentation, quotePatch) {
            if (data.no_data) {
                this.view.showMessage('该交易日暂无数据');
                if (this.strip) this.strip.clear();
                return;
            }
            var Pull = window.IntradayTimelinePull;
            var tradeDate = data.trade_date || this._tradeDate();
            if (Pull) Pull.ensure(tradeDate);
            if (this.overlay && this.overlay.isActive()) {
                var RT = window.IntradayTimelineReceipt;
                data = Object.assign({}, data, {rows: this.overlay.merge(data.rows || [], RT ? RT.toMs(data.updated_at, data.trade_date) : null, null)});
            }
            this.view.render({
                filterKey: STYLE_KEY,
                quotePatch: !!quotePatch,
                sectorName: '今日拉升',
                data: Pull ? Pull.withLiteColumn(data, {tradeDate: tradeDate, minute: this.asOf || ''}) : data,
                emptyMessage: data.empty_message || '暂无数据',
                hideRankProfileControl: true,   // 精简表不展示排名列，口径下拉用不上
                presentation: Object.assign({
                    refreshKey: 'itl-abn-lite',
                    tradeDate: data.trade_date || this._tradeDate(),
                    headerLayout: 'inline',
                }, presentation || {}),
                // 昨概念、今概念格标上可点（手形 + 悬停说明），点击由宿主处理
                onTableRendered: (info) => {
                    this._placeGear();
                    if (this.strip) { this.strip.mount(info.root); this.strip.update(info.rows, info.tableWrap); }
                    if (window.TableUtils && window.TableUtils.markPrevConceptCells) {
                        window.TableUtils.markPrevConceptCells(info.tableWrap, info.rows,
                            ['recent_zt_reason_kpl_no_today', 'recent_zt_reason_kpl_with_today', 'pull_concept'], conceptTitle);
                    }
                },
            });
        }
    }

    return {AbnLite: AbnLite, FILTER_KEY: FILTER_KEY, STYLE_KEY: STYLE_KEY, GEAR_SVG: GEAR_SVG};   // 齿轮图标中栏概念区也用（13.19）
})();
