// 概念区 — 概念面板 + 概念成分股 + 子概念联动（R1 Phase 4 从 tab_sentiment.js 模块 J 原样迁出）
// 模式与 watchlist_panel.js / filter_table_panel.js 同构：壳只传 ctx + 转发雷达回调，
// 概念列表/选中态/成分股渲染/右键菜单全部在本模块内闭环。
//
// 搬家军规（R1 方案 §二）：逐行原样迁移，行为字节级等价——
// - async 竞态守卫（原 this.currentSector / _selectedConcept 判断）逐行保留，仅改读 ctx / 模块变量
// - _selectedConcept 及伴生（_activeParentCode/Name/_activeSubConcepts）整组归本模块（方案 §六 Phase 4）
// - localStorage key（sentiment-concept-panel-open、concept-stocks_sort）/ DOM id 一个不变
// - 壳保留 switchToSector（sector 路由核心）与 _radarData（本模块经 ctx.getRadarData 兜底查概念名）
//
// 对外接口（壳调用点一一对应；每个入口末参 ctx，传入即更新模块内引用）：
//   initToggle(ctx) / fetchConceptList(ctx) / renderStocks(ctx) / refreshStocks(ctx)
//   openActiveReason(row, ctx)：近期活跃题材下钻（正式成分 ∩ 短线活跃成员），本页「概念成分股」唯一入口
//   openInPopup(concept, ctx, anchor)：概念列表、概念雷达、关注概念点概念 → 个股弹窗「概念进来」
// 2026-10-24 起整体情绪点概念改为打开个股弹窗（方案「个股与概念弹窗统一」第六节）：概念列表、雷达、关注概念与
// 前排龙种 / 涨速榜的今昨概念格（后者走全站概念左键委托）都不再切到「概念成分股」；该页只留给活跃题材下钻
// （要看活跃原因列与短线成员交集，弹窗里没有），按名字打开成分股、雷达行进成分股的旧入口随之删除。
window.ConceptSection = (function () {
    'use strict';

    var _ctx = null;                    // 壳上下文（getCurrentSector/getTradeDate/switchToSector/getRadarData）

    // ====== 状态（原 SentimentTab 实例变量原样迁入） ======
    var _conceptList = [];              // 概念列表缓存
    var _selectedConcept = null;        // 当前选中的概念 {code, name, parent_code?}
    var _conceptSort = null;            // 概念列表排序 {col, dir}，null=默认强度降序
    var _conceptLastFetch = 0;          // 概念列表上次请求时间戳
    var _conceptFetchInterval = 30000;  // 概念列表刷新间隔 30s
    var _conceptLastFetchDate = null;   // 上次请求的交易日（切日期强制刷新）
    var _conceptListApiMs = null;       // 概念列表 API 耗时（debug 信息用）
    var _conceptListPayloadKb = null;   // 概念列表 payload KB（debug 信息用）
    var _conceptFetchDate = null;       // 概念快照的真实来源日期 fetch_date（标题展示用）
    var _conceptStocksData = null;      // 概念成分股数据缓存
    var _csLastUrl = null;              // R3-P2：上次成功取数的完整 URL（ETag 重验资格判据）
    // Review12：概念成分股排序态不再用实例变量，改走 StockTableRenderer 的 localStorage（key=concept-stocks_sort）
    var _conceptToggleInit = false;     // toggle 按钮是否已初始化
    var _activeSubConcepts = null;      // 当前生效的子概念列表 [{concept_code, concept_name, stock_count}]
    var _activeParentCode = null;       // 当前子概念所属的一级概念 code
    var _activeParentName = null;       // 当前子概念所属的一级概念 name（供成分股页一级概念展示区）
    var _csApiMs = null;                // 成分股接口浏览器端耗时（DebugPopover 展示）
    var _csPayloadKb = null;
    var _csRefreshSource = 'init';      // R3.1：本次刷新触发源 'init'|'poll'|'sse'（调试面板展示）
    var _csEverPainted = false;         // R3.1：是否已成功渲染过（区分首次 init 与后续 poll）
    var _csRenderer = null;             // StockTableRenderer 实例（排序态走其 localStorage）
    var _csRendererQuick = null;        // 建渲染器时换手按钮开没开（变了就重建）
    var _csSortHost = null;             // 当前排序事件宿主（sector DOM 重建时释放旧宿主）
    var _activeReasonContext = null;     // 活跃题材下钻：用于与正式概念成分求交集的短期活跃成员元数据
    var _activeReasonSortEnabled = false; // 活跃原因两态排序：false=接口原序，true=交易日新→旧且涨停优先


    // ==================== 概念面板（可折叠 4 列表格） ====================

    /** 初始化概念面板的展开/折叠按钮（默认展开，localStorage 记忆状态） */
    function _initConceptToggle() {
        if (_conceptToggleInit) return;
        _conceptToggleInit = true;
        const btn = document.getElementById('concept-toggle-btn');
        const panel = document.getElementById('concept-panel-container');
        if (!btn || !panel) return;

        const STORAGE_KEY = 'sentiment-concept-panel-open';
        const applyState = (open) => {
            if (open) {
                panel.style.display = 'flex';
                btn.classList.add('active');
                btn.title = '收起概念列表';
            } else {
                panel.style.display = 'none';
                btn.classList.remove('active');
                btn.title = '展开概念列表';
            }
            if (window.MarketOverviewPanel && MarketOverviewPanel.syncSizes) {
                window.requestAnimationFrame(MarketOverviewPanel.syncSizes);
            }
        };

        // 恢复上次状态（默认展开）
        const saved = localStorage.getItem(STORAGE_KEY);
        const isOpen = saved !== null ? (saved === '1') : true;
        applyState(isOpen);
        if (isOpen) _fetchConceptList();

        btn.addEventListener('click', () => {
            const currentlyOpen = panel.style.display !== 'none';
            const nextOpen = !currentlyOpen;
            localStorage.setItem(STORAGE_KEY, nextOpen ? '1' : '0');
            applyState(nextOpen);
            if (nextOpen) _fetchConceptList();
        });
    }

    /** 按 30s 间隔获取概念列表，渲染到概念面板 */
    async function _fetchConceptList() {
        const panel = document.getElementById('concept-panel-container');
        if (!panel || panel.style.display === 'none') return;  // 折叠中不请求
        const now = Date.now();
        const currentTd = _ctx.getTradeDate() || '';
        if (now - _conceptLastFetch < _conceptFetchInterval && _conceptList.length > 0 && _conceptLastFetchDate === currentTd) return;
        _conceptLastFetch = now;
        _conceptLastFetchDate = currentTd;

        try {
            const td = currentTd;
            const url = '/api/concept_list?trade_date=' + td;
            // R2-P4：接统一取数层（raw 保信封自查，403 游客/闸门容错内置）
            var _fetchStart = performance.now();
            const result = await QP.fetchJson(url, { raw: true });
            if (!result.success) return;
            // data 结构: {fetch_date: 'YYYY-MM-DD'|null, list: [...]}
            const data = result.data || {};
            const list = data.list || [];
            _conceptList = list;
            _conceptFetchDate = data.fetch_date || null;
            // 记录 API 耗时 + 数据体积（title bar debug 信息用）
            _conceptListApiMs = Math.round(performance.now() - _fetchStart);
            try { _conceptListPayloadKb = (JSON.stringify(list).length / 1024).toFixed(1); } catch (_) {}
            _renderConceptTable();
        } catch (e) {
            console.warn('[concept] 概念列表获取失败:', e);
        }
    }

    /** 排序后的概念列表（三击排序：升→降→取消，默认按强度降序） */
    function _conceptOrderedList() {
        const list = (_conceptList || []).slice();
        const s = _conceptSort;  // {col, dir} | null
        if (!s) {
            // 默认按强度降序
            list.sort((a, b) => (b.strength || 0) - (a.strength || 0));
            return list;
        }
        const num = (v) => (v == null || v === '' || isNaN(+v)) ? null : +v;
        list.sort((a, b) => {
            const va = num(a[s.col]), vb = num(b[s.col]);
            if (va == null && vb == null) return 0;
            if (va == null) return 1;
            if (vb == null) return -1;
            return s.dir === 'asc' ? (va - vb) : (vb - va);
        });
        return list;
    }

    /** 渲染概念 4 列表格 */
    function _renderConceptTable() {
        const container = document.getElementById('concept-panel-content');
        if (!container) return;
        const list = _conceptList;
        if (!list || list.length === 0) {
            container.innerHTML = '<div style="padding:16px;color:#888;">概念列表暂无数据</div>';
            return;
        }

        const ordered = _conceptOrderedList().slice(0, 80);
        const sort = _conceptSort;

        // 红绿色函数：涨红跌绿（中国股市惯例）
        const redGreen = (val) => {
            if (val == null) return '#333';
            return +val >= 0 ? '#c0392b' : '#27ae60';  // 正=红涨, 负=绿跌
        };

        // 金额格式化（亿为单位）
        const fmtAmt = (v) => {
            if (v == null || v === 0) return '—';
            const yi = v / 1e8;
            if (Math.abs(yi) >= 1) return yi.toFixed(1) + '亿';
            return (v / 1e4).toFixed(0) + '万';
        };

        // 表头渲染（含排序箭头）
        // CONCEPT_SORTABLE：可排序列 → 预设「从好到坏」方向。
        //   涨幅/强度/主力净流入 = desc（从大到小）；概念名不在其中 → 不可排序。
        //   首次点击用预设方向；三态循环：desc → asc → 取消（回到默认强度降序）。
        const CONCEPT_SORTABLE = { change_pct: 'desc', strength: 'desc', main_inflow: 'desc' };
        const sortArrow = (col) => {
            if (!sort || sort.col !== col) return '';
            return sort.dir === 'asc' ? ' ▲' : ' ▼';
        };
        const TH = (col, label) => {
            const arrow = sortArrow(col);
            const activeStyle = (sort && sort.col === col) ? 'background:#ede9fe;color:#4f46e5;font-weight:700;' : '';
            const sortable = !!CONCEPT_SORTABLE[col];
            const cls = sortable ? 'cp-sort' : '';
            const cursor = sortable ? 'cursor:pointer;' : '';
            return '<th class="' + cls + '" data-col="' + col + '" style="padding:2px 3px;font-size:13px;' + cursor + activeStyle + '">' + label + arrow + '</th>';
        };

        // ── 两行标题：上行=概念列表+共X概念，下行=debug指标 ──
        var _clApiMs = _conceptListApiMs;
        var _clPayloadKb = _conceptListPayloadKb;
        var _clWifiHtml = (typeof window.DebugPopover !== 'undefined')
            ? window.DebugPopover.iconHtml({ delayS: null }) : '';
        var _clTrack = window.PanelHeader && PanelHeader.trackRefreshInterval
            ? PanelHeader.trackRefreshInterval('concept-list')
            : {intervalStr: null, nowTs: Date.now()};
        var _clRefreshHtml = window.PanelHeader && PanelHeader.buildDebugInfoHtml
            ? PanelHeader.buildDebugInfoHtml({
                timeText: '刷新 ' + new Date(_clTrack.nowTs).toTimeString().slice(0, 8),
                refreshCount: PanelHeader.trackRefreshCount('concept-list'),
                intervalStr: _clTrack.intervalStr,
                wifiHtml: _clWifiHtml,
            }) : _clWifiHtml;

        var _titleEl = document.getElementById('concept-panel-title');
        if (_titleEl) {
            // 数据来源日期（fetch_date）：展示概念快照真实来自哪天。
            // 选历史日但表里没这天快照时会 fallback 到不相干的更早/更晚快照，
            // 显示真实来源日期能让这个缺口一眼可见（与用户选的 trade_date 不一致即异常）。
            var _fdHtml = (_conceptFetchDate != null)
                ? '<span style="color:#6b7280;font-size:12px;">数据日期 ' + _conceptFetchDate + '</span>'
                : '';
            _titleEl.innerHTML =
                '<div style="display:flex;align-items:center;gap:8px;">'
                + '<span style="font-size:15px;font-weight:700;color:#4f46e5;">概念列表</span>'
                + '<span style="color:#888;font-size:12px;">共' + list.length + '概念，展示前' + ordered.length + '</span>'
                + _fdHtml
                + '</div>'
                + '<div style="display:flex;align-items:center;gap:4px;font-size:12px;color:#9ca3af;margin-top:2px;">'
                + _clRefreshHtml
                + '</div>';
        }

        let html = '';

        // 表头 padding 紧凑：上下 2px 左右 3px；表宽按内容最紧凑，不铺满面板（UI-LAYOUT-004）
        html += '<table class="concept-list-table">';
        html += '<thead><tr>';
        html += TH('concept_name', '概念');
        html += TH('change_pct', '涨幅');
        html += TH('strength', '强度');
        html += TH('main_inflow', '主力净流入');
        html += '</tr></thead><tbody>';

        // 强度档位着色
        const strengthColor = (s) => {
            if (s >= 20000) return '#7c3aed';  // 紫（极强）
            if (s >= 10000) return '#e03131';  // 红（强）
            if (s >= 5000) return '#e8590c';   // 橙（较强）
            if (s >= 2000) return '#f08c00';   // 黄
            return '#868e96';                   // 灰
        };

        // 选中状态：code 直接匹配 或 子概念选中时父行半选态
        const sel = _selectedConcept;
        const selCode = sel ? String(sel.code) : '';
        const selParent = sel ? String(sel.parent_code || '') : '';

        ordered.forEach((c, idx) => {
            const rowCode = String(c.concept_code || '');
            const isDirect = rowCode === selCode;           // 自身被选中（紫底白字）
            const isParent = rowCode === selParent;         // 子概念被选中 → 父行同样紫底白字
            const pct = c.change_pct != null ? +c.change_pct : null;
            const pctStr = pct != null ? (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%' : '—';
            const inflow = c.main_inflow != null ? +c.main_inflow : null;
            const pctColor = pct != null ? redGreen(pct) : '#868e96';
            const inflowColor = inflow != null ? redGreen(inflow) : '#868e96';
            const strColor = strengthColor(c.strength || 0);
            const dotColor = strengthColor(c.strength || 0);

            const rowCls = isDirect || isParent ? 'cp-row cp-selected'
                : (idx % 2 === 0 ? 'cp-row cp-even' : 'cp-row cp-odd');

            // 概念名左侧强度色点
            const dotHtml = '<span class="cp-strength-dot" style="background:' + dotColor + ';"></span>';

            html += '<tr class="' + rowCls + '" data-code="' + c.concept_code + '" data-name="' + (c.concept_name || '') + '" data-level="' + (c.level || 'L1') + '" style="cursor:pointer;">'
                + '<td style="text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:95px;padding:2px 3px;font-size:13px;">'
                + dotHtml + '<span class="cp-name">' + (c.concept_name || '') + '</span></td>'
                + '<td style="text-align:center;white-space:nowrap;font-weight:600;font-size:13px;padding:2px 3px;color:' + pctColor + ';">' + pctStr + '</td>'
                + '<td style="text-align:center;white-space:nowrap;font-weight:600;font-size:13px;padding:2px 3px;color:' + strColor + ';">' + (c.strength || 0) + '</td>'
                + '<td style="text-align:center;white-space:nowrap;font-weight:600;font-size:13px;padding:2px 3px;color:' + inflowColor + ';">' + fmtAmt(inflow) + '</td>'
                + '</tr>';
        });
        html += '</tbody></table>';
        container.innerHTML = html;

        // WiFi 图标绑定 DebugPopover（绑在 #concept-panel-title 上）
        if (typeof window.DebugPopover !== 'undefined' && _titleEl) {
            window.DebugPopover.attach(_titleEl, {
                api_ms: _clApiMs,
                payload_kb: _clPayloadKb,
                render_ms: null,
            });
        }

        // 行点击（2026-10-24）：整行打开个股弹窗的「概念进来」（不再切到概念成分股）
        container.querySelectorAll('.cp-row').forEach(row => {
            row.addEventListener('click', (e) => {
                if (e.target.closest('.cp-sort')) return;
                _openInPopup({ code: row.dataset.code, name: row.dataset.name }, row);
            });
            // 右键菜单
            row.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                _showConceptContextMenu(e, row.dataset.code, row.dataset.name, row.dataset.level);
            });
        });

        // 绑定表头排序事件（三击循环：desc → asc → 取消）
        container.querySelectorAll('.cp-sort').forEach(th => {
            th.addEventListener('click', (e) => {
                e.stopPropagation();
                const col = th.dataset.col;
                const defaultDir = CONCEPT_SORTABLE[col] || 'desc';
                if (!_conceptSort || _conceptSort.col !== col) {
                    // 首次点击：用该列预设的「从好到坏」方向（涨幅/强度/主力净流入 = desc）
                    _conceptSort = { col, dir: defaultDir };
                } else if (_conceptSort.dir === defaultDir) {
                    // 第二次点击：反向
                    _conceptSort = { col, dir: defaultDir === 'desc' ? 'asc' : 'desc' };
                } else {
                    // 第三次点击：取消排序（回到默认强度降序）
                    _conceptSort = null;
                }
                _renderConceptTable();
            });
        });
    }


    /** 右键菜单：统一概念右键菜单（加入关注概念 / 近期走势），由 ConceptContextMenu 提供 */
    function _showConceptContextMenu(e, code, name, level) {
        if (window.ConceptContextMenu) {
            window.ConceptContextMenu.show(e, {
                code: code, name: name, level: level || '', source: 'concept-list',
            });
        }
    }

    /** 查找概念名：先查 _conceptList（概念面板数据），再查雷达数据（经 ctx.getRadarData）兜底。
     *  概念面板折叠时 _conceptList 可能为空，但雷达始终可见，故需两路查找。 */
    function _conceptNameLookup(code) {
        if (!code) return '';
        // 优先 _conceptList（概念面板数据，最全）
        const fromList = _conceptList.find(c => String(c.concept_code) === String(code));
        if (fromList && fromList.concept_name) return fromList.concept_name;
        // 兜底雷达数据 rows（壳持有 _radarData 只读缓存，始终有）
        const radarData = _ctx.getRadarData();
        if (radarData && radarData.rows) {
            const fromRadar = radarData.rows.find(r => String(r.concept_code) === String(code));
            if (fromRadar && fromRadar.concept_name) return fromRadar.concept_name;
        }
        return '';
    }

    /** 点概念打开个股弹窗的「概念进来」（2026-10-24）：中间列表是该概念的成分股；交易日由弹窗按页面日期取。
     *  弹窗没加载时不做任何事（返回 false）。 */
    function _openInPopup(concept, anchor) {
        var popup = window.StockMarketPopup;
        if (!concept || !concept.code || !popup || typeof popup.openConcept !== 'function') return false;
        popup.openConcept({ conceptCode: String(concept.code), conceptName: concept.name || '', anchor: anchor || null });
        return true;
    }

    /** 点击概念（子概念标签 / 活跃题材下钻）→ 选中并展示成分股（无 toggle 逻辑：用户手动切 tab 即可离开）。 */
    function _onConceptClick(concept, options) {
        if (!options || !options.preserveActiveReason) {
            _activeReasonContext = null;
            _activeReasonSortEnabled = false;
        }
        // concept = { code, name, parent_code? }
        // 选中概念；子概念列表保持不变（同一父级下的兄弟）
        _selectedConcept = concept;
        _conceptStocksData = null;
        // 不重置 sort：同父级下切子概念保持排序状态
        // 若选中的是子概念，确保 active 指向其父级；若无父级（L1），自身即为父级
        if (concept.parent_code) {
            _activeParentCode = concept.parent_code;
            _activeParentName = _conceptNameLookup(concept.parent_code);
        } else {
            // Review8-Fix：L1 概念自身即为父级，需设置以便一级题材区域展示
            // 若切换到不同的 L1（非子概念竖列「回到父级」），清除旧 L1 的子概念竖列
            if (_activeParentCode && String(_activeParentCode) !== String(concept.code)) {
                _activeSubConcepts = null;
            }
            _activeParentCode = concept.code;
            _activeParentName = concept.name || '';
        }
        // 重新渲染概念表格以更新高亮
        _renderConceptTable();
        // 自动切换到概念成分股 Tab
        _ctx.switchToSector('概念成分股');
    }


    // ==================== 概念成分股表格 ====================

    /** 渲染概念成分股表格（tab 切换到「概念成分股」或主轮询时调用）。 */
    async function _renderConceptStocks() {
        if (_ctx.getCurrentSector() !== '概念成分股') return;
        const outer = document.getElementById('sector-table-container');
        if (!outer) return;

        // 确保子容器存在（容器隔离：bindSortEvents 绑在子容器上，切 sector 时自动销毁）
        if (!document.getElementById('cs-table-container')) {
            outer.innerHTML = '<div id="cs-table-container"></div>';
        }
        const container = document.getElementById('cs-table-container');

        const concept = _selectedConcept;
        if (!concept || !concept.code) {
            container.innerHTML = '<div style="padding:16px;color:#888;">请在上方概念列表中点击一个概念查看成分股</div>';
            // 即使本轮没有触发器，也让公共组件清理已经脱离 DOM 的旧浮层。
            _bindConceptHelp(container);
            return;
        }

        // 普通概念表可复用同日缓存；活跃题材下钻必须每轮按源版本反拉，
        // 否则首次点击时冻结的短线成员会一直遮住后来涨停的股票。
        const currentTradeDate = _ctx.getTradeDate() || '';
        let prevData = null;   // R3-P2：清缓存前留档——304（版本没变）时恢复重绘，免费享受实时轮询省流
        if (_conceptStocksData) {
            const cachedDate = _conceptStocksData.trade_date || '';
            if (cachedDate === currentTradeDate && !_activeReasonContext) {
                _conceptPaint();
                return;
            }
            // 日期变化或活跃题材上下文刷新：清缓存前留档，供 304 复用。
            prevData = _conceptStocksData;
            _conceptStocksData = null;
        }

        // 新建 UI 时展示加载中
        const existed = !!container.querySelector('#concept-stocks-root');
        if (!existed) {
            container.innerHTML = '<div id="concept-stocks-root"><div style="padding:16px;color:#888;">加载中...</div></div>';
        }

        try {
            const td = _ctx.getTradeDate() || '';
            const url = _activeReasonContext
                ? '/api/active_concept_members?concept_code=' + concept.code + '&trade_date=' + td
                : '/api/concept_stocks?concept_code=' + concept.code + '&trade_date=' + td;
            // R2-P4：接统一取数层（metrics 注入 _api_ms/_payload_kb，403 游客/闸门容错内置）
            // R3-P2：ETag 条件请求——仅当留档缓存正是本 URL 上次的响应才重验（切概念/切日期时 URL 变，不复用）
            const data = await QP.fetchJson(url, { metrics: true, etag: (prevData != null && _csLastUrl === url) });
            if (data === QP.NOT_MODIFIED) {
                // HTTP 304：版本没变——恢复留档缓存重绘（保留排序态），跳过整表重建
                if (_ctx.getCurrentSector() !== '概念成分股') return;
                _conceptStocksData = prevData;
                _conceptPaint();
                return;
            }
            if (data && data._api_ms != null) {
                _csApiMs = data._api_ms;
                _csPayloadKb = data._payload_kb;
            }
            if (_ctx.getCurrentSector() !== '概念成分股') return;
            _csLastUrl = url;
            if (_activeReasonContext && data) {
                // 服务端已完成正式成员 ∩ 短线成员；同步最新成员元数据，
                // 后续排序/说明不再依赖首次点击时冻结的名单。
                const nextMembers = new Map();
                (data.rows || []).forEach(function (row) {
                    const meta = row && row.active_reason_meta;
                    if (meta && meta.code) nextMembers.set(String(meta.code), Object.assign({}, meta));
                });
                _activeReasonContext.memberByCode = nextMembers;
                if (data.active_member_count != null) {
                    _activeReasonContext.activeMemberCount = Number(data.active_member_count) || 0;
                }
                _activeReasonContext.conceptMembershipIsApproximate =
                    data.concept_membership_is_approximate === true;
            }
            _conceptStocksData = data;
            _renderConceptStocksTable(data);
        } catch (e) {
            // 游客受限：QP 层已弹 toast/跳转/日期吸附，不在容器报错
            if (e && e.guestLimited) return;
            if (_ctx.getCurrentSector() !== '概念成分股') return;
            container.innerHTML = '<div style="padding:16px;color:#c0392b;">加载失败: ' + e.message + '</div>';
            _bindConceptHelp(container);
        }
    }

    /** 收到数据后渲染表格 */
    function _renderConceptStocksTable(data) {
        _conceptStocksData = data;
        _conceptPaint();
    }

    /** 返回 rows 副本用于渲染。
     *  业务筛选由后端 concept_stocks_service.py 统一负责（单一真相源，见设计方案
     *  docs/需求&专项/P2-概念成分股筛选改造/）；本函数只做渲染兜底——
     *  内存里 _conceptStocksData.rows 保留后端返回的全量（不截内存），
     *  只对 DOM 渲染做 RENDER_CAP 上限保护，防超量返回时整表画几千行卡顿。
     *  排序统一由 StockTableRenderer.buildHtml 按 localStorage 排序态完成（见 Review12）。 */
    var CONCEPT_RENDER_CAP = 300;  // DOM 渲染兜底上限（后端已做业务筛选，正常不会超；纯防长表卡顿）

    function _activeReasonAge(meta) {
        if (!meta || meta.trigger_trade_days_ago == null || meta.trigger_trade_days_ago === '') return null;
        var age = Number(meta.trigger_trade_days_ago);
        return Number.isFinite(age) && age >= 0 ? age : null;
    }

    function _activeReasonAgeTag(meta) {
        var age = _activeReasonAge(meta);
        if (age == null) return '';
        var className = age === 0
            ? 'cs-active-age-today'
            : (age === 1 ? 'cs-active-age-yesterday' : 'cs-active-age-earlier');
        var text = age === 0 ? '今天' : (age === 1 ? '昨天' : age + '天前');
        return '<span class="cs-active-age-tag ' + className + '">' + text + '</span>';
    }

    function _sortActiveReasonRows(rows) {
        return rows.map(function (row, index) { return {row: row, index: index}; })
            .sort(function (left, right) {
                var leftAge = _activeReasonAge(left.row._activeReasonMeta);
                var rightAge = _activeReasonAge(right.row._activeReasonMeta);
                if (leftAge == null && rightAge != null) return 1;
                if (leftAge != null && rightAge == null) return -1;
                if (leftAge != null && rightAge != null && leftAge !== rightAge) return leftAge - rightAge;
                var leftType = String((left.row._activeReasonMeta || {}).last_trigger_type || '');
                var rightType = String((right.row._activeReasonMeta || {}).last_trigger_type || '');
                var leftPriority = leftType === '涨停' ? 0 : (leftType === '炸板' ? 1 : 2);
                var rightPriority = rightType === '涨停' ? 0 : (rightType === '炸板' ? 1 : 2);
                return leftPriority !== rightPriority ? leftPriority - rightPriority : left.index - right.index;
            })
            .map(function (item) { return item.row; });
    }

    function _conceptOrderedRows() {
        const data = _conceptStocksData;
        if (!data) return [];
        const all = (data.rows || []).map(function (row) {
            var copy = Object.assign({}, row);
            if (_activeReasonContext) {
                copy._activeReasonMeta = _activeReasonContext.memberByCode.get(String(copy.code || '')) || null;
                copy._isActiveReasonShort = !!copy._activeReasonMeta;
            }
            return copy;
        });
        if (_activeReasonContext) {
            var activeRows = all.filter(function (row) { return row._isActiveReasonShort; });
            if (_activeReasonSortEnabled) return _sortActiveReasonRows(activeRows);
            return _csRenderer ? _csRenderer.sortRows(activeRows, _csRenderer.getSort()) : activeRows;
        }
        return all.length > CONCEPT_RENDER_CAP ? all.slice(0, CONCEPT_RENDER_CAP) : all;
    }

    // 涨停时间、股性、龙虎榜（2026-10-21 用户：个股表都要有）：后端 concept_stocks_service 补字段，
    // 渲染、表头、排序借看盘表（今日拉升）那一份，与今日涨停等表同一套着色。龙虎榜跟在 30日偏离右边，股性跟在强榜右边。
    // 2026-11-10 用户定（全站个股表统一）：涨停时间是「今 / 昨」双层表头、放在封流比右边，昨连、今连合成「连板」双层表头（昨左今右）。
    // 本表没有列设置，股性照常显示（全站「股性默认收起」只对带列设置的表）。
    var KEY_COLS = ['last_zt_time', 'prev_last_zt_time', '股性', '龙虎榜'];
    var ZT_TIME_COLS = ['last_zt_time', 'prev_last_zt_time'];

    /** 概念成分股专用列配置：不影响复用同一基础样式的“我的关注”。 */
    function _makeConceptStockStyle(WS) {
        var cols = (WS.COL_ORDER || []).filter(function (col) { return col !== 'price'; });
        var fdIndex = cols.indexOf('ts_fd_amount');
        if (fdIndex >= 0) cols.splice(fdIndex + 1, 0, 'price');
        // 封流比今、昨两个子列（2026-11-16 用户：全站对齐涨速榜），昨封流由后端 concept_stocks_service 放进 cols
        cols = WS.withFdRatioAfterFd(WS.withFreeMvAfterPrice(cols).concat(['prev_fd_free_ratio']));
        var FT = window.FilterTableStyles && window.FilterTableStyles.intraday_abn;
        if (!FT) return Object.assign({}, WS, {COL_ORDER: cols, storageKey: 'concept-stocks'});
        var insertAfter = function (list, adds, anchor) {
            var rest = list.filter(function (col) { return adds.indexOf(col) < 0; });
            var at = rest.indexOf(anchor);
            Array.prototype.splice.apply(rest, [at >= 0 ? at + 1 : rest.length, 0].concat(adds));
            return rest;
        };
        cols = insertAfter(insertAfter(cols, ['龙虎榜'], 'offset_30d'), ['股性'], 'strong_days');
        cols = insertAfter(cols, ZT_TIME_COLS, ['prev_fd_free_ratio', 'fd_free_ratio', 'ts_fd_amount'].filter(function (col) {
            return cols.indexOf(col) >= 0;
        })[0]);
        var head = {}, sortable = {};
        KEY_COLS.forEach(function (col) {
            head[col] = FT.HEAD_MAP[col] || col;
            if (FT.SORTABLE[col]) sortable[col] = FT.SORTABLE[col];
        });
        Object.assign(head, {last_zt_time: '今', prev_last_zt_time: '昨', prev_lb: '昨', today_lb: '今', fd_free_ratio: '今', prev_fd_free_ratio: '昨'});
        Object.assign(sortable, {last_zt_time: 'asc', prev_last_zt_time: 'asc', fd_free_ratio: 'desc', prev_fd_free_ratio: 'desc'});
        var baseHeaderBg = WS.headerBg;
        return Object.assign({}, WS, {
            COL_ORDER: cols,
            HEAD_MAP: Object.assign({}, WS.HEAD_MAP, head),
            // 总表头白底、子列今橙昨蓝，连板子列表头左右各 3px（2026-11-10 用户）
            HEADER_GROUPS: [{label: '封流比', columns: ['fd_free_ratio', 'prev_fd_free_ratio'], bg: ''},
                {label: '涨停时间', columns: ZT_TIME_COLS, bg: ''},
                {label: '连板', columns: ['prev_lb', 'today_lb'], bg: '', leafThPadding: '0 3px'}],
            headerBg: function (field) {
                var own = {last_zt_time: 'ORANGE_NORMAL', today_lb: 'ORANGE_NORMAL', prev_last_zt_time: 'BLUE_3', prev_lb: 'BLUE_3',
                    prev_fd_free_ratio: 'BLUE_3'}[field];
                return own ? window.QP.c(own) : baseHeaderBg(field);
            },
            SORTABLE: Object.assign({}, WS.SORTABLE, sortable),
            NON_SORTABLE: Object.assign({}, WS.NON_SORTABLE || {}, {'龙虎榜': true}),
            HEAD_HELP: Object.assign({}, WS.HEAD_HELP || {}, FT.HEAD_HELP && FT.HEAD_HELP['股性'] ? {'股性': FT.HEAD_HELP['股性']} : {}),
            renderCell: function (col, val, row) {
                return KEY_COLS.indexOf(col) >= 0 ? FT.renderCell(col, val, row) : WS.renderCell(col, val, row);
            },
            sortValueExtractor: function (col, val, row) {
                if (KEY_COLS.indexOf(col) >= 0) return FT.sortValueExtractor(col, val, row);
                return typeof WS.sortValueExtractor === 'function' ? WS.sortValueExtractor(col, val, row) : val;
            },
            storageKey: 'concept-stocks',
        });
    }

    var CONCEPT_HELP_KEY = 'concept-stocks-display';

    function _bindConceptHelp(root, htmlByKey) {
        if (!window.HelpPopover || typeof window.HelpPopover.bind !== 'function') return;
        window.HelpPopover.bind(root, htmlByKey ? {htmlByKey: htmlByKey} : undefined);
    }

    // 业务模块只提供说明内容；浮层节点、定位、字号和交互统一交给
    // HelpPopover。动态数字仍在每次绘制时更新，但不会再把卡片放回文档流。
    function _buildConceptStockHelpHtml(data, orderedRows) {
        var context = _activeReasonContext;
        var html = '<div class="qp-help-title">📋 成分股展示规则</div>';
        if (context) {
            if (context.conceptMembershipIsApproximate) {
                html += '<div class="qp-help-note cs-active-reason-approximate-help">'
                    + '⚠️ 历史日的成分股是后来的快照，可能和当天有出入。</div>';
            }
            html += '<div class="qp-help-intro">从活跃题材点进来，只列这个题材里最近涨停或炸板过的股。</div>'
                + '<div class="qp-help-list">'
                + '<div class="qp-help-item"><span class="qp-help-key">本次展示</span><span class="qp-help-desc">活跃成员 <b>'
                + (context.activeMemberCount != null ? context.activeMemberCount : context.memberByCode.size) + '</b> 只，在概念里的 <b>' + orderedRows.length
                + '</b> 只 / 全概念 <b>' + (data.total_count || 0) + '</b> 只。</span></div>'
                + '<div class="qp-help-item"><span class="qp-help-key">想看全部</span><span class="qp-help-desc">点中间概念列表里的同名概念。</span></div>'
                + '</div>';
            return html;
        }
        return html
            + '<div class="qp-help-intro">大概念股票太多，只列下面几类：</div>'
            + '<div class="qp-help-list">'
            + '<div class="qp-help-item"><span class="qp-help-key">有封单</span><span class="qp-help-desc">涨停、跌停的全列。</span></div>'
            + '<div class="qp-help-item"><span class="qp-help-key">涨幅前 80</span><span class="qp-help-desc">今天涨得最多的一批。</span></div>'
            + '<div class="qp-help-item"><span class="qp-help-key">偏离前 20</span><span class="qp-help-desc">10 日、30 日偏离最高的各 20 只。</span></div>'
            + '<div class="qp-help-item"><span class="qp-help-key">当前数量</span><span class="qp-help-desc">共展示 <b>' + (data.stock_count || 0)
            + '</b> 只 / 全概念 <b>' + (data.total_count || 0) + '</b> 只。</span></div>'
            + '</div>'
            + '<div class="qp-help-note">排序只在这些股里排，要看全部用看盘表。</div>';
    }

    /** 画表格（含左侧子概念竖列） */
    function _conceptPaint() {
        var renderStart = performance.now();
        const WS = window.WatchlistStyle;
        const data = _conceptStocksData;
        // 容器隔离：使用子容器 cs-table-container，bindSortEvents 绑在子容器上
        // （切 sector 时子容器随 sector-table-container.innerHTML 替换自动销毁 → handler 自然消亡）
        const tableBox = document.getElementById('cs-table-container') || document.getElementById('sector-table-container');
        if (!tableBox || !data) return;

        if (data.not_ready_reason) {
            tableBox.textContent = data.not_ready_reason;
            return;
        }

        // 换手（2026-11-27 用户：所有个股表都要有，默认不选）：本表没有列设置，标题行一个「列展示 · 换手」按钮，开关一变重建渲染器
        var FTC = window.FreeTurnoverColumn;
        var csQuick = FTC ? FTC.isQuickOn('concept-stocks') : false;
        if (_csRenderer && _csRendererQuick !== csQuick) {
            if (_csRenderer.destroy) _csRenderer.destroy();
            _csRenderer = null;
        }
        if (!_csRenderer) {
            var csStyle = _makeConceptStockStyle(WS);
            _csRenderer = new StockTableRenderer(FTC ? FTC.quickStyle(csStyle, 'concept-stocks') : csStyle);
            _csRendererQuick = csQuick;
        }
        const r = _csRenderer;
        const sort = r.getSort();

        const orderedRows = _conceptOrderedRows();
        if (orderedRows.length === 0 && !_activeReasonContext) {
            tableBox.innerHTML = '<div style="padding:16px;color:#888;">该概念暂无成分股数据</div>';
            return;
        }
        TableUtils.enrichPrevConceptRank(orderedRows);

        // ── 左侧子概念竖列（如果有） ──
        const subs = _activeSubConcepts;
        const parentCode = _activeParentCode;
        const sel = _selectedConcept;
        const selCode = sel ? String(sel.code) : '';
        let subNavHtml = '';
        if (subs && subs.length > 0 && parentCode) {
            subs.forEach(s => {
                const sc = String(s.concept_code || '');
                const isSel = sc === selCode;
                subNavHtml += '<div class="cs-sub-item' + (isSel ? ' cs-sub-sel' : '') + '" data-code="' + sc + '" data-name="' + (s.concept_name || '') + '" data-parent="' + parentCode + '" data-level="L2">'
                    + (s.concept_name || '')
                    + '<span class="cs-sub-count">' + (s.stock_count || 0) + '</span>'
                    + '</div>';
            });
        }

        // ── 右侧：标题 + 表格（StockTableRenderer 统一出核心 HTML）──
        // Review12：排序态走基类 StockTableRenderer 的 localStorage（per-table storageKey 隔离），
        // 不再用实例变量 _conceptStocksSort（原内存态刷新即丢 + 表头 class 失配导致点击无反应）。
        let html = '<div id="concept-stocks-root" style="display:flex;align-items:flex-start;gap:0;">';

        // ── 左侧：一级概念展示区 + 子概念竖列 ──
        const parentName = _activeParentName;
        const hasParentDisplay = parentName && parentCode && !_activeReasonContext;
        if (hasParentDisplay || subNavHtml) {
            html += '<div id="cs-sidebar" style="flex-shrink:0;margin-right:10px;display:flex;flex-direction:column;gap:10px;min-width:60px;">';

            // Review6-2：一级概念展示区（子概念上方，不可点击，纯展示）
            if (hasParentDisplay) {
                html += '<div id="cs-parent-nav" style="padding:10px;background:#f8f7fc;border-radius:8px;border:1px solid #e8e5f5;">'
                    + '<div style="font-size:12px;color:#a78bfa;margin-bottom:6px;font-weight:600;">一级概念</div>'
                    + '<div style="font-size:14px;color:#4f46e5;font-weight:600;padding:4px 6px;">' + parentName + '</div>'
                    + '</div>';
            }

            // 左侧子概念竖列（卡片风格）
            if (subNavHtml) {
                html += '<div id="cs-sub-nav" style="padding:10px;background:#f8f7fc;border-radius:8px;border:1px solid #e8e5f5;">'
                    + '<div style="font-size:12px;color:#a78bfa;margin-bottom:6px;font-weight:600;">子概念</div>'
                    + subNavHtml + '</div>';
            }

            html += '</div>';  // cs-sidebar
        }

        // ── 右侧：标题 + 表格（StockTableRenderer 统一出核心 HTML）──
        // 右侧面板保持独立布局边界；帮助浮层由 HelpPopover 挂到 body，不依赖这个定位祖先。
        html += '<div style="flex:1;min-width:0;position:relative;">';
        // 标题栏：刷新间隔 + 延迟统计 + WiFi + debug（统一收口到 PanelHeader）
        var _csTrack = PanelHeader.trackRefreshInterval('cs');
        var _csIntervalStr = _csTrack.intervalStr;
        var _csDelayStats = PanelHeader.calcDelayStats(data._meta, _csTrack.nowTs);
        // 成分股展示规则入口：视觉、键盘、定位和外部关闭统一由 HelpPopover 接管。
        var _csApproximateNote = _activeReasonContext
            && _activeReasonContext.conceptMembershipIsApproximate
            ? '<span class="cs-active-reason-approximate-note">后续快照，历史成分或有偏差</span>'
            : '';
        var _csHelpIcon = _csApproximateNote
            + '<button type="button" class="cs-help-toggle qp-help-toggle" data-qp-help="'
            + CONCEPT_HELP_KEY + '" data-qp-help-width="680" aria-label="查看成分股展示规则"'
            + ' aria-expanded="false" style="margin-left:4px;">?</button>';
        html += PanelHeader.buildTitleBar({
            layout: 'inline',
            titleText: (data.concept_name || '') + ' 成分股',
            titleAfterHtml: _csHelpIcon,
            tradeDate: data.trade_date,
            leftExtraHtml: FTC ? FTC.quickHtml('concept-stocks') : '',
            timeText: '刷新 ' + new Date().toTimeString().slice(0, 8),
            intervalStr: _csIntervalStr,
            refreshCount: PanelHeader.trackRefreshCount('cs'),
            apiMs: data.elapsed_ms || null,
            spanW400: true,
            wifiHtml: (typeof window.DebugPopover !== 'undefined' ? window.DebugPopover.iconHtml({ delayS: _csDelayStats ? _csDelayStats.p50_s : null }) : ''),
        });

        // 帮助内容由公共浮层在 body 下按需创建，避免说明节点参与表格布局。
        var _csHelpBody = _buildConceptStockHelpHtml(data, orderedRows);

        // StockTableRenderer 出核心表格 HTML（r 已在上方创建，排序态走其 localStorage）
        // debug 信息已在标题行右上角展示，传 null 抑制 buildHtml 内重复渲染
        var wrapped = { cols: data.cols, rows: orderedRows,
            trade_date: data.trade_date,
            elapsed_ms: null, payload_kb: null,
            total_count: data.total_count, row_count: orderedRows.length };
        var prependColumns = [
            { header: '#', cell: function (row, i) { return i + 1; }, thStyle: 'color:#888;' },
        ];
        var appendColumns = [];
        if (_activeReasonContext) {
            appendColumns.push({
                header: '<button type="button" class="cs-active-reason-sort-control'
                    + (_activeReasonSortEnabled ? ' is-active' : '')
                    + '" data-cs-active-reason-sort aria-pressed="'
                    + (_activeReasonSortEnabled ? 'true' : 'false') + '">活跃原因'
                    + (_activeReasonSortEnabled
                        ? '<span class="cs-active-reason-sort-arrow" aria-hidden="true">▼</span>' : '')
                    + '</button>',
                cell: function (row) {
                    var meta = row._activeReasonMeta;
                    if (!meta) return '';
                    var kind = String(meta.last_trigger_type || '');
                    var date = String(meta.last_trigger_date || '').slice(5);
                    var textColor = window.QP && QP.c
                        ? QP.c(kind === '炸板' ? 'BLUE_NORMAL' : 'RED_NORMAL')
                        : 'inherit';
                    return '<span class="cs-shortline-text"><span class="cs-active-trigger-text" style="color:'
                        + textColor + ';">' + (date ? date + ' ' : '') + kind + '</span>'
                        + _activeReasonAgeTag(meta) + '</span>';
                },
            });
        }
        html += r.buildHtml(wrapped, sort, {
            prependCols: prependColumns,
            appendCols: appendColumns,
            rowsAlreadySorted: !!_activeReasonContext,
            emptyMessage: _activeReasonContext
                ? '该题材当前没有同时满足正式概念成员与短期活跃条件的股票' : '该概念暂无成分股数据',
            // 概念分析列 2026-11-13 去掉（全站统一：已并进个股弹窗右下角的概念卡片）。
        });
        html += '</div>';  // right panel
        html += '</div>';  // root

        tableBox.innerHTML = html;
        if (FTC) FTC.bindQuick(tableBox, function () { _conceptPaint(); });

        // HelpPopover 会把说明浮层挂到 body（统一的 `.qp-help-popover`），并在重绘时重新绑定新触发器；
        // 这样帮助内容不会参与 tableBox 的高度和宽度计算。
        var helpMap = {};
        helpMap[CONCEPT_HELP_KEY] = _csHelpBody;
        _bindConceptHelp(tableBox, helpMap);

        var activeReasonSortControl = tableBox.querySelector('[data-cs-active-reason-sort]');
        if (activeReasonSortControl) {
            activeReasonSortControl.addEventListener('click', function () {
                _activeReasonSortEnabled = !_activeReasonSortEnabled;
                if (_activeReasonSortEnabled) r.clearSort();
                _conceptPaint();
            });
        }

        // 帮助入口已经由上面的 HelpPopover.bind 统一处理。

        // WiFi 调试面板（R3.1：+ 数据版本 / 本次请求 200|304 / 本次刷新触发源）
        _csEverPainted = true;
        if (typeof window.DebugPopover !== 'undefined') {
            var _csMeta = (window.QP && QP.fetchMeta) ? QP.fetchMeta(_csLastUrl) : null;
            window.DebugPopover.attach(tableBox, {
                api_ms: _csApiMs,
                payload_kb: _csPayloadKb,
                render_ms: performance.now() - renderStart,
                delay_stats: _csDelayStats,
                version: _csMeta ? _csMeta.etag : null,
                req_status: _csMeta ? _csMeta.status : null,
                refresh_source: _csRefreshSource,
            });
        }

        // 排序只绑定当前成分股子容器；sector DOM 重建后先释放旧宿主。
        if (_csSortHost && _csSortHost !== tableBox) r.unbindSortEvents(_csSortHost);
        _csSortHost = tableBox;
        r.bindSortEvents(tableBox, function () {
            _activeReasonSortEnabled = false;
            _conceptPaint();
        });

        // 绑定子概念列点击事件 + 右键菜单
        const nav = tableBox.querySelector('#cs-sub-nav');
        if (nav) {
            nav.querySelectorAll('.cs-sub-item').forEach(item => {
                item.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const itemCode = item.dataset.code;
                    const itemName = item.dataset.name;
                    const itemParent = item.dataset.parent;
                    if (itemParent) {
                        // 子概念：再次点击 → 回到父级；否则选中
                        if (String(itemCode) === selCode) {
                            // Review8-Fix：用已缓存的 _activeParentName，避免 name 为空导致一级题材区不展示
                            _onConceptClick({ code: itemParent, name: _activeParentName || '' });
                        } else {
                            _onConceptClick({ code: itemCode, name: itemName, parent_code: itemParent });
                        }
                    } else {
                        // "全部"=父级：正常选中/反选
                        _onConceptClick({ code: itemCode, name: itemName });
                    }
                });
                // 右键 → 关注概念可加入/移除（全站共用一份关注列表）。
                item.addEventListener('contextmenu', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    _showConceptContextMenu(e, item.dataset.code, item.dataset.name, item.dataset.level);
                });
            });
        }
    }
    // Review12：原 _bindConceptStocksEvents（选 .cs-sort 死选择器，与统一渲染层 .st-sort 不匹配）
    // 已删除，排序事件改由 StockTableRenderer.bindSortEvents 统一处理（见 _conceptPaint）。

    // ====== R3-P5：SSE tick → 立即刷新（主轮询照跑作兜底，qp_fetch ETag 使冗余轮询近零成本） ======
    var _csStreamOff = null;   // 订阅句柄（只订一次）
    function _ensureStream() {
        if (_csStreamOff || typeof window === 'undefined' || !window.QP || !window.QP.stream) return;
        _csStreamOff = window.QP.stream.subscribe({
            scope: 'sentiment',
            onTick: function () {
                _csRefreshSource = 'sse';   // R3.1：本次刷新由 SSE tick 触发
                if (_ctx && _ctx.getCurrentSector() === '概念成分股') _renderConceptStocks();
            },
        });
    }

    // ====== 对外接口（壳调用点一一对应；末参 ctx 传入即更新模块内引用） ======
    function _bindCtx(ctx) { if (ctx) _ctx = ctx; }

    function _openActiveReason(reasonRow, ctx) {
        _bindCtx(ctx);
        if (!_ctx || !reasonRow || !reasonRow.concept_code) return;
        var memberByCode = new Map();
        (reasonRow.short_stock_meta || []).forEach(function (meta) {
            if (meta && meta.code) memberByCode.set(String(meta.code), Object.assign({}, meta));
        });
        _activeReasonContext = {
            reason: String(reasonRow.kpl_zt_reason || ''),
            conceptCode: String(reasonRow.concept_code),
            memberByCode: memberByCode,
            activeMemberCount: memberByCode.size,
            conceptMembershipIsApproximate:
                reasonRow.concept_membership_is_approximate === true,
        };
        _activeSubConcepts = null;
        _onConceptClick({
            code: reasonRow.concept_code,
            name: reasonRow.kpl_zt_reason || '',
        }, {preserveActiveReason: true});
    }

    function destroy() {
        if (_csStreamOff) { try { _csStreamOff(); } catch (e) {} _csStreamOff = null; }
        if (_csRenderer && _csRenderer.destroy) _csRenderer.destroy();
        _csRenderer = null;
        _csSortHost = null;
        _activeReasonContext = null;
        _activeReasonSortEnabled = false;
        if (window.HelpPopover && typeof window.HelpPopover.close === 'function') {
            window.HelpPopover.close();
        }
        // toggle 绑定在本轮 DOM 上；页面销毁后必须允许下一轮重新初始化。
        _conceptToggleInit = false;
        _ctx = null;
    }

    return {
        /** render() setTimeout 内调用（原 _initConceptToggle） */
        initToggle: function (ctx) { _bindCtx(ctx); _initConceptToggle(); },
        /** render() 主轮询调用（原 _fetchConceptList，30s 节流在模块内） */
        fetchConceptList: function (ctx) { _bindCtx(ctx); return _fetchConceptList(); },
        /** render() 主轮询 + _loadSectorData 切 tab 调用（原 _renderConceptStocks） */
        renderStocks: async function (ctx) { _bindCtx(ctx); _ensureStream(); _csRefreshSource = _csEverPainted ? 'poll' : 'init'; await _renderConceptStocks(); },
        /** switchToSector 同 sector 强刷分支（原 _conceptStocksData=null + _renderConceptStocks） */
        refreshStocks: function (ctx) { _bindCtx(ctx); _conceptStocksData = null; _renderConceptStocks(); },
        /** 概念雷达、关注概念的行点击（雷达 onConceptActivate 回调）：打开个股弹窗「概念进来」 */
        openInPopup: function (concept, ctx, anchor) { _bindCtx(ctx); return _openInPopup(concept, anchor); },
        openActiveReason: _openActiveReason,
        destroy: destroy,
    };
})();
