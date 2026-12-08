"""Production retries must preserve completed work and surface partial failures."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import daily_review_ai as ai
import daily_review_score as score
import database
from review_template import TEMPLATE_VERSION


class ReviewRetryTests(unittest.TestCase):
    def test_ai_database_retry_reuses_validated_answer(self):
        with tempfile.TemporaryDirectory() as temp:
            cached = {"date": "20261202", "template_version": TEMPLATE_VERSION,
                      "answers": {"q03_emotion_cycle": {"choice": "退潮期", "basis": "test"}},
                      "plan_text": "test"}
            Path(temp, "20261202.json").write_text(json.dumps(cached), encoding="utf-8")
            with patch.dict(os.environ, {"CHILAM_SERVER_BATCH": "1"}), \
                 patch.object(ai, "OUT_DIR", temp), \
                 patch.object(ai, "_snapshot_trade_date", return_value="20261202"), \
                 patch.object(ai, "build_context", return_value={"derived": {}}), \
                 patch.object(ai, "validate_answer", return_value=(cached, [])), \
                 patch.object(ai, "call_review_model") as generate, \
                 patch.object(ai, "_upsert_to_supabase", side_effect=["unavailable", None]) as write:
                self.assertEqual(ai.main(), 2)
                self.assertEqual(ai.main(), 0)
                self.assertEqual(write.call_count, 2)
                generate.assert_not_called()

    def test_partial_scoring_retries_only_missing_questions_and_reports_failure(self):
        saved = {"q03_emotion_cycle"}
        writes = []
        fail_once = [True]
        def request(method, endpoint, **kwargs):
            self.assertTrue(kwargs.get("return_error"))
            if endpoint == "review_answers":
                return [{"trade_date": "2026-12-01", "user_id": "test-user", "answers": {}}], None
            if endpoint == "review_ai_answers":
                self.assertEqual(kwargs["params"]["trade_date"], "eq.2026-12-01")
                return [{"answers": {}}], None
            if method == "GET":
                return [{"question_id": q} for q in saved], None
            q = kwargs["json_data"]["question_id"]
            writes.append(q)
            if fail_once.pop() if fail_once else False:
                return None, "unavailable"
            saved.add(q)
            return [], None
        with patch.object(database, "_get_config", return_value=("test", "test")), \
             patch.object(database, "_supabase_request", side_effect=request), \
             patch.object(score, "_load_json", return_value={"date": "20261202"}), \
             patch.object(score, "get_checkable_ids", return_value=["q03_emotion_cycle", "q14_tomorrow_expect"]), \
             patch.object(score, "compute_actual", return_value={"q03_emotion_cycle": "退潮期", "q14_tomorrow_expect": "退潮期"}):
            self.assertEqual(score.main(), 2)
            self.assertEqual(score.main(), 0)
            self.assertEqual(score.main(), 0)
        self.assertEqual(writes, ["q14_tomorrow_expect", "q14_tomorrow_expect"])


if __name__ == "__main__":
    unittest.main()
