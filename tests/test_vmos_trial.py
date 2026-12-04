import io
import json
from pathlib import Path
import stat
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import urllib.error

import vmos_trial as vmos


class ClientTests(unittest.TestCase):
    def setUp(self):
        self.client = vmos.Client()
        self.client.opener = Mock()

    def response(self, value):
        self.client.opener.open.return_value = io.BytesIO(json.dumps(value).encode())

    def test_registration_payload_and_session_validation(self):
        self.response({"code": 200, "data": {"token": "private", "userId": 7}})
        self.assertEqual(self.client.register("a@example.com", "012345")["userId"], 7)
        request = self.client.opener.open.call_args.args[0]
        self.assertEqual(request.full_url, vmos.API + "/api/user/login")
        self.assertEqual(json.loads(request.data), {
            "mobilePhone": "a@example.com", "loginType": 0,
            "verifyCode": "012345", "channel": "web",
        })

    def test_api_error_does_not_leak_response(self):
        self.response({"code": 400, "msg": "secret-token"})
        with self.assertRaises(vmos.VmosError) as error:
            self.client.register("a@example.com", "123456")
        self.assertNotIn("secret-token", str(error.exception))

    def test_malformed_or_missing_session_is_not_success(self):
        for data in [None, [], {"token": "x"}, {"token": "", "userId": 7}]:
            with self.subTest(data=data):
                self.response({"code": 200, "data": data})
                with self.assertRaises(vmos.VmosError):
                    self.client.register("a@example.com", "123456")

    def test_trial_requires_boolean(self):
        for value in [None, "false", 0, {}]:
            self.response({"code": 200, "data": value})
            with self.assertRaises(vmos.VmosError):
                self.client.trial_available()

    def test_rate_limit(self):
        self.client.opener.open.side_effect = urllib.error.HTTPError(
            vmos.API, 429, "Too many requests", {}, None)
        with self.assertRaisesRegex(vmos.VmosError, "giới hạn"):
            self.client.trial_available()
        self.assertEqual(self.client.opener.open.call_count, 1)

    def test_redirect_blocked(self):
        self.assertIsNone(vmos.NoRedirect().redirect_request(
            None, None, 302, "Found", {}, "https://example.com"))


class FlowTests(unittest.TestCase):
    @patch("builtins.input", return_value="dong-y")
    @patch("vmos_trial.getpass", return_value="012345")
    def test_full_registration_saves_without_printing_token(self, otp, user_input):
        client = Mock()
        client.is_new_email.return_value = True
        client.register.return_value = {"token": "never-print-this", "userId": 7}
        with tempfile.TemporaryDirectory() as directory:
            args = SimpleNamespace(email="a@example.com", no_open=True, session_dir=Path(directory))
            with patch("sys.stdout", new_callable=io.StringIO) as output:
                self.assertEqual(vmos.register(client, args), 0)
            client.register.assert_called_once_with("a@example.com", "012345")
            self.assertNotIn("never-print-this", output.getvalue())
            files = list(Path(directory).glob("*.json"))
            self.assertEqual(len(files), 1)
            self.assertEqual(json.loads(files[0].read_text())["token"], "never-print-this")

    def test_private_session_and_no_overwrite(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "sessions"
            data = {"token": "private", "userId": 7, "extra": "ignored"}
            first = vmos.save_session(data, "a@example.com", target)
            second = vmos.save_session(data, "a@example.com", target)
            self.assertNotEqual(first, second)
            self.assertEqual(stat.S_IMODE(first.stat().st_mode), 0o600)
            saved = json.loads(first.read_text())
            self.assertEqual(saved["token"], "private")
            self.assertNotIn("extra", saved)

    @patch("builtins.input", return_value="dong-y")
    @patch("vmos_trial.getpass", return_value="123456")
    @patch("vmos_trial.open_url")
    def test_existing_email_stops_before_otp(self, browser, otp, user_input):
        client = Mock()
        client.is_new_email.return_value = False
        args = SimpleNamespace(email="a@example.com")
        with patch("sys.stdout", new_callable=io.StringIO):
            with self.assertRaises(vmos.VmosError):
                vmos.register(client, args)
        browser.assert_not_called()
        otp.assert_not_called()
        client.register.assert_not_called()

    @patch("builtins.input", return_value="cancel")
    def test_cancel_sends_no_requests(self, user_input):
        client = Mock()
        with patch("sys.stdout", new_callable=io.StringIO):
            self.assertEqual(vmos.register(client, SimpleNamespace(email="a@example.com")), 0)
        self.assertEqual(client.mock_calls, [])

    def test_email_validation(self):
        self.assertEqual(vmos.valid_email(" a+b@example.com "), "a+b@example.com")
        for value in ["x", "a@example.com\nInjected: x", "a..b@example.com",
                      ".a@example.com", "a@-example.com"]:
            with self.subTest(value=value), self.assertRaises(vmos.VmosError):
                vmos.valid_email(value)

    @patch("builtins.input", return_value="dong-y")
    @patch("vmos_trial.Mailbox")
    @patch("vmos_trial.getpass")
    def test_temp_mail_reads_and_submits_otp_automatically(self, manual_otp, factory, user_input):
        mailbox = factory.return_value
        mailbox.create.return_value = {"address": "temp@example.com", "password": "mail-secret"}
        mailbox.wait_for_otp.return_value = "012345"
        client = Mock()
        client.is_new_email.return_value = True
        client.register.return_value = {"token": "private-vmos", "userId": 7}
        with tempfile.TemporaryDirectory() as directory:
            args = SimpleNamespace(email=None, temp_mail=True, claim_trial=False,
                                   no_open=True, otp_timeout=180, session_dir=Path(directory))
            with patch("sys.stdout", new_callable=io.StringIO) as output:
                self.assertEqual(vmos.register(client, args), 0)
            manual_otp.assert_not_called()
            mailbox.wait_for_otp.assert_called_once_with(timeout=180)
            client.register.assert_called_once_with("temp@example.com", "012345")
            sessions = list(Path(directory).glob("session-*.json"))
            session = json.loads(sessions[0].read_text())
            self.assertTrue(Path(session["mailbox_file"]).exists())
            self.assertNotIn("mail-secret", output.getvalue())
            self.assertNotIn("private-vmos", output.getvalue())

    def test_trial_requires_identity_offer_and_stock(self):
        client = vmos.Client()
        session = {"token": "private", "userId": 7}
        cases = [
            [{"userId": 8}],
            [{"userId": 7}, {"guideId": 3, "showNewUserPop": False}],
            [{"userId": 7}, {"guideId": 3, "showNewUserPop": True}, []],
        ]
        for responses in cases:
            client.request = Mock(side_effect=responses)
            with self.assertRaises(vmos.VmosError):
                client.trial_offer(session)

    def test_trial_bookmarklet_is_private_and_encoded(self):
        client = Mock()
        with tempfile.TemporaryDirectory() as directory:
            with patch("sys.stdout", new_callable=io.StringIO) as output:
                path = vmos.prepare_trial(client, {
                    "email": "a@example.com", "token": "secret-trial", "userId": 7,
                }, Path(directory), no_open=True)
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
            self.assertTrue(path.read_text().startswith("javascript:void "))
            self.assertNotIn("__VMOS_SESSION__", path.read_text())
            self.assertNotIn("secret-trial", output.getvalue())


if __name__ == "__main__":
    unittest.main()
