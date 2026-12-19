import type { BrowserContext, Route } from '@playwright/test';

export const WORKER_ORIGIN = 'https://cleansheet-e2e.workers.dev';
export const LOCAL_ORIGIN = 'http://127.0.0.1:4173';

export interface MockRepoSpec {
  owner: string;
  repo: string;
  defaultBranch?: string;
  private?: boolean;
  licenseSpdx?: string | null;
  /** Map of ref name (e.g. "main") -> 40-char commit SHA */
  refs: Record<string, string>;
  /** Map of commit SHA -> map of POSIX path -> UTF-8 file contents */
  commits: Record<string, Record<string, string>>;
  /** Optional synthetic tree entries (e.g. 405 files for monorepo budget tests) */
  extraTreeEntries?: Record<string, Array<{ path: string; size?: number }>>;
}

export interface MockNetworkOptions {
  repos?: MockRepoSpec[];
  /** Simulate GitHub REST API 403 rate limit on all api.github.com calls */
  rateLimitGithub?: {
    resetEpoch: number;
  };
  /** Control mocked Cloudflare Worker behavior */
  worker?: {
    /** Return 503 for /gh-tree/* */
    failGhTree?: boolean;
    /** Map arXiv ID -> response payload */
    arxiv?: Record<
      string,
      {
        source: 'e-print' | 'html' | 'pdf-only';
        texFiles: Record<string, string>;
        note?: string;
      }
    >;
    /** Map `${owner}/${repo}@${sha}` -> cached /verify/status response */
    verifyStatus?: Record<string, unknown>;
    /** Custom POST /verify response */
    verifyDispatch?: {
      status: number;
      body: unknown;
    };
  };
  /** Accept POST /repos/<fork>/actions/workflows/cleansheet-verify.yml/dispatches */
  allowReviewerForkDispatch?: boolean;
}

export interface NetworkAuditLog {
  githubApiCalls: string[];
  rawGithubCalls: string[];
  workerCalls: string[];
  unauthorizedExternalCalls: string[];
}

function jsonHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    ...extra,
  };
}

function buildTreeForCommit(
  spec: MockRepoSpec,
  sha: string,
): Array<{ path: string; type: 'blob'; sha: string; size: number }> {
  const files = spec.commits[sha] ?? {};
  const entries: Array<{ path: string; type: 'blob'; sha: string; size: number }> = Object.entries(
    files,
  ).map(([path, content], i) => ({
    path,
    type: 'blob',
    sha: `b${String(i).padStart(39, '0')}`,
    size: Buffer.byteLength(content, 'utf8'),
  }));

  const extra = spec.extraTreeEntries?.[sha] ?? [];
  for (let i = 0; i < extra.length; i++) {
    const item = extra[i]!;
    entries.push({
      path: item.path,
      type: 'blob',
      sha: `e${String(i).padStart(39, '0')}`,
      size: item.size ?? 120,
    });
  }
  return entries;
}

export async function installMockNetwork(
  context: BrowserContext,
  options: MockNetworkOptions = {},
): Promise<NetworkAuditLog> {
  const log: NetworkAuditLog = {
    githubApiCalls: [],
    rawGithubCalls: [],
    workerCalls: [],
    unauthorizedExternalCalls: [],
  };

  const repoMap = new Map<string, MockRepoSpec>();
  for (const r of options.repos ?? []) {
    repoMap.set(`${r.owner}/${r.repo}`.toLowerCase(), r);
  }

  const findRepo = (owner: string, repo: string): MockRepoSpec | undefined =>
    repoMap.get(`${owner}/${repo}`.toLowerCase());

  const handleRoute = async (route: Route): Promise<void> => {
    const reqUrl = route.request().url();
    const url = new URL(reqUrl);

    // 1. Always allow local app origin + blob/data URLs (e.g. JSON download blobs)
    if (url.origin === LOCAL_ORIGIN || url.protocol === 'blob:' || url.protocol === 'data:') {
      await route.continue();
      return;
    }

    // 2. Mocked GitHub REST API
    if (url.origin === 'https://api.github.com') {
      log.githubApiCalls.push(reqUrl);

      if (options.rateLimitGithub) {
        await route.fulfill({
          status: 403,
          headers: jsonHeaders({
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(options.rateLimitGithub.resetEpoch),
            'access-control-expose-headers': 'x-ratelimit-remaining, x-ratelimit-reset',
          }),
          body: JSON.stringify({ message: 'API rate limit exceeded' }),
        });
        return;
      }

      const repoMatch = /^\/repos\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (repoMatch) {
        const spec = findRepo(decodeURIComponent(repoMatch[1]!), decodeURIComponent(repoMatch[2]!));
        if (!spec) {
          await route.fulfill({ status: 404, headers: jsonHeaders(), body: JSON.stringify({ message: 'Not Found' }) });
          return;
        }
        await route.fulfill({
          status: 200,
          headers: jsonHeaders(),
          body: JSON.stringify({
            default_branch: spec.defaultBranch ?? 'main',
            private: Boolean(spec.private),
            license: spec.licenseSpdx ? { spdx_id: spec.licenseSpdx } : null,
          }),
        });
        return;
      }

      const commitMatch = /^\/repos\/([^/]+)\/([^/]+)\/commits\/(.+)$/.exec(url.pathname);
      if (commitMatch) {
        const spec = findRepo(decodeURIComponent(commitMatch[1]!), decodeURIComponent(commitMatch[2]!));
        const ref = decodeURIComponent(commitMatch[3]!);
        const sha = spec?.refs[ref] ?? (spec?.commits[ref] ? ref : undefined);
        if (!spec || !sha) {
          await route.fulfill({ status: 404, headers: jsonHeaders(), body: JSON.stringify({ message: 'Not Found' }) });
          return;
        }
        await route.fulfill({
          status: 200,
          headers: jsonHeaders(),
          body: JSON.stringify({ sha }),
        });
        return;
      }

      const treeMatch = /^\/repos\/([^/]+)\/([^/]+)\/git\/trees\/([^/]+)$/.exec(url.pathname);
      if (treeMatch) {
        const spec = findRepo(decodeURIComponent(treeMatch[1]!), decodeURIComponent(treeMatch[2]!));
        const sha = decodeURIComponent(treeMatch[3]!);
        if (!spec || (!spec.commits[sha] && !spec.extraTreeEntries?.[sha])) {
          await route.fulfill({ status: 404, headers: jsonHeaders(), body: JSON.stringify({ message: 'Not Found' }) });
          return;
        }
        await route.fulfill({
          status: 200,
          headers: jsonHeaders(),
          body: JSON.stringify({
            sha,
            truncated: false,
            tree: buildTreeForCommit(spec, sha),
          }),
        });
        return;
      }

      if (
        options.allowReviewerForkDispatch &&
        route.request().method() === 'POST' &&
        /^\/repos\/[^/]+\/[^/]+\/actions\/workflows\/cleansheet-verify\.yml\/dispatches$/.test(
          url.pathname,
        )
      ) {
        await route.fulfill({
          status: 204,
          headers: { 'access-control-allow-origin': '*' },
          body: '',
        });
        return;
      }

      await route.fulfill({ status: 404, headers: jsonHeaders(), body: JSON.stringify({ message: 'Unhandled GitHub API route' }) });
      return;
    }

    // 3. Mocked raw.githubusercontent.com
    if (url.origin === 'https://raw.githubusercontent.com') {
      log.rawGithubCalls.push(reqUrl);
      const parts = url.pathname.replace(/^\/+/, '').split('/');
      if (parts.length >= 4) {
        const owner = decodeURIComponent(parts[0]!);
        const repo = decodeURIComponent(parts[1]!);
        const sha = decodeURIComponent(parts[2]!);
        const filePath = parts.slice(3).map(decodeURIComponent).join('/');
        const spec = findRepo(owner, repo);
        const content = spec?.commits[sha]?.[filePath];
        if (content !== undefined) {
          await route.fulfill({
            status: 200,
            headers: {
              'content-type': 'text/plain; charset=utf-8',
              'access-control-allow-origin': '*',
            },
            body: content,
          });
          return;
        }
      }
      await route.fulfill({
        status: 404,
        headers: { 'access-control-allow-origin': '*' },
        body: 'Not Found',
      });
      return;
    }

    // 4. Mocked Cloudflare Worker
    if (url.origin === WORKER_ORIGIN) {
      log.workerCalls.push(reqUrl);

      const ghTreeMatch = /^\/gh-tree\/([^/]+)\/([^/]+)\/(.+)$/.exec(url.pathname);
      if (ghTreeMatch) {
        if (options.worker?.failGhTree) {
          await route.fulfill({
            status: 503,
            headers: jsonHeaders(),
            body: JSON.stringify({ error: 'Worker fallback unavailable' }),
          });
          return;
        }
        const owner = decodeURIComponent(ghTreeMatch[1]!);
        const repo = decodeURIComponent(ghTreeMatch[2]!);
        const ref = decodeURIComponent(ghTreeMatch[3]!);
        const spec = findRepo(owner, repo);
        const defaultBranch = spec?.defaultBranch ?? 'main';
        const effectiveRef = ref === 'HEAD' ? defaultBranch : ref;
        const sha = spec?.refs[effectiveRef] ?? (spec?.commits[effectiveRef] ? effectiveRef : undefined);
        if (!spec || !sha) {
          await route.fulfill({ status: 404, headers: jsonHeaders(), body: JSON.stringify({ error: 'Not found' }) });
          return;
        }
        await route.fulfill({
          status: 200,
          headers: jsonHeaders(),
          body: JSON.stringify({
            defaultBranch,
            licenseSpdx: spec.licenseSpdx ?? null,
            commitSha: sha,
            defaultBranchHeadSha: spec.refs[defaultBranch] ?? sha,
            entries: buildTreeForCommit(spec, sha),
            truncated: false,
          }),
        });
        return;
      }

      const arxivMatch = /^\/arxiv\/([^/]+)$/.exec(url.pathname);
      if (arxivMatch) {
        const arxivId = decodeURIComponent(arxivMatch[1]!);
        const payload = options.worker?.arxiv?.[arxivId];
        if (!payload) {
          await route.fulfill({ status: 404, headers: jsonHeaders(), body: JSON.stringify({ error: 'arXiv not found' }) });
          return;
        }
        await route.fulfill({
          status: 200,
          headers: jsonHeaders(),
          body: JSON.stringify(payload),
        });
        return;
      }

      const verifyStatusMatch = /^\/verify\/status\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (verifyStatusMatch) {
        const key = `${decodeURIComponent(verifyStatusMatch[1]!)}/${decodeURIComponent(verifyStatusMatch[2]!)}@${decodeURIComponent(verifyStatusMatch[3]!)}`;
        const custom = options.worker?.verifyStatus?.[key];
        await route.fulfill({
          status: 200,
          headers: jsonHeaders(),
          body: JSON.stringify(
            custom ?? { status: 'not_found', cached: false, poolConfigured: true },
          ),
        });
        return;
      }

      if (url.pathname === '/verify' && route.request().method() === 'POST') {
        const custom = options.worker?.verifyDispatch ?? {
          status: 202,
          body: {
            status: 'queued',
            cached: false,
            actionsUrl: 'https://github.com/ANRGUSC/cLEANsheet/actions/workflows/verify.yml',
          },
        };
        await route.fulfill({
          status: custom.status,
          headers: jsonHeaders(),
          body: JSON.stringify(custom.body),
        });
        return;
      }

      await route.fulfill({ status: 404, headers: jsonHeaders(), body: JSON.stringify({ error: 'Unknown worker endpoint' }) });
      return;
    }

    // 5. Block and record ANY unauthorized external request
    log.unauthorizedExternalCalls.push(reqUrl);
    await route.abort('blockedbyclient');
  };

  await context.route('**/*', handleRoute);
  return log;
}
