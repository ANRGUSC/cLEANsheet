import {
  parseDynamicReportV2,
  matchesAuditTarget,
  acceptedReplay,
  inspectGitHubAttestationBundle,
  type DynamicAttestationV2,
} from '../core';

export type DynamicJobPhase = 'queued' | 'cache_prep' | 'offline_build' | 'attesting' | 'failed';

const VALID_PHASES = new Set<string>(['queued', 'cache_prep', 'offline_build', 'attesting', 'failed']);

function parsePhase(raw: unknown): DynamicJobPhase | undefined {
  return typeof raw === 'string' && VALID_PHASES.has(raw) ? (raw as DynamicJobPhase) : undefined;
}

export interface WorkerDynamicStatusResponse {
  status: 'cached' | 'queued' | 'failed' | 'not_found';
  cached: boolean;
  cacheKey?: string;
  cachedAt?: string;
  queuedAt?: string;
  actionsUrl?: string;
  phase?: DynamicJobPhase;
  phaseMessage?: string;
  phaseUpdatedAt?: string;
  buildPassed?: boolean;
  error?: string;
  poolConfigured?: boolean;
  attestation?: DynamicAttestationV2;
}

export interface WorkerDispatchOutcome {
  kind: 'cached' | 'queued' | 'fallback' | 'error';
  message: string;
  code?: string;
  fallback?: 'reviewer-fork' | 'local-cli';
  actionsUrl?: string;
  phase?: DynamicJobPhase;
  phaseMessage?: string;
  phaseUpdatedAt?: string;
  attestation?: DynamicAttestationV2;
  quota?: {
    userUsed: number;
    userLimit: number;
    globalUsed: number;
    globalLimit: number;
  };
}

/**
 * Checks the Cloudflare Worker's permanent SHA-keyed dynamic verification cache
 * (0 GitHub REST API calls). Degrades silently to `not_found` if unconfigured or offline.
 */
export async function fetchWorkerDynamicStatus(options: {
  workerUrl?: string;
  runComparator?: boolean;
  requireExportReplay?: boolean;
  owner: string;
  repo: string;
  commitSha: string;
  subdir?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<WorkerDynamicStatusResponse> {
  const baseUrl = options.workerUrl?.trim().replace(/\/+$/, '');
  if (!baseUrl) {
    return { status: 'not_found', cached: false, poolConfigured: false };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const params = new URLSearchParams();
  if (options.subdir) params.set('subdir', options.subdir);
  if (options.requireExportReplay) params.set('requireExportReplay', '1');
  if (options.runComparator) params.set('comparator', '1');
  const qs = params.toString() ? `?${params.toString()}` : '';
  const url = `${baseUrl}/verify/status/${encodeURIComponent(options.owner)}/${encodeURIComponent(options.repo)}/${encodeURIComponent(options.commitSha)}${qs}`;

  try {
    const res = await fetchFn(url, { signal: options.signal, cache: 'no-store' });
    if (!res.ok) {
      return { status: 'not_found', cached: false };
    }
    const body = (await res.json()) as {
      status?: string;
      cached?: boolean;
      cacheKey?: string;
      cachedAt?: string;
      queuedAt?: string;
      actionsUrl?: string;
      phase?: string;
      phaseMessage?: string;
      phaseUpdatedAt?: string;
      buildPassed?: boolean;
      error?: string;
      poolConfigured?: boolean;
      attestation?: unknown;
    };

    if (body.status === 'cached' && body.attestation) {
      const att = parseDynamicReportV2(body.attestation, 'worker-verified-cache');
      if (!matchesAuditTarget(att, options) || (options.requireExportReplay && !acceptedReplay(att.verificationEvidence))) {
        return { status: 'failed', cached: false, error: 'Target or replay policy mismatch.' };
      }
      return {
        status: 'cached',
        cached: true,
        cacheKey: body.cacheKey,
        cachedAt: body.cachedAt,
        attestation: att,
      };
    }

    if (body.status === 'queued') {
      return {
        status: 'queued',
        cached: false,
        cacheKey: body.cacheKey,
        queuedAt: body.queuedAt,
        actionsUrl: body.actionsUrl,
        phase: parsePhase(body.phase),
        phaseMessage: typeof body.phaseMessage === 'string' ? body.phaseMessage : undefined,
        phaseUpdatedAt: typeof body.phaseUpdatedAt === 'string' ? body.phaseUpdatedAt : undefined,
        buildPassed: typeof body.buildPassed === 'boolean' ? body.buildPassed : undefined,
      };
    }

    if (body.status === 'failed') {
      return {
        status: 'failed',
        cached: false,
        cacheKey: body.cacheKey,
        queuedAt: body.queuedAt,
        actionsUrl: body.actionsUrl,
        phase: 'failed',
        phaseMessage: typeof body.phaseMessage === 'string' ? body.phaseMessage : undefined,
        phaseUpdatedAt: typeof body.phaseUpdatedAt === 'string' ? body.phaseUpdatedAt : undefined,
        error: typeof body.error === 'string' ? body.error : undefined,
      };
    }

    return {
      status: 'not_found',
      cached: false,
      cacheKey: body.cacheKey,
      poolConfigured: body.poolConfigured,
    };
  } catch {
    return { status: 'not_found', cached: false };
  }
}

/**
 * Dispatches clean-room verification to the Cloudflare Worker gated public runner pool
 * (`POST /verify`), handling SHA cache hits, queued status, and automatic Reviewer Fork fallback.
 */
export async function dispatchWorkerVerification(options: {
  workerUrl: string;
  owner: string;
  repo: string;
  commitSha: string;
  subdir?: string;
  passcode?: string;
  oauthToken?: string;
  runComparator?: boolean;
  requireExportReplay?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<WorkerDispatchOutcome> {
  const baseUrl = options.workerUrl.trim().replace(/\/+$/, '');
  const fetchFn = options.fetchImpl ?? fetch;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (options.passcode?.trim()) {
    headers['X-Reviewer-Passcode'] = options.passcode.trim();
  }
  if (options.oauthToken?.trim()) {
    headers['Authorization'] = `Bearer ${options.oauthToken.trim()}`;
  }

  let res: Response;
  try {
    res = await fetchFn(`${baseUrl}/verify`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        owner: options.owner,
        repo: options.repo,
        commitSha: options.commitSha,
        subdir: options.subdir || '',
        runComparator: Boolean(options.runComparator),
        requireExportReplay: Boolean(options.requireExportReplay),
      }),
    });
  } catch (err) {
    return {
      kind: 'error',
      code: 'NETWORK_ERROR',
      message: `Could not reach cLEANsheet verification Worker: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const body = (await res.json().catch(() => ({}))) as {
    status?: string;
    error?: string;
    code?: string;
    fallback?: 'reviewer-fork' | 'local-cli';
    actionsUrl?: string;
    phase?: string;
    phaseMessage?: string;
    phaseUpdatedAt?: string;
    attestation?: unknown;
    quota?: WorkerDispatchOutcome['quota'];
  };

  if (res.status === 200 && body.status === 'cached' && body.attestation) {
    const attestation = parseDynamicReportV2(body.attestation, 'worker-verified-cache');
    if (!matchesAuditTarget(attestation, options) || (options.requireExportReplay && !acceptedReplay(attestation.verificationEvidence))) {
      return { kind: 'error', code: 'TARGET_MISMATCH', message: 'Target or replay policy mismatch.' };
    }
    return {
      kind: 'cached',
      message: 'Loaded cached clean-room verification result for this commit.',
      attestation,
    };
  }

  if (res.status === 202 && body.status === 'queued') {
    return {
      kind: 'queued',
      message: 'Clean-room verification queued on public ubuntu-latest runner (~2–10 min).',
      actionsUrl: body.actionsUrl,
      phase: parsePhase(body.phase),
      phaseMessage: typeof body.phaseMessage === 'string' ? body.phaseMessage : undefined,
      phaseUpdatedAt: typeof body.phaseUpdatedAt === 'string' ? body.phaseUpdatedAt : undefined,
      quota: body.quota,
    };
  }

  if (body.fallback) {
    return {
      kind: 'fallback',
      code: body.code ?? `HTTP_${res.status}`,
      message: body.error ?? `Shared pool unavailable (HTTP ${res.status}).`,
      fallback: body.fallback,
      quota: body.quota,
    };
  }

  return {
    kind: 'error',
    code: body.code ?? `HTTP_${res.status}`,
    message: body.error ?? `Verification dispatch failed (HTTP ${res.status}).`,
  };
}

/**
 * Checks GitHub Attestations API & Check Runs API for a commit (at most 1–2 REST calls).
 * Inspects DSSE metadata fields (`job_workflow_ref` + `runner_environment === "github-hosted"`).
 * Unattested Check Runs are returned with `source: "github-check-run"` so the UI labels them
 * honestly as `Self-Reported Dynamic Result`.
 */
export async function fetchGithubDynamicAttestation(options: {
  owner: string;
  repo: string;
  commitSha: string;
  /** Optional repo holding attestations (e.g. `<reviewer>/cleansheet-runner` or target repo). */
  attestationRepo?: string;
  /** Optional SHA-256 hex digest of `cleansheet-dynamic.v2.json` for direct Attestations API lookup. */
  subjectSha256?: string;
  pat?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<{
  attestation?: DynamicAttestationV2;
  provenanceNote: string;
}> {
  const fetchFn = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (options.pat?.trim()) {
    headers['Authorization'] = `Bearer ${options.pat.trim()}`;
  }

  const targetAttRepo = (options.attestationRepo?.trim() || `${options.owner}/${options.repo}`).replace(
    /^\/+|\/+$/g,
    '',
  );

  // 1. Check GitHub Sigstore Attestations API (if subjectSha256 provided, query exact digest)
  if (options.subjectSha256 && /^[0-9a-f]{64}$/i.test(options.subjectSha256.trim())) {
    const digest = `sha256:${options.subjectSha256.trim().toLowerCase()}`;
    try {
      const attRes = await fetchFn(
        `https://api.github.com/repos/${targetAttRepo}/attestations/${encodeURIComponent(digest)}`,
        { headers, signal: options.signal },
      );
      if (attRes.ok) {
        const attBody = (await attRes.json()) as {
          attestations?: Array<{ bundle?: unknown; repository_id?: number }>;
        };
        for (const item of attBody.attestations ?? []) {
          const check = inspectGitHubAttestationBundle(item.bundle, options.commitSha);
          if (check.metadataMatches && check.subjectDigests.includes(options.subjectSha256.toLowerCase())) {
            return { provenanceNote: 'Matching digest and workflow metadata found. Signature verification requires gh attestation verify. The uploaded report remains self-reported.' };
          }
        }
        return {
          provenanceNote:
            'Found GitHub attestation(s) for digest, but none matched ANRGUSC/cLEANsheet verify.yml on a github-hosted runner.',
        };
      }
    } catch {
      // Fall through to Check Runs lookup
    }
  }

  // 2. Fallback: Inspect GitHub Check Runs for `cLEANsheet Clean-Room Verify` on commitSha
  try {
    const crRes = await fetchFn(
      `https://api.github.com/repos/${encodeURIComponent(options.owner)}/${encodeURIComponent(options.repo)}/commits/${encodeURIComponent(options.commitSha)}/check-runs?per_page=30`,
      { headers, signal: options.signal },
    );
    if (!crRes.ok) {
      return {
        provenanceNote: `GitHub Check Runs lookup returned HTTP ${crRes.status}.`,
      };
    }
    const crBody = (await crRes.json()) as {
      check_runs?: Array<{
        name?: string;
        status?: string;
        conclusion?: string | null;
        html_url?: string;
        completed_at?: string | null;
      }>;
    };
    const match = (crBody.check_runs ?? []).find(
      (r) =>
        r.status === 'completed' &&
        typeof r.name === 'string' &&
        /cleansheet.*verify/i.test(r.name),
    );
    if (!match) {
      return {
        provenanceNote: 'No completed cLEANsheet Clean-Room Verify check run found on this commit.',
      };
    }

    const passed = match.conclusion === 'success';
    if (options.subjectSha256) return { provenanceNote: 'No verified signature for the uploaded report. Keeping the original result.' };
    return {
      attestation: {
        source: 'github-check-run',
        schemaVersion: 'cleansheet-dynamic.v2',
        commitSha: options.commitSha,
        buildStatus: passed ? 'pass' : 'fail_build',
        buildPassed: passed,
        axiomClean: passed,
        checkedTheorems: 0,
        unexpectedAxioms: [],
        checkRunUrl: match.html_url,
        executedAt: match.completed_at ?? undefined,
        trustLevel: 'self-reported',
      },
      provenanceNote:
        'Found a Check Run. Verify the downloaded report separately with gh attestation verify.',
    };
  } catch (err) {
    return {
      provenanceNote: `GitHub Check Runs lookup failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Dispatches clean-room verification onto the reviewer's own public fork
 * (`<reviewer>/cleansheet-runner`) using their transient GitHub PAT (`actions:write` on their fork).
 */
export async function dispatchReviewerForkVerification(options: {
  forkRepo: string;
  targetOwner: string;
  targetRepo: string;
  commitSha: string;
  subdir?: string;
  pat: string;
  ref?: string;
  runComparator?: boolean;
  requireExportReplay?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; message: string; actionsUrl?: string }> {
  const fork = options.forkRepo.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(fork)) {
    return {
      ok: false,
      message: 'Enter your public fork as <username>/cleansheet-runner.',
    };
  }
  const pat = options.pat.trim();
  if (!pat) {
    return {
      ok: false,
      message: 'A GitHub PAT with Actions: Read & Write permission on your fork is required to dispatch.',
    };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const workflowUrl = `https://api.github.com/repos/${fork}/actions/workflows/cleansheet-verify.yml/dispatches`;

  try {
    const res = await fetchFn(workflowUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${pat}`,
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify({
        ref: options.ref?.trim() || 'main',
        inputs: {
          target_repo: `${options.targetOwner}/${options.targetRepo}`,
          commit_sha: options.commitSha,
          subdir: options.subdir || '',
          run_comparator: Boolean(options.runComparator),
        },
      }),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        ok: false,
        message: `Dispatch to ${fork} failed (HTTP ${res.status}): ${text.slice(0, 240) || 'ensure cleansheet-verify.yml exists on main and Actions are enabled.'}`,
      };
    }

    return {
      ok: true,
      message: `Dispatched clean-room verification on ${fork} (runs on your free public GitHub Actions minutes with Sigstore provenance).`,
      actionsUrl: `https://github.com/${fork}/actions/workflows/cleansheet-verify.yml`,
    };
  } catch (err) {
    return {
      ok: false,
      message: `Network error dispatching to ${fork}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Computes the SHA-256 hex digest of an uploaded `cleansheet-dynamic.v2.json` file in-browser
 * using Web Crypto API for a metadata lookup in GitHub's Attestations API.
 */
export async function computeFileSha256Hex(bytes: ArrayBuffer): Promise<string | undefined> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return undefined;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
