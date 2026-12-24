"""Shared five-minute market snapshots. Only the collector accesses providers.

Quote amounts from Tencent are CNY 10,000; Tushare limit prices are unadjusted
CNY. Missing, stale, truncated and wrong-date samples never become zero counts.
"""
from __future__ import annotations

import datetime as dt
import gzip
import json
import math
import os
from pathlib import Path
import re
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager

import requests
try:
    import orjson as _orjson
except ImportError:
    _orjson = None

CST = dt.timezone(dt.timedelta(hours=8))
CACHE = Path(os.environ.get('QP_CACHE_DIR') or Path(__file__).resolve().parents[1] / '.cache')
INDEXES = {'sh000001':'上证指数','sz399001':'深证成指','sh000016':'上证50','sz399006':'创业板指',
           'sh000300':'沪深300','sh000905':'中证500','sh000852':'中证1000','sh000688':'科创50'}
BENCHMARK_INDEXES = {
    'sh000002': '上证A指',
    'sz399107': '深证A指',
    'sz399102': '创业板综',
    'sh000688': '科创50',
    'bj899050': '北证50',
}
SOURCE = '腾讯批量行情 / Tushare当日涨跌停价'
_memory = {}
_memory_lock = threading.Lock()
_quote_index_cache = (0, {})


def now_cst():
    return dt.datetime.now(CST)


def number(value):
    try:
        value = float(value)
        return value if math.isfinite(value) else None
    except (ValueError, TypeError):
        return None


def phase(now, calendar):
    day = now.strftime('%Y%m%d')
    if not calendar or not calendar.get('start_date','z') <= day <= calendar.get('end_date',''):
        return '日历待更新'
    if day not in calendar.get('open_dates',[]):
        return '休市'
    clock = now.strftime('%H:%M')
    if '09:25' <= clock < '09:30':
        return '集合竞价'
    if '09:30' <= clock <= '11:30' or '13:00' <= clock < '15:00':
        return '交易中'
    if '11:30' < clock < '13:00':
        return '午间休市'
    return '收盘' if clock >= '15:00' else '开盘前'


def should_collect(now, calendar):
    p = phase(now, calendar)
    return p in ('集合竞价', '交易中') or (
        p == '收盘' and now.strftime('%H:%M') <= '15:05')


def read_file(name):
    path = CACHE / name
    try:
        stat = path.stat()
        revision = (stat.st_mtime_ns, stat.st_size)
        with _memory_lock:
            hit = _memory.get(name)
            if hit and hit[0] == revision:
                return hit[1]
        raw = path.read_bytes()
        result = _orjson.loads(raw) if _orjson is not None else json.loads(raw.decode('utf-8'))
        if not isinstance(result, dict):
            return {}
        with _memory_lock:
            if len(_memory) > 12:
                _memory.clear()
            _memory[name] = (revision, result)
        return result
    except (OSError, ValueError):
        return {}


def write_file(name, value):
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / name
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix('.%s.%s.tmp' % (os.getpid(), threading.get_ident()))
    if _orjson is not None:
        temp.write_bytes(_orjson.dumps(value))
    else:
        temp.write_text(json.dumps(value, ensure_ascii=False, separators=(',', ':'), allow_nan=False), encoding='utf-8')
    temp.replace(path)


def freeze_auction_snapshot(snapshot):
    """Freeze and archive the 09:25 call-auction snapshot (retained for ~1 year / 260 sessions)."""
    if not isinstance(snapshot, dict) or not snapshot.get('is_auction'):
        return
    td = str(snapshot.get('trade_date') or '').replace('-', '')
    if len(td) != 8 or not td.isdigit():
        return
    arch_dir = CACHE / 'auction_history'
    arch_dir.mkdir(parents=True, exist_ok=True)

    # Compact per-stock records for fast 1-year storage (~150KB gzipped/day)
    compact_stocks = []
    pcts = []
    for r in snapshot.get('stocks') or []:
        if not isinstance(r, dict):
            continue
        p = r.get('pct_chg')
        if p is not None and r.get('trading'):
            pcts.append(float(p))
        compact_stocks.append({
            'ts_code': r.get('ts_code'),
            'code': r.get('code'),
            'name': r.get('name'),
            'industry': r.get('industry') or '未分类',
            'price': r.get('price'),
            'pre_close': r.get('pre_close'),
            'pct_chg': p,
            'amount_yi': r.get('amount_yi'),
            'turnover_rate': r.get('turnover_rate'),
            'limit_status': r.get('limit_status'),
            'boards': r.get('boards'),
            'previous_boards': r.get('previous_boards'),
            'trading': bool(r.get('trading')),
        })
    pcts.sort()
    med_pct = round(pcts[len(pcts) // 2], 2) if pcts else 0.0
    summary = dict(snapshot.get('summary') or {})
    summary['median_pct'] = med_pct

    frozen = {
        'version': 1,
        'trade_date': snapshot.get('trade_date'),
        'previous_date': snapshot.get('previous_date'),
        'collected_at': snapshot.get('collected_at'),
        'quote_time': snapshot.get('quote_time'),
        'source': '09:25实时竞价定格',
        'summary': summary,
        'indexes': snapshot.get('indexes') or [],
        'sectors': snapshot.get('sectors') or [],
        'stocks': compact_stocks,
    }

    # Write latest uncompressed for instant reads + gzipped daily archive
    write_file('market-auction-latest.json', frozen)
    gz_path = arch_dir / f'{td}.json.gz'
    tmp_gz = arch_dir / f'{td}.{os.getpid()}.tmp.gz'
    raw_bytes = json.dumps(frozen, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf-8')
    with gzip.open(tmp_gz, 'wb', compresslevel=5) as f:
        f.write(raw_bytes)
    tmp_gz.replace(gz_path)

    # Update rolling 260-day summary index
    idx_path = arch_dir / 'summary_index.json'
    try:
        idx_data = json.loads(idx_path.read_text(encoding='utf-8')) if idx_path.is_file() else {}
        if not isinstance(idx_data, dict):
            idx_data = {}
    except Exception:
        idx_data = {}
    idx_data[td] = {
        'date': snapshot.get('trade_date'),
        'up': summary.get('up'),
        'down': summary.get('down'),
        'flat': summary.get('flat'),
        'breadth_pct': summary.get('breadth_pct'),
        'median_pct': med_pct,
        'amount_yi': summary.get('amount_yi'),
        'up5': summary.get('up5'),
        'down5': summary.get('down5'),
        'limit_up': summary.get('limit_up'),
        'limit_down': summary.get('limit_down'),
        'high_board': summary.get('high_board'),
        'source': 'live_0925',
    }
    # Keep newest 260 trading days (~1 full year)
    keep_keys = sorted(idx_data.keys())[-260:]
    idx_trimmed = {k: idx_data[k] for k in keep_keys}
    write_file('auction_history/summary_index.json', idx_trimmed)
    for old_gz in sorted(arch_dir.glob('????????.json.gz'))[:-260]:
        old_gz.unlink(missing_ok=True)


@contextmanager
def collector_lock():
    CACHE.mkdir(parents=True, exist_ok=True)
    handle = (CACHE / 'market-live.lock').open('a+b')
    locked = False
    try:
        handle.write(b'0'); handle.flush(); handle.seek(0)
        try:
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            locked = True
        except (OSError, BlockingIOError):
            pass
        yield locked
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


def calendar(T, now):
    saved = read_file('market-calendar.json')
    today = now.strftime('%Y%m%d')
    if saved.get('checked_date')==today and saved.get('start_date','z') <= today <= saved.get('end_date',''):
        return saved
    start = (now.date()-dt.timedelta(days=45)).strftime('%Y%m%d')
    end = (now.date()+dt.timedelta(days=40)).strftime('%Y%m%d')
    rows = T._records(T._api().trade_cal(exchange='SSE',start_date=start,end_date=end))
    if not rows or today not in {str(r.get('cal_date')) for r in rows}:
        raise ValueError('交易日历未覆盖今天，暂停采集')
    result = dict(checked_date=today,start_date=start,end_date=end,open_dates=sorted(str(r['cal_date']) for r in rows if int(r['is_open'])==1))
    write_file('market-calendar.json',result)
    return result


def reference(T, today, cal):
    name = 'market-reference-' + today + '.json'
    saved = read_file(name)
    if saved.get('trade_date') == today and saved.get('limits') and saved.get('stocks'):
        return saved
    stocks = T._records(T._api().stock_basic(exchange='',list_status='L',fields='ts_code,name,industry,list_date'))
    stocks = [r for r in stocks if re.fullmatch(r'(?:6\d{5}\.SH|[03]\d{5}\.SZ|[489]\d{5}\.BJ)',r.get('ts_code',''))]
    if len(stocks) < 4500:
        raise ValueError('证券名录不完整，暂停采集')
    limits = []
    for offset in range(0,20000,5000):
        part = T._records(T._api().stk_limit(trade_date=today,limit=5000,offset=offset))
        if any(str(r.get('trade_date'))!=today for r in part):
            raise ValueError('涨跌停价格日期不一致')
        limits.extend(part)
        if len(part)<5000:break
    if len(limits)<4500 or len({r['ts_code'] for r in limits})!=len(limits):
        raise ValueError('当日涨跌停价覆盖不足或分页重复')
    prior = max(d for d in cal['open_dates'] if d<today)
    previous = T._records(T._api().limit_list_d(trade_date=prior))
    previous_ok = bool(previous) and all(str(r.get('trade_date'))==prior and r.get('limit') in ('U','D','Z') for r in previous)
    result = dict(trade_date=today,stocks=stocks,limits=limits,previous_date=prior,
                  previous=previous if previous_ok else [],previous_known=previous_ok)
    # An unpublished prior pool must be retried next run, not persisted all day.
    if previous_ok:write_file(name,result)
    return result


def parse_quotes(text, requested):
    result = {}
    for code, body in re.findall(r'v_([\w.]+)="([^"]*)"',text):
        if code not in requested:continue
        p = body.split('~')
        if len(p)<46 or not re.fullmatch(r'\d{14}',p[30]):continue
        try:stamp=dt.datetime.strptime(p[30],'%Y%m%d%H%M%S').replace(tzinfo=CST)
        except ValueError:continue
        price, previous = number(p[3]), number(p[4])
        if price is None or price<=0 or previous is None or previous<=0:continue
        amount = number(p[37])
        result[code] = dict(tx_code=code,ts_code=code[2:]+'.'+code[:2].upper(),code=code[2:],name=p[1],
            price=price,pre_close=previous,open=number(p[5]),high=number(p[33]),low=number(p[34]),
            pct_chg=round((price/previous-1)*100,2),amount_yi=amount/10000 if amount is not None else None,
            turnover_rate=number(p[38]),quote_time=stamp.isoformat(),volume=number(p[6]))
    return result


_HTTP_SESSION = requests.Session()
_HTTP_SESSION.headers.update({'User-Agent': 'Mozilla/5.0'})


def quote_batch(codes):
    for attempt in range(2):
        try:
            response = _HTTP_SESSION.get('https://qt.gtimg.cn/q=' + ','.join(codes), timeout=(3, 8))
            response.raise_for_status(); response.encoding = 'gbk'
            result = parse_quotes(response.text, set(codes))
            if not result: raise ValueError('行情批次为空')
            return result
        except (requests.RequestException, ValueError):
            if attempt: raise ValueError('批量行情读取失败') from None
            time.sleep(.25)


def collect_quotes(ref):
    extra_idx = [c for c in BENCHMARK_INDEXES if c not in INDEXES]
    codes = [r['ts_code'][-2:].lower() + r['ts_code'][:6] for r in ref['stocks']] + list(INDEXES) + extra_idx
    groups = [codes[i:i + 200] for i in range(0, len(codes), 200)]
    result = {}
    with ThreadPoolExecutor(max_workers=4) as pool:
        for part in pool.map(quote_batch, groups): result.update(part)
    return result, len(groups)


def build_snapshot(ref, quotes, cal, now, old=None):
    day = now.strftime('%Y%m%d'); date = now.strftime('%Y-%m-%d')
    if ref.get('trade_date') != day: raise ValueError('基础数据日期不一致')
    cur_phase = phase(now, cal)
    is_auction = (cur_phase == '集合竞价')

    def fresh(row):
        try: stamp = dt.datetime.fromisoformat(row['quote_time'])
        except (ValueError, KeyError): return False
        # A latest tick can remain at 11:30 throughout lunch, or 09:25 during auction.
        expected = now
        if cur_phase == '集合竞价': expected = now.replace(hour=9, minute=25, second=0, microsecond=0)
        elif cur_phase == '午间休市': expected = now.replace(hour=11, minute=30, second=0, microsecond=0)
        elif cur_phase == '收盘': expected = now.replace(hour=15, minute=0, second=0, microsecond=0)
        return stamp.strftime('%Y%m%d') == day and -120 <= (now - stamp).total_seconds() and (expected - stamp).total_seconds() <= 600

    stock_map = {r['ts_code']: r for r in ref['stocks']}
    limits = {r['ts_code']: r for r in ref['limits']}
    prior = {r['ts_code']: r for r in ref['previous']}
    received = [r for r in quotes.values() if r['ts_code'] in stock_map]
    rows = [dict(r) for r in received if fresh(r) and r.get('amount_yi') is not None and r['amount_yi'] >= 0]
    min_coverage = 0.85 if is_auction else 0.98
    if len(rows) < len(stock_map) * min_coverage:
        raise ValueError(f'同日新鲜报价覆盖不足{int(min_coverage * 100)}%，保留上一有效快照')
    # Precompute 5-session IPO cutoff once (eliminates ~318,000 inner-loop string comparisons per cycle)
    open_up_to_day = [d for d in cal.get('open_dates', []) if d <= day]
    ipo_cutoff = open_up_to_day[-5] if len(open_up_to_day) >= 5 else (open_up_to_day[0] if open_up_to_day else '')
    cal_start = cal.get('start_date', '')
    scope = 0; matched = 0; excluded = 0
    for row in rows:
        code = row['ts_code']; basic = stock_map[code]; lim = limits.get(code, {})
        row['industry'] = basic.get('industry') or '未分类'
        row['limit_status'] = None; row['boards'] = None
        row['trading'] = (row['amount_yi'] > 0) or (is_auction and row.get('open') is not None and row['open'] > 0)
        row['previous_boards'] = prior.get(code, {}).get('limit_times') if prior.get(code, {}).get('limit') == 'U' else (0 if ref['previous_known'] else None)
        if not row['trading']: continue
        # First five sessions of SH/SZ IPOs have no ordinary daily limit.
        listing = basic.get('list_date') or ''
        is_new_ipo = bool(listing and listing >= cal_start and ipo_cutoff and listing >= ipo_cutoff)
        if code.endswith('.BJ') or 'ST' in row['name'].upper() or row['name'].startswith(('N','C','退')) or is_new_ipo:
            excluded+=1;continue
        scope+=1;upper=number(lim.get('up_limit'));lower=number(lim.get('down_limit'))
        if upper is None or lower is None or not 0<lower<row['pre_close']<upper:continue
        if row['price']>upper+.011 or row['price']<lower-.011:continue
        matched+=1;row['up_limit']=upper;row['down_limit']=lower
        status='U' if abs(row['price']-upper)<.005 else 'D' if abs(row['price']-lower)<.005 else 'Z' if row.get('high') and row['high']>=upper-.005 else ''
        row['limit_status']=status
        if status=='U' and ref['previous_known']:
            row['boards']=int(number(row['previous_boards']) or 0)+1
    # Counts require all eligible returned quotes to have a validated limit price.
    known=scope>0 and matched==scope
    counts=Counter(r['limit_status'] for r in rows)
    active=[r for r in rows if r['trading']]
    up=sum(r['pct_chg']>0 for r in active);down=sum(r['pct_chg']<0 for r in active)
    amount=sum(r['amount_yi'] for r in rows)
    if old and old.get('trade_date')==date and amount<(old.get('summary',{}).get('amount_yi') or 0)*.98:
        raise ValueError('盘中累计成交额异常回退，保留上一有效快照')
    summary=dict(up=up,down=down,flat=len(active)-up-down,amount_yi=round(amount,2),
        up5=sum(r['pct_chg']>=5 for r in active),down5=sum(r['pct_chg']<=-5 for r in active),
        limit_up=counts['U'] if known else None,limit_down=counts['D'] if known else None,broken=counts['Z'] if known else None,
        seal_rate=round(100*counts['U']/(counts['U']+counts['Z']),1) if known and counts['U']+counts['Z'] else None,
        high_board=max([r['boards'] for r in rows if r['boards'] is not None] or [0]) if known and ref['previous_known'] else None,
        breadth_pct=round(100*up/(up+down),1) if up+down else None)
    indexes=[dict(quotes[c],name=name) for c,name in INDEXES.items() if c in quotes and fresh(quotes[c])]
    benchmark_indexes=[dict(quotes[c],name=name) for c,name in BENCHMARK_INDEXES.items() if c in quotes and fresh(quotes[c])]
    if len(indexes)<3:raise ValueError('指数报价不足，保留上一有效快照')
    industries={}
    for row in active:industries.setdefault(row['industry'],[]).append(row)
    sectors=[dict(name=k,count=len(v),pct_chg=round(sum(r['pct_chg'] for r in v)/len(v),2),
                  amount_yi=round(sum(r['amount_yi'] for r in v),2),up=sum(r['limit_status']=='U' for r in v))
             for k,v in industries.items() if k!='未分类' and len(v)>=5]
    series=list(old.get('series',[])) if old and old.get('trade_date')==date else []
    point=dict(time=now.strftime('%H:%M'),**summary)
    series=[r for r in series if r['time']!=point['time']]+[point]
    errors=[]
    if len(rows)<len(stock_map):errors.append('缺少%d只新鲜报价，统计限于已覆盖样本'%(len(stock_map)-len(rows)))
    if len(indexes)<len(INDEXES):errors.append('部分指数报价未就绪')
    if not known:errors.append('涨跌停价格未完全匹配：%d/%d，数量暂不汇总'%(matched,scope))
    if not ref['previous_known']:errors.append('上一交易日涨停清单未就绪，连板高度待核验')
    return dict(version=1,trade_date=date,phase=cur_phase,is_auction=is_auction,collected_at=now.isoformat(),quote_time=min(r['quote_time'] for r in indexes),
        quote_time_range=[min(r['quote_time'] for r in rows),max(r['quote_time'] for r in rows)],
        calendar=cal,summary=summary,stocks=rows,indexes=indexes,benchmark_indexes=benchmark_indexes,
        sectors=sorted(sectors,key=lambda r:r['pct_chg'],reverse=True),series=series[-260:],
        coverage=dict(expected=len(stock_map),received=len(received),fresh=len(rows),active=len(active),inactive=len(rows)-len(active),excluded_from_limits=excluded,
                      limit_scope=scope,limit_matched=matched,missing_quotes=len(stock_map)-len(rows)),
        previous_date=ref['previous_date'],errors=errors,source=SOURCE)


def collect(T, force=False, now=None, min_interval_sec=None):
    fixed_time=now
    now=now or now_cst()
    min_gap = int(min_interval_sec if min_interval_sec is not None else (os.environ.get('INTRADAY_MIN_INTERVAL_SEC') or 25))
    with collector_lock() as locked:
        if not locked:return dict(status='skipped',reason='已有采集任务运行')
        attempt=read_file('market-live-status.json')
        try:
            cal=calendar(T,now)
            if not should_collect(now,cal) and not (force and now.strftime('%Y%m%d') in cal['open_dates']):
                return dict(status='skipped',reason=phase(now,cal))
            old=read_file('market-live.json')
            if not force and old.get('collected_at') and (now-dt.datetime.fromisoformat(old['collected_at'])).total_seconds()<min_gap:
                return dict(status='skipped',reason='本轮快照已生成')
            if not force and attempt.get('next_retry_at') and now<dt.datetime.fromisoformat(attempt['next_retry_at']):
                return dict(status='skipped',reason='数据源失败退避中')
            begin=time.monotonic();ref=reference(T,now.strftime('%Y%m%d'),cal)
            quotes,calls=collect_quotes(ref)
            result=build_snapshot(ref,quotes,cal,fixed_time or now_cst(),old)
            result['collection_seconds']=round(time.monotonic()-begin,3)
            result['quote_requests']=calls
            write_file('market-live.json',result)
            if result.get('is_auction'):
                try:
                    freeze_auction_snapshot(result)
                except Exception:
                    pass
            else:
                try:
                    from api import index_resonance as _ir
                    _ir.record_minute_tape(result, cache_dir=CACHE)
                except Exception:
                    pass
            state=dict(status='ok' if not result['errors'] else 'partial',phase=result.get('phase'),attempted_at=now.isoformat(),failures=0,
                       collected_at=result['collected_at'],seconds=result['collection_seconds'],coverage=result['coverage'],summary=result['summary'])
            write_file('market-live-status.json',state)
            # Keep only today's and recent reference files, never unbounded daily growth.
            for path in sorted(CACHE.glob('market-reference-????????.json'))[:-5]:path.unlink(missing_ok=True)
            return state
        except Exception as exc:
            failures=int(attempt.get('failures') or 0)+1
            reason=str(exc) if isinstance(exc,ValueError) else type(exc).__name__+'：数据源读取失败'
            state=dict(status='failed',attempted_at=now.isoformat(),failures=failures,error=reason,
                       next_retry_at=(now+dt.timedelta(seconds=min(180,30*2**min(failures-1,2)))).isoformat())
            write_file('market-live-status.json',state)
            return state


def freshness(data, now=None):
    now=now or now_cst();session=phase(now,data.get('calendar',{}))
    try:
        collected=dt.datetime.fromisoformat(data['collected_at'])
        quote=dt.datetime.fromisoformat(data['quote_time'])
    except (KeyError,ValueError):return dict(status='unavailable',session=session,stale=True)
    age=max(0,int((now-collected).total_seconds()))
    expected=now
    if session=='集合竞价':expected=now.replace(hour=9,minute=25,second=0,microsecond=0)
    elif session=='午间休市':expected=now.replace(hour=11,minute=30,second=0,microsecond=0)
    elif session=='收盘':expected=now.replace(hour=15,minute=0,second=0,microsecond=0)
    active=session in ('集合竞价','交易中','午间休市','收盘')
    stale=(active and (data['trade_date']!=now.strftime('%Y-%m-%d') or (expected-quote).total_seconds()>600)) or (session in ('集合竞价','交易中') and age>180)
    return dict(status='stale' if stale else 'partial' if data.get('errors') else 'real',session=session,stale=stale,age_seconds=age)


def packet(T, q):
    """Read-only, cached-file transport. Never causes an upstream request."""
    data=read_file('market-live.json')
    if not data:return T.unavailable('盘中共享快照尚未生成；可选择历史交易日查看盘后数据')
    requested=T.param(q,'trade_date','latest').replace('-','')
    if requested not in ('latest','实时','',data['trade_date'].replace('-','')):
        return T.unavailable('实时快照不替代所选历史日期')
    state=freshness(data);view=T.param(q,'view','sentiment')
    stocks=data['stocks']
    if view=='Ladder':chosen=[r for r in stocks if r['limit_status'] or (r.get('previous_boards') or 0)>0]
    elif view=='IntradayTimeline':
        movers=sorted((r for r in stocks if r.get('trading',True)),key=lambda r:r['pct_chg'])
        active=sorted(stocks,key=lambda r:r['amount_yi'],reverse=True)[:30]
        chosen=list({r['ts_code']:r for r in movers[:30]+movers[-30:]+active}.values())
    else:chosen=[]
    note='广度为沪深京当日有成交的新鲜报价样本，未成交/停牌报价不计入平盘；涨跌停为沪深非ST，剔除无常规涨跌幅限制的新股。最新价对当日涨跌停价逐股比对；炸板=今日曾触及涨停但当前未封板。连板为昨日已封板高度+今日仍封板，仅盘中观察。'
    result=T.packet(chosen,data['trade_date'].replace('-',''),status=state['status'],source=SOURCE,frequency='盘中每30秒（含09:25竞价）',note=note,
        intraday=True,summary=data['summary'],indexes=data['indexes'],sectors=data['sectors'],series=data['series'],
        coverage=data['coverage'],session=state['session'],stale=state['stale'],age_seconds=state.get('age_seconds'),
        quote_time=data['quote_time'],collected_at=data['collected_at'],previous_date=data['previous_date'],
        source_errors=data['errors'],snapshot_id=data['collected_at'],last_attempt=read_file('market-live-status.json'))
    result['_meta'].update(updated_at=data['collected_at'],as_of=data['quote_time'],stale=state['stale'])
    return result


def shared_quote(tx_code):
    global _quote_index_cache
    data = read_file('market-live.json')
    if not data or freshness(data)['stale']:
        return None
    did = id(data)
    with _memory_lock:
        if _quote_index_cache[0] == did:
            return _quote_index_cache[1].get(tx_code)
    idx = {}
    for r in data.get('stocks', []):
        idx[r['tx_code']] = r
    for r in data.get('indexes', []):
        idx[r['tx_code']] = r
    with _memory_lock:
        _quote_index_cache = (did, idx)
    return idx.get(tx_code)
