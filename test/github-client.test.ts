import { describe, expect, it } from 'vitest';
import { analyzeSnapshot } from '../src/core';
import { MemoryBlobCache } from '../src/github/cache';
import { fetchGithubRepoSnapshot, ScanError } from '../src/github/client';

const SHA = 'abcdef0123456789abcdef0123456789abcdef01';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('Hybrid GitHub fetcher (REST + raw.githubusercontent.com + Worker NAT fallback)', () => {
  it('fetches a public Lean repo in <= 3 REST calls and reads blobs from raw.githubusercontent.com', async () => {
    const restCalls: string[] = [];
    const rawCalls: string[] = [];

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('https://api.github.com/')) {
        restCalls.push(url);
        if (url.endsWith('/repos/org/lean-demo')) {
          return jsonResponse({
            default_branch: 'main',
            private: false,
            license: { spdx_id: 'MIT' },
          });
        }
        if (url.endsWith('/commits/main')) {
          return jsonResponse({ sha: SHA });
        }
        if (url.includes('/git/trees/')) {
          return jsonResponse({
            truncated: false,
            tree: [
              { path: 'lean-toolchain', type: 'blob', sha: '1', size: 25 },
              { path: 'lakefile.toml', type: 'blob', sha: '2', size: 80 },
              { path: 'Demo/Main #1.lean', type: 'blob', sha: '3', size: 120 },
              { path: '.github/workflows/ci.yml', type: 'blob', sha: '4', size: 60 },
            ],
          });
        }
      }

      if (url.startsWith('https://raw.githubusercontent.com/')) {
        rawCalls.push(url);
        if (url.endsWith('/lean-toolchain')) return new Response('leanprover/lean4:v4.14.0\n');
        if (url.endsWith('/lakefile.toml')) {
          return new Response('name = "demo"\n[[lean_lib]]\nname = "Demo"\n');
        }
        if (url.endsWith('/Demo/Main%20%231.lean')) {
          return new Response('theorem ok : True := trivial\n#print axioms ok\n');
        }
        if (url.endsWith('/.github/workflows/ci.yml')) {
          return new Response('on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build\n');
        }
      }

      return new Response('Not found', { status: 404 });
    };

    const snapshot = await fetchGithubRepoSnapshot({
      repoInput: 'https://github.com/org/lean-demo',
      cache: new MemoryBlobCache(),
      fetchImpl: mockFetch,
    });

    expect(restCalls).toHaveLength(3);
    expect(rawCalls).toHaveLength(4);
    expect(rawCalls.some((u) => u.includes('Main%20%231.lean'))).toBe(true);
    expect(snapshot.commitSha).toBe(SHA);

    const report = analyzeSnapshot(snapshot, '2026-11-28T00:00:00.000Z');
    expect(report.summary.tier).toBe('Gold');
  });

  it('automatically falls back to Cloudflare Worker /gh-tree on unauthenticated GitHub 403 NAT exhaustion', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('https://api.github.com/')) {
        return jsonResponse(
          { message: 'API rate limit exceeded' },
          403,
          { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000' },
        );
      }
      if (url.startsWith('https://worker.example.workers.dev/gh-tree/org/nat-repo/')) {
        return jsonResponse({
          defaultBranch: 'main',
          licenseSpdx: 'BSD-3-Clause',
          commitSha: SHA,
          defaultBranchHeadSha: SHA,
          truncated: false,
          entries: [
            { path: 'lean-toolchain', type: 'blob', sha: '1', size: 25 },
            { path: 'lakefile.toml', type: 'blob', sha: '2', size: 60 },
            { path: 'Main.lean', type: 'blob', sha: '3', size: 40 },
          ],
        });
      }
      if (url.startsWith('https://raw.githubusercontent.com/')) {
        if (url.endsWith('/lean-toolchain')) return new Response('leanprover/lean4:v4.14.0\n');
        if (url.endsWith('/lakefile.toml')) return new Response('name = "nat"\n');
        if (url.endsWith('/Main.lean')) return new Response('theorem t : True := trivial\n');
      }
      return new Response('Not found', { status: 404 });
    };

    const snapshot = await fetchGithubRepoSnapshot({
      repoInput: 'org/nat-repo',
      workerUrl: 'https://worker.example.workers.dev',
      cache: new MemoryBlobCache(),
      fetchImpl: mockFetch,
    });

    expect(snapshot.commitSha).toBe(SHA);
    expect(snapshot.files['Main.lean']).toContain('theorem t');
  });

  it('records failed raw blob fetches as failedFetches (triggering Incomplete Scan guard)', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/repos/org/partial')) {
        return jsonResponse({ default_branch: 'main', private: false });
      }
      if (url.endsWith('/commits/main')) {
        return jsonResponse({ sha: SHA });
      }
      if (url.includes('/git/trees/')) {
        return jsonResponse({
          truncated: false,
          tree: [
            { path: 'lean-toolchain', type: 'blob', sha: '1', size: 25 },
            { path: 'lakefile.toml', type: 'blob', sha: '2', size: 40 },
            { path: 'A.lean', type: 'blob', sha: '3', size: 40 },
            { path: 'B.lean', type: 'blob', sha: '4', size: 40 },
          ],
        });
      }
      if (url.endsWith('/B.lean')) return new Response('Forbidden', { status: 403 });
      return new Response('theorem t : True := trivial\n');
    };

    const snapshot = await fetchGithubRepoSnapshot({
      repoInput: 'org/partial',
      cache: new MemoryBlobCache(),
      fetchImpl: mockFetch,
    });

    expect(snapshot.failedFetches).toEqual([{ path: 'B.lean', reason: 'HTTP 403' }]);
  });

  it('throws BUDGET_EXCEEDED with candidateSubdirs before downloading blobs on huge monorepos', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/repos/org/huge')) {
        return jsonResponse({ default_branch: 'main', private: false });
      }
      if (url.endsWith('/commits/main')) {
        return jsonResponse({ sha: SHA });
      }
      if (url.includes('/git/trees/')) {
        return jsonResponse({
          truncated: false,
          tree: [
            { path: 'pkg1/lakefile.toml', type: 'blob', sha: '0', size: 50 },
            ...Array.from({ length: 15 }, (_, i) => ({
              path: `pkg1/F${i}.lean`,
              type: 'blob',
              sha: `s${i}`,
              size: 1000,
            })),
          ],
        });
      }
      throw new Error(`Should not fetch raw file: ${url}`);
    };

    await expect(
      fetchGithubRepoSnapshot({
        repoInput: 'org/huge',
        cache: new MemoryBlobCache(),
        budget: {
          softMaxLeanFiles: 10,
          softMaxBytes: 1_000_000,
          hardMaxLeanFiles: 100,
          hardMaxBytes: 10_000_000,
          maxSingleFileBytes: 1_000_000,
        },
        fetchImpl: mockFetch,
      }),
    ).rejects.toMatchObject<Partial<ScanError>>({
      code: 'BUDGET_EXCEEDED',
      ownedLeanCount: 15,
    });
  });
});
