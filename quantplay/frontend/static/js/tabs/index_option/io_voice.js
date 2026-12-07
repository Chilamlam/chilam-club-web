/**
 * 股指期权 · 语音播报的播放器（全站加载：后台通道 io_live_voice.js 在页面打开时建一个，股指期权页和演练共用它）。
 * 只播进语音的事件（一分钟合成一条的三问结论、开盘前强度最高的快讯）：开关打开后，每次取到当天的新数据，
 * 对比已经见过的条目，只读新出现的；打开开关、换交易日后的第一次只记下不读。点卡片上的 ▶ 直接读那一条。
 * 优先放后端 edge-tts 合成的 MP3（audio_url，经 QPTtsAudio 取：合成中会等到合成好，最多 3 秒），取不到或被浏览器拦截时用浏览器朗读。
 * 积压超过 3 条丢掉旧的。一句超过 30 秒没结束就当读完（11-23 加：防一次卡住整天不出声）；被浏览器拦下（页面没被点过）时报给语音总线，
 * 总线进入暂停、页面上方挂「恢复语音」按钮：暂停期间新来的只记下最新一句、不出声（卡片照出），点了按钮补读那句（11-23 用户定：不在任意点击时恢复）。
 * 浏览器只允许在用户点击里开始出声：打开开关时调 unlock()，在那一下点击里先放一段无声音频。
 * 演练（io_drill.js）借用这里的 play(一条, 播完回调) 逐条放、stop() 停下，排队规则由演练自己管。
 * 出声前在全站语音总线（widgets/voice_bus.js，来源 iow）排队，和题材强度、盘中解析不叠音；实盘读到的每一条往通知中心发一张卡片。
 * 排队级别（2026-10-26，股指盯盘第二轮第三期）：改变当下操作的为一级（levelOf：方向急动、方向快讯、指数突破、国家队宽基、
 *   午后提示、三问结论、开盘权重股个股利空（11-03 第三轮）、权重股成批异动（11-17 第四轮，成批且放量才进语音）、秒级苗头（11-23），以及后端标了 weight_news 的快讯），其余二级（含 11-03 加的下午偏离均价线）；
 *   停在股指盯盘页时总线再给本来源加一级。秒级「确认」（11-23）为紧急（0 级）：在哪一页都排最前，A 股盯盘页上不用再排在 A 股后面。
 *   排队太久没轮到被总线撤号时（二级 60 秒、一级 120 秒），当这一条读完，接着排下一条（演练的播完回调同样会被调到）；
 *   读完一条时先排下一条的号、再交回这一条的号，总线才能在几家之间按级别挑。
 * 11-23 晚审查后的修复（方案第十节、审查报告 A1、A2、B5）：
 *   - 自己的队列也按级别排（紧急 → 一级 → 二级，同级先到先读）：原来按到达先后排、只留最新 3 句，确认排在几句苗头后面要晚 6～16 秒，
 *     确认先到、后面又来 3 句苗头时确认直接被砍。现在积压超过 3 句时砍最旧的非紧急句，紧急句不砍；点卡片 ▶ 的点名句排最前、不参与排序和裁剪。
 *     队首那句还在总线上等号（没开口）时来了紧急句：撤回它的号、放回队里重排，紧急句先拿号（不然要等它轮到、读完）。
 *   - 暂停在出声前统一拦：实盘播报拿号时不带点名标记，总线在暂停中不放号、调 onHeld，这里记下最新到的一句、清掉排着的，恢复时补读；
 *     点卡片 ▶（say）和演练（play 直接调）是点名播放，照常出声。被浏览器拦下（NotAllowedError）后不再改用浏览器朗读重试
 *     （同样会被拦；在只放行朗读的浏览器上还会先读出来、恢复后又补读一遍）。
 *   - 预取：排着的前两句提前请求合成语音（QPTtsAudio.prefetch，同 A 股 timeline_voice 的 _prefetch），轮到时多半已合成好。
 *   - 30 秒卡死保护到点时停下正在放的音频和浏览器朗读，不和总线放号后的别家叠音。
 * 语音回执（widgets/voice_receipt.js，11-23 播报及时性监控一期）：实盘新句看到、轮到、音频到手、出声、被拦、撤号、卡死、
 *   改用浏览器朗读都记一笔（只在内存里加数，回执模块自己定时发）；点卡片 ▶ 和演练不记。回执出错不影响播放（rc 里吞掉）。
 */
window.IndexOptionVoice = (function () {
    'use strict';

    var STORE_KEY = 'iow-voice-v1';
    var MAX_PENDING = 3;
    var PREFETCH_AHEAD = 2;   // 排着的前几句提前请求合成
    var PREFETCH_KEEP = 40;   // 记住最近预取过的地址，不重复请求
    /** 一句超过这么久还没结束（取音频卡住、结束事件丢了）就当读完，接着读下一条（同 A 股盯盘 timeline_voice 的 STUCK_MS）。
     *  11-23 前没有这一条：一次卡住，这个播放器整天不再出声，通知中心照样有卡片。 */
    var STUCK_MS = 30000;
    /** 被浏览器拦下的那一句，多久以内解锁了还补读（再晚就过时了）。 */
    var REPLAY_MS = 90000;
    var SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';

    /** 要不要在点击里放一段无声音频解锁播放器：交给语音总线判断（只有 Safari 与苹果手机、平板上的浏览器要，电脑上的 Chrome 放了会打断
     *  QQ 音乐等正在放的歌，2026-11-29）；没有语音总线的老页面、沙箱照旧解锁。 */
    function needsPlayerUnlock() {
        var bus = window.QPVoiceBus;
        return !(bus && typeof bus.needsPlayerUnlock === 'function') || bus.needsPlayerUnlock();
    }
    /** 一级的事件类型（其余二级；快讯另看 detail.weight_news）。 */
    /** 紧急的事件类型（2026-11-23 用户定）：秒级「确认」——持续放量拉升、带优先看哪只期权，停在哪一页都排最前。 */
    var URGENT_TYPES = {idx_surge: 1};
    var LEVEL1_TYPES = {dir_burst: 1, dir_flash: 1, idx_breakout: 1, etf_team: 1, noon_brief: 1, read: 1, weight_gap: 1, weight_batch: 1,
                        idx_pulse: 1};

    /** 记一笔语音回执（实盘句才记：feed 给它打了 __rk）；回执模块没加载或出错都不影响播放。 */
    function rc(method, event) {
        var r = window.QPVoiceReceipt;
        if (!r || typeof r[method] !== 'function' || !event || !event.__rk) return;
        try { r[method].apply(r, ['iow', event.__rk].concat(Array.prototype.slice.call(arguments, 2))); } catch (e) { /* 只是少记一笔 */ }
    }
    function rcCount(kind, event) {
        var r = window.QPVoiceReceipt;
        if (!r || !event || !event.__rk) return;
        try { r.count('iow', kind, event.__rk); } catch (e) { /* 只是少记一笔 */ }
    }

    /** 这一条在全站语音总线里排几级：0 紧急、1 重要、2 一般。 */
    function levelOf(event) {
        var e = event || {};
        if (URGENT_TYPES[e.type]) return 0;
        if (LEVEL1_TYPES[e.type]) return 1;
        if (e.type === 'news' && (e.detail || {}).weight_news) return 1;
        return 2;
    }

    function Announcer() {
        this.on = true;   // 默认开（2026-10-26 用户定），只有用户主动关过才关
        try { this.on = JSON.parse(window.localStorage.getItem(STORE_KEY) || '{}').on !== false; } catch (e) { /* 默认开 */ }
        if (window.QP_VOICE_START_MUTED === true) this.on = false;   // 本地验收页：这次加载先关，不改存储（模板注入）
        this.audio = typeof Audio === 'function' ? new Audio() : null;
        this.queue = [];
        this.seen = null;
        this.day = null;
        this.busy = false;
        this.onState = null;
        this.stuckMs = STUCK_MS;   // 一句最长多久（测试可改小）
        this.lastBlocked = null;
        this.prefetched = [];
        this._arrival = 0;        // 到达序号：同级先到先读、记下「最新一句」都按它比
        this._waiting = null;     // 队首那句在总线上等号、还没开口：{event, cancel}
    }

    /** 到达序号（进队时打上；点名句为负数，排最前）。 */
    function arrivalOf(event) { return event && typeof event.__ioArrival === 'number' ? event.__ioArrival : 0; }

    /** 队列排序：点名句最前（按点的先后倒序：后点的先读），其余按级别、再按到达先后。 */
    function byPriority(a, b) {
        var na = !!a.__ioNamed, nb = !!b.__ioNamed;
        if (na !== nb) return na ? -1 : 1;
        if (na) return arrivalOf(a) - arrivalOf(b);
        var la = levelOf(a), lb = levelOf(b);
        return la !== lb ? la - lb : arrivalOf(a) - arrivalOf(b);
    }

    Announcer.prototype.setOn = function (on) {
        this.on = !!on;
        this.seen = null;
        this.queue = [];
        try { window.localStorage.setItem(STORE_KEY, JSON.stringify({on: this.on})); } catch (e) { /* 存不了就只在本次有效 */ }
    };

    Announcer.prototype.unlock = function () {
        if (this.audio && needsPlayerUnlock()) {
            this.audio.src = SILENT_WAV;
            var p = this.audio.play();
            if (p && p.catch) p.catch(function () {});
        }
    };

    /** 语音总线是不是在「被浏览器拦住、等用户点恢复」的暂停里（见 widgets/voice_bus.js 文件头第 4 条）。 */
    function paused() {
        var bus = window.QPVoiceBus;
        return !!(bus && typeof bus.isBlocked === 'function' && bus.isBlocked());
    }

    /** 新取到的当天事件：第一次只记下，之后只读新出现且进语音的（暂停中只记下最新一句，恢复时补读）。 */
    Announcer.prototype.feed = function (tradeDate, events, info) {
        var voiced = (events || []).filter(function (e) { return e.voice; });
        var keys = voiced.map(function (e) { return e.minute + '|' + e.key; });
        if (!this.on) return;
        if (this.seen === null || this.day !== tradeDate) {
            this.seen = new Set(keys);
            this.day = tradeDate;
            return;
        }
        var self = this;
        var hold = paused();
        voiced.forEach(function (e) {
            var key = e.minute + '|' + e.key;
            if (self.seen.has(key)) return;
            self.seen.add(key);
            e.__ioArrival = ++self._arrival;
            e.__rk = key;
            if (window.QPVoiceReceipt) {
                try {
                    window.QPVoiceReceipt.seen('iow', key, {via: info && info.via, minute: e.minute, writtenMs: e.written_ms});
                } catch (err) { /* 只是少记一笔 */ }
            }
            if (hold) { rcCount('blocked', e); self.lastBlocked = {event: e, at: Date.now()}; }
            else self.queue.push(e);
            if (hold) window.QPVoiceBus.blocked('iow');   // 登记上这一家：恢复时总线才会调它补读
            if (window.QPVoiceBus) {
                window.QPVoiceBus.notify({source: 'iow', key: key, minute: e.minute, tradeDate: tradeDate,
                                          text: e.voice_text || e.speech, title: e.type_name || ''});
            }
        });
        this._settle();
        this._preempt();
        this._next();
        this._prefetch();
    };

    /** 按级别排、积压超过 MAX_PENDING 句时砍最旧的非紧急实盘句（紧急句、点名句不砍）。 */
    Announcer.prototype._settle = function () {
        this.queue.sort(byPriority);
        var live = this.queue.filter(function (e) { return !e.__ioNamed; });
        var extra = live.length - MAX_PENDING;
        if (extra <= 0) return;
        var victims = live.filter(function (e) { return levelOf(e) > 0; })
            .sort(function (a, b) { return arrivalOf(a) - arrivalOf(b); }).slice(0, extra);
        victims.forEach(function (e) { rcCount('dropped', e); });
        this.queue = this.queue.filter(function (e) { return victims.indexOf(e) < 0; });
    };

    /** 队首那句还在总线上等号、没开口，而队里有比它级别高的紧急句：撤回它的号、放回队里重排，让紧急句先拿号。 */
    Announcer.prototype._preempt = function () {
        var w = this._waiting;
        if (!w || !this.queue.length || w.event.__ioNamed) return;
        var head = this.queue[0];
        if (head.__ioNamed || levelOf(head) !== 0 || levelOf(w.event) === 0) return;
        this._waiting = null;
        this._cancel = null;
        if (typeof w.cancel === 'function') w.cancel();
        this.busy = false;
        this.queue.push(w.event);
        this._settle();
    };

    /** 点名直接读（点卡片 ▶、恢复后补读）：排最前，暂停中照常出声。 */
    Announcer.prototype.say = function (event) {
        event.__ioNamed = true;
        event.__ioArrival = -(++this._arrival);   // 后点的排在先点的前面（同原来的 unshift）
        this.queue.push(event);
        this.queue.sort(byPriority);
        this._next();
    };

    /** 提前请求排在前面几句的合成语音（同 A 股 timeline_voice 的 _prefetch）；同一地址只请求一次。 */
    Announcer.prototype._prefetch = function () {
        if (!this.on || !window.QPTtsAudio || typeof window.QPTtsAudio.prefetch !== 'function') return;
        var self = this;
        this.queue.slice(0, PREFETCH_AHEAD).forEach(function (e) {
            if (!e.audio_url || self.prefetched.indexOf(e.audio_url) >= 0) return;
            self.prefetched.push(e.audio_url);
            if (self.prefetched.length > PREFETCH_KEEP) self.prefetched.shift();
            window.QPTtsAudio.prefetch(e.audio_url);
        });
    };

    /** 暂停中总线摘下了这一条实盘号：记下这一条和排着的里面最新到的那句（恢复时补读），排着的清掉。 */
    Announcer.prototype._hold = function (event) {
        var newest = this.queue.filter(function (e) { return !e.__ioNamed; }).concat([event])
            .reduce(function (a, b) { return arrivalOf(b) > arrivalOf(a) ? b : a; });
        var prev = this.lastBlocked;
        if (!prev || arrivalOf(newest) >= arrivalOf(prev.event)) this.lastBlocked = {event: newest, at: Date.now()};
        rcCount('blocked', event);
        this.queue.forEach(function (e) { if (!e.__ioNamed) rcCount('blocked', e); });   // 暂停中吞掉的
        this.queue = this.queue.filter(function (e) { return e.__ioNamed; });
        if (window.QPVoiceBus && typeof window.QPVoiceBus.blocked === 'function') window.QPVoiceBus.blocked('iow');
    };

    Announcer.prototype._state = function (state, text) {
        if (typeof this.onState === 'function') this.onState(state, text);
    };

    Announcer.prototype._next = function () {
        if (this.busy || !this.queue.length) return;
        var event = this.queue.shift();
        this.busy = true;
        var self = this;
        this._prefetch();
        this._request(event, function () { self.busy = false; self._next(); }, !!event.__ioNamed);
    };

    /** 放一条（演练直接调，算点名播放：暂停中照常出声）：先在全站语音总线排队，轮到了再出声；播完（或被停掉）交回。 */
    Announcer.prototype.play = function (event, done) {
        this._request(event, done, true);
    };

    /** 拿号出声；``named`` 为假是实盘播报：暂停中总线不放号、调 onHeld（记下、清队、接着走）。 */
    Announcer.prototype._request = function (event, done, named) {
        var self = this;
        var bus = window.QPVoiceBus;
        if (!bus) { this._play(event, done); return; }
        var settled = false;   // onHeld / onDrop 可能在 request 返回前就调到（暂停中）
        var waiting = {event: event, cancel: null};
        var cancel = bus.request('iow', function (release) {
            waiting.started = true;
            rc('turn', event);
            if (self._waiting === waiting) self._waiting = null;
            // 先让下一条排上号再交回这一条的号：总线放行时下一条和别家一起按级别比，不会每读完一句就让别家插进来
            self._play(event, function () { self._cancel = null; done(); release(); });
        }, {level: levelOf(event), named: !!named,
            onDrop: function () { settled = true; rcCount('dropped', event); self._settleWait(waiting); done(); },
            onHeld: function () { settled = true; self._settleWait(waiting); self._hold(event); done(); }});
        if (settled) return;
        waiting.cancel = cancel;
        this._cancel = cancel;
        if (!named && !waiting.started) this._waiting = waiting;
    };

    Announcer.prototype._settleWait = function (waiting) {
        if (this._waiting === waiting) this._waiting = null;
        if (this._cancel === waiting.cancel) this._cancel = null;
    };


    /** 真正出声：优先 MP3，放不了改浏览器朗读；播完（或放弃）只回调一次。超过 STUCK_MS 没结束就当读完（防卡死）；
     *  被浏览器拦下（NotAllowedError）时报给语音总线（弹提示、等用户点一下），这一句记下，解锁后补读。 */
    Announcer.prototype._play = function (event, done) {
        var self = this;
        var finished = false;
        var stuck = null;
        var finish = function () {
            if (finished) return;
            finished = true;
            if (stuck) window.clearTimeout(stuck);
            self._state('idle', '');
            done();
        };
        stuck = window.setTimeout(function () {
            // 卡死到点：先停下这一句的声音（音频、浏览器朗读），再交号，免得和总线放号后的别家叠音
            if (finished) return;
            self._token = null;
            if (self.audio) { self.audio.onended = null; self.audio.onerror = null; try { self.audio.pause(); } catch (e) { /* 无事可停 */ } }
            if (window.speechSynthesis && window.speechSynthesis.cancel) window.speechSynthesis.cancel();
            rcCount('stuck', event);
            finish();
        }, this.stuckMs);
        var text = event.voice_text || event.speech;   // 播报用短句（服务端 index_option_speech），卡片上的长句不读
        var fallback = function (error) {
            if (finished) return;
            // 被浏览器拦下：记下、进入暂停，不再改用浏览器朗读重试（11-23 晚）
            if (error && error.name === 'NotAllowedError') { self._blocked(event); finish(); return; }
            rcCount('fallback', event);
            self._speak(text, finish, event);
        };
        this._state('playing', event.minute + ' ' + text);
        if (!this.audio || !event.audio_url) { fallback(); return; }
        var spoken = false;
        var once = function (error) { if (!spoken) { spoken = true; fallback(error); } };
        var audio = this.audio;
        var token = this._token = {};
        var start = function (src) {
            if (finished || spoken || self._token !== token) return;   // 取音频期间被停掉或换成下一句
            audio.onended = finish;
            audio.onerror = once;
            audio.src = src;
            rc('audio', event);
            var p = audio.play();
            if (p && p.then) p.then(function () { rc('played', event); }, once);
            else rc('played', event);
        };
        if (window.QPTtsAudio) window.QPTtsAudio.load(event.audio_url).then(start, once);
        else start(event.audio_url);
    };

    /** 停下正在放的、清空排队（演练结束时用）。 */
    Announcer.prototype.stop = function () {
        this.queue.forEach(function (e) { if (!e.__ioNamed) rcCount('cleared', e); });
        this.queue = [];
        this.busy = false;
        this._waiting = null;
        if (window.QPVoiceBus) window.QPVoiceBus.drop('iow');
        if (this._cancel) { this._cancel(); this._cancel = null; }
        this._token = null;
        if (this.audio) {
            this.audio.onended = null;
            this.audio.onerror = null;
            this.audio.pause();
        }
        if (window.speechSynthesis && window.speechSynthesis.cancel) window.speechSynthesis.cancel();
        this._state('idle', '');
    };

    Announcer.prototype._speak = function (text, done, event) {
        if (!window.speechSynthesis || typeof SpeechSynthesisUtterance !== 'function') { done(); return; }
        var self = this;
        var u = new SpeechSynthesisUtterance(text);
        u.lang = 'zh-CN';
        u.onend = done;
        u.onstart = function () { rc('audio', event); rc('played', event); };
        u.onerror = function (e) {
            if (e && e.error === 'not-allowed' && event) self._blocked(event);   // 浏览器朗读同样被拦
            else rcCount('fallback_fail', event);
            done();
        };
        window.speechSynthesis.speak(u);
    };

    /** 这一句被浏览器拦下：记下来（解锁后补读），排着的实盘播报丢掉（暂停中不再试着出声），报给语音总线。 */
    Announcer.prototype._blocked = function (event) {
        this.lastBlocked = {event: event, at: Date.now()};
        rcCount('blocked', event);
        this.queue.forEach(function (e) { if (!e.__ioNamed) rcCount('blocked', e); });
        this.queue = this.queue.filter(function (e) { return e.__ioNamed; });
        if (window.QPVoiceBus && typeof window.QPVoiceBus.blocked === 'function') window.QPVoiceBus.blocked('iow');
    };

    /** 用户点了「恢复语音」、解锁之后：刚才被拦下（或暂停中记下）的那句还没过时就补读。 */
    Announcer.prototype.replayBlocked = function () {
        var item = this.lastBlocked;
        this.lastBlocked = null;
        if (item && this.on && Date.now() - item.at <= REPLAY_MS) this.say(item.event);
    };

    return {Announcer: Announcer, levelOf: levelOf};
})();
