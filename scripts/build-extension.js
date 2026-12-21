#!/usr/bin/env node
const fs = require("node:fs/promises");
const path = require("node:path");
const esbuild = require("esbuild");
const { extensionLegalFiles } = require("./extension-licenses");

const ROOT_DIR = path.resolve(__dirname, "..");
const SOURCE_DIR = path.join(ROOT_DIR, "extension");
const DIST_DIR = path.join(ROOT_DIR, "dist", "local-tts-chatgpt-reader");

const KOKORO_WORKER_BUNDLE = path.join(DIST_DIR, "kokoro-worker.bundle.mjs");

const FILES = [
  "offscreen.html", "offscreen.mjs", "kokoro-assets.mjs", "browser-model-store.mjs", "voice-setup.mjs", "wav-encoder.mjs",
  "models/word-aligner.onnx",
  "manifest.json",
  "config.js",
  "core/text-heuristics.js", "core/tokenization.js", "core/segmentation.js",
  "core/highlight-mapping.js", "core/timing.js", "core/reader-core.js",
  "core/page-model.mjs",
  "reader-queue.mjs",
  "audio-cache.mjs",
  "retained-audio-cache.mjs",
  "speech-buffering.mjs",
  "highlight-trace.mjs",
  "audio-player.mjs",
  "audio-frame.html",
  "audio-frame.mjs",
  "page-region.mjs",
  "page-classifier.mjs",
  "page-readability.mjs",
  "stylesheet-changes.mjs",
  "page-reading.mjs",
  "page-highlights.mjs",
  "message-highlighter.mjs",
  "message-toolbar-controller.mjs",
  "floating-player-ui.mjs",
  "reader-controls-ui.mjs",
  "live-queue-extension.mjs",
  "reading-shortcuts.mjs",
  "options-catalog-service.mjs",
  "playback-position-controller.mjs",
  "message-discovery-controller.mjs",
  "site-plugins.js",
  "site-plugins/constants.js",
  "site-plugins/table-narration.js",
  "site-plugins/dom-extraction.js",
  "site-plugins/page-rules.mjs",
  "site-plugins/selection.js",
  "site-plugins/chatgpt.js",
  "site-plugins/github.js",
  "background.js",
  "background-router.mjs",
  "content.mjs",
  "automatic-play.js",
  "content.css",
  "reader.html",
  "reader.mjs",
  "paste-reader-playback.mjs",
  "reader.css",
  "options.html",
  "options.js",
  "options-controller.mjs",
  "site-rules.mjs",
  "site-settings.mjs",
  "options.css"
];

async function copyFile(relativePath) {
  const source = path.join(SOURCE_DIR, relativePath);
  const destination = path.join(DIST_DIR, relativePath);
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.copyFile(source, destination);
}

async function copyAbsoluteFile(source, destination) {
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.copyFile(source, destination);
}

// The license collector resolves esbuild's input paths from the project root.
async function bundle(options) {
  const result = await esbuild.build({
    absWorkingDir: ROOT_DIR,
    bundle: true, target: "chrome116", legalComments: "inline", metafile: true,
    ...options
  });
  return Object.keys(result.metafile.inputs);
}

async function bundleKokoroWorker() {
  const inputs = await bundle({
    entryPoints: [path.join(SOURCE_DIR, "kokoro-worker.mjs")],
    outfile: KOKORO_WORKER_BUNDLE,
    platform: "browser",
    format: "esm",
    mainFields: ["browser", "module", "main"],
    conditions: ["browser", "default"],
    define: {
      "process.env.NODE_ENV": "\"production\""
    }
  });
  await removeCspBlockedGlobalFallback();
  return inputs;
}

async function removeCspBlockedGlobalFallback() {
  const unsafeFallback = 'typeof globalThis == "object" ? globalThis : Function("return this")()';
  const source = await fs.readFile(KOKORO_WORKER_BUNDLE, "utf8");
  const notice = "/*! Local TTS modification (2026-12-02): bundled dependencies; global-object fallback adjusted for Chrome extension CSP. See THIRD-PARTY-NOTICES.txt. */\n";
  const sanitized = notice + source.replaceAll(unsafeFallback, "globalThis");
  await fs.writeFile(KOKORO_WORKER_BUNDLE, sanitized);
}

async function copyOnnxRuntimeAssets() {
  const sourceDir = path.join(ROOT_DIR, "node_modules", "onnxruntime-web", "dist");
  const destinationDir = path.join(DIST_DIR, "vendor", "onnxruntime");
  const runtimeFiles = [
    "ort-wasm-simd-threaded.asyncify.mjs",
    "ort-wasm-simd-threaded.asyncify.wasm"
  ];
  await fs.mkdir(destinationDir, { recursive: true });
  for (const file of runtimeFiles) {
    await copyAbsoluteFile(path.join(sourceDir, file), path.join(destinationDir, file));
  }
}

async function validateManifest() {
  const manifestPath = path.join(DIST_DIR, "manifest.json");
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  if (manifest.manifest_version !== 3) {
    throw new Error("Extension manifest must be MV3.");
  }
  if (!manifest.name || !manifest.content_scripts || !manifest.background) {
    throw new Error("Extension manifest is missing required fields.");
  }
  for (const contentScript of manifest.content_scripts || []) {
    for (const relativePath of contentScript.js || []) {
      await fs.access(path.join(DIST_DIR, relativePath));
    }
    for (const relativePath of contentScript.css || []) {
      await fs.access(path.join(DIST_DIR, relativePath));
    }
  }
  for (const resourceGroup of manifest.web_accessible_resources || []) {
    for (const relativePath of resourceGroup.resources || []) {
      await fs.access(path.join(DIST_DIR, relativePath));
    }
    for (const match of resourceGroup.matches || []) {
      if (match !== "file:///*" && !/^https?:\/\/[^/]+\/\*$/.test(match)) {
        throw new Error(`Web-accessible resource match must use an origin path ending in /*: ${match}`);
      }
    }
  }
}

async function main() {
  await fs.rm(DIST_DIR, { recursive: true, force: true });
  await fs.mkdir(DIST_DIR, { recursive: true });
  for (const file of FILES) {
    await copyFile(file);
  }
  // Bundle site descriptors once for both the classic script and release prelude.
  const pluginInputs = await bundle({
    entryPoints: [path.join(SOURCE_DIR, "site-plugins/per-item.js")],
    outfile: path.join(DIST_DIR, "site-plugins/per-item.js"),
    format: "iife", globalName: "LocalTtsCreateItemPlugins"
  });
  // scripting.executeScript accepts classic files. Bundle the module graph so
  // ordinary sites never need web access to the reader's implementation.
  const contentInputs = await bundle({
    entryPoints: [path.join(SOURCE_DIR, "content.mjs")],
    outfile: path.join(DIST_DIR, "content.js"),
    format: "iife"
  });
  // The manifest owns the icon paths so branding changes cannot omit build assets.
  const manifest = JSON.parse(await fs.readFile(path.join(SOURCE_DIR, "manifest.json"), "utf8"));
  for (const iconPath of new Set(Object.values(manifest.icons || {}))) {
    await copyFile(iconPath);
  }
  const workerInputs = await bundleKokoroWorker();
  const inputs = new Set([...pluginInputs, ...contentInputs, ...workerInputs]);
  await copyOnnxRuntimeAssets();
  for (const [name, text] of Object.entries(await extensionLegalFiles(inputs))) {
    await fs.writeFile(path.join(DIST_DIR, name), text);
  }
  await validateManifest();
  console.log(`Built Chrome extension in ${path.relative(ROOT_DIR, DIST_DIR)}`);
  console.log("Load that directory with chrome://extensions -> Load unpacked.");
  return inputs;
}

module.exports = { buildExtension: main };
if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
