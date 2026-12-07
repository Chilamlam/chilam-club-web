"""Shared task navigation for native pages and the research component."""
import json
import re
from pathlib import Path

DEFAULT_PAGE = "🗂 我的复盘"
SECTION_PAGE = "📋 晚间复盘与次日计划"
RESEARCH_PAGE = "🔬 量化研究台"
WORKFLOWS = json.loads((Path(__file__).parent / "quantplay/server/workflow.json").read_text(encoding="utf-8"))["groups"]
GROUPS = {group["id"]: group for group in WORKFLOWS}
ITEMS = {item.get("tab", item.get("page")): item for group in WORKFLOWS for item in group["items"]}
TAB_IDS = frozenset(key for key, item in ITEMS.items() if "tab" in item)
NAV_PAGES = tuple([RESEARCH_PAGE] + [key for key in ITEMS if key not in TAB_IDS])
PRIMARY_PAGES = tuple(GROUPS)
NAV_CLUSTERS = {group["id"]: tuple(item.get("tab", item.get("page")) for item in group["items"]) for group in WORKFLOWS}
NAV_GROUPS = {group["id"]: (group["label"], ([RESEARCH_PAGE] if group["id"] == "market" else []) +
              [item["page"] for item in group["items"] if "page" in item]) for group in WORKFLOWS}
RESEARCH_HOST_ACTIONS = {"home": DEFAULT_PAGE, "market": "🛸 全市场看板", "rotation": "🔄 板块轮动", "themes": "🧩 题材跟踪", "industry": "🏭 行业信号"}
PAGE_ALIASES = {
    "📐 异动窗口观察": "🧭 题材接力预案",
    "👁 观察记录": "📒 研究档案",
    "🧭 复盘工作台": "🧭 多策略选股",
    "🚨 核心龙头雷达": "🧭 题材接力预案",
    "📐 强势股区间偏离": "🧭 题材接力预案",
    "📏 黄金分割预测": "📏 黄金分割参考位",
    "📈 命运K线 (人生运势)": DEFAULT_PAGE,
    "📚 投资作业本": "📚 机构持仓披露",
}


def canonical_page(requested):
    value = PAGE_ALIASES.get(str(requested or DEFAULT_PAGE), str(requested or DEFAULT_PAGE))
    return value if value in NAV_PAGES else DEFAULT_PAGE


def clean_research_date(value):
    from datetime import date
    try:
        text = str(value or "")
        return date.fromisoformat(text).isoformat() if re.fullmatch(r"\d{4}-\d{2}-\d{2}", text) else "latest"
    except ValueError:
        return "latest"


def navigation_owner(page, tab=None):
    key = tab if page == RESEARCH_PAGE and tab in TAB_IDS else "sentiment" if page == RESEARCH_PAGE else canonical_page(page)
    return next(group for group, items in NAV_CLUSTERS.items() if key in items)


def current_key(page):
    import streamlit as st
    return st.session_state.get("research_tab", "sentiment") if page == RESEARCH_PAGE else page


def _route_snapshot():
    import streamlit as st
    return {"key": current_key(st.session_state.get("active_page", DEFAULT_PAGE)),
            "date": st.session_state.get("research_date", "latest")}


def select_destination(key, *, remember=True, date=None, component=False):
    import streamlit as st
    key = key if key in ITEMS else DEFAULT_PAGE
    previous = _route_snapshot()
    date = clean_research_date(date if date is not None else st.session_state.get("research_date", "latest"))
    if remember and previous != {"key": key, "date": date}:
        st.session_state["workflow_history"] = (st.session_state.get("workflow_history", []) + [previous])[-50:]
    page = RESEARCH_PAGE if key in TAB_IDS else canonical_page(key)
    st.session_state["active_page"] = page
    st.session_state["nav_url"] = page
    st.session_state["research_date"] = date
    if key in TAB_IDS:
        st.session_state["research_tab"] = key
    owner = navigation_owner(page, key)
    memory = st.session_state.setdefault("workflow_memory", {})
    memory[owner] = key
    if not component:
        st.session_state["research_command"] = st.session_state.get("research_command", 0) + 1
    st.query_params["view"] = page
    if key in TAB_IDS:
        st.query_params["research_tab"] = key
    elif "research_tab" in st.query_params:
        del st.query_params["research_tab"]
    st.query_params["research_date"] = date
    if page != SECTION_PAGE and "section" in st.query_params:
        del st.query_params["section"]
    st.session_state["workflow_url"] = (page, st.query_params.get("research_tab", ""), date)


def select_page(target):
    import streamlit as st
    page = canonical_page(target)
    select_destination(st.session_state.get("research_tab", "sentiment") if page == RESEARCH_PAGE else page)


def go_back():
    import streamlit as st
    trail = list(st.session_state.get("workflow_history", []))
    if trail:
        previous = trail.pop()
        st.session_state["workflow_history"] = trail
        select_destination(previous["key"], date=previous["date"], remember=False)


def select_group(group):
    import streamlit as st
    select_destination(st.session_state.get("workflow_memory", {}).get(group, NAV_CLUSTERS[group][0]))


def render_navigation():
    import streamlit as st
    page = canonical_page(st.query_params.get("view", DEFAULT_PAGE))
    raw_tab = str(st.query_params.get("research_tab", ""))
    tab = raw_tab if raw_tab in TAB_IDS else st.session_state.get("research_tab", "sentiment")
    date = clean_research_date(st.query_params.get("research_date", st.session_state.get("research_date", "latest")))
    signature = (page, raw_tab, date)
    if st.session_state.get("workflow_url") != signature:
        select_destination(tab if page == RESEARCH_PAGE else page, remember=False, date=date)
    owner = navigation_owner(page, tab)
    with st.container(key="workflow_navigation"):
        st.caption("日常研究")
        for group in WORKFLOWS:
            if group.get("secondary"):
                continue
            st.button(group["label"], key="workflow_group_" + group["id"], width="stretch",
                      type="primary" if owner == group["id"] else "tertiary",
                      on_click=select_group, args=(group["id"],))
        with st.expander("其他市场与工具", expanded=GROUPS[owner].get("secondary", False)):
            for group in WORKFLOWS:
                if group.get("secondary"):
                    st.button(group["label"], key="workflow_group_" + group["id"], width="stretch",
                              type="primary" if owner == group["id"] else "tertiary",
                              on_click=select_group, args=(group["id"],))
    return page


def _select_view(widget_key, fallback):
    import streamlit as st
    select_destination(st.session_state.get(widget_key) or fallback)


def render_context_navigation(page):
    import streamlit as st
    key = current_key(page)
    owner = navigation_owner(page, key)
    group = GROUPS[owner]
    with st.container(key="workflow_context"):
        left, right = st.columns([1, 5], vertical_alignment="center")
        with left:
            st.button("← 返回", disabled=not st.session_state.get("workflow_history"),
                      key="workflow_back", on_click=go_back, width="stretch")
        with right:
            st.markdown(f"**{group['label']}** · {group['hint']}")
        if len(NAV_CLUSTERS[owner]) > 1:
            widget_key = "workflow_view_" + owner + "_" + key
            st.segmented_control("当前任务视图", options=NAV_CLUSTERS[owner], default=key,
                                 format_func=lambda value: ITEMS[value]["label"], key=widget_key,
                                 on_change=_select_view, args=(widget_key, key), label_visibility="collapsed")


def research_route():
    import streamlit as st
    return {"tab": st.session_state.get("research_tab", "sentiment"),
            "date": st.session_state.get("research_date", "latest"),
            "command": st.session_state.get("research_command", 0)}
