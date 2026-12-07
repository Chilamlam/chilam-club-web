/**
 * 盘中解析右栏「潜在补涨」面板（2026-10-13 第一版，Beta · 开发中）。读 /api/intraday_timeline/catch_up：
 *   - 上面一张龙头表：当日被当作"可能催生补涨"的高位股（规则选出或手工指定），按优先级从上往下（没走坏的在前，
 *     再看连板高度与十日偏离），带偏离、连板、今开今收、封单、同题材涨停只数和可被发散的属性；点一行只看它名下的股，再点一次取消；
 *   - 下面一张表：过线的补涨股，一只一行（当天判过多次取分数最高的一次，另写首次过线的时刻）。点表头排序，点名字开个股详情。
 * 看当前交易日时（2026-10-14）接口把上一个有数据的交易日的龙头和过线股一起带回来（行上 carried，标「昨」），行情都是当天此刻的：
 * 开盘前就能看昨天总结出的补涨，盘中当天新判出的排在一起。补涨表的「涨幅」「封单」两列是此刻行情（炸板写在封单列）。
 * 列序（10-14 用户定）：10日偏离、30日偏离、过线、价格、自流值、名称、涨幅、封单、判定时……；偏离、价格、自流值、封单用看盘表通用样式。
 * 「判定时」标这条判定是哪天的：「今·实时」当天实盘判出、「昨」昨日带入；「共同点」用接口给的简写以「+」连成一行，原文在悬停里；
 * 「模型理由」超过一行的截断，全文悬停看。
 * 宿主（timeline_right_tabs.js）在小 Tab 看得见时调 load(tradeDate)：换日期立即取，同一天每 10 秒带 ETag 重取；看当前交易日时
 * 另外订阅行情推送（QP.stream），行情一变就重取（最快 4 秒一次），推送断了仍有 10 秒一次的轮询。判定没变、只是行情变了时只换行情那几格，
 * 不整张重画（横向滚动位置、鼠标悬停的提示都不动）；按涨幅或封单排序时才整张重画。
 * 涨速榜上的「补」标记用同一份判定：marksAt(tradeDate) 返回这一天的全部判定（含昨日带过来的），timeline_table_style.js 按分钟截取；
 * 涨速榜自己取标记走 ensure()，只要判定不要行情（part=marks），判定没变就是 304。
 * 鼠标停在「补」上弹出补涨卡片（cardHtml + Card，见文件末尾），内容全部来自标记本身，不另取数。
 */
window.IntradayTimelineCatchUp = (function () {
    'use strict';

    var API_URL = '/api/intraday_timeline/catch_up';
    var POLL_MS = 8000;       // 宿主每 10 秒调一次 load，这里只挡掉更密的重复调用
    var TICK_MS = 4000;       // 行情推送触发的重取，最快多久一次
    // 只是行情变了时要换的格子（名字旁有今天的连板数）
    var QUOTE_COLS = ['offset_10d', 'offset_30d', 'price', 'free_mv', 'name', 'pct_now', 'fd_now'];
    var BIG_DROP_WARN = 2;    // 近 30 日大面超过几天绿底标出
    var REASON_MAX = 26;      // 模型理由在格子里最多显示几个字，全文悬停看
    var HELP_KEY = 'itl-catchup-info';
    var HELP_HTML = '<div class="qp-help-title">潜在补涨</div>'
        + '<div class="qp-help-intro">龙头走得高还没走坏时，找刚拉起来、可能在跟着补涨的低位股，还在开发、仅供参考。</div>'
        + '<div class="qp-help-list">'
        + '<div class="qp-help-item"><span class="qp-help-key">龙头表</span><span class="qp-help-desc">当天被当作龙头的股，点一行只看它名下的补涨股。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">可发散</span><span class="qp-help-desc">龙头身上可能被拿来发散的属性，比如题材、地域、名字里的字。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">补涨股</span><span class="qp-help-desc">刚拉起来、位置还低、和某只龙头有共同点的股，总分越高越像补涨。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">昨日带入</span><span class="qp-help-desc">上一个交易日判出来的龙头和补涨股，开盘前就能看。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">近30日 / 股性</span><span class="qp-help-desc">最近 30 天涨停、跌停、大面各几天，和程序算的股性分。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">涨速榜「补」</span><span class="qp-help-desc">涨速榜名字旁的「补」表示它在这张表里，鼠标停上去看补的是谁。</span></div>'
        + '</div>';

    var cache = {};   // trade_date → 最近一次成功的响应（涨速榜标记也读它）

    function esc(text) {
        return String(text == null ? '' : text).replace(/[&<>"']/g, function (ch) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch];
        });
    }

    function color(name) { return window.QP && window.QP.c ? window.QP.c(name) : ''; }

    function pct(value, digits) {
        if (value == null || isNaN(Number(value))) return '-';
        var n = Number(value) * 100;
        return (n >= 0 ? '+' : '') + n.toFixed(digits == null ? 2 : digits) + '%';
    }

    /** 此刻涨幅那一格：盘中盯盘那一套着色（小幅只用字色，涨停紫底）。 */
    function pctNowTd(row) {
        return styled('pct_chg', row.pct_now, {code: row.code, stock_type: row.stock_type, zt_dt_status: row.zt_now}, 'pct_now');
    }

    /** 此刻封单那一格：看盘表通用的封单着色；炸板没有封单，写「炸板」。 */
    function fdNowTd(row, key) {
        if (row.zt_now === 'was_zt') return '<td data-col="' + key + '"><span class="itl-cu__tag is-zb">炸板</span></td>';
        return styled('ts_fd_amount', row.ts_fd_amount, {code: row.code, stock_type: row.stock_type, zt_dt_status: row.zt_now}, key);
    }

    /** 封单列排序：封着的按封单大小排在前，其余按涨幅（与看盘表封单列同一规则）。 */
    // 封单排序分层（2026-11-13 用户，同全站封单排序）：涨停封单在前、越大越前；其余按涨幅；跌停封单垫底、越大越后
    function fdSortValue(row) {
        var fd = Number(row.ts_fd_amount) || 0;
        var status = row.zt_now || '';
        if (fd > 0 && /^zt/.test(status)) return fd * 1000 + 100;
        if (fd > 0 && /^dt/.test(status)) return -fd * 1000 - 100;
        return Number(row.pct_now) || 0;
    }

    function pctHtml(value, status) {
        if (value == null || isNaN(Number(value))) return '<span class="itl-cu__muted">-</span>';
        var zt = status === 'zt' || status === 'zt_yz';
        var dt = status === 'dt' || status === 'dt_yz';
        var word = status === 'zt_yz' ? '一字' : zt ? '涨停' : dt ? '跌停' : status === 'was_zt' ? '炸板' : '';
        var tone = zt ? color('PURPLE_HEAVY') : Number(value) > 0 ? color('RED_9') : Number(value) < 0 ? color('GREEN_8') : color('GREY_8');
        return '<span style="color:' + tone + (zt ? ';font-weight:700' : '') + '">' + pct(value) + '</span>'
            + (word ? '<span class="itl-cu__tag' + (zt ? ' is-zt' : '') + '">' + word + '</span>' : '');
    }

    function nameHtml(code, name) {
        var tone = window.QP_SU && window.QP_SU.nameColor ? window.QP_SU.nameColor(code) : '';
        return '<span class="stock-name-link itl-cu__name" data-stock-code="' + esc(code) + '" data-stock-name="' + esc(name)
            + '" data-stock-market="A"' + (tone ? ' style="color:' + tone + '"' : '') + '>' + esc(name) + '</span>';
    }

    /** 看盘表通用列的着色（偏离、连板、封单）；今开今收用盘中盯盘那一套（小幅只用字色）。 */
    function styled(col, value, row, key) {
        var cellOf = null;
        var quiet = window.IntradayTimelineTableStyle && window.IntradayTimelineTableStyle.cells;
        if (quiet && quiet[col]) cellOf = quiet[col](value, row);
        else if (window.WatchlistStyle && window.WatchlistStyle.renderCell) cellOf = window.WatchlistStyle.renderCell(col, value, row);
        if (!cellOf) return '<td data-col="' + (key || col) + '">' + esc(value == null ? '-' : value) + '</td>';
        var css = (cellOf.color ? 'color:' + cellOf.color + ';' : '') + (cellOf.bg ? 'background:' + cellOf.bg + ';' : '')
            + (cellOf.bold ? 'font-weight:700;' : '');
        return '<td data-col="' + (key || col) + '"' + (css ? ' style="' + css + '"' : '') + '>' + (cellOf.text == null ? '' : cellOf.text) + '</td>';
    }

    // 看盘表通用样式的几列（与个股细节表同一套）
    var COMMON_COLS = {offset_10d: true, offset_30d: true, price: true, free_mv: true};
    // 共同点按类别着色
    var SHARED_KIND = {'题材': 'theme', '地域': 'region', '名字': 'name', '论坛': 'forum'};

    /** 带过来的那一天比所看的交易日早几个交易日：1 =「昨」、2 =「前天」，再早写「N天前」；查不到交易日历时为空。 */
    function agoWord(row) {
        var ago = row.days_ago;
        return ago === 1 ? '昨' : ago === 2 ? '前天' : ago > 2 ? ago + '天前' : '';
    }

    /**
     * 判定是哪天的：当天实盘判出的「今·实时」（回放补的「今」），带过来的「昨 10-13」「前天 10-12」；看历史日时为空（就是所看的那天）。
     * 表格行（carried）与涨速榜标记（prev）都用它。
     */
    function judgedDay(row) {
        if (row.carried || row.prev) {
            var word = agoWord(row), day = String(row.day || '').slice(5);
            return '<span class="itl-cu__tag is-prev" title="' + esc(row.day || '') + ' 判出，带到今天看">' + esc(word ? word + ' ' + day : day) + '</span>';
        }
        if (!row.live_day) return '';
        return row.source === 'live' ? '<span class="itl-cu__tag is-today" title="今天盘中实时判出">今·实时</span>'
            : '<span class="itl-cu__tag is-today" title="今天的结果（回放补的）">今</span>';
    }

    /** 龙头表名字旁：带过来的龙头标「昨」「前天」。 */
    function dayTag(row) {
        return row.carried ? '<span class="itl-cu__tag is-prev" title="' + esc(row.day || '') + ' 的龙头，带到今天看">' + esc(agoWord(row) || '昨') + '</span>' : '';
    }

    /** 首次过线那一刻是怎么进来的：首次涨停写「首板」，先封板、同类后来才成片的写「板块跟上」。 */
    function triggerWord(trigger) {
        return trigger === '涨停' ? '首板' : trigger === '板块跟上' ? '板块跟上' : '';
    }

    var LEADER_HEADS = ['龙头', '10日偏离', '30日偏离', '昨连', '今连', '今开', '今收', '封单', '同题材涨停', '名下补涨', '可发散', '前一晚论坛'];

    function spreadHtml(leader) {
        var parts = [];
        if (leader.theme) parts.push(esc(leader.theme + (leader.theme_l2 ? '·' + leader.theme_l2 : '')));
        if (leader.province) parts.push(esc(leader.province) + (leader.region_ok ? '<b class="itl-cu__ok" title="已有人按它炒">✓</b>' : ''));
        (leader.tokens || []).forEach(function (t) { parts.push('「' + esc(t) + '」<b class="itl-cu__ok" title="已有人按它炒">✓</b>'); });
        return parts.join('、');
    }

    function leaderRow(leader, active) {
        var row = {code: leader.code, stock_type: leader.stock_type, zt_dt_status: leader.zt_now || leader.zt_status,
            prev_zt_dt_status: leader.prev_zt_dt_status};   // 连板昨、今两列认炸板（2026-11-13）
        var name = nameHtml(leader.code, leader.name) + '<span class="itl-cu__leader-cm">' + leader.board_cm + 'cm</span>'
            + dayTag(leader)
            + (leader.kind === 'manual' ? '<span class="itl-cu__tag is-manual">手工</span>' : '')
            + (leader.suspended ? '<span class="itl-cu__tag">停牌</span>' : '')
            + (leader.alive ? '' : '<span class="itl-cu__tag">走弱</span>');
        var forum = leader.forum && leader.forum.n
            ? esc(leader.forum.n + ' 条：' + (leader.forum.followers || []).slice(0, 4).map(function (f) { return f[0] + '(' + f[1] + ')'; }).join('、'))
            : '<span class="itl-cu__muted">-</span>';
        var pctNow = leader.pct_now != null ? leader.pct_now : leader.pct_chg;
        return '<tr class="itl-cu__lrow' + (active ? ' is-active' : '') + (leader.alive ? '' : ' is-dead') + '" data-itl-cu-leader="'
            + esc(leader.code) + '" aria-selected="' + (active ? 'true' : 'false') + '">'
            + '<td data-col="name" class="itl-cu__lname">' + name + '</td>'
            + styled('offset_10d', leader.offset_10d_now, row) + styled('offset_30d', leader.offset_30d, row)
            + styled('prev_lb', leader.prev_lb, row) + styled('today_lb', leader.suspended ? null : leader.today_lb, row)
            + (leader.suspended ? '<td class="itl-cu__muted">-</td><td class="itl-cu__muted">停牌</td>'
                : styled('pct_open', leader.pct_open, row) + styled('pct_chg', pctNow, row))
            + fdNowTd(leader, 'ts_fd_amount')
            + (leader.carried ? '<td class="itl-cu__muted" title="' + esc(leader.day || '') + ' 收盘时的只数">昨 ' + leader.sector_zt_n + '</td>'
                : '<td>' + leader.sector_zt_n + '</td>')
            + '<td>' + (leader.passed_n ? '<b>' + leader.passed_n + '</b>' : '<span class="itl-cu__muted">0</span>') + '</td>'
            + '<td class="itl-cu__wrap">' + spreadHtml(leader) + '</td>'
            + '<td class="itl-cu__wrap">' + forum + '</td></tr>';
    }

    function leaderTable(leaders, activeCode) {
        return '<div class="itl-cu__table-wrap"><table class="itl-cu__table itl-cu__ltable"><thead><tr>'
            + LEADER_HEADS.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('')
            + '</tr></thead><tbody>' + leaders.map(function (l) { return leaderRow(l, l.code === activeCode); }).join('')
            + '</tbody></table></div>';
    }

    var SCORE_TITLE = '越高越像补涨，只用来排先后；鼠标停在分数上看分项（龙头、板块、共性、自身）';
    // 这几列左边画一道深色分隔线，把行情、总分、近30日与股性、补涨依据、判定时几段隔开
    var SEP_COLS = {score: true, zt_n: true, chip_score: true, leader: true, judge_day: true};

    var COLUMNS = [
        {key: 'offset_10d', label: '10日偏离', sort: 'desc', title: '此刻的十日偏离'},
        {key: 'offset_30d', label: '30日偏离', sort: 'desc', title: '此刻的三十日偏离'},
        {key: 'price', label: '价格', sort: 'desc'},
        {key: 'free_mv', label: '自流值', sort: 'asc'},
        {key: 'name', label: '名称'},
        {key: 'pct_now', label: '涨幅', sort: 'desc', title: '所选交易日此刻（历史日是收盘）的涨幅'},
        {key: 'fd_now', label: '封单', sort: 'desc', title: '此刻的封单金额；炸板的写「炸板」。排序：封着涨停的按封单大小在前，其余按涨幅，封着跌停的垫底'},
        // 总分（程序打分）挪到封单右边（10-14 用户定）：分项在悬停里，不再单列
        {key: 'score', label: '总分', sort: 'desc', title: SCORE_TITLE},
        // 「近30日表现」一组（10-14 用户定）：判定日之前 30 个交易日涨停、跌停、大面的天数，0 留空，股性好坏让人自己看
        {key: 'zt_n', label: '涨停', group: '近30日表现', sort: 'desc', title: '近 30 个交易日涨停天数（含一字）'},
        {key: 'dt_n', label: '跌停', group: '近30日表现', sort: 'desc', title: '近 30 个交易日跌停天数（含一字）'},
        {key: 'big_drop_n', label: '大面', group: '近30日表现', sort: 'desc', title: '近 30 个交易日大面天数；超过 2 天绿底标出'},
        {key: 'chip_score', label: '股性', sort: 'desc', title: '股性分：涨停次日高开或连板加分，次日被砸、放量大阴、炸板减分（近 60 个交易日）'},
        // 补涨对象、共同点、理由比判定时更要紧，放在中间；方向并进共同点（只补共同点里没有的那几段）
        {key: 'leader', label: '补涨对象'},
        {key: 'shared', label: '共同点'},
        {key: 'reason', label: '模型理由'},
        // 「判定时」一组（10-14 用户定）：首次过线那一刻是哪天、几点、当日涨幅、5 分钟涨幅
        {key: 'judge_day', label: '哪天', group: '判定时', title: '今·实时 = 今天盘中实时判出；昨 / 前天 = 带过来的'},
        {key: 'first_minute', label: '时刻', group: '判定时', sort: 'asc', title: '首次过线的时刻（×N = 当天判过几次，悬停看每次）'},
        {key: 'first_pct_chg', label: '涨幅', group: '判定时', sort: 'desc', title: '首次过线那一分钟的当日涨幅'},
        {key: 'first_interval_pct_chg', label: '5m涨', group: '判定时', sort: 'desc', title: '首次过线那一分钟的 5 分钟涨幅'},
    ];

    /** 共同点的小标签；模型写的方向里共同点没有的那几段（接口给的 theme_extra）灰色补在最后，原方向在悬停里。 */
    function sharedChips(row) {
        var chips = (row.shared || []).map(function (s) {
            return '<span class="itl-cu__chip is-' + esc(SHARED_KIND[s.type] || 'other') + '" title="' + esc(s.type + '：' + s.text
                + (s.points ? ' · ' + s.points + ' 分' : '')) + '">' + esc(s.short || s.text) + '</span>';
        });
        if (row.theme_extra) {
            chips.push('<span class="itl-cu__chip is-other" title="' + esc('模型写的方向：' + row.theme) + '">' + esc(row.theme_extra) + '</span>');
        }
        return chips;
    }

    function partsText(row) {
        return '龙头 ' + row.score_leader + '/30 · 板块 ' + row.score_sector + '/30 · 共性 ' + row.score_shared + '/25 · 自身 ' + row.score_self + '/15';
    }

    function cellHtml(col, row) {
        switch (col.key) {
        case 'zt_n': case 'dt_n': return row[col.key] ? String(row[col.key]) : '';
        case 'big_drop_n': return row.big_drop_n ? '<span class="itl-cu__cnt' + (row.big_drop_n > BIG_DROP_WARN ? ' is-warn' : '') + '">' + row.big_drop_n + '</span>' : '';
        case 'judge_day': return judgedDay(row) || '<span class="itl-cu__muted">当日</span>';
        case 'first_minute': {
            var tries = (row.history || []).map(function (h) { return h.minute + ' ' + h.score + ' 分' + (h.passed ? '' : '（未过线）'); }).join('\n');
            return esc(row.first_minute) + (row.judged > 1 ? '<span class="itl-cu__muted" title="' + esc('当天判过 ' + row.judged + ' 次：\n' + tries) + '"> ×' + row.judged + '</span>' : '');
        }
        case 'name': return nameHtml(row.code, row.name) + (row.today_lb >= 2 ? '<span class="itl-cu__tag">' + row.today_lb + '板</span>' : '')
            + (window.LhbTag && (row.lhb_tags || []).length ? window.LhbTag.html(row.lhb_tags) : '');
        case 'chip_score': {
            if (!row.chip) return '<span class="itl-cu__muted">-</span>';
            var tone = row.chip.level === 'bad' ? ' is-bad' : row.chip.level === 'good' ? ' is-good' : '';
            return '<span class="itl-cu__chip-score' + tone + '" title="' + esc(row.chip.text) + '">' + row.chip.score + '</span>';
        }
        case 'first_pct_chg': return pctHtml(row.first_pct_chg, row.first_zt_status)
            + (triggerWord(row.first_trigger) ? '<span class="itl-cu__muted"> ' + triggerWord(row.first_trigger) + '</span>' : '');
        case 'first_interval_pct_chg': return row.first_interval_pct_chg == null ? '<span class="itl-cu__muted">-</span>' : pct(row.first_interval_pct_chg);
        case 'leader': return esc(row.leader) + (row.relation === '跟随' ? '<span class="itl-cu__tag is-manual">跟随</span>' : '');
        case 'shared': return sharedChips(row).join('<span class="itl-cu__plus">+</span>');
        case 'reason': {
            var text = row.reason || (row.fit ? '' : '（模型未给出）');
            var cut = text.length > REASON_MAX ? text.slice(0, REASON_MAX) + '…' : text;
            return (row.fit ? '<span class="itl-cu__fit is-' + (row.fit === '高' ? 'high' : row.fit === '中' ? 'mid' : 'low') + '">贴合' + esc(row.fit) + '</span>' : '')
                + '<span' + (cut !== text ? ' title="' + esc(text) + '"' : '') + '>' + esc(cut) + '</span>';
        }
        case 'score': return '<b title="' + esc(partsText(row)) + '">' + row.score + '</b>';
        default: return '';
        }
    }

    /** 补涨表表头：成组的列（判定时）上面一行写组名、下面一行写子列，其余列跨两行。 */
    function headHtml(sort) {
        var th = function (c, span) {
            var mark = c.key === sort.key ? (sort.dir === 'desc' ? ' ▼' : ' ▲') : '';
            return '<th' + (span || '') + (SEP_COLS[c.key] ? ' data-sep="1"' : '') + (c.sort ? ' class="is-sortable" data-itl-cu-sort="' + c.key + '"' : '') + (c.title ? ' title="' + esc(c.title) + '"' : '')
                + ' data-col="' + c.key + '">' + esc(c.label) + mark + '</th>';
        };
        var top = '', sub = '';
        COLUMNS.forEach(function (c, i) {
            if (!c.group) { top += th(c, ' rowspan="2"'); return; }
            sub += th(c);
            if (i === 0 || COLUMNS[i - 1].group !== c.group) {
                var n = COLUMNS.filter(function (x) { return x.group === c.group; }).length;
                top += '<th colspan="' + n + '" class="itl-cu__group"' + (SEP_COLS[c.key] ? ' data-sep="1"' : '') + '>' + esc(c.group) + '</th>';
            }
        });
        return '<tr>' + top + '</tr><tr>' + sub + '</tr>';
    }

    function cellTd(col, row) {
        var html = cellTdRaw(col, row);
        return SEP_COLS[col.key] ? html.replace(/^<td/, '<td data-sep="1"') : html;
    }

    function cellTdRaw(col, row) {
        if (COMMON_COLS[col.key]) return styled(col.key, row[col.key], row, col.key);
        if (col.key === 'pct_now') return pctNowTd(row);
        if (col.key === 'fd_now') return fdNowTd(row, 'fd_now');
        return '<td data-col="' + col.key + '">' + cellHtml(col, row) + '</td>';
    }

    function sortValue(key, row) {
        if (key === 'chip_score') return row.chip ? row.chip.score : null;
        if (key === 'fd_now') return fdSortValue(row);
        if (key === 'first_minute') return (row.carried ? '0 ' : '1 ') + row.first_minute;   // 昨日带入的排在当天的前面
        return row[key];
    }

    class Panel {
        constructor(host) {
            this.host = host;
            this.date = null;
            this.url = '';
            this.data = null;
            this.leader = '';                       // 只看哪只龙头名下的
            this.sort = {key: 'score', dir: 'desc'};
            this.seq = 0;
            this.lastAt = 0;
            this.loading = false;
            this.host.addEventListener('click', (event) => this._onClick(event));
            // 行情推送：看的是当前交易日、这块面板又看得见时，行情一变就重取（大 Tab 不在前台、浏览器在后台时推送本身不触发）
            this._off = window.QP && window.QP.stream && window.QP.stream.subscribe
                ? window.QP.stream.subscribe({scope: 'IntradayTimeline', onTick: () => this._onTick()}) : null;
        }

        /** 看得见时调用：换日期立即取，同一天最快 minGap 毫秒取一次（默认按宿主的 10 秒轮询）；没变化时服务端回 304，不重画。 */
        load(tradeDate, minGap) {
            var date = tradeDate || '';
            var changed = date !== this.date;
            if (!changed && (this.loading || Date.now() - this.lastAt < (minGap || POLL_MS))) return Promise.resolve();
            if (changed) { this.date = date; this.data = null; this.url = ''; this.leader = ''; this._message('加载中…'); }
            if (!window.QP || !window.QP.fetchJson) return Promise.resolve();
            var seq = ++this.seq;
            var started = performance.now();
            var url = API_URL + '?trade_date=' + encodeURIComponent(date);
            var reuse = !!this.data && this.url === url;   // 手上正是这个地址上次的响应才带 ETag
            this.lastAt = Date.now();
            this.loading = true;
            return window.QP.fetchJson(url, {metrics: true, etag: reuse}).then((data) => {
                if (seq !== this.seq) return;
                this.loading = false;
                if (!data || data === window.QP.NOT_MODIFIED) return;
                remember(date, data);
                this.debug = {api_ms: data._api_ms != null ? data._api_ms : Math.round(performance.now() - started),
                              payload_kb: data._payload_kb, url: url, chart_meta: data._meta};
                var before = this.data;
                this.data = data;
                this.url = url;
                if (before && before.version === data.version && this._sameRows(before, data)) this._patchQuotes();
                else this._paint();
            }).catch((error) => {
                if (seq !== this.seq) return;
                this.loading = false;
                if (error && error.guestLimited) return;
                if (!this.data) this._message('加载失败：' + ((error && error.message) || '未知错误'), true);
            });
        }

        destroy() {
            this.seq += 1;
            if (this._off) this._off();
            this._off = null;
            this.host.innerHTML = '';
        }

        _onTick() {
            if (this.host.hidden || this.date == null || !this.data || !this.data.live) return;
            this.load(this.date, TICK_MS);
        }

        _message(text, isError) {
            this.host.innerHTML = '<div class="itl-review__empty' + (isError ? ' is-error' : '') + '">' + esc(text) + '</div>';
        }

        _onClick(event) {
            var card = event.target.closest('[data-itl-cu-leader]');
            if (card) {
                var code = card.getAttribute('data-itl-cu-leader');
                // 只看一只龙头名下时默认按封单排（封着的按封单大小在前，其余按涨幅）；取消时回到点之前的排序
                if (!this.leader) this.sortBefore = this.sort;
                this.leader = this.leader === code ? '' : code;
                this.sort = this.leader ? {key: 'fd_now', dir: 'desc'} : (this.sortBefore || this.sort);
                this._paint();
                return;
            }
            var th = event.target.closest('[data-itl-cu-sort]');
            if (!th) return;
            var key = th.getAttribute('data-itl-cu-sort');
            var col = COLUMNS.filter(function (c) { return c.key === key; })[0];
            if (!col || !col.sort) return;
            this.sort = this.sort.key === key ? {key: key, dir: this.sort.dir === 'desc' ? 'asc' : 'desc'} : {key: key, dir: col.sort};
            this._paint();
        }

        _rows() {
            var rows = (this.data.stocks || []).filter((r) => !this.leader || r.leader_code === this.leader);
            var key = this.sort.key, sign = this.sort.dir === 'desc' ? -1 : 1;
            return rows.slice().sort(function (a, b) {
                var x = sortValue(key, a), y = sortValue(key, b);
                if (x == null) return 1;
                if (y == null) return -1;
                return x === y ? 0 : (x < y ? -1 : 1) * sign;
            });
        }

        /** 两次响应的龙头和个股是同一批、同一顺序（只是行情不同）。 */
        _sameRows(a, b) {
            var codes = function (d) {
                return (d.leaders || []).map(function (l) { return l.code; }).join(',') + '|'
                    + (d.stocks || []).map(function (r) { return r.code; }).join(',');
            };
            return codes(a) === codes(b);
        }

        /** 只是行情变了：换掉行情那几格。按涨幅或封单排序时顺序可能变，整张重画。 */
        _patchQuotes() {
            if (this.sort.key === 'pct_now' || this.sort.key === 'fd_now') { this._paint(); return; }
            var lbody = this.host.querySelector('.itl-cu__ltable tbody');
            var lhtml = (this.data.leaders || []).map((l) => leaderRow(l, l.code === this.leader)).join('');
            if (lbody && lhtml !== this.lhtml) { lbody.innerHTML = lhtml; this.lhtml = lhtml; }   // 没变不换，保住悬停提示
            var byCode = {};
            (this.data.stocks || []).forEach(function (row) { byCode[row.code] = row; });
            var cols = COLUMNS.filter(function (c) { return QUOTE_COLS.indexOf(c.key) >= 0; });
            var cells = this.cells || (this.cells = {});
            this.host.querySelectorAll('.itl-cu__stable tbody tr[data-code]').forEach(function (tr) {
                var row = byCode[tr.getAttribute('data-code')];
                if (!row) return;
                cols.forEach(function (col) {
                    // 格子内容没变就不换：换掉会把鼠标正停着的悬停提示（名字旁的三板组等）冲掉
                    var key = row.code + '|' + col.key;
                    var html = cellTd(col, row);
                    var td = tr.querySelector('td[data-col="' + col.key + '"]');
                    if (!td || cells[key] === html) return;
                    td.outerHTML = html;
                    cells[key] = html;
                });
            });
            if (window.DebugPopover && window.DebugPopover.attach && this.debug) window.DebugPopover.attach(this.host, this.debug);
        }

        _paint() {
            var data = this.data;
            var day = String(data.trade_date || '').slice(5);
            var stats = data.stats || {};
            var meta = [day, '龙头 ' + (data.leaders || []).length + ' 只'];
            if (stats.prev_date) {
                // 看当前交易日：当天新判出的和昨日带过来的分开报数
                meta.push(stats.judged ? '今日过线 ' + (stats.passed_stocks || 0) + ' 只' : '今日还没有新的判定');
                meta.push('昨日（' + String(stats.prev_date).slice(5) + '）带入 ' + (stats.carried_stocks || 0) + ' 只');
            } else {
                meta.push('过线 ' + (stats.passed_stocks || 0) + ' 只');
            }
            meta.push(stats.source === 'live' ? '实盘' : stats.source === 'replay' ? '回放生成' : '');
            if (stats.model_calls) meta.push('模型 ' + stats.model_calls + ' 次 · 输入 ' + stats.input_tokens + ' / 输出 ' + stats.output_tokens + ' Token');
            var head = '<div class="itl-cu__head"><span class="itl-cu__title">潜在补涨</span>'
                + '<span class="itl-beta" title="口径还在调整，结果仅供参考">Beta · 开发中</span>'
                + '<button type="button" class="qp-help-toggle" data-qp-help="' + HELP_KEY + '" data-qp-help-width="620" aria-label="查看潜在补涨口径说明">?</button>'
                + '<span class="itl-cu__meta">' + esc(meta.filter(Boolean).join(' · ')) + '</span>'
                + '<span class="itl-cu__tools">' + (window.DebugPopover ? window.DebugPopover.iconHtml({}) : '') + '</span></div>';
            if (!(data.leaders || []).length) {
                this.host.innerHTML = head + '<div class="itl-review__empty">这一天还没有潜在补涨的数据。</div>';
                this._bind();
                return;
            }
            // 轮询重画时保住两张表各自的横向滚动位置
            var scrolls = Array.prototype.map.call(this.host.querySelectorAll('.itl-cu__table-wrap'), function (el) { return el.scrollLeft; });
            var picked = (data.leaders || []).filter((l) => l.code === this.leader)[0];
            var leaders = leaderTable(data.leaders, this.leader)
                + '<div class="itl-cu__sub">' + (picked ? '只看 <b>' + esc(picked.name) + '</b> 名下的补涨股（再点一次这一行看全部）' : '全部补涨股（点龙头表的一行只看它名下的）') + '</div>';
            var rows = this._rows();
            var cells = this.cells = {};
            this.lhtml = (data.leaders || []).map((l) => leaderRow(l, l.code === this.leader)).join('');
            var table = '<div class="itl-cu__table-wrap"><table class="itl-cu__table itl-cu__stable"><thead>' + headHtml(this.sort)
                + '</thead><tbody>' + (rows.length ? rows.map(function (row) {
                return '<tr data-code="' + esc(row.code) + '">' + COLUMNS.map(function (c) {
                    var html = cellTd(c, row);
                    cells[row.code + '|' + c.key] = html;          // 记下每格画的内容，行情补丁据此只换变了的格子
                    return html;
                }).join('') + '</tr>';
            }).join('') : '<tr><td class="itl-cu__none" colspan="' + COLUMNS.length + '">这只龙头名下还没有过线的股</td></tr>')
                + '</tbody></table></div>';
            this.host.innerHTML = head + leaders + table;
            Array.prototype.forEach.call(this.host.querySelectorAll('.itl-cu__table-wrap'), function (el, i) {
                if (scrolls[i]) el.scrollLeft = scrolls[i];
            });
            this._bind();
        }

        _bind() {
            if (window.HelpPopover && window.HelpPopover.bind) {
                var html = {};
                html[HELP_KEY] = HELP_HTML;
                window.HelpPopover.bind(this.host, {htmlByKey: html});
            }
            if (window.DebugPopover && window.DebugPopover.attach && this.debug) window.DebugPopover.attach(this.host, this.debug);
        }
    }

    /** 记下某一天的判定（面板取整包、涨速榜只取标记，都走这里）；判定变了就通知涨速榜重画标记。 */
    function remember(asked, data) {
        var before = cache[data.trade_date] && cache[data.trade_date].version;
        var entry = {version: data.version, marks: data.marks || [], live: !!data.live};
        cache[data.trade_date] = entry;
        if (asked) cache[asked] = entry;
        if (before !== data.version) {
            window.document.dispatchEvent(new window.CustomEvent('itl:catch-up', {detail: {tradeDate: data.trade_date}}));
        }
    }

    /** 这一天是不是当前交易日（卡片据此写「今·实时」还是只写日期）。 */
    function isLive(tradeDate) { return !!(cache[tradeDate] && cache[tradeDate].live); }

    /** 涨速榜标记用：这一天已取到的全部判定（没取过返回空数组）。 */
    function marksAt(tradeDate) {
        var data = cache[tradeDate];
        return (data && data.marks) || [];
    }

    /** 涨速榜要标记时调用：取一次这一天的判定（不带行情；同一天 10 秒内不重复取，判定没变是 304）。 */
    var fetching = {};
    var marksUrl = {};   // 已经取到过标记的地址（再取时带 ETag）
    function ensure(tradeDate) {
        var now = Date.now();
        if (!tradeDate || !window.QP || !window.QP.fetchJson || (fetching[tradeDate] && now - fetching[tradeDate] < 10000)) return;
        fetching[tradeDate] = now;
        var url = API_URL + '?trade_date=' + encodeURIComponent(tradeDate) + '&part=marks';
        window.QP.fetchJson(url, {silent403: true, etag: !!marksUrl[url], pagePerf: false}).then(function (data) {
            if (!data || data === window.QP.NOT_MODIFIED) return;
            marksUrl[url] = true;
            remember(tradeDate, data);
        }).catch(function () { /* 标记取不到不影响涨速榜 */ });
    }

    // ── 「补」悬停卡片（2026-10-14）────────────────────────────
    var PART_MAX = {score_leader: 30, score_sector: 30, score_shared: 25, score_self: 15};
    var PART_WORD = {score_leader: '龙头', score_sector: '板块', score_shared: '共性', score_self: '自身'};

    /** 一条判定的卡片内容：补涨谁、凭什么（共同点、模型理由）、分数构成、判定那一刻的样子。mark 来自标记接口。 */
    function cardHtml(mark) {
        var sep = '<span class="itl-cu-card__sep">·</span>';
        var verdict = mark.prev || mark.passed ? '<span class="itl-cu-card__ok">已过线</span>' : '<span class="itl-cu-card__weak">只过主线门，还不够像</span>';
        if (mark.judged_n > 1) verdict += sep + '当天判过 ' + mark.judged_n + ' 次';
        if (mark.sector_zt_n) verdict += sep + '同题材涨停 ' + mark.sector_zt_n + ' 只';
        // 判定时：哪天、几点（带过来的写首次过线那一刻，与补涨表一致）、当日涨幅、5 分钟涨幅
        var when = (judgedDay(mark) || '<span class="itl-cu__tag">' + esc(String(mark.trade_date || '').slice(5) || '当日') + '</span>')
            + '<b class="itl-cu-card__time">' + esc(mark.prev ? mark.first_minute || '' : mark.minute) + '</b>';
        var boards = mark.leader_boards ? '<span class="itl-cu__tag">' + mark.leader_boards + '板</span>' : '';
        var shared = (mark.shared || []).map(function (s) {
            return '<div class="itl-cu-card__shared"><span class="itl-cu__chip is-' + esc(SHARED_KIND[s.type] || 'other') + '" title="'
                + esc(s.type + '：' + s.text) + '">' + esc(s.short || s.text) + '</span>'
                + (s.points ? '<span class="itl-cu__muted">' + s.points + ' 分</span>' : '') + '</div>';
        }).join('') + (mark.theme_extra ? '<div class="itl-cu-card__shared"><span class="itl-cu__chip is-other" title="'
            + esc('模型写的方向：' + mark.theme) + '">' + esc(mark.theme_extra) + '</span><span class="itl-cu__muted">方向</span></div>' : '');
        var reason = mark.reason ? esc(mark.reason) : '<span class="itl-cu__muted">（模型未给出）</span>';
        var parts = Object.keys(PART_MAX).map(function (key) {
            return '<span class="itl-cu-card__part">' + PART_WORD[key] + ' <b>' + (mark[key] == null ? '-' : mark[key]) + '</b>'
                + '<span class="itl-cu__muted">/' + PART_MAX[key] + '</span></span>';
        }).join('');
        var row = function (label, body) { return '<div class="itl-cu-card__k">' + label + '</div><div class="itl-cu-card__v">' + body + '</div>'; };
        return '<div class="itl-cu-card__head"><span class="itl-cu-card__who">' + esc(mark.name || '') + '</span>'
            + '<span class="itl-cu-card__rel">' + esc(mark.relation || '补涨') + '</span>'
            + '<span class="itl-cu-card__leader">' + esc(mark.leader) + '</span>' + boards
            + (mark.relation === '跟随' ? '<span class="itl-cu__tag is-manual">手工龙头</span>' : '') + '</div>'
            + '<div class="itl-cu-card__sub">' + verdict + '</div>'
            + '<div class="itl-cu-card__grid">'
            + row('判定时', when + pctHtml(mark.pct_chg, mark.zt_status)
                + (triggerWord(mark.trigger) ? '<span class="itl-cu__muted"> ' + triggerWord(mark.trigger) + '</span>' : '')
                + (mark.interval_pct_chg != null ? sep + '5m ' + pct(mark.interval_pct_chg) : ''))
            + row('共同点', shared || '<span class="itl-cu__muted">-</span>')
            + row('模型', (mark.fit ? '<span class="itl-cu__fit is-' + (mark.fit === '高' ? 'high' : mark.fit === '中' ? 'mid' : 'low') + '">贴合'
                + esc(mark.fit) + '</span>' : '') + reason)
            + row('总分', '<b class="itl-cu-card__score">' + mark.score + '</b>' + parts)
            + '</div>';
    }

    /**
     * 「补」标记的悬停卡片：鼠标停 0.12 秒弹出，移开 0.22 秒后消失；鼠标可以移进卡片（停在上面不消失）。
     * 点一下「补」把卡片钉住，再点它、点卡片外面或按 Esc 关闭。挂在 body 上、position: fixed，用公共的
     * computeAnchoredBox 定位（已处理站内缩放）：标记在屏幕右侧时卡片朝左弹，从这一行下沿往下，放不下翻到上方。
     * 涨速榜每几秒重画一次，「补」会换成新的元素：按（股票、交易日、分钟）认是不是同一个，重画不会让卡片闪。
     */
    var Card = (function () {
        var SHOW_DELAY = 120, HIDE_DELAY = 220, WIDTH = 420, MAX_HEIGHT = 520;
        var pop = null, key = '', pinned = false, showTimer = null, hideTimer = null, bound = false;

        function keyOf(el) {
            return [el.getAttribute('data-itl-cu-card'), el.getAttribute('data-itl-cu-date'), el.getAttribute('data-itl-cu-minute')].join('|');
        }

        function close() {
            clearTimeout(showTimer);
            clearTimeout(hideTimer);
            showTimer = hideTimer = null;
            if (pop && window.QPEscStack) window.QPEscStack.remove(pop);
            if (pop && pop.parentNode) pop.parentNode.removeChild(pop);
            pop = null;
            key = '';
            pinned = false;
        }

        function scheduleHide() {
            if (pinned || hideTimer) return;
            hideTimer = setTimeout(function () { hideTimer = null; if (!pinned) close(); }, HIDE_DELAY);
        }

        function show(trigger, pin) {
            var style = window.IntradayTimelineTableStyle;
            var mark = style && style.bestMark && style.bestMark(trigger.getAttribute('data-itl-cu-card'),
                {tradeDate: trigger.getAttribute('data-itl-cu-date'), minute: trigger.getAttribute('data-itl-cu-minute')});
            if (!mark) return;
            close();
            pop = document.createElement('div');
            pop.className = 'itl-cu-card';
            pop.setAttribute('role', 'dialog');
            pop.setAttribute('aria-label', '潜在补涨：' + (mark.name || '') + ' ' + (mark.relation || '') + ' ' + mark.leader);
            pop.innerHTML = cardHtml(mark);
            pop.style.position = 'fixed';
            pop.style.visibility = 'hidden';
            pop.style.width = WIDTH + 'px';
            document.body.appendChild(pop);
            if (window.QPEscStack) window.QPEscStack.push(pop, close);   // Esc 只关最上面一层
            var box = typeof window.computeAnchoredBox === 'function' ? window.computeAnchoredBox(trigger, {
                width: WIDTH, gap: 8, anchorBelow: true, verticalGap: 4, height: Math.min(pop.offsetHeight || 200, MAX_HEIGHT),
            }) : {left: 8, top: '8px', width: WIDTH, maxHeight: MAX_HEIGHT};
            pop.style.left = box.left + 'px';
            pop.style.top = box.top;
            pop.style.width = box.width + 'px';
            pop.style.maxHeight = Math.min(box.maxHeight, MAX_HEIGHT) + 'px';
            pop.style.visibility = '';
            key = keyOf(trigger);
            pinned = !!pin;
        }

        function markOf(target) { return target && target.closest ? target.closest('[data-itl-cu-card]') : null; }

        function bind() {
            if (bound) return;
            bound = true;
            document.addEventListener('mouseover', function (event) {
                var trigger = markOf(event.target);
                if (pop && pop.contains(event.target)) { clearTimeout(hideTimer); hideTimer = null; return; }
                if (!trigger) { clearTimeout(showTimer); if (pop) scheduleHide(); return; }
                if (pinned) return;
                if (pop && keyOf(trigger) === key) { clearTimeout(hideTimer); hideTimer = null; return; }
                clearTimeout(showTimer);
                showTimer = setTimeout(function () { if (trigger.isConnected) show(trigger, false); }, SHOW_DELAY);
            });
            document.addEventListener('click', function (event) {
                var trigger = markOf(event.target);
                if (trigger) {
                    if (pinned && keyOf(trigger) === key) close();
                    else show(trigger, true);
                    return;
                }
                if (pop && pinned && !pop.contains(event.target)) close();
            });
        }

        return {bind: bind, close: close, isOpen: function () { return !!pop; }, isPinned: function () { return pinned; }};
    })();

    Card.bind();

    return {Panel: Panel, marksAt: marksAt, isLive: isLive, ensure: ensure, cardHtml: cardHtml, Card: Card, HELP_HTML: HELP_HTML, EVENT: 'itl:catch-up'};
})();
