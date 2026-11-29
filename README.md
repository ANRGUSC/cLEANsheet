# cLEANsheet

> **Deterministic, zero-LLM hygiene grader for Lean 4 GitHub repositories**—static soundness & packaging audits, bloat checks, actionable remediation scorecards, and clean-room kernel verification.

- **Live Web App (`v1.1.1`):** <https://anrgusc.github.io/cLEANsheet/>
- **Current Status:** **`v1.1.1` Released (M0–M4 Complete)** — live interactive static grader with Focused Triage UX, validated against real repositories from `ANRGUSC/lean-engineering-study` (55/55 unit & parity tests + 8/8 Playwright Chromium E2E tests passing); **M5 (v2 dynamic clean-room verification)** planned next.
- **Scientific Basis:** Grounded in **Moeller & Krishnamachari (2026)**, *"How Are Engineering Papers Adopting Lean? A Longitudinal Empirical Study of arXiv Preprints, Authoring Paradigms, Kernel Reproducibility, and Semantic Fidelity"* (arXiv ID TBD; companion study repository: [`ANRGUSC/lean-engineering-study`](https://github.com/ANRGUSC/lean-engineering-study)).
- **Lab:** Developed by the [Autonomous Networks Research Group (ANRG)](https://anrg.usc.edu/), University of Southern California.

## Quickstart

1. Open **<https://anrgusc.github.io/cLEANsheet/>**.
2. Paste any public Lean 4 GitHub repository URL (e.g. `owner/repo` or `https://github.com/owner/repo/tree/<ref>/<subdir>`) and run the audit—or drop a local OpenReview supplementary `.zip` archive to audit double-blind submissions 100% in-browser with zero network uploads.
3. Inspect the verdict-first scorecard (`Gold` / `Silver` / `Bronze` — *Static Hygiene*), follow **What to Fix First**, expand triage-sorted `file:line` findings, flag any unexpected score via **Score look wrong? Report an issue**, and share via **Copy Permalink** or **Export ▾** (Shields.io README badge, Markdown summary, `cleansheet-report.v1.json`, or Print/PDF).

### What `cLEANsheet v1` Checks (6 Static Categories)

1. **Soundness & TCB Hygiene:** `sorry`, `sorryAx`, tactic `admit`, custom `axiom`s, `native_decide` / `Lean.ofReduceBool` / `Lean.trustCompiler`, P4 `Challenge`/`Solution` verification, and `#print axioms` / axiom-audit scripts.
2. **Metaprogramming & Spec Integrity:** `unsafe`, `@[implemented_by]`, top-level `#eval`, macro/elaborator overrides, and P4 spec locks.
3. **Build Reproducibility & Packaging:** Pinned `lean-toolchain`, `lakefile.toml`/`lakefile.lean`, `lake-manifest.json` pinned revisions (with zero-dependency Core waiver), escaping `../` relative paths, and Lean CI build/audit workflows.
4. **Semantic Grounding & Authoring Paradigm:** Mathlib coverage (with zero-Mathlib operational-model guard), non-vacuity existential witnesses, and P1/P3/P4 paradigm detection.
5. **Scale, Modularity & Proof Bloat:** Paper-owned non-empty LoC (excluding vendored/build/scratch trees), compact spec module isolation, and bloat thresholds (`15k` / `20k` LoC).
6. **Provenance, Scope & Manuscript Alignment:** README correspondence table, scope/limitations notes, `LICENSE`, AI-disclosure signals, and optional in-repo / local `.tex` (or `.tar.gz`) theorem & blueprint alignment.

> **Trust Boundary (`v1`):** `cLEANsheet v1` performs deterministic static analysis only and does **not** run `lake build` or invoke the Lean 4 kernel. Passing all static checks awards `cLEANsheet Static Gold`, not kernel-verified execution. Dynamic clean-room verification (`cLEANsheet Verified Gold`) is planned for M5 (v2).

## Local Development

```bash
npm install
npm run dev       # Start local Vite dev server
npm run check     # Run ESLint, TypeScript typecheck, Vitest suite, and Vite production build
npm run test:e2e  # Run Playwright Chromium E2E suite against mocked GitHub/Worker routes
```

## Design, Architecture & Planning Documentation

We maintain the product specification, system architecture, live milestone progress, and engineering premortem directly in `docs/`:

- **[Product Description](docs/product-description.md):** Empirical grounding in the 12,613-preprint survey, 6-category static grading rubric (`Gold` / `Silver` / `Bronze`), scorecard UX, explicit trust boundaries, and survey back-references.
- **[Implementation Architecture](docs/architecture.md):** Simple, framework-free static web architecture (`npm` + Vite + TypeScript + Vanilla CSS on GitHub Pages), hybrid GitHub REST + `raw.githubusercontent.com` ingestion, line-preserving Lean 4 & LaTeX lexers, versioned `cleansheet-report.v1.json` contract, and v2 `$0`-compute clean-room verification (edge-gated public runners, Sigstore OIDC anti-spoofing, and Reviewer Fork Runner fallback).
- **[Implementation Plan & Live Status](docs/implementation-plan.md):** Locked-in design decisions, milestone progress tracker (`M0–M4` done / `v1.1.1` live, `M5` planned), and operational checklist.
- **[Engineering Premortem & Risk Register](docs/premortem.md):** Proactive analysis of high-impact failure modes—false-positive traps (`local notation`, test suites, internal monorepo paths), double-blind OpenReview `.zip` submissions, conference Wi-Fi NAT rate limits, badge laundering, Vanilla DOM XSS & privacy redaction, and v2 runner disk/dependency gotchas—with concrete mitigations folded directly into each milestone.

## Citation

If you use `cLEANsheet` in your research, artifact evaluation, or paper workflow, please cite the companion empirical study (arXiv ID TBD):

```bibtex
@misc{moeller2026engineering_lean,
  author       = {Moeller, Scott and Krishnamachari, Bhaskar},
  title        = {How Are Engineering Papers Adopting Lean? A Longitudinal Empirical Study of arXiv Preprints, Authoring Paradigms, Kernel Reproducibility, and Semantic Fidelity},
  year         = {2026},
  howpublished = {Autonomous Networks Research Group (ANRG), University of Southern California; arXiv preprint [arXiv:XXXX.XXXXX]},
  url          = {https://github.com/ANRGUSC/lean-engineering-study}
}
```

## License

BSD 3-Clause (`Copyright (c) 2026, ANRG USC`). See [LICENSE](LICENSE).
