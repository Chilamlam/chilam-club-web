/**
 * QuantPlay 前端 Tab 方法兜底 (shim_tabmethod.js)
 * 有些 Tab 的内部方法（如 IntradayTimeline 的 _drillAway、_live 系列、_zt 系列等）定义在
 * 的子模块里，导致调用时 "xxx is not a function" 抛未捕获异常、崩掉定时器/切Tab。
 * 本层在 BaseTab 子类加载后，给这些已知高危类补一批空方法（no-op / 返回 undefined），
 * 让调用不崩；真正渲染仍由 clone_guard 的占位层兜底。
 * 必须最后加载（在所有 Tab 类定义之后）。
 */
(function () {
  'use strict';
  var MISSING_METHODS = [
    // IntradayTimeline 演练/直播/涨停子系统
    '_drillAway', '_drillBack', '_drillSayCard', '_drillTo', '_enterDrill', '_exitDrill',
    '_isLiveDrill', '_livePause', '_liveRelease', '_liveResume', '_liveSeek', '_liveStart',
    '_liveStop', '_paintDrillEntry', '_consumeStore', '_usesStore', '_wantsStore',
    '_onStore', '_offStore', '_offBell', '_offMoodRef',
    '_ztDestroy', '_ztInit', '_ztPick', '_ztSync',
  ];

  function patch(cls, names) {
    if (typeof cls !== 'function' || !cls.prototype) return;
    names.forEach(function (m) {
      if (typeof cls.prototype[m] !== 'function') {
        cls.prototype[m] = function () { return undefined; };
      }
    });
  }

  function applyAll() {
    var classes = [
      'IntradayTimelineTab', 'IndexOptionTab', 'AiReviewTab', 'SentimentTab',
      'BiddingTab', 'AbnScenarioV2Tab', 'LadderTab', 'DragonMapTab', 'LhbTab',
      'ConceptMiningTab', 'OpinionTab', 'CnThemeTrackerTab', 'UsTop30Tab',
      'UsAiReviewTab', 'CnFuturesTab', 'OptionTab',
    ];
    classes.forEach(function (name) {
      var cls = window[name];
      if (typeof cls === 'function') patch(cls, MISSING_METHODS);
    });
    // 对依赖过重、缺模板节点多的 Tab（intraday/index_option），给真实 render 包静默兜底：
    // 它们最终由 clone_guard 占位层渲染真实数据；真实 render 缺节点抛错时静默，不污染控制台/不崩轮询。
    ['IntradayTimelineTab', 'IndexOptionTab'].forEach(function (name) {
      var cls = window[name];
      if (typeof cls !== 'function' || !cls.prototype) return;
      if (cls.prototype._renderWrapped) return;
      var orig = cls.prototype.render;
      if (typeof orig !== 'function') return;
      cls.prototype.render = function () {
        try { return orig.apply(this, arguments); }
        catch (e) { if (window.debugLog) window.debugLog('[' + name + '] render 缺节点静默:', e.message); }
      };
      cls.prototype._renderWrapped = true;
    });
  }

  // 等所有 Tab 类注册完（脚本顺序：clone_guard 之后；这里再延迟到 load 后）
  applyAll();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', applyAll, { once: true });
  }
  setTimeout(applyAll, 500);
  setTimeout(applyAll, 1500);
  setTimeout(applyAll, 3000);

  if (window.debugLog) window.debugLog('shim_tabmethod 已加载（Tab 缺失方法兜底）');
})();
