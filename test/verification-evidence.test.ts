import { describe, expect, it } from 'vitest';
import { acceptedReplay, TOOL_META, buildDynamicCacheKey, isCryptographicallyVerifiedAttestation, parseDynamicReportV2 } from '../src/core';
import {
  handleVerifyRecordEndpoint,
  handleVerifyStatusEndpoint,
  type WorkerKvStore,
} from '../cloudflare-worker/src/verify';
import { deriveDynamicMonitorStatus } from '../monitor-worker/src/audit/dynamic';
import { parseCliArgs } from '../v2/cli';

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
  it('clears pending comparator entry on early failure when /verify/record receives runComparator: true and parses --require-comparator', async () => {
    expect(parseCliArgs(['verify', '.', '--require-comparator']).requireComparator).toBe(true);
    const store = new Map<string, string>();
    const compKey = buildDynamicCacheKey('org', 'repo', commit, '', '2.2.0', true);
    store.set(`pending:${compKey}`, JSON.stringify({ status: 'queued', queuedAt: '2026-12-05T00:00:00Z' }));
    const kv: WorkerKvStore = {
      get: async (k) => store.get(k) ?? null,
      put: async (k, v) => { store.set(k, v); },
      delete: async (k) => { store.delete(k); },
    };
    const earlyFailReport = {
      schemaVersion: 'cleansheet-dynamic.v2',
      verifierVersion: '2.2.0',
      target: { owner: 'org', repo: 'repo', commitSha: commit, subdir: '' },
      environment: {
        runnerEnvironment: 'github-hosted',
        workflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@main',
      },
      build: { passed: false, status: 'fail_packaging', errorSummary: 'Missing lean-toolchain' },
      axioms: { clean: false, checkedTheorems: 0 },
    };
    const req = new Request('https://worker.example/verify/record', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret-token' },
      body: JSON.stringify({ report: earlyFailReport, runComparator: true }),
    });
    const res = await handleVerifyRecordEndpoint(
      req,
      { VERIFY_CALLBACK_SECRET: 'secret-token' },
      { kv, fetchImpl: fetch, makeJsonResponse: (b, status) => new Response(JSON.stringify(b), { status }) },
      null,
    );
    expect(res.status).toBe(200);
    expect(store.has(`pending:${compKey}`)).toBe(false);
    expect(store.has(`result:${compKey}`)).toBe(true);
  });
});


it('requires accepted replay for every selected theorem in strict mode', () => {
  const parse = (extra: object) => parseDynamicReportV2({
    ...report, verificationEvidence: { ...evidence, ...extra },
  }, 'worker-verified-cache').verificationEvidence;
  expect(acceptedReplay(parse({}))).toBe(true);
  expect(acceptedReplay(parse({ targets: ['claim', 'missing'] }))).toBe(false);
  for (const status of ['unavailable', 'inconclusive', 'resource_limit', 'rejected']) {
    expect(acceptedReplay(parse({ proofReplay: { status } }))).toBe(false);
  }
  expect(parseCliArgs(['verify', '.', '--require-export-replay']).requireExportReplay).toBe(true);
});

it('checks the exact bytes verified by the workflow before caching a current report', async () => {
  const env = { VERIFY_CALLBACK_SECRET: 'test' };
  const reportJson = JSON.stringify({ ...report, verifierVersion: TOOL_META.verifierVersion,
    environment: { ...report.environment, toolingCommit: 'a'.repeat(40), rubricVersion: TOOL_META.rubricVersion },
    target: { owner: 'lab', repo: 'paper', commitSha: commit, effectiveSubdir: 'Library' },
  }, null, 2);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(reportJson));
  const verifiedSha256 = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
  const record = (text: string) => handleVerifyRecordEndpoint(new Request('https://worker.test/verify/record', {
    method: 'POST', headers: { Authorization: 'Bearer test' },
    body: JSON.stringify({ reportJson: text, verifiedSha256 }),
  }), env, { fetchImpl: fetch, makeJsonResponse: (body, status) => Response.json(body, { status }) }, null);
  expect((await record(reportJson + ' ')).status).toBe(400);
  const response = await record(reportJson);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ attestation: { reportSha256: verifiedSha256, effectiveSubdir: 'Library' } });
});
