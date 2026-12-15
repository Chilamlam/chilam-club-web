import tushare as ts
import pandas as pd
import datetime
import os
import json
import akshare as ak
import requests
import warnings
import time

warnings.filterwarnings("ignore")

# 配置
MY_TOKEN = os.getenv('TUSHARE_TOKEN', '')
GEMINI_KEY = os.getenv('GEMINI_API_KEY', '')

# 数据路径
INDEX_PATH = "data/index_history.csv"
SENTIMENT_PATH = "data/market_sentiment.csv"
SECTOR_PATH = "data/sector_hot.csv"
AI_RESULT_PATH = "data/ai_market_analysis.json"
LIMIT_LADDER_PATH = "data/limit_ladder.json"

if MY_TOKEN:
    ts.set_token(MY_TOKEN)
    pro = ts.pro_api()

def save_csv(row, path):
    if os.path.exists(path):
        try: df = pd.read_csv(path)
        except: df = pd.DataFrame()
    else:
        df = pd.DataFrame(columns=row.keys())
    if not df.empty and row['date'] in df['date'].values:
        df = df[df['date'] != row['date']]
    new_df = pd.DataFrame([row])
    df = pd.concat([df, new_df], ignore_index=True)
    df.sort_values('date', inplace=True)
    df.to_csv(path, index=False)

# ★★★ 新增：全局交易日自动回退引擎 ★★★
def get_latest_trade_date(max_days=10):
    """
    核心机制：强制锁定北京时间，遇周末或节假日自动往前寻找最近有数据的一个交易日。
    """
    beijing_time = datetime.datetime.utcnow() + datetime.timedelta(hours=8)
    for i in range(max_days):
        date_obj = beijing_time - datetime.timedelta(days=i)
        date_str = date_obj.strftime('%Y%m%d')
        df = pro.daily(trade_date=date_str)
        if not df.empty:
            date_fmt = date_obj.strftime('%Y-%m-%d')
            if i > 0:
                print(f"⚠️ 注意: 今日数据未就绪，自动回退抓取 {date_str} 的数据")
            else:
                print(f"✅ 成功获取今日 ({date_str}) 最新行情数据")
            return date_str, date_fmt, df
    return None, None, pd.DataFrame()

def get_market_data_tushare():
    print("🚀 [1/3] 计算情绪与板块 (Tushare)...")
    
    # 使用防空窗引擎获取正确的交易日数据
    trade_date_str, trade_date_fmt, df_daily = get_latest_trade_date()
    
    if df_daily.empty:
        print("❌ 连续10天未获取到行情，放弃处理。")
        return None, None

    try:
        up = len(df_daily[df_daily['pct_chg'] > 0])
        down = len(df_daily[df_daily['pct_chg'] < 0])
        amt = round(df_daily['amount'].sum() / 100000, 2)
        
        # 写入 CSV 时，使用实际的交易日 (trade_date_fmt)，而不是物理服务器时间
        save_csv({'date': trade_date_fmt, 'up_count': up, 'down_count': down, 'total_amount_yi': amt}, SENTIMENT_PATH)
        
        df_basic = pro.stock_basic(exchange='', list_status='L', fields='ts_code,name,industry')
        df_merge = pd.merge(df_daily, df_basic, on='ts_code', how='left')
        sector_stats = df_merge.groupby('industry').agg({
            'pct_chg': 'mean', 'amount': 'sum', 'ts_code': 'count'
        }).reset_index()
        sector_stats = sector_stats[sector_stats['ts_code'] > 5]
        sector_stats['amount'] = round(sector_stats['amount'] / 100000, 2)
        sector_stats['pct_chg'] = round(sector_stats['pct_chg'], 2)
        sector_stats['date'] = trade_date_fmt
        sector_stats.sort_values('pct_chg', ascending=False).head(15).to_csv(SECTOR_PATH, index=False)
        print("✅ 板块与情绪数据计算完毕！")
        return trade_date_str, trade_date_fmt
    except Exception as e:
        print(f"❌ 市场数据处理失败: {e}")
        return None, None

# 修改：接收 trade_date_str 确保抓取的是对应交易日的涨停池
def get_akshare_data(trade_date_str):
    all_news = [] 
    top_limit_stocks = []
    
    def clean_and_add(df, source_name):
        if df.empty: return
        cols = df.columns.tolist()
        content_col = next((c for c in cols if '内容' in c), None)
        if not content_col: content_col = next((c for c in cols if '标题' in c), None)
        # ★ 财联社返回两列：「发布日期」(date) 与「发布时间」(time)，前缀匹配会撞上
        #   「发布日期」导致 str(date)='2026-09-08' 长度 10 既不命中 [-8:-3] 也不命中 [:5]，
        #   全表时间字段被污染成日期，过滤区间 09:00-15:30 必然一条不剩（220→0 事故根因）。
        #   优先选「发布时间」；无则退到非「日期」前缀的任何含「时间」列。
        time_col = next((c for c in cols if c == '发布时间'), None)
        if time_col is None:
            time_col = next((c for c in cols if '时间' in c and '日期' not in c), None)
        if time_col is None:
            time_col = next((c for c in cols if '时间' in c), None)

        if content_col and time_col:
            print(f"   -> {source_name} 获取到 {len(df)} 条数据 (时间列={time_col})")
            for _, row in df.iterrows():
                t_val = str(row[time_col])
                c_val = str(row[content_col]).strip()
                # 解析出 HH:MM：完整时间戳取 [-8:-3]，纯 HH:MM:SS 取 [:5]
                if len(t_val) >= 8 and ':' in t_val[-8:]:
                    t_val = t_val[-8:-3]
                elif len(t_val) >= 5 and ':' in t_val[:5]:
                    t_val = t_val[:5]
                if len(c_val) > 5 and t_val:
                    all_news.append({'time': t_val, 'content': c_val})

    try:
        print("📡 [1/2] 抓取东方财富快讯...")
        df_em = ak.stock_info_global_em()
        clean_and_add(df_em, "东方财富")
    except Exception as e:
        print(f"⚠️ 东财抓取失败: {e}")

    try:
        print("📡 [2/2] 抓取财联社快讯...")
        df_cls = ak.stock_info_global_cls()
        clean_and_add(df_cls, "财联社")
    except Exception as e:
        print(f"⚠️ 财联社抓取失败: {e}")

    news_stream = []
    if all_news:
        df_all = pd.DataFrame(all_news)
        df_all = df_all.drop_duplicates(subset=['content'])
        
        mask_time = (df_all['time'] >= '09:00') & (df_all['time'] <= '15:30')
        df_trading = df_all[mask_time].copy()
        
        print(f"🛡️ 时间过滤(09:00-15:30): 从 {len(df_all)} 条 -> {len(df_trading)} 条")
        
        if df_trading.empty and len(df_all) > 0:
            print("⚠️ 警告：过滤后为空！通常是因为深夜/周末运行，接口已被非盘中新闻覆盖。")
            df_all = df_all.sort_values('time') 
            df_trading = df_all.head(50) 
            print("🔄 已启动兜底策略：取缓存中最旧的 50 条数据供 AI 分析")
        
        keywords = ['异动', '拉升', '涨停', '封板', '跳水', '成交', '主线', '翻红', '跌停', '炸板', '指数', '板块']
        mask_key = df_trading['content'].astype(str).str.contains('|'.join(keywords))
        df_final = df_trading[mask_key].copy()
        
        df_final = df_final.sort_values('time')
        
        for _, row in df_final.iterrows():
            news_stream.append(f"[{row['time']}] {row['content']}")
            
        print(f"✅ 最终有效A股盘面快讯: {len(news_stream)} 条")
    else:
        news_stream = ["(数据源为空，请检查网络)"]

    # 修改：强制使用刚才推算出的真实交易日，抓取并保存全量涨停梯队 (东财直连 + AkShare + Tushare 三通道兜底)
    all_zt_records = []

    # ★★★ 通道0: 东方财富涨停池官方接口直连（纯 stdlib，不依赖 akshare 版本，最稳） ★★★
    try:
        print(f"🔥 [通道0: 东财直连] 正在抓取 {trade_date_str} 全量涨停池...")
        zt_url = (
            "https://push2ex.eastmoney.com/getTopicZTPool"
            "?ut=7eea3edcaed734bea9cbfc24409ed989&dpt=wz.ztzt"
            "&Pageindex=0&pagesize=600&sort=fbt%3Aasc"
            f"&date={trade_date_str}&_=1"
        )
        zt_resp = requests.get(
            zt_url,
            headers={"User-Agent": "Mozilla/5.0", "Referer": "https://quote.eastmoney.com/"},
            timeout=20,
        )
        zt_pool = ((zt_resp.json() or {}).get("data") or {}).get("pool") or []
        for it in zt_pool:
            # fbt 为整数形态的首封时间，如 92500 -> 09:25:00
            fbt = str(it.get("fbt") or "").zfill(6)
            ftime = f"{fbt[:2]}:{fbt[2:4]}:{fbt[4:6]}" if fbt.strip("0") else ""
            all_zt_records.append({
                "code": str(it.get("c") or ""),
                "name": str(it.get("n") or ""),
                "industry": str(it.get("hybk") or "-"),
                "limit_times": int(it.get("lbc") or 1),
                "first_time": ftime,
                "reason": f"封板资金 {round(float(it.get('fund') or 0) / 1e8, 2)} 亿 | 炸板 {it.get('zbc', 0)} 次",
            })
        all_zt_records.sort(key=lambda x: (-x["limit_times"], x["name"]))
        print(f"✅ [通道0] 东财直连获取涨停 {len(all_zt_records)} 只")
    except Exception as e:
        print(f"⚠️ 东财涨停池直连异常: {e}")

    if not all_zt_records:
        try:
            print(f"🔥 [通道1: AkShare] 正在抓取 {trade_date_str} 全量涨停池...")
            df_zt = ak.stock_zt_pool_em(date=trade_date_str)
            if df_zt.empty: df_zt = ak.stock_zt_pool_em(date=None)
            if not df_zt.empty:
                cols = df_zt.columns.tolist()
                name_col = next((c for c in cols if '名称' in c), '名称')
                code_col = next((c for c in cols if '代码' in c), '代码')
                ind_col = next((c for c in cols if '行业' in c), '所属行业')
                lb_col = next((c for c in cols if '连板' in c), '连板数')
                time_col = next((c for c in cols if '最后封板时间' in c or '封板时间' in c), None)
                reason_col = next((c for c in cols if '原因' in c or '题材' in c or '涨停分析' in c), None)

                df_zt[lb_col] = pd.to_numeric(df_zt[lb_col], errors='coerce').fillna(1).astype(int)
                df_zt_sorted = df_zt.sort_values(by=[lb_col, name_col], ascending=[False, True])

                for _, row in df_zt_sorted.iterrows():
                    all_zt_records.append({
                        "code": str(row[code_col]) if code_col in row else "",
                        "name": str(row[name_col]),
                        "industry": str(row[ind_col]) if ind_col in row else "-",
                        "limit_times": int(row[lb_col]),
                        "first_time": str(row[time_col]) if time_col and pd.notna(row[time_col]) else "",
                        "reason": str(row[reason_col]) if reason_col and pd.notna(row[reason_col]) else ""
                    })
        except Exception as e:
            print(f"⚠️ AkShare 涨停池获取异常: {e}")

    # 若 AkShare 未获取到数据，启动 Tushare 官方涨停计算备用引擎
    if not all_zt_records and MY_TOKEN:
        try:
            print(f"🛡️ [通道2: Tushare 备用] 正在通过 Tushare 检索 {trade_date_str} 涨停板...")
            df_limit = pro.limit_list_d(trade_date=trade_date_str)
            if df_limit.empty:
                # 若 limit_list_d 无权限，使用 daily 涨幅计算
                df_d = pro.daily(trade_date=trade_date_str)
                df_b = pro.stock_basic(exchange='', list_status='L', fields='ts_code,name,industry')
                df_m = pd.merge(df_d, df_b, on='ts_code', how='left')
                # 过滤主板>=9.8%, 创业板/科创板>=19.8%
                mask_zt = (
                    ((~df_m['ts_code'].str.startswith(('30', '68'))) & (df_m['pct_chg'] >= 9.8)) |
                    (df_m['ts_code'].str.startswith(('30', '68')) & (df_m['pct_chg'] >= 19.8))
                )
                df_zt_ts = df_m[mask_zt].copy()
                for _, row in df_zt_ts.iterrows():
                    all_zt_records.append({
                        "code": str(row['ts_code']).split('.')[0],
                        "name": str(row['name']),
                        "industry": str(row.get('industry', '-')),
                        "limit_times": 1,
                        "first_time": "",
                        "reason": f"当日涨幅 +{row['pct_chg']:.2f}%"
                    })
            else:
                for _, row in df_limit.iterrows():
                    all_zt_records.append({
                        "code": str(row.get('ts_code', '')).split('.')[0],
                        "name": str(row.get('name', '')),
                        "industry": str(row.get('industry', '-')),
                        "limit_times": int(row.get('limit_times', 1)),
                        "first_time": str(row.get('first_time', '')),
                        "reason": str(row.get('limit_amount', ''))
                    })
        except Exception as e:
            print(f"⚠️ Tushare 备用涨停计算异常: {e}")

    # ★★★ 真值校准：用 Tushare 官方 daily + stk_limit 对东财/Tushare 涨停池做补漏与连板数核验 ★★★
    if all_zt_records and MY_TOKEN and pro is not None:
        all_zt_records = reconcile_limit_ladder_with_tushare(all_zt_records, trade_date_str, pro)

    # 保存真实连板天梯数据供 Streamlit 直接读取
    if all_zt_records:
        all_zt_records.sort(key=lambda x: (-int(x.get("limit_times") or 1), str(x.get("name") or "")))
        max_h = max([r["limit_times"] for r in all_zt_records])
        _d = str(trade_date_str)
        date_disp = f"{_d[:4]}-{_d[4:6]}-{_d[6:8]}" if len(_d) == 8 and _d.isdigit() else _d
        ladder_data = {
            "date": date_disp,
            "update_time": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "total_count": len(all_zt_records),
            "max_height": max_h,
            "stocks": all_zt_records
        }
        with open(LIMIT_LADDER_PATH, "w", encoding="utf-8") as f:
            json.dump(ladder_data, f, ensure_ascii=False, indent=2)
        print(f"✅ 涨停天梯数据已保存至 {LIMIT_LADDER_PATH}，共 {len(all_zt_records)} 只标的，最高 {max_h} 连板！")
    else:
        print("::warning::三通道均未取到涨停池数据，limit_ladder.json 保持上一交易日内容")

    top_limit_stocks = all_zt_records[:15]
    return news_stream, top_limit_stocks


def _is_true_limit_up_set(pro_api, td_raw: str) -> tuple[set[str], dict[str, dict]]:
    """Return (set of ts_codes closing at official up_limit, detail map) for td_raw."""
    df_d = pro_api.daily(trade_date=td_raw, fields="ts_code,close,pre_close,pct_chg")
    df_l = pro_api.stk_limit(trade_date=td_raw, fields="ts_code,up_limit")
    if df_d is None or df_d.empty or df_l is None or df_l.empty:
        return set(), {}
    m = pd.merge(df_d, df_l, on="ts_code", how="inner")
    hits: set[str] = set()
    details: dict[str, dict] = {}
    for r in m.to_dict("records"):
        tc = str(r.get("ts_code") or "").upper()
        if tc.endswith(".BJ"):
            continue
        cl = r.get("close")
        ul = r.get("up_limit")
        pct = r.get("pct_chg")
        if pd.isna(cl) or pd.isna(ul) or float(ul) <= 0 or float(cl) <= 0:
            continue
        pct_f = float(pct) if pd.notna(pct) else 0.0
        if float(cl) >= float(ul) - 0.005 and 4.5 <= pct_f <= 21.5:
            hits.add(tc)
            details[tc] = {"close": float(cl), "up_limit": float(ul), "pct_chg": pct_f}
    return hits, details


def reconcile_limit_ladder_with_tushare(records: list[dict], trade_date_str: str, pro_api) -> list[dict]:
    """Cross-verify closing limit-ups & consecutive board counts against Tushare daily + stk_limit."""
    try:
        today_hits, today_details = _is_true_limit_up_set(pro_api, trade_date_str)
        if not today_hits:
            return records

        by_bare: dict[str, dict] = {}
        for r in records:
            b = str(r.get("code") or "").strip().split(".")[0]
            if b:
                by_bare[b] = r

        # 1. Backfill genuine closing limit-ups missed by Eastmoney/limit_list_d (e.g. closing-auction re-sealers)
        missing_ts = [tc for tc in today_hits if tc.split(".")[0] not in by_bare]
        if missing_ts:
            basic_map: dict[str, tuple[str, str]] = {}
            try:
                df_b = pro_api.stock_basic(exchange="", list_status="L", fields="ts_code,name,industry")
                if df_b is not None and not df_b.empty:
                    for tc, nm, ind in zip(df_b["ts_code"], df_b["name"], df_b["industry"]):
                        basic_map[str(tc).upper()] = (str(nm or ""), str(ind or "-"))
            except Exception:
                pass
            added = 0
            for tc in missing_ts:
                nm, ind = basic_map.get(tc, (tc.split(".")[0], "-"))
                if "ST" in nm.upper() or nm.startswith(("N", "C", "退")):
                    continue
                det = today_details[tc]
                bare = tc.split(".")[0]
                rec = {
                    "code": bare,
                    "name": nm,
                    "industry": ind,
                    "limit_times": 1,
                    "first_time": "",
                    "reason": f"日线涨停价补全(收盘{det['close']:.2f}==涨停{det['up_limit']:.2f}, +{det['pct_chg']:.2f}%)",
                }
                records.append(rec)
                by_bare[bare] = rec
                added += 1
            if added:
                print(f"🛡️ [真值校准] 补全 {added} 只收盘实封涨停价但上游涨停池漏抓的标的")

        # 2. Walk back previous trading days to compute ground-truth consecutive closing limit-up streak
        prev_days: list[str] = []
        cal_path = os.path.join("data", "trading_calendar.json")
        if os.path.exists(cal_path):
            try:
                cal = json.loads(open(cal_path, encoding="utf-8").read())
                prev_days = sorted([d for d in (cal.get("open_dates") or []) if d < trade_date_str], reverse=True)[:10]
            except Exception:
                prev_days = []
        if not prev_days:
            try:
                dt0 = datetime.datetime.strptime(trade_date_str, "%Y%m%d")
                s_start = (dt0 - datetime.timedelta(days=25)).strftime("%Y%m%d")
                df_c = pro_api.trade_cal(exchange="SSE", start_date=s_start, end_date=trade_date_str, is_open="1")
                if df_c is not None and not df_c.empty:
                    prev_days = sorted([str(d) for d in df_c["cal_date"] if str(d) < trade_date_str], reverse=True)[:10]
            except Exception:
                prev_days = []

        active: dict[str, int] = {b: 1 for b in by_bare}
        alive = set(active.keys())
        for pd_raw in prev_days:
            if not alive:
                break
            p_hits, _ = _is_true_limit_up_set(pro_api, pd_raw)
            if not p_hits:
                break
            p_bares = {tc.split(".")[0] for tc in p_hits}
            next_alive = set()
            for b in alive:
                if b in p_bares:
                    active[b] += 1
                    next_alive.add(b)
            alive = next_alive

        upgraded = 0
        for b, true_lt in active.items():
            rec = by_bare[b]
            old_lt = int(rec.get("limit_times") or 1)
            if true_lt > old_lt:
                rec["limit_times"] = true_lt
                old_reason = str(rec.get("reason") or "").strip()
                tag = f"日线连板校准:{old_lt}→{true_lt}板"
                rec["reason"] = f"{old_reason} | {tag}" if old_reason else tag
                upgraded += 1
                print(f"🛡️ [真值校准] {rec.get('name')}({b}) 连板数修正: {old_lt} → {true_lt} 板")
        if upgraded:
            print(f"✅ [真值校准] 共修正 {upgraded} 只连板数失真标的")
    except Exception as exc:
        print(f"⚠️ [真值校准] 跳过（{exc}）")
    return records

def get_valid_model_name():
    print("🔍 正在嗅探可用模型列表...")
    url = f"https://generativelanguage.googleapis.com/v1beta/models?key={GEMINI_KEY}"
    try:
        response = requests.get(url, timeout=10)
        if response.status_code == 200:
            data = response.json()
            if 'models' in data:
                for m in data['models']:
                    if 'generateContent' in m.get('supportedGenerationMethods', []):
                        return m['name']
    except: pass
    return "models/gemini-1.5-flash"

def call_gemini_dynamic(prompt):
    model_full_name = get_valid_model_name() 
    if not model_full_name.startswith("models/"): model_full_name = f"models/{model_full_name}"
    
    url = f"https://generativelanguage.googleapis.com/v1beta/{model_full_name}:generateContent?key={GEMINI_KEY}"
    headers = {'Content-Type': 'application/json'}
    payload = {"contents": [{"parts": [{"text": prompt}]}]}
    
    print(f"🔄 正在调用: {model_full_name} ...")
    response = requests.post(url, headers=headers, json=payload, timeout=30)
    if response.status_code == 200: return response.json()
    else: return None

# 修改：传入真实的交易日期
def run_ai_analysis(trade_date_str, trade_date_fmt):
    print("🧠 [3/3] Gemini AI 全盘推演 (时间熔断版)...")
    if not GEMINI_KEY: return

    news_stream, top_limit_stocks = get_akshare_data(trade_date_str)

    if not top_limit_stocks and len(news_stream) <= 1:
        print("❌ 无有效数据，放弃 AI 生成。")
        return

    prompt_text = f"""
    你是一个严谨的A股复盘助手。
    下面是【{trade_date_fmt} 交易时段(09:00-15:30)的真实盘口快讯】（已过滤掉非盘中新闻），以及【涨停龙头】。
    
    数据源：
    【盘面快讯 (Time | Content)】:
    {json.dumps(news_stream, ensure_ascii=False)}
    
    【涨停龙头】:
    {json.dumps(top_limit_stocks, ensure_ascii=False)}
    
    任务 1：提取【盘面实况时间轴】
    - **严格基于提供的快讯流**。
    - 请精选 **20条左右** 关键节点，覆盖从早盘到收盘的全过程。
    - **严禁编造**：如果快讯流里确实没有早盘数据，就只写有的部分，不要瞎编。
    - 格式：HH:MM | 事件
    
    任务 2：主线研判
    - 基于涨停股和快讯，总结今日核心题材。
    
    请输出纯 JSON (无markdown):
    {{
        "main_logic": "200字复盘。",
        "limit_reasons": [
            {{"name": "龙头名", "reason": "简析"}}
        ],
        "timeline": [
            {{"time": "HH:MM", "event": "内容"}} 
        ]
    }}
    """

    try:
        result = call_gemini_dynamic(prompt_text)
        if result:
            try:
                ai_text = result['candidates'][0]['content']['parts'][0]['text']
                ai_text = ai_text.replace("```json", "").replace("```", "").strip()
                data = json.loads(ai_text)
                
                # 记录 JSON 文件的归属日期，防止前端显示错误的时间
                data['date'] = trade_date_fmt
                
                with open(AI_RESULT_PATH, 'w', encoding='utf-8') as f:
                    json.dump(data, f, ensure_ascii=False, indent=2)
                print("✅ AI 战报生成完毕！")
            except Exception as e:
                print(f"⚠️ 解析失败: {e}")
        else:
            print("❌ 调用失败")
    except Exception as e:
        print(f"❌ 流程异常: {e}")

def update_style_analysis():
    print("⚖️ [风格] 正在恢复 1000 vs 500 数据 (目标列: spread)...")
    try:
        # 强制获取北京时间
        beijing_time = datetime.datetime.utcnow() + datetime.timedelta(hours=8)
        end_date = beijing_time.strftime("%Y%m%d")
        start_date = (beijing_time - datetime.timedelta(days=365)).strftime("%Y%m%d")
        
        df_1000 = ak.stock_zh_index_daily(symbol="sh000852") 
        df_500 = ak.stock_zh_index_daily(symbol="sh000905") 
        
        for df in [df_1000, df_500]:
            df['date'] = pd.to_datetime(df['date']).dt.date
            df.set_index('date', inplace=True)
        
        df_merge = pd.DataFrame()
        df_merge['zz1000'] = df_1000['close']
        df_merge['zz500'] = df_500['close']
        df_merge.dropna(inplace=True)
        
        mask = (df_merge.index >= pd.to_datetime(start_date).date()) & \
               (df_merge.index <= pd.to_datetime(end_date).date())
        df_merge = df_merge.loc[mask]

        idx1000_norm = df_merge['zz1000'] / df_merge['zz1000'].iloc[0]
        idx500_norm = df_merge['zz500'] / df_merge['zz500'].iloc[0]
        
        df_merge['spread'] = idx1000_norm - idx500_norm
        
        if not os.path.exists("data"):
            os.makedirs("data")
        
        csv_path = "data/index_history.csv"
        df_merge.reset_index(inplace=True)
        df_merge.to_csv(csv_path, index=False)
        print(f"✅ [成功] 风格数据已修复！已写入列 'spread' 到 {csv_path}")

    except Exception as e:
        print(f"❌ [风格] 计算失败: {e}")

if __name__ == "__main__":
    os.makedirs("data", exist_ok=True)
    
    # 获取正确的交易日，并贯穿整个流程
    trade_date_str, trade_date_fmt = get_market_data_tushare()
    
    if trade_date_str:
        run_ai_analysis(trade_date_str, trade_date_fmt)
        update_style_analysis()
    else:
        print("❌ 无法获取有效交易日，全流程终止。")
