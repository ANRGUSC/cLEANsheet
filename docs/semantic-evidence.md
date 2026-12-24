# Reading reported semantic evidence

A Lean proof can succeed even if the formal statement leaves out a case in a manuscript. Use this optional local import to review the producer's correspondence checks alongside the declarations in your checkout. A reviewer can start with failures and unknowns, inspect the source passage, and compare the actual Lean statement.

## Try it

From the cLEANsheet repository, after `npm ci`, run the following example with a small [Proof Rosetta export](../test/fixtures/semantic-evidence.v1.json). Substitute your Lean package path and export for your own audit.

```sh
npm run build:cli
node dist-cli/cleansheet-cli.mjs static /path/to/lean-package \
  --semantic-evidence test/fixtures/semantic-evidence.v1.json --out audit.json
```

The example looks for a declaration named `Statement`. Expect `unresolved` if your package lacks that name. The ordinary static audit still determines the exit status (1 for Bronze and 0 otherwise). A missing, oversized or invalid input returns 2 and leaves an existing output untouched. The file must be regular UTF-8 JSON within the CLI's [per-file limit](../v2/cli/README.md#reading-local-results).

## Reading the output

The optional `semanticEvidence` object sits beside `report` and `preGate`. Omit the flag to get the usual result. The CLI never follows source locators or runs producer commands. Only `static` accepts this option.

| Field under `semanticEvidence` | Meaning |
| --- | --- |
| `trust` | Always `self-reported`. No effect on scores, badges, eligibility or verification. |
| `inputSha256` | Fingerprint of the complete input file bytes. Keep this alongside the audit's own `report.target.auditInputSha256`. |
| `reported` | The producer's claims, including failures and unknowns, in input order. Review before sharing because this includes the statement text. |
| `checks.suppliedStatementDigests` | `match` means every hash agrees with the corresponding statement in the supplied file. A producer can change both. |
| `checks.declarations` | One result per claim ID. A unique fully qualified name yields `located` with a relative file and one-based line. Other results are `ambiguous` or `unresolved`. |

**A located name can have a completely different statement.** The source index is lexical. It can miss generated declarations, aliases, unusual syntax or skipped files. Check the audit's scan coverage. Neither check binds a claim to a Git revision, authenticates its producer, replays a proof, establishes correspondence with a paper or records independent approval.

## Writing an export

Use the [JSON Schema](semantic-evidence.v1.schema.json) for shape and the [fixture](../test/fixtures/semantic-evidence.v1.json) for an example. Set `schema` to `semantic-evidence.v1`, include a `producer` name and supply one or more `claims`. Use nonblank Unicode strings. Unknown fields are rejected.

- Each claim needs a unique `id`, a `source` locator such as a paper label and line, a fully qualified Lean `declaration` and the producer's `statement` text. A leading `_root_.` is optional for lookup.
- Compute `statement_sha256` as lowercase hexadecimal SHA-256 over the UTF-8 encoding of the decoded statement string. Preserve whitespace, line endings and Unicode code points. In Python use `hashlib.sha256(statement.encode("utf-8")).hexdigest()`.
- Include one or more `evidence` entries with a producer-defined `kind`, `status` of `pass`, `fail` or `unknown`, and optional `detail`. Explain the check's scope and any limitations there.
- Optional `holdouts` records `total` and `passed`. Optional `mutations` records total attempts (`total`), valid mutants caught (`detected`) and optionally attempts that never reached evaluation (`invalid`). Omitted summaries convey no measurement. A missing `invalid` count leaves that breakdown unknown.

Beyond structural validation, the importer checks unique IDs, statement digests and count consistency. Counts must be nonnegative safe integers. Passed holdouts cannot exceed their total. Detected and invalid mutants are disjoint and their sum cannot exceed total attempts.
