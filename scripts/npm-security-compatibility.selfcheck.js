'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const glob = require('glob');
const minimatch = require('minimatch');
const semver = require('semver');
const TestExclude = require('test-exclude');
const lock = require('../package-lock.json');

test('every transitive glob/minimatch/semver copy respects its qualified security floor', () => {
  const seen = new Set();
  for (const [location, entry] of Object.entries(lock.packages)) {
    let range;
    if (location.endsWith('node_modules/glob')) { range = '>=15.0.21 <16'; seen.add('glob'); }
    if (location.endsWith('node_modules/minimatch')) { range = '>=11.0.33 <12'; seen.add('minimatch'); }
    if (location.endsWith('node_modules/semver')) {
      range = semver.major(entry.version) === 6 ? '>=6.3.2 <7' : '>=7.8.6 <8';
      seen.add('semver');
    }
    if (range) assert.ok(semver.satisfies(entry.version, range), location + ' violates ' + range);
  }
  assert.deepEqual([...seen].sort(), ['glob', 'minimatch', 'semver']);
});

test('minimatch escaping retains exact literal matching', () => {
  // The published API intentionally retains brace expansions unless
  // magicalBraces is explicit. Verify literal mode and both escape styles.
  for (const windowsPathsNoEscape of [false, true]) {
    const options = { magicalBraces: true, windowsPathsNoEscape };
    for (const value of ['a{b,c}[1]*(x)?.js', 'normal-file.js', 'literal[abc].js', '!literal.js', '#literal.js']) {
      const pattern = minimatch.escape(value, options);
      assert.equal(minimatch.minimatch(value, pattern, options), true, JSON.stringify({ value, pattern, options }));
      assert.equal(minimatch.minimatch('unexpected-' + value, pattern, options), false);
    }
  }
});

test('glob and Istanbul retain synchronous/asynchronous coverage exclusions in braced directories', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-{literal}-'));
  try {
    fs.mkdirSync(path.join(root, 'public'));
    fs.mkdirSync(path.join(root, 'private'));
    fs.writeFileSync(path.join(root, 'public', 'ok.js'), 'module.exports = 1;\n');
    fs.writeFileSync(path.join(root, 'private', 'secret.js'), 'module.exports = 2;\n');
    const options = { cwd: root, ignore: [path.join(root, 'private', '**')], nodir: true };
    assert.deepEqual(glob.globSync('**/*.js', options), ['public/ok.js']);
    assert.deepEqual(await glob.glob('**/*.js', options), ['public/ok.js']);
    const exclude = new TestExclude({ cwd: root, include: ['**/*.js'], exclude: ['private/**'], extension: ['.js'] });
    assert.equal(exclude.shouldInstrument(path.join(root, 'public', 'ok.js')), true);
    assert.equal(exclude.shouldInstrument(path.join(root, 'private', 'secret.js')), false);
    assert.deepEqual(exclude.globSync(), ['public/ok.js']);
    assert.deepEqual(await exclude.glob(), ['public/ok.js']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('both semver major lines retain range parsing required by Babel and Jest', () => {
  const versions = new Set();
  for (const [location, entry] of Object.entries(lock.packages)) {
    if (!location.endsWith('node_modules/semver')) continue;
    const api = require(path.resolve(location));
    assert.equal(api.satisfies('24.24.0', '>=22 <23 || >=24 <25'), true);
    assert.equal(api.satisfies('23.0.0', '>=22 <23 || >=24 <25'), false);
    assert.equal(api.validRange('not-a-version'), null);
    versions.add(api.major(entry.version));
  }
  assert.deepEqual([...versions].sort(), [6, 7]);
});
