/**
 * 美股 → A股联动早报：题材表「今开盘 / 今涨幅」两列的局部刷新 + 表内排序。
 *
 * 背景与盘前纪要新版同源：联动早报是 07:10 生成后落库的静态 HTML，经 tab_ai_review
 * 的 shadow.innerHTML 注入 Shadow DOM，正文里的 <script> 不会执行。因此当日行情由本
 * 文件独立轮询：
 *   GET /api/us_market/linkage_quotes?report_date=YYYY-MM-DD&report_version=N
 *
 * 后端契约（cn_stock/apps/web/services/linkage_quote_service.py）：
 *   quotes[code] = {pct_open, pct_chg, zt_dt_status, is_final, state}
 *   phase / phase_label / message / poll_after_seconds / is_final / stale
 * 代码集合只来自服务端归档，前端不传代码。
 *
 * 数值单位：``pct_open`` / ``pct_chg`` 是**小数比率**（0.1001 = +10.01%），
 * 与 core_data.stock_daily_metrics 的存储口径一致，展示前必须 ×100——
 * 2026-09-15 首版忘了换算，涨停股显示成 +0.10%。
 *
 * 排序：A 股题材表的前日涨幅 / 十日偏离 / 今开盘 / 今涨幅，以及跨日观察美股小表的
 * 涨跌 / 市值 / 10日单波，都是三态循环（默认 → 降序 → 升序 → 默认），语义与盘前纪要
 * 新版一致：空值恒排最后、0 与 null 严格区分、同值时保持默认顺序。排序状态存在表头按钮的
 * ``data-direction`` 上，报价刷新后按当前状态重排，切走再切回来也不会丢。
 *
 * 硬约束：
 * 1. 只就地 patch 已有单元格（[data-lk-quote]）与重排 tbody 行，绝不重建 table；
 * 2. 任何时刻最多一个在途请求，切走 / 切报告 / 销毁都要 abort 并清计时器；
 * 3. 轮询节奏完全听服务端的 poll_after_seconds（0 = 停止轮询）；
 * 4. 页面隐藏时暂停，回到前台立即补一次。
 *
 * 对外接口：
 *   window.LinkageQuote.mount(shadowRoot, {reportDate, reportVersion})
 *   window.LinkageQuote.unmount()
 *   window.LinkageQuote.isMounted()
 *   window.LinkageQuote.refreshNow()
 */
window.LinkageQuote = (function () {
    'use strict';

    var ENDPOINT = '/api/us_market/linkage_quotes';
    var REQUEST_TIMEOUT_MS = 3000;
    var DEFAULT_RETRY_MS = 10000;
    var PHASE_LABELS = {
        premarket: '竞价前',
        auction: '竞价参考',
        auction_confirm: '竞价/开盘参考',
        intraday: '盘中',
        lunch: '午间休市',
        pending_final: '待定稿',
        closed: '已收盘',
        history: '历史报告',
        future: '报告日未到',
    };
    // 只有今日涨幅列在涨停状态时用紫色；今开盘列永远不用（与盘前纪要一致）。
    var LIMIT_UP_STATUS = { zt: 1, zt_yz: 1 };
    // 两张表共用同一套三态排序：A 股题材表（配实时行情回填）+ 跨日观察的美股小表（静态值）。
    var SORTABLE_TABLES = 'table.lk-morning-grid, table.lk-us-table';
    var SORT_DATASET = {
        prev_pct: { dataset: 'lkPrev', field: null },
        offset: { dataset: 'lkOffset', field: null },
        open_pct: { dataset: 'lkOpen', field: 'pct_open' },
        current_pct: { dataset: 'lkPct', field: 'pct_chg' },
        us_pct: { dataset: 'lkUsPct', field: null },
        us_cap: { dataset: 'lkUsCap', field: null },
        us_wave: { dataset: 'lkUsWave', field: null },
    };
    var SORT_ARROWS = { none: '↕', desc: '↓', asc: '↑' };

    var state = {
        mounted: false,
        root: null,
        reportDate: '',
        reportVersion: '',
        timer: null,
        controller: null,
        seq: 0,
        etag: '',
        stopped: false,
        visibilityBound: false,
        onClick: null,
    };

    // ── 纯函数：数值格式化（小数比率 → 百分比文本）────────────────────────
    /** 0.100154676 → '+10.02%'；null / NaN 一律回空串。 */
    function formatPct(ratio) {
        if (typeof ratio !== 'number' || !isFinite(ratio)) return '';
        var pct = Math.round(ratio * 100 * 100) / 100;
        if (pct === 0) pct = 0;                     // 消除 -0
        return (pct > 0 ? '+' : pct < 0 ? '-' : '+') + Math.abs(pct).toFixed(2) + '%';
    }

    function valueClass(field, ratio, quote) {
        if (typeof ratio !== 'number' || !isFinite(ratio)) return 'is-empty';
        if (field === 'pct' && quote && LIMIT_UP_STATUS[String(quote.zt_dt_status || '')]) {
            return 'zt';
        }
        if (ratio > 0) return 'up';
        if (ratio < 0) return 'down';
        return 'flat';
    }

    function phaseLabel(phase) {
        return PHASE_LABELS[phase] || phase || '';
    }

    // ── DOM：只就地改文本与类名 ────────────────────────────────────────────
    function cells(root) {
        return root.querySelectorAll('[data-lk-quote]');
    }

    function patchCells(root, quotes) {
        var list = cells(root);
        var patched = 0;
        for (var i = 0; i < list.length; i += 1) {
            var cell = list[i];
            var field = cell.getAttribute('data-lk-quote');
            var code = cell.getAttribute('data-lk-code') || '';
            var quote = quotes[code] || {};
            var ratio = field === 'open' ? quote.pct_open : quote.pct_chg;
            var text = formatPct(ratio);
            var row = cell.closest ? cell.closest('tr') : null;
            var datasetKey = field === 'open' ? 'lkOpen' : 'lkPct';
            if (row && row.dataset) {
                row.dataset[datasetKey] = text ? String(ratio) : '';
            }
            if (!text) {
                cell.textContent = '-';
                cell.className = 'lk-data-value is-empty';
                continue;
            }
            cell.textContent = text;
            cell.className = 'lk-data-value ' + valueClass(field, ratio, quote);
            patched += 1;
        }
        return patched;
    }

    function patchHeader(root, phase, isFinal) {
        var head = root.querySelector('[data-lk-quote-label="current"]');
        if (!head) return;
        // 盘中没有「今收盘」，只有今涨幅；收盘后才换成今收盘口径。
        // 标题有自己的 span，绝不能用 th.textContent 整体覆盖，否则会冲掉排序按钮。
        var label = head.querySelector('.lk-sort-label') || head;
        label.textContent = (phase === 'closed' || phase === 'history' || isFinal)
            ? '今收盘' : '今涨幅';
    }

    function patchStatus(root, payload, fallback) {
        var node = root.querySelector('[data-lk-quote-status]');
        if (!node) return;
        var parts = [];
        var phase = phaseLabel(payload && payload.phase);
        if (phase) parts.push(phase);
        var message = (payload && payload.message) || fallback || '';
        if (message) parts.push(message);
        node.textContent = parts.join(' · ') || '今开盘 / 今涨幅来自当日实时行情';
        node.className = 'lk-quote-note' + (payload && payload.stale ? ' is-stale' : '');
    }

    // ── 排序：三态循环，空值恒最后 ─────────────────────────────────────────
    function sortValue(row, datasetKey) {
        var raw = row && row.dataset ? row.dataset[datasetKey] : null;
        if (raw === null || raw === undefined || raw === '') return null;
        var value = Number(raw);
        return isFinite(value) ? value : null;
    }

    function compareRows(a, b, datasetKey, direction, indexMap) {
        var av = sortValue(a, datasetKey);
        var bv = sortValue(b, datasetKey);
        if (av === null && bv === null) return indexMap.get(a) - indexMap.get(b);
        if (av === null) return 1;
        if (bv === null) return -1;
        if (av === bv) return indexMap.get(a) - indexMap.get(b);
        return direction === 'asc' ? (av - bv) : (bv - av);
    }

    function sortButtons(table) {
        return table.querySelectorAll('[data-lk-sort]');
    }

    function paintButtons(table, key, direction) {
        var list = sortButtons(table);
        for (var i = 0; i < list.length; i += 1) {
            var button = list[i];
            var active = button.getAttribute('data-lk-sort') === key && direction;
            button.setAttribute('data-direction', active ? direction : '');
            button.setAttribute('aria-sort', active
                ? (direction === 'asc' ? 'ascending' : 'descending') : 'none');
            var arrow = button.querySelector('.lk-sort-arrow');
            if (arrow) arrow.textContent = SORT_ARROWS[active ? direction : 'none'];
        }
    }

    /** 默认顺序在渲染时写进 data-lk-order，任何排序都能一键还原。 */
    function defaultOrder(table) {
        var body = table.tBodies ? table.tBodies[0] : null;
        if (!body) return;
        var rows = Array.prototype.slice.call(body.rows);
        var indexMap = new Map();
        rows.forEach(function (row, index) { indexMap.set(row, index); });
        rows.sort(function (a, b) {
            var ao = sortValue(a, 'lkOrder');
            var bo = sortValue(b, 'lkOrder');
            if (ao === null && bo === null) return indexMap.get(a) - indexMap.get(b);
            if (ao === null) return 1;
            if (bo === null) return -1;
            return ao - bo;
        }).forEach(function (row) { body.appendChild(row); });
    }

    function sortTable(table, key, direction) {
        var config = SORT_DATASET[key];
        var body = table && table.tBodies ? table.tBodies[0] : null;
        if (!config || !body) return false;
        paintButtons(table, key, direction);
        if (!direction) {
            defaultOrder(table);
            return true;
        }
        var rows = Array.prototype.slice.call(body.rows);
        var indexMap = new Map();
        rows.forEach(function (row, index) { indexMap.set(row, index); });
        rows.sort(function (a, b) {
            return compareRows(a, b, config.dataset, direction, indexMap);
        }).forEach(function (row) { body.appendChild(row); });
        return true;
    }

    function activeSort(table) {
        var list = sortButtons(table);
        for (var i = 0; i < list.length; i += 1) {
            var direction = list[i].getAttribute('data-direction');
            if (direction === 'desc' || direction === 'asc') {
                return { key: list[i].getAttribute('data-lk-sort'), direction: direction };
            }
        }
        return null;
    }

    function reapplySorts(root) {
        if (!root || typeof root.querySelectorAll !== 'function') return 0;
        var tables = root.querySelectorAll(SORTABLE_TABLES);
        var applied = 0;
        for (var i = 0; i < tables.length; i += 1) {
            var current = activeSort(tables[i]);
            if (current && sortTable(tables[i], current.key, current.direction)) applied += 1;
        }
        return applied;
    }

    /** 表头点击：默认 → 降序 → 升序 → 回默认。非排序按钮一律不接管。 */
    function handleClick(event) {
        var target = event.target;
        if (!target || typeof target.closest !== 'function') return;
        var button = target.closest('[data-lk-sort]');
        if (!button) return;
        var table = button.closest(SORTABLE_TABLES);
        if (!table) return;
        event.preventDefault();
        var key = button.getAttribute('data-lk-sort');
        var current = button.getAttribute('data-direction');
        var next = current === 'desc' ? 'asc' : (current === 'asc' ? '' : 'desc');
        sortTable(table, key, next);
    }

    // ── 控制器 ─────────────────────────────────────────────────────────────
    function mount(root, identity) {
        unmount();
        if (!root || typeof root.querySelectorAll !== 'function') return false;
        // 报价列与可排序表是两件事：旧版归档可能两样都没有（静默跳过），
        // 也可能只有跨日观察的美股小表（没有行情要轮询，但仍要把排序接上）。
        var hasQuotes = cells(root).length > 0;
        var hasSortable = root.querySelectorAll(SORTABLE_TABLES).length > 0;
        if (!hasQuotes && !hasSortable) return false;
        var info = identity || {};
        if (!info.reportDate) return false;
        state.mounted = true;
        state.root = root;
        state.reportDate = String(info.reportDate);
        state.reportVersion = info.reportVersion ? String(info.reportVersion) : '';
        state.etag = '';
        state.stopped = !hasQuotes;
        state.onClick = handleClick;
        if (typeof root.addEventListener === 'function') {
            root.addEventListener('click', state.onClick);
        }
        if (hasQuotes) {
            bindVisibility();
            refreshNow();
        }
        return true;
    }

    function unbind() {
        if (state.root && state.onClick && typeof state.root.removeEventListener === 'function') {
            state.root.removeEventListener('click', state.onClick);
        }
        state.onClick = null;
    }

    function unmount() {
        unbind();
        state.mounted = false;
        state.root = null;
        state.stopped = true;
        if (state.timer) {
            clearTimeout(state.timer);
            state.timer = null;
        }
        if (state.controller) {
            try { state.controller.abort(); } catch (error) { /* 忽略中止失败 */ }
            state.controller = null;
        }
    }

    function isMounted() {
        return state.mounted;
    }

    function bindVisibility() {
        if (state.visibilityBound || typeof document === 'undefined') return;
        state.visibilityBound = true;
        document.addEventListener('visibilitychange', function () {
            if (!state.mounted) return;
            if (document.visibilityState === 'hidden') {
                if (state.timer) {
                    clearTimeout(state.timer);
                    state.timer = null;
                }
                return;
            }
            refreshNow();
        });
    }

    function schedule(delayMs) {
        if (state.timer) clearTimeout(state.timer);
        state.timer = null;
        if (!state.mounted || state.stopped) return;
        state.timer = setTimeout(function () {
            state.timer = null;
            refreshNow();
        }, Math.max(1000, delayMs || DEFAULT_RETRY_MS));
    }

    function _url() {
        var query = '?report_date=' + encodeURIComponent(state.reportDate);
        if (state.reportVersion) query += '&report_version=' + encodeURIComponent(state.reportVersion);
        return ENDPOINT + query;
    }

    function refreshNow() {
        if (!state.mounted || !state.root) return Promise.resolve(false);
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
            return Promise.resolve(false);
        }
        var root = state.root;
        var seq = state.seq + 1;
        state.seq = seq;
        if (state.controller) {
            try { state.controller.abort(); } catch (error) { /* 忽略中止失败 */ }
        }
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        state.controller = controller;
        var timer = setTimeout(function () {
            if (controller) { try { controller.abort(); } catch (error) { /* 忽略 */ } }
        }, REQUEST_TIMEOUT_MS);
        var headers = { Accept: 'application/json' };
        if (state.etag) headers['If-None-Match'] = state.etag;
        var options = { headers: headers, credentials: 'same-origin' };
        if (controller) options.signal = controller.signal;

        return fetch(_url(), options).then(function (response) {
            if (seq !== state.seq || !state.mounted) return false;
            if (response.status === 304) {
                schedule(DEFAULT_RETRY_MS);
                return true;
            }
            if (response.status === 503) {
                var retry = parseInt(response.headers.get('Retry-After') || '', 10);
                patchStatus(root, null, '行情暂不可用，稍后自动重试');
                schedule((isFinite(retry) ? retry : 10) * 1000);
                return false;
            }
            if (!response.ok) {
                patchStatus(root, null, '当前没有可用的当日行情');
                state.stopped = true;
                return false;
            }
            return response.json().then(function (body) {
                if (seq !== state.seq || !state.mounted) return false;
                var payload = (body && body.data) || null;
                if (!payload) return false;
                var tag = response.headers.get('ETag');
                if (tag) state.etag = tag;
                patchCells(root, payload.quotes || {});
                // 行情变了，行序要跟着当前排序重排，否则用户点的排序列会停在旧值上。
                reapplySorts(root);
                patchHeader(root, payload.phase, payload.is_final);
                patchStatus(root, payload, '');
                var next = Number(payload.poll_after_seconds) || 0;
                if (next > 0 && !payload.is_final) {
                    schedule(next * 1000);
                } else {
                    state.stopped = true;
                }
                return true;
            });
        }).catch(function () {
            if (seq !== state.seq || !state.mounted) return false;
            patchStatus(root, null, '行情请求失败，稍后自动重试');
            schedule(DEFAULT_RETRY_MS);
            return false;
        }).then(function (result) {
            if (state.controller === controller) state.controller = null;
            clearTimeout(timer);
            return result;
        });
    }

    return {
        mount: mount,
        unmount: unmount,
        isMounted: isMounted,
        refreshNow: refreshNow,
        _formatPct: formatPct,
        _valueClass: valueClass,
        _sortTable: sortTable,
        _reapplySorts: reapplySorts,
        _handleClick: handleClick,
    };
})();
