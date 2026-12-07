/** 国内期货期权 T 形看板的分钟回放控制器。 */
window.CnFuturesOptionReplay = (function () {
    'use strict';

    function text(value) { return String(value == null ? '' : value); }

    function minuteLabel(value) {
        var raw = text(value);
        var localMatch = raw.match(/(?:T|\s)(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/);
        if (localMatch && !/(?:Z|[+-]\d{2}:?\d{2})$/.test(raw)) return localMatch[1];
        var date = new Date(raw);
        if (Number.isNaN(date.getTime())) return '--:--';
        var parts = new Intl.DateTimeFormat('en-GB', {
            timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false,
        }).formatToParts(date).reduce(function (result, item) {
            result[item.type] = item.value;
            return result;
        }, {});
        return parts.hour && parts.minute ? parts.hour + ':' + parts.minute : '--:--';
    }

    function asIndex(value, length) {
        var max = Math.max(0, Number(length || 0) - 1);
        var number = Number(value);
        if (!Number.isFinite(number)) number = 0;
        return Math.max(0, Math.min(max, Math.round(number)));
    }

    function timestampMs(value) {
        var parsed = Date.parse(text(value));
        return Number.isFinite(parsed) ? parsed : NaN;
    }

    class Controller {
        constructor(options) {
            options = options || {};
            this.root = document.getElementById('cn-futures-option-replay');
            this.onFrame = options.onFrame;
            this.onStatus = options.onStatus;
            this.onPin = options.onPin;
            this.onLive = options.onLive;
            this.getDailyDays = options.getDailyDays;
            this._requestId = 0;
            this._frameRequestId = 0;
            this._productKey = null;
            this._tradeDate = null;
            this._axis = null;
            this._minutes = [];
            this._index = 0;
            this._axisBusy = false;
            this._frameBusy = false;
            this._bind();
        }

        _parts() {
            if (!this.root) return null;
            return {
                slider: this.root.querySelector('[data-cnf-option-replay-slider]'),
                prev: this.root.querySelector('[data-cnf-option-replay-prev]'),
                next: this.root.querySelector('[data-cnf-option-replay-next]'),
                live: this.root.querySelector('[data-cnf-option-replay-live]'),
                time: this.root.querySelector('[data-cnf-option-replay-time]'),
                status: this.root.querySelector('[data-cnf-option-replay-status]'),
                coverage: this.root.querySelector('[data-cnf-option-replay-coverage]'),
                anomaly: this.root.querySelector('[data-cnf-anomaly-status]'),
                info: this.root.querySelector('[data-qp-help="cn-futures-option-replay-info"]'),
            };
        }

        _updateInfoText() {
            var parts = this._parts();
            if (!parts || !parts.info) return;
            var details = [];
            if (parts.status && parts.status.textContent) {
                details.push('状态：' + parts.status.textContent);
            }
            if (parts.coverage && parts.coverage.textContent) {
                details.push('分钟归档：' + parts.coverage.textContent);
            }
            if (parts.anomaly && parts.anomaly.textContent) {
                details.push('异动：' + parts.anomaly.textContent);
            }
            parts.info.setAttribute(
                'data-qp-help-text', details.join('\n') || '分钟回放信息尚未加载');
        }

        refreshInfo() {
            this._updateInfoText();
        }

        _bind() {
            if (!this.root) return;
            this._onInput = (event) => {
                if (!event.target.matches('[data-cnf-option-replay-slider]')) return;
                this._preview(event.target.value);
            };
            this._onChange = (event) => {
                if (!event.target.matches('[data-cnf-option-replay-slider]')) return;
                this._commit(event.target.value);
            };
            this._onClick = (event) => {
                var target = event.target.closest('[data-cnf-option-replay-prev],'
                    + '[data-cnf-option-replay-next], [data-cnf-option-replay-live]');
                if (!target) return;
                event.preventDefault();
                if (target.hasAttribute('data-cnf-option-replay-live')) {
                    if (typeof this.onLive === 'function') this.onLive();
                    return;
                }
                this._step(target.hasAttribute('data-cnf-option-replay-prev') ? -1 : 1);
            };
            this.root.addEventListener('input', this._onInput);
            this.root.addEventListener('change', this._onChange);
            this.root.addEventListener('click', this._onClick);
        }

        _setStatus(message, visible) {
            var parts = this._parts();
            if (parts && parts.status) {
                parts.status.textContent = text(message);
                parts.status.hidden = visible === false;
            }
            this._updateInfoText();
            if (typeof this.onStatus === 'function') this.onStatus(message);
        }

        _setBusy(busy) {
            var kind = arguments.length > 1 ? arguments[1] : 'frame';
            if (kind === 'axis') this._axisBusy = Boolean(busy);
            else this._frameBusy = Boolean(busy);
            var anyBusy = this._axisBusy || this._frameBusy;
            var parts = this._parts();
            if (!parts) return;
            if (parts.slider) parts.slider.disabled = anyBusy || !this._minutes.length;
            if (this.root) this.root.setAttribute('aria-busy', anyBusy ? 'true' : 'false');
            this._syncNavigation();
        }

        _syncNavigation() {
            var parts = this._parts();
            if (!parts) return;
            var atStart = this._index <= 0;
            var atEnd = !this._minutes.length || this._index >= this._minutes.length - 1;
            // 导航边界只由分钟轴和当前请求状态决定，不读取 slider.disabled。
            // slider 可能因为轴请求短暂禁用，但不能让按钮状态被 DOM 的旧值“粘住”。
            var busy = this._axisBusy || this._frameBusy;
            var disabled = !this._minutes.length || busy;
            if (parts.prev) parts.prev.disabled = disabled || atStart;
            if (parts.next) parts.next.disabled = disabled || atEnd;
            if (parts.prev) {
                parts.prev.textContent = this._navigationLabel(-1);
                parts.prev.title = this._navigationTitle(-1);
            }
            if (parts.next) {
                parts.next.textContent = this._navigationLabel(1);
                parts.next.title = this._navigationTitle(1);
            }
        }

        _navigationGap(delta) {
            var targetIndex = this._index + (delta < 0 ? -1 : 1);
            if (targetIndex < 0 || targetIndex >= this._minutes.length) return 0;
            var current = timestampMs(this._minutes[this._index]);
            var target = timestampMs(this._minutes[targetIndex]);
            if (!Number.isFinite(current) || !Number.isFinite(target)) return 0;
            return Math.max(0, Math.round(Math.abs(target - current) / 60000));
        }

        _expectedIntervalMinutes() {
            var value = this._axis && Number(this._axis.bar_interval_minutes);
            return Number.isFinite(value) && value > 0 ? value : 1;
        }

        _navigationLabel(delta) {
            var gap = this._navigationGap(delta);
            return gap > this._expectedIntervalMinutes() * 2
                ? (delta < 0 ? '上一个可用点' : '下一个可用点')
                : (delta < 0 ? '上一分钟' : '下一分钟');
        }

        _navigationTitle(delta) {
            var gap = this._navigationGap(delta);
            if (gap > this._expectedIntervalMinutes() * 2) {
                return (delta < 0 ? '跳到上一个已落库闭合点' : '跳到下一个已落库闭合点')
                    + '（相隔约 ' + gap + ' 分钟，期间没有本地闭合事实）';
            }
            return delta < 0 ? '回到上一分钟' : '前进到下一分钟';
        }

        _gapNotice(index) {
            if (index <= 0 || index >= this._minutes.length) return '';
            var previous = timestampMs(this._minutes[index - 1]);
            var current = timestampMs(this._minutes[index]);
            if (!Number.isFinite(previous) || !Number.isFinite(current)) return '';
            var gap = Math.round((current - previous) / 60000);
            if (gap <= this._expectedIntervalMinutes() * 2) return '';
            return ' · 注意：与上一已落库点相隔约 ' + gap
                + ' 分钟，期间没有本地闭合事实';
        }

        _indexForSnapshot(snapshotTime) {
            var target = timestampMs(snapshotTime);
            if (!Number.isFinite(target) || !this._minutes.length) return -1;
            var candidate = -1;
            this._minutes.forEach((minute, index) => {
                var current = timestampMs(minute);
                if (Number.isFinite(current) && current <= target) candidate = index;
            });
            return candidate >= 0 ? candidate : 0;
        }

        _notifyPin(minute) {
            if (typeof this.onPin !== 'function') return;
            this.onPin({productKey: this._productKey, tradeDate: this._tradeDate,
                snapshotTime: minute || null});
        }

        _syncPosition() {
            var parts = this._parts();
            if (!parts) return;
            var minute = this._minutes[this._index] || '';
            if (parts.slider) {
                parts.slider.min = '0';
                parts.slider.max = String(Math.max(0, this._minutes.length - 1));
                parts.slider.value = String(this._index);
            }
            if (parts.time) parts.time.textContent = minuteLabel(minute);
            this._syncNavigation();
        }

        _preview(value) {
            if (!this._minutes.length) return;
            this._index = asIndex(value, this._minutes.length);
            this._notifyPin(this._minutes[this._index]);
            this._syncPosition();
            this._setStatus('预览时间：' + minuteLabel(this._minutes[this._index])
                + '；松开滑块后读取该分钟数据。');
        }

        _step(delta) {
            if (!this._minutes.length) return;
            this._commit(this._index + Number(delta || 0));
        }

        async _commit(value) {
            if (!this._minutes.length || !this._productKey || !this._tradeDate) return;
            this._index = asIndex(value, this._minutes.length);
            this._syncPosition();
            var minute = this._minutes[this._index];
            this._notifyPin(minute);
            var requestId = ++this._frameRequestId;
            this._setBusy(true, 'frame');
            this._setStatus('分钟回放 · ' + minuteLabel(minute));
            try {
                var params = new URLSearchParams({
                    product_key: this._productKey,
                    daily_days: String(typeof this.getDailyDays === 'function'
                        ? this.getDailyDays() : 90),
                    // 主站的 snapshot_time 已被竞价回放全局 before_request 占用；
                    // 国内期货使用独立参数，服务端响应仍统一标记 snapshot_time。
                    cn_futures_snapshot_time: minute,
                });
                var payload = await QP.fetchJson(
                    '/api/cn_futures/hot_options/detail?' + params.toString(),
                    {metrics: true});
                if (requestId !== this._frameRequestId) return;
                this._setStatus('分钟回放 · ' + minuteLabel(minute)
                    + this._gapNotice(this._index));
                if (typeof this.onFrame === 'function') {
                    this.onFrame(payload, {productKey: this._productKey,
                        tradeDate: this._tradeDate, snapshotTime: minute});
                }
                return true;
            } catch (_) {
                if (requestId === this._frameRequestId) {
                    this._setStatus('该分钟暂无国内期货归档数据');
                }
                return false;
            } finally {
                if (requestId === this._frameRequestId) this._setBusy(false);
            }
        }

        async load(productKey, tradeDate, options) {
            if (!this.root || !productKey || !tradeDate) return;
            options = options || {};
            var requestId = ++this._requestId;
            this._frameRequestId += 1;
            this._productKey = productKey;
            this._tradeDate = tradeDate;
            this._axis = null;
            this._minutes = [];
            this._index = 0;
            this._axisBusy = false;
            this._frameBusy = false;
            this.root.hidden = false;
            this._setBusy(true, 'axis');
            this._setStatus('分钟回放轴准备中 · ' + tradeDate);
            var parts = this._parts();
            if (parts) {
                if (parts.coverage) { parts.coverage.hidden = false; parts.coverage.textContent = '本地分钟覆盖 —'; }
            }
            try {
                var params = new URLSearchParams({
                    product_key: productKey, trade_date: tradeDate,
                });
                var axis = await QP.fetchJson(
                    '/api/cn_futures/hot_options/replay/axis?' + params.toString(),
                    {metrics: true});
                if (requestId !== this._requestId) return;
                this._axis = axis || {};
                this._minutes = Array.isArray(axis && axis.available_minutes)
                    ? axis.available_minutes.filter(Boolean) : [];
                var ratioRaw = axis && axis.coverage_ratio;
                var ratio = ratioRaw == null ? NaN : Number(ratioRaw);
                if (parts && parts.coverage) {
                    var gapCount = Number(axis && axis.gap_count || 0);
                    var maxGap = Number(axis && axis.max_gap_minutes || 0);
                    var gapText = gapCount > 0
                        ? ' · ' + gapCount + ' 个采集断点'
                            + (maxGap > 0 ? '（最大间隔 ' + maxGap + ' 分钟）' : '')
                        : '';
                    parts.coverage.textContent = this._minutes.length
                        ? (Number.isFinite(ratio)
                            ? '本地分钟覆盖 ' + Math.round(ratio * 100) + '% · '
                            : '本地分钟归档 · ')
                            + this._minutes.length + ' 个已闭合时点' + gapText
                        : '该交易日没有本地分钟归档';
                }
                this._updateInfoText();
                if (!this._minutes.length) {
                    this._setStatus('该交易日没有国内期货分钟归档');
                    return;
                }
                // 首次打开详情保持最新聚合事实；切换品种时若宿主传入原游标，
                // 只定位到该时点或不晚于它的最近闭合事实，绝不静默跳到最新。
                var preferredSnapshotTime = options.snapshotTime || null;
                var preferredIndex = this._indexForSnapshot(preferredSnapshotTime);
                var preferredWasClamped = preferredIndex >= 0
                    && text(this._minutes[preferredIndex]) !== text(preferredSnapshotTime);
                this._index = preferredIndex >= 0
                    ? preferredIndex : this._minutes.length - 1;
                this._syncPosition();
                if (preferredSnapshotTime) {
                    var frameLoaded = await this._commit(this._index);
                    if (frameLoaded === false) return;
                    if (requestId !== this._requestId) return;
                    var preferredNotice = preferredWasClamped
                        ? ' · 原选择 ' + minuteLabel(preferredSnapshotTime)
                            + ' 无该品种闭合点，已定位到不晚于它的最近点'
                        : '';
                    this._setStatus('分钟回放 · ' + minuteLabel(this._minutes[this._index])
                        + preferredNotice + this._gapNotice(this._index));
                } else {
                    this._setStatus(options.realtime
                        ? '实时行情 · 最新已闭合分钟 ' + minuteLabel(this._minutes[this._index])
                            + ' · 回放轴已就绪'
                        : '历史分钟回放已就绪 · 当前 ' + minuteLabel(this._minutes[this._index]));
                }
            } catch (_) {
                if (requestId === this._requestId) {
                    this._setStatus('分钟回放读取失败 · 本地归档不可用');
                    this._minutes = [];
                }
            } finally {
                if (requestId === this._requestId) this._setBusy(false, 'axis');
            }
        }

        /** 让宿主在用户进入回放后使正在途中的普通详情/轴请求失效。 */
        cancelPending() {
            this._requestId += 1;
            this._frameRequestId += 1;
            this._axisBusy = false;
            this._frameBusy = false;
            this._setBusy(false, 'axis');
            this._setBusy(false, 'frame');
        }

        destroy() {
            this._requestId += 1;
            this._frameRequestId += 1;
            if (!this.root) return;
            this.root.removeEventListener('input', this._onInput);
            this.root.removeEventListener('change', this._onChange);
            this.root.removeEventListener('click', this._onClick);
            this.root.hidden = true;
        }
    }

    return {Controller: Controller, minuteLabel: minuteLabel};
})();
