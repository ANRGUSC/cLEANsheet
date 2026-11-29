import { describe, expect, it } from 'vitest';
import {
  analyzeSnapshot,
  buildIssueReportUrl,
  buildShieldsBadgeMarkdown,
  formatReportMarkdown,
  type RepoSnapshot,
} from '../../src/core';

const FIXED_TIME = '2026-11-28T00:00:00.000Z';
const SHA_A = '1111111111111111111111111111111111111111';
const SHA_B = '2222222222222222222222222222222222222222';

function snap(files: Record<string, string>, extra: Partial<RepoSnapshot> = {}): RepoSnapshot {
  return {
    sourceKind: 'github-public',
    owner: 'anrg-test',
    repo: 'paper-lean',
    commitSha: SHA_A,
    allPaths: Object.keys(files),
    files,
    ...extra,
  };
}

describe('Archetypal Lean 4 repository golden fixtures', () => {
  it('1. Gold P4 repo (pinned spec + comparator CI + correspondence table) -> Static Gold', () => {
    const report = analyzeSnapshot(
      snap({
        'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
        'lakefile.toml': 'name = "opt"\n[[lean_lib]]\nname = "Opt"\n',
        'lake-manifest.json': JSON.stringify({
          packages: [{ type: 'git', name: 'mathlib', rev: SHA_B }],
        }),
        '.github/workflows/ci.yml': 'run: lake build && lake comparator\n',
        'Opt/Challenge.lean': 'import Mathlib\ntheorem main_bound : True := by trivial\n',
        'Opt/Solution.lean':
          'import Mathlib\nlocal notation "‖" x "‖₂" => x\nexample : ∃ x : Nat, x = 0 := ⟨0, rfl⟩\ntheorem main_bound_proof : True := trivial\n',
        'LICENSE': 'BSD 3-Clause',
        'README.md':
          '# Opt\n| Theorem | Lean |\n|---|---|\n| Theorem 1 | `Opt/Challenge.lean` |\nAI-assisted with Claude. Scope: convex case.\n',
      }),
      FIXED_TIME,
    );

    expect(report.summary.tier).toBe('Gold');
    expect(report.summary.badgeLabel).toBe('cLEANsheet Static Gold');
    expect(report.summary.authoringParadigm).toBe('P4');
    expect(report.summary.goldEvidence).toContain('CI: lake build');
    expect(report.summary.goldEvidence).toContain('Paradigm P4: pinned spec / comparator');
    expect(buildShieldsBadgeMarkdown(report)).toContain('cLEANsheet_Static-Gold-D4AF37');
    expect(formatReportMarkdown(report)).toContain('## cLEANsheet Static Gold');
  });

  it('2. Gold survey-style repo (pinned + Audit.lean #print axioms + local notation, no GitHub CI) -> Static Gold', () => {
    const report = analyzeSnapshot(
      snap({
        'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
        'lakefile.toml': 'name = "ctrl"\n[[lean_lib]]\nname = "Ctrl"\n',
        'lake-manifest.json': JSON.stringify({
          packages: [{ type: 'git', name: 'mathlib', rev: SHA_B }],
        }),
        'Ctrl/Main.lean':
          'import Mathlib\nlocal notation "𝔼[" x "]" => x\ntheorem stable : True := trivial\n#print axioms stable\n',
      }),
      FIXED_TIME,
    );

    expect(report.summary.tier).toBe('Gold');
    expect(report.summary.goldEvidence).toContain('Script: #print axioms / collectAxioms');
    // Benign local notation must NOT warn or block Gold
    expect(report.categories[1]!.status).toBe('Pass');
  });

  it('3. Silver P1 bloated repo (>20k LoC, clean proofs, no audit evidence) -> Static Silver + Mode #10 warn', () => {
    const bigProof = [
      'import Mathlib',
      'theorem main_thm : True := trivial',
      ...Array.from({ length: 20_050 }, (_, i) => `def h${i} : Nat := ${i}`),
    ].join('\n');

    const report = analyzeSnapshot(
      snap({
        'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
        'lakefile.toml': 'name = "bloat"\n[[lean_lib]]\nname = "Bloat"\n',
        'lake-manifest.json': JSON.stringify({ packages: [] }),
        'Bloat/All.lean': bigProof,
      }),
      FIXED_TIME,
    );

    expect(report.summary.tier).toBe('Silver');
    expect(report.categories[4]!.status).toBe('Warn');
    expect(report.categories[4]!.findings.some((f) => f.ruleId === 'proof_bloat_over_20k')).toBe(
      true,
    );
  });

  it('4. Silver intentional README-disclosed Axioms.lean -> Silver (Warn), NOT Bronze', () => {
    const report = analyzeSnapshot(
      snap({
        'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
        'lakefile.toml': 'name = "oracle"\n[[lean_lib]]\nname = "Oracle"\n',
        'lake-manifest.json': JSON.stringify({ packages: [] }),
        '.github/workflows/ci.yml': 'run: lake build\n',
        'Oracle/Axioms.lean': 'axiom numeric_oracle : True\n',
        'Oracle/Main.lean': 'theorem thm : True := trivial\n#print axioms thm\n',
        'README.md':
          '# Oracle\nWe isolate one external numerical oracle in `Axioms.lean`.\n',
      }),
      FIXED_TIME,
    );

    expect(report.summary.tier).toBe('Silver');
    expect(report.categories[0]!.status).toBe('Warn');
    expect(
      report.categories[0]!.findings.some((f) => f.ruleId === 'disclosed_axioms_file'),
    ).toBe(true);
  });

  it('5. Silver non-library test/ sorry -> Silver (Warn), neither Bronze nor Gold', () => {
    const report = analyzeSnapshot(
      snap({
        'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
        'lakefile.toml': 'name = "mylib"\n[[lean_lib]]\nname = "MyLib"\n',
        'lake-manifest.json': JSON.stringify({ packages: [] }),
        '.github/workflows/ci.yml': 'run: lake build\n',
        'MyLib/Main.lean': 'theorem ok : True := trivial\n#print axioms ok\n',
        'test/LinterTest.lean': 'theorem test_sorry : True := by sorry\n',
      }),
      FIXED_TIME,
    );

    expect(report.summary.tier).toBe('Silver');
    expect(report.categories[0]!.status).toBe('Warn');
    expect(
      report.categories[0]!.findings.some((f) => f.ruleId === 'non_library_soundness_bypass'),
    ).toBe(true);
  });

  it('6. Bronze Mode #12 packaging failure (escaping ../ dep) -> Bronze + P0 remediation', () => {
    const report = analyzeSnapshot(
      snap({
        'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
        'lakefile.lean': 'import Lake\nrequire common from "../common"\nlean_lib Main\n',
        'Main.lean': 'theorem ok : True := trivial\n',
      }),
      FIXED_TIME,
    );

    expect(report.summary.tier).toBe('Bronze');
    expect(report.categories[2]!.status).toBe('Fail');
    expect(report.remediation[0]!.priority).toBe('P0');
  });

  it('7. Bronze live sorry + native_decide in library -> Bronze + clickable file:line', () => {
    const report = analyzeSnapshot(
      snap({
        'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
        'lakefile.toml': 'name = "bad"\n[[lean_lib]]\nname = "Bad"\n',
        'Bad/Proof.lean': [
          '-- comment with sorry',
          'theorem a : True := by sorry',
          'theorem b : 1 = 1 := by native_decide',
        ].join('\n'),
      }),
      FIXED_TIME,
    );

    expect(report.summary.tier).toBe('Bronze');
    const c1 = report.categories[0]!;
    expect(c1.status).toBe('Fail');
    const sorryFinding = c1.findings.find((f) => f.ruleId === 'sorry_in_library');
    expect(sorryFinding?.line).toBe(2);
    expect(sorryFinding?.githubUrl).toContain(`/blob/${SHA_A}/Bad/Proof.lean#L2`);
  });

  it('8. Zero-Mathlib operational Core model (no lake-manifest.json) -> Static Gold without false penalties', () => {
    const report = analyzeSnapshot(
      snap({
        'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
        'lakefile.toml': 'name = "dblog"\n[[lean_lib]]\nname = "DBLog"\n',
        '.github/workflows/ci.yml': 'run: lake build\n',
        'DBLog/Model.lean': [
          'structure State where',
          '  step : Nat',
          'def init : State := { step := 0 }',
          'def next (s : State) : State := { step := s.step + 1 }',
          'def ok (s : State) : Prop := s.step >= 0',
          'def stepOk (s : State) : Prop := ok (next s)',
          'theorem safety : ∀ s, ok s := fun _ => Nat.zero_le _',
          '#print axioms safety',
        ].join('\n'),
      }),
      FIXED_TIME,
    );

    expect(report.summary.operationalCoreModel).toBe(true);
    expect(report.categories[2]!.metrics['lakeManifestWaivedZeroDep']).toBe(true);
    expect(report.categories[3]!.findings.some((f) => f.ruleId === 'high_custom_def_ratio')).toBe(
      false,
    );
    expect(report.summary.tier).toBe('Gold');
  });

  it('9. Incomplete Scan guard blocks Gold; Sigstore v2 upgrades to Verified Gold; private/zip redacts issue URLs', () => {
    const incomplete = analyzeSnapshot(
      snap(
        {
          'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
          'lakefile.toml': 'name = "ok"\n[[lean_lib]]\nname = "Ok"\n',
          '.github/workflows/ci.yml': 'run: lake build\n',
          'Ok/Main.lean': 'theorem t : True := trivial\n#print axioms t\n',
        },
        { failedFetches: [{ path: 'Ok/Other.lean', reason: 'HTTP 429' }] },
      ),
      FIXED_TIME,
    );
    expect(incomplete.summary.incompleteScan).toBe(true);
    expect(incomplete.summary.tier).toBe('Silver');
    expect(incomplete.summary.badgeLabel).toContain('Incomplete Scan');

    const verified = analyzeSnapshot(
      snap(
        {
          'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
          'lakefile.toml': 'name = "ok"\n[[lean_lib]]\nname = "Ok"\n',
          '.github/workflows/ci.yml': 'run: lake build\n',
          'Ok/Main.lean': 'theorem t : True := trivial\n#print axioms t\n',
        },
        {
          defaultBranch: 'main',
          defaultBranchHeadSha: SHA_B,
          dynamicAttestation: {
            source: 'github-sigstore-attestation',
            schemaVersion: 'cleansheet-dynamic.v2',
            commitSha: SHA_A,
            buildPassed: true,
            axiomClean: true,
            checkedTheorems: 1,
            unexpectedAxioms: [],
            verifiedWorkflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@v2.0.0',
            runnerEnvironment: 'github-hosted',
          },
        },
      ),
      FIXED_TIME,
    );
    expect(verified.summary.verificationScope).toBe('dynamic-verified');
    expect(verified.summary.badgeLabel).toBe('cLEANsheet Verified Gold');
    expect(verified.target.isBehindDefaultBranchHead).toBe(true);

    const localZipReport = analyzeSnapshot(
      snap(
        { 'SecretModel/Proof.lean': 'theorem secret : True := by sorry\n' },
        { sourceKind: 'local-zip', owner: '', repo: 'blind-submission.zip' },
      ),
      FIXED_TIME,
    );
    const issueUrl = buildIssueReportUrl({
      report: localZipReport,
      finding: localZipReport.categories[0]!.findings[0],
    });
    expect(issueUrl).not.toContain('SecretModel');
    expect(issueUrl).not.toContain('blind-submission');
    expect(issueUrl).toContain('redacted');
  });
});
