# Lessons from the Resolutions audit

[Scorecard](README.md) · [Raw audit output](cleansheet.json) · [Offline HTML edition](lessons.html)

## First priority · Make scan coverage auditable

### Account for every source file

The CLI’s 1,500,000-byte limit would skip LogChartProperties.lean, a 1,514,696-byte file containing 5,536 nonblank lines. A separate two-file test confirmed that the stock CLI already labels an over-limit scan incomplete. Adding one byte to a fixture changed the reported axiom count from one to zero and its tier from Bronze to Silver, while the owned file count stayed at two.

**Candidate change.** Preserve the existing incomplete-scan warning. Distinguish discovered and fully scanned files. Export the affected paths, sizes, and reasons in the scorecard, and expose a bounded read-limit option so users can recover coverage without editing the CLI bundle. Consider suppressing a medal on partial input.

**Acceptance test.** Scan a package with one file exactly at the boundary and another one byte over it. The default report must disclose the skipped file and partial coverage. With the limit raised, a finding on its last line must appear. On this corpus, reconcile 38,409 scanned Lean files and 4,097,757 nonblank lines.

### Make a large static run observable

The full-input CLI took about 2 minutes 52 seconds on this machine and reached a measured peak working set of 2.11 GiB. Its runLocalStaticAudit function extracts all signals and then calls analyzeSnapshot, which extracts them again. The CLI prints its summary after both passes. On this corpus the second pass revisits 38,409 source files.

**Candidate change.** Pass the existing signals into scorecard generation. Emit per-phase progress to stderr and record elapsed time, memory, files, and bytes. Benchmark before choosing parallelism or an incremental cache.

**Acceptance test.** Compare single-pass and current reports for this corpus and a small fixture, holding timestamp and source identity fixed. Require identical categories, findings, remediation and gate results, and measure elapsed time and peak memory.

## Make archive-based releases reproducible

### Support multipart releases with an acquisition manifest

The announcement links eight independent tar.gz archives and five PDFs. The PDFs downloaded directly. The IAS archive URLs returned HTTP 403 to the local client. A pinned public mirror preserved the compressed originals and supplied matching byte counts, SHA-256 hashes, and member counts. Its repository also contains later verification material outside the release.

**Candidate change.** Accept local archive sets and an optional manifest. Record the declared source, actual retrieval location, checksum authority, verified digest, and extraction root. Keep companion documents, mirror additions, and audit outputs outside the graded source tree.

**Acceptance test.** Ingest the eight parts in a different order and obtain the same source inventory and score. Detect a missing part, digest mismatch, unsafe member path, or conflicting duplicate. A README added by a mirror must not change the original package’s score.

### Include packaging inputs in the local audit identity

A local archive has no Git commit. The CLI derives its fallback commitSha from Lean paths and contents. In a separate controlled experiment, removing only lean-toolchain preserved the identifier but changed the static tier from Silver to Bronze and changed kernel pre-gate eligibility from pass to blocked.

**Candidate change.** Export an explicit audit-input digest over every file that can affect the verdict, including configuration, documentation, and relevant file presence. Record the tool revision and effective read policy separately. Label this as a local digest.

**Acceptance test.** Changing only a Lean file, toolchain pin, Lake manifest, or graded documentation must change the audit-input digest. Repeated scans of identical inputs under the same settings must reproduce it.

### Exercise long paths and resumable extraction on Windows

Ordinary extraction stopped in part four on a deeply nested Lean filename. Extended-length Windows paths allowed the remaining source files to retain their published names. The retry verified earlier files against their archive bytes.

**Candidate change.** Use long-path-aware, traversal-safe extraction into a staging tree, then validate all expected members before auditing. Preserve verified progress after interruption.

**Acceptance test.** On Windows, interrupt extraction partway through a multipart fixture containing a path over 260 characters. Resume and verify identical file names, counts and content hashes against a clean extraction.

## Give large-project findings mathematical context

### Generate axiom checks for declared mathematical endpoints

The generated Audit.lean template names five sample lemmas. Its first is an auxiliary polynomial-representation result from AdjoinAlgebraicIndependent.lean:11. The suggested command uses its short name, while the file declares it inside Desingularization.LocalCoordinates.AdjoinRepresentation. The project exposes strictLogResolutionTheorem at Desingularization/Main.lean:45. The choice of audit targets matters for a development with 217,880 theorem and lemma declarations.

**Candidate change.** Accept user-selected headline theorems, resolve their fully qualified names and import modules, and label automatically chosen examples as samples. Record whether each generated command was compiled and what dependency closure it checked.

**Acceptance test.** Use a fixture with two identically named helper lemmas and a separately named main theorem. The generated audit must import the correct module, compile against the target, and report the main theorem’s transitive axioms.

### Give reviewers type-specific evidence for totalization warnings

The scanner counted 33,792 possible default-value operations. Its displayed example at ChartConditions.lean:125 calls Real.toNNReal on a real-valued expression. The grouped explanation cites the behavior of infinity under ENNReal.toReal. Real.toNNReal instead truncates negative real inputs to zero. This line supports a question about the expression’s sign; it does not establish a defect in the theorem.

**Candidate change.** Distinguish operations and input types in the explanation, group occurrences by declaration or target, and expose representative source lines for every group. Keep syntactic matches distinct from hypotheses verified in Lean.

**Acceptance test.** Use separate fixtures for Real.toNNReal, ENNReal.toReal, and a guarded operation. Each should show its own default-value behavior, source location and whether its hypotheses have been checked.

### Report the distribution behind a size warning

The corpus spans 4,534,001 physical lines and 4,097,757 nonblank lines. Across 38,409 Lean files, the median is 85 nonblank lines and only six files exceed 3,000. The largest has 5,582. A project-wide threshold and a module-level threshold answer different review questions.

**Candidate change.** Report separate physical, nonblank, and code-only line counts with explicit labels. Add directory-level totals, module-size percentiles, and links to the largest modules alongside the existing reviewability warning.

**Acceptance test.** Reproduce the archive-derived median and six large files. A fixture with many small modules and one with a few very large modules should receive distinct explanations even when their total lines match.

### Distinguish verifier capacity from proof evidence

The standard runner pool has a 15,000-line ceiling. This project exceeds it by a factor of 273. The IAS hosts report compiling the project over several days. That report supplies provenance, while an independent cLEANsheet kernel result requires its own completed run.

**Candidate change.** Give each pre-gate reason a machine-readable type, show capacity separately from soundness findings, and identify precisely which targets or theorem dependency closures a larger runner verified. Keep any partial result explicitly scoped.

**Acceptance test.** An otherwise clean large fixture should show a completed static scan, the pool limit, and zero independently verified theorems until a dynamic run supplies evidence. A fixture with a real blocker should list it alongside the capacity limit.

### Preserve companion documents and their evidence status

The extracted project contains the Lean files and three Lake/toolchain files. Its five expositions are distributed separately. IAS identifies them as LLM-generated and gives no guarantee that they correspond to the Lean statements.

**Candidate change.** Allow external companion documents to be attached to a local run, with origin and authorship notes. Track theorem-to-document links as candidate, manually reviewed, or checked by an independent statement comparator.

**Acceptance test.** Attaching the five PDFs should make them navigable while preserving the source-only score. Promote a specific correspondence only when its named Lean declaration, document location and review evidence are present.

## Run evidence

[Independent inventory](inventory.json) · [Read-limit experiment](coverage-boundary.json) · [Snapshot identity experiment](snapshot-identity.json) · [Run measurements](run-resources.json) · [Archive manifest](downloads/source-archives.json)
