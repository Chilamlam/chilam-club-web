/**
 * 期权 Tab（P0-自建期权看板）— 薄壳：子 tab 切换 + 数据编排。
 *
 * S3 修复要点（BaseTab 生命周期架空 bug）：
 *   之前 fetchData 只返回 {subtab} 占位、render 是空函数，导致 BaseTab 的 10s
 *   自动轮询（load → fetchData → render）空转不刷新。修复：fetchData 真取数、
 *   render 真渲染（壳只编排取数与交互状态，渲染委托子模块）。
 *
 * 三子 tab：T型报价(opt_quote) / 杠杆排行(opt_leverage) / IV曲线(opt_chart)。
 * 品种切换贯穿三视图（12 underlying：9 ETF + 3 指数）。
 * 数据流：切到某子 tab 才取数（不预取），轮询只刷当前子 tab。
 */
class OptionTab extends BaseTab {
    constructor() {
        super('Option', { refreshInterval: 10000 });
        this._root = null;
        this._uiBound = false;
        this._subtab = 'quote';
        // R3-#5：品种选择从"单 code"改成"标的组 + code"双状态。
        // _underlyingGroup=组 key（Tab 条高亮用，如 'hs300'）；_underlyingCode=具体 ETF/指数 code（取数用）。
        // localStorage 只存 code（向后兼容旧值），初始化时用 groupOfCode 反查出组。
        var initCode = localStorage.getItem('opt-underlying') || '510300';
        this._underlyingCode = initCode;
        this._underlyingGroup = (window.OptData ? OptData.groupOfCode(initCode).key : 'sz50');
        this._lastData = null;  // render 用，fetchData 取回的数据暂存
        this.state = {
            expire: localStorage.getItem('opt-expire') || '',
            columns: JSON.parse(localStorage.getItem('opt-columns') || '["price","pct_change","iv","delta","leverage","vol","oi"]'),
            levScope: localStorage.getItem('opt-levscope') || 'all',
            // S4：chartMetric 废弃（IV 时序只做 IV），字段保留仅为向后兼容旧 localStorage 值
            chartMetric: 'iv',
            chartDays: parseInt(localStorage.getItem('opt-chartdays') || '90'),
            // R6 修复：localStorage 可能存了空数组(用户全不选后保存的)，读取时兜底成默认 3 标的，
            // 避免 fetchData 用空数组取数→后端返回空→显示"无时序数据"。
            chartUnderlyings: (function () {
                var saved = JSON.parse(localStorage.getItem('opt-chartunderlyings') || '[]');
                return (saved && saved.length) ? saved : ['510050', '588000', '000300'];
            })(),
            // S4-R5④：方向过滤（看call/看认沽），默认都看
            chartDir: JSON.parse(localStorage.getItem('opt-chartdir') || '{"call":true,"put":true}'),
        };
    }

    _initOnce() {
        if (this._uiBound) return;
        this._root = document.getElementById('Option-tab');
        if (!this._root) return;
        this._uiBound = true;
        var self = this;
        // 子 tab 切换
        this._root.querySelectorAll('[data-subtab]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                self._subtab = btn.getAttribute('data-subtab');
                self._syncSubTabState();
                self._showPanel();
                self.load(true);  // 切子 tab 立即取数（走 BaseTab 生命周期）
            });
        });
        // 品种选择器（杠杆排行/IV曲线视图仍用下拉；T型报价视图用 Tab 条，由 OptQuote 内部渲染）
        // 下拉切换时同步双状态：code 变 + 组跟着变（杠杆/IV 的 code 可能落在任意组）
        // load(false)：同视图换数据，保持旧内容直到新数据到，不闪（用户 2026-07-14 反馈"别把老的清了"）
        OptData.renderUnderlyingSelect(this._root.querySelector('#opt-underlying-wrap'),
            this._underlyingCode, function (u) {
                self._underlyingCode = u;
                self._underlyingGroup = OptData.groupOfCode(u).key;
                localStorage.setItem('opt-underlying', u);
                self.load(false);
            });
        // 说明弹层「?」（S3）
        if (window.OptHelp) OptHelp.bind(this._root);
        this._showPanel();
    }

    _showPanel() {
        var self = this;
        ['quote', 'leverage', 'chart'].forEach(function (s) {
            var panel = self._root.querySelector('#opt-' + s + '-panel');
            if (!panel) return;
            var visible = s === self._subtab;
            if (panel.style) panel.style.display = visible ? 'block' : 'none';
            panel.hidden = !visible;
            if (panel.setAttribute) panel.setAttribute('aria-hidden', visible ? 'false' : 'true');
        });
        this._syncSubTabState();
        // S4-R3②：全局品种下拉废弃——T型报价有标的 Tab 条、IV曲线有曲线多选器、
        // 杠杆排行默认看全品种(levScope='all')。下拉在所有视图都隐藏。
        var drop = this._root.querySelector('#opt-underlying-wrap');
        if (drop) drop.style.display = 'none';
    }

    _syncSubTabState() {
        var root = this._root;
        if (!root || !root.querySelectorAll) return;
        root.querySelectorAll('[data-subtab]').forEach(function (button) {
            var selected = button.getAttribute('data-subtab') === this._subtab;
            if (button.classList) button.classList.toggle('active', selected);
            if (button.classList) button.classList.remove('on');
            if (button.setAttribute) {
                button.setAttribute('aria-selected', selected ? 'true' : 'false');
                button.setAttribute('tabindex', selected ? '0' : '-1');
            }
        }, this);
    }

    /** S3 修复：fetchData 真取数（之前只返回占位，轮询空转）。
     *  R2: 接全局日期选择器（getTradeDateParam），让看板跟日期联动。 */
    async fetchData() {
        this._initOnce();
        var td = this.getTradeDateParam();
        var result = null;
        try {
            if (this._subtab === 'quote') {
                result = await OptData.fetchQuote(this._underlyingCode, td);
            } else if (this._subtab === 'leverage') {
                var u = (this.state.levScope === 'all') ? null : this._underlyingCode;
                result = await OptData.fetchLeverage(u, td);
            } else if (this._subtab === 'chart') {
                // S4：fetchSeries 去掉 metric（后端只做 IV 近月 ATM，每标的 call/put 双序列）
                // R6 防护：chartUnderlyings 为空（全不选）时不取数，用 _lastData 保持图表+列表不消失
                var chartU = this.state.chartUnderlyings;
                if (chartU && chartU.length) {
                    result = await OptData.fetchSeries(chartU, this.state.chartDays);
                } else if (this._lastData) {
                    result = this._lastData;   // 全不选：沿用上次数据，_renderChart 会按 selected=[] 画 0 根线
                }
            }
        } catch (e) {
            console.error('[OptionTab] fetchData 异常:', e);
        }
        console.log('[OptionTab] fetchData', this._subtab, this._underlyingCode, '(group=' + this._underlyingGroup + ')', 'td=', td,
                    '→ result=', result ? ('expire=' + (result.expire_dates ? result.expire_dates.length : '?') + ' rows=' + (result.rows ? result.rows.length : '?')) : 'null');
        return result;
    }

    /** S3 修复：render 真渲染（之前是空函数）。
     *  R2-修复：data 为 null 时显示明确提示（不再静默白屏）。 */
    render(data) {
        if (!data) {
            console.warn('[OptionTab] render 收到 null，显示加载失败提示');
            var p = this._root && this._root.querySelector('#opt-' + this._subtab + '-panel');
            if (p) p.innerHTML = '<div class="opt-empty">数据加载失败 — 请检查：①是否登录 ②F12 Console 报错 ③日期是否有数据</div>';
            return;
        }
        this._lastData = data;
        var panelId = '#opt-' + this._subtab + '-panel';
        var panel = this._root.querySelector(panelId);
        if (!panel) return;
        // R3-#5：日期移到 toolbar 大标题后（T型报价视图也展示，其它视图 data 有 trade_date 也填）
        var dateEl = this._root.querySelector('#opt-trade-date');
        if (dateEl && data.trade_date) dateEl.textContent = data.trade_date;
        var self = this;
        if (this._subtab === 'quote') {
            OptQuote.render(panel, data, this.state, {
                smileChartKey: this.getChartKey('opt-smile'),
                onReload: function () { self.load(false); },
                // R3-#5：当前选中的标的组 + code，供 OptQuote 渲染 Tab 条高亮 + radio 选中态
                underlyingGroup: this._underlyingGroup,
                underlyingCode: this._underlyingCode,
                // 切标的 Tab（换组）→ 默认选该组第一个 code，双状态一起更新后重取数
                // load(false)：保持旧内容直到新数据到，不闪
                onGroupChange: function (groupKey) {
                    var g = OptData.groupByKey(groupKey);
                    self._underlyingGroup = groupKey;
                    self._underlyingCode = OptData.defaultCodeOfGroup(g);
                    localStorage.setItem('opt-underlying', self._underlyingCode);
                    self.load(false);
                },
                // 切双 ETF radio（同组内换 code，组不变）→ 只更新 code 后重取数
                onCodeChange: function (code) {
                    self._underlyingCode = code;
                    localStorage.setItem('opt-underlying', code);
                    self.load(false);
                },
            });
        } else if (this._subtab === 'leverage') {
            OptLeverage.render(panel, data, this.state);
        } else if (this._subtab === 'chart') {
            // S4：移除 onMetricChange（只做 IV），保留 onDaysChange（1/2/3/6月）+ 加 onUnderlyingsChange（曲线多选）
            OptChart.render(panel, data, this.state, {
                onDaysChange: function (d) {
                    self.state.chartDays = d;
                    localStorage.setItem('opt-chartdays', d);
                    self.load(false);
                },
                // R2-③：曲线多选器——用户勾选标的后更新 chartUnderlyings
                // R6 修复：全不选(空数组)时不走 load（后端会返回空 dates→前端清屏显"无数据"），
                // 改为保留上次数据重渲染（图显 0 根线，列表还在，用户可重新勾）。
                onUnderlyingsChange: function (underlyings) {
                    self.state.chartUnderlyings = underlyings;
                    localStorage.setItem('opt-chartunderlyings', JSON.stringify(underlyings));
                    if (underlyings.length === 0) {
                        if (self._lastData) self.render(self._lastData);
                    } else {
                        self.load(false);
                    }
                },
                // R5-④：方向过滤（看call/看认沽）——纯前端重渲染（数据不变，只换显哪方向）
                onDirChange: function (dir) {
                    self.state.chartDir = dir;
                    localStorage.setItem('opt-chartdir', JSON.stringify(dir));
                    // 用上次数据重渲染（OptChart.render 内部会重建 chart）
                    if (self._lastData) self.render(self._lastData);
                },
                chartKey: this.getChartKey('opt-series'),
            });
        }
    }

    destroy() { super.destroy(); }
}

if (typeof window !== 'undefined') {
    window.OptionTab = OptionTab;
}
