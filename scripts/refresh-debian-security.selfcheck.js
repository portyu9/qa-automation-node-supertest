'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { parseInventory, parseCandidates, createPlan, verifyInventory, validateDockerContract, runRefresh } = require('./refresh-debian-security');

const before = new Map([['libc6:amd64', '2.41-12+deb13u5'], ['passwd', '1:4.17.4-2']]);
const candidates = new Map([['libc6:amd64', '2.41-12+deb13u6'], ['passwd', '1:4.17.5-0+deb13u1']]);
const inventory = (map) => [...map].map(([name, version]) => name + '\t' + version + '\tinstalled').join('\n') + '\n';
const policy = (map) => [...map].map(([name, version]) => name.split(':')[0] + ':\n  Installed: ' + before.get(name) + '\n  Candidate: ' + version + '\n  Version table:\n').join('');
const newer = (a, b) => {
  try { execFileSync('dpkg', ['--compare-versions', a, 'gt', b]); return true; }
  catch (error) { if (error.status === 1) return false; throw error; }
};
const plan = createPlan(before, candidates, newer);
const docker = 'USER root\nCOPY scripts/refresh-debian-security.js /tmp/refresh-debian-security.js\nRUN node /tmp/refresh-debian-security.js \\\n    && rm -f /tmp/refresh-debian-security.js \\\n    && rm -rf /var/lib/apt/lists/* /tmp/qa-debian-security\nRUN npm install --global --ignore-scripts npm@11.21.0\n';

function fixture(options = {}) {
  const calls = [];
  const writes = new Map();
  let reads = 0;
  const invoke = () => runRefresh({
    read: () => options.release || 'ID=debian\nVERSION_CODENAME=trixie\n',
    mkdir: () => {}, write: (path, content) => writes.set(path, content),
    run: (command, args) => {
      calls.push({ command, args });
      if (command === 'dpkg-query') return inventory(reads++ ? (options.after || candidates) : before);
      if (command === 'apt-cache') return options.policy || policy(candidates);
      if (command === 'dpkg') {
        if (options.compareError) throw Object.assign(new Error('dpkg error'), { status: 2 });
        if (!newer(args[1], args[3])) throw Object.assign(new Error('not newer'), { status: 1 });
        return '';
      }
      if (args.includes('update') && options.updateError) throw new Error('unauthenticated repository');
      if (args.includes('--simulate')) return options.simulation === undefined
        ? 'Inst libc6 [2.41-12+deb13u5] (2.41-12+deb13u6 Debian-Security [amd64])\nInst passwd [1:4.17.4-2] (1:4.17.5-0+deb13u1 Debian-Security [amd64])\n'
        : options.simulation;
      return '';
    },
  });
  return { calls, writes, invoke };
}

test('parses installed multiarch packages and native APT aliases', () => {
  assert.deepEqual(parseInventory(inventory(before)), before);
  assert.deepEqual(parseCandidates(policy(candidates), before), candidates);
});
test('rejects malformed, duplicate and empty inventories', () => {
  for (const value of ['', 'libc6\t1\tinstalled\textra', 'bad;command\t1\tinstalled', inventory(before) + inventory(before)]) {
    assert.throws(() => parseInventory(value));
  }
});
test('rejects absent, incomplete, duplicate and unsafe candidates', () => {
  for (const value of ['', policy(candidates).replace('Candidate: 2.41-12+deb13u6', 'Candidate: (none)'), policy(candidates) + policy(candidates), policy(candidates).replace('Candidate: 2.41-12+deb13u6', 'Candidate: 2;cmd')]) {
    assert.throws(() => parseCandidates(value, before));
  }
});
test('honors Debian epochs and never downgrades newer base packages', () => {
  const current = new Map([['pkg-a', '1:1.0-1'], ['pkg-b', '2.0-1'], ['pkg-c', '1.0-1']]);
  const available = new Map([['pkg-a', '2.0-1'], ['pkg-b', '2.0-1'], ['pkg-c', '1.0-1+deb13u1']]);
  assert.deepEqual(createPlan(current, available, newer).map((x) => x.name), ['pkg-c']);
});
test('rejects target injection before APT invocation', () => {
  assert.throws(() => createPlan(before, new Map([['libc6:amd64', '2;touch /tmp/x']]), newer));
});
test('detects missing, additional and incorrectly installed packages', () => {
  verifyInventory(before, candidates, plan);
  for (const after of [new Map(), new Map([...candidates, ['injected', '1.0']]), before]) {
    assert.throws(() => verifyInventory(before, after, plan));
  }
});
test('executes exact authenticated installed-package update and records verified inventory', () => {
  const f = fixture(); assert.deepEqual(f.invoke(), plan);
  const update = f.calls.find((x) => x.args.includes('update'));
  assert.ok(update.args.includes('Dir::Etc::sourceparts=-'));
  assert.ok(update.args.includes('Dir::State::lists=/tmp/qa-debian-security/lists'));
  assert.ok(update.args.includes('Acquire::AllowInsecureRepositories=false'));
  assert.ok(update.args.includes('APT::Get::AllowUnauthenticated=false'));
  assert.ok(update.args.includes('APT::Update::Error-Mode=any'));
  const install = f.calls.find((x) => x.args.includes('install') && !x.args.includes('--simulate'));
  for (const flag of ['--only-upgrade', '--no-remove', '--no-install-recommends']) assert.ok(install.args.includes(flag));
  for (const p of plan) assert.ok(install.args.includes(p.name + '=' + p.candidate));
  const evidence = JSON.parse(f.writes.get('/usr/local/share/qa-security/debian-refresh.json'));
  assert.equal(evidence.verified, true); assert.deepEqual(evidence.after, Object.fromEntries(candidates));
  const sources = f.writes.get('/tmp/qa-debian-security/sources.list');
  assert.equal((sources.match(/signed-by=/g) || []).length, 3);
  assert.match(sources, /trixie-security main/);
});
test('rejects unknown distributions and unsafe suite names', () => {
  for (const release of ['ID=ubuntu\nVERSION_CODENAME=noble', 'ID=debian\nVERSION_CODENAME=trixie;evil', 'ID=debian']) {
    const f = fixture({ release }); assert.throws(f.invoke); assert.equal(f.calls.length, 0);
  }
});
test('authentication and version-comparison errors are not treated as success', () => {
  for (const options of [{ updateError: true }, { compareError: true }]) assert.throws(fixture(options).invoke);
});
test('rejects solver additions, removals, omissions, duplicates and version drift before installation', () => {
  for (const simulation of [
    'Remv passwd [1:4.17.4-2]\n', '',
    'Inst injected (1.0 Debian [amd64])\n',
    'Inst libc6 [2.41-12+deb13u5] (9.0 Debian [amd64])\n',
    'Inst libc6 [2.41-12+deb13u5] (2.41-12+deb13u6 Debian [amd64])\n'.repeat(2),
  ]) {
    const f = fixture({ simulation }); assert.throws(f.invoke);
    assert.equal(f.calls.filter((x) => x.args.includes('install') && !x.args.includes('--simulate')).length, 0);
  }
});
test('does not attest success when post-install inventory differs', () => {
  const f = fixture({ after: before }); assert.throws(f.invoke);
  assert.equal(JSON.parse(f.writes.get('/usr/local/share/qa-security/debian-refresh.json')).verified, false);
});
test('Docker contract rejects bypass, missing updater and retained metadata', () => {
  assert.deepEqual(validateDockerContract(docker), []);
  for (const source of [docker.replace('RUN node', 'RUN echo'), docker.replace('&& rm -rf', '&& echo'), docker + '\nRUN apt-get upgrade -y\n', docker + '\nRUN apt-get install libc6\n', docker + '\n# --allow-downgrades\n']) {
    assert.ok(validateDockerContract(source).length > 0);
  }
});
