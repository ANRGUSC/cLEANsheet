# cLEANsheet — arXiv Lean 4 Monitoring Bot & Live Feed Proposal

> **Status:** `Phase 1, Phase 2 Showcase & Phase 3a Verified Gold Auto-Outreach Live in Production` (`cleansheet-monitor.northernlightssoftware.workers.dev`)  
> **Companion Docs:** [Product Description](./product-description.md) · [Implementation Architecture](./architecture.md) · [Implementation Plan](./implementation-plan.md) · [Engineering Premortem](./premortem.md) · [Phase 1 Plan](./arxiv-monitor-phase1-plan.md)  
> **Existing Edge & Verifier Infrastructure:** [Cloudflare Worker README](../cloudflare-worker/README.md) · [Worker Entrypoint](../cloudflare-worker/src/index.ts) · [Verify Gatekeeper](../cloudflare-worker/src/verify.ts) · [Wrangler Config](../cloudflare-worker/wrangler.toml) · [Clean-Room Workflow](../.github/workflows/verify.yml)  
> **Reference Study Repo:** [`ANRGUSC/lean-engineering-study`](https://github.com/ANRGUSC/lean-engineering-study) ([15-Category Manifest](https://github.com/ANRGUSC/lean-engineering-study/blob/main/artifacts/slices/manifest.json) · [Phase C1 15-Cat Longitudinal Report](https://github.com/ANRGUSC/lean-engineering-study/blob/main/reports/phase_c1_15cat_longitudinal.md) · [OAI-PMH Ingest](https://github.com/ANRGUSC/lean-engineering-study/blob/main/src/ingest_arxiv.py) · [Full-Text Pre-Screen](https://github.com/ANRGUSC/lean-engineering-study/blob/main/src/fetch_and_screen.py) · [Stage-4 Classifier](https://github.com/ANRGUSC/lean-engineering-study/blob/main/workflows/classify_candidates.py))

---

## 1. Executive Summary

**Original Proposal:** Author a bot that respectfully monitors arXiv for new engineering and applied-theory preprints with Lean 4 formalizations (matching the 15-category scope of [`ANRGUSC/lean-engineering-study`](https://github.com/ANRGUSC/lean-engineering-study)), runs both **cLEANsheet static hygiene** and **clean-room kernel verification**, and delivers a static report link and recommendations to paper authors (leveraging Cloudflare Paid Workers' native email support).

**Feasibility & Design Verdict:**
1. **Cloudflare Feasibility — Yes (Hybrid Edge + GitHub Actions):** Nearly the entire bot fits cleanly on a **Cloudflare Workers Paid plan (`$5/mo` base)** by reusing the existing [`cloudflare-worker/`](../cloudflare-worker/) codebase, `src/core/` static engine, and [`ANRGUSC` GitHub App](../cloudflare-worker/README.md#deploy--configure-recommended-anrgusc-org-owned-github-app) dispatch to [`verify.yml`](../.github/workflows/verify.yml). Clean-room `lake build` execution should **remain on `$0/min` public GitHub Actions runners** rather than moving to Cloudflare Containers so we preserve zero compute billing, large Mathlib disk headroom, and GitHub OIDC + Sigstore attestation.
2. **Critical Change to Outreach Model:** **Do not auto-send unsolicited critique emails to arXiv authors.** Scraping author emails and auto-mailing automated critiques carries serious spam-reputation, academic-norm, GDPR, and Cloudflare Email Service AUP risks. Because empirical volume across all 15 categories is only **~1–4 Lean repositories per day**, we should start with a **human-in-the-loop daily operator digest** (Phase 1) designed from day one to power a **public live "Engineering Lean on arXiv" feed** (Phase 2), with opt-in author notifications and optional operator-approved outreach (Phase 3).

---

## 2. Cloudflare Architecture & Feasibility Analysis

Roughly 70% of the required infrastructure is already live in [`cloudflare-worker/`](../cloudflare-worker/) and [`.github/workflows/verify.yml`](../.github/workflows/verify.yml). Here is how each stage maps onto Cloudflare Workers Paid:

| Pipeline Stage | Recommended Component | Why / Operational Guardrails |
| :--- | :--- | :--- |
| **1. Daily arXiv Monitoring** | **Cloudflare Cron Trigger + Cloudflare Workflows** *(or Durable Object Alarm)* | Poll arXiv's official bulk metadata endpoint (`oaipmh.arxiv.org/oai`, `metadataPrefix=arXivRaw`, matching [`ingest_arxiv.py`](https://github.com/ANRGUSC/lean-engineering-study/blob/main/src/ingest_arxiv.py)) once per announcement cycle (Mon–Fri UTC) across the 15 target categories. Cloudflare Workflows provides durable `step.sleep('4 seconds')` pacing so we strictly obey arXiv's **1 request / 3 seconds, single-connection** rule without holding Worker CPU time. |
| **2. Static cLEANsheet Audit** | **Cloudflare Worker (native)** | [`cloudflare-worker/src/verify.ts`](../cloudflare-worker/src/verify.ts) already imports [`src/core/index.ts`](../src/core/index.ts) directly (`analyzeSnapshot`, `evaluateStaticPreGate`), and [`cloudflare-worker/src/index.ts`](../cloudflare-worker/src/index.ts) already has `/arxiv/:id` e-print `.tex` extraction (with figure stripping) plus GitHub App read-only tokens (`5,000 req/hr`). Guard file count and byte budgets against the **128 MB Worker isolate RAM limit** (existing limits: `MAX_PREGATE_FILES = 350`, `MAX_PREGATE_BYTES = 12 MiB`). |
| **3. Clean-Room `lake build` + `Lean.collectAxioms`** | **Keep GitHub Actions ([`verify.yml`](../.github/workflows/verify.yml))** *(do not move to Cloudflare Containers)* | V8 Worker isolates cannot run Lean/Docker. While Cloudflare Paid Workers offers **Cloudflare Containers/Sandboxes** (up to `standard-4`: 4 vCPU, 12 GiB RAM, 20 GB disk), keeping [`verify.yml`](../.github/workflows/verify.yml) is strictly superior: **(a)** Mathlib `.olean` caches + Elan toolchains push the 20 GB Container disk cap, **(b)** public `ubuntu-latest` runners cost **`$0/min`** vs. metered container vCPU/RAM/disk seconds, and **(c)** GitHub Actions preserves the **GitHub OIDC + Sigstore build provenance** trust boundary ([architecture.md](./architecture.md)). The bot dispatches `verify.yml` via the existing `ANRGUSC` GitHub App and reacts when `POST /verify/record` persists the signed result into `VERIFY_CACHE`. |
| **4. Static Report Link & Snapshots** | **Existing Permalink + R2/KV Snapshot** | The web app already resolves `?repo=<owner>/<repo>&ref=<40-char-sha>&arxiv=<id>` ([`src/github/arxiv.ts`](../src/github/arxiv.ts), [`src/ui/main.ts`](../src/ui/main.ts)) and auto-loads permanent SHA-keyed dynamic attestations from `VERIFY_CACHE` KV. Persisting an immutable JSON snapshot in **Cloudflare R2** (or KV) guarantees zero-latency, tamper-evident viewing even if an author renames a repo, force-pushes, or triggers browser GitHub rate limits—and directly feeds Phase 2's live dashboard. |
| **5. Outbound Email** | **Cloudflare Email Service (`[[send_email]]`)** *(or Resend/Postmark)* | On Workers Paid, Cloudflare's **Email Service** unlocks native outbound sending to arbitrary external recipients via `[[send_email]]` bindings (auto-configuring `cf-bounce` MX, SPF, DKIM, and DMARC; ~3,000 emails/mo included). Requires onboarding a **custom domain on Cloudflare DNS** (not `*.workers.dev`). *(Note: third-party transactional APIs such as Resend or Postmark remain a 10-line `fetch()` alternative if we want turnkey bounce/complaint webhooks and suppression lists.)* |

```mermaid
flowchart LR
    Cron["Daily CF Cron<br/>(Mon–Fri post-announce)"] --> WF["CF Workflow / Queue<br/>(≥3s single-conn pacing)"]
    WF --> OAI["arXiv OAI-PMH<br/>(arXivRaw, 15 cats)"]
    OAI --> Filter["Metadata + Repo Gate<br/>(lean-toolchain check)"]
    Filter --> Static["CF Worker Static Audit<br/>(src/core/ + /arxiv/:id)"]
    Static --> Dispatch["GitHub App Dispatch<br/>(.github/workflows/verify.yml)"]
    Dispatch --> GHA["Clean-Room Docker<br/>($0/min + Sigstore)"]
    GHA -->|"POST /verify/record"| Store["KV / D1 + R2 Snapshot<br/>(Public Record / Private Draft)"]
    Store --> Digest["Phase 1: Daily Digest Email<br/>(CF Email Service -> Operator)"]
    Store -.-> Feed["Phase 2: Live Public Feed<br/>(Dashboard + RSS + Opt-In)"]
    Digest -.-> Approve["Phase 3: Approved Outreach<br/>(1-Click Send + Opt-Out KV)"]
```

---

## 3. Critical Review: What Should Change from the Naive Proposal

### A. Outreach, Academic Norms, and Deliverability Risks (Highest Priority)

1. **Avoid Fully Automated Cold Emails to Authors**
   - **arXiv email policy:** arXiv's OAI-PMH and Atom APIs deliberately omit author email addresses (hiding them behind login/CAPTCHA on `/show-email/` to deter automated harvesting). Scraping emails from `.tex`/PDF bodies or `git log` commit metadata to trigger unsolicited automated emails runs counter to arXiv norms, raises **GDPR** concerns for EU/UK researchers, and risks violating **Cloudflare Email Service's Acceptable Use Policy** (which suspends accounts on spam complaints).
   - **High reputational blast radius:** Authors posting a new preprint already receive waves of automated predatory-journal and AI-summary spam. A single false-positive automated critique (e.g., flagging a `sorry` inside a frozen `Challenge.lean` spec lock, misidentifying a subdirectory, or reporting a build timeout on a `40k` LoC repo) can cause lasting reputational damage on Lean Zulip, X, or Bluesky—mirroring **Risk 1** in our [Engineering Premortem](./premortem.md#risk-1-high-impact-false-positives-triggering-community-backlash).

2. **Replace Auto-Outreach with a 2-Minute Human-in-the-Loop Digest (Phase 1)**
   - Empirical volume from [`phase_c1_15cat_longitudinal.md`](https://github.com/ANRGUSC/lean-engineering-study/blob/main/reports/phase_c1_15cat_longitudinal.md) shows that across all 15 categories in `T2` (`Nov 1–19, 2026`), there were **68 confirmed Lean papers in 19 days (~3.5/day)**—and only **~1–2/day** in strict `eng_algorithmic_proof` with a standalone public GitHub repository.
   - At 1–3 repos/day, automated cold emailing saves almost no effort while introducing 100% of the spam/false-positive risk. Instead, the bot should run static + clean-room audits automatically and send **a single daily digest email to the ANRG operator** containing the pinned `cLEANsheet` permalink, static/dynamic verdicts, and draft outreach copy. Reviewing 1–3 items takes ~2 minutes, ensures zero embarrassing errors, and lets outreach include a genuine human note.

3. **Build a "Pull" Channel: Public Live Engineering Lean Feed (Phase 2)**
   - Rather than pushing unsolicited critiques into inboxes, publish a **live public tracker** (e.g., `anrgusc.github.io/cLEANsheet/` Live Feed + JSON/RSS) extending the [`ANRGUSC/lean-engineering-study`](https://github.com/ANRGUSC/lean-engineering-study) longitudinal dataset continuously.
   - **Constructive framing:** Highlight verified artifacts (*"cLEANsheet Verified Gold"* permalinks and badges) and keep unverified or failing build diagnostics neutral/non-shaming (e.g., *"Static scanned / Clean-room build not yet verified"*). Provide an opt-in flow for authors to subscribe to re-audits on new commits or arXiv versions.

4. **Positive Framing & Instant Opt-Out for Any Author Outreach (Phase 3)**
   - Lead with concrete value: either celebrating a passing **`cLEANsheet Verified Gold`** clean-room audit (offering a badge + Sigstore-attested permalink) or noting a single surgical, high-confidence packaging fix (e.g., missing `@[default_target]` or `lake-manifest.json`).
   - Never auto-email Bronze or failed-build critiques without human review.
   - Maintain a permanent **KV suppression list** with a 1-click opt-out URL (keyed by email and repo/author) and a human-monitored `Reply-To` address.

---

### B. Technical Gaps Revealed by the Empirical Study

1. **Respect arXiv's Full-Text Bulk Access Terms (Metadata-First Screening)**
   - The 15 target categories averaged **5,303 preprints in 19 days (~280/day; ~350–400 per announcement weekday)** in `T2`. arXiv's Terms of Use prohibit systematically scraping full-text PDFs/sources for every daily submission via standard web endpoints (reserving bulk full-text access for S3 requester-pays / Kaggle mirrors).
   - **Design adjustment:** Screen daily OAI-PMH `arXivRaw` records (title + abstract + comments) first for Lean/formalization signals or repository URLs, and only fetch `/e-print/:id` or `/html/:id` for the tiny narrowed candidate set (a handful of papers/day). Accept the slight recall trade-off vs. one-off academic censuses in exchange for being an exemplary arXiv citizen.

2. **Use Live Repository Inspection (`lean-toolchain` / `lakefile.*`) as a Zero-LLM Precision Filter**
   - Many papers mention "Lean" only in related work (or in non-formal senses like "lean manufacturing"). Checking whether a linked GitHub repository actually contains `lean-toolchain` or `lakefile.{toml,lean}` plus `.lean` files via the Worker's GitHub App API provides a **deterministic, zero-LLM precision gate**.
   - **Repo-attribution guard:** Papers frequently link *other people's* repositories (`leanprover-community/mathlib4`, LeanDojo, cited baselines). Before auditing or alerting, exclude known upstream/library blocklist repos and verify basic attribution signals (e.g., README/description references the paper title, authors, or arXiv ID, or repo creation date is plausible; auto-detect nested `lean/` subdirectories).

3. **The `15,000` LoC Pre-Gate Will Skip Over Half of Target Repos**
   - In `T2` ([`phase_c1_15cat_longitudinal.md`](https://github.com/ANRGUSC/lean-engineering-study/blob/main/reports/phase_c1_15cat_longitudinal.md)), **median paper-owned LoC** was **`29,005` LoC** (orig-8) to **`38,826` LoC** (`+7`), whereas [`cloudflare-worker/src/verify.ts`](../cloudflare-worker/src/verify.ts) and [`src/core/dynamic/index.ts`](../src/core/dynamic/index.ts) currently enforce a `≤ 15,000` owned LoC cap on public-pool dispatches.
   - **Design adjustment:** For trusted internal bot runs, decide whether to allow `force_bypass_pregate: true` (already supported on `workflow_call` in [`.github/workflows/verify.yml`](../.github/workflows/verify.yml#L26-L30), or add a bot-specific LoC ceiling like `40k–50k` LoC) vs. gracefully labeling mega-repos as *"Static-only (>15k LoC clean-room cap)"* so they are never misreported as build failures.

4. **Deduplicate by `(arxiv_id, version, repo, commit_sha)` to Catch Retroactive Autoformalizations**
   - The empirical study documented **retroactive autoformalizations** (`n = 7` across 15 categories)—papers that add Lean 4 proofs in `v2` or `v3` weeks or months after `v1`.
   - Because OAI-PMH `datestamp` updates on every arXiv revision, polling OAI-PMH daily captures `v2`/`v3` Lean additions automatically—**provided** our deduplication key tracks `(arxiv_id, version, repo, commit_sha)` instead of marking `arxiv_id` permanently processed on `v1`.

5. **4-Way Role Stratification (`eng_algorithmic_proof` vs. `pure_math_or_tcs`)**
   - In `+7` categories (`cs.GT`, `math.DS`), **`78.1%` (`25/32`)** of confirmed Lean papers in `T2` were `pure_math_or_tcs` rather than `eng_algorithmic_proof`. Phase 1 should explicitly decide whether to track all Lean repos across the 15 categories and optionally tag them with the 4-way role taxonomy (either deterministically or via a lightweight LLM classifier reusing [`workflows/classify_candidates.py`](https://github.com/ANRGUSC/lean-engineering-study/blob/main/workflows/classify_candidates.py)).

6. **Always Pin Permalinks & Persist Snapshots**
   - Resolve the repo's default branch to an immutable **40-character commit SHA** at discovery time so the static audit, clean-room build, digest link, and Phase 2 feed entry all refer to the exact same commit (`?repo=<owner>/<repo>&ref=<sha>&arxiv=<id>`).

---

## 4. Phased Rollout Roadmap (Pre-Planned for Phase 2)

Because **Phase 2 (the public live feed)** is a committed goal, **Phase 1 must be designed from day one with clean public/private data separation and a Phase 2–ready storage contract** so Phase 2 requires zero schema migrations or backfill hacks:

| Phase | Goal | Key Deliverables |
| :---: | :--- | :--- |
| **Phase 1** | **Zero-Risk Internal Bot & Phase 2–Ready Data Foundation** | Daily Cloudflare Cron + Workflow OAI-PMH harvester → metadata + GitHub `lean-toolchain` gate → Worker static audit → internal `verify.yml` dispatch → **Phase 2–ready structured public/private storage (D1 + R2 snapshots)** → daily operator digest email via Cloudflare Email Service (`scotthmoeller.com`) with pinned permalinks & draft outreach text. See [Phase 1 Implementation Plan](./arxiv-monitor-phase1-plan.md). |
| **Phase 2** | **Public "Engineering Lean on arXiv" Live Feed & Opt-In** | Read-only public API (`GET /feed`, `GET /feed.xml` RSS, `GET /snapshot/:id`) reading directly from Phase 1's public-safe schema + static GitHub Pages feed view on `anrgusc.github.io/cLEANsheet/` (category/role/verdict filters, longitudinal trend counter, Verified Gold badge copy, author opt-in re-audit button). |
| **Phase 3** | **Automated Verified Gold Outreach & Manual Non-Gold Review (Phase 3a Live)** | Positive-only **Verified Gold** findings (`verified_gold` + `Gold` + `>0` theorems + `attribution_score ≥ 0.50`, max `5`/day, `120s` metered pacing) auto-send from `cleansheet@scotthmoeller.com` with permanent once-ever author deduplication (`outreach_sent_recipients`), signed 1-click & RFC 8058 `/unsubscribe` opt-out (`outreach_suppressions`), operator BCC, and Cloudflare Email Routing dual-forwarding inbound replies. All Silver, Bronze, failed, and unmatched repos remain strictly human-in-the-loop via the daily operator digest. |
