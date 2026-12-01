import { describe, expect, it } from 'vitest';
import type { ArxivOaiRecord } from '../../monitor-worker/src/arxiv/oai';
import {
  classifyRole4Way,
  parseRoleTagJson,
  type RoleTagInput,
} from '../../monitor-worker/src/audit/role-tagger';

const SAMPLE_RECORD: ArxivOaiRecord = {
  arxivId: '2611.12345',
  version: 1,
  v1SubmittedAt: '2026-11-18T00:00:00Z',
  latestUpdatedAt: '2026-11-18T00:00:00Z',
  title: 'Lyapunov Stability for LIFO Backpressure Scheduling',
  abstract: 'We prove throughput optimality and queue stability bounds in Lean 4.',
  authors: ['Scott Moeller'],
  primaryCategory: 'math.OC',
  allCategories: ['eess.SY', 'math.OC'],
  matchedTargetCategories: ['eess.SY', 'math.OC'],
  comments: null,
};

const SAMPLE_INPUT: RoleTagInput = {
  record: SAMPLE_RECORD,
  repoFullName: 'electronjoe/lifo-backpressure-lean',
  readmeExcerpt: '# LIFO Backpressure\nLean 4 proof of Lyapunov drift bounds.',
  sampleLeanPaths: ['Lifo/Drift.lean', 'Lifo/Stability.lean'],
};

describe('P1-M3: optional non-blocking 4-way role tagger', () => {
  it('validates strict 4-way enum labels and rejects unknown labels', () => {
    expect(
      parseRoleTagJson(
        '```json\n{"role_4way":"eng_algorithmic_proof","confidence":0.94,"rationale":"Analytical queue stability bound."}\n```',
        'gemini-2.5-flash',
      ),
    ).toEqual({
      label: 'eng_algorithmic_proof',
      confidence: 0.94,
      model: 'gemini-2.5-flash',
      rationale: 'Analytical queue stability bound.',
    });

    expect(parseRoleTagJson('{"role_4way":"invalid_bucket","confidence":0.9}', 'gemini-2.5-flash')).toEqual({
      label: 'unclassified',
      confidence: null,
      model: null,
    });
  });

  it('gracefully falls back to unclassified when disabled or missing API key', async () => {
    const noKey = await classifyRole4Way(SAMPLE_INPUT, { ROLE_TAGGER_ENABLED: 'true' });
    expect(noKey.label).toBe('unclassified');

    const disabled = await classifyRole4Way(SAMPLE_INPUT, {
      ROLE_TAGGER_ENABLED: 'false',
      ROLE_TAGGER_API_KEY: 'secret',
    });
    expect(disabled.label).toBe('unclassified');
  });

  it('parses Gemini REST responses cleanly and never throws on network errors or timeouts', async () => {
    const ok = await classifyRole4Way(
      SAMPLE_INPUT,
      { ROLE_TAGGER_ENABLED: 'true', ROLE_TAGGER_API_KEY: 'test-key' },
      {
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          role_4way: 'eng_algorithmic_proof',
                          confidence: 0.91,
                          rationale: 'Formalizes Lyapunov stability bounds for network scheduling.',
                        }),
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200 },
          ),
      },
    );
    expect(ok.label).toBe('eng_algorithmic_proof');
    expect(ok.confidence).toBe(0.91);

    const errored = await classifyRole4Way(
      SAMPLE_INPUT,
      { ROLE_TAGGER_ENABLED: 'true', ROLE_TAGGER_API_KEY: 'test-key' },
      {
        fetchImpl: async () => {
          throw new Error('network down');
        },
      },
    );
    expect(errored.label).toBe('unclassified');
  });
});
