"""Local production scheduler: staged data, explicit health, bounded retries.

GitHub is deliberately absent from the publication path. Run under the supplied
systemd units. Validation runs never publish, deliver, or modify account data.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, wait, FIRST_COMPLETED
from contextlib import contextmanager
import csv
import datetime as dt
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import threading
import time
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from data_freshness import norm_date
from run_daily import STEPS
from update_schedule import beijing_now

SOURCE = Path(__file__).resolve().parents[1]
ROOT = Path(os.environ.get("CHILAM_STATE_ROOT", "/var/lib/chilam"))
SECRETS = Path(os.environ.get("CHILAM_BATCH_SECRETS", "/etc/chilam/batch-secrets.json"))
POST_STEPS = ("expire_orders", "review_ai", "review_score")
CORE = {
    "rps": ("strong_stocks.csv", "csv:更新日期"),
    "etf": ("strong_etfs.csv", "csv:更新日期"),
    "market_monitor": ("market_sentiment.csv", "csv:date"),
    "breakout": ("breakout_stocks.csv", "csv:update_date"),
    "sector_rotation": ("sector_rotation/analysis.json", "json:date"),
    "industry_signal": ("industry_signal/signal.json", "json:date"),
    "sentiment": ("sentiment/derived.json", "json:date"),
    "scorecard": ("scorecard/prices.csv", "csv:date"),
    "evening_plan": ("evening_plan/latest.json", "json:date"),
    "digest": ("digest/latest.json", "json:date"),
}
EXTRA_CORE = {
    "ladder": ("limit_ladder.json", "json:date"),
    "industry_history": ("industry_signal/history_hits.json", "json:last_date"),
}
CORE_OWNER = {"ladder": "market_monitor", "industry_history": "industry_signal"}
DERIVED_STEPS = {"scorecard", "market_portrait", "evening_plan", "candidate_archive", "digest"}

# Explicit DAG dependencies so independent I/O-bound Wave-1 steps run concurrently
# within bounded concurrency (CHILAM_BATCH_CONCURRENCY, default 3) while strictly
# honoring all data-dependency ordering constraints.
STEP_DEPS: dict[str, set[str]] = {
    "calendar": set(),
    "market_lake": {"calendar"},
    "ladder_themes": {"market_monitor"},
    "sentiment": {"market_monitor"},
    "theme_relay": {"market_monitor", "ladder_themes"},
    "scorecard": {"rps", "etf", "breakout", "market_monitor"},
    "market_portrait": {
        "screener", "industry_signal", "sentiment", "scorecard",
        "sector_rotation", "etf_flows", "sector_etf_flows", "lhb_actors", "style_factors",
    },
    "evening_plan": {
        "market_monitor", "ladder_themes", "sentiment", "rps", "breakout",
        "sector_rotation", "industry_signal", "scorecard", "market_portrait", "speculation",
    },
    "candidate_archive": {"evening_plan", "rps", "breakout", "etf"},
    "digest": {"sentiment", "scorecard", "evening_plan", "market_portrait", "sector_rotation", "industry_signal"},
}


def _step_deps(key: str) -> set[str]:
    if key in STEP_DEPS:
        return STEP_DEPS[key]
    return {"calendar", "market_lake"}


def _execute_dag(steps: list[dict], work: Path, env: dict[str, str], logs: Path,
                 report: dict, save_fn, max_workers: int = 3) -> None:
    """Execute selected batch steps respecting STEP_DEPS with bounded concurrency."""
    if max_workers <= 1 or len(steps) <= 1:
        for step in steps:
            report["steps"][step["key"]] = run_step(step, work, env, logs)
            save_fn()
        return

    selected_keys = {s["key"] for s in steps}
    step_by_key = {s["key"]: s for s in steps}
    order_idx = {s["key"]: i for i, s in enumerate(steps)}
    pending = set(selected_keys)
    done: set[str] = set()
    running: dict = {}
    save_lock = threading.Lock()

    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        while pending or running:
            ready = sorted(
                [k for k in pending if (_step_deps(k) & selected_keys) <= done],
                key=lambda k: order_idx[k],
            )
            while ready and len(running) < max_workers:
                k = ready.pop(0)
                pending.remove(k)
                fut = pool.submit(run_step, step_by_key[k], work, env, logs)
                running[fut] = k
            if not running:
                # Cycle guard: break cleanly by running remaining in declared order
                for k in sorted(pending, key=lambda x: order_idx[x]):
                    res = run_step(step_by_key[k], work, env, logs)
                    with save_lock:
                        report["steps"][k] = res
                        save_fn()
                break
            finished, _ = wait(list(running.keys()), return_when=FIRST_COMPLETED)
            for fut in finished:
                k = running.pop(fut)
                res = fut.result()
                done.add(k)
                with save_lock:
                    report["steps"][k] = res
                    save_fn()


def delivery_allowed(expected, now=None):
    now = beijing_now(now)
    return expected == now.strftime("%Y%m%d") and 18 <= now.hour < 23


def read_json(path, default=None):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    with temporary.open("w", encoding="utf-8") as stream:
        json.dump(value, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, path)


@contextmanager
def exclusive_lock(path):
    import fcntl
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a") as stream:
        fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def expected_date(data, now=None):
    now = beijing_now(now)
    calendar = read_json(Path(data) / "trading_calendar.json", {})
    today = now.strftime("%Y%m%d")
    if not (calendar.get("start_date", "") <= today <= calendar.get("end_date", "")):
        raise ValueError("Trading calendar does not cover the current date")
    # Before the evening window only a completed previous session is eligible.
    cutoff = today if (now.hour, now.minute) >= (18, 30) else (
        now.date() - dt.timedelta(days=1)).strftime("%Y%m%d")
    dates = sorted(d for d in calendar.get("open_dates", [])
                   if norm_date(d) == d and d <= cutoff)
    if not dates:
        raise ValueError("No completed trading session in the calendar")
    return dates[-1]


def _read_csv_last_row(path: Path) -> dict[str, str] | None:
    """Read header + last non-empty CSV line via tail-seek (avoids loading 83,910 rows into memory)."""
    size = path.stat().st_size
    if size == 0:
        return None
    with path.open("rb") as fb:
        header_line = fb.readline()
        if not header_line:
            return None
        header_text = header_line.decode("utf-8-sig", errors="replace").strip()
        if size <= 16384:
            rest = fb.read().decode("utf-8-sig", errors="replace")
            lines = [ln for ln in rest.splitlines() if ln.strip()]
            if not lines:
                return None
            last_line = lines[-1]
        else:
            # Seek near end of file to grab last non-empty line in O(1)
            chunk_size = min(size, 65536)
            fb.seek(max(0, size - chunk_size))
            tail = fb.read().decode("utf-8-sig", errors="replace")
            lines = [ln for ln in tail.splitlines() if ln.strip()]
            if not lines:
                return None
            last_line = lines[-1]
            # If the chunk did not contain a newline before last_line, fall back to full scan
            if len(lines) == 1 and size > chunk_size:
                with path.open(encoding="utf-8-sig") as stream:
                    rows = list(csv.DictReader(stream))
                    return rows[-1] if rows else None
    headers = next(csv.reader([header_text]))
    values = next(csv.reader([last_line]))
    if len(values) < len(headers):
        values.extend([""] * (len(headers) - len(values)))
    return dict(zip(headers, values))


def artifact_date(folder, path, spec):
    path = Path(folder) / path
    kind, key = spec.split(":", 1)
    if kind == "json":
        with path.open(encoding="utf-8-sig") as stream:
            value = json.load(stream).get(key)
    else:
        last = _read_csv_last_row(path)
        value = last.get(key) if last else None
    return norm_date(value)


def _json_manifest(folder: Path) -> dict[str, tuple[int, int]]:
    out: dict[str, tuple[int, int]] = {}
    for path in Path(folder).rglob("*.json"):
        if path.is_file() and not path.is_symlink():
            try:
                st = path.stat()
                out[str(path.relative_to(folder))] = (st.st_mtime_ns, st.st_size)
            except OSError:
                pass
    return out


def validate_data(folder, expected, *, skip_unchanged: dict[str, tuple[int, int]] | None = None):
    """Missing, stale and future core inputs all block publication."""
    errors = {}
    folder_p = Path(folder)
    for key, (path, spec) in {**CORE, **EXTRA_CORE}.items():
        try:
            actual = artifact_date(folder_p, path, spec)
            if actual != expected:
                errors[key] = f"expected {expected}; found {actual or 'unknown'}"
        except (OSError, ValueError, KeyError, AttributeError) as exc:
            errors[key] = type(exc).__name__
    for path in folder_p.rglob("*"):
        if path.is_symlink():
            errors[str(path.relative_to(folder_p))] = "symlink rejected"
        elif path.suffix == ".json" and path.is_file():
            if skip_unchanged is not None:
                try:
                    st = path.stat()
                    rel = str(path.relative_to(folder_p))
                    if skip_unchanged.get(rel) == (st.st_mtime_ns, st.st_size):
                        continue
                except OSError:
                    pass
            try:
                read_json(path)
            except (OSError, ValueError) as exc:
                errors[str(path.relative_to(folder_p))] = type(exc).__name__
    return errors


def repair_steps(previous, errors, *, interrupted=False):
    failed = {key for key, result in previous.items() if result.get("code") != 0}
    if interrupted:
        failed.update(s["key"] for s in STEPS if s["key"] not in previous
                      and s["key"] not in POST_STEPS)
    failed.update(CORE_OWNER.get(key, key) for key in errors)
    failed.intersection_update({s["key"] for s in STEPS})
    if failed - set(POST_STEPS) - {"digest_delivery"}:
        failed |= DERIVED_STEPS
    if "market_monitor" in failed:
        failed |= {"sentiment", "ladder_themes", "theme_relay"}
    if "ladder_themes" in failed:
        failed.add("theme_relay")
    return failed


def environment(secrets, root, *, dry_run, expected):
    if not isinstance(secrets, dict) or not all(isinstance(v, str) for v in secrets.values()):
        raise ValueError("Batch configuration must contain string values")
    env = dict(os.environ)
    env.update(secrets)
    env.update(PYTHONUNBUFFERED="1",
               OMP_NUM_THREADS="1", OPENBLAS_NUM_THREADS="1", MKL_NUM_THREADS="1",
               CHILAM_SERVER_BATCH="1", DIGEST_DRY_RUN="1" if dry_run else "0",
               DIGEST_LEDGER_PATH=str(root / "state/push_ledger.json"),
               CHILAM_DIGEST_DATE=expected, SITE_URL="https://chilam.club")
    env.setdefault("QP_CACHE_DIR", str(root / "quantplay-cache"))
    for key in ("WXPUSHER_TEST_UID", "DIGEST_TEST_TO", "ALL_SECRETS"):
        env.pop(key, None)
    return env


def _hardlink_or_copy(src: str, dst: str) -> str:
    """Zero-byte clone via hardlink for immutable trees (source code & published snapshots)."""
    try:
        os.link(src, dst)
        return dst
    except OSError:
        return shutil.copy2(src, dst)


def _cow_or_copy(src: str, dst: str) -> str:
    """Copy-on-write clone (Linux FICLONE) when supported; safe copy2 fallback so in-place writes never mutate seed."""
    if os.name == "posix":
        try:
            import fcntl
            _FICLONE = 0x40049409
            with open(src, "rb") as sf, open(dst, "wb") as df:
                fcntl.ioctl(df.fileno(), _FICLONE, sf.fileno())
            shutil.copystat(src, dst)
            return dst
        except OSError:
            if os.path.exists(dst):
                os.unlink(dst)
    return shutil.copy2(src, dst)


def prepare_workspace(root, source, seed, run_id):
    work = root / "batch/runs" / run_id
    shutil.copytree(
        source,
        work,
        ignore=shutil.ignore_patterns(
            "data", ".git", ".streamlit", ".probe_tmp", "__pycache__", "tests",
            "web", "node_modules", "docs", "assets", ".workbuddy", "quantplay",
        ),
        copy_function=_hardlink_or_copy,
    )
    shutil.copytree(seed, work / "data", copy_function=_cow_or_copy)
    return work


def run_step(step, work, env, logs, attempts=2):
    logs.mkdir(parents=True, exist_ok=True)
    started = time.monotonic()
    result = {"code": 1, "attempts": 0}
    for attempt in range(1, attempts + 1):
        with (logs / f"{step['key']}-{attempt}.log").open("w", encoding="utf-8") as output:
            process = subprocess.Popen([sys.executable, str(work / step["script"])],
                                       cwd=work, env=env, stdout=output,
                                       stderr=subprocess.STDOUT, start_new_session=True)
            try:
                code = process.wait(timeout=step["timeout"])
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGTERM)
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.wait()
                code = 124
        result = {"code": code, "attempts": attempt,
                  "seconds": round(time.monotonic() - started, 2)}
        print(f"step={step['key']} attempt={attempt} code={code}", flush=True)
        if code == 0 or code in step.get("no_retry_codes", ()):
            break
        if attempt < attempts:
            time.sleep(3)
    return result


def resolve_date(current, root, source, secrets, now, run_id):
    """Refresh an expired calendar in isolation before deciding the target date."""
    try:
        return expected_date(current, now), None
    except (ValueError, OSError, AttributeError):
        work = prepare_workspace(root, source, current, run_id + "-calendar")
        env = environment(secrets, root, dry_run=True, expected="")
        step = next(s for s in STEPS if s["key"] == "calendar")
        result = run_step(step, work, env, root / "batch/logs" / run_id)
        if result["code"]:
            raise ValueError("Calendar refresh failed; publication is blocked")
        return expected_date(work / "data", now), work / "data/trading_calendar.json"


def publish(data, root, run_id, expected, results, *, skip_unchanged: dict[str, tuple[int, int]] | None = None):
    problems = validate_data(data, expected, skip_unchanged=skip_unchanged)
    core_failed = [key for key in CORE if results.get(key, {}).get("code", 0) != 0]
    if problems or core_failed:
        raise ValueError("Core validation failed; previous snapshot retained")
    snapshots = root / "data/snapshots"
    snapshots.mkdir(parents=True, exist_ok=True)
    target = snapshots / ("server-" + run_id)
    shutil.copytree(data, target, copy_function=_hardlink_or_copy)
    write_json(target / ".publication.json", {
        "producer": "seoul", "run_id": run_id, "date": expected,
        "published_at": beijing_now().isoformat(),
        "degraded_steps": sorted(k for k, v in results.items() if v.get("code") != 0),
    })
    current = root / "data/current"
    if current.is_symlink():
        previous = root / "data/previous-next"
        previous.unlink(missing_ok=True)
        previous.symlink_to(current.resolve(), target_is_directory=True)
        os.replace(previous, root / "data/previous")
    temporary = root / "data/publish-next"
    temporary.unlink(missing_ok=True)
    temporary.symlink_to(target, target_is_directory=True)
    os.replace(temporary, current)
    write_json(root / "state/backup-pending.json", {"run_id": run_id})
    return str(target)


def execute(mode, *, root=ROOT, source=SOURCE, secrets_path=SECRETS, dry_run=False, data_only=False, now=None):
    now = beijing_now(now)
    current = (root / "data/current").resolve(strict=True)
    run_id = now.strftime("%Y%m%dT%H%M%S") + "-" + uuid.uuid4().hex[:8]
    secrets = read_json(secrets_path)
    expected, refreshed_calendar = resolve_date(current, root, source, secrets, now, run_id)
    state_path = root / "state/batch.json"
    previous = read_json(state_path, {})
    previous_matches = previous.get("date") == expected
    base = current
    prior_results = dict(previous.get("steps", {})) if previous_matches else {}
    if mode in ("daily", "morning"):
        prior_results = {}
    if mode == "repair" and previous_matches:
        previous_work = Path(previous.get("workspace", "/nonexistent"))
        # A published run may predate a newer morning publication. Repair that
        # current snapshot; only rescue an unpublished run's successful steps.
        if not previous.get('published') and previous_work.is_relative_to(root / "batch/runs") and (previous_work / "data").is_dir():
            base = previous_work / "data"
        selected = repair_steps(prior_results, validate_data(base, expected),
                                interrupted=previous.get("status") in ("running", "error", "blocked"))
        post_failed = any(v.get("code") != 0 for v in previous.get("post", {}).values())
        pending_post = previous.get("data_only") and not data_only
        if not selected and not post_failed and not pending_post and previous.get("status") == "complete" and not refreshed_calendar:
            print("Current batch is complete; no repair needed")
            return 0
    elif mode == "morning":
        selected = {"calendar", "ladder_themes"}
    else:
        selected = {s["key"] for s in STEPS} - set(POST_STEPS)
    work = prepare_workspace(root, source, base, run_id)
    if refreshed_calendar:
        shutil.copyfile(refreshed_calendar, work / "data/trading_calendar.json")
    env = environment(secrets, root, dry_run=True, expected=expected)
    if dry_run or data_only:
        for key in (
            "SUPABASE_URL",
            "SUPABASE_KEY",
            "WXPUSHER_APP_TOKEN",
            "DIGEST_SERVERCHAN_KEY",
            "RESEND_API_KEY",
            "DIGEST_SMTP_HOST",
            "DIGEST_SMTP_PASS",
        ):
            env.pop(key, None)
    report = {"run_id": run_id, "date": expected, "mode": mode,
              "started_at": now.isoformat(), "workspace": str(work),
              "dry_run": dry_run, "data_only": data_only, "steps": prior_results, "post": {},
              "published": False, "status": "running"}
    report_path = root / "batch/reports" / (run_id + ".json")

    def save():
        write_json(report_path, report)
        if not dry_run:
            write_json(root / "state/morning.json" if mode == "morning" else state_path, report)
            if report["published"]:
                write_json(root / "state/backup-pending.json", {"run_id": run_id})

    save()
    try:
        steps_to_run = [s for s in STEPS if s["key"] in selected and s["key"] not in POST_STEPS]
        max_conc = max(1, min(4, int(os.environ.get("CHILAM_BATCH_CONCURRENCY", "3") or "3")))
        _execute_dag(steps_to_run, work, env, root / "batch/logs" / run_id, report, save, max_workers=max_conc)
        errors = validate_data(work / "data", expected)
        report["validation_errors"] = errors
        core_failed = any(report["steps"].get(key, {}).get("code", 0) != 0 for key in CORE)
        if errors or core_failed:
            report["status"] = "blocked"
            return 2
        if dry_run:
            report["status"] = "validated" if all(r["code"] == 0 for r in report["steps"].values()) else "degraded"
            return 0 if report["status"] == "validated" else 2
        # Account jobs run after core validation but before the final snapshot so
        # newly generated AI review files are included in the published release.
        # Snapshot pre-existing validated JSONs so post-step publish skips redundant 56MB re-parses
        validated_manifest = _json_manifest(work / "data")
        if mode != "morning" and not data_only:
            for key in POST_STEPS:
                if mode == "repair" and previous_matches and previous.get("post", {}).get(key, {}).get("code") == 0:
                    report["post"][key] = previous["post"][key]
                    continue
                step = next(s for s in STEPS if s["key"] == key)
                report["post"][key] = run_step(step, work, env, root / "batch/logs" / run_id)
                save()
        report["snapshot"] = publish(
            work / "data", root, run_id, expected, report["steps"], skip_unchanged=validated_manifest
        )
        report["published"] = True
        save()
        # Only an evening batch for today's trading session may contact users.
        deliver = mode != "morning" and not data_only and delivery_allowed(expected)
        live_env = environment(secrets, root, dry_run=not deliver, expected=expected)
        if mode != "morning" and not data_only:
            if deliver:
                step = dict(next(s for s in STEPS if s["key"] == "digest"), key="digest_delivery")
                report["post"]["digest_delivery"] = run_step(
                    step, work, live_env, root / "batch/logs" / run_id, attempts=1)
                save()
            elif delivery_allowed(expected, now):
                report["post"]["digest_delivery"] = {"code": 75, "reason": "quiet_hours"}
        failures = any(r.get("code") != 0 for r in [*report["steps"].values(), *report["post"].values()])
        report["status"] = "degraded" if failures else "complete"
        return 2 if failures else 0
    except Exception as exc:
        report["status"] = "error"
        report["error"] = type(exc).__name__
        raise
    finally:
        report["finished_at"] = beijing_now().isoformat()
        save()
        print(json.dumps({k: report.get(k) for k in ("run_id", "status", "published", "validation_errors")}))


def prune(root):
    """Retain recent work and both serving/rollback snapshots with bounded disk use."""
    protected = {(root / "data/current").resolve(), (root / "data/previous").resolve()}
    snapshots = sorted((root / "data/snapshots").glob("server-*"), key=lambda p: p.stat().st_mtime)
    for path in snapshots[:-7]:
        if path.resolve() not in protected and path.is_dir() and not path.is_symlink():
            shutil.rmtree(path)
    runs = sorted((root / "batch/runs").glob("*"), key=lambda p: p.stat().st_mtime)
    active = Path(read_json(root / "state/batch.json", {}).get("workspace", "/nonexistent"))
    for path in runs[:-4]:
        if path != active and path.is_dir() and not path.is_symlink():
            shutil.rmtree(path)


def check(root=ROOT, secrets_path=SECRETS, *, notify=True):
    data = root / "data/current"
    try:
        date = expected_date(data)
        problems = validate_data(data, date)
    except (ValueError, OSError, AttributeError):
        date = beijing_now().strftime("%Y%m%d")
        problems = {"calendar": "calendar unavailable or expired"}
    report = read_json(root / "state/batch.json", {})
    if report.get("date") == date:
        for key, value in {**report.get("steps", {}), **report.get("post", {})}.items():
            if value.get("code") != 0:
                problems[key] = "step failed"
    backup = read_json(root / "state/backup.json", {})
    if (root / "state/backup-pending.json").exists() and backup.get("status") == "failed":
        problems["backup"] = "offsite backup pending retry"
    write_json(root / "state/health.json", {"date": date, "healthy": not problems,
               "errors": problems, "checked_at": beijing_now().isoformat()})
    print(json.dumps({"healthy": not problems, "errors": problems}))
    # Existing administrator channel, only once per day and only on problems.
    if notify and problems and read_json(root / "state/alert.json", {}).get("date") != date:
        secrets = read_json(secrets_path, {})
        key = secrets.get("DIGEST_SERVERCHAN_KEY")
        if key:
            import admin_notify
            os.environ["DIGEST_SERVERCHAN_KEY"] = key
            ok, _ = admin_notify.send_serverchan(
                f"Chilam {date} 运行异常",
                "待处理项目：" + ", ".join(sorted(problems)) +
                "\n生产任务已尝试补跑，请查看服务器批处理报告。")
            if ok:
                write_json(root / "state/alert.json", {"date": date})
    return 2 if problems else 0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("daily", "repair", "morning", "check"))
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--data-only", action="store_true", help="Repair and publish market data without account jobs or delivery")
    args = parser.parse_args()
    if args.data_only and args.mode != "repair":
        parser.error("--data-only is only supported with repair")
    if args.mode == "check":
        return check(notify=not args.dry_run)
    try:
        with exclusive_lock(ROOT / "batch/runner.lock"):
            result = execute(args.mode, dry_run=args.dry_run, data_only=args.data_only)
            prune(ROOT)
            return result
    except BlockingIOError:
        print("Another batch owns the lock; scheduled repair will check its result")
        return 0


if __name__ == "__main__":
    sys.exit(main())
