const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { extensionLegalFiles } = require('../../scripts/extension-licenses');
const ROOT = path.resolve(__dirname, '../..');
const LEGAL = path.join(ROOT, 'scripts/release-licenses');

test('credits preserve complete upstream runtime notices and component attribution', async () => {
  const files = await extensionLegalFiles([
    'node_modules/phonemizer/dist/phonemizer.js',
    'node_modules/onnxruntime-web/dist/ort.webgpu.min.mjs',
    'node_modules/onnxruntime-common/dist/esm/index.js'
  ]);
  const notices = files['THIRD-PARTY-NOTICES.txt'];
  for (const name of ['onnxruntime-LICENSE.txt', 'onnxruntime-ThirdPartyNotices.txt',
    'espeak-ng-COPYING.txt', 'espeak-ng-ATTRIBUTION.txt', 'unicode-COPYING.txt',
    'emscripten-LICENSE.txt', 'musl-COPYRIGHT.txt', 'llvm-compiler-rt-LICENSE.txt',
    'llvm-libcxx-LICENSE.txt', 'llvm-libcxxabi-LICENSE.txt', 'llvm-libunwind-LICENSE.txt',
    'llvm-libc-LICENSE.txt', 'runtime-source-NOTICES.txt']) {
    assert.ok(notices.includes(await fs.readFile(path.join(LEGAL, name), 'utf8')), name);
    assert.equal(notices.split(`--- ${name} ---`).length - 1, 1, `${name} appears once`);
  }
  for (const author of ['Jonathan Duddington', 'Reece H. Dunn', 'Eitan Isaacson',
    'NV Access Limited', 'Unicode, Inc.', 'Rich Felker', 'Ville Laurikari',
    'Sun Microsystems', 'Doug Lea']) assert.ok(notices.includes(author), author);
  assert.match(notices, /components absent from this browser build/);
  assert.match(files['license.html'], /href="THIRD-PARTY-NOTICES.txt"/);
  assert.match(files['license.html'], /href="SOURCE.txt"/);
  assert.match(files['SOURCE.txt'], /\binferred\b/);
  assert.ok(!notices.includes('=== esbuild'));
  assert.ok(!notices.includes('=== @mozilla/readability'));
});

test('pinned dependency upgrades require a notice review even with an unchanged license', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tts-notice-version-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { packages } = require('../../scripts/release-licenses/manifest.json');
  for (const name of Object.keys(packages)) {
    const pkg = path.join(dir, 'node_modules', name);
    await fs.mkdir(pkg, { recursive: true });
    const { license } = require(path.join(ROOT, 'node_modules', name, 'package.json'));
    await fs.writeFile(path.join(pkg, 'package.json'), JSON.stringify({ name, version: '999.0.0', license }));
    await fs.writeFile(path.join(pkg, 'LICENSE'), 'A license label alone cannot validate embedded notices.');
    await assert.rejects(extensionLegalFiles([path.join(pkg, 'index.js')]),
      error => error.message.includes(`Review third-party notices for ${name} 999.0.0`));
  }
});

test('the installed Readability package must carry its reviewed Arc90 notice', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tts-notice-package-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const pkg = path.join(dir, 'node_modules/@mozilla/readability');
  await fs.mkdir(pkg, { recursive: true });
  await fs.copyFile(path.join(ROOT, 'node_modules/@mozilla/readability/package.json'), path.join(pkg, 'package.json'));
  const inputs = [path.join(pkg, 'Readability.js')];
  const notice = path.join(pkg, 'LICENSE.md');
  await assert.rejects(extensionLegalFiles(inputs), error => error.code === 'ENOENT' && error.path === notice);
  await fs.writeFile(notice, 'Apache-2.0');
  await assert.rejects(extensionLegalFiles(inputs), /notice integrity check failed: LICENSE.md/);
});

test('missing or altered retained notices stop packaging', async t => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'tts-notice-integrity-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const scriptDir = path.join(dir, 'scripts');
  await fs.mkdir(scriptDir);
  await fs.copyFile(path.join(ROOT, 'scripts/extension-licenses.js'), path.join(scriptDir, 'extension-licenses.js'));
  await fs.cp(LEGAL, path.join(scriptDir, 'release-licenses'), { recursive: true });
  const { extensionLegalFiles: isolatedCollector } = require(path.join(scriptDir, 'extension-licenses.js'));
  const notice = path.join(scriptDir, 'release-licenses/onnxruntime-LICENSE.txt');
  const inputs = [path.join(ROOT, 'node_modules/onnxruntime-common/dist/esm/index.js')];
  await fs.appendFile(notice, '\nAccidental local edit\n');
  await assert.rejects(isolatedCollector(inputs), /notice integrity check failed: onnxruntime-LICENSE.txt/);
  await fs.unlink(notice);
  await assert.rejects(isolatedCollector(inputs), error => error.code === 'ENOENT' && error.path === notice);
});
