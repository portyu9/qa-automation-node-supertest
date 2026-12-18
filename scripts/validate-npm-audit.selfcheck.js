'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { validateAudit, readAudit } = require('./validate-npm-audit');
const clean = () => ({
  auditReportVersion: 2, vulnerabilities: {},
  metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 }, dependencies: { total: 433 } },
});

test('accepts complete zero-advisory evidence with successful scanner exit', () => {
  assert.equal(validateAudit(clean(), 0).total, 0);
});
for (const severity of ['info', 'low', 'moderate', 'high', 'critical']) {
  test('rejects ' + severity + ' findings even if the scanner incorrectly exits zero', () => {
    const report = clean();
    report.metadata.vulnerabilities[severity] = 1;
    report.metadata.vulnerabilities.total = 1;
    report.vulnerabilities.example = { severity };
    assert.throws(() => validateAudit(report, 0));
  });
}
test('rejects absent or unsuccessful scanner status independently of zero counts', () => {
  for (const status of [undefined, null, '', '0', 1, 2, -1, NaN]) assert.throws(() => validateAudit(clean(), status));
});
test('rejects API errors, absent inventories and unsupported report versions', () => {
  for (const report of [null, [], {}, { ...clean(), error: {} }, { ...clean(), auditReportVersion: 1 }, { ...clean(), vulnerabilities: [] }]) {
    assert.throws(() => validateAudit(report, 0));
  }
  const noGraph = clean(); noGraph.metadata.dependencies.total = 0;
  assert.throws(() => validateAudit(noGraph, 0));
});
test('rejects missing, coerced, negative and inconsistent counts', () => {
  for (const invalid of [undefined, null, '0', -1, 0.5, Infinity]) {
    const report = clean(); report.metadata.vulnerabilities.moderate = invalid;
    assert.throws(() => validateAudit(report, 0));
  }
  const report = clean(); report.metadata.vulnerabilities.total = 1;
  assert.throws(() => validateAudit(report, 0));
});
test('rejects findings hidden by false zero metadata', () => {
  const report = clean(); report.vulnerabilities.hidden = { severity: 'moderate' };
  assert.throws(() => validateAudit(report, 0));
});
test('required security workflow executes all-severity fail-closed audit validation', () => {
  const source = fs.readFileSync('.github/workflows/security.yml', 'utf8');
  assert.ok(source.includes('npm audit --audit-level=low --json'));
  assert.ok(source.includes('node scripts/validate-npm-audit.js "$report"'));
  assert.ok(source.includes('AUDIT_STATUS="$audit_status"'));
  assert.ok(source.includes('node --test scripts/validate-npm-audit.selfcheck.js'));
  assert.ok(source.includes('needs: [codeql, npm-audit, trivy, container-image, dependency-review]'));
  assert.doesNotMatch(source, /npm audit --audit-level=(high|critical)/);
});
test('candidate evidence has no privileged publisher, secret access or shared cache', () => {
  const source = fs.readFileSync('.github/workflows/dependency-lock-candidate.yml', 'utf8');
  assert.match(source, /permissions:\n  contents: read/);
  assert.match(source, /persist-credentials: false/);
  assert.match(source, /package-manager-cache: false/);
  assert.match(source, /npm install --package-lock-only --ignore-scripts --no-audit --no-fund/);
  assert.doesNotMatch(source, /:\s*write\b|secrets\.|git push|gh pr|pull_request_target:|workflow_run:|download-artifact/);
  const config = JSON.parse(fs.readFileSync('.github/dependency-governance.json', 'utf8'));
  assert.ok(config.manualReviewPaths.includes('.github/workflows/dependency-lock-candidate.yml'));
  assert.ok(config.requiredWorkflows.every((entry) => entry.workflow !== 'dependency-lock-candidate'));
});

test('single-read evidence parsing rejects missing, empty and malformed files', () => {
  const path = require('node:path');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'qa-npm-audit-'));
  const file = path.join(root, 'audit.json');
  try {
    assert.throws(() => readAudit(undefined));
    assert.throws(() => readAudit(file));
    fs.writeFileSync(file, ' \n');
    assert.throws(() => readAudit(file));
    fs.writeFileSync(file, '{');
    assert.throws(() => readAudit(file));
    fs.writeFileSync(file, JSON.stringify(clean()));
    assert.deepEqual(readAudit(file), clean());
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
