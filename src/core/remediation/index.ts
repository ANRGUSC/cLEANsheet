import type {
  CategoryVerdict,
  ExtractedSignals,
  Finding,
  RemediationItem,
  RepoSnapshot,
} from '../types';

export type FindingPriority = 'P0' | 'P1' | 'P2' | 'INFO';

export interface RuleFixGuidance {
  title: string;
  why: string;
  guidance: string;
  remediationId?: string;
}

const P1_ALWAYS_SILVER_CAP_WARN_RULES = new Set([
  'non_library_soundness_bypass',
  'disclosed_axioms_file',
  'author_reported_axioms',
  'author_reported_sorry',
  'imported_assumption_reference',
  'eval_in_proof_module',
  'high_risk_metaprog_override',
  'proof_source_input_gate',
  'unsafe_in_non_library',
  'unpinned_lean_toolchain',
  'nightly_lean_toolchain',
  'missing_lake_manifest',
  'unpinned_lake_manifest',
]);

const GOLD_EVIDENCE_WARN_RULES = new Set(['missing_axiom_audit', 'missing_ci_build']);

const RULE_FIX_GUIDANCE: Record<string, RuleFixGuidance> = {
  // Category 1: Soundness & Axioms
  sorry_in_library: {
    title: 'Eliminate unresolved `sorry` in proof modules',
    why: 'A single `sorry` introduces Lean\'s unsound `sorryAx` axiom, allowing any false statement to typecheck and invalidating every theorem that depends on it (Survey Mode #6).',
    guidance:
      'Replace every unresolved `sorry` in declared proof libraries with complete proofs so the Lean kernel checks every theorem end to end.',
    remediationId: 'fix-sorry-admit',
  },
  sorry_ax_in_library: {
    title: 'Remove direct `sorryAx` references in proof modules',
    why: '`sorryAx` is the underlying unsound axiom behind `sorry`; referencing it directly bypasses proof checking just like `sorry`.',
    guidance:
      'Remove all `sorryAx` usages and prove the corresponding statements directly inside Lean.',
    remediationId: 'fix-sorry-admit',
  },
  admit_in_library: {
    title: 'Eliminate tactic `admit` in proof modules',
    why: 'The `admit` tactic closes any proof goal by inserting `sorryAx`, leaving the claim unproved and breaking soundness.',
    guidance:
      'Replace every tactic `admit` in proof modules with a complete proof term.',
    remediationId: 'fix-sorry-admit',
  },
  native_decide_in_library: {
    title: 'Replace `native_decide` with kernel-checked `decide` or proof terms',
    why: '`native_decide` trusts the compiled native executable (`Lean.ofReduceBool`) rather than the small Lean kernel, so compiler bugs or unsafe overrides can silently prove `False` and independent kernel checkers cannot replay the proof (Survey Mode #6).',
    guidance:
      'Replace `native_decide` with kernel-checked `decide`, `norm_num`, `omega`, or an explicit proof term.',
    remediationId: 'replace-native-decide',
  },
  custom_axiom_undisclosed: {
    title: 'Prove custom `axiom` declarations or isolate & disclose them in `Axioms.lean`',
    why: 'Any custom `axiom` is an unchecked assumption added to Lean\'s logic; if it is inconsistent or stronger than stated in the paper, the formal proof does not establish the claimed theorem. Scattering axioms across arbitrary files makes them easy for reviewers to miss.',
    guidance:
      'Prove custom axioms inside Lean. If an external literature or computational assumption is intentional, consolidate all custom `axiom`s into a dedicated `Axioms.lean` file and document them in `README.md` (caps tier at Silver).',
    remediationId: 'resolve-custom-axioms',
  },
  disclosed_axioms_file: {
    title: 'Prove disclosed custom `axiom`s to unlock Static Gold',
    why: 'Even when transparently isolated in `Axioms.lean` and documented in README, custom axioms remain unverified by the Lean kernel, so cLEANsheet caps the audit at Silver rather than Gold.',
    guidance:
      'Prove these assumptions inside Lean (or remove the dependency on external axioms) to qualify for Static Gold and Verified Gold.',
  },
  author_reported_sorry: {
    title: 'Resolve proof placeholders reported in `formalization.yaml`',
    why: 'The package manifest reports unresolved proof placeholders (`sorry_count > 0`), so Static Gold is withheld until the proofs are completed and the manifest is updated.',
    guidance:
      'Complete the remaining proofs, verify zero `sorry`s remain at this revision, and update `status.sorry_count` in `formalization.yaml`.',
    remediationId: 'resolve-author-reported-sorry',
  },
  author_reported_axioms: {
    title: 'Review or eliminate additional package assumptions reported in `formalization.yaml`',
    why: 'When a package manifest reports axioms beyond Lean’s standard trio (`propext`, `Classical.choice`, `Quot.sound`), those extra assumptions are outside standard kernel soundness and cap Static Hygiene at Silver.',
    guidance:
      'Prove the additional assumption(s) inside Lean or remove the dependency to unlock Static Gold; run Stage 2 kernel verification to confirm transitive axiom usage.',
    remediationId: 'resolve-package-assumptions',
  },
  imported_assumption_reference: {
    title: 'Inspect proof reference to reviewed external megatheorem assumption',
    why: 'The Lean source directly references a reviewed external megatheorem assumption, which caps Static Hygiene at Silver regardless of CI or manifest disclosures.',
    guidance:
      'Inspect the linked proof line to confirm which paper result depends on the external assumption, ensure `formalization.yaml` accurately discloses it, or replace it with an in-Lean proof to unlock Static Gold.',
    remediationId: 'resolve-package-assumptions',
  },
  non_library_soundness_bypass: {
    title: 'Clean up `sorry` / `admit` / `native_decide` in test or example files',
    why: 'Leftover `sorry`/`admit`/`native_decide` in tests, examples, or scratch files can confuse reviewers inspecting the repository and makes it harder to confirm that all claimed code is complete.',
    guidance:
      'Complete the proofs or remove scratch/WIP files outside `lean_lib` to unlock Static Gold.',
    remediationId: 'clean-non-library-bypasses',
  },
  missing_axiom_audit: {
    title: 'Add an `Audit.lean` transitive axiom verification script',
    why: 'A repository can compile cleanly while still silently inheriting custom axioms, `sorryAx`, or `Lean.ofReduceBool` from a helper lemma or third-party dependency. Printing transitive axioms gives reviewers instant proof that only standard axioms were used.',
    guidance:
      'Add a script running `#print axioms` or `Lean.collectAxioms` on every main paper theorem to verify only standard Lean axioms (`propext`, `Classical.choice`, `Quot.sound`) are used.',
    remediationId: 'add-axiom-audit',
  },
  empty_lean_artifact: {
    title: 'Ensure paper-owned `.lean` modules are inside the audited scope',
    why: 'No paper-owned `.lean` files were found in the audited path, so there are no Lean proofs to verify.',
    guidance:
      'Point cLEANsheet at the subdirectory containing your Lean 4 source files (using the Subdir option) or commit your `.lean` proof modules.',
  },

  // Category 2: Metaprogramming & Compiler Safety
  unsafe_in_proof_module: {
    title: 'Remove `unsafe`, `@[implemented_by]`, `@[extern]`, and `@[csimp]` from proof modules',
    why: '`unsafe` code and compiler override attributes bypass Lean\'s termination, positivity, and type-safety guarantees; when combined with evaluation or metaprogramming in proof files, they can compromise soundness (Survey Modes #5 & #7).',
    guidance:
      'Keep declared proof modules strictly inside the safe Lean 4 kernel fragment; move any FFI or unsafe code to a separate executable/tool target.',
    remediationId: 'remove-unsafe',
  },
  unsafe_in_non_library: {
    title: 'Remove `unsafe` / FFI overrides from non-library Lean files',
    why: 'Any `unsafe` or compiler-override code in the Lean workspace widens the trusted computing base and prevents Category 2 from passing cleanly for Gold.',
    guidance:
      'Remove `unsafe`/`@[implemented_by]`/`@[extern]`/`@[csimp]` from test/script files or isolate non-proof tooling outside the Lean formalization scope.',
  },
  eval_in_proof_module: {
    title: 'Move `#eval` / `run_cmd` commands out of proof modules',
    why: '`#eval` and `run_cmd` execute arbitrary compiled code during module elaboration — even benign self-checks slow down imports, can depend on side effects or native execution, and widen what reviewers must inspect inside proof libraries.',
    guidance:
      'Move compile-time `#eval` or `run_cmd` checks (including axiom self-checks) into a dedicated `Audit.lean` or test/script file so library modules stay pure and unlock Static Gold.',
  },
  proof_source_input_gate: {
    title: 'Make proof construction reproducible',
    why: 'The named theorem has a proof branch that raises an uncaught elaboration error for an admissible input.',
    guidance: 'Use a versioned input or a successful proof strategy throughout the declared support.',
  },
  high_risk_metaprog_override: {
    title: 'Isolate custom `macro` / `elab` / `syntax` / global `notation` overrides',
    why: 'Custom syntax, macros, elaborators, or global notation can silently alter how theorem statements parse or elaborate (e.g., redefining familiar symbols), making a theorem look like the paper\'s claim while meaning something weaker (Survey Mode #5).',
    guidance:
      'Use `local` or `scoped notation` where possible, or isolate custom syntax/macros away from theorem statement files (or adopt a P4 pinned spec) so reviewers can read theorem statements without auditing custom elaborators.',
  },

  // Category 3: Reproducibility & Packaging
  missing_lean_toolchain: {
    title: 'Add a pinned `lean-toolchain` file',
    why: 'Lean 4 and Mathlib evolve rapidly across releases; without a pinned `lean-toolchain`, `lake build` fails on almost any other machine — 21.7% of compact survey repos failed out-of-the-box builds due to packaging omissions (Survey Mode #12).',
    guidance:
      'Commit a `lean-toolchain` file pinning an exact official release (e.g. `leanprover/lean4:v4.20.0`) so `lake build` reproduces identically.',
    remediationId: 'add-lean-toolchain',
  },
  unpinned_lean_toolchain: {
    title: 'Pin `lean-toolchain` to a full official `leanprover/lean4:v4.x.y` tag',
    why: 'Floating or non-standard toolchain names resolve to different compilers over time, breaking reproducible clean-room verification.',
    guidance:
      'Replace floating or non-standard toolchain strings in `lean-toolchain` with an exact pinned Lean 4 version tag.',
  },
  nightly_lean_toolchain: {
    title: 'Switch `lean-toolchain` from a nightly build to a tagged Lean 4 release',
    why: 'Nightly toolchains are unstable snapshots without long-term binary cache or Mathlib release support, making future artifact replay fragile.',
    guidance:
      'Pin `lean-toolchain` to the nearest official tagged `leanprover/lean4:v4.x.y` release.',
  },
  missing_lakefile: {
    title: 'Add a `lakefile.toml` build configuration',
    why: 'Without a `lakefile.toml` or `lakefile.lean`, Lake cannot resolve dependencies or build the library reproducibly out of the box (Survey Mode #12).',
    guidance:
      'Provide a self-contained Lake package configuration with `defaultTargets` so `lake build` compiles the project cleanly.',
    remediationId: 'add-lakefile',
  },
  escaping_relative_dep: {
    title: 'Replace unbundled `../` relative path dependencies',
    why: 'Relative paths pointing outside the repository root (`../...`) only exist on the author\'s local machine and break immediately in any clean-room checkout (Survey Mode #12).',
    guidance:
      'Replace local sibling paths escaping the repository root with pinned Git dependencies or self-contained workspace packages.',
    remediationId: 'fix-escaping-relative-deps',
  },
  missing_lake_manifest: {
    title: 'Commit a pinned `lake-manifest.json`',
    why: 'Without `lake-manifest.json`, `lake build` fetches the latest upstream commits of Mathlib and dependencies, which routinely breaks builds weeks later when APIs change.',
    guidance:
      'Run `lake update` and commit `lake-manifest.json` so Mathlib and external dependencies stay frozen to exact 40-char commit SHAs.',
    remediationId: 'commit-lake-manifest',
  },
  unpinned_lake_manifest: {
    title: 'Pin all `lake-manifest.json` dependency revisions to full 40-char SHAs',
    why: 'Malformed manifests or dependencies missing exact 40-character Git SHAs prevent offline, deterministic clean-room builds.',
    guidance:
      'Ensure `lake-manifest.json` is valid JSON and every package entry records a pinned 40-character Git commit SHA (run `lake update` and commit the manifest).',
    remediationId: 'commit-lake-manifest',
  },
  missing_ci_build: {
    title: 'Add automated GitHub Actions CI running `lake build`',
    why: 'Without automated CI, neither authors nor reviewers have an independent public record showing that the latest commit actually builds cleanly from scratch.',
    guidance:
      'Add a GitHub Actions workflow using `leanprover/lean-action@v1` (or `lake build`) on push/PR so every commit is publicly build-checked.',
    remediationId: 'add-github-ci',
  },

  // Category 4: Semantic Integrity & Spec Quality
  missing_non_vacuity_witness: {
    title: 'Add compilable non-vacuity witnesses (`example : ∃ ...`)',
    why: 'A theorem with contradictory or overly strong hypotheses is vacuously true in Lean even if the conclusion is bogus — concrete satisfiability witnesses catch vacuous formulations early (Survey Mode #4).',
    guidance:
      'Add at least one concrete `example` instantiating your main structures/assumptions to prove their hypotheses are jointly satisfiable.',
    remediationId: 'add-non-vacuity-witness',
  },
  post_hoc_paradigm_p1: {
    title: 'Consider synchronized blueprints (P3) or pinned specs + comparator (P4)',
    why: 'Post-hoc formalizations (Paradigm P1) do not mechanically link LaTeX claims to Lean statements, making it harder for referees to verify that definitions and hypotheses were not subtly weakened during proving.',
    guidance:
      'Optional best practice: adding a Lean Blueprint (P3) or a pinned `Challenge.lean`/`Solution.lean` + `comparator.json` spec (P4) strengthens manuscript-to-code semantic correspondence.',
  },
  high_custom_def_ratio: {
    title: 'Review high ratio of custom definitions relative to Mathlib',
    why: 'Heavy reliance on custom ad-hoc definitions instead of standard Mathlib notions increases the chance of subtle modeling mismatches between the paper\'s mathematics and the Lean definitions.',
    guidance:
      'Verify that custom mathematical definitions match standard Mathlib or textbook notions (or bridge them via equivalence lemmas) so reviewers can trust the formal statements.',
  },

  // Category 5: Scale & Structural Hygiene
  proof_bloat_over_20k: {
    title: 'Distill large tactic files and isolate theorem statements in `Spec.lean`',
    why: 'Very large formalizations (>20,000 LoC) overwhelm human semantic auditing — subtle specification flaws or unused hypotheses easily hide inside sprawling tactic code (Survey Mode #10).',
    guidance:
      'Separate concise theorem statements (<250 lines) into a `Spec.lean` / `Main.lean` summary module and refactor redundant tactic blocks.',
    remediationId: 'isolate-spec-and-distill',
  },
  compact_ceiling_without_spec: {
    title: 'Add a compact (<250-line) `Spec.lean` statement summary module',
    why: 'Above 15,000 LoC, reviewers cannot realistically read every file to check whether the formalized theorems match the paper; a short summary module gives them one auditable surface.',
    guidance:
      'Add a short `Spec.lean` (or `Statements.lean` / `Main.lean`, under 250 lines) re-stating or exporting every public paper theorem.',
    remediationId: 'isolate-spec-and-distill',
  },
  monolithic_file: {
    title: 'Split monolithic `.lean` file (>2,000 lines) into focused modules',
    why: 'Single files over 2,000 lines serialize Lean compilation on one core (slowing `lake build` and CI timeouts) and make human review and maintenance much harder.',
    guidance:
      'Break very large Lean files into smaller topic-focused modules to speed up parallel compilation and simplify review.',
  },

  // Category 6: Documentation & Provenance
  missing_readme: {
    title: 'Add a `README.md` with build instructions and theorem overview',
    why: 'Without a README, reviewers and readers do not know which Lean target corresponds to the paper, how to reproduce the build, or what scope was formalized.',
    guidance:
      'Add a root `README.md` explaining how to run `lake build`, summarizing what is formalized, and linking back to the paper.',
  },
  missing_correspondence_table: {
    title: 'Add a Theorem Correspondence Table to `README.md` or `SCOPE.md`',
    why: 'Without an explicit map from paper theorem numbers to Lean declarations, partial formalizations can accidentally overstate coverage — a frequent issue we call scope erasure (Survey Mode #2).',
    guidance:
      'Add a table mapping every numbered paper theorem/lemma to its exact Lean declaration and `file:line`, explicitly noting any unformalized claims.',
    remediationId: 'add-correspondence-table',
  },
  unresolved_correspondence_table: {
    title: 'Link correspondence table rows to exact Lean declaration names',
    why: 'A table with file paths or multi-item rows cannot be automatically matched to individual owned Lean declarations, making paper-to-code coverage harder for reviewers to verify (Survey Mode #2).',
    guidance:
      'List one numbered paper item per row alongside its exact Lean declaration name in backticks (e.g., `` `main_theorem` ``) so reviewers can jump straight to the formalized statement.',
  },
  missing_license: {
    title: 'Add an open-source `LICENSE` file',
    why: 'Without an explicit license, repositories default to "all rights reserved", legally restricting downstream researchers and artifact evaluators from reusing or building on the formalization.',
    guidance:
      'Commit a standard OSI license file (such as `MIT` or `Apache-2.0`) at the repository root.',
  },
  missing_ai_disclosure: {
    title: 'Add an AI-use & authoring provenance disclosure note',
    why: 'Disclosing whether LLMs or proof-search agents were used (and how humans audited theorem statements) helps reviewers calibrate semantic-fidelity review and follows emerging venue provenance norms.',
    guidance:
      'Add a brief provenance note in `README.md` documenting any AI tools/models used and how the final theorem statements were audited.',
    remediationId: 'add-ai-disclosure',
  },
  latex_theorem_count_gap: {
    title: 'Clarify paper-to-Lean theorem coverage in `README.md` or `SCOPE.md`',
    why: 'When the companion LaTeX paper contains far more theorem environments than Lean declarations, reviewers need clarity on which paper results are formally proved vs. left informal (Survey Mode #2).',
    guidance:
      'Add a correspondence table explaining which manuscript theorems are formalized and clearly marking any intentionally informal results.',
  },

  // Informational Notes (do not affect tier)
  p4_challenge_stub_sorry: {
    title: 'Pinned-specification P4 challenge stubs detected (informational)',
    why: 'In Paradigm P4 (`comparator.json`), `Challenge.lean` intentionally uses `sorry` to define the target statements while `Solution.lean` supplies complete proofs checked for exact definitional equality — so these stubs do not compromise soundness.',
    guidance: 'No action needed; keep challenge files excluded from `defaultTargets` and unimported by proof modules.',
  },
  benign_local_notation: {
    title: 'Scoped/local notation detected (informational)',
    why: 'Scoped or local notation is confined to a namespace or section and does not globally redefine syntax for external reviewers.',
    guidance: 'No action needed; prefer `local` or `scoped notation` over global notation.',
  },
  audit_script_eval: {
    title: 'Compile-time `#eval` / `run_cmd` in standalone audit/verification script (informational)',
    why: 'Standalone unimported audit and verification scripts (e.g., `Audit.lean`, `Verification.lean`) commonly use `run_cmd` or `#eval` to inspect transitive axioms or coverage without affecting proof library modules.',
    guidance: 'No action needed; keep audit scripts theorem-free and unimported by proof modules.',
  },
  cli_unsafe_main_in_non_library: {
    title: 'Standalone CLI `unsafe def main` in non-library tooling (informational)',
    why: 'Standalone Lean 4 CLI tools that load compiled `.olean` environments via `importModules` and `enableInitializersExecution` must mark `main` as `unsafe`; because the tool is unimported and outside proof libraries, it does not widen the proof TCB.',
    guidance: 'No action needed; keep CLI tooling outside `lean_lib` source trees and unimported by proof modules.',
  },
  missing_default_target: {
    title: 'No explicit default Lake target detected (informational)',
    why: 'If `lakefile.toml`/`lakefile.lean` omits `defaultTargets` or `@[default_target]`, running bare `lake build` may compile 0 modules even when the libraries themselves are valid.',
    guidance: 'Add `defaultTargets = ["<LibName>"]` in `lakefile.toml` or `@[default_target]` above `lean_lib` in `lakefile.lean`.',
  },
  zero_dep_manifest_waived: {
    title: 'Zero-dependency manifest requirement waived (informational)',
    why: 'Because this repository declares no external Lake dependencies (pure Lean 4 core), a `lake-manifest.json` lockfile is not needed for reproducibility.',
    guidance: 'No action needed.',
  },
  third_party_manifest_deps: {
    title: 'Non-Mathlib third-party dependencies detected (informational)',
    why: 'Extra Git dependencies outside the standard Mathlib ecosystem add code to the trusted dependency graph and must be compiled from scratch during clean-room builds.',
    guidance: 'Ensure external dependencies are pinned to exact commit SHAs and contain no custom axioms or `sorry`.',
  },
  operational_core_model: {
    title: 'Zero-Mathlib operational/systems core detected (informational)',
    why: 'Operational and systems formalizations often intentionally avoid Mathlib to keep builds fast and self-contained; cLEANsheet does not penalize this.',
    guidance: 'No action needed.',
  },
  totalization_hazards_review: {
    title: 'Totalized partial operations (`/` by 0, `Nat` subtraction, `log`, `sSup`) review note',
    why: 'Lean totalizes partial functions (e.g., `x / 0 = 0`, `3 - 5 = 0` in `Nat`), which can occasionally make theorem statements hold for unintended edge-case inputs if domain guards are missing (Survey Mode #3).',
    guidance: 'Spot-check flagged theorem statements to confirm denominators, domains, and bounds are guarded by hypotheses.',
  },
  excluded_non_owned_loc: {
    title: 'Excluded vendor/generated Lean code omitted from LoC count (informational)',
    why: 'Build caches, vendored packages, and generated files are excluded so metrics and soundness checks reflect only paper-owned source code.',
    guidance: 'Verify that no paper-owned proof modules were accidentally placed inside an excluded directory.',
  },
  missing_scope_note: {
    title: 'Optional scope/limitations note not detected (informational)',
    why: 'A brief scope/limitations section helps readers distinguish formalized mathematical claims from modeling assumptions or empirical sections.',
    guidance: 'Optionally add a short "Scope & Limitations" section to `README.md` or `SCOPE.md`.',
  },
  witness_candidate: {
    title: 'Candidate non-vacuity witness detected (informational)',
    why: 'Static analysis found an existential or witness-shaped declaration that may show theorem hypotheses are jointly satisfiable, but human inspection is needed to confirm it instantiates the claimed theorem hypotheses.',
    guidance: 'Verify that the linked declaration satisfies all hypotheses of the main claimed result together.',
  },
  paper_declaration_reference: {
    title: 'Paper-to-Lean declaration link detected (informational)',
    why: 'Documentation maps a numbered paper item to an owned Lean declaration; static analysis verifies the declaration exists but cannot verify semantic equivalence with the paper prose.',
    guidance: 'Compare the linked Lean statement against the numbered paper claim to confirm hypotheses and conclusions match.',
  },
  unreviewed_checker_revision: {
    title: 'Shared axiom checker dependency uses an unreviewed revision (informational)',
    why: 'cLEANsheet only grants shared-checker Gold credit for explicitly reviewed upstream revisions; newer or modified pins must be reviewed before crediting their checker policy.',
    guidance: 'No action required if another Gold route (such as CI or a local `#print axioms` script) is present; otherwise use a reviewed checker revision or add an independent audit route.',
  },
};

const REMEDIATION_ID_BY_RULE: Record<string, string> = Object.fromEntries(
  Object.entries(RULE_FIX_GUIDANCE)
    .filter(([, meta]) => Boolean(meta.remediationId))
    .map(([ruleId, meta]) => [ruleId, meta.remediationId!]),
);

/**
 * Maps any static finding to its unified display priority aligned directly with
 * the rubric's Bronze / Silver / Gold gating logic:
 * - P0: Blocker (`fail` — causes Bronze & blocks clean-room pre-gate)
 * - P1: Tier-capping warning (`warn` that caps the repo at Silver / unlocks Gold)
 * - P2: Advisory warning (`warn` polish — does not block Gold)
 * - INFO: Informational note (does not affect tier)
 */
export function classifyFindingPriority(
  finding: Pick<Finding, 'ruleId' | 'severity'>,
  hasGoldEvidence = false,
): FindingPriority {
  if (finding.severity === 'fail') return 'P0';
  if (finding.severity === 'info') return 'INFO';
  if (P1_ALWAYS_SILVER_CAP_WARN_RULES.has(finding.ruleId)) return 'P1';
  if (GOLD_EVIDENCE_WARN_RULES.has(finding.ruleId)) {
    return hasGoldEvidence ? 'P2' : 'P1';
  }
  return 'P2';
}

export function getRuleFixGuidance(ruleId: string): RuleFixGuidance | undefined {
  return RULE_FIX_GUIDANCE[ruleId];
}

export function findRemediationForRule(
  remediation: readonly RemediationItem[],
  ruleId: string,
): RemediationItem | undefined {
  const id = REMEDIATION_ID_BY_RULE[ruleId];
  if (!id) return undefined;
  return remediation.find((item) => item.id === id);
}

function collectAffected(
  categories: CategoryVerdict[],
  ruleIds: string[],
  limit = 10,
): Array<{ path: string; line?: number; githubUrl?: string }> {
  const set = new Set(ruleIds);
  const out: Array<{ path: string; line?: number; githubUrl?: string }> = [];
  for (const cat of categories) {
    for (const f of cat.findings) {
      if (!set.has(f.ruleId) || !f.path) continue;
      out.push({ path: f.path, line: f.line, githubUrl: f.githubUrl });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

function hasRule(categories: CategoryVerdict[], ruleId: string): boolean {
  return categories.some((c) => c.findings.some((f) => f.ruleId === ruleId));
}

function hasWarnRule(categories: CategoryVerdict[], ruleId: string): boolean {
  return categories.some((c) =>
    c.findings.some((f) => f.ruleId === ruleId && f.severity === 'warn'),
  );
}

/**
 * Generates priority-ordered ("Path to a cLEANsheet") remediation items
 * parameterized with the repository's detected toolchain, library root, subdir, and theorem names.
 */
export function buildRemediationPlan(
  snapshot: RepoSnapshot,
  signals: ExtractedSignals,
  categories: CategoryVerdict[],
  hasGoldEvidence = false,
): RemediationItem[] {
  const items: RemediationItem[] = [];
  const goldRoutePriority: RemediationItem['priority'] = hasGoldEvidence ? 'P2' : 'P1';
  const toolchain = signals.packaging.leanToolchainRaw || 'leanprover/lean4:v4.14.0';
  const primaryLib = signals.packaging.declaredLibRoots[0] || 'Main';
  const sampleTheorems =
    signals.semantics.sampleTheoremNames.length > 0
      ? signals.semantics.sampleTheoremNames
      : ['main_theorem'];
  const effectiveDir = snapshot.subdir || signals.packaging.packageDir || '';
  const workingDirLine = effectiveDir ? `\n        working-directory: ${effectiveDir}` : '';

  // --- P0: Blocking Bronze -> Silver fixes ---
  if (
    hasRule(categories, 'sorry_in_library') ||
    hasRule(categories, 'sorry_ax_in_library') ||
    hasRule(categories, 'admit_in_library')
  ) {
    items.push({
      id: 'fix-sorry-admit',
      priority: 'P0',
      categoryId: 1,
      title: 'Eliminate unresolved `sorry` / `admit` in proof modules',
      summary:
        'Replace every unresolved `sorry`, `sorryAx`, or tactic `admit` in declared proof libraries with complete proofs (Survey Mode #6).',
      affectedLocations: collectAffected(categories, [
        'sorry_in_library',
        'sorry_ax_in_library',
        'admit_in_library',
      ]),
    });
  }

  if (hasRule(categories, 'native_decide_in_library')) {
    items.push({
      id: 'replace-native-decide',
      priority: 'P0',
      categoryId: 1,
      title: 'Replace `native_decide` with kernel-checked `decide` or proof terms',
      summary:
        '`native_decide` trusts the Lean compiler (`Lean.ofReduceBool`) and cannot be replayed by independent kernel checkers (Survey Mode #6).',
      affectedLocations: collectAffected(categories, ['native_decide_in_library']),
    });
  }

  if (hasRule(categories, 'custom_axiom_undisclosed')) {
    items.push({
      id: 'resolve-custom-axioms',
      priority: 'P0',
      categoryId: 1,
      title: 'Prove custom `axiom` declarations or isolate & disclose them in `Axioms.lean`',
      summary:
        'Prove custom axioms inside Lean. If an external numerical/oracle assumption is intentional, isolate it in `Axioms.lean` and document it in `README.md` (caps tier at Silver).',
      affectedLocations: collectAffected(categories, ['custom_axiom_undisclosed']),
    });
  }

  if (hasRule(categories, 'unsafe_in_proof_module')) {
    items.push({
      id: 'remove-unsafe',
      priority: 'P0',
      categoryId: 2,
      title: 'Remove `unsafe`, `@[implemented_by]`, `@[extern]`, and `@[csimp]` from proof modules',
      summary:
        'Keep proof modules strictly inside the safe Lean 4 kernel fragment (Survey Modes #5 & #7).',
      affectedLocations: collectAffected(categories, ['unsafe_in_proof_module']),
    });
  }

  if (hasRule(categories, 'missing_lean_toolchain')) {
    items.push({
      id: 'add-lean-toolchain',
      priority: 'P0',
      categoryId: 3,
      title: 'Add a pinned `lean-toolchain` file',
      summary:
        '21.7% of compact survey repos failed out-of-the-box builds due to Mode #12 packaging omissions. Pin the exact Lean 4 release tag.',
      template: {
        filename: 'lean-toolchain',
        language: 'text',
        content: `${toolchain}\n`,
      },
    });
  }

  if (hasRule(categories, 'missing_lakefile')) {
    items.push({
      id: 'add-lakefile',
      priority: 'P0',
      categoryId: 3,
      title: 'Add a `lakefile.toml` build configuration',
      summary: 'Provide a self-contained Lake package definition so `lake build` works out of the box.',
      template: {
        filename: 'lakefile.toml',
        language: 'text',
        content: `name = "${snapshot.repo || 'lean_artifact'}"\ndefaultTargets = ["${primaryLib}"]\n\n[[lean_lib]]\nname = "${primaryLib}"\n`,
      },
    });
  }

  if (hasRule(categories, 'escaping_relative_dep')) {
    items.push({
      id: 'fix-escaping-relative-deps',
      priority: 'P0',
      categoryId: 3,
      title: 'Replace unbundled `../` relative path dependencies',
      summary:
        'Replace local sibling paths escaping the repository root with pinned Git dependencies or self-contained workspace packages (Mode #12).',
      affectedLocations: collectAffected(categories, ['escaping_relative_dep']),
    });
  }

  // --- P1: Unlocking Silver -> Gold ---
  if (hasRule(categories, 'missing_lake_manifest') || hasRule(categories, 'unpinned_lake_manifest')) {
    items.push({
      id: 'commit-lake-manifest',
      priority: 'P1',
      categoryId: 3,
      title: 'Commit a pinned `lake-manifest.json`',
      summary:
        'Run `lake update` and commit `lake-manifest.json` so Mathlib and external dependencies stay frozen to exact 40-char commit SHAs.',
    });
  }

  const hasMissingAudit = hasRule(categories, 'missing_axiom_audit');
  const hasMissingCi = hasRule(categories, 'missing_ci_build');
  const eitherGoldRouteNote =
    !hasGoldEvidence && hasMissingAudit && hasMissingCi
      ? ' Either route can supply the missing Gold evidence.'
      : '';

  if (hasMissingAudit) {
    items.push({
      id: 'add-axiom-audit',
      priority: goldRoutePriority,
      categoryId: 1,
      title: 'Add an `Audit.lean` transitive axiom verification script',
      summary:
        'Verify that every main theorem depends only on standard Lean axioms (`propext`, `Classical.choice`, `Quot.sound`).' +
        eitherGoldRouteNote,
      template: {
        filename: 'Audit.lean',
        language: 'lean',
        content: signals.axiomAuditTemplate,
      },
    });
  }

  if (hasMissingCi) {
    items.push({
      id: 'add-github-ci',
      priority: goldRoutePriority,
      categoryId: 3,
      title: 'Add automated GitHub Actions CI running `lake build`',
      summary:
        'Run `lake build` (and your axiom audit) automatically on every push so reviewers can inspect reproducible build history.' +
        eitherGoldRouteNote,
      template: {
        filename: '.github/workflows/lean-ci.yml',
        language: 'yaml',
        content: `name: Lean CI\n\non:\n  push:\n  pull_request:\n\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: leanprover/lean-action@v1${workingDirLine}\n        with:\n          use-github-cache: true\n`,
      },
    });
  }

  if (hasRule(categories, 'author_reported_sorry')) {
    items.push({
      id: 'resolve-author-reported-sorry',
      priority: 'P1',
      categoryId: 1,
      title: 'Resolve proof placeholders reported in `formalization.yaml`',
      summary:
        'The package manifest reports unresolved proof placeholders (`sorry_count > 0`); finish remaining proofs and update `formalization.yaml` to unlock Static Gold.',
      affectedLocations: collectAffected(categories, ['author_reported_sorry']),
    });
  }

  if (
    hasWarnRule(categories, 'author_reported_axioms') ||
    hasRule(categories, 'imported_assumption_reference')
  ) {
    items.push({
      id: 'resolve-package-assumptions',
      priority: 'P1',
      categoryId: 1,
      title: 'Eliminate or audit additional package assumptions',
      summary:
        'Additional assumptions reported in `formalization.yaml` or referenced in owned proof source cap Static Hygiene at Silver; prove them in Lean or isolate/verify which results depend on them.',
      affectedLocations: collectAffected(categories, [
        'imported_assumption_reference',
        'author_reported_axioms',
      ]),
    });
  }

  if (hasRule(categories, 'non_library_soundness_bypass')) {
    items.push({
      id: 'clean-non-library-bypasses',
      priority: 'P1',
      categoryId: 1,
      title: 'Clean up `sorry`/`admit` in test/example/script files',
      summary:
        'Soundness bypasses outside `lean_lib` cap your static tier at Silver; resolve them or remove scratch files to reach Static Gold.',
      affectedLocations: collectAffected(categories, ['non_library_soundness_bypass']),
    });
  }

  // --- P2: Quality polish & Layer A structural proxies ---
  if (hasRule(categories, 'missing_non_vacuity_witness')) {
    items.push({
      id: 'add-non-vacuity-witness',
      priority: 'P2',
      categoryId: 4,
      title: 'Add compilable non-vacuity witnesses (`example : ∃ ...`)',
      summary:
        'Demonstrate that the hypotheses of your main theorems are jointly satisfiable on a concrete instance to rule out vacuous truth (Survey Mode #4).',
      template: {
        filename: 'NonVacuity.lean',
        language: 'lean',
        content: `import ${primaryLib}\n\n-- Concrete witness showing theorem hypotheses are non-vacuous:\nexample : ∃ x : Nat, x = 0 := ⟨0, rfl⟩\n`,
      },
    });
  }

  if (hasRule(categories, 'missing_correspondence_table')) {
    items.push({
      id: 'add-correspondence-table',
      priority: 'P2',
      categoryId: 6,
      title: 'Add a Theorem Correspondence Table to `README.md` or `SCOPE.md`',
      summary:
        'Map every numbered paper theorem/lemma to its exact Lean declaration and `file:line`, marking any unformalized claims explicitly (eliminates Mode #2 scope erasure).',
      template: {
        filename: 'README.md',
        language: 'markdown',
        content: [
          '## Paper-to-Lean Correspondence',
          '',
          '| Manuscript Claim | Lean Declaration | File | Status |',
          '| :--- | :--- | :--- | :--- |',
          ...sampleTheorems.map(
            (t, i) => `| Theorem ${i + 1} | \`${t}\` | \`${primaryLib}.lean\` | Proved |`,
          ),
        ].join('\n'),
      },
    });
  }

  if (hasRule(categories, 'missing_ai_disclosure')) {
    items.push({
      id: 'add-ai-disclosure',
      priority: 'P2',
      categoryId: 6,
      title: 'Add an AI-use & provenance disclosure note',
      summary:
        'Document any AI tools/models used during formalization and the scope of human theorem-statement auditing.',
    });
  }

  if (
    hasRule(categories, 'proof_bloat_over_20k') ||
    hasRule(categories, 'compact_ceiling_without_spec')
  ) {
    items.push({
      id: 'isolate-spec-and-distill',
      priority: 'P2',
      categoryId: 5,
      title: 'Isolate human-readable theorem statements in `Spec.lean` (<250 lines)',
      summary:
        'Separate concise theorem statements from large tactic proof files and distill redundant helper lemmas (Survey Mode #10).',
    });
  }

  const order = { P0: 0, P1: 1, P2: 2 } as const;
  items.sort((a, b) => order[a.priority] - order[b.priority] || a.categoryId - b.categoryId);
  return items;
}
