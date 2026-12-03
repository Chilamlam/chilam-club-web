"""Back up published public data to a dedicated branch, independently of serving."""
from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from server_batch import ROOT, exclusive_lock, read_json, write_json
from update_schedule import beijing_now

BRANCH = "server-data-backup"
REMOTE = "git@github.com:Chilamlam/chilam-club-web.git"


def command(repo, *args, check=True):
    return subprocess.run(["git", "-C", str(repo), *args], check=check,
                          text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          timeout=90)


def backup(root=ROOT):
    pending = read_json(root / "state/backup-pending.json")
    if not pending:
        print("No published snapshot is waiting for backup")
        return 0
    # Hold the batch lock while copying to prevent pruning the selected snapshot.
    # GitHub IO happens after the copy and never holds up local publication.
    repo = root / "backup/repository"
    repo.mkdir(parents=True, exist_ok=True)
    if not (repo / ".git").exists():
        command(repo, "init", "-b", BRANCH)
        command(repo, "remote", "add", "origin", REMOTE)
        command(repo, "config", "user.name", "Chilam server backup")
        command(repo, "config", "user.email", "server-backup@users.noreply.github.com")
    if command(repo, "rev-parse", "--verify", "HEAD", check=False).returncode:
        # A failed push leaves a local commit to retry; never reset it silently.
        refs = command(repo, "ls-remote", "--heads", "origin", "refs/heads/" + BRANCH)
        if refs.stdout.strip():
            command(repo, "fetch", "--depth=1", "origin", "refs/heads/" + BRANCH)
            command(repo, "reset", "--hard", "FETCH_HEAD")
    with exclusive_lock(root / "batch/runner.lock"):
        snapshot = (root / "data/current").resolve(strict=True)
        pending = read_json(root / "state/backup-pending.json")
        copied_run = (pending or {}).get("run_id")
        data = repo / "data"
        if data.exists():
            shutil.rmtree(data)
        shutil.copytree(snapshot, data)
        # This ledger already uses HMAC target identifiers, preserving the
        # original public backup format without publishing UID/email values.
        ledger = root / "state/push_ledger.json"
        if ledger.exists():
            payload = read_json(ledger)
            for record in payload.values():
                for key in (record.get("delivered") or {}):
                    if not (key.startswith("t_") or key == "__wecom__"):
                        raise ValueError("Delivery ledger contains a non-anonymized target")
            shutil.copyfile(ledger, data / "digest/push_ledger.json")
    if any(p.is_symlink() for p in data.rglob("*")):
        raise ValueError("Snapshot contains a symbolic link")
    if any(p.name in {"secrets.toml", ".env", "chilam.db"} for p in data.rglob("*")):
        raise ValueError("Snapshot contains a private file")
    command(repo, "add", "-A", "--", "data")
    if command(repo, "diff", "--cached", "--quiet", check=False).returncode:
        command(repo, "commit", "-m", "Seoul published data " + str(copied_run) + " [skip ci]")
    command(repo, "push", "origin", "HEAD:refs/heads/" + BRANCH)
    commit = command(repo, "rev-parse", "HEAD").stdout.strip()
    write_json(root / "state/backup.json", {"status": "complete", "commit": commit,
               "run_id": copied_run, "finished_at": beijing_now().isoformat()})
    with exclusive_lock(root / "batch/runner.lock"):
        if read_json(root / "state/backup-pending.json") == pending:
            (root / "state/backup-pending.json").unlink(missing_ok=True)
    print(json.dumps({"backup": "complete", "branch": BRANCH, "commit": commit}))
    return 0


def main():
    try:
        with exclusive_lock(ROOT / "backup/backup.lock"):
            return backup()
    except BlockingIOError:
        print("Batch or backup active; retry at next timer tick")
        return 0
    except Exception as exc:
        write_json(ROOT / "state/backup.json", {"status": "failed", "error": type(exc).__name__,
                   "checked_at": beijing_now().isoformat()})
        print("Backup failed; local data continues serving:", type(exc).__name__)
        return 1


if __name__ == "__main__":
    sys.exit(main())
