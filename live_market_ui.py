"""Native market header reading the same snapshot as the research component."""
import streamlit as st
from quantplay.server import intraday_data as live


@st.fragment(run_every=300)
def render_market_snapshot():
    data=live.read_file('market-live.json')
    if not data:return False
    state=live.freshness(data);s=data['summary'];c=data['coverage']
    fmt=lambda x,n=0:'—' if x is None else f'{x:,.{n}f}'
    if state['stale']:st.warning('盘中行情延迟，保留最近有效快照。')
    st.caption(f"{state['session']} · 行情 {data['quote_time'].replace('T',' ')[:19]} · 每5分钟更新 · 有效报价 {c['fresh']}/{c['expected']} 只")
    cols=st.columns(4)
    cols[0].metric('上涨 / 下跌',fmt(s['up'])+' / '+fmt(s['down']))
    cols[1].metric('累计成交 / 亿',fmt(s['amount_yi'],2))
    cols[2].metric('涨停 / 跌停',fmt(s['limit_up'])+' / '+fmt(s['limit_down']))
    cols[3].metric('炸板 / 暂定高度',fmt(s['broken'])+' / '+fmt(s['high_board']))
    st.caption('涨跌停：沪深非ST，逐股核对当日涨跌停价；下方趋势和接力统计为标示日期的盘后研究。')
    return True
