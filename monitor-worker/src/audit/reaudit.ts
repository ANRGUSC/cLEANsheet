import type { DynamicAttestationV2 } from '../../../src/core';
import { resolveReadOnlyGitHubToken } from '../../../cloudflare-worker/src/github-app';
import { MONITOR_USER_AGENT, type ArxivOaiRecord } from '../arxiv/oai';
import { buildOutreachDraft } from '../email/drafts';
import { parseAutoOutreachMinAttribution } from '../email/outreach';
import {
  computeRepoAttribution,
  type DiscoveredLeanRepo,
  type GitHubRepoMeta,
  type GitHubTreeBlob,
} from '../github/discover';
import {
  DEFAULT_CLEANSHEET_WEB_URL,
  type DraftOutreachKind,
  type DynamicMonitorStatus,
  type FeedEntryRow,
  type MonitorEnv,
  type OperatorTriageRow,
  type Role4Way,
  type SnapshotV1,
} from '../types';
import {
  deriveDynamicMonitorStatus,
  lookupSharedVerifyCache,
} from './dynamic';
import { classifyRole4Way } from './role-tagger';
import { runWorkerStaticAudit } from './static';

export interface ReauditParams {
  /** Optional single entry ID or hex prefix (e.g. `47e95ea4c9`). */
  entryId?: string;
  /** Optional list of entry IDs or hex prefixes. */
  entryIds?: string[];
  /** Optional lower bound on `feed_entries.discovered_at` (ISO-8601). */
  sinceDate?: string;
  /** Optional filter on current `feed_entries.static_tier` (e.g. `Silver`). */
  staticTier?: string;
  /** Optional filter on current `feed_entries.dynamic_status` (e.g. `build_passed_static_silver`). */
  dynamicStatus?: string;
  /** Max entries to re-audit in one call (default 10, max 25). */
  limit?: number;
  /**
   * When true (default), recomputes `attribution_score` and regenerates outreach drafts
   * (`celebrate_verified_gold`, etc.) while preserving `operator_status = 'pending'` for
   * unsent/undismissed entries so they can be previewed and sent via `POST /admin/send-gold-outreach`.
   */
  refreshTriageForOutreach?: boolean;
  /**
   * When true (default false), hides entries whose recomputed attribution fails (`!passed`)
   * by setting `feed_entries.visibility = 'hidden'` and `operator_triage.operator_status = 'dismissed'`.
   */
  hideMisattributed?: boolean;
}

export interface ReauditItemOutcome {
  entryId: string;
  arxivId: string;
  repo: string;
  status: 'updated' | 'error';
  previousStaticTier?: string;
  staticTier?: string;
  previousDynamicStatus?: DynamicMonitorStatus;
  dynamicStatus?: DynamicMonitorStatus;
  previousAttributionScore?: number | null;
  attributionScore?: number;
  attributionPassed?: boolean;
  draftOutreachKind?: DraftOutreachKind | null;
  operatorStatus?: string;
  readyForGoldOutreach?: boolean;
  role4way?: Role4Way;
  visibility?: 'public' | 'hidden';
  error?: string;
}

export interface ReauditSummary {
  status: 'completed';
  evaluatedCount: number;
  updatedCount: number;
  upgradedToGoldCount: number;
  upgradedToVerifiedGoldCount: number;
  hiddenCount: number;
  errorCount: number;
  results: ReauditItemOutcome[];
}

function buildGitHubHeaders(token: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': MONITOR_USER_AGENT,
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function safeParseStringArray(raw: string, fallback: string[] = []): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
    }
  } catch {
    // Ignore malformed JSON
  }
  return fallback;
}

async function selectEntriesForReaudit(
  env: MonitorEnv,
  params: ReauditParams,
): Promise<FeedEntryRow[]> {
  if (!env.MONITOR_DB) return [];
  const limit = Math.min(25, Math.max(1, Number(params.limit ?? 10) || 10));

  const requestedIds = [
    ...(params.entryId?.trim() ? [params.entryId.trim().toLowerCase()] : []),
    ...(Array.isArray(params.entryIds)
      ? params.entryIds.map((s) => String(s ?? '').trim().toLowerCase()).filter(Boolean)
      : []),
  ];

  if (requestedIds.length > 0) {
    const seen = new Set<string>();
    const rows: FeedEntryRow[] = [];
    for (const idPrefix of requestedIds.slice(0, limit)) {
      const { results } = await env.MONITOR_DB.prepare(
        `SELECT * FROM feed_entries
         WHERE LOWER(substr(id, 1, ?)) = ?
         ORDER BY discovered_at DESC
         LIMIT 1`,
      )
        .bind(idPrefix.length, idPrefix)
        .all<FeedEntryRow>();
      for (const row of results) {
        if (!seen.has(row.id)) {
          seen.add(row.id);
          rows.push(row);
        }
      }
    }
    return rows;
  }

  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (params.sinceDate?.trim()) {
    clauses.push('discovered_at >= ?');
    binds.push(params.sinceDate.trim());
  }
  if (params.staticTier?.trim()) {
    clauses.push('static_tier = ?');
    binds.push(params.staticTier.trim());
  }
  if (params.dynamicStatus?.trim()) {
    clauses.push('dynamic_status = ?');
    binds.push(params.dynamicStatus.trim());
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const { results } = await env.MONITOR_DB.prepare(
    `SELECT * FROM feed_entries ${where} ORDER BY discovered_at DESC LIMIT ?`,
  )
    .bind(...binds, limit)
    .all<FeedEntryRow>();
  return results;
}

/**
 * Re-audits existing historical D1 `feed_entries` at their exact pinned `commit_sha` + `subdir`
 * using the currently deployed static rubric and attribution rules. Upgrades `static_tier`,
 * R2 snapshots, `dynamic_status` (using cached `VERIFY_CACHE` / R2 attestations), and — when
 * `refreshTriageForOutreach` is enabled — recomputes `attribution_score` and outreach drafts
 * without overwriting already-sent or dismissed rows, enabling a clean `Silver -> Verified Gold`
 * backlog outreach flow via `POST /admin/send-gold-outreach`.
 */
export async function reauditHistoricalEntries(
  env: MonitorEnv,
  params: ReauditParams = {},
  options: { fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<ReauditSummary> {
  if (!env.MONITOR_DB) {
    return {
      status: 'completed',
      evaluatedCount: 0,
      updatedCount: 0,
      upgradedToGoldCount: 0,
      upgradedToVerifiedGoldCount: 0,
      hiddenCount: 0,
      errorCount: 0,
      results: [],
    };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const refreshTriage = params.refreshTriageForOutreach ?? true;
  const hideMisattributed = Boolean(params.hideMisattributed);
  const webBaseUrl = env.CLEANSHEET_WEB_URL?.trim() || DEFAULT_CLEANSHEET_WEB_URL;

  const entries = await selectEntriesForReaudit(env, params);
  const token = entries.length > 0 ? await resolveReadOnlyGitHubToken(env, fetchFn) : null;
  const headers = buildGitHubHeaders(token ?? null);

  const results: ReauditItemOutcome[] = [];
  let updatedCount = 0;
  let upgradedToGoldCount = 0;
  let upgradedToVerifiedGoldCount = 0;
  let hiddenCount = 0;
  let errorCount = 0;

  for (const existing of entries) {
    const repoLabel = `${existing.repo_owner}/${existing.repo_name}${existing.subdir ? ` (${existing.subdir})` : ''}`;
    try {
      const existingTriage = await env.MONITOR_DB.prepare(
        'SELECT * FROM operator_triage WHERE entry_id = ?',
      )
        .bind(existing.id)
        .first<OperatorTriageRow>();

      const metaRes = await fetchFn(
        `https://api.github.com/repos/${encodeURIComponent(existing.repo_owner)}/${encodeURIComponent(existing.repo_name)}`,
        { headers },
      );
      if (!metaRes.ok) {
        throw new Error(`GitHub repo lookup failed (HTTP ${metaRes.status}).`);
      }
      const metaJson = (await metaRes.json()) as {
        owner?: { login?: string };
        name?: string;
        default_branch?: string;
        description?: string | null;
        created_at?: string | null;
        pushed_at?: string | null;
        private?: boolean;
        fork?: boolean;
        license?: { spdx_id?: string | null } | null;
      };
      if (metaJson.private) {
        throw new Error('Repository is private.');
      }

      const treeRes = await fetchFn(
        `https://api.github.com/repos/${encodeURIComponent(existing.repo_owner)}/${encodeURIComponent(existing.repo_name)}/git/trees/${encodeURIComponent(existing.commit_sha)}?recursive=1`,
        { headers },
      );
      if (!treeRes.ok) {
        throw new Error(`GitHub tree lookup failed (HTTP ${treeRes.status}).`);
      }
      const treeJson = (await treeRes.json()) as {
        tree?: Array<{ path?: string; type?: string; size?: number }>;
      };
      const blobs: GitHubTreeBlob[] = (treeJson.tree ?? [])
        .filter((e) => e.type === 'blob' && typeof e.path === 'string' && e.path.length > 0)
        .map((e) => ({ path: e.path!, size: typeof e.size === 'number' ? e.size : 0 }));
      const allPaths = blobs.map((b) => b.path);

      let readmeText = '';
      const readmePath = allPaths.find((p) => p.toLowerCase() === 'readme.md');
      if (readmePath) {
        try {
          const rRes = await fetchFn(
            `https://raw.githubusercontent.com/${encodeURIComponent(existing.repo_owner)}/${encodeURIComponent(existing.repo_name)}/${encodeURIComponent(existing.commit_sha)}/${readmePath}`,
            { headers: { 'User-Agent': MONITOR_USER_AGENT } },
          );
          if (rRes.ok) readmeText = await rRes.text();
        } catch {
          // Non-fatal
        }
      }

      const authors = safeParseStringArray(existing.authors_json, [existing.repo_owner]);
      const categories = safeParseStringArray(existing.categories_json, [existing.primary_category]);
      const record: ArxivOaiRecord = {
        arxivId: existing.arxiv_id,
        version: existing.arxiv_version,
        v1SubmittedAt: existing.submitted_at,
        latestUpdatedAt: existing.updated_at,
        title: existing.title,
        abstract: metaJson.description ?? '',
        authors,
        primaryCategory: existing.primary_category,
        allCategories: categories,
        matchedTargetCategories: categories,
        comments: null,
      };

      const meta: GitHubRepoMeta = {
        owner: existing.repo_owner,
        repo: existing.repo_name,
        defaultBranch: metaJson.default_branch ?? 'main',
        description: metaJson.description ?? '',
        createdAt: metaJson.created_at ?? null,
        pushedAt: metaJson.pushed_at ?? null,
        licenseSpdx: metaJson.license?.spdx_id ?? null,
        isPrivate: false,
        isFork: Boolean(metaJson.fork),
      };

      const attribution = computeRepoAttribution(record, meta, readmeText);

      const discovered: DiscoveredLeanRepo = {
        ok: true,
        meta,
        commitSha: existing.commit_sha,
        defaultBranchHeadSha: existing.commit_sha,
        subdir: existing.subdir,
        allPaths,
        blobs,
        readmeText,
        attribution,
      };

      const staticAudit = await runWorkerStaticAudit(discovered, record, {
        webBaseUrl,
        hasPriorVersionEntry: existing.is_retroactive_addition === 0,
        fetchImpl: fetchFn,
        now: new Date(existing.discovered_at),
      });

      // Preserve any existing dynamic attestation (prefer VERIFY_CACHE KV, fallback to prior R2 snapshot)
      const cached = await lookupSharedVerifyCache(
        env.VERIFY_CACHE,
        existing.repo_owner,
        existing.repo_name,
        existing.commit_sha,
        existing.subdir,
      );
      let att: DynamicAttestationV2 | null = cached?.attestation ?? null;
      if (!att && env.SNAPSHOT_BUCKET) {
        try {
          const priorObj = await env.SNAPSHOT_BUCKET.get(existing.snapshot_r2_key);
          if (priorObj) {
            const priorSnap = await priorObj.json<SnapshotV1>();
            if (
              priorSnap?.dynamicAttestation &&
              priorSnap.dynamicAttestation.commitSha.toLowerCase() ===
                existing.commit_sha.toLowerCase()
            ) {
              att = priorSnap.dynamicAttestation;
            }
          }
        } catch {
          // Non-fatal
        }
      }

      const nextStaticTier = staticAudit.feedEntry.static_tier;
      let nextDynamicStatus: DynamicMonitorStatus = existing.dynamic_status;
      let nextVerifierVersion = existing.dynamic_verifier_version;
      let nextCheckedTheorems = existing.checked_theorems;
      let nextAxiomClean = existing.axiom_clean;
      let nextAttestationUrl = existing.attestation_url;

      if (att) {
        nextDynamicStatus = deriveDynamicMonitorStatus(att, nextStaticTier);
        nextVerifierVersion = att.verifierVersion ?? existing.dynamic_verifier_version;
        nextCheckedTheorems = att.checkedTheorems;
        nextAxiomClean = att.axiomClean && (att.checkedTheorems ?? 0) > 0 ? 1 : 0;
        nextAttestationUrl = att.checkRunUrl ?? att.attestationUrl ?? existing.attestation_url;
      }

      // Preserve existing role_4way if classified; otherwise classify via Gemini if enabled
      let role4way: Role4Way = existing.role_4way;
      let roleConfidence = existing.role_confidence;
      let roleModel = existing.role_model;
      if (role4way === 'unclassified') {
        const tagged = await classifyRole4Way(
          {
            record,
            repoFullName: `${existing.repo_owner}/${existing.repo_name}`,
            readmeExcerpt: readmeText,
            sampleLeanPaths: allPaths.filter((p) => p.toLowerCase().endsWith('.lean')),
          },
          env,
          { fetchImpl: fetchFn },
        );
        role4way = tagged.label;
        roleConfidence = tagged.confidence;
        roleModel = tagged.model;
      }

      const shouldHide = hideMisattributed && !attribution.passed;
      const nextVisibility: 'public' | 'hidden' = shouldHide ? 'hidden' : existing.visibility;

      const updatedFeedEntry: FeedEntryRow = {
        ...existing,
        lean_toolchain: staticAudit.feedEntry.lean_toolchain,
        owned_loc: staticAudit.feedEntry.owned_loc,
        owned_lean_files: staticAudit.feedEntry.owned_lean_files,
        paradigm: staticAudit.feedEntry.paradigm,
        static_tier: nextStaticTier,
        static_summary_json: staticAudit.feedEntry.static_summary_json,
        dynamic_status: nextDynamicStatus,
        dynamic_verifier_version: nextVerifierVersion,
        checked_theorems: nextCheckedTheorems,
        axiom_clean: nextAxiomClean,
        attestation_url: nextAttestationUrl,
        role_4way: role4way,
        role_confidence: roleConfidence,
        role_model: roleModel,
        visibility: nextVisibility,
      };

      // Persist updated snapshot to R2 (preserving original snapshot_r2_key)
      if (env.SNAPSHOT_BUCKET) {
        const updatedSnapshot: SnapshotV1 = {
          ...staticAudit.snapshot,
          role4way: {
            label: role4way,
            confidence: roleConfidence,
            model: roleModel,
          },
          dynamicAttestation: att,
        };
        await env.SNAPSHOT_BUCKET.put(existing.snapshot_r2_key, JSON.stringify(updatedSnapshot), {
          httpMetadata: { contentType: 'application/json; charset=utf-8' },
        });
      }

      await env.MONITOR_DB.prepare(
        `UPDATE feed_entries
         SET lean_toolchain = ?,
             owned_loc = ?,
             owned_lean_files = ?,
             paradigm = ?,
             static_tier = ?,
             static_summary_json = ?,
             dynamic_status = ?,
             dynamic_verifier_version = ?,
             checked_theorems = ?,
             axiom_clean = ?,
             attestation_url = ?,
             role_4way = ?,
             role_confidence = ?,
             role_model = ?,
             visibility = ?
         WHERE id = ?`,
      )
        .bind(
          updatedFeedEntry.lean_toolchain,
          updatedFeedEntry.owned_loc,
          updatedFeedEntry.owned_lean_files,
          updatedFeedEntry.paradigm,
          updatedFeedEntry.static_tier,
          updatedFeedEntry.static_summary_json,
          updatedFeedEntry.dynamic_status,
          updatedFeedEntry.dynamic_verifier_version,
          updatedFeedEntry.checked_theorems,
          updatedFeedEntry.axiom_clean,
          updatedFeedEntry.attestation_url,
          updatedFeedEntry.role_4way,
          updatedFeedEntry.role_confidence,
          updatedFeedEntry.role_model,
          updatedFeedEntry.visibility,
          existing.id,
        )
        .run();

      let nextDraftKind: DraftOutreachKind | null = existingTriage?.draft_outreach_kind ?? null;
      let nextOperatorStatus = existingTriage?.operator_status ?? 'pending';

      if (refreshTriage || shouldHide) {
        const alreadySent = Boolean(
          existingTriage?.auto_outreach_sent_at || existingTriage?.operator_status === 'sent',
        );
        const alreadyDismissed = existingTriage?.operator_status === 'dismissed';

        if (shouldHide) {
          nextOperatorStatus = 'dismissed';
        } else if (alreadySent) {
          nextOperatorStatus = 'sent';
        } else if (alreadyDismissed) {
          nextOperatorStatus = 'dismissed';
        } else {
          nextOperatorStatus = 'pending';
        }

        const draft =
          !alreadySent && !shouldHide
            ? buildOutreachDraft(updatedFeedEntry, att, staticAudit.snapshot.staticReport, {
                shortLinkBaseUrl: env.SHORT_LINK_BASE_URL,
              })
            : null;
        if (draft) {
          nextDraftKind = draft.kind;
        }

        if (existingTriage) {
          if (draft) {
            await env.MONITOR_DB.prepare(
              `UPDATE operator_triage
               SET attribution_score = ?,
                   attribution_signals = ?,
                   draft_outreach_kind = ?,
                   draft_email_subject = ?,
                   draft_email_body = ?,
                   operator_status = ?
               WHERE entry_id = ?`,
            )
              .bind(
                attribution.score,
                JSON.stringify(attribution.signals),
                draft.kind,
                draft.subject,
                draft.body,
                nextOperatorStatus,
                existing.id,
              )
              .run();
          } else {
            await env.MONITOR_DB.prepare(
              `UPDATE operator_triage
               SET attribution_score = ?,
                   attribution_signals = ?,
                   operator_status = ?
               WHERE entry_id = ?`,
            )
              .bind(
                attribution.score,
                JSON.stringify(attribution.signals),
                nextOperatorStatus,
                existing.id,
              )
              .run();
          }
        }
      }

      const minAttribution = parseAutoOutreachMinAttribution(env);
      const readyForGoldOutreach =
        updatedFeedEntry.static_tier === 'Gold' &&
        updatedFeedEntry.dynamic_status === 'verified_gold' &&
        (updatedFeedEntry.checked_theorems ?? 0) > 0 &&
        nextDraftKind === 'celebrate_verified_gold' &&
        nextOperatorStatus === 'pending' &&
        !existingTriage?.auto_outreach_sent_at &&
        attribution.score >= minAttribution;

      updatedCount++;
      if (existing.static_tier !== 'Gold' && nextStaticTier === 'Gold') {
        upgradedToGoldCount++;
      }
      if (existing.dynamic_status !== 'verified_gold' && nextDynamicStatus === 'verified_gold') {
        upgradedToVerifiedGoldCount++;
      }
      if (shouldHide && existing.visibility !== 'hidden') {
        hiddenCount++;
      }

      results.push({
        entryId: existing.id,
        arxivId: existing.arxiv_id,
        repo: repoLabel,
        status: 'updated',
        previousStaticTier: existing.static_tier,
        staticTier: nextStaticTier,
        previousDynamicStatus: existing.dynamic_status,
        dynamicStatus: nextDynamicStatus,
        previousAttributionScore: existingTriage?.attribution_score ?? null,
        attributionScore: attribution.score,
        attributionPassed: attribution.passed,
        draftOutreachKind: nextDraftKind,
        operatorStatus: nextOperatorStatus,
        readyForGoldOutreach,
        role4way,
        visibility: nextVisibility,
      });
    } catch (err) {
      errorCount++;
      results.push({
        entryId: existing.id,
        arxivId: existing.arxiv_id,
        repo: repoLabel,
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    status: 'completed',
    evaluatedCount: entries.length,
    updatedCount,
    upgradedToGoldCount,
    upgradedToVerifiedGoldCount,
    hiddenCount,
    errorCount,
    results,
  };
}
