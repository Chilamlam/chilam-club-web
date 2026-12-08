"""Warm the shared research cache. Safe for scheduled execution on the server."""
import argparse
import json
import os
import tomllib
from pathlib import Path
try:
    from . import tushare_source as T, research_data as R
except ImportError:
    import tushare_source as T
    import research_data as R


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--date',default='latest')
    parser.add_argument('--minutes',action='store_true')
    parser.add_argument('--themes',action='store_true',help='归档60交易日题材路径、复权曲线、相关新闻与未来日程')
    parser.add_argument('--secrets-file',default=os.environ.get('QP_SECRETS_FILE'))
    args=parser.parse_args()
    if args.secrets_file:
        config=tomllib.loads(Path(args.secrets_file).read_text(encoding='utf-8'))
        credential=(config.get('QP_TUSHARE_TOKEN') or config.get('TUSHARE_TOKEN')
                    or config.get('db', {}).get('TUSHARE_TOKEN'))
        if not credential:raise ValueError('配置文件缺少 QP_TUSHARE_TOKEN / TUSHARE_TOKEN')
        T._TOKEN=str(credential);T._pro=None
    td=T.resolve_trade_date({'trade_date':[args.date]})
    data=R.snapshot(T,td,blocking=True)
    print(json.dumps({'date':data['trade_date'],'stocks':len(data['stocks']),'themes':len(data['themes']),
                      'ranked':data['rank_coverage'][-1],'source_errors':data['source_errors']},ensure_ascii=False),flush=True)
    if args.minutes:
        result=R.minute_packet(T,{'trade_date':[td]})
        tracks=result.get('tracks',[])
        print('Minute tracks with data:',sum(bool(t['points']) for t in tracks),'/',len(tracks),'index points:',len(result.get('index',{}).get('points',[])),flush=True)
    if args.themes:
        H=T._theme_research();history=H.snapshot(T,td,blocking=True)
        calendar=H.calendar_packet(T,{'trade_date':[td]})
        print(json.dumps({'theme_days':len(history['days']),'themes':len(history['themes']),
            'news':sum(len(v) for v in history.get('news',{}).values()),'events':len(calendar.get('events',[]))},ensure_ascii=False),flush=True)
    # A completed HTTP call or an empty pool is not a successful data update.
    critical=[key for key in data.get('source_errors',{}) if key.startswith(('daily/','factor/','limits/','basic/'))]
    if critical or (data.get('history') and not data['history'][-1].get('limits_known')):
        print(json.dumps({'status':'partial','critical_missing':critical},ensure_ascii=False),flush=True)
        return 2
    return 0


if __name__=='__main__':raise SystemExit(main())
