import io
import json
import unittest
from unittest.mock import Mock, patch
import urllib.error

from tempmail import Mailbox, MailError, extract_vmos_otp


def message(text, sender="noreply@vmoscloud.com", **extra):
    return {"from": {"address": sender}, "text": text, **extra}


class OtpTests(unittest.TestCase):
    def test_leading_zero_and_context(self):
        self.assertEqual(extract_vmos_otp(message("Verification code: 012345")), "012345")
        self.assertEqual(extract_vmos_otp(message(
            "Reference 999999; verification code: 012345")), "012345")

    def test_html_and_subdomain_sender(self):
        self.assertEqual(extract_vmos_otp(message("", "no-reply@mail.vmoscloud.com", html=[
            "<p>Verification code: <b>123456</b></p><script>987654</script>"
        ])), "123456")

    def test_foreign_sender_lookalike_and_ambiguous_codes_rejected(self):
        for sender in ["a@vmoscloud.com.evil.test", "a@fake-vmoscloud.com", "a@example.com"]:
            self.assertIsNone(extract_vmos_otp(message("OTP: 123456", sender)))
        self.assertIsNone(extract_vmos_otp(message("123456 and 654321")))
        self.assertIsNone(extract_vmos_otp(message("1234567")))


class MailboxTests(unittest.TestCase):
    def test_create_and_authenticate(self):
        mailbox = Mailbox()
        mailbox.request = Mock(side_effect=[
            {"hydra:member": [{"domain": "example.com", "isActive": True, "isPrivate": False}]},
            {"id": "mail-id"}, {"token": "mail-token"},
        ])
        credentials = mailbox.create()
        self.assertTrue(credentials["address"].endswith("@example.com"))
        self.assertGreater(len(credentials["password"]), 20)
        mailbox.authenticate()
        self.assertEqual(credentials["token"], "mail-token")
        self.assertEqual(mailbox.request.call_count, 3)

    def test_wait_reads_message_and_returns_otp_without_sleep(self):
        mailbox = Mailbox()
        mailbox.request = Mock(side_effect=[
            {"hydra:member": [{"id": "one"}]}, message("OTP: 012345")])
        with patch("tempmail.time.sleep") as sleep:
            self.assertEqual(mailbox.wait_for_otp(10), "012345")
        sleep.assert_not_called()

    def test_poll_timeout_is_bounded(self):
        mailbox = Mailbox()
        mailbox.request = Mock(return_value={"hydra:member": []})
        with patch("tempmail.time.monotonic", side_effect=[0, 0, 9, 11]):
            with patch("tempmail.time.sleep") as sleep:
                with self.assertRaises(MailError):
                    mailbox.wait_for_otp(10, interval=5)
        sleep.assert_called_once_with(1)
        self.assertEqual(mailbox.request.call_count, 1)

    def test_authorization_and_no_credentials_in_errors(self):
        mailbox = Mailbox({"token": "private-mail-token"})
        mailbox.opener = Mock()
        mailbox.opener.open.return_value = io.BytesIO(json.dumps({"hydra:member": []}).encode())
        mailbox.request("/messages")
        req = mailbox.opener.open.call_args.args[0]
        self.assertEqual(req.get_header("Authorization"), "Bearer private-mail-token")
        mailbox.opener.open.side_effect = urllib.error.HTTPError("url", 429, "secret", {}, None)
        with self.assertRaises(MailError) as error:
            mailbox.request("/messages")
        self.assertNotIn("private-mail-token", str(error.exception))
        self.assertNotIn("secret", str(error.exception))


if __name__ == "__main__":
    unittest.main()
