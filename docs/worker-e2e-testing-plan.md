# cLEANsheet — Cloudflare Worker E2E Testing Plan (`monitor-worker` & `cloudflare-worker`)

> **Status:** `Complete (Phases 1–4 Shipped & Active in CI on 2026-12-04)`  
> **Companion Docs:** [Implementation Plan](./implementation-plan.md) · [arXiv Monitor Phase 1 & 2 Plan](./arxiv-monitor-phase1-plan.md) · [Implementation Architecture](./architecture.md) · [Engineering Premortem](./premortem.md)  
> **Target Workers:** [`monitor-worker/`](../monitor-worker/README.md) (`cleansheet-monitor`) · [`cloudflare-worker/`](../cloudflare-worker/README.md) (`cleansheet-worker`)

---

## 1. Problem Statement & Motivation

Several production regressions have slipped past the existing Node-only Vitest unit tests (`test/monitor-worker/*.test.ts` and `test/cloudflare-worker.test.ts`):

1. **Fake D1 vs. Real SQLite Migrations:** [`test/monitor-worker/workflow-and-admin.test.ts`](../test/monitor-worker/workflow-and-admin.test.ts) uses a ~200-line hand-rolled `makeInMemoryD1()` stub matching SQL strings via `sql.includes(...)`. It never executes [`monitor-worker/migrations/0001_init.sql`](../monitor-worker/migrations/0001_init.sql)–[`0003_dedup_and_notify_watermark.sql`](../monitor-worker/migrations/0003_dedup_and_notify_watermark.sql), so SQLite schema/query bugs (`COALESCE`, `COLLATE NOCASE`, `LEFT JOIN` filtering, date comparisons, `ON CONFLICT`) can silently pass tests.
2. **Untested Cloudflare Workflow Replay & Entrypoint Wiring:** Existing tests pass a no-op `runStep` closure in Node and never boot [`monitor-worker/src/cf-entry.ts`](../monitor-worker/src/cf-entry.ts) or [`DailyArxivMonitorWorkflow`](../monitor-worker/src/cf-workflow.ts) inside Cloudflare's real `workerd` runtime (where `step.do()` serialization, `step.sleep()` replay semantics, `scheduled()`, and `[[send_email]]` live).
3. **Untested Cross-Worker KV Contract:** Both `cleansheet-worker` and `cleansheet-monitor` share the `VERIFY_CACHE` KV namespace in production, yet they are never tested together against one shared KV store.
4. **Multi-Day Stateful Emailing & Deduplication Regressions:** Real regressions (`4db9b36`, `684604f`, `01efac5`, `509f220`) involved multi-day state transitions — duplicate discovery emails on arXiv `v2+` or commit-pinned URLs, false same-run/pre-discovery Friday impact alerts, suboptimal multi-repo digest ranking, and Cloudflare cron day-of-week syntax (`1-5` vs `MON-FRI`).

---

## 2. Architectural Choice (Why Official `workerd` / Miniflare, No Third-Party Emulators)

Every Cloudflare binding used by cLEANsheet's two Workers is **100% locally supported offline** in Cloudflare's official open-source `workerd` + Miniflare stack — with zero Cloudflare account, zero credentials, and zero network calls required in CI:

| Binding | Worker(s) | Local `workerd` / Miniflare Support |
| :--- | :--- | :--- |
| **Workers Runtime (`workerd`)** | Both | Real production C++ runtime |
| **D1 (`MONITOR_DB`)** | `monitor-worker` | Real SQLite with `migrations/*.sql` |
| **R2 (`SNAPSHOT_BUCKET`)** | `monitor-worker` | Local object store |
| **KV (`VERIFY_CACHE`)** | Shared across both | Shared local KV namespace |
| **Workflows (`MONITOR_WORKFLOW`)** | `monitor-worker` | Real `DailyArxivMonitorWorkflow` with `introspectWorkflow` + `disableSleeps()` |
| **Email Sending (`EMAIL`)** | `monitor-worker` | Local simulated delivery (zero real emails sent; payloads inspectable) |
| **Cron Triggers (`scheduled`)** | `monitor-worker` | Dispatchable locally + static `wrangler.toml` config guard |

**Why `@cloudflare/vitest-plugin` + `@msw/cloudflare` (instead of `createTestHarness()` or third-party emulators):**
- External URLs in `monitor-worker` (`https://oaipmh.arxiv.org/oai`, `https://api.github.com/...`, `https://raw.githubusercontent.com/...`, `https://generativelanguage.googleapis.com/...`) are hardcoded. Running tests inside `workerd` via `@cloudflare/vitest-plugin` lets `@msw/cloudflare` intercept those exact `https://` URLs with **zero production code changes** and `onUnhandledRequest: 'error'` offline guarantees.
- Third-party tools (`cf-api-sim`, `localflare`) are skipped: cLEANsheet does not call the Cloudflare `/client/v4` management API, and Wrangler's native Local Explorer (`/cdn-cgi/local/explorer`) supersedes third-party local dashboards.

---

## 3. Execution Phases & Progress Tracker

| Phase | Status | Scope & Acceptance Criteria |
| :---: | :---: | :--- |
| **Phase 1** | **Done** | **Real `workerd` Vitest E2E Harness:** Added `@cloudflare/vitest-plugin`, `@msw/cloudflare`, `msw`, and pinned `wrangler` devDependencies; created [`vitest.workers.config.ts`](../vitest.workers.config.ts) booting `monitor-worker` in real local `workerd` with `readD1Migrations(...)`; added migration loader, strict offline MSW v3 fixtures (`onUnhandledFrame: 'error'`), and captured `EMAIL.send` assertions in [`test/workers/helpers.ts`](../test/workers/helpers.ts) + [`test/workers/harness-smoke.test.ts`](../test/workers/harness-smoke.test.ts); added `npm run test:workers` (`3/3` smoke tests passing in `~2.2s`, including `DailyArxivMonitorWorkflow` via `scheduled()` + `disableSleeps()`). |
| **Phase 2** | **Done** | **Multi-Day Stateful E2E Scenarios (`test/workers/`):** Implemented all 6 E2E scenarios across [`daily-pipeline-and-reconcile.test.ts`](../test/workers/daily-pipeline-and-reconcile.test.ts), [`multi-day-dedup-and-impact.test.ts`](../test/workers/multi-day-dedup-and-impact.test.ts), and [`schedule-resilience-and-guards.test.ts`](../test/workers/schedule-resilience-and-guards.test.ts) (`4/4` files, `12/12` real-`workerd` E2E tests passing in `~3.7s`), covering real `DailyArxivMonitorWorkflow` execution, D1/R2/`/feed.json` privacy boundary, `/s/:shortId` redirects, cross-worker `cloudflare-worker` ↔ `monitor-worker` `VERIFY_CACHE` KV reconciliation, multi-day v1/v2/v3 email-once dedup + commit-pinned URL dedup + quality ranking, Friday impact-check same-run exclusion & one-time watermark, quiet-day vs. Friday heartbeat, non-fatal Gemini/GitHub 500 isolation, `wrangler.toml` `MON-FRI` cron guard, `/admin/*` Bearer auth, and `dryRun`/`skipEmail` zero-email guarantees. |
| **Phase 3** | **Done** | **CI Integration & Local Explorer Docs:** Wired `npm run test:workers` into `npm run check` ([`package.json`](../package.json)) and [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) (runs 100% offline in `~3.7s`); documented `npm run test:workers` and `wrangler dev --local` + `/cdn-cgi/local/explorer` trace & D1 inspection in [`monitor-worker/README.md`](../monitor-worker/README.md) and root [`README.md`](../README.md). |
| **Phase 4** | **Done** | **Retired Brittle `makeInMemoryD1()` Stub:** Ported remaining integration coverage (`POST /admin/seed` with legacy `2.0.0` KV + idempotency, `POST /admin/check-impact` & `GET /admin/impact` + non-material Silver warning-drop guard, `/feed.json` query filters/hidden isolation & `/s/:shortId` error codes, pre-discovery-HEAD commit-pinned guard, and cross-paper same-repo dedup) into [`test/workers/admin-seed-and-filters.test.ts`](../test/workers/admin-seed-and-filters.test.ts) (`5/5` files, `16/16` real-`workerd` E2E tests passing in `~4.4s`); extracted mock-free pure helper unit tests (`computeImpactDelta`, `isMaterialImpactUpgrade`, `shouldNotifyImpactImprovement`, `compareDigestCandidatePriority`) into [`test/monitor-worker/impact-and-ranking.test.ts`](../test/monitor-worker/impact-and-ranking.test.ts); deleted the legacy `1,587`-line `test/monitor-worker/workflow-and-admin.test.ts` (and its `~290`-line `makeInMemoryD1()` SQL stub). |

---

## 4. Detailed Scenario Matrix (Phase 2)

1. **Full Daily Run (`DailyArxivMonitorWorkflow` + Email + Public Endpoints)**
   - Trigger via `scheduled()` (and `POST /admin/run`), introspecting `MONITOR_WORKFLOW` with `disableSleeps()`.
   - Verify real D1 tables (`monitor_runs`, `feed_entries`, `operator_triage`) and R2 `SnapshotV1` JSON.
   - Verify `GET /feed.json` returns public fields only (zero `operator_triage` / email / contact-hint leakage) and `GET /s/:shortId` returns `302` to the commit-pinned scorecard URL.
   - Verify captured operator digest email has exact recipients, subject, Verified Gold card, rich-HTML outreach draft, zero em-dashes, and valid links.
2. **Cross-Worker Clean-Room Reconciliation (`cloudflare-worker` ↔ `monitor-worker`)**
   - `monitor-worker` audits a Gold repo and dispatches `verify.yml` (entry enters `queued` in D1).
   - `cloudflare-worker` handles authenticated `POST /verify/record` writing `DynamicAttestationV2` into shared `VERIFY_CACHE` KV.
   - `monitor-worker` reconciles the queued entry from shared KV, upgrades D1 + R2 to `verified_gold`, and sends the Verified Gold digest email.
3. **Multi-Day "Email Once" Deduplication & Quality Ranking**
   - Day 1 discovers `arXiv:2612.10001v1` → sends 1 digest email and stamps `digest_emailed_at`.
   - Day 2 sees `v2` at the same commit AND `v3` at a newer commit, plus a paper linking both a commit-pinned URL and root repo URL (or two repos with different verification tiers) → `feed_entries` updates cleanly, **0 duplicate discovery emails** are sent for already-emailed papers/repos, and multi-repo papers select the strongest verification tier.
4. **Friday Impact Check & One-Time Upgrade Watermark**
   - Same-run Friday discovery of a Bronze repo does **not** emit a false same-run impact alert.
   - Next Friday after the repo pushes a commit clearing `sorry` (Bronze → Gold) emits **1** *"Author Improvements Detected"* banner and records `last_notified_commit_sha`.
   - Subsequent Friday with no further material upgrade emits **0** repeat impact alerts.
5. **Quiet Day vs. Friday Heartbeat & Non-Fatal Downstream Failures**
   - Mon–Thu with 0 new papers → **0 emails sent**.
   - Friday with 0 new papers → **1 heartbeat email sent**.
   - Gemini role-tagger HTTP 500 or impact-check GitHub HTTP 500 does not fail the run or block digest delivery.
6. **Configuration & Safety Guards**
   - Parses `monitor-worker/wrangler.toml` to verify cron uses named weekdays (`MON-FRI`) and rejects numeric day ranges like `1-5`.
   - Verifies `/admin/*` rejects missing/invalid `Authorization: Bearer` tokens with `401`.
   - Verifies `dryRun: true` and `skipEmail: true` guarantee `0` calls to `EMAIL.send`.

---

## 5. Phase 4 Detailed Execution Plan (Retire `makeInMemoryD1()` & Slim Legacy Suite)

### 5.1 Current State Audit
[`test/monitor-worker/workflow-and-admin.test.ts`](../test/monitor-worker/workflow-and-admin.test.ts) is **`1,587` lines** long, of which lines `48–337` (`~290` lines) implement `makeInMemoryD1()` — a hand-rolled SQL parser using `if (sql.includes('...'))` checks. Every D1 query change in `monitor-worker/src/` currently requires maintaining this fake SQL interpreter in parallel, even though `test/workers/` executes the same SQL against real SQLite D1 migrations.

Other files under `test/monitor-worker/` should be **kept as-is**:
- `arxiv-oai-and-screen.test.ts`, `email-digest.test.ts`, `pregate-and-scaffold.test.ts`, `role-tagger.test.ts` — pure unit tests with zero D1 mocks.
- `github-discover-and-static.test.ts` (`L187`) and `dynamic-dispatch-and-reconcile.test.ts` (`L206`, `L300`, `L354`) — small single-query unit spies/stubs (not a SQL engine); leave untouched.

### 5.2 Coverage Audit of the 8 Tests in `workflow-and-admin.test.ts`

| Legacy Test in `workflow-and-admin.test.ts` | Status in `test/workers/` | Action in Phase 4 |
| :--- | :--- | :--- |
| 1. OAI harvest → repo audit → `verify.yml` dispatch → KV reconcile → digest (`L340`) | Covered in [`daily-pipeline-and-reconcile.test.ts`](../test/workers/daily-pipeline-and-reconcile.test.ts) | Delete after Phase 4 porting |
| 2. `/admin/*` Bearer auth & Workflow trigger on `/admin/run` + `scheduled()` (`L495`) | Covered in [`daily-pipeline-and-reconcile.test.ts`](../test/workers/daily-pipeline-and-reconcile.test.ts) & [`schedule-resilience-and-guards.test.ts`](../test/workers/schedule-resilience-and-guards.test.ts) | Delete after Phase 4 porting |
| 3. `GET /s/:shortId` 302 redirects & CORS `GET /feed.json` privacy boundary (`L531`) | Partially covered (happy path + privacy boundary done; query filters & error codes missing) | **Port filter/error assertions** (`?status=`, `?role=`, `?category=`, invalid filter `400`, shortId `400`/`404`) |
| 4. T17: idempotent `POST /admin/seed` from legacy `2.0.0` `VERIFY_CACHE` KV without re-emailing (`L640`) | **Not yet ported** | **Port to `test/workers/`** |
| 5. T18: `POST /admin/check-impact` & `GET /admin/impact?onlyImproved=true` + pure `computeImpactDelta` (`L823`) | Partially covered (Friday pipeline done; direct admin impact endpoints & non-material delta guard missing) | **Port admin impact endpoints & non-material delta test** to `test/workers/`; extract pure `computeImpactDelta` unit test to Node |
| 6. T21: suppress repeat discovery emails across `v2+` / new commits / same repo (`L964`) | Covered in [`multi-day-dedup-and-impact.test.ts`](../test/workers/multi-day-dedup-and-impact.test.ts) | Delete after Phase 4 porting |
| 7. T21: one-time Friday material upgrade banner + pure `isMaterialImpactUpgrade` / `shouldNotifyImpactImprovement` (`L1106`) | E2E covered in [`multi-day-dedup-and-impact.test.ts`](../test/workers/multi-day-dedup-and-impact.test.ts); pure helper matrix still in Node | Extract pure helper unit assertions to Node; delete fake-D1 portion |
| 8. Regression: same-run & **pre-discovery-HEAD** commit-pinned impact check + `compareDigestCandidatePriority` (`L1346`) | Same-run & batch ranking covered in [`multi-day-dedup-and-impact.test.ts`](../test/workers/multi-day-dedup-and-impact.test.ts); **pre-discovery-HEAD** case & pure comparator unit test still in Node | **Port pre-discovery-HEAD case** to `test/workers/`; extract pure `compareDigestCandidatePriority` unit test to Node |

### 5.3 Concrete Step-by-Step Checklist (~15–20 min, net ~`-1,200` LOC)

1. **Port the 3 remaining integration behaviors into `test/workers/`** (new file `test/workers/admin-seed-and-filters.test.ts` or extending existing `test/workers/*.test.ts`, ~150–200 lines):
   - **T17 `POST /admin/seed` (legacy `2.0.0` KV + idempotency):** Pre-populate `VERIFY_CACHE` with a `result:v2:2.0.0:...` passing attestation, call `POST /admin/seed` with Bearer auth, verify `seededCount: 1`, `dynamic_status = 'verified_gold'`, `digest_emailed_at IS NOT NULL` (never re-emailed on subsequent `/admin/run`), and a second `POST /admin/seed` returns `skippedCount: 1` (plus `forceUpdate: true` path).
   - **T18 `POST /admin/check-impact` & `GET /admin/impact` + non-material delta guard:** Verify `POST /admin/check-impact` records a minor commit change (e.g., warning count `2 → 1` while staying `Silver`) in `repo_impact_checks` and exposes it via `GET /admin/impact?onlyImproved=true`, while a Friday run does **not** emit a material-upgrade digest banner for that non-material delta.
   - **Public route filters/errors + pre-discovery-HEAD commit-pinned guard:**
     - `GET /feed.json?status=verified_gold&role=...&category=...` returns filtered results; unsupported `status` or `role` returns `400`.
     - `GET /s/bad!` returns `400`; `GET /s/deadbeef99` returns `404`.
     - Paper discovered with an older commit-pinned URL while default-branch `HEAD` is already at a newer `Gold` commit before discovery does **not** produce a false same-run/pre-discovery impact improvement alert.
2. **Extract mock-free pure unit assertions into `test/monitor-worker/impact-and-ranking.test.ts`** (~100 lines, runs in Node Vitest with zero D1/R2/KV stubs):
   - `computeImpactDelta`
   - `isMaterialImpactUpgrade`
   - `shouldNotifyImpactImprovement`
   - `compareDigestCandidatePriority`
3. **Delete [`test/monitor-worker/workflow-and-admin.test.ts`](../test/monitor-worker/workflow-and-admin.test.ts)** (removes `makeInMemoryD1()` and `1,587` lines of redundant fake-D1 scaffolding).
4. **Verify & close out docs:**
   - Run full `npm run check` (`lint`, `typecheck`, `test`, `test:workers`, `build`, `build:cli`) and confirm zero errors and no drop in behavioral coverage.
   - Mark **Phase 4 Done** in this document and update [`docs/implementation-plan.md`](./implementation-plan.md) & [`docs/arxiv-monitor-phase1-plan.md`](./arxiv-monitor-phase1-plan.md) (`T22` 100% resolved).
   - Commit cleanly to `main`.
