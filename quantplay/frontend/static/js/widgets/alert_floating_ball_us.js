/** 短线精灵悬浮球的美股「AI 盯盘」页签数据入口（2026-10-08，P0-美股K线AI盯盘 S2 Demo）。
 *
 * 核心期权盯盘条（tabs/us_market/kline_ai_strip.js）每次刷新调用
 * `AlertFloatingBall.setUsKlineAiEvents(events, {live, minute})`：
 * - 实时（live=true）：逐条按事件号幂等加入「AI 盯盘」页签。推送与升级计未读、闪横条，语音开着且事件在 90 秒内的才播，
 *   音频取服务端 edge-tts（`/api/us_market/kline_ai/audio/<id>`），失败回退浏览器朗读；复核的撤销、降级、恢复
 *   只记一条已读，不播报、不加未读、不闪（2026-10-08 用户拍板，方案 10.8）。
 * - 分钟回放（live=false）：页签改为显示游标前的只读列表，不计未读、不闪、不播；回到实时后恢复原列表。
 * - 演练（live=true 且带 rehearsal，方案 10.11）：先把实时列表收起来，演练条目进一份只在内存里的列表，事件号加 `usai-rh-`
 *   前缀，存本机时仍写回实时列表（不污染）。rehearsal.reset 时把当前可见事件整体记为已读历史；之后的事件走上面实时那条
 *   路径，只是「90 秒内才播」按演练时钟算：事件时间戳换算成「墙钟此刻 − 事件距游标的秒数」。
 *   `setUsKlineAiRehearsal(false)` 结束演练：恢复实时列表、清掉演练事件号、清空语音队列并停掉正在播的那条。
 * 交易日按美东口径由盯盘接口给出，不经过 A 股的 /api/alerts/recent。
 *
 * 「盘面解读」页签（2026-10-12）：核心期权左侧盘面解读面板（tabs/us_market/sector_watch_panel.js）每次取到实盘数据后调用
 * `AlertFloatingBall.setUsSectorWatchFeed(feed, {live})`，feed 是板块卡片的新开与状态 / 类型变化（只改文字的更新不在里面）。
 * 实时（live=true）：按事件号幂等加入，计未读、闪横条，语音开着且变化发生在 90 秒内的才播（「盘面，网络安全，多转空，初现，重点」），
 * 音频取 `/api/us_market/sector_watch/audio/<id>`，失败回退浏览器朗读；与 AI 盯盘共用同一个语音开关和播报队列，不会两条同时响。
 * 回看某一刻、历史日、实盘演练（live=false）：不动列表、不播。
 */
(function () {
    'use strict';
    var Ball = typeof window !== 'undefined' ? window.AlertFloatingBall : null;
    if (!Ball) return;

    function ticker(code) {
        return String(code || '').replace(/^US\./, '');
    }

    function body(event) {
        if (event.kind === '推送') {
            return ticker(event.stock_code) + ' ' + event.dir + ' · ' + event.level
                + (event.pattern ? ' · ' + event.pattern : '') + (event.reason ? '：' + event.reason : '');
        }
        return '复核 ' + ticker(event.stock_code) + ' ' + event.kind
            + (event.detail ? '（' + event.detail + '）' : '') + (event.reason ? '：' + event.reason : '');
    }

    var SILENT_KINDS = {'纠正': true, '降级': true, '恢复': true};
    var MAX_KEEP = 50;  // 与悬浮球本体每种类型最多保留的条数一致

    function secondsOfDay(text) {
        var parts = String(text || '').split(':').map(Number);
        return parts.length >= 2 && parts.every(isFinite) ? parts[0] * 3600 + parts[1] * 60 + (parts[2] || 0) : NaN;
    }

    /** 悬浮球里的事件号：演练加前缀并登记，结束时整批清掉。 */
    Ball.prototype._usaiId = function (event) {
        var rehearsal = this._usaiRehearsal;
        var id = (rehearsal ? 'usai-rh-' : 'usai-') + event.id;
        if (rehearsal) rehearsal.ids[id] = true;
        return id;
    };

    /** 不打扰的复核结论：直接记成已读条目，不走 addAlert（它会闪横条、计未读、排语音）。 */
    Ball.prototype._addSilentUsai = function (event, ts) {
        var id = this._usaiId(event);
        if (this._eventIds[id]) return;
        this._eventIds[id] = true;
        this._alerts.usai.push({event_id: id, body: body(event), time: event.et_second, ts: ts || event.ts, read: true,
            threshold: null});
        if (this._alerts.usai.length > MAX_KEEP) this._alerts.usai = this._alerts.usai.slice(-MAX_KEEP);
        this._saveState();
        if (this._expanded && this._activeTab === 'usai') this._renderAlerts();
    };

    /** 存本机时演练列表不落盘：临时换回实时列表再存。 */
    var baseSaveState = Ball.prototype._saveState;
    Ball.prototype._saveState = function () {
        var rehearsal = this._usaiRehearsal;
        if (!rehearsal) return baseSaveState.call(this);
        var current = this._alerts.usai;
        this._alerts.usai = rehearsal.live;
        try { return baseSaveState.call(this); } finally { this._alerts.usai = current; }
    };

    Ball.prototype.setUsKlineAiRehearsal = function (on) {
        if (on && !this._usaiRehearsal) {
            this._usaiRehearsal = {live: this._alerts.usai, ids: {}};
            this._alerts.usai = [];
        } else if (!on && this._usaiRehearsal) {
            var rehearsal = this._usaiRehearsal;
            this._usaiRehearsal = null;
            this._alerts.usai = rehearsal.live;
            Object.keys(rehearsal.ids).forEach(function (id) { delete this._eventIds[id]; }, this);
            this._stopVoice();   // 清空排队、正在播的那条也停，并交回语音总线的号（原先不交号，总线要等 45 秒才放行别家）
            this._updateBar();
            if (this._expanded && this._activeTab === 'usai') this._renderAlerts();
        }
    };

    /** 演练：reset 时当前可见事件全部记为已读历史；否则新事件走实时路径，时间戳按演练时钟换算到墙钟。 */
    Ball.prototype._applyUsaiRehearsal = function (list, rehearsal) {
        this.setUsKlineAiRehearsal(true);
        this._usaiReplay = null;
        var self = this;
        var now = Date.now();
        if (rehearsal.reset) {
            Object.keys(this._usaiRehearsal.ids).forEach(function (id) { delete self._eventIds[id]; });
            this._usaiRehearsal.ids = {};
            this._alerts.usai = [];
        }
        list.forEach(function (event) {
            var age = rehearsal.nowSec - secondsOfDay(event.et_second);
            var ts = isFinite(age) ? now - Math.max(0, age) * 1000 : now;
            if (rehearsal.reset || SILENT_KINDS[event.kind]) self._addSilentUsai(event, ts);
            else self.addAlert('usai', body(event), event.et_second, ts, event.audio_url || '', self._usaiId(event), true);
        });
        this._updateBar();
        if (this._expanded && this._activeTab === 'usai') this._renderAlerts();
    };

    Ball.prototype.setUsKlineAiEvents = function (events, options) {
        var list = Array.isArray(events) ? events : [];
        if (options && options.live && options.rehearsal) {
            this._applyUsaiRehearsal(list, options.rehearsal);
            return;
        }
        if (this._usaiRehearsal) this.setUsKlineAiRehearsal(false);
        if (!options || !options.live) {
            this._usaiReplay = list.map(function (event) {
                return {event_id: 'usai-' + event.id, body: body(event), time: event.et_second, ts: event.ts, read: true};
            });
            if (this._expanded && this._activeTab === 'usai') this._renderAlerts();
            return;
        }
        var wasReplay = Boolean(this._usaiReplay);
        this._usaiReplay = null;
        var self = this;
        list.forEach(function (event) {
            if (SILENT_KINDS[event.kind]) self._addSilentUsai(event);
            else self.addAlert('usai', body(event), event.et_second, event.ts, event.audio_url || '', self._usaiId(event), true);
        });
        if (wasReplay && this._expanded && this._activeTab === 'usai') this._renderAlerts();
    };

    function sectorBody(item) {
        return item.board + ' ' + item.kind + ' · ' + item.status + (item.level === '重点' ? ' · 重点' : '');
    }

    /** 盘面解读的卡片变化：只在实时下加入「盘面解读」页签；按时间先后加，列表截断时留下的是最新的。 */
    Ball.prototype.setUsSectorWatchFeed = function (feed, options) {
        if (!options || !options.live || !Array.isArray(feed)) return;
        var self = this;
        feed.slice().sort(function (a, b) { return a.ts - b.ts || a.id - b.id; }).forEach(function (item) {
            self.addAlert('ussw', sectorBody(item), item.time, item.ts, item.audio_url || '', 'ussw-' + item.id, true);
        });
    };

    Ball.setUsSectorWatchFeed = function (feed, options) {
        if (Ball._instance) Ball._instance.setUsSectorWatchFeed(feed, options);
    };

    Ball.setUsKlineAiEvents = function (events, options) {
        if (Ball._instance) Ball._instance.setUsKlineAiEvents(events, options);
    };

    Ball.setUsKlineAiRehearsal = function (on) {
        if (Ball._instance) Ball._instance.setUsKlineAiRehearsal(on);
    };

    /** 演练浮层里的「打开语音」：与通知中心右栏「AI 盯盘」同一个开关（2026-11-30：原来调的 _toggleVoice 早已删掉，改调 _setVoice；
     *  它经语音总线 changed 同步右栏与总开关——总开关关着时在这里打开，总开关跟着打开）。 */
    Ball.setVoiceOn = function (on) {
        var instance = Ball._instance;
        if (!instance || Boolean(instance._voiceOn) === Boolean(on)) return;
        instance._setVoice(Boolean(on));
    };
})();
