// Runs in the isolated benchmark page. Sample after animation callbacks and
// layout have returned to the event loop. A class write can precede a long
// accessibility update, during which the audio continues advancing.
export function installOpeningFrameProbe(clipCount) {
  if (location.pathname !== "/reader.html") return;
  const frames = [], ended = [];
  window.openingFrames = {frames, ended};
  const colors = document.createElement("canvas").getContext("2d");
  const NativeAudio = window.Audio;
  let nextId = 0;
  window.Audio = class extends NativeAudio {
    constructor(url) {
      super(url);
      const id = nextId++;
      if (id >= clipCount) return;
      const reader = document.querySelector("#reader");
      const channel = new MessageChannel();
      let frameId, pending = false;
      const tick = () => {
        if (!pending) {
          pending = true;
          channel.port2.postMessage(null);
        }
        frameId = requestAnimationFrame(tick);
      };
      channel.port1.onmessage = () => {
        pending = false;
        if (this.paused || this.ended) return;
        const node = reader.querySelector(".local-tts-word.is-current");
        let visible = false;
        if (node && !document.hidden && node.checkVisibility({checkOpacity: true, checkVisibilityCSS: true})) {
          const style = getComputedStyle(node);
          colors.fillStyle = style.getPropertyValue("--local-tts-word-bg");
          const expected = colors.fillStyle;
          colors.fillStyle = style.backgroundColor;
          visible = colors.fillStyle === expected && Array.from(node.getClientRects()).some(rect => {
            const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
            const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
            return left < right && top < bottom && node.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
          });
        }
        frames.push({audio: id, mediaMs: this.currentTime * 1000, atMs: performance.now(),
          word: node ? Number(node.dataset.wordIndex) : -1, visible});
      };
      this.addEventListener("playing", () => {
        cancelAnimationFrame(frameId);
        frameId = requestAnimationFrame(tick);
      });
      this.addEventListener("pause", () => cancelAnimationFrame(frameId));
      this.addEventListener("ended", () => {
        cancelAnimationFrame(frameId);
        channel.port1.close();
        channel.port2.close();
        ended.push(id);
      }, {once: true});
    }
  };
}

export function scoreOpeningFrames(expected, trace, report, capture) {
  const opening = expected.opening;
  const words = expected.sentences.slice(0, opening.sentenceCount).flatMap(sentence => sentence.split(" "));
  const frames = capture?.frames || [];
  const issues = [];
  if (report.runs.length !== 1 || report.runs[0].fromWord !== 0) issues.push({kind: "unexpectedOpeningTraversal"});
  if (report.summary.sourceReference !== "checked") issues.push({kind: "unverifiedOpeningSource"});
  const observed = words.map((text, index) => ({index, text, frames: 0, framesOnSchedule: 0, firstVisibleMs: null, lastVisibleMs: null}));
  const clips = report.clips.slice(0, opening.sentenceCount);
  for (let i = 0; i < opening.sentenceCount; i++) {
    const clip = clips[i];
    if (!clip || !capture?.ended?.includes(clip.audio) || !clip.playbackEvents.some(e => e.action === "ended"))
      issues.push({kind: "incompleteOpeningClip", chunk: i});
  }
  // Match the DOM occurrence to its own clip, even during a handoff.
  let previous = -1, previousPrevious = -1;
  const plans = new Map(clips.flatMap(c => c.words.map(w => [w.index, {audio: c.audio, expected: w.expected}])));
  for (const frame of frames) {
    const word = observed[frame.word];
    const plan = plans.get(frame.word);
    if (!word || !frame.visible || plan?.audio !== frame.audio) continue;
    if (word.index !== previous) {
      if (word.index < previous) issues.push({kind: "visibleBackward", from: previous, to: word.index, audio: frame.audio, mediaMs: frame.mediaMs});
      if (word.index === previousPrevious) issues.push({kind: "visibleBounce", from: previous, to: word.index, audio: frame.audio, mediaMs: frame.mediaMs});
      previousPrevious = previous;
      previous = word.index;
    }
    word.frames++;
    if (plan.expected.some(span => frame.mediaMs >= span.startMs && frame.mediaMs < span.endMs)) word.framesOnSchedule++;
    word.firstVisibleMs ??= frame.mediaMs;
    word.lastVisibleMs = frame.mediaMs;
  }
  for (const word of observed) {
    if (!word.framesOnSchedule) issues.push({kind: word.frames ? "noVisibleFrameOnSchedule" : "noVisibleFrame",
      index: word.index, text: word.text});
  }

  const targets = [];
  for (const reference of opening.recordings) {
    const clip = clips.find(c => c.chunk === reference.chunk);
    const matchingAudio = reference.wavSha256.includes(trace.audioSha256?.[clip?.audio]);
    const clipFrames = frames.filter(f => f.audio === clip?.audio);
    for (const label of reference.words) {
      const speechFrames = clipFrames.filter(f => f.mediaMs >= label.startMs && f.mediaMs < label.endMs);
      const before = clipFrames.findLastIndex(f => f.mediaMs <= label.startMs);
      const after = clipFrames.findIndex(f => f.mediaMs >= label.endMs);
      let maxGapMs = null;
      if (before >= 0 && after > before) {
        maxGapMs = 0;
        for (let i = before + 1; i <= after; i++) maxGapMs = Math.max(maxGapMs, clipFrames[i].atMs - clipFrames[i - 1].atMs);
      }
      const matching = speechFrames.filter(f => f.visible && f.word === label.index);
      let status = "observed";
      if (!matchingAudio) status = "unknownRecording";
      else if (words[label.index] !== label.text) status = "wrongOccurrence";
      else if (!matching.length) status = speechFrames.length ? "wrongHighlightDuringSpeech" : "noFrameDuringSpeech";
      else if (matching.length !== speechFrames.length) status = "mixedHighlightsDuringSpeech";
      else if (maxGapMs == null || maxGapMs > opening.maxFrameGapMs) status = "incompleteFrameWindow";
      if (status !== "observed") issues.push({kind: status, index: label.index, text: label.text});
      targets.push({...label, audio: clip?.audio ?? null, status, maxGapMs, sampledFrames: speechFrames.length, matchingFrames: matching.length,
        firstMatchingMs: matching[0]?.mediaMs ?? null, lastMatchingMs: matching.at(-1)?.mediaMs ?? null,
        visibleWordsDuringSpeech: [...new Set(speechFrames.filter(f => f.visible).map(f => f.word))]});
    }
  }
  return {passed: !issues.length, reference: opening.reference, expectedWords: words.length,
    wordsWithVisibleFrames: observed.filter(w => w.frames).length,
    wordsVisibleOnSchedule: observed.filter(w => w.framesOnSchedule).length, issues, targets, words: observed};
}
