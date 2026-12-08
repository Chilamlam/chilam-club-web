import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import requests
import review_model as model
import daily_review_ai as review
from deploy import server_batch as batch
from review_template import DEFAULT_TEMPLATE


def minimax_config():
    return model.model_config({"REVIEW_AI_PROVIDER": "minimax", "MINIMAX_API_KEY": "fixture-secret"})


def envelope(content=None, finish="stop"):
    payload = {"answers": {}, "plan_text": "核对指标并记录结果"}
    return {"model": "MiniMax-M4", "choices": [{"finish_reason": finish, "message": {
        "reasoning_content": "private reasoning must never be returned",
        "content": json.dumps(payload) if content is None else content,
    }}], "usage": {"prompt_tokens": 100, "completion_tokens": 200, "total_tokens": 300,
                   "unexpected": "private-field"}}


class ReviewModelTests(unittest.TestCase):
    def test_minimax_uses_only_selected_key_and_bounded_reasoning(self):
        config = model.model_config({"REVIEW_AI_PROVIDER": "minimax", "MINIMAX_API_KEY": "fixture-secret",
                                     "DEEPSEEK_API_KEY": "must-not-be-used"})
        response = Mock(status_code=200)
        response.json.return_value = envelope()
        with patch.object(model.requests, "post", return_value=response) as post:
            reply = model.call_review_model("public-context", config)
        self.assertEqual(post.call_args.args[0], "https://api.minimax.cn/v1/chat/completions")
        args = post.call_args.kwargs
        self.assertEqual(args["headers"]["Authorization"], "Bearer fixture-secret")
        self.assertFalse(args["allow_redirects"])
        self.assertEqual(args["json"]["model"], "MiniMax-M4")
        self.assertEqual(args["json"]["reasoning_effort"], "medium")
        self.assertGreaterEqual(args["json"]["max_completion_tokens"], 8192)
        self.assertNotIn("temperature", args["json"])
        self.assertNotIn("thinking", args["json"])
        self.assertNotIn("private", repr(reply))
        self.assertNotIn("fixture-secret", repr(config))
        self.assertEqual(reply.usage, {"prompt_tokens": 100, "completion_tokens": 200, "total_tokens": 300})

    def test_explicit_minimax_never_falls_back_to_deepseek(self):
        with self.assertRaises(model.ModelError) as error:
            model.model_config({"REVIEW_AI_PROVIDER": "minimax", "DEEPSEEK_API_KEY": "fixture"})
        self.assertEqual(error.exception.exit_code, 78)
        self.assertEqual(error.exception.category, "missing_api_key")

    def test_invalid_configuration_never_contacts_another_host(self):
        for fields in ({"MINIMAX_API_BASE": "https://example.com/v1"},
                       {"MINIMAX_REASONING_EFFORT": "none"}, {"MINIMAX_MODEL": "unknown"}):
            with self.subTest(fields=fields), self.assertRaises(model.ModelError):
                model.model_config({"REVIEW_AI_PROVIDER": "minimax", "MINIMAX_API_KEY": "fixture", **fields})

    def test_existing_deepseek_configuration_remains_supported(self):
        config = model.model_config({"DEEPSEEK_API_KEY": "fixture"})
        self.assertEqual(config.provider, "deepseek")
        self.assertEqual(config.model, "deepseek-chat")
        payload = model.request_payload("context", config)
        self.assertEqual(payload["max_tokens"], 3000)
        self.assertNotIn("reasoning_effort", payload)

    def test_truncated_empty_and_nonobject_answers_are_rejected(self):
        cases = [envelope(finish="length"), envelope(content=""), envelope(content="[]"),
                 envelope(content='prefix {"answers":{}}'), envelope(content='{"answers":[]}')]
        for body in cases:
            with self.subTest(body=body), patch.object(model.requests, "post", return_value=Mock(status_code=200, json=lambda:body)):
                with self.assertRaises(model.ModelError):model.call_review_model("context", minimax_config())

    def test_json_fence_is_accepted_without_using_reasoning(self):
        body = envelope(content='```json\n{"answers":{},"plan_text":"test"}\n```')
        with patch.object(model.requests, "post", return_value=Mock(status_code=200, json=lambda:body)):
            self.assertEqual(model.call_review_model("context", minimax_config()).payload["plan_text"], "test")

    def test_provider_failure_never_echoes_response_or_exception(self):
        for status, expected in [(401, 78), (402, 78), (429, 75), (503, 2)]:
            response = Mock(status_code=status, text="fixture-secret and private context")
            with patch.object(model.requests, "post", return_value=response) as post, self.assertRaises(model.ModelError) as error:
                model.call_review_model("context", minimax_config())
            self.assertEqual(error.exception.exit_code, expected)
            self.assertNotIn("fixture-secret", str(error.exception))
            self.assertEqual(post.call_count, 1)
        with patch.object(model.requests, "post", side_effect=requests.ConnectionError("fixture-secret")), self.assertRaises(model.ModelError) as error:
            model.call_review_model("context", minimax_config())
        self.assertEqual(str(error.exception), "connection_failed")

    def test_http_200_provider_error_and_unexpected_model_are_rejected(self):
        for body in ({"base_resp": {"status_code": 2056}}, {**envelope(), "model": "wrong-model"}):
            with patch.object(model.requests, "post", return_value=Mock(status_code=200, json=lambda:body)):
                with self.assertRaises(model.ModelError):model.call_review_model("context", minimax_config())


class ReviewGenerationTests(unittest.TestCase):
    def test_ai_theme_options_match_the_daily_form_not_ten_day_leaders(self):
        import page_review
        import review_evidence
        day = "20261207"
        daily = [{"name": "当日领先", "pct_chg": 3.6}, {"name": "当日第二", "pct_chg": 2.1}]
        rolling = {"date": day, "top": [{"name": "十日领先", "pct_chg": -0.4}]}
        with patch.object(review, "_load_json", return_value=rolling), \
             patch.object(review, "daily_sector_rows", return_value=daily) as ai_rows, \
             patch.object(review_evidence, "daily_sector_rows", return_value=daily) as form_rows, \
             patch.object(review, "build_evidence", return_value={}):
            ctx = review.build_context(day)
            self.assertEqual([row["name"] for row in ctx["sector_top10"]], page_review._sector_options(day))
            self.assertEqual(ctx["sector_top10"][0]["pct"], 3.6)
            prompt = review.build_prompt(day, ctx)
            self.assertIn("当日领先", prompt)
            self.assertNotIn("十日领先", prompt)
            ai_rows.assert_called_once_with(day)
            form_rows.assert_called_once_with(day)

    def test_failed_model_never_publishes_answer(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {"CHILAM_SERVER_BATCH": "1"}), \
             patch.object(review, "OUT_DIR", temp), patch.object(review, "_snapshot_trade_date", return_value="20261207"), \
             patch.object(review, "build_context", return_value={"derived": {}}), \
             patch.object(review, "model_config", return_value=minimax_config()), \
             patch.object(review, "call_review_model", side_effect=model.ModelError("usage_or_rate_limit", exit_code=75)), \
             patch.object(review, "_upsert_to_supabase") as publish:
            self.assertEqual(review.main(), 75)
            self.assertEqual(list(Path(temp).iterdir()), [])
            publish.assert_not_called()

    def test_generation_archives_actual_model_and_usage(self):
        payload = {"answers": {"q03_emotion_cycle": {"choice": "退潮", "basis": "18只"}}, "plan_text": "核对指标"}
        reply = model.ModelReply(payload, "MiniMax-M4", {"total_tokens": 123}, 12.5)
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {"CHILAM_SERVER_BATCH": "1"}), \
             patch.object(review, "OUT_DIR", temp), patch.object(review, "_snapshot_trade_date", return_value="20261207"), \
             patch.object(review, "build_context", return_value={"derived": {}}), \
             patch.object(review, "model_config", return_value=minimax_config()), \
             patch.object(review, "call_review_model", return_value=reply), \
             patch.object(review, "validate_answer", return_value=(payload, [])), \
             patch.object(review, "_upsert_to_supabase", return_value=None) as publish:
            self.assertEqual(review.main(), 0)
            doc = json.loads(Path(temp, "20261207.json").read_text(encoding="utf-8"))
            self.assertEqual(doc["model"], "MiniMax-M4")
            self.assertEqual(doc["provider"], "minimax")
            self.assertEqual(doc["reasoning_effort"], "medium")
            self.assertEqual(doc["usage"], {"total_tokens": 123})
            self.assertFalse(Path(temp, "20261207.json.tmp").exists())
            self.assertEqual(publish.call_args.args[1], doc)

    def test_multiselect_formatting_does_not_discard_exact_valid_options(self):
        payload = {"answers": {}, "plan_text": "核对今日指标，记录次日观测结果"}
        for q in DEFAULT_TEMPLATE:
            if q["id"] not in review.AI_SKIP_IDS:
                payload["answers"][q["id"]] = {"choice": "无法判断", "basis": "缺数据"}
        q = next(q for q in DEFAULT_TEMPLATE if q["type"] == "multi")
        options = q["options"][:2]
        for choice in ("、".join(options), "，".join(options), ", ".join(options), options):
            payload["answers"][q["id"]]["choice"] = choice
            cleaned, problems = review.validate_answer(payload, {})
            self.assertEqual(cleaned["answers"][q["id"]]["choice"], ",".join(options))
            self.assertFalse(problems)
        payload["answers"][q["id"]]["choice"] = options + ["invented"]
        cleaned, problems = review.validate_answer(payload, {})
        self.assertNotIn(q["id"], cleaned["answers"])
        self.assertTrue(problems)

    def test_batch_defers_limits_but_retries_transient_errors(self):
        step = next(s for s in batch.STEPS if s["key"] == "review_ai")
        for codes, expected in [([75], 1), ([78], 1), ([2, 0], 2)]:
            with tempfile.TemporaryDirectory() as temp, patch.object(batch.subprocess, "Popen") as process, \
                 patch.object(batch.time, "sleep"):
                process.return_value.wait.side_effect = codes
                result = batch.run_step(step, Path(temp), {}, Path(temp))
                self.assertEqual(result["attempts"], expected)
                self.assertEqual(process.call_count, expected)


if __name__ == "__main__":unittest.main()
