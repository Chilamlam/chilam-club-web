/**
 * DateSlider Widget - 日期选择滑动条组件
 * 可选值来自传入的日期数组，通过滑动选择日期
 *
 * 使用方式：
 * 1. 在HTML中使用Jinja2宏：
 *    {% from 'widgets/date_slider.html' import date_slider %}
 *    {{ date_slider('abn-date-slider', date_options, '2026-02-07') }}
 *
 * 2. 在JS中初始化：
 *    const dateSlider = new DateSlider('abn-date-slider', {
 *        storageKey: 'abn-date-slider',
 *        onChange: (date) => { ... }
 *    });
 */

class DateSlider {
    /**
     * 初始化 DateSlider
     * @param {string} inputId - range input 的 ID
     * @param {object} options - 配置选项
     *   - {string} storageKey - 本地存储键名（用于持久化状态）
     *   - {function} onChange - 值改变时的回调函数，参数: (date)
     *   - {string} defaultValue - 默认日期（如果本地存储没有值时使用）
     */
    constructor(inputId, options = {}) {
        this.inputId = inputId;
        this.storageKey = options.storageKey || `date-slider-${inputId}`;
        this.onChange = options.onChange || null;
        this.defaultValue = options.defaultValue || null;
        this.latestLabel = options.latestLabel || null;
        // 登录系统 V1：游客拦截钩子。签名 guard(date, {isRealtime}) → 返回 {blocked, message} 即拦截。
        this.guard = options.guard || null;
        this._lastValidIdx = 0;

        this.input = document.getElementById(inputId);
        if (!this.input) {
            console.error(`DateSlider: 找不到元素 #${inputId}`);
            return;
        }

        this.container = document.getElementById(`${inputId}-container`);
        this.valueEl = document.getElementById(`${inputId}-value`);
        this.rtBtn = document.getElementById(`${inputId}-rt`);
        this.prevBtn = document.getElementById(`${inputId}-prev`);
        this.nextBtn = document.getElementById(`${inputId}-next`);
        if (this.rtBtn && this.latestLabel) this.rtBtn.textContent = this.latestLabel;
        if (!this.container || !this.valueEl) {
            console.warn(`DateSlider: 缺少容器或日期显示元素`);
        }

        // 解析日期数组
        const optionsStr = this.container?.getAttribute('data-date-options');
        this.dateOptions = [];
        try {
            if (optionsStr) {
                this.dateOptions = JSON.parse(optionsStr);
            }
        } catch (e) {
            console.warn('DateSlider: 解析日期数组失败', e);
        }

        // fisheye：用鱼眼刻度轴（近期更宽、选中日前后各 3 天写日期与星期，悬停在轴上方显示日期、点了才展开）代替原生滑块的外观；
        // 隐藏的 range input 仍是选中状态的唯一真相，见 date_fisheye_axis.js。
        this.axis = null;
        if (options.fisheye && typeof window !== 'undefined' && window.DateFisheyeAxis && this.input.parentElement) {
            this.input.hidden = true;
            // 同一条滑块被重复构造时（如日期并发加载两次）先撤掉旧轴，轨道上只留一条
            this.input.parentElement.querySelectorAll(':scope > .dfa').forEach((el) => el.remove());
            this.axis = new window.DateFisheyeAxis(this.input.parentElement, {
                onPreview: (idx) => this._previewIndex(idx),
                onCommit: (idx) => this._commitIndex(idx),
            });
        }

        this._init();
    }

    _init() {
        // 从本地存储恢复状态
        const savedDate = localStorage.getItem(this.storageKey);
        if (savedDate !== null && this.dateOptions.includes(savedDate)) {
            const idx = this.dateOptions.indexOf(savedDate);
            this.input.value = idx;
        } else if (this.defaultValue && this.dateOptions.includes(this.defaultValue)) {
            const idx = this.dateOptions.indexOf(this.defaultValue);
            this.input.value = idx;
        }

        this._updateValue();
        this._updateTrackFill();
        this._updateButtons();
        this._lastValidIdx = parseInt(this.input.value, 10) || 0;

        // 绑定事件：input 仅更新 UI，change（鼠标松手）才触发刷新，避免拖拽过程中频繁请求
        this.input.addEventListener('input', () => this._updateUI());
        this.input.addEventListener('change', () => {
            const targetIdx = parseInt(this.input.value, 10);
            // 游客拖过可见范围 → toast 并吸附回上一个有效位置，不发请求
            if (this._guardBlocked(targetIdx)) {
                this.input.value = this._lastValidIdx;
                this._updateUI();
                return;
            }
            this._lastValidIdx = targetIdx;
            this._updateUI();
            this._triggerOnChange();
        });
        if (this.rtBtn) {
            this.rtBtn.addEventListener('click', () => this._goRealtime());
        }
        if (this.prevBtn) {
            this.prevBtn.addEventListener('click', () => this._goPrev());
        }
        if (this.nextBtn) {
            this.nextBtn.addEventListener('click', () => this._goNext());
        }
    }

    /**
     * 登录系统 V1：游客拦截判断。命中即 toast 提示并返回 true（调用方应中止本次跳转）。
     * @param {number} targetIdx - 目标索引
     * @returns {boolean} 是否被拦截
     */
    _guardBlocked(targetIdx) {
        if (!this.guard) return false;
        const date = this.dateOptions[targetIdx];
        let verdict = null;
        try {
            verdict = this.guard(date, { isRealtime: date === '实时' });
        } catch (e) {
            verdict = null;
        }
        if (verdict && verdict.blocked) {
            if (typeof window !== 'undefined' && window.showQpToast) {
                window.showQpToast(verdict.message || '该内容仅供小圈会员使用');
            }
            return true;
        }
        return false;
    }

    _goRealtime() {
        const max = parseInt(this.input.max, 10);
        const current = parseInt(this.input.value, 10);
        if (max >= 0 && current !== max) {
            if (this._guardBlocked(max)) return;
            this.input.value = max;
            this._lastValidIdx = max;
            this._updateUI();
            this._triggerOnChange();
        }
    }

    /** 供页面外部的“实时/实盘”按钮复用同一套日期状态。 */
    goRealtime() {
        this._goRealtime();
    }

    _goPrev() {
        const idx = parseInt(this.input.value, 10);
        if (idx > 0) {
            if (this._guardBlocked(idx - 1)) return;
            this.input.value = idx - 1;
            this._lastValidIdx = idx - 1;
            this._updateUI();
            this._triggerOnChange();
        }
    }

    _goNext() {
        const idx = parseInt(this.input.value, 10);
        const max = parseInt(this.input.max, 10);
        if (idx < max) {
            if (this._guardBlocked(idx + 1)) return;
            this.input.value = idx + 1;
            this._lastValidIdx = idx + 1;
            this._updateUI();
            this._triggerOnChange();
        }
    }

    _updateButtons() {
        if (!this.prevBtn || !this.nextBtn) return;
        const idx = parseInt(this.input.value, 10);
        const max = parseInt(this.input.max, 10);
        this.prevBtn.disabled = idx <= 0;
        this.nextBtn.disabled = idx >= max;
    }

    _updateUI() {
        this._updateValue();
        this._updateTrackFill();
        this._updateButtons();
        const date = this.getValue();
        if (date) {
            this._saveState(date);
        }
    }

    _triggerOnChange() {
        const date = this.getValue();
        if (date && this.onChange) {
            this.onChange(date);
        }
    }

    _updateValue() {
        if (!this.valueEl || !this.input) return;
        const date = this.getValue();
        this.valueEl.textContent = date || '--';
    }

    _updateTrackFill() {
        if (!this.input) return;
        const min = Number(this.input.min);
        const max = Number(this.input.max);
        const percent = max > min ? ((Number(this.input.value) - min) / (max - min)) * 100 : 100;
        this.input.style.setProperty('--track-fill-percent', `${percent}%`);
        if (this.axis) this.axis.setData(this.dateOptions, parseInt(this.input.value, 10) || 0);
    }

    /** 鱼眼轴拖动中：日期文字先跟着变，松手才刷新；idx 为 null 表示取消，恢复选中日期。 */
    _previewIndex(idx) {
        if (!this.valueEl) return;
        const date = idx === null ? this.getValue() : this.dateOptions[idx];
        this.valueEl.textContent = date || '--';
    }

    /** 鱼眼轴点选、松手或方向键：与原生滑块松手同一套游客拦截与回调。 */
    _commitIndex(targetIdx) {
        const max = this.dateOptions.length - 1;
        const current = parseInt(this.input.value, 10);
        if (!(targetIdx >= 0 && targetIdx <= max) || targetIdx === current || this._guardBlocked(targetIdx)) {
            this._updateValue();
            return;
        }
        this.input.value = targetIdx;
        this._lastValidIdx = targetIdx;
        this._updateUI();
        this._triggerOnChange();
    }

    _saveState(date) {
        try {
            localStorage.setItem(this.storageKey, date);
        } catch (e) {
            console.warn(`DateSlider: 无法保存状态到localStorage: ${e}`);
        }
    }

    /**
     * 获取当前选中的日期
     * @returns {string|null}
     */
    getValue() {
        if (!this.input || this.dateOptions.length === 0) return null;
        const idx = parseInt(this.input.value, 10);
        return this.dateOptions[idx] || null;
    }

    /**
     * 设置选中的日期
     * @param {string} date - 日期字符串
     * @param {boolean} triggerChange - 是否触发 change 回调
     */
    setValue(date, triggerChange = true) {
        if (!this.dateOptions.includes(date)) return;
        const idx = this.dateOptions.indexOf(date);
        this.input.value = idx;
        this._updateValue();
        this._updateTrackFill();
        this._updateButtons();
        this._saveState(date);
        if (triggerChange && this.onChange) {
            this.onChange(date);
        }
    }

    /**
     * 设置日期选项数组（动态更新）
     * @param {string[]} dates - 日期数组
     */
    setDateOptions(dates) {
        this.dateOptions = dates || [];
        if (this.container) {
            this.container.setAttribute('data-date-options', JSON.stringify(this.dateOptions));
        }
        this.input.min = 0;
        this.input.max = Math.max(0, this.dateOptions.length - 1);
        this.input.disabled = this.dateOptions.length < 2;
        if (this.dateOptions.length > 0 && parseInt(this.input.value, 10) >= this.dateOptions.length) {
            this.input.value = this.dateOptions.length - 1;
        }
        if (this.dateOptions.length === 0) this.input.value = 0;
        this._lastValidIdx = parseInt(this.input.value, 10) || 0;
        this._updateValue();
        this._updateTrackFill();
        this._updateButtons();
    }

    static injectStyles() {
        const styleId = 'date-slider-widget-style';
        if (document.getElementById(styleId)) return;

        const style = document.createElement('style');
        style.id = styleId;
        style.textContent = `
            .date-slider-widget {
                display: flex;
                align-items: center;
                gap: 12px;
                flex: 1;
                min-width: 0;
            }

            .date-slider-value {
                font-size: 18px;
                font-weight: 600;
                color: var(--qp-accent, #ff6b35);
                min-width: 90px;
                flex-shrink: 0;
                white-space: nowrap;
            }

            .date-slider-track-wrap {
                flex: 1;
                min-width: 100px;
                display: flex;
                align-items: center;
            }

            .date-slider-input {
                -webkit-appearance: none;
                appearance: none;
                width: 100%;
                height: 6px;
                background: #e9ecef;
                border-radius: 3px;
                outline: none;
            }

            .date-slider-input::-webkit-slider-thumb {
                -webkit-appearance: none;
                appearance: none;
                width: 26px;
                height: 26px;
                border-radius: 50%;
                background: var(--qp-accent, #ff6b35);
                border: 2px solid #fff;
                cursor: pointer;
                box-shadow: 0 1px 3px rgba(0,0,0,0.15);
            }

            .date-slider-input::-moz-range-thumb {
                width: 26px;
                height: 26px;
                border-radius: 50%;
                background: var(--qp-accent, #ff6b35);
                border: 2px solid #fff;
                cursor: pointer;
                box-shadow: 0 1px 3px rgba(0,0,0,0.15);
            }

            .date-slider-btns {
                display: flex;
                gap: 6px;
            }

            .date-slider-btn {
                padding: 6px 14px;
                font-size: 16px;
                border: 1px solid #e9ecef;
                border-radius: 6px;
                background: #fff;
                color: #333;
                cursor: pointer;
                transition: all 0.2s;
            }

            .date-slider-btn:hover:not(:disabled) {
                background: var(--qp-accent, #ff6b35);
                color: #fff;
                border-color: var(--qp-accent, #ff6b35);
            }

            .date-slider-btn:disabled {
                opacity: 0.5;
                cursor: not-allowed;
            }
        `;
        document.head.appendChild(style);
    }
}

if (typeof window !== 'undefined') {
    window.DateSlider = DateSlider;
}
