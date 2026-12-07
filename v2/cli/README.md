# cLEANsheet v2 Clean-Room CLI (`v2/cli/`)

Reuses `src/core/` static analysis directly alongside the `v2/sandbox/` two-phase offline Docker clean-room verifier to produce combined static + dynamic `cleansheet-dynamic.v2.json` reports locally or inside GitHub Actions.

## Reading local results

The JSON scorecard records how many owned Lean files were discovered and scanned. An incomplete run lists skipped paths and reasons. Its displayed static tier and exported badges are provisional. An empty file counts as scanned when its contents were read.

The CLI records a full SHA-256 in `report.target.auditInputSha256`. It covers the sorted file inventory, decoded audit inputs (including the toolchain, Lake files, and documentation), unread file sizes, selected scope, requested theorem names, and read limit. Compare this field across local runs. `commitSha` still identifies the Git revision when one is available. Compare tool and rubric versions alongside the digest.

To generate a script for particular results, run `node dist-cli/cleansheet-cli.mjs static ./my-project --theorem Paper.main --out audit.json`. Repeat `--theorem` for additional declarations. `report.requestedAxiomAudit` contains the generated Lean source even if the package already supplies its own audit. Review the imports and run the script with the project's pinned Lean toolchain. Ambiguous names or source roots receive an explanatory comment. Without a selection, remediation prefers a documented paper-to-Lean correspondence, then offers explicitly labeled samples.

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
