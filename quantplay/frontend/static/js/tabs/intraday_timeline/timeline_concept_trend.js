/**
 * A股盯盘「成分股」表下方的日内题材强度图（2026-10-14 用户定，原在左栏「概念列表&走势」小 Tab，2026-11-04 那个小 Tab 删掉后挪到右栏成分股下方；
 * 旁边的日内主力流入图 2026-11-05 用户定删掉），图标题写着画的是哪个概念。
 * 没选概念时和整体情绪页「日内图」的同名图一样；选了概念只画这一个题材，只跟成分股表列的概念走（中栏概念、泳道、卡片区的一行），表格里点概念开弹窗不动它。
 * 选中的东西对不上单个开盘啦概念时整块藏起来（2026-11-06 用户：主线题材的核心股表下面不要这张图；原来退回画全市场前排题材，
 * 点只有题材库的统一概念、没对上概念的事件时，用户看到的是全市场多条曲线，以为是这个概念的），宿主调 setHidden。
 * 2026-12-02 起主线题材按名字对上同名开盘啦概念、和点概念是同一张成分股表，图画这个概念；对不上的（消费、名称玄学等）照旧藏起来。
 * 数据取 /api/intraday_timeline/concept_trend；轻量演练时带上演练所在分钟，后端截到那一分钟。
 * 只在左栏停在「成分股」、且本大 Tab 在前台时取数；当前交易日盘中每分钟重取一次（题材分钟数据 5 分钟一个点）。
 * 重新露出来按 S3 规则 2：距上次成功取数不到 30 秒（min(周期 60 秒, 30 秒)）直接显示、按「上次 + 60 秒」接着取，
 * 超过、失败或换了交易日 / 概念 / 演练分钟立即取（公共判断 utils/qp_panel_freshness.js）。
 */
window.IntradayTimelineConceptTrend = (function () {
    'use strict';

    var LIVE_MS = 60000;
    var CHARTS = [
        {name: 'strength', id: 'itlCtrendStrengthChart'},
    ];

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
        });
    }

    class TrendPanel {
        /** panel：.itl-ctrend（模板里已有两个图格）。 */
        constructor(panel) {
            this.panel = panel;
            this.tradeDate = null;
            this.live = false;
            this.asOf = null;
            this.concept = null;      // {code, name}；null = 没选概念，同整体情绪页
            this.active = false;
            this.hidden = false;      // 选中的东西没有单个开盘啦概念可画：整块藏起来、不取数
            this.loadedKey = null;
            this.seq = 0;
            this.fresh = window.QPPanelFreshness.create({periodMs: LIVE_MS, marketHours: 'cn', identity: () => this._key()});
        }

        /** 跟顶部交易日走；live 为真时（当前交易日盘中）显示期间每分钟重取；asOf 为轻量演练所在分钟（不在演练时为空）。 */
        follow(tradeDate, live, asOf) {
            this.tradeDate = tradeDate;
            this.live = !!live;
            this.asOf = asOf || null;
            this._maybeLoad();
            this._arm();
        }

        setActive(on) {
            if (!!on === this.active) return;
            this.active = !!on;
            this._maybeLoad();
            this._arm();
        }

        /** 藏起整块（选中的是主线题材、只有题材库的题材等，没有单个开盘啦概念可画）；露出来时按需补取。 */
        setHidden(on) {
            on = !!on;
            if (on === this.hidden) return;
            this.hidden = on;
            this.panel.hidden = on;
            this._maybeLoad();
            this._arm();
        }

        /** 选中的概念变了：null 回到整体。 */
        setConcept(concept) {
            this.concept = concept && concept.code ? {code: String(concept.code), name: concept.name} : null;
            this._maybeLoad();
        }

        destroy() {
            this.seq += 1;
            this.fresh.disarm();
            CHARTS.forEach(function (c) { if (window.ChartManager) window.ChartManager.destroyChart(c.id); });
        }

        _key() {
            return [this.tradeDate, this.concept ? this.concept.code : '', this.asOf || ''].join('|');
        }

        /** 没画过这个（交易日、概念、演练分钟）立即取；跟实时时是否过了门槛由 _arm 判断。 */
        _on() { return this.active && !this.hidden; }

        _maybeLoad() {
            if (!this._on() || !this.tradeDate) return;
            if (this.loadedKey !== this._key()) this._load();
        }

        _arm() {
            if (this._on() && this.live) this.fresh.arm(() => this._load());
            else this.fresh.disarm();
        }

        _url() {
            var q = 'trade_date=' + encodeURIComponent(this.tradeDate);
            if (this.concept) q += '&concept=' + encodeURIComponent(this.concept.code) + '&name=' + encodeURIComponent(this.concept.name || '');
            if (this.asOf) q += '&as_of=' + encodeURIComponent(this.asOf);
            return '/api/intraday_timeline/concept_trend?' + q;
        }

        async _load() {
            if (!this._on() || !this.tradeDate) return;
            var seq = ++this.seq;
            var key = this._key();
            var token = this.fresh.begin();
            var data = null;
            var failed = '';
            try {
                var res = await window.QP.fetchJson(this._url(), {raw: true});
                data = res && res.success ? res.data : null;
                if (!data) failed = (res && res.message) || '取不到走势数据';
            } catch (error) {
                failed = '取走势失败：' + (error && error.message || error);
            }
            this.fresh.done(token, !!data && this._on());
            if (seq !== this.seq || !this._on()) return;
            if (!data && this.loadedKey === key) return;   // 定时重取失败时保留上一次的图
            this.loadedKey = key;
            CHARTS.forEach((c) => {
                var cell = this.panel.querySelector('[data-itl-ctrend-chart="' + c.name + '"]');
                if (!cell) return;
                var option = data && data[c.name];
                if (option) {
                    if (cell.querySelector('.itl-ctrend__empty')) cell.innerHTML = '';
                    // 公共折叠开关只在第一次画时按图标题建、之后不改，换了概念时标题会停在旧概念（收起着最明显，11-05）：
                    // 重画前去掉旧开关，让它按这一次的标题重建；收起与否按本机记着的照旧
                    var oldToggle = cell.querySelector('.chart-toggle-btn');
                    if (oldToggle) oldToggle.remove();
                    window.TabChartRenderer.renderBarChart(c.id, cell, option, c.id);
                } else {
                    if (window.ChartManager) window.ChartManager.destroyChart(c.id);
                    var why = failed || (data && data.empty_reason) || '这一天还没有题材分钟数据';
                    cell.innerHTML = '<div class="itl-ctrend__empty">' + esc(why) + '</div>';
                }
            });
        }
    }

    return {TrendPanel: TrendPanel};
})();
