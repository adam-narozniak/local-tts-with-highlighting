const { normalizeWordHighlightLagMs } = globalThis.LocalTtsConfig;

export default class PlaybackPositionController {
  constructor({ state, messageWordIndexForLocalWord, setActiveWord, cancelLiveQueueWait, updateFollowButton, clearCurrentAudio, setStatus, playQueueIndex, updatePauseButton, updatePlayerProgress }) {
    this.state = state;
    this.messageWordIndexForLocalWord = messageWordIndexForLocalWord;
    this.setActiveWord = setActiveWord;
    this.cancelLiveQueueWait = cancelLiveQueueWait;
    this.updateFollowButton = updateFollowButton;
    this.clearCurrentAudio = clearCurrentAudio;
    this.setStatus = setStatus;
    this.playQueueIndex = playQueueIndex;
    this.updatePauseButton = updatePauseButton;
    this.updatePlayerProgress = updatePlayerProgress;
  }

  startTimer() {
    this.stopTimer();
    if (typeof window.requestAnimationFrame === "function") {
      this.state.timerType = "animationFrame";
      const tick = () => {
        if (this.state.timerType !== "animationFrame") {
          return;
        }
        this.updatePlaybackPosition();
        this.state.timerId = window.requestAnimationFrame(tick);
      };
      this.state.timerId = window.requestAnimationFrame(tick);
      return;
    }
    this.state.timerType = "interval";
    this.state.timerId = window.setInterval(() => this.updatePlaybackPosition(), 80);
  }

  stopTimer() {
    if (this.state.timerId) {
      if (this.state.timerType === "animationFrame" && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(this.state.timerId);
      } else {
        window.clearInterval(this.state.timerId);
      }
      this.state.timerId = null;
    }
    this.state.timerType = "";
  }

  updateActiveWord() {
    const audio = this.state.currentAudio;
    const entry = this.state.currentEntry;
    const item = this.state.currentItem;
    const message = this.state.currentMessage;
    if (!audio || !entry || !item || !message || item.skipHighlight || audio.paused) {
      return;
    }
    const localWordIndex = this.wordIndexAtTime(entry.wordTimeline, audio.currentTime, {
      minWordIndex: this.state.playbackStartLocalWordIndex,
      playbackRate: audio.playbackRate,
    });
    const wordIndex = this.messageWordIndexForLocalWord(item, localWordIndex);
    if (wordIndex === this.state.activeWordIndex) {
      return;
    }
    this.setActiveWord(message, wordIndex);
  }

  updatePlaybackPosition() {
    this.updateActiveWord();
    if (typeof this.updatePlayerProgress === "function") {
      this.updatePlayerProgress();
    }
  }

  wordIndexAtTime(timeline, seconds, options = {}) {
    if (!timeline.length) {
      return -1;
    }
    const lagSeconds = Number.isFinite(options.lagSeconds)
      ? options.lagSeconds
      : this.wordHighlightLagSeconds(options.playbackRate);
    const minWordIndex = Number.isInteger(options.minWordIndex) ? options.minWordIndex : -1;
    const visualStart = item => (Number.isFinite(item.highlightStart) ? item.highlightStart : item.start);
    if (lagSeconds < 0 && minWordIndex >= 0) {
      // Negative offset leads highlights ahead of audio, but never jumps past the
      // requested start/seek word before playback advances from its onset.
      const startSeconds = this.secondsForWord(timeline, minWordIndex);
      if (Number.isFinite(startSeconds) && seconds <= startSeconds) {
        return minWordIndex;
      }
    }
    const time = Math.max(0, seconds - lagSeconds);
    let candidate = null;
    for (const item of timeline) {
      if (time < visualStart(item)) {
        break;
      }
      candidate = item;
    }
    if (!candidate) {
      return minWordIndex >= 0 ? minWordIndex : -1;
    }
    return minWordIndex >= 0 ? Math.max(candidate.wordIndex, minWordIndex) : candidate.wordIndex;
  }

  secondsForWord(timeline, wordIndex) {
    if (!timeline.length || wordIndex < 0) {
      return NaN;
    }
    const exact = timeline.find(item => item.wordIndex === wordIndex);
    if (exact) {
      return exact.start;
    }
    const next = timeline.find(item => item.wordIndex > wordIndex);
    if (next && timeline[0] && wordIndex < timeline[0].wordIndex) {
      return NaN;
    }
    return next ? next.start : timeline[timeline.length - 1].start;
  }

  wordHighlightLagSeconds(playbackRate = 1) {
    const speed = Number(playbackRate);
    const speedFactor = Number.isFinite(speed) && speed > 0 ? speed : 1;
    return (normalizeWordHighlightLagMs(this.state.options.wordHighlightLagMs) / 1000) * speedFactor;
  }

  queueItemForMessageWord(message, wordIndex) {
    return this.state.queuePlan.itemForMessageWord(message, wordIndex);
  }

  seekToMessageWord(wordIndex) {
    const message = this.state.currentMessage;
    if (!message || !Number.isInteger(wordIndex) || !(message.pageHighlights?.words[wordIndex]?.length || message.wordSpans?.[wordIndex])) {
      return;
    }
    const target = this.queueItemForMessageWord(message, wordIndex);
    if (!target) {
      return;
    }

    this.cancelLiveQueueWait();
    this.state.autoFollow = Boolean(this.state.options.autoFollow);
    this.updateFollowButton();
    this.setActiveWord(message, wordIndex, "seek");

    if (target.queueIndex !== this.state.queueIndex || this.state.currentItem !== target.item) {
      const runId = ++this.state.queueRunId;
      this.state.playRequestId += 1;
      this.clearCurrentAudio();
      this.setStatus("Jumping...", "busy");
      this.playQueueIndex(target.queueIndex, runId, target.localWordIndex);
      return;
    }

    const audio = this.state.currentAudio;
    const entry = this.state.currentEntry;
    if (!audio || !entry || !entry.wordTimeline.length) {
      this.setStatus("Word timing is not ready yet", "busy");
      return;
    }

    const seconds = this.secondsForWord(entry.wordTimeline, target.localWordIndex);
    if (Number.isFinite(seconds)) {
      const maxTime = Number.isFinite(audio.duration) ? Math.max(0, audio.duration - 0.05) : seconds;
      audio.currentTime = Math.max(0, Math.min(maxTime, seconds));
      this.state.playbackStartLocalWordIndex = target.localWordIndex;
    }

    if (audio.paused || this.state.playbackState === "paused") {
      const playRequestId = ++this.state.playRequestId;
      this.state.playbackState = "starting";
      this.updatePauseButton();
      this.startTimer();
      audio.play()
        .then(() => {
          if (this.state.currentAudio === audio && this.state.playRequestId === playRequestId) {
            this.state.playbackState = audio.paused ? "paused" : "playing";
            this.updatePauseButton();
          }
        })
        .catch(error => {
          if (this.state.currentAudio === audio && this.state.playRequestId === playRequestId) {
            this.state.playbackState = "paused";
            this.updatePauseButton();
            this.setStatus(error.message || "Seek failed", "error");
          }
        });
    }
  }
}
