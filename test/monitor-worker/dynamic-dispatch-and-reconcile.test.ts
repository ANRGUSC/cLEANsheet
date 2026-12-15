import { describe, expect, it } from 'vitest';
import {
  analyzeSnapshot,
  buildDynamicCacheKey,
  type DynamicAttestationV2,
  type RepoSnapshot,
} from '../../src/core';
import type { WorkerKvStore } from '../../cloudflare-worker/src/verify';
import {
  applyDynamicDecisionToStore,
  deriveDynamicMonitorStatus,
  evaluateAndDispatchCleanRoom,
} from '../../monitor-worker/src/audit/dynamic';
import {
  DEFAULT_RECONCILE_STALE_MINUTES,
  reconcileQueuedEntries,
} from '../../monitor-worker/src/audit/reconcile';
import type {
  FeedEntryRow,
  MonitorD1Database,
  MonitorR2Bucket,
  SnapshotV1,
} from '../../monitor-worker/src/types';

const SHA_1 = 'a'.repeat(40);
const DEP_SHA = 'b'.repeat(40);

function makeMemoryKv(): WorkerKvStore & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    async get(key) {
      return store.get(key) ?? null;
    },
    async put(key, value) {
      store.set(key, value);
    },
  };
}

function makeReport(lineCount: number, extraMain = '', gold = false) {
  const fillers = Array.from({ length: Math.max(1, lineCount - 2) }, (_, i) => `def f${i} : Nat := ${i}`).join(
    '\n',
  );
  const allPaths = ['lean-toolchain', 'lakefile.toml', 'lake-manifest.json', 'Main.lean', 'README.md'];
  const files: Record<string, string> = {
    'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
    'lakefile.toml': 'name = "proof"\n[[lean_lib]]\nname = "Main"\n',
    'lake-manifest.json': JSON.stringify({
      packages: [{ type: 'git', name: 'mathlib', rev: DEP_SHA }],
    }),
    'Main.lean': [
      'theorem ok : True := trivial',
      ...(gold ? ['#print axioms ok'] : []),
      extraMain,
      fillers,
    ]
      .filter(Boolean)
      .join('\n'),
    'README.md': '# Proof\n',
  };
  if (gold) {
    allPaths.push('.github/workflows/ci.yml', 'LICENSE');
    files['.github/workflows/ci.yml'] = 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build\n';
    files['LICENSE'] = 'MIT\n';
  }
  const snap: RepoSnapshot = {
    sourceKind: 'github-public',
    owner: 'lab',
    repo: 'proof',
    commitSha: SHA_1,
    defaultBranch: 'main',
    allPaths,
    files,
  };
  return analyzeSnapshot(snap);
}

const ENTRY_STUB: Pick<
  FeedEntryRow,
  'id' | 'repo_owner' | 'repo_name' | 'commit_sha' | 'subdir' | 'snapshot_r2_key'
> = {
  id: 'entry-1',
  repo_owner: 'lab',
  repo_name: 'proof',
  commit_sha: SHA_1,
  subdir: '',
  snapshot_r2_key: 'snapshots/2611.12345/v1/aaaaaaaaaaaa-12345678.v1.json',
};

describe('P1-M4: clean-room dispatch & shared VERIFY_CACHE reconciliation', () => {
  it('sets force_bypass_pregate=false for <=15k LoC and true for 15k-50k LoC', async () => {
    const dispatches: Array<{ inputs: Record<string, string> }> = [];
    const fakeFetch: typeof fetch = async (_url, init) => {
      dispatches.push(JSON.parse(String(init?.body)) as { inputs: Record<string, string> });
      return new Response(null, { status: 204 });
    };

    const kv = makeMemoryKv();
    const compactDecision = await evaluateAndDispatchCleanRoom(
      ENTRY_STUB,
      makeReport(500),
      { GITHUB_DISPATCH_TOKEN: 'ghp_test', VERIFY_CACHE: kv },
      { fetchImpl: fakeFetch, remainingBotQuota: 10 },
    );
    expect(compactDecision.dispatched).toBe(true);
    expect(compactDecision.status).toBe('queued');
    expect(compactDecision.forceBypassPregate).toBe(false);
    expect(dispatches[0]?.inputs.force_bypass_pregate).toBe('false');

    const largeDecision = await evaluateAndDispatchCleanRoom(
      ENTRY_STUB,
      makeReport(25_000),
      { GITHUB_DISPATCH_TOKEN: 'ghp_test', VERIFY_CACHE: kv },
      { fetchImpl: fakeFetch, remainingBotQuota: 10 },
    );
    expect(largeDecision.dispatched).toBe(true);
    expect(largeDecision.forceBypassPregate).toBe(true);
    expect(dispatches[1]?.inputs.force_bypass_pregate).toBe('true');
  });

  it('classifies >50k LoC as static_only_over_cap and sorry as skipped_pregate without dispatching', async () => {
    let called = false;
    const fakeFetch: typeof fetch = async () => {
      called = true;
      return new Response(null, { status: 204 });
    };

    const overCap = await evaluateAndDispatchCleanRoom(
      ENTRY_STUB,
      makeReport(52_000),
      { GITHUB_DISPATCH_TOKEN: 'ghp_test' },
      { fetchImpl: fakeFetch },
    );
    expect(overCap.status).toBe('static_only_over_cap');
    expect(overCap.dispatched).toBe(false);

    const sorryRepo = await evaluateAndDispatchCleanRoom(
      ENTRY_STUB,
      makeReport(500, 'theorem bad : False := by sorry'),
      { GITHUB_DISPATCH_TOKEN: 'ghp_test' },
      { fetchImpl: fakeFetch },
    );
    expect(sorryRepo.status).toBe('skipped_pregate');
    expect(sorryRepo.dispatched).toBe(false);
    expect(called).toBe(false);
  });

  it('short-circuits on VERIFY_CACHE hit and reconciles queued rows into D1 + R2', async () => {
    const kv = makeMemoryKv();
    const cacheKey = buildDynamicCacheKey('lab', 'proof', SHA_1, '');
    const attestation: DynamicAttestationV2 = {
      source: 'worker-verified-cache',
      schemaVersion: 'cleansheet-dynamic.v2',
      verifierVersion: '2.1.0',
      runnerEnvironment: 'github-hosted',
      verifiedWorkflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@v2',
      commitSha: SHA_1,
      buildStatus: 'pass',
      buildPassed: true,
      axiomClean: true,
      checkedTheorems: 42,
      unexpectedAxioms: [],
      checkRunUrl: 'https://github.com/ANRGUSC/cLEANsheet/actions/runs/999',
    };
    await kv.put(
      `result:${cacheKey}`,
      JSON.stringify({ status: 'cached', cachedAt: '2026-11-19T03:15:00Z', attestation }),
    );

    const hit = await evaluateAndDispatchCleanRoom(
      ENTRY_STUB,
      makeReport(500, '', true),
      { VERIFY_CACHE: kv },
      {
        fetchImpl: async () => {
          throw new Error('Should not dispatch on KV hit');
        },
      },
    );
    expect(hit.cacheHit).toBe(true);
    expect(hit.dispatched).toBe(false);
    expect(hit.status).toBe('verified_gold');

    // T1: Static Silver with passing clean-room build maps to build_passed_static_silver (never verified_gold)
    const silverHit = await evaluateAndDispatchCleanRoom(
      ENTRY_STUB,
      makeReport(500, '', false),
      { VERIFY_CACHE: kv },
      {
        fetchImpl: async () => {
          throw new Error('Should not dispatch on KV hit');
        },
      },
    );
    expect(silverHit.status).toBe('build_passed_static_silver');

    // T2: Zero audited theorems maps to axiom_failed even on Static Gold
    expect(
      deriveDynamicMonitorStatus({ ...attestation, checkedTheorems: 0 }, 'Gold'),
    ).toBe('axiom_failed');
    expect(deriveDynamicMonitorStatus(attestation, 'Silver')).toBe('build_passed_static_silver');
    expect(deriveDynamicMonitorStatus(attestation, 'Gold')).toBe('verified_gold');
    expect(deriveDynamicMonitorStatus({ ...attestation, source: 'uploaded-file' }, 'Gold')).toBe('runner_failed');

    // Verify reconciliation updates D1 and merges dynamicAttestation into R2 snapshot
    const updates: Array<{ sql: string; args: unknown[] }> = [];
    const fakeDb: MonitorD1Database = {
      prepare(sql: string) {
        let bound: unknown[] = [];
        return {
          bind(...vals: unknown[]) {
            bound = vals;
            return this;
          },
          async first() {
            return null;
          },
          async all<T>() {
            return {
              results: [
                {
                  ...ENTRY_STUB,
                  static_tier: 'Gold',
                  discovered_at: '2026-11-19T03:00:00Z',
                },
              ] as T[],
            };
          },
          async run() {
            updates.push({ sql, args: bound });
            return { success: true };
          },
        };
      },
    };

    const r2Map = new Map<string, string>();
    const initialSnap: SnapshotV1 = {
      schemaVersion: 'cleansheet-snapshot.v1',
      capturedAt: '2026-11-19T03:00:00Z',
      arxiv: {
        id: '2611.12345',
        version: 1,
        title: 'Proof',
        authors: ['Alice'],
        primaryCategory: 'math.OC',
        categories: ['math.OC'],
        submittedAt: '2026-11-18T00:00:00Z',
        updatedAt: '2026-11-18T00:00:00Z',
        isRetroactiveAddition: false,
      },
      target: { owner: 'lab', repo: 'proof', commitSha: SHA_1, subdir: '' },
      role4way: { label: 'eng_algorithmic_proof', confidence: 0.9, model: 'gemini-2.5-flash' },
      staticReport: makeReport(10),
      dynamicAttestation: null,
    };
    r2Map.set(ENTRY_STUB.snapshot_r2_key, JSON.stringify(initialSnap));

    const fakeBucket: MonitorR2Bucket = {
      async get(key) {
        const raw = r2Map.get(key);
        if (!raw) return null;
        return { text: async () => raw, json: async <T>() => JSON.parse(raw) as T };
      },
      async put(key, val) {
        r2Map.set(key, typeof val === 'string' ? val : '');
      },
    };

    const rec = await reconcileQueuedEntries(fakeDb, fakeBucket, kv, {
      now: new Date('2026-11-19T03:20:00Z'),
    });
    expect(rec.reconciledIds).toEqual(['entry-1']);
    expect(updates.some((u) => u.sql.includes('UPDATE feed_entries') && u.args[0] === 'verified_gold')).toBe(
      true,
    );

    const updatedSnap = JSON.parse(r2Map.get(ENTRY_STUB.snapshot_r2_key)!) as SnapshotV1;
    expect(updatedSnap.dynamicAttestation?.checkedTheorems).toBe(42);
    expect(updatedSnap.dynamicAttestation?.axiomClean).toBe(true);

    // Direct store helper sanity check
    await applyDynamicDecisionToStore(fakeDb, fakeBucket, 'entry-1', ENTRY_STUB.snapshot_r2_key, hit);
  });

  it('resolves timed-out / cancelled GitHub Actions runs immediately and defaults stale threshold to 20 min (T3)', async () => {
    expect(DEFAULT_RECONCILE_STALE_MINUTES).toBe(20);
    const kv = makeMemoryKv();
    const cacheKey = buildDynamicCacheKey('lab', 'proof', SHA_1, '');
    await kv.put(
      `pending:${cacheKey}`,
      JSON.stringify({
        status: 'queued',
        phase: 'offline_build',
        actionsUrl: 'https://github.com/ANRGUSC/cLEANsheet/actions/runs/46766512101',
        dispatchedAt: '2026-12-01T23:06:00Z',
      }),
    );

    const updates: Array<{ sql: string; args: unknown[] }> = [];
    const fakeDb: MonitorD1Database = {
      prepare(sql: string) {
        let bound: unknown[] = [];
        return {
          bind(...vals: unknown[]) {
            bound = vals;
            return this;
          },
          async first() {
            return null;
          },
          async all<T>() {
            return {
              results: [
                {
                  ...ENTRY_STUB,
                  static_tier: 'Gold',
                  discovered_at: '2026-12-01T23:06:00Z',
                },
              ] as T[],
            };
          },
          async run() {
            updates.push({ sql, args: bound });
            return { success: true };
          },
        };
      },
    };

    const recCancelled = await reconcileQueuedEntries(fakeDb, undefined, kv, {
      now: new Date('2026-12-01T23:22:00Z'),
      fetchImpl: async (url) => {
        expect(String(url)).toBe(
          'https://api.github.com/repos/ANRGUSC/cLEANsheet/actions/runs/46766512101',
        );
        return new Response(JSON.stringify({ status: 'completed', conclusion: 'cancelled' }), {
          status: 200,
        });
      },
    });
    expect(recCancelled.failedIds).toEqual(['entry-1']);
    expect(
      updates.some(
        (u) =>
          u.sql.includes('UPDATE feed_entries') &&
          u.args[0] === 'runner_failed' &&
          u.args[4] === 'https://github.com/ANRGUSC/cLEANsheet/actions/runs/46766512101',
      ),
    ).toBe(true);

    // Without pending actionsUrl, 21-min-old queued entry hits the 20-min stale threshold
    const kv2 = makeMemoryKv();
    const updates2: Array<{ sql: string; args: unknown[] }> = [];
    const fakeDb2: MonitorD1Database = {
      prepare(sql: string) {
        let bound: unknown[] = [];
        return {
          bind(...vals: unknown[]) {
            bound = vals;
            return this;
          },
          async first() {
            return null;
          },
          async all<T>() {
            return {
              results: [
                {
                  ...ENTRY_STUB,
                  static_tier: 'Gold',
                  discovered_at: '2026-12-01T23:00:00Z',
                },
              ] as T[],
            };
          },
          async run() {
            updates2.push({ sql, args: bound });
            return { success: true };
          },
        };
      },
    };
    const recStale = await reconcileQueuedEntries(fakeDb2, undefined, kv2, {
      now: new Date('2026-12-01T23:21:00Z'),
    });
    expect(recStale.failedIds).toEqual(['entry-1']);
    expect(updates2.some((u) => u.sql.includes('debug_notes') && String(u.args[0]).includes('20m'))).toBe(
      true,
    );
  });
});
