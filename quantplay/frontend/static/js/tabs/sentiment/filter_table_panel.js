// 整体情绪 Filter 表统一面板（前100强龙/赚钱/亏钱效应等）
// —— R1 Phase 3 从 tab_sentiment.js 模块 I 原样迁出，模式与 watchlist_panel.js 同构。
//
// 搬家军规（R1 方案 §二）：逐行原样迁移，行为字节级等价——
// - async 竞态守卫（原 this.currentSector 判断）逐行保留，仅改读 ctx.getCurrentSector()
// - 原动态实例属性（this['_ftVer_'+filterKey] 等）收敛为模块内 per-filterKey 字典，行为不变
// - localStorage key（styleConfig.storageKey → ft-<kebab>_sort）/ DOM id（ft-container）一个不变
//
// 用法（壳内两个调用点：render() 主轮询 + _loadSectorData 切 tab）：
//   window.FilterTablePanel.render(sector, ctx);
//
// 走查0706：DOM 分层防闪烁——#ft-container 拆为 title-bar / controls-bar / table-wrap 三个独立子容器，
//   控件栏（N/历史阈值/今日阈值 + 筛选排名）只创建一次；数据缓存按全部查询参数隔离，
//   切 Tab 时若有缓存立即展示不等网络。
window.FilterTablePanel = (function () {
    'use strict';

    var _ctx = null;             // 最近一次 render 传入的壳上下文（排序回调复用）

    // ====== 状态（原 SentimentTab 动态实例属性收敛为 per-filterKey 字典） ======
    // 数据缓存按 filterKey + 业务参数隔离，切换口径时各自保留缓存。
    var _ftVer = {};             // cacheKey → 数据版本（changed:false 省流量机制）
    var _ftLastData = {};        // cacheKey → 上次数据缓存（版本未变仅排序变时本地重渲染）
    var _ftFetchedAt = {};       // cacheKey → {at, identity} 上次成功取数（S3 规则 2：切小 Tab 门槛内不重取）
    var _ftLastUrl = {};         // cacheKey → 上次成功取数的完整 URL（ETag 重验资格判据）
    var _ftLastInterval = {};    // filterKey → 上次渲染的刷新间隔文案（列设置拖动后用缓存重绘时沿用）
    var _ftRefreshSource = {};   // cacheKey → 本次刷新触发源 'init'|'poll'|'sse'（调试面板展示）
    var _ftEverPainted = {};     // cacheKey → 是否已成功渲染过（区分首次 init 与后续 poll）
    var _ftChangedFalse = {};    // cacheKey → 最近一次响应是否 changed:false 小响应（面板三态展示）
    var _ftLastApiMs = {};       // cacheKey → 最近一次真实 API 耗时；缓存绘制沿用，直到新值原位覆盖
    var _ftLastRefreshCount = {};// filterKey → 最近一次真实 API 完成后的刷新次数；本地重绘不得递增
    // 以下仍是 per-filterKey（参数和 renderer 不随 Tab 变）
    var _ftRenderer = {};        // filterKey → StockTableRenderer 实例
    var _ftSortHost = {};        // filterKey → 当前排序事件宿主（sector DOM 重建时释放旧宿主）
    var _ftLastTd = {};          // filterKey → 上次请求的 trade_date（变更时强制刷新全部参数缓存）
    var _ftN = {};              // filterKey → 历史 N 个交易日（不含今天，默认 10）
    var _ftHistoryM = {};       // filterKey → 历史排名阈值（默认 20）
    var _ftTodayM = {};         // filterKey → 今日排名阈值（默认 20）
    var _ftBoardScope = {};     // filterKey → all / 10cm / non_10cm
    var _ftControlsRendered = {};  // filterKey → 控件栏是否已渲染（防重复创建 QPRadioGroup 导致闪烁）
    var _sharedFilterView = null;  // 龙头图与情绪页共用的两张表视图核心（宿主仍各自负责取数）
    var _SORT_MODE_NONE = '__none__';
    var _RECENT_TOP_N_OPTIONS = [1, 2, 3, 5, 10, 20, 30, 40, 60];
    var _RECENT_TOP_HISTORY_M_OPTIONS = [1, 3, 5, 10, 20, 30, 50, 100];
    var _RECENT_TOP_TODAY_M_OPTIONS = [1, 3, 5, 10, 15, 20, 30, 50, 100];
    var _TOP100_BOARD_SCOPE_STORAGE_KEY = 'ft-intraday-strong-top100_board_scope';

    function _usesSharedView(filterKey) {
        return filterKey === 'intraday_strong_top100'
            || filterKey === 'recent_top_earn';
    }

    function _getSharedView() {
        if (!_sharedFilterView && window.FilterTableView) {
            // #ft-container 及其三个子容器沿用原 DOM id，避免影响现有缓存和样式选择器。
            _sharedFilterView = window.FilterTableView.create({rootId: 'ft-container', prefix: 'ft'});
        }
        return _sharedFilterView;
    }

    /** 近期 Top 的前端内存快照按 N/双阈值、排名口径和板块隔离。 */
    function _filterCacheKey(filterKey) {
        if (filterKey !== 'recent_top_earn') return filterKey;
        var styleConfig = (window.FilterTableStyles
            && window.FilterTableStyles[filterKey]) || {};
        var rankProfile = _loadRankProfile(filterKey, styleConfig);
        return filterKey
            + '::n=' + (_ftN[filterKey] || 10)
            + '::history_m=' + (_ftHistoryM[filterKey] || 20)
            + '::today_m=' + (_ftTodayM[filterKey] || 20)
            + '::rank_profile=' + rankProfile
            + '::board_scope=' + (_ftBoardScope[filterKey] || 'all');
    }

    /**
     * 标题调试信息使用“最后一次完整快照”：缓存先绘制和本地排序只复用旧值，
     * 真实 API 完成时才同时替换耗时并递增次数，避免标题先缩短再恢复。
     */
    function _resolvePresentationSnapshot(cacheKey, filterKey, apiCostMs) {
        if (apiCostMs != null) {
            _ftLastApiMs[cacheKey] = apiCostMs;
            _ftLastRefreshCount[filterKey] = PanelHeader.trackRefreshCount('ft:' + filterKey);
        }
        return {
            apiMs: Object.prototype.hasOwnProperty.call(_ftLastApiMs, cacheKey)
                ? _ftLastApiMs[cacheKey] : null,
            refreshCount: _ftLastRefreshCount[filterKey] || 0,
        };
    }

    /** localStorage 整数值读取（无存储时返回 null） */
    function _lsReadInt(key) {
        if (!key) return null;
        try {
            var v = window.localStorage.getItem(key);
            if (v === null || v === undefined) return null;
            var n = parseInt(v, 10);
            return isNaN(n) ? null : n;
        } catch (e) { return null; }
    }
    function _lsReadString(key) {
        if (!key) return null;
        try { return window.localStorage.getItem(key); } catch (e) { return null; }
    }

    function _lsReadBool(key, fallback) {
        var stored = _lsReadString(key);
        if (stored === null || stored === undefined) return !!fallback;
        return ['1', 'true', 'yes', 'on'].indexOf(
            String(stored).toLowerCase()) >= 0;
    }

    function _rankProfileStorageKey(filterKey, styleConfig) {
        return (styleConfig.storageKey || ('ft-' + filterKey)) + '_rank_profile';
    }

    function _loadRankProfile(filterKey, styleConfig) {
        var stored = _lsReadString(_rankProfileStorageKey(filterKey, styleConfig));
        return stored === 'market' ? 'market' : 'strong_board';
    }

    function _saveRankProfile(filterKey, styleConfig, profile) {
        try {
            localStorage.setItem(
                _rankProfileStorageKey(filterKey, styleConfig),
                profile === 'market' ? 'market' : 'strong_board');
        } catch (e) {}
    }

    function _hasRankColumns(data) {
        return !!(data && (data.cols || []).indexOf('rank_d0') >= 0);
    }

    function _hasStrongBoardRank(data) {
        return !!(data && (data.cols || []).indexOf('rank_sb') >= 0);
    }

    function _effectiveRankProfile(filterKey, styleConfig, data) {
        if (styleConfig.rankDisplayProfile === 'independent' || !_hasRankColumns(data)) {
            return styleConfig.rankDisplayProfile || 'market';
        }
        if (!_hasStrongBoardRank(data)) return 'market';
        return _loadRankProfile(filterKey, styleConfig);
    }

    function _rankProfilePickerHtml(filterKey, styleConfig, data) {
        if (filterKey === 'recent_top_earn') return '';
        if (!_hasRankColumns(data) || styleConfig.rankDisplayProfile === 'independent') return '';
        if (!_hasStrongBoardRank(data) || !PanelHeader.buildRankProfileDropdown) {
            return PanelHeader.buildRankProfileBadge
                ? PanelHeader.buildRankProfileBadge('全市场') : '';
        }
        return PanelHeader.buildRankProfileDropdown(
            _effectiveRankProfile(filterKey, styleConfig, data));
    }

    function _rendererForRankProfile(filterKey, styleConfig, data) {
        var profile = _effectiveRankProfile(filterKey, styleConfig, data);
        var renderer = _ftRenderer[filterKey];
        if (!renderer || !renderer.SC || renderer.SC.rankDisplayProfile !== profile) {
            if (renderer && renderer.destroy) renderer.destroy();
            renderer = new StockTableRenderer(Object.assign({}, styleConfig, {
                rankDisplayProfile: profile,
            }));
            _ftRenderer[filterKey] = renderer;
        }
        return renderer;
    }

    function _changeRankProfile(filterKey, sector, styleConfig, intervalStr, profile) {
        if (profile !== 'strong_board' && profile !== 'market') return;
        _saveRankProfile(filterKey, styleConfig, profile);
        if (filterKey === 'recent_top_earn') {
            _renderFilterTable(sector);
            return;
        }
        var renderer = _ftRenderer[filterKey];
        if (renderer && renderer.destroy) renderer.destroy();
        delete _ftRenderer[filterKey];
        var cacheKey = _filterCacheKey(filterKey);
        var cached = _ftLastData[cacheKey];
        if (cached) {
            _renderTableContent(filterKey, sector, cached, cacheKey, null, intervalStr,
                styleConfig, _ftLastUrl[cacheKey] || '', null);
        }
    }

    function _recentTopChoice(value, allowed, fallback) {
        value = parseInt(value, 10);
        return allowed.indexOf(value) >= 0 ? value : fallback;
    }

    function _boardScope(value, fallback) {
        return ['all', '10cm', 'non_10cm'].indexOf(value) >= 0 ? value : fallback;
    }

    function _isTenCmRow(row) {
        if (window.FilterTableView && typeof FilterTableView.isTenCmRow === 'function') {
            return FilterTableView.isTenCmRow(row);
        }
        row = row || {};
        var stockType = String(row.stock_type || '').trim().toUpperCase();
        if (stockType) return stockType === 'SZ.00' || stockType === 'SH.60';
        var matched = String(row.code || '').trim().match(/(\d{6})$/);
        return /^(?:0|60)/.test(matched ? matched[1] : '');
    }

    function _filterRowsByBoardScope(rows, scope) {
        if (scope === 'all') return (rows || []).slice();
        return (rows || []).filter(function (row) {
            var isTenCm = _isTenCmRow(row);
            return scope === '10cm' ? isTenCm : !isTenCm;
        });
    }

    function _top100BoardScope() {
        var stored = _lsReadString(_TOP100_BOARD_SCOPE_STORAGE_KEY);
        return _boardScope(stored, _boardScope(
            _ftBoardScope.intraday_strong_top100, '10cm'));
    }

    function _top100BoardScopeHtml(scope) {
        // 全站统一（2026-11-26 用户定）：标题「板块」、按钮「只看主板 / 只看非主板」、橙色（收窄看哪些股）
        return SelectionControls.buildGroup({
            kind: 'single',
            tone: 'orange',
            label: '板块',
            dataAttribute: 'data-ft-top100-board-scope',
            items: [
                {label: '只看主板', value: '10cm', selected: scope === '10cm'},
                {label: '只看非主板', value: 'non_10cm', selected: scope === 'non_10cm'},
            ],
        });
    }

    function _top100ScopedData(data, scope) {
        if (scope === 'all') return data;
        var rows = _filterRowsByBoardScope(data.rows || [], scope);
        var scoped = Object.assign({}, data, {
            rows: rows,
            row_count: rows.length,
            board_scope_total: (data.rows || []).length,
        });
        if ((data.rows || []).length && !rows.length) {
            scoped.empty_message = '当前板块下暂无匹配股票';
        }
        return scoped;
    }

    /** 确保 DOM 骨架存在（title / controls / table 三个独立子容器，各自更新互不干扰）。
     *  这是解决「切 Tab / 轮询时控件闪烁 + 表格跳变」的关键——控件只创建一次，不再随 innerHTML 整体替换而销毁重建。 */
    function _ensureDom() {
        var outer = document.getElementById('sector-table-container');
        if (!outer) return false;
        var container = document.getElementById('ft-container');
        if (!container) {
            // Filter 视图的可视宽度由宿主分配，但各子区域不得用内在宽度反向撑大视图。
            // 表格本体另按列内容的 max-content 规则定宽，与标题/调试文案解耦。
            outer.innerHTML = '<div id="ft-container" class="filter-table-view" style="width:100%;min-width:0;max-width:100%;">'
                + '<div id="ft-title-bar" class="filter-table-view__title"></div>'
                + '<div id="ft-toolbar-bar" class="filter-table-view__toolbar"></div>'
                + '<div id="ft-controls-bar" class="filter-table-view__controls"></div>'
                + '<div id="ft-table-wrap" class="filter-table-view__table"></div>'
                + '</div>';
            _ftControlsRendered = {};  // 容器重建 → 控件也需要重建
        }
        return true;
    }

    /** 激活目标 Filter 的可视上下文。
     *  Filter sector 切换不恢复宿主 HTML 缓存，因此这里必须同步清走上一张表，
     *  不能让新控件先挂到旧标题/旧表格上等待异步接口返回。 */
    function _activateFilter(sector, ctx) {
        if (ctx) _ctx = ctx;
        if (!_ensureDom()) return '';
        var filterKey = (window.FILTER_SECTOR_MAP && window.FILTER_SECTOR_MAP[sector]) || '';
        if (!filterKey) return '';
        var root = document.getElementById('ft-container');
        if (!root) return '';
        var previousKey = root.dataset ? (root.dataset.filterKey || '') : '';
        if (root.dataset) root.dataset.filterKey = filterKey;
        if (previousKey !== filterKey) {
            if (window.SupervisionTables) window.SupervisionTables.destroy();
            _updateTitleBar('');
            _updateToolbar('');
            var controls = document.getElementById('ft-controls-bar');
            if (controls) {
                controls.innerHTML = '';
                controls.style.display = 'none';
                controls.style.minHeight = '';
            }
            var tableWrap = document.getElementById('ft-table-wrap');
            if (tableWrap) {
                tableWrap.style.minHeight = '';
                tableWrap.innerHTML = '<div style="padding:20px;text-align:center;color:#666;">加载中...</div>';
            }
            _ftControlsRendered[filterKey] = false;
        }
        return filterKey;
    }

    function _isActiveFilter(filterKey, sector) {
        var root = document.getElementById('ft-container');
        var rootKey = root && root.dataset ? root.dataset.filterKey : '';
        return !!(_ctx && _ctx.getCurrentSector() === sector && rootKey === filterKey);
    }

    /** 仅更新标题栏（不碰控件和表格区域） */
    function _updateTitleBar(html) {
        var bar = document.getElementById('ft-title-bar');
        if (!bar) return;
        bar.innerHTML = html;
        if (window.HelpPopover) window.HelpPopover.bind(bar);
    }

    /** 仅更新表格工具栏（排序方式/列展示），与标题及调试信息物理分行。 */
    function _updateToolbar(html) {
        var bar = document.getElementById('ft-toolbar-bar');
        if (!bar) return;
        bar.innerHTML = html || '';
        bar.style.display = html ? 'flex' : 'none';
        if (window.HelpPopover) window.HelpPopover.bind(bar);
    }

    /** 仅更新表格区域（带 min-height 锚定防高度跳变）。
     *  先锁当前高度 → 替换内容 → double rAF 后释放（确保浏览器完成新内容布局再解锁，避免中间态闪烁）。 */
    function _updateTableBody(html) {
        var wrap = document.getElementById('ft-table-wrap');
        if (!wrap) return;
        var prevH = wrap.offsetHeight;
        if (prevH > 0) wrap.style.minHeight = prevH + 'px';
        wrap.innerHTML = html;
        if (prevH > 0) {
            // double rAF：第一个 rAF 等新内容完成布局，第二个 rAF 确保布局结果已提交再释放锁
            requestAnimationFrame(function () {
                requestAnimationFrame(function () {
                    wrap.style.minHeight = '';
                });
            });
        }
    }

    // ====== 前端概念排名：从当前 rows 统计每个概念的出现次数和排名 ======
    // 设置 row._prevConceptRank / row._prevConceptCount，供 prevConcept 渲染彩色背景。
    // 概念排名完全在前端计算（基于当前表格数据），不依赖后端。
    function _enrichConceptRankFromRows(rows, conceptField) {
        if (!rows || !rows.length) return;
        conceptField = conceptField || 'recent_zt_reason_kpl_no_today';
        var counts = {};
        rows.forEach(function (r) {
            var raw = r[conceptField];
            var c = typeof raw === 'string' ? raw.trim() : '';
            if (c && c !== '-') counts[c] = (counts[c] || 0) + 1;
        });
        var sorted = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; });
        var rankMap = {};
        sorted.forEach(function (c, i) { rankMap[c] = i + 1; });
        rows.forEach(function (r) {
            var raw = r[conceptField];
            var c = typeof raw === 'string' ? raw.trim() : '';
            if (c && c !== '-' && rankMap[c]) {
                r._prevConceptRank = rankMap[c];
                r._prevConceptCount = counts[c];
            }
        });
    }

    // ====== 列设置（列显隐 + 列展示快捷开关）：统一由 FilterTableColumns 管理 ======
    /** 本表列设置上下文；与共享 FilterTableView（prefix 'ft'）同一个 id 规则，两条路径不会同时渲染同一 filterKey。 */
    function _ftColumnsCtx(filterKey, sector, styleConfig) {
        return {
            id: 'ft:' + filterKey,
            styleConfig: styleConfig,
            filterKey: filterKey,
            isActive: function () { return _isActiveFilter(filterKey, sector); },
            onChange: function (info) {
                // 列序在渲染时生效：拖动或恢复默认后用最近一次数据整表重绘，只改显隐时原地 apply
                var cacheKey = _filterCacheKey(filterKey);
                var cached = _ftLastData[cacheKey];
                if (info && info.reordered && cached && _isActiveFilter(filterKey, sector)) {
                    _renderTableContent(filterKey, sector, cached, cacheKey, null, _ftLastInterval[filterKey] || '',
                        styleConfig, _ftLastUrl[cacheKey] || '', null);
                    return;
                }
                window.FilterTableColumns.apply(
                    document.querySelector('#ft-table-wrap table'),
                    _ftColumnsCtx(filterKey, sector, styleConfig));
            },
        };
    }

    /** 归类排序方式旁的问号（表格配置 conceptSort.helpKey，说明内容在 FilterTableStyles 里登记）。 */
    function _sortHelpButtonHtml(conceptSort) {
        if (!conceptSort || !conceptSort.helpKey) return '';
        return '<button type="button" class="qp-help-toggle" data-qp-help="' + conceptSort.helpKey
            + '" data-qp-help-width="460" aria-label="查看归类排序说明" aria-expanded="false">?</button>';
    }

    /** 构建概念/复合排序按钮组，供 toolbar 与标题区共用。 */
    function _buildFtSortControls(filterKey, styleConfig) {
        var conceptSort = styleConfig.conceptSort;
        var sortModes = conceptSort ? conceptSort.modes : styleConfig.sortModes;
        if (!sortModes || !sortModes.length) return '';
        var activeMode = _loadFtSortMode(filterKey);
        return SelectionControls.buildGroup({
            kind: 'single',
            label: conceptSort ? '归类排序方式' : '排序方式',
            labelAfterHtml: _sortHelpButtonHtml(conceptSort),
            dataAttribute: 'data-ft-sort-mode',
            items: sortModes.map(function (sm) {
                var value = conceptSort ? sm.value : sm.name;
                return {label: conceptSort ? sm.label : sm.name,
                    value: value, selected: activeMode === value};
            }),
        });
    }

    function _buildFtTitleControls(filterKey, styleConfig) {
        var conceptSort = styleConfig.conceptSort;
        return conceptSort && conceptSort.placement === 'title-after-date'
            ? _buildFtSortControls(filterKey, styleConfig) + _buildFtExtraControls(filterKey, styleConfig, true) : '';
    }

    /** 构建公共/本表列开关 + 概念排序按钮组 HTML（渲染到独立 toolbar 行）。 */
    /** 本表附加控件（列配置 styleConfig.toolbarExtra，如昨日涨停“成龙”列的行情开关），与 FilterTableView 同一钩子。 */
    function _buildFtToolbarExtra(styleConfig, data) {
        var extra = styleConfig.toolbarExtra;
        return extra && typeof extra.html === 'function' ? (extra.html(data || {}) || '') : '';
    }

    function _buildFtExtraControls(filterKey, styleConfig, inTitle, data) {
        if (styleConfig.conceptSort && styleConfig.conceptSort.placement === 'title-after-date' && !inTitle) {
            return _buildFtToolbarExtra(styleConfig, data);
        }
        var html = '';
        var toggles = styleConfig.columnToggles || [];
        var displayLocalToggles = styleConfig.columnDisplayLocalToggles || [];
        var conceptSort = styleConfig.conceptSort;
        var sortModes = conceptSort ? conceptSort.modes : styleConfig.sortModes;
        if (!toggles.length && !displayLocalToggles.length && !sortModes) {
            return inTitle ? '' : _buildFtToolbarExtra(styleConfig, data);
        }

        if (!conceptSort || conceptSort.placement !== 'title-after-date') {
            html += _buildFtSortControls(filterKey, styleConfig);
        }
        // 附加控件放在列设置之前
        if (!inTitle) html += _buildFtToolbarExtra(styleConfig, data);

        // 生成片段只用到 id 与列配置；点击与显隐由 _bindFtExtraEvents 带上 sector 绑定
        html += window.FilterTableColumns.controlsHtml(_ftColumnsCtx(filterKey, null, styleConfig));

        return html;
    }

    /** 绑定 columnToggles + sortModes 事件（每次 _paint 后调用）。 */
    function _bindFtExtraEvents(filterKey, sector, styleConfig, tableEl, intervalStr) {
        var container = document.getElementById('ft-container');
        if (!container) return;
        var toolbar = document.getElementById('ft-toolbar-bar');

        if (PanelHeader.bindRankProfileDropdown) {
            PanelHeader.bindRankProfileDropdown(container, function (profile) {
                _changeRankProfile(filterKey, sector, styleConfig, intervalStr, profile);
            });
        }

        // 用最近一次数据原样重绘（排序方式、本表附加控件切换后共用）
        function rerenderFromCache() {
            var cacheKey = _filterCacheKey(filterKey);
            var cached = _ftLastData[cacheKey];
            if (cached) {
                _renderTableContent(filterKey, sector, cached, cacheKey, null, intervalStr,
                    styleConfig, _ftLastUrl[cacheKey] || '', null);
            } else {
                _renderFilterTable(sector);
            }
        }

        // ---- Sort mode 点击 ----
        container.querySelectorAll('[data-ft-sort-mode]').forEach(function (el) {
            el.addEventListener('click', function () {
                var modeName = el.getAttribute('data-ft-sort-mode');
                var current = _loadFtSortMode(filterKey);
                if (current === modeName) {
                    _saveFtSortMode(filterKey, null);  // 再次点击取消
                } else {
                    _saveFtSortMode(filterKey, modeName);
                }
                rerenderFromCache();
            });
        });

        // ---- 本表附加控件（如昨日涨停“成龙”列的行情开关）----
        if (toolbar && styleConfig.toolbarExtra && typeof styleConfig.toolbarExtra.bind === 'function') {
            styleConfig.toolbarExtra.bind(toolbar, rerenderFromCache);
        }

        // ---- 列设置 + 列展示快捷开关（标题区或工具栏里都可能有）----
        window.FilterTableColumns.bind(container, _ftColumnsCtx(filterKey, sector, styleConfig));
    }

    // ====== Sort Mode（排序方式按钮）持久化 ======
    function _ftSortModeKey(filterKey) {
        var sc = (window.FilterTableStyles && window.FilterTableStyles[filterKey]) || {};
        return (sc.storageKey || ('ft-' + filterKey)) + '_sortmode';
    }
    function _loadFtSortMode(filterKey) {
        var sc = (window.FilterTableStyles && window.FilterTableStyles[filterKey]) || {};
        try {
            var stored = localStorage.getItem(_ftSortModeKey(filterKey));
            if (stored === _SORT_MODE_NONE) return null;
            var conceptSort = sc.conceptSort;
            var modes = conceptSort ? conceptSort.modes : (sc.sortModes || []);
            if (stored && modes.some(function (mode) {
                return (conceptSort ? mode.value : mode.name) === stored;
            })) return stored;
            return conceptSort ? conceptSort.defaultMode : (sc.defaultSortMode || null);
        } catch (e) {
            return sc.conceptSort ? sc.conceptSort.defaultMode : (sc.defaultSortMode || null);
        }
    }
    function _saveFtSortMode(filterKey, modeName) {
        var sc = (window.FilterTableStyles && window.FilterTableStyles[filterKey]) || {};
        try {
            if (modeName) localStorage.setItem(_ftSortModeKey(filterKey), modeName);
            else if ((sc.conceptSort && sc.conceptSort.defaultMode) || sc.defaultSortMode) {
                localStorage.setItem(_ftSortModeKey(filterKey), _SORT_MODE_NONE);
            }
            else localStorage.removeItem(_ftSortModeKey(filterKey));
        } catch (e) {}
    }
    function _sortFtConceptLayer(rows, styleConfig, activeModeName, renderer, headerSort) {
        var conceptSort = styleConfig.conceptSort;
        if (!conceptSort || !activeModeName || !window.StockSortStrategies
            || typeof window.StockSortStrategies.sortConceptGroups !== 'function') return null;
        return window.StockSortStrategies.sortConceptGroups(rows, {
            conceptField: conceptSort.conceptField,
            conceptMode: activeModeName,
            styleConfig: styleConfig,   // 今日跌停等表级封单口径（sealSortLargestFirst）
            withinGroupSortFn: headerSort
                ? function (groupRows) { return renderer.sortRows(groupRows, headerSort); }
                : null,
        });
    }

    function _bindTop100BoardScope(filterKey, sector, data, cacheKey, intervalStr,
            styleConfig, url) {
        if (filterKey !== 'intraday_strong_top100') return;
        var toolbar = document.getElementById('ft-toolbar-bar');
        if (!toolbar || !toolbar.querySelectorAll) return;
        // 共享视图的排序/状态刷新会替换按钮；委托到稳定工具栏，重绑时更新数据闭包。
        if (toolbar._ftTop100BoardScopeHandler) {
            toolbar.removeEventListener('click', toolbar._ftTop100BoardScopeHandler);
        }
        toolbar._ftTop100BoardScopeHandler = function (event) {
            if (!_isActiveFilter(filterKey, sector)) return;
            var button = event.target.closest('[data-ft-top100-board-scope]');
            if (!button || !toolbar.contains(button)) return;
            var clickedScope = button.getAttribute('data-ft-top100-board-scope');
            var currentScope = _top100BoardScope();
            var nextScope = currentScope === clickedScope ? 'all' : clickedScope;
            if (nextScope === currentScope) return;
            _ftBoardScope[filterKey] = _boardScope(nextScope, 'all');
            try {
                localStorage.setItem(_TOP100_BOARD_SCOPE_STORAGE_KEY,
                    _ftBoardScope[filterKey]);
            } catch (error) {}
            _renderTableContent(
                filterKey, sector, data, cacheKey, null, intervalStr,
                styleConfig, url, null);
        };
        toolbar.addEventListener('click', toolbar._ftTop100BoardScopeHandler);
    }

    // ====== 渲染核心：把数据渲染到 title-bar + table-wrap（不碰 controls-bar） ======
    /** 渲染表格内容到 title-bar + table-wrap（控件栏不动）。
     *  apiCostMs=null 表示从缓存渲染（跳过 debug 面板更新）；renderStart=null 表示跳过渲染耗时统计。 */
    /** 原因到了或变了（itl:reasons）：开着的表带原因列（今日涨停的涨停原因、其余个股表的近期涨停原因，都在渲染前补列）
     *  就用缓存数据重画；近期涨停原因的往日定稿是另一天，不比日期。原因小框开着时这一轮跳过。 */
    function _onZtReasons(event) {
        var root = document.getElementById('ft-container');
        var R = window.IntradayTimelineReasons;
        var filterKey = root && root.dataset ? root.dataset.filterKey : '';
        var styleConfig = filterKey && window.FilterTableStyles && window.FilterTableStyles[filterKey];
        if (!_ctx || !R || !styleConfig || typeof styleConfig.prepareData !== 'function') return;
        if (R.popOpen(document.getElementById('ft-table-wrap'))) return;
        var cacheKey = _filterCacheKey(filterKey);
        var cached = _ftLastData[cacheKey];
        if (!cached) return;
        if (filterKey === 'today_zt' && event && event.detail && event.detail.tradeDate !== cached.trade_date) return;
        _repaintFromCache(cacheKey, filterKey, _ctx.getCurrentSector(), null, null,
            _ftLastInterval[filterKey] || '', styleConfig, _ftLastUrl[cacheKey] || '');
    }

    // timeline_reasons.js 在本文件之后加载，事件名直接写（与它的 EVENT 常量一致），用到时再取模块。
    window.document.addEventListener('itl:reasons', _onZtReasons);

    function _renderTableContent(filterKey, sector, data, cacheKey, apiCostMs, intervalStr, styleConfig, url, renderStart) {
        if (!_isActiveFilter(filterKey, sector)) return;
        _ftLastInterval[filterKey] = intervalStr;
        var _presentation = _resolvePresentationSnapshot(cacheKey, filterKey, apiCostMs);
        if (filterKey === 'supervision' && window.SupervisionTables) {
            _updateTitleBar('');
            _updateToolbar('');
            window.SupervisionTables.render(data, {
                apiMs: _presentation.apiMs, intervalStr: intervalStr, requestUrl: url,
                refreshCount: _presentation.refreshCount,
            });
            return;
        }

        // Top100 / 近期 Top 的完整用户可见呈现交给共享视图：标题、说明、调试入口、
        // 可选控件、表格和排序均不再由情绪页适配器拼装。
        if (_usesSharedView(filterKey)) {
            var sharedView = _getSharedView();
            if (sharedView) {
                var sharedData = data;
                var sharedSpec = {
                    filterKey: filterKey,
                    sectorName: sector,
                    deferTableUntilVisible: filterKey === 'recent_top_earn',
                    data: data,
                    presentation: {
                        refreshKey: 'ft:' + filterKey,
                        intervalStr: intervalStr,
                        apiMs: _presentation.apiMs,
                        refreshCount: _presentation.refreshCount,
                        requestUrl: url,
                        renderStart: renderStart,
                        payloadKb: data.payload_kb,
                        changedFalse: !!_ftChangedFalse[cacheKey],
                        refreshSource: _ftRefreshSource[cacheKey] || null,
                    },
                };
                if (filterKey === 'intraday_strong_top100') {
                    var top100Scope = _top100BoardScope();
                    _ftBoardScope[filterKey] = top100Scope;
                    sharedData = _top100ScopedData(data, top100Scope);
                    sharedSpec.leadingControlsHtml = _top100BoardScopeHtml(top100Scope);
                    sharedSpec.data = sharedData;
                }
                if (filterKey === 'intraday_strong_top100'
                        || filterKey === 'recent_top_earn') {
                    sharedSpec.rankProfile = _effectiveRankProfile(filterKey, styleConfig, data);
                    if (filterKey === 'intraday_strong_top100') {
                        sharedSpec.onRankProfileChange = function (profile) {
                            _changeRankProfile(
                                filterKey, sector, styleConfig, intervalStr, profile);
                        };
                    }
                }
                sharedView.render(sharedSpec);
                _bindTop100BoardScope(
                    filterKey, sector, data, cacheKey, intervalStr, styleConfig, url);
                return;
            }
        }

        // 列定义可以在渲染前补列（今日涨停的「涨停原因」，见 filter_table_styles.js 末尾）
        if (typeof styleConfig.prepareData === 'function') data = styleConfig.prepareData(data) || data;
        var renderer = _rendererForRankProfile(filterKey, styleConfig, data);

        // ---- 排序：概念层决定组顺序；表头层只在组内排序 ----
        var rowsForRender = renderer.prepareRows(data.rows || [], data.cols || styleConfig.COL_ORDER);
        var sort = renderer.getSort();
        var activeModeName = _loadFtSortMode(filterKey);
        var conceptRows = _sortFtConceptLayer(
            rowsForRender, styleConfig, activeModeName, renderer, sort);
        var conceptLayerActive = !!conceptRows;
        var activeMode = (styleConfig.sortModes || []).find(function (mode) {
            return mode.name === activeModeName;
        });
        if (conceptLayerActive) {
            rowsForRender = conceptRows;
        } else if (sort) {
            // 纯单列排序由 buildHtml 执行。
        } else if (activeMode && activeMode.sortFn) {
            rowsForRender = activeMode.sortFn(rowsForRender);
        } else if (styleConfig.defaultSortFn) {
            // 无表头排序 + 配置了默认排序 → 前端执行默认排序
            rowsForRender = styleConfig.defaultSortFn(rowsForRender);
        }

        var meta = _ftSectorMeta(filterKey);
        var _delayStats = PanelHeader.calcDelayStats(data._meta, Date.now());
        var _wifiHtml = (typeof window.DebugPopover !== 'undefined')
            ? window.DebugPopover.iconHtml({ delayS: _delayStats ? _delayStats.p50_s : null }) : '';

        var dataForRender = Object.assign({}, data, { elapsed_ms: null, payload_kb: null, rows: rowsForRender });

        var _renderOpts = null;
        if (styleConfig.showRowNumber) {
            _renderOpts = { prependCols: [{ header: '#', cell: function (row, i) { return i + 1; }, thStyle: 'color:#888;' }] };
        }

        // ---- 构建 legacy Filter title HTML（共享目标表不会进入此分支） ----
        var titleHtml = _buildTitle(styleConfig.displayTitle || sector, meta, data.trade_date,
            data.updated_at, intervalStr, _wifiHtml, _presentation.apiMs,
            _presentation.refreshCount, _buildFtTitleControls(filterKey, styleConfig),
            _rankProfilePickerHtml(filterKey, styleConfig, data));
        var extraHtml = _buildFtExtraControls(filterKey, styleConfig, false, data);
        _updateTitleBar(titleHtml);
        _updateToolbar(extraHtml);
        _renderOpts = _renderOpts || {};
        _renderOpts.rowsAlreadySorted = conceptLayerActive;
        _renderOpts.columnOrder = window.FilterTableColumns.orderCols(
            _ftColumnsCtx(filterKey, sector, styleConfig), data.cols || []);
        _updateTableBody(renderer.buildHtml(dataForRender, sort, _renderOpts));

        // ---- 列显隐：渲染后立即按列设置隐藏列 ----
        window.FilterTableColumns.apply(document.querySelector('#ft-table-wrap table'),
            _ftColumnsCtx(filterKey, sector, styleConfig));
        if (typeof styleConfig.afterRender === 'function') styleConfig.afterRender(document.getElementById('ft-table-wrap'));

        var container = document.getElementById('ft-container');
        if (_ftSortHost[filterKey] && _ftSortHost[filterKey] !== container) {
            renderer.unbindSortEvents(_ftSortHost[filterKey]);
        }
        _ftSortHost[filterKey] = container;
        renderer.bindSortEvents(container, function (nextSort) {
            if (!_isActiveFilter(filterKey, sector)) return;
            // 前端纯排序：只移动既有 tr，不触发 API，也不重新生成整张表。
            var ck = _filterCacheKey(filterKey);
            var cached = _ftLastData[ck];
            if (cached) {
                var nextRows = renderer.prepareRows(
                    cached.rows || [], cached.cols || styleConfig.COL_ORDER);
                var currentMode = _loadFtSortMode(filterKey);
                var nextConceptRows = _sortFtConceptLayer(
                    nextRows, styleConfig, currentMode, renderer, nextSort);
                var conceptActive = !!nextConceptRows;
                if (conceptActive) {
                    nextRows = nextConceptRows;
                } else if (!nextSort && styleConfig.defaultSortFn) {
                    nextRows = styleConfig.defaultSortFn(nextRows);
                }
                var tableEl = document.querySelector('#ft-table-wrap table');
                var applyOpts = styleConfig.showRowNumber ? {rowNumberCellIndex: 0} : {};
                if (conceptActive) {
                    applyOpts.rowsAlreadySorted = true;
                    applyOpts.headerSort = nextSort;
                }
                var applied = renderer.applySortInPlace(tableEl, nextRows, nextSort, applyOpts);
                // 数据与 DOM 极端不一致时保留完整渲染兜底；正常排序不会进入这里。
                if (!applied) {
                    _renderTableContent(filterKey, sector, cached, ck, null, intervalStr,
                        styleConfig, _ftLastUrl[ck] || '', null);
                }
            }
        });

        // ---- 绑定 columnToggles + sortModes 点击事件 ----
        var _tableEl = document.querySelector('#ft-table-wrap table');
        _bindFtExtraEvents(filterKey, sector, styleConfig, _tableEl, intervalStr);

        if (_presentation.apiMs != null) {
            _attachDebugPopover(container, filterKey, url, _presentation.apiMs, data.payload_kb, _delayStats, renderStart);
        }
    }

    /** 从缓存重绘（changed:false / 304 且无提前展示缓存时调用）。
     *  data=null 表示 304 无响应体（跳过 trade_date/updated_at 同步）。 */
    function _repaintFromCache(cacheKey, filterKey, sector, data, apiCostMs, intervalStr, styleConfig, url) {
        var _cached = _ftLastData[cacheKey];
        if (!_cached) return;
        if (data && data.trade_date) _cached.trade_date = data.trade_date;
        if (data && data.updated_at) _cached.updated_at = data.updated_at;
        _renderTableContent(filterKey, sector, _cached, cacheKey, apiCostMs, intervalStr, styleConfig, url, null);
    }

    /** 渲染 Filter 新表。对齐其他 sector 的格式：直接渲染到容器 → 由壳 _saveSectorCache 缓存 → _onSwitchSector 切回时恢复。
     *  走查0706：控件栏（QPRadioGroup + N/历史/今日 dropdown）只创建一次不再随轮询重建；
     *  数据缓存按完整业务参数隔离，切换口径时若有缓存立即展示不等网络。 */
    function _clockNow() {
        return window.QPRefreshPolicy ? window.QPRefreshPolicy.now() : Date.now();
    }

    /** 取数身份：交易日 + 回放时点（cacheKey 已含口径参数）。 */
    function _fetchIdentity() {
        return String(_ctx.getTradeDate() || '') + '::'
            + (window.QP && QP.replaySignature ? QP.replaySignature() : 'off');
    }

    function _markFetched(cacheKey) {
        _ftFetchedAt[cacheKey] = {at: _clockNow(), identity: _fetchIdentity()};
    }

    /** 切小 Tab 时手上这份是否够新（同交易日 / 回放 / 口径，且距上次成功取数不到 maxAgeMs）。 */
    function _isFreshForReuse(cacheKey, maxAgeMs) {
        var record = _ftFetchedAt[cacheKey];
        return !!(maxAgeMs > 0 && record && _ftLastData[cacheKey]
            && record.identity === _fetchIdentity() && _clockNow() - record.at < maxAgeMs);
    }

    /**
     * opts.reuseMaxAgeMs：切小 Tab 时传入（S3 规则 2）——手上缓存够新就只画缓存、不发请求；
     * 主轮询、SSE、切口径不传，照旧取数。
     */
    async function _renderFilterTable(sector, opts) {
        if (_ctx.getCurrentSector() !== sector) return;
        var filterKey = _activateFilter(sector);
        if (!filterKey) { _updateTableBody('<div style="padding:16px;color:#c0392b;">未知 Filter: ' + sector + '</div>'); return; }

        var styleConfig = (window.FilterTableStyles && window.FilterTableStyles[filterKey]) || null;
        if (!styleConfig) { _updateTableBody('<div style="padding:16px;color:#c0392b;">缺少样式配置: ' + filterKey + '</div>'); return; }

        // 刷新间隔：per-filterKey 追踪（统一收口到 PanelHeader）
        var _ftIntervalStr = PanelHeader.trackRefreshInterval('ft:' + filterKey).intervalStr;

        // ★ 控件栏提前渲染（await API 之前），确保控件栏从一开始就有稳定高度，
        // 不会出现「API 返回前控件栏为空(0高度) → 返回后填充 → 布局跳变」的收缩再展开效果。
        _ensureControls(filterKey, sector);
        // ensureControls 会恢复并校验本地持久化参数，cache identity 必须在其后生成。
        var cacheKey = _filterCacheKey(filterKey);

        try {
            var _apiStart = performance.now();  // JS 侧计时起点（含网络传输）
            var td = _ctx.getTradeDate() || '';
            // trade_date 变化时强制刷新全部参数缓存
            if (_ftLastTd[filterKey] && _ftLastTd[filterKey] !== td) {
                Object.keys(_ftVer).forEach(function(k) {
                    if (k === filterKey || k.indexOf(filterKey + '::') === 0) {
                        _ftVer[k] = null;
                        _ftLastData[k] = null;
                    }
                });
            }
            _ftLastTd[filterKey] = td;

            // ★ 切换参数时：若有该口径的缓存数据，立即渲染（不等网络），消除空白/跳变
            var hasCache = !!_ftLastData[cacheKey];
            if (hasCache) {
                _renderTableContent(filterKey, sector, _ftLastData[cacheKey], cacheKey, null, _ftIntervalStr, styleConfig, _ftLastUrl[cacheKey] || '');
                if (opts && _isFreshForReuse(cacheKey, opts.reuseMaxAgeMs)) {
                    _ctx.saveSectorCache();
                    return;
                }
            }

            // 构建 URL：排名口径同时约束后端候选池与前端今R～9R展示。
            var vParam = '';
            if (_ftVer[cacheKey] != null) {
                vParam = '&version=' + _ftVer[cacheKey];
            }
            var url = '/api/filter_table?filter_key=' + filterKey + '&trade_date=' + td + vParam;
            if (filterKey === 'recent_top_earn') {
                var _n = _ftN[filterKey] || 10;
                var _historyM = _ftHistoryM[filterKey] || 20;
                var _todayM = _ftTodayM[filterKey] || 20;
                var rankProfile = _loadRankProfile(filterKey, styleConfig);
                url += '&n=' + _n
                    + '&history_m=' + _historyM + '&today_m=' + _todayM
                    + '&rank_profile=' + encodeURIComponent(rankProfile)
                    + '&board_scope=' + encodeURIComponent(
                        _ftBoardScope[filterKey] || 'all');
            }
            // R2-P4：接统一取数层（raw 保信封自查，403 游客/闸门容错内置）
            // 走查0703：ETag 条件请求（判据对齐 watchlist——仅当手上缓存正是本 URL 上次的响应才重验）
            var result = await QP.fetchJson(url, {
                raw: true,
                etag: (_ftLastUrl[cacheKey] === url && !!_ftLastData[cacheKey]),
            });
            var _apiCostMs = Math.round(performance.now() - _apiStart);  // 含网络传输的真实耗时
            if (!_isActiveFilter(filterKey, sector) || td !== (_ctx.getTradeDate() || '')
                    || cacheKey !== _filterCacheKey(filterKey)) return;

            _markFetched(cacheKey);
            if (result === QP.NOT_MODIFIED) {
                // HTTP 304：版本没变——若已提前展示缓存则只更新标题栏（刷新间隔可能变了），否则用缓存重绘
                _ftChangedFalse[cacheKey] = false;
                if (!hasCache) {
                    _repaintFromCache(cacheKey, filterKey, sector, null, _apiCostMs, _ftIntervalStr, styleConfig, url);
                }
                // 304 后更新标题栏的 debug 信息（API 耗时等）
                if (hasCache) {
                    _updateTitleBarAfterApi(cacheKey, filterKey, sector, _apiCostMs, _ftIntervalStr, url);
                }
                _ctx.saveSectorCache();
                return;
            }
            if (!result.success) {
                delete _ftFetchedAt[cacheKey];
                throw new Error(result.message || '获取失败');
            }
            var data = result.data;
            _ftLastUrl[cacheKey] = url;

            // 该交易日无 OmniSlim 数据：有旧缓存时保留旧数据（不亮空状态牌），无缓存才展示空状态
            if (data.no_data) {
                if (_ftLastData[cacheKey]) {
                    // 有缓存：保留旧数据不动，只更新标题栏（用户能看到数据不是最新的）
                    _updateTitleBarAfterApi(cacheKey, filterKey, sector, null, _ftIntervalStr, url);
                } else {
                    var _meta = _ftSectorMeta(filterKey);
                    _updateTitleBar(_buildTitle(styleConfig.displayTitle || sector, _meta,
                        data.trade_date, '', _ftIntervalStr, ''));
                    var wrap2 = document.getElementById('ft-table-wrap');
                    if (wrap2) {
                        var emptyBox = document.createElement('div');
                        wrap2.innerHTML = '';
                        wrap2.appendChild(emptyBox);
                        if (typeof EmptyState !== 'undefined') {
                            EmptyState.render(emptyBox, { message: '该交易日暂无数据' });
                        } else {
                            emptyBox.innerHTML = '<div style="padding:48px;text-align:center;color:#888;">该交易日暂无数据</div>';
                        }
                    }
                }
                _ctx.saveSectorCache();
                return;
            }

            if (data.changed === false) {
                // 版本没变（数据没变），但排序态可能变了（用户点表头排序）。
                // 后端省流量不返数据，这里用上次缓存的数据 + 最新排序态重渲染。
                _ftChangedFalse[cacheKey] = true;
                if (!hasCache) {
                    _repaintFromCache(cacheKey, filterKey, sector, data, _apiCostMs, _ftIntervalStr, styleConfig, url);
                }
                if (hasCache) {
                    _updateTitleBarAfterApi(cacheKey, filterKey, sector, _apiCostMs, _ftIntervalStr, url);
                }
                _ctx.saveSectorCache();
                return;
            }
            _ftChangedFalse[cacheKey] = false;
            _ftVer[cacheKey] = data.version;
            // 缓存一份数据，供后续「版本未变、仅排序态变」时本地重渲染
            _ftLastData[cacheKey] = data;

            // StockTableRenderer 直出 HTML（不需要管理容器引用）
            var _renderStart = performance.now();
            _renderTableContent(filterKey, sector, data, cacheKey, _apiCostMs, _ftIntervalStr, styleConfig, url, _renderStart);

            // 对齐其他 sector：渲染完后缓存 HTML，切走再切回时 _onSwitchSector 可直接恢复
            _ctx.saveSectorCache();
        } catch (e) {
            delete _ftFetchedAt[cacheKey];
            // 游客受限：QP 层已弹 toast/跳转/日期吸附，不在容器报错；页面切走被取数层丢弃（qpDropped）同样静默
            if (e && (e.guestLimited || e.qpDropped)) return;
            if (!_isActiveFilter(filterKey, sector) || td !== (_ctx.getTradeDate() || '')
                    || cacheKey !== _filterCacheKey(filterKey)) return;
            _updateTableBody('<div style="padding:16px;color:#c0392b;">加载失败: ' + e.message + '</div>');
        }
    }

    /** API 返回 304/changed:false 且已提前展示缓存时，仅更新标题栏的 debug 信息（API 耗时/WiFi 图标）。
     *  表格内容不变（缓存已展示），只刷新标题栏让用户看到刷新间隔在走。 */
    function _updateTitleBarAfterApi(cacheKey, filterKey, sector, apiCostMs, intervalStr, url) {
        if (!_isActiveFilter(filterKey, sector)) return;
        var _cached = _ftLastData[cacheKey];
        if (!_cached) return;
        if (filterKey === 'supervision' && window.SupervisionTables) {
            _renderTableContent(filterKey, sector, _cached, cacheKey, apiCostMs, intervalStr, null, url, null);
            return;
        }
        var _presentation = _resolvePresentationSnapshot(cacheKey, filterKey, apiCostMs);
        if (_usesSharedView(filterKey)) {
            var sharedView = _getSharedView();
            if (sharedView) {
                sharedView.updatePresentation({
                    filterKey: filterKey,
                    sectorName: sector,
                    // 保持共享视图中的筛选结果，否则下一次本地排序会重新显示全部行。
                    data: filterKey === 'intraday_strong_top100'
                        ? _top100ScopedData(_cached, _top100BoardScope()) : _cached,
                    presentation: {
                        refreshKey: 'ft:' + filterKey,
                        intervalStr: intervalStr,
                        apiMs: _presentation.apiMs,
                        refreshCount: _presentation.refreshCount,
                        requestUrl: url,
                        payloadKb: _cached.payload_kb,
                        changedFalse: !!_ftChangedFalse[cacheKey],
                        refreshSource: _ftRefreshSource[cacheKey] || null,
                    },
                });
                return;
            }
        }
        var meta = _ftSectorMeta(filterKey);
        var _delayStats = PanelHeader.calcDelayStats(_cached._meta, Date.now());
        var _wifiHtml = (typeof window.DebugPopover !== 'undefined')
            ? window.DebugPopover.iconHtml({ delayS: _delayStats ? _delayStats.p50_s : null }) : '';
        var _styleConfig = (window.FilterTableStyles && window.FilterTableStyles[filterKey]) || null;
        var _titleHtml = _buildTitle(
            (_styleConfig && _styleConfig.displayTitle) || sector,
            meta,
            _cached.trade_date,
            _cached.updated_at,
            intervalStr,
            _wifiHtml,
            _presentation.apiMs,
            _presentation.refreshCount,
            _styleConfig ? _buildFtTitleControls(filterKey, _styleConfig) : '',
            _styleConfig ? _rankProfilePickerHtml(filterKey, _styleConfig, _cached) : ''
        );
        var _extraHtml = _styleConfig ? _buildFtExtraControls(filterKey, _styleConfig, false, _cached) : '';
        _updateTitleBar(_titleHtml);
        _updateToolbar(_extraHtml);
        var _tableEl = document.querySelector('#ft-table-wrap table');
        if (_styleConfig) {
            _bindFtExtraEvents(filterKey, sector, _styleConfig, _tableEl, intervalStr);
        }
        var container = document.getElementById('ft-container');
        if (_presentation.apiMs != null) {
            _attachDebugPopover(container, filterKey, url, _presentation.apiMs, _cached.payload_kb, _delayStats, null);
        }
    }

    /** 标题栏构建（Review13.2 debug 放标题同行右侧；原 _renderFilterTable 局部函数，
     *  走查0703 提升为模块级——304/changed:false 共享重绘 _repaintFromCache 也要用。
     *  tradeDate = 数据属于哪个交易日（payload.trade_date）；updatedAt = OmniSlim 最近写入时间，只取时分秒。 */
    function _buildTitle(sectorName, extra, tradeDate, updatedAt, refreshInterval, wifiHtml,
        apiMs, refreshCount, leftExtraHtml, tradeDateAfterHtml) {
        return PanelHeader.buildTitleBar({
            layout: 'flex',
            titleText: sectorName,
            tradeDate: tradeDate,
            timeText: '刷新 ' + (updatedAt ? ((updatedAt.split(' ')[1]) || '') : new Date().toTimeString().slice(0, 8)),
            intervalStr: refreshInterval,
            desc: extra && extra.desc,
            apiMs: apiMs != null ? apiMs : null,
            refreshCount: refreshCount || null,
            wifiHtml: wifiHtml || '',
            leftExtraHtml: leftExtraHtml || '',
            tradeDateAfterHtml: tradeDateAfterHtml || '',
        });
    }

    /** 近期 Top 控件由共享视图一次创建；窗口、双阈值和筛选口径分别持久化。 */
    function _ensureControls(filterKey, sector) {
        if (filterKey === 'recent_top_earn' && window.FilterTableView) {
            var storageKeys = {
                n: 'ft-recent-top-n',
                historyM: 'ft-recent-top-history-m',
                todayM: 'ft-recent-top-today-m',
                rankProfile: 'ft-recent-top-earn_rank_profile',
                boardScope: 'ft-recent-top-earn_board_scope',
            };
            var storedN = _lsReadInt(storageKeys.n);
            var storedHistoryM = _lsReadInt(storageKeys.historyM);
            var storedTodayM = _lsReadInt(storageKeys.todayM);
            // 单阈值版本升级：仅在对应新字段尚未保存时，用旧 M 同时播种历史/今日。
            var legacyM = _lsReadInt('ft-recent-top-m');
            if (storedHistoryM == null) storedHistoryM = legacyM;
            if (storedTodayM == null) storedTodayM = legacyM;
            _ftN[filterKey] = _recentTopChoice(
                storedN != null ? storedN : _ftN[filterKey], _RECENT_TOP_N_OPTIONS, 10);
            _ftHistoryM[filterKey] = _recentTopChoice(
                storedHistoryM != null ? storedHistoryM : _ftHistoryM[filterKey],
                _RECENT_TOP_HISTORY_M_OPTIONS, 20);
            _ftTodayM[filterKey] = _recentTopChoice(
                storedTodayM != null ? storedTodayM : _ftTodayM[filterKey],
                _RECENT_TOP_TODAY_M_OPTIONS, 20);
            _ftBoardScope[filterKey] = _lsReadString(storageKeys.boardScope);
            if (['10cm', 'non_10cm'].indexOf(_ftBoardScope[filterKey]) < 0) {
                _ftBoardScope[filterKey] = 'all';
            }

            var sharedView = _getSharedView();
            if (!sharedView) return;
            sharedView.ensureRecentTopControls({
                n: _ftN[filterKey] || 10,
                historyM: _ftHistoryM[filterKey] || 20,
                todayM: _ftTodayM[filterKey] || 20,
                rankProfile: _loadRankProfile(filterKey,
                    (window.FilterTableStyles && window.FilterTableStyles[filterKey]) || {}),
                boardScope: _ftBoardScope[filterKey],
                storageKeys: storageKeys,
                onChange: function (next) {
                    var previousKey = _filterCacheKey(filterKey);
                    _ftN[filterKey] = next.n;
                    _ftHistoryM[filterKey] = next.historyM;
                    _ftTodayM[filterKey] = next.todayM;
                    _ftBoardScope[filterKey] = ['10cm', 'non_10cm'].indexOf(
                        next.boardScope) >= 0 ? next.boardScope : 'all';
                    _saveRankProfile(filterKey,
                        (window.FilterTableStyles && window.FilterTableStyles[filterKey]) || {},
                        next.rankProfile);
                    var nextKey = _filterCacheKey(filterKey);
                    if (previousKey === nextKey) _ftVer[nextKey] = null;
                    _renderFilterTable(sector);
                },
            });
            _ftControlsRendered[filterKey] = true;
            return;
        }
        var bar = document.getElementById('ft-controls-bar');
        if (bar) {
            bar.innerHTML = '';
            bar.style.display = 'none';
            bar.style.minHeight = '';
        }
        _ftControlsRendered = {};
    }

    /** WiFi 调试面板挂载（走查0703：完整面板=延迟 + 数据版本 + 200/304/版本未变三态 + SSE/刷新源） */
    function _attachDebugPopover(container, filterKey, url, apiCostMs, payloadKb, delayStats, renderStart) {
        if (typeof window.DebugPopover === 'undefined') return;
        var _m = (window.QP && QP.fetchMeta) ? QP.fetchMeta(url) : null;
        // debug 面板的 changedFalse/refreshSource 使用当前筛选+展示缓存键
        var ck = _filterCacheKey(filterKey);
        window.DebugPopover.attach(container, {
            api_ms: apiCostMs,
            payload_kb: payloadKb,
            render_ms: renderStart != null ? (performance.now() - renderStart) : null,
            delay_stats: delayStats,
            version: _m ? _m.etag : null,
            req_status: _m ? _m.status : null,
            req_changed_false: !!_ftChangedFalse[ck],
            refresh_source: _ftRefreshSource[ck],
        });
        _ftEverPainted[ck] = true;
    }

    /** Filter 表的标题/说明元数据（Review13.2） */
    function _ftSectorMeta(filterKey) {
        var META = {
            'top_earn':                { desc: '当日赚钱效应最强的个股' },
            'top_loss':                { desc: '当日亏钱效应最强的个股' },
        };
        return META[filterKey] || {};
    }

    // ====== 走查0703：SSE tick → 当前 Filter 表立即刷新（对齐 watchlist_panel 同款接线，
    // 主轮询照跑作兜底，ETag 使冗余轮询近零成本） ======
    var _ftStreamOff = null;   // 订阅句柄（只订一次）
    function _ensureStream() {
        if (_ftStreamOff || typeof window === 'undefined' || !window.QP || !window.QP.stream) return;
        _ftStreamOff = window.QP.stream.subscribe({
            scope: 'sentiment',
            onTick: function () {
                var sector = _ctx && _ctx.getCurrentSector();
                var fk = sector && window.FILTER_SECTOR_MAP && window.FILTER_SECTOR_MAP[sector];
                if (fk) {
                    var ck = _filterCacheKey(fk);
                    _ftRefreshSource[ck] = 'sse';   // 本次刷新由 SSE tick 触发
                    _renderFilterTable(sector);
                }
            },
        });
    }

    function destroy() {
        if (_ftStreamOff) { try { _ftStreamOff(); } catch (e) {} _ftStreamOff = null; }
        Object.keys(_ftRenderer).forEach(function (filterKey) {
            var renderer = _ftRenderer[filterKey];
            if (renderer && renderer.destroy) renderer.destroy();
        });
        if (_sharedFilterView && _sharedFilterView.destroy) _sharedFilterView.destroy();
        if (window.SupervisionTables) window.SupervisionTables.destroy();
        _sharedFilterView = null;
        _ftRenderer = {};
        _ftSortHost = {};
        // 控件实例跟随 DOM 生命周期，销毁后不得沿用上一轮的“已渲染”标记。
        _ftControlsRendered = {};
        _ctx = null;
    }

    return {
        // sector 切换时可同步调用；render() 也会兜底调用，保持外部入口兼容。
        activate: _activateFilter,
        /** 对外唯一入口：存 ctx 并渲染（调用点与拆分前的 _renderFilterTable 一一对应） */
        render: async function (sector, ctx, opts) {
            _ctx = ctx;
            _activateFilter(sector, ctx);
            _ensureStream();
            var fk = window.FILTER_SECTOR_MAP && window.FILTER_SECTOR_MAP[sector];
            if (fk) {
                var ck = _filterCacheKey(fk);
                _ftRefreshSource[ck] = _ftEverPainted[ck] ? 'poll' : 'init';   // onTick 会覆盖为 'sse'
            }
            await _renderFilterTable(sector, opts);
        },
        destroy: destroy,
    };
})();
