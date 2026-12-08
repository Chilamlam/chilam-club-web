/* Original shared-snapshot market screens. No upstream traffic from browsers. */
(() => {
  'use strict';
  const tabs=['sentiment','IntradayTimeline','Ladder'];
  const memory={mode:'gainers',pool:'U'};
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const valid=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v));
  const fmt=(v,n=0)=>valid(v)?Number(v).toLocaleString('zh-CN',{maximumFractionDigits:n,minimumFractionDigits:n}):'—';
  const signed=v=>valid(v)?(v>0?'+':'')+fmt(v,2)+'%':'—';
  const tone=v=>valid(v)?v>0?'rise':v<0?'fall':'':'';
  const stamp=s=>String(s||'').replace('T',' ').slice(0,19);
  const time=s=>String(s||'').slice(11,19);
  const title=(ctx,which,text)=>{ctx.section.querySelector(which).textContent=text;};
  function metrics(ctx,d,api){
    const s=d.summary;
    ctx.set('metrics',api.metric('上涨 / 下跌',fmt(s.up)+' / '+fmt(s.down),'家','沪深京有效报价')+
      api.metric('累计成交',fmt(s.amount_yi,2),'亿','截至当前快照，非全天预测')+
      api.metric('涨停 / 跌停',fmt(s.limit_up)+' / '+fmt(s.limit_down),'家','沪深非ST · 当前封板')+
      api.metric('炸板 / 高度',fmt(s.broken)+' / '+fmt(s.high_board),'家 / 板','曾触板未封 / 暂定连板'));
  }
  function indices(d){return '<div class="live-index-grid">'+d.indexes.map(r=>`<article><span>${esc(r.name)}</span><strong>${fmt(r.price,2)}</strong><b class="${tone(r.pct_chg)}">${signed(r.pct_chg)}</b><small>${esc(time(r.quote_time))}</small></article>`).join('')+'</div>';}
  function tinyTable(rows,cols){return '<div class="desk-scroll"><table class="matrix"><thead><tr>'+cols.map(c=>`<th>${esc(c[1])}</th>`).join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+cols.map(c=>`<td>${c[2]==='text'?esc(r[c[0]]):c[2]==='pct'?`<span class="${tone(r[c[0]])}">${signed(r[c[0]])}</span>`:fmt(r[c[0]],c[2]||0)}</td>`).join('')+'</tr>').join('')+'</tbody></table></div>';}
  const columns=[['name','名称','text'],['code','代码','text'],['price','最新价','num'],['pct_chg','涨跌幅','pct'],['amount_yi','成交额 / 亿','num'],['turnover_rate','换手率 %','num'],['industry','行业','text']];
  function render(ctx,d,api){
    if(!d.intraday)return false;
    ctx.section.classList.add('research-page');metrics(ctx,d,api);
    const c=d.coverage;
    const warning=d.stale?'行情已延迟，以下保留最近有效快照':d.last_attempt?.status==='failed'?'最近采集失败，保留有效快照':d.session;
    ctx.set('insight',`<div class="research-context ${d.stale?'live-delayed':''}"><b>${esc(warning)}</b><span>源行情 ${esc(stamp(d.quote_time))}</span><span>采集 ${esc(time(d.collected_at))} · 每5分钟</span><span>有效 ${fmt(c.fresh)} / ${fmt(c.expected)} 只</span><span>涨跌停价格匹配 ${fmt(c.limit_matched)} / ${fmt(c.limit_scope)}</span></div>`);
    ctx.set('chart-caption','已打开页面会自动读取新快照；休市停止采集，历史研究按其原有交易日展示。');
    title(ctx,'.page-heading p','统一行情快照 · 明确时间与覆盖范围 · 盘中每5分钟更新');
    if(ctx.tab==='sentiment'){
      title(ctx,'h1','市场情绪 · 盘中广度与量能');
      title(ctx,'.primary-panel h2','主要指数与日内变化');title(ctx,'.detail-panel h2','5分钟市场快照记录');
      const s=d.summary;
      ctx.set('visual',indices(d)+`<div class="breadth-panels live-breadth">${[['上涨占比',fmt(s.breadth_pct,1)+'%','上涨 /（上涨 + 下跌）'],['大涨 / 大跌',fmt(s.up5)+' / '+fmt(s.down5),'涨幅 ≥5% / ≤−5%'],['封板率',fmt(s.seal_rate,1)+'%','涨停 /（涨停 + 炸板）']].map(([l,v,n])=>`<article><h3>${l}</h3><strong>${v}</strong><p>${n}</p></article>`).join('')}</div><div class="live-series" aria-label="日内上涨下跌家数"></div>`);
      if(window.echarts&&d.series.length){
        const chart=echarts.init(ctx.el('visual').querySelector('.live-series'));api.state.charts.push(chart);
        chart.setOption({animation:false,tooltip:{trigger:'axis',renderMode:'richText'},legend:{data:['上涨','下跌']},grid:{left:50,right:20,top:35,bottom:30},xAxis:{type:'category',data:d.series.map(r=>r.time)},yAxis:{type:'value',name:'家'},series:[{name:'上涨',type:'line',data:d.series.map(r=>r.up),itemStyle:{color:'#d94964'}},{name:'下跌',type:'line',data:d.series.map(r=>r.down),itemStyle:{color:'#2b8a70'}}]});
      }
      api.dataTable(ctx,[...d.series].reverse(),[['time','采集时刻','text'],['amount_yi','累计成交 / 亿','num'],['up','上涨','int'],['down','下跌','int'],['limit_up','涨停','int'],['limit_down','跌停','int'],['broken','炸板','int'],['seal_rate','封板率 %','num'],['high_board','高度','int']]);
    }else if(ctx.tab==='IntradayTimeline'){
      title(ctx,'h1','盘中追踪 · 行业与活跃个股');title(ctx,'.primary-panel h2','行业强弱 · 等权涨幅');title(ctx,'.detail-panel h2','个股涨跌与成交排行');
      const sectors=d.sectors;
      ctx.set('visual',indices(d)+`<div class="live-sector-split"><article><h3>领先行业</h3>${tinyTable(sectors.slice(0,8),[['name','行业','text'],['pct_chg','等权涨幅','pct'],['amount_yi','成交 / 亿',1],['up','涨停',0]])}</article><article><h3>落后行业</h3>${tinyTable([...sectors].reverse().slice(0,8),[['name','行业','text'],['pct_chg','等权涨幅','pct'],['amount_yi','成交 / 亿',1],['up','涨停',0]])}</article></div>`);
      const draw=()=>{
        const key=memory.mode==='turnover'?'amount_yi':'pct_chg',dir=memory.mode==='losers'?1:-1;
        const rows=[...d.data_list].sort((a,b)=>dir*(a[key]-b[key])).slice(0,30);
        api.dataTable(ctx,rows,columns,{prefix:`<select aria-label="盘中排行"><option value="gainers">涨幅前30</option><option value="losers">跌幅前30</option><option value="turnover">成交前30</option></select>`});
        const select=ctx.el('controls').querySelector('select');select.value=memory.mode;select.onchange=()=>{memory.mode=select.value;draw();};
      };draw();
    }else{
      title(ctx,'h1','涨停梯队 · 当前封板与断板');title(ctx,'.primary-panel h2','盘中连板梯队');title(ctx,'.detail-panel h2','封板、跌停、炸板与昨日强势样本');
      const up=d.data_list.filter(r=>r.limit_status==='U');
      const levels=[...new Set(up.map(r=>r.boards))].sort((a,b)=>(b||0)-(a||0));
      ctx.set('visual',`<div class="ladder-lanes">${levels.map(level=>{const rows=up.filter(r=>r.boards===level);return `<article><header><strong>${level===null?'高度待核验':level===1?'首板':level+'板'}</strong><span>${rows.length} 家</span><small>当前仍封板 · 收盘后再确认</small></header><div>${rows.sort((a,b)=>b.amount_yi-a.amount_yi).map(r=>`<span class="live-stock-chip"><b>${esc(r.name)}</b><span>${esc(r.code)} · ${esc(r.industry)}</span><small>${fmt(r.price,2)} · ${fmt(r.amount_yi,2)} 亿</small></span>`).join('')}</div></article>`;}).join('')||'<div class="desk-empty">'+(d.summary.limit_up===0?'当前样本没有封板股票':'涨停样本尚未就绪')+'</div>'}</div>`);
      const draw=()=>{
        const rows=d.data_list.filter(r=>memory.pool==='prior'?(r.previous_boards||0)>0:r.limit_status===memory.pool).sort((a,b)=>(b.boards||0)-(a.boards||0)||b.amount_yi-a.amount_yi);
        api.dataTable(ctx,rows,[...columns,['boards','暂定高度','int'],['previous_boards','昨日高度','int']],{prefix:`<select aria-label="涨跌停范围"><option value="U">当前涨停</option><option value="D">当前跌停</option><option value="Z">曾触板未封</option><option value="prior">昨日涨停表现</option></select>`});
        const select=ctx.el('controls').querySelector('select');select.value=memory.pool;select.onchange=()=>{memory.pool=select.value;draw();};
      };draw();
    }
    return true;
  }
  window.MarketLive={tabs,render};
})();
