import { describe, expect, it } from 'vitest';
import type { ArxivOaiRecord } from '../../monitor-worker/src/arxiv/oai';
import {
  computeRepoAttribution,
  detectLeanSubdir,
  discoverAndVerifyGithubTarget,
  isBlockedUpstreamRepo,
  type GitHubRepoMeta,
} from '../../monitor-worker/src/github/discover';
import {
  buildCleanSheetPermalink,
  isRetroactiveLeanAddition,
  persistStaticAudit,
  runWorkerStaticAudit,
} from '../../monitor-worker/src/audit/static';
import type { MonitorD1Database, MonitorR2Bucket, SnapshotV1 } from '../../monitor-worker/src/types';

const SHA_1 = '1'.repeat(40);
const DEP_SHA = '2'.repeat(40);

const SAMPLE_RECORD: ArxivOaiRecord = {
  arxivId: '2611.12345',
  version: 2,
  v1SubmittedAt: '2026-11-01T10:00:00Z',
  latestUpdatedAt: '2026-11-18T10:00:00Z',
  title: 'Lyapunov Stability for LIFO Backpressure Queues',
  abstract: 'We formalize LIFO backpressure stability in Lean 4.',
  authors: ['Scott Moeller', 'Bhaskar Krishnamachari'],
  primaryCategory: 'math.OC',
  allCategories: ['eess.SY', 'math.OC'],
  matchedTargetCategories: ['eess.SY', 'math.OC'],
  comments: 'Code: https://github.com/electronjoe/lifo-backpressure-lean',
};

describe('P1-M2: GitHub repo discovery, blocklist, subdir & attribution guards', () => {
  it('blocks upstream libraries like mathlib4 and cLEANsheet itself', () => {
    expect(isBlockedUpstreamRepo('leanprover-community', 'mathlib4')).toBe(true);
    expect(isBlockedUpstreamRepo('ANRGUSC', 'cLEANsheet')).toBe(true);
    expect(isBlockedUpstreamRepo('electronjoe', 'lifo-backpressure-lean')).toBe(false);
  });

  it('auto-detects root and nested monorepo Lean subdirs while rejecting non-Lean repos', () => {
    expect(detectLeanSubdir(['lean-toolchain', 'lakefile.toml', 'Main.lean'])).toBe('');
    expect(
      detectLeanSubdir(['README.md', 'paper/main.tex', 'lean/lean-toolchain', 'lean/lakefile.toml', 'lean/Proof/Thm.lean']),
    ).toBe('lean');
    expect(detectLeanSubdir(['README.md', 'src/main.py', 'paper.tex'])).toBeNull();
  });

  it('scores genuine paper repos high and penalizes unrelated stale baseline repos', () => {
    const goodMeta: GitHubRepoMeta = {
      owner: 'electronjoe',
      repo: 'lifo-backpressure-lean',
      defaultBranch: 'main',
      description: 'Lean 4 formalization of Lyapunov stability for LIFO backpressure (arXiv:2611.12345)',
      createdAt: '2026-10-28T00:00:00Z',
      pushedAt: '2026-11-18T00:00:00Z',
      licenseSpdx: 'MIT',
      isPrivate: false,
      isFork: false,
    };
    const good = computeRepoAttribution(SAMPLE_RECORD, goodMeta, '# LIFO Backpressure\nMoeller et al.');
    expect(good.passed).toBe(true);
    expect(good.score).toBeGreaterThanOrEqual(0.9);
    expect(good.signals.arxivIdMatch).toBe(true);

    const staleMeta: GitHubRepoMeta = {
      owner: 'someone-else',
      repo: 'unrelated-solver',
      defaultBranch: 'main',
      description: 'An old generic matrix solver from 2022',
      createdAt: '2022-01-01T00:00:00Z',
      pushedAt: '2023-01-01T00:00:00Z',
      licenseSpdx: 'MIT',
      isPrivate: false,
      isFork: false,
    };
    const bad = computeRepoAttribution(SAMPLE_RECORD, staleMeta, '# Generic Matrix Solver');
    expect(bad.passed).toBe(false);
    expect(bad.signals.staleBaselinePenalty).toBe(true);
  });

  it('normalizes LaTeX diacritics and German umlaut transliterations for author matching', () => {
    const umlautRecord: ArxivOaiRecord = {
      ...SAMPLE_RECORD,
      arxivId: '2612.14888',
      title: 'A Continuous Reformulation for MBNLPs Satisfying Constraint Qualifications',
      authors: ['Andreas Horl\\"ander', 'Martin Schmidt', 'Johannes Th\\"urauf'],
    };
    const meta: GitHubRepoMeta = {
      owner: 'AndreasHorlaender',
      repo: 'Cont-Reform-with-CQ',
      defaultBranch: 'main',
      description: 'Lean 4 formalization of continuous reformulation for MBNLPs satisfying constraint qualifications',
      createdAt: '2026-12-01T00:00:00Z',
      pushedAt: '2026-12-10T00:00:00Z',
      licenseSpdx: null,
      isPrivate: false,
      isFork: false,
    };
    const res = computeRepoAttribution(umlautRecord, meta, '# Continuous Reformulation for MBNLPs');
    expect(res.signals.authorLastNameMatch).toBe(true);
    expect(res.signals.foreignArxivIdPenalty).toBe(false);
    expect(res.score).toBeGreaterThanOrEqual(0.7);
    expect(res.passed).toBe(true);

    const polishRecord: ArxivOaiRecord = {
      ...SAMPLE_RECORD,
      arxivId: '2612.03757',
      title: 'Hausdorff dimension of fractal interpolation surfaces',
      authors: ['Robert Ma{\\l}ysz'],
    };
    const polishMeta: GitHubRepoMeta = {
      owner: 'rmalysz',
      repo: 'fractal-interpolation-lean',
      defaultBranch: 'main',
      description: 'Hausdorff dimension of fractal interpolation surfaces',
      createdAt: '2026-12-01T00:00:00Z',
      pushedAt: '2026-12-08T00:00:00Z',
      licenseSpdx: 'MIT',
      isPrivate: false,
      isFork: false,
    };
    const polishRes = computeRepoAttribution(polishRecord, polishMeta, '# Fractal Interpolation Surfaces');
    expect(polishRes.signals.authorLastNameMatch).toBe(true);
    expect(polishRes.score).toBeGreaterThanOrEqual(0.7);
  });

  it('penalizes cited repos whose README formalizes a different arXiv ID while preserving genuine repos citing vendored prior work', () => {
    // Cited repo (`ckkogler/exact-overlaps-one-dim-lean`, arXiv:2610.10511) referenced by unrelated paper `2612.03757`
    const citingRecord: ArxivOaiRecord = {
      ...SAMPLE_RECORD,
      arxivId: '2612.03757',
      title: 'Affine recursions in random environments and the Hausdorff dimension of fractal interpolation surfaces',
      authors: ['Robert Ma{\\l}ysz'],
    };
    const citedRepoMeta: GitHubRepoMeta = {
      owner: 'ckkogler',
      repo: 'exact-overlaps-one-dim-lean',
      defaultBranch: 'main',
      description: 'Exact overlaps conjecture in 1D',
      createdAt: '2026-10-15T00:00:00Z',
      pushedAt: '2026-12-08T00:00:00Z',
      licenseSpdx: '0BSD',
      isPrivate: false,
      isFork: false,
    };
    const citedReadme =
      '# The exact overlaps conjecture\nThis repository formalizes [*The exact overlaps conjecture*](https://arxiv.org/abs/2610.10511) by Samuel Kittle and Constantin Kogler, identifying the Hausdorff dimension of an affine random walk.';
    const citedAttr = computeRepoAttribution(citingRecord, citedRepoMeta, citedReadme);
    expect(citedAttr.signals.arxivIdMatch).toBe(false);
    expect(citedAttr.signals.authorLastNameMatch).toBe(false);
    expect(citedAttr.signals.foreignArxivIdPenalty).toBe(true);
    expect(citedAttr.score).toBeLessThan(0.25);
    expect(citedAttr.passed).toBe(false);

    // Genuine author repo that cites a vendored library's arXiv ID must NOT be penalized
    const genuineRecord: ArxivOaiRecord = {
      ...SAMPLE_RECORD,
      arxivId: '2612.20162',
      title: 'The Harder-Narasimhan Filtration of Training Dynamics',
      authors: ['Akramjit Singh Sandhu'],
    };
    const genuineMeta: GitHubRepoMeta = {
      owner: 'AkramjitS',
      repo: 'HN_Filtration_of_Learning_Dynamics',
      defaultBranch: 'main',
      description: 'Harder-Narasimhan filtration of training dynamics',
      createdAt: '2026-12-01T00:00:00Z',
      pushedAt: '2026-12-14T00:00:00Z',
      licenseSpdx: 'MIT',
      isPrivate: false,
      isFork: false,
    };
    const genuineReadme =
      '# Harder-Narasimhan Filtration of Training Dynamics\nBy Akramjit Singh Sandhu. Uses vendored HarderNarasimhan (arXiv:2509.19632).';
    const genuineAttr = computeRepoAttribution(genuineRecord, genuineMeta, genuineReadme);
    expect(genuineAttr.signals.authorLastNameMatch).toBe(true);
    expect(genuineAttr.signals.foreignArxivIdPenalty).toBe(false);
    expect(genuineAttr.score).toBeGreaterThanOrEqual(0.7);
    expect(genuineAttr.passed).toBe(true);
  });

  it('verifies a nested Lean repo via GitHub API, runs static audit, and persists D1 + R2 snapshot', async () => {
    const rawFiles: Record<string, string> = {
      'README.md': '# Lyapunov Stability for LIFO Backpressure\narXiv:2611.12345 by Moeller.\n',
      LICENSE: 'BSD-3-Clause\n',
      'lean/lean-toolchain': 'leanprover/lean4:v4.14.0\n',
      'lean/lakefile.toml': 'name = "lifo"\n[[lean_lib]]\nname = "Lifo"\n',
      'lean/lake-manifest.json': JSON.stringify({
        packages: [{ type: 'git', name: 'mathlib', rev: DEP_SHA }],
      }),
      'lean/Lifo.lean': [
        'theorem lyapunov_stable : True := trivial',
        'example : ∃ x : Nat, x = 0 := ⟨0, rfl⟩',
        '#print axioms lyapunov_stable',
      ].join('\n'),
      '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build\n',
    };

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === 'https://api.github.com/repos/electronjoe/lifo-backpressure-lean') {
        return new Response(
          JSON.stringify({
            owner: { login: 'electronjoe' },
            name: 'lifo-backpressure-lean',
            default_branch: 'main',
            description: 'LIFO backpressure Lean 4 proof',
            created_at: '2026-11-01T00:00:00Z',
            pushed_at: '2026-11-18T00:00:00Z',
            private: false,
            fork: false,
            license: { spdx_id: 'BSD-3-Clause' },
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
        const prefix = `https://raw.githubusercontent.com/electronjoe/lifo-backpressure-lean/${SHA_1}/`;
        const rel = decodeURIComponent(url.slice(prefix.length));
        if (rel in rawFiles) {
          return new Response(rawFiles[rel], { status: 200 });
        }
        return new Response('Not found', { status: 404 });
      }
      return new Response('Unexpected', { status: 500 });
    };

    const discovered = await discoverAndVerifyGithubTarget(
      SAMPLE_RECORD,
      {
        owner: 'electronjoe',
        repo: 'lifo-backpressure-lean',
        subdir: '',
        rawUrl: 'https://github.com/electronjoe/lifo-backpressure-lean',
      },
      {},
      { fetchImpl: fakeFetch },
    );

    expect(discovered.ok).toBe(true);
    if (!discovered.ok) return;
    expect(discovered.subdir).toBe('lean');
    expect(discovered.commitSha).toBe(SHA_1);

    const audit = await runWorkerStaticAudit(discovered, SAMPLE_RECORD, {
      fetchImpl: fakeFetch,
      hasPriorVersionEntry: false,
      now: new Date('2026-11-19T03:00:00Z'),
    });

    expect(audit.overWorkerFetchBudget).toBe(false);
    expect(audit.feedEntry.is_retroactive_addition).toBe(1);
    expect(isRetroactiveLeanAddition(SAMPLE_RECORD, true)).toBe(false);
    expect(audit.feedEntry.subdir).toBe('lean');
    expect(audit.feedEntry.permalink_url).toBe(
      buildCleanSheetPermalink(
        'https://anrgusc.github.io/cLEANsheet/',
        'electronjoe',
        'lifo-backpressure-lean',
        SHA_1,
        'lean',
        '2611.12345',
      ),
    );
    expect(audit.snapshot.schemaVersion).toBe('cleansheet-snapshot.v1');
    expect(audit.snapshot.arxiv.isRetroactiveAddition).toBe(true);

    const sqlCalls: string[] = [];
    const r2Objects = new Map<string, string>();
    const fakeDb: MonitorD1Database = {
      prepare(query: string) {
        sqlCalls.push(query);
        return {
          bind() {
            return this;
          },
          async first() {
            return null;
          },
          async all() {
            return { results: [] };
          },
          async run() {
            return { success: true };
          },
        };
      },
    };
    const fakeBucket: MonitorR2Bucket = {
      async get(key) {
        const raw = r2Objects.get(key);
        if (!raw) return null;
        return { text: async () => raw, json: async <T>() => JSON.parse(raw) as T };
      },
      async put(key, value) {
        r2Objects.set(key, typeof value === 'string' ? value : '');
      },
    };

    await persistStaticAudit(fakeDb, fakeBucket, audit);
    expect(sqlCalls.some((q) => q.includes('INSERT OR IGNORE INTO feed_entries'))).toBe(true);
    expect(sqlCalls.some((q) => q.includes('INSERT OR IGNORE INTO operator_triage'))).toBe(true);

    const storedObj = await fakeBucket.get(audit.feedEntry.snapshot_r2_key);
    expect(storedObj).not.toBeNull();
    const parsedSnap = await storedObj!.json<SnapshotV1>();
    expect(parsedSnap.target.commitSha).toBe(SHA_1);
  });
});
