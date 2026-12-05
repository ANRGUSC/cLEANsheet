import { describe, expect, it } from 'vitest';
import { buildDynamicCacheKey, isCryptographicallyVerifiedAttestation, parseDynamicReportV2 } from '../src/core';
import { handleVerifyStatusEndpoint, type WorkerKvStore } from '../cloudflare-worker/src/verify';
import { deriveDynamicMonitorStatus } from '../monitor-worker/src/audit/dynamic';

const commit = 'c'.repeat(40);
const report = { schemaVersion: 'cleansheet-dynamic.v2', verifierVersion: '2.2.0',
  target: { commitSha: commit }, environment: { runnerEnvironment: 'github-hosted',
    workflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@main' },
  build: { passed: true, status: 'pass' }, axioms: { clean: true, checkedTheorems: 1 } };
const evidence = { commitSha: commit, cacheIdentity: 'd'.repeat(64), targets: ['claim'],
  artifact: { sha256: 'a'.repeat(64), coveredTheorems: ['claim'] },
  proofReplay: { status: 'accepted' }, secondChecker: { status: 'not_requested' },
  statementComparison: { status: 'accepted' } };

describe('scoped verification evidence', () => {
  it('separates legacy versions, checker policy, coverage and revision in the cache', () => {
    const keys = [buildDynamicCacheKey('a','b',commit), buildDynamicCacheKey('a','b',commit,'',undefined,true),
      buildDynamicCacheKey('a','b',commit,'Proof'), buildDynamicCacheKey('a','b',commit,'','2.1.0'),
      buildDynamicCacheKey('a','b','b'.repeat(40))];
    expect(new Set(keys).size).toBe(keys.length);
    for (const extra of [{}, { verificationEvidence: { ...evidence, commitSha: '0'.repeat(40) } },
      { verifierVersion: '2.1.0', verificationEvidence: evidence }]) {
      const parsed = parseDynamicReportV2({ ...report, ...extra }, 'worker-verified-cache');
      expect(parsed.verificationEvidence).toBeUndefined();
    }
  });
  it.each(['proofReplay', 'secondChecker', 'axiomPolicy', 'statementComparison'])('surfaces a rejected %s', k => {
    const att = parseDynamicReportV2({ ...report, verificationEvidence: { ...evidence, [k]: { status: 'rejected' } } }, 'worker-verified-cache');
    expect(att.axiomClean).toBe(true);
    expect(isCryptographicallyVerifiedAttestation(att, commit)).toBe(false);
  });
  it('records a dynamic source difference independently of accepted proof terms', () => {
    const att = parseDynamicReportV2({ ...report, verificationEvidence: { ...evidence, sourceReplay: {
      status: 'different_outcomes', variable: 'CLEANSHEET_INPUT_GATE', outcomes: [{ value: null, status: 'fail_build' }, { value: '1', status: 'pass' }],
    } } }, 'worker-verified-cache');
    expect(att.verificationEvidence?.proofReplay.status).toBe('accepted');
    expect(isCryptographicallyVerifiedAttestation(att, commit)).toBe(false);
    expect(deriveDynamicMonitorStatus(att, 'Gold')).toBe('build_failed');
  });
  it('retains verificationEvidence for future verifier versions and rejects monitor promotion on failed replay', () => {
    const future = parseDynamicReportV2(
      { ...report, verifierVersion: '2.3.0', verificationEvidence: evidence },
      'worker-verified-cache',
    );
    expect(future.verificationEvidence?.proofReplay.status).toBe('accepted');
    const rejected = parseDynamicReportV2(
      { ...report, verificationEvidence: { ...evidence, proofReplay: { status: 'rejected' } } },
      'worker-verified-cache',
    );
    expect(deriveDynamicMonitorStatus(rejected, 'Gold')).toBe('axiom_failed');
    expect(deriveDynamicMonitorStatus(rejected, 'Silver')).toBe('axiom_failed');
  });
  it('surfaces an active 2.2.0 pending job before falling back to a cached legacy 2.1.0 result', async () => {
    const store = new Map<string, string>();
    const legacyKey = buildDynamicCacheKey('org', 'repo', commit, '', '2.1.0');
    const currentKey = buildDynamicCacheKey('org', 'repo', commit, '');
    store.set(`result:${legacyKey}`, JSON.stringify({
      status: 'cached',
      cachedAt: '2026-12-01T00:00:00Z',
      attestation: parseDynamicReportV2({ ...report, verifierVersion: '2.1.0' }, 'worker-verified-cache'),
    }));
    store.set(`pending:${currentKey}`, JSON.stringify({
      status: 'queued',
      phase: 'offline_build',
      phaseMessage: 'Building export…',
      queuedAt: '2026-12-05T00:00:00Z',
    }));
    const kv: WorkerKvStore = {
      get: async (k) => store.get(k) ?? null,
      put: async (k, v) => { store.set(k, v); },
      delete: async (k) => { store.delete(k); },
    };
    const res = await handleVerifyStatusEndpoint(
      'org', 'repo', commit, '',
      {},
      { kv, fetchImpl: fetch, makeJsonResponse: (body, status) => new Response(JSON.stringify(body), { status }) },
      null,
    );
    const body = (await res.json()) as { status: string; cacheKey: string; phase?: string };
    expect(body.status).toBe('queued');
    expect(body.cacheKey).toBe(currentKey);
    expect(body.phase).toBe('offline_build');
  });
});
