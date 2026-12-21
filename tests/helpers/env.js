const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { parseHTML } = require("linkedom");

const savedByTest = new WeakMap();

function installGlobals(overrides) {
  const saved = new Map();
  for (const [key, value] of Object.entries(overrides)) {
    saved.set(key, Object.prototype.hasOwnProperty.call(globalThis, key) ? globalThis[key] : undefined);
    if (value === undefined) delete globalThis[key];
    else globalThis[key] = value;
  }
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  };
}

function withGlobals(t, overrides) {
  let saved = savedByTest.get(t);
  if (!saved) {
    saved = new Map();
    savedByTest.set(t, saved);
    t.after(() => {
      for (const [key, value] of saved) {
        if (value === undefined) delete globalThis[key];
        else globalThis[key] = value;
      }
      savedByTest.delete(t);
    });
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (!saved.has(key)) {
      saved.set(key, Object.prototype.hasOwnProperty.call(globalThis, key) ? globalThis[key] : undefined);
    }
    if (value === undefined) delete globalThis[key];
    else globalThis[key] = value;
  }
}

function withDom(t, html = "<!doctype html><html><body></body></html>", { url, extraGlobals = {} } = {}) {
  const parsed = parseHTML(html);
  const { document, window } = parsed;
  // LinkeDOM returns "" for missing style methods and keeps !important in the value.
  const stylePrototype = Object.getPrototypeOf(document.createElement("div").style);
  if (!("getPropertyPriority" in stylePrototype)) {
    stylePrototype.getPropertyPriority = function (name) {
      return /!\s*important\s*$/i.test(this.getPropertyValue(name)) ? "important" : "";
    };
    t.after(() => { delete stylePrototype.getPropertyPriority; });
  }
  const globals = {
    document,
    window,
    Node: window.Node,
    Element: window.Element,
    NodeFilter: window.NodeFilter || { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    ...extraGlobals
  };
  if (!globalThis.navigator && !("navigator" in globals)) globals.navigator = window.navigator;
  if (url) globals.location = new URL(url);
  withGlobals(t, globals);
  return { document, window, ...parsed };
}

function freshImport(fromDir, relativePath) {
  const url = `${pathToFileURL(path.join(fromDir, relativePath)).href}?test=${Date.now()}-${Math.random()}`;
  return import(url);
}

function flushPromises() {
  return new Promise(resolve => setImmediate(resolve));
}

module.exports = { installGlobals, withGlobals, withDom, freshImport, flushPromises };
