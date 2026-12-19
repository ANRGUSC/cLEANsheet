import { analyzeSnapshot, classifyExcludedPath, type ScorecardReportV1 } from '../../../src/core';
import { resolveReadOnlyGitHubToken } from '../../../cloudflare-worker/src/github-app';
import { MONITOR_USER_AGENT } from '../arxiv/oai';
import type { DigestImpactImprovement } from '../email/digest';
import {
  DEFAULT_CLEANSHEET_WEB_URL,
  type DynamicMonitorStatus,
  type FeedEntryRow,
  type MonitorD1Database,
  type MonitorEnv,
  type RepoImpactCheckRow,
  type SnapshotV1,
} from '../types';
import { deriveDynamicMonitorStatus, lookupSharedVerifyCache } from './dynamic';
import { buildCleanSheetPermalink, MAX_BOT_STATIC_BYTES, MAX_BOT_STATIC_FILES } from './static';

const SHA40_RE = /^[0-9a-f]{40}$/i;
const RAW_FETCH_CONCURRENCY = 6;

const STATIC_TIER_RANK: Record<string, number> = {
  Incomplete: 0,
  Bronze: 1,
  Silver: 2,
  Gold: 3,
};

function dynamicStatusRank(status: DynamicMonitorStatus): number {
  if (status === 'verified_gold') return 2;
  if (status === 'build_passed_static_silver') return 1;
  return 0;
}

export function countReportIssues(report: ScorecardReportV1): {
  blockers: number;
  warnings: number;
} {
  let blockers = 0;
  let warnings = 0;
  for (const cat of report.categories) {
    for (const f of cat.findings) {
      if (f.severity === 'fail') blockers += 1;
      else if (f.severity === 'warn') warnings += 1;
    }
  }
  return { blockers, warnings };
}

export function countBaselineIssues(
  entry: Pick<FeedEntryRow, 'static_summary_json'>,
  snapshot?: SnapshotV1 | null,
): { blockers: number; warnings: number } {
  if (snapshot?.staticReport) {
    return countReportIssues(snapshot.staticReport);
  }
  try {
    const parsed = JSON.parse(entry.static_summary_json) as {
      categories?: Array<{ status: string; findingCount: number }>;
      topFindings?: Array<{ severity: string }>;
    };
    if (Array.isArray(parsed.categories)) {
      let blockers = 0;
      let warnings = 0;
      for (const c of parsed.categories) {
        if (c.status === 'Fail') blockers += Math.max(1, c.findingCount ?? 1);
        else if (c.status === 'Warn') warnings += Math.max(1, c.findingCount ?? 1);
      }
      return { blockers, warnings };
    }
    if (Array.isArray(parsed.topFindings)) {
      let blockers = 0;
      let warnings = 0;
      for (const f of parsed.topFindings) {
        if (f.severity === 'fail') blockers += 1;
        else if (f.severity === 'warn') warnings += 1;
      }
      return { blockers, warnings };
    }
  } catch {
    // Fallback to zero
  }
  return { blockers: 0, warnings: 0 };
}

export interface ImpactDeltaResult {
  improved: boolean;
  summary: string | null;
}

/**
 * Pure comparison between a baseline audit and a re-check on a newer commit SHA.
 * Marks `improved = true` on any static tier upgrade, Verified Gold / clean-room upgrade,
 * blocker reduction, or warning reduction (without adding new blockers).
 */
export function computeImpactDelta(baseline: {
  staticTier: string;
  dynamicStatus: DynamicMonitorStatus;
  blockers: number;
  warnings: number;
}, latest: {
  staticTier: string;
  dynamicStatus: DynamicMonitorStatus;
  blockers: number;
  warnings: number;
}): ImpactDeltaResult {
  const baseTierRank = STATIC_TIER_RANK[baseline.staticTier] ?? 0;
  const nextTierRank = STATIC_TIER_RANK[latest.staticTier] ?? 0;
  const baseDynRank = dynamicStatusRank(baseline.dynamicStatus);
  const nextDynRank = dynamicStatusRank(latest.dynamicStatus);

  const parts: string[] = [];
  let improved = false;

  if (nextDynRank > baseDynRank && latest.dynamicStatus === 'verified_gold') {
    const fromLabel =
      baseline.dynamicStatus === 'build_passed_static_silver'
        ? 'Static Silver'
        : `Static ${baseline.staticTier}`;
    parts.push(`${fromLabel} → Verified Gold`);
    improved = true;
  } else if (nextTierRank > baseTierRank) {
    parts.push(`${baseline.staticTier} → ${latest.staticTier}`);
    improved = true;
  } else if (nextDynRank > baseDynRank) {
    parts.push(`${baseline.dynamicStatus} → ${latest.dynamicStatus}`);
    improved = true;
  }

  const blockerDelta = baseline.blockers - latest.blockers;
  const warningDelta = baseline.warnings - latest.warnings;

  if (blockerDelta > 0) {
    parts.push(`-${blockerDelta} blocker${blockerDelta === 1 ? '' : 's'}`);
    improved = true;
  }
  if (warningDelta > 0 && blockerDelta >= 0) {
    parts.push(`-${warningDelta} warning${warningDelta === 1 ? '' : 's'}`);
    improved = true;
  }

  // Guard against false improvement if blockers actually increased
  if (blockerDelta < 0 && nextTierRank <= baseTierRank && nextDynRank <= baseDynRank) {
    return { improved: false, summary: null };
  }

  return {
    improved,
    summary: improved ? parts.join(', ') : null,
  };
}

/**
 * Returns true when an improvement is a **material upgrade** worthy of a one-time
 * operator digest note (Option A): a static tier jump (e.g., Bronze -> Silver, Silver -> Gold),
 * a clean-room / Verified Gold upgrade, or clearing all remaining static blockers to zero.
 */
export function isMaterialImpactUpgrade(
  baseline: {
    staticTier: string;
    dynamicStatus: DynamicMonitorStatus;
    blockers: number;
    warnings: number;
  },
  latest: {
    staticTier: string;
    dynamicStatus: DynamicMonitorStatus;
    blockers: number;
    warnings: number;
  },
): boolean {
  const baseTierRank = STATIC_TIER_RANK[baseline.staticTier] ?? 0;
  const nextTierRank = STATIC_TIER_RANK[latest.staticTier] ?? 0;
  const baseDynRank = dynamicStatusRank(baseline.dynamicStatus);
  const nextDynRank = dynamicStatusRank(latest.dynamicStatus);

  if (latest.blockers > baseline.blockers && nextTierRank <= baseTierRank && nextDynRank <= baseDynRank) {
    return false;
  }

  return (
    nextTierRank > baseTierRank ||
    nextDynRank > baseDynRank ||
    (baseline.blockers > 0 && latest.blockers === 0)
  );
}

/**
 * Determines whether a detected improvement should be surfaced in the next operator digest
 * email. Enforces Option A's one-time notification rule: only material upgrades whose
 * `(latest_commit_sha, improvement_summary)` has not already been notified are included.
 */
export function shouldNotifyImpactImprovement(
  existing: Pick<RepoImpactCheckRow, 'last_notified_commit_sha' | 'last_notified_summary'> | null | undefined,
  latestSha: string,
  delta: ImpactDeltaResult,
  isMaterial: boolean,
): boolean {
  if (!delta.improved || !isMaterial) return false;
  const prevSha = existing?.last_notified_commit_sha?.toLowerCase() ?? null;
  const prevSummary = existing?.last_notified_summary ?? null;
  if (prevSha && prevSha === latestSha.toLowerCase()) return false;
  if (prevSummary && delta.summary && prevSummary === delta.summary) return false;
  return true;
}

async function loadExistingImpactCheck(
  db: MonitorD1Database,
  entryId: string,
): Promise<RepoImpactCheckRow | null> {
  try {
    return await db
      .prepare('SELECT * FROM repo_impact_checks WHERE entry_id = ?')
      .bind(entryId)
      .first<RepoImpactCheckRow>();
  } catch {
    return null;
  }
}

/**
 * Stamps `last_notified_commit_sha`, `last_notified_at`, and `last_notified_summary` after
 * an operator digest email containing `improvements` is successfully sent, preventing
 * duplicate Friday notifications for the same upgrade.
 */
export async function markImpactImprovementsNotified(
  db: MonitorD1Database | undefined,
  improvements: readonly DigestImpactImprovement[],
  notifiedAtIso: string,
): Promise<void> {
  if (!db || improvements.length === 0) return;
  for (const imp of improvements) {
    const c = imp.check;
    try {
      await db
        .prepare(
          `UPDATE repo_impact_checks
           SET last_notified_commit_sha = ?,
               last_notified_at = ?,
               last_notified_summary = ?
           WHERE entry_id = ?`,
        )
        .bind(c.latest_commit_sha, notifiedAtIso, c.improvement_summary, c.entry_id)
        .run();
    } catch {
      // Graceful degradation if migration 0003 has not been applied yet
    }
  }
}

const IMPACT_DOC_BASENAMES = new Set([
  'readme.md',
  'license',
  'license.md',
  'license.txt',
  'scope.md',
  'correspondence.md',
  'reproducibility.md',
  'theorems.md',
  'coverage.md',
  'audit.md',
]);

const IMPACT_MANIFEST_BASENAMES = new Set([
  'lean-toolchain',
  'lakefile.toml',
  'lakefile.lean',
  'lake-manifest.json',
  'comparator.json',
  'comparator-config.json',
]);

function isAuditRelevantPath(filePath: string, subdirPrefix: string): boolean {
  const low = filePath.toLowerCase();
  const base = low.split('/').pop() ?? low;
  if (low.startsWith('.github/workflows/') && (low.endsWith('.yml') || low.endsWith('.yaml'))) {
    return true;
  }
  if (IMPACT_DOC_BASENAMES.has(low)) {
    return true;
  }
  if (subdirPrefix && !filePath.startsWith(subdirPrefix)) return false;
  const rel = subdirPrefix ? filePath.slice(subdirPrefix.length) : filePath;
  if (classifyExcludedPath(rel)) return false;
  return (
    base.endsWith('.lean') ||
    IMPACT_MANIFEST_BASENAMES.has(base) ||
    IMPACT_DOC_BASENAMES.has(base) ||
    base.endsWith('.sh') ||
    base.endsWith('.py')
  );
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

async function runLightweightStaticAuditAtSha(
  owner: string,
  repo: string,
  commitSha: string,
  defaultBranch: string,
  licenseSpdx: string | null,
  subdir: string,
  headers: Record<string, string>,
  fetchFn: typeof fetch,
  nowIso: string,
): Promise<ScorecardReportV1 | null> {
  const treeRes = await fetchFn(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(commitSha)}?recursive=1`,
    { headers },
  );
  if (!treeRes.ok) return null;
  const treeJson = (await treeRes.json()) as {
    truncated?: boolean;
    tree?: Array<{ path?: string; type?: string; size?: number }>;
  };
  if (treeJson.truncated || !Array.isArray(treeJson.tree)) {
    return null;
  }
  const blobs = (treeJson.tree ?? [])
    .filter((b) => b.type === 'blob' && typeof b.path === 'string' && b.path.length > 0)
    .map((b) => ({ path: b.path!, size: typeof b.size === 'number' ? b.size : 0 }));
  const allPaths = blobs.map((b) => b.path);
  const subdirPrefix = subdir ? `${subdir}/` : '';
  const relevant = blobs.filter((b) => isAuditRelevantPath(b.path, subdirPrefix));
  const totalBytes = relevant.reduce((sum, b) => sum + b.size, 0);
  if (relevant.length > MAX_BOT_STATIC_FILES || totalBytes > MAX_BOT_STATIC_BYTES) {
    return null;
  }

  const files: Record<string, string> = {};
  const failedFetches: Array<{ path: string; reason: string }> = [];
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < relevant.length) {
      const item = relevant[cursor++]!;
      const encoded = item.path
        .split('/')
        .map((s) => encodeURIComponent(s))
        .join('/');
      const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(commitSha)}/${encoded}`;
      try {
        const res = await fetchFn(rawUrl, { headers: { 'User-Agent': MONITOR_USER_AGENT } });
        if (!res.ok) failedFetches.push({ path: item.path, reason: `HTTP ${res.status}` });
        else files[item.path] = await res.text();
      } catch (err) {
        failedFetches.push({
          path: item.path,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(RAW_FETCH_CONCURRENCY, relevant.length) }, worker));

  return analyzeSnapshot(
    {
      sourceKind: 'github-public',
      owner,
      repo,
      commitSha,
      defaultBranch,
      defaultBranchHeadSha: commitSha,
      subdir: subdir || undefined,
      allPaths,
      files,
      githubLicenseSpdx: licenseSpdx,
      failedFetches,
    },
    nowIso,
  );
}

export interface ImpactCheckSummary {
  checked: number;
  commitsChanged: number;
  improvedCount: number;
  results: RepoImpactCheckRow[];
  improvements: DigestImpactImprovement[];
}

async function upsertImpactCheckRow(
  db: MonitorD1Database,
  row: RepoImpactCheckRow,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO repo_impact_checks (
        entry_id, repo_owner, repo_name, subdir,
        baseline_commit_sha, baseline_static_tier, baseline_dynamic_status,
        baseline_blocker_count, baseline_warning_count,
        latest_commit_sha, latest_static_tier, latest_dynamic_status,
        latest_blocker_count, latest_warning_count,
        commits_changed, improved, improvement_summary,
        last_checked_at, first_improved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(entry_id) DO UPDATE SET
        latest_commit_sha = excluded.latest_commit_sha,
        latest_static_tier = excluded.latest_static_tier,
        latest_dynamic_status = excluded.latest_dynamic_status,
        latest_blocker_count = excluded.latest_blocker_count,
        latest_warning_count = excluded.latest_warning_count,
        commits_changed = excluded.commits_changed,
        improved = excluded.improved,
        improvement_summary = excluded.improvement_summary,
        last_checked_at = excluded.last_checked_at,
        first_improved_at = COALESCE(repo_impact_checks.first_improved_at, excluded.first_improved_at)`,
    )
    .bind(
      row.entry_id,
      row.repo_owner,
      row.repo_name,
      row.subdir,
      row.baseline_commit_sha,
      row.baseline_static_tier,
      row.baseline_dynamic_status,
      row.baseline_blocker_count,
      row.baseline_warning_count,
      row.latest_commit_sha,
      row.latest_static_tier,
      row.latest_dynamic_status,
      row.latest_blocker_count,
      row.latest_warning_count,
      row.commits_changed,
      row.improved,
      row.improvement_summary,
      row.last_checked_at,
      row.first_improved_at,
    )
    .run();
}

/**
 * Re-checks default-branch HEAD on previously audited repositories (zero GitHub Actions runner cost):
 * when newer commits exist, re-runs static audit + `VERIFY_CACHE` lookup, records tier/warning
 * improvements in `repo_impact_checks`, and returns summaries for operator digests and `/admin/impact`.
 */
export async function runImpactCheckJob(
  env: MonitorEnv,
  options: {
    limit?: number;
    fetchImpl?: typeof fetch;
    now?: Date;
    excludeEntryIds?: readonly string[];
    discoveredBeforeIso?: string;
  } = {},
): Promise<ImpactCheckSummary> {
  if (!env.MONITOR_DB) {
    return { checked: 0, commitsChanged: 0, improvedCount: 0, results: [], improvements: [] };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const now = options.now ?? new Date();
  const nowIso = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const limit = Math.min(100, Math.max(1, options.limit ?? 50));
  const webBaseUrl = env.CLEANSHEET_WEB_URL?.trim() || DEFAULT_CLEANSHEET_WEB_URL;
  const excludedIds = new Set(options.excludeEntryIds ?? []);
  const discoveredBeforeMs = options.discoveredBeforeIso
    ? Date.parse(options.discoveredBeforeIso)
    : Number.NaN;

  const fetchLimit = Math.min(200, Math.max(limit * 2, limit));
  const { results: entries } = await env.MONITOR_DB.prepare(
    `SELECT f.* FROM feed_entries f
     LEFT JOIN operator_triage t ON t.entry_id = f.id
     WHERE f.visibility = 'public'
       AND (t.entry_id IS NULL OR t.digest_emailed_at IS NOT NULL)
     ORDER BY f.discovered_at DESC
     LIMIT ?`,
  )
    .bind(fetchLimit)
    .all<FeedEntryRow>();

  // Group by repo_owner/repo_name/subdir and keep the EARLIEST discovered entry as the
  // original baseline (so newer commits persisted for the public feed never mask the baseline delta),
  // while skipping entries discovered in the current run before they have been emailed.
  const baselineByTarget = new Map<string, FeedEntryRow>();
  const targetOrder: string[] = [];
  for (const e of entries) {
    if (excludedIds.has(e.id)) continue;
    if (Number.isFinite(discoveredBeforeMs)) {
      const discMs = Date.parse(e.discovered_at);
      if (Number.isFinite(discMs) && discMs >= discoveredBeforeMs) continue;
    }
    const key = `${e.repo_owner.toLowerCase()}/${e.repo_name.toLowerCase()}::${e.subdir}`;
    const prev = baselineByTarget.get(key);
    if (!prev) {
      if (targetOrder.length >= limit) continue;
      targetOrder.push(key);
      baselineByTarget.set(key, e);
    } else if (e.discovered_at < prev.discovered_at) {
      baselineByTarget.set(key, e);
    }
  }
  const uniqueEntries: FeedEntryRow[] = targetOrder
    .map((k) => baselineByTarget.get(k))
    .filter((e): e is FeedEntryRow => Boolean(e));

  const token = await resolveReadOnlyGitHubToken(env, fetchFn);
  const headers = buildGitHubHeaders(token ?? null);

  const checkRows: RepoImpactCheckRow[] = [];
  const improvements: DigestImpactImprovement[] = [];

  for (const entry of uniqueEntries) {
    try {
      const repoRes = await fetchFn(
        `https://api.github.com/repos/${encodeURIComponent(entry.repo_owner)}/${encodeURIComponent(entry.repo_name)}`,
        { headers },
      );
      if (!repoRes.ok) continue;
      const repoJson = (await repoRes.json()) as {
        default_branch?: string;
        private?: boolean;
        license?: { spdx_id?: string | null } | null;
      };
      if (repoJson.private) continue;
      const defaultBranch = repoJson.default_branch ?? 'main';

      const commitRes = await fetchFn(
        `https://api.github.com/repos/${encodeURIComponent(entry.repo_owner)}/${encodeURIComponent(entry.repo_name)}/commits/${encodeURIComponent(defaultBranch)}`,
        { headers },
      );
      if (!commitRes.ok) continue;
      const commitJson = (await commitRes.json()) as {
        sha?: string;
        commit?: { committer?: { date?: string }; author?: { date?: string } };
      };
      const latestSha = (commitJson.sha ?? '').toLowerCase();
      if (!SHA40_RE.test(latestSha)) continue;
      const latestCommitDate =
        commitJson.commit?.committer?.date ?? commitJson.commit?.author?.date ?? null;

      let baselineSnap: SnapshotV1 | null = null;
      if (env.SNAPSHOT_BUCKET) {
        const obj = await env.SNAPSHOT_BUCKET.get(entry.snapshot_r2_key);
        if (obj) {
          try {
            baselineSnap = await obj.json<SnapshotV1>();
          } catch {
            baselineSnap = null;
          }
        }
      }
      const baselineCounts = countBaselineIssues(entry, baselineSnap);
      const commitsChanged = latestSha !== entry.commit_sha.toLowerCase();
      // If GitHub reports a commit timestamp strictly older than `entry.discovered_at`,
      // the HEAD commit already existed before we discovered the entry (e.g., the paper
      // linked to a historical commit SHA), so it is not a post-discovery author improvement.
      const isPreDiscoveryHeadCommit = (() => {
        if (!commitsChanged || !latestCommitDate) return false;
        const commitMs = Date.parse(latestCommitDate);
        const discMs = Date.parse(entry.discovered_at);
        return Number.isFinite(commitMs) && Number.isFinite(discMs) && commitMs < discMs;
      })();

      let latestStaticTier = entry.static_tier;
      let latestDynamicStatus: DynamicMonitorStatus = entry.dynamic_status;
      let latestBlockers = baselineCounts.blockers;
      let latestWarnings = baselineCounts.warnings;

      if (commitsChanged) {
        const latestReport = await runLightweightStaticAuditAtSha(
          entry.repo_owner,
          entry.repo_name,
          latestSha,
          defaultBranch,
          repoJson.license?.spdx_id ?? null,
          entry.subdir,
          headers,
          fetchFn,
          nowIso,
        );
        if (latestReport) {
          latestStaticTier = latestReport.summary.incompleteScan
            ? 'Incomplete'
            : latestReport.summary.tier;
          const counts = countReportIssues(latestReport);
          latestBlockers = counts.blockers;
          latestWarnings = counts.warnings;
        }
        const latestCached = await lookupSharedVerifyCache(
          env.VERIFY_CACHE,
          entry.repo_owner,
          entry.repo_name,
          latestSha,
          entry.subdir,
        );
        if (latestCached) {
          latestDynamicStatus = deriveDynamicMonitorStatus(
            latestCached.attestation,
            latestStaticTier,
          );
        } else if (latestStaticTier !== entry.static_tier) {
          latestDynamicStatus = 'skipped_pregate';
        }
      } else {
        // Even on the same SHA, check if the author later ran clean-room verification via web UI
        const sameShaCached = await lookupSharedVerifyCache(
          env.VERIFY_CACHE,
          entry.repo_owner,
          entry.repo_name,
          latestSha,
          entry.subdir,
        );
        if (sameShaCached) {
          latestDynamicStatus = deriveDynamicMonitorStatus(
            sameShaCached.attestation,
            latestStaticTier,
          );
        }
      }

      const rawDelta = computeImpactDelta(
        {
          staticTier: entry.static_tier,
          dynamicStatus: entry.dynamic_status,
          blockers: baselineCounts.blockers,
          warnings: baselineCounts.warnings,
        },
        {
          staticTier: latestStaticTier,
          dynamicStatus: latestDynamicStatus,
          blockers: latestBlockers,
          warnings: latestWarnings,
        },
      );
      const delta: ImpactDeltaResult = isPreDiscoveryHeadCommit
        ? { improved: false, summary: null }
        : rawDelta;

      const existingCheck = await loadExistingImpactCheck(env.MONITOR_DB, entry.id);
      const isMaterial = isMaterialImpactUpgrade(
        {
          staticTier: entry.static_tier,
          dynamicStatus: entry.dynamic_status,
          blockers: baselineCounts.blockers,
          warnings: baselineCounts.warnings,
        },
        {
          staticTier: latestStaticTier,
          dynamicStatus: latestDynamicStatus,
          blockers: latestBlockers,
          warnings: latestWarnings,
        },
      );

      const row: RepoImpactCheckRow = {
        entry_id: entry.id,
        repo_owner: entry.repo_owner,
        repo_name: entry.repo_name,
        subdir: entry.subdir,
        baseline_commit_sha: entry.commit_sha,
        baseline_static_tier: entry.static_tier,
        baseline_dynamic_status: entry.dynamic_status,
        baseline_blocker_count: baselineCounts.blockers,
        baseline_warning_count: baselineCounts.warnings,
        latest_commit_sha: latestSha,
        latest_static_tier: latestStaticTier,
        latest_dynamic_status: latestDynamicStatus,
        latest_blocker_count: latestBlockers,
        latest_warning_count: latestWarnings,
        commits_changed: commitsChanged ? 1 : 0,
        improved: delta.improved ? 1 : 0,
        improvement_summary: delta.summary,
        last_checked_at: nowIso,
        first_improved_at: existingCheck?.first_improved_at ?? (delta.improved ? nowIso : null),
        last_notified_commit_sha: existingCheck?.last_notified_commit_sha ?? null,
        last_notified_at: existingCheck?.last_notified_at ?? null,
        last_notified_summary: existingCheck?.last_notified_summary ?? null,
      };

      await upsertImpactCheckRow(env.MONITOR_DB, row);
      checkRows.push(row);

      if (shouldNotifyImpactImprovement(existingCheck, latestSha, delta, isMaterial)) {
        improvements.push({
          check: row,
          arxivId: entry.arxiv_id,
          title: entry.title,
          permalinkUrl: buildCleanSheetPermalink(
            webBaseUrl,
            entry.repo_owner,
            entry.repo_name,
            latestSha,
            entry.subdir,
            entry.arxiv_id,
          ),
        });
      }
    } catch {
      // Non-fatal per-repo failure so one network hiccup never breaks the batch
    }
  }

  return {
    checked: checkRows.length,
    commitsChanged: checkRows.filter((r) => r.commits_changed === 1).length,
    improvedCount: checkRows.filter((r) => r.improved === 1).length,
    results: checkRows,
    improvements,
  };
}

export async function loadImpactChecksFromDb(
  db: MonitorD1Database | undefined,
  options: { onlyImproved?: boolean; limit?: number } = {},
): Promise<RepoImpactCheckRow[]> {
  if (!db) return [];
  const limit = Math.min(100, Math.max(1, options.limit ?? 50));
  const sql = options.onlyImproved
    ? `SELECT * FROM repo_impact_checks WHERE improved = 1 ORDER BY last_checked_at DESC LIMIT ?`
    : `SELECT * FROM repo_impact_checks ORDER BY improved DESC, last_checked_at DESC LIMIT ?`;
  try {
    const { results } = await db.prepare(sql).bind(limit).all<RepoImpactCheckRow>();
    return results;
  } catch {
    // Graceful degradation if migration 0002 has not been applied yet
    return [];
  }
}
