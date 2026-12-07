/**
 * 盘中解析 · 播报字幕条（tab_intraday_timeline.js 调用，2026-11-23 用户定）。
 * 位置：右栏最上面事件流那一行，「事件流 / 未归因」小 Tab 右边、高度齿轮左边那段空白；原来标题行最右边那行红字「正在读：……」同日删掉。
 * 显示：语音正在念的那句（琥珀底 + 跳动的小音柱 +「正在播」+ 这条播报所在的分钟）；念完不清空，变成灰底「上一句」留到下一句来，
 *   语音没听清时抬眼就能看到；没播出来时写明原因（浏览器拦截、合成语音取不到……），句子照样留着给人看。
 *   最右「最近 N 条」下拉列出最近 20 句，新的在上（两句接着念时前一句很快被换掉，在这里补看）。关掉语音时当前这一行收起，下拉里的留着。
 * 可点：句子里的个股名做成全站个股名字链接（.stock-name-link，点开个股弹窗）；题材 / 概念 / 大类名做成可点的字
 *   （data-itl-cap-concept，宿主按点泳道名字同一条路切左栏「成分股」）。
 * 名字只在前端匹配，不要求后端改播报文本或语音：先认这条播报自带的个股与题材（timeline_voice.js 构造条目时挂的 refs），
 *   再认整页名单（本页数据包里出现过的个股、页面上已经画出来的个股名字链接、开盘啦概念名、今天的泳道大类，见 pageNames）。
 *   从左到右、每个位置取最长的名字、互不重叠：「天孚通信」整名先被认成个股，里面的「通信」不会再被当成概念。认不出的照常是普通文字。
 *   同名时：条目自带的个股优先（个股卡念的就是那只股）；整页名单里概念、大类优先——有的股票简称就叫「机器人」，
 *   它在页面某张表里出现过，不能让量能句、一句话盘面里的大类「机器人」都变成这只股。
 */
window.IntradayTimelineCaption = (function () {
    'use strict';

    var HISTORY_MAX = 20;
    var NAME_MIN = 2;
    var NAME_MAX = 12;
    var NAMES_TTL_MS = 3000;   // 整页名单最多 3 秒重收一次（一句一句来时不重复扫页面）
    var NO_LANE = {'其他': 1};  // 「其他」泳道是零散异动，没有成分股

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
        });
    }

    function hhmm(t) { return String(t || '').slice(0, 5); }

    function okName(name) {
        var n = typeof name === 'string' ? name.trim() : '';
        return n.length >= NAME_MIN && n.length <= NAME_MAX ? n : '';
    }

    /**
     * 名字表：名字 → {kind: 'stock', code} 或 {kind: 'concept', which: 'theme' | 'lane'}；同名时先放的优先：
     * 默认个股 → 题材 → 大类（条目自带的），conceptFirst 为真时题材 → 大类 → 个股（整页名单）。
     */
    function dictOf(stocks, themes, lanes, conceptFirst) {
        var dict = new Map();
        var put = function (name, val) {
            var n = okName(name);
            if (n && !dict.has(n)) dict.set(n, val);
        };
        var putStocks = function () {
            (stocks || []).forEach(function (s) { if (s && s.code) put(s.name, {kind: 'stock', code: String(s.code)}); });
        };
        if (!conceptFirst) putStocks();
        (themes || []).forEach(function (n) { put(n, {kind: 'concept', which: 'theme'}); });
        (lanes || []).forEach(function (n) { if (!NO_LANE[n]) put(n, {kind: 'concept', which: 'lane'}); });
        if (conceptFirst) putStocks();
        return dict;
    }

    /**
     * 整页名单（宿主调用）：data 是本页数据包，root 是页面根节点（收页面上已画出来的个股名字链接），conceptNames 是开盘啦概念名列表。
     * 返回 {stocks: [{code, name}], themes: [...], lanes: [...]}。
     */
    function pageNames(data, root, conceptNames) {
        var stocks = [];
        var seen = new Set();
        var add = function (code, name) {
            if (!code || !name || seen.has(name)) return;
            seen.add(name);
            stocks.push({code: String(code), name: String(name)});
        };
        var d = data || {};
        var fromList = function (list) { (list || []).forEach(function (s) { if (s && typeof s === 'object') add(s.code, s.name); }); };
        // 突发新题材两种卡与启动观察点到的股不进整页名单：老字幕里哪些名字能点保持不变（新卡自己那句用自带的 refs，2026-12-02）
        var L = window.IntradayTimelineLaunch;
        (d.events || []).forEach(function (ev) { if (!(L && L.owns(ev))) fromList(ev.stocks); });
        (d.flashes || []).forEach(function (f) { fromList(f.stocks); });
        (d.pulse_cards || []).forEach(function (c) { fromList(c.stocks); });
        (d.stock_alerts || []).forEach(function (a) { add(a.stock_code, a.stock_name); });
        if (root && root.querySelectorAll) {
            root.querySelectorAll('.stock-name-link[data-stock-code][data-stock-name]').forEach(function (el) {
                add(el.getAttribute('data-stock-code'), el.getAttribute('data-stock-name'));
            });
        }
        return {stocks: stocks, themes: (conceptNames || []).slice(), lanes: (d.lanes || []).slice()};
    }

    /** 把一句话切成文字与名字片段：从左到右，每个位置先查条目自带的、再查整页的，取最长的那个名字。 */
    function tokens(text, dicts) {
        var s = String(text || '');
        var out = [];
        var plain = '';
        var i = 0;
        var found = function (piece) {
            for (var k = 0; k < dicts.length; k++) {
                var hit = dicts[k] && dicts[k].get(piece);
                if (hit) return hit;
            }
            return null;
        };
        while (i < s.length) {
            var hit = null;
            var len = Math.min(NAME_MAX, s.length - i);
            for (; len >= NAME_MIN; len--) {
                hit = found(s.substr(i, len));
                if (hit) break;
            }
            if (!hit) {
                plain += s.charAt(i);
                i += 1;
                continue;
            }
            if (plain) out.push({kind: 'text', text: plain});
            plain = '';
            out.push(Object.assign({text: s.substr(i, len)}, hit));
            i += len;
        }
        if (plain) out.push({kind: 'text', text: plain});
        return out;
    }

    function stockHtml(tok) {
        var color = window.QP_SU && window.QP_SU.nameColor ? window.QP_SU.nameColor(tok.code) : '';
        return '<span class="stock-name-link itl-cap__stk" data-stock-code="' + esc(tok.code) + '" data-stock-name="' + esc(tok.text)
            + '" data-stock-market="A"' + (color ? ' style="color:' + esc(color) + '"' : '') + '>' + esc(tok.text) + '</span>';
    }

    function conceptHtml(tok) {
        return '<span class="itl-cap__cpt" role="button" tabindex="0" data-itl-cap-concept="' + esc(tok.text)
            + '" data-itl-cap-which="' + esc(tok.which) + '" title="在左栏看「' + esc(tok.text) + '」的成分股">' + esc(tok.text) + '</span>';
    }

    /** 一句话的 HTML：名字片段换成可点的，其余转义。 */
    function linkify(text, dicts) {
        return tokens(text, dicts).map(function (tok) {
            if (tok.kind === 'stock') return stockHtml(tok);
            if (tok.kind === 'concept') return conceptHtml(tok);
            return esc(tok.text);
        }).join('');
    }

    var LABEL = {speaking: '正在播', done: '上一句', error: '没播出来'};

    class Caption {
        /** host：放字幕的空元素；opts.names() 返回整页名单（pageNames 的结果），opts.onSpeak() 在每次开始念时调（宿主借机预取概念名）。 */
        constructor(host, opts) {
            this.host = host;
            this.names = (opts && opts.names) || function () { return null; };
            this.onSpeak = (opts && opts.onSpeak) || null;
            this.history = [];
            this.cur = null;
            this.state = 'empty';
            this.error = '';
            this.voiceOn = false;
            this._base = null;
            host.classList.add('itl-cap');
            host.innerHTML = '<span class="itl-cap__line"></span>'
                + '<button type="button" class="qp-dropdown-toggle itl-cap__more" aria-expanded="false" aria-haspopup="dialog"'
                + ' title="最近念过的播报，新的在上" hidden></button>'
                + '<div class="itl-cap__pop" role="dialog" aria-label="最近的播报" hidden></div>';
            this.line = host.querySelector('.itl-cap__line');
            this.more = host.querySelector('.itl-cap__more');
            this.pop = host.querySelector('.itl-cap__pop');
            this.more.addEventListener('click', () => this.togglePop(this.pop.hidden));
            host.addEventListener('keydown', (event) => {
                var el = event.target && event.target.closest ? event.target.closest('[data-itl-cap-concept]') : null;
                if (el && (event.key === 'Enter' || event.key === ' ')) {
                    event.preventDefault();
                    el.click();
                }
            });
            this._onDown = (event) => {
                if (this.pop.hidden || this.pop.contains(event.target) || this.more.contains(event.target)) return;
                this.togglePop(false);
            };
            window.document.addEventListener('mousedown', this._onDown, true);
            this._paint();
        }

        /** 语音模块的状态：speaking 开始念 item（text 是那句话）/ idle 念完 / error 没播出来（text 是原因）。 */
        show(state, text, item) {
            if (state === 'speaking') {
                this.cur = {text: String(text || ''), t: item && item.t ? item.t : '', refs: (item && item.refs) || null};
                this.history.unshift(this.cur);
                if (this.history.length > HISTORY_MAX) this.history.length = HISTORY_MAX;
                this.state = 'speaking';
                this.error = '';
                if (typeof this.onSpeak === 'function') this.onSpeak();
            } else if (state === 'error') {
                this.state = this.cur ? 'error' : 'empty';
                this.error = String(text || '');
            } else if (this.cur && this.state === 'speaking') {
                this.state = 'done';
            }
            this._paint();
        }

        /** 语音开关变了：关掉时当前这一行收起（下拉里的留着），提示改成「打开后显示在这里」。 */
        setVoiceOn(on) {
            this.voiceOn = !!on;
            if (!on) {
                this.cur = null;
                this.state = 'empty';
                this.error = '';
            }
            this._paint();
        }

        /** 整页名单有了新内容（如开盘啦概念名取回来了）：按新名单重画。 */
        refresh() {
            this._base = null;
            this._paint();
        }

        _dicts(entry) {
            var now = Date.now();
            if (!this._base || now - this._base.at > NAMES_TTL_MS) {
                var n = this.names() || {};
                this._base = {at: now, dict: dictOf(n.stocks, n.themes, n.lanes, true)};
            }
            var r = entry.refs || {};
            return [dictOf(r.stocks, r.themes, r.lanes), this._base.dict];
        }

        _paint() {
            var host = this.host;
            host.setAttribute('data-state', this.state);
            this.more.hidden = !this.history.length;
            this.more.textContent = '最近 ' + this.history.length + ' 条';
            if (!this.cur || this.state === 'empty') {
                this.line.innerHTML = '<span class="itl-cap__hint">' + (this.voiceOn
                    ? '语音播报已打开，念到的那句会显示在这里，念完也留着'
                    : '打开语音播报后，正在念的那句显示在这里，没听清可以回看') + '</span>';
                this.line.removeAttribute('title');
            } else {
                var reason = this.state === 'error' && this.error ? '<span class="itl-cap__why">' + esc(this.error) + '</span>' : '';
                this.line.innerHTML = '<span class="itl-cap__badge"><span class="itl-cap__bars" aria-hidden="true"><i></i><i></i><i></i></span>'
                    + LABEL[this.state] + '</span>' + reason
                    + (this.cur.t ? '<span class="itl-cap__time">' + esc(hhmm(this.cur.t)) + '</span>' : '')
                    + '<span class="itl-cap__text">' + linkify(this.cur.text, this._dicts(this.cur)) + '</span>';
                this.line.title = (this.cur.t ? hhmm(this.cur.t) + ' ' : '') + this.cur.text;
            }
            if (!this.pop.hidden) this._paintPop();
        }

        _paintPop() {
            this.pop.innerHTML = '<div class="itl-cap__pophead">最近的播报（新的在上）</div>' + this.history.map((entry, i) => {
                return '<div class="itl-cap__row' + (i === 0 && this.state === 'speaking' ? ' is-now' : '') + '">'
                    + '<span class="itl-cap__time">' + esc(hhmm(entry.t)) + '</span>'
                    + '<span class="itl-cap__rtext">' + linkify(entry.text, this._dicts(entry)) + '</span></div>';
            }).join('');
        }

        togglePop(open) {
            this.pop.hidden = !open;
            this.more.setAttribute('aria-expanded', open ? 'true' : 'false');
            this.more.classList.toggle('is-open', !!open);
            var stack = window.QPEscStack;
            if (open) {
                this._paintPop();
                if (stack && stack.push) stack.push(this.pop, () => this.togglePop(false));
            } else if (stack && stack.remove) {
                stack.remove(this.pop);
            }
        }

        destroy() {
            this.togglePop(false);
            window.document.removeEventListener('mousedown', this._onDown, true);
        }
    }

    return {Caption: Caption, pageNames: pageNames, tokens: tokens, linkify: linkify};
})();
