"""Versioned, structured LLM prompt templates for Chilam Club v2 AI Mining.

Keep prompts cleanly separated from transport and UI so trading methodology
can evolve independently (news_v1 -> news_v2, stock_v1 -> stock_v2).
"""
from __future__ import annotations

import json

NEWS_PROMPT_VERSION = "news_v1"
STOCK_PROMPT_VERSION = "stock_v1"
STOCK_NEWS_DIFFUSION_VERSION = "stock_news_v1"


def build_news_mining_prompt(
    *,
    title: str,
    content: str,
    publish_time: str,
    sw_industries: list[str],
    hot_concepts: list[str],
    hot_themes: list[str],
) -> tuple[str, str]:
    """Return (system_prompt, user_prompt) for structured catalyst-to-market extraction."""
    system = (
        "你是 Chilam Club 的专业 A 股题材催化与盘面归因研究助手。"
        "你必须严格基于事实与产业链逻辑输出合法 JSON，不预测涨跌、不给买卖指令、绝不编造股票代码。"
        "所有行业名必须优先从给定的申万二级行业词表中精确挑选。"
    )
    user = f"""请对以下财经快讯/公告进行结构化题材催化挖掘，并映射到给定的 A 股站内行业与概念词表，方便后续与真实盘面热力图和强势股池联动验证“价格是否已经领先于消息”。

【消息内容】
发布时间：{publish_time or "最新"}
标题：{title}
正文/补充：{content or title}

【站内可选申万二级行业词表（请尽量从中精确选择 1-4 个最相关行业名）】
{", ".join(sw_industries[:130])}

【当前站内活跃概念与涨停题材参考】
近10日强势概念：{", ".join(hot_concepts[:25])}
近期涨停热点题材：{", ".join(hot_themes[:20])}

请严格只输出如下结构的 JSON 对象（不要输出任何额外解释或 Markdown）：
{{
  "catalyst_grade": "S级新主线潜质 | A级强催化 | B级常规脉冲 | C级弱影响/噪音（四选一）",
  "grade_reason": "一句话解释为什么给这个催化评级（含事件量级/边际变化/持续性）",
  "direction": "利好 | 利空 | 中性分化（三选一）",
  "core_logic": "2-3句话讲清楚核心产业链传导逻辑，语言克制专业、散户易懂",
  "value_chain": [
    {{"stage": "上游/中游/下游/核心受益环节", "desc": "受益或受损逻辑（不超过30字）", "keywords": ["关键词1", "关键词2"]}}
  ],
  "sw_industries": ["必须从上面申万二级行业词表精确挑选1-4个"],
  "concepts": ["1-5个对应A股概念/题材名称，优先复用上方活跃概念名"],
  "etf_keywords": ["1-3个用于匹配场内ETF的简短中文关键词，如 半导体、军工、消费、芯片、人工智能"],
  "stock_keywords": ["2-6个用于检索相关A股个股/涨停归因/行业的精准中文关键词，如 SSD、存储、量子、光刻机"],
  "falsification": ["1-2条具体的证伪条件或防兑现风险（如若次日高开低走缩量/订单未落地等）"],
  "watch_focus": "一句话说明盘中或次日竞价最值得核对的盘面信号"
}}"""
    return system, user


def build_stock_diffusion_prompt(
    *,
    stock_context: dict,
    peers: list[dict],
) -> tuple[str, str]:
    """Return (system_prompt, user_prompt) for grounded leader & diffusion analysis."""
    system = (
        "你是 Chilam Club 的专业 A 股龙头地位与题材扩散研究助手。"
        "你只能依据提供的真实行情、技术结构、策略命中与同题材标的进行分析，输出严格合法 JSON。"
        "绝不编造未提供的价格或代码，不提供买卖点或收益承诺。"
    )
    user = f"""请基于以下站内真实盘面数据，对目标个股进行结构化的「地位定位 + 价格结构拆解 + 同逻辑扩散/补涨线索」分析：

【目标标的真实数据】
{json.dumps(stock_context, ensure_ascii=False, indent=2)}

【同题材/同行业站内真实活跃标的（可用于扩散/补涨对照，切勿编造列表外代码）】
{json.dumps(peers[:12], ensure_ascii=False, indent=2)}

请严格只输出如下结构的 JSON 对象（不要输出任何额外解释或 Markdown）：
{{
  "role_tag": "核心高标/辨识度 | 趋势中军 | 同题材补涨/扩散 | 低位潜伏观察 | 高位分歧/跟风（五选一）",
  "role_reason": "结合连板高度/RPS/成交额/市值，用1-2句话说明其当前生态位",
  "price_structure": "结合实时涨跌、缠论中枢/帝纳波利参考位，客观描述当前所处位置（不给买卖建议）",
  "diffusion_clues": [
    {{"angle": "扩散维度（如同题材低位补涨 / 产业链上下游 / ETF替代）", "logic": "简明扩散逻辑", "peer_names": ["仅引用上方提供的真实标的名称"]}}
  ],
  "key_levels": {{
    "support": "下方关键参考位及理由",
    "resistance": "上方关键参考位及理由",
    "invalidation": "结构走弱或逻辑证伪观察条件"
  }},
  "risks": ["2-3条具体可见风险，如高位断板/炸板/高换手分歧/估值偏高等"],
  "next_check": "下一交易日或盘中最核心的观察锚点"
}}"""
    return system, user


def build_stock_news_diffusion_prompt(
    *,
    stock_code: str,
    stock_name: str,
    industry: str,
    themes_hint: str,
    title: str,
    content: str,
    publish_time: str,
    related_clips: list[str],
    sw_industries: list[str],
    hot_concepts: list[str],
    hot_themes: list[str],
) -> tuple[str, str]:
    """Return (system_prompt, user_prompt) for deep stock-event news diffusion (domestic + overseas)."""
    system = (
        "你是 Chilam Club 的专业 A 股题材新闻深度研究与全球映射扩散助手。"
        "你必须严格基于事实、政策背景与产业链逻辑输出合法 JSON，不预测涨跌、不给买卖指令、绝不编造 A 股股票代码。"
        "所有 A 股申万二级行业必须优先从给定词表中精确挑选；海外对标可列举真实知名美股/港股/日韩龙头公司及产业先例。"
    )
    clips_block = "\n".join(f"- {c}" for c in related_clips[:6]) if related_clips else "（暂无额外站内快讯补充）"
    user = f"""请围绕目标个股与触发新闻/政策事件，进行【事件深度拆解 + 国内发酵发散 + 国内外映射对照】结构化研究，方便投资者复盘挖掘题材扩散机会。

【目标个股】
名称：{stock_name}（{stock_code}）
所属行业：{industry or "未知"}
近期站内题材/连板线索：{themes_hint or "无"}

【触发新闻 / 发酵事件】
发布时间：{publish_time or "最新"}
事件标题：{title}
事件补充：{content or title}

【站内近 7 日相关快讯语料补充】
{clips_block}

【站内可选申万二级行业词表（请尽量从中精确选择 1-4 个最相关行业名）】
{", ".join(sw_industries[:130])}

【当前站内活跃概念与涨停题材参考】
近10日强势概念：{", ".join(hot_concepts[:25])}
近期涨停热点题材：{", ".join(hot_themes[:20])}

请严格只输出如下结构的 JSON 对象（不要输出任何额外解释或 Markdown）：
{{
  "catalyst_grade": "S级新主线潜质 | A级强催化 | B级常规脉冲 | C级弱影响/噪音（四选一）",
  "grade_reason": "一句话说明催化级别依据（事件量级/边际变化/持续性）",
  "direction": "利好 | 利空 | 中性分化（三选一）",
  "event_deep_dive": "3-4句话拆解该新闻/政策的具体内容、落地背景、核心边际变化及关键时间节点",
  "stock_connection": "2句话讲清楚为什么发酵首先落到「{stock_name}」（业务卡位/区域属性/市场辨识度）",
  "core_logic": "2句话总结核心产业链与题材传导主线",
  "domestic_diffusion": [
    {{"tier": "一阶核心受益 | 二阶同域/同赛道补涨 | 三阶产业链外溢", "angle": "扩散维度（如上海本地运营/车路云/智驾硬件/其他城市复制）", "logic": "具体发酵逻辑（不超过45字）", "keywords": ["关键词1", "关键词2"]}}
  ],
  "overseas_mapping": {{
    "overseas_benchmark": "对应海外政策/产业先例或最新进展（如欧美/日韩监管动态、商业化里程碑）",
    "overseas_leaders": [
      {{"name": "海外代表公司或龙头（如 Tesla / Waymo / Uber 等）", "market": "美股/港股/日股/非上市", "logic": "与本次国内事件的映射逻辑（不超过35字）"}}
    ],
    "transmission_note": "一句话总结国内外产业节奏差异与 A 股映射弹性锚点"
  }},
  "sw_industries": ["必须从上面申万二级行业词表精确挑选1-4个"],
  "concepts": ["1-5个对应A股概念/题材名称，优先复用上方活跃概念名"],
  "etf_keywords": ["1-3个用于匹配场内ETF的简短中文关键词"],
  "stock_keywords": ["3-8个用于检索相关A股个股/涨停归因/地区/产业链的精准中文关键词"],
  "falsification": ["1-2条具体证伪条件或防兑现风险"],
  "watch_focus": "一句话说明复盘与次日竞价最值得核对的发酵验证信号"
}}"""
    return system, user
