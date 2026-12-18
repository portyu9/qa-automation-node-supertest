# Dependency Governance

Dependency updates use a two-plane model: Dependabot proposes changes; GitHub Actions independently decides whether a proposal is eligible for autonomous merge. The privileged governance workflow never checks out or executes the dependency pull-request head.

## Trust boundary

The write-capable governance worker runs trusted default-branch code after completed qualification workflows or an unprivileged `dependency-governance-signal`, plus accepted-main pushes, scheduled reconciliation, and explicit manual reconciliation. Its write-capable job checks out only the default branch with credential persistence disabled. Dependency code executes only in the repository's ordinary read-only pull-request workflows.

Autonomous merge therefore requires evidence from three independent layers:

1. **Provenance** — the pull request is authored by Dependabot, lives on a Dependabot branch in this repository, contains exactly one GitHub-verified Dependabot commit, has no merge commit, and that commit is based directly on the current `main` head. A repository kill switch, explicit manual-review labels, and a maximum PR age provide human-controlled circuit breakers.
2. **Semantic scope** — changed files belong to one allowlisted dependency ecosystem and satisfy ecosystem-specific invariants. Signed Dependabot commit metadata must describe only minor or patch updates.
3. **Exact-head qualification** — the current pull-request SHA must have successful `ci`, `extended`, `security`, and `docs` workflow runs, and each run must contain its expected stable gate job with a successful conclusion.

Immediately before merge, the bot repeats the complete assessment and submits the merge with the expected head SHA. A changed head, advanced base, failed gate, or policy drift invalidates the merge attempt. After a successful merge, it explicitly dispatches the repository's main qualification workflows. This avoids relying on push events emitted by a `GITHUB_TOKEN`-initiated merge and guarantees post-merge `main` requalification is requested. Dispatch results are recorded in the governance comment; any failed dispatch turns the governance run red after the merge so an operational requalification failure cannot be hidden.

## Autonomous policy

### npm

Minor and patch changes to direct dependencies may qualify when only `package.json` and `package-lock.json` change. The bot proves that non-dependency `package.json` fields are unchanged, the lockfile root agrees with the manifest, lockfile identity/format is stable, each direct change is represented in signed Dependabot metadata, and the update does not newly introduce an install lifecycle script in a changed lock entry.

Major updates, downgrades, prereleases, non-semver specifications, dependency additions/removals, lock-only updates that cannot be tied to a direct manifest change, and `0.x` minor transitions require human review.

### Docker

Only the allowlisted application builder/runtime image may be updated autonomously. The Dockerfile may change only on `FROM` lines; image identity must remain unchanged; the image must remain pinned by a complete SHA-256 digest; the platform tag suffix must stay on the same track; and the semantic version transition must be minor or patch. Major runtime changes and platform-track changes remain deliberate migrations.

### GitHub Actions

An autonomous Actions update must alter only exact `uses:` lines, preserve action identity, remain pinned to a full commit SHA, and carry a parseable version annotation whose transition is minor or patch. Coarse annotations such as a major-only comment can be accepted only when the GitHub-verified Dependabot commit independently classifies the update as minor or patch. Security and dependency-governance workflows are control-plane code and always require human review, even for otherwise routine action updates.

## Qualification gates

The policy does not infer safety from GitHub's generic `mergeable` flag. It resolves workflow runs for the exact pull-request head and requires the configured stable gates:

| Workflow | Stable gate |
| --- | --- |
| `ci` | `ci-gate` |
| `extended` | `extended-gate` |
| `security` | `security-gate` |
| `docs` | `readme-contract` |

This is deliberate because repository rules may protect `main` without encoding every workflow conclusion as a GitHub-required status check.

## Reconciliation and failure behavior

Every qualifying workflow completion re-evaluates the pull request. A scheduled API-only reconciliation also catches missed events without executing dependency code. Old pull requests age out of autonomous eligibility even if their base has not moved. Manual workflow dispatch can perform the same assessment and defaults to no merge unless merge permission is explicitly selected.

The bot maintains one idempotent pull-request status comment describing provenance, base freshness, update class, semantic scope, exact-head workflow state, and any reason autonomous merge is blocked. It fails closed: unknown structure, API ambiguity, stale base, unsigned or non-Dependabot history, excessive change scope, or an unrecognized update type always means no autonomous merge.

## Bounded recovery of transient qualification failures

A routine, otherwise-governable Dependabot pull request may receive at most one automated failed-job rerun when qualification is red only because of a proven transient infrastructure incident. Recovery reuses the same canonical Dependabot identity, signed single-commit provenance, current-`main` ancestry, signed update metadata, and allowlisted ecosystem checks before it can act. It has no merge authority.

Only explicitly named infrastructure steps can qualify. In this repository the allowlist is limited to npm toolchain/dependency installation and artifact uploads. Jest/Supertest/Pact execution, listener contracts, evidence validators, Docker image builds, npm Audit, Trivy/CodeQL analysis, Dependency Review, and aggregate gates are never recovery candidates.

Transient evidence is attributable only when a precise modeled network/service signature occurs in timestamped raw-log lines inside the failed step's own execution window. Deterministic evidence such as dependency-resolution errors, lockfile mismatch, client/policy HTTP failures, permission errors, or disk exhaustion blocks recovery even if transient-looking text also appears. Missing logs/timestamps, multiple failed steps, ambiguous sibling jobs, a missing/duplicated aggregate gate, or a second failed attempt also fail closed.

Recovery never pushes to a Dependabot branch, synthesizes commits, rewrites a lockfile, edits product/test code, or calls GitHub's update-branch endpoint. Stale proposals use Dependabot's explicit native `rebase-strategy: auto` and remain ineligible until Dependabot produces a fresh signed single commit directly on current `main`.

A recovery rerun does not make the dependency safe. The ordinary exact-head gates must still become green, after which dependency governance independently repeats all merge proofs. Deterministic or ambiguous failures remain red for investigation rather than being retried until green.

## Control-plane change policy

The governance policy, recovery policy/configuration, implementations, tests, Dependabot configuration, and privileged workflow are themselves protected from autonomous dependency changes. Modifying this control plane requires normal human-reviewed repository change management and must pass the governance self-test plus the repository's standard CI/security/documentation workflows.

The intended operating principle is simple: automate repetitive maintenance, never automate uncertainty.

## Public-repository event bridge

GitHub began enforcing the default public-repository block on `pull_request_target` on December 2, 2026. This repository keeps that platform protection; it does not opt out. The replacement signal runs on the original opened, reopened, synchronize, ready-for-review, labeled and unlabeled PR events with `permissions: {}`, no checkout, no secrets, no artifacts and one constant notification command. Its completion wakes the trusted default-branch worker through `workflow_run`.

A signal is a wake-up hint, never qualification evidence or merge authority. The worker re-fetches the live pull request, validates canonical signed bot provenance and current base, and requires every independent exact-head CI/extended/security/docs gate plus the existing owner-authenticated approval before merging. It never consumes signal artifacts or executes signal/PR source. Missing PR associations retain the existing bounded Dependabot-branch lookup. Scheduled reconciliation remains the backstop when a signal is delayed, cancelled or requires fork approval. The worker does not subscribe to its own name, preventing recursive reconciliation loops.

The signal workflow and its regression checks are protected control-plane paths. The executable bridge self-check covers privilege escalation, checkout/command injection, event loss, path filters, required-gate substitution and loss of the trusted-main guard. Ordinary PR self-tests remain read-only and separate from the privileged worker.
