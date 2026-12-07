/**
 * 盯盘主图 · 鼠标停在某一分钟时弹出的卡片（2026-11-30 用户定，方案见 docs/需求&专项/261130-题材走势标签排版与小苗头/实施计划-Fable.md 5.3）。
 * 用户原话要点：内容太乱、无效信息多；第一行简述保留但别用灰字；下面分题材、分个股两小块结构化显示，尽量七行以内，不在多而在精。
 *
 * 从上到下：
 *   1. 时刻（加粗）、上证点位与涨跌幅（涨红跌绿）。
 *   2. 这一分钟的总概括（盘中解析每分钟模型写好的那句），近黑加粗。
 *   3. 涨停泳道模式：涨停台账按泳道分块（timeline_zt_lanes.js tipHtml，原样）。
 *   4. 题材区，最多 THEME_MAX 行（涨停泳道 THEME_MAX_ZT 行）：类型小标 + 题材名（公共短名，最多 NAME_MAX 个）+ 这张卡的只数 + 榜上占位。
 *      - 同一方向（大类 + 涨跌，轮动看轮到的方向）一分钟只留最重的一张：先比标签档位（爆发 3 > 启动 2 > 苗头 1），再比事件次序。
 *      - 先后：普涨普跌最前，其余按分时标签用的同一个大小（timeline_labels.js strength：拉升看榜上占位，没有占位看达标只数），一样大时档位高的在前。
 *      - 加强、扩散、减弱、结束、小幅异动、新催化、开盘概览（MINOR）只在这一分钟没有别的类型时列，最多 MINOR_MAX 行。
 *      - 类型小标的字和颜色从主图 labelOf 推（标签文字去掉题材名剩下的就是小标的字，颜色、底色、虚线同标签），不另抄一套色值；
 *        不挂标签的类型小标写事件类型名、中性样式。
 *   5. 个股区，最多 STOCK_MAX 行（涨停泳道不画）：股名 + 身份或状态 + 所属方向（小字）。先后：这一分钟的最高板快卡 →
 *      各卡点名个股里这一分钟封板的（刚封板、回封、方向首封，连板高的在前）→ 这一分钟出的个股卡里的重点关注、值得看；同一只股只出一行。
 *      个股卡在当天实时页面会被增量补丁单独换掉（主图 setStockAlerts 换 ctx.data），所以每次悬停都现读 ctx.data，不在 prepare 时快照。
 *   6. 量能一行（timeline_volume.js tipLine）。
 * 依赖：QP.c、QP_SU.nameColor（可缺省）、IntradayTimelineFeed、IntradayTimelineLabels（strength）、IntradayTimelineConceptShort（可缺省）、
 *       IntradayTimelineVolume（可缺省）、IntradayTimelineZtLanes（涨停泳道模式才用）。主图 timeline_chart.js 的 tooltipHtml 只调这里的 html。
 */
window.IntradayTimelineTip = (function () {
    'use strict';

    var THEME_MAX = 4;
    var THEME_MAX_ZT = 3;
    var MINOR_MAX = 2;
    var STOCK_MAX = 3;
    var NAME_MAX = 3;
    var MINOR = ['扩散', '加强', '减弱', '结束', '小幅异动', '新催化', '开盘概览'];
    var HEAD_THEME_TYPES = ['大类启动', '苗头', '扩散', '加强', '减弱', '结束'];   // 标题用达标股主炒分布（同 labelOf 默认分支）
    var ALERT_LEVELS = ['重点关注', '值得看'];
    var SEALED_TAGS = ['刚封板', '方向首封'];
    var ZT_WORD = /封|涨停|连板|^\d+天\d+板$/;

    var F = function () { return window.IntradayTimelineFeed; };
    var L = function () { return window.IntradayTimelineLabels; };
    var S = function () { return window.IntradayTimelineConceptShort; };
    var V = function () { return window.IntradayTimelineVolume; };
    var Z = function () { return window.IntradayTimelineZtLanes; };
    function hhmm(t) { return String(t || '').slice(0, 5); }
    function shortName(n) { return S() ? S().short(n) : n; }
    function isMinor(ev) { return MINOR.indexOf(ev.event_type) >= 0; }
    function sign(ev) { return ev.direction < 0 || ev.kind === '普跌' ? -1 : 1; }

    /** 同一方向的键：大类 + 涨跌，轮动看它轮到的方向；普涨普跌、北交所各自一条。 */
    function dirKey(ev) {
        var type = ev.event_type;
        if (type === '轮动') return 'rot|' + (ev.to_sector || ev.event_no);
        if (type === '普涨普跌' || type.indexOf('北交') === 0) return type + '|' + ev.event_no;
        return (ev.sector || ev.lane || (ev.themes || [])[0] || ev.event_no) + '|' + sign(ev);
    }

    /** 类型小标的字：标签文字去掉题材名剩下的部分；剩不下字（大类启动、轮动、暗线、北交所……）按类型补。 */
    function tagWord(ev, label) {
        var text = label ? (label.name || label.text || '') : '';
        if (label && label.theme && text.indexOf(label.theme) === 0 && text.length > label.theme.length) {
            return text.slice(label.theme.length);
        }
        var type = ev.event_type;
        if (type === '大类启动') return ev.direction < 0 ? F().downWord(ev) : '启动';
        if (type === '普涨普跌') return ev.kind || type;
        if (type === '轮动' || type === '暗线') return type;
        if (type.indexOf('北交') === 0) return '北交所';
        return type;
    }

    /** 题材名（公共短名，最多 NAME_MAX 个）；轮动写「X→Y」、暗线写标签上的字（「华字辈」）、北交所写股名、普涨普跌不写。 */
    function namesOf(ev, label) {
        var type = ev.event_type;
        if (type === '普涨普跌' || type === '北交所异动') return [];
        if (type === '轮动' || type === '暗线' || type === '北交前排' || type === '北交封板') {
            return label && label.text ? [label.name || label.text] : [];
        }
        var raw = HEAD_THEME_TYPES.indexOf(type) >= 0 ? F().headThemes(ev) : (ev.themes || []);
        if (!raw.length) raw = (ev.themes || []).length ? ev.themes : [ev.sector || ev.lane].filter(Boolean);
        var out = [];
        raw.slice(0, NAME_MAX).forEach(function (n) { var s = shortName(n); if (s && out.indexOf(s) < 0) out.push(s); });
        return out;
    }

    /** 这张卡自己的只数：题材爆发按开盘啦概念家数并带上一分钟的家数（counts.prev 是上一分钟，同右栏方向卡「上一分钟 → 这一分钟」），其余按卡自己数的只数（同右栏方向卡 ownCount）。 */
    function countText(ev) {
        if (ev.event_type === '题材爆发') {
            var c = (ev.counts || []).filter(function (x) { return x && x.n > 0; })[0];
            if (!c) return '';
            return c.n + '只' + (c.prev != null ? '（上一分钟 ' + c.prev + '）' : '');
        }
        var x = ev.extra || {};
        var n = (x.front && x.front.n) || x.minor_n || x.rush_n || x.cluster_n || x.hit_n || (x.members || []).length || 0;
        return n ? n + '只' : '';
    }

    /** 题材区的行。labelOf 是主图的标签函数（ev → 标签或 null）。 */
    function themeRows(ctx, t, labelOf, max) {
        var evs = ctx.eventsAt[t] || [];
        var major = evs.filter(function (ev) { return !isMinor(ev); });
        var pool = major.length ? major : evs;
        var limit = major.length ? max : Math.min(max, MINOR_MAX);
        var items = pool.map(function (ev) {
            var label = labelOf ? labelOf(ev) : null;
            var key = F().eventKey(ev);
            return {ev: ev, label: label, key: key, grade: label && label.grade ? label.grade : 0,
                    size: L() ? L().strength({ev: ev, key: key}, ctx.seats) : 0};
        });
        var best = {};
        items.forEach(function (it) {
            var k = dirKey(it.ev);
            var cur = best[k];
            if (!cur || it.grade > cur.grade || (it.grade === cur.grade && F().rank(it.ev) < F().rank(cur.ev))) best[k] = it;
        });
        var kept = items.filter(function (it) { return best[dirKey(it.ev)] === it; });
        kept.sort(function (a, b) {
            var pa = a.ev.event_type === '普涨普跌' ? 1 : 0;
            var pb = b.ev.event_type === '普涨普跌' ? 1 : 0;
            return (pb - pa) || (b.size - a.size) || (b.grade - a.grade) || (F().rank(a.ev) - F().rank(b.ev))
                || (a.ev.event_no - b.ev.event_no);
        });
        return kept.map(function (it) {
            var seats = ctx.seats && it.ev.direction > 0 && ctx.seats[it.key] > 0 ? Number(ctx.seats[it.key]) : null;
            return {ev: it.ev, tag: tagWord(it.ev, it.label), label: it.label, names: namesOf(it.ev, it.label),
                    count: countText(it.ev), seats: seats};
        }).filter(function (r) {
            return r.names.length || r.ev.event_type === '普涨普跌' || r.ev.event_type === '北交所异动';   // 说不出是哪个题材的不列
        }).slice(0, limit);
    }

    /** 连板高度：「3连板」3、「5天3板」3，其余 1（昨天的连板不算）。 */
    function boardWord(tags) {
        return (tags || []).filter(function (w) { return /^\d+连板$/.test(w) || /^\d+天\d+板$/.test(w); })[0] || '';
    }
    function boardHeight(word) {
        var m = /(\d+)板$/.exec(word || '') || /^(\d+)连板$/.exec(word || '');
        return m ? Number(m[1]) : 1;
    }

    /** 个股区的行：最高板快卡 → 这一分钟封板的点名个股（连板高的在前）→ 重点关注、值得看；同一只股只出一行。 */
    function stockRows(ctx, t, themes) {
        var data = ctx.data || {};
        var rows = [];
        var seen = {};
        var add = function (row) {
            if (!row.name || seen[row.name] || rows.length >= STOCK_MAX) return;
            seen[row.name] = true;
            rows.push(row);
        };
        (data.pulse_cards || []).filter(function (c) { return c.node_minute === t && c.kind === '最高板'; }).forEach(function (c) {
            var x = c.extra || {};
            (c.stocks || []).forEach(function (s) {
                add({code: s.code, name: s.name, words: [s.tag || x.role, x.state].filter(Boolean), lane: x.mainline || c.lane || ''});
            });
        });
        // 点名个股里这一分钟封板的：先按题材区的先后，再按这一分钟其余事件
        var evs = themes.map(function (r) { return r.ev; });
        (ctx.eventsAt[t] || []).forEach(function (ev) { if (evs.indexOf(ev) < 0) evs.push(ev); });
        var codeOf = {};
        evs.forEach(function (ev) {
            (ev.stocks || []).concat(((ev.extra || {}).front || {}).stocks || []).forEach(function (s) {
                if (s && s.name && s.code) codeOf[s.name] = s.code;
            });
        });
        var sealed = [];
        var sealedSeen = {};
        evs.forEach(function (ev) {
            var acts = {};
            (ev.board_actions || []).forEach(function (a) {
                var m = /^(.+?)(回封|封板)$/.exec(a || '');
                if (m) acts[m[1]] = m[2];
            });
            var lane = ev.lane || ev.sector || '';
            var push = function (name, tags) {
                if (sealedSeen[name]) return;
                var hit = acts[name] || SEALED_TAGS.filter(function (w) { return (tags || []).indexOf(w) >= 0; })[0];
                if (!hit) return;
                sealedSeen[name] = true;
                var bw = boardWord(tags);
                // 回封最有信息量；其次方向首封（这个方向今天第一只封住）；其余写封板
                var act = acts[name] === '回封' ? '回封' : (tags || []).indexOf('方向首封') >= 0 ? '方向首封' : '封板';
                sealed.push({code: codeOf[name], name: name, words: [bw, act].filter(Boolean), lane: lane, h: boardHeight(bw),
                             seq: sealed.length});
            };
            (ev.stocks || []).forEach(function (s) { if (s && s.name) push(s.name, s.tags); });
            Object.keys(acts).forEach(function (name) { push(name, []); });
        });
        sealed.sort(function (a, b) { return (b.h - a.h) || (a.seq - b.seq); }).forEach(add);
        (data.stock_alerts || []).filter(function (a) { return a.node_minute === t && ALERT_LEVELS.indexOf(a.level) >= 0; })
            .sort(function (a, b) { return (ALERT_LEVELS.indexOf(a.level) - ALERT_LEVELS.indexOf(b.level)) || ((b.score || 0) - (a.score || 0)); })
            .forEach(function (a) { add({code: a.stock_code, name: a.stock_name, words: [a.level], lane: a.lane || ''}); });
        return rows;
    }

    /** 这一分钟要列什么（纯数据）：{t, index, read, themes, stocks}。opts.labelOf 由主图传进来。 */
    function plan(ctx, t, opts) {
        var labelOf = (opts || {}).labelOf;
        var m = ctx.minuteAt[t];
        var themes = themeRows(ctx, t, labelOf, ctx.zt ? THEME_MAX_ZT : THEME_MAX);
        return {t: t, index: ctx.indexAt[t] || null, read: m && m.market_read ? m.market_read : '', themes: themes,
                stocks: ctx.zt ? [] : stockRows(ctx, t, themes)};
    }

    function tagHtml(row) {
        var esc = F().esc;
        var lb = row.label;
        var style = lb
            ? 'color:' + esc(lb.color) + ';border-color:' + esc(lb.border || lb.color) + ';background:' + esc(lb.fill || 'transparent')
              + ';border-style:' + (lb.dash ? 'dashed' : 'solid')
            : 'color:' + esc(QP.c('GREY_PURPLE_9')) + ';border-color:' + esc(QP.c('GREY_3'));
        return '<span class="itl-tip__type" style="' + style + '">' + esc(row.tag) + '</span>';
    }

    function themeHtml(rows) {
        var esc = F().esc;
        if (!rows.length) return '';
        return '<div class="itl-tip__sec"><div class="itl-tip__sec-name">题材</div><div class="itl-tip__grid itl-tip__grid--theme">'
            + rows.map(function (r) {
                return '<div class="itl-tip__row">' + tagHtml(r) + '<span class="itl-tip__names">' + esc(r.names.join('、')) + '</span>'
                    + '<span class="itl-tip__num">' + esc(r.count) + '</span>'
                    + '<span class="itl-tip__seat">' + (r.seats ? '榜上 ' + r.seats : '') + '</span></div>';
            }).join('') + '</div></div>';
    }

    function stockHtml(rows) {
        var esc = F().esc;
        if (!rows.length) return '';
        return '<div class="itl-tip__sec"><div class="itl-tip__sec-name">个股</div><div class="itl-tip__grid itl-tip__grid--stock">'
            + rows.map(function (r) {
                var color = r.code && window.QP_SU && QP_SU.nameColor ? QP_SU.nameColor(r.code) : '';
                var words = r.words.map(function (w) {
                    return ZT_WORD.test(w) ? '<span class="itl-tip__zt-word" style="color:' + esc(QP.c('PURPLE_9')) + '">' + esc(w) + '</span>'
                        : '<span>' + esc(w) + '</span>';
                }).join(' ');
                return '<div class="itl-tip__row"><span class="itl-tip__stock"' + (color ? ' style="color:' + esc(color) + '"' : '') + '>'
                    + esc(r.name) + '</span><span class="itl-tip__state">' + words + '</span>'
                    + '<span class="itl-tip__lane">' + esc(r.lane) + '</span></div>';
            }).join('') + '</div></div>';
    }

    /** 整张卡片的 HTML。opts.labelOf：主图的标签函数。 */
    function html(ctx, t, opts) {
        var esc = F().esc;
        var p = plan(ctx, t, opts);
        var out = '<div class="itl-tip"><div class="itl-tip__head"><b>' + hhmm(t) + '</b>';
        if (p.index) {
            var pct = p.index.pct;
            out += '<span>上证 ' + p.index.level.toFixed(2) + '（<span style="color:' + esc(QP.c(pct > 0 ? 'RED_HEAVY' : pct < 0 ? 'GREEN_HEAVY' : 'GREY_9'))
                + '">' + esc(F().pctText(pct, 2)) + '</span>）</span>';
        }
        out += '</div>';
        if (p.read) out += '<div class="itl-tip__read">' + esc(p.read) + '</div>';
        // 涨停泳道：这一分钟的涨停炸板按泳道分块，鼠标所在的泳道整块高亮（ctx.ztHover，见主图 _ztHover）
        if (ctx.zt && Z()) out += Z().tipHtml(ctx.zt, t, ctx.ztDot || ctx.ztHover);
        out += themeHtml(p.themes) + stockHtml(p.stocks);
        if (ctx.vol && V()) out += V().tipLine(ctx.vol, t);
        return out + '</div>';
    }

    return {THEME_MAX: THEME_MAX, THEME_MAX_ZT: THEME_MAX_ZT, MINOR_MAX: MINOR_MAX, STOCK_MAX: STOCK_MAX, NAME_MAX: NAME_MAX, MINOR: MINOR,
            plan: plan, html: html};
})();
