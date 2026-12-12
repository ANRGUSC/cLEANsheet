# cLEANsheet — arXiv Monitor Phase 1 Implementation Plan (Phase 2–Ready)

> **Status:** `Live in Production (P1-M0 – P1-M6 Complete; T1–T20 Resolved; Phase 2 Public Feed & Showcase Live; Phase 3a Verified Gold Auto-Outreach + Inbound Dual Forwarding Live on 2026-12-11)`  
> **Parent Proposal:** [arXiv Monitoring Bot & Live Feed Proposal](./arxiv-monitor-proposal.md)  
> **Companion Docs:** [Product Description](./product-description.md) · [Implementation Architecture](./architecture.md) · [Implementation Plan](./implementation-plan.md) · [Engineering Premortem](./premortem.md)  
> **Reused Infrastructure:** [Cloudflare Worker README](../cloudflare-worker/README.md) · [Verify Gatekeeper](../cloudflare-worker/src/verify.ts) · [`src/core/`](../src/core/index.ts) · [`src/core/dynamic/`](../src/core/dynamic/index.ts) · [`verify.yml`](../.github/workflows/verify.yml) · [`ANRGUSC/lean-engineering-study`](https://github.com/ANRGUSC/lean-engineering-study)

---

## 1. Locked-In Design Decisions

The following choices anchor Phase 1 and pre-wire Phase 2 (live public feed) and Phase 3 (optional assisted outreach) with **zero future schema migrations**:

| # | Decision Area | Locked Choice |
| :-: | :--- | :--- |
| **D1** | **Email Domain & Transport** | **Cloudflare Email Service (`[[send_email]]`) + Inbound Email Routing** on existing Cloudflare DNS domain **`scotthmoeller.com`** (`cleansheet@scotthmoeller.com`, delivering daily operator digests, BCC copies, and dual-forwarded inbound replies to both `scott.h.moeller@gmail.com` and `bkrishna@usc.edu`, with automated positive-only outreach enabled strictly for high-confidence `Verified Gold` repos). |
| **D2** | **Storage Stack (Phase 2 Ready)** | **Cloudflare D1 (SQLite) + Cloudflare R2** snapshots (`cleansheet-snapshot.v1.json`) with strictly separated public-safe (`feed_entries`) and operator-private (`operator_triage`) tables, plus shared read access to the existing `VERIFY_CACHE` KV namespace (`a7b28012e57442979a7cd6e0a93689d4`). |
| **D3** | **Clean-Room Build Policy (`>15k` LoC)** | **Bot-only `≤ 50,000` owned LoC ceiling** via `force_bypass_pregate: true` on `.github/workflows/verify.yml` `workflow_dispatch` (preserving `15 min` runner timeout, `max-parallel: 2`, and a dedicated daily bot quota of `15`/UTC day). Public `POST /verify` stays strictly at `≤ 15,000` owned LoC. Repos `> 50,000` LoC are cleanly labeled `static_only_over_cap`. |
| **D4** | **Category Scope & Role Tagging** | **All 15 study categories** (`eess.SY`, `eess.SP`, `eess.IV`, `eess.AS`, `math.OC`, `math.DS`, `physics.flu-dyn`, `cs.CE`, `cs.IT`, `cs.NI`, `cs.DC`, `cs.CR`, `cs.RO`, `cs.GT`, `cs.PF`). Discovery, repo verification, static grading, and clean-room builds are **100% deterministic / zero-LLM**. An **optional, non-blocking LLM `role_4way` tagger** tags `eng_algorithmic_proof` / `operational_system_fv` / `pure_math_or_tcs` / `meta_formalization_system` (gracefully falling back to `unclassified` if unconfigured or timed out). |
| **D5** | **Worker Deployment Topology** | **Separate Cloudflare Worker** in `monitor-worker/` (`name = "cleansheet-monitor"`), importing [`src/core/`](../src/core/index.ts) and sharing `VERIFY_CACHE` KV + `ANRGUSC` GitHub App secrets. Leaves live user-facing [`cloudflare-worker/`](../cloudflare-worker/) (`cleansheet-worker`) isolated and untouched during bot iteration. |

---

## 2. End-to-End Architecture & Phase 2 Plug-In Boundary

```mermaid
flowchart TD
    Cron["CF Cron Trigger<br/>0 3 * * 1-5 (Mon–Fri 03:00 UTC)"] --> WF["CF Workflow:<br/>DailyArxivMonitorWorkflow"]
    WF --> S1["Step 1: OAI-PMH Harvest<br/>(oaipmh.arxiv.org, ≥4s step.sleep)"]
    S1 --> S2["Step 2: Deterministic Screen<br/>(Title/Abstract/Comments + Bounded e-print)"]
    S2 --> S3["Step 3: GitHub Repo Gate & SHA Pin<br/>(lean-toolchain check, blocklist, attribution)"]
    S3 --> S4["Step 4: Worker Static Audit<br/>(src/core/ analyzeSnapshot + .tex)"]
    S4 --> S5["Step 5: Optional Role Tagger<br/>(Non-blocking 4-way LLM tag)"]
    S5 --> S6["Step 6: Clean-Room Dispatch<br/>(verify.yml, ≤50k LoC, max 15/day)"]
    S6 --> GHA["GitHub Actions verify.yml<br/>($0/min Docker + Sigstore)"]
    GHA -->|"POST /verify/record"| KV["Shared VERIFY_CACHE KV"]
    KV --> S7["Step 7: Bounded Reconciliation<br/>(step.sleep poll + R2 snapshot merge)"]
    S7 --> D1["Cloudflare D1<br/>(feed_entries | operator_triage)"]
    S7 --> R2["Cloudflare R2<br/>(Immutable cleansheet-snapshot.v1.json)"]
    D1 --> S8["Step 8: Daily Operator Digest<br/>(CF Email Service: scotthmoeller.com)"]

    D1 -.->|"Phase 2 (Zero Migration)"| P2API["Read-Only Public API<br/>GET /feed.json · /feed.xml · /feed/stats.json"]
    R2 -.->|"Phase 2 (Zero Migration)"| P2Snap["GET /snapshot/:key"]
    P2API -.-> P2UI["GitHub Pages Live Feed UI<br/>anrgusc.github.io/cLEANsheet/"]
```

### Why Clean-Room Integration Requires Zero Changes to `cleansheet-worker`
1. `verify.yml` already POSTs completed Sigstore-attested reports to `${VITE_WORKER_URL}/verify/record`, which writes permanently into **`VERIFY_CACHE` KV** (`result:<owner>/<repo>@<sha>[::subdir]`).
2. Because `monitor-worker` binds to the **same `VERIFY_CACHE` KV namespace**, its Workflow simply checks `VERIFY_CACHE` via `buildDynamicCacheKey(...)` after bounded `step.sleep('3 minutes')` intervals, merges the verified dynamic result into D1 + R2, and **simultaneously warms the live web app cache** so every permalink in the digest and Phase 2 feed displays **`cLEANsheet Verified Gold`** instantaneously.

---

## 3. Phase 2–Ready Data Contracts (Built in Phase 1)

### 3.1 Cloudflare D1 Schema (`monitor-worker/migrations/0001_init.sql`)

Strict separation ensures Phase 2 public endpoints **only ever query `feed_entries` and `monitor_runs`**, never touching `operator_triage` or `outreach_suppressions`:

```sql
-- 1. Operational run telemetry & polite OAI-PMH high-water cursor
CREATE TABLE monitor_runs (
  run_id                TEXT PRIMARY KEY,
  started_at            TEXT NOT NULL,
  finished_at           TEXT,
  status                TEXT NOT NULL, -- 'running' | 'completed' | 'partial' | 'failed'
  oai_from_date         TEXT NOT NULL,
  oai_until_date        TEXT NOT NULL,
  records_scanned       INTEGER NOT NULL DEFAULT 0,
  candidates_screened   INTEGER NOT NULL DEFAULT 0,
  fulltext_fetches      INTEGER NOT NULL DEFAULT 0,
  repos_audited         INTEGER NOT NULL DEFAULT 0,
  builds_dispatched     INTEGER NOT NULL DEFAULT 0,
  builds_reconciled     INTEGER NOT NULL DEFAULT 0,
  digest_sent_at        TEXT,
  error_summary         TEXT
);

-- 2. PUBLIC-SAFE TABLE (sole source for Phase 2 GET /feed.json, /feed.xml, /feed/stats.json)
CREATE TABLE feed_entries (
  id                        TEXT PRIMARY KEY, -- sha256(arxiv_id|version|owner/repo|sha|subdir)
  arxiv_id                  TEXT NOT NULL,    -- base ID without version, e.g. '2612.01234'
  arxiv_version             INTEGER NOT NULL, -- 1, 2, 3...
  is_retroactive_addition   INTEGER NOT NULL DEFAULT 0, -- 1 if v2+ first introducing Lean repo
  submitted_at              TEXT NOT NULL,    -- ISO-8601 v1 submission date
  updated_at                TEXT NOT NULL,    -- ISO-8601 latest version date
  discovered_at             TEXT NOT NULL,    -- ISO-8601 UTC when bot discovered this artifact
  primary_category          TEXT NOT NULL,
  categories_json           TEXT NOT NULL,    -- JSON string[]
  title                     TEXT NOT NULL,
  authors_json              TEXT NOT NULL,    -- JSON string[] (CC0 arXiv metadata only, NO emails)
  repo_owner                TEXT NOT NULL,
  repo_name                 TEXT NOT NULL,
  commit_sha                TEXT NOT NULL,    -- pinned 40-char hex SHA
  subdir                    TEXT NOT NULL DEFAULT '',
  lean_toolchain            TEXT,
  owned_loc                 INTEGER NOT NULL DEFAULT 0,
  owned_lean_files          INTEGER NOT NULL DEFAULT 0,
  paradigm                  TEXT,             -- P0..P4 from src/core
  static_tier               TEXT NOT NULL,    -- 'Gold' | 'Silver' | 'Bronze' | 'Incomplete'
  static_summary_json       TEXT NOT NULL,    -- compact category pass/warn/fail + counts
  dynamic_status            TEXT NOT NULL,    -- 'verified_gold' | 'build_failed' | 'axiom_failed' | 'queued' | 'skipped_pregate' | 'static_only_over_cap' | 'runner_failed'
  dynamic_verifier_version  TEXT,
  checked_theorems          INTEGER,
  axiom_clean               INTEGER,          -- 0 | 1 | NULL
  attestation_url           TEXT,             -- GitHub Actions / Sigstore run URL
  permalink_url             TEXT NOT NULL,    -- https://anrgusc.github.io/cLEANsheet/?repo=...&ref=...&arxiv=...
  snapshot_r2_key           TEXT NOT NULL,    -- snapshots/{arxiv_id}/v{ver}/{sha12}-{subdirHash8}.v1.json
  role_4way                 TEXT NOT NULL DEFAULT 'unclassified',
  role_confidence           REAL,
  role_model                TEXT,
  visibility                TEXT NOT NULL DEFAULT 'public', -- 'public' | 'hidden'
  UNIQUE(arxiv_id, arxiv_version, repo_owner, repo_name, commit_sha, subdir)
);

CREATE INDEX idx_feed_discovered ON feed_entries(visibility, discovered_at DESC);
CREATE INDEX idx_feed_category   ON feed_entries(visibility, primary_category, submitted_at DESC);
CREATE INDEX idx_feed_role       ON feed_entries(visibility, role_4way, dynamic_status);
CREATE INDEX idx_feed_arxiv      ON feed_entries(arxiv_id, arxiv_version);

-- 3. OPERATOR-PRIVATE TABLE (NEVER exposed by Phase 2 public endpoints)
CREATE TABLE operator_triage (
  entry_id              TEXT PRIMARY KEY REFERENCES feed_entries(id) ON DELETE CASCADE,
  first_digest_run_id   TEXT,
  digest_emailed_at     TEXT,
  attribution_score     REAL NOT NULL DEFAULT 0,
  attribution_signals   TEXT NOT NULL DEFAULT '{}', -- JSON explanation of why repo matched paper
  draft_outreach_kind   TEXT, -- 'celebrate_verified_gold' | 'surgical_packaging_tip' | 'review_manually' | 'skip'
  draft_email_subject   TEXT,
  draft_email_body      TEXT,
  operator_status       TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'sent' | 'dismissed'
  debug_notes           TEXT
);

-- 4. PHASE 3–READY OPT-OUT SUPPRESSION TABLE
CREATE TABLE outreach_suppressions (
  target_hash           TEXT PRIMARY KEY, -- sha256(lowercase email or 'repo:owner/repo')
  target_type           TEXT NOT NULL,    -- 'email' | 'repo'
  created_at            TEXT NOT NULL,
  reason                TEXT
);
```

### 3.2 Immutable R2 Snapshot Contract (`cleansheet-snapshot.v1.json`)

Stored at `snapshots/<arxiv_id>/v<version>/<sha12>-<subdirHash8>.v1.json`:
```json
{
  "schemaVersion": "cleansheet-snapshot.v1",
  "capturedAt": "2026-12-02T03:42:10Z",
  "arxiv": {
    "id": "2612.01234",
    "version": 1,
    "title": "...",
    "authors": ["..."],
    "primaryCategory": "math.OC",
    "categories": ["math.OC", "eess.SY"],
    "submittedAt": "2026-12-01T18:22:00Z",
    "updatedAt": "2026-12-01T18:22:00Z",
    "isRetroactiveAddition": false
  },
  "target": {
    "owner": "author",
    "repo": "repo-name",
    "commitSha": "0123456789abcdef0123456789abcdef01234567",
    "subdir": ""
  },
  "role4way": {
    "label": "eng_algorithmic_proof",
    "confidence": 0.94,
    "model": "gemini-2.5-flash"
  },
  "staticReport": { "...": "Full cleansheet-report.v1.json from src/core" },
  "dynamicAttestation": null
}
```
*(When the GitHub Actions clean-room build completes, Step 7 updates `dynamicAttestation` in-place once and freezes the snapshot.)*

### 3.3 Phase 2 Plug-In Surface (Zero Re-Work Needed Later)
Once Phase 1 is running for 1–2 weeks and data quality looks great, Phase 2 only needs to add:
1. Read-only CORS-enabled endpoints on `monitor-worker` (cached at Cloudflare edge for 5–15 min):
   - `GET /feed.json?category=...&role=...&status=...&limit=50&cursor=...`
   - `GET /feed.xml` (Atom/RSS 2.0 feed of new verified/audited Lean engineering preprints)
   - `GET /feed/stats.json` (monthly longitudinal counts by category, role, tier, and verified rate)
   - `GET /snapshot/:id` (streams public-safe R2 JSON snapshot)
2. A lightweight GitHub Pages tab/view on `anrgusc.github.io/cLEANsheet/` rendering the feed with neutral non-shaming status pills and 1-click "Open Full Scorecard" + "Copy Verified Gold Badge" buttons.

---

## 4. Wrangler Configuration Blueprint (`monitor-worker/wrangler.toml`)

```toml
name = "cleansheet-monitor"
main = "src/index.ts"
compatibility_date = "2026-11-01"

[triggers]
# Mon-Fri 03:00 UTC (~2h after arXiv's Sun-Thu evening US Eastern daily announcement)
crons = ["0 3 * * 1-5"]

[vars]
ARXIV_CATEGORIES = "eess.SY,eess.SP,eess.IV,eess.AS,math.OC,math.DS,physics.flu-dyn,cs.CE,cs.IT,cs.NI,cs.DC,cs.CR,cs.RO,cs.GT,cs.PF"
VERIFY_DISPATCH_REPO = "ANRGUSC/cLEANsheet"
VERIFY_WORKFLOW_REF = "main"
CLEANSHEET_WEB_URL = "https://anrgusc.github.io/cLEANsheet/"
BOT_MAX_OWNED_LOC = "50000"
BOT_MAX_DAILY_BUILDS = "15"
BOT_MAX_DAILY_FULLTEXT_FETCHES = "15"
DIGEST_FROM = "cLEANsheet Monitor <cleansheet@scotthmoeller.com>"
ROLE_TAGGER_ENABLED = "true"

[[workflows]]
name = "daily-arxiv-monitor"
binding = "MONITOR_WORKFLOW"
class_name = "DailyArxivMonitorWorkflow"

[[kv_namespaces]]
binding = "VERIFY_CACHE"
id = "a7b28012e57442979a7cd6e0a93689d4"

[[d1_databases]]
binding = "MONITOR_DB"
database_name = "cleansheet-monitor-db"
database_id = "<provisioned-in-P1-M0>"

[[r2_buckets]]
binding = "SNAPSHOT_BUCKET"
bucket_name = "cleansheet-monitor-snapshots"

[[send_email]]
name = "EMAIL"
```

**Secrets (`wrangler secret put` in `monitor-worker/`):**
- `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY` *(reusing existing `ANRGUSC` GitHub App)*
- `OPERATOR_EMAIL` *(recipient address for the daily digest)*
- `ADMIN_TOKEN` *(protects manual `POST /admin/run` and `GET /admin/runs` debugging routes)*
- `ROLE_TAGGER_API_KEY` *(optional; if omitted, role tagger gracefully records `unclassified`)*

---

## 5. Step-by-Step Phase 1 Execution Plan (`P1-M0` – `P1-M6`)

### `P1-M0` — Minimal Core/Workflow Hooks & Worker Scaffold
**Goal:** Prepare the two tiny, backwards-compatible hooks in existing code and bootstrap `monitor-worker/` with D1 migrations and tests.

**Deliverables:**
1. **Parameterized LoC ceiling in [`src/core/dynamic/index.ts`](../src/core/dynamic/index.ts):**
   - Extend `evaluateStaticPreGate(report, options?: { maxOwnedLoc?: number })` defaulting to `COMPACT_AUDIT_CEILING_LOC` (`15_000`). Existing callers (`cloudflare-worker/`, CLI, tests) remain 100% unchanged.
2. **Trusted `workflow_dispatch` pre-gate override in [`.github/workflows/verify.yml`](../.github/workflows/verify.yml):**
   - Add optional `force_bypass_pregate` (`type: boolean`, `default: false`) input to `workflow_dispatch.inputs` (matching `workflow_call.inputs` on line 26). Public `POST /verify` in `cloudflare-worker/` continues to never pass it; only the `ANRGUSC`-authenticated `monitor-worker` passes `force_bypass_pregate: true` when `15_000 < ownedLoc <= 50_000` and all soundness/packaging gates pass.
3. **Scaffold `monitor-worker/`:**
   - `monitor-worker/wrangler.toml`, `monitor-worker/tsconfig.json`, `monitor-worker/migrations/0001_init.sql`, `monitor-worker/README.md`, and Vitest test wiring (`test/monitor-worker/`).
4. **Cloudflare provisioning checklist (one-time manual setup):**
   - Onboard **`scotthmoeller.com`** in Cloudflare Dashboard → **Compute → Email Service → Email Sending** (auto-provisions `cf-bounce` MX, SPF, DKIM, DMARC).
   - Run `wrangler d1 create cleansheet-monitor-db`, `wrangler r2 bucket create cleansheet-monitor-snapshots`, and apply `0001_init.sql`.

**Verification:** `npm run check` passes with zero regressions to existing 73+ unit tests, web build, and CLI build; new unit tests verify `evaluateStaticPreGate(report, { maxOwnedLoc: 50_000 })` allows `35k` LoC while rejecting `55k` LoC and still rejecting `sorry`/missing toolchain.

---

### `P1-M1` — Polite OAI-PMH Harvester & Deterministic Candidate Screener
**Goal:** Port the study's battle-tested arXiv OAI-PMH harvesting and deterministic Lean screening logic into pure, testable TypeScript modules under `monitor-worker/src/arxiv/`.

**Deliverables:**
1. **`monitor-worker/src/arxiv/oai.ts`:**
   - Queries `https://oaipmh.arxiv.org/oai?verb=ListRecords&metadataPrefix=arXivRaw&set=...&from=...&until=...` with compliant `User-Agent: cLEANsheet-Monitor/1.0 (+https://github.com/ANRGUSC/cLEANsheet; mailto:cleansheet@scotthmoeller.com)`.
   - Handles `resumptionToken` pagination, `503 Retry-After` / `429` exponential backoff, and lightweight XML parsing (no heavy DOM dependency; clean regex/streaming XML tag extractor tested against real `arXivRaw` XML fixtures).
   - Parses `id`, `categories`, `title`, `authors`, `abstract`, `comments`, and `<version version="vN"><date>...</date></version>` so we reliably detect **v1 vs. retroactive `v2`/`v3` revisions**.
   - Filters strictly to the 15 target categories and deduplicates papers cross-listed across multiple target sets in the same run.
2. **`monitor-worker/src/arxiv/screen.ts`:**
   - Ports the high-precision deterministic regexes from [`ANRGUSC/lean-engineering-study/src/patterns.py`](https://github.com/ANRGUSC/lean-engineering-study/blob/main/src/patterns.py) (distinguishing `Lean 4`, `Mathlib`, `formalized in Lean`, `lake build`, etc. from false positives like "lean manufacturing" / "lean startup" / "lean on").
   - Extracts candidate GitHub repository URLs (`github.com/owner/repo` and `/tree/<ref>/<subdir>`) from `abstract` and `comments`.
   - **Bounded polite full-text fallback:** Only when metadata has a *strong* Lean 4 signal (`lean4_strong_match`) **and** zero GitHub URLs in abstract/comments, fetches `/e-print/:id` (or `/html/:id`)—capped at `BOT_MAX_DAILY_FULLTEXT_FETCHES = 15`/day with `≥ 4s` pacing—to recover repository links from the paper body.

**Verification:** Unit tests using real `arXivRaw` XML fixtures (including multi-version retroactive `v2` papers, cross-listed papers, "lean manufacturing" negatives, and `/tree/main/lean` URL extraction).

---

### `P1-M2` — GitHub Repo Verification, Attribution Guard & Worker Static Audit
**Goal:** Achieve near-100% precision with zero LLM tokens by validating candidate GitHub repos live and running `src/core/` static grading inside `monitor-worker`.

**Deliverables:**
1. **`monitor-worker/src/github/discover.ts`:**
   - Reuses [`cloudflare-worker/src/github-app.ts`](../cloudflare-worker/src/github-app.ts) (shared utility or thin copy) for `5,000 req/hr` read-only GitHub App auth.
   - **Upstream / baseline blocklist:** Drops known shared libraries & tooling (`leanprover-community/*`, `leanprover/*`, `lean-dojo/*`, `google-deepmind/*`, `openai/*`, etc.) unless the repo name clearly matches paper-specific keywords.
   - **SHA pinning & tree inspection:** Resolves repo default branch → immutable **40-char `commit_sha`**, fetches recursive Git tree, and confirms presence of `lean-toolchain` or `lakefile.{toml,lean}` plus `≥ 1` `.lean` file.
   - **Subdirectory auto-detection:** If the paper links a monorepo root without a top-level `lakefile.*`, locates single-project nested subdirs (e.g., `lean/`, `formalization/`, `proofs/`), mirroring `v2/cli/`.
   - **Attribution scoring (`0.0–1.0`):** Checks README/description for arXiv ID, paper title token overlap, or author last-name overlap, plus plausible creation/push dates; records `attribution_score` + `attribution_signals` in `operator_triage` and skips obvious unrelated baseline repos (`score < threshold`).
2. **`monitor-worker/src/audit/static.ts`:**
   - Checks D1 `feed_entries` composite unique key `(arxiv_id, arxiv_version, repo_owner, repo_name, commit_sha, subdir)` before fetching blobs.
   - Fetches repo files with a bot-safe budget (`MAX_BOT_FILES = 800`, `MAX_BOT_BYTES = 16 MiB` — well within Worker's 128 MB RAM limit while covering `50k` LoC repos) and companion `.tex` (if already fetched or via `/e-print/:id`), then calls `analyzeSnapshot(...)` from [`src/core/`](../src/core/index.ts).
   - Detects `is_retroactive_addition = 1` when `arxiv_version >= 2` and no prior `v1` Lean entry existed for `arxiv_id` (or `v1` date is `> 7 days` before `updated_at`).
   - Writes frozen `cleansheet-snapshot.v1.json` to **R2** and inserts into D1 `feed_entries` + `operator_triage`.

**Verification:** Unit tests with mocked GitHub API covering monorepo subdir auto-detection, Mathlib blocklist rejection, unrelated baseline rejection, SHA pinning, and retroactive `v2` detection.

---

### `P1-M3` — Optional Non-Blocking 4-Way Role Tagger
**Goal:** Add lightweight `role_4way` classification for digest grouping and Phase 2 filtering without making the deterministic audit pipeline depend on an LLM.

**Deliverables:**
1. **`monitor-worker/src/audit/role-tagger.ts`:**
   - Adapts the 4-way rubric prompt & strict JSON schema from [`ANRGUSC/lean-engineering-study/workflows/classify_candidates.py`](https://github.com/ANRGUSC/lean-engineering-study/blob/main/workflows/classify_candidates.py) (`eng_algorithmic_proof`, `operational_system_fv`, `pure_math_or_tcs`, `meta_formalization_system` + `confidence` + 1-sentence rationale).
   - Input is tiny (~500 tokens: title, abstract, primary/secondary categories, README excerpt, top `.lean` file paths) — costs fractions of a cent per day at ~3–5 papers/day.
   - Wrapped in a strict timeout (`10s`) and `try/catch`: if `ROLE_TAGGER_ENABLED !== "true"`, `ROLE_TAGGER_API_KEY` is unset, or the API fails/returns invalid JSON, cleanly records `role_4way = 'unclassified'` and proceeds without error.

**Verification:** Unit tests verifying schema validation, timeout fallback to `unclassified`, and exact enum enforcement.

---

### `P1-M4` — Clean-Room Dispatch & Shared `VERIFY_CACHE` Reconciliation
**Goal:** Trigger clean-room Docker builds up to `50,000` owned LoC and reconcile Sigstore-attested results back into D1 and R2.

**Deliverables:**
1. **`monitor-worker/src/audit/dynamic.ts`:**
   - Evaluates `evaluateStaticPreGate(staticReport, { maxOwnedLoc: 50_000 })`:
     - If fails strictly due to `ownedLoc > 50_000`: sets `dynamic_status = 'static_only_over_cap'`.
     - If fails soundness/packaging pre-gate (e.g., `sorry` in library, missing `lean-toolchain`): sets `dynamic_status = 'skipped_pregate'`.
     - If passes:
       1. Checks shared `VERIFY_CACHE` KV (`buildDynamicCacheKey(owner, repo, sha, subdir)`). If already cached, immediately reconciles into D1 + R2 (zero runner cost!).
       2. Checks daily bot dispatch counter (`BOT_MAX_DAILY_BUILDS = 15` in D1 `monitor_runs`).
       3. Dispatches `ANRGUSC/cLEANsheet/.github/workflows/verify.yml` via GitHub App (`Actions: Read and write`), setting `force_bypass_pregate: true` **only** when `ownedLoc > 15_000`, and sets `dynamic_status = 'queued'`.
2. **`monitor-worker/src/audit/reconcile.ts`:**
   - Polls `VERIFY_CACHE` KV for all `queued` entries (both from the current Workflow run and any carry-over runs from the previous 24 hours).
   - On `status === 'cached'`: updates D1 `feed_entries` (`dynamic_status = 'verified_gold' | 'build_failed' | 'axiom_failed'`, `checked_theorems`, `axiom_clean`, `attestation_url`, `dynamic_verifier_version`) and merges `dynamicAttestation` into the R2 snapshot JSON.
   - On terminal `status === 'failed'` or `> 45 min` elapsed: marks `dynamic_status = 'runner_failed'` with diagnostic message in `operator_triage.debug_notes`.

**Verification:** Unit tests verifying pre-gate branching (`≤ 15k` normal dispatch, `15k–50k` `force_bypass_pregate: true`, `> 50k` `static_only_over_cap`, `sorry` `skipped_pregate`, cache-hit short-circuit, and KV-to-D1/R2 reconciliation).

---

### `P1-M5` — Daily Operator Digest Email (`scotthmoeller.com`) & Draft Outreach Generator
**Goal:** Compose and send a concise, actionable daily HTML + plain-text digest to the operator via Cloudflare Email Service.

**Deliverables:**
1. **`monitor-worker/src/email/drafts.ts`:**
   - Classifies each new entry into an operator-triage recommendation (`draft_outreach_kind`) and generates a brief, respectful, positive-first email draft stored in `operator_triage`:
     - **`celebrate_verified_gold`:** Clean-room verified! Offers the permanent Sigstore-attested `cLEANsheet Verified Gold` permalink and README badge snippet.
     - **`surgical_packaging_tip`:** Static hygiene is sound (`0 sorry`), but clean-room build hit a single easy fix (e.g., `fail_no_default_target` → add `@[default_target]`, or missing `lake-manifest.json`). Gives the exact 2-line fix + permalink.
     - **`review_manually`:** Large repo (`>50k` LoC), build failure with unclear root cause, or `Bronze` static issues — flags for human inspection without suggesting cold outreach.
2. **`monitor-worker/src/email/digest.ts`:**
   - Builds clean multipart HTML + plain-text email (`From: cLEANsheet Monitor <cleansheet@scotthmoeller.com>`, `To: env.OPERATOR_EMAIL`) summarizing:
     - Daily harvest telemetry (date range, papers scanned across 15 cats, Lean repos found, builds passed/failed/queued, retroactive `v2+` flags).
     - Entries grouped by `role_4way` (`eng_algorithmic_proof` first, then `operational_system_fv`, `meta_formalization_system`, `pure_math_or_tcs`, `unclassified`).
     - Per-entry card: arXiv link, pinned `cLEANsheet` permalink, static tier + dynamic badge + theorem count, LoC & toolchain, attribution score, and copy-pasteable outreach draft.
   - Sends via Cloudflare native `env.EMAIL.send(...)` binding (with dry-run preview mode returning the rendered HTML over `GET /admin/preview-digest` for local/staging verification).
   - Quiet-day behavior: sends a compact 1-line digest only when `new_entries > 0 || newly_reconciled > 0` (plus a Friday weekly heartbeat summary even if quiet, so you always know the cron is alive).

**Verification:** Unit tests for HTML escaping (zero raw injection from untrusted paper titles/READMEs!), quiet-day vs. active-day logic, outreach template selection, and mocked `env.EMAIL.send` delivery.

---

### `P1-M6` — Durable Cloudflare Workflow Orchestration, Dry-Run Replay & Production Rollout
**Goal:** Wire Steps 1–8 into a fault-tolerant Cloudflare Workflow, validate end-to-end against a real historical `T2` date slice in dry-run mode, and deploy live.

**Deliverables:**
1. **`monitor-worker/src/workflow.ts` & `monitor-worker/src/index.ts`:**
   - `DailyArxivMonitorWorkflow` orchestrating Steps 1–8 with durable `step.do(...)` checkpoints and `step.sleep(...)` pacing (`4s` between arXiv HTTP calls; `3 min` × up to 8 reconciliation checks for dispatched builds).
   - `scheduled(controller, env, ctx)` handler launching the Workflow daily at `03:00 UTC` Mon–Fri.
   - Authenticated admin HTTP endpoints (`Authorization: Bearer <ADMIN_TOKEN>`):
     - `POST /admin/run` *(trigger on-demand run with optional `{ fromDate, untilDate, dryRun, skipDispatch, skipEmail }` — invaluable for testing against a known `T2` Nov 2026 day!)*
     - `GET /admin/runs` *(inspect recent run telemetry & cursor)*
     - `GET /admin/preview-digest/:runId` *(inspect rendered digest HTML)*
2. **Historical Smoke Test (Dry Run on Known `T2` Day):**
   - Trigger `POST /admin/run` on a 1–2 day window from `2026-11` where ground-truth Lean papers from `ANRGUSC/lean-engineering-study` are already known; verify recall, zero false-positive Mathlib attributions, D1 rows, R2 snapshots, and digest rendering before enabling live `verify.yml` dispatch and daily cron.
3. **Production Go-Live & Guardrails:**
   - Deploy `monitor-worker` via `wrangler deploy`.
   - Confirm Cloudflare Spend Management alert/cap on the Paid account.
   - Observe 1–2 weeks of real daily digests (`scotthmoeller.com` delivery, false-positive tuning, `50k` LoC build timings) → then immediately turn on **Phase 2** (`GET /feed.json`, `GET /feed.xml`, `GET /feed/stats.json`, and GitHub Pages Live Feed UI) with zero data migration.

---

## 6. Verification & Testing Matrix

| Layer | Check | Command / Mechanism |
| :--- | :--- | :--- |
| **Core & Existing Regression** | Typecheck, ESLint, existing unit tests, web & CLI builds | `npm run check` |
| **Monitor Unit Suite** | OAI-PMH parser, Lean screen, repo attribution, pre-gate `50k` LoC, role tagger fallback, D1/R2 persistence, digest XSS escaping | `npm run test` (extended `test/monitor-worker/*.test.ts`) |
| **Local D1/R2/Workflow Sim** | Local Wrangler dev + dry-run replay against fixture/historical 1-day window | `cd monitor-worker && npx wrangler dev` + `POST /admin/run { dryRun: true }` |
| **Live Email Deliverability** | SPF/DKIM/DMARC check on `scotthmoeller.com` + inbox render test | Cloudflare Email Service onboarding + manual dry-run digest to `OPERATOR_EMAIL` |
| **Live Clean-Room E2E** | Single known repo (`15k–50k` LoC) dispatched via `monitor-worker` → `verify.yml` → `VERIFY_CACHE` → D1 + R2 snapshot merge | Manual `POST /admin/run` on a single known `T2` arXiv ID |

---

## 7. Live Deployment & First E2E Verification Log (`2026-12-01`)

- **Worker URL:** `https://cleansheet-monitor.northernlightssoftware.workers.dev` (`DailyArxivMonitorWorkflow`, cron `0 3 * * 1-5` UTC)
- **Provisioned Cloudflare Resources:**
  - **D1:** `cleansheet-monitor-db` (`73079056-e45e-4d03-8035-bfdaf8cf643a`, region `WNAM`, `0001_init.sql` applied)
  - **R2:** `cleansheet-monitor-snapshots`
  - **KV (shared):** `VERIFY_CACHE` (`a7b28012e57442979a7cd6e0a93689d4`)
  - **Email Sending:** `scotthmoeller.com` enabled (`cf-bounce` MX, SPF, DKIM, `_dmarc.scotthmoeller.com` active); digest sender `cleansheet@scotthmoeller.com` → `electronjoe@gmail.com,bkrishna@usc.edu`
- **Hardening Landed During Live Verification:**
  - Wrapped every OAI-PMH fetch, full-text fallback, repo audit, reconciliation check, and digest send in durable `step.do(...)` checkpoints and switched digest assembly to query all unemailed D1 rows (`operator_triage.digest_emailed_at IS NULL`) so Cloudflare Workflow replays never drop audited entries (`509f220`).
  - Added per-card **cLEANsheet Findings TL;DR** (with explicit disclaimer that additional findings, line refs, and fix guidance may exist at the scorecard link) and operator-only **Public GitHub Profile Contact Hints** (`/users/:owner`, never stored in public `feed_entries`) (`016342d`).
- **First Live 2-Day Production Run (`2026-11-30` → `2026-12-01`):**
  - **OAI-PMH Harvest:** `2,193` arXiv records scanned across all 15 categories (`20` metadata candidates, `13` bounded full-text fetches).
  - **Discovered & Audited:** **`12` Lean 4 GitHub repositories** persisted to D1 + R2 and emailed cleanly to both `electronjoe@gmail.com` and `bkrishna@usc.edu` (`digest_sent_at: 2026-12-01T23:24:21Z`).
  - **Clean-Room `cLEANsheet Verified Gold` (`5` repos, `672` audited theorems):**
    - `arXiv:2611.41065v1` (`eess.SP`) — `harimaruthachalam/dtw-lean` (`1,234` LoC, **119 theorems**)
    - `arXiv:2611.36690v1` (`cs.AI`) — `Evercursion/bartleby-os` (`lean/`, `1,761` LoC, **155 theorems**)
    - `arXiv:2611.40571v1` (`cs.IT`) — `ehariri/optimal-matrix-completion` (`3,883` LoC, **93 theorems**)
    - `arXiv:2611.41829v1` (`cs.GT`) — `severus-tux/alpha_efx_lean` (`4,969` LoC, **305 theorems**)
    - `arXiv:2611.36789v1` (`math.PR`) — `kuhaizhongdebailanren/AIM272_lean` (`AIM272/`, `8,508` LoC)
  - **Automated Regression Suite:** `npm run check` passing (**17/17 Vitest files, 110/110 unit tests** + ESLint + TypeScript + web & CLI builds).
- **Follow-Up Note:** Check `ROLE_TAGGER_API_KEY` secret / Gemini model quota on the next scheduled run if `role_4way` remains `unclassified` (the deterministic pipeline intentionally never blocks on it).

---

## 8. Post-Launch Triage & Follow-Up Tasks (`T1`–`T6`, From First Live Digest Review)

Detailed review of the `2026-11-30 → 2026-12-01` production digest (`12` discovered Lean 4 repos) surfaced **six concrete bugs and UX gaps** plus key terminology clarifications to resolve before moving to Phase 2:

### Digest Terminology Reference (Confirmed Behavior)
- **`Retroactive v2+` badge:** Flags a **retroactive autoformalization** (matching [`ANRGUSC/lean-engineering-study`](https://github.com/ANRGUSC/lean-engineering-study))—a preprint whose `v1` was submitted `≥ 7 days` earlier and whose `v2`/`v3`/… revision newly appeared in OAI-PMH with a Lean 4 repo (e.g., `arXiv:2402.04689v8`, submitted Feb 2024, updated Nov 2026).
- **`Attr` (to be renamed `Repo Match` in `T5`):** Deterministic Repo Attribution Score (`0.00`–`1.00`) in [`monitor-worker/src/github/discover.ts`](../monitor-worker/src/github/discover.ts): `+0.70` exact arXiv ID in README/description, `+0.12`–`+0.45` paper title keyword overlap, `+0.25` author last-name match, `-0.40` stale-baseline penalty (`>18` months before submission with no arXiv/author match); acceptance threshold `≥ 0.25`.
- **`Static-Only (Pre-Gate)` on `Bronze` repos** (e.g., `arXiv:2611.39596v1`, `LeGenAI/nmds-four-designs`, `lean/`, `13,765` LoC, `792` theorems): A real Lean 4 repo *was* found, but Category 1 flagged **6 live soundness bypasses** (`sorry`/`admit`/`native_decide`/undisclosed `axiom`), so the pre-gate intentionally declined to spend runner minutes or draft an author email.

### Actionable Task List (`T1`–`T6`)

| ID | Priority | Area & Observed Evidence | Root Cause | Concrete Action Items & Acceptance Criteria |
| :-: | :-: | :--- | :--- | :--- |
| **T1** | **P0** | **Certification Alignment (`Static: Silver` vs. `Dynamic: Verified Gold`)** *(Resolved in `v2.6.1`)*<br/>Observed on `arXiv:2611.41829v1` (`severus-tux/alpha_efx_lean`, Cat 2 Warn `run_cmd` in `Audit.lean` + Cat 3 Warn `missing_ci_build`) and `arXiv:2611.40571v1` (`ehariri/optimal-matrix-completion`, Cat 2/3 Warn). | Core [`applyDynamicAttestation`](../src/core/dynamic/index.ts#L681-L702) already blocks `cLEANsheet Verified Gold` unless `static_tier === 'Gold'`, **but** `monitor-worker`'s `deriveDynamicMonitorStatus` ([`monitor-worker/src/audit/dynamic.ts`](../monitor-worker/src/audit/dynamic.ts)) only checked `buildPassed && axiomClean`, mislabeling `Static Silver` passing builds as `verified_gold` and triggering `celebrate_verified_gold` drafts that omitted the static warnings. | ✅ `deriveDynamicMonitorStatus` now requires `static_tier === 'Gold' && buildPassed && axiomClean && checkedTheorems > 0` and maps passing Silver builds to `build_passed_static_silver`; [`drafts.ts`](../monitor-worker/src/email/drafts.ts) uses softened appreciative openings, never claims `Verified Gold` on Silver repos, and lists static warnings to review at the scorecard link. |
| **T2** | **P0** | **Zero-Theorem `Verified Gold` Bug (`0 thms`)** *(Resolved in `v2.6.1`)*<br/>Observed on `arXiv:2611.36789v1` (`kuhaizhongdebailanren/AIM272_lean`, `AIM272/`, `8,508` LoC, **419 static theorems** vs. `builtModulesCount: 1`, **`checkedTheorems: 0`**, `axiomClean: true`, `trustLevel: "verified-gold-eligible"`). | `AIM272/lakefile.lean` declared `lean_lib AIM272 where roots := #[`AIM272, `AIM272_Rational, ...]` (40 underscore-prefixed roots); `container_entry.py` filtered `.olean`s by library prefix `AIM272.*`, missing all 40 theorem modules, and neither `run_cleanroom.py` nor `isCryptographicallyVerifiedAttestation` rejected `checkedTheorems === 0`. | ✅ Fixed [`container_entry.py`](../v2/sandbox/container_entry.py) to discover all compiled project `.olean`s under `.lake/build/lib/` and derive all module root prefixes; enforced `checkedTheorems > 0` in [`run_cleanroom.py`](../v2/sandbox/run_cleanroom.py), [`src/core/dynamic/index.ts`](../src/core/dynamic/index.ts), and `monitor-worker` with explicit zero-theorem diagnostics and regression tests. |
| **T3** | **P1** | **15-Min GitHub Actions Timeouts Stuck as `Clean-Room Queued`** *(Resolved in `v2.6.1`)*<br/>Observed on `arXiv:2611.38727v1` (`silsilatun/optimal_auction_lean`, `16,526` LoC, GH Actions `15m22s` `cancelled`) and `arXiv:2611.38786v1` (`Jxxxx-2001/belgian-chocolate-lean`, `19,443` LoC, GH Actions `15m20s` `cancelled`). | Hard 15-minute GitHub Actions job timeouts terminated the runner before `if: failure()` could POST to `/verify/progress`, leaving `VERIFY_CACHE` stuck in `queued`, while `reconcile.ts` waited 45 min to mark stale. | ✅ Lowered `reconcile.ts` stale threshold from `45 min` → `20 min`, added direct GitHub Actions run conclusion inspection (preserving `attestation_url`), bumped [`verify.yml`](../.github/workflows/verify.yml) `timeout-minutes: 20` (giving `--timeout 720` Phase B full headroom), and tuned `BOT_MAX_OWNED_LOC = "30000"`. |
| **T4** | **P1** | **Cryptic `Static: Incomplete` & `0 LoC` on Mega-Repos** *(Resolved in `v2.6.1`)*<br/>Observed on `arXiv:2611.37789v1` (`AscendFoam/hilbert16-power-lower-bound-lean`, **2,023 `.lean` files**) and `arXiv:2611.38698v1` (`janhubicka/lean-BANANA`, **903 `.lean` files**). | Both exceeded the Worker's `MAX_BOT_STATIC_FILES = 800` RAM-protection cap ([`monitor-worker/src/audit/static.ts`](../monitor-worker/src/audit/static.ts)), aborting `.lean` blob fetches (`owned_loc = 0`). | ✅ Mega-repo cards now render `Mega-repo: 2,023 .lean files > 800-file Worker cap — audit via web/CLI` instead of `0 LoC`, with preserved `debug_notes` in D1 and TL;DR box. |
| **T5** | **P1** | **Digest Clarity (`Attr`, Pre-Gate Reason, Draft Warnings)** *(Resolved in `v2.6.1`)*<br/>Observed across all 12 digest cards (`Attr: 0.45`, `Static-Only (Pre-Gate)` without inline reason, draft emails missing warning callouts). | `operator_triage.debug_notes` was stored in D1 but omitted from the TL;DR box, and `Attr` was an unexplained abbreviation. | ✅ Renamed `Attr` → **`Repo Match`** with a 1-line footer legend, surfaced `triage.debug_notes` inside the Findings TL;DR box, softened web UI `"What to Fix First"` → `"Recommended Fixes"`, and added appreciative openings + static warning callouts to all draft author emails. |
| **T6** | **P1** | **Diagnose `Unclassified (12)` Gemini Role Tagger** *(Resolved in `v2.6.1`)*<br/>All 12 entries landed under `Unclassified (12)` (`role_4way = 'unclassified'`, `role_model = null`). | `gemini-2.5-flash` / `gemini-2.0-flash` / `gemini-2.5-flash-lite` returned `HTTP 404` (*"no longer available to new users"*). | ✅ Updated [`role-tagger.ts`](../monitor-worker/src/audit/role-tagger.ts) to default to `gemini-flash-latest` with automatic `/v1beta/models` Flash discovery fallback on HTTP 404 and multi-part `thought` handling; backfilled `role_4way` on all 12 live D1 + R2 entries (`5` `eng_algorithmic_proof`, `7` `pure_math_or_tcs`). |

---

## 9. Round 2 UX, Author Outreach & Phase 2 Showcase Tasks (`T7`–`T13`) — Resolved in `v2.7.0`

Captured from Scott & Bhaskar's live review of the `v2.6.1` digest email and scorecard website (`2026-12-02`) and shipped in **`v2.7.0`**:

| ID | Priority | Area & User Feedback | Implemented Solution (`v2.7.0`) |
| :-: | :-: | :--- | :--- |
| **T7** | **P0** | **Rich-HTML Copyable Outreach Drafts, Linked `cLEANsheet` Repo & Clean Short Scorecard Links** *(Resolved in `v2.7.0`)*<br/>*"The mention of cLEANsheet should link to our repo"*, *"Wish there was a way to shorten this URL ... or make it a link behind the words in the email"*, *"Make it easy to copy-paste into email without going through Google Docs."* | ✅ Outreach drafts in [`monitor-worker/src/email/digest.ts`](../monitor-worker/src/email/digest.ts) now render inside rich-HTML copyable cards (replacing `<pre>`) with **`cLEANsheet`** linked to `https://github.com/ANRGUSC/cLEANsheet`, scorecard links anchored behind human text (**"your permanent cLEANsheet scorecard"**), inline [**Good Examples to Follow**](https://anrgusc.github.io/cLEANsheet/?view=examples) showcase links (two variants: `Verified Gold` highlight vs. constructive reference examples for `Silver`/packaging tips), and real `<ul><li>` bullets; added `GET /s/:shortId` 302 redirect on `monitor-worker` (`10`-char hex prefix → `permalink_url`); replaced `"Sigstore-backed"` in [`drafts.ts`](../monitor-worker/src/email/drafts.ts) with plain-English `"cryptographically attested"`. |
| **T8** | **P0** | **Explain Why Some Digest Entries Have No Draft Outreach Email** *(Resolved in `v2.7.0`)*<br/>*"I'm not completely understanding why in the email there are draft outreach emails for some papers and not others?"* | ✅ Replaced terse `Operator triage: review_manually` in [`digest.ts`](../monitor-worker/src/email/digest.ts) with specific 1-line explanations (`explainNoDraftReason` covering Static Bronze, runner timeout/failure, mega-repo 800-file Worker cap, LoC cap, 0-thm axiom error, and queued runs), plus a 1-line outreach-draft policy note (`OUTREACH_DRAFT_POLICY_NOTE`) in the digest footer. |
| **T9** | **P1** | **Per-Warning Copy & Download `.md` for AI Agents (Website)** *(Resolved in `v2.7.0`; full-scorecard coverage upgraded in `v2.7.1`)*<br/>*"For each warning or all of them, having a copy option will help people that want to paste into chat or download as md option for agents ... copy exists in some places but not for each of the warnings."* | ✅ Added a compact **`Copy`** button on every individual finding row across all 6 expandable categories in [`src/ui/components/scorecard.ts`](../src/ui/components/scorecard.ts) (`buildFindingMarkdown`: rule, message, `file:line`, snippet, GitHub link) and a **`Download .md`** button (`cleansheet-fixes-<repo>.md`) alongside **`Copy AI Fix Prompt (All Findings)`** in [`src/ui/components/action-plan.ts`](../src/ui/components/action-plan.ts); in `v2.7.1`, upgraded [`buildAgentFixPrompt`](../src/core/export/agent-prompt.ts) to deduplicate findings per remediation rule and append **every remaining Category Breakdown `fail`/`warn`/`info` finding plus dynamic clean-room / kernel-`Expr` totalization review notes**. |
| **T10** | **P1** | **Self-Explanatory Finding Copy & Glossary Entry for Sigstore** *(Resolved in `v2.7.0`)*<br/>*"Terminology like 'Post-hoc formalization signals (Paradigm P1)... consider P3 or P4' is unfamiliar to folks who haven't read our paper"*; *"What is Sigstore-backed? Add to glossary somewhere."* | ✅ Rewrote paper-jargon finding messages in [`src/core/rubric/index.ts`](../src/core/rubric/index.ts) (Paradigm P1/P3/P4, Mode #2/#4/#10/#12, §2.1) into plain, self-contained English with parenthetical paper refs, added inline **`Glossary`** links on those finding rows in [`scorecard.ts`](../src/ui/components/scorecard.ts), and added **`Sigstore / Cryptographic Build Attestation`** to [`src/ui/components/help-modal.ts`](../src/ui/components/help-modal.ts). |
| **T11** | **P1** | **Always-Discoverable "Re-run on Latest Version" Button on Pinned Scorecards** *(Resolved in `v2.7.0`)*<br/>*"If someone applies fixes based on warnings, how do they get an updated scorecard? Having a button that says 're-run based on updated latest version' might be what it needs."* | ✅ Upgraded the stale-`HEAD` callout in [`src/ui/components/scorecard.ts`](../src/ui/components/scorecard.ts) to **"Newer commits exist on `<branch>`"** + **`Re-run on Latest Version`**, added an always-visible calm **`Re-run on Latest Commit`** button in the commit strip even when currently at `HEAD`, and mentioned it in all outreach drafts ([`drafts.ts`](../monitor-worker/src/email/drafts.ts)). |
| **T12** | **P2** | **Re-verify `kuhaizhongdebailanren/AIM272_lean` on the Published `v2` Sandbox Image** *(Resolved in `v2.7.0`)*<br/>`Publish Clean-Room Sandbox Image` (`a83119a`) shipped the T2 `.olean` root discovery fix, leaving `AIM272_lean` with its legacy 0-theorem KV cache entry. | ✅ Cleared legacy `result:v2:2.1.0:kuhaizhongdebailanren/aim272_lean@c0091c76...` KV key, re-dispatched `verify.yml` (run `#46777209994` — `pass`, **41 modules**, **441 audited theorems**, standard axioms only, `202.0s`), and reconciled cleanly into D1 (`dynamic_status = 'verified_gold'`, `checked_theorems = 441`) + R2 snapshot. |
| **T13** | **P2** | **Phase 2 Public Sub-Page: "Good Examples to Follow" (Chronological Showcase)** *(Resolved in `v2.7.0`)*<br/>*"What do you think of a 'Certified Gold' chronological sub-page? Not 'leaderboard' (competitive), phrased as 'good examples to follow'? — Much better."* | ✅ Added read-only CORS `GET /feed.json` on `monitor-worker` (10-min edge cache, querying strictly public `feed_entries`, never `operator_triage`) and a chronological **`Good Examples to Follow`** view (`?view=examples`, [`src/ui/components/examples-feed.ts`](../src/ui/components/examples-feed.ts)) on `anrgusc.github.io/cLEANsheet/` with domain-role filters, theorem/LoC badges, and 1-click **`Open Scorecard`** + **`Copy Verified Gold Badge`** buttons. |

---

## 10. Round 3 Outreach Conciseness, Bronze Pilot, Showcase Backfill & Impact Tracking (`T14`–`T20`) — Resolved in `v2.8.0`

Captured from Scott & Bhaskar's live review of the `v2.7.0` digest email and Good Examples showcase (`2026-12-02`) and shipped in **`v2.8.0`**:

| ID | Priority | Area & User Feedback | Implemented Solution (`v2.8.0`) |
| :-: | :-: | :--- | :--- |
| **T14** | **P0** | **Short & Sweet Outreach Emails + Scorecard Link Early** *(Resolved in `v2.8.0`)*<br/>*"This part is a bit long and shows up in the email before we even provide the scorecard link which they may never even get to..."*; *"Keep the email short and sweet... the summary of those points is something they could just see themselves when they click on the scorecard link."* | ✅ Tightened all outreach drafts in [`monitor-worker/src/email/drafts.ts`](../monitor-worker/src/email/drafts.ts) to 3 crisp body paragraphs, placed the anchored scorecard link up front in paragraph 2 alongside the verdict, updated [`renderRichOutreachDraftHtml`](../monitor-worker/src/email/digest.ts) for inline anchored scorecard links, and removed inline static-warning bullet walls (pointing authors to the scorecard for full findings, fix templates, and the 1-click AI fix prompt). |
| **T15** | **P0** | **Constructive Pilot Outreach Draft Variant for Static Bronze Repos** *(Resolved in `v2.8.0`)*<br/>*"What do we do for Bronze? What if the proofs exist and we just aren't looking in the right spot (learning opportunity)?"* | ✅ Added `'pilot_bronze_feedback'` to `DraftOutreachKind` in [`monitor-worker/src/types.ts`](../monitor-worker/src/types.ts), [`drafts.ts`](../monitor-worker/src/email/drafts.ts), and [`digest.ts`](../monitor-worker/src/email/digest.ts) in a humble, learning-oriented tone (linking to the scorecard + "Report false positive" + "Re-run on Latest Commit"), prominently badged in HTML & plain-text digests as **Optional Pilot Draft (Bronze — review before sending)**, and updated `OUTREACH_DRAFT_POLICY_NOTE`. |
| **T16** | **P0** | **Remove `"— never a ranking or leaderboard."` Copy from Good Examples Page** *(Resolved in `v2.8.0`)*<br/>*"'— never a ranking or leaderboard.' Delete this from the good examples page."* | ✅ Removed `"— never a ranking or leaderboard."` from [`src/ui/components/examples-feed.ts`](../src/ui/components/examples-feed.ts) (keeping neutral positive phrasing) and updated [`test/ui-components.test.ts`](../test/ui-components.test.ts). |
| **T17** | **P1** | **Seed / Backfill Prior Survey & Outreach Verified Gold Repos into "Good Examples to Follow"** *(Resolved in `v2.8.0`)*<br/>*"The good examples page should also list the papers we've already reviewed that were in our survey paper or that we reached out to, but already got the gold certified."* | ✅ Audited `VERIFY_CACHE` KV (`result:v2:*`), added legacy `2.0.0` passing-attestation fallback in [`lookupSharedVerifyCache`](../monitor-worker/src/audit/dynamic.ts), added idempotent [`monitor-worker/src/audit/seed.ts`](../monitor-worker/src/audit/seed.ts) + `POST /admin/seed` (marking `digest_emailed_at` so historical seeds are never re-emailed), and seeded historical Verified Gold repos (`electronjoe/lifo-backpressure-lean@94cc56f`, `magbenji/discrete-modified-gradient-lean@5e25ee8`, `mrigank-script/spar-streaming-prior-anchored-ridge@58c1314`) into D1 + R2. |
| **T18** | **P1** | **Automatic Feedback-Impact Tracking (Author Improvements After Outreach)** *(Resolved in `v2.8.0`)*<br/>*"We should collect stats on any evidence they used our feedback to improve. Automatically if possible.."* | ✅ Added D1 migration [`monitor-worker/migrations/0002_impact_tracking.sql`](../monitor-worker/migrations/0002_impact_tracking.sql) (`repo_impact_checks`), zero-runner-cost re-check module [`monitor-worker/src/audit/impact.ts`](../monitor-worker/src/audit/impact.ts) (scheduled weekly on Fridays UTC in `workflow.ts` + on-demand `POST /admin/check-impact` & `GET /admin/impact`), and a concise **"Author Improvements Detected"** summary box in [`digest.ts`](../monitor-worker/src/email/digest.ts). |
| **T19** | **P1** | **Test & Clarify "Report False Positive" GitHub Issue UX** *(Resolved in `v2.8.0`)*<br/>*"I don't know what the link that says report false positive does — I clicked on it and it took me to GitHub login page... Would be good to test."* | ✅ Created `false-positive` and `triage` labels on `ANRGUSC/cLEANsheet`, pre-filled `report_type` in [`src/core/export/issue-link.ts`](../src/core/export/issue-link.ts) to match `.github/ISSUE_TEMPLATE/bug-report.yml` field IDs, and clarified link text (`Report false positive (GitHub ↗)`) & tooltips in [`src/ui/components/scorecard.ts`](../src/ui/components/scorecard.ts) stating that it opens a pre-filled GitHub Issue on `ANRGUSC/cLEANsheet` (GitHub login required). |
| **T20** | **P2** | **Audit Current `review_manually` Entries for Tooling Corner Cases** *(Resolved in `v2.8.0`)*<br/>*"There are also a number of 'review manually' with errors that I'll have it review after we do this round of your fixes — could be errors in our code or new issues in their work."* | ✅ Audited all 7 `review_manually` entries via R2 snapshots & GitHub Actions logs ([full triage report](./review-manually-triage-2026-12-02.md)); discovered and fixed a real P4 `comparator.json` shared-definitions closure bug in [`src/core/scanners/lean-files.ts`](../src/core/scanners/lean-files.ts) (previously misclassifying `gaetanserre/CompactSVGD`'s 87 challenge stubs as Bronze because `CompactSVGDChallenge/Paper.lean` and `CompactSVGD/Paper.lean` both `public import CompactSVGD.Definitions`) with regression tests in [`test/scanners.test.ts`](../test/scanners.test.ts). |
| **T21** | **P1** | **Option A: Email-Once Deduplication per Paper/Repo & One-Time Material Upgrade Notes** *(Resolved `2026-12-03`)*<br/>Observed when `arXiv:2611.40571v2` re-surfaced `ehariri/optimal-matrix-completion` after `v1` had already been emailed. | ✅ Skips redundant re-audits when an arXiv `v2+` revision points to an already-audited `(repo_owner, repo_name, commit_sha, subdir)` (`hasExistingRepoTargetAtCommit`); suppresses repeat discovery cards & cold outreach drafts whenever any earlier entry for the same `arxiv_id` or `(repo_owner, repo_name, subdir)` already has `digest_emailed_at IS NOT NULL` (`hasPriorEmailedPaperOrRepo`), while still updating `feed_entries`/R2 silently on new commits so the public showcase stays fresh. Anchors `runImpactCheckJob` to each target's **earliest** discovered baseline and adds D1 migration [`0003_dedup_and_notify_watermark.sql`](../monitor-worker/migrations/0003_dedup_and_notify_watermark.sql) (`last_notified_commit_sha`, `last_notified_at`, `last_notified_summary`) so the Friday *"Author Improvements Detected"* banner emits a **one-time** 1-line note only on material upgrades (static tier jump, dynamic/Verified Gold upgrade, or all blockers cleared) and never repeats on subsequent Fridays. |
| **T22** | **P1** | **Real-`workerd` Cloudflare Worker E2E Test Suite (`monitor-worker` & `cloudflare-worker`)** *(Resolved `2026-12-04` — Phases 1–4 Complete)*<br/>Regressions in emailing, dedup, same-run impact alerts, Workflow replay, and cron syntax slipped past Node-only `makeInMemoryD1()` unit tests. | ✅ Shipped Phases 1–4 in [Worker E2E Testing Plan](./worker-e2e-testing-plan.md): offline `@cloudflare/vitest-plugin` + `@msw/cloudflare` E2E suite (`npm run test:workers`, wired into `npm run check` & CI) running real SQLite D1 migrations, `DailyArxivMonitorWorkflow` (`disableSleeps()`), shared `VERIFY_CACHE` KV handoff with `cloudflare-worker`, R2, and captured `[[send_email]]` payloads across all multi-day scenarios (`5/5` files, `16/16` passing in `~4.4s`), retired the `1,587`-line `makeInMemoryD1()` stub (`workflow-and-admin.test.ts`) in favor of real-D1 tests + mock-free `impact-and-ranking.test.ts`, and added `wrangler dev --local` + `/cdn-cgi/local/explorer` docs in [`monitor-worker/README.md`](../monitor-worker/README.md). |
