/**
 * 盘中时间轴 · 慢分析归因（tab_intraday_timeline.js 与 timeline_feed.js 调用）。
 * 数据是 /api/intraday_timeline/day 的 attributions（表 web_display.cn_market_read_attribution，每个触发取最新版本）。
 * - 归因放在它所属事件自己的卡片里（cardFor；10-10 用户定：原来分钟详情下面另有一块归因，点哪条事件都出现，分不清是谁的）：
 *   默认只显示每条原因的类型标签（新消息、节点临近……有几种列几种）和一句话结论；点「展开」这张卡片才变大，
 *   列出每条原因的说明、标注、引用的新闻与链接、共同点、盘后补充，再点收起。展开状态记在 data._attrOpen（Tab 壳维护，轮询重绘不丢）。
 *   挂靠规则：归因挂在挂靠事件的卡片上；苗头自己触发的归因、沿用前面事件归因的后续事件平时不挂，选中那条事件时才在它的卡片里显示。
 * - 左栏「未归因」小 Tab（renderOpen）：当天第一原因是"未找到直接消息"的事件；午休或收盘后深查（L2 deep_check，起 Agent 自己查资料）
 *   查出原因的标「盘后已归因」，卡片上多一行「盘后补充」，选中的那条可以就地展开看完整的一段（带查于何时和来源链接），盘中时点的结论保留不动。
 * 方案：docs/盯盘与竞价自进化/盘中盯盘/慢分析方案-CC.md。
 */
window.IntradayTimelineAttrib = (function () {
    'use strict';

    var F = function () { return window.IntradayTimelineFeed; };
    var MARKET_KINDS = ['高低切换', '情绪修复', '扩散补涨', '未找到直接消息'];
    function esc(s) { return F().esc(s); }
    function hhmm(t) { return String(t || '').slice(0, 5); }
    function keyOf(a) { return a.event_minute + '#' + a.event_no; }

    /** 归因挂在哪条事件卡片下：触发事件本身；苗头触发的挂在第一个被并入的非苗头事件下；都没有返回 null。 */
    function anchorKey(a) {
        if (a.show_card) return keyOf(a);
        var hit = (a.attached || []).filter(function (e) { return e.event_type !== '苗头'; })[0];
        return hit ? hit.minute_point + '#' + hit.event_no : null;
    }

    /** 事件 key → 和它有关的归因：它自己触发的优先，其次是挂靠在它下面的，再次是它沿用的（30 分钟内同题材的前一次触发）。 */
    function byEvent(data) {
        var out = {};
        var list = data.attributions || [];
        list.forEach(function (a) {
            (a.attached || []).forEach(function (e) { out[e.minute_point + '#' + e.event_no] = a; });
        });
        list.forEach(function (a) { var k = anchorKey(a); if (k) out[k] = a; });
        list.forEach(function (a) { out[keyOf(a)] = a; });
        return out;
    }

    function byAnchor(data) {
        var out = {};
        (data.attributions || []).forEach(function (a) {
            var k = anchorKey(a);
            if (k && a.status === 'ok') out[k] = a;
        });
        return out;
    }

    var RUMOR_KINDS = ['传闻', '假消息'];
    function kindChip(kind, confidence) {
        var tone = MARKET_KINDS.indexOf(kind) >= 0 || kind === '未查到' ? 'flat'
            : (kind === '新消息' ? 'new' : (kind === '节点临近' || RUMOR_KINDS.indexOf(kind) >= 0 ? 'node' : 'old'));
        return '<span class="itl-attr-chip itl-attr-chip--' + tone + '">' + esc(kind || '-')
            + (confidence ? '·' + esc(confidence) : '') + '</span>';
    }

    /** 深查查于何时：'10-10 12:35'。 */
    function checkedAt(deep) { return String((deep && deep.checked_at) || '').slice(5, 16).replace('T', ' '); }
    function safeUrl(url) { return /^https?:\/\//.test(String(url || '')) ? String(url) : ''; }

    /** 深查查出原因时卡片上的那一行。 */
    function deepLine(a) {
        if (!a || !a.deep || !a.deep.found) return '';
        return '<div class="itl-attr itl-attr--deep" data-itl-attr="' + esc(keyOf(a)) + '" role="button" tabindex="0">'
            + '<span class="itl-attr__label">盘后补充 ' + esc(checkedAt(a.deep)) + '</span>'
            + kindChip(a.deep.nature, a.deep.confidence)
            + '<span class="itl-attr__text">' + esc(a.deep.one_liner) + '</span></div>';
    }

    /** 这条归因各条原因的类型（去重、按原因顺序），每种带第一次出现时的把握程度；没有原因时用首要类型。 */
    function kindsOf(a) {
        var seen = {};
        var out = [];
        (a.causes || []).forEach(function (c) {
            if (c.kind && !seen[c.kind]) { seen[c.kind] = true; out.push([c.kind, c.confidence]); }
        });
        return out.length ? out : (a.top_kind ? [[a.top_kind, a.top_confidence]] : []);
    }

    /** 展开后的详情：针对哪条事件、共同点、可查证方向、每条原因（说明、标注、引用的材料与链接）、盘后补充。 */
    function moreHtml(a, data) {
        var ev = triggerEvent(a, data);
        var title = ev ? F().headline(ev, data._episodes) : (a.sector || '全市场');
        return '<div class="itl-attr__more">'
            + '<div class="itl-attr-prev">针对 ' + hhmm(a.event_minute) + ' ' + esc(title) + ' · ' + esc(a.event_type)
            + ' · ' + hhmm(a.analysis_minute) + ' 开始分析' + (a.version > 1 ? ' · 补跑' : '') + '</div>'
            + (a.common ? '<div class="itl-attr-common"><b>共同点</b>' + esc(a.common) + '</div>' : '')
            + (a.check_hint ? '<div class="itl-attr-common"><b>可查证</b>' + esc(a.check_hint) + '</div>' : '')
            + (a.status === 'ok' ? detailHtml(a) : '') + deepHtml(a) + '</div>';
    }

    /**
     * 事件卡片里的归因（没有返回空串）：标签 + 一句话，点「展开」看详情。
     * 挂靠事件的卡片上一直有；苗头自己的归因、沿用别的事件归因的后续事件，只在选中这条事件（opts.focus）时显示在它自己的卡片里。
     * 深查查出原因的「盘后补充」一句话另起一行（苗头卡片平时不挂归因，但事后查出原因的要让人看得到）。
     */
    function cardFor(ev, data, opts) {
        var key = F().eventKey(ev);
        var own = (data._attribByEvent || {})[key];
        var a = (data._attribByAnchor || {})[key] || (opts && opts.focus ? own : null);
        var deepOf = a || (own && keyOf(own) === key ? own : null);
        if (!a) return deepLine(deepOf);
        var akey = keyOf(a);
        var open = !!(data._attrOpen || {})[akey];
        var chips = kindsOf(a).map(function (k) { return kindChip(k[0], k[1]); }).join('');
        return '<div class="itl-attr' + (open ? ' is-open' : '') + '" data-itl-attr="' + esc(akey) + '">'
            + '<div class="itl-attr__head" data-itl-attr-toggle="' + esc(akey) + '" role="button" tabindex="0" aria-expanded="' + open + '">'
            + '<span class="itl-attr__label" title="生成时刻（' + hhmm(a.analysis_minute) + ' 开始分析）">归因 '
            + F().producedText(a, a.analysis_minute) + (a.version > 1 ? ' 更新' : '') + '</span>' + chips
            + '<span class="itl-attr__toggle">' + (open ? '收起' : '展开') + '</span>'
            + F().costTag(data, a.model_seconds, a.yuan) + '</div>'
            + '<div class="itl-attr__text">' + esc(a.status === 'ok' ? a.one_liner : '模型没有给出结论') + '</div>'
            + (open ? moreHtml(a, data) : '') + '</div>'
            + (open ? '' : deepLine(deepOf));
    }

    function triggerEvent(a, data) {
        return (data.events || []).filter(function (ev) { return F().eventKey(ev) === keyOf(a); })[0] || null;
    }

    function refLine(ref, item) {
        if (!item) return '';
        var at = item.at ? String(item.at).slice(5, 16).replace('T', ' ') : (item.date ? String(item.date).slice(5, 10) : '');
        var title = esc(String(item.title || '').slice(0, 60));
        var link = item.url ? '<a href="' + esc(item.url) + '" target="_blank" rel="noopener">' + title + '</a>' : title;
        return '<li><span class="itl-attr-ref">' + esc(ref) + ' ' + esc(item.kind || '') + '</span>'
            + (at ? '<span class="itl-attr-ref__at">' + esc(at) + '</span>' : '') + link + '</li>';
    }

    function detailHtml(a) {
        var refs = a.refs || {};
        var causes = (a.causes || []).map(function (c) {
            var flags = (c.flags || []).map(function (f) { return '<div class="itl-attr-flag">⚠ ' + esc(f) + '</div>'; }).join('');
            var seen = c.first_seen && MARKET_KINDS.indexOf(c.kind) < 0 && c.keyword
                ? '<div class="itl-attr-seen">「' + esc(c.keyword) + '」首次出现：' + esc(String(c.first_seen.at).slice(0, 16).replace('T', ' '))
                  + '（' + esc(c.first_seen.source) + '）</div>' : '';
            var list = (c.refs || []).map(function (r) { return refLine(r, refs[r]); }).join('');
            return '<div class="itl-attr-cause">' + kindChip(c.kind, c.confidence)
                + '<div class="itl-attr-cause__text">' + esc(c.text) + '</div>' + flags + seen
                + (list ? '<ul class="itl-attr-refs">' + list + '</ul>' : '') + '</div>';
        }).join('');
        var prev = a.previous && a.previous.one_liner
            ? '<div class="itl-attr-prev">上一次（' + hhmm(a.previous.analysis_minute) + '）：' + esc(a.previous.one_liner) + '</div>' : '';
        var asks = (a.asks || []).length ? '<div class="itl-attr-prev">模型补要了 ' + a.asks.length + ' 项数据</div>' : '';
        return '<div class="itl-attr-detail">' + causes + prev + asks + '</div>';
    }

    /** 归因详情里的「盘后补充」：深查的结论、最早公开出现的时间、来源；没查到时列出查过哪些地方。 */
    function deepHtml(a) {
        var d = a.deep;
        if (!d) return '';
        var early = d.earliest || {};
        var earlyUrl = safeUrl(early.url);
        var sources = (d.sources || []).map(function (src) {
            var url = safeUrl(src.url);
            var title = esc(String(src.title || src.source || '').slice(0, 70));
            return '<li><span class="itl-attr-ref">' + esc(src.source || '') + '</span>'
                + '<span class="itl-attr-ref__at">' + esc(String(src.published_at || '').slice(5)) + '</span>'
                + (url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener">' + title + '</a>' : title) + '</li>';
        }).join('');
        var steps = !d.found && (d.steps || []).length
            ? '<ul class="itl-attr-refs">' + d.steps.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul>' : '';
        var cost = d.seconds || d.total_tokens
            ? '<div class="itl-attr-prev">查了 ' + Math.round(d.seconds || 0) + ' 秒'
              + (d.total_tokens ? '，' + (d.total_tokens / 1e4).toFixed(1) + ' 万 Token' : '') + '</div>' : '';
        return '<div class="itl-attr-deep"><div class="itl-attr-block__head">'
            + '<span class="itl-ev__time">盘后补充 · 查于 ' + esc(checkedAt(d)) + '</span>'
            + kindChip(d.nature, d.found ? d.confidence : '') + '</div>'
            + '<div class="itl-attr-block__text">' + esc(d.one_liner) + '</div>'
            + (d.cause ? '<div class="itl-attr-cause__text">' + esc(d.cause) + '</div>' : '')
            + (d.found ? '<div class="itl-attr-seen">最早公开出现：' + esc(early.at || '时间不详') + ' '
                + (earlyUrl ? '<a href="' + esc(earlyUrl) + '" target="_blank" rel="noopener">' + esc(early.source || '来源') + '</a>'
                            : esc(early.source || ''))
                + '；事件发生时公开渠道' + (d.findable_at_event ? '查得到' : '查不到') + '</div>' : '')
            + (sources ? '<ul class="itl-attr-refs">' + sources + '</ul>' : '') + steps + cost + '</div>';
    }

    /** 当天盘中没找到原因的归因（新的在前）；state：pending 还没深查 / found 盘后已归因 / missed 深查仍未查到。 */
    function openList(data) {
        return (data.attributions || []).filter(function (a) { return a.status === 'ok' && a.top_kind === '未找到直接消息'; })
            .map(function (a) { return {a: a, state: !a.deep ? 'pending' : (a.deep.found ? 'found' : 'missed')}; })
            .sort(function (x, y) { return x.a.event_minute < y.a.event_minute ? 1 : -1; });
    }

    /** 左栏「未归因」小 Tab：卡片和事件流的卡片同样可点（选中触发事件，分钟详情里看归因和盘后补充）。 */
    function renderOpen(container, data, selectedMinute, focusKey) {
        var list = openList(data);
        if (!list.length) {
            container.innerHTML = '<div class="itl-empty">' + ((data.attributions || []).length
                ? '这一天的异动都找到了可能的原因' : '这一天还没有归因') + '</div>';
            return;
        }
        var STATE = {pending: '未归因', found: '盘后已归因', missed: '深查未查到'};
        container.innerHTML = list.map(function (item) {
            var a = item.a;
            var ev = triggerEvent(a, data);
            var key = keyOf(a);
            var title = ev ? F().headline(ev, data._episodes) : (a.sector || '全市场');
            return '<div class="itl-ev itl-open itl-open--' + item.state + (a.event_minute === selectedMinute ? ' itl-ev--active' : '')
                + (key === focusKey ? ' itl-ev--focus' : '') + '" data-itl-minute="' + esc(a.event_minute)
                + '" data-anchored-minute="' + hhmm(a.event_minute) + '" data-itl-ev="' + esc(key) + '" role="button" tabindex="0"'
                + ' style="--itl-ev-color:' + (ev ? F().color(ev) : '#999') + '">'
                + '<div class="itl-ev__head"><span class="itl-ev__time">' + hhmm(a.event_minute) + '</span>'
                + '<span class="itl-chip itl-chip--' + (ev ? F().tone(ev) : 'flat') + '">' + esc(title) + '</span>'
                + '<span class="itl-open__state itl-open__state--' + item.state + '">' + STATE[item.state] + '</span></div>'
                + '<div class="itl-ev__sub">' + esc(a.one_liner) + '</div>'
                + (a.check_hint && item.state !== 'found' ? '<div class="itl-ev__sub">可查证：' + esc(a.check_hint) + '</div>' : '')
                + (item.state === 'missed' ? '<div class="itl-ev__sub">' + esc(checkedAt(a.deep)) + ' 深查仍未查到</div>' : '')
                // 选中的这条可以就地展开看每条原因和盘后补充（分钟详情 10-14 起不再列事件，原来是在那里展开）
                + (ev && key === focusKey ? cardFor(ev, data, {focus: true}) : deepLine(a)) + '</div>';
        }).join('');
    }

    return {anchorKey: anchorKey, byAnchor: byAnchor, byEvent: byEvent, cardFor: cardFor, keyOf: keyOf,
            detailHtml: detailHtml, kindsOf: kindsOf, openList: openList, renderOpen: renderOpen};
})();
