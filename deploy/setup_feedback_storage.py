"""Provision the private feedback bucket using the existing server credential."""
import json
from pathlib import Path
import requests
import tomllib


def main():
    config=tomllib.loads(Path('/etc/chilam/secrets.toml').read_text())['supabase']
    key=config.get('service_key') or config['key']
    base=config['url'].rstrip('/')+'/storage/v1/bucket'
    headers={'apikey':key,'Authorization':'Bearer '+key}
    response=requests.get(base+'/site-feedback',headers=headers,timeout=15)
    if response.status_code != 200:
        info=response.json()
        if info.get('message') != 'Bucket not found':
            raise RuntimeError('Storage unavailable: HTTP '+str(response.status_code))
        response=requests.post(base,headers=headers,timeout=15,json={
            'id':'site-feedback','name':'site-feedback','public':False,
            'file_size_limit':5*1024*1024,'allowed_mime_types':['image/jpeg']})
        response.raise_for_status()
    info=requests.get(base+'/site-feedback',headers=headers,timeout=15)
    info.raise_for_status()
    assert info.json()['public'] is False, 'Feedback screenshots must remain private'
    print(json.dumps({'feedback_bucket_ready':True,'public':False}))


if __name__=='__main__':
    main()
