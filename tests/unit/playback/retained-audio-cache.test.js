const assert = require("node:assert/strict");
const test = require("node:test");

async function cacheFixture(options = {}) {
  const { RetainedAudioCache } = await import("../../../extension/retained-audio-cache.mjs");
  let now = 0, current = null, tick;
  const disposed = [];
  const cache = new RetainedAudioCache({
    currentEntry: () => current, dispose: entry => { disposed.push(entry); entry.stale = true; },
    sizeOf: entry => entry.bytes || 0, now: () => now,
    schedule: callback => { tick = callback; return 1; }, cancel() {}, ...options
  });
  return { cache, disposed, advance(ms) { now += ms; tick?.(); }, current(entry) { current = entry; } };
}

test("unused and already-listened audio expire; background reads do not renew expiry", async () => {
  const f = await cacheFixture();
  const entry = { status: "ready", bytes: 5 };
  f.cache.set("audio", entry);
  f.advance(299_000);
  assert.equal(f.cache.get("audio"), entry);
  f.advance(1000);
  assert.equal(f.cache.get("audio"), undefined);
  assert.equal(f.cache.records.size, 0);
});

test("foreground reuse extends retention, but active and pending audio cannot be evicted", async () => {
  const f = await cacheFixture();
  const active = { status: "ready" }, pending = { status: "pending" }, reused = { status: "ready" };
  f.cache.set("active", active); f.current(active);
  f.cache.set("pending", pending);
  f.cache.set("reused", reused);
  f.advance(200_000); f.cache.get("reused", { touch: true });
  f.advance(100_000);
  assert.equal(f.cache.get("active"), active);
  assert.equal(f.cache.get("pending"), pending);
  assert.equal(f.cache.get("reused"), reused);
  f.current(null); f.advance(30_000);
  assert.equal(f.cache.get("active"), undefined);
  pending.status = "ready"; f.cache.settled("pending");
  f.advance(170_000);
  assert.equal(f.cache.get("reused"), undefined);
  assert.equal(f.cache.get("pending"), pending);
});

test("memory and entry limits evict least recently used recordings", async () => {
  const f = await cacheFixture({ limit: 3, maxBytes: 10 });
  const a = { status: "ready", bytes: 4 }, b = { status: "ready", bytes: 4 }, c = { status: "ready", bytes: 4 };
  f.cache.set("a", a); f.advance(1); f.cache.set("b", b); f.advance(1);
  f.cache.get("a", { touch: true }); f.cache.set("c", c);
  assert.equal(f.cache.get("b"), undefined);
  assert.equal(f.cache.get("a"), a);
  f.cache.set("d", { status: "ready" }); f.cache.set("e", { status: "ready" });
  assert.equal(f.cache.get("a"), undefined);
});

test("clear invalidates pending responses while preserving active playback", async () => {
  const f = await cacheFixture();
  const active = { status: "ready" }, pending = { status: "pending" };
  f.cache.set("active", active); f.current(active); f.cache.set("pending", pending);
  f.cache.clear();
  assert.equal(f.cache.get("active"), active);
  assert.equal(pending.stale, true);
  assert.equal(f.cache.get("pending"), undefined);
});


test("eviction cannot erase an oversized recording already borrowed for playback", async () => {
  const f = await cacheFixture({ maxBytes: 10 });
  const entry = { status: "ready", bytes: 20, url: "data:audio/wav;base64,AQID" };
  f.cache.set("current", entry);
  const claimed = Promise.resolve(f.cache.get("current", { touch: true }));
  // Starting the next request used to empty the current URL before the awaiting
  // player could attach it, making long pasted sentences fail at playback.
  f.cache.set("next", { status: "pending" });
  const result = await claimed;
  assert.equal(f.cache.get("current"), undefined);
  assert.equal(result.url, "data:audio/wav;base64,AQID");
  assert.equal(result.stale, undefined);
  assert.equal(f.disposed.length, 0);
});
