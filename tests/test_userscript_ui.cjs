const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {JSDOM} = require("jsdom");

const source = fs.readFileSync(path.join(__dirname, "../vmos-trial.user.js"), "utf8");
const STATE = "vmos-trial-state-v1";
const RESUME = "vmos-trial-tab-resume-v1";
const waitFor = async predicate => {
  for (let i = 0; i < 80; i++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error("UI condition was not met");
};

function setup({saved, captchaAuto = true, origin = "https://cloud.vmoscloud.com/", locks,
  tabResume, browserSession} = {}) {
  const dom = new JSDOM("<!doctype html><html><head></head><body><p>VMOS existing page</p></body></html>", {
    url: origin, runScripts: "outside-only", pretendToBeVisual: true
  });
  const {window} = dom;
  const requests = [], clipboard = [], navigations = [], storage = new Map(saved ? [[STATE, structuredClone(saved)]] : []);
  if (tabResume) window.sessionStorage.setItem(RESUME, typeof tabResume === "string" ? tabResume : JSON.stringify(tabResume));
  if (browserSession) {
    window.localStorage.setItem("token", browserSession.token);
    window.localStorage.setItem("userId", String(browserSession.userId));
  }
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
  window.GM_setClipboard = text => clipboard.push(text);
  window.GM_addElement = (parent, tag, attributes) => {
    const element = window.document.createElement(tag);
    Object.assign(element, attributes);
    parent.append(element);
    if (tag === "script" && attributes.textContent) window.eval(attributes.textContent);
    return element;
  };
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
    assert.ok(config.button, "Aliyun requires a real trigger even when using show()");
    assert.ok(window.document.querySelector(config.button));
    assert.equal(config.immediate, true);
    const instance = {show() {}, hide() {}, destroyCaptcha() {}};
    captchaInstances.push(config);
    config.getInstance(instance);
    if (captchaAuto) window.queueMicrotask(async () => {
      const result = await config.captchaVerifyCallback("human-proof");
      config.onBizResultCallback(result.bizResult);
    });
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
  window.module = {exports: {}};
  window.eval(source);
  window.module.exports.install({navigate: url => navigations.push(url)});
  const root = roots.get(window.document.getElementById("vmos-trial-panel"));
  const el = id => root.getElementById(id);
  return {dom, window, root, el, requests, storage, captchaInstances, clipboard, navigations};
}

test("new registration opens its account then resumes free trial once in the same tab", async () => {
  const app = setup();
  try {
    assert.equal(app.requests.length, 0, "installation does not contact providers");
    assert.equal(app.el("terms").checked, false);
    app.el("terms").checked = true;
    app.el("start").click();
    await waitFor(() => app.navigations.length === 1 && app.el("stop").disabled);
    const state = app.storage.get(STATE);
    assert.equal(state.session.userId, 7);
    assert.equal(app.captchaInstances.length, 1);
    assert.equal(app.requests.filter(item => item.url.endsWith("/accounts")).length, 1);
    assert.equal(app.requests.filter(item => item.url.endsWith("getUserReceiveEquipment")).length, 0);
    assert.deepEqual(app.navigations, ["https://cloud.vmoscloud.com/"]);
    assert.equal(app.window.localStorage.getItem("token"), state.session.token);
    assert.equal(app.window.localStorage.getItem("userId"), "7");
    assert.equal(app.el("open").disabled, false);
    assert.doesNotMatch(app.root.textContent, /private-session|mail-secret|human-proof|012345/);
    assert.equal(app.window.document.querySelector("body > p").textContent, "VMOS existing page");
    app.el("fold").click();
    assert.equal(app.el("body").hidden, true);
    app.el("fold").click();
    assert.equal(app.el("body").hidden, false);
    const resumed = setup({saved: state, tabResume: app.window.sessionStorage.getItem(RESUME), browserSession: state.session});
    let completed;
    try {
      await waitFor(() => resumed.storage.get(STATE)?.claimState === "done" && resumed.el("stop").disabled);
      completed = resumed.storage.get(STATE);
      assert.equal(resumed.requests.filter(item => item.url.endsWith("getUserReceiveEquipment")).length, 1);
      assert.equal(resumed.requests.filter(item => /\/accounts$|\/login$|smsSend/.test(item.url)).length, 0);
      assert.equal(resumed.window.sessionStorage.getItem(RESUME), null);
      assert.equal(resumed.navigations.length, 0);
    } finally { resumed.dom.window.close(); }
    const restored = setup({saved: completed});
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
    assert.equal(app.window.document.getElementById("vmos-trial-panel").style.zIndex, "2147483647");
    assert.equal(app.el("captcha-strip").hidden, false);
    assert.equal(app.el("body").hidden, true);
    app.el("captcha-stop").click();
    await waitFor(() => app.el("stop").disabled);
    await app.captchaInstances[0].captchaVerifyCallback("late-proof");
    assert.equal(app.requests.filter(item => /smsSend|\/login$|getUserReceiveEquipment/.test(item.url)).length, 0);
    assert.equal(app.el("captcha").hidden, true);
    assert.equal(app.window.document.getElementById("vmos-trial-panel").style.zIndex, "2147483647");
    assert.equal(app.el("captcha-strip").hidden, true);
    assert.equal(app.el("body").hidden, false);
    assert.match(app.el("status").textContent, /Đã dừng/);
  } finally { app.dom.window.close(); }
});

test("CAPTCHA controls remain above an inserted mask and survive page-body replacement", async () => {
  const app = setup({captchaAuto: false});
  try {
    app.el("terms").checked = true;
    app.el("start").click();
    await waitFor(() => app.captchaInstances.length === 1);
    const host = app.window.document.getElementById("vmos-trial-panel");
    const mask = app.window.document.createElement("div");
    mask.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:#0008";
    app.window.document.body.append(mask);
    await waitFor(() => app.window.document.body.lastElementChild === host);
    assert.equal(host.style.top, "12px");
    assert.equal(app.el("captcha-strip").hidden, false);
    const count = app.requests.length;
    app.window.document.body.replaceChildren(mask);
    await waitFor(() => host.isConnected && app.window.document.body.lastElementChild === host);
    assert.equal(app.el("captcha-strip").hidden, false);
    assert.equal(app.requests.length, count, "restoring the panel does not restart registration");
    app.el("captcha-stop").click();
    await waitFor(() => app.el("stop").disabled);
    assert.equal(app.el("body").hidden, false);
    assert.equal(host.style.bottom, "12px");
  } finally { app.dom.window.close(); }
});

test("ordinary reload, stale resume and mismatched browser account never auto-claim", () => {
  for (const kind of ["ordinary", "stale", "mismatch"]) {
    const state = {...registeredState(), autoTrial: true};
    const app = setup({saved: state,
      browserSession: kind === "mismatch" ? {token: "other-account", userId: 9} : state.session,
      tabResume: kind === "ordinary" ? null : {userId: "7", createdAt: Date.now() - (kind === "stale" ? 600000 : 0)}});
    try {
      assert.equal(app.requests.length, 0);
      assert.equal(app.navigations.length, 0);
      assert.equal(app.window.sessionStorage.getItem(RESUME), null);
    } finally { app.dom.window.close(); }
  }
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
    assert.equal(app.el("new-account").disabled, true);
    assert.equal(app.requests.length, 0);
  } finally { app.dom.window.close(); }
});

function registeredState() {
  return {version: 1, phase: "registered", terms: true, autoTrial: false, email: "first@example.test",
    mailbox: {address: "first@example.test", password: "mailbox-password", token: "mail-secret", created: true},
    session: {userId: 7, email: "first@example.test", token: "private-session"},
    requestedAt: Date.now() - 60000, claimState: "none", logs: [], accounts: []};
}

test("credentials appear after registration, distinguish VMOS OTP from mailbox password", () => {
  const app = setup({saved: registeredState()});
  try {
    assert.equal(app.el("credentials").hidden, false);
    assert.equal(app.el("account-email").textContent, "first@example.test");
    assert.equal(app.el("account-uid").textContent, "7");
    assert.match(app.el("vmos-password").textContent, /Chưa đặt.*OTP/);
    assert.equal(app.el("mail-password").value, "mailbox-password");
    assert.equal(app.el("mail-password").type, "password");
    app.el("reveal-password").click();
    assert.equal(app.el("mail-password").type, "text");
    app.el("reveal-password").click();
    assert.equal(app.el("mail-password").type, "password");
    app.el("copy-account").click();
    assert.match(app.clipboard.at(-1), /Mail.tm password: mailbox-password/);
    assert.match(app.clipboard.at(-1), /VMOS password: Chưa đặt/);
    assert.doesNotMatch(app.clipboard.at(-1), /private-session|mail-secret/);
    assert.doesNotMatch(app.el("logs").textContent, /mailbox-password|private-session/);
    assert.equal(app.requests.length, 0);
  } finally { app.dom.window.close(); }
});

test("reset archives the account without network requests and allows a fresh registration", async () => {
  const app = setup({saved: registeredState()});
  try {
    app.el("new-account").click();
    await waitFor(() => app.storage.get(STATE)?.accounts?.length === 1);
    const reset = app.storage.get(STATE);
    assert.equal(reset.email, "");
    assert.equal(reset.session, null);
    assert.equal(reset.mailbox, null);
    assert.equal(reset.accounts[0].email, "first@example.test");
    assert.equal(reset.accounts[0].mailbox.password, "mailbox-password");
    assert.equal(reset.accounts[0].session.token, "private-session");
    assert.equal(app.el("start").textContent, "Bắt đầu");
    assert.equal(app.requests.length, 0, "reset only prepares; registration starts on explicit click");
    assert.equal(app.el("account-email").textContent, "first@example.test");
    assert.equal(app.el("account-select").selectedOptions[0].textContent, "Đã lưu: first@example.test");
    app.el("start").click();
    await waitFor(() => app.storage.get(STATE)?.session && app.el("stop").disabled);
    const next = app.storage.get(STATE);
    assert.notEqual(next.email, "first@example.test");
    assert.equal(next.accounts.length, 1);
    assert.equal(app.el("account-email").textContent, next.email);
    app.el("account-select").value = "saved:first@example.test";
    app.el("account-select").dispatchEvent(new app.window.Event("change"));
    assert.equal(app.el("account-email").textContent, "first@example.test");
    assert.equal(app.el("mail-password").type, "password");
    assert.equal(app.el("mail-password").value, "mailbox-password");
    const restored = setup({saved: next});
    try {
      assert.equal(restored.el("account-select").options.length, 2);
      assert.equal(restored.requests.length, 0);
    } finally { restored.dom.window.close(); }
  } finally { app.dom.window.close(); }
});

test("cancelled reset and another active tab preserve current credentials", async () => {
  const app = setup({saved: registeredState()});
  try {
    app.window.confirm = () => false;
    app.el("new-account").click();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(app.storage.get(STATE).email, "first@example.test");
    assert.equal(app.storage.get(STATE).accounts.length, 0);
  } finally { app.dom.window.close(); }
  const locked = setup({saved: registeredState(), locks: {request: async (name, options, callback) => callback(null)}});
  try {
    locked.el("new-account").click();
    await waitFor(() => locked.el("status").textContent.includes("chưa reset"));
    assert.equal(locked.storage.get(STATE).session.token, "private-session");
  } finally { locked.dom.window.close(); }
});
