const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { withDom, flushPromises } = require("../../helpers/env");
const localStorageArea = require("../../helpers/local-storage");
const manifest = require("../../../extension/manifest.json");
require("../../../extension/config.js");

async function settings(t) {
  const { bindSiteSettings } = await import("../../../extension/site-settings.mjs");
  const { document, window } = withDom(t, fs.readFileSync(path.join(__dirname, "../../../extension/options.html"), "utf8"));
  const local = localStorageArea();
  let tab = { id: 2, url: "https://Claude.ai/chat/private?q=secret" }, activate;
  bindSiteSettings({ document, chrome: {
    runtime: { getManifest: () => manifest },
    storage: { local },
    tabs: {
      query: async () => [tab],
      onActivated: { addListener(fn) { activate = fn; } },
      onUpdated: { addListener() {} },
      async sendMessage(id, message, target) {
        if (id === 3 && message.type === "siteHostname" && target.frameId === 0) return "chatgpt.com";
        throw new Error("Cannot access tab");
      }
    }
  } });
  await flushPromises();

  const find = selector => document.querySelector(selector);
  return {
    find, local,
    async switchTab(next) { tab = next; await activate(); },
    async switchMode(mode) {
      const radio = find('input[value="' + mode + '"]');
      radio.checked = true;
      radio.dispatchEvent(new window.Event("change"));
      await flushPromises();
    },
    async submit(value) {
      find("#siteAddress").value = value;
      find("#siteForm").dispatchEvent(new window.Event("submit"));
      await flushPromises();
    }
  };
}

test("site settings add the current hostname and pasted addresses, keep separate lists and explain future support", async t => {
  const { find, local, switchMode, submit } = await settings(t);
  assert.equal(find('input[value="blacklist"]').checked, true);
  assert.match(find("#siteModeHint").textContent, /including new ones/);
  const addCurrent = find("#addCurrentSite");
  assert.equal(addCurrent.textContent, "Add claude.ai to blacklist");
  addCurrent.click();
  await flushPromises();
  assert.equal(find("#siteList .site-host").textContent, "claude.ai");
  assert.equal(addCurrent.hidden, true);

  await switchMode("whitelist");
  assert.match(find("#siteModeHint").textContent, /stay off unless listed/);
  assert.equal(addCurrent.hidden, false);
  assert.equal(addCurrent.textContent, "Add claude.ai to whitelist");
  assert.equal(find("#siteList li"), null);
  await submit("HTTPS://EXAMPLE.ORG/path?token=123");
  assert.equal(find("#siteAddress").value, "");
  assert.match(find("#siteList").textContent, /example\.org.*support yet/);
  await submit("example.org");
  assert.match(find("#siteError").textContent, /already/);
  await submit("*.org");
  assert.match(find("#siteError").textContent, /wildcards/);
  assert.doesNotMatch(JSON.stringify(await local.get()), /private|secret|path|token|\*/);
  await switchMode("blacklist");
  assert.equal(addCurrent.hidden, true);
  find("#siteList button").click();
  await flushPromises();
  assert.equal(find("#siteList li"), null);
  assert.equal(addCurrent.hidden, false);
  await switchMode("whitelist");
  assert.match(find("#siteList").textContent, /example\.org/);
});

test("the current site appears only in Automatic Play buttons and stays in alphabetical order", async t => {
  const { find, switchMode, submit } = await settings(t);
  assert.equal(find(".options-shell > section").querySelector("h2").textContent, "Voice");
  assert.equal(find('.site-card [role="switch"]'), null);
  const addCurrent = find(".site-card #siteRules #addCurrentSite");
  for (const mode of ["whitelist", "blacklist"]) {
    await switchMode(mode);
    await submit("www.youtube.com");
    await submit("chatgpt.com");
    find("#siteAddress").value = "another.example";
    assert.equal(addCurrent.textContent, "Add claude.ai to " + mode);
    addCurrent.click();
    await flushPromises();
    assert.equal(find("#siteAddress").value, "another.example");
    assert.equal(addCurrent.hidden, true);
    assert.deepEqual([...find("#siteList").children].map(row => row.dataset.host),
      ["chatgpt.com", "claude.ai", "www.youtube.com"]);
    assert.equal(find(".options-shell").textContent.match(/claude\.ai/g)?.length, 1);
    find('[aria-label="Remove claude.ai from ' + mode + '"]').click();
    await flushPromises();
    assert.equal(addCurrent.hidden, false);
  }
});

test("the add button follows the active hostname, including future sites, and allows retries", async t => {
  const { find, local, switchTab, submit } = await settings(t);
  const addCurrent = find("#addCurrentSite");
  await submit("claude.ai");
  assert.equal(addCurrent.hidden, true);
  await switchTab({ id: 4, url: "https://example.net/secret" });
  assert.equal(addCurrent.textContent, "Add example.net to blacklist");
  const write = local.set;
  local.set = async () => { throw new Error("Write failed"); };
  addCurrent.click();
  await flushPromises();
  assert.match(find("#siteError").textContent, /Could not save/);
  assert.equal(addCurrent.hidden, false);
  local.set = write;
  addCurrent.click();
  await flushPromises();
  assert.equal(find("#siteError").textContent, "");
  assert.match(find("#siteList").textContent, /example\.net.*support yet/);
  assert.equal(addCurrent.hidden, true);
});

test("restricted tabs keep manual entry available, and failed saves restore the actual mode", async t => {
  const { find, local, switchTab, switchMode, submit } = await settings(t);
  await switchTab({ id: 3 });
  assert.equal(find("#addCurrentSite").textContent, "Add chatgpt.com to blacklist");
  await switchTab({ id: 4 });
  assert.equal(find("#addCurrentSite").hidden, true);
  await submit("github.com");
  assert.equal(find("#siteList .site-host").textContent, "github.com");
  local.set = async () => { throw new Error("Write failed"); };
  await switchMode("whitelist");
  assert.equal(find('input[value="blacklist"]').checked, true);
  assert.equal(find('input[value="whitelist"]').checked, false);
  assert.equal(find("#siteRules").disabled, false);
  assert.match(find("#siteError").textContent, /Could not save/);
  assert.equal(find("#siteList .site-host").textContent, "github.com");
});

test("a concurrent list edit cannot offer the previous site during navigation", async t => {
  const { find, switchTab, local } = await settings(t);
  const addCurrent = find("#addCurrentSite");
  const pending = switchTab({ id: 3 });
  await local.set({ "automaticPlay.blacklist.example.net": true });
  assert.equal(addCurrent.hidden, true);
  addCurrent.click();
  await pending;
  assert.equal(addCurrent.hidden, false);
  assert.equal(addCurrent.textContent, "Add chatgpt.com to blacklist");
  assert.deepEqual(await local.get(), { "automaticPlay.blacklist.example.net": true });
});

test("a damaged site preference can be repaired from settings without clearing the other rules", async t => {
  const { find, local, switchMode, submit } = await settings(t);
  await submit("github.com");
  await local.set({ "automaticPlay.mode": "unknown", "automaticPlay.whitelist.claude.ai": "invalid" });
  assert.equal(find("#siteRules").disabled, true);
  assert.equal(find("#addCurrentSite").hidden, true);
  assert.equal(find('input[value="whitelist"]').disabled, false);
  assert.match(find("#siteError").textContent, /Choose/);
  await switchMode("whitelist");
  assert.equal(find("#siteRules").disabled, false);
  assert.equal(find("#siteList li"), null);
  await submit("claude.ai");
  assert.equal(find("#siteList .site-host").textContent, "claude.ai");
  await switchMode("blacklist");
  assert.equal(find("#siteList .site-host").textContent, "github.com");
});
