import ast
from pathlib import Path
import unittest

from navigation import DEFAULT_PAGE, NAV_GROUPS, NAV_PAGES, NAV_CLUSTERS, PRIMARY_PAGES, RESEARCH_HOST_ACTIONS, canonical_page, navigation_owner, TAB_IDS, RESEARCH_PAGE, clean_research_date, select_destination, go_back, research_route


class NavigationTests(unittest.TestCase):
    def test_every_route_is_reachable_once(self):
        source = Path(__file__).resolve().parents[1] / 'app.py'
        tree = ast.parse(source.read_text(encoding='utf-8'))
        routes = []
        for node in ast.walk(tree):
            if (isinstance(node, ast.Compare) and isinstance(node.left, ast.Name)
                    and node.left.id == 'page' and len(node.comparators) == 1
                    and isinstance(node.comparators[0], ast.Constant)):
                routes.append(node.comparators[0].value)
        pages = list(NAV_PAGES)
        self.assertEqual(len(pages), 26)
        self.assertIn('🔬 量化研究台', pages)
        self.assertEqual(len(pages), len(set(pages)))
        self.assertEqual(set(pages), set(routes))
        self.assertEqual(next(iter(NAV_GROUPS.values()))[1][0], DEFAULT_PAGE)
        self.assertIn('🧩 题材跟踪', pages)
        self.assertIn('📈 资金与基差', pages)
        self.assertIn('🌍 海外预期与链上市场', pages)
        self.assertIn('📊 名单表现', pages)
        self.assertIn('📒 研究档案', pages)
        self.assertIn('🗂 我的复盘', pages)
        self.assertNotIn('📈 命运K线 (人生运势)', pages)

    def test_each_secondary_route_has_one_primary_owner(self):
        self.assertEqual(len(PRIMARY_PAGES), 9)
        self.assertEqual(set(PRIMARY_PAGES), set(NAV_CLUSTERS))
        keys = [key for items in NAV_CLUSTERS.values() for key in items]
        self.assertEqual(len(keys), len(set(keys)))
        self.assertEqual(set(keys), (set(NAV_PAGES) - {RESEARCH_PAGE}) | TAB_IDS)
        self.assertEqual(len(TAB_IDS), 15)
        self.assertEqual(navigation_owner('🧩 题材跟踪'), 'themes')
        self.assertEqual(navigation_owner('🔥 强势股'), 'stocks')
        self.assertEqual(navigation_owner('📝 复盘答卷'), 'review')
        for owner, pages in NAV_CLUSTERS.items():
            for page in pages:
                self.assertEqual(navigation_owner(RESEARCH_PAGE, page) if page in TAB_IDS else navigation_owner(page), owner)

    def test_research_date_rejects_invalid_input(self):
        self.assertEqual(clean_research_date('2026-12-04'), '2026-12-04')
        for invalid in ('2026-02-30', '2026-12-04&token=x', 'wrong', None):
            self.assertEqual(clean_research_date(invalid), 'latest')

    def test_route_handoffs_preserve_context_and_back_restores_it(self):
        from unittest.mock import patch
        from types import SimpleNamespace
        state, query = {}, {}
        fake = SimpleNamespace(session_state=state, query_params=query)
        with patch.dict('sys.modules', {'streamlit': fake}):
            select_destination('Ladder', date='2026-12-03')
            command = research_route()['command']
            select_destination('CnThemeTracker', date='2026-12-03', component=True)
            self.assertEqual(research_route()['command'], command)
            self.assertEqual(query['research_tab'], 'CnThemeTracker')
            select_destination('🔥 强势股')
            self.assertNotIn('research_tab', query)
            self.assertEqual(state['research_date'], '2026-12-03')
            go_back()
            self.assertEqual(research_route()['tab'], 'CnThemeTracker')
            self.assertEqual(research_route()['date'], '2026-12-03')
            go_back()
            self.assertEqual(research_route()['tab'], 'Ladder')
            self.assertEqual(len(state['workflow_history']), 1)

    def test_legacy_and_unknown_routes_resolve_to_current_pages(self):
        self.assertEqual(canonical_page('👁 观察记录'), '📒 研究档案')
        self.assertEqual(canonical_page('🚨 核心龙头雷达'), '🧭 题材接力预案')
        self.assertEqual(canonical_page('📐 强势股区间偏离'), '🧭 题材接力预案')
        self.assertEqual(canonical_page('📐 异动窗口观察'), '🧭 题材接力预案')
        self.assertEqual(canonical_page('📏 黄金分割预测'), '📏 黄金分割参考位')
        self.assertEqual(canonical_page('📈 命运K线 (人生运势)'), DEFAULT_PAGE)
        self.assertEqual(canonical_page('📚 投资作业本'), '📚 机构持仓披露')
        self.assertEqual(canonical_page('不存在的页面'), DEFAULT_PAGE)

    def test_research_host_actions_are_allowlisted_routes(self):
        self.assertEqual(
            RESEARCH_HOST_ACTIONS,
            {
                'home': DEFAULT_PAGE,
                'market': '🛸 全市场看板',
                'rotation': '🔄 板块轮动',
                'themes': '🧩 题材跟踪',
                'industry': '🏭 行业信号',
            },
        )
        for target in RESEARCH_HOST_ACTIONS.values():
            self.assertEqual(canonical_page(target), target)
