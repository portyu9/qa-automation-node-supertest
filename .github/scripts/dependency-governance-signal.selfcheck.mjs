import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const signalPath = '.github/workflows/dependency-governance-signal.yml';
const checkPath = '.github/scripts/dependency-governance-signal.selfcheck.mjs';
const signal = readFileSync(signalPath, 'utf8');
const worker = readFileSync('.github/workflows/dependency-governance.yml', 'utf8');
const config = JSON.parse(readFileSync('.github/dependency-governance.json', 'utf8'));
const requiredEvents = ['opened', 'reopened', 'synchronize', 'ready_for_review', 'labeled', 'unlabeled'];

function validateSignal(source) {
  const problems = [];
  if (!/^name: dependency-governance-signal$/m.test(source)) problems.push('signal name changed');
  if (!/^on:\n  pull_request:\n    types: \[([^\]]+)\]$/m.test(source)) problems.push('PR trigger missing');
  const events = /^    types: \[([^\]]+)\]$/m.exec(source)?.[1].split(',').map((value) => value.trim());
  if (JSON.stringify(events) !== JSON.stringify(requiredEvents)) problems.push('PR lifecycle coverage changed');
  if (!/^permissions: \{\}$/m.test(source) || (source.match(/^\s*permissions:/gm) || []).length !== 1) {
    problems.push('signal must have zero token permissions');
  }
  if (/^\s*(?:uses|env|shell|container|services|environment|defaults|paths|paths-ignore):/m.test(source)) {
    problems.push('signal must not execute PR code or acquire credentials/dependencies');
  }
  if (/\b(?:secrets|github\.token)\b/.test(source)) problems.push('credential access');
  const commands = source.split('\n').filter((line) => /^\s*run:/.test(line));
  if (commands.length !== 1 || commands[0].trim() !== "run: echo 'Pull-request state changed; trusted governance must independently revalidate the live proposal.'") {
    problems.push('signal command must remain constant and non-executing');
  }
  if (!/^\s{4}timeout-minutes: 2$/m.test(source)) problems.push('signal must be bounded');
  return problems;
}

test('signal covers every previous PR lifecycle event with zero permissions and no checkout', () => {
  assert.deepEqual(validateSignal(signal), []);
});
test('signal rejects credential escalation, checkout, event loss, path filtering and command injection', () => {
  for (const changed of [
    signal.replace('permissions: {}', 'permissions: write-all'),
    signal.replace('    steps:', '    permissions:\n      contents: write\n    steps:'),
    signal.replace('    steps:', '    steps:\n      - uses: actions/checkout@v7'),
    signal.replace('labeled, unlabeled', 'labeled'),
    signal.replace('  pull_request:', '  pull_request:\n    paths: [package.json]'),
    signal.replace('        run: echo', '        env:\n          TOKEN: secrets.OWNER_TOKEN\n        run: echo'),
    signal.replace("run: echo 'Pull-request", "run: bash -c 'Pull-request"),
    signal.replace('    timeout-minutes: 2', '    timeout-minutes: 60'),
  ]) {
    assert.notEqual(changed, signal);
    assert.ok(validateSignal(changed).length > 0);
  }
});
test('trusted worker uses completed signals without blocked target events or self-trigger recursion', () => {
  assert.doesNotMatch(worker, /^\s*pull_request_target:/m);
  const workflows = /^    workflows: \[([^\]]+)\]$/m.exec(worker)?.[1].split(',').map((value) => value.trim());
  assert.deepEqual(workflows, ['ci', 'extended', 'security', 'docs', 'dependency-governance-signal']);
  assert.match(worker, /workflow_run:\n    workflows: \[[^\]]+\]\n    types: \[completed\]/);
  assert.ok(!workflows.includes('dependency-governance'));
  assert.match(worker, /schedule:/);
  assert.match(worker, /workflow_dispatch:/);
  assert.match(worker, /push:\n    branches: \[main\]/);
});
test('notification cannot replace any independent exact-head qualification gate', () => {
  assert.deepEqual(config.requiredWorkflows.map((entry) => entry.workflow), ['ci', 'extended', 'security', 'docs']);
  assert.ok(config.requiredWorkflows.every((entry) => entry.workflow !== 'dependency-governance-signal'));
  assert.equal(config.ownerApprovalRequired, true);
  assert.match(worker, /TARGET_PR_NUMBER:/);
  assert.match(worker, /WORKFLOW_RUN_HEAD_BRANCH:/);
  assert.match(worker, /ref: \${'$'}\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.doesNotMatch(worker, /ref:\s*\${'$'}\{\{\s*github\.event\.(pull_request\.head|workflow_run\.head_sha)/);
});
test('bridge implementation and regression checks are protected control-plane paths', () => {
  for (const path of [signalPath, checkPath]) {
    assert.ok(config.manualReviewPaths.includes(path));
    assert.ok(worker.includes("      - '" + path + "'"));
  }
  assert.ok(worker.includes('            ' + checkPath));
});
test('write-capable worker retains exact trusted-main and non-PR guard', () => {
  const guard = worker.split('\n  govern:\n')[1]?.split('    runs-on:')[0].trimEnd();
  assert.equal(guard, [
    '    name: govern-dependabot',
    '    if: >-',
    "      github.event_name != 'pull_request' &&",
    "      github.ref == 'refs/heads/main' &&",
    "      github.event.repository.default_branch == 'main'",
  ].join('\n'));
});
