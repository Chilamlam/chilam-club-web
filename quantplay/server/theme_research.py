"""Dated theme evolution, comparable stock paths and a sourced event calendar.

Attribution is read on each historical session. Counts describe disclosed
limit-up samples, never a tradable theme index or a verified causal claim.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import html
import json
import re
import threading
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed

import requests
try:
    from . import research_data as R
except ImportError:
    import research_data as R

VERSION = 'theme-workspace-4'
EM_URL = 'https://datacenter-web.eastmoney.com/api/data/v1/get'
CALENDAR_URL = 'https://data.eastmoney.com/cjrl/default.html'
_pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix='theme-research')
_jobs, _memory, _progress = {}, {}, {}
_lock = threading.Lock()
_news_rate_lock = threading.Lock()
_news_last_request = 0.0
STATE_RULES = {
    '初现': '前5个交易日无归因涨停，当日首次出现',
    '扩散': '至少3只归因涨停，较昨日增加且达到昨日1.5倍',
    '高位分歧': '近5日曾有至少4板，当日涨停减少，仍有涨停',
    '修复': '前一日数量回落后，当日涨停数量增加',
    '退潮': '近5日峰值至少3只，当日不超过峰值一半且低于昨日',
    '震荡': '未达到以上条件；不代表确定的市场周期',
    '待观察': '当日没有归因涨停样本',
    '缺数据': '当日或判断所需历史归因、涨停数据未取得',
}


def iso(day):
    return dt.datetime.strptime(str(day).replace('-', '')[:8], '%Y%m%d').date().isoformat()


def stage(history):
    h = history[-1]
    prior = history[-6:-1]
    if not h['available'] or not prior or any(not p['available'] for p in prior):
        return '缺数据'
    n, yesterday = h['up'], prior[-1]['up']
    peak = max(p['up'] for p in prior)
    if n > 0 and peak == 0: return '初现'
    if n < yesterday and peak >= 3 and n <= peak / 2: return '退潮'
    if n > 0 and n < yesterday and max(p['height'] for p in prior) >= 4: return '高位分歧'
    if len(prior) >= 2 and n > yesterday and yesterday < prior[-2]['up']: return '修复'
    if n >= 3 and n > yesterday and n >= yesterday * 1.5: return '扩散'
    return '震荡' if n else '待观察'


def summarize(days, daily, limits, attrs, coverage, names):
    """Pure point-in-time aggregation. A later tag cannot alter an earlier day."""
    events, by_theme, market = {}, defaultdict(dict), []
    for day in days:
        quotes = {r['ts_code']: r for r in daily.get(day, [])}
        limit = {r['ts_code']: r for r in limits.get(day, [])}
        available = coverage.get(day, False)
        market.append({**R.market_day(daily.get(day, []), limits.get(day, []), day), 'available': available})
        entries = []
        for short, a in attrs.get(day, {}).items():
            code = next((c for c in limit if c.split('.')[0] == short), None)
            if not code or limit[code].get('limit') != 'U': continue
            q, l = quotes.get(code, {}), limit[code]
            tags = R.labels(a.get('theme'))
            e = dict(ts_code=code, name=names.get(code, (l.get('name', short),))[0], themes=tags,
                     boards=int(R.num(l.get('limit_times')) or 1), pct=R.rounded(q.get('pct_chg')),
                     amount_yi=R.rounded((R.num(q.get('amount')) or 0) / 100000),
                     reason=a.get('reason') or a.get('public_reason') or '', source=a.get('source'),
                     source_url=a.get('source_url'), date=iso(day))
            entries.append(e)
            for tag in tags: by_theme[tag].setdefault(day, []).append(e)
        events[day] = sorted(entries, key=lambda e:(e['boards'], e['amount_yi'] or 0), reverse=True)
    themes = []
    for tag, day_members in by_theme.items():
        hist = []
        for day in days:
            members = day_members.get(day, [])
            lead = max(members, key=lambda e:(e['boards'], e['amount_yi'] or 0), default={})
            hist.append(dict(date=iso(day), available=coverage.get(day, False), up=len(members) if coverage.get(day) else None,
                height=max([e['boards'] for e in members] or [0]) if coverage.get(day) else None,
                amount_yi=R.rounded(sum(e['amount_yi'] or 0 for e in members)) if coverage.get(day) else None,
                leader=lead.get('name'), leader_code=lead.get('ts_code')))
            hist[-1]['stage'] = stage(hist)
        latest = hist[-1]
        themes.append(dict(name=tag, history=hist, up=latest['up'], stage=latest['stage'], height=latest['height'],
            leader=latest['leader'], last_active=max(day_members), active_days=sum(bool(x['up']) for x in hist[-20:]),
            total=sum(x['up'] or 0 for x in hist[-20:]), amount_yi=latest['amount_yi'],
            first_seen=min(day_members), rule=STATE_RULES[latest['stage']]))
    themes.sort(key=lambda t:(t['up'] or 0,t['total'],t['amount_yi'] or 0),reverse=True)
    return dict(days=days, market=market, themes=themes, events=events)


def build(T, td):
    days = R.sessions(T, td, 61)
    if len(days) < 21: raise ValueError('历史交易日历不足')
    raw, errors, jobs = {}, {}, []
    for day in days:
        for name in ('daily', 'adj_factor', 'limit_list_d', 'kpl_list'):
            jobs.append((day, name))
    def fetch(pair):
        day, name = pair
        try:
            params = dict(src='财联社',start_date=iso(day)+' 00:00:00',end_date=iso(day)+' 23:59:59') if name=='major_news' else dict(trade_date=day)
            return pair, R.source(T, name, **params), None
        except Exception: return pair, [], '数据未取得'
    with ThreadPoolExecutor(max_workers=5) as workers:
        for i, job in enumerate(as_completed([workers.submit(fetch,p) for p in jobs])):
            pair, value, error = job.result(); raw[pair] = value
            if error: errors['/'.join(pair)] = error
            _progress[td] = '正在整理题材历史 %d / %d' % (i+1, len(jobs))
    coverage = {d:bool(raw[d,'daily'] and raw[d,'limit_list_d'] and raw[d,'kpl_list']) for d in days}
    attrs = {d:R.attribution(raw[d,'kpl_list'], [], d) for d in days}
    names = T.stock_names()
    data = summarize(days, {d:raw[d,'daily'] for d in days}, {d:raw[d,'limit_list_d'] for d in days}, attrs, coverage, names)
    data['news'],data['news_coverage']={},{}
    def news(day):
        # Reuse earlier permitted Tushare archives without spending another
        # request on its 30/hour news quota. Public headlines fill date gaps.
        params=dict(src='财联社',start_date=iso(day)+' 00:00:00',end_date=iso(day)+' 23:59:59')
        saved=R.read_disk('raw:major_news:'+json.dumps(params,sort_keys=True),172800)
        if saved is not None and len(saved)<400:return day,normalize_news(saved,iso(day)),'已读取'
        try:
            archive=R.cached(T,'dated-public-news-1:'+day,172800,lambda:fetch_public_news(iso(day)))
            return day,archive['news'],archive['coverage']
        except Exception:return day,[],'未取得'
    with ThreadPoolExecutor(max_workers=3) as workers:
        for i,future in enumerate(as_completed([workers.submit(news,d) for d in reversed(days)])):
            d,items,coverage=future.result();data['news'][d]=items;data['news_coverage'][d]=coverage
            if coverage!='已读取':errors[d+'/news']=coverage
            _progress[td]='正在归档当日相关报道 %d / %d'%(i+1,len(days))
    # Retain only evidence stocks' price histories. The common baseline does not
    # restart at a later stock's first price, and missing prices stay missing.
    codes = {r['ts_code'] for rows in data['events'].values() for r in rows}
    quotes = {c:[] for c in codes}
    for d in days:
        factors = {r['ts_code']:R.num(r.get('adj_factor')) for r in raw[d,'adj_factor']}
        rows = {r['ts_code']:r for r in raw[d,'daily']}
        for c in codes:
            close, fac = R.num(rows.get(c,{}).get('close')), factors.get(c)
            quotes[c].append(close*fac if close is not None and fac is not None else None)
    data.update(quality_version=R.QUALITY_VERSION,prices=quotes, names={c:names.get(c,(c,))[0] for c in codes}, source_errors=errors,
                trade_date=iso(td), built_at=dt.datetime.now(R.CST).isoformat())
    return R.clean(data)


def snapshot(T, td, blocking=False):
    key = VERSION + ':' + td
    with _lock:
        cached = _memory.get(key)
        if cached and time.time()-cached[0] < (120 if cached[1].get('source_errors') else 900): return cached[1]
        saved = R.read_disk(key, 86400)
        def usable(value):
            return value and value.get('quality_version')==R.QUALITY_VERSION and (not value.get('source_errors') or R.read_disk(key,120))
        if usable(saved): _memory[key] = (time.time(),saved); return saved
        job = _jobs.get(key)
        if job is None:
            def create():
                with R.build_lock(key):
                    data = R.read_disk(key,86400)
                    if not usable(data): data = build(T,td); R.write_disk(key,data)
                return data
            job = _pool.submit(create); _jobs[key] = job
    if not blocking and not job.done(): return None
    try:
        data = job.result(timeout=600)
        with _lock: _memory[key]=(time.time(),data)
        return data
    finally:
        with _lock: _jobs.pop(key,None)


def meta_packet(T,q):
    td=T.resolve_trade_date(q);data=snapshot(T,td)
    if data is None:return T.packet(td=td,status='partial',pending=True,note=_progress.get(td,'首次构建近60交易日题材档案'))
    return T.packet(data['themes'],td,status='partial' if data['source_errors'] else 'derived',
        source='Tushare · 开盘啦 / 日线 / 涨停池；财联社 / 东方财富报道', themes=data['themes'],days=[iso(d) for d in data['days']],
        market=data['market'],state_rules=STATE_RULES,built_at=data['built_at'],source_errors=data['source_errors'],
        note='逐日开盘啦归因与当日涨停池取交集；一股可多题材。状态为公开规则描述。曲线为所选代表股复权收益，不是题材指数。')


def theme_detail(data, theme, count=60):
    item=next((t for t in data['themes'] if t['name']==theme), None)
    if item is None: return dict(theme=theme,timeline=[],tracks=[],branches=[])
    count=max(10,min(60,count));days=data['days'][-count:]
    timeline=[];members=Counter();branches=Counter()
    for day in days:
        rows=[e for e in data['events'][day] if theme in e['themes']]
        point=next(p for p in item['history'] if p['date']==iso(day))
        for r in rows:
            members[r['ts_code']]+=1
            branches.update(t for t in r['themes'] if t!=theme)
        prior=timeline[-1]['up'] if timeline else None
        lead=rows[0] if rows else {}
        related=related_news(data.get('news',{}).get(day,[]),theme,rows)
        timeline.append(dict(**point, evidence=rows,
            change=point['up']-prior if point['up'] is not None and prior is not None else None,
            headline=('数据待补' if not point['available'] else f"{lead['name']}领涨样本 · 最高{point['height']}板" if lead else '当日未匹配该题材涨停样本'),
            news=related,news_coverage=data.get('news_coverage',{}).get(day,'未取得'),
            leader_changed=bool(timeline and lead.get('ts_code') and timeline[-1].get('leader_code') and lead['ts_code']!=timeline[-1]['leader_code'])))
    most_recent={e['ts_code']:e for day in days for e in data['events'][day] if theme in e['themes']}
    ordered=sorted(members,key=lambda c:(any(e['ts_code']==c for e in timeline[-1]['evidence']),most_recent[c]['boards'],members[c],most_recent[c]['amount_yi'] or 0),reverse=True)[:8]
    start=len(data['days'])-len(days)
    tracks=[]
    for code in ordered:
        values=data['prices'][code][start:];base=values[0]
        points=[dict(date=iso(d),value=R.rounded((v/base-1)*100) if v is not None and base else None) for d,v in zip(days,values)]
        tracks.append(dict(ts_code=code,name=data['names'][code],points=points,appearances=members[code],
            boards=most_recent[code]['boards'],baseline=iso(days[0]),baseline_available=bool(base)))
    return dict(theme=theme,stage=item['stage'],state_reason=item['rule'],timeline=timeline,tracks=tracks,
        branches=[dict(name=k,count=v) for k,v in branches.most_common(16)],
        scope='逐日归因涨停样本；同现标签是交叉归因，不是确认的产业上下游。曲线代表股按研究截止日选取，含事后选样，不用于无偏回测。')


def normalize_news(rows, date):
    result={}
    for r in rows:
        stamp=str(r.get('pub_time') or '')
        if stamp[:10]!=date:continue
        try:dt.datetime.fromisoformat(stamp)
        except ValueError:continue
        title=plain(r.get('title'));url=str(r.get('url') or '')
        if not title or not re.match(r'^https?://[^\s/]+(?:/|$)',url):continue
        result[url]=dict(title=title,url=url,published_at=stamp,source=plain(r.get('src')) or '财联社',
            timing='盘前' if stamp[11:16]<'09:30' else '盘中' if stamp[11:16]<='15:00' else '盘后')
    return sorted(result.values(),key=lambda r:r['published_at'])


def fetch_public_news(date):
    """Follow the source's descending realSort cursor to archive one CST day."""
    global _news_last_request
    end=dt.datetime.fromisoformat(date+'T23:59:59').replace(tzinfo=R.CST)
    cursor=str(int(end.timestamp()))+'999999';rows=[];complete=False
    for _ in range(15):
        with _news_rate_lock:
            delay=.3-(time.monotonic()-_news_last_request)
            if delay>0:time.sleep(delay)
            _news_last_request=time.monotonic()
        params=dict(client='web',biz='web_724',fastColumn='102',sortEnd=cursor,pageSize=100,req_trace=1)
        response=requests.get('https://np-listapi.eastmoney.com/comm/web/getFastNewsList',params=params,
            timeout=(5,15),headers={'User-Agent':'Mozilla/5.0','Referer':'https://kuaixun.eastmoney.com/'})
        response.raise_for_status();payload=response.json();data=payload.get('data') or {};items=data.get('fastNewsList')
        if str(payload.get('code'))!='1' or not isinstance(items,list):raise ValueError('快讯格式不符')
        if any(str(r.get('showTime') or '')[:10]>date for r in items):raise ValueError('快讯未遵循历史日期')
        for r in items:
            code=str(r.get('code') or '')
            if code.isdigit() and str(r.get('showTime') or '')[:10]==date:
                rows.append(dict(title=r.get('title'),pub_time=r['showTime'],src='东方财富快讯',url='https://finance.eastmoney.com/a/'+code+'.html'))
        if not items or any(str(r.get('showTime') or '')[:10]<date for r in items):complete=True;break
        following=str(data.get('sortEnd') or '')
        if not following.isdigit() or int(following)>=int(cursor):raise ValueError('快讯分页游标未前进')
        cursor=following
    return dict(news=normalize_news(rows,date),coverage='已读取' if complete else '来源截断')


def related_news(news,theme,evidence):
    names=[r['name'] for r in evidence if len(r['name'])>=3]
    words=list(dict.fromkeys([theme]+NEWS_TAGS.get(theme,EVENT_TAGS.get(theme,[]))))
    matches=[]
    for r in news:
        mentions=[name for name in names if name in r['title']]
        hit=[w for w in words if matches_word(w,r['title'])]
        if mentions or hit:
            score=30*len(mentions)+10*(theme in hit)+len(hit)
            matches.append((score,{**r,'association':'文中提及 '+ '、'.join(mentions) if mentions else '标题匹配 '+ '、'.join(hit)}))
    return [r for _,r in sorted(matches,key=lambda pair:(pair[0],pair[1]['published_at']),reverse=True)]


def report_packet(T,q):
    td=T.resolve_trade_date(q);data=snapshot(T,td)
    if data is None:return T.packet(td=td,status='partial',pending=True,note=_progress.get(td,'正在准备题材历史'))
    theme=T.param(q,'theme') or (data['themes'][0]['name'] if data['themes'] else '')
    try:count=int(T.param(q,'limit') or 60)
    except ValueError:count=60
    detail=theme_detail(data,theme,count)
    return T.packet(td=td,status='derived',source='Tushare · 逐日归因 / 复权行情',note=detail.get('scope',''),**detail)


# Explicit keyword mappings, surfaced as a rule association, not publisher tags.
EVENT_TAGS={
    '算力':['算力','数据中心','云计算','GPU','英伟达','NVIDIA','服务器','人工智能','AI'],
    '芯片':['芯片','半导体','集成电路','晶圆','英伟达','博通'],
    '机器人':['机器人','具身智能','自动化','智能制造'],
    '通信':['通信','光通信','光模块','6G','5G'],
    'AI应用':['人工智能','大模型','AI','机器学习','神经信息处理'],
    '医药':['医药','医疗','生物医药','中药','脑机','健康'],
    '汽车':['汽车','新能源车','自动驾驶','车展'],
    '电力':['电力','电网','储能','光伏','新能源','能源'],
    '商业航天':['航天','航空','卫星','低空'],
    '消费':['消费','零售','电商','食品','家电','美博'],
    '农业':['农业','农产品','种业','粮食'],
    '有色金属':['有色','金属','电解铝','铜','黄金','稀土'],
    '化工':['化工','材料','塑料','橡胶'],
    '宏观':['GDP','CPI','PMI','PPI','非农','利率','美联储','央行','储备','就业','货币','通胀'],
}
NEWS_TAGS={
    '算力':['算力','数据中心','云计算','服务器','GPU','IDC','英伟达','液冷'],
    '算力租赁':['算力租赁','智算','云计算','GPU'],
    '华为概念':['华为','鸿蒙','海思'],
    '量子科技':['量子','量子通信','量子计算'],
    '数字经济':['数字经济','数据要素','数字中国','数据交易'],
    'AI应用':['AI应用','大模型','智能体','生成式AI','人工智能应用'],
    '机器人':['机器人','具身智能','人形'],
}


def plain(text):return html.unescape(re.sub(r'<[^>]*>','',str(text or ''))).strip()


def matches_word(word,text):
    return bool(re.search(r'(?<![A-Za-z])'+re.escape(word)+r'(?![A-Za-z])',text,re.I)) if word.isascii() else word in text


def event_tags(text):
    return [tag for tag,words in EVENT_TAGS.items() if any(matches_word(w,text) for w in words)]


def normalize_events(rows, observed_at):
    unique={}
    for row in rows:
        start=str(row.get('START_DATE') or '')[:10];end=str(row.get('END_DATE') or start)[:10]
        try:dt.date.fromisoformat(start);dt.date.fromisoformat(end)
        except ValueError:continue
        title=plain(row.get('FE_NAME'));content=plain(row.get('CONTENT'))
        if not title or end<start:continue
        key=(start,end,re.sub(r'\s+','',title))
        unique[key]=dict(id='em-'+hashlib.sha256('|'.join(key).encode()).hexdigest()[:16],date=start,end_date=end,
            title=title,summary=content[:500],kind=plain(row.get('FE_TYPE')) or '财经日程',
            themes=event_tags(title+' '+content),location=plain(row.get('CITY')),organizer=plain(row.get('SPONSOR_NAME')),
            source='东方财富 · 财经日历',source_url=CALENDAR_URL,known_at=None,observed_at=observed_at)
    return sorted(unique.values(),key=lambda e:(e['date'],e['title']))


def fetch_calendar(start,end):
    rows=[];total=None;pages=None
    for page in range(1,16):
        p=dict(reportName='RPT_CPH_FECALENDAR',columns='START_DATE,END_DATE,FE_CODE,FE_NAME,FE_TYPE,CONTENT,STD_TYPE_CODE,SPONSOR_NAME,CITY',
               sortColumns='START_DATE,FE_CODE',sortTypes='1,1',pageSize=100,pageNumber=page,source='WEB',client='WEB',
               filter=f"(END_DATE>='{start}')(START_DATE<='{end}')")
        response=requests.get(EM_URL,params=p,timeout=(5,18),headers={'User-Agent':'Mozilla/5.0','Referer':CALENDAR_URL})
        response.raise_for_status();payload=response.json();result=payload.get('result') or {}
        if payload.get('success') is not True:raise ValueError('财经日历暂不可用')
        if total is None:
            total=int(result.get('count',0));pages=int(result.get('pages',0))
            if pages>15:raise ValueError('财经日历超出本次分页范围')
        if int(result.get('count',0))!=total:raise ValueError('财经日历分页发生变化')
        rows.extend(result.get('data') or [])
        if page>=pages:break
    if len(rows)!=total:raise ValueError('财经日历分页不完整')
    stamp=dt.datetime.now(R.CST).isoformat()
    normalized=normalize_events(rows,stamp)
    if any(e['date']>end or e['end_date']<start for e in normalized):raise ValueError('财经日历未遵循请求日期')
    return dict(events=normalized,observed_at=stamp,raw_count=len(rows))


def calendar_packet(T,q):
    td=T.resolve_trade_date(q);anchor=dt.date.fromisoformat(iso(td));start=(anchor-dt.timedelta(days=7)).isoformat();end=(anchor+dt.timedelta(days=30)).isoformat()
    try:
        bundle=R.cached(T,VERSION+':calendar:'+start+':'+end,1800,lambda:fetch_calendar(start,end))
    except Exception:
        return T.packet(td=td,status='unavailable',source='东方财富 · 财经日历',note='事件源暂不可用；未生成替代事件',events=[])
    events=bundle['events'];theme=T.param(q,'theme')
    if theme:events=[e for e in events if theme in e['themes'] or theme in e['title'] or theme in e['summary']]
    return T.packet(events,td,status='real',source='东方财富 · 财经日历',frequency='源端日程 / 30分钟缓存',events=events,
        observed_at=bundle['observed_at'],raw_count=bundle['raw_count'],start_date=start,end_date=end,
        tag_rules=EVENT_TAGS,note='日程保留源端标题、日期和来源。题材为公开关键词关联，非已验证的价格催化；公司受益关系未自动认定。源端不提供首次发布时间，历史查询展示当前所见日程，不能视为当时已知。')
