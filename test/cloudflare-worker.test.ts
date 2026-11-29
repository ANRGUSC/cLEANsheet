import { describe, expect, it } from 'vitest';
import { gzipSync, strToU8 } from 'fflate';
import { handleWorkerRequest } from '../cloudflare-worker/src/index';

describe('Stateless Cloudflare Worker (/arxiv/:id and /gh-tree)', () => {
  it('enforces strict CORS origin allowlist', async () => {
    const badReq = new Request('https://worker.dev/health', {
      headers: { Origin: 'https://evil.example.com' },
    });
    const badRes = await handleWorkerRequest(badReq, {});
    expect(badRes.status).toBe(403);

    const okReq = new Request('https://worker.dev/health', {
      headers: { Origin: 'https://anrgusc.github.io' },
    });
    const okRes = await handleWorkerRequest(okReq, {});
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('Access-Control-Allow-Origin')).toBe('https://anrgusc.github.io');
  });

  it('fetches e-print raw .tex first (preserving blueprint macros) and falls back to HTML5', async () => {
    const singleTexGz = gzipSync(
      strToU8('\\documentclass{article}\\begin{theorem}\\inputleannode{Opt.main}\\end{theorem}'),
    );

    const req1 = new Request('https://worker.dev/arxiv/2611.18455', {
      headers: { Origin: 'https://anrgusc.github.io' },
    });
    const res1 = await handleWorkerRequest(
      req1,
      {},
      {
        fetchImpl: async (url) => {
          expect(url).toBe('https://arxiv.org/e-print/2611.18455');
          return new Response(singleTexGz, { status: 200 });
        },
      },
    );
    expect(res1.status).toBe(200);
    expect(res1.headers.get('Cache-Control')).toContain('max-age=86400');
    const body1 = (await res1.json()) as { source: string; texFiles: Record<string, string> };
    expect(body1.source).toBe('e-print');
    expect(body1.texFiles['2611.18455.tex']).toContain('\\inputleannode{Opt.main}');

    // HTML5 fallback when e-print returns PDF-only
    const req2 = new Request('https://worker.dev/arxiv/2611.99999');
    const res2 = await handleWorkerRequest(
      req2,
      {},
      {
        fetchImpl: async (url) => {
          if (String(url).includes('/e-print/')) {
            return new Response(strToU8('%PDF-1.7'), { status: 200 });
          }
          return new Response(
            '<div class="ltx_theorem">Theorem 1</div><p>Assisted by Claude.</p>',
            { status: 200 },
          );
        },
      },
    );
    const body2 = (await res2.json()) as { source: string; texFiles: Record<string, string> };
    expect(body2.source).toBe('html5');
    expect(Object.values(body2.texFiles)[0]).toContain('\\begin{theorem}');
    expect(Object.values(body2.texFiles)[0]).toContain('Claude');
  });

  it('serves /gh-tree for public repos with 5-min cache and blocks private repos', async () => {
    const sha = 'c'.repeat(40);
    const mockFetch: typeof fetch = async (url) => {
      const s = String(url);
      if (s.endsWith('/repos/org/priv')) {
        return new Response(JSON.stringify({ default_branch: 'main', private: true }), {
          status: 200,
        });
      }
      if (s.endsWith('/repos/org/pub')) {
        return new Response(
          JSON.stringify({ default_branch: 'main', private: false, license: { spdx_id: 'MIT' } }),
          { status: 200 },
        );
      }
      if (s.endsWith('/commits/main')) {
        return new Response(JSON.stringify({ sha }), { status: 200 });
      }
      if (s.includes('/git/trees/')) {
        return new Response(
          JSON.stringify({ truncated: false, tree: [{ path: 'Main.lean', type: 'blob', sha: '1' }] }),
          { status: 200 },
        );
      }
      return new Response('Not found', { status: 404 });
    };

    const privRes = await handleWorkerRequest(
      new Request('https://worker.dev/gh-tree/org/priv/HEAD'),
      {},
      { fetchImpl: mockFetch },
    );
    expect(privRes.status).toBe(404);

    const pubRes = await handleWorkerRequest(
      new Request('https://worker.dev/gh-tree/org/pub/HEAD'),
      {},
      { fetchImpl: mockFetch },
    );
    expect(pubRes.status).toBe(200);
    expect(pubRes.headers.get('Cache-Control')).toContain('max-age=300');
    const data = (await pubRes.json()) as { commitSha: string; entries: unknown[] };
    expect(data.commitSha).toBe(sha);
    expect(data.entries).toHaveLength(1);
  });
});
