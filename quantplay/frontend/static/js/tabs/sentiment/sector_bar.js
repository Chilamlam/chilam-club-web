// sector tab 条 — 切换绑定 / 锁控拖拽排序 / 右键颜色菜单（R1 Phase 5 从 tab_sentiment.js 模块 E 原样迁出）
// 模式与其他 sentiment/ 拆分模块同构：壳只传 ctx + onSwitch 回调；bar 的 UI 交互全部在本模块内闭环。
//
// 搬家军规（R1 方案 §二）：逐行原样迁移，行为字节级等价——
// - sector 路由核心（_onSwitchSector / switchToSector / _sectorCache）留壳，本模块经 opts.onSwitch 回调触发切换
// - DEFAULT_SECTOR_COLORS / DEFAULT_SECTOR_ORDER 是壳文件顶部从 SECTOR_META 派生的常量（加载顺序：
//   本模块先于壳加载），故经 opts.defaultColors / opts.defaultOrder 在 init 时传入，不直接引用
// - localStorage key（sentiment-sector-colors / sentiment-sector-order / sentiment-drag-unlocked）/ DOM id 一个不变
//
// 对外接口（壳调用点一一对应）：
//   init(ctx, opts)      构造时调用（原构造器颜色初始化 + _initSectorDrag）；opts={onSwitch, defaultColors, defaultOrder}
//   initTabs(ctx)        render() setTimeout 内调用（原 _initSectorTabs，内部幂等）
//   applyAllColors()     壳 _onSwitchSector 切换后调用（原 _applyAllSectorColors）
//   showColorMenu(e, btn, opts)  其他同页 Tab 复用同一颜色菜单与存储；opts={defaultColor,onApplied}
//   closeColorMenu()     复用宿主销毁时关闭仍可见的共享菜单
window.SectorBar = (function () {
    'use strict';

    var _ctx = null;    // 壳上下文（getCurrentSector）
    var _opts = null;   // { onSwitch, defaultColors, defaultOrder }

    // ====== 状态（原 SentimentTab 实例变量原样迁入） ======
    var _sectorColorStorageKey = 'sentiment-sector-colors';
    var _sectorColors = {};
    var _hasSavedColors = false;      // 标记是否用户已存过偏好
    var _sectorTabsInitialized = false;
    var _dragUnlocked = false;        // 锁控拖拽解锁态
    var _sectorDrag = null;           // 拖拽中的 tab 引用
    var _sectorDropIndicator = null;  // 插入指示线 DOM
    var _dropRef = null;              // Review8.3 上次指示线位置记忆（消抖）
    var _sectorColorMenuEl = null;    // 右键颜色菜单 DOM
    var _sectorColorMenuCloseHandler = null;
    var _sectorColorMenuKeyHandler = null;

    /** 同步 sector Tab 的公共视觉状态与面板语义；业务壳只负责数据路由。 */
    function _syncSectorTabState(sector) {
        var tabs = document.querySelectorAll('#stock-detail-sector-tabs [data-sector]');
        tabs.forEach(function (button) {
            var selected = button.dataset.sector === sector;
            button.classList.toggle('active', selected);
            button.classList.remove('on');
            button.setAttribute('aria-selected', selected ? 'true' : 'false');
            button.setAttribute('tabindex', selected ? '0' : '-1');
        });
        var panel = document.getElementById('stock-detail-sector-content');
        if (panel) {
            panel.hidden = false;
            panel.setAttribute('aria-hidden', 'false');
            var selectedButton = null;
            tabs.forEach(function (button) {
                if (!selectedButton && button.dataset.sector === sector) selectedButton = button;
            });
            if (selectedButton && selectedButton.id) {
                panel.setAttribute('aria-labelledby', selectedButton.id);
            }
        }
    }

    /** 初始化sector tab切换事件（使用事件委托，更可靠）+ 颜色标签（Review 4.2） */
    function _initSectorTabs() {
        if (_sectorTabsInitialized) return;
        _sectorTabsInitialized = true;

        // 应用已保存的颜色
        _applyAllSectorColors();

        // 恢复上次选择的 sector 的 active 状态
        _syncSectorTabState(_ctx.getCurrentSector());

        // 事件委托：监听 sector-tab-bar 的 click 事件
        const tabBar = document.getElementById('stock-detail-sector-bar');
        if (!tabBar) {
            console.warn('SentimentTab: sector-tab-bar not found');
            return;
        }
        tabBar.addEventListener('click', (e) => {
            // Review8.1 锁：点锁切换拖拽解锁态（不触发 sector 切换）
            if (e.target.closest('.sector-drag-lock')) {
                _toggleDragLock();
                return;
            }
            const btn = e.target.closest('.sector-tab');
            if (btn) {
                _syncSectorTabState(btn.dataset.sector);
                _opts.onSwitch(btn.dataset.sector);
            }
        });

        // 右键颜色菜单（Review 4.2）
        tabBar.addEventListener('contextmenu', (e) => {
            const btn = e.target.closest('.sector-tab');
            if (btn) {
                e.preventDefault();
                _showSectorColorMenu(e, btn);
            }
        });

        // Review8.1 初始化锁状态（默认锁住，draggable 由锁控制；恢复上次解锁态）
        _initDragLock();
        // Review11.1 字体变色样式现为唯一样式（CSS 常态），无需切换器/初始化
    }

    // ==================== Review8.1 锁控拖拽 ====================

    /** 初始化锁：从 localStorage 恢复解锁态，同步锁图标 + draggable */
    function _initDragLock() {
        var unlocked = false;
        try { unlocked = localStorage.getItem('sentiment-drag-unlocked') === '1'; } catch (_) {}
        _setDragLock(unlocked);
    }

    /** 切换锁开关。Review9.3 解锁后弹 Toast 提示用户可重新排列。 */
    function _toggleDragLock() {
        var unlocked = !(_dragUnlocked === true);
        _setDragLock(unlocked);
        try { localStorage.setItem('sentiment-drag-unlocked', unlocked ? '1' : '0'); } catch (_) {}
        // Review9.3 解锁成功 → 复用工程全局 Toast 提示（guard 防未加载）
        if (unlocked && window.showQpToast) {
            window.showQpToast('已解锁，现在可以拖动 tab 重新排列顺序');
        }
    }

    /** 设置锁状态：更新 SVG 图标（锁/开锁两态）+ 批量设 sector-tab 的 draggable 属性。
     *  锁住 → draggable=false（点 tab 不触发拖拽）；解锁 → draggable=true（可拖排序）。
     *  Review9.1 用手画 SVG 锁替代 emoji，锁态=闭合锁扣，解锁态=打开锁扣。 */
    function _setDragLock(unlocked) {
        _dragUnlocked = !!unlocked;
        var lockEl = document.getElementById('sector-drag-lock');
        if (lockEl) {
            // 同步 hover 提示文案（锁住时提示"点击解锁"，解锁后提示"点击锁定"）
            var tipEl = document.getElementById('sector-drag-lock-tip');
            if (tipEl) tipEl.textContent = unlocked ? '点击锁定 tab 顺序' : '点击解锁，可移动 tab 顺序';
            // SVG 锁图标：锁住=锁扣闭合，解锁=锁扣打开（只换 path 的下半段）
            lockEl.innerHTML = unlocked
                ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                  '<rect x="4" y="11" width="16" height="10" rx="2.5"/>' +
                  '<path d="M8 11V7a4 4 0 0 1 7.5-1.5"/>' +   // 开锁：锁扣断开翘起
                  '</svg>'
                : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                  '<rect x="4" y="11" width="16" height="10" rx="2.5"/>' +
                  '<path d="M8 11V7a4 4 0 0 1 8 0v4"/>' +     // 闭锁：锁扣完整闭合
                  '</svg>';
            lockEl.classList.toggle('unlocked', unlocked);
        }
        var bar = document.getElementById('stock-detail-sector-tabs');
        if (bar) {
            bar.querySelectorAll('.sector-tab').forEach(function(btn) {
                btn.draggable = unlocked;   // true=可拖, false=不可拖
            });
        }
    }

    /** 初始化 sector tab 拖拽（排序 + localStorage 持久化）+ 插入指示线（Review 4.1） */
    function _initSectorDrag() {
        var bar = document.getElementById('stock-detail-sector-tabs');
        if (!bar) { console.warn('SentimentTab: sector tab bar not found for drag'); return; }

        // 从 localStorage 恢复顺序；无偏好时用 DEFAULT_SECTOR_ORDER（Review10.4 产品确认的黄金默认顺序）
        var saved = null;
        try { saved = JSON.parse(localStorage.getItem('sentiment-sector-order')); } catch (_) {}
        var order = (saved && Array.isArray(saved)) ? saved : _opts.defaultOrder;
        var buttons = Array.prototype.slice.call(
            bar.querySelectorAll('.sector-tab'));
        var btnMap = {};
        buttons.forEach(function(b) { btnMap[b.getAttribute('data-sector')] = b; });
        var ordered = [];
        order.forEach(function(sector) {
            var b = btnMap[sector];
            if (b && ordered.indexOf(b) < 0) ordered.push(b);
        });
        // 旧浏览器保存的顺序不知道后来新增的 Tab；缺项必须追加到旧顺序之后，
        // 否则逐个 append 已知按钮会把新增按钮反向挤到最前面。
        buttons.forEach(function(b) {
            if (ordered.indexOf(b) < 0) ordered.push(b);
        });
        ordered.forEach(function(b) {
            bar.appendChild(b);
        });

        // ---- 指示线辅助方法 ----
        var _getDropIndicator = function() {
            if (_sectorDropIndicator) return _sectorDropIndicator;
            var el = document.createElement('div');
            el.className = 'sector-tab-drop-indicator';
            _sectorDropIndicator = el;
            return el;
        };
        var _removeDropIndicator = function() {
            if (_sectorDropIndicator) {
                _sectorDropIndicator.remove();
                _sectorDropIndicator = null;
            }
            _dropRef = null;   // Review8.3 清空位置记忆，下次拖拽重新算
        };
        var _getDropSide = function(e, target) {
            var rect = target.getBoundingClientRect();
            return e.clientX < rect.left + rect.width / 2;  // true=插前面, false=插后面
        };
        var _showDropIndicator = function(target, insertBefore) {
            // Review8.3 抖动根因修复：dragover 每帧都 insertBefore 会反复重排 flex 容器 → 抖。
            // 这里用 _dropRef 记忆上次插入位置，只有 (target, insertBefore) 真正变化才动 DOM。
            var ref = _dropRef;
            if (ref && ref.target === target && ref.insertBefore === insertBefore) {
                return;   // 位置没变，不动 DOM（消除抖动）
            }
            var indicator = _getDropIndicator();
            // indicator 高度对齐 tab 实际高度，避免高度不匹配的视觉跳动
            var tabH = target.getBoundingClientRect().height;
            if (tabH > 0) indicator.style.height = tabH + 'px';
            if (insertBefore) {
                bar.insertBefore(indicator, target);
            } else {
                bar.insertBefore(indicator, target.nextSibling);
            }
            _dropRef = { target: target, insertBefore: insertBefore };
        };

        // 拖拽事件（事件委托）
        bar.addEventListener('dragstart', function(e) {
            var btn = e.target.closest('.sector-tab');
            if (!btn) return;
            _sectorDrag = _sectorDrag || {};
            _sectorDrag.dragging = btn;
            btn.style.opacity = '0.55';   // Review9.5 拖拽浮层透明度调大（0.25 太淡看不清→0.55，能看到手上拖的东西又不挡竖线）
            e.dataTransfer.effectAllowed = 'move';
        });

        bar.addEventListener('dragend', function(e) {
            var btn = e.target.closest('.sector-tab');
            if (btn) btn.style.opacity = '';
            if (_sectorDrag) _sectorDrag.dragging = null;
            _removeDropIndicator();
        });

        bar.addEventListener('dragover', function(e) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';

            var target = e.target.closest('.sector-tab');
            var dragging = _sectorDrag && _sectorDrag.dragging;
            if (!target || !dragging || target === dragging) {
                _removeDropIndicator();
                return;
            }
            var insertBefore = _getDropSide(e, target);
            _showDropIndicator(target, insertBefore);
        });

        bar.addEventListener('dragleave', function(e) {
            // 只有真正离开 bar 时才移除指示器（子元素间移动不触发）
            if (!bar.contains(e.relatedTarget)) {
                _removeDropIndicator();
            }
        });

        bar.addEventListener('drop', function(e) {
            e.preventDefault();
            _removeDropIndicator();

            var target = e.target.closest('.sector-tab');
            var dragging = _sectorDrag && _sectorDrag.dragging;
            if (!target || !dragging || target === dragging) return;

            // 根据鼠标位置决定插入前还是后
            var insertBefore = _getDropSide(e, target);
            if (insertBefore) {
                bar.insertBefore(dragging, target);
            } else {
                bar.insertBefore(dragging, target.nextSibling);
            }

            // 持久化顺序
            var order = [];
            bar.querySelectorAll('.sector-tab').forEach(function(b) {
                order.push(b.getAttribute('data-sector'));
            });
            try { localStorage.setItem('sentiment-sector-order', JSON.stringify(order)); } catch (_) {}
        });
    }

    // ==================== Sector 颜色标签（Review 4.2）====================

    function _applyAllSectorColors() {
        var bar = document.getElementById('stock-detail-sector-tabs');
        if (!bar) return;
        bar.querySelectorAll('.sector-tab').forEach(function(btn) {
            var sector = btn.dataset.sector;
            var customColor = _sectorColors[sector];  // undefined = 用默认蓝紫

            // 单一真相源：每个 tab 的颜色只写进一个 CSS 变量 --sector-color，
            // 背景色/边框色/内容区边框色 全部由 CSS 读这个变量渲染。
            // 这样 active↔非active 切换、改色、轮询都不存在 inline style 互相冲掉的问题。
            // （旧实现直接写 backgroundColor/borderColor inline，切 tab 时清→设之间会被
            //  CSS 的 .active 规则短暂覆盖，导致"选中紫色改红色没反应"。）
            if (customColor) {
                btn.style.setProperty('--sector-color', customColor);
                btn.classList.add('has-color');
            } else {
                btn.style.removeProperty('--sector-color');
                btn.classList.remove('has-color');
            }
        });

        // 内容区边框 = 当前 active tab 的颜色（视觉连为一体）
        var currentSector = _ctx && typeof _ctx.getCurrentSector === 'function'
            ? _ctx.getCurrentSector() : '';
        var activeColor = (_sectorColors[currentSector]) || '#4f46e5';
        var content = document.getElementById('stock-detail-sector-content');
        if (content) content.style.setProperty('--content-border', activeColor);
    }

    function _showSectorColorMenu(e, btn, options) {
        _closeSectorColorMenu();
        options = options || {};

        var sector = btn.dataset.sector;
        // 龙头图可能先于整体情绪 Tab 初始化颜色状态。打开共享菜单前先合并持久化值，
        // 避免从右栏改一个颜色时把其他 sector 已保存的颜色覆盖掉。
        var savedColors = null;
        try { savedColors = JSON.parse(localStorage.getItem(_sectorColorStorageKey)); } catch (_) {}
        if (savedColors && typeof savedColors === 'object') {
            _sectorColors = Object.assign({}, _sectorColors, savedColors);
        }
        var currentColor = _sectorColors[sector] || options.defaultColor || '#4f46e5';

        // 整体情绪与龙头图共用这一份 Tab 换色菜单。
        // 金色取自 Python ColorStyler.Color 生成的前端色板。
        var COLORS = [
            { name: '红色', hex: '#dc2626', key: 'red' },
            { name: '绿色', hex: '#16a34a', key: 'green' },
            { name: '紫色', hex: '#9333ea', key: 'purple' },
            { name: '金色', hex: window.QP.c('GOLD_NORMAL'), key: 'gold' },
            { name: '蓝紫色(默认)', hex: '#4f46e5', key: 'blue-purple' }
        ];

        var menu = document.createElement('div');
        menu.className = 'sector-color-menu';

        var itemsHtml = '';
        COLORS.forEach(function(c) {
            var isSelected = (currentColor === c.hex);
            itemsHtml += '<div class="scm-item" data-color="' + c.hex + '" data-key="' + c.key + '">' +
                '<span class="scm-dot" style="background:' + c.hex + '"></span>' +
                c.name +
                (isSelected ? '<span class="scm-check">&#10003;</span>' : '') +
                '</div>';
        });


        menu.innerHTML = itemsHtml;

        // 定位：在按钮下方
        var rect = btn.getBoundingClientRect();
        menu.style.position = 'fixed';
        menu.style.left = Math.max(0, rect.left) + 'px';
        menu.style.top = (rect.bottom + 4) + 'px';
        menu.style.zIndex = '9999';

        document.body.appendChild(menu);
        _sectorColorMenuEl = menu;

        // 点击菜单项
        menu.querySelectorAll('.scm-item').forEach(function(item) {
            item.addEventListener('click', function(ev) {
                ev.stopPropagation();
                var hex = item.dataset.color;
                if (hex) {
                    _sectorColors[sector] = hex;
                }
                // 持久化
                try {
                    localStorage.setItem(_sectorColorStorageKey, JSON.stringify(_sectorColors));
                } catch (_) {}
                _applyAllSectorColors();
                if (typeof options.onApplied === 'function') {
                    options.onApplied(sector, hex);
                }
                _closeSectorColorMenu();
            });
        });

        // 点击别处关闭（mousedown + contextmenu 都监听，彻底避免右键时序竞态）
        // 关键修复（右键不稳定根因）：把 close handler 存到模块变量，关闭时一并解绑，
        // 杜绝"每次右键注册一个新 close、旧的不解绑"导致的 listener 泄漏累积。
        var close = function(ev) {
            // 点在菜单内部 → 不关（让菜单项 click handler 自己处理）
            if (menu.contains(ev.target)) return;
            // 点在可换色 Tab 上 → 不关（让对应 contextmenu handler 弹新菜单，做到无缝切换）
            if (ev.target.closest('.sector-tab, .filter-table-tab, .qp-subtab')) return;
            _closeSectorColorMenu();
        };
        // 延迟一帧注册，避免"触发 contextmenu 的那次事件"立刻把自己关掉
        setTimeout(function() {
            document.addEventListener('mousedown', close);
            document.addEventListener('contextmenu', close);
        }, 0);
        _sectorColorMenuCloseHandler = close;

        // Escape 关闭
        var onKey = function(ev) {
            if (ev.key === 'Escape') {
                _closeSectorColorMenu();
            }
        };
        document.addEventListener('keydown', onKey);
        _sectorColorMenuKeyHandler = onKey;
    }

    function _closeSectorColorMenu() {
        if (_sectorColorMenuEl) {
            _sectorColorMenuEl.remove();
            _sectorColorMenuEl = null;
        }
        // 关键：连带解绑 mousedown/contextmenu close handler（修复 listener 泄漏）
        if (_sectorColorMenuCloseHandler) {
            document.removeEventListener('mousedown', _sectorColorMenuCloseHandler);
            document.removeEventListener('contextmenu', _sectorColorMenuCloseHandler);
            _sectorColorMenuCloseHandler = null;
        }
        if (_sectorColorMenuKeyHandler) {
            document.removeEventListener('keydown', _sectorColorMenuKeyHandler);
            _sectorColorMenuKeyHandler = null;
        }
    }

    return {
        /** 构造时调用：颜色偏好初始化（原构造器 Review4.2/10.4 块）+ 拖拽绑定（原 _initSectorDrag） */
        init: function (ctx, opts) {
            _ctx = ctx;
            _opts = opts;
            // Review10.4: 无 localStorage 偏好时用 DEFAULT_SECTOR_COLORS（产品确认的黄金默认），
            //             用户右键改过色后写各自 localStorage，各自保留。
            _sectorColors = {};
            var savedColors = null;
            try { savedColors = JSON.parse(localStorage.getItem(_sectorColorStorageKey)); } catch (_) {}
            _hasSavedColors = (savedColors && typeof savedColors === 'object');  // 标记是否用户已存过偏好
            // 复制一份默认色（不直接引用常量，避免右键 reset 时 delete 污染模块级 DEFAULT_SECTOR_COLORS）。
            // 共享存储里还可能有其他同页 Tab 的颜色，不能因为先恢复了其他 Tab
            // 就让整体情绪缺失的 sector 丢掉自己的默认色。
            _sectorColors = Object.assign({}, opts.defaultColors || {},
                _hasSavedColors ? savedColors : {});
            _initSectorDrag();
        },
        /** render() setTimeout 内调用（原 _initSectorTabs，内部幂等） */
        initTabs: function (ctx) { if (ctx) _ctx = ctx; _initSectorTabs(); },
        /** 壳 _onSwitchSector 切换后调用（原 _applyAllSectorColors） */
        applyAllColors: function () { _applyAllSectorColors(); },
        /** 龙头图等同页 Tab 复用整体情绪页的颜色菜单与 sentiment-sector-colors。 */
        showColorMenu: function (event, button, options) {
            _showSectorColorMenu(event, button, options);
        },
        closeColorMenu: function () { _closeSectorColorMenu(); },
        syncTabState: function (sector) { _syncSectorTabState(sector); },
    };
})();
