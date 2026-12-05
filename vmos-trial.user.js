// ==UserScript==
// @name         VMOS Trial — Mail & Progress
// @namespace    local.vmos-trial
// @version      1.4.3
// @description  Bảng nhỏ theo dõi đăng ký VMOS: Mail.tm, OTP tự động, nhận trial với CAPTCHA thủ công.
// @match        https://cloud.vmoscloud.com/*
// @match        https://www.vmoscloud.com/*
// @run-at       document-idle
// @noframes
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_setClipboard
// @grant        GM_addElement
// @connect      api.mail.tm
// @connect      api.vmoscloud.com
// @homepageURL  https://www.vmoscloud.com/
// @downloadURL  https://raw.githubusercontent.com/QuocHoa789/cl/main/vmos-trial.user.js
// @updateURL    https://raw.githubusercontent.com/QuocHoa789/cl/main/vmos-trial.user.js
// @license      MIT
// ==/UserScript==

/* Mail provider: https://mail.tm/ — no API key required. */
(() => {
  "use strict";

  const SITE = "https://cloud.vmoscloud.com";
  const MAIL = "https://api.mail.tm";
  const API = "https://api.vmoscloud.com/vcpcloud";
  const APP_VERSION = "312051517";
  const KEY = "vmos-trial-state-v1";
  const RESUME_KEY = "vmos-trial-tab-resume-v1";
  const VMOS_PATHS = new Set([
    "/api/user/checkEmail", "/api/sms/smsSend", "/api/user/login",
    "/api/user/updateUserPassword", "/api/user/updateUserPasswordV2",
    "/api/user/getUserInfo", "/api/newUserGuide/getNewUserGuideConfig_V2",
    "/api/newUserGuide/getCountryList", "/api/newUserGuide/getUserReceiveEquipment"
  ]);

  class ToolError extends Error {}
  const aborted = () => new DOMException("Đã dừng", "AbortError");
  const check = signal => { if (signal?.aborted) throw aborted(); };
  const pause = (ms, signal) => new Promise((resolve, reject) => {
    check(signal);
    const stop = () => { clearTimeout(timer); reject(aborted()); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
    signal?.addEventListener("abort", stop, {once: true});
  });
  const initial = () => ({
    version: 1, phase: "idle", email: "", mailbox: null, session: null, vmosPassword: "",
    requestedAt: 0, claimState: "none", terms: false, autoTrial: true, logs: [], accounts: []
  });
  const freshSecret = length => {
    const bytes = new Uint8Array(length);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  };
  const freshPassword = () => {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, byte => alphabet[byte % alphabet.length]).join("");
  };
  const md5 = value => {
    const bytes = new TextEncoder().encode(value);
    const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
    const message = new Uint8Array(paddedLength);
    message.set(bytes);
    message[bytes.length] = 0x80;
    const view = new DataView(message.buffer);
    view.setUint32(paddedLength - 8, bytes.length * 8, true);
    const shifts = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
    const constants = Array.from({length: 64}, (_, index) =>
      Math.floor(Math.abs(Math.sin(index + 1)) * 0x100000000) >>> 0);
    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    for (let offset = 0; offset < paddedLength; offset += 64) {
      let a = a0, b = b0, c = c0, d = d0;
      for (let i = 0; i < 64; i++) {
        let f, g, shift;
        if (i < 16) { f = (b & c) | (~b & d); g = i; shift = shifts[i % 4]; }
        else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; shift = shifts[4 + i % 4]; }
        else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; shift = shifts[8 + i % 4]; }
        else { f = c ^ (b | ~d); g = (7 * i) % 16; shift = shifts[12 + i % 4]; }
        const word = view.getUint32(offset + g * 4, true);
        const sum = (a + f + constants[i] + word) | 0;
        const rotated = (sum << shift) | (sum >>> (32 - shift));
        [a, b, c, d] = [d, (b + rotated) | 0, b, c];
      }
      a0 = (a0 + a) | 0; b0 = (b0 + b) | 0;
      c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
    }
    return [a0, b0, c0, d0].map(word => [0, 8, 16, 24]
      .map(shift => ((word >>> shift) & 0xff).toString(16).padStart(2, "0")).join("")).join("");
  };

  function openBrowserAccount(session, {storage, tabStorage, navigate, resumeTrial = false, now = Date.now}) {
    if (typeof session?.token !== "string" || !session.token || !session.userId) {
      throw new ToolError("Chưa có phiên VMOS hợp lệ để tự đăng nhập.");
    }
    let previousToken, previousUser, previousResume, snapshot = false;
    try {
      previousToken = storage.getItem("token");
      previousUser = storage.getItem("userId");
      previousResume = tabStorage.getItem(RESUME_KEY);
      snapshot = true;
      if (resumeTrial) {
        tabStorage.setItem(RESUME_KEY, JSON.stringify({userId: String(session.userId), createdAt: now()}));
      } else {
        tabStorage.removeItem(RESUME_KEY);
      }
      storage.setItem("token", session.token);
      storage.setItem("userId", String(session.userId));
      navigate(SITE + "/");
    } catch {
      if (snapshot) {
        try {
          for (const [store, key, value] of [[storage, "token", previousToken],
            [storage, "userId", previousUser], [tabStorage, RESUME_KEY, previousResume]]) {
            if (value === null) store.removeItem(key); else store.setItem(key, value);
          }
        } catch { /* The browser may have disabled all storage writes. */ }
      }
      throw new ToolError("Không tự mở được tài khoản. Phiên đã lưu trong tool; dùng nút Mở tài khoản để thử lại.");
    }
  }

  function takeTrialResume(state, {storage, tabStorage, now = Date.now}) {
    try {
      const raw = tabStorage.getItem(RESUME_KEY);
      if (!raw) return false;
      // Consume once, before network access. Ordinary reloads never repeat a claim.
      tabStorage.removeItem(RESUME_KEY);
      const marker = JSON.parse(raw);
      return !!(state.terms && state.autoTrial && state.session && state.claimState === "none" &&
        String(marker.userId) === String(state.session.userId) &&
        Number.isFinite(marker.createdAt) && now() >= marker.createdAt && now() - marker.createdAt < 300000 &&
        storage.getItem("token") === state.session.token &&
        storage.getItem("userId") === String(state.session.userId));
    } catch { return false; }
  }
  const textHTML = html => {
    if (typeof DOMParser === "undefined") return "";
    const doc = new DOMParser().parseFromString(html, "text/html");
    doc.querySelectorAll("script,style").forEach(node => node.remove());
    return doc.body.textContent || "";
  };

  function extractOTP(message, parseHTML = textHTML) {
    const address = message?.from?.address;
    if (typeof address !== "string") return null;
    const domain = address.slice(address.lastIndexOf("@") + 1).toLowerCase();
    if (!address.includes("@") || !["vmoscloud.com", "vmos.com"].some(
      allowed => domain === allowed || domain.endsWith("." + allowed))) return null;
    const html = typeof message.html === "string" ? [message.html] : message.html || [];
    const text = [message.subject, message.text,
      ...(Array.isArray(html) ? html.filter(value => typeof value === "string").map(parseHTML) : [])
    ].filter(value => typeof value === "string").join("\n");
    const context = [...text.matchAll(
      /(?:verification\s*code|verify\s*code|\botp\b|mã\s*xác\s*minh|验证码)[^0-9]{0,80}([0-9]{6})(?![0-9])/gi
    )].map(match => match[1]);
    const codes = new Set(context.length ? context : [...text.matchAll(/(?<![0-9])[0-9]{6}(?![0-9])/g)].map(match => match[0]));
    return codes.size === 1 ? [...codes][0] : null;
  }

  function transport(options, signal) {
    check(signal);
    const url = new URL(options.url);
    if (!["https://api.mail.tm", "https://api.vmoscloud.com"].includes(url.origin)) {
      return Promise.reject(new ToolError("Địa chỉ API không được hỗ trợ."));
    }
    return new Promise((resolve, reject) => {
      let handle, settled = false, timer;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
        if (error) reject(error); else resolve(value);
      };
      const stop = () => { finish(aborted()); handle?.abort(); };
      signal?.addEventListener("abort", stop, {once: true});
      // GM's fetch mode can ignore its timeout option on Chromium.
      timer = setTimeout(() => {
        finish(new ToolError("Hết thời gian chờ API; yêu cầu có thể đã được xử lý."));
        handle?.abort();
      }, 25000);
      try {
      handle = GM_xmlhttpRequest({
        ...options, timeout: 25000, anonymous: true, redirect: "error",
        onload(response) {
          let finalOrigin;
          try { finalOrigin = response.finalUrl ? new URL(response.finalUrl).origin : url.origin; }
          catch { finish(new ToolError("API trả về địa chỉ không hợp lệ.")); return; }
          if (finalOrigin !== url.origin) {
            finish(new ToolError("API chuyển hướng ngoài máy chủ được cho phép."));
            return;
          }
          if (response.status < 200 || response.status >= 300) {
            finish(new ToolError(`${url.hostname}: HTTP ${response.status}.`));
            return;
          }
          if ((response.responseText || "").length > 2097152) {
            finish(new ToolError("Phản hồi API quá lớn."));
            return;
          }
          try {
            const result = JSON.parse(response.responseText);
            if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error();
            finish(null, result);
          } catch {
            finish(new ToolError("API không trả về JSON hợp lệ."));
          }
        },
        ontimeout: () => finish(new ToolError("Hết thời gian chờ API; yêu cầu có thể đã được xử lý.")),
        onerror: () => finish(new ToolError("Không kết nối được API. Kiểm tra mạng/quyền Tampermonkey.")),
        onabort: () => finish(aborted())
      });
      } catch {
        finish(new ToolError("Không gọi được API Tampermonkey. Kiểm tra quyền kết nối của script."));
      }
      if (signal?.aborted) stop();
    });
  }

  class Engine {
    constructor({request, load, save, clear, captcha, update = () => {}, activateSession = async () => false,
      readBrowserSession = () => null,
      now = Date.now, sleep = pause, random = freshSecret, parseHTML = textHTML}) {
      Object.assign(this, {request, save, clear, captcha, update, activateSession,
        readBrowserSession, now, sleep, random, parseHTML});
      const saved = load();
      this.state = saved?.version === 1 ? {...initial(), ...saved} : initial();
      this.state.logs = Array.isArray(this.state.logs) ? this.state.logs.slice(-40) : [];
      this.state.accounts = Array.isArray(this.state.accounts) ? this.state.accounts : [];
      this.controller = null;
    }

    emit() { this.update(this.state, !!this.controller); }
    persist() {
      try { this.save(this.state); }
      catch { throw new ToolError("Không lưu được tiến trình trong Tampermonkey; đã dừng."); }
      this.emit();
    }
    log(message, phase) {
      if (phase) this.state.phase = phase;
      this.state.logs.push({time: this.now(), message});
      this.state.logs = this.state.logs.slice(-40);
      this.persist();
    }
    stop() { this.controller?.abort(); }
    reset() {
      if (this.controller) throw new ToolError("Bấm Dừng trước khi xóa dữ liệu.");
      this.clear();
      this.state = initial();
      this.emit();
    }
    newAccount() {
      if (this.controller) throw new ToolError("Bấm Dừng trước khi reset tài khoản.");
      const accounts = [...(this.state.accounts || [])];
      if (this.state.mailbox || this.state.session) {
        const account = JSON.parse(JSON.stringify({
          email: this.state.email, mailbox: this.state.mailbox, session: this.state.session,
          vmosPassword: this.state.vmosPassword, vmosPasswordSet: this.state.vmosPasswordSet,
          claimState: this.state.claimState, phase: this.state.phase,
          loginPending: !!this.state.loginPending, requestedAt: this.state.requestedAt,
          savedAt: this.now()
        }));
        const previous = accounts.findIndex(item => item.email === account.email);
        if (previous < 0) accounts.push(account); else accounts[previous] = account;
      }
      const next = {...initial(), accounts, terms: this.state.terms, autoTrial: this.state.autoTrial};
      next.logs.push({time: this.now(), message: "Đã reset. Tài khoản cũ được lưu trong lịch sử; bấm Bắt đầu để đăng ký tài khoản mới."});
      // Write the archive and new checkpoint together. On quota/write failure,
      // retain the current account instead of clearing its credentials first.
      try { this.save(next); }
      catch { throw new ToolError("Không lưu được tài khoản cũ; chưa reset. Hãy xuất dữ liệu trước."); }
      this.state = next;
      this.emit();
    }

    async mail(path, body, signal, token) {
      if (!/^\/(?:domains|accounts|token|messages(?:\/[A-Za-z0-9%._~-]+)?)(?:\?page=1)?$/.test(path)) {
        throw new ToolError("Đường dẫn Mail.tm không hợp lệ.");
      }
      const headers = {Accept: "application/ld+json", "Content-Type": "application/json"};
      if (token) headers.Authorization = "Bearer " + token;
      return this.request({url: MAIL + path, method: body === undefined ? "GET" : "POST",
        headers, ...(body === undefined ? {} : {data: JSON.stringify(body)})}, signal);
    }

    async vmos(path, body, signal, {auth = false, raw = false, allowCodes = []} = {}) {
      const base = path.split("?")[0];
      if (!VMOS_PATHS.has(base)) throw new ToolError("Đường dẫn VMOS không hợp lệ.");
      const headers = {
        "Content-Type": "application/json", "Accept-Language": "en", clientType: "web",
        "X-Tenant": "vmoscloud", appVersion: APP_VERSION,
        requestsource: "wechat-miniapp", SupplierType: "0"
      };
      if (base === "/api/user/login") {
        headers.registrationClientType = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i
          .test(globalThis.navigator?.userAgent || "") ? "h5" : "web";
        headers.channel = "web";
      }
      if (auth) {
        const session = this.state.session;
        if (!session?.token || !session.userId) throw new ToolError("Chưa có phiên VMOS.");
        headers.Token = session.token;
        headers.userId = String(session.userId);
      }
      const result = await this.request({url: API + path,
        method: body === undefined ? "GET" : "POST", headers,
        ...(body === undefined ? {} : {data: JSON.stringify(body)})}, signal);
      if (result.code !== 200 && !allowCodes.includes(result.code)) {
        // Only print the numeric error code, never API messages or tokens.
        const code = Number.isSafeInteger(result.code) ? result.code : "unknown";
        const message = code === 2017
          ? "VMOS từ chối phiên đăng nhập (2017). Hãy đăng nhập lại trên trang VMOS chính thức rồi thử lại."
          : `VMOS từ chối (code=${code}). Kiểm tra ưu đãi, CAPTCHA hoặc tên miền mail.`;
        const error = new ToolError(message);
        error.retryable = true;
        throw error;
      }
      return raw ? result : result.data;
    }

    async mailbox(signal) {
      if (!this.state.mailbox) {
        this.log("Lấy tên miền Mail.tm…", "mail");
        const result = await this.mail("/domains", undefined, signal);
        check(signal);
        const domain = result["hydra:member"]?.find(item => item.isActive === true &&
          !item.isPrivate && typeof item.domain === "string" && /^[a-z0-9.-]+$/i.test(item.domain));
        if (!domain) throw new ToolError("Mail.tm chưa có tên miền công khai khả dụng.");
        this.state.mailbox = {address: `vmos${this.random(8)}@${domain.domain}`,
          password: this.random(24), created: false};
        this.state.email = this.state.mailbox.address;
        // Save credentials before sending: an interrupted POST must never create a second inbox.
        this.persist();
        this.state.mailbox.createPending = true;
        this.persist();
        await this.mail("/accounts", {
          address: this.state.email, password: this.state.mailbox.password
        }, signal);
        this.state.mailbox.created = true;
        delete this.state.mailbox.createPending;
        this.persist();
        check(signal);
        this.log("Đã tạo hộp thư tạm.");
      }
      const mailbox = this.state.mailbox;
      // If account creation timed out, authenticate the saved address to recover
      // that same inbox. Never repeat POST /accounts on resume.
      const result = await this.mail("/token", {address: mailbox.address, password: mailbox.password}, signal);
      if (typeof result.token !== "string" || !result.token) {
        throw new ToolError("Không mở được hộp thư đã lưu. Không tự tạo hộp thư khác.");
      }
      mailbox.token = result.token;
      mailbox.created = true;
      delete mailbox.createPending;
      this.persist();
      check(signal);
    }

    async sendCode(signal) {
      const available = await this.vmos("/api/user/checkEmail?mobilePhone=" +
        encodeURIComponent(this.state.email), undefined, signal);
      check(signal);
      if (available !== true) {
        throw new ToolError("Email đã đăng ký hoặc chưa được VMOS chấp nhận. Kiểm tra trên website.");
      }
      this.log("Giải CAPTCHA gửi OTP trong cửa sổ Aliyun.", "captcha");
      await this.captcha(async proof => {
        check(signal);
        const previousRequestedAt = this.state.requestedAt;
        const previousOtpNotBefore = this.state.otpNotBefore;
        this.state.requestedAt = this.now();
        this.state.otpNotBefore = this.state.requestedAt - 5000;
        this.log("Đã nhận dữ liệu CAPTCHA. Đang yêu cầu VMOS gửi OTP…", "sending");
        let response;
        try {
          response = await this.vmos("/api/sms/smsSend", {
            smsType: 2, mobilePhone: this.state.email, captchaVerifyParam: proof
          }, signal, {raw: true, allowCodes: [1013]});
        } catch (error) {
          // A definite server rejection sent no code; let Tiếp tục open a new
          // challenge. A timed-out request keeps its timestamp for safe polling.
          if (error?.retryable) {
            this.state.requestedAt = previousRequestedAt;
            this.state.otpNotBefore = previousOtpNotBefore;
            this.persist();
          }
          throw error;
        }
        if (response.code === 1013) {
          this.state.otpNotBefore = Math.max(previousRequestedAt ? previousRequestedAt - 5000 : 0,
            this.state.requestedAt - 180000);
          this.log("VMOS báo OTP đã được yêu cầu gần đây (1013). Đang kiểm tra mã đã gửi, không gửi lặp.", "otp");
        } else {
          this.log("VMOS đã chấp nhận gửi OTP.", "otp");
        }
      }, signal);
      check(signal);
    }

    async otp(signal) {
      this.log("Đợi mail VMOS, tự đọc OTP (tối đa 3 phút)…", "otp");
      const deadline = this.now() + 180000;
      const seen = new Set();
      while (this.now() < deadline) {
        check(signal);
        const result = await this.mail("/messages?page=1", undefined, signal, this.state.mailbox.token);
        check(signal);
        for (const summary of (result["hydra:member"] || [])) {
          if (typeof summary.id !== "string" || seen.has(summary.id)) continue;
          const detail = await this.mail("/messages/" + encodeURIComponent(summary.id),
            undefined, signal, this.state.mailbox.token);
          check(signal);
          seen.add(summary.id);
          const received = Date.parse(detail.createdAt || summary.createdAt || "");
          const notBefore = Number.isFinite(this.state.otpNotBefore) ? this.state.otpNotBefore : this.state.requestedAt - 5000;
          if (!Number.isFinite(received) || received < notBefore) continue;
          const code = extractOTP(detail, this.parseHTML);
          if (code) return code;
        }
        await this.sleep(Math.min(5000, Math.max(0, deadline - this.now())), signal);
      }
      throw new ToolError("Hết thời gian chờ OTP. Dùng Gửi lại OTP sau khi kiểm tra CAPTCHA và hộp thư.");
    }

    async login(code, signal) {
      this.log("Đã đọc OTP; đang hoàn tất đăng ký…", "login");
      // Do not repeat a possibly completed login after navigation or network failure.
      this.state.loginPending = true;
      this.persist();
      let session;
      try {
        session = await this.vmos("/api/user/login", {
          mobilePhone: this.state.email, loginType: 0, verifyCode: code, channel: "web"
        }, signal);
      } catch (error) {
        if (error?.retryable) {
          this.state.loginPending = false;
          this.persist();
        }
        throw error;
      }
      if (typeof session?.token !== "string" || !session.token || !session.userId) {
        throw new ToolError("VMOS chưa trả về phiên hợp lệ; kiểm tra tài khoản trên website.");
      }
      this.state.session = {token: session.token, userId: session.userId, email: this.state.email};
      this.state.loginPending = false;
      this.log("Đã đăng ký/đăng nhập thành công; phiên đã lưu trong Tampermonkey.", "registered");
      check(signal);
    }

    async setVmosPassword(signal) {
      if (!this.state.session || !this.state.mailbox?.address || !this.state.mailbox?.password) {
        throw new ToolError("Cần tài khoản VMOS và hộp thư đang mở để tạo mật khẩu.");
      }
      try {
        const current = this.readBrowserSession();
        if (current?.token && current.userId &&
            String(current.userId) === String(this.state.session.userId) &&
            current.token !== this.state.session.token) {
          this.state.session.token = current.token;
          this.persist();
          this.log("Đã đồng bộ phiên VMOS mới cho cùng tài khoản.", "session");
        }
      } catch { /* Keep the saved session when browser storage is unavailable. */ }
      const mailboxToken = await this.mail("/token", {
        address: this.state.mailbox.address, password: this.state.mailbox.password
      }, signal);
      if (typeof mailboxToken.token !== "string" || !mailboxToken.token) {
        throw new ToolError("Không mở được hộp thư đã lưu để đọc OTP đặt mật khẩu.");
      }
      this.state.mailbox.token = mailboxToken.token;
      this.persist();
      if (!this.state.vmosPassword) {
        this.state.vmosPassword = freshPassword();
        this.persist();
      }
      this.log("Đang yêu cầu mã xác minh để đặt mật khẩu VMOS…", "password");
      const previousRequestedAt = this.state.requestedAt;
      const requestedAt = this.now();
      this.state.requestedAt = requestedAt;
      this.state.otpNotBefore = requestedAt - 5000;
      this.persist();
      try {
        const response = await this.vmos("/api/sms/smsSend", {
          smsType: 6, mobilePhone: this.state.email
        }, signal, {auth: true, raw: true, allowCodes: [1013]});
        if (response.code === 1013) {
          this.state.otpNotBefore = Math.max(previousRequestedAt ? previousRequestedAt - 5000 : 0,
            requestedAt - 180000);
          this.persist();
        }
      } catch (error) {
        if (error?.retryable) {
          this.state.requestedAt = previousRequestedAt;
          this.persist();
        }
        throw error;
      }
      const code = await this.otp(signal);
      check(signal);
      this.log("Đã nhận mã; đang đặt mật khẩu VMOS…", "password");
      await this.vmos("/api/user/updateUserPasswordV2", {
        mobilePhone: this.state.email,
        verifyCode: code,
        newPassword: md5(this.state.vmosPassword)
      }, signal, {auth: true});
      check(signal);
      this.state.vmosPasswordSet = true;
      this.log("Đã tạo mật khẩu VMOS và lưu cùng tài khoản.", "password-done");
    }

    async trial(signal) {
      if (this.state.claimState === "done") {
        this.log("Máy trial đã được VMOS xác nhận trước đó.", "done");
        return;
      }
      if (this.state.claimState === "pending") {
        throw new ToolError("Lần nhận máy trước chưa rõ kết quả. Mở tài khoản để kiểm tra, không tự gửi lại.");
      }
      this.log("Kiểm tra tài khoản, ưu đãi và máy còn trống…", "trial");
      const user = await this.vmos("/api/user/getUserInfo", undefined, signal, {auth: true});
      check(signal);
      if (String(user?.userId) !== String(this.state.session.userId)) {
        throw new ToolError("Phiên đã hết hạn hoặc không khớp tài khoản.");
      }
      const offer = await this.vmos("/api/newUserGuide/getNewUserGuideConfig_V2", undefined, signal, {auth: true});
      check(signal);
      if (!offer?.guideId || !(offer.showNewUserPop || offer.showFloatBall)) {
        throw new ToolError("Tài khoản chưa có ưu đãi nhận máy miễn phí đang khả dụng.");
      }
      const countries = await this.vmos("/api/newUserGuide/getCountryList", undefined, signal, {auth: true});
      check(signal);
      const country = Array.isArray(countries) && countries.find(item =>
        typeof item.deviceCount === "number" && item.deviceCount > 0 && item.armCountryCode);
      if (!country) throw new ToolError("Hiện chưa có máy trial còn trống.");
      this.log("Còn máy trial. Giải CAPTCHA thứ hai để nhận máy.", "trial-captcha");
      await this.captcha(async proof => {
        check(signal);
        this.state.claimState = "pending";
        this.log("Đang gửi yêu cầu nhận máy miễn phí…", "claim");
        try {
          await this.vmos("/api/newUserGuide/getUserReceiveEquipment", {
            guideId: offer.guideId, countryCode: country.armCountryCode, captchaVerifyParam: proof
          }, signal, {auth: true});
        } catch (error) {
          // A server response means this proof was rejected; a network timeout may
          // have completed the claim and must remain pending for manual checking.
          if (error?.retryable) this.state.claimState = "none";
          throw error;
        }
        this.state.claimState = "done";
        this.log("VMOS đã xác nhận nhận máy. Bấm Mở tài khoản để xem.", "done");
      }, signal);
      check(signal);
    }

    async run({terms = false, autoTrial = true, resend = false, trialOnly = false,
      setPasswordOnly = false} = {}) {
      if (this.controller) return;
      if (!terms && !this.state.terms) throw new ToolError("Đọc và đánh dấu đồng ý điều khoản trước khi bắt đầu.");
      this.controller = new AbortController();
      const signal = this.controller.signal;
      try {
        this.state.terms = true;
        this.state.autoTrial = autoTrial;
        this.persist();
        if (setPasswordOnly) {
          await this.setVmosPassword(signal);
          if (await this.activateSession(this.state.session, {resumeTrial: autoTrial, signal})) return;
          return;
        }
        if (!this.state.session) {
          if (trialOnly) throw new ToolError("Chưa có tài khoản đã đăng ký trong tool.");
          if (this.state.loginPending) {
            throw new ToolError("Lần gửi OTP trước chưa rõ kết quả. Đăng nhập trên website để kiểm tra; không tự gửi lại.");
          }
          await this.mailbox(signal);
          if (resend || !this.state.requestedAt) {
            if (resend && this.now() - this.state.requestedAt < 60000) {
              throw new ToolError("Chờ đủ 60 giây trước khi yêu cầu gửi lại OTP.");
            }
            await this.sendCode(signal);
          }
          const code = await this.otp(signal);
          check(signal);
          await this.login(code, signal);
          check(signal);
          await this.setVmosPassword(signal);
          check(signal);
          if (await this.activateSession(this.state.session, {resumeTrial: autoTrial, signal})) return;
        }
        if (!this.state.vmosPasswordSet) {
          await this.setVmosPassword(signal);
          if (await this.activateSession(this.state.session, {resumeTrial: autoTrial, signal})) return;
        }
        if (autoTrial || trialOnly) await this.trial(signal);
      } catch (error) {
        if (signal.aborted || error.name === "AbortError") {
          this.log("Đã dừng. Có thể tiếp tục từ tiến trình đã lưu; yêu cầu vừa gửi có thể đã được xử lý.");
        } else {
          this.log(error instanceof ToolError ? error.message : "Không thể tiếp tục; API hoặc trang có thể đã thay đổi.");
        }
      } finally {
        this.controller = null;
        this.emit();
      }
    }
  }

  // This function is serialized into a page-context script. Its callbacks and
  // Promise objects must belong to the same JavaScript realm as the Aliyun SDK.
  // The bridge carries only CAPTCHA data/results, never mailbox or VMOS tokens.
  function captchaPageBridge(options) {
    "use strict";
    const {mountId, fromPage, toPage} = options;
    const mount = document.getElementById(mountId);
    if (!mount) return;
    let instance, cancelled = false, submitted = false, resolveVerification, script, loadTimer;
    const report = (type, extra = {}) => mount.dispatchEvent(new CustomEvent(fromPage, {
      detail: JSON.stringify({type, ...extra})
    }));
    function teardown() {
      cancelled = true;
      clearTimeout(loadTimer);
      mount.removeEventListener(toPage, command);
      if (resolveVerification) {
        resolveVerification({captchaResult: false, bizResult: false});
        resolveVerification = null;
      }
      try {
        if (instance?.destroyCaptcha) instance.destroyCaptcha(); else instance?.hide?.();
      } catch { /* Cleanup must not strand the userscript's waiting Promise. */ }
    }
    function show() {
      if (cancelled) return;
      try { instance?.show?.(); }
      catch { report("error", {code: "show-failed"}); }
    }
    function command(event) {
      if (typeof event.detail !== "string") return;
      let message;
      try { message = JSON.parse(event.detail); } catch { return; }
      if (message.type === "show") show();
      else if (message.type === "destroy") teardown();
      else if (message.type === "result" && resolveVerification) {
        const resolve = resolveVerification;
        resolveVerification = null;
        resolve({captchaResult: message.ok === true, bizResult: message.ok === true});
      }
    }
    mount.addEventListener(toPage, command);
    report("connected");
    (async () => {
      if (typeof window.initAliyunCaptcha !== "function") {
        // Preserve VMOS's settings if the application initialized the SDK first.
        if (!window.AliyunCaptchaConfig) window.AliyunCaptchaConfig = {region: "sgp", prefix: "69r0rc"};
        await new Promise((resolve, reject) => {
          script = document.createElement("script");
          script.src = "https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js";
          script.onload = () => {clearTimeout(loadTimer); resolve();};
          script.onerror = () => {clearTimeout(loadTimer); reject(new Error("sdk-load"));};
          loadTimer = setTimeout(() => reject(new Error("sdk-load-timeout")), 20000);
          document.head.append(script);
        });
      }
      if (cancelled) return;
      if (typeof window.initAliyunCaptcha !== "function") throw new Error("sdk-unavailable");
      // Required even when displaying the puzzle with instance.show(). Keep this
      // real DOM button separate from VMOS's own login and CAPTCHA controls.
      const button = document.createElement("button");
      button.id = mountId + "-trigger";
      button.type = "button";
      button.hidden = true;
      button.textContent = "VMOS helper verification";
      mount.append(button);
      await window.initAliyunCaptcha({
        SceneId: "5jvar3wp", prefix: "69r0rc", region: "sgp", mode: "popup",
        element: "#" + mountId, button: "#" + button.id, immediate: true,
        slideStyle: {width: 360, height: 40}, language: "en", timeout: 15000,
        getInstance(value) {
          if (cancelled) {try {value.destroyCaptcha?.();} catch {} return;}
          instance = value;
          report("ready");
          show();
        },
        captchaVerifyCallback(proof) {
          if (cancelled || submitted || typeof proof !== "string" || !proof || proof.length > 65536) {
            return Promise.resolve({captchaResult: false, bizResult: false});
          }
          submitted = true;
          return new Promise(resolve => {
            resolveVerification = resolve;
            report("proof", {proof});
          });
        },
        onBizResultCallback(ok) {report("business-result", {ok: ok === true});},
        onError(error) {
          const code = typeof error === "string" ? error : error?.code || error?.Code || "sdk-error";
          report("error", {code: String(code).replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 80) || "sdk-error"});
        }
      });
    })().catch(() => {if (!cancelled) report("error", {code: "sdk-initialization"});});
  }

  function createCaptcha(mount, notify, {progress = () => {}, inject, random = freshSecret} = {}) {
    return (submit, signal) => new Promise((resolve, reject) => {
      check(signal);
      const fromPage = "vmos-captcha-out-" + random(12);
      const toPage = "vmos-captcha-in-" + random(12);
      let finished = false, submitted = false, businessDone = false, bridgeScript;
      let initTimer, hintTimer, finishTimer;
      const send = message => mount.dispatchEvent(new CustomEvent(toPage, {detail: JSON.stringify(message)}));
      const cleanup = () => {
        clearTimeout(initTimer);
        clearTimeout(hintTimer);
        clearTimeout(finishTimer);
        signal.removeEventListener("abort", stop);
        mount.removeEventListener(fromPage, receive);
        send({type: "destroy"});
        bridgeScript?.remove();
        notify(null);
        mount.replaceChildren();
      };
      const finish = (error) => {
        if (finished) return;
        finished = true;
        cleanup();
        if (error) reject(error); else resolve();
      };
      const stop = () => finish(aborted());
      signal.addEventListener("abort", stop, {once: true});
      async function receive(event) {
        if (finished || typeof event.detail !== "string") return;
        let message;
        try {message = JSON.parse(event.detail);} catch {return;}
        try {
          if (message.type === "connected") {
            progress("Đã kết nối cửa sổ CAPTCHA với tool; đang khởi tạo Aliyun…");
          } else if (message.type === "ready") {
            clearTimeout(initTimer);
            notify(() => send({type: "show"}));
            progress("CAPTCHA đã sẵn sàng. Giải trong cửa sổ Aliyun để gửi mã xác minh.");
            clearTimeout(hintTimer);
            hintTimer = setTimeout(() => {
              if (!finished && !submitted) progress("Tool chưa nhận dữ liệu CAPTCHA. Nếu đã giải, bấm Mở lại CAPTCHA hoặc Dừng rồi Tiếp tục; không cần reset tài khoản.");
            }, 60000);
          } else if (message.type === "proof") {
            if (submitted || typeof message.proof !== "string" || !message.proof || message.proof.length > 65536) return;
            submitted = true;
            clearTimeout(initTimer);
            clearTimeout(hintTimer);
            check(signal);
            await submit(message.proof);
            if (finished) return;
            businessDone = true;
            send({type: "result", ok: true});
            // Some SDK versions omit onBizResultCallback. Still wait until the
            // page-context Promise receives the actual server-confirmed result.
            finishTimer = setTimeout(() => finish(), 100);
          } else if (message.type === "business-result") {
            if (businessDone) {
              clearTimeout(finishTimer);
              finishTimer = setTimeout(() => finish(), 0);
            }
          } else if (message.type === "error") {
            const code = typeof message.code === "string" ? message.code.replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 80) : "sdk-error";
            finish(new ToolError("CAPTCHA Aliyun gặp lỗi (" + code + "). Bấm Tiếp tục để thử lại."));
          }
        } catch (error) {
          if (!finished) {
            send({type: "result", ok: false});
            finishTimer = setTimeout(() => finish(error), 0);
          }
        }
      }
      mount.addEventListener(fromPage, receive);
      notify(() => send({type: "show"}));
      initTimer = setTimeout(() => finish(new ToolError("CAPTCHA chưa kết nối/khởi tạo được sau 25 giây. Kiểm tra quyền Tampermonkey hoặc chặn script; bấm Tiếp tục để thử lại.")), 25000);
      const code = "(" + captchaPageBridge.toString() + ")(" + JSON.stringify({mountId: mount.id, fromPage, toPage}) + ");";
      try {
        if (inject) bridgeScript = inject(code);
        else if (typeof GM_addElement === "function") bridgeScript = GM_addElement(document.head, "script", {textContent: code});
        else {
          bridgeScript = document.createElement("script");
          bridgeScript.textContent = code;
          document.head.append(bridgeScript);
        }
      } catch {
        finish(new ToolError("Không kết nối được CAPTCHA với trang. Cập nhật/cấp quyền userscript trong Tampermonkey rồi thử lại."));
      }
    });
  }

  function install({navigate = url => location.assign(url)} = {}) {
    if (window.top !== window.self || document.getElementById("vmos-trial-panel")) return;
    const host = document.createElement("div");
    host.id = "vmos-trial-panel";
    host.style.cssText = "position:fixed;inset:auto 12px 12px auto;margin:0;padding:0;border:0;background:transparent;overflow:visible;z-index:2147483647;font:13px system-ui,sans-serif";
    const shadow = host.attachShadow({mode: "closed"});
    // Static markup only. API strings, email and logs are inserted through textContent.
    shadow.innerHTML = `
      <style>
        :host{color-scheme:light;color:#17243b;font:13px system-ui,sans-serif}
        *{box-sizing:border-box}button,input{font:inherit}button{cursor:pointer}
        .box{width:min(320px,calc(100vw - 24px));background:#fff;border:1px solid #dbe4f0;border-radius:14px;box-shadow:0 8px 32px #10244330;overflow:hidden}
        header{display:flex;align-items:center;gap:8px;background:#183d75;color:#fff;padding:11px 12px}
        header strong{flex:1}header button{background:#ffffff20;color:white;border:0;border-radius:6px;padding:3px 9px}
        .body{padding:12px;max-height:min(620px,75vh);overflow:auto}.body[hidden]{display:none}
        p{margin:0 0 9px;line-height:1.45}.muted{font-size:11px;color:#536176}a{color:#1758b6}
        label{display:flex;align-items:flex-start;gap:6px;margin:8px 0;font-size:12px;line-height:1.4}
        input{accent-color:#1c63c5}#email{display:block;overflow-wrap:anywhere;font-weight:600;user-select:all;padding:7px;background:#eef4fc;border-radius:6px;margin-bottom:6px}
        ol{list-style:none;margin:10px 0;padding:0;display:flex;gap:4px;flex-wrap:wrap}
        li{font-size:11px;border:1px solid #d5deec;padding:3px 6px;border-radius:20px;color:#69768b}
        li[data-state=active]{background:#e5efff;border-color:#2971d4;color:#164780}li[data-state=done]{background:#e8f6ec;border-color:#b9ddc4;color:#23683b}
        #status{font-size:12px;min-height:34px}#logs{height:110px;overflow:auto;background:#f5f7fb;border-radius:6px;padding:7px;font-size:11px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere}
        .buttons{display:flex;gap:6px;flex-wrap:wrap;margin:9px 0}button{border:1px solid #cbd7e8;background:white;color:#163d70;border-radius:7px;padding:7px 9px}
        button.primary{background:#1b63c8;color:white;border-color:#1b63c8}button:disabled{opacity:.45;cursor:default}button:focus-visible,a:focus-visible{outline:2px solid #e89d20;outline-offset:2px}
        #captcha{background:#fff4dc;border-color:#e6bc62}footer{display:flex;justify-content:space-between;gap:8px;margin-top:9px;font-size:11px}details{margin-top:6px}summary{cursor:pointer}
        #credentials{border:1px solid #dbe4f0;border-radius:8px;padding:8px;margin:9px 0;background:#f8fbff}
        #credentials[hidden]{display:none}#credentials summary{font-weight:600;margin-bottom:7px}
        #account-select{font:inherit;width:100%;padding:5px;border:1px solid #cbd7e8;border-radius:5px;background:#fff;color:#17243b}
        .account-row{margin:7px 0;font-size:12px;overflow-wrap:anywhere}.account-row strong{display:block;font-size:11px;color:#536176;margin-bottom:2px}
        #account-email,#account-uid{user-select:all}#mail-password,#vmos-password{width:100%;padding:6px;border:1px solid #cbd7e8;border-radius:5px;background:#fff;color:#17243b}
        #captcha-strip{padding:7px 10px;background:#fff4dc;color:#5b420e;font-size:12px;border-top:1px solid #e6bc62}
        #captcha-strip[hidden]{display:none}#captcha-strip .buttons{margin:5px 0 0}#captcha-strip button{padding:5px 8px}
        #captcha-strip-status{display:block;max-height:34px;overflow:hidden;line-height:1.4}
      </style>
      <section class="box" aria-label="VMOS Trial">
        <header><strong>VMOS Trial <small>v1.4.3</small></strong><button id="fold" title="Thu gọn" aria-expanded="true">−</button></header>
        <div id="captcha-strip" hidden><span id="captcha-strip-status" role="status">Đang chờ bạn giải CAPTCHA.</span><div class="buttons"><button id="captcha-reopen">Mở lại CAPTCHA</button><button id="captcha-stop">Dừng</button></div></div>
        <div class="body" id="body">
          <p class="muted">Mail + OTP tự động · CAPTCHA bạn tự giải.</p>
          <span id="email">Chưa tạo email</span>
          <ol aria-label="Tiến trình"><li>Mail</li><li>CAPTCHA</li><li>OTP</li><li>Đăng ký</li><li>Trial</li></ol>
          <p id="status" role="status" aria-live="polite">Sẵn sàng.</p>
          <label><input id="terms" type="checkbox"><span>Tôi đồng ý <a href="https://www.vmoscloud.com/tos/user.html" target="_blank" rel="noopener noreferrer">điều khoản VMOS</a> và <a href="https://www.vmoscloud.com/tos/privacy-policy.html" target="_blank" rel="noopener noreferrer">quyền riêng tư</a>.</span></label>
          <label><input id="autoTrial" type="checkbox" checked><span>Nhận trial nếu tài khoản đủ điều kiện</span></label>
          <div class="buttons"><button class="primary" id="start">Bắt đầu</button><button id="stop" disabled>Dừng</button><button id="captcha" hidden>Mở CAPTCHA</button></div>
          <div class="buttons"><button id="resend" disabled>Gửi lại OTP</button><button id="trial" disabled>Nhận trial</button><button id="open" disabled>Mở tài khoản</button></div>
          <div class="buttons"><button id="new-account" disabled>Reset / TK mới</button><button id="set-password" disabled>Tạo mật khẩu VMOS</button></div>
          <details id="credentials" hidden open>
            <summary>Thông tin tài khoản</summary>
            <select id="account-select" aria-label="Chọn tài khoản đã lưu"></select>
            <div class="account-row"><strong>Email đăng nhập VMOS</strong><span id="account-email"></span></div>
            <div class="account-row"><strong>UID VMOS</strong><span id="account-uid"></span></div>
            <div class="account-row"><strong>Mật khẩu VMOS</strong><input id="vmos-password" type="password" readonly autocomplete="off" aria-label="Mật khẩu VMOS"></div>
            <div class="account-row"><strong>Mật khẩu hộp thư Mail.tm</strong><input id="mail-password" type="password" readonly autocomplete="off" aria-label="Mật khẩu hộp thư Mail.tm"></div>
            <div class="buttons"><button id="reveal-vmos-password" aria-pressed="false">Hiện MK VMOS</button><button id="reveal-password" aria-pressed="false">Hiện MK mail</button><button id="copy-account">Copy thông tin TK</button><button id="export-account">Xuất TK này</button></div>
            <p class="muted">Mật khẩu được tạo ngẫu nhiên và lưu trong Tampermonkey cùng thông tin tài khoản. Không chia sẻ thông tin này.</p>
          </details>
          <details open><summary>Nhật ký tiến trình</summary><div id="logs" role="log" aria-live="off"></div></details>
          <footer><a href="https://mail.tm/" target="_blank" rel="noopener noreferrer">Mail bởi Mail.tm</a><span><button id="copy" disabled>Copy mail</button> <button id="export" disabled>Xuất tất cả</button> <button id="clear">Xóa hết</button></span></footer>
          <p class="muted" style="margin:8px 0 0">Mail tạm có thể bị VMOS từ chối. Tài khoản, hộp thư và tiến trình chỉ lưu trong Tampermonkey trên trình duyệt này.</p>
        </div>
      </section>`;
    document.body.append(host);
    const el = id => shadow.getElementById(id);
    // Aliyun needs a regular DOM element, outside the shadow tree.
    const mount = document.createElement("div");
    mount.id = "vmos-tm-captcha-" + freshSecret(6);
    document.body.append(mount);
    let reopen = null;
    let captchaMode = false, foldedBeforeCaptcha = false;
    let selectedAccount = "current", revealPassword = false, revealVmosPassword = false, lastCurrentEmail = "";
    const cloud = location.origin === SITE;
    function keepVisible() {
      if (!document.body) return;
      if (!host.isConnected) document.body.append(host);
      if (!mount.isConnected) document.body.append(mount);
      let topLayer = false;
      if (typeof host.showPopover === "function") {
        try {
          host.setAttribute("popover", "manual");
          if (!host.matches(":popover-open")) host.showPopover();
          topLayer = true;
        } catch { host.removeAttribute("popover"); }
      }
      if (!topLayer && document.body.lastElementChild !== host) document.body.append(host);
    }
    let observedBody;
    const visibilityObserver = new MutationObserver(() => {
      if (observedBody !== document.body) watchBody();
      keepVisible();
    });
    function watchBody() {
      observedBody = document.body;
      visibilityObserver.disconnect();
      if (!document.documentElement) return;
      visibilityObserver.observe(document.documentElement, {childList: true});
      if (observedBody) visibilityObserver.observe(observedBody, {childList: true});
    }
    watchBody();
    keepVisible();
    function viewedAccount(state) {
      return selectedAccount === "current" ? state :
        state.accounts?.find(account => "saved:" + account.email === selectedAccount);
    }
    function renderAccount(state) {
      const accounts = state.accounts || [];
      const currentEmail = state.session ? state.email : "";
      if (currentEmail && currentEmail !== lastCurrentEmail) {
        selectedAccount = "current";
        revealPassword = false;
        revealVmosPassword = false;
      }
      lastCurrentEmail = currentEmail;
      el("credentials").hidden = !state.session && accounts.length === 0;
      const select = el("account-select");
      select.replaceChildren();
      if (state.session) {
        const current = document.createElement("option");
        current.value = "current";
        current.textContent = "Hiện tại: " + state.email;
        select.append(current);
      }
      for (const account of accounts) {
        const option = document.createElement("option");
        option.value = "saved:" + account.email;
        option.textContent = "Đã lưu: " + account.email;
        select.append(option);
      }
      if (![...select.options].some(option => option.value === selectedAccount)) {
        selectedAccount = select.options[select.options.length - 1]?.value || "current";
        revealPassword = false;
        revealVmosPassword = false;
      }
      select.value = selectedAccount;
      const account = viewedAccount(state);
      el("account-email").textContent = account?.email || "";
      el("account-uid").textContent = account?.session?.userId ? String(account.session.userId) : "Chưa xác nhận đăng ký";
      el("vmos-password").value = account?.vmosPassword || "";
      el("vmos-password").type = revealVmosPassword ? "text" : "password";
      el("reveal-vmos-password").textContent = revealVmosPassword ? "Ẩn MK VMOS" : "Hiện MK VMOS";
      el("reveal-vmos-password").setAttribute("aria-pressed", String(revealVmosPassword));
      el("reveal-vmos-password").disabled = !account?.vmosPassword;
      el("mail-password").value = account?.mailbox?.password || "";
      el("mail-password").type = revealPassword ? "text" : "password";
      el("reveal-password").textContent = revealPassword ? "Ẩn MK mail" : "Hiện MK mail";
      el("reveal-password").setAttribute("aria-pressed", String(revealPassword));
      el("reveal-password").disabled = !account?.mailbox?.password;
      el("copy-account").disabled = !account?.email;
      el("export-account").disabled = !account?.email;
    }
    const engine = new Engine({
      request: transport,
      load: () => GM_getValue(KEY, null),
      save: state => GM_setValue(KEY, JSON.parse(JSON.stringify(state))),
      clear: () => GM_deleteValue(KEY),
      readBrowserSession: () => {
        try {
          return {token: unsafeWindow.localStorage.getItem("token"),
            userId: unsafeWindow.localStorage.getItem("userId")};
        } catch { return null; }
      },
      activateSession: async (session, {resumeTrial, signal}) => {
        check(signal);
        engine.log("Đăng ký thành công. Đang tự vào tài khoản VMOS…", "registered");
        openBrowserAccount(session, {storage: localStorage, tabStorage: sessionStorage, navigate, resumeTrial});
        return true;
      },
      captcha: createCaptcha(mount, fn => {
        reopen = fn;
        el("captcha").hidden = !fn;
        if (fn && !captchaMode) {
          foldedBeforeCaptcha = el("body").hidden;
          el("body").hidden = true;
        } else if (!fn && captchaMode) {
          el("body").hidden = foldedBeforeCaptcha;
        }
        captchaMode = !!fn;
        el("captcha-strip").hidden = !captchaMode;
        host.style.inset = captchaMode ? "12px 12px auto auto" : "auto 12px 12px auto";
        el("fold").textContent = el("body").hidden ? "+" : "−";
        el("fold").setAttribute("aria-expanded", String(!el("body").hidden));
        // Use a small control strip above the CAPTCHA mask, leaving the puzzle
        // area clear. Never lower the helper underneath a full-screen overlay.
        keepVisible();
      }, {progress: message => engine.log(message)}),
      update(state, busy) {
        el("email").textContent = state.email || "Chưa tạo email";
        const last = state.logs.at(-1)?.message;
        el("status").textContent = last || (cloud ? "Sẵn sàng. Bấm Bắt đầu để tạo mail." : "Mở VMOS Cloud để bắt đầu.");
        el("captcha-strip-status").textContent = last || "Đang chờ bạn giải CAPTCHA.";
        el("captcha-stop").disabled = !busy;
        el("logs").textContent = state.logs.map(log =>
          new Date(log.time).toLocaleTimeString() + "  " + log.message).join("\n");
        el("logs").scrollTop = el("logs").scrollHeight;
        el("start").textContent = cloud ? (state.mailbox ? "Tiếp tục" : "Bắt đầu") : "Mở VMOS Cloud";
        el("start").disabled = busy || (cloud && state.claimState === "done");
        el("stop").disabled = !busy;
        el("resend").disabled = busy || !cloud || !state.mailbox || !!state.session || !!state.loginPending;
        el("trial").disabled = busy || !cloud || !state.session || state.claimState !== "none";
        el("open").disabled = busy || !cloud || !state.session;
        el("new-account").disabled = busy || !cloud || (!state.mailbox && !state.session);
        el("set-password").disabled = busy || !cloud || !state.session || !!state.vmosPasswordSet;
        el("copy").disabled = !state.email;
        el("export").disabled = busy || (!state.mailbox && !state.accounts?.length);
        el("clear").disabled = busy || !cloud;
        el("terms").disabled = busy || state.terms;
        el("autoTrial").disabled = busy;
        renderAccount(state);
        const phaseIndex = {idle: -1, mail: 0, captcha: 1, sending: 1, otp: 2,
          login: 3, registered: 3, password: 3, "password-done": 3,
          trial: 4, "trial-captcha": 4, claim: 4, done: 5}[state.phase] ?? -1;
        shadow.querySelectorAll("li").forEach((item, index) => {
          item.dataset.state = index < phaseIndex || (index === 3 && state.session) ? "done"
            : index === phaseIndex ? "active" : "waiting";
        });
      }
    });
    el("terms").checked = engine.state.terms;
    el("autoTrial").checked = engine.state.autoTrial;
    engine.emit();
    const report = error => {
      el("status").textContent = error instanceof ToolError ? error.message : "Không thể thực hiện thao tác.";
    };
    const run = async options => {
      if (!cloud) { navigate(SITE + "/"); return; }
      try {
        if (!navigator.locks?.request) throw new ToolError("Trình duyệt chưa hỗ trợ khóa tác vụ; dùng Chrome/Firefox phiên bản mới.");
        await navigator.locks.request("vmos-trial-userscript", {ifAvailable: true}, async lock => {
          if (!lock) throw new ToolError("Tool đang chạy ở tab VMOS khác. Dừng tab đó trước.");
          // Reload checkpoints written by another tab before doing anything.
          const saved = GM_getValue(KEY, null);
          if (saved?.version === 1 && !engine.controller) engine.state = {...initial(), ...saved};
          await engine.run({terms: el("terms").checked, autoTrial: el("autoTrial").checked, ...options});
        });
      } catch (error) { report(error); }
    };
    el("start").onclick = () => run();
    el("stop").onclick = () => engine.stop();
    el("resend").onclick = () => run({resend: true});
    el("trial").onclick = () => run({trialOnly: true});
    el("set-password").onclick = () => run({setPasswordOnly: true});
    el("captcha").onclick = () => reopen?.();
    el("captcha-reopen").onclick = () => reopen?.();
    el("captcha-stop").onclick = () => engine.stop();
    el("fold").onclick = () => {
      el("body").hidden = !el("body").hidden;
      el("fold").textContent = el("body").hidden ? "+" : "−";
      el("fold").setAttribute("aria-expanded", String(!el("body").hidden));
    };
    el("copy").onclick = () => {
      try { GM_setClipboard(engine.state.email, "text"); }
      catch { report(new ToolError("Không chép được mail; chọn và sao chép địa chỉ trong khung.")); }
    };
    el("account-select").onchange = () => {
      selectedAccount = el("account-select").value;
      revealPassword = false;
      revealVmosPassword = false;
      renderAccount(engine.state);
    };
    el("reveal-vmos-password").onclick = () => {
      revealVmosPassword = !revealVmosPassword;
      renderAccount(engine.state);
    };
    el("reveal-password").onclick = () => {
      revealPassword = !revealPassword;
      renderAccount(engine.state);
    };
    el("copy-account").onclick = () => {
      const account = viewedAccount(engine.state);
      if (!account?.email) return;
      const text = ["VMOS email: " + account.email,
        "VMOS UID: " + (account.session?.userId || "Chưa xác nhận"),
        "VMOS password: " + (account.vmosPassword || "Chưa tạo"),
        "Mail.tm email: " + (account.mailbox?.address || account.email),
        "Mail.tm password: " + (account.mailbox?.password || "Không có")].join("\n");
      try {
        GM_setClipboard(text, "text");
        el("status").textContent = "Đã copy thông tin TK và mật khẩu. Giữ riêng nội dung clipboard.";
      } catch { report(new ToolError("Không copy được thông tin TK; dùng Xuất TK này.")); }
    };
    el("open").onclick = () => {
      const session = engine.state.session;
      if (!session || engine.controller) return;
      if (!confirm("Mở tài khoản " + engine.state.email + " trong tab này? Tài khoản VMOS đang mở sẽ được chuyển sang tài khoản này.")) return;
      try {
        openBrowserAccount(session, {storage: localStorage, tabStorage: sessionStorage, navigate});
      } catch (error) { report(error); }
    };
    function downloadAccount(data) {
      const blob = new Blob([JSON.stringify(data, null, 2)], {type: "application/json"});
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "vmos-account-" + Date.now() + ".json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      el("status").textContent = "Đã xuất file có mật khẩu VMOS, mật khẩu mail và token. Giữ riêng file này.";
    }
    el("export").onclick = () => {
      const state = engine.state;
      downloadAccount({email: state.email, mailbox: state.mailbox, vmosPassword: state.vmosPassword,
        session: state.session, claimState: state.claimState, accounts: state.accounts || []});
    };
    el("export-account").onclick = () => {
      const account = viewedAccount(engine.state);
      if (account?.email) downloadAccount({email: account.email, mailbox: account.mailbox,
        session: account.session, vmosPassword: account.vmosPassword, claimState: account.claimState});
    };
    el("new-account").onclick = async () => {
      if (!cloud || engine.controller) return;
      try {
        await navigator.locks.request("vmos-trial-userscript", {ifAvailable: true}, lock => {
          if (!lock) throw new ToolError("Tab khác đang chạy tool; chưa reset.");
          const saved = GM_getValue(KEY, null);
          if (saved?.version === 1) engine.state = {...initial(), ...saved};
          if (!confirm("Lưu tài khoản hiện tại vào lịch sử trên trình duyệt rồi reset để đăng ký TK mới? Tài khoản cũ trên VMOS vẫn giữ nguyên. Nếu lần gửi trước chưa rõ kết quả, kiểm tra trên VMOS trước khi tiếp tục.")) return;
          selectedAccount = "current";
          revealPassword = false;
          revealVmosPassword = false;
          engine.newAccount();
          el("terms").checked = engine.state.terms;
          el("autoTrial").checked = engine.state.autoTrial;
        });
      } catch (error) { report(error); }
    };
    el("clear").onclick = async () => {
      if (!confirm("Xóa toàn bộ dữ liệu tool và lịch sử tài khoản trên trình duyệt này? Hãy Xuất tất cả trước nếu cần giữ lại.")) return;
      try {
        await navigator.locks.request("vmos-trial-userscript", {ifAvailable: true}, lock => {
          if (!lock) throw new ToolError("Tab khác đang chạy tool; chưa xóa dữ liệu.");
          selectedAccount = "current";
          revealPassword = false;
          revealVmosPassword = false;
          engine.reset();
          el("terms").checked = false;
          el("autoTrial").checked = true;
        });
      } catch (error) { report(error); }
    };
    if (cloud && takeTrialResume(engine.state, {storage: localStorage, tabStorage: sessionStorage})) {
      engine.log("Đã vào tài khoản mới. Tiếp tục kiểm tra ưu đãi trial…", "registered");
      // This marker is private to the originating tab and consumed once. A
      // normal reload, mismatched account or pending claim cannot auto-resume.
      void run({trialOnly: true});
    }
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {Engine, ToolError, extractOTP, transport, createCaptcha, captchaPageBridge, initial, install, KEY,
      RESUME_KEY, openBrowserAccount, takeTrialResume};
  } else {
    install();
  }
})();
