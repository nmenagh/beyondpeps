const assert = require("node:assert");
const test = require("node:test");
const mod = require("../api/_shared-shipping");

const rows = [{ first: "Mary Ann", last: "Smith", zip: "30301-1234" }];
function setEnv(extra = {}) {
  Object.assign(process.env, { SHARED_FULFILLMENT_ENABLED: "true", SHARED_FULFILLMENT_URL: "https://x.supabase.co", SHARED_FULFILLMENT_KEY: "k" }, extra);
}
let calls = [];
global.fetch = async (url, opts) => { calls.push({ url: String(url), opts }); return { ok: true, status: 200, json: async () => rows }; };

test("off by default", async () => {
  delete process.env.SHARED_FULFILLMENT_ENABLED;
  calls = [];
  assert.equal(await mod.hasOpenSharedOrder({ name: "Mary Smith", zip: "30301" }), false);
  assert.equal(calls.length, 0);
});
test("matches name + zip, read-only GET with open statuses", async () => {
  setEnv(); calls = [];
  assert.equal(await mod.hasOpenSharedOrder({ name: "  mary  SMITH ", zip: "30301" }), true);
  assert.equal(calls[0].opts.method, "GET");
  const u = decodeURIComponent(calls[0].url);
  assert.match(u, /status=in\.\(paid,processing,crypto_confirmed,crypto_overpaid\)/);
  assert.match(u, /shipping_address->>zip=like\.30301\*/);
});
test("different last name or zip does not match", async () => {
  setEnv();
  assert.equal(await mod.hasOpenSharedOrder({ name: "Mary Jones", zip: "30301" }), false);
  assert.equal(mod.sameCustomer(rows[0], { first: "mary", last: "smith", zip: "30302" }), false);
});
test("single-word name never matches", async () => {
  setEnv();
  assert.equal(await mod.hasOpenSharedOrder({ name: "Mary", zip: "30301" }), false);
});
test("errors fail closed", async () => {
  setEnv();
  const orig = global.fetch;
  global.fetch = async () => { throw new Error("boom"); };
  assert.equal(await mod.hasOpenSharedOrder({ name: "Mary Smith", zip: "30301" }), false);
  global.fetch = async () => ({ ok: false, status: 500 });
  assert.equal(await mod.hasOpenSharedOrder({ name: "Mary Smith", zip: "30301" }), false);
  global.fetch = orig;
});
