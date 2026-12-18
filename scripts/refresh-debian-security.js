'use strict';

const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

const PACKAGE = /^[a-z0-9][a-z0-9+.-]*(?::[a-z0-9][a-z0-9-]*)?$/;
const VERSION = /^[0-9][A-Za-z0-9.+:~\-]*$/;
const fail = (message) => { throw new Error(message); };

function parseInventory(text) {
  const packages = new Map();
  for (const line of text.trim().split('\n')) {
    const [name, version, status, ...extra] = line.split('\t');
    if (extra.length || !PACKAGE.test(name || '') || !VERSION.test(version || '') || !status) {
      fail('Malformed Debian package inventory');
    }
    if (status !== 'installed') continue;
    if (packages.has(name)) fail('Duplicate installed package: ' + name);
    packages.set(name, version);
  }
  if (!packages.size) fail('Empty installed Debian inventory');
  return packages;
}

function parseCandidates(text, inventory) {
  const candidates = new Map();
  let current = null;
  for (const line of text.split('\n')) {
    const heading = /^(\S+):$/.exec(line);
    if (heading) {
      current = heading[1];
      // apt-cache omits the native architecture suffix in some releases.
      if (!inventory.has(current)) {
        const matches = [...inventory.keys()].filter((name) => name.split(':')[0] === current);
        if (matches.length !== 1) fail('Unknown or ambiguous APT package: ' + current);
        current = matches[0];
      }
    }
    const candidate = /^\s+Candidate:\s+(\S+)\s*$/.exec(line);
    if (candidate) {
      if (!current || !VERSION.test(candidate[1]) || candidates.has(current)) {
        fail('Missing, malformed or duplicate authenticated candidate');
      }
      candidates.set(current, candidate[1]);
    }
  }
  if (candidates.size !== inventory.size || [...inventory.keys()].some((name) => !candidates.has(name))) {
    fail('APT candidates do not cover the installed inventory');
  }
  return candidates;
}

function createPlan(inventory, candidates, newer) {
  return [...inventory].flatMap(([name, installed]) => {
    const candidate = candidates.get(name);
    if (!PACKAGE.test(name) || !VERSION.test(installed) || !VERSION.test(candidate || '')) {
      fail('Unsafe package/version in update plan');
    }
    return newer(candidate, installed) ? [{ name, installed, candidate }] : [];
  });
}

function verifyInventory(before, after, plan) {
  if (after.size !== before.size || [...before.keys()].some((name) => !after.has(name))) {
    fail('Debian refresh added or removed packages');
  }
  const targets = new Map(plan.map((item) => [item.name, item.candidate]));
  for (const [name, installed] of before) {
    if (after.get(name) !== (targets.get(name) || installed)) {
      fail('Installed version differs from the exact approved plan: ' + name);
    }
  }
}

function validateDockerContract(source) {
  const violations = [];
  const copy = source.indexOf('COPY scripts/refresh-debian-security.js /tmp/refresh-debian-security.js');
  const run = source.indexOf('RUN node /tmp/refresh-debian-security.js');
  const install = source.indexOf('RUN npm install');
  if (copy < 0 || run <= copy || install <= run) violations.push('authenticated Debian refresh must precede npm installation');
  if (!source.includes('&& rm -f /tmp/refresh-debian-security.js')) violations.push('temporary updater must be removed');
  if (!source.includes('&& rm -rf /var/lib/apt/lists/* /tmp/qa-debian-security')) violations.push('APT metadata must be removed');
  if (/\bapt(?:-get)?\s+(?:install|update|upgrade|dist-upgrade|full-upgrade)\b/.test(source)) {
    violations.push('Dockerfile must not bypass the exact-plan Debian updater');
  }
  if (source.includes('--allow-downgrades') || source.includes('--allow-unauthenticated')) violations.push('unsafe APT override');
  return violations;
}

function runRefresh({ run, read, write, mkdir }) {
  const release = Object.fromEntries(read('/etc/os-release').split('\n').filter((line) => line.includes('='))
    .map((line) => { const at = line.indexOf('='); return [line.slice(0, at), line.slice(at + 1).replace(/^"|"$/g, '')]; }));
  if (release.ID !== 'debian' || !/^[a-z][a-z0-9]+$/.test(release.VERSION_CODENAME || '')) {
    fail('Only an identified Debian release is supported');
  }
  const suite = release.VERSION_CODENAME;
  const root = '/tmp/qa-debian-security';
  const evidence = '/usr/local/share/qa-security';
  mkdir(root);
  mkdir(root + '/lists/partial');
  mkdir(evidence);
  // Use only the base image's Debian release and its security/point updates.
  // APT authenticates Release metadata with the image's Debian archive keyring.
  write(root + '/sources.list', [
    'deb [signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] http://deb.debian.org/debian ' + suite + ' main',
    'deb [signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] http://deb.debian.org/debian ' + suite + '-updates main',
    'deb [signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] http://deb.debian.org/debian-security ' + suite + '-security main',
    '',
  ].join('\n'));
  const aptOptions = ['-o', 'Dir::Etc::sourcelist=' + root + '/sources.list', '-o', 'Dir::Etc::sourceparts=-',
    '-o', 'Dir::State::lists=' + root + '/lists',
    '-o', 'Acquire::AllowInsecureRepositories=false', '-o', 'APT::Get::AllowUnauthenticated=false',
    '-o', 'APT::Update::Error-Mode=any'];
  run('apt-get', [...aptOptions, 'update']);
  const inventoryArgs = ['-W', '-f=${binary:Package}\t${Version}\t${db:Status-Status}\n'];
  const before = parseInventory(run('dpkg-query', inventoryArgs));
  const candidates = parseCandidates(run('apt-cache', [...aptOptions, 'policy', ...before.keys()]), before);
  const newer = (candidate, installed) => {
    try { run('dpkg', ['--compare-versions', candidate, 'gt', installed]); return true; }
    catch (error) { if (error.status === 1) return false; throw error; }
  };
  const plan = createPlan(before, candidates, newer);
  const report = { schemaVersion: 1, release: suite, plan, before: Object.fromEntries(before), verified: false };
  const reportPath = evidence + '/debian-refresh.json';
  write(reportPath, JSON.stringify(report, null, 2) + '\n');
  if (plan.length) {
    // Exact candidates only; no floating upgrade, no new packages, no removals.
    const install = [...aptOptions, 'install', '-y', '--no-install-recommends', '--only-upgrade', '--no-remove',
      ...plan.map(({ name, candidate }) => name + '=' + candidate)];
    const simulation = run('apt-get', ['--simulate', ...install]);
    const simulated = new Set();
    for (const line of simulation.split('\n')) {
      if (/^Remv\s/.test(line)) fail('APT simulation attempted package removal');
      if (!/^Inst\s/.test(line)) continue;
      const match = /^Inst\s+(\S+)\s+\[[^\]]+\]\s+\((\S+)\s/.exec(line);
      const matches = match ? plan.filter((entry) => entry.name === match[1] || entry.name.split(':')[0] === match[1]) : [];
      const item = matches.length === 1 ? matches[0] : null;
      if (!item || item.candidate !== match[2] || simulated.has(item.name)) fail('APT simulation escaped the exact installed-package plan');
      simulated.add(item.name);
    }
    if (simulated.size !== plan.length) fail('APT simulation omitted a planned update');
    run('apt-get', install);
  }
  run('apt-get', [...aptOptions, 'check']);
  const after = parseInventory(run('dpkg-query', inventoryArgs));
  verifyInventory(before, after, plan);
  write(reportPath, JSON.stringify({ ...report, after: Object.fromEntries(after), verified: true }, null, 2) + '\n');
  return plan;
}

module.exports = { parseInventory, parseCandidates, createPlan, verifyInventory, validateDockerContract, runRefresh };
if (require.main === module) {
  const plan = runRefresh({
    run: (command, args) => execFileSync(command, args, {
      encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, LC_ALL: 'C', DEBIAN_FRONTEND: 'noninteractive' },
      stdio: ['ignore', 'pipe', 'inherit'],
    }),
    read: (path) => fs.readFileSync(path, 'utf8'),
    write: (path, content) => fs.writeFileSync(path, content),
    mkdir: (path) => fs.mkdirSync(path, { recursive: true }),
  });
  console.log('Verified exact Debian security/point-update plan: ' + JSON.stringify(plan));
}
