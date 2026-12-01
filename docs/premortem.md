# cLEANsheet — Engineering Premortem & Risk Register

> **Purpose:** Proactive failure-mode analysis conducted prior to Milestone M0, identifying technical, scholarly-trust, UX, and operational risks and locking concrete mitigations directly into the v1/v2 implementation plan.  
> **Companion Docs:** [Product Description](./product-description.md) · [Implementation Architecture](./architecture.md) · [Implementation Plan](./implementation-plan.md) · [arXiv Monitor Proposal](./arxiv-monitor-proposal.md)

---

## 1. Premortem Framing

Imagine it is six months after launching **cLEANsheet**. The tool has been linked from arXiv preprints, used by conference artifact-evaluation reviewers, and discussed on Lean Zulip. If cLEANsheet stumbled, embarrassed us publicly, broke under conference load, or failed to get adopted, **what caused it—and what cheap architectural guards prevent each failure up front?**

---

## 2. Failure Modes & Mitigations

### Risk 1: High-Impact False Positives Triggering Community Backlash
**Failure Scenario:** A respected Lean 4 or Mathlib author audits a clean, sound repository and receives an unfair **`Bronze`** or demoted **`Silver`** grade due to naive pattern matching—eroding credibility on Lean Zulip and among reviewers.

| Sub-Failure Mode | Root Cause | Concrete Mitigation | Owner |
| :--- | :--- | :--- | :---: |
| **1A. Benign `local`/`scoped notation` blocks `Static Gold`** | Treating all `notation` statements as a Category 2 `Warn` while requiring zero `Warn` in Categories 1–3 for Gold penalizes virtually every clean engineering paper that defines local math notation (norms, expectations, inner products). | Treat `local notation` and `scoped notation` as **informational** (surfaced for reviewer awareness without blocking Gold). Reserve Category 2 `Warn` for higher-risk metaprogramming (`elab`, `macro_rules`, `syntax` overrides, or top-level `#eval` inside proof modules without spec separation). | M1 |
| **1B. `sorry` / `admit` in tests, strings, or `#guard_msgs`** | Lean 4 repos intentionally place `sorry` inside `Test/` suites, string/raw-string literals (`s!"..."`, `r#"..."#`), or tactic syntax quotations (`` `(tactic| sorry) ``). Similarly, unanchored `axiom` regexes match identifiers like `axiomCount`. | Lex string literals, raw strings, char literals, and nested comments cleanly; anchor `axiom` to declaration start (after optional attributes/`private`/`protected`); detect explicit `sorryAx`; parse `lakefile.*` `lean_lib` roots so library hits `Fail` (**Bronze**) while hits strictly inside `test/`/`examples/`/`scripts/` outside `lean_lib` emit **`Warn` (capped at Silver, never silently passing Gold)**. | M1 |
| **1C. Valid internal monorepo paths flagged as broken relative deps** | Flagging any relative path in `lakefile.*` penalizes valid self-contained workspace packages (e.g., `./Common` or `packages/core`). | Resolve relative paths against the `lakefile`'s directory and trigger Mode #12 `Fail` **only** when a path escapes the repository root (`../outside`) or points to a non-existent directory in the Git tree. | M1 |

---

### Risk 2: Double-Blind Conference Submissions Excluded by GitHub-URL-Only Input
**Failure Scenario:** Reviewers at double-blind venues (NeurIPS, ICML, ICLR) receive **OpenReview supplementary `.zip` archives** (or anonymized bundles) rather than public `github.com/author/repo` URLs. A GitHub-only tool locks out one of its primary reviewer personas.

- **Mitigation:** Because `src/core/` already grades a pure in-memory `RepoSnapshot` and the frontend already bundles `fflate` for `.tar.gz` extraction, add a **client-side `.zip` dropzone** ("Audit local / double-blind `.zip` archive") directly in v1 (~40 lines of code). Everything executes strictly in-browser with zero network uploads, preserving double-blind confidentiality. *(Third-party `anonymous.4open.science` URL support is deferred to post-v1 to avoid fragile undocumented APIs; Owner: M2/M3)*

---

### Risk 3: Browser, GitHub, and arXiv Infrastructure Failures Under Real Load
**Failure Scenario:** cLEANsheet works on a developer laptop, then breaks live during a workshop, conference review crunch, or on unusual repository paths.

| Sub-Failure Mode | Root Cause | Concrete Mitigation | Owner |
| :--- | :--- | :--- | :---: |
| **3A. Conference / University Wi-Fi NAT exhausts `60 req/hr`** | 15 researchers on shared campus or conference Wi-Fi share one public IPv4 address (`60 req/hr` ÷ 3 calls ≈ 20 scans total for the entire room). | (1) Cache repo trees/blobs in IndexedDB by immutable SHA; (2) provide a 1-click link in the PAT drawer to create a zero-scope fine-grained read-only GitHub token (`5,000 req/hr`); (3) **Decision (v1):** add a read-only GitHub App fallback cache (`5-min` TTL, `GET /gh-tree/...`, `5,000 req/hr`, zero write scope) in the v1 Cloudflare Worker triggered automatically only when the browser hits unauthenticated `403`. | M2 |
| **3B. Silent partial scans on `raw.githubusercontent.com` `429`s or special paths** | Parallel bursts or filenames containing `#`, `%`, spaces, or Unicode fail individual blob reads; silently ignoring them makes a file with `sorry` appear clean. | Properly `encodeURIComponent` each path segment, cap concurrency (`6–8`) with jittered exponential backoff, and flag any scan with unrecovered fetch errors as **`Incomplete Scan`** (hard-blocking `Gold` certification on partial data). | M2 / M3 |
| **3C. `arxiv.org` throttling Cloudflare Worker IPs or PDF-only submissions** | arXiv rate-limits cloud IPs lacking a compliant `User-Agent`, many preprints are PDF-only or large figure-heavy tarballs, and LaTeXML HTML5 strips custom blueprint macros (`\inputleannode`, `\leanok`, `\uses`). | **Decision (v1):** Set an arXiv-compliant `User-Agent` (`cLEANsheet/1.0 (+https://github.com/ANRGUSC/cLEANsheet)`), fetch **`arxiv.org/e-print/{id}` raw `.tex` first**—unpacking in the Worker and stripping multi-MB PDFs/images so only tiny `.tex` files (~50 KB JSON) travel to the browser—fall back to `arxiv.org/html/{id}` when `e-print` is unavailable, cache 24h in Cloudflare's Cache API (`caches.default`), and report PDF-only papers gracefully. | M2 |

---

### Risk 4: "Badge Laundering" & Stale Permalink Confusion
**Failure Scenario:** An author pastes a `cLEANsheet Static: Gold` README badge, later pushes a commit introducing `sorry`, or readers misinterpret `Static Gold` as a dynamically compiled, semantically verified proof.

- **Mitigations:**
  1. Keep static badge copy unmistakable: **`cLEANsheet Static: Gold`** (distinct from v2 **`cLEANsheet Verified: Gold`**), and surface a crisp one-line trust boundary in the scorecard banner (*"Static check only — does not run `lake build` or verify prose equivalence"*).
  2. When a reviewer opens a pinned permalink, compare the pinned 40-char SHA against the default branch's current `HEAD` (already fetched in metadata) and display a subtle banner if behind: *"Auditing commit `abc1234` · newer commits exist on `main` — Audit latest."*
  3. Explicitly display *which* author evidence unlocked Gold (e.g., `CI: lake build` vs. `#print axioms` script). *(Owner: M3)*

---

### Risk 5: Vanilla DOM XSS & Confidential Data Leakage
**Failure Scenario:** Moving away from React removes automatic HTML escaping; one accidental `innerHTML` assignment turns a malicious `.lean` file containing `<img src=x onerror=...>` into an XSS vulnerability while a reviewer has a PAT in memory. Separately, clicking "Report Bug" on a private repo (via PAT) or double-blind `.zip` leaks confidential repo names or snippets into a public GitHub Issue URL.

- **Mitigations:**
  1. Build a ~30-line typed DOM helper (`h(tag, props, ...children)`) using `document.createElement` and `textContent` **exclusively**, paired with an **ESLint rule banning `.innerHTML`, `.outerHTML`, and `insertAdjacentHTML`** repository-wide. *(Owner: M0 / M3)*
  2. In `src/core/export/issue-link.ts`, automatically strip repository names, file paths, and code snippets whenever the scan source is a private repository or local `.zip` archive, displaying an explicit privacy notice before opening GitHub. *(Owner: M1 / M3)*

---

### Risk 6: v2 Clean-Room Runner Operational Traps (M5)
**Failure Scenario:** A clean Lean 4 + Mathlib repository fails dynamic verification inside the v2 GitHub Actions runner for infrastructure reasons rather than proof errors.

| Sub-Failure Mode | Root Cause | Concrete Mitigation | Owner |
| :--- | :--- | :--- | :---: |
| **6A. `ubuntu-latest` disk exhaustion (`No space left on device`)** | Standard GitHub-hosted runners start with ~14 GB free disk; Lean + Mathlib `.olean` cache (~6–8 GB) + Docker layers can fill disk mid-build. | Add a standard disk-reclaim step in `verify.yml` (removing preinstalled `/usr/share/dotnet`, `/opt/ghc`, `/usr/local/lib/android` frees ~25–30 GB), and bind-mount the Phase-A `.olean` cache read-only into Phase B instead of copying gigabytes into tmpfs. | M5 |
| **6B. Multi-dependency repos fail in offline Phase B** | Repos depending on Mathlib *plus* additional Git packages (`batteries`, `aesop`, `Qq`, custom deps) fail under `--network=none` if Phase A only caches Mathlib. | Phase A parses `lake-manifest.json` as pure data and pre-clones **all** pinned `rev` Git dependencies into `.lake/packages/` before launching offline Phase B. | M5 |
| **6C. Abuse or org-level CI contention** | Open anonymous execution on public Actions runners violates GitHub ToS and can stall other `ANRGUSC` repos. | Enforce Cloudflare Worker OAuth / reviewer passcodes, v1 static pre-gate (`≤ 15k` LoC), permanent SHA dedup cache, `max-parallel: 2`, `30–50`/day cap, `--network=none` + `15 min` timeout, `retention-days: 1`, and Reviewer Fork Runner fallback—with separate-org isolation ready as a deferred trigger. | M5 |

---

## 3. Summary of Actionable Plan Updates Folded In

All mitigations above are incorporated directly into [architecture.md](./architecture.md) and [implementation-plan.md](./implementation-plan.md):
- **M0:** Ban `.innerHTML` / `.outerHTML` / `insertAdjacentHTML` via ESLint; add `.github/ISSUE_TEMPLATE/bug-report.yml`.
- **M1:** Informational `local`/`scoped notation`; string/raw-string lexing + lakefile-scoped `lean_lib` (`Fail`/Bronze) vs. `test/`/`examples/`/`scripts/` (`Warn`/Silver cap); repo-root-escaping relative path check; private/`.zip` redaction in `issue-link.ts`.
- **M2/M3:** Client-side double-blind `.zip` dropzone (`fflate`, deferring `anonymous.4open.science`), read-only GitHub App 5-min fallback cache in v1 Cloudflare Worker on `403`, `Incomplete Scan` hard-guard, survey-aligned Static Gold + Evidence Pill + stale-SHA vs. `HEAD` notice, and `e-print` raw `.tex`-first (figure-stripped in Worker) + HTML5 fallback + 24h Cloudflare Cache API.
- **M5:** Runner disk-reclaim step, read-only `.olean` mount, and full `lake-manifest.json` dependency pre-fetch in Phase A.
