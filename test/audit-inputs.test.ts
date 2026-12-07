import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildDynamicBadgeEndpointJson, buildShieldsBadgeMarkdown, formatReportMarkdown } from '../src/core';
import { runLocalStaticAudit } from '../v2/cli/snapshot-fs';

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

  it('discloses a file over the CLI limit in the scorecard and both badge exports', () => {
    const tail = '\naxiom marker : True\n';
    const atLimit = '--' + 'x'.repeat(1_500_000 - 2 - tail.length) + tail;
    write('src/Demo/Large.lean', atLimit);
    expect(audit().categories[0]!.metrics.customAxiomCount).toBe(1);
    write('src/Demo/Large.lean', atLimit + '\n');
    const r = audit();
    expect(r.summary).toMatchObject({ ownedLeanFiles: 3, scannedLeanFiles: 2, incompleteScan: true, failedFetchCount: 1 });
    expect(r.summary.skippedFiles).toEqual([{ path: 'src/Demo/Large.lean', reason: expect.stringContaining('1500001') }]);
    expect(r.summary.badgeLabel).toContain('Provisional');
    expect(buildDynamicBadgeEndpointJson(r).message).toContain('Provisional');
    expect(buildShieldsBadgeMarkdown(r)).toContain('Provisional');
    expect(formatReportMarkdown(r)).toContain('src/Demo/Large.lean');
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
});
