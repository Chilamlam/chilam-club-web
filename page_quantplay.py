"""QuantPlay Web UI integrated as a native Streamlit component."""
import os
from pathlib import Path
import streamlit as st
import streamlit.components.v1 as components
from quantplay_bridge import dispatch

ROOT = Path(__file__).resolve().parent / "quantplay"


@st.cache_resource
def _component():
    return components.declare_component("quantplay_workbench", path=str(ROOT / "frontend"))


@st.cache_resource
def _provider(kind, credential, upstream):
    from quantplay.server.providers import MockProvider, ProxyProvider, RealProvider
    if kind == "mock":
        return MockProvider()
    if kind == "proxy":
        if not upstream:
            raise ValueError("QP_UPSTREAM 尚未配置")
        return ProxyProvider(upstream)
    from quantplay.server import tushare_source
    if credential:
        tushare_source._TOKEN = credential
        tushare_source._pro = None
    return RealProvider()


def _credential():
    value = os.environ.get("QP_TUSHARE_TOKEN") or os.environ.get("TUSHARE_TOKEN")
    if value:
        return value
    try:
        return str(st.secrets.get("QP_TUSHARE_TOKEN") or st.secrets.get("TUSHARE_TOKEN")
                   or st.secrets.get("db", {}).get("TUSHARE_TOKEN") or "")
    except (FileNotFoundError, st.errors.StreamlitSecretNotFoundError):
        return ""


def render_quantplay_page():
    from navigation import RESEARCH_HOST_ACTIONS, select_page, select_destination, research_route, TAB_IDS

    host_navigation = RESEARCH_HOST_ACTIONS
    st.markdown('''<style>
      [data-testid="stHeader"]{background:transparent}
      [data-testid="stMainBlockContainer"]{max-width:100%;padding:1rem 1.25rem 2rem!important}
      [data-testid="stMainBlockContainer"]:has(.st-key-quantplay_workspace) > [data-testid="stVerticalBlock"]{gap:0!important}
      /* GA 统计用的 10×10 st.iframe 会把研究台顶出 10px，这里整块隐藏（其它页面不受影响） */
      [data-testid="stMainBlockContainer"]:has(.st-key-quantplay_workspace) [data-testid="stElementContainer"]:has(iframe[title="st.iframe"]){display:none!important}
      iframe[title="page_quantplay.quantplay_workbench"]{display:block;width:100%!important;border:0!important}
    </style>''', unsafe_allow_html=True)
    kind = os.environ.get("QP_DATA_PROVIDER", "real").lower()
    if kind not in ("mock", "proxy", "real"):
        st.error("量化研究台的数据源配置无效")
        return
    try:
        provider = _provider(kind, _credential(), os.environ.get("QP_UPSTREAM", ""))
    except ValueError as exc:
        st.error(str(exc))
        return
    _render_component(provider)


@st.fragment
def _render_component(provider):
    """Only rerun the read component; host navigation still reruns the app."""
    from navigation import RESEARCH_HOST_ACTIONS, select_page, select_destination, research_route, TAB_IDS
    response_key = "quantplay_component_response"
    response = st.session_state.get(response_key) or {}
    request = _component()(response=response, route=research_route(), key="quantplay_workspace", default=None)
    if request and isinstance(request, dict) and request.get("id") != response.get("id"):
        if request.get("action") == "route":
            # A host command supersedes navigation queued by an older component view.
            if request.get("tab") in TAB_IDS and request.get("command") == research_route()["command"]:
                select_destination(request["tab"], date=request.get("date"), component=True)
            st.session_state[response_key] = {"id": request["id"], "results": [{"success": True}]}
            st.rerun()
            return
        if request.get("action") == "navigate":
            target = RESEARCH_HOST_ACTIONS.get(request.get("target"))
            st.session_state[response_key] = request
            if target:
                select_page(target)
                st.rerun()
            return
        try:
            with st.spinner("正在读取研究数据…"):
                st.session_state[response_key] = dispatch(provider, request)
        except ValueError:
            st.error("研究台请求无效，请刷新页面重试。")
            return
        st.rerun(scope="fragment")
