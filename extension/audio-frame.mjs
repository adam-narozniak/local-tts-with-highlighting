const POSITION_UPDATE_MS = 4;
const players = new Map();

window.addEventListener("message", event => {
  const message = event.data || {};
  if (!message.localTtsAudioFrame || !message.command || !message.requestId) {
    return;
  }
  handleCommand(message)
    .then(payload => respond(message.requestId, true, payload))
    .catch(error => respond(message.requestId, false, null, error.message || String(error)));
});

async function handleCommand(message) {
  if (message.command === "load") {
    return loadPlayer(message);
  }

  const player = players.get(message.playerId);
  if (!player) {
    if (message.command === "dispose") {
      return {};
    }
    throw new Error("Audio player is no longer available.");
  }

  if (Number.isInteger(message.controlRevision)) {
    if (message.controlRevision < player.controlRevision) return snapshot(player.audio, player.controlRevision);
    player.controlRevision = message.controlRevision;
  }

  if (message.command === "play") {
    await player.audio.play();
    return snapshot(player.audio, player.controlRevision);
  }
  if (message.command === "pause") {
    player.audio.pause();
    return snapshot(player.audio, player.controlRevision);
  }
  if (message.command === "seek") {
    player.audio.currentTime = clamp(Number(message.currentTime) || 0, 0, player.audio.duration || 0);
    return snapshot(player.audio, player.controlRevision);
  }
  if (message.command === "setPlaybackRate") {
    player.audio.playbackRate = normalizeSpeed(message.playbackRate);
    setPreservesPitch(player.audio);
    return snapshot(player.audio, player.controlRevision);
  }
  if (message.command === "dispose") {
    disposePlayer(message.playerId);
    return {};
  }

  throw new Error(`Unknown audio command: ${message.command}`);
}

async function loadPlayer(message) {
  if (!message.playerId || !message.audioBase64) {
    throw new Error("Audio frame load request is missing audio data.");
  }

  disposePlayer(message.playerId);

  const audio = new Audio();
  audio.preload = "auto";
  audio.playbackRate = normalizeSpeed(message.playbackRate);
  setPreservesPitch(audio);

  const player = { audio, positionTimer: null, controlRevision: 0, lastPostedTime: -1, lastPostedRevision: -1 };
  players.set(message.playerId, player);
  audio.addEventListener("loadedmetadata", () => postEvent(message.playerId, "loadedmetadata", audio));
  audio.addEventListener("playing", () => {
    startPositionUpdates(message.playerId, player);
    postEvent(message.playerId, "playing", audio);
  });
  audio.addEventListener("pause", () => {
    stopPositionUpdates(player);
    postEvent(message.playerId, "pause", audio);
  });
  audio.addEventListener("waiting", () => {
    stopPositionUpdates(player);
    postEvent(message.playerId, "waiting", audio);
  });
  audio.addEventListener("stalled", () => {
    stopPositionUpdates(player);
    postEvent(message.playerId, "stalled", audio);
  });
  audio.addEventListener("ended", () => {
    stopPositionUpdates(player);
    postEvent(message.playerId, "ended", audio);
  });
  audio.addEventListener("error", () => {
    stopPositionUpdates(player);
    postEvent(message.playerId, "error", audio, mediaErrorMessage(audio.error));
  });

  const contentType = normalizeContentType(message.contentType);
  audio.src = `data:${contentType};base64,${message.audioBase64}`;
  audio.load();
  try {
    return await waitForMetadata(audio);
  } catch (error) {
    disposePlayer(message.playerId);
    throw error;
  }
}

function waitForMetadata(audio) {
  if (audio.readyState >= 1 && Number.isFinite(audio.duration)) {
    return Promise.resolve(snapshot(audio));
  }
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error("Audio metadata timed out."));
    }, 8000);
    const cleanup = () => {
      window.clearTimeout(timer);
      audio.removeEventListener("loadedmetadata", handleMetadata);
      audio.removeEventListener("error", handleError);
    };
    const handleMetadata = () => {
      cleanup();
      resolve(snapshot(audio));
    };
    const handleError = () => {
      cleanup();
      reject(new Error(mediaErrorMessage(audio.error) || "Audio metadata failed to load."));
    };
    audio.addEventListener("loadedmetadata", handleMetadata);
    audio.addEventListener("error", handleError);
  });
}

function disposePlayer(playerId) {
  const player = players.get(playerId);
  if (!player) {
    return;
  }
  players.delete(playerId);
  stopPositionUpdates(player);
  player.audio.pause();
  player.audio.removeAttribute("src");
  player.audio.load();
}

function startPositionUpdates(playerId, player) {
  if (player.positionTimer) {
    return;
  }
  player.positionTimer = window.setInterval(() => {
    if (!players.has(playerId) || player.audio.paused || player.audio.ended) {
      stopPositionUpdates(player);
      return;
    }
    const current = snapshot(player.audio, player.controlRevision);
    if (current.currentTime === player.lastPostedTime && current.controlRevision === player.lastPostedRevision) {
      return;
    }
    player.lastPostedTime = current.currentTime;
    player.lastPostedRevision = current.controlRevision;
    postSnapshot(playerId, "position", current);
  }, POSITION_UPDATE_MS);
}

function stopPositionUpdates(player) {
  if (!player || !player.positionTimer) {
    return;
  }
  window.clearInterval(player.positionTimer);
  player.positionTimer = null;
}

function respond(replyTo, ok, payload = {}, error = "") {
  window.parent.postMessage({
    localTtsAudioFrame: true,
    replyTo,
    ok,
    payload,
    error
  }, "*");
}

function postEvent(playerId, event, audio, error = "") {
  postSnapshot(playerId, event, snapshot(audio, players.get(playerId)?.controlRevision), error);
}

function postSnapshot(playerId, event, currentSnapshot, error = "") {
  window.parent.postMessage({
    localTtsAudioFrame: true,
    playerId,
    event,
    snapshot: currentSnapshot,
    error
  }, "*");
}

function snapshot(audio, controlRevision = 0) {
  return {
    currentTime: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
    duration: Number.isFinite(audio.duration) ? audio.duration : 0,
    ended: Boolean(audio.ended),
    networkState: audio.networkState,
    paused: audio.paused,
    playbackRate: Number.isFinite(audio.playbackRate) ? audio.playbackRate : 1,
    readyState: audio.readyState,
    controlRevision
  };
}

function setPreservesPitch(audio) {
  if ("preservesPitch" in audio) {
    audio.preservesPitch = true;
  }
  if ("mozPreservesPitch" in audio) {
    audio.mozPreservesPitch = true;
  }
  if ("webkitPreservesPitch" in audio) {
    audio.webkitPreservesPitch = true;
  }
}

function mediaErrorMessage(error) {
  if (!error) {
    return "";
  }
  const names = {
    1: "playback aborted",
    2: "network error",
    3: "decode error",
    4: "source not supported"
  };
  const name = names[error.code] || `media error ${error.code}`;
  return error.message ? `${name} (${error.message})` : name;
}

function normalizeSpeed(value) {
  const speed = Number(value || 1);
  if (!Number.isFinite(speed)) {
    return 1;
  }
  return Math.min(9, Math.max(0.05, Number(speed.toFixed(2))));
}

function normalizeContentType(value) {
  const contentType = String(value || "audio/wav").split(";")[0].trim().toLowerCase();
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(contentType) ? contentType : "audio/wav";
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
