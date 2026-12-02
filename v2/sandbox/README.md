# cLEANsheet v2 Clean-Room Sandbox (`v2/sandbox/`)

Ported from [`ANRGUSC/lean-engineering-study/sandbox/`](https://github.com/ANRGUSC/lean-engineering-study/tree/main/sandbox) for general-purpose offline Lean 4 kernel verification.

## Two-Phase Security Boundary

Untrusted Lean 4 repositories can execute arbitrary code during `lake build` (via `lakefile.lean`, `#eval`, `unsafe`, `@[implemented_by]`, or `native_decide`). Therefore, verification is strictly split into two isolated phases:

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
   - Copies `/src/repo` into ephemeral `/work/repo`, stages read-only `.olean` caches via symlinks (avoiding multi-GB copies into tmpfs), strips read-only symlink mirror warnings from logs, executes `lake build`, and runs `check_axioms.lean` (`Lean.collectAxioms`) across 100% of built project theorems.
   - **Strict Default-Target Check + Permissive Fallback (`verifierVersion 2.1.0`):** If bare `lake build` exits `0` without producing any `.olean` modules (missing `@[default_target]` in `lakefile.lean` or `defaultTargets` in `lakefile.toml`), the container strictly marks the default build as `fail_no_default_target` (withholding Verified Gold) and then runs a permissive fallback `lake build <declared_libs>` + `Lean.collectAxioms` audit so authors still get full compilation and theorem/axiom feedback alongside the exact `lakefile` fix.
   - **Kernel-Typed Default-Value / Totalization Audit (`v2.6.0`):** During the same `check_axioms.lean` pass, walks compiled `Lean.Expr` ASTs of user theorem statements (`ci.type` only, never proof bodies) and definitions (`ci.type` + `ci.value`) to detect Lean/Mathlib totalization traps (`HDiv.hDiv`, `Inv.inv`, `Matrix.inv`, `Ring.inverse`, `Nat` `HSub.hSub`/`Nat.sub`/`Nat.pred`, `Real.log`/`logb`/`sqrt`, `ENNReal.toReal`/`toNNReal`/`ofReal`, `sInf`/`sSup`/`iInf`/`iSup`, `Filter.limUnder`, `tsum`, Bochner/interval integrals, `MeasureTheory.condExp`, `deriv`/`fderiv`, `Function.invFun`, excluding nonzero numeral denominators) and emits an informational `totalizationHazards` review-triage block in `cleansheet-dynamic.v2.json`.
   - **Full Project `.olean` Root Discovery & Zero-Theorem Guard (`v2.6.1`):** Discovers all compiled `.olean` modules under `proj_dir/.lake/build/lib/` (supporting `lean_lib` targets with custom `roots := #[...]` outside the library name prefix) and enforces `checkedTheorems > 0` before marking `axioms.clean = true` or `Verified Gold` eligibility.
   - **Constructive vs. Classical Axiom Profiling & `noncomputable` Statement Audit (`v2.9.0`):** Emits an explicit `axiomProfile` label (`Constructive (0 axioms)` vs. `Standard Lean axioms (...)` vs. `Standard classical axioms (...)`) with per-theorem counts (`constructiveTheorems`, `classicalTheorems`, `standardNonClassicalTheorems`), and walks the local definition closure of exported theorem statements (`ci.type` only, never proof bodies) using `Lean.isNoncomputable` to emit an informational `noncomputableStatements` block in `cleansheet-dynamic.v2.json` without breaking cached `2.0.0`/`2.1.0` KV entries.

## Quick Usage

```bash
# Build local sandbox image (or pull ghcr.io/anrgusc/cleansheet-sandbox:v2)
docker build -t ghcr.io/anrgusc/cleansheet-sandbox:v2 v2/sandbox/

# Run standalone two-phase clean-room verification on a local checkout
python3 v2/sandbox/run_cleanroom.py \
  --repo-dir /path/to/lean-repo \
  --owner example-lab --repo my-paper \
  --out cleansheet-dynamic.v2.json
```
