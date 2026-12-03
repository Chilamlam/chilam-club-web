# Seoul deployment

The public application runs behind Caddy on the Tencent Seoul host. Python
listens only on `127.0.0.1:8501`; Caddy serves `chilam.club` and `www.chilam.club`
over HTTPS and proxies Streamlit WebSockets. Existing services use separate
Caddy imports and are not replaced by this deployment.

## Layout and dependencies

- `/opt/chilam/releases/<release>`: application source, owned by root.
- `/opt/chilam/current`: active release symlink.
- `/opt/chilam/venv`: Python 3.12 environment. Reproduce with
  `python -m pip install -r deploy/requirements.lock` and `python -m pip check`.
- `/etc/chilam/secrets.toml`: existing Streamlit secrets, owned by `root:chilam`,
  mode `0640`. Each release links `.streamlit/secrets.toml` here. Set `SITE_URL`
  to `https://chilam.club`; preserve the authentication signing key and existing
  Supabase, mail, payment and WxPusher configuration. Never commit this file.
- `/var/lib/chilam/data/current`: complete published data snapshot. Each release
  links its `data` directory here.

The `chilam` service user has no interactive login. Install the supplied units
under `/etc/systemd/system/`, run `systemctl daemon-reload`, then enable
`chilam.service` and `chilam-data.timer`. The app has memory limits and restricted
filesystem access. `CHILAM_IMMUTABLE_RELEASE=1` disables development source
scanning; source changes require restarting the service.

Install `chilam.caddy` under `/etc/caddy/` and add
`import /etc/caddy/chilam.caddy` to the existing Caddyfile. Validate the complete
Caddyfile before reloading Caddy. DNS is apex `A` to the server's public IPv4,
and `www CNAME chilam.club`; retain unrelated DNS and email records. Caddy
automatically issues and renews certificates after DNS resolves to this host.

## Data publication

GitHub Actions continues to generate market data and perform existing scheduled
deliveries. Do not start duplicate batch or notification jobs on this server.
`chilam-data.timer` checks public GitHub `main` every five minutes (plus up to
20 seconds of jitter). A complete validated data tree is published by replacing
a symlink; a failed fetch or validation leaves the current snapshot available.
The preceding complete snapshot is retained. This is an update of published
data, not a new real-time data feed.

## Release and verification

1. Run the repository tests and `git diff --check`. Prepare a new release
   directory from reviewed source; exclude secrets, `.git`, local probes and
   copied market data.
2. Link the release's secrets and data directories to the paths above. Keep the
   preceding release and record the exact Git commit in the new release.
3. Replace `/opt/chilam/current` using a temporary symlink plus `mv -Tf`, and
   restart only `chilam.service`. This briefly reconnects active Streamlit users.
4. Verify `curl -fsS http://127.0.0.1:8501/_stcore/health`, both public domains,
   actual interactive page rendering, market data dates, the membership/login
   journey, and the other services on this host.

Useful diagnostics:

```sh
systemctl status chilam chilam-data.timer --no-pager
journalctl -u chilam -n 60 --no-pager
journalctl -u chilam-data -n 30 --no-pager
systemctl show chilam -p MemoryCurrent -p NRestarts
readlink -f /opt/chilam/current
readlink -f /var/lib/chilam/data/current
```

Do not print secrets, user records or authentication tokens when collecting
diagnostics. Confirming a real payment remains an administrator action after
checking actual receipts. Offline tests can exercise purchase rendering without
creating an order or sending a notification.

## Rollback

For application rollback, point `/opt/chilam/current` to the preceding retained
release and restart `chilam.service`. For a bad data publication, first stop the
data timer, point `/var/lib/chilam/data/current` to the retained snapshot and
restart the app to clear caches. Fix the upstream publication before re-enabling
the timer.

For a full hosting rollback, the previous Dynadot records were apex `Forward`
(`301`) to `https://www.chilam.club` and `www CNAME chilamlam.github.io`, TTL five
minutes. Restore those two records only after checking the former GitHub Pages
and Streamlit app are healthy. DNS caches can retain either destination during
propagation. Do not delete the old app or release until rollback is no longer
needed.
