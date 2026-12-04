const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {webcrypto} = require("node:crypto");
const {JSDOM} = require("jsdom");

const source = fs.readFileSync(path.join(__dirname, "../vmos-trial.user.js"), "utf8");

function harness({blocked = false, fakeTimers = false, throwDestroy = false} = {}) {
  const dom = new JSDOM("<!doctype html><head></head><body><div id='captcha-test'></div></body>", {
    url: "https://cloud.vmoscloud.com/", runScripts: "outside-only"
  });
  const {window} = dom;
  const timers = new Map();
  let timerId = 0;
  // Deliberately separate the userscript's VM context from the page's realm.
  // Older tests called mock SDK callbacks from the same realm as the tool.
  const context = {
    module: {exports: {}}, document: window.document, window,
    CustomEvent: window.CustomEvent, DOMException, AbortController, crypto: webcrypto,
    setTimeout: fakeTimers ? (fn, ms) => {const id = ++timerId; timers.set(id, {fn, ms}); return id;} : setTimeout,
    clearTimeout: fakeTimers ? id => timers.delete(id) : clearTimeout
  };
  vm.runInNewContext(source, context);
  window.__throwDestroy = throwDestroy;
  window.eval(`window.initAliyunCaptcha = function(config) {
    if (!config.button || !document.querySelector(config.button)) throw Error('missing trigger');
    window.__sdkConfig = config;
    config.getInstance({show: function() {}, destroyCaptcha: function() {
      if (window.__throwDestroy) throw Error('cleanup failed');
    }});
    return Promise.resolve();
  };`);
  const mount = window.document.getElementById("captcha-test");
  const progress = [];
  const controller = new AbortController();
  let script;
  const captcha = context.module.exports.createCaptcha(mount, () => {}, {
    progress: message => progress.push(message),
    inject: code => {
      script = window.document.createElement("script");
      script.textContent = code;
      window.document.head.append(script);
      if (!blocked) window.eval(code);
      return script;
    }
  });
  return {window, context, progress, timers, mount,
    start: submit => captcha(submit, controller.signal),
    script: () => script,
    stop: () => controller.abort(),
    close() {controller.abort(); window.close();}};
}

test("realms bridge passes the original proof once and returns a page-native Promise", async () => {
  const app = harness();
  try {
    const proofs = [];
    const completion = app.start(async proof => {proofs.push(proof);});
    const sdk = app.window.__sdkConfig;
    assert.equal(sdk.immediate, true);
    assert.equal(app.window.document.querySelector(sdk.button).type, "button");
    const promise = sdk.captchaVerifyCallback("original-human-proof");
    assert.equal(promise instanceof app.window.Promise, true);
    const result = await promise;
    assert.equal(result.captchaResult, true);
    assert.equal(result.bizResult, true);
    sdk.onBizResultCallback(result.bizResult);
    await completion;
    assert.deepEqual(proofs, ["original-human-proof"]);
    const duplicate = await sdk.captchaVerifyCallback("duplicate-proof");
    assert.equal(duplicate.captchaResult, false);
    assert.equal(proofs.length, 1);
    assert.doesNotMatch(app.script().textContent, /api\.mail\.tm|vcpcloud|GM_xmlhttpRequest/);
    assert.match(app.progress.join(" "), /Đã kết nối.*sẵn sàng/);
  } finally {app.close();}
});

test("business rejection resolves the SDK with failure and reports the original error", async () => {
  const app = harness();
  try {
    const completion = app.start(async () => {throw new Error("server denied proof");});
    const sdk = app.window.__sdkConfig;
    const result = await sdk.captchaVerifyCallback("human-proof");
    assert.equal(result.captchaResult, false);
    await assert.rejects(completion, /server denied proof/);
  } finally {app.close();}
});

test("initialization error is reported instead of silently waiting for CAPTCHA", async () => {
  const app = harness();
  try {
    let submitted = false;
    const completion = app.start(async () => {submitted = true;});
    app.window.__sdkConfig.onError({code: "network.Error"});
    await assert.rejects(completion, /network.Error/);
    assert.equal(submitted, false);
  } finally {app.close();}
});

test("blocked page injection fails within the initialization timeout without sending OTP", async () => {
  const app = harness({blocked: true, fakeTimers: true});
  try {
    let submitted = false;
    const completion = app.start(async () => {submitted = true;});
    const timeout = [...app.timers.values()].find(timer => timer.ms === 25000);
    assert.ok(timeout);
    timeout.fn();
    await assert.rejects(completion, /25 giây/);
    assert.equal(submitted, false);
    assert.equal(app.timers.size, 0);
  } finally {app.close();}
});

test("SDK destruction errors cannot strand cancellation or send an OTP", async () => {
  const app = harness({throwDestroy: true});
  try {
    let submitted = false;
    const completion = app.start(async () => {submitted = true;});
    app.stop();
    await assert.rejects(completion, {name: "AbortError"});
    const late = await app.window.__sdkConfig.captchaVerifyCallback("late-proof");
    assert.equal(late.captchaResult, false);
    assert.equal(submitted, false);
  } finally {app.close();}
});
