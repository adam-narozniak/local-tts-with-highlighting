const assert = require("node:assert/strict");
const test = require("node:test");
const { parseHTML } = require("linkedom");

test("page samples match the runtime counts and keep entire domains in one split", async () => {
  const { pageSamples } = await import("../../scripts/score-page-classifier.mjs");
  const { pageFeatures } = await import("../../extension/page-classifier.mjs");
  const { trees } = await import("../../extension/core/page-model.mjs");
  const { document } = parseHTML("<html><body><p>Example.</p></body></html>");
  const names = Object.keys(pageFeatures(document));
  const groups = new Map();
  for (const { group, split, features } of pageSamples()) {
    assert.ok(["train", "validation", "test"].includes(split));
    if (groups.has(group)) assert.equal(groups.get(group), split, `domain group ${group} leaked across splits`);
    groups.set(group, split);
    assert.deepEqual(Object.keys(features), names);
    assert.ok(Object.values(features).every(n => Number.isSafeInteger(n) && n >= 0));
  }
  function check(tree) {
    if (!Array.isArray(tree)) return assert.ok(Number.isFinite(tree));
    const [name, threshold, left, right] = tree;
    assert.ok(names.includes(name), name);
    assert.ok(Number.isSafeInteger(threshold));
    check(left);
    check(right);
  }
  trees.forEach(check);
});

test("the manual page decision keeps readable pages and declines listings on held-out domains", async () => {
  const { pageSamples, score } = await import("../../scripts/score-page-classifier.mjs");
  const { shouldRead } = await import("../../extension/page-classifier.mjs");
  const result = score(pageSamples().filter(row => row.split === "test"), shouldRead);
  assert.deepEqual(result, {
    pages: 429, domains: 269, readable: 346, accepted: 335, ambiguous: 83, declined: 63
  });
});
