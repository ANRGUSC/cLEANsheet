import { normalizePosixPath } from '../core/scope';
import type { RepoSnapshot } from '../core/types';
import {
  DEFAULT_FETCH_BUDGET,
  planTreeFetch,
  type CandidateSubdir,
  type FetchBudgetConfig,
  type GitTreeEntry,
} from './budget';
import {
  IndexedDbBlobCache,
  makeBlobCacheKey,
  makeTreeCacheKey,
  type BlobCache,
} from './cache';
import { disambiguateTreeRefAndSubdir, parseGithubInput } from './url-parser';

export type ScanErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'RATE_LIMITED'
  | 'BUDGET_EXCEEDED'
  | 'NETWORK_ERROR'
  | 'ABORTED';

export class ScanError extends Error {
  readonly code: ScanErrorCode;
  readonly rateLimitResetEpoch?: number;
  readonly candidateSubdirs?: CandidateSubdir[];
  readonly ownedLeanCount?: number;
  readonly ownedLeanBytes?: number;

  constructor(
    code: ScanErrorCode,
    message: string,
    extra: {
      rateLimitResetEpoch?: number;
      candidateSubdirs?: CandidateSubdir[];
      ownedLeanCount?: number;
      ownedLeanBytes?: number;
    } = {},
  ) {
    super(message);
    this.name = 'ScanError';
    this.code = code;
    this.rateLimitResetEpoch = extra.rateLimitResetEpoch;
    this.candidateSubdirs = extra.candidateSubdirs;
    this.ownedLeanCount = extra.ownedLeanCount;
    this.ownedLeanBytes = extra.ownedLeanBytes;
  }
}

export interface FetchProgress {
  phase: 'metadata' | 'resolve_sha' | 'tree' | 'blobs' | 'complete';
  completed: number;
  total: number;
  message: string;
}

export interface FetchGithubRepoOptions {
  repoInput: string;
  ref?: string;
  subdir?: string;
  companionTexPath?: string;
  arxivId?: string;
  /** Transient in-memory GitHub PAT (never persisted or logged). */
  pat?: string;
  /** Optional Cloudflare Worker base URL for NAT 403 fallback. */
  workerUrl?: string;
  /** Allow proceeding past soft budget (still enforces hard ceiling). */
  allowOverSoftBudget?: boolean;
  budget?: FetchBudgetConfig;
  cache?: BlobCache;
  concurrency?: number;
  signal?: AbortSignal;
  onProgress?: (progress: FetchProgress) => void;
  /** Injectable fetch function for deterministic unit testing. */
  fetchImpl?: typeof fetch;
}

const SHA40_RE = /^[0-9a-f]{40}$/i;
const GITHUB_API = 'https://api.github.com';
const RAW_GITHUB = 'https://raw.githubusercontent.com';

interface GithubRepoMeta {
  default_branch: string;
  private: boolean;
  license?: { spdx_id?: string | null } | null;
}

interface WorkerGhTreePayload {
  defaultBranch: string;
  licenseSpdx: string | null;
  commitSha: string;
  defaultBranchHeadSha?: string;
  entries: GitTreeEntry[];
  truncated: boolean;
}

function encodePathSegments(path: string): string {
  return normalizePosixPath(path)
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function buildRestHeaders(pat?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (pat) {
    headers['Authorization'] = `Bearer ${pat}`;
  }
  return headers;
}

function checkRateLimitError(res: Response): ScanError | null {
  const remaining = res.headers.get('x-ratelimit-remaining');
  if (res.status === 403 && remaining === '0') {
    const resetRaw = res.headers.get('x-ratelimit-reset');
    const resetEpoch = resetRaw ? Number.parseInt(resetRaw, 10) : undefined;
    return new ScanError(
      'RATE_LIMITED',
      'GitHub API rate limit exceeded (60 req/hr unauthenticated). Add a temporary read-only PAT or retry after reset.',
      { rateLimitResetEpoch: Number.isFinite(resetEpoch) ? resetEpoch : undefined },
    );
  }
  if (res.status === 429) {
    return new ScanError('RATE_LIMITED', 'GitHub API rate limited this request (HTTP 429).');
  }
  return null;
}

async function fetchJson<T>(
  fetchFn: typeof fetch,
  url: string,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<T> {
  let res: Response;
  try {
    res = await fetchFn(url, { headers, signal });
  } catch (err) {
    if (signal?.aborted) {
      throw new ScanError('ABORTED', 'Scan cancelled.');
    }
    throw new ScanError(
      'NETWORK_ERROR',
      `Network error contacting GitHub: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const rateErr = checkRateLimitError(res);
  if (rateErr) throw rateErr;

  if (res.status === 404) {
    throw new ScanError(
      'NOT_FOUND',
      'Repository, branch, or commit not found (or repository is private without a PAT).',
    );
  }
  if (!res.ok) {
    throw new ScanError('NETWORK_ERROR', `GitHub API returned HTTP ${res.status} for ${url}.`);
  }
  return (await res.json()) as T;
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => resolve(), ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new ScanError('ABORTED', 'Scan cancelled.'));
      },
      { once: true },
    );
  });
}

async function fetchRawWithRetry(
  fetchFn: typeof fetch,
  url: string,
  signal?: AbortSignal,
  maxAttempts = 3,
): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal?.aborted) {
      throw new ScanError('ABORTED', 'Scan cancelled.');
    }
    try {
      const res = await fetchFn(url, { signal });
      if (res.ok) {
        return { ok: true, text: await res.text() };
      }
      if ((res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
        const backoff = 250 * 2 ** (attempt - 1);
        await sleep(backoff, signal);
        continue;
      }
      return { ok: false, reason: `HTTP ${res.status}` };
    } catch (err) {
      if (signal?.aborted) {
        throw new ScanError('ABORTED', 'Scan cancelled.');
      }
      if (attempt < maxAttempts) {
        await sleep(250 * 2 ** (attempt - 1), signal);
        continue;
      }
      return {
        ok: false,
        reason: err instanceof Error ? err.message : 'Network error',
      };
    }
  }
  return { ok: false, reason: 'Exceeded retries' };
}

async function fetchSubtreeFallback(
  fetchFn: typeof fetch,
  owner: string,
  repo: string,
  commitSha: string,
  subdir: string | undefined,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<GitTreeEntry[]> {
  const collected: GitTreeEntry[] = [];

  // Always fetch root non-recursively to discover root lean-toolchain, lakefile, README, .github
  const rootTree = await fetchJson<{ tree: GitTreeEntry[] }>(
    fetchFn,
    `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${commitSha}`,
    headers,
    signal,
  );
  collected.push(...rootTree.tree.filter((e) => e.type === 'blob'));

  // Inspect .github/workflows if present at root
  const ghDir = rootTree.tree.find((e) => e.type === 'tree' && e.path === '.github');
  if (ghDir) {
    const ghTree = await fetchJson<{ tree: GitTreeEntry[] }>(
      fetchFn,
      `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${ghDir.sha}?recursive=1`,
      headers,
      signal,
    );
    for (const e of ghTree.tree) {
      if (e.type === 'blob') {
        collected.push({ ...e, path: `.github/${e.path}` });
      }
    }
  }

  // If subdir is specified, walk down to it non-recursively, then fetch that subtree recursively
  if (subdir) {
    const parts = normalizePosixPath(subdir).split('/').filter(Boolean);
    let curTree = rootTree.tree;
    let targetSha: string | undefined;
    let builtPrefix = '';

    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i]!;
      const nextNode = curTree.find((e) => e.type === 'tree' && e.path === seg);
      if (!nextNode) {
        targetSha = undefined;
        break;
      }
      builtPrefix = builtPrefix ? `${builtPrefix}/${seg}` : seg;
      if (i === parts.length - 1) {
        targetSha = nextNode.sha;
      } else {
        const sub = await fetchJson<{ tree: GitTreeEntry[] }>(
          fetchFn,
          `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${nextNode.sha}`,
          headers,
          signal,
        );
        // Also collect ancestor build/README files along the path
        for (const e of sub.tree) {
          if (e.type === 'blob') {
            collected.push({ ...e, path: `${builtPrefix}/${e.path}` });
          }
        }
        curTree = sub.tree;
      }
    }

    if (targetSha) {
      const subRec = await fetchJson<{ tree: GitTreeEntry[] }>(
        fetchFn,
        `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${targetSha}?recursive=1`,
        headers,
        signal,
      );
      for (const e of subRec.tree) {
        if (e.type === 'blob') {
          collected.push({ ...e, path: `${builtPrefix}/${e.path}` });
        }
      }
    }
  }

  // Deduplicate by path
  const byPath = new Map<string, GitTreeEntry>();
  for (const e of collected) {
    byPath.set(e.path, e);
  }
  return Array.from(byPath.values());
}

async function fetchFilesViaGraphql(
  fetchFn: typeof fetch,
  owner: string,
  repo: string,
  commitSha: string,
  paths: string[],
  pat: string,
  signal?: AbortSignal,
  onOneDone?: () => void,
): Promise<{
  files: Record<string, string>;
  failed: Array<{ path: string; reason: string }>;
}> {
  const files: Record<string, string> = {};
  const failed: Array<{ path: string; reason: string }> = [];
  const batchSize = 40;

  for (let i = 0; i < paths.length; i += batchSize) {
    if (signal?.aborted) throw new ScanError('ABORTED', 'Scan cancelled.');
    const batch = paths.slice(i, i + batchSize);
    const fields = batch
      .map((p, idx) => {
        const expr = JSON.stringify(`${commitSha}:${p}`);
        return `f${idx}: object(expression: ${expr}) { ... on Blob { text } }`;
      })
      .join('\n');
    const query = `query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { ${fields} } }`;

    try {
      const res = await fetchFn(`${GITHUB_API}/graphql`, {
        method: 'POST',
        headers: {
          ...buildRestHeaders(pat),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ query, variables: { owner, repo } }),
        signal,
      });
      const rateErr = checkRateLimitError(res);
      if (rateErr) throw rateErr;
      if (!res.ok) {
        for (const p of batch) {
          failed.push({ path: p, reason: `GraphQL HTTP ${res.status}` });
          onOneDone?.();
        }
        continue;
      }
      const payload = (await res.json()) as {
        data?: { repository?: Record<string, { text?: string | null } | null> };
      };
      const repoData = payload.data?.repository ?? {};
      for (let idx = 0; idx < batch.length; idx++) {
        const p = batch[idx]!;
        const blob = repoData[`f${idx}`];
        if (blob && typeof blob.text === 'string') {
          files[p] = blob.text;
        } else {
          failed.push({ path: p, reason: 'Binary or unreadable blob' });
        }
        onOneDone?.();
      }
    } catch (err) {
      if (err instanceof ScanError) throw err;
      for (const p of batch) {
        failed.push({
          path: p,
          reason: err instanceof Error ? err.message : 'GraphQL network error',
        });
        onOneDone?.();
      }
    }
  }

  return { files, failed };
}

/**
 * Fetches a GitHub repository snapshot using the Hybrid REST + `raw.githubusercontent.com`
 * pipeline (spending ≤ 3 REST API calls on public repos, with automatic Cloudflare Worker
 * read-only fallback on unauthenticated 403 and batched GraphQL for private PAT repos).
 */
export async function fetchGithubRepoSnapshot(
  options: FetchGithubRepoOptions,
): Promise<RepoSnapshot> {
  const fetchFn = options.fetchImpl ?? fetch;
  const cache = options.cache ?? new IndexedDbBlobCache();
  const budget = options.budget ?? DEFAULT_FETCH_BUDGET;
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 6, 12));
  const signal = options.signal;

  let parsed;
  try {
    parsed = parseGithubInput(options.repoInput);
  } catch (err) {
    throw new ScanError(
      'INVALID_INPUT',
      err instanceof Error ? err.message : 'Invalid GitHub repository URL.',
    );
  }

  const owner = parsed.owner;
  const repo = parsed.repo;
  let requestedRef = options.ref?.trim() || parsed.ref;
  let subdir = options.subdir?.trim() || parsed.subdir;
  const headers = buildRestHeaders(options.pat);

  let defaultBranch = 'main';
  let isPrivate = false;
  let licenseSpdx: string | null = null;
  let commitSha = '';
  let defaultBranchHeadSha: string | undefined;
  let entries: GitTreeEntry[] = [];

  const reportProgress = (
    phase: FetchProgress['phase'],
    completed: number,
    total: number,
    message: string,
  ) => {
    options.onProgress?.({ phase, completed, total, message });
  };

  const tryWorkerTreeFallback = async (refToLoad: string): Promise<boolean> => {
    if (!options.workerUrl || options.pat) return false;
    const base = options.workerUrl.replace(/\/+$/, '');
    const url = `${base}/gh-tree/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(refToLoad || 'HEAD')}`;
    try {
      const res = await fetchFn(url, { signal });
      if (!res.ok) return false;
      const data = (await res.json()) as WorkerGhTreePayload;
      defaultBranch = data.defaultBranch;
      licenseSpdx = data.licenseSpdx;
      commitSha = data.commitSha;
      defaultBranchHeadSha = data.defaultBranchHeadSha;
      entries = data.entries;
      isPrivate = false;
      return true;
    } catch {
      return false;
    }
  };

  // --- Stage 1–3: Metadata, Commit SHA resolution, and Recursive Tree (2–3 REST calls) ---
  try {
    reportProgress('metadata', 0, 3, `Fetching metadata for ${owner}/${repo}…`);
    const meta = await fetchJson<GithubRepoMeta>(
      fetchFn,
      `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      headers,
      signal,
    );
    defaultBranch = meta.default_branch;
    isPrivate = Boolean(meta.private);
    licenseSpdx = meta.license?.spdx_id ?? null;

    // Disambiguate `/tree/feature/foo/subdir` when branch name may contain `/`
    if (!options.ref && parsed.treePathSegments && parsed.treePathSegments.length > 1) {
      try {
        const branches = await fetchJson<Array<{ name: string }>>(
          fetchFn,
          `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=100`,
          headers,
          signal,
        );
        const resolved = disambiguateTreeRefAndSubdir(
          parsed.treePathSegments,
          branches.map((b) => b.name),
        );
        requestedRef = resolved.ref;
        if (!options.subdir) subdir = resolved.subdir;
      } catch {
        // Non-fatal; keep initial split
      }
    }

    const effectiveRef = requestedRef || defaultBranch;
    reportProgress('resolve_sha', 1, 3, `Resolving ${effectiveRef} to immutable commit SHA…`);

    if (SHA40_RE.test(effectiveRef)) {
      commitSha = effectiveRef.toLowerCase();
      // Best-effort check of default branch HEAD so UI can flag stale permalinks
      try {
        const headCommit = await fetchJson<{ sha: string }>(
          fetchFn,
          `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(defaultBranch)}`,
          headers,
          signal,
        );
        defaultBranchHeadSha = headCommit.sha.toLowerCase();
      } catch {
        // Optional signal; ignore if rate-limited
      }
    } else {
      const commitObj = await fetchJson<{ sha: string }>(
        fetchFn,
        `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(effectiveRef)}`,
        headers,
        signal,
      );
      commitSha = commitObj.sha.toLowerCase();
      if (effectiveRef === defaultBranch) {
        defaultBranchHeadSha = commitSha;
      }
    }

    reportProgress('tree', 2, 3, 'Listing repository file tree…');
    const treeKey = makeTreeCacheKey(owner, repo, commitSha);
    const cachedTreeJson = await cache.get(treeKey);
    if (cachedTreeJson) {
      entries = JSON.parse(cachedTreeJson) as GitTreeEntry[];
    } else {
      const treeRes = await fetchJson<{ tree: GitTreeEntry[]; truncated?: boolean }>(
        fetchFn,
        `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${commitSha}?recursive=1`,
        headers,
        signal,
      );
      if (treeRes.truncated) {
        entries = await fetchSubtreeFallback(
          fetchFn,
          owner,
          repo,
          commitSha,
          subdir,
          headers,
          signal,
        );
      } else {
        entries = treeRes.tree;
        await cache.set(treeKey, JSON.stringify(entries));
      }
    }
  } catch (err) {
    if (err instanceof ScanError && err.code === 'RATE_LIMITED') {
      const usedWorker = await tryWorkerTreeFallback(requestedRef || 'HEAD');
      if (!usedWorker) throw err;
    } else {
      throw err;
    }
  }

  // --- Stage 4: Pre-download fetch budget guardrails ---
  const plan = planTreeFetch(entries, {
    subdir,
    companionTexPath: options.companionTexPath,
    budget,
  });

  if (
    plan.exceedsHardBudget ||
    (plan.exceedsSoftBudget && !subdir && !options.allowOverSoftBudget)
  ) {
    throw new ScanError(
      'BUDGET_EXCEEDED',
      `Repository contains ${plan.ownedLeanCount} Lean files (${(plan.ownedLeanBytes / (1024 * 1024)).toFixed(1)} MB), exceeding the client-side fetch budget. Select a subdirectory to scope the audit.`,
      {
        candidateSubdirs: plan.candidateSubdirs,
        ownedLeanCount: plan.ownedLeanCount,
        ownedLeanBytes: plan.ownedLeanBytes,
      },
    );
  }

  // --- Stage 5: Fetch file bodies (cache -> raw.githubusercontent.com OR GraphQL PAT) ---
  const files: Record<string, string> = {};
  const failedFetches: Array<{ path: string; reason: string }> = plan.oversizedSkippedFiles.map(
    (f) => ({
      path: f.path,
      reason: `Skipped oversized file (${(f.size / (1024 * 1024)).toFixed(1)} MB)`,
    }),
  );

  const uncachedPaths: string[] = [];
  for (const path of plan.pathsToFetch) {
    const cached = await cache.get(makeBlobCacheKey(owner, repo, commitSha, path));
    if (cached !== undefined) {
      files[path] = cached;
    } else {
      uncachedPaths.push(path);
    }
  }

  const totalToFetch = plan.pathsToFetch.length;
  let completedCount = totalToFetch - uncachedPaths.length;
  reportProgress(
    'blobs',
    completedCount,
    totalToFetch,
    `Fetching source files (${completedCount}/${totalToFetch})…`,
  );

  if (uncachedPaths.length > 0) {
    if (isPrivate && options.pat) {
      const gql = await fetchFilesViaGraphql(
        fetchFn,
        owner,
        repo,
        commitSha,
        uncachedPaths,
        options.pat,
        signal,
        () => {
          completedCount++;
          reportProgress(
            'blobs',
            completedCount,
            totalToFetch,
            `Fetching source files (${completedCount}/${totalToFetch})…`,
          );
        },
      );
      for (const [p, txt] of Object.entries(gql.files)) {
        files[p] = txt;
        // Never persist private repo blobs into shared browser cache
      }
      failedFetches.push(...gql.failed);
    } else {
      // Public repo: fetch directly from raw.githubusercontent.com (0 REST quota!)
      let cursor = 0;
      const runWorker = async () => {
        while (cursor < uncachedPaths.length) {
          const idx = cursor++;
          const path = uncachedPaths[idx]!;
          const rawUrl = `${RAW_GITHUB}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${commitSha}/${encodePathSegments(path)}`;
          const res = await fetchRawWithRetry(fetchFn, rawUrl, signal);
          if (res.ok) {
            files[path] = res.text;
            await cache.set(makeBlobCacheKey(owner, repo, commitSha, path), res.text);
          } else {
            failedFetches.push({ path, reason: res.reason });
          }
          completedCount++;
          reportProgress(
            'blobs',
            completedCount,
            totalToFetch,
            `Fetching source files (${completedCount}/${totalToFetch})…`,
          );
        }
      };

      const workers = Array.from(
        { length: Math.min(concurrency, uncachedPaths.length) },
        () => runWorker(),
      );
      await Promise.all(workers);
    }
  }

  reportProgress('complete', totalToFetch, totalToFetch, 'Repository files fetched.');

  return {
    sourceKind: isPrivate ? 'github-private' : 'github-public',
    owner,
    repo,
    requestedRef,
    commitSha,
    defaultBranch,
    defaultBranchHeadSha,
    subdir,
    companionTexPath: options.companionTexPath,
    arxivId: options.arxivId,
    allPaths: entries.filter((e) => e.type === 'blob').map((e) => normalizePosixPath(e.path)),
    files,
    githubLicenseSpdx: licenseSpdx,
    failedFetches: failedFetches.length > 0 ? failedFetches : undefined,
  };
}
