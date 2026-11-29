# cLEANsheet Stateless Cloudflare Worker

A tiny, zero-logging Cloudflare Worker supporting two v1 read-only endpoints (and later extended in v2 for the gated clean-room verifier):

- **`GET /arxiv/:id`**: Fetches `arxiv.org/e-print/:id` raw `.tex` first, strips multi-MB figures/PDFs inside the Worker so only tiny `.tex` payloads travel to the browser (preserving raw blueprint macros like `\inputleannode`/`\leanok`/`\uses`), falls back to `arxiv.org/html/:id` HTML5 when `e-print` is unavailable, and caches for 24 hours.
- **`GET /gh-tree/:owner/:repo/:ref`**: Read-only public repository metadata + recursive Git tree fallback (5-minute edge cache) used automatically when a visitor on shared campus/conference Wi-Fi NAT hits unauthenticated GitHub `403` rate limits.

## Deploy

```bash
cd cloudflare-worker
npx wrangler secret put GITHUB_READONLY_TOKEN   # Optional: zero-write fine-grained public-repo token
npx wrangler deploy
```

Then set `VITE_WORKER_URL=https://cleansheet-worker.<your-subdomain>.workers.dev` in **GitHub Repository Settings → Secrets and variables → Actions → Variables** so GitHub Pages builds enable the endpoints automatically.
