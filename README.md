# cLEANsheet

> **Deterministic, zero-LLM auditor for Lean 4 GitHub repositories**—static soundness & packaging audits, bloat checks, actionable remediation scorecards, and clean-room kernel verification.

- **Live Web App (`v2.9.0`):** <https://anrgusc.github.io/cLEANsheet/> *(live Verified Gold demo: [`electronjoe/lifo-backpressure-lean@94cc56f`](https://anrgusc.github.io/cLEANsheet/?repo=electronjoe%2Flifo-backpressure-lean&ref=94cc56f0efcfa8c83605123613f70c916dc3dd75) · chronological showcase: [**Good Examples to Follow**](https://anrgusc.github.io/cLEANsheet/?view=examples))*
- **Current Status:** **`v2.9.0` Live in Production (M0–M5 + Unified Two-Step Stepper UX, Zero-LLM Coverage Enhancements, Lean Default-Value / Totalization Hazard Scanner, Constructive vs. Classical Axiom Profiling & `noncomputable` Statement Audit, Live arXiv Monitor Phase 1, Phase 2 Public Showcase & Feedback-Impact Tracking)** — streamlined two-step certification stepper (**Step 1: Static Hygiene** → **Step 2: Clean-Room Kernel Verification** → **cLEANsheet Verified Gold**) with plain-English finding copy & inline **Glossary** links (including **Sigstore / Cryptographic Build Attestation**), clear **`Report false positive (GitHub ↗)`** links pre-filling `.github/ISSUE_TEMPLATE/bug-report.yml` (with GitHub login tooltip), per-finding Markdown **Copy** buttons, **Recommended Fixes** with complete **Copy AI Fix Prompt (All Findings)** & **Download `.md`** (covering every prioritized fix, all remaining Category Breakdown `fail`/`warn`/`info` findings deduplicated, plus dynamic clean-room, kernel-`Expr` totalization, and `noncomputable` statement review notes), always-discoverable **Re-run on Latest Commit** / **Re-run on Latest Version** controls on pinned permalinks, chronological **Good Examples to Follow** showcase (`?view=examples`, backed by CORS `GET /feed.json` seeded with historical & daily Verified Gold repos), concise 3-paragraph outreach drafts + optional badged Static Bronze pilot drafts, automated weekly feedback-impact tracking (`0002_impact_tracking.sql`, `POST /admin/check-impact`, `GET /admin/impact`), P4 `comparator.json` shared-definitions closure fix (`CompactSVGD` regression), expandable Pass/Warn/Fail Step 2 checklist + copyable fix guidance, strict default-target + full `.olean` root discovery + `checkedTheorems > 0` enforcement (`verifierVersion 2.1.0`), v1 static + v2 kernel-`Expr` Lean default-value / totalization hazard review-triage scanning, v2 explicit constructive-vs-classical axiom profiling (`Constructive (0 axioms)` vs. standard classical axioms) & `noncomputable` statement constant reporting, companion doc (`SCOPE.md`, etc.) provenance scanning, expanded Category 2 escape-hatch detection, third-party `lake-manifest.json` Git dependency transparency, 1-click zero-scope **Sign in with GitHub** OAuth on our `ANRGUSC` Cloudflare Worker (`10`/user/UTC day, permanent SHA `VERIFY_CACHE` KV), automatic 10-second live phase telemetry with reload recovery, `v2/sandbox/` two-phase offline `--network=none` Docker harness (`ghcr.io/anrgusc/cleansheet-sandbox:v2`), `v2/cli/`, Sigstore-attested `.github/workflows/verify.yml`, and `v2/reviewer-fork/` fallback template.
- **Scientific Basis:** Grounded in **Moeller & Krishnamachari (2026)**, *"Lean Adoption in Engineering Research: A Longitudinal Empirical Study of arXiv Preprints and Formal Proof Artifacts"* ([**Latest Paper PDF**](https://github.com/ANRGUSC/lean-engineering-study/releases/download/papers-latest/lean-adoption-2026.pdf) · companion replication repo: [`ANRGUSC/lean-engineering-study`](https://github.com/ANRGUSC/lean-engineering-study)).
- **Lab:** Developed by the [Autonomous Networks Research Group (ANRG)](https://anrg.usc.edu/), University of Southern California.

## Quickstart

1. Open **<https://anrgusc.github.io/cLEANsheet/>**.
2. Paste any public Lean 4 GitHub repository URL (e.g. `owner/repo` or `https://github.com/owner/repo/tree/<ref>/<subdir>`) and run the audit—or drop a local OpenReview supplementary `.zip` archive to audit double-blind submissions 100% in-browser with zero network uploads.
3. Inspect the two-stage scorecard:
   - **Stage 1 (`1. Static Hygiene`):** Review your verdict (`Gold` / `Silver` / `Bronze` — *Static Hygiene*), follow **Recommended Fixes** (with **Copy AI Fix Prompt (All Findings)** and **Download `.md`** capturing every prioritized fix, remaining Category Breakdown finding, and dynamic/informational review note in one file, plus per-finding Markdown **Copy** buttons), expand triage-sorted plain-English findings with inline **Glossary** links, click **Re-run on Latest Commit** after pushing updates, and share via **Copy Permalink** or **Export ▾**.
   - **Stage 2 (`2. Kernel Verification`):** Once static hygiene is clean, click **Upgrade to Verified Gold →**, sign in with 1-click zero-scope **Sign in with GitHub** (or pick **Your Own GitHub Fork** / **Local Docker CLI**), and run an offline clean-room `lake build` + `Lean.collectAxioms` check with live progress, reload recovery, and an expandable Pass/Warn/Fail verification breakdown (including strict default-target checks with permissive fallback build & axiom analysis) to earn **`cLEANsheet Verified Gold`**.

### What `cLEANsheet v1` Checks (6 Static Categories)

1. **Soundness & TCB Hygiene:** `sorry`, `sorryAx`, tactic `admit`, custom `axiom`s, `native_decide` / `Lean.ofReduceBool` / `Lean.trustCompiler`, P4 `Challenge`/`Solution` verification, and `#print axioms` / axiom-audit scripts.
2. **Metaprogramming & Spec Integrity:** `unsafe`, `@[implemented_by]` / `@[extern]` / `@[csimp]` (including `attribute [...]` blocks), compile-time `#eval` / `run_cmd`, macro/elaborator/global fixity overrides, and P4 spec locks.
3. **Build Reproducibility & Packaging:** Pinned `lean-toolchain`, `lakefile.toml`/`lakefile.lean`, `lake-manifest.json` pinned revisions (with zero-dependency Core waiver and third-party Git dependency highlighting), escaping `../` relative paths, and Lean CI build/audit workflows.
4. **Semantic Grounding & Authoring Paradigm:** Mathlib coverage (with zero-Mathlib operational-model guard), non-vacuity existential witnesses, informational default-value / totalization hazard triage in statements & definitions (`x / 0`, `log 0`, `⊤.toReal`, `sInf ∅`, truncated `ℕ` subtraction, `Matrix.inv`, `limUnder`, `tsum`, integrals, `condExp`, `deriv`, `Function.invFun`), and P1/P3/P4 paradigm detection.
5. **Scale, Modularity & Proof Bloat:** Paper-owned non-empty LoC (excluding vendored/build/scratch trees), compact spec module isolation, and bloat thresholds (`15k` / `20k` LoC).
6. **Provenance, Scope & Manuscript Alignment:** README correspondence table, scope/limitations notes, `LICENSE`, AI-disclosure signals, and optional in-repo / local `.tex` (or `.tar.gz`) theorem & blueprint alignment.

> **Trust Boundary (`v1` Static vs. `v2` Verified):** Static scans award `cLEANsheet Static Gold` without executing `lake build`. Upgrading to **`cLEANsheet Verified Gold`** requires offline clean-room kernel execution (`--network=none`, `lake build` + `Lean.collectAxioms`) backed by GitHub OIDC + Sigstore build provenance (`ANRGUSC/cLEANsheet/.github/workflows/verify.yml@v2` on `github-hosted` runners). Locally uploaded `cleansheet-dynamic.v2.json` files are always honestly labeled **`Self-Reported Dynamic Result`**.

### v2 Clean-Room Dynamic Verification (`v2/`)

- **Clean-Room Sandbox (`v2/sandbox/`, verifier `v2.1.0`):** Two-phase harness (Phase A host cache prep cloning all pinned `lake-manifest.json` revisions + Mathlib `.olean` cache mounted `:ro`; Phase B `--network=none --user=65534:65534 --cap-drop=ALL --read-only` container running `lake build` + `check_axioms.lean`). Strictly enforces that bare `lake build` compiles `.olean` targets (`fail_no_default_target` when `@[default_target]`/`defaultTargets` is omitted), discovers all compiled project `.olean` roots (including custom `lakefile` `roots := #[...]`), requires `checkedTheorems > 0` for `Verified Gold`, runs a permissive fallback `lake build <declared_libs>` + `Lean.collectAxioms` audit when default targets are missing, emits an explicit constructive-vs-classical axiom profile (`Constructive (0 axioms)` vs. standard classical axioms) with per-theorem counts, reports local `noncomputable` constants referenced in exported theorem statements, and emits kernel-typed `Expr` default-value / totalization hazard triage across theorem statements and definitions.
- **Combined CLI (`v2/cli/`):** `npm run build:cli && node dist-cli/cleansheet-cli.mjs verify <repo-dir> --out cleansheet-dynamic.v2.json` reuses `src/core/` directly for static pre-gate + dynamic kernel verification.
- **Reusable Workflow & Sigstore Attestation (`.github/workflows/verify.yml`):** Runs on `$0/min` public `ubuntu-latest` runners with disk reclaim, `timeout-minutes: 20`, `retention-days: 1`, and `actions/attest-build-provenance@v2`.
- **Gated Public Pool & Reviewer Fork Fallback:** Extended `cloudflare-worker/` (`GET /auth/github/start`, `GET /auth/github/callback`, `POST /verify`, `GET /verify/status/...`, `POST /verify/progress`, `POST /verify/record`) with 1-click zero-scope GitHub OAuth (`≥ 30d`) / reviewer passcodes, daily quotas (`10`/user, `100`/global per UTC day), v1 static pre-gate (`≤ 15k` LoC), live phase telemetry (`queued` → `cache_prep` → `offline_build` → `attesting` / `failed`), permanent SHA KV cache, and 1-click fallback to [`v2/reviewer-fork/`](v2/reviewer-fork/README.md).

## Local Development

```bash
npm install
npm run dev       # Start local Vite dev server
npm run check     # Run ESLint, TypeScript typecheck, Vitest suite, web build, and v2 CLI build
npm run test:e2e  # Run Playwright Chromium E2E suite against mocked GitHub/Worker routes
```

## Design, Architecture & Planning Documentation

We maintain the product specification, system architecture, live milestone progress, and engineering premortem directly in `docs/`:

- **[Product Description](docs/product-description.md):** Empirical grounding in the 12,613-preprint survey, 6-category static grading rubric (`Gold` / `Silver` / `Bronze`), scorecard UX, explicit trust boundaries, and survey back-references.
- **[Implementation Architecture](docs/architecture.md):** Simple, framework-free static web architecture (`npm` + Vite + TypeScript + Vanilla CSS on GitHub Pages), hybrid GitHub REST + `raw.githubusercontent.com` ingestion, line-preserving Lean 4 & LaTeX lexers, versioned `cleansheet-report.v1.json` contract, and v2 `$0`-compute clean-room verification (edge-gated public runners, Sigstore OIDC anti-spoofing, and Reviewer Fork Runner fallback).
- **[Implementation Plan & Live Status](docs/implementation-plan.md):** Locked-in design decisions, milestone progress tracker (`M0–M5` complete / `v2.9.0` live), and operational checklist.
- **[Engineering Premortem & Risk Register](docs/premortem.md):** Proactive analysis of high-impact failure modes—false-positive traps (`local notation`, test suites, internal monorepo paths), double-blind OpenReview `.zip` submissions, conference Wi-Fi NAT rate limits, badge laundering, Vanilla DOM XSS & privacy redaction, and v2 runner disk/dependency gotchas—with concrete mitigations folded directly into each milestone.
- **[arXiv Monitoring Bot & Live Feed Proposal](docs/arxiv-monitor-proposal.md)** & **[Phase 1 & Phase 2 Plan (Live in Production)](docs/arxiv-monitor-phase1-plan.md):** Live daily Cloudflare Worker (`cleansheet-monitor.northernlightssoftware.workers.dev`, `0 3 * * 1-5` UTC) monitoring all 15 `ANRGUSC/lean-engineering-study` categories via polite OAI-PMH, persisting D1 + R2 snapshots, classifying 4-way domain roles via `gemini-flash-latest`, dispatching clean-room builds up to `30k` LoC, serving compact `GET /s/:shortId` scorecard redirects & read-only CORS `GET /feed.json` powering the [**Good Examples to Follow**](https://anrgusc.github.io/cLEANsheet/?view=examples) showcase, and emailing Findings TL;DR + rich-HTML copyable outreach cards via `scotthmoeller.com` (first live 2-day run after `v2.7.0` reconciliation: `2,193` records scanned, `12` Lean 4 repos audited & role-tagged, `3` `Verified Gold` + `2` `Clean-Room Passed (Static Silver)` across `1,113` audited theorems).

## Citation

If you use `cLEANsheet` in your research, artifact evaluation, or paper workflow, please cite the companion empirical study ([Latest Paper PDF](https://github.com/ANRGUSC/lean-engineering-study/releases/download/papers-latest/lean-adoption-2026.pdf)):

```bibtex
@misc{moeller2026lean_engineering,
  author       = {Moeller, Scott and Krishnamachari, Bhaskar},
  title        = {Lean Adoption in Engineering Research: A Longitudinal Empirical Study of arXiv Preprints and Formal Proof Artifacts},
  year         = {2026},
  howpublished = {Working paper, Autonomous Networks Research Group (ANRG), University of Southern California},
  url          = {https://github.com/ANRGUSC/lean-engineering-study/releases/download/papers-latest/lean-adoption-2026.pdf}
}
```

## License

BSD 3-Clause (`Copyright (c) 2026, ANRG USC`). See [LICENSE](LICENSE).
