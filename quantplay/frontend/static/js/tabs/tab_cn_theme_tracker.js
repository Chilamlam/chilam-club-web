/**
 * A 股「主线跟踪」Tab：只放「主线周期」一份报告（P0-A股主线周期研判，/api/cn_mainline_cycle/report?embed=1，iframe 加载自包含页面），
 * 上面是整体情绪页首行三块的参考副本。原「节点时间线」视图 2026-11-08 搬到「AI复盘」时间轴最左的日历入口（用户定：不占一个 Tab）；
 * 主线题材日报 2026-10-18 下线（结论由收盘终极复盘接替）。
 *
 * fetchData 只取目录（/api/cn_mainline_cycle/meta：有哪些天、最新一天、写入时刻）；目录或顶部交易日变了才换 iframe 地址，否则不重载。
 * 日期跟 A 股顶部交易日走：选某天就打开截至那天的报告，"实时"不指定打开哪天（研判还没出的盘中，报告页自己在末尾补上今天并打开它）。
 * 选的那天没有数据，就在 iframe 的位置如实写"这天没有数据"和已有数据的范围，不换成之前最近的一天（2026-10-05 用户要求诚实显示）。
 * 顶栏「数据 / 耗时」按 iframe 文档的 Resource Timing 记（QPPagePerf.recordResource），不是目录接口那几百字节。
 *
 * 市场参考：报告页每次换天发 {type:'ctt:day', date, latest}，这里把三块切到那天（整体情绪指标显示到那天为止的几天）；
 * 那天是报告页最后一天且顶部日期是"实时"时按实时取并每分钟刷新一次。参考区和 iframe 跟主站页面一起滚，滚轮衔接见 _bindWheelChain。
 * 报告页里的个股标签可点：报告页发 {type:'ctt:open-stock', code, name, date, peers}，这里调全站通用的个股详情弹窗；
 * 带 marks（买卖点，只有宿主页面给过的日子才有）时原样交给弹窗的 tradeMarks，弹窗自己校验；
 * 个股面板的"安全"格发 ctt:open-safe，这里在点击位置打开全站同一个异动推演弹窗（"概念分析·查看"2026-11-13 全站去掉）；
 * 「昨日核心股今表现」表的竞价封单"加单"发 ctt:open-seal，这里打开全站同一个封单曲线弹窗；
 * 周期图右键"跳转到某天"发 ctt:jump-date，这里调顶部日期条。
 * 焦点在报告页时按 Esc，报告页发 {type:'ctt:escape'}，这里只关最上面一个弹窗；没有弹窗可关时回 {type:'ctt:escape-unhandled'}，
 * 报告页再取消它自己选中的东西（一次只关一层）。
 * 竞价快照回溯：报告页直接读主站的回放状态，回到它当前看的那天的那个时点，开关或时点变了这里发 {type:'ctt:replay'} 让它重取。
 * openStockPopup / closePopups 两个静态方法也给「AI复盘」里嵌入的自包含报告页（节点时间线、昨夜美股）用，挂在 window 上。
 */
class CnThemeTrackerTab extends BaseTab {
    /** 龙头历史进来时弹窗中间列表换列登记的名字（见 _leaderPeerVariant）。 */
    static get LH_VARIANT() { return 'mcy_leader_history'; }

    constructor() {
        super('CnThemeTracker', {refreshInterval: null, apiUrl: '/api/cn_mainline_cycle/meta'});
        this.loadedVersion = null;
        // 顶部选的交易日没有数据：{day, days}，显示时用说明代替 iframe；目录为空或读取失败时是 {message}
        this.missing = null;
        this._onResize = () => this.fit();
        this._onMessage = (event) => this._handleMessage(event);
        this._onFrameLoad = () => {
            this._bindWheelChain(this._frame());
            this.fit();
            this._recordFramePerf();
            this._frameLoaded();
        };
        // 加载提示：当前这次加载 {src, waited 秒, loaded, ready, broken}，见 _startLoading
        this._load = null;
        this._loadTimer = null;
        this._graceTimer = null;
        // 竞价快照回溯的开关或时点变了：告诉报告页（它的筛选表与「昨日核心股今表现」跟随主站回放状态，自己按新时点重取）
        this._onReplayChange = () => this._post({type: 'ctt:replay'});
        // 个股表点过的排序只在没离开本 Tab 时保持：切到别的大 Tab 记一笔，切回来 render 时让报告页恢复默认排序（2026-10-14 用户）；
        // 同时告诉报告页它看不见了，停掉右栏筛选表的定时刷新（切回来由 _applyVisibility 再通知看得见）
        this._sortStale = false;
        this._onMainTabChanged = (event) => {
            // 切回本 Tab：这一刻面板还没显示出来，等它显示后再把周期图那天交给顶部的操作难度
            if ((event.detail || {}).tabName === this.tabName) { setTimeout(() => this._syncScoreBadge(), 0); return; }
            this._sortStale = true;
            this._post({type: 'ctt:visible', on: false});
            this._stopRefTimer();
            this._syncScoreBadge(false);
        };
        // 市场参考：周期图当前那天 {date, latest}（报告页发来前为空，按顶部日期取）、两份面板实例、实时刷新计时器
        this.refDay = null;
        this.refTop = null;
        this.refMood = null;
        this.refOverview = null;
        this._refTimer = null;
        // 参考区左边的「情」「简」开关（2026-11-29，四个页面共用，mood_ref_switch.js）：别处点了也跟着变；本 Tab 看得见时立即补取、
        // 重新铺 iframe 高度（_renderRef 自己判断看不看得见）
        if (window.MoodRefSwitch) this._offMoodRef = window.MoodRefSwitch.onChange(() => this._renderRef());
        document.addEventListener('qp:main-tab-changed', this._onMainTabChanged);
        window.addEventListener('resize', this._onResize);
        window.addEventListener('message', this._onMessage);
        window.addEventListener('qp:replay-change', this._onReplayChange);
        const frame = this._frame();
        if (frame) frame.addEventListener('load', this._onFrameLoad);
    }

    _frame() {
        return document.getElementById('cn-mainline-cycle-frame');
    }

    hasContent() {
        return !!this.loadedVersion;
    }

    async fetchData() {
        return QP.fetchJson(this.apiUrl);
    }

    handleParamsChange() {
        this.load(false);
    }

    /** 省略（实时）取最新；指定了哪天就只认那天，没有那天返回空串，由调用方显示"这天没有数据"。 */
    static resolveDay(days, until) {
        if (!days || !days.length) return '';
        if (!until) return days[days.length - 1];
        return days.includes(until) ? until : '';
    }

    render(res) {
        const frame = this._frame();
        if (!frame) return;
        const meta = res && res.data && !res.days ? res.data : res;
        if (this._sortStale) {
            this._sortStale = false;
            this._post({type: 'ctt:reset-sort'});
        }
        const raw = this.getTradeDateParam();
        const until = raw && raw !== '实时' ? raw : null;
        if (!meta || !meta.days || !meta.days.length) {
            this.missing = {message: '这一天的主线周期还没出，每个交易日 18:40 前后更新'};
        } else {
            const day = CnThemeTrackerTab.resolveDay(meta.days, until);
            this.missing = day ? null : {day: until, days: meta.days};
            if (day) this._loadFrame(meta, day, until);
        }
        this._applyVisibility();
        // 顶部日期换了，报告页会整页重载并重新发当天；在那之前先按顶部日期显示
        if (raw !== this.refTop) { this.refTop = raw; this.refDay = null; }
        this._renderRef();
    }

    /**
     * 换 iframe 地址。版本要区分"实时"和"指定那天"：当天研判没出时两者解析出的 day 相同（都是库里最后一天），但"实时"的页面会在末尾
     * 补上今天并打开它，不区分的话从某天切到实时（或反过来）会被当成没变而不重载（2026-11-03 用户）。版本没变时只刷新顶栏数字。
     */
    _loadFrame(meta, day, until) {
        const frame = this._frame();
        const version = `${meta.latest || ''}|${meta.generated_at || ''}|${meta.scored_at || ''}|${day}|${until ? 'day' : 'live'}`;
        if (version === this.loadedVersion) {
            this._recordFramePerf();
            return;
        }
        this.loadedVersion = version;
        const query = new URLSearchParams({v: version, embed: '1'});
        if (until) query.set('trade_date', day);
        // "实时"不指定打开哪天：研判还没出的盘中，页面自己在末尾补上今天并默认打开它（2026-10-11 用户）
        const src = `${frame.dataset.src}?${query.toString()}${until ? `#${day}` : ''}`;
        frame.setAttribute('src', src);
        this._startLoading(src);
    }

    /**
     * 加载提示（2026-11-22 用户）：整页几 MB，外网走隧道时要几秒到几十秒，隧道差时还会传到一半断掉——断了只剩页面骨架，
     * 周期图和目录一直空着，看不出是在等还是坏了（11-21 晚实测）。换地址时在 iframe 上盖一张提示卡写已等几秒（只数本 Tab
     * 看得见的时间）；报告页主脚本首次画完发 ctt:ready 就撤掉（不认换天的 ctt:day：换地址的瞬间旧页面还可能发）。iframe 已经加载结束、过 READY_GRACE_MS
     * 还没等到就绪，说明页面没传完整或脚本出错，改写「加载中断」并给「重新加载」；等了 SLOW_SECONDS 秒还没好也先给按钮，接着等。
     */
    _startLoading(src) {
        this._stopLoadTimers();
        this._load = {src, waited: 0, loaded: false, ready: false, broken: false};
        this._loadTimer = setInterval(() => {
            if (!this._load || this._load.ready) return;
            if (this._tabVisible()) this._load.waited += 1;
            this._renderLoading();
        }, 1000);
        this._renderLoading();
    }

    /** iframe 加载结束（整页传完、或传到一半断了都会到这里）：给主脚本一点时间发就绪，到点还没有就算中断。 */
    _frameLoaded() {
        const load = this._load;
        if (!load || load.ready || load.loaded) return;
        load.loaded = true;
        if (this._graceTimer) clearTimeout(this._graceTimer);
        this._graceTimer = setTimeout(() => {
            if (this._load !== load || load.ready) return;
            load.broken = true;
            this._renderLoading();
        }, CnThemeTrackerTab.READY_GRACE_MS);
    }

    /** 报告页主脚本画完了：撤掉提示。 */
    _frameReady() {
        if (!this._load || this._load.ready) return;
        this._load.ready = true;
        this._stopLoadTimers();
        this._renderLoading();
    }

    /** 重新加载：同一地址带上时间戳绕开浏览器里可能残缺的那份，锚点（选中的那天）照旧。 */
    _retryFrame() {
        const frame = this._frame();
        if (!frame || !this._load) return;
        const base = this._load.src;
        const hash = base.indexOf('#') >= 0 ? base.slice(base.indexOf('#')) : '';
        const head = hash ? base.slice(0, base.length - hash.length) : base;
        frame.setAttribute('src', `${head}&retry=${Date.now()}${hash}`);
        this._startLoading(base);
    }

    _tabVisible() {
        const tab = document.getElementById('CnThemeTracker-tab');
        return !!tab && tab.offsetParent !== null;
    }

    _stopLoadTimers() {
        if (this._loadTimer) clearInterval(this._loadTimer);
        if (this._graceTimer) clearTimeout(this._graceTimer);
        this._loadTimer = null;
        this._graceTimer = null;
    }

    /** 提示卡：加载中 / 等太久 / 中断三种写法；就绪或这天没有数据（iframe 藏起来）时不显示。文字全部走 textContent。 */
    _renderLoading() {
        const box = document.getElementById('cn-theme-tracker-loading');
        if (!box) return;
        const load = this._load;
        const show = !!load && !load.ready && !this.missing;
        box.hidden = !show;
        if (!show) return;
        const slow = load.waited >= CnThemeTrackerTab.SLOW_SECONDS;
        box.classList.toggle('is-broken', load.broken);
        box.textContent = '';
        const text = document.createElement('span');
        text.className = 'ctt-loading-text';
        text.textContent = load.broken ? '主线周期没有加载完整（网络中断或页面出错）'
            : `主线周期加载中 · 已等 ${load.waited} 秒${slow ? '，外网较慢时要多等一会' : ''}`;
        box.append(text);
        if (load.broken || slow) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'ctt-loading-retry';
            btn.textContent = '重新加载';
            btn.addEventListener('click', () => this._retryFrame());
            box.append(btn);
        }
    }

    /** 那天有数据显示 iframe，没有就显示说明代替它；只改显隐，不触发加载。 */
    _applyVisibility() {
        const frame = this._frame();
        if (frame) {
            frame.hidden = !!this.missing;
            this._post({type: 'ctt:visible', on: !frame.hidden});
        }
        this._renderEmpty(this.missing);
        this._renderLoading();
        this.fit();
    }

    /** 给报告页发消息；还没加载出页面时收不到，它加载完默认按看得见处理。 */
    _post(message) {
        const frame = this._frame();
        if (frame && frame.contentWindow) frame.contentWindow.postMessage(message, window.location.origin);
    }

    /** 没有数据：写明哪天、这份报告有哪段数据、前后最近的是哪天；目录为空或读取失败只写一句。文字全部走 textContent。 */
    _renderEmpty(gap) {
        const box = document.getElementById('cn-theme-tracker-empty');
        if (!box) return;
        box.hidden = !gap;
        box.textContent = '';
        if (!gap) return;
        if (gap.message) { box.textContent = gap.message; return; }
        const days = gap.days || [];
        const before = days.filter((d) => d < gap.day).pop();
        const after = days.find((d) => d > gap.day);
        const title = document.createElement('b');
        title.textContent = `${gap.day} 没有「主线周期」的数据`;
        const range = document.createElement('div');
        range.textContent = `这份报告现有 ${days[0]} 至 ${days[days.length - 1]} 共 ${days.length} 个交易日的数据（中间也可能有缺的日子）。`;
        box.append(title, range);
        if (before || after) {
            const near = document.createElement('div');
            near.textContent = `离这天最近的有数据的交易日：${[before && `之前 ${before}`, after && `之后 ${after}`].filter(Boolean).join('，')}；可在页面顶部切换交易日。`;
            box.append(near);
        }
    }

    _handleMessage(event) {
        const frame = this._frame();
        if (!frame || event.origin !== window.location.origin || event.source !== frame.contentWindow) return;
        const data = event.data || {};
        if (data.type === 'ctt:ready') this._frameReady();
        if (data.type === 'ctt:open-stock') CnThemeTrackerTab.openStockPopup(data, event.source);
        if (data.type === 'ctt:open-safe') this._openSafe(data, frame);
        if (data.type === 'ctt:open-seal') this._openSeal(data, frame);
        if (data.type === 'ctt:jump-date') this._jumpDate(data.date);
        if (data.type === 'ctt:day') this._setRefDay(data);
        // 报告页的 Esc 一次只关一层：关掉了主站弹窗就到此为止，没有弹窗可关才回报告页，让它取消自己选中的东西
        if (data.type === 'ctt:escape' && !CnThemeTrackerTab.closePopups()) event.source.postMessage({type: 'ctt:escape-unhandled'}, window.location.origin);
    }

    /**
     * 报告页（主线周期的个股面板）里点了"安全"格：在点击位置用全站同一个异动推演弹窗打开（日期锚在报告页当天），
     * 同主站表格的安全列。弹窗脚本只在主站加载，报告页自己打不开。
     */
    _openSafe(data, frame) {
        const popup = window.AbnScenarioStockPopup;
        if (!popup || typeof popup.open !== 'function') return;
        const anchor = this._frameAnchor(data, frame);
        if (anchor) popup.open(String(data.code), String(data.name || ''), anchor, data.date);
    }

    /**
     * 报告页（主线周期「昨日核心股今表现」表）里点了竞价封单"加单"：在点击位置用全站同一个封单曲线弹窗打开（日期是表格那天）。
     */
    _openSeal(data, frame) {
        const popup = window.BidSealGrowthPopup;
        if (!popup || typeof popup.open !== 'function') return;
        const anchor = this._frameAnchor(data, frame);
        if (anchor) popup.open(String(data.code), data.date, anchor);
    }

    /**
     * 报告页里被点的位置换算到主站：在主站放一个看不见、不接收点击的同位置元素，给弹窗当锚点（弹窗按它定位、按
     * data-anchored-date 取日期）。代码按原样使用（如 SZ.000678），只校验格式；格式不对返回 null。
     */
    _frameAnchor(data, frame) {
        if (!frame || !/^(SH|SZ|BJ)\.\d{6}$/.test(String(data.code || ''))
            || !/^\d{4}-\d{2}-\d{2}$/.test(String(data.date || ''))) return null;
        const box = frame.getBoundingClientRect();
        let host = document.getElementById('ctt-concept-anchor');
        if (!host) {
            host = document.createElement('div');
            host.id = 'ctt-concept-anchor';
            host.style.cssText = 'position:fixed;width:0;height:0;overflow:visible;z-index:-1;';
            document.body.appendChild(host);
        }
        host.setAttribute('data-anchored-date', data.date);
        host.innerHTML = '';
        const anchor = document.createElement('span');
        anchor.style.cssText = `position:fixed;left:${box.left + (Number(data.x) || 0)}px;top:${box.top + (Number(data.y) || 0)}px;`
            + `width:${Number(data.w) || 1}px;height:${Number(data.h) || 1}px;opacity:0;pointer-events:none;`;
        host.appendChild(anchor);
        return anchor;
    }

    /**
     * 报告页（周期图）右键"跳转到某天"：把顶部全局日期条调到这一天（同龙头图日期右键菜单的做法），本 Tab 随日期切到截至那天。
     * 日期不在日期条可选范围内时提示，不改日期。
     */
    _jumpDate(date) {
        const slider = window.globalDateSlider;
        const target = String(date || '');
        const toast = (msg) => { if (typeof window.showQpToast === 'function') window.showQpToast(msg); };
        if (!/^\d{4}-\d{2}-\d{2}$/.test(target)) return;
        if (!slider || typeof slider.setValue !== 'function') { toast('顶部日期条尚未就绪，请稍后重试'); return; }
        if (Array.isArray(slider.dateOptions) && slider.dateOptions.indexOf(target) < 0) { toast('该日期不在顶部日期条的可选范围内'); return; }
        slider.setValue(target, true);
    }

    /**
     * 报告页里按了 Esc（焦点在 iframe 里，主站的 Esc 监听收不到）：关掉最上面那个弹窗（个股详情在概念分析之上），
     * 关了返回 true；一个都没开返回 false。AI复盘嵌入的自包含报告页也用它（静态方法，不依赖本 Tab 实例）。
     */
    static closePopups() {
        const popup = document.getElementById('stock-market-popup');
        if (popup && popup.getClientRects().length && window.StockMarketPopup) { window.StockMarketPopup.close(); return true; }
        const safe = document.getElementById('abn-scenario-stock-overlay');
        if (safe && safe.style.display !== 'none' && window.AbnScenarioStockPopup) { window.AbnScenarioStockPopup.close(); return true; }
        const concept = window._hotConceptPopup;
        if (concept && concept.isOpen()) { concept.close(); return true; }
        const seal = window.BidSealGrowthPopup;
        if (seal && seal.isOpen()) { seal.close(); return true; }
        return false;
    }

    /**
     * 报告页里点了个股：用全站通用的个股详情弹窗打开（K 线锚在报告页给的那一天），报告页带来的同组个股（成分股表就是整张表，
     * 按表格当前排序）作为弹窗中间列表，上下键切股。代码按原样使用，只接受 6 位数字，不补零不截断。
     * 报告页带 futureDays（'0' / '10' / 'all'）时这一次的日 K 按它画，不管本机记的模式（2026-11-20 龙头历史：画到见顶后第 10 个交易日）。
     * 报告页带 dayMenu（2026-11-20 龙头历史；2026-12-01 起周期页里点个股都带）时日 K 右键弹「周期图中选中这一天」：点了关掉弹窗、把那天发回报告页（ctt:select-day），
     * 由报告页在周期图里选中那天（不在范围里时它自己挪范围）。source 是发来消息的报告页窗口；AI复盘里的调用不传，没有这个菜单。
     * 各行各自的日子（2026-11-22 龙头历史：中间列表就是那张表，按表上当前排序和「只看主板」）：peers 每项带 date（这一行锚定的日子）、
     * key（行身份，同一只股几波几行）、lh（龙头历史的列），data.key 是点的那一行；中间列表切到哪一行，K 线就像从外面点它那样锚在它的日子，
     * 不取按日行情，列换成启动、最高点、最高涨幅（_leaderPeerVariant）。日 K 右键发回的是正在看的那一行。
     * 点击发生在 iframe 里，键盘焦点留在报告页，主站收不到上下键；打开后把焦点收回主站。AI复盘嵌入的自包含报告页也用它（静态方法）。
     */
    static openStockPopup(data, source) {
        const popup = window.StockMarketPopup;
        const valid = (code) => /^\d{6}$/.test(String(code || ''));
        const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
        if (!popup || typeof popup.open !== 'function' || !valid(data.code)) return;
        const items = (Array.isArray(data.peers) ? data.peers : []).filter((p) => valid(p.code)).map((p) => Object.assign({
            code: String(p.code), name: String(p.name || p.code), market: 'A', pctText: p.pct || '—',
        }, isDay(p.date) ? {anchoredDate: String(p.date)} : {}, p.key ? {key: String(p.key)} : {}, p.lh ? {lh: p.lh} : {}));
        const selectedIndex = data.key ? items.findIndex((item) => item.key === String(data.key))
            : items.findIndex((item) => item.code === String(data.code));
        const itemDates = items.length > 0 && items.every((item) => item.anchoredDate);
        const variant = itemDates && data.variant === CnThemeTrackerTab.LH_VARIANT ? CnThemeTrackerTab._leaderPeerVariant(items) : '';
        popup.open({
            code: String(data.code), name: data.name || '', market: 'A',
            anchoredDate: /^\d{4}-\d{2}-\d{2}$/.test(String(data.date || '')) ? data.date : undefined,
            relativeTradeDays: 0,
            // 日 K 模式：报告页指定了就这一次用它（龙头历史固定「后10根」），没指定时清掉之前留下的
            futureDays: ['0', '10', 'all'].includes(String(data.futureDays)) ? String(data.futureDays) : null,
            dayMenu: data.dayMenu && source ? CnThemeTrackerTab._dayMenu(source, String(data.code)) : null,
            tradeMarks: Array.isArray(data.marks) ? data.marks : undefined,
            listContext: items.length > 1 && selectedIndex >= 0
                ? Object.assign({kind: 'group', label: String(data.label || '同组个股'), items, selectedIndex},
                    itemDates ? {itemDates: true} : {}, variant ? {variant} : {}) : undefined,
        });
        const active = document.activeElement;
        if (active && active.tagName === 'IFRAME') active.blur();
    }

    /** 个股弹窗日 K 右键菜单：「周期图中选中这一天」，点了关弹窗、把日子和正在看的那一行（代码、行身份）发回报告页。 */
    static _dayMenu(source, code) {
        return {
            label: () => '周期图中选中这一天',
            onPick: (date, viewing) => {
                if (window.StockMarketPopup && typeof window.StockMarketPopup.close === 'function') window.StockMarketPopup.close();
                const msg = {type: 'ctt:select-day', date: String(date), code: (viewing && viewing.code) || code};
                if (viewing && viewing.key) msg.key = viewing.key;
                try { source.postMessage(msg, window.location.origin); } catch (_) { /* 报告页已换掉 */ }
            },
        };
    }

    /**
     * 龙头历史进来时弹窗中间列表的换列（StockMarketPeerColumns.registerVariant）：今收、封单、连板这类按某一天取的列全去掉
     * （各行日子不同，同一天的行情对别的行没有意义），名称后面放启动、最高点、最高涨幅，10 / 30 日偏离换成这一波到过的最高值、
     * 默认显示，同外面那张表。列设置单独存（smp-peer-lh），在这里调列不影响别的弹窗列表。日子写「11-18」，不是最新一年的写「25-12-03」。返回登记的名字；页面没加载换列模块时返回空串（列表照常，只是列不换）。
     */
    static _leaderPeerVariant(items) {
        const cols = window.StockMarketPeerColumns;
        if (!cols || typeof cols.registerVariant !== 'function') return '';
        const year = items.reduce((y, item) => (item.anchoredDate > y ? item.anchoredDate : y), '').slice(0, 4);
        const dayText = (d) => (!d ? '' : d.slice(0, 4) === year ? d.slice(5) : d.slice(2));
        const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
        const pct = (v) => (v == null ? '' : (v >= 0 ? '+' : '') + Math.round(v * 100) + '%');
        const su = () => window.QP_SU || null;
        cols.registerVariant(CnThemeTrackerTab.LH_VARIANT, {
            hide: ['concept', 'safe_days', 'pct_open', 'pct_chg', 'ts_fd_amount', 'fd_free_ratio', 'prev_fd_free_ratio',
                'turnover', 'price', 'free_mv', 'today_lb', 'last_zt_time', 'gx'],
            columns: [{col: 'lh_launch', label: '启动'}, {col: 'lh_peak', label: '最高点'}, {col: 'lh_ret', label: '最高涨幅'}],
            insertAfter: 'name',
            // 列设置单独存一份，不冲掉普通弹窗列表的列序与快捷开关；10 / 30 日偏离默认显示（同外面那张表）
            storageKey: 'smp-peer-lh', defaultOn: ['offset'],
            cell: (col, item) => {
                const lh = item.lh || {};
                if (col === 'lh_launch') return {text: dayText(lh.launch), color: ''};
                if (col === 'lh_peak') return {text: dayText(lh.peak), color: ''};
                if (col === 'lh_ret') {
                    const v = num(lh.peak_ret);
                    return {text: pct(v), color: v != null && v > 0 && window.QP ? window.QP.c('RED_8') : ''};
                }
                if (col === 'offset_10d' || col === 'offset_30d') {
                    const v = num(col === 'offset_10d' ? lh.max_o10 : lh.max_o30);
                    if (v == null) return {text: '', color: ''};
                    const s = su();
                    return s ? (col === 'offset_10d' ? s.offset10(v) : s.offset30(v)) : {text: pct(v), color: ''};
                }
                return null;
            },
            sortValue: (col, item) => {
                const lh = item.lh || {};
                const day = (d) => (d ? Number(String(d).replace(/-/g, '')) : null);
                if (col === 'lh_launch') return day(lh.launch);
                if (col === 'lh_peak') return day(lh.peak);
                if (col === 'lh_ret') return num(lh.peak_ret);
                if (col === 'offset_10d') return num(lh.max_o10);
                if (col === 'offset_30d') return num(lh.max_o30);
                return undefined;
            },
        });
        return CnThemeTrackerTab.LH_VARIANT;
    }

    /** 只有主线跟踪正显示时才改顶栏数字，后台加载完成不能覆盖别的页面。 */
    _recordFramePerf() {
        const frame = this._frame();
        const tab = document.getElementById('CnThemeTracker-tab');
        const src = frame && frame.getAttribute('src');
        if (!src || !tab || tab.offsetParent === null || !window.QPPagePerf) return;
        window.QPPagePerf.recordResource(src);
    }

    /** 报告页（周期图点选、日期下拉、左右键）换了天：市场参考切到那天。 */
    _setRefDay(data) {
        const date = String(data.date || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
        const prev = this.refDay;
        this.refDay = {date, latest: !!data.latest};
        if (!prev || prev.date !== date || prev.latest !== this.refDay.latest) this._renderRef();
        this._syncScoreBadge();
    }

    /**
     * 顶部日期条的「操作难度 · 市场分」跟着周期图当前那天走（2026-11-14 用户报：周期图里换天，别的都跟着换，它没变）。
     * 本 Tab 看得见时把那一天交给它；离开本 Tab（on 传 false）交还给顶部交易日。
     */
    _syncScoreBadge(on = true) {
        const badge = window.MarketScoreBadge;
        if (!badge || typeof badge.setViewDate !== 'function') return;
        const tab = document.getElementById('CnThemeTracker-tab');
        const visible = on && !!tab && tab.offsetParent !== null && !!this.refDay;
        badge.setViewDate(visible ? this._refTradeDate() : null);
    }

    /** 市场参考取哪天：周期图当前那天；那天是最后一天且顶部日期是"实时"时用"实时"（盘中当天的数据只在实时通道里）。 */
    _refTradeDate() {
        const raw = this.getTradeDateParam();
        const live = !raw || raw === '实时';
        if (this.refDay) return live && this.refDay.latest ? '实时' : this.refDay.date;
        return live ? '实时' : raw;
    }

    /** 刷新报告上方的三块参考；本 Tab 不可见时不取数。 */
    _renderRef() {
        const ref = document.getElementById('ctt-market-ref');
        const tab = document.getElementById('CnThemeTracker-tab');
        if (!ref || !tab || tab.offsetParent === null) { this._stopRefTimer(); return; }
        this._syncScoreBadge();
        if (!this.refMood && window.MoodSummaryPanel && window.MoodSummaryPanel.create) {
            this.refMood = window.MoodSummaryPanel.create({
                getContainer: () => document.getElementById('ctt-mood-summary'),
                daysKey: 'mood-summary-days-mainline', trackKey: 'mood-summary-mainline',
            });
        }
        if (!this.refOverview && window.MarketOverviewPanel && window.MarketOverviewPanel.mount) {
            this.refOverview = window.MarketOverviewPanel.mount(ref);
        }
        const tradeDate = this._refTradeDate();
        const ctx = {getTradeDate: () => tradeDate};
        const jobs = [];
        if (this.refMood) jobs.push(this.refMood.render(ctx).catch((e) => console.error('[主线周期·整体情绪参考] 渲染失败:', e)));
        if (this.refOverview) jobs.push(this.refOverview.render(ctx));
        // 参考区高度随内容变，iframe 按剩余空间重新铺满
        this.fit();
        Promise.all(jobs).finally(() => this.fit());
        this._stopRefTimer();
        if (tradeDate === '实时') this._refTimer = setInterval(() => this._renderRef(), 60000);
    }

    _stopRefTimer() {
        if (this._refTimer) clearInterval(this._refTimer);
        this._refTimer = null;
    }

    /**
     * iframe 宽度铺到窗口右边（换算掉 html 上的 CSS zoom），高度取顶部导航以下的整屏：参考区和 iframe 跟主站页面一起滚，
     * 往下滚先把参考区滚出去，iframe 正好铺满导航以下（2026-10-16 用户：要像一个整页一起上下滑）。滚轮的衔接见 _bindWheelChain。
     */
    fit() {
        const frame = this._frame();
        const tab = document.getElementById('CnThemeTracker-tab');
        if (!frame || frame.hidden || !tab || tab.offsetParent === null) return;
        const zoom = parseFloat(document.documentElement.style.zoom) || 1;
        const rect = frame.getBoundingClientRect();
        const bar = document.querySelector('.tab-header');
        const barH = bar ? bar.getBoundingClientRect().height / zoom : 0;
        const page = document.scrollingElement || document.documentElement;
        // 主站整体按内容定宽、可能比窗口宽，iframe 没有内在宽度，宽高都要显式给；最小宽度同美股（1180），顶栏控件不折行。
        // 左边界按页面坐标算（加回主站页面的横向滚动量）：宽度只随窗口变，不随滚到哪儿变——不然主站横向滚过之后，
        // 报告页里一换日期（参考区重画触发重排）iframe 就变宽，报告页自己的横向滚动位置被拉回左边（2026-11-20 用户）
        const width = (window.innerWidth - (rect.left + page.scrollLeft)) / zoom - 16;
        frame.style.width = Math.max(1180, Math.floor(width)) + 'px';
        // 滚到底时 iframe 顶边正好贴着顶部导航：扣掉 iframe 下面到页面底部的那段留白；
        // 可视高度用页面的 clientHeight（参考区比窗口宽时有横向滚动条，窗口高度把它算在内）
        const tail = Math.max(0, (page.scrollHeight - page.scrollTop - rect.bottom) / zoom);
        frame.style.height = Math.max(480, Math.floor(page.clientHeight / zoom - barH - tail)) + 'px';
    }

    /**
     * 报告页里的滚轮和主站页面衔接成一个整页：往下滚时主站还没滚到底（参考区还露着）就先滚主站；往上滚时报告页
     * （以及鼠标下面能往上滚的框）已经到顶，就滚主站把参考区拉回来。其余情况照常交给报告页自己滚。
     * 例外（2026-11-20 用户）：鼠标停在「先自己滚、到边再交给整页」的框里（容器带 data-qp-wheel-pass，约定同全站的
     * qp_wheel_chain.js），这个框往下还能滚时这一下留给它，滚到底之后再按上面的顺序接着滚主站。不然在框里读长内容，
     * 主站只要没到底，每次往下滚都是整页先动。
     * 报告页与主站同源，直接挂在它的窗口上；每次重载后重新挂。
     */
    _bindWheelChain(frame) {
        let win;
        try { win = frame && frame.contentWindow; if (!win || !win.document) return; } catch (_) { return; }
        if (win.__cttWheelChain) return;
        win.__cttWheelChain = true;
        win.addEventListener('wheel', (event) => {
            if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
            const page = document.scrollingElement || document.documentElement;
            const dy = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? page.clientHeight : 1);
            const pageMax = page.scrollHeight - page.clientHeight;
            let take = false;
            if (dy > 0) take = page.scrollTop < pageMax - 1 && !CnThemeTrackerTab._passBoxCanScrollDown(event.target, win);
            else if (dy < 0 && page.scrollTop > 0) take = !CnThemeTrackerTab._canScrollUp(event.target, win);
            if (!take) return;
            event.preventDefault();
            window.scrollBy(0, dy);
        }, {passive: false});
    }

    /** 鼠标所在的元素到报告页文档为止，有没有哪一层还能往上滚。 */
    static _canScrollUp(node, win) {
        for (let el = node; el && el.nodeType === 1; el = el.parentElement) {
            if (el.scrollTop > 0) {
                const oy = win.getComputedStyle(el).overflowY;
                if (oy === 'auto' || oy === 'scroll' || el === win.document.scrollingElement) return true;
            }
        }
        const root = win.document.scrollingElement;
        return !!root && root.scrollTop > 0;
    }

    /** 鼠标是不是停在带 data-qp-wheel-pass 的框里，而且这个框（或它里面更小的可滚区域）往下还能滚。 */
    static _passBoxCanScrollDown(node, win) {
        for (let el = node; el && el.nodeType === 1; el = el.parentElement) {
            if (el.scrollHeight - el.clientHeight - el.scrollTop > 1) {
                const oy = win.getComputedStyle(el).overflowY;
                if ((oy === 'auto' || oy === 'scroll') && el.closest('[data-qp-wheel-pass]')) return true;
            }
        }
        return false;
    }

    destroy() {
        super.destroy();
        window.removeEventListener('resize', this._onResize);
        window.removeEventListener('message', this._onMessage);
        window.removeEventListener('qp:replay-change', this._onReplayChange);
        document.removeEventListener('qp:main-tab-changed', this._onMainTabChanged);
        this._stopRefTimer();
        this._stopLoadTimers();
        if (this.refMood) this.refMood.destroy();
        if (this._offMoodRef) this._offMoodRef();
        const frame = this._frame();
        if (frame) frame.removeEventListener('load', this._onFrameLoad);
    }
}

/** iframe 加载结束后等主脚本发就绪的时间；超过算「加载中断」 */
CnThemeTrackerTab.READY_GRACE_MS = 4000;
/** 等了这么多秒还没好，先给「重新加载」按钮（继续等） */
CnThemeTrackerTab.SLOW_SECONDS = 20;

if (typeof window !== 'undefined') window.CnThemeTrackerTab = CnThemeTrackerTab;
