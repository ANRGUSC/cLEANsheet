import { buildDynamicCacheKey } from '../../../src/core';
import type { WorkerKvStore } from '../../../cloudflare-worker/src/verify';
import type {
  FeedEntryRow,
  MonitorD1Database,
  MonitorR2Bucket,
} from '../types';
import {
  applyDynamicDecisionToStore,
  deriveDynamicMonitorStatus,
  lookupSharedVerifyCache,
  type PendingVerifyRecord,
} from './dynamic';

export interface ReconcileResult {
  reconciledIds: string[];
  failedIds: string[];
  stillPendingIds: string[];
}

/**
 * Polls shared `VERIFY_CACHE` KV for all `queued` feed entries in D1, merging completed
 * Sigstore-attested dynamic reports into D1 + R2 snapshots and flagging terminal failures.
 */
export async function reconcileQueuedEntries(
  db: MonitorD1Database | undefined,
  bucket: MonitorR2Bucket | undefined,
  kv: WorkerKvStore | undefined,
  options: { now?: Date; staleMinutes?: number } = {},
): Promise<ReconcileResult> {
  if (!db || !kv) {
    return { reconciledIds: [], failedIds: [], stillPendingIds: [] };
  }

  const nowMs = (options.now ?? new Date()).getTime();
  const staleMs = (options.staleMinutes ?? 45) * 60 * 1000;

  const { results } = await db
    .prepare(
      `SELECT id, repo_owner, repo_name, commit_sha, subdir, snapshot_r2_key, discovered_at
       FROM feed_entries
       WHERE dynamic_status = 'queued'`,
    )
    .all<
      Pick<
        FeedEntryRow,
        'id' | 'repo_owner' | 'repo_name' | 'commit_sha' | 'subdir' | 'snapshot_r2_key' | 'discovered_at'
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
      const status = deriveDynamicMonitorStatus(cached.attestation);
      await applyDynamicDecisionToStore(db, bucket, row.id, row.snapshot_r2_key, {
        status,
        dispatched: false,
        cacheHit: true,
        forceBypassPregate: false,
        attestation: cached.attestation,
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
        reason: pending.error ?? pending.phaseMessage ?? 'Clean-room runner failed.',
      });
      failedIds.push(row.id);
      continue;
    }

    const discoveredMs = Date.parse(row.discovered_at);
    if (Number.isFinite(discoveredMs) && nowMs - discoveredMs > staleMs) {
      await applyDynamicDecisionToStore(db, bucket, row.id, row.snapshot_r2_key, {
        status: 'runner_failed',
        dispatched: false,
        cacheHit: false,
        forceBypassPregate: false,
        reason: `Clean-room verification timed out waiting for VERIFY_CACHE after ${Math.round(staleMs / 60000)}m.`,
      });
      failedIds.push(row.id);
      continue;
    }

    stillPendingIds.push(row.id);
  }

  return { reconciledIds, failedIds, stillPendingIds };
}
