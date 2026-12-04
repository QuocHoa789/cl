const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

async function browser(options = {}) {
  const elements = new Map(), requests = [], storage = new Map();
  let config, destination;
  function element() {
    return {style: {}, children: [], setAttribute() {}, remove() {},
      append(...items) { this.children.push(...items); }};
  }
  const body = element();
  body.append = panel => {
    elements.set(panel.id, panel);
    body.children.push(panel);
  };
  const location = {origin: options.origin || "https://cloud.vmoscloud.com",
    assign: value => { destination = value; }};
  const context = {
    document: {createElement: element, getElementById: id => elements.get(id), body, head: element()},
    location, innerWidth: 400, AbortSignal,
    localStorage: {setItem: (key, value) => storage.set(key, value)},
    alert() {},
    fetch: async (url, init) => {
      const endpoint = new URL(url).pathname.replace("/vcpcloud", "");
      requests.push({endpoint, init});
      let data;
      if (endpoint === "/api/user/getUserInfo") data = {userId: options.wrongUser ? 8 : 7};
      else if (endpoint.endsWith("getNewUserGuideConfig_V2")) {
        data = options.noOffer ? {} : {guideId: 3, showNewUserPop: true};
      } else if (endpoint.endsWith("getCountryList")) {
        data = options.noStock ? [] : [{deviceCount: 1, armCountryCode: "us", armCountryMsg: "USA"}];
      } else if (endpoint.endsWith("getUserReceiveEquipment")) {
        if (options.timeout) throw new Error("Timed out");
        data = {equipmentId: 12};
      } else throw new Error("Unexpected endpoint");
      return {ok: true, json: async () => ({code: 200, data})};
    },
    window: {initAliyunCaptcha: value => {
      config = value;
      value.getInstance({show() {}, destroyCaptcha() {}});
    }}
  };
  const source = fs.readFileSync(path.join(__dirname, "../trial_browser.js"), "utf8")
    .replace("__VMOS_SESSION__", JSON.stringify({email: "a@example.com", token: "private", userId: 7}));
  await vm.runInNewContext(source, context);
  return {requests, config, storage, body, destination: () => destination};
}

test("manual CAPTCHA submits one free claim and opens matching account", async () => {
  const state = await browser();
  assert.ok(state.config);
  const result = await state.config.captchaVerifyCallback("manual-proof");
  assert.equal(result.captchaResult, true);
  const claim = state.requests.filter(item => item.endpoint.endsWith("getUserReceiveEquipment"));
  assert.equal(claim.length, 1);
  assert.deepEqual(JSON.parse(claim[0].init.body), {
    guideId: 3, countryCode: "us", captchaVerifyParam: "manual-proof"
  });
  const panel = state.body.children[0];
  const action = panel.children[3];
  action.onclick();
  assert.equal(state.storage.get("token"), "private");
  assert.equal(state.destination(), "https://cloud.vmoscloud.com/");
  await state.config.captchaVerifyCallback("second-proof");
  assert.equal(state.requests.filter(item => item.init.method === "POST").length, 1);
});

test("timeout does not automatically retry a possibly completed claim", async () => {
  const state = await browser({timeout: true});
  assert.equal((await state.config.captchaVerifyCallback("proof")).captchaResult, false);
  await state.config.captchaVerifyCallback("retry");
  assert.equal(state.requests.filter(item => item.init.method === "POST").length, 1);
  assert.equal(state.storage.size, 0);
});

for (const option of ["noOffer", "noStock", "wrongUser"]) {
  test(option + " stops before CAPTCHA or claim", async () => {
    const state = await browser({[option]: true});
    assert.equal(state.config, undefined);
    assert.equal(state.requests.filter(item => item.init.method === "POST").length, 0);
  });
}

test("foreign origin never receives a token", async () => {
  const state = await browser({origin: "https://example.com"});
  assert.equal(state.requests.length, 0);
});
