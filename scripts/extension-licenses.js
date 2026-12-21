// License collection follows the extension's bundle inputs.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const ROOT = path.resolve(__dirname, '..');
const LEGAL_DIR = path.join(__dirname, 'release-licenses');

async function retainedNotice(dir, file, sha256) {
  const bytes = await fs.readFile(path.join(dir, file));
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) {
    throw new Error(`Third-party notice integrity check failed: ${file}`);
  }
  return bytes.toString('utf8');
}

async function extensionLegalFiles(inputs) {
  const supplemental = JSON.parse(await fs.readFile(path.join(LEGAL_DIR, 'manifest.json'), 'utf8'));
  const includedNotices = new Set();
  const packageDirs = new Set();
  for (const input of inputs) {
    const match = input.replaceAll('\\', '/').match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
    if (match) packageDirs.add(path.resolve(ROOT, match[1]));
  }
  const notices = [
    'Third-party notices\n\nOriginal dependency licenses and attributions follow.\n',
    'Local TTS build modifications (2026-12-02): JavaScript is bundled; release JavaScript is minified. The worker global-object fallback is adjusted for Chrome extension CSP.\n'
  ];
  for (const dir of [...packageDirs].sort()) {
    const pkg = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
    const reviewed = supplemental.packages[pkg.name];
    // Pinned packages need a notice review even if npm's license label is unchanged.
    if (reviewed && pkg.version !== reviewed.version) {
      throw new Error(`Review third-party notices for ${pkg.name} ${pkg.version}; release-licenses/manifest.json covers ${reviewed.version}`);
    }
    notices.push(`\n=== ${pkg.name} ${pkg.version} (package declaration: ${pkg.license || 'see notices'}) ===\n`);
    if (reviewed?.source) notices.push(`Source: ${reviewed.source}\n`);
    // Read pinned files even if removed from the installed package, so absence fails the build.
    const pinned = reviewed?.licenseHashes || {};
    for (const [name, hash] of Object.entries(pinned)) {
      notices.push(await retainedNotice(dir, name, hash));
    }
    const licenses = (await fs.readdir(dir)).filter(n => /^(LICENSE|NOTICE|COPYING)(?:[.-]|$)/i.test(n)).sort();
    for (const name of licenses) {
      if (!Object.hasOwn(pinned, name)) notices.push(await fs.readFile(path.join(dir, name), 'utf8'));
    }
    if (!licenses.length && !reviewed) {
      throw new Error(`Missing release license text for ${pkg.name}`);
    }
    for (const section of reviewed?.sections || []) {
      notices.push(`\n=== ${section.title} ===\n${section.scope}\n`);
      for (const file of section.files) {
        if (includedNotices.has(file)) {
          notices.push(`Shared notice: ${file} (full text included above).\n`);
          continue;
        }
        const record = supplemental.files[file];
        const notice = await retainedNotice(LEGAL_DIR, file, record.sha256);
        notices.push(`\n--- ${file} ---\nSources:\n${record.sources.join('\n')}\n\n`, notice);
        includedNotices.add(file);
      }
    }
  }
  const { MODEL_ID, MODEL_REVISION } = await import(pathToFileURL(path.join(ROOT, 'extension/kokoro-assets.mjs')));
  notices.push(`\n=== Downloaded Kokoro model and voice data ===\n${MODEL_ID}\nRevision: ${MODEL_REVISION}\nThe model repository declares Apache-2.0. Data is downloaded separately during explicit setup, not included in this package.\nhttps://huggingface.co/${MODEL_ID}/tree/${MODEL_REVISION}\nLocal TTS model modifications: the verified model is edited in memory to restore source noise, canonicalize real-valued vocoder phase bins, normalize overlapping synthesis windows and expose predicted token durations, continuous durations, pitch (F0) and energy (N). Cached upstream bytes and voice files are unchanged.\n`);
  notices.push(await fs.readFile(path.join(ROOT, 'node_modules/kokoro-js/LICENSE'), 'utf8'));
  notices.push(`
=== Local TTS word aligner (V2-A) ===
The project license in COPYRIGHT.txt and LICENSE.txt covers the original weights in models/word-aligner.onnx.
Training used synthesized Kokoro speech with timing labels derived from BFA 2.2, FuseAlign and Montreal Forced Aligner 3.4.1. The teacher programs and their weights are not bundled.
`);
  const copyright = await fs.readFile(path.join(ROOT, 'COPYRIGHT.txt'), 'utf8');
  const escapeHtml = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const template = await fs.readFile(path.join(ROOT, 'extension/license.html'), 'utf8');
  return {
    'LICENSE.txt': await fs.readFile(path.join(ROOT, 'LICENSE'), 'utf8'),
    'COPYRIGHT.txt': copyright,
    'SOURCE.txt': await fs.readFile(path.join(__dirname, 'release-licenses/SOURCE.txt'), 'utf8'),
    'THIRD-PARTY-NOTICES.txt': notices.join('\n'),
    'license.html': template.replace('{{COPYRIGHT_NOTICE}}', escapeHtml(copyright))
  };
}

module.exports = { extensionLegalFiles };
