# Static grading on the Formal Papers release

At the 42 pinned period revisions, 26,478 directories contain a `formalization.yaml`, a Lake configuration, and `lean-toolchain` as siblings. Twenty-three repositories contain packages. The index and PaperLib are outside the population. The earlier count of 26,849 is 371 higher. The earlier inventory was unavailable for a path-by-path reconciliation. [Release index](https://github.com/google-deepmind/formal-papers/tree/642cfe616ff9cac7357068d0bb3f4043ef4a7be6) · [Period commits and stratum sizes](periods.csv)

## Actual paired runs

| Stage 1 outcome | Production baseline | Revised rubric |
| --- | ---: | ---: |
| Static Gold | 0 | 2,645 |
| Static Silver | 2,648 | 3 |
| Static Bronze | 0 | 0 |

Every promotion was Silver to Gold. The remaining three papers reported additional assumptions. An independent stratified draw produced the 2,648 observations. Three deliberately selected supplemental papers have weight zero. The data include both actual grades, warning and information IDs, declared axioms, scan completeness, baseline timing, size, subject and pinned source links for every package. The baseline took 694 seconds of sequential local audit time, with a median of 197 ms, p95 of 685 ms and maximum of 5.81 s. Period acquisition took 223 seconds with five workers. Elapsed time through baseline completion was 35.4 minutes. [Paired results, gzipped CSV](package-results.csv.gz) · [Baseline auditor](https://github.com/ANRGUSC/cLEANsheet/tree/e1c6dc4f19e54d269286eb2c87259a4ad25cc102)

All 2,509 baseline missing-AI-disclosure warnings disappeared. All 2,509 packages explicitly declared autonomous formalization, including 69 without a model name. All 2,648 missing-build-CI warnings remain visible. Missing CI can coexist with Static Gold. Reviewer inspection found substantive evidence in four of four selected flagged correspondence cases and demonstrable misses in two of four flagged witness cases. The other two witness judgments were inconclusive. These reviewed cases do not establish an overall accuracy rate.

The CSV was generated with [auditor revision 132ea88](https://github.com/ANRGUSC/cLEANsheet/commit/132ea8845518a67247248498495fac0f93f88903). Repeating all 2,648 sample scans and three supplemental scans with the [README attribution fix at 589ef4d](https://github.com/ANRGUSC/cLEANsheet/commit/589ef4daa8a763251314b85f555124019b1eb14f) reproduced the compressed CSV byte for byte. All 2,651 scans completed. Compared with the earlier PR artifact at `9393376`, 294 sampled packages changed finding IDs and all sampled grades stayed the same. The branch linked a paper item to an owned declaration in 1,904 packages. Another 437 had tables with code or file references that the scanner could not resolve. A further 307 had no detected correspondence table or mapping. It surfaced candidate witnesses in 2,385 packages. These counts measure discoverability. The per-package CSV preserves finding IDs from both runs so readers can inspect added and removed warnings.

## The trust decision

The new Gold route requires a direct dependency at the reviewed checker revision, a nonempty downstream target covering all owned Lean modules, a complete scan and an explicit package axiom report. The available command is `lake exe axioms --root Papers`. Its default targets PaperLib. Its policy allows tagged megatheorems. Stage 1 records the command as available and labels the axiom list as author-reported. CI, local scripts and the established other Gold routes remain alternatives. [Checker implementation and policy](https://github.com/google-deepmind/formal-papers/blob/73c76b4ba5589d4214cc55baeacc7d3984d29c86/scripts/Axioms.lean)

| Sample paper | Additional assumption reported by the authors | Reviewed source |
| --- | --- | --- |
| 2410.02393 | `Subgroup.isSolvable_of_forall_mem_isConj_mul` | [Preliminaries, line 119](https://github.com/google-deepmind/formal-papers-2024/blob/61ed363f081fb42dc9522c8d155cd0b524d95828/arxiv/2410.02393/Papers/arxiv_2410_02393/Preliminaries.lean#L119) |
| 2305.12803 | `SimpleGraph.IsBipartite.exists_isMatching_isVertexCover` | [Intro, line 218](https://github.com/google-deepmind/formal-papers-2023/blob/817f46184552b72ec77ee6943dfce191d9fe96c6/arxiv/2305.12803/Papers/arxiv_2305_12803/Intro.lean#L218) |
| 2302.02505 | `PaperLib.MultidimYoungDiagram.koutschanKauersZeilberger_qTSPP` | [Enumerations, line 487](https://github.com/google-deepmind/formal-papers-2023/blob/817f46184552b72ec77ee6943dfce191d9fe96c6/arxiv/2302.02505/Papers/arxiv_2302_02505/Enumerations.lean#L487) |

The supplemental Catalan paper stays Silver. Its appendix calls `Nat.mihailescu_catalan` in the proof of `kappaTransition_not_int`. The authors distinguish that appendix from their main finite-*n* result. The original independent kernel replay covered six named exports in three other papers. The paired grades and the redaction experiment below measure Stage 1 static evidence. [Appendix call](https://github.com/google-deepmind/formal-papers-2026/blob/18792c65c1a00793f457747d168fb4eef3dd5513/arxiv/2608.06810/Papers/arxiv_2608_06810/Asymptotics.lean#L1379) · [Upstream megatheorem](https://github.com/google-deepmind/formal-papers/blob/73c76b4ba5589d4214cc55baeacc7d3984d29c86/PaperLib/NumberTheory/ExponentialEquation/Catalan.lean#L65)

Review changed two rules. First, a checker is evidence of auditability, while a reported or referenced extra assumption caps the package even when CI also qualifies. Existing Bronze blockers take precedence. Second, the documentation scanner reports where a paper item and a declaration appear together. File-only references and witness-shaped statements remain questions for reviewers. The study did not identify a consequential failure that justified introducing Tree-sitter.

## Pre-merge checks on the pinned packages

**Redaction.** For each paper below, we first scanned the unchanged package. We then deleted exactly its nonstandard entry from `formalization.yaml`'s `status.axioms` list in memory, kept the three standard entries and all Lean files unchanged, and ran the same auditor again. The CSV records the unchanged packages only.

| Paper | Original manifest at 589ef4d | Edited manifest at fadf84d | Edited manifest at 589ef4d | Source reference at 589ef4d |
| --- | --- | --- | --- | --- |
| 2410.02393 | Silver | Gold | Silver | `Preliminaries.lean:119` (dot notation) |
| 2305.12803 | Silver | Gold | Silver | `Intro.lean:218` (dot notation) |
| 2302.02505 | Silver | Gold | Silver | `Enumerations.lean:487` (short name) |
| 2608.06810 (supplemental) | Silver | Silver | Silver | `Asymptotics.lean:1379` (qualified name) |

All four edited runs produced an `imported_assumption_reference` at the manually reviewed line and identified the name missing from the edited manifest. The published manifests disclose all four assumptions. On short names, the warning describes a possible match under a direct import. Determining transitive use for a particular theorem requires elaboration or a kernel axiom report. [Previous auditor](https://github.com/ANRGUSC/cLEANsheet/commit/fadf84d87efd77233329b9e7e0535ac7cc6e5490)

**Staged README ownership.** We isolated the root README on the real `arxiv/2410.02393` snapshot by blanking the package documentation in memory. We checked README presence, scope, AI disclosure, axiom disclosure and paper-to-declaration mapping directly, so the package's YAML disclosure could not mask a README error. Repeating each variant with another package's paths visible gave the same results as staging the selected paper alone.

- The original period README and a control naming only another paper supplied none of the five signals. Starting the relevant section with `For arxiv/2410.02393:`, `For arxiv/2410.02393.` or `For all packages in this repository.` supplied all five when the section contained a scope note, disclosures and a row mapping Theorem 2.1 to `theorem_2_1_a`. At `132ea88` the period after the selected paper ID caused all five signals to be missed.
- In a mixed README, `All packages use Lean.` counted as README presence for the selected paper. The selected paper received no credit for the sibling-specific scope note, disclosures and mapping under `For arxiv/2407.10682 only:`. At `132ea88` the opening sentence caused the selected paper to inherit those sibling claims. These were controlled edits. None of the 23 original period-root READMEs named the selected paper or matched the scanner's all-packages wording.

## Reproduce a result

1. Use the pinned commits in `periods.csv`. Enumerate package paths with the three sibling markers above. Within each populated period sort paths by SHA-256 of UTF-8 `seed + NUL + period + NUL + path`, ascending. The seed is `cleansheet-formal-papers-2026-12-05-stratified-v1`. Take the first `drawn` paths per period. Counts use proportional largest-remainder allocation with at least one draw per populated period. The design weight is population divided by draw size.
2. Check out a period at its recorded commit. For the closest timing comparison, stage one complete selected package at its original path plus every blob outside the period's sibling packages. The original study checked each staged blob against its Git object hash, then passed the package subdirectory to the local Stage 1 auditor. It reused pinned source and warm filesystem caches. The branch replay used the same staged files with six independent Node processes.
3. Build the CLI in each auditor checkout using `npm ci` and `npm run build:cli`. For the supplemental Catalan case, run the command below with `PERIOD_DIR` replaced by its staged repository directory. Use separate output paths for the two reports. For another package, substitute its period, subdirectory and SHA from the CSV.

```sh
node dist-cli/cleansheet-cli.mjs static PERIOD_DIR --owner google-deepmind --repo formal-papers-2026 --commit-sha 18792c65c1a00793f457747d168fb4eef3dd5513 --subdir arxiv/2608.06810 --out catalan.json
```

Three comparison scopes also kept Static Gold: the Markov atlas's `lean` package and both `lean-proofs` and `lean-proofs/solver-audit` in Restless Matchings. Each retained its build CI and local axiom-script evidence. [Markov atlas](https://github.com/ANRGUSC/markov-block-hierarchy-proof-atlas/tree/f162acfd8e175c22ad435a697267621449e5f1b4/lean) · [Restless Matchings](https://github.com/ANRGUSC/restless-matchings/tree/6815067635ed70781358134b8d37e33f74ae63cd/lean-proofs)
