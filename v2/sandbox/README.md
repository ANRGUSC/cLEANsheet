# cLEANsheet v2 Clean-Room Sandbox (`v2/sandbox/`)

Ported from [`ANRGUSC/lean-engineering-study/sandbox/`](https://github.com/ANRGUSC/lean-engineering-study/tree/main/sandbox) for general-purpose offline Lean 4 kernel verification.

## Build and verification boundary

Untrusted Lean 4 repositories can execute arbitrary code during `lake build` (via `lakefile.lean`, `#eval`, `unsafe`, `@[implemented_by]`, or `native_decide`). The host orchestrates cache preparation, an offline build, and a fresh offline export verifier.

1. **Phase A — Trusted Host Cache Prep (Network Allowed, Zero Untrusted Repo Code Executed):**
   - Reads only `lean-toolchain` (strict regex `^leanprover/lean4:v4\.\d+\.\d+(?:-rc\d+)?$`) and `lake-manifest.json` (pure JSON parsed in Python; `lakefile.lean` is never executed).
   - Installs the exact pinned Lean 4 toolchain into `<cache>/elan`.
   - Materializes Mathlib `.olean` caches (`lake exe cache get`) on a synthetic minimal project and clones **all** additional pinned `rev` Git dependencies from `lake-manifest.json` with `git -c core.hooksPath=/dev/null` so multi-dependency projects succeed offline.
2. **Phase B — Isolated Ephemeral Container (`--network=none`, Unprivileged):**
   - Runs `docker run --rm` with:
     - `--network=none`
     - `--user=65534:65534`
     - `--cap-drop=ALL`
     - `--security-opt=no-new-privileges:true`
     - `--read-only`
     - `--tmpfs /work:rw,size=4g,mode=1777` and `--tmpfs /tmp:rw,size=2g,mode=1777`
     - `--cpus=2`, `--memory=8g`, `--pids-limit=256`
     - Read-only mounts: `/opt/elan:ro`, `/src/repo:ro`, `/src/packages:ro`
   - Copies `/src/repo` into ephemeral `/work/repo`, stages read-only `.olean` caches via symlinks (avoiding multi-GB copies into tmpfs), strips read-only symlink mirror warnings from logs, executes `lake build`, and runs `check_axioms.lean` (`Lean.collectAxioms`) across the discovered user theorems in the selected built modules.
   - **Strict Default-Target Check + Permissive Fallback (`verifierVersion 2.1.0`):** If bare `lake build` exits `0` without producing any `.olean` modules (missing `@[default_target]` in `lakefile.lean` or `defaultTargets` in `lakefile.toml`), the container strictly marks the default build as `fail_no_default_target` (withholding Verified Gold) and then runs a permissive fallback `lake build <declared_libs>` + `Lean.collectAxioms` audit so authors still get full compilation and theorem/axiom feedback alongside the exact `lakefile` fix.
   - **Kernel-Typed Default-Value / Totalization Audit (`v2.6.0`):** During the same `check_axioms.lean` pass, walks compiled `Lean.Expr` ASTs of user theorem statements (`ci.type` only, never proof bodies) and definitions (`ci.type` + `ci.value`) to detect Lean/Mathlib totalization traps (`HDiv.hDiv`, `Inv.inv`, `Matrix.inv`, `Ring.inverse`, `Nat` `HSub.hSub`/`Nat.sub`/`Nat.pred`, `Real.log`/`logb`/`sqrt`, `ENNReal.toReal`/`toNNReal`/`ofReal`, `sInf`/`sSup`/`iInf`/`iSup`, `Filter.limUnder`, `tsum`, Bochner/interval integrals, `MeasureTheory.condExp`, `deriv`/`fderiv`, `Function.invFun`, excluding nonzero numeral denominators) and emits an informational `totalizationHazards` review-triage block in `cleansheet-dynamic.v2.json`.
   - **Full Project `.olean` Root Discovery & Zero-Theorem Guard (`v2.6.1`):** Discovers all compiled `.olean` modules under `proj_dir/.lake/build/lib/` (supporting `lean_lib` targets with custom `roots := #[...]` outside the library name prefix) and enforces `checkedTheorems > 0` before marking `axioms.clean = true` or `Verified Gold` eligibility.
   - **Constructive vs. Classical Axiom Profiling & `noncomputable` Statement Audit (`v2.9.0`):** Emits an explicit `axiomProfile` label (`Constructive (0 axioms)` vs. `Standard Lean axioms (...)` vs. `Standard classical axioms (...)`) with per-theorem counts (`constructiveTheorems`, `classicalTheorems`, `standardNonClassicalTheorems`), and walks the local definition closure of exported theorem statements (`ci.type` only, never proof bodies) using `Lean.isNoncomputable` to emit an informational `noncomputableStatements` block in `cleansheet-dynamic.v2.json` without breaking cached `2.0.0`/`2.1.0` KV entries.

3. **Phase C — Offline proof exports.** The build can write only the two pre-created export files on the host. Each is limited to 64 MiB. After the build container exits, a fresh unprivileged container receives these files read-only, the exact toolchain and auditor scripts. It has a read-only root, no network, bounded scratch space, and no checkout, Lake project configuration or package cache. The orchestrator resolves the Docker image ID before starting either container. It retains the historical build-side axiom diagnostic and obtains stronger results from the verifier process.

### What a reviewer can check

- **Source construction.** A single build records the revision, toolchain, Linux platform/architecture, image ID and outcome. An optional experiment runs two additional builds from one frozen Git archive. For a source-identified variable such as `CLEANSHEET_INPUT_GATE`, use `--replay-env CLEANSHEET_INPUT_GATE` when unset and `1` are both supported. Each trial has a fresh build directory and identical resource limits. A build pass and a build failure produce the dynamic finding `dynamic_source_input_difference`. The static grade remains available independently. Clock, platform and scheduling differences are not experimentally replayed.
- **Proof replay.** `--theorem NAME` selects a declaration and may be repeated. By default the runner uses simple README table rows such as `` | Theorem 1 | `Example.bound` | `` or up to 32 names from the build's theorem sample. It probes the pinned checker for export support, indexes theorem records in the immutable NDJSON, records the SHA-256 and actual coverage, and runs the official kernel from an empty environment. Project-provided module names and the build-side axiom sample are provenance for selecting an export. Acceptance applies to the named declarations in that export. A malicious build can substitute a different statement under the same name.
- **Axiom policy.** The original `axioms` block uses build-side `Lean.collectAxioms`. The separate `verificationEvidence.axiomPolicy` runs the pinned Lake standard-axiom policy on the replay export. A theorem relying on an extra axiom can pass kernel replay and fail this policy.
- **Second checker.** `--nanoda` runs the bundled independent checker, with an auditor-generated configuration. The result carries the same targets and artifact digest. Legacy attestations carry their original build and axiom evidence. The shared cache distinguishes pinned revision, verifier release, default selection policy and comparator mode. Exact evidence keys also bind the artifact, target list, checker policy and image.
- **Statement comparison.** `--run-comparator` is best-effort: it reads the module names, theorem list and permitted standard axioms from the project's `comparator.json`, reports `unavailable` (preserving build and axiom results) if `comparator.json` is absent or the pinned toolchain lacks export-based comparison, and fails on any mismatch or forbidden axiom. Use `--require-comparator` in CI when a confirmed match is mandatory. An explicit reviewer theorem list must match the configuration. The verifier constructs its own configuration; repository `lake exe comparator` commands never execute and project checker commands never cross the boundary. Both exports include the 4.35 comparator primitives. Lake runs only on the supplied exports. Its inner build sandbox is disabled inside the outer offline Docker verifier, which cannot access the build tree. The default challenge is repository-selected and documents internal consistency at the audited revision. Supply a reviewer-approved NDJSON with `--challenge-export PATH` to bind comparison to an independent challenge digest and its exported dependency closure (works without a repository `comparator.json` when `--theorem` targets are supplied, and requires a confirmed match). Reviewers must establish the provenance of those bytes. Missing challenges have no static grade impact.
- **Dependency use.** The JSON separates manifest inventory, theorem-specific transitive assumptions and direct construction-time source uses. The Lean collector reports defining modules for sampled axioms. Project and dependency source attribution records path, line, package, revision and a source link when available. Origin is determined from the repository URL and pin. A fork named Mathlib remains third-party. The source scan is bounded to 128 packages, 2,048 directories, 512 Lean files, 256 KiB per file and 8 MiB total. It reports unavailable sources, truncation and unresolved locations. It can miss indirect tactic calls, unopened files and notation. The assumption list reports its sample size and cap.
- **Human correspondence.** The reading packet starts from each theorem's elaborated type, follows referenced types, actual instance arguments and transparent definition bodies, and deduplicates declarations. The kernel-expression rendering uses qualified constants, universe IDs and de Bruijn indices. Opaque bodies and omissions are labeled. A constant-`True` lambda body gets an informational observation. The reviewer determines correspondence with the paper. The packet expands at most 64 declarations with expression limits of depth 24 and 160 visits per declaration.

The export index accepts format 3.1.0, at most 500,000 lines and 1 MiB per line. Module discovery for replay is limited to 256 modules. The file-size limit also applies to files created during the export-enabled build. Individual checkers receive at most 90 seconds. An outer verifier budget bounds the whole sequence. Unavailable, rejected, incomplete and resource-limited checks are distinct. Standalone non-Lake source builds and tools without compatible exports retain the original evidence. Raw compiled modules are never loaded in the final verifier. The historical build diagnostic trusts the compiled module loader and the build process.

For the official command semantics and the introduction of export-based checking, see the [Lean validation guide](https://lean-lang.org/doc/reference/latest/ValidatingProofs/) and [Lean 4.35 release notes](https://lean-lang.org/doc/reference/latest/releases/v4.35.0/).

## Quick Usage

```bash
# Build local sandbox image (or pull ghcr.io/anrgusc/cleansheet-sandbox:v2)
docker build -t ghcr.io/anrgusc/cleansheet-sandbox:v2 v2/sandbox/

# Run clean-room verification on a local checkout
python3 v2/sandbox/run_cleanroom.py \
  --repo-dir /path/to/lean-repo \
  --owner example-lab --repo my-paper \
  --out cleansheet-dynamic.v2.json
```
