import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { http, HttpResponse } from 'msw';
import { parse as parseToml } from 'smol-toml';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeedEntryRow } from '../../monitor-worker/src/types';
import {
  BRONZE_LEAN_FILES,
  captureSentEmails,
  GOLD_LEAN_FILES,
  installMockExternalWorld,
  network,
  resetAndMigrateWorkerEnv,
  TEST_ADMIN_TOKEN,
  type EmailCapture,
} from './helpers';

const SHA_1 = '99'.repeat(20);

async function postAdminRun(body: Record<string, unknown>, token: string | null = TEST_ADMIN_TOKEN) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token !== null) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return SELF.fetch('https://monitor.test.local/admin/run', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

describe('E2E Scenarios 5 & 6: Quiet Day vs. Friday Heartbeat, Non-Fatal Failure Isolation & Safety Guards', () => {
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

  it('Scenario 5a: sends 0 emails on a quiet Mon-Thu and 1 heartbeat email on a quiet Friday UTC', async () => {
    installMockExternalWorld({ oaiRecordsBySet: {} });

    // Wednesday 2026-12-02 UTC: 0 new repos -> 0 emails
    vi.setSystemTime(new Date('2026-12-02T03:00:00Z'));
    const wedRes = await postAdminRun({
      synchronous: true,
      fromDate: '2026-12-01',
      untilDate: '2026-12-02',
      oaiDelayMs: 0,
      maxPollAttempts: 1,
      pollIntervalMs: 0,
    });
    expect(wedRes.status).toBe(200);
    const wedJson = (await wedRes.json()) as { digestSent: boolean; digestReason: string | null };
    expect(wedJson.digestSent).toBe(false);
    expect(wedJson.digestReason).toContain('Quiet day');
    expect(emails.sent).toHaveLength(0);

    // Friday 2026-12-04 UTC: 0 new repos -> 1 weekly heartbeat email
    vi.setSystemTime(new Date('2026-12-04T03:00:00Z'));
    const friRes = await postAdminRun({
      synchronous: true,
      fromDate: '2026-12-03',
      untilDate: '2026-12-04',
      oaiDelayMs: 0,
      maxPollAttempts: 1,
      pollIntervalMs: 0,
    });
    expect(friRes.status).toBe(200);
    const friJson = (await friRes.json()) as { digestSent: boolean };
    expect(friJson.digestSent).toBe(true);
    expect(emails.sent).toHaveLength(1);
    expect(emails.sent[0]!.subject).toContain('Heartbeat - 0 new Lean 4 repos');
  });

  it('Scenario 5b: isolates non-fatal Gemini HTTP 500 and Friday impact-check GitHub HTTP 500 without blocking digest delivery', async () => {
    // Seed an older emailed Bronze entry from Day 1 so Friday impact check actually runs against it
    vi.setSystemTime(new Date('2026-12-01T03:00:00Z'));
    installMockExternalWorld({
      oaiRecordsBySet: {
        'eess.SY': [
          {
            arxivId: '2612.40001',
            title: 'Older Bronze Formalization in Lean 4',
            comments: 'Code: https://github.com/old-lab/old-bronze',
            abstract: 'Formalized control bounds in Lean 4 with Mathlib4.',
          },
        ],
      },
      repos: [
        {
          owner: 'old-lab',
          repo: 'old-bronze',
          commitSha: SHA_1,
          files: {
            ...BRONZE_LEAN_FILES,
            'README.md': '# Older Bronze Formalization in Lean 4\nCompanion for arXiv:2612.40001.',
          },
        },
      ],
    });
    const seedRun = await postAdminRun({
      synchronous: true,
      fromDate: '2026-11-30',
      untilDate: '2026-12-01',
      skipDispatch: true,
      oaiDelayMs: 0,
      maxPollAttempts: 1,
      pollIntervalMs: 0,
    });
    expect(seedRun.status).toBe(200);
    expect(emails.sent).toHaveLength(1);

    // Friday 2026-12-04 UTC: Gemini returns HTTP 500 AND GitHub returns HTTP 500 for old-lab/old-bronze impact check
    vi.setSystemTime(new Date('2026-12-04T03:00:00Z'));
    network.resetHandlers();
    installMockExternalWorld({
      oaiRecordsBySet: {
        'eess.SY': [
          {
            arxivId: '2612.40002',
            title: 'Resilient Lyapunov Formalization in Lean 4',
            comments: 'Code: https://github.com/resilient-lab/resilient-lean',
            abstract: 'We formalize Lyapunov stability bounds in Lean 4 with Mathlib4.',
          },
        ],
      },
      repos: [
        {
          owner: 'resilient-lab',
          repo: 'resilient-lean',
          commitSha: 'ab'.repeat(20),
          files: {
            ...GOLD_LEAN_FILES,
            'README.md':
              '# Resilient Lyapunov Formalization in Lean 4\nCompanion for arXiv:2612.40002.\n## Scope\nClean.\n## Theorem Correspondence\n| Thm 1 | `main_stability` |\n## AI Disclosure\nClaude.',
          },
        },
      ],
      geminiRole: { label: 'unclassified', status: 500 },
      extraHandlers: [
        http.get('https://api.github.com/repos/old-lab/old-bronze', () =>
          HttpResponse.json({ message: 'Internal Server Error' }, { status: 500 }),
        ),
      ],
    });

    const friRes = await postAdminRun({
      synchronous: true,
      fromDate: '2026-12-03',
      untilDate: '2026-12-04',
      skipDispatch: true,
      oaiDelayMs: 0,
      maxPollAttempts: 1,
      pollIntervalMs: 0,
    });
    expect(friRes.status).toBe(200);
    const friJson = (await friRes.json()) as {
      status: string;
      auditedCount: number;
      digestSent: boolean;
    };
    expect(friJson.status).toBe('completed');
    expect(friJson.auditedCount).toBe(1);
    expect(friJson.digestSent).toBe(true);
    expect(emails.sent).toHaveLength(2);
    expect(emails.sent[1]!.text).toContain('arXiv:2612.40002v1');

    // Entry falls back cleanly to 'unclassified' rather than failing the run
    const row = await env.MONITOR_DB!.prepare(
      'SELECT * FROM feed_entries WHERE arxiv_id = ?',
    )
      .bind('2612.40002')
      .first<FeedEntryRow>();
    expect(row!.role_4way).toBe('unclassified');
  });

  it('Scenario 6a: validates monitor-worker/wrangler.toml uses named MON-FRI cron syntax (never numeric 1-5) and enables observability', () => {
    const parsed = parseToml(env.TEST_MONITOR_WRANGLER_TOML) as {
      triggers?: { crons?: string[] };
      observability?: { enabled?: boolean; traces?: { enabled?: boolean } };
      send_email?: Array<{ name?: string }>;
      workflows?: Array<{ binding?: string; class_name?: string }>;
    };

    const crons = parsed.triggers?.crons ?? [];
    expect(crons.length).toBeGreaterThan(0);
    for (const expr of crons) {
      const fields = expr.trim().split(/\s+/);
      expect(fields).toHaveLength(5);
      const dow = fields[4]!;
      // Cloudflare Cron Triggers use 1=SUN..7=SAT (not POSIX 0=SUN); ban numeric 1-5 / 0-5 mistakes!
      expect(dow).not.toMatch(/^[01]-5$/);
      expect(dow).toBe('MON-FRI');
    }

    expect(parsed.observability?.enabled).toBe(true);
    expect(parsed.observability?.traces?.enabled).toBe(true);
    expect(parsed.send_email?.some((b) => b.name === 'EMAIL')).toBe(true);
    expect(
      parsed.workflows?.some(
        (w) => w.binding === 'MONITOR_WORKFLOW' && w.class_name === 'DailyArxivMonitorWorkflow',
      ),
    ).toBe(true);
  });

  it('Scenario 6b: enforces Bearer auth on all /admin/* routes and guarantees 0 emails under dryRun / skipEmail', async () => {
    const adminChecks: Array<{ method: string; path: string }> = [
      { method: 'POST', path: '/admin/run' },
      { method: 'GET', path: '/admin/runs' },
      { method: 'GET', path: '/admin/preview-digest' },
      { method: 'POST', path: '/admin/seed' },
      { method: 'POST', path: '/admin/check-impact' },
      { method: 'GET', path: '/admin/impact' },
    ];

    for (const { method, path } of adminChecks) {
      const missingRes = await SELF.fetch(`https://monitor.test.local${path}`, { method });
      expect(missingRes.status).toBe(401);

      const wrongRes = await SELF.fetch(`https://monitor.test.local${path}`, {
        method,
        headers: { Authorization: 'Bearer wrong-token' },
      });
      expect(wrongRes.status).toBe(401);
    }

    // dryRun: true and skipEmail: true guarantee 0 emails even when a brand-new Gold repo is audited
    vi.setSystemTime(new Date('2026-12-04T03:00:00Z')); // Even on a Friday!
    installMockExternalWorld({
      oaiRecordsBySet: {
        'eess.SY': [
          {
            arxivId: '2612.50001',
            title: 'Dry Run Guard Formalization in Lean 4',
            comments: 'Code: https://github.com/dry-lab/dry-lean',
            abstract: 'We formalize Lyapunov stability bounds in Lean 4 with Mathlib4.',
          },
        ],
      },
      repos: [
        {
          owner: 'dry-lab',
          repo: 'dry-lean',
          commitSha: 'cd'.repeat(20),
          files: {
            ...GOLD_LEAN_FILES,
            'README.md': '# Dry Run Guard Formalization in Lean 4\nCompanion for arXiv:2612.50001.',
          },
        },
      ],
    });

    const dryRes = await postAdminRun({
      synchronous: true,
      dryRun: true,
      forceSendDigest: true,
      fromDate: '2026-12-03',
      untilDate: '2026-12-04',
      oaiDelayMs: 0,
      maxPollAttempts: 1,
      pollIntervalMs: 0,
    });
    expect(dryRes.status).toBe(200);
    const dryJson = (await dryRes.json()) as { auditedCount: number; digestSent: boolean };
    expect(dryJson.auditedCount).toBe(1);
    expect(dryJson.digestSent).toBe(false);
    expect(emails.sent).toHaveLength(0);

    const skipRes = await postAdminRun({
      synchronous: true,
      skipEmail: true,
      forceSendDigest: true,
      reconcileOnly: true,
      maxPollAttempts: 1,
      pollIntervalMs: 0,
    });
    expect(skipRes.status).toBe(200);
    const skipJson = (await skipRes.json()) as { digestSent: boolean };
    expect(skipJson.digestSent).toBe(false);
    expect(emails.sent).toHaveLength(0);
  });
});
