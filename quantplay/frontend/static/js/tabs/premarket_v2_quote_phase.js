/**
 * A股盘前纪要新版（cn_premarket_v2）报价刷新：**纯函数层**（阶段 / 延迟 / 时间与列标题）。
 *
 * 从 premarket_v2_quote.js 拆出，只做无副作用的计算，方便：
 * 1. jsdom 测试直接断言阶段边界（09:15/09:30/11:30/13:00/15:00/19:30），不用起状态机；
 * 2. 控制器只保留状态机、请求与生命周期，DOM 写入全部交给 premarket_v2_quote_view.js。
 *
 * 时间口径：一切「现在几点」都按 **Asia/Shanghai** 换算（Intl.DateTimeFormat 显式指定时区），
 * 与运行测试的浏览器本地时区无关；后端时间戳带时区（+08:00 / +00:00）也必须换算后再显示。
 *
 * 对外接口：window.PremarketV2QuotePhase
 */
window.PremarketV2QuotePhase = (function () {
    'use strict';

    // ── 本地阶段（与后端 API 的 phase 名不是同一套，见 API_PHASE） ───────────
    var PHASE = {
        UNKNOWN: 'unknown',
        FUTURE: 'future',              // 报告日 > 今天（北京）
        HISTORY: 'history',            // 报告日 < 今天（北京）
        PRE_OPEN: 'pre_open',          // 今日 00:00–09:15
        CALL_AUCTION: 'call_auction',  // 09:15–09:30
        MORNING: 'morning',            // 09:30–11:30
        LUNCH_BREAK: 'lunch_break',    // 11:30–13:00
        AFTERNOON: 'afternoon',        // 13:00–15:00
        POST_CLOSE: 'post_close',      // 15:00–19:30
        STOPPED: 'stopped',            // >= 19:30 或提前定稿
    };

    // 后端协议 phase（GET /api/premarket_v2/quotes 的 phase 字段）。
    var API_PHASE = {
        FUTURE: 'future',
        PREMARKET: 'premarket',
        AUCTION: 'auction',
        AUCTION_CONFIRM: 'auction_confirm',
        INTRADAY: 'intraday',
        LUNCH: 'lunch',
        PENDING_FINAL: 'pending_final',
        CLOSED: 'closed',
        HISTORY: 'history',
    };

    // 收盘口径的三态：进入这些阶段后「今日涨幅」列必须改口叫「收盘涨幅」。
    var FINAL_PHASES = {pending_final: 1, closed: 1, history: 1};

    var POLL_INTRADAY_MS = 10000;      // 盘中（含竞价）约 10 秒
    var POLL_POST_CLOSE_MS = 60000;    // 15:00–19:30 每 60 秒

    var CALL_AUCTION_START = 9 * 3600 + 15 * 60;   // 09:15
    var MORNING_OPEN = 9 * 3600 + 30 * 60;         // 09:30
    var NOON_CLOSE = 11 * 3600 + 30 * 60;          // 11:30
    var AFTERNOON_OPEN = 13 * 3600;                // 13:00
    var MARKET_CLOSE = 15 * 3600;                  // 15:00
    var TRACK_END = 19 * 3600 + 30 * 60;           // 19:30

    var STOPPED_TEXT = '已停止收盘追踪';
    var FUTURE_TEXT = '报告日尚未到，暂无当日行情';
    var LUNCH_TEXT = '午间休市，显示上午收盘行情，13:00 恢复刷新';
    var PRE_OPEN_TEXT = '等待 09:15 集合竞价';
    var CLOSED_READING_TEXT = '正在读取收盘行情…';

    var _beijingFormat = null;

    function pad2(value) {
        return (value < 10 ? '0' : '') + value;
    }

    function _formatter() {
        if (_beijingFormat) return _beijingFormat;
        try {
            _beijingFormat = new Intl.DateTimeFormat('en-CA', {
                timeZone: 'Asia/Shanghai',
                year: 'numeric', month: '2-digit', day: '2-digit',
                hour: '2-digit', minute: '2-digit', second: '2-digit',
                hourCycle: 'h23',
            });
        } catch (error) {
            _beijingFormat = null;
        }
        return _beijingFormat;
    }

    /** 把任意 Date 换算成北京时间的日期 / 时分秒（与浏览器本地时区无关）。 */
    function beijing(date) {
        var map = {};
        var formatter = _formatter();
        if (formatter && typeof formatter.formatToParts === 'function') {
            formatter.formatToParts(date).forEach(function (part) {
                map[part.type] = part.value;
            });
        } else {
            // 兜底（正常环境不会走到）：至少保证返回值结构稳定。
            map = {
                year: String(date.getFullYear()), month: pad2(date.getMonth() + 1),
                day: pad2(date.getDate()), hour: pad2(date.getHours()),
                minute: pad2(date.getMinutes()), second: pad2(date.getSeconds()),
            };
        }
        var hour = Number(map.hour);
        if (hour === 24) hour = 0;              // 少数实现对午夜返回 24
        var minute = Number(map.minute);
        var second = Number(map.second);
        return {
            date: map.year + '-' + map.month + '-' + map.day,
            hour: hour,
            minute: minute,
            second: second,
            millisecond: date.getMilliseconds(),
            seconds: hour * 3600 + minute * 60 + second,
            time: pad2(hour) + ':' + pad2(minute) + ':' + pad2(second),
        };
    }

    /** 距离今天（北京）某个秒点的毫秒数；已过则返回 0。 */
    function msUntil(clock, targetSeconds) {
        var currentMs = clock.seconds * 1000 + clock.millisecond;
        return Math.max(0, targetSeconds * 1000 - currentMs);
    }

    /**
     * 按报告日与「现在（北京）」判定刷新阶段。
     * @param {string} reportDate  YYYY-MM-DD
     * @param {Date|number} now    任意时区的 Date 或毫秒时间戳（内部换算北京）
     * @returns {{relation:string, phase:string, beijingDate:string, beijingTime:string,
     *            beijingSeconds:number, reportDate:string|null,
     *            shouldRequest:boolean, delayMs:number|null, note:string}}
     */
    function computePhase(reportDate, now) {
        var date = (now instanceof Date) ? now : new Date(now == null ? Date.now() : now);
        var clock = beijing(date);
        var plan = {
            relation: 'unknown',
            phase: PHASE.UNKNOWN,
            beijingDate: clock.date,
            beijingTime: clock.time,
            beijingSeconds: clock.seconds,
            reportDate: reportDate || null,
            shouldRequest: false,
            delayMs: null,
            note: '',
        };
        if (!reportDate || !/^\d{4}-\d{2}-\d{2}$/.test(String(reportDate))) {
            plan.note = '报告日期缺失，暂无行情';
            return plan;
        }
        if (String(reportDate) > clock.date) {
            plan.relation = 'future';
            plan.phase = PHASE.FUTURE;
            plan.note = FUTURE_TEXT;
            return plan;
        }
        if (String(reportDate) < clock.date) {
            plan.relation = 'history';
            plan.phase = PHASE.HISTORY;
            plan.shouldRequest = true;      // 立即请求一次；delayMs=null 表示拿到后停止
            plan.note = '历史报告，仅取一次行情';
            return plan;
        }
        plan.relation = 'today';
        var seconds = clock.seconds;
        if (seconds < CALL_AUCTION_START) {
            plan.phase = PHASE.PRE_OPEN;
            plan.delayMs = msUntil(clock, CALL_AUCTION_START);   // 精确定时到 09:15
            plan.note = PRE_OPEN_TEXT;
        } else if (seconds < MORNING_OPEN) {
            plan.phase = PHASE.CALL_AUCTION;
            plan.shouldRequest = true;
            plan.delayMs = POLL_INTRADAY_MS;
            plan.note = '集合竞价 10 秒刷新';
        } else if (seconds < NOON_CLOSE) {
            plan.phase = PHASE.MORNING;
            plan.shouldRequest = true;
            plan.delayMs = POLL_INTRADAY_MS;
            plan.note = '上午盘 10 秒刷新';
        } else if (seconds < AFTERNOON_OPEN) {
            // 午休：本阶段不轮询，纯本地定时到 13:00；若页面上还没有当日行情
            // （午休期间才打开或刷新），由控制器按 LUNCH_MAX_READS 补读上午收盘数据。
            plan.phase = PHASE.LUNCH_BREAK;
            plan.delayMs = msUntil(clock, AFTERNOON_OPEN);
            plan.note = LUNCH_TEXT;
        } else if (seconds < MARKET_CLOSE) {
            plan.phase = PHASE.AFTERNOON;
            plan.shouldRequest = true;
            plan.delayMs = POLL_INTRADAY_MS;
            plan.note = '下午盘 10 秒刷新';
        } else if (seconds < TRACK_END) {
            plan.phase = PHASE.POST_CLOSE;
            plan.shouldRequest = true;
            plan.delayMs = POLL_POST_CLOSE_MS;                      // 收盘追踪 60 秒
            plan.note = '收盘追踪 60 秒刷新';
        } else {
            // 19:30 之后：控制器仍会读一次收盘行情再停（不能零请求）。
            plan.phase = PHASE.STOPPED;
            plan.note = STOPPED_TEXT;
        }
        return plan;
    }

    /** 阶段延迟与退避取较大者；都为「无」时返回 null（表示不再排程）。 */
    function resolveDelay(baseDelayMs, backoffRemainingMs) {
        var base = (typeof baseDelayMs === 'number' && isFinite(baseDelayMs)) ? baseDelayMs : null;
        var backoff = (typeof backoffRemainingMs === 'number' && isFinite(backoffRemainingMs)
            && backoffRemainingMs > 0) ? backoffRemainingMs : 0;
        if (base == null && backoff <= 0) return null;
        return Math.max(base == null ? 0 : base, backoff);
    }

    /**
     * 本地阶段映射到后端协议 phase 名：只在还没有响应、需要先写列标题时用。
     * 有响应以后一律以后端 phase 为准（见 columnLabels 的第二参数）。
     */
    function apiPhase(localPhase) {
        switch (localPhase) {
            case PHASE.PRE_OPEN: return API_PHASE.PREMARKET;
            case PHASE.CALL_AUCTION: return API_PHASE.AUCTION;
            case PHASE.MORNING:
            case PHASE.AFTERNOON: return API_PHASE.INTRADAY;
            case PHASE.LUNCH_BREAK: return API_PHASE.LUNCH;
            case PHASE.POST_CLOSE: return API_PHASE.PENDING_FINAL;
            case PHASE.STOPPED: return API_PHASE.CLOSED;
            case PHASE.HISTORY: return API_PHASE.HISTORY;
            case PHASE.FUTURE: return API_PHASE.FUTURE;
            default: return '';
        }
    }

    function isFinalPhase(phase) {
        return FINAL_PHASES[String(phase || '')] === 1;
    }

    /**
     * 今日涨幅列的标题：收盘口径写「今收盘」，其余写「今涨幅」。
     * 表头一律不带日期（2026-09-13 用户反馈：日期占宽，空间让给关联逻辑列）；
     * 交易日仍由行上的 data-market-trade-date、单元格 title 与页脚口径说明承载。
     * 既有调用方多传 tradeDate / reportDate 不影响结果（JS 直接忽略多余实参）。
     */
    function currentColumnLabel(phase) {
        return isFinalPhase(phase) ? '今收盘' : '今涨幅';
    }

    /**
     * 开盘列：全阶段统一「今开盘」。
     * 竞价期间读到的数字就是今天的开盘价，因此不再单叫「竞价涨幅」——
     * 多一个名字只会带来理解成本（2026-09-13 用户第二次反馈）。
     * 参数保留只为兼容既有调用方，结果与阶段无关。
     */
    function auctionColumnLabel() {
        return '今开盘';
    }

    /**
     * 四列行情标题：全站只有「昨X / 今X」两套短名——固定两列「昨涨幅」「昨十日偏离/排名」，
     * 今日列随阶段在「今涨幅 / 今收盘」之间切换（开盘列恒为「今开盘」）。
     * 固定两列也放在这里返回，旧 v1/v2 归档重新打开时由同一入口改写成短表头。
     */
    function columnLabels(phase) {
        return {
            yesterday_pct: '昨涨幅',
            offset_10d: '昨十日偏离/排名',
            auction_open: auctionColumnLabel(phase),
            current_pct: currentColumnLabel(phase),
        };
    }

    /**
     * 把带时区的 ISO / 「YYYY-MM-DD HH:MM:SS±HH:MM」时间戳换算成北京时间 HH:MM:SS。
     * +00:00 的时戳必须换算，不能直接截字符串里的 HH:MM。
     */
    function formatClockFromIso(value) {
        if (value == null || value === '') return null;
        var text = String(value).trim();
        var parsed = new Date(text);
        if (isNaN(parsed.getTime())) {
            // 补齐 "YYYY-MM-DD HH:MM:SS" 这种空格分隔、带偏移量的写法在各引擎的兼容差异。
            var normalized = text.replace(' ', 'T');
            parsed = new Date(normalized);
        }
        if (isNaN(parsed.getTime())) return null;
        return beijing(parsed).time;
    }

    return {
        PHASE: PHASE,
        API_PHASE: API_PHASE,
        POLL_INTRADAY_MS: POLL_INTRADAY_MS,
        POLL_POST_CLOSE_MS: POLL_POST_CLOSE_MS,
        BOUNDS: {
            callAuction: CALL_AUCTION_START,
            morningOpen: MORNING_OPEN,
            noonClose: NOON_CLOSE,
            afternoonOpen: AFTERNOON_OPEN,
            marketClose: MARKET_CLOSE,
            trackEnd: TRACK_END,
        },
        TEXT: {
            stopped: STOPPED_TEXT,
            future: FUTURE_TEXT,
            lunch: LUNCH_TEXT,
            preOpen: PRE_OPEN_TEXT,
            closedReading: CLOSED_READING_TEXT,
        },
        pad2: pad2,
        beijing: beijing,
        msUntil: msUntil,
        computePhase: computePhase,
        resolveDelay: resolveDelay,
        apiPhase: apiPhase,
        isFinalPhase: isFinalPhase,
        currentColumnLabel: currentColumnLabel,
        auctionColumnLabel: auctionColumnLabel,
        columnLabels: columnLabels,
        formatClockFromIso: formatClockFromIso,
    };
})();
