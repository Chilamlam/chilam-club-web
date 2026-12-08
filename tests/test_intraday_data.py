import datetime as dt
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from types import SimpleNamespace
import pandas as pd

from quantplay.server import intraday_data as I
from quantplay.server import research_data as R
from quantplay.server import tushare_source as T


class SnapshotTests(unittest.TestCase):
    def setUp(self):
        self.tmp=TemporaryDirectory()
        self.path=patch.object(I,'CACHE',Path(self.tmp.name));self.path.start()
        I._memory.clear()
        self.now=dt.datetime(2026,12,8,10,30,tzinfo=I.CST)
        self.cal=dict(start_date='20260101',end_date='20261231',open_dates=['20261207','20261208'])

    def tearDown(self):
        self.path.stop();self.tmp.cleanup();I._memory.clear()

    def fixture(self):
        codes=['600000.SH','600001.SH','300001.SZ','000001.SZ']
        stocks=[dict(ts_code=c,name='样本'+str(i),industry='行业',list_date='20200101') for i,c in enumerate(codes)]
        limits=[dict(ts_code=c,up_limit=12 if c.startswith('3') else 11,down_limit=8 if c.startswith('3') else 9) for c in codes]
        ref=dict(trade_date='20261208',stocks=stocks,limits=limits,previous_date='20261207',previous_known=True,previous=[dict(ts_code=codes[0],limit='U',limit_times=2)])
        quotes={}
        for i,c in enumerate(codes):
            tx=c[-2:].lower()+c[:6];p=[11,9,11,10][i]
            quotes[tx]=dict(ts_code=c,tx_code=tx,code=c[:6],name=stocks[i]['name'],price=p,pre_close=10,pct_chg=(p-10)*10,
                amount_yi=1.,high=11,low=9,open=10,quote_time=self.now.isoformat(),turnover_rate=1.)
        for tx,name in I.INDEXES.items():
            quotes[tx]=dict(ts_code=tx[2:]+'.'+tx[:2].upper(),tx_code=tx,code=tx[2:],name=name,price=3000,pre_close=2990,pct_chg=.33,
                amount_yi=20.,quote_time=self.now.isoformat())
        # A stock listing well before the local calendar cannot be treated as an IPO.
        return ref,quotes

    def build(self):
        ref,q=self.fixture()
        return I.build_snapshot(ref,q,self.cal,self.now)

    def test_actual_price_limits_and_amounts(self):
        data=self.build();s=data['summary']
        self.assertEqual((s['limit_up'],s['limit_down'],s['broken']),(1,1,1))
        self.assertEqual(s['high_board'],3)
        self.assertEqual(s['amount_yi'],4)
        gem=next(r for r in data['stocks'] if r['ts_code']=='300001.SZ')
        self.assertEqual(gem['limit_status'],'')  # 10% is not a GEM limit.

    def test_missing_limit_price_is_unknown_not_zero(self):
        ref,q=self.fixture();ref['limits']=ref['limits'][1:]
        data=I.build_snapshot(ref,q,self.cal,self.now)
        self.assertIsNone(data['summary']['limit_up']);self.assertTrue(data['errors'])

    def test_confirmed_zero_and_st_exclusion(self):
        ref,q=self.fixture();q['sh600000']['name']='ST样本'
        data=I.build_snapshot(ref,q,self.cal,self.now)
        self.assertEqual(data['summary']['limit_up'],0)
        self.assertEqual(data['coverage']['excluded_from_limits'],1)

    def test_wrong_date_stale_and_truncated_quotes_rejected(self):
        for change in ('wrong_date','stale','missing'):
            ref,q=self.fixture()
            if change=='missing':q.pop('sh600000')
            else:q['sh600000']['quote_time']=(self.now-dt.timedelta(days=1) if change=='wrong_date' else self.now-dt.timedelta(minutes=11)).isoformat()
            with self.assertRaises(ValueError):I.build_snapshot(ref,q,self.cal,self.now)

    def test_calendar_holidays_lunch_and_close(self):
        self.assertFalse(I.should_collect(self.now.replace(hour=12),self.cal))
        self.assertTrue(I.should_collect(self.now.replace(hour=13,minute=0),self.cal))
        self.assertTrue(I.should_collect(self.now.replace(hour=15,minute=5),self.cal))
        self.assertFalse(I.should_collect(self.now.replace(hour=15,minute=10),self.cal))
        self.assertFalse(I.should_collect(self.now.replace(day=9),self.cal))
        self.assertFalse(I.should_collect(self.now,{}))

    def test_failure_preserves_last_good_and_backs_off(self):
        saved=self.build();I.write_file('market-live.json',saved)
        with patch.object(I,'calendar',return_value=self.cal),patch.object(I,'reference',side_effect=ValueError('样本失败')):
            result=I.collect(T,now=self.now+dt.timedelta(minutes=5))
        self.assertEqual(result['status'],'failed');self.assertEqual(I.read_file('market-live.json'),saved)
        self.assertIn('next_retry_at',result)

    def test_read_packet_never_fetches_network_and_replaces_revision(self):
        saved=self.build();I.write_file('market-live.json',saved)
        with patch.object(I.requests,'get',side_effect=AssertionError('no upstream')),patch.object(T,'_api',side_effect=AssertionError('no upstream')):
            packet=I.packet(T,{'view':['sentiment']})
            self.assertEqual(packet['data_list'],[])
            self.assertEqual(packet['summary']['limit_up'],1)
            self.assertFalse(I.packet(T,{'trade_date':['20261204']}).get('intraday',False))
        saved['summary']['limit_up']=2;I.write_file('market-live.json',saved)
        self.assertEqual(I.read_file('market-live.json')['summary']['limit_up'],2)

    def test_delay_only_during_expected_market_updates(self):
        saved=self.build()
        self.assertTrue(I.freshness(saved,self.now+dt.timedelta(minutes=11))['stale'])
        close=self.now.replace(hour=15,minute=0);saved.update(collected_at=close.isoformat(),quote_time=close.isoformat())
        self.assertFalse(I.freshness(saved,self.now.replace(hour=20))['stale'])
        self.assertFalse(I.freshness(saved,self.now.replace(day=9))['stale'])

    def test_parser_preserves_missing_and_converts_wan_to_yi(self):
        p=['']*50
        for index,value in {1:'样本',2:'600000',3:'11',4:'10',5:'10',6:'500',30:'20261208103000',33:'11',34:'10',37:'12345',38:'2'}.items():p[index]=value
        quote=I.parse_quotes('v_sh600000="'+'~'.join(p)+'";',{'sh600000'})['sh600000']
        self.assertEqual(quote['amount_yi'],1.2345);self.assertEqual(quote['pct_chg'],10)
        p[37]='';quote=I.parse_quotes('v_sh600000="'+'~'.join(p)+'";',{'sh600000'})['sh600000']
        self.assertIsNone(quote['amount_yi'])

    def test_missing_historical_pool_is_not_zero(self):
        data=R.market_day([dict(pct_chg=1,amount=2)],[],'20261207')
        self.assertIsNone(data['limit_up']);self.assertIsNone(data['limit_down']);self.assertIsNone(data['high_board'])
        real=R.market_day([], [dict(limit='D')], '20261207')
        self.assertEqual(real['limit_up'],0);self.assertEqual(real['limit_down'],1)

    def test_old_empty_cache_and_failed_fetch_do_not_poison_next_read(self):
        key='raw:limit_list_d:'+json.dumps({'trade_date':'20261207'},sort_keys=True)
        with patch.object(R,'CACHE',Path(self.tmp.name)),patch.object(R,'_last_request',0):
            R.write_disk(key,[])
            api=SimpleNamespace(limit_list_d=lambda **kw:pd.DataFrame())
            fake=SimpleNamespace(_records=T._records,_api=lambda:api,cached=lambda key,ttl,fn:fn())
            with self.assertRaises(ValueError):R.source(fake,'limit_list_d',trade_date='20261207')
            api.limit_list_d=lambda **kw:pd.DataFrame([dict(trade_date='20261207',ts_code='600000.SH',limit='U')])
            rows=R.source(fake,'limit_list_d',trade_date='20261207')
            self.assertEqual(rows[0]['limit'],'U')


if __name__=='__main__':unittest.main()
