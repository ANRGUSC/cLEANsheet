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
  forceSendDigest?: boolean;
  reconcileOnly?: boolean;
  maxPollAttempts?: number;
  pollIntervalMs?: number;
  oaiDelayMs?: number;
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
    if (!params.reconcileOnly) {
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

            const hasPrior = env.MONITOR_DB
              ? await hasPriorArxivVersionEntry(env.MONITOR_DB, cand.record.arxivId, cand.record.version)
              : false;

            const staticAudit = await runWorkerStaticAudit(discovered, cand.record, {
              webBaseUrl,
              hasPriorVersionEntry: hasPrior,
              fetchImpl: fetchFn,
              now: nowFn(),
            });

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

            return {
              audited: true as const,
              entry: staticAudit.feedEntry,
              triage: staticAudit.triage,
              dispatched: dispatchDecision.dispatched,
              cacheHit: dispatchDecision.cacheHit,
            };
          });

          if (stepResult.audited) {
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
      params.maxPollAttempts ?? (params.dryRun ? 1 : 8);
    const pollIntervalMs = params.pollIntervalMs ?? 3 * 60 * 1000;

    for (let attempt = 0; attempt < maxPollAttempts; attempt++) {
      if (attempt > 0) {
        await sleepFn(pollIntervalMs, `reconcile-poll-${attempt}`);
      }
      const rec = await runStep(`reconcile-check-${attempt + 1}`, async () =>
        reconcileQueuedEntries(env.MONITOR_DB, env.SNAPSHOT_BUCKET, env.VERIFY_CACHE, {
          now: nowFn(),
        }),
      );
      reconciledIds = Array.from(new Set([...reconciledIds, ...rec.reconciledIds]));
      failedIds = Array.from(new Set([...failedIds, ...rec.failedIds]));
      stillPendingIds = rec.stillPendingIds;
      if (stillPendingIds.length === 0) break;
    }

    run.builds_reconciled += reconciledIds.length;

    // 8. Load all unemailed entries (D1-backed so replays & carry-over builds are never dropped),
    //    refresh unclassified roles & positive-first drafts, and send operator digest.
    const digest = await runStep('finalize-and-send-digest', async () => {
      const dbUnemailed = await loadUnemailedEntriesFromDb(env);
      const itemMap = new Map<string, DigestEntryItem>();

      for (const row of dbUnemailed) {
        itemMap.set(row.entry.id, { entry: row.entry, triage: row.triage });
      }
      for (const entry of auditedEntries) {
        if (!itemMap.has(entry.id)) {
          itemMap.set(entry.id, { entry, triage: triageByEntryId.get(entry.id) ?? null });
        }
      }

      const digestItems: DigestEntryItem[] = [];
      const contactCache = new Map<string, PublicGitHubContactHint | null>();

      for (const item of itemMap.values()) {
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
        if (entry.role_4way === 'unclassified' && env.ROLE_TAGGER_API_KEY?.trim() && env.ROLE_TAGGER_ENABLED?.toLowerCase() !== 'false') {
          const abstractText = loadedSnap?.arxiv?.title ?? '';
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
                abstract: abstractText || entry.title,
                authors: authorsArr,
                primaryCategory: entry.primary_category,
                allCategories: categoriesArr,
                matchedTargetCategories: categoriesArr,
                comments: null,
              },
              repoFullName: `${entry.repo_owner}/${entry.repo_name}`,
              readmeExcerpt: '',
              sampleLeanPaths: [],
            },
            env,
            { fetchImpl: fetchFn },
          );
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
            entry.dynamic_status =
              att.buildPassed && att.axiomClean
                ? 'verified_gold'
                : att.buildPassed
                  ? 'axiom_failed'
                  : 'build_failed';
            entry.checked_theorems = att.checkedTheorems;
            entry.axiom_clean = att.axiomClean ? 1 : 0;
            entry.attestation_url = att.checkRunUrl ?? att.attestationUrl ?? null;
            if (loadedSnap) {
              loadedSnap.dynamicAttestation = att;
            }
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

        const draft = buildOutreachDraft(entry, att);
        await persistOutreachDraft(env.MONITOR_DB, entry.id, draft);
        const mergedTriage: Partial<OperatorTriageRow> = {
          ...(item.triage ?? {}),
          draft_outreach_kind: draft.kind,
          draft_email_subject: draft.subject,
          draft_email_body: draft.body,
        };
        digestItems.push({
          entry,
          triage: mergedTriage,
          snapshot: loadedSnap,
          contactHint,
        });
      }

      const sendOutcome = await sendOperatorDigest(env, {
        run,
        entries: digestItems,
        now: nowFn(),
        forceSend: params.forceSendDigest,
        dryRun: Boolean(params.dryRun || params.skipEmail),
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
        }
      }
      await saveRunRow(env, run);
      return sendOutcome;
    });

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
