"""Mail.tm adapter. Attribution: https://mail.tm/ (no API key required)."""

from datetime import datetime, timezone
from html.parser import HTMLParser
import json
import re
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request


class MailError(Exception):
    pass


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class _Text(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.hidden = 0

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style"}:
            self.hidden += 1

    def handle_endtag(self, tag):
        if tag in {"script", "style"}:
            self.hidden = max(0, self.hidden - 1)

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


def extract_vmos_otp(message):
    sender = message.get("from", {})
    address = sender.get("address", "") if isinstance(sender, dict) else ""
    domain = address.rsplit("@", 1)[-1].lower()
    if not any(domain == allowed or domain.endswith("." + allowed)
               for allowed in ("vmoscloud.com", "vmos.com")):
        return None
    pieces = [message.get("subject", ""), message.get("text", "")]
    html = message.get("html", [])
    for part in ([html] if isinstance(html, str) else html or []):
        if isinstance(part, str):
            parser = _Text()
            parser.feed(part)
            pieces.append(" ".join(parser.parts))
    text = "\n".join(value for value in pieces if isinstance(value, str))
    contextual = re.findall(
        r"(?:verification\s*code|verify\s*code|\botp\b|mã\s*xác\s*minh|验证码)"
        r"[^0-9]{0,80}([0-9]{6})(?![0-9])", text, re.I)
    codes = set(contextual or re.findall(r"(?<![0-9])[0-9]{6}(?![0-9])", text))
    return codes.pop() if len(codes) == 1 else None


class Mailbox:
    API = "https://api.mail.tm"

    def __init__(self, credentials=None):
        self.credentials = credentials or {}
        self.opener = urllib.request.build_opener(_NoRedirect())

    def request(self, path, payload=None, authenticated=True):
        headers = {"Accept": "application/ld+json", "Content-Type": "application/json"}
        if authenticated:
            headers["Authorization"] = "Bearer " + self.credentials["token"]
        data = None if payload is None else json.dumps(payload).encode()
        req = urllib.request.Request(self.API + path, data=data, headers=headers)
        try:
            with self.opener.open(req, timeout=20) as response:
                raw = response.read(2_097_153)
        except urllib.error.HTTPError as exc:
            status = exc.code
            exc.close()
            raise MailError(f"Mail.tm trả về HTTP {status}. Không tự tạo lại hộp thư.") from None
        except (urllib.error.URLError, OSError, TimeoutError):
            raise MailError("Không kết nối được Mail.tm; giữ file hộp thư để thử lại.") from None
        if len(raw) > 2_097_152:
            raise MailError("Thư vượt kích thước cho phép.")
        try:
            value = json.loads(raw)
        except (ValueError, UnicodeDecodeError):
            raise MailError("Mail.tm trả về dữ liệu không hợp lệ.") from None
        if not isinstance(value, dict):
            raise MailError("Định dạng API Mail.tm đã thay đổi.")
        return value

    def create(self):
        result = self.request("/domains", authenticated=False)
        domains = [item.get("domain") for item in result.get("hydra:member", [])
                   if isinstance(item, dict) and item.get("isActive") is True
                   and not item.get("isPrivate") and isinstance(item.get("domain"), str)]
        if not domains:
            raise MailError("Mail.tm chưa có tên miền dùng được.")
        address = "vmos" + secrets.token_hex(8) + "@" + domains[0]
        password = secrets.token_urlsafe(24)
        account = self.request("/accounts", {"address": address, "password": password}, False)
        self.credentials = {
            "address": address, "password": password, "id": account.get("id"),
            "created_at": datetime.now(timezone.utc).isoformat(),
        }
        return self.credentials

    def authenticate(self):
        result = self.request("/token", {
            "address": self.credentials["address"], "password": self.credentials["password"],
        }, False)
        if not isinstance(result.get("token"), str) or not result["token"]:
            raise MailError("Mail.tm chưa cấp token hộp thư.")
        self.credentials["token"] = result["token"]

    def wait_for_otp(self, timeout=180, interval=5):
        deadline = time.monotonic() + timeout
        seen = set()
        while time.monotonic() < deadline:
            result = self.request("/messages?page=1")
            for item in result.get("hydra:member", []):
                if not isinstance(item, dict):
                    continue
                ident = item.get("id")
                if not isinstance(ident, str) or not ident or ident in seen:
                    continue
                detail = self.request("/messages/" + urllib.parse.quote(ident, safe=""))
                seen.add(ident)
                code = extract_vmos_otp(detail)
                if code:
                    return code
            remaining = deadline - time.monotonic()
            if remaining > 0:
                time.sleep(min(interval, remaining))
        raise MailError("Hết thời gian chờ OTP. Kiểm tra CAPTCHA và việc VMOS chấp nhận mail tạm.")
