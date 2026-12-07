/* 热门期权全局分钟回放时间轴的纯逻辑：分钟网格、默认游标、异动两态。
 *
 * 2026-09-25（R3 任务 D）时间轴从 T 形详情面板上提到热门期权工作区，成为
 * 整张主表的全局控件：只要工作区可见就常驻，不点个股也能回放。因此轴不能再
 * 由某只个股的归档分钟决定，改为按该交易日自己生成的常规盘分钟网格。
 *
 * 这里只放可单测的纯函数，取数与 DOM 仍留给实时面板：日期、分钟网格、默认
 * 落点、异动点归并都能用 node 沙箱直接验证。
 */
(function () {
    'use strict';

    var RTH_OPEN = 9 * 60 + 30;   // 09:30 纽约（常规盘开盘）
    var RTH_CLOSE = 16 * 60;      // 16:00 纽约（常规盘收盘上界）
    var LEVEL_ORDER = {P0: 0, P1: 1, P2: 2};
    var LEVEL_CLASS = {
        P0: 'is-alert-level-3', P1: 'is-alert-level-2', P2: 'is-alert-level-1',
    };

    function pad(value) {
        return (value < 10 ? '0' : '') + value;
    }

    /** 把任意时间表示收敛成 'YYYY-MM-DD HH:MM'（纽约业务时间，分钟粒度）。 */
    function minuteKey(value) {
        var raw = String(value || '');
        var parsed = raw.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
        // 没有时区后缀的 ISO 字符串按美东业务时间解释；直接 new Date('…T09:59')
        // 会被浏览器当作 UTC，导致信号轴整体错到前一天晚间。
        if (parsed && !/(?:Z|[+-]\d{2}:?\d{2})$/.test(raw)) {
            return parsed[1] + ' ' + parsed[2];
        }
        var date = new Date(raw);
        if (Number.isNaN(date.getTime())) return '';
        var parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'America/New_York', year: 'numeric', month: '2-digit',
            day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
        }).formatToParts(date).reduce(function (acc, item) {
            acc[item.type] = item.value; return acc;
        }, {});
        return parts.year + '-' + parts.month + '-' + parts.day + ' '
            + parts.hour + ':' + parts.minute;
    }

    /** 'YYYY-MM-DD HH:MM' → 'HH:MM'；取不到时给占位符。 */
    function minuteLabel(minute) {
        var match = String(minute || '').match(/(?:T|\s)(\d{2}:\d{2})/);
        return match ? match[1] : '--:--';
    }

    function minuteOfDay(minute) {
        var key = minuteKey(minute);
        if (!key) return null;
        return Number(key.slice(11, 13)) * 60 + Number(key.slice(14, 16));
    }

    /**
     * 该交易日的常规盘分钟网格：09:30 → 当日最后有数据的分钟。
     *
     * 用当日最后一条数据的分钟（而不是硬编码 16:00）当上界有两个好处：
     * 半日市自然停在半天收盘，不会再给出一堆永远取不到帧的下午时点；
     * 历史日和实时日共用同一条路径，实时日就是"开盘 → 最新批次"。
     */
    function rthMinutes(tradeDate, latestKey) {
        var day = String(tradeDate || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return [];
        var latest = minuteKey(latestKey);
        if (!latest || latest.slice(0, 10) !== day) return [];
        var latestMinute = minuteOfDay(latest);
        if (!Number.isFinite(latestMinute) || latestMinute < RTH_OPEN) return [];
        var lastMinute = Math.min(latestMinute, RTH_CLOSE);
        var minutes = [];
        for (var value = RTH_OPEN; value <= lastMinute; value += 1) {
            minutes.push(day + ' ' + pad(Math.floor(value / 60)) + ':'
                + pad(value % 60) + ':00');
        }
        return minutes;
    }

    /**
     * 首次打开时的默认游标：保留用户已有选择，否则停在最后一格。
     * 实时日的最后一格就是最新批次分钟，历史日的最后一格就是收盘，
     * 两种会话落到同一格，语义由各自的轴上界表达。
     */
    function defaultCursorIndex(minutes, preservedIndex) {
        var list = Array.isArray(minutes) ? minutes : [];
        if (!list.length) return -1;
        var index = Number(preservedIndex);
        if (Number.isFinite(index) && index >= 0 && index < list.length) {
            return Math.floor(index);
        }
        return list.length - 1;
    }

    /** 异动等级：相邻档同步放量或 5 分钟增量 ≥150pp 为 P0，100pp 为 P1，30pp 为 P2。 */
    function anomalyLevel(row) {
        var delta = Number(row && row.call_5m_delta_pp);
        if (row && row.adjacent_burst || Number.isFinite(delta) && delta >= 150) return 'P0';
        if (Number.isFinite(delta) && delta >= 100) return 'P1';
        if (Number.isFinite(delta) && delta >= 30) return 'P2';
        return 'P2';
    }

    function anomalyClass(level) {
        return LEVEL_CLASS[level] || LEVEL_CLASS.P2;
    }

    /** 同一分钟同一只股票的重复触发：先比等级，再比 5 分钟增量。 */
    function betterEntry(candidate, existing) {
        if (!existing) return true;
        var candidateOrder = LEVEL_ORDER[candidate.level];
        var existingOrder = LEVEL_ORDER[existing.level];
        if (candidateOrder !== existingOrder) return candidateOrder < existingOrder;
        return (candidate.deltaPp || 0) > (existing.deltaPp || 0);
    }

    function anomalyMinute(row) {
        if (!row || typeof row !== 'object') return '';
        return row.replay_ts || row.event_time || row.triggered_at || '';
    }

    function tickerOf(stockCode) {
        return String(stockCode || '').replace(/^US\./, '');
    }

    /** 单条事件的悬停摘要（未选个股时的列表项与已选个股时共用同一份文案来源）。 */
    function anomalyEntry(row) {
        var delta = Number(row && row.call_5m_delta_pp);
        var stockPct = Number(row && row.stock_pct_5m);
        return {
            stockCode: String(row && row.stock_code || ''),
            ticker: tickerOf(row && row.stock_code),
            level: row && row.anomaly_level || anomalyLevel(row),
            deltaPp: Number.isFinite(delta) ? Math.round(delta) : null,
            stockPct: Number.isFinite(stockPct) ? stockPct : null,
            newHigh: Boolean(row && row.is_new_high),
            adjacentBurst: Boolean(row && row.adjacent_burst),
            strategyCode: String(row && row.strategy_code || 'A'),
            ruleVersion: String(row && row.rule_version || 'v2'),
            row: row,
        };
    }

    /**
     * 异动点两态归并。
     *
     * - 未选个股（``stockCode`` 为空）：全市场事件按分钟合并成一个点，
     *   同一分钟的多只股票收进 ``entries``，等级取该分钟最高的一个；
     * - 已选个股：只看该股，一条事件一个点（保持原有"逐条标记"的语义）。
     *
     * 返回项按分钟升序，``minute`` 统一成 ``minuteKey`` 形式，面板用
     * ``minuteIndexOf`` 把它换算成轴下标。
     */
    function anomalyPoints(rows, options) {
        var settings = options || {};
        var list = Array.isArray(rows) ? rows : [];
        var stockCode = String(settings.stockCode || '');
        if (stockCode) {
            return list.filter(function (row) {
                return String(row && row.stock_code || '') === stockCode;
            }).map(function (row) {
                return {
                    minute: minuteKey(anomalyMinute(row)),
                    level: row.anomaly_level || anomalyLevel(row),
                    entries: [anomalyEntry(row)],
                    entry: anomalyEntry(row),
                };
            }).filter(function (point) { return Boolean(point.minute); });
        }
        var byMinute = new Map();
        list.forEach(function (row) {
            var minute = minuteKey(anomalyMinute(row));
            if (!minute) return;
            var entry = anomalyEntry(row);
            if (!byMinute.has(minute)) byMinute.set(minute, new Map());
            var perStock = byMinute.get(minute);
            // 同一分钟同一只股票只留最强的那条（存储事件可能有重复触发）。
            if (betterEntry(entry, perStock.get(entry.stockCode))) {
                perStock.set(entry.stockCode, entry);
            }
        });
        return Array.from(byMinute.keys()).sort().map(function (minute) {
            var entries = Array.from(byMinute.get(minute).values()).sort(function (left, right) {
                if (LEVEL_ORDER[left.level] !== LEVEL_ORDER[right.level]) {
                    return LEVEL_ORDER[left.level] - LEVEL_ORDER[right.level];
                }
                return left.ticker.localeCompare(right.ticker);
            });
            var level = entries.reduce(function (best, entry) {
                return LEVEL_ORDER[entry.level] < LEVEL_ORDER[best] ? entry.level : best;
            }, 'P2');
            return {
                minute: minute, level: level, entries: entries,
                entry: entries[0] || null,
            };
        });
    }

    window.UsMarketHotReplayTimeline = {
        RTH_OPEN: RTH_OPEN,
        RTH_CLOSE: RTH_CLOSE,
        LEVEL_ORDER: LEVEL_ORDER,
        minuteKey: minuteKey,
        minuteLabel: minuteLabel,
        minuteOfDay: minuteOfDay,
        rthMinutes: rthMinutes,
        defaultCursorIndex: defaultCursorIndex,
        anomalyLevel: anomalyLevel,
        anomalyClass: anomalyClass,
        anomalyMinute: anomalyMinute,
        anomalyPoints: anomalyPoints,
    };
})();
