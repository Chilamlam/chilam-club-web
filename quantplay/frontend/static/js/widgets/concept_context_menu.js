/** 全站统一概念操作菜单 —— 凡是有概念的地方（表格概念列 / 概念列表 / 概念图 / 个股弹窗），
 * 桌面右键或触屏长按概念弹同一套菜单：① 关注概念可反复加入/移除（ConceptWatchlistStore，全站唯一的关注列表：
 * 整体情绪页「关注概念」、A股盯盘左栏「关注概念」、龙头图「题材筛选池」关注区共用，2026-10-15 由三项合成一项）
 * ② 「查看概念近期走势数据」打开概念走势弹窗（ConceptMetricsPopup；概念雷达点指标列不再弹它，2026-10-14）。
 *
 * 模式：仿 stock_row_menu.js 的全局 document 级 contextmenu 委托 + 三路关闭（mousedown/contextmenu/Escape）。
 * 命中规则：右键或长按落在带 data-cn-name 属性的概念元素上（全站概念渲染点统一打标），
 * 以及各模块显式调用 show(event, concept)（概念图 ECharts 柱段、子概念竖列等非 data 属性场景）。
 *
 * name→code 解析器：整体情绪页和A股盯盘按概念 code 取数，但表格概念列只有名字。
 * 惰性拉 /api/concept_list（KPL 一级概念全表，同名取强度最高者）与 /api/concept_name_index（当天概念日指标里
 * 一级、二级概念的名称索引）两份映射；查名字时依次试原名、补或去掉「概念」后缀（「机器人」→「机器人概念」），
 * 每个写法先查一级列表再查名称索引，不做包含匹配（「硅片」可能是半导体硅片也可能是光伏硅片，宁可不配）。
 * 2026-10-24 实测：看盘表概念列（开盘啦涨停原因）只查一级列表约 62% 找得到，加上兜底约 95%。
 * 右键菜单的加入关注、全站左键打开概念弹窗都走这一处。映射就绪后顺手给关注列表里没有 code 的条目补上。
 * 查不到 code 时仍可按名字加入关注，但只在龙头图题材筛选里生效（另两处的展示源是开盘啦概念库，没有这个名字）。
 *
 * 左键（2026-10-24，方案「个股与概念弹窗统一」第六节）：同一套命中规则，左键或触屏单击概念打开个股弹窗
 * 「概念进来」（StockMarketPopup.openConcept；点击处在股票行里就把这只股作为默认选中）；长按仍是菜单，
 * 长按后的合成点击在捕获阶段被拦下。不接管：弹窗内部、按钮 / 链接 / 折叠标题里的概念、祖先带
 * data-concept-click="none" 的、页面自己已处理（阻止默认或停止冒泡）的点击——A股盯盘就是这样：本页自己打开弹窗
 * 并联动走势图，再阻止默认（10-24 用户定，盯盘页点概念同样打开弹窗）。
 * 事件命中一律按原始目标（composedPath 第一个），终极复盘这类 open 影子 DOM 里的概念同样可点。
 *
 * 用法：app_main_tab_v3.html 加载本文件后调用 ConceptContextMenu.init() 即完成全站委托（幂等）；
 * 显式场景调用 ConceptContextMenu.show(event, {code, name, level, source})。
 */
window.ConceptContextMenu = (function () {
    'use strict';

    var _menuEl = null;             // 当前菜单 DOM
    var _closeHandler = null;       // mousedown/contextmenu close handler（解绑防泄漏）
    var _toastEl = null;            // 轻提示 DOM
    var _toastTimer = null;         // toast 自动消失 timer
    // 个股详情层为 10030，概念走势层为 10070。右键操作层必须高于两者，
    // 否则在“个股详情 → 概念反查”中菜单已创建却会被弹窗完整遮住。
    var MENU_Z_INDEX = 10080;
    var TOAST_Z_INDEX = 10100;
    var LONG_PRESS_MS = 550;
    var LONG_PRESS_MOVE_PX = 12;
    var LONG_PRESS_CLICK_GUARD_MS = 700;

    // name→code 映射缓存 { name: {code, level, score} }；null = 加载失败（60s 内不重试）
    var _nameMap = null;
    var _mapPromise = null;
    var _mapFailAt = 0;
    // 名称索引（含二级概念）{ name: {concept_code, parent_code} }，按交易日缓存；null = 未加载或加载失败
    var _indexMap = null;
    var _indexDate = null;
    var _indexPromise = null;
    var _indexFailAt = 0;

    var MENU_HELP = {
        watch: '<div class="qp-help-title">关注概念</div>'
            + '<div class="qp-help-intro">加进来后，整体情绪、A股盯盘和龙头图的关注概念里都会出现。</div>'
            + '<div class="qp-help-note">已关注的再点一次就移除，在任何一处取关三处一起移除。</div>',
        trend: '<div class="qp-help-title">概念近期走势数据</div>'
            + '<div class="qp-help-intro">看这个概念最近几天的走势：拉升家数、涨跌停、赚亏钱效应、强度、资金和龙头。</div>',
    };

    function _color(name) {
        return window.QP && typeof window.QP.c === 'function' ? window.QP.c(name) : 'currentColor';
    }

    function _escapeAttr(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/"/g, '&quot;')
            .replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    // ====== name→code 解析器 ======

    function _mapScore(row) {
        var raw = row && row.strength;
        if (raw != null && raw !== '') {
            var s = Number(raw);
            if (Number.isFinite(s)) return s;
        }
        var c = Number(row && row.stock_count);
        return Number.isFinite(c) ? c : 0;
    }

    function _buildNameMap(rows) {
        var map = {};
        (rows || []).forEach(function (r) {
            var name = String((r && r.concept_name) || '').trim();
            var code = String((r && r.concept_code) || '').trim();
            if (!name || !code) return;
            var score = _mapScore(r);
            var old = map[name];
            if (!old || score > old.score) {
                map[name] = {code: code, level: String((r && r.level) || ''), score: score};
            }
        });
        return map;
    }

    /** 兼容 QP.fetchJson(raw) 的真实 API 信封，以及测试/旧调用方直接传数组的形态。 */
    function _extractConceptRows(result) {
        if (Array.isArray(result)) return result;
        if (!result || typeof result !== 'object') return [];
        if (Array.isArray(result.rows)) return result.rows;
        if (Array.isArray(result.list)) return result.list;
        if (Array.isArray(result.data)) return result.data;
        if (result.data && Array.isArray(result.data.list)) return result.data.list;
        if (result.data && Array.isArray(result.data.rows)) return result.data.rows;
        return [];
    }

    /** 当前页面选中的交易日；滑条未就绪时回退到游客窗口末端（游客首屏默认落点）。 */
    function _currentTradeDate() {
        try {
            if (window.globalDateSlider && typeof window.globalDateSlider.getValue === 'function') {
                var value = window.globalDateSlider.getValue();
                if (value && value !== '实时') return value;
            }
        } catch (error) { /* 取不到日期时退回窗口兜底，交给后端判定 */ }
        return window.qpGuestMaxDate || '';
    }

    /**
     * 预热要等登录角色（与游客可见窗口）就绪再发：首屏 session 响应返回前发请求，
     * 会因拿不到角色和日期而变成「不带 trade_date」，被游客兜底当实时请求拒掉，
     * 白跑一次请求还弹一次限制提示。
     */
    function _whenContextReady() {
        if (window.qpRole && (window.qpRole !== 'guest' || window.qpGuestMaxDate)) {
            return Promise.resolve();
        }
        return new Promise(function (resolve) {
            var deadline = Date.now() + 3000;
            (function poll() {
                if ((window.qpRole && (window.qpRole !== 'guest' || window.qpGuestMaxDate))
                        || Date.now() > deadline) {
                    return resolve();
                }
                setTimeout(poll, 100);
            })();
        });
    }

    /**
     * name→code 解析用的概念全表请求。
     * 游客的服务端兜底只放行带窗口内 trade_date 的请求：不带日期会被当成实时请求拒掉，
     * 菜单就会出现「加关注失败 + 限制提示」。这里带上当前日期，菜单在游客下同样可用；
     * 会员保持原有不带日期行为，避免改变其概念强度取值口径。
     */
    function _nameMapUrl() {
        var url = '/api/concept_list';
        if (window.qpRole !== 'guest') return url;
        var tradeDate = _currentTradeDate();
        return tradeDate ? url + '?trade_date=' + encodeURIComponent(tradeDate) : url;
    }

    function _loadNameMap() {
        if (_mapPromise) return _mapPromise;      // 加载中复用同一请求
        if (_nameMap) return Promise.resolve(_nameMap);
        if (_mapFailAt && Date.now() - _mapFailAt < 60000) return Promise.resolve(null);  // 失败冷却
        _mapPromise = QP.fetchJson(_nameMapUrl(), {raw: true})
            .then(function (result) {
                if (result && result.success === false) throw new Error('concept_list 返回失败');
                _nameMap = _buildNameMap(_extractConceptRows(result));
                _mapPromise = null;
                _fillWatchCodes();
                return _nameMap;
            })
            .catch(function () {
                _mapFailAt = Date.now();
                _mapPromise = null;
                return null;
            });
        return _mapPromise;
    }

    /** 概念名称索引（一级 + 二级）；按当前交易日缓存，换日重取，失败 60 秒内不重试。 */
    function _loadNameIndex() {
        var tradeDate = _currentTradeDate();
        if (_indexMap && _indexDate === tradeDate) return Promise.resolve(_indexMap);
        if (_indexPromise) return _indexPromise;
        if (_indexFailAt && Date.now() - _indexFailAt < 60000) return Promise.resolve(null);
        var url = '/api/concept_name_index' + (tradeDate ? '?trade_date=' + encodeURIComponent(tradeDate) : '');
        _indexPromise = QP.fetchJson(url, {raw: true})
            .then(function (result) {
                if (!result || result.success === false) throw new Error('concept_name_index 返回失败');
                var items = result.data && result.data.items;
                _indexMap = items && typeof items === 'object' ? items : {};
                _indexDate = tradeDate;
                _indexPromise = null;
                _fillWatchCodes();
                return _indexMap;
            })
            .catch(function () {
                _indexFailAt = Date.now();
                _indexPromise = null;
                return null;
            });
        return _indexPromise;
    }

    /** 名字的几种写法：原名，再补或去掉「概念」后缀（开盘啦一级概念常带后缀，涨停原因与复盘题材常不带）。 */
    function _nameVariants(name) {
        var raw = String(name || '').trim();
        if (!raw) return [];
        var suffix = '概念';
        var other = raw.length > suffix.length && raw.slice(-suffix.length) === suffix
            ? raw.slice(0, -suffix.length) : raw + suffix;
        return [raw, other];
    }

    /** 在两份映射里按写法顺序查：每个写法先查一级列表、再查名称索引；查不到返回 null。 */
    function _lookup(name, listMap, indexMap) {
        var variants = _nameVariants(name);
        for (var i = 0; i < variants.length; i += 1) {
            var v = variants[i];
            var hit = listMap && listMap[v];
            if (hit && hit.code) return {code: hit.code, level: hit.level || 'L1', name: v};
            var item = indexMap && indexMap[v];
            if (item && item.concept_code) {
                return {code: String(item.concept_code), level: item.parent_code ? 'L2' : 'L1', name: v};
            }
        }
        return null;
    }

    /** 解析概念名 → {code, level, name（概念库里的名字）}；查不到返回 null。 */
    function _resolveName(name) {
        return Promise.all([_loadNameMap(), _loadNameIndex()]).then(function (maps) {
            return _lookup(name, maps[0], maps[1]);
        });
    }

    /** 两份映射都已就绪（或已确定取不到）：同步查的结果就是最终结果。 */
    function _mapsSettled() {
        var listDone = !!_nameMap || (!_mapPromise && !!_mapFailAt);
        var indexDone = (!!_indexMap && _indexDate === _currentTradeDate()) || (!_indexPromise && !!_indexFailAt);
        return listDone && indexDone;
    }

    // ====== 存储动作 ======

    function _store() { return window.ConceptWatchlistStore || null; }

    function _watched(code, name) {
        var CS = _store();
        return !!(CS && (code || name) && CS.contains({code: code, name: name}));
    }

    function _addWatch(code, name, level) {
        var CS = _store();
        if (!CS || !CS.add({code: code, name: name, level: level || ''})) return false;
        _toast(code ? '已加入关注概念：' + name
            : '已加入关注概念：' + name + '（概念库里没有这个名字，只在龙头图题材筛选里生效）');
        return true;
    }

    function _removeWatch(code, name) {
        var CS = _store();
        if (!CS || !CS.remove(code || name)) return false;
        _toast('已移除关注概念：' + name);
        return true;
    }

    /** 名字映射已加载时同步查 {code, level}；没加载或查不到返回 null（龙头图按名字加关注时用）。 */
    function cachedCode(name) {
        var hit = _lookup(name, _nameMap, _indexMap);
        return hit ? {code: hit.code, level: hit.level} : null;
    }

    /** 关注列表里按名字加的条目，名字映射就绪后补上 code，整体情绪页和A股盯盘才能取到数。 */
    function _fillWatchCodes() {
        var CS = _store();
        if (CS && typeof CS.fillCodes === 'function') CS.fillCodes(cachedCode);
    }

    // ====== 轻 toast（1.5s 自动消失） ======

    function _toast(message) {
        if (!_toastEl) {
            _toastEl = document.createElement('div');
            _toastEl.style.cssText = 'position:fixed;top:64px;right:20px;z-index:' + TOAST_Z_INDEX + ';'
                + 'background:rgba(51,51,51,0.92);color:#fff;padding:9px 16px;border-radius:6px;'
                + 'font-size:13px;box-shadow:0 4px 12px rgba(0,0,0,0.2);max-width:320px;'
                + 'transition:opacity 0.25s;opacity:0;pointer-events:none;';
            document.body.appendChild(_toastEl);
        }
        _toastEl.textContent = message;
        _toastEl.style.opacity = '1';
        if (_toastTimer) clearTimeout(_toastTimer);
        _toastTimer = setTimeout(function () {
            if (_toastEl) _toastEl.style.opacity = '0';
        }, 1500);
    }

    // ====== 菜单 UI ======

    /** 菜单定位：同时补偿主站 CSS zoom 与手机 pinch-zoom 后的 Visual Viewport。 */
    function _menuPosition(clientX, clientY, width, height) {
        var zoom = parseFloat(document.documentElement.style.zoom) || 1;
        var viewport = window.visualViewport;
        var viewportScale = viewport && Number(viewport.scale) > 0
            ? Number(viewport.scale) : 1;
        var viewportLeft = viewport && isFinite(Number(viewport.offsetLeft))
            ? Number(viewport.offsetLeft) : 0;
        var viewportTop = viewport && isFinite(Number(viewport.offsetTop))
            ? Number(viewport.offsetTop) : 0;
        var viewportWidth = viewport && Number(viewport.width) > 0
            ? Number(viewport.width) : (window.innerWidth || 0);
        var viewportHeight = viewport && Number(viewport.height) > 0
            ? Number(viewport.height) : (window.innerHeight || 0);
        var edge = 4;
        var minX = viewportLeft / zoom + edge;
        var minY = viewportTop / zoom + edge;
        var x = (viewportLeft + (Number(clientX) || 0)) / zoom;
        var y = (viewportTop + (Number(clientY) || 0)) / zoom;
        var displayWidth = width / viewportScale;
        var displayHeight = height / viewportScale;
        var maxX = (viewportLeft + viewportWidth) / zoom - displayWidth - edge;
        var maxY = (viewportTop + viewportHeight) / zoom - displayHeight - edge;
        return {
            left: Math.round(maxX < minX ? minX : Math.max(minX, Math.min(x, maxX))),
            top: Math.round(maxY < minY ? minY : Math.max(minY, Math.min(y, maxY))),
            scale: viewportScale,
        };
    }

    function _setMenuItemState(itemEl, state) {
        // state: {label, disabled, mode}; mode=remove 时保持可点，并用警示色明确表示反向动作。
        itemEl.textContent = state.label;
        itemEl.classList.toggle('is-disabled', !!state.disabled);
        itemEl.classList.toggle('is-remove', state.mode === 'remove');
        itemEl.disabled = !!state.disabled;
        itemEl.setAttribute('aria-disabled', state.disabled ? 'true' : 'false');
        itemEl.style.color = state.disabled ? _color('GREY_5')
            : (state.mode === 'remove' ? _color('RED_WINE_DARK') : _color('BLACK'));
        itemEl.style.background = 'transparent';
        itemEl.style.cursor = state.disabled ? 'default' : 'pointer';
    }

    function _watchItemLabel(concept, resolved, resolvedDone) {
        var code = (concept && concept.code) || (resolved && resolved.code) || '';
        var name = String((concept && concept.name) || '').trim();
        if (_watched(code, name)) return {label: '－ 移除关注概念', disabled: false, mode: 'remove'};
        if (code || resolvedDone) return {label: '＋ 加入关注概念', disabled: false, mode: 'add'};
        return {label: '⏳ 加入关注概念（正在识别）', disabled: true};
    }

    function _trendItemLabel(concept, resolved, resolvedDone) {
        var code = (concept && concept.code) || (resolved && resolved.code) || '';
        if (code) return {label: '查看概念近期走势数据', disabled: false, mode: 'view'};
        if (resolvedDone) return {label: '概念库中未找到，无法查看走势', disabled: true};
        return {label: '⏳ 查看概念近期走势数据（正在识别）', disabled: true};
    }

    function _createHelpButton(key, label) {
        var button = document.createElement('button');
        button.type = 'button';
        button.className = 'qp-help-toggle cn-menu-help';
        button.textContent = '?';
        button.setAttribute('data-qp-help', key);
        button.setAttribute('data-qp-help-width', '300');
        button.setAttribute('data-qp-help-z-index', '12000');
        button.setAttribute('aria-label', label);
        button.setAttribute('aria-expanded', 'false');
        button.style.setProperty('--qp-help-size', '18px');
        button.style.setProperty('--qp-help-font-size', '12px');
        return button;
    }

    function _createMenuRow(itemEl, helpKey, helpLabel) {
        var row = document.createElement('div');
        row.className = 'cn-menu-row';
        row.style.cssText = 'display:flex;align-items:center;min-height:38px;border-top:1px solid '
            + _color('GREY_1') + ';background:' + _color('WHITE') + ';';
        row.appendChild(itemEl);
        row.appendChild(_createHelpButton(helpKey, helpLabel));
        return row;
    }

    function _conceptFromElement(element) {
        if (!element) return null;
        var name = String(element.getAttribute('data-cn-name') || '').trim();
        if (!name) return null;
        return {
            code: element.getAttribute('data-cn-code') || '',
            name: name,
            level: element.getAttribute('data-cn-level') || '',
            source: 'data-attr',
        };
    }

    /**
     * 从右键落点解析概念。单概念单元格的留白也归该概念；多概念单元格不猜测，
     * 必须点中具体概念标签，避免把一个单元格里的多个概念误选成第一个。
     */
    function conceptFromTarget(target) {
        if (!target || typeof target.closest !== 'function') return null;
        var exact = target.closest('[data-cn-name]');
        if (exact) return _conceptFromElement(exact);
        var cell = target.closest('td');
        if (!cell || typeof cell.querySelectorAll !== 'function') return null;
        var concepts = cell.querySelectorAll('[data-cn-name]');
        return concepts.length === 1 ? _conceptFromElement(concepts[0]) : null;
    }

    /**
     * 事件的原始目标（2026-10-24）：报告放在 open 模式的 Shadow DOM 里（如 AI 解盘的终极复盘），事件冒到 document 时
     * target 被换成宿主元素，composedPath()[0] 才是真正点中的元素；没有 composedPath 的（长按转出来的指针对象）退回 target。
     */
    function _originalTarget(event) {
        if (!event) return null;
        var path = typeof event.composedPath === 'function' ? event.composedPath() : null;
        var target = path && path.length ? path[0] : event.target;
        return target && target.nodeType === 3 ? target.parentElement : target;
    }

    /** 从事件解析概念（按原始目标）：全站右键、长按共用，以后的全站左键委托也直接用它。 */
    function conceptFromEvent(event) {
        return conceptFromTarget(_originalTarget(event));
    }

    function _showMenu(e, concept) {
        _closeMenu();
        if (window.StockRowMenu && typeof window.StockRowMenu.close === 'function') {
            window.StockRowMenu.close();
        }

        var name = String(concept.name || '').trim();
        if (!name) return;

        var menu = document.createElement('div');
        menu.className = 'cn-ctx-menu';
        menu.style.cssText = 'position:fixed;z-index:' + MENU_Z_INDEX + ';background:' + _color('WHITE')
            + ';border:1px solid ' + _color('GREY_2')
            + ';border-radius:8px;box-shadow:0 8px 22px rgba(46,42,68,0.16);overflow:hidden;min-width:230px;';

        var header = document.createElement('div');
        header.className = 'cn-menu-header';
        header.style.cssText = 'padding:9px 12px 8px;background:' + _color('GREY_PURPLE_0') + ';';
        var eyebrow = document.createElement('div');
        eyebrow.textContent = '添加到列表';
        eyebrow.style.cssText = 'margin-bottom:2px;color:' + _color('GREY_PURPLE_8')
            + ';font-size:12px;line-height:1.2;';
        var title = document.createElement('div');
        title.className = 'cn-menu-title';
        title.textContent = name;
        title.style.cssText = 'max-width:250px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:'
            + _color('BLACK') + ';font-size:14px;font-weight:700;line-height:1.35;';
        header.appendChild(eyebrow);
        header.appendChild(title);

        var watchItem = document.createElement('button');
        watchItem.type = 'button';
        watchItem.className = 'cn-menu-item';
        watchItem.style.cssText = 'flex:1;min-width:0;padding:9px 8px 9px 12px;border:0;background:transparent;'
            + 'font-family:inherit;font-size:13px;text-align:left;white-space:nowrap;';
        var trendItem = window.ConceptMetricsPopup ? document.createElement('button') : null;
        if (trendItem) {
            trendItem.type = 'button';
            trendItem.className = 'cn-menu-item cn-menu-item--trend';
            trendItem.style.cssText = watchItem.style.cssText;
        }

        // 初态：有 code 或预热缓存已就绪时同步定态；只有首次请求尚未返回时才显示识别中。
        var cached = concept.code ? null : _lookup(name, _nameMap, _indexMap);
        var resolved = concept.code
            ? {code: concept.code, level: concept.level}
            : (cached ? {code: cached.code, level: cached.level} : null);
        var resolvedDone = !!concept.code || !!cached || _mapsSettled();
        _setMenuItemState(watchItem, _watchItemLabel(concept, resolved, resolvedDone));

        menu.appendChild(header);
        menu.appendChild(_createMenuRow(watchItem, 'concept-menu-watch', '查看关注概念说明'));
        if (trendItem) {
            _setMenuItemState(trendItem, _trendItemLabel(concept, resolved, resolvedDone));
            var trendRow = _createMenuRow(trendItem, 'concept-menu-trend', '查看概念近期走势说明');
            menu.appendChild(trendRow);
        }
        document.body.appendChild(menu);
        _menuEl = menu;

        if (window.HelpPopover && typeof window.HelpPopover.bind === 'function') {
            window.HelpPopover.bind(menu, {htmlByKey: {
                'concept-menu-watch': MENU_HELP.watch,
                'concept-menu-trend': MENU_HELP.trend,
            }});
        }

        var pos = _menuPosition(e.clientX, e.clientY, menu.offsetWidth || 230, menu.offsetHeight || (74 + (trendItem ? 38 : 0)));
        menu.style.left = pos.left + 'px';
        menu.style.top = pos.top + 'px';
        menu.style.transformOrigin = 'top left';
        if (pos.scale !== 1) menu.style.transform = 'scale(' + (1 / pos.scale) + ')';

        // 无 code 时异步解析 name→code，回来后更新关注项状态（菜单仍在才更新）
        if (!resolvedDone) {
            _resolveName(name).then(function (found) {
                if (_menuEl !== menu) return;   // 菜单已关闭或用户已打开另一个概念菜单
                resolved = found;
                resolvedDone = true;
                _setMenuItemState(watchItem, _watchItemLabel(concept, resolved, resolvedDone));
                if (trendItem) _setMenuItemState(trendItem, _trendItemLabel(concept, resolved, resolvedDone));
            });
        }

        // 菜单项点击
        watchItem.addEventListener('click', function (ev) {
            ev.stopPropagation();
            if (watchItem.classList.contains('is-disabled')) return;
            var code = concept.code || (resolved && resolved.code) || '';
            if (_watched(code, name)) {
                _removeWatch(code, name);
            } else {
                _addWatch(code, name, concept.level || (resolved && resolved.level) || '');
            }
            _setMenuItemState(watchItem, _watchItemLabel(concept, resolved, true));
        });
        if (trendItem) {
            trendItem.addEventListener('click', function (ev) {
                ev.stopPropagation();
                if (trendItem.classList.contains('is-disabled')) return;
                var code = concept.code || (resolved && resolved.code) || '';
                _closeMenu();
                window.ConceptMetricsPopup.show(code, name);
            });
        }

        // hover 态
        [watchItem, trendItem].filter(Boolean).forEach(function (itemEl) {
            itemEl.addEventListener('mouseenter', function () {
                if (!itemEl.classList.contains('is-disabled')) {
                    itemEl.style.background = itemEl.classList.contains('is-remove')
                        ? _color('RED_0') : _color('GREY_PURPLE_0');
                }
            });
            itemEl.addEventListener('mouseleave', function () { itemEl.style.background = 'transparent'; });
        });

        // 三路关闭（仿 stock_row_menu，listener 解绑防泄漏）
        var close = function (ev) {
            if (menu.contains(ev.target)) return;       // 点菜单内部 → 不关
            _closeMenu();
        };
        setTimeout(function () {
            if (_menuEl !== menu || _closeHandler !== close) return;
            document.addEventListener('mousedown', close);
            document.addEventListener('contextmenu', close);
        }, 0);
        _closeHandler = close;

        if (window.QPEscStack) window.QPEscStack.push(menu, _closeMenu);   // Esc 只关最上面一层
    }

    function _closeMenu() {
        if (window.HelpPopover && typeof window.HelpPopover.close === 'function') {
            window.HelpPopover.close();
        }
        if (_menuEl && window.QPEscStack) window.QPEscStack.remove(_menuEl);
        if (_menuEl) { _menuEl.remove(); _menuEl = null; }
        if (_closeHandler) {
            document.removeEventListener('mousedown', _closeHandler);
            document.removeEventListener('contextmenu', _closeHandler);
            _closeHandler = null;
        }
    }

    /**
     * 给普通 DOM 或图表容器绑定触屏长按。手指使用 Touch Events，触控笔使用 Pointer Events；
     * 滑动、双指、抬手都会取消。resolveConcept(event) 返回概念；空值表示当前触点不可操作。
     */
    function bindLongPress(element, resolveConcept, options) {
        if (!element || typeof element.addEventListener !== 'function'
                || typeof resolveConcept !== 'function') return function () {};
        if (element._conceptLongPressCleanup) return element._conceptLongPressCleanup;
        options = options || {};
        var delay = Number(options.delay);
        if (!Number.isFinite(delay) || delay < 0) delay = LONG_PRESS_MS;
        var moveLimit = Number(options.moveLimit);
        if (!Number.isFinite(moveLimit) || moveLimit <= 0) moveLimit = LONG_PRESS_MOVE_PX;
        var press = null;
        var suppressClickUntil = 0;
        var suppressClickTarget = null;

        function cancelPress() {
            if (press && press.timer) clearTimeout(press.timer);
            press = null;
        }

        function beginPress(event, inputType, inputId) {
            cancelPress();
            var concept = resolveConcept(event);
            if (!concept || !String(concept.name || '').trim()) return;
            var snapshot = {
                inputType: inputType,
                inputId: inputId,
                startX: Number(event.clientX) || 0,
                startY: Number(event.clientY) || 0,
                target: _originalTarget(event),
                concept: concept,
                fired: false,
                timer: null,
            };
            snapshot.timer = setTimeout(function () {
                if (press !== snapshot) return;
                snapshot.fired = true;
                suppressClickUntil = Date.now() + LONG_PRESS_CLICK_GUARD_MS;
                suppressClickTarget = snapshot.target;
                if (window.getSelection) {
                    var selection = window.getSelection();
                    if (selection && selection.removeAllRanges) selection.removeAllRanges();
                }
                show({clientX: snapshot.startX, clientY: snapshot.startY,
                    target: snapshot.target}, snapshot.concept);
            }, delay);
            press = snapshot;
        }

        function movePress(inputType, inputId, clientX, clientY) {
            if (!press || press.inputType !== inputType || inputId !== press.inputId) return;
            var dx = (Number(clientX) || 0) - press.startX;
            var dy = (Number(clientY) || 0) - press.startY;
            if (Math.sqrt(dx * dx + dy * dy) > moveLimit) cancelPress();
        }

        function endPress(event, inputType, inputId) {
            if (!press || press.inputType !== inputType || inputId !== press.inputId) return;
            var fired = press.fired;
            cancelPress();
            if (!fired) return;
            if (event.preventDefault) event.preventDefault();
            if (event.stopPropagation) event.stopPropagation();
        }

        function onPointerDown(event) {
            if (String(event.pointerType || '') !== 'pen') return;
            if (event.isPrimary === false) {
                cancelPress();
                return;
            }
            beginPress(event, 'pointer', event.pointerId);
        }

        function onPointerMove(event) {
            movePress('pointer', event.pointerId, event.clientX, event.clientY);
        }

        function onPointerEnd(event) {
            endPress(event, 'pointer', event.pointerId);
        }

        function touchById(touchList, identifier) {
            for (var i = 0; touchList && i < touchList.length; i += 1) {
                if (touchList[i].identifier === identifier) return touchList[i];
            }
            return null;
        }

        function touchAsPointer(event, touch) {
            return {
                clientX: touch.clientX,
                clientY: touch.clientY,
                // 触点在影子 DOM 里时 touch.target 同样被换成宿主，先取事件的原始目标
                target: _originalTarget(event) || touch.target,
            };
        }

        function onTouchStart(event) {
            if (!event.touches || event.touches.length !== 1) {
                cancelPress();
                return;
            }
            var touch = event.touches[0];
            beginPress(touchAsPointer(event, touch), 'touch', touch.identifier);
        }

        function onTouchMove(event) {
            if (!press || press.inputType !== 'touch') return;
            if (!event.touches || event.touches.length !== 1) {
                cancelPress();
                return;
            }
            var touch = touchById(event.touches, press.inputId);
            if (!touch) {
                cancelPress();
                return;
            }
            movePress('touch', touch.identifier, touch.clientX, touch.clientY);
        }

        function onTouchEnd(event) {
            if (!press || press.inputType !== 'touch') return;
            var touch = touchById(event.changedTouches, press.inputId);
            if (touch) endPress(event, 'touch', touch.identifier);
        }

        function onTouchCancel() {
            if (press && press.inputType === 'touch') cancelPress();
        }

        function onClick(event) {
            if (Date.now() > suppressClickUntil) {
                suppressClickTarget = null;
                return;
            }
            var clickTarget = _originalTarget(event);
            var sameTarget = clickTarget === suppressClickTarget;
            if (!sameTarget && suppressClickTarget && suppressClickTarget.contains) {
                sameTarget = suppressClickTarget.contains(clickTarget);
            }
            if (!sameTarget) return;
            if (event.preventDefault) event.preventDefault();
            if (event.stopImmediatePropagation) event.stopImmediatePropagation();
            else if (event.stopPropagation) event.stopPropagation();
            suppressClickUntil = 0;
            suppressClickTarget = null;
        }

        element.addEventListener('pointerdown', onPointerDown);
        element.addEventListener('pointermove', onPointerMove);
        element.addEventListener('pointerup', onPointerEnd);
        element.addEventListener('pointercancel', onPointerEnd);
        element.addEventListener('touchstart', onTouchStart, {capture: true, passive: true});
        element.addEventListener('touchmove', onTouchMove, {capture: true, passive: true});
        element.addEventListener('touchend', onTouchEnd, {capture: true, passive: false});
        element.addEventListener('touchcancel', onTouchCancel, {capture: true, passive: true});
        element.addEventListener('click', onClick, true);
        var cleanup = function () {
            cancelPress();
            suppressClickTarget = null;
            element.removeEventListener('pointerdown', onPointerDown);
            element.removeEventListener('pointermove', onPointerMove);
            element.removeEventListener('pointerup', onPointerEnd);
            element.removeEventListener('pointercancel', onPointerEnd);
            element.removeEventListener('touchstart', onTouchStart, true);
            element.removeEventListener('touchmove', onTouchMove, true);
            element.removeEventListener('touchend', onTouchEnd, true);
            element.removeEventListener('touchcancel', onTouchCancel, true);
            element.removeEventListener('click', onClick, true);
            if (element._conceptLongPressCleanup === cleanup) {
                delete element._conceptLongPressCleanup;
            }
        };
        element._conceptLongPressCleanup = cleanup;
        return cleanup;
    }

    // ====== 对外接口 ======

    /** 显式弹出统一概念右键菜单。concept = {code?, name, level?, source}，code 可缺省（仅 name）。 */
    function show(e, concept) {
        concept = concept || {};
        _showMenu(e, concept);
    }

    /** 各概念渲染点统一打标 helper：生成 data-cn-* 属性串（code/level 可选，属性值已 escape）。 */
    function nameAttr(name, code, level) {
        var parts = ['data-cn-name="' + _escapeAttr(name) + '"'];
        if (code) parts.push('data-cn-code="' + _escapeAttr(code) + '"');
        if (level) parts.push('data-cn-level="' + _escapeAttr(level) + '"');
        return parts.join(' ');
    }

    // ====== 全站概念左键：打开个股弹窗的「概念进来」（2026-10-24，方案第六节） ======

    /** 不接管左键的地方：弹窗内部（右上概念表、右下概念框各有自己的点击）、概念菜单本身、以及声明了 data-concept-click="none" 的祖先。
     *  A股盯盘不在这里：它自己打开弹窗（顺带换走势图）后阻止默认，下面的 defaultPrevented 判断就不再处理。 */
    var LEFT_CLICK_SKIP = '#stock-market-popup-layer, .cn-ctx-menu, [data-concept-click="none"]';
    /** 概念落在这些可交互元素里时让它们自己处理（按钮、链接、折叠标题、表单控件）。 */
    var LEFT_CLICK_INTERACTIVE = 'a, button, summary, input, select, textarea, label';

    /** 点击处所在行的股票代码（看盘表等行带 data-code / data-stock-code）；不在股票行里返回空。 */
    function _rowStockCode(target) {
        var row = target && target.closest ? target.closest('tr') : null;
        if (!row) return '';
        var code = row.getAttribute('data-code') || row.getAttribute('data-stock-code');
        if (!code) {
            var stock = row.querySelector('[data-stock-code]');
            code = stock ? stock.getAttribute('data-stock-code') : '';
        }
        return String(code || '');
    }

    function _hasTextSelection() {
        var selection = window.getSelection ? window.getSelection() : null;
        return !!(selection && !selection.isCollapsed && String(selection).trim());
    }

    /**
     * 左键点中概念要打开弹窗时返回 openConcept 的参数，否则返回 null。命中规则同右键（含单概念格的留白）；
     * 长按后的合成点击已被 bindLongPress 在捕获阶段拦下，不会走到这里。
     */
    function leftClickOptions(event) {
        if (!event || event.button !== 0 || event.defaultPrevented) return null;
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return null;
        var target = _originalTarget(event);
        if (!target || typeof target.closest !== 'function') return null;
        if (target.closest(LEFT_CLICK_SKIP) || target.closest(LEFT_CLICK_INTERACTIVE)) return null;
        var concept = conceptFromTarget(target);
        if (!concept || _hasTextSelection()) return null;
        var options = {conceptCode: concept.code || '', conceptName: concept.name, anchor: target};
        var stockCode = _rowStockCode(target);
        if (stockCode) options.stockCode = stockCode;
        return options;
    }

    /** 全站全局委托：命中带 data-cn-name 的概念元素。幂等。 */
    function init() {
        if (document._conceptContextMenuBound) return;
        document._conceptContextMenuBound = true;

        // 页面就绪即预热 name→code 映射，避免用户第一次右键时才看到网络加载状态；
        // 等角色/游客窗口就绪再发，保证游客也会带上其窗口内的 trade_date。
        _whenContextReady().then(function () { _loadNameMap(); _loadNameIndex(); });

        document.addEventListener('contextmenu', function (e) {
            var concept = conceptFromEvent(e);
            if (!concept) return;
            e.preventDefault();
            e.stopPropagation();   // 与 stock_row_menu 的行级右键互斥
            show(e, concept);
        });
        bindLongPress(document, function (event) {
            return conceptFromEvent(event);
        });
        // 冒泡阶段挂在 document 上：页面自己处理了这次点击（阻止默认或停止冒泡）就不再打开弹窗
        document.addEventListener('click', function (e) {
            var popup = window.StockMarketPopup;
            if (!popup || typeof popup.openConcept !== 'function') return;
            var options = leftClickOptions(e);
            if (!options) return;
            e.preventDefault();
            popup.openConcept(options);
        });
    }

    return {
        init: init,
        show: show,
        close: _closeMenu,
        bindLongPress: bindLongPress,
        nameAttr: nameAttr,
        conceptFromTarget: conceptFromTarget,
        conceptFromEvent: conceptFromEvent,
        leftClickOptions: leftClickOptions,
        cachedCode: cachedCode,
        // 名字 → {code, level} 的异步解析（映射没加载就先加载）；个股弹窗「概念进来」缺代码时用（2026-10-24）
        resolveName: _resolveName,
        _test: {
            escapeAttr: _escapeAttr,
            buildNameMap: _buildNameMap,
            lookup: _lookup,
            nameVariants: _nameVariants,
            mapScore: _mapScore,
            extractConceptRows: _extractConceptRows,
            longPressMs: LONG_PRESS_MS,
            longPressMovePx: LONG_PRESS_MOVE_PX,
        },
    };
})();
