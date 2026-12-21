export const PLAYBACK_LOOKAHEAD_SENTENCES = 4;

// Both readers prepare one opening sentence at a time through their playback
// cache. Cancelling prevents further work while Play can still join the request
// that is already running.
export class OpeningSpeechPreparation {
  constructor({ eligible, items, prepare }) {
    this.eligible = eligible;
    this.items = items;
    this.prepare = prepare;
    this.revision = 0;
    this.timer = null;
  }

  cancel() {
    this.revision++;
    clearTimeout(this.timer);
    this.timer = null;
  }

  schedule(delayMs = 350) {
    this.cancel();
    if (!this.eligible()) return;
    const revision = this.revision;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.prepareOpening(revision).catch(() => {});
    }, delayMs);
  }

  async prepareOpening(revision) {
    if (revision !== this.revision || !this.eligible()) return;
    let remainingChars = 480;
    for (const item of this.items().slice(0, 2)) {
      if (revision !== this.revision || !this.eligible()) return;
      if (item.type === "code-stop" || item.text.length > remainingChars) return;
      remainingChars -= item.text.length;
      const status = await this.prepare(item);
      if (status === "busy" && revision === this.revision) this.schedule(900);
      if (status !== "ready") return;
    }
  }
}
