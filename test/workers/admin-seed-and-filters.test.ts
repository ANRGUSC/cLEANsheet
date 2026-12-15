import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildDynamicCacheKey, type DynamicAttestationV2 } from '../../src/core';
import type { OperatorTriageRow, RepoImpactCheckRow } from '../../monitor-worker/src/types';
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

const SEED_SHA = '94cc56f0efcfa8c83605123613f70c916dc3dd75';
const OLD_PINNED_SHA = 'b2'.repeat(20);
const PRE_DISCOVERY_HEAD_SHA = 'c3'.repeat(20);
const SILVER_V1_SHA = 'd4'.repeat(20);
const SILVER_V2_SHA = 'e5'.repeat(20);
const GOLD_UPGRADE_SHA = 'f6'.repeat(20);

const SILVER_TWO_WARN_FILES: Record<string, string> = {
  'README.md': [
    '# Demo Silver Lean 4',
    'Companion for arXiv:2612.60002.',
    '## Scope & Limitations',
    'Clean discrete bounds.',
    '## Theorem Correspondence',
    '| Paper Result | Lean Declaration |',
    '| --- | --- |',
    '| Theorem 1 | `SilverDemo.ok` |',
    '## AI Disclosure',
    'Assisted by Claude.',
  ].join('\n'),
  LICENSE: 'MIT License\n',
  'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
  'lakefile.toml': [
    'name = "silver_demo"',
    'defaultTargets = ["SilverDemo"]',
    '[[require]]',
    'name = "mathlib"',
    'git = "https://github.com/leanprover-community/mathlib4.git"',
    '[[lean_lib]]',
    'name = "SilverDemo"',
  ].join('\n'),
  'lake-manifest.json': JSON.stringify({
    version: '1.1.0',
    packages: [
      {
        type: 'git',
        name: 'mathlib',
        url: 'https://github.com/leanprover-community/mathlib4.git',
        rev: 'e'.repeat(40),
      },
    ],
  }),
  // Two Gold-gating warnings: Cat 2 (`#eval`) + missing CI & `#print axioms` -> Static Silver
  'SilverDemo.lean': [
    'import Mathlib',
    'theorem ok : True := trivial',
    'example : ∃ x : Nat, x = 0 := ⟨0, rfl⟩',
    '#eval 1 + 1',
  ].join('\n'),
};

const SILVER_ONE_WARN_FILES: Record<string, string> = {
  ...SILVER_TWO_WARN_FILES,
  // Removes `#eval` warning, but still lacks CI & `#print axioms` -> remains Static Silver (non-material delta)
  'SilverDemo.lean': [
    'import Mathlib',
    'theorem ok : True := trivial',
    'example : ∃ x : Nat, x = 0 := ⟨0, rfl⟩',
  ].join('\n'),
};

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

describe('Phase 4 real-workerd coverage: T17 /admin/seed, T18 /admin/check-impact, /feed.json filters & pre-discovery HEAD guard', () => {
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

  it('T17: idempotently seeds historical Verified Gold repos from legacy 2.0.0 VERIFY_CACHE KV without re-emailing', async () => {
    vi.setSystemTime(new Date('2026-12-02T01:00:00Z'));

    const legacyKey = buildDynamicCacheKey(
      'electronjoe',
      'lifo-backpressure-lean',
      SEED_SHA,
      '',
      '2.0.0',
    );
    await env.VERIFY_CACHE!.put(
      `result:${legacyKey}`,
      JSON.stringify({
        status: 'cached',
        cachedAt: '2026-11-29T04:54:11Z',
        attestation: {
          source: 'worker-verified-cache',
          schemaVersion: 'cleansheet-dynamic.v2',
          verifierVersion: '2.0.0',
          commitSha: SEED_SHA,
          buildStatus: 'pass',
          buildPassed: true,
          axiomClean: true,
          checkedTheorems: 122,
          unexpectedAxioms: [],
          executedAt: '2026-11-29T04:54:08Z',
          runnerEnvironment: 'github-hosted',
          verifiedWorkflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@refs/heads/main',
          checkRunUrl: 'https://github.com/ANRGUSC/cLEANsheet/actions/runs/46226359760',
        } satisfies DynamicAttestationV2,
      }),
    );

    installMockExternalWorld({
      oaiRecordsBySet: {},
      repos: [
        {
          owner: 'electronjoe',
          repo: 'lifo-backpressure-lean',
          commitSha: SEED_SHA,
          files: GOLD_LEAN_FILES,
        },
      ],
    });

    const payload = {
      entries: [
        {
          owner: 'electronjoe',
          repo: 'lifo-backpressure-lean',
          commitSha: SEED_SHA,
          subdir: '',
          arxivId: '1008.4895',
          arxivVersion: 2,
          title: 'LIFO-Backpressure Achieves Near-Optimal Utility-Delay Tradeoff',
          authors: ['Longbo Huang', 'Scott Moeller', 'Michael J. Neely', 'Bhaskar Krishnamachari'],
          primaryCategory: 'cs.NI',
          categories: ['cs.NI'],
          role4way: 'eng_algorithmic_proof',
        },
      ],
    };

    const res1 = await SELF.fetch('https://monitor.test.local/admin/seed', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    expect(res1.status).toBe(200);
    const json1 = (await res1.json()) as {
      seededCount: number;
      results: Array<{ status: string; dynamicStatus: string; checkedTheorems: number }>;
    };
    expect(json1.seededCount).toBe(1);
    expect(json1.results[0]?.status).toBe('seeded');
    expect(json1.results[0]?.dynamicStatus).toBe('verified_gold');
    expect(json1.results[0]?.checkedTheorems).toBe(122);

    // Seeded entry has digest_emailed_at populated so it will never be re-emailed
    const triage = await env.MONITOR_DB!.prepare('SELECT * FROM operator_triage LIMIT 1').first<OperatorTriageRow>();
    expect(triage?.digest_emailed_at).toBe('2026-12-02T01:00:00Z');
    expect(triage?.operator_status).toBe('sent');

    // Second identical seed call is idempotent
    const res2 = await SELF.fetch('https://monitor.test.local/admin/seed', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    expect(res2.status).toBe(200);
    const json2 = (await res2.json()) as { seededCount: number; skippedCount: number };
    expect(json2.seededCount).toBe(0);
    expect(json2.skippedCount).toBe(1);

    // Immediately visible in GET /feed.json?status=verified_gold&role=eng_algorithmic_proof&category=cs.NI
    const feedRes = await SELF.fetch(
      'https://monitor.test.local/feed.json?status=verified_gold&role=eng_algorithmic_proof&category=cs.NI',
    );
    expect(feedRes.status).toBe(200);
    const feedJson = (await feedRes.json()) as {
      count: number;
      entries: Array<{ repoName: string; checkedTheorems: number }>;
    };
    expect(feedJson.count).toBe(1);
    expect(feedJson.entries[0]?.repoName).toBe('lifo-backpressure-lean');
    expect(feedJson.entries[0]?.checkedTheorems).toBe(122);

    // Subsequent weekday monitor run does NOT re-email the seeded repo
    const quietRun = await runSync({ fromDate: '2026-12-01', untilDate: '2026-12-02' });
    expect(quietRun.digestSent).toBe(false);
    expect(emails.sent).toHaveLength(0);
  });

  it('T7 & T13: enforces /feed.json query filters, CORS OPTIONS preflight, hidden-row isolation, and /s/:shortId error paths', async () => {
    const publicId = 'cb2e0a1efc5a3b7003aaf1812cb22e2b0d853dbe314d7797fa8c954e253a23cb';
    const hiddenId = 'deadbeef00112233445566778899aabbccddeeff00112233445566778899aabb';

    const insertSql = `INSERT INTO feed_entries (
      id, arxiv_id, arxiv_version, is_retroactive_addition,
      submitted_at, updated_at, discovered_at,
      primary_category, categories_json, title, authors_json,
      repo_owner, repo_name, commit_sha, subdir,
      lean_toolchain, owned_loc, owned_lean_files, paradigm,
      static_tier, static_summary_json, dynamic_status, dynamic_verifier_version,
      checked_theorems, axiom_clean, attestation_url,
      permalink_url, snapshot_r2_key, role_4way, role_confidence, role_model, visibility
    ) VALUES (?, ?, 1, 0, '2026-11-30T10:00:00Z', '2026-11-30T10:00:00Z', '2026-12-01T03:05:00Z',
      ?, ?, ?, '["Alice"]', 'owner', ?, ?, '',
      'leanprover/lean4:v4.20.0', 1000, 5, 'P1',
      'Gold', '{}', ?, '2.1.0', 50, 1, null,
      ?, 'snapshots/k.v1.json', ?, 0.95, 'gemini-flash-latest', ?)`;

    await env.MONITOR_DB!.prepare(insertSql)
      .bind(
        publicId,
        '2611.41065',
        'eess.SP',
        '["eess.SP"]',
        'Public Verified Entry',
        'dtw-lean',
        SEED_SHA,
        'verified_gold',
        `https://anrgusc.github.io/cLEANsheet/?repo=owner%2Fdtw-lean&ref=${SEED_SHA}`,
        'eng_algorithmic_proof',
        'public',
      )
      .run();

    await env.MONITOR_DB!.prepare(insertSql)
      .bind(
        hiddenId,
        '2611.99999',
        'eess.SP',
        '["eess.SP"]',
        'Hidden Entry Must Not Leak',
        'secret-lean',
        SEED_SHA,
        'verified_gold',
        `https://anrgusc.github.io/cLEANsheet/?repo=owner%2Fsecret-lean&ref=${SEED_SHA}`,
        'eng_algorithmic_proof',
        'hidden',
      )
      .run();

    // OPTIONS CORS preflight
    const preflight = await SELF.fetch('https://monitor.test.local/feed.json', { method: 'OPTIONS' });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe('*');

    // Non-matching category returns 0; matching returns 1 and hides hidden row
    const noMatch = await SELF.fetch('https://monitor.test.local/feed.json?category=math.OC');
    expect(noMatch.status).toBe(200);
    expect(((await noMatch.json()) as { count: number }).count).toBe(0);

    const matched = await SELF.fetch(
      'https://monitor.test.local/feed.json?status=verified_gold&role=eng_algorithmic_proof&category=eess.SP',
    );
    expect(matched.status).toBe(200);
    expect(matched.headers.get('Cache-Control')).toContain('max-age=600');
    const matchedText = await matched.text();
    expect(matchedText).not.toContain('Hidden Entry Must Not Leak');
    const matchedJson = JSON.parse(matchedText) as { count: number; entries: Array<{ shortId: string }> };
    expect(matchedJson.count).toBe(1);
    expect(matchedJson.entries[0]?.shortId).toBe('cb2e0a1efc');

    // Invalid status or role returns 400
    expect((await SELF.fetch('https://monitor.test.local/feed.json?status=bogus')).status).toBe(400);
    expect((await SELF.fetch('https://monitor.test.local/feed.json?role=bogus')).status).toBe(400);

    // /s/:shortId valid redirect, hidden -> 404, missing -> 404, malformed -> 400
    const okShort = await SELF.fetch('https://monitor.test.local/s/cb2e0a1efc', { redirect: 'manual' });
    expect(okShort.status).toBe(302);
    expect((await SELF.fetch('https://monitor.test.local/s/deadbeef00', { redirect: 'manual' })).status).toBe(404);
    expect((await SELF.fetch('https://monitor.test.local/s/aaaaaaaaaa', { redirect: 'manual' })).status).toBe(404);
    expect((await SELF.fetch('https://monitor.test.local/s/!bad!', { redirect: 'manual' })).status).toBe(400);
  });

  it('T18 & T21: tracks minor Silver warning drop via /admin/check-impact & /admin/impact without emailing a false material upgrade banner, then emails once on Gold upgrade', async () => {
    // Day 1 (Tuesday): discover Silver repo (2 warnings)
    vi.setSystemTime(new Date('2026-12-01T03:00:00Z'));
    installMockExternalWorld({
      oaiRecordsBySet: {
        'eess.SY': [
          {
            arxivId: '2612.60002',
            title: 'Demo Silver Lean 4 Control Bounds',
            comments: 'Code: https://github.com/jane-lab/silver-demo',
            abstract: 'We formalize control bounds in Lean 4 with Mathlib4.',
          },
        ],
      },
      repos: [
        {
          owner: 'jane-lab',
          repo: 'silver-demo',
          commitSha: SILVER_V1_SHA,
          commitDate: '2026-11-30T12:00:00Z',
          files: SILVER_TWO_WARN_FILES,
        },
      ],
    });
    const day1 = await runSync({ fromDate: '2026-11-30', untilDate: '2026-12-01' });
    expect(day1.digestSent).toBe(true);
    expect(emails.sent).toHaveLength(1);

    // Day 4 (Friday): minor commit drops 1 warning while staying Silver -> tracked via /admin/check-impact & /admin/impact,
    // but Friday digest does NOT emit a material-upgrade banner!
    vi.setSystemTime(new Date('2026-12-04T03:00:00Z'));
    network.resetHandlers();
    installMockExternalWorld({
      oaiRecordsBySet: {},
      repos: [
        {
          owner: 'jane-lab',
          repo: 'silver-demo',
          commitSha: SILVER_V2_SHA,
          commitDate: '2026-12-03T12:00:00Z',
          files: SILVER_ONE_WARN_FILES,
        },
      ],
    });

    const checkRes = await SELF.fetch('https://monitor.test.local/admin/check-impact', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ limit: 10 }),
    });
    expect(checkRes.status).toBe(200);
    const checkJson = (await checkRes.json()) as {
      checked: number;
      commitsChanged: number;
      improvedCount: number;
      results: RepoImpactCheckRow[];
    };
    expect(checkJson.checked).toBe(1);
    expect(checkJson.commitsChanged).toBe(1);
    expect(checkJson.improvedCount).toBe(1);
    expect(checkJson.results[0]?.latest_static_tier).toBe('Silver');

    const impactGetRes = await SELF.fetch('https://monitor.test.local/admin/impact?onlyImproved=true', {
      headers: { Authorization: `Bearer ${TEST_ADMIN_TOKEN}` },
    });
    expect(impactGetRes.status).toBe(200);
    const impactGetJson = (await impactGetRes.json()) as {
      improvedCount: number;
      checks: RepoImpactCheckRow[];
    };
    expect(impactGetJson.improvedCount).toBe(1);
    expect(impactGetJson.checks[0]?.latest_commit_sha).toBe(SILVER_V2_SHA);

    // Friday run emits heartbeat only (no material upgrade banner for Silver -> Silver warning drop)
    const friMinor = await runSync({ fromDate: '2026-12-03', untilDate: '2026-12-04', checkImpact: true });
    expect(friMinor.digestSent).toBe(true);
    expect(emails.sent).toHaveLength(2);
    expect(emails.sent[1]!.subject).toContain('Heartbeat');
    expect(emails.sent[1]!.text).not.toContain('Author Improvements Detected');

    // Next Friday: repo actually upgrades Silver -> Gold -> emits 1 material-upgrade banner
    vi.setSystemTime(new Date('2026-12-11T03:00:00Z'));
    network.resetHandlers();
    installMockExternalWorld({
      oaiRecordsBySet: {},
      repos: [
        {
          owner: 'jane-lab',
          repo: 'silver-demo',
          commitSha: GOLD_UPGRADE_SHA,
          commitDate: '2026-12-10T12:00:00Z',
          files: GOLD_LEAN_FILES,
        },
      ],
    });
    const friGold = await runSync({ fromDate: '2026-12-10', untilDate: '2026-12-11' });
    expect(friGold.digestSent).toBe(true);
    expect(emails.sent).toHaveLength(3);
    expect(emails.sent[2]!.subject).toContain('1 Author Improvement');
    expect(emails.sent[2]!.text).toContain('Silver → Gold');
  });

  it('regression: never emits a false impact alert when default-branch HEAD predates discovery AND suppresses different arXiv papers linking an already-emailed repo', async () => {
    // Friday 1 (2026-12-04): paper links an older commit-pinned Bronze SHA, while HEAD is ALREADY Gold (pushed Nov 14 — BEFORE Dec 4 discovery!)
    vi.setSystemTime(new Date('2026-12-04T10:30:00Z'));
    installMockExternalWorld({
      oaiRecordsBySet: {
        'eess.SY': [
          {
            arxivId: '2612.70001',
            title: 'Pre-Discovery HEAD Guard in Lean 4',
            comments: `Lean 4 artifact: https://github.com/hist-lab/prehead-lean/tree/${OLD_PINNED_SHA}`,
            abstract: 'We formalize control theorems in Lean 4 using Mathlib4.',
          },
        ],
      },
      repos: [
        {
          owner: 'hist-lab',
          repo: 'prehead-lean',
          defaultBranch: 'master',
          commitSha: PRE_DISCOVERY_HEAD_SHA,
          commitDate: '2026-11-14T21:32:35Z',
          files: {
            ...GOLD_LEAN_FILES,
            'README.md': '# Pre-Discovery HEAD Guard in Lean 4\nCompanion for arXiv:2612.70001.\n## Scope\nClean.\n## Theorem Correspondence\n| Thm 1 | `main` |\n## AI Disclosure\nClaude.',
          },
          extraCommits: {
            [OLD_PINNED_SHA]: {
              sha: OLD_PINNED_SHA,
              commitDate: '2026-10-04T21:04:50Z',
              files: {
                ...BRONZE_LEAN_FILES,
                'README.md': '# Pre-Discovery HEAD Guard in Lean 4\nCompanion for arXiv:2612.70001.',
              },
            },
          },
        },
      ],
    });

    const fri1 = await runSync({ fromDate: '2026-12-03', untilDate: '2026-12-04', checkImpact: true });
    expect(fri1.auditedCount).toBe(1);
    expect(fri1.digestSent).toBe(true);
    expect(emails.sent).toHaveLength(1);
    expect(emails.sent[0]!.text).not.toContain('Author Improvements Detected');

    // Monday (2026-12-07): a DIFFERENT arXiv paper pointing to the exact same already-emailed repo -> suppressed, 0 emails!
    vi.setSystemTime(new Date('2026-12-07T03:00:00Z'));
    network.resetHandlers();
    installMockExternalWorld({
      oaiRecordsBySet: {
        'eess.SY': [
          {
            arxivId: '2612.70002',
            title: 'Follow-Up Paper Sharing Already-Emailed Repo in Lean 4',
            comments: 'Lean 4 artifact: https://github.com/hist-lab/prehead-lean',
            abstract: 'We reuse our Lean 4 formalization with Mathlib4.',
          },
        ],
      },
      repos: [
        {
          owner: 'hist-lab',
          repo: 'prehead-lean',
          defaultBranch: 'master',
          commitSha: PRE_DISCOVERY_HEAD_SHA,
          commitDate: '2026-11-14T21:32:35Z',
          files: {
            ...GOLD_LEAN_FILES,
            'README.md': '# Follow-Up Paper Sharing Already-Emailed Repo in Lean 4\nCompanion for arXiv:2612.70002.',
          },
        },
      ],
    });
    const mon = await runSync({ fromDate: '2026-12-06', untilDate: '2026-12-07' });
    expect(mon.digestSent).toBe(false);
    expect(emails.sent).toHaveLength(1);

    // Friday 2 (2026-12-11): even though entry was emailed last week, HEAD commit (Nov 14) STILL predates Dec 4 discovery -> 0 false impact alerts!
    vi.setSystemTime(new Date('2026-12-11T03:00:00Z'));
    network.resetHandlers();
    installMockExternalWorld({
      oaiRecordsBySet: {},
      repos: [
        {
          owner: 'hist-lab',
          repo: 'prehead-lean',
          defaultBranch: 'master',
          commitSha: PRE_DISCOVERY_HEAD_SHA,
          commitDate: '2026-11-14T21:32:35Z',
          files: GOLD_LEAN_FILES,
        },
      ],
    });
    const fri2 = await runSync({ fromDate: '2026-12-10', untilDate: '2026-12-11', checkImpact: true });
    expect(fri2.digestSent).toBe(true);
    expect(emails.sent).toHaveLength(2);
    expect(emails.sent[1]!.subject).toContain('Heartbeat');
    expect(emails.sent[1]!.text).not.toContain('Author Improvements Detected');
  });

  it('T19: re-audits a historical Silver entry via POST /admin/reaudit -> Verified Gold -> preview & send via POST /admin/send-gold-outreach without re-opening sent rows', async () => {
    vi.setSystemTime(new Date('2026-12-16T00:00:00Z'));

    const reauditSha = 'a1'.repeat(20);
    const entryId = '47e95ea4c9502ae9d65a4f5dbfbcc5106af9858a290193bd778a77ab24555395';
    const r2Key = `snapshots/2612.14888/v1/${reauditSha.slice(0, 12)}-92e89a1e.v1.json`;

    // Seed an older Silver D1 row + R2 snapshot (as stored before the Cat 2 & umlaut attribution fix)
    const cachedAtt: DynamicAttestationV2 = {
      source: 'worker-verified-cache',
      schemaVersion: 'cleansheet-dynamic.v2',
      verifierVersion: '2.2.0',
      commitSha: reauditSha,
      subdir: 'lean',
      buildStatus: 'pass',
      buildPassed: true,
      axiomClean: true,
      checkedTheorems: 167,
      unexpectedAxioms: [],
      executedAt: '2026-12-11T03:15:00Z',
      runnerEnvironment: 'github-hosted',
      verifiedWorkflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@refs/heads/main',
      checkRunUrl: 'https://github.com/ANRGUSC/cLEANsheet/actions/runs/48999999',
    };
    await env.SNAPSHOT_BUCKET!.put(
      r2Key,
      JSON.stringify({
        schemaVersion: 'cleansheet-snapshot.v1',
        capturedAt: '2026-12-11T03:02:33Z',
        dynamicAttestation: cachedAtt,
      }),
    );

    await env.MONITOR_DB!.prepare(
      `INSERT INTO feed_entries (
        id, arxiv_id, arxiv_version, is_retroactive_addition,
        submitted_at, updated_at, discovered_at, primary_category, categories_json,
        title, authors_json, repo_owner, repo_name, commit_sha, subdir,
        lean_toolchain, owned_loc, owned_lean_files, paradigm,
        static_tier, static_summary_json, dynamic_status,
        dynamic_verifier_version, checked_theorems, axiom_clean, attestation_url,
        permalink_url, snapshot_r2_key, role_4way, role_confidence, role_model, visibility
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        entryId,
        '2612.14888',
        1,
        0,
        '2026-12-10T00:00:00Z',
        '2026-12-10T00:00:00Z',
        '2026-12-11T03:02:33Z',
        'math.OC',
        '["math.OC"]',
        'A Continuous Reformulation for MBNLPs Satisfying Constraint Qualifications',
        '["Andreas Horl\\\\\\"ander","Martin Schmidt"]',
        'AndreasHorlaender',
        'Cont-Reform-with-CQ',
        reauditSha,
        'lean',
        'leanprover/lean4:v4.34.0',
        200,
        2,
        'P1',
        'Silver',
        '{"tier":"Silver"}',
        'build_passed_static_silver',
        '2.2.0',
        167,
        1,
        cachedAtt.checkRunUrl,
        'https://anrgusc.github.io/cLEANsheet/?repo=AndreasHorlaender%2FCont-Reform-with-CQ',
        r2Key,
        'unclassified',
        null,
        null,
        'public',
      )
      .run();

    await env.MONITOR_DB!.prepare(
      `INSERT INTO operator_triage (
        entry_id, first_digest_run_id, digest_emailed_at,
        attribution_score, attribution_signals,
        draft_outreach_kind, draft_email_subject, draft_email_body,
        operator_status, debug_notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        entryId,
        'run-old',
        '2026-12-11T03:23:27Z',
        0.45,
        '{"authorLastNameMatch":false}',
        'celebrate_build_passed_silver',
        'Old Silver Subject',
        'Old Silver Body',
        'pending',
        null,
      )
      .run();

    // Also seed a misattributed cited repo (`ckkogler`) to verify `hideMisattributed: true`
    const misId = '1646879202aad1ab69618b86c63aca24222aa0e8c2487059732b58ccff3fc925';
    const misSha = 'b3'.repeat(20);
    await env.MONITOR_DB!.prepare(
      `INSERT INTO feed_entries (
        id, arxiv_id, arxiv_version, is_retroactive_addition,
        submitted_at, updated_at, discovered_at, primary_category, categories_json,
        title, authors_json, repo_owner, repo_name, commit_sha, subdir,
        lean_toolchain, owned_loc, owned_lean_files, paradigm,
        static_tier, static_summary_json, dynamic_status,
        dynamic_verifier_version, checked_theorems, axiom_clean, attestation_url,
        permalink_url, snapshot_r2_key, role_4way, role_confidence, role_model, visibility
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        misId,
        '2612.03757',
        2,
        0,
        '2026-12-03T00:00:00Z',
        '2026-12-08T00:00:00Z',
        '2026-12-09T03:03:49Z',
        'math.DS',
        '["math.DS"]',
        'Affine recursions in random environments and the Hausdorff dimension of fractal interpolation surfaces',
        '["Robert Ma{\\\\l}ysz"]',
        'ckkogler',
        'exact-overlaps-one-dim-lean',
        misSha,
        '',
        'leanprover/lean4:v4.35.0',
        100,
        1,
        'P4',
        'Silver',
        '{"tier":"Silver"}',
        'static_only_over_cap',
        null,
        null,
        null,
        null,
        'https://anrgusc.github.io/cLEANsheet/?repo=ckkogler%2Fexact-overlaps-one-dim-lean',
        `snapshots/2612.03757/v2/${misSha.slice(0, 12)}-cdb4ee2a.v1.json`,
        'pure_math_or_tcs',
        0.9,
        'gemini',
        'public',
      )
      .run();
    await env.MONITOR_DB!.prepare(
      `INSERT INTO operator_triage (
        entry_id, first_digest_run_id, digest_emailed_at,
        attribution_score, attribution_signals,
        draft_outreach_kind, draft_email_subject, draft_email_body,
        operator_status, debug_notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        misId,
        'run-old',
        '2026-12-09T03:10:47Z',
        0.45,
        '{}',
        'review_manually',
        null,
        null,
        'pending',
        null,
      )
      .run();

    installMockExternalWorld({
      oaiRecordsBySet: {},
      arxivSourcesById: {
        '2612.14888': {
          html: '<html><body><a href="mailto:horlaender@uni-trier.de">Andreas Horlaender</a></body></html>',
        },
      },
      repos: [
        {
          owner: 'AndreasHorlaender',
          repo: 'Cont-Reform-with-CQ',
          commitSha: reauditSha,
          description: 'Continuous reformulation for MBNLPs satisfying constraint qualifications in Lean 4',
          files: {
            'README.md': '# Continuous Reformulation for MBNLPs Satisfying Constraint Qualifications\n',
            'lean/lean-toolchain': 'leanprover/lean4:v4.34.0\n',
            'lean/lakefile.toml':
              'name = "cq"\ndefaultTargets = ["CQ", "Audit"]\n[[lean_lib]]\nname = "CQ"\n[[lean_lib]]\nname = "Audit"\n',
            'lean/lake-manifest.json': JSON.stringify({
              packages: [{ type: 'git', name: 'mathlib', rev: 'e'.repeat(40) }],
            }),
            'lean/CQ/Main.lean': 'import Mathlib\ntheorem kkt : True := trivial\n',
            'lean/Audit.lean':
              'import CQ.Main\nimport Lean.Util.CollectAxioms\nopen Lean in\nrun_cmd do\n  let _ ← collectAxioms `kkt\n  pure ()\n',
          },
        },
        {
          owner: 'ckkogler',
          repo: 'exact-overlaps-one-dim-lean',
          commitSha: misSha,
          description: 'Exact overlaps conjecture in 1D',
          files: {
            'README.md':
              '# Exact overlaps conjecture\nFormalizes https://arxiv.org/abs/2610.10511 by Kittle and Kogler on Hausdorff dimension of affine random walks.\n',
            'lean-toolchain': 'leanprover/lean4:v4.35.0\n',
            'lakefile.toml': 'name = "eo"\n[[lean_lib]]\nname = "EO"\n',
            'lake-manifest.json': JSON.stringify({
              packages: [{ type: 'git', name: 'mathlib', rev: 'e'.repeat(40) }],
            }),
            'EO/Main.lean': 'theorem t : True := trivial\n#print axioms t\n',
          },
        },
      ],
    });

    // 1. Re-audit both entries via POST /admin/reaudit (using short ID prefixes)
    const reauditRes = await SELF.fetch('https://monitor.test.local/admin/reaudit', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        entryIds: [entryId.slice(0, 10), misId.slice(0, 10)],
        hideMisattributed: true,
      }),
    });
    expect(reauditRes.status).toBe(200);
    const reauditJson = (await reauditRes.json()) as {
      updatedCount: number;
      upgradedToGoldCount: number;
      upgradedToVerifiedGoldCount: number;
      hiddenCount: number;
      results: Array<{
        entryId: string;
        staticTier: string;
        dynamicStatus: string;
        attributionScore: number;
        draftOutreachKind: string | null;
        readyForGoldOutreach: boolean;
        visibility: string;
      }>;
    };
    expect(reauditJson.updatedCount).toBe(2);
    expect(reauditJson.upgradedToGoldCount).toBe(2);
    expect(reauditJson.upgradedToVerifiedGoldCount).toBe(1);
    expect(reauditJson.hiddenCount).toBe(1);

    const upgraded = reauditJson.results.find((r) => r.entryId === entryId)!;
    expect(upgraded.staticTier).toBe('Gold');
    expect(upgraded.dynamicStatus).toBe('verified_gold');
    expect(upgraded.attributionScore).toBeGreaterThanOrEqual(0.7);
    expect(upgraded.draftOutreachKind).toBe('celebrate_verified_gold');
    expect(upgraded.readyForGoldOutreach).toBe(true);
    expect(upgraded.visibility).toBe('public');

    const hidden = reauditJson.results.find((r) => r.entryId === misId)!;
    expect(hidden.visibility).toBe('hidden');
    expect(hidden.attributionScore).toBeLessThan(0.25);
    expect(hidden.readyForGoldOutreach).toBe(false);

    // 2. Public /feed.json?status=verified_gold now includes AndreasHorlaender and excludes hidden ckkogler
    const feedRes = await SELF.fetch('https://monitor.test.local/feed.json?status=verified_gold');
    const feedJson = (await feedRes.json()) as { entries: Array<{ id: string }> };
    expect(feedJson.entries.map((e) => e.id)).toEqual([entryId]);

    // 3. Dry-run preview via POST /admin/send-gold-outreach discovers horlaender@uni-trier.de without sending
    const previewRes = await SELF.fetch('https://monitor.test.local/admin/send-gold-outreach', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ entryId: entryId.slice(0, 10), dryRun: true }),
    });
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as {
      wouldSendCount: number;
      sentCount: number;
      results: Array<{ status: string; recipients: string[] }>;
    };
    expect(previewJson.wouldSendCount).toBe(1);
    expect(previewJson.sentCount).toBe(0);
    expect(previewJson.results[0]?.recipients).toEqual(['horlaender@uni-trier.de']);
    expect(emails.sent).toHaveLength(0);

    // 4. Live send via POST /admin/send-gold-outreach sends once!
    const sendRes = await SELF.fetch('https://monitor.test.local/admin/send-gold-outreach', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ entryId: entryId.slice(0, 10), dryRun: false }),
    });
    expect(sendRes.status).toBe(200);
    const sendJson = (await sendRes.json()) as { sentCount: number };
    expect(sendJson.sentCount).toBe(1);
    expect(emails.sent).toHaveLength(1);
    expect(emails.sent[0]!.to).toBe('horlaender@uni-trier.de');
    expect(emails.sent[0]!.text).toContain('cLEANsheet Verified Gold');

    // 5. Re-running POST /admin/reaudit afterward MUST NOT re-open the already-sent entry!
    const reauditAgain = await SELF.fetch('https://monitor.test.local/admin/reaudit', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ entryId: entryId.slice(0, 10) }),
    });
    expect(reauditAgain.status).toBe(200);
    const againJson = (await reauditAgain.json()) as {
      results: Array<{ operatorStatus: string; readyForGoldOutreach: boolean }>;
    };
    expect(againJson.results[0]?.operatorStatus).toBe('sent');
    expect(againJson.results[0]?.readyForGoldOutreach).toBe(false);
  });
});
