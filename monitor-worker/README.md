# cLEANsheet arXiv Monitor Worker (`cleansheet-monitor`)

Isolated Cloudflare Worker for polite daily monitoring of arXiv preprints with Lean 4 formalizations across the 15 engineering & applied-theory categories studied in [`ANRGUSC/lean-engineering-study`](https://github.com/ANRGUSC/lean-engineering-study).

- **Live Worker URL:** `https://cleansheet-monitor.northernlightssoftware.workers.dev` (`0 3 * * MON-FRI` UTC Mon–Fri; once-per-paper/repo discovery alerting + one-time Friday material-upgrade summaries)
- **Public Read-Only Routes:** `GET /health` · `GET /feed.json?status=verified_gold&role=...&limit=50` (CORS-enabled, 10-min edge cache, strictly querying public `feed_entries`) · `GET /s/:shortId` (`302` redirect to commit-pinned cLEANsheet scorecard) · `GET / POST /unsubscribe` (HMAC-signed 1-click & RFC 8058 opt-out backed by `outreach_suppressions`)
- **Admin Routes (`Authorization: Bearer <ADMIN_TOKEN>`):** `POST /admin/run` · `GET /admin/runs` · `GET /admin/preview-digest` · `POST /admin/send-gold-outreach` (controlled backlog preview/send) · `POST /admin/seed` (idempotent historical showcase backfill) · `POST /admin/check-impact` · `GET /admin/impact`
- **Live Resources:** D1 `cleansheet-monitor-db` (`73079056-e45e-4d03-8035-bfdaf8cf643a`, migrations `0001_init.sql`..`0004_gold_auto_outreach.sql`) · R2 `cleansheet-monitor-snapshots` · Shared KV `VERIFY_CACHE` (reads both `2.1.0` and legacy `2.0.0` passing attestations) · Email Sending + Inbound Email Routing on `scotthmoeller.com` (`cleansheet@scotthmoeller.com` -> dual-forwarded to `scott.h.moeller@gmail.com,bkrishna@usc.edu`)
- **Design Proposal:** [docs/arxiv-monitor-proposal.md](../docs/arxiv-monitor-proposal.md)
- **Phase 1 Plan (Phase 2–Ready):** [docs/arxiv-monitor-phase1-plan.md](../docs/arxiv-monitor-phase1-plan.md)
- **Worker E2E Testing Plan:** [docs/worker-e2e-testing-plan.md](../docs/worker-e2e-testing-plan.md)
- **Interactive Web App Worker (Separate):** [cloudflare-worker/README.md](../cloudflare-worker/README.md)

## One-Time Cloudflare Provisioning

1. **Onboard `scotthmoeller.com` for Cloudflare Email Service:**
   - In the Cloudflare Dashboard → **Compute → Email Service → Email Sending**, onboard `scotthmoeller.com` (auto-provisions `cf-bounce` MX, SPF, DKIM, and DMARC records).
2. **Create D1 database & apply migrations:**
   ```bash
   cd monitor-worker
   wrangler d1 create cleansheet-monitor-db
   # Paste the returned database_id into monitor-worker/wrangler.toml and uncomment [[d1_databases]]
   wrangler d1 migrations apply cleansheet-monitor-db --remote
   ```
3. **Create R2 snapshot bucket:**
   ```bash
   wrangler r2 bucket create cleansheet-monitor-snapshots
   # Uncomment [[r2_buckets]] in monitor-worker/wrangler.toml
   ```
4. **Configure secrets (reusing the `ANRGUSC` GitHub App):**
   ```bash
   wrangler secret put GITHUB_APP_ID
   wrangler secret put GITHUB_APP_INSTALLATION_ID
   wrangler secret put GITHUB_APP_PRIVATE_KEY < path/to/cleansheet-verifier.private-key.pem
   wrangler secret put ADMIN_TOKEN
   # Optional override (defaults in wrangler.toml to scott.h.moeller@gmail.com,bkrishna@usc.edu):
   # wrangler secret put OPERATOR_EMAIL
   # Optional non-blocking 4-way role tagger (defaults to 'unclassified' if omitted):
   wrangler secret put ROLE_TAGGER_API_KEY
   ```
5. **Deploy:**
   ```bash
   wrangler deploy
   ```

## Local Testing & Local Explorer Debugging

- **Offline Real-`workerd` E2E Suite (CI-verified):**
  ```bash
  npm run test:workers
  ```
  Boots `cleansheet-monitor` inside local `workerd` via `@cloudflare/vitest-plugin`, applies all SQL migrations in `monitor-worker/migrations/`, mocks arXiv/GitHub/Gemini strictly offline via `@msw/cloudflare`, executes `DailyArxivMonitorWorkflow` with `disableSleeps()`, shares local `VERIFY_CACHE` KV with `cloudflare-worker`, and captures every `EMAIL.send(...)` payload without sending real email.

- **Interactive Local Dev Server + Local Explorer & Tracing:**
  ```bash
  cd monitor-worker
  npx wrangler d1 migrations apply cleansheet-monitor-db --local
  npx wrangler dev --local --test-scheduled
  ```
  While `wrangler dev --local` is running (Wrangler ≥ `4.139`), open **`http://localhost:8787/cdn-cgi/local/explorer`** in a browser—or query its local REST API programmatically—to inspect local SQLite D1 rows, KV/R2 state, Workflow runs, and zero-instrumentation request traces (every D1 query, KV/R2 call, outbound `fetch`, timing, and console log) without adding ad-hoc logging. You can also trigger the cron handler locally via `curl "http://localhost:8787/__scheduled?cron=0+3+*+*+MON-FRI"`.
