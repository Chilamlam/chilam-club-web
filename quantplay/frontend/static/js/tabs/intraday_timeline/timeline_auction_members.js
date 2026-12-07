/**
 * A股盯盘右栏「竞价题材成分股」（2026-11-07）：左栏竞价解读里点的方向，它的成分股列在这里。
 * 表与整体情绪的方向成分股同一份（/api/filter_table?filter_key=ai_read_members，请求带 codes，列设置与归类排序共用存储键）。
 * 宿主把点的方向经 set() 交进来（方向名、代码、副标题、点的时候顶部的交易日）；timeline_right_tabs.js 在看得见时调 load()：
 * 同地址 5 秒内不重复取、没变回 304，回放分钟跟右栏其他表（地址带 replay_minute，同一分钟不重取）。
 * 还没点过方向、或顶部已换到别的交易日时只写一行提示，不取数（那一天的方向和成分股不是这一批）。
 */
window.IntradayTimelineAuctionMembers = (function () {
    'use strict';

    var FILTER_KEY = 'ai_read_members';
    var TABLE_TITLE = '竞价题材成分股';
    var TABLE_ID = 'itl-auction-members-table';
    var MIN_GAP_MS = 5000;
    var IDLE_TEXT = '还没选题材：点左栏「竞价解读」里的方向，这里列它的成分股';
    var OTHER_DAY_TEXT = '顶部换了交易日：重新点左栏「竞价解读」里的方向';

    function esc(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function now() { return window.performance && window.performance.now ? window.performance.now() : Date.now(); }

    function knownEtag(url) {
        var meta = window.QP && typeof window.QP.fetchMeta === 'function' ? window.QP.fetchMeta(url) : null;
        return (meta && meta.etag) || null;
    }

    // 竞价快照回溯的时点不在地址里（QP.fetchJson 发请求时才拼），同一份数据按「地址 + 回放签名」认
    function requestKey(url) {
        var sig = window.QP && typeof window.QP.replaySignature === 'function' ? window.QP.replaySignature() : 'off';
        return url + '|' + sig;
    }

    class Panel {
        /** host = 面板元素；opts = {getAsOf()} 当前回放分钟。 */
        constructor(host, opts) {
            this.host = host;
            this.opts = opts || {};
            this.pick = null;
            this.view = null;
            this.last = null;       // {key, data, etag}：最近一次成功的响应
            this.inflight = '';
            this.startedAt = 0;
            this.seq = 0;
            this.host.innerHTML = '<div class="sct-root"><div class="sct-head" data-amem-head></div>'
                + '<div id="' + TABLE_ID + '" class="sct-body"></div></div>';
            this.head = this.host.querySelector('[data-amem-head]');
            this.body = this.host.querySelector('#' + TABLE_ID);
            this._idle(IDLE_TEXT);
        }

        /** 换方向：{dir, codes, subtitle, tradeDate}。取数由调用方接着触发（load）。 */
        set(pick) {
            this.pick = pick || null;
            this._reset();
        }

        /** 按顶部交易日取当前方向的表；返回的 Promise 失败表示这轮没取到（右栏据此判断新鲜度）。 */
        load(tradeDate) {
            var date = tradeDate || '';
            if (!this.pick) { this._idle(IDLE_TEXT); return Promise.resolve(); }
            if (this.pick.tradeDate !== date) { this._idle(OTHER_DAY_TEXT); return Promise.resolve(); }
            if (!window.FilterTableView || !window.QP || !window.QP.fetchJson) return Promise.resolve();
            var url = this._url(date), key = requestKey(url), asOf = this._asOf();
            if (this.inflight === key) return Promise.resolve();
            var last = this.last, same = !!(last && last.key === key);
            if (same && (asOf || Date.now() - this.startedAt < MIN_GAP_MS)) return Promise.resolve();   // 同一分钟的表不会变
            this._showPick();
            // 手上的表正是这个地址当前 ETag 的内容才条件请求：整体情绪那边先取到新版本时这里要拿全量
            var reuse = same && !!last.data && last.etag === knownEtag(url);
            if (!reuse) {
                if (!this.view) this.view = window.FilterTableView.create({rootId: TABLE_ID, prefix: TABLE_ID});
                if (!last || !asOf) this.view.showLoading();   // 回放一分钟一分钟走时留着上一分钟的表（标题行写着分钟），不闪
            }
            var seq = ++this.seq, started = now();
            this.inflight = key;
            this.startedAt = Date.now();
            return window.QP.fetchJson(url, {etag: reuse}).then((data) => {
                if (seq !== this.seq) return;
                this.inflight = '';
                if (data === window.QP.NOT_MODIFIED) return;
                data = data || {cols: [], rows: []};
                this.last = {key: key, data: data, etag: knownEtag(url)};
                this._paint(data, url, Math.round(now() - started), now(), date);
            }, (error) => {
                if (seq !== this.seq) return;
                this.inflight = '';
                if (error && error.guestLimited) return;
                // 这一分钟拼不出来时后端说明原因：不留着上一分钟的表冒充这一分钟
                this.last = null;
                if (this.view) this.view.showMessage('加载失败：' + ((error && (error.serverMessage || error.message)) || '稍后自动重试'), 'error');
                throw error;
            });
        }

        destroy() {
            this._dropView();
            this.seq += 1;
            this.host.innerHTML = '';
        }

        _asOf() {
            return (this.opts.getAsOf && this.opts.getAsOf()) || null;
        }

        _url(date) {
            var asOf = this._asOf();
            return '/api/filter_table?filter_key=' + FILTER_KEY + '&trade_date=' + encodeURIComponent(date)
                + '&codes=' + this.pick.codes.map(encodeURIComponent).join(',')
                + (asOf ? '&replay_minute=' + encodeURIComponent(asOf) : '');
        }

        _paint(data, url, apiMs, renderStart, date) {
            this.view.render({
                filterKey: FILTER_KEY, sectorName: TABLE_TITLE, data: data,
                emptyMessage: data.empty_message || '这些成分股当天没有行情',
                presentation: {refreshKey: TABLE_ID, tradeDate: data.trade_date || date, headerLayout: 'inline',
                    apiMs: apiMs, requestUrl: url, renderStart: renderStart, payloadKb: data.payload_kb},
            });
        }

        _showPick() {
            this.head.innerHTML = '<b class="sct-title">' + esc(this.pick.dir) + '</b>'
                + (this.pick.subtitle ? '<span class="sct-subtitle">' + esc(this.pick.subtitle) + '</span>' : '');
        }

        _idle(text) {
            this._reset();
            this.head.innerHTML = '';
            this.body.innerHTML = '<div class="sct-empty">' + esc(text) + '</div>';
        }

        /** 丢掉手上的表与在途请求（迟到响应按 seq 作废）。 */
        _reset() {
            this.seq += 1;
            this.inflight = '';
            this.last = null;
            this.startedAt = 0;
            this._dropView();
        }

        _dropView() {
            if (this.view) { this.view.destroy(); this.view = null; }
        }
    }

    return {Panel: Panel};
})();
