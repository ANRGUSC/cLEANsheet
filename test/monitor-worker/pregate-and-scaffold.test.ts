import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzeSnapshot,
  COMPACT_AUDIT_CEILING_LOC,
  evaluateStaticPreGate,
  type RepoSnapshot,
} from '../../src/core';
import {
  DEFAULT_ARXIV_CATEGORIES,
  handleMonitorRequest,
} from '../../monitor-worker/src/index';

const SHA_1 = 'a'.repeat(40);
const DEP_SHA = 'c'.repeat(40);

function makeCleanSnapshot(lineCount: number, extraMain = ''): RepoSnapshot {
  const fillers = Array.from({ length: Math.max(1, lineCount - 3) }, (_, i) => `def v${i} : Nat := ${i}`).join(
    '\n',
  );
  return {
    sourceKind: 'github-public',
    owner: 'example-lab',
    repo: 'large-lean-paper',
    commitSha: SHA_1,
    defaultBranch: 'main',
    defaultBranchHeadSha: SHA_1,
    allPaths: ['lean-toolchain', 'lakefile.toml', 'lake-manifest.json', 'Main.lean', 'README.md', 'LICENSE'],
    files: {
      'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
      'lakefile.toml': 'name = "large_paper"\n[[lean_lib]]\nname = "Main"\n',
      'lake-manifest.json': JSON.stringify({
        packages: [{ type: 'git', name: 'mathlib', rev: DEP_SHA }],
      }),
      'Main.lean': [
        'theorem ok : True := trivial',
        'example : ∃ n : Nat, n = 0 := ⟨0, rfl⟩',
        extraMain,
        fillers,
      ]
        .filter(Boolean)
        .join('\n'),
      'README.md': '# Large Paper\n',
      LICENSE: 'BSD-3-Clause\n',
    },
  };
}

describe('P1-M0: evaluateStaticPreGate maxOwnedLoc override', () => {
  it('preserves the default 15,000 LoC public ceiling when options are omitted', () => {
    const report = analyzeSnapshot(makeCleanSnapshot(16_000));
    const gate = evaluateStaticPreGate(report);
    expect(gate.compactCeilingLoc).toBe(COMPACT_AUDIT_CEILING_LOC);
    expect(gate.exceedsCompactCeiling).toBe(true);
    expect(gate.eligible).toBe(false);
    expect(gate.recommendedFallback).toBe('reviewer-fork');
  });

  it('allows up to 50,000 owned LoC when maxOwnedLoc is overridden for internal bot runs', () => {
    const report = analyzeSnapshot(makeCleanSnapshot(35_000));
    const botGate = evaluateStaticPreGate(report, { maxOwnedLoc: 50_000 });
    expect(botGate.compactCeilingLoc).toBe(50_000);
    expect(botGate.exceedsCompactCeiling).toBe(false);
    expect(botGate.eligible).toBe(true);
    expect(botGate.reasons).toEqual([]);
  });

  it('rejects > 50,000 owned LoC even under the bot ceiling', () => {
    const report = analyzeSnapshot(makeCleanSnapshot(52_000));
    const botGate = evaluateStaticPreGate(report, { maxOwnedLoc: 50_000 });
    expect(botGate.compactCeilingLoc).toBe(50_000);
    expect(botGate.exceedsCompactCeiling).toBe(true);
    expect(botGate.eligible).toBe(false);
  });

  it('still blocks soundness bypasses (sorry) under the 50,000 LoC override', () => {
    const report = analyzeSnapshot(makeCleanSnapshot(20_000, 'theorem bad : False := by sorry'));
    const botGate = evaluateStaticPreGate(report, { maxOwnedLoc: 50_000 });
    expect(botGate.exceedsCompactCeiling).toBe(false);
    expect(botGate.eligible).toBe(false);
    expect(botGate.reasons.some((r) => r.includes('soundness bypass'))).toBe(true);
  });
});

describe('P1-M0: monitor-worker scaffold & D1 migration invariants', () => {
  it('serves /health with all 15 study categories and 50,000 LoC default cap', async () => {
    const res = await handleMonitorRequest(new Request('https://monitor.example.com/health'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      service: string;
      categories: string[];
      botMaxOwnedLoc: number;
      botMaxDailyBuilds: number;
    };
    expect(body.service).toBe('cleansheet-monitor');
    expect(body.categories).toEqual([...DEFAULT_ARXIV_CATEGORIES]);
    expect(body.categories).toHaveLength(15);
    expect(body.botMaxOwnedLoc).toBe(50_000);
    expect(body.botMaxDailyBuilds).toBe(15);
  });

  it('defines Phase 2-ready public/private D1 tables with zero email columns in feed_entries', () => {
    const sqlPath = path.resolve(process.cwd(), 'monitor-worker/migrations/0001_init.sql');
    const sql = readFileSync(sqlPath, 'utf8');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS monitor_runs');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS feed_entries');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS operator_triage');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS outreach_suppressions');
    expect(sql).toContain('UNIQUE(arxiv_id, arxiv_version, repo_owner, repo_name, commit_sha, subdir)');

    const feedTableMatch = sql.match(/CREATE TABLE IF NOT EXISTS feed_entries \(([\s\S]*?)\);/);
    expect(feedTableMatch).not.toBeNull();
    const feedColumns = (feedTableMatch?.[1] ?? '').toLowerCase();
    expect(feedColumns).not.toContain('author_email');
    expect(feedColumns).not.toContain('draft_email');

    const m3Path = path.resolve(
      process.cwd(),
      'monitor-worker/migrations/0003_dedup_and_notify_watermark.sql',
    );
    const m3 = readFileSync(m3Path, 'utf8');
    expect(m3).toContain('last_notified_commit_sha');
    expect(m3).toContain('last_notified_at');
    expect(m3).toContain('last_notified_summary');
    expect(m3).toContain('idx_feed_repo_target');
  });
});
