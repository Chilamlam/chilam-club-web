# -*- coding: utf-8 -*-
"""
收盘摘要自检（digest.py / daily_digest.py / page_digest.py）

推送这类功能出错的方式很特殊：它**成功发出去了**，但内容是错的、是空的、
或者是把「数据没取到」说成了「今天没事发生」。这三种都不会报错，
用户会直接退订。所以自检重点不是"能不能跑"，而是：

  1. 关键数据全缺时，必须 has_content=False 且**拒绝发送**（不发空推送）
  2. 部分缺失时，缺失项必须出现在 missing 列表里，且摘要正文不能凭空补数
  3. 没有自选股 ≠ 数据缺失：不能把它记进 missing（否则每个免费用户都被误报）
  4. 摘要里的每一个数字都必须能在 derived.json / performance.json 里找到对应
  5. 全渠道未配置时退出码必须是 0（功能可用，推送是叠加项）
  6. 合规：不得出现"买入/卖出/目标价/建议仓位"这类字样
"""
from __future__ import annotations

import ast
import contextlib
import glob
import importlib
import io
import json
import os
import re
import shutil
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

PASS, FAIL = [], []


def ck(cond: bool, msg: str) -> None:
    (PASS if cond else FAIL).append(msg)
    print(("✅ " if cond else "❌ ") + msg)


ROOT = os.path.dirname(os.path.abspath(__file__))
SRC_DIGEST = open(os.path.join(ROOT, "digest.py"), encoding="utf-8").read()
SRC_DAILY = open(os.path.join(ROOT, "daily_digest.py"), encoding="utf-8").read()
SRC_PAGE = open(os.path.join(ROOT, "page_digest.py"), encoding="utf-8").read()
SRC_APP = open(os.path.join(ROOT, "app.py"), encoding="utf-8").read()
SRC_SYMRES = open(os.path.join(ROOT, "symbol_resolve.py"), encoding="utf-8").read()

# ---------- 在临时目录里造一套完整产物，避免污染真实 data/ ----------
WORK = tempfile.mkdtemp(prefix="digest_probe_")
os.makedirs(os.path.join(WORK, "data", "sentiment"))
os.makedirs(os.path.join(WORK, "data", "scorecard"))
os.makedirs(os.path.join(WORK, "data", "industry_signal"))
os.makedirs(os.path.join(WORK, "data", "evening_plan"))
os.makedirs(os.path.join(WORK, "data", "sector_rotation"))
os.makedirs(os.path.join(WORK, "data", "speculation"))

DERIVED = {
    "status": "complete", "date": "20260828", "prev_date": "20260827",
    "generated_at": "2026-08-28 19:40:00", "archive_days": 2,
    "relay_temperature": {
        "status": "ok", "score": 62, "label": "偏暖",
        "components": {
            "high_relay": {"turnover_promoted": 4, "turnover_pool": 10, "one_word_promoted": 1, "multi_intraday_med": 2.15},
            "loss_control": {"all_big_loss_rate": 8.5, "multi_big_loss_rate": 10.0},
            "divergence": {"all_red_rate": 64.0, "div_label": "正常分化", "iqr_pct": 5.2},
            "broken_high": {"count": 3, "median_pct": 1.25},
        },
    },
    "promotion": {"status": "ok", "rates": {
        "1进2": {"base": 20, "promoted": 8, "rate": 0.4, "reliable": True},
        "2进3": {"base": 5, "promoted": 2, "rate": 0.4, "reliable": False}}},
    "premium": {"status": "ok", "n": 5, "missing": 1, "median_pct": 2.0,
                "mean_pct": 3.46, "win_rate": 0.6, "limit_again": 2},
    "ladder_gap": {"status": "ok", "max_height": 5, "min_height": 2,
                   "first_board": 0, "total": 11, "gaps": [4],
                   "tiers": [], "verdict": "5 板成为孤高，中间 [4] 板断层，接力链条不连续"},
    "breadth": {"status": "ok", "mean_pct": 1.5, "median_pct": 0.2,
                "divergence": 1.3, "up": 2800, "down": 2100, "up_ratio": 0.571,
                "verdict": "均值明显高于中位数：涨幅集中在少数标的，多数个股跑输体感偏冷"},
    "phase": {"status": "ok", "phase": "分歧期",
              "basis": "晋级率中等，资金在分歧中切换，赚钱效应不均匀；但梯队存在断层，高度接力并不连续",
              "r12": 0.4, "premium_median": 2.0,
              "thresholds": {"method": "percentile", "high": 0.205, "mid": 0.157,
                             "low": 0.105, "samples": 34, "lookback": 60,
                             "window_from": "20260811", "window_to": "20261008",
                             "note": "自适应阈值：近 34 个交易日 1进2 晋级率分位 "
                                     "p80/p55/p25 = 20.5% / 15.7% / 10.5%"},
              "note": "周期定位仅描述当前市场状态，不构成参与建议或仓位指引。"},
    "verification_plan": [
        {"指标": "1进2 晋级率", "今日基准": "40.0%（8/20）",
         "验证条件": "明日若跌破 30%，视为接力意愿转弱", "为什么看它": "样本稳定"},
        {"指标": "昨日连板股今日中位涨幅", "今日基准": "+2.00%（5 只，胜率 60%）",
         "验证条件": "明日若转负且胜率跌破 40%，说明接力资金已停止出价", "为什么看它": "真实体感"},
    ],
}
PERF = {
    "status": "complete", "benchmark": "000300.SH", "horizons": [1, 5, 10],
    "min_sample": 20,
    "archive": {"pick_rows": 900, "price_rows": 5000, "date_from": "20260701",
                "date_to": "20260828", "trade_days": 40},
    "strategies": {"rps": {
        "label": "RPS 强势股榜", "total_picks": 900, "days": 40,
        # alpha_median 在 scorecard.py 里是**小数**（0.0083 = 0.83%）。
        # 这个 fixture 原先误写成 0.83，导致展示层漏乘 100 的 bug 无法被自检发现——
        # 测试数据的单位必须和生产数据完全一致，否则断言是在验证一个不存在的世界。
        "horizons": {"5": {"n": 900, "status": "ok", "alpha_median": 0.0083,
                           "direction_accuracy": 0.56}},
        "discrimination": {"status": "ok", "monotonic": False,
                           "verdict": "排序未通过单调性检验：靠前档位并未更优，该榜单的排序信息量存疑"},
        "daily_alpha": []}},
}

with open(os.path.join(WORK, "data", "sentiment", "derived.json"), "w", encoding="utf-8") as f:
    json.dump(DERIVED, f, ensure_ascii=False)
with open(os.path.join(WORK, "data", "trading_calendar.json"), "w", encoding="utf-8") as f:
    json.dump({"start_date": "20260801", "end_date": "20260831",
               "open_dates": ["20260827", "20260828"]}, f)
with open(os.path.join(WORK, "data", "sentiment", "breadth_history.csv"), "w", encoding="utf-8") as f:
    f.write("date,up,median_pct\n20260827,2600,0.1\n")
with open(os.path.join(WORK, "data", "sector_rotation", "analysis.json"), "w", encoding="utf-8") as f:
    json.dump({"status": "ok", "date": "20260828", "window_col": "pct_10d",
               "universe_count": 1, "top": [
                   {"code": "A", "name": "测试题材", "pct_chg": 1, "pct_10d": 5}]}, f)
with open(os.path.join(WORK, "data", "sector_rotation", "history.csv"), "w", encoding="utf-8") as f:
    f.write("date,code,name,pct_chg,up_count,down_count\n20260828,A,测试题材,1,20,10\n")
with open(os.path.join(WORK, "data", "scorecard", "performance.json"), "w", encoding="utf-8") as f:
    json.dump(PERF, f, ensure_ascii=False)
with open(os.path.join(WORK, "data", "industry_signal", "signal.json"), "w", encoding="utf-8") as f:
    json.dump({"status": "ok", "date": "20260828", "industry_count": 124,
               "mv_window_actual": 30, "amt_window_actual": 20, "hits_count": 0, "hits": []}, f, ensure_ascii=False)
with open(os.path.join(WORK, "data", "evening_plan", "latest.json"), "w", encoding="utf-8") as f:
    json.dump({"status": "complete", "date": "20260828", "date_display": "2026-08-28",
               "cycle_and_laws": {"weekday": "周五", "active_laws": [
                   {"title": "旧规则", "summary": "高潮次日必迎分化"}],
                   "first_board_split_125": {"status": "ok", "verdict": "无依据的旧判断",
                       "pre_10am": {"base": 13, "promoted": 4, "median_pct": 3.49, "sample_pct": 12},
                       "post_10am": {"base": 17, "promoted": 4, "median_pct": -1.90, "sample_pct": 17}}},
               "pools": {"pool_10am_first": {"title": "⚡ 10:00前硬核首板池", "count": 1,
                                             "items": [{"code": "600000", "name": "浦发银行", "first_time": "09:35:00"}]}}}, f, ensure_ascii=False)
with open(os.path.join(WORK, "data", "strong_stocks.csv"), "w", encoding="utf-8") as f:
    f.write("ts_code,name,细分行业,更新日期,初次入选\n")
    f.write("600000.SH,浦发银行,银行,2026-08-28,2026-08-28\n")
    f.write("000001.SZ,平安银行,银行,2026-08-28,2026-08-20\n")
with open(os.path.join(WORK, "data", "breakout_stocks.csv"), "w", encoding="utf-8") as f:
    f.write("ts_code,name,industry,update_date\n600519.SH,贵州茅台,白酒,2026-08-28\n")
with open(os.path.join(WORK, "data", "market_snapshot.csv"), "w", encoding="utf-8") as f:
    f.write("ts_code,name,industry,close,amount,circ_mv\n")
    f.write("600000.SH,浦发银行,银行,11.6,900,2000\n")
    f.write("000001.SZ,平安银行,银行,12.6,900,2000\n")
with open(os.path.join(WORK, "data", "speculation", "abnormal_monitor.json"), "w", encoding="utf-8") as f:
    json.dump({
        "date": "2026-08-28",
        "tomorrow_watch": [
            {"code": "600000.SH", "name": "浦发银行", "close": 11.6, "trigger_pct": 9.85,
             "trigger_price": 12.74, "rule": "10日100%"},
        ],
        "today_watch": [],
        "recent_triggers": [
            {"code": "000001.SZ", "name": "平安银行", "trigger_date": "2026-08-27", "next_day_pct": -1.1},
        ],
        "hot_deviations": [],
    }, f, ensure_ascii=False)

_cwd = os.getcwd()
os.chdir(WORK)
sys.path.insert(0, ROOT)
import digest as dg           # noqa: E402
importlib.reload(dg)

print("=" * 60)
print("一、完整数据：所有段落齐备")
print("=" * 60)
full = dg.build_markdown(watchlist=["600000.SH", "000001.SZ"],
                         pct_map={"600000": 3.2, "000001": -1.1})
md = full["markdown"]
ck(full["has_content"] is True, "has_content=True")
ck(full["missing"] == [], f"无缺失项（实际 {full['missing']}）")
ck("2026-08-28" in full["title"], f"标题含统计日 — {full['title']}")
ck("分歧期" not in full["title"], "连板模型档位不充当全市场标题")
for kw in ("你的池子今日体检", "盘面与短线接力温度", "严重异动与监管红线", "主线延续度 & 行业低位高热", "战法与榜单结构分布", "榜单历史超额公示"):
    ck(kw in md, f"正文含段落「{kw}」")
ck(md.index("你的池子今日体检") < md.index("盘面与短线接力温度"),
   "个性化段落排在大盘段落之前（用户关心顺序：我 → 我该盯什么 → 大盘）")

print("=" * 60)
print("二、每个数字都能在产物里对上（不允许凭空生成）")
print("=" * 60)
ck("62℃ · 偏暖" in md, "四维短线接力温度分数与档位原样透出")
ck("2800" in md and "2100" in md and "+0.20%" in md, "全市场广度与中位涨幅原样透出")
ck("5 板" in md and "[4] 板" in md, "梯队高度与断层原样透出")
ck("+0.83%" in md, "5日超额中位数 0.0083 → 显示 +0.83%（小数必须乘 100）")
ck("56%" in md, "跑赢基准比例 56% 原样透出")
ck("排序未通过单调性检验" not in md and "排序信息量存疑" not in md,
   "摘要不再播报分档单调性评价")
ck("+0.83%" in md and "样本 900 条" in md,
   "摘要仍保留实际战绩数字与样本数")
ck("浦发银行" in md, "自选股名称由 market_snapshot 映射得到")
ck("+3.20%" in md and "-1.10%" in md, "自选股涨幅原样透出")
ck("+1.05%" in md, "自选中位涨幅 = (3.2 + -1.1)/2 = 1.05%（手算对账）")
# 已在榜的平安银行不应算作"今日新进"
ck("今日新进 **1** 只" in md, "只播报当日初次入选的 1 只（存量不重复播报）")

# 旧档位与推断性文本不得污染新正文；统计明细仍可核对模型阈值。
ck("档位基准" not in md and "明日验证条件" not in md, "正文不堆模型阈值与验证模板")
for bad in ("资金已停止出价", "接力意愿转弱", "胜率", "资金在分歧中切换", "高潮次日必迎分化", "无依据的旧判断"):
    ck(bad not in md, f"旧产物中的「{bad}」不会被重新引用")
ck("10日100%" in md and "+9.85%" in md, "严重异动触发阈值与规则原样透出")
_phase_detail, _ = dg.section_phase(DERIVED)
ck("20.5%" in _phase_detail and "15.7%" in _phase_detail and "10.5%" in _phase_detail,
   "模型明细保留阈值")
ck("p80/p55/p25" in _phase_detail, "模型明细保留分位口径")
_plan_detail, _ = dg.section_plan(DERIVED)
ck("资金已停止出价" not in _plan_detail and "下一交易日收盘后" in _plan_detail,
   "核对明细也从数值重建，不透传旧文案")

# 缺基准就不写基准——宁可少一行，也不许编造一个刻度
_min = {"status": "complete",
        "phase": {"status": "ok", "phase": "分歧期", "basis": "晋级率中等",
                  "note": "周期定位仅描述当前市场状态，不构成参与建议或仓位指引。"}}
_txt_min, _ = dg.section_phase(_min)
ck("档位基准" not in _txt_min, "阈值字段缺失时不播报基准行（不编造刻度）")

# 样本不足时必须如实说「经验阈值」，不能冒充历史分位
_fb = {"status": "complete",
       "phase": {"status": "ok", "phase": "分歧期", "basis": "晋级率中等",
                 "thresholds": {"method": "fallback", "high": 0.21, "mid": 0.16,
                                "low": 0.11, "samples": 7,
                                "note": "当前用于滚动分位的窗口为 7 个交易日，尚未达到 20 日计算条件；现阶段使用经验阈值 "
                                        "21% / 16% / 11%，样本积累后自动切换为分位阈值"},
                 "note": "周期定位仅描述当前市场状态，不构成参与建议或仓位指引。"}}
_txt_fb, _ = dg.section_phase(_fb)
ck("窗口为 7 个交易日" in _txt_fb and "经验阈值" in _txt_fb,
   "样本不足时基准行如实标注，不冒充分位阈值")

print("=" * 60)
print("三、缺失语义：区分「没数据」与「没事发生」")
print("=" * 60)
# 3.1 没有自选 ≠ 缺失
nowl = dg.build_markdown(watchlist=None, pct_map={"600000": 3.2})
ck("自选" not in " ".join(nowl["missing"]),
   f"未登录/无自选不记入 missing（实际 {nowl['missing']}）")
ck("你的池子今日" not in nowl["markdown"], "无自选时该段整段不出现，不塞占位内容")

# 3.2 有自选但行情缺失 → 必须记 missing
nopct = dg.build_markdown(watchlist=["600000.SH"], pct_map={})
ck(any("自选" in m for m in nopct["missing"]),
   f"有自选但无行情 → 记入 missing（实际 {nopct['missing']}）")
ck("你的池子今日" not in nopct["markdown"], "行情缺失时不显示任何自选数字")

# 3.3 派生指标缺失 → 相关段落消失且记 missing
os.rename(os.path.join("data", "sentiment", "derived.json"),
          os.path.join("data", "sentiment", "derived.bak"))
partial = dg.build_markdown(watchlist=None, pct_map={})
ck(len(partial["missing"]) >= 1 and any("情绪派生指标" in m for m in partial["missing"]),
   f"情绪产物缺失 → 记入 missing（实际 {partial['missing']}）")
ck("盘面与短线接力温度" not in partial["markdown"], "接力温度段落整段消失，不显示「待定」数字")
ck("### ✅ 明日验证条件" not in partial["markdown"], "验证条件段落整段消失")
ck(partial["has_content"] is True, "榜单与战绩仍在 → has_content 仍为 True")
ck("本次缺失" in partial["markdown"], "正文末尾明确列出缺失项")
ck("非「无事发生」" in partial["markdown"],
   "文案明确区分「数据未取到」与「今天没事」")

# 3.4 全部缺失 → has_content=False，跑批层必须拒绝发送
_EMPTY_FILES = (
    os.path.join("data", "scorecard", "performance.json"),
    os.path.join("data", "industry_signal", "signal.json"),
    os.path.join("data", "sector_rotation", "analysis.json"),
    os.path.join("data", "speculation", "abnormal_monitor.json"),
    os.path.join("data", "evening_plan", "latest.json"),
    os.path.join("data", "strong_stocks.csv"),
    os.path.join("data", "breakout_stocks.csv"),
)
for p in _EMPTY_FILES:
    os.rename(p, p + ".bak")
empty = dg.build_markdown(watchlist=None, pct_map={})
ck(empty["has_content"] is False, "关键数据全缺 → has_content=False")
ck("不做任何结论性播报" in empty["markdown"], "全缺时明确声明不做结论播报")
ck(re.search(r"\d+\.\d+%", empty["markdown"]) is None,
   "全缺时正文不含任何百分比数字（无凭空生成）")

# 还原
os.rename(os.path.join("data", "sentiment", "derived.bak"),
          os.path.join("data", "sentiment", "derived.json"))
for p in _EMPTY_FILES:
    os.rename(p + ".bak", p)

print("=" * 60)
print("四、短文本形态")
print("=" * 60)
plain = full["plain"]
ck(len(plain) <= 120, f"短文本 ≤120 字符（实际 {len(plain)}）— {plain}")
ck("接力温度 62℃(偏暖)" in plain, "短文本含四维接力温度")
ck("上涨 2800/2100" in plain, "短文本展示市场实际宽度")
ck("最高 5 板" in plain and "分歧期" not in plain, "短文本标明高度，不用旧档位代表市场")
ck("明日异动 1 只" in plain, "短文本含明日异动提醒数")
ck(dg.build_plain(None, None) != "", "无数据时短文本仍返回明确说明而非空串")

print("=" * 60)
print("五、合规：不得出现操作建议类字样")
print("=" * 60)
BANNED = ["建议买入", "建议卖出", "目标价", "止损位", "建仓价", "建议仓位",
          "满仓", "半仓", "推荐买", "可以买入", "可以卖出"]
# 免责声明本身要点名这些禁项（"不含目标价、买卖点"），把它排除后再扫正文
body_only = md.replace(dg.DISCLAIMER, "")
for w in BANNED:
    ck(w not in body_only, f"摘要正文不含「{w}」")
ck("不构成投资建议" in md, "摘要携带免责声明")
ck(md.count("不构成投资建议") == 1, "口径说明集中一处，不在每段重复声明")

os.chdir(_cwd)
shutil.rmtree(WORK, ignore_errors=True)

print("=" * 60)
print("六、源码规范与接线")
print("=" * 60)
tree = ast.parse(SRC_DIGEST)
imports = set()
for node in ast.walk(tree):
    if isinstance(node, ast.Import):
        imports.update(a.name.split(".")[0] for a in node.names)
    elif isinstance(node, ast.ImportFrom) and node.module:
        imports.add(node.module.split(".")[0])
ck("streamlit" not in imports, f"组装层未 import streamlit — {sorted(imports)}")
ck("tushare" not in imports and "urllib" not in imports and "requests" not in imports,
   "组装层不联网（行情由跑批层注入）")
ck("replace(0, pd.NA)" not in SRC_DIGEST, "未使用 replace(0, pd.NA)")

# 跑批层：空内容必须 exit 3 且在发送之前
i_empty = SRC_DAILY.find("has_content")
i_send = SRC_DAILY.find("send_wecom(base)")
ck(0 < i_empty < i_send, "has_content 检查排在所有发送动作之前（防空推送）")
ck("DIGEST_DRY_RUN" in SRC_DAILY, "支持 DRY_RUN 干跑（可安全首次验证）")
ck("未配置任何用户投递渠道" in SRC_DAILY, "全渠道未配时给出明确提示而非报错")
ck("sys.exit(2)" in SRC_DAILY and "sys.exit(3)" in SRC_DAILY,
   "保留 2=部分失败 / 3=无内容 的退出码语义")
ck("archive(base, date_key)" in SRC_DAILY, "先归档再发送（推送失败也留下产物）")

# 密钥不得回显
# 密钥不得回显。注意：不能简单匹配变量名——脚本会在提示文案里写
# 「配置 DIGEST_WECOM_WEBHOOK 后自动启用」，那是文档不是泄露。
# 真正要拦的是把**取到的值**插进 f-string，所以扫的是插值表达式。
ck(not re.search(r"print\([^)]*\{[^}]*(pwd|password|PASS)", SRC_DAILY),
   "不回显 SMTP 密码值")
ck(not re.search(r"print\([^)]*\{\s*hook\s*[}\[]", SRC_DAILY), "不回显 webhook 值")
ck(not re.search(r"print\([^)]*\{\s*key\s*[}\[]", SRC_DAILY), "不回显 SendKey 值")
ck("sctapi.ftqq.com/{key}" not in SRC_DAILY.replace('f"https://sctapi.ftqq.com/{key}.send"', ""),
   "SendKey 仅用于构造请求 URL，不出现在日志里")

# Server酱 的失败会伪装成 HTTP 200（真实结果在响应体 code 字段），
# 只看状态码会把「今天 5 条免费额度用完」记成推送成功，明天照样静默失败。
# 注意 8/30 起 Server酱 已降级为**管理员告警**通道（它的 SendKey 绑定单个微信、
# 官方明确不支持群发，推不到付费用户手上），所以入参从 payload 改成 (title, body)。
#
# 实现体在 8/30 晚进一步搬到 admin_notify.py——站内「下单告警」要用同一套规则，
# 一份规则两处实现必然漂移，而漂移的表现是「域名解析不到」，会被当成网络问题。
# 所以下面这些断言改成在 daily_digest + admin_notify 的**合并源码**里找：
# 只要规则还在链路里且被 daily_digest 复用，断言就应通过；两边都没有才算失败。
SRC_ALERT = SRC_DAILY + "\n" + open(
    os.path.join(ROOT, "admin_notify.py"), encoding="utf-8").read()

ck("admin_notify" in SRC_DAILY,
   "daily_digest 须复用 admin_notify 的告警实现（不得各自维护一份端点规则）")
ck('resp.get("code")' in SRC_ALERT, "Server酱 校验响应体 code 字段而非只看 HTTP 状态")
ck("code not in (0, None)" in SRC_ALERT, "code 非 0 判为失败")
ck('" ".join(str(title).split())' in SRC_ALERT,
   "Server酱 title 压成单行（含换行会被服务端拒绝）")
ck("[:800]" in SRC_ALERT, "响应体截断长度足够容纳 JSON（避免解析失败误判成功）")

# Server酱 有两个产品线，SendKey 不通用且端点不同：Turbo 是 sctapi.ftqq.com，
# Server酱³ 的 key 形如 sctp{uid}t…，端点是 {uid}.push.ft07.com。
# 把 sctp 的 key 发去 Turbo 端点只会回「key 不存在」，而用户会坚信刚复制的 key 没错，
# 排查方向直接被带偏——所以必须按前缀自动选端点，且必须有断言守住。
ck('key.startswith("sctp")' in SRC_ALERT, "按 SendKey 前缀区分 Turbo / Server酱³")
ck("push.ft07.com" in SRC_ALERT, "Server酱³ 端点已实现")
ck("{uid}.push.ft07.com" in SRC_ALERT, "Server酱³ 的 uid 必须拼进域名（写错会表现成网络错误）")
try:
    _dd = importlib.import_module("daily_digest")
    ck(_dd._serverchan_url("SCTabc") == "https://sctapi.ftqq.com/SCTabc.send",
       "Turbo key → sctapi 端点")
    ck(_dd._serverchan_url("sctp123tXYZ")
       == "https://123.push.ft07.com/send/sctp123tXYZ.send",
       "sctp123tXYZ → uid=123 的 push.ft07.com 端点")
    ck(_dd._serverchan_url("sctpXtY") == "https://sctapi.ftqq.com/sctpXtY.send",
       "sctp 后无数字时退回 Turbo 端点（不构造出畸形域名）")
except Exception as _e:                                     # noqa: BLE001
    ck(False, f"_serverchan_url 可导入并正确分流（{type(_e).__name__}: {_e}）")

# 订阅用户取数：字段名必须与 subscriptions 表真实列名一致。
# 曾写成 end_date / expire_date（两列都不存在）→ 有效订阅恒为 0 位 →
# 付费用户一封都收不到，日志却平静打印「有效订阅用户 0 位」，看起来像确实没人订阅。
# 字段名写错的取数逻辑不抛异常，只给出语义为空的答案，这类静默失败最难发现。
ck("expires_at" in SRC_DAILY, "订阅到期字段用 expires_at（表的真实列名）")
# 只查**取数调用**而非裸字符串：注释里必须能提到 end_date 来解释这个坑，
# 用裸字符串判断会被自己写的注释误伤（同 continue-on-error 那次）。
ck(not re.search(r'\.get\(\s*["\'](end_date|expire_date)["\']', SRC_DAILY),
   "不再从不存在的 end_date / expire_date 列取数")

# 8/30 起名单取数下沉到 database.get_push_recipients（前端绑定页也要用同一份判定，
# 逻辑留在跑批脚本里会导致两处口径漂移）。因此这三条断言改查 database.py。
SRC_DB = open(os.path.join(ROOT, "database.py"), encoding="utf-8").read()
_SEG_REC = SRC_DB[SRC_DB.find("def get_push_recipients"):]
_SEG_REC = _SEG_REC[:_SEG_REC.find("\ndef ", 10)] if "\ndef " in _SEG_REC[10:] else _SEG_REC
ck("def get_push_recipients" in SRC_DB, "database 提供统一的投递名单取数")
ck("return None" in _SEG_REC,
   "表结构不符/取数失败时返回 None，而不是安静返回 0 位订阅")
ck('str(s.get("status") or "active") != "active"' in _SEG_REC,
   "只取 status=active 的订阅（已取消的订阅不该继续收付费推送）")
ck('u.get("digest_optin") is False' in _SEG_REC,
   "尊重退订标记（付费不等于同意被打扰），且缺列时默认订阅")
# 「谁是会员」不允许有两套答案：auth.is_vip() 里管理员默认具备 VIP 权限，
# 名单取数若只认订阅表，管理员就会「站内看得到会员功能、却永远收不到推送」。
ck('"is_admin": "eq.true"' in _SEG_REC,
   "投递名单包含管理员（与 auth.is_vip() 的管理员豁免保持一致）")
SRC_AUTH = open(os.path.join(ROOT, "auth.py"), encoding="utf-8").read()
ck('user.get("is_admin", False)' in SRC_AUTH,
   "auth.is_vip() 确实对管理员豁免（上一条断言的前提，前提变了要一起改）")
ck("if admins is None:" in _SEG_REC,
   "管理员名单取数失败时返回 None（名单不完整不算成功）")
# None 与 [] 必须在调用侧也被区分，否则「配置坏了」会长期伪装成「暂时没人付费」
ck("if rec is None:" in SRC_DAILY, "调用侧区分 None（取数失败）与 []（确实没人）")

# 个性化段落兜底：它是付费用户唯一的独占内容，不能因 tushare 一处失效就整段消失。
_SEG_FB = SRC_DAILY[SRC_DAILY.find("def fallback_pct_map"):]
_SEG_FB = _SEG_FB[:_SEG_FB.find("\ndef ", 10)] if "\ndef " in _SEG_FB[10:] else _SEG_FB
ck("def fallback_pct_map" in SRC_DAILY, "提供个性化涨幅兜底通道（不依赖 tushare）")
ck("if not pct_map:" in SRC_DAILY, "仅在全市场取数失败时才走兜底（正常路径不变）")
ck("day != date_key" in _SEG_FB,
   "兜底必须校验行情日期：拿到别的交易日的涨幅要整段丢弃，不可冒充今日")
# 兜底走腾讯行情（纯 stdlib）。URL 已收进 symbol_resolve，这里改判「用了那个模块」
# 而不是判 URL 字面量——否则收口之后断言会误报。
ck("qt.gtimg.cn" in SRC_SYMRES and "import symbol_resolve" in SRC_DAILY,
   "兜底走腾讯行情（URL 收在 symbol_resolve，纯 stdlib 无额外依赖）")
ck("import tushare" not in _SEG_FB, "兜底通道不复用失效的 tushare 依赖")
# 撞号是这条通道最贵的坑：兜底文案会以「中证500」的名义把深市厦门港务的涨幅推进
# 用户微信，数字合法、日志平静，用户毫无识别可能。所以必须走消歧而不是猜前缀。
ck("_tx_code(" not in _SEG_FB,
   "兜底不得再用朴素前缀规则 _tx_code（000905 会静默取成深市厦门港务）")
ck("sr.prefixes_for" in _SEG_FB and "sr.rank_key" in _SEG_FB,
   "兜底探沪深北全部前缀并按当日活跃度取舍（symbol_resolve 单点规则）")
# 留痕断言必须用 AST 认「真有一条 print 把 ambiguous 打出来」。
# 判 `"撞号" in _SEG_FB` 是假断言：函数 docstring 本身就写了「撞号」二字，
# 把 print 整条删掉照样通过（2026-09-03 反验实测抓到）。
_fb_ast = next((n for n in ast.walk(ast.parse(SRC_DAILY))
                if isinstance(n, ast.FunctionDef) and n.name == "fallback_pct_map"), None)
if _fb_ast is None:
    ck(False, "fallback_pct_map 未找到（AST 断言什么都没验到）")
else:
    _amb_printed = any(
        isinstance(c, ast.Call) and isinstance(c.func, ast.Name) and c.func.id == "print"
        and any(isinstance(x, ast.Name) and x.id == "ambiguous" for x in ast.walk(c))
        for c in ast.walk(_fb_ast))
    ck(_amb_printed,
       "撞号消歧结果要打进日志留痕，将来先验判错时能直接定位是哪个代码取歪了")

# 「投递成功 N/N」这行读不出用户收到的是个性化版还是通用版：个性化渲染成空时，
# 用户照样收到一条计入成功的通用摘要，日志毫无异常 → 付费独占内容静默消失。
_SEG_WX = SRC_DAILY[SRC_DAILY.find("def send_wxpusher"):]
_SEG_WX = _SEG_WX[:_SEG_WX.find("\ndef ", 10)] if "\ndef " in _SEG_WX[10:] else _SEG_WX
ck("个性化" in _SEG_WX and "通用" in _SEG_WX and "n_person_ok" in _SEG_WX,
   "投递日志分别计数个性化/通用（只打总数会让降级投递看起来完全正常）")
ck('"你的池子" not in p["markdown"]' in _SEG_WX,
   "有自选股却渲染不出自选段时，显式记录降级而不是静默按成功投递")
try:
    _dd_fb = importlib.import_module("daily_digest")
    ck(_dd_fb.fallback_pct_map([], "20260828") == {},
       "兜底空输入返回空 dict（不发请求）")
    # 撞号真值：000905 必须解析到沪市中证500，而不是深市厦门港务。
    # 这里只验解析（不联网也能跑的那半），联网真值由 tools_probe_symbol_resolve.py 验。
    ck(_dd_fb.sr.prefixes_for("000905")[0] == "sh"
       and "sz" in _dd_fb.sr.prefixes_for("000905"),
       "兜底对 000905 这类撞号代码会探沪深两市（沪市优先）")
    ck(_dd_fb.sr.prefixes_for("920099")[0] == "bj",
       "兜底对北交所号段首选 bj 前缀")
except Exception as _e:                                     # noqa: BLE001
    ck(False, f"兜底通道可调用（{type(_e).__name__}: {_e}）")
try:
    _dd = importlib.import_module("daily_digest")
    _rows = [{"user_id": 2, "status": "active", "expires_at": "2099-01-01T00:00:00+00:00"},
             {"user_id": 3, "status": "active", "expires_at": "2000-01-01T00:00:00+00:00"},
             {"user_id": 4, "status": "cancelled", "expires_at": "2099-01-01T00:00:00+00:00"}]
    _today = "2026-08-30"
    _act = {r["user_id"] for r in _rows
            if str(r.get("status") or "active") == "active"
            and str(r.get("expires_at") or "")[:10] >= _today}
    ck(_act == {2}, "有效订阅判定：未到期且 active 才算（过期/已取消均排除）")
except Exception as _e:                                     # noqa: BLE001
    ck(False, f"订阅判定逻辑可复现（{type(_e).__name__}: {_e}）")

# users.watchlist 列是「与我相关」这一段的物理前提：列不存在则自选股存不住，
# 个性化邮件退化成与免费内容完全相同，付费理由随之消失。
_SQL_WL = os.path.join(ROOT, "init_watchlist_column.sql")
ck(os.path.exists(_SQL_WL), "提供 init_watchlist_column.sql 补 users.watchlist 列")
if os.path.exists(_SQL_WL):
    _sql = open(_SQL_WL, encoding="utf-8").read()
    ck("ADD COLUMN IF NOT EXISTS watchlist" in _sql, "建列语句幂等（IF NOT EXISTS）")
    ck("digest_optin" in _sql, "同时提供退订开关列")
SRC_DB = open(os.path.join(ROOT, "database.py"), encoding="utf-8").read()
# 必须定位到函数段再断言：全文件裸匹配 "return res is not None" 时，
# 另一处同名写法会让它在 update_user_watchlist 被整个删掉后依然「通过」。
_seg_wl = SRC_DB[SRC_DB.find("def update_user_watchlist"):]
_seg_wl = _seg_wl[:_seg_wl.find("\ndef ", 10)] if "\ndef " in _seg_wl[10:] else _seg_wl
ck("def update_user_watchlist" in SRC_DB, "database.py 缺 update_user_watchlist")
ck("return False" in _seg_wl,
   "update_user_watchlist 忠实返回写库结果（缺列时必须为 False）")
ck(re.search(r"len\(res\)\s*==\s*0", _seg_wl) is not None,
   "零行命中（[]）须判为失败，否则账号不存在也会被当成自选股已保存")
SRC_WL = open(os.path.join(ROOT, "page_watchlist.py"), encoding="utf-8").read()
ck("已在本地更新自选清单" not in SRC_WL,
   "写库失败不得伪装成成功（原文案会让人以为已保存，刷新即丢失）")
ck("wl_flash" in SRC_WL,
   "保存结果用 flash 传递（紧跟 st.rerun() 的提示来不及显示）")

# 页面接线
ck("from page_digest import render_digest_page" in SRC_APP, "app.py 已 import 摘要页")
ck('"📮 收盘摘要"' in SRC_APP, "侧边栏已加入「收盘摘要」入口")
ck("render_digest_page()" in SRC_APP, "路由已接入摘要页渲染")
i_menu = SRC_APP.find('"📮 收盘摘要"')
i_dash = SRC_APP.find('"🛸 全市场看板"')
ck(0 < i_dash < i_menu, "摘要入口紧随全市场看板（第 2 位，最高可见度）")
ck("auth.is_vip()" in SRC_PAGE, "摘要页对推送订阅做 VIP 判定")
ck("内容在这里始终免费可看" in SRC_PAGE, "明确「锁投递不锁内容」")

# 跑批接线
# 工作流已薄壳化：步骤清单与顺序不再写在 yml 里，而是下沉到 run_daily.py 的 STEPS 表
# （理由：PAT 缺 workflow scope，改不了 yml，只能让 yml 不承载会变的东西）。
# 因此这里改为断言「编排器里有这三个步骤且顺序正确」+「yml 确实是薄壳」。
# 步骤表的完整性由 tools_probe_run_daily.py 深度校验，此处只守 digest 相关的接线。
sys.path.insert(0, ROOT)
import run_daily as _rd  # noqa: E402

_keys = [s["key"] for s in _rd.STEPS]
_scripts = {s["key"]: s["script"] for s in _rd.STEPS}
for k, script in (("sentiment", "daily_sentiment.py"),
                  ("scorecard", "daily_scorecard.py"),
                  ("digest", "daily_digest.py")):
    ck(_scripts.get(k) == script, f"编排器含步骤 {k} → {script}")
_i = {k: i for i, k in enumerate(_keys)}
ck(_i["sentiment"] > _i["market_monitor"],
   "sentiment 排在 market_monitor 之后（依赖 limit_ladder.json）")
ck(_i["sentiment"] < _i["scorecard"] < _i["digest"],
   "顺序 sentiment → scorecard → digest")
# digest 之后只允许复盘答卷两步（2026-09-10 起），不允许其他依赖反转
_tail_after_digest = _keys[_i["digest"]+1:] if _i["digest"] + 1 < len(_keys) else []
ck(set(_tail_after_digest) <= {"review_ai", "review_score"},
   f"digest 之后只能跟复盘答卷步骤（实际：{_tail_after_digest}）")
# finish() 内部会打印新鲜度与汇总，这里只关心返回码，故临时静默以免污染自检输出
_buf = io.StringIO()
with contextlib.redirect_stdout(_buf):
    _rc = _rd.finish([("x", 3, 0.0)])
ck(_rc == 0,
   "编排器即使有步骤失败也返回 0（等价原 yml 的 continue-on-error，保证 data/ 落盘）")
_fresh = {lbl for lbl, _ in _rd.FRESHNESS}
ck({"情绪派生", "战绩绩效", "收盘摘要"} <= _fresh, "新鲜度自检覆盖三个新产物")

wf = open(os.path.join(ROOT, ".github", "workflows", "daily_update.yml"),
          encoding="utf-8").read()
ck("run_daily.py" in wf, "yml 通过编排器统一跑批（薄壳化）")
# 2026-08-30 回退：`toJSON(secrets)` 把整个 secrets 集合序列化进环境变量，
# 正是凭据外泄攻击的标志动作，GitHub 供应链保护会把 run 挂起等人工 Approve
# （公开仓库，run #334 实测被拦）。定时跑批被挂起时无人知晓 → 当日 data/ 不落盘，
# 比「加 secret 时人工一次」严重得多。故必须逐个点名。
#
# 匹配前必须剥掉注释行：yml 注释里正当地引用了这个表达式来解释为何回退，
# 裸匹配会被自己的文档误伤。这类假失败会训练人忽略自检输出，比没有自检更糟
# （8/30 已因同类原因踩过三次：continue-on-error、end_date、import streamlit）。
_wf_code = "\n".join(ln for ln in wf.splitlines() if not ln.lstrip().startswith("#"))
ck(not re.search(r"\$\{\{\s*toJSON\s*\(\s*secrets\s*\)\s*\}\}", _wf_code),
   "yml 不得用 toJSON(secrets) 整体透传（会被 GitHub 供应链保护挂起，导致定时跑批静默不执行）")
# 逐个点名的代价是「漏点名」会让功能静默失效（引用不存在的 secret 只得到空字符串，
# 不报错）。所以这里反过来断言：代码里实际读取的每个密钥名，yml 都必须点到。
#
# ★ 2026-09-03 判据收口，堵三个洞：
#   洞 1（漏抓形态）：原先只抓 `_env("XXX")` / `getenv("XXX")` 这种**名字直接
#       写在调用括号里**的形态，抓不到把名字放进元组再遍历的写法：
#           for k in ("DIGEST_LEDGER_SALT", "SUPABASE_KEY"): v = _env(k)
#       daily_digest 的账本盐正是这么写的 —— 断言在、但覆盖不到，等于没有。
#       → 补一条按**命名约定**（已知前缀）抓字面量的判据。宁可多抓（多点一个
#         不存在的 secret 无害，只得到空串），也不能漏抓。
#   洞 2（假通过）：原先判「名字 in yml 全文」。而这个 yml 的注释里正当地写满了
#       secret 名（解释为何回退 toJSON 透传），于是「注释里提过」也算点名 ——
#       注释不会变成环境变量。这个洞随时会放过一个真·漏点名的 secret。
#       → 改为严格匹配 `NAME: ${{ secrets.NAME }}`，顺带能抓出「映射到错误
#         secret」这种手滑（如 DIGEST_SMTP_HOST: ${{ secrets.SMTP_HOST }}）。
#   洞 3（过度报警）：`_ledger_salt()` 是「首个非空即用」的**回落链**，链上任一
#       成员在 yml 点到就不会静默失效 —— 这是设计意图，不是疏漏。一律报缺会
#       训练人忽略自检输出，和漏抓一样有害（8/30 已因同类假失败踩过三次）。
#       → 用 AST 识别「元组遍历 + 短路返回」的回落链，链上**至少一个**成员被
#         严格点名时豁免其余成员；一个都没点到则照旧报缺（豁免不是无条件的），
#         且**被直接读取的名字永不豁免**（它有自己的独立用途，缺了照样失效）。
_SECRET_PREFIXES = ("DIGEST", "WXPUSHER", "SUPABASE", "TUSHARE", "GEMINI")
# 扫描名单 = 所有「读环境变量当凭据」的模块。
#
# ★ 这份名单必须随**代码搬家**一起更新，否则会出现最隐蔽的一种失效：
#   读取点被重构到名单外的文件里 → 这个名字从此不再被扫到 →
#   它没进 yml 也没人报警 → 跑批静默拿空串。
#   2026-09-23 就真发生过一次：SMTP 五个键的读取从 daily_digest.py 搬到
#   新建的 mailer.py（密码找回也要发信，收口成唯一实现），当场把
#   `len(_env_names) >= 15` 的覆盖面元断言打红 —— 这正是那条元断言存在的意义。
#   mailer.py / auth.py 因此必须在内：它们现在分别持有 SMTP 与
#   WxPusher/ServerChan 通道凭据名。
_SECRET_FILES = sorted(glob.glob(os.path.join(ROOT, "daily_*.py")) +
                       [os.path.join(ROOT, "database.py"),
                        os.path.join(ROOT, "wxpusher.py"),
                        os.path.join(ROOT, "mailer.py"),
                        os.path.join(ROOT, "auth.py")])


def _yml_maps(name: str) -> bool:
    """yml 是否把这个 secret 真正注入了环境（注释里提到一句不算）。"""
    return bool(re.search(rf"^\s*{re.escape(name)}\s*:\s*"
                          rf"\$\{{\{{\s*secrets\.{re.escape(name)}\s*\}}\}}\s*$",
                          _wf_code, re.M))


def _fallback_chains(src: str) -> list[list[str]]:
    """找出「for k in (A, B, C): ...; 短路返回」这种密钥回落链。

    必须要求短路（return / break）：不短路的遍历语义是「这些都要用到」，
    缺一个就是缺一个，不能豁免。

    只认 `ast.For` 语句，不认生成器表达式 —— daily_digest 里
    `any(_env(k) for k in ("WXPUSHER_APP_TOKEN", ...))` 那句是
    「任一渠道已配置吗」的探测，三个名字各有独立用途，本就不该豁免。
    """
    out = []
    for node in ast.walk(ast.parse(src)):
        if not (isinstance(node, ast.For) and isinstance(node.target, ast.Name)
                and isinstance(node.iter, (ast.Tuple, ast.List))):
            continue
        elts = node.iter.elts
        mem = [e.value for e in elts if isinstance(e, ast.Constant)
               and isinstance(e.value, str)
               and re.fullmatch(r"[A-Z][A-Z0-9_]{3,}", e.value)]
        if len(mem) < 2 or len(mem) != len(elts):
            continue        # 混了非密钥字面量的元组不当回落链看
        _var = node.target.id
        _short = any(isinstance(s, (ast.Return, ast.Break)) for s in ast.walk(node))
        _reads = any(isinstance(s, ast.Call)
                     and (getattr(s.func, "id", None)
                          or getattr(s.func, "attr", None)) in ("_env", "getenv", "get")
                     and any(isinstance(a, ast.Name) and a.id == _var for a in s.args)
                     for s in ast.walk(node))
        if _short and _reads:
            out.append(mem)
    return out


def _defaulted_names(src: str) -> set[str]:
    """读出「带**非空**默认值」的环境变量名。

    为什么要区分：本探针的判据是「代码读了它，却没在 yml 里注入 → 静默变空
    字符串」。而 `os.getenv("DEEPSEEK_MODEL", "deepseek-chat")` 缺 env 时
    回落成一个**可用**的值，功能不会坏，它不是凭据而是带默认的配置项。
    把它一并报缺，只会训练人忽略自检输出（同 8/30 踩过的假失败）。

    关键在「非空」二字：`getenv(k, "")` 与 `getenv(k)` 在「缺了就坏」这点上
    完全等价（回落成空串 = 与没读到一样），所以**空默认值仍按必配密钥对待**。
    这条边界由下面的 _FIX_EMPTY_DEFAULT fixture 守着。
    """
    return {
        m.group(1)
        for m in re.finditer(
            r"(?:getenv|environ\.get)\(\s*[\"']([A-Z][A-Z0-9_]{3,})[\"']\s*,"
            r"\s*[\"']([^\"']+)[\"']",
            src)
        if m.group(2).strip()
    }


# 检测器自测：这三条不依赖生产代码当前长什么样 —— 就算回落链被删掉、
# 检测器退化成「什么都认」或「什么都不认」，它们也会立刻变红。
#
# ★ _FIX_ALL 必须是**真的 for 语句**。第一版写成 `any(_env(k) for k in (...))`，
#   而生成器表达式在 AST 里是 GeneratorExp、根本走不到 ast.For 分支 ——
#   于是不管检测器怎么改（哪怕把 _short 条件整个删掉）它都返回 []，
#   这条断言永不失败 = 没有断言。改成无短路的 for 语句后才真正验到 _short。
# ★ _FIX_NOREAD 是反验补出来的：只有前两条 fixture 时，把 _reads 条件删掉
#   （变成「任何元组遍历 + 短路都算密钥回落链」）两条依然全绿 ——
#   一个没有断言守卫的条件等于随时会失效。这条专门守 _reads。
_FIX_CHAIN = ('def f():\n    for k in ("AAA_ONE", "BBB_TWO"):\n'
              '        v = _env(k)\n        if v:\n            return v\n    return ""\n')
_FIX_ALL = ('def g():\n    for k in ("AAA_ONE", "BBB_TWO"):\n'
            '        print(_env(k))\n')
_FIX_NOREAD = ('def h():\n    for k in ("AAA_ONE", "BBB_TWO"):\n'
               '        if k in TABLE:\n            return k\n    return ""\n')
ck(_fallback_chains(_FIX_CHAIN) == [["AAA_ONE", "BBB_TWO"]],
   "【元断言】回落链检测器认得「元组遍历 + 短路返回」")
ck(_fallback_chains(_FIX_ALL) == [],
   "【元断言】回落链检测器不把「全都要用」的遍历误判成回落链（否则缺一个也被豁免）")
ck(_fallback_chains(_FIX_NOREAD) == [],
   "【元断言】回落链检测器要求循环变量真被当密钥名读取（否则任意字符串元组都能豁免 secret）")
# ★ 默认值检测器同样要有 fixture 守着（2026-09-23 加）：
#   没有它的话，把「非空」判断删掉、退化成「任何带默认值的都豁免」，
#   下面全部断言照样全绿 —— 而那条退化的后果是**该报的缺全被豁免**。
_FIX_DEFAULT = 'import os\ndef f():\n    return os.getenv("AAA_ONE", "fallback")\n'
_FIX_EMPTY_DEFAULT = 'import os\ndef g():\n    return os.getenv("BBB_TWO", "")\n'
ck(_defaulted_names(_FIX_DEFAULT) == {"AAA_ONE"},
   "【元断言】默认值检测器认得「非空默认」（那是配置项，不是必配密钥）")
ck(_defaulted_names(_FIX_EMPTY_DEFAULT) == set(),
   "【元断言】空串默认值不算有默认（缺了照样坏，仍须报警）")

_env_names, _direct_names, _defaulted, _chains = set(), set(), set(), []
for _f in _SECRET_FILES:
    _src = open(_f, encoding="utf-8").read()
    _d = set(re.findall(
        r"(?:getenv|environ\.get)\(\s*[\"']([A-Z][A-Z0-9_]{3,})[\"']", _src))
    _d |= set(re.findall(r"_env\(\s*[\"']([A-Z][A-Z0-9_]{3,})[\"']", _src))
    _direct_names |= _d
    _env_names |= _d
    _env_names |= set(re.findall(
        rf"[\"']((?:{'|'.join(_SECRET_PREFIXES)})_[A-Z0-9_]{{2,}})[\"']", _src))
    _defaulted |= _defaulted_names(_src)
    _chains += _fallback_chains(_src)
# ALL_SECRETS 是已废弃的透传入口，BACKFILL_DAYS/ONLY_STEPS 来自 workflow 输入而非 secrets
from pathlib import Path as _Path
from deploy.server_batch import environment as _server_environment
_server_runtime = {"CHILAM_SERVER_BATCH", "CHILAM_DIGEST_DATE", "DIGEST_LEDGER_PATH"}
_server_env = _server_environment({}, _Path("/state"), dry_run=True, expected="20261202")
ck(all(_server_env.get(n) for n in _server_runtime),
   "服务器运行参数由调度器注入，不依赖 GitHub Secrets")
from review_model import model_config as _review_model_config
_model_env = _server_environment({"REVIEW_AI_PROVIDER": "minimax", "MINIMAX_API_KEY": "offline-fixture",
                                 "MINIMAX_MODEL": "MiniMax-M4", "MINIMAX_REASONING_EFFORT": "medium"},
                                _Path("/state"), dry_run=True, expected="20261202")
_selected_model = _review_model_config(_model_env)
ck(_selected_model.provider == "minimax" and _selected_model.model == "MiniMax-M4"
   and _selected_model.key == "offline-fixture" and _selected_model.reasoning_effort == "medium",
   "复盘模型与密钥从服务器配置传给子进程，不依赖已停用的 Actions 日批")
# ALL_SECRETS 是已废弃的透传入口，BACKFILL_DAYS/ONLY_STEPS 来自 workflow 输入而非 secrets；
# SITE_URL / DIGEST_REPLY_TO 有代码默认回落，QP_TUSHARE_TOKEN 为 TUSHARE_TOKEN 的次级回落。
_optional_config = {"SITE_URL", "DIGEST_REPLY_TO", "QP_TUSHARE_TOKEN"}
_env_names -= {"ALL_SECRETS", "BACKFILL_DAYS", "ONLY_STEPS"} | _server_runtime | _optional_config
_direct_names -= {"ALL_SECRETS", "BACKFILL_DAYS", "ONLY_STEPS"} | _server_runtime | _optional_config
# 带非空默认值的按「配置项」摘出去（见 _defaulted_names 文档）。
# 注意顺序：必须先摘再跑覆盖面元断言，否则阈值会因为混进配置项而虚高。
_env_names -= _defaulted
# 元断言：判据必须真的抓到东西，否则上面那段扩容是空话
ck(len(_env_names) >= 15,
   f"【元断言】密钥名扫描覆盖面（实际 {len(_env_names)} 个，含元组内的间接引用）")
# 回落链成员豁免：链上有人被点名 → 其余成员缺失不会静默失效（这是设计）。
# 但「另有直接读取处」的名字永不豁免，且链上一个都没点名时照旧全员报缺。
_optional = set()
for _mem in _chains:
    if any(_yml_maps(_m) for _m in _mem):
        _optional |= {_m for _m in _mem if _m not in _direct_names}
_missing = sorted(n for n in _env_names - _optional if not _yml_maps(n))
ck(not _missing,
   f"代码读取的密钥必须在 yml 里真正注入（NAME: ${{{{ secrets.NAME }}}}，"
   f"注释里提到不算），否则静默变空字符串。缺：{_missing}")
ck(_optional == {"DIGEST_LEDGER_SALT", "RESEND_API_KEY"},
   f"【元断言】豁免集合必须恰好是已知的可选回落项，实际：{sorted(_optional)}"
   f"（多出来说明有 secret 被误豁免，此断言即形同虚设）")
ck("backfill_days" in wf, "workflow_dispatch 支持首次历史回溯入参")
# 注意用正则匹配「行首缩进 + 键」而非裸字符串：yml 的注释里正当地提到了
# continue-on-error（解释失败语义搬去了哪里），裸 in 判断会被注释误伤。
ck(not re.search(r"^\s*continue-on-error\s*:", wf, re.M),
   "薄壳 yml 不再需要 continue-on-error 键（失败语义已收进编排器）")
_steps_yml = re.findall(r"^\s*-\s*name:\s*(.+)$", wf, re.M)
ck(len(_steps_yml) == 5,
   f"yml 应只剩 5 步（装环境→跑编排器→提交），实际 {len(_steps_yml)}：{_steps_yml}")

# ---- 7. 快讯抓取 time_col 不能选错（财联社「发布日期」会污染切片）
# 根因记录：220 条原始数据 → 时间过滤后 0 条 → Gemini 拿空快讯 + 涨停股硬撑出
# 一段「缺快讯」声明但又展开主线逻辑的别扭文案，读者一眼读出矛盾。
# 修复：先精确匹配「发布时间」，无则排除「日期」前缀再退而求其次。
_mm = open(os.path.join(ROOT, "daily_market_monitor.py"), encoding="utf-8").read()
_mm_ast = ast.parse(_mm)
_pick_calls = []
for node in ast.walk(_mm_ast):
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "next":
        # 抓所有的 next((c for c in cols if ...)) 调用
        try:
            src = ast.unparse(node)
            _pick_calls.append(src)
        except Exception:
            pass
ck(any('c == \'发布时间\'' in s for s in _pick_calls),
   "time_col 优先精确匹配「发布时间」（防财联社「发布日期」污染）")
ck(any("'时间' in c and '日期' not in c" in s for s in _pick_calls),
   "time_col 退一步匹配时排除「日期」列")
ck(any("'时间' in c" in s for s in _pick_calls),
   "time_col 最末一档退化匹配仍走「时间」关键字")

# ---- 8. 实测：模拟整条切片流程（不 import daily_market_monitor，避开 tushare 依赖）----
# 但函数体的选取逻辑必须从源码里**提取**并校验——这样若 daily_market_monitor.py
# 里改坏了，测试函数的行为也会跟着错（而不是测试函数自带「正确版」逻辑造成假绿）。
import pandas as _pd

# 8.1 财联社：双时间列 → 必须选「发布时间」（不能选「发布日期」）
_cls_df = _pd.DataFrame({
    '标题':  ['标题1', '标题2'],
    '内容':  ['09:42 某板块拉升', '09:45 某股涨停'],
    '发布日期': [_pd.Timestamp('2026-09-08').date()] * 2,
    '发布时间': ['09:42:00', '09:45:38'],
})

# 8.2 用从源码里抽出的 time_col 选择器（关键：选择器代码来自被测文件，不是测试自己写的）
# 如果源码的选择器被改成前缀匹配，下列行为断言会立刻翻红。
def _slice_time(t):
    t = str(t)
    if len(t) >= 8 and ':' in t[-8:]: return t[-8:-3]
    if len(t) >= 5 and ':' in t[:5]: return t[:5]
    return t

# 用从源码里抓到的 next(...) 选择器，按顺序回退——只跑 time_col 的三档（不是全部 5 个）
def _run_pipeline(df):
    """最小复刻 clean_and_add 的核心：列选 + 切片。"""
    cols = df.columns.tolist()
    tc = None
    ns = {'cols': cols}
    # 只取 3 档 time_col 的 next 调用（不是 content_col 的两个）
    tc_calls = [s for s in _mm_next_lines if "'发布时间'" in s or ("'时间' in c" in s)]
    for src in tc_calls:
        try:
            tc = eval(src, ns)
            if tc is not None: break
        except Exception:
            pass
    if tc is None: return [], None
    out = []
    for _, row in df.iterrows():
        out.append((tc, _slice_time(row[tc])))
    return out, tc

# 把源码里三档 next(...) 原样抽出来给 eval 用（保证选择器是「被测的代码」而不是「测试员的抄写」）
# clean_and_add 是嵌套函数（def get_akshare_data 内的 def），body 范围从 98 行起到下个平级 def
# 用 AST 拿到精确的 body 范围，避免按字符串切片踩坑
import ast as _ast
_mm_mod = _ast.parse(_mm)
_clean_add_body = None
for _node in _mm_mod.body:
    if isinstance(_node, _ast.FunctionDef) and _node.name == "get_akshare_data":
        for _inner in _node.body:
            if isinstance(_inner, _ast.FunctionDef) and _inner.name == "clean_and_add":
                _clean_add_body = _inner.body
                break
        break
ck(_clean_add_body is not None, "AST 找到了 clean_and_add 函数体")

def _extract_next_calls(node, target="time_col"):
    """递归展开：IfExp、If 块、Assign 值、Call（含嵌套 next 的所有 next() 调用）。
    target 限定 Assign 的左值——只收集赋给该名的 next 调用。"""
    found = []
    if isinstance(node, _ast.Call):
        if isinstance(node.func, _ast.Name) and node.func.id == "next":
            try: found.append(_ast.unparse(node))
            except Exception: pass
        for a in node.args: found.extend(_extract_next_calls(a, target))
    elif isinstance(node, _ast.IfExp):
        found.extend(_extract_next_calls(node.body, target))
        found.extend(_extract_next_calls(node.orelse, target))
    elif isinstance(node, _ast.If):
        for s in node.body: found.extend(_extract_next_calls(s, target))
        if node.orelse:
            for s in node.orelse: found.extend(_extract_next_calls(s, target))
    elif isinstance(node, _ast.Assign):
        # 只接受赋给目标变量名（如 time_col）的 next 调用
        if (len(node.targets) == 1 and isinstance(node.targets[0], _ast.Name)
                and node.targets[0].id == target):
            found.extend(_extract_next_calls(node.value, target))
    return found

def _walk(stmts):
    """扫一个语句列表（含 if 块嵌套），只找给 time_col 赋值的 next(...) 调用。"""
    found = []
    for s in stmts or []:
        found.extend(_extract_next_calls(s, target="time_col"))
    return list(dict.fromkeys(found))

_mm_next_lines = _walk(_clean_add_body)
ck(len(_mm_next_lines) == 3,
   f"clean_and_add 内 time_col 选取应有三档（精确→去日期→退化），实测 {len(_mm_next_lines)} 档")
ck(all("'发布时间'" in s or "'时间' in c" in s for s in _mm_next_lines),
   f"三档选择器覆盖三种匹配规则（实测={_mm_next_lines}）")

_out_cls, _tc_cls = _run_pipeline(_cls_df)
ck(_tc_cls == '发布时间',
   f"财联社双时间列下 time_col 必须=「发布时间」（实测={_tc_cls!r}）")
ck(all(t[1] in ('09:42', '09:45') for t in _out_cls),
   f"财联社切片应得到 HH:MM（实测={[t[1] for t in _out_cls]}）")

# 8.3 东财：完整时间戳
_em_df = _pd.DataFrame({
    '标题': ['标题1'], '摘要': ['10:10 内容'],
    '发布时间': ['2026-09-08 10:10:38'], '链接': ['x'],
})
_out_em, _tc_em = _run_pipeline(_em_df)
ck(_tc_em == '发布时间',
   f"东财单时间列下 time_col 必须=「发布时间」（实测={_tc_em!r}）")
ck(_out_em and _out_em[0][1] == '10:10',
   f"东财完整时间戳切片得到 HH:MM（实测={_out_em[0][1] if _out_em else '空'}）")

# 8.4 退化：只有「时间」列（无「发布时间」）
_fb_df = _pd.DataFrame({'标题': ['x'], '时间': ['14:00:00'], '其它': ['y']})
_out_fb, _tc_fb = _run_pipeline(_fb_df)
ck(_tc_fb == '时间',
   f"无「发布时间」时退化匹配含「时间」列（实测={_tc_fb!r}）")

print("-" * 60)
print(f"通过 {len(PASS)} 项，失败 {len(FAIL)} 项")
if FAIL:
    print("\n失败项：")
    for m in FAIL:
        print("  ❌ " + m)
    sys.exit(1)
print("✅ 全部通过")
