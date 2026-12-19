# Verification and deployment

## Selecting the target

A scorecard links to an immutable GitHub commit. Re-scan keeps it pinned. Switching to the default branch resolves a new commit. Two distinct tips alone establish no ordering. For a monorepo, check the path beside the build button. An empty requested path selects the repository root. The report also records the effective package selected by the CLI.

The OAuth Worker returns an attempt ID from signed state. A 10-minute, single-use record lets the initiating page or a detached popup restore missing target fields. Conflicts require a new scan. The 24-hour `cs1` token grants access to the public verifier and is readable by same-origin scripts, including other apps under the same Pages origin. Use a dedicated origin where possible. Sign-out removes local copies across open tabs. The stateless token expires on the server. With shared storage blocked, only tab storage is available. If both stores are blocked, a redirect can require a fresh scan. GitHub credentials stay out of persisted sessions.

Private GitHub scans bypass the persistent tree and file cache. The UI clears the current query and offers no private permalink. An explicit report download can still contain private names and snippets. Previously saved browser history and exported reports are outside this cleanup.

## Interpreting a scorecard

- Static Gold requires a complete scan. A truncated tree is walked within a bounded request budget or marked incomplete. The shared Worker and monitor hold incomplete trees. CI evidence describes configured steps in the selected package. It cannot prove that a particular job ran successfully. Use a full pin such as `leanprover/lean4:v4.34.1`.
- The verifier reports the requested package, effective build path, static estimate, compiled theorem count, axiom checks and export replay separately. Up to 512 names per list are shown for source and module comparison. Generated or private names can differ. Sampled export replay covers at most 32 selected declarations. Read the target list before generalizing a result.
- Use `--require-export-replay` with the CLI for strict replay. For the Worker pass `requireExportReplay: true` on dispatch and `requireExportReplay=1` when polling. The same immutable report is evaluated against that policy on each read. Missing coverage, unsupported tooling and inconclusive replay cannot satisfy it. In ordinary mode an explicit rejection blocks promotion. Accepted legacy builds may still appear with their verifier version and unavailable replay evidence.
- The browser trusts the configured Worker for runner identity. A signature label means the signing workflow ran `gh attestation verify` on the exact artifact, constrained the signer and hosted runner, then sent the SHA-256 and bytes through its authenticated callback. The Worker recomputes the hash. The browser does not validate the certificate chain independently. Older cached runs have a distinct Worker trust label.

## Verifying a fork report

Use the repository that executed the workflow and the full verifier commit reviewed by the operator. Compare the signed JSON target with the intended repository, commit and package. Verify the build verdict and replay selection separately.

```sh
gh attestation verify cleansheet-dynamic.v2.json \
  --repo "$RUN_REPOSITORY" \
  --signer-workflow ANRGUSC/cLEANsheet/.github/workflows/verify.yml \
  --signer-digest "$VERIFIER_COMMIT" --deny-self-hosted-runners
```

See the [GitHub CLI verification flags](https://cli.github.com/manual/gh_attestation_verify). Keep a copy of the artifact before the one-day workflow retention period ends.

## Operator rollout

1. Apply `monitor-worker/migrations/0005_outreach_claims.sql` through the existing D1 migration process before enabling the new monitor. Keep automated outreach disabled during the update. The reservation holds every recipient, paper and repository in one statement. Check the provider and reconcile any `reserved`, `unconfirmed` or `record_error` row before considering another delivery. An accepted message with a database error needs record repair only. Back up claims on rollback.
2. Deploy the verification Worker with the `DISPATCH_POOL` SQLite Durable Object migration in `cloudflare-worker/wrangler.toml`, the existing KV namespace, OAuth credentials and callback secret. Deploy the Worker before the new UI. The old Worker lacks attempt IDs and the current signed-report callback format. Schedule the counter transition at a UTC day boundary because the new ledger starts empty. Ambiguous dispatch failures retain the 20-minute lease. Confirmed runner failures release the lease while retaining usage.
3. Release the workflow and matching tooling together. A run resolves the executing workflow SHA from GitHub OIDC and selects its SHA-tagged image or builds that checkout. Both phases use the inspected image ID. The report identity includes the image, revision, platform, policy, inputs and artifact. Lookup keys partition verifier, rubric and comparator profiles. Ensure reusable callers select the reviewed release revision. Prior tags retain their original behavior.
4. Test with a staging repository, an unsigned upload and a controlled delivery sink before enabling production outreach. Pages deployment depends on the two-toolchain container suite. The public PR checks use mocks for network calls and email.

## Local verification

Run `npm ci --ignore-scripts`, `npm run check` and `npm run test:e2e` with Chromium installed.

Run `bash test/run_cleanroom_exports.sh` from the repository root for the same checks as [the offline CI job](../.github/workflows/offline-verifier.yml). Use Bash, Git, Python 3 and a running Docker engine configured for Linux containers. It builds `cleansheet-ci:local` and installs Lean 4.14.0 and 4.35.0 in the reusable `cleansheet-ci-toolchains` volume. Initial setup needs network access. The builds and proof checks run offline as UID 65534. A Docker error or skipped test fails this command.

To reuse an existing Linux toolchain store for the Docker architecture, set `CLEANSHEET_TEST_ELAN` to its absolute path or volume name. The tests mount it read-only. On Docker Desktop, ensure the checkout and temporary directory are shared with Docker. If `docker info` fails, check the active context and restart the engine before retrying.

For the four policy and attribution checks alone, run `python3 test/cleanroom_exports.py -v PolicyAndAttribution`. This command needs no Docker engine.
