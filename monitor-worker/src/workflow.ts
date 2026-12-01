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
  evaluateAndDispatchCleanRoom,
  lookupSharedVerifyCache,
} from './audit/dynamic';
import { reconcileQueuedEntries } from './audit/reconcile';
import { classifyRole4Way, persistRoleTag } from './audit/role-tagger';
import {
  buildFeedEntryId,
  hasExistingFeedEntry,
  hasPriorArxivVersionEntry,
  persistStaticAudit,
  runWorkerStaticAudit,
} from './audit/static';
import {
  sendOperatorDigest,
  type DigestEntryItem,
  type SendDigestOutcome,
} from './email/digest';
import { buildOutreachDraft, persistOutreachDraft } from './email/drafts';
import { discoverAndVerifyGithubTarget } from './github/discover';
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
} from './types';

export interface MonitorRunParams {
  fromDate?: string;
  untilDate?: string;
  dryRun?: boolean;
  skipDispatch?: boolean;
  skipEmail?: boolean;
  forceSendDigest?: boolean;
  maxPollAttempts?: number;
  pollIntervalMs?: number;
  oaiDelayMs?: number;
}

export interface PipelineDeps {
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number, label?: string) => Promise<void>;
  now?: () => Date;
  runId?: string;
}

export interface PipelineRunSummary {
  run: MonitorRunRow;
  auditedEntries: FeedEntryRow[];
  reconciledIds: string[];
  failedIds: string[];
  stillPendingIds: string[];
  digest: SendDigestOutcome;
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

/**
 * Executes the full Phase 1 daily arXiv monitoring pipeline:
 * OAI-PMH harvest -> deterministic Lean screen -> GitHub repo verify & SHA pin ->
 * Worker static audit -> optional non-blocking 4-way role tag -> 50k-LoC clean-room dispatch ->
 * shared VERIFY_CACHE reconciliation -> positive-first drafts -> operator digest email.
 */
export async function runDailyMonitorPipeline(
  env: MonitorEnv,
  params: MonitorRunParams = {},
  deps: PipelineDeps = {},
): Promise<PipelineRunSummary> {
  const fetchFn = deps.fetchImpl ?? fetch;
  const sleepFn = deps.sleepImpl ?? defaultSleep;
  const nowFn = deps.now ?? (() => new Date());
  const startedAt = nowFn();
  const startedIso = startedAt.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const runId = deps.runId ?? `run-${startedIso.replace(/[:.]/g, '-')}`;

  const categories = parseMonitorCategories(env.ARXIV_CATEGORIES);
  const maxDailyBuilds = parsePositiveInt(env.BOT_MAX_DAILY_BUILDS, DEFAULT_BOT_MAX_DAILY_BUILDS);
  const maxFullTextFetches = parsePositiveInt(
    env.BOT_MAX_DAILY_FULLTEXT_FETCHES,
    DEFAULT_BOT_MAX_DAILY_FULLTEXT_FETCHES,
  );
  const webBaseUrl = env.CLEANSHEET_WEB_URL?.trim() || DEFAULT_CLEANSHEET_WEB_URL;

  const { fromDate, untilDate } = await resolveDateWindow(env, params, startedAt);
  const run: MonitorRunRow = {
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
  await saveRunRow(env, run);

  const auditedEntries: FeedEntryRow[] = [];
  const triageByEntryId = new Map<string, OperatorTriageRow>();
  let remainingBuildQuota = maxDailyBuilds;

  try {
    // 1. Polite OAI-PMH harvest
    const harvest = await harvestOaiWindow({
      categories,
      fromDate,
      untilDate,
      fetchImpl: fetchFn,
      sleepImpl: (ms) => sleepFn(ms, 'oai-pacing'),
      minDelayMs: params.oaiDelayMs ?? 4000,
    });
    run.records_scanned = harvest.records.length;

    // 2. Metadata screening + bounded full-text link recovery
    const candidates: Array<{
      record: ArxivOaiRecord;
      targets: ParsedGithubTarget[];
      companionTexFiles?: Record<string, string>;
    }> = [];

    for (const record of harvest.records) {
      const screened = screenArxivMetadata(record);
      if (!screened.isCandidate) continue;
      run.candidates_screened += 1;

      let targets = screened.githubTargets;
      let companionTexFiles: Record<string, string> | undefined;

      if (screened.needsFullTextFallback && run.fulltext_fetches < maxFullTextFetches) {
        if (run.fulltext_fetches > 0) {
          await sleepFn(params.oaiDelayMs ?? 4000, 'arxiv-fulltext-pacing');
        }
        run.fulltext_fetches += 1;
        const fallback = await fetchArxivCompanionAndLinks(record.arxivId, { fetchImpl: fetchFn });
        targets = fallback.githubTargets;
        if (Object.keys(fallback.texFiles).length > 0) {
          companionTexFiles = fallback.texFiles;
        }
      }

      if (targets.length > 0) {
        candidates.push({ record, targets, companionTexFiles });
      }
    }

    // 3-6. GitHub repo verification, static audit, role tag, and clean-room dispatch
    for (const cand of candidates) {
      for (const target of cand.targets) {
        const discovered = await discoverAndVerifyGithubTarget(cand.record, target, env, {
          fetchImpl: fetchFn,
        });
        if (!discovered.ok) continue;

        const entryId = await buildFeedEntryId(
          cand.record.arxivId,
          cand.record.version,
          discovered.meta.owner,
          discovered.meta.repo,
          discovered.commitSha,
          discovered.subdir,
        );

        if (env.MONITOR_DB && (await hasExistingFeedEntry(env.MONITOR_DB, entryId))) {
          continue;
        }

        const hasPrior = env.MONITOR_DB
          ? await hasPriorArxivVersionEntry(env.MONITOR_DB, cand.record.arxivId, cand.record.version)
          : false;

        const staticAudit = await runWorkerStaticAudit(discovered, cand.record, {
          webBaseUrl,
          companionTexFiles: cand.companionTexFiles,
          hasPriorVersionEntry: hasPrior,
          fetchImpl: fetchFn,
          now: nowFn(),
        });

        await persistStaticAudit(env.MONITOR_DB, env.SNAPSHOT_BUCKET, staticAudit);
        run.repos_audited += 1;

        // Non-blocking optional 4-way role tagger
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

        // Clean-room dispatch (up to 50k owned LoC)
        const dispatchDecision = await evaluateAndDispatchCleanRoom(
          staticAudit.feedEntry,
          staticAudit.report,
          env,
          {
            fetchImpl: fetchFn,
            dryRun: Boolean(params.dryRun || params.skipDispatch),
            remainingBotQuota: remainingBuildQuota,
            now: nowFn(),
          },
        );

        if (dispatchDecision.dispatched) {
          run.builds_dispatched += 1;
          remainingBuildQuota -= 1;
        }
        if (dispatchDecision.cacheHit) {
          run.builds_reconciled += 1;
        }

        staticAudit.feedEntry.dynamic_status = dispatchDecision.status;
        if (dispatchDecision.attestation) {
          staticAudit.feedEntry.dynamic_verifier_version =
            dispatchDecision.attestation.verifierVersion ?? null;
          staticAudit.feedEntry.checked_theorems = dispatchDecision.attestation.checkedTheorems;
          staticAudit.feedEntry.axiom_clean = dispatchDecision.attestation.axiomClean ? 1 : 0;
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

        auditedEntries.push(staticAudit.feedEntry);
        triageByEntryId.set(staticAudit.feedEntry.id, staticAudit.triage);
      }
    }

    // 7. Bounded reconciliation against shared VERIFY_CACHE KV
    let reconciledIds: string[] = [];
    let failedIds: string[] = [];
    let stillPendingIds: string[] = [];

    const maxPollAttempts =
      params.maxPollAttempts ?? (run.builds_dispatched > 0 && !params.dryRun ? 8 : 1);
    const pollIntervalMs = params.pollIntervalMs ?? 3 * 60 * 1000;

    for (let attempt = 0; attempt < maxPollAttempts; attempt++) {
      if (attempt > 0) {
        await sleepFn(pollIntervalMs, `reconcile-poll-${attempt}`);
      }
      const rec = await reconcileQueuedEntries(
        env.MONITOR_DB,
        env.SNAPSHOT_BUCKET,
        env.VERIFY_CACHE,
        { now: nowFn() },
      );
      reconciledIds = Array.from(new Set([...reconciledIds, ...rec.reconciledIds]));
      failedIds = Array.from(new Set([...failedIds, ...rec.failedIds]));
      stillPendingIds = rec.stillPendingIds;
      if (stillPendingIds.length === 0) break;
    }

    run.builds_reconciled += reconciledIds.length;

    // Refresh in-memory entry states from KV/reconciliation & build positive-first drafts
    const digestItems: DigestEntryItem[] = [];
    for (const entry of auditedEntries) {
      let att = null;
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
          entry.dynamic_status =
            att.buildPassed && att.axiomClean
              ? 'verified_gold'
              : att.buildPassed
                ? 'axiom_failed'
                : 'build_failed';
          entry.checked_theorems = att.checkedTheorems;
          entry.axiom_clean = att.axiomClean ? 1 : 0;
          entry.attestation_url = att.checkRunUrl ?? att.attestationUrl ?? null;
        }
      }

      const draft = buildOutreachDraft(entry, att);
      await persistOutreachDraft(env.MONITOR_DB, entry.id, draft);

      const triage = triageByEntryId.get(entry.id);
      if (triage) {
        triage.draft_outreach_kind = draft.kind;
        triage.draft_email_subject = draft.subject;
        triage.draft_email_body = draft.body;
      }
      digestItems.push({ entry, triage });
    }

    // 8. Daily operator digest via Cloudflare Email Service (scotthmoeller.com)
    const digest = await sendOperatorDigest(env, {
      run,
      entries: digestItems,
      now: nowFn(),
      forceSend: params.forceSendDigest,
      dryRun: Boolean(params.dryRun || params.skipEmail),
    });

    const finishedIso = nowFn().toISOString().replace(/\.\d{3}Z$/, 'Z');
    run.finished_at = finishedIso;
    run.status = 'completed';
    if (digest.sent) {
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
      }
    }

    await saveRunRow(env, run);
    return {
      run,
      auditedEntries,
      reconciledIds,
      failedIds,
      stillPendingIds,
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
