# cLEANsheet — Product Description

> **Deterministic, zero-LLM auditor for Lean 4 GitHub repositories**  
> **Host:** Static GitHub Pages web application (v1) + optional companion CLI / GitHub Action for dynamic kernel replay (v2)  
> **License:** BSD 3-Clause (`Copyright (c) 2026, ANRG USC`)  
> **Scientific Basis:** Grounded in Moeller & Krishnamachari (2026), *"How Are Engineering Papers Adopting Lean? A Longitudinal Empirical Study of arXiv Preprints, Authoring Paradigms, Kernel Reproducibility, and Semantic Fidelity"* (`[arXiv:XXXX.XXXXX]`; [companion repository](https://github.com/ANRGUSC/lean-engineering-study))

---

## 1. Executive Summary & Purpose

Throughout 2026, AI-assisted autoformalization has brought Lean 4 rapidly into engineering, optimization, control, information theory, and systems research. Yet a compiling `lake build`—or a claimed link to a Lean repository—does not guarantee reproducible, sound, or auditable science.

**cLEANsheet** is a **deterministic, zero-LLM, browser-hosted software tool** (deployed on GitHub Pages) that accepts any public GitHub repository URL—optionally pinned to a commit SHA and scoped to a subdirectory—and grades its Lean 4 formalization hygiene directly against the empirical failure modes and best-practice tiers established by **Moeller & Krishnamachari (2026)**.

cLEANsheet is built with a **constructive, author-first design philosophy**:
1. **For paper authors:** A fast pre-submission self-audit (*"get a clean sheet before submitting"*) that identifies concrete, fixable engineering gaps—such as missing `lean-toolchain` pins, stray `sorry` or `native_decide` bypasses, unbundled relative paths, missing axiom checks, or undisclosed proof scope—and enumerates exact next steps to elevate the artifact's tier.
2. **For conference artifact-evaluation committees, PC chairs, and journal editors:** A repeatable, zero-cost, zero-API-key triage tool that produces immutable, commit-pinned verification scorecards, shareable permalinks, and copyable badges without relying on stochastic LLM judges.

---

## 2. Empirical Grounding in the Survey Paper

Every grading category, threshold, and recommendation in cLEANsheet maps directly to empirical findings from **Moeller & Krishnamachari (2026)**, which conducted a 100% whole-category longitudinal census of **12,613 engineering and applied-theory arXiv preprints** across 15 categories (including 100% of `eess.*`) from November 2025 to November 2026, alongside **27 theorem-by-theorem adversarial semantic audits** and **23 exhaustive offline clean-room Docker kernel builds**:

| Empirical Survey Finding (Moeller & Krishnamachari, 2026) | cLEANsheet Product Requirement |
| :--- | :--- |
| **7.6× six-month adoption surge** (`0.00% → 0.17% → 1.28%` raw; `3.32%` among theorem-bearing preprints), with **80.9%** explicit AI assistance and **0%** human-only formalizations in Nov 2026. | Fast, zero-cost, repeatable automated hygiene checking that scales to routine conference and journal review. |
| **21.7% of compact repos (5/23) fail out-of-the-box builds purely due to Mode #12 packaging omissions** (missing `lakefile`/`lean-toolchain` or hardcoded relative `../` sibling paths), with **0/23** genuine proof errors; **16 distinct toolchains** appeared across 19 pinned compact repos. | Dedicated **Build Reproducibility & Packaging** check verifying `lean-toolchain`, `lakefile.*`, `lake-manifest.json`, and absence of unbundled relative path dependencies. |
| **100% (11/11) of compact static Gold-tier builds passed offline clean-room Docker verification axiom-clean**, and static Mode #6 checks achieved **100% agreement** with dynamic `Lean.collectAxioms` results across all 23 compact repos. | Validates that deterministic static grading (v1) is a high-signal predictor of clean dynamic kernel replay, while clearly separating static certification from dynamic execution (v2). |
| **70.6%** of papers use post-hoc formalization (**P1**), only **1.5%** use synchronized blueprints (**P3**), while **100% (7/7)** of pinned-specification (**P4**) adopters achieved Gold-tier static hygiene. | Detects authoring paradigm markers (`P1` / `P3` / `P4`) and explicitly recommends synchronized blueprints (`LeanArchitect` / `leanblueprint` / `Verso`) or pinned-spec (`Challenge.lean` + `comparator`) upgrades. |
| **Median paper-owned codebase size jumped 46.2×** (`749 → 34,579` LoC; `8.14M` owned LoC across 51 repos, `38.2%` exceeding `20,000` LoC), while raw counts were inflated to `36.64M` LoC by vendored dependencies, monorepo siblings, and scratch logs. | Supports **subdirectory scoping** and excludes vendored/build/scratch trees to measure *paper-owned* LoC accurately, flagging Mode #10 proof bloat (`>20k` LoC) and compact-audit ceilings (`>15k` LoC). |
| **Mode #2 scope downgrading** appeared in `21/22` audited engineering repos and **process opacity** in `35.3%` of T2 papers, while **explicit non-vacuity witnesses** appeared in `59.1%` of engineering repos. | Checks for README correspondence tables, explicit scope notes, AI-disclosure transparency, and compilable non-vacuity witnesses (`example : ∃ ...`). |
| **Zero-dependency operational system-verification models** (Survey §2.1, e.g., `DBLog`, `Conflict-Freedom`) intentionally avoid Mathlib, causing false positives under naive Mathlib-anchoring rules. | Documents and guards against penalizing zero-Mathlib operational state-machine models as "definition smuggling." |

---

## 3. Target Inputs & User Workflow (v1)

cLEANsheet v1 runs **100% client-side in the user's browser**, hosted as a static site on GitHub Pages. No code is executed on a server, and no repository data leaves the user's browser.

### 3.1 Supported Inputs

| Input Field | Required? | Purpose & Format |
| :--- | :---: | :--- |
| **GitHub Repository URL** | **Required** | Standard GitHub URL (`https://github.com/<owner>/<repo>`), tree URL (`.../tree/<ref>/<subdir>`), or `owner/repo` shorthand. Automatically parses embedded branch/commit and subdirectory paths from pasted GitHub URLs. |
| **Branch, Tag, or Commit SHA** | Optional | Defaults to the repository's default branch HEAD. cLEANsheet immediately resolves the reference to its exact 40-character **immutable commit SHA** and stamps that SHA onto the scorecard and permalink. |
| **Subdirectory Path** | Optional | Scopes analysis to a specific package or paper directory inside a monorepo or multi-paper repository (e.g., `papers/2026-foo/lean/`), while still inspecting root-level `lean-toolchain`, `lakefile.*`, `README.md`, and `.github/workflows/` when relevant. |
| **Companion LaTeX Path or arXiv ID** | Optional | Either a path to `.tex` files inside the same repository (e.g., `paper/` or `main.tex`) or an arXiv identifier (e.g., `2611.18455`) to enable deterministic **LaTeX ↔ Lean alignment** checks (blueprint macros, theorem count parity, AI-disclosure presence). |
| **GitHub Personal Access Token (PAT)** | Optional | Stored strictly in transient browser memory (never persisted or transmitted except to `api.github.com`). Lifts GitHub REST API rate limits from `60 req/hr` (unauthenticated) to `5,000 req/hr` for large repositories. |

### 3.2 End-to-End User Flow
1. User pastes a GitHub repository URL (or full GitHub subdirectory tree URL) and optionally adds a companion `.tex` path / arXiv ID.
2. Browser fetches the repository metadata, resolves the commit SHA, retrieves the recursive Git tree (`git/trees?recursive=1`), filters out `.git/`, `.lake/`, vendored libraries, and non-target directories, and downloads relevant source/config files (`.lean`, `lean-toolchain`, `lakefile.lean`/`lakefile.toml`, `lake-manifest.json`, `.github/workflows/*`, `README*`, and optional `.tex` files).
3. Client-side deterministic analyzers—ported directly from the survey's comment-stripping Lean 4 lexer and LaTeX scanner (`src/patterns.py`, `src/profile_artifacts.py`)—evaluate all six grading categories in seconds.
4. cLEANsheet renders a **succinct Scorecard**, an **enumerated Next-Steps Improvement Plan** per category, and **one-click export/sharing tools** (permalink, README badge, JSON, Markdown).

---

## 4. Grading Rubric, Tiers, and Actionable Improvement Engine

### 4.1 Overall Verification Hygiene Tiers (Survey-Aligned)

cLEANsheet assigns one overall static hygiene tier matching **Moeller & Krishnamachari (2026), §2.3**:

| Tier | Badge Label | Static Qualification Criteria |
| :--- | :--- | :--- |
| **Gold** | `cLEANsheet Static Gold` | **Zero `Fail` grades** across all six categories, zero unresolved static soundness bypasses (`sorry`, `admit`, custom `axiom`, `native_decide`, `unsafe`/`implemented_by`), complete build pinning (`lean-toolchain` + `lakefile.*` + manifest), **and** explicit author-supplied verification evidence (e.g., `#print axioms` audit script, CI workflow executing `lake build` / `comparator` / `leanchecker`, or synchronized blueprint / statement lock). |
| **Silver** | `cLEANsheet Static Silver` | **Zero critical soundness/TCB `Fail` grades** in main proof modules and inspectable public `.lean` source, **but** missing explicit CI/axiom audit evidence, incomplete packaging metadata, or carrying one or more `Warn` items (e.g., proof bloat `>20k` LoC without distillation, missing non-vacuity witnesses, or absent theorem correspondence table). |
| **Bronze** | `cLEANsheet Static Bronze` | One or more **`Fail` grades**: unresolved `sorry` / tactic `admit` / custom `axiom` / `native_decide` / `unsafe` bypasses, missing build configuration (`lean-toolchain` or `lakefile.*`), broken/unbundled local dependencies, or opaque/empty Lean artifact. |

*(Every badge and scorecard explicitly labels v1 output as **Static Hygiene** to distinguish it from v2 dynamic kernel replay.)*

### 4.2 Six Deterministic Grading Categories

Each category receives a status of **`Pass`**, **`Warn`**, or **`Fail`**, backed by clickable `file:line` links into the pinned GitHub commit and concrete remediation steps:

| # | Grading Category | Survey Failure Mode(s) | Deterministic Static Checks | Typical Next Steps Generated on `Warn` / `Fail` |
| :-: | :--- | :--- | :--- | :--- |
| **1** | **Soundness & TCB Hygiene** | Layer B — Mode #6 (`sorry`, custom axioms, `native_decide`) | Comment-stripping Lean 4 lexer (removing `--` line comments and nested `/- ... -/` block comments; avoiding false positives like inductive `\| admit` constructors) counts: `sorry`, tactic `admit`, `axiom` declarations, `native_decide`, `Lean.ofReduceBool`, `ofReduceNat`. Also checks for author-supplied `#print axioms` verification scripts. | • List exact `file:line` hits for every `sorry`, `admit`, custom `axiom`, or `native_decide`.<br>• Replace `native_decide` with kernel-checked `decide` / proof terms so external checkers can replay proofs.<br>• Add an `Audit.lean` (or CI step) invoking `#print axioms` / `Lean.collectAxioms` to verify every main theorem depends only on `{propext, Classical.choice, Quot.sound}`.<br>• If an external oracle/numerical axiom is intentional, isolate it in a clearly named `Axioms.lean` file and disclose it in `README.md`. |
| **2** | **Metaprogramming & Spec Integrity** | Layer B — Modes #5 & #7 (reward hacking, notation hijack, unsafe/side effects) | Scans for `unsafe`, `@[implemented_by]`, compile-time `#eval`, and custom `notation`/`macro`/`macro_rules`/`elab`/`syntax` overrides inside proof modules. Checks for pinned-specification separation (`Challenge.lean` vs. `Solution.lean` or `comparator` configuration). | • Remove `unsafe`, `@[implemented_by]`, and compile-time `#eval` from verification modules.<br>• Flag custom notation/macro overrides in solution files for reviewer inspection.<br>• To reach Paradigm **P4** gold standard: freeze theorem statements in a read-only `Spec.lean` / `Challenge.lean` verified against proofs via `lake comparator`. |
| **3** | **Build Reproducibility & Packaging** | Layer C — Mode #12 (packaging omissions, toolchain fragmentation) | Checks presence & structure of `lean-toolchain`, `lakefile.lean` / `lakefile.toml`, and `lake-manifest.json`; scans `lakefile.*` for unbundled relative local path dependencies (`../`); scans `.github/workflows/*` for automated `lake build`, `comparator`, `leanchecker`, `--paranoid`, or `#print axioms` CI jobs. | • Add a pinned `lean-toolchain` (e.g., `leanprover/lean4:v4.x.y`) and commit `lake-manifest.json` so Mathlib commits are frozen.<br>• Replace local `../sibling` paths in `lakefile` with pinned Git dependencies or self-contained packages.<br>• Provide a ready-to-paste `.github/workflows/lean-ci.yml` template running `lake build` + axiom audit on every push. |
| **4** | **Semantic Grounding & Authoring Paradigm** | Layer A (Static Proxies) — Modes #1, #3, #4 (drift, custom defs, vacuity) | Measures Mathlib anchoring (`import Mathlib` coverage, custom `def`/`structure`/`class` count relative to `theorem`/`lemma` count); scans for explicit non-vacuity witnesses (`example ... ∃`); flags Lean default-value / totalization operations in statement headers & definitions (`x / 0`, `log 0`, `⊤.toReal`, `sInf ∅`, truncated `ℕ` subtraction, `Matrix.inv`, `limUnder`, `tsum`, integrals, `condExp`, `deriv`, `Function.invFun`, excluding nonzero numeral denominators) as an informational review-triage note; classifies observable authoring paradigm signals (**P3** `@[blueprint]`/`leanblueprint`/`Verso`, **P4** `Challenge`/`comparator`, **P1** post-hoc). | • Add compilable non-vacuity witnesses (`example : ∃ x, Hypotheses x := ...`) for main theorems to rule out vacuous truth and junk-value traps (Mode #4).<br>• Anchor problem definitions directly to Mathlib objects where applicable and document any unavoidable custom definitions.<br>• Upgrade from post-hoc **P1** toward **P3** (`LeanArchitect` `@[blueprint]` attributes) or **P4** (pinned spec + `comparator`) to prevent Type (i) statement drift. *(Note: zero-Mathlib operational state-machine models are flagged informatively rather than penalized; see §7.)* |
| **5** | **Scale, Modularity & Proof Bloat** | Layer C — Mode #10 (proof bloat & technical debt) | Computes **paper-owned non-empty LoC** (excluding `.lake/`, vendored libraries, and raw scratch logs), `.lean` file count, theorem/lemma count, average lines per theorem, and modular separation (dedicated spec/interface modules vs. monolithic proof dumps). Flags Survey thresholds: `>15,000` LoC (exceeds compact audit ceiling) and `>20,000` LoC (Survey Mode #10 proof-bloat threshold). | • Isolate human-readable theorem statements in a compact `MainTheorems.lean` / `Spec.lean` (<200 lines) separate from long tactic proofs.<br>• Run a conceptual distillation/refactoring pass to deduplicate AI-generated helper lemmas and reduce bloated modules (`>20k` LoC).<br>• Remove scratch exploration logs or vendored copies from the repository root (or document the exact paper-owned subdirectory). |
| **6** | **Provenance, Scope Transparency & Manuscript Alignment** | Layer A/C — Modes #2 & #12 (scope downgrading, opacity) | Inspects `README.md` for: theorem-to-Lean correspondence table, explicit scope/limitations notes, license file, and AI-assistance provenance disclosure. When **optional companion `.tex` / arXiv input** is provided: scans LaTeX for blueprint macros (`\inputleannode`, `\leanok`, `\uses`), counts `\begin{theorem|lemma|proposition|corollary}` environments vs. Lean declarations, and checks AI-disclosure parity. | • Add a **Theorem Correspondence Table** in `README.md` mapping every numbered manuscript theorem/lemma to its exact Lean declaration and `file:line`, explicitly marking any unformalized or partially formalized claims (eliminating Mode #2 scope erasure).<br>• Add an explicit **AI-Use & Provenance Disclosure** note (tools/models used and human audit scope).<br>• When a manuscript is paired, reconcile missing theorem mappings or adopt `\inputleannode` / hash-locked statement manifests. |

---

## 5. Scorecard Presentation & Exportable Outputs

### 5.1 Succinct Scorecard Layout
The GitHub Pages UI presents a single-screen executive dashboard designed to be legible in under 30 seconds by an author or reviewer:
1. **Header Banner:** Overall Tier Badge (`Gold` / `Silver` / `Bronze` — Static Hygiene), target `owner/repo@<short-sha>` (plus subdirectory if set), pinned `lean-toolchain`, paper-owned LoC, theorem count, detected authoring paradigm (`P1` / `P3` / `P4`), and timestamp.
2. **6-Row Grading Matrix:** Compact status pills (`Pass` / `Warn` / `Fail`) across the six categories, each expandable to show exact matched counts and clickable GitHub `file:line` permalinks.
3. **Prioritized "Path to a cLEANsheet" Action List:** Grouped by category and ordered by impact (blocking `Fail` fixes first → `Gold`-unlocking audit evidence → `Warn` polish), with copy-pasteable templates (`lean-toolchain`, `#print axioms` check snippet, GitHub Actions CI YAML, non-vacuity `example` snippet, README correspondence table template).
4. **Honest Trust-Boundary Footer:** Explicit reminder that v1 certifies *deterministic static hygiene*—not dynamic compilation (see v2) or semantic equivalence with prose (Layer A human/blueprint audit)—with a direct citation to **Moeller & Krishnamachari (2026)**.

### 5.2 Shareable & Machine-Readable Outputs
* **Shareable Permalink URL:** Encodes `?repo=owner/repo&ref=<pinned-sha>&subdir=<path>&tex=<path>` (or hash routing) so anyone clicking the link reproduces the exact deterministic scorecard for that commit.
* **Copyable README Verification Badge:** Generates a ready-to-paste Markdown badge (e.g., `[![cLEANsheet Static: Gold](...)](https://<host>/cLEANsheet/?repo=...&ref=...)`) linked to the pinned commit scorecard.
* **JSON Report Export:** Versioned machine-readable JSON (`cleansheet-report.v1.json`) containing commit SHA, all static counts, `file:line` findings, category verdicts, overall tier, and remediation items—suitable for archival artifacts or conference submission portals.
* **Markdown Report Export:** Concise Markdown summary table + next-steps checklist ready to paste into a GitHub Issue, Pull Request review, or conference reviewer form.
* **One-Click Failure & False-Positive Reporting:** Pre-filled GitHub Issue link (`ANRGUSC/cLEANsheet/issues/new`) available from the scorecard export bar, error banners, and individual `file:line` findings—automatically attaching the pinned permalink, commit SHA, tool/rubric version, and sanitized error or rule ID (strictly excluding PATs and private content) so maintainers can reproduce edge cases and convert false positives into regression tests.

---

## 6. Technical Architecture & Roadmap

### 6.1 v1 — Zero-Backend Static Web App (GitHub Pages)
* **Deployment:** Static assets built via GitHub Actions and published to GitHub Pages (`https://<org>.github.io/cLEANsheet/`).
* **Core Engine:** Pure TypeScript/ES-module static analysis library (`cleansheet-core`) implementing the exact deterministic comment-stripping Lean 4 lexer and LaTeX scanner validated in `ANRGUSC/lean-engineering-study` (`src/patterns.py`, `src/profile_artifacts.py`) with unit test parity against the survey's regression suite (including edge cases such as nested `/- /- ... -/ -/` comments and TrustBound's `| admit` inductive constructor).
* **GitHub API Handling:** Uses `api.github.com` tree + blob endpoints (or raw content endpoints where applicable), supports optional in-memory PAT, caches fetched blobs in browser `sessionStorage`, and enforces safe client-side file-count/size guardrails for multi-million-line repositories (prompting the user to specify a subdirectory when a monorepo exceeds browser fetch budgets).
* **Zero Telemetry / Privacy:** No server-side logging, no third-party analytics, no LLM API keys, and zero execution of untrusted repository code.

### 6.2 v2 Roadmap — Companion Dynamic Clean-Room CLI & GitHub Action
Because GitHub Pages cannot execute `lake build` or run Docker containers client-side, **dynamic kernel verification** is cleanly decoupled into a **v2 companion CLI and reusable GitHub Action** derived from the survey's two-phase offline clean-room sandbox (`sandbox/run_sandbox_audit.py`, `sandbox/check_axioms.lean`):
1. **Two-Phase Isolated Execution:**
   - *Phase A (Trusted Host):* Parses validated `lean-toolchain` and `lake-manifest.json` without executing untrusted repo code; pre-fetches pinned Lean release and compiled Mathlib `.olean` caches.
   - *Phase B (Offline Ephemeral Container):* Runs `lake build` under `--network=none`, `--cap-drop=ALL`, read-only source mounts, and unprivileged UID, followed by programmatic `Lean.collectAxioms` over every exported theorem (verifying zero transitive `sorryAx`, custom axioms, `Lean.ofReduceBool`, or `Lean.trustCompiler`), plus optional `lake comparator` / multi-kernel (`lake check --paranoid`) replay.
2. **Signed Dynamic Attestation:** The v2 reusable workflow emits a compact `cleansheet-dynamic.v2.json` artifact signed via GitHub OIDC/Sigstore provenance that the v1 GitHub Pages frontend automatically detects and surfaces alongside static checks—upgrading `cLEANsheet Static Gold` to **`cLEANsheet Verified Gold`**.
3. **One-Click Reviewer Verification & Abuse Guardrails:** To support journal and conference reviewers without requiring repository edits by paper authors (while keeping compute costs at `$0` on standard public `ubuntu-latest` runners), v2 provides an edge-gated one-click verifier (GitHub OAuth / reviewer passcodes, v1 static pre-gate `≤ 15k` LoC, permanent SHA deduplication, `max-parallel: 2` and daily quotas, `15 min` `--network=none` container caps, and `retention-days: 1` JSON artifacts) with an automatic **Reviewer Fork Runner** fallback (`<reviewer>/cleansheet-runner`) and local CLI when daily caps or size limits are exceeded (migrating the verifier to a separate GitHub org is deferred until volume requires it; see [Implementation Architecture](./architecture.md)).

### 6.3 Reusable Reference Implementations in the Survey Repository

Much of cLEANsheet's deterministic scanning, provenance, and clean-room verification logic has already been implemented and battle-tested across 12,613 preprints and 50+ real Lean 4 repositories in the companion survey repository ([`ANRGUSC/lean-engineering-study`](https://github.com/ANRGUSC/lean-engineering-study)). Implementers can lift and translate these modules directly (e.g., porting Python detectors into TypeScript/ES modules for the v1 GitHub Pages frontend, while reusing Lean 4 and Docker components nearly verbatim for v2):

| Survey Source File (GitHub Back-Reference) | Liftable Functions / Artifacts | cLEANsheet Target & Translation Notes |
| :--- | :--- | :--- |
| [`src/patterns.py`](https://github.com/ANRGUSC/lean-engineering-study/blob/main/src/patterns.py) (`L110-L145`, `L246-L302`) | `strip_lean_comments()`, `LEAN_CODE_PATTERNS`, `scan_lean_source()`, `LATEX_SIGNAL_PATTERNS`, `scan_latex_source()`, `REPO_URL_RE` | **v1 Core Engine (port Python → TypeScript/JS):** Comment-stripping Lean 4 lexer (handles `--` line comments and nested `/- ... -/` block comments), static detectors for `sorry`, tactic `admit` (avoiding inductive `\| admit` false positives), custom `axiom`, `native_decide`/`ofReduceBool`, `unsafe`/`implemented_by`, `#eval`, `#print axioms`, `notation`/`macro`/`elab`, `@[blueprint]`, `theorem`/`def`/`import Mathlib`, non-vacuity `example ... ∃`, and LaTeX blueprint/theorem/AI-disclosure scanners. |
| [`tests/test_patterns.py`](https://github.com/ANRGUSC/lean-engineering-study/blob/main/tests/test_patterns.py) (`L96-L184`) | `TestLeanCommentStrippingAndScanner`, `TestLatexScanner` | **v1 Parity Test Suite (port `pytest` → Vitest/Jest):** Golden regression fixtures ensuring exact behavioral parity in the browser engine—including nested block comments, live vs. commented red flags, the TrustBound `\| admit` constructor regression, and LaTeX blueprint macro extraction. |
| [`src/profile_artifacts.py`](https://github.com/ANRGUSC/lean-engineering-study/blob/main/src/profile_artifacts.py) (`L69-L147`) | `_scan_local_dir()` heuristics: `lean-toolchain`, `lakefile.*`, `Challenge`/`Solution`, `blueprint` dirs, `.github/workflows/*` CI signal scanner (`lake build`, `comparator`, `--paranoid`, `leanchecker`, `nanoda`, `print axioms`, `SafeVerify`, `leanblueprint`), README extraction | **v1 Repository Profiler (port Python → TypeScript/JS over GitHub REST API):** Adapts local directory walking to GitHub `git/trees?recursive=1` + blob fetching while preserving `.git`/`.lake` filtering, packaging checks, and CI audit-evidence detection. |
| [`scripts/analyze_phase_c1_15cat.py`](https://github.com/ANRGUSC/lean-engineering-study/blob/main/scripts/analyze_phase_c1_15cat.py) (`L148-L235`) | `compute_owned_loc_for_repo()` & vendored/scratch exclusion rules (`vendor/`, `research/` scratch logs, monorepo subpackages) | **v1 Scale & Bloat Filter (port rules → TypeScript/JS):** Reference heuristics for separating *paper-owned* Lean LoC from vendored dependencies, scratch logs, and sibling monorepo packages. |
| [`src/screen_math_structure.py`](https://github.com/ANRGUSC/lean-engineering-study/blob/main/src/screen_math_structure.py) (`L1-L90` & LaTeXML/PDF parser) | Deterministic LaTeXML HTML5 semantic theorem/proof/equation DOM extractor (`ltx_theorem`, `ltx_proof`, `ltx_equation`) | **v1 Optional Companion arXiv Alignment (port subset → TypeScript/JS):** Reference logic for counting numbered theorem/lemma/proposition environments when a user pairs an arXiv manuscript alongside a GitHub repo. |
| [`docs/proof-methods.md`](https://github.com/ANRGUSC/lean-engineering-study/blob/main/docs/proof-methods.md) | 3-layer / 12-failure-mode taxonomy, 4 authoring paradigms (`P1`–`P4`), defense-in-depth remedies | **v1 Scorecard Copy & Remediation Guide:** Authoritative wording and citations for per-category explanations and *"Path to a cLEANsheet"* next-step templates. |
| [`sandbox/check_axioms.lean`](https://github.com/ANRGUSC/lean-engineering-study/blob/main/sandbox/check_axioms.lean) (`L1-L143`) | `SandboxAxiomAudit.runAudit` (`Lean.collectAxioms` JSON emitter across all project-owned theorems) | **v2 Dynamic CLI / GitHub Action (extended in `v2/sandbox/check_axioms.lean`):** Zero-dependency Lean 4 kernel script that inspects every non-internal theorem in target modules and emits structured `SANDBOX_AXIOMS_JSON` (`sorryAx`, `Lean.ofReduceBool`, `Lean.trustCompiler`, custom axioms, constructive-vs-classical `axiom_profile` + per-theorem counts, local `noncomputable` constants referenced in exported theorem statements, and kernel-`Expr` totalization hazards). |
| [`sandbox/Dockerfile`](https://github.com/ANRGUSC/lean-engineering-study/blob/main/sandbox/Dockerfile), [`sandbox/container_entry.py`](https://github.com/ANRGUSC/lean-engineering-study/blob/main/sandbox/container_entry.py), & [`sandbox/run_sandbox_audit.py`](https://github.com/ANRGUSC/lean-engineering-study/blob/main/sandbox/run_sandbox_audit.py) | Two-phase offline Docker isolation (`TOOLCHAIN_RE`, `SECURITY_FLAGS`: `--network=none`, `--user=65534:65534`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`), `.olean` module discovery, synthetic fallback checks | **v2 Dynamic CLI / GitHub Action (reuse or adapt Python/Docker/Shell):** Production-tested two-phase clean-room build harness separating trusted toolchain/Mathlib cache prep (Phase A) from network-isolated untrusted execution (Phase B). |

---

## 7. Explicit Scope Boundaries & Limitations

To uphold the scholarly transparency standards advocated by Moeller & Krishnamachari (2026), cLEANsheet surfaces three explicit boundaries directly in its UI and documentation:

1. **Static Hygiene ≠ Compiling Proof (v1 Boundary):** Passing all v1 static checks confirms the absence of overt textual red flags and strong reproducibility hygiene, but does not prove that `lake build` succeeds or that imported external dependencies are free of transitive `sorryAx`. Full kernel ground truth requires running the v2 clean-room CLI / GitHub Action.
2. **Clean Kernel ≠ Semantic Fidelity (Layer A Boundary):** Even a compiling, axiom-clean Gold repository can still exhibit **Type (i) autoformalization drift**—proving a weakened theorem or silently strengthening hypotheses relative to manuscript prose (as documented in Survey §7 for bulk pipeline *Paper2Lean* and in Bastounis et al., 2026). cLEANsheet checks structural *proxies* for semantic integrity (Mathlib anchoring, non-vacuity witnesses, blueprint/spec-lock adoption, correspondence tables), but human or blueprint-synchronized review of theorem statements remains indispensable.
3. **Operational System-Verification Caveat (Survey §2.1):** Repositories verifying operational correctness of software, databases, hardware, or concurrency protocols in pure Lean 4 Core (without Mathlib) have fundamentally different failure modes (model-to-implementation refinement gaps, unproved fault/environment assumptions, safety-without-liveness). When a repository contains zero Mathlib imports, cLEANsheet notes this explicitly as a zero-dependency model rather than misclassifying its custom definitions as mathematical "definition smuggling."

---

## 8. Scientific Citation & References

If you use **cLEANsheet** in a research artifact, conference evaluation workflow, or publication, please cite the underlying empirical study and taxonomy:

> **Scott Moeller and Bhaskar Krishnamachari.** *How Are Engineering Papers Adopting Lean? A Longitudinal Empirical Study of arXiv Preprints, Authoring Paradigms, Kernel Reproducibility, and Semantic Fidelity.* Autonomous Networks Research Group (ANRG), University of Southern California, 2026. `[arXiv:XXXX.XXXXX]`. Companion repository & canonical 15-category dataset: <https://github.com/ANRGUSC/lean-engineering-study>.

```bibtex
@misc{moeller2026engineering_lean,
  author       = {Moeller, Scott and Krishnamachari, Bhaskar},
  title        = {How Are Engineering Papers Adopting Lean? A Longitudinal Empirical Study of arXiv Preprints, Authoring Paradigms, Kernel Reproducibility, and Semantic Fidelity},
  year         = {2026},
  howpublished = {Autonomous Networks Research Group (ANRG), University of Southern California; arXiv preprint [arXiv:XXXX.XXXXX]},
  url          = {https://github.com/ANRGUSC/lean-engineering-study}
}
```

**Additional Upstream Standards & Tools Referenced in the Grading Rubric:**
* **Lean 4 & Mathlib4:** Leonardo de Moura & Sebastian Ullrich, *The Lean 4 Theorem Prover and Programming Language* (CADE 2021).
* **Type (i) vs. Type (ii) Autoformalization:** A. Bastounis, F. Circelli, and A. C. Hansen, *Navier–Stokes Lost in Translation* (2026).
* **Synchronized Blueprints (Paradigm P3):** *LeanArchitect* (Zhu, Monticone, Avigad, Welleck, 2026) and Lean FRO *Verso Blueprints*.
* **Dependency-Graph Pruning & Tiered Checking:** *Lean Atlas* (2026), *AXLE* (2026), and `lake comparator` (Lean FRO).
