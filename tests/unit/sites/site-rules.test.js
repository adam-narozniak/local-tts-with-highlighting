const assert = require("node:assert/strict");
const test = require("node:test");
const localStorageArea = require("../../helpers/local-storage");
const { flushPromises } = require("../../helpers/env");
require("../../../extension/config.js");

let siteHostname, setSiteMode, setSiteListed, watchAutomaticPlay;
test.before(async () => {
  ({ siteHostname, setSiteMode, setSiteListed, watchAutomaticPlay } = await import("../../../extension/site-rules.mjs"));
});

test("site rules normalize pasted addresses and keep only the exact hostname", () => {
  for (const [address, host] of [
    ["  HTTPS://ChatGPT.com:443/c/private?token=abc#part ", "chatgpt.com"],
    ["www.Example.org./hello", "www.example.org"],
    ["http://localhost:3000/test", "localhost"],
    ["127.0.0.1:8080", "127.0.0.1"],
    ["http://[::1]:8000", "[::1]"],
    ["bücher.example", "xn--bcher-kva.example"]
  ]) assert.equal(siteHostname(address), host, address);

  for (const value of [
    "", " ", "not a domain", "invalid", "http://", "https:///example.org", "chrome://settings",
    "file:///etc/hosts", "ftp://example.org", "javascript:alert(1)", "*", "*.github.com",
    "https://github.com@other.example/", "example.org\\@test.net", "user:pass@example.org",
    "broken..host", ".example.org", "foo-.org", "a_b.com", "exa\nmple.org", "%65xample.com",
    "123", "127.1", "0177.0.0.1:8080", "https://0x7f000001/",
    "x".repeat(64) + ".com", "<img src=x onerror=alert(1)>"
  ]) assert.equal(siteHostname(value), "", value);
});

test("the two lists are independent, exact and persist through mode changes and concurrent edits", async () => {
  const local = localStorageArea();
  const states = {};
  for (const host of ["example.org", "www.example.org", "example.org.invalid", "new.example"]) {
    watchAutomaticPlay(local, host, enabled => { states[host] = enabled; });
  }
  await flushPromises();
  assert.deepEqual(Object.values(states), [true, true, true, true]);
  await setSiteListed(local, "blacklist", "example.org", true);
  assert.deepEqual(Object.values(states), [false, true, true, true]);
  await setSiteMode(local, "whitelist");
  assert.deepEqual(Object.values(states), [false, false, false, false]);
  await Promise.all(["example.org", "new.example"].map(host => setSiteListed(local, "whitelist", host, true)));
  assert.deepEqual(Object.values(states), [true, false, false, true]);
  await setSiteMode(local, "blacklist");
  assert.deepEqual(Object.values(states), [false, true, true, true]);
  await setSiteListed(local, "blacklist", "example.org", false);
  assert.equal(states["example.org"], true);
  await setSiteMode(local, "whitelist");
  assert.deepEqual(Object.values(states), [true, false, false, true]);
  await setSiteListed(local, "whitelist", "new.example", false);
  assert.equal(states["new.example"], false);
  await assert.rejects(setSiteMode(local, "allow-everything"));
  await assert.rejects(setSiteListed(local, "whitelist", "*.test.net", true));
});

test("unreadable or invalid rules fail closed, and a delayed initial read cannot override a new block", async () => {
  const local = localStorageArea();
  let resolve;
  const delayed = new Promise(done => { resolve = done; });
  const updates = [];
  const stop = watchAutomaticPlay({ ...local, get: () => delayed }, "example.org", enabled => updates.push(enabled));
  stop();
  await setSiteListed(local, "blacklist", "other.example", true);
  let first = true;
  watchAutomaticPlay({ ...local, get: async keys => {
    assert.ok(keys.every(key => !key.includes("other.example")));
    if (!first) return local.get(keys);
    first = false;
    return delayed;
  } }, "example.org", enabled => updates.push(enabled));
  assert.deepEqual(updates, []);
  await setSiteListed(local, "blacklist", "example.org", true);
  await flushPromises();
  resolve({});
  await flushPromises();
  assert.deepEqual(updates, [false]);
  await local.set({ "automaticPlay.mode": "invalid" });
  await setSiteListed(local, "blacklist", "example.org", false);
  assert.ok(updates.every(enabled => !enabled));
  const failed = { ...local, get: async () => { throw new Error("storage unavailable"); } };
  let result;
  watchAutomaticPlay(failed, "example.org", enabled => { result = enabled; });
  await flushPromises();
  assert.equal(result, false);
});

test("malformed memberships cannot grant access in either mode", async () => {
  const local = localStorageArea();
  await local.set({ "automaticPlay.blacklist.example.org": false, "automaticPlay.whitelist.example.org": "true" });
  let allowed;
  watchAutomaticPlay(local, "example.org", value => { allowed = value; });
  await flushPromises();
  assert.equal(allowed, false);
  await setSiteMode(local, "whitelist");
  assert.equal(allowed, false);
  await setSiteListed(local, "whitelist", "example.org", true);
  assert.equal(allowed, true);
});
