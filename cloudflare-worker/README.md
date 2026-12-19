# cLEANsheet Edge Worker (v1 Read-Only Proxy + v2 Clean-Room Gatekeeper)

See [verification and rollout](../docs/verification.md) for the required `DISPATCH_POOL` binding, OAuth attempt IDs, current callback format and policy-aware cache behavior.

A zero-logging Cloudflare Worker supporting v1 read-only ingestion and v2 gated clean-room verification dispatch:

## v1 Read-Only Endpoints

- **`GET /arxiv/:id`**: Fetches `arxiv.org/e-print/:id` raw `.tex` first, strips multi-MB figures/PDFs inside the Worker so only tiny `.tex` payloads travel to the browser (preserving raw blueprint macros like `\inputleannode`/`\leanok`/`\uses`), falls back to `arxiv.org/html/:id` HTML5 when `e-print` is unavailable, and caches for 24 hours.
- **`GET /gh-tree/:owner/:repo/:ref`**: Read-only public repository metadata + recursive Git tree fallback (5-minute edge cache) used automatically when a visitor on shared campus/conference Wi-Fi NAT hits unauthenticated GitHub `403` rate limits.

## v2 Gated Clean-Room Verification Endpoints

- **`GET /verify/status/:owner/:repo/:sha?subdir=...`**: Checks the permanent SHA-keyed Cloudflare KV cache (`VERIFY_CACHE`) for an already-completed, in-flight, or failed verification (`status: "cached" | "queued" | "failed" | "not_found"`), returning live runner phase telemetry (`phase`, `phaseMessage`, `phaseUpdatedAt`, exact `actionsUrl`, and `error` on failure).
- **`GET /auth/github/start` & `GET /auth/github/callback`**: 1-click GitHub Sign-In requesting **zero repository scopes** (read-only public identity only: numeric ID, username, account creation date). Enforces the `≥ 30` day account-age abuse check, discards GitHub's token immediately on the Worker, and returns a short-lived (24h) HMAC-SHA256 signed cLEANsheet session token (`cs1.<payload>.<sig>`).
- **`POST /verify`**: Enforces all v2 abuse & billing guardrails before dispatching `ANRGUSC/cLEANsheet/.github/workflows/verify.yml`:
  1. **Permanent SHA Dedup Cache:** Returns cached results immediately without consuming quota.
  2. **Authentication:** Accepts a signed cLEANsheet GitHub OAuth session (`Authorization: Bearer cs1.<...>`), a raw GitHub OAuth Bearer token (rejecting accounts `< 30 days` old), or an optional conference/journal reviewer passcode (`X-Reviewer-Passcode`).
  3. **Daily Quotas:** Enforces per-user (`10`/UTC day) and global (`100`/UTC day) limits (resets at `00:00 UTC`), returning structured `429` responses with `fallback: "reviewer-fork"` when capped.
  4. **v1 Static Pre-Gate:** Reuses `src/core/` directly inside the Worker to require an official pinned `lean-toolchain`, valid `lakefile.*` with zero escaping `../` paths, zero live soundness bypasses, and `≤ 15,000` owned LoC.
  5. **Workflow Dispatch:** Dispatches `verify.yml` on standard public `ubuntu-latest` runners (`$0/min`).
- **`POST /verify/progress`**: Authenticated callback (`VERIFY_CALLBACK_SECRET`) invoked by the trusted host steps of `verify.yml` and `run_cleanroom.py` (never passed into the `--network=none` Phase B container) to push live phase transitions (`cache_prep` → `offline_build` → `attesting` / `failed`) and the exact live GitHub Actions run URL into `VERIFY_CACHE` for automatic 10-second progressive UI updates.
- **`POST /verify/record`**: Authenticated callback (`VERIFY_CALLBACK_SECRET`) invoked by `verify.yml` on completion to persist verified `cleansheet-dynamic.v2.json` results permanently into `VERIFY_CACHE` (or record short-TTL `failed` diagnostics on `fail_runner`).

## Deploy & Configure (Recommended: `ANRGUSC` Org-Owned GitHub App)

Using an organization-owned GitHub App (`https://github.com/organizations/ANRGUSC/settings/apps/new`) avoids personal PAT expiration and ties bot identity cleanly to `ANRGUSC`:

1. Create a GitHub App under `ANRGUSC` (e.g., `cLEANsheet Verifier`) with:
   - **Webhook:** Unchecked (not needed)
   - **Repository permissions:** `Actions: Read and write`, `Metadata: Read-only` (zero code write permissions)
   - **Install App:** Only on `ANRGUSC/cLEANsheet` (note the numeric **App ID** and **Installation ID** from the installation URL `.../installations/<INSTALLATION_ID>`)
   - Generate and download a **Private Key** (`.pem` — the Worker accepts GitHub's default PKCS#1 `RSA PRIVATE KEY` PEM directly via Web Crypto, no `openssl` conversion needed)
2. Upload secrets and deploy:

```bash
cd cloudflare-worker
wrangler secret put GITHUB_APP_ID               # Numeric App ID from GitHub App General settings
wrangler secret put GITHUB_APP_INSTALLATION_ID  # Numeric Installation ID on ANRGUSC/cLEANsheet
wrangler secret put GITHUB_APP_PRIVATE_KEY < path/to/cleansheet-verifier.private-key.pem
wrangler secret put GITHUB_OAUTH_CLIENT_ID      # From ANRGUSC GitHub App (or zero-scope OAuth App)
wrangler secret put GITHUB_OAUTH_CLIENT_SECRET  # Client Secret for 1-click "Sign in with GitHub"
wrangler secret put REVIEWER_PASSCODES          # Optional: comma-separated conference/journal passcodes
wrangler secret put VERIFY_CALLBACK_SECRET      # Already synced with GitHub Actions secret VERIFY_CALLBACK_SECRET
wrangler deploy
```

To enable 1-click **Sign in with GitHub** on your existing `ANRGUSC` GitHub App (or a dedicated OAuth App), set the **Callback URL** to:
`https://cleansheet-worker.<your-subdomain>.workers.dev/auth/github/callback`
(no repository scopes or user permissions are required—only read-only public profile identity).

*(Legacy fine-grained PAT fallbacks `GITHUB_DISPATCH_TOKEN` and `GITHUB_READONLY_TOKEN` remain supported if GitHub App secrets are omitted.)*

Set `VITE_WORKER_URL=https://cleansheet-worker.<your-subdomain>.workers.dev` in **GitHub Repository Settings → Secrets and variables → Actions → Variables** so GitHub Pages builds enable both v1 and v2 endpoints automatically.
