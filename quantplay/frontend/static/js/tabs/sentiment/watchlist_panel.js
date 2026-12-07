// 「我的关注」面板 — 完整渲染模块（R1 Phase 2 从 tab_sentiment.js 模块 H 原样迁出）
// 遵循架构铁律 3（God 文件必拆），模式与 concept_radar.js 同构：
// 壳（tab_sentiment.js）只传 ctx；渲染/状态/事件全部在本模块内闭环。
//
// 搬家军规（R1 方案 §二）：逐行原样迁移，行为字节级等价——
// - async 竞态守卫（原 this.currentSector 判断）逐行保留，仅改读 ctx.getCurrentSector()
// - 状态（_wlData/_wlVersion/_nameList 等）从 SentimentTab 实例变量原样迁入模块闭包
// - DOM id / localStorage key（my_watchlist_codes、watchlist_sort）一个不变
//
// 用法（壳内两个调用点：render() 主轮询 + _loadSectorData 切 tab）：
//   window.WatchlistPanel.render(ctx);
//   ctx = { getCurrentSector, getTradeDate, enrichPrevConceptRank, ... }（见壳构造器 _ctx）
//   var panel = window.WatchlistPanel.create({getContainer, isActive, idPrefix, viewPrefix, trackKey, streamScope});
//     别的页面再放一份（2026-10-22 A股盯盘右栏小 Tab）：DOM id 按 idPrefix 另起，isActive 判断这份是否在显示，
//     streamScope 为空时不自己订阅行情推送（由宿主带着刷新）；关注名单、列与排序设置与整体情绪页共用。
//     getReplayMinute（可选，A股盯盘轻量演练）：返回演练所在的分钟，地址带 replay_minute，取那一分钟的行情。
window.WatchlistPanel = (function () {
    'use strict';

    var _nameList = null;         // 全市场 code→name 名单（搜索用，懒加载）
    var _nameListState = null;    // 'idle' | 'loading' | 'ready' | 'error'
    var _nameListRetryDelay = null;

    /** 一份独立的「我的关注」表：容器、取数状态各管各的；名单（关注了哪些股）存在 WatchlistStore，两份共用。 */
    function create(opts) {
        opts = opts || {};
        var ID_PREFIX = opts.idPrefix || 'watchlist';
        var VIEW_PREFIX = opts.viewPrefix || 'sentiment-watchlist';
        var TRACK_KEY = opts.trackKey || 'wl';
        var STREAM_SCOPE = opts.streamScope === undefined ? 'sentiment' : opts.streamScope;

        var _ctx = null;              // 最近一次 render 传入的壳上下文（事件回调复用）

        // 一份独立实例的 DOM 标识；整体情绪页的默认实例沿用原来的 id
        var IDS = {
            root: ID_PREFIX + '-root',
            search: ID_PREFIX + '-search',
            suggest: ID_PREFIX + '-suggest',
            table: ID_PREFIX + '-table-container',
        };

        function _containerEl() {
            return opts.getContainer ? opts.getContainer() : document.getElementById('sector-table-container');
        }

        /** 本份表此刻是否在显示（异步回来后据此决定还写不写容器）。 */
        function _isActive() {
            if (opts.isActive) return !!opts.isActive();
            return !!(_ctx && _ctx.getCurrentSector() === '我的关注');
        }

        // ====== 状态（原 SentimentTab 实例变量原样迁入） ======
        var _wlData = null;           // 最近一次接口数据缓存（重绘不重新请求）
        var _wlVersion = null;        // 数据版本（changed:false 省流量机制）
        var _wlLastUrl = null;        // R3-P2：上次成功取数的完整 URL（ETag 重验资格判据）
        var _wlCodesChanged = false;  // 自选列表增删标记（强制跳过版本缓存）
        var _wlApiMs = null;          // 浏览器端 API 耗时（DebugPopover 展示）
        var _wlPayloadKb = null;
        var _wlRefreshSource = 'init'; // R3.1：本次刷新触发源 'init'|'poll'|'sse'（调试面板展示）
        var _wlChangedFalse = false;   // 走查0703：最近一次响应是否 changed:false 小响应（面板三态展示）
        var _wlEverPainted = false;    // R3.1：是否已成功渲染过（区分首次 init 与后续 poll）
        var _wlView = null;           // 与龙头图共用 FilterTableView，统一列/排序/列展示控件
        var _wlNeedReleaseHeight = false;  // 本次渲染需要释放 sector-table-container 的高度锁

        /** 渲染「我的关注」列表（工具栏+表格）。主轮询每~10s 调一次，切 tab 也调一次 */
        async function _renderWatchlist() {
            // 防止延迟回调在用户切走 sector 后覆盖别的 sector 内容（async 竞态）
            if (!_isActive()) return;
            const container = _containerEl();
            if (!container) return;
            // 工具栏 + 表格区只建一次（避免每次轮询重建输入框丢焦点）。
            // 注意：不缓存「我的关注」的 HTML（见壳 _saveSectorCache），所以切回时
            // #watchlist-root 一定不存在，会完整重建 DOM + 重新绑定事件（无旧事件残留）。
            const existed = !!container.querySelector('#' + IDS.root);
            if (!existed) {
                // ★ 锁定当前容器高度（min-height），防止从高表格切到矮搜索框时
                //   页面「收缩→展开」的跳动。渲染完成后在 _wlPaint 中 double rAF 释放。
                var _prevH = container.offsetHeight;
                if (_prevH > 0) {
                    container.style.minHeight = _prevH + 'px';
                    _wlNeedReleaseHeight = true;
                }
                container.innerHTML =
                    '<div id="' + IDS.root + '">' +
                    '  <div style="margin-bottom:8px;position:relative;">' +
                    '    <input id="' + IDS.search + '" placeholder="输入代码/名称添加（最多50）" autocomplete="off" style="width:200px;padding:6px;border:1px solid #ccc;">' +
                    '    <div id="' + IDS.suggest + '" style="position:absolute;left:0;top:32px;z-index:50;background:#fff;border:1px solid #ddd;min-width:240px;max-height:440px;overflow:auto;"></div>' +
                    '  </div>' +
                    '  <div id="' + IDS.table + '" class="wl-table-container"></div>' +
                    '</div>';
                _bindWatchlistEvents();
                _initWatchlistSearch();
            }
            const tableBox = container.querySelector('#' + IDS.table);
            const codes = (window.WatchlistStore ? WatchlistStore.get() : []);
            if (codes.length === 0) {
                tableBox.innerHTML = '<div style="padding:16px;color:#666;">还没有自选，上方搜索代码/名称添加</div>';
                _wlVersion = null;
                return;
            }
            // 新建 UI 时先展示加载中（避免短暂显示空白或旧缓存）
            if (!existed) {
                tableBox.innerHTML = '<div style="padding:16px;color:#888;">加载中...</div>';
            }
            try {
                const td = _ctx.getTradeDate() || '';
                const v = (_wlVersion != null && !_wlCodesChanged) ? ('&v=' + _wlVersion) : '';
                const replayMinute = opts.getReplayMinute ? opts.getReplayMinute() || '' : '';
                const url = '/api/watchlist?trade_date=' + td + '&codes=' + codes.join(',') + v
                    + (replayMinute ? '&replay_minute=' + encodeURIComponent(replayMinute) : '');
                // R2-P4：接统一取数层（metrics 注入 _api_ms/_payload_kb，403 游客/闸门容错内置）
                // R3-P2：ETag 条件请求——仅当手上缓存正是本 URL 上次的响应才重验（URL 变=日期/codes 变，缓存对不上不能复用）
                const data = await QP.fetchJson(url, { metrics: true, etag: (_wlLastUrl === url && !!_wlData) });
                if (data === QP.NOT_MODIFIED) {
                    // HTTP 304：版本没变，与 changed:false 同语义——用缓存重绘（保留排序/拖动态）
                    if (!_isActive()) return;
                    _wlChangedFalse = false;   // 走查0703：本次是 304，面板按 req_status 显示
                    _wlPaint();
                    return;
                }
                if (data && data._api_ms != null) {
                    _wlApiMs = data._api_ms;
                    _wlPayloadKb = data._payload_kb;
                }
                // 再次检查：请求过程中用户可能切走了 sector
                if (!_isActive()) return;
                _wlLastUrl = url;
                // 版本没变（changed:false 小响应，HTTP 200 但没下发全量）：用缓存重绘（保留排序/拖动态）
                if (data.changed === false) { _wlChangedFalse = true; _wlPaint(); return; }
                _wlChangedFalse = false;
                _wlVersion = data.version;
                _wlCodesChanged = false;
                _renderWatchlistTable(tableBox, data);
            } catch (e) {
                // 游客受限：QP 层已弹 toast/跳转/日期吸附，不在容器报错
                if (e && e.guestLimited) return;
                // 再次检查：防止切 sector 后错误提示写到别的 sector 容器里
                if (!_isActive()) return;
                tableBox.innerHTML = '<div style="padding:16px;color:#c0392b;">加载失败: ' + e.message + '</div>';
            }
        }

        /** 收到新数据：缓存后重绘（排序/拖动态都从缓存重绘，不重新请求） */
        function _renderWatchlistTable(tableBox, data) {
            _wlData = data;
            _wlPaint();
        }

        /** 按 store 自然顺序排好行；表头/概念归类排序统一交给 FilterTableView。 */
        function _wlOrderedRows() {
            const data = _wlData;
            if (!data) return [];
            const rows = (data.rows || []).slice();
            // 自然顺序 = store 里 codes 的顺序（拖动重排的结果）
            const order = (window.WatchlistStore ? WatchlistStore.get() : []);
            const idx = {};
            order.forEach((c, i) => { idx[c] = i; });
            rows.sort((a, b) => (idx[a.code] == null ? 1e9 : idx[a.code]) - (idx[b.code] == null ? 1e9 : idx[b.code]));
            return rows;
        }

        /** 把缓存数据画成表格（序号列 + 拖动列 + 概念按钮 + 删按钮） */
        function _wlPaint() {
            var renderStart = performance.now();
            const data = _wlData;
            const tableBox = document.getElementById(IDS.table);
            if (!tableBox || !data) return;

            const orderedRows = _wlOrderedRows();
            if (orderedRows.length === 0) {
                const storedCnt = (window.WatchlistStore ? WatchlistStore.get() : []).length;
                tableBox.innerHTML = storedCnt > 0
                    ? '<div style="padding:16px;color:#888;">实时数据暂未就绪（已添加 ' + storedCnt + ' 支），稍后自动刷新</div>'
                    : '<div style="padding:16px;color:#888;">暂无数据</div>';
                return;
            }
            var viewRows = orderedRows.slice();
            if (!_wlView && window.FilterTableView) {
                _wlView = window.FilterTableView.create({
                    rootId: IDS.table,
                    prefix: VIEW_PREFIX,
                    columnToggleStorageKeys: {dragon_map_watchlist: 'dm-right-common-columns'},
                });
            }
            if (!_wlView) return;
            _wlView.render({
                filterKey: 'dragon_map_watchlist',
                sectorName: '我的关注',
                data: Object.assign({}, data, {rows: viewRows, row_count: viewRows.length}),
                presentation: {
                    refreshKey: TRACK_KEY,
                    tradeDate: data.trade_date,
                    headerLayout: 'flex',
                    apiMs: _wlApiMs,
                    payloadKb: _wlPayloadKb,
                    requestUrl: _wlLastUrl,
                    renderStart: renderStart,
                    changedFalse: _wlChangedFalse,
                    refreshSource: _wlRefreshSource,
                },
                // 宿主给的列（opts.prependCols，主线周期右栏的「定」列）紧跟序号，拖动把手在它后面
                prependCols: (opts.prependCols || []).concat([{
                    header: '',
                    cell: function () { return '<span class="wl-drag-handle">⠿</span>'; },
                    thStyle: 'width:26px;',
                }]),
                appendCols: [
                    {
                        header: '移除', cell: function (row) {
                            return '<button type="button" class="wl-del" data-code="'
                                + row.code + '" aria-label="移除关注">×</button>';
                        },
                        thStyle: 'width:42px;',
                    },
                ],
                rowAttrs: function (_row, _index, context) {
                    return !context.sort && !context.activeModeName ? 'draggable="true"' : '';
                },
                rerenderOnSort: true,
            });
            _wlEverPainted = true;

            // ★ 释放 sector-table-container 的高度锁（对齐 _updateTableBody 的 double rAF 模式）
            if (_wlNeedReleaseHeight) {
                _wlNeedReleaseHeight = false;
                var _outer = _containerEl();
                if (_outer) {
                    requestAnimationFrame(function () {
                        requestAnimationFrame(function () {
                            _outer.style.minHeight = '';
                        });
                    });
                }
            }
        }

        /** 绑定自选表格的删除/排序/拖动事件（事件委托，只绑一次） */
        function _bindWatchlistEvents() {
            const container = _containerEl();
            if (!container || container._wlBound) return;
            container._wlBound = true;
            container.addEventListener('click', (e) => {
                const del = e.target.closest('.wl-del');
                if (del) {
                    WatchlistStore.remove(del.dataset.code);
                    _wlCodesChanged = true;
                    _renderWatchlist();
                    return;
                }
                // Review12：表头排序事件改由 StockTableRenderer.bindSortEvents 统一处理（选 .st-sort），
                // 原 .wl-sort 分支已删除（class 失配，且与基类重复）。
            });
            // 行拖动重排（仅自然顺序态可拖；落点后写回 store 顺序并重绘）
            let dragCode = null;
            container.addEventListener('dragstart', (e) => {
                const tr = e.target.closest('tr[draggable]');
                if (!tr) return;
                dragCode = tr.dataset.code;
                try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragCode); } catch (_) {}
                tr.style.opacity = '0.4';
            });
            container.addEventListener('dragend', (e) => {
                const tr = e.target.closest('tr');
                if (tr) tr.style.opacity = '';
            });
            container.addEventListener('dragover', (e) => {
                if (dragCode) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }
            });
            container.addEventListener('drop', (e) => {
                if (!dragCode) return;
                e.preventDefault();
                const tr = e.target.closest('tr[draggable]');
                const targetCode = tr ? tr.dataset.code : null;
                const dropped = dragCode; dragCode = null;
                if (!targetCode || targetCode === dropped) return;
                const order = WatchlistStore.get();
                const from = order.indexOf(dropped), to = order.indexOf(targetCode);
                if (from < 0 || to < 0) return;
                order.splice(from, 1);
                order.splice(to, 0, dropped);
                WatchlistStore.set(order);
                _wlPaint();
            });
        }

        /** 初始化自选搜索框（懒加载名单 + 键盘↑↓选中/Enter加 + 加后保持焦点连续加 + 已添加标记）
         *
         *  稳定性设计（修复"提示时灵时不灵"）：
         *  1) 幂等保护：对同一个 input DOM 节点只绑一次事件（input._wlSearchBound 标记）。
         *     切 sector 来回切时 _renderWatchlist 会重建 #watchlist-root（→ 新 input 节点），
         *     新节点没有标记 → 正常重绑；旧节点随 DOM 销毁，事件无残留。
         *  2) 名单状态可见：placeholder 反映加载中/失败重试中/就绪，避免用户以为坏了。
         *  3) 失败自动重试：ensureNameList 失败后按指数退避后台重试，不依赖用户再敲键触发。
         *     历史问题：失败时 _nameList=[] → refresh() 的 hits 恒空 → 下拉永不弹，
         *     只有用户再敲一次键（触发 input 事件里的重试）才能恢复——体感"时不时坏掉"。
         */
        async function _initWatchlistSearch() {
            const input = document.getElementById(IDS.search);
            const box = document.getElementById(IDS.suggest);
            if (!input || !box) return;
            // 幂等：同一 input 已绑过则跳过（切 sector 重建 DOM 后是新节点，不会命中）
            if (input._wlSearchBound) return;
            input._wlSearchBound = true;

            // ---- 名单加载（带状态机 + 失败自动重试） ----
            // _nameListState: 'idle' | 'loading' | 'ready' | 'error'
            const setPlaceholder = (state) => {
                if (state === 'loading') input.placeholder = '加载名单中…';
                else if (state === 'error') input.placeholder = '名单加载失败，重试中…';
                else input.placeholder = '输入代码/名称添加（最多50）';
            };

            let retryTimer = null;
            const ensureNameList = async () => {
                // 已就绪直接返回
                if (_nameList && _nameList.length) {
                    _nameListState = 'ready';
                    setPlaceholder('ready');
                    return;
                }
                // 正在加载中则不并发重入
                if (_nameListState === 'loading') return;
                _nameListState = 'loading';
                setPlaceholder('loading');
                // 清掉旧的重试定时器
                if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }

                try {
                    // 全市场 code→name 静态目录，与日期无关，不传 trade_date（游客白名单接口）
                    const r = await QP.fetchJson('/api/stock_name_list', { raw: true });
                    const list = (r.success && r.data) ? r.data : [];
                    if (list && list.length) {
                        _nameList = list;
                        _nameListState = 'ready';
                        setPlaceholder('ready');
                        // 名单就绪后，若输入框已有内容，立即刷新一次（解决"先输入、名单才到"的竞态）
                        if (input.value.trim()) refresh();
                    } else {
                        // 接口成功但数据为空——视作异常，走重试
                        throw new Error('empty name list');
                    }
                } catch (e) {
                    // 失败：不把 [] 当成终态缓存，后台指数退避重试（1s/2s/4s/…，封顶 15s）
                    _nameListState = 'error';
                    _nameList = [];   // 临时空，但 retry 会持续刷新它
                    setPlaceholder('error');
                    _nameListRetryDelay = Math.min((_nameListRetryDelay || 500) * 2, 15000);
                    retryTimer = setTimeout(() => { ensureNameList(); }, _nameListRetryDelay);
                }
            };

            // ---- 变量/辅助函数（在绑定事件前定义，闭包捕获） ----
            let hits = [];       // 当前下拉候选
            let active = -1;      // 高亮项下标（键盘↑↓/鼠标 hover 同步）
            let curQ = '';        // 当前查询串（供高亮用）
            const isAdded = (code) => (window.WatchlistStore ? WatchlistStore.get() : []).includes(code);
            // 相关性排序：代码前缀 > 名字前缀 > 子串命中（搜 301 → SZ.301xxx 置顶，而非 600301）
            const rankOf = (s, q) => {
                const code = s.code || '', name = s.name || '';
                const codeNoMkt = code.replace(/^[A-Z]+\./, '');
                if (codeNoMkt.startsWith(q) || code.startsWith(q)) return 0;
                if (name.startsWith(q)) return 1;
                return 2;
            };
            // 把命中的查询子串高亮（只从可信的 name/code 切片，不插入用户原串，无 XSS 风险）
            const hl = (text, q) => {
                if (!q) return text;
                const i = text.indexOf(q);
                if (i < 0) return text;
                return text.slice(0, i) + '<span style="background:#ffe9a8;">' + text.slice(i, i + q.length) + '</span>' + text.slice(i + q.length);
            };

            const SU = window.QP_SU;
            const paintSuggest = () => {
                if (!hits.length) { box.innerHTML = ''; return; }
                box.innerHTML = hits.map((s, i) => {
                    const added = isAdded(s.code);
                    const nameCol = (SU && SU.nameColor) ? SU.nameColor(s.code) : '#333';   // 名字按板块着色（镜像 QP_SU.nameColor）
                    const bg = (i === active) ? 'background:#e8f0fe;' : (added ? 'background:#f7f7f7;' : '');
                    const badge = added ? '<span style="float:right;color:#9aa0a6;font-size:12px;">已添加</span>' : '';
                    return '<div class="wl-sug" data-idx="' + i + '" data-code="' + s.code + '" '
                        + 'style="padding:5px 8px;border-bottom:1px solid #f5f5f5;cursor:' + (added ? 'default' : 'pointer') + ';' + bg + '">'
                        + '<span style="font-size:12px;color:' + nameCol + ';font-weight:bold;">' + hl(s.name || '', curQ) + '</span> '   // 名字在前+着色+命中高亮
                        + '<span style="font-size:12px;color:#777;">' + hl(s.code, curQ) + '</span>'                                      // 代码在后：与名字接近字号、加深、命中高亮
                        + badge + '</div>';
                }).join('');
                if (active >= 0) { const el = box.querySelector('[data-idx="' + active + '"]'); if (el) el.scrollIntoView({ block: 'nearest' }); }
            };

            const refresh = () => {
                const q = input.value.trim();
                curQ = q;
                if (!q) { hits = []; active = -1; box.innerHTML = ''; return; }
                // 名单未就绪：在下拉区提示状态，而非空空如也（让用户知道在加载/重试，不是坏了）
                if (!_nameList || !_nameList.length) {
                    hits = []; active = -1;
                    const tip = _nameListState === 'loading' ? '加载名单中…' : '名单加载失败，重试中…';
                    box.innerHTML = '<div style="padding:8px 12px;color:#888;font-size:12px;">' + tip + '</div>';
                    return;
                }
                hits = (_nameList || []).filter(s => (s.code && s.code.includes(q)) || (s.name && s.name.includes(q)));
                hits.sort((a, b) => (rankOf(a, q) - rankOf(b, q)) || ((isAdded(b.code) ? 1 : 0) - (isAdded(a.code) ? 1 : 0)));  // 先相关性(前缀优先)，同档内已添加优先
                hits = hits.slice(0, 15);                                                       // 多显示几个
                active = hits.findIndex(s => !isAdded(s.code));                                 // 默认高亮第一个「可添加」项，便于直接 Enter
                if (active < 0) active = hits.length ? 0 : -1;
                paintSuggest();
            };

            const addCode = (code) => {
                if (!code || isAdded(code)) return;   // 已添加不重复加（按钮也置灰）
                WatchlistStore.add(code);
                _wlCodesChanged = true;
                input.value = ''; hits = []; active = -1; box.innerHTML = '';
                input.focus();                        // 焦点留在输入框，可连续输入继续加
                _renderWatchlist();
            };

            // ---- 先绑事件（不等名单），确保输入框立即可交互 ----
            input.addEventListener('input', async () => {
                if (!_nameList || !_nameList.length) await ensureNameList();  // 名单空则（重新）拉取
                refresh();
            });
            input.addEventListener('keydown', (e) => {
                if (!hits.length) return;
                if (e.key === 'ArrowDown') { e.preventDefault(); active = (active + 1) % hits.length; paintSuggest(); }
                else if (e.key === 'ArrowUp') { e.preventDefault(); active = (active - 1 + hits.length) % hits.length; paintSuggest(); }
                else if (e.key === 'Enter') { e.preventDefault(); if (active >= 0 && active < hits.length) addCode(hits[active].code); }
                else if (e.key === 'Escape') { hits = []; active = -1; box.innerHTML = ''; }
            });
            box.addEventListener('click', (e) => {
                const sug = e.target.closest('.wl-sug');
                if (sug) addCode(sug.dataset.code);
            });
            box.addEventListener('mousemove', (e) => {   // 鼠标 hover 与键盘高亮同步
                const sug = e.target.closest('.wl-sug');
                if (!sug) return;
                const i = parseInt(sug.dataset.idx, 10);
                if (i !== active) { active = i; paintSuggest(); }
            });

            // 预热名单（可用时加速首次搜索；失败也不影响事件就绪，且会自动后台重试）
            await ensureNameList();
        }

        // ====== R3-P5：SSE tick → 立即刷新（主轮询照跑作兜底，qp_fetch ETag 使冗余轮询近零成本） ======
        var _wlStreamOff = null;   // 订阅句柄（只订一次）
        function _ensureStream() {
            if (!STREAM_SCOPE || _wlStreamOff || typeof window === 'undefined' || !window.QP || !window.QP.stream) return;
            _wlStreamOff = window.QP.stream.subscribe({
                scope: STREAM_SCOPE,
                onTick: function () {
                    _wlRefreshSource = 'sse';   // R3.1：本次刷新由 SSE tick 触发
                    if (_isActive()) _renderWatchlist();
                },
            });
        }

        // 监听外部关注变更（右键菜单加/取消关注 → 立即刷新面板）
        document.addEventListener('watchlist-changed', function () {
            if (_isActive()) _renderWatchlist();
        });

        function destroy() {
            if (_wlStreamOff) { try { _wlStreamOff(); } catch (e) {} _wlStreamOff = null; }
            if (_wlView && _wlView.destroy) _wlView.destroy();
            _wlView = null;
            _ctx = null;
        }

        return {
            /** 对外唯一入口：存 ctx 并渲染（调用点与拆分前的 _renderWatchlist 一一对应） */
            render: async function (ctx) {
                _ctx = ctx;
                _ensureStream();
                _wlRefreshSource = _wlEverPainted ? 'poll' : 'init';   // R3.1：主轮询/切 tab 触发（onTick 会覆盖为 'sse'）
                await _renderWatchlist();
            },
            destroy: destroy,
        };
    }

    var _default = create({});

    return {render: _default.render, destroy: _default.destroy, create: create};
})();
