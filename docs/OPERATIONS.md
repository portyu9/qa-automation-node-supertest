# Operations Guide

## Purpose

This guide owns the detailed operating contract for the Node.js / Supertest API Quality Engineering Framework: local execution, runtime configuration, native Supertest protocol usage, stable failure taxonomy, correlation, listener/container evidence, dependency maintenance, and failure triage.

The main [`README.md`](../README.md) is intentionally concise. Deep application/transport ownership remains in [`ARCHITECTURE.md`](ARCHITECTURE.md), dependency ownership remains in [`DEPENDENCY_BOUNDARIES.md`](DEPENDENCY_BOUNDARIES.md), dependency governance remains in [`DEPENDENCY_GOVERNANCE.md`](DEPENDENCY_GOVERNANCE.md), and risk-based layer selection remains in [`TEST_STRATEGY.md`](TEST_STRATEGY.md).

## Local execution

```bash
npm install --global --ignore-scripts npm@11.19.1
npm ci --ignore-scripts
npm run check
npm run test:coverage
python .github/scripts/validate_readme.py
```

Exercise the real listener boundary without an external dependency:

```bash
npm run test:live-smoke
```

Start the real service only with an explicitly approved upstream:

```bash
UPSTREAM_BASE_URL=https://api.test.example.internal npm start
```

Ordinary component tests should not start `src/server.js`. Listener lifecycle and upstream availability are separate concerns.

## Command reference

| Command | Purpose |
| --- | --- |
| `npm run check` | Syntax-check execution boundaries and verify immutable workflow Action pins |
| `npm test` | Complete Jest suite |
| `npm run test:api` | Component/transport/framework tests, including native Supertest protocol contracts |
| `npm run test:contract` | Pact consumer contracts |
| `npm run test:coverage` | Full Jest suite with thresholds |
| `npm run test:live-smoke` | Real loopback TCP listener with injected dependency |
| `npm run workflow-pins:check` | Reject mutable external GitHub Action references |
| `npm start` | Intentional runtime listener; requires explicit upstream |

## Runtime configuration

| Variable | Purpose | Default |
| --- | --- | --- |
| `PORT` | Real listener port | `3000` |
| `UPSTREAM_BASE_URL` | Approved posts dependency | required |
| `REQUEST_TIMEOUT_MS` | Axios timeout | `8000` |
| `TEST_RUN_ID` | Correlation prefix | generated UUID |

`loadConfig(env)` accepts an injected environment map for deterministic tests and defaults to `process.env` only at the runtime edge. Missing/unsafe URLs, invalid ports, and invalid timeout budgets are configuration errors rather than retry candidates.

`UPSTREAM_BASE_URL` has no public fallback. It must be absolute HTTP(S), contain a hostname, use a valid explicit port when supplied, and contain no credentials, query, or fragment.

## Native Supertest protocol surface

`src/testing/apiAgent.js` builds on `request.agent(app)`, preserving Supertest's fluent request object while adding one stable framework concern: bounded request/run correlation.

`src/testing/expectations.js` supplies composable `.expect(fn)` contracts for JSON content type, exact/regex headers, and arbitrary body predicates. These augment rather than replace native `.expect()` chains.

`src/tests/supertestCapabilities.test.js` proves:

- agent-owned cookie persistence across related in-process requests;
- native `.query()` and `.send()` composition;
- request correlation as ordinary HTTP behavior;
- redirect following through `.redirects()`;
- `HEAD` and `OPTIONS` coverage alongside normal REST verbs;
- reusable expectation functions composed with native status/header/body assertions.

Stateful agents should be scoped to the smallest scenario that requires state. A global shared agent creates hidden order dependence.

## Stable public failure taxonomy

| Failure class | HTTP | Public `error` | Ownership |
| --- | ---: | --- | --- |
| Invalid post identifier | 400 | `invalid_post_id` | Input |
| Route missing | 404 | `not_found` | Routing |
| Dependency timeout | 504 | `upstream_timeout` | Upstream latency/transport |
| Dependency unavailable/reset | 502 | `upstream_unavailable` | Upstream availability/transport |
| Unknown application failure | 500 | `internal_server_error` | Application/unknown |

The public vocabulary is intentionally independent of Axios exception messages. Transport-library changes must not silently redefine the API contract.

## Request correlation

`requestContext` preserves inbound `x-request-id` only when it matches the bounded correlation-token policy. Unsafe or oversized values are replaced before they can be reflected into headers, envelopes, or shared diagnostics.

```text
TEST_RUN_ID
└── request ID
    ├── response x-request-id
    ├── error envelope requestId
    └── diagnostic metadata
```

Run identity groups an execution; request identity names one HTTP exchange. Neither is a carrier for credentials or business payloads.

## Deterministic listener and contract testing

`scripts/live-smoke.js` binds the real Express application to an ephemeral loopback port, injects a deterministic dependency client, verifies health/posts/validation/correlation, and closes the listener. No DNS, TLS, runtime upstream configuration, or public service is involved.

Pact is a distinct compatibility plane. A Pact failure represents consumer/provider contract drift; it is not a reason to weaken component assertions or add retries.

## Evidence and security

Shared diagnostics retain bounded metadata such as request ID, public error code/status, and error class. Authorization values, cookies, request bodies, upstream bodies, and raw Axios configuration are excluded.

CI treats execution evidence semantically:

- the Jest gate derives executed tests from passed plus failed counts so pending/todo cases do not inflate proof;
- at least 60 tests must actually execute;
- coverage must be measured;
- Pact interactions must be non-empty;
- listener evidence must represent a real loopback execution;
- stable aggregate gates collapse matrix detail into durable conclusions.

Security controls remain separate:

- CodeQL JavaScript/TypeScript SAST;
- npm HIGH/CRITICAL advisory scanning of the committed lock graph;
- Trivy repository dependency/configuration/secret scanning;
- Trivy built-container-image scanning;
- pull-request Dependency Review when GitHub Dependency graph is available.

These controls inspect different risk planes and should not be treated as interchangeable.

## Confidence boundaries

| Signal | Confidence gained | Deliberate limit |
| --- | --- | --- |
| In-process Supertest component tests | Express routing, middleware, validation, response envelopes, and injected dependency behavior execute through the real application object | No TCP listener, DNS, TLS, proxy, or deployed-network behavior |
| Stateful `request.agent(app)` contracts | Cookie/session continuity and native Supertest request composition work for explicitly owned state | Does not prove an external identity system and must not become global state |
| Injected/mocked Axios transport tests | Timeout, target validation, error normalization, and public failure mapping are deterministic | Proves client policy, not real upstream availability/behavior |
| Pact consumer contracts | Consumer-required interactions remain machine-readable and executable | Does not prove a live provider deployment currently satisfies them unless provider verification runs |
| Loopback listener smoke | Real Node listener startup, socket HTTP serialization, middleware/correlation, and shutdown work | Does not exercise public DNS, TLS termination, ingress, service mesh, or remote infrastructure |
| Packaged-runtime/container gate | The app builds and executes in its governed packaging boundary | Does not prove production orchestration, autoscaling, networking, or environment configuration |
| JUnit/coverage/Pact/listener evidence | CI proves intended suites actually executed and produced attributable evidence | Artifact presence alone is insufficient; semantic counts and conclusions remain authoritative |
| CodeQL / npm Audit / Trivy / Dependency Review | Independent controls inspect source, advisory, repository, image, and dependency-diff risk | Scanner success is scoped evidence, not proof of vulnerability absence |

Prefer the cheapest boundary that introduces exactly the semantics under test.

## Dependency maintenance

Dependabot maintains **npm**, **Docker**, and **GitHub Actions**.

- updates run weekly Monday at 09:00 America/New_York;
- routine npm minor/patch updates are grouped;
- npm major upgrades remain standalone for attributable Express/Jest/Axios/Pact review;
- Docker minor/patch updates maintain the digest-pinned Node image within the supported major;
- Node base-image major updates remain outside scheduled maintenance until the support matrix intentionally expands;
- Actions are executable supply-chain dependencies and repository checks reject mutable workflow refs;
- dependency PRs are evaluated by component, contract, listener, container, security, and docs workflows as applicable.

Automation proposes changes; support-policy fit, test evidence, and release-impact review decide whether they are safe.

## Failure triage

| Signal | First interpretation |
| --- | --- |
| Component failure | Express/application contract |
| Agent/cookie mismatch | Stateful in-process HTTP contract |
| Query/body/header/redirect mismatch | Native Supertest protocol composition |
| Transport unit failure | Client policy/error normalization |
| Pact failure | Consumer/provider compatibility |
| Listener-only failure | TCP/runtime/serialization lifecycle |
| Container build/entrypoint | Packaging/runtime compatibility |
| npm advisory gate | Committed dependency-graph vulnerability |
| Container security | Base-image or packaged dependency vulnerability |
| `502` / `504` contract mismatch | Dependency failure semantics |
| External-target-only failure | Environment/dependency integration |
| Security/docs | Independent repository governance |

## Explicit anti-patterns

- starting a real listener for every Supertest case;
- global/shared `request.agent()` state across unrelated tests;
- wrapping Supertest until native request/response semantics disappear;
- routes importing Axios directly;
- public provider defaults;
- leaking Axios error strings into public error contracts;
- broad retries around application assertions;
- unbounded caller-controlled correlation IDs;
- request/auth/upstream payloads in global logs;
- interpreting Pact as a replacement for component behavior tests.

## Related documentation

- [`ARCHITECTURE.md`](ARCHITECTURE.md) — application, transport, listener, container, and evidence boundaries.
- [`DEPENDENCY_BOUNDARIES.md`](DEPENDENCY_BOUNDARIES.md) — deterministic component, transport, contract, and live-integration ownership.
- [`DEPENDENCY_GOVERNANCE.md`](DEPENDENCY_GOVERNANCE.md) — governed dependency qualification and control-plane safety model.
- [`TEST_STRATEGY.md`](TEST_STRATEGY.md) — risk-based layer selection and exit criteria.

A strong Supertest framework makes the failed boundary obvious: application behavior, stateful in-process HTTP semantics, input policy, transport normalization, compatibility, listener runtime, packaged runtime, or explicit external dependency.

## Autonomous Debian container remediation

The image keeps its digest-pinned Node base and locked npm graph. Before installing npm, `scripts/refresh-debian-security.js` discovers the installed Debian package inventory and the base image's release codename. It uses isolated APT indexes and only the corresponding official Debian release, security and point-update repositories, authenticated with the image's Debian archive keyring. There are no hardcoded vulnerable package targets or alert IDs.

The updater compares Debian versions with `dpkg`, never downgrades a newer base package, and resolves an explicit `package=version` plan for already-installed packages. APT simulation must exactly match that plan: additions, removals, omitted updates, duplicate operations or changed candidates fail the build. Installation uses `--only-upgrade`, `--no-remove` and `--no-install-recommends`; APT dependency consistency and the complete before/after inventory are then verified. Authentication, metadata, parsing and installation errors remain fatal.

The verified plan and both inventories are retained in `/usr/local/share/qa-security/debian-refresh.json`, extracted from the built image and uploaded with container security evidence. Scheduled security builds disable Docker caching so newly published fixes can be discovered without a source edit. This intentionally refreshes OS patch versions: it is auditable exact-plan resolution, not a claim of bit-for-bit reproducibility across different build dates.

`npm run container-security:selfcheck` exercises malformed evidence, injection, Debian epoch ordering, downgrade rejection, solver escape, source restrictions and false post-install success. CI and extended validation execute it through `npm run check`. This replaces the previous manually enumerated OS patch list, not the independent HIGH/CRITICAL Trivy veto, CodeQL zero-alert gate, non-root runtime or signed Dependabot governance. Upstream fixes that do not exist, require new packages, or fail qualification still block; this is not arbitrary-code autonomous remediation.

## Zero-advisory npm evidence and qualified transitive overrides

The npm job now fails on every advisory severity, not only HIGH/CRITICAL. Its independent evidence validator requires successful scanner exit, a supported non-error report, a substantive dependency inventory, complete numeric severity counts, consistent totals and an empty findings object. A low/moderate finding cannot be hidden by an exit-code threshold or misleading zero metadata. Missing reports, registry errors and malformed evidence are not clean scans. `npm run npm-security:selfcheck` exercises this evidence contract and the installed tooling compatibility contract on each supported CI runtime.

The glob/minimatch overrides intentionally qualify patched major lines while retaining the accepted Jest/Pact/Express/Supertest versions. Scoped semver overrides retain the separate major6 and major7 consumers. The lock contains glob14.0.9, minimatch11.0.18 and semver6.3.2/7.8.6; these are version floors within bounded major ranges, not permission for automatic arbitrary major upgrades. Regression tests cover synchronous/asynchronous Jest coverage discovery through test-exclude, literal matching, absolute exclusion beneath braced paths, supported-runtime semver checks and every nested locked copy. Independent Jest coverage, listener, Pact, container and security gates remain mandatory. Remove overrides only when upstream dependency ranges natively select patched versions and all of those contracts pass.

`dependency-lock-candidate` can generate an exact npm-toolchain lock candidate for dependency PRs or manual inspection. It records the input manifest, before/after lockfiles, exact checked-out head, SHA256 checksums, installed dependency tree and all-severity audit. It is read-only, disables lifecycle scripts and shared caching, does not receive secrets, and cannot publish a branch, approve or merge. Candidate evidence never replaces committed-lock qualification or signed-bot provenance. Reviewed lock changes must be committed normally and pass every exact-head gate. The candidate's successful audit is not proof that uncommitted changes have reached main.

Native GitHub Dependency Review remains separately diagnosed: an API403/404 is explicitly reported as degraded coverage, not represented as a successful dependency comparison. The zero-advisory npm gate and independent Trivy/CodeQL evidence do not erase that service/access limitation.

## Scanner update discovery and controller queues

CodeQL is pinned to the reviewed patched Action revision, and the native Actions update entry checks every calendar day at 09:00 America/New_York. Only `github/codeql-action/*` is excluded from the ordinary three-day stabilization cooldown. The npm and Docker discovery schedules, supported Node majors, immutable runtime image, verified Debian patch refresh and complete security qualifications remain unchanged.

The repository-owned scanner guard runs in the required CodeQL preparation and read-only governance self-tests. Its protected source rejects hidden or duplicate policy authority, disabled or redirected update discovery, broad cooldown bypass, weekday-only schedules, obsolete/mutable/mismatched scanner pins and controller queue drift. A future immutable scanner version is permitted above the security floor; no future version is automatically trusted merely because it was discovered.

Governance and Autofix retain their existing noncanceling mutex groups and now preserve up to 100 pending runs through native `queue: max`. This avoids replacing an already waiting valid wake with a later no-op. Scheduled reconciliation and fresh source/owner/qualification checks remain mandatory because queue capacity is bounded. No per-run mutex fork, approval bypass or additional credential is introduced.

Native Dependency Review access is still independently tracked in issue #121. An authenticated comparison refusal is not equivalent to a clean dependency diff, and successful npm, CodeQL or image scans do not restore that native service.
