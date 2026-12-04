import { describe, expect, it } from 'vitest';
import { buildDynamicCacheKey, type DynamicAttestationV2 } from '../../src/core';
import type { WorkerKvStore } from '../../cloudflare-worker/src/verify';
import {
  compareDigestCandidatePriority,
  computeImpactDelta,
  handleMonitorRequest,
  handleMonitorScheduled,
  isMaterialImpactUpgrade,
  runDailyMonitorPipeline,
  shouldNotifyImpactImprovement,
} from '../../monitor-worker/src/index';
import type {
  FeedEntryRow,
  MonitorD1Database,
  MonitorEmailPayload,
  MonitorR2Bucket,
  OperatorTriageRow,
  RepoImpactCheckRow,
  SnapshotV1,
} from '../../monitor-worker/src/types';

const SHA_1 = 'f'.repeat(40);
const DEP_SHA = 'e'.repeat(40);

const SAMPLE_OAI_XML = `<?xml version="1.0" encoding="UTF-8"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <ListRecords>
    <record>
      <header><identifier>oai:arXiv.org:2611.77777</identifier></header>
      <metadata>
        <arXivRaw xmlns="http://arxiv.org/OAI/arXivRaw/">
          <id>2611.77777</id>
          <authors>Alice Researcher, Bob Engineer</authors>
          <title>Verified Lyapunov Control Bounds in Lean 4</title>
          <categories>eess.SY math.OC</categories>
          <comments>Lean 4 artifact: https://github.com/alice-lab/lyapunov-control-lean</comments>
          <abstract>We formalize Lyapunov control stability bounds in Lean 4 with Mathlib4.</abstract>
          <version version="v1"><date>Mon, 16 Nov 2026 16:00:00 GMT</date></version>
        </arXivRaw>
      </metadata>
    </record>
  </ListRecords>
</OAI-PMH>`;

const EMPTY_OAI_XML = `<OAI-PMH><error code="noRecordsMatch">none</error></OAI-PMH>`;

function makeInMemoryD1(): MonitorD1Database & {
  feedEntries: Map<string, FeedEntryRow>;
  triageRows: Map<string, OperatorTriageRow>;
  impactChecks: Map<string, RepoImpactCheckRow>;
  runsCount: number;
} {
  const feedEntries = new Map<string, FeedEntryRow>();
  const triageRows = new Map<string, OperatorTriageRow>();
  const impactChecks = new Map<string, RepoImpactCheckRow>();
  const state = { runsCount: 0 };

  return {
    feedEntries,
    triageRows,
    impactChecks,
    get runsCount() {
      return state.runsCount;
    },
    prepare(sql: string) {
      let args: unknown[] = [];
      return {
        bind(...vals: unknown[]) {
          args = vals;
          return this;
        },
        async first<T>() {
          if (sql.includes('SELECT id FROM feed_entries WHERE id = ?')) {
            const id = String(args[0]);
            return (feedEntries.has(id) ? { id } : null) as T | null;
          }
          if (
            sql.includes('SELECT id FROM feed_entries') &&
            sql.includes('LOWER(commit_sha) = LOWER(?)')
          ) {
            const owner = String(args[0]).toLowerCase();
            const repo = String(args[1]).toLowerCase();
            const subdir = String(args[2]);
            const sha = String(args[3]).toLowerCase();
            for (const f of feedEntries.values()) {
              if (
                f.repo_owner.toLowerCase() === owner &&
                f.repo_name.toLowerCase() === repo &&
                f.subdir === subdir &&
                f.commit_sha.toLowerCase() === sha
              ) {
                return { id: f.id } as T;
              }
            }
            return null;
          }
          if (
            sql.includes('INNER JOIN operator_triage t ON t.entry_id = f.id') &&
            sql.includes('t.digest_emailed_at IS NOT NULL')
          ) {
            const hasExclude = sql.includes('f.id != ?');
            const excludeId = hasExclude ? String(args[0]) : null;
            const offset = hasExclude ? 1 : 0;
            const arxivId = String(args[offset]);
            const owner = String(args[offset + 1]).toLowerCase();
            const repo = String(args[offset + 2]).toLowerCase();
            const subdir = String(args[offset + 3]);
            for (const f of feedEntries.values()) {
              if (excludeId && f.id === excludeId) continue;
              const t = triageRows.get(f.id);
              if (!t?.digest_emailed_at) continue;
              if (
                f.arxiv_id === arxivId ||
                (f.repo_owner.toLowerCase() === owner &&
                  f.repo_name.toLowerCase() === repo &&
                  f.subdir === subdir)
              ) {
                return { id: f.id } as T;
              }
            }
            return null;
          }
          if (sql.includes('SELECT * FROM operator_triage WHERE entry_id = ?')) {
            const id = String(args[0]);
            return (triageRows.get(id) ?? null) as T | null;
          }
          if (sql.includes('SELECT * FROM repo_impact_checks WHERE entry_id = ?')) {
            const id = String(args[0]);
            return (impactChecks.get(id) ?? null) as T | null;
          }
          return null;
        },
        async all<T>() {
          if (
            sql.includes('FROM feed_entries f') &&
            sql.includes('LEFT JOIN operator_triage t ON t.entry_id = f.id') &&
            sql.includes('WHERE t.digest_emailed_at IS NULL')
          ) {
            const rows = Array.from(feedEntries.values())
              .filter((f) => {
                const t = triageRows.get(f.id);
                return !t || t.digest_emailed_at === null;
              })
              .sort((a, b) => b.discovered_at.localeCompare(a.discovered_at));
            return { results: rows as T[] };
          }
          if (sql.includes('FROM repo_impact_checks')) {
            let rows = Array.from(impactChecks.values());
            if (sql.includes('WHERE improved = 1')) {
              rows = rows.filter((r) => r.improved === 1);
            }
            const limit = Number(args[0] ?? 50);
            return { results: rows.slice(0, limit) as T[] };
          }
          if (sql.includes("WHERE dynamic_status = 'queued'")) {
            return {
              results: Array.from(feedEntries.values()).filter((e) => e.dynamic_status === 'queued') as T[],
            };
          }
          if (sql.includes('substr(id, 1, ?) = ?')) {
            const len = Number(args[0]);
            const prefix = String(args[1]).toLowerCase();
            return {
              results: Array.from(feedEntries.values()).filter(
                (e) => e.visibility === 'public' && e.id.slice(0, len).toLowerCase() === prefix,
              ) as T[],
            };
          }
          if (sql.includes('FROM feed_entries') && sql.includes("visibility = 'public'")) {
            let rows = Array.from(feedEntries.values()).filter((e) => e.visibility === 'public');
            if (sql.includes('t.entry_id IS NULL OR t.digest_emailed_at IS NOT NULL')) {
              rows = rows.filter((e) => {
                const t = triageRows.get(e.id);
                return !t || t.digest_emailed_at !== null;
              });
            }
            let idx = 0;
            if (sql.includes('dynamic_status = ?')) {
              const status = String(args[idx++]);
              rows = rows.filter((e) => e.dynamic_status === status);
            }
            if (sql.includes('role_4way = ?')) {
              const role = String(args[idx++]);
              rows = rows.filter((e) => e.role_4way === role);
            }
            if (sql.includes('primary_category = ?')) {
              const cat = String(args[idx++]);
              rows = rows.filter((e) => e.primary_category === cat);
            }
            const limit = Number(args[idx] ?? 50);
            rows.sort((a, b) => b.discovered_at.localeCompare(a.discovered_at));
            return { results: rows.slice(0, limit) as T[] };
          }
          return { results: [] as T[] };
        },
        async run() {
          if (sql.includes('INSERT INTO monitor_runs')) {
            state.runsCount += 1;
          } else if (sql.includes('INSERT OR IGNORE INTO feed_entries')) {
            const id = String(args[0]);
            if (!feedEntries.has(id)) {
              feedEntries.set(id, {
                id,
                arxiv_id: String(args[1]),
                arxiv_version: Number(args[2]),
                is_retroactive_addition: Number(args[3]),
                submitted_at: String(args[4]),
                updated_at: String(args[5]),
                discovered_at: String(args[6]),
                primary_category: String(args[7]),
                categories_json: String(args[8]),
                title: String(args[9]),
                authors_json: String(args[10]),
                repo_owner: String(args[11]),
                repo_name: String(args[12]),
                commit_sha: String(args[13]),
                subdir: String(args[14]),
                lean_toolchain: (args[15] as string | null) ?? null,
                owned_loc: Number(args[16]),
                owned_lean_files: Number(args[17]),
                paradigm: (args[18] as string | null) ?? null,
                static_tier: String(args[19]),
                static_summary_json: String(args[20]),
                dynamic_status: args[21] as FeedEntryRow['dynamic_status'],
                dynamic_verifier_version: (args[22] as string | null) ?? null,
                checked_theorems: (args[23] as number | null) ?? null,
                axiom_clean: (args[24] as number | null) ?? null,
                attestation_url: (args[25] as string | null) ?? null,
                permalink_url: String(args[26]),
                snapshot_r2_key: String(args[27]),
                role_4way: args[28] as FeedEntryRow['role_4way'],
                role_confidence: (args[29] as number | null) ?? null,
                role_model: (args[30] as string | null) ?? null,
                visibility: (args[31] as 'public' | 'hidden') ?? 'public',
              });
            }
          } else if (sql.includes('INSERT OR IGNORE INTO operator_triage')) {
            const id = String(args[0]);
            if (!triageRows.has(id)) {
              triageRows.set(id, {
                entry_id: id,
                first_digest_run_id: (args[1] as string | null) ?? null,
                digest_emailed_at: (args[2] as string | null) ?? null,
                attribution_score: Number(args[3]),
                attribution_signals: String(args[4]),
                draft_outreach_kind: (args[5] as OperatorTriageRow['draft_outreach_kind']) ?? null,
                draft_email_subject: (args[6] as string | null) ?? null,
                draft_email_body: (args[7] as string | null) ?? null,
                operator_status: (args[8] as OperatorTriageRow['operator_status']) ?? 'pending',
                debug_notes: (args[9] as string | null) ?? null,
              });
            }
          } else if (sql.includes('INSERT INTO repo_impact_checks')) {
            const id = String(args[0]);
            const existing = impactChecks.get(id);
            impactChecks.set(id, {
              entry_id: id,
              repo_owner: String(args[1]),
              repo_name: String(args[2]),
              subdir: String(args[3]),
              baseline_commit_sha: String(args[4]),
              baseline_static_tier: String(args[5]),
              baseline_dynamic_status: args[6] as FeedEntryRow['dynamic_status'],
              baseline_blocker_count: Number(args[7]),
              baseline_warning_count: Number(args[8]),
              latest_commit_sha: String(args[9]),
              latest_static_tier: String(args[10]),
              latest_dynamic_status: args[11] as FeedEntryRow['dynamic_status'],
              latest_blocker_count: Number(args[12]),
              latest_warning_count: Number(args[13]),
              commits_changed: Number(args[14]),
              improved: Number(args[15]),
              improvement_summary: (args[16] as string | null) ?? null,
              last_checked_at: String(args[17]),
              first_improved_at: existing?.first_improved_at ?? ((args[18] as string | null) ?? null),
              last_notified_commit_sha: existing?.last_notified_commit_sha ?? null,
              last_notified_at: existing?.last_notified_at ?? null,
              last_notified_summary: existing?.last_notified_summary ?? null,
            });
          } else if (
            sql.includes('UPDATE repo_impact_checks') &&
            sql.includes('SET last_notified_commit_sha = ?')
          ) {
            const id = String(args[3]);
            const row = impactChecks.get(id);
            if (row) {
              row.last_notified_commit_sha = (args[0] as string | null) ?? null;
              row.last_notified_at = (args[1] as string | null) ?? null;
              row.last_notified_summary = (args[2] as string | null) ?? null;
            }
          } else if (
            sql.includes('UPDATE operator_triage') &&
            sql.includes('SET first_digest_run_id = COALESCE(first_digest_run_id, ?)')
          ) {
            const id = String(args[2]);
            const row = triageRows.get(id);
            if (row) {
              row.first_digest_run_id = row.first_digest_run_id ?? String(args[0]);
              row.digest_emailed_at = row.digest_emailed_at ?? String(args[1]);
            }
          } else if (
            sql.includes('UPDATE operator_triage') &&
            sql.includes('SET digest_emailed_at = COALESCE(digest_emailed_at, ?)')
          ) {
            const id = String(args[2]);
            const row = triageRows.get(id);
            if (row) {
              row.digest_emailed_at = row.digest_emailed_at ?? String(args[0]);
              if (row.operator_status === 'pending') row.operator_status = 'dismissed';
              row.debug_notes = row.debug_notes ?? String(args[1]);
            }
          } else if (sql.includes('UPDATE feed_entries') && sql.includes('SET dynamic_status = ?')) {
            const id = String(args[5]);
            const row = feedEntries.get(id);
            if (row) {
              row.dynamic_status = args[0] as FeedEntryRow['dynamic_status'];
              row.dynamic_verifier_version = (args[1] as string | null) ?? null;
              row.checked_theorems = (args[2] as number | null) ?? null;
              row.axiom_clean = (args[3] as number | null) ?? null;
              row.attestation_url = (args[4] as string | null) ?? null;
            }
          } else if (sql.includes('UPDATE feed_entries') && sql.includes('SET role_4way = ?')) {
            const id = String(args[3]);
            const row = feedEntries.get(id);
            if (row) {
              row.role_4way = args[0] as FeedEntryRow['role_4way'];
              row.role_confidence = (args[1] as number | null) ?? null;
              row.role_model = (args[2] as string | null) ?? null;
            }
          }
          return { success: true };
        },
      };
    },
  };
}

describe('P1-M6: end-to-end daily monitor pipeline, Workflow & admin routes', () => {
  it('runs OAI harvest -> repo audit -> verify.yml dispatch -> KV reconciliation -> scotthmoeller.com digest', async () => {
    const db = makeInMemoryD1();
    const r2Map = new Map<string, string>();
    const r2: MonitorR2Bucket = {
      async get(key) {
        const raw = r2Map.get(key);
        if (!raw) return null;
        return { text: async () => raw, json: async <T>() => JSON.parse(raw) as T };
      },
      async put(key, val) {
        r2Map.set(key, typeof val === 'string' ? val : '');
      },
    };

    const kvStore = new Map<string, string>();
    const kv: WorkerKvStore = {
      async get(key) {
        return kvStore.get(key) ?? null;
      },
      async put(key, val) {
        kvStore.set(key, val);
      },
    };

    const rawFiles: Record<string, string> = {
      'README.md': '# Verified Lyapunov Control Bounds\narXiv:2611.77777 by Alice Researcher.\n',
      LICENSE: 'MIT\n',
      'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
      'lakefile.toml': 'name = "lyapunov"\n[[lean_lib]]\nname = "Lyapunov"\n',
      'lake-manifest.json': JSON.stringify({
        packages: [{ type: 'git', name: 'mathlib', rev: DEP_SHA }],
      }),
      'Lyapunov.lean': [
        'theorem stable : True := trivial',
        'example : ∃ x : Nat, x = 0 := ⟨0, rfl⟩',
        '#print axioms stable',
      ].join('\n'),
      '.github/workflows/ci.yml': 'steps:\n  - run: lake build\n',
    };

    const sentEmails: MonitorEmailPayload[] = [];
    let dispatchedVerify = false;

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith('https://oaipmh.arxiv.org/oai')) {
        if (url.includes('set=eess%3Aeess%3ASY')) {
          return new Response(SAMPLE_OAI_XML, { status: 200 });
        }
        return new Response(EMPTY_OAI_XML, { status: 200 });
      }
      if (url === 'https://api.github.com/repos/alice-lab/lyapunov-control-lean') {
        return new Response(
          JSON.stringify({
            owner: { login: 'alice-lab' },
            name: 'lyapunov-control-lean',
            default_branch: 'main',
            description: 'Lean 4 Lyapunov control bounds (arXiv:2611.77777)',
            created_at: '2026-11-10T00:00:00Z',
            pushed_at: '2026-11-16T00:00:00Z',
            private: false,
            fork: false,
            license: { spdx_id: 'MIT' },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/commits/main')) {
        return new Response(JSON.stringify({ sha: SHA_1 }), { status: 200 });
      }
      if (url.includes(`/git/trees/${SHA_1}`)) {
        return new Response(
          JSON.stringify({
            tree: Object.entries(rawFiles).map(([p, content]) => ({
              path: p,
              type: 'blob',
              size: content.length,
            })),
          }),
          { status: 200 },
        );
      }
      if (url.startsWith('https://raw.githubusercontent.com/')) {
        const prefix = `https://raw.githubusercontent.com/alice-lab/lyapunov-control-lean/${SHA_1}/`;
        const rel = decodeURIComponent(url.slice(prefix.length));
        return rel in rawFiles ? new Response(rawFiles[rel], { status: 200 }) : new Response('404', { status: 404 });
      }
      if (url.endsWith('/actions/workflows/verify.yml/dispatches')) {
        dispatchedVerify = true;
        // Simulate GitHub Actions completing and POSTing to /verify/record -> VERIFY_CACHE KV
        const cacheKey = buildDynamicCacheKey('alice-lab', 'lyapunov-control-lean', SHA_1, '');
        const att: DynamicAttestationV2 = {
          source: 'worker-verified-cache',
          schemaVersion: 'cleansheet-dynamic.v2',
          verifierVersion: '2.1.0',
          commitSha: SHA_1,
          buildStatus: 'pass',
          buildPassed: true,
          axiomClean: true,
          checkedTheorems: 15,
          unexpectedAxioms: [],
          checkRunUrl: 'https://github.com/ANRGUSC/cLEANsheet/actions/runs/555',
        };
        await kv.put(`result:${cacheKey}`, JSON.stringify({ status: 'cached', cachedAt: '2026-11-17T03:05:00Z', attestation: att }));
        return new Response(null, { status: 204 });
      }
      return new Response(`Unexpected URL: ${url}`, { status: 500 });
    };

    const summary = await runDailyMonitorPipeline(
      {
        ARXIV_CATEGORIES: 'eess.SY,math.OC',
        GITHUB_DISPATCH_TOKEN: 'ghp_test',
        OPERATOR_EMAIL: 'electronjoe@gmail.com,bkrishna@usc.edu',
        DIGEST_FROM: 'cLEANsheet Monitor <cleansheet@scotthmoeller.com>',
        MONITOR_DB: db,
        SNAPSHOT_BUCKET: r2,
        VERIFY_CACHE: kv,
        EMAIL: {
          async send(msg) {
            sentEmails.push(msg);
          },
        },
      },
      {
        fromDate: '2026-11-16',
        untilDate: '2026-11-17',
        oaiDelayMs: 0,
        pollIntervalMs: 0,
        maxPollAttempts: 2,
      },
      {
        fetchImpl: fakeFetch,
        sleepImpl: async () => {},
        now: () => new Date('2026-11-17T03:00:00Z'),
      },
    );

    expect(dispatchedVerify).toBe(true);
    expect(summary.run.status).toBe('completed');
    expect(summary.run.repos_audited).toBe(1);
    expect(summary.run.builds_dispatched).toBe(1);
    expect(summary.reconciledIds).toHaveLength(1);
    expect(summary.auditedEntries[0]?.dynamic_status).toBe('verified_gold');
    expect(summary.digest.sent).toBe(true);
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]?.subject).toContain('1 Verified Gold');
    expect(sentEmails[0]?.from).toBe('cLEANsheet Monitor <cleansheet@scotthmoeller.com>');
    expect(sentEmails[0]?.to).toEqual(['electronjoe@gmail.com', 'bkrishna@usc.edu']);

    const r2Key = summary.auditedEntries[0]!.snapshot_r2_key;
    const snap = JSON.parse(r2Map.get(r2Key)!) as SnapshotV1;
    expect(snap.dynamicAttestation?.checkedTheorems).toBe(15);
  });

  it('protects /admin/* with Bearer ADMIN_TOKEN and triggers Workflow on POST /admin/run & scheduled()', async () => {
    const unauth = await handleMonitorRequest(
      new Request('https://monitor.example.com/admin/run', { method: 'POST' }),
      { ADMIN_TOKEN: 'top-secret' },
    );
    expect(unauth.status).toBe(401);

    const created: Array<Record<string, unknown>> = [];
    const env = {
      ADMIN_TOKEN: 'top-secret',
      MONITOR_WORKFLOW: {
        async create(opts?: { params?: Record<string, unknown> }) {
          created.push(opts?.params ?? {});
          return { id: 'wf-123' };
        },
      },
    };

    const res = await handleMonitorRequest(
      new Request('https://monitor.example.com/admin/run', {
        method: 'POST',
        headers: { Authorization: 'Bearer top-secret', 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun: true, fromDate: '2026-11-16' }),
      }),
      env,
    );
    expect(res.status).toBe(202);
    const body = (await res.json()) as { status: string; instanceId: string };
    expect(body.status).toBe('workflow_started');
    expect(body.instanceId).toBe('wf-123');
    expect(created).toHaveLength(1);

    await handleMonitorScheduled(env);
    expect(created).toHaveLength(2);
  });

  it('serves GET /s/:shortId 302 redirects (T7) and read-only CORS GET /feed.json strictly from public feed_entries (T13)', async () => {
    const db = makeInMemoryD1();
    const publicId = 'cb2e0a1efc5a3b7003aaf1812cb22e2b0d853dbe314d7797fa8c954e253a23cb';
    const hiddenId = 'deadbeef00112233445566778899aabbccddeeff00112233445566778899aabb';

    db.feedEntries.set(publicId, {
      id: publicId,
      arxiv_id: '2611.41065',
      arxiv_version: 1,
      is_retroactive_addition: 0,
      submitted_at: '2026-11-30T10:00:00Z',
      updated_at: '2026-11-30T10:00:00Z',
      discovered_at: '2026-12-01T03:05:00Z',
      primary_category: 'eess.SP',
      categories_json: JSON.stringify(['eess.SP']),
      title: 'Verified DTW in Lean 4',
      authors_json: JSON.stringify(['Hari Maruthachalam']),
      repo_owner: 'harimaruthachalam',
      repo_name: 'dtw-lean',
      commit_sha: SHA_1,
      subdir: '',
      lean_toolchain: 'leanprover/lean4:v4.20.0',
      owned_loc: 1234,
      owned_lean_files: 10,
      paradigm: 'P1',
      static_tier: 'Gold',
      static_summary_json: '{}',
      dynamic_status: 'verified_gold',
      dynamic_verifier_version: '2.1.0',
      checked_theorems: 119,
      axiom_clean: 1,
      attestation_url: 'https://github.com/ANRGUSC/cLEANsheet/actions/runs/999',
      permalink_url: 'https://anrgusc.github.io/cLEANsheet/?repo=harimaruthachalam%2Fdtw-lean&ref=' + SHA_1,
      snapshot_r2_key: 'snapshots/2611.41065/v1/key.v1.json',
      role_4way: 'eng_algorithmic_proof',
      role_confidence: 0.96,
      role_model: 'gemini-flash-latest',
      visibility: 'public',
    });

    db.feedEntries.set(hiddenId, {
      ...db.feedEntries.get(publicId)!,
      id: hiddenId,
      arxiv_id: '2611.99999',
      title: 'Hidden Entry Must Not Leak',
      visibility: 'hidden',
    });

    // T7: /s/:shortId 302 redirect
    const redirectRes = await handleMonitorRequest(
      new Request('https://cleansheet-monitor.northernlightssoftware.workers.dev/s/cb2e0a1efc'),
      { MONITOR_DB: db },
    );
    expect(redirectRes.status).toBe(302);
    expect(redirectRes.headers.get('Location')).toBe(
      `https://anrgusc.github.io/cLEANsheet/?repo=harimaruthachalam%2Fdtw-lean&ref=${SHA_1}`,
    );

    // Hidden entry returns 404 on /s/:shortId
    const hiddenRedirect = await handleMonitorRequest(
      new Request('https://cleansheet-monitor.northernlightssoftware.workers.dev/s/deadbeef00'),
      { MONITOR_DB: db },
    );
    expect(hiddenRedirect.status).toBe(404);

    // Invalid shortId returns 400
    const badShort = await handleMonitorRequest(
      new Request('https://cleansheet-monitor.northernlightssoftware.workers.dev/s/!bad!'),
      { MONITOR_DB: db },
    );
    expect(badShort.status).toBe(400);

    // T13: OPTIONS /feed.json CORS preflight
    const corsPreflight = await handleMonitorRequest(
      new Request('https://cleansheet-monitor.northernlightssoftware.workers.dev/feed.json', {
        method: 'OPTIONS',
      }),
      { MONITOR_DB: db },
    );
    expect(corsPreflight.status).toBe(204);
    expect(corsPreflight.headers.get('Access-Control-Allow-Origin')).toBe('*');

    // T13: GET /feed.json?status=verified_gold&role=eng_algorithmic_proof
    const feedRes = await handleMonitorRequest(
      new Request(
        'https://cleansheet-monitor.northernlightssoftware.workers.dev/feed.json?status=verified_gold&role=eng_algorithmic_proof',
      ),
      { MONITOR_DB: db },
    );
    expect(feedRes.status).toBe(200);
    expect(feedRes.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(feedRes.headers.get('Cache-Control')).toContain('max-age=600');
    const feedJson = (await feedRes.json()) as {
      schemaVersion: string;
      count: number;
      entries: Array<Record<string, unknown>>;
    };
    expect(feedJson.schemaVersion).toBe('cleansheet-feed.v1');
    expect(feedJson.count).toBe(1);
    expect(feedJson.entries[0]?.arxivId).toBe('2611.41065');
    expect(feedJson.entries[0]?.shortId).toBe('cb2e0a1efc');
    expect(feedJson.entries[0]?.checkedTheorems).toBe(119);
    // Never exposes operator_triage fields or hidden rows
    expect(feedJson.entries[0]).not.toHaveProperty('draft_email_body');
    expect(feedJson.entries[0]).not.toHaveProperty('attribution_score');
    expect(feedJson.entries[0]).not.toHaveProperty('debug_notes');
    expect(JSON.stringify(feedJson)).not.toContain('Hidden Entry Must Not Leak');
  });

  it('T17: idempotently seeds historical Verified Gold repos from legacy 2.0.0 VERIFY_CACHE KV without re-emailing', async () => {
    const db = makeInMemoryD1();
    const r2Map = new Map<string, string>();
    const r2: MonitorR2Bucket = {
      async get(key) {
        const raw = r2Map.get(key);
        if (!raw) return null;
        return { text: async () => raw, json: async <T>() => JSON.parse(raw) as T };
      },
      async put(key, val) {
        r2Map.set(key, typeof val === 'string' ? val : '');
      },
    };
    const kvStore = new Map<string, string>();
    const kv: WorkerKvStore = {
      async get(key) {
        return kvStore.get(key) ?? null;
      },
      async put(key, val) {
        kvStore.set(key, val);
      },
    };

    const seedSha = '94cc56f0efcfa8c83605123613f70c916dc3dd75';
    const legacyKey = buildDynamicCacheKey(
      'electronjoe',
      'lifo-backpressure-lean',
      seedSha,
      '',
      '2.0.0',
    );
    await kv.put(
      `result:${legacyKey}`,
      JSON.stringify({
        status: 'cached',
        cachedAt: '2026-11-29T04:54:11Z',
        attestation: {
          source: 'worker-verified-cache',
          schemaVersion: 'cleansheet-dynamic.v2',
          verifierVersion: '2.0.0',
          commitSha: seedSha,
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

    const rawFiles: Record<string, string> = {
      'README.md':
        '# LIFO Backpressure\n| Paper | Lean |\n| :--- | :--- |\n| Thm 1 | `stable` |\nScope: theorems 1-4. AI assistance disclosed.\n',
      LICENSE: 'MIT\n',
      'lean-toolchain': 'leanprover/lean4:v4.33.1\n',
      'lakefile.toml': 'name = "lifo"\ndefaultTargets = ["Lifo"]\n[[lean_lib]]\nname = "Lifo"\n',
      'lake-manifest.json': JSON.stringify({
        packages: [{ type: 'git', name: 'mathlib', rev: DEP_SHA }],
      }),
      'Lifo.lean': [
        'theorem stable : True := trivial',
        'example : ∃ x : Nat, x = 0 := ⟨0, rfl⟩',
        '#print axioms stable',
      ].join('\n'),
      '.github/workflows/ci.yml': 'steps:\n  - run: lake build\n',
    };

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === 'https://api.github.com/repos/electronjoe/lifo-backpressure-lean') {
        return new Response(
          JSON.stringify({
            owner: { login: 'electronjoe' },
            name: 'lifo-backpressure-lean',
            default_branch: 'main',
            description: 'LIFO-Backpressure Lean 4 formalization',
            created_at: '2026-11-25T21:51:08Z',
            pushed_at: '2026-11-29T22:22:10Z',
            private: false,
            fork: false,
            license: { spdx_id: 'MIT' },
          }),
          { status: 200 },
        );
      }
      if (url.includes(`/git/trees/${seedSha}`)) {
        return new Response(
          JSON.stringify({
            tree: Object.entries(rawFiles).map(([p, content]) => ({
              path: p,
              type: 'blob',
              size: content.length,
            })),
          }),
          { status: 200 },
        );
      }
      if (url.startsWith(`https://raw.githubusercontent.com/electronjoe/lifo-backpressure-lean/${seedSha}/`)) {
        const rel = decodeURIComponent(
          url.slice(`https://raw.githubusercontent.com/electronjoe/lifo-backpressure-lean/${seedSha}/`.length),
        );
        return rel in rawFiles ? new Response(rawFiles[rel], { status: 200 }) : new Response('404', { status: 404 });
      }
      return new Response(`Unexpected URL: ${url}`, { status: 500 });
    };

    const env = {
      ADMIN_TOKEN: 'seed-secret',
      MONITOR_DB: db,
      SNAPSHOT_BUCKET: r2,
      VERIFY_CACHE: kv,
    };
    const payload = {
      entries: [
        {
          owner: 'electronjoe',
          repo: 'lifo-backpressure-lean',
          commitSha: seedSha,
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

    const res1 = await handleMonitorRequest(
      new Request('https://monitor.example.com/admin/seed', {
        method: 'POST',
        headers: { Authorization: 'Bearer seed-secret', 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }),
      env,
      { fetchImpl: fakeFetch, now: () => new Date('2026-12-02T01:00:00Z') },
    );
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
    const triage = Array.from(db.triageRows.values())[0];
    expect(triage?.digest_emailed_at).toBe('2026-12-02T01:00:00Z');
    expect(triage?.operator_status).toBe('sent');

    // Second identical seed call is idempotent (skipped_existing)
    const res2 = await handleMonitorRequest(
      new Request('https://monitor.example.com/admin/seed', {
        method: 'POST',
        headers: { Authorization: 'Bearer seed-secret', 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }),
      env,
      { fetchImpl: fakeFetch, now: () => new Date('2026-12-02T01:05:00Z') },
    );
    const json2 = (await res2.json()) as { skippedCount: number; seededCount: number };
    expect(json2.seededCount).toBe(0);
    expect(json2.skippedCount).toBe(1);

    // Immediately visible in GET /feed.json?status=verified_gold
    const feedRes = await handleMonitorRequest(
      new Request('https://monitor.example.com/feed.json?status=verified_gold'),
      env,
    );
    const feedJson = (await feedRes.json()) as { count: number; entries: Array<{ repoName: string; checkedTheorems: number }> };
    expect(feedJson.count).toBe(1);
    expect(feedJson.entries[0]?.repoName).toBe('lifo-backpressure-lean');
    expect(feedJson.entries[0]?.checkedTheorems).toBe(122);
  });

  it('T18: computes impact deltas and tracks author improvements via POST /admin/check-impact & GET /admin/impact', async () => {
    expect(
      computeImpactDelta(
        { staticTier: 'Bronze', dynamicStatus: 'skipped_pregate', blockers: 4, warnings: 3 },
        { staticTier: 'Silver', dynamicStatus: 'skipped_pregate', blockers: 0, warnings: 2 },
      ),
    ).toEqual({ improved: true, summary: 'Bronze → Silver, -4 blockers, -1 warning' });

    expect(
      computeImpactDelta(
        { staticTier: 'Silver', dynamicStatus: 'build_passed_static_silver', blockers: 0, warnings: 2 },
        { staticTier: 'Gold', dynamicStatus: 'verified_gold', blockers: 0, warnings: 0 },
      ),
    ).toEqual({ improved: true, summary: 'Static Silver → Verified Gold, -2 warnings' });

    expect(
      computeImpactDelta(
        { staticTier: 'Silver', dynamicStatus: 'skipped_pregate', blockers: 0, warnings: 2 },
        { staticTier: 'Silver', dynamicStatus: 'skipped_pregate', blockers: 0, warnings: 2 },
      ),
    ).toEqual({ improved: false, summary: null });

    const db = makeInMemoryD1();
    const oldSha = '1'.repeat(40);
    const newSha = '2'.repeat(40);
    const entryId = 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890';
    db.feedEntries.set(entryId, {
      id: entryId,
      arxiv_id: '2611.39596',
      arxiv_version: 1,
      is_retroactive_addition: 0,
      submitted_at: '2026-11-30T10:00:00Z',
      updated_at: '2026-11-30T10:00:00Z',
      discovered_at: '2026-12-01T03:05:00Z',
      primary_category: 'cs.IT',
      categories_json: JSON.stringify(['cs.IT']),
      title: 'Author Improvement Demo',
      authors_json: JSON.stringify(['Jane Doe']),
      repo_owner: 'jane-lab',
      repo_name: 'demo-lean',
      commit_sha: oldSha,
      subdir: '',
      lean_toolchain: 'leanprover/lean4:v4.20.0',
      owned_loc: 500,
      owned_lean_files: 2,
      paradigm: 'P1',
      static_tier: 'Bronze',
      static_summary_json: JSON.stringify({
        categories: [
          { id: 1, status: 'Fail', findingCount: 2 },
          { id: 3, status: 'Warn', findingCount: 1 },
        ],
      }),
      dynamic_status: 'skipped_pregate',
      dynamic_verifier_version: null,
      checked_theorems: null,
      axiom_clean: null,
      attestation_url: null,
      permalink_url: `https://anrgusc.github.io/cLEANsheet/?repo=jane-lab%2Fdemo-lean&ref=${oldSha}`,
      snapshot_r2_key: 'snapshots/2611.39596/v1/key.v1.json',
      role_4way: 'eng_algorithmic_proof',
      role_confidence: 0.9,
      role_model: 'gemini-flash-latest',
      visibility: 'public',
    });

    const improvedFiles: Record<string, string> = {
      'README.md': '# Demo\n| Paper | Lean |\n| :--- | :--- |\n| Thm 1 | `ok` |\nScope noted. AI disclosed.\n',
      LICENSE: 'MIT\n',
      'lean-toolchain': 'leanprover/lean4:v4.20.0\n',
      'lakefile.toml': 'name = "demo"\ndefaultTargets = ["Demo"]\n[[lean_lib]]\nname = "Demo"\n',
      'lake-manifest.json': JSON.stringify({ packages: [{ type: 'git', name: 'mathlib', rev: DEP_SHA }] }),
      'Demo.lean': 'theorem ok : True := trivial\nexample : ∃ x : Nat, x = 0 := ⟨0, rfl⟩\n#print axioms ok\n',
      '.github/workflows/ci.yml': 'steps:\n  - run: lake build\n',
    };

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === 'https://api.github.com/repos/jane-lab/demo-lean') {
        return new Response(
          JSON.stringify({ default_branch: 'main', private: false, license: { spdx_id: 'MIT' } }),
          { status: 200 },
        );
      }
      if (url === 'https://api.github.com/repos/jane-lab/demo-lean/commits/main') {
        return new Response(JSON.stringify({ sha: newSha }), { status: 200 });
      }
      if (url.includes(`/git/trees/${newSha}`)) {
        return new Response(
          JSON.stringify({
            tree: Object.entries(improvedFiles).map(([p, c]) => ({ path: p, type: 'blob', size: c.length })),
          }),
          { status: 200 },
        );
      }
      if (url.startsWith(`https://raw.githubusercontent.com/jane-lab/demo-lean/${newSha}/`)) {
        const rel = decodeURIComponent(
          url.slice(`https://raw.githubusercontent.com/jane-lab/demo-lean/${newSha}/`.length),
        );
        return rel in improvedFiles
          ? new Response(improvedFiles[rel], { status: 200 })
          : new Response('404', { status: 404 });
      }
      return new Response(`Unexpected URL: ${url}`, { status: 500 });
    };

    const env = { ADMIN_TOKEN: 'impact-secret', MONITOR_DB: db };
    const checkRes = await handleMonitorRequest(
      new Request('https://monitor.example.com/admin/check-impact', {
        method: 'POST',
        headers: { Authorization: 'Bearer impact-secret', 'Content-Type': 'application/json' },
        body: JSON.stringify({ limit: 10 }),
      }),
      env,
      { fetchImpl: fakeFetch, now: () => new Date('2026-12-04T03:00:00Z') },
    );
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
    expect(checkJson.results[0]?.latest_static_tier).toBe('Gold');
    expect(checkJson.results[0]?.improvement_summary).toContain('Bronze → Gold');

    const getRes = await handleMonitorRequest(
      new Request('https://monitor.example.com/admin/impact?onlyImproved=true', {
        headers: { Authorization: 'Bearer impact-secret' },
      }),
      env,
    );
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as { improvedCount: number; checks: RepoImpactCheckRow[] };
    expect(getJson.improvedCount).toBe(1);
    expect(getJson.checks[0]?.latest_commit_sha).toBe(newSha);
  });

  it('T21 (Option A): suppresses repeat discovery emails across arXiv v2+ / new commits / same repo, while keeping public feed updated', async () => {
    const db = makeInMemoryD1();
    const r2Map = new Map<string, string>();
    const r2: MonitorR2Bucket = {
      async get(key) {
        const raw = r2Map.get(key);
        if (!raw) return null;
        return { text: async () => raw, json: async <T>() => JSON.parse(raw) as T };
      },
      async put(key, val) {
        r2Map.set(key, typeof val === 'string' ? val : '');
      },
    };

    const shaV1 = 'a'.repeat(40);
    const shaV2 = 'b'.repeat(40);
    const shaOtherPaper = 'c'.repeat(40);
    let currentSha = shaV1;
    let currentOaiXml = SAMPLE_OAI_XML;

    const rawFiles: Record<string, string> = {
      'README.md': '# Verified Lyapunov Control Bounds\narXiv:2611.77777 by Alice Researcher.\n',
      LICENSE: 'MIT\n',
      'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
      'lakefile.toml': 'name = "lyapunov"\n[[lean_lib]]\nname = "Lyapunov"\n',
      'lake-manifest.json': JSON.stringify({
        packages: [{ type: 'git', name: 'mathlib', rev: DEP_SHA }],
      }),
      'Lyapunov.lean': 'theorem stable : True := trivial\n#print axioms stable\n',
      '.github/workflows/ci.yml': 'steps:\n  - run: lake build\n',
    };

    const sentEmails: MonitorEmailPayload[] = [];
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith('https://oaipmh.arxiv.org/oai')) {
        if (url.includes('set=eess%3Aeess%3ASY')) {
          return new Response(currentOaiXml, { status: 200 });
        }
        return new Response(EMPTY_OAI_XML, { status: 200 });
      }
      if (url === 'https://api.github.com/repos/alice-lab/lyapunov-control-lean') {
        return new Response(
          JSON.stringify({
            owner: { login: 'alice-lab' },
            name: 'lyapunov-control-lean',
            default_branch: 'main',
            description: 'Lean 4 Lyapunov control bounds',
            created_at: '2026-11-10T00:00:00Z',
            pushed_at: '2026-11-16T00:00:00Z',
            private: false,
            fork: false,
            license: { spdx_id: 'MIT' },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/commits/main')) {
        return new Response(JSON.stringify({ sha: currentSha }), { status: 200 });
      }
      if (url.includes(`/git/trees/${currentSha}`)) {
        return new Response(
          JSON.stringify({
            tree: Object.entries(rawFiles).map(([p, content]) => ({
              path: p,
              type: 'blob',
              size: content.length,
            })),
          }),
          { status: 200 },
        );
      }
      if (url.startsWith(`https://raw.githubusercontent.com/alice-lab/lyapunov-control-lean/${currentSha}/`)) {
        const rel = decodeURIComponent(
          url.slice(`https://raw.githubusercontent.com/alice-lab/lyapunov-control-lean/${currentSha}/`.length),
        );
        return rel in rawFiles ? new Response(rawFiles[rel], { status: 200 }) : new Response('404', { status: 404 });
      }
      return new Response(`Unexpected URL: ${url}`, { status: 500 });
    };

    const env = {
      ARXIV_CATEGORIES: 'eess.SY',
      OPERATOR_EMAIL: 'electronjoe@gmail.com',
      DIGEST_FROM: 'cLEANsheet Monitor <cleansheet@scotthmoeller.com>',
      MONITOR_DB: db,
      SNAPSHOT_BUCKET: r2,
      EMAIL: {
        async send(msg: MonitorEmailPayload) {
          sentEmails.push(msg);
        },
      },
    };

    // Day 1: initial v1 discovery -> emailed once
    const run1 = await runDailyMonitorPipeline(
      env,
      { fromDate: '2026-11-16', untilDate: '2026-11-17', oaiDelayMs: 0, pollIntervalMs: 0, maxPollAttempts: 1, skipDispatch: true, checkImpact: false },
      { fetchImpl: fakeFetch, sleepImpl: async () => {}, now: () => new Date('2026-11-17T03:00:00Z') },
    );
    expect(run1.run.repos_audited).toBe(1);
    expect(run1.digest.sent).toBe(true);
    expect(sentEmails).toHaveLength(1);

    // Day 2: arXiv v2 pushed pointing to the EXACT SAME commit SHA -> skipped completely, 0 emails
    currentOaiXml = SAMPLE_OAI_XML.replace(
      '<version version="v1"><date>Mon, 16 Nov 2026 16:00:00 GMT</date></version>',
      '<version version="v1"><date>Mon, 16 Nov 2026 16:00:00 GMT</date></version><version version="v2"><date>Tue, 17 Nov 2026 16:00:00 GMT</date></version>',
    );
    const run2 = await runDailyMonitorPipeline(
      env,
      { fromDate: '2026-11-17', untilDate: '2026-11-18', oaiDelayMs: 0, pollIntervalMs: 0, maxPollAttempts: 1, skipDispatch: true, checkImpact: false },
      { fetchImpl: fakeFetch, sleepImpl: async () => {}, now: () => new Date('2026-11-18T03:00:00Z') },
    );
    expect(run2.run.repos_audited).toBe(0);
    expect(run2.digest.sent).toBe(false);
    expect(sentEmails).toHaveLength(1);

    // Day 3: arXiv v2 with a NEW commit SHA -> audited silently for public feed, NO repeat email
    currentSha = shaV2;
    const run3 = await runDailyMonitorPipeline(
      env,
      { fromDate: '2026-11-18', untilDate: '2026-11-19', oaiDelayMs: 0, pollIntervalMs: 0, maxPollAttempts: 1, skipDispatch: true, checkImpact: false },
      { fetchImpl: fakeFetch, sleepImpl: async () => {}, now: () => new Date('2026-11-19T03:00:00Z') },
    );
    expect(run3.run.repos_audited).toBe(1);
    expect(db.feedEntries.size).toBe(2);
    expect(run3.digest.sent).toBe(false);
    expect(sentEmails).toHaveLength(1);

    // Day 4 (Monday): a DIFFERENT arXiv paper pointing to the SAME repo+subdir -> suppressed from discovery email
    currentSha = shaOtherPaper;
    currentOaiXml = SAMPLE_OAI_XML.replace(/2611\.77777/g, '2611.88888');
    const run4 = await runDailyMonitorPipeline(
      env,
      { fromDate: '2026-11-22', untilDate: '2026-11-23', oaiDelayMs: 0, pollIntervalMs: 0, maxPollAttempts: 1, skipDispatch: true, checkImpact: false },
      { fetchImpl: fakeFetch, sleepImpl: async () => {}, now: () => new Date('2026-11-23T03:00:00Z') },
    );
    expect(run4.digest.sent).toBe(false);
    expect(sentEmails).toHaveLength(1);
  });

  it('T21 (Option A): emits a one-time compact note only for material upgrades and never repeats on subsequent Fridays', async () => {
    // Pure checks for material upgrade & watermark gating
    expect(
      isMaterialImpactUpgrade(
        { staticTier: 'Silver', dynamicStatus: 'skipped_pregate', blockers: 0, warnings: 3 },
        { staticTier: 'Silver', dynamicStatus: 'skipped_pregate', blockers: 0, warnings: 2 },
      ),
    ).toBe(false);
    expect(
      isMaterialImpactUpgrade(
        { staticTier: 'Silver', dynamicStatus: 'build_passed_static_silver', blockers: 0, warnings: 2 },
        { staticTier: 'Gold', dynamicStatus: 'skipped_pregate', blockers: 0, warnings: 0 },
      ),
    ).toBe(true);
    expect(
      isMaterialImpactUpgrade(
        { staticTier: 'Bronze', dynamicStatus: 'skipped_pregate', blockers: 2, warnings: 1 },
        { staticTier: 'Bronze', dynamicStatus: 'skipped_pregate', blockers: 0, warnings: 1 },
      ),
    ).toBe(true);
    expect(
      shouldNotifyImpactImprovement(
        { last_notified_commit_sha: '2'.repeat(40), last_notified_summary: 'Silver → Gold, -2 warnings' },
        '2'.repeat(40),
        { improved: true, summary: 'Silver → Gold, -2 warnings' },
        true,
      ),
    ).toBe(false);

    const db = makeInMemoryD1();
    const kvStore = new Map<string, string>();
    const kv: WorkerKvStore = {
      async get(key) {
        return kvStore.get(key) ?? null;
      },
      async put(key, val) {
        kvStore.set(key, val);
      },
    };
    const oldSha = '1'.repeat(40);
    const goldSha = '2'.repeat(40);
    const goldTypoSha = '3'.repeat(40);
    const v1Id = '1111111111111111111111111111111111111111111111111111111111111111';
    const v2Id = '2222222222222222222222222222222222222222222222222222222222222222';

    // Baseline v1 (Static Silver, already emailed) + newer v2 (Static Gold, silently persisted)
    db.feedEntries.set(v1Id, {
      id: v1Id,
      arxiv_id: '2611.40571',
      arxiv_version: 1,
      is_retroactive_addition: 0,
      submitted_at: '2026-11-30T06:00:00Z',
      updated_at: '2026-11-30T06:00:00Z',
      discovered_at: '2026-12-01T03:00:00Z',
      primary_category: 'cs.IT',
      categories_json: JSON.stringify(['cs.IT']),
      title: 'Optimal Matrix Completion',
      authors_json: JSON.stringify(['Emaan Hariri']),
      repo_owner: 'ehariri',
      repo_name: 'optimal-matrix-completion',
      commit_sha: oldSha,
      subdir: '',
      lean_toolchain: 'leanprover/lean4:v4.24.0',
      owned_loc: 3883,
      owned_lean_files: 50,
      paradigm: 'P1',
      static_tier: 'Silver',
      static_summary_json: JSON.stringify({
        categories: [{ id: 3, status: 'Warn', findingCount: 2 }],
      }),
      dynamic_status: 'build_passed_static_silver',
      dynamic_verifier_version: '2.1.0',
      checked_theorems: 93,
      axiom_clean: 1,
      attestation_url: null,
      permalink_url: `https://anrgusc.github.io/cLEANsheet/?repo=ehariri%2Foptimal-matrix-completion&ref=${oldSha}`,
      snapshot_r2_key: 'snapshots/2611.40571/v1/key.v1.json',
      role_4way: 'eng_algorithmic_proof',
      role_confidence: 0.95,
      role_model: 'gemini-flash-latest',
      visibility: 'public',
    });
    db.triageRows.set(v1Id, {
      entry_id: v1Id,
      first_digest_run_id: 'run-1',
      digest_emailed_at: '2026-12-01T03:10:00Z',
      attribution_score: 0.95,
      attribution_signals: '{}',
      draft_outreach_kind: 'celebrate_build_passed_silver',
      draft_email_subject: null,
      draft_email_body: null,
      operator_status: 'sent',
      debug_notes: null,
    });
    db.feedEntries.set(v2Id, {
      ...db.feedEntries.get(v1Id)!,
      id: v2Id,
      arxiv_version: 2,
      discovered_at: '2026-12-03T03:00:00Z',
      commit_sha: goldSha,
      static_tier: 'Gold',
      static_summary_json: JSON.stringify({ categories: [] }),
    });
    db.triageRows.set(v2Id, {
      entry_id: v2Id,
      first_digest_run_id: null,
      digest_emailed_at: '2026-12-03T03:00:00Z',
      attribution_score: 0.95,
      attribution_signals: '{}',
      draft_outreach_kind: null,
      draft_email_subject: null,
      draft_email_body: null,
      operator_status: 'dismissed',
      debug_notes: 'Suppressed repeat digest card',
    });

    const goldFiles: Record<string, string> = {
      'README.md': '# Optimal Matrix Completion\n| Claim | Lean |\n| :--- | :--- |\n| Thm 1 | `ok` |\nScope: Bernoulli.\n',
      LICENSE: 'MIT\n',
      'lean-toolchain': 'leanprover/lean4:v4.24.0\n',
      'lakefile.toml': 'name = "mc"\ndefaultTargets = ["MC"]\n[[lean_lib]]\nname = "MC"\n',
      'lake-manifest.json': JSON.stringify({ packages: [{ type: 'git', name: 'mathlib', rev: DEP_SHA }] }),
      'MC.lean': 'theorem ok : True := trivial\nexample : ∃ x : Nat, x = 0 := ⟨0, rfl⟩\n#print axioms ok\n',
      '.github/workflows/lean-ci.yml': 'steps:\n  - run: lake build\n',
    };

    let headSha = goldSha;
    const sentEmails: MonitorEmailPayload[] = [];
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith('https://oaipmh.arxiv.org/oai')) {
        return new Response(EMPTY_OAI_XML, { status: 200 });
      }
      if (url === 'https://api.github.com/repos/ehariri/optimal-matrix-completion') {
        return new Response(
          JSON.stringify({ default_branch: 'main', private: false, license: { spdx_id: 'MIT' } }),
          { status: 200 },
        );
      }
      if (url === 'https://api.github.com/repos/ehariri/optimal-matrix-completion/commits/main') {
        return new Response(JSON.stringify({ sha: headSha }), { status: 200 });
      }
      if (url.includes(`/git/trees/${headSha}`)) {
        return new Response(
          JSON.stringify({
            tree: Object.entries(goldFiles).map(([p, c]) => ({ path: p, type: 'blob', size: c.length })),
          }),
          { status: 200 },
        );
      }
      if (url.startsWith(`https://raw.githubusercontent.com/ehariri/optimal-matrix-completion/${headSha}/`)) {
        const rel = decodeURIComponent(
          url.slice(`https://raw.githubusercontent.com/ehariri/optimal-matrix-completion/${headSha}/`.length),
        );
        return rel in goldFiles ? new Response(goldFiles[rel], { status: 200 }) : new Response('404', { status: 404 });
      }
      return new Response(`Unexpected URL: ${url}`, { status: 500 });
    };

    const env = {
      ARXIV_CATEGORIES: 'cs.IT',
      OPERATOR_EMAIL: 'electronjoe@gmail.com',
      DIGEST_FROM: 'cLEANsheet Monitor <cleansheet@scotthmoeller.com>',
      MONITOR_DB: db,
      VERIFY_CACHE: kv,
      EMAIL: {
        async send(msg: MonitorEmailPayload) {
          sentEmails.push(msg);
        },
      },
    };

    // Friday 1: detects Silver -> Gold from earliest baseline v1@oldSha and notifies ONCE
    const fri1 = await runDailyMonitorPipeline(
      env,
      { fromDate: '2026-12-03', untilDate: '2026-12-04', oaiDelayMs: 0, pollIntervalMs: 0, maxPollAttempts: 1, checkImpact: true },
      { fetchImpl: fakeFetch, sleepImpl: async () => {}, now: () => new Date('2026-12-04T03:00:00Z') },
    );
    expect(fri1.digest.sent).toBe(true);
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]?.subject).toContain('1 Author Improvement');
    expect(sentEmails[0]?.text).toContain('ehariri/optimal-matrix-completion');
    expect(sentEmails[0]?.text).toContain('Silver → Gold');
    expect(db.impactChecks.get(v1Id)?.last_notified_commit_sha).toBe(goldSha);

    // Friday 2 (same SHA): Friday heartbeat sends, but already-notified improvement is NOT repeated!
    const fri2 = await runDailyMonitorPipeline(
      env,
      { fromDate: '2026-12-10', untilDate: '2026-12-11', oaiDelayMs: 0, pollIntervalMs: 0, maxPollAttempts: 1, checkImpact: true },
      { fetchImpl: fakeFetch, sleepImpl: async () => {}, now: () => new Date('2026-12-11T03:00:00Z') },
    );
    expect(fri2.digest.sent).toBe(true);
    expect(sentEmails).toHaveLength(2);
    expect(sentEmails[1]?.subject).toContain('Heartbeat - 0 new Lean 4 repos');
    expect(sentEmails[1]?.subject).not.toContain('Author Improvement');
    expect(sentEmails[1]?.text).not.toContain('ehariri/optimal-matrix-completion');

    // Friday 3 (unrelated commit still at same Silver -> Gold summary): still NOT repeated!
    headSha = goldTypoSha;
    const fri3 = await runDailyMonitorPipeline(
      env,
      { fromDate: '2026-12-17', untilDate: '2026-12-18', oaiDelayMs: 0, pollIntervalMs: 0, maxPollAttempts: 1, checkImpact: true },
      { fetchImpl: fakeFetch, sleepImpl: async () => {}, now: () => new Date('2026-12-18T03:00:00Z') },
    );
    expect(fri3.digest.sent).toBe(true);
    expect(sentEmails).toHaveLength(3);
    expect(sentEmails[2]?.subject).not.toContain('Author Improvement');
    expect(sentEmails[2]?.text).not.toContain('ehariri/optimal-matrix-completion');

    // Friday 4: clean-room passes -> upgrades further to Verified Gold -> notifies ONCE for new upgrade!
    const cacheKey = buildDynamicCacheKey('ehariri', 'optimal-matrix-completion', goldTypoSha, '');
    await kv.put(
      `result:${cacheKey}`,
      JSON.stringify({
        status: 'cached',
        cachedAt: '2026-12-20T00:00:00Z',
        attestation: {
          source: 'worker-verified-cache',
          schemaVersion: 'cleansheet-dynamic.v2',
          verifierVersion: '2.1.0',
          commitSha: goldTypoSha,
          buildStatus: 'pass',
          buildPassed: true,
          axiomClean: true,
          checkedTheorems: 94,
          unexpectedAxioms: [],
        } satisfies DynamicAttestationV2,
      }),
    );
    const fri4 = await runDailyMonitorPipeline(
      env,
      { fromDate: '2026-12-24', untilDate: '2026-12-25', oaiDelayMs: 0, pollIntervalMs: 0, maxPollAttempts: 1, checkImpact: true },
      { fetchImpl: fakeFetch, sleepImpl: async () => {}, now: () => new Date('2026-12-25T03:00:00Z') },
    );
    expect(fri4.digest.sent).toBe(true);
    expect(sentEmails).toHaveLength(4);
    expect(sentEmails[3]?.subject).toContain('1 Author Improvement');
    expect(sentEmails[3]?.text).toContain('Static Silver → Verified Gold');
  });

  it('regression: skips same-run and pre-discovery-HEAD entries in impact checks and ranks batch dedup by verification quality', async () => {
    // 1. Direct unit check of compareDigestCandidatePriority
    const baseEntry: FeedEntryRow = {
      id: 'base',
      arxiv_id: '2612.03923',
      arxiv_version: 1,
      is_retroactive_addition: 0,
      submitted_at: '2026-12-03T18:00:00Z',
      updated_at: '2026-12-03T18:00:00Z',
      discovered_at: '2026-12-04T10:31:00Z',
      primary_category: 'cs.IT',
      categories_json: JSON.stringify(['cs.IT']),
      title: 'LeanInfoTheory: A Lean 4 Library for Information Theory',
      authors_json: JSON.stringify(['Serhat Emre Coban']),
      repo_owner: 'serhatemrecoban',
      repo_name: 'PerfectFunctionalRepresentationsLean',
      commit_sha: '1'.repeat(40),
      subdir: '',
      lean_toolchain: 'leanprover/lean4:v4.33.1',
      owned_loc: 34072,
      owned_lean_files: 58,
      paradigm: 'P1',
      static_tier: 'Incomplete',
      static_summary_json: JSON.stringify({ categories: [] }),
      dynamic_status: 'skipped_pregate',
      dynamic_verifier_version: null,
      checked_theorems: null,
      axiom_clean: null,
      attestation_url: null,
      permalink_url: 'https://anrgusc.github.io/cLEANsheet/',
      snapshot_r2_key: 'snapshots/a.json',
      role_4way: 'eng_algorithmic_proof',
      role_confidence: 0.9,
      role_model: 'gemini-flash-latest',
      visibility: 'public',
    };

    const incompleteLater = {
      entry: { ...baseEntry, id: 'inc', discovered_at: '2026-12-04T10:32:22Z', static_tier: 'Incomplete', dynamic_status: 'skipped_pregate' as const },
      triage: { attribution_score: 0.7 },
    };
    const silverEarlier = {
      entry: { ...baseEntry, id: 'sil', repo_name: 'LeanInfoTheory', discovered_at: '2026-12-04T10:31:12Z', static_tier: 'Silver', dynamic_status: 'static_only_over_cap' as const },
      triage: { attribution_score: 0.95 },
    };
    const goldEarlier = {
      entry: { ...baseEntry, id: 'gld', repo_name: 'Shannon1948Lean', discovered_at: '2026-12-04T10:31:23Z', static_tier: 'Gold', dynamic_status: 'verified_gold' as const },
      triage: { attribution_score: 0.7 },
    };

    const ranked = [incompleteLater, silverEarlier, goldEarlier].sort(compareDigestCandidatePriority);
    expect(ranked.map((r) => r.entry.id)).toEqual(['gld', 'sil', 'inc']);

    // 2. Same-run Friday discovery must NOT emit a false "Author Improvement" even when default-branch HEAD is newer/Gold
    //    AND when a paper links to multiple repos, batch dedup keeps the Gold/Silver repo rather than the last-discovered Incomplete repo.
    const db = makeInMemoryD1();
    const kvStore = new Map<string, string>();
    const kv: WorkerKvStore = {
      async get(key) {
        return kvStore.get(key) ?? null;
      },
      async put(key, val) {
        kvStore.set(key, val);
      },
    };
    const goldSha = 'a'.repeat(40);
    const oldPinnedSha = 'b'.repeat(40);
    const headGoldSha = 'c'.repeat(40);

    // Pre-seed cache so GoodRepo resolves to Verified Gold immediately
    await kv.put(
      `result:${buildDynamicCacheKey('serhatemrecoban', 'Shannon1948Lean', goldSha, '')}`,
      JSON.stringify({
        status: 'cached',
        cachedAt: '2026-12-04T10:30:00Z',
        attestation: {
          source: 'worker-verified-cache',
          schemaVersion: 'cleansheet-dynamic.v2',
          verifierVersion: '2.1.0',
          commitSha: goldSha,
          buildStatus: 'pass',
          buildPassed: true,
          axiomClean: true,
          checkedTheorems: 42,
          unexpectedAxioms: [],
        } satisfies DynamicAttestationV2,
      }),
    );

    const multiRepoOaiXml = `<?xml version="1.0" encoding="UTF-8"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <ListRecords>
    <record>
      <header><identifier>oai:arXiv.org:2612.03923</identifier><datestamp>2026-12-04</datestamp></header>
      <metadata>
        <arXivRaw xmlns="http://arxiv.org/OAI/arXivRaw/">
          <id>2612.03923</id>
          <authors>Serhat Emre Coban</authors>
          <title>LeanInfoTheory: A Lean 4 Library for Information Theory</title>
          <categories>cs.IT</categories>
          <comments>Lean 4 code: https://github.com/serhatemrecoban/Shannon1948Lean and https://github.com/serhatemrecoban/PerfectFunctionalRepresentationsLean/tree/${oldPinnedSha}</comments>
          <abstract>We formalize information theory theorems in Lean 4 using Mathlib.</abstract>
          <version version="v1"><date>Thu, 3 Dec 2026 18:00:00 GMT</date></version>
        </arXivRaw>
      </metadata>
    </record>
  </ListRecords>
</OAI-PMH>`;

    const goldFiles: Record<string, string> = {
      'README.md': '# LeanInfoTheory Shannon1948Lean\narXiv:2612.03923\n| Paper | Lean |\n| :--- | :--- |\n| Thm 1 | `ok` |\nScope: discrete.\n',
      LICENSE: 'MIT\n',
      'lean-toolchain': 'leanprover/lean4:v4.33.1\n',
      'lakefile.toml': 'name = "shannon"\ndefaultTargets = ["Shannon"]\n[[lean_lib]]\nname = "Shannon"\n',
      'lake-manifest.json': JSON.stringify({ packages: [{ type: 'git', name: 'mathlib', rev: DEP_SHA }] }),
      'Shannon.lean': 'theorem ok : True := trivial\nexample : ∃ x : Nat, x = 0 := ⟨0, rfl⟩\n#print axioms ok\n',
      '.github/workflows/ci.yml': 'steps:\n  - run: lake build\n',
    };
    const silverFiles: Record<string, string> = {
      'README.md': '# PerfectFunctionalRepresentationsLean\narXiv:2612.03923\n',
      'lean-toolchain': 'leanprover/lean4:v4.33.1\n',
      'lakefile.toml': 'name = "pfr"\ndefaultTargets = ["PFR"]\n[[lean_lib]]\nname = "PFR"\n',
      'PFR.lean': 'theorem pfr_ok : True := trivial\n',
    };

    const sentEmails: MonitorEmailPayload[] = [];
    let oaiXml = multiRepoOaiXml;
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith('https://oaipmh.arxiv.org/oai')) {
        return new Response(oaiXml, { status: 200 });
      }
      if (url === 'https://api.github.com/repos/serhatemrecoban/Shannon1948Lean') {
        return new Response(
          JSON.stringify({ default_branch: 'main', private: false, license: { spdx_id: 'MIT' }, description: 'LeanInfoTheory' }),
          { status: 200 },
        );
      }
      if (url === 'https://api.github.com/repos/serhatemrecoban/Shannon1948Lean/commits/main') {
        return new Response(
          JSON.stringify({ sha: goldSha, commit: { committer: { date: '2026-12-03T12:00:00Z' } } }),
          { status: 200 },
        );
      }
      if (url.includes(`/serhatemrecoban/Shannon1948Lean/git/trees/${goldSha}`)) {
        return new Response(
          JSON.stringify({ tree: Object.entries(goldFiles).map(([p, c]) => ({ path: p, type: 'blob', size: c.length })) }),
          { status: 200 },
        );
      }
      if (url.startsWith(`https://raw.githubusercontent.com/serhatemrecoban/Shannon1948Lean/${goldSha}/`)) {
        const rel = decodeURIComponent(url.split(`/${goldSha}/`)[1] ?? '');
        return rel in goldFiles ? new Response(goldFiles[rel], { status: 200 }) : new Response('404', { status: 404 });
      }
      if (url === 'https://api.github.com/repos/serhatemrecoban/PerfectFunctionalRepresentationsLean') {
        return new Response(
          JSON.stringify({ default_branch: 'master', private: false, license: { spdx_id: 'MIT' }, description: 'LeanInfoTheory PFR' }),
          { status: 200 },
        );
      }
      if (url === `https://api.github.com/repos/serhatemrecoban/PerfectFunctionalRepresentationsLean/commits/${oldPinnedSha}`) {
        return new Response(
          JSON.stringify({ sha: oldPinnedSha, commit: { committer: { date: '2026-10-04T21:04:50Z' } } }),
          { status: 200 },
        );
      }
      if (url === 'https://api.github.com/repos/serhatemrecoban/PerfectFunctionalRepresentationsLean/commits/master') {
        // HEAD commit is Gold, but was pushed Nov 14 — BEFORE discovery on Dec 4!
        return new Response(
          JSON.stringify({ sha: headGoldSha, commit: { committer: { date: '2026-11-14T21:32:35Z' } } }),
          { status: 200 },
        );
      }
      if (url.includes(`/serhatemrecoban/PerfectFunctionalRepresentationsLean/git/trees/${oldPinnedSha}`)) {
        return new Response(
          JSON.stringify({ tree: Object.entries(silverFiles).map(([p, c]) => ({ path: p, type: 'blob', size: c.length })) }),
          { status: 200 },
        );
      }
      if (url.startsWith(`https://raw.githubusercontent.com/serhatemrecoban/PerfectFunctionalRepresentationsLean/${oldPinnedSha}/`)) {
        const rel = decodeURIComponent(url.split(`/${oldPinnedSha}/`)[1] ?? '');
        return rel in silverFiles ? new Response(silverFiles[rel], { status: 200 }) : new Response('404', { status: 404 });
      }
      if (url.includes(`/serhatemrecoban/PerfectFunctionalRepresentationsLean/git/trees/${headGoldSha}`)) {
        return new Response(
          JSON.stringify({ tree: Object.entries(goldFiles).map(([p, c]) => ({ path: p, type: 'blob', size: c.length })) }),
          { status: 200 },
        );
      }
      if (url.startsWith(`https://raw.githubusercontent.com/serhatemrecoban/PerfectFunctionalRepresentationsLean/${headGoldSha}/`)) {
        const rel = decodeURIComponent(url.split(`/${headGoldSha}/`)[1] ?? '');
        return rel in goldFiles ? new Response(goldFiles[rel], { status: 200 }) : new Response('404', { status: 404 });
      }
      if (url === 'https://api.github.com/users/serhatemrecoban') {
        return new Response(JSON.stringify({ html_url: 'https://github.com/serhatemrecoban', name: 'Serhat Emre Coban' }), { status: 200 });
      }
      return new Response(`Unexpected URL: ${url}`, { status: 500 });
    };

    const env = {
      ARXIV_CATEGORIES: 'cs.IT',
      OPERATOR_EMAIL: 'electronjoe@gmail.com',
      DIGEST_FROM: 'cLEANsheet Monitor <cleansheet@scotthmoeller.com>',
      MONITOR_DB: db,
      VERIFY_CACHE: kv,
      EMAIL: {
        async send(msg: MonitorEmailPayload) {
          sentEmails.push(msg);
        },
      },
    };

    // Friday Run 1: discovers both repos for arXiv:2612.03923
    // - Must NOT report a same-run "Author Improvement" on PerfectFunctionalRepresentationsLean
    // - Must keep Shannon1948Lean (Verified Gold) over PerfectFunctionalRepresentationsLean (last-discovered Silver)
    const run1 = await runDailyMonitorPipeline(
      env,
      { fromDate: '2026-12-03', untilDate: '2026-12-04', oaiDelayMs: 0, pollIntervalMs: 0, maxPollAttempts: 1, skipDispatch: true, checkImpact: true },
      { fetchImpl: fakeFetch, sleepImpl: async () => {}, now: () => new Date('2026-12-04T10:30:00Z') },
    );
    expect(run1.digest.sent).toBe(true);
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]?.subject).not.toContain('Author Improvement');
    expect(sentEmails[0]?.text).not.toContain('Author Improvements Detected');
    expect(sentEmails[0]?.text).toContain('serhatemrecoban/Shannon1948Lean');
    expect(sentEmails[0]?.text).not.toContain('serhatemrecoban/PerfectFunctionalRepresentationsLean');

    // Friday Run 2 (next week): even after both rows have digest_emailed_at set,
    // PerfectFunctionalRepresentationsLean's HEAD commit (2026-11-14) predates discovered_at (2026-12-04),
    // so it STILL must NOT be misreported as a post-discovery "Author Improvement"!
    oaiXml = EMPTY_OAI_XML;
    const run2 = await runDailyMonitorPipeline(
      env,
      { fromDate: '2026-12-10', untilDate: '2026-12-11', oaiDelayMs: 0, pollIntervalMs: 0, maxPollAttempts: 1, skipDispatch: true, checkImpact: true },
      { fetchImpl: fakeFetch, sleepImpl: async () => {}, now: () => new Date('2026-12-11T03:00:00Z') },
    );
    expect(run2.digest.sent).toBe(true);
    expect(sentEmails).toHaveLength(2);
    expect(sentEmails[1]?.subject).not.toContain('Author Improvement');
    expect(sentEmails[1]?.text).not.toContain('Author Improvements Detected');
  });
});
