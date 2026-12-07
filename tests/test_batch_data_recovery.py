"""Regressions for dated sector repairs and confirmed suspension exclusions."""
import copy
import datetime as dt
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from contextlib import ExitStack, redirect_stdout
from unittest.mock import Mock, patch
import urllib.error

import pandas as pd
import abnormal_data as bars
import abnormal_windows as windows
import daily_sector_rotation as sector
import sector_rotation as analysis
import theme_relay_data as relay

FIXTURES = Path(__file__).parent/'fixtures'
PRICES = json.loads((FIXTURES/'relay/prices.json').read_text(encoding='utf-8'))
CALENDAR = json.loads((FIXTURES/'abnormal/calendar.json').read_text(encoding='utf-8'))
DAY = '2026-11-25'
STOCK = {'symbol':'sz300703', 'name':'创源股份'}


class SuspensionRecoveryTests(unittest.TestCase):
    def refresh(self, gap='2026-11-24', evidence=True, index_gap=False, corrupt=False, archive=None):
        fetched = copy.deepcopy(PRICES['series'])
        symbol = 'sz399102' if index_gap else STOCK['symbol']
        fetched[symbol] = [r for r in fetched[symbol] if r['date'] != gap]
        if corrupt:
            fetched[STOCK['symbol']][-1]['close'] = -1
        confirmed = {'symbol':STOCK['symbol'], 'dates':[gap], 'source':'Tushare suspend_d',
                     'reason':'窗口含已核实停牌日，连续交易日模型暂不计算'} if evidence else None
        with patch.object(bars, 'fetch_series', side_effect=lambda s,d:fetched[s]), \
             patch.object(bars, 'calendar_dates', return_value=CALENDAR), \
             patch.object(relay, 'suspension_evidence', return_value=confirmed) as check:
            result = relay.refresh_prices(PRICES if archive is None else archive, [STOCK], DAY)
        return result, check

    def test_confirmed_suspension_is_visible_exclusion_without_fabricating_a_bar(self):
        result, check = self.refresh()
        self.assertEqual(result['errors'], [])
        self.assertEqual(result['calculation_exclusions'][0]['dates'], ['2026-11-24'])
        self.assertEqual(result['calculation_exclusions'][0]['asof'], DAY)
        self.assertNotIn('2026-11-24', [r['date'] for r in result['series'][STOCK['symbol']]])
        with self.assertRaises(windows.MissingTradingDates):
            windows.aligned(result['series'][STOCK['symbol']], result['series']['sz399102'], CALENDAR, DAY)
        check.assert_called_once_with(STOCK['symbol'], ('2026-11-24',))

    def test_suspension_on_target_day_does_not_invent_a_close(self):
        previous = copy.deepcopy(PRICES)
        previous['series'] = {s:[r for r in rows if r['date'] < DAY] for s,rows in previous['series'].items()}
        result, _ = self.refresh(gap=DAY, archive=previous)
        self.assertEqual(result['errors'], [])
        self.assertLess(result['series'][STOCK['symbol']][-1]['date'], DAY)
        self.assertEqual(result['calculation_exclusions'][0]['dates'], [DAY])

    def test_missing_target_close_does_not_hide_an_earlier_unexplained_gap(self):
        stock=[r for r in PRICES['series'][STOCK['symbol']] if r['date'] not in ('2026-11-24', DAY)]
        with self.assertRaises(windows.MissingTradingDates) as error:
            windows.aligned(stock,PRICES['series']['sz399102'],CALENDAR,DAY)
        self.assertEqual(error.exception.dates,('2026-11-24',DAY))

    def test_unknown_gap_remains_a_failure_and_retains_previous_archive(self):
        result, _ = self.refresh(evidence=False)
        self.assertTrue(result['errors'])
        self.assertEqual(result['calculation_exclusions'], [])
        self.assertEqual(result['series'], PRICES['series'])

    def test_missing_index_and_corrupt_price_cannot_be_excused_as_stock_suspension(self):
        for kwargs in ({'index_gap':True}, {'corrupt':True}):
            with self.subTest(kwargs=kwargs):
                result, check = self.refresh(**kwargs)
                self.assertTrue(result['errors'])
                self.assertEqual(result['calculation_exclusions'], [])
                check.assert_not_called()

    def test_suspension_evidence_requires_matching_symbol_day_and_full_session(self):
        api = Mock()
        base = {'ts_code':'300703.SZ','trade_date':'20261124','suspend_type':'S','suspend_timing':None}
        with patch.dict(os.environ, {'TUSHARE_TOKEN':'fixture'}), patch('tushare.pro.client.DataApi', return_value=api):
            for change in ({'ts_code':'000001.SZ'}, {'trade_date':'20261123'}, {'suspend_type':'R'}, {'suspend_timing':'09:30-10:00'}):
                api.suspend_d.return_value = pd.DataFrame([{**base, **change}])
                self.assertIsNone(relay.suspension_evidence('sz300703', ['2026-11-24']))
            api.suspend_d.return_value = pd.DataFrame([base])
            self.assertEqual(relay.suspension_evidence('sz300703', ['2026-11-24'])['dates'], ['2026-11-24'])
            api.suspend_d.side_effect = TimeoutError('upstream timeout')
            with self.assertRaises(TimeoutError):
                relay.suspension_evidence('sz300703', ['2026-11-24'])

    def test_dated_complete_cache_avoids_all_price_requests(self):
        with patch.object(bars,'fetch_series') as public, patch.object(bars,'fetch_tushare_series') as authorized, \
             patch.object(bars,'calendar_dates',return_value=CALENDAR):
            result=relay.refresh_prices(PRICES,[STOCK],DAY,credential='fixture',reuse_archive=True)
        self.assertEqual(result['errors'],[])
        public.assert_not_called();authorized.assert_not_called()

    def test_new_date_uses_authorized_source_and_retains_network_failures(self):
        with patch.object(bars,'fetch_series') as public, \
             patch.object(bars,'fetch_tushare_series',side_effect=Exception('upstream unavailable')) as authorized, \
             patch.object(bars,'calendar_dates',return_value=CALENDAR):
            result=relay.refresh_prices(PRICES,[STOCK],'2026-11-26',credential='fixture',reuse_archive=True)
        self.assertEqual(len(result['errors']),2)
        self.assertEqual(result['series'],PRICES['series'])
        self.assertEqual(authorized.call_count,2)
        public.assert_not_called()


class AbnormalRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.archive=json.loads((FIXTURES/'abnormal/prices.json').read_text(encoding='utf-8'))
        self.now=dt.datetime(2026,11,26,14,tzinfo=dt.timezone(dt.timedelta(hours=8)))

    def test_exact_complete_archive_avoids_network_and_clears_stale_errors(self):
        previous=dict(self.archive,errors=['previous public feed failure'])
        with patch.object(bars,'fetch_series') as public, patch.object(bars,'fetch_tushare_series') as authorized:
            result=bars.refresh(previous,CALENDAR,self.now,credential='fixture',reuse_archive=True)
        self.assertEqual(result['errors'],[])
        self.assertEqual(result['series'],self.archive['series'])
        self.assertEqual(result['expected_date'],DAY)
        public.assert_not_called();authorized.assert_not_called()

    def test_empty_archive_uses_authorized_bars_for_all_stocks_and_indexes(self):
        with patch.object(bars,'fetch_series') as public, \
             patch.object(bars,'fetch_tushare_series',side_effect=lambda s,d,t:self.archive['series'][s]) as authorized:
            result=bars.refresh({},CALENDAR,self.now,credential='fixture')
        self.assertEqual(result['errors'],[])
        self.assertEqual(result['asof'],DAY)
        self.assertEqual(set(result['series']),set(self.archive['series']))
        self.assertEqual(authorized.call_count,len(self.archive['series']))
        public.assert_not_called()

    def test_authorized_failure_keeps_last_complete_stock_and_index_batch(self):
        with patch.object(bars,'fetch_tushare_series',side_effect=Exception('provider unavailable')):
            result=bars.refresh(self.archive,CALENDAR,self.now,credential='fixture')
        self.assertEqual(result['series'],self.archive['series'])
        self.assertEqual(len(result['errors']),len(self.archive['series']))

    def test_scheduler_date_is_used_and_unfinished_date_rejected_before_network(self):
        with patch.object(bars,'fetch_series',side_effect=lambda s,d:[r for r in self.archive['series'][s] if r['date']<=d]) as public:
            result=bars.refresh({},CALENDAR,self.now,expected_date='2026-11-24')
            self.assertEqual(result['asof'],'2026-11-24')
            self.assertTrue(all(call.args[1]=='2026-11-24' for call in public.call_args_list))
            public.reset_mock()
            with self.assertRaises(ValueError):
                bars.refresh({},CALENDAR,self.now,expected_date='2026-11-26')
            public.assert_not_called()


class AuthorizedPriceTests(unittest.TestCase):
    def setUp(self):
        self.rows=PRICES['series'][STOCK['symbol']][-40:]
        self.daily=pd.DataFrame([dict(ts_code='300703.SZ',trade_date=r['date'].replace('-',''),
            open=r['open'],high=r['high'],low=r['low'],close=r['close'],vol=r['volume']) for r in self.rows])
        self.factors=pd.DataFrame([dict(ts_code='300703.SZ',trade_date=r['date'].replace('-',''),
            adj_factor=1 if i<20 else 2) for i,r in enumerate(self.rows)])
        self.api=Mock()
        self.api.daily.return_value=self.daily
        self.api.adj_factor.return_value=self.factors
        self.patcher=patch('tushare.pro.client.DataApi',return_value=self.api)
        self.patcher.start();self.addCleanup(self.patcher.stop)

    def test_adjusted_prices_use_matching_factors_on_one_scale(self):
        rows=bars.fetch_tushare_series('sz300703',DAY,'fixture')
        self.assertEqual(rows[-1]['adj_close'],rows[-1]['close'])
        self.assertEqual(rows[0]['adj_close'],rows[0]['close']/2)
        self.assertEqual(self.api.daily.call_args.kwargs['end_date'],'20261125')

    def test_missing_factor_wrong_symbol_or_future_price_is_rejected(self):
        self.api.adj_factor.return_value=self.factors.iloc[1:]
        with self.assertRaises(ValueError):bars.fetch_tushare_series('sz300703',DAY,'fixture')
        self.api.adj_factor.return_value=self.factors
        for change in ({'ts_code':'000001.SZ'},{'trade_date':'20261126'}):
            self.api.daily.return_value=self.daily.assign(**change)
            with self.assertRaises(ValueError):bars.fetch_tushare_series('sz300703',DAY,'fixture')

    def test_index_does_not_require_stock_adjustment_factors(self):
        self.api.index_daily.return_value=self.daily.assign(ts_code='399102.SZ')
        rows=bars.fetch_tushare_series('sz399102',DAY,'fixture')
        self.assertTrue(all(r['adj_close']==r['close'] for r in rows))
        self.api.adj_factor.assert_not_called()


def sector_rows(day='2026-12-04', count=506):
    return pd.DataFrame([{'date':day,'code':f'BK{i:04d}','name':f'题材{i}',
        'close':1000+i,'pct_chg':1.0,'pct_5d':2.0,'pct_10d':3.0,'pct_20d':4.0,
        'pct_60d':5.0,'amount_yi':1.0,'turnover':1.0,'up_count':5,'down_count':3} for i in range(count)])


class SectorRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.root = Path(self.folder.name)
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        for name,value in {'OUT_DIR':str(self.root),'HISTORY_PATH':str(self.root/'history.csv'),
                           'ANALYSIS_PATH':str(self.root/'analysis.json')}.items():
            self.stack.enter_context(patch.object(sector,name,value))
        self.stack.enter_context(patch.object(sector,'_cst_now',return_value=dt.datetime(2026,12,6,19)))
        self.stack.enter_context(patch.dict(os.environ,{'CHILAM_DIGEST_DATE':'20261204'}))
        self.live = self.stack.enter_context(patch.object(sector,'fetch_snapshot',side_effect=AssertionError('historical repair must not read live feed')))
        self.fallback = self.stack.enter_context(patch.object(sector,'fetch_tushare_snapshot',return_value=(sector_rows(),{})))
        self.stack.enter_context(patch.object(sector,'probe_fallback_channel',return_value={'ok':True}))
        self.stack.enter_context(redirect_stdout(io.StringIO()))

    def seed(self, rows=None):
        rows = sector_rows() if rows is None else rows
        rows.to_csv(sector.HISTORY_PATH,index=False)
        Path(sector.ANALYSIS_PATH).write_text(json.dumps(analysis.compute_analysis(rows)),encoding='utf-8')

    def test_weekend_reuses_exact_complete_snapshot_without_any_network_or_relabel(self):
        self.seed()
        before = {p.name:p.read_bytes() for p in self.root.iterdir()}
        self.assertEqual(sector.main(),0)
        self.assertEqual(before,{p.name:p.read_bytes() for p in self.root.iterdir()})
        self.live.assert_not_called()
        self.fallback.assert_not_called()

    def test_missing_historical_archive_is_repaired_with_dated_source(self):
        self.seed(sector_rows('2026-12-03'))
        self.assertEqual(sector.main(),0)
        self.fallback.assert_called_once_with('2026-12-04')
        self.assertEqual(set(pd.read_csv(sector.HISTORY_PATH)['date']),{'2026-12-03','2026-12-04'})
        self.assertEqual(json.loads(Path(sector.ANALYSIS_PATH).read_text())['date'],'2026-12-04')

    def test_partial_duplicate_and_invalid_price_archives_do_not_short_circuit_repair(self):
        for rows in (sector_rows(count=300),pd.concat([sector_rows(),sector_rows(count=1)]),sector_rows().assign(close=-1)):
            with self.subTest(rows=len(rows)):
                self.seed(rows)
                self.assertFalse(sector.complete_archive('2026-12-04'))
        self.seed()
        record=json.loads(Path(sector.ANALYSIS_PATH).read_text())
        record['snapshot_coverage']={'rows':506,'expected_total':600,'complete':True}
        Path(sector.ANALYSIS_PATH).write_text(json.dumps(record))
        self.assertFalse(sector.complete_archive('2026-12-04'))

    def test_boards_without_history_stay_out_of_rankings_but_do_not_invalidate_complete_universe(self):
        rows=sector_rows()
        rows.loc[:7, ['close','pct_10d']]=float('nan')
        self.seed(rows)
        self.assertTrue(sector.complete_archive('2026-12-04'))
        rows.loc[8,'close']=float('nan')
        self.seed(rows)
        self.assertFalse(sector.complete_archive('2026-12-04'))

    def test_dated_source_failure_or_wrong_date_cannot_replace_valid_history(self):
        self.seed(sector_rows('2026-12-03'))
        before = Path(sector.HISTORY_PATH).read_bytes()
        for value in ((None,{'error':'offline'}),(sector_rows('2026-12-07'),{})):
            self.fallback.return_value=value
            with self.assertRaises(SystemExit) as error:
                sector.main()
            self.assertEqual(error.exception.code,3)
            self.assertEqual(Path(sector.HISTORY_PATH).read_bytes(),before)

    def test_scheduler_date_is_authoritative_and_unfinished_session_is_rejected(self):
        self.assertEqual(sector._snapshot_trade_date(),'2026-12-04')
        with patch.dict(os.environ,{'CHILAM_DIGEST_DATE':'invalid'}):
            with self.assertRaises(ValueError):sector._snapshot_trade_date()
        with patch.object(sector,'_cst_now',return_value=dt.datetime(2026,12,4,13)):
            with self.assertRaises(SystemExit):sector.main()
        self.fallback.assert_not_called()

    def test_first_host_502_still_attempts_second_host(self):
        response=Mock()
        response.__enter__=Mock(return_value=response)
        response.__exit__=Mock(return_value=False)
        response.read.return_value=b'{"data":{"total":506,"diff":[]}}'
        error=urllib.error.HTTPError('https://example.invalid',502,'Bad gateway',{},None)
        with patch.object(sector.urllib.request,'urlopen',side_effect=[error,response]) as request, patch.object(sector.time,'sleep'):
            self.assertEqual(sector.fetch_page(1)['total'],506)
        self.assertIn(sector.EM_HOSTS[1],request.call_args.args[0].full_url)


if __name__=='__main__':unittest.main()
