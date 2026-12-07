/**
 * 盘中时间轴 · 主图（tab_intraday_timeline.js 调用）：一张 ECharts 画布上下两块，共用同一条分钟时间轴。
 *   - 上：上证分时（相对昨收涨幅）。有事件的分钟打点；重要事件再挂一个小标签：大类启动红字（打压绿字）；题材爆发上涨两档加重
 *     （11-30）：当天再次「爆发」酒红实心白字（同泳道高潮色），当天首次「首爆」加深浅红底酒红字，跌方向绿字不变；
 *     苗头橙字虚线框，轮动靛蓝，北交所蓝。同一题材同一方向 20 分钟内只挂最强的一个（爆发 > 启动 > 苗头）。
 *     标签（2026-11-30 用户定）立在自己发生的那一分钟上（左边线对准那一分钟），一条垂直细线连到分时线上的点；文字是题材短名
 *     （timeline_concept_short.js），不写时间，鼠标停在标签上看那一分钟的提示，同时这个标签的框、引线加粗、分时线上那个点显出实心圆
 *     （timeline_labels.js hover，只改这一组图形元素、不重摆）。挑哪些、怎么摆在 timeline_labels.js：
 *     榜上 0 只的拉升卡不挂、同一方向 15 分钟只挂一个；贴着分时线往外摞（11-30 晚用户定为唯一摆法），摆不下时按「出卡那一分钟
 *     涨速榜前 50 里这个方向占几只」（整包 speed_seats）让位，挂不上的只留点。
 *     分时区纵向 = 上方留白 + 分时线区 + 下方留白，纵轴范围让分时线只落在分时线区。像素位置在画布尺寸变了时重算（placeLabels）。
 *   - 下：大类泳道。每条泳道是一个大类，上面的色带是"行情段"（见 timeline_feed.buildEpisodes）：上面每个启动、爆发、
 *     苗头标签，正下方同一时刻都有一条同名色带。红 = 拉升、绿 = 打压，只有苗头的段是浅橙（打压浅绿）并标「苗头」；
 *     减弱之后颜色变浅（拉升三档，11-30：酒红 = 泳道强度 15 分钟涨了 5000 以上，timeline_lane_peaks.js 画，口径在后端
 *     intraday_timeline_lane_peak.py；红 = 在走；浅红 = 减弱了没结束）；泳道左侧两列，外侧大类名、内侧这一行的题材名，一个题材的各段排在同一行（见 laneSlots），
 *     大类之间画分隔线。北交所事件在北交所那一行打菱形。
 *     小幅异动（只有四五只在动）是浅红橙色带（打压浅绿）并标「小幅」，介于苗头的橙和启动的红之间；分时图上只打小点、不挂标签。
 *     题材催化（10-16 用户定）：行首题材名、色带后面写出来的名字（合用行一组合写的名字算一处），对应的题材在游标那一刻还有
 *     有效的强催化时，后面画「催」（其中有上一个交易日收盘后发布的新催化时画紫底「新催」），移上去弹催化卡、点一下钉住
 *     （卡片与标记的图形元素见 timeline_catalysts.js；行首名字给它让位）。
 * 悬停弹出这一分钟的卡片（timeline_tip.js：总概括一句、题材区、个股区、量能一行，11-30 改版）；点任意位置选中这一分钟（onPick(分钟)），
 * 点标签或事件点同时把左侧事件流定位到那条事件（onPick(分钟, 事件key)）。
 * 色带上移动鼠标：靠近这段行情的某条事件（前后 BAND_SNAP_MINUTES 分钟内）就吸附到它，分时图上那个点放大；
 * 离事件远时分时线上画一个空心圈。点下去分别是 onPick(事件分钟, 事件key) 和 onPick(鼠标所在分钟, null, 这段行情)。
 * 泳道联动（10-16 用户定）：宿主给了 opts.onLane 时，点色带（同上吸附）或泳道里的空白处都交给 onLane({minute, key, ep, slot})——
 * 宿主选中这一分钟，并把右栏上方换成这一行的成分股；点泳道左侧的大类名、题材名交给 opts.onLaneHead({which: 'lane'|'theme', name, slot})，
 * 只换成分股、不换分钟。点中的名字由 setLaneHead 在文字底下垫浅底。题材名和它后面的「催」分开交互：名字点开成分股，
 * 「催」自己悬停弹卡、点击钉住。
 *   - 中（这一天有量能数据时）：量能带，夹在分时与泳道之间，配置与图形元素都由 timeline_volume.js 出，这里只并进同一张画布、
 *     把它的坐标区排在最后（下标 VOL_GRID / VOL_X / VOL_Y，不动分时和泳道原有的坐标轴下标），并处理点击与表头随悬停分钟更新。
 *     量能带下方先是分钟总概括（时刻、上证、模型的一句话，一行写不下就折行；10-21 用户定从主图下方挪上来），
 *     再是「全市场量能」（收起时一行、展开时一张图）：这里都只让出高度，总概括的内容由宿主写进 .itl-detail、
 *     全市场量能由 timeline_turnover.js 叠在让出的位置上。没有量能带时总概括紧贴分时图下方。
 * 涨停泳道（10-22 用户定，S2）：分时与量能带下面的泳道可以切成「涨停泳道」（setLaneMode('zt')，台账由宿主 setZt 交进来），
 *   行、图形、悬停文字和分时图上的「军工涨停N」标签都由 timeline_zt_lanes.js 出，这里只换掉泳道那一组系列、接点击：
 *   点图形或空白选中那一分钟；点大类名展开 / 收起一股一行（同时照旧把右栏换成它的成分股），点展开行里的股名打开个股详情。
 * 泳道右侧的 15 分钟强度急变（2026-11-04 用户定）：宿主 setMovers 交进全部一级概念里题材强度 15 分钟变化涨幅、跌幅各前三
 *   （和中栏「所有概念」同一份、同一刻），由 timeline_movers.js 对到泳道的行、画在右边距里（GRID_RIGHT 为此从 72 加宽到 120），
 *   涨第一、跌第一外圈闪烁；点标记交给 opts.onMover（宿主列它的成分股），悬停说明写在画布 title 上。涨停泳道不画。
 * 重点关注拉升个股（10-26 用户定）：宿主 setCover(true) 时，.itl-fc--cover（timeline_focus.js 的表）盖住分时区（画布顶到量能带上沿），
 *   量能带、分钟总概括、全市场量能与泳道照常显示和交互。
 * 左栏的前排龙种、今日涨停、昨日涨停（2026-11-04 用户定）：宿主 setCover('table') 时 .itl-lcover 同样盖住分时区，但表有多高分时区就撑多高（表高变了整张重画，
 *   量能带与泳道跟着下移），表比画布宽时经 onCoverWidth 通知宿主加宽左栏，都不出滚动条。
 * 尺寸：画布宽度变化（含本 Tab 从隐藏切回）由 ResizeObserver 触发整张重画，隐藏时渲染不会留下挤窄的图。
 * 依赖：echarts、QP.c、QP_SU.nameColor、IntradayTimelineFeed（同目录 timeline_feed.js 先加载）、IntradayTimelineLabels（标签挑选与摆法，
 *       timeline_labels.js 先加载）、IntradayTimelineConceptShort（题材短名，可缺省）、IntradayTimelineVolume（量能带，可缺省）、
 *       IntradayTimelineTurnover（全市场量能，可缺省）、IntradayTimelineZtLanes（涨停泳道，可缺省）、
 *       IntradayTimelineMovers（泳道右侧的强度急变标记，可缺省）、IntradayTimelineLanePeaks（色带高潮酒红块，可缺省）、
 *       IntradayTimelineTip（悬停卡片，timeline_tip.js 先加载）、TabChartRenderer（WiFi 调试图标）。
 */
window.IntradayTimelineChart = (function () {
    'use strict';

    var INDEX_TOP = 16;
    var COVER_MIN_H = 60;   // 左栏的表还在加载（只有一行字）时分时区的高度
    var INDEX_HEIGHT = 400;   // 分时区默认高度；页面上的「高度」按钮改的是这一块（泳道高度不变）
    var LANE_GAP = 40;
    var LANE_GAP_TIGHT = 12;   // 上面是分钟总概括或「全市场量能」一行时，泳道只留这么点（10-21 用户：收起时和泳道隔得太开）
    var READ_TOP = 6;          // 分钟总概括那一行上沿的留白
    var READ_MIN = 30;         // 分钟总概括那一行先按一行让出；折行后由 fitRead 量实际高度再重排
    var SLOT_HEIGHT = 22;   // 泳道一行的高度（10-12 用户：28 太高，二十来行把下面的分钟详情挤出一屏）
    var THEME_COL = 100;   // 泳道行首题材名那一列的宽度（10-16 加宽给「催」「新催」，四个字的题材名照样写得下）
    // 涨停泳道的内侧一列只写「触板/封着」（如 48/43），收窄成这么宽，让出来给外侧的大类名（10-26 用户：「地产基建」「消费电子」被截）
    var ZT_THEME_COL = 52;
    var GRID_LEFT = 172;   // 坐标区左边距 = 大类名一列（72）+ 题材名一列
    // 右边距：分时图的点位轴，和泳道右侧的强度急变标记（「机器人 +3944」，四个字的名字加数值要约 100 像素，
    // 外圈光圈再往外扩 8 像素；2026-11-04 由 72 加宽）
    var GRID_RIGHT = 120;
    var MOVER_GAP = 24;   // 强度急变标记的空行不够、排到泳道下方时，先让过横轴刻度这么高
    var LABEL_TYPES = ['大类启动', '题材爆发', '急拉聚集', '强势聚集', '大市值拉升', '启动跟进', '小题材共振', '暗线', '轮动', '普涨普跌', '苗头', '北交所异动', '北交封板', '北交前排'];   // 扩散、加强、减弱、结束只留点
    var BAND_SNAP_MINUTES = 2;   // 色带上鼠标离事件不超过这么多分钟就吸附到事件
    var REPEAT_MINUTES = 20;   // 同一个标签 20 分钟内不重复挂（扩散、加强常紧跟启动，只留点）
    /** 悬停竖线的线型（主图自己的悬停与顶部回看条带出的 guide 共用；CSS 的 .itl-chart-guide__seg 写同样的颜色与粗细）。 */
    function guideLine() { return {color: QP.c('BLUE_6'), width: 1.5, type: 'dashed'}; }
    var VOL_GRID = 2;   // 量能带的坐标区、横轴、纵轴在配置里的下标（排在分时和泳道之后）
    var VOL_X = 2;
    var VOL_Y = 4;

    var F = function () { return window.IntradayTimelineFeed; };
    var C = function () { return window.IntradayTimelineCatalysts; };
    var V = function () { return window.IntradayTimelineVolume; };
    var T = function () { return window.IntradayTimelineTurnover; };
    var Z = function () { return window.IntradayTimelineZtLanes; };
    var M = function () { return window.IntradayTimelineMovers; };
    var P = function () { return window.IntradayTimelineLanePeaks; };
    var L = function () { return window.IntradayTimelineLabels; };
    var S = function () { return window.IntradayTimelineConceptShort; };
    // 分时与泳道之间的一段：量能带、分钟总概括（ctx.readH）、全市场量能（ctx.turnoverH，收起时一行、展开时一张图）
    function volHeight(ctx) { return (ctx.vol ? V().SECTION_H : 0) + (ctx.readH || 0) + (ctx.turnoverH || 0); }
    function laneGap(ctx) { return ctx.readH || ctx.turnoverH ? LANE_GAP_TIGHT : LANE_GAP; }
    function volLayout(ctx, extra) {
        return Object.assign({top: INDEX_TOP + ctx.indexHeight, left: GRID_LEFT, right: GRID_RIGHT,
                              gridIndex: VOL_GRID, xAxisIndex: VOL_X, yAxisIndex: VOL_Y}, extra || {});
    }
    function hhmm(t) { return String(t || '').slice(0, 5); }
    /** 泳道一行的高度：涨停泳道行少，用它自己的行高（timeline_zt_lanes.js ROW_HEIGHT），异动泳道 SLOT_HEIGHT。 */
    function slotH(ctx) { return ctx && ctx.zt ? Z().ROW_HEIGHT : SLOT_HEIGHT; }
    /** 泳道行首内侧一列（题材名 / 涨停泳道的「触板/封着」）的宽度；外侧大类名一列是 GRID_LEFT 减去它。 */
    function themeCol(ctx) { return ctx && ctx.zt ? ZT_THEME_COL : THEME_COL; }
    function minuteNo(t) { var p = String(t).split(':'); return Number(p[0]) * 60 + Number(p[1]); }

    /** 标签文字估宽：中文按字号、其他按 0.58 倍字号，左右各留 6px。 */
    function textWidth(text, size) {
        var px = size || 13;
        var w = 0;
        String(text).split('').forEach(function (ch) { w += ch.charCodeAt(0) < 256 ? px * 0.58 : px; });
        return Math.ceil(w) + 12;
    }

    function labelOf(ev) {
        var type = ev.event_type;
        if (LABEL_TYPES.indexOf(type) < 0) return null;
        if (type === '轮动') {
            var to = ev.to_sector || '';
            var text = ev.kind === '砸X拉Y' && ev.from_sector ? ev.from_sector + '→' + to : '→' + to;
            return {text: text, color: QP.c('BLUE_PURPLE_DEFAULT'), border: QP.c('BLUE_PURPLE_DEFAULT'), side: -1};
        }
        if (type === '普涨普跌') {
            // 普涨普跌是全市场级信号：大一号字、实心底色，和题材标签区分开
            var down = ev.kind === '普跌';
            var fill = QP.c(down ? 'GREEN_HEAVY' : 'RED_HEAVY');
            return {text: ev.kind, color: '#fff', fill: fill, border: fill, size: 15, side: down ? 1 : -1};
        }
        if (type === '急拉聚集') {
            // 急拉聚集（10-16）：同一题材的核心股一分钟内一起急拉，红字红框、和强势聚集同一档
            var themeR = (ev.themes || [])[0] || '';
            return {text: themeR + '急拉', color: QP.c('RED_HEAVY'), border: QP.c('RED_7'), side: -1, theme: themeR, dir: 1, grade: 2};
        }
        if (type === '强势聚集') {
            // 强势聚集：涨速前排里同一主炒扎堆（常带高位股），红字红框，和大类启动同一档
            var themeC = (ev.themes || [])[0] || '';
            return {text: themeC + '异动', color: QP.c('RED_HEAVY'), border: QP.c('RED_7'), side: -1, theme: themeC, dir: 1, grade: 2};
        }
        if (type === '大市值拉升') {
            // 大市值拉升：同一板块的千亿股成批拉升（或当天下跌中的集体反弹），酒红字框，和强势聚集同一档
            var themeH = (ev.themes || [])[0] || '';
            var colorH = QP.c('RED_WINE_DARK');
            return {text: themeH + (ev.kind === '反弹' ? '权重反弹' : '权重'), color: colorH, border: colorH, side: -1, theme: themeH,
                    dir: 1, grade: 2};
        }
        if (type === '小题材共振') {
            // 小题材共振（自建题材库，10-15）：暗金字框，沉睡题材写「再起」；和强势聚集同一档。水下反弹灰框、低一档
            var themeL = (ev.themes || [])[0] || '';
            var under = (ev.extra || {}).shape === '水下';
            var colorL = QP.c(under ? 'GREY_6' : 'GOLD_DARK');
            return {text: themeL + (under ? '水下' : (ev.extra || {}).novelty === '沉睡' ? '再起' : '共振'), color: colorL, border: colorL,
                    side: -1, theme: themeL, dir: 1, grade: under ? 1 : 2};
        }
        if (type === '启动跟进') {
            // 启动跟进（S3）：暗金字框写「X第N板」；自建题材数的是核心池，写「X池第N板」（2026-11-25）
            var themeF = (ev.themes || [])[0] || '';
            var ranks = (ev.extra || {}).ranks || [];
            var poolF = (ev.extra || {}).pool === 'self' ? '池' : '';
            var colorF = QP.c('GOLD_DARK');
            return {text: themeF + (ranks.length ? poolF + '第' + ranks[0] + '板' : '触板'), color: colorF, border: colorF, side: -1,
                    theme: themeF, dir: 1, grade: 2};
        }
        if (type === '暗线') {
            // 暗线：青字虚线框；名字同音组写「X字辈」，省份、国资照原名
            var nameD = (ev.themes || [])[0] || '';
            var m = /^名字带「([^」/]+)/.exec(nameD);
            var colorD = QP.c('CYAN_HEAVY');
            return {text: m ? m[1] + '字辈' : nameD, color: colorD, border: colorD, dash: true, side: -1, theme: nameD, dir: 1, grade: 1};
        }
        if (type === '题材爆发') {
            // 题材爆发（上涨，2026-11-30 主人要求加重）：同一题材当天再次「爆发」最重——酒红实心底白字，和泳道色带「高潮」那一档
            // 同一个酒红；当天首次「首爆」红框、加深的浅红底（RED_0）配酒红字（红字在这个底上对比度不够）。依据：近 30 个交易日
            // 再次爆发每天约 3.5 张、事后 30 分钟超额新封 4.05，首次爆发每天约 10 张、1.22，大类启动 1.54。字号不加大（只有普涨普跌加大）。
            // 跌方向不动：绿字绿框、当天首次加浅绿底；按 L2 定稿的形态写（10-24）：杀跌「杀跌 / 首杀」、冲高回落、回调；没有形态的老卡写「下跌」
            var upB = ev.direction > 0;
            var themeB = (ev.themes || [])[0] || '';
            var first = ((ev.extra || {}).first_today || []).length > 0;
            var base = {side: upB ? -1 : 1, theme: themeB, dir: upB ? 1 : -1, grade: 3};
            if (upB) {
                var wine = QP.c('RED_WINE_DARK');
                return Object.assign(first
                    ? {text: themeB + '首爆', color: wine, border: QP.c('RED_HEAVY'), fill: QP.c('RED_0')}
                    : {text: themeB + '爆发', color: '#fff', border: wine, fill: wine}, base);
            }
            var downB = F().downWord(ev);
            var colorB = QP.c('GREEN_HEAVY');
            return Object.assign({text: themeB + (downB === '杀跌' && first ? '首杀' : downB), color: colorB, border: colorB,
                                  fill: first ? QP.c('GREEN_PALE') : null}, base);
        }
        if (type === '北交所异动') return {text: '北交所异动', color: QP.c('BLUE_HEAVY'), border: QP.c('BLUE_HEAVY'), side: -1};
        if (type === '北交前排' || type === '北交封板') {
            var s = (ev.stocks || [])[0];
            if (!s) return null;
            var nameColor = window.QP_SU && QP_SU.nameColor ? QP_SU.nameColor(s.code) : QP.c('BLUE_HEAVY');
            return {text: s.name, color: nameColor, border: QP.c('BLUE_HEAVY'), side: -1};
        }
        var theme = F().headThemes(ev)[0];
        if (!theme) return null;
        var up = ev.direction > 0;
        if (type === '苗头') {
            // 苗头：橙字 + 虚线框 + 「苗头」字样（打压方向浅绿），和确认后的大类启动、题材爆发区分开
            return {text: theme + '苗头', color: QP.c(up ? 'ORANGE_VERY_HEAVY' : 'GREEN_7'),
                    border: QP.c(up ? 'ORANGE_6' : 'GREEN_3'), dash: true, side: up ? -1 : 1,
                    theme: theme, dir: up ? 1 : -1, grade: 1};
        }
        return {text: theme, color: QP.c(up ? 'RED_HEAVY' : 'GREEN_HEAVY'), border: QP.c(up ? 'RED_7' : 'GREEN_7'),
                side: up ? -1 : 1, theme: theme, dir: up ? 1 : -1, grade: 2};
    }

    /** 标签上的题材名换成公共短名（「新型工业化首爆」→「新型工业首爆」），不机械截断；没有短名模块时照写。 */
    function shortText(label) {
        var theme = label.theme;
        if (!theme || !S() || label.text.indexOf(theme) < 0) return label.text;
        return label.text.replace(theme, S().short(theme));
    }

    /**
     * 候选标签（按时间先后）。同一文字 REPEAT_MINUTES 内只留第一个；题材类标签（爆发、启动、苗头）再按行情段去重：
     * 同一段行情（泳道上的同一条色带）里，20 分钟内已经挂过不比它弱的标签就不再挂（爆发 > 启动 > 苗头；同一分钟先挂强的）。
     * 10-10 用户：13:05 同时挂了「锂电池杀跌」和「锂电池」两个标签，说的是一回事。弱的先出现、强的后出现时两个都挂（苗头 → 启动是确认）；
     * 另开一段行情时照常挂，所以每条色带至少对得上一个标签。去重按原名（name），显示用短名（text）。
     * 之后再由 timeline_labels.js 的 pick 去掉榜上 0 只的、同一方向 15 分钟内重复的，并排大小。
     */
    function labelCandidates(ctx) {
        var list = [];
        (ctx.events || []).forEach(function (ev) {
            var p = ctx.indexAt[ev.minute_point];
            var label = p && ctx.pos[ev.minute_point] != null ? labelOf(ev) : null;
            if (!label) return;
            label.name = label.text;
            label.text = shortText(label);
            list.push(Object.assign({ev: ev, key: F().eventKey(ev), x: ctx.pos[ev.minute_point], y: p.pct * 100,
                                     t: minuteNo(ev.minute_point)}, label));
        });
        // 涨停泳道模式：一拨到第 3 只时在分时线那一分钟挂「军工涨停N」（紫色，大小按只数 N 和别的标签一起比，放不下就不挂）
        ((ctx.zt && ctx.zt.flags) || []).forEach(function (f) {
            var p = ctx.indexAt[f.t];
            if (!p || ctx.pos[f.t] == null) return;
            list.push({ev: {minute_point: f.t}, key: null, zt: true, n: f.n, x: ctx.pos[f.t], y: p.pct * 100, t: minuteNo(f.t),
                       name: f.text, text: f.text, color: QP.c('PURPLE_9'), border: QP.c('PURPLE_6'), side: -1});
        });
        list.sort(function (a, b) { return (a.t - b.t) || ((b.grade || 0) - (a.grade || 0)); });
        var lastAt = {};
        var kept = {};
        var episodeId = function (ev) {
            var ep = (ctx.episodes || []).filter(function (e) { return e.events.indexOf(ev) >= 0; })[0];
            return ep ? ep.id : null;
        };
        return list.filter(function (c) {
            var k = c.name + '|' + c.side;
            if (lastAt[k] != null && c.t - lastAt[k] < REPEAT_MINUTES) return false;
            if (c.grade) {
                var tk = episodeId(c.ev) || (c.theme + '|' + c.dir);
                if ((kept[tk] || []).some(function (p) { return c.t - p.t < REPEAT_MINUTES && p.grade >= c.grade; })) return false;
                (kept[tk] = kept[tk] || []).push({t: c.t, grade: c.grade});
            }
            lastAt[k] = c.t;
            return true;
        });
    }

    /**
     * 色带名字。pos 是分钟 → 轴上下标（午休在轴上是连着的，不能按钟点相减）。
     * 行情段多数只有几分钟，条太窄写不下名字，名字写在条右边；合用行排行时把名字占的宽度（按当前画布每格像素折成格数）也算上。
     */
    function bandLabel(ep) {
        if (ep.groupLabel) return ep.groupLabel;   // 合用行里挨着的几段合写一个名字（见 groupShared）
        // 收进"其他"泳道的零散小幅异动只写题材名：那条泳道里全是小幅异动，再带"（小幅）"只会多占一倍宽度、多排出几行
        if (ep.minor) return ep.loose ? ep.label : ep.label + '（小幅）';
        return ep.confirmed ? ep.label : ep.label + '（苗头）';
    }

    /*
     * 泳道怎么排（10-12 用户三轮意见合在一起：同一个题材尽量摆在一起；小泳道前面写上题材名、大类名更显眼，看得出归属；
     * 零散的小幅异动收进"其他"；其他里同一个题材也要在同一行，异动多的靠前）：
     *   - 一条泳道（ep.lane：主炒对应的开盘啦一级概念，10-16 用户定）是一组行，组里按题材分。"同一个题材"看段名的第一个题材
     *     （ep.short，"AI应用、通信"和"AI应用"算同一个）。
     *   - 泳道的先后（11-04 用户定）：当天色带总长（轴上格数，小幅异动的浅色带算一半）加两项活跃度加分，从大到小，见 laneScore：
     *     开盘时色带都短，强度和涨停能把活跃的方向提上来；盘中色带长了，主要还是看长度。一样大按 lanes（服务端给的兜底顺序）；
     *     「其他」「北交所」固定在最后。顺序只由排序节点决定（服务端 lane_heat.as_of，每 3 分钟一个），色带长度也量到那个节点，
     *     所以不会一分钟一换，拖进度条来回走同一分钟看到的一样。没有 lane_heat 时量到最新、只按长度排。
     *   - 专属行：当天出现两段以上的题材各占一行，行首（左侧第二列）写题材名，这一行的色带不再重复写名字——只有段名比题材名多
     *     （"AI应用、通信"）时才写。同一时刻有两段同题材的（一拉一压、或大事件和小幅异动叠在一起）才再开一行，紧挨着排、不重复写行首。
     *   - 合用行：只出现一段的题材，和"其他"泳道里零散的小幅异动，一条泳道里全放进**同一行**（10-16 用户：只蹦一下的小题材
     *     各占一行太分散、不聚焦）。挨得近、名字会压到后一段的几段合成一组，名字用顿号连起来写在这组最后一段的右边
     *     （"GEO、互联网营销、电商、影视、豆包Bot"——挨这么紧又同在一个大方向，多半是同一件事）。合用行里只有一个题材时行首写题材名。
     *   - 顺序：专属行在前、合用行在后；各自按大事件段数、总段数从多到少，再按出现先后。
     *   - 零散的小幅异动：某条泳道里的某个题材当天只有小幅异动（没有苗头、启动、爆发、强势聚集），而且不到 MINOR_OWN_MIN 段，
     *     就不在这条泳道里占行，画到"其他"泳道；段数够了、或当天出过大事件，就回到自己的泳道（盘中会随盘面挪过去，用户认可）。
     * 每行记 {lane, label: 泳道名（只在这组第一行）, first, theme: 行首题材名}；第一行画分隔线。
     */
    var OTHER_LANE = '其他';
    var BJ_LANE = '北交所';
    var MINOR_OWN_MIN = 3;
    var MINOR_LENGTH_WEIGHT = 0.5;   // 排泳道先后时小幅异动的浅色带按一半长度算

    /** 每段行情画在哪条大泳道、算不算零散：返回 {laneOf(ep), loose(ep)}。 */
    function laneRules(episodes) {
        var stat = {};
        var keyOf = function (ep) { return ep.lane + '|' + ep.short; };
        episodes.forEach(function (ep) {
            var one = stat[keyOf(ep)] = stat[keyOf(ep)] || {n: 0, big: false};
            one.n += 1;
            if (!ep.minor) one.big = true;
        });
        var loose = function (ep) { var one = stat[keyOf(ep)]; return !one.big && one.n < MINOR_OWN_MIN; };
        return {loose: loose, laneOf: function (ep) { return loose(ep) ? OTHER_LANE : ep.lane; }};
    }

    /**
     * 泳道的活跃度加分，单位和色带长度一样是格（11-04 用户定，回放 10-29～11-04 五天上午定的权重，试过的范围里这一带差别不大）：
     *   - 强度：lane_heat 的 s（这条泳道变动最突出的一级概念的「当前强度 + 15 分钟变化」）。往上每 200 加 1 格、最多 10 格；
     *     往下每 400 加 1 格、最多 8 格：大跌的方向也算活跃、也靠前，但同样力度排在往上的后面；
     *   - 涨停：到这一刻触过板的每只加 2 格，最多 20 格。
     */
    var HEAT_UP_PER = 200, HEAT_UP_CAP = 10, HEAT_DOWN_PER = 400, HEAT_DOWN_CAP = 8, HEAT_ZT_EACH = 2, HEAT_ZT_CAP = 20;

    function laneBonus(one) {
        if (!one) return 0;
        var s = one.s || 0;
        var strength = s > 0 ? Math.min(HEAT_UP_CAP, s / HEAT_UP_PER) : Math.min(HEAT_DOWN_CAP, -s / HEAT_DOWN_PER);
        return strength + Math.min(HEAT_ZT_CAP, (one.zt || 0) * HEAT_ZT_EACH);
    }

    /** 泳道先后：色带总长（量到排序节点）加活跃度加分从大到小，一样大按兜底顺序 order；其他、北交所固定在最后（北交所当天有事件才排）。 */
    function laneOrder(order, episodes, rules, hasBj, pos, heat) {
        var length = {};
        var score = {};
        var bar = heat && heat.as_of != null && pos[heat.as_of] != null ? pos[heat.as_of] : null;
        var bonus = (heat && heat.lanes) || {};
        episodes.forEach(function (ep) {
            var lane = rules.laneOf(ep);
            var end = pos[ep.end] != null ? pos[ep.end] : pos[ep.start];
            // 排序节点之后才开的段这一轮不算长度（泳道照样画，等下一个节点）
            var span = bar == null ? end - pos[ep.start] + 1 : Math.min(end, bar) - pos[ep.start] + 1;
            var cells = bar == null ? (span > 0 ? span : 1) : Math.max(span, 0);
            length[lane] = (length[lane] || 0) + cells * (ep.minor ? MINOR_LENGTH_WEIGHT : 1);
        });
        Object.keys(length).forEach(function (lane) { score[lane] = length[lane] + laneBonus(bonus[lane]); });
        var rank = function (lane) { var i = order.indexOf(lane); return i < 0 ? order.length : i; };
        var lanes = Object.keys(length).filter(function (lane) { return lane !== OTHER_LANE && lane !== BJ_LANE; })
            .sort(function (a, b) { return (score[b] - score[a]) || (rank(a) - rank(b)) || (a < b ? -1 : 1); });
        if (OTHER_LANE in length) lanes.push(OTHER_LANE);
        if (BJ_LANE in length || hasBj) lanes.push(BJ_LANE);
        return lanes;
    }

    var GROUP_MAX_SLOTS = 10;   // 合用行一组最多跨这么多分钟：其他泳道里零散的小幅异动隔几分钟一个，不限的话一上午串成一组

    /**
     * 合用行里挨着的几段合成一组：后一段的起点落在组里某一段自己的名字范围内（各段单独写名字会互相压住），且这组从头到它
     * 不超过 GROUP_MAX_SLOTS 分钟，就并进来——只按各段自己的名字算，不按越并越长的合写名字算，否则一路串下去。
     * 一组只在第一段记合写的名字（各段段名去重后用顿号连起来）和这组最晚的终点 groupEnd（名字画在那里的右边），其余几段不写。
     * 合写的名字放不到下一组的名字之前时，只写放得下的前几个再加「等N个」；一个都放不下、而下一组离这组开头不超过两倍
     * GROUP_MAX_SLOTS 分钟时把下一组也并进来（10-16 通信：PCB覆铜板、PCB 后面紧跟卫星导航，名字一个字都放不下），
     * 再放不下才不写。只有一段的组照旧。
     */
    function groupShared(list, pos, pxPerSlot) {
        var width = function (label) { return Math.ceil((textWidth(label) + 12) / pxPerSlot); };
        var endOf = function (ep) { return pos[ep.end] != null ? pos[ep.end] : pos[ep.start]; };
        var groups = [];
        list.forEach(function (ep) {
            var cur = groups[groups.length - 1];
            if (cur && pos[ep.start] <= cur.reach && pos[ep.start] - cur.start <= GROUP_MAX_SLOTS) cur.eps.push(ep);
            else groups.push(cur = {eps: [ep], start: pos[ep.start], reach: -1, end: -1});
            cur.end = Math.max(cur.end, endOf(ep));
            cur.reach = Math.max(cur.reach, endOf(ep) + width(bandLabel(ep)));
        });
        var labelOf = function (g, next) {
            var names = [];
            g.eps.forEach(function (e) {
                String(e.label || '').split('、').forEach(function (n) { if (n && names.indexOf(n) < 0) names.push(n); });
            });
            var room = next ? next.end - g.end : Infinity;   // 名字不能压到下一组画在它终点右边的名字
            return fitNames(names, function (text) { return width(text) < room; });
        };
        for (var k = 0; k < groups.length - 1; k++) {
            var g = groups[k], next = groups[k + 1];
            if (g.eps.length >= 2 && !labelOf(g, next) && next.start - g.start <= 2 * GROUP_MAX_SLOTS) {
                g.eps = g.eps.concat(next.eps);
                g.end = Math.max(g.end, next.end);
                groups.splice(k + 1, 1);
                k -= 1;   // 并进来以后再看一次放不放得下
            }
        }
        groups.forEach(function (g, k) {
            if (g.eps.length < 2) return;
            var label = labelOf(g, groups[k + 1]);
            g.eps.forEach(function (e, i) {
                e.hideLabel = false;
                e.noLabel = i > 0 || !label;
                if (i === 0) { e.groupLabel = label; e.groupEnd = g.end; e.groupLabels = g.eps.map(function (x) { return x.label; }); }
            });
        });
    }

    /** 顿号连起来的名字放得下就全写，放不下写前几个加「等N个」，一个都放不下返回空串。 */
    function fitNames(names, fits) {
        var full = names.join('、');
        if (fits(full)) return full;
        for (var k = names.length - 1; k >= 1; k--) {
            var text = names.slice(0, k).join('、') + '等' + names.length + '个';
            if (fits(text)) return text;
        }
        return '';
    }

    function laneSlots(order, episodes, hasBj, pos, pxPerSlot, heat) {
        var slots = [];
        var slotOf = {};
        var rules = laneRules(episodes);
        var lanes = laneOrder(order || [], episodes, rules, hasBj, pos, heat);
        var byStart = function (a, b) { return a.start < b.start ? -1 : (a.start > b.start ? 1 : 0); };
        var textEnd = function (ep) { return pos[ep.end] + Math.ceil((textWidth(bandLabel(ep)) + 12) / pxPerSlot); };
        /** 一个题材的各段按先后分层：一层里色带互不重叠；同一时刻有两段时才有第二层。 */
        var layersOf = function (eps) {
            var layers = [];
            eps.forEach(function (ep) {
                var k = 0;
                while (layers[k] && pos[layers[k][layers[k].length - 1].end] >= pos[ep.start]) k += 1;
                (layers[k] = layers[k] || []).push(ep);
            });
            return layers;
        };
        lanes.forEach(function (sector) {
            var eps = episodes.filter(function (ep) { return rules.laneOf(ep) === sector; }).sort(byStart);
            if (!eps.length && !(sector === BJ_LANE && hasBj)) return;
            var byName = {};
            var names = [];
            eps.forEach(function (ep) {
                ep.hideLabel = ep.noLabel = false;
                ep.loose = rules.loose(ep);
                if (!byName[ep.short]) { byName[ep.short] = []; names.push(ep.short); }
                byName[ep.short].push(ep);
            });
            var themes = names.map(function (name) {
                var list = byName[name];
                return {name: name, eps: list, big: list.filter(function (e) { return !e.minor; }).length,
                        own: list.length >= 2 && !list.every(rules.loose)};
            }).sort(function (a, b) { return (b.big - a.big) || (b.eps.length - a.eps.length) || byStart(a.eps[0], b.eps[0]); });
            var rows = [];   // 每行：{theme: 专属题材名（合用行为 null）, eps, names: 合用行里的题材}
            themes.filter(function (t) { return t.own; }).forEach(function (t) {
                layersOf(t.eps).forEach(function (layer) { rows.push({theme: t.name, eps: layer}); });
            });
            var shared = {theme: null, eps: [], names: {}};
            themes.filter(function (t) { return !t.own; }).forEach(function (t) {
                shared.eps = shared.eps.concat(t.eps);
                shared.names[t.name] = true;
            });
            if (shared.eps.length) rows.push(shared);
            var base = slots.length;
            rows.forEach(function (row, r) {
                var only = row.theme || (Object.keys(row.names).length === 1 ? Object.keys(row.names)[0] : null);
                var list = row.eps.slice().sort(byStart);
                list.forEach(function (ep, i) {
                    var next = list[i + 1];
                    slotOf[ep.id] = base + r;
                    ep.groupLabel = ep.groupEnd = ep.groupLabels = null;
                    ep.noLabel = !!only && ep.label === only;                       // 行首已经写了题材名
                    ep.hideLabel = !!next && pos[next.start] <= textEnd(ep);        // 名字会压到后一段：不写
                });
                if (!row.theme && !only) groupShared(list, pos, pxPerSlot);
                var above = rows[r - 1];
                slots.push({lane: sector, label: r === 0 ? sector : '', first: r === 0,
                            theme: only && !(row.theme && above && above.theme === row.theme) ? only : ''});
            });
            if (!rows.length) slots.push({lane: sector, label: sector, first: true, theme: ''});
            slotOf[sector] = base;
        });
        return {slots: slots, slotOf: slotOf};
    }

    /** 把接口数据整理成画图要用的索引；plotWidth 是画布里坐标区的像素宽（排泳道时估算名字占几格），
     *  indexHeight 是分时区高度（不传用默认值）。 */
    function prepare(data, plotWidth, indexHeight) {
        var axis = data.axis || [];
        var pos = {};
        axis.forEach(function (t, i) { pos[t] = i; });
        var indexAt = {};
        (data.index || []).forEach(function (p) { indexAt[p.t] = p; });
        var minuteAt = {};
        (data.minutes || []).forEach(function (m) { minuteAt[m.minute_point] = m; });
        var eventsAt = {};
        // 突发新题材两种卡与启动观察只出现在事件流里，分时图的事件点、标签不算它们（2026-12-01，timeline_launch.js）
        var L = window.IntradayTimelineLaunch;
        var chartEvents = (data.events || []).filter(function (ev) { return !(L && L.owns(ev)); });
        chartEvents.forEach(function (ev) { (eventsAt[ev.minute_point] = eventsAt[ev.minute_point] || []).push(ev); });
        var episodes = data._episodes || F().buildEpisodes(data);
        var hasBj = (data.events || []).some(function (ev) { return ev.level === 'board'; });
        var pxPerSlot = Math.max((plotWidth || 1000) / Math.max(axis.length, 1), 1);
        var lanes = laneSlots(data.lanes || [], episodes, hasBj, pos, pxPerSlot, data.lane_heat);
        var first = (data.index || []).filter(function (p) { return p.pct > -1; })[0];
        var base = first ? first.level / (1 + first.pct) : null;   // 昨收点位，右侧点位轴用
        var ctx = {axis: axis, pos: pos, indexAt: indexAt, minuteAt: minuteAt, eventsAt: eventsAt, events: chartEvents, base: base,
                   episodes: episodes, slots: lanes.slots, slotOf: lanes.slotOf, indexHeight: indexHeight || INDEX_HEIGHT,
                   vol: V() ? V().prepare(data) : null, peaks: P() ? P().cells(data.lane_peaks, pos) : {},
                   // 拉升卡出卡那一分钟涨速榜前 50 里它的大类占几只（键 = 事件键）；整包没有这个字段时为 null，标签按「不知道」处理
                   seats: data.speed_seats || null,
                   data: data};   // 悬停卡片现读龙头快卡与个股卡（个股卡会被增量补丁换掉，见 setStockAlerts）
        ctx.catSig = catalystMarks(ctx, data);
        ctx.lastPos = lastDataPos(ctx);
        return ctx;
    }

    /**
     * 轴上最后一个有数据的格（分时、分钟解析或事件任一有数据）。实时看盘时横轴画到 15:00，点到还没走到的分钟就托底到这一格，
     * 选中线停在最新一分钟（10-22 用户定）；一格数据都没有返回 null，不托底。
     */
    function lastDataPos(ctx) {
        var last = -1;
        [ctx.indexAt, ctx.minuteAt, ctx.eventsAt].forEach(function (m) {
            Object.keys(m).forEach(function (t) { if (ctx.pos[t] > last) last = ctx.pos[t]; });
        });
        return last >= 0 ? last : null;
    }

    /**
     * 泳道上哪些名字后面画「催」/「新催」：行首题材名（ctx.catSlots[行号] 是档位 'new' / 'old' / ''），和色带后面写出来的名字
     * （ep.catNames：这段、或它合写的一组里各段的段名，去掉行首已经写了的题材；ep.catState 是这几个名字里最高的档位）。
     * 时点是这张图的游标：演练截到的分钟，否则最后一分钟。返回有催化的名字及档位的签名，催化数据变了据此判断要不要重画。
     */
    function catalystMarks(ctx, data) {
        var cat = C();
        var minutes = data.minutes || [];
        var minute = data.drill && data.drill.as_of ? data.drill.as_of : (minutes.length ? minutes[minutes.length - 1].minute_point : '');
        ctx.catAt = cat && data.trade_date ? {tradeDate: data.trade_date, minute: minute} : null;
        var has = {};
        var check = function (name) {
            if (!(name in has)) has[name] = ctx.catAt && name ? cat.stateOf({names: [name]}, ctx.catAt) : '';
            return has[name];
        };
        ctx.catSlots = ctx.slots.map(function (slot) { return slot.theme ? check(slot.theme) : ''; });
        ctx.episodes.forEach(function (ep) {
            var slot = ctx.slots[ctx.slotOf[ep.id]] || {};
            var names = [];
            (ep.groupLabels || [ep.label]).forEach(function (label) {
                String(label || '').split('、').forEach(function (n) { if (n && n !== slot.theme && names.indexOf(n) < 0) names.push(n); });
            });
            var states = names.map(check);
            ep.catState = states.indexOf('new') >= 0 ? 'new' : states.indexOf('old') >= 0 ? 'old' : '';
            ep.catNames = ep.catState ? names : null;
        });
        return Object.keys(has).filter(function (name) { return has[name]; }).sort().map(function (name) { return name + has[name]; }).join('|');
    }

    /** 名字截到 width 像素以内（行首给「催」让位时用，估宽同 textWidth）。 */
    function clipText(text, width, size) {
        var full = String(text || '');
        var s = full;
        while (s.length > 1 && textWidth(s === full ? s : s + '…', size) - 12 > width) s = s.slice(0, -1);
        return s === full ? s : s + '…';
    }

    /** 泳道左侧这个名字是不是点中的那一个（ctx.laneHead = {which: 'lane'|'theme', name}）。 */
    function headOn(ctx, which, value) {
        return !!(ctx.laneHead && value && ctx.laneHead.which === which && ctx.laneHead.name === value);
    }

    /** 点中的泳道名字的 rich 样式：文字照常，底下垫浅橙底、细描边。 */
    function headRich(size, weight, color) {
        return {fontSize: size, fontWeight: weight, color: color, backgroundColor: QP.c('ORANGE_0'), borderColor: QP.c('ORANGE_HEAVY'),
                borderWidth: 1, borderRadius: 3, padding: [2, 4]};
    }

    function eventMarkers(ctx) {
        var top = [];
        var lane = [];
        Object.keys(ctx.eventsAt).forEach(function (t) {
            var x = ctx.pos[t];
            if (x == null) return;
            var list = ctx.eventsAt[t].slice().sort(function (a, b) { return F().rank(a) - F().rank(b); });
            var p = ctx.indexAt[t];
            if (p) {
                // 选中事件所在行情段的事件点放大、描深边，和下面泳道的色条对上。
                // 平时的点刻意做小（事件几乎每分钟都有，点大了会把分时线盖住），鼠标移上去由系列的 emphasis 放大到原先的尺寸
                var inFocus = ctx.focusEp && list.some(function (ev) { return ctx.focusEp.events.indexOf(ev) >= 0; });
                var minorOnly = list[0].event_type === '小幅异动';   // 排序后第一条还是小幅异动 = 这一分钟只有小事件
                top.push({value: [x, p.pct * 100], minute: t, key: F().eventKey(list[0]),
                          symbolSize: inFocus ? 11 : (minorOnly ? 5 : 7 + Math.min(list.length - 1, 2)),
                          itemStyle: inFocus ? {color: F().color(list[0]), borderColor: QP.c('GREY_9'), borderWidth: 2}
                                             : {color: F().color(list[0])}});
            }
            list.forEach(function (ev) {
                // 泳道上只给北交所事件打点（北交所那一行没有行情条）；大类事件已经体现在色条和分时标签上
                if (ev.level !== 'board') return;
                var sector = F().laneOf(ev);
                if (sector == null) return;
                var ep = ctx.episodes.filter(function (e) { return e.events.indexOf(ev) >= 0; })[0];
                var slot = ep ? ctx.slotOf[ep.id] : ctx.slotOf[sector];
                if (slot == null) return;
                lane.push({value: [x, slot], minute: t, key: F().eventKey(ev), itemStyle: {color: F().color(ev)}});
            });
        });
        return {top: top, lane: lane};
    }

    /** 鼠标停在某一分钟弹出的卡片：内容与版式都在 timeline_tip.js（11-30），这里只把画标签的 labelOf 交过去，类型小标和标签同字同色。 */
    function tooltipHtml(ctx, t) {
        return window.IntradayTimelineTip.html(ctx, t, {labelOf: labelOf});
    }

    /**
     * 鼠标在泳道色带上的落点：离这段行情的某条事件不超过 BAND_SNAP_MINUTES 分钟（按轴上的格数，午休不算）就吸附到最近的那条，
     * 返回 {ev, minute}；否则返回 {ev: null, minute}，minute 是鼠标所在分钟（夹在这段行情的起止之间）。
     * 同样近时取更重要的事件（大类启动 > 题材爆发 > …）。
     */
    function bandTarget(ctx, ep, t) {
        var x = ctx.pos[t];
        var best = null;
        ((ep && ep.events) || []).forEach(function (ev) {
            var d = Math.abs(ctx.pos[ev.minute_point] - x);
            if (isNaN(d) || d > BAND_SNAP_MINUTES) return;
            if (!best || d < best.d || (d === best.d && F().rank(ev) < F().rank(best.ev))) best = {ev: ev, d: d};
        });
        if (best) return {ev: best.ev, minute: best.ev.minute_point};
        var lo = ctx.pos[ep.start];
        var hi = ctx.pos[ep.end] != null ? ctx.pos[ep.end] : lo;
        return {ev: null, minute: ctx.axis[Math.max(lo, Math.min(hi, x))]};
    }

    /** 选中事件所在的大类行情段（没有返回 null）。 */
    function episodeOfKey(ctx, key, bandId) {
        if (!key) return bandId ? ctx.episodes.filter(function (ep) { return ep.id === bandId; })[0] || null : null;
        return ctx.episodes.filter(function (ep) {
            return ep.events.some(function (ev) { return F().eventKey(ev) === key; });
        })[0] || null;
    }

    function episodeItem(ctx, params, api) {
        var ep = ctx.episodes[api.value(3)];
        var a = api.coord([api.value(0), api.value(2)]);
        var b = api.coord([api.value(1), api.value(2)]);
        var band = api.size([1, 1]);
        var h = Math.max(band[1] * 0.74, 8);
        var x0 = a[0] - band[0] / 2;
        var x1 = b[0] + band[0] / 2;
        var y = a[1] - h / 2;
        var up = ep.direction > 0;
        // 只有苗头的段：浅橙（打压浅绿），和分时图上的苗头标签同色；启动或爆发过的段用深色；小幅异动浅红橙
        var strong = QP.c(ep.minor ? (up ? 'HEAT_UP_2' : 'HEAT_DN_2') : ep.confirmed ? (up ? 'RED_7' : 'GREEN_7') : (up ? 'ORANGE_4' : 'GREEN_3'));
        var ink = QP.c(ep.minor ? (up ? 'HEAT_UP_3' : 'HEAT_DN_3') : ep.confirmed ? (up ? 'RED_HEAVY' : 'GREEN_HEAVY') : (up ? 'ORANGE_VERY_HEAVY' : 'GREEN_HEAVY'));
        var weakX = ep.weakAt && ctx.pos[ep.weakAt] != null ? api.coord([ctx.pos[ep.weakAt], api.value(2)])[0] - band[0] / 2 : x1;
        weakX = Math.max(x0, Math.min(x1, weakX));
        var peakBand = {start: api.value(0), end: api.value(1), weak: ep.weakAt && ctx.pos[ep.weakAt] != null ? ctx.pos[ep.weakAt] : null,
                        x: function (i) { return api.coord([i, api.value(2)])[0]; }, half: band[0] / 2, y: y, h: h};
        var children = [
            {type: 'rect', shape: {x: x0, y: y, width: Math.max(weakX - x0, 0), height: h, r: [3, 0, 0, 3]},
             style: {fill: strong}},
            {type: 'rect', shape: {x: weakX, y: y, width: Math.max(x1 - weakX, 0), height: h, r: [0, 3, 3, 0]},
             style: {fill: ep.confirmed ? QP.c(up ? 'RED_3' : 'GREEN_3') : strong}},
        ].concat(P() ? P().rects((ctx.peaks || {})[ep.lane], ep, peakBand, QP.c('RED_WINE_DARK')) : []);   // 高潮酒红块：底色之上、描边之下
        if (ctx.focusEp === ep) {
            children.push({type: 'rect', shape: {x: x0 - 1, y: y - 1, width: x1 - x0 + 2, height: h + 2, r: 3},
                           style: {fill: 'none', stroke: ink, lineWidth: 2}});
        }
        var label = bandLabel(ep);
        ep.labelBox = null;
        var grouped = ep.groupEnd != null;   // 合写名字的一组：名字画在这组最后一段的右边
        var inside = !grouped && ep.confirmed && x1 - x0 >= textWidth(label) && weakX - x0 >= textWidth(label) * 0.6;
        var textX = grouped ? api.coord([ep.groupEnd, api.value(2)])[0] + band[0] / 2 + 5 : x1 + 5;
        // 行首已经写了题材名的不再写；名字会压到同一行后一段的，只在色带里写得下时写
        if (ep.noLabel || (ep.hideLabel && !inside)) return {type: 'group', children: children};
        // 名字的 z2 调高：写在色带右边的名字不能被同一行后面的色带盖住（10-10 用户：「芯片（苗头）」的字被后面的色带挡住）
        children.push({type: 'text', z2: 10, style: {text: label, x: inside ? x0 + 6 : textX, y: y + h / 2,
                                                     fill: inside ? '#fff' : ink,
                                                     font: 'bold 13px sans-serif', verticalAlign: 'middle', align: 'left'}});
        // 名字画在哪：对应的题材有催化时在名字后面画「催」（_catalystBadges）。宽度按 ECharts 实量，估宽对英文字母偏小会压字
        var measured = window.echarts && echarts.format && echarts.format.getTextRect
            ? echarts.format.getTextRect(label, 'bold 13px sans-serif').width : textWidth(label) - 12;
        ep.labelBox = {x: inside ? x0 + 6 : textX, y: y + h / 2, w: measured};
        return {type: 'group', children: children};
    }

    function buildOption(ctx, selected, focusKey, focusBand) {
        ctx.focusEp = episodeOfKey(ctx, focusKey, focusBand);
        var markers = eventMarkers(ctx);
        var fe = ctx.focusEp;
        // 选中事件所在行情段：分时图上浅色底标出起止时间
        var focusArea = fe && ctx.pos[fe.start] != null ? [[
            {xAxis: ctx.pos[fe.start], itemStyle: {color: fe.direction > 0 ? 'rgba(212,56,13,.08)' : 'rgba(35,122,54,.08)'}},
            {xAxis: ctx.pos[fe.end] != null ? ctx.pos[fe.end] : ctx.pos[fe.start]},
        ]] : [];
        var vals = ctx.axis.map(function (t) { var p = ctx.indexAt[t]; return p ? p.pct * 100 : null; });
        var nums = vals.filter(function (v) { return v != null; });
        var tail = tailPoint(ctx);
        var lo = nums.length ? Math.min.apply(null, nums) : -1;
        var hi = nums.length ? Math.max.apply(null, nums) : 1;
        // 分时区上下各留几行给标签（timeline_labels.js frame），分时线只落在中间的分时线区；左右两根纵轴同一范围
        ctx.labelFrame = L().frame(INDEX_TOP, ctx.indexHeight);
        var range = L().axisRange(lo, hi, ctx.labelFrame);
        var laneTop = INDEX_TOP + ctx.indexHeight + volHeight(ctx) + laneGap(ctx);
        var selX = selected != null && ctx.pos[selected] != null ? ctx.pos[selected] : null;
        var selLine = selX == null ? [] : [{xAxis: selX, lineStyle: {color: QP.c('ORANGE_HEAVY'), width: 1.5, type: 'solid'},
                                            label: {show: false}}];
        var epData = ctx.episodes.map(function (ep, i) {
            return [ctx.pos[ep.start], ctx.pos[ep.end] != null ? ctx.pos[ep.end] : ctx.pos[ep.start], ctx.slotOf[ep.id], i];
        }).filter(function (v) { return v[0] != null && v[2] != null; });
        var xAxisBase = {
            type: 'category', data: ctx.axis.map(hhmm), boundaryGap: true,
            axisTick: {show: false}, axisLine: {lineStyle: {color: QP.c('GREY_3')}},
            axisLabel: {fontSize: 13, color: QP.c('GREY_7'), interval: function (i, v) {
                return /^(09:30|10:00|10:30|11:30|14:00|14:30|15:00)$/.test(v) || v === '13:30'; },
                formatter: function (v) { return v === '11:30' ? '11:30/13:00' : v; }},
        };
        ctx.xAxisBase = xAxisBase;   // 量能对比图展开时沿用同样的刻度
        var option = {
            animation: false,
            // 左边留两列：大类名、题材名（泳道行首）；上面的分时图用同一个左边距，两块共用一条时间轴
            grid: [
                {left: GRID_LEFT, right: GRID_RIGHT, top: INDEX_TOP, height: ctx.indexHeight},
                {left: GRID_LEFT, right: GRID_RIGHT, top: laneTop, height: slotH(ctx) * Math.max(ctx.slots.length, 1)},
            ],
            // 悬停竖线（2026-11-30 用户定：原来的浅灰细虚线太弱，改成 1.5px 蓝色虚线；顶部回看条悬停时画的 guide 同一样式）。
            // 由提示浮层带出的竖线取的是 tooltip.axisPointer 的线型，所以两处都写
            axisPointer: {link: [{xAxisIndex: 'all'}], lineStyle: guideLine()},
            tooltip: {
                trigger: 'axis', confine: true, transitionDuration: 0, axisPointer: {type: 'line', lineStyle: guideLine()},
                backgroundColor: 'rgba(255,255,255,.97)', borderColor: QP.c('GREY_3'),
                textStyle: {fontSize: 14, color: QP.c('HEAT_INK')},   // 正文近黑（11-30 用户：原来的中灰看不清）
                extraCssText: 'max-width:' + (ctx.zt ? 620 : 460) + 'px;white-space:normal;',
                formatter: function (items) {
                    // 只能按分时线（或泳道轴值）取分钟：事件点、行情条系列的 dataIndex 是它们自己数组里的序号，不是分钟
                    var list = items || [];
                    var line = list.filter(function (i) { return i.seriesName === '上证'; })[0];
                    var t = line ? ctx.axis[line.dataIndex] : null;
                    // 涨停泳道里鼠标停在某只股的点上：按这只股真实的那一分钟出（扎堆时点会往右挪开，见 timeline_zt_lanes packRow）
                    if (ctx.zt && ctx.ztDot) t = ctx.ztDot.minute;
                    // 鼠标停在分时图的标签上：按这个标签发生的那一分钟出（标签有二十来分钟宽，鼠标所在分钟对不上它）
                    if (ctx.labelTip) t = ctx.labelTip;
                    if (!t && list[0]) {
                        var label = String(list[0].axisValue || '');
                        t = ctx.axis.filter(function (x) { return hhmm(x) === label; })[0];
                    }
                    return t ? tooltipHtml(ctx, t) : '';
                },
            },
            xAxis: [
                Object.assign({}, xAxisBase, {gridIndex: 0, axisLabel: Object.assign({}, xAxisBase.axisLabel, {show: false})}),
                Object.assign({}, xAxisBase, {gridIndex: 1}),
            ],
            yAxis: [
                // 指数分时日内振幅常在 ±1% 以内，0 位小数看不出起伏，这里保留 2 位（UI-CHART-001 百分比轴默认 0 位的例外）
                {type: 'value', gridIndex: 0, min: range.min, max: range.max, splitNumber: 4,
                 axisLabel: {fontSize: 13, color: QP.c('GREY_7'), formatter: function (v) { return v.toFixed(2) + '%'; }},
                 splitLine: {lineStyle: {color: QP.c('GREY_1')}}},
                // 右侧点位轴：与左侧涨幅轴同一刻度（点位 = 昨收 ×（1 + 涨幅））
                {type: 'value', gridIndex: 0, position: 'right', min: range.min, max: range.max, splitNumber: 4,
                 axisLabel: {fontSize: 13, color: QP.c('GREY_7'), formatter: function (v) {
                     return ctx.base ? (ctx.base * (1 + v / 100)).toFixed(0) : ''; }},
                 splitLine: {show: false}},
                // 泳道左侧两列：外侧是大类名（大一号、加粗，只写在这组第一行），内侧是这一行的题材名（见 laneSlots）
                {type: 'category', gridIndex: 1, data: ctx.slots.map(function (s) { return s.label; }), inverse: true,
                 position: 'left', offset: themeCol(ctx), axisTick: {show: false}, axisLine: {show: false},
                 // 点中的大类名在文字底下垫浅橙底（rich 背景，不盖字；10-17 用户：图形元素画的框把名字盖住了）
                 axisLabel: {fontSize: 16, fontWeight: 'bold', color: QP.c('BLACK'), interval: 0,
                             // 涨停泳道里写不下的长大类名（开盘啦新涨停原因自成一行时会有）换小一号字，不截断
                             formatter: function (value) {
                                 var small = ctx.zt && textWidth(value, 16) - 4 > GRID_LEFT - themeCol(ctx) - 8;
                                 return headOn(ctx, 'lane', value) ? '{' + (small ? 'onSm' : 'on') + '|' + value + '}'
                                     : small ? '{sm|' + value + '}' : value;
                             },
                             rich: {on: headRich(16, 'bold', QP.c('BLACK')), onSm: headRich(12, 'bold', QP.c('BLACK')),
                                    sm: {fontSize: 12, fontWeight: 'bold', color: QP.c('BLACK')}}},
                 // 只在大类之间画分隔线（10-12 用户：大泳道要分开，同一大类里错开的几行不画线，免得看着像几个大类）
                 splitLine: {show: true, interval: function (i) { return !!(ctx.slots[i] && ctx.slots[i].first) && i > 0; },
                             lineStyle: {color: QP.c('GREY_3')}}},
                // 不写 position 的话 ECharts 会把同一网格的第二条 y 轴放到右边
                {type: 'category', gridIndex: 1, data: ctx.slots.map(function (s) { return s.theme || ''; }), inverse: true,
                 position: 'left', axisTick: {show: false}, axisLine: {show: false}, splitLine: {show: false},
                 axisLabel: {fontSize: 13, color: QP.c('GREY_9'), interval: 0, width: themeCol(ctx) - 12, overflow: 'truncate',
                             // 有催化的行首名字截短，右边空出「催」/「新催」的位置（标记由 _catalystBadges 画）
                             // 点中的题材名同样垫浅橙底（名字截短给底色的内边距让位）
                             formatter: function (value, i) {
                                 var state = ctx.catSlots && ctx.catSlots[i];
                                 var on = headOn(ctx, 'theme', value);
                                 if (!state && !on) return value;
                                 var w = state ? C().badgeWidth(state) + 2 : 0;
                                 var text = clipText(value, themeCol(ctx) - 14 - w - (on ? 8 : 0), 13);
                                 return (on ? '{on|' + text + '}' : text) + (state ? '{' + (state === 'new' ? 'gapNew' : 'gap') + '|}' : '');
                             },
                             rich: {gap: {width: (C() ? C().badgeWidth('old') : 16) + 2},
                                    gapNew: {width: (C() ? C().badgeWidth('new') : 28) + 2},
                                    on: headRich(13, 'normal', QP.c('GREY_9'))}}},
            ],
            series: [
                // 分时线带到零轴的浅填充，事件点再密也能看出走势轮廓；它在事件点下面，点击、悬停照常落到事件点上。
                // 线和填充是会接鼠标的图形，点在上面时画布级的「点空白选分钟」会跳过；默认它们又不发系列点击，
                // 所以打开 triggerLineEvent，让点击走下面 '上证' 那支按横坐标选分钟（11-27 用户报：点淡蓝填充切不到那一分钟）
                {name: '上证', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: vals, showSymbol: false, connectNulls: true,
                 triggerLineEvent: true,
                 lineStyle: {width: 2, color: QP.c('BLUE_HEAVY')},
                 areaStyle: {color: QP.c('BLUE_HEAVY'), opacity: 0.07},
                 markLine: {silent: true, symbol: 'none', animation: false,
                            data: [{yAxis: 0, lineStyle: {color: QP.c('GREY_4'), type: 'dashed', width: 1}, label: {show: false}}]
                                .concat(selLine)},
                 markArea: {silent: true, animation: false, data: focusArea}},
                // 同一条分时线再描一遍、压在事件点上面（z 6 > 事件点 5），事件点从线两侧露出来；只管显示，不接鼠标，免得挡住事件点的悬停和点击
                {name: '上证描线', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: vals, showSymbol: false, connectNulls: true,
                 z: 6, silent: true, tooltip: {show: false},
                 lineStyle: {width: 2, color: QP.c('BLUE_HEAVY')}},
                // 分时线末端闪烁的小圈：走到哪一分钟（旁边的点位涨幅由 labelGraphics 画，好让事件标签避开它）
                {name: '末端', type: 'effectScatter', xAxisIndex: 0, yAxisIndex: 0, z: 8, silent: true, tooltip: {show: false},
                 data: tail ? [[tail.x, tail.p.pct * 100]] : [], symbolSize: 7,
                 itemStyle: {color: tail ? tail.color : QP.c('BLUE_HEAVY')},
                 rippleEffect: {brushType: 'stroke', scale: 3.2, period: 2}},
                {name: '事件', type: 'scatter', xAxisIndex: 0, yAxisIndex: 0, data: markers.top, z: 5,
                 itemStyle: {borderColor: '#fff', borderWidth: 1}, emphasis: {scale: 1.6}},
                // 色带悬停时的落点（TimelineChart._showHover 填数据）：吸附到事件时是放大的事件点，否则是分时线上的空心圈
                {id: 'itl-hover', name: '色带落点', type: 'scatter', xAxisIndex: 0, yAxisIndex: 0, data: [], z: 7, silent: true,
                 tooltip: {show: false}},
                {name: '大类行情', type: 'custom', xAxisIndex: 1, yAxisIndex: 2, data: epData, encode: {x: [0, 1], y: 2},
                 renderItem: function (params, api) { return episodeItem(ctx, params, api); }, cursor: 'pointer',
                 markLine: {silent: true, symbol: 'none', animation: false, data: selLine}},
                {name: '大类事件', type: 'scatter', xAxisIndex: 1, yAxisIndex: 2, data: markers.lane, z: 6,
                 symbol: 'diamond', symbolSize: 11, itemStyle: {borderColor: '#fff', borderWidth: 1.5}},
            ],
        };
        if (ctx.zt) {
            // 涨停泳道：换掉异动泳道的色带与北交所打点两个系列，选中线挂在涨停泳道系列上
            var zt = Z().series(ctx.zt);
            zt[0].markLine = {silent: true, symbol: 'none', animation: false, data: selLine};
            option.series = option.series.filter(function (one) { return one.name !== '大类行情' && one.name !== '大类事件'; }).concat(zt);
        }
        if (ctx.vol) {
            var vol = V().parts(ctx.vol, ctx.axis, volLayout(ctx, {xAxisBase: xAxisBase, selLine: selLine}));
            option.grid.push(vol.grid);
            option.xAxis.push(vol.xAxis);
            option.yAxis.push(vol.yAxis);
            option.series = option.series.concat(vol.series);
        }
        return option;
    }

    /** 分时线最后一个有数据的分钟：{x: 轴下标, p: 指数点, color: 红涨绿跌}；没有数据返回 null。 */
    function tailPoint(ctx) {
        for (var i = ctx.axis.length - 1; i >= 0; i--) {
            var p = ctx.indexAt[ctx.axis[i]];
            if (p) return {x: i, p: p, color: QP.c(p.pct > 0 ? 'RED_HEAVY' : p.pct < 0 ? 'GREEN_HEAVY' : 'GREY_7')};
        }
        return null;
    }

    /** 末端小圈右边的「点位 涨幅」框（像素）；贴着坐标区右边放不下时放到小圈左边。 */
    function tailLabel(tail, px, right) {
        var text = '上证 ' + tail.p.level.toFixed(2) + '  ' + F().pctText(tail.p.pct, 2);
        var w = textWidth(text, 14) - 4;
        var h = 20;
        var x = px[0] + 10 + w <= right ? px[0] + 10 : px[0] - 10 - w;
        return {text: text, box: {x: x, y: px[1] - h / 2, w: w, h: h}};
    }

    function totalHeight(ctx) {
        var movers = ctx.moverOverflow ? MOVER_GAP + ctx.moverOverflow * slotH(ctx) : 0;   // 强度急变标记排到泳道下方的几行
        return INDEX_TOP + ctx.indexHeight + volHeight(ctx) + laneGap(ctx) + slotH(ctx) * Math.max(ctx.slots.length, 1) + 34 + movers;
    }

    /**
     * 算标签位置（纯函数，画布与沙箱共用）。geo = {toPx(轴下标, 涨幅%) → [x, y] 像素}。
     * 步骤：主图挑候选（labelCandidates）→ timeline_labels.js 再挑（pick）→ 量宽度与锚点 → 贴着分时线摆（layout）。
     * 分时线末端的「点位 涨幅」当作已经占住的框。返回 {boxes, tail, frame}，tail 是末端框（没有分时数据时为 null）。
     */
    function placeLabels(ctx, geo) {
        var n = ctx.axis.length;
        var x0 = geo.toPx(0, 0)[0];
        var step = n > 1 ? geo.toPx(1, 0)[0] - x0 : 0;
        var right = geo.toPx(Math.max(n - 1, 0), 0)[0] + step / 2;   // 坐标区右沿
        var f = ctx.labelFrame || L().frame(INDEX_TOP, ctx.indexHeight || INDEX_HEIGHT);
        var curve = [];
        ctx.axis.forEach(function (t, i) { var p = ctx.indexAt[t]; if (p) curve.push(geo.toPx(i, p.pct * 100)); });
        var cands = L().pick(labelCandidates(ctx), ctx.seats).map(function (c) {
            var px = geo.toPx(c.x, c.y);
            return Object.assign(c, {ax: px[0], ay: px[1], w: textWidth(c.text, c.size), up: c.side < 0});
        });
        var tail = tailPoint(ctx);
        var tl = tail ? tailLabel(tail, geo.toPx(tail.x, tail.p.pct * 100), right) : null;
        var boxes = L().layout(cands, f, curve, right, tl ? [tl.box] : []);
        return {boxes: boxes, tail: tl ? Object.assign({color: tail.color}, tl) : null, frame: f};
    }

    /**
     * 在当前画布尺寸下摆标签，返回 graphic 元素（垂直引线、标签框、文字、分时线上默认隐藏的点，引线在最下层）。
     * onLabel(分钟, 事件键) 是点标签；onTip(分钟或 null, 事件) 是鼠标进出标签（提示框换成这个标签那一分钟）；
     * onHot(事件或 null) 是鼠标进出标签时加重这一组（timeline_labels.js hover）。
     */
    function labelGraphics(chart, ctx, onLabel, onTip, onHot) {
        var toPx = function (x, y) { return chart.convertToPixel({xAxisIndex: 0, yAxisIndex: 0}, [x, y]); };
        var plan = placeLabels(ctx, {toPx: toPx});
        var tl = plan.tail;
        var tailEls = !tl ? [] : [{type: 'group', z: 21, silent: true, key: 'itl-tail', children: [{type: 'text', style: {
            text: tl.text, x: tl.box.x + 2, y: tl.box.y + tl.box.h / 2, fill: tl.color, font: 'bold 14px sans-serif',
            align: 'left', verticalAlign: 'middle', stroke: '#fff', lineWidth: 3}}]}];
        return plan.boxes.map(function (b) {
            var p = b.c;
            var minute = p.ev.minute_point;
            // 垂直引线：分时线上的点 → 标签靠近分时线的那条边；颜色跟标签边框，不透明度 0.65
            // 三样都自己写层级（L().LABEL_Z）：组上的 z 传不到子元素，不写会被分时线到零轴的浅填充盖住、接不到鼠标
            var z = L().LABEL_Z;
            var children = [{type: 'line', name: L().HOT.lead, silent: true, z: z, shape: {x1: b.ax, y1: b.ay, x2: b.ax, y2: b.up ? b.y + b.h : b.y},
                             style: {stroke: p.border, lineWidth: 1, opacity: 0.65}}];
            children.push({type: 'rect', name: L().HOT.box, z: z, shape: {x: b.x, y: b.y, width: b.w, height: b.h, r: 3},
                           style: {fill: p.fill || 'rgba(255,255,255,.95)', stroke: p.border, lineWidth: 1,
                                   lineDash: p.dash ? [4, 3] : null}});
            children.push({type: 'text', silent: true, z: z, style: {text: p.text, x: b.x + b.w / 2, y: b.y + b.h / 2, fill: p.color,
                                                              font: 'bold ' + (p.size || 13) + 'px sans-serif', align: 'center',
                                                              verticalAlign: 'middle'}});
            children.push(L().hotDot(b.ax, b.ay, p.border));   // 悬停时才显出来
            return {type: 'group', z: 20, cursor: 'pointer', children: children, key: p.key || ('zt|' + minute + '|' + p.text),
                    onclick: function () { onLabel(minute, p.key); },
                    onmouseover: function (e) { if (onHot) onHot(e); if (onTip) onTip(minute, e); },
                    onmouseout: function (e) { if (onHot) onHot(null); if (onTip) onTip(null, e); }};
        }).concat(tailEls);
    }

    class TimelineChart {
        constructor(container, onPick, opts) {
            this.container = container;
            this.onPick = onPick;
            this.onCoverWidth = (opts && opts.onCoverWidth) || null;   // 左栏的表宽度变了（盖着表以外为 0），宿主据此加宽左栏
            this.onLane = (opts && opts.onLane) || null;
            this.onLaneHead = (opts && opts.onLaneHead) || null;
            this.onZtPick = (opts && opts.onZtPick) || null;   // 涨停泳道点了触板点或拨名字：{minute, codes, title}，宿主在右栏列这一拨
            this.onMover = (opts && opts.onMover) || null;     // 点了泳道右侧的强度急变标记：{code, name, ...}，宿主列它的成分股
            this.movers = null;       // 宿主交进来的强度急变前三（setMovers）
            this._moverBoxes = [];    // 标记的位置（悬停说明按位置认）
            this._halos = null;       // 第一名外圈的闪烁光圈层（timeline_movers.js 的 Halos）
            this.laneHead = null;   // 点中的泳道名字 {which, name}，画浅底
            this._headBoxes = [];   // 泳道左侧两列每格名字的位置（_laneHeadHits 算，点击按位置认）
            this.chart = null;
            this.ctx = null;
            this.data = null;
            this.selected = null;
            this.labels = [];
            this.indexHeight = INDEX_HEIGHT;
            this.laneMode = 'band';   // band 异动泳道 / zt 涨停泳道（宿主 setLaneMode）
            this.zt = null;           // 涨停台账（宿主 setZt）
            this.ztOpen = {};         // 涨停泳道里展开成一股一行的大类
            this.turnoverOpen = T() ? T().loadOpen() : false;
            this.turnover = T() ? new (T().Pane)(container, {onToggle: () => this.toggleTurnover(),
                                                             onHeight: () => this._onResize()}) : null;
            // 分钟总概括（时刻、上证、模型的一句话，内容由宿主写）叠在量能带和全市场量能之间；位置写成内联样式（同全市场量能）
            this.readEl = container.querySelector('.itl-detail');
            this.readH = READ_MIN;
            if (this.readEl) Object.assign(this.readEl.style, {position: 'absolute', zIndex: '2', display: 'none'});
            // 重点关注拉升个股表（10-26 用户定）：中间栏切到它时只盖住分时图那一块（setCover），量能带、分钟总概括与泳道照常
            this.coverEl = container.querySelector('.itl-fc--cover');
            this.tableCover = container.querySelector('.itl-lcover');   // 前排龙种、今日涨停、昨日涨停
            this.tableInner = container.querySelector('.itl-lcover__inner');
            this.coverMode = null;   // null 不盖 / focus 重点关注拉升个股 / table 三张表
            this._coverWidth = 0;
            if (typeof window.ResizeObserver === 'function' && this.tableInner) {
                this._coverObserver = new window.ResizeObserver(() => this._syncCover());
                this._coverObserver.observe(this.tableInner);
            }
            // 画布变宽变窄：泳道排行和标签位置都跟像素有关，整张重画
            this._onResize = () => { if (this.chart && this.data) this.render(this.data, this.selected, this.focusKey, this.focusBand); };
            // 跟着画布实际宽度走（ResizeObserver），不只看窗口：本 Tab 隐藏时也会渲染（切走后请求才回来、后台轮询），
            // 那时画布宽 0，ECharts 只能按样式里的 100% 量成约 100 像素；切回来常是 304 不重画，主图就一直挤成一条（10-15 用户截图）。
            // 宽度从 0 变回真实值时这里补一次重画；看不见（宽 0）时不重算，只改高度也不重画（render 自己会改画布高度）。
            this._drawnWidth = 0;
            var canvas = container.querySelector('.itl-chart__canvas');
            if (typeof window.ResizeObserver === 'function' && canvas) {
                this._observer = new window.ResizeObserver((entries) => {
                    var box = entries[0] && entries[0].contentRect;
                    var w = box ? Math.round(box.width) : 0;
                    if (w < 1 || w === this._drawnWidth) return;
                    this._onResize();
                });
                this._observer.observe(canvas);
            } else {
                window.addEventListener('resize', this._onResize);
            }
        }

        _ensureChart() {
            if (this.chart) return;
            this.chart = echarts.init(this.container.querySelector('.itl-chart__canvas'));
            // 泳道色带：鼠标移动时算落点（吸附到近处的事件，或鼠标所在分钟）并在分时图上标出来；点下去选中这个落点
            var bandHit = (e) => {
                var ep = this.ctx && e.data ? this.ctx.episodes[e.data[3]] : null;
                var t = ep && e.event ? this._minuteAt(1, e.event.offsetX) : null;
                return t ? Object.assign({ep: ep}, bandTarget(this.ctx, ep, t)) : null;
            };
            this.chart.on('mousemove', {seriesName: '大类行情'}, (e) => this._showHover(bandHit(e)));
            // 涨停泳道：鼠标进出某只股的点、▼、绿叉时换浮层（按这只股真实的那一分钟，并高亮这一行）
            this.chart.on('mouseover', (e) => { if (Z() && e.seriesName === Z().SERIES) this._ztDot(e, true); });
            this.chart.on('mouseout', (e) => { if (Z() && e.seriesName === Z().SERIES) this._ztDot(e, false); });
            this.chart.on('mouseout', {seriesName: '大类行情'}, () => this._showHover(null));
            // 点到图形上（事件点、色带、分时线）：按图形所属的系列处理。标签是 graphic 元素，自己带 onclick，不走这里
            this.chart.on('click', (e) => {
                if (!this.ctx || !this.onPick || e.componentType !== 'series') return;
                if (Z() && e.seriesName === Z().SERIES) {
                    var zp = e.data && this.onZtPick ? Z().pickOf(this.ctx.zt, this.ctx.axis, e.data[3]) : null;
                    var zm = e.data ? Z().minuteOf(this.ctx.zt, this.ctx.axis, e.data[3]) : null;
                    if (zp) this.onZtPick(zp);
                    else if (zm) this.onPick(zm, null);
                } else if (e.seriesName === '事件' || e.seriesName === '大类事件') {
                    if (e.data) this.onPick(e.data.minute, e.data.key);
                } else if (e.seriesName === '大类行情') {
                    var hit = bandHit(e);
                    if (hit && this.onLane) {
                        this.onLane({minute: hit.minute, key: hit.ev ? F().eventKey(hit.ev) : null, ep: hit.ep,
                                     slot: this.ctx.slots[this.ctx.slotOf[hit.ep.id]] || null});
                    } else if (hit && hit.ev) this.onPick(hit.minute, F().eventKey(hit.ev));
                    else if (hit) this.onPick(hit.minute, null, hit.ep);
                } else if ((e.seriesName === '上证' || e.seriesName === '量能') && e.event) {
                    var t = this._minuteAt(0, e.event.offsetX);
                    if (t) this.onPick(t, null);
                }
            });
            // 量能带表头跟着悬停的分钟走，鼠标移出画布回到最新一分钟
            this.chart.on('updateAxisPointer', (e) => {
                var info = ((e && e.axesInfo) || [])[0];
                this._showVolHead(info && this.ctx ? this.ctx.axis[info.value] : null);
            });
            this.chart.on('globalout', () => this._showVolHead(null));
            // 泳道左侧的大类名、题材名放不下时会截短（「机器人概念·减速器」），鼠标停上去用浏览器提示显示全名（10-19 用户定）
            var canvas = this.container.querySelector('.itl-chart__canvas');
            this.chart.getZr().on('mousemove', (e) => {
                var box = this._headBoxAt(e);
                var title = box ? box.name : this._moverTitleAt(e);
                if (canvas.title !== title) canvas.title = title;
                if (this.ctx && this.ctx.zt) this._ztHover(e);
            });
            // 点到画布上「催」以外的地方：从这块画布打开的催化卡收起（「催」自己的点击先于这里触发，打了标记）
            // 没点在「催」上时再看是不是点了泳道左侧的大类名、题材名（按位置认，名字是坐标轴文字、不是可点的图形）
            this.chart.getZr().on('click', (e) => {
                var onBadge = this._catClick;
                if (!onBadge && C()) C().dismiss(this.container.querySelector('.itl-chart__canvas'));
                this._catClick = false;
                if (!onBadge) this._clickLaneHead(e);
            });
            // 点到空白处（没有落在任何图形上）：选中那一分钟。
            // 不能靠"图形的点击先触发、再用标记跳过画布级点击"：真实 ECharts 里画布级点击先于系列点击触发（10-10 实测），
            // 所以只认 e.target 为空的点击；命中判断也要一格一格问，gridIndex 传数组时 containPixel 恒为 false。
            this.chart.getZr().on('click', (e) => {
                if (e.target || !this.ctx || !this.onPick) return;
                var point = [e.offsetX, e.offsetY];
                var inVol = !!this.ctx.vol && this.chart.containPixel({gridIndex: VOL_GRID}, point);
                if (!this.chart.containPixel({gridIndex: 0}, point) && !this.chart.containPixel({gridIndex: 1}, point) && !inVol) return;
                var t = this._minuteAt(0, e.offsetX);
                if (!t) return;
                var slot = this.onLane && !this.ctx.zt && this.chart.containPixel({gridIndex: 1}, point) ? this._slotAt(e.offsetY) : null;
                if (slot) this.onLane({minute: t, key: null, ep: null, slot: slot});
                else this.onPick(t, null);
            });
        }

        /** 泳道里纵向像素 → 那一行（ctx.slots 里的一项），不在任何一行上返回 null。 */
        _slotAt(offsetY) {
            var i = this.chart.convertFromPixel({yAxisIndex: 2}, offsetY);
            if (i == null || isNaN(i)) return null;
            return this.ctx.slots[Math.round(i)] || null;
        }

        /** 点泳道左侧的名字：大类名一列、题材名一列（空格子不算）。 */
        _clickLaneHead(e) {
            if (!this.ctx) return;
            var box = this._headBoxAt(e);
            if (box && this.ctx.zt) { this._ztHead(box); return; }
            if (box && this.onLaneHead) this.onLaneHead({which: box.which, name: box.name, slot: box.slot});
        }

        /**
         * 涨停泳道的行首：大类行（或「零散」）点名字或「触板/封住」都是展开 / 收起一股一行，大类行同时照旧把右栏换成它的成分股；
         * 展开行点股名打开个股详情；「节奏」行不响应。
         */
        _ztHead(box) {
            var slot = box.slot || {};
            if (slot.kind === 'stock') {
                if (window.StockMarketPopup && slot.code) {
                    window.StockMarketPopup.open({code: slot.code, name: slot.theme, market: 'A',
                                                  anchoredDate: this.data && this.data.trade_date});
                }
                return;
            }
            if (slot.kind !== 'lane' && slot.kind !== 'loose') return;
            if (this.ztOpen[slot.lane]) delete this.ztOpen[slot.lane]; else this.ztOpen[slot.lane] = true;
            this.render(this.data, this.selected, this.focusKey, this.focusBand);
            if (slot.kind === 'lane' && this.onLaneHead) this.onLaneHead({which: 'lane', name: slot.lane, slot: slot});
        }

        /**
         * 涨停泳道：鼠标在泳道里移动时记下它在哪条泳道（展开行另记哪只股），变了就按当前位置重出一次悬停浮层，
         * 让浮层里那条泳道整块高亮。浮层先于这里的处理出（同一次鼠标移动），所以要自己再触发一次。
         */
        _ztHover(e) {
            var inLane = this.chart.containPixel({gridIndex: 1}, [e.offsetX, e.offsetY]);
            var slot = inLane ? this._slotAt(e.offsetY) : null;
            var hover = slot && slot.kind !== 'rhythm' ? {lane: slot.lane, code: slot.kind === 'stock' ? slot.code : null} : null;
            var sig = hover ? hover.lane + '|' + (hover.code || '') : '';
            if (sig === this._ztSig) return;
            this._ztSig = sig;
            this.ctx.ztHover = hover;
            if (inLane) this.chart.dispatchAction({type: 'showTip', x: e.offsetX, y: e.offsetY});
        }

        _ztDot(e, on) {
            var ctx = this.ctx;
            if (!ctx || !ctx.zt) return;
            var item = on && e.data ? ctx.zt.items[e.data[3]] : null;
            var hit = item && item.code && ['dot', 'down', 'cross'].indexOf(item.kind) >= 0;
            if (!hit && !ctx.ztDot) return;
            ctx.ztDot = hit ? {minute: ctx.axis[item.x0], code: item.code, lane: (ctx.slots[item.slot] || {}).lane} : null;
            if (e.event) this.chart.dispatchAction({type: 'showTip', x: e.event.offsetX, y: e.event.offsetY});
        }

        /** 换泳道：band 异动泳道 / zt 涨停泳道；有数据就整张重画。 */
        setLaneMode(mode) {
            var next = mode === 'zt' ? 'zt' : 'band';
            if (next === this.laneMode) return;
            this.laneMode = next;
            if (this.chart && this.data) this.render(this.data, this.selected, this.focusKey, this.focusBand);
        }

        /** 交进涨停台账（/zt_lanes 的包）；换了交易日收起展开的行。在涨停泳道模式下整张重画。 */
        setZt(zt) {
            if (zt && this.zt && zt.trade_date !== this.zt.trade_date) this.ztOpen = {};
            this.zt = zt || null;
            if (this.laneMode === 'zt' && this.chart && this.data) this.render(this.data, this.selected, this.focusKey, this.focusBand);
        }

        /** 涨停泳道模式：泳道的行换成涨停台账的行（色带、催化标记不画）；游标是演练分钟，其余时候用全部数据。 */
        _applyZt(width) {
            var ctx = this.ctx;
            if (this.laneMode !== 'zt' || !Z()) return;
            var cursor = this.data && this.data.drill ? this.data.drill.as_of : null;
            var end = cursor && ctx.pos[cursor] != null ? ctx.pos[cursor] : (ctx.lastPos != null ? ctx.lastPos : ctx.axis.length - 1);
            var zt = this.zt && this.zt.trade_date === this.data.trade_date ? this.zt : null;
            var z = Z().prepare(zt, {
                cursor: cursor, expanded: this.ztOpen, pos: ctx.pos, endPos: end, order: this.data.lanes,
                pxPerSlot: Math.max(width / Math.max(ctx.axis.length, 1), 1),
                maxPx: width + GRID_RIGHT - 6,   // 拨名字最多写到画布右边（15:00 右边留白里），再往右会被截
                note: Z().emptyNote(zt), notePos: Math.floor(Math.max(ctx.axis.length - 1, 0) / 2)});
            Object.assign(ctx, {zt: z, slots: z.slots, slotOf: z.slotOf, episodes: [], catSlots: [], catSig: '', ztHover: null, ztDot: null});
            this._ztSig = '';
        }

        /** 鼠标落在泳道左侧哪个名字格上（_laneHeadHits 记的位置），不在任何一格上返回 null。 */
        _headBoxAt(e) {
            return (this._headBoxes || []).filter(function (b) {
                return e.offsetX >= b.x && e.offsetX <= b.x + b.w && e.offsetY >= b.y && e.offsetY <= b.y + b.h;
            })[0] || null;
        }

        /**
         * 泳道左侧两列可点的格子：大类名写在这组第一行，题材名写在专属行行首。返回透明的图形元素（只给鼠标手形，点击由
         * _clickLaneHead 按位置认）。题材名格到「催」/「新催」标记左边为止，标记自己的悬停与点击归催化卡（10-17 用户定：分开交互）。
         * 点中的那一格不在这里画，由坐标轴文字自己垫底色（headRich），不盖字。
         */
        _laneHeadHits() {
            var ctx = this.ctx;
            var cat = C();
            var boxes = [];
            ctx.slots.forEach((slot, i) => {
                if (slot.kind === 'rhythm') return;   // 涨停泳道的「节奏」行不可点
                var y = this.chart.convertToPixel({xAxisIndex: 1, yAxisIndex: 2}, [0, i])[1] - slotH(ctx) / 2;
                if (slot.label && slot.lane !== OTHER_LANE) {
                    boxes.push({which: 'lane', name: slot.lane, slot: slot, x: 2, y: y, w: GRID_LEFT - themeCol(ctx) - 6, h: slotH(ctx)});
                }
                if (slot.theme) {
                    var state = ctx.catSlots && ctx.catSlots[i];
                    var right = state && cat ? GRID_LEFT - 8 - cat.badgeWidth(state) - 4 : GRID_LEFT - 4;
                    var x = GRID_LEFT - themeCol(ctx) + 2;
                    boxes.push({which: 'theme', name: slot.theme, slot: slot, x: x, y: y, w: right - x, h: slotH(ctx)});
                }
            });
            this._headBoxes = boxes;
            return boxes.map(function (b) {
                return {type: 'rect', z: 5, cursor: 'pointer', shape: {x: b.x, y: b.y + 1, width: b.w, height: b.h - 2},
                        style: {fill: 'rgba(0,0,0,0)'}};
            });
        }

        /** 标出点中的泳道名字（{which, name}，空为不标）；变了才重画（底色在坐标轴文字里，要整张重设配置）。 */
        setLaneHead(head) {
            var next = head ? {which: head.which, name: head.name} : null;
            if (JSON.stringify(next) === JSON.stringify(this.laneHead)) return;
            this.laneHead = next;
            if (this.ctx) this.select(this.selected, this.focusKey, this.focusBand);
        }

        /**
         * 横向像素 → 分钟。只按一根横轴换算时必须传单个数：传 [x, y] 数组的话 ECharts 返回 null
         *（10-10 踩过：色带点击一直拿不到分钟，旧写法悄悄退回"这段行情的第一条事件"，改成吸附后变成点了没反应）。
         */
        _minuteAt(axisIndex, offsetX) {
            var x = this.chart.convertFromPixel({xAxisIndex: axisIndex}, offsetX);
            if (x == null || isNaN(x)) return null;
            var hi = this.ctx.lastPos != null ? this.ctx.lastPos : this.ctx.axis.length - 1;
            return this.ctx.axis[Math.max(0, Math.min(hi, Math.round(x)))] || null;
        }

        /** 在分时图上标出色带落点（hit 为空则清掉）；落点没变不重画。 */
        _showHover(hit) {
            var sig = hit ? hit.minute + '|' + (hit.ev ? F().eventKey(hit.ev) : '') : '';
            if (!this.chart || sig === this._hoverSig) return;
            this._hoverSig = sig;
            var p = hit ? this.ctx.indexAt[hit.minute] : null;
            var data = [];
            if (p) {
                var point = {value: [this.ctx.pos[hit.minute], p.pct * 100]};
                data.push(hit.ev
                    ? Object.assign(point, {symbolSize: 20, itemStyle: {color: F().color(hit.ev), borderColor: QP.c('GREY_9'), borderWidth: 2}})
                    : Object.assign(point, {symbolSize: 11, itemStyle: {color: '#fff', borderWidth: 2,
                                                                         borderColor: QP.c(hit.ep.direction > 0 ? 'RED_HEAVY' : 'GREEN_HEAVY')}}));
            }
            this.chart.setOption({series: [{id: 'itl-hover', data: data}]});
        }

        _drawLabels() {
            if (!this.chart || !this.ctx) return;
            var onLabel = (t, key) => { if (this.onPick) this.onPick(t, key); };
            this.ctx.labelTip = null;
            this._hotLabel = null;   // 图形元素整组换掉，旧的加重随之消失
            this.labels = labelGraphics(this.chart, this.ctx, onLabel, (t, e) => this._labelTip(t, e),
                                        (e) => { this._hotLabel = L().hover(this._hotLabel, e); });
            var vol = this.ctx.vol;
            // 重画时鼠标可能还停在图上：表头留在正悬停的那一分钟（那一分钟已经没有量能行，比如演练往回拖，就回到最新）
            this._volHead = vol && this._volHead && vol.rowAt[this._volHead] ? this._volHead : null;
            if (vol) {
                this.labels = this.labels.concat(V().graphics(this.chart, vol, this.ctx, volLayout(this.ctx), this._volHead, onLabel));
            }
            this.labels = this.labels.concat(this._laneHeadHits(), this._catalystBadges(), this._moverBadges());
            this.chart.setOption({graphic: {elements: this.labels}}, {replaceMerge: ['graphic']});
        }

        /**
         * 鼠标进出分时图的标签：提示框改按这个标签那一分钟出（做法同涨停泳道悬停某只股的点 _ztDot），移出后回到按鼠标所在分钟。
         */
        _labelTip(minute, e) {
            if (!this.ctx || (this.ctx.labelTip || null) === (minute || null)) return;
            this.ctx.labelTip = minute || null;
            var ev = e && e.offsetX != null ? e : e && e.event;
            if (minute && ev && ev.offsetX != null) this.chart.dispatchAction({type: 'showTip', x: ev.offsetX, y: ev.offsetY});
        }

        /**
         * 交进强度急变前三（{tradeDate, asOf, up, down}，见 timeline_movers.js；null 清掉）。名次和数值没变不重画；
         * 只是换了标记时只重画图形元素，标记多到要在泳道下方另起行（主图要加高）时整张重画。
         */
        setMovers(movers) {
            var sig = M() ? M().signature(movers) : '';
            if (sig === (M() ? M().signature(this.movers) : '')) return;
            this.movers = movers || null;
            if (!this.chart || !this.ctx || !this.data) return;
            var before = this.ctx.moverOverflow || 0;
            this._placeMovers();
            if ((this.ctx.moverOverflow || 0) !== before) this._onResize();
            else this._drawLabels();
        }

        /** 把强度急变前三对到泳道的行上（涨停泳道不挂），记下要在泳道下方另起几行。 */
        _placeMovers() {
            var placed = M() && this.movers && !this.ctx.zt ? M().place(this.ctx, this.movers) : null;
            this.ctx.movers = placed && placed.items.length ? placed : null;
            this.ctx.moverOverflow = this.ctx.movers ? this.ctx.movers.overflow : 0;
        }

        /** 泳道右边距里的强度急变标记（图形元素），顺带摆第一名的闪烁光圈。 */
        _moverBadges() {
            var canvas = this.container.querySelector('.itl-chart__canvas');
            var placed = this.ctx.movers;
            if (!M() || !placed) {
                this._moverBoxes = [];
                if (this._halos) this._halos.clear();
                return [];
            }
            if (!this._halos) this._halos = new (M().Halos)(canvas);
            var ctx = this.ctx;
            var n = ctx.slots.length;
            var h = slotH(ctx);
            var laneTop = INDEX_TOP + ctx.indexHeight + volHeight(ctx) + laneGap(ctx);
            var rowY = (i) => (i < n ? this.chart.convertToPixel({xAxisIndex: 1, yAxisIndex: 2}, [0, i])[1]
                : laneTop + Math.max(n, 1) * h + MOVER_GAP + (i - n + 0.5) * h);
            var width = canvas.clientWidth || 1000;   // 同 render 量坐标区宽度的口径
            var out = M().elements(placed, {x: width - GRID_RIGHT + 8, maxW: GRID_RIGHT - 12, rowY: rowY, textWidth: textWidth},
                (item) => { if (this.onMover) this.onMover(item.m); });
            this._moverBoxes = out.boxes;
            this._halos.paint(out.halos);
            return out.elements;
        }

        /** 鼠标停在哪个强度急变标记上：返回它的说明，不在任何一个上返回空串。 */
        _moverTitleAt(e) {
            var hit = (this._moverBoxes || []).filter(function (b) {
                return e.offsetX >= b.x && e.offsetX <= b.x + b.w && e.offsetY >= b.y && e.offsetY <= b.y + b.h;
            })[0];
            return hit ? hit.title : '';
        }

        /** 泳道上的「催」：行首题材名右端、色带后面写出来的名字之后，移到标记上弹催化卡、点一下钉住（名字本身点开成分股）。 */
        _catalystBadges() {
            var ctx = this.ctx;
            var cat = C();
            if (!cat || !ctx.catAt) {
                if (this._glowLayer) this._glowLayer.innerHTML = '';
                return [];
            }
            var owner = this.container.querySelector('.itl-chart__canvas');
            var onClick = () => { this._catClick = true; };   // 画布自己的点击据此不收卡（见 _ensureChart）
            var out = [];
            var glows = [];   // 刚变成「新催」的标记：{x, y, w, left}，外圈光晕亮一分钟（_paintGlows）
            var day = ctx.catAt.tradeDate;
            var mark = (state, pos, hit, names) => {
                var left = 0;
                names.forEach((name) => { left = Math.max(left, cat.track(day, name, state)); });
                out.push(cat.badge(state, pos, hit, {title: names.join('、'), names: names}, ctx.catAt, owner, onClick));
                if (left) glows.push({x: pos.x, y: pos.y, w: cat.badgeWidth(state), left: left});
            };
            ctx.slots.forEach((slot, i) => {
                var state = ctx.catSlots[i];
                if (!state) return;
                var y = this.chart.convertToPixel({xAxisIndex: 1, yAxisIndex: 2}, [0, i])[1];
                // 名字右端在坐标区左边 8px 处（坐标轴文字默认边距），标记画在名字让出的那一格
                // 悬停、点击只认标记本身（10-17 用户：名字和「催」分开交互，点名字列成分股）
                mark(state, {x: GRID_LEFT - 8 - cat.badgeWidth(state), y: y}, null, [slot.theme]);
            });
            ctx.episodes.forEach((ep) => {
                var box = ep.catNames && ep.labelBox;
                if (box) mark(ep.catState, {x: box.x + box.w + 4, y: box.y}, null, ep.catNames);
            });
            cat.settle(day);
            this._paintGlows(glows);
            return out;
        }

        /** 刚变成「新催」的标记外圈的光晕：叠在画布上的一层（不接鼠标），按画布像素摆；重画时整层换掉。 */
        _paintGlows(glows) {
            var canvas = this.container.querySelector('.itl-chart__canvas');
            if (!this._glowLayer) {
                this._glowLayer = document.createElement('div');
                this._glowLayer.className = 'itl-cat-glows';
                canvas.parentNode.insertBefore(this._glowLayer, canvas.nextSibling);
            }
            var layer = this._glowLayer;
            layer.style.cssText = 'position:absolute;pointer-events:none;z-index:3;left:' + canvas.offsetLeft + 'px;top:' + canvas.offsetTop
                + 'px;width:' + canvas.offsetWidth + 'px;height:' + canvas.offsetHeight + 'px;';
            layer.innerHTML = glows.map(function (g) {
                return '<span class="itl-cat-glow" style="left:' + g.x + 'px;top:' + (g.y - 8) + 'px;width:' + g.w + 'px;height:16px;'
                    + C().glowStyle(g.left) + '"></span>';
            }).join('');
        }

        /** 题材催化到了：泳道上该画「催」的名字变了才整张重画（行首名字要让位）。 */
        refreshCatalysts() {
            if (!this.chart || !this.data || !this.ctx || this.ctx.zt) return;
            var probe = {slots: this.ctx.slots, slotOf: this.ctx.slotOf, episodes: this.ctx.episodes};
            if (catalystMarks(probe, this.data) !== this.ctx.catSig) this.render(this.data, this.selected, this.focusKey, this.focusBand);
        }

        /** 量能带表头换成这一分钟的数（t 为空或这一分钟没有量能行时回到最新一分钟）；分钟没变不重画。 */
        _showVolHead(t) {
            var vol = this.ctx && this.ctx.vol;
            if (!this.chart || !vol) return;
            var minute = t && vol.rowAt[t] ? t : vol.last;
            if (minute === (this._volHead || vol.last)) return;
            this._volHead = minute;
            var g = V().geometry(this.chart, this.ctx.axis.length, volLayout(this.ctx));
            this.chart.setOption({graphic: {elements: V().headElements(vol, minute, g)}});
        }

        render(data, selected, focusKey, focusBand) {
            var canvas = this.container.querySelector('.itl-chart__canvas');
            this.data = data;
            this.ctx = prepare(data, (canvas.clientWidth || 1000) - GRID_LEFT - GRID_RIGHT, this._indexH());
            this._applyZt((canvas.clientWidth || 1000) - GRID_LEFT - GRID_RIGHT);
            this._placeMovers();   // 先摆好强度急变标记：要在泳道下方另起行时画布跟着加高
            this.ctx.laneHead = this.laneHead;
            this.ctx.turnoverH = this.ctx.vol && this.turnover ? T().sectionHeight(this.turnoverOpen) : 0;
            this.ctx.readH = this.readEl ? this.readH : 0;
            this.selected = selected;
            this.focusKey = focusKey || null;
            this.focusBand = focusBand || null;
            this._hoverSig = '';
            canvas.style.height = totalHeight(this.ctx) + 'px';
            this._drawnWidth = canvas.clientWidth;   // 0 = 画的时候看不见，重新看得见时由 ResizeObserver 补画
            this._ensureChart();
            this.chart.resize();
            this.chart.setOption(buildOption(this.ctx, selected, this.focusKey, this.focusBand), true);
            this._drawLabels();
            this._placeRead();
            this._placeCover();
            this._placeTurnover();
            this._paintGuide();
            if (window.TabChartRenderer && typeof window.TabChartRenderer.attachDebugPopover === 'function') {
                window.TabChartRenderer.attachDebugPopover(this.container, {_meta: data._meta});
            }
        }

        select(t, focusKey, focusBand) {
            if (!this.ctx || !this.chart) return;
            this.ctx.laneHead = this.laneHead;
            this.selected = t;
            this.focusKey = focusKey || null;
            this.focusBand = focusBand || null;
            this._hoverSig = '';
            this.chart.setOption(buildOption(this.ctx, t, this.focusKey, this.focusBand), true);
            this._drawLabels();
            this._placeRead();
            this._placeCover();
            this._placeTurnover();
            this._paintGuide();
        }

        /**
         * 只有个股卡变了（当天数据仓的补丁只改了 stock_alerts / quiet，10-23 增量下发）：只换上新数据，主图不重画——
         * 个股卡只在事件流里画（泳道上的个股气泡 10-26 用户定去掉：数字太多影响看泳道）。
         */
        setStockAlerts(data) {
            this.data = data;
            if (this.ctx) this.ctx.data = data;   // 悬停卡片的个股区读这一份
        }

        /** 量能带下方的量能对比图：展开就摆到让出的位置（宽度、坐标区左右边距与主图一致），收起就藏掉。 */
        _placeTurnover() {
            if (!this.turnover) return;
            if (!this.ctx || !this.ctx.turnoverH) { this.turnover.hide(); return; }
            var canvas = this.container.querySelector('.itl-chart__canvas');
            var width = canvas.clientWidth || 1000;
            this.turnover.show({
                open: this.turnoverOpen, anchor: canvas,
                dy: INDEX_TOP + this.ctx.indexHeight + V().SECTION_H + (this.ctx.readH || 0) + T().GAP,
                width: width, height: this.ctx.turnoverH - T().GAP,
                tradeDate: this.data.trade_date, axis: this.ctx.axis, xAxisBase: this.ctx.xAxisBase,
                gridLeft: GRID_LEFT, gridRight: GRID_RIGHT, asOf: this.data.drill ? this.data.drill.as_of : null,
                selected: this.selected,
                // 预计收盘额与量能带表头「预计全天」同一个数：最新一分钟（演练时数据已截到游标）
                estimate: (this.ctx.vol.rowAt[this.ctx.vol.last] || {}).est,
            });
        }

        /** 分钟总概括摆到量能带下方（没有量能带时紧贴分时图下方），左右与画布对齐。 */
        _placeRead() {
            var el = this.readEl;
            if (!el || !this.ctx) return;
            var canvas = this.container.querySelector('.itl-chart__canvas');
            var top = INDEX_TOP + this.ctx.indexHeight + (this.ctx.vol ? V().SECTION_H : 0) + READ_TOP;
            Object.assign(el.style, {display: '', top: (canvas.offsetTop + top) + 'px', left: (canvas.offsetLeft + 8) + 'px',
                                     width: Math.max((canvas.clientWidth || 1000) - 16, 0) + 'px'});
        }

        /** 分时图那一块换成表（mode：focus 重点关注拉升个股 / table 左栏三张表）或换回来（null）；画布还没画时也按分时区高度摆，开盘前照样能看表。 */
        setCover(mode) {
            this.coverMode = mode || null;
            if (this.coverEl) this.coverEl.hidden = this.coverMode !== 'focus';
            if (this.tableCover) this.tableCover.hidden = this.coverMode !== 'table';   // 先露出来才量得到表的高度
            this._syncCover();
        }

        /** 盖的内容或它的大小变了：分时区要撑高或缩回时整张重画，否则只摆位置；左栏要不要加宽交给宿主。 */
        _syncCover() {
            var width = this.coverMode === 'table' && this.tableInner ? Math.ceil(this.tableInner.offsetWidth) : 0;
            if (width !== this._coverWidth) {
                this._coverWidth = width;
                if (this.onCoverWidth) this.onCoverWidth(width);
            }
            if (this.chart && this.data && this.ctx && this._indexH() !== this.ctx.indexHeight) this._onResize();
            else this._placeCover();
        }

        /** 分时区实际高度：盖左栏三张表时等于表高；盖重点关注表时不低于它的最小高度（CSS .itl-fc--cover 的 min-height，15 行）；否则按「分时高度」按钮的值。 */
        _indexH() {
            if (this.coverMode === 'table' && this.tableInner) {
                return Math.max(COVER_MIN_H, Math.ceil(this.tableInner.offsetHeight) - INDEX_TOP);
            }
            if (this.coverMode !== 'focus' || !this.coverEl) return this.indexHeight;
            var min = parseFloat(window.getComputedStyle(this.coverEl).minHeight) || 0;
            return Math.max(this.indexHeight, Math.ceil(min) - INDEX_TOP);
        }

        /** 表盖住画布顶端到量能带上沿（分时区，随「分时高度」按钮变），左右与画布对齐。 */
        _placeCover() {
            var el = this.coverMode === 'table' ? this.tableCover : this.coverMode === 'focus' ? this.coverEl : null;
            if (!el) return;
            var canvas = this.container.querySelector('.itl-chart__canvas');
            Object.assign(el.style, {top: canvas.offsetTop + 'px', left: canvas.offsetLeft + 'px',
                                     width: (canvas.clientWidth || 1000) + 'px', height: (INDEX_TOP + this._indexH()) + 'px'});
        }

        /** 宿主写完分钟总概括后调：折行或收回一行时按实际高度重排（泳道和全市场量能跟着挪）；看不见（宽 0）时不量。 */
        fitRead() {
            var el = this.readEl;
            if (!el || !this.ctx || el.style.display === 'none' || !el.offsetWidth) return;
            var need = Math.max(READ_MIN, Math.ceil(el.offsetHeight) + READ_TOP);
            if (Math.abs(need - this.readH) <= 1) return;
            this.readH = need;
            this._onResize();
        }

        /** 点「量能」左边的按钮：展开 / 收起量能对比图，记住选择后整张重画（泳道跟着下移或上移）。 */
        toggleTurnover() {
            this.turnoverOpen = !this.turnoverOpen;
            T().saveOpen(this.turnoverOpen);
            this._onResize();
        }

        /**
         * 顶部回看条的时间轴上悬停时，主图跟着在那一分钟画竖线（2026-11-30 用户定：拖之前先看清停在主图哪个位置）。
         * 样式同主图自己的悬停虚线，分时、量能带、泳道三块各画一段；minute 为空时收起。
         * 用叠在画布上的一层画（同新催光晕），不借 ECharts 的坐标指示器：那会连带弹出提示浮层盖住主图。整张重画、改尺寸后按记下的分钟重摆。
         */
        guide(minute) {
            this._guideMinute = minute || null;
            this._paintGuide();
        }

        _paintGuide() {
            var minute = this._guideMinute;
            var layer = this._guideLayer;
            var x = minute && this.chart && this.ctx && this.ctx.pos[minute] != null
                ? this.chart.convertToPixel({xAxisIndex: 0}, this.ctx.pos[minute]) : null;
            if (x == null || isNaN(x)) {
                if (layer) layer.hidden = true;
                return;
            }
            var canvas = this.container.querySelector('.itl-chart__canvas');
            if (!layer) {
                layer = this._guideLayer = document.createElement('div');
                layer.className = 'itl-chart-guide';
                canvas.parentNode.insertBefore(layer, canvas.nextSibling);
            }
            layer.style.cssText = 'left:' + canvas.offsetLeft + 'px;top:' + canvas.offsetTop + 'px;width:' + canvas.offsetWidth
                + 'px;height:' + canvas.offsetHeight + 'px;';
            var model = this.chart.getModel();
            var html = '';
            [0, VOL_GRID, 1].forEach(function (i) {   // 分时、量能带（有才画）、泳道
                var grid = model && model.getComponent('grid', i);
                var rect = grid && grid.coordinateSystem && grid.coordinateSystem.getRect();
                if (!rect || !(rect.height > 0)) return;
                html += '<div class="itl-chart-guide__seg" style="left:' + x.toFixed(1) + 'px;top:' + rect.y.toFixed(1)
                    + 'px;height:' + rect.height.toFixed(1) + 'px"></div>';
            });
            layer.innerHTML = html;
            layer.hidden = false;
        }

        resize() { this._onResize(); }

        /** 改分时区高度（泳道不变），有数据就整张重画。 */
        setIndexHeight(h) {
            this.indexHeight = h || INDEX_HEIGHT;
            this._onResize();
        }

        dispose() {
            if (this._observer) this._observer.disconnect();
            window.removeEventListener('resize', this._onResize);
            if (this._coverObserver) this._coverObserver.disconnect();
            if (this.turnover) this.turnover.dispose();
            if (this.chart) this.chart.dispose();
            this.chart = null;
        }
    }

    return {TimelineChart: TimelineChart, INDEX_HEIGHT: INDEX_HEIGHT, prepare: prepare, buildOption: buildOption, tooltipHtml: tooltipHtml,
            labelCandidates: labelCandidates, placeLabels: placeLabels, laneSlots: laneSlots, laneBonus: laneBonus, textWidth: textWidth, bandLabel: bandLabel,
            bandTarget: bandTarget, episodeOfKey: episodeOfKey};
})();
