const {test} = require("node:test");
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {Engine, ToolError, extractOTP, initial, openBrowserAccount, takeTrialResume, RESUME_KEY} = require("../vmos-trial.user.js");

const delay = () => Promise.resolve();

test("extractOTP accepts only a unique VMOS code from an allowed sender", () => {
  assert.equal(extractOTP({from: {address: "no-reply@vmoscloud.com"},
    subject: "Verification code: 012345", text: ""}), "012345");
  assert.equal(extractOTP({from: {address: "no-reply@vmoscloud.com.evil.test"},
    subject: "OTP: 012345", text: ""}), null);
  assert.equal(extractOTP({from: {address: "no-reply@vmoscloud.com"},
    subject: "012345 654321", text: ""}), null);
});

test("password setup uses the current authenticated VMOS request headers and payload", async () => {
  const now = Date.parse("2026-12-05T12:00:00Z");
  const calls = [];
  const saved = {...initial(), email: "a@example.test", vmosPassword: "SafePass123!",
    mailbox: {address: "a@example.test", password: "mail-pass", created: true},
    session: {token: "session-token", userId: 7}};
  const engine = new Engine({load: () => saved, save: () => {}, clear: () => {},
    now: () => now, sleep: delay, activateSession: async () => false,
    readBrowserSession: () => ({token: "refreshed-session", userId: 7}),
    request: async options => {
      const url = new URL(options.url);
      calls.push({...options, parsed: url});
      if (url.hostname === "api.mail.tm" && url.pathname === "/token") return {token: "mail-token"};
      if (url.hostname === "api.mail.tm" && url.pathname === "/messages") {
        return {"hydra:member": [{id: "otp", createdAt: new Date(now).toISOString()}]};
      }
      if (url.hostname === "api.mail.tm" && url.pathname === "/messages/otp") {
        return {from: {address: "notify@vmoscloud.com"}, createdAt: new Date(now).toISOString(),
          subject: "Verification code: 012345", text: ""};
      }
      if (url.pathname.endsWith("/smsSend")) return {code: 200};
      if (url.pathname.endsWith("/updateUserPasswordV2")) return {code: 200, data: {}};
      throw new Error("unexpected request " + options.url);
    }});
  await engine.run({terms: true, autoTrial: false, setPasswordOnly: true});
  const sms = calls.find(call => call.parsed.pathname.endsWith("/smsSend"));
  const update = calls.find(call => call.parsed.pathname.endsWith("/updateUserPasswordV2"));
  assert.ok(sms);
  assert.ok(update);
  for (const call of [sms, update]) {
    assert.equal(call.headers.appVersion, "312051517");
    assert.equal(call.headers.requestsource, "wechat-miniapp");
    assert.equal(call.headers.SupplierType, "0");
    assert.equal(call.headers.Token, "refreshed-session");
    assert.equal(call.headers.userId, "7");
  }
  assert.deepEqual(JSON.parse(update.data), {
    mobilePhone: "a@example.test", verifyCode: "012345",
    newPassword: createHash("md5").update("SafePass123!").digest("hex")
  });
  assert.equal(engine.state.vmosPasswordSet, true);
  assert.equal(engine.state.session.token, "refreshed-session");
});

test("VMOS code 2017 is explained as an invalid session", async () => {
  const engine = new Engine({load: () => ({...initial(), session: {token: "stale", userId: 7}}),
    request: async () => ({code: 2017}), save: () => {}, clear: () => {}});
  await assert.rejects(engine.vmos("/api/user/getUserInfo", undefined,
    new AbortController().signal, {auth: true}), /phiên đăng nhập \(2017\).*đăng nhập lại/i);
});

test("engine creates one mailbox, preserves state and sends a verified OTP", async () => {
  let state = null;
  const calls = [];
  const engine = new Engine({
    request: async options => {
      const url = new URL(options.url);
      calls.push({path: url.pathname, method: options.method, data: options.data});
      if (url.hostname === "api.mail.tm" && url.pathname === "/domains") {
        return {"hydra:member": [{domain: "example.test", isActive: true, isPrivate: false}]};
      }
      if (url.hostname === "api.mail.tm" && url.pathname === "/accounts") return {id: "id"};
      if (url.hostname === "api.mail.tm" && url.pathname === "/token") return {token: "mail-token"};
      if (url.hostname === "api.vmoscloud.com" && url.pathname === "/vcpcloud/api/user/checkEmail") return {code: 200, data: true};
      if (url.hostname === "api.vmoscloud.com" && url.pathname === "/vcpcloud/api/sms/smsSend") return {code: 200, data: {}};
      if (url.hostname === "api.vmoscloud.com" && url.pathname === "/vcpcloud/api/user/login") return {code: 200, data: {token: "vmos-token", userId: 7}};
      if (url.hostname === "api.mail.tm" && url.pathname === "/messages") return {"hydra:member": [{id: "m1", createdAt: "2026-12-03T12:00:00Z"}]};
      if (url.hostname === "api.mail.tm" && url.pathname === "/messages/m1") return {
        from: {address: "notify@vmoscloud.com"}, createdAt: "2026-12-03T12:00:01Z",
        subject: "Your verification code is 012345", text: ""
      };
      throw new Error("unexpected request " + options.url);
    },
    load: () => state,
    save: value => { state = JSON.parse(JSON.stringify(value)); },
    clear: () => { state = null; },
    captcha: async submit => submit("proof"),
    update: () => {}, now: () => 1796299200000, sleep: delay,
    random: length => "a".repeat(length * 2)
  });
  await engine.run({terms: true, autoTrial: false});
  assert.equal(engine.state.phase, "registered");
  assert.equal(engine.state.session.userId, 7);
  assert.equal(calls.filter(call => call.path === "/accounts").length, 1);
  assert.equal(state.mailbox.address, engine.state.email);
});

test("a pending mailbox recovers only the saved inbox, never creates a second mailbox", async () => {
  const saved = {...initial(), email: "vmos@example.test", mailbox: {
    address: "vmos@example.test", password: "secret", createPending: true, created: false
  }};
  const calls = [];
  const engine = new Engine({load: () => saved, save: () => {}, clear: () => {},
    request: async options => {
      calls.push(new URL(options.url).pathname);
      if (options.url.endsWith("/token")) return {token: "recovered"};
      throw new ToolError("Đã thử khôi phục đúng hộp thư");
    }, captcha: async () => {}, update: () => {}});
  await engine.run({terms: true, autoTrial: false});
  assert.deepEqual(calls, ["/token", "/vcpcloud/api/user/checkEmail"]);
  assert.equal(engine.state.mailbox.token, "recovered");
  assert.equal(engine.state.mailbox.createPending, undefined);
});

test("session and claim errors are logged without secrets", async () => {
  let saved = {...initial(), email: "a@example.test", mailbox: {address: "a@example.test", token: "mail-secret"},
    session: {token: "vmos-secret", userId: 5}};
  const engine = new Engine({load: () => saved, save: value => {saved = value;}, clear: () => {},
    request: async options => {
      if (options.url.includes("getUserInfo")) return {code: 200, data: {userId: 6}};
      throw new Error("unexpected");
    }, captcha: async () => {}, update: () => {}});
  await engine.run({terms: true, trialOnly: true});
  const logs = saved.logs.map(item => item.message).join(" ");
  assert.match(logs, /không khớp/);
  assert.doesNotMatch(logs, /secret/);
});

test("repeated execution is rejected while a run is active", async () => {
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const engine = new Engine({load: () => null, save: () => {}, clear: () => {},
    request: async () => wait, captcha: async () => {}, update: () => {}});
  const first = engine.run({terms: true, autoTrial: false});
  assert.equal(engine.controller !== null, true);
  const second = await engine.run({terms: true, autoTrial: false});
  assert.equal(second, undefined);
  release();
  await first;
});

function sessionEngine(request, claimState = "none") {
  let saved = {...initial(), terms: true, session: {userId: 7, token: "keep-private"}, claimState};
  const engine = new Engine({load: () => saved,
    save: value => { saved = JSON.parse(JSON.stringify(value)); }, clear: () => {},
    request, captcha: async submit => submit("human-proof"), update: () => {}});
  return engine;
}

test("free trial verifies identity and inventory then submits only once", async () => {
  const claims = [];
  const engine = sessionEngine(async options => {
    const path = new URL(options.url).pathname;
    assert.equal(options.headers.Token, "keep-private");
    if (path.endsWith("getUserInfo")) return {code: 200, data: {userId: 7}};
    if (path.endsWith("getNewUserGuideConfig_V2")) return {code: 200, data: {guideId: 12, showFloatBall: true}};
    if (path.endsWith("getCountryList")) return {code: 200, data: [{deviceCount: 2, armCountryCode: "us"}]};
    if (path.endsWith("getUserReceiveEquipment")) {
      claims.push(JSON.parse(options.data));
      return {code: 200, data: {}};
    }
    throw new Error("unexpected endpoint");
  });
  await engine.run({trialOnly: true});
  await engine.run({trialOnly: true});
  assert.deepEqual(claims, [{guideId: 12, countryCode: "us", captchaVerifyParam: "human-proof"}]);
  assert.equal(engine.state.claimState, "done");
  assert.doesNotMatch(JSON.stringify(engine.state.logs), /keep-private|human-proof/);
});

test("ambiguous trial timeout survives restart and never submits another claim", async () => {
  const calls = [];
  const engine = sessionEngine(async options => {
    calls.push(options.url);
    if (options.url.endsWith("getUserInfo")) return {code: 200, data: {userId: 7}};
    if (options.url.endsWith("getNewUserGuideConfig_V2")) return {code: 200, data: {guideId: 12, showNewUserPop: true}};
    if (options.url.endsWith("getCountryList")) return {code: 200, data: [{deviceCount: 1, armCountryCode: "us"}]};
    throw new ToolError("Hết thời gian chờ");
  });
  await engine.run({trialOnly: true});
  assert.equal(engine.state.claimState, "pending");
  const previous = calls.length;
  await engine.run({trialOnly: true});
  assert.equal(calls.length, previous);
});

test("OTP polling skips stale or untrusted mail and observes cancellation", async () => {
  const saved = {...initial(), requestedAt: Date.parse("2026-12-03T12:00:00Z"),
    mailbox: {token: "mail-token"}};
  const controller = new AbortController();
  const engine = new Engine({load: () => saved, save: () => {}, clear: () => {},
    now: () => saved.requestedAt,
    request: async options => {
      if (options.url.includes("?page=1")) return {"hydra:member": [{id: "old"}, {id: "fake"}]};
      if (options.url.endsWith("/old")) return {from: {address: "a@vmoscloud.com"},
        subject: "OTP: 123456", createdAt: "2026-12-02T12:00:00Z"};
      return {from: {address: "a@attacker.test"}, subject: "OTP: 654321", createdAt: "2026-12-03T12:00:00Z"};
    },
    sleep: async () => { controller.abort(); }, captcha: async () => {}, update: () => {}});
  await assert.rejects(engine.otp(controller.signal), {name: "AbortError"});
});

test("restart with an uncertain login sends no additional requests", async () => {
  let count = 0;
  const saved = {...initial(), terms: true, loginPending: true};
  const engine = new Engine({load: () => saved, save: () => {}, clear: () => {},
    request: async () => { count++; }, captcha: async () => {}, update: () => {}});
  await engine.run();
  assert.equal(count, 0);
  assert.match(engine.state.logs.at(-1).message, /chưa rõ kết quả/);
});

test("explicit server rejection releases pending login and trial for a user retry", async () => {
  const engine = sessionEngine(async options => {
    if (options.url.endsWith("getUserInfo")) return {code: 200, data: {userId: 7}};
    if (options.url.endsWith("getNewUserGuideConfig_V2")) return {code: 200, data: {guideId: 12, showFloatBall: true}};
    if (options.url.endsWith("getCountryList")) return {code: 200, data: [{deviceCount: 1, armCountryCode: "us"}]};
    return {code: 400, msg: "never-display-this-server-message"};
  });
  await engine.run({trialOnly: true});
  assert.equal(engine.state.claimState, "none");
  engine.state.session = null;
  await assert.rejects(engine.login("012345", new AbortController().signal), ToolError);
  assert.equal(engine.state.loginPending, false);
  assert.doesNotMatch(JSON.stringify(engine.state.logs), /never-display|012345/);
});

test("new account resets only checkpoints and archives credentials atomically", () => {
  const current = {...initial(), email: "first@example.test", terms: true, autoTrial: false,
    mailbox: {address: "first@example.test", password: "mail-pass"},
    session: {userId: 7, token: "vmos-secret"}, claimState: "done"};
  let saved;
  const engine = new Engine({load: () => current, save: value => {saved = structuredClone(value);},
    clear: () => {throw new Error("must not delete credentials before saving");},
    request: () => {throw new Error("no network on reset");}, captcha: () => {}});
  engine.newAccount();
  assert.equal(saved.email, "");
  assert.equal(saved.requestedAt, 0);
  assert.equal(saved.claimState, "none");
  assert.equal(saved.terms, true);
  assert.equal(saved.autoTrial, false);
  assert.equal(saved.accounts[0].mailbox.password, "mail-pass");
  assert.equal(saved.accounts[0].session.token, "vmos-secret");
  assert.doesNotMatch(JSON.stringify(saved.logs), /mail-pass|vmos-secret/);
  engine.newAccount();
  assert.equal(saved.accounts.length, 1);
});

test("reset is blocked while running and preserves account when saving fails", () => {
  const current = {...initial(), email: "first@example.test", mailbox: {password: "keep-me"}};
  const engine = new Engine({load: () => current, save: () => {throw new Error("quota");},
    clear: () => {}, request: () => {}, captcha: () => {}});
  engine.controller = new AbortController();
  assert.throws(() => engine.newAccount(), /Dừng/);
  engine.controller = null;
  assert.throws(() => engine.newAccount(), /chưa reset/);
  assert.equal(engine.state.email, "first@example.test");
  assert.equal(engine.state.mailbox.password, "keep-me");
  assert.equal(engine.state.accounts.length, 0);
});

function memoryStore(values = {}) {
  const entries = new Map(Object.entries(values));
  return {getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value), removeItem: key => entries.delete(key)};
}

test("auto-login saves native VMOS session and resumes only the matching tab once", () => {
  const session = {userId: 7, token: "private"};
  const storage = memoryStore(), tabStorage = memoryStore();
  const navigations = [];
  openBrowserAccount(session, {storage, tabStorage, resumeTrial: true, now: () => 10000,
    navigate: url => navigations.push(url)});
  assert.equal(storage.getItem("token"), "private");
  assert.equal(storage.getItem("userId"), "7");
  assert.equal(JSON.parse(tabStorage.getItem(RESUME_KEY)).userId, "7");
  assert.deepEqual(navigations, ["https://cloud.vmoscloud.com/"]);
  const state = {...initial(), terms: true, autoTrial: true, session};
  assert.equal(takeTrialResume(state, {storage, tabStorage, now: () => 11000}), true);
  assert.equal(takeTrialResume(state, {storage, tabStorage, now: () => 11000}), false);
});

test("navigation failure restores the previous native account and resume marker", () => {
  const storage = memoryStore({token: "previous", userId: "8"});
  const tabStorage = memoryStore({[RESUME_KEY]: "previous-marker"});
  assert.throws(() => openBrowserAccount({userId: 7, token: "new"}, {
    storage, tabStorage, resumeTrial: true, navigate: () => {throw new Error("navigation blocked");}
  }), /Không tự mở/);
  assert.equal(storage.getItem("token"), "previous");
  assert.equal(storage.getItem("userId"), "8");
  assert.equal(tabStorage.getItem(RESUME_KEY), "previous-marker");
});

test("partial storage failure retains the previous account instead of mixing identities", () => {
  const backing = memoryStore({token: "previous", userId: "8"});
  const tabStorage = memoryStore();
  const storage = {...backing, setItem(key, value) {
    if (key === "userId" && value === "7") throw new Error("quota");
    backing.setItem(key, value);
  }};
  let navigated = false;
  assert.throws(() => openBrowserAccount({userId: 7, token: "new"}, {
    storage, tabStorage, resumeTrial: true, navigate: () => {navigated = true;}
  }), /Không tự mở/);
  assert.equal(storage.getItem("token"), "previous");
  assert.equal(storage.getItem("userId"), "8");
  assert.equal(tabStorage.getItem(RESUME_KEY), null);
  assert.equal(navigated, false);
});

test("a pending free-trial claim is never resumed automatically after login", () => {
  const storage = memoryStore({token: "private", userId: "7"});
  const tabStorage = memoryStore({[RESUME_KEY]: JSON.stringify({userId: "7", createdAt: 10000})});
  const state = {...initial(), session: {userId: 7, token: "private"}, terms: true,
    autoTrial: true, claimState: "pending"};
  assert.equal(takeTrialResume(state, {storage, tabStorage, now: () => 11000}), false);
  assert.equal(tabStorage.getItem(RESUME_KEY), null);
});

test("CAPTCHA handoff logs sending before requesting the OTP endpoint", async () => {
  const engine = new Engine({load: () => ({...initial(), email: "a@example.test"}),
    save: () => {}, clear: () => {}, now: () => 200000,
    captcha: submit => submit("proof"),
    request: async options => {
      if (options.url.includes("checkEmail")) return {code: 200, data: true};
      assert.equal(engine.state.phase, "sending");
      assert.match(engine.state.logs.at(-1).message, /Đã nhận dữ liệu CAPTCHA/);
      return {code: 200};
    }});
  await engine.sendCode(new AbortController().signal);
  assert.equal(engine.state.phase, "otp");
  assert.match(engine.state.logs.at(-1).message, /chấp nhận gửi OTP/);
});

test("VMOS cooldown 1013 polls the already-requested OTP instead of declaring failure", async () => {
  const now = Date.parse("2026-12-04T12:00:00Z");
  const engine = new Engine({load: () => ({...initial(), email: "a@example.test", mailbox: {token: "mail-token"}}),
    save: () => {}, clear: () => {}, now: () => now, captcha: submit => submit("proof"),
    request: async options => {
      if (options.url.includes("checkEmail")) return {code: 200, data: true};
      if (options.url.includes("smsSend")) return {code: 1013};
      if (options.url.endsWith("?page=1")) return {"hydra:member": [{id: "already-sent"}]};
      return {from: {address: "notify@vmoscloud.com"}, subject: "OTP: 012345",
        createdAt: new Date(now - 40000).toISOString()};
    }});
  const signal = new AbortController().signal;
  await engine.sendCode(signal);
  assert.match(engine.state.logs.at(-1).message, /1013/);
  assert.equal(await engine.otp(signal), "012345");
});

test("definite send rejection restores the unsent checkpoint for a fresh manual challenge", async () => {
  const engine = new Engine({load: () => ({...initial(), email: "a@example.test"}),
    save: () => {}, clear: () => {}, now: () => 200000, captcha: submit => submit("proof"),
    request: async options => options.url.includes("checkEmail") ? {code: 200, data: true} : {code: 400}});
  await assert.rejects(engine.sendCode(new AbortController().signal), /VMOS từ chối/);
  assert.equal(engine.state.requestedAt, 0);
});
