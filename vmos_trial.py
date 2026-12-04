#!/usr/bin/env python3
"""Đăng ký VMOS bằng OTP; CAPTCHA được giải trên trang chính thức."""

import argparse
from datetime import datetime, timezone
from getpass import getpass
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid
import webbrowser

from tempmail import Mailbox, MailError


API = "https://api.vmoscloud.com/vcpcloud"
SITE = "https://cloud.vmoscloud.com/"
LOGIN = SITE + "login?channel=web"
TERMS = "https://www.vmoscloud.com/tos/user.html"
PRIVACY = "https://www.vmoscloud.com/tos/privacy-policy.html"


class VmosError(Exception):
    pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # Không chuyển tiếp OTP/token sang một địa chỉ khác.
        return None


class Client:
    def __init__(self):
        self.opener = urllib.request.build_opener(NoRedirect())
        self.session = None

    def request(self, endpoint, payload=None, query=None):
        url = API + endpoint
        if query:
            url += "?" + urllib.parse.urlencode(query)
        headers = {
            "Accept": "application/json",
            "Accept-Language": "en",
            "Content-Type": "application/json",
            "clientType": "web",
            "X-Tenant": "vmoscloud",
            "Origin": SITE.rstrip("/"),
            "Referer": SITE,
        }
        if self.session:
            headers["Token"] = self.session["token"]
            headers["userId"] = str(self.session["userId"])
        data = None
        if payload is not None:
            data = json.dumps(payload).encode("utf-8")
            headers["registrationClientType"] = "h5"
            headers["channel"] = "web"
        req = urllib.request.Request(url, data=data, headers=headers)
        try:
            with self.opener.open(req, timeout=30) as response:
                raw = response.read(1_048_577)
        except urllib.error.HTTPError as exc:
            status = exc.code
            exc.close()
            if status == 429:
                raise VmosError("VMOS giới hạn yêu cầu. Hãy thử lại sau.") from None
            raise VmosError(f"VMOS trả về HTTP {status}; yêu cầu chưa được xác nhận.") from None
        except (urllib.error.URLError, TimeoutError, OSError):
            raise VmosError(
                "Lỗi mạng hoặc hết thời gian chờ. Nếu vừa gửi OTP, kiểm tra trên "
                "website trước khi thử lại; server có thể đã xử lý."
            ) from None
        if len(raw) > 1_048_576:
            raise VmosError("Phản hồi VMOS vượt kích thước cho phép.")
        try:
            result = json.loads(raw)
        except (ValueError, UnicodeDecodeError):
            raise VmosError("VMOS không trả về JSON hợp lệ.") from None
        if not isinstance(result, dict):
            raise VmosError("Định dạng phản hồi VMOS đã thay đổi.")
        if result.get("code") != 200:
            # Không in nguyên phản hồi vì có thể chứa dữ liệu phiên.
            raise VmosError(f"VMOS từ chối yêu cầu (code={result.get('code')!r}). "
                            "Kiểm tra OTP hoặc tiếp tục trên website.")
        return result.get("data")

    def is_new_email(self, email):
        value = self.request("/api/user/checkEmail", query={"mobilePhone": email})
        if not isinstance(value, bool):
            raise VmosError("Không xác định được email đã đăng ký hay chưa.")
        return value

    def register(self, email, code):
        value = self.request("/api/user/login", payload={
            "mobilePhone": email,
            "loginType": 0,
            "verifyCode": code,
            "channel": "web",
        })
        if (not isinstance(value, dict) or not isinstance(value.get("token"), str)
                or not value["token"] or not value.get("userId")):
            raise VmosError("Server chưa trả về phiên hợp lệ. Kiểm tra trên website.")
        return value

    def trial_available(self):
        value = self.request("/api/user/checkReceiveEquipment")
        if not isinstance(value, bool):
            raise VmosError("Định dạng trạng thái trial đã thay đổi.")
        return value

    def trial_offer(self, session):
        self.session = session
        user = self.request("/api/user/getUserInfo")
        if not isinstance(user, dict) or str(user.get("userId")) != str(session["userId"]):
            raise VmosError("Phiên không khớp tài khoản hoặc đã hết hạn.")
        offer = self.request("/api/newUserGuide/getNewUserGuideConfig_V2")
        if (not isinstance(offer, dict) or not offer.get("guideId")
                or not (offer.get("showNewUserPop") or offer.get("showFloatBall"))):
            raise VmosError("Tài khoản chưa có ưu đãi nhận máy miễn phí khả dụng.")
        countries = self.request("/api/newUserGuide/getCountryList")
        if not isinstance(countries, list) or not any(
                isinstance(country, dict) and isinstance(country.get("deviceCount"), (int, float))
                and country["deviceCount"] > 0 and country.get("armCountryCode")
                for country in countries):
            raise VmosError("Hiện chưa có máy trial còn trống.")
        return offer


def valid_email(value):
    value = value.strip()
    if (len(value) > 254 or not re.fullmatch(
            r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}", value)
            or ".." in value):
        raise VmosError("Địa chỉ email không hợp lệ.")
    local, domain = value.rsplit("@", 1)
    if local.startswith(".") or local.endswith(".") or any(
            not part or part.startswith("-") or part.endswith("-")
            for part in domain.split(".")):
        raise VmosError("Địa chỉ email không hợp lệ.")
    return value


def open_url(url):
    try:
        termux = shutil.which("termux-open-url")
        if termux:
            return subprocess.run([termux, url], check=False).returncode == 0
        return webbrowser.open(url)
    except (OSError, webbrowser.Error):
        return False


def save_private(data, directory, prefix="session", suffix="json"):
    directory = directory.expanduser()
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    name = prefix + "-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    path = directory / f"{name}-{uuid.uuid4().hex[:8]}.{suffix}"
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
        if suffix == "json":
            json.dump(data, stream, ensure_ascii=False, indent=2)
        else:
            stream.write(data)
        stream.write("\n")
    return path.resolve()


def save_session(data, email, directory, mailbox_path=None):
    payload = {
        "email": email,
        "userId": data["userId"],
        "token": data["token"],
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    if mailbox_path:
        payload["mailbox_file"] = str(mailbox_path)
    return save_private(payload, directory)


def load_private(path, required):
    try:
        result = json.loads(path.expanduser().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise VmosError("Không đọc được file thông tin đã lưu.") from None
    if not isinstance(result, dict) or any(not result.get(key) for key in required):
        raise VmosError("File thiếu thông tin cần thiết.")
    return result


def prepare_trial(client, session, directory, copy=False, no_open=False):
    client.trial_offer(session)
    source = Path(__file__).with_name("trial_browser.js").read_text(encoding="utf-8")
    source = source.replace("__VMOS_SESSION__", json.dumps({
        key: session[key] for key in ("email", "token", "userId")
    }, ensure_ascii=True))
    bookmarklet = "javascript:void " + urllib.parse.quote(source, safe="")
    path = save_private(bookmarklet, directory, "trial-bookmarklet", "txt")
    print(f"Đoạn hỗ trợ nhận trial đã lưu: {path}")
    print("File chứa token riêng của tài khoản; không chia sẻ.")
    if copy:
        command = shutil.which("termux-clipboard-set")
        if command:
            try:
                result = subprocess.run([command], input=bookmarklet, text=True,
                                        check=False, timeout=10, capture_output=True)
                if result.returncode == 0:
                    print("Đã chép đoạn hỗ trợ vào clipboard.")
                else:
                    print("Không chép được clipboard; dùng lệnh cat bên dưới.")
            except (OSError, subprocess.TimeoutExpired):
                print("Clipboard chưa dùng được; dùng lệnh cat bên dưới.")
        else:
            print("Chưa có termux-clipboard-set; dùng lệnh cat bên dưới.")
    print(f"Xem để sao chép: cat '{path}'")
    print("Trong Chrome, tạo một dấu trang tên VMOS trial, sửa URL dấu trang thành đoạn trên.")
    print(f"Mở {SITE}, gõ tên dấu trang trên thanh địa chỉ và chọn dấu trang đó.")
    print("Bấm Giải CAPTCHA nhận máy. Sau khi giải, đoạn hỗ trợ tự gửi yêu cầu nhận máy.")
    if not no_open:
        open_url(SITE)
    return path


def print_trial(client):
    available = client.trial_available()
    print("VMOS đang hiển thị trial: " + ("CÓ" if available else "KHÔNG"))
    print("Đây là trạng thái chung, chưa xác nhận quyền nhận trial của tài khoản.")


def register(client, args):
    mailbox = None
    mailbox_path = None
    print(f"Điều khoản: {TERMS}\nQuyền riêng tư: {PRIVACY}")
    if input("Bạn đồng ý điều khoản để đăng ký? Gõ dong-y: ").strip() != "dong-y":
        print("Đã hủy; chưa gửi yêu cầu đăng ký.")
        return 0
    if getattr(args, "temp_mail", False):
        print("Mail tạm được cung cấp bởi https://mail.tm/ — VMOS có thể từ chối tên miền này.")
        mailbox = Mailbox()
        credentials = mailbox.create()
        # Lưu mật khẩu trước khi lấy token để có thể mở lại hộp thư nếu lỗi mạng.
        mailbox_path = save_private(credentials, args.session_dir, "mailbox")
        print(f"Thông tin mở lại hộp thư: {mailbox_path}")
        mailbox.authenticate()
        email = valid_email(credentials["address"])
        print(f"Email tạm: {email}")
    else:
        email = valid_email(args.email or input("Email bạn sở hữu: "))
    if not client.is_new_email(email):
        raise VmosError("Email này đã có tài khoản. Đăng nhập trên " + SITE)
    print(f"\nMở: {LOGIN}")
    print(f"1. Nhập email {email} trên website và tiếp tục.")
    print("2. Tự giải CAPTCHA để VMOS gửi OTP qua email.")
    if mailbox:
        print("3. Tool đang đợi mail và sẽ tự gửi OTP; bạn không cần nhập OTP trên website.")
    else:
        print("3. Quay về Termux, nhập OTP bên dưới trước khi nhập OTP trên website.")
    print("Nếu đã nhập OTP trên website, tài khoản có thể đã được tạo ở đó.")
    if not args.no_open and not open_url(LOGIN):
        print("Không mở được trình duyệt tự động; hãy mở link bên trên.")
    if mailbox:
        print(f"Đang chờ OTP tối đa {args.otp_timeout} giây (Ctrl+C để dừng)…")
        code = mailbox.wait_for_otp(timeout=args.otp_timeout)
        print("Đã nhận OTP từ email VMOS; đang hoàn tất đăng ký…")
    else:
        code = getpass("OTP 6 số (ẩn khi nhập, Enter để hủy): ").strip()
    if not code:
        print("Đã hủy.")
        return 0
    if not re.fullmatch(r"[0-9]{6}", code):
        raise VmosError("OTP phải gồm đúng 6 chữ số.")
    data = client.register(email, code)
    print("Server đã xác nhận đăng ký/đăng nhập thành công.")
    try:
        path = save_session(data, email, args.session_dir, mailbox_path)
    except OSError:
        print("Không lưu được phiên. Tài khoản đã được server xác nhận; "
              "bạn có thể đăng nhập bằng email trên website.", file=sys.stderr)
        return 1
    print(f"Phiên đã lưu: {path}")
    print("File có token đăng nhập, quyền 600; hãy giữ riêng.")
    print(f"Vào {SITE} và đăng nhập bằng email để kiểm tra/nhận trial.")
    print("Phiên trong file không tự đăng nhập vào Chrome.")
    if getattr(args, "claim_trial", False):
        try:
            prepare_trial(client, {**data, "email": email}, args.session_dir,
                          copy=args.copy, no_open=args.no_open)
        except VmosError as exc:
            print(f"Đăng ký đã xong; bước trial chưa sẵn sàng: {exc}")
            print(f"Thử lại bằng: python vmos_trial.py trial --session '{path}'")
            return 2
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("status", help="Kiểm tra trạng thái trial chung (chỉ đọc)")
    directory = Path(__file__).resolve().parent / "sessions"
    for name, description in (("register", "Đăng ký bằng email cá nhân hoặc mail tạm"),
                              ("auto", "Tạo mail tạm, tự đọc OTP, chuẩn bị nhận trial")):
        reg = sub.add_parser(name, help=description)
        group = reg.add_mutually_exclusive_group()
        group.add_argument("--email", help="Email bạn sở hữu (OTP nhập thủ công)")
        group.add_argument("--temp-mail", action="store_true", help="Dùng Mail.tm và tự đọc OTP")
        reg.add_argument("--claim-trial", action="store_true", help="Chuẩn bị nhận trial sau đăng ký")
        reg.add_argument("--no-trial", action="store_true", help="Bỏ bước trial")
        reg.add_argument("--otp-timeout", type=int, default=180, help="Số giây chờ OTP mail tạm")
        reg.add_argument("--copy", action="store_true", help="Chép bookmarklet trial vào clipboard")
        reg.add_argument("--no-open", action="store_true", help="Không tự mở trình duyệt")
        reg.add_argument("--session-dir", type=Path, default=directory,
                         help="Thư mục lưu phiên và thông tin hộp thư")
    trial = sub.add_parser("trial", help="Chuẩn bị nhận máy từ một phiên đã lưu")
    trial.add_argument("--session", type=Path, required=True)
    trial.add_argument("--copy", action="store_true")
    trial.add_argument("--no-open", action="store_true")
    otp = sub.add_parser("otp", help="Đọc OTP mới từ hộp thư tạm đã lưu")
    otp.add_argument("--mailbox", type=Path, required=True)
    otp.add_argument("--otp-timeout", type=int, default=180)
    args = parser.parse_args(argv)
    if hasattr(args, "otp_timeout") and not 5 <= args.otp_timeout <= 600:
        parser.error("--otp-timeout phải từ 5 đến 600 giây")
    if args.command in {"auto", "register"}:
        args.temp_mail = args.temp_mail or (args.command == "auto" and not args.email)
        args.claim_trial = (args.claim_trial or args.command == "auto") and not args.no_trial
    try:
        client = Client()
        if args.command == "status":
            print_trial(client)
            return 0
        if args.command == "trial":
            session = load_private(args.session, ("email", "token", "userId"))
            prepare_trial(client, session, args.session.expanduser().resolve().parent,
                          args.copy, args.no_open)
            return 0
        if args.command == "otp":
            mailbox = Mailbox(load_private(args.mailbox, ("address", "password")))
            mailbox.authenticate()
            print("Mail tạm bởi https://mail.tm/")
            print("Đang chờ OTP VMOS…")
            print("OTP: " + mailbox.wait_for_otp(args.otp_timeout))
            return 0
        return register(client, args)
    except (VmosError, MailError) as exc:
        print(f"Lỗi: {exc}", file=sys.stderr)
        return 1
    except OSError:
        print("Lỗi đọc/ghi file. Kiểm tra quyền truy cập và dung lượng Termux.", file=sys.stderr)
        return 1
    except (KeyboardInterrupt, EOFError):
        print("\nĐã dừng. Nếu vừa gửi OTP, kiểm tra trạng thái tài khoản trên website.")
        return 130


if __name__ == "__main__":
    sys.exit(main())
