# cLEANsheet

> **Deterministic, zero-LLM hygiene grader for Lean 4 GitHub repositories**—static soundness & packaging audits, bloat checks, actionable remediation scorecards, and clean-room kernel verification.

- **Live Web App (v1):** <https://anrgusc.github.io/cLEANsheet/>
- **Current Status:** **M0–M3 Complete** (live interactive static grader with 43/43 tests passing); **M4** (live benchmark validation against `ANRGUSC/lean-engineering-study` & `v1.0.0` polish) next; **M5** (v2 dynamic clean-room verification) planned.
- **Scientific Basis:** Grounded in **Moeller & Krishnamachari (2026)**, *"How Are Engineering Papers Adopting Lean? A Longitudinal Empirical Study of arXiv Preprints, Authoring Paradigms, Kernel Reproducibility, and Semantic Fidelity"* (companion study repository: [`ANRGUSC/lean-engineering-study`](https://github.com/ANRGUSC/lean-engineering-study)).
- **Lab:** Developed by the [Autonomous Networks Research Group (ANRG)](https://anrg.usc.edu/), University of Southern California.

## Local Development

```bash
npm install
npm run dev      # Start local Vite dev server
npm run check    # Run ESLint, TypeScript typecheck, Vitest suite, and Vite production build
```

## Design, Architecture & Planning Documentation

We maintain the product specification, system architecture, live milestone progress, and engineering premortem directly in `docs/`:

- **[Product Description](docs/product-description.md):** Empirical grounding in the 12,613-preprint survey, 6-category static grading rubric (`Gold` / `Silver` / `Bronze`), scorecard UX, explicit trust boundaries, and survey back-references.
- **[Implementation Architecture](docs/architecture.md):** Simple, framework-free static web architecture (`npm` + Vite + TypeScript + Vanilla CSS on GitHub Pages), hybrid GitHub REST + `raw.githubusercontent.com` ingestion, line-preserving Lean 4 & LaTeX lexers, versioned `cleansheet-report.v1.json` contract, and v2 `$0`-compute clean-room verification (edge-gated public runners, Sigstore OIDC anti-spoofing, and Reviewer Fork Runner fallback).
- **[Implementation Plan & Live Status](docs/implementation-plan.md):** Locked-in design decisions, milestone progress tracker (`M0–M3` done, `M4` next, `M5` planned), and pre-launch operational checklist.
- **[Engineering Premortem & Risk Register](docs/premortem.md):** Proactive analysis of high-impact failure modes—false-positive traps (`local notation`, test suites, internal monorepo paths), double-blind OpenReview `.zip` submissions, conference Wi-Fi NAT rate limits, badge laundering, Vanilla DOM XSS & privacy redaction, and v2 runner disk/dependency gotchas—with concrete mitigations folded directly into each milestone.

## License

BSD 3-Clause (`Copyright (c) 2026, ANRG USC`). See [LICENSE](LICENSE).
