/**
 * 整体情绪Tab
 * 刷新间隔：10秒
 */

// ====== Review10.4 + Review13.2: sector tab 元数据（单一真相源，改名字只改这里） ======
// 每个 sector：color（默认色，缺=兜底蓝紫 #4f46e5）、filterKey（有=Filter表）
// 顺序 = key 插入顺序 = 默认 tab 顺序
const SECTOR_META = {
    // 推全定稿 2026-07-10：'今日拉升'（老）入口已下线（HTML 按钮已删，META 同步移除；老 HTML 链路进后端下线总闸）
    '今日拉升-新': { filterKey: 'intraday_abn' },   // 已迁入 Filter 框架，现唯一今日拉升入口
    '监管股': { filterKey: 'supervision' },
    '我的关注':   { color: '#9333ea' },                    // 紫
    '今日涨停':   { color: '#dc2626', filterKey: 'today_zt' },
    '昨日涨停':   { filterKey: 'prev_zt_perform' },
    '前100强龙':  { color: '#dc2626', filterKey: 'intraday_strong_top100' },
    '赚钱效应':    { color: '#dc2626', filterKey: 'top_earn' },
    '亏钱效应':    { color: '#16a34a', filterKey: 'top_loss' },  // 绿
    '近期top效应': { color: '#dc2626', filterKey: 'recent_top_earn' },
    '强九转股':   { filterKey: 'nine_turn' },
    '概念成分股':  {},
    '今日跌停':   { color: '#16a34a', filterKey: 'today_dt' },  // 绿；保留为原有 Tab 的末位
    // 新增明细表默认追加到原有 Tab 之后，不占用前排入口。
    '长腿':       { color: '#dc2626', filterKey: 'long_leg' },
    '大面':       { color: '#16a34a', filterKey: 'big_drop' },
    '炸板':       { color: window.QP.c('GOLD_NORMAL'), filterKey: 'zhaban' },
    '竞价强势股': {},
    // 通用「内容」Tab（2026-10-09）：别的模块经 SentimentContentTab.show() 把详情展开到这里，如竞价解读的方向成分股。
    '内容': {},
};

// —— 以下全部从 SECTOR_META 派生，改名字只改上面 ———
const DEFAULT_SECTOR_ORDER = Object.keys(SECTOR_META);
const DEFAULT_SECTOR_COLORS = {};
const FILTER_SECTORS = [];
const FILTER_SECTOR_MAP = {};
Object.keys(SECTOR_META).forEach(function (k) {
    var m = SECTOR_META[k];
    if (m.color) DEFAULT_SECTOR_COLORS[k] = m.color;
    if (m.filterKey) { FILTER_SECTORS.push(k); FILTER_SECTOR_MAP[k] = m.filterKey; }
});
// 暴露给 filter_table_styles.js（它在本文件之后加载，读 window.FILTER_SECTOR_MAP）
window.FILTER_SECTOR_MAP = FILTER_SECTOR_MAP;
// 盘中时间轴右栏搬了今日涨停等几张表过去，小 Tab 的默认色从这里取（颜色偏好两边共用 sentiment-sector-colors）
window.SENTIMENT_DEFAULT_SECTOR_COLORS = DEFAULT_SECTOR_COLORS;

// 已退役 sector 的旧浏览器持久化值统一回落到现役默认项，避免空白内容。
const RETIRED_SECTOR_FALLBACKS = [
    '今日拉升', '强竞价精选', '自定义精选', '竞价封单',
];

let _sentimentStickyResizeBound = false;
// 「竞价强势股」分区在竞价窗口外的刷新周期（与竞价页一致）
const SENTIMENT_BID_STRONG_OFF_WINDOW_MS = 30000;
// 服务器时钟（顶部摘要，P1）轮询周期
const SENTIMENT_SERVER_TIME_MS = 10000;

/**
 * 右侧个股细节区吸顶（2026-10-09 用户定）：吸顶位置 = 页面顶部吸顶导航（.tab-header）的下沿。
 * 导航高度随窗口宽度和换行变化，写进 #sentiment-tab 的 --sentiment-sticky-top，样式见 tab_sentiment.css。
 */
function syncSentimentStickyTop() {
    const root = document.getElementById('sentiment-tab');
    if (!root || !root.style || typeof document.querySelectorAll !== 'function') return;   // 精简替身环境（沙箱）里不做布局
    if (!_sentimentStickyResizeBound) {   // 窗口缩放时导航可能换行，首次同步时顺带挂一次监听
        _sentimentStickyResizeBound = true;
        window.addEventListener('resize', syncSentimentStickyTop);
    }
    const header = Array.prototype.filter.call(document.querySelectorAll('.tab-header'), function (h) {
        return h.offsetParent && window.getComputedStyle(h).position === 'sticky';
    })[0];
    const top = header ? Math.ceil(header.getBoundingClientRect().height) : 0;
    root.style.setProperty('--sentiment-sticky-top', top + 'px');
    // 吸顶块到所在行的行尾会被带着上移；行下方还有页面留白时，拉到页面最底它会钻到导航下面，所以高度再扣掉这段留白
    const row = root.querySelector('.sentiment-body-bottom-row');
    if (row) {
        const gap = document.documentElement.scrollHeight - (row.getBoundingClientRect().bottom + window.scrollY);
        root.style.setProperty('--sentiment-sticky-gap', Math.max(0, Math.ceil(gap)) + 'px');
    }
}

class SentimentTab extends BaseTab {
    constructor() {
        super('sentiment', {
            refreshInterval: 10000, // 10秒刷新
            apiUrl: '/api/sentiment',
            marketHours: 'cn',      // A股休市（午休、收盘后、开盘前）至少 60 秒一刷
        });

        // ====== 个股细节汇总区域（3 Tab 切换） ======
        this.sectorStorageKey = 'sentiment-stock-detail-sector';

        // 从 localStorage 恢复 sector tab
        // 一次性迁移：老今日拉升及已退役 sector → 现役“今日拉升-新”。
        let _savedSector = localStorage.getItem(this.sectorStorageKey);
        if (RETIRED_SECTOR_FALLBACKS.indexOf(_savedSector) >= 0) {
            _savedSector = '今日拉升-新';
            localStorage.setItem(this.sectorStorageKey, _savedSector);
        }
        // 持久化值必须经过现役 Tab 白名单校验；无配置时默认打开“今日涨停”。
        if (!Object.prototype.hasOwnProperty.call(SECTOR_META, _savedSector)) {
            _savedSector = '今日涨停';
            localStorage.setItem(this.sectorStorageKey, _savedSector);
        }
        this.currentSector = _savedSector || '今日涨停';

        // ====== Sector 内容缓存（切 tab 时先展示旧数据，轮询后再更新） ======
        this._sectorCache = {};

        // ====== 图表级别 Tab（多日图 / 日内图）======
        // R1 Phase6: 级别 tab 状态（currentChartLevel 等）已迁 sentiment/charts_section.js 模块闭包。

        // ====== 概念列表 + 概念成分股（R1 Phase4）======
        // 概念区状态（_conceptList/_selectedConcept/_activeSubConcepts 等）整组已迁
        // sentiment/concept_section.js 模块闭包；壳只保留 sector 路由 switchToSector 与雷达回调转发。

        // ====== 概念雷达（ConceptRadar）======
        // 雷达渲染/状态/事件全部委托给独立模块 tabs/sentiment/concept_radar.js（架构铁律 3）。
        // 本类只保留 _radarData 只读缓存，供 ConceptSection 经 ctx.getRadarData 兜底查概念名。
        this._radarData = null;

        // ====== 暴露实例给外部调用者（SentimentContentTab 等经 window._sentimentTab 切右侧 Tab）======
        window._sentimentTab = this;

        // ====== 个股行右键菜单（StockRowMenu）======
        // 全局 document 委托，幂等。命中 .stock-table tbody tr[data-code] 弹菜单。
        if (typeof window.StockRowMenu !== 'undefined') {
            window.StockRowMenu.init();
        }

        // ====== 统一概念右键菜单（ConceptContextMenu）======
        // 全局 document 委托，幂等。命中带 data-cn-name 的概念元素弹统一概念菜单（加入关注概念 / 近期走势）。
        if (typeof window.ConceptContextMenu !== 'undefined') {
            window.ConceptContextMenu.init();
        }

        // ====== sector tab 条（R1 Phase5）======
        // 颜色偏好/锁控拖拽/右键颜色菜单 状态与逻辑整组已迁 sentiment/sector_bar.js 模块闭包；
        // 壳只在下方 SectorBar.init 传 onSwitch 回调 + SECTOR_META 派生的默认色/默认顺序。

        // ====== R1 拆分模块的壳上下文（ctx 注入，方案 §三）======
        // 子模块不直接摸 SentimentTab 实例：真相源读取 + 跨模块动作全部打包成 ctx 传入。
        // 竞态守卫依赖 getCurrentSector 的「实时读取」语义（箭头函数每次取最新值），不许改成快照。
        this._ctx = {
            getTradeDate: () => this.getTradeDateParam(),
            getCurrentSector: () => this.currentSector,
            switchToSector: (s) => this.switchToSector(s),
            saveSectorCache: () => this._saveSectorCache(),
            getRadarData: () => this._radarData,   // ConceptSection 兜底查概念名用（只读）
            renderRadar: (data) => this.renderRadar(data),  // R6-P3：ChartsSection 切级别拉取回来渲染雷达
            enrichPrevConceptRank: (rows) => window.TableUtils.enrichPrevConceptRank(rows),
            // ChartsSection 图表渲染回壳转发（方案 §四：不让子模块碰 BaseTab）
            renderChart: (...args) => this.renderBarChart(...args),
            getChartKey: (key) => this.getChartKey(key),
        };

        // sector tab 条初始化（R1 Phase5 委托 SectorBar：原构造器颜色初始化 + _initSectorDrag）
        if (typeof window.SectorBar !== 'undefined') {
            window.SectorBar.init(this._ctx, {
                onSwitch: (s) => this._onSwitchSector(s),
                defaultColors: DEFAULT_SECTOR_COLORS,
                defaultOrder: DEFAULT_SECTOR_ORDER,
            });
        }

        // server_time 端到端延迟轮询：每 10s 拉全局 meta，喂给 ServerDelayTracker 滚动统计，
        // 存 this._serverDelayStats 供概念雷达 DebugPopover 展示（p50/min）。
        // 与页面 10s 刷新对齐；失败静默（全局 meta 不可用不阻塞主功能）。
        this._serverDelayStats = null;
        // R6-P4：server_time 轮询不再在构造器裸起（原为永不停的 setInterval，切走大 Tab 仍每 10s 打一次、跨 Tab 泄漏）；
        // 改由 startAutoRefresh/stopAutoRefresh 随本 Tab 激活/离开而起停（override 见下）。
        this._serverTimeTimer = null;
    }

    /** R6-P4：本 Tab 激活 → 主轮询(super) + server_time 轮询一起起；切走 → 一起停（生命周期归一，杜绝跨 Tab 泄漏）。 */
    startAutoRefresh() {
        super.startAutoRefresh();
        this._startServerTimePolling();
    }

    stopAutoRefresh() {
        super.stopAutoRefresh();
        this._stopServerTimePolling();
        if (this._bidStrongPanel) this._disposeSectorPanel();
    }

    /** 每 10s 拉全局 server_time meta，喂 ServerDelayTracker 维护延迟滚动窗口（R6-P4：随 Tab 生命周期起停 + 后台暂停）。 */
    _startServerTimePolling() {
        this._stopServerTimePolling();  // 防重复起（保险）
        const poll = async () => {
            // R6-P4：后台标签暂停（与主轮询一致）；回前台由 BaseTab visibilitychange 触发主 load，展示顺带恢复
            if (typeof document !== 'undefined' && document.hidden) return;
            try {
                // R2-P3：接统一取数层。noEnvelope=非信封接口；silent403=游客对该接口 403 属预期，
                // 背景轮询不弹 toast/不跳转（保持原「失败静默」语义）
                const json = await QP.fetchJson('/api/rt_pipeline_server_time', { noEnvelope: true, silent403: true });
                const st = json && json.data && json.data.server_time;
                if (st && typeof window.ServerDelayTracker !== 'undefined') {
                    window.ServerDelayTracker.feed(st);
                    this._serverDelayStats = window.ServerDelayTracker.stats();
                }
            } catch (_) { /* 全局 meta 拉取失败不阻塞主功能 */ }
        };
        const timed = () => { this._serverTimeLastAt = this._clockNow(); return poll(); };
        // S3 规则 2：切回不到 10 秒不立即拉，按上次拉取时刻 + 10 秒对齐
        const sinceLast = this._clockNow() - (this._serverTimeLastAt || 0);
        const firstDelay = sinceLast >= SENTIMENT_SERVER_TIME_MS ? 0 : SENTIMENT_SERVER_TIME_MS - sinceLast;
        this._serverTimeTimer = setTimeout(() => {
            timed();
            this._serverTimeTimer = setInterval(timed, SENTIMENT_SERVER_TIME_MS);
        }, firstDelay);
    }

    /** R6-P4：停止 server_time 轮询（切走大 Tab / destroy 时调用）。 */
    _stopServerTimePolling() {
        if (this._serverTimeTimer) {
            clearTimeout(this._serverTimeTimer);   // 首轮是 setTimeout，之后是 setInterval，两者共用计时器编号
            clearInterval(this._serverTimeTimer);
            this._serverTimeTimer = null;
        }
    }

    /** S3 规则 2 的数据身份：交易日、图表级别、多日图天数、回放时点（见 _chartLoadIdentity）。 */
    loadIdentity() {
        return this._chartLoadIdentity();
    }

    /** 切回不整页重取时，把离开时拆掉的「竞价强势股」「内容」分区恢复（各自按缓存 + ETag 校验）。 */
    onResumeWithoutLoad(reason) {
        if (reason !== 'tab') return;
        if (this.currentSector === '竞价强势股') this._renderBidStrong();
        else if (this.currentSector === '内容' && window.SentimentContentTab) window.SentimentContentTab.render(this._ctx);
    }

    /** 释放当前 sector 内由本壳持有的常驻面板（目前只有「竞价强势股」的 BiddingV2Panel，
     *  及其用于切回时秒开的最新快照）。旧竞价封单结构化表 renderer / DataFrameViewer
     *  回退路径已于 2026-09-26 随该分区一并删除。 */
    _disposeSectorPanel() {
        // 「内容」Tab 的表格视图随宿主一起释放；内容本身保留，切回时重画。
        if (window.SentimentContentTab) window.SentimentContentTab.release();
        if (this._bidStrongPanel) {
            const snapshot = this._bidStrongPanel.cachedStrongSnapshot();
            if (snapshot) {
                this._bidStrongSnapshots = this._bidStrongSnapshots || new Map();
                this._bidStrongSnapshots.delete(snapshot.identity);
                this._bidStrongSnapshots.set(snapshot.identity, snapshot);
                while (this._bidStrongSnapshots.size > 3) {
                    this._bidStrongSnapshots.delete(this._bidStrongSnapshots.keys().next().value);
                }
            }
            this._bidStrongPanel.destroy();
        }
        this._bidStrongPanel = null;
    }

    _getChartEndpointState(level) {
        const client = window.ChartEndpointClient;
        const available = client && typeof client.isEnabled === 'function';
        const day = available && level === '多日图' && client.isEnabled('sentiment_day');
        const omitGroups = [];
        if (day) omitGroups.push('day');
        return { client, day, omitGroups };
    }

    /** 日内图、概念雷达（含关注概念）这一轮要不要取：P2 新鲜度见 ChartsSection.isLevelFresh。其他级别恒为 true。 */
    _p2LevelDue(level) {
        const charts = window.ChartsSection;
        const policy = window.QPRefreshPolicy;
        const key = level === '关注概念' ? '概念雷达' : level;
        if (key !== '日内图' && key !== '概念雷达') return true;
        if (!policy || !charts || typeof charts.isLevelFresh !== 'function') return true;
        return !charts.isLevelFresh(key, policy.p2MaxAgeMs(), this._ctx);
    }

    async _fetchSentimentBundle(params, radarVisible, dayEndpoint, dayShowDays, timerRefresh) {
        const url = `${this.apiUrl}?${params.toString()}`;
        const identity = this._chartLoadIdentity();
        const stillCurrent = () => {
            const root = document.getElementById('sentiment-tab');
            return !!(root && root.classList.contains('active') && !document.hidden
                && identity === this._chartLoadIdentity());
        };
        const primary = QP.fetchJson(url, { metrics: true });
        if (this._ctx && window.FilterTablePanel && FILTER_SECTORS.includes(this.currentSector)
                && stillCurrent()) {
            this._earlyFilter = {seq: this._sentimentFetchSeq, sector: this.currentSector,
                tradeDate: this.getTradeDateParam()};
            Promise.resolve(FilterTablePanel.render(this.currentSector, this._ctx))
                .catch(error => console.warn('[sentiment] 个股表独立加载失败:', error));
        }
        const jobs = [];
        if (radarVisible) jobs.push(window.ConceptRadar.fetchRadarData(this.getTradeDateParam()));
        // 多日图九张图是 P2（S1 第 3 条）：滚出视野不取；60 秒一刷，竞价窗口内只在首次打开时取（缓存够新就不发请求）。
        // 主请求照旧省略多日图组（chart_endpoint=day），所以跳过时页面保留已画的图。
        const dayInView = !window.ChartsSection || typeof window.ChartsSection.isLevelInView !== 'function'
            || window.ChartsSection.isLevelInView('多日图');
        dayEndpoint = dayEndpoint && dayInView;
        if (dayEndpoint) {
            const policy = window.QPRefreshPolicy;
            jobs.push(window.ChartEndpointClient.fetchGroup('sentiment_day', this.getTradeDateParam(), {
                showDays: dayShowDays || 15,
                shouldContinue: stillCurrent,
                maxAgeMs: policy ? policy.p2MaxAgeMs() : undefined,
                refresh: !!timerRefresh,   // 定时刷新带标识，服务端竞价窗口内可推迟（当 304）
            }));
        }
        // 主体先出数；图表/雷达同时取数，完成后只更新自己的区域。
        // 补充链转为结果对象，避免主体仍在等待时产生未处理的Promise异常。
        const supplemental = jobs.length ? Promise.all(jobs).then(results => ({
            radar: radarVisible ? results[0] : null,
            day: dayEndpoint ? results[radarVisible ? 1 : 0] : null,
        })).catch(async error => {
            if (!dayEndpoint) return {error};
            if (!stillCurrent()) return {day: {_chartGroupCancelled: true}};
            console.warn('[chart-endpoint] 图表请求失败，仅图表区回退聚合接口:', error);
            const fallback = new URLSearchParams(params.toString());
            fallback.delete('chart_endpoint');
            return {day: await QP.fetchJson(`${this.apiUrl}?${fallback.toString()}`, {metrics: true})};
        }).catch(error => ({error})) : null;
        return {
            data: await primary,
            supplemental,
        };
    }

    _chartLoadIdentity() {
        const charts = window.ChartsSection;
        return JSON.stringify([
            this.getTradeDateParam(), charts ? charts.getCurrentLevel() : '',
            charts && charts.getMultiDayShowDays ? charts.getMultiDayShowDays() : 15,
            window.QP && QP.replaySignature ? QP.replaySignature() : 'off',
        ]);
    }

    _renderSupplementalCharts(data) {
        const work = this._pendingChartWork;
        if (!work || work.data !== data || work.attached || !work.promise) return;
        work.attached = true;
        this._chartRenderPromise = work.promise.then(extra => {
            if (work.seq !== this._sentimentFetchSeq || work.identity !== this._chartLoadIdentity()) return;
            const root = document.getElementById('sentiment-tab');
            if (!root || !root.classList.contains('active') || document.hidden) return;
            if (extra.error) {
                console.warn('[sentiment] 图表区加载失败，主体数据保留:', extra.error);
                return;
            }
            if (extra.day && extra.day._chartGroupCancelled) return;
            // 多日图整组来自缓存（还没到 60 秒）：图上已是这份数据，不重画
            const dayFresh = extra.day && extra.day._chartGroupFromCache;
            const payload = Object.assign({}, dayFresh ? {} : (extra.day || {}));
            if (extra.radar) payload[work.level === '关注概念' ? 'WatchedConceptRadar_rt' : 'ConceptRadar_rt'] = extra.radar;
            Object.assign(data, payload);
            if (!Object.keys(payload).length) return;   // 这一轮没有图表新数据（多日图走缓存、雷达未到期）
            if (window.ChartsSection) ChartsSection.applyLevelPayload(work.level, payload);
        }).catch(error => console.warn('[sentiment] 图表区渲染失败，主体数据保留:', error));
    }

    async fetchData() {
        const seq = this._sentimentFetchSeq = (this._sentimentFetchSeq || 0) + 1;
        const identity = this._chartLoadIdentity();
        const params = new URLSearchParams({ trade_date: this.getTradeDateParam() });
        // Filter 表均由 /api/filter_table 独立取数；Sentiment 聚合只负责页面常驻图表与雷达。
        // 旧 stock_detail_sector 参数连同服务端 sector 表组装已于 2026-09-26 一并摘除。
        // R6-P2：带当前图表级别，后端只下发可见级别（多日图/日内图/概念雷达），典型态省 60~85% 字节。
        // ChartsSection 未加载时不带 chart_level → 后端缺省全量（等价兜底）。
        let level = '';
        if (typeof window.ChartsSection !== 'undefined') {
            level = window.ChartsSection.getCurrentLevel();
            if (level) params.set('chart_level', level);
        }
        const endpoint = this._getChartEndpointState(level);
        const dayShowDays = (typeof window.ChartsSection !== 'undefined'
            && typeof window.ChartsSection.getMultiDayShowDays === 'function')
            ? window.ChartsSection.getMultiDayShowDays() : 15;
        if (endpoint.omitGroups.length) {
            params.set('chart_endpoint', endpoint.omitGroups.join(','));
        }
        // S3 规则 3：日内图、概念雷达 / 关注概念是 P2——60 秒一刷，竞价窗口内只在首次打开时取。
        // 不到期的轮次里日内图只取常驻组件（多日图级别 + 省略多日图组 = 服务端只回成交额图与涨跌分布），
        // 雷达不发请求；已画的图保留。
        const p2Due = this._p2LevelDue(level);
        if (level === '日内图' && !p2Due) {
            params.set('chart_level', '多日图');
            params.set('chart_endpoint', 'day');
        }
        const timerRefresh = typeof this.isTimerLoad === 'function' && this.isTimerLoad();

        // R2-P3：接统一取数层（403 游客/闸门容错内置）。metrics=浏览器端 API 耗时测量，
        // 注入 _api_ms/_payload_kb（供概念雷达 DebugPopover 展示真实网络+服务端耗时，区别于后端 elapsed_ms）
        // 走查0703：主接口不挂 ETag（聚合接口「任一写入=全变」语义模糊，用户拍板摘除）；
        // 概念雷达已剥离到 /api/concept_radar（挂 ETag）——雷达级别时与主接口并行请求，
        // 结果塞回 data.ConceptRadar_rt 原字段位，下游 render/renderRadar 零改动（304 时模块内复用缓存）。
        const _radarVisible = (typeof window.ChartsSection !== 'undefined')
            && (level === '概念雷达' || level === '关注概念') && p2Due
            && typeof window.ConceptRadar !== 'undefined' && window.ConceptRadar.fetchRadarData;
        const bundle = await this._fetchSentimentBundle(params, _radarVisible, endpoint.day, dayShowDays,
            timerRefresh);
        if (seq !== this._sentimentFetchSeq || identity !== this._chartLoadIdentity()) return {__sentimentStaleRequest: true};
        const data = bundle.data;
        if (level === '日内图' && p2Due && window.ChartsSection && window.ChartsSection.markLevelFetched) {
            window.ChartsSection.markLevelFetched('日内图', this._ctx);
        }
        this._pendingChartWork = {data, seq, identity, level, promise: bundle.supplemental};
        this._chartRenderPromise = Promise.resolve();
        if (data && data._api_ms != null) {
            this._apiMs = data._api_ms;  // 缓存供模块版雷达用（data.ConceptRadar_rt 是子对象，注入在 render 处）
        }
        return data;
    }

    render(data) {
        if (data && data.__sentimentStaleRequest) return;
        const activeRoot = document.getElementById('sentiment-tab');
        if (!activeRoot || !activeRoot.classList.contains('active')) return;
        // 保存滚动位置，防止 innerHTML 重建 DOM 导致页面跳到顶部
        var _savedScrollY = window.scrollY;
        syncSentimentStickyTop();

        const tabRoot = document.getElementById('sentiment-tab');
        const getContainer = (id) => tabRoot ? tabRoot.querySelector(`#${id}`) : null;

        // 图表区（R1 Phase6 委托 ChartsSection：情绪汇总/量能/涨停三件套/日内主力流入/题材强股数
        // /赚亏钱效应/概念赚亏钱/偏离前排/九转/题材表现/日内拉升题材/龙种表/zoom 控件）。
        // 注：迁出块彼此容器独立；龙种表/日内拉升题材原在雷达与 sector 内容之后渲染，现随模块提前，无交叉依赖。
        if (typeof window.ChartsSection !== 'undefined') window.ChartsSection.render(data, this._ctx);

        // 渲染概念雷达（R6-P3：抽为 renderRadar，主轮询与切级别拉取共用；
        // 数据缺失=非雷达级别不下发时，不擦除已渲染的雷达，避免每轮把隐藏容器刷成"加载中"。
        // 走查0703：雷达数据来自独立接口（fetchData 并行拉回塞在 ConceptRadar_rt），304 时是缓存对象）
        this.renderRadar(data);

        // ====== 个股细节汇总表格 ======
        // 各 sector 表都在主轮询末尾由各自模块渲染（见本函数后半段的分发），此处只做缓存收尾
        this._renderSectorContent();

        // 若当前 sector 是「我的关注」，随主轮询刷新行情数据（R1 Phase2 委托 WatchlistPanel）
        if (this.currentSector === '我的关注' && typeof window.WatchlistPanel !== 'undefined') {
            window.WatchlistPanel.render(this._ctx);
        }
        // 若当前 sector 是「概念成分股」，随主轮询刷新行情数据（R1 Phase4 委托 ConceptSection）
        if (this.currentSector === '概念成分股' && typeof window.ConceptSection !== 'undefined') {
            window.ConceptSection.renderStocks(this._ctx);
        }
        // 主轮询：如果当前 sector 是 Filter 新表，触发数据刷新（R1 Phase3 委托 FilterTablePanel）
        if (this.currentSector === '竞价强势股' && this._bidStrongPollDue()) this._renderBidStrong();
        // 「内容」Tab 里的筛选表随主轮询更新（与其他筛选表一致）
        if (this.currentSector === '内容' && window.SentimentContentTab) window.SentimentContentTab.render(this._ctx);
        if (FILTER_SECTORS.indexOf(this.currentSector) >= 0 && typeof window.FilterTablePanel !== 'undefined') {
            const early = this._earlyFilter;
            if (!early || early.seq !== this._sentimentFetchSeq || early.sector !== this.currentSector
                    || early.tradeDate !== this.getTradeDateParam()) {
                window.FilterTablePanel.render(this.currentSector, this._ctx);
            }
        }

        // 概念列表独立刷新（30s 间隔节流在模块内，R1 Phase4 委托 ConceptSection）
        if (typeof window.ConceptSection !== 'undefined') window.ConceptSection.fetchConceptList(this._ctx);

        setTimeout(() => {
            if (typeof window.SectorBar !== 'undefined') window.SectorBar.initTabs(this._ctx);
            if (typeof window.ChartsSection !== 'undefined') window.ChartsSection.initLevelTabs();
            if (typeof window.ConceptSection !== 'undefined') window.ConceptSection.initToggle(this._ctx);
        }, 0);

        // 概念 trigger 选中态恢复（渲染重建 DOM 会冲掉 .hc-trigger-active）。
        // 原为 hot_concept_popup.js 对本方法的 monkey-patch，R1.5-P7 改为显式调用点——
        // 时序与原 patch 等价（render 同步体末尾）；popup 未加载/未初始化时静默跳过。
        if (window._hotConceptPopup) window._hotConceptPopup.refreshActiveState();

        // 恢复滚动位置（innerHTML 重建 DOM 可能导致浏览器跳到顶部）
        if (Math.abs(window.scrollY - _savedScrollY) > 200) {
            requestAnimationFrame(function () { window.scrollTo(0, _savedScrollY); });
        }
        this._renderSupplementalCharts(data);
    }

    /** 概念雷达渲染（R6-P3 惰性化）——委托 concept_radar.js 模块。
     *  数据在才渲染；数据缺失（非雷达级别不下发 ConceptRadar_rt）时**不触碰 DOM**，保留已渲染的雷达，
     *  不再每轮把隐藏容器刷成"加载中"。主轮询在 render() 里调；切级别拉取经 ctx.renderRadar 转发调本方法。
     *  try/catch 兜底：雷达是复杂渲染，遇意外数据抛异常不连累后续模块。 */
    renderRadar(data) {
        try {
            const radarData = data && data.ConceptRadar_rt;
            if (!radarData) return;  // 非雷达级别（后端未下发）→ 保留已渲染的雷达，不擦除
            // 注入浏览器端 API 耗时 + server_time 延迟滚动统计（供 DebugPopover 展示）。
            // _fetchMeta（etag 版本 + 200/304 状态）由 ConceptRadar.fetchRadarData 自带（走查0703 剥离后模块自治）
            if (this._apiMs != null) radarData._api_ms = this._apiMs;
            if (this._serverDelayStats) radarData._serverDelayStats = this._serverDelayStats;
            this._radarData = radarData;  // 只读缓存（ConceptSection 经 ctx.getRadarData 兜底查概念名）
            const tabRoot = document.getElementById('sentiment-tab');
            const radarBox = tabRoot ? tabRoot.querySelector('#concept-radar-container') : null;
            if (radarBox && typeof window.ConceptRadar !== 'undefined') {
                // 回调经 ConceptSection 转发（R1 Phase4）；事件回调在用户点击时触发，
                // 不受本 try/catch 保护，模块加载失败时静默降级而非抛未捕获 TypeError。
                // 点一行打开个股弹窗「概念进来」（2026-10-24，不再切到概念成分股）。
                window.ConceptRadar.render(radarBox, radarData, {
                    onConceptActivate: (concept) => { if (typeof window.ConceptSection !== 'undefined') window.ConceptSection.openInPopup(concept, this._ctx); },
                });
            }
        } catch (e) {
            console.error('[sentiment] 概念雷达渲染失败（已隔离，不影响其他模块）:', e);
        }
    }

    // ==================== 个股细节汇总 Sector Tab ====================
    // （R1 Phase5：tab 切换绑定/锁控拖拽/右键颜色菜单已迁出 sentiment/sector_bar.js，壳仅保留 sector 路由）

    /** Sector tab切换事件 */
    async _onSwitchSector(sector) {
        if (sector === this.currentSector) return;
        this._disposeSectorPanel();
        this.currentSector = sector;
        localStorage.setItem(this.sectorStorageKey, sector);

        // 切换公共 Tab 状态（必须在 SectorBar.applyAllColors 之前）。
        // SectorBar 同时维护 aria-selected、tabindex 和共享 tabpanel 关系。
        if (typeof window.SectorBar !== 'undefined' && window.SectorBar.syncTabState) {
            window.SectorBar.syncTabState(sector);
        } else {
            document.querySelectorAll('#stock-detail-sector-tabs .sector-tab').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.sector === sector);
                btn.setAttribute('aria-selected', btn.dataset.sector === sector ? 'true' : 'false');
            });
        }

        // 应用颜色标签：active/非active 的颜色 + 内容区边框色（R1 Phase5 委托 SectorBar）
        if (typeof window.SectorBar !== 'undefined') window.SectorBar.applyAllColors();

        // 先展示缓存内容（如果有），避免加载闪烁。
        // ★ Filter 表（赚钱/亏钱/近期top效应等）不恢复 HTML 缓存——
        //   缓存的 HTML 字符串还原后控件（QPRadioGroup/NM dropdown）是纯 DOM、
        //   没有 JS 事件监听器 → 按钮「看得见但点不动」。
        //   FilterTablePanel 内部已有数据缓存（_ftLastData）可做到即时渲染，
        //   且控件栏只创建一次不再重建，不依赖此处缓存。
        const container = document.getElementById('sector-table-container');
        const cached = this._sectorCache[sector];
        if (container && cached && FILTER_SECTORS.indexOf(sector) < 0) {
            container.innerHTML = cached;
        } else if (FILTER_SECTORS.indexOf(sector) >= 0
            && typeof window.FilterTablePanel !== 'undefined'
            && window.FilterTablePanel.activate) {
            window.FilterTablePanel.activate(sector, this._ctx);
        }

        // 异步请求新数据。S3 规则 2：Filter 表手上有这份（交易日 / 回放 / 参数都相同）且距上次取数不到
        // 门槛 min(刷新周期, 30 秒) 就只显示缓存，下一轮主轮询再更新；其他分区照旧立即取。
        await this._loadSectorData(sector, {reuseMaxAgeMs: this._sectorReuseMaxAgeMs()});
    }

    /** 切表格小 Tab 的立即重取门槛 = min(本页刷新周期, 30 秒)（S3 规则 2）。 */
    _sectorReuseMaxAgeMs() {
        const interval = typeof this.refreshPeriod === 'function'
            ? this.refreshPeriod() : this.refreshInterval;
        return Math.min(interval > 0 ? interval : 30000, 30000);
    }

    // ==================== 图表级别 Tab / 日内强股数 zoom 控件 / 龙种表（R1 Phase6 已迁出 sentiment/charts_section.js，壳仅保留调用点） ====================

    /** 缓存当前 sector 的内容（用于切 tab 时先展示旧数据）。
     *  「我的关注」不缓存：它的内容由 JS 动态构建（watchlist 表格），缓存 HTML 会保存
     *   "实时数据暂未就绪"等瞬态，导致切回时闪现旧状态再被轮询覆盖。 */
    _saveSectorCache() {
        if (this.currentSector === '竞价强势股') return;
        if (this.currentSector === '我的关注') return;
        if (this.currentSector === '概念成分股') return;
        if (this.currentSector === '今日拉升-新') return;  // V2 panel 由 JS 动态构建，缓存 HTML 会保存瞬态
        if (this.currentSector === '内容') return;  // 内容由 SentimentContentTab 动态构建，切回时重画
        const container = document.getElementById('sector-table-container');
        if (container && this.currentSector) {
            this._sectorCache[this.currentSector] = container.innerHTML;
        }
    }

    /** 主轮询里的 sector 收尾。
     *  各 sector 表全部由前端模块自行渲染（FilterTablePanel / WatchlistPanel /
     *  ConceptSection / BiddingV2Panel），主响应不再下发任何整张表的 HTML；
     *  旧的「今日拉升」HTML 分支与「竞价封单」结构化/DataFrameViewer 回退分支
     *  已于 2026-09-26 删除，这里只做当轮内容缓存。 */
    _renderSectorContent() {
        const container = document.getElementById('sector-table-container');
        if (!container) return;
        this._saveSectorCache();
    }
    /** 切换 sector 时调用对应的渲染模块取数 */
    async _loadSectorData(sector, opts) {
        if (sector === '竞价强势股') return this._renderBidStrong();
        if (sector === '内容') {
            if (window.SentimentContentTab) await window.SentimentContentTab.render(this._ctx);
            return;
        }
        // 「我的关注」走独立渲染路径（R1 Phase2 委托 WatchlistPanel）
        if (sector === '我的关注') {
            if (typeof window.WatchlistPanel !== 'undefined') await window.WatchlistPanel.render(this._ctx);
            return;
        }
        // Filter 新表走统一渲染路径（R1 Phase3 委托 FilterTablePanel）
        if (FILTER_SECTORS.indexOf(sector) >= 0) {
            if (typeof window.FilterTablePanel !== 'undefined') await window.FilterTablePanel.render(sector, this._ctx, opts);
            return;
        }
        // 「概念成分股」走独立渲染路径（R1 Phase4 委托 ConceptSection）
        if (sector === '概念成分股') {
            if (typeof window.ConceptSection !== 'undefined') await window.ConceptSection.renderStocks(this._ctx);
            return;
        }
    }


    _bidStrongIdentity() {
        return String(this.getTradeDateParam() || '') + '::'
            + (window.QP && window.QP.replaySignature ? window.QP.replaySignature() : 'off');
    }

    /**
     * 主轮询要不要顺带刷新「竞价强势股」分区：竞价窗口内随主轮询（10 秒），窗口外 30 秒一次
     * （与竞价页同节奏，S1 第 2 条）。面板刚建、交易日或回放时点变了一律立即取。
     */
    _bidStrongPollDue() {
        const policy = window.QPRefreshPolicy;
        if (!this._bidStrongPanel || !policy || policy.isAuctionWindow()) return true;
        if (this._bidStrongPolledIdentity !== this._bidStrongIdentity()) return true;
        return policy.now() - (this._bidStrongPolledAt || 0) >= SENTIMENT_BID_STRONG_OFF_WINDOW_MS;
    }

    _renderBidStrong() {
        if (this.currentSector !== '竞价强势股' || !window.BiddingV2Panel) return;
        const tabRoot = document.getElementById('sentiment-tab');
        if (tabRoot && !tabRoot.classList.contains('active')) return;
        const container = document.getElementById('sector-table-container');
        if (!container) return;
        const wasCreated = !this._bidStrongPanel;
        if (wasCreated) {
            if (window.FilterTablePanel) window.FilterTablePanel.destroy();
            container.innerHTML = '<div id="sentiment-bid-strong"></div>';
            this._bidStrongPanel = window.BiddingV2Panel.createStrongPanel({
                containerId: 'sentiment-bid-strong', storageKey: 'sentiment-bid-strong',
            });
        }
        const ctx = {
            getTradeDate: () => this.getTradeDateParam(),
            isActive: () => this.currentSector === '竞价强势股'
                && (!tabRoot || tabRoot.classList.contains('active')),
        };
        const identity = this._bidStrongIdentity();
        const cached = this._bidStrongSnapshots && this._bidStrongSnapshots.get(identity);
        if (wasCreated && cached) this._bidStrongPanel.restoreStrongSnapshot(cached, ctx);
        this._bidStrongPolledIdentity = identity;
        this._bidStrongPolledAt = window.QPRefreshPolicy ? window.QPRefreshPolicy.now() : Date.now();
        return this._bidStrongPanel.render(ctx);
    }

    // ==================== 我的关注 Sector（R1 Phase2 已迁出 sentiment/watchlist_panel.js，壳仅保留调用点） ====================

    // ==================== Filter 新表（R1 Phase3 已迁出 sentiment/filter_table_panel.js，壳仅保留调用点） ====================

    // ==================== 概念面板/成分股/联动（R1 Phase4 已迁出 sentiment/concept_section.js，壳仅保留调用点与雷达回调转发） ====================

    // ==================== Sector 颜色标签（R1 Phase5 已迁出 sentiment/sector_bar.js，壳仅保留调用点） ====================

    /** 程序化切换 sector tab（供概念列表点击等外部调用）。 */
    switchToSector(sector) {
        if (sector === this.currentSector) {
            // 同一个 sector：如果是概念成分股且选中了不同概念，强制刷新（保留排序）
            if (sector === '概念成分股' && typeof window.ConceptSection !== 'undefined') {
                window.ConceptSection.refreshStocks(this._ctx);
            }
            return;
        }
        this._disposeSectorPanel();
        this.currentSector = sector;
        localStorage.setItem(this.sectorStorageKey, sector);
        if (typeof window.SectorBar !== 'undefined' && window.SectorBar.syncTabState) {
            window.SectorBar.syncTabState(sector);
        } else {
            document.querySelectorAll('#stock-detail-sector-tabs .sector-tab').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.sector === sector);
                btn.setAttribute('aria-selected', btn.dataset.sector === sector ? 'true' : 'false');
            });
        }
        // 先展示缓存（Filter 表跳过——原因同 _onSwitchSector 注释）
        const container = document.getElementById('sector-table-container');
        const cached = this._sectorCache[sector];
        if (container && cached && FILTER_SECTORS.indexOf(sector) < 0) {
            container.innerHTML = cached;
        } else if (FILTER_SECTORS.indexOf(sector) >= 0
            && typeof window.FilterTablePanel !== 'undefined'
            && window.FilterTablePanel.activate) {
            window.FilterTablePanel.activate(sector, this._ctx);
        }
        this._loadSectorData(sector);
    }

    destroy() {
        this._sentimentFetchSeq = (this._sentimentFetchSeq || 0) + 1;
        this._pendingChartWork = null;
        this._disposeSectorPanel();
        ['WatchlistPanel', 'ConceptSection', 'FilterTablePanel', 'SentimentContentTab'].forEach(function (name) {
            var module = window[name];
            if (module && typeof module.destroy === 'function') module.destroy();
        });
        super.destroy();
    }

}

// 导出到全局作用域
if (typeof window !== 'undefined') {
    window.SentimentTab = SentimentTab;
}
