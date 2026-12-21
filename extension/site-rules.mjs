const { DEFAULT_SITE_MODE } = globalThis.LocalTtsConfig;
const MODE_KEY = "automaticPlay.mode";
const MODES = ["whitelist", "blacklist"];

// Both pasted addresses and tab URLs become one exact ASCII hostname. Never
// store paths, credentials, query strings, ports or user-supplied patterns.
export function siteHostname(input) {
  const value = typeof input === "string" ? input.trim() : "";
  if (!value || /[\u0000-\u001f\\]/.test(value)) return "";
  const address = value.replace(/^https?:\/\//i, "");
  const authority = address.split(/[/?#]/, 1)[0];
  if (!authority || /[\s*@%]/.test(authority) || authority.endsWith(":")) return "";
  try {
    const host = new URL("https://" + address).hostname.replace(/\.$/, "");
    if (host.startsWith("[") || host === "localhost") return host;
    // URL also interprets e.g. "123", "127.1" and octal numbers as IPv4.
    // Only accept an IP address if the user supplied its four decimal parts.
    if (/^[0-9.]+$/.test(host) && authority.split(":")[0].replace(/\.$/, "") !== host) return "";
    if (host.length > 253 || !host.includes(".")) return "";
    return host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ? host : "";
  } catch {
    return "";
  }
}

// Each membership is an independent write. Two open settings pages can edit
// different sites without replacing each other's lists.
function siteKey(mode, host) {
  return "automaticPlay." + mode + "." + host;
}

export async function setSiteMode(local, mode) {
  if (!MODES.includes(mode)) throw new Error("Choose a site mode.");
  await local.set({ [MODE_KEY]: mode });
}

export async function setSiteListed(local, mode, host, listed) {
  if (!MODES.includes(mode) || !host || siteHostname(host) !== host) throw new Error("Invalid site rule.");
  const key = siteKey(mode, host);
  if (listed) await local.set({ [key]: true });
  else await local.remove(key);
}

function activeRules(values) {
  const mode = Object.hasOwn(values, MODE_KEY) ? values[MODE_KEY] : DEFAULT_SITE_MODE;
  const sites = new Set();
  if (!MODES.includes(mode)) return { mode: null, sites };
  const prefix = siteKey(mode, "");
  for (const [key, value] of Object.entries(values)) {
    if (!key.startsWith(prefix)) continue;
    const host = key.slice(prefix.length);
    if (!host || siteHostname(host) !== host) continue;
    // A damaged entry must never enable a site. Show it as blocked or
    // unlisted so the user can repair it with Remove or Add respectively.
    if (mode === "blacklist" || value === true) sites.add(host);
  }
  return { mode, sites };
}

// Only settings needs the entire list. An injected reader looks up its own
// two entries and the active mode. A late initial read must never undo a block.
export function watchSiteRules(local, report, host = "") {
  const keys = host ? [MODE_KEY, ...MODES.map(mode => siteKey(mode, host))] : null;
  let revision = 0;
  let values;
  function refresh() {
    const request = ++revision;
    local.get(keys).then(result => {
      if (request !== revision) return;
      values = result;
      report(activeRules(values));
    }, () => {
      if (request === revision) report(null);
    });
  }
  function changed(changes) {
    const relevant = Object.keys(changes).filter(key => keys ? keys.includes(key) : key.startsWith("automaticPlay."));
    if (!relevant.length) return;
    if (!values) return refresh();
    for (const key of relevant) {
      if (changes[key].newValue === undefined) delete values[key];
      else values[key] = changes[key].newValue;
    }
    report(activeRules(values));
  }
  local.onChanged.addListener(changed);
  refresh();
  return () => {
    revision++;
    local.onChanged.removeListener(changed);
  };
}

// This is the user's preference. A reader still needs site access and a
// matching integration before it can display anything.
export function automaticPlayAllowed(rules, host) {
  if (!host || !rules?.mode) return false;
  const listed = rules.sites.has(host);
  return rules.mode === "whitelist" ? listed : !listed;
}

export function watchAutomaticPlay(local, hostname, setEnabled) {
  const host = siteHostname(hostname);
  if (!host) return setEnabled(false);
  return watchSiteRules(local, rules => setEnabled(automaticPlayAllowed(rules, host)), host);
}
