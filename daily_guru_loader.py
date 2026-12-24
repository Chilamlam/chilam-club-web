import os
import time
import random
import pandas as pd
from io import StringIO
import cloudscraper
from config_gurus import GURUS

def fetch_dataroma(scraper, guru_id, source_url):
    print(f"🕵️ 抓取基金经理: {guru_id}...")
    try:
        headers = {'Referer': 'https://www.dataroma.com/'}
        response = scraper.get(source_url, headers=headers, timeout=30)
        
        if "Just a moment" in response.text or response.status_code == 403:
            print(f"⚠️ {guru_id} 遭遇验证码拦截，本次跳过。")
            return

        tables = pd.read_html(StringIO(response.text))
        
        if tables:
            df = tables[0]
            if 'Unnamed: 0' in df.columns:
                df = df.drop(columns=['Unnamed: 0'])
                
            save_path = f"data/gurus/{guru_id}_latest.csv"
            df.to_csv(save_path, index=False)
            print(f"✅ {guru_id} 数据保存成功！")
        else:
            print(f"⚠️ {guru_id} 未找到表格数据。")
            
    except Exception as e:
        print(f"❌ 抓取 {guru_id} 失败: {e}")

if __name__ == "__main__":
    import sys
    os.makedirs("data/gurus", exist_ok=True)
    force = "--force" in sys.argv
    max_age_days = float(os.environ.get("GURU_REFRESH_DAYS", "7") or "7")
    if not force and max_age_days > 0:
        now_ts = time.time()
        all_fresh = True
        for guru_id in GURUS:
            p = f"data/gurus/{guru_id}_latest.csv"
            if not os.path.isfile(p) or (now_ts - os.path.getmtime(p)) > max_age_days * 86400:
                all_fresh = False
                break
        if all_fresh:
            print(f"⚡ 投资作业本数据距上次更新不足 {max_age_days:g} 天（SEC 13F 季频更新），本次跳过抓取（传 --force 强制刷新）。")
            sys.exit(0)

    # 实例化 Cloudscraper
    scraper = cloudscraper.create_scraper(
        browser={
            'browser': 'chrome',
            'platform': 'windows',
            'desktop': True
        }
    )

    print("🚀 开始获取投资作业本数据 (稳定精简版)...")
    items = list(GURUS.items())
    for idx, (guru_id, info) in enumerate(items):
        fetch_dataroma(scraper, guru_id, info['source_url'])
        if idx < len(items) - 1:
            sleep_time = random.uniform(6, 12)
            print(f"   ⏳ 休息 {sleep_time:.1f} 秒...")
            time.sleep(sleep_time)

    print("🎉 投资作业本全部更新完毕！")
