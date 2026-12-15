import {
  buildDynamicCacheKey,
  matchesAuditTarget,
  isCryptographicallyVerifiedAttestation,
  COMPACT_AUDIT_CEILING_LOC,
  evaluateStaticPreGate,
  rejectedCheck,
  TOOL_META,
  type DynamicAttestationV2,
  type ScorecardReportV1,
} from '../../../src/core';
import { resolveDispatchGitHubToken } from '../../../cloudflare-worker/src/github-app';
import type { WorkerKvStore } from '../../../cloudflare-worker/src/verify';
import { MONITOR_USER_AGENT } from '../arxiv/oai';
import { MAX_BOT_STATIC_FILES } from './static';
import {
  DEFAULT_BOT_MAX_OWNED_LOC,
  parsePositiveInt,
  type DynamicMonitorStatus,
  type FeedEntryRow,
  type MonitorD1Database,
  type MonitorEnv,
  type MonitorR2Bucket,
  type SnapshotV1,
} from '../types';

const PENDING_TTL_SECONDS = 25 * 60;

export interface CachedVerifyRecord {
  status: 'cached';
  cachedAt: string;
  attestation: DynamicAttestationV2;
}

export interface PendingVerifyRecord {
  status: 'queued' | 'failed';
  phase?: string;
  phaseMessage?: string;
  actionsUrl?: string;
  error?: string;
  dispatchedAt?: string;
}

export interface DispatchDecision {
  status: DynamicMonitorStatus;
  dispatched: boolean;
  cacheHit: boolean;
  forceBypassPregate: boolean;
  attestation?: DynamicAttestationV2;
  actionsUrl?: string;
  reason?: string;
}

export function deriveDynamicMonitorStatus(
  att: DynamicAttestationV2,
  staticTier?: string,
): DynamicMonitorStatus {
  const checkedTheorems = Number.isFinite(att.checkedTheorems) ? att.checkedTheorems : 0;
  if (rejectedCheck(att.verificationEvidence)) {
    return att.verificationEvidence?.sourceReplay.status === 'different_outcomes'
      ? 'build_failed'
      : 'axiom_failed';
  }
  if (att.buildPassed && att.axiomClean && checkedTheorems > 0) {
    if (!isCryptographicallyVerifiedAttestation(att, att.commitSha)) return 'runner_failed';
    return staticTier === 'Gold' ? 'verified_gold' : 'build_passed_static_silver';
  }
  if (att.buildPassed && (!att.axiomClean || checkedTheorems <= 0)) {
    return 'axiom_failed';
  }
  return 'build_failed';
}

const LEGACY_PASSING_VERIFIER_VERSIONS: readonly string[] = ['2.2.0', '2.1.0', '2.0.0'];

export async function lookupSharedVerifyCache(
  kv: WorkerKvStore | undefined,
  owner: string,
  repo: string,
  commitSha: string,
  subdir: string,
): Promise<CachedVerifyRecord | null> {
  if (!kv) return null;
  const key = buildDynamicCacheKey(owner, repo, commitSha, subdir);
  const raw = await kv.get(`result:${key}`);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as CachedVerifyRecord;
      if (parsed && parsed.status === 'cached' && parsed.attestation && matchesAuditTarget(parsed.attestation, {owner, repo, commitSha, subdir})) {
        return parsed;
      }
    } catch {
      // Ignore malformed cache entry
    }
  }
  // Keep previously cached Verified Gold / passing results warm across verifier bumps
  // (mirrors cloudflare-worker/src/verify.ts lookupCachedResult).
  for (const legacyVer of LEGACY_PASSING_VERIFIER_VERSIONS) {
    if (legacyVer === TOOL_META.verifierVersion) continue;
    const legacyKey = buildDynamicCacheKey(owner, repo, commitSha, subdir, legacyVer);
    const legacyRaw = await kv.get(`result:${legacyKey}`);
    if (!legacyRaw) continue;
    try {
      const parsed = JSON.parse(legacyRaw) as CachedVerifyRecord;
      if (
        parsed &&
        parsed.status === 'cached' &&
        parsed.attestation?.buildPassed && matchesAuditTarget(parsed.attestation, {owner, repo, commitSha, subdir}) &&
        parsed.attestation?.axiomClean &&
        (parsed.attestation?.checkedTheorems ?? 0) > 0
      ) {
        return parsed;
      }
    } catch {
      // Ignore malformed legacy cache entry
    }
  }
  return null;
}

/**
 * Evaluates the bot static pre-gate (up to `BOT_MAX_OWNED_LOC`, default 50,000 LoC),
 * checks the shared `VERIFY_CACHE` KV for existing attestations, and dispatches
 * `ANRGUSC/cLEANsheet/.github/workflows/verify.yml` via the `ANRGUSC` GitHub App.
 */
export async function evaluateAndDispatchCleanRoom(
  entry: Pick<FeedEntryRow, 'id' | 'repo_owner' | 'repo_name' | 'commit_sha' | 'subdir' | 'snapshot_r2_key'>,
  staticReport: ScorecardReportV1,
  env: MonitorEnv,
  options: {
    fetchImpl?: typeof fetch;
    dryRun?: boolean;
    remainingBotQuota?: number;
    now?: Date;
  } = {},
): Promise<DispatchDecision> {
  const maxOwnedLoc = parsePositiveInt(env.BOT_MAX_OWNED_LOC, DEFAULT_BOT_MAX_OWNED_LOC);
  const preGate = evaluateStaticPreGate(staticReport, { maxOwnedLoc });

  if (!preGate.eligible) {
    const onlyOverCap = preGate.exceedsCompactCeiling && preGate.reasons.length === 1;
    const isMegaRepoCap =
      staticReport.summary.incompleteScan &&
      staticReport.summary.ownedLeanFiles > MAX_BOT_STATIC_FILES;
    const reason = isMegaRepoCap
      ? `Mega-repo: ${staticReport.summary.ownedLeanFiles.toLocaleString()} .lean files exceeded the ${MAX_BOT_STATIC_FILES}-file Worker scan cap - audit via web/CLI.`
      : preGate.reasons.join(' ');
    return {
      status: onlyOverCap ? 'static_only_over_cap' : 'skipped_pregate',
      dispatched: false,
      cacheHit: false,
      forceBypassPregate: false,
      reason,
    };
  }

  // 1. Check shared VERIFY_CACHE KV before spending any runner minutes
  const cached = await lookupSharedVerifyCache(
    env.VERIFY_CACHE,
    entry.repo_owner,
    entry.repo_name,
    entry.commit_sha,
    entry.subdir,
  );
  if (cached) {
    const staticTier = staticReport.summary.incompleteScan ? 'Incomplete' : staticReport.summary.tier;
    const status = deriveDynamicMonitorStatus(cached.attestation, staticTier);
    const zeroThmReason =
      cached.attestation.buildPassed && (cached.attestation.checkedTheorems ?? 0) <= 0
        ? cached.attestation.axiomCheckError ??
          'Clean-room build exited 0, but Lean.collectAxioms audited 0 theorems (default build target compiled zero theorem declarations).'
        : undefined;
    return {
      status,
      dispatched: false,
      cacheHit: true,
      forceBypassPregate: false,
      attestation: cached.attestation,
      ...(zeroThmReason ? { reason: zeroThmReason } : {}),
    };
  }

  if (options.dryRun) {
    return {
      status: 'skipped_pregate',
      dispatched: false,
      cacheHit: false,
      forceBypassPregate: staticReport.summary.ownedLoc > COMPACT_AUDIT_CEILING_LOC,
      reason: 'Dry-run mode: clean-room workflow dispatch skipped.',
    };
  }

  if (options.remainingBotQuota !== undefined && options.remainingBotQuota <= 0) {
    return {
      status: 'skipped_pregate',
      dispatched: false,
      cacheHit: false,
      forceBypassPregate: false,
      reason: 'Bot daily clean-room dispatch quota reached.',
    };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const token = await resolveDispatchGitHubToken(env, fetchFn);
  if (!token) {
    return {
      status: 'runner_failed',
      dispatched: false,
      cacheHit: false,
      forceBypassPregate: false,
      reason: 'Missing GitHub App dispatch credentials in monitor-worker environment.',
    };
  }

  const dispatchRepo = env.VERIFY_DISPATCH_REPO?.trim() || 'ANRGUSC/cLEANsheet';
  const workflowRef = env.VERIFY_WORKFLOW_REF?.trim() || 'main';
  const forceBypassPregate = staticReport.summary.ownedLoc > COMPACT_AUDIT_CEILING_LOC;

  const dispatchUrl = `https://api.github.com/repos/${dispatchRepo}/actions/workflows/verify.yml/dispatches`;
  const res = await fetchFn(dispatchUrl, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': MONITOR_USER_AGENT,
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify({
      ref: workflowRef,
      inputs: {
        target_repo: `${entry.repo_owner}/${entry.repo_name}`,
        commit_sha: entry.commit_sha,
        subdir: entry.subdir,
        run_comparator: 'false',
        force_bypass_pregate: forceBypassPregate ? 'true' : 'false',
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    return {
      status: 'runner_failed',
      dispatched: false,
      cacheHit: false,
      forceBypassPregate,
      reason: `GitHub workflow dispatch failed (HTTP ${res.status}): ${errText.slice(0, 200)}`,
    };
  }

  // Record pending state in shared VERIFY_CACHE so interactive web visitors see live status
  if (env.VERIFY_CACHE) {
    const cacheKey = buildDynamicCacheKey(
      entry.repo_owner,
      entry.repo_name,
      entry.commit_sha,
      entry.subdir,
    );
    const nowIso = (options.now ?? new Date()).toISOString().replace(/\.\d{3}Z$/, 'Z');
    await env.VERIFY_CACHE.put(
      `pending:${cacheKey}`,
      JSON.stringify({
        status: 'queued',
        phase: 'queued',
        phaseMessage: 'Queued by cLEANsheet arXiv Monitor…',
        phaseUpdatedAt: nowIso,
        dispatchedAt: nowIso,
      }),
      { expirationTtl: PENDING_TTL_SECONDS },
    );
  }

  return {
    status: 'queued',
    dispatched: true,
    cacheHit: false,
    forceBypassPregate,
  };
}

export async function applyDynamicDecisionToStore(
  db: MonitorD1Database | undefined,
  bucket: MonitorR2Bucket | undefined,
  entryId: string,
  snapshotR2Key: string,
  decision: DispatchDecision,
): Promise<void> {
  const att = decision.attestation;
  if (db) {
    await db
      .prepare(
        `UPDATE feed_entries
         SET dynamic_status = ?,
             dynamic_verifier_version = ?,
             checked_theorems = ?,
             axiom_clean = ?,
             attestation_url = ?
         WHERE id = ?`,
      )
      .bind(
        decision.status,
        att?.verifierVersion ?? null,
        att ? att.checkedTheorems : null,
        att ? (att.axiomClean && (att.checkedTheorems ?? 0) > 0 ? 1 : 0) : null,
        att?.checkRunUrl ?? att?.attestationUrl ?? decision.actionsUrl ?? null,
        entryId,
      )
      .run();

    if (decision.reason) {
      await db
        .prepare('UPDATE operator_triage SET debug_notes = ? WHERE entry_id = ?')
        .bind(decision.reason, entryId)
        .run();
    } else if (
      decision.status === 'verified_gold' ||
      decision.status === 'build_passed_static_silver'
    ) {
      await db
        .prepare('UPDATE operator_triage SET debug_notes = NULL WHERE entry_id = ?')
        .bind(entryId)
        .run();
    }
  }

  if (bucket && att) {
    const obj = await bucket.get(snapshotR2Key);
    if (obj) {
      try {
        const snap = await obj.json<SnapshotV1>();
        snap.dynamicAttestation = att;
        await bucket.put(snapshotR2Key, JSON.stringify(snap, null, 2), {
          httpMetadata: { contentType: 'application/json; charset=utf-8' },
        });
      } catch {
        // Non-fatal: keep static snapshot intact
      }
    }
  }
}
