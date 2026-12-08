/* QuantPlay original research workbench. Shared by HTTP and Streamlit component. */
(() => {
  'use strict';
  const CONFIG = {
    sentiment: ['/api/sentiment', '情绪周期'], bidding: ['/api/bid_merged', '竞价'],
    AbnScenarioV2: ['/api/abn_scenario_v2_content', '异动窗口'], Ladder: ['/api/intraday_timeline/zt_lanes', '涨停梯队'],
    AiReview: ['/api/ai_review/workbench', '收盘复盘'], IntradayTimeline: ['/api/intraday_timeline/day', '盘中解析'],
    IndexOption: ['/api/index_option/day', '股指期权'], DragonMap: ['/api/market_dragon_trend', '龙头图鉴'],
    Lhb: ['/api/lhb/day', '龙虎榜'], ConceptMining: ['/api/concept_list', '题材挖掘'],
    Opinion: ['/api/opinion/board', '研究观点'], CnThemeTracker: ['/api/cn_mainline_cycle/report', '主线跟踪'],
    CnFutures: ['/api/cn_futures/hot_options', '国内期货'], UsTop30: ['/api/us_market/realtime/hot_options', '美股Top30'],
    UsAiReview: ['/api/us_market/premarket_overview', '美股复盘'],
  };
  for(const tab of window.ResearchDesk?.tabs || []) CONFIG[tab][0]='/api/intraday_timeline/stocks';
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const number = v => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
  const fmt = (v, digits = 2) => number(v) ? Number(v).toLocaleString('zh-CN', {maximumFractionDigits:digits, minimumFractionDigits:digits}) : '—';
  const pct = v => number(v) ? (Number(v) > 0 ? '+' : '') + fmt(v) + '%' : '—';
  const tone = v => !number(v) || Number(v) === 0 ? '' : Number(v) > 0 ? 'up' : 'down';
  const labels = {real:'真实数据', derived:'派生观察', partial:'部分覆盖', empty:'暂无记录', unavailable:'数据未就绪', stale:'行情延迟', mock:'演示数据'};
  const state = {tab:'sentiment', date:'latest', epoch:0, rows:[], columns:[], charts:[], exchange:'CFFEX', lastCn:'sentiment', lastUs:'UsTop30'};
  const embedded = document.body.dataset.embedded === 'true';
  const $ = selector => document.querySelector(selector);
  let savedContext = {};
  try { savedContext = JSON.parse(sessionStorage.getItem('qp-workflow-context') || '{}'); } catch (_) {}
  const groupMemory = savedContext.groups || {};
  const routeTrail = [];
  const scrollPositions = {};
  let initialized = false, hostCommand = null;
  const cleanDate = value => {
    if(!/^\d{4}-\d{2}-\d{2}$/.test(value || ''))return 'latest';
    const parsed=new Date(value+'T00:00:00Z');
    return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value?value:'latest';
  };
  function persistContext() {
    try { sessionStorage.setItem('qp-workflow-context', JSON.stringify({tab:state.tab,date:state.date,groups:groupMemory})); } catch (_) {}
  }
  function notifyRoute() {
    if (!embedded) return;
    bridgeQueue.push({action:'route', tab:state.tab, date:state.date, command:hostCommand,
      resolve:()=>{}, reject:()=>{}});
    queueMicrotask(pumpBridge);
  }
  let bridgeCount = 0, bridgeBusy = false, bridgeQueue = [];
  const bridgePending = new Map();
  const post = (type, extra = {}) => window.parent.postMessage({isStreamlitMessage:true, type, ...extra}, '*');
  function pumpBridge() {
    if (bridgeBusy || !bridgeQueue.length) return;
    bridgeBusy = true;
    const action = bridgeQueue[0].action ? bridgeQueue.shift() : null;
    const actionAt = bridgeQueue.findIndex(r=>r.action);
    const requests = action ? [action] : bridgeQueue.splice(0, Math.min(8, actionAt < 0 ? bridgeQueue.length : actionAt));
    const id = String(Date.now()) + '-' + (++bridgeCount);
    const timer = setTimeout(() => {
      if (!bridgePending.has(id)) return;
      bridgePending.delete(id); bridgeBusy = false;
      requests.forEach(r => r.reject(new Error('数据读取超时，请重试'))); pumpBridge();
    }, 90000);
    bridgePending.set(id, {requests, timer});
    const value = action ? {id,action:action.action,tab:action.tab,date:action.date,command:action.command} : {id,requests:requests.map(r => r.url)};
    post('streamlit:setComponentValue', {value, dataType:'json'});
  }
  window.addEventListener('message', e => {
    if (!embedded || e.source !== window.parent || e.data?.type !== 'streamlit:render') return;
    const route = e.data.args?.route;
    if (route && (!initialized || route.command !== hostCommand)) {
      hostCommand = route.command;
      const next = CONFIG[route.tab] ? route.tab : 'sentiment';
      if (!initialized || state.tab !== next || state.date !== cleanDate(route.date)) {
        navigate(next, false, {date:cleanDate(route.date), notify:false, remember:initialized});
      }
    }
    const response = e.data.args?.response;
    if (response && bridgePending.has(response.id)) {
      const pending = bridgePending.get(response.id);
      clearTimeout(pending.timer); bridgePending.delete(response.id); bridgeBusy = false;
      pending.requests.forEach((r,i) => r.resolve(response.results?.[i] || {success:false,error:'数据响应不完整'}));
      queueMicrotask(pumpBridge);
    }
  });
  const requestCache = new Map();
  async function request(path, extra = {}, date = state.date) {
    const url = path + '?' + new URLSearchParams({trade_date:date, ...extra}).toString();
    const hit=requestCache.get(url);
    if(hit&&Date.now()-hit.at<(path==='/api/mood_summary'?20000:60000))return hit.value;
    let envelope;
    if (embedded) envelope = await new Promise((resolve,reject) => {bridgeQueue.push({url,resolve,reject}); queueMicrotask(pumpBridge);});
    else {
      const base = new URLSearchParams(location.search).get('apiBase') || '';
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 60000);
      try {
        const response = await fetch(base + url, {signal:controller.signal, headers:{Accept:'application/json'}});
        if (!response.ok) throw new Error('数据服务暂不可用 (' + response.status + ')');
        envelope = await response.json();
      } finally {clearTimeout(timer);}
    }
    if (envelope?.success === false) throw new Error(envelope.error || '读取失败');
    if(!envelope?.data?.pending&&envelope?._meta?.status!=='unavailable'){
      if(requestCache.size>24)requestCache.delete(requestCache.keys().next().value);
      requestCache.set(url,{at:Date.now(),value:envelope});
    }
    return envelope;
  }
  function current() {
    const tab = state.tab, section = document.getElementById(tab + '-tab'), epoch = state.epoch;
    return {tab, section, epoch, date:state.date, live:()=>state.epoch === epoch,
      el:slot => section.querySelector('[data-slot="' + slot + '"]'),
      set(slot, html) {this.el(slot).innerHTML = html;}};
  }
  function metric(label, value, unit='', note='', color='') {
    return `<div class="metric"><div class="metric-label">${esc(label)}<span class="metric-icon">◱</span></div><div class="metric-number ${color}">${esc(value)}<small>${esc(unit)}</small></div><div class="metric-note">${esc(note)}</div></div>`;
  }
  function context(title, value, text) {return `<div class="context-block"><h3>${esc(title)}</h3>${value ? `<span class="context-number">${esc(value)}</span>` : ''}<p>${esc(text)}</p></div>`;}
  function empty(title='暂无可展示的数据', text='所选日期暂无记录，或数据权限尚未就绪。可更换日期后重试。') {return `<div class="empty-state"><span>◇</span><strong>${esc(title)}</strong>${esc(text)}</div>`;}
  const loading = '<div class="loading-state">正在核对数据与交易日…</div>';
  function status(ctx, envelope) {
    const data = envelope.data || envelope, meta = envelope._meta || data._meta || {}, kind = envelope._mock ? 'mock' : (meta.status || 'partial');
    const stamp = data.trade_date || meta.as_of;
    state.actualDate = stamp || null; state.provenance = {source:meta.source || '', status:kind};
    if(state.date==='latest' && stamp) $('#trade-date').value=stamp;
    ctx.set('status', `<span class="badge ${esc(kind)}">${esc(labels[kind] || kind)}</span>${esc(meta.source || '已连接数据源')} · ${esc(stamp || '日期未提供')} · ${esc(meta.frequency || '频率未提供')}`);
    ctx.set('method', esc([...new Set([meta.note, data.methodology, data.coverage_note])].filter(Boolean).join(' ') || '数据按所示交易日展示。— 代表缺失；0 代表已取得的零值。')+(data.source_errors&&Object.keys(data.source_errors).length?'<br>源端缺口：'+esc(Object.entries(data.source_errors).map(([k,v])=>k+' '+v).join('；')):''));
    ctx.section.dataset.source = kind;
    $('#latest-date').classList.toggle('active', state.date==='latest');
    $('#last-update').textContent = data.intraday ? '源行情 ' + String(data.quote_time).replace('T',' ').slice(0,19) + ' · 每5分钟采集' : '数据生成 ' + String(data.built_at || meta.updated_at || stamp || '待提供').replace('T',' ').slice(0,19);
    return {data,meta,kind};
  }
  function bars(rows, key, suffix='', limit=8) {
    const visible = rows.filter(r=>number(r[key])).slice(0,limit), max = Math.max(1, ...visible.map(r=>Math.abs(Number(r[key]))));
    if (!visible.length) return empty('暂无可比较的数值');
    return '<div class="bar-list">' + visible.map(r=>`<div class="bar-row"><span class="bar-label" title="${esc(r.name || r.symbol || r.code)}">${esc(r.name || r.symbol || r.code)}</span><div class="bar-track"><div class="bar-fill" style="width:${Math.max(1,Math.abs(Number(r[key]))/max*100)}%;background:${Number(r[key]) < 0 ? '#73ae9f' : '#d9a57d'}"></div></div><span class="bar-value ${tone(r[key])}">${fmt(r[key])}${esc(suffix)}</span></div>`).join('') + '</div>';
  }
  function chart(ctx, option, description) {
    if (!window.echarts) {ctx.set('visual',empty('图表组件未加载', '下方数据仍可查看。')); return;}
    ctx.set('visual', `<div class="chart" role="img" aria-label="${esc(description)}"></div>`);
    const instance = echarts.init(ctx.el('visual').firstElementChild);
    instance.setOption({animation:false, textStyle:{fontFamily:'Segoe UI, Microsoft YaHei'}, tooltip:{trigger:'axis',renderMode:'richText'}, ...option});
    state.charts.push(instance);
  }
  const cols = {
    stock:['name','标的','stock'], pct:['pct_chg','涨跌幅','pct'], price:['price','价格','num'],
    amount:['amount_yi','成交额 / 亿','num'], volume:['volume','成交量','int'],
    turn:['turnover_rate','换手率 %','num'], industry:['industry','行业','text'],
  };
  function tableHTML(rows, columns, actionable=true) {
    if (!rows.length) return empty('没有符合条件的记录', '尝试清空筛选或更换交易日。');
    const cell = (r, [key,label,type]) => {
      const v = r[key];
      if (type === 'stock') return `${actionable && (r.ts_code || r.code) ? `<button class="stock-link" data-stock="${esc(r.ts_code || r.code)}">${esc(v || r.symbol || r.code)}</button>` : `<strong>${esc(v || r.symbol || r.code || '—')}</strong>`}<span class="code-label">${esc(r.code || r.symbol || r.ts_code || '')}</span>`;
      if (type === 'pct') return `<span class="${tone(v)}">${pct(v)}</span>`;
      if (type === 'num' || type === 'int') return fmt(v, type==='int' ? 0 : 2);
      return esc(v ?? '—');
    };
    return `<div class="table-scroll"><table class="data-table"><thead><tr>${columns.map(([k,label])=>`<th scope="col" aria-sort="none"><span data-column="${esc(k)}">${esc(label)}</span></th>`).join('')}</tr></thead><tbody>${rows.map(r=>'<tr>'+columns.map(c=>`<td>${cell(r,c)}</td>`).join('')+'</tr>').join('')}</tbody></table></div>`;
  }
  function dataTable(ctx, rows, columns, options={}) {
    let query='', sort=options.sort || '', direction=-1, page=0;
    const pageSize=40;
    ctx.set('controls', `${options.prefix || ''}<input type="search" aria-label="搜索当前表格" placeholder="搜索名称 / 代码 / 行业"><span class="panel-caption">点击表头排序</span>`);
    const draw=()=>{
      let filtered=rows.filter(r=>Object.values(r).some(v=>typeof v !== 'object' && String(v ?? '').toLowerCase().includes(query.toLowerCase())));
      if (sort) filtered.sort((a,b)=>{
        const x=a[sort],y=b[sort];
        if (x == null) return y == null ? 0 : 1; if (y == null) return -1;
        return direction * (number(x) && number(y) ? Number(x)-Number(y) : String(x).localeCompare(String(y),'zh-CN'));
      });
      const pages=Math.max(1,Math.ceil(filtered.length/pageSize)); page=Math.min(page,pages-1);
      ctx.set('count', `${filtered.length.toLocaleString()} 条记录`);
      ctx.set('table', tableHTML(filtered.slice(page*pageSize,(page+1)*pageSize),columns,options.actionable!==false)+`<div class="table-footer"><span>第 ${page+1} / ${pages} 页 · — 表示缺失</span><div><button data-page="-1" ${page===0?'disabled':''}>上一页</button><button data-page="1" ${page===pages-1?'disabled':''}>下一页</button></div></div>`);
      if (ctx.live()) {state.rows=filtered;state.columns=columns;$('#export').disabled=!filtered.length;}
      ctx.el('table').querySelectorAll('[data-column]').forEach(label=>{const key=label.dataset.column,b=document.createElement('button');b.textContent=label.textContent+' ↕';b.dataset.sort=key;label.parentElement.setAttribute('aria-sort',sort===key?(direction===1?'ascending':'descending'):'none');label.replaceWith(b);b.onclick=()=>{direction=sort===key?-direction:-1;sort=key;draw();};});
      ctx.el('table').querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>{page+=Number(b.dataset.page);draw();});
    };
    ctx.el('controls').querySelector('input').oninput=e=>{query=e.target.value;page=0;draw();}; draw();
  }
  function report(ctx,d) {
    const sections=d.sections || d.report?.sections || [];
    ctx.set('visual', sections.length ? '<div class="report">'+sections.map((r,i)=>`<div class="report-section"><div class="report-index">${String(i+1).padStart(2,'0')}</div><div><h3>${esc(r.heading)}</h3><p>${esc(r.content)}</p><div class="report-source">${esc(r.kind || '观察')} · ${esc(r.source || '日线数据')}</div></div></div>`).join('')+'</div>' : empty('复盘数据暂未就绪'));
  }
  function standardMetrics(ctx,rows,noun='标的',unit='个') {
    const valid=rows.filter(r=>number(r.pct_chg));
    ctx.set('metrics',metric('覆盖'+noun,fmt(rows.length,0),unit,'当前数据范围')+metric('上涨样本',fmt(valid.filter(r=>r.pct_chg>0).length,0),unit,'涨跌幅 > 0','up')+metric('下跌样本',fmt(valid.filter(r=>r.pct_chg<0).length,0),unit,'涨跌幅 < 0','down')+metric('价格字段',fmt(rows.filter(r=>number(r.price ?? r.close)).length,0),'条','缺失数据不填零'));
  }
  async function render(ctx,d,meta) {
    if(window.MarketLive && MarketLive.render(ctx,d,{state,request,navigate,metric,dataTable})) return;
    if(window.ResearchDesk && await ResearchDesk.render(ctx,d,{state,request,navigate})) return;
    const rows=d.data_list || [];
    ctx.set('insight',context('读数方式','','先核对数据日期，再比较同口径样本。')+context('覆盖范围','',meta.note || '空值以 — 显示，保留真实零值。'));
    switch(ctx.tab) {
      case 'sentiment': {
        ctx.set('metrics',metric('上涨占比',fmt(d.breadth_pct ?? d.mood_index,1),'%','上涨 /（上涨 + 下跌）')+metric('全市场成交额',fmt(number(d.total_turnover)?d.total_turnover/1e8:null),'亿','日线累计成交')+metric('涨停 / 跌停',`${fmt(d.limit_up,0)} / ${fmt(d.limit_down,0)}`,'家','数据源涨跌停样本')+metric('最高连板',fmt(d.max_board,0),'板','当日涨停高度'));
        const total=(d.up_count || 0)+(d.flat_count || 0)+(d.down_count || 0);
        const breadth=`<div class="breadth"><div class="breadth-labels"><span>上涨 ${fmt(d.up_count,0)}</span><span>平盘 ${fmt(d.flat_count,0)}</span><span>下跌 ${fmt(d.down_count,0)}</span></div><div class="breadth-bar">${[d.up_count,d.flat_count,d.down_count].map(v=>`<span style="width:${total?(v||0)/total*100:0}%"></span>`).join('')}</div></div>`;
        ctx.set('insight',context('市场广度',fmt(d.breadth_pct ?? d.mood_index,1)+'%','上涨占比仅描述当日涨跌分布。')+breadth+context('封板质量',fmt(d.seal_rate,1)+'%','涨停 /（涨停 + 炸板）；缺失时不推算。')+context('连板结构',`${fmt(d.first_board,0)} 首板 · ${fmt(d.continuous_board,0)} 连板`,'关注下一交易日晋级样本的变化。'));
        const concepts=d.concepts || [];
        ctx.set('table',concepts.length?'<div class="heat-grid">'+concepts.map(r=>`<button class="heat-cell ${Number(r.pct_chg)>=0?'positive':'negative'}" data-concept="${esc(r.concept_code)}"><strong>${esc(r.concept_name || r.name)}</strong><span class="${tone(r.pct_chg)}">${pct(r.pct_chg)}</span></button>`).join('')+'</div>':empty('概念行情暂无覆盖','可在题材挖掘中浏览概念目录与成分。'));
        state.rows=concepts;state.columns=[['name','概念','text'],cols.pct];$('#export').disabled=!concepts.length;
        ctx.set('visual',loading);
        try {
          const e=await request('/api/stock_market_chart',{},ctx.date); if(!ctx.live())return;
          const points=e.data?.data_list || [];
          if(!points.length) {ctx.set('visual',empty('指数日线暂不可用'));break;}
          chart(ctx,{grid:{top:15,left:48,right:18,bottom:32},xAxis:{type:'category',data:points.map(r=>String(r.trade_date).slice(4)),axisLine:{lineStyle:{color:'#e5e9ed'}},axisLabel:{color:'#9ba5b3',fontSize:10}},yAxis:{type:'value',scale:true,axisLabel:{color:'#9ba5b3',fontSize:10},splitLine:{lineStyle:{color:'#f0f2f5'}}},series:[{type:'line',data:points.map(r=>r.close),showSymbol:false,lineStyle:{color:'#c69a61',width:2},areaStyle:{color:'#f6edde',opacity:.5}}]},'上证指数近期收盘点位');
          ctx.set('chart-caption',esc(points[0]?.trade_date+' — '+points.at(-1)?.trade_date));
        }catch(e){if(ctx.live())ctx.set('visual',empty('指数读取失败',e.message));}
        break;
      }
      case 'bidding':
        standardMetrics(ctx,rows);ctx.set('visual',bars([...rows].sort((a,b)=>(b.pct_chg||0)-(a.pct_chg||0)),'pct_chg','%'));
        ctx.set('chart-caption',esc(d.snapshot || '开盘快照'));
        ctx.set('insight',context('快照口径',d.snapshot || '待发布',meta.note)+context('回放范围','单一快照','当前未取得竞价过程序列，量额缺失时仅比较开盘缺口。'));
        dataTable(ctx,rows,[cols.stock,['pct_chg',meta.status==='derived'?'开盘缺口':'竞价涨幅','pct'],cols.price,cols.amount,['volume','竞价量 / 股','int'],cols.industry],{sort:'pct_chg'});break;
      case 'AbnScenarioV2': {
        const scenes=d.scenarios || [];
        ctx.set('metrics',metric('扫描规则',fmt(scenes.length,0),'类','日线可复核条件')+scenes.slice(0,3).map(s=>metric(s.name,fmt(s.count ?? s.stocks?.length,0),'家',s.rule || '规则观察')).join(''));
        ctx.set('visual',scenes.length?'<div class="scenario-grid">'+scenes.map((s,i)=>`<button class="scenario ${i===0?'active':''}" data-scene="${i}"><strong>${esc(s.name)}</strong><b>${fmt(s.count ?? s.stocks?.length,0)}</b><small>${esc(s.rule)}</small></button>`).join('')+'</div>':empty());
        const show=i=>{dataTable(ctx,scenes[i]?.stocks || [],[cols.stock,cols.pct,cols.turn,['volume_ratio','量比','num'],cols.amount,cols.industry]);ctx.el('visual').querySelectorAll('[data-scene]').forEach(b=>b.classList.toggle('active',Number(b.dataset.scene)===i));};
        ctx.el('visual').querySelectorAll('[data-scene]').forEach(b=>b.onclick=()=>show(Number(b.dataset.scene)));show(0);break;
      }
      case 'Ladder': {
        const lanes=d.lanes || [], stocks=lanes.flatMap(l=>l.stocks || []);
        ctx.set('metrics',metric('涨停样本',fmt(stocks.length,0),'家','当日已封板样本')+metric('最高高度',fmt(Math.max(0,...lanes.map(l=>l.board)),0),'板','连板高度')+metric('连板家数',fmt(stocks.filter(r=>(r.limit_times || 0)>1).length,0),'家','二板及以上')+metric('昨日样本日',d.previous_date || '—','','晋级分母所在日期'));
        ctx.set('visual',lanes.length?'<div class="lane-list">'+lanes.map(l=>`<div class="lane"><div><div class="lane-height">${fmt(l.board,0)} <small>板</small></div><div class="lane-stat">${l.stocks.length} 家 · ${number(l.promotion_rate)?fmt(l.promotion_rate,1)+'% 晋级':'晋级率 —'}</div></div><div class="stock-chips">${l.stocks.map(r=>`<button class="stock-chip" data-stock="${esc(r.ts_code || r.code)}">${esc(r.name)}<span>${esc(r.code)}</span></button>`).join('')}</div></div>`).join('')+'</div>':empty('暂无涨停梯队'));
        dataTable(ctx,lanes,[['board','目标高度 / 板','int'],['eligible','昨日候选 / 家','int'],['advanced','成功晋级 / 家','int'],['promotion_rate','晋级率 %','num']],{actionable:false});break;
      }
      case 'AiReview': {
        const m=d.metrics || {};
        ctx.set('metrics',metric('复盘日期',d.trade_date || '—','','按所选交易日生成')+metric('上涨占比',fmt(m.breadth_pct,1),'%','事实摘要')+metric('涨停家数',fmt(m.limit_up,0),'家','封板样本')+metric('生成方式','规则摘要','','未调用语言模型'));
        report(ctx,d);ctx.set('table','<ul class="notes-list">'+(d.sections || []).map(s=>`<li><strong>${esc(s.heading)}</strong> · ${esc(s.source || '日线数据')} · ${esc(s.kind || '观察')}</li>`).join('')+'</ul>');break;
      }
      case 'IntradayTimeline': {
        const events=d.events || rows;
        ctx.set('metrics',metric('封板事件',fmt(events.length,0),'条','有首次封板时间的记录')+metric('最早封板',events[0]?.time || '—','','按真实事件时间排序')+metric('最后封板',events.at(-1)?.time || '—','','非连续成交数据')+metric('事件口径','盘后重建','','分钟量能暂未接入'));
        ctx.set('visual',events.length?'<div class="event-list">'+events.map(r=>`<div class="event-row"><time class="event-time">${esc(r.time)}</time><div class="event-card"><strong>${esc(r.name)} · ${esc(r.event)}</strong><p>${esc(r.detail)}</p></div></div>`).join('')+'</div>':empty('所选日期暂无可重建事件'));
        dataTable(ctx,events,[['time','首次封板','text'],cols.stock,cols.pct,['limit_times','连板数','int'],['open_times','开板次数','int'],cols.industry]);break;
      }
      case 'IndexOption': renderOptions(ctx,d,meta);break;
      case 'DragonMap': {
        ctx.set('metrics',metric('强势候选',fmt(rows.length,0),'家','涨停样本')+metric('行业节点',fmt((d.nodes||[]).filter(r=>r.kind==='industry').length,0),'个','按行业聚类')+metric('最高连板',fmt(Math.max(0,...rows.map(r=>r.limit_times||0)),0),'板','排序第一维度')+metric('关系口径','行业归属','','不推定领涨传导'));
        if(d.nodes?.length) chart(ctx,{tooltip:{trigger:'item',renderMode:'richText'},series:[{type:'graph',layout:'circular',roam:false,label:{show:true,fontSize:10,color:'#65738a'},data:d.nodes.map(r=>({id:r.id,name:r.name,value:r.value,symbolSize:r.kind==='industry'?38:20,itemStyle:{color:r.kind==='industry'?'#d1a572':'#bdcfd8'},label:{position:'right'}})),links:d.links,lineStyle:{color:'#dce3e9',width:1.3},circular:{rotateLabel:false}}]},'行业与涨停候选归属关系图');else ctx.set('visual',empty());
        dataTable(ctx,rows,[cols.stock,['limit_times','连板数','int'],cols.amount,cols.pct,cols.industry]);break;
      }
      case 'Lhb': {
        const sorted=[...rows].sort((a,b)=>(b.net_amount||0)-(a.net_amount||0));
        ctx.set('metrics',metric('上榜记录',fmt(rows.length,0),'条','一个标的可有多个上榜原因')+metric('独立标的',fmt(new Set(rows.map(r=>r.code)).size,0),'家','按股票代码去重')+metric('净买入记录',fmt(rows.filter(r=>r.net_amount>0).length,0),'条','不合计重复上榜金额')+metric('最大单条净买',fmt(sorted[0]?.net_amount_yi),'亿','按单条披露记录'));
        ctx.set('visual',bars(sorted,'net_amount_yi','亿'));
        dataTable(ctx,sorted,[cols.stock,['pct_chg','涨跌幅','pct'],['net_amount_yi','净买入 / 亿','num'],['close','收盘','num'],['turnover','换手率 %','num'],['reason','上榜原因','text']],{sort:'net_amount_yi'});break;
      }
      case 'ConceptMining': renderConcepts(ctx,d);break;
      case 'Opinion':
        ctx.set('metrics',metric('观察卡片',fmt(rows.length,0),'条','基于行情事实')+metric('事实卡',fmt(rows.filter(r=>r.kind==='事实').length,0),'条','有明确数据依据')+metric('数据日期',d.trade_date || '—','','观察对应交易日')+metric('内容来源','规则观察','','外部观点尚未接入'));
        ctx.set('visual',rows.length?'<div class="note-cards">'+rows.map(r=>`<article class="note-card"><span class="badge derived">${esc(r.kind || '观察')}</span><h3>${esc(r.title)}</h3><p>${esc(r.content)}</p><footer>${esc(r.author)} · ${esc(r.date)}<br>${esc(r.counterpoint || '')}</footer></article>`).join('')+'</div>':empty());
        ctx.set('table','<ul class="notes-list"><li>观点与事实分开阅读，单日变化需要后续样本验证。</li><li>'+esc(meta.note || '外部研报尚未接入')+'</li></ul>');break;
      case 'CnThemeTracker': {
        ctx.set('metrics',metric('跟踪主线',fmt(rows.length,0),'条','行情覆盖的概念')+metric('走强',fmt(rows.filter(r=>r.stage==='走强').length,0),'条','五日收益 > 3%')+metric('回落',fmt(rows.filter(r=>r.stage==='回落').length,0),'条','五日收益 < −3%')+metric('周期窗口','5','交易日','截至所选日期'));
        const histories=rows.filter(r=>r.history?.length);
        if(histories.length){const dates=[...new Set(histories.flatMap(r=>r.history.map(p=>p.date)))].sort();chart(ctx,{legend:{type:'scroll',bottom:0,textStyle:{fontSize:10}},grid:{top:15,left:48,right:20,bottom:55},xAxis:{type:'category',data:dates,axisLabel:{fontSize:9}},yAxis:{type:'value',name:'起点 = 100',axisLabel:{fontSize:10},scale:true},series:histories.map(r=>({name:r.name,type:'line',showSymbol:false,data:dates.map(day=>{const p=r.history.find(p=>p.date===day);return p&&r.history[0].value?+(p.value/r.history[0].value*100).toFixed(2):null;})}))},'概念日线归一化走势');}else ctx.set('visual',empty('主线历史暂无覆盖','概念日线权限或行情缺失时不划分周期。'));
        dataTable(ctx,rows,[['name','主线','text'],['return_5d','五日收益 %','num'],['stage','阶段','text']],{actionable:false});break;
      }
      case 'CnFutures':
        standardMetrics(ctx,rows,'合约','份');ctx.set('visual',bars(rows,'volume','手'));dataTable(ctx,rows,[['name','合约','text'],cols.price,['pct_chg','相对昨结算','pct'],['volume','成交量 / 手','int'],['oi','持仓 / 手','int'],['oi_chg','增仓 / 手','int'],cols.amount],{prefix:'<select aria-label="期货交易所" id="futures-exchange">'+['CFFEX','DCE','SHFE','CZCE','INE','GFEX'].map(x=>`<option ${x===state.exchange?'selected':''}>${x}</option>`).join('')+'</select><button class="quiet-button" id="futures-options">查看本所期权链</button>'});
        $('#futures-exchange').onchange=e=>{state.exchange=e.target.value;load();};$('#futures-options').onclick=()=>openOptions(state.exchange);break;
      case 'UsTop30':
        standardMetrics(ctx,rows);ctx.set('visual',bars(rows,'pct_chg','%'));dataTable(ctx,rows,[['symbol','代码','text'],['price','收盘 / USD','num'],cols.pct,['volume','成交量 / 股','int']],{actionable:false});break;
      case 'UsAiReview':
        ctx.set('metrics',metric('美国交易日',d.trade_date || '—','','以源数据日期为准')+metric('活跃样本',fmt(rows.length,0),'个','成交量 Top30')+metric('内容来源','规则摘要','','未调用语言模型')+metric('报价频率','日线','','盘前与期权尚未接入'));
        report(ctx,d);dataTable(ctx,rows,[['symbol','代码','text'],['price','收盘 / USD','num'],cols.pct,['volume','成交量 / 股','int']],{actionable:false});break;
    }
  }
  function chainHTML(rows) {
    const pairs=new Map();
    for(const r of rows){if(!number(r.strike))continue;const key=[r.underlying,r.expiry,r.strike].join('|');if(!pairs.has(key))pairs.set(key,{strike:r.strike});const side=String(r.call_put).toUpperCase();if(side==='C'||side==='认购')pairs.get(key).call=r;if(side==='P'||side==='认沽')pairs.get(key).put=r;}
    if(!pairs.size)return empty('没有可配对的合约','缺少标的、行权价或认购认沽信息。');
    return '<div class="table-scroll"><table class="data-table chain"><thead><tr><th colspan="3">认购 CALL</th><th class="strike" rowspan="2">行权价</th><th colspan="3">认沽 PUT</th></tr><tr><th>成交 / 手</th><th>持仓 / 手</th><th>收盘</th><th>收盘</th><th>持仓 / 手</th><th>成交 / 手</th></tr></thead><tbody>'+[...pairs.values()].sort((a,b)=>a.strike-b.strike).map(r=>`<tr><td>${fmt(r.call?.volume,0)}</td><td>${fmt(r.call?.oi,0)}</td><td class="up" title="${esc(r.call?.ts_code || '')}">${fmt(r.call?.close)}</td><td class="strike">${fmt(r.strike)}</td><td class="down" title="${esc(r.put?.ts_code || '')}">${fmt(r.put?.close)}</td><td>${fmt(r.put?.oi,0)}</td><td>${fmt(r.put?.volume,0)}</td></tr>`).join('')+'</tbody></table></div>';
  }
  function optionSelector(host,rows,onChange) {
    const groups=[...new Set(rows.map(r=>[r.underlying,r.expiry].join('|')))];
    host.innerHTML='<label>标的 / 到期 <select aria-label="期权标的与到期日">'+groups.map(g=>`<option value="${esc(g)}">${esc(g.replace('|',' / '))}</option>`).join('')+'</select></label>';
    const draw=()=>onChange(rows.filter(r=>[r.underlying,r.expiry].join('|')===host.querySelector('select').value));
    host.querySelector('select').onchange=draw;draw();
  }
  function renderOptions(ctx,d,meta) {
    const rows=d.options || d.data_list || [], calls=rows.filter(r=>['C','认购'].includes(r.call_put)), puts=rows.filter(r=>['P','认沽'].includes(r.call_put));
    const sum=(items,key)=>items.reduce((s,r)=>s+(Number(r[key])||0),0);
    const cv=sum(calls,'volume'),pv=sum(puts,'volume');
    ctx.set('metrics',metric('期权合约',fmt(rows.length,0),'份','当前交易所样本')+metric('认购成交',fmt(cv,0),'手','日线合计')+metric('认沽成交',fmt(pv,0),'手','日线合计')+metric('成交量 PCR',cv?fmt(pv/cv):'—','','认沽成交 / 认购成交'));
    ctx.set('visual',bars([{name:'认购成交',value:cv},{name:'认沽成交',value:pv},{name:'认购持仓',value:sum(calls,'oi')},{name:'认沽持仓',value:sum(puts,'oi')}],'value','手'));
    if(!rows.length){ctx.set('table',empty('期权链未就绪',meta.note));return;}
    optionSelector(ctx.el('controls'),rows,selected=>{ctx.set('table',chainHTML(selected));ctx.set('count',selected.length+' 份合约');state.rows=selected;state.columns=[['ts_code','合约','text'],['underlying','标的','text'],['expiry','到期','text'],['call_put','方向','text'],['strike','行权价','num'],['close','收盘','num'],['volume','成交手','int'],['oi','持仓手','int']];$('#export').disabled=!selected.length;});
  }
  function renderConcepts(ctx,d) {
    const rows=d.data_list || [],selected=new Set();let query='',revision=0;
    ctx.set('metrics',metric('概念目录',fmt(rows.length,0),'个','当前目录')+metric('行情覆盖',fmt(rows.filter(r=>number(r.pct_chg)).length,0),'个','有所选日涨幅')+metric('交集概念','最多 3','','点击概念选择 / 取消')+metric('成分口径','当前成分','','不作为历史成分回测'));
    ctx.set('controls','<input aria-label="搜索概念" placeholder="搜索概念名称"><span id="concept-selection" class="panel-caption">选择题材后查看成分交集</span>');
    const draw=()=>{const filtered=rows.filter(r=>String(r.concept_name||r.name).includes(query));ctx.set('visual','<div class="theme-picker">'+filtered.slice(0,80).map(r=>`<button data-pick="${esc(r.concept_code)}" class="${selected.has(r.concept_code)?'active':''}" aria-pressed="${selected.has(r.concept_code)}">${esc(r.concept_name||r.name)}${number(r.pct_chg)?' · '+pct(r.pct_chg):''}</button>`).join('')+'</div>'+`<p class="table-notice">${filtered.length} 个匹配 · 显示前 80 个，可搜索定位</p>`);ctx.el('visual').querySelectorAll('[data-pick]').forEach(b=>b.onclick=async()=>{const c=b.dataset.pick;if(selected.has(c))selected.delete(c);else if(selected.size<3)selected.add(c);else {$('#concept-selection').textContent='最多选择三个，请先取消一个';return;}draw();const rev=++revision;state.rows=[];state.columns=[];$('#export').disabled=true;$('#concept-selection').textContent=selected.size?[...selected].join(' ∩ '):'选择题材后查看成分交集';if(!selected.size){ctx.set('table',empty('选择一个或多个概念'));return;}ctx.set('table',loading);try{const e=await request('/api/concept_cross/members',{concept_code:[...selected].join(',')},ctx.date);if(!ctx.live()||rev!==revision)return;const members=e.data?.data_list||[];ctx.set('table',`<div class="table-notice">${esc(e._meta?.note || '')} · ${members.length} 家</div>`+tableHTML(members,[cols.stock,cols.pct,cols.price,cols.amount,cols.industry]));state.actualDate=e.data?.trade_date||e._meta?.as_of||null;state.provenance={source:e._meta?.source||'',status:e._mock?'mock':e._meta?.status||'partial'};state.rows=members;state.columns=[cols.stock,cols.pct,cols.price,cols.amount,cols.industry];$('#export').disabled=!members.length;}catch(e){if(ctx.live()&&rev===revision)ctx.set('table',empty('成分读取失败',e.message));}});};
    ctx.el('controls').querySelector('input').oninput=e=>{query=e.target.value;draw();};ctx.set('table',empty('先选择题材','点击上方概念查看成分；选择多个概念查看共同成分。'));draw();
  }
  let detailEpoch=0;
  function showDialog(title) {$('#detail-title').textContent=title;$('#detail-body').innerHTML=loading;if(!$('#detail-dialog').open)$('#detail-dialog').showModal();return ++detailEpoch;}
  async function openStock(code) {
    const from=state.tab, date=state.date, epoch=showDialog((from==='Lhb'?'龙虎榜席位 · ':'标的明细 · ')+code);
    try {
      if(from==='Lhb') {
        const e=await request('/api/lhb/seats',{ts_code:code},date);if(epoch!==detailEpoch)return;
        $('#detail-body').innerHTML=`<p class="detail-meta">${esc(e.data?.trade_date || '')} · ${esc(e._meta?.note || '')}</p>`+tableHTML(e.data?.data_list||[],[['seat','席位','text'],['side','方向','text'],['buy_yi','买入 / 亿','num'],['sell_yi','卖出 / 亿','num'],['net_buy_yi','净买入 / 亿','num'],['reason','上榜原因','text']],false);
      }else {
        const e=await request('/api/filter_table',{limit:'10000'},date);if(epoch!==detailEpoch)return;
        const row=(e.data?.data_list||[]).filter(r=>r.ts_code===code||r.code===code);
        $('#detail-body').innerHTML=`<p class="detail-meta">日线行情 · ${esc(e.data?.trade_date || '')} · 未复权价格</p>`+tableHTML(row,[cols.stock,cols.price,cols.pct,cols.amount,cols.turn,cols.industry],false);
      }
    }catch(e){if(epoch===detailEpoch)$('#detail-body').innerHTML=empty('读取失败',e.message);}
  }
  async function openOptions(exchange) {
    const epoch=showDialog(exchange+' · 期权链'),date=state.date;
    try {const e=await request('/api/cn_futures/hot_options/detail',{exchange},date);if(epoch!==detailEpoch)return;const rows=e.data?.options||e.data?.data_list||[];if(!rows.length){$('#detail-body').innerHTML=empty('暂无期权日线',e._meta?.note);return;}$('#detail-body').innerHTML='<div id="dialog-options" class="table-controls"></div><div id="dialog-chain"></div>';optionSelector($('#dialog-options'),rows,s=>{$('#dialog-chain').innerHTML=chainHTML(s);});}catch(e){if(epoch===detailEpoch)$('#detail-body').innerHTML=empty('期权读取失败',e.message);}
  }
  async function load(prefetched=null) {
    ++state.epoch;const ctx=current();if($('#detail-dialog').open)$('#detail-dialog').close();state.charts.forEach(c=>c.dispose());state.charts=[];state.rows=[];state.columns=[];
    ctx.section.dataset.ready='false';ctx.section.dataset.source='loading';$('#export').disabled=true;$('#refresh').disabled=true;
    ['metrics','controls','table','chart-caption'].forEach(s=>ctx.set(s,''));ctx.set('visual',loading);ctx.set('status','正在核对数据与交易日…');ctx.set('insight',context('正在读取','','读取完成后会显示数据来源、实际日期与覆盖范围。'));
    try {
      const liveMode=ctx.date==='latest'&&window.MarketLive?.tabs.includes(ctx.tab);
      const view=['sentiment','bidding','Ladder'].includes(ctx.tab)?ctx.tab:'research';
      const e=prefetched || (liveMode?await request('/api/mood_summary',{view:ctx.tab},ctx.date):window.ResearchDesk?.tabs.includes(ctx.tab)?await ResearchDesk.waitData(CONFIG[ctx.tab][0],{view},{state,request,navigate},ctx):await request(CONFIG[ctx.tab][0],ctx.tab==='CnFutures'?{exchange:state.exchange}:{},ctx.date));
      if(!e)return;
      if(!ctx.live())return;const {data,meta,kind}=status(ctx,e);state.snapshotId=data.snapshot_id || null;
      if(kind==='unavailable'){ctx.set('metrics',metric('数据状态','待就绪','','未使用模拟数据替代')+metric('选择日期',ctx.date==='latest'?'最新可用':ctx.date)+metric('来源',meta.source||'—')+metric('操作','可重试','','使用顶部刷新按钮'));ctx.set('visual',empty('数据暂未就绪',meta.note));ctx.set('insight',context('覆盖状态','',meta.note));ctx.set('table',empty('暂无明细'));}
      else await render(ctx,data,meta);
    }catch(e){if(!ctx.live())return;ctx.section.dataset.source='unavailable';ctx.set('status','读取失败 · 可点击刷新重试');ctx.set('visual',empty('连接暂时中断',e.name==='AbortError'?'请求超时，请重试。':e.message));ctx.set('table',empty('暂无明细'));}
    finally{if(ctx.live()){ctx.section.dataset.ready='true';$('#refresh').disabled=false;if(embedded)post('streamlit:setFrameHeight',{height:Math.min(1700,Math.max(900,document.body.scrollHeight))});}}
  }
  function locationRoute() {
    return {tab:location.hash.slice(1),date:cleanDate(new URL(location.href).searchParams.get('date'))};
  }
  function navigate(tab, updateHash=true, options={}) {
    if(!CONFIG[tab])tab='sentiment';
    const nextDate = options.date === undefined ? state.date : cleanDate(options.date);
    const changed = tab !== state.tab || nextDate !== state.date;
    if(initialized && changed) {
      scrollPositions[state.tab+':'+state.date] = window.scrollY;
      if(options.remember !== false)routeTrail.push({tab:state.tab,date:state.date});
    }
    state.tab=tab;state.date=nextDate;initialized=true;
    const market=tab.startsWith('Us')?'us':'cn';state[market==='us'?'lastUs':'lastCn']=tab;
    document.querySelectorAll('.tab-content').forEach(el=>el.hidden=el.id!==tab+'-tab');
    document.querySelectorAll('[data-tab]').forEach(b=>{const on=b.dataset.tab===tab;b.classList.toggle('active',on);b.setAttribute('aria-selected',String(on));b.tabIndex=on?0:-1;});
    const currentButton=document.querySelector('[data-tab="'+CSS.escape(tab)+'"]');
    const group=currentButton.closest('[data-nav-section]').dataset.navSection;
    groupMemory[group]=tab;
    document.querySelectorAll('.nav-group').forEach(b=>{const on=b.dataset.navGroup===group;b.classList.toggle('active',on);b.setAttribute('aria-pressed',String(on));});
    document.querySelectorAll('.tab-buttons').forEach(n=>n.hidden=n.dataset.navSection!==group);
    $('#current-title').textContent=currentButton.textContent;
    $('#current-group').textContent=document.querySelector('[data-nav-group="'+group+'"] span').textContent;
    $('#workspace-back').disabled=!routeTrail.length;
    $('#trade-date').value=state.date==='latest'?'':state.date;
    if(!embedded){
      const url=new URL(location.href);url.hash=tab;url.searchParams.set('date',state.date);
      if(url.href!==location.href)history[updateHash?'pushState':'replaceState']({tab,date:state.date},'',url);
    }
    persistContext();
    if(options.notify!==false)notifyRoute();
    document.dispatchEvent(new CustomEvent('qp:main-tab-changed',{detail:{tabName:tab}}));
    const target=state.tab+':'+state.date;
    return load().then(()=>{
      if(state.tab+':'+state.date!==target)return;
      if(!embedded)window.scrollTo(0,scrollPositions[target]||0);
      else if(changed){
        window.scrollTo(0,0);
        // The host scrolls independently of its component. Show the task header
        // when a content link or host command opens another research view.
        try { window.frameElement?.closest('[data-testid="stMain"]')?.scrollTo(0,0); } catch (_) {}
      }
    });
  }
  function changeDate(date) {return navigate(state.tab,true,{date});}
  function goBack() {
    if(!embedded && routeTrail.length){history.back();return;}
    const previous=routeTrail.pop();
    if(previous)return navigate(previous.tab,true,{date:previous.date,remember:false});
  }
  function csvCell(value) {let s=String(value??'');if(typeof value==='string'&&/^[\s]*[=+@\-]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';}
  function exportCSV() {
    if(!state.rows.length)return;
    const content='\ufeff'+[['数据日期','数据源','数据状态',...state.columns.map(c=>c[1])],...state.rows.map(r=>[state.actualDate,state.provenance?.source,labels[state.provenance?.status] || '',...state.columns.map(c=>typeof c[3]==='function'?c[3](r):r[c[0]])])].map(r=>r.map(csvCell).join(',')).join('\r\n');
    const url=URL.createObjectURL(new Blob([content],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='QuantPlay-'+state.tab+'-'+(state.actualDate||state.date)+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
  }
  document.querySelectorAll('[data-tab]').forEach(b=>{b.onclick=()=>navigate(b.dataset.tab);b.onkeydown=e=>{if(!['ArrowDown','ArrowUp','ArrowRight','ArrowLeft','Home','End'].includes(e.key))return;e.preventDefault();const items=[...b.parentElement.querySelectorAll('[data-tab]')],idx=items.indexOf(b);const next=e.key==='Home'?0:e.key==='End'?items.length-1:(idx+(['ArrowUp','ArrowLeft'].includes(e.key)?-1:1)+items.length)%items.length;items[next].focus();navigate(items[next].dataset.tab);};});
  document.querySelectorAll('[data-nav-group]').forEach(b=>b.onclick=()=>{
    const group=b.dataset.navGroup,first=document.querySelector('[data-nav-section="'+CSS.escape(group)+'"] [data-tab]');
    return navigate(groupMemory[group]||first.dataset.tab);
  });

  $('#trade-date').onchange=e=>changeDate(e.target.value || 'latest');
  $('#latest-date').onclick=()=>changeDate('latest');
  $('#refresh').onclick=()=>{requestCache.clear();load();};$('#export').onclick=exportCSV;$('#workspace-back').onclick=goBack;
  $('#close-detail').onclick=()=>{$('#detail-dialog').close();++detailEpoch;};$('#detail-dialog').addEventListener('cancel',()=>++detailEpoch);
  document.addEventListener('click',async e=>{const stock=e.target.closest('[data-stock]');if(stock)openStock(stock.dataset.stock);const concept=e.target.closest('[data-concept]');if(concept){const code=concept.dataset.concept;await navigate('ConceptMining');if(state.tab==='ConceptMining')document.querySelector(`[data-pick="${CSS.escape(code)}"]`)?.click();}});
  window.addEventListener('resize',()=>state.charts.forEach(c=>c.resize()));
  // Poll the small shared file; only redraw after a new five-minute snapshot.
  // Hidden tabs, historical views, open details and active input keep their state.
  let autoBusy=false;
  async function autoRefresh(){
    if(autoBusy||document.hidden||state.date!=='latest'||!window.MarketLive?.tabs.includes(state.tab)||$('#refresh').disabled||$('#detail-dialog').open||/INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName||''))return;
    autoBusy=true;const tab=state.tab,epoch=state.epoch;
    try{
      const e=await request('/api/mood_summary',{view:tab},'latest');
      if(epoch!==state.epoch)return;
      if(e.data?.snapshot_id&&e.data.snapshot_id!==state.snapshotId)await load(e);
      else if(e.data?.intraday){status(current(),e);const s=current().el('insight');if(e.data.stale)s.classList.add('live-delayed');}
    }catch(_){}finally{autoBusy=false;}
  }
  setInterval(autoRefresh,60000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)autoRefresh();});
  function restoreURL() {
    const route=locationRoute();
    if(!CONFIG[route.tab]||(route.tab===state.tab&&route.date===state.date))return;
    const previous=routeTrail.at(-1),back=previous?.tab===route.tab&&previous?.date===route.date;
    if(back)routeTrail.pop();
    navigate(route.tab,false,{date:route.date,remember:!back});
  }
  window.addEventListener('popstate',restoreURL);
  window.addEventListener('hashchange',restoreURL);
  window.QuantWorkbench={navigate,reload:load,changeDate,goBack,config:CONFIG,state,fmt,csvCell,chainHTML,request};
  if(embedded){post('streamlit:componentReady',{apiVersion:1});post('streamlit:setFrameHeight',{height:1200});}
  else {
    const route=locationRoute(),hasURL=CONFIG[route.tab];
    navigate(hasURL?route.tab:(CONFIG[savedContext.tab]?savedContext.tab:'sentiment'),false,
      {date:hasURL||new URL(location.href).searchParams.has('date')?route.date:cleanDate(savedContext.date),remember:false});
  }
})();
