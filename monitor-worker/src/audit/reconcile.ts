import { buildDynamicCacheKey } from '../../../src/core';
import { resolveDispatchGitHubToken } from '../../../cloudflare-worker/src/github-app';
import type { WorkerKvStore } from '../../../cloudflare-worker/src/verify';
import { MONITOR_USER_AGENT } from '../arxiv/oai';
import type {
  FeedEntryRow,
  MonitorD1Database,
  MonitorEnv,
  MonitorR2Bucket,
} from '../types';
import {
  applyDynamicDecisionToStore,
  deriveDynamicMonitorStatus,
  lookupSharedVerifyCache,
  type PendingVerifyRecord,
} from './dynamic';

export const DEFAULT_RECONCILE_STALE_MINUTES = 20;

export interface ReconcileResult {
  reconciledIds: string[];
  failedIds: string[];
  stillPendingIds: string[];
}

interface GitHubRunStatus {
  status: string;
  conclusion: string | null;
}

const GH_ACTIONS_RUN_URL_RE = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/actions\/runs\/(\d+)/i;

async function fetchGitHubActionsRunStatus(
  actionsUrl: string,
  env: MonitorEnv | undefined,
  fetchFn: typeof fetch,
): Promise<GitHubRunStatus | null> {
  const match = GH_ACTIONS_RUN_URL_RE.exec(actionsUrl.trim());
  if (!match) return null;
  const [, owner, repo, runId] = match;
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner!)}/${encodeURIComponent(repo!)}/actions/runs/${encodeURIComponent(runId!)}`;
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': MONITOR_USER_AGENT,
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (env) {
    try {
      const token = await resolveDispatchGitHubToken(env, fetchFn);
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    } catch {
      // Fall back to public unauthenticated read for public ANRGUSC/cLEANsheet workflow runs
    }
  }
  try {
    const res = await fetchFn(apiUrl, { headers });
    if (!res.ok) return null;
    const data = (await res.json()) as { status?: string; conclusion?: string | null };
    if (typeof data.status !== 'string') return null;
    return { status: data.status, conclusion: data.conclusion ?? null };
  } catch {
    return null;
  }
}

const TERMINAL_FAILED_CONCLUSIONS = new Set([
  'cancelled',
  'timed_out',
  'failure',
  'startup_failure',
  'action_required',
]);

/**
 * Polls shared `VERIFY_CACHE` KV for all `queued` feed entries in D1, merging completed
 * Sigstore-attested dynamic reports into D1 + R2 snapshots, checking GitHub Actions run
 * status for hard runner timeouts/cancellations, and flagging stale runs after 20 minutes.
 */
export async function reconcileQueuedEntries(
  db: MonitorD1Database | undefined,
  bucket: MonitorR2Bucket | undefined,
  kv: WorkerKvStore | undefined,
  options: {
    now?: Date;
    staleMinutes?: number;
    env?: MonitorEnv;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<ReconcileResult> {
  if (!db || !kv) {
    return { reconciledIds: [], failedIds: [], stillPendingIds: [] };
  }

  const nowMs = (options.now ?? new Date()).getTime();
  const staleMinutes = options.staleMinutes ?? DEFAULT_RECONCILE_STALE_MINUTES;
  const staleMs = staleMinutes * 60 * 1000;
  const fetchFn = options.fetchImpl ?? fetch;

  const { results } = await db
    .prepare(
      `SELECT id, repo_owner, repo_name, commit_sha, subdir, static_tier, snapshot_r2_key, discovered_at
       FROM feed_entries
       WHERE dynamic_status = 'queued'`,
    )
    .all<
      Pick<
        FeedEntryRow,
        | 'id'
        | 'repo_owner'
        | 'repo_name'
        | 'commit_sha'
        | 'subdir'
        | 'static_tier'
        | 'snapshot_r2_key'
        | 'discovered_at'
      >
    >();

  const reconciledIds: string[] = [];
  const failedIds: string[] = [];
  const stillPendingIds: string[] = [];

  for (const row of results) {
    const cached = await lookupSharedVerifyCache(
      kv,
      row.repo_owner,
      row.repo_name,
      row.commit_sha,
      row.subdir,
    );

    if (cached) {
      const status = deriveDynamicMonitorStatus(cached.attestation, row.static_tier);
      const zeroThmReason =
        cached.attestation.buildPassed && (cached.attestation.checkedTheorems ?? 0) <= 0
          ? cached.attestation.axiomCheckError ??
            'Clean-room build exited 0, but Lean.collectAxioms audited 0 theorems (default build target compiled zero theorem declarations).'
          : undefined;
      await applyDynamicDecisionToStore(db, bucket, row.id, row.snapshot_r2_key, {
        status,
        dispatched: false,
        cacheHit: true,
        forceBypassPregate: false,
        attestation: cached.attestation,
        ...(zeroThmReason ? { reason: zeroThmReason } : {}),
      });
      reconciledIds.push(row.id);
      continue;
    }

    const cacheKey = buildDynamicCacheKey(
      row.repo_owner,
      row.repo_name,
      row.commit_sha,
      row.subdir,
    );
    const pendingRaw = await kv.get(`pending:${cacheKey}`);
    let pending: PendingVerifyRecord | null = null;
    if (pendingRaw) {
      try {
        pending = JSON.parse(pendingRaw) as PendingVerifyRecord;
      } catch {
        pending = null;
      }
    }

    if (pending?.status === 'failed') {
      await applyDynamicDecisionToStore(db, bucket, row.id, row.snapshot_r2_key, {
        status: 'runner_failed',
        dispatched: false,
        cacheHit: false,
        forceBypassPregate: false,
        actionsUrl: pending.actionsUrl,
        reason: pending.error ?? pending.phaseMessage ?? 'Clean-room runner failed.',
      });
      failedIds.push(row.id);
      continue;
    }

    // Check GitHub Actions run conclusion directly when actionsUrl is known (catches hard job timeouts where if: failure() never fires)
    if (pending?.actionsUrl && (options.fetchImpl || options.env)) {
      const ghRun = await fetchGitHubActionsRunStatus(pending.actionsUrl, options.env, fetchFn);
      if (ghRun && ghRun.status === 'completed' && ghRun.conclusion && TERMINAL_FAILED_CONCLUSIONS.has(ghRun.conclusion)) {
        // Re-check KV once in case /verify/record landed right as the job finished
        const justCached = await lookupSharedVerifyCache(
          kv,
          row.repo_owner,
          row.repo_name,
          row.commit_sha,
          row.subdir,
        );
        if (justCached) {
          const status = deriveDynamicMonitorStatus(justCached.attestation, row.static_tier);
          await applyDynamicDecisionToStore(db, bucket, row.id, row.snapshot_r2_key, {
            status,
            dispatched: false,
            cacheHit: true,
            forceBypassPregate: false,
            attestation: justCached.attestation,
          });
          reconciledIds.push(row.id);
          continue;
        }
        const conclusionDesc =
          ghRun.conclusion === 'cancelled' || ghRun.conclusion === 'timed_out'
            ? `GitHub Actions clean-room job ${ghRun.conclusion === 'timed_out' ? 'timed out' : 'was cancelled (hit runner timeout cap)'} before posting a report.`
            : `GitHub Actions clean-room job concluded with "${ghRun.conclusion}" before posting a report.`;
        await applyDynamicDecisionToStore(db, bucket, row.id, row.snapshot_r2_key, {
          status: 'runner_failed',
          dispatched: false,
          cacheHit: false,
          forceBypassPregate: false,
          actionsUrl: pending.actionsUrl,
          reason: conclusionDesc,
        });
        failedIds.push(row.id);
        continue;
      }
    }

    const referenceTimestamp = pending?.dispatchedAt ?? row.discovered_at;
    const referenceMs = Date.parse(referenceTimestamp);
    if (Number.isFinite(referenceMs) && nowMs - referenceMs > staleMs) {
      await applyDynamicDecisionToStore(db, bucket, row.id, row.snapshot_r2_key, {
        status: 'runner_failed',
        dispatched: false,
        cacheHit: false,
        forceBypassPregate: false,
        actionsUrl: pending?.actionsUrl,
        reason: `Clean-room verification timed out waiting for VERIFY_CACHE after ${Math.round(staleMs / 60000)}m (likely hit GitHub Actions runner timeout).`,
      });
      failedIds.push(row.id);
      continue;
    }

    stillPendingIds.push(row.id);
  }

  return { reconciledIds, failedIds, stillPendingIds };
}
