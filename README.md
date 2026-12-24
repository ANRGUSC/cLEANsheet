# cLEANsheet

> **Deterministic, zero-LLM auditor for Lean 4 GitHub repositories**—static soundness & packaging audits, bloat checks, actionable remediation scorecards, and clean-room kernel verification.

- **Live Web App (`v2.11.0`):** <https://anrgusc.github.io/cLEANsheet/> *(live Verified Gold demo: [`electronjoe/lifo-backpressure-lean@94cc56f`](https://anrgusc.github.io/cLEANsheet/?repo=electronjoe%2Flifo-backpressure-lean&ref=94cc56f0efcfa8c83605123613f70c916dc3dd75) · chronological showcase: [**Good Examples to Follow**](https://anrgusc.github.io/cLEANsheet/?view=examples))*
- **Current Status:** **`v2.11.0` Live in Production** — unified **`Findings & Fixes`** encompassing **both Stage 1 (Static Hygiene) and Stage 2 (Clean-Room Kernel Verification)** when both have run (Stage 2 summary strip + kernel P0 blockers & Kernel Expr informational notes right in the main list), accurate Verdict Card badges (`✓ Kernel Verified` vs. `Self-Reported Dynamic Result`) and stage-aware trust line copy, cleaner Verdict Card without cryptic `Detected evidence:` tokens, 1-line `P0 → P1 → P2` accordions with **"Why it matters"** + **"How to fix"** (+ templates & per-finding `Copy for AI`), complete **Copy AI Fix Prompt (All Findings)** & **Download `.md`**, streamlined two-step certification stepper, 4-CPU / 12 GB / 960s free-tier clean-room `verify.yml`, constructive-vs-classical axiom profiling & `noncomputable` statement audit, Lean default-value / totalization hazard scanning, chronological **Good Examples to Follow** showcase (`?view=examples`), and live daily arXiv Monitor with metered **Verified Gold** automated author outreach & 1-click opt-out.
- **Scientific Basis:** Grounded in **Moeller & Krishnamachari (2026)**, *"Lean Adoption in Engineering Research: A Longitudinal Empirical Study of arXiv Preprints and Formal Proof Artifacts"* ([**arXiv:2612.09157**](https://arxiv.org/abs/2612.09157) · companion replication repo: [`ANRGUSC/lean-engineering-study`](https://github.com/ANRGUSC/lean-engineering-study)).
- **Companion Authoring Tool:** [**Proof Rosetta**](https://github.com/ANRGUSC/proof-rosetta) ([live Markov Folio demo](https://anrgusc.github.io/markov-block-hierarchy-proof-atlas/)) — agent skill for building statement-locked Lean 4 formalizations, interactive Folio readers, and human paper-to-Lean correspondence reviews designed to pair cleanly with cLEANsheet’s independent static & clean-room audits.
- **Authors & Lab:** Built by Scott Moeller (Independent Researcher) and Bhaskar Krishnamachari ([Autonomous Networks Research Group (ANRG)](https://anrg.usc.edu/), Viterbi School of Engineering, University of Southern California).

## Quickstart

1. Open **<https://anrgusc.github.io/cLEANsheet/>**.
2. Paste any public Lean 4 GitHub repository URL (e.g. `owner/repo` or `https://github.com/owner/repo/tree/<ref>/<subdir>`) and run the audit—or drop a local OpenReview supplementary `.zip` archive to audit double-blind submissions 100% in-browser with zero network uploads.
3. Inspect the two-stage scorecard:
   - **Stage 1 (`1. Static Hygiene`):** Review your verdict (`Gold` / `Silver` / `Bronze` — *Static Hygiene*) and inspect the unified **`Findings & Fixes`** list sorted strictly `P0 · Blocker → P1 · Unlocks Gold → P2 · Polish` (with a collapsed **Informational Notes** drawer at the bottom). Each item starts as a compact 1-line row and expands to show **Why it matters**, **Detected** `file:line` links & snippets, **How to fix** (+ copyable templates), and per-finding **Copy for AI**; use **Expand all**, **Copy AI Fix Prompt (All Findings)**, or **Download `.md`** at the top, click **Re-run on Latest Commit** after pushing updates, and share via **Copy Permalink** or **Export ▾**.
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
- **[Optional semantic evidence](docs/semantic-evidence.md)** — add `--semantic-evidence claims.json` to a local `static` audit to locate Lean declarations alongside self-reported correspondence checks. The score and badge remain unchanged.
- **Reusable Workflow & Sigstore Attestation (`.github/workflows/verify.yml`):** Runs on `$0/min` public `ubuntu-latest` runners with disk reclaim, `timeout-minutes: 20`, `retention-days: 1`, and `actions/attest-build-provenance@v2`.
- **Gated Public Pool & Reviewer Fork Fallback:** Extended `cloudflare-worker/` (`GET /auth/github/start`, `GET /auth/github/callback`, `POST /verify`, `GET /verify/status/...`, `POST /verify/progress`, `POST /verify/record`) with 1-click zero-scope GitHub OAuth (`≥ 30d`) / reviewer passcodes, daily quotas (`10`/user, `100`/global per UTC day), v1 static pre-gate (`≤ 15k` LoC), live phase telemetry (`queued` → `cache_prep` → `offline_build` → `attesting` / `failed`), permanent SHA KV cache, and 1-click fallback to [`v2/reviewer-fork/`](v2/reviewer-fork/README.md).

## Local Development

```bash
npm install
npm run dev          # Start local Vite dev server
npm run check        # Run ESLint, TypeScript typecheck, Node unit tests, Cloudflare Worker workerd E2E tests, web build, and v2 CLI build
npm run test:workers # Run offline Cloudflare Worker E2E suite (real workerd, SQLite D1 migrations, Workflows, KV, R2, captured emails)
npm run test:e2e     # Run Playwright Chromium E2E suite against mocked GitHub/Worker routes
```

## Design, Architecture & Planning Documentation

We maintain the product specification, system architecture, live milestone progress, and engineering premortem directly in `docs/`:

- **[Product Description](docs/product-description.md):** Empirical grounding in the 12,613-preprint survey, 6-category static grading rubric (`Gold` / `Silver` / `Bronze`), scorecard UX, explicit trust boundaries, and survey back-references.
- **[Implementation Architecture](docs/architecture.md):** Simple, framework-free static web architecture (`npm` + Vite + TypeScript + Vanilla CSS on GitHub Pages), hybrid GitHub REST + `raw.githubusercontent.com` ingestion, line-preserving Lean 4 & LaTeX lexers, versioned `cleansheet-report.v1.json` contract, and v2 `$0`-compute clean-room verification (edge-gated public runners, Sigstore OIDC anti-spoofing, and Reviewer Fork Runner fallback).
- **[Implementation Plan & Live Status](docs/implementation-plan.md):** Locked-in design decisions, milestone progress tracker (`M0–M5` complete / `v2.11.0` live), and operational checklist.
- **[Engineering Premortem & Risk Register](docs/premortem.md):** Proactive analysis of high-impact failure modes—false-positive traps (`local notation`, test suites, internal monorepo paths), double-blind OpenReview `.zip` submissions, conference Wi-Fi NAT rate limits, badge laundering, Vanilla DOM XSS & privacy redaction, and v2 runner disk/dependency gotchas—with concrete mitigations folded directly into each milestone.
- **[arXiv Monitoring Bot & Live Feed Proposal](docs/arxiv-monitor-proposal.md)** & **[Phase 1–3a Plan (Live in Production)](docs/arxiv-monitor-phase1-plan.md):** Live daily Cloudflare Worker (`cleansheet-monitor.northernlightssoftware.workers.dev`, `0 3 * * MON-FRI` UTC) monitoring all 15 `ANRGUSC/lean-engineering-study` categories via polite OAI-PMH, persisting D1 + R2 snapshots, classifying 4-way domain roles via `gemini-flash-latest`, dispatching clean-room builds up to `30k` LoC, serving compact `GET /s/:shortId` scorecard redirects & read-only CORS `GET /feed.json` powering the [**Good Examples to Follow**](https://anrgusc.github.io/cLEANsheet/?view=examples) showcase, automatically emailing **Verified Gold** authors (`attribution_score ≥ 0.50`, arXiv LaTeX/HTML/PDF → GitHub profile → GitHub commit email discovery, permanent once-ever author deduplication via `outreach_sent_recipients`, 120s metered pacing, max 5/day, HMAC-signed `GET`/`POST /unsubscribe` & RFC 8058 one-click opt-out via `outreach_suppressions`, BCC + dual-forwarded inbound replies on `cleansheet@scotthmoeller.com`), and delivering daily operator digests with Findings TL;DR + concise 2-bullet outreach cards for all non-Gold and manual-lookup repos (plus one-time Friday material-upgrade notes).
- **[Cloudflare Worker E2E Testing Plan](docs/worker-e2e-testing-plan.md):** Offline real-`workerd` E2E test suite (`npm run test:workers`, Phases 1–4 complete & live in CI via `@cloudflare/vitest-plugin` + `@msw/cloudflare`) exercising real D1 SQLite migrations, `DailyArxivMonitorWorkflow`, shared `VERIFY_CACHE` KV, R2, Gold auto-outreach + RFC 8058 unsubscribe + once-ever dedup, inbound `email()` dual forwarding, and captured `[[send_email]]` payloads (`6/6` files, `19/19` passing).

Review the [source reproducibility grading rules](docs/source-reproducibility.md) and [offline proof evidence](v2/sandbox/README.md) when interpreting the badges.

## Citation

If you use `cLEANsheet` in your research, artifact evaluation, or paper workflow, please cite the companion empirical study ([arXiv:2612.09157](https://arxiv.org/abs/2612.09157)):

```bibtex
@misc{moeller2026lean_engineering,
  author        = {Moeller, Scott and Krishnamachari, Bhaskar},
  title         = {Lean Adoption in Engineering Research: A Longitudinal Empirical Study of arXiv Preprints and Formal Proof Artifacts},
  year          = {2026},
  eprint        = {2612.09157},
  archivePrefix = {arXiv},
  primaryClass  = {cs.SE},
  howpublished  = {arXiv:2612.09157 [cs.SE]},
  url           = {https://arxiv.org/abs/2612.09157}
}
```

## License

BSD 3-Clause (`Copyright (c) 2026, ANRG USC`). See [LICENSE](LICENSE).

## Contributing

We welcome contributions, including AI-assisted work. See [CONTRIBUTING.md](CONTRIBUTING.md) for project-specific starting points and review guidelines.
