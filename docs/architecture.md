# cLEANsheet — Implementation Architecture

> **Status:** Architectural Design & Implementation Blueprint  
> **Companion Docs:** [Product Description](./product-description.md) · [Implementation Plan](./implementation-plan.md) · [Engineering Premortem](./premortem.md) · [arXiv Monitor Proposal](./arxiv-monitor-proposal.md)  
> **Scope:** v1 Zero-Backend Static Web App (GitHub Pages) + v2 Clean-Room Dynamic CLI & GitHub Action

---

## 1. Architectural Principles

cLEANsheet's architecture is shaped by five hard constraints derived from the product requirements and the empirical findings of Moeller & Krishnamachari (2026):

1. **Deterministic & Zero-LLM:** Identical inputs (`owner/repo`, pinned 40-char commit SHA, optional `subdir` and `.tex` scope) must always produce byte-for-byte identical analysis results and scorecard verdicts.
2. **Zero-Backend v1 (GitHub Pages):** All fetching, lexing, grading, and rendering run client-side in the browser. No server hosts user data, no untrusted repository code is executed, and optional GitHub PATs live strictly in transient memory.
3. **Engine Portability (Write Once, Run Everywhere):** The static analysis core (`src/core/`) must be pure TypeScript with zero DOM or Node.js `fs` dependencies so the exact same code runs in browser Web Workers (v1), local Node CLIs, Vitest parity suites, and GitHub Actions (v2).
4. **Rate-Limit & Scale Resilience:** Unauthenticated GitHub REST API requests are capped at `60 req/hr/IP`, while real Lean 4 repositories span from 200 LoC to multi-million-line monorepos. The ingestion pipeline must minimize REST API calls and enforce pre-download fetch budgets.
5. **Explicit Trust Boundaries:** The data model and UI strictly separate **Static Hygiene** (v1 text/metadata analysis) from **Dynamic Kernel Replay** (v2 offline clean-room Docker execution) and **Layer A Semantic Equivalence** (human/blueprint review).

---

## 2. System Context & High-Level Topology

```mermaid
flowchart TD
    User["User Browser (Author / Reviewer)"]

    subgraph GHPages["GitHub Pages Static Host (v1)"]
        SPA["Web UI (src/ui/)"]
        Worker["Web Worker (src/core/ + src/github/)"]
        Cache["Browser Cache (sessionStorage / IndexedDB)"]
    end

    subgraph GitHub["GitHub Infrastructure"]
        REST["api.github.com (Metadata, SHA, Recursive Tree, Check Runs)"]
        Raw["raw.githubusercontent.com (Immutable Commit-Pinned Blobs)"]
    end

    subgraph V2["v2 Companion Verification (CI / Local)"]
        Action["GitHub Action / CLI (v2/cli/)"]
        PhaseA["Phase A: Trusted Host (Toolchain + Mathlib .olean Cache)"]
        PhaseB["Phase B: Offline Docker (--network=none, lake build + check_axioms.lean)"]
        CheckRun["GitHub Check Run / cleansheet-dynamic.v2.json"]
    end

    User --> SPA
    SPA <-->|"Structured messages + progress"| Worker
    Worker <--> Cache
    Worker -->|"2-4 calls/scan (optional in-memory PAT)"| REST
    Worker -->|"Parallel blob reads (CORS, 0 REST quota)"| Raw

    Action --> PhaseA
    PhaseA --> PhaseB
    PhaseB --> CheckRun
    CheckRun -.->|"Optional read-only lookup"| REST
```

---

## 3. Repository & Module Layout

To keep the codebase **simple, fast, reliable, and easy for researchers to contribute to**, cLEANsheet uses a **single flat `npm` + Vite + TypeScript repository** (no `pnpm` workspaces, no React, no Tailwind) with strict folder boundaries so `src/core/` remains 100% pure TypeScript (zero DOM or Node `fs` imports) and directly reusable by the v2 CLI:

```text
cLEANsheet/
├── docs/
│   ├── product-description.md
│   ├── architecture.md
│   ├── implementation-plan.md
│   └── premortem.md
├── src/
│   ├── core/                        # Pure TS analysis engine (zero DOM/Node deps)
│   │   ├── lexer/                   # Line-preserving Lean 4 & LaTeX comment strippers
│   │   ├── scanners/                # Lean soundness/meta, packaging, semantics, scale, README, LaTeX
│   │   ├── scope/                   # Subdirectory resolution & vendored/scratch exclusion rules
│   │   ├── rubric/                  # 6-category evaluators, tier calculator, edge-case guards
│   │   ├── remediation/             # Priority-ordered action generator & parameterized templates
│   │   ├── export/                  # JSON v1 schema, Markdown report, badge/permalink formatters
│   │   ├── metadata.ts              # Single source for paper citation / arXiv ID / version strings
│   │   └── types.ts                 # Canonical domain types & versioned report schemas
│   │
│   ├── github/                      # Browser/runtime fetch orchestration & caching
│   │   ├── url-parser.ts            # Parse github.com URLs, tree/<ref>/<subdir>, owner/repo
│   │   ├── client.ts                # Hybrid REST + raw.githubusercontent.com + GraphQL fallback
│   │   ├── budget.ts                # Pre-download size/file-count guardrails & subdir suggester
│   │   ├── cache.ts                 # SHA-keyed blob cache (IndexedDB / sessionStorage)
│   │   ├── arxiv.ts                 # In-repo .tex, local .tar.gz/.tex dropzone, Worker arXiv fetch
│   │   └── dynamic-bridge.ts        # (v2) Read Sigstore attestations / Check Runs / local JSON
│   │
│   ├── worker/                      # Module Web Worker executing fetch + core analysis off-thread
│   │   └── scan.worker.ts
│   │
│   └── ui/                          # Clean, framework-free Vanilla TypeScript + modern CSS UI
│       ├── main.ts                  # Entrypoint, URL state sync, worker messaging, transient PAT
│       ├── components/              # Small pure DOM renderers (form, subdir picker, scorecard, actions, export)
│       └── styles/                  # Hand-crafted CSS tokens (light/dark, responsive, @media print)
│
├── cloudflare-worker/               # Tiny stateless Cloudflare Worker (v1: /arxiv/:id; v2: gated verifier)
│   ├── src/index.ts
│   └── wrangler.toml
├── test/
│   ├── parity/                      # Ported regression tests from ANRGUSC/lean-engineering-study
│   ├── fixtures/                    # Golden repo snapshots (Gold P4, Silver P1, Bronze, Core-only)
│   └── e2e/                         # Playwright browser E2E tests against built static site
├── v2/                              # (Added in M5) Clean-room CLI, Docker sandbox & reusable workflow
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   └── bug-report.yml           # Structured issue form for false positives & tool failures
│   └── workflows/
│       ├── ci.yml                   # Typecheck, lint, Vitest parity & unit tests, Playwright E2E
│       └── deploy-pages.yml         # Vite build (base: '/cLEANsheet/') + actions/deploy-pages
├── index.html                       # Strict CSP meta tags
├── package.json                     # Standard npm scripts (minimal deps: smol-toml, fflate)
├── tsconfig.json
└── vite.config.ts
```

---

## 4. v1 Data Acquisition Pipeline (`src/github/`)

### 4.1 Solving the GitHub Rate-Limit Problem (Hybrid Fetch Strategy)

A naive browser client fetching every `.lean` file through `api.github.com/repos/{owner}/{repo}/git/blobs/{sha}` would exhaust the unauthenticated `60 req/hr` REST limit on a single medium-sized repository.

cLEANsheet solves this with a **Hybrid API + Raw CDN** strategy that spends only **2 to 4 REST API calls per repository scan**:

```mermaid
sequenceDiagram
    participant UI as Web UI
    participant W as Web Worker
    participant API as api.github.com
    participant RAW as raw.githubusercontent.com

    UI->>W: ScanRequest(url, ref?, subdir?, tex?, pat?)
    W->>API: 1. GET /repos/{owner}/{repo} (metadata, default_branch, license)
    W->>API: 2. GET /repos/{owner}/{repo}/commits/{ref} (resolve exact 40-char SHA)
    W->>API: 3. GET /repos/{owner}/{repo}/git/trees/{sha}?recursive=1
    Note over W: Filter excluded paths (.lake, vendor, scratch)<br/>Identify target .lean, build, CI, README, .tex files<br/>Check file count & byte budget

    alt Budget exceeded (e.g. monorepo > 500 .lean files or > 25 MB)
        W-->>UI: NeedSubdirSelection(candidateSubdirs[])
        UI-->>W: SelectedSubdir(subdir)
    end

    alt Public repo (no PAT required for private read)
        par Concurrency pool (10 workers, AbortSignal)
            W->>RAW: GET /{owner}/{repo}/{sha}/{path} (0 REST API quota!)
        end
    else Private repo or PAT-authenticated mode
        par Batched GraphQL / REST blobs
            W->>API: POST /graphql (fetch up to 50 file contents per query)
        end
    end

    opt v2 dynamic attestation check (1 call)
        W->>API: GET /repos/{owner}/{repo}/commits/{sha}/check-runs
    end

    W->>W: Run src/core/ deterministic pipeline
    W-->>UI: ScorecardReport (v1 JSON)
```

#### Key Ingestion Details
- **URL Normalization (`url-parser.ts`):** Accepts `owner/repo`, `https://github.com/owner/repo`, `https://github.com/owner/repo/tree/<ref>/<subdir>`, and `.git` suffixes. Note that branch names containing `/` (e.g., `feature/lean-proofs`) make `tree/<ref>/<subdir>` ambiguous; resolve ambiguity by matching the longest prefix against `GET /repos/{owner}/{repo}/branches` only when a `tree/` path has multiple segments.
- **Truncated Git Trees (`truncated: true`):** For massive repositories (>100k tree entries), GitHub sets `truncated: true`. When encountered:
  - If `subdir` is specified, walk the tree non-recursively down to `subdir` and then call `git/trees/{subdir_sha}?recursive=1` on just that subtree.
  - Always fetch the root directory tree non-recursively to inspect root-level `lean-toolchain`, `lakefile.*`, `lake-manifest.json`, `README*`, `LICENSE*`, and `.github/workflows/`.
- **Fetch Budget Guardrails (`budget.ts`):**
  - **Soft budget:** `≤ 400` `.lean` files and `≤ 20 MB` total source bytes.
  - **Hard browser ceiling:** `1,000` `.lean` files or `50 MB` total bytes.
  - When a scan exceeds the soft budget and no `subdir` is set, the worker inspects the tree manifest (before downloading file bodies) to rank candidate Lean package directories (directories containing a `lakefile.*` or `lean-toolchain`, or the highest `.lean` file density) and prompts the user to pick one.
- **Immutable SHA Caching (`cache.ts`):** Because every file is addressed by `(owner, repo, 40-char-sha, path)`, file contents are immutable. Cache downloaded file text in IndexedDB (with an LRU size cap of ~50 MB) or `sessionStorage` so reopening a permalink or switching `subdir` within the same commit is near-instant and consumes zero network requests.
- **PAT Handling & Security:** If the user supplies a PAT, store it strictly in an in-memory variable inside the UI/Worker session. Never write it to `localStorage`, `sessionStorage`, IndexedDB, URL query strings, or exported JSON. Clear it on page unload or via an explicit "Clear token" button.

### 4.2 Companion LaTeX / arXiv Input Strategy (`arxiv.ts` + Stateless Cloudflare Worker)

Because browsers enforce CORS and `arxiv.org` does not guarantee permissive `Access-Control-Allow-Origin` headers for third-party static sites, companion manuscript alignment supports three seamless paths:

1. **In-Repo `.tex` Path (Zero-CORS, Instant):** User specifies a repo path (e.g., `paper/`, `blueprint/src/`, or `main.tex`), or cLEANsheet auto-detects `.tex` files present in the Git tree and offers a one-click toggle. Fetched via the exact same `raw.githubusercontent.com` pipeline.
2. **One-Click arXiv ID Lookup via Tiny Stateless Cloudflare Worker (`cloudflare-worker/`):** Given a validated arXiv ID (`^\d{4}\.\d{4,5}(v\d+)?$`), the browser requests `GET <WORKER_URL>/arxiv/<id>`. The Worker fetches `arxiv.org/e-print/<id>` **first** (with an arXiv-compliant `User-Agent`), unpacks the source bundle inside the Worker while stripping multi-MB figures/PDFs so only tiny `.tex` text payloads (~50 KB JSON, preserving raw `\inputleannode`/`\leanok`/`\uses` blueprint macros) reach the browser, falls back to `arxiv.org/html/<id>` when `e-print` is unavailable, and caches responses for 24 hours in Cloudflare's Cache API (`caches.default`) with CORS restricted to `https://anrgusc.github.io`, zero logging, and graceful PDF-only handling. In v1 this same Worker also serves a 5-minute cached read-only `GET /gh-tree/...` fallback (via a read-only GitHub App token, `5,000 req/hr`, zero write scope) triggered automatically if a browser on shared campus/conference Wi-Fi hits unauthenticated GitHub `403` rate limits; in v2 it adds the gated clean-room verifier dispatcher.
3. **Client-Side Local Upload (Offline / Unconfigured-Worker Fallback):** User drags and drops a local `.tex` file, folder, or downloaded arXiv `.tar.gz` source bundle—extracted in-browser using `fflate` inside the Web Worker. If `VITE_WORKER_URL` is not configured (e.g., local dev or fork deployments), the UI degrades gracefully to paths (1) and (3).

---

## 5. Core Static Analysis Engine (`src/core/`)

The analysis engine is structured as a strict, pure pipeline:

```text
RepoSnapshot (in-memory virtual file tree)
   │
   ▼  1. Scope & File Classification (scope/)
ScopedWorkspace (owned .lean, excluded .lean, build files, CI YAMLs, docs, .tex)
   │
   ▼  2. Deterministic Lexing & Scanning (lexer/ + scanners/)
ExtractedSignals (per-file matches with exact file:line, LoC metrics, config ASTs)
   │
   ▼  3. Rubric Evaluation & Tiering (rubric/)
CategoryVerdicts[6] + OverallTier + OperationalModelFlag
   │
   ▼  4. Remediation & Export Formatting (remediation/ + export/)
ScorecardReport (cleansheet-report.v1.json)
```

### 5.1 Line-Preserving Lean 4 Lexer (`lexer/lean.ts`)

To achieve **100% parity** with `ANRGUSC/lean-engineering-study/src/patterns.py` while also supplying exact GitHub `file:line` permalinks for every finding, the Lean comment stripper must preserve line numbers identically.

**Algorithm:** Single-pass deterministic state machine (`O(n)` time, `O(n)` memory) over UTF-16 code units:
- **States:** `CODE`, `LINE_COMMENT`, `BLOCK_COMMENT(depth >= 1)`, `STRING`, `CHAR`, `ESCAPED_IDENT` (`«...»`).
- **Rules:**
  - In `CODE`:
    - `"` enters `STRING` (honoring `\"` and `\\` escapes) so comment delimiters or keywords inside string literals (e.g., `"sorry"` in a debug print) do not trigger false positives.
    - `«` enters `ESCAPED_IDENT` until `»`.
    - `--` enters `LINE_COMMENT` until `\n`.
    - `/-` (including docstrings `/--` and module docs `/-!`) enters `BLOCK_COMMENT(depth = 1)`.
  - In `BLOCK_COMMENT(depth)`:
    - Nested `/-` increments `depth`.
    - `-/` decrements `depth`; returning to `CODE` when `depth === 0`.
  - **Line-Number Preservation:** Every character inside `LINE_COMMENT` or `BLOCK_COMMENT` is replaced with an ASCII space (`0x20`), **except `\n` and `\r`**, which are emitted verbatim.
- **Result:** Any regex or token match at character index `idx` in `strippedSource` has the exact same 1-based line number as `originalSource`, computed via a precomputed `lineStarts: number[]` array with binary search (`O(log L)`).
- **Non-Empty Owned LoC:** Computed directly from `strippedSource` (lines containing at least one non-whitespace character after comment stripping, or raw non-empty lines matching the survey's exact `compute_owned_loc_for_repo` convention—expose both `nonEmptyLoc` and `codeLoc` in JSON so survey numbers match to the line).

### 5.2 Subdirectory Scoping & Owned-LoC Filter (`scope/`)

Porting the exclusion heuristics from `scripts/analyze_phase_c1_15cat.py`:

- **Default Excluded Path Segments:** `.git/`, `.lake/`, `lake-packages/`, `build/`, `node_modules/`, `vendor/`, `third_party/`, `external/`, `scratch/`, `logs/`, `tmp/`, `.elan/`.
- **Context Inheritance When `subdir` Is Set:**
  - **Code scope (strictly inside `subdir`):** `.lean` files analyzed for Soundness, Metaprogramming, Semantic Grounding, and Owned LoC.
  - **Build & Governance scope (walk upward from `subdir` to repo root):**
    - `lean-toolchain`, `lakefile.lean`, `lakefile.toml`, `lake-manifest.json`: prefer nearest ancestor inside `subdir`; fall back to repo root (and flag if root is shared across multiple papers).
    - `.github/workflows/*.{yml,yaml}`: always inspected at repo root (and checked for `working-directory` matching `subdir`).
    - `README*`, `LICENSE*`: inspect both `subdir/README*` and root `README*` (merging findings, prioritizing `subdir` README when present).
- **Transparent Accounting:** Track `excludedLeanFiles` and `excludedLoc` by exclusion reason so the scorecard explicitly reports what was filtered out (preventing silent under- or over-counting).

### 5.3 Per-Category Deterministic Scanners (`scanners/`)

| Category | Module | Signals Extracted | Edge-Case Guards |
| :--- | :--- | :--- | :--- |
| **1. Soundness & TCB Hygiene** | `lean-soundness.ts` | `sorry`, tactic `admit`, `axiom <name>`, `native_decide`, `Lean.ofReduceBool`, `ofReduceNat`, `Lean.trustCompiler`; positive signals: `#print axioms`, `Lean.collectAxioms`, `Audit.lean` | Reject inductive constructor `\| admit` (TrustBound regression); ignore occurrences inside comments/strings; differentiate test/scratch modules vs. main proof modules if explicitly isolated. |
| **2. Metaprogramming & Spec Integrity** | `lean-meta.ts` | `unsafe`, `@[implemented_by ...]`, top-level `#eval`, `notation`, `macro`, `macro_rules`, `elab`, `syntax`; positive signals: `Challenge.lean`/`Solution.lean` pair, `Spec.lean`, `comparator` config | Distinguish `notation`/`macro` inside dedicated DSL/syntax modules vs. solution files; report exact `file:line` hits so reviewers can audit legitimate local notation. |
| **3. Build Reproducibility & Packaging** | `packaging.ts` | Presence + format validation of `lean-toolchain` (`TOOLCHAIN_RE`), `lakefile.lean`/`lakefile.toml`, `lake-manifest.json`; unbundled relative paths (`../` in `lakefile.*` or `lake-manifest.json`); CI workflows (`.github/workflows/*`) containing `lake build`, `comparator`, `leanchecker`, `--paranoid`, `nanoda`, `SafeVerify`, `print axioms` | Parse `lakefile.toml` with a proper lightweight TOML parser (`smol-toml`); strip Lean comments before scanning `lakefile.lean`; verify `lake-manifest.json` pins `rev` SHAs rather than floating branches or `../` local paths. |
| **4. Semantic Grounding & Paradigm** | `semantics.ts` | `import Mathlib` file coverage; counts of `theorem`/`lemma` vs. `def`/`structure`/`class`/`inductive`; non-vacuity witnesses (`example ... ∃` or named `nonvacuous`/`witness` lemmas); paradigm markers: **P3** (`@[blueprint]`, `blueprint/` dir, `leanblueprint`, `Verso`), **P4** (`Challenge.lean` + `comparator`), else **P1** | **Zero-Mathlib Operational Model Guard (§7.3):** If `mathlibImportCount === 0`, set `operationalCoreModel = true` and emit an informational note rather than penalizing custom `def`/`structure` counts. |
| **5. Scale, Modularity & Proof Bloat** | `scale.ts` | Paper-owned non-empty LoC, `.lean` file count, declaration counts, mean/max LoC per file & per theorem, dedicated spec/interface module detection (`Spec.lean`, `MainTheorems.lean`, `Statements.lean` `< 250` lines) | Survey thresholds: `> 15,000` LoC (`compactAuditCeilingExceeded`), `> 20,000` LoC (`proofBloatThresholdExceeded` — Mode #10). |
| **6. Provenance, Scope & Manuscript** | `provenance.ts` + `latex.ts` | `README` Markdown table containing `.lean`/theorem links (correspondence table), explicit scope/limitations sections, `LICENSE` presence, AI-assistance disclosure keywords; optional `.tex` scan for `\inputleannode`, `\leanok`, `\uses`, `\begin{theorem\|lemma\|proposition\|corollary}` count vs. Lean theorem count, AI-disclosure parity | Strip unescaped `%` LaTeX comments before scanning `.tex`; avoid flagging standard LaTeX comments or bib entries. |

### 5.4 Rubric Rules & Tier Computation (`rubric/`)

All grading thresholds are centralized in a declarative, versioned configuration (`RUBRIC_V1`) rather than scattered across UI or scanner code.

#### Category Status Rules (`Pass` | `Warn` | `Fail`)

| # | Category | `Fail` Triggers | `Warn` Triggers (if no `Fail`) | `Pass` |
| :-: | :--- | :--- | :--- | :--- |
| **1** | **Soundness & TCB** | Any `sorry`, tactic `admit`, `native_decide`, `ofReduceBool`/`ofReduceNat`, `trustCompiler`, or undisclosed custom `axiom` in owned proof modules; or `0` `.lean` files found | Intentional custom `axiom` isolated in dedicated `Axioms.lean` *and* disclosed in README (caps overall tier at **Silver**); **or** zero author-supplied `#print axioms` / `collectAxioms` audit evidence | Zero soundness bypasses **and** explicit axiom audit script or CI check |
| **2** | **Metaprogramming & Spec** | Any `unsafe` or `@[implemented_by]` in proof modules | Compile-time `#eval` in proof modules, or high-risk `macro_rules`/`elab`/`syntax` overrides without spec separation *(benign `local`/`scoped notation` is surfaced as informational and does not block Gold)* | Clean proof modules (bonus: P4 pinned spec / `comparator` detected) |
| **3** | **Build & Packaging** | Missing `lean-toolchain` **or** missing `lakefile.*` **or** unbundled relative path dependency escaping the repository root (`../outside`) or pointing to a missing path | Missing `lake-manifest.json` *(waived when `lakefile.*` declares zero external `require`s, i.e., zero-dependency Lean 4 Core repos)*, unpinned/non-standard toolchain string, or no CI workflow executing `lake build` | Valid `lean-toolchain` + `lakefile.*` + `lake-manifest.json` (or zero-dep waiver) + automated build/check CI |
| **4** | **Semantic Grounding** | *(Never hard-fails statically; Layer A requires human audit)* | Missing non-vacuity witnesses (`example : ∃ ...`), post-hoc **P1** paradigm without blueprint/spec lock, or high custom-def ratio when using Mathlib | Anchored definitions (or zero-Mathlib operational model noted) + non-vacuity witnesses + P3/P4 signals |
| **5** | **Scale & Modularity** | *(Never hard-fails on size alone)* | Paper-owned LoC `> 20,000` (Mode #10 bloat) or `> 15,000` without a compact `<250`-line spec/statement summary module, or monolithic single-file dump `> 3,000` LoC | Compact/modular layout (or large codebase with isolated human-readable spec file) |
| **6** | **Provenance & Alignment** | *(Never hard-fails statically)* | Missing README theorem correspondence table, missing `LICENSE`, missing AI-disclosure note, or significant `.tex` ↔ Lean theorem count gap when manuscript is supplied | Correspondence table + scope/AI disclosure + license (+ blueprint/theorem parity when `.tex` provided) |

#### Overall Static Hygiene Tier (`Gold` | `Silver` | `Bronze`)
- **`Bronze` (`cLEANsheet Static Bronze`):** Any category has status `Fail`.
- **`Gold` (`cLEANsheet Static Gold`):** Zero `Fail` across all 6 categories, **zero `Warn` in Categories 1–3** (i.e., zero soundness bypasses, zero `unsafe`/`implemented_by`, full `lean-toolchain` + `lakefile.*` + `lake-manifest.json` pinning), **and** at least one explicit author-supplied verification signal (`#print axioms` / `Lean.collectAxioms` script, CI workflow running `lake build`/`comparator`/`leanchecker`, or P3/P4 synchronized blueprint / statement lock).
- **`Silver` (`cLEANsheet Static Silver`):** Zero `Fail` across all 6 categories, inspectable `.lean` source, does not satisfy all `Gold` requirements.

### 5.5 Actionable Remediation Engine (`remediation/`)

Each non-`Pass` finding maps deterministically to a structured `RemediationItem` with:
- `priority`: `P0_UNBLOCK_BRONZE` (resolves `Fail`) → `P1_UNLOCK_GOLD` (adds pinning/CI/axiom check) → `P2_POLISH` (resolves `Warn`).
- `categoryId`: `1..6`
- `title` & `rationale`: Concise explanation citing the relevant Survey failure mode (e.g., Mode #6, Mode #12).
- `affectedLocations`: Top `file:line` pointers (capped with "show all N" expansion).
- `template`: Context-aware, copy-pasteable snippet parameterized with the repository's actual metadata:
  - Detected `lean-toolchain` version (or recommended current stable release)
  - Detected `lakefile` library root names for generating `Audit.lean` (`#print axioms`)
  - Detected `subdir` for `working-directory:` in generated `.github/workflows/lean-ci.yml`
  - Sample top theorem names for pre-populating a `README.md` Theorem Correspondence Table and non-vacuity `example` skeleton.

---

## 6. Versioned Data Contract (`cleansheet-report.v1.json`)

Defining a strict, versioned TypeScript/JSON Schema contract allows the UI, permalink engine, JSON/Markdown exporters, and v2 CLI/GitHub Action to interoperate cleanly:

```ts
export interface ScorecardReportV1 {
  schemaVersion: "cleansheet-report.v1";
  rubricVersion: "1.0.0";
  toolVersion: string;
  generatedAt: string; // ISO-8601 UTC timestamp

  target: {
    owner: string;
    repo: string;
    requestedRef?: string;
    commitSha: string;         // Always resolved 40-char immutable SHA
    subdir?: string;
    companionTexPath?: string;
    arxivId?: string;
    permalink: string;
  };

  summary: {
    tier: "Gold" | "Silver" | "Bronze";
    verificationScope: "static" | "dynamic-verified";
    badgeLabel: string;        // e.g. "cLEANsheet Static Gold"
    leanToolchain?: string;
    authoringParadigm: "P1" | "P3" | "P4" | "unknown";
    operationalCoreModel: boolean; // True when zero Mathlib imports
    ownedLeanFiles: number;
    ownedLoc: number;
    excludedLoc: number;
    theoremCount: number;
    defCount: number;
  };

  categories: Array<{
    id: 1 | 2 | 3 | 4 | 5 | 6;
    key:
      | "soundness_tcb"
      | "metaprogramming_spec"
      | "build_packaging"
      | "semantic_grounding"
      | "scale_modularity"
      | "provenance_alignment";
    title: string;
    status: "Pass" | "Warn" | "Fail";
    surveyModes: string[];     // e.g. ["Layer B — Mode #6"]
    metrics: Record<string, number | boolean | string | null>;
    findings: Array<{
      ruleId: string;
      severity: "fail" | "warn" | "info";
      message: string;
      path?: string;
      line?: number;
      snippet?: string;        // Single trimmed line for context
      githubUrl?: string;      // https://github.com/.../blob/<sha>/<path>#L<line>
    }>;
  }>;

  remediation: Array<{
    id: string;
    priority: "P0" | "P1" | "P2";
    categoryId: 1 | 2 | 3 | 4 | 5 | 6;
    title: string;
    summary: string;
    template?: {
      filename?: string;
      language: "lean" | "yaml" | "markdown" | "text";
      content: string;
    };
  }>;

  dynamicAttestation?: {
    source:
      | "github-sigstore-attestation"
      | "github-check-run"
      | "repo-artifact"
      | "uploaded-file";
    schemaVersion: "cleansheet-dynamic.v2";
    commitSha: string;
    buildPassed: boolean;
    axiomClean: boolean;
    checkedTheorems: number;
    unexpectedAxioms: Array<{ theorem: string; axioms: string[] }>;
    verifiedWorkflowRef?: string;      // e.g. ANRGUSC/cLEANsheet/.github/workflows/verify.yml@v2
    runnerEnvironment?: "github-hosted" | "self-hosted";
    checkRunUrl?: string;
  };
}
```

---

## 7. Frontend Architecture (`src/ui/`)

### 7.1 Tech Stack (Simple, Pretty & Reliable)
- **Package Manager & Bundler:** Standard `npm` + **Vite** (fast dev loop, native Web Worker bundling via `new Worker(new URL(...), { type: 'module' })`, clean `base: '/cLEANsheet/'` for GitHub Pages at `https://anrgusc.github.io/cLEANsheet/`).
- **UI Layer:** **Framework-free Vanilla TypeScript** (small, pure DOM rendering functions + central typed state object synced with URL query params). Eliminates React/framework churn, keeps the production JS bundle tiny (`< 30 KB` gzipped), and makes every component easy to read and debug.
- **Styling:** **Hand-crafted modern CSS** using CSS custom properties (crisp academic dashboard typography, light/dark palette, accessible status pills, CSS Grid/Flexbox, smooth disclosure animations, and a dedicated `@media print` stylesheet for native PDF export)—no Tailwind config or PostCSS pipeline required.
- **Minimal Runtime Dependencies:** Only `smol-toml` (for `lakefile.toml` parsing) and `fflate` (for client-side `.tar.gz` extraction), plus inline SVG icons—no external font CDNs or analytics scripts.

### 7.2 Off-Main-Thread Execution (Web Worker)
Parsing thousands of lines of Lean 4 and scanning dozens of files on the UI thread can drop frames on mobile or large repos. Running `src/github/` + `src/core/` inside a dedicated **Module Web Worker** gives:
- Smooth progress reporting (`Resolving commit SHA` → `Listing Git tree` → `Fetching 42/85 files` → `Analyzing 6 categories`).
- Instant cancellation via `AbortController` if the user edits the URL mid-scan.
- Complete isolation of transient PAT tokens from DOM scripts.

### 7.3 Permalinks, Static Badges & Zero-Backend Issue Reporting
- **Canonical Permalinks:** Query parameters (`?repo=owner/repo&ref=<40-char-sha>&subdir=<path>&tex=<path>`). On initial page load, if `repo` is present, cLEANsheet automatically kicks off the scan and replaces mutable branch names (e.g., `main`) in browser history (`history.replaceState`) with the resolved 40-char commit SHA so copied URLs are permanently pinned.
- **README Badges (v1 Static):** Because GitHub Pages cannot dynamically serve per-query SVG images, cLEANsheet generates a Markdown snippet combining a **Shields.io static badge** with the **commit-pinned cLEANsheet permalink**:
  ```markdown
  [![cLEANsheet Static: Gold](https://img.shields.io/badge/cLEANsheet_Static-Gold-D4AF37?style=flat-square)](https://anrgusc.github.io/cLEANsheet/?repo=owner/repo&ref=<sha>)
  ```
  Clicking the badge opens the deterministic scorecard for that exact commit so any reader can verify the badge claim in seconds.
- **README Badges (v2 Dynamic):** Repos running the v2 GitHub Action can publish a tiny Shields.io endpoint JSON (`cleansheet-badge.json`) to a branch/release, allowing live `https://img.shields.io/endpoint?url=...` badges that auto-update on every commit.
- **Pre-Filled GitHub Issue Reporting (Zero-Backend, Zero-Telemetry):** A pure URL builder (`src/core/export/issue-link.ts`) powers **"Report Bug / False Positive"** buttons in the scorecard export bar, error banners, and per-finding `file:line` drawers. Clicking opens `https://github.com/ANRGUSC/cLEANsheet/issues/new?template=bug-report.yml&...` pre-populated with the pinned permalink, `owner/repo@<sha>`, `subdir`, `toolVersion`/`rubricVersion`, sanitized error code or `ruleId` + `file:line`, and a Copy-Debug-JSON fallback when URLs approach GitHub's ~8 KB query cap. Nothing is transmitted until the user submits the issue on GitHub, and PATs or private/local file contents are strictly excluded.

### 7.4 Security Hardening
- **Strict Content Security Policy (CSP)** in `index.html`:
  - `default-src 'self'`
  - `script-src 'self'` (no `unsafe-inline`, no `eval`)
  - `connect-src 'self' https://api.github.com https://raw.githubusercontent.com https://*.workers.dev`
  - `img-src 'self' data: https://img.shields.io`
- **XSS Prevention:** Build UI elements strictly through a ~30-line `h(tag, props, ...children)` helper using `document.createElement` + `textContent`, enforced by an ESLint rule banning `.innerHTML`, `.outerHTML`, and `insertAdjacentHTML`. Validate all generated links strictly against `https://github.com/...` before binding `href`, and automatically redact repo names/snippets from pre-filled GitHub Issue URLs whenever the source is a private repo or local `.zip` archive.

---

## 8. v2 Companion Architecture — Clean-Room Dynamic Verification

Because GitHub Pages cannot run `lake build` or Docker containers, v2 cleanly extends v1 via a **companion CLI (`v2/cli/`)** and **reusable GitHub Action (`action/`)** directly derived from the survey's clean-room sandbox (`sandbox/run_sandbox_audit.py`, `sandbox/Dockerfile`, `sandbox/check_axioms.lean`).

### 8.1 Two-Phase Clean-Room Execution Model

```mermaid
flowchart LR
    subgraph PhaseA["Phase A: Trusted Host (Network Allowed, Zero Repo Code Executed)"]
        A1["Parse & strict-regex validate<br/>lean-toolchain + lake-manifest.json"]
        A2["Install exact Lean toolchain via elan"]
        A3["Pre-fetch Mathlib .olean cache<br/>for pinned manifest rev"]
    end

    subgraph PhaseB["Phase B: Ephemeral Container (--network=none, Unprivileged)"]
        B1["Mount repo :ro -> copy to tmpfs"]
        B2["lake build (offline, bounded CPU/RAM/time)"]
        B3["Run check_axioms.lean<br/>(Lean.collectAxioms on all project theorems)"]
        B4["Optional: lake comparator /<br/>leanchecker / --paranoid"]
    end

    subgraph Output["Outputs"]
        O1["cleansheet-dynamic.v2.json"]
        O2["Static + Dynamic Combined Report"]
        O3["GitHub Check Run + Artifact"]
    end

    A1 --> A2 --> A3 --> B1 --> B2 --> B3 --> B4 --> O1
    O1 --> O2
    O1 --> O3
```

#### Container Hardening Flags (Lifted from Survey Sandbox)
- `--network=none` (eliminates network exfiltration or compile-time `#eval` / Lakefile supply-chain fetches)
- `--user=65534:65534` (unprivileged `nobody` UID/GID)
- `--cap-drop=ALL` and `--security-opt=no-new-privileges:true`
- `--read-only` root filesystem with bounded `--tmpfs` scratch space
- `--memory`, `--cpus`, `--pids-limit`, and wall-clock timeout enforcement
- Source mounted read-only (`:ro`) so untrusted `lakefile.lean` code cannot mutate host files.

### 8.2 Cost Isolation, Reviewer One-Click Execution & Abuse Prevention

A central architectural requirement in v2 is supporting **one-click dynamic verification for reviewers and editors** (without requiring the paper author to modify their repository) while keeping ANRG USC's compute cost at **$0** (leveraging free standard `ubuntu-latest` runners on a public repository) and preventing abuse, cryptomining, or org-wide CI disruption.

#### Adopted v2 Plan: Execute Now vs. Deferred

| Control | Decision | Rationale & Implementation Details |
| :--- | :---: | :--- |
| **Separate GitHub Org for Verifier (`cleansheet-verify/runner`)** | **Deferred** | Start inside the public `cLEANsheet` repository for operational simplicity. Migrate the verifier workflow to a standalone GitHub org later if build volume scales up, Actions concurrency begins contending with other `ANRGUSC` repos, or stricter org-level ToS/reputation isolation is needed. |
| **Gated Edge Dispatcher (Free Cloudflare Worker)** | **Execute (v2)** | Static GitHub Pages cannot hold a dispatch token safely. A tiny stateless Cloudflare Worker holds a scoped GitHub App key and gates triggers behind **GitHub OAuth** (rejecting newly created accounts `< 30 days` old) or **conference/journal reviewer passcodes**, enforcing per-user caps (`3` builds/day), low global concurrency (`max-parallel: 2`), and a hard global daily cap (`30–50` builds/day). |
| **v1 Static Pre-Gate + Permanent SHA Cache** | **Execute (v2)** | Reject dynamic dispatch unless the commit already passes v1 static checks: official pinned `lean-toolchain` (`leanprover/lean4:v4.*`), valid `lakefile.*` with zero `../` local paths, zero live `sorry`/`admit`/`native_decide`, and paper-owned LoC `≤ 15,000` (the Survey's compact-audit ceiling). Permanently cache `cleansheet-dynamic.v2.json` keyed by `(owner/repo, 40-char-sha, subdir, verifierVersion)` so every commit is built **at most once**. |
| **Hardened Phase-B Container & Billing Guardrails** | **Execute (v2)** | Run strictly on **standard `ubuntu-latest`** runners (`$0/min` on public repos; never paid larger runners). Enforce `--network=none`, `--user=65534:65534`, `--cap-drop=ALL`, `--pids-limit=256`, `--memory=8g`, `--cpus=2`, `timeout-minutes: 15`, and `retention-days: 1` storing only tiny JSON outputs (`~5 KB`, never `.olean` caches) to stay far below GitHub's free storage quota. |
| **Reviewer Fork Runner Fallback (`<reviewer>/cleansheet-runner`)** | **Execute (v2)** | Whenever the global/per-user daily pool cap is reached—or a repo exceeds the `15k` LoC compact ceiling—the UI seamlessly falls back to dispatching the build on the **reviewer's own public fork** of a minimal `cleansheet-runner` template repo (1-time 10-second fork; runs on the reviewer's own free public GitHub Actions minutes with zero author changes and `$0` to ANRG), alongside the local CLI option. |

#### Complete Verification Ladder (All Modes Emit `cleansheet-dynamic.v2.json`)

| Priority | Mode | Author Action? | Reviewer Friction | Cost to ANRG | Trust / Verification Basis |
| :-: | :--- | :---: | :--- | :---: | :--- |
| **1** | **SHA-Cached Result / Author Reusable Workflow** | Optional | **Zero** (instant) | **$0** | Previously verified commit cache, or author-run Sigstore OIDC attestation (`job_workflow_ref` + `runner_environment: github-hosted`). |
| **2** | **Gated Public-Repo Pool (Cloudflare Worker → Public `ubuntu-latest`)** | **None** | **True 1-click** | **$0** | Executed by ANRG's unmodified clean-room workflow under static pre-gate, OAuth/passcode quotas, and `max-parallel: 2`. |
| **3** | **Reviewer Fork Runner Fallback (`<reviewer>/cleansheet-runner`)** | **None** | **1-click** (after 1-time fork) | **$0** | Dispatched via GitHub API to reviewer's own public fork; Sigstore OIDC (`job_workflow_ref` + `github-hosted`) still prevents tampering. |
| **4** | **Local CLI (`v2/cli/`) / Codespaces** | **None** | Copy 1 command | **$0** | Runs locally on reviewer's machine or personal free Codespaces quota; displayed as `Self-Reported Dynamic Result` if uploaded. |

#### Zero Egress & Anti-Spoofing Details

1. **Zero ANRG Storage/Egress Costs Across All Modes:**
   - Phase A fetches Lean toolchains directly from upstream `github.com/leanprover/lean4` releases and Mathlib `.olean` caches directly from upstream `leanprover-community` (`lake exe cache get`). ANRG never mirrors multi-GB `.olean` archives.
   - The minimal sandbox base container image (Debian slim + `elan` + `python3` + `check_axioms.lean`, no Mathlib baked in) is published as a **public package on `ghcr.io`** (`$0` storage and `$0` bandwidth).
2. **Anti-Spoofing for Author & Reviewer-Fork Runs (Sigstore OIDC):**
   - When verification runs outside ANRG's repo (author CI or Reviewer Fork Runner), a naive Check Run name (`cLEANsheet Clean-Room Verify`) could be spoofed by a custom workflow printing `axiomClean: true`.
   - Calling ANRG's pinned reusable workflow (`ANRGUSC/cLEANsheet/.github/workflows/verify.yml@v2`) with `actions/attest-build-provenance` mints a GitHub-signed Sigstore bundle containing immutable, unforgeable claims:
     - `repository` and exact 40-char `sha`
     - `job_workflow_ref` matching ANRG's pinned reusable workflow tag/SHA
     - `runner_environment === "github-hosted"` (blocks tampering via compromised `"self-hosted"` runners).
   - The UI awards **`cLEANsheet Verified Gold`** only when attested by the gated clean-room verifier or a verified Sigstore provenance bundle; unverified Check Runs, self-hosted runners, or uploaded local JSONs are clearly labeled **`Self-Reported Dynamic Result`**.

### 8.3 Bridging v2 Attestations into the v1 Static Frontend

When v1 scans `owner/repo@<sha>`, `src/github/dynamic-bridge.ts` checks (at most 1–2 extra REST API calls):
1. **GitHub Attestations / Check Runs API:** Checks for a Sigstore build-provenance attestation (`GET /repos/{owner}/{repo}/attestations/{digest}`) or completed `cLEANsheet Clean-Room Verify` Check Run linked to `commitSha`, verifying `job_workflow_ref` and `runner_environment === "github-hosted"` client-side.
2. **Local File Drop (CLI users):** Users who ran `cleansheet-cli verify` locally can drop `cleansheet-dynamic.v2.json` onto the v1 scorecard page to inspect static + dynamic results side-by-side (labeled as locally run / self-reported).

Only when static tier is `Gold`, `dynamicAttestation.commitSha === target.commitSha`, `buildPassed === true`, `axiomClean === true`, **and** cryptographic provenance confirms ANRG's unmodified reusable workflow ran on a GitHub-hosted runner does the UI upgrade the badge from **`cLEANsheet Static Gold`** to **`cLEANsheet Verified Gold`**.

---

## 9. Verification & Parity Testing Strategy

1. **Cross-Language Parity Suite (Critical for Scientific Fidelity):**
   - Port every test case from `ANRGUSC/lean-engineering-study/tests/test_patterns.py` (`TestLeanCommentStrippingAndScanner`, `TestLatexScanner`) into `test/parity/`.
   - Export a small JSON fixture pack generated directly by the survey's Python code (`patterns.py` + `profile_artifacts.py`) across tricky snippets (nested `/- /- ... -/ -/`, string literals containing `"sorry"`, TrustBound `| admit`, custom notation, LaTeX blueprint macros) and assert **exact numerical equality** in Vitest.
2. **Archetypal Repository Snapshot Tests:**
   - Maintain mocked `RepoSnapshot` fixtures representing all major survey archetypes:
     1. **Gold P4 Repo:** Pinned toolchain + manifest + `Challenge.lean`/`Solution.lean` + `comparator` CI + correspondence table.
     2. **Silver P1 Bloated Repo:** Axiom-clean, `24,000` owned LoC, missing CI and non-vacuity witnesses.
     3. **Bronze Mode #12 Packaging Failure:** Valid proofs, broken `../common` relative dependency in `lakefile.lean`.
     4. **Bronze Soundness Failure:** Live `sorry` and `native_decide` alongside commented-out `sorry` (ensuring only live ones fail).
     5. **Zero-Mathlib Operational System Model:** Pure Lean 4 Core (`0` Mathlib imports, high `def`/`structure` count) verifying zero false-positive penalty.
     6. **Monorepo with `subdir` & Vendored Noise:** Verifying owned-LoC isolation and upward `lean-toolchain`/CI resolution.
3. **Browser E2E & Resilience Tests (Playwright):**
   - Mock `api.github.com` and `raw.githubusercontent.com` via Playwright route interception.
   - Verify permalink loading, SHA canonicalization, rate-limit `403` graceful UX (prompting PAT or retry timer), monorepo budget-exceeded subdir picker, JSON/Markdown export downloads, and zero unexpected external network requests.

---

## 10. Phased Implementation Roadmap

| Phase | Deliverable | Key Engineering Milestones | Exit Criteria |
| :---: | :--- | :--- | :--- |
| **M0** | **Repo Bootstrap & Pages CI** | Standard `npm` + Vite + TypeScript + Vitest + Playwright + ESLint; GitHub Actions CI + Pages deploy (`base: '/cLEANsheet/'`) | Empty static site deploys cleanly to `https://anrgusc.github.io/cLEANsheet/`; CI green |
| **M1** | **Pure Static Engine (`src/core/`)** | Line-preserving Lean 4 & LaTeX lexers, all 6 category scanners, `scope/` exclusion rules, rubric & edge-case guards, remediation templates | 100% parity with `ANRGUSC/lean-engineering-study` test suite + all 6 archetypal repo fixtures pass |
| **M2** | **GitHub & arXiv Ingestion (`src/github/` + Worker)** | URL parser, hybrid REST + `raw.githubusercontent.com` fetcher, truncated-tree handler, fetch budget & subdir suggester, IndexedDB SHA cache, `.tex`/`.tar.gz` dropzone, tiny Cloudflare Worker `/arxiv/:id` proxy | Scans real compact and large Lean repos using `≤ 4` REST calls; one-click arXiv ID lookup & graceful offline fallback work |
| **M3** | **Framework-Free Web UI (`src/ui/` + Web Worker)** | Web Worker bridge, input form + transient PAT, 30-second executive scorecard, expandable `file:line` drawers, copyable templates, permalinks, Shields.io static badges, JSON/MD/print exports | Playwright E2E suite passes; crisp light/dark & print layouts |
| **M4** | **Benchmark Validation & v1 Launch** | Live smoke-testing against benchmark repos from `ANRGUSC/lean-engineering-study`, zero-Mathlib & monorepo verification, accessibility pass, citation/trust-boundary footer | v1.0.0 live on GitHub Pages with documented benchmark parity |
| **M5** | **v2 Clean-Room CLI, Gated Pool & Fallback** | Port `sandbox/` two-phase Docker harness + `check_axioms.lean` into `v2/cli` and reusable workflow; extend Cloudflare Worker (GitHub OAuth / reviewer passcodes, static pre-gate `≤ 15k` LoC, SHA cache, `max-parallel: 2`, `30–50`/day cap); ship `cleansheet-runner` Reviewer Fork fallback + Sigstore bridge into v1 UI *(separate-org isolation deferred until volume warrants)* | One-click reviewer verify works end-to-end at `$0` compute cost, caches by SHA, falls back cleanly to Reviewer Fork / CLI when capped, and upgrades v1 UI badge to `Verified Gold` |
