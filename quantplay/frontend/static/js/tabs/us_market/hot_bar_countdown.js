/* 热门期权：本根 5m / 15m K 线距收线的倒计时（回放时间轴右侧）。
 *
 * 2026-10-03 用户定：形态列取消“本根过半才判形成中”的门槛后，形成中从本根一开始
 * 就会出现，需要一眼看出这根 5m / 15m 还剩多久收线，再决定信不信它。
 *
 * - 实时：按浏览器时钟换算纽约时间逐秒走，只在常规盘 09:30~16:00 内显示；
 * - 分钟回放：按游标分钟静止显示（回放帧本身以整分钟为时点，没有秒，
 *   例如游标 09:37 显示 5m 剩 3:00、15m 剩 8:00），与形态列判定用的时点一致；
 * - 历史日收盘帧、盘前盘后：显示 --:--。
 *
 * 5m 与 15m 槽位都从 09:30 起整除对齐，与正股原生分钟 K 的 bar_end 同一口径。
 * 纯计算函数可在 node 沙箱直接测；DOM 只写模板里 data-usm-bar-countdown 容器。
 */
(function () {
    'use strict';

    var RTH_OPEN_SEC = (9 * 60 + 30) * 60;
    var RTH_CLOSE_SEC = 16 * 60 * 60;
    var PERIODS = [5, 15];
    // 剩余不足 60 秒变橙，提醒这根马上收线。
    var WARN_SEC = 60;

    function pad(value) {
        return (value < 10 ? '0' : '') + value;
    }

    /** Date → 纽约当日秒数（0~86399）；格式化失败返回 null。 */
    function newYorkSecondOfDay(date) {
        try {
            var parts = new Intl.DateTimeFormat('en-US', {
                timeZone: 'America/New_York', hour12: false,
                hour: '2-digit', minute: '2-digit', second: '2-digit',
            }).formatToParts(date).reduce(function (acc, item) {
                acc[item.type] = item.value; return acc;
            }, {});
            var hour = Number(parts.hour) % 24;
            return hour * 3600 + Number(parts.minute) * 60 + Number(parts.second);
        } catch (_) { return null; }
    }

    /** 'YYYY-MM-DD HH:MM[:SS]' 或 'HH:MM' → 纽约当日秒数（回放分钟按业务时间直接解释）。 */
    function labelSecondOfDay(label) {
        var match = String(label || '').match(/(?:^|[ T])(\d{2}):(\d{2})(?::(\d{2}))?/);
        if (!match) return null;
        return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] || 0);
    }

    /**
     * 纽约当日秒数 → 每个周期的剩余秒数与已走比例；不在常规盘内返回 null。
     * 返回 {5: {remain, elapsedRatio, closeLabel}, 15: {...}}。
     */
    function countdownAt(secondOfDay) {
        var value = Number(secondOfDay);
        if (!Number.isFinite(value) || value < RTH_OPEN_SEC || value >= RTH_CLOSE_SEC) {
            return null;
        }
        var sinceOpen = value - RTH_OPEN_SEC;
        var result = {};
        PERIODS.forEach(function (minutes) {
            var length = minutes * 60;
            var elapsed = sinceOpen % length;
            var close = value - elapsed + length;
            result[minutes] = {
                remain: length - elapsed,
                elapsedRatio: elapsed / length,
                closeLabel: pad(Math.floor(close / 3600)) + ':' + pad(Math.floor(close / 60) % 60),
            };
        });
        return result;
    }

    function formatRemain(seconds) {
        var value = Math.max(0, Math.floor(Number(seconds) || 0));
        return Math.floor(value / 60) + ':' + pad(value % 60);
    }

    /** 主表元数据 → 倒计时模式：live（逐秒）/ replay（静止在游标分钟）/ idle。 */
    function modeOf(meta) {
        var info = meta || {};
        if (info.replay) {
            var second = labelSecondOfDay(info.replay_ts);
            return second === null ? {kind: 'idle'} : {kind: 'replay', second: second};
        }
        // 实时批次不在常规盘（周末、盘前盘后、休市）时浏览器时钟不代表任何一根 K。
        if (info.historical || info.market_session !== 'regular') return {kind: 'idle'};
        return {kind: 'live'};
    }

    var timer = null;
    var currentMode = {kind: 'idle'};

    /** 热门期权与核心期权各有一份倒计时，两边同一交易日、同一模式，一起刷新。 */
    function hosts() {
        return Array.prototype.slice.call(document.querySelectorAll('[data-usm-bar-countdown]'));
    }

    function paint(now) {
        hosts().forEach(function (root) { paintHost(root, now); });
    }

    function paintHost(root, now) {
        var second = currentMode.kind === 'replay' ? currentMode.second
            : currentMode.kind === 'live' ? newYorkSecondOfDay(now || new Date()) : null;
        var state = second === null ? null : countdownAt(second);
        root.classList.toggle('is-replay', currentMode.kind === 'replay');
        root.classList.toggle('is-idle', !state);
        PERIODS.forEach(function (minutes) {
            var item = root.querySelector('[data-usm-bar-countdown-period="' + minutes + '"]');
            if (!item) return;
            var info = state && state[minutes];
            var value = item.querySelector('[data-usm-bar-countdown-value]');
            var bar = item.querySelector('[data-usm-bar-countdown-bar]');
            if (value) value.textContent = info ? formatRemain(info.remain) : '--:--';
            if (bar) bar.style.width = info ? (info.elapsedRatio * 100).toFixed(1) + '%' : '0%';
            item.classList.toggle('is-warning', Boolean(info && info.remain <= WARN_SEC));
            item.title = info
                ? '本根 ' + minutes + ' 分钟 K 线 ' + info.closeLabel + ' 收线，还剩 '
                    + formatRemain(info.remain)
                    + (currentMode.kind === 'replay' ? '（按回放分钟计算）' : '')
                : '常规盘外，不计时';
        });
    }

    /** 每次主表渲染后调用：按元数据切换模式，实时模式才开逐秒计时器。 */
    function sync(meta) {
        currentMode = modeOf(meta);
        if (currentMode.kind === 'live' && !timer) {
            timer = setInterval(function () { paint(); }, 1000);
        } else if (currentMode.kind !== 'live' && timer) {
            clearInterval(timer);
            timer = null;
        }
        paint();
    }

    window.UsMarketHotBarCountdown = {
        countdownAt: countdownAt,
        formatRemain: formatRemain,
        labelSecondOfDay: labelSecondOfDay,
        newYorkSecondOfDay: newYorkSecondOfDay,
        modeOf: modeOf,
        sync: sync,
        paint: paint,
    };
})();
