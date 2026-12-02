import { describe, expect, it } from 'vitest';
import { buildDynamicCacheKey, type DynamicAttestationV2 } from '../../src/core';
import type { WorkerKvStore } from '../../cloudflare-worker/src/verify';
import {
  handleMonitorRequest,
  handleMonitorScheduled,
  runDailyMonitorPipeline,
} from '../../monitor-worker/src/index';
import type {
  FeedEntryRow,
  MonitorD1Database,
  MonitorEmailPayload,
  MonitorR2Bucket,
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
  runsCount: number;
} {
  const feedEntries = new Map<string, FeedEntryRow>();
  const state = { runsCount: 0 };

  return {
    feedEntries,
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
          return null;
        },
        async all<T>() {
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
                visibility: 'public',
              });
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
});
