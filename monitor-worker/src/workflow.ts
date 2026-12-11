import {
  harvestOaiWindow,
  type ArxivOaiRecord,
} from './arxiv/oai';
import {
  fetchArxivCompanionAndLinks,
  screenArxivMetadata,
  type ParsedGithubTarget,
} from './arxiv/screen';
import {
  applyDynamicDecisionToStore,
  deriveDynamicMonitorStatus,
  evaluateAndDispatchCleanRoom,
  lookupSharedVerifyCache,
} from './audit/dynamic';
import {
  markImpactImprovementsNotified,
  runImpactCheckJob,
} from './audit/impact';
import { reconcileQueuedEntries } from './audit/reconcile';
import { classifyRole4Way, persistRoleTag } from './audit/role-tagger';
import {
  buildFeedEntryId,
  hasExistingFeedEntry,
  hasExistingRepoTargetAtCommit,
  hasPriorArxivVersionEntry,
  hasPriorEmailedPaperOrRepo,
  MAX_BOT_STATIC_FILES,
  persistStaticAudit,
  runWorkerStaticAudit,
} from './audit/static';
import {
  sendOperatorDigest,
  type DigestEntryItem,
  type DigestImpactImprovement,
  type SendDigestOutcome,
} from './email/digest';
import { buildOutreachDraft, persistOutreachDraft } from './email/drafts';
import {
  evaluateAndSendGoldAutoOutreach,
  isAutoOutreachGoldEnabled,
  isEligibleForGoldAutoOutreach,
  parseAutoOutreachPaceMs,
  runGoldBacklogOutreach,
  type AutoOutreachOutcome,
  type GoldBacklogOutreachParams,
} from './email/outreach';
import {
  discoverAndVerifyGithubTarget,
  fetchPublicGitHubContactHint,
  type PublicGitHubContactHint,
} from './github/discover';
import {
  DEFAULT_BOT_MAX_DAILY_BUILDS,
  DEFAULT_BOT_MAX_DAILY_FULLTEXT_FETCHES,
  DEFAULT_CLEANSHEET_WEB_URL,
  parseMonitorCategories,
  parsePositiveInt,
  type FeedEntryRow,
  type MonitorEnv,
  type MonitorRunRow,
  type OperatorTriageRow,
  type SnapshotV1,
} from './types';

export interface MonitorRunParams {
  fromDate?: string;
  untilDate?: string;
  dryRun?: boolean;
  skipDispatch?: boolean;
  skipEmail?: boolean;
  skipAutoOutreach?: boolean;
  forceSendDigest?: boolean;
  reconcileOnly?: boolean;
  backfillOnly?: boolean;
  checkImpact?: boolean;
  maxPollAttempts?: number;
  pollIntervalMs?: number;
  oaiDelayMs?: number;
  autoOutreachPaceMs?: number;
  /** Optional workflow-driven backlog outreach mode (skips OAI harvest & operator digest). */
  sendGoldOutreachOnly?: GoldBacklogOutreachParams;
}

export interface PipelineDeps {
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number, label?: string) => Promise<void>;
  runStep?: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
  now?: () => Date;
  runId?: string;
}

export interface PipelineRunSummary {
  run: MonitorRunRow;
  auditedEntries: FeedEntryRow[];
  reconciledIds: string[];
  failedIds: string[];
  stillPendingIds: string[];
  autoOutreachSentCount: number;
  autoOutreachOutcomes: AutoOutreachOutcome[];
  digest: SendDigestOutcome;
}

const DIGEST_STATIC_TIER_RANK: Record<string, number> = {
  Incomplete: 0,
  Bronze: 1,
  Silver: 2,
  Gold: 3,
};

function digestDynamicStatusRank(status: FeedEntryRow['dynamic_status']): number {
  switch (status) {
    case 'verified_gold':
      return 6;
    case 'build_passed_static_silver':
      return 5;
    case 'static_only_over_cap':
      return 4;
    case 'queued':
      return 3;
    case 'skipped_pregate':
      return 2;
    default:
      return 1;
  }
}

/**
 * Deterministic priority comparator used when deduplicating multiple candidate entries
 * for the same arXiv paper or repository within a digest batch.
 * Prefers stronger verification outcomes and static tiers over incomplete/pre-gate scans,
 * then higher attribution score, then newer arXiv version and discovery timestamp.
 */
export function compareDigestCandidatePriority(a: DigestEntryItem, b: DigestEntryItem): number {
  const dynDiff = digestDynamicStatusRank(b.entry.dynamic_status) - digestDynamicStatusRank(a.entry.dynamic_status);
  if (dynDiff !== 0) return dynDiff;

  const tierDiff =
    (DIGEST_STATIC_TIER_RANK[b.entry.static_tier] ?? 0) -
    (DIGEST_STATIC_TIER_RANK[a.entry.static_tier] ?? 0);
  if (tierDiff !== 0) return tierDiff;

  const attrDiff = (b.triage?.attribution_score ?? 0) - (a.triage?.attribution_score ?? 0);
  if (attrDiff !== 0) return attrDiff;

  const verDiff = b.entry.arxiv_version - a.entry.arxiv_version;
  if (verDiff !== 0) return verDiff;

  return b.entry.discovered_at.localeCompare(a.entry.discovered_at);
}

function formatUtcDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

async function resolveDateWindow(
  env: MonitorEnv,
  params: MonitorRunParams,
  now: Date,
): Promise<{ fromDate: string; untilDate: string }> {
  const untilDate = params.untilDate?.trim() || formatUtcDate(now);
  if (params.fromDate?.trim()) {
    return { fromDate: params.fromDate.trim(), untilDate };
  }

  if (env.MONITOR_DB) {
    const last = await env.MONITOR_DB.prepare(
      `SELECT oai_until_date FROM monitor_runs WHERE status IN ('completed', 'partial') ORDER BY started_at DESC LIMIT 1`,
    ).first<{ oai_until_date: string }>();
    if (last?.oai_until_date) {
      return { fromDate: last.oai_until_date, untilDate };
    }
  }

  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  return { fromDate: formatUtcDate(yesterday), untilDate };
}

async function saveRunRow(env: MonitorEnv, run: MonitorRunRow): Promise<void> {
  if (!env.MONITOR_DB) return;
  await env.MONITOR_DB.prepare(
    `INSERT INTO monitor_runs (
      run_id, started_at, finished_at, status,
      oai_from_date, oai_until_date,
      records_scanned, candidates_screened, fulltext_fetches,
      repos_audited, builds_dispatched, builds_reconciled,
      digest_sent_at, error_summary
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(run_id) DO UPDATE SET
      finished_at = excluded.finished_at,
      status = excluded.status,
      records_scanned = excluded.records_scanned,
      candidates_screened = excluded.candidates_screened,
      fulltext_fetches = excluded.fulltext_fetches,
      repos_audited = excluded.repos_audited,
      builds_dispatched = excluded.builds_dispatched,
      builds_reconciled = excluded.builds_reconciled,
      digest_sent_at = excluded.digest_sent_at,
      error_summary = excluded.error_summary`,
  )
    .bind(
      run.run_id,
      run.started_at,
      run.finished_at,
      run.status,
      run.oai_from_date,
      run.oai_until_date,
      run.records_scanned,
      run.candidates_screened,
      run.fulltext_fetches,
      run.repos_audited,
      run.builds_dispatched,
      run.builds_reconciled,
      run.digest_sent_at,
      run.error_summary,
    )
    .run();
}

async function defaultSleep(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function loadAllEntriesFromDb(
  env: MonitorEnv,
): Promise<Array<{ entry: FeedEntryRow; triage: OperatorTriageRow | null }>> {
  if (!env.MONITOR_DB) return [];
  const { results: entries } = await env.MONITOR_DB.prepare(
    `SELECT * FROM feed_entries ORDER BY discovered_at DESC LIMIT 100`,
  ).all<FeedEntryRow>();

  const out: Array<{ entry: FeedEntryRow; triage: OperatorTriageRow | null }> = [];
  for (const entry of entries) {
    const triage = await env.MONITOR_DB.prepare('SELECT * FROM operator_triage WHERE entry_id = ?')
      .bind(entry.id)
      .first<OperatorTriageRow>();
    out.push({ entry, triage });
  }
  return out;
}

async function loadUnemailedEntriesFromDb(
  env: MonitorEnv,
): Promise<Array<{ entry: FeedEntryRow; triage: OperatorTriageRow | null }>> {
  if (!env.MONITOR_DB) return [];
  const { results: entries } = await env.MONITOR_DB.prepare(
    `SELECT f.*
     FROM feed_entries f
     LEFT JOIN operator_triage t ON t.entry_id = f.id
     WHERE t.digest_emailed_at IS NULL
     ORDER BY f.discovered_at DESC
     LIMIT 100`,
  ).all<FeedEntryRow>();

  const out: Array<{ entry: FeedEntryRow; triage: OperatorTriageRow | null }> = [];
  for (const entry of entries) {
    const triage = await env.MONITOR_DB.prepare('SELECT * FROM operator_triage WHERE entry_id = ?')
      .bind(entry.id)
      .first<OperatorTriageRow>();
    out.push({ entry, triage });
  }
  return out;
}

/**
 * Executes the full Phase 1 daily arXiv monitoring pipeline:
 * OAI-PMH harvest -> deterministic Lean screen -> GitHub repo verify & SHA pin ->
 * Worker static audit -> optional non-blocking 4-way role tag -> 50k-LoC clean-room dispatch ->
 * shared VERIFY_CACHE reconciliation -> positive-first drafts -> operator digest email.
 *
 * All side-effecting steps run via `deps.runStep` (`step.do(...)` inside Cloudflare Workflows)
 * so durable `step.sleep(...)` replays never re-harvest arXiv or lose state.
 */
export async function runDailyMonitorPipeline(
  env: MonitorEnv,
  params: MonitorRunParams = {},
  deps: PipelineDeps = {},
): Promise<PipelineRunSummary> {
  const fetchFn = deps.fetchImpl ?? fetch;
  const sleepFn = deps.sleepImpl ?? defaultSleep;
  const runStep = deps.runStep ?? (async <T>(_name: string, fn: () => Promise<T>) => fn());
  const nowFn = deps.now ?? (() => new Date());

  if (params.sendGoldOutreachOnly) {
    const startedIso = nowFn().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const backlog = await runGoldBacklogOutreach(env, params.sendGoldOutreachOnly, {
      fetchImpl: fetchFn,
      sleepImpl: sleepFn,
      runStep,
      now: nowFn,
    });
    const finishedIso = nowFn().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const run: MonitorRunRow = {
      run_id: deps.runId ?? `backlog-${startedIso.replace(/[:.]/g, '-')}`,
      started_at: startedIso,
      finished_at: finishedIso,
      status: 'completed',
      oai_from_date: startedIso.slice(0, 10),
      oai_until_date: startedIso.slice(0, 10),
      records_scanned: 0,
      candidates_screened: 0,
      fulltext_fetches: 0,
      repos_audited: 0,
      builds_dispatched: 0,
      builds_reconciled: 0,
      digest_sent_at: null,
      error_summary: null,
    };
    return {
      run,
      auditedEntries: [],
      reconciledIds: [],
      failedIds: [],
      stillPendingIds: [],
      autoOutreachSentCount: backlog.sentCount,
      autoOutreachOutcomes: backlog.results,
      digest: {
        sent: false,
        reason: 'sendGoldOutreachOnly mode: operator digest skipped.',
        rendered: { subject: '', text: '', html: '' },
      },
    };
  }

  const categories = parseMonitorCategories(env.ARXIV_CATEGORIES);
  const maxDailyBuilds = parsePositiveInt(env.BOT_MAX_DAILY_BUILDS, DEFAULT_BOT_MAX_DAILY_BUILDS);
  const maxFullTextFetches = parsePositiveInt(
    env.BOT_MAX_DAILY_FULLTEXT_FETCHES,
    DEFAULT_BOT_MAX_DAILY_FULLTEXT_FETCHES,
  );
  const webBaseUrl = env.CLEANSHEET_WEB_URL?.trim() || DEFAULT_CLEANSHEET_WEB_URL;

  const init = await runStep('init-run', async () => {
    const startedAt = nowFn();
    const startedIso = startedAt.toISOString().replace(/\.\d{3}Z$/, 'Z');
    const runId = deps.runId ?? `run-${startedIso.replace(/[:.]/g, '-')}`;
    const { fromDate, untilDate } = await resolveDateWindow(env, params, startedAt);
    const initialRun: MonitorRunRow = {
      run_id: runId,
      started_at: startedIso,
      finished_at: null,
      status: 'running',
      oai_from_date: fromDate,
      oai_until_date: untilDate,
      records_scanned: 0,
      candidates_screened: 0,
      fulltext_fetches: 0,
      repos_audited: 0,
      builds_dispatched: 0,
      builds_reconciled: 0,
      digest_sent_at: null,
      error_summary: null,
    };
    await saveRunRow(env, initialRun);
    return initialRun;
  });

  const run: MonitorRunRow = { ...init };
  const auditedEntries: FeedEntryRow[] = [];
  const triageByEntryId = new Map<string, OperatorTriageRow>();
  let remainingBuildQuota = maxDailyBuilds;

  try {
    if (!params.reconcileOnly && !params.backfillOnly) {
      // 1. Polite OAI-PMH harvest (each page memoized via runStep)
      const harvest = await harvestOaiWindow({
        categories,
        fromDate: run.oai_from_date,
        untilDate: run.oai_until_date,
        fetchImpl: fetchFn,
        sleepImpl: (ms) => sleepFn(ms, 'oai-pacing'),
        runStep,
        minDelayMs: params.oaiDelayMs ?? 4000,
      });
      run.records_scanned = harvest.records.length;

      // 2. Metadata screening + bounded full-text link recovery
      const candidates: Array<{
        record: ArxivOaiRecord;
        targets: ParsedGithubTarget[];
        hasCompanionTex: boolean;
      }> = [];

      for (const record of harvest.records) {
        const screened = screenArxivMetadata(record);
        if (!screened.isCandidate) continue;
        run.candidates_screened += 1;

        let targets = screened.githubTargets;
        let hasCompanionTex = false;

        if (screened.needsFullTextFallback && run.fulltext_fetches < maxFullTextFetches) {
          if (run.fulltext_fetches > 0) {
            await sleepFn(params.oaiDelayMs ?? 4000, 'arxiv-fulltext-pacing');
          }
          run.fulltext_fetches += 1;
          const safeId = record.arxivId.replace(/[^A-Za-z0-9_-]/g, '_');
          const fallbackMeta = await runStep(`fulltext-${safeId}`, async () => {
            const fb = await fetchArxivCompanionAndLinks(record.arxivId, { fetchImpl: fetchFn });
            return {
              githubTargets: fb.githubTargets,
              hasTex: Object.keys(fb.texFiles).length > 0,
            };
          });
          targets = fallbackMeta.githubTargets;
          hasCompanionTex = fallbackMeta.hasTex;
        }

        if (targets.length > 0) {
          candidates.push({ record, targets, hasCompanionTex });
        }
      }

      // 3-6. GitHub repo verification, static audit, role tag, and clean-room dispatch
      let targetIdx = 0;
      for (const cand of candidates) {
        const seenResolvedTargetForPaper = new Set<string>();
        for (const target of cand.targets) {
          targetIdx += 1;
          const stepQuota = remainingBuildQuota;
          const stepResult = await runStep(`audit-target-${targetIdx}`, async () => {
            const discovered = await discoverAndVerifyGithubTarget(cand.record, target, env, {
              fetchImpl: fetchFn,
            });
            if (!discovered.ok) {
              return { audited: false as const };
            }

            const resolvedRepoKey = `${discovered.meta.owner.toLowerCase()}/${discovered.meta.repo.toLowerCase()}::${discovered.subdir.toLowerCase()}`;
            if (seenResolvedTargetForPaper.has(resolvedRepoKey)) {
              return { audited: false as const };
            }

            const entryId = await buildFeedEntryId(
              cand.record.arxivId,
              cand.record.version,
              discovered.meta.owner,
              discovered.meta.repo,
              discovered.commitSha,
              discovered.subdir,
            );

            if (env.MONITOR_DB && (await hasExistingFeedEntry(env.MONITOR_DB, entryId))) {
              return { audited: false as const };
            }

            // Skip redundant re-audit if an earlier arXiv version already audited this exact repo+commit
            if (
              env.MONITOR_DB &&
              (await hasExistingRepoTargetAtCommit(
                env.MONITOR_DB,
                discovered.meta.owner,
                discovered.meta.repo,
                discovered.commitSha,
                discovered.subdir,
              ))
            ) {
              return { audited: false as const };
            }

            const hasPrior = env.MONITOR_DB
              ? await hasPriorArxivVersionEntry(env.MONITOR_DB, cand.record.arxivId, cand.record.version)
              : false;
            const priorEmailed = env.MONITOR_DB
              ? await hasPriorEmailedPaperOrRepo(
                  env.MONITOR_DB,
                  cand.record.arxivId,
                  discovered.meta.owner,
                  discovered.meta.repo,
                  discovered.subdir,
                  entryId,
                )
              : false;

            const staticAudit = await runWorkerStaticAudit(discovered, cand.record, {
              webBaseUrl,
              hasPriorVersionEntry: hasPrior,
              fetchImpl: fetchFn,
              now: nowFn(),
            });

            // Option A: If this paper or repo+subdir was already emailed, keep the public
            // feed/showcase fresh with the new commit, but suppress any repeat discovery card
            // or cold outreach draft (material upgrades surface once via the impact banner).
            if (priorEmailed) {
              const suppressedIso = nowFn().toISOString().replace(/\.\d{3}Z$/, 'Z');
              staticAudit.triage.digest_emailed_at = suppressedIso;
              staticAudit.triage.operator_status = 'dismissed';
              staticAudit.triage.debug_notes =
                'Suppressed repeat digest card: prior alert already sent for this paper or repository.';
            }

            await persistStaticAudit(env.MONITOR_DB, env.SNAPSHOT_BUCKET, staticAudit);

            const roleTag = await classifyRole4Way(
              {
                record: cand.record,
                repoFullName: `${discovered.meta.owner}/${discovered.meta.repo}`,
                readmeExcerpt: discovered.readmeText,
                sampleLeanPaths: discovered.allPaths.filter((p) => p.toLowerCase().endsWith('.lean')),
              },
              env,
              { fetchImpl: fetchFn },
            );
            staticAudit.feedEntry.role_4way = roleTag.label;
            staticAudit.feedEntry.role_confidence = roleTag.confidence;
            staticAudit.feedEntry.role_model = roleTag.model;
            await persistRoleTag(
              env.MONITOR_DB,
              env.SNAPSHOT_BUCKET,
              staticAudit.feedEntry.id,
              staticAudit.feedEntry.snapshot_r2_key,
              roleTag,
            );

            const dispatchDecision = await evaluateAndDispatchCleanRoom(
              staticAudit.feedEntry,
              staticAudit.report,
              env,
              {
                fetchImpl: fetchFn,
                dryRun: Boolean(params.dryRun || params.skipDispatch),
                remainingBotQuota: stepQuota,
                now: nowFn(),
              },
            );

            staticAudit.feedEntry.dynamic_status = dispatchDecision.status;
            if (dispatchDecision.attestation) {
              staticAudit.feedEntry.dynamic_verifier_version =
                dispatchDecision.attestation.verifierVersion ?? null;
              staticAudit.feedEntry.checked_theorems = dispatchDecision.attestation.checkedTheorems;
              staticAudit.feedEntry.axiom_clean =
                dispatchDecision.attestation.axiomClean &&
                (dispatchDecision.attestation.checkedTheorems ?? 0) > 0
                  ? 1
                  : 0;
              staticAudit.feedEntry.attestation_url =
                dispatchDecision.attestation.checkRunUrl ??
                dispatchDecision.attestation.attestationUrl ??
                null;
            }

            await applyDynamicDecisionToStore(
              env.MONITOR_DB,
              env.SNAPSHOT_BUCKET,
              staticAudit.feedEntry.id,
              staticAudit.feedEntry.snapshot_r2_key,
              dispatchDecision,
            );

            return {
              audited: true as const,
              entry: staticAudit.feedEntry,
              triage: staticAudit.triage,
              dispatched: dispatchDecision.dispatched,
              cacheHit: dispatchDecision.cacheHit,
            };
          });

          if (stepResult.audited) {
            const resolvedRepoKey = `${stepResult.entry.repo_owner.toLowerCase()}/${stepResult.entry.repo_name.toLowerCase()}::${stepResult.entry.subdir.toLowerCase()}`;
            seenResolvedTargetForPaper.add(resolvedRepoKey);
            run.repos_audited += 1;
            if (stepResult.dispatched) {
              run.builds_dispatched += 1;
              remainingBuildQuota -= 1;
            }
            if (stepResult.cacheHit) {
              run.builds_reconciled += 1;
            }
            auditedEntries.push(stepResult.entry);
            triageByEntryId.set(stepResult.entry.id, stepResult.triage);
          }
        }
      }
    }

    // 7. Bounded reconciliation against shared VERIFY_CACHE KV (also covers carry-over queued runs)
    let reconciledIds: string[] = [];
    let failedIds: string[] = [];
    let stillPendingIds: string[] = [];

    const maxPollAttempts =
      params.maxPollAttempts ?? (params.dryRun || params.backfillOnly ? 1 : 8);
    const pollIntervalMs = params.pollIntervalMs ?? 3 * 60 * 1000;

    for (let attempt = 0; attempt < maxPollAttempts; attempt++) {
      if (attempt > 0) {
        await sleepFn(pollIntervalMs, `reconcile-poll-${attempt}`);
      }
      const rec = await runStep(`reconcile-check-${attempt + 1}`, async () =>
        reconcileQueuedEntries(env.MONITOR_DB, env.SNAPSHOT_BUCKET, env.VERIFY_CACHE, {
          now: nowFn(),
          env,
          fetchImpl: fetchFn,
        }),
      );
      reconciledIds = Array.from(new Set([...reconciledIds, ...rec.reconciledIds]));
      failedIds = Array.from(new Set([...failedIds, ...rec.failedIds]));
      stillPendingIds = rec.stillPendingIds;
      if (stillPendingIds.length === 0) break;
    }

    run.builds_reconciled += reconciledIds.length;

    // 7b. Weekly Friday (or explicitly requested) automatic feedback-impact check (T18)
    // Only check entries discovered and emailed in PRIOR runs (exclude entries audited in this run).
    const shouldCheckImpact =
      params.checkImpact === true ||
      (params.checkImpact !== false && !params.backfillOnly && nowFn().getUTCDay() === 5);
    const impactImprovements: DigestImpactImprovement[] = shouldCheckImpact
      ? await runStep('weekly-impact-check', async () => {
          try {
            const impact = await runImpactCheckJob(env, {
              fetchImpl: fetchFn,
              now: nowFn(),
              excludeEntryIds: auditedEntries.map((e) => e.id),
              discoveredBeforeIso: run.started_at,
            });
            return impact.improvements;
          } catch {
            // Non-fatal: never block daily digest if impact table or GitHub check fails
            return [];
          }
        })
      : [];

    // 8a. Load all unemailed entries (or all entries in backfillOnly mode),
    //     refresh unclassified roles, re-align dynamic statuses & positive-first drafts.
    //     Return compact serializable items (without heavy R2 snapshots) to stay well under Workflow step limits.
    const prepared = await runStep('prepare-digest-items', async () => {
      const dbEntries = params.backfillOnly
        ? await loadAllEntriesFromDb(env)
        : await loadUnemailedEntriesFromDb(env);
      const itemMap = new Map<string, DigestEntryItem>();

      for (const row of dbEntries) {
        itemMap.set(row.entry.id, { entry: row.entry, triage: row.triage });
      }
      for (const entry of auditedEntries) {
        const triage = triageByEntryId.get(entry.id) ?? null;
        if (!params.backfillOnly && triage?.digest_emailed_at) {
          continue;
        }
        if (!itemMap.has(entry.id)) {
          itemMap.set(entry.id, { entry, triage });
        }
      }

      // Option A deduplication safety net: never email a paper or repo+subdir that was already
      // emailed in a prior digest (or twice within the same batch).
      // Rank candidates by verification quality & attribution score so a paper linking to multiple
      // repos/commits surfaces its strongest verified result rather than an arbitrary last-audited row.
      const candidateItems = Array.from(itemMap.values()).sort(compareDigestCandidatePriority);
      const dedupedItems: DigestEntryItem[] = [];
      if (params.backfillOnly) {
        dedupedItems.push(...candidateItems);
      } else {
        const seenArxivInBatch = new Set<string>();
        const seenRepoInBatch = new Set<string>();
        const suppressIso = nowFn().toISOString().replace(/\.\d{3}Z$/, 'Z');
        for (const item of candidateItems) {
          const e = item.entry;
          const arxivKey = e.arxiv_id.toLowerCase();
          const repoKey = `${e.repo_owner.toLowerCase()}/${e.repo_name.toLowerCase()}::${e.subdir}`;
          const dupInBatch = seenArxivInBatch.has(arxivKey) || seenRepoInBatch.has(repoKey);
          const dupInHistory =
            !dupInBatch && env.MONITOR_DB
              ? await hasPriorEmailedPaperOrRepo(
                  env.MONITOR_DB,
                  e.arxiv_id,
                  e.repo_owner,
                  e.repo_name,
                  e.subdir,
                  e.id,
                )
              : false;
          if (dupInBatch || dupInHistory) {
            if (env.MONITOR_DB) {
              await env.MONITOR_DB.prepare(
                `UPDATE operator_triage
                 SET digest_emailed_at = COALESCE(digest_emailed_at, ?),
                     operator_status = CASE WHEN operator_status = 'pending' THEN 'dismissed' ELSE operator_status END,
                     debug_notes = COALESCE(debug_notes, ?)
                 WHERE entry_id = ?`,
              )
                .bind(
                  suppressIso,
                  'Suppressed repeat digest card: prior alert already sent for this paper or repository.',
                  e.id,
                )
                .run();
            }
            continue;
          }
          seenArxivInBatch.add(arxivKey);
          seenRepoInBatch.add(repoKey);
          dedupedItems.push(item);
        }
      }

      const compactItems: Array<{
        entry: FeedEntryRow;
        triage: Partial<OperatorTriageRow>;
        contactHint: PublicGitHubContactHint | null;
      }> = [];
      const contactCache = new Map<string, PublicGitHubContactHint | null>();
      const roleDiagnostics: Array<{ arxivId: string; label: string; model: string | null; note?: string }> = [];

      for (const item of dedupedItems) {
        const entry = item.entry;
        let loadedSnap: SnapshotV1 | null = null;
        if (env.SNAPSHOT_BUCKET) {
          const snapObj = await env.SNAPSHOT_BUCKET.get(entry.snapshot_r2_key);
          if (snapObj) {
            try {
              loadedSnap = await snapObj.json<SnapshotV1>();
            } catch {
              loadedSnap = null;
            }
          }
        }

        // Refresh optional role tag for unclassified entries if API key is now available
        if (
          entry.role_4way === 'unclassified' &&
          env.ROLE_TAGGER_API_KEY?.trim() &&
          env.ROLE_TAGGER_ENABLED?.toLowerCase() !== 'false'
        ) {
          const categoriesArr = (() => {
            try {
              return JSON.parse(entry.categories_json) as string[];
            } catch {
              return [entry.primary_category];
            }
          })();
          const authorsArr = (() => {
            try {
              return JSON.parse(entry.authors_json) as string[];
            } catch {
              return [];
            }
          })();
          const roleTag = await classifyRole4Way(
            {
              record: {
                arxivId: entry.arxiv_id,
                version: entry.arxiv_version,
                v1SubmittedAt: entry.submitted_at,
                latestUpdatedAt: entry.updated_at,
                title: entry.title,
                abstract: entry.title,
                authors: authorsArr,
                primaryCategory: entry.primary_category,
                allCategories: categoriesArr,
                matchedTargetCategories: categoriesArr,
                comments: null,
              },
              repoFullName: `${entry.repo_owner}/${entry.repo_name}${entry.subdir ? `/${entry.subdir}` : ''}`,
              readmeExcerpt: '',
              sampleLeanPaths: [],
            },
            env,
            { fetchImpl: fetchFn },
          );
          roleDiagnostics.push({
            arxivId: entry.arxiv_id,
            label: roleTag.label,
            model: roleTag.model,
            ...(roleTag.rationale ? { note: roleTag.rationale.slice(0, 160) } : {}),
          });
          if (roleTag.label !== 'unclassified') {
            entry.role_4way = roleTag.label;
            entry.role_confidence = roleTag.confidence;
            entry.role_model = roleTag.model;
            await persistRoleTag(
              env.MONITOR_DB,
              env.SNAPSHOT_BUCKET,
              entry.id,
              entry.snapshot_r2_key,
              roleTag,
            );
          }
        }

        // Backfill clear mega-repo debug note on Worker-capped Incomplete scans
        if (
          entry.static_tier === 'Incomplete' &&
          entry.owned_lean_files > MAX_BOT_STATIC_FILES &&
          env.MONITOR_DB
        ) {
          const megaNote = `Mega-repo: ${entry.owned_lean_files.toLocaleString()} .lean files exceeded the ${MAX_BOT_STATIC_FILES}-file Worker scan cap - audit via web/CLI.`;
          if (item.triage?.debug_notes !== megaNote) {
            await env.MONITOR_DB.prepare('UPDATE operator_triage SET debug_notes = ? WHERE entry_id = ?')
              .bind(megaNote, entry.id)
              .run();
            if (item.triage) {
              item.triage.debug_notes = megaNote;
            }
          }
        }

        let att = loadedSnap?.dynamicAttestation ?? null;
        if (env.VERIFY_CACHE) {
          const cached = await lookupSharedVerifyCache(
            env.VERIFY_CACHE,
            entry.repo_owner,
            entry.repo_name,
            entry.commit_sha,
            entry.subdir,
          );
          if (cached) {
            att = cached.attestation;
          }
        }
        if (att) {
          const derivedStatus = deriveDynamicMonitorStatus(att, entry.static_tier);
          const zeroThmReason =
            att.buildPassed && (att.checkedTheorems ?? 0) <= 0
              ? att.axiomCheckError ??
                'Clean-room build exited 0, but Lean.collectAxioms audited 0 theorems (default build target compiled zero theorem declarations).'
              : undefined;
          entry.dynamic_status = derivedStatus;
          entry.checked_theorems = att.checkedTheorems;
          entry.axiom_clean = att.axiomClean && (att.checkedTheorems ?? 0) > 0 ? 1 : 0;
          entry.attestation_url = att.checkRunUrl ?? att.attestationUrl ?? entry.attestation_url ?? null;
          if (loadedSnap) {
            loadedSnap.dynamicAttestation = att;
          }
          await applyDynamicDecisionToStore(
            env.MONITOR_DB,
            env.SNAPSHOT_BUCKET,
            entry.id,
            entry.snapshot_r2_key,
            {
              status: derivedStatus,
              dispatched: false,
              cacheHit: true,
              forceBypassPregate: false,
              attestation: att,
              ...(zeroThmReason ? { reason: zeroThmReason } : {}),
            },
          );
          if (zeroThmReason && item.triage) {
            item.triage.debug_notes = zeroThmReason;
          }
        }

        const ownerKey = entry.repo_owner.toLowerCase();
        let contactHint: PublicGitHubContactHint | null = null;
        if (contactCache.has(ownerKey)) {
          contactHint = contactCache.get(ownerKey) ?? null;
        } else {
          contactHint = await fetchPublicGitHubContactHint(entry.repo_owner, env, {
            fetchImpl: fetchFn,
          });
          contactCache.set(ownerKey, contactHint);
        }

        const draft = buildOutreachDraft(entry, att, loadedSnap?.staticReport, {
          shortLinkBaseUrl: env.SHORT_LINK_BASE_URL,
        });
        await persistOutreachDraft(env.MONITOR_DB, entry.id, draft);
        const mergedTriage: Partial<OperatorTriageRow> = {
          ...(item.triage ?? {}),
          draft_outreach_kind: draft.kind,
          draft_email_subject: draft.subject,
          draft_email_body: draft.body,
        };
        compactItems.push({
          entry,
          triage: mergedTriage,
          contactHint,
        });
      }

      return { compactItems, roleDiagnostics };
    });

    // Keep in-memory auditedEntries synchronized with reconciled DB fields
    for (const item of prepared.compactItems) {
      const auditedIdx = auditedEntries.findIndex((a) => a.id === item.entry.id);
      if (auditedIdx >= 0) {
        auditedEntries[auditedIdx] = { ...item.entry };
      }
    }

    // 8b. Metered Verified Gold automated author outreach (top-level durable step.sleep between sends)
    const autoOutreachOutcomes: AutoOutreachOutcome[] = [];
    const autoOutreachByEntryId = new Map<string, AutoOutreachOutcome>();
    const autoOutreachDryRun = Boolean(
      params.dryRun || params.skipEmail || params.skipAutoOutreach || params.backfillOnly,
    );
    const autoOutreachPaceMs = params.autoOutreachPaceMs ?? parseAutoOutreachPaceMs(env);
    let autoOutreachSentCount = 0;

    if (!autoOutreachDryRun && isAutoOutreachGoldEnabled(env)) {
      for (const item of prepared.compactItems) {
        const elig = isEligibleForGoldAutoOutreach(item.entry, item.triage);
        if (!elig.eligible) continue;

        if (autoOutreachSentCount > 0 && autoOutreachPaceMs > 0) {
          await sleepFn(autoOutreachPaceMs, 'auto-outreach-pace');
        }

        const stepSuffix = item.entry.id.slice(0, 12);
        const sentSoFar = autoOutreachSentCount;
        const outcome = await runStep(`auto-outreach-${stepSuffix}`, async () =>
          evaluateAndSendGoldAutoOutreach(item.entry, item.triage, env, {
            contactHint: item.contactHint,
            fetchImpl: fetchFn,
            now: nowFn(),
            dryRun: autoOutreachDryRun,
            sentSoFarInRun: sentSoFar,
          }),
        );
        autoOutreachOutcomes.push(outcome);
        autoOutreachByEntryId.set(item.entry.id, outcome);
        if (outcome.sent) {
          autoOutreachSentCount += 1;
        }
      }
    }

    // 8c. Reload snapshots, merge auto-outreach outcomes into operator digest, and send digest
    const digest = await runStep('finalize-and-send-digest', async () => {
      const digestItems: DigestEntryItem[] = [];
      for (const item of prepared.compactItems) {
        let loadedSnap: SnapshotV1 | null = null;
        if (env.SNAPSHOT_BUCKET) {
          const snapObj = await env.SNAPSHOT_BUCKET.get(item.entry.snapshot_r2_key);
          if (snapObj) {
            try {
              loadedSnap = await snapObj.json<SnapshotV1>();
            } catch {
              loadedSnap = null;
            }
          }
        }

        const outcome = autoOutreachByEntryId.get(item.entry.id);
        const mergedTriage: Partial<OperatorTriageRow> = {
          ...item.triage,
          ...(outcome
            ? {
                auto_outreach_status: outcome.status,
                auto_outreach_sent_at: outcome.sentAt,
                auto_outreach_recipients:
                  outcome.recipients.length > 0 ? JSON.stringify(outcome.recipients) : null,
                auto_outreach_email_source: outcome.emailSource,
                auto_outreach_error: outcome.sent ? null : (outcome.reason ?? null),
                ...(outcome.sent ? { operator_status: 'sent' as const } : {}),
              }
            : {}),
        };

        digestItems.push({
          entry: item.entry,
          triage: mergedTriage,
          snapshot: loadedSnap,
          contactHint: item.contactHint,
        });
      }

      const sendOutcome = await sendOperatorDigest(env, {
        run,
        entries: digestItems,
        impactImprovements,
        now: nowFn(),
        forceSend: params.forceSendDigest,
        dryRun: Boolean(params.dryRun || params.skipEmail || params.backfillOnly),
      });

      const finishedIso = nowFn().toISOString().replace(/\.\d{3}Z$/, 'Z');
      run.finished_at = finishedIso;
      run.status = 'completed';
      if (sendOutcome.sent) {
        run.digest_sent_at = finishedIso;
        if (env.MONITOR_DB) {
          for (const item of digestItems) {
            await env.MONITOR_DB.prepare(
              `UPDATE operator_triage
               SET first_digest_run_id = COALESCE(first_digest_run_id, ?),
                   digest_emailed_at = COALESCE(digest_emailed_at, ?)
               WHERE entry_id = ?`,
            )
              .bind(run.run_id, finishedIso, item.entry.id)
              .run();
          }
          await markImpactImprovementsNotified(env.MONITOR_DB, impactImprovements, finishedIso);
        }
      }
      await saveRunRow(env, run);
      if (prepared.roleDiagnostics.length > 0 && params.backfillOnly) {
        return {
          ...sendOutcome,
          reason: `${sendOutcome.reason ?? 'backfill'} | roles=${JSON.stringify(prepared.roleDiagnostics.slice(0, 12))}`,
        };
      }
      return sendOutcome;
    });

    return {
      run,
      auditedEntries,
      reconciledIds,
      failedIds,
      stillPendingIds,
      autoOutreachSentCount,
      autoOutreachOutcomes,
      digest,
    };
  } catch (err) {
    run.finished_at = nowFn().toISOString().replace(/\.\d{3}Z$/, 'Z');
    run.status = 'failed';
    run.error_summary = err instanceof Error ? err.message : String(err);
    await saveRunRow(env, run);
    throw err;
  }
}
