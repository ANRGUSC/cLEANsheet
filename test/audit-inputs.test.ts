import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { analyzeSnapshot, buildDynamicBadgeEndpointJson, buildShieldsBadgeMarkdown, formatReportMarkdown } from '../src/core';
import { parseCliArgs } from '../v2/cli/index';
import { DEFAULT_MAX_READ_BYTES, MAX_ALLOWED_READ_BYTES, runLocalStaticAudit } from '../v2/cli/snapshot-fs';

describe('local audit inputs and evidence', () => {
  let dir: string;
  function write(file: string, content: string) {
    const dest = path.join(dir, file);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, content);
  }
  const audit = (requestedTheorems?: string[]) => runLocalStaticAudit({ repoDir: dir, requestedTheorems }).report;
  const template = (names?: string[]) => audit(names).remediation.find(r => r.id === 'add-axiom-audit')!.template!.content;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cleansheet-audit-'));
    write('lean-toolchain', 'leanprover/lean4:v4.14.0\n');
    write('lakefile.toml', 'name="Demo"\nsrcDir="src"\ndefaultTargets=["Demo"]\n[[lean_lib]]\nname="Demo"\n');
    write('src/Demo/Results.lean', 'namespace Paper\ntheorem result : True := True.intro\nend Paper\n');
    write('src/Demo/Helpers.lean', 'namespace Helpers\ntheorem result : True := True.intro\nprivate theorem hidden : True := True.intro\nend Helpers\n');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('discloses a file over the CLI limit in the scorecard and emits amber Incomplete scan badges', () => {
    const tail = '\naxiom marker : True\n';
    const atLimit = '--' + 'x'.repeat(DEFAULT_MAX_READ_BYTES - 2 - tail.length) + tail;
    write('src/Demo/Large.lean', atLimit);
    expect(audit().categories[0]!.metrics.customAxiomCount).toBe(1);
    write('src/Demo/Large.lean', atLimit + '\n');
    const r = audit();
    expect(r.target.maxReadBytes).toBe(DEFAULT_MAX_READ_BYTES);
    expect(r.summary).toMatchObject({ ownedLeanFiles: 3, scannedLeanFiles: 2, incompleteScan: true, failedFetchCount: 1 });
    expect(r.summary.skippedFiles).toEqual([{ path: 'src/Demo/Large.lean', reason: expect.stringContaining('1500001') }]);
    expect(r.summary.badgeLabel).toContain('Provisional');
    expect(buildDynamicBadgeEndpointJson(r)).toEqual({
      schemaVersion: 1,
      label: 'cLEANsheet Static',
      message: 'Incomplete scan',
      color: 'D97706',
    });
    const shieldsMd = buildShieldsBadgeMarkdown(r);
    expect(shieldsMd).toContain('Incomplete%20scan-D97706');
    expect(shieldsMd).toContain('cLEANsheet Static: Incomplete scan');
    const md = formatReportMarkdown(r);
    expect(md).toContain('Provisional Static');
    expect(md).toContain('src/Demo/Large.lean');
    expect(md).toContain('1,500,000 bytes');

    // Raising the bounded read limit recovers full coverage, detects the axiom, and updates the fingerprint.
    const raised = runLocalStaticAudit({ repoDir: dir, commitSha: 'a'.repeat(40), maxReadBytes: 1_600_000 }).report;
    expect(raised.target.maxReadBytes).toBe(1_600_000);
    expect(raised.target.auditInputSha256).not.toBe(r.target.auditInputSha256);
    expect(raised.summary).toMatchObject({ ownedLeanFiles: 3, scannedLeanFiles: 3, incompleteScan: false, failedFetchCount: 0 });
    expect(raised.categories[0]!.metrics.customAxiomCount).toBe(1);

    // CLI and API enforce the bounded per-file read limit.
    expect(parseCliArgs(['static', dir, '--max-read-bytes', '2000000']).maxReadBytes).toBe(2_000_000);
    expect(() => parseCliArgs(['static', dir, '--max-read-bytes', '0'])).toThrow(/max-read-bytes|maxReadBytes/i);
    expect(() => parseCliArgs(['static', dir, '--max-read-bytes', String(MAX_ALLOWED_READ_BYTES + 1)])).toThrow(/maxReadBytes/i);
    expect(() => parseCliArgs(['static', dir, '--max-read-bytes', 'abc'])).toThrow(/max-read-bytes/i);
    expect(() => runLocalStaticAudit({ repoDir: dir, maxReadBytes: MAX_ALLOWED_READ_BYTES + 1 })).toThrow(/maxReadBytes/i);
  });

  it('tracks verdict inputs independently of a supplied Git revision', () => {
    const initial = audit().target;
    expect(initial.auditInputSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(audit().target.auditInputSha256).toBe(initial.auditInputSha256);
    rmSync(path.join(dir, 'lean-toolchain'));
    expect(audit().target.commitSha).not.toBe(initial.commitSha);
    write('lean-toolchain', 'leanprover/lean4:v4.14.0\n');
    expect(audit().target.auditInputSha256).toBe(initial.auditInputSha256);
    for (const file of ['lakefile.toml', 'lake-manifest.json', 'README.md', '.github/workflows/ci.yml']) {
      const before = audit().target.auditInputSha256;
      write(file, '# changed\n');
      const pinned = runLocalStaticAudit({ repoDir: dir, commitSha: 'a'.repeat(40) }).report.target;
      expect(pinned.commitSha).toBe('a'.repeat(40));
      expect(pinned.auditInputSha256).not.toBe(before);
    }
  });

  it('uses the selected or paper-mapped theorem with its defining module', () => {
    const selected = template(['Paper.result']);
    expect(selected).toContain('import Demo.Results');
    expect(selected).toContain('#print axioms Paper.result');
    expect(selected).not.toContain('Helpers');
    expect(template(['result'])).not.toContain('#print axioms');
    expect(template(['Helpers.hidden'])).not.toContain('#print axioms');
    expect(template()).toContain('Sample theorems');
    write('README.md', '| Theorem 1 | `Paper.result` |\n');
    expect(template()).toContain('documented paper-to-Lean correspondence');
    expect(template()).not.toContain('Helpers.result');
    write('src/Demo/ExistingAudit.lean', 'import Demo.Helpers\n#print axioms Helpers.result\n');
    expect(audit(['Paper.result']).requestedAxiomAudit).toBe(selected);
  });

  it('targets a mapped theorem even when a correspondence table lists a definition first', () => {
    write(
      'src/Demo/Results.lean',
      'namespace Paper\ndef myDef : Nat := 1\ntheorem result : True := True.intro\nend Paper\n',
    );
    write(
      'README.md',
      ['| Claim | Lean |', '| --- | --- |', '| Definition 1 | `Paper.myDef` |', '| Theorem 1 | `Paper.result` |'].join('\n'),
    );
    const tpl = template();
    expect(tpl).toContain('documented paper-to-Lean correspondence');
    expect(tpl).toContain('import Demo.Results');
    expect(tpl).toContain('#print axioms Paper.result');

    // Definition-only correspondence table falls back to labeled sample theorems rather than failing.
    write('README.md', '| Definition 1 | `Paper.myDef` |\n');
    const fallback = template();
    expect(fallback).toContain('Sample theorems');
    expect(fallback).toContain('#print axioms Paper.result');
  });

  it('handles lakefile.lean srcDir comments, module-system scoping, and subdir/theorem normalization', () => {
    rmSync(path.join(dir, 'lakefile.toml'));
    rmSync(path.join(dir, 'src'), { recursive: true, force: true });
    write('lakefile.lean', '-- default srcDir is package root\nimport Lake\nopen Lake DSL\npackage Demo\nlean_lib Demo\n');
    write(
      'Demo/Results.lean',
      [
        'namespace Paper',
        'def usesVar (module : Nat) : Nat :=',
        '  module',
        '@[my_attr private] theorem result : True := True.intro',
        'end Paper',
      ].join('\n'),
    );
    write(
      'Demo/Mod.lean',
      ['module', 'theorem hiddenInModule : True := True.intro', 'public theorem visibleInModule : True := True.intro'].join('\n'),
    );
    const selected = template(['  Paper.result  ', 'visibleInModule', 'hiddenInModule']);
    expect(selected).toContain('import Demo.Results');
    expect(selected).toContain('import Demo.Mod');
    expect(selected).toContain('#print axioms Paper.result');
    expect(selected).toContain('#print axioms visibleInModule');
    expect(selected).not.toContain('#print axioms hiddenInModule');
    expect(audit(['   ']).requestedAxiomAudit).toBeUndefined();

    const a = runLocalStaticAudit({ repoDir: dir, subdir: 'Demo' }).report.target.auditInputSha256;
    const b = runLocalStaticAudit({ repoDir: dir, subdir: 'Demo/' }).report.target.auditInputSha256;
    expect(a).toBe(b);
  });

  it('keeps wildcard mega-repo skips compact and caps Markdown skipped-file lists', () => {
    const ownedPaths = Array.from({ length: 30 }, (_, i) => `Demo/Mod${i}.lean`);
    const wildcardReport = analyzeSnapshot({
      sourceKind: 'github-public',
      owner: 'org',
      repo: 'mega',
      commitSha: 'b'.repeat(40),
      allPaths: ['lean-toolchain', 'lakefile.toml', ...ownedPaths],
      files: { 'lean-toolchain': 'leanprover/lean4:v4.14.0\n', 'lakefile.toml': 'name = "Demo"\n' },
      failedFetches: [{ path: '*', reason: 'Mega-repo cap exceeded' }],
    });
    expect(wildcardReport.summary.incompleteScan).toBe(true);
    expect(wildcardReport.summary.ownedLeanFiles).toBe(30);
    expect(wildcardReport.summary.scannedLeanFiles).toBe(0);
    expect(wildcardReport.summary.failedFetchCount).toBe(1);
    expect(wildcardReport.summary.skippedFiles).toEqual([{ path: '*', reason: 'Mega-repo cap exceeded' }]);

    const manySkipped = analyzeSnapshot({
      sourceKind: 'github-public',
      owner: 'org',
      repo: 'rate-limited',
      commitSha: 'c'.repeat(40),
      allPaths: ['lean-toolchain', 'lakefile.toml', ...ownedPaths],
      files: { 'lean-toolchain': 'leanprover/lean4:v4.14.0\n', 'lakefile.toml': 'name = "Demo"\n' },
    });
    expect(manySkipped.summary.skippedFiles?.length).toBe(30);
    const md = formatReportMarkdown(manySkipped);
    expect(md).toContain('… and 10 more skipped file(s)');
  });

  it('generates all README-mapped theorems in order, labels sample counts, and summarizes requested targets in Markdown', () => {
    const eightThms = Array.from({ length: 8 }, (_, i) => `theorem thm${i + 1} : True := True.intro`).join('\n');
    write('src/Demo/Main.lean', `namespace Paper\n${eightThms}\nend Paper\n`);

    // No explicit selection and no README mappings -> sample up to 5 of all eligible exported theorems (8 + 2 = 10).
    const sample = template();
    expect(sample).toContain('Sample theorems (5 of 10 eligible)');
    expect((sample.match(/^#print axioms /gm) ?? []).length).toBe(5);

    // README with 8 mapped theorems (plus duplicate, definition, and unresolved theorem entries) emits all 8 in table order.
    const tableRows = [
      '| Paper Claim | Lean Declaration |',
      '| --- | --- |',
      '| Definition 1 | `Paper.myDef` |',
      ...Array.from({ length: 8 }, (_, i) => `| Theorem ${i + 1} | \`Paper.thm${i + 1}\` |`),
      '| Theorem 8 (repeat) | `Paper.thm8` |',
      '| Lemma 9 | `Paper.missing` |',
      '| Corollary 10 | `Helpers.hidden` |',
    ];
    write('src/Demo/Results.lean', 'namespace Paper\ndef myDef : Nat := 1\ntheorem result : True := True.intro\nend Paper\n');
    write('README.md', tableRows.join('\n') + '\n');
    const mappedTpl = template();
    expect(mappedTpl).toContain('documented paper-to-Lean correspondence');
    const printLines = mappedTpl.split('\n').filter((l) => l.startsWith('#print axioms '));
    expect(printLines).toEqual(Array.from({ length: 8 }, (_, i) => `#print axioms Paper.thm${i + 1}`));
    expect(mappedTpl).toContain('"Paper.missing"');
    expect(mappedTpl).toContain('"Helpers.hidden"');
    expect(mappedTpl).not.toContain('"Paper.myDef"');

    // Explicit --theorem requests take priority, deduplicate, record JSON targets, update fingerprint, and summarize in Markdown.
    const baseReport = runLocalStaticAudit({ repoDir: dir, commitSha: 'a'.repeat(40) }).report;
    const explicitReport = runLocalStaticAudit({
      repoDir: dir,
      commitSha: 'a'.repeat(40),
      requestedTheorems: ['Paper.thm2', 'Paper.thm2', 'Paper.missing', 'result'],
    }).report;
    expect(explicitReport.target.auditInputSha256).not.toBe(baseReport.target.auditInputSha256);
    expect(explicitReport.requestedAxiomAuditTargets).toEqual({
      resolved: ['Paper.thm2'],
      unresolved: ['Paper.missing', 'result'],
    });
    expect(explicitReport.requestedAxiomAudit).toContain('#print axioms Paper.thm2');
    expect(explicitReport.requestedAxiomAudit).not.toContain('Paper.thm1');
    const explicitMd = formatReportMarkdown(explicitReport);
    expect(explicitMd).toContain('Requested axiom audit targets');
    expect(explicitMd).toContain('generated checks for `Paper.thm2`');
    expect(explicitMd).toContain('unresolved: `Paper.missing`, `result`');
  });
});
