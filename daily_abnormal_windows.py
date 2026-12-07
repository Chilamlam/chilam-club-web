"""Refresh the three-case abnormal-window pilot; failed feeds retain last good bars."""
import abnormal_data as data
import datetime as dt
import os


def main():
    target=os.environ.get('CHILAM_DIGEST_DATE')
    expected=dt.datetime.strptime(target,'%Y%m%d').date().isoformat() if target else None
    result=data.refresh(data.read(),data.calendar_dates(),reuse_archive=True,expected_date=expected)
    data.save(result)
    print(f"Abnormal-window pilot: {result.get('asof','unavailable')}; {len(result.get('errors',[]))} source errors")
    for error in result.get('errors',[]):
        print('行情异常：'+error)
    return 1 if result.get('errors') else 0


if __name__ == '__main__':
    raise SystemExit(main())
