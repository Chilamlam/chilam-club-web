import unittest
from unittest.mock import patch
from streamlit.testing.v1 import AppTest
import live_market_ui as UI


class SharedMarketHeaderTests(unittest.TestCase):
    def test_missing_counts_render_as_unknown_and_delay_is_visible(self):
        sample=dict(quote_time='2026-12-08T10:00:00+08:00',coverage=dict(fresh=5500,expected=5583),
            summary=dict(up=2000,down=3000,amount_yi=12000,limit_up=None,limit_down=None,broken=None,high_board=None))
        with patch.object(UI.live,'read_file',return_value=sample),patch.object(UI.live,'freshness',return_value=dict(stale=True,session='交易中')):
            app=AppTest.from_string('from live_market_ui import render_market_snapshot\nrender_market_snapshot()',default_timeout=20).run()
        self.assertFalse(app.exception)
        self.assertEqual(app.metric[2].value,'— / —')
        self.assertTrue(app.warning)


if __name__=='__main__':unittest.main()
