import { siteHostname, setSiteListed, setSiteMode, watchSiteRules } from "./site-rules.mjs";

export function bindSiteSettings({ document, chrome }) {
  const local = chrome.storage.local;
  const fieldset = document.querySelector("#siteRules");
  const modes = document.querySelectorAll('input[name="siteMode"]');
  const hint = document.querySelector("#siteModeHint");
  const form = document.querySelector("#siteForm");
  const address = document.querySelector("#siteAddress");
  const error = document.querySelector("#siteError");
  const list = document.querySelector("#siteList");
  const addCurrent = document.querySelector("#addCurrentSite");
  const suggestions = document.querySelector("#supportedSites");
  const reader = chrome.runtime.getManifest().content_scripts.find(script => script.js.includes("content.js"));
  const supported = new Set(reader.matches.map(siteHostname).filter(Boolean));
  let rules, tabHost;
  let tabRequest = 0;

  function renderTab() {
    addCurrent.hidden = !rules?.mode || !tabHost || rules.sites.has(tabHost);
    addCurrent.textContent = addCurrent.hidden ? "" : `Add ${tabHost} to ${rules.mode}`;
  }

  function render(next) {
    const focused = document.activeElement;
    const focusedRow = focused?.closest("#siteList li");
    const index = focusedRow ? [...list.children].indexOf(focusedRow) : -1;
    rules = next;
    fieldset.disabled = !rules?.mode;
    for (const radio of modes) {
      radio.disabled = !rules;
      radio.checked = radio.value === rules?.mode;
    }
    renderTab();
    if (!rules?.mode) {
      error.textContent = rules
        ? "The saved mode is invalid. Choose a mode to use your lists again."
        : "Could not load site rules. Reopen settings to try again.";
      hint.textContent = "";
      list.replaceChildren();
      return;
    }
    error.textContent = "";
    const { mode, sites } = rules;
    hint.textContent = mode === "whitelist"
      ? "Only listed sites can show Play buttons. Newly supported sites stay off unless listed."
      : "All supported sites, including new ones, can show Play buttons unless listed below.";
    list.setAttribute("aria-label", mode === "whitelist" ? "Allowed sites" : "Blocked sites");
    const hosts = [...sites].sort();
    list.replaceChildren(...hosts.map(host => siteRow(host, mode)));
    // Preserve keyboard focus across edits, including those in another view.
    if (focused === addCurrent && addCurrent.hidden) {
      address.focus();
    } else if (focusedRow) {
      const retained = hosts.indexOf(focusedRow.dataset.host);
      const target = list.children[retained < 0 ? Math.min(index, hosts.length - 1) : retained];
      (target?.querySelector("button") || address).focus();
    }
    suggestions.replaceChildren(...[...supported].sort().filter(host => !sites.has(host)).map(host => {
      const option = document.createElement("option");
      option.value = host;
      return option;
    }));
  }

  function siteRow(host, mode) {
    const row = document.createElement("li");
    row.dataset.host = host;
    const name = document.createElement("div");
    name.className = "site-host";
    name.textContent = host;
    if (!supported.has(host)) {
      const note = document.createElement("div");
      note.className = "site-note";
      note.textContent = "No Play button support yet";
      name.append(note);
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", "Remove " + host + " from " + mode);
    remove.addEventListener("click", () => save(setSiteListed(local, mode, host, false)));
    row.append(name, remove);
    return row;
  }

  async function save(change) {
    try {
      await change;
      return true;
    } catch {
      render(rules);
      error.textContent = "Could not save your site rules. Please try again.";
      return false;
    }
  }

  async function addSite(value) {
    const host = siteHostname(value);
    if (!host) {
      error.textContent = "Enter a domain or an HTTP or HTTPS address without credentials or wildcards.";
      return false;
    }
    if (rules.sites.has(host)) {
      error.textContent = host + " is already on this list.";
      return false;
    }
    return save(setSiteListed(local, rules.mode, host, true));
  }

  for (const radio of modes) {
    radio.addEventListener("change", () => {
      // Wait for the new list before accepting edits to it.
      fieldset.disabled = true;
      save(setSiteMode(local, radio.value));
    });
  }
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const value = address.value;
    if (await addSite(value) && address.value === value) address.value = "";
    address.focus();
  });
  address.addEventListener("input", () => { error.textContent = ""; });
  addCurrent.addEventListener("click", () => {
    if (!addCurrent.hidden && !fieldset.disabled) addSite(tabHost);
  });

  // The toolbar action grants activeTab. When Chrome withholds the URL, an
  // already-injected top-level reader can still identify its own host.
  async function refreshTab() {
    const request = ++tabRequest;
    // A storage notification during the lookup must not offer the previous host.
    tabHost = "";
    renderTab();
    if (document.hidden) return;
    let host = "";
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.url) host = siteHostname(tab.url);
      else if (tab) host = siteHostname(await chrome.tabs.sendMessage(tab.id, { type: "siteHostname" }, { frameId: 0 }));
    } catch {
      // Restricted pages and tabs without a reader still allow manual entry.
    }
    if (request !== tabRequest) return;
    tabHost = host;
    renderTab();
  }

  watchSiteRules(local, render);
  document.addEventListener("visibilitychange", refreshTab);
  chrome.tabs.onActivated.addListener(refreshTab);
  chrome.tabs.onUpdated.addListener((id, change, tab) => {
    if (tab.active && (change.status || change.url)) refreshTab();
  });
  refreshTab();
}
