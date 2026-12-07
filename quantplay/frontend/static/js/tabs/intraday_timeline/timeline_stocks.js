/**
 * 盘中时间轴 · 右栏个股列表（tab_intraday_timeline.js 调用）。
 * 点事件卡片、图上的点或标签、右栏的方向卡片（timeline_directions.js）、题材段，右栏列出这一分钟这些题材的达标股：
 * 取 /api/intraday_timeline/stocks（那一分钟的 5 分钟涨速明细，时点数据），按当日涨幅取前 50，点名个股保证在列；
 * 表格与上方涨速榜面板同一份样式（timeline_table_style.js：整体情绪涨速榜的列配置 + StockTableRenderer，区间列表头换成
 * 「5m涨 / 5m跌」，今开、今收、开收差、区间涨幅小幅波动只用字色），昨概念跳转与催化详情也用涨速榜同一套绑定；列多时在栏内横向滚动。
 * 一次只列一张表（10-14 用户定）：一分钟里有几个方向在动时不再按方向拆成几张表，想单看哪个方向就点右栏中间那排方向卡片。
 * 迟到的响应（又点了别的、或切了日期）按请求序号丢弃。
 * 一分钟一包（10-14 用户定）：第一次打开某分钟时照旧按这次的条件取（时间同以前），同时在后台取这一分钟两个方向的全部达标股和
 * 各题材的达标名单（/minute_stocks）；包到了之后，这一分钟再点别的卡片直接在本地按题材、大类、点名个股筛，不再发请求。
 * 卡片带的个股不在这一分钟的达标股里时（如模型点名的代表股没达标）退回单独取。
 * 跟随最新时后台取包随机晚 5～25 秒（2026-11-04，见 _bundleLater），手动选分钟、看历史仍当场取。
 * 异动原因（2026-10-26 用户定）：原来的「近期催化」列换成 AI 异动原因（timeline_reasons.js，拉升方向才有，截到这一分钟）；
 * 原因到了就重画，原因小框开着时跳过。
 * 只取数（2026-11-05，A股盯盘右栏去掉个股快照表）：opts.headless 时不画表，拿到结果交给 opts.onPayload(payload, query)，收起时交 null；
 * 盯盘页用它算出方向一行的异动股，在涨速跌速表里淡底标出。不传 opts 时行为不变（股指盯盘等照常画表）。
 * prefetch / peek（同日 8.2）：方向卡片的前排个股只要这一分钟的包，和淡底标出共用同一份缓存，不另取。
 */
window.IntradayTimelineStocks = (function () {
    'use strict';

    var STORAGE_KEY = 'intraday-timeline-stocks';
    var BUNDLE_MAX = 20;   // 最多留最近 20 分钟的包
    var BUNDLE_LATER_MIN_MS = 5000;      // 跟随最新时后台取包至少晚这么久
    var BUNDLE_LATER_SPREAD_MS = 20000;  // 再随机错开这么久
    var PLACEHOLDER = '<div class="itl-empty">点左侧事件、图上的点或标签、上面的方向卡片或题材段，这里列出那一分钟的达标个股。</div>';

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
        });
    }

    function bundleKey(tradeDate, query) {
        return [tradeDate, query.minute, query.dataset || 'live'].join('|');
    }

    /** 标题按方向做成浅红 / 浅绿底的小卡片（10-12 晚用户定：一眼分清是拉升还是杀跌的个股）；没有方向时不上色。 */
    function titleTone(q) {
        return q.direction > 0 ? ' itl-stocks__title--up' : q.direction < 0 ? ' itl-stocks__title--down' : '';
    }

    /** 标题后面的时点：日期 + 时分（10-12 用户：数据刷新不及时时分不清是不是当天的），日期取接口回来的那一天。 */
    function whenText(tradeDate, q) {
        var day = String(tradeDate || '').slice(5, 10);
        return (day ? day + ' ' : '') + String(q.minute || '').slice(0, 5) + (q.note ? ' · ' + q.note : '');
    }

    function headHtml(tradeDate, q, rest) {
        return '<div class="itl-stocks__head"><span class="itl-stocks__title' + titleTone(q) + '">' + esc(q.title) + '</span>'
            + '<span class="itl-stocks__when">' + esc(whenText(tradeDate, q)) + '</span>' + rest + '</div>';
    }

    function buildUrl(tradeDate, q) {
        var params = new URLSearchParams({trade_date: tradeDate, minute: q.minute, direction: String(q.direction)});
        if (q.members && q.members.length) params.set('members', q.members.join(','));   // 按主炒拆开的卡片：只列这批股
        else if (q.concepts && q.concepts.length) params.set('concepts', q.concepts.join(','));
        if (q.sector) params.set('sector', q.sector);
        if (q.include && q.include.length) params.set('include', q.include.join(','));
        if (q.dataset) params.set('dataset', q.dataset);   // 实盘演练读调试表
        return '/api/intraday_timeline/stocks?' + params.toString();
    }

    function body(code) { return String(code || '').split('.').pop(); }

    /**
     * 用一分钟的包就地算出和 /stocks 一样的结果（筛选、排序、取前 limit、点名个股补在后面）；包里凑不齐时返回 null，由调用方单独取。
     */
    function localPayload(bundle, q) {
        var dir = bundle && bundle.dirs && bundle.dirs[String(q.direction)];
        if (!dir || !(bundle.cols || []).length) return null;
        var have = new Set(dir.bodies || []);
        var named = new Set((q.include || []).map(body).filter(Boolean));
        var bodies = new Set();
        if (q.members && q.members.length) {
            q.members.forEach(function (c) { if (c) bodies.add(body(c)); });
        } else {
            var concepts = (q.concepts || []).map(String);
            (dir.hits || []).forEach(function (h) {
                if ((!concepts.length || concepts.indexOf(String(h.concept_code)) >= 0) && (!q.sector || h.sector === q.sector)) {
                    h.bodies.forEach(function (b) { bodies.add(b); });
                }
            });
        }
        var wanted = new Set(bodies);
        named.forEach(function (b) { wanted.add(b); });
        var missing = false;
        wanted.forEach(function (b) { if (!have.has(b)) missing = true; });
        if (missing) return null;
        var sign = q.direction > 0 ? 1 : -1;
        var rows = dir.rows.filter(function (r) { return wanted.has(body(r.code)); })
            .map(function (r) { return Object.assign({}, r); })
            .sort(function (a, b) { return -sign * (Number(a.pct_chg) || 0) + sign * (Number(b.pct_chg) || 0); });
        var limit = bundle.limit || 50;
        var keep = rows.slice(0, limit);
        var kept = new Set(keep.map(function (r) { return r.code; }));
        rows.slice(limit).forEach(function (r) { if (named.has(body(r.code)) && !kept.has(r.code)) keep.push(r); });
        return {trade_date: bundle.trade_date, minute_point: bundle.minute_point, direction: q.direction,
                hit_count: bodies.size, speed_count: rows.length, row_count: keep.length, limit: limit,
                named: Array.from(named).sort(), cols: bundle.cols, rows: keep,
                _meta: Object.assign({}, bundle._meta || {}, {local_filter: true})};
    }

    function styleFor(direction, at) {
        var word = direction > 0 ? '涨' : '跌';
        return window.IntradayTimelineTableStyle.build({interval_pct_chg: word}, STORAGE_KEY, at);
    }

    class StockList {
        constructor(host, opts) {
            this.host = host;
            this.opts = opts || {};
            this.seq = 0;
            this.renderer = null;
            this.query = null;
            this.payload = null;
            this.bundles = new Map();   // 交易日|分钟|数据集 → {promise, data}
            this._later = null;         // 跟随最新时排着的后台取包 {key, timer}
            this.host.innerHTML = PLACEHOLDER;
            // 列显隐跟涨速榜那一份设置（近10日10偏排名等；11-05 成分股改成自己一份，这里维持跟涨速榜），那边改了这里立刻跟着显隐
            var speed = window.IntradayTimelineSpeed;
            if (speed && speed.COLUMNS_EVENT) {
                window.document.addEventListener(speed.COLUMNS_EVENT, (event) => {
                    var which = event && event.detail && event.detail.which;
                    if (this.host.isConnected && (!which || which === 'speed')) speed.applyColumns(this.host, 'speed');
                });
            }
            var R = window.IntradayTimelineReasons;
            if (R) {
                window.document.addEventListener(R.EVENT, (event) => {
                    var day = this.payload && (this.payload.trade_date || this.tradeDate);
                    if (!this.host.isConnected || !this.query || !this.payload || this.query.direction <= 0) return;
                    if ((event.detail && event.detail.tradeDate !== day) || R.popOpen(this.host)) return;
                    this._paint(this._apiMs, this._url);
                });
            }
        }

        _destroyRenderer() {
            if (this.renderer && this.renderer.destroy) this.renderer.destroy();
            this.renderer = null;
        }

        close() {
            this.seq += 1;
            this.query = null;
            this.payload = null;
            this.host.removeAttribute('data-anchored-minute');
            this._destroyRenderer();
            this.host.innerHTML = PLACEHOLDER;
            if (this.opts.onPayload) this.opts.onPayload(null, null);
        }

        /** 这一分钟的包：已取到直接给；在取就等它；都没有就开始取（不等）并返回 null。 */
        _bundle(tradeDate, query, start) {
            var key = bundleKey(tradeDate, query);
            var hit = this.bundles.get(key);
            if (hit) return hit;
            if (!start || !query.minute) return null;
            var params = new URLSearchParams({trade_date: tradeDate, minute: query.minute});
            if (query.dataset) params.set('dataset', query.dataset);
            var entry = {data: null, promise: null};
            entry.promise = window.QP.fetchJson('/api/intraday_timeline/minute_stocks?' + params.toString())
                .then((data) => { entry.data = data; return data; })
                .catch(() => { this.bundles.delete(key); return null; });   // 取包失败不影响单独取，下次再试
            this.bundles.set(key, entry);
            while (this.bundles.size > BUNDLE_MAX) this.bundles.delete(this.bundles.keys().next().value);
            return null;
        }

        /**
         * 跟随最新时这一分钟的包随机晚 5～25 秒再取（2026-11-04 Mavis #163、#164）：跟随最新的页面是被门铃同时带到新一分钟的，
         * 一起来取时这一分钟还没算过（一次 1.4～4.8 秒），Gunicorn 4 个 worker 全卡在算它或等它，后面的请求排队，
         * 花生壳连接数冲到上限、新连接被断开。错开后只有一个页面算，其他页面到时直接用算好的。
         * 这期间点卡片照旧单独取；到点时已经换了分钟或收起了就不取。
         */
        _bundleLater(tradeDate, query) {
            var key = bundleKey(tradeDate, query);
            if (!query.minute || this.bundles.has(key) || (this._later && this._later.key === key)) return;
            if (this._later) window.clearTimeout(this._later.timer);
            var delay = BUNDLE_LATER_MIN_MS + Math.random() * BUNDLE_LATER_SPREAD_MS;
            this._later = {key: key, timer: window.setTimeout(() => {
                this._later = null;
                if (this.query && bundleKey(this.tradeDate, this.query) === key) this._bundle(tradeDate, query, true);
            }, delay)};
        }

        /** 已经到了的包（不取）；没有返回 null。 */
        peek(tradeDate, query) {
            var hit = this.bundles.get(bundleKey(tradeDate, query));
            return hit && hit.data ? hit.data : null;
        }

        /**
         * 方向卡片的前排个股（2026-11-05）：取这一分钟的包、不画表，和淡底标出共用同一份（同一个 bundles）。到了直接返回；
         * 在途或刚开始取返回 null，到了调一次 onReady（同一个包只登记一次，宿主每轮重画都会来问）；
         * later（跟随最新）时同 _bundleLater 的理由随机晚 5～25 秒再取，到点时已换了分钟就不取。
         */
        prefetch(tradeDate, query, later, onReady) {
            var key = bundleKey(tradeDate, query);
            var hit = this.bundles.get(key);
            if (hit && hit.data) return hit.data;
            var wait = (entry) => {
                if (!entry || !entry.promise || this._preWait === key) return;
                this._preWait = key;
                entry.promise.then((data) => {
                    if (this._preWait === key) this._preWait = null;
                    if (data && onReady) onReady(data);
                });
            };
            if (hit) { wait(hit); return null; }
            if (!later) { this._bundle(tradeDate, query, true); wait(this.bundles.get(key)); return null; }
            if (this._pre && this._pre.key === key) return null;
            if (this._pre) window.clearTimeout(this._pre.timer);
            var delay = BUNDLE_LATER_MIN_MS + Math.random() * BUNDLE_LATER_SPREAD_MS;
            this._pre = {key: key, timer: window.setTimeout(() => {
                this._pre = null;
                this._bundle(tradeDate, query, true);
                wait(this.bundles.get(key));
            }, delay)};
            return null;
        }

        /** opts.followLive：页面正跟随最新（不是用户手动选的分钟），后台取包要错开，见 _bundleLater。 */
        async open(tradeDate, query, opts) {
            this.seq += 1;
            var seq = this.seq;
            this.query = query;
            // 点列表里的个股名字打开详情时，分时图上用箭头标出这一分钟
            this.host.setAttribute('data-anchored-minute', String(query.minute || '').slice(0, 5));
            this.tradeDate = tradeDate;
            var started = performance.now();
            var entry = this._bundle(tradeDate, query, false);
            if (entry && !entry.data) await entry.promise;   // 包在路上（多半快到了），等它，不再另发请求
            if (seq !== this.seq) return;
            var local = entry && entry.data ? localPayload(entry.data, query) : null;
            if (local) {
                this.payload = local;
                this._apiMs = performance.now() - started;
                this._url = '/api/intraday_timeline/minute_stocks（本地筛选）';
                if (this._emit()) return;
                this._paint(this._apiMs, this._url);
                return;
            }
            this.host.innerHTML = headHtml(tradeDate, query, '<span class="itl-stocks__meta">加载中…</span>'
                + '<button type="button" class="itl-stocks__close" data-itl-stocks-close aria-label="收起个股列表">×</button>');
            // 这一分钟第一次打开：照旧单独取，同时后台取整包
            if (opts && opts.followLive) this._bundleLater(tradeDate, query);
            else this._bundle(tradeDate, query, true);
            var url = buildUrl(tradeDate, query);
            var data;
            try {
                data = await window.QP.fetchJson(url, {metrics: true});
            } catch (error) {
                if (seq !== this.seq) return;
                this.host.querySelector('.itl-stocks__meta').textContent = '取个股列表失败：' + (error && error.message || error);
                return;
            }
            if (seq !== this.seq) return;
            this.payload = data;
            this._apiMs = performance.now() - started;
            this._url = url;
            if (this._emit()) return;
            this._paint(this._apiMs, url);
        }

        /** 把这次的结果交给 onPayload；只取数（headless）时返回 true，调用方不再画表。 */
        _emit() {
            if (this.opts.onPayload) this.opts.onPayload(this.payload, this.query);
            return !!this.opts.headless;
        }

        _paint(apiMs, url) {
            var data = this.payload;
            var q = this.query;
            var style = styleFor(q.direction, {tradeDate: data.trade_date || this.tradeDate, minute: q.minute});   // 潜在补涨标记截到这一分钟
            var meta = '这一分钟' + (q.direction > 0 ? '涨' : '跌') + '速达标 ' + data.hit_count + ' 只'
                + (data.speed_count < data.hit_count ? '（其中 ' + data.speed_count + ' 只在 5 分钟涨速榜里）' : '')
                + (data.speed_count > data.limit ? '，按当日涨幅展示前 ' + data.limit + ' 只' : '')
                + ((data.named || []).length ? '，点名个股都已包含' : '');
            var head = headHtml(data.trade_date || this.tradeDate, q, '<span class="itl-stocks__meta">' + esc(meta) + '</span>'
                + '<span class="itl-stocks__tools">'
                + (window.DebugPopover ? window.DebugPopover.iconHtml({}) : '')
                + '<button type="button" class="itl-stocks__close" data-itl-stocks-close aria-label="收起个股列表">×</button></span>');
            if (!style || typeof StockTableRenderer === 'undefined') {
                this.host.innerHTML = head + '<div class="itl-empty">表格组件未就绪</div>';
                return;
            }
            this._destroyRenderer();
            var started = performance.now();
            this.host.innerHTML = head + '<div class="itl-stocks__table"></div>';
            this._mountTable(this.host.querySelector('.itl-stocks__table'), style, data, data.rows || [], q);
            if (window.DebugPopover && window.DebugPopover.attach) {
                window.DebugPopover.attach(this.host, {
                    api_ms: data._api_ms != null ? data._api_ms : (apiMs || this._apiMs), payload_kb: data._payload_kb,
                    render_ms: performance.now() - started, chart_meta: data._meta, url: url || this._url,
                });
            }
        }

        /** 画表并绑排序，单元格交互与涨速榜面板同一套。 */
        _mountTable(tableHost, style, data, rows, q) {
            // 统一概念不在盘中盯盘的三张表里显示（2026-10-25 用户定，方案 5.1）；拉升方向补上异动原因、截到这一分钟（10-26）
            var R = window.IntradayTimelineReasons;
            var day = data.trade_date || this.tradeDate;
            if (R && q.direction > 0 && day) {
                R.ensure(day, false);
                data = R.withColumn(Object.assign({}, data, {rows: rows}), {tradeDate: day, minute: q.minute});
                rows = data.rows;
            }
            var renderer = this.renderer = new StockTableRenderer(style);
            var paintTable = () => {
                tableHost.innerHTML = renderer.buildHtml({cols: data.cols, rows: rows, row_count: rows.length},
                    renderer.getSort(), {emptyMessage: '这一分钟没有达标股（题材可能已经熄火）'});
                if (window.IntradayTimelineSpeed && window.IntradayTimelineSpeed.applyColumns) {
                    window.IntradayTimelineSpeed.applyColumns(tableHost, 'speed');
                }
                if (R) R.bind(tableHost);
            };
            var bindRows = () => {
                // 今/昨概念可点（点了右栏上方列它的成分股，Tab 壳处理）、催化详情（回放按这一分钟截断）
                if (window.TableUtils && TableUtils.markPrevConceptCells) TableUtils.markPrevConceptCells(tableHost, rows, null, (window.IntradayTimelineDirections || {}).conceptTitle);
                if (tableHost.querySelector('[data-bid-catalyst-code]') && window.BiddingV2Panel
                        && typeof BiddingV2Panel.bindCatalystEvents === 'function') {
                    BiddingV2Panel.bindCatalystEvents(tableHost, rows, data.trade_date, null,
                                                      {source: 'recent', replayPoint: q.minute});
                }
            };
            paintTable();
            bindRows();
            renderer.bindSortEvents(tableHost, () => { paintTable(); bindRows(); });
        }
    }

    return {StockList: StockList, buildUrl: buildUrl, whenText: whenText, localPayload: localPayload};
})();
