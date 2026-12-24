# What do cLEANsheet's static signals tell us about the release audit?

Every one of the 30 audit entries in Statements.lean and all 32 mapped comparison statements triggered a sorry warning. The [project README](https://github.com/formal-math-library/quantum-topology/blob/4934c65b02a1a91fbdcd7ddc4a69bfd1e335ccbf/README.md) explains that statements intentionally end in sorry. Review proof counterparts separately. These hits say little about whether a statement captures its source.

| Group | Mapped | sorry | Totalization warning | Both | Either | Neither |
|---|---:|---:|---:|---:|---:|---:|
| Major, stated openly | 4 | 2 | 1 | 1 | 2 | 2 |
| Minor | 94 | 14 | 12 | 2 | 24 | 70 |
| From the literature | 34 | 14 | 6 | 5 | 15 | 19 |
| All known-faults entries | 132 | 30 | 19 | 8 | 41 | 91 |
| Earlier no-fault controls in same files | 11 | 1 | 1 | 0 | 2 | 9 |
| Earlier no-fault controls in other files | 95 | 31 | 8 | 6 | 33 | 62 |
| All mapped comparisons | 106 | 32 | 9 | 6 | 35 | 71 |

Among entries outside Statements.lean, 11/102 release entries and 3/74 controls drew a warning. Only totalization warnings occurred there. A warning marks syntax worth inspecting. Whether a denominator is nonzero, an inverse is defined, or a source hypothesis was omitted requires further review.

## Four major cases

- In Canon/DefectTQFT/RTDefect/Statements.lean the scanner marked divisions at lines 51, 52 and twice at 58, plus sorry at 80. The audit discusses missing constraints on lines, points and walls. These are distinct questions.
- Canon/FieldTheoryResults/BVBFV/Statements.lean had only sorry at 212 in the named theorem.
- Canon/HigherCat/DualizableObject.lean had no signal in IsAdjunctionCellOf or IsAdjointPairOf. The auditors questioned freedom to move endpoints. Testing that concern requires examining the binders and comparing with the cited definition.

## Data and verification

[Declaration-level results](results.csv) include all 239 rows and retain the unmatched control. The grade field holds the audit grade for release rows or declaration kind for controls. Each hit records the check name and its source line. The interval ends at the inclusive line in the through column. The script checks all five nonaggregate groups against [the original counts](summary.csv) before writing the CSV.

The [GitHub Actions rerun](https://github.com/ANRGUSC/cLEANsheet/actions/runs/51512736892) used Node 24.24.0 and the sparse instructions below. The Git blob ID of the saved table matched the runner's output. Verify a regenerated CSV with `sha256sum results.csv`. The expected digest is `db7cd0431da48667cfd7ba0d907db4fa10fa20f31165063da613b929beacbbfb`.

## Reproduce

Use clean working trees of [cLEANsheet 2.11.0](https://github.com/ANRGUSC/cLEANsheet/tree/803e3e8a6c46851a95d466357c56e98da88a0706) and [quantum-topology](https://github.com/formal-math-library/quantum-topology/tree/4934c65b02a1a91fbdcd7ddc4a69bfd1e335ccbf). Check these revisions with git rev-parse HEAD. From this directory run the following using Python 3 and Node 24.24.0.

```sh
python3 run.py /path/to/cLEANsheet /path/to/quantum-topology
```

To fetch only the two tables and 205 source files in a new directory, start from the experiment directory in this branch. Use a recent Git client with partial clone support.

```sh
set -eu
q=$(mktemp -d)
git init -q "$q"
git -C "$q" remote add origin https://github.com/formal-math-library/quantum-topology.git
git -C "$q" config remote.origin.promisor true
git -C "$q" config remote.origin.partialclonefilter blob:none
git -C "$q" fetch --filter=blob:none --depth=1 origin 4934c65b02a1a91fbdcd7ddc4a69bfd1e335ccbf
git -C "$q" restore --source=FETCH_HEAD --worktree -- audit/known-faults.csv audit/9a-changed-declarations-all-items.csv
python3 run.py --paths "$q" > "$q/paths.txt"
git -C "$q" restore --source=FETCH_HEAD --worktree --pathspec-from-file=paths.txt
git diff --exit-code 803e3e8a6c46851a95d466357c56e98da88a0706 -- ../../src/core
python3 run.py ../.. "$q"
```

This regenerates results.csv in the current directory. Paths there are relative to library/. Inputs were fetched at the linked commits. The script uses every row of audit/known-faults.csv and all distinct-name “no fault found” cases from audit/9a-changed-declarations-all-items.csv in those 113 files. From other files it takes 64 definitions and 32 statements in ascending SHA-256 order of declaration name, excluding release names. One control name was absent from the current Kontsevich/IntegralTreePart/Statements.lean and was excluded from counts. 237 names matched exactly. GradedCombinatorialObject matched by unique final name.

The harness runs unmodified scanLeanCorpus once per complete file (205), modeling Canon library files with no comparator. It uses the uncapped scanTotalizationHazardsInFile output and checks counts against scanLeanCorpus. A synthetic probe checks comment suppression, sorry, axiom and division. Each indexed declaration is assigned lines up to the next indexed declaration or end of file. Unindexed constructs may be included. Hits retain one-based source lines. Counts are declarations with any such signal, excluding positive audit commands and benign notation. No other selected signal fired. No repository grade, transitive dependency scan, proof build, kernel verification or source adjudication was performed.

The [audit documentation](https://github.com/formal-math-library/quantum-topology/blob/4934c65b02a1a91fbdcd7ddc4a69bfd1e335ccbf/audit/README.md) attributes the tables to AI and prioritizes later tables. “From the literature” can describe disagreements with a printed result. “No fault found” comes from an earlier changed-declaration audit and provides no guarantee of correctness. Selection, clustering, differing declaration types, and label drift preclude interpreting overlaps as accuracy, precision or recall.
