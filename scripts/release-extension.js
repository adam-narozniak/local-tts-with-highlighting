#!/usr/bin/env node
// Production packaging is separate from the readable, unpacked development build.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const esbuild = require('esbuild');
const { buildExtension } = require('./build-extension');
const { extensionLegalFiles } = require('./extension-licenses');
const ROOT = path.resolve(__dirname, '..');
const DEV = path.join(ROOT, 'dist/local-tts-chatgpt-reader');
const RELEASE = path.join(ROOT, 'dist/release/local-tts-web-reader');
const OPTIONS = { platform: 'browser', target: 'chrome116', minify: true, sourcemap: false, legalComments: 'inline' };

// Values are never printed: an audit failure identifies only a file and a rule.
const PRIVATE_PATTERNS = [
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
  ['credential token', /(?:AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|sk-(?:proj-)?[A-Za-z0-9_-]{32,})/],
  ['credential URL', /https?:\/\/[^\s/"'<>:]+:[^\s/"'<>]+@/],
  ['assigned credential', /(?:api[_-]?key|client[_-]?secret|password|access[_-]?token)\s*["']?\s*[:=]\s*["'][^"'\s]{12,}["']/i],
  ['developer path', /(?:\/Users\/|[A-Z]:\\Users\\|\/home\/(?!web_user(?:\b|\/)))[^\s"'<>]+/],
  ['source map', /sourceMappingURL\s*=/]
];
function auditText(name, text) {
  for (const [rule, pattern] of PRIVATE_PATTERNS) {
    if (pattern.test(text)) throw new Error(`Release audit: ${rule} in ${name}`);
  }
}
function stripPngMetadata(bytes) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!bytes.subarray(0, 8).equals(signature)) throw new Error('Invalid release PNG');
  const chunks = [signature];
  // Keep compressed pixels, transparency and color interpretation unchanged.
  const keep = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT']);
  let end = false;
  for (let offset = 8; offset < bytes.length;) {
    if (offset + 12 > bytes.length) throw new Error('Truncated release PNG');
    const length = bytes.readUInt32BE(offset);
    const next = offset + length + 12;
    if (next > bytes.length || end) throw new Error('Invalid release PNG chunk');
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    if (keep.has(type)) chunks.push(bytes.subarray(offset, next));
    end = type === 'IEND';
    offset = next;
  }
  if (!end) throw new Error('Missing release PNG end');
  return Buffer.concat(chunks);
}
async function filesIn(dir, prefix = '') {
  const files = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const name = prefix + entry.name;
    if (entry.isSymbolicLink()) throw new Error(`Release audit: symlink ${name}`);
    if (entry.isDirectory()) files.push(...await filesIn(path.join(dir, entry.name), name + '/'));
    else files.push(name);
  }
  return files.sort();
}
async function auditPackage(dir, allowed) {
  const names = await filesIn(dir);
  if (JSON.stringify(names) !== JSON.stringify([...allowed].sort())) throw new Error('Release audit: package differs from runtime allowlist');
  const inventory = [];
  for (const name of names) {
    const bytes = await fs.readFile(path.join(dir, name));
    auditText(name, bytes.toString('utf8'));
    inventory.push({ file: name, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
  }
  const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'));
  const references = [manifest.background.service_worker, manifest.options_page, manifest.side_panel.default_path,
    ...Object.values(manifest.icons), ...manifest.content_scripts.flatMap(s => [...s.js, ...s.css]),
    ...manifest.web_accessible_resources.flatMap(g => g.resources)];
  for (const name of names.filter(n => n.endsWith('.html'))) {
    const html = await fs.readFile(path.join(dir, name), 'utf8');
    for (const match of html.matchAll(/(?:src|href)=["']([^"']+)["']/g)) references.push(match[1]);
  }
  for (const name of references) if (!allowed.has(name)) throw new Error(`Release audit: missing or external resource ${name}`);
  return inventory;
}

async function releaseExtension() {
  const manifest = JSON.parse(await fs.readFile(path.join(ROOT, 'extension/manifest.json'), 'utf8'));
  const zipPath = path.join(ROOT, `dist/local-tts-web-reader-${manifest.version}.zip`);
  const reportPath = zipPath.replace(/\.zip$/, '.audit.json');
  await fs.rm(zipPath, { force: true });
  await fs.rm(reportPath, { force: true });
  await fs.rm(RELEASE, { recursive: true, force: true });
  const inputs = await buildExtension();
  const allowed = new Set();
  async function write(name, data) {
    if (path.isAbsolute(name) || name.split('/').includes('..')) throw new Error('Invalid release path');
    allowed.add(name);
    await fs.mkdir(path.dirname(path.join(RELEASE, name)), { recursive: true });
    await fs.writeFile(path.join(RELEASE, name), data);
  }
  async function copy(name) {
    const bytes = await fs.readFile(path.join(DEV, name));
    await write(name, name.endsWith('.png') ? stripPngMetadata(bytes) : bytes);
  }
  async function bundle(name, preludes = [], format = 'esm') {
    // Preserve classic-script initialization order before running the ESM entry.
    const prelude = (await Promise.all(preludes.map(p => fs.readFile(path.join(DEV, p), 'utf8')))).join('\n;\n');
    const result = await esbuild.build({
      ...OPTIONS, absWorkingDir: ROOT, entryPoints: [path.join(DEV, name)],
      bundle: true, format, write: false, metafile: true
    });
    if (Object.values(result.metafile.outputs).some(output => output.imports.length)) {
      throw new Error(`Release bundle has unresolved imports: ${name}`);
    }
    Object.keys(result.metafile.inputs).forEach(p => inputs.add(p));
    const before = prelude ? (await esbuild.transform(prelude, OPTIONS)).code : '';
    await write(name, before + '\n' + result.outputFiles[0].text);
  }
  for (const script of manifest.content_scripts) {
    if (script.js.at(-2) !== 'content.js' || script.js.at(-1) !== 'automatic-play.js') throw new Error('Review release content-script initialization order');
    await bundle('content.mjs', script.js.slice(0, -2), 'iife');
    await fs.rename(path.join(RELEASE, 'content.mjs'), path.join(RELEASE, 'content.js'));
    allowed.delete('content.mjs'); allowed.add('content.js');
    await bundle('automatic-play.js', [], 'iife');
    script.js = ['content.js', 'automatic-play.js'];
  }
  await bundle(manifest.background.service_worker);
  for (const name of ['reader.html', 'options.html', 'offscreen.html', 'audio-frame.html']) {
    const html = await fs.readFile(path.join(DEV, name), 'utf8');
    const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*><\/script>/g)];
    if (!scripts.length) throw new Error(`Missing entry script in ${name}`);
    const entry = scripts.at(-1)[1];
    await bundle(entry, scripts.slice(0, -1).map(s => s[1]));
    let index = 0;
    await write(name, html.replace(/<!--[^]*?-->/g, '').replace(/<script\b[^>]*\bsrc="([^"]+)"[^>]*><\/script>/g,
      () => ++index === scripts.length ? `<script type="module" src="${entry}"></script>` : ''));
  }
  for (const name of ['content.css', 'reader.css', 'options.css']) {
    await write(name, (await esbuild.transform(await fs.readFile(path.join(DEV, name), 'utf8'), { ...OPTIONS, loader: 'css' })).code);
  }
  // Minify only after the development build removed the upstream CSP fallback.
  const worker = await fs.readFile(path.join(DEV, 'kokoro-worker.bundle.mjs'), 'utf8');
  await write('kokoro-worker.bundle.mjs', (await esbuild.transform(worker, { ...OPTIONS, format: 'esm' })).code);
  for (const name of ['models/word-aligner.onnx', 'vendor/onnxruntime/ort-wasm-simd-threaded.asyncify.mjs', 'vendor/onnxruntime/ort-wasm-simd-threaded.asyncify.wasm', ...new Set(Object.values(manifest.icons))]) await copy(name);
  await write('manifest.json', JSON.stringify(manifest, null, 2) + '\n');

  // Both unpacked and release builds carry the same legal materials.
  for (const [name, text] of Object.entries(await extensionLegalFiles(inputs))) await write(name, text);
  const inventory = await auditPackage(RELEASE, allowed);
  // Explicit file list, no enclosing folder, no macOS extra metadata.
  let zipBytes;
  try {
    execFileSync('zip', ['-X', '-q', zipPath, ...inventory.map(f => f.file)], { cwd: RELEASE });
    execFileSync('unzip', ['-tqq', zipPath]);
    zipBytes = await fs.readFile(zipPath);
    await fs.writeFile(reportPath, JSON.stringify({ version: manifest.version, bytes: zipBytes.length,
    sha256: crypto.createHash('sha256').update(zipBytes).digest('hex'), files: inventory,
    licensing: { projectLicense: 'GPL-3.0-or-later',
      engineSource: 'Investigation closed for phonemizer 1.2.1. The eSpeak revision is inferred. The full patch set and build settings remain unverified. See SOURCE.txt.' },
    checks: ['runtime allowlist', 'credential patterns', 'developer paths', 'no source maps', 'manifest and HTML references', 'PNG metadata removed', 'ZIP integrity'],
    limitations: ['Pattern scanning is not a guarantee of absence of secrets.', 'Browser installation and playback must be smoke-tested before publication.',
      'Publisher attribution and inferred source references do not establish corresponding-source completeness.'] }, null, 2) + '\n');
  } catch (error) {
    await fs.rm(zipPath, { force: true });
    await fs.rm(reportPath, { force: true });
    throw error;
  }
  console.log(`Release ZIP: ${path.relative(ROOT, zipPath)} (${inventory.length} files, ${(zipBytes.length / 1048576).toFixed(1)} MiB)`);
  console.log(`Audit report: ${path.relative(ROOT, reportPath)}`);
  return { zipPath, reportPath, dir: RELEASE, inventory };
}
module.exports = { releaseExtension, auditPackage, auditText, stripPngMetadata };
if (require.main === module) releaseExtension().catch(error => { console.error(error.message); process.exitCode = 1; });
