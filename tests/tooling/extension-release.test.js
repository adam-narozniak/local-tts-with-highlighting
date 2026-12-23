const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { parseHTML } = require('linkedom');
const { releaseExtension, auditText, auditPackage, stripPngMetadata } = require('../../scripts/release-extension');

test('release icons discard embedded metadata without changing compressed pixels', async () => {
  const source = await fs.readFile(path.join(__dirname, '../../extension/icons/icon-128.png'));
  function chunks(bytes) {
    const result = [];
    for (let offset = 8; offset < bytes.length;) {
      const length = bytes.readUInt32BE(offset);
      result.push({ type: bytes.toString('ascii', offset + 4, offset + 8), data: bytes.subarray(offset + 8, offset + 8 + length) });
      offset += length + 12;
    }
    return result;
  }
  // A real tEXt chunk keeps this regression meaningful even when source icons
  // have already had their metadata removed.
  const metadata = Buffer.from('0000002374455874436f6d6d656e7400707269766174652067656e65726174696f6e206d657461646174615361f587', 'hex');
  const withMetadata = Buffer.concat([source.subarray(0, 33), metadata, source.subarray(33)]);
  assert.ok(chunks(withMetadata).some(c => c.type === 'tEXt'));
  const clean = chunks(stripPngMetadata(withMetadata));
  assert.ok(!clean.some(c => ['eXIf', 'iTXt', 'tEXt', 'zTXt', 'tIME'].includes(c.type)));
  assert.deepEqual(clean.filter(c => c.type === 'IDAT'), chunks(source).filter(c => c.type === 'IDAT'));
  assert.throws(() => stripPngMetadata(source.subarray(0, 40)), /Truncated|Invalid|Missing/);
});

test('release audit rejects sensitive data without echoing its value', () => {
  const values = ['/Users/private-person/Projects/test', '/home/private-person/source',
    '-----BEGIN PRIVATE KEY-----', 'ghp_' + 'a'.repeat(36), 'apiKey: "' + 'x'.repeat(24) + '"',
    '//# sourceMappingURL=app.js.map'];
  for (const value of values) {
    assert.throws(() => auditText('bundle.js', value), error => error.message.includes('bundle.js') && !error.message.includes(value));
  }
  assert.doesNotThrow(() => auditText('runtime.js', '/home/web_user https://huggingface.co/public/model'));
});

test('release audit rejects extra files and symbolic links', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tts-release-audit-'));
  try {
    await fs.writeFile(path.join(dir, '.env'), 'canary');
    await assert.rejects(auditPackage(dir, new Set()), /allowlist/);
    await fs.rm(path.join(dir, '.env'));
    await fs.symlink('/tmp', path.join(dir, 'linked'));
    await assert.rejects(auditPackage(dir, new Set()), /symlink/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('release ZIP contains only runtime files and bundled background still serves messages', async t => {
  const result = await releaseExtension();
  const dist = path.resolve(__dirname, '../../dist');
  const { name } = require('../../package.json');
  const { version } = require('../../extension/manifest.json');
  assert.equal(result.dir, path.join(dist, 'release', name));
  assert.equal(result.zipPath, path.join(dist, `${name}-${version}.zip`));
  assert.equal(result.reportPath, path.join(dist, `${name}-${version}.audit.json`));
  const entries = execFileSync('unzip', ['-Z1', result.zipPath], { encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(entries, result.inventory.map(f => f.file));
  assert.ok(entries.includes('manifest.json'));
  const aligner = 'models/word-aligner.onnx';
  assert.deepEqual(entries.filter(name => name.endsWith('.onnx')), [aligner]);
  assert.deepEqual(execFileSync('unzip', ['-p', result.zipPath, aligner]),
    await fs.readFile(path.join(__dirname, '../../extension', aligner)));
  assert.ok(entries.includes('THIRD-PARTY-NOTICES.txt'));
  for (const name of ['LICENSE.txt', 'COPYRIGHT.txt', 'SOURCE.txt', 'license.html']) assert.ok(entries.includes(name));
  assert.equal(await fs.readFile(path.join(result.dir, 'LICENSE.txt'), 'utf8'), await fs.readFile(path.join(__dirname, '../../LICENSE'), 'utf8'));
  assert.deepEqual(execFileSync('unzip', ['-p', result.zipPath, 'COPYRIGHT.txt']),
    await fs.readFile(path.join(__dirname, '../../COPYRIGHT.txt')));
  const legalPage = await fs.readFile(path.join(result.dir, 'license.html'), 'utf8');
  const development = path.join(dist, name);
  assert.equal(legalPage, await fs.readFile(path.join(development, 'license.html'), 'utf8'));
  assert.ok(legalPage.includes('Adam Narożniak'));
  assert.ok(legalPage.includes('GPL-3.0-or-later'));
  assert.ok(legalPage.includes(aligner));
  assert.ok(!legalPage.includes('{{COPYRIGHT_NOTICE}}'));
  const notices = await fs.readFile(path.join(result.dir, 'THIRD-PARTY-NOTICES.txt'), 'utf8');
  assert.equal(execFileSync('unzip', ['-p', result.zipPath, 'THIRD-PARTY-NOTICES.txt'], { encoding: 'utf8' }), notices);
  assert.equal(notices, await fs.readFile(path.join(development, 'THIRD-PARTY-NOTICES.txt'), 'utf8'));
  const alignerNotice = notices.split('=== Local TTS word aligner (V2-A) ===')[1];
  assert.ok(alignerNotice?.includes(aligner) && alignerNotice.includes('COPYRIGHT.txt'));
  const readability = require('../../scripts/release-licenses/manifest.json').packages['@mozilla/readability'];
  assert.ok(notices.includes(`=== @mozilla/readability ${readability.version} (package declaration: Apache-2.0) ===`));
  assert.ok(notices.includes(readability.source));
  const arc90 = await fs.readFile(path.join(__dirname, '../../node_modules/@mozilla/readability/LICENSE.md'), 'utf8');
  assert.equal(notices.split(arc90).length - 1, 1, 'include the original Arc90 notice once across all Readability inputs');
  const report = JSON.parse(await fs.readFile(result.reportPath, 'utf8'));
  assert.equal(report.licensing.projectLicense, 'GPL-3.0-or-later');
  assert.match(report.licensing.engineSource, /inferred/);
  assert.deepEqual(execFileSync('unzip', ['-p', result.zipPath, 'SOURCE.txt']),
    await fs.readFile(path.join(__dirname, '../../scripts/release-licenses/SOURCE.txt')));
  assert.ok(!entries.some(n => /README|\.map$|\.env|generation|source\/|shared\/|core\/|site-plugins\/|content\.mjs/.test(n)));
  const manifest = JSON.parse(await fs.readFile(path.join(result.dir, 'manifest.json'), 'utf8'));
  await t.test('the toolbar, reader, settings and notices use the manifest name', async () => {
    assert.equal(manifest.action.default_title, manifest.name);
    for (const [file, heading] of [['options.html', 'h1'], ['reader.html', '.eyebrow'], ['license.html']]) {
      const { document } = parseHTML(await fs.readFile(path.join(result.dir, file), 'utf8'));
      assert.ok(document.title.includes(manifest.name), file);
      if (heading) assert.equal(document.querySelector(heading).textContent, manifest.name, file);
    }
    for (const file of ['COPYRIGHT.txt', 'SOURCE.txt']) {
      const notice = await fs.readFile(path.join(result.dir, file), 'utf8');
      assert.ok(notice.startsWith(manifest.name), file);
    }
  });
  assert.deepEqual(manifest.content_scripts[0].js, ['content.js', 'automatic-play.js']);
  assert.deepEqual(manifest.web_accessible_resources.flatMap(group => group.resources), ['audio-frame.html']);
  assert.equal(manifest.cross_origin_embedder_policy.value, 'require-corp');
  for (const name of entries.filter(n => /\.(?:mjs|js)$/.test(n))) execFileSync(process.execPath, ['--input-type=module', '--check'], { input: await fs.readFile(path.join(result.dir, name)), stdio: ['pipe', 'pipe', 'pipe'] });
  let listener, installed, clicked;
  const menus = [];
  const warnings = [];
  let savedOptions = { serverUrl: 'http://legacy.invalid:5173', voiceId: 'af_heart', speed: 1.25, optionsVersion: 1, wordHighlightLagMs: 100 };
  const context = vm.createContext({ chrome: {
    runtime: {
      getManifest: () => manifest,
      onInstalled: { addListener(fn) { installed = fn; } },
      onMessage: { addListener(fn) { listener = fn; } }
    },
    contextMenus: {
      create(menu) { menus.push(structuredClone(menu)); },
      onClicked: { addListener(fn) { clicked = fn; } }
    },
    storage: { onChanged: { addListener() {} }, sync: {
      async get() { return { options: savedOptions }; },
      async set(value) { savedOptions = value.options; }
    } }
  }, URL, console: { ...console, warn: (...args) => warnings.push(args.join(' ')) } });
  const background = await fs.readFile(path.join(result.dir, 'background.js'), 'utf8');
  vm.runInContext((await require('esbuild').transform(background, { format: 'iife' })).code, context);

  await t.test('Both reading commands load the packaged reader once in the clicked document only', async () => {
    for (const permission of ['contextMenus', 'activeTab', 'scripting']) assert.ok(manifest.permissions.includes(permission));
    assert.deepEqual(manifest.host_permissions, ['https://huggingface.co/*', 'https://*.huggingface.co/*', 'https://*.hf.co/*']);
    const { plugins } = require('../../extension/site-plugins');
    const sitePatterns = [...new Set(plugins.flatMap(plugin => plugin.hosts || []))].map(host => 'https://' + host + '/*');
    const expected = ['https://chatgpt.com/*', 'https://chat.openai.com/*', 'https://github.com/*/*', ...sitePatterns].sort();
    assert.deepEqual(manifest.content_scripts.flatMap(s => s.matches).sort(), expected);
    assert.deepEqual(require('../../extension/manifest.json').content_scripts.flatMap(s => s.matches).sort(), expected);
    installed();
    assert.deepEqual(menus.map(({ title, contexts }) => [title, contexts]), [
      ['Read selection', ['selection']], ['Read this page', ['page']]
    ]);
    for (const menu of menus) assert.deepEqual(menu.documentUrlPatterns, manifest.web_accessible_resources[0].matches);
    const [readSelection, readPage] = menus;

    let snapshot = {};
    const url = 'https://example.org/article';
    const selection = { rangeCount: 0, getRangeAt: () => ({ cloneRange: () => snapshot }) };
    const frame = vm.createContext({ location: { href: url }, document: { contentType: 'text/html', getSelection: () => selection } });
    const probes = [], expectedProbes = [], injections = [];
    context.chrome.scripting = {
      async executeScript({ target, func, args, files }) {
        if (files) {
          injections.push({ target, js: files });
          return [];
        }
        probes.push(structuredClone(target));
        if (target.frameIds[0] === 8) throw new Error('Denied access to private canary');
        // Chrome serializes the function into an isolated world without worker bindings.
        const probe = vm.runInContext(`(${func})`, frame);
        return [{ documentId: 'original', result: probe(...structuredClone(args)) }];
      },
      async insertCSS({ target, files }) { injections.push({ target, css: files }); }
    };
    async function read(menu, frameId) {
      const pageUrl = frameId ? 'https://example.org/parent' : url;
      expectedProbes.push({ tabId: 12, frameIds: [frameId ?? 0] });
      clicked({ menuItemId: menu.id, frameId, frameUrl: frameId ? url : undefined, pageUrl, selectionText: 'private canary' }, { id: 12 });
      await new Promise(resolve => setImmediate(resolve));
    }

    await read(readSelection, 7);
    frame.location.href = 'https://example.org/next';
    await read(readPage);
    frame.location.href = url;
    frame.document.contentType = 'application/pdf';
    await read(readPage);
    assert.deepEqual(injections, []);
    frame.document.contentType = 'text/html';
    await read(readPage);
    assert.deepEqual(structuredClone(frame.LocalTtsPendingRequest), { kind: 'page', url });
    const [reader] = manifest.content_scripts;
    const target = { tabId: 12, documentIds: ['original'] };
    const load = [{ target, css: reader.css }, { target, js: ['content.js'] }];
    assert.deepEqual(structuredClone(injections), load);

    // Two commands during a cold load should dispatch only the newer request.
    delete frame.LocalTtsPendingRequest;
    injections.length = 0;
    selection.rangeCount = 1;
    await Promise.all([read(readPage, 7), read(readSelection, 7)]);
    assert.equal(frame.LocalTtsPendingRequest.range, snapshot);
    assert.equal(frame.LocalTtsPendingRequest.kind, 'selection');
    assert.deepEqual(structuredClone(injections), load);

    snapshot = { startOffset: 42 };
    const reads = [];
    frame.LocalTtsReadRequest = request => reads.push(request);
    await read(readSelection, 7);
    await read(readPage, 7);
    await read(readSelection, 8);
    assert.equal(reads[0].range, snapshot);
    assert.deepEqual(structuredClone(reads), [{ kind: 'selection', range: snapshot, url }, { kind: 'page', url }]);
    assert.equal(injections.length, 2);
    assert.deepEqual(probes, expectedProbes);
    assert.doesNotMatch(warnings.join(' '), /private canary/);
  });

  const request = message => new Promise(resolve => listener(message, {}, resolve));
  const options = await request({ type: 'getOptions' });
  assert.equal(options.ok, true);
  assert.equal(options.options.developerMode, false);
  assert.equal(options.options.codeBehavior, 'skip');
  assert.equal('serverUrl' in options.options, false);
  assert.equal(options.options.voiceId, 'af_heart');
  assert.equal(options.options.speed, 1.25);
  assert.equal(options.options.wordHighlightLagMs, 100);
  const updated = await request({ type: 'saveOptions', options: { ...options.options, serverUrl: 'http://legacy.invalid:5173', speed: 1.5 } });
  assert.equal(updated.ok, true);
  assert.equal('serverUrl' in savedOptions, false);
  assert.equal(updated.options.speed, 1.5);
  assert.equal(updated.options.voiceId, 'af_heart');
  assert.equal(updated.options.wordHighlightLagMs, 100);
  const saves = await Promise.all([
    request({ type: 'saveOptions', options: { speed: 1.75 } }),
    request({ type: 'saveOptions', options: { preemptiveGeneration: false } })
  ]);
  assert.ok(saves.every(save => save.ok));
  assert.equal(savedOptions.speed, 1.75);
  assert.equal(savedOptions.preemptiveGeneration, false);
  assert.equal(savedOptions.wordHighlightLagMs, 100);

  const invalidShortcut = await request({ type: 'saveOptions', options: { shortcutSlow: savedOptions.shortcutFast } });
  assert.equal(invalidShortcut.ok, false);
  assert.match(invalidShortcut.error, /assigned to multiple actions/);
  assert.ok((await request({ type: 'saveOptions', options: { autoFollow: false } })).ok);
  assert.equal(savedOptions.autoFollow, false);
  const models = await request({ type: 'models' });
  assert.equal(models.ok, true);
  assert.equal(models.catalog.models[0].id, 'kokoro-browser');
  assert.ok(models.catalog.models[0].voices.length > 0);
  const diagnostics = await request({ type: 'clientDiagnostic', payload: { text: 'private canary' } });
  assert.equal(diagnostics.diagnostic.stored, false);

  // Classic globals must initialize before the content entry; compilation alone
  // cannot detect an ESM/import ordering regression in this combination.
  const content = await fs.readFile(path.join(result.dir, 'content.js'), 'utf8');
  const { document, window } = parseHTML('<html><head></head><body></body></html>');
  const browserWindow = new Proxy(window, { get(target, key) {
    if (['setTimeout', 'setInterval', 'requestAnimationFrame'].includes(key)) return () => 1;
    if (['clearTimeout', 'clearInterval', 'cancelAnimationFrame'].includes(key)) return () => {};
    return Reflect.get(target, key);
  } });
  const errors = [];
  let ruleReads = 0;
  const sandbox = vm.createContext({ document, window: browserWindow, location: new URL('https://github.com/example/project'),
    URL, AbortController, queueMicrotask, console: { ...console, error: (...args) => errors.push(args.join(' ')) }, performance,
    crypto: require('node:crypto').webcrypto, MutationObserver: window.MutationObserver,
    requestAnimationFrame: () => 1, cancelAnimationFrame() {}, setTimeout: () => 1, clearTimeout() {},
    chrome: { runtime: { id: 'test', getURL: p => 'chrome-extension://test/' + p, onMessage: { addListener() {} },
      sendMessage(message, callback) { const response = { ok: true, options: {}, catalog: { models: [] } }; if (callback) callback(response); return Promise.resolve(response); } },
      storage: { local: { async get() { ruleReads++; return {}; }, onChanged: { addListener() {} } },
        onChanged: { addListener() {} } } } });
  vm.runInContext(content, sandbox);
  const reader = sandbox.LocalTtsReadRequest;
  assert.equal(ruleReads, 0);
  // A context-menu read can load the shared reader before document_idle.
  for (const script of manifest.content_scripts[0].js) {
    vm.runInContext(await fs.readFile(path.join(result.dir, script), 'utf8'), sandbox);
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ruleReads, 1);
  assert.equal(sandbox.LocalTtsReadRequest, reader);
  assert.ok(sandbox.LocalTtsReaderCore);
  assert.ok(sandbox.LocalTtsSitePlugins);
  assert.deepEqual(Array.from(sandbox.LocalTtsSitePlugins.plugins, plugin => plugin.id),
    require('../../extension/site-plugins').plugins.map(plugin => plugin.id));
  assert.equal(typeof sandbox.LocalTtsSelection.extractSelectionSegments, 'function');
  assert.equal(typeof sandbox.LocalTtsReadRequest, 'function');
  assert.deepEqual(errors, []);
});

test('extension manifest, package metadata and pyproject versions stay aligned', async () => {
  const root = path.resolve(__dirname, '../..');
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'extension/manifest.json'), 'utf8'));
  const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(await fs.readFile(path.join(root, 'package-lock.json'), 'utf8'));
  const pyproject = await fs.readFile(path.join(root, 'pyproject.toml'), 'utf8');
  const pyMatch = pyproject.match(/^version\s*=\s*"([^"]+)"/m);
  assert.ok(pyMatch, 'pyproject.toml must declare a project version');
  assert.equal(pkg.version, manifest.version);
  assert.equal(lock.version, manifest.version);
  assert.equal(lock.packages[''].version, manifest.version);
  assert.equal(pyMatch[1], manifest.version);
});
