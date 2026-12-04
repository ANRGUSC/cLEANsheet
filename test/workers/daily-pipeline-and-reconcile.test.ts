import {
  createExecutionContext,
  createScheduledController,
  introspectWorkflow,
  SELF,
  waitOnExecutionContext,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handleWorkerRequest } from '../../cloudflare-worker/src/index';
import workerEntry from '../../monitor-worker/src/cf-entry';
import type { FeedEntryRow, MonitorRunRow, OperatorTriageRow, SnapshotV1 } from '../../monitor-worker/src/types';
import {
  captureSentEmails,
  GOLD_LEAN_FILES,
  installMockExternalWorld,
  makeVerifiedGoldReportV2,
  network,
  resetAndMigrateWorkerEnv,
  TEST_ADMIN_TOKEN,
  type EmailCapture,
} from './helpers';

const SHA_GOLD = 'a1'.repeat(20);
const CALLBACK_SECRET = 'test-verify-callback-secret';

describe('E2E Scenarios 1 & 2: Daily Workflow Pipeline, Public Privacy Boundary & Cross-Worker Reconciliation', () => {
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

  it('Scenario 1: runs scheduled() -> DailyArxivMonitorWorkflow -> D1, R2, /feed.json privacy boundary, /s/:shortId redirect, /admin/preview-digest, and captured email', async () => {
    const world = installMockExternalWorld({
      oaiRecordsBySet: {
        'eess.SY': [
          {
            arxivId: '2612.10001',
            title: 'Verified Lyapunov Control Bounds in Lean 4',
            authors: ['Alice Researcher', 'Bob Engineer'],
            comments: 'Lean 4 artifact: https://github.com/alice-lab/lyapunov-control',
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
          ownerProfile: {
            name: 'Alice Researcher',
            email: 'alice.private@example.edu',
            company: 'Control Lab',
          },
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
    } finally {
      await workflow.dispose();
    }

    // 1. Dispatched verify.yml via GitHub API and queued entry
    expect(world.dispatches).toHaveLength(1);

    // 2. Verify real SQLite D1 rows
    const runRow = await env.MONITOR_DB!.prepare(
      'SELECT * FROM monitor_runs ORDER BY started_at DESC LIMIT 1',
    ).first<MonitorRunRow>();
    expect(runRow).not.toBeNull();
    expect(runRow!.status).toBe('completed');
    expect(runRow!.repos_audited).toBe(1);
    expect(runRow!.builds_dispatched).toBe(1);
    expect(runRow!.digest_sent_at).not.toBeNull();

    const feedRow = await env.MONITOR_DB!.prepare(
      'SELECT * FROM feed_entries LIMIT 1',
    ).first<FeedEntryRow>();
    expect(feedRow).not.toBeNull();
    expect(feedRow!.arxiv_id).toBe('2612.10001');
    expect(feedRow!.repo_owner).toBe('alice-lab');
    expect(feedRow!.repo_name).toBe('lyapunov-control');
    expect(feedRow!.commit_sha).toBe(SHA_GOLD);
    expect(feedRow!.static_tier).toBe('Gold');
    expect(feedRow!.dynamic_status).toBe('queued');
    expect(feedRow!.role_4way).toBe('eng_algorithmic_proof');

    const triageRow = await env.MONITOR_DB!.prepare(
      'SELECT * FROM operator_triage WHERE entry_id = ?',
    )
      .bind(feedRow!.id)
      .first<OperatorTriageRow>();
    expect(triageRow).not.toBeNull();
    expect(triageRow!.digest_emailed_at).not.toBeNull();
    expect(triageRow!.first_digest_run_id).toBe(runRow!.run_id);

    // 3. Verify real R2 snapshot JSON
    const snapObj = await env.SNAPSHOT_BUCKET!.get(feedRow!.snapshot_r2_key);
    expect(snapObj).not.toBeNull();
    const snap = await snapObj!.json<SnapshotV1>();
    expect(snap.schemaVersion).toBe('cleansheet-snapshot.v1');
    expect(snap.arxiv.id).toBe('2612.10001');
    expect(snap.role4way.label).toBe('eng_algorithmic_proof');

    // 4. Verify public GET /feed.json privacy boundary (zero operator_triage / email leakage)
    const feedRes = await SELF.fetch('https://monitor.test.local/feed.json');
    expect(feedRes.status).toBe(200);
    expect(feedRes.headers.get('Access-Control-Allow-Origin')).toBe('*');
    const feedText = await feedRes.text();
    expect(feedText).not.toContain('alice.private@example.edu');
    expect(feedText).not.toContain('draft_email_body');
    expect(feedText).not.toContain('debug_notes');
    const feedJson = JSON.parse(feedText) as {
      count: number;
      entries: Array<{ shortId: string; arxivId: string; permalinkUrl: string }>;
    };
    expect(feedJson.count).toBe(1);
    expect(feedJson.entries[0]!.arxivId).toBe('2612.10001');

    // 5. Verify GET /s/:shortId 302 redirect to commit-pinned cLEANsheet scorecard
    const shortRes = await SELF.fetch(
      `https://monitor.test.local/s/${feedJson.entries[0]!.shortId}`,
      { redirect: 'manual' },
    );
    expect(shortRes.status).toBe(302);
    expect(shortRes.headers.get('Location')).toBe(feedJson.entries[0]!.permalinkUrl);

    // 6. Verify captured operator digest email payload
    expect(emails.sent).toHaveLength(1);
    const mail = emails.sent[0]!;
    expect(mail.from).toBe('cLEANsheet Monitor <monitor@test.local>');
    expect(mail.to).toEqual(['op1@example.org', 'op2@example.org']);
    expect(mail.subject).toContain('1 Lean 4 repo');
    expect(mail.text).toContain('arXiv:2612.10001v1');
    expect(mail.text).toContain('alice.private@example.edu');
    expect(mail.html).toContain('Verified Lyapunov Control Bounds in Lean 4');
    // Operator digest and outreach templates avoid em-dashes
    expect(mail.text).not.toContain('—');
    expect(mail.html).not.toContain('—');

    // 7. Verify authenticated GET /admin/preview-digest renders HTML
    const previewRes = await SELF.fetch('https://monitor.test.local/admin/preview-digest', {
      headers: { Authorization: `Bearer ${TEST_ADMIN_TOKEN}` },
    });
    expect(previewRes.status).toBe(200);
    expect(previewRes.headers.get('Content-Type')).toContain('text/html');
    const previewHtml = await previewRes.text();
    expect(previewHtml).toContain('Verified Lyapunov Control Bounds in Lean 4');
  });

  it('Scenario 2: cross-worker handoff — monitor-worker dispatches, cloudflare-worker records attestation in shared VERIFY_CACHE KV, monitor-worker reconciles and emails Verified Gold', async () => {
    const world = installMockExternalWorld({
      oaiRecordsBySet: {
        'eess.SY': [
          {
            arxivId: '2612.10009',
            title: 'Verified Lyapunov Control Bounds in Lean 4',
            authors: ['Alice Researcher', 'Bob Engineer'],
            comments: 'Lean 4 artifact: https://github.com/alice-lab/lyapunov-control',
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

    // Step 1: monitor-worker discovers, audits, dispatches verify.yml, and holds email (`skipEmail: true`)
    const run1Res = await SELF.fetch('https://monitor.test.local/admin/run', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        synchronous: true,
        fromDate: '2026-12-01',
        untilDate: '2026-12-02',
        skipEmail: true,
        oaiDelayMs: 0,
        maxPollAttempts: 1,
        pollIntervalMs: 0,
      }),
    });
    expect(run1Res.status).toBe(200);
    expect(world.dispatches).toHaveLength(1);
    expect(emails.sent).toHaveLength(0);

    const queuedRow = await env.MONITOR_DB!.prepare(
      'SELECT * FROM feed_entries WHERE arxiv_id = ?',
    )
      .bind('2612.10009')
      .first<FeedEntryRow>();
    expect(queuedRow!.dynamic_status).toBe('queued');

    // Step 2: cloudflare-worker receives GitHub Actions POST /verify/record and writes to the SHARED VERIFY_CACHE KV
    const report = makeVerifiedGoldReportV2({
      owner: 'alice-lab',
      repo: 'lyapunov-control',
      commitSha: SHA_GOLD,
      checkedTheorems: 42,
      runUrl: 'https://github.com/ANRGUSC/cLEANsheet/actions/runs/999001',
    });
    const recordReq = new Request('https://cleansheet-worker.test.local/verify/record', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${CALLBACK_SECRET}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        report,
        checkRunUrl: 'https://github.com/ANRGUSC/cLEANsheet/actions/runs/999001',
      }),
    });
    const recordRes = await handleWorkerRequest(recordReq, {
      VERIFY_CACHE: env.VERIFY_CACHE,
      VERIFY_CALLBACK_SECRET: CALLBACK_SECRET,
    });
    expect(recordRes.status).toBe(200);

    // Step 3: monitor-worker runs reconcileOnly against the shared VERIFY_CACHE KV and sends the Verified Gold digest
    const run2Res = await SELF.fetch('https://monitor.test.local/admin/run', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        synchronous: true,
        reconcileOnly: true,
        maxPollAttempts: 1,
        pollIntervalMs: 0,
      }),
    });
    expect(run2Res.status).toBe(200);
    const run2Json = (await run2Res.json()) as {
      reconciledIds: string[];
      digestSent: boolean;
    };
    expect(run2Json.reconciledIds).toEqual([queuedRow!.id]);
    expect(run2Json.digestSent).toBe(true);

    // Verify D1 upgraded to verified_gold with exact theorem count
    const upgraded = await env.MONITOR_DB!.prepare(
      'SELECT * FROM feed_entries WHERE id = ?',
    )
      .bind(queuedRow!.id)
      .first<FeedEntryRow>();
    expect(upgraded!.dynamic_status).toBe('verified_gold');
    expect(upgraded!.checked_theorems).toBe(42);
    expect(upgraded!.axiom_clean).toBe(1);
    expect(upgraded!.attestation_url).toBe('https://github.com/ANRGUSC/cLEANsheet/actions/runs/999001');

    // Verify R2 snapshot updated with dynamicAttestation
    const updatedSnapObj = await env.SNAPSHOT_BUCKET!.get(upgraded!.snapshot_r2_key);
    const updatedSnap = await updatedSnapObj!.json<SnapshotV1>();
    expect(updatedSnap.dynamicAttestation?.checkedTheorems).toBe(42);

    // Verify captured email celebrates Verified Gold with outreach draft
    expect(emails.sent).toHaveLength(1);
    const mail = emails.sent[0]!;
    expect(mail.subject).toContain('1 Verified Gold');
    expect(mail.text).toContain('celebrate_verified_gold');
    expect(mail.text).toContain('42 audited theorems');
    expect(mail.html).toContain('Verified Gold');
    expect(mail.html).toContain('outreach-copy-card');
  });

  it('POST /admin/run without synchronous starts async DailyArxivMonitorWorkflow and returns 202', async () => {
    installMockExternalWorld({ oaiRecordsBySet: {} });

    const workflow = await introspectWorkflow(env.MONITOR_WORKFLOW!);
    try {
      await workflow.modifyAll(async (m) => {
        await m.disableSleeps();
      });

      const res = await SELF.fetch('https://monitor.test.local/admin/run', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fromDate: '2026-12-01',
          untilDate: '2026-12-02',
          skipEmail: true,
        }),
      });
      expect(res.status).toBe(202);
      const body = (await res.json()) as { status: string; instanceId: string };
      expect(body.status).toBe('workflow_started');
      expect(body.instanceId).toBeTruthy();

      const instances = await workflow.get();
      expect(instances).toHaveLength(1);
      await instances[0]!.waitForStatus('complete');
    } finally {
      await workflow.dispose();
    }
  });
});
