/**
 * 盘中时间轴 · 右栏上方的涨速榜（tab_intraday_timeline.js 调用），和下方"所选事件那一分钟的个股快照"分成两块。
 * 与整体情绪涨速榜同一接口（/api/sentiment/intraday_speed_rank）、同一列配置与样式（FilterTableStyles.intraday_speed_rank
 * + StockTableRenderer，区间列表头换成「5m涨」之类）、同一套单元格交互（昨概念跳转、近期催化详情）。时钟有三种：
 *   - 实时：当天且不在演练，取实时节点，每 5 秒轮询；Tab 切走、浏览器标签页在后台时不轮询；重新露出来（切回大 Tab、
 *     右栏切回涨速榜 / 跌速榜、浏览器回前台）按 S3 规则 2：距上次成功取数不到 5 秒直接显示、按「上次 + 5 秒」接着轮询，
 *     超过、上次失败或换了交易日 / 窗口 / 方向 / 演练时点立即取（公共判断 utils/qp_panel_freshness.js）；
 *   - 历史日：取那天最后一个节点（收盘），不轮询；
 *   - 演练：取演练游标那一分钟的闭合节点；那一分钟没有节点（如午休）时取不晚于它的最近节点，开盘前没有节点就显示空。
 * 窗口（1/5 分钟）、前 N 名、方向（涨速/跌速）记在本机。opts.headExtra()：宿主要插在表头工具区最右边的 HTML（尺寸齿轮），
 * opts.onHead(head)：每次画完表头后回调（宿主补齿轮的开合状态）。方向 2026-11-05 起回到表头「涨速 / 跌速」切换（右栏涨速榜、跌速榜两个小 Tab
 * 合成一个「涨速跌速榜」）；宿主点了方向一行时也调 setDirection（拉升切涨速、打压切跌速），换了方向发 opts.onDirection。
 * setMarks(codes)：属于所选方向的股在表里淡底标出（不过滤、不换序），换一包、重画后照样标。迟到的响应按请求序号丢弃；同一地址走 ETag 304。
 * 异动原因（2026-10-26 用户定）：原来的「近期催化」列换成 AI 异动原因（timeline_reasons.js，拉升方向才有；原因到了发 itl:reasons 就重画，
 * 原因小框开着时这一轮不重画），列展示开关「异动原因」默认展示。
 * 个股卡（2026-11-06 用户定）：名字右边一列这只股此刻的个股卡档位（timeline_stock_alerts.js 的 withLevels，涨速跌速都补），
 * 档位变了发 itl:stock-levels 就重画（同异动原因，小框开着等下一次）；列展示开关「个股卡」默认展示。
 * 区间金额一列 11-06 起是「5m额/占流比」（timeline_table_style.js 按 1 / 5 分钟窗口传阈值）。
 * 11-10 用户定：5 分钟榜在 5m额 后面加「1m涨」「1m额/占流比」（接口在 5 分钟窗口给每行带同一分钟的 1 分钟值，列开关「1m涨额」默认展示）；
 * 11-12 用户定：区间三列（涨 / 额 / 占流）合成「5分钟」复合列（1 分钟窗口写「1分钟」），1 分钟三列合成「1分钟」复合列，
 * 两组左右各一条粗竖线；列设置里各一个开关「5分钟」「1分钟」（原「1m涨额」改名，key 不变，已存的显隐照旧）。
 * 表头标题右边一个「?」讲各列与个股卡档位怎么判（HELP_HTML）。表头是固定骨架，轮询只换文字与工具区，说明框开着时不被重画关掉。
 * 拉升概念（2026-11-06 用户定，代替昨概念）：每只股一个开盘啦一级，开盘前底稿加播报改写（timeline_pull.js 查后台的变化表，
 * 跌速时查打压那张、表头写「打压概念」），排在昨概念原来的位置，点表头按它归组，点格子切左栏成分股；底稿或变化表到了发 itl:pull 就重画
 * （同异动原因，小框开着等下一次）。11-06 用户定：拉升概念和昨概念两列都默认展示、表头各一个快捷开关，并排对比（本机已存的设置迁移一次）。
 * 播报淡底（11-06 用户定）：刚被拉升（跌速时是打压）播报点到的股，所在行浅黄淡底 60 秒（is-said-mark，见 _applyMarks）；
 * 实时靠每 5 秒一轮的重画自然消失。
 * 列开关（10-12 用户定，10-13 加昨概念；10-26 去掉细分）：「昨概念」「近10日10偏排名」（9R～今R 十列，11-03 由「近10日偏离」改名）等开关（昨概念在这里默认收起，
 * 10-25 起近期催化也默认收起、盘中盯盘的三张表不再显示统一概念），定义在涨速榜样式的
 * columnDisplayLocalToggles，顺序同表头（FilterTableView.orderColumnToggleEntries）；设置记在本机，右栏个股表
 * （timeline_stocks.js）和题材成分股表（timeline_directions.js）也按同一份设置显隐。
 * 入口（2026-11-05 第二版，复盘 13.6）：表头是全站 A 股个股表那套「列设置 ▾ + 列展示快捷开关」（FilterTableColumns），
 * 涨速榜与左栏成分股各存各的（见下方 columnContext），个股快照跟涨速榜那份。
 * 谁改了都发 itl:speed-columns（detail.which 说是哪张表），对应的表显隐或整表重画。今开、今收、开收差、区间涨幅四列的着色在 timeline_table_style.js（几张表共用）。
 * 「开收差」开关（10-16 用户定）只在盘中解析这几张表有：一个开关同时显隐今开与开收差两列，默认展示；整体情绪的涨速榜不受影响。
 * 上屏回执（2026-11-26 盯盘表格实时性）：实时轮询拿到新榜并画上屏后经 timeline_receipt.js 记整表与新进表（公共表名 speed，
 * 涨速、跌速、1 / 5 分钟窗口各比各的新进表；数据时刻是实时节点的 window_end）；304、演练、回看、历史日不记。
 * 第三张表「竞价最后一分钟」（2026-11-27，左栏同名小 Tab，timeline_auction_minute.js）也在这里管列设置（which = 'auction'，存 itl-auction-minute-columns）：
 * 开关同涨速跌速榜，去掉「5分钟」「1分钟」两个，换成「9:24~9:25」（itl_auction）；第一次打开时照搬用户涨速跌速榜当时的列显隐、列序与快捷开关
 * （列序里原「1分钟」的位置给「9:24~9:25」），之后两张表各存各的。
 * 右栏的涨跌分布条（2026-11-19，timeline_speed_breadth.js，在事件流和小 Tab 之间，不在本块里）：它的窗口、方向下划线由宿主在 opts.onHead 里按 prefs 同步。
 */
window.IntradayTimelineSpeed = (function () {
    'use strict';

    var API_URL = '/api/sentiment/intraday_speed_rank';
    var REFRESH_MS = 5000;
    var STORE_KEY = 'itl-speed-v1';
    var LIMITS = [20, 30, 50];
    var CACHE_MAX = 40;
    var COLS_KEY = 'itl-speed-cols-v4';
    var COLS_KEY_OLD = ['itl-speed-cols-v3', 'itl-speed-cols-v2', 'itl-speed-cols-v1'];
    // 昨概念在盘中解析默认收起，开关还在（10-15 用户定）；换存储名时沿用旧设置里的其他开关，只把 RESET_ONCE 这几列回到默认收起一次。
    // 10-26：近期催化换成异动原因；细分、强榜两列去掉（细分的开关也不要了，以后看异动原因），盯盘三张表的列序在 timeline_table_style.js
    // 10-26 晚用户定：「10/30日偏离」「近10日偏离」两个开关保留、默认都关（换存储名 v4，已有的设置里这两项回到默认一次）；
    // 后者 11-03 全站改名「近10日10偏排名」（显隐按开关 key 存，改名不影响已有设置）
    var QUIET_BY_DEFAULT = ['昨概念', '近10日10偏排名', '10/30日偏离'];
    var RESET_ONCE = ['近10日10偏排名', '10/30日偏离'];
    var DROPPED_TOGGLES = ['细分'];
    // 盘中解析自己加的开关（不进涨速榜公共样式，整体情绪那张不受影响）
    // 11-05：「开收差」原来一个开关管今开与开收差两列，拆成「开」「开收差」两个（用户定），默认都开
    // 11-20：「开」的按钮名改成「今开」（用户：全站统一，和表头一致），key 不变
    // 11-06：「个股卡」（这只股此刻的个股卡档位，用户定：涨速跌速榜里直接看，不用对上方的卡片表），默认开
    // 11-06：「拉升概念」（跌速时表头是「打压概念」，按字段名认列），默认开；只有涨速跌速榜有这一列，左栏成分股的面板里不列（SPEED_ONLY）
    // 11-10：「1m涨额」（5 分钟榜的 1m涨、1m额/占流比两列，用户定），默认开；只有涨速跌速榜有，1 分钟窗口的榜数据里没有这两列就不画
    // 11-12：区间三列、1 分钟三列各成一个复合列，开关「5分钟」管区间组（1 分钟窗口时管的是写着「1分钟」的区间组）、「1分钟」管 1 分钟组
    // （原「1m涨额」改名，key 不变）；涨速榜与成分股两张表都有「5分钟」
    var LOCAL_TOGGLES = [{name: '今开', key: 'itl_open', columns: ['今开'], default_checked: true},
                         {name: '开收差', key: 'itl_open_close', columns: ['开收差'], default_checked: true},
                         {name: '异动原因', key: 'itl_ai_reason', columns: ['异动原因'], default_checked: true},
                         {name: '个股卡', key: 'itl_card', columns: ['个股卡'], default_checked: true},
                         {name: '拉升概念', key: 'itl_pull', columns: ['拉升概念', 'pull_concept'], default_checked: true},
                         {name: '5分钟', key: 'itl_5m', columns: ['interval_pct_chg', 'interval_turnover', 'interval_share'], default_checked: true,
                          replaces: ['interval_pct_chg', 'interval_turnover']},   // 已存列序里原来的两项换成这个开关（FilterTableColumns）
                         {name: '1分钟', key: 'itl_1m', columns: ['pct_chg_1m', 'amount_1m', 'share_1m'], default_checked: true}];
    var SPEED_ONLY = ['itl_pull', 'itl_1m'];
    // 竞价最后一分钟（2026-11-27）：只有它有「9:24~9:25」，它没有「5分钟」「1分钟」
    var AUCTION_TOGGLE = {name: '9:24~9:25', key: 'itl_auction', columns: ['auction_pct_chg', 'auction_amount', 'auction_share'], default_checked: true};
    // 竞换手（同日用户定：竞价结束定格的换手，默认打开，放在「9:24~9:25」左边）；已存过列序的本机也插到「9:24~9:25」前面
    var AUCTION_TURNOVER_TOGGLE = {name: '竞换手', key: 'itl_auction_turnover', columns: ['auction_turnover'], default_checked: true,
                                   insertBefore: 'itl_auction'};
    var AUCTION_DROP = ['itl_5m', 'itl_1m'];
    var SPEED_ONLY_COLS = ['pull_concept', 'pct_chg_1m', 'amount_1m', 'share_1m'];
    var THEME_ONLY_COLS = [];   // 只有题材成分股接口带的列；昨涨停时 2026-11-10 起涨速榜接口也带，两张表都有
    var PREV_CONCEPT_KEY = 'recent_zt_reason_kpl_no_today';   // 昨概念开关的 key（涨速榜公共样式）
    var PULL_CMP = '_pull_cmp';   // 本机设置里的一次性标记：拉升概念与昨概念都打开、都进快捷开关（11-06 第二版迁移）
    var CONCEPT_FIELDS = ['recent_zt_reason_kpl_with_today', PREV_CONCEPT_KEY, 'pull_concept'];   // 点格子切左栏成分股的几列
    var Pull = function () { return window.IntradayTimelinePull; };
    var Reasons = function () { return window.IntradayTimelineReasons; };
    var COLS_EVENT = 'itl:speed-columns';
    var LEVELS_EVENT = 'itl:stock-levels';   // 个股卡档位变了（timeline_stock_alerts.js 发）

    // 代码列（stock_code，2026-11-16）挨着名字左边、默认收起，同全站个股表。
    // 两张表的默认列设置（2026-11-05 用户两张截图定，复盘 13.12，替换 13.6「再追加」那份）：列序、默认隐藏、默认快捷显示各一份，
    // 不再共用 timeline_table_style.js 的统一默认。列序写列单元（开关 key 或字段名），开关管的几列按样式里的先后展开；
    // 样式里有、这里没写的列（统一概念、层级等不进面板的）挨着名字放，其余排在最后。龙虎榜、盯强原是没开关的普通列，
    // 两张表都做成默认关的开关，「恢复默认」才能回到截图那份。用户本机已存的设置不改（见 seed）。
    var EXTRA_TOGGLES = [{name: '龙虎榜', key: 'itl_lhb', columns: ['龙虎榜']},
                         {name: '盯强', key: 'itl_strong', columns: ['盯强']}];
    var LEGACY_COLS = {itl_lhb: '龙虎榜', itl_strong: 'strong_type'};   // 改成开关之前在隐藏列表里的列名
    var DEFAULTS = {
        // 11-17 利空列（公共样式挂的开关 risk_tags）：盯盘这两张表宽度紧，默认收起、不进快捷开关，位置在异动原因左边
        // 11-10 用户定：涨停时间（今 / 昨一个开关 zt_time_pair）挪到封流比右边，连板（昨 / 今）一个开关，股性默认收起（换开关 key leader_gx_v2）
        // 11-12 用户定：封流比也合成今、昨两个子列（开关 fd_free_ratio_pair，同昨日涨停），默认显示
        // 11-27 换手（free_turnover，全站个股表统一的公共开关）：挨在自流值右边、默认收起、放进快捷开关
        theme: {   // 17/22
            order: ['offset_10_30d', 'itl_lhb', 'offset_10d_rank_history', 'new_dragon', 'rank_2_3d', 'price', 'free_mv', 'free_turnover',
                    'itl_strong', 'recent_zt_reason_kpl_no_today', 'safe_days', 'stock_code', 'name', 'itl_card', 'itl_open', 'pct_chg', 'itl_open_close',
                    'ts_fd_amount', 'fd_free_ratio_pair', 'zt_time_pair', 'prev_lb', 'leader_gx_v2', 'itl_5m', 'risk_tags', 'itl_ai_reason'],
            hidden: ['offset_10_30d', 'itl_lhb', 'offset_10d_rank_history', 'new_dragon', 'rank_2_3d', 'itl_strong', 'itl_open_close', 'leader_gx_v2',
                     'stock_code', 'risk_tags', 'free_turnover'],
            quick: ['offset_10_30d', 'itl_open', 'itl_open_close', 'free_turnover'],
        },
        speed: {   // 19/24，跌速榜同一份；11-06 拉升概念排在昨概念原来的位置，昨概念默认收起；11-10 1m涨额紧跟在 5m额 后面
            // （用户拖过列序的，面板按默认顺序把新列插在它前一列后面，即 5m额 右边，不用另外迁移）
            order: ['offset_10_30d', 'itl_lhb', 'offset_10d_rank_history', 'new_dragon', 'rank_2_3d', 'itl_strong',
                    'price', 'free_mv', 'free_turnover', 'recent_zt_reason_kpl_no_today', 'itl_pull', 'safe_days', 'stock_code', 'name', 'itl_card', 'itl_open', 'pct_chg',
                    'itl_open_close', 'ts_fd_amount', 'fd_free_ratio_pair', 'zt_time_pair', 'prev_lb', 'itl_5m', 'itl_1m',
                    'leader_gx_v2', 'risk_tags', 'itl_ai_reason'],
            hidden: ['offset_10_30d', 'itl_lhb', 'offset_10d_rank_history', 'new_dragon', 'rank_2_3d', 'itl_strong', 'leader_gx_v2', 'stock_code',
                     'risk_tags', 'free_turnover'],
            quick: ['offset_10_30d', 'itl_pull', PREV_CONCEPT_KEY, 'free_turnover'],   // 11-06 用户定：拉升概念、昨概念两列都展示，表头各有快捷开关，方便对比
        },
    };
    // 竞价最后一分钟（2026-11-27 用户定）：同涨速跌速榜，「5分钟」「1分钟」去掉，「9:24~9:25」放在原「1分钟」的位置；
    // 拉升概念在竞价看不出东西：默认收起、不进快捷开关，显示昨概念（同日用户定）
    DEFAULTS.auction = {
        order: DEFAULTS.speed.order.filter(function (k) { return k !== 'itl_5m'; })
            .reduce(function (out, k) { return out.concat(k === 'itl_1m' ? ['itl_auction_turnover', 'itl_auction'] : [k]); }, []),
        hidden: DEFAULTS.speed.hidden.concat(['itl_pull']).filter(function (k) { return k !== PREV_CONCEPT_KEY; }),
        quick: DEFAULTS.speed.quick.filter(function (k) { return k !== 'itl_pull'; }),
    };
    var AUCTION_PULL_OFF = '_pull_off_1127';   // 本机设置里的一次性标记：竞价最后一分钟收起拉升概念、打开昨概念（照搬过涨速榜设置的也改一次）

    /** 开关清单。which 给了（speed / theme）按这张表的默认显隐与快捷；不给是旧设置迁移用的原清单。 */
    function columnToggles(which) {
        var base = window.FilterTableStyles && window.FilterTableStyles.intraday_speed_rank;
        var toggles = ((base && base.columnDisplayLocalToggles) || []).concat(LOCAL_TOGGLES)
            .filter(function (t) {
                // 公共样式也挂了龙虎榜、盯强的默认关开关，这里两张表用自己的 itl_lhb、itl_strong（EXTRA_TOGGLES），不并存
                return DROPPED_TOGGLES.indexOf(t.name) < 0 && t.key !== '龙虎榜' && t.key !== 'strong_type'
                    && (which !== 'theme' || SPEED_ONLY.indexOf(t.key) < 0)
                    && (which !== 'auction' || AUCTION_DROP.indexOf(t.key) < 0);
            });
        if (which === 'auction') toggles = toggles.concat([AUCTION_TURNOVER_TOGGLE, AUCTION_TOGGLE]);
        if (window.FilterTableView && window.FilterTableView.orderColumnToggleEntries) {
            toggles = window.FilterTableView.orderColumnToggleEntries(base, [], toggles).map(function (e) { return e.toggle; });
        }
        var d = DEFAULTS[which];
        if (!d) {
            return toggles.map(function (t) {
                return Object.assign({}, t, {default_quick: false}, QUIET_BY_DEFAULT.indexOf(t.name) >= 0 ? {default_checked: false} : {});
            });
        }
        return toggles.concat(EXTRA_TOGGLES).map(function (t) {
            return Object.assign({}, t, {default_checked: d.hidden.indexOf(t.key) < 0, default_quick: d.quick.indexOf(t.key) >= 0});
        });
    }

    /** 这张表的默认列序（字段名）：按 DEFAULTS.order 的列单元展开，没写到的列挨着名字或排在最后。 */
    function defaultColOrder(which, colOrder, headMap, toggles) {
        var d = DEFAULTS[which];
        var order = (colOrder || []).slice();
        if (!d) return order;
        var head = function (col) { return String((headMap || {})[col] || col).replace(/<[^>]*>/g, '').trim(); };
        var byKey = {};
        toggles.forEach(function (t) {
            byKey[t.key] = order.filter(function (col) { return (t.columns || []).some(function (n) { return n === col || n === head(col); }); });
        });
        var out = [];
        d.order.forEach(function (key) {
            (byKey[key] || (order.indexOf(key) >= 0 ? [key] : [])).forEach(function (col) { if (out.indexOf(col) < 0) out.push(col); });
        });
        var rest = order.filter(function (col) { return out.indexOf(col) < 0; });
        var at = out.indexOf('name');
        ['unified_concept', 'mainline_role', 'theme_tier'].forEach(function (col, i) {   // 昨日角色只在主线题材的核心股表里有
            if (rest.indexOf(col) < 0 || at < 0) return;
            out.splice(i === 0 ? out.indexOf('name') : out.indexOf('name') + 1, 0, col);
            rest.splice(rest.indexOf(col), 1);
        });
        return out.concat(rest);
    }

    function readPrefs(key) {
        var saved = JSON.parse(window.localStorage.getItem(key) || 'null');
        return saved && typeof saved === 'object' ? saved : null;
    }

    function loadColumnPrefs() {
        try {
            var saved = readPrefs(COLS_KEY);
            if (saved) return saved;
            var old = readPrefs(COLS_KEY_OLD[0]);
            var reset = old ? RESET_ONCE : QUIET_BY_DEFAULT;      // 上一版（v3）只回 RESET_ONCE；更老的默认收起的列都回默认
            old = old || readPrefs(COLS_KEY_OLD[1]) || readPrefs(COLS_KEY_OLD[2]) || {};
            columnToggles().filter(function (t) { return reset.indexOf(t.name) >= 0; })
                .forEach(function (t) { delete old[t.key]; });
            delete old.itl_recent_catalyst;          // 近期催化 10-26 换成异动原因，旧设置里这一项作废
            delete old.concept_lib;                  // 细分 10-26 去掉
            return old;
        } catch (e) { return {}; }
    }

    function columnShown(toggle, prefs) {
        var value = prefs[toggle.key];
        return typeof value === 'boolean' ? value : toggle.default_checked !== false;
    }

    // ── 列设置（2026-11-05 第二版，复盘 13.6）：两张表各一份，直接用 A 股个股表的公共适配器 FilterTableColumns ──
    // 「列设置 ▾」打开全站公共面板：勾显隐、勾快捷显示（勾上的在表头上出「列展示」快捷开关）、拖动排序、恢复默认。
    // 涨速榜（跌速榜是同一张换方向，共用）一份，左栏成分股一份；右栏下方的个股快照跟涨速榜那份走（用户没提，维持原来的关系）。
    // 列开关是上面 columnToggles 那几个；没有开关的列（龙虎榜、新龙、2|3 等）在面板里各占一行，同样能开关、能放进快捷开关。
    // 默认列序两张表各一份（DEFAULTS，13.12），用户拖过以后按各表自己存的列序渲染（columnOrder → buildHtml 的 columnOrder）。
    // 存储：<键>_local_toggles（开关显隐）、_hidden_columns_v1、_column_order_v1、_quick_columns_v1；第一次打开从原来那份共用设置
    // （itl-speed-cols-v4）复制开关显隐，用户已经关掉的列不会被重新打开；原「开收差」一个开关管今开与开收差两列，拆成「开」「开收差」，
    // 原开关关着的拆开后两个都关。默认显隐与快捷显示见 DEFAULTS。
    var TABLE_KEYS = {speed: 'itl-speed-columns', theme: 'itl-theme-columns', auction: 'itl-auction-minute-columns'};
    var contexts = {};

    function tableStyle(which) {
        var T = window.IntradayTimelineTableStyle;
        // 面板里区间组、1 分钟组各一行开关（11-12 起「5分钟」「1分钟」），子列名不进面板；竞价最后一分钟换成「9:24~9:25」一组
        return T && T.build ? T.build({interval_pct_chg: '涨'}, '', null, {auctionMinute: which === 'auction'}) : null;
    }

    /**
     * 竞价最后一分钟第一次打开：照搬涨速跌速榜此刻的列设置（开关显隐、隐藏列、列序、快捷开关），列序里「1分钟」换成「9:24~9:25」、
     * 「5分钟」去掉（2026-11-27 用户定「其他列跟涨速跌速榜一样」）。涨速跌速榜也没存过时按 DEFAULTS.auction。
     */
    function seedAuctionFromSpeed(key) {
        var src = TABLE_KEYS.speed;
        var read = function (k) { return JSON.parse(window.localStorage.getItem(k) || 'null'); };
        var toggles = read(src + '_local_toggles');
        if (!toggles || typeof toggles !== 'object') return false;
        var state = {};
        columnToggles('auction').forEach(function (t) {
            state[t.key] = typeof toggles[t.key] === 'boolean' ? toggles[t.key] : t.default_checked !== false;
        });
        window.localStorage.setItem(key + '_local_toggles', JSON.stringify(state));
        var swap = function (list) {
            if (!Array.isArray(list)) return null;
            var out = list.filter(function (k) { return k !== 'itl_5m' || list.indexOf('itl_1m') < 0; })
                .map(function (k) { return k === 'itl_1m' || k === 'itl_5m' ? 'itl_auction' : k; });
            return out.filter(function (k, i) { return out.indexOf(k) === i; });
        };
        [['_hidden_columns_v1', false], ['_column_order_v1', true], ['_quick_columns_v1', false]].forEach(function (item) {
            var list = read(src + item[0]);
            if (!Array.isArray(list)) return;
            list = item[1] ? swap(list) : list.filter(function (k) { return AUCTION_DROP.indexOf(k) < 0; });
            window.localStorage.setItem(key + item[0], JSON.stringify(list));
        });
        auctionPullOff(key);
        return true;
    }

    /** 竞价最后一分钟：拉升概念收起、拿出快捷开关，昨概念打开（2026-11-27 用户定）；每份本机设置只改一次，之后照用户的。 */
    function auctionPullOff(key) {
        var store = key + '_local_toggles';
        var saved = JSON.parse(window.localStorage.getItem(store) || 'null');
        if (!saved || typeof saved !== 'object' || saved[AUCTION_PULL_OFF] === true) return;
        saved.itl_pull = false;
        saved[PREV_CONCEPT_KEY] = true;
        saved[AUCTION_PULL_OFF] = true;
        window.localStorage.setItem(store, JSON.stringify(saved));
        var quickKey = key + '_quick_columns_v1';
        var quick = JSON.parse(window.localStorage.getItem(quickKey) || 'null');
        if (Array.isArray(quick)) window.localStorage.setItem(quickKey, JSON.stringify(quick.filter(function (k) { return k !== 'itl_pull'; })));
    }

    /**
     * 第一次打开：把原来共用的那份开关显隐复制成这张表的初值（原来那份没有的开关按这张表的默认）。已经存过的（用户本机已有这张表的设置）
     * 不改，只给后加的开关补值：龙虎榜、盯强原来是普通列，按它在不在用户的隐藏列表里填，不改变用户现在看到的样子。
     * 例外（2026-11-06 用户定：拉升概念、昨概念两列都要、各自能开关，先并排对比验证）：涨速跌速榜第一次见到 PULL_CMP 标记时，
     * 两列都打开一次、两个开关都放进表头快捷开关（用户已存的快捷列表里补上），用户拖过列序的把拉升概念挪到昨概念右边，之后照用户的设置。
     */
    function seed(key, which) {
        var store = key + '_local_toggles';
        try {
            var saved = JSON.parse(window.localStorage.getItem(store) || 'null');
            if (which === 'auction') {
                if (!(saved && typeof saved === 'object')) {
                    if (seedAuctionFromSpeed(key)) return;
                } else {
                    auctionPullOff(key);
                    saved = JSON.parse(window.localStorage.getItem(store) || 'null');
                }
            }
            if (saved && typeof saved === 'object') {
                var hidden = JSON.parse(window.localStorage.getItem(key + '_hidden_columns_v1') || '[]');
                var added = false;
                Object.keys(LEGACY_COLS).forEach(function (k) {
                    if (typeof saved[k] === 'boolean') return;
                    saved[k] = !(Array.isArray(hidden) && hidden.indexOf(LEGACY_COLS[k]) >= 0);
                    added = true;
                });
                if (which === 'speed' && saved[PULL_CMP] !== true) {
                    saved.itl_pull = true;
                    saved[PREV_CONCEPT_KEY] = true;
                    saved[PULL_CMP] = true;
                    added = true;
                    var quickKey = key + '_quick_columns_v1';
                    var quick = JSON.parse(window.localStorage.getItem(quickKey) || 'null');
                    if (Array.isArray(quick)) {
                        ['itl_pull', PREV_CONCEPT_KEY].forEach(function (k) { if (quick.indexOf(k) < 0) quick.push(k); });
                        window.localStorage.setItem(quickKey, JSON.stringify(quick));
                    }
                    var orderKey = key + '_column_order_v1';
                    var order = JSON.parse(window.localStorage.getItem(orderKey) || 'null');
                    if (Array.isArray(order) && order.indexOf(PREV_CONCEPT_KEY) >= 0) {
                        order = order.filter(function (k) { return k !== 'itl_pull'; });
                        order.splice(order.indexOf(PREV_CONCEPT_KEY) + 1, 0, 'itl_pull');
                        window.localStorage.setItem(orderKey, JSON.stringify(order));
                    }
                }
                if (added) window.localStorage.setItem(store, JSON.stringify(saved));
                return;
            }
            var old = loadColumnPrefs();
            var state = {};
            columnToggles(which).forEach(function (t) {
                var legacy = t.key === 'itl_open' ? old.itl_open_close : old[t.key];
                if (which === 'speed' && (t.key === PREV_CONCEPT_KEY || t.key === 'itl_pull')) legacy = null;   // 两列都按新默认展示
                state[t.key] = typeof legacy === 'boolean' ? legacy : t.default_checked !== false;
            });
            if (which === 'speed') state[PULL_CMP] = true;
            window.localStorage.setItem(store, JSON.stringify(state));
        } catch (e) { /* 存不了：按默认 */ }
    }

    /** 某张表（speed / theme）的列设置上下文；表格样式还没加载时返回 null。 */
    function columnContext(which) {
        if (contexts[which]) return contexts[which];
        var style = tableStyle(which);
        if (!style || !window.FilterTableColumns) return null;
        var key = TABLE_KEYS[which];
        seed(key, which);
        var toggles = columnToggles(which);
        var cols = style.COL_ORDER.filter(function (col) { return (which === 'theme' ? SPEED_ONLY_COLS : THEME_ONLY_COLS).indexOf(col) < 0; });
        contexts[which] = {
            id: 'itl-columns-' + which, filterKey: 'itl_' + which, required: ['name'],
            styleConfig: {storageKey: key, COL_ORDER: defaultColOrder(which, cols, style.HEAD_MAP, toggles), HEAD_MAP: style.HEAD_MAP,
                          columnToggles: [], columnDisplayLocalToggles: toggles},
            onChange: function (info) {
                window.document.dispatchEvent(new window.CustomEvent(COLS_EVENT, {detail: {which: which, reordered: !!(info && info.reordered)}}));
            },
        };
        return contexts[which];
    }

    /** 按这张表的设置显隐 host 里每张表的列（个股快照传 speed，跟涨速榜走）。 */
    function applyColumns(host, which) {
        var ctx = columnContext(which || 'speed');
        if (!host || !ctx || typeof StockTableRenderer === 'undefined') return;
        host.querySelectorAll('table').forEach(function (table) { window.FilterTableColumns.apply(table, ctx); });
    }

    /** 渲染用的列序（buildHtml 的 columnOrder）：用户拖过按他的，没拖过按这张表自己的默认列序（13.12 起两张表各一份）。 */
    function columnOrder(which, cols) {
        var ctx = columnContext(which);
        if (!ctx) return null;
        return window.FilterTableColumns.orderCols(ctx, cols) || window.FilterTableColumns.orderedColumns(ctx);
    }

    /** 表头工具区里的「列设置 ▾ + 列展示快捷开关」；画完表头后要调 bindColumns。 */
    function columnsHtml(which) {
        var ctx = columnContext(which || 'speed');
        return ctx ? window.FilterTableColumns.controlsHtml(ctx) : '';
    }

    function bindColumns(container, which) {
        var ctx = columnContext(which || 'speed');
        if (ctx && container) window.FilterTableColumns.bind(container, ctx);
    }

    /**
     * 最左边的序号列（2026-11-05 复盘 13.8）：同 FilterTableView 的 showRowNumber——表头「#」灰字，值是显示顺序的行号，
     * 跟当前排序走（点表头重画时重算）；不进列设置、始终最左，按两位数收紧列宽。涨速榜（含跌速榜）与成分股用。
     */
    function rowNumberCols() {
        return [{header: '#', cell: function (row, index) { return index + 1; },
                 thStyle: 'color:#888;width:1%;padding-left:2px;padding-right:2px;',
                 tdStyle: 'color:#888;width:1%;padding-left:2px;padding-right:2px;'}];
    }

    /** 这张表的列设置变了：reordered 时整表重画（列序在渲染时生效），否则只按新设置显隐。 */
    function onColumns(which, event, repaint, host) {
        var detail = (event && event.detail) || {};
        if (detail.which && detail.which !== which) return;
        if (detail.reordered) repaint();
        else applyColumns(host, which);
    }

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
        });
    }

    function loadPrefs() {
        var prefs = {windowMinutes: 5, direction: 'up', limit: 20};
        try {
            var saved = JSON.parse(window.localStorage.getItem(STORE_KEY) || '{}');
            if (saved.windowMinutes === 1 || saved.windowMinutes === 5) prefs.windowMinutes = saved.windowMinutes;
            if (saved.direction === 'up' || saved.direction === 'down') prefs.direction = saved.direction;
            if (LIMITS.indexOf(saved.limit) >= 0) prefs.limit = saved.limit;
        } catch (e) { /* 读不到本机存储就用默认 */ }
        return prefs;
    }

    /** 不晚于 t 的最近节点；points 升序。没有返回 null。 */
    function snapPoint(points, t) {
        var best = null;
        (points || []).forEach(function (p) { if (p <= t) best = p; });
        return best;
    }

    class SpeedBoard {
        constructor(host, opts) {
            this.host = host;
            this.opts = opts || {};
            this.marks = null;          // 淡底标出的股（代码数字主体的集合）；null 不标
            this.prefs = loadPrefs();
            this.tradeDate = null;
            this.mode = 'realtime';     // realtime / replay
            this.point = null;          // 演练时请求的节点
            this.asOf = null;           // 演练游标（可能落在没有节点的分钟上）
            this.live = false;          // 当天且不在演练：允许轮询
            this.active = false;        // Tab 在前台
            this.payload = null;
            this.lastStamp = null;      // 上一张榜的交易日与分钟：切方向、换窗口重取时标题照写，不退成「--:--」
            this.points = [];
            this.pointsKey = null;
            this.seq = 0;
            this.loading = false;
            this.renderer = null;
            this.cache = new Map();
            this.debug = {};
            // 上次成功取数 + 对齐定时器（S3 规则 2）：身份 = 请求地址（交易日、窗口、方向、演练节点都在里面）
            this.fresh = window.QPPanelFreshness.create({periodMs: REFRESH_MS, marketHours: 'cn', identity: () => this._url()});
            // 表头是固定骨架（2026-11-10）：标题、说明问号、时刻、工具区各一格，轮询重画只换文字和工具区，
            // 问号按钮不被替换，说明框开着时不会被 5 秒一次的重画关掉
            this.host.innerHTML = '<div class="itl-speed__head"><span class="itl-speed__title"></span>'
                + '<button type="button" class="qp-help-toggle" data-qp-help="' + HELP_KEY + '" data-qp-help-width="640"'
                + ' data-qp-help-placement="below" aria-label="查看涨速榜各列与个股卡档位说明">?</button>'
                + '<span class="itl-speed__state"></span><span class="itl-speed__tools"></span></div><div class="itl-speed__table"></div>';
            if (window.HelpPopover && window.HelpPopover.bind) {
                var help = {};
                help[HELP_KEY] = HELP_HTML;
                window.HelpPopover.bind(this.host.querySelector('.itl-speed__head'), {htmlByKey: help});
            }
            this.host.addEventListener('click', (event) => this._onClick(event));
            this._onColumns = (event) => {
                if (!this.host.isConnected) return;
                onColumns('speed', event, () => this._paintTable(), this.host.querySelector('.itl-speed__table'));
            };
            window.document.addEventListener(COLS_EVENT, this._onColumns);
            // 潜在补涨的判定到了（或更新了）：把名字旁的「补」标记画上
            this._onCatchUp = () => { if (this.host.isConnected && this.payload) this._paintTable(); };
            window.document.addEventListener('itl:catch-up', this._onCatchUp);
            // 异动原因到了（或更新了）：重画；原因小框开着就等下一次
            this._onReasons = (event) => {
                var p = this.payload;
                if (!this.host.isConnected || !p || (event.detail && event.detail.tradeDate !== p.trade_date)) return;
                if (Reasons() && Reasons().popOpen(this.host)) return;
                this._paintTable();
            };
            if (Reasons()) window.document.addEventListener(Reasons().EVENT, this._onReasons);
            // 个股卡档位变了（11-06「个股卡」列）：同异动原因，重画；原因小框开着就等下一次
            this._onLevels = () => {
                if (!this.host.isConnected || !this.payload || (Reasons() && Reasons().popOpen(this.host))) return;
                this._paintTable();
            };
            window.document.addEventListener(LEVELS_EVENT, this._onLevels);
            // 拉升概念的底稿或变化表到了 / 变了：同异动原因，重画；原因小框开着就等下一次
            this._onPull = (event) => {
                var p = this.payload;
                if (!this.host.isConnected || !p || (event.detail && event.detail.tradeDate !== p.trade_date)) return;
                if (Reasons() && Reasons().popOpen(this.host)) return;
                this._paintTable();
            };
            if (Pull()) window.document.addEventListener(Pull().EVENT, this._onPull);
            this.overlay = this._registerOverlay();   // 实时行情叠加器（2026-11-26 盯盘表格实时性步骤 8）
            this.host.addEventListener('change', (event) => {
                if (!event.target.matches('[data-itl-speed-limit]')) return;
                this.prefs.limit = Number(event.target.value) || 20;
                this._savePrefs();
                this._paintTable();
            });
            this._paintHead();
        }

        /** 跟随某个交易日：live = 当天且不在演练（实时轮询），否则取那天最后一个节点。 */
        follow(tradeDate, live) {
            var changed = tradeDate !== this.tradeDate || this.mode !== 'realtime';
            this.tradeDate = tradeDate;
            this.mode = 'realtime';
            this.point = null;
            this.asOf = null;
            this.live = !!live;
            if (changed || !this.payload) this._load();
            this._syncTimer();
        }

        /** 取某一分钟的涨速榜：演练的游标那一刻，或手动选中的那一分钟（word 是表头上的说法：演练 / 回看）。 */
        seek(tradeDate, asOf, word) {
            this.tradeDate = tradeDate;
            this.mode = 'replay';
            this.word = word || '演练';
            this.asOf = asOf;
            this.live = false;
            this._syncTimer();
            var key = this._pointsKey();
            var point = key === this.pointsKey && this.points.length ? snapPoint(this.points, asOf) : asOf;
            if (point === null) { this._paintEmpty('开盘后才有涨速榜'); return; }
            if (point === this.point && this.payload) { this._paintHead(); return; }
            this.point = point;
            this._load();
        }

        /**
         * 右栏切到成分股或别的小 Tab、或大 Tab 切走时 active 为假：既不轮询也不取数。
         * 重新露出来：藏着期间换过交易日或时点（_stale）立即取；跟实时时按 S3 规则 2，不到门槛直接显示、超过立即取（_syncTimer 里 arm 判断）。
         */
        setActive(active) {
            this.active = !!active;
            if (this.active && this._stale) this._load();
            this._syncTimer();
        }

        destroy() {
            if (this.overlay) this.overlay.dispose();
            this.overlay = null;
            window.document.removeEventListener('itl:catch-up', this._onCatchUp);
            window.document.removeEventListener(COLS_EVENT, this._onColumns);
            if (Reasons()) window.document.removeEventListener(Reasons().EVENT, this._onReasons);
            window.document.removeEventListener(LEVELS_EVENT, this._onLevels);
            if (Pull()) window.document.removeEventListener(Pull().EVENT, this._onPull);
            this.seq += 1;
            this.active = false;
            this._syncTimer();
            if (this.renderer && this.renderer.destroy) this.renderer.destroy();
            this.renderer = null;
            this.cache.clear();
        }

        _pointsKey() {
            return [this.tradeDate, this.prefs.windowMinutes, this.prefs.direction].join('|');
        }

        _savePrefs() {
            try { window.localStorage.setItem(STORE_KEY, JSON.stringify(this.prefs)); } catch (e) { /* 只影响下次打开 */ }
        }

        _onClick(event) {
            var dirBtn = event.target.closest('[data-itl-speed-dir]');
            if (dirBtn) {
                this.setDirection(dirBtn.getAttribute('data-itl-speed-dir'));
                return;
            }
            var win = event.target.closest('[data-itl-speed-window]');
            if (!win) return;
            this.prefs.windowMinutes = Number(win.getAttribute('data-itl-speed-window')) === 1 ? 1 : 5;
            this._reload();
        }

        /** 方向（up 涨速 / down 跌速）：右栏「涨速榜」「跌速榜」两个小 Tab 切换时宿主调；没变不重取。 */
        setDirection(direction) {
            var dir = direction === 'down' ? 'down' : 'up';
            if (dir === this.prefs.direction) return;
            this.prefs.direction = dir;
            this._reload();
            if (this.opts.onDirection) this.opts.onDirection(dir);
        }

        /** 淡底标出这几只股（宿主点了方向一行时给它的异动股；null 或空数组不标）。只改行的类，不重画表。 */
        setMarks(codes) {
            var list = (codes || []).map(function (c) { return String(c || '').split('.').pop(); }).filter(Boolean);
            this.marks = list.length ? new Set(list) : null;
            this._applyMarks();
        }

        /** 两种淡底：点了方向一行的（is-dir-mark，橙），刚被播报点到的（is-said-mark，浅黄，60 秒，timeline_pull.js 的 namedAt）。 */
        _applyMarks() {
            var marks = this.marks;
            var host = this.host.querySelector('.itl-speed__table');
            if (!host) return;
            var said = Pull() && this.payload ? Pull().namedAt(this._at(), this.prefs.direction) : null;
            Array.prototype.forEach.call(host.querySelectorAll('tr[data-code]'), function (tr) {
                var code = String(tr.getAttribute('data-code') || '').split('.').pop();
                tr.classList.toggle('is-dir-mark', !!(marks && code && marks.has(code)));
                tr.classList.toggle('is-said-mark', !!(said && code && said.has(code)));
            });
        }

        /** 换了窗口或方向：存本机，按现在的时钟重取（演练 / 回看重新对齐节点）。旧方向的表先换成「加载中」，免得涨跌两张表看混。 */
        _reload() {
            this._savePrefs();
            this.payload = null;
            var host = this.host.querySelector('.itl-speed__table');
            if (this.renderer && this.renderer.destroy) this.renderer.destroy();
            this.renderer = null;
            // 加载期间锁住整块宽度（11-05 用户定）：表格换成一行「加载中」时块会变窄，标题行的按钮跟着左右漂
            var width = this.host.offsetWidth;
            if (width) this.host.style.minWidth = width + 'px';
            if (host) host.innerHTML = '<div class="itl-empty">加载中…</div>';
            if (this.mode === 'replay') {
                this.point = null;
                this.seek(this.tradeDate, this.asOf, this.word);
            } else {
                this._load();
            }
            this._paintHead();
        }

        /** 实时且看得见时轮询：第一轮排在「上次取数 + 5 秒」，不新鲜立刻来一轮；后台标签页跳过（qp_panel_freshness.js）。 */
        _syncTimer() {
            if (this.overlay) this.overlay.setActive(this.active && this.live && this.mode === 'realtime');
            if (!this.active || !this.live || this.mode !== 'realtime') { this.fresh.disarm(); return; }
            this.fresh.arm(() => { if (!this.loading) this._load(); });
        }

        /**
         * 实时行情叠加器（2026-11-26 盯盘表格实时性步骤 8，stock_filter/qp_quote_overlay.js）：跟实时时在两次取榜之间约 3 秒换一次
         * 现价、涨幅、涨停、封单、今连、区间涨跌等数字（只换变了的格子；鼠标停在表上或原因小框开着时暂缓）；行情层报涨速榜实时节点换了
         * 就立即重取榜单（名单也约 3 秒）。演练、回看、历史日不活跃。
         */
        _registerOverlay() {
            var O = window.QPQuoteOverlay;
            if (!O) return null;
            return O.register({
                table: 'speed',
                codes: () => (this.paintedRows || []).map((row) => row && row.code).filter(Boolean),
                repaint: () => { if (this.payload) this._paintTable(true); },
                hoverEl: () => this.host,
                isBusy: () => !!(Reasons() && Reasons().popOpen(this.host)),
                onSpeed: () => { if (this.live && this.mode === 'realtime' && !this.loading) this._load(); },
            });
        }

        /** 叠行情的字段对照：区间三列取这一窗口（5 分钟榜取 5 分钟、1 分钟榜取 1 分钟），5 分钟榜的「1分钟」列照常。 */
        _overlayFields() {
            return this.prefs.windowMinutes === 1
                ? {pct_chg_1m: 'interval_pct_chg', amount_1m: 'interval_turnover', pct_chg_5m: null, amount_5m: null}
                : {pct_chg_5m: 'interval_pct_chg', amount_5m: 'interval_turnover'};
        }

        _url() {
            var params = new URLSearchParams({
                trade_date: this.tradeDate || '实时', window_minutes: String(this.prefs.windowMinutes),
                mode: this.mode, direction: this.prefs.direction,
            });
            if (this.mode === 'replay' && this.point) params.set('minute_point', this.point);
            return API_URL + '?' + params.toString();
        }

        async _load() {
            if (!this.tradeDate) return;
            // 看不见（如回看某一分钟时被题材成分股表顶替）不取，记下来等露出来再取（10-15 用户定）
            if (!this.active) { this._stale = true; return; }
            this._stale = false;
            var seq = ++this.seq;
            var url = this._url();
            var token = this.fresh.begin();
            var started = performance.now();
            this.loading = true;
            var payload;
            try {
                payload = await window.QP.fetchJson(url, {etag: this.cache.has(url), metrics: true, silent403: true});
            } catch (error) {
                this.fresh.done(token, false);
                if (seq === this.seq) {
                    this.loading = false;
                    this._paintEmpty('取涨速榜失败：' + (error && error.message || error));
                }
                return;
            }
            if (seq !== this.seq) return;
            this.loading = false;
            var notModified = payload === window.QP.NOT_MODIFIED;
            if (notModified) payload = this.cache.get(url);
            this.fresh.done(token, !!payload);
            if (!payload) return;
            if (!notModified) {
                this.cache.set(url, payload);
                if (this.cache.size > CACHE_MAX) this.cache.delete(this.cache.keys().next().value);
            }
            var points = payload.available_points || [];
            if (points.length) { this.points = points; this.pointsKey = this._pointsKey(); }
            // 演练游标落在没有节点的分钟上：换成不晚于它的最近节点再取一次
            if (this.mode === 'replay' && this.asOf && points.length && points.indexOf(this.point) < 0) {
                var snapped = snapPoint(points, this.asOf);
                if (snapped === null) { this._paintEmpty('开盘后才有涨速榜'); return; }
                if (snapped !== this.point) { this.point = snapped; this._load(); return; }
            }
            this.payload = payload;
            this.lastStamp = {trade_date: payload.trade_date, minute_point: payload.minute_point,
                              stale: payload.stale, is_closed: payload.is_closed};
            this.debug = {apiMs: payload._api_ms != null ? payload._api_ms : Math.round(performance.now() - started),
                          payloadKb: payload._payload_kb, url: url, notModified: notModified};
            if (notModified && Reasons() && Reasons().popOpen(this.host)) return;   // 榜没变、原因小框开着：不重画
            this._paintTable();
            // 拿到的是上一版（result_stale）：约 1 秒后补取一次，不等下一轮
            if (!notModified && payload.result_stale && this.live && this.mode === 'realtime') {
                window.setTimeout(() => { if (this.active && this.live && !this.loading) this._load(); }, 1000);
            }
            // 上屏回执（2026-11-26 盯盘表格实时性步骤 4）：当天实时的新榜画上屏记一条（304 不记），数据时刻取实时节点截到的那一刻
            var RR = window.IntradayTimelineReceipt;
            var receiptKey = this.prefs.direction === 'down' ? 'speed_down' : 'speed_up';
            if (RR && !notModified && this.live && this.mode === 'realtime') {
                RR.full(receiptKey, 'speed:' + receiptKey + ':' + this.prefs.windowMinutes, payload.window_end, payload.trade_date, this.paintedRows || []);
            } else if (RR && !this.live) {
                RR.reset('speed:' + receiptKey + ':' + this.prefs.windowMinutes);
            }
        }

        _stateText() {
            var p = this.payload || this.lastStamp;
            // 时分前面带日期，日期取接口回来的那一天（10-12 用户：数据刷新不及时时分不清榜是不是当天的）
            var day = String((p && p.trade_date) || '').slice(5, 10);
            var point = (day ? day + ' ' : '') + (String((p && p.minute_point) || this.point || '').slice(0, 5) || '--:--');
            if (this.mode === 'replay') return (this.word || '演练') + ' ' + point;
            if (!this.live) return '收盘 ' + point;
            return (p && (p.stale || p.is_closed) ? '最近闭合 ' : '实时 ') + point;
        }

        _paintHead() {
            if (!this._holdHeadKey) this._holdHeadKey = {};
            if (window.QPRefreshHold && QPRefreshHold.defer(this.host, () => this._paintHead(), this._holdHeadKey)) return;
            var head = this.host.querySelector('.itl-speed__head');
            if (!head) return;
            var group = function (label, attr, items) {
                if (window.SelectionControls && window.SelectionControls.buildGroup) {
                    return window.SelectionControls.buildGroup({kind: 'single', label: label, dataAttribute: attr, items: items});
                }
                return items.map(function (it) {
                    return '<button type="button" class="itl-size__btn' + (it.selected ? ' selected' : '') + '" ' + attr
                        + '="' + esc(it.value) + '">' + esc(it.label) + '</button>';
                }).join('');
            };
            var pr = this.prefs;
            // 标题字色跟方向（2026-11-05 用户定：涨速红、跌速深绿，设计体系涨红跌绿，同 Python 表头 RED_HEAVY / GREEN_HEAVY），任何方式切方向都跟着重画
            var dirColor = window.QP && window.QP.c ? window.QP.c(pr.direction === 'down' ? 'GREEN_HEAVY' : 'RED_HEAVY') : '';
            var title = head.querySelector('.itl-speed__title');
            title.textContent = pr.windowMinutes + '分钟' + (pr.direction === 'down' ? '跌速' : '涨速') + '榜';
            if (dirColor) title.setAttribute('style', 'color:' + dirColor);
            else title.removeAttribute('style');
            head.querySelector('.itl-speed__state').textContent = this._stateText();
            head.querySelector('.itl-speed__tools').innerHTML = ''
                // 方向切换（11-05 用户定：同成分股「纯净版 / 开盘啦全量」那种小 Tab，选中涨速红、跌速绿；公共卡片 Tab 的涨跌变体）
                + '<span class="qp-card-tabs itl-speed__dir" role="group" aria-label="涨速 / 跌速">'
                + [['up', '涨速'], ['down', '跌速']].map(function (d) {
                    var on = (pr.direction === 'down') === (d[0] === 'down');
                    return '<button type="button" class="qp-card-tab qp-card-tab--' + d[0] + (on ? ' on' : '') + '" aria-pressed="' + on + '"'
                        + ' data-itl-speed-dir="' + d[0] + '">' + d[1] + '</button>';
                }).join('') + '</span>'
                + group('区间', 'data-itl-speed-window', [
                    {label: '1分钟', value: '1', selected: pr.windowMinutes === 1},
                    {label: '5分钟', value: '5', selected: pr.windowMinutes === 5}])
                + '<label class="itl-speed__limit">前<select data-itl-speed-limit>'
                + LIMITS.map(function (n) { return '<option value="' + n + '"' + (n === pr.limit ? ' selected' : '') + '>' + n + '</option>'; }).join('')
                + '</select>名</label>'
                + columnsHtml('speed')
                + (window.DebugPopover ? window.DebugPopover.iconHtml({}) : '')
                + (this.opts.headExtra ? this.opts.headExtra() : '');   // 宿主的尺寸齿轮（11-06 方向卡片列去掉后挂在这里）
            bindColumns(head, 'speed');
            if (this.opts.onHead) this.opts.onHead(head);
        }

        _paintEmpty(message) {
            this.payload = null;
            this.host.style.minWidth = '';
            this._paintHead();
            if (this.renderer && this.renderer.destroy) this.renderer.destroy();
            this.renderer = null;
            this.host.querySelector('.itl-speed__table').innerHTML = '<div class="itl-empty">' + esc(message) + '</div>';
        }

        /** 潜在补涨标记截到哪一分钟：回看 / 演练 / 历史日按榜所在的分钟截断，实时不截。 */
        _at() {
            var payload = this.payload || {};
            return {tradeDate: payload.trade_date, minute: this.mode === 'replay' || !this.live ? payload.minute_point : ''};
        }

        _style() {
            var word = this.prefs.direction === 'down' ? '跌' : '涨';
            var payload = this.payload || {};
            var at = this._at();
            if (window.IntradayTimelineCatchUp && payload.trade_date) window.IntradayTimelineCatchUp.ensure(payload.trade_date);
            return window.IntradayTimelineTableStyle.build({
                interval_pct_chg: word,
                pull_concept: this.prefs.direction === 'down' ? '打压概念' : '拉升概念',
            }, 'intraday-timeline-speed', at, {windowMinutes: this.prefs.windowMinutes});
        }

        _paintTable(quotePatch) {
            // 用户正展开着「前 N 名」下拉或问号说明：整表重画先让路，收起后补画（utils/qp_refresh_hold.js）；只换数字的行情叠加照常
            if (!quotePatch && window.QPRefreshHold && QPRefreshHold.defer(this.host, () => this._paintTable())) return;
            var payload = this.payload;
            if (!quotePatch) this._paintHead();
            if (!payload) return;
            var host = this.host.querySelector('.itl-speed__table');
            var style = this._style();
            if (!style || typeof StockTableRenderer === 'undefined') {
                host.innerHTML = '<div class="itl-empty">表格组件未就绪</div>';
                return;
            }
            var started = performance.now();
            // ST 股不列（10-14 晚用户定：太影响看盘）；和整体情绪的涨速榜同一份数据，只在这里滤掉
            var rows = (payload.rows || []).filter(function (r) { return !/ST/i.test(String(r.name || '')); }).slice(0, this.prefs.limit);
            this.paintedRows = rows;   // 上屏回执按画出来的这些行比新进表
            if (this.overlay && this.overlay.isActive()) {   // 渲染前先合并行情层的新数字（比这张榜新的才叠）
                var RT = window.IntradayTimelineReceipt;
                rows = this.overlay.merge(rows, RT ? RT.toMs(payload.window_end, payload.trade_date) : null, this._overlayFields());
            }
            var data = {cols: payload.cols || [], rows: rows, row_count: rows.length, trade_date: payload.trade_date};
            // 统一概念不在盘中盯盘的三张表里显示（2026-10-25 用户定，方案 5.1）；补上异动原因（10-26 拉升方向；
            // 11-06 用户定跌速榜也补：不为跌速另外问模型，只显示游标前最近一次问过的那句，没有就用开盘前底稿，看它炒的是什么细分）
            var R = Reasons();
            if (R && payload.trade_date) {
                R.ensure(payload.trade_date, this.live && this.mode === 'realtime');
                data = R.withColumn(data, this._at());
                rows = data.rows;
            }
            var SA = window.IntradayTimelineStockAlerts;   // 「个股卡」列（11-06）：涨速、跌速都补
            if (SA && SA.withLevels) {
                data = SA.withLevels(data);
                rows = data.rows;
            }
            var P = Pull();   // 「拉升概念 / 打压概念」列（11-06）：涨速查拉升那张变化表，跌速查打压那张
            if (P && payload.trade_date) {
                P.ensure(payload.trade_date);
                data = P.withColumn(data, this._at(), this.prefs.direction);
                rows = data.rows;
            }
            if (this.renderer && this.renderer.destroy) this.renderer.destroy();
            this.renderer = new StockTableRenderer(style);
            var replayPoint = this.mode === 'replay' ? this.point : null;
            // 演练时这张榜是某一分钟的：点个股打开详情，分时图上用箭头标出这一分钟（公共个股弹窗认 data-anchored-minute）
            if (replayPoint) host.setAttribute('data-anchored-minute', String(replayPoint).slice(0, 5));
            else host.removeAttribute('data-anchored-minute');
            var patchOnce = !!quotePatch;   // 只有这一次（新行情）只换格子；之后点表头排序整块重画
            var paint = () => {
                var html = this.renderer.buildHtml(data, this.renderer.getSort(),
                    {emptyMessage: payload.empty_reason || '该时点无达到阈值的标的', columnOrder: columnOrder('speed', data.cols),
                     prependCols: rowNumberCols()});
                if (typeof StockTableRenderer.commitHtml === 'function') StockTableRenderer.commitHtml(host, html, {patch: patchOnce});
                else host.innerHTML = html;
                patchOnce = false;
                applyColumns(host, 'speed');
                this._applyMarks();
                if (R) R.bind(host);
                // 今 / 昨概念、拉升概念可点：左栏列它的成分股（Tab 壳处理）
                if (window.TableUtils && TableUtils.markPrevConceptCells) TableUtils.markPrevConceptCells(host, rows, CONCEPT_FIELDS, (window.IntradayTimelineDirections || {}).conceptTitle);
                if (host.querySelector('[data-bid-catalyst-code]') && window.BiddingV2Panel
                        && typeof BiddingV2Panel.bindCatalystEvents === 'function') {
                    // 演练时详情同样截到这一分钟，否则会点出盘后才有的消息
                    BiddingV2Panel.bindCatalystEvents(host, rows, payload.trade_date, null,
                                                      {source: 'recent', replayPoint: replayPoint});
                }
            };
            paint();
            this.host.style.minWidth = '';
            this.renderer.bindSortEvents(host, paint);
            if (window.DebugPopover && window.DebugPopover.attach) {
                window.DebugPopover.attach(this.host, {
                    api_ms: this.debug.apiMs, payload_kb: this.debug.payloadKb, render_ms: performance.now() - started,
                    chart_meta: payload._meta, url: this.debug.url, req_changed_false: this.debug.notModified,
                    refresh_source: this.mode === 'replay' ? '演练' : (this.live ? '轮询' : '历史日'),
                });
            }
        }
    }

    // 表头「?」（2026-11-10 用户定：个股卡的重点 / 值得看 / 观察怎么判，讲个大概）。口径以盘中解析 config 的个股实时监测一节、
    // L3 pull_concept 与 QP_SU.turnoverAmount / turnoverRatio 为准，那边改了门槛这里跟着改
    var HELP_KEY = 'itl-speed-help';
    var HELP_HTML = '<div class="qp-help-title">涨速榜各列怎么看</div>'
        + '<div class="qp-help-intro">按 1 分钟或 5 分钟涨幅排。</div>'
        + '<div class="qp-help-list">'
        + '<div class="qp-help-item"><span class="qp-help-key">个股卡</span><span class="qp-help-desc">这只股值得关注的程度：强烈、重点、值得看、观察。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">哪些股出卡</span><span class="qp-help-desc">近期涨停过又在拉的、冷门小盘突然爆量的、方向里第一个冲的，还有一分钟急拉放量的。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">怎么打分</span><span class="qp-help-desc">板块前排、昨日涨停、主线成员这些加分，盘子太大减分。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">怎么定档</span><span class="qp-help-desc">急拉达标或有龙头身份的直接重点关注，其余按分数分值得看和观察。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">硬标准急拉</span><span class="qp-help-desc">一分钟急拉放量就算重点关注，回测之后一半左右能上板。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">小 Tab 上方那两行</span><span class="qp-help-desc">上一行涨、下一行跌，数的是上一分钟收完时全市场涨跌过线的股，不止榜上这些；色块是各自的主要方向（按拉升、打压概念归），点哪一行切到涨速或跌速榜。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">拉升概念</span><span class="qp-help-desc">这只股此刻算在哪个方向拉，被播报点到或榜上同方向扎堆时会改过去。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">5分钟：涨 / 额 / 占流</span><span class="qp-help-desc">这 5 分钟涨了多少、成交多少、占流通盘多少，额过 1 亿橙底、占流过 2% 蓝底。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">1分钟：涨 / 额 / 占流</span><span class="qp-help-desc">同一分钟的 1 分钟涨幅和成交，只有一分钟涨跌过 1% 的才有值。</span></div>'
        + '</div>';

    return {SpeedBoard: SpeedBoard, snapPoint: snapPoint, applyColumns: applyColumns, columnsHtml: columnsHtml, bindColumns: bindColumns,
            columnOrder: columnOrder, columnContext: columnContext, onColumns: onColumns, rowNumberCols: rowNumberCols, COLUMNS_EVENT: COLS_EVENT};
})();
