/**
 * A股盘前纪要新版（cn_premarket_v2）报价刷新：**纯 DOM 层**。
 *
 * 只做四件事，全部是「就地 patch」：
 * 1. 状态条文字与 data-pmv2-state；
 * 2. 表头列标题（保留后端渲染的箭头 span，不重建 th/button）；
 * 3. 行情单元格 [data-quote-code][data-quote-field] 的文本 / class / data-quote-state；
 * 4. 所在 <tr> 的 data-pmc-auction / data-pmc-current（排序数据源）同步，
 *    并按用户当前选择重新应用排序（同 theme 两张表一起）。
 *
 * 拆出本文件的目的：控制器只保留状态机 / 请求 / 生命周期，DOM 细节可单独测。
 * 这里**不**建/删任何节点，**不**碰 data-pmc-order、details[open]、滚动位置。
 *
 * 对外接口：window.PremarketV2QuoteView
 */
window.PremarketV2QuoteView = (function () {
    'use strict';

    var EMPTY_TEXT = '—';

    // auction_open 展示竞价/开盘涨幅 -> pct_open；current_pct 展示当前/收盘涨幅 -> pct_chg。
    var FIELD_SOURCE = {auction_open: 'pct_open', current_pct: 'pct_chg'};
    var SORT_DATASET = {
        yesterday_pct: 'pmcYesterday',
        offset_10d: 'pmcOffset',
        auction_open: 'pmcAuction',
        current_pct: 'pmcCurrent',
    };
    var TERMINAL_STATES = {missing: 1, empty: 1, not_ready: 1};
    var LIMIT_UP_STATUS = {zt: 1, zt_yz: 1};
    var VALUE_STATE_CLASSES = ['up', 'down', 'flat', 'missing', 'limit-up'];
    var BASE_VALUE_CLASS = 'market-value';

    function _each(list, handler) {
        Array.prototype.forEach.call(list, handler);
    }

    // ── 身份 ────────────────────────────────────────────────────────────────
    /** 读出报告根节点上的身份信息（与后端 data-pmv2-* 契约一致）。 */
    function readIdentity(root) {
        var identity = {
            reportDate: '', reportVersion: '', reportId: '', digest: '',
            url: '', generatedPhase: '', generatedAt: '', mode: '', retrospective: '', renderVersion: '',
        };
        if (!root || typeof root.getAttribute !== 'function') return identity;
        identity.reportDate = root.getAttribute('data-pmv2-report-date') || '';
        identity.reportVersion = root.getAttribute('data-pmv2-report-version') || '';
        identity.reportId = root.getAttribute('data-pmv2-report-id') || '';
        identity.digest = root.getAttribute('data-pmv2-quote-digest') || '';
        identity.url = root.getAttribute('data-pmv2-quote-url') || '';
        identity.generatedPhase = root.getAttribute('data-pmv2-generated-phase') || '';
        identity.generatedAt = root.getAttribute('data-pmv2-generated-at') || '';
        identity.mode = root.getAttribute('data-pmv2-mode') || '';
        identity.retrospective = root.getAttribute('data-pmv2-retrospective') || '';
        identity.renderVersion = root.getAttribute('data-pmv2-render-version') || '';
        return identity;
    }

    function _sameText(a, b) {
        return String(a == null ? '' : a).trim() === String(b == null ? '' : b).trim();
    }

    /**
     * 响应身份必须与 DOM 身份完全一致，否则判为错误、不 patch 任何单元格。
     * DOM 上没有该属性时跳过该项（兼容旧渲染），只要有一项对不上就返回不一致的字段名。
     */
    function identityMismatch(dom, body) {
        if (!body || typeof body !== 'object') return 'payload';
        var pairs = [
            ['report_date', dom.reportDate, body.report_date],
            ['report_version', dom.reportVersion, body.report_version],
            ['report_id', dom.reportId, body.report_id],
            ['quote_codes_digest', dom.digest, body.quote_codes_digest],
        ];
        for (var i = 0; i < pairs.length; i += 1) {
            var name = pairs[i][0];
            var expected = String(pairs[i][1] == null ? '' : pairs[i][1]).trim();
            if (!expected) continue;                       // DOM 未提供该身份：跳过
            var actual = String(pairs[i][2] == null ? '' : pairs[i][2]).trim();
            if (name === 'quote_codes_digest') {
                if (expected.toLowerCase() !== actual.toLowerCase()) return name;
                continue;
            }
            if (expected !== actual) return name;
        }
        return null;
    }

    // ── 数值与着色 ──────────────────────────────────────────────────────────
    /** 取报价数值：state != 'ok' 或非有限值一律返回 null（不能当 0）。 */
    function quoteValue(quote, field) {
        if (!quote || typeof quote !== 'object') return null;
        var source = FIELD_SOURCE[field];
        if (!source) return null;
        var quoteState = String(quote.state == null ? 'ok' : quote.state);
        if (TERMINAL_STATES[quoteState] === 1) return null;
        var raw = quote[source];
        return (typeof raw === 'number' && isFinite(raw)) ? raw : null;
    }

    function quoteStateName(quote, value, hidden) {
        if (hidden) return 'empty';
        if (!quote || typeof quote !== 'object') return 'missing';
        var quoteState = String(quote.state == null ? 'ok' : quote.state);
        if (quoteState === 'missing') return 'missing';
        if (quoteState === 'empty') return 'empty';
        if (quoteState !== 'ok') return 'not_ready';
        return value == null ? 'not_ready' : 'ok';
    }

    /** 小数比率 -> '+1.23%' / '-0.40%' / '+0.00%'。 */
    function formatPct(ratio) {
        var pct = ratio * 100;
        var rounded = Math.round(pct * 100) / 100;
        if (rounded === 0) rounded = 0;      // 消除 -0
        var sign = rounded > 0 ? '+' : (rounded < 0 ? '-' : '+');
        return sign + Math.abs(rounded).toFixed(2) + '%';
    }

    /** 竞价列绝不用 limit-up 紫色；只有今日/收盘涨幅列在涨停状态时才用。 */
    function valueClass(field, value, quote) {
        if (value == null || !isFinite(value)) return 'missing';
        if (field === 'current_pct' && quote
                && LIMIT_UP_STATUS[String(quote.zt_dt_status || '')] === 1) {
            return 'limit-up';
        }
        if (value > 0) return 'up';
        if (value < 0) return 'down';
        return 'flat';
    }

    /** 只改 className 里的状态部分，保留后端给的 pmv2-quote 等基础类。 */
    function applyValueClass(cell, valueClass) {
        var kept = String(cell.className || '').split(/\s+/).filter(function (name) {
            return name && name !== BASE_VALUE_CLASS && VALUE_STATE_CLASSES.indexOf(name) < 0;
        });
        kept.push(BASE_VALUE_CLASS);
        if (valueClass) kept.push(valueClass);
        var next = kept.join(' ');
        if (cell.className !== next) cell.className = next;
    }

    function closestRow(cell) {
        if (cell.closest) return cell.closest('tr');
        var node = cell.parentNode;
        while (node && node.tagName !== 'TR') node = node.parentNode;
        return (node && node.tagName === 'TR') ? node : null;
    }

    function normalizeCode(code) {
        return String(code == null ? '' : code).trim().toUpperCase();
    }

    function quoteLookup(quotes, code) {
        if (!quotes || typeof quotes !== 'object') return null;
        var key = normalizeCode(code);
        if (Object.prototype.hasOwnProperty.call(quotes, key)) return quotes[key];
        if (Object.prototype.hasOwnProperty.call(quotes, code)) return quotes[code];
        return null;
    }

    // ── 行情 patch ──────────────────────────────────────────────────────────
    /**
     * 就地 patch 全部行情单元格。
     * @param {Element} root   报告根节点（main.pmv2）
     * @param {Object}  quotes 后端 quotes 映射
     * @param {Object}  options {hideCurrent:boolean} 09:30 前今日涨幅一律留空
     * @returns {{cells:number, rows:number, missing:number, hidden:number}}
     */
    function patchQuotes(root, quotes, options) {
        var stat = {cells: 0, rows: 0, missing: 0, hidden: 0};
        if (!root || typeof root.querySelectorAll !== 'function') return stat;
        var hideCurrent = !!(options && options.hideCurrent);
        var cells = root.querySelectorAll('[data-quote-code][data-quote-field]');
        var touched = [];
        _each(cells, function (cell) {
            var field = cell.getAttribute('data-quote-field') || '';
            if (!Object.prototype.hasOwnProperty.call(FIELD_SOURCE, field)) return;
            var code = cell.getAttribute('data-quote-code') || '';
            var quote = quoteLookup(quotes, code);
            var hidden = (field === 'current_pct' && hideCurrent);
            var value = hidden ? null : quoteValue(quote, field);
            var stateName = quoteStateName(quote, value, hidden);
            var text = value == null ? EMPTY_TEXT : formatPct(value);
            if (cell.textContent !== text) cell.textContent = text;
            if (cell.getAttribute('data-quote-state') !== stateName) {
                cell.setAttribute('data-quote-state', stateName);
            }
            applyValueClass(cell, hidden ? 'missing' : valueClass(field, value, quote));
            if (hidden) stat.hidden += 1;
            if (stateName === 'missing' || stateName === 'not_ready') stat.missing += 1;
            stat.cells += 1;
            var row = closestRow(cell);
            if (row && touched.indexOf(row) < 0) touched.push(row);
        });
        touched.forEach(function (row) { syncRowDataset(row, quotes, options); });
        stat.rows = touched.length;
        return stat;
    }

    /** 行上的排序数据属性必须跟着报价走，否则表头排序会用旧值。 */
    function syncRowDataset(row, quotes, options) {
        var hideCurrent = !!(options && options.hideCurrent);
        var cells = row.querySelectorAll('[data-quote-code][data-quote-field]');
        var hasAuction = false;
        var hasCurrent = false;
        var auction = null;
        var current = null;
        _each(cells, function (cell) {
            var field = cell.getAttribute('data-quote-field') || '';
            if (!Object.prototype.hasOwnProperty.call(FIELD_SOURCE, field)) return;
            var code = cell.getAttribute('data-quote-code') || '';
            var quote = quoteLookup(quotes, code);
            if (field === 'auction_open') { hasAuction = true; auction = quoteValue(quote, field); }
            if (field === 'current_pct') {
                hasCurrent = true;
                current = hideCurrent ? null : quoteValue(quote, field);
            }
        });
        // 空串表示「缺失/未开盘」，绝不能写成 0（0 必须与 null 区分）。
        if (hasAuction) row.setAttribute('data-pmc-auction', auction == null ? '' : String(auction));
        if (hasCurrent) row.setAttribute('data-pmc-current', current == null ? '' : String(current));
    }

    // ── 排序（与 tab_ai_review._sortPremarketTable 保持同一套三态语义） ─────
    /**
     * 取排序数值：'' / 缺失 / 非有限值一律 null（排最后），0 保留为 0。
     * 与 tab_ai_review._sortPremarketTable 的比较函数必须完全一致，测试里有交叉断言。
     */
    function sortValue(row, datasetKey) {
        var raw = null;
        if (row.dataset && row.dataset[datasetKey] != null) {
            raw = row.dataset[datasetKey];
        } else if (typeof row.getAttribute === 'function') {
            raw = row.getAttribute('data-' + datasetKey.replace(/[A-Z]/g, function (ch) {
                return '-' + ch.toLowerCase();
            }));
        }
        if (raw === null || raw === undefined || raw === '') return null;
        var value = Number(raw);
        return isFinite(value) ? value : null;
    }

    function orderValue(row, indexMap) {
        if (!row || typeof row.getAttribute !== 'function') return 0;
        var raw = row.getAttribute('data-pmc-order');
        if (raw === null || raw === '') raw = row.getAttribute('data-default-order');
        if (raw === null || raw === '') {
            return (indexMap && indexMap.has(row)) ? indexMap.get(row) : 0;
        }
        var value = Number(raw);
        if (isFinite(value)) return value;
        return (indexMap && indexMap.has(row)) ? indexMap.get(row) : 0;
    }

    /** 三态比较：空值永远最后；两个都空时按 data-pmc-order；0 与 null 严格区分。 */
    function compareQuoteRows(a, b, datasetKey, direction, indexMap) {
        var av = sortValue(a, datasetKey);
        var bv = sortValue(b, datasetKey);
        if (av === null && bv === null) return orderValue(a, indexMap) - orderValue(b, indexMap);
        if (av === null) return 1;
        if (bv === null) return -1;
        if (av === bv) return orderValue(a, indexMap) - orderValue(b, indexMap);
        return direction === 'asc' ? (av - bv) : (bv - av);
    }

    /** 对单张表的 tbody 重新排序并同步按钮状态。 */
    function sortTable(table, key, direction) {
        var datasetKey = SORT_DATASET[key];
        var body = table && table.tBodies ? table.tBodies[0] : null;
        if (!datasetKey || !body) return false;
        var rows = Array.prototype.slice.call(body.rows);
        var indexMap = new Map();
        rows.forEach(function (row, index) { indexMap.set(row, index); });
        rows.sort(function (a, b) {
            return compareQuoteRows(a, b, datasetKey, direction, indexMap);
        }).forEach(function (row) { body.appendChild(row); });
        _each(table.querySelectorAll('[data-pmc-sort]'), function (button) {
            if (button.getAttribute('data-pmc-sort') === key) {
                button.setAttribute('data-direction', direction);
                button.setAttribute('aria-sort', direction === 'asc' ? 'ascending' : 'descending');
            } else {
                button.removeAttribute('data-direction');
                button.setAttribute('aria-sort', 'none');
            }
        });
        return true;
    }

    function activeSort(table) {
        if (!table || typeof table.querySelector !== 'function') return null;
        var button = table.querySelector(
            '[data-pmc-sort][data-direction="desc"], [data-pmc-sort][data-direction="asc"]');
        if (!button) return null;
        return {
            key: button.getAttribute('data-pmc-sort'),
            direction: button.getAttribute('data-direction'),
        };
    }

    /**
     * 报价 patch 之后重新应用**用户当前选择**的排序：
     * 同 theme 的「重点 / 其余」两张表共享同一排序状态（后端 title 也是这个契约），
     * 只重排各自 tbody 的行，不改成员归属、不改用户的排序列与方向。
     */
    function reapplySorts(root) {
        if (!root || typeof root.querySelectorAll !== 'function') return 0;
        var tables = Array.prototype.slice.call(root.querySelectorAll('table[data-pmc-theme]'));
        var byTheme = {};
        tables.forEach(function (table) {
            var theme = table.getAttribute('data-pmc-theme') || '';
            var state = activeSort(table);
            if (state) byTheme[theme] = state;
        });
        var applied = 0;
        tables.forEach(function (table) {
            var theme = table.getAttribute('data-pmc-theme') || '';
            var state = byTheme[theme];
            if (!state) return;
            if (sortTable(table, state.key, state.direction)) applied += 1;
        });
        return applied;
    }

    // ── 状态条与列标题 ──────────────────────────────────────────────────────
    /** 更新状态条文字；stateName 同步到后端 CSS 用的 data-pmv2-state。 */
    function setStatus(root, text, stateName) {
        if (!root || typeof root.querySelector !== 'function') return;
        var host = root.querySelector('[data-pmv2-quote-status]');
        if (!host) return;
        if (host.textContent !== text) host.textContent = text;
        if (stateName && host.getAttribute('data-pmv2-state') !== stateName) {
            host.setAttribute('data-pmv2-state', stateName);
        }
    }

    /**
     * 拼状态条文案。硬约束：
     * - 「行情入库时间」与「检查时间」必须分开写，且都已是北京时间 HH:MM:SS；
     * - 失败只说「行情暂不可用 + 检查时间」，不出现表名 / SQL / 异常堆栈；
     * - 304 走 notModified，保留上一次的新鲜度（stale 不清成 ok）。
     */
    function composeStatus(input) {
        input = input || {};
        if (input.error) {
            return {text: '行情暂不可用 · 检查 ' + (input.checkedAt || '--'), state: 'error'};
        }
        var parts = [];
        if (input.notModified) parts.push('行情无变化');
        else if (input.phaseLabel) parts.push(String(input.phaseLabel));
        if (input.updatedAt) parts.push('行情入库 ' + input.updatedAt);
        parts.push('检查 ' + (input.checkedAt || '--'));
        if (input.showNotFinal) parts.push('未定稿');
        if (input.message) parts.push(String(input.message));
        var text = parts.join(' · ');
        if (input.stale === true) text += '（行情滞后）';
        return {text: text, state: input.stale === true ? 'stale' : 'ok'};
    }

    /** 不重建 th/button：只换按钮文字，保留后端渲染的排序箭头 span。 */
    function buttonLabel(button) {
        var text = '';
        _each(button.childNodes, function (node) {
            if (node.nodeType === 3) text += node.nodeValue;
            else if (node.nodeType === 1 && node.tagName !== 'SPAN') text += node.textContent;
        });
        return text.trim();
    }

    function setButtonLabel(button, label) {
        if (!button || buttonLabel(button) === label) return false;
        var kept = [];
        _each(button.children, function (child) {
            if (child.tagName === 'SPAN') kept.push(child);
        });
        while (button.firstChild) button.removeChild(button.firstChild);
        button.appendChild(button.ownerDocument.createTextNode(label));
        kept.forEach(function (span) { button.appendChild(span); });
        return true;
    }

    /**
     * 按当前阶段更新四列行情标题（昨涨幅 / 昨十日偏离/排名 / 今开盘 / 今涨幅或今收盘）。
     * 标题一律不带日期；旧 v1/v2 归档里带日期的旧标题也在同一入口被换成短标题。
     * 只替换按钮文字，保留后端渲染的排序箭头 span，不重建 th/button。
     * @param {Element} root   报告根节点
     * @param {Object}  labels 以 data-pmv2-column 为键的标题映射
     */
    function updateColumnLabels(root, labels) {
        if (!root || typeof root.querySelectorAll !== 'function' || !labels) return 0;
        var changed = 0;
        _each(root.querySelectorAll('th[data-pmv2-column]'), function (header) {
            var field = header.getAttribute('data-pmv2-column') || '';
            var label = labels[field];
            if (!label) return;
            var button = header.querySelector('button');
            if (setButtonLabel(button, label)) changed += 1;
        });
        return changed;
    }

    return {
        EMPTY_TEXT: EMPTY_TEXT,
        FIELD_SOURCE: FIELD_SOURCE,
        SORT_DATASET: SORT_DATASET,
        readIdentity: readIdentity,
        identityMismatch: identityMismatch,
        quoteValue: quoteValue,
        quoteStateName: quoteStateName,
        formatPct: formatPct,
        valueClass: valueClass,
        applyValueClass: applyValueClass,
        patchQuotes: patchQuotes,
        syncRowDataset: syncRowDataset,
        sortValue: sortValue,
        compareQuoteRows: compareQuoteRows,
        sortTable: sortTable,
        activeSort: activeSort,
        reapplySorts: reapplySorts,
        setStatus: setStatus,
        composeStatus: composeStatus,
        buttonLabel: buttonLabel,
        setButtonLabel: setButtonLabel,
        updateColumnLabels: updateColumnLabels,
    };
})();
