/**
 * 盘中解析 · 右栏涨速榜那块面板的两张表（上方涨速榜 / 跌速榜 timeline_speed.js、下方所选事件那一分钟的个股表 timeline_stocks.js）共用的表格样式。
 * 列配置、排序、单元格交互仍是整体情绪涨速榜那一份（FilterTableStyles.intraday_speed_rank），这里只换四列的着色
 * （2026-10-13 用户定：小涨小跌只用字色，底色留给大幅波动，否则满屏底色抢注意力）：
 *   - 今开、今收：按板块涨跌停幅度分档，主板 4% 以内只有字色，≥4% 淡红底，≥7% 中红底，涨停紫底；
 *     创业板 / 科创板按 20% 同比例放大（8% / 14%），北交所按 30%（12% / 21%）。今收的涨停、跌停认行情状态，
 *     今开没有状态，开在涨跌停价附近（幅度的 98% 以上）算涨停、跌停开盘。
 *   - 开收差：10% 以内只有字色，≥10% 淡红底，≥15% 淡紫底（不分板块）。
 *   - 区间涨幅（1m / 5m 涨、跌）：2.5% 以内只有字色，≥2.5% 淡红底，≥5% 中红底，≥10% 紫底。
 * 下跌一侧对称：同样的档位换成淡绿、中绿、深绿。有底色的格子一律白字，所以淡色档用色板里偏深一点的淡红 / 淡绿 / 淡紫，
 * 保证白字看得清。整体情绪的涨速榜不走这里，仍是原着色。
 * 另外在名字旁加潜在补涨的「补」标记（见 catchUpMark，数据来自 timeline_catchup.js）；个股卡最近 3 分钟出卡、升档、封板的股，
 * 股名格包一层呼吸高亮（timeline_stock_alerts.js 的 nameHtml，10-23）；题材库成分股表在名字右边
 * 还有「层级」（核心酒红、一般灰）。原来名字左边的「统一概念」10-25 起不再显示，11-06 起这里也不再有它的渲染（次概念列的位置给了拉升概念）。题材催化不在个股表上（10-16 下午用户定：催化是题材级的，见 timeline_catalysts.js）。
 * 2026-10-26 用户定：原来末尾的「近期催化」（看盘表老口径）去掉，换成 AI「异动原因」，排在 5m额 后面（timeline_reasons.js；
 * 表格数据先经它的 withColumn 补上这一列，跌速方向不补；整体情绪页的涨速榜不走这里；近期催化列 11-09 全站删除）。异动原因格靠左（10-26 晚用户定）。
 * 10-26 晚用户定：三张表去掉「细分」（以后看异动原因）和「强榜」两列，昨连、今连、股性挪到价格左边。
 * 2026-11-10 用户定：涨停时间（今 / 昨）、连板（昨 / 今）随涨速榜公共样式变成双层表头（filter_table_styles.js 的复合列），
 * 两张表的涨停时间都有今、昨两个子列，默认在封流比右边；股性默认收起（默认列设置见 timeline_speed.js 的 DEFAULTS）。
 * 2026-11-06 用户定：区间金额一列改成「5m额/占流比」（11-12 起拆成额、占流两列，见下）：额过线橙底、占流比过线蓝底，各自一块，中间隔一个空格；
 * 阈值按窗口分档（build 的 opts.windowMinutes，涨速榜跟 1 / 5 分钟切换，成分股与个股快照是 5 分钟）。
 * 2026-11-10 用户定：5 分钟涨速榜在 5m额 后面再加「1m涨」「1m额/占流比」（行字段 pct_chg_1m / amount_1m，接口只在 5 分钟窗口带），
 * 着色同区间涨幅与 1 分钟窗口的额 / 占流比；1 分钟窗口的榜没有这两列（数据里没有就不画）。
 * 2026-11-12 用户定：区间三列和 1 分钟三列各合成一个复合列（双层表头）——总表头「5分钟」（1 分钟窗口的榜写「1分钟」）、「1分钟」，
 * 下面各「涨 / 额 / 占流」三个子列；原来挤在一格的「额/占流比」拆成额、占流两列（占流 = 额 ÷ 自流值，由表格渲染器现算 interval_share /
 * share_1m），阈值不变，过线改成整格底色。两组左右各一条 2px 黑色竖线，从表头贯通到表底（HEADER_GROUPS 的 edge），在宽表里一眼找到这块。
 * 同日：封流比、涨停时间两组（今 / 昨）也是同样的竖线，由表格组件对全站个股表默认加（filter_table_style_base.js 的 _DEFAULT_EDGE_FIELDS）。
 * 同日：名字右边加「个股卡」（这只股此刻的个股卡档位，timeline_stock_alerts.js 的 withLevels / levelCell），涨速榜和成分股表都有、默认展示。
 * 同日：涨速跌速榜加「拉升概念」（跌速时表头写「打压概念」，timeline_pull.js 的 withColumn 补上这一列），紧挨在昨概念右边，
 * 染色同昨概念（次概念列，见 pullCell），点表头按它归组排序。只有涨速跌速榜补这一列，别的表没有这列数据就不显示。
 * 2026-11-27 用户定：左栏「竞价最后一分钟」（timeline_auction_minute.js）用同一份列配置，build 传 opts.auctionMinute：
 * 去掉「5分钟」「1分钟」两组，在原「1分钟」的位置放一组「9:24~9:25」（涨 / 额 / 占流，字段 auction_pct_chg / auction_amount / auction_share，
 * 写侧算好，占流 = 股数增量 ÷ 自由流通股本，不由渲染器现算）；着色同 1 分钟组（额 ≥3000 万橙底、占流 ≥1% 蓝底）。
 * 同日：「9:24~9:25」左边加「竞换手」（auction_turnover，竞价结束定格的换手 = 撮合累计股数 ÷ 自由流通股本，和随行情变的「换手」
 * 不是一回事）；数值比日换手小一个量级，着色按全市场竞价换手的分位（QP_SU.auctionTurnover，同日用户定），表头带问号讲颜色。
 * 文本格式与原样式单元一致（对应 Python 的 PctChgInfo_Pct_StyleUnit、StockNextDayPctOpen_SU、
 * StockOpenClosePctDiffStyleUnit、StockPctChgStyleUnit），只改颜色分档。
 */
window.IntradayTimelineTableStyle = (function () {
    'use strict';

    var EPS = 1e-9;
    var c = function (name) { return window.QP.c(name); };

    function num(v) {
        return (v == null || v === '' || isNaN(Number(v))) ? null : Number(v);
    }

    function cell(text, color, bg) {
        return {text: text, color: color, bg: bg || '', bold: false, fontSize: null};
    }

    /** 空值留白：空文本、不上底色（2026-11-05 用户定，全站前端表格空值不铺灰底）。 */
    function emptyCell() {
        return cell('', c('GREY_8'), '');
    }

    /** 只有字色：涨红、跌绿、平灰。 */
    function plain(text, n) {
        return cell(text, n > 0 ? c('RED_9') : n < 0 ? c('GREEN_8') : c('GREY_8'));
    }

    /** tier: 1 淡、2 中、3 顶格（涨停紫 / 跌停深绿）。有底色的格子一律白字（10-13 用户定）。 */
    function tinted(text, n, tier) {
        var up = n > 0;
        var bg = tier >= 3 ? (up ? 'PURPLE_HEAVY' : 'GREEN_9') : tier === 2 ? (up ? 'RED_5' : 'GREEN_6') : (up ? 'RED_2' : 'GREEN_2');
        return cell(text, c('WHITE'), c(bg));
    }

    function signedPct(n) {
        return (n >= 0 ? '+' : '') + (n * 100).toFixed(2) + '%';
    }

    /** 板块涨跌停幅度：主板 10%，创业板 / 科创板 20%，北交所 30%。 */
    function limitOf(row) {
        var type = row && row.stock_type;
        if (type === 'SZ.30' || type === 'SH.68') return 0.2;
        if (type === 'BJ') return 0.3;
        return 0.1;
    }

    function dayTier(n, row) {
        var ratio = Math.abs(n) / limitOf(row);
        return ratio >= 0.7 - EPS ? 2 : ratio >= 0.4 - EPS ? 1 : 0;
    }

    function pctChg(v, row) {
        var n = num(v);
        if (n == null) return emptyCell();
        var text = signedPct(n);
        var status = row && row.zt_dt_status;
        if (status === 'zt' || status === 'zt_yz') return tinted(text, 1, 3);
        if (status === 'dt' || status === 'dt_yz') return tinted(text, -1, 3);
        var tier = dayTier(n, row);
        return tier ? tinted(text, n, tier) : plain(text, n);
    }

    function pctOpen(v, row) {
        var n = num(v);
        if (n == null) return emptyCell();
        var text = signedPct(n);
        if (Math.abs(n) >= limitOf(row) * 0.98) return tinted(text, n, 3);
        var tier = dayTier(n, row);
        return tier ? tinted(text, n, tier) : plain(text, n);
    }

    function pctOpenCloseDiff(v) {
        var n = num(v);
        if (n == null) return emptyCell();
        var text = (n * 100).toFixed(1) + '%';
        var size = Math.abs(n);
        if (size < 0.10 - EPS) return plain(text, n);
        if (n < 0) return tinted(text, n, size >= 0.15 - EPS ? 2 : 1);
        return size >= 0.15 - EPS ? cell(text, c('WHITE'), c('PURPLE_4')) : tinted(text, n, 1);
    }

    /** 「5分钟」「1分钟」复合列的「涨」：文字一位小数（2026-11-16 用户：精简占地，着色不变）。 */
    function intervalPctChg(v) {
        var n = num(v);
        if (n == null) return emptyCell();
        var text = (n >= 0 ? '+' : '') + (n * 100).toFixed(1) + '%';
        var size = Math.abs(n);
        if (size < 0.025 - EPS) return plain(text, n);
        return tinted(text, n, size >= 0.10 - EPS ? 3 : size >= 0.05 - EPS ? 2 : 1);
    }

    var QUIET = {pct_open: pctOpen, pct_chg: pctChg, pct_open_close_diff: pctOpenCloseDiff, interval_pct_chg: intervalPctChg};

    function escAttr(text) {
        return String(text == null ? '' : text).replace(/[&<>"]/g, function (ch) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[ch];
        });
    }

    /**
     * 潜在补涨标记：这只股在 at.minute 之前（含）被判过补涨时，返回名字旁的「补」；两道门都过的实心，只过主线门的空心。
     * 昨日过线、带到今天看的（mark.prev，不带分钟，开盘前就有）是浅色虚线框；同一只股当天也判过时以当天的为准。
     * at = {tradeDate, minute}，minute 为空表示不截断（实时）。数据来自 timeline_catchup.js 已取到的那一天。
     * 鼠标停在「补」上弹出补涨卡片（timeline_catchup.js 的 Card）：标记上记着股票、交易日和截到的分钟，卡片按同一规则找回这条判定。
     */
    function bestMark(code, at) {
        var source = window.IntradayTimelineCatchUp;
        if (!source || !at || !at.tradeDate || !code) return null;
        var limit = at.minute ? String(at.minute).slice(0, 5) : '';
        var rank = function (mark) { return (mark.prev ? 0 : 1e6) + (mark.passed ? 1e3 : 0) + mark.score; };
        var best = null, count = 0;
        source.marksAt(at.tradeDate).forEach(function (mark) {
            if (mark.code !== code || (limit && mark.minute > limit)) return;
            if (!mark.prev) count += 1;
            if (!best || rank(mark) > rank(best)) best = mark;
        });
        // 卡片要写「今·实时」还是只写日期：看的是不是当前交易日
        return best && Object.assign({}, best, {judged_n: count, trade_date: at.tradeDate,
            live_day: !!(source.isLive && source.isLive(at.tradeDate))});
    }

    function catchUpMark(code, at) {
        var best = bestMark(code, at);
        if (!best) return '';
        var cls = best.prev ? ' is-prev' : best.passed ? ' is-pass' : '';
        return '<span class="itl-cu-mark' + cls + '" data-itl-cu-card="' + escAttr(code) + '" data-itl-cu-date="'
            + escAttr(at.tradeDate) + '" data-itl-cu-minute="' + escAttr(at.minute ? String(at.minute).slice(0, 5) : '')
            + '" aria-label="' + escAttr('潜在补涨：' + best.relation + ' ' + best.leader) + '">补</span>';
    }

    /**
     * 涨速榜列配置的一份副本：换表头（区间列）、本机排序存储名，四列走上面的着色；给了 at 时名字旁加潜在补涨标记。
     * 组件没加载好时返回 null。
     */
    /** 层级（题材库成分股表才有）与个股卡插在名字右边（10-16、11-06 用户定）；拉升概念插在昨概念右边。 */
    var DROP = ['mainline_role', 'theme_tier', 'unified_concept', 'pull_concept', 'ai_reason', 'concept_lib', 'strong_days',
                'pct_chg_1m', 'amount_1m', 'interval_share', 'share_1m'];
    // 区间组（涨 / 额 / 占流）与 5 分钟榜的 1 分钟组，紧跟在区间金额后面、异动原因前面（2026-11-10 加 1 分钟，11-12 拆成三个子列）
    var INTERVAL_GROUP = ['interval_pct_chg', 'interval_turnover', 'interval_share'];
    var ONE_MINUTE = ['pct_chg_1m', 'amount_1m', 'share_1m'];
    var AUCTION_GROUP = ['auction_pct_chg', 'auction_amount', 'auction_share'];   // 竞价最后一分钟（09:24～09:25）
    var AUCTION_TURNOVER = 'auction_turnover';   // 竞换手，紧挨在「9:24~9:25」左边
    var BEFORE_PRICE = ['prev_lb', 'today_lb', '股性'];
    var PULL_ORDER_TOP = 1e6;   // 拉升概念归组次序换成「家数」时的上限：次序 1 → 最大，降序时排最前

    /** 竞价最后一分钟：区间组与 1 分钟组换成「9:24~9:25」一组，放在原 1 分钟组的位置。 */
    function auctionColOrder(order) {
        var out = colOrder(order).filter(function (c) { return INTERVAL_GROUP.indexOf(c) < 0 && ONE_MINUTE.indexOf(c) < 0; });
        var at = out.indexOf('ai_reason');   // colOrder 把异动原因紧接在 1 分钟组后面
        out.splice.apply(out, [at < 0 ? out.length : at, 0].concat([AUCTION_TURNOVER], AUCTION_GROUP));
        return out;
    }

    function colOrder(order) {
        var out = (order || []).filter(function (c) { return DROP.indexOf(c) < 0; });
        var moved = BEFORE_PRICE.filter(function (c) { return out.indexOf(c) >= 0; });
        out = out.filter(function (c) { return moved.indexOf(c) < 0; });
        var p = out.indexOf('price');
        out.splice.apply(out, [p < 0 ? out.length : p, 0].concat(moved));
        var j = out.indexOf('interval_turnover');
        out.splice.apply(out, [j < 0 ? out.length : j + 1, 0].concat(['interval_share'], ONE_MINUTE, ['ai_reason']));
        var k = out.indexOf('recent_zt_reason_kpl_no_today');   // 拉升概念紧挨在昨概念右边（2026-11-06 用户定）
        out.splice(k < 0 ? Math.max(out.indexOf('name'), 0) : k + 1, 0, 'pull_concept');
        var i = out.indexOf('name');
        if (i < 0) out.unshift('mainline_role', 'sa_level', 'theme_tier');
        else out.splice(i + 1, 0, 'mainline_role', 'sa_level', 'theme_tier');   // 昨日角色（主线题材的核心股表才有）、个股卡档位紧挨名字（2026-11-06）
        return out;
    }

    /** 昨日角色（中栏「主线题材」点出的核心股表，2026-11-06）：服务端给的整份角色格（本行角色、他线、表内标签、前龙头、炸板，
     *  行上的 _mainline_cell）交给公共角色格组件画，和主线周期「当天个股」表一模一样（2026-11-22 用户：澳洋健康两边写法不一样）。 */
    function mainlineRoleCell(val, row) {
        var M = window.MainlineRoleTag;
        var html = row && row._mainline_cell && M ? M.cellHtml(row._mainline_cell, {zb: true}) : escAttr(String(val || ''));
        if (!html) return emptyCell();
        return {text: html, color: '', bg: '', bold: false, fontSize: 12, align: 'left'};
    }

    function tierCell(val) {
        return cell(val ? String(val) : '-', val === '核心' ? c('RED_WINE_DARK') : c('GREY_8'));
    }

    /**
     * 拉升 / 打压概念格（2026-11-06；下面 renderCell 里有同名局部变量 cell，所以单独成函数）：染色同昨概念——表格组件把它当
     * 次概念列（secondaryConceptField），按当前行序算同一个词的家数名次与相邻组交替带号，换进昨概念的槽位交给 QP_SU.prevConcept
     * 上色（第一紫、第二橙、第三蓝，只有 1 只灰底黑字，其余相邻组交替）；词和悬停说明来自 timeline_pull.js（行上的 _pull）。
     * 点格子切左栏成分股：涨速跌速榜画完后按 data-prev-concept 打标（同昨概念），由盯盘页处理点击。
     */
    function pullCell(row) {
        var P = window.IntradayTimelinePull;
        var label = row && row._pull;
        if (!P || !label) return emptyCell();
        var count = row._secondaryConceptCount;
        var su = window.QP_SU && window.QP_SU.prevConcept;
        var paint = su ? su(label.name, {_prevConceptRank: row._secondaryConceptRank, _prevConceptCount: count,
                                         _prevConceptShowRank: row._secondaryConceptShowRank}) : null;
        return {text: P.cellHtml(label, count, label.direction), color: paint ? paint.color : c('GREY_9'), bg: paint ? paint.bg : '',
                bold: false, fontSize: 12};
    }

    /**
     * 表头底色：今收、封单、价格等今天的盘口全站统一橙色（2026-11-07 用户定，原来这里是淡蓝），走公共配色不再单写；
     * 区间涨幅与区间金额（5m涨、5m额）统一一个橙色。其余列沿用涨速榜原表头底色。
     */
    var HEAD_BG = {};
    INTERVAL_GROUP.concat(ONE_MINUTE, AUCTION_GROUP, [AUCTION_TURNOVER]).forEach(function (col) { HEAD_BG[col] = 'ORANGE_NORMAL'; });

    /** 竞换手：文字与分位着色在 QP_SU.auctionTurnover（按这一行的自流值分档）。 */
    function auctionTurnoverCell(val, row) {
        var su = window.QP_SU && window.QP_SU.auctionTurnover;
        return su ? su(val, row) : emptyCell();
    }

    function amountCell(val, windowMinutes) {
        var su = window.QP_SU && window.QP_SU.turnoverAmount;
        return su ? su(val, windowMinutes) : emptyCell();
    }

    function ratioCell(val, windowMinutes) {
        var su = window.QP_SU && window.QP_SU.turnoverRatio;
        return su ? su(val, windowMinutes) : emptyCell();
    }

    /** 复合列的边线：左右各一条 2px 黑线（2026-11-12 用户选的方案 A；封流比、涨停时间两组由表格组件默认加，同一种线）。 */
    function groupEdge() {
        return '2px solid ' + c('BLACK');
    }

    /**
     * opts.windowMinutes：区间窗口（1 / 5），定额、占流的过线阈值和区间组的总表头（5分钟 / 1分钟），不给按 5 分钟。
     * opts.auctionMinute：竞价最后一分钟那张表，两组换成「9:24~9:25」一组（见文件头）。
     * headOverrides.interval_pct_chg 给「涨」或「跌」（跌速方向），两组的第一个子列都用它。
     */
    function build(headOverrides, storageKey, at, opts) {
        var base = window.FilterTableStyles && window.FilterTableStyles.intraday_speed_rank;
        if (!base) return null;
        var windowMinutes = (opts && opts.windowMinutes) || 5;
        var word = (headOverrides && headOverrides.interval_pct_chg) || '涨';
        var baseRender = base.renderCell;
        var baseHeaderBg = base.headerBg;
        // 封流比、涨停时间两组的粗竖线由表格组件默认加（全站个股表统一，11-12），这里只声明自己的两组
        var auction = !!(opts && opts.auctionMinute);
        var groups = (base.HEADER_GROUPS || []).concat(auction ? [
            {label: '9:24~9:25', columns: AUCTION_GROUP, bg: '', edge: groupEdge()},
        ] : [
            {label: windowMinutes + '分钟', columns: INTERVAL_GROUP, bg: '', edge: groupEdge()},
            {label: '1分钟', columns: ONE_MINUTE, bg: '', edge: groupEdge()},
        ]);
        return Object.assign({}, base, {
            HEADER_GROUPS: groups,
            // 竞换手表头带问号讲分位颜色（同换手）
            HEAD_HELP: auction && window.QP_SU && window.QP_SU.auctionTurnoverHeadHelp
                ? Object.assign({}, base.HEAD_HELP, {auction_turnover: window.QP_SU.auctionTurnoverHeadHelp()}) : base.HEAD_HELP,
            headerBg: function (field) {
                if (HEAD_BG[field]) return c(HEAD_BG[field]);
                return baseHeaderBg ? baseHeaderBg(field) : '';
            },
            COL_ORDER: auction ? auctionColOrder(base.COL_ORDER) : colOrder(base.COL_ORDER),
            HEAD_MAP: Object.assign({}, base.HEAD_MAP, {pull_concept: '拉升概念', theme_tier: '层级', ai_reason: '异动原因', sa_level: '个股卡',
                                                       mainline_role: '昨日角色', interval_pct_chg: word, interval_turnover: '额', interval_share: '占流',
                                                       pct_chg_1m: word, amount_1m: '额', share_1m: '占流',
                                                       auction_pct_chg: '涨', auction_amount: '额', auction_share: '占流',
                                                       auction_turnover: '竞换手'}, headOverrides || {}),
            SORTABLE: Object.assign({}, base.SORTABLE, {pull_concept: 'desc', theme_tier: 'asc', sa_level: 'desc', mainline_role: 'asc',
                                                       pct_chg_1m: 'desc', amount_1m: 'desc', interval_share: 'desc', share_1m: 'desc',
                                                       auction_pct_chg: 'desc', auction_amount: 'desc', auction_share: 'desc',
                                                       auction_turnover: 'desc'}),
            // 昨日角色按地位排（行上带的 _mainline_rank，越小越高）；拉升概念按归组次序（二级组挨着它的一级组，大的一族在前，
            // timeline_pull.js 的 _pullFamilyOrder）；其余列沿用涨速榜的取值
            sortValueExtractor: function (col, val, row) {
                if (col === 'mainline_role') return row ? row._mainline_rank : null;
                if (col === 'pull_concept') {
                    var order = row && row._pullFamilyOrder;
                    return val && order ? {name: val, stock_cnt: PULL_ORDER_TOP - order} : val;
                }
                return base.sortValueExtractor ? base.sortValueExtractor(col, val, row) : val;
            },
            secondaryConceptField: 'pull_concept',   // 拉升概念按昨概念的口径算家数名次与交替带（见 pullCell）
            storageKey: storageKey,
            renderCell: function (col, val, row) {
                if (col === 'pull_concept') return pullCell(row);
                if (col === 'theme_tier') return tierCell(val);
                if (col === 'mainline_role') return mainlineRoleCell(val, row);
                if (col === 'sa_level') return window.IntradayTimelineStockAlerts ? window.IntradayTimelineStockAlerts.levelCell(row) : emptyCell();
                if (col === 'ai_reason') return window.IntradayTimelineReasons ? window.IntradayTimelineReasons.cell(val, row) : emptyCell();
                if (col === 'pct_chg_1m' || col === 'auction_pct_chg') return intervalPctChg(val);
                if (col === 'auction_amount') return amountCell(val, 1);
                if (col === 'auction_share') return ratioCell(val, 1);
                if (col === AUCTION_TURNOVER) return auctionTurnoverCell(val, row);
                if (col === 'amount_1m') return amountCell(val, 1);
                if (col === 'share_1m') return ratioCell(val, 1);
                if (col === 'interval_share') return row && row.no_current_quote ? emptyCell() : ratioCell(val, windowMinutes);
                // 当日没有行情的行（停牌等）保持原样式的占位
                if (col === 'interval_turnover' && !(row && row.no_current_quote)) return amountCell(val, windowMinutes);
                if (QUIET[col] && !(row && row.no_current_quote)) return QUIET[col](val, row);
                var cell = baseRender(col, val, row);
                if (col === 'name' && at && cell && row) {
                    var mark = catchUpMark(row.code, at);
                    if (mark) cell = Object.assign({}, cell, {text: cell.text + mark});
                }
                // 个股卡最近 3 分钟出卡 / 升档 / 封板的股，股名格呼吸（10-23 用户定，见 timeline_stock_alerts.js）
                if (col === 'name' && cell && row && window.IntradayTimelineStockAlerts) {
                    cell = Object.assign({}, cell, {text: window.IntradayTimelineStockAlerts.nameHtml(row.code, cell.text)});
                }
                return cell;
            },
        });
    }

    return {build: build, cells: QUIET, catchUpMark: catchUpMark, bestMark: bestMark};
})();
