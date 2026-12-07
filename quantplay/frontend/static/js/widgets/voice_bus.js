/**
 * 全站语音播报总线（2026-10-15 用户定：全局的语音播报统一挂到左下角「通知中心」）。三件事：
 *   1. 排队出声：题材强度告警（悬浮球）、盘中解析、股指期权各有自己的播放器和排队规则（谁先读、积压丢哪些），
 *      但出声前都在这里拿号——request(来源, start, opts) 轮到时调 start(release)，读完（或被停掉）调 release()，下一家才开始。
 *      这样几路播报不会叠在一起说话。拿到号超过 HOLD_MS 还没交回的强制放行，免得一家卡住全站没声音。
 *      轮到谁（2026-10-26，股指盯盘第二轮第三期）：每个号带一个级别 opts.level（1 重要、2 一般，缺省 2），
 *      当前停在哪个大 Tab，那一页的来源整体高一级（A股盯盘 → itl，股指盯盘 → iow，其余页不加）；
 *      每次放行等待中"有效级别"最高的那个号，同级先到先放。正在读的那句不会被后来的高级别打断。
 *      过时就撤：带了 opts 的号，二级排队超过 60 秒、一级超过 120 秒还没轮到就撤掉（盘面已经变了），调 opts.onDrop()
 *      让播放器跳到它的下一条；撤号在每次放行前检查。不带 opts 的旧调用（二级、不过期）行为和原来一样。
 *      防饿死：带级别的号排队满 30 秒再高一级（停在A股盯盘页时股指的一级最多晚 30 秒加一句话，不会一直插不进来）。
 *      当前大 Tab 读主页面控制器的 currentTab（app_main_tab_v3.js 的 _tabPageController），在放行那一刻取，不另存状态。
 *   2. 开关登记：各来源用 register(来源, {label, isOn, setOn, unlock?, replay?}) 把自己的语音开关登记进来（后两个见第 4 条），通知中心按登记表画一排开关；
 *      不管在哪里拨（页面标题行的按钮或通知中心），都由来源自己改状态，再调 changed(来源) 广播 qp:voice-switch，两边一起刷新。
 *   3. 播报通知：来源每读出一条（实盘），调 notify({source, key, minute, text}) 广播 qp:broadcast，通知中心收成卡片，
 *      人不在那个页时弹出来，点了跳过去定位。
 *   4. 浏览器拦住出声（2026-11-23）：浏览器要页面先被点过才允许出声，刷新后没点过、或站点在浏览器眼里"不常出声"时，
 *      播放会被拦下（NotAllowedError），原来各播放器静静失败、整天没声音也没人知道。播放器碰到就调 blocked(来源)，总线进入「暂停」：
 *      页面上方挂一条提示（「恢复语音」按钮，一直挂到恢复；各路语音开关都关掉时也收掉、解除暂停），通知中心语音那排标题变成提示、带「恢复」按钮；
 *      暂停期间各播放器的实盘播报只记下最新一句、不出声（卡片照出）。只有点「恢复语音」/「恢复」、或拨开某路语音开关才调 restore()：
 *      依次调各来源登记的 unlock()（解锁播放器）和 replay()（补读刚才被拦下、还没过时的那句）。
 *      不在页面任意点击时恢复（11-23 用户定）：随手一点就出声，在办公室等不方便出声的地方会吵到人；浏览器自己在任意点击后
 *      就放行了，所以「只认按钮」靠的是这里的暂停状态，各播放器出声前都要看 isBlocked()。点卡片 ▶、开演练这类点名播放不受暂停影响。
 *      出声前统一拦（11-23 晚，审查报告 A2）：原来只在「新句子进队」那一刻看暂停，已经排着的句子轮到时照常出声，
 *      浏览器若已被随手一点放行就会响。现在在放号这一步拦：暂停中实盘来源的号一律不放（排着的、新来的都一样），
 *      给了 opts.onHeld 的摘出来调它，由播放器记下最新一句、恢复时补读；没给 onHeld 的（盘中解读报告提醒 amr、不带 opts 的旧调用）
 *      留在队里不放，恢复后接着放（带级别的照常按时限过期）；拿号时带 opts.named=true 的点名播放（点卡片 ▶、演练）照常放行。
 *      进入暂停时立即摘一遍（blocked 里 pump）。
 *   5. 总开关（2026-11-30 用户定，A股盯盘标题行并入通知中心）：通知中心右栏最上面一个总开关，下面是各路开关。
 *      记两样东西（本机存储 qp_voice_master_v1）：总开关开还是关，以及每一路的「选择」（用户想让它开还是关）。
 *      每一路实际出不出声 = 总开关开着，并且这一路的选择是开。各播放器内部「开没开」的判断一律不动：
 *      总线只是替用户批量拨各路登记的 setOn（拨的过程中各路照常调 changed，靠 batching 标记不当成用户操作），
 *      并在各路调 changed 时同步选择。规则：
 *      - 关总开关：开着的各路全部拨关，选择不变（通知中心的开关变灰、停在各自的选择位置）；
 *      - 开总开关：按选择恢复；选择全是关（或从没记过）时三路全开；
 *      - 总开关开着时拨某一路（通知中心或别处）：直接改这一路，同时记进选择；
 *      - 总开关关着时在别处打开了某一路（股指盯盘标题行、美股演练浮层等）：总开关跟着打开，这一路记为开，另外几路按选择恢复；
 *        在别处关掉某一路只改这一路的选择；
 *      - 第一次用（本机没有总开关的记录）：有任意一路开着，总开关算开，选择取各路现在的状态；都关着，总开关算关；
 *        各路登记先后不定（通知中心自己的那一路在页面加载完才登记），这次加载里登记进来的每一路都按这条重算；
 *      - 本地验收页（模板注入 QP_VOICE_START_MUTED）：这次加载总开关显示关，不把这次的全关写进存储，选择照读存储；
 *        用户在这次加载里第一次动开关之后照常存。
 *      总开关或选择变了广播 qp:voice-master（通知中心据此重画）；接口 masterOn() / setMaster(on) / wantOf(来源)。
 *   6. 设置项登记（同日）：register 的登记项可多带 settings（数组，每项 {key, label, options:[{value,label}], get(), set(值)}）
 *      与一句 note，通知中心右栏按登记表通用地画每一路的设置，不认识具体页面。
 *   7. 页面预热（2026-11-30）：电脑上的 Chrome / Edge 有一条规矩——页面在后台、而且这个页面从没放过任何音视频时，
 *      audio 元素的加载会被推迟到页面回到前台，play() 既不成功也不报错，一直挂着。11-29 起这些浏览器第一次点击时
 *      不再放无声音频（见 needsPlayerUnlock），用户点过页面、在第一句播报之前就切到别的标签页，之后每一句都挂满
 *      卡死保护的 30 秒被跳过，整天没声音（11-30 电脑 Chrome 卡死句数 687，之前每天 57～145）。
 *      所以在不需要播放器解锁的浏览器上（needsPlayerUnlock() 为 false），页面第一次「被用户点过并且在前台」时，
 *      用一个临时 audio 元素静音放一段 0.2 秒的无声 WAV，让页面算作「放过音视频」，之后在后台也能正常出声；播成功一次就不再做。
 *      必须静音、时长很短：静音的播放浏览器不会向系统登记「正在播放」，不会再出现 11-29 修掉的打断 QQ 音乐。
 *      触发时机：页面上的点击、按键这类用户操作（文档捕获阶段）、页面从后台回到前台、模块加载时各试一次，没成功下次再试。
 *      页面在后台时不做（做了也会被推迟）；浏览器支持 navigator.userActivation 时要求页面已经被点过（没点过的页面会被拒）。
 *      与语音开没开无关：用户之后再打开语音也不会踩这个坑。播放被拒或出错都只是等下次，不进暂停、不弹提示。
 * 只在浏览器里用；没有这个模块时各播放器照旧自己直接出声（老页面、测试沙箱不受影响）。
 */
window.QPVoiceBus = (function () {
    'use strict';

    var HOLD_MS = 45000;
    /** 紧急号（级别 0）的有效级别：比任何「级别 − 当前页 − 防饿死」算出来的都小，在哪一页都先放。 */
    var URGENT_EFFECTIVE = -10;
    /** 排队多久还没轮到就撤（按号自己的级别，不按加了当前页之后的级别）。 */
    var EXPIRE_MS = {0: 120000, 1: 120000, 2: 60000};
    /** 排队满这么久，有效级别再高一级（防饿死，见 effectiveLevel）。 */
    var AGE_MS = 30000;
    /** 大 Tab 路由名 → 这一页的语音来源（停在这一页时它整体高一级）。 */
    var TAB_SOURCE = {IntradayTimeline: 'itl', IndexOption: 'iow'};
    var queue = [];
    var current = null;
    var seq = 0;
    var pumping = false;
    var again = false;
    var sources = {};
    var order = [];

    /** 当前停在哪个大 Tab 对应的来源；不在这两页（或主控制器还没建好）返回 null。 */
    function pageSource() {
        var ctl = window._tabPageController;
        var tab = ctl && ctl.currentTab && ctl.currentTab.tabName;
        return TAB_SOURCE[tab] || null;
    }

    /**
     * 有效级别（数字越小越先）：自己的级别，当前页的来源减一；带级别的号排队满 AGE_MS 再减一（防饿死，2026-10-26 主控补：
     * A 股默认两组都是立刻播，停在A股盯盘页时它们整体最高，股指的一级若只看级别会一直插不进来、排满 120 秒被撤；
     * 等满 30 秒就和当前页的一级同级，按先到先放轮到它——别家的重要提醒最多晚 30 秒加一句话）。
     */
    function effectiveLevel(ticket, page, now) {
        if (ticket.level === 0) return URGENT_EFFECTIVE;   // 紧急：在哪一页都排最前（多条紧急之间先到先放）
        var aged = ticket.expireMs && now - ticket.at >= AGE_MS ? 1 : 0;
        return ticket.level - (page && ticket.source === page ? 1 : 0) - aged;
    }

    /** 撤掉排队过期的号，返回它们（之后统一调 onDrop，免得回调里再拿号时队列正在改）。 */
    function sweep(now) {
        var dropped = [];
        queue = queue.filter(function (t) {
            if (t.cancelled) return false;
            if (t.expireMs && now - t.at > t.expireMs) { dropped.push(t); return false; }
            return true;
        });
        return dropped;
    }

    /** 暂停中（见文件头第 4 条）：摘出实盘来源里给了 onHeld 的号（不带点名标记），之后统一调 onHeld；没给的留在队里等恢复。 */
    function holdLive() {
        if (!isBlocked()) return [];
        var held = [];
        queue = queue.filter(function (t) {
            if (t.cancelled || t.named || typeof t.onHeld !== 'function') return true;
            held.push(t);
            return false;
        });
        return held;
    }

    /** 等待中有效级别最高的号（数字越小越高），同级取先到的；暂停中只在点名播放里挑（其余等恢复）。 */
    function pick(now) {
        var page = pageSource();
        var paused = isBlocked();
        var best = -1;
        queue.forEach(function (t, i) {
            if (paused && !t.named) return;
            if (best < 0) { best = i; return; }
            var a = effectiveLevel(t, page, now), b = effectiveLevel(queue[best], page, now);
            if (a < b || (a === b && t.seq < queue[best].seq)) best = i;
        });
        return best < 0 ? null : queue.splice(best, 1)[0];
    }

    function step() {
        holdLive().forEach(function (t) {
            t.done = true;
            try { t.onHeld(); } catch (e) { /* 来源自己的记下逻辑出错不影响别家 */ }
        });
        if (current) return;
        var now = Date.now();
        var dropped = sweep(now);
        dropped.forEach(function (t) {
            t.done = true;
            if (typeof t.onDrop === 'function') {
                try { t.onDrop(); } catch (e) { /* 来源自己的跳过逻辑出错不影响别家 */ }
            }
        });
        if (current) return;   // 回调里来源拿了号并立刻轮到了
        var ticket = pick(now);
        if (!ticket) return;
        current = ticket;
        ticket.timer = window.setTimeout(function () {
            // 拿着号超过 HOLD_MS 没还：强制放行，记进语音回执（某个播放器在卡，播报及时性监控 2.6）
            if (window.QPVoiceReceipt && !ticket.done) {
                try { window.QPVoiceReceipt.count(ticket.source, 'forced'); } catch (e) { /* 回执出错不影响放行 */ }
            }
            finish(ticket);
        }, HOLD_MS);
        try {
            ticket.start(function release() { finish(ticket); });
        } catch (e) {
            finish(ticket);
        }
    }

    /** 放行下一个号；回调里再拿号、交号引起的重入合并成循环，不递归。 */
    function pump() {
        if (pumping) { again = true; return; }
        pumping = true;
        try {
            do { again = false; step(); } while (again);
        } finally {
            pumping = false;
        }
    }

    function finish(ticket) {
        if (ticket.done) return;
        ticket.done = true;
        if (ticket.timer) window.clearTimeout(ticket.timer);
        if (current === ticket) {
            current = null;
            pump();
        }
    }

    /**
     * 排队出声：轮到时调 ``start(release)``；返回取消函数（没轮到就撤号，正在读就当读完放行）。
     * ``opts``（可选）：``level`` 0 紧急 / 1 重要 / 2 一般（缺省 2）；``onDrop`` 排队过期被撤时调一次（读不到了，播放器跳下一条）。
     * 0 紧急（2026-11-23，股指秒级「确认」：持续放量拉升、该动手了）：在哪一页都排最前，不加当前页、不看防饿死；正在读的那句照样读完。
     * ``named``：点名播放（点卡片 ▶、演练），暂停中照常放；``onHeld``：暂停中这个实盘号被摘下时调一次（没给就留在队里等恢复）。
     * onHeld / onDrop 可能在 request 返回之前就被调到（暂停中拿号），播放器别在 request 返回后再覆盖自己的状态。
     * 不带 opts 的号不过期。
     */
    function request(source, start, opts) {
        var level = opts && (opts.level === 0 || opts.level === 1) ? opts.level : 2;
        var ticket = {source: source, start: start, cancelled: false, done: false, timer: null,
                      level: level, at: Date.now(), seq: ++seq,
                      expireMs: opts ? EXPIRE_MS[level] : 0, onDrop: opts && opts.onDrop,
                      hasOpts: !!opts, named: !!(opts && opts.named), onHeld: opts && opts.onHeld};
        queue.push(ticket);
        pump();
        return function cancel() {
            ticket.cancelled = true;
            if (current === ticket) finish(ticket);
        };
    }

    /** 某个来源要清空：撤掉它所有还在排的号（正在读的由来源自己停下后 release）。 */
    function drop(source) {
        queue.forEach(function (t) { if (t.source === source) t.cancelled = true; });
    }

    function register(source, entry) {
        if (!sources[source]) order.push(source);
        sources[source] = entry;
        reconcile(source);
        emit('qp:voice-switch', {source: source});
        if (isBlocked() && !anyOn()) clearPause();
    }

    function list() {
        return order.map(function (k) { return {source: k, entry: sources[k]}; });
    }

    function emit(name, detail) {
        try {
            window.document.dispatchEvent(new window.CustomEvent(name, {detail: detail}));
        } catch (e) { /* 老浏览器没有 CustomEvent 时只是不通知 */ }
    }

    /** 某一路的开关变了（各路自己调）：总开关批量拨的过程中只广播；否则是用户操作，按文件头第 5 条同步选择与总开关。 */
    function changed(source) {
        if (!batching && sources[source]) userChanged(source);
        emit('qp:voice-switch', {source: source});
        if (isBlocked() && !anyOn()) clearPause();   // 各路语音都关了：不用再等恢复，提示收掉（不想出声的人关掉语音即可）
    }

    /* ===== 总开关（见文件头第 5 条）===== */
    var MASTER_KEY = 'qp_voice_master_v1';
    var master = null;        // {on, wants: {来源: bool}}；第一次用到时从存储读
    var migrating = false;    // 本机没有总开关记录：这次加载里登记进来的每一路按「有一路开着就算开」重算
    var mutedLoad = false;    // 本地验收页这次加载先关：用户动开关之前不写存储
    var batching = false;     // 总开关正在替用户批量拨各路（各路的 changed 不当成用户操作）

    function sourceOn(key) {
        var entry = sources[key];
        return !!entry && (typeof entry.isOn !== 'function' || !!entry.isOn());
    }

    function loadMaster() {
        if (master) return master;
        var saved = null;
        try { saved = JSON.parse(window.localStorage.getItem(MASTER_KEY) || 'null'); } catch (e) { saved = null; }
        var wants = {};
        if (saved && saved.wants && typeof saved.wants === 'object') {
            Object.keys(saved.wants).forEach(function (k) { wants[k] = saved.wants[k] === true; });
        }
        mutedLoad = window.QP_VOICE_START_MUTED === true;
        migrating = !(saved && typeof saved.on === 'boolean');
        master = {on: mutedLoad ? false : !!(saved && saved.on === true), wants: wants};
        return master;
    }

    function saveMaster() {
        if (mutedLoad || !master) return;
        try { window.localStorage.setItem(MASTER_KEY, JSON.stringify({on: master.on, wants: master.wants})); } catch (e) { /* 只在本次有效 */ }
    }

    /** 替用户拨某一路（不当成用户操作）；拨完以这一路自己报的状态为准。 */
    function applyTo(key, on) {
        var entry = sources[key];
        if (!entry || typeof entry.setOn !== 'function' || sourceOn(key) === on) return;
        batching = true;
        try { entry.setOn(on); } catch (e) { /* 一家拨失败不影响别家 */ } finally { batching = false; }
    }

    /** 新登记进来一路：对上总开关与选择（第一次用时按现状推算总开关）。 */
    function reconcile(key) {
        var m = loadMaster();
        if (mutedLoad) return;   // 这次加载各路都被模板先关了：现状不代表用户的选择，不推算、不改
        var on = sourceOn(key);
        if (migrating) {
            m.wants[key] = on;
            m.on = Object.keys(m.wants).some(function (k) { return m.wants[k]; });
            saveMaster();
            return;
        }
        if (m.on) {
            if (m.wants[key] !== on) { m.wants[key] = on; saveMaster(); }
            return;
        }
        if (!(key in m.wants)) { m.wants[key] = on; saveMaster(); }   // 总开关关着时新出现的一路：记下它自己的状态，再静音
        if (on) applyTo(key, false);
    }

    /** 用户拨了某一路（通知中心或别处）。 */
    function userChanged(key) {
        var m = loadMaster();
        mutedLoad = false;
        migrating = false;
        var on = sourceOn(key);
        m.wants[key] = on;
        if (!m.on && on) {
            m.on = true;   // 总开关关着时在别处打开了一路：总开关跟着打开，另外几路按选择恢复
            order.forEach(function (k) { if (k !== key && m.wants[k]) applyTo(k, true); });
        }
        saveMaster();
        emit('qp:voice-master', {on: m.on, source: key});
    }

    function masterOn() { return loadMaster().on; }

    /** 某一路的选择（总开关关着时通知中心按它画开关位置）；没记过时取这一路现在的状态。 */
    function wantOf(key) {
        var m = loadMaster();
        return key in m.wants ? m.wants[key] : sourceOn(key);
    }

    /** 拨总开关（在用户点击里调）：关 = 开着的各路全部拨关、选择不变；开 = 按选择恢复，选择全关或没记过时全开。 */
    function setMaster(on) {
        var m = loadMaster();
        mutedLoad = false;
        migrating = false;
        on = !!on;
        if (!on) {
            order.forEach(function (k) { if (sourceOn(k)) m.wants[k] = true; });
            m.on = false;
            order.forEach(function (k) { applyTo(k, false); });
        } else {
            var any = order.some(function (k) { return m.wants[k]; });
            if (!any) order.forEach(function (k) { m.wants[k] = true; });
            m.on = true;
            order.forEach(function (k) { applyTo(k, !!m.wants[k]); });
            restore();   // 开 = 要出声：解除浏览器拦截的暂停（没在暂停时什么也不做）
        }
        saveMaster();
        emit('qp:voice-master', {on: m.on});
        emit('qp:voice-switch', {source: null});
        if (isBlocked() && !anyOn()) clearPause();
    }

    function notify(item) { if (item && item.source) emit('qp:broadcast', item); }

    /** 此刻有没有哪一家拿着号在出声：开关的确认语（点击里直接出声、不排队）据此判断要不要说，别家正读时不插话。 */
    function isBusy() { return !!current; }

    /**
     * 这个浏览器要不要「在点击里先用同一个播放器放一段无声音频」才放行之后的播报（各播放器的 unlock 据此决定放不放）。
     * 只有 WebKit 内核要：Mac 上的 Safari，以及 iPhone、iPad 上的所有浏览器（那里的 Chrome 也是 WebKit）。
     * 电脑上的 Chrome、Edge、Firefox 按「这个页面被点过」整页放行，不需要；在这些浏览器上放无声音频不但没用，
     * 还会让浏览器在系统里登记成「正在播放」，Mac 上正放着的 QQ 音乐随之暂停（2026-11-29 用户反馈：打开网页一点，歌就停了，
     * 原来第一次点击会一口气放 9 段无声音频）。
     */
    function needsPlayerUnlock() {
        var nav = window.navigator || {};
        var ua = String(nav.userAgent || '');
        if (/iPad|iPhone|iPod/.test(ua) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1)) return true;
        return /AppleWebKit\//.test(ua) && /Safari\//.test(ua) && !/Chrome\/|Chromium\/|Edg\/|OPR\//.test(ua);
    }

    /* ===== 浏览器拦住出声（见文件头第 4 条）===== */
    var HINT_ID = 'qp-voice-hint';
    var HINT_TEXT = '\u6D4F\u89C8\u5668\u62E6\u4F4F\u4E86\u8BED\u97F3\u64AD\u62A5\uFF0C\u81EA\u52A8\u64AD\u62A5\u5DF2\u6682\u505C';   // 浏览器拦住了语音播报，自动播报已暂停
    var RESTORE_TEXT = '\u6062\u590D\u8BED\u97F3';   // 恢复语音
    var UNBLOCK_TEXT = '\u8BED\u97F3\u64AD\u62A5\u5DF2\u6062\u590D';   // 语音播报已恢复
    var blockedSources = {};

    function isBlocked() { return Object.keys(blockedSources).length > 0; }

    /** 有没有哪一路语音开着。 */
    function anyOn() {
        return order.some(function (key) {
            var entry = sources[key];
            return !!entry && (typeof entry.isOn !== 'function' || entry.isOn());
        });
    }

    /** 页面上方的提示条（样式同缩放提示 .qp-zoom-hint）：一个「恢复语音」按钮。 */
    function showHint() {
        var doc = window.document;
        if (!doc || !doc.body) return;
        var el = doc.getElementById(HINT_ID);
        if (!el) {
            el = doc.createElement('div');
            el.id = HINT_ID;
            el.className = 'qp-zoom-hint qp-voice-hint';
            el.setAttribute('role', 'alert');
            el.innerHTML = '<span>' + HINT_TEXT + '</span>' +
                '<button type="button" class="vh-restore">' + RESTORE_TEXT + '</button>';
            el.addEventListener('click', function (e) {
                var btn = e.target && e.target.closest ? e.target.closest('.vh-restore') : null;
                if (btn) restore();
            });
            doc.body.appendChild(el);
        }
        el.classList.add('show');
    }

    function hideHint() {
        var el = window.document && window.document.getElementById(HINT_ID);
        if (el && el.parentNode) el.parentNode.removeChild(el);
    }

    /** 某个来源的播放被浏览器拦下：进入暂停、挂提示，等用户点「恢复语音」。 */
    function blocked(source) {
        var first = !isBlocked();
        blockedSources[source || '?'] = true;
        showHint();
        if (first) emit('qp:voice-blocked', {source: source});
        pump();   // 排着的实盘号立即摘下、交给各播放器记下（11-23 晚）
    }

    /** 不补读地解除暂停（各路语音都被关掉时）。 */
    function clearPause() {
        var was = Object.keys(blockedSources);
        blockedSources = {};
        hideHint();
        emit('qp:voice-unblocked', {sources: was});
        pump();
    }

    /** 用户点了「恢复语音」或拨开了语音开关（都在点击里调）：解锁开着的各来源、补读被拦下的那句，解除暂停。没在暂停时什么也不做。 */
    function restore() {
        if (!isBlocked()) return false;
        var was = Object.keys(blockedSources);
        blockedSources = {};
        hideHint();
        order.forEach(function (key) {
            var entry = sources[key];
            if (!entry || (typeof entry.isOn === 'function' && !entry.isOn())) return;
            try { if (typeof entry.unlock === 'function') entry.unlock(); } catch (e) { /* 一家解锁失败不影响别家 */ }
        });
        was.forEach(function (key) {
            var entry = sources[key];
            try { if (entry && typeof entry.replay === 'function') entry.replay(); } catch (e) { /* 补读失败就算了 */ }
        });
        emit('qp:voice-unblocked', {sources: was});
        if (typeof window.showQpToast === 'function') window.showQpToast(UNBLOCK_TEXT, 2500);
        pump();   // 暂停中留着的旧调用号接着放
        return true;
    }

    /* ===== 页面预热（见文件头第 7 条）===== */
    /** 会给页面「用户点过」身份的操作（鼠标按下、按键、触摸抬起等），加上 click 兜底。 */
    var WARM_EVENTS = ['pointerdown', 'mousedown', 'pointerup', 'touchend', 'keydown', 'click'];
    var WARM_MS = 200;
    var warmed = false;
    var warming = false;
    var warmHooked = false;
    var warmSrc = '';
    var warmAudio = null;   // 留住正在放的临时元素，放完再放手

    /** 一段 WARM_MS 毫秒的无声 WAV（8kHz 单声道 16 位），转成 data: 地址，只生成一次。 */
    function silentWavSrc() {
        if (warmSrc) return warmSrc;
        var rate = 8000, n = Math.round(rate * WARM_MS / 1000), dataBytes = n * 2;
        var head = [];
        var str = function (s) { for (var i = 0; i < s.length; i += 1) head.push(s.charCodeAt(i)); };
        var u32 = function (v) { head.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >> 24) & 255); };
        var u16 = function (v) { head.push(v & 255, (v >> 8) & 255); };
        str('RIFF'); u32(36 + dataBytes); str('WAVE'); str('fmt '); u32(16); u16(1); u16(1);
        u32(rate); u32(rate * 2); u16(2); u16(16); str('data'); u32(dataBytes);
        var bin = String.fromCharCode.apply(null, head) + new Array(dataBytes + 1).join('\u0000');
        warmSrc = 'data:audio/wav;base64,' + window.btoa(bin);
        return warmSrc;
    }

    function onWarmEvent() { warmUp(true); }
    function onWarmVisible() { if (!window.document.hidden) warmUp(false); }

    function unhookWarm() {
        if (!warmHooked) return;
        warmHooked = false;
        var doc = window.document;
        if (typeof doc.removeEventListener !== 'function') return;
        WARM_EVENTS.forEach(function (name) { doc.removeEventListener(name, onWarmEvent, true); });
        doc.removeEventListener('visibilitychange', onWarmVisible);
    }

    /** 试一次预热；fromGesture 表示在用户操作的事件里调（不支持 userActivation 的浏览器只在这里试）。 */
    function warmUp(fromGesture) {
        if (warmed || warming) return;
        var doc = window.document;
        if (!doc || doc.hidden) return;
        var act = window.navigator && window.navigator.userActivation;
        if (act ? !act.hasBeenActive : !fromGesture) return;
        if (typeof window.Audio !== 'function') return;
        var a = null, p = null;
        try {
            a = new window.Audio();
            a.muted = true;
            a.volume = 0;
            a.src = silentWavSrc();
            p = a.play();
        } catch (e) {
            return;   // 等下次触发
        }
        var done = function () { warmed = true; warming = false; unhookWarm(); };
        if (!p || typeof p.then !== 'function') { done(); return; }   // 老浏览器 play() 不返回 Promise
        warming = true;
        warmAudio = a;
        var release = function () { if (warmAudio === a) warmAudio = null; };
        try { a.onended = release; } catch (e) { /* 留着也无妨 */ }
        p.then(done, function () { warming = false; release(); });
    }

    function hookWarm() {
        var doc = window.document;
        if (!doc || typeof doc.addEventListener !== 'function' || needsPlayerUnlock()) return;
        warmHooked = true;
        WARM_EVENTS.forEach(function (name) { doc.addEventListener(name, onWarmEvent, true); });
        doc.addEventListener('visibilitychange', onWarmVisible);
        warmUp(false);
    }

    hookWarm();

    return {request: request, drop: drop, register: register, list: list, changed: changed, notify: notify, isBusy: isBusy,
            needsPlayerUnlock: needsPlayerUnlock, blocked: blocked, isBlocked: isBlocked, restore: restore, anyOn: anyOn,
            masterOn: masterOn, setMaster: setMaster, wantOf: wantOf, MASTER_KEY: MASTER_KEY,
            EXPIRE_MS: EXPIRE_MS, AGE_MS: AGE_MS, TAB_SOURCE: TAB_SOURCE,
            _state: function () {
                return {queued: queue.filter(function (t) { return !t.cancelled; }).length, current: current && current.source,
                        page: pageSource(), warmed: warmed};
            }};
})();
