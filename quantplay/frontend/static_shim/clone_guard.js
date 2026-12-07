/**
 * QuantPlay 前端容错层 (clone_guard.js)
 *
 * 背景：多个 Tab 的可见内容依赖一组 #id 容器 / 图表挂载点。框架里这些节点按需补齐，
 * Tab 模块渲染时会去 query 它们，取不到会抛错（如 charts_section.js 读 null.style）。
 *
 * 本层做两件事，保证界面"可跑、不白屏、可点、可改"：
 *   1. 全站捕获未处理错误与各 Tab 的渲染失败，把失败转成友好占位（而不是整页报错）。
 *   2. 首次进入某 Tab 时，给它注入一组通用占位容器 + 数据摘要（基于 mock API），
 *      让用户离线也能看到"这一页大概是什么、有哪些数据字段"，作为改造的起点参照。
 *
 * 这不替代真实模板；改造阶段应当用真实后端数据 + 自建模板替换本占位层。
 */
(function () {
  'use strict';
  // 精装工作台拥有完整 DOM 与加载/空/错误状态；不再注入旧占位节点。
  if (document.body.dataset.qpWorkbench === 'true') return;

  const TAB_TITLES = {
    sentiment: '情绪周期', bidding: '竞价', AbnScenarioV2: '异常场景', Ladder: '涨停梯队',
    AiReview: 'AI解盘', IntradayTimeline: '盘中解析', IndexOption: '股指期权', DragonMap: '龙头图鉴',
    Lhb: '龙虎榜', ConceptMining: '题材挖掘', Opinion: '观点墙', CnThemeTracker: '主线跟踪',
    UsTop30: '美股 Top30', UsAiReview: '美股AI复盘', CnFutures: '国内期货', Option: '期权看板',
  };

  // 每个 Tab 的主要 API（用于给占位卡取点数据）——各自独立，避免多个 Tab 显示同一份数据
  const TAB_API = {
    sentiment: '/api/sentiment',
    bidding: '/api/bid_merged',
    AbnScenarioV2: '/api/abn_scenario_v2_content',
    Ladder: '/api/intraday_timeline/zt_lanes',
    AiReview: '/api/ai_review/workbench',
    IntradayTimeline: '/api/intraday_timeline/day',
    IndexOption: '/api/index_option/day',
    DragonMap: '/api/market_dragon_trend',
    Lhb: '/api/lhb/day',
    ConceptMining: '/api/concept_list',
    Opinion: '/api/opinion/board',
    CnThemeTracker: '/api/cn_mainline_cycle/report',
    UsTop30: '/api/us_market/realtime/hot_options',
    UsAiReview: '/api/us_market/premarket_overview',
    CnFutures: '/api/cn_futures/hot_options',
    Option: '/api/us_market/realtime/options',
  };

  // 捕获全局错误：只记录，不打断；真正的 Tab 渲染失败由下面兜底
  window.addEventListener('error', (e) => {
    if (window.debugLog) window.debugLog('clone_guard 捕获错误：', e.message);
  });

  // ---- 骨架补全：缺节点会令 Tab JS 读 null.style 崩溃 ----
  // 这些 id 是各 Tab 渲染前会去 query 的挂载点。缺失时创建空占位节点（仅在容器内）
  // 让真实 JS 拿到空元素而非 null，从而不崩；内容为空时仍由下方占位层接管展示。
  const SKELETON_IDS = {
    sentiment: [
      'sentiment-market-overview', 'mood-summary-container', 'sector-table-container',
      'stock-detail-sector-bar', 'stock-detail-sector-tabs', 'stock-detail-sector-content',
      'concept-panel-container', 'concept-panel-title', 'concept-panel-content', 'concept-stocks-root',
      'concept-toggle-btn', 'cs-sub-nav', 'cs-table-container', 'watched-concepts-container',
      'chart-level-tabs', 'chart-level-tab-bar',
      'chart-level-day-content', 'chart-level-intraday-content', 'chart-level-radar-content',
      'chart-level-ai-read-content', 'chart-level-watched-concepts-content',
      'fly-dragons-container', 'dragons-v2-container',
      'ft-container', 'ft-title-bar', 'ft-toolbar-bar', 'ft-controls-bar', 'ft-table-wrap',
      'AllMarketTurnoverSumAndDiffChart-container',
      'BarUiCnt3DaysBigPctUpDown-container', 'BarUiConceptIntradayStrongCnt-Minute-V3-DayTab-container',
      'BarUiConceptTopAbnCtn-container', 'BarUiConceptTopEarn-container', 'BarUiConceptTopLoss-container',
      'BarUiLbZtAmount-container', 'BarUiMarketEarnLoss-container', 'BarUiNineTurn-container',
      'BarUiZtCntAndHeight-container',
      'LineUiDaysZtAmountCnt-container', 'LineUiIntradayThemeStrength-container',
      'LineUiIntradayThemeStrengthV3-container', 'LineUiIntradayZtAmountCnt-container',
      'multiday-chart-settings-root', 'sector-drag-lock', 'sector-drag-lock-tip',
    ],
  };

  function ensureSkeleton(tabName) {
    const ids = SKELETON_IDS[tabName];
    if (!ids) return;
    const container = document.getElementById('content-container-' + tabName);
    if (!container) return;
    for (const id of ids) {
      // querySelector 用 tab 根作用域，避免 id 重复
      if (!document.getElementById(id)) {
        const d = document.createElement('div');
        d.id = id;
        d.className = 'qp-skel';
        d.style.cssText = 'min-height:0;';
        container.appendChild(d);
      }
    }
  }
  // 暴露给 Tab 切换前调用
  window.__qpEnsureSkeleton = ensureSkeleton;

  const _rendered = new Set();

  function fmtCell(v, key) {
    if (v == null) return '-';
    if (typeof v === 'number') {
      if (/pct|chg|ratio|turnover$/.test(key) && Math.abs(v) < 100) return v.toFixed(2) + (key.indexOf('turnover') >= 0 ? '' : '%');
      if (/amount|volume|cap|flow|oi/.test(key) && Math.abs(v) >= 1e4) return (v / 1e8).toFixed(2) + '亿';
      return v.toLocaleString('zh-CN');
    }
    return String(v);
  }

  function pickRows(data) {
    if (!data) return [];
    if (Array.isArray(data)) return data;
    for (const k of ['data_list', 'list', 'rows', 'items', 'members', 'concepts', 'stocks', 'minutes']) {
      if (Array.isArray(data[k])) return data[k];
    }
    // 找第一个数组字段
    for (const k in data) if (Array.isArray(data[k])) return data[k];
    return [];
  }

  function buildTable(rows) {
    if (!rows.length) return '<div class="qp-empty">（该接口无列表数据）</div>';
    const keys = Object.keys(rows[0]).filter((k) => typeof rows[0][k] !== 'object' || rows[0][k] === null).slice(0, 8);
    let h = '<table class="qp-table"><thead><tr>';
    keys.forEach((k) => (h += '<th>' + k + '</th>'));
    h += '</tr></thead><tbody>';
    rows.slice(0, 30).forEach((r) => {
      h += '<tr>';
      keys.forEach((k) => {
        let cls = '';
        if (typeof r[k] === 'number' && /pct|chg/.test(k)) cls = r[k] > 0 ? 'up' : r[k] < 0 ? 'down' : 'flat';
        h += `<td class="${cls}">` + fmtCell(r[k], k) + '</td>';
      });
      h += '</tr>';
    });
    h += '</tbody></table>';
    return h;
  }

  function buildSummary(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return '';
    const numKeys = Object.keys(data).filter((k) => typeof data[k] === 'number').slice(0, 6);
    if (!numKeys.length) return '';
    let h = '<div class="qp-grid" style="margin-bottom:14px">';
    numKeys.forEach((k) => {
      h += `<div class="qp-card"><div style="font-size:12px;color:#94a3b8">${k}</div>` +
        `<div class="qp-metric">${fmtCell(data[k], k)}</div></div>`;
    });
    h += '</div>';
    return h;
  }

  // 判断容器是否只含"报错/空/空骨架"内容（此时应视为未成功渲染，需覆盖为占位）
  function looksBroken(html) {
    const t = (html || '').trim();
    if (t.length === 0) return true;
    if (t.length < 400 && /(error|失败|加载失败|Cannot read|undefined|null|数据加载中|缺少样式)/i.test(t)) return true;
    return false;
  }

  // 更精确：判断容器里是否有"实质内容"（非空骨架、非 loading）
  function hasRealContent(container) {
    if (!container) return false;
    if (container.querySelector && container.querySelector('table')) return true;
    const kids = Array.from(container.children || []);
    for (const k of kids) {
      if (k.classList && k.classList.contains('qp-skel')) continue;
      if (k.classList && /qp-loading|qp-panel|qp-clone-placeholder/.test(k.className)) {
        if (k.textContent && k.textContent.trim().length > 8) return true;
        continue;
      }
      if (k.textContent && k.textContent.trim().length > 20) return true;
      if (k.querySelector && k.querySelector('table, canvas, svg')) return true;
    }
    const txt = (container.textContent || '').trim();
    return txt.length > 20;
  }

  // 给某 Tab 注入占位内容（如果它在渲染失败后仍为空/只剩报错，或首次进入时）
  async function renderPlaceholder(tabName) {
    const container = document.getElementById('content-container-' + tabName);
    if (!container) return;
    if (container.dataset.qpClonePlaceholder === '1' && container.innerHTML.trim()) return;
    // 已有真实渲染内容则不覆盖（只有空骨架/报错/空 → 才占位）
    if (hasRealContent(container)) return;
    // 用户手动切走的占位可重渲染
    const title = TAB_TITLES[tabName] || tabName;
    const api = TAB_API[tabName];

    let data = null;
    if (api && window.QP && QP.fetchJson) {
      try { data = await QP.fetchJson(api); } catch (e) {}
    }
    const rows = pickRows(data);

    container.innerHTML =
      '<div class="qp-panel">' +
      `<h3>${title} <span class="qp-mock-badge">占位渲染</span></h3>` +
      '<p style="color:#94a3b8;font-size:13px;line-height:1.7">' +
      '本页精细 UI 依赖完整模板（图表挂载点、卡片容器等），当前为框架占位渲染。' +
      '这里用本地 mock 接口数据做了通用占位渲染，用于确认数据链路与页面结构；' +
      '改造阶段可用真实后端数据 + 自建模板替换本占位层。</p>' +
      (api ? `<p style="color:#64748b;font-size:12px;margin-top:6px">数据接口：<code>${api}</code></p>` : '') +
      '</div>' +
      (buildSummary(data) ? '<div class="qp-panel">' + buildSummary(data) + '</div>' : '') +
      '<div class="qp-panel"><h3>数据预览</h3>' + buildTable(rows) + '</div>';

    container.dataset.qpClonePlaceholder = '1';
  }

  // 监听切 Tab：每次切换后，若没有实质内容则填占位
  async function onTabChanged(tabName) {
    // 先补骨架节点（防止真实 render 读 null.style 崩）
    ensureSkeleton(tabName);
    // 给模块一点点时间做它自己的渲染（若成功则跳过占位）
    await new Promise((r) => setTimeout(r, 900));
    const container = document.getElementById('content-container-' + tabName);
    if (!container) return;
    // 有实质内容（真实渲染成功）就不覆盖；否则（空/报错/只有空骨架）填占位
    if (!hasRealContent(container)) await renderPlaceholder(tabName);
  }

  document.addEventListener('qp:main-tab-changed', (e) => {
    if (e.detail && e.detail.tabName) onTabChanged(e.detail.tabName);
  });

  // 初始化后：给默认 Tab 兜底
  setTimeout(async () => {
    // 先给所有已知 Tab 补骨架（尤其 sentiment 首屏就要 render）
    Object.keys(SKELETON_IDS).forEach(ensureSkeleton);
    // 首屏 sentiment 补骨架 —— 尽早执行，避免首帧 render 读 null.style
    const ctrl = window._tabPageController;
    const cur = ctrl && ctrl.currentTab ? ctrl.currentTab.tabName : 'sentiment';
    const container = document.getElementById('content-container-' + cur);
    if (container && !hasRealContent(container)) await renderPlaceholder(cur);
    // 其余 Tab 预填占位（切过去立刻有内容）
    Object.keys(TAB_TITLES).forEach((t) => {
      const el = document.getElementById('content-container-' + t);
      if (el && !el.innerHTML.trim()) renderPlaceholder(t);
    });
  }, 1800);

  // 尽早补 sentiment 骨架（脚本在 body 末尾执行，DOM 已就绪 → 立即同步补，先于任何 Tab render）
  (function earlySkeleton() {
    const run = () => { try { ensureSkeleton('sentiment'); } catch (e) {} };
    run();                 // 立即同步执行（关键时刻）
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', run, { once: true });
    }
    setTimeout(run, 100);
    setTimeout(run, 500);
    setTimeout(run, 1200);
    // 保活：占位层/真实 render 可能重建容器清掉骨架，定期补回，保证真实 render 永不读 null.style
    setInterval(() => {
      const ctrl = window._tabPageController;
      const cur = ctrl && ctrl.currentTab ? ctrl.currentTab.tabName : null;
      if (cur) { try { ensureSkeleton(cur); } catch (e) {} }
      // sentiment 始终保底补齐（它的真实 render 依赖最多，随时可能触发）
      try { ensureSkeleton('sentiment'); } catch (e) {}
    }, 300);
  })();

  // 把加载态隐藏掉（避免"加载中…"一直挂着）
  setTimeout(() => {
    document.querySelectorAll('[id^="loading-"]').forEach((el) => { if (el) el.style.display = 'none'; });
  }, 2000);

  if (window.debugLog) window.debugLog('clone_guard 已加载');
})();
