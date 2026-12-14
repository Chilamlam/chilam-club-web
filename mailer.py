# -*- coding: utf-8 -*-
"""邮件发送 —— 全站唯一的发信真源（支持 Resend HTTP API + SMTP 兼容兜底）。

为什么单独抽出来（2026-09-23）：
  密码找回与收盘简报推送共用同一套发信能力，所有通道解析、重试、HTML 排版和
  脱敏报错收口在唯一真源里，避免不同入口各写一套规则导致分叉。

通道优先级（2026-12 升级）：
  1. **Resend HTTP API（首选）**：配置 `RESEND_API_KEY` 即启用。
     走标准 HTTPS POST，不受海外服务器连国内 SMTP 端口限流/掐断影响；
     支持绑定自有域名（如 `Chilam Club <digest@chilam.club>`）。
     - `RESEND_API_KEY`  必填，以 `re_` 开头
     - `RESEND_FROM`     发件人（可选，默认回落 `DIGEST_SMTP_FROM` 或 `Chilam Club <digest@chilam.club>`）
     - `RESEND_REPLY_TO` 回复地址（可选，默认回落 `DIGEST_REPLY_TO`）
     - `RESEND_API_URL`  接口地址（可选，默认 `https://api.resend.com/emails`）
  2. **SMTP（兼容兜底）**：未配 `RESEND_API_KEY` 时回落既有 5 键配置：
     `DIGEST_SMTP_HOST` / `DIGEST_SMTP_PORT` / `DIGEST_SMTP_USER` /
     `DIGEST_SMTP_PASS` / `DIGEST_SMTP_FROM`

本模块**不 import streamlit**：它要在定时跑批里跑（摘要投递），
也要在站内 API / 页面运行时被调用（会员测试邮件、开通回执、密码找回）。
"""
from __future__ import annotations

import html as _html
import json
import os
import re
import smtplib
import time
import urllib.error
import urllib.request
from email.header import Header
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from typing import Any

# SMTP 配置键（既有契约，保持不变）
SMTP_HOST = "DIGEST_SMTP_HOST"
SMTP_PORT = "DIGEST_SMTP_PORT"
SMTP_USER = "DIGEST_SMTP_USER"
SMTP_PASS = "DIGEST_SMTP_PASS"
SMTP_FROM = "DIGEST_SMTP_FROM"

# Resend HTTP API 配置键（推荐首选）
RESEND_API_KEY = "RESEND_API_KEY"
RESEND_FROM = "RESEND_FROM"
RESEND_REPLY_TO = "RESEND_REPLY_TO"
RESEND_API_URL = "RESEND_API_URL"

DEFAULT_RESEND_URL = "https://api.resend.com/emails"
DEFAULT_RESEND_FROM = "Chilam Club <digest@chilam.club>"
DEFAULT_PORT = 465          # SSL；587 走 STARTTLS，由代码自动判端口选择
DEFAULT_TIMEOUT = 25

_EMAIL_RE = re.compile(r"^[^@\s<>\"'(),;:]+@[^@\s<>\"'(),;:]+\.[^@\s<>\"'(),;:]{2,}$")


def _env(name: str) -> str:
    return (os.getenv(name) or "").strip()


def is_valid_email(addr: Any) -> bool:
    """基础邮箱格式校验（拒绝空白、换行、超长和无域名的输入）。"""
    s = str(addr or "").strip()
    if not s or len(s) > 254:
        return False
    return bool(_EMAIL_RE.fullmatch(s))


def normalize_email(addr: Any) -> str:
    """归一化邮箱（去首尾空白 + 转小写）。非法返回空串。"""
    s = str(addr or "").strip().lower()
    return s if is_valid_email(s) else ""


def resolve_email_push_setting(
    account_email: Any,
    raw_setting: Any = None,
) -> dict[str, Any]:
    """解析单个用户的邮件推送配置（全站唯一口径，默认对 VIP 开启）。

    raw_setting 来自 Supabase site_settings 的 `user_email_push:{user_id}`：
      - None / 空：默认 enabled=True, custom_email=""，投递到 account_email
      - {"enabled": false, "email": "..."}：用户主动关闭邮件推送
      - {"enabled": true, "email": "123@qq.com"}：启用并优先推往自定义邮箱
    """
    parsed: dict[str, Any] = {}
    if isinstance(raw_setting, dict):
        parsed = raw_setting
    elif isinstance(raw_setting, str) and raw_setting.strip():
        try:
            loaded = json.loads(raw_setting)
            if isinstance(loaded, dict):
                parsed = loaded
        except Exception:
            parsed = {}

    enabled = True if "enabled" not in parsed else bool(parsed.get("enabled"))
    custom = normalize_email(parsed.get("email"))
    acct = normalize_email(account_email)
    target = custom or acct
    return {
        "enabled": enabled,
        "custom_email": custom,
        "account_email": acct,
        "target_email": target,
    }


def resend_conf() -> dict[str, str] | None:
    """读取 Resend HTTP API 配置。未配置 RESEND_API_KEY 返回 None。"""
    api_key = _env(RESEND_API_KEY)
    if not api_key:
        return None
    sender = _env(RESEND_FROM) or _env(SMTP_FROM) or DEFAULT_RESEND_FROM
    reply_to = _env(RESEND_REPLY_TO) or _env("DIGEST_REPLY_TO")
    url = _env(RESEND_API_URL) or DEFAULT_RESEND_URL
    return {
        "api_key": api_key,
        "sender": sender,
        "reply_to": reply_to,
        "url": url,
    }


def smtp_conf() -> dict | None:
    """读取 SMTP 配置。**三要素缺一即视为未配置**（返回 None，不抛错）。

    为什么「未配置」必须是 None 而不是抛异常：调用方要能区分
    「这台机器没配邮件」与「配了但发失败」——前者是**能力缺失**，
    应该去引导用户走别的通道（微信/人工）；后者是**故障**，应该如实报错。
    把两者混成一种，就会在没配邮件的环境里对着用户喊「发送失败，请重试」，
    让他一直重试一个永远不会成功的东西。
    """
    host, user, pwd = _env(SMTP_HOST), _env(SMTP_USER), _env(SMTP_PASS)
    if not (host and user and pwd):
        return None
    raw_port = _env(SMTP_PORT)
    try:
        port = int(raw_port) if raw_port else DEFAULT_PORT
    except ValueError:
        # 端口填了非数字（如误填成 "465 "带中文空格、或填了域名）：
        # 回落默认端口而不是崩掉——但要说清楚发生了回落，否则
        # 「配置了却连不上」会被当成网络问题查半天。
        print(f"[Mailer] {SMTP_PORT} 不是数字（{raw_port!r}），已回落 {DEFAULT_PORT}")
        port = DEFAULT_PORT
    return {"host": host, "port": port, "user": user, "pwd": pwd,
            "sender": _env(SMTP_FROM) or user}


def active_provider() -> str | None:
    """返回当前生效的发信通道名（'resend' | 'smtp' | None）。"""
    if resend_conf() is not None:
        return "resend"
    if smtp_conf() is not None:
        return "smtp"
    return None


def is_configured() -> bool:
    """是否具备发信能力（Resend 或 SMTP 任一配齐即 True）。"""
    return active_provider() is not None


def _fail_note(e: Exception) -> str:
    """失败说明：类型名 + 简短原因（永不包含授权码/API Key）。"""
    reason = " ".join(str(e).split())[:120]
    if reason:
        return f"SMTP 发送失败：{type(e).__name__}：{reason}"
    return f"SMTP 发送失败：{type(e).__name__}"


def _send_via_resend(
    conf: dict[str, str],
    to: str,
    subject: str,
    text: str,
    html: str | None = None,
    reply_to: str | None = None,
) -> tuple[bool, str]:
    """通过 Resend HTTP API 发送单封邮件。4xx 不重试，连接/5xx 自动重试一次。"""
    payload: dict[str, Any] = {
        "from": conf["sender"],
        "to": [to],
        "subject": " ".join(str(subject or "").split())[:200],
        "text": text or "",
    }
    if html:
        payload["html"] = html
    eff_reply = (reply_to or conf.get("reply_to") or "").strip()
    if eff_reply:
        payload["reply_to"] = eff_reply

    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    headers = {
        "Authorization": f"Bearer {conf['api_key']}",
        "Content-Type": "application/json",
        "User-Agent": "chilam-club/1.0",
    }

    last_note = ""
    for attempt in (1, 2):
        req = urllib.request.Request(conf["url"], data=body, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=DEFAULT_TIMEOUT) as r:
                raw = r.read().decode("utf-8", "ignore")[:400]
                if 200 <= r.status < 300:
                    if attempt > 1:
                        print(f"[Mailer] Resend 第 1 次失败，第 2 次重试成功（{last_note}）")
                    return True, "已发送"
                return False, f"Resend HTTP {r.status}: {raw[:120]}"
        except urllib.error.HTTPError as e:
            raw_err = e.read().decode("utf-8", "ignore")[:300]
            msg = raw_err
            try:
                err_obj = json.loads(raw_err)
                if isinstance(err_obj, dict) and err_obj.get("message"):
                    msg = str(err_obj["message"])
            except Exception:
                pass
            clean = " ".join(msg.split())[:140]
            if e.code in (401, 403):
                return False, f"Resend 鉴权失败（HTTP {e.code}，请检查 RESEND_API_KEY 或发件域名认证）：{clean}"
            if 400 <= e.code < 500 and e.code != 429:
                return False, f"Resend 拒收（HTTP {e.code}）：{clean}"
            last_note = f"Resend HTTP {e.code}：{clean}"
            if attempt == 1:
                time.sleep(2)
        except Exception as e:
            last_note = f"Resend 网络异常：{type(e).__name__}：{' '.join(str(e).split())[:100]}"
            if attempt == 1:
                time.sleep(2)
    return False, last_note or "Resend 发送失败"


def _send_via_smtp(
    conf: dict[str, Any],
    to: str,
    subject: str,
    text: str,
    html: str | None = None,
    reply_to: str | None = None,
) -> tuple[bool, str]:
    """通过传统 SMTP 发送单封邮件，连接层异常自动重试一次。"""
    msg = MIMEMultipart("alternative")
    msg["Subject"] = Header(subject, "utf-8")
    msg["From"] = conf["sender"]
    msg["To"] = to
    if reply_to:
        msg["Reply-To"] = reply_to
    msg.attach(MIMEText(text, "plain", "utf-8"))
    if html:
        msg.attach(MIMEText(html, "html", "utf-8"))

    last_note = ""
    for attempt in (1, 2):
        srv = None
        try:
            if conf["port"] == 465:
                srv = smtplib.SMTP_SSL(conf["host"], conf["port"],
                                       timeout=DEFAULT_TIMEOUT)
            else:
                srv = smtplib.SMTP(conf["host"], conf["port"],
                                   timeout=DEFAULT_TIMEOUT)
                srv.starttls()
            srv.login(conf["user"], conf["pwd"])
            srv.sendmail(conf["sender"], [to], msg.as_string())
            if attempt > 1:
                print(f"[Mailer] 第 1 次连接失败，第 2 次重试成功（{last_note}）")
            return True, "已发送"
        except smtplib.SMTPAuthenticationError:
            return False, "SMTP 认证失败（授权码错误或已过期，请重新生成）"
        except (smtplib.SMTPServerDisconnected, OSError) as e:
            last_note = _fail_note(e)
            if attempt == 1:
                time.sleep(2)
        except Exception as e:
            return False, _fail_note(e)
        finally:
            if srv is not None:
                try:
                    srv.quit()
                except Exception:
                    pass
    return False, last_note


def send_mail(
    to: str,
    subject: str,
    text: str,
    html: str | None = None,
    reply_to: str | None = None,
) -> tuple[bool, str]:
    """发一封邮件。返回 (是否送达, 说明)。

    优先使用 Resend HTTP API（配置了 RESEND_API_KEY 时），否则回落 SMTP。
    说明文案永不包含 API Key / 授权码。
    """
    to = (to or "").strip()
    if not to:
        return False, "收件人为空"
    if not is_valid_email(to):
        return False, f"收件邮箱格式无效：{to[:60]}"

    rconf = resend_conf()
    if rconf is not None:
        return _send_via_resend(rconf, to, subject, text, html=html, reply_to=reply_to)

    sconf = smtp_conf()
    if sconf is not None:
        return _send_via_smtp(sconf, to, subject, text, html=html, reply_to=reply_to)

    return False, "未配置邮件通道（请配置 RESEND_API_KEY 或 DIGEST_SMTP_HOST/USER/PASS）"


# ================= 手机端友好的盘后简报 HTML 渲染 =================

_LINK_RE = re.compile(r"\[([^\]]+)\]\((https?://[^\s)]+)\)")
_PCT_RE = re.compile(r"(?<![A-Za-z0-9_])([+-]\d+(?:\.\d+)?%)")


def _render_inline(raw_line: str) -> str:
    """将单行 Markdown 行内语法（链接、加粗、行内代码、斜体、涨跌幅配色）安全转成 HTML。"""
    # 先把合法链接提取成占位符，避免后续 escape 破坏 URL 或被粗体正则误伤
    links: list[str] = []

    def _stash_link(m: re.Match) -> str:
        label = _html.escape(m.group(1))
        url = _html.escape(m.group(2), quote=True)
        idx = len(links)
        links.append(
            f'<a href="{url}" style="color:#2563eb;text-decoration:none;'
            f'border-bottom:1px solid #bfdbfe;" target="_blank">{label}</a>'
        )
        return f"\x00LINK{idx}\x00"

    s = _LINK_RE.sub(_stash_link, raw_line)
    s = _html.escape(s)
    # 恢复链接 HTML
    for idx, tag in enumerate(links):
        s = s.replace(f"\x00LINK{idx}\x00", tag)

    # 行内代码 / 加粗 / 斜体
    s = re.sub(
        r"`([^`]+)`",
        r'<code style="background:#f1f5f9;color:#0f172a;padding:1px 5px;'
        r'border-radius:4px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;'
        r'font-size:13px;">\1</code>',
        s,
    )
    s = re.sub(r"\*\*(.+?)\*\*", r'<strong style="color:#0f172a;font-weight:700;">\1</strong>', s)
    s = re.sub(r"(?<!\w)_([^_]+)_(?!\w)", r'<em style="color:#64748b;font-style:normal;">\1</em>', s)

    # A股红涨绿跌着色（避开 HTML 标签属性内部）
    def _color_pct(text_seg: str) -> str:
        def _repl(m: re.Match) -> str:
            val = m.group(1)
            color = "#dc2626" if val.startswith("+") else "#16a34a"
            return f'<span style="color:{color};font-weight:700;">{val}</span>'
        return _PCT_RE.sub(_repl, text_seg)

    parts = re.split(r"(<[^>]+>)", s)
    s = "".join(p if p.startswith("<") else _color_pct(p) for p in parts)
    return s.replace("　", "&nbsp;&nbsp;")


def render_digest_html(
    markdown: str,
    *,
    title: str = "",
    plain: str = "",
    site_url: str = "https://chilam.club",
    manage_url: str = "https://chilam.club/watchlist?tab=membership",
) -> str:
    """将盘后决策简报 Markdown 渲染为适配手机竖屏与 QQ 邮箱/微信内阅读的卡片 HTML。"""
    base_url = (site_url or "https://chilam.club").rstrip("/")
    eff_manage = manage_url or f"{base_url}/watchlist?tab=membership"
    safe_title = _html.escape(title or "Chilam Club · 盘后决策简报")
    safe_plain = _html.escape(plain or "")

    blocks: list[str] = []
    for raw in (markdown or "").splitlines():
        line = raw.rstrip()
        stripped = line.strip()
        if not stripped:
            blocks.append('<div style="height:8px;"></div>')
            continue
        if stripped == "---":
            blocks.append('<hr style="border:none;border-top:1px solid #e2e8f0;margin:16px 0;">')
            continue
        if stripped.startswith("# "):
            blocks.append(
                f'<h1 style="margin:0 0 12px;font-size:19px;line-height:1.35;'
                f'color:#0f172a;font-weight:800;">{_render_inline(stripped[2:])}</h1>'
            )
            continue
        if stripped.startswith("## "):
            blocks.append(
                f'<h2 style="margin:18px 0 8px;font-size:16px;line-height:1.4;'
                f'color:#0f172a;font-weight:700;padding-bottom:6px;'
                f'border-bottom:1px solid #f1f5f9;">{_render_inline(stripped[3:])}</h2>'
            )
            continue
        if stripped.startswith("### "):
            blocks.append(
                f'<h3 style="margin:18px 0 8px;font-size:15px;line-height:1.4;'
                f'color:#1e293b;font-weight:700;padding:6px 10px;'
                f'background:#f8fafc;border-left:3px solid #2563eb;border-radius:0 6px 6px 0;">'
                f'{_render_inline(stripped[4:])}</h3>'
            )
            continue
        if stripped.startswith("> "):
            blocks.append(
                f'<div style="margin:8px 0;padding:8px 12px;background:#fffbeb;'
                f'border-left:3px solid #f59e0b;border-radius:0 6px 6px 0;'
                f'color:#78350f;font-size:13px;line-height:1.6;">'
                f'{_render_inline(stripped[2:])}</div>'
            )
            continue
        if stripped.startswith(("- ", "• ", "* ")):
            blocks.append(
                f'<div style="margin:5px 0 5px 4px;padding-left:12px;'
                f'text-indent:-10px;line-height:1.65;color:#334155;">'
                f'<span style="color:#94a3b8;">•</span>&nbsp;{_render_inline(stripped[2:])}</div>'
            )
            continue
        blocks.append(
            f'<div style="margin:4px 0;line-height:1.68;color:#334155;">'
            f'{_render_inline(line)}</div>'
        )

    summary_banner = ""
    if safe_plain:
        summary_banner = (
            f'<div style="margin-top:10px;padding:10px 12px;background:rgba(255,255,255,0.14);'
            f'border-radius:8px;font-size:13px;line-height:1.5;color:#f8fafc;">'
            f'{safe_plain}</div>'
        )

    body_html = "\n".join(blocks)
    return (
        '<!doctype html><html><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1.0"></head>'
        '<body style="margin:0;padding:0;background:#f1f5f9;'
        'font-family:-apple-system,BlinkMacSystemFont,\'PingFang SC\',\'Helvetica Neue\','
        '\'Microsoft YaHei\',sans-serif;font-size:14px;color:#1e293b;">'
        '<div style="max-width:620px;margin:0 auto;padding:16px 10px 28px;">'
        # Header
        '<div style="background:linear-gradient(135deg,#0f172a 0%,#1e3a8a 100%);'
        'border-radius:14px 14px 0 0;padding:18px 20px;color:#ffffff;">'
        '<div style="font-size:11px;letter-spacing:0.8px;text-transform:uppercase;'
        'color:#93c5fd;font-weight:700;">CHILAM CLUB · 盘后决策简报</div>'
        f'<div style="margin-top:4px;font-size:17px;font-weight:800;line-height:1.35;">{safe_title}</div>'
        f'{summary_banner}'
        '</div>'
        # Main card
        '<div style="background:#ffffff;padding:18px 20px 22px;'
        'border:1px solid #e2e8f0;border-top:none;border-radius:0 0 14px 14px;">'
        f'{body_html}'
        # Primary CTA
        '<div style="margin:22px 0 10px;text-align:center;">'
        f'<a href="{_html.escape(base_url, quote=True)}/review" '
        'style="display:inline-block;padding:11px 24px;background:#2563eb;color:#ffffff;'
        'font-size:14px;font-weight:700;text-decoration:none;border-radius:10px;">'
        '打开 chilam.club 查看完整盘面 →</a>'
        '</div>'
        # Footer
        '<div style="margin-top:18px;padding-top:14px;border-top:1px solid #e2e8f0;'
        'font-size:12px;line-height:1.65;color:#64748b;">'
        '<div>💡 <strong>微信收提醒技巧</strong>：使用 QQ 邮箱接收，并在微信「设置 → 通用 → 辅助功能 → QQ邮箱提醒」中开启，即可像收微信一样第一时间看到简报。</div>'
        f'<div style="margin-top:6px;">需要更换接收邮箱、定制推送模块或关闭邮件提醒？'
        f'<a href="{_html.escape(eff_manage, quote=True)}" style="color:#2563eb;text-decoration:none;">'
        '前往会员中心一键设置</a></div>'
        '<div style="margin-top:8px;color:#94a3b8;font-size:11px;">'
        '免责声明：本简报由收盘后自动计算生成，仅为客观盘面与风险红线整理，不含个股推荐、目标价、买卖点或仓位建议，不构成投资建议。'
        '</div>'
        '</div>'
        '</div>'
        '</div></body></html>'
    )
