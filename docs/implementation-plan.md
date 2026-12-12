# cLEANsheet — Implementation Plan

> **Status:** `v2.10.0` Live in Production — M0–M5 Complete + Unified 2-Step Certification Stepper, Streamlined Single-Card `Findings & Fixes` (`P0 → P1 → P2` 1-line accordions with **Why it matters** + **How to fix** across all 32 rules), Complete All-Findings AI Prompt Copy & `.md` Download, Free-Tier 4-CPU / 12 GB / 960s Clean-Room `verify.yml`, Server-Side P4 `comparator.json` Pre-Gate Parity, Lean Default-Value / Totalization Hazard Scanner, v2 Constructive vs. Classical Axiom Profiling & `noncomputable` Statement Constant Audit, and Live arXiv Monitor Phase 1 + Phase 2 Showcase (`?view=examples`)  
> **Companion Docs:** [Product Description](./product-description.md) · [Implementation Architecture](./architecture.md) · [Engineering Premortem](./premortem.md) · [arXiv Monitor Proposal](./arxiv-monitor-proposal.md) · [Worker E2E Testing Plan](./worker-e2e-testing-plan.md) · [T20 Triage Report](./review-manually-triage-2026-12-02.md)  
> **Reference Study Repo:** [`ANRGUSC/lean-engineering-study`](https://github.com/ANRGUSC/lean-engineering-study)  
> **Live Deployment (`v2.10.0`):** `https://anrgusc.github.io/cLEANsheet/` (`?view=examples`) · **Edge Worker:** `https://cleansheet-worker.northernlightssoftware.workers.dev` · **Monitor Worker:** `https://cleansheet-monitor.northernlightssoftware.workers.dev`

### Milestone Progress

| Phase | Status | Notes / Commits |
| :---: | :---: | :--- |
| **M0** | **Done** | Repo bootstrap, ESLint purity/XSS guards, GitHub Pages live (`bb3e359`) + ANRG USC branding (`e7a7140`) |
| **M1** | **Done** | Pure `src/core/` engine, survey parity suite, rubric, remediation, exporters & 9 golden fixtures (`2bcfc47`..`a6a0160`) |
| **M2** | **Done** | Hybrid GitHub fetcher, double-blind `.zip` loader, tar/arXiv extractor, Cloudflare Worker code & tests (`602a006`..`cb46921`; Cloudflare live deploy postponed until creds provided) |
| **M3** | **Done** | Off-thread Module Web Worker, interactive Vanilla TS scorecard UI, action plan, export controls, subdir picker, collapsible Scope & Limitations panel, XSS DOM tests (`515ba21`..`405ea81`) + Playwright Chromium E2E suite in CI (`828246c`; 8/8 passing) |
| **M4** | **Done** | Live benchmark validation against `ANRGUSC/lean-engineering-study` repos, scanner hardening & regression fixtures (`395292e`, `6f685a5`; 9 test files, 55/55 passing), `v1.0.0` launch (`c7648a2`) |
| **v1.1 UX Polish** | **Done** | Focused Triage UX redesign (`d92b674`, `v1.1.0` — merged top bar, collapsed options on permalinks, verdict-first hero with inline `Export ▾` menu & 1-line summary, triage-sorted categories) + prominent verdict/category issue-reporting links (`5ac5533`..`cdfbc08`, `v1.1.1`) |
| **M5 (v2)** | **Live** | Clean-room two-phase Docker sandbox (`v2/sandbox/`, public `ghcr.io/anrgusc/cleansheet-sandbox:v2`), combined CLI (`v2/cli/` with nested `lean/` package auto-detection), reusable Sigstore-attested `.github/workflows/verify.yml`, `ANRGUSC` GitHub App–authenticated Cloudflare Worker (`/verify`, `/verify/status`, `/verify/record`, `VERIFY_CACHE` KV), `v2/reviewer-fork/` template, frontend v2 dynamic bridge & UI panel. **Live E2E verified** via `POST /verify` on `electronjoe/lifo-backpressure-lean@94cc56f` (run `#46226359760`: Lean `v4.33.1` + Mathlib offline `--network=none` build passed in 83.6s, 19 modules / 122 theorems axiom-clean, Sigstore OIDC attested, permanently cached in KV → `cLEANsheet Verified Gold`) |
| **v2.4–2.5 UX & Diagnostics** | **Live** | Unified 2-step certification stepper (`Step 1: Static Hygiene → Step 2: Kernel Verification → Verified Gold`) replacing redundant verdict/handoff banners; removed verbose comparison table; streamlined Step 2 runner showing 1 recommended option + collapsed alternatives and collapsing runner options after ANY completed run; moved `Terminology & Guide` + `Scope & Limitations` into an in-place top-bar modal; expandable Step 2 Pass/Warn/Fail checklist + strict `fail_no_default_target` check with permissive `lake build <declared_libs>` fallback & axiom analysis (`verifierVersion 2.1.0`); red `✗ 3. Offline Build` live progress state on build failure |
| **v2.5.1–2.6.0 Zero-LLM Coverage** | **Live** | Companion scope/correspondence docs (`SCOPE.md`, `REPRODUCIBILITY.md`, `THEOREMS.md`, `COVERAGE.md`, `AUDIT.md`) in Category 6 (`v2.5.1`); expanded Category 2 detection (`@[extern]`, `@[csimp]`, `attribute [...]`, `run_cmd`, global custom fixity `infix`/`prefix`/`postfix`, `v2.5.2`); third-party `lake-manifest.json` Git dependency highlighting in Category 3 (`v2.5.3`); branded USC Cardinal & Gold SVG/PNG favicon (`v2.5.4`); v1 static + v2 compiled-`Expr` Lean default-value / totalization hazard scanner calibrated on the engineering benchmark (`v2.6.0`; 10/10 Vitest files, 82/82 unit tests + 12/12 Playwright E2E passing) |
| **arXiv Monitor Phase 1 (`v2.6.1`)** | **Live** | Isolated Cloudflare Worker (`monitor-worker/`, `https://cleansheet-monitor.northernlightssoftware.workers.dev`, cron `0 3 * * 1-5` UTC) with durable `DailyArxivMonitorWorkflow` (`step.do`/`step.sleep`), Phase 2–ready D1 (`cleansheet-monitor-db`) + R2 (`cleansheet-monitor-snapshots`) + shared `VERIFY_CACHE` KV, bot-only `≤ 30k` LoC `verify.yml` dispatch (`timeout-minutes: 20`), 20-min stale + GH Actions status timeout reconciliation, `gemini-flash-latest` 4-way role tagger with auto-discovery fallback, Findings TL;DR + `Repo Match` legend + public GitHub contact hints + softened author drafts, and Cloudflare Email Sending on `scotthmoeller.com` → `scott.h.moeller@gmail.com,bkrishna@usc.edu`. |
| **Round 2 UX, Outreach & Phase 2 Showcase (`v2.7.0`–`v2.7.1`)** | **Live** | Resolved `T7–T13`: rich-HTML copyable outreach draft cards (linked `cLEANsheet` repo, anchored scorecard URLs, two constructive `Good Examples to Follow` showcase link variants, bullets), `GET /s/:shortId` 302 redirects, plain-English `"cryptographically attested"` copy, explicit 1-line no-draft reasons + footer draft-policy note; per-finding Markdown `Copy` buttons + complete **Copy AI Fix Prompt (All Findings)** & `Download .md` in `Recommended Fixes` (`v2.7.1`: exact rule-to-remediation deduplication + all remaining Category Breakdown `fail`/`warn`/`info` findings + dynamic clean-room & kernel-`Expr` totalization review notes); self-explanatory plain-English rubric copy + inline `Glossary` links + `Sigstore / Cryptographic Build Attestation` glossary entry; always-discoverable `Re-run on Latest Commit` / `Re-run on Latest Version` controls; `AIM272_lean` re-verified (`41` modules / `441` theorems → `Verified Gold` in D1 + R2); read-only CORS `GET /feed.json` + chronological **Good Examples to Follow** showcase (`?view=examples`). See [Phase 1 & 2 Plan](./arxiv-monitor-phase1-plan.md). |
| **Round 3 Outreach, Bronze Pilot, Backfill & Impact Tracking (`v2.8.0`)** | **Live** | Resolved `T14–T20`: tightened all outreach drafts to 3 short scannable paragraphs with early paragraph-2 scorecard links & zero inline warning bullet walls (`T14`); added optional learning-oriented `pilot_bronze_feedback` drafts clearly badged for operator review before sending + updated `OUTREACH_DRAFT_POLICY_NOTE` (`T15`); removed `"— never a ranking or leaderboard."` from `Good Examples to Follow` (`T16`); added idempotent `POST /admin/seed` backfill + legacy `2.0.0` `VERIFY_CACHE` lookup parity and seeded historical Verified Gold repos (`electronjoe/lifo-backpressure-lean`, `magbenji/discrete-modified-gradient-lean`, `mrigank-script/spar-streaming-prior-anchored-ridge`) without re-emailing (`T17`); added D1 migration `0002_impact_tracking.sql` + weekly Friday / `POST /admin/check-impact` / `GET /admin/impact` feedback-impact tracking + `"Author Improvements Detected"` digest summary (`T18`); created `false-positive`/`triage` GitHub labels, pre-filled `report_type` in `buildIssueReportUrl`, and clarified `Report false positive (GitHub ↗)` copy & GitHub-login tooltips (`T19`); audited all 7 `review_manually` entries ([T20 report](./review-manually-triage-2026-12-02.md)) and fixed the P4 `comparator.json` shared-definitions closure bug affecting `gaetanserre/CompactSVGD` (`T20`). **17/17 Vitest files, 118/118 unit tests passing.** |
| **v2 Constructive vs. Classical Axiom Profiling & `noncomputable` Statement Audit (`v2.9.0`)** | **Live** | Extended `v2/sandbox/check_axioms.lean` (modeled on Proof Rosetta's `audit_lean.py`) to emit explicit constructive-vs-classical axiom profiles (`Constructive (0 axioms)` vs. `Standard Lean axioms (...)` vs. `Standard classical axioms (...)`) with per-theorem counts (`constructiveTheorems`, `classicalTheorems`, `standardNonClassicalTheorems`) and to report local `noncomputable` constants reachable from exported theorem statements (`ci.type` + local definitions, never proof bodies); threaded additive fields through `v2/sandbox/container_entry.py`, `v2/sandbox/run_cleanroom.py`, `src/core/types.ts`, `src/core/dynamic/index.ts`, `src/core/export/` (Markdown + AI Fix Prompt), and the Step 2 checklist in `src/ui/components/dynamic-panel.ts` (preserving 100% compatibility with cached `2.0.0`/`2.1.0` KV entries). **18/18 Vitest files, 121/121 unit tests + 12/12 Playwright E2E passing.** |
| **Unified `Findings & Fixes` UX, 4-CPU Clean-Room & Pre-Gate Parity (`v2.10.0`)** | **Live** | Merged `Recommended Fixes` + `Category Breakdown` into one clean **`Findings & Fixes`** card ([findings-panel.ts](../src/ui/components/findings-panel.ts)) sorted strictly `P0 · Blocker → P1 · Unlocks Gold → P2 · Polish` (aligned with rubric Gold-gating) + quiet collapsed **Informational Notes** drawer; every finding starts as a 1-line accordion expanding to **Why it matters**, **Detected** `file:line` chips/snippets, **How to fix** (+ copyable templates), and per-finding **Copy for AI** across all 32 static rules (plus **Expand all**, **Copy AI Fix Prompt (All Findings)**, and **Download `.md`**); fixed `cloudflare-worker` server-side static pre-gate to fetch `isComparatorConfigPath` + `isCompanionDocFilename` (`d5f24f1`, unlocking `gaetanserre/CompactSVGD` → **Verified Gold**, `221` theorems); upgraded free-tier public `ubuntu-latest` `.github/workflows/verify.yml` to auto-use up to `4` CPUs / `12g` RAM / `pids-limit 512` / `960s` Phase B timeout (`e99977a`, passing `silsilatun/optimal_auction_lean` in `484s` with `750` audited theorems); updated daily monitor outreach drafts to encourage sharing `anrgusc.github.io/cLEANsheet/` with colleagues (`31da6d3`). **18/18 Vitest files, 124/124 unit tests + 12/12 Playwright E2E passing.** |
| **arXiv Monitor Phase 3a: Verified Gold Auto-Outreach & Inbound Routing** | **Live** | Automated positive-only **Verified Gold** author emails from `Scott Moeller <cleansheet@scotthmoeller.com>` (`BCC: scott.h.moeller@gmail.com, bkrishna@usc.edu`), gated to strict `verified_gold` + `Gold` + `>0` theorems + `attribution_score ≥ 0.50`, max `5`/day, `120s` durable `step.sleep` metering, priority contact discovery (`arXiv LaTeX → HTML5 → PDF → GitHub profile → GitHub commit`), permanent once-ever author deduplication (`outreach_sent_recipients` in D1 migration `0004_gold_auto_outreach.sql`), HMAC-signed `GET`/`POST /unsubscribe` & RFC 8058 `List-Unsubscribe-Post` opt-out (`outreach_suppressions`), Cloudflare Email Routing on `scotthmoeller.com` dual-forwarding inbound replies via `cleansheet-monitor`'s `email()` handler, controlled `POST /admin/send-gold-outreach` & Workflow backlog mode, and tightened 2-bullet rich-HTML/plain-text copy across all 4 outreach templates (`45abfcba`, `85b4a74d`). **23/23 Vitest unit files (183 tests) + 6/6 `workerd` E2E files (19 tests) passing.** |

---

## 1. Locked-In Design Decisions

The following decisions anchor this plan and resolve the key architectural forks between v1 and v2:

| Decision Area | Agreed Choice |
| :--- | :--- |
| **Release Sequencing** | Ship **v1 (static GitHub Pages hygiene grader)** end-to-end first (`M0–M4`), then execute **v2 (dynamic clean-room verification)** (`M5`). |
| **Tech Stack** | **Simple, pretty, reliable:** Standard `npm` + **Vite** + **TypeScript** + **framework-free Vanilla DOM** + **hand-crafted modern CSS** (no `pnpm` workspaces, no React, no Tailwind). Only two tiny runtime dependencies (`smol-toml`, `fflate`), with strict folder isolation so `src/core/` has zero DOM/Node dependencies and is directly reusable in v2. |
| **Hosting** | GitHub Pages subpath (`https://anrgusc.github.io/cLEANsheet/`, Vite `base: '/cLEANsheet/'`). Custom domain deferred. |
| **Companion Reference Repo** | Port exact patterns, exclusion heuristics, and regression tests from [`ANRGUSC/lean-engineering-study`](https://github.com/ANRGUSC/lean-engineering-study). |
| **arXiv ID Lookup & NAT Fallback (v1)** | Deploy a **tiny stateless Cloudflare Worker** (`cloudflare-worker/`) in v1 for (a) one-click arXiv ID fetching (**`e-print` raw `.tex` first**, stripping figures/PDFs inside the Worker so only tiny `.tex` text reaches the browser, HTML5 fallback, 24h Cloudflare cache) and (b) a **5-min cached read-only GitHub App fallback** (`GET /gh-tree/...`, `5,000 req/hr`, zero write scope) triggered automatically only when a browser on shared campus/conference NAT hits unauthenticated GitHub `403`. Gracefully degrades if unconfigured, and is reused in v2 for the gated clean-room verifier. |
| **Double-Blind Conference Support (v1)** | Include a **client-side `.zip` dropzone** (`fflate`, 100% local in-browser, zero uploads) in v1 so double-blind reviewers can audit OpenReview supplementary `.zip` archives. Defer third-party `anonymous.4open.science` URL scraping to post-v1. |
| **Rubric Edge Cases (Locked)** | (1) **Waive missing `lake-manifest.json`** for zero-dependency Lean 4 Core repos (`lakefile.*` declares zero external `require`s). (2) **Cap intentional, README-disclosed `Axioms.lean` at Silver (`Warn`)** rather than Bronze (`Fail`). (3) **Lakefile-scoped `sorry`/`admit`:** hits in `lean_lib` roots `Fail` (Bronze); hits strictly inside `test/`/`examples/`/`scripts/` outside `lean_lib` emit **`Warn` (Silver cap)** rather than silently passing Gold. (4) **`local`/`scoped notation`** is informational (does not block Gold). (5) Keep **survey §2.3 `Static Gold` criteria** paired with an explicit Evidence Pill (`CI: lake build` vs. `#print axioms`) and a stale-`HEAD` banner on pinned permalinks. |
| **v2 Abuse & Billing Controls** | Run free public `ubuntu-latest` runners (`$0/min`) gated by the Cloudflare Worker (**execute:** GitHub OAuth / reviewer passcodes, v1 static pre-gate `≤ 15k` LoC, permanent SHA dedup cache, `max-parallel: 2` + `30–50`/day cap, `--network=none` + `20 min` job timeout + `retention-days: 1`, plus **Reviewer Fork Runner** fallback `<reviewer>/cleansheet-runner`). **Defer:** migrating verifier to a separate GitHub org until volume or concurrency warrants it. |

---

## 2. Phase Overview

```mermaid
flowchart LR
    M0["M0: Repo Bootstrap &<br/>GitHub Pages CI"] --> M1["M1: Pure Static Engine<br/>(src/core + Parity Suite)"]
    M1 --> M2["M2: GitHub & arXiv Ingestion<br/>(src/github + CF Worker)"]
    M2 --> M3["M3: Vanilla TS Web UI<br/>(src/ui + Web Worker)"]
    M3 --> M4["M4: Benchmark Validation &<br/>v1.0.0 Launch"]
    M4 -.->|"v1 Shipped"| M5["M5 (v2): Clean-Room CLI,<br/>Gated Pool & Fork Fallback"]
```

---

## 3. Detailed v1 Execution Plan (Milestones M0–M4)

### M0 — Repository Bootstrap & Continuous Pages Deploy
**Goal:** Establish a fast, minimal TypeScript toolchain and verify automated deployment to `https://anrgusc.github.io/cLEANsheet/` on day one.

**Deliverables:**
- `package.json` (standard `npm`, scripts: `dev`, `build`, `typecheck`, `test`, `test:e2e`, `lint`)
- `tsconfig.json` (`strict: true`, `noUncheckedIndexedAccess: true`, ES2022 target)
- `vite.config.ts` (`base: '/cLEANsheet/'`, module Web Worker support)
- `vitest.config.ts`, `playwright.config.ts`, minimal ESLint config (enforcing zero DOM/Node imports in `src/core/` and banning `.innerHTML` / `.outerHTML` / `insertAdjacentHTML` in `src/ui/`)
- `index.html` with strict Content Security Policy (`default-src 'self'`, `connect-src 'self' https://api.github.com https://raw.githubusercontent.com https://*.workers.dev`)
- `src/core/metadata.ts` (single constant file holding tool version, rubric version `1.0.0`, citation BibTeX, and placeholder `arXiv:XXXX.XXXXX` for easy 1-line updates)
- `.github/ISSUE_TEMPLATE/bug-report.yml` (structured GitHub Issue Form for tool failures & false-positive reports)
- `.github/workflows/ci.yml` (typecheck + Vitest + Vite build on PRs/pushes)
- `.github/workflows/deploy-pages.yml` (build + `actions/deploy-pages@v4` on `main`)

**Exit Criteria:**
- `npm run typecheck && npm test && npm run build` passes cleanly.
- Placeholder landing shell deploys live to `https://anrgusc.github.io/cLEANsheet/`.

---

### M1 — Pure Static Analysis Engine (`src/core/`) & Parity Suite
**Goal:** Port and test the entire deterministic analysis engine with 100% behavioral parity against `ANRGUSC/lean-engineering-study` and zero DOM/Node dependencies.

**Tasks:**
1. **Domain Types & Schema (`src/core/types.ts`):**
   - Define `RepoSnapshot`, `ScopedWorkspace`, `ExtractedSignals`, and `ScorecardReportV1` (`cleansheet-report.v1`).
2. **Line-Preserving Lexers (`src/core/lexer/`):**
   - `lean.ts`: Single-pass finite-state comment stripper (`--`, nested `/- ... -/`, string literals, char literals, `«...»` escaped identifiers) replacing comments with spaces while preserving `\n` verbatim; binary-search `indexToLine()`.
   - `latex.ts`: Unescaped `%` comment stripper preserving line numbers.
3. **Scope & Exclusion Filter (`src/core/scope/`):**
   - Port vendored/build/scratch exclusions from `ANRGUSC/lean-engineering-study/scripts/analyze_phase_c1_15cat.py` (`.git/`, `.lake/`, `lake-packages/`, `build/`, `vendor/`, `third_party/`, `scratch/`, `logs/`, etc.).
   - Implement `subdir` scoping: restrict `.lean` grading to `subdir` while walking upward to resolve `lean-toolchain`, `lakefile.*`, `lake-manifest.json`, `README*`, `LICENSE*`, and `.github/workflows/*`.
   - Track owned LoC and excluded LoC separately.
4. **Six Deterministic Scanners (`src/core/scanners/`):**
   - Port `src/patterns.py` and `src/profile_artifacts.py` from `ANRGUSC/lean-engineering-study`:
     - `lean-soundness.ts` (Category 1): `sorry`, `sorryAx`, tactic `admit` (guarding TrustBound `| admit`), declaration-anchored `axiom`, `native_decide`, `Lean.ofReduceBool`, `ofReduceNat`, `Lean.trustCompiler`, `#print axioms` / `Lean.collectAxioms`, dedicated `Axioms.lean` check; parse `lakefile.*` `lean_lib` roots so library hits `Fail` (Bronze) while hits strictly inside `test/`/`examples/`/`scripts/` outside `lean_lib` emit **`Warn` (capped at Silver)**.
     - `lean-meta.ts` (Category 2): `unsafe`, `@[implemented_by]`, top-level `#eval`, `macro_rules`/`elab`/`syntax` overrides (`local`/`scoped notation` surfaced informatively without blocking Gold), P4 `Challenge.lean`/`Solution.lean`/`Spec.lean` detection.
     - `packaging.ts` (Category 3): `lean-toolchain` validation (`TOOLCHAIN_RE`), `lakefile.toml` (via `smol-toml`) & comment-stripped `lakefile.lean` scanning for external `require`s and relative paths escaping the repo root (`../outside`) or missing in tree (allowing valid internal `./SubPkg` paths), `lake-manifest.json` pinned `rev` check (with zero-dependency waiver), `.github/workflows/*` CI audit scanner.
     - `semantics.ts` (Category 4): `import Mathlib` coverage, `def`/`structure`/`class` vs. `theorem`/`lemma` counts, non-vacuity witnesses (`example ... ∃`), paradigm detection (`P1` / `P3` / `P4`), and **Zero-Mathlib Operational Model Guard**.
     - `scale.ts` (Category 5): Paper-owned non-empty LoC, file/theorem averages, compact `<250`-line spec module detection, `>15k` compact ceiling & `>20k` Mode #10 bloat thresholds.
     - `provenance.ts` & `latex.ts` (Category 6): README correspondence table, scope/limitations section, `LICENSE`, AI-disclosure keywords; LaTeX blueprint macros (`\inputleannode`, `\leanok`, `\uses`), theorem/lemma/proposition counts, AI-disclosure parity.
5. **Rubric Evaluator & Remediation Engine (`src/core/rubric/`, `src/core/remediation/`, `src/core/export/`):**
   - Declarative `RUBRIC_V1` rules with the two locked-in edge cases (zero-dep `lake-manifest.json` waiver; README-disclosed `Axioms.lean` capped at Silver).
   - Priority-ordered (`P0` → `P1` → `P2`) remediation generator with parameterized copyable templates (`lean-toolchain`, `Audit.lean`, `.github/workflows/lean-ci.yml`, non-vacuity `example`, README correspondence table).
   - Deterministic `cleansheet-report.v1.json`, Markdown summary report, Shields.io static badge, canonical permalink, and **pre-filled GitHub Issue URL builder (`issue-link.ts`)** (strictly redacting PATs and private/local file contents, with safe URL-length truncation).
6. **Parity & Fixture Test Suite (`test/parity/`, `test/fixtures/`):**
   - Port all test cases from `ANRGUSC/lean-engineering-study/tests/test_patterns.py`.
   - Build 6 golden `RepoSnapshot` fixtures (Gold P4, Silver P1 bloated, Silver disclosed `Axioms.lean`, Bronze Mode #12 broken `../`, Bronze live `sorry`/`native_decide`, Zero-Mathlib operational model without `lake-manifest.json`, and monorepo with `subdir` + vendored noise).

**Exit Criteria:**
- 100% pass rate across ported parity tests and golden repo fixtures.
- Verified zero DOM or Node `fs` imports inside `src/core/` (enforced via ESLint rule / tsconfig).

---

### M2 — GitHub & arXiv Ingestion Layer (`src/github/` + `cloudflare-worker/`)
**Goal:** Fetch any public GitHub Lean 4 repository cleanly within browser rate limits and memory budgets, plus enable one-click arXiv ID fetching via the stateless Cloudflare Worker.

**Tasks:**
1. **URL Parser (`src/github/url-parser.ts`):**
   - Handle `owner/repo`, `https://github.com/owner/repo`, `.git` suffix, and `.../tree/<ref>/<subdir>` (including branch names containing `/`).
2. **Hybrid GitHub Fetcher (`src/github/client.ts`):**
   - 2–3 REST API calls per scan: repo metadata, ref → 40-char immutable SHA, and `git/trees/{sha}?recursive=1` (with non-recursive subtree walk fallback when `truncated: true`).
   - Parallel raw file fetching from `raw.githubusercontent.com/{owner}/{repo}/{sha}/{path}` (per-segment `encodeURIComponent`, concurrency pool = 6–8, `AbortSignal`, jittered exponential backoff on `429`/`5xx`, `0` REST quota). Track unrecovered file fetch errors explicitly as **`Incomplete Scan`** (never issuing `Gold` on partial data).
   - Authenticated PAT mode (transient in-memory only, with 1-click link to GitHub's zero-scope fine-grained read-only token page) using batched GraphQL/REST queries for private repos or 5,000 req/hr limit.
   - Friendly error states for `404` (private/missing repo), `403` rate limit (displaying reset countdown + optional PAT input), and network failures.
   - **Local / Double-Blind `.zip` Archive Loader (`src/github/local-zip.ts`):** Client-side `fflate` `.zip` extractor producing a `RepoSnapshot` strictly in-browser (zero network uploads) so double-blind conference reviewers can audit OpenReview supplementary `.zip` submissions directly.
3. **Pre-Download Budget Guardrails (`src/github/budget.ts`):**
   - Apply `src/core/scope/` exclusions on the tree manifest *before* downloading bodies.
   - Enforce soft cap (`400` `.lean` files / `20 MB`) and hard cap (`1,000` files / `50 MB`).
   - When exceeded without a `subdir`, rank candidate Lean package subdirectories (presence of `lakefile.*`/`lean-toolchain` + `.lean` file count) for the interactive Subdirectory Picker.
4. **Immutable SHA Cache (`src/github/cache.ts`):**
   - Cache fetched file bodies in IndexedDB (LRU cap ~50 MB) keyed by `(owner, repo, sha, path)`.
5. **Companion `.tex` & arXiv Ingestion (`src/github/arxiv.ts` + `cloudflare-worker/`):**
   - Auto-detect in-repo `.tex` files and `blueprint/src/`.
   - Client-side `.tex` / `.tar.gz` dropzone extractor via `fflate`.
   - Build and deploy tiny `cloudflare-worker/src/index.ts` with two v1 endpoints (CORS restricted to `https://anrgusc.github.io` + `localhost` in dev, per-IP rate limits, zero request logging):
     - `GET /arxiv/:id`: strict `ARXIV_ID_RE`, arXiv-compliant `User-Agent`, **`arxiv.org/e-print/{id}` raw `.tex` first** (unpacking inside the Worker and stripping multi-MB PDFs/images so only tiny `.tex` JSON reaches the browser, preserving raw blueprint macros), `arxiv.org/html/{id}` fallback, 24h Cloudflare Cache API (`caches.default`), and graceful PDF-only handling.
     - `GET /gh-tree/:owner/:repo/:ref`: read-only GitHub App fallback (`5,000 req/hr`, zero write scope) with 5-minute edge cache, invoked automatically only when the browser hits unauthenticated GitHub `403` (solving conference/university Wi-Fi NAT exhaustion).
   - Gracefully disable Worker-backed endpoints with helpful fallbacks (local `.tex`/`.tar.gz` dropzone + PAT prompt) whenever `VITE_WORKER_URL` is unset.

**Exit Criteria:**
- Unit/integration tests verify `≤ 3` REST calls on a mocked 150-file public repo, truncated tree handling, monorepo subdir suggestion, and rate-limit error recovery.
- Cloudflare Worker fetches and parses a real public arXiv paper end-to-end with CORS verified.

---

### M3 — Clean, Framework-Free Web UI (`src/ui/` + `src/worker/`)
**Goal:** Deliver a crisp, fast, 30-second-legible executive scorecard in Vanilla TypeScript + modern CSS with zero main-thread jank.

**Tasks:**
1. **Off-Thread Web Worker (`src/worker/scan.worker.ts`):**
   - Run `src/github/` fetch + `src/core/` analysis off the main thread with typed progress messages (`Resolving commit SHA` → `Listing files` → `Fetching N/M files` → `Evaluating 6 categories`) and instant cancellation.
2. **Input Bar & URL State Sync (`src/ui/components/input-form.ts`):**
   - Single prominent GitHub URL box (auto-extracting pasted `tree/<ref>/<subdir>` links), collapsible "Advanced" row (`ref`, `subdir`, companion `.tex` path or arXiv ID, local `.tex`/`.tar.gz` dropzone, transient in-memory PAT).
   - Auto-run scan when `?repo=...` is present in the URL; canonicalize URL via `history.replaceState` to the resolved 40-char commit SHA.
3. **Subdirectory Picker Modal (`src/ui/components/subdir-picker.ts`):**
   - Shown automatically when a monorepo exceeds browser fetch budgets, displaying ranked candidate directories with `.lean` counts and one-click selection.
4. **Executive Scorecard Dashboard (`src/ui/components/scorecard.ts`):**
   - **Header Banner:** Tier badge (`Gold` / `Silver` / `Bronze` — *Static Hygiene*, or `Incomplete Scan` warning when any blob fetch failed), `owner/repo@<short-sha>` (with subtle *"behind `main` — Audit latest"* notice if pinned SHA lags default branch `HEAD`), `subdir`, pinned `lean-toolchain`, paper-owned LoC (+ excluded LoC footnote), theorem count, authoring paradigm (`P1`/`P3`/`P4`), explicit Gold evidence badge (`CI: lake build` vs. `#print axioms`), and zero-Mathlib operational-model note when triggered.
   - **6-Row Grading Matrix:** Compact `Pass` / `Warn` / `Fail` pills, summary counts, and expandable drawers showing exact trimmed snippets and clickable GitHub `file:line` permalinks (rendered strictly as text—never `innerHTML` on untrusted repo content).
5. **"Path to a cLEANsheet" Action Plan (`src/ui/components/action-plan.ts`):**
   - Priority-grouped next steps (`P0` blockers → `P1` Gold unlockers → `P2` polish) with one-click Copy buttons on parameterized templates.
6. **Export Bar, Issue Reporting & Honest Trust-Boundary Footer (`src/ui/components/export-bar.ts`):**
   - One-click **Copy Permalink**, **Copy README Badge** (Shields.io static badge linked to pinned permalink), **Download JSON** (`cleansheet-report.v1.json`), **Copy Markdown Summary**, **Print / Save PDF**, and **Report Bug / False Positive** (pre-filled GitHub Issue link on `ANRGUSC/cLEANsheet/issues/new`, also surfaced on scan error banners and per-finding `file:line` drawers with a "Copy Sanitized Debug Info" fallback).
   - Explicit v1 trust-boundary footer citing Moeller & Krishnamachari (2026) (`src/core/metadata.ts`).
7. **Visual Polish & Styling (`src/ui/styles/`):**
   - Clean, refined academic dashboard aesthetic (high-contrast typography, light/dark support via `prefers-color-scheme` + toggle, responsive mobile layout, `@media print` stylesheet).
8. **Playwright E2E Suite (`test/e2e/`):**
   - Mocked GitHub + Worker routes testing permalink load, SHA canonicalization, subdir picker flow, rate-limit UX, copy/download exports, XSS safety, and zero unauthorized external requests.

**Exit Criteria:**
- All Vitest + Playwright tests pass in CI.
- Production bundle stays lightweight (`< 40 KB` gzipped JS/CSS excluding `fflate`/`smol-toml`) and Lighthouse Accessibility/Best Practices ≥ 95.

---

### M4 — Benchmark Validation & v1.0.0 Launch
**Goal:** Validate v1 against real repositories from the survey paper before public release.

**Tasks:**
1. Run live audits via the deployed GitHub Pages build against a representative sample of repositories from `ANRGUSC/lean-engineering-study` (covering Gold P4, Silver P1 bloated, Bronze Mode #12 packaging failures, Bronze `sorry`/`native_decide`, zero-Mathlib operational models, and multi-paper monorepos).
2. Cross-check v1 UI counts and tiers against the survey's published ground-truth classifications; fix any parser edge cases and lock them in as permanent regression tests in `test/parity/`.
3. Finalize `README.md` with quickstart, live demo link, local dev instructions, and citation block; tag `v1.0.0`.

**Exit Criteria:**
- Exact tier & static red-flag agreement on the survey's compact benchmark set.
- `v1.0.0` live and verified at `https://anrgusc.github.io/cLEANsheet/`.

---

## 4. Detailed v2 Execution Plan (Post-v1: Milestone M5)

### M5 — Dynamic Clean-Room Verification (`v2/` + Extended Cloudflare Worker)
**Goal:** Upgrade `cLEANsheet Static Gold` → **`cLEANsheet Verified Gold`** via offline clean-room kernel execution with `$0` ANRG compute cost and one-click reviewer ergonomics.

**Tasks:**
1. **Clean-Room Sandbox & CLI (`v2/cli/`, `v2/sandbox/`):**
   - Port `sandbox/check_axioms.lean`, `sandbox/Dockerfile`, and two-phase runner (`Phase A` host cache prep cloning **all** pinned `rev` Git dependencies from `lake-manifest.json` + Mathlib `.olean` cache mounted read-only into Phase B; `Phase B` `--network=none`, `--user=65534:65534`, `--cap-drop=ALL`, `--pids-limit=256`, `timeout-minutes: 15`) from `ANRGUSC/lean-engineering-study`.
   - Include standard `ubuntu-latest` disk-reclaim step in `verify.yml` (removing preinstalled dotnet/Android/GHC SDKs frees ~25–30 GB) to prevent `No space left on device` on Mathlib builds.
   - Reuse `src/core/` directly inside the CLI for combined static + dynamic `cleansheet-dynamic.v2.json` output.
   - Publish minimal base container image as a public package on `ghcr.io` (`$0` storage/bandwidth).
2. **Reusable GitHub Workflow & Sigstore Attestations (`.github/workflows/verify.yml`):**
   - Standard `ubuntu-latest` runners only (`$0/min` on public repo), `max-parallel: 2`, `timeout-minutes: 15`, `retention-days: 1` on tiny JSON artifacts (`~5 KB`).
   - Sign `cleansheet-dynamic.v2.json` via `actions/attest-build-provenance` (GitHub OIDC + Sigstore).
3. **Extend Cloudflare Worker Gatekeeper (`cloudflare-worker/`):**
   - Add `/verify` dispatch endpoint enforcing:
     - GitHub OAuth login (rejecting accounts `< 30 days` old) **or** conference/journal reviewer passcodes
     - Per-user daily quota (`3`/day) + hard global daily cap (`30–50`/day)
     - **v1 Static Pre-Gate** (official `lean-toolchain`, valid `lakefile.*`, zero live `sorry`/`admit`/`native_decide`, `≤ 15k` owned LoC)
     - **Permanent SHA-Keyed Cache** (Cloudflare KV/R2 or public results branch) so every commit is built at most once.
4. **Reviewer Fork Runner Fallback (`cleansheet-runner` template):**
   - Publish minimal public template repo for 1-click reviewer forking (`<reviewer>/cleansheet-runner`), wired into the UI whenever daily pool caps or the `15k` LoC compact ceiling are hit.
5. **Frontend v2 Bridge (`src/github/dynamic-bridge.ts` + UI panel):**
   - Auto-detect cached verifications or Sigstore provenance (`job_workflow_ref` matching `ANRGUSC/cLEANsheet/.github/workflows/verify.yml@v2` + `runner_environment === "github-hosted"`) to display **`cLEANsheet Verified Gold`** (and label local CLI uploads / unverified runs honestly as **`Self-Reported Dynamic Result`**).
6. **Deferred Trigger:**
   - Track weekly build counts & org Actions concurrency; migrate the verifier workflow to a separate GitHub org (`cleansheet-verify`) only if volume or concurrency warrants isolation from `ANRGUSC`.

---

## 5. Pre-Launch Operational Checklist (Action Items Along the Way)

These lightweight setup items don't block starting M0/M1, and can be knocked out right when needed:

- [x] **M0:** Enable GitHub Pages in `ANRGUSC/cLEANsheet` repo settings (**Settings → Pages → Source: GitHub Actions**) — enabled via `gh api`, live at `https://anrgusc.github.io/cLEANsheet/`.
- [x] **M1:** Confirm `https://github.com/ANRGUSC/lean-engineering-study` is accessible and pull `src/patterns.py`, `tests/test_patterns.py`, `src/profile_artifacts.py`, and `scripts/analyze_phase_c1_15cat.py` directly for 100% parity.
- [x] **M2:** Provision Cloudflare Worker (`cleansheet-worker.northernlightssoftware.workers.dev`) with `VERIFY_CACHE` KV namespace and set `VITE_WORKER_URL` in GitHub Actions variables *(optional: add zero-write `GITHUB_READONLY_TOKEN` secret for 5,000 req/hr NAT fallback)*.
- [x] **M4 (Interim):** Replaced placeholder `arXiv:XXXX.XXXXX` in `src/core/metadata.ts` and `README.md` with direct links to the rolling CI PDF build (`lean-adoption-2026.pdf`) for *"Lean Adoption in Engineering Research"* *(swap to arXiv ID once posted)*.
- [x] **M5 (v2.0.0):** Register `ANRGUSC` org-owned GitHub App (`cLEANsheet Verifier`, installed on `ANRGUSC/cLEANsheet` with `Actions: Read & write` + `Metadata: Read-only`) and upload `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, and `GITHUB_APP_PRIVATE_KEY` to Cloudflare Worker secrets (`poolConfigured: true` verified live; `VERIFY_CALLBACK_SECRET` and `VERIFY_CACHE` KV synced).
- [x] **v2.1.0 (UX & OAuth):** Register zero-scope `ANRGUSC` OAuth App (`cLEANsheet Sign-In`), upload `GITHUB_OAUTH_CLIENT_ID` & `GITHUB_OAUTH_CLIENT_SECRET`, deploy Worker (`oauthConfigured: true`, quotas bumped to `10`/user & `100`/global per UTC day), and ship Two-Tab Certification UX, async progress/reload recovery, AI-agent fix prompt copy, inline error escalation, and expandable paper glossary.
- [x] **v2.2.0 (Auditor Terminology & Repo-Switch Fix):** Renamed `"hygiene grader"` / `"Grade Repository"` copy to `"auditor"` / `"Audit Repository"` across web app, metadata, and docs; fixed stale `ref`/`subdir`/companion-paper persistence when switching to a new repository after a pinned permalink or returning home.
- [x] **v2.3.0 (Real-Time Progressive Runner Telemetry):** Added authenticated `POST /verify/progress` callback in Cloudflare Worker + trusted host pings in `.github/workflows/verify.yml` and `v2/sandbox/run_cleanroom.py` (`cache_prep` → `offline_build` → `attesting` / `failed`, plus exact live run URL); upgraded frontend to automatic 10-second live UI updates and immediate runner-failure surfacing without manual refresh clicks.

---

## 6. Post-v2.0.0 Backlog / To-Do (Zero-LLM Coverage Enhancements)

Small, strictly **zero-LLM** additions identified during our November 2026 comparative gap analysis against Proof Rosetta (`build-proof-atlas v0.12.0`) to tighten cLEANsheet's coverage of silent definition traps, metaprogramming escape hatches, dependency transparency, and vacuity—without compromising static/dynamic determinism or browser speed:

- [x] **Lean Default-Value / Totalization Hazard Scanner (v1 Static & v2 Dynamic — shipped in `v2.6.0`):** Ported Proof Rosetta's deterministic totalization-trap inventory (`x / 0 = 0`, `0⁻¹ = 0` / `Matrix.inv` / `Ring.inverse`, truncated `ℕ` subtraction, `Real.log`/`logb`/`sqrt`, `ENNReal.toReal`/`toNNReal`/`ofReal`, `sInf`/`sSup`/`iInf`/`iSup`, `Filter.limUnder`, `tsum`, Bochner/interval integrals, `MeasureTheory.condExp`, `deriv`/`fderiv`, `Function.invFun`, excluding division/inversion by nonzero numerals) across both v1 linear-time statement/definition scanning (`src/core/lexer/lean.ts`, `src/core/scanners/lean-files.ts`, `src/core/rubric/index.ts`) and v2 kernel-typed compiled-`Expr` scanning (`v2/sandbox/check_axioms.lean`, `v2/sandbox/container_entry.py`, `v2/sandbox/run_cleanroom.py`, `src/core/dynamic/index.ts`, `src/ui/components/dynamic-panel.ts`). Calibrated against 57 compact benchmark repositories in `lean-engineering-study` (eliminating `Equiv.invFun` field, `open`/`import`, declaration-name, backtick, and proof-body false positives; confirming 78.9% prevalence across engineering papers) and surfaced strictly as an informational review-triage signal (`totalization_hazards_review` in Category 4 and collapsed kernel-`Expr` row in Step 2) with zero rubric penalty.
- [x] **`noncomputable`, Constructive vs. Classical Axiom Profiling & Third-Party Manifest Flagging (v1/v2 — completed in `v2.9.0`):**
  - [x] *(Shipped in `v2.9.0`)* Extended `v2/sandbox/check_axioms.lean` (referencing Proof Rosetta's `audit_lean.py`) to emit an explicit constructive-vs-classical profile (`Constructive (0 axioms)` vs. `Standard Lean axioms (...)` vs. `Standard classical axioms (...)` + per-theorem constructive/classical counts) and report local `noncomputable` constants referenced in exported theorem statements (`ci.type` + local definitions, never proof bodies), threaded additively through `v2/sandbox/container_entry.py`, `v2/sandbox/run_cleanroom.py`, `src/core/types.ts`, `src/core/dynamic/index.ts`, `src/core/export/`, and the Step 2 checklist in `src/ui/components/dynamic-panel.ts` without breaking cached `2.0.0`/`2.1.0` KV entries.
  - [x] *(Shipped in `v2.5.3`)* Extended `src/core/scanners/packaging.ts` and `src/core/rubric/index.ts` to list and highlight non-Mathlib / non-`leanprover-community` / non-`leanprover` third-party Git dependencies in `lake-manifest.json` as an informational Category 3 scorecard finding (`third_party_manifest_deps`).
- [x] **Expanded Metaprogramming & Fixity Escape-Hatch Detection (v1 Static — shipped in `v2.5.2`):** Extended Category 2 scanning (`src/core/lexer/lean.ts`, `src/core/rubric/index.ts`, `src/core/remediation/index.ts`) to also flag `@[extern]`, `@[csimp]` (including `attribute [...]` blocks), `run_cmd`, and global custom `infix` / `infixl` / `infixr` / `prefix` / `postfix` declarations (while classifying `local`/`scoped` fixity declarations as benign informational notes and ignoring `prefix`/`postfix` field names).
- [ ] **Opt-In Per-Theorem Non-Vacuity Witness Verification (v2 Dynamic — Stretch):** Evaluate porting Proof Rosetta's compiled-`Expr` witness-proposition derivation (`∀`/`→` binder and guarded-clause extraction into an exact existential satisfiability obligation) into `v2/sandbox/` so repositories supplying witness examples can verify per-theorem non-vacuity at kernel fidelity rather than relying solely on the v1 repo-wide `example ... ∃` regex proxy.
- [x] **Cloudflare Worker Real-`workerd` E2E Test Suite (`monitor-worker` & `cloudflare-worker` — Phases 1–4 shipped `2026-12-04`):** Added an offline `@cloudflare/vitest-plugin` + `@msw/cloudflare` E2E suite (`npm run test:workers`, wired into `npm run check` & CI) running real SQLite D1 migrations, `DailyArxivMonitorWorkflow`, shared `VERIFY_CACHE` KV, R2, and captured `[[send_email]]` payloads across multi-day stateful scenarios (`5/5` files, `16/16` passing in `~4.4s`), extracted pure helper unit tests to `test/monitor-worker/impact-and-ranking.test.ts`, retired the legacy `1,587`-line `makeInMemoryD1()` stub, and added Local Explorer debugging docs. See [Worker E2E Testing Plan](./worker-e2e-testing-plan.md).
- [x] **Recognize Dedicated Companion Scope / Correspondence Docs (`SCOPE.md`, etc.) in Category 6 (v1 Static — shipped in `v2.5.1`):** Extended file fetching (`budget.ts`, `local-zip.ts`, `v2/cli/snapshot-fs.ts`), workspace resolution (`src/core/scope/index.ts`), and Category 6 provenance scanning (`provenance.ts`, `rubric/index.ts`, `remediation/index.ts`) to detect root/scoped/nested/`docs/` companion documentation files (`SCOPE.md`, `REPRODUCIBILITY.md`, `THEOREMS.md`, `COVERAGE.md`, `AUDIT.md`) alongside `README*` for correspondence tables, scope notes, AI disclosures, and axiom disclosures.
