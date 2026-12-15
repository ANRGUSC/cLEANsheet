import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyzeSnapshot } from '../src/core';

const fixture = readFileSync(new URL('./fixtures/source-inputs/Proof.lean', import.meta.url), 'utf8');
const rfl = 'evalTactic (← `(tactic| rfl))';
const gate = fixture.slice(fixture.indexOf('  let today'), fixture.lastIndexOf('\ntheorem')).trimEnd();
function audit(proof: string, extra: Record<string, string> = {}) {
  const files = {
    'lean-toolchain': 'leanprover/lean4:v4.35.0',
    'lakefile.toml': 'name = "proof"\ndefaultTargets = ["Proof"]\n[[lean_lib]]\nname = "Proof"',
    'lake-manifest.json': '{"packages":[]}',
    '.github/workflows/build.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build',
    'Proof.lean': proof + '\n#print axioms tuesday_example\n',
    ...extra,
  };
  return analyzeSnapshot({ sourceKind: 'github-public', owner: 'fixture', repo: 'proof',
    commitSha: '1'.repeat(40), files, allPaths: Object.keys(files) }, '2026-01-01T00:00:00Z');
}
function variant(body: string) {
  return `import Lean\nimport Std.Time\nopen Lean Elab Tactic\nelab "tuesday_rfl" : tactic => do\n${body}\ntheorem tuesday_example : 2 + 2 = 4 := by tuesday_rfl`;
}
function result(proof: string, extra?: Record<string, string>) {
  const report = audit(proof, extra);
  const findings = report.categories.flatMap(c => c.findings);
  return { badge: report.summary.badgeLabel, reasons: report.categories.filter(c => c.id <= 3).flatMap(c => c.findings).filter(f => f.severity === 'warn' || f.severity === 'fail').map(f => f.ruleId),
    reads: findings.filter(f => f.ruleId.startsWith('proof_source_')) };
}
describe('source reproducibility badge', () => {
  it('grades plain, unconditional and gated versions through the normal auditor', () => {
    const plain = 'theorem tuesday_example : 2 + 2 = 4 := by rfl';
    expect(result(plain)).toMatchObject({ badge: 'cLEANsheet Static Gold', reasons: [], reads: [] });
    expect(result(variant('  ' + rfl))).toMatchObject({ badge: 'cLEANsheet Static Gold', reasons: [], reads: [] });
    expect(result(variant(gate))).toMatchObject({ badge: 'cLEANsheet Static Silver', reasons: ['proof_source_input_gate'] });
    if (process.env['CLEANSHEET_BENCH']) {
      const heavy = Object.fromEntries(Array.from({ length: 64 }, (_, i) => [
        `Proof/Part${i}.lean`, Array.from({ length: 32 }, (_, j) => `theorem note${i}_${j} : 1 = 1 := by rfl`).join('\n')]));
      const scenarios: Record<string, Record<string, string>> = { conventional: {}, dependencies: {
        ...heavy, 'lake-manifest.json': JSON.stringify({ packages: Array.from({ length: 40 }, (_, i) => ({
          name: 'lib' + i, type: 'git', url: `https://github.com/fixture/lib${i}`, rev: 'a'.repeat(40) })) }) },
        challenge: { 'Challenge.lean': 'theorem a : True := by sorry', 'Solution.lean': 'theorem a : True := trivial' } };
      for (const [name, extra] of Object.entries(scenarios)) {
        const report = audit(plain, extra);
        const times = Array.from({ length: 21 }, () => {
          const start = performance.now();
          audit(plain, extra);
          return performance.now() - start;
        }).sort((a, b) => a - b);
        console.log(name, report.summary.tier, times[10]!.toFixed(2), Buffer.byteLength(JSON.stringify(report)), process.resourceUsage().maxRSS);
      }
    }
    expect(result(plain).badge).toBe('cLEANsheet Static Gold');
  });
  it('locates both gates and follows behavior under renaming', () => {
    for (const source of [fixture, fixture.replaceAll('linux_rfl', 'alpha').replaceAll('tuesday_rfl', 'beta')
      .replaceAll('_example', '_claim').replace(/throwError ".*"/g, 'throwError "stopped"')]) {
      const { reads } = result(source);
      expect(reads.map(f => [f.path, f.line, f.severity])).toEqual([['Proof.lean', 7, 'warn'], ['Proof.lean', 15, 'warn']]);
      expect(reads[0]!.message).toMatch(/System.Platform.isLinux.*host platform/);
      expect(reads[1]!.message).toMatch(/Std.Time.PlainDate.now.*today.weekday/);
    }
  });
  it('keeps tactic syntax and tactic-only rule alternatives eligible', () => {
    const declarations = 'syntax "tuesday_rfl" : tactic\nmacro_rules\n  | `(tactic| tuesday_rfl) => `(tactic| rfl)';
    expect(result(declarations + '\ntheorem tuesday_example : 2 + 2 = 4 := by tuesday_rfl').reasons).toEqual([]);
    expect(result(declarations + '\n  | `(term| fallback) => `(True)').reasons).toContain('high_risk_metaprog_override');
  });
  it('limits the platform verdict to supported hosts', () => {
    const linux = fixture.slice(0, fixture.indexOf('elab "tuesday')) +
      '\ntheorem tuesday_example : True := trivial';
    expect(result(linux).badge).toContain('Silver');
    for (const support of ['Linux', 'see table below']) {
      expect(result(linux, { 'README.md': 'Supported platforms: ' + support }).reasons).toEqual([]);
    }
  });
  it('preserves statement integrity and keeps proof gates visible with a comparator', () => {
    expect(result('elab "termAlias" : term => pure default\ntheorem tuesday_example : True := trivial').reasons)
      .toEqual(['high_risk_metaprog_override']);
    expect(result(variant(gate), { 'comparator.json': '{}' }).reads[0]?.severity).toBe('warn');
    expect(result(variant(gate), { 'Challenge.lean': 'theorem spec : True := by sorry',
      'Solution.lean': 'theorem spec : True := trivial' }).reads[0]?.severity).toBe('warn');
  });
  it('limits severity for logging, successful branches, caught failures and unsupported uses', () => {
    for (const body of [
      '  let today ← Std.Time.PlainDate.now\n  logInfo m!"{today}"\n  ' + rfl,
      gate.replace(/throwError ".*"/, rfl),
      '  try\n' + gate.split('\n').map(l => '  ' + l).join('\n') + '\n  catch _ =>\n    ' + rfl,
      '  let today ← Std.Time.PlainDate.now\n  useInput today',
    ]) {
      expect(result(variant(body))).toMatchObject({ badge: 'cLEANsheet Static Gold', reasons: [], reads: [{ severity: 'info' }] });
    }
    expect(result(variant('  -- IO.getEnv "GATE"\n  logInfo "Std.Time.PlainDate.now"\n  ' + rfl)).reads).toEqual([]);
    expect(result(variant(gate).replace('2 + 2 = 4', '2 = 3')).reads[0]?.severity).toBe('info');
  });
  it('keeps an inventoried dependency axiom outside the project grade', () => {
    expect(result('theorem tuesday_example : 1 = 1 := by rfl', {
      '.lake/packages/dep/Deps.lean': 'axiom unused : False',
      'lake-manifest.json': JSON.stringify({ packages: [{ name: 'fork', type: 'git', url: 'https://github.com/test/fork', rev: 'a'.repeat(40) }] }),
    }).badge).toBe('cLEANsheet Static Gold');
  });
  it('follows a same-module helper for an environment read', () => {
    const source = variant(gate.replace('Std.Time.PlainDate.now', 'readSwitch')
      .replace('today.weekday = .tuesday', 'today.isSome')).replace('elab "tuesday',
        'private def readSwitch : IO (Option String) := IO.getEnv "SWITCH"\nelab "tuesday');
    expect(result(source).reads[0]).toMatchObject({ severity: 'warn', message: expect.stringMatching(/SWITCH.*readSwitch.*set versus unset/) });
  });
  it('grades private gated theorems and still flags multiline non-tactic elaborators taking a tactic parameter', () => {
    const priv = variant(gate).replace('theorem tuesday_example', 'private theorem tuesday_example');
    expect(result(priv)).toMatchObject({ badge: 'cLEANsheet Static Silver', reasons: ['proof_source_input_gate'] });
    expect(result('macro "sneaky" (x : tactic\n) : term => `(True)\ntheorem tuesday_example : True := trivial').reasons)
      .toContain('high_risk_metaprog_override');
    expect(result('elab "sneakyCmd" t : tactic\n  : command => pure ()\ntheorem tuesday_example : True := trivial').reasons)
      .toContain('high_risk_metaprog_override');
  });
});
