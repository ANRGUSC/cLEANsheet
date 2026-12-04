import { describe, expect, it } from 'vitest';
import { buildDynamicCacheKey, isCryptographicallyVerifiedAttestation, parseDynamicReportV2 } from '../src/core';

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
  });
});
