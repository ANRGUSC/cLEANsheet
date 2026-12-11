import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handleWorkerRequest } from '../../cloudflare-worker/src/index';
import workerEntry from '../../monitor-worker/src/cf-entry';
import type {
  FeedEntryRow,
  InboundEmailMessage,
  OperatorTriageRow,
} from '../../monitor-worker/src/types';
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

const SHA_G1 = 'b1'.repeat(20);
const SHA_G2 = 'b2'.repeat(20);
const CALLBACK_SECRET = 'test-verify-callback-secret';

async function recordVerifiedGold(owner: string, repo: string, commitSha: string, checkedTheorems = 55) {
  const report = makeVerifiedGoldReportV2({
    owner,
    repo,
    commitSha,
    checkedTheorems,
    runUrl: `https://github.com/ANRGUSC/cLEANsheet/actions/runs/${commitSha.slice(0, 6)}`,
  });
  const req = new Request('https://cleansheet-worker.test.local/verify/record', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${CALLBACK_SECRET}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      report,
      checkRunUrl: `https://github.com/ANRGUSC/cLEANsheet/actions/runs/${commitSha.slice(0, 6)}`,
    }),
  });
  const res = await handleWorkerRequest(req, {
    VERIFY_CACHE: env.VERIFY_CACHE,
    VERIFY_CALLBACK_SECRET: CALLBACK_SECRET,
  });
  expect(res.status).toBe(200);
}

describe('E2E Scenario 7: Automated Verified Gold Outreach, 1-Click Unsubscribe & Inbound Dual Forwarding', () => {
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

  it('auto-emails Verified Gold authors from arXiv LaTeX with BCC + List-Unsubscribe, preserves /feed.json privacy, and honors 1-click unsubscribe', async () => {
    // Pre-populate VERIFY_CACHE so the Gold repo immediately resolves as verified_gold
    await recordVerifiedGold('alice-lab', 'lyapunov-control', SHA_G1, 64);

    installMockExternalWorld({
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
      arxivSourcesById: {
        '2612.10001': {
          eprint: `\\documentclass{article}
\\title{Verified Lyapunov Control Bounds in Lean 4}
\\author{Alice Researcher and Bob Engineer}
\\email{\\{alice.researcher, bob.engineer\\}@usc.edu}
\\begin{document}\\maketitle\\end{document}`,
        },
      },
      repos: [
        {
          owner: 'alice-lab',
          repo: 'lyapunov-control',
          commitSha: SHA_G1,
          files: GOLD_LEAN_FILES,
          ownerProfile: {
            name: 'Alice Researcher',
            email: 'alice.github@fallback.edu',
          },
        },
      ],
    });

    const runRes = await SELF.fetch('https://monitor.test.local/admin/run', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        synchronous: true,
        fromDate: '2026-12-10',
        untilDate: '2026-12-11',
        oaiDelayMs: 0,
        maxPollAttempts: 1,
        pollIntervalMs: 0,
        autoOutreachPaceMs: 0,
      }),
    });
    expect(runRes.status).toBe(200);
    const runJson = (await runRes.json()) as {
      autoOutreachSentCount: number;
      digestSent: boolean;
    };
    expect(runJson.autoOutreachSentCount).toBe(1);
    expect(runJson.digestSent).toBe(true);

    // Expect 2 emails: [0] automated author email, [1] operator digest
    expect(emails.sent).toHaveLength(2);
    const authorMail = emails.sent[0]!;
    const digestMail = emails.sent[1]!;

    expect(authorMail.from).toBe('Scott Moeller <cleansheet@scotthmoeller.com>');
    expect(authorMail.to).toEqual(['alice.researcher@usc.edu', 'bob.engineer@usc.edu']);
    expect(authorMail.bcc).toEqual(['op1@example.org', 'op2@example.org']);
    expect(authorMail.replyTo).toBe('cleansheet@scotthmoeller.com');
    expect(authorMail.subject).toContain('arXiv:2612.10001');
    expect(authorMail.text).toContain('cLEANsheet Verified Gold (64 audited theorems');
    expect(authorMail.text).toContain('/unsubscribe?token=');
    expect(authorMail.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');

    // Operator digest clearly indicates the Gold email was already auto-sent
    expect(digestMail.to).toEqual(['op1@example.org', 'op2@example.org']);
    expect(digestMail.subject).toContain('1 Auto-Emailed');
    expect(digestMail.html).toContain('Auto-Sent Verified Gold Email');
    expect(digestMail.html).toContain('alice.researcher@usc.edu, bob.engineer@usc.edu');
    expect(digestMail.html).toContain('arXiv LaTeX');

    // D1 operator_triage recorded full audit trail
    const feedRow = await env.MONITOR_DB!.prepare('SELECT * FROM feed_entries LIMIT 1').first<FeedEntryRow>();
    const triageRow = await env.MONITOR_DB!.prepare('SELECT * FROM operator_triage WHERE entry_id = ?')
      .bind(feedRow!.id)
      .first<OperatorTriageRow>();
    expect(triageRow!.auto_outreach_status).toBe('sent');
    expect(triageRow!.auto_outreach_email_source).toBe('arxiv_latex');
    expect(triageRow!.operator_status).toBe('sent');

    // Public /feed.json MUST NEVER leak author emails or auto_outreach columns
    const feedRes = await SELF.fetch('https://monitor.test.local/feed.json');
    const feedText = await feedRes.text();
    expect(feedText).not.toContain('alice.researcher@usc.edu');
    expect(feedText).not.toContain('bob.engineer@usc.edu');
    expect(feedText).not.toContain('auto_outreach');

    // Extract signed unsubscribe URL from the author email and test GET (safe preview) + POST (RFC 8058)
    const tokenMatch = authorMail.text.match(/https:\/\/monitor\.test\.local\/unsubscribe\?token=([A-Za-z0-9._%-]+)/);
    expect(tokenMatch).not.toBeNull();
    const unsubUrl = tokenMatch![0]!;

    const getUnsub = await SELF.fetch(unsubUrl);
    expect(getUnsub.status).toBe(200);
    expect(await getUnsub.text()).toContain('Confirm Opt-Out');
    // GET must NOT mutate outreach_suppressions (safe against email link scanners)
    const beforePost = await env.MONITOR_DB!.prepare('SELECT COUNT(*) as cnt FROM outreach_suppressions').first<{ cnt: number }>();
    expect(Number(beforePost?.cnt ?? 0)).toBe(0);

    // POST RFC 8058 One-Click Unsubscribe writes hashed email(s) + repo to outreach_suppressions
    const postUnsub = await SELF.fetch(unsubUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click',
    });
    expect(postUnsub.status).toBe(200);
    const afterPost = await env.MONITOR_DB!.prepare('SELECT COUNT(*) as cnt FROM outreach_suppressions').first<{ cnt: number }>();
    // 2 emails + 1 repo = 3 suppression rows
    expect(Number(afterPost?.cnt ?? 0)).toBe(3);

    // A future new paper from the same suppressed author email MUST be blocked (skipped_suppressed)
    await recordVerifiedGold('alice-lab-2', 'lyapunov-control-v2', SHA_G2, 70);
    network.resetHandlers();
    installMockExternalWorld({
      oaiRecordsBySet: {
        'eess.SY': [
          {
            arxivId: '2612.10002',
            title: 'Verified Lyapunov Control Bounds in Lean 4 Part Two',
            authors: ['Alice Researcher'],
            comments: 'Lean 4 artifact: https://github.com/alice-lab-2/lyapunov-control-v2',
            abstract: 'We formalize Lyapunov stability bounds in Lean 4 with Mathlib4.',
          },
        ],
      },
      arxivSourcesById: {
        '2612.10002': {
          eprint: `\\documentclass{article}\\author{Alice Researcher}\\email{alice.researcher@usc.edu}\\begin{document}\\maketitle\\end{document}`,
        },
      },
      repos: [
        {
          owner: 'alice-lab-2',
          repo: 'lyapunov-control-v2',
          commitSha: SHA_G2,
          files: {
            ...GOLD_LEAN_FILES,
            'README.md': '# Verified Lyapunov Control Bounds Part Two\nCompanion for arXiv:2612.10002 by Alice Researcher.\n## Scope\nClean.\n## Theorem Correspondence\n| Thm 1 | `Lyapunov.main_stability` |\n',
          },
        },
      ],
    });

    const run2Res = await SELF.fetch('https://monitor.test.local/admin/run', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        synchronous: true,
        fromDate: '2026-12-11',
        untilDate: '2026-12-12',
        oaiDelayMs: 0,
        maxPollAttempts: 1,
        pollIntervalMs: 0,
        autoOutreachPaceMs: 0,
      }),
    });
    expect(run2Res.status).toBe(200);
    const run2Json = (await run2Res.json()) as {
      autoOutreachSentCount: number;
      autoOutreachOutcomes: Array<{ status: string }>;
    };
    expect(run2Json.autoOutreachSentCount).toBe(0);
    expect(run2Json.autoOutreachOutcomes[0]?.status).toBe('skipped_suppressed');
    // Only 1 additional email sent (operator digest), NOT an author email
    expect(emails.sent).toHaveLength(3);
    expect(emails.sent[2]!.html).toContain('Manual Send Needed (skipped_suppressed)');
  });

  it('falls back to GitHub commit email when arXiv and GitHub profile lack emails, and forwards inbound replies via workerEntry.email()', async () => {
    await recordVerifiedGold('commit-lab', 'lyapunov-control', SHA_G1, 33);

    installMockExternalWorld({
      oaiRecordsBySet: {
        'eess.SY': [
          {
            arxivId: '2612.10001',
            title: 'Verified Lyapunov Control Bounds in Lean 4',
            authors: ['Alice Researcher'],
            comments: 'Lean 4 artifact: https://github.com/commit-lab/lyapunov-control',
            abstract: 'We formalize Lyapunov stability bounds in Lean 4 with Mathlib4.',
          },
        ],
      },
      repos: [
        {
          owner: 'commit-lab',
          repo: 'lyapunov-control',
          commitSha: SHA_G1,
          files: GOLD_LEAN_FILES,
          ownerProfile: { name: 'Alice Researcher', email: null },
          commits: [
            { authorName: 'Alice Researcher', authorEmail: 'alice.git@stanford.edu' },
          ],
        },
      ],
    });

    const runRes = await SELF.fetch('https://monitor.test.local/admin/run', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        synchronous: true,
        fromDate: '2026-12-10',
        untilDate: '2026-12-11',
        oaiDelayMs: 0,
        maxPollAttempts: 1,
        pollIntervalMs: 0,
        autoOutreachPaceMs: 0,
      }),
    });
    expect(runRes.status).toBe(200);
    expect(emails.sent).toHaveLength(2);
    expect(emails.sent[0]!.to).toBe('alice.git@stanford.edu');
    expect(emails.sent[1]!.html).toContain('GitHub commit');

    // Verify workerEntry.email() dual-forwards inbound replies to both operator addresses
    const forwarded: string[] = [];
    const inbound: InboundEmailMessage = {
      from: 'alice.git@stanford.edu',
      to: 'cleansheet@scotthmoeller.com',
      headers: new Headers(),
      async forward(dest: string) {
        forwarded.push(dest);
      },
      setReject() {
        throw new Error('Should not reject');
      },
    };
    await workerEntry.email(inbound, env);
    expect(forwarded).toEqual(['op1@example.org', 'op2@example.org']);

    // Verify once-ever author deduplication: a completely different paper & repo from the same author email is NEVER emailed twice
    await recordVerifiedGold('second-org', 'second-gold-repo', SHA_G2, 80);
    network.resetHandlers();
    installMockExternalWorld({
      oaiRecordsBySet: {
        'eess.SY': [
          {
            arxivId: '2612.10055',
            title: 'Second Verified Lyapunov Paper in Lean 4',
            authors: ['Alice Researcher'],
            comments: 'Lean 4 artifact: https://github.com/second-org/second-gold-repo',
            abstract: 'We formalize a second Lyapunov stability theorem in Lean 4 with Mathlib4.',
          },
        ],
      },
      arxivSourcesById: {
        '2612.10055': {
          eprint: '\\documentclass{article}\\author{Alice Researcher}\\email{alice.git@stanford.edu}\\begin{document}\\maketitle\\end{document}',
        },
      },
      repos: [
        {
          owner: 'second-org',
          repo: 'second-gold-repo',
          commitSha: SHA_G2,
          files: {
            ...GOLD_LEAN_FILES,
            'README.md': '# Second Verified Lyapunov Paper\nCompanion for arXiv:2612.10055 by Alice Researcher.\n## Scope\nClean.\n## Theorem Correspondence\n| Thm 1 | `Lyapunov.main_stability` |\n',
          },
        },
      ],
    });

    const repeatAuthorRun = await SELF.fetch('https://monitor.test.local/admin/run', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        synchronous: true,
        fromDate: '2026-12-11',
        untilDate: '2026-12-12',
        oaiDelayMs: 0,
        maxPollAttempts: 1,
        pollIntervalMs: 0,
        autoOutreachPaceMs: 0,
      }),
    });
    expect(repeatAuthorRun.status).toBe(200);
    const repeatJson = (await repeatAuthorRun.json()) as {
      autoOutreachSentCount: number;
      autoOutreachOutcomes: Array<{ status: string }>;
    };
    expect(repeatJson.autoOutreachSentCount).toBe(0);
    expect(repeatJson.autoOutreachOutcomes[0]?.status).toBe('skipped_already_contacted');
    // Only the operator digest went out (2 from run 1 + 1 digest from run 2 = 3 total)
    expect(emails.sent).toHaveLength(3);
  });

  it('supports controlled backlog preview and single-entry send via POST /admin/send-gold-outreach', async () => {
    await recordVerifiedGold('backlog-lab', 'lyapunov-control', SHA_G1, 77);
    installMockExternalWorld({
      oaiRecordsBySet: {
        'eess.SY': [
          {
            arxivId: '2612.10001',
            title: 'Verified Lyapunov Control Bounds in Lean 4',
            authors: ['Alice Researcher'],
            comments: 'Lean 4 artifact: https://github.com/backlog-lab/lyapunov-control',
            abstract: 'We formalize Lyapunov stability bounds in Lean 4 with Mathlib4.',
          },
        ],
      },
      arxivSourcesById: {
        '2612.10001': {
          eprint: '\\documentclass{article}\\author{Alice Researcher}\\email{alice.backlog@usc.edu}\\begin{document}\\maketitle\\end{document}',
        },
      },
      repos: [
        {
          owner: 'backlog-lab',
          repo: 'lyapunov-control',
          commitSha: SHA_G1,
          files: GOLD_LEAN_FILES,
        },
      ],
    });

    // Simulate a prior run where auto-outreach was skipped (so digest_emailed_at is set, operator_status='pending')
    const priorRun = await SELF.fetch('https://monitor.test.local/admin/run', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        synchronous: true,
        skipAutoOutreach: true,
        fromDate: '2026-12-10',
        untilDate: '2026-12-11',
        oaiDelayMs: 0,
        maxPollAttempts: 1,
        pollIntervalMs: 0,
      }),
    });
    expect(priorRun.status).toBe(200);
    expect(emails.sent).toHaveLength(1); // Only operator digest

    // Dry-run preview discovers email without sending
    const previewRes = await SELF.fetch('https://monitor.test.local/admin/send-gold-outreach', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ dryRun: true, sinceDate: '2026-12-01T00:00:00Z' }),
    });
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as {
      wouldSendCount: number;
      sentCount: number;
      results: Array<{ entryId: string; recipients: string[]; emailSource: string }>;
    };
    expect(previewJson.sentCount).toBe(0);
    expect(previewJson.wouldSendCount).toBe(1);
    expect(previewJson.results[0]!.recipients).toEqual(['alice.backlog@usc.edu']);
    expect(previewJson.results[0]!.emailSource).toBe('arxiv_latex');
    expect(emails.sent).toHaveLength(1);

    // Live send of 1 backlog item delivers email and records in outreach_sent_recipients
    const sendRes = await SELF.fetch('https://monitor.test.local/admin/send-gold-outreach', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ limit: 1, sinceDate: '2026-12-01T00:00:00Z' }),
    });
    expect(sendRes.status).toBe(200);
    const sendJson = (await sendRes.json()) as { sentCount: number };
    expect(sendJson.sentCount).toBe(1);
    expect(emails.sent).toHaveLength(2);
    expect(emails.sent[1]!.to).toBe('alice.backlog@usc.edu');

    const sentLedger = await env.MONITOR_DB!.prepare('SELECT COUNT(*) as cnt FROM outreach_sent_recipients').first<{ cnt: number }>();
    expect(Number(sentLedger?.cnt ?? 0)).toBe(1);
  });
});
