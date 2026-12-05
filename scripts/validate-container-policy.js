'use strict';

const fs = require('node:fs');

const dockerfilePath = 'Dockerfile';
const packagePath = 'package.json';
const lockPath = 'package-lock.json';
const ciPath = '.github/workflows/ci.yml';
const extendedPath = '.github/workflows/extended.yml';
const securityPath = '.github/workflows/security.yml';
const dockerfile = fs.readFileSync(dockerfilePath, 'utf8');
const packageJson = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
const packageLock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
const ci = fs.readFileSync(ciPath, 'utf8');
const extended = fs.readFileSync(extendedPath, 'utf8');
const security = fs.readFileSync(securityPath, 'utf8');

const errors = [];
const firstInstruction = dockerfile
  .split(/\r?\n/)
  .map((line) => line.trim())
  .find((line) => line && !line.startsWith('#'));

const fromMatch = /^FROM\s+node:([^\s@]+)@sha256:[0-9a-f]{64}$/.exec(firstInstruction ?? '');
if (!fromMatch) {
  errors.push('Dockerfile must start from an explicit Node tag pinned by a sha256 digest');
}

function parseSupportedNodeMajors(range) {
  if (typeof range !== 'string' || !range.trim()) {
    errors.push('package.json engines.node must be a non-empty string');
    return [];
  }

  const majors = [];
  for (const rawClause of range.split('||')) {
    const clause = rawClause.trim();
    const match = /^>=\s*(\d+)(?:\.0\.0)?\s+<\s*(\d+)$/.exec(clause);
    if (!match) {
      errors.push(`engines.node must express explicit single-major qualification lines: ${clause}`);
      continue;
    }
    const lower = Number(match[1]);
    const upper = Number(match[2]);
    if (upper !== lower + 1) {
      errors.push(`engines.node clause spans more than one major line: ${clause}`);
      continue;
    }
    majors.push(lower);
  }

  const unique = [...new Set(majors)].sort((a, b) => a - b);
  if (unique.length !== majors.length) errors.push('engines.node contains duplicate major lines');
  return unique;
}

function collectWorkflowNodeMatrices(name, workflow) {
  const matrices = [];
  for (const match of workflow.matchAll(/node:\s*\[([0-9,\s]+)\]/g)) {
    const majors = match[1]
      .split(',')
      .map((value) => Number(value.trim()))
      .filter(Number.isInteger)
      .sort((a, b) => a - b);
    matrices.push(majors);
  }
  if (matrices.length === 0) errors.push(`${name} must declare a numeric Node compatibility matrix`);
  return matrices;
}

function parseWorkflowNpmVersion(name, workflow) {
  const matches = [
    ...workflow.matchAll(/^\s{2}NPM_VERSION:\s*["']?(\d+\.\d+\.\d+)["']?\s*$/gm),
  ];
  if (matches.length !== 1) {
    errors.push(`${name} must declare exactly one top-level NPM_VERSION`);
    return null;
  }
  if (!workflow.includes('npm@${NPM_VERSION}')) {
    errors.push(`${name} must install npm through the governed NPM_VERSION`);
  }
  if (!workflow.includes('$(npm --version)')) {
    errors.push(`${name} must verify the installed npm version`);
  }
  return matches[0][1];
}

function collectExplicitNodeMajors(workflow) {
  const majors = new Set();
  for (const match of workflow.matchAll(/node-version:\s*["']?(\d+)(?:\.\d+\.\d+)?["']?\s*$/gm)) {
    majors.add(Number(match[1]));
  }
  return [...majors].sort((a, b) => a - b);
}

function sameNumbers(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

const engine = packageJson.engines?.node;
const supportedMajors = parseSupportedNodeMajors(engine);
const lockEngine = packageLock.packages?.['']?.engines?.node;
if (lockEngine !== engine) {
  errors.push(`package-lock root Node engine must match package.json: ${lockEngine} != ${engine}`);
}

for (const [name, workflow] of [
  ['ci.yml', ci],
  ['extended.yml', extended],
]) {
  for (const matrix of collectWorkflowNodeMatrices(name, workflow)) {
    if (!sameNumbers(matrix, supportedMajors)) {
      errors.push(
        `${name} Node matrix must exactly match engines.node: matrix=[${matrix}], supported=[${supportedMajors}]`
      );
    }
  }
}

let imageMajor = null;
if (fromMatch) {
  const imageMajorMatch = /^(\d+)(?:\.|$)/.exec(fromMatch[1]);
  if (!imageMajorMatch) {
    errors.push(`Dockerfile Node tag must begin with a numeric major version: ${fromMatch[1]}`);
  } else {
    imageMajor = Number(imageMajorMatch[1]);
    if (!supportedMajors.includes(imageMajor)) {
      errors.push(
        `Dockerfile Node major ${imageMajor} is outside the declared supported majors [${supportedMajors}]`
      );
    }
  }
}

const securityMajors = collectExplicitNodeMajors(security);
if (securityMajors.length === 0) {
  errors.push('security.yml must declare its Node runtime explicitly');
} else {
  const unsupported = securityMajors.filter((major) => !supportedMajors.includes(major));
  if (unsupported.length > 0) {
    errors.push(`security.yml uses unsupported Node majors: ${unsupported.join(',')}`);
  }
  if (imageMajor !== null && !securityMajors.includes(imageMajor)) {
    errors.push(`security.yml must include packaged primary Node major ${imageMajor}`);
  }
}

const forbiddenOsMutations = [
  /\bapk\s+(?:update|upgrade)\b/,
  /\bapt(?:-get)?\s+(?:upgrade|dist-upgrade|full-upgrade)\b/,
  /\b(?:dnf|yum|microdnf)\s+(?:update|upgrade)\b/,
];
if (forbiddenOsMutations.some((pattern) => pattern.test(dockerfile))) {
  errors.push('Dockerfile must not perform floating OS upgrade operations');
}

const governedOsFixes = [
  ['GZIP_VERSION', 'gzip', '1.13-1+deb13u1'],
  ['PCRE2_VERSION', 'libpcre2-8-0', '10.46-1~deb13u3'],
  ['SQLITE3_VERSION', 'libsqlite3-0', '3.46.1-7+deb13u2'],
  ['PERL_BASE_VERSION', 'perl-base', '5.40.1-6+deb13u1'],
];
// OpenSSL minimum safe versions are floors, never forced downgrades of a
// newer package from the digest-pinned base. Trivy remains fail-closed.
const opensslFloors = [
  ['LIBSSL_VERSION', 'libssl3t64', '3.5.7-1~deb13u3'],
  ['OPENSSL_LEGACY_VERSION', 'openssl-provider-legacy', '3.5.7-1~deb13u3'],
];

function validateOpenSslFloorPolicy(source) {
  const violations = [];
  if (source.includes('--allow-downgrades')) {
    violations.push('explicit Debian package downgrades are prohibited');
  }
  for (const [arg, pkg, floor] of opensslFloors) {
    if (!source.includes('ARG ' + arg + '=' + floor)) {
      violations.push('missing patched floor for ' + pkg);
    }
    if (!source.includes('"' + pkg + '" \\')) {
      violations.push('OpenSSL package must be installed without obsolete exact version: ' + pkg);
    }
    if (source.includes('"' + pkg + '=${' + arg + '}"')) {
      violations.push('pinned OpenSSL downgrade: ' + pkg);
    }
    const check = 'dpkg --compare-versions "$(dpkg-query -W -f=' +
      "'${Version}' " + pkg + ')" ge "${' + arg + '}"';
    if (!source.includes(check)) {
      violations.push('missing ordered Debian version floor: ' + pkg);
    }
  }
  const parity = "test \"$(dpkg-query -W -f='${Version}' libssl3t64)\" = " +
    "\"$(dpkg-query -W -f='${Version}' openssl-provider-legacy)\"";
  if (!source.includes(parity)) {
    violations.push('OpenSSL provider and library packages must be version-aligned');
  }
  return violations;
}
errors.push(...validateOpenSslFloorPolicy(dockerfile));

// Exercise the same production validator against adversarial contract edits.
for (const [label, changed] of [
  ['pinned downgrade', dockerfile.replace('"libssl3t64" \\', '"libssl3t64=${LIBSSL_VERSION}" \\')],
  ['comparison weakened', dockerfile.replace(' ge "${LIBSSL_VERSION}"', ' lt "${LIBSSL_VERSION}"')],
  ['provider floor weakened', dockerfile.replace(' ge "${OPENSSL_LEGACY_VERSION}"', ' lt "${OPENSSL_LEGACY_VERSION}"')],
  ['minimum lowered', dockerfile.replace('ARG LIBSSL_VERSION=3.5.7-1~deb13u3', 'ARG LIBSSL_VERSION=3.5.7-1~deb13u2')],
  ['downgrade option', dockerfile.replace('rm -rf /var/lib/apt/lists/*', 'apt-get install --allow-downgrades; rm -rf /var/lib/apt/lists/*')],
  ['provider parity removed', dockerfile.replace(
    "test \"$(dpkg-query -W -f='${Version}' libssl3t64)\" = \"$(dpkg-query -W -f='${Version}' openssl-provider-legacy)\"",
    'true'
  )],
]) {
  if (changed === dockerfile || validateOpenSslFloorPolicy(changed).length === 0) {
    errors.push('unsafe OpenSSL mutation accepted: ' + label);
  }
}

const aptUpdates = [...dockerfile.matchAll(/\bapt(?:-get)?\s+update\b/g)];
if (aptUpdates.length > 0) {
  if (aptUpdates.length !== 1) {
    errors.push('Dockerfile may perform at most one package-index refresh for governed security remediation');
  }
  if (!dockerfile.includes('apt-get install -y --no-install-recommends')) {
    errors.push('governed OS security remediation must disable recommended packages');
  }
  if (!dockerfile.includes('rm -rf /var/lib/apt/lists/*')) {
    errors.push('governed OS security remediation must remove package-index metadata');
  }

  for (const [arg, packageName, version] of governedOsFixes) {
    if (!dockerfile.includes(`ARG ${arg}=${version}`)) {
      errors.push(`Dockerfile must pin ${packageName} remediation as ARG ${arg}=${version}`);
    }
    if (!dockerfile.includes(`"${packageName}=\${${arg}}"`)) {
      errors.push(`Dockerfile must install exact governed version for ${packageName}`);
    }
    if (!dockerfile.includes(`dpkg-query -W -f='\${Version}' ${packageName}`)) {
      errors.push(`Dockerfile must verify the installed ${packageName} version`);
    }
  }
}

for (const [arg, packageName, version] of [
  ['NPM_BRACE_EXPANSION_VERSION', 'brace-expansion', '5.0.12'],
  ['NPM_UNDICI_VERSION', 'undici', '6.29.1'],
]) {
  if (!dockerfile.includes(`ARG ${arg}=${version}`)) {
    errors.push(`Dockerfile must pin bundled npm remediation ${packageName}@${version}`);
  }
  if (!dockerfile.includes(`"${packageName}@\${${arg}}"`)) {
    errors.push(`Dockerfile must install exact bundled npm remediation for ${packageName}`);
  }
  if (!dockerfile.includes(`/usr/local/lib/node_modules/npm/node_modules/${packageName}/package.json`)) {
    errors.push(`Dockerfile must verify bundled npm remediation for ${packageName}`);
  }
}

const packageManager = packageJson.packageManager;
const npmMatch = typeof packageManager === 'string' ? /^npm@(\d+\.\d+\.\d+)$/.exec(packageManager) : null;
if (!npmMatch) {
  errors.push('package.json packageManager must pin npm as npm@major.minor.patch');
} else {
  const npmVersion = npmMatch[1];
  if (!dockerfile.includes(`npm@${npmVersion}`)) {
    errors.push(`Dockerfile must install the packageManager npm version (${npmVersion})`);
  }
  if (!dockerfile.includes(`test "$(npm --version)" = "${npmVersion}"`)) {
    errors.push(`Dockerfile must verify the packageManager npm version (${npmVersion})`);
  }
  for (const [name, workflow] of [
    ['ci.yml', ci],
    ['extended.yml', extended],
    ['security.yml', security],
  ]) {
    const workflowNpm = parseWorkflowNpmVersion(name, workflow);
    if (workflowNpm !== null && workflowNpm !== npmVersion) {
      errors.push(`${name} NPM_VERSION must match packageManager: ${workflowNpm} != ${npmVersion}`);
    }
  }
}

for (const required of [
  'npm ci --ignore-scripts --no-audit --no-fund',
  'COPY --chown=node:node package.json package-lock.json ./',
  'USER node',
  'CMD ["node", "node_modules/jest/bin/jest.js", "--runInBand"]',
]) {
  if (!dockerfile.includes(required)) {
    errors.push(`Dockerfile is missing required deterministic runtime contract: ${required}`);
  }
}


// npm 11's embedded tar 7.x is vulnerable; swapping tar 8.x in place breaks
// npm ci. Allow npm only while materializing the hash-pinned dependency graph.
// The final test image must have no npm/npx entry points or bundled npm graph.
// Run Jest via its already-installed CLI under the same non-root account.
function validateBuildOnlyNpmRuntime(source) {
  const problems = [];
  const install = source.indexOf('RUN npm ci --ignore-scripts --no-audit --no-fund');
  const cleanup = source.indexOf('RUN test -f node_modules/jest/bin/jest.js');
  const nonRoot = source.indexOf('\nUSER node\n');
  const command = source.indexOf('CMD ["node", "node_modules/jest/bin/jest.js", "--runInBand"]');
  if (install < 0 || cleanup <= install || nonRoot <= cleanup || command <= nonRoot) {
    problems.push('locked npm ci, removal, non-root user and direct Jest startup must be ordered');
  }
  const removal = '&& rm -rf /usr/local/lib/node_modules/npm ' + String.fromCharCode(92);
  if (!source.split(/\r?\n/).some((line) => line.trim() === removal)) {
    problems.push('runtime npm global package removal command is absent');
  }
  for (const piece of [
    'rm -f /usr/local/bin/npm /usr/local/bin/npx',
    'test ! -e /usr/local/lib/node_modules/npm',
    'test ! -e /usr/local/bin/npm',
    'test ! -e /usr/local/bin/npx',
  ]) {
    if (!source.includes(piece)) problems.push('runtime npm removal contract missing: ' + piece);
  }
  if (source.includes('CMD ["npm", "test"]')) {
    problems.push('runtime cannot start through the removed npm CLI');
  }
  return problems;
}
errors.push(...validateBuildOnlyNpmRuntime(dockerfile));
for (const [label, tampered] of [
  ['retained global npm bundle', dockerfile.replace(
    '    && rm -rf /usr/local/lib/node_modules/npm ' + String.fromCharCode(92),
    '    && echo npm bundle retained ' + String.fromCharCode(92),
  )],
  ['retained npm launcher', dockerfile.replace(
    'rm -f /usr/local/bin/npm /usr/local/bin/npx', 'echo npm launcher retained',
  )],
  ['incorrect entrypoint', dockerfile.replace(
    'CMD ["node", "node_modules/jest/bin/jest.js", "--runInBand"]',
    'CMD ["npm", "test"]',
  )],
  ['missing locked install', dockerfile.replace(
    'RUN npm ci --ignore-scripts --no-audit --no-fund',
    'RUN echo install bypassed',
  )],
]) {
  if (tampered === dockerfile || validateBuildOnlyNpmRuntime(tampered).length === 0) {
    errors.push('unsafe runtime npm mutation accepted: ' + label);
  }
}

if (errors.length > 0) {
  console.error('Container/runtime policy validation failed:');
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}

const osPolicy = aptUpdates.length > 0
  ? 'exact-pinned and version-floor verified Debian security remediation'
  : 'immutable base OS';
console.log(
  `Container/runtime policy: supported Node majors [${supportedMajors}] match package/lock CI/Extended matrices, security Node [${securityMajors}], and the digest-pinned container; npm/toolchain is bound across CI/Extended/Security/container; ${osPolicy}, script-disabled install, and non-root build-only npm with direct Jest runtime are consistent`
);
