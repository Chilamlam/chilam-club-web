/**
 * QuantPlay 前端核心运行时 (qp_core.js)
 *
 * 这些核心对象(QP / DateSlider / ChartManager 等)按前端 JS 实际用到的接口实现，
 * 让各 Tab 模块可以正常初始化、切 Tab、发请求、渲染。
 *
 * 目标：让整个界面在离线/mock 下可跑、可点、可改。
 */
(function () {
  'use strict';
  const QP = (window.QP = window.QP || {});

  // ---------- 调试/试验开关 ----------
  QP.debugOn = function () {
    try { return new URLSearchParams(location.search).get('debug') === '1'; } catch (e) { return false; }
  };
  window.debugLog = function () { if (QP.debugOn()) console.log.apply(console, ['[QP]'].concat([].slice.call(arguments))); };
  window.debugError = function () { if (QP.debugOn()) console.error.apply(console, ['[QP]'].concat([].slice.call(arguments))); };

  // ---------- HTTP ----------
  function joinQs(url, params) {
    if (!params) return url;
    const u = new URL(url, location.origin);
    Object.keys(params).forEach((k) => {
      if (params[k] !== undefined && params[k] !== null) u.searchParams.set(k, params[k]);
    });
    return u.pathname + (u.search || '');
  }

  // ---- 真实后端对接（第 4 步 A）----
  // 两种模式：
  //   1) 同源本地（默认）：fetchJson 直连当前 origin 的 /api/**（即 server/app.py 的 mock）。
  //   2) 对接真实后端：在页面 URL 加 ?apiBase=https://real-backend 或设置 window.QP_API_BASE，
  //      所有 /api/** 请求改打真实后端；真实后端返回的信封（{success,data,...}）按前端契约解包。
  // 前端 QP.fetchJson(..., {raw:true}) 期望「整信封」；默认（无 raw）期望「解包后的 data」。
  // 因此无论后端是真是假，都统一在这里做信封解包，保证 Tab 逻辑不改。
  QP.apiBase = (function () {
    try {
      const q = new URLSearchParams(location.search).get('apiBase');
      if (q) return q.replace(/\/$/, '');
    } catch (e) {}
    return (window.QP_API_BASE || '').replace(/\/$/, '');
  })();

  function resolveUrl(url) {
    // 仅对 /api/** 应用 apiBase；静态资源仍走本地
    if (QP.apiBase && String(url).indexOf('/api/') === 0) return QP.apiBase + url;
    return url;
  }

  function isEnvelope(o) {
    // 前端信封：含 success 或 data/data_list 字段之一，且是普通对象
    return o && typeof o === 'object' && !Array.isArray(o) &&
      ('success' in o || 'data' in o || 'data_list' in o);
  }

  QP.fetchJson = async function (url, params, opts) {
    let full = resolveUrl(joinQs(url, params));
    // 同源相对地址在 joinQs 里已被解析为 pathname；若 apiBase 是绝对地址需再拼
    if (QP.apiBase && String(url).indexOf('/api/') === 0 && full.indexOf(QP.apiBase) !== 0) {
      const rel = joinQs(url, params);
      full = QP.apiBase + rel;
    }
    const res = await fetch(full, Object.assign({ credentials: 'same-origin' }, opts || {}));
    if (!res.ok) {
      let body = null;
      try { body = await res.json(); } catch (e) {}
      const err = new Error('fetchJson ' + res.status + ' ' + full);
      err.status = res.status;
      err.body = body;
      throw err;
    }
    const json = await res.json();
    // raw:true  → 原样返回整信封（调用方自己判断 success/data）
    // 否则       → 若是信封则解包出 data（缺失时回退 data_list / 整个对象）
    const raw = opts && opts.raw;
    if (raw) return json;
    if (isEnvelope(json)) {
      if ('data' in json && json.data !== undefined) return json.data;
      if ('data_list' in json) return json.data_list;
      if (json.success === false) return json;
      return json;
    }
    return json;
  };

  // 记录每个 URL 最近一次请求的元信息（Tab 用 fetchMeta 读耗时/状态做顶栏统计）
  QP._fetchMeta = {};
  QP.fetchMeta = function (url) { return QP._fetchMeta[url] || null; };

  QP.fetchText = async function (url, params, opts) {
    const full = joinQs(url, params);
    const res = await fetch(full, Object.assign({ credentials: 'same-origin' }, opts || {}));
    if (!res.ok) throw new Error('fetchText ' + res.status + ' ' + full);
    return res.text();
  };

  // ---------- 会话 ----------
  QP.session = {
    _cache: null,
    async get() {
      if (this._cache) return this._cache;
      const data = await QP.fetchJson('/api/session').catch(() => ({}));
      this._cache = data;
      return data;
    },
    clear() { this._cache = null; },
  };

  // ---------- PagePerf（顶栏 数据/耗时 统计；给空实现防报错） ----------
  window.QPPagePerf = {
    reset() {},
    add() {},
    get() { return { reqs: 0, ms: 0 }; },
  };

  // ---------- 色板 token 解析 QP.c(name) ----------
  // 按 token 命名实现一套
  // 深色主题色板：RED_* 为涨(红)、GREEN_* 为跌(绿)、GREY_* 中性、PURPLE/BLUE/ORANGE/CYAN 强调色。
  const _PALETTE = (function () {
    const mk = (base, n) => { // 生成 0..n 的明暗梯度
      const o = {}; for (let i = 0; i <= n; i++) o[i] = base[i]; return o;
    };
    const p = {
      WHITE: '#ffffff', BLACK: '#000000',
      RED:   {0:'#2a0d0d',1:'#3d1414',2:'#5a1a1a',3:'#7a2020',4:'#a02a2a',5:'#c93636',6:'#e24a4a',7:'#ef6b6b',8:'#f78e8e',9:'#ffbdbd'},
      GREEN: {0:'#0d2a17',1:'#123d20',2:'#175a2f',3:'#1d7a3e',4:'#22a052',5:'#2fc467',6:'#46e080',7:'#6bf09a',8:'#93f7b8',9:'#c2ffdb'},
      GREY:  {0:'#0b1220',1:'#111a2e',2:'#16213a',3:'#1e293b',4:'#2a3a52',5:'#3a4a62',6:'#4a5a72',7:'#64748b',8:'#94a3b8',9:'#cbd5e1'},
      PURPLE:{0:'#160f2e',1:'#241552',3:'#3a2278',4:'#4e2fa0',6:'#6b46d0',7:'#8a6ae8',8:'#a98bff',9:'#cbb8ff'},
      BLUE:  {0:'#0a1a2e',1:'#102a4a',2:'#163a66',3:'#1d4e8a',5:'#2f6fc0',6:'#4a8ee0',7:'#6ba8ef',8:'#96c8f7',9:'#c2e2ff'},
      ORANGE:{0:'#2a1508',3:'#7a3d12',8:'#ff9a5c'},
      CYAN:  {},
      YELLOW:{},
    };
    const out = {};
    ['RED','GREEN','GREY','PURPLE','BLUE','ORANGE','CYAN','YELLOW'].forEach((fam)=>{
      const g = p[fam];
      for (const k in g) out[fam+'_'+k] = g[k];
    });
    // 语义别名
    Object.assign(out, {
      WHITE:'#ffffff', BLACK:'#000000',
      RED_8:'#f78e8e', RED_6:'#e24a4a', RED_5:'#c93636', RED_7:'#ef6b6b', RED_9:'#ffbdbd',
      GREEN_8:'#93f7b8', GREEN_6:'#46e080', GREEN_5:'#2fc467', GREEN_7:'#6bf09a',
      GREY_0:'#0b1220', GREY_1:'#111a2e', GREY_2:'#16213a', GREY_3:'#1e293b', GREY_4:'#2a3a52',
      GREY_6:'#4a5a72', GREY_7:'#64748b', GREY_8:'#94a3b8', GREY_9:'#cbd5e1', GREY_NORMAL:'#94a3b8', GREY_HEAVY:'#cbd5e1',
      PURPLE_8:'#a98bff', PURPLE_9:'#cbb8ff', PURPLE_6:'#6b46d0', PURPLE_3:'#3a2278',
      BLUE_7:'#6ba8ef', BLUE_8:'#96c8f7', BLUE_5:'#2f6fc0', BLUE_2:'#163a66', BLUE_1:'#102a4a', BLUE_0:'#0a1a2e', BLUE_3:'#1d4e8a',
      ORANGE_HEAVY:'#ff9a5c', ORANGE_NORMAL:'#f59e0b', ORANGE_LIGHT:'#ffc3a3', ORANGE_8:'#ff9a5c',
      RED_HEAVY:'#ef6b6b', RED_PALE:'#f7b3b3', RED_WINE_DARK:'#5a1a1a',
      GREEN_HEAVY:'#2fc467', GREEN_PALE:'#b3f7cc',
      CYAN_HEAVY:'#22d3ee', CYAN_PALE:'#a5f3fc', CYAN_LIGHT:'#67e8f9',
      YELLOW_HEAVY:'#eab308', YELLOW_NORMAL:'#facc15', YELLOW_LIGHT:'#fde68a',
      GOLD_NORMAL:'#d4af37', GOLD_DARK:'#a67c00',
      PINK_1:'#f9a8d4', PINK_2:'#f472b6',
      BLUE_PURPLE_DEFAULT:'#8a6ae8',
      GREY_PURPLE_3:'#2a2a44', GREY_PURPLE_6:'#4a4a6a', GREY_PURPLE_8:'#8a8ab0', GREY_PURPLE_9:'#b0b0d0', GREY_PURPLE_10:'#cbcbe6',
      HEAT_ACCENT:'#ff6b35', HEAT_FLAT:'#64748b', HEAT_INK:'#0b1220',
    });
    return out;
  })();

  QP.c = function (name) {
    if (name == null) return '';
    const v = _PALETTE[name];
    if (v) return v;
    // 未知 token：尝试按家族兜底，否则返回中性色，保证不报错、不崩样式
    if (typeof name === 'string') {
      if (name.startsWith('RED')) return _PALETTE.RED_8;
      if (name.startsWith('GREEN')) return _PALETTE.GREEN_8;
      if (name.startsWith('GREY')) return _PALETTE.GREY_8;
      if (name.startsWith('PURPLE')) return _PALETTE.PURPLE_8;
      if (name.startsWith('BLUE')) return _PALETTE.BLUE_7;
    }
    return '#94a3b8';
  };

  // ---------- 通用工具 ----------
  QP.escapeHtml = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  };
  QP.fmtNum = function (v, digits) {
    if (v == null || v === '' || isNaN(v)) return '-';
    const n = Number(v);
    if (digits != null) return n.toFixed(digits);
    return n.toLocaleString('zh-CN');
  };

  // ============================================================
  //  DateSlider —— 全局交易日滑动条
  //  接口依 app_main_tab_v3.js 使用：injectStyles() / new DateSlider(id,{storageKey,defaultValue,
  //  fisheye,guard,onChange}) / getValue() / setValue(v,fireChange)
  // ============================================================
  if (typeof window.DateSlider === 'undefined') {
    class DateSlider {
      static injectStyles() {
        if (document.getElementById('qp-dateslider-style')) return;
        const st = document.createElement('style');
        st.id = 'qp-dateslider-style';
        st.textContent = `
          .qp-ds-wrap{display:flex;align-items:center;gap:10px;padding:6px 12px;background:#0f172a;
            border-bottom:1px solid #1e293b;color:#cbd5e1;font-size:13px;flex-wrap:wrap}
          .qp-ds-wrap input[type=range]{flex:1;min-width:160px;accent-color:#ff6b35}
          .qp-ds-val{color:#ff6b35;font-weight:700;min-width:96px;text-align:center}
          .qp-ds-ticks{display:flex;justify-content:space-between;font-size:11px;color:#64748b;width:100%}
        `;
        document.head.appendChild(st);
      }
      constructor(inputId, config) {
        this.config = config || {};
        this.options = [];
        this.value = this.config.defaultValue || null;
        this.onChange = this.config.onChange || function () {};
        const input = document.getElementById(inputId);
        if (!input) { this.input = null; return; }
        this.input = input;
        try {
          if (this.config.storageKey) {
            const saved = localStorage.getItem(this.config.storageKey);
            if (saved) this.value = saved;
          }
        } catch (e) {}
        this._render();
        input.addEventListener('input', () => {
          const v = this.options[Number(input.value)];
          if (v != null && v !== this.value) this._commit(v, true);
        });
      }
      _render() {
        const input = this.input;
        if (!input) return;
        const cont = document.getElementById('global-date-slider-container');
        let opts = [];
        if (cont && cont.getAttribute('data-date-options')) {
          try { opts = JSON.parse(cont.getAttribute('data-date-options')); } catch (e) {}
        }
        if (!opts.length) opts = [this.config.defaultValue || '2026-02-01'];
        this.options = opts;
        let idx = opts.indexOf(this.value);
        if (idx < 0) { idx = opts.length - 1; this.value = opts[idx]; }
        // input 若是 range，设置范围；若是 text，直接显示
        if (input.type === 'range' || input.tagName === 'INPUT') {
          input.min = 0; input.max = Math.max(0, opts.length - 1); input.value = idx;
        }
        let valEl = document.getElementById('qp-ds-val');
        if (!valEl) {
          valEl = document.createElement('span'); valEl.id = 'qp-ds-val'; valEl.className = 'qp-ds-val';
          input.parentNode && input.parentNode.appendChild(valEl);
        }
        valEl.textContent = String(this.value);
      }
      _commit(v, fire) {
        // guard
        if (this.config.guard) {
          const g = this.config.guard(v);
          if (g && g.blocked) {
            if (window.showToast) window.showToast(g.message || '该日期不可用');
            this._render();
            return;
          }
        }
        this.value = v;
        try { if (this.config.storageKey) localStorage.setItem(this.config.storageKey, v); } catch (e) {}
        const valEl = document.getElementById('qp-ds-val');
        if (valEl) valEl.textContent = String(v);
        if (fire) this.onChange(v);
      }
      getValue() { return this.value; }
      setValue(v, fire) { this._commit(v, !!fire); }
    }
    window.DateSlider = DateSlider;
    QP.DateSlider = DateSlider;
  }

  // ============================================================
  //  ChartManager —— 图表实例集中管理（TabChartRenderer 依赖）
  // ============================================================
  if (typeof window.ChartManager === 'undefined') {
    window.ChartManager = {
      _charts: {},
      get(key, dom, option) {
        if (typeof echarts === 'undefined') return null;
        if (this._charts[key]) return this._charts[key];
        const el = typeof dom === 'string' ? document.getElementById(dom) : dom;
        if (!el) return null;
        const inst = echarts.init(el);
        if (option) inst.setOption(option);
        this._charts[key] = inst;
        return inst;
      },
      destroy(key) { if (this._charts[key]) { try { this._charts[key].dispose(); } catch (e) {} delete this._charts[key]; } },
      destroyAll() { Object.keys(this._charts).forEach((k) => this.destroy(k)); },
    };
  }

  // ---------- 全局 toast ----------
  window.showToast = function (msg) {
    let t = document.getElementById('qp-toast');
    if (!t) {
      t = document.createElement('div'); t.id = 'qp-toast';
      t.style.cssText = 'position:fixed;left:50%;bottom:12%;transform:translateX(-50%);' +
        'background:rgba(15,23,42,.95);color:#f1f5f9;border:1px solid #334155;' +
        'padding:10px 18px;border-radius:10px;font-size:14px;z-index:99999;transition:opacity .2s';
      document.body.appendChild(t);
    }
    t.textContent = msg; t.style.opacity = '1';
    clearTimeout(window._qpToastTimer);
    window._qpToastTimer = setTimeout(() => { t.style.opacity = '0'; }, 2200);
  };

  // ---------- QB debug 面板 & 基础方法 ----------
  QP.ping = function () { return QP.fetchJson('/api/ping').catch(() => ({ ok: true })); };

  QP.ready = true;
  window.debugLog('qp_core shim 已加载');
})();
