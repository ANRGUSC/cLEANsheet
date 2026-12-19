import { createExecutionContext, createScheduledController, introspectWorkflow, SELF, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import workerEntry from '../../monitor-worker/src/cf-entry';
import {
  captureSentEmails,
  GOLD_LEAN_FILES,
  installMockExternalWorld,
  network,
  resetAndMigrateWorkerEnv,
  TEST_ADMIN_TOKEN,
  type EmailCapture,
} from './helpers';

const SHA_GOLD = 'a'.repeat(40);

describe('Phase 1 workerd harness smoke test', () => {
  let emails: EmailCapture;

  beforeAll(() => {
    network.configure({ onUnhandledFrame: 'error' });
    network.enable();
  });

  afterAll(() => {
    network.disable();
  });

  beforeEach(async () => {
    await resetAndMigrateWorkerEnv();
    emails = captureSentEmails();
  });

  afterEach(() => {
    emails.restore();
    network.resetHandlers();
  });

  it('boots real monitor-worker in workerd with all bindings and applied D1 migrations', async () => {
    const res = await SELF.fetch('https://monitor.test.local/health');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      service: string;
      bindings: Record<string, boolean>;
    };
    expect(body.service).toBe('cleansheet-monitor');
    expect(body.bindings).toEqual({
      verifyCache: true,
      monitorDb: true,
      snapshotBucket: true,
      email: true,
      workflow: true,
    });

    // Verify the applied schema in real SQLite.
    const tables = await env.MONITOR_DB!.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`,
    ).all<{ name: string }>();
    const names = tables.results.map((r) => r.name);
    expect(names).toContain('outreach_claims');
    expect(names).toContain('monitor_runs');
    expect(names).toContain('feed_entries');
    expect(names).toContain('operator_triage');
    expect(names).toContain('repo_impact_checks');

    const impactCols = await env.MONITOR_DB!.prepare(
      `PRAGMA table_info(repo_impact_checks)`,
    ).all<{ name: string }>();
    expect(impactCols.results.map((c) => c.name)).toContain('last_notified_commit_sha');
  });

  it('atomically reserves a recipient group and rolling cap across concurrent senders', async () => {
    const { claimOutreach } = await import('../../monitor-worker/src/email/outreach');
    const reserve = (id: string, email: string, cap = 5) => claimOutreach(env.MONITOR_DB!, {
      id, arxiv_id: id, repo_owner: 'lab', repo_name: id,
    } as import('../../monitor-worker/src/types').FeedEntryRow,
    [email, id + '@example.org'], '2026-12-15T00:00:00Z', cap);
    const decisions = await Promise.all([reserve('one', 'a@example.org'), reserve('two', 'A@example.org')]);
    expect(decisions.filter(Boolean)).toHaveLength(1);
    expect(await reserve('three', 'b@example.org', 1)).toBe(false);
  });

  it('runs synchronous POST /admin/run inside workerd with MSW mocking and captures EMAIL.send', async () => {
    installMockExternalWorld({
      oaiRecordsBySet: {
        'eess.SY': [
          {
            arxivId: '2612.10001',
            title: 'Verified Lyapunov Control Bounds in Lean 4',
            comments: 'Lean 4 code: https://github.com/alice-lab/lyapunov-control',
            abstract: 'We formalize Lyapunov stability bounds in Lean 4 with Mathlib4.',
          },
        ],
      },
      repos: [
        {
          owner: 'alice-lab',
          repo: 'lyapunov-control',
          commitSha: SHA_GOLD,
          files: GOLD_LEAN_FILES,
        },
      ],
    });

    const res = await SELF.fetch('https://monitor.test.local/admin/run', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        synchronous: true,
        fromDate: '2026-12-01',
        untilDate: '2026-12-02',
        skipDispatch: true,
        oaiDelayMs: 0,
        maxPollAttempts: 1,
        pollIntervalMs: 0,
      }),
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      status: string;
      auditedCount: number;
      digestSent: boolean;
    };
    expect(json.status).toBe('completed');
    expect(json.auditedCount).toBe(1);
    expect(json.digestSent).toBe(true);
    expect(emails.sent).toHaveLength(1);
    expect(emails.sent[0]!.to).toEqual(['op1@example.org', 'op2@example.org']);
    expect(emails.sent[0]!.subject).toContain('1 Lean 4 repo');
  });

  it('runs DailyArxivMonitorWorkflow via scheduled() with disableSleeps() and captures EMAIL.send', async () => {
    installMockExternalWorld({
      oaiRecordsBySet: {
        'eess.SY': [
          {
            arxivId: '2612.10002',
            title: 'Verified Lyapunov Control Bounds in Lean 4',
            comments: 'Lean 4 code: https://github.com/alice-lab/lyapunov-control',
            abstract: 'We formalize Lyapunov stability bounds in Lean 4 with Mathlib4.',
          },
        ],
      },
      repos: [
        {
          owner: 'alice-lab',
          repo: 'lyapunov-control',
          commitSha: SHA_GOLD,
          files: GOLD_LEAN_FILES,
        },
      ],
    });

    const workflow = await introspectWorkflow(env.MONITOR_WORKFLOW!);
    try {
      await workflow.modifyAll(async (m) => {
        await m.disableSleeps();
      });

      const controller = createScheduledController({
        scheduledTime: new Date('2026-12-02T03:00:00Z'),
        cron: '0 3 * * MON-FRI',
      });
      const ctx = createExecutionContext();
      await workerEntry.scheduled(controller, env, ctx);
      await waitOnExecutionContext(ctx);

      const instances = await workflow.get();
      expect(instances).toHaveLength(1);
      await instances[0]!.waitForStatus('complete');

      const output = (await instances[0]!.getOutput()) as {
        auditedEntries: unknown[];
        digest: { sent: boolean; rendered: { subject: string; html: string } };
      };
      expect(output.auditedEntries).toHaveLength(1);
      expect(output.digest.sent).toBe(true);
      expect(output.digest.rendered.subject).toContain('1 Lean 4 repo');

      // Verify EMAIL.send was captured even across DailyArxivMonitorWorkflow execution
      expect(emails.sent).toHaveLength(1);
      expect(emails.sent[0]!.to).toEqual(['op1@example.org', 'op2@example.org']);
      expect(emails.sent[0]!.subject).toContain('1 Lean 4 repo');
    } finally {
      await workflow.dispose();
    }
  });
});
