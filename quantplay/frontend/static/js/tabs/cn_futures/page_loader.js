/** 国内期货主表加载：同日期合并，切日期取消，只有当前请求拥有页面。 */
window.CnFuturesPageLoader = class {
    constructor(tab) {
        this.tab = tab;
        this.pending = null;
        this.destroyed = false;
    }

    load(showLoadingState) {
        if (this.destroyed) return Promise.resolve(false);
        var key = this.tab.tradeDate;
        if (this.pending && this.pending.key === key) return this.pending.promise;
        this.cancel();
        var request = {key: key, controller: new AbortController()};
        this.pending = request;
        request.promise = this._run(request, showLoadingState);
        return request.promise;
    }

    ensureDates() {
        if (this.tab._datesLoaded) return Promise.resolve();
        if (!this.datesPromise) {
            this.datesPromise = this.tab._loadDates().finally(() => {
                this.datesPromise = null;
            });
        }
        return this.datesPromise;
    }

    async _run(request, showLoadingState) {
        var tab = this.tab;
        var status = document.getElementById('cn-futures-hot-options-status');
        var root = document.getElementById('CnFutures-tab');
        var host = document.getElementById('cn-futures-hot-options-table-host');
        var refreshingCurrent = this.renderedKey === request.key && host && !host.hidden;
        if (!refreshingCurrent && tab._panel) {
            if (tab._panel.infoButton) tab._panel.infoButton.disabled = true;
            if (tab._panel.infoDialog && tab._panel.infoDialog.open) tab._panel.infoDialog.close();
        }
        if (root) root.setAttribute('aria-busy', 'true');
        // 同日期轮询保留旧说明，等新数据就绪后直接替换，避免每十秒闪一次加载文字。
        if (status && !refreshingCurrent) status.textContent = '正在读取 ' + request.key + '…';
        if (showLoadingState === true) tab.showLoading();
        // 已显示的同日期详情独立刷新，不等待主表成功；切日仍先确定新主表品种。
        var refreshDetail = tab._panel && tab._panel.selectedProductKey
            && tab._publishedDetailLoader && tab._publishedDetailLoader.identity ===
                request.key + ':' + tab._panel.selectedProductKey;
        if (refreshDetail && !tab._replayPinned) tab._loadDetail(tab._panel.selectedProductKey);
        try {
            request.stage = 'fetch';
            var payload = await tab.fetchData(request.controller.signal);
            if (this.pending !== request) return false;
            if (QP.NOT_MODIFIED && payload === QP.NOT_MODIFIED) {
                // 在途期间用户可能切换 Top N；恢复面板最新状态，不回写旧行数。
                var nextStatus = tab._panel.displayStatus || this.lastStatus || '数据未变化';
                if (status && status.textContent !== nextStatus) status.textContent = nextStatus;
                if (!refreshDetail && !tab._replayPinned && tab._panel.selectedProductKey) {
                    tab._loadDetail(tab._panel.selectedProductKey);
                }
            } else {
                request.stage = 'render';
                tab.render(payload, {detailStarted: refreshDetail});
                this.renderedKey = tab.tradeDate;
                this.lastStatus = status && status.textContent;
            }
            if (host) host.hidden = false;
            if (tab._panel.infoButton) tab._panel.infoButton.disabled = false;
            request.stage = 'status';
            if (typeof updateLastUpdateTime === 'function') updateLastUpdateTime();
            if (typeof showRefreshStatus === 'function') showRefreshStatus('success', '刷新成功');
            this.lastError = null;
            return true;
        } catch (error) {
            if (this.pending !== request || error.name === 'AbortError') return false;
            if (error.guestLimited) {
                if (status) status.textContent = '当前账号无法查看所选数据';
                return false;
            }
            this.lastError = {tradeDate: request.key, stage: request.stage, message: error.message};
            if (status) status.textContent = request.stage === 'render'
                ? '数据已读取，表格显示失败，请刷新页面'
                : request.stage === 'status' ? '表格已显示，刷新状态更新失败'
                : '数据读取失败，请重新选择日期或刷新';
            console.error('国内期货数据读取失败:', error);
            if (typeof showRefreshStatus === 'function') showRefreshStatus('error', '刷新失败');
            return false;
        } finally {
            if (this.pending === request) {
                this.pending = null;
                if (root) root.setAttribute('aria-busy', 'false');
                tab.hideLoading();
            }
        }
    }

    cancel() {
        if (this.pending) this.pending.controller.abort();
        this.pending = null;
    }

    destroy() {
        this.destroyed = true;
        this.cancel();
    }
};
