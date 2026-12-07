/**
 * QuantPlay 前端表格组件 (shim_tables.js)
 * =========================================================
 * 背景：表格渲染依赖一批组件类（window.FilterTableStyles / StockTableRenderer /
 * FilterTableColumns / FilterTableView 等）。本层提供其最小实现，避免各 Tab 表格报错。
 *
 * 本层提供 **功能化的最小实现**：把后端返回的真实数据渲染成纯 HTML 表格，
 * 保证「能显示、不报错、可排序」。后续可用更完整的组件替换本层。
 *
 * 依赖：需在 qp_core.js 之后、各 Tab 模块之前加载。用 window.QP.c 取色。
 */
(function () {
  'use strict';
  var QP = window.QP || {};

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function isNum(v) { return typeof v === 'number' && !isNaN(v); }

  // ---- 列工具：从 rows + cols(可能是 key 数组或 {key,label} 数组) 推断列 ----
  function normalizeCols(view, rows) {
    var cols = (view && (view.cols || view.COL_ORDER)) || [];
    if (cols.length && typeof cols[0] === 'string') {
      cols = cols.map(function (k) {
        var head = (view && view.HEAD_MAP && view.HEAD_MAP[k]) || k;
        return { key: k, label: head };
      });
    }
    if (!cols.length && rows && rows.length) {
      // 从数据推断
      var keys = Object.keys(rows[0]).filter(function (k) {
        var v = rows[0][k];
        return v == null || typeof v !== 'object';
      });
      cols = keys.slice(0, 14).map(function (k) { return { key: k, label: k }; });
    }
    return cols;
  }

  function cellHtml(col, row) {
    var v = row ? row[col.key] : '';
    // 支持 cell 函数
    if (typeof col.cell === 'function') {
      try { v = col.cell(row, 0); } catch (e) {}
    }
    if (v && typeof v === 'object') {
      // {text,color,bg} 结构
      var txt = v.text != null ? v.text : '';
      var st = '';
      if (v.color) st += 'color:' + v.color + ';';
      if (v.bg) st += 'background:' + v.bg + ';';
      return '<td style="' + st + '">' + esc(txt) + '</td>';
    }
    var cls = '';
    if (isNum(v) && /pct|chg|rate|ratio|涨幅/i.test(col.key || '')) {
      cls = v > 0 ? 'up' : v < 0 ? 'down' : 'flat';
    }
    var out = v;
    if (isNum(v)) {
      if (/pct|chg|rate|ratio|turnover/i.test(col.key || '') && Math.abs(v) < 100) out = v.toFixed(2) + '%';
      else if (/amount|vol|mv|flow|oi/i.test(col.key || '') && Math.abs(v) >= 1e4) out = (v / 1e8).toFixed(2) + '亿';
      else out = v.toLocaleString('zh-CN');
    }
    return '<td class="' + cls + '">' + esc(out == null ? '' : out) + '</td>';
  }

  function buildTableHtml(view, rows, opts) {
    opts = opts || {};
    rows = rows || [];
    var cols = normalizeCols(view, rows).slice();
    if (opts.prependCols) cols = opts.prependCols.concat(cols);
    if (!rows.length) {
      return '<div style="padding:16px;color:#94a3b8;text-align:center;">' +
        esc(opts.emptyMessage || '暂无数据') + '</div>';
    }
    var h = '<table class="qp-table qp-shim-table"><thead><tr>';
    cols.forEach(function (col) { h += '<th>' + esc(col.label || col.header || col.key) + '</th>'; });
    h += '</tr></thead><tbody>';
    rows.forEach(function (row, i) {
      h += '<tr>';
      cols.forEach(function (col) {
        if (col.cell && (col.header === '#' || col.key === '#')) {
          h += '<td>' + col.cell(row, i) + '</td>';
        } else {
          h += cellHtml(col, row);
        }
      });
      h += '</tr>';
    });
    h += '</tbody></table>';
    return h;
  }

  // ============================================================
  //  StockTableRenderer 最小实现
  // ============================================================
  function StockTableRenderer(style) {
    this.SC = style || {};
    this.style = style || {};
    this._sort = (style && style.defaultSort) || null;
    this._colOrder = (style && (style.COL_ORDER || style.cols)) || null;
  }
  StockTableRenderer.prototype.prepareRows = function (rows, cols) {
    return rows || [];
  };
  StockTableRenderer.prototype.getSort = function () { return this._sort; };
  StockTableRenderer.prototype.setSort = function (s) { this._sort = s; };
  StockTableRenderer.prototype.destroy = function () { this.SC = null; };
  StockTableRenderer.prototype.buildHtml = function (view, sort, opts) {
    // view: {cols, rows, trade_date} 或直接 rows
    var rows = (view && view.rows) || (Array.isArray(view) ? view : []);
    var v = (view && (view.cols || view.COL_ORDER)) ? view : Object.assign({}, this.style, view || {});
    // 若有排序，应用
    if (sort && sort.key && rows.length) {
      var k = sort.key, dir = sort.direction === 'asc' ? 1 : -1;
      rows = rows.slice().sort(function (a, b) {
        var x = a[k], y = b[k];
        if (x == null) return 1; if (y == null) return -1;
        return x > y ? dir : x < y ? -dir : 0;
      });
    }
    return buildTableHtml(v, rows, opts);
  };
  StockTableRenderer.prototype.bindSortEvents = function () {};
  StockTableRenderer.prototype.unbindSortEvents = function () {};
  window.StockTableRenderer = window.StockTableRenderer || StockTableRenderer;

  // ============================================================
  //  FilterTableColumns 最小实现
  // ============================================================
  window.FilterTableColumns = window.FilterTableColumns || {
    orderCols: function (ctx, cols) { return cols || (ctx && ctx.columns) || []; },
    orderedColumns: function (ctx) { return (ctx && (ctx.columns || ctx.COL_ORDER)) || []; },
    apply: function () {},
    bind: function () {},
    controlsHtml: function () { return ''; },
  };

  // ============================================================
  //  FilterTableView 最小实现（sentiment 用它做共享表视图）
  // ============================================================
  function makeFilterTableView(cfg) {
    return {
      _cfg: cfg || {},
      render: function (spec) {
        spec = spec || {};
        var root = document.getElementById((cfg && cfg.rootId) || 'ft-container');
        if (!root) return;
        root.innerHTML = buildTableHtml(spec, spec.rows || [], spec);
      },
      destroy: function () {},
    };
  }
  window.FilterTableView = window.FilterTableView || {
    create: makeFilterTableView,
    isTenCmRow: function (row) {
      var code = String((row && (row.code || row.symbol)) || '').match(/(\d{6})/);
      return /^(?:0|60)/.test(code ? code[1] : '');
    },
  };

  // ============================================================
  //  FilterTableStyles：为各 filterKey 提供最小可用配置
  //  （COL_ORDER 留空 → 由 rows 数据自动推断列；displayTitle 用中文占比表）
  // ============================================================
  var FILTER_TITLES = {
    today_zt: '今日涨停', prev_zt_perform: '昨日涨停', intraday_abn: '今日拉升',
    supervision: '监管股', intraday_strong_top100: '前100强龙', top_earn: '赚钱效应',
    top_loss: '亏钱效应', recent_top_earn: '近期top效应', nine_turn: '强九转股',
    today_dt: '今日跌停', long_leg: '长腿', big_drop: '大面', zhaban: '炸板',
    intraday_speed_rank: '涨速榜',
  };
  function makeStyle(filterKey) {
    return {
      displayTitle: FILTER_TITLES[filterKey] || filterKey,
      COL_ORDER: [],   // 空 → 渲染时按 rows 自动推断
      sortModes: [],
      columnToggles: [],
      showRowNumber: true,
      _shimDefault: true,
    };
  }
  if (!window.FilterTableStyles) {
    var _fts = {};
    Object.keys(FILTER_TITLES).forEach(function (k) { _fts[k] = makeStyle(k); });
    // 用 Proxy：任何未列出的 filterKey 也返回最小配置（避免"缺少样式配置"）
    window.FilterTableStyles = new Proxy(_fts, {
      get: function (target, prop) {
        if (prop in target) return target[prop];
        if (typeof prop === 'string') return makeStyle(prop);
        return undefined;
      },
    });
  }

  // ============================================================
  //  缺失的其它全局类：给空实现，避免 ReferencesError（HelpPopover 等）
  // ============================================================
  function stubCtor(name) {
    function Stub() {}
    var inst = ['init', 'destroy', 'bind', 'refresh', 'show', 'hide', 'close',
      'update', 'on', 'off', 'reset', 'setData', 'mount', 'unmount', 'open'];
    inst.forEach(function (m) { Stub.prototype[m] = function () {}; });
    // render 返回 Promise（很多调用方 .render(...).catch(...)）
    Stub.prototype.render = function () { return Promise.resolve(); };
    // 静态方法（常见单例/工具类调用）
    var stat = ['init', 'create', 'bind', 'mount', 'show', 'hide', 'open',
      'close', 'setup', 'attach', 'install', 'from', 'get'];
    stat.forEach(function (m) { Stub[m] = function () { return undefined; }; });
    Stub.render = function () { return Promise.resolve(); };
    Stub.iconHtml = function () { return ''; };
    return Stub;
  }
  [
    'HelpPopover', 'MoodSummaryPanel', 'DragonTrendSettings', 'QPColumnSettings',
    'EmptyState', 'DragonsV2Panel', 'FilterTableColumns', 'AiMarketReadPanel',
    'SentimentContentTab', 'OptChart', 'AuctionReplayController', 'AlertFloatingBall',
    'MarketOverviewPanel', 'MultiDayChartSettings', 'SupervisionTables', 'ReportHeatDrill',
    'ReportTableSort', 'BiddingRankTabs', 'BiddingV2Panel', 'BidSealGrowthPanel',
    'DragonMapSelectionPanel', 'DragonMapTopicPool', 'DragonMapRightPanel',
    'DragonMapConceptDistribution', 'DragonMapDateMenu', 'DragonMapLeaderRelayPanel',
    'DragonMapWidthControl', 'LadderRenderer', 'LhbLeaderViews', 'OpinionItemPopover',
    'OptHelp', 'OptQuote', 'OptLeverage', 'StockRowMenu', 'UsCatalystPopup',
  ].forEach(function (name) {
    if (typeof window[name] === 'undefined') {
      var Stub = stubCtor(name);
      // 静态方法兜底（render 已在 stubCtor 内设为返回 Promise，勿覆盖）
      Stub.iconHtml = function () { return ''; };
      Stub.create = function () { return new Stub(); };
      Stub.show = function () {};
      window[name] = Stub;
    }
  });

  // ============================================================
  //  PanelHeader：标题栏/刷新统计 最小实现
  // ============================================================
  if (typeof window.PanelHeader === 'undefined') {
    var _phRefresh = {};
    window.PanelHeader = {
      trackRefreshCount: function (key) {
        _phRefresh[key] = (_phRefresh[key] || 0) + 1; return _phRefresh[key];
      },
      trackRefreshInterval: function (key) {
        return { intervalStr: null, nowTs: Date.now(), refreshCount: _phRefresh[key] || null, refreshSource: null };
      },
      calcDelayStats: function (meta, now) {
        if (!meta) return null;
        var d = meta.server_delay_p50_s != null ? meta.server_delay_p50_s : (meta.p50_s != null ? meta.p50_s : null);
        if (d == null) return null;
        return { p50_s: d, count: meta.count || 1 };
      },
      buildTitleBar: function (o) {
        o = o || {};
        var parts = [];
        parts.push('<span class="ph-title" style="font-weight:600;margin-right:10px;">' + esc(o.titleText || '') + '</span>');
        if (o.tradeDate) parts.push('<span style="color:#94a3b8;margin-right:8px;">' + esc(o.tradeDate) + '</span>');
        if (o.timeText) parts.push('<span style="color:#64748b;margin-right:8px;">' + esc(o.timeText) + '</span>');
        if (o.rowCount != null) parts.push('<span style="color:#64748b;margin-right:8px;">' + esc(o.rowCount) + ' 行</span>');
        if (o.wifiHtml) parts.push(o.wifiHtml);
        return '<div class="qp-panel-header" style="display:flex;align-items:center;flex-wrap:wrap;padding:6px 10px;font-size:13px;">' + parts.join('') + '</div>';
      },
      buildDebugInfoHtml: function () { return ''; },
      buildRankProfileBadge: function (txt) { return txt ? '<span class="qp-badge">' + esc(txt) + '</span>' : ''; },
      buildRankProfileDropdown: function () { return ''; },
      bindRankProfileDropdown: function () {},
    };
  }

  // ============================================================
  //  ConceptMiningDig：题材挖掘的最小实现（降级：单选个列表、非 dig 即普通 report）
  // ============================================================
  if (typeof window.ConceptMiningDig === 'undefined') {
    window.ConceptMiningDig = {
      stickyTop: 0,
      defaultSel: function (reports, dig_reports) {
        if (reports && reports.length) {
          var r = reports[0];
          if (typeof r === 'object') return Object.assign({}, r);
          return { report: r };
        }
        return null;
      },
      isDig: function () { return false; },   // 降级：全部走普通 report
      url: function (sel) {
        var qs = sel ? new URLSearchParams(sel).toString() : '';
        return '/api/concept_cross/report' + (qs ? ('?' + qs) : '');
      },
      paint: function (table, report, wifiHtml) { return ''; },
    };
  }

  // ============================================================
  //  其它常见全局：DebugPopover / SelectionControls / StockSortStrategies 等
  // ============================================================
  if (typeof window.DebugPopover === 'undefined') {
    window.DebugPopover = { iconHtml: function () { return ''; }, bind: function () {}, show: function () {}, hide: function () {} };
  }
  if (typeof window.SelectionControls === 'undefined') {
    window.SelectionControls = {
      buildGroup: function () { return ''; },
      bind: function () {},
    };
  }
  if (typeof window.StockSortStrategies === 'undefined') {
    window.StockSortStrategies = {
      CONCEPT_MODES: { COUNT: 'count', NAME: 'name' },
      get: function () { return null; },
    };
  }
  // QPLazyAssets：按需加载 Tab 资源的懒加载器接口。
  // 本地已全量加载所有静态 JS，故 load() 直接 resolve 即可，避免「缺少 QPLazyAssets 加载器」。
  if (typeof window.QPLazyAssets === 'undefined') {
    window.QPLazyAssets = {
      load: function () { return Promise.resolve(); },
      preload: function () { return Promise.resolve(); },
      isLoaded: function () { return true; },
      register: function () {},
      has: function () { return true; },
    };
  }

  if (window.debugLog) window.debugLog('shim_tables 已加载（StockTableRenderer/FilterTableStyles/组件类最小实现）');
})();
