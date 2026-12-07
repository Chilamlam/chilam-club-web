/**
 * 盘中时间轴右栏的小 Tab（2026-10-13）。打头「涨速跌速榜」（标识 watch；2026-11-04 由「盘中盯盘」拆成涨速榜、跌速榜两个，
 * 11-05 用户定又合成一个，方向在表头切换，模板里不再有 watch_down 按钮，本机记着 watch_down 的按找不到回到 watch）：
 * 左边此刻在动的方向、右边涨速或跌速表，由宿主管（本文件只认它是「首位组」，不取数）。后面七个把整体情绪「个股细节」里的
 * 今日涨停、今日拉升、昨日涨停、今日跌停、炸板、大面、长腿搬过来，表格逻辑与整体情绪一样：同一个 /api/filter_table、
 * 同一份 FilterTableStyles，归类排序方式、列展示、排名口径与整体情绪共用本机设置（改一边另一边也变）。
 *   - 小 Tab 可锁定后拖动排序：公共组件 QPSubtabOrder，顺序存 itl-right-tab-order，锁旁有「恢复默认」；
 *   - 右键小 Tab 换色：复用整体情绪的颜色菜单（SectorBar.showColorMenu），颜色与整体情绪存在同一份 sentiment-sector-colors 里、
 *     按 Tab 名对应（今日拉升在那边叫「今日拉升-新」），没改过的用整体情绪的默认色；筛选表外框跟着当前 Tab 的颜色；
 *   - 选中的 Tab 存 itl-right-tab。筛选表只在看得见时取数：切到时立即取，之后每 10 秒带 ETag 重验（没变回 304，不重画），
 *     另外和整体情绪页的筛选表一样订阅行情推送（QP.stream），行情一变就重验（同一张表最快 5 秒一次，10-15 用户定：盘中解析全部接实时），
 *     浏览器切到后台或离开本大 Tab 时停。切回本大 Tab、浏览器回前台按 S3 规则 2（2026-10-31）：当前小 Tab 距上次成功取数不到 10 秒
 *     直接显示上次的表、按「上次 + 10 秒」接着刷新，超过、上次失败或换了交易日 / 回放时点立即取（公共判断 utils/qp_panel_freshness.js）。
 *     日期跟顶部交易日走。每张表各有自己的宿主，切回来先显示上次的表。
 *   - 竞价快照回溯（2026-10-18）：请求经 QP.fetchJson 自动带快照时点，去重与 ETag 复用按「URL + 回放签名」区分；
 *     回放开关或时点一变（qp:replay-change）立即重取。回溯开着时宿主不给分钟（setAsOf(null)，2026-11-27 用户定：点开竞价优先按竞价来），
 *     关掉回溯后宿主再把点选过的分钟给回来。
 *   - 轻量演练（2026-11-04）与点选历史分钟（11-06）：宿主 setAsOf 给出那一分钟，筛选表与前排龙种的地址带 replay_minute，后端按那一分钟的快照现拼（成员、排序、数值都是当时的）；
 *     同一分钟的表不会变，不轮询、不订行情推送；新一分钟的表到之前留着上一分钟的（标题行写着是哪一分钟），不闪「加载中」。
 *     我的关注同样跟分钟（getReplayMinute）；潜在补涨不跟（它的股性、龙虎榜标签按目标日读，未做时点核对）。
 * 「前排龙种」「我的关注」（2026-10-22）是整体情绪页同名两块的副本（DragonsV2Panel.create / WatchlistPanel.create 另起一份，
 *   整体情绪页自己那份照常保留）：工具栏、列设置、关注名单与整体情绪页共用本机设置；看得见时每 10 秒刷新、随行情推送重验，
 *   由本文件带着刷新，面板自己不订阅推送。
 * 第二个「潜在补涨」（2026-10-13）不是筛选表：面板交给 timeline_catchup.js，看得见时每 10 秒带 ETag 重取（没变是 304）；
 *   看当前交易日时它自己另外跟随行情推送重取，只是行情变了只换行情那几格。
 * 最后的「竞价题材成分股」（2026-11-07）也不是筛选表：面板交给 timeline_auction_members.js，内容是左栏竞价解读里点的方向，节奏与筛选表相同（10 秒 + 行情推送）。
 * 「竞价异动股」（2026-11-09 用户要）：竞价页下方「竞价强势股」表的副本（BiddingV2Panel.createStrongPanel，/api/bid_strong_v2），
 *   列展示与排序存本机独立一份（itl-bid-strong）；看得见时每 10 秒带 ETag 重验，不订行情推送；跟竞价快照回溯，不跟轻量演练的分钟（接口没有分钟参数）。
 * 宿主（tab_intraday_timeline.js）负责：setVisible 跟随大 Tab 的启停；onChange 里按当前是涨速榜还是跌速榜换方向、开关涨速榜轮询。
 * 别的页面要复用这排筛选表时：opts 换掉首位组（homeIds / homePanel / homeColor）和本机存储键（activeKey / orderKey），
 * 首位 Tab 在模板里带 data-qp-pinned 时固定第一位、不参与拖动；DOM 仍用 data-itl-* 这组属性。
 * 同一页放第二份时（2026-11-04 用户定：A股盯盘左栏也放前排龙种、今日涨停、昨日涨停，和右栏互不影响）：另给
 * tabAttr / panelAttr / barSelector（DOM 属性）、ftIdPrefix / dragonsIdPrefix（DOM id），以及自己的 orderKey（2026-11-20 左栏也带拖动锁，存 itl-left-tab-order）；
 * 不要拖动锁时传 sortable: false。
 * 首位组里由宿主自己管内容的小 Tab（左栏的重点关注拉升个股、成分股）本文件不取数，也不按面板名显隐。
 * 两份看同一张表时请求地址相同，而 ETag 按地址记在 QP 层：只有手上的表正是这个 ETag 的内容才做条件请求（_load），
 * 否则另一份先取到新版本后，这一份会一直收到 304、停在旧数据上。
 * 定位个股 locate(code, order)（2026-11-08）：当前小 Tab 在 order 里就先找它，再按 order 切过去找，找到滚到视野里并闪三下
 * （行加 qp-locate-flash，动画由宿主页面定义）；主线周期右栏上方的宿主个股表点一行时用。select 返回这一轮取数的 Promise。
 * 页面专属的前置列（2026-11-08，主线周期右栏的「定」列）：opts.prependCols 是数组，或 (小 Tab 标识) → 数组，
 * 排在筛选表、前排龙种、我的关注的序号右边；别的页面不传，表格不变。
 * 宿主自带的面板（2026-11-20，主线周期右栏的「龙头历史」）：opts.extraPanels = {小 Tab 标识: {sector, panel}}，
 * panel 要有 render(ctx) → Promise 与 destroy()，面板元素是模板里 data-itl-rpanel=标识 的那块。本文件把它当前排龙种、我的关注
 * 那样的副本带着：切到时调 render，看得见时按 10 秒与行情推送的节奏再调（取不取数、重不重画由面板自己定）；别的页面不传，行为不变。
 * 上屏回执（2026-11-26 盯盘表格实时性）：宿主给 opts.receiptPane（'right' / 'left'）时，今日涨停、今日拉升、昨日涨停、前排龙种看当天实时、
 * 新数据画上屏后经 timeline_receipt.js 记整表与新进表（两栏各比各的）；回放、演练、点选历史分钟、历史日不记。别的页面不给，不记。
 * 实时行情叠加器（2026-11-26 同一专项步骤 8，stock_filter/qp_quote_overlay.js）：同样只在给了 receiptPane 的宿主里，这四张表看当天实时时
 * 在两次整表之间约 3 秒换一次现价、涨幅、涨停、封单、今连、「5分钟」等数字（渲染前合并，旧整表晚到不会盖回去）、按当前排序重排、
 * 只换变了的格子；鼠标停在表上或原因小框开着时暂缓；拿到上一版整表（result_stale）约 1 秒后补取一次。
 * 拆开后排序换了存储键（itl-right-tab-order-v2）：第一次打开时把旧顺序搬过来，跌速榜插在涨速榜后面，不掉到最后（存过的「成分股」
 * 已不在右栏，排序组件按现有按钮认，自动忽略）；颜色按 Tab 名存，两个都没改过色时沿用原「盘中盯盘」改过的颜色。
 */
window.IntradayTimelineRightTabs = (function () {
    'use strict';

    var ACTIVE_KEY = 'itl-right-tab';
    var ORDER_KEY = 'itl-right-tab-order-v2';
    var ORDER_KEY_OLD = 'itl-right-tab-order';
    var COLOR_KEY = 'sentiment-sector-colors';
    var WATCH = 'watch';             // 涨速榜（沿用原「盘中盯盘」的标识，本机记着的选择照常认）
    var WATCH_DOWN = 'watch_down';   // 跌速榜
    var MEMBERS = 'members';         // 成分股（2026-11-05 起在左栏，右栏不再有；留着标识给左栏取 Tab 名与颜色）
    var HOME = [WATCH, WATCH_DOWN];
    var OLD_HOME_SECTOR = '盘中盯盘';
    var CATCH_UP = 'catch_up';
    var DRAGONS = 'dragons';
    var MY_WATCHLIST = 'my_watchlist';
    var AUCTION_MEMBERS = 'auction_members';
    var BID_STRONG = 'bid_strong';
    var REFRESH_MS = 10000;
    var MIN_GAP_MS = 5000;   // 同一张表同一个 URL 两次请求的最小间隔（演练时宿主每秒重画，不能跟着每秒取数）
    var DEFAULT_COLOR = '#4f46e5';
    // 记上屏回执的表（盯盘表格实时性白名单；前排龙种是副本，由它画完的回调记）
    var RECEIPT_TABLES = ['today_zt', 'intraday_abn', 'prev_zt_perform', DRAGONS];
    // 接实时行情叠加器的表（同一份白名单，2026-11-26 盯盘表格实时性步骤 8）→ 公共回执的表名（叠加器记「数字更新」用）
    var OVERLAY_TABLES = {today_zt: 'zt_today', intraday_abn: 'pull', prev_zt_perform: 'zt_yday'};
    OVERLAY_TABLES[DRAGONS] = 'leader';
    var RESULT_STALE_RETRY_MS = 1000;   // 拿到上一版整表后多久补取一次
    var QUOTE_OVERLAY_PARAM_TABLES = ['intraday_abn', 'today_zt'];   // 整表只差行情列时可回 304 的两张（服务端步骤 14）
    // id = 小 Tab 标识（筛选表的 id 也是 filter_key）；sector = 整体情绪里的 Tab 名，颜色存储与默认色都按它对应
    var TABS = [
        {id: WATCH, sector: '涨速榜'},
        {id: WATCH_DOWN, sector: '跌速榜'},
        {id: MEMBERS, sector: '成分股'},
        {id: CATCH_UP, sector: '潜在补涨'},
        {id: DRAGONS, sector: '前排龙种'},
        {id: MY_WATCHLIST, sector: '我的关注'},
        {id: 'today_zt', sector: '今日涨停'},
        {id: 'intraday_abn', sector: '今日拉升-新', title: '今日拉升'},
        {id: 'prev_zt_perform', sector: '昨日涨停'},
        {id: 'today_dt', sector: '今日跌停'},
        {id: 'zhaban', sector: '炸板'},
        {id: 'big_drop', sector: '大面'},
        {id: 'long_leg', sector: '长腿'},
        {id: AUCTION_MEMBERS, sector: '竞价题材成分股'},
        {id: BID_STRONG, sector: '竞价强势股', title: '竞价异动股'},
    ];
    var BY_ID = {};
    TABS.forEach(function (t) { BY_ID[t.id] = t; });

    function now() { return window.performance && window.performance.now ? window.performance.now() : Date.now(); }

    // 竞价快照回溯的时点不在 URL 里（QP.fetchJson 发请求时才拼上），去重、在途与 ETag 复用都按「URL + 回放签名」认同一份数据
    function requestKey(url) {
        var sig = window.QP && typeof window.QP.replaySignature === 'function' ? window.QP.replaySignature() : 'off';
        return url + '|' + sig;
    }

    /** QP 层记着的这个地址当前的 ETag（没有记录时为空）。 */
    function knownEtag(url) {
        var meta = window.QP && typeof window.QP.fetchMeta === 'function' ? window.QP.fetchMeta(url) : null;
        return (meta && meta.etag) || null;
    }

    function readJson(key) {
        try { return JSON.parse(window.localStorage.getItem(key) || 'null'); } catch (e) { return null; }
    }

    /** 某个 Tab 的颜色：用户在整体情绪或这里改过的 > 整体情绪的默认色 > 蓝紫。首位组没改过色时沿用原「盘中盯盘」的颜色。 */
    function tabColor(sector, saved, home) {
        var defaults = window.SENTIMENT_DEFAULT_SECTOR_COLORS || {};
        return (saved && saved[sector]) || (home && saved && saved[OLD_HOME_SECTOR]) || defaults[sector] || '';
    }

    /** 拆开之前存的顺序搬到新键：跌速榜紧跟在涨速榜后面（新键已有就不动）。 */
    function migrateOrder(newKey, oldKey) {
        try {
            if (window.localStorage.getItem(newKey) !== null) return;
            var old = JSON.parse(window.localStorage.getItem(oldKey) || 'null');
            if (!Array.isArray(old)) return;
            var order = old.filter(function (id) { return id !== WATCH_DOWN && id !== MEMBERS; });
            var at = order.indexOf(WATCH);
            if (at < 0) order = HOME.concat(order);
            else order.splice(at + 1, 0, WATCH_DOWN);
            window.localStorage.setItem(newKey, JSON.stringify(order));
        } catch (e) { /* 拿不到存储：按模板顺序 */ }
    }

    /**
     * 只在竖直方向把行滚到视野中间：逐层找能上下滚的祖先，行不在它的可见范围里才滚，最后看页面本身。
     * 不用 scrollIntoView：表比视野宽时它会连带横向滚动，把页面左边的目录推出去（2026-11-08 实测）。
     */
    function scrollRowIntoView(row) {
        var win = row.ownerDocument.defaultView;
        for (var el = row.parentElement; el && el !== row.ownerDocument.body; el = el.parentElement) {
            if (!/(auto|scroll)/.test(win.getComputedStyle(el).overflowY) || el.scrollHeight <= el.clientHeight) continue;
            var r = row.getBoundingClientRect(), box = el.getBoundingClientRect();
            if (r.top < box.top || r.bottom > box.bottom) {
                el.scrollTo({top: el.scrollTop + (r.top - box.top) - (box.height - r.height) / 2, behavior: 'smooth'});
            }
        }
        var rr = row.getBoundingClientRect();
        if (rr.top < 0 || rr.bottom > win.innerHeight) win.scrollBy({top: rr.top - (win.innerHeight - rr.height) / 2, behavior: 'smooth'});
    }

    /** 定位到的行：竖直滚到所在滚动区的中间，整行边框闪三下（样式类 qp-locate-flash，宿主页面定义动画，不改格子底色）。 */
    function flashRow(row) {
        scrollRowIntoView(row);
        row.classList.remove('qp-locate-flash');
        void row.offsetWidth;   // 同一行连点两次也要重新闪
        row.classList.add('qp-locate-flash');
        setTimeout(function () { row.classList.remove('qp-locate-flash'); }, 2600);
    }

    function styleOf(id) {
        return (window.FilterTableStyles && window.FilterTableStyles[id]) || {};
    }

    // 排名口径（强势分板 / 全市场）与整体情绪同一个存储键
    function rankKey(id) {
        return (styleOf(id).storageKey || ('ft-' + id)) + '_rank_profile';
    }

    function readRank(id) {
        var stored = null;
        try { stored = window.localStorage.getItem(rankKey(id)); } catch (e) { stored = null; }
        return stored === 'market' ? 'market' : 'strong_board';
    }

    class RightTabs {
        /** host = 右栏（.itl__right）；opts = {getTradeDate(), onChange(id)}，
         *  复用时另给 {homeIds, homeSector, homePanel, homeColor, activeKey, orderKey, label}（见文件头） */
        constructor(host, opts) {
            this.host = host;
            this.opts = opts || {};
            this.homeIds = this.opts.homeIds || (this.opts.homeId ? [this.opts.homeId] : HOME);   // 复用方只有一个首位时给 homeId
            this.homeId = this.homeIds[0];
            this.homePanel = this.opts.homePanel || 'watch';
            this.activeKey = this.opts.activeKey || ACTIVE_KEY;
            this.tabAttr = this.opts.tabAttr || 'data-itl-rtab';
            this.panelAttr = this.opts.panelAttr || 'data-itl-rpanel';
            this.ftIdPrefix = this.opts.ftIdPrefix || 'itl-ft-';
            this.byId = Object.assign({}, BY_ID);
            this.extras = this.opts.extraPanels || {};
            Object.keys(this.extras).forEach((id) => {
                if (!this.byId[id]) this.byId[id] = {id: id, sector: this.extras[id].sector || ''};
            });
            this.homeIds.forEach((id) => {
                if (!this.byId[id]) this.byId[id] = {id: id, sector: this.opts.homeSector || ''};
            });
            this.bar = host.querySelector(this.opts.barSelector || '[data-itl-rtabs]');
            this.ftPanel = this._panelEl('ft');
            var catchUpHost = this._panelEl('catchup');
            this.catchUp = catchUpHost && window.IntradayTimelineCatchUp
                ? new window.IntradayTimelineCatchUp.Panel(catchUpHost) : null;
            var auctionHost = this._panelEl(AUCTION_MEMBERS);
            this.auctionMembers = auctionHost && window.IntradayTimelineAuctionMembers
                ? new window.IntradayTimelineAuctionMembers.Panel(auctionHost, {getAsOf: () => this.asOf}) : null;
            this.bidStrong = this._createBidStrong();
            this.copies = this._createCopies(host);   // 前排龙种、我的关注（模板里没有对应面板的页面不建）
            this.active = this._readActive();
            this.visible = false;
            this.asOf = null;     // 轻量演练所在的分钟（HH:MM:SS）；空 = 跟顶部交易日
            this.copyDone = {};   // 前排龙种、我的关注副本最近一次画完的数据身份（演练里同一分钟不重画）
            this.overlays = {};   // 小 Tab 标识 → 实时行情叠加器的登记（只有给了 receiptPane 的宿主、白名单里的表才有）
            this.copyData = {};   // 前排龙种副本最近一次画上屏的数据（叠加器取代码、算数据时刻用）
            this.views = {};
            this.last = {};       // id → {url, key, data}：最近一次成功的响应，同 URL 同回放时点再取时做 ETag 重验
            this.seq = {};
            this.inflight = {};   // id → 在途请求的 URL + 回放签名
            this.startedAt = {};  // id → {url, t}：最近一次发请求的 URL + 回放签名与时刻
            // 当前小 Tab 的上次成功取数 + 对齐定时器（S3 规则 2）；身份 = 小 Tab + 地址（交易日）+ 回放签名
            this.fresh = window.QPPanelFreshness.create({periodMs: REFRESH_MS, marketHours: 'cn', identity: () => this._freshKey()});
            if (!this.bar) return;
            this._onClick = (event) => {
                var btn = event.target.closest('[' + this.tabAttr + ']');
                if (btn && this.bar.contains(btn)) this.select(btn.getAttribute(this.tabAttr));
            };
            this._onContext = (event) => {
                var btn = event.target.closest('[' + this.tabAttr + ']');
                if (!btn || !window.SectorBar || typeof window.SectorBar.showColorMenu !== 'function') return;
                event.preventDefault();
                window.SectorBar.showColorMenu(event, btn, {
                    defaultColor: tabColor(btn.getAttribute('data-sector'), null, false) || DEFAULT_COLOR,
                    onApplied: () => this.applyColors(),
                });
            };
            // 竞价快照回溯开关或时点变了：立即按新时点重取（宿主整包没变时不会替它刷新）。
            // 先按回溯状态开关实时行情叠加器，再取数：否则打开回溯后第一张表画的时候叠加器还开着，会把现价、涨幅、封单盖成此刻的值
            this._onReplay = () => { this._syncOverlay(); this.refresh(); };
            // 今日涨停的「涨停原因」列（2026-10-26）：原因到了或变了就用上次的数据重画这张表，原因小框开着时这一轮跳过
            this._onReasons = (event) => {
                var id = 'today_zt', last = this.last[id], view = this.views[id];
                var R = window.IntradayTimelineReasons;
                if (this.active !== id || !last || !last.data || !view || !R) return;
                if (event.detail && event.detail.tradeDate !== last.data.trade_date) return;
                if (R.popOpen(window.document.getElementById(this._ftId(id)))) return;
                this._paint(id, last.data, null);
            };
            window.addEventListener('qp:replay-change', this._onReplay);
            window.document.addEventListener('itl:reasons', this._onReasons);
            this.bar.addEventListener('click', this._onClick);
            this.bar.addEventListener('contextmenu', this._onContext);
            if (window.QPSubtabOrder && this.opts.sortable !== false) {
                if (!this.opts.orderKey) migrateOrder(ORDER_KEY, ORDER_KEY_OLD);
                window.QPSubtabOrder.attach(this.bar, {key: this.opts.orderKey || ORDER_KEY, idAttr: this.tabAttr, label: this.opts.label || '右栏'});
            }
            this.applyColors();
            this._syncDom();
        }

        /** 当前是不是首位组里的 Tab（盘中解析右栏是涨速榜、跌速榜，共用一块面板；左栏是盘面题材走势、重点关注、成分股）。 */
        isHome() { return this.homeIds.indexOf(this.active) >= 0; }

        isWatch() { return this.isHome(); }

        /** 切到某个小 Tab；返回这一轮取数（或副本渲染）的 Promise，定位个股时要等表画好。 */
        select(id) {
            if (!this.byId[id] || id === this.active) return Promise.resolve();
            this.active = id;
            try { window.localStorage.setItem(this.activeKey, id); } catch (e) { /* 只影响下次打开 */ }
            this._syncDom();
            this.applyColors();
            if (this.opts.onChange) this.opts.onChange(id);
            var loading = this.refresh();      // 先取（记下在途），定时器再按它对齐，不重复取
            this._syncTimer();
            this._syncOverlay();
            return loading;
        }

        /**
         * 定位个股（2026-11-08，主线周期右栏上方的宿主个股表点一行）：只在 order 列的小 Tab 里找——当前小 Tab 在其中就先找它，
         * 没有再按 order 依次切过去找；找到就滚到视野里、整行闪几下，返回所在小 Tab；都没有返回 null，兜底由宿主决定。
         * 只按代码的数字主体比（表里写 SH.600371 还是 600371 都认），只认画出来、看得见的行。
         */
        async locate(code, order, options) {
            var body = String(code || '').split('.').pop();
            if (!/^\d{6}$/.test(body)) return null;
            order = order || [];
            var skipCurrent = order.indexOf(this.active) < 0 || !!(options && options.skipCurrent);
            var queue = (skipCurrent ? [] : [this.active]).concat(order);
            var tried = {};
            for (var i = 0; i < queue.length; i += 1) {
                var id = queue[i];
                if (tried[id] || !this.byId[id] || !this.bar || !this.bar.querySelector('[' + this.tabAttr + '="' + id + '"]')) continue;
                tried[id] = true;
                await this._show(id);
                var row = this._findRow(id, body);
                if (row) {
                    flashRow(row);
                    return id;
                }
            }
            return null;
        }

        /** 切到（或停在）这个小 Tab 并等它的表画好：当前就是它时也重取一次（我的关注刚加了股要重画），筛选表再等在途请求落地。 */
        async _show(id) {
            await (id === this.active ? this.refresh() : this.select(id));
            var deadline = Date.now() + 8000;
            while (this._panelOf(id) === 'ft' && this.inflight[id] && Date.now() < deadline) {
                await new Promise((resolve) => { setTimeout(resolve, 150); });
            }
        }

        _findRow(id, body) {
            var box = this._panelOf(id) === 'ft' ? window.document.getElementById(this._ftId(id)) : this._panelEl(this._panelOf(id));
            if (!box) return null;
            var rows = box.querySelectorAll('tr[data-code]');
            for (var i = 0; i < rows.length; i += 1) {
                var tr = rows[i];
                if (String(tr.getAttribute('data-code')).split('.').pop() === body && tr.getClientRects().length) return tr;
            }
            return null;
        }

        /** 宿主大 Tab 显示 / 隐藏时调用。显示时当前小 Tab 不到门槛不取、超过立即取（_syncTimer 里 arm 判断）。 */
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

        /** 当前是筛选表或复盘且看得见时取数（筛选表同 URL 5 秒内不重复取；日期变了立即取）。 */
        refresh() {
            if (!this.visible || this.isHome() || window.document.hidden) return Promise.resolve();
            var id = this.active;
            var copy = this.copies[this._panelOf(id)];
            if (copy) {
                // 演练里同一分钟的表不会变；我的关注另认关注名单（演练中途加减了股要重取）
                var copyKey = this._freshKey() + (id === MY_WATCHLIST && window.WatchlistStore ? '|' + window.WatchlistStore.get().join(',') : '');
                if (this.asOf && this.copyDone[id] === copyKey) return Promise.resolve();
                var copyToken = this.fresh.begin();
                return copy.render({
                    getTradeDate: () => this._tradeDate(),
                    getCurrentSector: () => '我的关注',
                }).then(() => { this.copyDone[id] = copyKey; this.fresh.done(copyToken, true); }, (e) => {
                    this.fresh.done(copyToken, false);
                    console.error('[右栏·' + this.byId[id].sector + '] 渲染失败:', e);
                });
            }
            if (id === BID_STRONG) {
                if (!this.bidStrong) return Promise.resolve();
                var bidToken = this.fresh.begin();
                return this.bidStrong.render({
                    getTradeDate: () => this._tradeDate(),
                    isActive: () => this.visible && this.active === BID_STRONG,
                }).then(() => this.fresh.done(bidToken, true), (e) => {
                    this.fresh.done(bidToken, false);
                    console.error('[右栏·竞价异动股] 渲染失败:', e);
                });
            }
            var doc = {catchup: this.catchUp, auction_members: this.auctionMembers}[this._panelOf(id)] || null;
            if (this._panelOf(id) !== 'ft') {
                if (!doc) return Promise.resolve();
                var docToken = this.fresh.begin();
                return doc.load(this._tradeDate()).then(() => this.fresh.done(docToken, true), () => this.fresh.done(docToken, false));
            }
            var url = this._url(id);
            var started = this.startedAt[id];
            if (this.asOf && this.last[id] && this.last[id].key === requestKey(url)) return Promise.resolve();   // 同一分钟的表不会变
            if (started && started.url === requestKey(url) && Date.now() - started.t < MIN_GAP_MS) return Promise.resolve();
            return this._load(id, url);
        }

        /** 当前小 Tab 这份数据的身份：筛选表按地址 + 回放签名，其余面板按小 Tab + 交易日 + 回放签名。 */
        _freshKey() {
            var id = this.active;
            return this._panelOf(id) === 'ft' ? requestKey(this._url(id)) : requestKey(id + '|' + this._tradeDate() + '|' + (this.asOf || ''));
        }

        /** 每个小 Tab 的颜色写进 --sector-color（公共小 Tab 样式读它），筛选表外框取当前 Tab 的颜色。 */
        applyColors() {
            if (!this.bar) return;
            var saved = readJson(COLOR_KEY) || {};
            var activeColor = DEFAULT_COLOR;
            this.bar.querySelectorAll('[' + this.tabAttr + ']').forEach((btn) => {
                var home = this.homeIds.indexOf(btn.getAttribute(this.tabAttr)) >= 0;
                var legacy = home && !this.opts.homeIds;   // 原「盘中盯盘」的颜色只归右栏打头那两个
                var color = tabColor(btn.getAttribute('data-sector'), saved, legacy) || (home ? this.opts.homeColor || '' : '');
                if (color) btn.style.setProperty('--sector-color', color);
                else btn.style.removeProperty('--sector-color');
                if (btn.getAttribute(this.tabAttr) === this.active && color) activeColor = color;
            });
            this.host.style.setProperty('--itl-rtab-color', activeColor);
        }

        destroy() {
            this.visible = false;
            this._syncTimer();
            Object.keys(this.overlays).forEach((id) => { this.overlays[id].dispose(); });
            this.overlays = {};
            if (this.gapTimer) window.clearTimeout(this.gapTimer);
            this.gapTimer = null;
            Object.keys(this.seq).forEach((id) => { this.seq[id] += 1; });
            Object.keys(this.views).forEach((id) => { if (this.views[id]) this.views[id].destroy(); });
            if (this.catchUp) this.catchUp.destroy();
            if (this.auctionMembers) this.auctionMembers.destroy();
            if (this.bidStrong) this.bidStrong.destroy();
            Object.keys(this.copies).forEach((key) => { this.copies[key].destroy(); });
            this.copies = {};
            this.views = {};
            this.last = {};
            if (this.ftPanel) this.ftPanel.innerHTML = '';
            this.inflight = {};
            if (this.bar) {
                this.bar.removeEventListener('click', this._onClick);
                this.bar.removeEventListener('contextmenu', this._onContext);
                window.removeEventListener('qp:replay-change', this._onReplay);
                window.document.removeEventListener('itl:reasons', this._onReasons);
            }
            if (window.SectorBar && typeof window.SectorBar.closeColorMenu === 'function') window.SectorBar.closeColorMenu();
        }

        /** 小 Tab 对应哪块面板：首位组（盘中解析右栏是涨速榜 / 跌速榜 + 事件流等）/ catchup（潜在补涨）/ dragons、my_watchlist（副本）/ ft（筛选表）。 */
        _panelOf(id) {
            if (this.homeIds.indexOf(id) >= 0) return this.homePanel;
            if (id === CATCH_UP) return 'catchup';
            if (id === DRAGONS || id === MY_WATCHLIST || id === AUCTION_MEMBERS || id === BID_STRONG) return id;
            if (this.extras[id]) return id;
            return 'ft';
        }

        /** 宿主给这个小 Tab 的前置列（排在序号右边）；没给时为空。 */
        _leadCols(id) {
            var cols = this.opts.prependCols;
            if (typeof cols === 'function') cols = cols(id);
            return Array.isArray(cols) ? cols : [];
        }

        /** 竞价异动股：竞价页「竞价强势股」表的副本，表格宿主建在面板里（模板里没有对应面板的页面不建）。 */
        _createBidStrong() {
            var host = this._panelEl(BID_STRONG);
            if (!host || !window.BiddingV2Panel || !window.BiddingV2Panel.createStrongPanel) return null;
            var tableId = (this.opts.bidStrongIdPrefix || 'itl') + '-bid-strong';
            host.innerHTML = '<div id="' + tableId + '"></div>';
            return window.BiddingV2Panel.createStrongPanel({containerId: tableId, storageKey: tableId});
        }

        /** 前排龙种、我的关注的副本实例：DOM id 另起，不自己订阅行情推送（本文件按筛选表同样的节奏带着刷新）；宿主自带的面板一并挂上。 */
        _createCopies(host) {
            var copies = {};
            Object.keys(this.extras).forEach((id) => {
                if (this.extras[id].panel && this._panelEl(id)) copies[id] = this.extras[id].panel;
            });
            var dragonsHost = this._panelEl(DRAGONS);
            if (dragonsHost && window.DragonsV2Panel && window.DragonsV2Panel.create) {
                var dragonsPrefix = this.opts.dragonsIdPrefix || 'itl-dv';
                copies[DRAGONS] = window.DragonsV2Panel.create({
                    getContainer: () => dragonsHost, idPrefix: dragonsPrefix, trackKey: dragonsPrefix, streamScope: null,
                    getReplayMinute: () => this.asOf,
                    prependCols: this._leadCols(DRAGONS),
                    onData: (data) => { this.copyData[DRAGONS] = data; if (this.active === DRAGONS) this._receipt(DRAGONS, data); },
                    overlayRows: (rows, data) => {
                        var ov = this.overlays[DRAGONS];
                        return ov ? ov.merge(rows, this._dataAt(data), null) : rows;
                    },
                });
            }
            var watchlistHost = this._panelEl(MY_WATCHLIST);
            if (watchlistHost && window.WatchlistPanel && window.WatchlistPanel.create) {
                copies[MY_WATCHLIST] = window.WatchlistPanel.create({
                    getContainer: () => watchlistHost,
                    isActive: () => this.visible && this.active === MY_WATCHLIST,
                    idPrefix: 'itl-watchlist', viewPrefix: 'itl-watchlist', trackKey: 'itl-wl', streamScope: null,
                    getReplayMinute: () => this.asOf,
                    prependCols: this._leadCols(MY_WATCHLIST),
                });
            }
            return copies;
        }

        _panelEl(name) {
            return this.host.querySelector('[' + this.panelAttr + '="' + name + '"]');
        }

        _ftId(id) {
            return this.ftIdPrefix + id.replace(/_/g, '-');
        }

        _readActive() {
            var saved = null;
            try { saved = window.localStorage.getItem(this.activeKey); } catch (e) { saved = null; }
            var known = saved && this.byId[saved] && this.bar && this.bar.querySelector('[' + this.tabAttr + '="' + saved + '"]');
            return known ? saved : this.homeId;
        }

        _syncDom() {
            this.bar.querySelectorAll('[' + this.tabAttr + ']').forEach((btn) => {
                var on = btn.getAttribute(this.tabAttr) === this.active;
                btn.classList.toggle('active', on);
                btn.setAttribute('aria-selected', on ? 'true' : 'false');
                btn.tabIndex = on ? 0 : -1;
            });
            this.host.querySelectorAll('[' + this.panelAttr + ']').forEach((panel) => {
                panel.hidden = panel.getAttribute(this.panelAttr) !== this._panelOf(this.active);
            });
            if (!this.ftPanel) return;
            var activeBtn = this.bar.querySelector('[' + this.tabAttr + '="' + this.active + '"]');
            if (activeBtn && activeBtn.id) this.ftPanel.setAttribute('aria-labelledby', activeBtn.id);
            this.ftPanel.querySelectorAll('[data-itl-ft]').forEach((el) => {
                el.hidden = el.getAttribute('data-itl-ft') !== this.active;
            });
            if (this._panelOf(this.active) === 'ft') this._view(this.active);   // 先建好宿主，取数前显示「加载中」或上次的表
        }

        /**
         * 看得见且不在首位 Tab 时每 10 秒刷新：重新排一次（disarm 再 arm），第一轮按当前小 Tab「上次成功取数 + 10 秒」，
         * 不新鲜（超过门槛、失败、换了交易日或回放）立刻来一轮；浏览器标签页在后台时跳过、回前台不新鲜立即补（qp_panel_freshness.js）。
         */
        _syncTimer() {
            this.fresh.disarm();
            if (this._off) this._off();
            this._off = null;
            if (!this.visible || this.isHome() || this.asOf) return;   // 演练里每分钟的表由宿主换分钟时取，不用轮询
            this.fresh.arm(() => { this.refresh(); });   // 复盘面板自己按 60 秒节流，潜在补涨按 10 秒
            // 行情推送驱动筛选表与前排龙种、我的关注两份副本（潜在补涨自己订阅）；筛选表同 URL 5 秒内不重复取，没变是 304
            var stream = window.QP && window.QP.stream;
            var panel = this._panelOf(this.active);
            if ((panel === 'ft' || panel === AUCTION_MEMBERS || this.copies[panel]) && stream && typeof stream.subscribe === 'function') {
                this._off = stream.subscribe({scope: 'IntradayTimeline', onTick: () => this.refresh()});
            }
        }

        _tradeDate() {
            return (this.opts.getTradeDate && this.opts.getTradeDate()) || '';
        }

        _url(id) {
            return '/api/filter_table?filter_key=' + encodeURIComponent(id)
                + '&trade_date=' + encodeURIComponent(this._tradeDate())
                + (this.asOf ? '&replay_minute=' + encodeURIComponent(this.asOf) : '')
                + (this._quoteOverlayParam(id) ? '&quote_overlay=1' : '');
        }

        /**
         * 今日拉升、今日涨停由叠加器管数字时，取整表带 quote_overlay=1（2026-11-26 盯盘表格实时性步骤 14，和子4 约定）：服务端的版本号
         * 不看行情列，只差行情列时回 304，数字由叠加器换。看当天实时、宿主接了叠加器才带；回放、演练、历史日不带。
         */
        _quoteOverlayParam(id) {
            return QUOTE_OVERLAY_PARAM_TABLES.indexOf(id) >= 0 && !!window.QPQuoteOverlay && this._live();
        }

        _view(id) {
            if (this.views[id] || !this.ftPanel || !window.FilterTableView) return this.views[id] || null;
            var el = window.document.createElement('div');
            el.id = this._ftId(id);
            el.className = 'itl-ft';
            el.setAttribute('data-itl-ft', id);
            el.hidden = id !== this.active;
            this.ftPanel.appendChild(el);
            this.views[id] = window.FilterTableView.create({rootId: el.id, prefix: el.id});
            this.views[id].showMessage('加载中…');
            return this.views[id];
        }

        _paint(id, data, presentation, quotePatch) {
            var view = this._view(id);
            if (!view) return;
            if (data.no_data) { view.showMessage('该交易日暂无数据'); return; }
            var tab = this.byId[id];
            var ov = this.overlays[id];
            if (ov && ov.isActive()) data = Object.assign({}, data, {rows: ov.merge(data.rows || [], this._dataAt(data), null)});
            view.render({
                filterKey: id,
                quotePatch: !!quotePatch,
                sectorName: styleOf(id).displayTitle || tab.title || tab.sector,
                data: data,
                emptyMessage: data.empty_message || '暂无数据',
                prependCols: this._leadCols(id),
                rankProfile: readRank(id),
                onRankProfileChange: (profile) => {
                    try { window.localStorage.setItem(rankKey(id), profile === 'market' ? 'market' : 'strong_board'); } catch (e) { /* 只影响下次打开 */ }
                    var last = this.last[id];
                    if (last && last.data) this._paint(id, last.data, null);
                },
                presentation: Object.assign({
                    refreshKey: this.ftIdPrefix + id,
                    tradeDate: data.trade_date || this._tradeDate(),
                    headerLayout: 'inline',
                }, presentation || {}),
            });
        }

        /**
         * 表格上屏回执（2026-11-26 盯盘表格实时性步骤 4）：宿主给了 receiptPane（A股盯盘右栏 'right'、左栏 'left'）时，
         * 白名单里的表（RECEIPT_TABLES）看当天实时、新数据画上屏后记整表与新进表；两栏各比各的新进表。别的页面不给，不记。
         */
        _receipt(id, data) {
            var pane = this.opts.receiptPane;
            var R = window.IntradayTimelineReceipt;
            if (!pane || !R || RECEIPT_TABLES.indexOf(id) < 0 || !data) return;
            var key = pane + ':' + id;   // 比新进表按「哪一栏的哪一张」各比各的
            if (this.asOf || this._tradeDate() !== '实时') { R.reset(key); return; }   // 不跟实时：回来后重新当基线
            R.full(id, key, data.updated_at, data.trade_date, data.rows || []);
        }

        /** 此刻是不是跟当天实时：宿主接了上屏回执与叠加器（receiptPane）、顶部是「实时」、不在演练或点选的分钟、不在竞价回放。 */
        _live() {
            var replay = window.QP && typeof window.QP.replaySignature === 'function' ? window.QP.replaySignature() : 'off';
            return !!this.opts.receiptPane && this._tradeDate() === '实时' && !this.asOf && replay === 'off';
        }

        /** 整表数据的时刻（OmniSlim 写库那一刻，毫秒）：叠加器只叠比它新的行情。 */
        _dataAt(data) {
            var R = window.IntradayTimelineReceipt;
            return R && data ? R.toMs(data.updated_at, data.trade_date) : null;
        }

        /**
         * 实时行情叠加器（2026-11-26 盯盘表格实时性步骤 8）：白名单里的表第一次用到时登记，之后只有「当前小 Tab、看得见、
         * 跟当天实时」的那一张活跃；回放、演练、点选历史分钟、历史日都不活跃（零请求）。新行情来了按上次的整表重画，
         * 鼠标停在表上或原因小框开着时暂缓；OmniSlim 有新版立即取整表（同地址 5 秒内不重复的规矩照旧）。
         */
        _syncOverlay() {
            var O = window.QPQuoteOverlay;
            if (!O || !this.opts.receiptPane) return;
            var id = this.active;
            if (OVERLAY_TABLES[id] && !this.overlays[id]) this.overlays[id] = this._registerOverlay(id, O);
            var live = this._live() && this.visible;
            Object.keys(this.overlays).forEach((key) => { this.overlays[key].setActive(live && key === this.active); });
        }

        _registerOverlay(id, O) {
            var copy = id === DRAGONS;
            var hostEl = () => (copy ? this._panelEl(DRAGONS) : window.document.getElementById(this._ftId(id)));
            var data = () => (copy ? this.copyData[DRAGONS] : this.last[id] && this.last[id].data);
            return O.register({
                table: OVERLAY_TABLES[id],
                codes: () => ((data() && data().rows) || []).map((row) => row && row.code).filter(Boolean),
                repaint: () => {
                    if (copy) { if (this.copies[DRAGONS]) this.copies[DRAGONS].repaint(); return; }
                    var last = this.last[id];
                    if (last && last.data) this._paint(id, last.data, null, true);
                },
                hoverEl: hostEl,
                isBusy: () => {
                    var R = window.IntradayTimelineReasons;
                    return !!(R && hostEl() && R.popOpen(hostEl()));
                },
                onOmni: () => { if (this.active === id) this.refresh(); },
                // 今日拉升、今日涨停：行情层报的成员版本和手上那张表不一样（有股进出表）就取整表，同一张表最多 5 秒一次
                members: QUOTE_OVERLAY_PARAM_TABLES.indexOf(id) >= 0
                    ? {key: id, current: () => (this.last[id] && this.last[id].data && this.last[id].data.members_version) || null} : null,
                onMembers: () => this._refreshAfterGap(id),
            });
        }

        /** 取这张表的整表，但同一地址两次请求至少隔 MIN_GAP_MS：间隔没到就排到那一刻（只排一个）。 */
        _refreshAfterGap(id) {
            if (this.active !== id || !this.visible) return;
            var started = this.startedAt[id];
            var wait = started ? MIN_GAP_MS - (Date.now() - started.t) : 0;
            if (wait <= 0) { this.refresh(); return; }
            if (this.gapTimer) return;
            this.gapTimer = window.setTimeout(() => { this.gapTimer = null; if (this.active === id) this.refresh(); }, wait);
        }

        _load(id, url) {
            var view = this._view(id);
            if (!view || !window.QP || !window.QP.fetchJson) return Promise.resolve();
            var key = requestKey(url);
            if (this.inflight[id] === key) return Promise.resolve();
            var last = this.last[id];
            // 手上的表正是这个地址当前 ETag 的内容才条件请求：同一张表另一份（整体情绪、左 / 右栏）先取到新版本时这里要拿全量
            var reuse = !!(last && last.key === key && last.data && last.etag === knownEtag(url));
            if (!reuse) {
                // 换了日期或回放时点：上一张表留着、变淡（showLoading），新表到了整体替换；清空再撑开会让页面变窄、横向滚动位置被拉回
                // （2026-11-20 用户：主线跟踪换日期整页横跳）。演练一分钟一分钟走时原样留着（标题行写着是哪一分钟），不变淡
                if (last && last.data && !this.asOf) view.showLoading();
                this.last[id] = null;
            }
            var seq = (this.seq[id] || 0) + 1;
            this.seq[id] = seq;
            this.inflight[id] = key;
            this.startedAt[id] = {url: key, t: Date.now()};
            var token = this.fresh.begin();
            var started = now();
            return window.QP.fetchJson(url, {etag: reuse}).then((data) => {
                if (seq !== this.seq[id]) return;
                this.inflight[id] = '';
                this.fresh.done(token, true);
                var apiMs = Math.round(now() - started);
                if (data === window.QP.NOT_MODIFIED) {
                    view.updatePresentation({presentation: {apiMs: apiMs, requestUrl: url, refreshSource: 'poll'}});
                    return;
                }
                data = data || {cols: [], rows: []};
                this.last[id] = {url: url, key: key, data: data, etag: knownEtag(url)};
                this._paint(id, data, {
                    apiMs: apiMs, requestUrl: url, renderStart: now(),
                    payloadKb: data.payload_kb || data._payload_kb,
                    changedFalse: data.changed === false,
                    refreshSource: reuse ? 'poll' : 'init',
                });
                this._receipt(id, data);
                this._syncOverlay();
                // 拿到的是上一版（服务端这一版还没算完，result_stale）：约 1 秒后补取一次，不等下一轮
                if (data.result_stale && this._live()) {
                    window.setTimeout(() => {
                        if (this.active !== id || !this.visible) return;
                        this.startedAt[id] = null;
                        this.refresh();
                    }, RESULT_STALE_RETRY_MS);
                }
            }).catch((error) => {
                if (seq !== this.seq[id]) return;
                this.inflight[id] = '';
                this.fresh.done(token, false);
                if (error && error.guestLimited) return;
                // 演练的分钟拼不出来（这一分钟快照缺失）时后端说明原因：不留着上一分钟的表冒充这一分钟
                if (!this.last[id]) view.showMessage('加载失败：' + ((error && (error.serverMessage || error.message)) || '未知错误'), 'error');
            });
        }
    }

    return {RightTabs: RightTabs, TABS: TABS, BID_STRONG: BID_STRONG, WATCH: WATCH, WATCH_DOWN: WATCH_DOWN, MEMBERS: MEMBERS, HOME: HOME, AUCTION_MEMBERS: AUCTION_MEMBERS};
})();
