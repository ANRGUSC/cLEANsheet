import { describe, expect, it } from 'vitest';
import {
  buildOaiListRecordsUrl,
  categoryToOaiSet,
  harvestOaiWindow,
  parseOaiArxivRawXml,
  type ArxivOaiRecord,
} from '../../monitor-worker/src/arxiv/oai';
import {
  extractGithubTargetsFromText,
  fetchArxivCompanionAndLinks,
  screenArxivMetadata,
} from '../../monitor-worker/src/arxiv/screen';

const SAMPLE_OAI_PAGE_1 = `<?xml version="1.0" encoding="UTF-8"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <ListRecords>
    <record>
      <header status="deleted">
        <identifier>oai:arXiv.org:2611.00001</identifier>
      </header>
    </record>
    <record>
      <header>
        <identifier>oai:arXiv.org:2611.12345</identifier>
      </header>
      <metadata>
        <arXivRaw xmlns="http://arxiv.org/OAI/arXivRaw/">
          <id>2611.12345</id>
          <authors>Alice Smith, Bob Jones and Carol Lee</authors>
          <title>Verified Backpressure Scheduling in Lean 4 &amp; Mathlib</title>
          <categories>math.OC eess.SY</categories>
          <comments>18 pages. Lean 4 code at https://github.com/example-lab/backpressure-lean/tree/main/lean.</comments>
          <abstract>We formalize our Lyapunov stability proof in Lean 4 using Mathlib4.</abstract>
          <version version="v1">
            <date>Mon, 2 Nov 2026 17:10:00 GMT</date>
          </version>
          <version version="v2">
            <date>Tue, 17 Nov 2026 12:00:00 GMT</date>
          </version>
        </arXivRaw>
      </metadata>
    </record>
    <record>
      <header>
        <identifier>oai:arXiv.org:2611.99999</identifier>
      </header>
      <metadata>
        <arXivRaw xmlns="http://arxiv.org/OAI/arXivRaw/">
          <id>2611.99999</id>
          <authors>Dan Roe</authors>
          <title>Lean Manufacturing Optimization for Factory Supply Chains</title>
          <categories>math.OC</categories>
          <abstract>We apply lean manufacturing and six sigma methods to optimize throughput.</abstract>
          <version version="v1">
            <date>Tue, 17 Nov 2026 14:00:00 GMT</date>
          </version>
        </arXivRaw>
      </metadata>
    </record>
    <resumptionToken>tok-page-2</resumptionToken>
  </ListRecords>
</OAI-PMH>`;

const SAMPLE_OAI_NO_RECORDS = `<?xml version="1.0" encoding="UTF-8"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <error code="noRecordsMatch">The combination of values resulted in an empty list.</error>
</OAI-PMH>`;

describe('P1-M1: OAI-PMH arXivRaw parser & polite harvester', () => {
  it('maps arXiv categories to OAI sets and builds compliant ListRecords URLs', () => {
    expect(categoryToOaiSet('math.OC')).toBe('math:math:OC');
    expect(categoryToOaiSet('physics.flu-dyn')).toBe('physics:physics:flu-dyn');
    expect(
      buildOaiListRecordsUrl({
        set: 'eess:eess:SY',
        fromDate: '2026-11-16',
        untilDate: '2026-11-17',
      }),
    ).toBe(
      'https://oaipmh.arxiv.org/oai?verb=ListRecords&metadataPrefix=arXivRaw&set=eess%3Aeess%3ASY&from=2026-11-16&until=2026-11-17',
    );
  });

  it('parses arXivRaw XML, skips deleted records, decodes entities, and preserves v1/v2 dates', () => {
    const parsed = parseOaiArxivRawXml(SAMPLE_OAI_PAGE_1, new Set(['math.OC', 'eess.SY']), 'math.OC');
    expect(parsed.resumptionToken).toBe('tok-page-2');
    expect(parsed.records).toHaveLength(2);

    const first = parsed.records[0]!;
    expect(first.arxivId).toBe('2611.12345');
    expect(first.version).toBe(2);
    expect(first.v1SubmittedAt).toBe('2026-11-02T17:10:00Z');
    expect(first.latestUpdatedAt).toBe('2026-11-17T12:00:00Z');
    expect(first.title).toBe('Verified Backpressure Scheduling in Lean 4 & Mathlib');
    expect(first.authors).toEqual(['Alice Smith', 'Bob Jones', 'Carol Lee']);
    expect(first.primaryCategory).toBe('math.OC');
    expect(first.matchedTargetCategories).toEqual(['eess.SY', 'math.OC']);
  });

  it('handles noRecordsMatch cleanly and deduplicates cross-listed papers with polite pacing', async () => {
    const sleeps: number[] = [];
    const seenUrls: string[] = [];
    let attempt = 0;

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      seenUrls.push(url);
      // Simulate a transient 503 Retry-After on first call
      if (attempt === 0) {
        attempt += 1;
        return new Response('Busy', { status: 503, headers: { 'Retry-After': '2' } });
      }
      if (url.includes('resumptionToken=tok-page-2')) {
        return new Response(
          `<OAI-PMH><ListRecords></ListRecords></OAI-PMH>`,
          { status: 200 },
        );
      }
      if (url.includes('set=math%3Amath%3AOC')) {
        return new Response(SAMPLE_OAI_PAGE_1, { status: 200 });
      }
      return new Response(SAMPLE_OAI_NO_RECORDS, { status: 200 });
    };

    const result = await harvestOaiWindow({
      categories: ['math.OC', 'eess.SY'],
      fromDate: '2026-11-17',
      untilDate: '2026-11-17',
      fetchImpl: fakeFetch,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
      minDelayMs: 4000,
    });

    expect(result.records).toHaveLength(2);
    expect(result.pagesFetched).toBe(3);
    // Retry-After (2+1)s + 2 inter-request sleeps of 4000ms
    expect(sleeps).toContain(3000);
    expect(sleeps.filter((s) => s === 4000).length).toBe(2);
    expect(seenUrls.some((u) => u.includes('resumptionToken=tok-page-2'))).toBe(true);
  });
});

describe('P1-M1: deterministic Lean 4 metadata screener & URL extractor', () => {
  it('flags strong Lean 4 papers and extracts GitHub repo + subdir cleanly', () => {
    const rec: ArxivOaiRecord = {
      arxivId: '2611.12345',
      version: 2,
      v1SubmittedAt: '2026-11-02T17:10:00Z',
      latestUpdatedAt: '2026-11-17T12:00:00Z',
      title: 'Verified Backpressure Scheduling in Lean 4',
      abstract: 'We formalize our stability theorem in Lean 4 with Mathlib.',
      authors: ['Alice Smith'],
      primaryCategory: 'math.OC',
      allCategories: ['eess.SY', 'math.OC'],
      matchedTargetCategories: ['eess.SY', 'math.OC'],
      comments: 'Code: https://github.com/example-lab/backpressure-lean/tree/main/lean.',
    };

    const screen = screenArxivMetadata(rec);
    expect(screen.isCandidate).toBe(true);
    expect(screen.strongHits).toContain('lean_version');
    expect(screen.strongHits).toContain('mathlib');
    expect(screen.needsFullTextFallback).toBe(false);
    expect(screen.githubTargets).toEqual([
      {
        owner: 'example-lab',
        repo: 'backpressure-lean',
        requestedRef: 'main',
        subdir: 'lean',
        rawUrl: 'https://github.com/example-lab/backpressure-lean/tree/main/lean',
      },
    ]);
  });

  it('rejects non-formalization "lean manufacturing" noise', () => {
    const rec: ArxivOaiRecord = {
      arxivId: '2611.99999',
      version: 1,
      v1SubmittedAt: '2026-11-17T14:00:00Z',
      latestUpdatedAt: '2026-11-17T14:00:00Z',
      title: 'Lean Manufacturing Optimization for Factory Supply Chains',
      abstract: 'We prove a theorem about lean manufacturing and lean production lines.',
      authors: ['Dan Roe'],
      primaryCategory: 'math.OC',
      allCategories: ['math.OC'],
      matchedTargetCategories: ['math.OC'],
      comments: null,
    };

    const screen = screenArxivMetadata(rec);
    expect(screen.isCandidate).toBe(false);
    expect(screen.strongHits).toEqual([]);
    expect(screen.contextualHits).toBe(0);
  });

  it('requests bounded full-text fallback when strong Lean 4 signal has no abstract/comment URL', () => {
    const rec: ArxivOaiRecord = {
      arxivId: '2611.55555',
      version: 1,
      v1SubmittedAt: '2026-11-17T14:00:00Z',
      latestUpdatedAt: '2026-11-17T14:00:00Z',
      title: 'Formalized Convex Optimization in Lean 4',
      abstract: 'All theorems are machine-checked in Lean 4 using Mathlib.',
      authors: ['Eve Author'],
      primaryCategory: 'math.OC',
      allCategories: ['math.OC'],
      matchedTargetCategories: ['math.OC'],
      comments: null,
    };

    const screen = screenArxivMetadata(rec);
    expect(screen.isCandidate).toBe(true);
    expect(screen.needsFullTextFallback).toBe(true);
  });

  it('recovers GitHub targets from raw .tex e-print and ignores GitHub non-repo routes', async () => {
    const tex =
      '\\section{Code} See https://github.com/topics/lean4 and https://github.com/anrgusc/my-proof.git.';
    expect(extractGithubTargetsFromText(tex)).toEqual([
      {
        owner: 'anrgusc',
        repo: 'my-proof',
        requestedRef: undefined,
        subdir: '',
        rawUrl: 'https://github.com/anrgusc/my-proof.git',
      },
    ]);

    const res = await fetchArxivCompanionAndLinks('2611.55555', {
      fetchImpl: async () => new Response(tex, { status: 200 }),
    });
    expect(res.source).toBe('e-print');
    expect(res.githubTargets).toHaveLength(1);
    expect(res.githubTargets[0]?.repo).toBe('my-proof');
  });

  it('keeps cited revisions distinct from HEAD', () => {
    const tex = [
      'See https://github.com/serhatemrecoban/PerfectFunctionalRepresentationsLean/blob/9e659bd111111111111111111111111111111111/PFR/Main.lean',
      'and https://github.com/serhatemrecoban/PerfectFunctionalRepresentationsLean/blob/ceef879222222222222222222222222222222222/docs/ReuseAudit.md.',
      'Also root + blob: https://github.com/serhatemrecoban/LeanInfoTheory/blob/d12af2d/Info/Entropy.lean',
      'and https://github.com/serhatemrecoban/LeanInfoTheory.',
      'And distinct monorepo subdirs: https://github.com/org/mono/tree/main/paperA and https://github.com/org/mono/tree/main/paperB.',
      'And single commit tree pin: https://github.com/alice/pinned-repo/tree/abcdef1.',
    ].join('\n');

    expect(extractGithubTargetsFromText(tex)).toEqual([
      {
        owner: 'serhatemrecoban',
        repo: 'PerfectFunctionalRepresentationsLean',
        requestedRef: '9e659bd111111111111111111111111111111111',
        subdir: '',
        rawUrl: 'https://github.com/serhatemrecoban/PerfectFunctionalRepresentationsLean/blob/9e659bd111111111111111111111111111111111/PFR/Main.lean',
      },
      {
        owner: 'serhatemrecoban',
        repo: 'PerfectFunctionalRepresentationsLean',
        requestedRef: 'ceef879222222222222222222222222222222222',
        subdir: '',
        rawUrl: 'https://github.com/serhatemrecoban/PerfectFunctionalRepresentationsLean/blob/ceef879222222222222222222222222222222222/docs/ReuseAudit.md',
      },
      {
        owner: 'serhatemrecoban',
        repo: 'LeanInfoTheory',
        requestedRef: 'd12af2d',
        subdir: '',
        rawUrl: 'https://github.com/serhatemrecoban/LeanInfoTheory/blob/d12af2d/Info/Entropy.lean',
      },
      {
        owner: 'serhatemrecoban',
        repo: 'LeanInfoTheory',
        requestedRef: undefined,
        subdir: '',
        rawUrl: 'https://github.com/serhatemrecoban/LeanInfoTheory',
      },
      {
        owner: 'org',
        repo: 'mono',
        requestedRef: 'main',
        subdir: 'paperA',
        rawUrl: 'https://github.com/org/mono/tree/main/paperA',
      },
      {
        owner: 'org',
        repo: 'mono',
        requestedRef: 'main',
        subdir: 'paperB',
        rawUrl: 'https://github.com/org/mono/tree/main/paperB',
      },
      {
        owner: 'alice',
        repo: 'pinned-repo',
        requestedRef: 'abcdef1',
        subdir: '',
        rawUrl: 'https://github.com/alice/pinned-repo/tree/abcdef1',
      },
    ]);
  });
});
