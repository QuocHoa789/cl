(async () => {
  "use strict";
  const session = __VMOS_SESSION__;
  if (location.origin !== "https://cloud.vmoscloud.com") {
    alert("Chỉ chạy đoạn hỗ trợ này trong https://cloud.vmoscloud.com/");
    return;
  }
  if (document.getElementById("vmos-trial-helper")) return;
  const panel = document.createElement("section");
  panel.id = "vmos-trial-helper";
  panel.style.cssText = "position:fixed;inset:16px 16px auto;z-index:2147483000;background:white;color:#111;padding:20px;border:2px solid #1677ff;border-radius:12px;font:16px sans-serif;box-shadow:0 8px 40px #0004";
  const title = document.createElement("strong");
  title.textContent = "VMOS trial — " + session.email;
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  const mount = document.createElement("div");
  mount.id = "vmos-trial-captcha-" + Date.now();
  const action = document.createElement("button");
  action.type = "button";
  action.textContent = "Giải CAPTCHA nhận máy";
  action.disabled = true;
  action.style.cssText = "padding:12px;font:inherit;margin-right:12px";
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "Đóng";
  let captcha, cancelled = false, submitting = false, success = false, attempted = false;
  close.onclick = () => {
    cancelled = true;
    if (captcha?.destroyCaptcha) captcha.destroyCaptcha();
    panel.remove();
  };
  panel.append(title, status, mount, action, close);
  document.body.append(panel);
  const endpoints = new Set([
    "/api/user/getUserInfo",
    "/api/newUserGuide/getNewUserGuideConfig_V2",
    "/api/newUserGuide/getCountryList",
    "/api/newUserGuide/getUserReceiveEquipment"
  ]);
  async function api(path, body) {
    if (!endpoints.has(path)) throw new Error("Endpoint không được hỗ trợ.");
    const response = await fetch("https://api.vmoscloud.com/vcpcloud" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "Content-Type": "application/json", "Accept-Language": "en",
        "clientType": "web", "X-Tenant": "vmoscloud",
        "Token": session.token, "userId": String(session.userId)
      },
      credentials: "omit", redirect: "error", cache: "no-store",
      signal: AbortSignal.timeout(30000),
      ...(body === undefined ? {} : {body: JSON.stringify(body)})
    });
    if (!response.ok) throw new Error("VMOS HTTP " + response.status);
    const result = await response.json();
    if (result.code !== 200) throw new Error("VMOS từ chối yêu cầu (code=" + result.code + ").");
    return result.data;
  }
  try {
    status.textContent = "Đang kiểm tra tài khoản và ưu đãi miễn phí…";
    const user = await api("/api/user/getUserInfo");
    if (!user || String(user.userId) !== String(session.userId)) {
      throw new Error("Phiên không khớp tài khoản hoặc đã hết hạn.");
    }
    const offer = await api("/api/newUserGuide/getNewUserGuideConfig_V2");
    if (!offer || !(offer.showNewUserPop || offer.showFloatBall) || !offer.guideId) {
      throw new Error("Tài khoản không có ưu đãi nhận máy miễn phí đang khả dụng.");
    }
    const countries = await api("/api/newUserGuide/getCountryList");
    const available = Array.isArray(countries)
      ? countries.find(country => country.deviceCount > 0 && country.armCountryCode)
      : null;
    if (!available) throw new Error("Hiện chưa có máy trial còn trống.");
    if (cancelled) return;
    if (!window.initAliyunCaptcha) {
      await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js";
        script.onload = resolve;
        script.onerror = () => reject(new Error("Không tải được CAPTCHA Aliyun."));
        document.head.append(script);
      });
    }
    if (cancelled) return;
    const region = available.armCountryMsg || available.armCountryCode;
    status.textContent = "Máy còn trống ở " + region + ". Bấm nút và tự giải CAPTCHA để nhận.";
    window.initAliyunCaptcha({
      SceneId: "5jvar3wp", prefix: "69r0rc", mode: "popup",
      element: "#" + mount.id, region: "sgp", language: "en",
      slideStyle: {width: Math.min(360, innerWidth - 48), height: 40},
      getInstance(instance) {
        if (cancelled) { instance.destroyCaptcha?.(); return; }
        captcha = instance;
        action.disabled = false;
      },
      async captchaVerifyCallback(proof) {
        if (cancelled || submitting || success || attempted || !proof) return {captchaResult: false};
        attempted = true;
        submitting = true;
        action.disabled = true;
        status.textContent = "Đang gửi yêu cầu nhận máy miễn phí…";
        try {
          await api("/api/newUserGuide/getUserReceiveEquipment", {
            guideId: offer.guideId, countryCode: available.armCountryCode,
            captchaVerifyParam: proof
          });
          success = true;
          status.textContent = "VMOS đã xác nhận nhận máy. Bấm Mở tài khoản để xem máy.";
          action.textContent = "Mở tài khoản";
          action.disabled = false;
          action.onclick = () => {
            localStorage.setItem("token", session.token);
            localStorage.setItem("userId", String(session.userId));
            location.assign("https://cloud.vmoscloud.com/");
          };
          return {captchaResult: true};
        } catch (error) {
          // A timed-out claim might already have succeeded; never submit it again here.
          status.textContent = "Chưa xác nhận kết quả. " + error.message + " Kiểm tra máy trên website trước khi thử lại.";
          return {captchaResult: false};
        } finally {
          submitting = false;
        }
      },
      onBizResultCallback() {}
    });
    action.onclick = () => {
      if (!cancelled && !submitting && !success) captcha?.show();
    };
  } catch (error) {
    status.textContent = error.message + " Bạn có thể đóng khung này và tiếp tục trên VMOS.";
  }
})();
