# Seoul production deployment

## QuantPlay research workbench release (2026-12-07)

The research workbench requires a writable cache outside the immutable release.
`chilam.service` now sets `QP_CACHE_DIR=/var/lib/chilam/quantplay-cache`.
Create this directory for the `chilam` user before publishing the new release.
The new `chilam-research.service` and `.timer` warm the same cache at 19:20 and
21:40 Asia/Shanghai on weekdays. Install these units with the workbench release
and enable the timer after validating a manual collection on the destination.

The collector reads `QP_TUSHARE_TOKEN` or `TUSHARE_TOKEN` from the existing
server secrets file through `QP_SECRETS_FILE`, including the existing
`[db].TUSHARE_TOKEN` layout. Confirm one of those keys is
configured without printing its value. Validate a manual collector run, Linux
file locking, source dates and filled minute-track counts before enabling the
timer. See `QUANTPLAY.md` for the component and data limitations.

For this code release, retain the current data snapshot, credentials, batch
timers and Caddy configuration. Seed only public-market JSON cache entries,
preserving their modification times; never copy lock files or credentials.
Record the previous release and service unit before atomically switching
`/opt/chilam/current`. A code rollback restores that link and unit and stops the
research timer if the older release has no collector. The sidebar product
feedback entry records research view/date context for the existing inbox.

Feedback can include one PNG/JPEG/WebP screenshot up to 5 MB. Run
`sudo /opt/chilam/venv/bin/python /opt/chilam/current/deploy/setup_feedback_storage.py`
once to create the private `site-feedback` bucket using the existing Supabase
service credential. Images are validated and normalized before upload and are
stored under the successful feedback receipt ID. Text remains saved if an image
upload fails; the same browser session can retry the attachment without creating
another feedback row. The verified admin inbox loads attachments on demand.
Customer images never enter the public Git data backup.

The Tencent Seoul host serves `chilam.club` and `www.chilam.club` over HTTPS
through Caddy. Streamlit listens only on `127.0.0.1:8501`. Production data,
membership maintenance, review generation, scheduled delivery and recovery now
run on this host. GitHub remains the code repository, CI and an asynchronous
public-data backup; a GitHub outage does not block local data publication.

## Layout

- `/opt/chilam/releases/<release>`: root-owned immutable application source.
- `/opt/chilam/current`: active release, with its Git SHA in `RELEASE_COMMIT`.
- `/opt/chilam/venv`: website environment, pinned by `requirements.lock`.
- `/opt/chilam/batch-venv`: separate worker environment, pinned by
  `requirements-batch.lock`; reproduce with `pip install -r` then `pip check`.
- `/etc/chilam/secrets.toml`: Streamlit configuration, `root:chilam`, `0640`.
- `/etc/chilam/batch-secrets.json`: existing production worker credentials,
  `root:chilam`, `0640`; never put these files in Git or diagnostic output.
- `/etc/chilam/backup-ed25519`: repository-scoped backup deploy key;
  `/etc/chilam/github-known-hosts` pins GitHub SSH host keys.
- `/var/lib/chilam/data/current`: atomically selected complete data snapshot.
- `/var/lib/chilam/data/previous`: previous snapshot for rollback.
- `/var/lib/chilam/state/push_ledger.json`: durable per-recipient delivery ledger.
- `/var/lib/chilam/batch/{runs,logs,reports}`: isolated workspaces and results.
- `/var/lib/chilam/state/{batch,morning,health,backup}.json`: latest status.

Each release links `data` and `.streamlit/secrets.toml` to the shared paths.
Preserve the authentication signing key, existing Supabase configuration and
the ledger HMAC salt when migrating. Existing channel configuration is retained;
do not enable new delivery channels merely because website SMTP is available.

## Production schedule

All calendar timers explicitly use `Asia/Shanghai`, independent of host timezone.

| Beijing time | Work |
| --- | --- |
| 07:17 | Refresh calendar and previous-session theme attribution |
| 18:37 | Complete daily batch |
| 19:35, 20:35, 22:20 | Repair failed, interrupted or stale work |
| 23:10 | Check data, worker results and backup failures; alert existing admin channel on problems |
| Every 15 minutes | Retry pending public-data backup, with up to 30 seconds jitter |

Timers persist across reboots. An exclusive lock prevents overlapping producers.
Workers use a separate Python environment, low CPU priority, a one-core CPU cap,
900 MiB soft / 1200 MiB hard memory bounds, per-step deadlines and two attempts.
The overall worker deadline is two hours. Other services on this host retain
their own units and Caddy configuration.

The exchange calendar determines the expected completed session, including
holidays. Expired calendars are refreshed in staging before choosing a date.
Core outputs must all have the exact expected date. Missing, corrupt, stale or
future core data blocks publication, retaining the serving snapshot. Optional
source failures are reported as degraded and retried, without hiding valid core
data. No runner treats a nonzero step as an entirely successful batch.

Account jobs run only after core validation. Database write failures are visible;
review retries reuse a validated answer and resume missing scores. The final
snapshot is swapped locally before delivery. Customer delivery is limited to a
current trading session between 18:00 and 23:00 Beijing time. Dry runs never
publish, perform account jobs, or send notifications. Confirmed deliveries are
checkpointed individually, using the existing HMAC target identifiers. A corrupt
ledger blocks delivery. There remains a small duplicate-delivery window if a
provider accepts a message and the process dies before saving its confirmation;
the provider does not offer a shared idempotency transaction.

Backups copy a consistent public snapshot and anonymized ledger, then push to
`server-data-backup` independently. Failed pushes remain pending and retry without
affecting the website. Main is for code, not production data commits. Secrets and
the external Supabase database are outside this public-data backup. Seven recent
server snapshots and four worker workspaces are retained, with current and
rollback targets protected. Logs expire after 14 days and reports after 30 days
via the supplied tmpfiles policy.

## Installation and cutover

1. Run unit tests, the sentiment/UI/digest probes and `git diff --check`.
   Verify Linux locking, publication and backup tests on the destination.
2. Stage a new release without `.git`, secrets, local probes or copied data.
   Record its SHA, and link the shared secrets and published data paths.
3. Disable `daily_update.yml` and `watchdog.yml` through GitHub workflow settings;
   ensure no old production job is still running. Their schedules are removed,
   and manual Daily Update requires `emergency_fallback=true`. The migration
   marker also blocks old watchdog dispatch, including `--force`. CI stays enabled.
4. Stop and disable `chilam-data.timer` and `chilam-data.service` before publishing
   server data. This old GitHub-to-server mirror must never compete with the new
   producer. Seed the persistent push ledger from the final old snapshot.
5. Install `chilam-batch@.service`, all four `chilam-batch-*.timer` files, and
   `chilam-backup.{service,timer}` into `/etc/systemd/system/`. Install
   `chilam-tmpfiles.conf` into `/etc/tmpfiles.d/` and run `systemd-tmpfiles --create`.
6. Atomically replace the current release link and restart only `chilam.service`.
   Run `systemctl daemon-reload`, then enable/start all five new timers.
7. Verify published dates, local health, both HTTPS domains, real UI rendering,
   backup branch revision, next timer times and the other host services.

Keep Caddy's domain import and HTTPS configuration from the hosting deployment.
`CHILAM_IMMUTABLE_RELEASE=1` means source changes require an app restart; data
snapshot changes are read through the shared link. Never test by creating real
customer orders, confirming payments or sending unsolicited test messages.

```sh
systemctl list-timers 'chilam-*' --all
systemctl status chilam chilam-batch@daily --no-pager
journalctl -u chilam-batch@daily -n 40 --no-pager
sudo -u chilam /opt/chilam/batch-venv/bin/python /opt/chilam/current/deploy/server_batch.py check --dry-run
systemctl start chilam-batch@repair
systemctl start chilam-backup
curl -fsS http://127.0.0.1:8501/_stcore/health
```

For a targeted public-data repair without account maintenance or customer
delivery, run `server_batch.py repair --data-only` with the batch environment
and the existing runner lock. It retries failed steps and their dependent
artifacts, validates the completed trading date, and atomically publishes the
snapshot. The report records `data_only: true`; a later normal repair still
runs deferred account jobs. Add `--dry-run` to validate without publication.

Sector repair uses `CHILAM_DIGEST_DATE`: a historical target with a complete
matching archive and analysis needs no live request; missing history is fetched
through the dated Tushare channel. Relay histories retain explicit, individually
verified suspension exclusions. They remain unavailable to the continuous-day
calculator; unknown gaps, missing index data and network failures remain errors.
When Tushare is configured, relay and abnormal-window prices use its dated stock/index daily data
and adjustment factors. Complete, validated history for the same target date is
reused before requesting prices. This avoids repeated public-feed requests during
repair and removes these batch steps' dependency on the Tencent public endpoint.
Both steps honor the scheduler's completed trading date; a future or unfinished
session cannot be substituted during a historical repair.

`daily --dry-run` performs real upstream data requests in isolation, including
the existing data-generation API calls, but has no publication/account/delivery
side effects. Use mocks for account and notification tests. Diagnostics must not
print secret values or customer records.

## Recovery and remaining dependencies

For app rollback, atomically point `/opt/chilam/current` at the retained release
and restart the app. For data rollback, stop all producer timers and running
batch instances, select `data/previous`, and restart the app to clear caches.
Do not restart the obsolete GitHub data mirror as part of a routine rollback.

For a full scheduler fallback, first stop server producers and take the newest
ledger from server state or the backup branch into the fallback data tree. Restore
the `main` data snapshot, change `production-host.json` away from `seoul`, and only
then enable/manual-dispatch the emergency workflow. Never run both senders.

For host loss, recreate the environments and units from main, restore public data
and ledger from `server-data-backup`, restore the private configuration from its
secure source, and verify dates before enabling delivery. Old Streamlit/GitHub
Pages hosting is retained as a separate hosting fallback. Its former DNS was
apex 301 forwarding to `https://www.chilam.club`, and `www CNAME chilamlam.github.io`.
Check that fallback is healthy before changing DNS.

The site still depends on this single server, upstream market sources, Supabase
and the delivery/AI providers. Local health checks cannot alert during a complete
host outage; an independent external uptime monitor is not part of this cutover.
