"""Minimal DeepSeek (OpenAI-compatible) tool-calling harness for Chilam Club.

Usage:
  1. Start Chilam Club v2 server locally:
       uvicorn api.app:app --host 127.0.0.1 --port 8000
  2. Set DEEPSEEK_API_KEY in environment (and optionally CHILAM_AGENT_API_KEY).
  3. Run:
       python docs/agent/deepseek_harness_example.py "帮我做一下最新盘后复盘，并检验 rps 池在上涨占比 >=45% 时的 T+3 表现"
"""
from __future__ import annotations

import json
import os
import sys
import requests

CHILAM_BASE = os.environ.get("CHILAM_BASE_URL", "http://127.0.0.1:8000").rstrip("/")
CHILAM_KEY = os.environ.get("CHILAM_AGENT_API_KEY", "").strip()
DEEPSEEK_BASE = os.environ.get("DEEPSEEK_API_BASE", "https://api.deepseek.com").rstrip("/")
DEEPSEEK_KEY = os.environ.get("DEEPSEEK_API_KEY", "").strip()
DEEPSEEK_MODEL = os.environ.get("DEEPSEEK_MODEL", "deepseek-chat")


def _chilam_headers() -> dict[str, str]:
    h = {"Content-Type": "application/json"}
    if CHILAM_KEY:
        h["Authorization"] = f"Bearer {CHILAM_KEY}"
    return h


def fetch_tools() -> list[dict]:
    resp = requests.get(f"{CHILAM_BASE}/api/agent/v1/tools.json", headers=_chilam_headers(), timeout=15)
    resp.raise_for_status()
    return resp.json()["openai_tools"]


def call_chilam_tool(name: str, args: dict) -> dict:
    resp = requests.post(
        f"{CHILAM_BASE}/api/agent/v1/call/{name}",
        headers=_chilam_headers(),
        json=args,
        timeout=30,
    )
    resp.raise_for_status()
    return resp.json()


def run_agent(user_prompt: str, max_steps: int = 8) -> str:
    if not DEEPSEEK_KEY:
        raise SystemExit("Please set DEEPSEEK_API_KEY environment variable first.")

    tools = fetch_tools()
    messages = [
        {
            "role": "system",
            "content": (
                "你是严谨的 A 股复盘与量化投研助理，已接入 Chilam Club 结构化工具站。"
                "规则：1) 先调 get_market_regime 定市场体制；2) 异动边界必须调 calc_abnormal_boundary 禁止心算；"
                "3) 汇报回测必须列出覆盖率、缺失样本与 worst_5 亏损案例；"
                "4) 正式结论必须写清数据日期、触发条件、失效/反证条件、流动性或异动风险，最后用 get_methodology_and_lint(action='lint') 自检。"
            ),
        },
        {"role": "user", "content": user_prompt},
    ]

    for step in range(1, max_steps + 1):
        resp = requests.post(
            f"{DEEPSEEK_BASE}/chat/completions",
            headers={"Authorization": f"Bearer {DEEPSEEK_KEY}", "Content-Type": "application/json"},
            json={"model": DEEPSEEK_MODEL, "messages": messages, "tools": tools, "temperature": 0.2},
            timeout=90,
        )
        resp.raise_for_status()
        msg = resp.json()["choices"][0]["message"]
        messages.append(msg)

        tool_calls = msg.get("tool_calls") or []
        if not tool_calls:
            return str(msg.get("content") or "")

        for tc in tool_calls:
            fn_name = tc["function"]["name"]
            fn_args = json.loads(tc["function"].get("arguments") or "{}")
            print(f"[step {step}] -> {fn_name}({json.dumps(fn_args, ensure_ascii=False)})", file=sys.stderr)
            try:
                result = call_chilam_tool(fn_name, fn_args)
            except Exception as exc:
                result = {"ok": False, "error": str(exc)}
            messages.append({
                "role": "tool",
                "tool_call_id": tc["id"],
                "content": json.dumps(result, ensure_ascii=False),
            })

    return "Reached max tool steps without final response."


if __name__ == "__main__":
    query = " ".join(sys.argv[1:]).strip() or "帮我总结当前市场体制与四维接力温度，并给出今日主线与异动边界观察。"
    print(run_agent(query))
