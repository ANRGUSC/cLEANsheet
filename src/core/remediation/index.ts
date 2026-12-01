import type {
  CategoryVerdict,
  ExtractedSignals,
  RemediationItem,
  RepoSnapshot,
} from '../types';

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
