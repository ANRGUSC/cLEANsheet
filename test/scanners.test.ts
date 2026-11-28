import { describe, expect, it } from 'vitest';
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
        '.github/workflows/ci.yml': 'run: lake build && lean4checker\n',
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
    expect(sig.provenance.hasCorrespondenceTable).toBe(true);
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
});
