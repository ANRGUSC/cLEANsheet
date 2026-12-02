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
  guidance: string;
  remediationId?: string;
}

const P1_ALWAYS_SILVER_CAP_WARN_RULES = new Set([
  'non_library_soundness_bypass',
  'disclosed_axioms_file',
  'eval_in_proof_module',
  'high_risk_metaprog_override',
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
    guidance:
      'Replace every unresolved `sorry` in declared proof libraries with complete proofs so the Lean kernel checks every theorem end to end (Survey Mode #6).',
    remediationId: 'fix-sorry-admit',
  },
  sorry_ax_in_library: {
    title: 'Remove direct `sorryAx` references in proof modules',
    guidance:
      'Remove all `sorryAx` usages and prove the corresponding statements directly inside Lean.',
    remediationId: 'fix-sorry-admit',
  },
  admit_in_library: {
    title: 'Eliminate tactic `admit` in proof modules',
    guidance:
      'Replace every tactic `admit` in proof modules with a complete proof term.',
    remediationId: 'fix-sorry-admit',
  },
  native_decide_in_library: {
    title: 'Replace `native_decide` with kernel-checked `decide` or proof terms',
    guidance:
      '`native_decide` trusts the Lean compiler (`Lean.ofReduceBool`) and cannot be replayed by independent kernel checkers. Replace it with `decide`, `norm_num`, or an explicit proof (Survey Mode #6).',
    remediationId: 'replace-native-decide',
  },
  custom_axiom_undisclosed: {
    title: 'Prove custom `axiom` declarations or isolate & disclose them in `Axioms.lean`',
    guidance:
      'Prove custom axioms inside Lean. If an external literature/oracle assumption is intentional, consolidate all custom `axiom`s into a dedicated `Axioms.lean` file and document them in `README.md` (caps tier at Silver).',
    remediationId: 'resolve-custom-axioms',
  },
  disclosed_axioms_file: {
    title: 'Prove disclosed custom `axiom`s to unlock Static Gold',
    guidance:
      'Your custom axioms are cleanly isolated in `Axioms.lean` and disclosed in README (capping the repo at Silver). To reach Gold, prove them inside Lean or remove the dependency on external assumptions.',
  },
  non_library_soundness_bypass: {
    title: 'Clean up `sorry` / `admit` / `native_decide` in test or example files',
    guidance:
      'Soundness bypasses outside `lean_lib` cap your static tier at Silver. Complete the proofs or remove scratch/WIP files to unlock Static Gold.',
    remediationId: 'clean-non-library-bypasses',
  },
  missing_axiom_audit: {
    title: 'Add an `Audit.lean` transitive axiom verification script',
    guidance:
      'Add a script running `#print axioms` or `Lean.collectAxioms` on every main paper theorem to verify only standard Lean axioms (`propext`, `Classical.choice`, `Quot.sound`) are used.',
    remediationId: 'add-axiom-audit',
  },
  empty_lean_artifact: {
    title: 'Ensure paper-owned `.lean` modules are inside the audited scope',
    guidance:
      'Point cLEANsheet at the subdirectory containing your Lean 4 source files (using the Subdir option) or commit your `.lean` proof modules.',
  },

  // Category 2: Metaprogramming & Compiler Safety
  unsafe_in_proof_module: {
    title: 'Remove `unsafe`, `@[implemented_by]`, `@[extern]`, and `@[csimp]` from proof modules',
    guidance:
      'Keep declared proof modules strictly inside the safe Lean 4 kernel fragment; move any FFI or unsafe code to a separate executable/tool target (Survey Modes #5 & #7).',
    remediationId: 'remove-unsafe',
  },
  unsafe_in_non_library: {
    title: 'Remove `unsafe` / FFI overrides from non-library Lean files',
    guidance:
      'Category 2 requires zero metaprogramming/unsafe warnings to unlock Gold. Remove `unsafe`/`@[implemented_by]`/`@[extern]`/`@[csimp]` from test/script files or exclude non-proof tooling.',
  },
  eval_in_proof_module: {
    title: 'Move `#eval` / `run_cmd` commands out of proof modules',
    guidance:
      'Move compile-time `#eval` or `run_cmd` checks (including axiom self-checks) into a dedicated `Audit.lean` or test/script file so library modules stay pure and unlock Static Gold.',
  },
  high_risk_metaprog_override: {
    title: 'Isolate custom `macro` / `elab` / `syntax` / global `notation` overrides',
    guidance:
      'Use `local` or `scoped notation` where possible, or isolate custom syntax/macros away from theorem statement files (or adopt a P4 pinned spec) so reviewers can trust statement parsing without auditing custom elaborators.',
  },

  // Category 3: Reproducibility & Packaging
  missing_lean_toolchain: {
    title: 'Add a pinned `lean-toolchain` file',
    guidance:
      'Commit a `lean-toolchain` file pinning an exact official release (e.g. `leanprover/lean4:v4.20.0`) so `lake build` reproduces identically (Survey Mode #12).',
    remediationId: 'add-lean-toolchain',
  },
  unpinned_lean_toolchain: {
    title: 'Pin `lean-toolchain` to a full official `leanprover/lean4:v4.x.y` tag',
    guidance:
      'Replace floating or non-standard toolchain strings in `lean-toolchain` with an exact pinned Lean 4 version tag so clean-room builds are reproducible.',
  },
  nightly_lean_toolchain: {
    title: 'Switch `lean-toolchain` from a nightly build to a tagged Lean 4 release',
    guidance:
      'Nightly toolchains lack long-term reproducibility guarantees and cap the audit at Silver. Pin to the nearest stable `leanprover/lean4:v4.x.y` release tag.',
  },
  missing_lakefile: {
    title: 'Add a `lakefile.toml` build configuration',
    guidance:
      'Provide a self-contained Lake package configuration with `defaultTargets` so `lake build` compiles the project out of the box.',
    remediationId: 'add-lakefile',
  },
  escaping_relative_dep: {
    title: 'Replace unbundled `../` relative path dependencies',
    guidance:
      'Replace local sibling paths escaping the repository root with pinned Git dependencies or self-contained workspace packages (Survey Mode #12).',
    remediationId: 'fix-escaping-relative-deps',
  },
  missing_lake_manifest: {
    title: 'Commit a pinned `lake-manifest.json`',
    guidance:
      'Run `lake update` and commit `lake-manifest.json` so Mathlib and external dependencies stay frozen to exact 40-char commit SHAs.',
    remediationId: 'commit-lake-manifest',
  },
  unpinned_lake_manifest: {
    title: 'Pin all `lake-manifest.json` dependency revisions to full 40-char SHAs',
    guidance:
      'Ensure `lake-manifest.json` is valid JSON and every package entry records a pinned 40-character Git commit SHA (run `lake update` and commit the manifest).',
    remediationId: 'commit-lake-manifest',
  },
  missing_ci_build: {
    title: 'Add automated GitHub Actions CI running `lake build`',
    guidance:
      'Add a GitHub Actions workflow using `leanprover/lean-action@v1` (or `lake build`) on push/PR so reviewers can inspect reproducible build history.',
    remediationId: 'add-github-ci',
  },

  // Category 4: Semantic Integrity & Spec Quality
  missing_non_vacuity_witness: {
    title: 'Add compilable non-vacuity witnesses (`example : ∃ ...`)',
    guidance:
      'Demonstrate that the hypotheses of your main theorems are jointly satisfiable on a concrete instance to rule out vacuous truth (Survey Mode #4).',
    remediationId: 'add-non-vacuity-witness',
  },
  post_hoc_paradigm_p1: {
    title: 'Consider synchronized blueprints (P3) or pinned specs + comparator (P4)',
    guidance:
      'Optional best practice: adding a Lean Blueprint (P3) or a pinned `Challenge.lean`/`Solution.lean` + `comparator.json` spec (P4) strengthens manuscript-to-code semantic correspondence.',
  },
  high_custom_def_ratio: {
    title: 'Review high ratio of custom definitions relative to Mathlib',
    guidance:
      'Verify that custom mathematical definitions match standard Mathlib / textbook notions (or bridge them via equivalence lemmas) so subtle definition mismatches do not weaken the claimed theorems.',
  },

  // Category 5: Scale & Structural Hygiene
  proof_bloat_over_20k: {
    title: 'Distill large tactic files and isolate theorem statements in `Spec.lean`',
    guidance:
      'Codebases over 20,000 LoC are hard to audit manually. Separate concise theorem statements (<250 lines) into a `Spec.lean` / `Main.lean` summary module and refactor redundant tactic blocks (Survey Mode #10).',
    remediationId: 'isolate-spec-and-distill',
  },
  compact_ceiling_without_spec: {
    title: 'Add a compact (<250-line) `Spec.lean` statement summary module',
    guidance:
      'Because this codebase exceeds 15,000 LoC, adding a short `Spec.lean` (or `Statements.lean` / `Main.lean`) listing every public paper theorem makes human semantic review dramatically faster.',
    remediationId: 'isolate-spec-and-distill',
  },
  monolithic_file: {
    title: 'Split monolithic `.lean` file (>2,000 lines) into focused modules',
    guidance:
      'Break very large Lean files into smaller topic-focused modules to speed up parallel `lake build` compilation and simplify human review.',
  },

  // Category 6: Documentation & Provenance
  missing_readme: {
    title: 'Add a `README.md` with build instructions and theorem overview',
    guidance:
      'Add a root `README.md` explaining how to run `lake build`, summarizing what is formalized, and linking back to the paper.',
  },
  missing_correspondence_table: {
    title: 'Add a Theorem Correspondence Table to `README.md` or `SCOPE.md`',
    guidance:
      'Map every numbered paper theorem/lemma to its exact Lean declaration and `file:line`, explicitly noting any unformalized claims (prevents Mode #2 scope erasure).',
    remediationId: 'add-correspondence-table',
  },
  missing_license: {
    title: 'Add an open-source `LICENSE` file',
    guidance:
      'Commit a standard OSI license file (such as `MIT` or `Apache-2.0`) so reviewers and downstream researchers can legally reuse and verify your formalization.',
  },
  missing_ai_disclosure: {
    title: 'Add an AI-use & authoring provenance disclosure note',
    guidance:
      'Document in `README.md` whether AI assistants or proof-search tools were used and how human authors audited the final theorem statements.',
    remediationId: 'add-ai-disclosure',
  },
  latex_theorem_count_gap: {
    title: 'Clarify paper-to-Lean theorem coverage in `README.md` or `SCOPE.md`',
    guidance:
      'The companion LaTeX manuscript has noticeably more theorem-like environments than Lean declarations. Add a correspondence table explaining which results are formalized and which remain informal.',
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

/**
 * Generates priority-ordered ("Path to a cLEANsheet") remediation items
 * parameterized with the repository's detected toolchain, library root, subdir, and theorem names.
 */
export function buildRemediationPlan(
  snapshot: RepoSnapshot,
  signals: ExtractedSignals,
  categories: CategoryVerdict[],
): RemediationItem[] {
  const items: RemediationItem[] = [];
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

  if (hasRule(categories, 'missing_axiom_audit')) {
    items.push({
      id: 'add-axiom-audit',
      priority: 'P1',
      categoryId: 1,
      title: 'Add an `Audit.lean` transitive axiom verification script',
      summary:
        'Verify that every main theorem depends only on standard Lean axioms (`propext`, `Classical.choice`, `Quot.sound`).',
      template: {
        filename: 'Audit.lean',
        language: 'lean',
        content: [
          `import ${primaryLib}`,
          '',
          '-- Verify transitive axioms for all main paper theorems:',
          ...sampleTheorems.map((t) => `#print axioms ${t}`),
        ].join('\n'),
      },
    });
  }

  if (hasRule(categories, 'missing_ci_build')) {
    items.push({
      id: 'add-github-ci',
      priority: 'P1',
      categoryId: 3,
      title: 'Add automated GitHub Actions CI running `lake build`',
      summary:
        'Run `lake build` (and your axiom audit) automatically on every push so reviewers can inspect reproducible build history.',
      template: {
        filename: '.github/workflows/lean-ci.yml',
        language: 'yaml',
        content: `name: Lean CI\n\non:\n  push:\n  pull_request:\n\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: leanprover/lean-action@v1${workingDirLine}\n        with:\n          use-github-cache: true\n`,
      },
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
