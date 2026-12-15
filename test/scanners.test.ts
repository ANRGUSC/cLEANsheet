import { describe, expect, it } from 'vitest';
import { analyzeSnapshot } from '../src/core';
import { resolveScopedWorkspace } from '../src/core/scope';
import { extractAllSignals } from '../src/core/scanners';
import type { RepoSnapshot } from '../src/core/types';

function makeSnapshot(files: Record<string, string>, extra: Partial<RepoSnapshot> = {}): RepoSnapshot {
  return {
    sourceKind: 'github-public',
    owner: 'example',
    repo: 'demo-lean',
    commitSha: 'a'.repeat(40),
    allPaths: Object.keys(files),
    files,
    ...extra,
  };
}

describe('Scope resolution and deterministic scanners', () => {
  it('excludes .lake/, vendor/, and scratch/ while resolving upward build config in a monorepo', () => {
    const snap = makeSnapshot(
      {
        'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
        'lakefile.toml': 'name = "root"\n[[lean_lib]]\nname = "PaperA"\n',
        'lake-manifest.json': JSON.stringify({
          packages: [{ type: 'git', name: 'mathlib', rev: 'b'.repeat(40) }],
        }),
        'README.md': '# Root Monorepo\n',
        'LICENSE': 'BSD 3-Clause',
        '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build && lean4checker\n',
        'papers/a/README.md':
          '# Paper A\n| Theorem | Lean |\n|---|---|\n| Theorem 1 | `PaperA/Main.lean` |\nAI-assisted with Claude. Scope: finite horizon only.\n',
        'papers/a/PaperA/Main.lean':
          'import Mathlib\ntheorem main_thm : True := trivial\nexample : ∃ x : Nat, x = 0 := ⟨0, rfl⟩\n',
        'papers/a/vendor/External.lean': 'theorem vendored : True := by sorry\n',
        'papers/a/.lake/packages/foo/Foo.lean': 'theorem cached : True := by sorry\n',
        'papers/b/Other.lean': 'theorem other_paper : True := by sorry\n',
      },
      { subdir: 'papers/a' },
    );

    const ws = resolveScopedWorkspace(snap);
    expect(ws.ownedLeanPaths).toEqual(['papers/a/PaperA/Main.lean']);
    expect(ws.excludedLeanFiles).toHaveLength(2);
    expect(ws.inheritedRootBuildConfig).toBe(true);
    expect(ws.leanToolchainPath).toBe('lean-toolchain');
    expect(ws.ciWorkflowPaths).toEqual(['.github/workflows/ci.yml']);

    const sig = extractAllSignals(snap, ws);
    expect(sig.soundness.sorryHits).toHaveLength(0);
    expect(sig.scale.ownedLoc).toBe(3);
    expect(sig.scale.excludedLoc).toBe(2);
    expect(sig.packaging.leanToolchainValid).toBe(true);
    expect(sig.packaging.hasCiBuild).toBe(true);
    expect(sig.packaging.hasCiAuditCheck).toBe(true);
    expect(sig.provenance.hasCorrespondenceTable).toBe(false); // The row points only to a file.
    expect(sig.provenance.hasScopeNote).toBe(true);
    expect(sig.provenance.hasAiDisclosureInReadme).toBe(true);
  });

  it('distinguishes valid internal workspace relative paths from escaping ../ relative paths', () => {
    const snap = makeSnapshot({
      'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
      'lakefile.lean': [
        'import Lake',
        'open Lake DSL',
        'package demo',
        'require internalPkg from "./SubPkg"',
        'require brokenSibling from "../sibling-repo"',
        'lean_lib Demo',
      ].join('\n'),
      'SubPkg/Lib.lean': 'def ok : Nat := 1\n',
      'Demo/Main.lean': 'theorem t : True := trivial\n',
    });

    const ws = resolveScopedWorkspace(snap);
    const sig = extractAllSignals(snap, ws);
    expect(sig.packaging.internalRelativeDeps).toHaveLength(1);
    expect(sig.packaging.internalRelativeDeps[0]!.depPath).toBe('./SubPkg');
    expect(sig.packaging.escapingOrMissingRelativeDeps).toHaveLength(1);
    expect(sig.packaging.escapingOrMissingRelativeDeps[0]!.depPath).toBe('../sibling-repo');
    expect(sig.packaging.escapingOrMissingRelativeDeps[0]!.escapesRepoRoot).toBe(true);
  });

  it('waives missing lake-manifest.json on zero-dependency Lean 4 Core repos', () => {
    const snap = makeSnapshot({
      'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
      'lakefile.toml': 'name = "core_model"\n[[lean_lib]]\nname = "CoreModel"\n',
      'CoreModel/State.lean':
        'structure State where\n  x : Nat\ntheorem inv : True := trivial\n',
    });

    const ws = resolveScopedWorkspace(snap);
    const sig = extractAllSignals(snap, ws);
    expect(sig.packaging.hasExternalRequires).toBe(false);
    expect(sig.packaging.lakeManifestWaivedZeroDep).toBe(true);
    expect(sig.semantics.operationalCoreModel).toBe(true);
  });

  it('separates lean_lib hits from test/ non-library hits', () => {
    const snap = makeSnapshot({
      'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
      'lakefile.toml': 'name = "mylib"\n[[lean_lib]]\nname = "MyLib"\n',
      'MyLib/Main.lean': 'theorem clean : True := trivial\n',
      'test/LinterTest.lean': 'theorem test_case : True := by sorry\n',
    });

    const ws = resolveScopedWorkspace(snap);
    const sig = extractAllSignals(snap, ws);
    expect(sig.soundness.sorryHits).toHaveLength(1);
    expect(sig.soundness.sorryHits[0]!.inNonLibraryPath).toBe(true);
  });

  it('auto-discovers nested lean/ package config, excludes references/*.tex, and recognizes lean-action/elan CI', () => {
    const snap = makeSnapshot({
      'lean/lean-toolchain': 'leanprover/lean4:v4.33.1\n',
      'lean/lakefile.toml': [
        'name = "PaperPkg"',
        '[[require]]',
        'name = "mathlib"',
        'git = "https://github.com/leanprover-community/mathlib4.git"',
        '[[lean_lib]]',
        'name = "Main"',
      ].join('\n'),
      'lean/lake-manifest.json': JSON.stringify({
        packages: [{ type: 'git', name: 'mathlib', rev: 'c'.repeat(40) }],
      }),
      'lean/Main.lean': 'theorem ok : True := trivial\n',
      'paper/main.tex': '\\begin{theorem}Main\\end{theorem}\n',
      'references/1008.0200v1/ref.tex': '\\begin{theorem}Cited\\end{theorem}\n',
      '.github/workflows/ci.yml':
        'on: push\njobs:\n  check:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: leanprover/lean-action@v1\n        with:\n          lake-package-directory: lean\n',
      'README.md': '# Paper\nTrust boundary: kernel checked.\n',
    });

    const ws = resolveScopedWorkspace(snap);
    expect(ws.leanToolchainPath).toBe('lean/lean-toolchain');
    expect(ws.lakefilePath).toBe('lean/lakefile.toml');
    expect(ws.lakeManifestPath).toBe('lean/lake-manifest.json');
    expect(ws.inRepoTexPaths).toEqual(['paper/main.tex']);

    const sig = extractAllSignals(snap, ws);
    expect(sig.packaging.hasLeanToolchain).toBe(true);
    expect(sig.packaging.hasLakefile).toBe(true);
    expect(sig.packaging.hasLakeManifest).toBe(true);
    expect(sig.packaging.packageDir).toBe('lean');
    expect(sig.packaging.hasMathlibDep).toBe(true);
    expect(sig.packaging.hasCiBuild).toBe(true);
    expect(sig.semantics.operationalCoreModel).toBe(false);
    expect(sig.provenance.hasScopeNote).toBe(true);
    expect(sig.provenance.latex?.texFileCount).toBe(1);
    expect(sig.provenance.latex?.theorem_envs).toBe(1);
  });

  it('recognizes flagged lake --no-cache build and elan script-delegated paranoid CI', () => {
    const snapFlagged = makeSnapshot({
      'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
      'lakefile.toml': 'name = "m"\n[[lean_lib]]\nname = "M"\n',
      'M/Main.lean': 'theorem t : True := trivial\n',
      '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake --no-cache build M\n',
    });
    const sigFlagged = extractAllSignals(snapFlagged, resolveScopedWorkspace(snapFlagged));
    expect(sigFlagged.packaging.hasCiBuild).toBe(true);

    const snapElan = makeSnapshot({
      'lean-toolchain': 'leanprover/lean4:v4.33.1\n',
      'lakefile.toml': 'name = "m"\n[[lean_lib]]\nname = "M"\n',
      'M/Main.lean': 'theorem t : True := trivial\n',
      '.github/workflows/verify-lean.yml': [
        'on: push\njobs:\n  verify:\n    runs-on: ubuntu-latest',
        '    steps:',
        '      - run: curl -sSf https://elan.lean-lang.org/elan-init.sh | sh',
        '      - name: Run offline paranoid verification (Comparator / lean4checker)',
        '        run: python3 tools/verify_ci.py --offline',
      ].join('\n'),
    });
    const sigElan = extractAllSignals(snapElan, resolveScopedWorkspace(snapElan));
    expect(sigElan.packaging.hasCiBuild).toBe(true);
    expect(sigElan.packaging.hasCiAuditCheck).toBe(false); // Broad checker names appear only in a step title.
  });

  it('classifies tools/ and nested scripts/ or Tests/ as non-library paths and recognizes dual LICENSE-* files', () => {
    const snap = makeSnapshot({
      'lean-toolchain': 'leanprover/lean4:v4.34.1\n',
      'lakefile.toml': 'name = "pkg"\n[[lean_lib]]\nname = "Pkg"\n[[lean_lib]]\nname = "Examples"\n',
      'lake-manifest.json': JSON.stringify({ packages: [] }),
      'Pkg/Main.lean': 'theorem clean : True := trivial\n',
      'Examples/Witness.lean': 'theorem witness : ∃ x : Nat, x = 0 := ⟨0, rfl⟩\n',
      'tools/RunLinter.lean': 'unsafe def main : IO Unit := pure ()\n',
      'subpkg/scripts/axcheck.lean': '#eval IO.println "ok"\n',
      'Pkg/Tests/Smoke.lean': '#eval 1 + 1\n',
      'LICENSE-MIT': 'MIT License\n',
      'LICENSE-APACHE': 'Apache 2.0\n',
    });

    const ws = resolveScopedWorkspace(snap);
    expect(ws.licensePaths.length).toBeGreaterThan(0);

    const sig = extractAllSignals(snap, ws);
    expect(sig.provenance.hasLicense).toBe(true);
    expect(sig.metaprog.unsafeHits).toHaveLength(1);
    expect(sig.metaprog.unsafeHits[0]!.inNonLibraryPath).toBe(true);
    expect(sig.metaprog.evalHits).toHaveLength(2);
    expect(sig.metaprog.evalHits.every((h) => h.inNonLibraryPath)).toBe(true);
  });

  it('recognizes correspondence table, scope note, AI disclosure, and axiom disclosure in companion docs (SCOPE.md, REPRODUCIBILITY.md, docs/THEOREMS.md)', () => {
    const snap = makeSnapshot({
      'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
      'lakefile.toml': 'name = "ku"\n[[lean_lib]]\nname = "Ku"\n',
      'Ku/Main.lean': 'theorem main_thm : True := trivial\n',
      'README.md': '# Code Supplement\nSee `SCOPE.md` for theorem mapping.\n',
      'SCOPE.md': [
        '# Formalization Scope & Theorem Correspondence',
        '| Manuscript Claim | Lean Declaration | File |',
        '| :--- | :--- | :--- |',
        '| Theorem 1 | `main_thm` | `Ku/Main.lean` |',
        '',
        'Limitations: numerical experiments are unformalized.',
        'Custom axioms in `Axioms.lean` are disclosed here.',
      ].join('\n'),
      'docs/REPRODUCIBILITY.md': 'Provenance: proofs were AI-assisted with Claude and human-audited.\n',
      'LICENSE': 'MIT',
    });

    const ws = resolveScopedWorkspace(snap);
    expect(ws.companionDocPaths).toEqual(['SCOPE.md', 'docs/REPRODUCIBILITY.md']);

    const sig = extractAllSignals(snap, ws);
    expect(sig.provenance.hasReadme).toBe(true);
    expect(sig.provenance.companionDocPaths).toEqual(['SCOPE.md', 'docs/REPRODUCIBILITY.md']);
    expect(sig.provenance.hasCorrespondenceTable).toBe(true);
    expect(sig.provenance.hasScopeNote).toBe(true);
    expect(sig.provenance.hasAiDisclosureInReadme).toBe(true);
    expect(sig.provenance.readmeDisclosesAxioms).toBe(true);
  });

  it('captures Category 2 @[extern], attribute [csimp], run_cmd, and global fixity hits with exact line numbers', () => {
    const snap = makeSnapshot({
      'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
      'lakefile.toml': 'name = "meta"\n[[lean_lib]]\nname = "Meta"\n',
      'Meta/Main.lean': [
        '@[extern "c_impl"]',
        'opaque cImpl : Nat → Nat',
        'attribute [csimp] cImpl',
        'run_cmd pure ()',
        'infixl:65 " ⊕ " => Nat.add',
        'local infixl:65 " ⊗ " => Nat.mul',
      ].join('\n'),
    });

    const ws = resolveScopedWorkspace(snap);
    const sig = extractAllSignals(snap, ws);
    expect(sig.metaprog.unsafeHits.map((h) => h.line)).toEqual([1, 3]);
    expect(sig.metaprog.evalHits.map((h) => h.line)).toEqual([4]);
    expect(sig.metaprog.highRiskMetaprogHits.map((h) => h.line)).toEqual([5]);
    expect(sig.metaprog.benignNotationHits.map((h) => h.line)).toEqual([6]);
  });

  it('flags non-leanprover / non-leanprover-community third-party Git dependencies in lake-manifest.json', () => {
    const revA = 'a'.repeat(40);
    const revB = 'b'.repeat(40);
    const revC = 'c'.repeat(40);
    const revD = 'd'.repeat(40);
    const snap = makeSnapshot({
      'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
      'lakefile.toml': 'name = "deps"\ndefaultTargets = ["Deps"]\n[[lean_lib]]\nname = "Deps"\n',
      'lake-manifest.json': JSON.stringify({
        packages: [
          {
            type: 'git',
            name: 'mathlib',
            url: 'https://github.com/leanprover-community/mathlib4.git',
            rev: revA,
          },
          {
            type: 'git',
            name: 'Cli',
            url: 'git@github.com:leanprover/lean4-cli.git',
            rev: revB,
          },
          {
            type: 'git',
            name: 'custom_solver',
            url: 'https://github.com/some-lab/custom-solver-lean',
            rev: revC,
            inherited: false,
          },
          {
            type: 'git',
            name: 'internal_mirror',
            url: 'https://gitlab.example.edu/group/lean-helpers',
            rev: revD,
            inherited: true,
          },
        ],
      }),
      'Deps/Main.lean': 'theorem ok : True := trivial\n#print axioms ok\n',
    });

    const ws = resolveScopedWorkspace(snap);
    const sig = extractAllSignals(snap, ws);
    expect(sig.packaging.thirdPartyManifestDeps).toEqual([
      {
        name: 'custom_solver',
        url: 'https://github.com/some-lab/custom-solver-lean',
        rev: revC,
        scope: undefined,
        inherited: false,
      },
      {
        name: 'internal_mirror',
        url: 'https://gitlab.example.edu/group/lean-helpers',
        rev: revD,
        scope: undefined,
        inherited: true,
      },
    ]);
  });

  it('surfaces totalization hazards as an informational Category 4 review-triage signal without blocking Static Gold', () => {
    const snap = makeSnapshot({
      'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
      'lakefile.toml': 'name = "opt"\ndefaultTargets = ["Opt"]\n[[lean_lib]]\nname = "Opt"\n',
      'lake-manifest.json': JSON.stringify({
        packages: [
          {
            type: 'git',
            name: 'mathlib',
            url: 'https://github.com/leanprover-community/mathlib4',
            rev: 'b'.repeat(40),
          },
        ],
      }),
      '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build\n',
      'Opt/Spec.lean': [
        'import Mathlib',
        'def normalizedLoss (x y : ℝ) (p : ENNReal) : ℝ := Real.log (x / y) + p.toReal',
        'theorem main_bound (x y : ℝ) : normalizedLoss x y 0 ≤ x / 2 := by trivial',
        'example : ∃ x : ℝ, x = 0 := ⟨0, rfl⟩',
        '#print axioms main_bound',
      ].join('\n'),
    });

    const report = analyzeSnapshot(snap, '2026-12-01T00:00:00.000Z');
    expect(report.summary.tier).toBe('Gold');
    const cat4 = report.categories.find((c) => c.id === 4)!;
    expect(cat4.metrics['totalizationHazardCount']).toBe(3);
    const hazardFinding = cat4.findings.find((f) => f.ruleId === 'totalization_hazards_review');
    expect(hazardFinding?.severity).toBe('info');
    expect(hazardFinding?.message).toContain('ENNReal.toReal');
    expect(hazardFinding?.message).toContain('Real.log');
    expect(hazardFinding?.path).toBe('Opt/Spec.lean');
    expect(hazardFinding?.line).toBe(2);
  });

  it('T20 regression: allows P4 comparator.json challenge & solution modules to share clean Definitions.lean while rejecting sorry-tainted imports', () => {
    // Reproduces gaetanserre/CompactSVGD layout: Lean 4 module system (`public import`),
    // `CompactSVGDChallenge/Paper.lean` + `CompactSVGD/Paper.lean` both importing clean `CompactSVGD/Definitions.lean`.
    const cleanSharedSnap = makeSnapshot({
      'lean-toolchain': 'leanprover/lean4:v4.37.0-rc1\n',
      'lakefile.toml':
        'name = "CompactSVGD"\ndefaultTargets = ["CompactSVGD"]\n[[lean_lib]]\nname = "CompactSVGD"\n[[lean_lib]]\nname = "CompactSVGDChallenge"\n',
      'lake-manifest.json': JSON.stringify({ packages: [] }),
      '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build\n',
      'comparator.json': JSON.stringify({
        challenge_module: 'CompactSVGDChallenge.Paper',
        solution_module: 'CompactSVGD.Paper',
        theorem_names: ['SVGD.TargetAssumption.ae_mem', 'SVGD.convergence_to_target'],
      }),
      'CompactSVGD/Definitions.lean': [
        'module',
        'def TargetAssumption : Prop := True',
      ].join('\n'),
      'CompactSVGDChallenge/Paper.lean': [
        'module',
        'public import CompactSVGD.Definitions',
        'theorem TargetAssumption.ae_mem : TargetAssumption := by sorry',
        'theorem convergence_to_target : True := by sorry',
      ].join('\n'),
      'CompactSVGD/Paper.lean': [
        'module',
        'public import CompactSVGD.Definitions',
        '@[expose] public section',
        'theorem TargetAssumption.ae_mem : TargetAssumption := trivial',
        'theorem convergence_to_target : True := trivial',
        '#print axioms convergence_to_target',
      ].join('\n'),
    });

    const cleanReport = analyzeSnapshot(cleanSharedSnap, '2026-12-02T00:00:00.000Z');
    const cleanCat1 = cleanReport.categories.find((c) => c.id === 1)!;
    expect(cleanCat1.status).toBe('Pass');
    expect(cleanCat1.metrics['sorryCount']).toBe(0);
    expect(cleanCat1.metrics['p4ChallengeStubCount']).toBe(2);
    expect(cleanCat1.findings.some((f) => f.ruleId === 'p4_challenge_stub_sorry')).toBe(true);

    // Soundness negative guard: if shared Definitions.lean itself contains `sorry`, MUST remain Fail/Bronze!
    const taintedSharedSnap = makeSnapshot({
      ...cleanSharedSnap.files,
      'CompactSVGD/Definitions.lean': [
        'module',
        'theorem bad_def : True := by sorry',
      ].join('\n'),
    });
    const taintedReport = analyzeSnapshot(taintedSharedSnap, '2026-12-02T00:00:00.000Z');
    const taintedCat1 = taintedReport.categories.find((c) => c.id === 1)!;
    expect(taintedCat1.status).toBe('Fail');
    expect(taintedReport.summary.tier).toBe('Bronze');
  });
});
