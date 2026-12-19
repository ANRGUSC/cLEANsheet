import { describe, expect, it } from 'vitest';
import { analyzeSnapshot, extractAllSignals, formatReportMarkdown, resolveScopedWorkspace, type RepoSnapshot } from '../src/core';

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
      '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build' };
    const report = audit(extra);
    expect(report.summary.goldEvidence).toContain('CI: lake build (configured)');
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
    expect(audit({ ...noReport, '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build' }).summary.tier).toBe('Gold');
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

  it('clarifies alternative Gold routes when both CI and axiom audit are missing', () => {
    const noGold = audit({ 'formalization.yaml': '' });
    const ciItem = noGold.remediation.find(r => r.id === 'add-github-ci');
    const auditItem = noGold.remediation.find(r => r.id === 'add-axiom-audit');
    expect(ciItem?.summary).toContain('Either route can supply the missing Gold evidence.');
    expect(auditItem?.summary).toContain('Either route can supply the missing Gold evidence.');

    const withShared = audit();
    expect(withShared.remediation.find(r => r.id === 'add-github-ci')?.summary).not.toContain(
      'Either route can supply the missing Gold evidence.',
    );
  });

  it('flags unreviewed checker revisions without blocking independent Gold routes', () => {
    const newerRev = 'e'.repeat(40);
    const unreviewedLock = lock.replace(rev, newerRev);
    const withheld = audit({ 'lake-manifest.json': unreviewedLock });
    expect(withheld.summary.tier).toBe('Silver');
    expect(withheld.summary.goldEvidence).toEqual([]);
    const note = withheld.categories[0]!.findings.find(f => f.ruleId === 'unreviewed_checker_revision');
    expect(note?.severity).toBe('info');
    expect(note?.message).toContain('PaperLib');
    expect(note?.message).toContain(newerRev.slice(0, 12));

    const viaCi = audit({
      'lake-manifest.json': unreviewedLock,
      '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build',
    });
    expect(viaCi.summary.tier).toBe('Gold');
    expect(ids(viaCi)).toContain('unreviewed_checker_revision');
  });

  it('catches dot-notation and short-name megatheorem calls under direct import while keeping negative controls Gold', () => {
    const cases: Array<[string, string, string]> = [
      [
        'PaperLib.GroupTheory.Coset.ConjugateCoset',
        'theorem sample (h : True) : True := by\n  exact h.isSolvable_of_forall_mem_isConj_mul',
        'Subgroup.isSolvable_of_forall_mem_isConj_mul',
      ],
      [
        'PaperLib.Combinatorics.InfiniteMatching.AharoniKonig',
        'theorem sample (hG : True) : True := by\n  obtain _ := hG.exists_isMatching_isVertexCover\n  trivial',
        'SimpleGraph.IsBipartite.exists_isMatching_isVertexCover',
      ],
      [
        'PaperLib.Combinatorics.SymmetricFunction.BoxPartition.SymmetricPlanePartition',
        'open PaperLib.MultidimYoungDiagram\ntheorem sample : True := by\n  simpa using koutschanKauersZeilberger_qTSPP',
        'PaperLib.MultidimYoungDiagram.koutschanKauersZeilberger_qTSPP',
      ],
    ];
    for (const [mod, body, expected] of cases) {
      const report = audit({ 'Papers/Toy/Main.lean': `import ${mod}\n${body}` });
      expect(report.summary.tier).toBe('Silver');
      const ref = report.categories[0]!.findings.find(f => f.ruleId === 'imported_assumption_reference');
      expect(ref?.message).toContain(expected);
      expect(ref?.message).toContain('manifest/source discrepancy');
    }

    // Negative controls: import alone, comments/strings/#check, local same-name decl, or no direct import
    const mod = 'PaperLib.Combinatorics.SymmetricFunction.BoxPartition.SymmetricPlanePartition';
    const negativeSamples = [
      `import ${mod}\ntheorem sample : True := trivial`,
      `import ${mod}\n-- koutschanKauersZeilberger_qTSPP\n#check koutschanKauersZeilberger_qTSPP\ntheorem sample : True := trivial`,
      `import ${mod}\ntheorem koutschanKauersZeilberger_qTSPP : True := trivial\ntheorem sample : True := koutschanKauersZeilberger_qTSPP`,
      'theorem sample : True := by\n  exact koutschanKauersZeilberger_qTSPP',
    ];
    for (const src of negativeSamples) {
      const report = audit({ 'Papers/Toy/Main.lean': src });
      expect(report.summary.tier).toBe('Gold');
      expect(ids(report)).not.toContain('imported_assumption_reference');
    }
  });

  it('applies one root-README ownership rule across correspondence, scope, and AI disclosure under --subdir', () => {
    const baseRootReadme = [
      '# Paper',
      '| Paper Claim | Lean |',
      '| --- | --- |',
      '| Theorem 1 | `main_thm` |',
      'Scope: finite cases only. Developed with Claude assistance.',
    ].join('\n');

    // Single-paper repo with Lean code in `lean/` -> root README applies uniformly
    const singlePaper = analyzeSnapshot({
      sourceKind: 'local-zip',
      owner: 'lab',
      repo: 'single-paper',
      commitSha: 'a'.repeat(40),
      subdir: 'lean',
      allPaths: [
        'README.md',
        'lean/lean-toolchain',
        'lean/lakefile.toml',
        'lean/lake-manifest.json',
        'lean/Main.lean',
      ],
      files: {
        'README.md': baseRootReadme,
        'lean/lean-toolchain': 'leanprover/lean4:v4.36.0',
        'lean/lakefile.toml': 'name = "p"\ndefaultTargets = ["Main"]\n[[lean_lib]]\nname = "Main"',
        'lean/lake-manifest.json': JSON.stringify({ packages: [] }),
        'lean/Main.lean': 'theorem main_thm : True := trivial',
      },
    });
    expect(ids(singlePaper)).toContain('paper_declaration_reference');
    expect(ids(singlePaper)).not.toContain('missing_scope_note');
    expect(ids(singlePaper)).not.toContain('missing_ai_disclosure');

    // Staged multi-paper snapshot (no siblings visible) -> unrelated root README does not leak
    const stagedMulti = analyzeSnapshot({
      sourceKind: 'local-zip',
      owner: 'google-deepmind',
      repo: 'formal-papers-2026',
      commitSha: 'a'.repeat(40),
      subdir: 'arxiv/2608.06810',
      allPaths: [
        'README.md',
        'arxiv/2608.06810/lean-toolchain',
        'arxiv/2608.06810/lakefile.toml',
        'arxiv/2608.06810/lake-manifest.json',
        'arxiv/2608.06810/formalization.yaml',
        'arxiv/2608.06810/Papers/Main.lean',
      ],
      files: {
        'README.md': baseRootReadme,
        'arxiv/2608.06810/lean-toolchain': 'leanprover/lean4:v4.36.0',
        'arxiv/2608.06810/lakefile.toml': 'name = "p"\ndefaultTargets = ["Main"]\n[[lean_lib]]\nname = "Main"',
        'arxiv/2608.06810/lake-manifest.json': JSON.stringify({ packages: [] }),
        'arxiv/2608.06810/formalization.yaml': 'status:\n  axioms: [propext]',
        'arxiv/2608.06810/Papers/Main.lean': 'theorem main_thm : True := trivial',
      },
    });
    expect(ids(stagedMulti)).toContain('missing_readme');
    expect(ids(stagedMulti)).toContain('missing_ai_disclosure');
    expect(ids(stagedMulti)).not.toContain('paper_declaration_reference');

    // Multi-paper root README explicitly applying to all packages or the selected paper DOES apply
    const multiAll = analyzeSnapshot({
      sourceKind: 'local-zip',
      owner: 'google-deepmind',
      repo: 'formal-papers-2026',
      commitSha: 'a'.repeat(40),
      subdir: 'arxiv/2608.06810',
      allPaths: [
        'README.md',
        'arxiv/2608.06810/lean-toolchain',
        'arxiv/2608.06810/lakefile.toml',
        'arxiv/2608.06810/lake-manifest.json',
        'arxiv/2608.06810/formalization.yaml',
        'arxiv/2608.06810/Papers/Main.lean',
      ],
      files: {
        'README.md': 'All formalizations in this repository are AI-assisted with Claude. All packages limit their scope to the main results.',
        'arxiv/2608.06810/lean-toolchain': 'leanprover/lean4:v4.36.0',
        'arxiv/2608.06810/lakefile.toml': 'name = "p"\ndefaultTargets = ["Main"]\n[[lean_lib]]\nname = "Main"',
        'arxiv/2608.06810/lake-manifest.json': JSON.stringify({ packages: [] }),
        'arxiv/2608.06810/formalization.yaml': 'status:\n  axioms: [propext]',
        'arxiv/2608.06810/Papers/Main.lean': 'theorem main_thm : True := trivial',
      },
    });
    expect(ids(multiAll)).not.toContain('missing_readme');
    expect(ids(multiAll)).not.toContain('missing_scope_note');
    expect(ids(multiAll)).not.toContain('missing_ai_disclosure');
  });

  it('attributes only scoped evidence from a shared README and retains original line numbers', () => {
    const subdir = 'arxiv/2410.02393';
    const claims = [
      'Scope: finite groups only. AI-assisted proofs use additional axioms.',
      '| Theorem 1 | `paper_result` |',
    ];
    function scan(lines: string[], siblings = false) {
      const files = {
        'README.md': lines.join('\n'),
        [subdir + '/formalization.yaml']: 'status: {}',
        [subdir + '/lakefile.toml']: 'name = "toy"',
        [subdir + '/Proof.lean']: 'theorem paper_result : True := trivial',
      };
      const allPaths = Object.keys(files);
      if (siblings) allPaths.push('arxiv/2407.10682/lakefile.toml');
      const snapshot: RepoSnapshot = { sourceKind: 'local-zip', owner: 'lab', repo: 'papers',
        commitSha: 'a'.repeat(40), subdir, files, allPaths };
      return extractAllSignals(snapshot, resolveScopedWorkspace(snapshot)).provenance;
    }
    for (const siblings of [false, true]) {
      for (const label of ['For arxiv/2410.02393.', 'For arxiv/2410.02393:', '## arxiv/2410.02393', 'For all packages in this repository.']) {
        const p = scan(['# Index', '', label, ...claims], siblings);
        expect(p).toMatchObject({ hasReadme: true, hasScopeNote: true, hasAiDisclosureInReadme: true,
          readmeDisclosesAxioms: true, mapping: { path: 'README.md', line: 5 } });
      }
      for (const foreign of ['arxiv/2407.10682', 'arxiv/2410.023930', 'arxiv/2410.02393.extra']) {
        const p = scan(['All packages use Lean.', '', 'For ' + foreign + ' only:', ...claims], siblings);
        expect(p).toMatchObject({ hasReadme: true, hasScopeNote: false, hasAiDisclosureInReadme: false,
          readmeDisclosesAxioms: false, hasCorrespondenceTable: false });
        expect(p.unresolvedTable).toBeUndefined();
      }
      expect(scan(['All packages use Lean. Another paper used AI-assisted proofs.'], siblings).hasAiDisclosureInReadme).toBe(false);
      const sections = scan(['## arxiv/2410.02393', claims[1]!, '## arxiv/2407.10682', claims[0]!], siblings);
      expect(sections).toMatchObject({ mapping: { line: 2 }, hasAiDisclosureInReadme: false, readmeDisclosesAxioms: false });
    }
  });
});
