import { ARXIV_ID_RE } from '../../src/github/arxiv';
import { extractTexFromArxivPayload } from '../../src/github/tar-tex';
import { resolveReadOnlyGitHubToken } from './github-app';
import {
  handleGitHubOAuthCallback,
  handleGitHubOAuthStart,
  isGitHubOAuthConfigured,
} from './oauth';
import {
  handleVerifyDispatchEndpoint,
  handleVerifyProgressEndpoint,
  handleVerifyRecordEndpoint,
  handleVerifyStatusEndpoint,
  type VerifyEnv,
  type WorkerKvStore,
} from './verify';

export type { WorkerKvStore } from './verify';
export {
  isGitHubAppConfigured,
  pemToPkcs8Der,
  pkcs1ToPkcs8,
  resetGitHubAppTokenCache,
  signGitHubAppJwt,
} from './github-app';
export {
  createSessionToken,
  isGitHubOAuthConfigured,
  verifySessionToken,
} from './oauth';

export { DispatchPool } from './dispatch-pool';

export interface WorkerEnv extends VerifyEnv {
  /** Comma-separated allowed CORS origins (defaults to https://anrgusc.github.io + localhost). */
  ALLOWED_ORIGINS?: string;
}

export interface WorkerHandlerDeps {
  fetchImpl?: typeof fetch;
  cache?: {
    match(req: Request): Promise<Response | undefined>;
    put(req: Request, res: Response): Promise<void>;
  };
  kv?: WorkerKvStore;
  now?: () => Date;
}

const DEFAULT_ORIGINS = [
  'https://anrgusc.github.io',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

const ARXIV_USER_AGENT = 'cLEANsheet/1.0 (+https://github.com/ANRGUSC/cLEANsheet)';
const MAX_EPRINT_BYTES = 25 * 1024 * 1024;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9_.-]{1,120}$/;
const SAFE_REF_RE = /^[A-Za-z0-9_./-]{1,160}$/;
const SHA40_RE = /^[0-9a-f]{40}$/i;

function resolveCorsOrigin(request: Request, env: WorkerEnv): string | null {
  const origin = request.headers.get('Origin');
  if (!origin) return null;
  const allowed = env.ALLOWED_ORIGINS
    ? env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
    : DEFAULT_ORIGINS;
  return allowed.includes(origin) ? origin : null;
}

function makeJsonResponse(
  body: unknown,
  status: number,
  corsOrigin: string | null,
  cacheControl = 'no-store',
): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': cacheControl,
    Vary: 'Origin',
  };
  if (corsOrigin) {
    headers['Access-Control-Allow-Origin'] = corsOrigin;
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, X-Reviewer-Passcode';
  }
  return new Response(JSON.stringify(body), { status, headers });
}

/**
 * Extracts synthetic LaTeX theorem markers + plain text from an arXiv LaTeXML HTML5 page
 * (`ltx_theorem`, `ltx_lemma`, `ltx_proposition`, `ltx_corollary`) matching the survey's
 * `src/screen_math_structure.py` DOM heuristics.
 */
function extractSignalsFromArxivHtml5(html: string): string {
  const theoremClassRe =
    /<(?:div|section|article)\b[^>]*class="[^"]*\b(?:ltx_theorem|ltx_lemma|ltx_proposition|ltx_corollary)\b[^"]*"[^>]*>/gi;
  const theoremMatches = html.match(theoremClassRe) ?? [];
  const plainText = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const syntheticTheorems = theoremMatches
    .map((_, i) => `\\begin{theorem}HTML5 Theorem ${i + 1}\\end{theorem}`)
    .join('\n');

  // Keep a bounded plain-text tail for AI-disclosure / blueprint text matching
  return `${syntheticTheorems}\n${plainText.slice(0, 120_000)}`;
}

async function handleArxivEndpoint(
  arxivId: string,
  fetchFn: typeof fetch,
  corsOrigin: string | null,
): Promise<Response> {
  if (!ARXIV_ID_RE.test(arxivId)) {
    return makeJsonResponse({ error: 'Invalid arXiv identifier.' }, 400, corsOrigin);
  }

  // 1. Primary path: raw `e-print` source (preserves raw blueprint macros; figures stripped here)
  try {
    const eprintRes = await fetchFn(`https://arxiv.org/e-print/${encodeURIComponent(arxivId)}`, {
      headers: { 'User-Agent': ARXIV_USER_AGENT },
    });
    if (eprintRes.ok) {
      const contentLen = Number.parseInt(eprintRes.headers.get('content-length') ?? '0', 10);
      if (!contentLen || contentLen <= MAX_EPRINT_BYTES) {
        const bytes = new Uint8Array(await eprintRes.arrayBuffer());
        if (bytes.byteLength <= MAX_EPRINT_BYTES) {
          const extracted = extractTexFromArxivPayload(bytes, `${arxivId}.tex`);
          if (extracted.kind === 'tex' && Object.keys(extracted.texFiles).length > 0) {
            return makeJsonResponse(
              {
                arxivId,
                source: 'e-print',
                texFiles: extracted.texFiles,
              },
              200,
              corsOrigin,
              'public, max-age=86400',
            );
          }
        }
      }
    }
  } catch {
    // Fall through to HTML5 fallback
  }

  // 2. Fallback path: LaTeXML HTML5 (`https://arxiv.org/html/<id>`)
  try {
    const htmlRes = await fetchFn(`https://arxiv.org/html/${encodeURIComponent(arxivId)}`, {
      headers: { 'User-Agent': ARXIV_USER_AGENT },
    });
    if (htmlRes.ok) {
      const html = await htmlRes.text();
      const syntheticTex = extractSignalsFromArxivHtml5(html);
      return makeJsonResponse(
        {
          arxivId,
          source: 'html5',
          texFiles: { [`${arxivId}.html5.tex`]: syntheticTex },
          note: 'Extracted theorem structure from arXiv HTML5 fallback (raw .tex e-print unavailable).',
        },
        200,
        corsOrigin,
        'public, max-age=86400',
      );
    }
  } catch {
    // Fall through to PDF-only notice
  }

  return makeJsonResponse(
    {
      arxivId,
      source: 'pdf-only',
      texFiles: {},
      note: 'PDF-only arXiv submission (no LaTeX e-print or HTML5 source available).',
    },
    200,
    corsOrigin,
    'public, max-age=3600',
  );
}

async function handleGhTreeEndpoint(
  owner: string,
  repo: string,
  rawRef: string,
  env: WorkerEnv,
  fetchFn: typeof fetch,
  corsOrigin: string | null,
): Promise<Response> {
  if (!SAFE_SEGMENT_RE.test(owner) || !SAFE_SEGMENT_RE.test(repo) || !SAFE_REF_RE.test(rawRef)) {
    return makeJsonResponse({ error: 'Invalid GitHub repository parameters.' }, 400, corsOrigin);
  }

  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': ARXIV_USER_AGENT,
  };
  const ghToken = await resolveReadOnlyGitHubToken(env, fetchFn);
  if (ghToken) {
    headers['Authorization'] = `Bearer ${ghToken}`;
  }

  const metaRes = await fetchFn(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    { headers },
  );
  if (!metaRes.ok) {
    return makeJsonResponse({ error: `GitHub metadata HTTP ${metaRes.status}` }, metaRes.status, corsOrigin);
  }
  const meta = (await metaRes.json()) as {
    default_branch: string;
    private: boolean;
    license?: { spdx_id?: string | null } | null;
  };
  // Security guard: this public read-only NAT fallback must NEVER expose private repos.
  if (meta.private) {
    return makeJsonResponse({ error: 'Not found' }, 404, corsOrigin);
  }

  const ref = rawRef === 'HEAD' ? meta.default_branch : rawRef;
  let commitSha = ref;
  let defaultBranchHeadSha: string | undefined;

  if (!SHA40_RE.test(ref)) {
    const cRes = await fetchFn(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(ref)}`,
      { headers },
    );
    if (!cRes.ok) {
      return makeJsonResponse({ error: `Commit lookup HTTP ${cRes.status}` }, cRes.status, corsOrigin);
    }
    const cObj = (await cRes.json()) as { sha: string };
    commitSha = cObj.sha.toLowerCase();
    if (ref === meta.default_branch) {
      defaultBranchHeadSha = commitSha;
    }
  }

  const treeRes = await fetchFn(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${commitSha}?recursive=1`,
    { headers },
  );
  if (!treeRes.ok) {
    return makeJsonResponse({ error: `Tree lookup HTTP ${treeRes.status}` }, treeRes.status, corsOrigin);
  }
  const treeObj = (await treeRes.json()) as { tree: unknown[]; truncated?: boolean };

  return makeJsonResponse(
    {
      defaultBranch: meta.default_branch,
      licenseSpdx: meta.license?.spdx_id ?? null,
      commitSha,
      defaultBranchHeadSha,
      entries: treeObj.tree,
      truncated: Boolean(treeObj.truncated),
    },
    200,
    corsOrigin,
    'public, max-age=300',
  );
}

export async function handleWorkerRequest(
  request: Request,
  env: WorkerEnv,
  deps: WorkerHandlerDeps = {},
): Promise<Response> {
  const corsOrigin = resolveCorsOrigin(request, env);

  if (request.method === 'OPTIONS') {
    if (request.headers.get('Origin') && !corsOrigin) {
      return new Response('Forbidden origin', { status: 403 });
    }
    return new Response(null, {
      status: 204,
      headers: corsOrigin
        ? {
            'Access-Control-Allow-Origin': corsOrigin,
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Reviewer-Passcode',
            'Access-Control-Max-Age': '86400',
          }
        : {},
    });
  }

  if (request.headers.get('Origin') && !corsOrigin) {
    return makeJsonResponse({ error: 'Origin not allowed' }, 403, null);
  }

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const fetchFn: typeof fetch =
    deps.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  // --- v2 POST endpoints (never edge-cached) ---
  if (request.method === 'POST') {
    const verifyDeps = {
      fetchImpl: fetchFn,
      kv: deps.kv,
      now: deps.now,
      makeJsonResponse,
    };
    if (path === '/verify') {
      return handleVerifyDispatchEndpoint(request, env, verifyDeps, corsOrigin);
    }
    if (path === '/verify/progress') {
      return handleVerifyProgressEndpoint(request, env, verifyDeps, corsOrigin);
    }
    if (path === '/verify/record') {
      return handleVerifyRecordEndpoint(request, env, verifyDeps, corsOrigin);
    }
    return makeJsonResponse({ error: 'Not found' }, 404, corsOrigin);
  }

  if (request.method !== 'GET') {
    return makeJsonResponse({ error: 'Method not allowed' }, 405, corsOrigin);
  }

  if (path === '/' || path === '/health') {
    return makeJsonResponse(
      {
        ok: true,
        service: 'cleansheet-worker',
        oauthConfigured: isGitHubOAuthConfigured(env),
        endpoints: [
          '/arxiv/:id',
          '/gh-tree/:owner/:repo/:ref',
          '/verify/status/:owner/:repo/:sha',
          'POST /verify',
          'POST /verify/progress',
          'POST /verify/record',
          '/auth/github/start',
          '/auth/github/callback',
        ],
      },
      200,
      corsOrigin,
      'public, max-age=60',
    );
  }

  if (path === '/auth/github/start') {
    return handleGitHubOAuthStart(request, env, deps.now?.());
  }

  if (path === '/auth/github/callback') {
    return handleGitHubOAuthCallback(request, env, fetchFn, deps.now?.());
  }

  const verifyStatusMatch = path.match(/^\/verify\/status\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (verifyStatusMatch?.[1] && verifyStatusMatch[2] && verifyStatusMatch[3]) {
    return handleVerifyStatusEndpoint(
      decodeURIComponent(verifyStatusMatch[1]),
      decodeURIComponent(verifyStatusMatch[2]),
      decodeURIComponent(verifyStatusMatch[3]),
      url.searchParams.get('subdir') ?? undefined,
      env,
      {
        fetchImpl: fetchFn,
        kv: deps.kv,
        now: deps.now,
        makeJsonResponse,
      },
      corsOrigin,
      url.searchParams.get('comparator') === '1',
      url.searchParams.get('requireExportReplay') === '1',
    );
  }

  const edgeCache =
    deps.cache ??
    (typeof caches !== 'undefined' && 'default' in caches
      ? (caches as unknown as { default: WorkerHandlerDeps['cache'] }).default
      : undefined);

  const cacheKey = new Request(url.toString(), { method: 'GET' });
  if (edgeCache) {
    const cached = await edgeCache.match(cacheKey);
    if (cached) {
      const cloned = new Response(cached.body, cached);
      if (corsOrigin) cloned.headers.set('Access-Control-Allow-Origin', corsOrigin);
      return cloned;
    }
  }

  let response: Response;
  const arxivMatch = path.match(/^\/arxiv\/(.+)$/);
  const ghTreeMatch = path.match(/^\/gh-tree\/([^/]+)\/([^/]+)\/(.+)$/);

  if (arxivMatch?.[1]) {
    response = await handleArxivEndpoint(decodeURIComponent(arxivMatch[1]), fetchFn, corsOrigin);
  } else if (ghTreeMatch?.[1] && ghTreeMatch[2] && ghTreeMatch[3]) {
    response = await handleGhTreeEndpoint(
      decodeURIComponent(ghTreeMatch[1]),
      decodeURIComponent(ghTreeMatch[2]),
      decodeURIComponent(ghTreeMatch[3]),
      env,
      fetchFn,
      corsOrigin,
    );
  } else {
    return makeJsonResponse({ error: 'Not found' }, 404, corsOrigin);
  }

  if (edgeCache && response.ok) {
    await edgeCache.put(cacheKey, response.clone());
  }

  return response;
}

export default {
  fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handleWorkerRequest(request, env);
  },
};
