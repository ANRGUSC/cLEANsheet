import { poolRequest, type PoolBinding } from './dispatch-pool';
import {
  acceptedReplay,
  matchesAuditTarget,
  isCryptographicallyVerifiedAttestation,
  analyzeSnapshot,
  buildDynamicCacheKey,
  classifyExcludedPath,
  evaluateStaticPreGate,
  isCompanionDocFilename,
  isComparatorConfigPath,
  isTrustedWorkflowRef,
  parseDynamicReportV2,
  TOOL_META,
  type DynamicAttestationV2,
  type RepoSnapshot,
  type StaticPreGateResult,
} from '../../src/core';
import {
  isGitHubAppConfigured,
  resolveDispatchGitHubToken,
  resolveReadOnlyGitHubToken,
  type GitHubAppEnv,
} from './github-app';
import {
  isGitHubOAuthConfigured,
  verifySessionToken,
  type GitHubOAuthEnv,
} from './oauth';

export interface WorkerKvStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete?(key: string): Promise<void>;
}

export interface VerifyEnv extends GitHubAppEnv, GitHubOAuthEnv {
  /** Target verifier repository (defaults to `ANRGUSC/cLEANsheet`). */
  VERIFY_DISPATCH_REPO?: string;
  /** Target workflow ref for dispatch (defaults to `main`). */
  VERIFY_WORKFLOW_REF?: string;
  /** Comma-separated conference/journal reviewer passcodes. */
  REVIEWER_PASSCODES?: string;
  /** Shared secret authenticating `POST /verify/record` callbacks from `verify.yml`. */
  VERIFY_CALLBACK_SECRET?: string;
  /** Per-user daily dispatch limit (default: 3). */
  MAX_USER_DAILY_BUILDS?: string;
  /** Global daily dispatch cap (default: 40; recommended 30-50). */
  MAX_GLOBAL_DAILY_BUILDS?: string;
  /** Minimum GitHub account age in days for OAuth dispatch (default: 30). */
  MIN_GITHUB_ACCOUNT_AGE_DAYS?: string;
  DISPATCH_POOL?: PoolBinding;
  /** Cloudflare KV namespace for results and progress. */
  VERIFY_CACHE?: WorkerKvStore;
}

export interface VerifyDeps {
  fetchImpl: typeof fetch;
  kv?: WorkerKvStore;
  now?: () => Date;
  makeJsonResponse: (
    body: unknown,
    status: number,
    corsOrigin: string | null,
    cacheControl?: string,
  ) => Response;
}

const SAFE_SEGMENT_RE = /^[A-Za-z0-9_.-]{1,120}$/;
const SHA40_RE = /^[0-9a-f]{40}$/i;
const WORKER_USER_AGENT = `cLEANsheet/${TOOL_META.version} (+${TOOL_META.repoUrl})`;
const MAX_PREGATE_FILES = 350;
const MAX_PREGATE_BYTES = 12 * 1024 * 1024;
const PENDING_TTL_SECONDS = 20 * 60;
const FAILED_PENDING_TTL_SECONDS = 15 * 60;

export type DynamicJobPhase = 'queued' | 'cache_prep' | 'offline_build' | 'attesting' | 'failed';
const VALID_JOB_PHASES = new Set<DynamicJobPhase>([
  'queued',
  'cache_prep',
  'offline_build',
  'attesting',
  'failed',
]);

interface CachedResultRecord {
  status: 'cached';
  cachedAt: string;
  attestation: DynamicAttestationV2;
}

interface PendingJobRecord {
  status: 'queued' | 'failed';
  phase?: DynamicJobPhase;
  phaseMessage?: string;
  phaseUpdatedAt?: string;
  buildPassed?: boolean;
  queuedAt: string;
  actionsUrl: string;
  error?: string;
}

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i]! ^ bb[i]!;
  }
  return diff === 0;
}

function sanitizeSubdir(raw: string | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim().replace(/^\/+|\/+$/g, '');
  if (!trimmed) return '';
  if (trimmed.includes('..') || trimmed.includes('\\') || !/^[A-Za-z0-9_./ -]{1,200}$/.test(trimmed)) {
    throw new Error('Invalid subdir path.');
  }
  return trimmed;
}

function utcDayKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function matchReviewerPasscode(candidate: string | undefined, env: VerifyEnv): string | null {
  if (!candidate || !env.REVIEWER_PASSCODES) return null;
  const trimmed = candidate.trim();
  if (!trimmed) return null;
  const allowed = env.REVIEWER_PASSCODES.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (let i = 0; i < allowed.length; i++) {
    if (timingSafeEqual(trimmed, allowed[i]!)) {
      return `passcode:${i}`;
    }
  }
  return null;
}

interface AuthResult {
  ok: boolean;
  actorKey?: string;
  authKind?: 'reviewer-passcode' | 'github-oauth';
  status?: number;
  code?: string;
  error?: string;
  fallback?: 'reviewer-fork';
}

async function authenticateVerifierRequest(
  request: Request,
  passcodeFromBody: string | undefined,
  env: VerifyEnv,
  fetchFn: typeof fetch,
  now: Date,
): Promise<AuthResult> {
  // 1. Conference/journal reviewer passcode (header or body)
  const headerPasscode = request.headers.get('X-Reviewer-Passcode') ?? undefined;
  const passcodeActor = matchReviewerPasscode(headerPasscode ?? passcodeFromBody, env);
  if (passcodeActor) {
    return { ok: true, actorKey: passcodeActor, authKind: 'reviewer-passcode' };
  }

  // 2. Signed cLEANsheet GitHub OAuth session token (`cs1.<payload>.<sig>`) or raw GitHub Bearer token
  const authHeader = request.headers.get('Authorization') ?? '';
  const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!bearerMatch?.[1]) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      error:
        'Sign in with GitHub (or enter a conference reviewer passcode) to run verification on the shared cloud pool.',
      fallback: 'reviewer-fork',
    };
  }

  const token = bearerMatch[1].trim();
  if (token.startsWith('cs1.')) {
    const session = await verifySessionToken(token, env, now);
    if (!session) {
      return {
        ok: false,
        status: 401,
        code: 'SESSION_EXPIRED',
        error: 'Your GitHub sign-in session expired or is invalid. Please click "Sign in with GitHub" again.',
        fallback: 'reviewer-fork',
      };
    }
    return {
      ok: true,
      actorKey: `gh:${session.sub}`,
      authKind: 'github-oauth',
    };
  }
  const userRes = await fetchFn('https://api.github.com/user', {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'User-Agent': WORKER_USER_AGENT,
    },
  });

  if (!userRes.ok) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_GITHUB_TOKEN',
      error: `GitHub OAuth token validation failed (HTTP ${userRes.status}).`,
      fallback: 'reviewer-fork',
    };
  }

  const user = (await userRes.json()) as { id?: number; login?: string; created_at?: string };
  if (!user.id || !user.login || !user.created_at) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_GITHUB_TOKEN',
      error: 'GitHub OAuth response missing user identity or account creation timestamp.',
      fallback: 'reviewer-fork',
    };
  }

  const minAgeDays = parsePositiveInt(env.MIN_GITHUB_ACCOUNT_AGE_DAYS, 30);
  const createdMs = Date.parse(user.created_at);
  const ageDays = Number.isFinite(createdMs) ? (now.getTime() - createdMs) / (1000 * 86400) : 0;
  if (ageDays < minAgeDays) {
    return {
      ok: false,
      status: 403,
      code: 'ACCOUNT_TOO_NEW',
      error: `GitHub accounts must be at least ${minAgeDays} days old to use the shared public runner pool (account age: ${Math.floor(Math.max(0, ageDays))} days). Use the Reviewer Fork Runner fallback instead.`,
      fallback: 'reviewer-fork',
    };
  }

  return {
    ok: true,
    actorKey: `gh:${user.id}`,
    authKind: 'github-oauth',
  };
}

function isPreGateRelevantPath(path: string, subdirPrefix: string): boolean {
  const lower = path.toLowerCase();
  const base = lower.split('/').pop() ?? lower;

  // Always include root/ancestor build metadata
  if (
    base === 'lean-toolchain' ||
    base === 'lakefile.toml' ||
    base === 'lakefile.lean' ||
    base === 'lake-manifest.json' ||
    base.startsWith('readme') ||
    base.startsWith('license')
  ) {
    return true;
  }
  if (isComparatorConfigPath(path) || isCompanionDocFilename(base)) {
    return classifyExcludedPath(path) === null;
  }
  if (lower.startsWith('.github/workflows/') && (lower.endsWith('.yml') || lower.endsWith('.yaml'))) {
    return true;
  }
  if (lower.endsWith('.lean')) {
    if (subdirPrefix && !path.startsWith(subdirPrefix)) return false;
    return classifyExcludedPath(path) === null;
  }
  return false;
}

async function runWorkerStaticPreGate(
  owner: string,
  repo: string,
  commitSha: string,
  subdir: string,
  env: VerifyEnv,
  fetchFn: typeof fetch,
  now: Date,
): Promise<
  | { ok: true; preGate: StaticPreGateResult }
  | { ok: false; status: number; code: string; error: string; preGate?: StaticPreGateResult }
> {
  const ghHeaders: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': WORKER_USER_AGENT,
  };
  const readToken = await resolveReadOnlyGitHubToken(env, fetchFn, now);
  if (readToken) {
    ghHeaders['Authorization'] = `Bearer ${readToken}`;
  }

  const metaRes = await fetchFn(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    { headers: ghHeaders },
  );
  if (!metaRes.ok) {
    return {
      ok: false,
      status: metaRes.status === 404 ? 404 : 502,
      code: 'REPO_LOOKUP_FAILED',
      error: `Could not inspect target repository ${owner}/${repo} (HTTP ${metaRes.status}).`,
    };
  }

  const meta = (await metaRes.json()) as {
    private?: boolean;
    default_branch?: string;
    license?: { spdx_id?: string | null } | null;
  };
  if (meta.private) {
    return {
      ok: false,
      status: 403,
      code: 'PRIVATE_REPO_NOT_ALLOWED',
      error: 'The shared public runner pool only verifies public GitHub repositories.',
    };
  }

  const treeRes = await fetchFn(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(commitSha)}?recursive=1`,
    { headers: ghHeaders },
  );
  if (!treeRes.ok) {
    return {
      ok: false,
      status: treeRes.status === 404 ? 404 : 502,
      code: 'TREE_LOOKUP_FAILED',
      error: `Could not fetch Git tree for ${owner}/${repo}@${commitSha.slice(0, 7)} (HTTP ${treeRes.status}).`,
    };
  }

  const treeBody = (await treeRes.json()) as {
    truncated?: boolean;
    tree?: Array<{ path: string; type: string; size?: number }>;
  };
  if (treeBody.truncated || !Array.isArray(treeBody.tree)) {
    return { ok: false, status: 422, code: 'INCOMPLETE_TREE', error: 'Incomplete Git tree. Use a local checkout.' };
  }
  const blobs = (treeBody.tree ?? []).filter((e) => e.type === 'blob');
  const allPaths = blobs.map((e) => e.path);
  const subdirPrefix = subdir ? `${subdir}/` : '';

  const toFetch = blobs.filter((e) => isPreGateRelevantPath(e.path, subdirPrefix));
  const totalBytes = toFetch.reduce((acc, e) => acc + (e.size ?? 0), 0);
  if (toFetch.length > MAX_PREGATE_FILES || totalBytes > MAX_PREGATE_BYTES) {
    return {
      ok: false,
      status: 422,
      code: 'EXCEEDS_COMPACT_CEILING',
      error: `Target scope (${toFetch.length} files, ${(totalBytes / (1024 * 1024)).toFixed(1)} MB) exceeds shared pool static pre-gate limits. Use Reviewer Fork Runner instead.`,
    };
  }

  const files: Record<string, string> = {};
  const failedFetches: Array<{ path: string; reason: string }> = [];

  // Bounded concurrency fetch from raw.githubusercontent.com (0 GitHub REST quota)
  const CONCURRENCY = 6;
  let cursor = 0;
  async function workerLoop(): Promise<void> {
    while (cursor < toFetch.length) {
      const item = toFetch[cursor++]!;
      const encodedPath = item.path
        .split('/')
        .map((seg) => encodeURIComponent(seg))
        .join('/');
      const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(commitSha)}/${encodedPath}`;
      try {
        const res = await fetchFn(rawUrl, { headers: { 'User-Agent': WORKER_USER_AGENT } });
        if (!res.ok) {
          failedFetches.push({ path: item.path, reason: `HTTP ${res.status}` });
        } else {
          files[item.path] = await res.text();
        }
      } catch (err) {
        failedFetches.push({
          path: item.path,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, toFetch.length) }, workerLoop));

  const snapshot: RepoSnapshot = {
    sourceKind: 'github-public',
    owner,
    repo,
    commitSha,
    defaultBranch: meta.default_branch,
    subdir: subdir || undefined,
    allPaths,
    files,
    githubLicenseSpdx: meta.license?.spdx_id ?? null,
    failedFetches,
  };

  const report = analyzeSnapshot(snapshot);
  const preGate = evaluateStaticPreGate(report);
  if (!preGate.eligible) {
    return {
      ok: false,
      status: 422,
      code: preGate.exceedsCompactCeiling ? 'EXCEEDS_COMPACT_CEILING' : 'STATIC_PREGATE_FAILED',
      error: preGate.reasons[0] ?? 'Commit did not pass v1 static pre-gate.',
      preGate,
    };
  }

  return { ok: true, preGate };
}

const LEGACY_PASSING_VERIFIER_VERSIONS: readonly string[] = ['2.2.0', '2.1.0', '2.0.0'];

async function lookupCachedResult(
  kv: WorkerKvStore,
  owner: string,
  repo: string,
  commitSha: string,
  subdir: string,
  comparator = false,
): Promise<{ cacheKey: string; record: CachedResultRecord } | null> {
  const currentKey = buildDynamicCacheKey(owner, repo, commitSha, subdir, undefined, comparator);
  const currentRaw = await kv.get(`result:${currentKey}`);
  if (currentRaw) {
    return {
      cacheKey: currentKey,
      record: JSON.parse(currentRaw) as CachedResultRecord,
    };
  }
  if (comparator) return null;
  // Keep previously cached Verified Gold / passing results warm across verifier bumps,
  // while letting older failed runs miss so they can be re-verified with improved diagnostics.
  for (const legacyVer of LEGACY_PASSING_VERIFIER_VERSIONS) {
    if (legacyVer === TOOL_META.verifierVersion) continue;
    const legacyKey = buildDynamicCacheKey(owner, repo, commitSha, subdir, legacyVer);
    const legacyRaw = await kv.get(`result:${legacyKey}`);
    if (legacyRaw) {
      const parsed = JSON.parse(legacyRaw) as CachedResultRecord;
      if (parsed.attestation?.buildPassed && parsed.attestation?.axiomClean) {
        return { cacheKey: legacyKey, record: parsed };
      }
    }
  }
  return null;
}

export async function handleVerifyStatusEndpoint(
  owner: string,
  repo: string,
  commitSha: string,
  rawSubdir: string | undefined,
  env: VerifyEnv,
  deps: VerifyDeps,
  corsOrigin: string | null,
  comparator = false,
  strictReplay = false,
): Promise<Response> {
  if (!SAFE_SEGMENT_RE.test(owner) || !SAFE_SEGMENT_RE.test(repo) || !SHA40_RE.test(commitSha)) {
    return deps.makeJsonResponse({ error: 'Invalid verification target parameters.' }, 400, corsOrigin);
  }

  let subdir = '';
  try {
    subdir = sanitizeSubdir(rawSubdir);
  } catch (err) {
    return deps.makeJsonResponse(
      { error: err instanceof Error ? err.message : 'Invalid subdir.' },
      400,
      corsOrigin,
    );
  }

  const kv = deps.kv ?? env.VERIFY_CACHE;
  const cacheKey = buildDynamicCacheKey(owner, repo, commitSha, subdir, undefined, comparator);
  const poolConfigured = isGitHubAppConfigured(env) || Boolean(env.GITHUB_DISPATCH_TOKEN);
  if (!kv) {
    return deps.makeJsonResponse(
      {
        status: 'not_found',
        cached: false,
        cacheKey,
        poolConfigured,
      },
      200,
      corsOrigin,
      'no-store',
    );
  }

  const currentRaw = await kv.get(`result:${cacheKey}`);
  if (currentRaw) {
    const record = JSON.parse(currentRaw) as CachedResultRecord;
    if (!matchesAuditTarget(record.attestation, { owner, repo, commitSha, subdir }) ||
        (strictReplay && !acceptedReplay(record.attestation.verificationEvidence))) {
      return deps.makeJsonResponse({ status: 'failed', cached: false,
        error: 'The cached report does not cover the requested target and replay policy.' }, 200, corsOrigin);
    }
    return deps.makeJsonResponse(
      {
        status: 'cached',
        cached: true,
        cacheKey,
        cachedAt: record.cachedAt,
        attestation: record.attestation,
      },
      200,
      corsOrigin,
      'public, max-age=300',
    );
  }

  const pendingRaw = await kv.get(`pending:${cacheKey}`);
  if (pendingRaw) {
    const pending = JSON.parse(pendingRaw) as PendingJobRecord;
    const isFailed = pending.status === 'failed' || pending.phase === 'failed';
    return deps.makeJsonResponse(
      {
        status: isFailed ? 'failed' : 'queued',
        cached: false,
        cacheKey,
        queuedAt: pending.queuedAt,
        actionsUrl: pending.actionsUrl,
        phase: pending.phase ?? (isFailed ? 'failed' : 'queued'),
        phaseMessage: pending.phaseMessage,
        phaseUpdatedAt: pending.phaseUpdatedAt,
        ...(typeof pending.buildPassed === 'boolean' ? { buildPassed: pending.buildPassed } : {}),
        ...(pending.error ? { error: pending.error } : {}),
      },
      200,
      corsOrigin,
      'no-store',
    );
  }

  const cachedHit = await lookupCachedResult(kv, owner, repo, commitSha, subdir, comparator);
  if (cachedHit && !strictReplay && matchesAuditTarget(cachedHit.record.attestation, { owner, repo, commitSha, subdir })) {
    return deps.makeJsonResponse(
      {
        status: 'cached',
        cached: true,
        cacheKey: cachedHit.cacheKey,
        cachedAt: cachedHit.record.cachedAt,
        attestation: cachedHit.record.attestation,
      },
      200,
      corsOrigin,
      'public, max-age=300',
    );
  }

  return deps.makeJsonResponse(
    {
      status: 'not_found',
      cached: false,
      cacheKey,
      poolConfigured,
      oauthConfigured: isGitHubOAuthConfigured(env),
    },
    200,
    corsOrigin,
    'no-store',
  );
}

export async function handleVerifyDispatchEndpoint(
  request: Request,
  env: VerifyEnv,
  deps: VerifyDeps,
  corsOrigin: string | null,
): Promise<Response> {
  let body: {
    owner?: string;
    repo?: string;
    commitSha?: string;
    subdir?: string;
    passcode?: string;
    runComparator?: boolean;
    requireExportReplay?: boolean;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return deps.makeJsonResponse({ error: 'Invalid JSON request body.' }, 400, corsOrigin);
  }

  const owner = body.owner?.trim() ?? '';
  const repo = body.repo?.trim() ?? '';
  const commitSha = body.commitSha?.trim().toLowerCase() ?? '';
  if (!SAFE_SEGMENT_RE.test(owner) || !SAFE_SEGMENT_RE.test(repo) || !SHA40_RE.test(commitSha)) {
    return deps.makeJsonResponse(
      { error: 'owner, repo, and 40-char hexadecimal commitSha are required.' },
      400,
      corsOrigin,
    );
  }

  let subdir = '';
  try {
    subdir = sanitizeSubdir(body.subdir);
  } catch (err) {
    return deps.makeJsonResponse(
      { error: err instanceof Error ? err.message : 'Invalid subdir.' },
      400,
      corsOrigin,
    );
  }

  const kv = deps.kv ?? env.VERIFY_CACHE;
  const now = (deps.now ?? (() => new Date()))();
  const cacheKey = buildDynamicCacheKey(owner, repo, commitSha, subdir, undefined, Boolean(body.runComparator));

  // 1. Permanent SHA dedup cache — return immediately without consuming quota or auth
  if (kv) {
    const cachedHit = await lookupCachedResult(kv, owner, repo, commitSha, subdir, Boolean(body.runComparator));
    if (cachedHit?.cacheKey === cacheKey && body.requireExportReplay &&
        !acceptedReplay(cachedHit.record.attestation.verificationEvidence)) {
      return deps.makeJsonResponse({ code: 'REPLAY_INCOMPLETE', error: 'Full export replay was not accepted for this selection.' }, 422, corsOrigin);
    }
    if (cachedHit && matchesAuditTarget(cachedHit.record.attestation, { owner, repo, commitSha, subdir }) &&
        (!body.requireExportReplay || cachedHit.cacheKey === cacheKey)) {
      return deps.makeJsonResponse(
        {
          status: 'cached',
          cached: true,
          cacheKey: cachedHit.cacheKey,
          cachedAt: cachedHit.record.cachedAt,
          attestation: cachedHit.record.attestation,
        },
        200,
        corsOrigin,
      );
    }

    const pendingRaw = await kv.get(`pending:${cacheKey}`);
    if (pendingRaw) {
      const pending = JSON.parse(pendingRaw) as PendingJobRecord;
      if (pending.status !== 'failed' && pending.phase !== 'failed') {
        return deps.makeJsonResponse(
          {
            status: 'queued',
            cached: false,
            cacheKey,
            queuedAt: pending.queuedAt,
            actionsUrl: pending.actionsUrl,
            phase: pending.phase ?? 'queued',
            phaseMessage: pending.phaseMessage,
            phaseUpdatedAt: pending.phaseUpdatedAt,
          },
          202,
          corsOrigin,
        );
      }
    }
  }

  // 2. Auth gate (GitHub OAuth >= 30 days old OR conference/journal reviewer passcode)
  const auth = await authenticateVerifierRequest(
    request,
    body.passcode,
    env,
    deps.fetchImpl,
    now,
  );
  if (!auth.ok || !auth.actorKey) {
    return deps.makeJsonResponse(
      {
        error: auth.error,
        code: auth.code,
        fallback: auth.fallback ?? 'reviewer-fork',
      },
      auth.status ?? 401,
      corsOrigin,
    );
  }

  // 3. Per-user (10/day) and global (100/day) daily quota enforcement (resets 00:00 UTC)
  const maxUserDaily = parsePositiveInt(env.MAX_USER_DAILY_BUILDS, 10);
  const maxGlobalDaily = parsePositiveInt(env.MAX_GLOBAL_DAILY_BUILDS, 100);
  const day = utcDayKey(now);
  // 4. v1 Static Pre-Gate (official lean-toolchain, valid lakefile, zero live sorry/admit/native_decide, <= 15k LoC)
  const gate = await runWorkerStaticPreGate(owner, repo, commitSha, subdir, env, deps.fetchImpl, now);
  if (!gate.ok) {
    return deps.makeJsonResponse(
      {
        error: gate.error,
        code: gate.code,
        preGate: gate.preGate,
        fallback:
          gate.code === 'EXCEEDS_COMPACT_CEILING'
            ? 'reviewer-fork'
            : gate.preGate?.recommendedFallback ?? 'local-cli',
      },
      gate.status,
      corsOrigin,
    );
  }

  // 5. Dispatch ANRGUSC/cLEANsheet/.github/workflows/verify.yml (ANRGUSC GitHub App preferred; PAT fallback)
  let dispatchToken: string | undefined;
  try {
    dispatchToken = await resolveDispatchGitHubToken(env, deps.fetchImpl, now);
  } catch (err) {
    return deps.makeJsonResponse(
      {
        error: err instanceof Error ? err.message : 'GitHub App authentication failed.',
        code: 'GITHUB_APP_AUTH_FAILED',
        fallback: 'reviewer-fork',
      },
      502,
      corsOrigin,
    );
  }
  if (!dispatchToken) {
    return deps.makeJsonResponse(
      {
        error:
          'Shared public runner dispatch credentials are not configured on this Worker. Use the Reviewer Fork Runner fallback or local CLI.',
        code: 'DISPATCH_NOT_CONFIGURED',
        fallback: 'reviewer-fork',
      },
      503,
      corsOrigin,
    );
  }

  const dispatchRepo = (env.VERIFY_DISPATCH_REPO || `${TOOL_META.repoOwner}/${TOOL_META.repoName}`).trim();
  const workflowBranch = (env.VERIFY_WORKFLOW_REF || 'main').trim();
  const dispatchUrl = `https://api.github.com/repos/${dispatchRepo}/actions/workflows/verify.yml/dispatches`;
  const fetchFn = deps.fetchImpl;

  const pool = env.DISPATCH_POOL;
  if (!pool) return deps.makeJsonResponse({ error: 'Dispatch reservations unavailable.' }, 503, corsOrigin);
  const id = crypto.randomUUID();
  const reservation = await poolRequest(pool, {
    action: 'reserve', id, target: cacheKey, actor: auth.actorKey, day, now: now.getTime(),
    ttl: PENDING_TTL_SECONDS * 1000, userLimit: maxUserDaily, globalLimit: maxGlobalDaily,
  });
  const { userUsed, globalUsed } = reservation;
  if (reservation.status === 'pending') {
    return deps.makeJsonResponse({ status: 'queued', cached: false, cacheKey, phase: 'queued' }, 202, corsOrigin);
  }
  if (reservation.status !== 'ok') {
    const global = reservation.status === 'global';
    return deps.makeJsonResponse({
      error: `Daily ${global ? 'shared pool' : 'user'} limit reached. Quotas reset at 00:00 UTC.`,
      code: global ? 'GLOBAL_QUOTA_EXCEEDED' : 'USER_QUOTA_EXCEEDED',
      fallback: 'reviewer-fork',
      quota: { userUsed, userLimit: maxUserDaily, globalUsed, globalLimit: maxGlobalDaily },
    }, 429, corsOrigin);
  }

  const dispatchRes = await fetchFn(dispatchUrl, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${dispatchToken}`,
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': WORKER_USER_AGENT,
    },
    body: JSON.stringify({
      ref: workflowBranch,
      inputs: {
        target_repo: `${owner}/${repo}`,
        commit_sha: commitSha,
        subdir,
        run_comparator: Boolean(body.runComparator),
      },
    }),
  });

  if (!dispatchRes.ok) {
    // A timeout or 5xx may follow a successful handoff. Keep the lease.
    if (dispatchRes.status < 500 && dispatchRes.status !== 408) {
      await poolRequest(pool, { action: 'release', id });
    }
    const errText = await dispatchRes.text().catch(() => '');
    return deps.makeJsonResponse(
      {
        error: `GitHub Actions workflow dispatch failed (HTTP ${dispatchRes.status}): ${errText.slice(0, 300)}`,
        code: 'DISPATCH_FAILED',
        fallback: 'reviewer-fork',
      },
      502,
      corsOrigin,
    );
  }

  const actionsUrl = `https://github.com/${dispatchRepo}/actions/workflows/verify.yml`;
  const queuedAt = now.toISOString();

  if (kv) {
    await Promise.all([
      kv.put(
        `pending:${cacheKey}`,
        JSON.stringify({
          status: 'queued',
          phase: 'queued',
          phaseMessage: 'Workflow dispatched; waiting for isolated GitHub runner…',
          phaseUpdatedAt: queuedAt,
          queuedAt,
          actionsUrl,
        } satisfies PendingJobRecord),
        { expirationTtl: PENDING_TTL_SECONDS },
      ),
    ]);
  }

  return deps.makeJsonResponse(
    {
      status: 'queued',
      cached: false,
      cacheKey,
      queuedAt,
      actionsUrl,
      authKind: auth.authKind,
      quota: {
        userUsed: userUsed + 1,
        userLimit: maxUserDaily,
        globalUsed: globalUsed + 1,
        globalLimit: maxGlobalDaily,
      },
    },
    202,
    corsOrigin,
  );
}

export async function handleVerifyRecordEndpoint(
  request: Request,
  env: VerifyEnv,
  deps: VerifyDeps,
  corsOrigin: string | null,
): Promise<Response> {
  if (!env.VERIFY_CALLBACK_SECRET) {
    return deps.makeJsonResponse({ error: 'Callback recording not configured.' }, 503, corsOrigin);
  }
  const authHeader = request.headers.get('Authorization') ?? '';
  const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!bearerMatch?.[1] || !timingSafeEqual(bearerMatch[1].trim(), env.VERIFY_CALLBACK_SECRET)) {
    return deps.makeJsonResponse({ error: 'Unauthorized callback.' }, 401, corsOrigin);
  }

  let body: { report?: unknown; reportJson?: string; verifiedSha256?: string; checkRunUrl?: string; runComparator?: boolean };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return deps.makeJsonResponse({ error: 'Invalid JSON body.' }, 400, corsOrigin);
  }

  let att: DynamicAttestationV2;
  try {
    if (body.reportJson !== undefined) {
      if (typeof body.reportJson !== 'string') throw new Error('Invalid report encoding');
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body.reportJson));
      const digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
      if (digest !== body.verifiedSha256) throw new Error('Verified report digest mismatch');
      body.report = JSON.parse(body.reportJson);
    }
    att = parseDynamicReportV2(body.report, 'worker-verified-cache');
    // Only the authenticated workflow may supply a digest of independently
    // verified bytes. Ignore claims about signatures inside the file.
    att.reportSha256 = body.reportJson ? body.verifiedSha256 : undefined;
    if (att.verifierVersion === TOOL_META.verifierVersion && (!att.reportSha256 ||
        !SHA40_RE.test(att.toolingCommit ?? '') || att.rubricVersion !== TOOL_META.rubricVersion)) {
      throw new Error('Current verification requires a signed report and matching tooling policy.');
    }
  } catch (err) {
    return deps.makeJsonResponse(
      { error: err instanceof Error ? err.message : 'Invalid dynamic report.' },
      400,
      corsOrigin,
    );
  }

  att.trustLevel = isCryptographicallyVerifiedAttestation(att, att.commitSha) ? 'verified-gold-eligible' : 'self-reported';
  if (att.runnerEnvironment !== 'github-hosted' || !isTrustedWorkflowRef(att.verifiedWorkflowRef)) {
    return deps.makeJsonResponse(
      { error: 'Refusing to cache unattested or non-github-hosted verification result.' },
      422,
      corsOrigin,
    );
  }

  const rawReport = body.report as { comparator?: unknown; target?: { owner?: string; repo?: string } };
  const owner = rawReport.target?.owner?.trim() ?? '';
  const repo = rawReport.target?.repo?.trim() ?? '';
  if (!SAFE_SEGMENT_RE.test(owner) || !SAFE_SEGMENT_RE.test(repo) || !SHA40_RE.test(att.commitSha)) {
    return deps.makeJsonResponse(
      { error: 'Dynamic report missing valid target.owner, target.repo, or target.commitSha.' },
      400,
      corsOrigin,
    );
  }

  if (body.checkRunUrl && body.checkRunUrl.startsWith('https://github.com/')) {
    att.checkRunUrl = body.checkRunUrl;
  }

  const kv = deps.kv ?? env.VERIFY_CACHE;
  const now = (deps.now ?? (() => new Date()))();
  const runComparator =
    typeof body.runComparator === 'boolean' ? body.runComparator : Boolean(rawReport.comparator);
  const cacheKey = buildDynamicCacheKey(
    owner,
    repo,
    att.commitSha,
    att.subdir ?? '',
    att.verifierVersion ?? '2.0.0',
    runComparator,
  );

  if (kv) {
    if (att.buildStatus !== 'fail_runner') {
      const rec: CachedResultRecord = {
        status: 'cached',
        cachedAt: now.toISOString(),
        attestation: att,
      };
      if (att.verificationEvidence) {
        await kv.put(`evidence:${cacheKey}:${att.verificationEvidence.cacheIdentity}`, JSON.stringify(rec));
      }
      await kv.put(`result:${cacheKey}`, JSON.stringify(rec));
      if (kv.delete) {
        await kv.delete(`pending:${cacheKey}`);
      }
    } else {
      const existingRaw = await kv.get(`pending:${cacheKey}`);
      const existing = existingRaw ? (JSON.parse(existingRaw) as Partial<PendingJobRecord>) : {};
      const failedRecord: PendingJobRecord = {
        status: 'failed',
        phase: 'failed',
        phaseMessage: 'Clean-room runner failed before completing verification.',
        phaseUpdatedAt: now.toISOString(),
        queuedAt: existing.queuedAt ?? now.toISOString(),
        actionsUrl: att.checkRunUrl ?? existing.actionsUrl ?? '',
        error:
          att.errorSummary?.slice(0, 600) ??
          'Clean-room runner encountered an infrastructure error.',
      };
      await kv.put(`pending:${cacheKey}`, JSON.stringify(failedRecord), {
        expirationTtl: FAILED_PENDING_TTL_SECONDS,
      });
    }
  }

  if (env.DISPATCH_POOL && att.buildStatus === 'fail_runner') {
    await poolRequest(env.DISPATCH_POOL, { action: 'complete', target: cacheKey });
  }
  return deps.makeJsonResponse({ status: 'recorded', cacheKey, attestation: att }, 200, corsOrigin);
}

export async function handleVerifyProgressEndpoint(
  request: Request,
  env: VerifyEnv,
  deps: VerifyDeps,
  corsOrigin: string | null,
): Promise<Response> {
  if (!env.VERIFY_CALLBACK_SECRET) {
    return deps.makeJsonResponse({ error: 'Callback recording not configured.' }, 503, corsOrigin);
  }
  const authHeader = request.headers.get('Authorization') ?? '';
  const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!bearerMatch?.[1] || !timingSafeEqual(bearerMatch[1].trim(), env.VERIFY_CALLBACK_SECRET)) {
    return deps.makeJsonResponse({ error: 'Unauthorized callback.' }, 401, corsOrigin);
  }

  let body: {
    owner?: string;
    repo?: string;
    commitSha?: string;
    subdir?: string;
    runComparator?: boolean;
    phase?: string;
    message?: string;
    buildPassed?: boolean;
    actionsUrl?: string;
    error?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return deps.makeJsonResponse({ error: 'Invalid JSON body.' }, 400, corsOrigin);
  }

  const owner = body.owner?.trim() ?? '';
  const repo = body.repo?.trim() ?? '';
  const commitSha = (body.commitSha?.trim() ?? '').toLowerCase();
  const phase = body.phase?.trim() as DynamicJobPhase | undefined;

  if (!SAFE_SEGMENT_RE.test(owner) || !SAFE_SEGMENT_RE.test(repo) || !SHA40_RE.test(commitSha)) {
    return deps.makeJsonResponse(
      { error: 'Invalid owner, repo, or 40-char commitSha.' },
      400,
      corsOrigin,
    );
  }
  if (!phase || !VALID_JOB_PHASES.has(phase)) {
    return deps.makeJsonResponse(
      { error: 'Invalid phase. Expected queued, cache_prep, offline_build, attesting, or failed.' },
      400,
      corsOrigin,
    );
  }

  let subdir = '';
  try {
    subdir = sanitizeSubdir(body.subdir);
  } catch (err) {
    return deps.makeJsonResponse(
      { error: err instanceof Error ? err.message : 'Invalid subdir.' },
      400,
      corsOrigin,
    );
  }

  const kv = deps.kv ?? env.VERIFY_CACHE;
  const now = (deps.now ?? (() => new Date()))();
  const updatedAt = now.toISOString();
  const cacheKey = buildDynamicCacheKey(owner, repo, commitSha, subdir, undefined, Boolean(body.runComparator));

  if (kv) {
    // Do not overwrite an already-cached final result
    const cachedRaw = await kv.get(`result:${cacheKey}`);
    if (cachedRaw) {
      return deps.makeJsonResponse({ status: 'already_cached', cacheKey }, 200, corsOrigin);
    }

    const existingRaw = await kv.get(`pending:${cacheKey}`);
    const existing = existingRaw ? (JSON.parse(existingRaw) as Partial<PendingJobRecord>) : {};
    const actionsUrl =
      body.actionsUrl && body.actionsUrl.startsWith('https://github.com/')
        ? body.actionsUrl
        : existing.actionsUrl ?? '';

    const nextRecord: PendingJobRecord = {
      status: phase === 'failed' ? 'failed' : 'queued',
      phase,
      phaseMessage: body.message?.trim().slice(0, 240) || existing.phaseMessage,
      phaseUpdatedAt: updatedAt,
      ...(typeof body.buildPassed === 'boolean'
        ? { buildPassed: body.buildPassed }
        : typeof existing.buildPassed === 'boolean'
          ? { buildPassed: existing.buildPassed }
          : {}),
      queuedAt: existing.queuedAt ?? updatedAt,
      actionsUrl,
      ...(phase === 'failed' && body.error?.trim() ? { error: body.error.trim().slice(0, 600) } : {}),
    };

    await kv.put(`pending:${cacheKey}`, JSON.stringify(nextRecord), {
      expirationTtl: phase === 'failed' ? FAILED_PENDING_TTL_SECONDS : PENDING_TTL_SECONDS,
    });
  }

  if (phase === 'failed' && env.DISPATCH_POOL) {
    await poolRequest(env.DISPATCH_POOL, { action: 'complete', target: cacheKey });
  }
  return deps.makeJsonResponse(
    { status: 'updated', cacheKey, phase, phaseUpdatedAt: updatedAt },
    200,
    corsOrigin,
  );
}
