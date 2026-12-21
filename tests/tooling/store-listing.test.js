const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { plugins } = require('../../extension/site-plugins');
const manifest = require('../../extension/manifest.json');

const description = fs.readFileSync(path.join(__dirname, '../../assets/chrome-web-store/description.txt'), 'utf8').trim();

test('store description links to the full site list and names at most five supported services', () => {
  // The spam FAQ allows a link to a longer list. Count distinct integration
  // names in the prose, including both names in a label such as 'Grok on X'.
  const prose = ' ' + description.replace(/https?:\/\/\S+/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ';
  const names = new Set(plugins.flatMap(plugin => plugin.label.split(' on ')));
  const mentioned = [...names].filter(name => prose.includes(` ${name.toLowerCase()} `));
  assert.ok(mentioned.length <= 5, `Link to Supported sites instead of listing ${mentioned.length} services: ${mentioned.join(', ')}`);
  assert.ok(description.includes(`/tree/v${manifest.version}#supported-sites`), 'Check the versioned Supported sites link');
});
