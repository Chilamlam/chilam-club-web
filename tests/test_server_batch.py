import datetime as dt
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from deploy import server_batch as batch
import daily_digest as digest


def seed_data(folder, date="20261202"):
    folder.mkdir(parents=True, exist_ok=True)
    for path, spec in {**batch.CORE, **batch.EXTRA_CORE}.values():
        path = folder / path
        path.parent.mkdir(parents=True, exist_ok=True)
        kind, key = spec.split(":", 1)
        if kind == "json":
            path.write_text(json.dumps({key: date}), encoding="utf-8")
        else:
            path.write_text(key + "\n" + date + "\n", encoding="utf-8")
    batch.write_json(folder / "trading_calendar.json", {
        "start_date": "20260101", "end_date": "20261231",
        "open_dates": ["20261130", "20261201", "20261202", "20261203", "20261204"],
    })


class BatchValidationTests(unittest.TestCase):
    def test_expected_date_respects_exchange_holidays_and_cutoff(self):
        with tempfile.TemporaryDirectory() as temp:
            seed_data(Path(temp))
            self.assertEqual(batch.expected_date(temp, dt.datetime(2026, 12, 3, 11)), "20261202")
            self.assertEqual(batch.expected_date(temp, dt.datetime(2026, 12, 3, 19)), "20261203")
            self.assertEqual(batch.expected_date(temp, dt.datetime(2026, 12, 6, 19)), "20261204")
            with self.assertRaises(ValueError):
                batch.expected_date(temp, dt.datetime(2027, 1, 1, 19))

    def test_missing_stale_future_and_corrupt_artifacts_block(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            seed_data(root)
            self.assertEqual(batch.validate_data(root, "20261202"), {})
            (root / "strong_etfs.csv").unlink()
            (root / "strong_stocks.csv").write_text("更新日期\n20261201\n", encoding="utf-8")
            (root / "digest/latest.json").write_text('{"date":"20261203"}')
            (root / "broken.json").write_text('{')
            errors = batch.validate_data(root, "20261202")
            self.assertTrue({"etf", "rps", "digest", "broken.json"}.issubset(errors))

    def test_repair_recomputes_downstream_steps(self):
        selected = batch.repair_steps({"market_monitor": {"code": 2}, "etf": {"code": 0}}, {})
        self.assertTrue({"market_monitor", "sentiment", "scorecard", "evening_plan", "digest"} <= selected)
        self.assertNotIn("etf", selected)

    def test_interrupted_run_resumes_unstarted_steps(self):
        selected = batch.repair_steps({"calendar": {"code": 0}}, {}, interrupted=True)
        self.assertIn("rps", selected)
        self.assertIn("theme_relay", selected)
        self.assertNotIn("calendar", selected)
        self.assertFalse(set(batch.POST_STEPS) & selected)

    def test_expired_calendar_is_refreshed_before_target_date_is_chosen(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            seed_data(root / "data")
            source = root / "source"
            source.mkdir()
            def refresh(step, work, env, logs):
                batch.write_json(work / "data/trading_calendar.json", {
                    "start_date": "20260101", "end_date": "20271231",
                    "open_dates": ["20261231", "20270104"]})
                return {"code": 0}
            with patch.object(batch, "run_step", side_effect=refresh):
                date, path = batch.resolve_date(root / "data", root, source, {},
                                               dt.datetime(2027, 1, 4, 11), "bootstrap")
            self.assertEqual(date, "20261231")
            self.assertTrue(path.is_file())
            self.assertEqual(batch.read_json(root / "data/trading_calendar.json")["end_date"], "20261231")

    def test_check_dry_run_records_calendar_failure_without_alerting(self):
        with tempfile.TemporaryDirectory() as temp, patch("admin_notify.send_serverchan") as send:
            root = Path(temp)
            result = batch.check(root, root / "missing-secrets.json", notify=False)
            self.assertEqual(result, 2)
            self.assertIn("calendar", batch.read_json(root / "state/health.json")["errors"])
            send.assert_not_called()

    def test_migrated_watchdog_cannot_dispatch_even_when_forced(self):
        import tools_gh_watchdog as wd
        with patch.object(wd, "migrated_to_server", return_value=True), \
             patch.object(wd, "dispatch") as dispatch, patch.object(wd, "fetch_remote") as fetch:
            self.assertEqual(wd.main(["--force"]), 1)
        dispatch.assert_not_called()
        fetch.assert_not_called()

    def test_environment_excludes_debug_recipients(self):
        with patch.dict(os.environ, {"WXPUSHER_TEST_UID": "test", "DIGEST_TEST_TO": "test", "ALL_SECRETS": "{}"}):
            env = batch.environment({"TUSHARE_TOKEN": "test"}, Path("/state"), dry_run=True, expected="20261202")
        self.assertEqual(env["DIGEST_DRY_RUN"], "1")
        self.assertFalse({"WXPUSHER_TEST_UID", "DIGEST_TEST_TO", "ALL_SECRETS"} & env.keys())

    def test_delivery_cannot_wake_users_after_a_late_batch(self):
        self.assertTrue(batch.delivery_allowed("20261203", dt.datetime(2026, 12, 3, 19)))
        self.assertFalse(batch.delivery_allowed("20261203", dt.datetime(2026, 12, 3, 23)))
        self.assertFalse(batch.delivery_allowed("20261203", dt.datetime(2026, 12, 4, 0, 30)))

    @unittest.skipIf(os.name == "nt", "Production publication uses Linux symlinks")
    def test_failed_validation_retains_old_snapshot_and_valid_swap_has_rollback(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            old = root / "data/snapshots/old"
            seed_data(old)
            (root / "data/current").symlink_to(old, target_is_directory=True)
            incoming = root / "incoming"
            seed_data(incoming, "20261203")
            with self.assertRaises(ValueError):
                batch.publish(incoming, root, "bad", "20261202", {})
            self.assertEqual((root / "data/current").resolve(), old)
            batch.publish(incoming, root, "good", "20261203", {})
            self.assertEqual((root / "data/previous").resolve(), old)
            self.assertEqual(batch.validate_data(root / "data/current", "20261203"), {})
            self.assertTrue((root / "state/backup-pending.json").is_file())

    @unittest.skipIf(os.name == "nt", "Production publication uses Linux symlinks")
    def test_dry_run_never_publishes_or_runs_account_jobs(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            seed_data(root / "data/seed")
            (root / "data/current").symlink_to(root / "data/seed", target_is_directory=True)
            source = root / "source"
            source.mkdir()
            secrets = root / "secrets.json"
            batch.write_json(secrets, {"TUSHARE_TOKEN": "test", "SUPABASE_KEY": "test", "WXPUSHER_APP_TOKEN": "test"})
            seen = []
            def run(step, work, env, logs, **kwargs):
                seen.append(step["key"])
                self.assertEqual(env["DIGEST_DRY_RUN"], "1")
                self.assertNotIn("SUPABASE_KEY", env)
                self.assertNotIn("WXPUSHER_APP_TOKEN", env)
                return {"code": 0}
            with patch.object(batch, "run_step", side_effect=run), patch.object(batch, "publish") as publish:
                result = batch.execute("daily", root=root, source=source, secrets_path=secrets,
                                       dry_run=True, now=dt.datetime(2026, 12, 3, 11))
            self.assertEqual(result, 0)
            publish.assert_not_called()
            self.assertFalse(set(batch.POST_STEPS) & set(seen))
            self.assertFalse((root / "state/batch.json").exists())

    @unittest.skipIf(os.name == "nt", "Production locking uses flock")
    def test_second_runner_cannot_acquire_active_lock(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "runner.lock"
            with batch.exclusive_lock(path):
                with self.assertRaises(BlockingIOError), batch.exclusive_lock(path):
                    pass

    @unittest.skipIf(os.name == "nt", "Production publication uses Linux symlinks")
    def test_data_only_repair_publishes_without_account_jobs_or_customer_delivery(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)
            seed_data(root/'data/seed', '20261203')
            (root/'data/current').symlink_to(root/'data/seed', target_is_directory=True)
            source=root/'source';source.mkdir()
            secrets=root/'secrets.json'
            batch.write_json(secrets, {'TUSHARE_TOKEN':'fixture','SUPABASE_KEY':'private','WXPUSHER_APP_TOKEN':'private'})
            seen=[]
            def run(step, work, env, logs, **kwargs):
                seen.append(step['key'])
                if step['key'] not in batch.POST_STEPS and step['key']!='digest_delivery':
                    self.assertEqual(env['DIGEST_DRY_RUN'],'1')
                    if data_only:
                        self.assertNotIn('SUPABASE_KEY',env)
                        self.assertNotIn('WXPUSHER_APP_TOKEN',env)
                return {'code':0}
            with patch.object(batch,'run_step',side_effect=run):
                data_only=True
                result=batch.execute('repair',root=root,source=source,secrets_path=secrets,
                                     data_only=True,now=dt.datetime(2026,12,3,19))
                self.assertEqual(result,0)
                state=batch.read_json(root/'state/batch.json')
                self.assertTrue(state['published'])
                self.assertTrue(state['data_only'])
                self.assertFalse((set(batch.POST_STEPS)|{'digest_delivery'}) & set(seen))
                self.assertEqual(state['post'],{})
                # A subsequent normal repair must still execute its deferred account jobs.
                seen.clear();data_only=False
                with patch.object(batch,'delivery_allowed',return_value=False):
                    self.assertEqual(batch.execute('repair',root=root,source=source,secrets_path=secrets,
                                                   now=dt.datetime(2026,12,3,19)),0)
                self.assertTrue(set(batch.POST_STEPS) <= set(seen))

    @unittest.skipIf(os.name == "nt", "Production publication uses Linux symlinks")
    def test_repair_keeps_newer_morning_publication(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);seed_data(root/'data/seed','20261203')
            (root/'data/current').symlink_to(root/'data/seed',target_is_directory=True)
            source=root/'source';source.mkdir();secrets=root/'secrets.json'
            batch.write_json(secrets,{})
            previous_work=root/'batch/runs/old';(previous_work/'data').mkdir(parents=True)
            batch.write_json(root/'state/batch.json',dict(date='20261203',published=True,status='degraded',workspace=str(previous_work),steps={'etf_flows': {'code': 2}},post={}))
            (root/'data/seed/morning-marker.json').write_text('{"new":true}')
            seen=[]
            def run(step,work,env,logs,**kwargs):
                seen.append(step['key']);self.assertTrue((work/'data/morning-marker.json').exists())
                return dict(code=0)
            with patch.object(batch,'run_step',side_effect=run):
                batch.execute('repair',root=root,source=source,secrets_path=secrets,data_only=True,now=dt.datetime(2026,12,3,19))
            self.assertTrue(seen)
            self.assertIn('etf_flows', seen)
            self.assertTrue((root/'data/current/morning-marker.json').exists())


class DeliveryDurabilityTests(unittest.TestCase):
    def test_success_checkpoint_survives_next_channel_failure(self):
        with tempfile.TemporaryDirectory() as temp, \
             patch.object(digest, "LEDGER_PATH", str(Path(temp) / "private/ledger.json")), \
             patch.dict(os.environ, {"CHILAM_SERVER_BATCH": "1", "CHILAM_DIGEST_DATE": "20261202",
                                     "DIGEST_LEDGER_SALT": "test-only-key"}):
            digest.save_ledger({})
            digest.checkpoint_delivery([("uid_example", "content-hash")])
            ledger = digest.load_ledger()
            self.assertEqual(digest.ledger_seen(digest.ledger_delivered(ledger, "20261202"), "uid_example"), "content-hash")
            self.assertNotIn("uid_example", Path(digest.LEDGER_PATH).read_text())

    def test_missing_production_ledger_cannot_reset_delivery_history(self):
        with tempfile.TemporaryDirectory() as temp, \
             patch.object(digest, "LEDGER_PATH", str(Path(temp) / "missing.json")), \
             patch.dict(os.environ, {"CHILAM_SERVER_BATCH": "1", "CHILAM_DIGEST_DATE": "20261202",
                                     "DIGEST_LEDGER_SALT": "test-only-key"}):
            with self.assertRaises(RuntimeError):
                digest.checkpoint_delivery([("uid_example", "hash")])
            self.assertFalse(Path(digest.LEDGER_PATH).exists())

    def test_corrupt_ledger_blocks_checkpoint_instead_of_erasing_history(self):
        with tempfile.TemporaryDirectory() as temp, \
             patch.object(digest, "LEDGER_PATH", str(Path(temp) / "ledger.json")), \
             patch.dict(os.environ, {"CHILAM_SERVER_BATCH": "1", "CHILAM_DIGEST_DATE": "20261202",
                                     "DIGEST_LEDGER_SALT": "test-only-key"}):
            Path(digest.LEDGER_PATH).write_text("broken")
            with self.assertRaises(RuntimeError):
                digest.checkpoint_delivery([("uid_example", "hash")])
            self.assertEqual(Path(digest.LEDGER_PATH).read_text(), "broken")


if __name__ == "__main__":
    unittest.main()
