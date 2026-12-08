/* QuantPlay research workspace. Original UI; every derived field has a definition. */
(() => {
  'use strict';
  const tabs = ['sentiment','bidding','AbnScenarioV2','Ladder','AiReview','IntradayTimeline','DragonMap','ConceptMining','Opinion','CnThemeTracker'];
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const valid=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v));
  const fmt=(v,n=2)=>valid(v)?Number(v).toLocaleString('zh-CN',{maximumFractionDigits:n,minimumFractionDigits:n}):'—';
  const signed=v=>valid(v)?(v>0?'+':'')+fmt(v)+'%':'—';
  const tone=v=>!valid(v)||+v===0?'flat':v>0?'rise':'fall';
  const heat=v=>!valid(v)?'':Math.abs(v)>=9?'hot':Math.abs(v)>=5?'warm':'soft';
  const pct=v=>`<span class="quote ${tone(v)} ${heat(v)}">${signed(v)}</span>`;
  const date=v=>v?String(v).replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3'):'—';
  const chip=(v,cls='')=>`<span class="desk-chip ${cls}">${esc(v)}</span>`;
  const memory={modes:{},theme:'',concepts:[],follows:new Set(),columnSets:{}};
  try{memory.follows=new Set(JSON.parse(localStorage.getItem('qp-research-follows')||'[]'));memory.columnSets=JSON.parse(localStorage.getItem('qp-research-columns')||'{}');}catch(e){}
  let tableStates={};
  try{tableStates=JSON.parse(sessionStorage.getItem('qp-research-table-state')||'{}');}catch(_){}
  function saveTables(){try{sessionStorage.setItem('qp-research-table-state',JSON.stringify(tableStates));}catch(_){}}
  let detailVersion=0,detailCleanup=()=>{};
  const columns=[
    {key:'name',label:'标的 / 代码',fixed:true,cell:r=>`<button class="desk-stock" data-research-stock="${esc(r.ts_code)}">${esc(r.name)}</button><small>${esc(r.code)}</small>`},
    {key:'rank_history',label:'近10日偏离排名',group:'历史',cell:r=>`<div class="rank-strip">${(r.rank_history||[]).map(h=>`<span title="${esc(date(h.date))} · ${h.rank??'未参与'}" class="${h.rank&&h.rank<=10?'rank-top':h.rank&&h.rank<=50?'rank-high':''}">${h.rank&&h.rank<=100?h.rank:'·'}</span>`).join('')}</div>`},
    {key:'dev10',label:'10日偏离',group:'历史',cell:r=>pct(r.dev10)},
    {key:'dev30',label:'30日偏离',group:'历史',cell:r=>pct(r.dev30)},
    {key:'down10',label:'10日向下极值',group:'异动',hidden:true,cell:r=>pct(r.down10)},
    {key:'down30',label:'30日向下极值',group:'异动',hidden:true,cell:r=>pct(r.down30)},
    {key:'margin30',label:'30日触线余量',group:'异动',hidden:true,cell:r=>valid(r.margin30)?fmt(r.margin30)+'pp':'—'},
    {key:'primary_theme',label:'题材归因',group:'题材',cell:r=>`<button class="theme-link" data-theme-filter="${esc(r.primary_theme)}">${esc(r.primary_theme)}</button>`},
    {key:'previous_theme',label:'昨日题材',group:'题材',hidden:true,cell:r=>esc(r.previous_theme||'—')},
    {key:'prev_boards',label:'昨日连板',group:'连板',hidden:true,cell:r=>r.prev_boards||'—'},
    {key:'prev_pct',label:'昨日涨幅',group:'行情',hidden:true,cell:r=>pct(r.prev_pct)},
    {key:'prev_seal_ratio',label:'昨日封流比',group:'封板',hidden:true,cell:r=>valid(r.prev_seal_ratio)?fmt(r.prev_seal_ratio)+'%':'—'},
    {key:'prev_time',label:'昨日首封',group:'封板',hidden:true,cell:r=>esc(r.prev_time||'—')},
    {key:'last_time',label:'末次封板',group:'封板',hidden:true,cell:r=>esc(r.last_time||'—')},
    {key:'reset_date',label:'严重异动公告重置',group:'异动',hidden:true,cell:r=>esc(date(r.reset_date))},
    {key:'margin10',label:'10日触线余量',group:'异动',cell:r=>`<span class="${r.price_trigger?'attention':''}">${valid(r.margin10)?fmt(r.margin10)+'pp':'—'}</span>`},
    {key:'boards',label:'连板 昨→今',group:'连板',cell:r=>`<span class="prior">${r.prev_boards||'·'}</span> <b class="${r.boards>1?'attention':''}">${r.boards||({Z:'炸',D:'跌'}[r.limit_status]||'·')}</b>`},
    {key:'open_pct',label:'今开',group:'行情',cell:r=>pct(r.open_pct)},
    {key:'pct_chg',label:'今收',group:'行情',cell:r=>pct(r.pct_chg)},
    {key:'open_close_pp',label:'开收差',group:'行情',cell:r=>valid(r.open_close_pp)?`<span class="${tone(r.open_close_pp)}">${fmt(r.open_close_pp)}pp</span>`:'—'},
    {key:'seal_yi',label:'封单 / 亿',group:'封板',cell:r=>valid(r.seal_yi)?chip(fmt(r.seal_yi),'seal'):'—'},
    {key:'seal_ratio',label:'封流比 今 / 昨',group:'封板',cell:r=>`<b class="blue">${valid(r.seal_ratio)?fmt(r.seal_ratio,1)+'%':'—'}</b> <span class="prior">${valid(r.prev_seal_ratio)?fmt(r.prev_seal_ratio,1)+'%':'—'}</span>`},
    {key:'first_time',label:'首封 / 昨首封',group:'封板',cell:r=>`${esc(r.first_time||'—')}<small>${esc(r.prev_time||'—')}</small>`},
    {key:'price',label:'价格',group:'行情',cell:r=>fmt(r.price)},
    {key:'free_cap_yi',label:'自由流值 / 亿',group:'量能',cell:r=>`<span class="violet">${fmt(r.free_cap_yi,1)}</span>`},
    {key:'amount_yi',label:'成交额 / 亿',group:'量能',hidden:true,cell:r=>fmt(r.amount_yi)},
    {key:'turnover_rate',label:'换手',group:'量能',cell:r=>valid(r.turnover_rate)?fmt(r.turnover_rate)+'%':'—'},
    {key:'open_times',label:'开板次数',group:'封板',hidden:true,cell:r=>fmt(r.open_times,0)},
    {key:'shock_count',label:'10日异动公告',group:'异动',hidden:true,cell:r=>r.shock_count?chip(r.shock_count+' 次','amber'):'—'},
    {key:'benchmark',label:'偏离基准',group:'异动',hidden:true,cell:r=>esc(r.benchmark)},
    {key:'reason',label:'最近归因 / 日期',group:'题材',cell:r=>`<span class="reason-text" title="${esc(r.reason)}">${esc(r.reason||'暂无已披露归因')}</span><small>${esc(r.reason_source||'')} ${esc(date(r.reason_date))}</small>`},
  ];
  function title(ctx,main,sub){ctx.section.querySelector('h1').textContent=main;ctx.section.querySelector('.page-heading p').textContent=sub;}
  function panelTitle(ctx,kind,text){ctx.section.querySelector('.'+kind+'-panel h2').textContent=text;}
  function metric(label,value,note=''){return `<div class="metric"><span class="metric-label">${esc(label)}</span><strong class="metric-number">${esc(value)}</strong><small class="metric-note">${esc(note)}</small></div>`;}
  function empty(text){return `<div class="desk-empty">${esc(text)}</div>`;}
  function bindStock(host,api){host.querySelectorAll('[data-research-stock]').forEach(b=>b.onclick=()=>openStock(b.dataset.researchStock,api));}
  function chart(host,options,api,height=260){host.style.height=height+'px';const c=echarts.init(host);c.setOption({animation:false,textStyle:{fontFamily:'Microsoft YaHei, Segoe UI'},tooltip:{trigger:'axis',renderMode:'richText'},...options});api.state.charts.push(c);return c;}
  const average=(rows,key)=>{const values=rows.map(r=>r[key]).filter(valid).map(Number);return values.length?values.reduce((s,v)=>s+v,0)/values.length:null;};
  const rate=(a,b)=>b?fmt(a/b*100)+'%':'—';
  const nearUpper=r=>!r.price_trigger&&['margin10','margin30'].some(k=>valid(r[k])&&r[k]>=0&&r[k]<=20);
  function setMetrics(ctx,items){ctx.set('metrics',items.map(v=>metric(...v)).join(''));}
  function summaries(ctx,d){
    const h=d.history?.at(-1)||{},rows=d.data_list||[],prior=rows.filter(r=>r.prev_limit==='U'),up=rows.filter(r=>r.limit_status==='U'),ranked=rows.filter(r=>valid(r.dev10)),themes=d.themes||[];
    const choices={
      bidding:[['昨日涨停样本',prior.length+' 只',d.previous_date+' → '+d.trade_date],['高开占比',rate(prior.filter(r=>r.open_pct>0).length,prior.filter(r=>valid(r.open_pct)).length),'昨日涨停且今开有值'],['平均开盘缺口',signed(average(prior,'open_pct')),'等权 · 相对昨收'],['收盘再封板',rate(prior.filter(r=>r.limit_status==='U').length,prior.length),'昨日涨停样本的今日表现']],
      Ladder:[['今日高度',h.high_board+' 板','源端连板口径'],['首板 / 连板',up.filter(r=>r.boards===1).length+' / '+up.filter(r=>r.boards>1).length,'涨停名单内分层'],['昨日样本晋级',rate(prior.filter(r=>r.boards===r.prev_boards+1&&r.limit_status==='U').length,prior.length),'同股昨日N板 → 今日N+1板'],['炸板 / 跌停',(h.broken??'—')+' / '+(h.limit_down??'—'),'观察失败端反馈']],
      AbnScenarioV2:[['价格条件已触线',ranked.filter(r=>r.price_trigger).length+' 只','当前研究池 · 含向上/向下'],['向上距线≤20pp',ranked.filter(nearUpper).length+' 只','未触线 · 10日或30日窗口'],['当日异动披露',(d.disclosures||[]).filter(r=>date(r.trade_date)===d.trade_date).length+' 条','源端普通/严重公告记录'],['有效排名覆盖',fmt(d.rank_coverage?.at(-1)?.ranked,0)+' 只','当前名称与连续历史校验']],
      CnThemeTracker:[['跟踪归因标签',themes.length+' 个','近11日披露样本'],['样本涨停增加',themes.filter(t=>t.stage==='增强').length+' 个','同一组样本与昨日比较'],['今日有涨停',themes.filter(t=>t.up>0).length+' 个','一股可多题材'],['已关注',themes.filter(t=>memory.follows.has(t.name)).length+' 个','当前浏览器保存']],
      ConceptMining:[['产业题材目录',d.catalog.filter(c=>c.category!=='属性板块').length+' 个','当前目录快照'],['属性板块目录',d.catalog.filter(c=>c.category==='属性板块').length+' 个','持股、风格等独立筛选'],['交集条件','最多 3 项','仅保留共同成员'],['行情日期',d.trade_date,'当前成分 × 所选日行情']],
      AiReview:[['成交较昨',signed(h.amount_change_pct),fmt(h.amount_yi,0)+'亿元'],['上涨占比',rate(h.up,h.total),'全部有效日线样本'],['封板成功率',valid(h.seal_rate)?fmt(h.seal_rate,1)+'%':'—','涨停 / 涨停与炸板之和'],['带归因涨停',up.filter(r=>r.reason_date?.replaceAll('-','')===d.trade_date.replaceAll('-','')).length+' 只','当日归因证据']],
    };
    setMetrics(ctx,choices[ctx.tab]||[['沪深京成交额',fmt(h.amount_yi,0)+' 亿',signed(h.amount_change_pct)+' 较昨'],['涨 / 跌',`${fmt(h.up,0)} / ${fmt(h.down,0)}`,'有效日线样本 '+fmt(h.total,0)],['涨停 / 跌停',`${fmt(h.limit_up,0)} / ${fmt(h.limit_down,0)}`,'炸板 '+fmt(h.broken,0)],['偏离排名覆盖',fmt(d.rank_coverage?.at(-1)?.ranked,0)+' 只','对应分类指数 · 历史独立排名']]);
  }
  function context(ctx,d){const purpose={bidding:'昨日涨停样本 → 今开 → 今收；按开盘承接分组',Ladder:'同股昨今连板晋级；首板与晋级失败分别观察',AbnScenarioV2:'价格阈值、窗口余量与已披露公告分别核对',DragonMap:'同题材内分别按连板、成交容量、排名持续性比较',AiReview:'事实、归因和下一日验证条件；按证据组织复盘',Opinion:'个人研究记录与复核状态，保存在当前浏览器',CnThemeTracker:'同一披露样本的涨停数变化，不能等同完整题材指数',ConceptMining:'当前成分与历史行情组合，不能替代历史时点成分',IntradayTimeline:'分钟行情与首次封板同轴；归因为盘后资料',sentiment:'市场广度与量能的十日对照'};ctx.set('insight',`<div class="research-context"><b>研究口径</b><span>${esc(purpose[ctx.tab]||d.scope)}</span><span>行情 ${esc(d.trade_date)}</span><span>${Object.keys(d.source_errors||{}).length?'部分源缺失，详见覆盖范围':'数据来源与定义见下方口径'}</span></div>`);}
  function historyTable(rows){return `<div class="desk-scroll"><table class="matrix history-matrix"><thead><tr>${['日期','成交额 / 亿','较昨','上涨','下跌','涨 ≥5%','跌 ≤−5%','回升 ≥5pp','回撤 ≥5pp','涨停','跌停','炸板','封板率','高度'].map(x=>`<th>${x}</th>`).join('')}</tr></thead><tbody>${[...rows].reverse().map(r=>`<tr><th>${esc(date(r.date).slice(5))}</th><td>${fmt(r.amount_yi,0)}</td><td>${pct(r.amount_change_pct)}</td><td class="rise">${r.up}</td><td class="fall">${r.down}</td><td>${r.up5}</td><td>${r.down5}</td><td>${r.long_leg}</td><td>${r.drawdown}</td><td class="rise">${fmt(r.limit_up,0)}</td><td class="fall">${fmt(r.limit_down,0)}</td><td>${fmt(r.broken,0)}</td><td>${fmt(r.seal_rate,1)}%</td><td>${fmt(r.high_board,0)}</td></tr>`).join('')}</tbody></table></div>`;}
  function themeMatrix(d,api,ctx){return `<div class="desk-scroll"><table class="matrix theme-matrix"><thead><tr>${['关注','题材','样本数','10日披露活跃度','成交额 / 亿','均开','均收','样本涨停 今/昨','封单 / 亿','跌停','强度变化','代表股'].map(x=>`<th>${x}</th>`).join('')}</tr></thead><tbody>${d.themes.slice(0,ctx.tab==='sentiment'?28:400).map(r=>`<tr><td><button data-follow="${esc(r.name)}" class="follow ${memory.follows.has(r.name)?'selected':''}" aria-label="关注${esc(r.name)}">${memory.follows.has(r.name)?'★':'☆'}</button></td><th><button data-theme="${esc(r.name)}" class="theme-link">${esc(r.name)}</button></th><td>${r.count}</td><td><div class="activity-strip">${(r.activity||[]).map(a=>`<i style="height:${4+24*a.count/Math.max(1,...r.activity.map(x=>x.count))}px" title="${esc(date(a.date))} · ${a.count} 条披露">${a.count||''}</i>`).join('')}</div></td><td>${fmt(r.amount_yi,1)}</td><td>${pct(r.average_open)}</td><td>${pct(r.average_pct)}</td><td><b class="rise">${r.up}</b> / ${r.prev_up}</td><td>${chip(fmt(r.seal_yi,1),'seal')}</td><td class="fall">${r.down||'·'}</td><td>${chip(r.stage,r.stage==='增强'?'red':r.stage==='降温'?'green':'amber')}</td><td>${esc(r.leader)}</td></tr>`).join('')}</tbody></table></div>`;}
  function bindThemes(host,d,api,ctx){host.querySelectorAll('[data-theme]').forEach(b=>b.onclick=()=>{memory.theme=b.dataset.theme;api.navigate('CnThemeTracker');});host.querySelectorAll('[data-follow]').forEach(b=>b.onclick=()=>{const name=b.dataset.follow;if(memory.follows.has(name))memory.follows.delete(name);else memory.follows.add(name);try{localStorage.setItem('qp-research-follows',JSON.stringify([...memory.follows]));}catch(e){}b.textContent=memory.follows.has(name)?'★':'☆';b.classList.toggle('selected',memory.follows.has(name));});}
  const modes=[['leaders','前排强度'],['up','今日涨停'],['yesterday','昨日涨停'],['down','今日跌停'],['broken','炸板回落'],['all','全部样本']];
  function stockTable(ctx,d,api,{mode='leaders',rows=d.data_list,toolbar=true,filters=null,defaultColumns=null,initialSort=null,groupDefault=false,scope=''}={}){
    const choices=filters||modes.map(([key,label])=>({key,label})),preference=ctx.tab+':purpose-v3';
    const stateKey=ctx.tab+':'+scope,saved=tableStates[stateKey]||{};
    let selected=saved.selected||memory.modes[preference]||mode,query=saved.query||'',page=saved.page||0,market=saved.market||'all',group=saved.group??groupDefault,theme=saved.theme||'';
    if(!choices.some(c=>c.key===selected))selected=choices[0]?.key||'all';
    const modeSort=k=>k==='up'?['boards',-1]:k==='down'?['pct_chg',1]:k==='broken'?['open_close_pp',1]:k==='yesterday'?['open_pct',-1]:['dev10',-1];let sort=modeSort(selected);
    sort=saved.sort||choices.find(c=>c.key===selected)?.sort||initialSort||sort;
    const defaults=defaultColumns||columns.filter(c=>!c.hidden).map(c=>c.key);
    let visible=new Set(memory.columnSets[preference]||defaults);
    visible.add('name');
    const controls=ctx.el('controls');
    controls.innerHTML=`${toolbar?`<div class="desk-modes">${choices.map(c=>`<button data-mode="${c.key}" class="${selected===c.key?'active':''}">${esc(c.label)}</button>`).join('')}</div>`:''}<div class="desk-filters"><input type="search" aria-label="搜索研究表" placeholder="搜索股票 / 代码 / 题材 / 原因"><select aria-label="筛选板块"><option value="all">全部板块</option><option value="main">沪深主板</option><option value="GEM">创业板</option><option value="STAR">科创板</option><option value="other">其他 / 特殊</option></select><label><input type="checkbox" data-group ${group?'checked':''}> 按题材归类</label><button class="clear-filter" hidden>清除题材</button><details class="column-settings"><summary>列设置 ▾</summary><div>${columns.filter(c=>!c.fixed).map(c=>`<label><input type="checkbox" data-column-key="${c.key}" ${visible.has(c.key)?'checked':''}> ${c.label}</label>`).join('')}</div></details><button class="desk-reset">重置筛选</button><span class="filter-summary" aria-live="polite"></span></div>`;
    controls.querySelector('input[type=search]').value=query;
    controls.querySelector('select').value=market;
    controls.querySelector('.clear-filter').hidden=!theme;
    const filter=r=>{
      if(theme&&!r.themes?.includes(theme))return false;
      if(market==='main'&&!['SH','SZ'].includes(r.board))return false;
      if(['GEM','STAR'].includes(market)&&r.board!==market)return false;
      if(market==='other'&&['SH','SZ','GEM','STAR'].includes(r.board))return false;
      if(query&&!([r.name,r.code,r.reason,...(r.themes||[])].join(' ').toLowerCase().includes(query.toLowerCase())))return false;
      if(!toolbar)return true;
      if(filters)return choices.find(c=>c.key===selected)?.test(r)??true;
      return selected==='all'||(selected==='leaders'&&r.rank&&r.rank<=200)||(selected==='up'&&r.limit_status==='U')||(selected==='down'&&r.limit_status==='D')||(selected==='broken'&&r.limit_status==='Z')||(selected==='yesterday'&&r.prev_limit==='U');
    };
    function draw(){
      if(!ctx.live())return;
      const cs=[...new Set(['name',...visible])].map(key=>columns.find(c=>c.key===key)).filter(Boolean);
      let filtered=rows.filter(filter).sort((a,b)=>{if(group&&a.primary_theme!==b.primary_theme)return a.primary_theme.localeCompare(b.primary_theme,'zh-CN');const x=a[sort[0]],y=b[sort[0]];if(x==null)return y==null?0:1;if(y==null)return -1;return sort[1]*(valid(x)&&valid(y)?x-y:String(x).localeCompare(String(y),'zh-CN'));});
      const pages=Math.max(1,Math.ceil(filtered.length/60));page=Math.min(page,pages-1);
      tableStates[stateKey]={selected,query,page,market,group,theme,sort};saveTables();
      controls.querySelector('.filter-summary').textContent=[query?'搜索：'+query:'',theme?'题材：'+theme:'',market!=='all'?'板块已筛选':''].filter(Boolean).join(' · ')||'全部筛选条件已显示';
      controls.querySelectorAll('[data-mode]').forEach(b=>b.classList.toggle('active',b.dataset.mode===selected));
      ctx.set('count',`${filtered.length} 只 · ${d.trade_date}`);
      let prior='';const body=filtered.slice(page*60,(page+1)*60).map((r,i)=>{let header='';if(group&&prior!==r.primary_theme){prior=r.primary_theme;header=`<tr class="group-row"><th colspan="${cs.length+1}">${esc(prior)} <small>${filtered.filter(x=>x.primary_theme===prior).length} 只</small></th></tr>`;}return header+`<tr><td class="row-number">${page*60+i+1}</td>${cs.map(c=>`<td class="col-${c.key}">${c.cell(r)}</td>`).join('')}</tr>`;}).join('');
      ctx.set('table',filtered.length?`<div class="desk-scroll stock-scroll"><table class="matrix stock-matrix"><thead><tr><th>#</th>${cs.map(c=>`<th aria-sort="${sort[0]===c.key?(sort[1]===1?'ascending':'descending'):'none'}"><button data-sort="${c.key}" title="${esc(c.label)}">${esc(c.label)} ${sort[0]===c.key?(sort[1]===1?'↑':'↓'):'↕'}</button></th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div><div class="desk-pagination"><span>第 ${page+1}/${pages} 页 · 共 ${filtered.length} 只 · 导出全部筛选结果</span><div><button data-page="-1" ${page===0?'disabled':''}>上一页</button><button data-page="1" ${page===pages-1?'disabled':''}>下一页</button></div></div>`:empty('当前条件没有股票，调整类别或清空筛选。'));
      api.state.rows=filtered;api.state.columns=cs.map(c=>[c.key,c.label,'text',r=>exportValue(r,c.key)]);document.getElementById('export').disabled=!filtered.length;
      const host=ctx.el('table');bindStock(host,api);
      host.querySelectorAll('[data-sort]').forEach(b=>b.onclick=()=>{sort=[b.dataset.sort,sort[0]===b.dataset.sort?-sort[1]:-1];draw();});
      host.querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>{page+=+b.dataset.page;draw();});
      host.querySelectorAll('[data-theme-filter]').forEach(b=>b.onclick=()=>{theme=b.dataset.themeFilter;page=0;controls.querySelector('.clear-filter').hidden=false;draw();});
    }
    controls.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>{selected=b.dataset.mode;sort=choices.find(c=>c.key===selected)?.sort||initialSort||modeSort(selected);memory.modes[preference]=selected;page=0;controls.querySelectorAll('[data-mode]').forEach(x=>x.classList.toggle('active',x===b));draw();});
    controls.querySelector('input[type=search]').oninput=e=>{query=e.target.value;page=0;draw();};
    controls.querySelector('select').onchange=e=>{market=e.target.value;page=0;draw();};
    controls.querySelector('[data-group]').onchange=e=>{group=e.target.checked;page=0;draw();};
    controls.querySelector('.clear-filter').onclick=e=>{theme='';page=0;e.target.hidden=true;draw();};
    controls.querySelector('.desk-reset').onclick=()=>{
      query='';theme='';market='all';group=groupDefault;page=0;selected=mode;
      sort=choices.find(c=>c.key===selected)?.sort||initialSort||modeSort(selected);
      controls.querySelector('input[type=search]').value='';controls.querySelector('select').value='all';
      controls.querySelector('[data-group]').checked=group;controls.querySelector('.clear-filter').hidden=true;
      memory.modes[preference]=selected;draw();
    };
    controls.querySelectorAll('[data-column-key]').forEach(b=>b.onchange=()=>{b.checked?visible.add(b.dataset.columnKey):visible.delete(b.dataset.columnKey);memory.columnSets[preference]=[...visible];try{localStorage.setItem('qp-research-columns',JSON.stringify(memory.columnSets));}catch(e){}draw();});
    draw();
  }
  function exportValue(r,key){
    if(key==='rank_history')return (r.rank_history||[]).map(h=>date(h.date)+':'+(h.rank??'未参与')).join('; ');
    if(key==='boards')return `${r.prev_boards||0} → ${r.boards||0} (${r.limit_status||'非涨跌停'})`;
    if(key==='seal_ratio')return `${r.seal_ratio??'缺失'} / ${r.prev_seal_ratio??'缺失'}`;
    if(key==='first_time')return `${r.first_time||'缺失'} / ${r.prev_time||'缺失'}`;
    if(key==='reason')return `${r.reason||''} [${r.reason_source||'未取得'} · ${date(r.reason_date)}]`;
    return r[key];
  }
  function openingDesk(ctx,d,api){
    title(ctx,'竞价与开盘 · 承接对照','先看昨日强势股如何开盘，再核对收盘是否延续。');panelTitle(ctx,'primary','昨日涨停样本 · 开盘分布与承接');panelTitle(ctx,'detail','昨强今开 · 开盘缺口明细');
    const rows=d.data_list.filter(r=>r.prev_limit==='U');
    const bands=[['大幅低开',v=>v<=-5],['低开',v=>v>-5&&v<0],['平开',v=>v===0],['高开',v=>v>0&&v<5],['大幅高开',v=>v>=5]];
    ctx.set('visual',`<div class="opening-layout"><div class="opening-chart" role="img" aria-label="昨日涨停样本今开分布"></div><div class="opening-outcomes">${[['高开后走弱',rows.filter(r=>r.open_pct>0&&r.open_close_pp<0),'今开>0，收盘涨幅低于今开'],['低开后回升',rows.filter(r=>r.open_pct<0&&r.open_close_pp>0),'今开<0，收盘涨幅高于今开'],['收盘仍涨停',rows.filter(r=>r.limit_status==='U'),'昨日涨停且今日收盘涨停']].map(([name,pool,note])=>`<article><b>${name}</b><strong>${pool.length}<small>只</small></strong><span>${note}</span><div>${pool.slice(0,4).map(r=>`<button class="desk-stock" data-research-stock="${esc(r.ts_code)}">${esc(r.name)}</button>`).join(' ')}</div></article>`).join('')}</div></div><p class="desk-footnote">今开为日线开盘价；成交额是全天金额。09:15–09:25竞价过程、未匹配量和撤单轨迹尚未取得，不能用今开代替完整竞价过程。</p>`);
    chart(ctx.el('visual').querySelector('.opening-chart'),{grid:{top:28,left:42,right:18,bottom:32},xAxis:{type:'category',data:bands.map(b=>b[0]),axisLabel:{fontSize:10}},yAxis:{type:'value',minInterval:1,name:'家数'},series:[{type:'bar',barMaxWidth:50,data:bands.map(([n,test],i)=>({value:rows.filter(r=>valid(r.open_pct)&&test(r.open_pct)).length,itemStyle:{color:['#2b8a70','#90c5b2','#9ba9bd','#f4a3af','#d94964'][i]}})),label:{show:true,position:'top'}}]},api,235);
    bindStock(ctx.el('visual'),api);
    stockTable(ctx,d,api,{rows,mode:'opening_all',initialSort:['open_pct',-1],filters:[{key:'opening_all',label:'全部昨日涨停',test:()=>true},{key:'opening_high',label:'高开后走弱',test:r=>r.open_pct>0&&r.open_close_pp<0},{key:'opening_recover',label:'低开后回升',test:r=>r.open_pct<0&&r.open_close_pp>0},{key:'opening_continue',label:'收盘仍涨停',test:r=>r.limit_status==='U'}],defaultColumns:['name','prev_boards','prev_pct','prev_seal_ratio','prev_time','open_pct','pct_chg','open_close_pp','boards','amount_yi','free_cap_yi','turnover_rate','previous_theme']});
  }
  function ladderDesk(ctx,d,api){
    title(ctx,'涨停梯队 · 高度与晋级','从最高板向下看梯队完整性，并追踪昨日同股能否晋级。');panelTitle(ctx,'primary','连板阶梯与晋级率');panelTitle(ctx,'detail','涨停、断板与炸板明细');
    const up=d.data_list.filter(r=>r.limit_status==='U'),prior=d.data_list.filter(r=>r.prev_limit==='U');
    const levels=[...new Set(up.map(r=>r.boards))].sort((a,b)=>b-a);
    ctx.set('visual',`<div class="ladder-lanes">${levels.map(level=>{const members=up.filter(r=>r.boards===level),candidates=prior.filter(r=>r.prev_boards===level-1),advanced=candidates.filter(r=>r.limit_status==='U'&&r.boards===level);return `<article data-ladder-level="${level}"><header><strong>${level===1?'首板':level+'板'}</strong><span>${members.length} 只</span><small>${level>1?`昨${level-1}板晋级 ${advanced.length}/${candidates.length} · ${rate(advanced.length,candidates.length)}`:'新进入涨停梯队'}</small></header><div>${members.map(r=>`<button data-research-stock="${esc(r.ts_code)}"><b>${esc(r.name)}</b><span>${esc(r.primary_theme)}</span><small>${esc(r.first_time||'首封待补')} · 封单${fmt(r.seal_yi,1)}亿</small></button>`).join('')}</div></article>`;}).join('')||empty('所选日没有涨停梯队')}<p class="desk-footnote">晋级分母是昨日N−1板样本，分子必须为同一股票今日N板；未成交或缺数的昨日样本需结合源端覆盖核对。单层股票较多时可在卡片区域内滚动查看全部。</p></div>`);
    bindStock(ctx.el('visual'),api);
    stockTable(ctx,d,api,{mode:'up',filters:[{key:'up',label:'今日涨停',test:r=>r.limit_status==='U',sort:['boards',-1]},{key:'advance',label:'连板晋级',test:r=>r.prev_limit==='U'&&r.limit_status==='U'&&r.boards===r.prev_boards+1,sort:['boards',-1]},{key:'break',label:'昨日涨停未续板',test:r=>r.prev_limit==='U'&&r.limit_status!=='U',sort:['prev_boards',-1]},{key:'broken',label:'今日炸板',test:r=>r.limit_status==='Z',sort:['open_close_pp',1]},{key:'down',label:'今日跌停',test:r=>r.limit_status==='D',sort:['pct_chg',1]}],defaultColumns:['name','boards','primary_theme','first_time','last_time','open_times','seal_yi','seal_ratio','pct_chg','open_close_pp','turnover_rate','free_cap_yi','reason']});
  }
  function anomalyDesk(ctx,d,api){
    title(ctx,'异动窗口 · 触线与公告核对','检查10/30日价格条件，区分模型触线、阈值余量与交易所公告。');panelTitle(ctx,'primary','价格窗口分布与当日披露');panelTitle(ctx,'detail','异动筛查 · 价格条件');
    const rows=d.data_list.filter(r=>valid(r.dev10)),top=[...rows].sort((a,b)=>b.dev10-a.dev10).slice(0,12).reverse();
    const announcements=(d.disclosures||[]).filter(r=>date(r.trade_date)===d.trade_date);
    ctx.set('visual',`<div class="anomaly-layout"><div class="deviation-chart" role="img" aria-label="10日最大向上偏离与100%阈值"></div><aside class="notice-board"><h3>当日异动披露 <span>${announcements.length} 条</span></h3>${announcements.slice(0,14).map(r=>`<article><button class="desk-stock" data-research-stock="${esc(r.ts_code)}">${esc(r.name||d.data_list.find(s=>s.ts_code===r.ts_code)?.name||r.ts_code)}</button><p>${esc(r.reason)}</p><small>${esc(date(r.trade_date))} · ${esc(r.period||'期间待核对')}</small></article>`).join('')||empty('所取公告接口没有当日记录')}</aside></div><p class="desk-footnote">图为研究池10日向上偏离前12；红线+100%。下方“已触线”也含10日−50%、30日−70%的向下条件。公告与价格筛查分别展示；点击股票可重算下一日触线价。</p>`);
    chart(ctx.el('visual').querySelector('.deviation-chart'),{grid:{top:25,left:88,right:55,bottom:30},xAxis:{type:'value',name:'偏离 %'},yAxis:{type:'category',data:top.map(r=>r.name),axisLabel:{fontSize:10}},series:[{type:'bar',barMaxWidth:14,data:top.map(r=>({value:r.dev10,itemStyle:{color:r.dev10>=100?'#dc4960':'#7098d3'}})),label:{show:true,position:'right',formatter:p=>fmt(p.value,1)+'%'},markLine:{symbol:'none',data:[{xAxis:100}],label:{formatter:'+100%'},lineStyle:{color:'#d83c55',type:'dashed'}}}]},api,310);
    bindStock(ctx.el('visual'),api);
    stockTable(ctx,d,api,{rows,mode:'near',initialSort:['margin10',1],filters:[{key:'near',label:'向上距线≤20pp（未触线）',test:nearUpper},{key:'triggered',label:'价格条件已触线',test:r=>r.price_trigger},{key:'negative',label:'向下偏离观察',test:r=>r.down10<=-30||r.down30<=-50,sort:['down10',1]},{key:'disclosed',label:'近10日有异动披露',test:r=>r.shock_count>0,sort:['shock_count',-1]},{key:'eligible',label:'全部有效研究样本',test:()=>true,sort:['dev10',-1]}],defaultColumns:['name','dev10','margin10','dev30','margin30','down10','down30','benchmark','reset_date','shock_count','rank_history','pct_chg']});
  }
  function leaderDesk(ctx,d,api){
    title(ctx,'龙头图鉴 · 题材内部比较','分别比较连板高度、成交容量和排名持续性，查看谁在同一题材中靠前。');panelTitle(ctx,'primary','题材代表股 · 三个观察角度');panelTitle(ctx,'detail','代表股对照 · 多日名次与容量');
    const byCode=new Map(d.data_list.map(r=>[r.ts_code,r]));
    const persistence=r=>(r.rank_history||[]).filter(h=>h.rank&&h.rank<=50).length;
    const cards=d.themes.filter(t=>t.up>0).slice(0,12).map(t=>{const members=t.members.map(c=>byCode.get(c)).filter(Boolean);return {theme:t,members,height:[...members].sort((a,b)=>b.boards-a.boards||(b.seal_yi||0)-(a.seal_yi||0))[0],capacity:[...members].sort((a,b)=>(b.amount_yi||0)-(a.amount_yi||0))[0],steady:[...members].sort((a,b)=>persistence(b)-persistence(a)||(a.rank||99999)-(b.rank||99999))[0]};}).filter(c=>c.members.length);
    const candidates=[...new Map(cards.flatMap(c=>[c.height,c.capacity,c.steady]).filter(Boolean).map(r=>[r.ts_code,r])).values()];
    setMetrics(ctx,[['观察题材',cards.length+' 个','按当日涨停数、成交额排序'],['代表股去重',candidates.length+' 只','三个维度分别选取'],['连板最高',Math.max(0,...candidates.map(r=>r.boards))+' 板','代表样本当日高度'],['排名持续性',Math.max(0,...candidates.map(persistence))+' / 10日','前50名出现次数最高值']]);
    ctx.set('visual',`<div class="leader-gallery">${cards.map(c=>`<article><header><button class="theme-link" data-theme="${esc(c.theme.name)}">${esc(c.theme.name)}</button>${chip(c.theme.up+' 涨停')}</header>${[['连板高度',c.height,r=>r.boards+'板 · 封单 '+fmt(r.seal_yi,1)+'亿'],['成交容量',c.capacity,r=>fmt(r.amount_yi,1)+'亿 · 自由流值 '+fmt(r.free_cap_yi,0)+'亿'],['排名持续',c.steady,r=>'近10日有 '+persistence(r)+' 日进入前50']].map(([label,r,detail])=>`<div class="leader-role"><span>${label}</span><button class="desk-stock" data-research-stock="${esc(r.ts_code)}">${esc(r.name)}</button><small>${esc(detail(r))}</small></div>`).join('')}</article>`).join('')}</div><p class="desk-footnote">从当前研究池与题材披露成员的交集中选取代表，可能遗漏池外标的；点题材可查看完整披露样本。三种角色允许同股，不构成唯一龙头认定。</p>`);
    bindStock(ctx.el('visual'),api);bindThemes(ctx.el('visual'),d,api,ctx);
    stockTable(ctx,d,api,{rows:candidates,mode:'representatives',initialSort:['amount_yi',-1],filters:[{key:'representatives',label:'全部代表股',test:()=>true},{key:'height',label:'连板代表',test:r=>cards.some(c=>c.height.ts_code===r.ts_code),sort:['boards',-1]},{key:'capacity',label:'成交代表',test:r=>cards.some(c=>c.capacity.ts_code===r.ts_code),sort:['amount_yi',-1]},{key:'persistent',label:'排名持续代表',test:r=>cards.some(c=>c.steady.ts_code===r.ts_code),sort:['rank',1]}],defaultColumns:['name','primary_theme','boards','amount_yi','free_cap_yi','rank_history','dev10','dev30','turnover_rate','pct_chg','reason']});
  }
  async function waitData(path,args,api,ctx){
    let result;
    for(let i=0;i<120;i++){
      result=await api.request(path,args,ctx.date);
      if(!ctx.live())return null;
      if(!result.data?.pending)return result;
      ctx.set('visual',`<div class="desk-building"><b>正在准备历史研究数据</b><p>${esc(result._meta?.note||'首次构建需要归档历史行情，完成后将自动展示。')}</p></div>`);
      await new Promise(r=>setTimeout(r,2500));
    }
    throw new Error('研究数据仍在构建，可稍后刷新');
  }
  async function openStock(code,api){
    detailCleanup();
    const version=++detailVersion,dialog=document.getElementById('detail-dialog'),body=document.getElementById('detail-body'),selectedDate=api.state.actualDate||api.state.date;
    if(document.body.dataset.embedded==='true'){
      try{const frame=window.frameElement.getBoundingClientRect();dialog.style.setProperty('--research-dialog-top',Math.max(12,16-frame.top)+'px');dialog.style.setProperty('--research-dialog-height',Math.max(260,window.parent.innerHeight-32)+'px');}catch(e){}
    }
    if(!dialog.dataset.researchBound){dialog.addEventListener('close',()=>{++detailVersion;detailCleanup();});dialog.dataset.researchBound='true';}
    document.getElementById('detail-title').textContent='标的研究 · '+code;body.innerHTML=empty('读取日线、偏离窗口和公告…');if(!dialog.open)dialog.showModal();
    try{
      const e=await api.request('/api/intraday_timeline/theme_card',{ts_code:code},selectedDate),d=e.data,r=d.stock;
      if(version!==detailVersion||!dialog.open)return;
      if(!r){body.innerHTML=empty(e._meta?.note||'研究数据准备中');return;}
      document.getElementById('detail-title').textContent=r.name+' · '+r.code;
      body.innerHTML=`<div class="stock-summary"><b class="${tone(r.pct_chg)}">${fmt(r.price)} ${signed(r.pct_chg)}</b><span>自由流值 ${fmt(r.free_cap_yi,1)} 亿</span><span>换手 ${fmt(r.turnover_rate)}%</span><span>${esc(d.trade_date)}</span></div><div class="detail-tabs"><button data-detail="daily" class="active">日线与偏离</button><button data-detail="scenario">触线推演</button><button data-detail="minute">5分钟行情</button><button data-detail="evidence">归因与公告</button></div><div id="research-detail-view"></div>`;
      const host=body.querySelector('#research-detail-view');let instance=null;
      const dispose=()=>{if(instance){api.state.charts=api.state.charts.filter(c=>c!==instance);instance.dispose();instance=null;}};detailCleanup=dispose;
      const show=async kind=>{
        const local=++detailVersion;dispose();
        body.querySelectorAll('[data-detail]').forEach(b=>b.classList.toggle('active',b.dataset.detail===kind));
        if(kind==='daily'){
          host.innerHTML=`<div class="detail-chart"></div><div class="window-grid">${[10,30].map(n=>`<article><span>${n}日内最大向上偏离</span><b class="${tone(r['dev'+n])}">${signed(r['dev'+n])}</b><small>${esc(date(r['dev'+n+'_start']))} 至 ${esc(d.trade_date)} · ${esc(r.benchmark)}</small><p>距 +${n===10?100:200}% 触线 ${fmt(r['margin'+n])}pp</p></article>`).join('')}</div><p class="desk-footnote">${esc(r.reset_date?'已按 '+date(r.reset_date)+' 严重异动公告次日起重算。':'所取历史范围未发现严重异动重置公告。')} 此处为价格条件计算；交易所认定、停复牌与特殊交易状态须结合公告。</p>`;
          instance=chart(host.querySelector('.detail-chart'),{grid:{top:20,left:50,right:20,bottom:35},xAxis:{type:'category',data:d.candles.map(p=>date(p.date).slice(5))},yAxis:{scale:true},series:[{type:'candlestick',data:d.candles.map(p=>[p.open,p.close,p.low,p.high]),itemStyle:{color:'#e44455',color0:'#23976c',borderColor:'#e44455',borderColor0:'#23976c'}}]},api,260);
        }else if(kind==='scenario'){
          const drawScenario=s=>{
            if(!s?.available){host.innerHTML=empty(s?.note||'推演所需历史未齐');return;}
            host.innerHTML=`<form class="scenario-form"><label>个股每日假设 <input name="stock" type="number" min="${-s.limit}" max="${s.limit}" step="0.1" value="${s.daily_change}"> %</label><label>指数每日假设 <input name="index" type="number" min="-10" max="10" step="0.1" value="${s.index_change}"> %</label><button type="submit">重算路径</button></form><div class="scenario-callout"><strong>${s.trigger_day===0?'当前价格模拟已触线':s.trigger_day?'假设路径第 '+s.trigger_day+' 日触线':'10日假设路径内未触线'}</strong><span>10/30日价格条件与普通异动次数的模拟 · 不等于安全天数</span></div><h3>下一交易日 · 首个可触线价格</h3><div class="desk-scroll"><table class="matrix"><thead><tr><th>窗口</th><th>阈值</th><th>触线价</th><th>距今收</th><th>涨跌停范围内</th><th>起点</th></tr></thead><tbody>${s.boundaries.map(b=>`<tr><th>${esc(b.rule)}</th><td>+${b.threshold}%</td><td>${fmt(b.trigger_price)}</td><td>${pct(b.trigger_pct)}</td><td>${b.within_limit?'是':'否'}</td><td>${esc(b.start)}</td></tr>`).join('')}</tbody></table></div><h3>路径逐日核对</h3><div class="desk-scroll"><table class="matrix"><thead><tr><th>日期</th><th>假设收盘</th><th>10日偏离</th><th>30日偏离</th><th>10日普通异动（模拟）</th><th>价格条件</th></tr></thead><tbody>${s.path.map(p=>`<tr><th>${esc(p.date)}</th><td>${fmt(p.close)}</td><td>${pct(p.ten)}</td><td>${pct(p.thirty)}</td><td>${p.ordinary_count}</td><td>${esc(p.serious_reasons.join('；')||'未触线')}</td></tr>`).join('')||`<tr><td colspan="6">${esc(s.current_reasons.join('；'))}</td></tr>`}</tbody></table></div><details class="scenario-roll"><summary>价格与指数保持不变：未来5日窗口自然滚动</summary><div class="desk-scroll"><table class="matrix"><thead><tr><th>日期</th><th>10日窗口移出日</th><th>10日触线价</th><th>30日窗口移出日</th><th>30日触线价</th></tr></thead><tbody>${s.roll.map(p=>`<tr><th>${esc(p.date)}</th><td>${esc(p.expires10||'重置后窗口')}</td><td>${fmt(p.boundary10)}</td><td>${esc(p.expires30||'重置后窗口')}</td><td>${fmt(p.boundary30)}</td></tr>`).join('')}</tbody></table></div></details><p class="desk-footnote">${esc(s.note)}</p>`;
            host.querySelector('form').onsubmit=async ev=>{ev.preventDefault();const form=ev.currentTarget,args={ts_code:code,scenario_change:form.elements.stock.value,index_change:form.elements.index.value};const revision=++detailVersion;form.querySelector('button').disabled=true;try{const result=await api.request('/api/intraday_timeline/theme_card',args,d.trade_date);if(revision===detailVersion&&dialog.open)drawScenario(result.data.scenario);}catch(err){if(revision===detailVersion)host.innerHTML=empty(err.message);}};
          };drawScenario(d.scenario);
        }else if(kind==='evidence'){
          host.innerHTML=`<div class="evidence-card"><h3>最近披露归因</h3><p>${esc(r.reason||'没有已取得的归因')}</p><small>${esc(r.reason_source||'')} · ${esc(date(r.reason_date))}</small></div><h3>交易所异常波动公告</h3>${d.disclosures.length?'<div class="disclosure-list">'+d.disclosures.map(x=>`<article><time>${esc(date(x.trade_date))}</time><b>${esc(x.reason)}</b><span>源端期间字段：${esc(x.period)}</span></article>`).join('')+'</div>':empty('所取日期范围没有该股公告记录')}<p class="desk-footnote">公告接口为 Tushare 汇总。异常期间字段按源端原文展示，不据此猜测未来监管结束日。</p>`;
        }else{
          host.innerHTML=empty('正在读取所选交易日分钟行情…');let m;try{m=await api.request('/api/intraday_timeline/minute_stocks',{ts_code:code},d.trade_date);}catch(err){if(local===detailVersion)host.innerHTML=empty(err.message);return;}if(local!==detailVersion||!dialog.open)return;
          const points=m.data?.data_list||[];if(!points.length){host.innerHTML=empty(m._meta?.note||'分钟数据尚未取得');return;}
          host.innerHTML=`<div class="detail-chart"></div><p class="desk-footnote">${esc(m._meta?.source||m.data?._meta?.source||'分钟行情')} · 涨幅相对昨收 · 成交额亿元。${esc(m._meta?.note||'')}</p>`;
          instance=chart(host.querySelector('.detail-chart'),{grid:[{top:20,left:55,right:20,height:190},{top:240,left:55,right:20,height:65}],xAxis:[{type:'category',data:points.map(p=>p.time)},{type:'category',gridIndex:1,data:points.map(p=>p.time),axisLabel:{show:false}}],yAxis:[{type:'value',scale:true,axisLabel:{formatter:'{value}%'}},{type:'value',gridIndex:1}],series:[{type:'line',showSymbol:false,data:points.map(p=>p.pct),lineStyle:{color:'#3978e8',width:2}},{type:'bar',xAxisIndex:1,yAxisIndex:1,data:points.map(p=>p.amount_yi),itemStyle:{color:'#e8757e'}}]},api,330);
        }
      };
      body.querySelectorAll('[data-detail]').forEach(b=>b.onclick=()=>show(b.dataset.detail));show('daily');
    }catch(err){if(version===detailVersion&&dialog.open)body.innerHTML=empty(err.message);}
  }
  async function intraday(ctx,d,api){
    title(ctx,'盘面题材走势','指数分钟 · 封板事件 · 代表股轨道，沿同一时间轴核对。');panelTitle(ctx,'primary','上证分钟与封板事件');panelTitle(ctx,'detail','题材代表股 · 5分钟轨道');
    const envelope=await waitData('/api/intraday_timeline/concept_trend',{},api,ctx);if(!envelope)return;const m=envelope.data;
    setMetrics(ctx,[['指数分钟点',m.index?.points?.length||0,m.index?.source||'未取得'],['代表股轨道',(m.tracks||[]).filter(t=>t.points.length).length+' / '+(m.tracks||[]).length,'仅统计有行情轨道'],['首次封板事件',(m.events||[]).length+' 条','所选交易日'],['回看日期',d.trade_date,'指数与股票日期已校验']]);
    const pts=m.index?.points||[];const times=pts.map(p=>p.time);
    ctx.set('visual','<div class="intraday-chart"></div><div class="timeline-legend"><span>蓝线：上证指数</span><span>红色标记：首次封板</span><span>成交额为指数源口径</span></div>');
    if(pts.length){
      const at=new Map(pts.map((p,i)=>[p.time,{...p,position:i}]));let previous=-30;
      const marks=(m.events||[]).slice().sort((a,b)=>a.time.localeCompare(b.time)).filter(e=>{const p=at.get(e.time.slice(0,5));if(!p||p.position-previous<24)return false;previous=p.position;return true;}).map((e,i)=>({coord:[e.time.slice(0,5),at.get(e.time.slice(0,5)).close],name:e.theme,code:e.code,value:e.name,label:{formatter:e.theme.slice(0,6)+' · '+e.name,position:i%2?'bottom':'top',distance:12}}));
      chart(ctx.el('visual').querySelector('.intraday-chart'),{grid:[{top:32,left:65,right:35,height:270},{top:340,left:65,right:35,height:65}],xAxis:[{type:'category',data:times,boundaryGap:false,axisLabel:{interval:29}},{type:'category',gridIndex:1,data:times,axisLabel:{show:false}}],yAxis:[{type:'value',scale:true,splitLine:{lineStyle:{color:'#edf0f5'}}},{type:'value',gridIndex:1,name:'成交 / 亿'}],dataZoom:[{type:'inside',xAxisIndex:[0,1]}],series:[{name:'上证指数',type:'line',showSymbol:false,data:pts.map(p=>p.close),lineStyle:{color:'#2774e6',width:2},markPoint:{symbol:'circle',symbolSize:5,itemStyle:{color:'#e74455'},label:{show:true,fontSize:10,color:'#a8263b',backgroundColor:'#fff3f3',padding:[3,4],borderRadius:2},data:marks.slice(0,15)}},{name:'分钟成交额',type:'bar',xAxisIndex:1,yAxisIndex:1,data:pts.map(p=>p.amount_yi),itemStyle:{color:'#e87c88'}}]},api,440);
    }else ctx.set('visual',empty('指数分钟尚未取得；下方代表股分钟来自已开通的 Tushare 权限。'));
    ctx.set('chart-caption',esc(m.index?.source||''));
    ctx.set('controls',`<div class="desk-footnote">轨道为题材代表股；颜色表示相邻5分钟采样价的变化，点击查看该股。腾讯1分钟采样聚合 / Tushare 5分钟；题材归因为盘后资料。已取得 ${(m.tracks||[]).filter(t=>t.points.length).length}/${(m.tracks||[]).length} 条轨道。</div>`);
    const tracks=m.tracks||[];const union=[...new Set(tracks.flatMap(t=>t.points.map(p=>p.time)))].sort();
    ctx.set('table',`<div class="desk-scroll"><table class="matrix tracks"><thead><tr><th>题材 / 代表股</th>${union.map((t,i)=>`<th>${i%6===0?t:''}</th>`).join('')}<th>最新涨幅</th></tr></thead><tbody>${tracks.map(t=>`<tr><th><span>${esc(t.theme)}</span><button class="desk-stock" data-research-stock="${esc(t.code)}">${esc(t.name)}</button></th>${union.map(tm=>{const i=t.points.findIndex(p=>p.time===tm),p=t.points[i],before=t.points[i-1];const delta=p&&before?p.close/before.close-1:null;return `<td><div class="track-cell ${tone(delta)}" style="opacity:${valid(delta)?Math.min(1,.22+Math.abs(delta)*65):0}" title="${esc(t.name)} ${tm} ${p?signed(p.pct):'缺失'}"></div></td>`;}).join('')}<td>${pct(t.points.at(-1)?.pct)}</td></tr>`).join('')}</tbody></table></div><div class="event-ribbon">${(m.events||[]).slice(0,40).map(e=>`<button data-research-stock="${esc(e.code)}"><time>${esc(e.time)}</time><b>${esc(e.name)}</b><span>${esc(e.theme)}</span></button>`).join('')}</div>`);
    bindStock(ctx.el('table'),api);api.state.rows=m.events||[];api.state.columns=[['time','首次封板'],['name','股票'],['theme','题材'],['boards','连板']];document.getElementById('export').disabled=!api.state.rows.length;
  }
  async function concept(ctx,d,api){
    title(ctx,'题材挖掘 · 从归因到成分','披露归因、完整概念成分与股票窗口联动；支持最多三个概念交集。');panelTitle(ctx,'primary','题材目录与研究专题');panelTitle(ctx,'detail','成分与偏离窗口');
    let revision=0;
    ctx.set('visual',`<div class="concept-layout"><aside><input aria-label="搜索概念" placeholder="搜索概念名称"><select aria-label="概念目录类型"><option value="产业题材">产业题材</option><option value="属性板块">属性板块</option><option value="all">全部目录</option></select><div class="concept-selection">可选 1–3 项，查看成分交集</div><div class="concept-directory"></div></aside><div class="theme-article"><div class="article-kicker">THEME RESEARCH</div><h2>选择题材，查看完整研究视图</h2><p>左侧为同花顺概念目录。点击可查看当前成分在所选交易日的行情、10/30日偏离、历史名次和涨停归因。</p><div class="topic-links">${d.themes.slice(0,12).map(t=>`<button data-topic="${esc(t.name)}">${esc(t.name)} <b>${t.up} 涨停</b></button>`).join('')}</div><p class="desk-footnote">成分目录为当前快照，不作为历史时点成分；公开归因与交易所价格窗口分别核对。</p></div></div>`);
    const directory=ctx.el('visual').querySelector('.concept-directory'),search=ctx.el('visual').querySelector('input');let chosen=[];
    const category=ctx.el('visual').querySelector('select'),selection=ctx.el('visual').querySelector('.concept-selection');
    const draw=()=>{
      selection.textContent=chosen.length?chosen.map(c=>d.catalog.find(x=>x.code===c)?.name||c).join(' ∩ '):'可选 1–3 项，查看成分交集';
      directory.innerHTML=d.catalog.filter(c=>c.name.includes(search.value)&&(category.value==='all'||(c.category||'产业题材')===category.value)).map(c=>`<button data-concept-code="${esc(c.code)}" class="${chosen.includes(c.code)?'active':''}">${esc(c.name)}<span>${esc(c.code.split('.')[0])}</span></button>`).join('')||empty('没有匹配目录');
      directory.querySelectorAll('button').forEach(b=>b.onclick=async()=>{
        const code=b.dataset.conceptCode;
        if(chosen.includes(code))chosen=chosen.filter(c=>c!==code);else if(chosen.length<3)chosen.push(code);else{selection.textContent='最多选3项；请先取消已选概念。';return;}
        draw();const rev=++revision;api.state.rows=[];ctx.set('controls','');document.getElementById('export').disabled=true;
        if(!chosen.length){ctx.set('table',empty('选择概念后展示成分'));return;}
        ctx.set('table',empty('正在匹配当前成分与历史价格窗口…'));
        try{
          const e=await api.request('/api/intraday_timeline/concept_snapshot',{concept_code:chosen.join(',')},ctx.date);
          if(!ctx.live()||rev!==revision)return;
          if(e._meta?.status==='unavailable')throw new Error(e._meta.note||'概念成分暂不可用');
          const names=chosen.map(c=>d.catalog.find(x=>x.code===c)?.name||c),data=e.data;
          ctx.el('visual').querySelector('.theme-article').innerHTML=`<div class="article-kicker">CONSTITUENT RESEARCH</div><h2>${esc(names.join(' ∩ '))}</h2><div class="article-stats"><b>${data.data_list?.length||0}<small>当日有行情的成分</small></b><b>${(data.data_list||[]).filter(r=>r.limit_status==='U').length}<small>所选日涨停</small></b><b>${fmt((data.data_list||[]).reduce((s,r)=>s+(r.amount_yi||0),0),0)}<small>成交额 / 亿</small></b></div><p>逐行展示同口径的行情、封板、自由流值与偏离窗口。点击股票核对分钟走势、触线推演和已披露公告。</p><p class="desk-footnote">${esc(data.trade_date)} 行情 × 当前成分；来源 Tushare 同花顺目录。</p>`;
          stockTable(ctx,data,api,{toolbar:false});
        }catch(err){if(ctx.live()&&rev===revision)ctx.set('table',empty(err.message));}
      });
    };search.oninput=draw;category.onchange=draw;draw();
    ctx.el('visual').querySelectorAll('[data-topic]').forEach(b=>b.onclick=()=>{memory.theme=b.dataset.topic;api.navigate('CnThemeTracker');});
    ctx.set('table',empty('从左侧选择一个概念；多个概念将显示成分交集。'));
  }
  function report(ctx,d,api){
    title(ctx,'收盘复盘 · 事实、归因与待验证条件','以市场广度、题材强度和价格窗口组织研究证据。');panelTitle(ctx,'primary','市场证据摘要');panelTitle(ctx,'detail','复盘证据 · 强势样本');
    const h=d.history.at(-1),p=d.history.at(-2),top=d.themes.slice(0,5);
    ctx.set('visual',`<div class="review-layout"><nav>${['市场环境','主线分布','价格窗口','下一日观察'].map((x,i)=>`<a href="#review-section-${i}">0${i+1} ${x}</a>`).join('')}</nav><div class="review-article"><section id="review-section-0"><span>01 / MARKET</span><h2>广度与成交</h2><p>所选日 ${fmt(h.up,0)} 家上涨、${fmt(h.down,0)} 家下跌；成交 ${fmt(h.amount_yi,0)} 亿元，较昨 ${signed(h.amount_change_pct)}。涨停 ${fmt(h.limit_up,0)} 家，炸板 ${fmt(h.broken,0)} 家，封板率 ${fmt(h.seal_rate,1)}%。</p></section><section id="review-section-1"><span>02 / THEMES</span><h2>披露题材强度</h2>${top.map(t=>`<p><button data-theme="${esc(t.name)}" class="theme-link">${esc(t.name)}</button>：${t.up} 家涨停（昨日样本 ${t.prev_up}），样本成交 ${fmt(t.amount_yi,1)} 亿；${esc(t.stage)}，代表股 ${esc(t.leader)}。</p>`).join('')}</section><section id="review-section-2"><span>03 / WINDOWS</span><h2>价格窗口与公告</h2><p>当前偏离排名覆盖 ${d.rank_coverage.at(-1).ranked} 只。触及10/30日价格阈值的研究样本 ${(d.data_list||[]).filter(r=>r.price_trigger).length} 只；以股票详情中的窗口起点、基准和已披露公告复核。</p></section><section id="review-section-3"><span>04 / WATCH</span><h2>下一交易日需验证</h2><p>观察昨日涨停样本开盘与收盘的差异、题材新增封板与开板比例，以及成交额扩张能否伴随广度改善。当前为规则组织的事实报告，不宣称已经调用语言模型。</p></section></div><aside><h3>证据来源</h3><p>Tushare 日线 / 复权因子</p><p>交易所异常波动公告</p><p>开盘啦 / 同花顺涨停揭秘</p><p class="desk-footnote">归因是源端披露，不等于已证实的价格因果。</p></aside></div>`);
    bindThemes(ctx.el('visual'),d,api,ctx);
    panelTitle(ctx,'detail','复盘核对单 · 与上一交易日比较');ctx.set('controls','');
    const evidence=[['amount_yi','成交额','亿元'],['up','上涨家数','家'],['down','下跌家数','家'],['limit_up','涨停','家'],['limit_down','跌停','家'],['broken','炸板','家'],['seal_rate','封板率','%'],['high_board','连板高度','板']].map(([key,label,unit])=>({item:label,today:h[key],previous:p?.[key],difference:valid(h[key])&&valid(p?.[key])?h[key]-p[key]:null,unit}));
    ctx.set('table',`<div class="desk-scroll"><table class="matrix review-evidence"><thead><tr><th>核对项目</th><th>${esc(d.trade_date)}</th><th>${esc(d.previous_date)}</th><th>变化</th><th>单位</th></tr></thead><tbody>${evidence.map(r=>`<tr><th>${esc(r.item)}</th><td>${fmt(r.today,1)}</td><td>${fmt(r.previous,1)}</td><td class="${tone(r.difference)}">${valid(r.difference)?(r.difference>0?'+':'')+fmt(r.difference,1):'—'}</td><td>${r.unit==='%'?'百分点（变化）':esc(r.unit)}</td></tr>`).join('')}</tbody></table></div><div class="research-next"><button data-review-nav="Ladder">查看梯队与失败样本 →</button><button data-review-nav="CnThemeTracker">核对主线强度 →</button><button data-review-nav="Opinion">记录待验证观点 →</button></div>`);
    ctx.el('table').querySelectorAll('[data-review-nav]').forEach(b=>b.onclick=()=>api.navigate(b.dataset.reviewNav));ctx.set('count',evidence.length+' 项事实');
    api.state.rows=evidence;api.state.columns=[['item','核对项目'],['today','所选日'],['previous','上一交易日'],['difference','变化'],['unit','单位']];document.getElementById('export').disabled=false;
  }
  function notebook(ctx,d,api){
    title(ctx,'研究观点 · 假设与验证','记录判断依据、证伪条件和复核状态，让观察有据可查。');panelTitle(ctx,'primary','研究记录');panelTitle(ctx,'detail','待复核清单');
    let notes=[];try{notes=JSON.parse(localStorage.getItem('qp-research-notes')||'[]');if(!Array.isArray(notes))notes=[];}catch(e){}
    ctx.set('visual',`<div class="notebook-layout"><form class="note-form"><h3>新建研究记录</h3><label>题材 / 标的<input name="topic" required maxlength="60" placeholder="例如：量子科技的强度变化"></label><label>研究假设<textarea name="hypothesis" required maxlength="1200" placeholder="说明观察到什么，以及需要验证的判断"></textarea></label><label>依据与证伪条件<textarea name="evidence" required maxlength="1500" placeholder="写明数据日期、依据；哪些事实出现后应撤回判断"></textarea></label><button type="submit">保存研究记录</button><p>仅保存在当前浏览器 · 记录日期 ${esc(d.trade_date)}</p><output></output></form><div class="note-list"></div></div>`);
    const host=ctx.el('visual'),list=host.querySelector('.note-list'),form=host.querySelector('form');
    const save=()=>{try{localStorage.setItem('qp-research-notes',JSON.stringify(notes));return true;}catch(e){form.querySelector('output').textContent='浏览器存储不可用，请复制记录后保存。';return false;}};
    const draw=()=>{
      list.innerHTML=notes.length?notes.slice(0,30).map(n=>`<article class="research-note"><header><b>${esc(n.topic)}</b><time>${esc(n.date)}</time></header><p>${esc(n.hypothesis)}</p><blockquote>${esc(n.evidence)}</blockquote><footer><label>复核状态 <select data-note="${esc(n.id)}">${['待验证','证据增强','证据减弱','已撤回'].map(v=>`<option ${v===n.status?'selected':''}>${v}</option>`).join('')}</select></label><small>个人研究记录</small></footer></article>`).join(''):`<div class="desk-empty">还没有研究记录。<br>可先在异动窗口、主线跟踪核对证据，再回到这里记录假设。</div>`;
      list.querySelectorAll('select').forEach(s=>s.onchange=()=>{const n=notes.find(n=>String(n.id)===s.dataset.note);if(n){n.status=s.value;save();draw();}});
      setMetrics(ctx,[['全部研究记录',notes.length+' 条','当前浏览器'],['待验证',notes.filter(n=>n.status==='待验证').length+' 条','等待新事实'],['证据变化',notes.filter(n=>['证据增强','证据减弱'].includes(n.status)).length+' 条','已完成至少一次复核'],['已撤回',notes.filter(n=>n.status==='已撤回').length+' 条','保留原有证伪记录']]);
      const pending=notes.filter(n=>n.status==='待验证');ctx.set('controls','');ctx.set('count',pending.length+' 条待复核');
      ctx.set('table',pending.length?`<div class="review-checklist">${pending.map(n=>`<article><time>${esc(n.date)}</time><b>${esc(n.topic)}</b><p>${esc(n.evidence)}</p></article>`).join('')}</div>`:empty('当前没有待复核观点。创建记录时写明证伪条件，下一次复盘再更新状态。'));
      api.state.rows=notes;api.state.columns=[['date','记录日期'],['topic','题材或标的'],['hypothesis','研究假设'],['evidence','依据与证伪条件'],['status','复核状态']];api.state.provenance={source:'个人浏览器研究记录',status:'derived'};document.getElementById('export').disabled=!notes.length;
    };
    form.onsubmit=e=>{e.preventDefault();const fields=new FormData(form);notes.unshift({id:Date.now()+'-'+Math.random().toString(36).slice(2,7),date:d.trade_date,topic:fields.get('topic'),hypothesis:fields.get('hypothesis'),evidence:fields.get('evidence'),status:'待验证'});if(save()){form.reset();draw();}};draw();
  }
  async function render(ctx,d,api){
    if(!tabs.includes(ctx.tab)||!d.history)return false;
    ctx.section.classList.add('research-page');summaries(ctx,d);context(ctx,d);
    if(ctx.tab==='IntradayTimeline'){await intraday(ctx,d,api);return true;}
    if(ctx.tab==='ConceptMining'){await concept(ctx,d,api);return true;}
    if(ctx.tab==='AiReview'){report(ctx,d,api);return true;}
    if(ctx.tab==='Opinion'){notebook(ctx,d,api);return true;}
    if(ctx.tab==='bidding'){openingDesk(ctx,d,api);return true;}
    if(ctx.tab==='Ladder'){ladderDesk(ctx,d,api);return true;}
    if(ctx.tab==='AbnScenarioV2'){anomalyDesk(ctx,d,api);return true;}
    if(ctx.tab==='DragonMap'){leaderDesk(ctx,d,api);return true;}
    if(ctx.tab==='sentiment'){
      title(ctx,'情绪周期 · 广度、量能与亏赚效应','沿十个交易日观察市场变化，再从强弱两端核对当天反馈。');panelTitle(ctx,'primary','整体情绪指标 · 近10交易日');panelTitle(ctx,'detail','当日情绪剖面');
      ctx.set('visual',historyTable(d.history));ctx.set('controls','');const h=d.history.at(-1);
      ctx.set('table',`<div class="breadth-panels">${[['上涨 / 下跌',h.up,h.down,'涨跌家数','rise','fall'],['大涨 / 大跌',h.up5,h.down5,'收盘涨跌幅 ≥5% / ≤−5%','rise','fall'],['回升 / 回撤',h.long_leg,h.drawdown,'最低至收盘 / 最高至收盘 ≥5pp','rise','fall'],['封板 / 炸板',h.limit_up,h.broken,'涨停池收盘结果','rise','flat']].map(([name,a,b,note,ca,cb])=>`<article><h3>${name}</h3><div><strong class="${ca}">${fmt(a,0)}</strong><span>/</span><strong class="${cb}">${fmt(b,0)}</strong></div><div class="breadth-bar"><i style="width:${a+b?a/(a+b)*100:50}%"></i></div><p>${note}</p></article>`).join('')}</div><div class="research-next"><button data-mood-nav="Ladder">追踪连板梯队 →</button><button data-mood-nav="CnThemeTracker">查看题材强度 →</button><button data-mood-nav="AiReview">阅读收盘复盘 →</button></div>`);ctx.el('table').querySelectorAll('[data-mood-nav]').forEach(b=>b.onclick=()=>api.navigate(b.dataset.moodNav));ctx.set('count',d.trade_date);
      api.state.rows=d.history;api.state.columns=[['date','日期'],['amount_yi','成交额亿元'],['amount_change_pct','成交较昨%'],['up','上涨'],['down','下跌'],['up5','涨≥5%'],['down5','跌≤-5%'],['long_leg','回升≥5pp'],['drawdown','回撤≥5pp'],['limit_up','涨停'],['limit_down','跌停'],['broken','炸板'],['seal_rate','封板率%'],['high_board','最高板']];document.getElementById('export').disabled=false;return true;
    }
    if(ctx.tab==='CnThemeTracker'){
      if(window.ThemeWorkspace)return ThemeWorkspace.render(ctx,d,api,{stockTable,bindStock,setMetrics,theme:memory.theme,selectTheme:name=>{memory.theme=name;}});
      title(ctx,'主线跟踪 · 强度、容量与成分','以同日披露题材观察增强、分化与降温；标签为统计描述。');panelTitle(ctx,'primary','题材强度面板');panelTitle(ctx,'detail','题材样本明细');
      ctx.set('visual',`<div class="theme-focus-controls"><select aria-label="题材范围"><option value="all">全部题材</option><option value="follow">关注题材</option><option value="active">今日有涨停</option></select><input type="search" aria-label="搜索主线题材" placeholder="搜索全部 ${d.themes.length} 个题材"><span>☆ 关注保存在当前浏览器 · 状态按样本涨停数量较昨增减</span></div><div class="theme-focus-table"></div>`);
      let revision=0,scope='all';const search=ctx.el('visual').querySelector('input');
      const host=ctx.el('visual').querySelector('.theme-focus-table');const draw=()=>{const subset={...d,themes:d.themes.filter(t=>(scope==='all'||scope==='follow'&&memory.follows.has(t.name)||scope==='active'&&t.up>0)&&t.name.includes(search.value))};host.innerHTML=subset.themes.length?themeMatrix(subset,api,ctx):empty('当前范围没有题材；可在全部题材中点击 ☆ 关注。');bindThemes(host,d,api,ctx);host.querySelectorAll('[data-theme]').forEach(b=>b.onclick=()=>show(b.dataset.theme));};
      async function show(name){const t=d.themes.find(t=>t.name===name);if(!t)return;memory.theme=name;const rev=++revision;panelTitle(ctx,'detail',name+' · '+t.count+' 只披露样本');ctx.set('table',empty('读取完整题材样本…'));ctx.set('controls','');api.state.rows=[];document.getElementById('export').disabled=true;try{const e=await api.request('/api/intraday_timeline/stocks',{theme:name},ctx.date);if(ctx.live()&&rev===revision)stockTable(ctx,e.data,api,{toolbar:false,scope:memory.theme||memory.concepts.join(',')});}catch(err){if(ctx.live()&&rev===revision)ctx.set('table',empty(err.message));}}
      ctx.el('visual').querySelector('select').onchange=e=>{scope=e.target.value;draw();};search.oninput=draw;draw();await show(d.themes.some(t=>t.name===memory.theme)?memory.theme:d.themes[0]?.name);return true;
    }
    return false;
  }
  window.ResearchDesk={tabs,render,openStock,waitData};
})();
