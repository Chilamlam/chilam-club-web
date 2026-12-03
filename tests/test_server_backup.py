import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from deploy import backup_data as backup


@unittest.skipIf(os.name == "nt", "Production backup uses Linux locks and symlinks")
class BackupTests(unittest.TestCase):
    def test_failed_push_retries_local_commit_and_preserves_new_pending_publication(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            remote = root / "offsite.git"
            subprocess.run(["git", "init", "--bare", str(remote)], check=True, capture_output=True)
            snapshot = root / "data/snapshots/test"
            (snapshot / "digest").mkdir(parents=True)
            (snapshot / "market.csv").write_text("date\n20261202\n")
            (root / "data/current").symlink_to(snapshot, target_is_directory=True)
            backup.write_json(root / "state/backup-pending.json", {"run_id": "first"})
            backup.write_json(root / "state/push_ledger.json", {})
            original = backup.command
            push_count = 0
            def command(repo, *args, **kwargs):
                nonlocal push_count
                if args[0] == "push":
                    push_count += 1
                    if push_count == 1:
                        raise subprocess.CalledProcessError(128, "git push")
                    if push_count == 2:
                        backup.write_json(root / "state/backup-pending.json", {"run_id": "new"})
                return original(repo, *args, **kwargs)
            with patch.object(backup, "REMOTE", str(remote)), patch.object(backup, "command", side_effect=command):
                with self.assertRaises(subprocess.CalledProcessError):
                    backup.backup(root)
                self.assertEqual((root / "data/current").resolve(), snapshot)
                self.assertTrue((root / "state/backup-pending.json").exists())
                self.assertEqual(backup.backup(root), 0)
                self.assertEqual(backup.read_json(root / "state/backup-pending.json"), {"run_id": "new"})
                self.assertEqual(backup.backup(root), 0)
                self.assertFalse((root / "state/backup-pending.json").exists())
            result = subprocess.run(["git", "--git-dir", str(remote), "show",
                                     "server-data-backup:data/market.csv"], capture_output=True, text=True, check=True)
            self.assertIn("20261202", result.stdout)


if __name__ == "__main__":
    unittest.main()
