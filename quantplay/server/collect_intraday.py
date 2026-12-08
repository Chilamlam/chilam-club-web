"""Single scheduled market collector; no account, AI, or notification writes."""
import argparse
import json
import os
from pathlib import Path
import tomllib
try:
    from . import tushare_source as T, intraday_data as I
except ImportError:
    import tushare_source as T
    import intraday_data as I


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--force',action='store_true',help='手动验证时允许午休采集，仍需交易日及有效报价')
    parser.add_argument('--secrets-file',default=os.environ.get('QP_SECRETS_FILE'))
    args=parser.parse_args()
    if args.secrets_file:
        cfg=tomllib.loads(Path(args.secrets_file).read_text(encoding='utf-8'))
        T._TOKEN=cfg.get('QP_TUSHARE_TOKEN') or cfg.get('TUSHARE_TOKEN') or cfg.get('db',{}).get('TUSHARE_TOKEN','')
    result=I.collect(T,force=args.force)
    print(json.dumps(result,ensure_ascii=False),flush=True)
    return 2 if result['status']=='failed' else 0


if __name__=='__main__':raise SystemExit(main())
