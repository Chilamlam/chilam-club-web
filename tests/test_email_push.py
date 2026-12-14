"""Unit tests for Resend/SMTP mailer, mobile HTML digest rendering, daily email push, and member APIs."""
from __future__ import annotations

import asyncio
import io
import json
import os
import sys
import unittest
import urllib.error
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import daily_digest as dd
import database
import digest as dg
import mailer
from api import auth_web, portal
from tests.test_api_v2 import _asgi_request


class _FakeHTTPResponse:
    def __init__(self, status: int = 200, body: str = '{"id":"email_123"}'):
        self.status = status
        self._body = body.encode("utf-8")

    def read(self):
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


class MailerTests(unittest.TestCase):
    def test_resend_preferred_and_sends_html(self):
        captured = {}

        def fake_urlopen(req, timeout=25):
            captured["url"] = req.full_url
            captured["auth"] = req.get_header("Authorization")
            captured["body"] = json.loads(req.data.decode("utf-8"))
            return _FakeHTTPResponse(200, '{"id":"re_test_1"}')

        with patch.dict(
            os.environ,
            {"RESEND_API_KEY": "re_secret_test_key", "RESEND_FROM": "Chilam Club <digest@chilam.club>"},
            clear=False,
        ), patch("urllib.request.urlopen", side_effect=fake_urlopen):
            self.assertEqual(mailer.active_provider(), "resend")
            self.assertTrue(mailer.is_configured())
            ok, msg = mailer.send_mail("123456@qq.com", "收盘简报", "纯文本", html="<p>HTML</p>")
            self.assertTrue(ok, msg)
            self.assertEqual(captured["url"], "https://api.resend.com/emails")
            self.assertEqual(captured["auth"], "Bearer re_secret_test_key")
            self.assertEqual(captured["body"]["to"], ["123456@qq.com"])
            self.assertEqual(captured["body"]["html"], "<p>HTML</p>")

    def test_resend_auth_error_does_not_leak_key_and_no_retry(self):
        calls = []

        def fake_urlopen(req, timeout=25):
            calls.append(1)
            raise urllib.error.HTTPError(
                req.full_url, 403, "Forbidden", {}, io.BytesIO(b'{"message":"domain not verified"}')
            )

        with patch.dict(os.environ, {"RESEND_API_KEY": "re_super_secret_999"}, clear=False), \
             patch("urllib.request.urlopen", side_effect=fake_urlopen):
            ok, msg = mailer.send_mail("user@qq.com", "T", "Body")
            self.assertFalse(ok)
            self.assertEqual(len(calls), 1)
            self.assertNotIn("re_super_secret_999", msg)
            self.assertIn("403", msg)

    def test_resolve_email_push_setting_defaults_on_and_supports_override(self):
        default_cfg = mailer.resolve_email_push_setting("Alice@Example.com", None)
        self.assertTrue(default_cfg["enabled"])
        self.assertEqual(default_cfg["target_email"], "alice@example.com")
        self.assertEqual(default_cfg["custom_email"], "")

        override_cfg = mailer.resolve_email_push_setting(
            "alice@example.com",
            json.dumps({"enabled": True, "email": " 998877@QQ.COM "}),
        )
        self.assertTrue(override_cfg["enabled"])
        self.assertEqual(override_cfg["target_email"], "998877@qq.com")
        self.assertEqual(override_cfg["custom_email"], "998877@qq.com")

        off_cfg = mailer.resolve_email_push_setting("alice@example.com", {"enabled": False, "email": ""})
        self.assertFalse(off_cfg["enabled"])
        self.assertEqual(off_cfg["target_email"], "alice@example.com")

    def test_render_digest_html_links_colors_and_xss_safety(self):
        md = (
            "# 盘后简报 <script>alert(1)</script>\n"
            "### 你的池子\n"
            "- **贵州茅台** 今日 +3.25%，昨日 -1.80%，[查看详情](https://chilam.club/review)\n"
        )
        out = mailer.render_digest_html(md, title="2026-12-14 简报", plain="情绪分歧期")
        self.assertNotIn("<script>alert(1)</script>", out)
        self.assertIn("&lt;script&gt;", out)
        self.assertIn('href="https://chilam.club/review"', out)
        self.assertIn("#dc2626", out)  # +3.25% red
        self.assertIn("#16a34a", out)  # -1.80% green
        self.assertIn("QQ邮箱提醒", out)


class DailyDigestEmailTests(unittest.TestCase):
    def test_send_email_respects_default_on_opt_out_custom_email_prefs_and_ledger(self):
        sent_calls = []

        def fake_send_mail(to, subject, text, html=None, reply_to=None):
            sent_calls.append((to, subject, text, html))
            return True, "已发送"

        rec = [
            # VIP 1: default ON (even with wxpusher bound!) + watchlist + custom prefs
            {"user_id": 1, "email": "vip1@example.com", "wxpusher_uid": "UID_1", "watchlist": ["600519.SH"]},
            # VIP 2: custom QQ email override
            {"user_id": 2, "email": "vip2@work.com", "wxpusher_uid": None, "watchlist": []},
            # VIP 3: explicitly opted out of email
            {"user_id": 3, "email": "vip3@example.com", "wxpusher_uid": "UID_3", "watchlist": []},
        ]
        email_cfg_by_uid = {
            2: {"enabled": True, "email": "10086@qq.com"},
            3: {"enabled": False, "email": ""},
        }
        prefs_by_uid = {1: {"watchlist": True, "scorecard": False}}
        notices_map = {"600519": [{"date": "2026-12-14", "title": "重要公告"}]}
        base = {"date": "20261214", "title": "每日简报", "markdown": "# 通用简报\n内容", "plain": "摘要"}

        seen_build_args = []

        def fake_build(watchlist=None, pct_map=None, prefs=None, notices_map=None):
            seen_build_args.append((watchlist, prefs, notices_map))
            return {
                "date": "20261214",
                "title": "个性化简报",
                "markdown": f"# 个性化 {watchlist} {prefs} {bool(notices_map)}",
                "plain": "个性化摘要",
                "has_content": True,
                "missing": [],
            }

        env = {"RESEND_API_KEY": "re_test_key", "DIGEST_LEDGER_SALT": "test-salt"}
        with patch.dict(os.environ, env, clear=False), \
             patch.object(mailer, "send_mail", side_effect=fake_send_mail), \
             patch.object(dg, "build_markdown", side_effect=fake_build):
            err, marks = dd.send_email(
                rec,
                {"600519": 2.5},
                base,
                done={},
                prefs_by_uid=prefs_by_uid,
                notices_map=notices_map,
                email_cfg_by_uid=email_cfg_by_uid,
            )
            self.assertIsNone(err)
            recipients_sent = [c[0] for c in sent_calls]
            self.assertEqual(recipients_sent, ["vip1@example.com", "10086@qq.com"])
            # VIP 1 got prefs & notices_map passed into build_markdown
            self.assertEqual(len(seen_build_args), 1)
            self.assertEqual(seen_build_args[0][1], {"watchlist": True, "scorecard": False})
            self.assertEqual(seen_build_args[0][2], notices_map)
            # Second run with same ledger marks must skip both recipients (0 calls)
            ledger = {}
            dd.ledger_mark(ledger, "20261214", marks)
            done = dd.ledger_delivered(ledger, "20261214")
            sent_calls.clear()
            err2, marks2 = dd.send_email(
                rec,
                {"600519": 2.5},
                base,
                done=done,
                prefs_by_uid=prefs_by_uid,
                notices_map=notices_map,
                email_cfg_by_uid=email_cfg_by_uid,
            )
            self.assertIsNone(err2)
            self.assertEqual(sent_calls, [])
            self.assertEqual(marks2, [])


class MemberEmailApiTests(unittest.TestCase):
    def setUp(self):
        self.fake_user = {
            "user_id": 42,
            "email": "member42@example.com",
            "is_admin": False,
            "is_vip": True,
            "vip_tier": "basic",
        }
        self.fake_admin = {
            "user_id": 1,
            "email": "admin@chilam.club",
            "is_admin": True,
            "is_vip": True,
            "vip_tier": "pro",
        }

    def _req(self, method: str, path: str, body: dict | None = None) -> tuple[int, dict]:
        status, _, raw = asyncio.run(_asgi_request(method, path, body))
        return status, json.loads(raw.decode("utf-8"))

    def test_member_email_settings_save_and_validation(self):
        saved = {}

        def fake_set(key, value, updated_by=None):
            saved[key] = value
            return True, None

        with patch.object(auth_web, "current_user", return_value=self.fake_user), \
             patch.object(auth_web, "is_supabase_configured", return_value=True), \
             patch.object(database, "set_site_setting", side_effect=fake_set):
            code_bad, _ = self._req("PUT", "/api/v2/member/push/email", {"enabled": True, "email": "not-an-email"})
            self.assertEqual(code_bad, 400)

            code_good, body = self._req("PUT", "/api/v2/member/push/email", {"enabled": True, "email": "88888@qq.com"})
            self.assertEqual(code_good, 200)
            self.assertTrue(body["ok"])
            self.assertTrue(body["email_push_enabled"])
            self.assertEqual(body["email_push_target"], "88888@qq.com")
            self.assertEqual(json.loads(saved["user_email_push:42"]), {"enabled": True, "email": "88888@qq.com"})

            code_off, body_off = self._req("PUT", "/api/v2/member/push/email", {"enabled": False, "email": ""})
            self.assertEqual(code_off, 200)
            self.assertFalse(body_off["email_push_enabled"])

    def test_member_test_email_endpoint(self):
        sent = {}

        def fake_send(to, subject, text, html=None, reply_to=None):
            sent["to"] = to
            sent["subject"] = subject
            sent["html"] = html
            return True, "已发送"

        with patch.object(auth_web, "current_user", return_value=self.fake_user), \
             patch.object(auth_web, "is_supabase_configured", return_value=True), \
             patch.object(database, "get_site_setting", return_value=(json.dumps({"enabled": True, "email": "777@qq.com"}), None)), \
             patch.object(database, "get_user_watchlist", return_value=["600519.SH"]), \
             patch.object(portal, "_build_live_pct_map_and_notices", return_value=({"600519": 1.2}, {})), \
             patch.object(dg, "build_markdown", return_value={"title": "收盘简报", "markdown": "# 正文", "plain": "短摘要", "has_content": True, "missing": []}), \
             patch.object(mailer, "is_configured", return_value=True), \
             patch.object(mailer, "send_mail", side_effect=fake_send):
            code, body = self._req("POST", "/api/v2/member/push/email-test", {})
            self.assertEqual(code, 200)
            self.assertEqual(body["target_email"], "777@qq.com")
            self.assertEqual(sent["to"], "777@qq.com")
            self.assertIn("[测试预览]", sent["subject"])
            self.assertIn("CHILAM CLUB", sent["html"])

    def test_admin_preview_send_to_email(self):
        sent = {}

        def fake_send(to, subject, text, html=None, reply_to=None):
            sent["to"] = to
            sent["subject"] = subject
            return True, "已发送"

        with patch.object(auth_web, "current_user", return_value=self.fake_admin), \
             patch.object(auth_web, "is_supabase_configured", return_value=False), \
             patch.object(portal, "_build_live_pct_map_and_notices", return_value=({}, {})), \
             patch.object(dg, "build_markdown", return_value={"title": "盘后简报", "markdown": "# 正文", "plain": "短摘要", "has_content": True, "missing": []}), \
             patch.object(mailer, "is_configured", return_value=True), \
             patch.object(mailer, "send_mail", side_effect=fake_send):
            code, body = self._req("POST", "/api/v2/admin/push/preview", {"watchlist": [], "send_to_me": True, "channel": "email"})
            self.assertEqual(code, 200)
            self.assertIn("admin@chilam.club", body["sent_message"])
            self.assertEqual(sent["to"], "admin@chilam.club")


if __name__ == "__main__":
    unittest.main()
