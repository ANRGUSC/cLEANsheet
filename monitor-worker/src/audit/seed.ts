import { resolveReadOnlyGitHubToken } from '../../../cloudflare-worker/src/github-app';
import { MONITOR_USER_AGENT, type ArxivOaiRecord } from '../arxiv/oai';
import { buildOutreachDraft } from '../email/drafts';
import {
  computeRepoAttribution,
  detectLeanSubdir,
  type DiscoveredLeanRepo,
  type GitHubRepoMeta,
  type GitHubTreeBlob,
} from '../github/discover';
import {
  DEFAULT_CLEANSHEET_WEB_URL,
  type DynamicMonitorStatus,
  type MonitorEnv,
  type OperatorTriageRow,
  type Role4Way,
} from '../types';
import {
  applyDynamicDecisionToStore,
  deriveDynamicMonitorStatus,
  lookupSharedVerifyCache,
} from './dynamic';
import { classifyRole4Way, persistRoleTag } from './role-tagger';
import {
  buildFeedEntryId,
  hasExistingFeedEntry,
  persistStaticAudit,
  runWorkerStaticAudit,
} from './static';

const SHA40_RE = /^[0-9a-f]{40}$/i;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9_.-]{1,120}$/;

export interface SeedTargetInput {
  owner: string;
  repo: string;
  commitSha: string;
  /** Optional explicit subdir (`''` for root, omitted to auto-detect). */
  subdir?: string;
  /** Optional arXiv base ID (e.g. `1008.4895` or `2611.14756`). */
  arxivId?: string;
  arxivVersion?: number;
  title?: string;
  authors?: string[];
  primaryCategory?: string;
  categories?: string[];
  submittedAt?: string;
  updatedAt?: string;
  /** Optional ISO timestamp for chronological showcase ordering (defaults to attestation executedAt or now). */
  discoveredAt?: string;
  role4way?: Role4Way;
  visibility?: 'public' | 'hidden';
}

export interface SeedEntryOutcome {
  target: string;
  status: 'seeded' | 'updated' | 'skipped_existing' | 'error';
  entryId?: string;
  staticTier?: string;
  dynamicStatus?: DynamicMonitorStatus;
  checkedTheorems?: number | null;
  role4way?: Role4Way;
  permalinkUrl?: string;
  error?: string;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Fetches basic arXiv metadata via the public Atom query API (`export.arxiv.org/api/query`)
 * so historical seeded entries have accurate titles, authors, categories, and submission dates.
 */
export async function fetchArxivMetadataById(
  arxivId: string,
  fetchFn: typeof fetch = fetch,
): Promise<Partial<ArxivOaiRecord> | null> {
  const cleanId = arxivId.trim().replace(/^arXiv:/i, '');
  if (!cleanId) return null;
  const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(cleanId)}`;
  try {
    const res = await fetchFn(url, { headers: { 'User-Agent': MONITOR_USER_AGENT } });
    if (!res.ok) return null;
    const xml = await res.text();
    const entryMatch = /<entry>([\s\S]*?)<\/entry>/i.exec(xml);
    if (!entryMatch?.[1]) return null;
    const entryXml = entryMatch[1];

    const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(entryXml);
    const summaryMatch = /<summary>([\s\S]*?)<\/summary>/i.exec(entryXml);
    const publishedMatch = /<published>([^<]+)<\/published>/i.exec(entryXml);
    const updatedMatch = /<updated>([^<]+)<\/updated>/i.exec(entryXml);
    const idMatch = /<id>[^<]*\/abs\/([^<\s]+)<\/id>/i.exec(entryXml);

    const authors: string[] = [];
    const authorRe = /<author>\s*<name>([\s\S]*?)<\/name>/gi;
    let am: RegExpExecArray | null;
    while ((am = authorRe.exec(entryXml)) !== null) {
      if (am[1]) authors.push(decodeXmlEntities(am[1]));
    }

    const categories: string[] = [];
    const catRe = /<category[^>]*term="([^"]+)"/gi;
    let cm: RegExpExecArray | null;
    while ((cm = catRe.exec(entryXml)) !== null) {
      if (cm[1] && !categories.includes(cm[1])) categories.push(cm[1]);
    }
    const primaryMatch = /<arxiv:primary_category[^>]*term="([^"]+)"/i.exec(entryXml);
    const primaryCategory = primaryMatch?.[1] ?? categories[0] ?? 'cs.LO';

    let version = 1;
    let baseId = cleanId.replace(/v\d+$/i, '');
    if (idMatch?.[1]) {
      const vm = /^(.+?)v(\d+)$/i.exec(idMatch[1].trim());
      if (vm?.[1] && vm?.[2]) {
        baseId = vm[1];
        version = Number.parseInt(vm[2], 10) || 1;
      }
    }

    return {
      arxivId: baseId,
      version,
      title: titleMatch?.[1] ? decodeXmlEntities(titleMatch[1]) : undefined,
      abstract: summaryMatch?.[1] ? decodeXmlEntities(summaryMatch[1]) : '',
      authors,
      primaryCategory,
      allCategories: categories.length > 0 ? categories : [primaryCategory],
      matchedTargetCategories: categories.length > 0 ? categories : [primaryCategory],
      v1SubmittedAt: publishedMatch?.[1]?.trim(),
      latestUpdatedAt: updatedMatch?.[1]?.trim(),
      comments: null,
    };
  } catch {
    return null;
  }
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

/**
 * Idempotently seeds/backfills a historical repository commit (e.g., prior survey or outreach
 * Verified Gold repos from `VERIFY_CACHE` KV) into D1 `feed_entries` (`visibility = 'public'`) +
 * R2 snapshot, marking `operator_triage.digest_emailed_at` so it is never re-emailed.
 */
export async function seedHistoricalEntry(
  target: SeedTargetInput,
  env: MonitorEnv,
  options: {
    fetchImpl?: typeof fetch;
    now?: Date;
    forceUpdate?: boolean;
    /** When true with `forceUpdate`, recomputes attribution + outreach draft and preserves `pending` status for unsent rows. */
    refreshTriageForOutreach?: boolean;
  } = {},
): Promise<SeedEntryOutcome> {
  const fetchFn = options.fetchImpl ?? fetch;
  const now = options.now ?? new Date();
  const nowIso = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const owner = target.owner.trim();
  const repo = target.repo.trim();
  const commitSha = target.commitSha.trim().toLowerCase();
  const targetLabel = `${owner}/${repo}@${commitSha.slice(0, 7)}${target.subdir ? `/${target.subdir}` : ''}`;

  if (!SAFE_SEGMENT_RE.test(owner) || !SAFE_SEGMENT_RE.test(repo) || !SHA40_RE.test(commitSha)) {
    return {
      target: targetLabel,
      status: 'error',
      error: 'Invalid owner, repo, or 40-char commitSha.',
    };
  }

  const token = await resolveReadOnlyGitHubToken(env, fetchFn);
  const headers = buildGitHubHeaders(token ?? null);

  const metaRes = await fetchFn(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    { headers },
  );
  if (!metaRes.ok) {
    return {
      target: targetLabel,
      status: 'error',
      error: `GitHub repo lookup failed (HTTP ${metaRes.status}).`,
    };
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
    return { target: targetLabel, status: 'error', error: 'Refusing to seed private repository.' };
  }

  const canonicalOwner = metaJson.owner?.login ?? owner;
  const canonicalRepo = metaJson.name ?? repo;
  const defaultBranch = metaJson.default_branch ?? 'main';

  const treeRes = await fetchFn(
    `https://api.github.com/repos/${encodeURIComponent(canonicalOwner)}/${encodeURIComponent(canonicalRepo)}/git/trees/${encodeURIComponent(commitSha)}?recursive=1`,
    { headers },
  );
  if (!treeRes.ok) {
    return {
      target: targetLabel,
      status: 'error',
      error: `GitHub tree lookup failed (HTTP ${treeRes.status}).`,
    };
  }
  const treeJson = (await treeRes.json()) as {
    truncated?: boolean;
    tree?: Array<{ path?: string; type?: string; size?: number }>;
  };
  if (treeJson.truncated || !Array.isArray(treeJson.tree)) {
    return { target: targetLabel, status: 'error', error: 'Incomplete Git tree.' };
  }
  const blobs: GitHubTreeBlob[] = (treeJson.tree ?? [])
    .filter((e) => e.type === 'blob' && typeof e.path === 'string' && e.path.length > 0)
    .map((e) => ({ path: e.path!, size: typeof e.size === 'number' ? e.size : 0 }));
  const allPaths = blobs.map((b) => b.path);

  const normRequestedSubdir =
    target.subdir !== undefined ? target.subdir.trim().replace(/^\/+|\/+$/g, '') : undefined;
  const resolvedSubdir =
    normRequestedSubdir !== undefined ? normRequestedSubdir : (detectLeanSubdir(allPaths, '') ?? '');

  // Lookup cached dynamic attestation in VERIFY_CACHE (handles both 2.1.0 and legacy 2.0.0)
  const cached = await lookupSharedVerifyCache(
    env.VERIFY_CACHE,
    canonicalOwner,
    canonicalRepo,
    commitSha,
    resolvedSubdir,
  );

  // Fetch arXiv metadata if arxivId provided and fields omitted
  const baseArxivId = (target.arxivId?.trim() ?? '').replace(/^arXiv:/i, '').replace(/v\d+$/i, '');
  let fetchedArxiv: Partial<ArxivOaiRecord> | null = null;
  if (baseArxivId && (!target.title || !target.authors || !target.primaryCategory)) {
    fetchedArxiv = await fetchArxivMetadataById(baseArxivId, fetchFn);
  }

  const arxivId = baseArxivId || `github:${canonicalOwner}/${canonicalRepo}`;
  const arxivVersion = target.arxivVersion ?? fetchedArxiv?.version ?? 1;
  const submittedAt =
    target.submittedAt ?? fetchedArxiv?.v1SubmittedAt ?? metaJson.created_at ?? nowIso;
  const updatedAt = target.updatedAt ?? fetchedArxiv?.latestUpdatedAt ?? metaJson.pushed_at ?? submittedAt;
  const primaryCategory = target.primaryCategory ?? fetchedArxiv?.primaryCategory ?? 'cs.LO';
  const allCategories =
    target.categories && target.categories.length > 0
      ? target.categories
      : (fetchedArxiv?.allCategories ?? [primaryCategory]);
  const title =
    target.title?.trim() ||
    fetchedArxiv?.title ||
    metaJson.description?.trim() ||
    `${canonicalOwner}/${canonicalRepo}`;
  const authors =
    target.authors && target.authors.length > 0
      ? target.authors
      : (fetchedArxiv?.authors && fetchedArxiv.authors.length > 0
          ? fetchedArxiv.authors
          : [canonicalOwner]);

  const entryId = await buildFeedEntryId(
    arxivId,
    arxivVersion,
    canonicalOwner,
    canonicalRepo,
    commitSha,
    resolvedSubdir,
  );

  const alreadyExists = env.MONITOR_DB ? await hasExistingFeedEntry(env.MONITOR_DB, entryId) : false;
  if (alreadyExists && !options.forceUpdate) {
    return {
      target: targetLabel,
      status: 'skipped_existing',
      entryId,
    };
  }

  // Fetch README excerpt for optional role tagger
  let readmeText = '';
  const readmePath = allPaths.find((p) => p.toLowerCase() === 'readme.md');
  if (readmePath) {
    try {
      const rRes = await fetchFn(
        `https://raw.githubusercontent.com/${encodeURIComponent(canonicalOwner)}/${encodeURIComponent(canonicalRepo)}/${encodeURIComponent(commitSha)}/${readmePath}`,
        { headers: { 'User-Agent': MONITOR_USER_AGENT } },
      );
      if (rRes.ok) readmeText = await rRes.text();
    } catch {
      // Non-fatal
    }
  }

  const meta: GitHubRepoMeta = {
    owner: canonicalOwner,
    repo: canonicalRepo,
    defaultBranch,
    description: metaJson.description ?? '',
    createdAt: metaJson.created_at ?? null,
    pushedAt: metaJson.pushed_at ?? null,
    licenseSpdx: metaJson.license?.spdx_id ?? null,
    isPrivate: false,
    isFork: Boolean(metaJson.fork),
  };

  const discovered: DiscoveredLeanRepo = {
    ok: true,
    meta,
    commitSha,
    defaultBranchHeadSha: commitSha,
    subdir: resolvedSubdir,
    allPaths,
    blobs,
    readmeText,
    attribution: {
      score: 1.0,
      passed: true,
      signals: {
        arxivIdMatch: Boolean(baseArxivId),
        titleOverlapCount: 0,
        titleOverlapRatio: 1,
        authorLastNameMatch: true,
        staleBaselinePenalty: false,
        foreignArxivIdPenalty: false,
      },
    },
  };

  const record: ArxivOaiRecord = {
    arxivId,
    version: arxivVersion,
    v1SubmittedAt: submittedAt,
    latestUpdatedAt: updatedAt,
    title,
    abstract: fetchedArxiv?.abstract ?? meta.description,
    authors,
    primaryCategory,
    allCategories,
    matchedTargetCategories: allCategories,
    comments: null,
  };

  const discoveredAtIso =
    target.discoveredAt?.trim() ||
    cached?.attestation.executedAt?.trim() ||
    cached?.cachedAt?.trim() ||
    nowIso;

  const webBaseUrl = env.CLEANSHEET_WEB_URL?.trim() || DEFAULT_CLEANSHEET_WEB_URL;
  const staticAudit = await runWorkerStaticAudit(discovered, record, {
    webBaseUrl,
    hasPriorVersionEntry: true, // Historical seed is never tagged as new retroactive v2+ alert
    fetchImpl: fetchFn,
    now: new Date(discoveredAtIso),
  });

  staticAudit.feedEntry.discovered_at = discoveredAtIso;
  staticAudit.feedEntry.visibility = target.visibility ?? 'public';
  // Mark seeded entries as already emailed so the daily digest NEVER re-emails historical backfills
  staticAudit.triage.digest_emailed_at = nowIso;
  staticAudit.triage.operator_status = 'sent';
  staticAudit.triage.first_digest_run_id = 'seed-backfill';

  // Attach cached dynamic attestation if present in VERIFY_CACHE
  const att = cached?.attestation ?? null;
  let dynamicStatus: DynamicMonitorStatus = staticAudit.feedEntry.dynamic_status;
  if (att) {
    dynamicStatus = deriveDynamicMonitorStatus(att, staticAudit.feedEntry.static_tier);
    staticAudit.feedEntry.dynamic_status = dynamicStatus;
    staticAudit.feedEntry.dynamic_verifier_version = att.verifierVersion ?? null;
    staticAudit.feedEntry.checked_theorems = att.checkedTheorems;
    staticAudit.feedEntry.axiom_clean =
      att.axiomClean && (att.checkedTheorems ?? 0) > 0 ? 1 : 0;
    staticAudit.feedEntry.attestation_url = att.checkRunUrl ?? att.attestationUrl ?? null;
    staticAudit.snapshot.dynamicAttestation = att;
  }

  // Classify role_4way (explicit override or Gemini tagger)
  let role4way: Role4Way = target.role4way ?? 'unclassified';
  let roleConfidence: number | null = target.role4way ? 1.0 : null;
  let roleModel: string | null = target.role4way ? 'manual-seed' : null;
  if (!target.role4way) {
    const tagged = await classifyRole4Way(
      {
        record,
        repoFullName: `${canonicalOwner}/${canonicalRepo}`,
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
  staticAudit.feedEntry.role_4way = role4way;
  staticAudit.feedEntry.role_confidence = roleConfidence;
  staticAudit.feedEntry.role_model = roleModel;
  staticAudit.snapshot.role4way = {
    label: role4way,
    confidence: roleConfidence,
    model: roleModel,
  };

  // Persist into R2 + D1 (INSERT OR IGNORE first; if forceUpdate on existing row, update metadata/status)
  await persistStaticAudit(env.MONITOR_DB, env.SNAPSHOT_BUCKET, staticAudit);

  if (alreadyExists && options.forceUpdate && env.MONITOR_DB) {
    await env.MONITOR_DB.prepare(
      `UPDATE feed_entries
       SET title = ?,
           authors_json = ?,
           primary_category = ?,
           categories_json = ?,
           discovered_at = ?,
           static_tier = ?,
           static_summary_json = ?,
           owned_loc = ?,
           owned_lean_files = ?,
           lean_toolchain = ?,
           visibility = ?
       WHERE id = ?`,
    )
      .bind(
        staticAudit.feedEntry.title,
        staticAudit.feedEntry.authors_json,
        staticAudit.feedEntry.primary_category,
        staticAudit.feedEntry.categories_json,
        staticAudit.feedEntry.discovered_at,
        staticAudit.feedEntry.static_tier,
        staticAudit.feedEntry.static_summary_json,
        staticAudit.feedEntry.owned_loc,
        staticAudit.feedEntry.owned_lean_files,
        staticAudit.feedEntry.lean_toolchain,
        staticAudit.feedEntry.visibility,
        entryId,
      )
      .run();

    if (options.refreshTriageForOutreach) {
      const existingTriage = await env.MONITOR_DB.prepare(
        'SELECT * FROM operator_triage WHERE entry_id = ?',
      )
        .bind(entryId)
        .first<OperatorTriageRow>();
      const computedAttr = computeRepoAttribution(record, meta, readmeText);
      const alreadySent = Boolean(
        existingTriage?.auto_outreach_sent_at || existingTriage?.operator_status === 'sent',
      );
      const nextStatus = alreadySent
        ? 'sent'
        : existingTriage?.operator_status === 'dismissed'
          ? 'dismissed'
          : 'pending';
      const draft = !alreadySent
        ? buildOutreachDraft(staticAudit.feedEntry, att, staticAudit.snapshot.staticReport, {
            shortLinkBaseUrl: env.SHORT_LINK_BASE_URL,
          })
        : null;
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
            computedAttr.score,
            JSON.stringify(computedAttr.signals),
            draft.kind,
            draft.subject,
            draft.body,
            nextStatus,
            entryId,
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
            computedAttr.score,
            JSON.stringify(computedAttr.signals),
            nextStatus,
            entryId,
          )
          .run();
      }
    } else {
      await env.MONITOR_DB.prepare(
        `UPDATE operator_triage
         SET digest_emailed_at = COALESCE(digest_emailed_at, ?),
             operator_status = 'sent'
         WHERE entry_id = ?`,
      )
        .bind(nowIso, entryId)
        .run();
    }
  }

  await persistRoleTag(
    env.MONITOR_DB,
    env.SNAPSHOT_BUCKET,
    entryId,
    staticAudit.feedEntry.snapshot_r2_key,
    { label: role4way, confidence: roleConfidence, model: roleModel },
  );

  if (att) {
    await applyDynamicDecisionToStore(
      env.MONITOR_DB,
      env.SNAPSHOT_BUCKET,
      entryId,
      staticAudit.feedEntry.snapshot_r2_key,
      {
        status: dynamicStatus,
        dispatched: false,
        cacheHit: true,
        forceBypassPregate: false,
        attestation: att,
      },
    );
  }

  return {
    target: targetLabel,
    status: alreadyExists ? 'updated' : 'seeded',
    entryId,
    staticTier: staticAudit.feedEntry.static_tier,
    dynamicStatus,
    checkedTheorems: staticAudit.feedEntry.checked_theorems,
    role4way,
    permalinkUrl: staticAudit.feedEntry.permalink_url,
  };
}

export async function seedHistoricalEntries(
  targets: readonly SeedTargetInput[],
  env: MonitorEnv,
  options: {
    fetchImpl?: typeof fetch;
    now?: Date;
    forceUpdate?: boolean;
    refreshTriageForOutreach?: boolean;
  } = {},
): Promise<SeedEntryOutcome[]> {
  const outcomes: SeedEntryOutcome[] = [];
  for (const t of targets) {
    try {
      outcomes.push(await seedHistoricalEntry(t, env, options));
    } catch (err) {
      outcomes.push({
        target: `${t.owner}/${t.repo}@${t.commitSha.slice(0, 7)}`,
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return outcomes;
}
