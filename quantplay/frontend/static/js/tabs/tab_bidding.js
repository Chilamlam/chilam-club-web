/**
 * 竞价异动Tab
 * 刷新间隔：竞价窗口（北京时间交易日 09:15–09:35）5 秒，其他时间 30 秒（2026-10-31 用户认可，
 * P0-QuantPlay网站性能与VPS接入 S1 第 2 条）。时段判断走 utils/qp_refresh_policy.js 的市场时钟。
 * S6 改造后：三表（封单多日+合并榜+异动）全部委托 BiddingV2Panel（C 形态 JSON 自渲染）。
 * 老 /api/bid_content 取数与老竞价异动 HTML 直塞已删（2026-07-10 走查Q7-1：老 key 已停写）。
 */

class BiddingTab extends BaseTab {
    constructor() {
        super('bidding', {
            refreshInterval: 5000, // 竞价窗口内 5 秒（驱动 V2 面板轮询）；窗口外见 getRefreshInterval
            marketHours: 'cn',     // 休市（午休、收盘后、周末）放慢到至少 60 秒（2026-11-28 全站排查补，此前全天 30 秒）
        });
    }

    /** 竞价窗口内用 refreshInterval（默认 5 秒，Debug 下拉可改），其他时间 30 秒；09:15 前的等待不越过 09:15。 */
    getRefreshInterval() {
        const inWindow = this.refreshInterval;
        const outWindow = Math.max(inWindow || 0, BiddingTab.OFF_WINDOW_INTERVAL_MS);
        const policy = typeof window !== 'undefined' ? window.QPRefreshPolicy : null;
        if (!policy) return inWindow;
        return policy.auctionAwareInterval(inWindow, outWindow);
    }

    async fetchData() {
        // 本 tab 无自有 API：数据由 BiddingV2Panel 各自独立 fetch（/api/bid_merged 等）
        return {};
    }

    render(data) {
        const ctx = { getTradeDate: () => this.getTradeDateParam() };
        // 先同步下方小 Tab 的可见性，再让 V2 面板按可见容器取数。
        if (window.BiddingRankTabs) {
            window.BiddingRankTabs.render(ctx);
        }
        // V2 三表委托 BiddingV2Panel（封单多日+合并榜+异动，C 形态 JSON 自渲染）
        if (window.BiddingV2Panel) {
            window.BiddingV2Panel.render(ctx);
        }
        if (window.BidSealGrowthPanel) {
            window.BidSealGrowthPanel.render(ctx);
        }
    }

    destroy() {
        if (window.BiddingRankTabs) window.BiddingRankTabs.destroy();
        if (window.BidSealGrowthPanel) window.BidSealGrowthPanel.destroy();
        if (window.BiddingV2Panel) window.BiddingV2Panel.destroy();
        super.destroy();
    }
}

// 竞价窗口外的刷新周期
BiddingTab.OFF_WINDOW_INTERVAL_MS = 30000;

// 导出到全局作用域
if (typeof window !== 'undefined') {
    window.BiddingTab = BiddingTab;
}
