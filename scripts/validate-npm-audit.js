'use strict';

const fs = require('node:fs');
const SEVERITIES = ['info', 'low', 'moderate', 'high', 'critical'];
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function validateAudit(report, status) {
  if (!Number.isInteger(status) || status !== 0) throw new Error('npm audit failed or its exit status is missing');
  if (!object(report) || report.auditReportVersion !== 2 || Object.hasOwn(report, 'error')) {
    throw new Error('Missing, errored or unsupported npm audit evidence');
  }
  if (!object(report.vulnerabilities) || !object(report.metadata?.vulnerabilities)) {
    throw new Error('npm audit must contain both findings and vulnerability counts');
  }
  const counts = report.metadata.vulnerabilities;
  for (const severity of [...SEVERITIES, 'total']) {
    if (!Number.isSafeInteger(counts[severity]) || counts[severity] < 0) {
      throw new Error('Invalid npm advisory count: ' + severity);
    }
  }
  const sum = SEVERITIES.reduce((total, severity) => total + counts[severity], 0);
  if (sum !== counts.total) throw new Error('Inconsistent npm advisory totals');
  if (!Number.isSafeInteger(report.metadata.dependencies?.total) || report.metadata.dependencies.total < 1) {
    throw new Error('npm audit must cover a substantive dependency graph');
  }
  if (sum !== 0 || Object.keys(report.vulnerabilities).length !== 0) {
    throw new Error('Zero-advisory npm gate rejected findings, including low/moderate severity');
  }
  return counts;
}

module.exports = { validateAudit };
if (require.main === module) {
  const file = process.argv[2];
  if (!file || !fs.existsSync(file) || fs.statSync(file).size === 0) throw new Error('Missing npm audit JSON file');
  const statusText = process.env.AUDIT_STATUS;
  if (!/^\d+$/.test(statusText || '')) throw new Error('Missing numeric npm audit exit status');
  const report = JSON.parse(fs.readFileSync(file, 'utf8'));
  validateAudit(report, Number(statusText));
  const summary = [
    '### npm advisory gate', '',
    '- Policy: zero advisories across info/low/moderate/high/critical severities.',
    '- Scope: committed npm lock graph, including framework development dependencies.',
    '- Audited dependency count: ' + report.metadata.dependencies.total,
    '- Findings: 0. Scanner errors, malformed evidence and inconsistent counts fail closed.',
    '',
  ].join('\n');
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  console.log(summary);
}
