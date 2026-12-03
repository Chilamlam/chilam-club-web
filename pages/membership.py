"""Public membership details and an account-aware subscription entry."""
from pathlib import Path
import sys

ROOT = str(Path(__file__).resolve().parents[1])
while ROOT in sys.path:
    sys.path.remove(ROOT)
sys.path.insert(0, ROOT)

import streamlit as st

import account_shell
import auth


def open_research(label, target, key):
    if st.button(label, key=key, width="stretch"):
        st.session_state["journey_target"] = {"page": target}
        st.switch_page("app.py")


account_shell.configure_page(
    current="membership",
    page_title="收盘摘要订阅 · Chilam Club",
    page_icon="📮",
    layout="wide",
)

st.title("把收盘复盘，送到你的微信")
st.write("每个交易日收盘数据更新后，收到市场摘要和与你的自选股相关的变化，方便第二天回来核对。")

left, right = st.columns([2, 1])
with left:
    with st.container(border=True):
        st.subheader("每天收到什么")
        st.markdown(
            "- 当日市场、题材和候选名单的变化\n"
            "- 已保存自选股的涨跌、榜单命中和研究记录\n"
            "- 下一交易日待核对事项及当日基准数据"
        )
        st.caption("投递在收盘数据生成后进行。自选股段落使用「我的池子」中保存的标的，数据缺失会在摘要中说明。")
        open_research("先看最新收盘摘要", "📮 收盘摘要", key="membership_sample")
with right:
    with st.container(border=True):
        st.subheader("免费账号")
        st.write("浏览市场与行情、筛选候选、保存个人研究档案，持续核对关注后的变化。")
        st.caption("会员服务提供微信主动投递。")
        open_research("体验研究工作台", "🗂 我的复盘", key="membership_try")

st.subheader("选择订阅周期")
for column, (key, plan) in zip(st.columns(3), auth.get_all_plans().items()):
    with column, st.container(border=True):
        st.markdown(f"### {plan['name']}")
        st.markdown(f"## ¥{plan['price_cny']:g}")
        st.caption(f"{plan['months']} 个月 · 折合 ¥{plan['price_cny'] / plan['months']:.2f}/月")
        if st.button("查看开通流程", key=f"membership_plan_{key}", width="stretch",
                     type="primary" if key == "monthly" else "secondary"):
            st.session_state["membership_selected_plan"] = key
            if auth.is_logged_in():
                st.switch_page("pages/dashboard.py")
            st.session_state["auth_return_to"] = "pages/dashboard.py"
            st.switch_page("pages/auth.py")

st.subheader("开通后如何收到摘要")
st.markdown(
    "1. 登录账号，在会员中心创建订单并按页面说明付款。\n"
    "2. 管理员核实收款后开通会员，处理状态可在会员中心查看。\n"
    "3. 扫码绑定微信，在「我的池子」保存自选股，后续收盘摘要按订阅投递。"
)
st.caption("服务提供数据整理与研究记录。历史表现、统计结果和观察事项均不构成收益承诺。")
