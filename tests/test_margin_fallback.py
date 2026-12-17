import os
import unittest
from unittest.mock import Mock,patch
import pandas as pd
import etf_flow_data as E


class MarginRecoveryTests(unittest.TestCase):
    def rows(self):
        return pd.DataFrame([dict(ts_code=f'600{i:03d}.SH',trade_date='20261207',rzye=1e8) for i in range(1000)])

    def test_dated_authorized_source_recovers_public_empty(self):
        api=Mock();api.margin_detail.return_value=self.rows()
        with patch.dict(os.environ,{'TUSHARE_TOKEN':'fixture'}),patch('tushare.pro.client.DataApi',return_value=api),patch.object(E,'_eastmoney_margin_day',side_effect=ValueError('未发布')):
            result=E.margin_day('20261207',{'600001.SH':'电子'})
        self.assertEqual(sum(r['count'] for r in result),1000)
        self.assertEqual(sum(r['balance_yi'] for r in result),1000)
        self.assertTrue(all(r['source']=='Tushare margin_detail' for r in result))

    def test_wrong_date_truncated_or_duplicate_data_rejected(self):
        for kind in ('date','truncated','duplicate'):
            rows=self.rows()
            if kind=='date':rows.loc[0,'trade_date']='20261204'
            if kind=='truncated':rows=rows.head(5)
            if kind=='duplicate':rows.loc[1,'ts_code']=rows.loc[0,'ts_code']
            api=Mock();api.margin_detail.return_value=rows
            with patch.dict(os.environ,{'TUSHARE_TOKEN':'fixture'}),patch('tushare.pro.client.DataApi',return_value=api),self.assertRaises(ValueError):
                E._tushare_margin_day('20261207',{})

    def test_existing_public_data_never_calls_fallback(self):
        with patch.object(E,'_eastmoney_margin_day',return_value=[{'date':'20261207'}]),patch.object(E,'_tushare_margin_day') as fallback:
            self.assertEqual(E.margin_day('20261207',{}),[{'date':'20261207'}]);fallback.assert_not_called()

    def test_public_empty_response_is_reported_as_not_published(self):
        response=Mock(json=Mock(return_value={'success':True,'message':'返回数据为空','result':None}))
        with patch.object(E,'get',return_value=response):
            with self.assertRaisesRegex(ValueError,'融资明细尚未发布'):
                E._eastmoney_margin_day('20261207',{})

    def test_failed_fallback_reports_both_sources_and_redacts_tokens(self):
        with patch.dict(os.environ, {'TUSHARE_TOKEN':'fixture-secret'}), \
             patch.object(E,'_eastmoney_margin_day',side_effect=ValueError('未发布')), \
             patch.object(E,'_tushare_margin_day',side_effect=RuntimeError('request failed token=fixture-secret')):
            with self.assertRaisesRegex(RuntimeError, '东方财富 ValueError: 未发布；Tushare RuntimeError: request failed token=\[REDACTED\]'):
                E.margin_day('20261207',{})


if __name__=='__main__':unittest.main()
