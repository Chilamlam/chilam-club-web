/**
 * 图表管理器 - 统一管理所有ECharts图表实例
 * 提供图表的创建、销毁、自动resize等功能
 */

// 使用全局的调试函数（由env_config.js提供）
// 确保env_config.js已加载
if (typeof window.debugLog === 'undefined' || typeof window.debugError === 'undefined') {
    console.warn('env_config.js未加载，调试功能可能不可用');
}

/**
 * 图表管理器
 * 统一管理所有图表实例，避免重复创建，自动处理resize
 */
let ChartManager = {
    charts: new Map(),

    /**
     * 创建图表实例
     * @param {string} chartId - 图表容器元素的ID
     * @param {object} option - ECharts配置选项
     * @returns {object|null} - 返回图表实例，失败返回null
     */
    createChart(chartId, option) {
        const chartContainer = document.getElementById(chartId);
        if (!chartContainer) {
            if (typeof window.debugError === 'function') {
                window.debugError(`图表容器不存在: ${chartId}`);
            }
            return null;
        }

        return this.createChartByElement(chartId, chartContainer, option);
    },

    /**
     * 使用指定元素创建图表实例（实例key与DOM id可分离）
     * @param {string} chartKey - 图表实例key（Map中的唯一键）
     * @param {HTMLElement} chartContainer - 图表容器元素
     * @param {object} option - ECharts配置选项
     * @returns {object|null} - 返回图表实例，失败返回null
     */
    createChartByElement(chartKey, chartContainer, option) {
        if (!chartContainer) {
            if (typeof window.debugError === 'function') {
                window.debugError(`图表容器不存在: ${chartKey}`);
            }
            return null;
        }

        // 销毁已存在的图表实例
        this.destroyChart(chartKey);

        // 检查ECharts是否已加载
        if (typeof echarts === 'undefined') {
            if (typeof window.debugError === 'function') {
                window.debugError('ECharts库未加载');
            }
            return null;
        }

        // 初始化图表
        const chart = echarts.init(chartContainer);
        chart.setOption(option);

        // 存储图表实例
        this.charts.set(chartKey, chart);

        // 设置ResizeObserver监听容器尺寸变化
        this.setupResizeObserver(chartKey, chartContainer, chart);

        if (typeof window.debugLog === 'function') {
            window.debugLog(`图表 ${chartKey} 创建成功`);
        }
        return chart;
    },

    /** 同一DOM原位替换option；DOM更换或实例已销毁时才重新创建。 */
    updateChartByElement(chartKey, chartContainer, option) {
        const chart = this.charts.get(chartKey);
        if (chart && chart.getDom() === chartContainer && !chart.isDisposed()) {
            this.updateChart(chartKey, option, {notMerge: true, lazyUpdate: false});
            return chart;
        }
        return this.createChartByElement(chartKey, chartContainer, option);
    },

    /**
     * 销毁图表实例
     * @param {string} chartKey - 图表key
     */
    destroyChart(chartKey) {
        const chart = this.charts.get(chartKey);
        if (chart) {
            // 清理ResizeObserver
            if (chart._resizeObserver) {
                chart._resizeObserver.disconnect();
                chart._resizeObserver = null;
            }
            // 清理resize事件监听
            if (chart._resizeHandler) {
                window.removeEventListener('resize', chart._resizeHandler);
                chart._resizeHandler = null;
            }
            // 销毁图表实例
            chart.dispose();
            this.charts.delete(chartKey);
            if (typeof window.debugLog === 'function') {
                window.debugLog(`图表 ${chartKey} 已销毁`);
            }
        }
    },

    /**
     * 设置ResizeObserver监听容器尺寸变化
     * @param {string} chartKey - 图表key
     * @param {HTMLElement} container - 容器元素
     * @param {object} chart - 图表实例
     */
    setupResizeObserver(chartKey, container, chart) {
        if (window.ResizeObserver) {
            const resizeObserver = new ResizeObserver(entries => {
                for (let entry of entries) {
                    const {width, height} = entry.contentRect;
                    if (width > 0 && height > 0) {
                        if (typeof window.debugLog === 'function') {
                            window.debugLog(`容器 ${chartKey} 尺寸变化: ${width}x${height}`);
                        }
                        chart.resize();
                    }
                }
            });
            resizeObserver.observe(container);

            // 存储observer以便后续清理
            chart._resizeObserver = resizeObserver;
        } else {
            // 降级方案：监听window resize
            const resizeHandler = () => chart.resize();
            window.addEventListener('resize', resizeHandler);
            chart._resizeHandler = resizeHandler;
        }
    },

    /**
     * 清理所有图表
     */
    destroyAll() {
        this.charts.forEach((chart, chartId) => {
            // 清理ResizeObserver
            if (chart._resizeObserver) {
                chart._resizeObserver.disconnect();
            }
            // 清理resize事件监听
            if (chart._resizeHandler) {
                window.removeEventListener('resize', chart._resizeHandler);
            }
            this.destroyChart(chartId);
        });
    },

    /**
     * 更新图表配置（优化更新，避免闪烁）
     * @param {string} chartKey - 图表key
     * @param {object} option - 新的配置选项
     * @param {object} updateConfig - 更新配置 { notMerge: false, lazyUpdate: true, silent: true }
     */
    updateChart(chartKey, option, updateConfig = {}) {
        const chart = this.charts.get(chartKey);
        if (!chart) {
            if (typeof window.debugError === 'function') {
                window.debugError(`图表实例不存在: ${chartKey}`);
            }
            return false;
        }

        const config = {
            notMerge: true,   // 完全替换图表配置，避免markPoint等装饰元素累积
            lazyUpdate: true, // 延迟更新以提高性能
            silent: true,     // 静默更新，不触发事件
            ...updateConfig
        };

        chart.setOption(option, config);
        if (typeof window.debugLog === 'function') {
            window.debugLog(`图表 ${chartKey} 已更新`);
        }
        return true;
    },

    /**
     * 获取图表实例
     * @param {string} chartKey - 图表key
     * @returns {object|null} - 图表实例或null
     */
    getChart(chartKey) {
        return this.charts.get(chartKey) || null;
    },

    /**
     * 检查图表是否存在
     * @param {string} chartKey - 图表key
     * @returns {boolean} - 是否存在
     */
    hasChart(chartKey) {
        return this.charts.has(chartKey);
    }
};

// 导出到全局作用域
if (typeof window !== 'undefined') {
    window.ChartManager = ChartManager;
}
