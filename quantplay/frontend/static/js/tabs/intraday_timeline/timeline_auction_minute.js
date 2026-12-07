/**
 * A股盯盘左栏「竞价最后一分钟」（2026-11-27 用户定，左栏小 Tab，排在「竞价解读」后面，盖住分时区，表有多高显示多高）。
 *
 * 看 09:24～09:25 最后一分钟资金选了哪些股：每只股这一分钟撮合价涨了多少（涨）、撮合额增加多少（额）、撮合股数增加占自由流通股本多少（占流），
 * 三项各取前 30（各有入选门槛，见写侧 rule.MIN_VALUE），并集（最多 90 只，ST 不算）一次传回。
 * 观察口径（2026-11-27 用户定，标题行列设置左边，青色单选组）：涨幅 / 金额 / 占流三个模式，切到哪个只显示它的前 30、按它从大到小排
 * （表头照样能点别的列排），这样昨概念等概念列的家数统计只算这一个榜；选择记在本机，默认涨幅（看抢筹）。
 * 其余列与涨速跌速榜一样（同一份表格样式 timeline_table_style.js 的 build，传 auctionMinute）；列设置是 timeline_speed.js 的第三份
 * （which = 'auction'），第一次打开照搬涨速跌速榜的列设置。
 * 冻结的只有「9:24~9:25」三列（11-27 用户定）：入选哪些股、这三列 09:25:40 定稿后不变；现价、今收、封单、涨停时间、拉升概念、异动原因、
 * 个股卡等其余列都是实时的（看历史日是那天收盘）。
 *
 * 数据：/api/intraday_timeline/auction_minute（L3 core_data.stock_auction_last_minute，写侧是 Mini 上 Level2 进程里的线程，
 * 交易日 09:23:50～09:25:40 每批新浪快照约 2.5 秒写一版，09:25:40 定稿）。
 * 节奏（看当天）：收到「报告已生成」门铃（report=auction_last_minute）立即取；兜底轮询在 09:23:45～09:25:50 门铃收得到时 3 秒、
 * 收不到时 1 秒，之前 15 秒（等开工），之后 10 秒（休市时段拉长到 60 秒）；OmniSlim 出新版（叠加器 onOmni）也取，同一张表最快 5 秒一次；
 * 两次整表之间由实时行情叠加器（stock_filter/qp_quote_overlay.js）约 3 秒换一次现价、今收、封单、成交额等数字。历史日只取一次。
 * 取数时留着上一张表（不塌成一行「加载中」，UI-LAYOUT-003）；看不见时不取，露出来时身份变了或不新鲜再取（qp_panel_freshness.js）。
 * 点个股打开的分时图在 09:25 标箭头。
 * 竞价快照回溯（11-27 用户）：这个接口不在 qp_fetch 自动带时点的名单里，回溯开着时本表自己在地址上带 snapshot_time，
 * 回溯开关或时点一变（qp:replay-change）就重取（看不见时等露出来再取）；回溯到 09:25 之前这一分钟还没出结果，接口回空表说明；
 * 09:25 起三列是那一刻的竞价结果，其余列是回溯帧的值，拉升概念、异动原因、催化截到回溯时点；回溯时不跟实时。
 */
window.IntradayTimelineAuctionMinute = (function () {
    'use strict';

    var API_URL = '/api/intraday_timeline/auction_minute';
    var REPORT = 'auction_last_minute';
    var AS_OF = '09:25';          // 分时图箭头标在这一分钟
    var OMNI_GAP_MS = 5000;       // OmniSlim 新版触发的整表重取，同一张表最快这么久一次
    var WINDOW_FROM = 9 * 3600 + 23 * 60 + 45;   // 09:23:45
    var WINDOW_TO = 9 * 3600 + 25 * 60 + 50;     // 09:25:50
    var CONCEPT_FIELDS = ['recent_zt_reason_kpl_with_today', 'recent_zt_reason_kpl_no_today', 'pull_concept'];
    var HELP_KEY = 'itl-amin-help';
    var MODE_KEY = 'itl-auction-minute-mode';
    // 观察口径：标识 → 按钮名、名次字段、排序列
    var MODES = [{key: 'pct', label: '涨幅', rank: 'auction_rank_pct', col: 'auction_pct_chg'},
                 {key: 'amount', label: '金额', rank: 'auction_rank_amount', col: 'auction_amount'},
                 {key: 'share', label: '占流', rank: 'auction_rank_share', col: 'auction_share'}];
    function modeOf(key) { return MODES.filter(function (m) { return m.key === key; })[0] || MODES[0]; }
    function loadMode() {
        try { return modeOf(window.localStorage.getItem(MODE_KEY)).key; } catch (e) { return MODES[0].key; }
    }
    var Speed = function () { return window.IntradayTimelineSpeed; };
    var Reasons = function () { return window.IntradayTimelineReasons; };
    var Pull = function () { return window.IntradayTimelinePull; };

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
        });
    }

    /** 北京时间当日秒数（市场时钟，见 qp_refresh_policy.js）；拿不到时按本机时钟。 */
    function beijingSeconds() {
        var P = window.QPRefreshPolicy;
        if (P && P.beijing) {
            var b = P.beijing(P.now());
            if (b && typeof b.seconds === 'number') return b.seconds;
        }
        var d = new Date(Date.now() + 8 * 3600 * 1000);
        return d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
    }

    /** 竞价快照回溯开着时的时点（HH:MM:SS），没开为空串。 */
    function replayClock() {
        var r = window.qpReplay;
        return r && r.enabled && r.snapshotTime ? String(r.snapshotTime) : '';
    }

    function bellLive() {
        var S = window.QP && window.QP.stream;
        return !!(S && typeof S.reportsLive === 'function' && S.reportsLive());
    }

    class Board {
        /** host：左栏的面板元素（模板里 #itl-mpanel-auction-minute）。 */
        constructor(host) {
            this.host = host;
            this.tradeDate = null;   // 顶部交易日参数（可能是「实时」）
            this.visible = false;
            this.payload = null;
            this.seq = 0;
            this.loading = false;
            this.renderer = null;
            this.debug = {};
            this.fresh = window.QPPanelFreshness.create({periodMs: () => this._period(), marketHours: 'cn', identity: () => this._url()});
            this.paintedRows = [];
            this._lastLoadAt = 0;
            this.mode = loadMode();
            host.innerHTML = '<div class="itl-speed itl-amin"><div class="itl-speed__head"><span class="itl-speed__title">竞价最后一分钟</span>'
                + '<button type="button" class="qp-help-toggle" data-qp-help="' + HELP_KEY + '" data-qp-help-width="560"'
                + ' data-qp-help-placement="below" aria-label="查看竞价最后一分钟怎么算">?</button>'
                + '<span class="itl-speed__state"></span><span class="itl-speed__tools"></span></div>'
                + '<div class="itl-speed__table"><div class="itl-empty">加载中…</div></div></div>';
            this.box = host.querySelector('.itl-amin');
            if (window.HelpPopover && window.HelpPopover.bind) {
                var help = {};
                help[HELP_KEY] = HELP_HTML;
                window.HelpPopover.bind(host.querySelector('.itl-speed__head'), {htmlByKey: help});
            }
            this._onColumns = (event) => {
                if (!this.host.isConnected || !Speed()) return;
                Speed().onColumns('auction', event, () => this._paintTable(), this.host.querySelector('.itl-speed__table'));
            };
            window.document.addEventListener(Speed() ? Speed().COLUMNS_EVENT : 'itl:speed-columns', this._onColumns);
            // 异动原因、拉升概念的开盘前底稿晚到时补画一次（定稿后的表只是缺的格子补上，数字不变）
            this._onLate = (event) => {
                var p = this.payload;
                if (!this.visible || !p || (event.detail && event.detail.tradeDate && event.detail.tradeDate !== p.trade_date)) return;
                if (Reasons() && Reasons().popOpen(this.host)) return;
                this._paintTable();
            };
            if (Reasons()) window.document.addEventListener(Reasons().EVENT, this._onLate);
            if (Pull()) window.document.addEventListener(Pull().EVENT, this._onLate);
            window.document.addEventListener('itl:stock-levels', this._onLate);   // 个股卡档位变了（timeline_stock_alerts.js）
            this.overlay = this._registerOverlay();
            this._offBell = window.QP && window.QP.stream && typeof window.QP.stream.subscribe === 'function'
                ? window.QP.stream.subscribe({onReport: (p) => this._ring(p)}) : null;
            // 竞价快照回溯开关或时点变了：看得见就立刻按新时点取，看不见等露出来（show）再取
            this._onReplay = () => {
                if (this.visible) this._load();
                else this._replayStale = true;
            };
            window.addEventListener('qp:replay-change', this._onReplay);
            this.host.addEventListener('click', (event) => {
                var btn = event.target.closest('[data-itl-amin-mode]');
                if (btn && this.host.contains(btn)) this.setMode(btn.getAttribute('data-itl-amin-mode'));
            });
            this._paintHead();
        }

        /** 切观察口径：只显示这一项的前 30，按它从大到小排（表头排序同时换成它）。 */
        setMode(key) {
            var mode = modeOf(key);
            if (mode.key === this.mode) return;
            this.mode = mode.key;
            try { window.localStorage.setItem(MODE_KEY, mode.key); } catch (e) { /* 只影响下次打开 */ }
            if (this.renderer && this.renderer.setSort) this.renderer.setSort({col: mode.col, dir: 'desc'});
            else this._pendingSort = mode.col;
            this._paintTable();
        }

        /** 左栏停在本小 Tab：跟顶部交易日；换了日期立即取（留着上一张表变淡），没换按新鲜度。 */
        show(tradeDate) {
            this.visible = true;
            var changed = tradeDate !== this.tradeDate;
            this.tradeDate = tradeDate;
            if ((changed || !this.payload || this._replayStale || this._dayRolled()) && !this.loading) this._load();
            this._replayStale = false;
            this._syncTimer();
        }

        /** 顶部是「实时」、手上是前一个交易日的表、此刻已过 09:15（工作日）：页面开着过了夜，要换成今天的。 */
        _dayRolled() {
            var P = window.QPRefreshPolicy, p = this.payload;
            if (!p || this.tradeDate !== '实时' || !P || !P.beijing) return false;
            var b = P.beijing(P.now());
            return b.weekday >= 1 && b.weekday <= 5 && b.seconds >= 9 * 3600 + 15 * 60 && String(p.trade_date || '') < b.date;
        }

        hide() {
            this.visible = false;
            this._syncTimer();
        }

        destroy() {
            this.hide();
            this.seq += 1;
            if (this._offBell) this._offBell();
            window.document.removeEventListener(Speed() ? Speed().COLUMNS_EVENT : 'itl:speed-columns', this._onColumns);
            if (Reasons()) window.document.removeEventListener(Reasons().EVENT, this._onLate);
            if (Pull()) window.document.removeEventListener(Pull().EVENT, this._onLate);
            window.document.removeEventListener('itl:stock-levels', this._onLate);
            window.removeEventListener('qp:replay-change', this._onReplay);
            if (this.overlay) this.overlay.dispose();
            this.overlay = null;
            if (this.renderer && this.renderer.destroy) this.renderer.destroy();
            this.renderer = null;
        }

        /** 还要不要跟：看得见、服务端说是当天（live）。定稿只冻结「9:24~9:25」三列，其余列照常跟实时。 */
        _following() {
            var p = this.payload;
            return this.visible && !!p && !!p.live && !replayClock();
        }

        /** 实时行情叠加器：跟当天时在两次整表之间约 3 秒换一次数字；OmniSlim 出新版时重取整表（最快 5 秒一次）。 */
        _registerOverlay() {
            var O = window.QPQuoteOverlay;
            if (!O) return null;
            return O.register({
                codes: () => (this.paintedRows || []).map((row) => row && row.code).filter(Boolean),
                repaint: () => { if (this.payload) this._paintTable(true); },
                hoverEl: () => this.host,
                isBusy: () => !!(Reasons() && Reasons().popOpen(this.host)),
                onOmni: () => {
                    if (this._following() && !this.loading && Date.now() - this._lastLoadAt >= OMNI_GAP_MS) this._load();
                },
            });
        }

        _period() {
            var s = beijingSeconds();
            if (s < WINDOW_FROM) return 15000;
            if (s <= WINDOW_TO) return bellLive() ? 3000 : 1000;
            return 10000;
        }

        _syncTimer() {
            var on = this._following();
            if (this.overlay) this.overlay.setActive(on);
            if (on) this.fresh.arm(() => { if (!this.loading) this._load(); });
            else this.fresh.disarm();
        }

        /** 门铃：当天这份表又写了一版（scene live / final）。 */
        _ring(payload) {
            if (!payload || payload.report !== REPORT || !this._following() || this.loading) return;
            if (payload.trade_date && this.payload && payload.trade_date !== this.payload.trade_date) return;
            this._load();
        }

        _url() {
            var params = new URLSearchParams({trade_date: this.tradeDate || '实时'});
            var replay = replayClock();
            if (replay) params.set('snapshot_time', replay);   // 竞价快照回溯：后端按这个时点绑回放
            return API_URL + '?' + params.toString();
        }

        async _load() {
            if (!this.tradeDate) return;
            var seq = ++this.seq;
            var url = this._url();
            var token = this.fresh.begin();
            var started = performance.now();
            this.loading = true;
            this._lastLoadAt = Date.now();
            if (this.payload && this._lastUrl !== url) this.box.classList.add('is-stale');   // 换了日期：上一天的表留着变淡，不塌
            var payload;
            try {
                payload = await window.QP.fetchJson(url, {etag: !!this.payload && this._lastUrl === url, metrics: true, silent403: true});
            } catch (error) {
                this.fresh.done(token, false);
                if (seq === this.seq) {
                    this.loading = false;
                    this.box.classList.remove('is-stale');
                    if (!this.payload) this._paintEmpty('取竞价最后一分钟失败：' + (error && error.message || error));
                }
                return;
            }
            if (seq !== this.seq) return;
            this.loading = false;
            this.box.classList.remove('is-stale');
            var notModified = payload === window.QP.NOT_MODIFIED;
            this.fresh.done(token, true);
            this._lastUrl = url;
            if (!notModified && payload) {
                this.payload = payload;
                this.debug = {apiMs: payload._api_ms != null ? payload._api_ms : Math.round(performance.now() - started),
                              payloadKb: payload._payload_kb, url: url};
                if (!(Reasons() && Reasons().popOpen(this.host))) this._paintTable();
                // 拿到的是上一版（result_stale）：约 1 秒后补取一次
                if (payload.result_stale && this._following()) {
                    window.setTimeout(() => { if (this._following() && !this.loading) this._load(); }, 1000);
                }
            }
            this._syncTimer();
        }

        _stateText() {
            var p = this.payload;
            if (!p) return '';
            var day = String(p.trade_date || '').slice(5, 10);
            if (p.replay_time) return day + ' 竞价回溯 ' + String(p.replay_time).slice(0, 5);
            if (p.no_data) return day ? day + ' 暂无' : '暂无';
            if (p.is_final) return day + (p.live ? ' 9:24~9:25 已定稿 · 其余实时' : ' 9:24~9:25 已定稿');
            return day + ' 实时 ' + String(p.source_time_max || '--:--:--').slice(0, 8);
        }

        _paintHead() {
            var head = this.host.querySelector('.itl-speed__head');
            if (!head) return;
            head.querySelector('.itl-speed__state').textContent = this._stateText();
            var mode = this.mode;
            var modes = window.SelectionControls && window.SelectionControls.buildGroup
                ? window.SelectionControls.buildGroup({kind: 'single', label: '观察口径', dataAttribute: 'data-itl-amin-mode', tone: 'cyan',
                    items: MODES.map(function (m) { return {label: m.label, value: m.key, selected: m.key === mode}; })}) : '';
            head.querySelector('.itl-speed__tools').innerHTML = modes + (Speed() ? Speed().columnsHtml('auction') : '')
                + (window.DebugPopover ? window.DebugPopover.iconHtml({}) : '');
            if (Speed()) Speed().bindColumns(head, 'auction');
        }

        _paintEmpty(message) {
            this._paintHead();
            if (this.renderer && this.renderer.destroy) this.renderer.destroy();
            this.renderer = null;
            this.host.querySelector('.itl-speed__table').innerHTML = '<div class="itl-empty">' + esc(message) + '</div>';
        }

        /** 拉升概念、异动原因、潜在补涨跟实时（看历史日是那天最后的样子），不截时点。 */
        _at() {
            var p = this.payload || {};
            return {tradeDate: p.trade_date, minute: p.replay_time ? String(p.replay_time).slice(0, 5) : ''};
        }

        _style() {
            var T = window.IntradayTimelineTableStyle;
            var p = this.payload || {};
            if (window.IntradayTimelineCatchUp && p.trade_date) window.IntradayTimelineCatchUp.ensure(p.trade_date);
            return T && T.build ? T.build({pull_concept: '拉升概念'}, 'intraday-timeline-auction-minute', this._at(), {auctionMinute: true}) : null;
        }

        _paintTable(quotePatch) {
            var payload = this.payload;
            if (!quotePatch) this._paintHead();
            if (!payload) return;
            if (payload.no_data || !(payload.rows || []).length) {
                this._paintEmpty(payload.empty_reason || '这一天没有竞价最后一分钟的数据');
                return;
            }
            var host = this.host.querySelector('.itl-speed__table');
            var style = this._style();
            if (!style || typeof StockTableRenderer === 'undefined' || !Speed()) {
                host.innerHTML = '<div class="itl-empty">表格组件未就绪</div>';
                return;
            }
            var started = performance.now();
            var at = this._at();
            var mode = modeOf(this.mode);
            var rows = (payload.rows || []).filter(function (r) { return !/ST/i.test(String(r.name || '')) && r[mode.rank] != null; });
            this.paintedRows = rows;
            if (this.overlay && this.overlay.isActive()) {   // 渲染前合并行情层的新数字；三列冻结值不在行情层里，不会被换
                rows = this.overlay.merge(rows, null, {pct_chg_5m: null, amount_5m: null, pct_chg_1m: null, amount_1m: null});
            }
            var data = {cols: payload.cols || [], rows: rows, row_count: rows.length, trade_date: payload.trade_date};
            var R = Reasons();
            if (R && payload.trade_date) {
                R.ensure(payload.trade_date, !!payload.live);
                data = R.withColumn(data, at);
            }
            var SA = window.IntradayTimelineStockAlerts;
            if (SA && SA.withLevels) data = SA.withLevels(data);
            var P = Pull();
            if (P && payload.trade_date) {
                P.ensure(payload.trade_date);
                data = P.withColumn(data, at, 'up');
            }
            rows = data.rows;
            if (this.renderer && this.renderer.destroy) this.renderer.destroy();
            this.renderer = new StockTableRenderer(style);
            // 第一次画、或刚切了观察口径：按这个口径从大到小排（用户点过别的表头的，之后照用户的）
            if (this._pendingSort || !this.renderer.getSort()) {
                this.renderer.setSort({col: this._pendingSort || mode.col, dir: 'desc'});
                this._pendingSort = null;
            }
            host.setAttribute('data-anchored-minute', AS_OF);
            var patchOnce = !!quotePatch;   // 只有这一次（新行情）只换格子；之后点表头排序整块重画
            var paint = () => {
                var html = this.renderer.buildHtml(data, this.renderer.getSort(),
                    {emptyMessage: '没有入选的股', columnOrder: Speed().columnOrder('auction', data.cols),
                     prependCols: Speed().rowNumberCols()});
                if (typeof StockTableRenderer.commitHtml === 'function') StockTableRenderer.commitHtml(host, html, {patch: patchOnce});
                else host.innerHTML = html;
                patchOnce = false;
                Speed().applyColumns(host, 'auction');
                if (R) R.bind(host);
                if (window.TableUtils && TableUtils.markPrevConceptCells) {
                    TableUtils.markPrevConceptCells(host, rows, CONCEPT_FIELDS, (window.IntradayTimelineDirections || {}).conceptTitle);
                }
                if (host.querySelector('[data-bid-catalyst-code]') && window.BiddingV2Panel
                        && typeof BiddingV2Panel.bindCatalystEvents === 'function') {
                    BiddingV2Panel.bindCatalystEvents(host, rows, payload.trade_date, null,
                        {source: 'recent', replayPoint: payload.replay_time || null});
                }
            };
            paint();
            this.renderer.bindSortEvents(host, paint);
            if (window.DebugPopover && window.DebugPopover.attach) {
                window.DebugPopover.attach(this.box, {
                    api_ms: this.debug.apiMs, payload_kb: this.debug.payloadKb, render_ms: performance.now() - started,
                    chart_meta: payload._meta, url: this.debug.url, refresh_source: this._following() ? '门铃 + 轮询 + 行情叠加' : '一次',
                });
            }
        }
    }

    // 表头「?」：三个子列怎么算、基准取哪一笔、什么时候定稿（口径以 cn_stock/L2_compute/auction_last_minute/_CodeMap.md 为准，那边改了这里跟着改）
    var HELP_HTML = '<div class="qp-help-title">竞价最后一分钟怎么看</div>'
        + '<div class="qp-help-intro">看 09:24～09:25 这一分钟资金往哪些股上挤（抢筹）。「观察口径」选涨幅、金额或占流，只列那一项的前 30（ST 不算），概念列的家数也只算这一个榜。</div>'
        + '<div class="qp-help-list">'
        + '<div class="qp-help-item"><span class="qp-help-key">涨</span><span class="qp-help-desc">这一分钟撮合价涨了多少，按昨收算的百分点。只排涨 ≥2% 且这一分钟额 ≥500 万的，免得冷门股一笔小单拉出来的涨幅占满前 30。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">额</span><span class="qp-help-desc">这一分钟撮合额增加了多少（撮合价 × 撮合量；09:25 起是竞价成交额）。只排 ≥1000 万的，过 3000 万橙底。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">占流</span><span class="qp-help-desc">这一分钟撮合股数增加了多少，除以自由流通股本。只排 ≥0.5% 的，过 1% 蓝底。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">从哪一笔算起</span><span class="qp-help-desc">每只股从 09:24:00 前的最后一笔算起；深市行情 9 秒一笔，比沪市多算约 6 秒。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">哪些列不再变</span><span class="qp-help-desc">「9:24~9:25」三列和入选哪些股：竞价中约 2.5 秒更新一次，09:25:40 定稿后不再变。现价、今收、封单、涨停时间等其余列都是实时行情。</span></div>'
        + '</div>';

    return {Board: Board};
})();
