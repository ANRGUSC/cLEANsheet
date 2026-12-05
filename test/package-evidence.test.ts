import { describe, expect, it } from 'vitest';
import { analyzeSnapshot, formatReportMarkdown, type RepoSnapshot } from '../src/core';

const url = 'https://github.com/google-deepmind/formal-papers.git';
const rev = '73c76b4ba5589d4214cc55baeacc7d3984d29c86';
const config = [
  'name = "toy"', 'defaultTargets = ["Proofs"]', '[[require]]', 'name = "PaperLib"',
  'git = "' + url + '"', 'rev = "v4.36.0"', '[[lean_lib]]', 'name = "Proofs"',
  'roots = []', 'globs = ["Papers.Toy.+"]',
].join('\n');
const lock = JSON.stringify({ packages: [{
  name: 'PaperLib', type: 'git', url, rev, inputRev: 'v4.36.0', inherited: false,
}] });
const manifest = 'status:\n  axioms: [propext, Classical.choice, Quot.sound]\nautomation:\n  methods:\n    - method: autonomous';
const files = {
  'lean-toolchain': 'leanprover/lean4:v4.36.0', 'lakefile.toml': config,
  'lake-manifest.json': lock, 'formalization.yaml': manifest,
  'Papers/Toy/Main.lean': 'theorem sample : True := trivial',
};
function audit(overrides: Record<string, string> = {}, extra: Partial<RepoSnapshot> = {}) {
  const inputs = { ...files, ...overrides };
  return analyzeSnapshot({ sourceKind: 'local-zip', owner: 'reviewer', repo: 'toy',
    commitSha: 'a'.repeat(40), files: inputs, allPaths: Object.keys(inputs), ...extra });
}
const ids = (r: ReturnType<typeof audit>) => r.categories.flatMap(c => c.findings.map(f => f.ruleId));

describe('package-scoped static evidence', () => {
  it('recognizes the pinned downstream command and explicit automation without a model name', () => {
    const report = audit();
    expect(report.summary.badgeLabel).toBe('cLEANsheet Static Gold');
    expect(report.summary.goldEvidence.join(' ')).toContain('lake exe axioms --root Papers');
    expect(ids(report)).toContain('missing_ci_build');
    expect(ids(report)).not.toContain('missing_ai_disclosure');
    expect(ids(report)).toContain('author_reported_axioms');
    expect(formatReportMarkdown(report)).toContain(report.summary.decisionReasons![0]!);
  });

  it.each([
    ['upstream URL mismatch', { 'lake-manifest.json': lock.replace(url, url + '/fork') }],
    ['upstream revision mismatch', { 'lake-manifest.json': lock.replace(rev, 'e'.repeat(40)) }],
    ['lockfile-only dependency', { 'lakefile.toml': config.replace('[[require]]', '[[other]]') }],
    ['default target outside Papers', { 'lakefile.toml': config.replace('Papers.Toy.+', 'PaperLib.+') }],
    ['local executable shadows dependency', { 'lakefile.toml': config + '\n[[lean_exe]]\nname = "axioms"' }],
    ['another owned module outside target', { 'Other.lean': 'theorem other : True := trivial' }],
    ['empty target', { 'Papers/Toy/Main.lean': '-- metadata only' }],
    ['malformed author report', { 'formalization.yaml': 'status: [}' }],
    ['absent axiom list', { 'formalization.yaml': 'automation: {}' }],
  ] as Array<[string, Record<string, string>]>)('withholds shared credit for %s', (_, patch) => {
    expect(audit(patch).summary.goldEvidence).toEqual([]);
  });

  it('keeps missing blobs and reported placeholders visible', () => {
    expect(audit({}, { failedFetches: [{ path: 'Papers/Toy/Main.lean', reason: 'oversized' }] }).summary.tier).toBe('Silver');
    expect(audit({ 'formalization.yaml': manifest.replace('  axioms:', '  sorry_count: 1\n  axioms:') }).summary.tier).toBe('Silver');
  });

  it('keeps the additional assumption above every Gold route and below an actual blocker', () => {
    const extra = { 'formalization.yaml': manifest.replace('Quot.sound]', 'Quot.sound, External.fact]'),
      '.github/workflows/ci.yml': 'steps:\n  - run: lake build' };
    const report = audit(extra);
    expect(report.summary.goldEvidence).toContain('CI: lake build');
    expect(report.summary.tier).toBe('Silver');
    expect(report.summary.decisionReasons?.join(' ')).toContain('External.fact');
    expect(audit({ ...extra, 'Papers/Toy/Main.lean': 'theorem sample : True := by sorry' }).summary.tier).toBe('Bronze');
  });

  it('reports qualified proof references independently of the author list', () => {
    const head = 'import PaperLib.NumberTheory.ExponentialEquation.Catalan\n';
    const main = 'theorem sample := Nat.mihailescu_catalan';
    const report = audit({ 'Papers/Toy/Main.lean': head + main });
    const ref = report.categories[0]!.findings.find(f => f.ruleId === 'imported_assumption_reference');
    expect(report.summary.tier).toBe('Silver');
    expect(ref).toMatchObject({ path: 'Papers/Toy/Main.lean', line: 2 });
    expect(ref?.message).toContain('absent from the package axiom report');
    const unused = head + files['Papers/Toy/Main.lean'] + '\n-- := Nat.mihailescu_catalan\n#check " := Nat.mihailescu_catalan "';
    expect(audit({ 'Papers/Toy/Main.lean': unused }).summary.tier).toBe('Gold');
  });

  it('tests independent alternatives without requiring a publisher manifest', () => {
    const noReport = { 'formalization.yaml': '' };
    for (const script of ['-- empty', '#print axioms True.intro', '-- #print axioms sample']) {
      expect(audit({ ...noReport, 'Audit.lean': script }).summary.tier).toBe('Silver');
    }
    expect(audit({ ...noReport, 'Audit.lean': 'import Papers.Toy.Main\n#print axioms sample' }).summary.tier).toBe('Gold');
    expect(audit({ ...noReport, '.github/workflows/ci.yml': 'steps:\n  - run: lake build' }).summary.tier).toBe('Gold');
  });

  it('uses the source column in tables and preserves unresolved file references', () => {
    const citation = (row: string) => audit({ 'README.md': '| Source | Lean |\n| --- | --- |\n' + row });
    const labeled = citation('| `thm:main` | `sample` |');
    expect(ids(labeled)).toContain('paper_declaration_reference');
    const contextual = citation('| Section 3, Theorem 1 | `sample` |');
    expect(contextual.categories[5]!.findings.find(f => f.ruleId === 'paper_declaration_reference')?.message)
      .toContain('Theorem 1 is listed with sample');
    expect(ids(citation('| Proposition 1 and Proposition 2 | `sample` |'))).toContain('unresolved_correspondence_table');
    expect(ids(citation('| Theorem 1 | `Main.lean` |'))).toContain('unresolved_correspondence_table');
  });

  it('leaves ambiguous mappings and witness relevance for review', () => {
    const code = 'theorem sample : True := trivial\nexample : ∃ n : Nat, n = 0 := ⟨0,rfl⟩';
    const check = (doc: string) => audit({ 'README.md': doc, 'Papers/Toy/Main.lean': code });
    expect(ids(check('Theorem 1 is proved by `sample`'))).toContain('paper_declaration_reference');
    expect(ids(check('Theorem 1 and Theorem 2 refer to `sample`'))).toContain('missing_correspondence_table');
    const headings = check('# Scope\n\n# Theorem 1\n');
    expect(ids(headings)).toContain('missing_scope_note');
    expect(ids(headings)).toContain('witness_candidate');
    expect(headings.summary.tier).toBe('Gold');
  });

  it('aligns remediation priorities with Gold routes and surfaces P1 fixes for package assumptions', () => {
    const goldReport = audit();
    expect(goldReport.remediation.find(r => r.id === 'add-github-ci')?.priority).toBe('P2');
    expect(goldReport.remediation.find(r => r.id === 'resolve-package-assumptions')).toBeUndefined();

    const noGold = audit({ 'formalization.yaml': '' });
    expect(noGold.summary.tier).toBe('Silver');
    expect(noGold.remediation.find(r => r.id === 'add-github-ci')?.priority).toBe('P1');
    expect(noGold.remediation.find(r => r.id === 'add-axiom-audit')?.priority).toBe('P1');

    const extraAxiom = audit({ 'formalization.yaml': manifest.replace('Quot.sound]', 'Quot.sound, External.fact]') });
    expect(extraAxiom.remediation.find(r => r.id === 'resolve-package-assumptions')?.priority).toBe('P1');

    const sorryManifest = audit({ 'formalization.yaml': manifest.replace('  axioms:', '  sorry_count: 2\n  axioms:') });
    expect(sorryManifest.remediation.find(r => r.id === 'resolve-author-reported-sorry')?.priority).toBe('P1');
  });

  it('indexes attributed declarations, nested namespaces, and _root_ #print axioms targets', () => {
    const noReport = { 'formalization.yaml': '' };
    const lean = [
      'namespace Outer.Inner',
      '@[simp] theorem attr_thm : True := trivial',
      'end Inner',
      'theorem outer_thm : True := trivial',
      'end Outer',
    ].join('\n');
    expect(
      audit({ ...noReport, 'Papers/Toy/Main.lean': lean, 'Audit.lean': '#print axioms Outer.Inner.attr_thm' }).summary.tier,
    ).toBe('Gold');
    expect(
      audit({ ...noReport, 'Papers/Toy/Main.lean': lean, 'Audit.lean': '#print axioms _root_.Outer.outer_thm' }).summary.tier,
    ).toBe('Gold');
    expect(
      audit({ ...noReport, 'Papers/Toy/Main.lean': lean, 'Audit.lean': '#print axioms Inner.attr_thm' }).summary.tier,
    ).toBe('Gold');
    const docHit = audit({
      ...noReport,
      'Papers/Toy/Main.lean': lean,
      'README.md': '| # | Paper Claim | Lean |\n| --- | --- | --- |\n| 1 | Theorem 2 | `Inner.attr_thm` |',
    });
    expect(ids(docHit)).toContain('paper_declaration_reference');
  });

  it('does not treat unrelated command tables as unresolved correspondence tables and keeps Bronze reasons readable', () => {
    const cmdTable = audit({
      'README.md': '| Command | Usage |\n| --- | --- |\n| Build | Run `lake build` |',
    });
    expect(ids(cmdTable)).toContain('missing_correspondence_table');
    expect(ids(cmdTable)).not.toContain('unresolved_correspondence_table');

    const bronze = audit({ 'Papers/Toy/Main.lean': 'theorem sample : True := by sorry' });
    expect(bronze.summary.tier).toBe('Bronze');
    expect(bronze.summary.decisionReasons?.join(' ')).toContain('unresolved sorry');
    expect(bronze.summary.decisionReasons?.join(' ')).not.toContain('sorry in library');
  });
});
