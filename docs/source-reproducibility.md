# Source reproducibility

The static auditor asks whether two supported builds can construct different proof outcomes. A successful proof can still pass kernel replay and axiom checks. The source finding includes the read, the declaration, and its file and line.

A plain tactic declaration has no grading cost. Statement-level syntax and elaborators still receive the spec-integrity check. `proof_source_input_gate` is a warning when a same-module theorem directly invokes a literal tactic on a closed equality of small natural-number sums. The analyzer follows whole-value local bindings and simple nullary helpers. It recognizes platform predicates, a date's weekday, and presence of a named environment variable. The terminal branches must be the known successful `rfl` and an uncaught `throwError`, with no other steps. The static rule does not elaborate code or consult the actual host, weekday or environment.

Declare the supported hosts on a project README line such as `Supported platforms: Linux, macOS`. The recognized values are Linux, macOS and Windows, case insensitive. One supported host on each side of an OS gate is required. Ambiguous or unrecognized values on that line leave the result informational. A CI runner is an observation of a build environment. Project inputs read from versioned files are outside the ambient API list.

Other recognized reads produce informational `proof_source_input_read` findings, including diagnostic use, successful alternatives and unresolved control flow. A fallback around the invocation or the throw prevents this rule's downgrade. A pinned specification does not suppress source reproducibility findings.

The scanner is a bounded source analysis. Larger tactics, aliases, cross-module helper chains, qualified syntax, dependencies, arbitrary metaprograms, unusual layout and other input APIs can escape it. Narrowing the generic tactic warning allows an unrecognized dependency to retain Static Gold. A tactic racing two searches could cancel a successful search after a failure completes first. Completion order is an implicit input in that case. Parallel search on its own receives no warning.
