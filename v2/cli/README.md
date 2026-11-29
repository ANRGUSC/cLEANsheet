# cLEANsheet v2 Clean-Room CLI (`v2/cli/`)

Reuses `src/core/` static analysis directly alongside the `v2/sandbox/` two-phase offline Docker clean-room verifier to produce combined static + dynamic `cleansheet-dynamic.v2.json` reports locally or inside GitHub Actions.

## Quickstart

```bash
# Build the standalone Node CLI bundle (zero external runtime dependencies)
npm run build:cli

# 1. Run static hygiene audit + v2 pre-gate check locally
node dist-cli/cleansheet-cli.mjs static /path/to/lean-repo

# 2. Run full offline clean-room verification (Phase A cache prep -> Phase B --network=none)
node dist-cli/cleansheet-cli.mjs verify /path/to/lean-repo \
  --owner example-lab --repo my-paper \
  --out cleansheet-dynamic.v2.json \
  --static-out cleansheet-report.v1.json \
  --badge-out cleansheet-badge.json
```

If you upload a locally generated `cleansheet-dynamic.v2.json` onto the cLEANsheet web UI, the scorecard displays the build and axiom results side-by-side and honestly labels them **`Self-Reported Dynamic Result`** (reserving **`cLEANsheet Verified Gold`** strictly for runs backed by GitHub OIDC + Sigstore build provenance on `github-hosted` runners).
