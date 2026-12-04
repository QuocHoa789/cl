const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {JSDOM} = require("jsdom");

const source = fs.readFileSync(path.join(__dirname, "../vmos-trial.user.js"), "utf8");
const STATE = "vmos-trial-state-v1";
const waitFor = async predicate => {
  for (let i = 0; i < 80; i++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error("UI condition was not met");
};

function setup({saved, captchaAuto = true, origin = "https://cloud.vmoscloud.com/", locks} = {}) {
  const dom = new JSDOM("<!doctype html><html><head></head><body><p>VMOS existing page</p></body></html>", {
    url: origin, runScripts: "outside-only", pretendToBeVisual: true
  });
  const {window} = dom;
  const requests = [], storage = new Map(saved ? [[STATE, structuredClone(saved)]] : []);
  const roots = new Map();
  const original = window.Element.prototype.attachShadow;
  window.Element.prototype.attachShadow = function(options) {
    const root = original.call(this, options);
    roots.set(this, root);
    return root;
  };
  window.unsafeWindow = window;
  window.confirm = () => true;
  window.GM_getValue = (key, fallback) => structuredClone(storage.get(key) ?? fallback);
  window.GM_setValue = (key, value) => storage.set(key, structuredClone(value));
  window.GM_deleteValue = key => storage.delete(key);
  window.GM_setClipboard = () => {};
  let held = false;
  Object.defineProperty(window.navigator, "locks", {value: locks || {
    async request(name, options, callback) {
      if (held) return callback(null);
      held = true;
      try { return await callback({name}); } finally { held = false; }
    }
  }});
  const captchaInstances = [];
  window.initAliyunCaptcha = config => {
    const instance = {show() {}, hide() {}, destroyCaptcha() {}};
    captchaInstances.push(config);
    config.getInstance(instance);
    if (captchaAuto) window.queueMicrotask(() => config.captchaVerifyCallback("human-proof"));
  };
  window.GM_xmlhttpRequest = options => {
    const url = new URL(options.url);
    requests.push({url: url.href, method: options.method, headers: options.headers, data: options.data});
    const handle = {abort() { options.onabort?.(); }};
    let result;
    if (url.hostname === "api.mail.tm") {
      if (url.pathname === "/domains") result = {"hydra:member": [{isActive: true, isPrivate: false, domain: "example.test"}]};
      else if (url.pathname === "/accounts") result = {id: "inbox"};
      else if (url.pathname === "/token") result = {token: "mail-secret"};
      else if (url.pathname === "/messages") result = {"hydra:member": [{id: "otp"}]};
      else if (url.pathname === "/messages/otp") result = {
        createdAt: new Date().toISOString(), from: {address: "notify@vmoscloud.com"},
        subject: "Verification code: 012345", text: ""
      };
    } else if (url.pathname.endsWith("checkEmail")) result = {code: 200, data: true};
    else if (url.pathname.endsWith("smsSend")) result = {code: 200};
    else if (url.pathname.endsWith("/login")) result = {code: 200, data: {userId: 7, token: "private-session"}};
    else if (url.pathname.endsWith("getUserInfo")) result = {code: 200, data: {userId: 7}};
    else if (url.pathname.endsWith("getNewUserGuideConfig_V2")) result = {code: 200, data: {guideId: 1, showFloatBall: true}};
    else if (url.pathname.endsWith("getCountryList")) result = {code: 200, data: [{deviceCount: 1, armCountryCode: "us"}]};
    else if (url.pathname.endsWith("getUserReceiveEquipment")) result = {code: 200, data: {}};
    if (!result) throw new Error("Unexpected test request " + url.href);
    window.queueMicrotask(() => options.onload({status: 200, finalUrl: url.href, responseText: JSON.stringify(result)}));
    return handle;
  };
  window.eval(source);
  const root = roots.get(window.document.getElementById("vmos-trial-panel"));
  const el = id => root.getElementById(id);
  return {dom, window, root, el, requests, storage, captchaInstances};
}

test("installed panel performs registration and free claim then restores on reload", async () => {
  const app = setup();
  try {
    assert.equal(app.requests.length, 0, "installation does not contact providers");
    assert.equal(app.el("terms").checked, false);
    app.el("terms").checked = true;
    app.el("start").click();
    await waitFor(() => app.storage.get(STATE)?.claimState === "done" && app.el("stop").disabled);
    const state = app.storage.get(STATE);
    assert.equal(state.session.userId, 7);
    assert.equal(app.captchaInstances.length, 2);
    assert.equal(app.requests.filter(item => item.url.endsWith("/accounts")).length, 1);
    assert.equal(app.requests.filter(item => item.url.endsWith("getUserReceiveEquipment")).length, 1);
    assert.equal(app.el("open").disabled, false);
    assert.doesNotMatch(app.root.textContent, /private-session|mail-secret|human-proof|012345/);
    assert.equal(app.window.document.querySelector("body > p").textContent, "VMOS existing page");
    app.el("fold").click();
    assert.equal(app.el("body").hidden, true);
    app.el("fold").click();
    assert.equal(app.el("body").hidden, false);
    const restored = setup({saved: state});
    try {
      assert.equal(restored.requests.length, 0, "reload never starts registration automatically");
      assert.equal(restored.el("email").textContent, state.email);
      assert.equal(restored.el("start").disabled, true);
      assert.equal(restored.el("open").disabled, false);
      assert.equal(restored.el("logs").textContent.includes("xác nhận nhận máy"), true);
    } finally { restored.dom.window.close(); }
  } finally { app.dom.window.close(); }
});

test("stopping during manual CAPTCHA issues no OTP/login/claim request", async () => {
  const app = setup({captchaAuto: false});
  try {
    app.el("terms").checked = true;
    app.el("start").click();
    await waitFor(() => app.captchaInstances.length === 1);
    assert.equal(app.el("captcha").hidden, false);
    assert.equal(app.window.document.getElementById("vmos-trial-panel").style.zIndex, "1000");
    app.el("stop").click();
    await waitFor(() => app.el("stop").disabled);
    await app.captchaInstances[0].captchaVerifyCallback("late-proof");
    assert.equal(app.requests.filter(item => /smsSend|\/login$|getUserReceiveEquipment/.test(item.url)).length, 0);
    assert.equal(app.el("captcha").hidden, true);
    assert.equal(app.window.document.getElementById("vmos-trial-panel").style.zIndex, "2147480000");
    assert.match(app.el("status").textContent, /Đã dừng/);
  } finally { app.dom.window.close(); }
});

test("terms and cross-tab lock prevent requests", async () => {
  const app = setup();
  try {
    app.el("start").click();
    await waitFor(() => app.el("status").textContent.includes("đồng ý điều khoản"));
    assert.equal(app.requests.length, 0);
  } finally { app.dom.window.close(); }
  const locked = setup({locks: {request: async (name, options, callback) => callback(null)}});
  try {
    locked.el("terms").checked = true;
    locked.el("start").click();
    await waitFor(() => locked.el("status").textContent.includes("tab VMOS khác"));
    assert.equal(locked.requests.length, 0);
  } finally { locked.dom.window.close(); }
});

test("marketing page is a launcher and cannot delete cloud task state", () => {
  const app = setup({origin: "https://www.vmoscloud.com/"});
  try {
    assert.equal(app.el("start").textContent, "Mở VMOS Cloud");
    assert.equal(app.el("clear").disabled, true);
    assert.equal(app.requests.length, 0);
  } finally { app.dom.window.close(); }
});
