# cLEANsheet v2 Clean-Room CLI (`v2/cli/`)

Reuses `src/core/` static analysis directly alongside the `v2/sandbox/` two-phase offline Docker clean-room verifier to produce combined static + dynamic `cleansheet-dynamic.v2.json` reports locally or inside GitHub Actions.

## Reading local results

The JSON scorecard records how many owned Lean files were discovered and scanned. An incomplete run lists skipped paths and reasons and marks the static tier in the detailed report as provisional, while exported Shields badges display an amber **`Incomplete scan`** status. An empty file counts as scanned when its contents were read.

By default, the local CLI reads up to **1,500,000 bytes** per file. To audit larger source files without patching the CLI, pass `--max-read-bytes <bytes>` (bounded between `1` and `16,000,000` bytes). The effective limit is recorded in `report.target.maxReadBytes` and included in `report.target.auditInputSha256`.

The CLI records a full SHA-256 in `report.target.auditInputSha256`. It fingerprints the local audit inputs: sorted file inventory, decoded audit inputs (including the toolchain, Lake files, and documentation), unread file sizes, selected scope, requested theorem names, and effective per-file read limit. Changing `--theorem` selection or `--max-read-bytes` can therefore change `auditInputSha256` on the same Git revision. Compare this field across local runs alongside tool and rubric versions (`commitSha` still identifies the Git revision when one is available). Browser `.zip` uploads omit `auditInputSha256` for now.

To generate a script for particular results, run `node dist-cli/cleansheet-cli.mjs static ./my-project --theorem Paper.main --out audit.json`. Repeat `--theorem` for additional declarations. `report.requestedAxiomAudit` contains the full generated Lean source (even if the package already supplies its own audit), `report.requestedAxiomAuditTargets` lists resolved vs. unresolved targets, and Markdown exports briefly summarize which requested targets resolved or could not be resolved. Review the imports and run the script with the project's pinned Lean toolchain. Ambiguous names or source roots receive an explanatory comment. Without explicit `--theorem` selections, remediation generates checks for every distinct theorem mapped in the README correspondence table (in table order, flagging any unresolved theorem entries); when neither explicit selections nor README theorem mappings are present, it offers up to five samples labeled with the selected and eligible counts.

## Optional semantic evidence

Run `node dist-cli/cleansheet-cli.mjs static ./my-project --semantic-evidence ./claims.json` to compare reported claim names with the scanned declarations. The separate `semanticEvidence` field includes producer reports and local lookup results. [Example, trust limits and JSON format](../../docs/semantic-evidence.md).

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
