# cLEANsheet

> **Deterministic, zero-LLM hygiene grader for Lean 4 GitHub repositories**—static soundness & packaging audits, bloat checks, actionable remediation scorecards, and clean-room kernel verification.

Grounded in **Moeller & Krishnamachari (2026)**, *"How Are Engineering Papers Adopting Lean? A Longitudinal Empirical Study of arXiv Preprints, Authoring Paradigms, Kernel Reproducibility, and Semantic Fidelity"* (companion study repository: [`ANRGUSC/lean-engineering-study`](https://github.com/ANRGUSC/lean-engineering-study)).

## Design & Planning Documentation

Before writing implementation code, we documented the product specification, system architecture, phased build plan, and a proactive engineering premortem:

- **[Product Description](docs/product-description.md):** Empirical grounding in the 12,613-preprint survey, 6-category static grading rubric (`Gold` / `Silver` / `Bronze`), scorecard UX, explicit trust boundaries, and survey back-references.
- **[Implementation Architecture](docs/architecture.md):** Simple, framework-free static web architecture (`npm` + Vite + TypeScript + Vanilla CSS on GitHub Pages), hybrid GitHub REST + `raw.githubusercontent.com` ingestion, line-preserving Lean 4 & LaTeX lexers, versioned `cleansheet-report.v1.json` contract, and v2 `$0`-compute clean-room verification (edge-gated public runners, Sigstore OIDC anti-spoofing, and Reviewer Fork Runner fallback).
- **[Implementation Plan](docs/implementation-plan.md):** Locked-in design decisions and milestone-by-milestone execution roadmap shipping v1 end-to-end (`M0–M4`) before v2 (`M5`).
- **[Engineering Premortem & Risk Register](docs/premortem.md):** Proactive analysis of high-impact failure modes—false-positive traps (`local notation`, test suites, internal monorepo paths), double-blind OpenReview `.zip` submissions, conference Wi-Fi NAT rate limits, badge laundering, Vanilla DOM XSS & privacy redaction, and v2 runner disk/dependency gotchas—with concrete mitigations folded directly into each milestone.

## License

BSD 3-Clause (`Copyright (c) 2026, ANRG USC`). See [LICENSE](LICENSE).
