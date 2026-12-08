"""Bounded, server-side model transport for a structured daily review."""
from __future__ import annotations

from dataclasses import dataclass, field
import json
import os
import re
import time

import requests


@dataclass(frozen=True)
class ModelConfig:
    provider: str
    model: str
    endpoint: str
    key: str = field(repr=False)
    reasoning_effort: str = "medium"


@dataclass(frozen=True)
class ModelReply:
    payload: dict
    model: str
    usage: dict
    seconds: float


class ModelError(Exception):
    """Only fixed categories may reach logs; no response bodies or credentials."""
    def __init__(self, category, *, exit_code=2, http_status=None):
        self.category = category
        self.exit_code = exit_code
        self.http_status = http_status
        super().__init__(category)


def model_config(env=None):
    env = os.environ if env is None else env
    provider = (env.get("REVIEW_AI_PROVIDER") or "deepseek").strip().lower()
    if provider == "minimax":
        base = (env.get("MINIMAX_API_BASE") or "https://api.minimax.cn/v1").rstrip("/")
        if base not in {"https://api.minimax.cn/v1", "https://api.minimax.io/v1"}:
            raise ModelError("unsupported_endpoint", exit_code=78)
        model = env.get("MINIMAX_MODEL") or "MiniMax-M4"
        effort = env.get("MINIMAX_REASONING_EFFORT") or "medium"
        if model not in {"MiniMax-M4", "MiniMax-M3.1-Flash"} or effort not in {"low", "medium", "high", "xhigh", "max"}:
            raise ModelError("unsupported_model_configuration", exit_code=78)
        key = env.get("MINIMAX_API_KEY") or ""
        config = ModelConfig(provider, model, base + "/chat/completions", key, effort)
    elif provider == "deepseek":
        config = ModelConfig(provider, env.get("DEEPSEEK_MODEL") or "deepseek-chat",
                             "https://api.deepseek.com/chat/completions", env.get("DEEPSEEK_API_KEY") or "")
    else:
        raise ModelError("unsupported_provider", exit_code=78)
    if not config.key.strip():
        raise ModelError("missing_api_key", exit_code=78)
    return config


def request_payload(prompt, config):
    payload = {
        "model": config.model,
        "messages": [
            {"role": "system", "content": "你是严谨的中立A股复盘记录助手，只输出合法 JSON。"},
            {"role": "user", "content": prompt},
        ],
        "response_format": {"type": "json_object"},
    }
    if config.provider == "minimax":
        # M4 always thinks; its default is max. Bound the work explicitly and
        # budget for both thinking and the final JSON, whose validation follows.
        payload.update(reasoning_effort=config.reasoning_effort, max_completion_tokens=12288)
    else:
        payload.update(temperature=0.1, max_tokens=3000)
    return payload


def call_review_model(prompt, config):
    """One request, no provider fallback; the batch runner owns bounded retries."""
    begin = time.monotonic()
    try:
        response = requests.post(
            config.endpoint,
            headers={"Authorization": "Bearer " + config.key, "Content-Type": "application/json"},
            json=request_payload(prompt, config), timeout=(10, 180), allow_redirects=False,
        )
    except requests.RequestException:
        raise ModelError("connection_failed") from None
    if response.status_code != 200:
        status = response.status_code
        category = {401: "authentication_failed", 403: "permission_denied", 402: "billing_unavailable",
                    429: "usage_or_rate_limit"}.get(status, "upstream_http_error")
        code = 75 if status == 429 else 78 if status in {400, 401, 402, 403, 404} else 2
        raise ModelError(category, exit_code=code, http_status=status)
    try:
        body = response.json()
        if not isinstance(body, dict):
            raise ValueError()
        provider_code = (body.get("base_resp") or {}).get("status_code", 0)
        if provider_code:
            raise ModelError("provider_rejected", exit_code=75 if provider_code in {1002, 2056} else 78)
        choice = body["choices"][0]
        if choice.get("finish_reason") != "stop":
            raise ModelError("incomplete_generation")
        text = choice["message"].get("content")
        if not isinstance(text, str) or not text.strip():
            raise ModelError("empty_answer")
        # Accept only an optional outer JSON fence. Never parse reasoning_content
        # or guess a JSON substring from a truncated or explanatory response.
        match = re.fullmatch(r"\s*```(?:json)?\s*\n(.*?)\n```\s*", text, re.S)
        answer = json.loads(match.group(1) if match else text)
        if not isinstance(answer, dict) or not isinstance(answer.get("answers"), dict):
            raise ModelError("invalid_answer_object")
        actual_model = body.get("model") or config.model
        if actual_model != config.model:
            raise ModelError("unexpected_model")
        raw_usage = body.get("usage") or {}
        usage = {k: raw_usage[k] for k in ("prompt_tokens", "completion_tokens", "total_tokens")
                 if isinstance(raw_usage.get(k), int) and raw_usage[k] >= 0}
        return ModelReply(answer, actual_model, usage, round(time.monotonic() - begin, 3))
    except (ValueError, KeyError, IndexError, TypeError, AttributeError):
        raise ModelError("invalid_model_response") from None
