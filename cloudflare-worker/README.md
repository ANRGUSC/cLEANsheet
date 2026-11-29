# cLEANsheet Edge Worker (v1 Read-Only Proxy + v2 Clean-Room Gatekeeper)

A zero-logging Cloudflare Worker supporting v1 read-only ingestion and v2 gated clean-room verification dispatch:

## v1 Read-Only Endpoints

- **`GET /arxiv/:id`**: Fetches `arxiv.org/e-print/:id` raw `.tex` first, strips multi-MB figures/PDFs inside the Worker so only tiny `.tex` payloads travel to the browser (preserving raw blueprint macros like `\inputleannode`/`\leanok`/`\uses`), falls back to `arxiv.org/html/:id` HTML5 when `e-print` is unavailable, and caches for 24 hours.
- **`GET /gh-tree/:owner/:repo/:ref`**: Read-only public repository metadata + recursive Git tree fallback (5-minute edge cache) used automatically when a visitor on shared campus/conference Wi-Fi NAT hits unauthenticated GitHub `403` rate limits.

## v2 Gated Clean-Room Verification Endpoints

- **`GET /verify/status/:owner/:repo/:sha?subdir=...`**: Checks the permanent SHA-keyed Cloudflare KV cache (`VERIFY_CACHE`) for an already-completed or in-flight verification (`status: "cached" | "queued" | "not_found"`).
- **`POST /verify`**: Enforces all v2 abuse & billing guardrails before dispatching `ANRGUSC/cLEANsheet/.github/workflows/verify.yml`:
  1. **Permanent SHA Dedup Cache:** Returns cached results immediately without consuming quota.
  2. **Authentication:** Accepts either a GitHub OAuth Bearer token (rejecting accounts `< 30 days` old) or a conference/journal reviewer passcode (`X-Reviewer-Passcode`).
  3. **Daily Quotas:** Enforces per-user (`3`/day) and global (`40`/day) limits, returning structured `429` responses with `fallback: "reviewer-fork"` when capped.
  4. **v1 Static Pre-Gate:** Reuses `src/core/` directly inside the Worker to require an official pinned `lean-toolchain`, valid `lakefile.*` with zero escaping `../` paths, zero live soundness bypasses, and `≤ 15,000` owned LoC.
  5. **Workflow Dispatch:** Dispatches `verify.yml` on standard public `ubuntu-latest` runners (`$0/min`).
- **`POST /verify/record`**: Authenticated callback (`VERIFY_CALLBACK_SECRET`) invoked by `verify.yml` on completion to persist verified `cleansheet-dynamic.v2.json` results permanently into `VERIFY_CACHE`.

## Deploy

```bash
cd cloudflare-worker
npx wrangler kv namespace create VERIFY_CACHE   # Paste resulting id into wrangler.toml
npx wrangler secret put GITHUB_READONLY_TOKEN   # Optional: zero-write public-repo token (NAT fallback + pre-gate)
npx wrangler secret put GITHUB_DISPATCH_TOKEN   # v2: fine-grained actions:write scoped ONLY to ANRGUSC/cLEANsheet
npx wrangler secret put REVIEWER_PASSCODES      # Optional: comma-separated conference/journal reviewer passcodes
npx wrangler secret put VERIFY_CALLBACK_SECRET  # Shared secret matching GitHub Actions secret VERIFY_CALLBACK_SECRET
npx wrangler deploy
```

Then set `VITE_WORKER_URL=https://cleansheet-worker.<your-subdomain>.workers.dev` in **GitHub Repository Settings → Secrets and variables → Actions → Variables** so GitHub Pages builds enable both v1 and v2 endpoints automatically.
