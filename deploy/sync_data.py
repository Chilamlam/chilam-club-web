"""Publish a complete GitHub data snapshot without exposing a partial download."""
from __future__ import annotations

import fcntl
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile

ROOT = Path("/var/lib/chilam/data")
REPOSITORY = "https://github.com/Chilamlam/chilam-club-web.git"


def git(repo, *args):
    return subprocess.check_output(["git", "-C", str(repo), *args], text=True, timeout=120).strip()


def validate(folder):
    for name in ("trading_calendar.json", "strong_stocks.csv", "strong_etfs.csv", "market_sentiment.csv"):
        if not (folder / name).is_file() or (folder / name).stat().st_size == 0:
            raise ValueError(f"Published data is missing {name}")
    for path in folder.rglob("*.json"):
        with path.open(encoding="utf-8") as source:
            json.load(source)


def sync():
    ROOT.mkdir(parents=True, exist_ok=True)
    with (ROOT / "sync.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        repo = ROOT / "upstream.git"
        if not repo.exists():
            subprocess.run(["git", "init", "--bare", str(repo)], check=True, capture_output=True)
            git(repo, "remote", "add", "origin", REPOSITORY)
        git(repo, "fetch", "--depth=1", "origin", "main")
        commit = git(repo, "rev-parse", "FETCH_HEAD")
        tree = git(repo, "rev-parse", "FETCH_HEAD:data")
        snapshots = ROOT / "snapshots"
        snapshots.mkdir(exist_ok=True)
        target = snapshots / tree
        current = ROOT / "current"
        if current.is_symlink() and current.resolve() == target:
            print(f"Published data is current ({commit[:12]})")
            return
        previous = current.resolve() if current.is_symlink() else None
        if not target.exists():
            with tempfile.TemporaryDirectory(prefix="incoming-", dir=ROOT) as incoming:
                archive = Path(incoming) / "data.tar"
                with archive.open("wb") as output:
                    subprocess.run(["git", "-C", str(repo), "archive", "FETCH_HEAD", "data"],
                                   stdout=output, check=True, timeout=120)
                with tarfile.open(archive) as contents:
                    if any(member.issym() or member.islnk() for member in contents.getmembers()):
                        raise ValueError("Data archive contains a link")
                    contents.extractall(incoming, filter="data")
                extracted = Path(incoming) / "data"
                validate(extracted)
                (extracted / ".publication.json").write_text(
                    json.dumps({"commit": commit, "data_tree": tree}), encoding="utf-8")
                extracted.rename(target)
        temporary = ROOT / "next"
        temporary.unlink(missing_ok=True)
        temporary.symlink_to(target, target_is_directory=True)
        os.replace(temporary, current)
        # Retain the preceding complete snapshot for rollback.
        for old in snapshots.iterdir():
            if old not in (target, previous) and old.is_dir() and not old.is_symlink():
                shutil.rmtree(old)
        print(f"Published market data from {commit[:12]}")


if __name__ == "__main__":
    sync()
