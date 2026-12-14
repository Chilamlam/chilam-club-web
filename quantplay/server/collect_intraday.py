"""Single scheduled or 30s-daemon market collector; no account, AI, or notification writes."""
import argparse
import json
import os
from pathlib import Path
import signal
import time
import tomllib
try:
    from . import tushare_source as T, intraday_data as I
except ImportError:
    import tushare_source as T
    import intraday_data as I


def _load_token(secrets_file):
    if secrets_file and Path(secrets_file).is_file():
        cfg = tomllib.loads(Path(secrets_file).read_text(encoding='utf-8'))
        T._TOKEN = cfg.get('QP_TUSHARE_TOKEN') or cfg.get('TUSHARE_TOKEN') or cfg.get('db', {}).get('TUSHARE_TOKEN', '')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--force', action='store_true', help='手动验证时允许午休采集，仍需交易日及有效报价')
    parser.add_argument('--loop', action='store_true', help='常驻守护模式：盘中/竞价按 interval 秒循环采集，休市自动低耗休眠')
    parser.add_argument('--interval', type=int, default=30, help='常驻模式采集间隔（秒，默认 30）')
    parser.add_argument('--secrets-file', default=os.environ.get('QP_SECRETS_FILE'))
    args = parser.parse_args()
    _load_token(args.secrets_file)

    if not args.loop:
        result = I.collect(T, force=args.force)
        print(json.dumps(result, ensure_ascii=False), flush=True)
        return 2 if result['status'] == 'failed' else 0

    stop = False

    def _on_stop(_signum, _frame):
        nonlocal stop
        stop = True

    signal.signal(signal.SIGTERM, _on_stop)
    signal.signal(signal.SIGINT, _on_stop)

    interval = max(15, int(args.interval))
    min_gap = max(10, interval - 5)
    print(json.dumps({"daemon": "started", "interval": interval}, ensure_ascii=False), flush=True)
    last_skip_reason = None
    while not stop:
        t0 = time.monotonic()
        try:
            result = I.collect(T, force=False, min_interval_sec=min_gap)
            if result.get('status') != 'skipped':
                last_skip_reason = None
                print(json.dumps(result, ensure_ascii=False), flush=True)
            else:
                reason = result.get('reason')
                if reason != last_skip_reason:
                    last_skip_reason = reason
                    print(json.dumps(result, ensure_ascii=False), flush=True)
        except Exception as exc:
            print(json.dumps({"status": "daemon_error", "error": str(exc)}, ensure_ascii=False), flush=True)

        # Sleep remaining interval in 1s chunks for instant SIGTERM responsiveness
        elapsed = time.monotonic() - t0
        wait_s = max(1.0, interval - elapsed)
        deadline = time.monotonic() + wait_s
        while not stop and time.monotonic() < deadline:
            time.sleep(min(1.0, deadline - time.monotonic()))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
