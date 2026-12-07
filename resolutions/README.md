# Resolution of singularities · cLEANsheet audit

**cLEANsheet Static Silver**. Across the full project, cLEANsheet detected zero uses of sorry, sorryAx, admit, custom axiom declarations, or compiler-trust shortcuts such as native_decide.

The release pins Lean and Mathlib and declares default build targets. cLEANsheet found no in-package axiom audit, automated build workflow, or other qualifying Gold evidence. It counted 217,880 theorem and lemma declarations by scanning source text. Independent kernel compilation and transitive axiom checking were outside the completed run.

**Coverage** · 38,409 Lean files, 4,097,757 nonblank lines, 217,880 theorem or lemma declarations, and 49,950 definitions or type declarations.

**Kernel verification did not run.** Paper-owned LoC (4,097,757) exceeds the 15,000 LoC runner pool ceiling.

[Lessons and proposed enhancements](LESSONS.md) · [Raw scorecard](cleansheet.json) · [Extracted source](Resolution/) · [Original downloads](downloads/) · [Offline HTML edition](index.html)

## Category findings

### Soundness & TCB Hygiene · Warn

- **Warn** · No author-supplied `#print axioms` / `Lean.collectAxioms` audit script or CI axiom/kernel check detected.

<details><summary>Category metrics</summary>

| Metric | Value |
| --- | --- |
| `sorryCount` | 0 |
| `p4ChallengeStubCount` | 0 |
| `sorryAxCount` | 0 |
| `admitCount` | 0 |
| `customAxiomCount` | 0 |
| `nativeDecideCount` | 0 |
| `printAxiomsCount` | 0 |
| `hasAuditEvidence` | False |
| `scopedCheckerAvailable` | False |

</details>

### Metaprogramming & Spec Integrity · Pass

- **Info** · Detected 33 benign `local`/`scoped` notation/fixity declaration(s) (informational; does not block Gold). [Foliation/CodimOne/ClosedForms/AdjointJordanDecomposition.lean · line 32](Resolution/Foliation/CodimOne/ClosedForms/AdjointJordanDecomposition.lean#L32)

<details><summary>Category metrics</summary>

| Metric | Value |
| --- | --- |
| `unsafeCount` | 0 |
| `evalCount` | 0 |
| `highRiskMetaprogCount` | 0 |
| `benignNotationCount` | 33 |
| `hasPinnedSpecPair` | False |
| `hasComparatorConfig` | False |

</details>

### Build Reproducibility & Packaging · Warn

- **Warn** · No GitHub Actions / GitLab CI workflow running `lake build` detected.

<details><summary>Category metrics</summary>

| Metric | Value |
| --- | --- |
| `hasLeanToolchain` | True |
| `leanToolchain` | leanprover/lean4:v4.33.1 |
| `hasLakefile` | True |
| `hasDefaultTarget` | True |
| `hasLakeManifest` | True |
| `lakeManifestWaivedZeroDep` | False |
| `thirdPartyDepCount` | 0 |
| `escapingRelativeDepCount` | 0 |
| `hasCiBuild` | False |
| `ciSignalCount` | 0 |

</details>

### Semantic Grounding & Authoring Paradigm · Warn

- **Info** · Candidate witness declaration: exists_mvPolynomial_aeval_eq_of_mem_adjoin. Check whether its conclusion supplies the hypotheses of the claimed result together. [Desingularization/AlgebraicIndependence/AdjoinAlgebraicIndependent.lean · line 11](Resolution/Desingularization/AlgebraicIndependence/AdjoinAlgebraicIndependent.lean#L11)
- **Warn** · Repository appears formalized independently of a machine-linked spec or blueprint (Paper: Paradigm P1). To help reviewers check that Lean statements match the paper, consider a Lean blueprint linking LaTeX to declarations (P3) or separating fixed theorem statements in a Spec/Challenge file from proofs (P4).
- **Info** · Detected 33792 Lean default-value / totalization operation(s) in statement headers & definitions (review triage — informational): `ENNReal.toReal`/`toNNReal`/`ofReal` (502; ⊤.toReal = 0), `Filter.limUnder` (36; arbitrary default when limit does not exist), `Function.invFun` (9; arbitrary default outside range), `sInf`/`sSup`/`iInf`/`iSup` (1882; sInf ∅ = 0 in ℝ/ℕ), `tsum` (`∑'`) (375; 0 when not summable), `deriv`/`fderiv` (1; 0 when not differentiable), +4 more. Verify hypotheses guard denominators, domains, finiteness, and integrability. [Desingularization/LogResolution/ExistenceOfResolution/FunctorialResolution/MovesOverBase/ChartConditions.lean · line 125](Resolution/Desingularization/LogResolution/ExistenceOfResolution/FunctorialResolution/MovesOverBase/ChartConditions.lean#L125)

  ```lean
  (Real.toNNReal (_root_.Desingularization.LogResolution.ExistenceOfResolution.TorsorDescent.untiltIdealNorm (_root_.Desingularization.LogResolution.ExistenceOfR…
  ```


<details><summary>Category metrics</summary>

| Metric | Value |
| --- | --- |
| `mathlibImportFiles` | 3,454 |
| `operationalCoreModel` | False |
| `theoremCount` | 217,880 |
| `defCount` | 49,950 |
| `nonVacuityWitnessCount` | 45 |
| `totalizationHazardCount` | 33,792 |
| `authoringParadigm` | P1 |

</details>

### Scale, Modularity & Proof Bloat · Warn

- **Warn** · Paper-owned codebase (4,097,757 LoC) exceeds 20,000 LoC, which makes independent human inspection difficult — consider separating a concise summary of main statements from lengthy proof scripts (Paper: Mode #10).
- **Warn** · Monolithic Lean module detected: `LargeCharacteristic/Mixed/LogStage/PhaseOneStep.lean` (5,582 LoC > 3,000 LoC). [LargeCharacteristic/Mixed/LogStage/PhaseOneStep.lean](Resolution/LargeCharacteristic/Mixed/LogStage/PhaseOneStep.lean)

<details><summary>Category metrics</summary>

| Metric | Value |
| --- | --- |
| `ownedLeanFiles` | 38,409 |
| `ownedLoc` | 4,097,757 |
| `ownedCodeLoc` | 4,097,757 |
| `excludedLoc` | 0 |
| `largestFileLoc` | 5,582 |
| `avgLocPerTheorem` | 18.8 |
| `hasCompactSpecModule` | True |

</details>

### Provenance, Scope & Manuscript Alignment · Warn

- **Warn** · No `README` file found in scope or repository root.
- **Warn** · No `LICENSE` file or recognized repository license detected.
- **Warn** · No AI-assistance / authoring provenance disclosure detected in README, companion docs, or manuscript.

<details><summary>Category metrics</summary>

| Metric | Value |
| --- | --- |
| `hasReadme` | False |
| `companionDocCount` | 0 |
| `hasCorrespondenceTable` | False |
| `hasScopeNote` | False |
| `hasLicense` | False |
| `hasAiDisclosure` | False |
| `reportedAuthoringMethod` | — |
| `latexTheoremEnvs` | — |

</details>

## Suggested changes

These are the suggestions and example templates emitted by cLEANsheet. The [lessons log](LESSONS.md) discusses how the generated axiom script selected its targets.

### P1 · Add an `Audit.lean` transitive axiom verification script

Verify that every main theorem depends only on standard Lean axioms (`propext`, `Classical.choice`, `Quot.sound`). Either route can supply the missing Gold evidence.


```lean
import Desingularization

-- Verify transitive axioms for all main paper theorems:
#print axioms exists_mvPolynomial_aeval_eq_of_mem_adjoin
#print axioms forall_eq_zero_of_mem_algebraAdjoin_of_algebraicIndependent
#print axioms exists_eq_div_of_mem_adjoin
#print axioms forall_eq_zero_of_mem_fieldAdjoin_of_algebraicIndependent
#print axioms intermediateField_fg_of_essFiniteType
```

### P1 · Add automated GitHub Actions CI running `lake build`

Run `lake build` (and your axiom audit) automatically on every push so reviewers can inspect reproducible build history. Either route can supply the missing Gold evidence.


```yaml
name: Lean CI

on:
  push:
  pull_request:

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: leanprover/lean-action@v1
        with:
          use-github-cache: true
```

### P2 · Isolate human-readable theorem statements in `Spec.lean` (<250 lines)

Separate concise theorem statements from large tactic proof files and distill redundant helper lemmas (Survey Mode #10).

### P2 · Add an AI-use & provenance disclosure note

Document any AI tools/models used during formalization and the scope of human theorem-statement auditing.

## Files and provenance

The five PDFs were downloaded directly from IAS. IAS returned HTTP 403 for the eight archives. Each archive was retrieved from a pinned public mirror and matched its published SHA-256 digest, byte count and member count. The five companion PDFs are LLM-generated expositions, as described in the [IAS announcement](https://www.math.ias.edu/~bhatt/resolutions/index.html). The original sources are attributed there to an anonymous sender. The files under `Resolution/` and the original downloads retain their source provenance. No additional license is asserted for that material.

[Archive mirror at the import commit](https://github.com/CBirkbeck/resolutionOfSingularities/tree/f9d0f3ea45aac15c4ff1b89bf742a005a3d52b92/imports) · [Archive checksums](downloads/source-archives.json) · [File inventory and PDF checksums](inventory.json)

| Archive | Members | Bytes |
| --- | ---: | ---: |
| [Resolution_part1of8.tar.gz](downloads/Resolution_part1of8.tar.gz) | 4,329 | 6,735,067 |
| [Resolution_part2of8.tar.gz](downloads/Resolution_part2of8.tar.gz) | 4,151 | 6,924,159 |
| [Resolution_part3of8.tar.gz](downloads/Resolution_part3of8.tar.gz) | 4,806 | 7,150,756 |
| [Resolution_part4of8.tar.gz](downloads/Resolution_part4of8.tar.gz) | 5,695 | 7,657,884 |
| [Resolution_part5of8.tar.gz](downloads/Resolution_part5of8.tar.gz) | 4,721 | 6,920,376 |
| [Resolution_part6of8.tar.gz](downloads/Resolution_part6of8.tar.gz) | 5,885 | 7,927,690 |
| [Resolution_part7of8.tar.gz](downloads/Resolution_part7of8.tar.gz) | 5,433 | 8,630,586 |
| [Resolution_part8of8.tar.gz](downloads/Resolution_part8of8.tar.gz) | 3,392 | 8,286,435 |

| Companion PDF | Pages |
| --- | ---: |
| [overview.pdf](downloads/overview.pdf) | 105 |
| [res-F-finite.pdf](downloads/res-F-finite.pdf) | 116 |
| [res-local-uniformization.pdf](downloads/res-local-uniformization.pdf) | 52 |
| [res-quasi-excellent.pdf](downloads/res-quasi-excellent.pdf) | 36 |
| [res-varieties.pdf](downloads/res-varieties.pdf) | 158 |

## Audit settings

cLEANsheet 2.11.0 at [2c19cd45](https://github.com/ANRGUSC/cLEANsheet/tree/2c19cd4591876f014e03d9b95991976de56ff287), rubric 1.1.0. The per-file input limit was raised from 1,500,000 bytes to 1,514,696 bytes to include `LogChartProperties.lean`. All scanner and grading rules came from the pinned revision. An independent count from the archives matched the scorecard’s file and nonblank-line counts.
