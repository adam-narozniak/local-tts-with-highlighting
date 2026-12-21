// One retention policy for website and paste-reader audio. Limits cover retained
// recordings; active playback and requests in flight may temporarily exceed them.
export class RetainedAudioCache {
  constructor({ currentEntry = () => null, dispose, sizeOf, limit = 12,
    maxBytes = 16 * 1024 * 1024, ttlMs = 5 * 60 * 1000,
    now = Date.now, schedule = (callback, delay) => globalThis.setTimeout(callback, delay),
    cancel = timer => globalThis.clearTimeout(timer) } = {}) {
    Object.assign(this, { currentEntry, dispose, sizeOf, limit, maxBytes, ttlMs, now, schedule, cancel });
    this.records = new Map();
    this.timer = null;
  }

  get(key, { touch = false } = {}) {
    const record = this.records.get(key);
    if (!record) return undefined;
    if (!this.protected(record.entry) && this.now() - record.usedAt >= this.ttlMs) {
      this.delete(key);
      return undefined;
    }
    if (touch) record.usedAt = this.now();
    return record.entry;
  }

  set(key, entry) {
    if (this.records.has(key)) this.delete(key);
    this.records.set(key, { entry, usedAt: this.now() });
    this.prune(entry);
  }

  settled(key) {
    const record = this.records.get(key);
    if (!record) return;
    record.usedAt = this.now();
    // The awaiting caller must be able to claim the result before eviction.
    this.prune(record.entry);
  }

  delete(key, { invalidate = false } = {}) {
    const record = this.records.get(key);
    if (!record) return;
    this.records.delete(key);
    // Audio is managed JS data. Eviction releases the cache's reference, but
    // must not empty an entry already borrowed by an awaiting player. Its final
    // owner releases that data naturally; explicit invalidation also cancels
    // pending results after a text/voice change.
    if (invalidate) this.dispose(record.entry);
    if (!this.records.size) { this.cancel(this.timer); this.timer = null; }
  }

  clear() {
    for (const [key, { entry }] of this.records) {
      if (entry !== this.currentEntry()) this.delete(key, { invalidate: true });
    }
  }

  protected(entry) {
    return entry === this.currentEntry() || entry.status === "pending";
  }

  prune(claimingEntry = null) {
    const ordered = [...this.records].sort((a, b) => a[1].usedAt - b[1].usedAt);
    let bytes = ordered.reduce((sum, [, { entry }]) => sum + this.sizeOf(entry), 0);
    for (const [key, record] of ordered) {
      if (record.entry === claimingEntry || this.protected(record.entry)) continue;
      if (this.now() - record.usedAt >= this.ttlMs || this.records.size > this.limit || bytes > this.maxBytes) {
        bytes -= this.sizeOf(record.entry);
        this.delete(key);
      }
    }
    if (this.records.size && this.timer === null) {
      this.timer = this.schedule(() => { this.timer = null; this.prune(); }, Math.min(this.ttlMs, 30_000));
      this.timer?.unref?.();
    }
  }
}
