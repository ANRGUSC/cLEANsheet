import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleWorkerRequest } from '../../cloudflare-worker/src/index';
import type { FeedEntryRow, OperatorTriageRow, RepoImpactCheckRow } from '../../monitor-worker/src/types';
import {
  BRONZE_LEAN_FILES,
  captureSentEmails,
  GOLD_LEAN_FILES,
  installMockExternalWorld,
  makeVerifiedGoldReportV2,
  network,
  resetAndMigrateWorkerEnv,
  TEST_ADMIN_TOKEN,
  type EmailCapture,
} from './helpers';

const SHA_V1 = '11'.repeat(20);
const SHA_V3 = '33'.repeat(20);
const SHA_PINNED = '44'.repeat(20);
const SHA_BRONZE_REPO = '55'.repeat(20);
const SHA_GOLD_REPO = '66'.repeat(20);
const SHA_BRONZE_DAY1 = '77'.repeat(20);
const SHA_FIXED_DAY8 = '88'.repeat(20);
const CALLBACK_SECRET = 'test-verify-callback-secret';

async function runSync(body: Record<string, unknown>) {
  const res = await SELF.fetch('https://monitor.test.local/admin/run', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      synchronous: true,
      skipDispatch: true,
      oaiDelayMs: 0,
      maxPollAttempts: 1,
      pollIntervalMs: 0,
      ...body,
    }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as {
    status: string;
    auditedCount: number;
    digestSent: boolean;
    digestSubject: string;
  };
}

describe('E2E Scenarios 3 & 4: Multi-Day Email-Once Dedup, Quality Ranking & Friday Impact Watermarks', () => {
  let emails: EmailCapture;

  beforeAll(() => {
    network.configure({ onUnhandledFrame: 'error' });
    network.enable();
  });

  afterAll(() => {
    network.disable();
  });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await resetAndMigrateWorkerEnv();
    emails = captureSentEmails();
  });

  afterEach(() => {
    vi.useRealTimers();
    emails.restore();
    network.resetHandlers();
  });

  it('Scenario 3: emails once per paper/repo across v1 -> v2 (same SHA) -> v3 (new SHA), deduplicates commit-pinned + root URLs, and ranks Verified Gold above Bronze', async () => {
    // --- DAY 1 (Tuesday 2026-12-01): discover paper v1 -> emails once ---
    vi.setSystemTime(new Date('2026-12-01T03:00:00Z'));
    installMockExternalWorld({
      oaiRecordsBySet: {
        'eess.SY': [
          {
            arxivId: '2612.20001',
            version: 1,
            title: 'Verified Lyapunov Control Bounds in Lean 4',
            comments: 'Code: https://github.com/alice-lab/lyapunov-control',
            abstract: 'We formalize Lyapunov stability bounds in Lean 4 with Mathlib4.',
          },
        ],
      },
      repos: [
        {
          owner: 'alice-lab',
          repo: 'lyapunov-control',
          commitSha: SHA_V1,
          files: GOLD_LEAN_FILES,
        },
      ],
    });

    const day1 = await runSync({ fromDate: '2026-11-30', untilDate: '2026-12-01' });
    expect(day1.auditedCount).toBe(1);
    expect(day1.digestSent).toBe(true);
    expect(emails.sent).toHaveLength(1);

    // --- DAY 2 (Wednesday 2026-12-02): paper v2 at SAME SHA -> completely skipped, 0 emails ---
    vi.setSystemTime(new Date('2026-12-02T03:00:00Z'));
    network.resetHandlers();
    installMockExternalWorld({
      oaiRecordsBySet: {
        'eess.SY': [
          {
            arxivId: '2612.20001',
            version: 2,
            title: 'Verified Lyapunov Control Bounds in Lean 4',
            comments: 'Code: https://github.com/alice-lab/lyapunov-control',
            abstract: 'We formalize Lyapunov stability bounds in Lean 4 with Mathlib4.',
          },
        ],
      },
      repos: [
        {
          owner: 'alice-lab',
          repo: 'lyapunov-control',
          commitSha: SHA_V1,
          files: GOLD_LEAN_FILES,
        },
      ],
    });

    const day2 = await runSync({ fromDate: '2026-12-01', untilDate: '2026-12-02' });
    expect(day2.auditedCount).toBe(0);
    expect(day2.digestSent).toBe(false);
    expect(emails.sent).toHaveLength(1);

    // --- DAY 3 (Thursday 2026-12-03): paper v3 at NEW SHA -> updates /feed.json silently, 0 repeat emails ---
    vi.setSystemTime(new Date('2026-12-03T03:00:00Z'));
    network.resetHandlers();
    installMockExternalWorld({
      oaiRecordsBySet: {
        'eess.SY': [
          {
            arxivId: '2612.20001',
            version: 3,
            title: 'Verified Lyapunov Control Bounds in Lean 4',
            comments: 'Code: https://github.com/alice-lab/lyapunov-control',
            abstract: 'We formalize Lyapunov stability bounds in Lean 4 with Mathlib4.',
          },
        ],
      },
      repos: [
        {
          owner: 'alice-lab',
          repo: 'lyapunov-control',
          commitSha: SHA_V3,
          files: GOLD_LEAN_FILES,
        },
      ],
    });

    const day3 = await runSync({ fromDate: '2026-12-02', untilDate: '2026-12-03' });
    expect(day3.auditedCount).toBe(1);
    expect(day3.digestSent).toBe(false);
    expect(emails.sent).toHaveLength(1);

    // Public feed has the fresh SHA_V3 row, while triage suppressed repeat alert
    const v3Rows = await env.MONITOR_DB!.prepare(
      'SELECT * FROM feed_entries WHERE arxiv_id = ? ORDER BY arxiv_version DESC',
    )
      .bind('2612.20001')
      .all<FeedEntryRow>();
    expect(v3Rows.results).toHaveLength(2);
    expect(v3Rows.results[0]!.commit_sha).toBe(SHA_V3);

    const v3Triage = await env.MONITOR_DB!.prepare(
      'SELECT * FROM operator_triage WHERE entry_id = ?',
    )
      .bind(v3Rows.results[0]!.id)
      .first<OperatorTriageRow>();
    expect(v3Triage!.operator_status).toBe('dismissed');
    expect(v3Triage!.digest_emailed_at).not.toBeNull();

    // --- DAY 4 (Monday 2026-12-07): commit-pinned + root URL dedup AND multi-repo quality ranking ---
    vi.setSystemTime(new Date('2026-12-07T03:00:00Z'));
    // Pre-populate shared VERIFY_CACHE via cloudflare-worker so multi-repo Paper B's strong repo is Verified Gold
    const goldAttRes = await handleWorkerRequest(
      new Request('https://cleansheet-worker.test.local/verify/record', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${CALLBACK_SECRET}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          report: makeVerifiedGoldReportV2({
            owner: 'rank-lab',
            repo: 'verified-gold-proof',
            commitSha: SHA_GOLD_REPO,
            checkedTheorems: 55,
          }),
        }),
      }),
      { VERIFY_CACHE: env.VERIFY_CACHE, VERIFY_CALLBACK_SECRET: CALLBACK_SECRET },
    );
    expect(goldAttRes.status).toBe(200);

    network.resetHandlers();
    installMockExternalWorld({
      oaiRecordsBySet: {
        'eess.SY': [
          {
            // Commit-pinned URL + root URL for the exact same repo
            arxivId: '2612.20002',
            version: 1,
            title: 'Commit-Pinned Control Proofs in Lean 4',
            comments: `Pinned: https://github.com/pin-lab/pinned-lean/tree/${SHA_PINNED} and repo https://github.com/pin-lab/pinned-lean`,
            abstract: 'Formalized Lyapunov control proof in Lean 4 with Mathlib4.',
          },
          {
            // Two distinct repos: Bronze listed FIRST, Verified Gold listed SECOND
            arxivId: '2612.20003',
            version: 1,
            title: 'Multi-Repo Ranked Verification in Lean 4',
            comments:
              'Draft stub: https://github.com/rank-lab/bronze-stub and verified artifact: https://github.com/rank-lab/verified-gold-proof',
            abstract: 'We formalize control theorems in Lean 4 with Mathlib4.',
          },
        ],
      },
      repos: [
        {
          owner: 'pin-lab',
          repo: 'pinned-lean',
          commitSha: SHA_PINNED,
          files: {
            ...GOLD_LEAN_FILES,
            'README.md':
              '# Commit-Pinned Control Proofs in Lean 4\nCompanion for arXiv:2612.20002.\n## Scope\nClean.\n## Theorem Correspondence\n| Thm 1 | `main` |\n## AI Disclosure\nClaude.',
          },
        },
        {
          owner: 'rank-lab',
          repo: 'bronze-stub',
          commitSha: SHA_BRONZE_REPO,
          files: {
            ...BRONZE_LEAN_FILES,
            'README.md': '# Multi-Repo Ranked Verification in Lean 4\nCompanion for arXiv:2612.20003.',
          },
        },
        {
          owner: 'rank-lab',
          repo: 'verified-gold-proof',
          commitSha: SHA_GOLD_REPO,
          files: {
            ...GOLD_LEAN_FILES,
            'README.md':
              '# Multi-Repo Ranked Verification in Lean 4\nCompanion for arXiv:2612.20003.\n## Scope\nClean.\n## Theorem Correspondence\n| Thm 1 | `main` |\n## AI Disclosure\nClaude.',
          },
        },
      ],
    });

    const day4 = await runSync({ fromDate: '2026-12-06', untilDate: '2026-12-07' });
    // 1 audited entry for 2612.20002 (pinned+root deduped) + 2 audited entries for 2612.20003
    expect(day4.auditedCount).toBe(3);
    expect(day4.digestSent).toBe(true);
    expect(emails.sent).toHaveLength(2);

    const day4Mail = emails.sent[1]!;
    // Digest must contain 2 cards total (one per paper), NOT 3 or 4
    expect(day4Mail.subject).toContain('2 Lean 4 repos (1 Verified Gold)');
    expect(day4Mail.text).toContain('pin-lab/pinned-lean');
    // For 2612.20003, digest ranking must pick verified-gold-proof over bronze-stub!
    expect(day4Mail.text).toContain('rank-lab/verified-gold-proof');
    expect(day4Mail.text).not.toContain('rank-lab/bronze-stub');
  });

  it('Scenario 4: Friday impact check skips same-run discoveries, alerts ONCE on Bronze -> Gold upgrade, and never repeats on later Fridays', async () => {
    // --- FRIDAY 1 (2026-12-04 UTC): discover Bronze repo on a Friday ---
    // Even if HEAD already moved or checkImpact runs automatically on Friday,
    // a repo discovered in THIS run must NOT trigger a same-run impact alert!
    vi.setSystemTime(new Date('2026-12-04T03:00:00Z'));
    installMockExternalWorld({
      oaiRecordsBySet: {
        'eess.SY': [
          {
            arxivId: '2612.30001',
            version: 1,
            title: 'Verified Lyapunov Control Bounds in Lean 4',
            comments: 'Lean 4 artifact: https://github.com/impact-lab/improving-lean',
            abstract: 'We formalize Lyapunov stability bounds in Lean 4 with Mathlib4.',
          },
        ],
      },
      repos: [
        {
          owner: 'impact-lab',
          repo: 'improving-lean',
          commitSha: SHA_BRONZE_DAY1,
          files: {
            ...BRONZE_LEAN_FILES,
            'README.md':
              '# Verified Lyapunov Control Bounds in Lean 4\nCompanion for arXiv:2612.30001.\n## Scope\nWIP.\n## Theorem Correspondence\n| Thm 1 | `main_stability` |\n## AI Disclosure\nClaude.',
          },
        },
      ],
    });

    const fri1 = await runSync({
      fromDate: '2026-12-03',
      untilDate: '2026-12-04',
      checkImpact: true,
    });
    expect(fri1.auditedCount).toBe(1);
    expect(fri1.digestSent).toBe(true);
    expect(emails.sent).toHaveLength(1);
    expect(emails.sent[0]!.text).not.toContain('Author Improvements Detected');
    expect(emails.sent[0]!.html).not.toContain('Author Improvements Detected');

    // --- FRIDAY 2 (2026-12-11 UTC): author fixes `sorry` (Bronze -> Gold!) -> 1 impact alert ---
    vi.setSystemTime(new Date('2026-12-11T03:00:00Z'));
    network.resetHandlers();
    installMockExternalWorld({
      oaiRecordsBySet: {},
      repos: [
        {
          owner: 'impact-lab',
          repo: 'improving-lean',
          commitSha: SHA_FIXED_DAY8,
          files: {
            ...GOLD_LEAN_FILES,
            'README.md':
              '# Verified Lyapunov Control Bounds in Lean 4\nCompanion for arXiv:2612.30001.\n## Scope\nComplete.\n## Theorem Correspondence\n| Thm 1 | `main_stability` |\n## AI Disclosure\nClaude.',
          },
        },
      ],
    });

    const fri2 = await runSync({ fromDate: '2026-12-10', untilDate: '2026-12-11' });
    expect(fri2.digestSent).toBe(true);
    expect(emails.sent).toHaveLength(2);
    const fri2Mail = emails.sent[1]!;
    expect(fri2Mail.subject).toContain('1 Author Improvement');
    expect(fri2Mail.text).toContain('Author Improvements Detected (1)');
    expect(fri2Mail.text).toContain('impact-lab/improving-lean');
    expect(fri2Mail.html).toContain('Author Improvements Detected (1)');

    // Verify real D1 watermark stamped in repo_impact_checks
    const impactRow = await env.MONITOR_DB!.prepare(
      'SELECT * FROM repo_impact_checks WHERE repo_owner = ? AND repo_name = ?',
    )
      .bind('impact-lab', 'improving-lean')
      .first<RepoImpactCheckRow>();
    expect(impactRow).not.toBeNull();
    expect(impactRow!.improved).toBe(1);
    expect(impactRow!.latest_static_tier).toBe('Gold');
    expect(impactRow!.last_notified_commit_sha).toBe(SHA_FIXED_DAY8);
    expect(impactRow!.last_notified_at).not.toBeNull();

    // --- FRIDAY 3 (2026-12-18 UTC): no further upgrade -> heartbeat ONLY, 0 repeat impact alerts ---
    vi.setSystemTime(new Date('2026-12-18T03:00:00Z'));
    const fri3 = await runSync({ fromDate: '2026-12-17', untilDate: '2026-12-18' });
    expect(fri3.digestSent).toBe(true);
    expect(emails.sent).toHaveLength(3);
    const fri3Mail = emails.sent[2]!;
    expect(fri3Mail.subject).toContain('Heartbeat');
    expect(fri3Mail.subject).not.toContain('Author Improvement');
    expect(fri3Mail.text).not.toContain('Author Improvements Detected');
  });
});
