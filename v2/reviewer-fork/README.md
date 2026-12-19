# cLEANsheet Reviewer Fork Runner (`cleansheet-runner`)

A minimal public GitHub Actions wrapper that lets conference/journal reviewers and editors run **cLEANsheet v2 clean-room Lean 4 verification** on any public repository commit using their own free public GitHub Actions minutes (`$0` compute cost, zero changes required from the paper authors).

## When to Use This

- When the shared ANRG public runner pool reaches its daily cap (`30–50` builds/day or `3`/user/day).
- When a repository exceeds the `15,000` owned-LoC compact audit ceiling of the shared pool.
- When you want to run clean-room verification under your own GitHub account while still generating an unforgeable **GitHub OIDC + Sigstore build provenance attestation** (`job_workflow_ref: ANRGUSC/cLEANsheet/.github/workflows/verify.yml@v2`, `runner_environment: github-hosted`).

## One-Time Setup (10 Seconds)

1. Create a public repository named `cleansheet-runner` under your GitHub account (or fork `ANRGUSC/cleansheet-runner` when published) containing `.github/workflows/cleansheet-verify.yml` from this directory.
2. Ensure **GitHub Actions** are enabled on your public repository (**Settings → Actions → General**).

## Trigger a Verification

- **From the cLEANsheet Web UI:** Open the **Dynamic Clean-Room Verification (v2)** panel on any scorecard, choose **Reviewer Fork Runner**, enter `<your-username>/cleansheet-runner`, and dispatch directly (or copy the pre-filled inputs).
- **From GitHub UI:** Go to **Actions → cLEANsheet Reviewer Fork Verify → Run workflow** and enter `target_repo` (`owner/repo`), `commit_sha` (40-char SHA), and optional `subdir`.

Download `cleansheet-dynamic.v2.json` from the workflow artifact. Verify it with the [GitHub CLI procedure](../../docs/verification.md#verifying-a-fork-report). Uploading a file or loading Check Run metadata leaves the browser report self-reported.

Licensed under BSD-3-Clause (see root [LICENSE](../../LICENSE)).
