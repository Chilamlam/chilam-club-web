"""Refresh abnormal-window pilot AND full-market severe abnormal monitor."""
import abnormal_data as data
import abnormal_scanner as scanner
import datetime as dt
import os


def main():
    target = os.environ.get('CHILAM_DIGEST_DATE')
    expected = dt.datetime.strptime(target, '%Y%m%d').date().isoformat() if target else None
    result = data.refresh(data.read(), data.calendar_dates(), reuse_archive=True, expected_date=expected)
    data.save(result)
    print(f"Abnormal-window pilot: {result.get('asof','unavailable')}; {len(result.get('errors',[]))} source errors")
    for error in result.get('errors', []):
        print('行情异常：' + error)

    scan_err = False
    try:
        scanner.run_scan(expected_date=target)
    except Exception as exc:
        scan_err = True
        print(f'全市场严重异动扫描异常：{exc}')

    return 1 if (result.get('errors') or scan_err) else 0


if __name__ == '__main__':
    raise SystemExit(main())
