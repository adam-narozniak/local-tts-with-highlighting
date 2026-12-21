export const VOICE_UNAVAILABLE = "Voice unavailable. Check the voice model in extension settings.";

export function voiceStatusText(state) {
  const mb = bytes => Math.round(bytes / 1_000_000);
  if (state.phase === "downloading") return `Downloading… ${mb(state.completedBytes)} / ${mb(state.totalBytes)} MB`;
  if (state.phase === "loading") return "Preparing model…";
  if (state.phase === "ready") return state.device === "webgpu" ? "Ready to read · GPU" : state.useGpu ? "Ready to read · CPU (GPU unavailable)" : "Ready to read · CPU";
  if (state.phase === "downloaded") return "Model downloaded.";
  if (state.phase === "error") return state.error || "Download failed. Please retry.";
  return "Download the model to start reading.";
}

export function voiceDownloadLabel(state) {
  return state.phase === "error" ? "Retry download" : `Download model · ${Math.round(Math.max(0, state.totalBytes - state.completedBytes) / 1_000_000)} MB`;
}

function hasSavedModel(state) {
  return ["downloaded", "loading", "ready"].includes(state.phase) || state.errorStage === "loading";
}

// Only gate explicit reading actions on the files. Synthesis already starts or
// joins the shared worker's warmup, with the caller's usual loading indicator.
export async function ensureOfflineVoice(sendMessage, { signal } = {}) {
  const { state } = await sendMessage({ type: "voiceStatus" });
  if (signal?.aborted) return false;
  if (hasSavedModel(state)) return true;
  return promptForDownload(state, sendMessage, signal);
}

// Cancelling this dialog cancels the reading request, not a shared download.
function promptForDownload(initialState, sendMessage, signal) {
  return new Promise(resolve => {
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `<style>
      dialog{color:#182332;background:#fff;border:1px solid #d6dce5;border-radius:18px;padding:26px;max-width:420px;width:calc(100vw - 80px);font:15px/1.5 system-ui;box-shadow:0 16px 60px #0004}
      dialog::backdrop{background:#17233470}
      h2{font-size:21px;margin:0 0 12px}
      p{margin:12px 0}
      progress{width:100%;height:10px;accent-color:#2563eb}
      button{font:inherit;border-radius:9px;padding:9px 14px;border:1px solid #b6c1cf;cursor:pointer;background:#fff}
      button.primary{background:#2563eb;border-color:#2563eb;color:white}
      button:disabled{opacity:.55}
      footer{display:flex;flex-wrap:wrap;gap:10px;margin-top:20px}
    </style>
    <dialog aria-labelledby="voice-title" aria-describedby="voice-description">
      <h2 id="voice-title">One-time model download</h2>
      <p id="voice-description">Once the voice model is saved in Chrome, you can read offline without seeing this prompt again.</p>
      <p role="status" aria-live="polite"></p>
      <progress aria-label="Model download" max="1" hidden></progress>
      <footer>
        <button class="primary">Download model</button>
        <button class="cancel">Later</button>
      </footer>
    </dialog>`;
    document.documentElement.append(host);
    const dialog = shadow.querySelector("dialog");
    const status = shadow.querySelector("[role=status]");
    const progress = shadow.querySelector("progress");
    const action = shadow.querySelector(".primary");
    const cancel = shadow.querySelector(".cancel");
    let done = false, timer, requestId = 0;

    function finish(result) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      dialog.close();
      host.remove();
      resolve(result);
    }
    const abort = () => finish(false);
    signal?.addEventListener("abort", abort, { once: true });
    cancel.onclick = abort;
    dialog.oncancel = event => { event.preventDefault(); abort(); };
    action.onclick = () => update("voiceDownload");

    function render(state) {
      const active = state.phase === "downloading";
      status.textContent = state.phase === "missing" ? "" : voiceStatusText(state);
      action.hidden = active;
      action.disabled = false;
      action.textContent = voiceDownloadLabel(state);
      cancel.textContent = active ? "Cancel reading" : "Later";
      progress.hidden = !active;
      if (active) progress.value = state.completedBytes / state.totalBytes;
    }

    async function update(type = "voiceStatus") {
      if (done) return;
      // A click can start the download while an older status check is pending.
      const id = ++requestId;
      clearTimeout(timer);
      if (type === "voiceDownload") action.disabled = true;
      try {
        const { state } = await sendMessage({ type });
        if (done || id !== requestId) return;
        if (hasSavedModel(state)) return finish(true);
        render(state);
      } catch (error) {
        if (done || id !== requestId) return;
        status.textContent = error.message;
        action.disabled = false;
      }
      timer = setTimeout(update, 500);
    }

    render(initialState);
    dialog.showModal();
    timer = setTimeout(update, 500);
  });
}
