/**
 * A股盯盘重点表格的上屏回执（2026-11-26，盯盘表格实时性实施计划步骤 4、接口约定 D）：涨速跌速榜、今日拉升（右栏、中栏精简版）、
 * 前排龙种、昨日涨停、今日涨停每次把新到的整表画上屏，调一次 full(...)，交给全站公共的回执模块（utils/qp_table_receipt.js 的
 * QPTableReceipt.record）记数。本文件只负责三件事：把各表各自的数据时刻换成同一种写法（北京时间毫秒）、把盯盘里的表对到公共模块
 * 的五个表名、和上一张同一份表比出新进表的股（记「新进表」，整表本身记「整表」）。上屏时刻的钟差校正、分档、上报都由公共模块做。
 *   - 表名对应（TABLE_OF）：涨速榜与跌速榜 → speed；今日拉升（右栏、左栏、中栏精简版）→ pull；前排龙种 → leader；
 *     昨日涨停 → zt_yday；今日涨停 → zt_today。比新进表按「哪一栏的哪一张」各比各的（pane 参数，见调用处）。
 *   - 只记看当天实时：回放（竞价快照回溯）、历史日、演练、点选历史分钟时调用方不调；这里另外再看一次回放签名，双保险。
 *   - 只在交易时段记（09:15～11:30、13:00～15:00，北京时间）：收盘后数据时刻停在 15:00，再记只会把延迟越记越大。
 *   - 304（没变）和本地重画（异动原因、个股卡档位到了重画同一份数据）不记：不是新数据上屏。
 *   - 某一份表第一次画上屏只当基线，不算新进表；换了表的方向（涨速 ↔ 跌速）时调用方换 pane，从头比。
 *   - 公共模块没加载时什么都不做。
 * 数据时刻：筛选表与前排龙种取接口的 updated_at（OmniSlim 写库那一刻，「YYYY-MM-DD HH:MM:SS」北京时间）；涨速榜取实时节点的
 * window_end（这一节点的数据截到哪一刻，「HH:MM:SS」）拼上交易日。
 */
window.IntradayTimelineReceipt = (function () {
    'use strict';

    var TABLE_OF = {
        speed_up: 'speed', speed_down: 'speed',
        intraday_abn: 'pull', intraday_abn_lite: 'pull',
        dragons: 'leader', prev_zt_perform: 'zt_yday', today_zt: 'zt_today',
    };
    var seen = {};   // pane → {代码: true}：这一份表上一次画上屏时的成员

    /** 北京时间的日期 + 时分秒 → 毫秒时间戳；拼不出返回 null。text 可以是「YYYY-MM-DD HH:MM:SS」，或只有时分秒（另给 tradeDate）。 */
    function toMs(text, tradeDate) {
        var s = String(text || '').trim();
        var m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(s);
        var day = m ? m[1] : String(tradeDate || '').slice(0, 10);
        var hms = m ? m[2] : (/^\d{2}:\d{2}:\d{2}/.test(s) ? s.slice(0, 8) : '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !hms) return null;
        var t = Date.parse(day + 'T' + hms + '+08:00');
        return isFinite(t) ? t : null;
    }

    /** 此刻（北京时间）是否在交易时段：09:15～11:30、13:00～15:00。 */
    function inSession(nowMs) {
        var d = new Date((nowMs == null ? Date.now() : nowMs) + 8 * 3600 * 1000);
        var minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
        return (minutes >= 555 && minutes < 690) || (minutes >= 780 && minutes < 900);
    }

    function replayOff() {
        var QP = window.QP;
        return !(QP && typeof QP.replaySignature === 'function') || QP.replaySignature() === 'off';
    }

    function codesOf(rows) {
        var out = [];
        (rows || []).forEach(function (row) {
            var code = row && row.code;
            if (code !== undefined && code !== null && code !== '') out.push(String(code));
        });
        return out;
    }

    /**
     * 新到的整表画上屏了：key 是盯盘里这张表的标识（TABLE_OF 的键），pane 是哪一栏的哪一份（比新进表用，如 'right:today_zt'），
     * dataAtText / tradeDate 见文件头，rows 是画出来的行（取其中的 code）。返回是否记了（沙箱测试用）。
     */
    function full(key, pane, dataAtText, tradeDate, rows) {
        var R = window.QPTableReceipt;
        var table = TABLE_OF[key];
        if (!R || typeof R.record !== 'function' || !table || !replayOff() || !inSession()) return false;
        var dataMs = toMs(dataAtText, tradeDate);
        if (dataMs === null) return false;
        var codes = codesOf(rows);
        var before = seen[pane];
        var now = {};
        codes.forEach(function (code) { now[code] = true; });
        seen[pane] = now;
        R.record(table, 'full', {dataMs: dataMs, codes: codes, live: true});
        var entered = before ? codes.filter(function (code) { return !before[code]; }) : [];
        if (entered.length) R.record(table, 'enter', {dataMs: dataMs, codes: entered, live: true});
        return true;
    }

    /** 某一份表不再跟实时（换日期、进演练、换方向）：下次画上屏重新当基线。 */
    function reset(pane) { delete seen[pane]; }

    return {full: full, reset: reset, toMs: toMs, inSession: inSession, TABLE_OF: TABLE_OF};
})();
