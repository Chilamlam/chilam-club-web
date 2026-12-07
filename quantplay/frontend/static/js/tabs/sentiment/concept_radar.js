// 概念雷达 — 完整渲染模块（从 tab_sentiment.js 提取）
// 遵循架构铁律 3（God 文件必拆）+ 铁律 4（公共逻辑复用）
// tab_sentiment.js 只负责传数据 + 回调，渲染/状态/事件全部在本模块内闭环
//
// 用法：
//   window.ConceptRadar.render(container, data, {
//       onConceptClick: function(concept) { ... },
//       onSelectRadarL2: function(code, name, parentCode) { ... },
//       onRowClick: function(code, name) { ... },
//   });
window.ConceptRadar = (function () {
    'use strict';

    function createInstance() {

    // ====== 内部状态（持久化到 localStorage） ======
    var _state = {
        sort: null,      // { col, dir } | null
        topN: 30,        // 30 | 50（2026-10-15 用户定：去掉 100，最多看前 50）
        mode: 'l1',      // 'l1' 只看L1 | 'tree_l1' L1树（2026-10-14 用户定：只留这两种）
    };
    var _data = null;
    var _callbacks = {};
    var _container = null;
    var _lastRefreshTime = null;  // 上次刷新时刻（前端本地时间戳），算刷新间隔用
    // 走查0703：雷达剥离独立接口 /api/concept_radar（挂 ETag）后，取数收口到本模块
    var _fetchLastUrl = null;     // 上次成功取数的完整 URL（ETag 重验资格判据）
    var _fetchLastPayload = null; // 上次全量 payload 缓存（304 时复用）
    var _lastDataFp = null;       // 数据指纹：数据未变时跳过重渲染，减少闪动
    var _opts = null;             // 上次 render 传入的 opts（供 _rerender 保持 namespace/title 等不变）

    // localStorage keys（namespace 隔离：雷达默认 'sentiment-'，反查 tab 用 'sc-' 互不污染）
    // _ns 由 render() 入参 opts.storageNamespace 注入（默认 '' → 退化为 'sentiment-' 等价原值，雷达行为零变化）
    var _ns = 'sentiment-';
    function SORT_KEY() { return _ns + 'radar-sort'; }
    function TOPN_KEY() { return _ns + 'radar-topn'; }
    function MODE_KEY() { return _ns + 'radar-level-mode'; }

    // 可排序列（文件级常量，单一真相源）
    var RADAR_SORTABLE = {
        stock_cnt: 'desc', zt_cnt: 'desc', dt_cnt: 'desc',
        stretch_cnt: 'desc', stretch_pct: 'desc', strong_cnt: 'desc',
        short_earn_pos: 'desc', short_earn_neg: 'asc', kpl_strength: 'desc', kpl_main_inflow: 'desc',
        // 强度变化、净流入变化（2026-10-15）：先从大到小（涨得多 / 流入多的在前），再点从小到大，第三下取消
        kpl_strength_chg_15m: 'desc', kpl_strength_chg_day: 'desc',
        kpl_inflow_chg_15m: 'desc', kpl_inflow_chg_day: 'desc',
    };

    // 有效模式 + 旧值迁移
    var VALID_MODES = ['l1', 'tree_l1'];   // 本机存的旧模式（只看L2、全部等）一律回到只看L1

    // ====== 初始化：从 localStorage 恢复状态 ======
    function _loadState() {
        // namespace 切换时先回到默认值，避免目标 namespace 没有存储项时继承上一个面板的排序。
        _state.sort = null;
        _state.topN = 30;
        _state.mode = 'l1';
        try {
            var savedSort = JSON.parse(localStorage.getItem(SORT_KEY()));
            if (savedSort && savedSort.col && RADAR_SORTABLE.hasOwnProperty(savedSort.col)
                    && (savedSort.dir === 'asc' || savedSort.dir === 'desc')) {
                _state.sort = savedSort;
            }
        } catch (_) {}
        var savedTopN = parseInt(localStorage.getItem(TOPN_KEY()));
        if (savedTopN === 30 || savedTopN === 50 || savedTopN >= 500) _state.topN = savedTopN;
        else if (savedTopN === 100) _state.topN = 50;   // 本机存过已删除的 100 档，回到最多的 50
        var savedMode = localStorage.getItem(MODE_KEY());
        _state.mode = (VALID_MODES.indexOf(savedMode) >= 0) ? savedMode : 'l1';
    }
    _loadState();

    // ====== 工具函数 ======
    var num = function (v) { return (v == null || v === '' || isNaN(+v)) ? null : +v; };
    // 家数类列：没有行情（如开盘前只有概念静态信息）时留空，不显示 0
    var countText = function (v) { var n = num(v); return n == null ? '' : n; };
    var palette = function (name, fallback) {
        return window.QP && typeof window.QP.c === 'function' ? window.QP.c(name) : fallback;
    };

    // 帮助内容只在这里维护；触发器和定位交给全站 HelpPopover，避免每个
    // 业务面板再复制一套问号皮肤、absolute 坐标和外部点击监听。
    var HELP_KEYS = {
        metrics: 'concept-radar-metrics',
        level: 'concept-radar-level',
    };

    function _helpItem(key, desc) {
        return '<div class="qp-help-item"><span class="qp-help-key">' + key
            + '</span><span class="qp-help-desc">' + desc + '</span></div>';
    }

    function _metricsHelpHtml() {
        return '<div class="qp-help-title">📊 概念雷达怎么看</div>'
            + '<div class="qp-help-intro">先看题材强度、拉升占比和强势家数，点一行看成分股。</div>'
            + '<div class="qp-help-list">'
            + _helpItem('概念层级', 'L1 是一级概念，L2 是二级概念，括号里是成分股数。')
            + _helpItem('拉升家数', '今天涨 7% 以上或涨停的有几只，越多说明参与越广。')
            + _helpItem('拉升占比', '拉升的占整个概念的比例，高说明不是只有一两只在动。')
            + _helpItem('强势家数', '走势强的成分股有几只。')
            + _helpItem('题材强度', '开盘啦给的题材热度，越红越紫越热。')
            + _helpItem('主力净流入', '主力资金净买了多少，红进绿出。')
            + _helpItem('15分变化 / 全天变化', '强度和资金比 15 分钟前、比开盘时变了多少。')
            + _helpItem('短线赚钱 / 亏钱效应', '这个题材的短线股一天半里赚钱和亏钱各多少。')
            + '</div>';
    }

    function _levelHelpHtml() {
        return '<div class="qp-help-title">🌳 两种层级模式</div>'
            + '<div class="qp-help-list">'
            + _helpItem('只看 L1', '只看一级大类，快速看全貌。')
            + _helpItem('L1 树', '把二级概念挂在一级下面展开，看清谁属于谁。')
            + '</div>';
    }


    function computeLeaves(rows) {
        var l1HasKids = {};
        rows.forEach(function (r) { if (r.level !== 'L1' && r.parent_code) l1HasKids[r.parent_code] = true; });
        return rows.filter(function (r) { return (r.level !== 'L1') || !l1HasKids[r.concept_code]; });
    }

    // 开盘啦题材强度档位色（同整体情绪页概念列表：≥20000 紫、≥10000 红、≥5000 橙、≥2000 黄、其余灰）
    function kplStrengthColor(v) {
        if (v >= 20000) return '#7c3aed';
        if (v >= 10000) return '#e03131';
        if (v >= 5000) return '#e8590c';
        if (v >= 2000) return '#f08c00';
        return '#868e96';
    }

    // 排名标签（外观同拉升占比的排名标签，字号 12px）：题材强度前 10 用拉升占比那套色阶（1 酒红、2～3 深紫、4～6 淡紫、7～10 红），
    // 主力净流入：流入前 3 为酒红、淡紫、红，流出前 3 为深绿、中绿、浅绿
    var STRENGTH_RANK_BG = [[1, 'RED_WINE_DARK', '#722f37'], [3, 'PURPLE_7', '#c851c8'], [6, 'PURPLE_4', '#da8bda'], [10, 'RED_5', '#ff4d4d']];
    var INFLOW_RANK_BG = {1: ['RED_WINE_DARK', '#722f37'], 2: ['PURPLE_4', '#da8bda'], 3: ['RED_5', '#ff4d4d']};
    var OUTFLOW_RANK_BG = {1: ['GREEN_9', '#267347'], 2: ['GREEN_6', '#39ac6b'], 3: ['GREEN_3', '#66cc92']};
    function rankTag(rank, bg) {
        return '<span style="display:inline-block;margin-left:3px;padding:0 3px;border-radius:2px;background:' + bg
            + ';color:#fff;font-size:12px;font-weight:700;line-height:1.5;vertical-align:middle;min-width:14px;text-align:center;">'
            + rank + '</span>';
    }
    function strengthRankTag(rank) {
        var hit = rank ? STRENGTH_RANK_BG.filter(function (t) { return rank <= t[0]; })[0] : null;
        return hit ? rankTag(rank, palette(hit[1], hit[2])) : '';
    }
    function flowRankTag(inRank, outRank) {
        var hit = inRank && INFLOW_RANK_BG[inRank] ? [inRank, INFLOW_RANK_BG[inRank]]
            : outRank && OUTFLOW_RANK_BG[outRank] ? [outRank, OUTFLOW_RANK_BG[outRank]] : null;
        return hit ? rankTag(hit[0], palette(hit[1][0], hit[1][1])) : '';
    }
    function fmtFlow(v) {
        return Math.abs(v) >= 1e8 ? (v / 1e8).toFixed(1) + '亿' : (v / 1e4).toFixed(0) + '万';
    }

    // 强度档位色（拉升家数）
    function strengthColor(n) {
        n = +n || 0;
        if (n >= 30) return '#7c3aed';
        if (n >= 15) return '#e03131';
        if (n >= 8)  return '#e8590c';
        if (n >= 3)  return '#f08c00';
        return '#868e96';
    }


    // ====== 排名计算（公开 API） ======
    // 后端已在 ConceptRadarEngine.analyze() 中计算 stretch_pct_rank（同 level 分池，stretch_cnt>=5 入围），
    // 前端直接读列，不再本地重算。
    function computeStretchPctRank(allRows, mode, sortBy) {
        var stretchPctRank = {};
        allRows.forEach(function (r) {
            if (r.concept_code && r.stretch_pct_rank != null) {
                stretchPctRank[r.concept_code] = r.stretch_pct_rank;
            }
        });

        var l1WithKids = {};
        allRows.forEach(function (r) { if (r.level !== 'L1' && r.parent_code) l1WithKids[r.parent_code] = true; });

        return { stretchPctRank: stretchPctRank, l1WithKids: l1WithKids };
    }

    // ====== 自触发重渲染 ======
    function _rerender() {
        _lastDataFp = null;  // 用户主动切换模式/TopN/排序，清除指纹强制重渲染
        if (_container && _data) render(_container, _data, _callbacks, _opts);
    }

    // ====== 概念右键菜单（雷达表内复用）—— 统一概念右键菜单（加入关注概念 / 近期走势） ======
    function _showRadarContextMenu(e, code, name, level) {
        if (window.ConceptContextMenu) {
            window.ConceptContextMenu.show(e, {
                code: code, name: name, level: level || '', source: 'concept-radar',
            });
        }
    }

    // ====== 主渲染函数 ======
    function render(container, data, callbacks, opts) {
        if (!(opts && opts.embedded)) _tryBindMdBtn();  // 嵌入详情页时不碰全市场按钮
        _container = container;
        // 该容器还承载图表/拖拽等局部定位元素；帮助浮层本身由 HelpPopover
        // 挂到 body 并使用 fixed + computeAnchoredBox，不依赖这里的 offsetParent。
        if (container && container.style) {
            container.style.position = 'relative';
            container.style.setProperty('--qp-unfollow-border', palette('GREY_PURPLE_2', '#c2c2d6'));
            container.style.setProperty('--qp-unfollow-bg', palette('WHITE', '#fff'));
            container.style.setProperty('--qp-unfollow-text', palette('GREY_PURPLE_8', '#666699'));
            container.style.setProperty('--qp-unfollow-hover-bg', palette('GREY_PURPLE_0', '#e0e0eb'));
        }
        _data = data;
        _callbacks = callbacks || {};
        _opts = opts || null;  // 保存 opts 供 _rerender() 保持 namespace/title 等参数不变
        // namespace 注入（默认 'sentiment-' = 雷达原行为；反查 tab 传 'sc-' 隔离状态）
        var newNs = (opts && opts.storageNamespace) ? opts.storageNamespace : 'sentiment-';
        if (newNs !== _ns) {
            _ns = newNs;
            _loadState();   // namespace 变了，重新按新 key 载入状态（各 tab 状态独立）
        }

        // 数据指纹：如果数据和上次完全一样（同调用方+同交易日期+同行数+同首尾概念），跳过重渲染减少闪动。
        // Review2-bug1 修复：指纹必须纳入「调用方标识」(opts.fingerprint)——雷达主面板与反查面板共用本单例，
        // 不同调用方(如反查不同股票)的数据即使行数/首尾概念碰巧相同,也必须重新渲染,否则停在加载态。
        // 主面板不传 fingerprint → undefined(行为零变化);反查面板传 stock_code 作标识。
        // opts.forceRender=true 时绕过去重(用户主动查询场景,如反查同股票重复点击,必须重绘)。
        if (data && data.has_data && !(opts && opts.forceRender)) {
            var _caller = (opts && opts.fingerprint) ? opts.fingerprint : '';
            var _fp = _caller + '|' + (data.trade_date || '') + '|' + (data.rows ? data.rows.length : 0);
            if (data.rows && data.rows.length > 0) {
                _fp += '|' + data.rows[0].concept_code + '|' + data.rows[data.rows.length - 1].concept_code;
            }
            if (_fp === _lastDataFp && container.innerHTML && container.innerHTML.indexOf('数据加载中') === -1) {
                return;  // 数据未变，保留已渲染内容，不闪
            }
            _lastDataFp = _fp;
        } else if (data && data.has_data) {
            // forceRender 路径也要更新指纹,避免下次正常轮询误判
            var _caller2 = (opts && opts.fingerprint) ? opts.fingerprint : '';
            var _fp2 = _caller2 + '|' + (data.trade_date || '') + '|' + (data.rows ? data.rows.length : 0);
            if (data.rows && data.rows.length > 0) {
                _fp2 += '|' + data.rows[0].concept_code + '|' + data.rows[data.rows.length - 1].concept_code;
            }
            _lastDataFp = _fp2;
        }

        // 兜底：开关未开/盘前/Redis 无数据
        if (!data || !data.has_data || !data.rows || data.rows.length === 0) {
            container.innerHTML = '<div style="padding:16px;color:#888;">概念雷达数据加载中...</div>';
            return;
        }

        var renderStart = performance.now();
        var allRows = data.rows.slice();
        var mode = _state.mode;
        var s = _state.sort;
        var manualL1Order = (opts && Array.isArray(opts.manualL1OrderCodes))
            ? opts.manualL1OrderCodes : [];
        var manualL1Rank = {};
        manualL1Order.forEach(function (code, index) { manualL1Rank[code] = index; });

        // 排序键
        var sortBy = s ? s.col : 'stretch_cnt';
        // 题材强度、主力净流入及它们的变化只有一级概念有：按它们排时，二级概念借所属一级概念的值排（格子里仍留空），同一个一级下的二级再按拉升家数排。
        // 否则 L1树 里强势题材（有子概念的一级不算叶子）会被没有值的二级挤掉（2026-10-14）。
        var INHERIT_COLS = {
            kpl_strength: true, kpl_main_inflow: true,
            kpl_strength_chg_15m: true, kpl_strength_chg_day: true,
            kpl_inflow_chg_15m: true, kpl_inflow_chg_day: true,
        };
        var rowByCode = {};
        allRows.forEach(function (r) { if (r.concept_code) rowByCode[r.concept_code] = r; });
        var sortVal = function (r) {
            if (INHERIT_COLS[sortBy] && r.level !== 'L1' && r.parent_code && rowByCode[r.parent_code]) {
                return num(rowByCode[r.parent_code][sortBy]);
            }
            return num(r[sortBy]);
        };
        var inheritTie = function (a, b) {   // 借了同一个一级的值：按拉升家数
            return INHERIT_COLS[sortBy] ? (num(b.stretch_cnt) || 0) - (num(a.stretch_cnt) || 0) : 0;
        };
        var sortDir = s ? s.dir : 'desc';
        var cmpLeaf = function (a, b) {
            // 关注概念汇总的默认顺序来自用户拖动；点任一指标表头后才临时改用指标排序。
            if (!s && manualL1Order.length && a.level === 'L1' && b.level === 'L1') {
                var ar = manualL1Rank[a.concept_code];
                var br = manualL1Rank[b.concept_code];
                if (ar != null && br != null) return ar - br;
                if (ar != null) return -1;
                if (br != null) return 1;
            }
            // 拉升占比：有排名的在前，无排名的在后；同组内按拉升占比值排序（与直觉一致）
            if (sortBy === 'stretch_pct') {
                var aHasRank = (a['stretch_pct_rank'] != null);
                var bHasRank = (b['stretch_pct_rank'] != null);
                // 有排名的始终在前（排名 = 后端确认有统计意义，比纯数值更有参考价值）
                if (aHasRank && !bHasRank) return -1;
                if (!aHasRank && bHasRank) return 1;
                // 同组内按 sortDir 方向排 stretch_pct 值
                var va = num(a[sortBy]), vb = num(b[sortBy]);
                if (va == null && vb == null) return 0;
                if (va == null) return 1;
                if (vb == null) return -1;
                return sortDir === 'asc' ? (va - vb) : (vb - va);
            }
            var va = sortVal(a), vb = sortVal(b);
            if (va == null && vb == null) return 0;
            if (va == null) return 1;
            if (vb == null) return -1;
            if (va === vb) return inheritTie(a, b);
            return sortDir === 'asc' ? (va - vb) : (vb - va);
        };

        // 排名（仅用于 rank badge 展示，不影响排序）
        var rankResult = computeStretchPctRank(allRows, mode, sortBy);
        var stretchPctRank = rankResult.stretchPctRank;
        var _l1WithKids = rankResult.l1WithKids;

        // 排序 + 模式过滤
        var ordered;
        if (mode === 'l1') {
            ordered = allRows.filter(function (r) { return r.level === 'L1'; }).sort(cmpLeaf);
        } else {
            // tree_l1：叶子按当前排序列取 TopN → 归类成树；noTopN 模式下不截断，全量归类
            var topLeaves = (opts && opts.noTopN)
                ? computeLeaves(allRows).sort(cmpLeaf)
                : computeLeaves(allRows).sort(cmpLeaf).slice(0, _state.topN);
            var kidsByParent = {};
            var soloL1 = [];
            topLeaves.forEach(function (r) {
                if (r.level !== 'L1' && r.parent_code) {
                    (kidsByParent[r.parent_code] = kidsByParent[r.parent_code] || []).push(r);
                } else {
                    soloL1.push(r);
                }
            });
            var nameLookup = {};
            allRows.forEach(function (r) { if (r.concept_code) nameLookup[r.concept_code] = r; });

            // L1 组的排序键 = 其子节点中的极值（降序列取最大、升序列取最小）
            // l2s 已按 cmpLeaf 排好序，l2s[0] 即为极值方向上的最强值
            var groupStrength = function (parentCode, l2s) {
                if (l2s.length) {
                    if (sortBy === 'stretch_pct') {
                        var hasRanked = false, bestVal = null;
                        for (var i = 0; i < l2s.length; i++) {
                            if (l2s[i]['stretch_pct_rank'] != null) hasRanked = true;
                            var v = num(l2s[i][sortBy]);
                            if (v != null && (bestVal == null || v > bestVal)) bestVal = v;
                        }
                        if (hasRanked) return (bestVal != null ? bestVal : 0);
                        return (bestVal != null ? bestVal : 0) + 10000;
                    }
                    var v = sortVal(l2s[0]);
                    if (v != null) return v;
                }
                // 兜底：查 L1 自身聚合值
                var l1Row = nameLookup[parentCode];
                if (l1Row) { var l1v = num(l1Row[sortBy]); if (l1v != null) return l1v; }
                return null;
            };
            var groups = [];
            Object.keys(kidsByParent).forEach(function (p) {
                kidsByParent[p].sort(cmpLeaf);
                groups.push({ type: 'kids', parentCode: p, kids: kidsByParent[p], strength: groupStrength(p, kidsByParent[p]) });
            });
            soloL1.sort(cmpLeaf);
            soloL1.forEach(function (r) {
                var strength;
                if (sortBy === 'stretch_pct') {
                    var hasRank = (r['stretch_pct_rank'] != null);
                    strength = hasRank ? (num(r[sortBy]) || 0) : ((num(r[sortBy]) || 0) + 10000);
                } else {
                    strength = num(r[sortBy]);
                }
                groups.push({ type: 'solo', l1: r, strength: strength });
            });
            groups.sort(function (a, b) {
                if (!s && manualL1Order.length) {
                    var ac = a.type === 'solo' ? a.l1.concept_code : a.parentCode;
                    var bc = b.type === 'solo' ? b.l1.concept_code : b.parentCode;
                    var ar = manualL1Rank[ac], br = manualL1Rank[bc];
                    if (ar != null && br != null) return ar - br;
                    if (ar != null) return -1;
                    if (br != null) return 1;
                }
                var va = a.strength, vb = b.strength;
                if (va == null && vb == null) return 0;
                if (va == null) return 1;
                if (vb == null) return -1;
                return sortDir === 'asc' ? (va - vb) : (vb - va);
            });
            ordered = [];
            groups.forEach(function (g) {
                if (g.type === 'solo') {
                    ordered.push(g.l1);
                } else {
                    var l1Row = nameLookup[g.parentCode];
                    if (l1Row) ordered.push(l1Row);
                    g.kids.forEach(function (k) { ordered.push(k); });
                }
            });
        }
        var rows = (mode === 'tree_l1' || (opts && opts.noTopN)) ? ordered : ordered.slice(0, _state.topN);

        // ---- 通用引用 ----
        var nameMap = {};
        allRows.forEach(function (r) { if (r.concept_code) nameMap[r.concept_code] = r.concept_name || ''; });
        var showParentPrefix = (mode === 'tree_l1');
        var SORTABLE = RADAR_SORTABLE;

        // ---- 赚亏柱 ----
        // 短线赚亏钱效应（2026-10-15 替换综合口径）：短线股按近 20 日涨停原因归概念
        var earnPosCol = 'short_earn_pos', earnNegCol = 'short_earn_neg';
        var allEarn = ordered.map(function (r) { return Math.abs(num(r[earnPosCol]) || 0); })
            .concat(ordered.map(function (r) { return Math.abs(num(r[earnNegCol]) || 0); }));
        var maxEarn = Math.max.apply(null, allEarn.concat([1]));
        var EARBAR_MAX = 50;
        var EARBAR_H = 10;
        var fmtYi = function (v) {
            if (v == null) return '';
            var yi = +v / 1e8;
            return (yi >= 0 ? '+' : '') + yi.toFixed(1) + '亿';
        };

        // ---- 表头工具 ----
        var sortArrow = function (col) {
            if (!s || s.col !== col) return '';
            return s.dir === 'asc' ? ' ▲' : ' ▼';
        };
        // 表头两行：「题材强度」「主力净流入」两组各三个子列（当前 / 15分 / 全天），其余列跨两行。
        // 两组表头各用一种淡底色区分（2026-10-15 用户定）：强度淡橙、净流入淡蓝；正在排序的列仍用排序高亮色。
        var GROUP_BG = {
            strength: palette('ORANGE_0', '#fff1e6'),
            inflow: 'rgba(204,224,255,0.55)',   // 体系色 BLUE_0 (#cce0ff) 加透明度，比原色更淡
        };
        var TH = function (col, label, rowspan, group) {
            var sortable = !!SORTABLE[col];
            var active = (s && s.col === col);
            var cls = sortable ? 'cr-sort' : '';
            var cursor = sortable ? 'cursor:pointer;' : '';
            var bgStyle = group ? 'background:' + GROUP_BG[group] + ';' : '';
            var activeStyle = active ? 'background:#ede9fe;color:#4f46e5;font-weight:700;' : '';
            var span = (rowspan === undefined ? 2 : rowspan) > 1 ? ' rowspan="2"' : '';
            return '<th class="' + cls + '" data-col="' + col + '"' + span + ' style="padding:2px 4px;text-align:center;white-space:nowrap;' + cursor + bgStyle + activeStyle + '">' + label + sortArrow(col) + '</th>';
        };
        var GROUP_TH = function (label, group) {
            return '<th colspan="3" data-group="' + group + '" style="padding:2px 4px;text-align:center;white-space:nowrap;background:'
                + GROUP_BG[group] + ';border-bottom:1px solid #e0dcf0;">' + label + '</th>';
        };
        var fmtSignedFlow = function (v) { return (v > 0 ? '+' : '') + fmtFlow(v); };
        var changeCell = function (v, fmt) {
            if (v == null) return '';
            var color = v > 0 ? '#e03131' : (v < 0 ? '#27ae60' : '#888');
            return '<span style="color:' + color + ';font-weight:600;">' + fmt(v) + '</span>';
        };

        // TopN 按钮
        var topNOpts = [30, 50];
        var topNBtns = topNOpts.map(function (n) {
            var on = (_state.topN === n);
            var st = on ? 'background:#8b5cf6;color:#fff;border-color:#8b5cf6;' : 'background:#fff;color:#444;';
            return '<button class="cr-topn-btn" data-topn="' + n + '" style="margin:0 3px;padding:3px 10px;font-size:13px;font-weight:600;cursor:pointer;border:1px solid #c4b5fd;border-radius:4px;' + st + '">' + n + '</button>';
        }).join('');

        // 层级模式按钮
        var levelBtn = function (modeVal, label, on) {
            return '<button class="cr-level-btn" data-mode="' + modeVal + '" style="margin:0 2px;padding:3px 10px;font-size:13px;font-weight:600;cursor:pointer;border:1px solid #c4b5fd;border-radius:4px;'
                + (on ? 'background:#8b5cf6;color:#fff;border-color:#8b5cf6;' : 'background:#fff;color:#444;') + '">' + label + '</button>';
        };
        var levelBtns = ''
            + levelBtn('l1', '只看L1', mode === 'l1')
            + levelBtn('tree_l1', 'L1树', mode === 'tree_l1');

        var helpHtmlByKey = {};
        helpHtmlByKey[HELP_KEYS.metrics] = _metricsHelpHtml();
        helpHtmlByKey[HELP_KEYS.level] = _levelHelpHtml();

        // ---- 构建 HTML ----
        var html = '<style>'
            + '.cr-earn-tip{position:relative;}'
            + '.cr-earn-tip::after{content:attr(data-tip);position:absolute;bottom:120%;left:50%;transform:translateX(-50%);background:#333;color:#fff;padding:2px 6px;border-radius:3px;font-size:13px;white-space:nowrap;opacity:0;pointer-events:none;transition:opacity .15s;z-index:10;}'
            + '.cr-earn-tip:hover::after{opacity:1;}'
            + '.cr-row.cr-l1-draggable{cursor:grab!important;}'
            + '.cr-row.cr-l1-draggable:active{cursor:grabbing!important;}'
            + '.cr-row.cr-l1-draggable.is-dragging{opacity:.42;}'
            + '.cr-row.cr-l1-draggable.is-drag-over{box-shadow:inset 0 2px 0 var(--qp-unfollow-text);}'
            + '</style>';

        // 第一行：标题 + 日期 + 刷新时间 + 刷新间隔 + WiFi延迟图标 + 图例 + 调试信息
        var _apiMs = data._api_ms || data.elapsed_ms;  // 优先浏览器端真实 API 耗时
        var _dateStr = data.trade_date || '';
        var _refreshTime = '';
        if (data.written_at) {
            var _timePart = (String(data.written_at).split(' ')[1]) || '';
            if (_timePart) _refreshTime = _timePart;
        }
        // 刷新间隔：前端记录上次刷新时间戳，首次显示"首次刷新"，之后显示"间隔 X.Xs"
        var _nowTs = Date.now();
        var _intervalStr = '';
        if (_lastRefreshTime) {
            var _intervalSec = ((_nowTs - _lastRefreshTime) / 1000);
            _intervalStr = '间隔 ' + _intervalSec.toFixed(1) + 's';
        } else {
            _intervalStr = '首次刷新';
        }
        _lastRefreshTime = _nowTs;
        // 诊断日志：每次 render 都打，方便排查数据流问题
        var _hasMeta = !!(data._meta && data._meta.server_time_max);
        console.log('[ConceptRadar] render: trade_date=' + JSON.stringify(data.trade_date)
            + ' written_at=' + JSON.stringify(data.written_at)
            + ' _meta=' + JSON.stringify(data._meta)
            + (_hasMeta ? ' ✅_meta有值' : ' ❌_meta为空，降级ServerDelayTracker')
            + ' delayPath=' + (_hasMeta ? 'FROM_META' : 'FALLBACK_POLLING'));
        // 从 _meta 算延迟（优先于 ServerDelayTracker 轮询数据，更准：直接基于本批数据的交易所时间）
        // 收盘 clamp：server_time 或本地时间 ≥ 15:00 → 基准锁当天 15:00（行情不再更新，延迟固定有意义）
        var _computedDelay = null;  // { min_s, p50_s, server_time_max, server_time_p50, after_close? }
        if (data._meta && data._meta.server_time_max) {
            var _maxMs = new Date(data._meta.server_time_max.replace(' ', 'T')).getTime();
            var _p50Ms = data._meta.server_time_p50 ? new Date(data._meta.server_time_p50.replace(' ', 'T')).getTime() : _maxMs;
            if (!isNaN(_maxMs)) {
                var _nowDate = new Date();
                var CLOSE_SEC = 15 * 3600;
                var _nowSec = _nowDate.getHours() * 3600 + _nowDate.getMinutes() * 60 + _nowDate.getSeconds();
                // 走查0703-R1：休市 clamp 补齐午间段（11:30–13:00 行情同样静止，延迟随钟表虚涨无意义）
                var _isLunch = _nowSec >= 11.5 * 3600 && _nowSec < 13 * 3600;
                var _isAfterClose = _nowSec >= CLOSE_SEC || _isLunch;
                if (_isAfterClose) {
                    // 休市（午间/收盘后）：不计算延迟，只传 server_time 供展示
                    _computedDelay = {
                        min_s: null, p50_s: null,
                        server_time_max: data._meta.server_time_max,
                        server_time_p50: data._meta.server_time_p50 || data._meta.server_time_max,
                        after_close: true,
                        close_reason: _isLunch ? 'lunch' : 'closed',
                    };
                } else {
                    // 盘中：用 server_time 正常算延迟
                    var _clampBase = function (serverMs) {
                        var sd = new Date(serverMs);
                        var serverSec = sd.getHours() * 3600 + sd.getMinutes() * 60 + sd.getSeconds();
                        if (serverSec >= CLOSE_SEC) {
                            return new Date(_nowDate.getFullYear(), _nowDate.getMonth(), _nowDate.getDate(), 15, 0, 0).getTime();
                        }
                        return serverMs;
                    };
                    var _baseMax = _clampBase(_maxMs);
                    var _baseP50 = _clampBase(_p50Ms);
                    var _minS = Math.round((_nowTs - _baseMax) / 1000);
                    var _p50S = Math.round((_nowTs - _baseP50) / 1000);
                    if (_minS < 0) _minS = 0;
                    if (_p50S < 0) _p50S = 0;
                    _computedDelay = {
                        min_s: _minS,
                        p50_s: _p50S,
                        server_time_max: data._meta.server_time_max,
                        server_time_p50: data._meta.server_time_p50 || data._meta.server_time_max,
                    };
                }
            }
        }
        // WiFi 延迟图标（点击弹出调试面板）；优先用 _meta 算出的延迟，其次用 ServerDelayTracker 轮询数据
        var _p50Delay = null;
        if (_computedDelay) {
            _p50Delay = _computedDelay.p50_s;
        } else if (data._serverDelayStats && data._serverDelayStats.count > 0) {
            _p50Delay = data._serverDelayStats.p50_s;
        }
        var _wifiHtml = (typeof window.DebugPopover !== 'undefined')
            ? window.DebugPopover.iconHtml({ delayS: _p50Delay }) : '';
        var _title = (opts && opts.title) || '概念雷达';
        var _titleIcon = (opts && opts.titleIcon) || '🎯';
        // Review3：反查面板的标题后缀（股票名+代码+概念数），主面板不传 = 无后缀（行为零变化）。
        var _titleSuffix = (opts && opts.titleSuffix) ? opts.titleSuffix : '';
        html += '<div style="margin:4px 0;display:flex;align-items:center;flex-wrap:wrap;gap:6px;">'
            + '<span style="font-size:16px;font-weight:700;color:#4f46e5;">' + _titleIcon + ' ' + _title + '</span>';
        if (_titleSuffix) {
            html += '<span style="font-size:15px;font-weight:600;color:#1e1e1e;margin-left:6px;">' + _titleSuffix + '</span>';
        }
        if (opts && opts.draggableL1Codes) {
            html += '<span style="font-size:12px;color:#868e96;">拖动 L1 行可排序</span>';
        }
        html += ' <button type="button" class="cr-help-toggle qp-help-toggle" data-qp-help="'
            + HELP_KEYS.metrics + '" data-qp-help-width="840" aria-label="查看概念雷达指标说明"'
            + ' aria-expanded="false">?</button>';
        if (_dateStr) {
            html += '<span style="font-size:13px;color:#6b7280;margin:0 2px;">' + _dateStr + '</span>';
        }
        if (_refreshTime) {
            html += '<span style="font-size:12px;color:#9ca3af;">刷新 ' + _refreshTime + '</span>';
        }
        if (_intervalStr) {
            html += '<span style="font-size:12px;color:#9ca3af;margin-left:2px;">· ' + _intervalStr + '</span>';
        }
        html += _wifiHtml;
        html += ' <span style="color:#7c3aed;font-size:13px;font-weight:600;margin-left:4px;">L1</span>'
            + '<span style="font-size:13px;color:#868e96;"> 一级概念</span>'
            + ' <span style="color:#1971c2;font-size:13px;font-weight:600;margin-left:6px;">L2</span>'
            + '<span style="font-size:13px;color:#868e96;"> 二级概念</span>';
        // Q7：反查面板传 hideCountSummary=true 隐藏右上角统计（标题栏已含概念数，避免重复+误导）；
        // 主面板不传 = 保留"共X概念，展示前N"（雷达场景信息不冗余）。
        if (!(opts && opts.hideCountSummary)) {
            html += '<span style="margin-left:auto;font-size:13px;color:#aaa;">共'
                + (data.total_count || 0) + '概念，'
                + ((opts && opts.noTopN)
                    ? '全量展示' : '展示前' + rows.length)
                + '</span>';
        }
        html += '</div>';

        // 第二行：层级 + 显示条数
        var filterBoxStyle = 'padding:4px 10px;border:1.5px solid #c4b5fd;border-radius:6px;background:#fafaff;display:inline-flex;align-items:center;flex-wrap:wrap;gap:4px;font-size:13px;color:#666;';
        html += '<div style="display:flex;align-items:stretch;flex-wrap:wrap;gap:6px;margin:2px 0 4px;">'
            + '<span style="' + filterBoxStyle + '">'
            + '<span style="display:inline-flex;align-items:center;font-weight:700;">层级'
            + '<button type="button" class="cr-level-help-toggle qp-help-toggle" data-qp-help="'
            + HELP_KEYS.level + '" data-qp-help-width="760" aria-label="查看概念层级模式说明"'
            + ' aria-expanded="false" style="margin:0 4px 0 3px;">?</button>'
            + '</span>'
            + levelBtns
            + '</span>';
        // noTopN 选项（反查面板专用）：模式切换时也始终不显示 TopN 按钮
        if (!(opts && opts.noTopN)) {
            html += '<span style="' + filterBoxStyle + '">'
                + '<span style="font-weight:700;">显示</span>'
                + topNBtns
                + '</span>';
        }
        html += '</div>';

        // 表头；表宽按内容最紧凑，不铺满所在面板或弹窗（UI-LAYOUT-004）
        html += '<table class="concept-radar-table" style="border-collapse:collapse;font-size:16px;text-align:center;">';
        html += '<thead><tr style="background:#f4f2fa;">';
        html += '<th rowspan="2" style="padding:2px 4px;color:#888;">#</th>';
        html += TH('stock_cnt', '概念');
        html += GROUP_TH('题材强度', 'strength');
        html += GROUP_TH('主力净流入', 'inflow');
        if (opts && opts.showUnfollowColumn) {
            html += '<th rowspan="2" style="padding:2px 4px;text-align:center;white-space:nowrap;">取关</th>';
        }
        html += TH('zt_cnt', '涨停');
        html += TH('dt_cnt', '跌停');
        html += TH('stretch_cnt', '拉升');
        html += TH('stretch_pct', '拉升占比');
        html += TH('strong_cnt', '强势');
        // hideEarnColumns：个股弹窗右上的所属概念不展示这两列（2026-10-24 用户定：概念表要窄一些），其他页面照常
        var showEarnCols = !(opts && opts.hideEarnColumns);
        if (showEarnCols) {
            html += TH('short_earn_pos', '短线赚钱效应');
            html += TH('short_earn_neg', '短线亏钱效应');
        }
        html += '</tr><tr style="background:#f4f2fa;">';
        html += TH('kpl_strength', '当前', 1, 'strength')
            + TH('kpl_strength_chg_15m', '15分变化', 1, 'strength') + TH('kpl_strength_chg_day', '全天变化', 1, 'strength');
        html += TH('kpl_main_inflow', '当前', 1, 'inflow')
            + TH('kpl_inflow_chg_15m', '15分变化', 1, 'inflow') + TH('kpl_inflow_chg_day', '全天变化', 1, 'inflow');
        html += '</tr></thead><tbody>';

        var SU = window.QP_SU;


        var hasConceptActivation = _callbacks
            && typeof _callbacks.onConceptActivate === 'function';
        var currentConceptCode = !(opts && opts.currentConceptCode) ? ''
            : String(typeof opts.currentConceptCode === 'function' ? opts.currentConceptCode() || '' : opts.currentConceptCode);

        // ---- 行渲染 ----
        rows.forEach(function (r, i) {
            var level = r.level || '';
            var isL1 = (level === 'L1');
            var name = r.concept_name || '';
            var stretch = num(r.stretch_cnt);
            var sc = strengthColor(stretch);
            var badgeBg = isL1 ? 'rgba(124,58,237,0.12)' : 'rgba(25,113,194,0.12)';
            var badgeText = isL1 ? '#7c3aed' : '#1971c2';
            var badge = '<span style="display:inline-block;padding:0 4px;border-radius:3px;background:' + badgeBg + ';color:' + badgeText + ';font-size:13px;font-weight:600;line-height:1.5;margin-right:3px;vertical-align:middle;">' + (isL1 ? 'L1' : 'L2') + '</span>';

            var namePrefix = '';
            if (showParentPrefix && !isL1 && r.parent_code) {
                var parentName = nameMap[r.parent_code] || '';
                if (parentName) {
                    namePrefix = '<span style="font-size:13px;color:#888;margin-right:2px;">' + parentName + '</span>'
                        + '<span style="font-size:13px;color:#999;margin-right:4px;">-</span>';
                }
            }
            var cntStr = (r.stock_cnt != null) ? '<span style="font-size:14px;color:#888;margin-left:2px;">(' + r.stock_cnt + ')</span>' : '';
            var removableCodes = _opts && _opts.removableConceptCodes;
            var canRemoveWatch = removableCodes && removableCodes[r.concept_code]
                && _callbacks && typeof _callbacks.onRemoveWatch === 'function';
            var removeWatchButton = canRemoveWatch
                ? '<button type="button" class="cr-remove-watch qp-unfollow-action" data-code="' + r.concept_code
                    + '" aria-label="取关概念">取关</button>'
                : '';
            var nameCell = '<span>' + namePrefix + '<span style="font-size:16px;">' + name + '</span>'
                + cntStr + '</span>';

            var earnPos = num(r[earnPosCol]);
            var earnNeg = num(r[earnNegCol]);
            var posW = (earnPos != null && Math.abs(earnPos) > 0) ? Math.max(2, Math.round(Math.abs(earnPos) / maxEarn * EARBAR_MAX)) : 0;
            var negW = (earnNeg != null && Math.abs(earnNeg) > 0) ? Math.max(2, Math.round(Math.abs(earnNeg) / maxEarn * EARBAR_MAX)) : 0;
            var posBar = posW > 0 ? '<span style="display:inline-block;height:' + EARBAR_H + 'px;width:' + posW + 'px;background:#e03131;border-radius:2px 0 0 2px;"></span>' : '';
            var negBar = negW > 0 ? '<span style="display:inline-block;height:' + EARBAR_H + 'px;width:' + negW + 'px;background:#27ae60;border-radius:0 2px 2px 0;"></span>' : '';
            var earnPosCell = earnPos == null ? '' : (Math.abs(earnPos) > 0)
                ? '<span class="cr-earn-tip" data-tip="' + fmtYi(earnPos) + '" style="display:inline-flex;justify-content:flex-end;width:' + EARBAR_MAX + 'px;cursor:default;">' + posBar + '</span>'
                : '<span style="color:#bbb;">—</span>';
            var earnNegCell = earnNeg == null ? '' : (Math.abs(earnNeg) > 0)
                ? '<span class="cr-earn-tip" data-tip="' + fmtYi(earnNeg) + '" style="display:inline-flex;just-content:flex-start;width:' + EARBAR_MAX + 'px;cursor:default;">' + negBar + '</span>'
                : '<span style="color:#bbb;">—</span>';

            var kplStrength = num(r.kpl_strength);   // 二级概念开盘啦没有强度：留空白
            var kplCell = kplStrength == null ? ''
                : '<span style="color:' + kplStrengthColor(kplStrength) + ';font-weight:700;">' + Math.round(kplStrength) + '</span>'
                    + strengthRankTag(r.kpl_strength_rank);
            var inflow = num(r.kpl_main_inflow);   // 二级概念同样留空白
            var inflowCell = inflow == null ? ''
                : '<span style="color:' + (inflow >= 0 ? '#e03131' : '#27ae60') + ';font-weight:600;">' + fmtFlow(inflow) + '</span>'
                    + flowRankTag(r.kpl_inflow_rank, r.kpl_outflow_rank);
            var rowBg = (i % 2 === 0) ? 'background:#fff;' : 'background:#fafafa;';
            var parentCodeAttr = (!isL1 && r.parent_code) ? '" data-parent="' + r.parent_code : '';

            var rowCursor = (_opts && _opts.disableNavigation && !hasConceptActivation)
                ? '' : 'cursor:pointer;';
            var draggableCodes = _opts && _opts.draggableL1Codes;
            var canDragL1 = isL1 && draggableCodes && draggableCodes[r.concept_code]
                && _callbacks && typeof _callbacks.onReorderL1 === 'function';
            var dragAttrs = canDragL1
                ? ' draggable="true" title="拖动调整一级概念顺序"' : '';
            // currentConceptCode：宿主正在看的那个概念（个股弹窗中间列表是它的成分股），这一行加 is-current-concept，底色由宿主样式给
            var isCurrentConcept = !!currentConceptCode && r.concept_code === currentConceptCode;
            html += '<tr class="cr-row' + (canDragL1 ? ' cr-l1-draggable' : '') + (isCurrentConcept ? ' is-current-concept' : '') + '" data-code="' + (r.concept_code || '') + '" data-name="' + name + '" data-level="' + level + parentCodeAttr + '"' + dragAttrs + ' style="' + rowCursor + rowBg + 'border-bottom:1px solid #eee;">'
                + '<td style="padding:1px 4px;color:#aaa;">' + (i + 1) + '</td>'
                + '<td style="padding:1px 6px;text-align:left;white-space:nowrap;' + (mode === 'tree_l1' && !isL1 ? 'padding-left:18px;' : '') + '">' + badge + nameCell + '</td>'
                + '<td style="padding:1px 6px;white-space:nowrap;">' + kplCell + '</td>'
                + '<td style="padding:1px 6px;white-space:nowrap;">' + changeCell(num(r.kpl_strength_chg_15m), function (v) { return (v > 0 ? '+' : '') + Math.round(v); }) + '</td>'
                + '<td style="padding:1px 6px;white-space:nowrap;">' + changeCell(num(r.kpl_strength_chg_day), function (v) { return (v > 0 ? '+' : '') + Math.round(v); }) + '</td>'
                + '<td style="padding:1px 6px;white-space:nowrap;">' + inflowCell + '</td>'
                + '<td style="padding:1px 6px;white-space:nowrap;">' + changeCell(num(r.kpl_inflow_chg_15m), fmtSignedFlow) + '</td>'
                + '<td style="padding:1px 6px;white-space:nowrap;">' + changeCell(num(r.kpl_inflow_chg_day), fmtSignedFlow) + '</td>'
                + ((opts && opts.showUnfollowColumn)
                    ? '<td class="cr-unfollow-cell" style="padding:1px 6px;text-align:center;">' + removeWatchButton + '</td>' : '')
                + '<td style="padding:1px 6px;color:#e03131;font-weight:600;">' + countText(r.zt_cnt) + '</td>'
                + '<td style="padding:1px 6px;color:#27ae60;font-weight:600;">' + countText(r.dt_cnt) + '</td>'
                + '<td style="padding:1px 6px;color:' + sc + ';font-weight:700;">' + countText(stretch) + '</td>'
                + '<td style="padding:1px 6px;color:#333;">' + (num(r.stretch_pct) != null ? (+r.stretch_pct * 100).toFixed(0) + '%' : '')
                + (SU && SU.stretchPctRankBadge ? (SU.stretchPctRankBadge(stretchPctRank[r.concept_code], { mode: mode, isL1: isL1, hasKids: _l1WithKids[r.concept_code] }) || '') : '')
                + '</td>'
                + '<td style="padding:1px 6px;color:#e8590c;">' + countText(r.strong_cnt) + '</td>'
                + (showEarnCols ? '<td style="padding:1px 0 1px 1px;text-align:right;">' + earnPosCell + '</td>'
                    + '<td style="padding:1px 1px 1px 0;text-align:left;">' + earnNegCell + '</td>' : '')
                + '</tr>';
        });
        html += '</tbody></table>';
        container.innerHTML = html;

        // ====== 事件绑定 ======

        // 所有三个入口都走同一套 hover/focus/click、外部关闭和 fixed 锚定。
        // 绑定放在 innerHTML 之后，轮询重绘时 HelpPopover 会自动丢弃旧触发器；
        // 实际浮层统一使用公共 `.qp-help-popover`，业务模块不再自维护卡片。
        if (window.HelpPopover && typeof window.HelpPopover.bind === 'function') {
            window.HelpPopover.bind(container, {htmlByKey: helpHtmlByKey});
        }

        // TopN 切换
        container.querySelectorAll('.cr-topn-btn').forEach(function (btn) {
            btn.addEventListener('click', function () {
                _state.topN = parseInt(btn.dataset.topn);
                localStorage.setItem(TOPN_KEY(), _state.topN);
                _rerender();
            });
        });

        // 层级切换
        container.querySelectorAll('.cr-level-btn').forEach(function (btn) {
            btn.addEventListener('click', function () {
                _state.mode = btn.dataset.mode;
                localStorage.setItem(MODE_KEY(), _state.mode);
                _rerender();
            });
        });

        // 表头排序
        container.querySelectorAll('.cr-sort').forEach(function (th) {
            th.addEventListener('click', function () {
                var col = th.dataset.col;
                var defaultDir = SORTABLE[col] || 'desc';
                if (!_state.sort || _state.sort.col !== col) {
                    _state.sort = { col: col, dir: defaultDir };
                } else if (_state.sort.dir === defaultDir) {
                    _state.sort = { col: col, dir: defaultDir === 'desc' ? 'asc' : 'desc' };
                } else {
                    _state.sort = null;
                }
                localStorage.setItem(SORT_KEY(), JSON.stringify(_state.sort));
                _rerender();
            });
        });

        // 行点击（2026-10-14 用户定）：概念名、题材强度和各指标列都一样，进这个概念的成分股；
        //   概念近期走势弹窗收进全站概念右键菜单最下面的「查看概念近期走势数据」，点指标不再弹出。
        //   取关按钮有自己的点击，不走这里（10日龙/30日龙两列 2026-10-15 删除）。
        var draggedL1Code = '';
        container.querySelectorAll('.cr-row').forEach(function (row) {
            var code = row.dataset.code;
            var name = row.dataset.name;
            var level = row.dataset.level;
            var parentCode = row.dataset.parent || null;
            if (!code) return;

            var tds = row.querySelectorAll('td');

            // 进成分股（按涨幅降序）
            if (hasConceptActivation || !(_opts && _opts.disableNavigation)) {
                row.addEventListener('click', function (e) {
                    if (e.target.closest('.cr-remove-watch')) return;
                    e.stopPropagation();
                    if (hasConceptActivation) {
                        _callbacks.onConceptActivate({
                            code: code,
                            name: name,
                            level: level,
                            parent_code: parentCode,
                        });
                        return;
                    }
                    try { localStorage.setItem('concept-stocks_sort', JSON.stringify({ col: 'pct_chg', dir: 'desc' })); } catch (_) {}
                    if (level === 'L2' && parentCode) {
                        if (_callbacks.onSelectRadarL2) _callbacks.onSelectRadarL2(code, name, parentCode);
                    } else {
                        if (_callbacks.onRowClick) _callbacks.onRowClick(code, name);
                    }
                });
            }

            // 整行右键：通用概念菜单（关注概念、近期走势），2026-10-14 用户定由概念名扩到整行。
            row.addEventListener('contextmenu', function (e) {
                e.preventDefault();
                e.stopPropagation();
                _showRadarContextMenu(e, code, name, level);
            });

            var removeWatch = row.querySelector('.cr-remove-watch');
            if (removeWatch) {
                removeWatch.addEventListener('click', function (e) {
                    e.preventDefault();
                    e.stopPropagation();
                    _callbacks.onRemoveWatch(removeWatch.dataset.code || code);
                });
            }

            // 关注概念汇总：只有真实被关注的 L1 行可拖动，L2 与连带展示的父行都不参与。
            if (row.classList.contains('cr-l1-draggable')) {
                row.addEventListener('dragstart', function (e) {
                    draggedL1Code = code;
                    row.classList.add('is-dragging');
                    if (e.dataTransfer) {
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', code);
                    }
                });
                row.addEventListener('dragover', function (e) {
                    if (!draggedL1Code || draggedL1Code === code) return;
                    e.preventDefault();
                    row.classList.add('is-drag-over');
                    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
                });
                row.addEventListener('dragleave', function () {
                    row.classList.remove('is-drag-over');
                });
                row.addEventListener('drop', function (e) {
                    if (!draggedL1Code || draggedL1Code === code) return;
                    e.preventDefault();
                    row.classList.remove('is-drag-over');
                    var sourceCode = draggedL1Code;
                    draggedL1Code = '';
                    _state.sort = null;
                    try { localStorage.removeItem(SORT_KEY()); } catch (_) {}
                    _callbacks.onReorderL1(sourceCode, code);
                });
                row.addEventListener('dragend', function () {
                    draggedL1Code = '';
                    row.classList.remove('is-dragging');
                    container.querySelectorAll('.cr-row.is-drag-over').forEach(function (item) {
                        item.classList.remove('is-drag-over');
                    });
                });
            }

        });


        // 绑定 DebugPopover（WiFi 图标点击 → 弹出调试面板）
        // 注意：trade_date / refresh_time 已在标题栏显示，popover 内不重复展示
        if (typeof window.DebugPopover !== 'undefined') {
            var _delayStats;
            if (_computedDelay) {
                _delayStats = {
                    min_s: _computedDelay.min_s,
                    p50_s: _computedDelay.p50_s,
                    server_time_max: _computedDelay.server_time_max,
                    server_time_p50: _computedDelay.server_time_p50,
                    after_close: _computedDelay.after_close || false,
                    close_reason: _computedDelay.close_reason || null,
                };
            } else {
                _delayStats = data._serverDelayStats || null;
            }
            // 走查0703-Q6：/api/sentiment 接 ETag 后，壳注入 _fetchMeta（etag 版本 + 200/304 状态）
            // → 雷达面板升级为完整面板；_fetchMeta 缺失（旧部署/无记录）时不传对应字段，保持旧形态
            var _attachOpts = {
                api_ms: _apiMs,
                payload_kb: data.payload_kb,
                render_ms: performance.now() - renderStart,
                delay_stats: _delayStats,
            };
            if (data._fetchMeta) {
                _attachOpts.version = data._fetchMeta.etag;
                _attachOpts.req_status = data._fetchMeta.status;
            }
            window.DebugPopover.attach(container, _attachOpts);
        }
    }

    // ====== 全市场龙走势弹窗（v2：复用概念展开龙头走势图渲染） ======
    var _mdWrapperEl = null;
    var _mdSettings = null;
    var _mdCurrentDays = 20;
    var _mdLastData = null;    // 缓存上次数据，天数切换时复用
    var _mdDragonChartKey = 'md-dragon-combined';  // QPLineChart 容器 id
    var _mdTotalStart = null;  // 按钮点击时刻（performance.now），算总耗时用
    var _mdCutoffDate = '';    // 本次打开期间固定的走势截止日；'' = 实时/最新（不加 trade_date）
    var _mdCutoffError = '';   // 显式但无法识别的日期：本次打开期间本地报错，绝不退化成“最新”
    var _mdRequestSeq = 0;     // 请求序号：关闭重开、快速切天数时，旧响应不得绘制或覆盖新结果

    /** 日历真实性校验：挡掉 2026-02-30、2026-13-01、0000-01-01 这类能过格式正则、后端却不认的日期。 */
    function _isRealCalendarDate(dash) {
        var year = +dash.slice(0, 4), month = +dash.slice(5, 7), day = +dash.slice(8, 10);
        if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1) return false;
        var leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
        var monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
        return day <= monthDays[month - 1];
    }

    /** 归一宿主传入的截止日，返回 {date, error}：
     *  - 未指定/空/'实时'/非字符串（含 MouseEvent、数字）= 老的“截至最新”兼容语义 → date=''、error=''；
     *  - 规范日期（含 compact）→ date='YYYY-MM-DD'，与全站 API 的 dash 规范一致；
     *  - 其余非空字符串、以及日历上不存在的日期 → date='' 但 error 非空：
     *    调用方必须显式报错，不得退化成“截至最新”，否则历史请求会静默变成最新数据。 */
    function _normalizeMdCutoff(value) {
        if (typeof value !== 'string') return {date: '', error: ''};
        var v = value.trim();
        if (!v || v === '实时') return {date: '', error: ''};
        var matched = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v) || /^(\d{4})(\d{2})(\d{2})$/.exec(v);
        var date = matched ? (matched[1] + '-' + matched[2] + '-' + matched[3]) : '';
        if (!date || !_isRealCalendarDate(date)) {
            return {date: '', error: '日期无法识别：' + v + '，未发起请求（不会退回到最新数据）'};
        }
        return {date: date, error: ''};
    }

    /** 静态入口（tabs/tab_sentiment.html 的 #market-dragon-trend-btn）的日期 owner。
     *  与壳 getTradeDateParam() 同源：宿主注入 opts.getTradeDate 优先，其次全站日期条/本地存储。
     *  取到 '实时'/空 = 不传 trade_date，弹窗仍截至最新。 */
    function _staticHostTradeDate() {
        if (_opts && typeof _opts.getTradeDate === 'function') {
            try {
                var injected = _opts.getTradeDate();
                if (injected) return injected;
            } catch (e) {}
        }
        try {
            if (window.globalDateSlider && typeof window.globalDateSlider.getValue === 'function') {
                return window.globalDateSlider.getValue() || '';
            }
            return localStorage.getItem('global-date-slider') || '';
        } catch (e) { return ''; }
    }

    /** 弹窗标题：截止日固定时显式写出来，避免用户把历史窗口误读成最新窗口；
     *  日期无法识别时也点明，不能让标题看起来像“截至最新”。这里只拼规范数字日期或固定文案。 */
    function _mdTitleText() {
        var suffix = '';
        if (_mdCutoffDate) suffix = '（截至 ' + _mdCutoffDate + '）';
        else if (_mdCutoffError) suffix = '（日期无法识别）';
        return '🐉 全市场10厘米强势/10日/30日龙头走势 近' + _mdCurrentDays + '交易日' + suffix;
    }

    /** 打开全市场龙走势弹窗。
     *  tradeDate：宿主当前有效交易日（'实时'/空 = 截至最新）。本次打开期间固定该截止日，
     *  切换天数只改变窗口长度，不改变截止日；显式但无法识别的日期只本地报错，不发请求。 */
    function _openMarketDragonPopup(tradeDate) {
        if (_mdWrapperEl) { _closeMarketDragonPopup(); }

        // 记录按钮点击时刻，算「点击→全展示」总耗时
        _mdTotalStart = performance.now();
        _mdCurrentDays = _loadMdDays();
        var cutoff = _normalizeMdCutoff(tradeDate);
        _mdCutoffDate = cutoff.date;
        _mdCutoffError = cutoff.error;

        var dayOptions = [20,40,60,80,100,120].map(function(d) {
            return '<option value="'+d+'"'+ (d===_mdCurrentDays?' selected':'') +'>'+d+'交易日</option>';
        }).join('');

        _mdWrapperEl = document.createElement('div');
        _mdWrapperEl.id = 'market-dragon-popup';
        _mdWrapperEl.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;z-index:9999;';
        _mdWrapperEl.innerHTML =
            '<div class="md-overlay" style="position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.3);z-index:0;"></div>' +
            '<div class="md-popup" style="position:absolute;left:50%;transform:translateX(-50%);top:2%;background:#fafafb;border-radius:12px;' +
            'box-shadow:0 8px 40px rgba(0,0,0,0.15);padding:20px 28px;z-index:1;max-height:94vh;overflow-y:auto;width:fit-content;max-width:96vw;">' +
            // 标题行：标题左 + 天数下拉 + debug信息 + 关闭钮右
            '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">' +
            '<div style="display:flex;align-items:center;gap:10px;">' +
            '<span id="md-title" style="font-size:17px;font-weight:600;color:#7c3aed;">' + _mdTitleText() + '</span>' +
            '<select id="md-days-select" style="padding:2px 8px;font-size:13px;border:1px solid #ddd;border-radius:4px;background:#fff;cursor:pointer;">' + dayOptions + '</select>' +
            '</div>' +
            '<div style="display:flex;align-items:center;gap:8px;">' +
            '<span id="md-debug-info" style="font-size:12px;color:#888;"></span>' +
            '<button id="md-close-btn" style="background:none;border:none;font-size:22px;cursor:pointer;color:#999;padding:4px 8px;line-height:1;" title="关闭">&times;</button>' +
            '</div>' +
            '</div>' +
            // 龙头走势图区：齿轮与 ECharts 10日龙标题共用顶部安全带。
            '<div class="md-dragon-chart-cell" style="background:#fff;border-radius:8px;padding:8px;border:1px solid #e8e8e8;position:relative;">' +
            '<div id="' + _mdDragonChartKey + '" style="width:900px;height:900px;"></div>' +
            '</div>' +
            '<div id="md-loading" style="text-align:center;padding:40px;color:#999;">加载中...</div>' +
            '</div>';
        document.body.appendChild(_mdWrapperEl);

        var settingsRoot = document.querySelector('#market-dragon-popup .md-dragon-chart-cell');
        if (settingsRoot && window.DragonTrendSettings) {
            _mdSettings = window.DragonTrendSettings.create({
                root: settingsRoot,
                idPrefix: 'md-dt',
                variant: 'zoom'
            });
        }

        document.querySelector('#market-dragon-popup .md-overlay').addEventListener('click', _closeMarketDragonPopup);
        document.getElementById('md-close-btn').addEventListener('click', _closeMarketDragonPopup);
        document.getElementById('md-days-select').addEventListener('change', function() {
            _mdCurrentDays = parseInt(this.value, 10) || 20;
            _saveMdDays(_mdCurrentDays);
            _mdTotalStart = performance.now();  // 切换天数也重新计时
            _loadMdChart(_mdCurrentDays);
        });
        document.addEventListener('keydown', _onMdEsc);

        _loadMdChart(_mdCurrentDays);
    }

    function _closeMarketDragonPopup() {
        _mdRequestSeq++;   // 在途响应一律作废：关掉的弹窗不得再落画，也不得写进下次打开的弹窗
        // QPLineChart 实例销毁
        var QP = window.QPLineChart;
        var el = document.getElementById(_mdDragonChartKey);
        if (el && QP && typeof QP.dispose === 'function') {
            try { QP.dispose(el); } catch(e) {}
            var btnBar = el.querySelector('.qp-line-chart-controls');
            if (btnBar) { try { btnBar.remove(); } catch(e2) {} }
        }
        if (_mdSettings) { _mdSettings.destroy(); _mdSettings = null; }
        if (_mdWrapperEl) { _mdWrapperEl.remove(); _mdWrapperEl = null; }
        _mdLastData = null;
        document.removeEventListener('keydown', _onMdEsc);
    }

    function _onMdEsc(e) { if (e.key === 'Escape') _closeMarketDragonPopup(); }

    function _loadMdDays() {
        try {
            var v = localStorage.getItem('market-dragon-popup-days');
            if (v) { var n = parseInt(v, 10); if ([20,40,60,80,100,120].indexOf(n)>=0) return n; }
        } catch(e) {}
        return 20;
    }
    function _saveMdDays(days) {
        try { localStorage.setItem('market-dragon-popup-days', String(days)); } catch(e) {}
    }

    function _loadMdChart(days) {
        var token = ++_mdRequestSeq;
        var loadingEl = document.getElementById('md-loading');
        if (_mdCutoffError) {
            // 显式日期无法识别：本地报错，不发请求。绝不省略 trade_date 退化成“最新”数据。
            // 错误文案只经 textContent 写入，宿主传入的原始字符串不参与任何 innerHTML 拼接。
            if (loadingEl) {
                loadingEl.style.display = 'block';
                loadingEl.textContent = _mdCutoffError;
            }
            console.warn('[MarketDragon] 未发起请求:', _mdCutoffError);
            return;
        }
        if (loadingEl) { loadingEl.style.display = 'block'; loadingEl.textContent = '加载中...'; }

        var _fetchStart = performance.now();
        // 截止日只在打开弹窗时确定一次；切天数沿用同一 _mdCutoffDate，历史窗口不会被拉回最新。
        var url = '/api/market_dragon_trend?days=' + days;
        if (_mdCutoffDate) url += '&trade_date=' + encodeURIComponent(_mdCutoffDate);
        window.QP.fetchJson(url, { metrics: true, silent403: true }).then(function(resp) {
            if (token !== _mdRequestSeq) return;   // 已关闭或又切了天数：旧响应不落画、不写标题
            var _apiMs = Math.round(performance.now() - _fetchStart);
            if (loadingEl) loadingEl.style.display = 'none';
            // 总耗时（从按钮点击 / 切换天数 到此刻）
            var _totalMs = (_mdTotalStart != null) ? Math.round(performance.now() - _mdTotalStart) : null;
            if (!resp || !resp.has_data) {
                // 后端显式报错时展示错误，不能笼统显示成“暂无数据”（那会和“该窗口没数据”混淆）
                var _failText = (resp && resp.error) ? ('加载失败: ' + resp.error) : '暂无数据';
                if (loadingEl) { loadingEl.style.display = 'block'; loadingEl.textContent = _failText; }
                _mdLastData = null;
                _updateMdDebug({ api_ms: _apiMs, payload_kb: null, render_ms: null, total_ms: _totalMs });
                return;
            }
            _mdLastData = resp;
            // 计算 payload 大小（KB）
            var _payloadKb = null;
            try { _payloadKb = (JSON.stringify(resp).length / 1024).toFixed(1); } catch (_) {}
            _updateMdDebug({ api_ms: _apiMs, payload_kb: _payloadKb, render_ms: null, total_ms: _totalMs });
            // 渲染并计时
            var _renderStart = performance.now();
            _renderMdCharts(resp);
            var _renderMs = Math.round(performance.now() - _renderStart);
            // 渲染后再算一次总耗时
            _totalMs = (_mdTotalStart != null) ? Math.round(performance.now() - _mdTotalStart) : null;
            _updateMdDebug({ api_ms: _apiMs, payload_kb: _payloadKb, render_ms: _renderMs, total_ms: _totalMs });
            // 更新标题
            var titleEl = document.getElementById('md-title');
            if (titleEl) titleEl.textContent = _mdTitleText();
        }).catch(function(err) {
            if (token !== _mdRequestSeq) return;   // 旧请求失败同样不得污染新弹窗
            if (loadingEl) loadingEl.textContent = '加载失败: ' + (err.message || err);
            console.error('[MarketDragon] fetch error:', err);
        });
    }

    /** 标题区只显示刷新摘要；性能细节统一进入 WiFi 调试弹窗。 */
    function _updateMdDebug(info) {
        var el = document.getElementById('md-debug-info');
        if (!el) return;
        if (info.render_ms == null || !window.PanelHeader || !window.DebugPopover) return;
        var key = 'market-dragon-popup';
        var track = PanelHeader.trackRefreshInterval(key);
        var refreshAt = new Date(track.nowTs).toTimeString().slice(0, 8);
        el.innerHTML = PanelHeader.buildDebugInfoHtml({
            timeText: '刷新 ' + refreshAt,
            refreshCount: PanelHeader.trackRefreshCount(key),
            intervalStr: track.intervalStr,
            wifiHtml: DebugPopover.iconHtml({delayS: null}),
        });
        DebugPopover.attach(_mdWrapperEl, {
            api_ms: info.api_ms,
            payload_kb: info.payload_kb,
            render_ms: info.render_ms,
            total_ms: info.total_ms,
        });
    }

    function _renderMdCharts(data) {
        var container = document.getElementById(_mdDragonChartKey);
        if (!container) return;

        var CMP = window.ConceptMetricsPopup;
        if (!CMP || typeof CMP.renderDragonChart !== 'function') {
            container.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;' +
                'height:100%;color:#999;font-size:13px;">ConceptMetricsPopup 未加载</div>';
            return;
        }

        CMP.renderDragonChart(container, data, {
            rgHostSelector: _mdSettings ? _mdSettings.nameHostSelector : '#md-dt-name-host',
            zoomHostSelector: _mdSettings ? _mdSettings.zoomHostSelector : '#md-dt-zoom-host',
            showStrong10cm: true,
            title10cmStrong: '10厘米强势龙头走势',
            title10d: '龙头走势 · 10日龙（全市场分市场）',
            title30d: '龙头走势 · 30日龙（全市场分市场）',
            baseHeight: 900,
            zoomedHeight: 1440
        });
    }

    // ====== 取数（走查0703：/api/concept_radar 独立接口 + ETag，调用方=壳主轮询 & ChartsSection 切级别） ======

    /** 拉概念雷达数据。返回雷达 payload（含 _fetchMeta 供调试面板显示版本/304）或 null（403/异常）。
     *  ETag：URL 相同且有缓存才带 If-None-Match；304 → 复用缓存 payload（_fetchMeta 更新为 304）。 */
    async function fetchRadarData(tradeDate) {
        if (typeof window === 'undefined' || !window.QP || !window.QP.fetchJson) return null;
        var url = '/api/concept_radar?trade_date=' + encodeURIComponent(tradeDate || '');
        try {
            var data = await window.QP.fetchJson(url, {
                metrics: true, silent403: true,
                etag: (_fetchLastUrl === url && !!_fetchLastPayload),
            });
            if (data === window.QP.NOT_MODIFIED) {
                // 304：数据没变——复用缓存；fetchMeta 已被 qp_fetch 更新为 304，面板显示真实状态
                if (_fetchLastPayload) {
                    _fetchLastPayload._fetchMeta = window.QP.fetchMeta ? window.QP.fetchMeta(url) : null;
                }
                return _fetchLastPayload;
            }
            _fetchLastUrl = url;
            _fetchLastPayload = data;
            if (data) data._fetchMeta = window.QP.fetchMeta ? window.QP.fetchMeta(url) : null;
            return data;
        } catch (e) {
            return null;   // 背景取数：403 游客/网络异常静默（保留已渲染雷达）
        }
    }

    // ====== 公开 API ======
    // 全市场龙走势按钮（按钮在 tab_sentiment.html 静态 HTML 中）
    // 用 DOM 元素引用而非布尔 flag：按钮被意外重建后引用失配 → 自动重新绑定
    var _mdBtnEl = null;
    function _tryBindMdBtn() {
        var btn = document.getElementById('market-dragon-trend-btn');
        if (!btn) { _mdBtnEl = null; return; }
        if (btn === _mdBtnEl) return;  // 同一元素，已绑定
        // 点击时实时读取宿主日期（与壳取数同源），不缓存渲染时快照；'实时'/空保持截至最新。
        btn.addEventListener('click', function () { _openMarketDragonPopup(_staticHostTradeDate()); });
        _mdBtnEl = btn;
    }

    return {
        render: render,
        computeStretchPctRank: computeStretchPctRank,
        // 题材强度名次小标签（1 酒红、2～3 深紫、4～6 淡紫、7～10 红）：A股盯盘的关注 / 所有概念复用，不另写一套颜色（2026-11-03）
        strengthRankTag: strengthRankTag,
        fetchRadarData: fetchRadarData,
        // tradeDate：宿主当前有效交易日（可选；'实时'/空/非字符串 = 截至最新；
        // 显式但无法识别或日历上不存在的日期 = 本地报错且不发请求，不退化成最新）
        openMarketDragonPopup: _openMarketDragonPopup,
        tryBindMdBtn: _tryBindMdBtn,
    };
    }

    var defaultInstance = createInstance();
    defaultInstance.createInstance = createInstance;
    return defaultInstance;
})();
