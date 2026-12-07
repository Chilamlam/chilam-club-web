/* Original theme research views: cycle, dated evidence, and scheduled events. */
(() => {
  'use strict';
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const valid=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v));
  const f=(v,n=0)=>valid(v)?Number(v).toLocaleString('zh-CN',{maximumFractionDigits:n}):'—';
  const pct=v=>valid(v)?(v>0?'+':'')+f(v,1)+'%':'—';
  const day=v=>String(v||'').replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3');
  const delta=(a,b)=>Math.round((Date.parse(a+'T00:00:00+08:00')-Date.parse(b+'T00:00:00+08:00'))/86400000);
  const stateClass=s=>({'初现':'new','扩散':'expand','高位分歧':'divide','修复':'repair','退潮':'fade'}[s]||'neutral');
  const badge=(s,title='')=>`<span class="tw-state ${stateClass(s)}" title="${esc(title)}">${esc(s)}</span>`;
  const empty=text=>`<div class="tw-empty">${esc(text)}</div>`;
  const stock=(r)=>`<button class="tw-stock" data-research-stock="${esc(r.ts_code)}">${esc(r.name)}</button>`;
  const memory={view:'cycle',range:20,font:12,selected:''};
  try{Object.assign(memory,JSON.parse(sessionStorage.getItem('qp-theme-context')||'{}'));}catch(_){}
  if(!['cycle','deep','calendar','members'].includes(memory.view))memory.view='cycle';
  if(![10,20,60].includes(memory.range))memory.range=20;
  function save(){try{sessionStorage.setItem('qp-theme-context',JSON.stringify(memory));}catch(_){}}
  const colors=['#4778ef','#d75c69','#169d88','#9d69ce','#d99d35','#478cba','#bc6b96','#697f34'];
  const headline=h=>{const item=(h.news||[]).find(n=>n.timing!=='盘后');return item?'相关报道 · '+item.title:h.headline;};
  function newsBlock(h){
    const rows=h.news||[];
    const row=n=>`<div class="tw-news-item"><span class="tw-news-time">${esc(n.timing)} ${esc(n.published_at.slice(11,16))}</span><a href="${esc(n.url)}" target="_blank" rel="noopener noreferrer">${esc(n.title)} ↗</a><small>${esc(n.source)} · ${esc(n.association)}</small></div>`;
    return rows.length?`<div class="tw-news"><b>当日相关报道 <small>按标题关联，未认定涨停因果</small></b>${rows.slice(0,2).map(row).join('')}${rows.length>2?`<details><summary>其余 ${rows.length-2} 条报道</summary>${rows.slice(2).map(row).join('')}</details>`:''}</div>`:`<p class="tw-news-missing">${h.news_coverage==='未取得'?'当日新闻源未取得':'当日来源标题中未检索到相关报道'}</p>`;
  }

  async function render(ctx,board,api,helpers){
    ctx.section.classList.add('theme-workspace');
    ctx.section.querySelector('h1').textContent='主线研究 · 周期、路径与催化';
    ctx.section.querySelector('.page-heading p').textContent='在同一研究日期，连接题材强度、代表股接力与后续事件。';
    ctx.section.querySelector('.primary-panel h2').textContent='题材研究工作区';
    ctx.section.querySelector('.detail-panel h2').textContent='完整披露样本';
    ctx.set('controls','');ctx.set('table','');
    const envelope=await ResearchDesk.waitData('/api/cn_mainline_cycle/meta',{},api,ctx);
    if(!ctx.live()||!envelope)return true;
    const data=envelope.data;
    if(!data?.themes?.length){ctx.set('visual',empty(envelope._meta?.note||'题材历史暂未取得'));return true;}
    let selected=[helpers.theme,memory.selected].find(name=>data.themes.some(t=>t.name===name))||data.themes[0].name;
    let detail=null,calendar=null,revision=0,search='',status='all',focusDate='',eventTheme='',eventKind='all',eventRange='upcoming',eventQuery='';
    let follows=new Set();try{follows=new Set(JSON.parse(localStorage.getItem('qp-research-follows')||'[]'));}catch(e){}
    let localChart=null;
    const details=new Map();
    const host=ctx.el('visual');
    host.innerHTML=`<div class="tw-toolbar"><div class="tw-view-tabs" role="tablist" aria-label="题材研究视图">${[['cycle','周期图'],['deep','题材深度'],['calendar','节点日历'],['members','题材明细']].map(([k,v])=>`<button data-tw-view="${k}" role="tab">${v}</button>`).join('')}</div><div class="tw-tools"><span class="tw-asof">${esc(data.trade_date)} 盘后</span><label>区间 <select aria-label="研究区间"><option value="10">近10交易日</option><option value="20">近20交易日</option><option value="60">近60交易日</option></select></label><button data-font="-1" aria-label="缩小研究字体">A−</button><button data-font="1" aria-label="放大研究字体">A+</button></div></div><div class="tw-workspace"><main class="tw-main"><div class="tw-body"></div></main><aside class="tw-rail"><div class="tw-rail-title"><b>主线目录</b><span>${data.themes.length}</span></div><input class="tw-theme-search" type="search" aria-label="搜索研究题材" placeholder="搜索题材"><select class="tw-stage-select" aria-label="按题材状态筛选"><option value="all">全部状态</option><option value="follow">已关注题材</option>${Object.keys(data.state_rules).map(s=>`<option>${esc(s)}</option>`).join('')}</select><div class="tw-theme-list"></div><div class="tw-rail-bottom"></div></aside></div>`;
    const body=host.querySelector('.tw-body'),list=host.querySelector('.tw-theme-list'),range=host.querySelector('.tw-tools select');range.value=String(memory.range);
    host.style.setProperty('--tw-font',memory.font+'px');
    ctx.set('insight',`<div class="research-context"><b>研究日期 ${esc(data.trade_date)}</b><span>历史标签按当日归因，不用今日名单回填</span><span>状态是规则观察，可展开核对</span></div>`);
    ctx.set('method',`${esc(envelope._meta?.note)}<br>状态口径：${Object.entries(data.state_rules).map(([k,v])=>esc(k+'：'+v)).join('；')}<br>归因、涨停任一缺失时该日显示—，不补零。代表股以研究截止日选取，历史收益有事后选样，不是题材指数或回测。`);

    function alive(v){return ctx.live()&&v===revision;}
    function dispose(){if(localChart){localChart.dispose();api.state.charts=api.state.charts.filter(c=>c!==localChart);localChart=null;}}
    function exported(rows,columns,source='Tushare · 逐日题材归因',kind='derived'){
      api.state.rows=rows;api.state.columns=columns;api.state.provenance={source,status:kind};document.getElementById('export').disabled=!rows.length;
    }
    function metrics(){
      const item=data.themes.find(t=>t.name===selected),matching=detail?.theme===selected?detail:null,h=matching?.timeline?.at(-1),last=matching?.timeline?.filter(d=>d.up)?.at(-1);
      helpers.setMetrics(ctx,memory.view==='calendar'&&calendar?[
        ['未来30天',calendar.events.filter(e=>e.date>data.trade_date).length+' 项','源端已列出日程'],
        ['7天内',calendar.events.filter(e=>delta(e.date,data.trade_date)>=0&&delta(e.date,data.trade_date)<=7).length+' 项','相对研究日期'],
        ['行业会议',calendar.events.filter(e=>e.kind.includes('会议')).length+' 项','会议、展会等来源分类'],
        ['已关联题材',new Set(calendar.events.flatMap(e=>e.themes)).size+' 类','公开关键词匹配']
      ]:[['所选题材',selected,item?.rule||'逐日披露归因'],['归因涨停',f(h?.up??item?.up)+' 只','当日涨停池交集'],['连板高度',f(h?.height??item?.height)+' 板','当日最高板'],['最近领涨样本',last?.leader||item?.leader||'—',last?.date||'以连板、成交额排序']]);
    }
    function directory(){
      if(memory.view==='calendar'&&calendar){
        const counts=new Map();calendar.events.forEach(e=>e.themes.forEach(t=>counts.set(t,(counts.get(t)||0)+1)));
        host.querySelector('.tw-rail-title b').textContent='节点目录';host.querySelector('.tw-rail-title span').textContent=calendar.events.length;
        host.querySelector('.tw-stage-select').hidden=true;host.querySelector('.tw-theme-search').placeholder='搜索事件题材';
        list.innerHTML=`<button class="tw-theme ${!eventTheme?'selected':''}" data-rail-event=""><span>全部日程</span><b>${calendar.events.length}</b></button>`+[...counts].filter(([t])=>t.includes(search)).sort((a,b)=>b[1]-a[1]).map(([t,n])=>`<button class="tw-theme ${eventTheme===t?'selected':''}" data-rail-event="${esc(t)}"><span>${esc(t)}</span><b>${n}</b></button>`).join('');
        list.querySelectorAll('[data-rail-event]').forEach(b=>b.onclick=()=>{eventTheme=b.dataset.railEvent;drawCalendar();});
        host.querySelector('.tw-rail-bottom').innerHTML=`<b>来源与关联</b><p>日程：东方财富财经日历</p><p>题材：公开关键词匹配，点事件资料可核对命中词。</p><p>采集 ${esc(calendar.observed_at?.slice(0,16))}</p>`;return;
      }
      host.querySelector('.tw-rail-title b').textContent='主线目录';host.querySelector('.tw-rail-title span').textContent=data.themes.length;
      host.querySelector('.tw-stage-select').hidden=false;host.querySelector('.tw-theme-search').placeholder='搜索题材';
      const items=data.themes.filter(t=>t.name.includes(search)&&(status==='all'||status==='follow'&&follows.has(t.name)||t.stage===status));
      list.innerHTML=items.length?items.map(t=>`<button class="tw-theme ${selected===t.name?'selected':''}" data-tw-theme="${esc(t.name)}"><span>${esc(t.name)}<small>${f(t.up)}涨停 · ${f(t.active_days)}日活跃</small></span>${badge(t.stage,t.rule)}</button>`).join(''):empty('没有匹配题材');
      list.querySelectorAll('[data-tw-theme]').forEach(b=>b.onclick=()=>choose(b.dataset.twTheme));
      host.querySelector('.tw-rail-bottom').innerHTML=`<button class="tw-follow" aria-pressed="${follows.has(selected)}">${follows.has(selected)?'★ 已关注':'☆ 关注'} ${esc(selected)}</button><details><summary>状态如何判定</summary>${Object.entries(data.state_rules).map(([s,r])=>`<p>${badge(s)} ${esc(r)}</p>`).join('')}</details><small>归因标签可交叉；不代表确定主线。</small>`;
      host.querySelector('.tw-follow').onclick=()=>{follows.has(selected)?follows.delete(selected):follows.add(selected);try{localStorage.setItem('qp-research-follows',JSON.stringify([...follows]));}catch(e){}directory();};
    }
    function strip(){
      const days=data.days.slice(-memory.range),market=data.market.slice(-memory.range);
      return `<div class="tw-strip-scroll"><table class="tw-strip"><thead><tr><th>交易日</th>${days.map(d=>`<th><button data-tw-date="${d}" title="打开${d}题材路径">${d.slice(5)}</button></th>`).join('')}</tr></thead><tbody>${[['上涨家数','up'],['涨停','limit_up'],['跌停','limit_down'],['炸板','broken'],['最高板','high_board']].map(([label,key])=>`<tr><th>${label}</th>${market.map(m=>`<td class="${key==='limit_down'||key==='broken'?'cool':'warm'}" style="--strength:${!m.available?0:Math.min(.72,.08+(m[key]||0)/(key==='up'?6000:key==='high_board'?15:150))}">${m.available?f(m[key]):'—'}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    }
    function heatmap(){
      const visible=[data.themes.find(t=>t.name===selected),...data.themes.filter(t=>t.name!==selected)].filter(Boolean).slice(0,16);
      return `<div class="tw-subheading"><b>题材温度矩阵</b><span>数字：当日归因涨停数 · 颜色：较前一日增减</span></div><div class="tw-heat-scroll"><table class="tw-heat"><thead><tr><th>题材</th>${data.days.slice(-memory.range).map(d=>`<th>${d.slice(5)}</th>`).join('')}<th>当前状态</th></tr></thead><tbody>${visible.map(t=>`<tr class="${t.name===selected?'chosen':''}"><th><button data-heat-theme="${esc(t.name)}">${esc(t.name)}</button></th>${t.history.slice(-memory.range).map((h,i,arr)=>{const prev=i?arr[i-1]:t.history[t.history.length-memory.range-1],diff=h.available&&prev?.available?h.up-prev.up:null;return `<td><button data-heat-theme="${esc(t.name)}" data-heat-day="${h.date}" class="tw-cell ${diff>0?'positive':diff<0?'negative':'unchanged'} ${h.up?'has-count':''}" title="${esc(t.name)} ${h.date}：${f(h.up)}只，${h.stage}">${h.available?h.up||'·':'—'}</button></td>`;}).join('')}<td>${badge(t.stage)}</td></tr>`).join('')}</tbody></table></div>`;
    }
    function bindCommon(){
      helpers.bindStock(body,api);
      body.querySelectorAll('[data-tw-date]').forEach(b=>b.onclick=()=>{focusDate=b.dataset.twDate;return show('deep');});
      body.querySelectorAll('[data-heat-theme]').forEach(b=>b.onclick=()=>{focusDate=b.dataset.heatDay||'';if(focusDate)memory.view='deep';return choose(b.dataset.heatTheme);});
      body.querySelectorAll('[data-open-view]').forEach(b=>b.onclick=()=>show(b.dataset.openView));
    }
    function drawCycle(){
      body.innerHTML=`${strip()}<div class="tw-chart-heading"><div><b>${esc(selected)}</b>${badge(detail.stage,detail.state_reason)}<span>代表股区间复权收益</span></div><button data-open-view="deep">展开题材路径 →</button></div><div class="tw-price-chart" role="img" aria-label="所选题材代表股复权收益曲线"></div><div class="tw-chart-note">共同起点 ${esc(detail.tracks[0]?.baseline||'—')} = 0%；缺少起点价格的股票不绘线。图例可切换股票，拖动底部时间轴查看区间。</div>${heatmap()}<details class="tw-method"><summary>样本与状态依据</summary><p>${esc(detail.scope)}</p><p>所选题材：${esc(detail.state_reason)}。热图比较的是逐日披露涨停数量，不是板块收益。</p></details>`;
      localChart=echarts.init(body.querySelector('.tw-price-chart'));api.state.charts.push(localChart);
      const dates=detail.timeline.map(h=>h.date);
      localChart.setOption({animation:false,color:colors,textStyle:{fontFamily:'Microsoft YaHei, Segoe UI'},tooltip:{trigger:'axis',renderMode:'richText'},legend:{type:'scroll',top:4,textStyle:{fontSize:11}},grid:{top:40,left:48,right:115,bottom:58},xAxis:{type:'category',data:dates,boundaryGap:false,axisLabel:{fontSize:10,formatter:v=>v.slice(5)}},yAxis:{type:'value',axisLabel:{fontSize:10,formatter:'{value}%'},splitLine:{lineStyle:{color:'#e9eef5'}}},dataZoom:[{type:'inside'},{type:'slider',height:17,bottom:9}],series:detail.tracks.map(t=>({name:t.name,type:'line',showSymbol:false,connectNulls:false,lineStyle:{width:1.7},data:t.points.map(p=>p.value),endLabel:{show:true,formatter:p=>t.name+' '+pct(p.value),fontSize:10},labelLayout:{hideOverlap:true},emphasis:{focus:'series'}}))});
      localChart.on('click',p=>{if(p.componentType==='series'&&dates[p.dataIndex]){focusDate=dates[p.dataIndex];show('deep');}});
      exported(detail.tracks.flatMap(t=>t.points.map(p=>({date:p.date,name:t.name,ts_code:t.ts_code,return_pct:p.value,baseline:t.baseline}))),[['date','交易日'],['name','代表股'],['ts_code','代码'],['return_pct','起点以来复权收益%'],['baseline','共同起点']]);
      bindCommon();
    }
    function drawDeep(){
      const timeline=detail.timeline.filter(h=>h.up||!h.available||h.news?.length),branches=detail.branches;
      body.innerHTML=`<div class="tw-deep-header"><div><span class="tw-kicker">THEME RESEARCH / ${esc(data.trade_date)}</span><h2>${esc(selected)} · 题材演变路径</h2><p>${esc(detail.state_reason)}。按交易日回看归因与接力，原始原因可展开。</p></div>${badge(detail.stage)}</div><div class="tw-deep-grid"><nav class="tw-date-directory" aria-label="题材历史日期"><b>历史路径 <small>${timeline.length}日</small></b>${[...timeline].reverse().map(h=>`<button data-deep-date="${h.date}" class="${focusDate===h.date?'active':''}">${h.date.slice(5)}<span>${f(h.up)} 涨停</span><small>${esc(h.leader||(h.available?'无涨停样本':'数据待补'))}</small></button>`).join('')}</nav><div class="tw-timeline">${timeline.map(h=>`<article class="tw-day" data-day="${h.date}"><div class="tw-day-marker"><time>${h.date.slice(5)}</time><small>${['日','一','二','三','四','五','六'][new Date(h.date+'T12:00:00+08:00').getUTCDay()]}</small><i></i></div><div class="tw-day-card"><header><b><em>${f(h.up)}</em> 只涨停</b><strong>${esc(headline(h))}</strong>${badge(h.stage)}</header>${newsBlock(h)}${h.leader_changed?'<div class="tw-handoff">接力观察 · 当日高度/成交排序首位发生变化</div>':''}<div class="tw-evidence">${h.evidence.slice(0,4).map(r=>`<div>${stock(r)}<span class="tw-boards">${r.boards}板</span><p>${esc(r.reason||'源端未给出详细原因')}<small class="tw-evidence-tags">${(r.themes||[]).map(esc).join(' / ')}</small></p></div>`).join('')||empty(h.available?'当日未匹配该题材的涨停样本':'所选日归因或涨停数据未取得')}${h.evidence.length>4?`<details><summary>展开其余 ${h.evidence.length-4} 只股票与原因</summary>${h.evidence.slice(4).map(r=>`<div>${stock(r)}<span class="tw-boards">${r.boards}板</span><p>${esc(r.reason||'源端未给出详细原因')}<small class="tw-evidence-tags">${(r.themes||[]).map(esc).join(' / ')}</small></p></div>`).join('')}</details>`:''}</div><footer>盘后归因 · ${esc(h.evidence[0]?.source||(h.available?'当日归因与涨停池已核对':'未取得'))}<span>${h.change===null?'':(h.change>0?'+':'')+h.change+'只 较昨'}</span></footer></div></article>`).join('')||empty('当前区间没有该题材归因记录')}</div></div><div class="tw-subheading"><b>交叉归因分支</b><span>与该题材在同股同日同时出现的标签</span></div><div class="tw-branches">${branches.map(t=>`<button data-heat-theme="${esc(t.name)}">${esc(t.name)} <b>${t.count}</b></button>`).join('')||'暂无交叉归因'}</div><details class="tw-method"><summary>阅读边界与证据来源</summary><p>${esc(detail.scope)}</p><p>这里的原因是源端盘后披露；接力变化不证明市场资金因果。0只与缺数据分别处理。</p></details>`;
      function focus(date){const card=body.querySelector('[data-day="'+CSS.escape(date)+'"]');if(card){body.querySelectorAll('.tw-day').forEach(e=>e.classList.toggle('focused',e===card));card.scrollIntoView({block:'start',behavior:'smooth'});}body.querySelectorAll('[data-deep-date]').forEach(b=>b.classList.toggle('active',b.dataset.deepDate===date));}
      body.querySelectorAll('[data-deep-date]').forEach(b=>b.onclick=()=>{focusDate=b.dataset.deepDate;focus(focusDate);});
      if(focusDate)requestAnimationFrame(()=>{if(ctx.live()&&memory.view==='deep')focus(focusDate);});
      exported(detail.timeline.flatMap(h=>h.evidence.map(e=>({...e,stage:h.stage,theme:selected}))),[['date','交易日'],['theme','题材'],['stage','状态'],['name','股票'],['ts_code','代码'],['boards','连板'],['reason','盘后归因'],['source','来源'],['source_url','来源链接']]);
      bindCommon();
    }
    function drawCalendar(){
      directory();
      const events=calendar.events||[],themeCounts=new Map();events.forEach(e=>e.themes.forEach(t=>themeCounts.set(t,(themeCounts.get(t)||0)+1)));
      body.innerHTML=`<div class="tw-event-header"><div><span class="tw-kicker">CATALYST CALENDAR</span><h2>节点时间线 <small>${esc(calendar.start_date)} — ${esc(calendar.end_date)}</small></h2></div><span class="tw-updated">采集 ${esc(calendar.observed_at?.slice(0,16).replace('T',' '))}</span></div><div class="tw-event-filters"><select aria-label="事件时间范围"><option value="upcoming">进行中与未来30天</option><option value="week">未来7天</option><option value="all">全部含过去7天</option></select><select aria-label="事件类型"><option value="all">全部类型</option>${[...new Set(events.map(e=>e.kind))].map(k=>`<option>${esc(k)}</option>`).join('')}</select><input type="search" aria-label="搜索日历事件" placeholder="搜索事件、主办方、地点"><button class="tw-selected-only">只看 ${esc(selected)}</button><button class="tw-event-clear">清除筛选</button></div><div class="tw-event-tags"><button data-event-theme="" class="${!eventTheme?'active':''}">全部 <b>${events.length}</b></button>${[...themeCounts].sort((a,b)=>b[1]-a[1]).map(([t,c])=>`<button data-event-theme="${esc(t)}" class="${eventTheme===t?'active':''}">${esc(t)} <b>${c}</b></button>`).join('')}</div><p class="tw-event-notice">事件题材由关键词关联；日程按当前采集结果展示，源端未提供首次发布时间。历史研究日下也不代表“当时已知”。<a href="https://data.eastmoney.com/cjrl/default.html" target="_blank" rel="noopener noreferrer">查看来源 ↗</a></p><div class="tw-event-results"></div>`;
      const selects=body.querySelectorAll('.tw-event-filters select'),input=body.querySelector('.tw-event-filters input');selects[0].value=eventRange;selects[1].value=eventKind;input.value=eventQuery;
      const matches=e=>(!eventTheme||e.themes.includes(eventTheme)||e.title.includes(eventTheme)||e.summary.includes(eventTheme))&&(eventKind==='all'||e.kind===eventKind)&&(!eventQuery||[e.title,e.summary,e.organizer,e.location].join(' ').toLowerCase().includes(eventQuery.toLowerCase()))&&(eventRange==='all'||e.end_date>=data.trade_date)&&(eventRange!=='week'||delta(e.date,data.trade_date)<=7);
      function drawEvents(){
        const rows=events.filter(matches),groups=new Map();rows.forEach(e=>{if(!groups.has(e.date))groups.set(e.date,[]);groups.get(e.date).push(e);});
        body.querySelector('.tw-event-results').innerHTML=`<div class="tw-subheading"><b>${rows.length} 项匹配日程</b><span>按开始日期排列 · 距离天数相对 ${esc(data.trade_date)}</span></div>${[...groups].map(([d,items])=>`<section class="tw-event-day"><header><time>${d.slice(5)}</time><small>${delta(d,data.trade_date)>0?'还有 '+delta(d,data.trade_date)+' 天':d===data.trade_date?'研究当日':'已开始'}</small></header><div>${items.map(e=>`<article data-event-id="${esc(e.id)}"><div class="tw-event-line"><span class="tw-kind">${esc(e.kind)}</span>${e.themes.map(t=>`<button data-event-theme="${esc(t)}">${esc(t)}</button>`).join('')}<strong>${esc(e.title)}</strong></div><p>${esc(e.summary.slice(0,150)||'源端未提供事件简介')}${e.summary.length>150?'…':''}</p><footer><span>${esc(e.date)}${e.end_date!==e.date?' 至 '+esc(e.end_date):''}</span>${e.location?`<span>${esc(e.location)}</span>`:''}<a href="${esc(e.source_url)}" target="_blank" rel="noopener noreferrer">${esc(e.source)} ↗</a></footer>${e.summary.length>150||e.organizer?`<details><summary>事件资料与关联依据</summary><p>${esc(e.summary)}</p><p>主办方：${esc(e.organizer||'源端未列出')}</p><p>匹配题材：${e.themes.map(t=>esc(t)+'（'+(calendar.tag_rules[t]||[]).filter(w=>(e.title+' '+e.summary).toLowerCase().includes(w.toLowerCase())).map(esc).join('、')+'）').join('；')||'未匹配'}</p></details>`:''}</article>`).join('')}</div></section>`).join('')||empty('该筛选下没有日程；可清除筛选查看完整来源记录。')}`;
        body.querySelectorAll('[data-event-theme]').forEach(b=>b.onclick=()=>{eventTheme=b.dataset.eventTheme;drawCalendar();});
        exported(rows.map(e=>({...e,themes:e.themes.join(' / ')})),[['date','开始日期'],['end_date','结束日期'],['title','事件'],['kind','类型'],['themes','关键词关联题材'],['summary','来源摘要'],['organizer','主办方'],['source','来源'],['source_url','来源链接'],['observed_at','采集时间'],['known_at','首次发布时间（源端未提供）']],'东方财富 · 财经日历','real');
      }
      selects[0].onchange=e=>{eventRange=e.target.value;drawEvents();};selects[1].onchange=e=>{eventKind=e.target.value;drawEvents();};input.oninput=e=>{eventQuery=e.target.value;drawEvents();};
      body.querySelector('.tw-selected-only').onclick=()=>{eventTheme=selected;drawCalendar();};body.querySelector('.tw-event-clear').onclick=()=>{eventTheme='';eventKind='all';eventQuery='';eventRange='upcoming';drawCalendar();};drawEvents();
    }
    async function show(view){
      memory.view=view;memory.selected=selected;save();const v=++revision;dispose();ctx.section.classList.toggle('tw-members-view',view==='members');
      directory();
      host.querySelectorAll('[data-tw-view]').forEach(b=>{b.classList.toggle('active',b.dataset.twView===view);b.setAttribute('aria-selected',String(b.dataset.twView===view));});
      range.disabled=view==='calendar'||view==='members';exported([],[]);body.innerHTML=empty('正在读取 '+selected+' 的研究资料…');
      try{
        if(view==='calendar'){
          if(!calendar){const e=await api.request('/api/intraday_timeline/theme_catalysts',{},ctx.date);if(!alive(v))return;calendar=e.data;if(!calendar?.events)throw new Error(e._meta?.note||'事件日历暂不可用');}
          if(!alive(v))return;if(!calendar.events.length){body.innerHTML=empty('本次未取得事件日历，可点击刷新重试。');return;}drawCalendar();
        }else if(view==='members'){
          const e=await api.request('/api/intraday_timeline/stocks',{theme:selected},ctx.date);if(!alive(v))return;
          body.innerHTML=`<div class="tw-member-intro"><b>${esc(selected)} · 完整披露样本</b><span>${e.data.data_list.length} 只 · 近11交易日已披露归因</span><button data-open-view="deep">查看逐日路径 →</button></div>`;
          ctx.section.querySelector('.detail-panel h2').textContent=selected+' · 完整披露样本';helpers.stockTable(ctx,e.data,api,{toolbar:false,scope:selected});bindCommon();
        }else{
          const key=selected+':'+memory.range;
          if(!details.has(key)){const e=await api.request('/api/cn_mainline_cycle/report',{theme:selected,limit:memory.range},ctx.date);if(!alive(v))return;if(!e.data?.timeline)throw new Error(e._meta?.note||'题材历史暂不可用');details.set(key,e.data);}
          if(!alive(v))return;detail=details.get(key);view==='deep'?drawDeep():drawCycle();
        }
        metrics();
        ctx.section.dataset.source=view==='calendar'?'real':envelope._meta?.status||'derived';
        ctx.set('status',esc(view==='calendar'?'真实日程 · 东方财富财经日历 · 当前所见，首次发布时间未知':'派生观察 · Tushare逐日涨停归因 / 复权行情 / 财联社与东方财富报道 · '+data.trade_date));
      }catch(e){if(alive(v)){exported([],[]);body.innerHTML=empty(e.message);}}
      if(ctx.live()&&document.body.dataset.embedded==='true')window.parent.postMessage({isStreamlitMessage:true,type:'streamlit:setFrameHeight',height:1700},'*');
    }
    async function choose(name){selected=name;helpers.selectTheme(name);directory();return show(memory.view);}
    host.querySelectorAll('[data-tw-view]').forEach(b=>b.onclick=()=>{focusDate='';return show(b.dataset.twView);});
    range.onchange=()=>{memory.range=Number(range.value);focusDate='';show(memory.view);};
    host.querySelector('.tw-theme-search').oninput=e=>{search=e.target.value;directory();};
    host.querySelector('.tw-stage-select').onchange=e=>{status=e.target.value;directory();};
    host.querySelectorAll('[data-font]').forEach(b=>b.onclick=()=>{memory.font=Math.max(11,Math.min(16,memory.font+Number(b.dataset.font)));host.style.setProperty('--tw-font',memory.font+'px');});
    directory();await show(memory.view);return true;
  }
  window.ThemeWorkspace={render};
})();
