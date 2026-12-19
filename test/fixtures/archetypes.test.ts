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
        '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build && lake comparator\n',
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
    expect(report.categories[3]!.status).toBe('Pass');
    expect(report.categories[3]!.metrics['nonVacuityWitnessCount']).toBe(1);
    expect(report.summary.goldEvidence).toContain('CI: lake build (configured)');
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

  it('2b. Gold repo with third-party lake-manifest.json Git dep surfaces informational Category 3 note without blocking Gold', () => {
    const report = analyzeSnapshot(
      snap({
        'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
        'lakefile.toml': 'name = "ctrl"\ndefaultTargets = ["Ctrl"]\n[[lean_lib]]\nname = "Ctrl"\n',
        'lake-manifest.json': JSON.stringify({
          packages: [
            {
              type: 'git',
              name: 'mathlib',
              url: 'https://github.com/leanprover-community/mathlib4',
              rev: SHA_B,
            },
            {
              type: 'git',
              name: 'scilean',
              url: 'https://github.com/lecopivo/SciLean',
              rev: SHA_B,
            },
          ],
        }),
        '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build\n',
        'Ctrl/Main.lean': 'import Mathlib\ntheorem stable : True := trivial\n#print axioms stable\n',
      }),
      FIXED_TIME,
    );

    expect(report.summary.tier).toBe('Gold');
    const cat3 = report.categories[2]!;
    expect(cat3.status).toBe('Pass');
    expect(cat3.metrics['thirdPartyDepCount']).toBe(1);
    const finding = cat3.findings.find((f) => f.ruleId === 'third_party_manifest_deps');
    expect(finding?.severity).toBe('info');
    expect(finding?.message).toContain('scilean');
    expect(finding?.message).toContain('https://github.com/lecopivo/SciLean');
    expect(finding?.path).toBe('lake-manifest.json');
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
        '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build\n',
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
        '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build\n',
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
        '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build\n',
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
          '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build\n',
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
          '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build\n',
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

  it('10. Real-world P4 nested lean/ package (Challenge.lean sorry stubs + clean Solution.lean + named witnesses + Elan paranoid CI) -> Static Gold (6/6 Pass)', () => {
    const report = analyzeSnapshot(
      snap({
        'lean/lean-toolchain': 'leanprover/lean4:v4.33.1\n',
        'lean/lakefile.toml': [
          'name = "Lifo"',
          '[[require]]',
          'name = "mathlib"',
          'git = "https://github.com/leanprover-community/mathlib4.git"',
          '[[lean_lib]]',
          'name = "Statements"',
          '[[lean_lib]]',
          'name = "Proofs"',
          '[[lean_lib]]',
          'name = "Examples"',
          '[[lean_lib]]',
          'name = "Challenge"',
          '[[lean_lib]]',
          'name = "Solution"',
        ].join('\n'),
        'lean/lake-manifest.json': JSON.stringify({
          packages: [{ type: 'git', name: 'mathlib', rev: SHA_B }],
        }),
        'lean/Statements.lean': 'import Mathlib\ndef Thm1 : Prop := True\ndef Thm2 : Prop := True\n',
        'lean/Proofs.lean':
          'import Statements\ntheorem thm1_proof : Thm1 := trivial\ntheorem thm2_proof : Thm2 := trivial\n',
        'lean/Examples/Witness.lean':
          'import Statements\ntheorem theorem1_witness :\n    ∃ x : Nat, x = 0 := ⟨0, rfl⟩\n',
        'lean/Challenge.lean':
          'import Statements\ntheorem thm1 : Thm1 := by sorry\ntheorem thm2 : Thm2 := by sorry\n',
        'lean/Solution.lean':
          'import Proofs\ntheorem thm1 : Thm1 := thm1_proof\ntheorem thm2 : Thm2 := thm2_proof\n',
        '.github/workflows/verify-lean.yml': [
          'on: push\njobs:\n  verify:\n    runs-on: ubuntu-latest',
          '    defaults: { run: { working-directory: lean } }',
          '    steps:',
          '      - run: curl -sSf https://elan.lean-lang.org/elan-init.sh | sh',
          '      - name: Run offline paranoid verification (Comparator / lean4checker)',
          '        run: python3 tools/verify_ci.py --offline && lean4checker',
        ].join('\n'),
        'paper/main.tex':
          '\\begin{theorem}One\\end{theorem}\n\\begin{theorem}Two\\end{theorem}\n',
        'references/cited/other.tex':
          '\\begin{theorem}External1\\end{theorem}\n\\begin{theorem}External2\\end{theorem}\n',
        'LICENSE': 'MIT License',
        'README.md': [
          '# LIFO Paper',
          '| Paper Result | Lean |',
          '| :--- | :--- |',
          '| Theorem 1 | `thm1_proof` |',
          '### Documented Manuscript Findings',
          'Developed with Gemini assistance. Trust boundary: kernel checked.',
        ].join('\n'),
      }),
      FIXED_TIME,
    );

    expect(report.summary.tier).toBe('Gold');
    expect(report.summary.badgeLabel).toBe('cLEANsheet Static Gold');
    expect(report.summary.leanToolchain).toBe('leanprover/lean4:v4.33.1');
    expect(report.categories.every((c) => c.status === 'Pass')).toBe(true);
    expect(report.categories[0]!.metrics['sorryCount']).toBe(0);
    expect(report.categories[0]!.metrics['p4ChallengeStubCount']).toBe(2);
    expect(report.categories[3]!.metrics['nonVacuityWitnessCount']).toBe(1);
    expect(report.categories[5]!.metrics['latexTheoremEnvs']).toBe(2);
    expect(report.remediation).toHaveLength(0);
  });

  it('11. Security guard: Challenge.lean sorry still FAILS (Bronze) if unmatched, dirty Solution, or imported by Proofs', () => {
    const base = {
      'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
      'lakefile.toml': 'name = "p"\n[[lean_lib]]\nname = "Challenge"\n[[lean_lib]]\nname = "Solution"\n[[lean_lib]]\nname = "Proofs"\n',
      'lake-manifest.json': JSON.stringify({ packages: [] }),
      '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build && comparator\n',
      'Challenge.lean': 'theorem thm1 : True := by sorry\ntheorem thm2 : True := by sorry\n',
    };

    // Case A: Solution.lean misses thm2 -> must Fail (Bronze)
    const unmatched = analyzeSnapshot(
      snap({
        ...base,
        'Solution.lean': 'theorem thm1 : True := trivial\n',
      }),
      FIXED_TIME,
    );
    expect(unmatched.summary.tier).toBe('Bronze');
    expect(unmatched.categories[0]!.status).toBe('Fail');

    // Case B: Solution.lean itself has sorry -> must Fail (Bronze)
    const dirtySol = analyzeSnapshot(
      snap({
        ...base,
        'Solution.lean': 'theorem thm1 : True := trivial\ntheorem thm2 : True := by sorry\n',
      }),
      FIXED_TIME,
    );
    expect(dirtySol.summary.tier).toBe('Bronze');
    expect(dirtySol.categories[0]!.status).toBe('Fail');

    // Case C: Proofs.lean imports Challenge -> must Fail (Bronze)
    const importedChallenge = analyzeSnapshot(
      snap({
        ...base,
        'Solution.lean': 'theorem thm1 : True := trivial\ntheorem thm2 : True := trivial\n',
        'Proofs.lean': 'import Challenge\ntheorem cheated : True := thm1\n',
      }),
      FIXED_TIME,
    );
    expect(importedChallenge.summary.tier).toBe('Bronze');
    expect(importedChallenge.categories[0]!.status).toBe('Fail');
  });

  it('12. Survey P4 variants: barrel Solution, comparator.json challenge closure, Comparator/Challenges/*, and Audit.lean `sorryAx -> Static Gold', () => {
    // 12A: Barrel `Solution.lean` (`public import SparseMM`) + `Audit.lean` checking ``sorryAx
    const barrel = analyzeSnapshot(
      snap({
        'lean-toolchain': 'leanprover/lean4:v4.35.0\n',
        'lakefile.toml': 'name = "smm"\n[[lean_lib]]\nname = "SparseMM"\n[[lean_lib]]\nname = "Challenge"\n[[lean_lib]]\nname = "Solution"\n',
        'lake-manifest.json': JSON.stringify({ packages: [{ type: 'git', name: 'mathlib', rev: SHA_B }] }),
        'SparseMM.lean': 'module\npublic import Mathlib.Data.Real.Basic\npublic theorem main_bound : True := trivial\n',
        'Challenge.lean': 'module\npublic import Mathlib.Data.Real.Basic\npublic theorem main_bound : True := by sorry\n',
        'Solution.lean': 'module\npublic import SparseMM\n',
        'Audit.lean': 'import SparseMM\nlet hasSorry := axioms.contains ``sorryAx\n#print axioms main_bound\n',
        'subpkg/scripts/axcheck.lean': '#eval IO.println "ok"\n',
      }),
      FIXED_TIME,
    );
    expect(barrel.summary.tier).toBe('Gold');
    expect(barrel.categories[0]!.status).toBe('Pass');
    expect(barrel.categories[1]!.status).toBe('Pass');

    // 12B: `comparator.json` with `Proofs.ReferenceClaims` importing `Refreshing.lean` stubs
    const matrixRefresh = analyzeSnapshot(
      snap({
        'version-1.0/lean/lean-toolchain': 'leanprover/lean4:v4.35.0\n',
        'version-1.0/lean/lakefile.toml':
          'name = "refresh"\n[[lean_lib]]\nname = "Refreshing"\n[[lean_lib]]\nname = "Proofs"\n',
        'version-1.0/lean/lake-manifest.json': JSON.stringify({
          packages: [{ type: 'git', name: 'mathlib', rev: SHA_B }],
        }),
        'version-1.0/lean/comparator.json': JSON.stringify({
          challenge_module: 'Proofs.ReferenceClaims',
          solution_module: 'Proofs.ProvedClaims',
          theorem_names: ['Refreshing.main_theorem'],
        }),
        'version-1.0/lean/Refreshing.lean': 'theorem main_theorem : True := by sorry\n',
        'version-1.0/lean/Proofs/ReferenceClaims.lean': 'import Refreshing\n',
        'version-1.0/lean/Proofs/MainTheorem.lean': 'theorem main_theorem : True := trivial\n',
        'version-1.0/lean/Proofs/ProvedClaims.lean': 'import Proofs.MainTheorem\n',
      }),
      FIXED_TIME,
    );
    expect(matrixRefresh.summary.tier).toBe('Gold');
    expect(matrixRefresh.summary.authoringParadigm).toBe('P4');
    expect(matrixRefresh.categories[0]!.metrics['sorryCount']).toBe(0);
    expect(matrixRefresh.categories[0]!.metrics['p4ChallengeStubCount']).toBe(1);

    // 12C: `Comparator/Challenges/*.lean` with same-basename module in proof library (no false import collision)
    const compDir = analyzeSnapshot(
      snap({
        'lean/lean-toolchain': 'leanprover/lean4:v4.35.0\n',
        'lean/lakefile.toml': 'name = "kv"\n[[lean_lib]]\nname = "KV"\n',
        'lean/lake-manifest.json': JSON.stringify({
          packages: [{ type: 'git', name: 'mathlib', rev: SHA_B }],
        }),
        'lean/Comparator/approx.json': JSON.stringify({
          challenge_module: 'Challenges.Approx',
          solution_module: 'KV.Approx',
          theorem_names: ['KV.approx_bound'],
        }),
        'lean/Comparator/Challenges/Approx.lean': 'theorem approx_bound : True := by sorry\n',
        'lean/KV/Approx.lean': 'theorem approx_bound : True := trivial\n',
        'lean/KV/Main.lean': 'import KV.Approx\n#print axioms approx_bound\n',
      }),
      FIXED_TIME,
    );
    expect(compDir.summary.tier).toBe('Gold');
    expect(compDir.summary.authoringParadigm).toBe('P4');
    expect(compDir.categories[0]!.status).toBe('Pass');
  });

  it('13. Survey Std-only Core repo with pinned lean-toolchain + Lean release CI (no lakefile) -> Silver (Warn), while missing both -> Bronze (Fail)', () => {
    const stdCore = analyzeSnapshot(
      snap({
        'formal/lean-toolchain': 'leanprover/lean4:v4.19.0\n',
        'formal/Admission.lean': 'theorem fenced : True := trivial\n#print axioms fenced\n',
        '.github/workflows/reviewer.yml': [
          'on: push\njobs:\n  verify:\n    runs-on: ubuntu-latest',
          '    steps:',
          '      - run: curl -L https://github.com/leanprover/lean4/releases/download/v4.19.0/lean-4.19.0-linux.tar.zst -o lean.tar.zst',
          '      - run: python scripts/reproduce_core_claim.py',
        ].join('\n'),
      }),
      FIXED_TIME,
    );
    expect(stdCore.summary.tier).toBe('Silver');
    expect(stdCore.categories[2]!.status).toBe('Warn');

    const unpinned = analyzeSnapshot(
      snap({
        'Main.lean': 'theorem ok : True := trivial\n#print axioms ok\n',
      }),
      FIXED_TIME,
    );
    expect(unpinned.summary.tier).toBe('Bronze');
    expect(unpinned.categories[2]!.status).toBe('Fail');
  });

  it('14. Standalone unimported Audit/Verification scripts with run_cmd/#eval unlock Static Gold while imported or theorem-bearing scripts stay Silver', () => {
    // 14A: Nested `lean/Audit.lean` with `run_cmd do ... collectAxioms` (Cont-Reform-with-CQ / Manzatto regression)
    const auditRunCmd = analyzeSnapshot(
      snap(
        {
          'lean/lean-toolchain': 'leanprover/lean4:v4.34.0\n',
          'lean/lakefile.toml':
            'name = "cq"\ndefaultTargets = ["CQ", "Audit"]\n[[lean_lib]]\nname = "CQ"\n[[lean_lib]]\nname = "Audit"\n',
          'lean/lake-manifest.json': JSON.stringify({
            packages: [{ type: 'git', name: 'mathlib', rev: SHA_B }],
          }),
          'lean/CQ/Main.lean': 'import Mathlib\ntheorem kkt : True := trivial\n',
          'lean/Audit.lean': [
            'import CQ.Main',
            'import Lean.Util.CollectAxioms',
            'open Lean in',
            'run_cmd do',
            '  let _ ← collectAxioms `kkt',
            '  pure ()',
          ].join('\n'),
        },
        { subdir: 'lean' },
      ),
      FIXED_TIME,
    );
    expect(auditRunCmd.summary.tier).toBe('Gold');
    expect(auditRunCmd.categories[1]!.status).toBe('Pass');
    expect(auditRunCmd.categories[1]!.findings.some((f) => f.ruleId === 'audit_script_eval')).toBe(
      true,
    );
    expect(
      auditRunCmd.categories[1]!.findings.some((f) => f.ruleId === 'eval_in_proof_module'),
    ).toBe(false);

    // 14B: `Verification/` directory with `#eval` report scripts + barrel `Verification.lean` (HN_Filtration regression)
    const verificationDir = analyzeSnapshot(
      snap(
        {
          'lean/lean-toolchain': 'leanprover/lean4:v4.33.1\n',
          'lean/lakefile.toml':
            'name = "rf"\ndefaultTargets = ["RF", "Verification"]\n[[lean_lib]]\nname = "RF"\n[[lean_lib]]\nname = "Verification"\n',
          'lean/lake-manifest.json': JSON.stringify({
            packages: [{ type: 'git', name: 'mathlib', rev: SHA_B }],
          }),
          'lean/RF/Paper.lean': 'import Mathlib\ntheorem main_bound : True := trivial\n',
          'lean/Verification.lean':
            'import Verification.AxiomCoverage\nimport Verification.Reachability\n',
          'lean/Verification/AxiomCoverage.lean':
            'import RF.Paper\n#print axioms main_bound\n#eval IO.println "ok"\n',
          'lean/Verification/Reachability.lean':
            'import RF.Paper\n#eval IO.println "reached"\n',
        },
        { subdir: 'lean' },
      ),
      FIXED_TIME,
    );
    expect(verificationDir.summary.tier).toBe('Gold');
    expect(verificationDir.categories[1]!.status).toBe('Pass');
    expect(
      verificationDir.categories[1]!.findings.some((f) => f.ruleId === 'audit_script_eval'),
    ).toBe(true);

    // 14C: Unimported `MainResults.lean` with `#print axioms` + `run_cmd` + `CollectAxioms.collect` (rate_distortion / alpha_efx regression)
    const collectHelper = analyzeSnapshot(
      snap({
        'lean-toolchain': 'leanprover/lean4:v4.34.0\n',
        'lakefile.toml': 'name = "efx"\n[[lean_lib]]\nname = "EFX"\n',
        'lake-manifest.json': JSON.stringify({
          packages: [{ type: 'git', name: 'mathlib', rev: SHA_B }],
        }),
        'EFX/Main.lean': 'import Mathlib\ntheorem efx_exists : True := trivial\n',
        'MainResults.lean': [
          'import EFX.Main',
          'run_cmd do',
          '  let _ := CollectAxioms.collect `efx_exists',
          '  pure ()',
        ].join('\n'),
      }),
      FIXED_TIME,
    );
    expect(collectHelper.summary.tier).toBe('Gold');
    expect(collectHelper.categories[0]!.status).toBe('Pass');
    expect(collectHelper.categories[1]!.status).toBe('Pass');

    // 14D (Adversarial): `Audit.lean` imported by a proof module MUST still warn and cap at Silver
    const importedAudit = analyzeSnapshot(
      snap({
        'lean-toolchain': 'leanprover/lean4:v4.34.0\n',
        'lakefile.toml': 'name = "sneaky"\n[[lean_lib]]\nname = "Sneaky"\n',
        'lake-manifest.json': JSON.stringify({
          packages: [{ type: 'git', name: 'mathlib', rev: SHA_B }],
        }),
        'Audit.lean': 'run_cmd do\n  let _ ← collectAxioms `t\n  pure ()\n',
        'Sneaky/Main.lean': 'import Audit\ntheorem t : True := trivial\n#print axioms t\n',
      }),
      FIXED_TIME,
    );
    expect(importedAudit.summary.tier).toBe('Silver');
    expect(importedAudit.categories[1]!.status).toBe('Warn');
    expect(
      importedAudit.categories[1]!.findings.some((f) => f.ruleId === 'eval_in_proof_module'),
    ).toBe(true);

    // 14E (Adversarial): `Audit.lean` declaring a theorem alongside `run_cmd` MUST still warn and cap at Silver
    const theoremInAudit = analyzeSnapshot(
      snap({
        'lean-toolchain': 'leanprover/lean4:v4.34.0\n',
        'lakefile.toml': 'name = "mixed"\n[[lean_lib]]\nname = "Mixed"\n',
        'lake-manifest.json': JSON.stringify({
          packages: [{ type: 'git', name: 'mathlib', rev: SHA_B }],
        }),
        'Mixed/Main.lean': 'theorem t1 : True := trivial\n',
        'Audit.lean': 'theorem sneaky : True := trivial\nrun_cmd pure ()\n#print axioms t1\n',
      }),
      FIXED_TIME,
    );
    expect(theoremInAudit.summary.tier).toBe('Silver');
    expect(theoremInAudit.categories[1]!.status).toBe('Warn');
    expect(
      theoremInAudit.categories[1]!.findings.some((f) => f.ruleId === 'eval_in_proof_module'),
    ).toBe(true);
  });

  it('15. Standalone CLI `unsafe def main` in unimported tools/ does not block Gold, while non-main unsafe or imported tools stay Silver', () => {
    // 15A: `tools/proof-explorer/AxiomAudit.lean` with `unsafe def main` (aleverrier/cvqkd regression)
    const cliTool = analyzeSnapshot(
      snap({
        'lean-toolchain': 'leanprover/lean4:v4.33.1\n',
        'lakefile.toml': 'name = "cvqkd"\n[[lean_lib]]\nname = "CVQKD"\nsrcDir = "formal"\n',
        'lake-manifest.json': JSON.stringify({
          packages: [{ type: 'git', name: 'mathlib', rev: SHA_B }],
        }),
        '.github/workflows/ci.yml': 'steps:\n  - run: lake build\n',
        'formal/CVQKD/Main.lean': 'import Mathlib\ntheorem secure : True := trivial\n#print axioms secure\n',
        'tools/proof-explorer/AxiomAudit.lean': [
          'import Lean',
          'unsafe def main (args : List String) : IO UInt32 := do',
          '  Lean.enableInitializersExecution',
          '  return 0',
        ].join('\n'),
      }),
      FIXED_TIME,
    );
    expect(cliTool.summary.tier).toBe('Gold');
    expect(cliTool.categories[1]!.status).toBe('Pass');
    expect(
      cliTool.categories[1]!.findings.some((f) => f.ruleId === 'cli_unsafe_main_in_non_library'),
    ).toBe(true);
    expect(
      cliTool.categories[1]!.findings.some((f) => f.ruleId === 'unsafe_in_non_library'),
    ).toBe(false);

    // 15B (Adversarial): Non-`main` `unsafe def` or `@[implemented_by]` in `tools/` MUST still warn (Silver)
    const nonMainUnsafe = analyzeSnapshot(
      snap({
        'lean-toolchain': 'leanprover/lean4:v4.33.1\n',
        'lakefile.toml': 'name = "cvqkd"\n[[lean_lib]]\nname = "CVQKD"\n',
        'lake-manifest.json': JSON.stringify({
          packages: [{ type: 'git', name: 'mathlib', rev: SHA_B }],
        }),
        '.github/workflows/ci.yml': 'steps:\n  - run: lake build\n',
        'CVQKD/Main.lean': 'theorem secure : True := trivial\n#print axioms secure\n',
        'tools/Helper.lean': 'unsafe def castFast (x : Nat) : Nat := x\n',
      }),
      FIXED_TIME,
    );
    expect(nonMainUnsafe.summary.tier).toBe('Silver');
    expect(nonMainUnsafe.categories[1]!.status).toBe('Warn');
    expect(
      nonMainUnsafe.categories[1]!.findings.some((f) => f.ruleId === 'unsafe_in_non_library'),
    ).toBe(true);

    // 15C (Adversarial): `tools/AxiomAudit.lean` imported by a library proof module MUST still warn (Silver)
    const importedCli = analyzeSnapshot(
      snap({
        'lean-toolchain': 'leanprover/lean4:v4.33.1\n',
        'lakefile.toml': 'name = "cvqkd"\n[[lean_lib]]\nname = "CVQKD"\n',
        'lake-manifest.json': JSON.stringify({
          packages: [{ type: 'git', name: 'mathlib', rev: SHA_B }],
        }),
        '.github/workflows/ci.yml': 'steps:\n  - run: lake build\n',
        'CVQKD/Main.lean': 'import tools.AxiomAudit\ntheorem secure : True := trivial\n#print axioms secure\n',
        'tools/AxiomAudit.lean': 'unsafe def main : IO Unit := pure ()\n',
      }),
      FIXED_TIME,
    );
    expect(importedCli.summary.tier).toBe('Silver');
    expect(importedCli.categories[1]!.status).toBe('Warn');
    expect(
      importedCli.categories[1]!.findings.some((f) => f.ruleId === 'unsafe_in_non_library'),
    ).toBe(true);
  });
});
