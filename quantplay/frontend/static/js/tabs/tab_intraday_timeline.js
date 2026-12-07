/**
 * A 股「盘中解析」Tab（原名盘中时间轴，2026-10-13 改名；P0-AI解读盘面 / 盘中盘面时间轴 S3 页面 Demo，2026-10-09）。
 * 三栏（2026-11-03 用户定版面）：左边上证分时 + 标签 + 大类泳道（intraday_timeline/timeline_chart.js），同一位置另几个小 Tab 是
 * 成分股与前排龙种、今日涨停、昨日涨停，下面是所选分钟的详情（intraday_timeline/timeline_feed.js）；
 * 中栏常驻关注概念 / 所有概念 / 主线题材（intraday_timeline/timeline_watch_concepts.js，主线题材在 timeline_mainline_themes.js）与今日拉升精简表（intraday_timeline/timeline_abn_lite.js），
 * 点关注概念、所有概念或今日拉升里的昨 / 今概念，左栏切到「成分股」列这个概念的成分股（不弹窗，11-03 用户定）；
 * 左栏「成分股」（2026-11-05 用户定，由右栏挪来：点了概念后右栏的涨速榜要稳定不动）：所选概念的成分股（timeline_directions.js 的 ThemeBoard）
 * 和它下方的日内题材强度图，和前排龙种等表一样只盖住分时区；别处（中栏概念、事件流、泳道）点出成分股时自动切过来，
 * 用户的操作让成分股收起（停在「成分股」时再点同一个概念、同一行取消，点了对不上概念的行或别的分钟，换交易日）时退回切过来之前的小 Tab；
 * 点泳道左边的名字、泳道右侧的强度标记也切过来（11-05 晚用户定：题材文字都切）；点泳道色带、分时标签、事件点时不切走分时图，只换成分股内容并在小 Tab 上标出有更新；
 * 分钟走过去、演练前进等让选择自己作废时不切，停在「成分股」写一行提示。表高由工具行的「成分股高度」定（同一份本机尺寸）。
 * 右栏最上面是事件流一条宽行（2026-11-11 用户定，版面 intraday_timeline/timeline_ev_dock.js）。原来下面的「个股卡片与重点关注」表 11-11 删掉
 * （用户定：涨速跌速榜的「个股卡」列已标出值得看、重点，地方让给涨速榜）。
 * 下面一排小 Tab（intraday_timeline/timeline_right_tabs.js）：打头「涨速跌速榜」（2026-11-05 用户定，由涨速榜、跌速榜两个合成）：
 * 涨速或跌速表（intraday_timeline/timeline_speed.js，表头切方向）。原来左边一窄列「此刻在动的方向」2026-11-06 去掉（用户定：听语音、看表里归组就够）；
 * 点事件、泳道时仍按那一分钟对应的方向行（timeline_directions.js 的 buildCards，不画出来）把左栏「成分股」换成它对上的开盘啦概念的成分股，
 * 表里属于这个方向的异动股淡底标出——异动股由 intraday_timeline/timeline_stocks.js 只取数算出（原来下方的个股快照表 11-05 去掉）；
 * 分钟详情只留时刻、上证和一句话盘面；
 * 其余是从整体情绪搬来的今日涨停等筛选表；中栏与右栏下方这排小 Tab（连同面板，2026-11-09 晚用户定）吸顶在页面顶部导航下沿，
 * 右栏上块（合表与事件流）随页面滚走，面板高一屏、在块内上下滚。
 * 事件流（新的在上，当目录用；2026-11-05 用户定）竖在页面最右边一列，上沿对齐顶部市场概览一行、下沿对齐右栏上块，常驻，
 * 右上角「展开」往下展开到页面底部回看整天（版面在 intraday_timeline/timeline_ev_dock.js，内容仍由本类 _renderStream 画）。
 *   - 点图上任意位置选中一分钟；点事件点或标签同时把事件流滚到那条事件并高亮；
 *   - 点事件流里的事件（或图上的点、标签）选中它的分钟，右栏列出这条事件这一分钟的达标股（涨速榜同款表格）；
 *   - 点个股名字打开全站个股详情（分时 / 日 K）；
 *   - 点泳道色带：鼠标靠近这段行情的某条事件时吸附到它（分时图上那个点放大），点下去选中这条事件；
 *     离事件远时选中鼠标所在的那一分钟，右栏列这段行情的题材在那一分钟的达标股（看一段行情中途的变化）；
 *   - 盘中归因（intraday_timeline/timeline_attrib.js）：事件卡片下挂一句话，点「展开」看每条原因和依据；
 *   - 事件流上方两个小 Tab：事件流、未归因（当天盘中没找到原因的事件；盘后深查查出原因的标「盘后已归因」）。点未归因的卡片和点事件卡片一样。
 *   - 两种演练（调度在 intraday_timeline/timeline_drill_host.js，混入本类）：轻量演练（timeline_drill.js）回看库里已有的结果，
 *     每走一步取 /day?as_of=那一分钟（后端截到那一刻盘中能看到的内容）；实盘演练（timeline_live_drill.js，本机调试用）
 *     起后台进程逐分钟真实调模型写调试表，页面跟着最新写下的那一分钟走，并显示折合费用。两种都按实盘的样子渲染（跟随最新事件、右栏列它的个股）。
 *   - 量能与题材资金（独立链路，数据在整包的 watch 里）：主图中间的量能带（intraday_timeline/timeline_volume.js）、
 *     事件流里混排的浅灰蓝底卡片和分钟详情里的明细（intraday_timeline/timeline_watch.js）；这一天没有量能数据时都不出现。
 *   - 语音播报（intraday_timeline/timeline_voice.js）：实盘与演练各一条通道，都只读新出现的事件和归因，互不打断。
 *     实盘那条由后台通道（intraday_timeline/timeline_live_voice.js）喂：开关开着时，切到别的大 Tab、顶部交易日切到历史日期、
 *     演练或回看某一分钟时都照常播当天盘中新出现的；它和本页看当天时用的是同一个当天数据仓，卡片和语音同时出现。
 * 取数：/api/intraday_timeline/day 一次带回一天。看当天实时（不在演练）时改从当天数据仓（intraday_timeline/timeline_live_store.js）拿：
 *   第一次整包、之后只取补丁就地合并（10-23 增量下发）；只变了个股卡（stock_alerts、quiet）时局部重画（事件流、泳道个股气泡、
 *   右栏股名呼吸跟下一次涨速榜刷新），主图、泳道、成分股表不动，跟随、选中、展开不变；其余变化整页重画。
 *   看历史日期、两种演练照旧直接取整包。数据仓的接入（何时走它、局部还是整页重画）在 intraday_timeline/timeline_live_host.js，混入本类。日期跟 A 股顶部交易日走，过去的日子没有数据时隐藏三栏、显示「暂未生成」看板
 *   （可一键跳到之前最近有数据的一天）。所选日期是当前交易日、只是还没写出第一分钟（开盘前，pending）时不隐藏：三栏框架照常摆出，
 *   事件流和主图是空的，右栏各张表（潜在补涨、今日涨停等）照常取数，涨速榜开盘后自己出现；继续每分钟轮询，第一分钟写出后自动换成正常页面。
 * 盘中（最后一分钟早于 15:00）每分钟轮询一次；没手动选过分钟时跟随最新一条事件。演练时不轮询，切日期自动退出演练；
 * 切到别的大 Tab 再回来留在演练里（实盘演练的后台进程不停），刷新或关闭页面时停掉本页起的实盘演练。
 */
/**
 * 三个就近的小问号（2026-11-30 用户定：原标题行问号 28 条太杂，一眼能懂的、过时的、别处已有说明的删掉，剩下的放在它解释的东西旁边）。
 * 演练那个问号按实盘演练入口露不露出换 key（_paintDrillEntry）：线上只讲轻量演练。
 */
const ITL_HELP_LIGHT_DRILL = '<div class="qp-help-item"><span class="qp-help-key">轻量演练</span><span class="qp-help-desc">'
    + '把这一天按分钟重放一遍，每一分钟只显示当时已经有的内容。</span></div>';
const ITL_HELP = {
    'itl-help-lanes': '<div class="qp-help-title">分时标签、泳道与量能带</div><div class="qp-help-list">'
    + '<div class="qp-help-item"><span class="qp-help-key">分时标签</span><span class="qp-help-desc">标签立在事件发生的那一分钟上，从左往右就是先后；放不下时涨速榜上占得多的方向先挂，其余只在分时线上留点，鼠标移上去照样能看。酒红实心的「爆发」是同一题材当天再次爆发，浅红底的「首爆」是当天首次爆发。鼠标停在标签上，它和它的引线、分时线上对应的点会一起加重。</span></div>'
    + '<div class="qp-help-item"><span class="qp-help-key">大类泳道</span><span class="qp-help-desc">主图下方每一行是一个大类。「异动泳道」里每条色带是一段题材行情，红色在拉、绿色在砸，酒红 = 高潮（强度 15 分钟涨了 5000 以上），点色带看那一分钟的成分股和异动股；「涨停泳道」改画每只触板股，看谁先拉、谁先封、谁炸了。</span></div>'
    + '<div class="qp-help-item"><span class="qp-help-key">泳道右侧标记</span><span class="qp-help-desc">最近 15 分钟强度涨得最多（红）和跌得最多（绿）的前三个概念，点了在左栏看它的成分股。</span></div>'
    + '<div class="qp-help-item"><span class="qp-help-key">量能带</span><span class="qp-help-desc">主图中间那条柱子：最近 5 分钟的成交比平常放大还是缩小，越红放量越明显。</span></div>'
    + '</div>',
    'itl-help-events': '<div class="qp-help-title">事件流</div><div class="qp-help-list">'
    + '<div class="qp-help-item"><span class="qp-help-key">小题材共振</span><span class="qp-help-desc">小题材的核心股好几只同时拉，专门抓冰雪经济这类小方向。</span></div>'
    + '<div class="qp-help-item"><span class="qp-help-key">暗线</span><span class="qp-help-desc">名字同音、同一省份、国资这类属性相同的股一起拉。</span></div>'
    + '<div class="qp-help-item"><span class="qp-help-key">强势聚集</span><span class="qp-help-desc">涨速榜前排同一个题材扎堆；大概念里前排一起动时靠它看出来。</span></div>'
    + '<div class="qp-help-item"><span class="qp-help-key">大市值拉升</span><span class="qp-help-desc">千亿市值的大票成批一起拉，比如银行、券商一起动。</span></div>'
    + '<div class="qp-help-item"><span class="qp-help-key">开盘主攻</span><span class="qp-help-desc">09:31～09:45 指出市场在打哪个方向，只指方向，不是买点。</span></div>'
    + '<div class="qp-help-item"><span class="qp-help-key">盘中归因</span><span class="qp-help-desc">事件出来两分钟左右，模型给出可能的原因，挂在卡片下面，点「展开」看依据。</span></div>'
    + '<div class="qp-help-item"><span class="qp-help-key">未归因</span><span class="qp-help-desc">当天盘中还没找到原因的事件；盘后深查查出原因的标「盘后已归因」，小 Tab 上的数字只算还没归因的。</span></div>'
    + '</div>',
    'itl-help-drill-light': '<div class="qp-help-title">演练</div><div class="qp-help-list">' + ITL_HELP_LIGHT_DRILL + '</div>',
    'itl-help-drill': '<div class="qp-help-title">演练</div><div class="qp-help-list">' + ITL_HELP_LIGHT_DRILL
    + '<div class="qp-help-item"><span class="qp-help-key">实盘演练</span><span class="qp-help-desc">本机调试用：后台按分钟真实调用模型把这一天重跑一遍，像实盘一样跟着看，会花 Token。</span></div>'
    + '</div>',
};

/** 整包的内容版本：当天实时按数据仓的纪元.版本，没有时按服务端内容版本号。 */
function itlSig(data) {
    const live = data && data.live;
    if (live && live.epoch != null && live.rev != null) return `live:${live.epoch}.${live.rev}`;
    return (data && data._meta && data._meta.content_version) || null;
}

// 左栏小 Tab 记在本机浏览器里
const ITL_MAIN_VIEW_KEY = 'itl-main-view';
// 表格里的概念名有时带家数（「机器人概念[61]」）：按名字查开盘啦概念前去掉
const itlConceptName = (name) => String(name || '').replace(/\s*[\[［]\d+[\]］]\s*$/, '').trim();

// 主图尺寸：宽度作用在整个中间栏（主图与叠在主图里的分钟总概括一起变宽），高度只改分时区；m 是左栏「成分股」表的高度
// （2026-11-05，停在「成分股」时顶替分时高度那组按钮，约 20 像素一行）。记在本机浏览器里。
const ITL_SIZE_KEY = 'itl-main-size';
const ITL_SIZE = {
    w: {def: 1200, step: 120, min: 840, max: 1920},
    h: {def: 400, step: 50, min: 250, max: 800},
    m: {def: 560, step: 80, min: 320, max: 1600},
};
const ITL_SIZE_KEYS = ['w', 'h', 'm'];
const itlDefaultSize = () => ({w: ITL_SIZE.w.def, h: ITL_SIZE.h.def, m: ITL_SIZE.m.def});
// 顶部三块摘要最多多久刷一次（本页整包轮询 5 秒，三块不跟着刷）
const MARKET_REF_MS = 15000;

class IntradayTimelineTab extends BaseTab {
    constructor() {
        // 当天每 5 秒同步一次数据仓（只取增量补丁，每次约 10 毫秒、几 KB；2026-11-02 网站性能第二轮由 15 秒缩短，
        // 新一分钟写出后最多晚 5 秒出现）；A股休市时至少 60 秒一次（marketHours: 'cn'）。内容没变不重画，见 render
        super('IntradayTimeline', {refreshInterval: 5000, apiUrl: '/api/intraday_timeline/day', marketHours: 'cn'});
        this.data = null;
        this.selected = null;
        this.focusKey = null;
        this.follow = true;
        this.attrOpen = {};       // 展开了详情的归因（键 = 触发事件的 分钟#序号）；轮询重绘不丢，换交易日清空
        this.focusBand = null;   // 点色带上没有事件的位置时，记下那段行情的 id（分时图继续标出这段行情）
        this.sideTab = 'stream';  // 事件流上方的小 Tab：stream 事件流 / open 未归因
        this.cardPick = null;     // 选中的方向行 {minute, id}（点事件、泳道时选中，页面上不画）；换分钟、点事件、回到实时时清掉
        this.theme = null;        // 题材成分股表（左栏「成分股」小 Tab；点事件、泳道，或点中栏关注概念 / 所有概念 / 今日拉升里的概念后列出）
        this.catDock = null;      // 成分股表左边的题材催化卡（timeline_catalysts.js 的 Dock）
        this.conceptPick = null;  // 上方题材成分股表列的题材（不是卡片行时）：点泳道名字、泳道某一分钟、中栏关注 / 所有概念 / 今日拉升的昨 / 今概念得来
                                  // （中栏 11-03 用户定，见 _pickConcept），另带 codes（几个开盘啦概念）、head（点中的泳道名字）、themeId（题材库题材）；
                                  // 换交易日、点事件或泳道、点「返回涨速榜」时清掉。点左右栏表格里的概念同样进这里（11-05 用户定，原为打开个股弹窗）
                                  // 点中栏主线题材的一行得来的带 fromMain、mainline（主线题材编号）和 codes（同名开盘啦概念，没有为空）
        this._mainlineWant = null;   // 用户亲手点的那条主线题材：换交易日时一直跟着它（_fitMainPick）
        this._mlRows = null;         // 中栏主线题材表最近一份 {date: 交易日参数, rows}：成分股表据此给「近期活跃股」小 Tab
        this._laneSeq = 0;        // 点泳道要先问成分股来源（异步）：只认最后一次点击
        this._sources = {};       // 泳道名字的成分股来源缓存（交易日|是否大类|名字）
        this.themeFresh = false;  // 用户刚点选卡片或概念：下一次打开成分股表回到封单排序
        this._themeUserAct = false;   // 这次同步右栏是用户操作引起的（点选、换交易日）：成分股因此收起时右栏退回涨速榜或跌速榜
        this.mainView = 'trend';  // 左栏小 Tab：trend 盘面题材走势 / members 成分股 / dragons、today_zt、prev_zt_perform 三张表（重点关注 11-05 挪到右栏上块）
        this.leftTabs = null;     // 左栏小 Tab（和右栏同一个控制器，timeline_right_tabs.js）
        this.coverWidth = 0;      // 左栏停在表上时表的宽度：比主图宽时左栏跟着加宽（_applySize）
        this.conceptTrend = null;  // 左栏「成分股」表下方的日内题材强度图
        this.watchConcepts = null;
        this.indexAt = {};
        this.chart = null;
        this.stocks = null;
        this.speed = null;
        this.breadth = null;   // 右栏的涨跌分布条（timeline_speed_breadth.js）
        this.rightTabs = null;    // 右栏小 Tab（涨速榜 / 跌速榜 / 成分股 + 整体情绪搬来的筛选表）
        this.abnLite = null;      // 中栏下方常驻的今日拉升精简表（timeline_abn_lite.js，11-03）
        this._tabActive = false;  // 本大 Tab 是否在前台（startAutoRefresh / stopAutoRefresh 之间）
        // 实盘语音（播放器 / 当天数据仓 / 后台通道）在首屏由 timeline_voice_boot.js 建好并登记
        // 语音总线：本页改成按需加载后，这条后台通道不能跟着晚到（刷新后停在别的 Tab 也要播）。
        const voiceBoot = window.IntradayTimelineVoiceBoot || null;
        this.voice = voiceBoot && voiceBoot.voice ? voiceBoot.voice
            : (window.IntradayTimelineVoice ? new window.IntradayTimelineVoice.Announcer() : null);
        // 当天数据仓（一页一个）：本页看当天实时时从它拿（整包 + 补丁），后台语音也订它
        this.liveStore = voiceBoot && voiceBoot.store ? voiceBoot.store
            : (window.IntradayTimelineLiveStore && window.IntradayTimelinePatch && window.IntradayTimelineLiveHost
                ? window.IntradayTimelineLiveStore.shared() : null);
        this._storeSeq = null;        // 页面手上画的是数据仓第几版（null = 手上不是数据仓的内容，如历史日、演练）
        this._storePending = null;    // 上次画完之后数据仓又变了哪些段 {full, changed:Set}
        if (this.liveStore && this._onStore) {
            this._offStore = this.liveStore.subscribe((snap) => this._onStore(snap), {active: () => this._wantsStore()});
        }
        // 实盘语音的后台通道：和本 Tab 在不在前台、顶部交易日、演练都无关，开关开着就从数据仓拿当天的并播报
        this.liveVoice = voiceBoot && voiceBoot.liveFeed ? voiceBoot.liveFeed
            : (this.voice && window.IntradayTimelineLiveVoice && this.liveStore
                ? new window.IntradayTimelineLiveVoice.LiveFeed(this.voice, this.liveStore) : null);
        // 语音开关登记到全站语音总线（10-15）：开关与个股、盘面三档都在左下角通知中心右栏（2026-11-30 标题行的按钮与「播报设置」删掉）。
        // 首屏启动器已经登记过、共用的也是同一批实例时不再登记，避免通知中心出现两个同名开关。
        if (this.voice && window.QPVoiceBus && !(voiceBoot && voiceBoot.voice)) {
            const V = window.IntradayTimelineVoice;
            window.QPVoiceBus.register('itl', {label: 'A股盯盘', isOn: () => this.voice.prefs.on, setOn: (on) => this._setVoice(on),
                                               unlock: () => this.voice.unlock(), replay: () => this.voice.replayBlocked(),
                                               settings: V.busSettings(this.voice), note: V.SETTINGS_NOTE});
        }
        this._pendingLocate = null;
        this.drill = null;
        this.liveBar = null;
        this.drilling = false;
        this.drillMode = null;    // light 轻量演练 / live 实盘演练
        this._drillSeq = 0;
        this._announce = false;   // 下一次渲染是否播报新出现的事件（演练的自动前进）
        this.size = this._loadSize();
        this.root = document.getElementById('content-container-IntradayTimeline');
        if (this.root) {
            this.root.addEventListener('click', (event) => this._onClick(event));
            this.root.addEventListener('keydown', (event) => {
                if ((event.key === 'Enter' || event.key === ' ')
                        && event.target.closest('.itl-ev')
                        && !event.target.closest('button')) {
                    event.preventDefault();
                    this._onClick(event);
                }
            });
            this._bindHelp(this.root);
            const chartHost = this.root.querySelector('.itl-chart');
            if (chartHost && window.IntradayTimelineChart) {
                this.chart = new window.IntradayTimelineChart.TimelineChart(chartHost, (t, key, band) => this._pick(t, key, 'chart', band), {
                    onLane: (hit) => this._pickLane(hit),
                    onLaneHead: (hit) => this._pickLaneHead(hit),
                    onZtPick: (hit) => { if (this._ztPick) this._ztPick(hit); },
                    // 泳道右侧的强度急变标记：点了同点中栏概念，左栏切到成分股列它（11-05 晚用户定，再点收起）；中栏「所有概念」滚到这一行（11-04 用户定）
                    onCoverWidth: (w) => { this.coverWidth = w; this._applySize(); },
                    // 先定位再选（同点「当前拉升」方片）：再点同一个收起时，选择清掉那一刻中栏滚回定位前，不会紧接着又被定位滚回这一行
                    onMover: (m) => {
                        if (this.watchConcepts) this.watchConcepts.reveal(m.code);
                        this._pickConcept({code: m.code, name: m.name, level: 'L1'});
                    },
                });
            }
            if (this._ztInit) this._ztInit();   // 主图泳道的「异动泳道 / 涨停泳道」切换（timeline_zt_host.js）
            const speedHost = this.root.querySelector('.itl-speed:not(.itl-theme)');
            // 涨速跌速榜的尺寸齿轮（11-05；11-06 方向卡片去掉后挂在表头工具区最右边）：表的宽高，存本机；先建好，表头第一次画就带上齿轮
            const rwatch = this.root.querySelector('.itl-rwatch');
            if (rwatch && window.IntradayTimelineWatchSize) this.watchSize = new window.IntradayTimelineWatchSize.WatchSize(rwatch);
            // 涨跌分布条（11-19 用户定）：事件流和小 Tab 之间的独立一块，自己取数；点哪一行切到涨速跌速榜的那个方向
            const breadthHost = this.root.querySelector('.itl-breadthbar');
            if (breadthHost && window.IntradayTimelineSpeedBreadth) {
                this.breadth = new window.IntradayTimelineSpeedBreadth.Breadth(breadthHost, {onPick: (dir) => {
                    this._showWatch();
                    if (this.speed) this.speed.setDirection(dir);
                    this._syncBreadthView();
                }});
            }
            if (speedHost && window.IntradayTimelineSpeed) this.speed = new window.IntradayTimelineSpeed.SpeedBoard(speedHost, {
                headExtra: () => (window.IntradayTimelineWatchSize && this.watchSize ? window.IntradayTimelineWatchSize.gearHtml() : ''),
                onHead: () => { if (this.watchSize) this.watchSize.syncGear(); this._syncBreadthView(); },   // 表头重画 = 窗口或方向可能变了
            });
            this._syncBreadthView();
            // 方向一行的异动股（11-05 右栏去掉个股快照表）：只取数，在涨速跌速表里淡底标出；拿到的不是这一次的查询时不标
            if (window.IntradayTimelineStocks) {
                this.stocks = new window.IntradayTimelineStocks.StockList(document.createElement('div'), {
                    headless: true,
                    onPayload: (payload, query) => {
                        this._marksSrc = payload ? {payload, query} : null;
                        this._applyMarks();
                    },
                });
            }
            const themeHost = this.root.querySelector('.itl-theme');
            // 成分股表只在左栏停在「成分股」时跟行情推送重取（切走后不在后台刷）
            if (themeHost && window.IntradayTimelineDirections) this.theme = new window.IntradayTimelineDirections.ThemeBoard(themeHost, {
                isActive: () => !!this._tabActive && this._membersOn(), catalyst: () => this.catDock,
            });
            // 左栏「成分股」里点标题后面的「催」按钮，成分股右边（盖在中栏上）展开题材催化卡
            const membersPanel = this.root.querySelector('.itl-mmembers');
            if (membersPanel && window.IntradayTimelineCatalysts) this.catDock = new window.IntradayTimelineCatalysts.Dock(membersPanel);
            // 题材催化到了（第一次取、盘中每分钟重取）：主图泳道的「催」跟着重画
            window.document.addEventListener('itl:catalysts', () => {
                if (!this.data || !this.data.available) return;
                if (this.chart) this.chart.refreshCatalysts();
            });
            const trendPanel = this.root.querySelector('.itl-ctrend');
            if (trendPanel && window.IntradayTimelineConceptTrend) {
                this.conceptTrend = new window.IntradayTimelineConceptTrend.TrendPanel(trendPanel);
            }
            const wcHost = this.root.querySelector('.itl-wc');
            if (wcHost && window.IntradayTimelineWatchConcepts) {
                this.watchConcepts = new window.IntradayTimelineWatchConcepts.WatchPanel(wcHost, {
                    onPick: (c) => this._pickConcept(c),
                    // 强度 15 分钟变化涨跌前三（和「所有概念」同一份、同一刻）画到泳道右侧；顶部交易日已经换了的旧一份不画
                    onMovers: (m) => { if (this.chart && m.tradeDate === this.getTradeDateParam()) this.chart.setMovers(m); },
                    onMainlineRows: (tradeDate, rows, day) => this._onMainlineRows(tradeDate, rows, day),
                });
            }
            const mainHost = this.root.querySelector('.itl__main');
            if (mainHost && window.IntradayTimelineRightTabs) {
                this.leftTabs = new window.IntradayTimelineRightTabs.RightTabs(mainHost, {
                    homeIds: ['trend', 'members', 'ai_read', 'auction_minute'], homePanel: 'trend', activeKey: ITL_MAIN_VIEW_KEY,
                    barSelector: '.itl-mtabs', tabAttr: 'data-itl-mtab', panelAttr: 'data-itl-mpanel',
                    ftIdPrefix: 'itl-lft-', dragonsIdPrefix: 'itl-ldv',
                    // 小 Tab 可锁定后拖动调顺序（2026-11-20 用户定），与右栏各存一份
                    orderKey: 'itl-left-tab-order', label: '左栏', receiptPane: 'left',
                    getTradeDate: () => this.getTradeDateParam(),
                    onChange: (id) => this._setMainView(id),
                });
                // 成分股的选择不跨刷新记：上次停在「成分股」时回到盘面题材走势，免得一打开是空表
                if (this.leftTabs.active === 'members') this.leftTabs.select('trend');
                this.mainView = this.leftTabs.active;
            }
            // 左栏「竞价最后一分钟」（2026-11-27）：09:24～09:25 三项增量前 30，显隐与跟日期由本页管（_syncAuctionMinute）
            const aminHost = this.root.querySelector('.itl-mamin');
            if (aminHost && window.IntradayTimelineAuctionMinute) this.auctionMinute = new window.IntradayTimelineAuctionMinute.Board(aminHost);
            this._syncAuctionRead();
            this._syncAuctionMinute();
            this._applyCover();
            const abnHost = this.root.querySelector('.itl-abn');
            if (abnHost && window.IntradayTimelineAbnLite) {
                this.abnLite = new window.IntradayTimelineAbnLite.AbnLite(abnHost, {getTradeDate: () => this.getTradeDateParam()});
            }
            const rightHost = this.root.querySelector('.itl__right');
            if (rightHost && window.IntradayTimelineRightTabs) {
                this.rightTabs = new window.IntradayTimelineRightTabs.RightTabs(rightHost, {
                    receiptPane: 'right',   // 重点表格记上屏回执（盯盘表格实时性，timeline_receipt.js）
                    getTradeDate: () => this.getTradeDateParam(),
                    onChange: () => this._onRightTab(),
                });
                // 竞价题材成分股的选择不跨刷新记：同左栏「成分股」，免得一打开是空表
                const homeTab = window.IntradayTimelineRightTabs;
                if (this.rightTabs.active === homeTab.AUCTION_MEMBERS) this.rightTabs.select(homeTab.WATCH);
                // 面板里的标题、工具栏和表头吸住、只滚表体（11-09 晚用户定），见 timeline_rpanel_stick.js
                if (window.IntradayTimelineRpanelStick) this.rpanelStick = window.IntradayTimelineRpanelStick.create(rightHost.querySelector('.itl-rpanels'));
                this._onRightTab();
            }
            const drillHost = this.root.querySelector('.itl-drill');
            if (drillHost && window.IntradayTimelineDrill) {
                this.drill = new window.IntradayTimelineDrill.DrillBar(drillHost, {
                    onSeek: (t, reason) => this._drillTo(t, reason),
                    // 开始/恢复是一次点击：顺带解锁语音播放（定时器里的播报要先在点击里解锁才放得出来）
                    onPlay: () => { this.follow = true; if (this.voice) this.voice.unlock(); },
                    // 点暂停：演练排着的、正在读的播报都不要了（实盘那条通道照常）
                    onPause: () => { if (this.voice) this.voice.drill.silence(); },
                    onExit: () => this._exitDrill(true),
                });
            }
            const liveHost = this.root.querySelector('.itl-livedrill');
            if (liveHost && window.IntradayTimelineLiveDrill) {
                this.liveBar = new window.IntradayTimelineLiveDrill.LiveDrillBar(liveHost, {
                    onStart: (start, pace) => this._liveStart(start, pace),
                    onStop: () => this._liveStop(),
                    onExit: () => this._exitDrill(true),
                    onSeek: (t) => this._liveSeek(t),
                });
            }
            // 播报字幕条（2026-11-23）：事件流小 Tab 右边显示正在念的那句，名字可点（timeline_caption.js）
            const capHost = this.root.querySelector('[data-itl-caption]');
            if (capHost && window.IntradayTimelineCaption) {
                this.caption = new window.IntradayTimelineCaption.Caption(capHost, {
                    names: () => this._captionNames(), onSpeak: () => this._warmCaptionNames()});
            }
            if (this.voice) this.voice.onState = (state, text, item) => this._paintVoiceNow(state, text, item);
            // 推送门铃（10-16 盘中解析提速）：实盘进程写完一分钟、出一条快讯、出一张个股卡就推一次。看当天实时时门铃归数据仓
            // （它同步完通知本页），这里只管数据仓用不上时（没有实时权限等）直接取整包；5 秒轮询照跑，是推送断了时的兜底
            if (window.QP && window.QP.stream) {
                this._offBell = window.QP.stream.subscribe({onReport: (payload) => this._onBell(payload)});
            }
            this._paintVoice();
            this._applySize();
            // 「情」「简」开关（四个页面共用，mood_ref_switch.js）：先按记住的状态画好，免得首屏先闪出三块空卡片
            if (window.MoodRefSwitch) {
                window.MoodRefSwitch.apply(this.root);
                this._offMoodRef = window.MoodRefSwitch.onChange(() => this._onMoodRefChange());
            }
            // 事件流（11-11 用户定）：右栏最上面一条宽行，卡片并排两列，可展开到页面底部
            const evDockHost = this.root.querySelector('.itl-evdock');
            if (evDockHost && window.IntradayTimelineEvDock) this.evDock = new window.IntradayTimelineEvDock.EvDock(evDockHost);
            this._onWindowResize = () => this._syncSticky();
            window.addEventListener('resize', this._onWindowResize);
            // 刷新或关闭页面：beforeunload 走 destroy；pagehide 再兜一次（移动端、往返缓存只发 pagehide）
            this._onPageHide = () => this._liveRelease();
            window.addEventListener('pagehide', this._onPageHide);
            // 竞价快照回溯开关或时点一变：各个股表在「回溯时点」与「点选过的分钟」之间切换（_tableAsOf），点概念得来的成分股表跟着换时点
            this._onReplay = () => {
                if (!this.data) return;
                this._syncTableAsOf();
                if (this.theme) this._applyTheme(this._pickedCard());
            };
            window.addEventListener('qp:replay-change', this._onReplay);
        }
    }

    /**
     * 看当天实时：叫数据仓同步（整包或补丁），同步完由 _consumeStore 按变了哪些段整页重画或局部重画，这里返回 NOT_MODIFIED 让 render 跳过。
     * 其余（历史日、数据仓用不上）：直接取整包，带 ETag——手上的整包正是这个地址上次取回的（且不是演练的包）才带，
     * 服务端内容没变回 304，fetchJson 返回 NOT_MODIFIED，render 直接跳过。
     */
    async fetchData() {
        this._prefetchDayPanels();
        if (this._usesStore && this._usesStore()) {
            await this.liveStore.sync({page: true});
            this._consumeStore();
            return window.QP.NOT_MODIFIED;
        }
        const url = this.buildApiUrl();
        // 页面上画的正是这个地址上次取回的那一包才带 ETag。看实时时整包换成数据仓的、地址记录却还在，切回这个日期带 ETag
        // 得 304、render 跳过，整页停在今天（10-23 起，2026-12-02 修）；所以按「画着的是不是那一包」判断，不只比地址
        const reuse = !!(this.data && !this.data.drill && this.data === this._dayData && this._dayUrl === url);
        const data = await window.QP.fetchJson(url, {metrics: true, etag: reuse});
        if (data !== window.QP.NOT_MODIFIED) {
            this._dayUrl = url;
            this._dayData = data;
            // 服务端认出这是当天（顶部选的是今天的具体日期也算）：记下，下一次起走数据仓
            if (data && data.live && !data.drill && data.requested_date) this._liveDay = data.requested_date;
        }
        return data;
    }

    /** 整包的内容版本（render 与数据仓接入共用）：当天实时按数据仓的纪元.版本，没有时按服务端内容版本号。 */
    _sigOf(data) {
        return itlSig(data);
    }

    /** 盘中实时：所选日期就是数据日期、最后一分钟早于 15:00、且不在演练。 */
    _isLive(data) {
        const s = data && data.summary;
        return !!(data && data.available && !data.drill && data.requested_date === data.trade_date
            && s && s.last_minute && s.last_minute < '15:00:00');
    }

    shouldAutoRefresh() {
        return !this.drilling && (this._isLive(this.data) || !!(this.data && this.data.pending));
    }

    /** 盘中门铃连着时，新一分钟、快讯、个股卡由推送立刻送到（数据仓或 _onBell），5 秒轮询只是兜底（顶栏写「实时推送」）。 */
    isPushBacked() {
        const stream = window.QP && window.QP.stream;
        return !!(stream && typeof stream.reportsLive === 'function' && stream.reportsLive());
    }

    /**
     * 演练中回到本 Tab（或同一交易日手动刷新）：留在演练里，不取整天——整天的包没有演练标记，render 会当成切了日期退出演练、
     * 停掉实盘演练的后台进程。顶部交易日变了才走正常加载（切日期退出演练）。
     */
    load(showLoadingState = null) {
        if (this.drilling && this.getTradeDateParam() === this._drillParam) {
            if (this.chart) this.chart.resize();   // 隐藏期间窗口尺寸可能变过
            return Promise.resolve(true);
        }
        // 顶部交易日在上一次取数途中又变了（连点前一天、拖日期条）：基类会把途中的新请求并进上一次，取回来的是旧日期，
        // 页面就停在旧日期、顶部却是新日期（10-15 用户遇到 10-13 演练里冒出 10-12、10-14 的数据）。等上一次回来再按新日期取一次。
        const param = this.getTradeDateParam();
        if (this._loadPromise && this._loadingParam !== param) {
            const again = () => this.load(showLoadingState);
            return this._loadPromise.then(again, again);
        }
        this._loadingParam = param;
        this._maybeRenderMarketRef(param);
        return super.load(showLoadingState);
    }

    /**
     * 顶部三块不跟 5 秒的整包轮询一起刷（2026-11-02 网站性能第二轮：本页 15 → 5 秒是为了事件流更快，三块摘要用不着）：
     * 距上次刷新不到 15 秒跳过，换了顶部交易日立即刷。
     */
    _maybeRenderMarketRef(param) {
        const policy = window.QPRefreshPolicy;
        const now = policy ? policy.now() : Date.now();
        if (param === this._marketRefParam && now - (this._marketRefAt || 0) < MARKET_REF_MS) return;
        this._marketRefParam = param;
        this._marketRefAt = now;
        this._renderMarketRef();
    }

    /**
     * 顶部市场概览（2026-10-22）：整体情绪页首行三块的副本（整体情绪指标、全市场涨跌分布、涨跌停与炸板），整体情绪页照常保留自己那份。
     * 跟顶部交易日走，随本页取数一起刷新，最多 15 秒一次（_maybeRenderMarketRef）；三块各自去重在途请求，ETF 带 ETag。
     */
    _renderMarketRef() {
        const ref = this.root && this.root.querySelector('.itl-market-ref');
        if (!ref) return;
        if (window.MoodRefSwitch && !window.MoodRefSwitch.isOpen()) return;   // 「情」收起时不取数，展开时立即补一次（简版时两张图由面板自己不取）
        if (!this.refMood && window.MoodSummaryPanel && window.MoodSummaryPanel.create) {
            this.refMood = window.MoodSummaryPanel.create({
                getContainer: () => document.getElementById('itl-mood-summary'),
                daysKey: 'mood-summary-days-itl', trackKey: 'mood-summary-itl',
                getReplayMinute: () => this._tableAsOf(),   // 轻量演练：目标日那一行是那一分钟的值
            });
        }
        if (!this.refOverview && window.MarketOverviewPanel && window.MarketOverviewPanel.mount) {
            this.refOverview = window.MarketOverviewPanel.mount(ref);
        }
        // 轻量演练里两张时间轴图只画到那一分钟
        const ctx = {getTradeDate: () => this.getTradeDateParam(), getReplayMinute: () => this._tableAsOf()};
        // 画好后回看条重新对齐一次：停在某一分钟时标题多了那一分钟，「5天」下拉会右移（12-02）
        if (this.refMood) {
            this.refMood.render(ctx).then(() => this._paintHistoryToast())
                .catch((e) => console.error('[A股盯盘·整体情绪指标] 渲染失败:', e));
        }
        if (this.refOverview) this.refOverview.render(ctx);
    }

    /**
     * 「情」「简」开关变了（2026-11-29，四个页面共用，可能是在别的页面点的）：这一行变高变矮，吸顶两栏要重量；在前台就立即补取一次
     * （收起、简版期间没取的块）。不在前台时只清掉节流，切回来 load 时就取。
     */
    _onMoodRefChange() {
        this._marketRefAt = 0;
        if (!this._tabActive) return;
        this._syncSticky();
        this._renderMarketRef();
    }

    startAutoRefresh() {
        super.startAutoRefresh();
        this._tabActive = true;
        this._syncSticky();   // 隐藏期间渲染过的话吸顶高度没量（主图宽度由它自己的 ResizeObserver 补画）
        // 各面板切回来按 S3 规则 2（utils/qp_panel_freshness.js）：不到门槛 min(周期, 30 秒) 直接显示、超过立即取。
        // 全市场量能图自己按 10 秒取（主图只在整包有新内容时重画，不能只靠它带着取）
        this._turnoverPoll(true);
        this._readReview();   // 在股指盯盘停到了某一分钟（或回到了实时）：本页跟过去
        this._paintHistoryToast();
        this._syncSpeedActive();
        this._syncConceptViews();
        if (this.rightTabs) this.rightTabs.setVisible(true);
        if (this.leftTabs) this.leftTabs.setVisible(true);
        this._syncAuctionRead();
        this._syncAuctionMinute();
        if (this.abnLite) this.abnLite.setVisible(true);
        if (this.theme) this.theme.resume();
        this._drillBack();
    }

    stopAutoRefresh() {
        super.stopAutoRefresh();
        this._tabActive = false;
        this._turnoverPoll(false);
        this._paintHistoryToast();   // 切走本大 Tab 时收起
        this._syncSpeedActive();
        this._syncConceptViews();
        if (this.rightTabs) this.rightTabs.setVisible(false);
        if (this.leftTabs) this.leftTabs.setVisible(false);
        if (this.abnLite) this.abnLite.setVisible(false);
        if (this.auctionMinute) this.auctionMinute.hide();
        if (this.drill && this.drill.playing) this.drill.pause();   // 切走 Tab 时轻量演练停在原地
        this._drillAway();   // 实盘演练只停页面轮询，后台进程照跑
    }

    /**
     * 盘中解析的门铃：是当天的、本 Tab 在前台、不在演练、页面在等实时数据（盘中或开盘前）时立刻取一次。
     * 走数据仓时门铃归它（同步完通知本页），这里不重复取。
     */
    _onBell(payload) {
        if (!payload || payload.report !== 'market_read' || !this._tabActive || this.drilling || window.document.hidden) return;
        if (this._usesStore && this._usesStore()) return;
        const live = this.data && (this._isLive(this.data) || this.data.pending);
        if (!live || (this.data.requested_date && payload.trade_date !== this.data.requested_date)) return;
        this.load(false);
    }

    /** 全市场量能的 10 秒轮询（按上次取数对齐；不在盘中、演练、后台标签页时这一轮跳过，见 _refreshTurnover）。 */
    _turnoverPoll(on) {
        const fresh = this.chart && this.chart.turnover && this.chart.turnover.fresh;
        if (fresh && on) fresh.arm(() => this._refreshTurnover());
        else if (fresh) fresh.disarm();
    }

    _refreshTurnover() {
        const live = !!this.data && (this._isLive(this.data) || !!this.data.pending);
        const turnover = this.chart && this.chart.turnover;
        if (live && !this.drilling && !window.document.hidden && turnover && turnover.refresh) turnover.refresh();
    }

    /** 涨速榜只在本大 Tab 在前台、右栏停在「涨速榜」或「跌速榜」时轮询。 */
    _syncSpeedActive() {
        const view = this._upperView();
        if (this.speed) this.speed.setActive(this._tabActive && (view === 'up' || view === 'down'));
        // 涨跌分布条不看右栏停在哪个小 Tab：本大 Tab 在前台就取数
        if (this.breadth) this.breadth.setActive(!!this._tabActive);
        this._syncBreadthView();
    }

    /** 涨跌分布条跟着涨速跌速榜的窗口（1 / 5 分钟）；榜单此刻显示哪个方向，那一行的合计数带下划线（右栏停在别的小 Tab 时都不带）。 */
    _syncBreadthView() {
        if (!this.breadth || !this.speed) return;
        this.breadth.setWindow(this.speed.prefs.windowMinutes);
        this.breadth.setDirection(this._upperView());
    }

    /** 用户点卡片、主图、方向或题材段要在右栏列个股：右栏停在别的小 Tab 时切回上次的涨速榜或跌速榜（成分股在左栏，由 _applyTheme 另管）。 */
    _showWatch() {
        if (this.rightTabs && !this.rightTabs.isWatch()) this.rightTabs.select(this._speedTabId());
    }

    /** 右栏显示的是哪张表：up 涨速 / down 跌速（11-05 合成一个「涨速跌速榜」，方向在表头，按涨速榜本机记着的）；
     *  右栏停在别的小 Tab 时为 null。没有右栏小 Tab 时按涨速榜。 */
    _upperView() {
        const RT = window.IntradayTimelineRightTabs;
        const dir = this.speed && this.speed.prefs.direction === 'down' ? 'down' : 'up';
        if (!this.rightTabs || !RT) return dir;
        return this.rightTabs.active === RT.WATCH ? dir : null;
    }

    /** 左栏是不是停在「成分股」（2026-11-05 由右栏挪来）。 */
    _membersOn() {
        return this.mainView === 'members';
    }

    /** 涨速跌速榜的小 Tab（11-05 起只有一个，方向在表头）。 */
    _speedTabId() {
        return window.IntradayTimelineRightTabs.WATCH;
    }

    /**
     * 点出了成分股：左栏切到「成分股」（收起时退回切过来之前的小 Tab）。fromChart：点击来自左栏分时图本身（泳道色带、标签、事件点）
     * ——不把分时图切走，只在「成分股」小 Tab 上标出有更新，用户自己点过去看（2026-11-05 主控定；泳道名字与右侧强度标记当晚改为切过来）。
     */
    _showMembers(fromChart) {
        if (!this.leftTabs || this._membersOn()) return;
        if (fromChart) { this._markMembers(true); return; }
        this.leftTabs.select('members');
    }

    /** 成分股收起（用户的操作让它没有概念可列）：停在「成分股」时退回切过来之前的小 Tab。 */
    _hideMembers() {
        if (this.leftTabs && this._membersOn()) this.leftTabs.select(this._preMembersView || 'trend');
    }

    /** 「成分股」小 Tab 上的更新标记（成分股换了内容、用户还没切过去看）。 */
    _markMembers(on) {
        const tab = this.root && this.root.querySelector('[data-itl-mtab="members"]');
        if (tab) tab.classList.toggle('has-update', !!on);
    }

    /** 右栏换了小 Tab：开关涨速跌速榜的轮询（方向由表头自己管，11-05）。 */
    _onRightTab() {
        this._syncBreadthView();
        this._paintTheme();
        if (this.rpanelStick) this.rpanelStick.sync();   // 切过来的面板重排吸住的标题、工具栏与表头
    }

    _defaultMinute(data) {
        const events = data.events || [];
        if (events.length) return events[events.length - 1].minute_point;
        const minutes = data.minutes || [];
        return minutes.length ? minutes[minutes.length - 1].minute_point : null;
    }

    render(data) {
        if (window.QP && data === window.QP.NOT_MODIFIED) return;   // 服务端回 304：整包没变
        // 换了一包、又不是数据仓给的（历史日、演练、直接取的整包）：手上不再是数据仓的内容
        if (!this._fromStore && data !== this.data) this._storeSeq = null;
        // 兜底：取回的包内容版本和手上的一样（如刚从别的日期切回来）时也不重画，免得整页重排、打断悬停与展开。
        // 内容版本：当天实时按数据仓的纪元.版本，其余按服务端的内容版本号（itlSig）。交互里拿现有整包重画（同一个对象）和演练的包不走这条
        if (data && data !== this.data && !data.drill && !this.drilling) {
            const sig = itlSig(data);
            if (sig && sig === this._lastSig && this.data && this.data.trade_date === data.trade_date) {
                if (data === this._dayData) this._dayData = this.data;   // 画着的和这个地址的内容一样：下一轮照样带 ETag
                return;
            }
            this._lastSig = sig;
        } else if (data && data.drill) {
            this._lastSig = null;
        }
        // 演练中收到整天的包（切了日期或手动刷新）：退出演练，按普通方式显示
        if (this.drilling && data && !data.drill) this._exitDrill(false);
        const sameDay = this.data && data && this.data.trade_date === data.trade_date;
        this.data = data || {};
        if (!sameDay) {
            this.follow = true;
            this.focusKey = null;
            this.focusBand = null;
            this.attrOpen = {};
            this.cardPick = null;
            // 选着中栏「主线题材」的一条时换交易日不收起（2026-11-06 用户定：连续几天看同一条题材）：先按用户选的那条列，
            // 新的一天主线题材表到了再核对（_fitMainPick：表可能比整包先到，这里先核一次，晚到的由 _onMainlineRows 核），
            // 那天没有这条时有同名开盘啦概念就接着列它，没有就临时选当天第一条，切回有它的日子再换回来
            const keepMain = this.conceptPick && this.conceptPick.fromMain && this._mainlineWant ? this._mainlineWant : null;
            this.conceptPick = keepMain ? Object.assign({}, keepMain) : null;
            if (keepMain) this._fitMainPick();
            if (this.stocks) this.stocks.close();
            if (this.chart) this.chart.setMovers(null);   // 泳道右侧的强度急变标记等新的一天的概念数据到了再画
            this._themeUserAct = !keepMain;   // 换交易日是用户的操作：成分股收起后回到涨速榜或跌速榜
        }
        this.data._attrOpen = this.attrOpen;
        // 演练往回拖到所选分钟之前：选中的分钟在"未来"，改回跟随最新事件
        if (this.data.drill && this.selected && this.selected > this.data.drill.as_of) this.follow = true;
        this._syncTableAsOf();
        if (this.rightTabs) this.rightTabs.refresh();   // 顶部交易日变了立即换表；同一天由它自己每 10 秒重验
        if (this.leftTabs) this.leftTabs.refresh();     // 左栏同上
        if (this.abnLite) this.abnLite.refresh();       // 中栏今日拉升同上
        this.root.setAttribute('data-anchored-date', this.data.trade_date || '');
        this._renderStatus();
        this._paintDrillEntry();
        // 右栏个股表的统一概念：底稿按交易日取一次；盘中出卡的改写由后台算成变化表随整包下发（10-23 起，演练的包已截到游标）
        if (window.IntradayTimelineUnified && this.data.trade_date) {
            window.IntradayTimelineUnified.ensure(this.data.trade_date);
            window.IntradayTimelineUnified.setUnified(this.data.trade_date, this.data.unified);
        }
        // 涨速跌速榜的拉升概念（11-06）：同上，底稿按交易日取一次，播报改写的变化表随整包下发（拉升、打压各一张）
        if (window.IntradayTimelinePull && this.data.trade_date) {
            window.IntradayTimelinePull.ensure(this.data.trade_date);
            window.IntradayTimelinePull.setPull(this.data.trade_date, this.data.pull, this.data.quiet);
        }
        // 开盘主攻的呼吸灯（2026-11-07）：卡随整包下发（演练的包已截到游标），概念表与涨速榜收到广播重画
        if (window.IntradayTimelineAttack && this.data.trade_date) {
            window.IntradayTimelineAttack.setCards(this.data.trade_date, this.data.pulse_cards);
        }
        // 题材催化（泳道「催」、成分股表左边的催化卡）：按交易日取，当天盘中每分钟最多重取一次；
        // 出了新的「新催化」事件（已在动的题材挂上新消息）立刻重取，泳道上的「新催」跟着卡片一起出来
        if (window.IntradayTimelineCatalysts && this.data.trade_date) {
            const fresh = (this.data.events || []).filter((ev) => ev.event_type === '新催化').length;
            const key = this.data.trade_date + '|' + fresh;
            window.IntradayTimelineCatalysts.ensure(this.data.trade_date, !!this._newCatKey && this._newCatKey !== key && fresh > 0);
            this._newCatKey = key;
        }
        const liveDrill = this.data.drill && this.data.drill.mode === 'live';
        if (liveDrill && this.liveBar) {
            this.liveBar.update(this.data.drill, this.data.axis, ((this.data.minutes || [])[0] || {}).minute_point,
                                this._livePaused);
        }
        const pending = !this.data.available && !!this.data.pending;   // 当前交易日开盘前：框架照常摆出
        this._renderBlank(!this.data.available && !liveDrill && !pending);
        this._syncSticky();   // 必须在显隐三栏之后量：从无数据日切回时三栏刚取消隐藏，先量会把整页高度当成行下方留白
        this._syncConceptViews();
        if (!this.data.available) {
            this.root.querySelector('.itl-stream').innerHTML = liveDrill
                ? '<div class="itl-empty">实盘演练还没写下第一分钟：选好起点和速度后点「开始」</div>'
                : pending ? '<div class="itl-empty">开盘前还没有事件。盘中解读从 09:31 起逐分钟生成，第一分钟写出后自动出现在这里。</div>' : '';
            this.root.querySelector('.itl-detail__body').innerHTML = '';
            if (pending) this._renderPending();
            this.cardPick = null;
            this._cards = [];
            this._applyTheme(null);   // 开盘前点了关注概念：照样列它的成分股
            this._paintTheme();
            this._syncSpeed();
            return;
        }
        if (this.voice && this.data.drill) {
            this.voice.drill.observe(this.data, this._announce);
            this._announce = false;
        }
        this.data._episodes = window.IntradayTimelineFeed.buildEpisodes(this.data);
        if (window.IntradayTimelineAttrib) {
            this.data._attribByAnchor = window.IntradayTimelineAttrib.byAnchor(this.data);
            this.data._attribByEvent = window.IntradayTimelineAttrib.byEvent(this.data);
        }
        this.indexAt = {};
        (this.data.index || []).forEach((p) => { this.indexAt[p.t] = p; });
        if (this.follow || !this.selected) {
            const minute = this._defaultMinute(this.data);
            // 跟随最新时选中的方向行：同一分钟的轮询重绘不丢，下一分钟到了才作废
            if (minute !== this.selected) this.cardPick = null;
            this.selected = minute;
            const last = (this.data.events || [])[this.data.events.length - 1];
            this.focusKey = last ? window.IntradayTimelineFeed.eventKey(last) : null;
            this.focusBand = null;
        }
        this._syncSpeed();   // 选中的分钟定了再同步涨速榜（手动选了分钟就切到那一分钟）
        if (this.chart) this.chart.render(this.data, this.selected, this.focusKey, this.focusBand);
        if (this._ztSync) this._ztSync();
        this._renderSide();
        this._syncRight(!this.follow);   // 手动停在某一分钟时，轮询重绘不收起已经列出的个股（如点题材段列出的）
        if (this._pendingLocate) this.locate(...this._pendingLocate);   // 从通知中心跳过来时数据还没到：到了再选
        this._readReview();   // 第一次打开本页、或切过来时整包还在路上：数据到了再跟上股指盯盘停着的分钟
    }

    /** 选中的方向行（点事件、泳道时选中，还停在它那一分钟、这一行也还在；页面上不画，11-06 方向卡片去掉）；没有返回 null。 */
    _pickedCard() {
        const pick = this.cardPick;
        if (!pick || pick.minute !== this.selected) return null;
        return (this._cards || []).filter((card) => card.id === pick.id)[0] || null;
    }

    /**
     * 跟着当前选择走：选中了方向行（点事件、泳道时）——左栏成分股列它对上的开盘啦概念，涨速跌速表淡底标出它的异动股；
     * 否则按所选事件、泳道色带那段行情或涨停泳道的一拨标出（跟随最新时自动选的事件不标）。keep 参数保留给调用方，现在不用。
     */
    _syncRight(keep) {
        const Feed = window.IntradayTimelineFeed;
        const Cards = window.IntradayTimelineDirections;
        this._cards = Cards && this.data.available ? Cards.buildCards(this.data, this.selected) : [];
        const card = this._pickedCard();
        if (!card) this.cardPick = null;
        this._applyTheme(card);
        const ev = !card && this.focusKey ? this._eventByKey(this.focusKey) : null;
        // 点泳道选中的轮动卡：下方列点中的那段行情的个股（见 _pickLane）
        const bandId = card ? this.cardPick.bandId : !ev ? this.focusBand : null;
        const band = bandId ? (this.data._episodes || []).filter((ep) => ep.id === bandId)[0] || null : null;
        const zt = !card && !ev && this.ztPick && this.ztPick.minute === this.selected ? this.ztPick.query : null;
        const query = zt ? zt
            : band ? Feed.episodeQuery(band, this.data, this.selected)
            : card ? this._cardQuery(card)
            : ev ? Feed.stockQuery(ev, this.data) : null;
        // 涨速跌速表里淡底标出这次选中的异动股（11-05 去掉个股快照表后由它代替）：选中的方向行（点事件、泳道选中的那一行）、
        // 点泳道色带上没有事件的位置（这段行情那一分钟）、涨停泳道的一拨；跟随最新时自动选的事件不标。
        // 用户刚点的：拉升切涨速、打压切跌速（跟随最新、轮询重画不切）
        const markQuery = zt || band || card ? query : null;
        if (markQuery && this._dirFollow && this.speed) this.speed.setDirection(markQuery.direction < 0 ? 'down' : 'up');
        this._dirFollow = false;
        if (markQuery) this._openStocks(markQuery);
        else if (this.stocks) this.stocks.close();
        this._paintTheme();
    }

    /**
     * 左栏「成分股」的题材成分股表：选中了方向行（点事件、泳道），列它对上的开盘啦概念；否则点了泳道名字、概念或只有题材库题材的统一概念，列它；都没有就收起。
     * 概念的时点：手动停在某一分钟就取那一分钟（演练取游标）；当天开盘前和盘中跟随最新时取实时快照（同整体情绪页，随行情推送刷新）。
     * 用户刚点出来（themeFresh）时左栏切到「成分股」（点在分时图上时只标更新，_fromChart）；轮询重画不切。
     * 用户的操作让它收起（_themeUserAct）时，停在「成分股」的退回切过来之前的小 Tab；
     * 分钟走过去、演练前进让选择自己作废时不切，「成分股」里写一行提示（_paintTheme）。
     */
    _applyTheme(card) {
        if (!this.theme) return;
        const wasOpen = this.theme.isOpen();
        const Cards = window.IntradayTimelineDirections;
        // 点泳道（10-17 用户定）：照常选中这一行自己的方向行（淡底标出它的异动股），成分股固定列泳道这一行的题材，看它这一分钟的整体表现
        const over = card && this.cardPick && this.cardPick.concept;
        const pick = over || this.conceptPick;
        // 点统一概念、泳道名字时 pick 带题材库题材（themeId）：有开盘啦概念就列开盘啦、层级标题材库，没有时列题材库成员（10-17 用户定）
        const unified = pick && pick.themeId ? {theme_id: pick.themeId} : {};
        // 三个入口同一张表（2026-12-02 用户定）：表里切纯净版 / 开盘啦全量 / 近期活跃股，见 timeline_directions.js 的 viewOf。
        // 中栏主线题材的一行带同名开盘啦概念和主线题材编号，默认近期活跃股（defaultTab）；别的入口只有一个开盘啦概念、
        // 又对得上中栏主线题材的某一条时补上编号，近期活跃股才能选
        const codes = Cards.pickCodes(pick);
        const fromMain = !!(pick && pick.fromMain && !over);
        let query = card && !over ? Cards.themeQuery(card, this.selected)
            : pick && this.data.trade_date ? Object.assign({minute: this._themeMinute(), direction: 1, concepts: codes,
                                                            title: pick.title || pick.name, source: '点概念'}, unified,
                                                           fromMain ? {defaultTab: 'main'} : {}) : null;
        const mainline = !query ? null : fromMain ? pick.mainline : this._mainlineOf(query.concepts);
        if (mainline) query = Object.assign({}, query, {mainline: mainline});
        // 竞价快照回溯（10-19 用户定）：开着回溯时，点概念得来的成分股回到那个竞价时点（点事件、泳道某一分钟仍按自己的分钟）
        const replay = !card && !over && query && !this.data.drill && !this.drilling ? this._replayPoint() : null;
        if (replay) {
            query.replay = replay;
            query.minute = replay;
        // 实时（同整体情绪页）：开盘前（含竞价）还没有分钟行情、盘中跟随最新时，行情取实时快照，
        // 表格跟行情推送自己刷新；手动停在某一分钟、演练与回看仍取那一分钟
        } else if (query && !this.data.drill && !this.drilling && (this.data.pending || (this.follow && this._isLive(this.data)))) {
            query.live = true;
            query.preopen = !!this.data.pending;
        }
        // 演练只认开盘前已知的成分股；回看与实时用这天已发布的最新成分股（收盘后与开盘啦对齐）
        const fresh = !!this.themeFresh;   // 用户刚点选：成分股表回到封单排序
        this.themeFresh = false;
        const fromChart = !!this._fromChart;
        this._fromChart = false;
        if (query) {
            this.theme.open(this.data.trade_date, this.data.drill ? Object.assign({}, query, {drill: true}) : query, {fresh: fresh});
            if (fresh) this._showMembers(fromChart);
        } else {
            this.theme.close();
            this._markMembers(false);
            if (wasOpen && this._themeUserAct) this._hideMembers();
        }
        this._themeUserAct = false;
        this._showCatalysts(card, pick, query);
        this._applyTrend(card, pick);
        // 泳道上点中的名字标浅底：点名字得来的概念，或点泳道某一分钟时选中的那一行
        const head = card ? (this.cardPick && this.cardPick.head) : pick && pick.head;
        if (this.chart) this.chart.setLaneHead(head || null);
    }

    /**
     * 「成分股」表下方的强度走势图与中栏关注概念的高亮只跟成分股表（11-04 用户定，开弹窗不动它们）：跟表列的题材（泳道、中栏概念），
     * 选中方向行时跟这一行对上的开盘啦概念（连写几个时画第一个，11-04 用户定：表和图说的是同一个）；都没有时画整体。
     * 走势图只认开盘啦概念：只有题材库题材的统一概念不画。
     */
    _applyTrend(card, pick) {
        // 主线题材画它的同名开盘啦概念（没有同名的不画），中栏高亮的是主线题材这一行
        const first = pick && pick.codes && pick.codes[0] ? {code: pick.codes[0], name: pick.name, title: pick.title} : null;
        const fromPick = !pick ? null : pick.fromMain ? first
            : pick.themeId ? (pick.kpl ? {code: pick.kpl, name: pick.name, title: pick.title} : null)
            : (pick.code ? pick : first);
        const cardConcept = !pick && card && card.concepts && card.concepts[0];
        const fromCard = cardConcept ? {code: cardConcept.code, name: cardConcept.name} : null;
        const trend = fromPick || fromCard;
        const shown = pick && pick.fromMain ? pick.code : trend ? trend.code : null;
        // 选了东西却没有单个开盘啦概念可画（没有同名开盘啦概念的主线题材、只有题材库的题材、没对上概念的事件）：走势图整块藏起来，不退回画全市场（11-06）
        const noTrend = !!(pick || card) && !trend;
        if (this.conceptTrend) {
            this.conceptTrend.setHidden(noTrend);
            this.conceptTrend.setConcept(trend || null);
        }
        if (this.watchConcepts) this.watchConcepts.setPicked(shown);
    }

    /**
     * 成分股表左边的题材催化卡：选中了方向行（不管成分股表换没换）按这一行对上的题材；点了概念、统一概念或泳道按这个名字
     * （统一概念另带题材库编号）；都没有就收起。时点同上方成分股表（没换表时取所选分钟）。
     * 卡默认收着，成分股表标题后面的「催」按钮点了才展开（10-21 用户定，见 timeline_catalysts.js 的 Dock）。
     */
    _showCatalysts(card, pick, query) {
        if (!this.catDock) return;
        const Cards = window.IntradayTimelineDirections;
        const spec = card ? Cards.catalystSpec(card) : pick && pick.spec ? pick.spec
            : pick ? {title: pick.title || pick.name, names: [pick.name], ids: pick.themeId ? [pick.themeId] : []} : null;
        const minute = query ? query.minute : this.selected;
        this.catDock.show(spec && this.data.trade_date ? spec : null, {tradeDate: this.data.trade_date, minute: minute});
    }

    /** 顶部「竞价快照回溯」开着时的回溯时点（HH:MM:SS），没开返回 null。 */
    _replayPoint() {
        const replay = window.qpReplay;
        return replay && replay.enabled && replay.snapshotTime ? String(replay.snapshotTime) : null;
    }

    _themeMinute() {
        if (!this.follow && this.selected) return this.selected;
        if (this.data.drill && this.data.drill.as_of) return this.data.drill.as_of;
        const minutes = this.data.minutes || [];
        // 开盘前还没有分钟：先按开盘那一分钟取（这时 _applyTheme 另带实时标记，行情取实时快照，分钟只作标记）
        return minutes.length ? minutes[minutes.length - 1].minute_point : '09:30:00';
    }

    /**
     * 点中栏的概念（关注概念 / 所有概念的一行，2026-11-03 用户定：这一页不走弹窗，心流更稳）：左栏切到「成分股」列这个概念在开盘啦里的成分股，
     * 下方强度走势图跟着换（_applyTrend 跟 conceptPick 走），选中的方向行作废。
     * toggle 为真且左栏正停在「成分股」时，再点同一个概念收起（退回原来的小 Tab）；没停在「成分股」时再点是重新列它。点今日拉升里的昨 / 今概念总是打开。
     * 二级概念的标题写成「一级/二级」。
     */
    async _pickConcept(concept, toggle = true) {
        const code = concept && concept.code ? String(concept.code) : '';
        if (!code) return;
        const name = concept.name || code;
        const same = toggle && this._membersOn()
            && !!(this.conceptPick && this.conceptPick.code === code && !this.conceptPick.head && !this._pickedCard());
        const seq = ++this._laneSeq;   // 和点泳道共用一个序号：查名字期间又点了别的（概念或泳道），只认最后一次
        let title = name;
        if (!same && concept.level === 'L2') {
            const parent = await this._parentNameOf(concept.parentCode, name);
            if (seq !== this._laneSeq) return;
            if (parent) title = `${parent}/${name}`;
        }
        // 中栏「主线题材」的一行带 mainline 与同名开盘啦概念 codes：左栏同一张成分股表，默认停在近期活跃股（2026-12-02 用户定）
        this.conceptPick = same ? null : concept.mainline
            ? {code: code, name: name, title: concept.title || name, fromMain: true, mainline: concept.mainline,
               codes: (concept.codes || []).map(String)}
            : {code: code, name: name, title: concept.title || title};
        // 用户亲手选的主线题材：换交易日时一直跟着它（见 _fitMainPick）
        this._mainlineWant = this.conceptPick && this.conceptPick.fromMain ? Object.assign({}, this.conceptPick) : null;
        this._themeUserAct = true;
        this.cardPick = null;
        this.themeFresh = !same;
        this._syncRight(true);
    }

    /**
     * 中栏主线题材表换了一份（换交易日、刷新、停到别的分钟）：记下来给成分股表配「近期活跃股」。
     * 实时时最多每 10 秒一份，这里只在要变的时候重同步：用户选着的主线题材这一天要换（_fitMainPick），
     * 或成分股表列的那个开盘啦概念对上的主线题材变了（多半是表比点击晚到）。
     * 切日期时中栏常比整包先到（day 是这份表的实际交易日）：手上的整包还是上一天的就先不同步，免得按上一天取成分股；
     * 整包到了 render 换日时自己核对（_fitMainPick），成分股查询也按记下的这份表配近期活跃股。
     */
    _onMainlineRows(tradeDate, rows, day) {
        this._mlRows = {date: tradeDate, rows: rows || []};
        if (!this.data || !this.theme || tradeDate !== this.getTradeDateParam()) return;
        if (day && this.data.trade_date && this.data.trade_date !== day) return;
        const refit = this._fitMainPick();
        const q = this.theme.query;
        const stale = !!q && q.defaultTab !== 'main' && (q.mainline || null) !== this._mainlineOf(q.concepts);
        if (!refit && !stale) return;
        if (refit) {
            this.cardPick = null;
            this.themeFresh = true;
        }
        this._syncRight(true);
    }

    /** 只列一个开盘啦概念、又对得上当天中栏主线题材某一条时返回它的编号；表还没到（或是别的交易日的）为 null。 */
    _mainlineOf(codes) {
        const ml = this._mlRows, Cards = window.IntradayTimelineDirections;
        return Cards && ml && ml.date === this.getTradeDateParam() ? Cards.mainlineOf(ml.rows, codes) : null;
    }

    /** 选着主线题材时按当天的主线题材表核对用户点的那条（规则见 timeline_directions.js 的 fitMainPick）；表还没到不动。返回选择是否变了。 */
    _fitMainPick() {
        const pick = this.conceptPick, want = this._mainlineWant, ml = this._mlRows, Cards = window.IntradayTimelineDirections;
        if (!Cards || !pick || !pick.fromMain || !want || !ml || ml.date !== this.getTradeDateParam()) return false;
        const next = Cards.fitMainPick(pick, want, ml.rows);
        if (next) this.conceptPick = next;
        return !!next;
    }

    /** 点中栏今日拉升里的昨 / 今概念（开盘啦概念名）：按名字查概念代码（含二级，同名时一级优先）后同 _pickConcept；查不到给提示。 */
    async _pickConceptByName(name) {
        let items = null;
        try {
            items = await this._conceptNameIndex();
        } catch (error) {
            items = null;   // 取不到索引按查不到处理
        }
        const item = items && items[name];
        if (!item || !item.concept_code) {
            if (typeof window.showQpToast === 'function') window.showQpToast(`开盘啦概念里没找到「${name}」，列不出成分股`, 2500);
            return;
        }
        this._pickConcept({code: String(item.concept_code), name: name, level: item.parent_code ? 'L2' : 'L1',
                           parentCode: item.parent_code}, false);
    }

    /**
     * 点个股表里的统一概念（2026-11-05 用户定，复盘 13.14：盯盘页上点概念都看左栏成分股，不再开弹窗）：带开盘啦概念代码的列它的成分股；
     * 只有题材库题材（自总结，带「自」）的列题材库成员（同点泳道名字时的题材库成分股，层级带核心 / 一般）。
     */
    _pickUnified(el) {
        const themeId = el.getAttribute('data-itl-uc-theme') || null;
        const kpl = el.getAttribute('data-itl-uc-kpl') || null;
        const name = el.getAttribute('data-itl-uc-name') || '';
        if (!themeId && !kpl) return;
        if (kpl) { this._pickConcept({code: kpl, name: name, level: 'L1'}, false); return; }
        this.conceptPick = {code: `uc:${themeId}`, name: name, title: name, themeId: themeId, kpl: null};
        this._themeUserAct = true;
        this.cardPick = null;
        this.themeFresh = true;
        this._syncRight(true);
    }

    /** 二级概念的一级概念名：优先用传入的父级代码，没有就按名字在索引里查父级代码。 */
    async _parentNameOf(parentCode, name) {
        let items = null;
        try {
            items = await this._conceptNameIndex();
        } catch (error) {
            return '';   // 取不到索引就只写二级名
        }
        const code = String(parentCode || (items[name] && items[name].parent_code) || '');
        if (!code) return '';
        return Object.keys(items).find((key) => items[key].concept_code === code && !items[key].parent_code) || '';
    }

    /** 点击处所在个股行的代码（右栏个股表的行带 data-code）；不在个股行里返回空。 */
    _rowStockCode(el) {
        const row = el && el.closest ? el.closest('tr[data-code], tr[data-stock-code]') : null;
        return row ? (row.getAttribute('data-code') || row.getAttribute('data-stock-code') || '') : '';
    }

    async _conceptNameIndex() {
        const date = this.getTradeDateParam();
        const cache = this._nameIndex;
        if (cache && cache.date === date && Date.now() - cache.at < 300000) return cache.items;
        const result = await window.QP.fetchJson(`/api/concept_name_index?trade_date=${encodeURIComponent(date)}`, {raw: true});
        const items = (result && result.success && result.data && result.data.items) || {};
        this._nameIndex = {date: date, items: items, at: Date.now()};
        return items;
    }

    /** 走势图只在左栏停在「成分股」时取数；关注概念跟本大 Tab 前后台走。都跟顶部交易日，当前交易日盘中定时刷新；走势图演练时截到演练那一分钟。 */
    /**
     * 切了顶部交易日：中栏（所有概念、主线题材、关注概念）和下方今日拉升只要日期就能取，不等整包（2026-11-06 用户：切日期时中栏总是最后才换；
     * 实测整包历史日要 1～2 秒，中栏原来等它回来才开始取）。整包回来后 _syncConceptViews 照常核对，日期没变不会重取。
     * 「是不是盘中实时」此刻还不知道：选「实时」时先按实时取，整包回来发现已收盘再改。演练中不提前取（日期跟演练走）。
     */
    _prefetchDayPanels() {
        const date = this.getTradeDateParam();
        if (!date || this.drilling || date === this._panelDate) return;
        this._panelDate = date;
        if (!this.data) return;   // 首次打开：整包回来后由 render 统一铺
        if (this.watchConcepts) {
            this.watchConcepts.setAsOf(null);   // 换了日期：回到看最新（整包回来后 follow 重置为跟随最新）
            this.watchConcepts.follow(date, date === '实时');
        }
        if (this.abnLite) this.abnLite.refresh();
    }

    _syncConceptViews() {
        const date = this.getTradeDateParam();
        const live = !!this.data && (this._isLive(this.data) || !!this.data.pending);
        if (this.conceptTrend) {
            this.conceptTrend.setActive(this._tabActive && this._membersOn());
            if (this.data) this.conceptTrend.follow(date, live, this.data.drill ? this.data.drill.as_of : null);
        }
        if (this.watchConcepts) {
            this.watchConcepts.setActive(this._tabActive);
            if (this.data) this.watchConcepts.follow(date, live);
            this.watchConcepts.setAsOf(this._conceptAsOf());
        }
    }

    /** 中栏「所有概念」跟哪一分钟：手动选了分钟取那一分钟，轻量演练跟着游标，否则看最新（空）。 */
    _conceptAsOf() {
        if (!this.data || !this.data.available) return null;
        if (!this.follow && this.selected) return this.selected;
        return this.data.drill ? this.data.drill.as_of || null : null;
    }

    /**
     * 左右栏筛选表、前排龙种、中栏今日拉升与顶部整体情绪跟哪一分钟：点选了某一分钟（主图、色带、泳道、事件，没在跟随最新）跟那一分钟，
     * 和涨速榜同一个时钟（11-06 用户定：原来只有轻量演练跟，点历史分钟时今日拉升还是最新的表）；轻量演练跟着游标；
     * 其余时候为空（跟顶部交易日）。点「回到实时」后 render 再同步一次，各表回到轮询。
     * 顶部「竞价快照回溯」开着时一律为空（2026-11-27 用户定：点开竞价优先按竞价来）：各表跟顶部交易日，取数时自动带回溯时点；
     * 带了分钟的请求取数层不再追加回溯时点，不让开就等于点选的分钟压过竞价回溯。关掉回溯后回到点选过的分钟（selected 一直留着）。
     */
    _tableAsOf() {
        if (!this.data || !this.data.available) return null;
        if (this._replayPoint()) return null;
        if (!this.follow && this.selected) return this.selected;
        const drill = this.data.drill;
        if (!this.drilling || !drill || drill.mode !== 'light') return null;
        return drill.as_of || null;
    }

    _syncTableAsOf() {
        const asOf = this._tableAsOf();
        [this.rightTabs, this.leftTabs, this.abnLite].forEach((panel) => { if (panel) panel.setAsOf(asOf); });
        this._syncAuctionRead();
        this._syncAuctionMinute();
        // 顶部整体情绪指标与涨跌分布：分钟变了立即重画（平时最多 15 秒一次的节流不适用）
        if (asOf !== (this._refAsOf || null)) {
            this._refAsOf = asOf;
            this._marketRefAt = 0;
            if (this.data && this.data.trade_date) this._renderMarketRef();
        }
    }

    /** 左栏换了小 Tab（表的面板显隐在 leftTabs 里）：分时图那一块换成对应的表，量能带与泳道一直在。 */
    _setMainView(view) {
        if (view === 'members' && this.mainView !== 'members') this._preMembersView = this.mainView;
        this.mainView = view;
        if (view === 'members') this._markMembers(false);
        this._syncAuctionRead();
        this._syncAuctionMinute();
        this._paintTheme();   // 成分股表与走势图的显隐、轮询
        if (view === 'members' && this.theme && this._tabActive) this.theme.resume();   // 隐藏期间换过概念或过了门槛：补一次
        this._applyCover();
        this._syncSpeedActive();
        this._syncSticky();
        this._applySize();   // 成分股高度那组按钮顶替分时高度
    }

    /**
     * 左栏「竞价解读」（2026-11-07，与整体情绪同一个面板，切换时搬过来）：停在它上面时交给面板画；面板自己判断要不要真取数，
     * 所以切到它、换交易日、换分钟、主轮询都调这一个入口。回放分钟跟右边的表用同一个。
     */
    _syncAuctionRead() {
        const el = this.root && this.root.querySelector('.itl-mauction');
        if (!el) return;
        el.hidden = this.mainView !== 'ai_read';
        if (el.hidden || !this._tabActive || !window.AiMarketReadPanel) return;
        window.AiMarketReadPanel.render(el, this.getTradeDateParam(), {
            asOf: this.data ? this._tableAsOf() : null,
            showMembers: (pick) => this._showAuctionMembers(pick),
        });
    }

    /**
     * 左栏「竞价最后一分钟」（2026-11-27）：停在它上面、本大 Tab 在前台时跟顶部交易日（表自己判断当天没定稿才跟门铃与轮询，
     * 定稿后与历史日只取一次）；切走或大 Tab 切走时不取。演练、点选历史分钟不影响它（表固定是 09:25 那一刻的）。
     */
    _syncAuctionMinute() {
        const el = this.root && this.root.querySelector('.itl-mamin');
        if (!el) return;
        el.hidden = this.mainView !== 'auction_minute';
        if (!this.auctionMinute) return;
        if (el.hidden || !this._tabActive) this.auctionMinute.hide();
        else this.auctionMinute.show(this.getTradeDateParam());
    }

    /** 点了竞价解读里的方向：成分股放到右栏「竞价题材成分股」并切过去（已经停在那里时只换内容）。 */
    _showAuctionMembers(pick) {
        const tabs = this.rightTabs;
        if (!tabs || !tabs.auctionMembers) return;
        tabs.auctionMembers.set(pick);
        const id = window.IntradayTimelineRightTabs.AUCTION_MEMBERS;
        if (tabs.active === id) tabs.refresh();
        else tabs.select(id);
    }

    _applyCover() {
        if (!this.chart || !this.chart.setCover) return;
        this.chart.setCover(this.mainView === 'trend' ? null : 'table');
    }

    /**
     * 涨速跌速表的淡底标出（11-05 第十二节）：选中方向行、泳道那段行情的异动股按纯净版个股池筛过再标；纯净版成员这一次才到时重标一次。
     */
    _applyMarks() {
        if (!this.speed) return;
        const src = this._marksSrc;
        if (!src) { this.speed.setMarks(null); return; }
        const codes = (src.payload.rows || []).map((r) => r.code);
        const Front = window.IntradayTimelineDirFront;
        const day = this.data && this.data.trade_date;
        if (!Front || !Front.keepPure || !day || !src.query) { this.speed.setMarks(codes); return; }
        const bundle = this.stocks && this.stocks.peek && src.query.minute
            ? this.stocks.peek(day, src.query) : null;
        this.speed.setMarks(Front.keepPure(codes, src.query, day, () => { if (this._marksSrc === src) this._applyMarks(); }, bundle));
    }

    /** 左栏停在「成分股」时露出题材成分股表和它下方的强度走势图；还没选概念时成分股表写一行提示。右栏上方一直是涨速榜 / 跌速榜。 */
    _paintTheme() {
        const members = this._membersOn();
        const panel = this.root.querySelector('.itl-mmembers');
        if (panel) panel.hidden = !members;
        if (this.conceptTrend) this.conceptTrend.setActive(this._tabActive && members);
        if (members && this.theme && !this.theme.isOpen()) {
            this.theme.showIdle('还没选概念：点中栏的概念、泳道或事件，这里列它的成分股');
        }
        this._syncSpeedActive();
    }

    /** 当前交易日开盘前：主图画一张空的时间轴（已有竞价指数点就带上），分钟详情清空，事件流上方的小 Tab 回到没有计数的样子。 */
    _renderPending() {
        this.selected = null;
        this.focusKey = null;
        this.focusBand = null;
        this.indexAt = {};
        this.data._episodes = [];
        if (this.stocks) this.stocks.close();
        if (this.chart) this.chart.render(this.data, null, null, null);
        ['.itl-detail__head', '.itl-detail__read'].forEach((sel) => {
            const el = this.root.querySelector(sel);
            if (el) el.innerHTML = '';
        });
        if (this.chart) this.chart.fitRead();
        const badge = this.root.querySelector('.itl-side-tabs__n');
        if (badge) badge.textContent = '';
        this._paintFollow();
    }

    /**
     * 过去的日子没有数据：隐藏三栏，显示「暂未生成」看板，写明这一天没有生成过；之前有数据的话给一个按钮，
     * 把顶部交易日切到最近有数据的那一天。（当前交易日开盘前不走这里，见 render 里的 pending。）
     */
    _renderBlank(show) {
        const board = this.root.querySelector('.itl-blank');
        const body = this.root.querySelector('.itl__body');
        if (!board || !body) return;
        board.hidden = !show;
        body.hidden = show;
        if (this.evDock) this.evDock.setBlank(show);   // 事件流在右栏上块里，随三栏一起藏；这里收回展开、重新对齐
        if (!show) { board.innerHTML = ''; return; }
        const d = this.data;
        const esc = window.IntradayTimelineFeed.esc;
        const desc = '这一天没有生成过盘中解读，分时标签、事件流和归因都没有。';
        board.innerHTML = '<div class="itl-blank__card">'
            + '<svg class="itl-blank__art" viewBox="0 0 168 76" fill="none" stroke="currentColor" stroke-width="2"'
            + ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
            + '<path d="M6 66h156" opacity=".45"/>'
            + '<path d="M10 50l16-12 14 8 18-22 16 14" />'
            + '<path d="M74 38l14 6 16-10 18 12 20-8 16 4" stroke-dasharray="3 7" opacity=".7"/>'
            + '<circle cx="58" cy="24" r="3.5" fill="currentColor" stroke="none"/>'
            + '<rect x="14" y="58" width="26" height="5" rx="2.5" fill="currentColor" stroke="none" opacity=".5"/>'
            + '<rect x="50" y="58" width="18" height="5" rx="2.5" fill="currentColor" stroke="none" opacity=".5"/>'
            + '</svg>'
            + `<div class="itl-blank__date">${esc(d.requested_date || '')}</div>`
            + '<div class="itl-blank__title">当天暂未生成数据</div>'
            + `<div class="itl-blank__desc">${desc}</div>`
            + (d.latest_date ? `<button type="button" class="itl-blank__go" data-itl-goto="${esc(d.latest_date)}">`
                + `查看最近有数据的 ${esc(d.latest_date)}</button>` : '')
            + '</div>';
    }

    /**
     * 右栏涨速榜跟着页面的时钟走：手动选了某一分钟（点卡片、点主图或泳道，没在跟随最新）就切到那一分钟；
     * 否则演练取游标那一分钟，平时跟随这一天（当天盘中实时轮询，历史日取收盘）。点「回到实时」后回到后一种。
     */
    _syncSpeed() {
        if (!this.data || !this.data.trade_date) return;
        [this.speed, this.breadth].forEach((board) => {   // 涨跌分布条用同一个时钟
            if (!board) return;
            if (!this.follow && this.selected && this.data.available) {
                board.seek(this.data.trade_date, this.selected, '回看');
            } else if (this.data.drill) {
                if (this.data.drill.as_of) board.seek(this.data.trade_date, this.data.drill.as_of);
            } else {
                // 开盘前（pending）也按实时轮询：开盘后第一张榜自己出现，不用等整包换成正常页面
                board.follow(this.data.trade_date, this._isLive(this.data) || !!this.data.pending);
            }
        });
    }

    /**
     * 中栏与右栏下方小 Tab 区吸顶的位置 = 页面顶部吸顶导航（.tab-header）的下沿；导航高度随窗口宽度换行变化，写进 --itl-sticky-top。
     * 吸顶块到本行末尾会被带着上移，行下方还有页面留白时会钻到导航下面，所以高度再扣掉这段留白（--itl-sticky-gap）。
     * 本 Tab 隐藏时不量（量出来的下沿是 0，留白成了整页高度，左右栏被压到最小高度 420）；切回本 Tab 时 startAutoRefresh 再量一次。
     */
    _syncSticky() {
        if (!this.root || !this.root.style || typeof window.getComputedStyle !== 'function') return;
        if (typeof this.root.getClientRects === 'function' && !this.root.getClientRects().length) return;
        const header = Array.prototype.filter.call(document.querySelectorAll('.tab-header'), (h) => (
            h.offsetParent && window.getComputedStyle(h).position === 'sticky'))[0];
        this.root.style.setProperty('--itl-sticky-top', `${header ? Math.ceil(header.getBoundingClientRect().height) : 0}px`);
        const body = this.root.querySelector('.itl__body');
        if (body && !body.hidden) {
            const gap = document.documentElement.scrollHeight - (body.getBoundingClientRect().bottom + window.scrollY);
            this.root.style.setProperty('--itl-sticky-gap', `${Math.max(0, Math.ceil(gap))}px`);
        }
    }

    /** 三个就近小问号的说明交给公共帮助浮层。帮助浮层在绑定时按 data-qp-help 取说明，演练问号换 key 后（_paintDrillEntry）要重绑一次。 */
    _bindHelp(scope) {
        if (window.HelpPopover && typeof window.HelpPopover.bind === 'function') window.HelpPopover.bind(scope, {htmlByKey: ITL_HELP});
    }

    /** 拨语音开关（通知中心右栏，或总开关替用户拨）：后台通道跟着开始或停止取数，再通知通知中心刷新开关。 */
    _setVoice(on) {
        this.voice.setOn(on);
        if (this.liveVoice) this.liveVoice.sync();
        this._paintVoice();
        if (window.QPVoiceBus) window.QPVoiceBus.changed('itl');
        if (on && window.QPVoiceBus && typeof window.QPVoiceBus.restore === 'function') window.QPVoiceBus.restore();   // 拨开开关 = 要出声：解除浏览器拦截的暂停（11-23）
    }

    /**
     * 通知中心的卡片点过来（10-15）：选中那一分钟、那条事件。``itemKey`` 是播报条目的键（事件是 e:分钟#序号，其余只按分钟选），
     * ``tradeDate`` 不是页面正在看的那天时不选（只切过来）；数据还没到就等第一次渲染后再选。
     */
    locate(minute, itemKey, tradeDate) {
        if (!this.data || !this.data.available) { this._pendingLocate = [minute, itemKey, tradeDate]; return; }
        this._pendingLocate = null;
        if (tradeDate && this.data.trade_date && this.data.trade_date !== tradeDate) return;
        const key = String(itemKey || '').indexOf('e:') === 0 ? String(itemKey).slice(2) : null;
        const t = key ? key.split('#')[0] : (this.data.axis || []).filter((m) => String(m).slice(0, 5) === minute)[0];
        if (!t) return;
        this._pick(t, key, 'chart');
        if (key) this._scrollStreamTo(key);
    }

    /** 语音开关变了：字幕条跟着变（开关本身在通知中心右栏，2026-11-30 起页面上没有语音按钮）。 */
    _paintVoice() {
        if (!this.voice || !this.root) return;
        if (this.caption) this.caption.setVoiceOn(this.voice.prefs.on);
    }

    /**
     * 正在读的那句、读完、读失败的原因（没声音时据此判断是没轮到还是被浏览器拦了）：显示在事件流小 Tab 右边的字幕条上
     * （2026-11-23 用户定，原来是标题行最右边一行红字）；item 是正在读的那一条，字幕据它带的个股与题材把名字做成可点。
     */
    _paintVoiceNow(state, text, item) {
        if (this.caption) this.caption.show(state, text, item);
    }

    /** 字幕条认名字用的整页名单：本页数据包里的个股、页面上已画出的个股名字、开盘啦概念名（取过才有）、今天的泳道大类。 */
    _captionNames() {
        const index = this._nameIndex && this._nameIndex.items ? Object.keys(this._nameIndex.items) : [];
        return window.IntradayTimelineCaption.pageNames(this.data, this.root, index);
    }

    /** 开始念一句时：开盘啦概念名还没取过或已过期就取一次，取回来让字幕按新名单重画。 */
    _warmCaptionNames() {
        const cache = this._nameIndex;
        if (this._capWarming || (cache && cache.date === this.getTradeDateParam() && Date.now() - cache.at < 300000)) return;
        this._capWarming = true;
        this._conceptNameIndex().then(() => { if (this.caption) this.caption.refresh(); }, () => {})
            .then(() => { this._capWarming = false; });
    }

    /**
     * 生成情况：开盘前那句「09:31 起逐分钟生成」写在主图空白处（2026-11-30 由标题行挪来）；有数据后的统计（由什么生成、事件条数、
     * 模型调用、Token、演练费用与最近归因）是调试信息，收进工具行演练按钮后面的「i」，一项一行，悬停或点开看（2026-11-23 用户定）。
     */
    _renderStatus() {
        const d = this.data;
        const pendingEl = this.root.querySelector('.itl-chart__pending');
        const pendingText = !d.available && d.pending ? `${d.requested_date} · 开盘前，盘中解读 09:31 起逐分钟生成，写出后自动出现` : '';
        if (pendingEl) {
            pendingEl.textContent = pendingText;
            pendingEl.hidden = !pendingText;
        }
        const parts = d.available ? this._statusParts(d) : [];
        const info = this.root.querySelector('.itl-head-debug');
        if (!info) return;
        info.setAttribute('data-qp-help-text', parts.join('\n'));
        info.hidden = !parts.length;
    }

    /** 「i」里的各行；轻量演练只回看库里已有的结果，这串统计没有参考价值（2026-11-04 用户定：隐藏），返回空。 */
    _statusParts(d) {
        if (d.drill && d.drill.mode !== 'live') return [];
        const s = d.summary || {};
        const parts = d.drill ? [`实盘演练 · 截到 ${d.drill.as_of.slice(0, 5)}`, d.trade_date] : [d.trade_date];
        if ((s.sources || []).length) {
            parts.push(`${s.sources.map((x) => (x === 'replay' ? '回放' : x === 'live' ? '实盘' : x)).join('、')}生成`);
        }
        parts.push(`事件 ${s.event_count} 条`);
        parts.push(`模型解读 ${s.model_calls} 分钟${s.model_errors ? `（失败 ${s.model_errors}）` : ''}`
            + ((s.route_labels || []).length ? `，走 ${s.route_labels.join('、')}` : ''));
        const cost = d.drill && d.drill.cost;
        const yuan = window.IntradayTimelineLiveDrill ? window.IntradayTimelineLiveDrill.yuan : (v) => `¥${v}`;
        if (cost) {
            // 演练：Token 与费用都含分钟解读和归因两种调用；费用折合 DeepSeek 官方价（按那一分钟的峰谷价，输入按未命中缓存算）
            parts.push(`Token 输入 ${(cost.input / 1e4).toFixed(1)} 万 / 输出 ${(cost.output / 1e4).toFixed(1)} 万（含归因）`);
            parts.push(`截到此刻共折合 ${yuan(cost.yuan)}（分钟解读 ${cost.minute_calls || 0} 次 ${yuan(cost.minute_yuan || 0)}`
                + ` + 归因 ${cost.attr_calls || 0} 次 ${yuan(cost.attr_yuan || 0)}）`);
        } else if (s.input_tokens || s.output_tokens) {
            parts.push(`Token 输入 ${(s.input_tokens / 1e4).toFixed(1)} 万 / 输出 ${(s.output_tokens / 1e4).toFixed(1)} 万`);
        }
        if (!d.drill && s.last_minute && s.last_minute < '15:00:00') parts.push(`更新到 ${s.last_minute.slice(0, 5)}`);
        const att = cost && cost.latest_attribution;
        if (att) {   // 演练时写最近一次归因的明细（触发、起止、用时、Token、这一条的费用）
            const dir = att.direction > 0 ? '拉升' : att.direction < 0 ? '打压' : '';
            parts.push(`最近归因：针对 ${att.event_minute.slice(0, 5)} ${att.sector || '全市场'}${dir}，`
                + `${att.analysis_minute.slice(0, 5)} 开始 → ${(att.produced_time || '').slice(0, 8)} 生成，`
                + `用时 ${Number(att.seconds || 0).toFixed(1)} 秒，输入 ${att.input} / 输出 ${att.output} Token，这一条 ${yuan(att.yuan)}`);
        }
        return parts;
    }

    _renderSide() {
        this._renderStream();
        window.IntradayTimelineFeed.renderDetail(this.root.querySelector('.itl-detail'), this.data, this.selected, this.indexAt);
        if (this.chart) this.chart.fitRead();   // 总概括在主图里，折行与否会改主图高度
        this._paintFollow();
    }

    /** 事件流一列：事件流或未归因列表，加小 Tab 上的未归因计数（局部重画只画这一块）。 */
    _renderStream() {
        const Feed = window.IntradayTimelineFeed;
        const Attrib = window.IntradayTimelineAttrib;
        const stream = this.root.querySelector('.itl-stream');
        const open = Attrib ? Attrib.openList(this.data) : [];
        if (this.sideTab === 'open' && Attrib) Attrib.renderOpen(stream, this.data, this.selected, this.focusKey);
        else Feed.renderStream(stream, this.data, this.selected, this.focusKey);
        // 小 Tab 上的数字是还没归因出来的条数（盘后已归因的仍留在列表里，但不计数）
        const left = open.filter((item) => item.state !== 'found').length;
        const badge = this.root.querySelector('.itl-side-tabs__n');
        if (badge) badge.textContent = open.length ? ` ${left}` : '';
        this.root.querySelectorAll('[data-itl-side]').forEach((btn) => {
            const on = btn.getAttribute('data-itl-side') === this.sideTab;
            btn.classList.toggle('active', on);
            btn.setAttribute('aria-selected', on ? 'true' : 'false');
            if (on) stream.setAttribute('aria-labelledby', btn.id);
        });
    }

    /**
     * 回到实时：选中最新一条事件、右栏列它的个股，事件流滚回顶部；之后来了新事件自动跟上（演练时跟到游标那一刻）。
     * 股指盯盘也跟着回到实时（两页共用回看条，见 _writeReview）。
     */
    _followLatest() {
        if (!this.data || !this.data.available) return;
        if (this._isLiveDrill() && this._livePaused) { this._liveResume(); return; }   // 实盘演练：继续往前推
        this.follow = true;
        this._writeReview();
        this.render(this.data);
        this._scrollStreamTo(this.focusKey);
    }

    /**
     * 两页共用的回看分钟（2026-12-02 用户定，见 timeline_history_toast.js 文件头）：用户在本页选了分钟或回到实时时写，
     * 切到股指盯盘时那一页跟到同一分钟。演练里的选择只管演练，不写；跟着共用分钟走的那一下（_readReview）也不写，
     * 免得本页缺那一分钟数据、取了前一分钟时把共用的改掉。
     */
    _writeReview() {
        const R = window.IntradayTimelineHistoryToast;
        if (!R || !R.review || this.drilling || this._readingReview || !this.data || !this.data.trade_date) return;
        R.review.write(this.data.trade_date, this.follow ? null : this.selected, this.getTradeDateParam());
    }

    /**
     * 跟上共用的回看分钟（在股指盯盘停到某一分钟或回到了实时，再切过来时）：本页在前台、有数据、不在演练时，共用的和本页的不一样就跟过去——
     * 有分钟就像在回看条上点了它一样选中（本页还没有那一分钟的数据时取它之前最近有数据的一分钟），没有就回到实时。
     * 切到前台时、每次画完整包后各调一次；已经一样时什么都不做。
     */
    _readReview() {
        const R = window.IntradayTimelineHistoryToast;
        if (!R || !R.review || this._readingReview || !this._tabActive || this.drilling || !this.data || !this.data.available) return;
        const want = R.review.read(this.data.trade_date, this.getTradeDateParam());
        const mine = !this.follow && this.selected ? this.selected.slice(0, 5) : null;
        if (want === undefined || want === mine) return;   // undefined：记的是别的交易日（本页数据还没换过来），等画好新数据再读
        const points = (this.data.minutes || []).map((m) => m.minute_point).filter((t) => t && t.slice(0, 5) <= (want || ''));
        const target = want ? points[points.length - 1] : null;
        if (want && (!target || target === (mine && this.selected))) return;   // 本页没有更早的分钟，或已经停在能取到的那一分钟
        this._readingReview = true;
        try {
            if (target) this._pick(target, null, 'chart');
            else this._followLatest();
        } finally {
            this._readingReview = false;
        }
    }

    /**
     * 回到实时、上一分钟 / 下一分钟统一由顶部常驻提示负责（当天实时、历史日、两种演练都一样，10-15 用户定）；
     * 主图上方原来那对「上一分钟 / 下一分钟」10-23 用户定删掉（占地方，提示里已经有；演练条自己也有上 / 下1分钟）。
     */
    _paintFollow() {
        this._paintHistoryToast();
    }

    /**
     * 手动停到了某一分钟（不再跟随最新；实盘演练暂停往回看也算）：从顶部 A 股交易日条下沿弹出回看条（2026-11-30 用户定，
     * 原来在左栏小 Tab 那一行右边，太短）：左沿紧挨整体情绪指标的「5天」下拉、右沿到那块的右沿，带分钟时间轴（悬停出 HH:MM，
     * 主图同时在那一分钟画对齐的竖线；点选 / 拖动松手选中那一分钟，同在主图上点）、上一分钟 / 下一分钟（12-02 起是文字按钮，
     * 挨着放在「回到实时」左边），点「回到实时」或按 Esc 回到最新（见 timeline_history_toast.js）。
     * 当天实时、历史日、两种演练都走这一个入口。股指盯盘用同一条，停着的分钟两页共用（_writeReview / _readReview）。
     */
    _paintHistoryToast() {
        if (!this.historyToast && window.IntradayTimelineHistoryToast) {
            const mood = () => this.root.querySelector('#itl-mood-summary');
            this.historyToast = new window.IntradayTimelineHistoryToast.HistoryToast({
                onBack: () => this._followLatest(),
                onStep: (delta) => this._stepMinute(delta),
                onPick: (minute) => this._pick(minute, null, 'chart'),
                onHover: (minute) => { if (this.chart) this.chart.guide(minute); },   // 主图上画对齐的竖线
                dock: {anchor: () => { const m = mood(); return m && m.querySelector('.ms-days-select'); }, edge: mood}});
        }
        if (!this.historyToast) return;
        const paused = this._isLiveDrill() && this._livePaused;
        const reviewing = !!(this.data && this.data.available && this.selected && (!this.follow || paused));
        // 提示里有上一分钟 / 下一分钟（10-17 用户定），到头时变灰
        const can = (delta) => { const target = this._stepTarget(delta); return !!(target || this._drillStepsCursor(delta, target)); };
        if (reviewing && this._tabActive) {
            this.historyToast.show(this.selected, {prev: can(-1), next: can(1)},
                                   {axis: this.data.axis, points: (this.data.minutes || []).map((m) => m.minute_point)});
        } else {
            this.historyToast.hide();
        }
    }

    /** 从所选分钟往前或往后挪一个有数据的分钟（午休自然跳过；演练时不超过游标）；到头返回 null。 */
    _stepTarget(delta) {
        const points = ((this.data && this.data.minutes) || []).map((m) => m.minute_point);
        if (!points.length || !this.selected) return null;
        let at = points.indexOf(this.selected);
        if (at < 0) {
            // 所选分钟没有数据行（很少见）：从它前面最近的一分钟算起
            at = points.filter((t) => t < this.selected).length - (delta > 0 ? 1 : 0);
            return points[delta > 0 ? at + 1 : at] || null;
        }
        return points[at + delta] || null;
    }

    /**
     * 上一分钟 / 下一分钟：和在主图上点那一分钟一样（选中这一分钟最重要的事件，涨速榜、分钟详情、右栏跟着切）。
     * 轻量演练里（10-15 用户定：要能一分钟一分钟地调）：跟着游标时直接挪演练游标（同演练条的上 / 下1分钟，会暂停）；
     * 点卡片选了更早的分钟时先在已有的分钟里挪，挪到游标还要往后就推进游标。
     */
    _stepMinute(delta) {
        const target = this._stepTarget(delta);
        if (this._drillStepsCursor(delta, target)) {
            this.follow = true;
            this.drill.step(delta);
            return;
        }
        if (target) this._pick(target, null, 'chart');
    }

    /** 这一下该挪演练游标（而不是在已有的分钟里选）：轻量演练、游标还能往这个方向走，并且跟着游标或已经挪到了游标。 */
    _drillStepsCursor(delta, target) {
        const bar = this.drilling && this.drillMode === 'light' ? this.drill : null;
        if (!bar || !bar.active || !bar.canStep(delta)) return false;
        return this.follow || (delta > 0 && !target);
    }

    /** 把事件流滚到这条事件（只滚事件流自己，不动整页），并闪一下。 */
    _scrollStreamTo(key) {
        const stream = this.root.querySelector('.itl-stream');
        const card = key ? stream.querySelector(`.itl-ev[data-itl-ev="${CSS.escape(key)}"]`)
            : stream.querySelector('.itl-ev--active');
        if (!card) return;
        const target = card.offsetTop - stream.clientHeight / 3;
        if (typeof stream.scrollTo === 'function') stream.scrollTo({top: Math.max(target, 0), behavior: 'smooth'});
        else stream.scrollTop = Math.max(target, 0);
        card.classList.remove('itl-ev--flash');
        void card.offsetWidth;
        card.classList.add('itl-ev--flash');
    }

    /**
     * 选中一分钟。key 是事件；band 是泳道上的一段行情（点色带上没有事件的位置时给）：
     * 这时不自动换成这一分钟最重要的事件，右栏列这段行情的题材在这一分钟的达标股。
     * 点名了事件时（点事件流卡片、主图的点或标签、色带吸附到事件），同时选中这条事件那一分钟的方向行（不画出来）、左栏换成它的成分股
     * （10-16 用户定：事件既有概念也有时间，和点泳道一样）。opts（点泳道时给）：cardId 改选这一行，concept 是上方要列的概念
     * （有选中的卡片时也以它为准），head 是点中的泳道名字。
     */
    _pick(t, key, from, band, opts = {}) {
        if (!t) return;
        this._themeUserAct = true;   // 点了主图、事件、泳道或上 / 下一分钟：成分股因此收起时退回涨速榜
        this._showWatch();
        this.follow = false;
        if (this._isLiveDrill()) this._livePause();   // 实盘演练里选了别的分钟：暂停，点「回到实时」继续
        this.selected = t;
        this._writeReview();   // 股指盯盘切过来时停到同一分钟
        this.cardPick = null;   // 换了分钟或事件：选中的方向行作废，下面按这条事件重新选
        this.ztPick = opts.zt ? {minute: t, query: opts.zt} : null;   // 涨停泳道点了触板点或拨名字：右栏下方列这一拨（timeline_zt_host.js）
        this.focusBand = !key && band ? band.id : null;
        const picked = key || null;   // 点名的事件；点分时线空白处时下面自动挑的最重要事件不算（不改方向行和成分股的选择）
        if (key === null && from === 'chart' && !band) {
            const top = (this.data.events || []).filter((ev) => ev.minute_point === t)
                .sort((a, b) => window.IntradayTimelineFeed.rank(a) - window.IntradayTimelineFeed.rank(b))[0];
            key = top ? window.IntradayTimelineFeed.eventKey(top) : null;
        }
        this.focusKey = key || null;
        const cardId = opts.cardId || this._eventCardId(t, picked);
        if (cardId) {
            this.cardPick = {minute: t, id: cardId, head: opts.head || null, concept: opts.concept || null,
                             bandId: opts.bandId || null};
        }
        if (cardId || opts.concept || from === 'lane') {
            this.conceptPick = cardId ? null : opts.concept || null;
        }
        this.themeFresh = !!(cardId || opts.concept);
        this._dirFollow = true;   // 用户点的：涨速跌速表跟它的方向（_syncRight 里有要标出的异动股时才切）
        this._fromChart = from === 'chart' || from === 'lane' || from === 'zt';   // 点在左栏分时图上：成分股换了也不切走分时图
        this._syncSpeed();
        if (this.chart) this.chart.select(t, this.focusKey, this.focusBand);
        this._renderSide();
        if (from === 'chart' || from === 'lane') this._scrollStreamTo(this.focusKey);
        this._syncRight();
        if (this.watchConcepts) this.watchConcepts.setAsOf(this._conceptAsOf());
        this._syncTableAsOf();
    }

    /** 这一分钟方向行里这条事件那一行的编号（没有这一行返回 null）。 */
    _eventCardId(t, key) {
        const Cards = window.IntradayTimelineDirections;
        if (!key || !Cards || !this.data.available) return null;
        const id = 'ev:' + key;
        return Cards.buildCards(this.data, t).some((card) => card.id === id) ? id : null;
    }

    /**
     * 点泳道某一分钟（色带或这一行的空白处）：选中这一分钟，右栏上方列这一行的题材（没有题材名时列大类）在这一分钟的成分股
     * （10-17 用户定：主要看这个题材这一分钟的整体表现，比如有几只涨停）。只选这一行自己的方向行（见 _laneCard），
     * 淡底标出那一行的个股；选中的是轮动卡、或这一分钟没有这一行的方向行时，标出这段行情在这一分钟的个股，不选方向行
     * （10-21 用户：点机器人打压的色带，选中排第一的 AI应用拉升、或「砸机器人拉军工」，标出的是 AI应用、军工，不符合直觉）。
     */
    async _pickLane(hit) {
        const slot = hit.slot;
        if (!slot) { this._pick(hit.minute, hit.key, 'chart', hit.key ? null : hit.ep); return; }
        const seq = ++this._laneSeq;
        const name = slot.theme || (hit.ep && hit.ep.short) || slot.lane;
        const head = {which: name === slot.lane && !slot.theme ? 'lane' : 'theme', name: name};
        const src = await this._conceptSource(name, head.which === 'lane');
        if (seq !== this._laneSeq) return;
        const concept = this._conceptOf(src, head, hit.ep);
        const own = this._laneCard(hit.minute, hit.key, slot, head, hit.ep);
        const card = own ? own.card : null;
        const key = card && card.event ? window.IntradayTimelineFeed.eventKey(card.event) : null;
        this._pick(hit.minute, key, 'lane', key ? null : hit.ep,
                   {cardId: card ? card.id : null, concept: concept, head: head, bandId: own && own.side && hit.ep ? hit.ep.id : null});
    }

    /**
     * 这一分钟方向行里属于这一泳道的那一行，返回 {card, side}；没有返回 null。
     *   1. 同一泳道、和点中的那段行情同方向（点在空白处不看方向），题材对得上的优先，对不上的取同泳道同方向排在最前的一张；
     *   2. 都没有时，点在一段行情上，取这一行大类在被砸（打压段）或被拉（拉升段）那一侧的轮动卡（side 为真：轮动卡的个股
     *      列的是被拉那一侧，下方改列这段行情的个股）。
     * 不再退到这一分钟排在最前的那张卡（多半是别的泳道）。
     */
    _laneCard(t, key, slot, head, ep) {
        const Cards = window.IntradayTimelineDirections;
        if (!Cards || !this.data.available) return null;
        const cards = Cards.buildCards(this.data, t);
        const byKey = (list) => (key ? list.filter((card) => card.id === 'ev:' + key)[0] : null);
        const own = cards.filter((card) => {
            const lane = card.event ? card.event.lane : card.direction ? card.direction.lane : null;
            return lane === slot.lane && (!ep || card.sign === ep.direction);
        });
        const named = own.filter((card) => head.which === 'lane' || Cards.catalystSpec(card).names.indexOf(head.name) >= 0);
        const mine = byKey(own) || named[0] || own[0];
        if (mine) return {card: mine, side: false};
        if (!ep) return null;
        const rotations = cards.filter((card) => {
            const ev = card.event;
            if (!ev || ev.event_type !== '轮动') return false;
            const names = String((ep.direction < 0 ? ev.from_sector : ev.to_sector) || '').split(/[、,，\s]+/);
            return names.indexOf(slot.lane) >= 0 || names.indexOf(ep.sector) >= 0;
        });
        const rotation = byKey(rotations) || rotations[0];
        return rotation ? {card: rotation, side: true} : null;
    }

    /**
     * 点泳道左侧的大类名或题材名：左栏切到「成分股」列它，分钟不变——停在某一分钟就取那一分钟，跟随最新时取实时（同点概念）；
     * 成分股只盖住分时那块，泳道照常在下面（2026-11-05 晚用户定：点名字要切过去看，原来只在小 Tab 上亮橙点）。
     * 停在「成分股」时再点同一个名字收起、退回切过来之前的小 Tab（toggle 为假时不收起，字幕条里点名字用）。没有成分股的名字给提示。
     * 泳道右侧的强度标记同样切过来；泳道色带、分时标签仍算点分时图本身，只亮橙点不切。
     */
    async _pickLaneHead(hit, toggle = true) {
        const pick = this.conceptPick;
        if (pick && pick.head && !toggle && pick.head.which === hit.which && pick.head.name === hit.name && !this._pickedCard()
                && this._membersOn()) {
            return;   // 已经在列它了
        }
        if (toggle && pick && pick.head && pick.head.which === hit.which && pick.head.name === hit.name && !this._pickedCard()
                && this._membersOn()) {
            this.conceptPick = null;
            this._themeUserAct = true;
            this._syncRight(true);
            return;
        }
        const seq = ++this._laneSeq;
        const head = {which: hit.which, name: hit.name};
        const src = await this._conceptSource(hit.name, hit.which === 'lane');
        if (seq !== this._laneSeq) return;
        const concept = this._conceptOf(src, head, null);
        if (!concept) {
            if (typeof window.showQpToast === 'function') window.showQpToast(`「${hit.name}」在题材库和开盘啦里都没有成分股`, 2500);
            return;
        }
        this.conceptPick = concept;
        this.cardPick = null;
        this.themeFresh = true;
        this._syncRight(true);
    }

    /** 泳道名字的成分股来源（/concept_source，按交易日缓存）；取不到返回 null。 */
    async _conceptSource(name, lane) {
        const date = this.data.trade_date;
        const key = `${date}|${lane ? 1 : 0}|${name}`;
        if (this._sources[key]) return this._sources[key];
        let src = null;
        try {
            const params = new URLSearchParams({trade_date: date, name: name, lane: lane ? '1' : '0'});
            const result = await window.QP.fetchJson(`/api/intraday_timeline/concept_source?${params.toString()}`, {raw: true});
            src = result && result.success ? result.data : null;
        } catch (error) {
            src = null;   // 取不到按没有成分股处理，下次再问
        }
        if (src) this._sources[key] = src;
        return src;
    }

    /**
     * 成分股来源 → 概念选择（_applyTheme 用）：有开盘啦概念就列开盘啦、层级标题材库（10-17 用户定），大类列并进它的开盘啦一级概念；
     * 都没有时用这段行情里事件对上的开盘啦概念；还没有返回 null。
     */
    _conceptOf(src, head, ep) {
        let codes = ((src && src.concepts) || []).map((c) => c.code);
        const themeId = (src && src.theme_id) || null;
        if (!codes.length && !themeId && ep) {
            ep.events.forEach((ev) => (ev.concepts || []).forEach((c) => { if (codes.indexOf(c.code) < 0) codes.push(c.code); }));
        }
        if (!codes.length && !themeId) return null;
        return {code: `lane:${head.which}:${head.name}`, name: head.name, title: head.which === 'lane' ? `${head.name}（大类）` : head.name,
                codes: codes, themeId: themeId, kpl: codes.length === 1 ? codes[0] : null,
                head: head};
    }

    /** 选中方向行的异动股查询；带上这一行自己的开盘啦概念，淡底标出按纯净版个股池筛（timeline_dir_front.js 的 keepPure）。 */
    _cardQuery(card) {
        const q = window.IntradayTimelineDirections.stockQuery(card, this.data, this.selected);
        const codes = (card.concepts || []).map((c) => c && c.code).filter(Boolean);
        return q && codes.length ? Object.assign({}, q, {cardConcepts: codes}) : q;
    }

    _eventByKey(key) {
        return (this.data.events || []).filter((ev) => window.IntradayTimelineFeed.eventKey(ev) === key)[0] || null;
    }

    _openStocks(query) {
        if (!query || !this.stocks) return;
        if (this._isLiveDrill()) query = Object.assign({}, query, {dataset: 'drill'});   // 实盘演练的达标股在调试表里
        const q = this.stocks.query;
        if (q && JSON.stringify(q) === JSON.stringify(query)) return;   // 同一条（如轮询重绘）不重取
        this.stocks.open(this.data.trade_date, query, {followLive: this._followingLive()});
    }

    /** 当天盘中跟随最新（不在演练）：这时成分股取实时行情。 */
    _followingLive() {
        return !!(this.follow && this.data && !this.data.drill && !this.drilling && this._isLive(this.data));
    }

    _loadSize() {
        const size = itlDefaultSize();
        try {
            const saved = JSON.parse(window.localStorage.getItem(ITL_SIZE_KEY) || '{}');
            ITL_SIZE_KEYS.forEach((k) => {
                const v = Number(saved[k]);
                if (v >= ITL_SIZE[k].min && v <= ITL_SIZE[k].max) size[k] = v;
            });
        } catch (e) { /* 读不到本机存储就用默认尺寸 */ }
        return size;
    }

    /** 按当前尺寸设中间栏宽度、主图分时高度，并刷新按钮上的数值与可用状态。 */
    _applySize() {
        const main = this.root.querySelector('.itl__main');
        // 左栏的表比设定宽度宽时跟着加宽（10 = 主图外框的内边距与边框），不出横向滚动条
        const width = Math.max(this.size.w, this.coverWidth ? this.coverWidth + 10 : 0);
        if (main) { main.style.flexBasis = `${width}px`; main.style.width = `${width}px`; }
        this.root.querySelectorAll('[data-itl-size-val]').forEach((el) => {
            el.textContent = String(this.size[el.getAttribute('data-itl-size-val')]);
        });
        this.root.querySelectorAll('.itl-size__btn[data-itl-step]').forEach((btn) => {
            const k = btn.getAttribute('data-itl-size');
            const step = Number(btn.getAttribute('data-itl-step'));
            btn.disabled = step > 0 ? this.size[k] >= ITL_SIZE[k].max : this.size[k] <= ITL_SIZE[k].min;
        });
        const reset = this.root.querySelector('.itl-size__reset');
        if (reset) reset.disabled = ITL_SIZE_KEYS.every((k) => this.size[k] === ITL_SIZE[k].def);
        // 停在「成分股」时分时区被盖住，「分时高度」换成「成分股高度」；表高写进 CSS 变量，盖层按表高撑开（chart.resize 重量）
        this.root.querySelectorAll('[data-itl-size-grp="h"], [data-itl-size-grp="m"]').forEach((el) => {
            el.hidden = (el.getAttribute('data-itl-size-grp') === 'm') !== this._membersOn();
        });
        this.root.style.setProperty('--itl-members-h', `${this.size.m}px`);
        // 成分股的宽度 = 设定宽度里的画布宽（减主图外框的内边距与边框 10），表格放不下在区域内横向滚动，不再撑宽左栏
        this.root.style.setProperty('--itl-members-w', `${this.size.w - 10}px`);
        if (this.chart) {
            if (this.chart.indexHeight !== this.size.h) this.chart.setIndexHeight(this.size.h);
            else this.chart.resize();
        }
    }

    _changeSize(btn) {
        const k = btn.getAttribute('data-itl-size');
        if (k === 'reset') {
            this.size = itlDefaultSize();
        } else {
            const c = ITL_SIZE[k];
            const v = this.size[k] + Number(btn.getAttribute('data-itl-step')) * c.step;
            this.size[k] = Math.max(c.min, Math.min(c.max, v));
        }
        try { window.localStorage.setItem(ITL_SIZE_KEY, JSON.stringify(this.size)); } catch (e) { /* 存不了只影响下次打开 */ }
        this._applySize();
    }

    _onClick(event) {
        const target = event.target;
        if (!target || !target.closest || target.closest('.stock-name-link') || target.closest('[data-itl-theme-card]')) return;   // 题材卡片自己管点击
        // 字幕条里的题材 / 概念 / 大类名（2026-11-23）：同点泳道名字，左栏切到「成分股」列它；再点同一个不收起（读字幕时是想看，不是想关）
        const capConcept = target.closest('[data-itl-cap-concept]');
        if (capConcept) {
            event.preventDefault();
            const which = capConcept.getAttribute('data-itl-cap-which') === 'lane' ? 'lane' : 'theme';
            this._pickLaneHead({which: which, name: capConcept.getAttribute('data-itl-cap-concept')}, false);
            return;
        }
        const unifiedCell = target.closest('[data-itl-uc-name]');
        if (unifiedCell) { event.preventDefault(); this._pickUnified(unifiedCell); return; }
        // 盯盘页上点概念名（2026-11-05 用户定，复盘 13.14：除了点股票名字打开看板，其余都看左栏成分股）：
        // 左右栏各张个股表的今 / 昨概念格、表格里其他带概念名的标签、中栏今日拉升的昨 / 今概念、成分股表自己里的概念，
        // 都切左栏「成分股」列这个概念（按名字对上开盘啦概念，带「[61]」这类计数的先去掉；对不上写一行提示，不弹窗）。
        // 阻止默认，全站概念左键委托（整体情绪页等照旧开个股弹窗）不再处理；右键菜单不变。中栏关注概念由它自己的面板处理。
        const menu = window.ConceptContextMenu;
        const conceptClick = menu && typeof menu.leftClickOptions === 'function' ? menu.leftClickOptions(event) : null;
        const conceptCell = !conceptClick && !event.defaultPrevented ? target.closest('td[data-prev-concept]') : null;
        if (conceptClick || conceptCell) {
            event.preventDefault();
            const name = conceptCell ? conceptCell.getAttribute('data-prev-concept') : conceptClick.conceptName;
            if (conceptClick && conceptClick.conceptCode) {
                this._pickConcept({code: String(conceptClick.conceptCode), name: itlConceptName(name)}, false);
            } else if (name) {
                this._pickConceptByName(itlConceptName(name));
            }
            return;
        }
        const goto = target.closest('[data-itl-goto]');
        if (goto) {
            if (window.globalDateSlider) window.globalDateSlider.setValue(goto.getAttribute('data-itl-goto'), true);
            return;
        }
        const sizeBtn = target.closest('[data-itl-size]');
        if (sizeBtn) { this._changeSize(sizeBtn); return; }
        const enter = target.closest('[data-itl-drill-enter]');
        if (enter) { this._enterDrill(enter.getAttribute('data-itl-drill-enter')); return; }
        if (target.closest('.itl-drill, .itl-livedrill')) return;
        this._drillSayCard(target);   // 演练里点个股卡、快卡、快讯、归因直接念这一张（不拦后面的点击处理）
        const sideBtn = target.closest('[data-itl-side]');
        if (sideBtn) { this.sideTab = sideBtn.getAttribute('data-itl-side'); this._renderSide(); return; }
        const close = target.closest('[data-itl-stocks-close]');
        if (close) { this.stocks.close(); return; }
        if (target.closest('.qp-help-toggle') || target.closest('.itl-attr-refs a')) return;
        // 归因的「展开 / 收起」：只改这条归因的展开状态，不换选中的事件
        const toggle = target.closest('[data-itl-attr-toggle]');
        if (toggle) {
            const akey = toggle.getAttribute('data-itl-attr-toggle');
            if (this.attrOpen[akey]) delete this.attrOpen[akey]; else this.attrOpen[akey] = true;
            this._renderSide();
            return;
        }
        if (target.closest('.itl-attr__more')) return;   // 展开后的详情里点文字、选文字不换选中
        // 点事件卡片（事件流或详情里的）：选中它的分钟，右栏列出它的个股
        const card = target.closest('.itl-ev[data-itl-ev]');
        if (!card || !this.root.contains(card)) return;
        this._pick(card.getAttribute('data-itl-minute'), card.getAttribute('data-itl-ev'), 'card');
        // 演练里点卡片直接读这一条，用来听播报合不合预期（实盘不读）
        const picked = this.drilling && this.voice ? this._eventByKey(card.getAttribute('data-itl-ev')) : null;
        if (picked) this.voice.drill.say([this.voice.eventItem(picked)]);
        const watched = this.drilling && this.voice && !picked && window.IntradayTimelineWatch
            ? window.IntradayTimelineWatch.eventByKey(this.data, card.getAttribute('data-itl-ev')) : null;
        if (watched && watched.speech) this.voice.drill.say([this.voice.watchItem(watched)]);
    }

    destroy() {
        super.destroy();
        if (this._offMoodRef) this._offMoodRef();
        if (this._offBell) this._offBell();
        this._offBell = null;
        if (this._ztDestroy) this._ztDestroy();
        if (this._offStore) this._offStore();
        this._offStore = null;
        if (this.historyToast) this.historyToast.destroy();
        this.historyToast = null;
        if (this.caption) this.caption.destroy();
        this.caption = null;
        if (this.evDock) this.evDock.destroy();
        this._liveRelease();
        if (this.drilling) this._exitDrill(false, true);
        if (this.chart) this.chart.dispose();
        if (this.stocks) this.stocks.close();
        if (this.speed) this.speed.destroy();
        if (this.breadth) this.breadth.destroy();
        if (this.watchSize) this.watchSize.destroy();
        if (this.theme) this.theme.destroy();
        if (this.conceptTrend) this.conceptTrend.destroy();
        if (this.watchConcepts) this.watchConcepts.destroy();
        if (this.rightTabs) this.rightTabs.destroy();
        if (this.leftTabs) this.leftTabs.destroy();
        if (this.abnLite) this.abnLite.destroy();
        if (this.liveVoice) this.liveVoice.destroy();
        if (this.voice) this.voice.reset();
        if (this._onWindowResize) window.removeEventListener('resize', this._onWindowResize);
        if (this.rpanelStick) this.rpanelStick.destroy();
        this.rpanelStick = null;
        if (this._onPageHide) window.removeEventListener('pagehide', this._onPageHide);
        if (this._onReplay) window.removeEventListener('qp:replay-change', this._onReplay);
    }
}

if (typeof window !== 'undefined') {
    if (window.IntradayTimelineDrillHost) window.IntradayTimelineDrillHost.apply(IntradayTimelineTab.prototype);
    if (window.IntradayTimelineZtHost) window.IntradayTimelineZtHost.apply(IntradayTimelineTab.prototype);
    if (window.IntradayTimelineLiveHost) window.IntradayTimelineLiveHost.apply(IntradayTimelineTab.prototype);
    window.IntradayTimelineTab = IntradayTimelineTab;
}
