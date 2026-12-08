"""Original research desk: dated evidence, exchange windows, and minute replay.

The HTTP UI and Streamlit component share this module. Raw source responses are
cached atomically on disk so daily research survives worker restarts. Heavy
snapshots build in one background job; callers receive progress while it runs.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import math
import os
from pathlib import Path
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import contextmanager

import numpy as np
import pandas as pd
import requests
try:
    from . import deviation_rules as W
    from .theme_rules import is_attribute_board
except ImportError:
    import deviation_rules as W
    from theme_rules import is_attribute_board

VERSION = 'research-2.2'
QUALITY_VERSION = 2
CST = dt.timezone(dt.timedelta(hours=8))
CACHE = Path(os.environ.get('QP_CACHE_DIR') or Path(__file__).resolve().parents[1] / '.cache')
_jobs = {}
_job_lock = threading.Lock()
_builder = ThreadPoolExecutor(max_workers=2, thread_name_prefix='research-build')
_memory = {}
_progress = {}
_failures = {}
_rate_lock = threading.Lock()
_last_request = 0.0
BENCHMARKS = {'SH': ('000002.SH', '上证A股'), 'SZ': ('399107.SZ', '深证A股'),
              'GEM': ('399102.SZ', '创业板综'), 'STAR': ('000688.SH', '科创50')}
THS_URL = 'https://data.10jqka.com.cn/dataapi/limit_up/limit_up_pool'
RULE_URLS = ['https://www.sse.com.cn/lawandrules/sselawsrules2025/stocks/exchange/c/c_20260424_10816482.shtml',
             'https://docs.static.szse.cn/www/lawrules/rule/trade/W020260424690713155663.pdf']


def clean(value):
    if isinstance(value, dict): return {str(k): clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)): return [clean(v) for v in value]
    if isinstance(value, np.generic): value = value.item()
    if isinstance(value, float) and not math.isfinite(value): return None
    return value


def num(value):
    try:
        val = float(value)
        return val if math.isfinite(val) else None
    except (ValueError, TypeError): return None


def rounded(value, digits=2):
    val = num(value)
    return round(val, digits) if val is not None else None


def ratio(a, b, scale=100):
    a, b = num(a), num(b)
    return rounded(a / b * scale) if a is not None and b else None


def disk_path(key):
    return CACHE / (hashlib.sha256(key.encode()).hexdigest() + '.json')


def read_disk(key, ttl):
    try:
        path = disk_path(key)
        if time.time() - path.stat().st_mtime <= ttl:
            return json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError): pass
    return None


def write_disk(key, value):
    CACHE.mkdir(parents=True, exist_ok=True)
    path = disk_path(key)
    temp = path.with_suffix('.%s.%s.tmp' % (os.getpid(), threading.get_ident()))
    temp.write_text(json.dumps(clean(value), ensure_ascii=False, separators=(',', ':'), allow_nan=False), encoding='utf-8')
    temp.replace(path)


@contextmanager
def build_lock(key):
    """OS lock shared by web workers and collector; released on process exit."""
    CACHE.mkdir(parents=True, exist_ok=True)
    handle = disk_path(key).with_suffix('.lock').open('a+b')
    handle.write(b'0'); handle.flush(); deadline = time.monotonic() + 600
    locked = False
    try:
        while not locked:
            handle.seek(0)
            try:
                if os.name == 'nt':
                    import msvcrt
                    msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                locked = True
            except (OSError, BlockingIOError):
                if time.monotonic() >= deadline: raise TimeoutError('研究缓存正在由其他进程构建，请稍后刷新')
                time.sleep(.3)
        yield
    finally:
        if locked:
            handle.seek(0)
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
        handle.close()


def cached(T, key, ttl, fn):
    def load():
        result = read_disk(key, ttl)
        if result is None:
            result = clean(fn())
            write_disk(key, result)
        return result
    return T.cached(VERSION + key, min(ttl, 3600), load)


def source(T, name, **params):
    # Previously an early empty limit pool was retained for 48 hours. Do not
    # reuse that generation, or cache an unpublished response as a valid zero.
    critical = name in ('daily', 'adj_factor', 'index_daily', 'daily_basic', 'limit_list_d', 'kpl_list')
    key = ('validated-raw:' if critical else 'raw:') + name + ':' + json.dumps(params, sort_keys=True)
    # Nonempty historical prices from the previous cache remain reusable.
    if critical:
        old = read_disk('raw:' + name + ':' + json.dumps(params, sort_keys=True), 172800)
        if old and name != 'limit_list_d':
            return old
    # Two days allow corrected daily publications to be picked up on later runs.
    def fetch():
        global _last_request
        with _rate_lock:
            delay=1.1-(time.monotonic()-_last_request)
            if delay>0:time.sleep(delay)
            _last_request=time.monotonic()
        rows = T._records(getattr(T._api(), name)(**params))
        if critical and not rows:
            raise ValueError('所选日期行情未发布或源端暂缺')
        if params.get('trade_date') and name in ('daily', 'adj_factor', 'daily_basic', 'limit_list_d', 'kpl_list'):
            if any(str(r.get('trade_date')) != params['trade_date'] for r in rows):
                raise ValueError('源端行情日期与请求不一致')
        if name == 'limit_list_d' and any(r.get('limit') not in ('U', 'D', 'Z') for r in rows):
            raise ValueError('涨跌停清单字段不完整')
        return rows
    return cached(T, key, 172800, fetch)


def sessions(T, td, count=42):
    start = (dt.datetime.strptime(td, '%Y%m%d') - dt.timedelta(days=count * 2 + 25)).strftime('%Y%m%d')
    rows = source(T, 'trade_cal', exchange='SSE', start_date=start, end_date=td, is_open='1')
    return sorted(str(r['cal_date']) for r in rows if int(r['is_open']) == 1 and str(r['cal_date']) <= td)[-count:]


def board(code, name=''):
    if 'ST' in name.upper() or name.startswith(('N', 'C', '退')): return 'SPECIAL'
    if code.startswith(('300', '301')): return 'GEM'
    if code.startswith(('688', '689')): return 'STAR'
    if code.endswith('.SH') and code.startswith(('600', '601', '603', '605')): return 'SH'
    if code.endswith('.SZ') and code.startswith(('000', '001', '002', '003')): return 'SZ'
    return 'OTHER'


def deviation_windows(prices, index, dates, end, length, reset=None):
    """All suffixes within N sessions; exactly joined, adjusted closes, no gaps.

    A known serious announcement resets the measurement from its next session.
    A missing bar inside a candidate window invalidates that window. The caller
    requires full calendar coverage before ranking a stock.
    """
    candidates = []
    for start in range(max(1, end-length+1), end+1):
        if reset and dates[start] <= reset: continue
        if any(num(v) is None or v <= 0 for v in prices[start-1:end+1] + index[start-1:end+1]): continue
        stock = (prices[end] / prices[start-1] - 1) * 100
        bench = (index[end] / index[start-1] - 1) * 100
        candidates.append({'start': dates[start], 'base_date': dates[start-1], 'end': dates[end],
                           'length': end-start+1, 'deviation': stock-bench,
                           'stock_return': stock, 'index_return': bench})
    if not candidates: return None
    return {'high': max(candidates, key=lambda x: (x['deviation'], x['length'])),
            'low': min(candidates, key=lambda x: (x['deviation'], -x['length']))}


def market_day(rows, limits, date):
    changes = [r['pct_chg'] for r in rows if num(r.get('pct_chg')) is not None]
    known = bool(limits)
    u = sum(r.get('limit') == 'U' for r in limits) if known else None
    z = sum(r.get('limit') == 'Z' for r in limits) if known else None
    return dict(date=date, total=len(rows), up=sum(v>0 for v in changes), down=sum(v<0 for v in changes),
                flat=sum(v==0 for v in changes), up5=sum(v>=5 for v in changes), down5=sum(v<=-5 for v in changes),
                amount_yi=rounded(sum(num(r.get('amount')) or 0 for r in rows)/100000),
                limit_up=u, limit_down=sum(r.get('limit')=='D' for r in limits) if known else None, broken=z,
                limits_known=known,
                seal_rate=ratio(u,u+z) if known else None,
                high_board=max([int(num(r.get('limit_times')) or 0) for r in limits if r.get('limit')=='U'] or [0]) if known else None,
                long_leg=sum(num(r.get('close')) is not None and num(r.get('low')) is not None and r.get('pre_close') and (r['close']-r['low'])/r['pre_close']>=.05 for r in rows),
                drawdown=sum(num(r.get('high')) is not None and num(r.get('close')) is not None and r.get('pre_close') and (r['high']-r['close'])/r['pre_close']>=.05 for r in rows))


def public_reasons(T, td):
    def fetch():
        records, total, pages = [], None, None
        for page in range(1, 6):
            params = dict(page=page, limit=200, field='199112,10,9001,330323,330324,330325,9002,330329,133971,133970,1968584,3475914,9003,9004',
                          filter='HS,GEM2STAR', order_field='330324', order_type='0', date=td)
            response = requests.get(THS_URL, params=params, timeout=(4,10), headers={'User-Agent':'Mozilla/5.0','Referer':'https://data.10jqka.com.cn/limit_up/'})
            response.raise_for_status(); payload=response.json(); data=payload.get('data') or {}; pagination=data.get('page') or {}
            n, p, current = [pagination.get(k) for k in ('total','count','page')]
            if payload.get('status_code')!=0 or str(data.get('date'))!=td or not isinstance(data.get('info'),list):
                raise ValueError('公开涨停池日期或格式不符')
            if any(not isinstance(x,int) or isinstance(x,bool) for x in (n,p,current)) or not 1<=p<=5 or current!=page or (total is not None and (total!=n or pages!=p)):
                raise ValueError('公开涨停池分页不完整')
            total,pages=n,p;records.extend(data['info'])
            if page==pages:break
        if len(records)!=total or len({r['code'] for r in records})!=total:raise ValueError('公开涨停池不完整')
        for row in records:
            stamp=dt.datetime.fromtimestamp(int(row['first_limit_up_time']),CST)
            if stamp.strftime('%Y%m%d')!=td:raise ValueError('公开涨停事件错日')
        return records
    return cached(T,'public-ths:'+td,86400,fetch)


def labels(text):
    return list(dict.fromkeys(x.strip() for x in re.split(r'[+、,，;/；]', str(text or '')) if x.strip()))[:8]


def attribution(rows, public, td):
    result={}
    for r in rows:
        if str(r.get('trade_date'))!=td:continue
        code=r.get('ts_code','').split('.')[0]
        result[code]={'theme':str(r.get('theme') or ''),'reason':str(r.get('lu_desc') or ''),
                      'source':'Tushare · 开盘啦','source_url':'https://tushare.pro/document/2?doc_id=347','date':td}
    for r in public:
        code=r['code'];prior=result.get(code,{})
        themes=str(r.get('reason_type') or '')
        result[code]={**prior,'theme':prior.get('theme') or themes,'reason':prior.get('reason') or themes,
                      'public_reason':themes,'source':('Tushare · 开盘啦 / ' if prior else '')+'同花顺涨停揭秘',
                      'source_url':'https://data.10jqka.com.cn/limit_up/','date':td}
    return result


def compute_rankings(daily, factors, indexes, days, names, serious):
    """Vectorize the same adjusted-price windows over the complete daily universe."""
    quotes=pd.DataFrame([r for d in days for r in daily[d]])
    codes=sorted(quotes.ts_code.unique())
    prices=quotes.pivot(index='trade_date',columns='ts_code',values='close').reindex(index=days,columns=codes)
    fac=pd.DataFrame([r for d in days for r in factors.get(d,[])])
    if fac.empty:raise ValueError('复权因子缺失，暂停偏离值计算')
    fac=fac.pivot(index='trade_date',columns='ts_code',values='adj_factor').reindex(index=days,columns=codes)
    values=(prices*fac).to_numpy(float)
    indexmat=np.full(values.shape,np.nan)
    boards=[board(c,names.get(c,('',))[0]) for c in codes]
    for group,(idx,_) in BENCHMARKS.items():
        lookup={r['trade_date']:r['close'] for r in indexes.get(idx,[])}
        chosen=[i for i,b in enumerate(boards) if b==group]
        if chosen:indexmat[:,chosen]=np.array([lookup.get(day,np.nan) for day in days])[:,None]
    resets={}
    for row in serious:
        day=str(row.get('trade_date') or '')
        if day<=days[-1]:resets.setdefault(row.get('ts_code'),[]).append(day)
    result={c:{'rank_history':[]} for c in codes};hist=[]
    for end in range(max(30,len(days)-10),len(days)):
        valid=np.isfinite(values[end-30:end+1]).all(axis=0)&np.isfinite(indexmat[end-30:end+1]).all(axis=0)
        valid &= (values[end-30:end+1]>0).all(axis=0)&(indexmat[end-30:end+1]>0).all(axis=0)
        if days[end] < W.RULE_START.replace('-', ''): valid[:] = False
        reset_dates=np.array([max([d for d in resets.get(c,[]) if d<days[end]] or ['']) for c in codes])
        high={};low={};starts={}
        for window in (10,30):
            matrix=[]
            for start in range(end-window+1,end+1):
                deviation=(values[end]/values[start-1]-indexmat[end]/indexmat[start-1])*100
                deviation=np.where(valid & (reset_dates < days[start]),deviation,np.nan)
                matrix.append(deviation)
            matrix=np.array(matrix);finite=np.isfinite(matrix)
            high[window]=np.where(finite.any(axis=0),np.max(np.where(finite,matrix,-np.inf),axis=0),np.nan)
            low[window]=np.where(finite.any(axis=0),np.min(np.where(finite,matrix,np.inf),axis=0),np.nan)
            starts[window]=np.argmax(np.where(finite,matrix,-np.inf),axis=0)+end-window+1
        rankings=pd.Series(high[10],index=codes).rank(method='min',ascending=False)
        for i,c in enumerate(codes):
            result[c]['rank_history'].append({'date':days[end],'rank':None if pd.isna(rankings[c]) else int(rankings[c])})
            if end==len(days)-1:
                result[c].update(dev10=rounded(high[10][i]),dev30=rounded(high[30][i]),down10=rounded(low[10][i]),down30=rounded(low[30][i]),
                    dev10_start=days[starts[10][i]] if np.isfinite(high[10][i]) else None,
                    dev30_start=days[starts[30][i]] if np.isfinite(high[30][i]) else None,
                    benchmark=BENCHMARKS.get(boards[i],('','未适用'))[1], reset_date=reset_dates[i] or None,
                    deviation_eligible=bool(valid[i]),price_path=[rounded(v) for v in prices[c].iloc[-10:]])
        hist.append({'date':days[end],'ranked':int(rankings.notna().sum())})
    return result,hist


def build(T,td):
    days=sessions(T,td,42)
    if len(days)<41:raise ValueError('交易日历不足41日')
    names=T.stock_names();raw={};errors={};jobs=[]
    for day in days:
        jobs.extend([(('daily',day),'daily',dict(trade_date=day)),(('factor',day),'adj_factor',dict(trade_date=day))])
    for day in days[-11:]:
        jobs.extend([(('limits',day),'limit_list_d',dict(trade_date=day)),(('kpl',day),'kpl_list',dict(trade_date=day))])
    for day in days[-2:]: jobs.append((('basic',day),'daily_basic',dict(trade_date=day)))
    for code,_ in BENCHMARKS.values():jobs.append((('index',code),'index_daily',dict(ts_code=code,start_date=days[0],end_date=td)))
    jobs += [(('serious',td),'stk_high_shock',dict(start_date=days[0],end_date=td)),
             (('shock',td),'stk_shock',dict(start_date=days[0],end_date=td)),
             (('catalog',td),'ths_index',dict(exchange='A',type='N'))]
    def one(job):
        key,name,params=job
        try:return key,source(T,name,**params),None
        except Exception as exc:return key,[],('权限或限频' if any(s in str(exc) for s in ['权限','频率','积分']) else '源端读取失败')
    _progress[td]='正在归档日线、复权因子和涨停证据'
    with ThreadPoolExecutor(max_workers=5) as pool:
        futures=[pool.submit(one,j) for j in jobs]
        for i,f in enumerate(as_completed(futures)):
            key,data,error=f.result();raw[key]=data
            if error:errors['/'.join(key)]=error
            _progress[td]='历史数据 %d / %d'%(i+1,len(jobs))
    daily={d:raw['daily',d] for d in days}
    if any(not daily[d] for d in days):
        write_disk('health:'+td,errors)
        raise ValueError('历史日线缺少交易日，未生成不完整排名')
    _progress[td]='正在核对10/30日窗口与历史名次'
    rankings,rank_coverage=compute_rankings(daily,{d:raw['factor',d] for d in days},
        {c:raw['index',c] for c,_ in BENCHMARKS.values()},days,names,raw['serious',td])
    all_attribution={}
    for day in days[-11:]:
        pub=[]
        try:pub=public_reasons(T,day)
        except Exception:errors['ths_public/'+day]='公开源暂不可用'
        all_attribution[day]=attribution(raw['kpl',day],pub,day)
    prev=days[-2];basic={r['ts_code']:r for r in raw['basic',td]};priorbasic={r['ts_code']:r for r in raw['basic',prev]}
    prior={r['ts_code']:r for r in daily[prev]}
    limits={d:{r['ts_code']:r for r in raw['limits',d]} for d in days[-11:]}
    stocks=[]
    for r in daily[td]:
        code=r['ts_code'];short=code.split('.')[0];b=basic.get(code,{});p=prior.get(code,{});l=limits[td].get(code,{});pl=limits[prev].get(code,{})
        row=T._std_stock_impl({**r,**{k:v for k,v in b.items() if k not in ('close','trade_date')}},names)
        free=ratio(b.get('free_share'),1,1/10000)
        free_cap=rounded((num(b.get('free_share')) or 0)*(num(r.get('close')) or 0)/10000) if num(b.get('free_share')) is not None else None
        prior_cap=rounded((num(priorbasic.get(code,{}).get('free_share')) or 0)*(num(p.get('close')) or 0)/10000) if num(priorbasic.get(code,{}).get('free_share')) is not None else None
        today_attr=all_attribution[td].get(short,{})
        latest=next((all_attribution[d][short] for d in reversed(days[-11:]) if short in all_attribution[d]),{})
        tags=labels(today_attr.get('theme') or latest.get('theme'))
        row.update(rankings.get(code,{}));row.update(board=board(code,row['name']),open_pct=rounded((r['open']/r['pre_close']-1)*100) if r.get('pre_close') else None,
            open_close_pp=rounded(r.get('pct_chg')-(r['open']/r['pre_close']-1)*100) if r.get('pre_close') else None,
            prev_pct=rounded(p.get('pct_chg')),free_cap_yi=free_cap,circ_cap_yi=rounded((num(b.get('circ_mv')) or 0)/10000) if num(b.get('circ_mv')) is not None else None,
            limit_status=l.get('limit','') if limits[td] else None,prev_limit=pl.get('limit','') if limits[prev] else None,boards=int(num(l.get('limit_times')) or 0) if l.get('limit')=='U' else (0 if limits[td] else None),
            prev_boards=int(num(pl.get('limit_times')) or 0) if pl.get('limit')=='U' else 0,
            seal_yi=rounded(l.get('fd_amount')/1e8) if num(l.get('fd_amount')) is not None else None,
            seal_ratio=ratio(l.get('fd_amount'),free_cap,1e-6),prev_seal_ratio=ratio(pl.get('fd_amount'),prior_cap,1e-6),
            first_time=T.market_time(l.get('first_time')),last_time=T.market_time(l.get('last_time')),prev_time=T.market_time(pl.get('first_time')),
            open_times=num(l.get('open_times')),themes=tags,primary_theme=tags[0] if tags else '未归因',
            reason=latest.get('reason') or latest.get('public_reason') or '',reason_date=latest.get('date'),reason_source=latest.get('source'),reason_url=latest.get('source_url'),
            today_reason=today_attr.get('reason') or '',previous_theme=all_attribution[prev].get(short,{}).get('theme',''),
            shock_count=sum(e.get('ts_code')==code and e.get('trade_date') in days[-10:] for e in raw['shock',td]),
            disclosure=next((e['reason'] for e in reversed(raw['serious',td]) if e.get('ts_code')==code and e.get('trade_date')==td),'') )
        row['rank']=next((h['rank'] for h in reversed(row.get('rank_history',[]))),None)
        row['price_trigger']=bool((num(row.get('dev10')) or 0)>=100 or (num(row.get('dev30')) or 0)>=200 or (num(row.get('down10')) or 0)<=-50 or (num(row.get('down30')) or 0)<=-70)
        row['margin10']=rounded(100-row['dev10']) if row.get('dev10') is not None else None
        row['margin30']=rounded(200-row['dev30']) if row.get('dev30') is not None else None
        stocks.append(row)
    history=[market_day(daily[d],raw['limits',d],d) for d in days[-10:]]
    for i,h in enumerate(history):
        before=market_day(daily[days[-11+i]],raw['limits',days[-11+i]],days[-11+i])
        h['amount_change_pct']=rounded((h['amount_yi']/before['amount_yi']-1)*100) if before['amount_yi'] else None
    catalog=[dict(code=r['ts_code'],name=r['name'],category='属性板块' if is_attribute_board(r['name']) else '产业题材') for r in raw['catalog',td] if r.get('type','N')=='N']
    # Use the actual provider's theme labels. Industry is deliberately not used as a theme.
    themed={}
    for row in stocks:
        for tag in row['themes']:
            themed.setdefault(tag,[]).append(row)
    themes=[]
    for tag,members in themed.items():
        current=[r for r in members if r['limit_status']=='U'];previous=[r for r in members if r['prev_limit']=='U']
        valid=[r['pct_chg'] for r in members if num(r.get('pct_chg')) is not None]
        stage='增强' if len(current)>len(previous) else '降温' if len(current)<len(previous) else '分化'
        themes.append(dict(name=tag,count=len(members),up=len(current),prev_up=len(previous),down=sum(r['limit_status']=='D' for r in members),
            average_pct=rounded(sum(valid)/len(valid)) if valid else None,
            average_open=rounded(np.mean([r['open_pct'] for r in members if num(r.get('open_pct')) is not None])),amount_yi=rounded(sum(r.get('amount_yi') or 0 for r in members)),
            seal_yi=rounded(sum(r.get('seal_yi') or 0 for r in current)),stage=stage,
            leader=max(members,key=lambda r:(r['boards'],r.get('amount_yi') or 0))['name'],
            members=[r['ts_code'] for r in members],activity=[dict(date=d,count=sum(tag in labels(a.get('theme')) for a in all_attribution[d].values())) for d in days[-10:]]))
    themes.sort(key=lambda r:(r['up'],r['amount_yi']),reverse=True)
    return clean(dict(quality_version=QUALITY_VERSION,trade_date=T.dated(td),previous_date=T.dated(prev),built_at=dt.datetime.now(CST).isoformat(),
        stocks=stocks,history=history,themes=themes,catalog=catalog,rank_coverage=rank_coverage,
        disclosures=raw['serious',td]+raw['shock',td],source_errors=errors,
        methodology='偏离=复权个股区间涨幅−对应分类指数区间涨幅；枚举截至所选日10/30交易日内窗口最大向上偏离，公告次日重置。普通沪深主板、创业板、科创板分别使用上证A股、深证A股、创业板综、科创50。ST/北交所/新股及缺失历史不参与排名；未核验停复牌的公告重置仅为计算观察。排名按各历史日独立计算。题材池为近11交易日披露归因样本，非完整概念成分。',
        rule_urls=RULE_URLS,capabilities={'stock_minutes':True,'index_minutes':'Tencent latest date / Tushare permission dependent','auction':'permission dependent'},
        coverage_note='成交与涨跌家数包含沪深京有效日线；涨跌停池采用源端沪深非ST统计。历史特殊状态尚未逐日核验，偏离筛查使用当前证券名称；不作为历史全市场回测。'))


def snapshot(T,td,blocking=False):
    key=VERSION+':snapshot:'+td
    with _job_lock:
        hit=_memory.get(key)
        if hit and time.time()-hit[0]<(120 if hit[1].get('source_errors') else 900):return hit[1]
        saved=read_disk(key,86400)
        if saved and saved.get('quality_version') == QUALITY_VERSION and (not saved.get('source_errors') or read_disk(key,120)):
            _memory[key]=(time.time(),saved);return saved
        job=_jobs.get(key)
        failure=_failures.get(key)
        if failure and time.time()-failure[0]<120: raise ValueError(failure[1])
        if job is None:
            def create():
                try:
                    with build_lock(key):
                        value=read_disk(key,86400)
                        if value is None or value.get('quality_version') != QUALITY_VERSION or (value.get('source_errors') and not read_disk(key,120)):
                            value=build(T,td);write_disk(key,value)
                except Exception as exc:
                    with _job_lock:_failures[key]=(time.time(),str(exc))
                    raise
                with _job_lock:
                    if len(_memory)>8:_memory.pop(next(iter(_memory)))
                    _memory[key]=(time.time(),value)
                    _jobs.pop(key,None);_failures.pop(key,None)
                return value
            job=_builder.submit(create);_jobs[key]=job
    if blocking:return job.result(timeout=600)
    if job.done():
        try:return job.result()
        except Exception:
            with _job_lock:_jobs.pop(key,None)
            raise
    return None


def board_packet(T,q):
    td=T.resolve_trade_date(q);data=snapshot(T,td)
    if data is None:return T.packet(td=td,status='partial',note=_progress.get(td,'正在准备历史研究数据'),pending=True)
    stocks=data['stocks']
    # Preserve the full universe server-side; send the selected research pool.
    code=T.param(q,'ts_code');concept=T.param(q,'concept_code');theme=T.param(q,'theme')
    view=T.param(q,'view')
    if code: chosen=[r for r in stocks if r['ts_code']==T.stock_code(code)]
    elif concept:
        codes=[c for c in concept.split(',') if re.fullmatch(r'\d{6}(?:\.TI)?',c)][:3]
        if not codes:return T.unavailable('概念代码无效',td)
        sets=[{r['ts_code'] for r in T.concept_members(c if '.' in c else c+'.TI')} for c in codes]
        shared=set.intersection(*sets);chosen=[r for r in stocks if r['ts_code'] in shared]
    elif theme:chosen=[r for r in stocks if theme in r['themes']]
    elif view=='sentiment':chosen=[]
    elif view=='bidding':chosen=[r for r in stocks if r['prev_limit']=='U']
    elif view=='Ladder':chosen=[r for r in stocks if r['limit_status'] or r['prev_limit']=='U']
    else:
        strongest=[]
        for window in (10,30):strongest.extend(sorted(stocks,key=lambda r:r.get('dev'+str(window)) if r.get('dev'+str(window)) is not None else -999,reverse=True)[:400])
        active=sorted(stocks,key=lambda r:r.get('amount_yi') or 0,reverse=True)[:200]
        keys={r['ts_code'] for r in strongest+active}|{r['ts_code'] for r in stocks if r['limit_status'] or r['prev_limit'] or r['reason_date']==td}
        chosen=[r for r in stocks if r['ts_code'] in keys]
    details={k:v for k,v in data.items() if k not in ('stocks','trade_date','methodology')}
    if view=='sentiment':
        details.update(themes=[],catalog=[],disclosures=[])
    result=T.packet(chosen,td,status='partial' if data['source_errors'] else 'derived',source='Tushare / 同花顺公开归因',note=data['methodology'],**details,
                    universe_count=len(stocks),scope='当前概念成分' if concept else '披露题材样本' if theme else '10/30日各前400 + 成交前200 + 今日/昨日涨跌停及炸板样本',methodology=data['methodology'])
    if isinstance(result,dict) and data.get('built_at'):
        result['_meta']['updated_at']=data['built_at']
    return result


def stock_minutes(T,td,code):
    day=T.dated(td)
    # The public source exposes only its current date. Archive validated samples
    # and never substitute them for a requested historical session.
    try:
        key='tencent-stock-minutes:'+td+':'+code
        archived=cached(T,key,31536000 if td<dt.datetime.now(CST).strftime('%Y%m%d') else 300,
                        lambda:public_stock_minutes(T,td,code))
        if archived:return archived
    except Exception:pass
    rows=source(T,'stk_mins',ts_code=code,freq='5min',start_date=day+' 09:00:00',end_date=day+' 15:01:00')
    rows=sorted([r for r in rows if str(r.get('trade_time','')).startswith(day)],key=lambda r:r['trade_time'])
    return [dict(time=r['trade_time'][11:16],close=num(r.get('close')),open=num(r.get('open')),
                 amount_yi=rounded((num(r.get('amount')) or 0)/1e8,4),volume=num(r.get('vol')),source='Tushare · 5分钟行情') for r in rows]


def public_stock_minutes(T,td,code):
    symbol=code[-2:].lower()+code[:6]
    if not re.fullmatch(r'(?:sh|sz)\d{6}',symbol):raise ValueError('该市场公开分钟尚未接入')
    response=requests.get('https://web.ifzq.gtimg.cn/appstock/app/minute/query',params={'code':symbol},timeout=(4,10))
    response.raise_for_status();data=response.json()['data'][symbol]['data']
    if str(data.get('date'))!=td:raise ValueError('公开分钟日期与研究日不一致')
    points=aggregate_public_minutes(data.get('data',[]))
    if not points:raise ValueError('公开分钟没有有效交易时段记录')
    return points


def aggregate_public_minutes(lines):
    """Five-minute display from 1-minute samples, not exchange OHLC candles."""
    by_time={}
    for line in lines:
        parts=line.split()
        if len(parts)<4:continue
        stamp=parts[0]
        if not (re.fullmatch(r'\d{4}',stamp) and ('0930'<=stamp<='1130' or '1300'<=stamp<='1500')):continue
        if num(parts[1]) is None or num(parts[3]) is None:continue
        by_time[stamp]=(float(parts[1]),float(parts[3]))
    groups={};previous=None
    for stamp,(price,amount) in sorted(by_time.items()):
        minute=int(stamp[:2])*60+int(stamp[2:]);bucket=((minute+4)//5)*5
        label='%02d:%02d'%(bucket//60,bucket%60)
        increment=amount-previous if previous is not None else amount
        row=groups.setdefault(label,dict(time=label,close=price,amount_yi=0.,samples=0,source='腾讯财经 · 1分钟采样聚合为5分钟'))
        row['close']=price;row['samples']+=1
        row['amount_yi']=row['amount_yi']+increment/1e8 if row['amount_yi'] is not None and increment>=0 else None
        previous=amount
    return [dict(row,amount_yi=rounded(row['amount_yi'],4)) for row in groups.values()]


def index_minutes(T,td):
    def fetch():
        response=requests.get('https://web.ifzq.gtimg.cn/appstock/app/minute/query',params={'code':'sh000001'},timeout=(4,10))
        response.raise_for_status();block=response.json()['data']['sh000001'];data=block['data']
        if str(data.get('date'))!=td:raise ValueError('腾讯分钟日期与研究日不一致')
        quote=block.get('qt',{}).get('sh000001',[]);pre=num(quote[4]) if len(quote)>4 else None
        result=[];previous=0
        for line in data.get('data',[]):
            cells=line.split()
            if len(cells)<4:continue
            amount=num(cells[3]);stamp=cells[0]
            result.append(dict(time=stamp[:2]+':'+stamp[2:],close=num(cells[1]),pct=rounded((float(cells[1])/pre-1)*100,4) if pre else None,
                               amount_yi=rounded((amount-previous)/1e8,4) if amount is not None and amount>=previous else None))
            previous=amount or previous
        if not result:raise ValueError('指数分钟没有有效记录')
        return dict(points=result,source='腾讯财经 · 上证指数分钟',trade_date=T.dated(td),pre_close=pre)
    try:return cached(T,'tencent-index:'+td,31536000 if td<dt.datetime.now(CST).strftime('%Y%m%d') else 300,fetch)
    except Exception:
        try:
            day=T.dated(td);rows=source(T,'idx_mins',ts_code='000001.SH',freq='5min',start_date=day+' 09:00:00',end_date=day+' 15:01:00')
            rows=sorted([r for r in rows if str(r.get('trade_time','')).startswith(day)],key=lambda r:r['trade_time'])
            return dict(points=[dict(time=r['trade_time'][11:16],close=num(r.get('close')),amount_yi=rounded((num(r.get('amount')) or 0)/1e8,4)) for r in rows],source='Tushare · 指数分钟',trade_date=day)
        except Exception:return dict(points=[],source='指数分钟未取得',trade_date=T.dated(td))


def minute_packet(T,q):
    td=T.resolve_trade_date(q);data=snapshot(T,td)
    if data is None:return T.packet(td=td,status='partial',pending=True,note=_progress.get(td,'正在准备研究数据'))
    code=T.stock_code(T.param(q,'ts_code'))
    bycode={r['ts_code']:r for r in data['stocks']}
    if code:
        row=bycode.get(code)
        if not row:return T.unavailable('所选日没有该股票行情',td)
        points=stock_minutes(T,td,code)
        for p in points:p['pct']=rounded((p['close']/row['pre_close']-1)*100,4) if p['close'] is not None and row['pre_close'] else None
        source_name=points[0].get('source','Tushare · 5分钟行情') if points else '分钟未取得'
        return T.packet(points,td,note='5分钟展示；公开源为1分钟采样聚合，09:30/13:00单列，非完整5分钟OHLC。成交额亿元；不跨日填充。' if source_name.startswith('腾讯') else '5分钟真实成交；量股、额亿元。所选日数据，不跨日填充。',stock=row,source=source_name,frequency='5分钟展示 / 历史')
    leaders=[];seen=set()
    for theme in data['themes'][:10]:
        pool=[bycode[c] for c in theme['members'] if c in bycode]
        row=max(pool,key=lambda r:(r['boards'],r.get('amount_yi') or 0))
        if row['ts_code'] not in seen:leaders.append((theme['name'],row));seen.add(row['ts_code'])
    tracks=[]
    def one(pair):
        theme,row=pair
        try:
            points=stock_minutes(T,td,row['ts_code'])
            for p in points:p['pct']=rounded((p['close']/row['pre_close']-1)*100,4) if p['close'] is not None and row['pre_close'] else None
            return dict(theme=theme,name=row['name'],code=row['ts_code'],points=points,source=points[0].get('source') if points else '未取得')
        except Exception:return dict(theme=theme,name=row['name'],code=row['ts_code'],points=[])
    with ThreadPoolExecutor(max_workers=4) as pool:tracks=list(pool.map(one,leaders))
    events=[dict(time=r['first_time'],name=r['name'],code=r['ts_code'],theme=r['primary_theme'],boards=r['boards']) for r in data['stocks'] if r['limit_status']=='U' and r['first_time']]
    return T.packet(events,td,status='derived',frequency='1/5分钟历史 + 盘后归因',note='指数分钟来自带日期校验的腾讯财经；代表股分钟来自腾讯1分钟采样聚合/Tushare。每条题材轨道为披露样本中代表股走势，不冒充完整板块指数。归因为盘后资料，不能当作当时已知催化。',
                    index=index_minutes(T,td),tracks=tracks,events=events,history=data['history'])


def stock_detail(T,q):
    td=T.resolve_trade_date(q);data=snapshot(T,td)
    if data is None:return T.packet(td=td,status='partial',pending=True,note=_progress.get(td,'准备中'))
    code=T.stock_code(T.param(q,'ts_code'));row=next((r for r in data['stocks'] if r['ts_code']==code),None)
    if not row:return T.unavailable('请选择有当日行情的股票',td)
    days=sessions(T,td,42);candles=[]
    history=source(T,'daily',ts_code=code,start_date=days[0],end_date=td)
    for r in sorted(history,key=lambda r:r['trade_date']):
        candles.append(dict(date=r['trade_date'],open=r['open'],close=r['close'],high=r['high'],low=r['low'],amount_yi=rounded(r.get('amount',0)/100000)))
    disclosures=[r for r in data['disclosures'] if r.get('ts_code')==code]
    scenario=stock_scenario(T,q,td,row,data,days)
    return T.packet([row],td,status='derived',note=data['methodology'],stock=row,candles=candles,disclosures=disclosures,rule_urls=RULE_URLS,scenario=scenario)


def stock_scenario(T,q,td,row,data,days):
    """Reuse Chilam's tested window engine with dated, adjusted price inputs."""
    try:
        code=row['ts_code'];symbol=code[-2:].lower()+code[:6]
        rules=W.market_rules(symbol,row['name'])
        if not row.get('deviation_eligible'):raise ValueError('缺少连续31交易日历史或特殊状态不在当前推演范围')
        daily_change=num(T.param(q,'scenario_change'))
        index_change=num(T.param(q,'index_change'))
        daily_change=rules['limit'] if daily_change is None else daily_change
        index_change=0.0 if index_change is None else index_change
        if not -rules['limit']<=daily_change<=rules['limit'] or not -10<=index_change<=10:
            raise ValueError('涨跌幅假设超出适用范围')
        stock=[]
        for day in days:
            bar=next((r for r in source(T,'daily',trade_date=day) if r['ts_code']==code),None)
            fac=next((r for r in source(T,'adj_factor',trade_date=day) if r['ts_code']==code),None)
            if bar and fac:stock.append(dict(date=T.dated(day),close=bar['close'],adj_close=bar['close']*fac['adj_factor']))
        idx=BENCHMARKS[row['board']][0]
        indexes=[dict(date=T.dated(r['trade_date']),close=r['close'],adj_close=r['close']) for r in source(T,'index_daily',ts_code=idx,start_date=days[0],end_date=td)]
        end=(dt.datetime.strptime(td,'%Y%m%d')+dt.timedelta(days=35)).strftime('%Y%m%d')
        future=source(T,'trade_cal',exchange='SSE',start_date=td,end_date=end,is_open='1')
        calendar=sorted(set([T.dated(d) for d in days]+[T.dated(r['cal_date']) for r in future if int(r['is_open'])==1]))
        dates=W.future_dates(calendar,T.dated(td),10)
        serious=source(T,'stk_high_shock',start_date=days[0],end_date=td)
        events=[]
        for event in serious:
            published=T.dated(event.get('trade_date'))
            if event.get('ts_code')!=code or not published or published>T.dated(td):continue
            reset=next((d for d in calendar if d>published),None)
            if reset:events.append(dict(kind='serious',published_on=published,end=published,reset_on=reset))
        aligned=W.aligned(stock,indexes,calendar,T.dated(td))
        state=W.analyse(aligned,events,rules)[-1]
        projected=W.project(aligned,events,dates,daily_change=daily_change,index_change=index_change,rules=rules)
        first=next((i+1 for i,p in enumerate(projected) if p['serious_reasons']),None)
        return clean(dict(available=True,daily_change=daily_change,index_change=index_change,limit=rules['limit'],
                         trigger_day=0 if state['serious_reasons'] else first,current_reasons=state['serious_reasons'],
                         boundaries=W.next_boundaries(aligned,events,dates[0],index_change=index_change,rules=rules),
                         path=projected,roll=W.roll_schedule(aligned,events,dates[:5],rules=rules),
                         ordinary_count=state['ordinary_count'],note='假设连续交易、无新增公告及除权；股票和指数按输入日涨幅、价格按0.01元取整。普通异动次数为价格模拟。严重公告按公告次日重置，尚未核验停复牌；此推演不代表监管认定或安全交易天数。'))
    except (ValueError,KeyError,TypeError,RuntimeError) as exc:
        return dict(available=False,note=str(exc) if isinstance(exc,ValueError) else '推演所需数据未完整取得')
