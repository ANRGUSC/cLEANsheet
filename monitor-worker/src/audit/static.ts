import {
  analyzeSnapshot,
  classifyExcludedPath,
  type RepoSnapshot,
  type ScorecardReportV1,
} from '../../../src/core';
import { MONITOR_USER_AGENT, type ArxivOaiRecord } from '../arxiv/oai';
import type { DiscoveredLeanRepo } from '../github/discover';
import {
  DEFAULT_CLEANSHEET_WEB_URL,
  type DynamicMonitorStatus,
  type FeedEntryRow,
  type MonitorD1Database,
  type MonitorR2Bucket,
  type OperatorTriageRow,
  type SnapshotV1,
} from '../types';

export const MAX_BOT_STATIC_FILES = 800;
export const MAX_BOT_STATIC_BYTES = 16 * 1024 * 1024;
const RAW_FETCH_CONCURRENCY = 6;

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function buildFeedEntryId(
  arxivId: string,
  arxivVersion: number,
  owner: string,
  repo: string,
  commitSha: string,
  subdir: string,
): Promise<string> {
  const key = [
    arxivId.toLowerCase(),
    `v${arxivVersion}`,
    `${owner.toLowerCase()}/${repo.toLowerCase()}`,
    commitSha.toLowerCase(),
    subdir.trim().replace(/^\/+|\/+$/g, ''),
  ].join('|');
  return sha256Hex(key);
}

export async function buildSnapshotR2Key(
  arxivId: string,
  arxivVersion: number,
  commitSha: string,
  subdir: string,
): Promise<string> {
  const normSubdir = subdir.trim().replace(/^\/+|\/+$/g, '');
  const subdirHash = (await sha256Hex(normSubdir || '.')).slice(0, 8);
  const safeArxiv = arxivId.replace(/[^A-Za-z0-9._-]/g, '_');
  return `snapshots/${safeArxiv}/v${arxivVersion}/${commitSha.toLowerCase().slice(0, 12)}-${subdirHash}.v1.json`;
}

export function buildCleanSheetPermalink(
  webBaseUrl: string,
  owner: string,
  repo: string,
  commitSha: string,
  subdir: string,
  arxivId: string,
): string {
  const base = webBaseUrl.endsWith('/') ? webBaseUrl : `${webBaseUrl}/`;
  const url = new URL(base);
  url.searchParams.set('repo', `${owner}/${repo}`);
  url.searchParams.set('ref', commitSha.toLowerCase());
  if (subdir) url.searchParams.set('subdir', subdir);
  if (arxivId) url.searchParams.set('arxiv', arxivId);
  return url.toString();
}

export function isRetroactiveLeanAddition(
  record: ArxivOaiRecord,
  hasPriorVersionEntry: boolean,
): boolean {
  if (record.version < 2 || hasPriorVersionEntry) return false;
  const v1Ms = Date.parse(record.v1SubmittedAt);
  const vnMs = Date.parse(record.latestUpdatedAt);
  if (Number.isFinite(v1Ms) && Number.isFinite(vnMs)) {
    const daysDiff = (vnMs - v1Ms) / (1000 * 60 * 60 * 24);
    return daysDiff >= 7;
  }
  return true;
}

const COMPANION_DOC_BASENAMES = new Set([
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

const MANIFEST_BASENAMES = new Set([
  'lean-toolchain',
  'lakefile.toml',
  'lakefile.lean',
  'lake-manifest.json',
  'formalization.yaml',
  'comparator.json',
  'comparator-config.json',
]);

function isAuditRelevantPath(filePath: string, subdirPrefix: string): boolean {
  const low = filePath.toLowerCase();
  const base = low.split('/').pop() ?? low;
  if (low.startsWith('.github/workflows/') && (low.endsWith('.yml') || low.endsWith('.yaml'))) {
    return true;
  }
  if (COMPANION_DOC_BASENAMES.has(low)) {
    return true;
  }
  if (subdirPrefix && !filePath.startsWith(subdirPrefix)) return false;
  const rel = subdirPrefix ? filePath.slice(subdirPrefix.length) : filePath;
  if (classifyExcludedPath(rel)) return false;

  return (
    base.endsWith('.lean') ||
    MANIFEST_BASENAMES.has(base) ||
    COMPANION_DOC_BASENAMES.has(base) ||
    base.endsWith('.sh') ||
    base.endsWith('.py')
  );
}

export interface StaticAuditOutput {
  report: ScorecardReportV1;
  snapshot: SnapshotV1;
  feedEntry: FeedEntryRow;
  triage: OperatorTriageRow;
  overWorkerFetchBudget: boolean;
}

/**
 * Fetches relevant files for a discovered GitHub repository inside the Worker memory budget,
 * runs `src/core` deterministic static analysis, and constructs Phase 2-ready D1 + R2 records.
 */
export async function runWorkerStaticAudit(
  discovered: DiscoveredLeanRepo,
  record: ArxivOaiRecord,
  options: {
    webBaseUrl?: string;
    companionTexFiles?: Record<string, string>;
    hasPriorVersionEntry?: boolean;
    fetchImpl?: typeof fetch;
    now?: Date;
    initialDynamicStatus?: DynamicMonitorStatus;
  } = {},
): Promise<StaticAuditOutput> {
  const fetchFn = options.fetchImpl ?? fetch;
  const nowIso = (options.now ?? new Date()).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const webBaseUrl = options.webBaseUrl || DEFAULT_CLEANSHEET_WEB_URL;
  const subdirPrefix = discovered.subdir ? `${discovered.subdir}/` : '';

  const relevantBlobs = discovered.blobs.filter((b) => isAuditRelevantPath(b.path, subdirPrefix));
  const leanBlobCount = relevantBlobs.filter((b) => b.path.toLowerCase().endsWith('.lean')).length;
  const totalBytes = relevantBlobs.reduce((sum, b) => sum + b.size, 0);
  const overWorkerFetchBudget =
    relevantBlobs.length > MAX_BOT_STATIC_FILES || totalBytes > MAX_BOT_STATIC_BYTES;

  const files: Record<string, string> = {};
  const failedFetches: Array<{ path: string; reason: string }> = [];

  if (overWorkerFetchBudget) {
    // Still fetch manifest/README files for metadata while marking scan incomplete so we never crash 128 MB RAM
    const minimalBlobs = relevantBlobs
      .filter((b) => !b.path.toLowerCase().endsWith('.lean'))
      .slice(0, 40);
    await fetchBlobs(discovered, minimalBlobs, files, failedFetches, fetchFn);
    failedFetches.push({
      path: '*',
      reason: `Mega-repo: ${leanBlobCount.toLocaleString()} .lean files (${relevantBlobs.length.toLocaleString()} audit files, ${(totalBytes / (1024 * 1024)).toFixed(1)} MB) exceeded the ${MAX_BOT_STATIC_FILES}-file Worker scan cap.`,
    });
  } else {
    await fetchBlobs(discovered, relevantBlobs, files, failedFetches, fetchFn);
  }

  const companionTexFiles = options.companionTexFiles;
  const hasTex = companionTexFiles && Object.keys(companionTexFiles).length > 0;
  const repoSnapshot: RepoSnapshot = {
    sourceKind: 'github-public',
    owner: discovered.meta.owner,
    repo: discovered.meta.repo,
    commitSha: discovered.commitSha,
    defaultBranch: discovered.meta.defaultBranch,
    defaultBranchHeadSha: discovered.defaultBranchHeadSha,
    subdir: discovered.subdir || undefined,
    arxivId: record.arxivId,
    companionTexPath: hasTex ? `arXiv:${record.arxivId}` : undefined,
    externalTexFiles: hasTex ? companionTexFiles : undefined,
    allPaths: discovered.allPaths,
    files,
    githubLicenseSpdx: discovered.meta.licenseSpdx,
    failedFetches,
  };

  const report = analyzeSnapshot(repoSnapshot, nowIso);
  const retroactive = isRetroactiveLeanAddition(record, Boolean(options.hasPriorVersionEntry));
  const entryId = await buildFeedEntryId(
    record.arxivId,
    record.version,
    discovered.meta.owner,
    discovered.meta.repo,
    discovered.commitSha,
    discovered.subdir,
  );
  const snapshotKey = await buildSnapshotR2Key(
    record.arxivId,
    record.version,
    discovered.commitSha,
    discovered.subdir,
  );
  const permalinkUrl = buildCleanSheetPermalink(
    webBaseUrl,
    discovered.meta.owner,
    discovered.meta.repo,
    discovered.commitSha,
    discovered.subdir,
    record.arxivId,
  );

  const topFindings = report.categories
    .flatMap((c) =>
      c.findings
        .filter((f) => f.severity === 'fail' || f.severity === 'warn')
        .map((f) => ({
          categoryId: c.id,
          severity: f.severity,
          title: f.message,
        })),
    )
    .sort((a, b) => (a.severity === b.severity ? a.categoryId - b.categoryId : a.severity === 'fail' ? -1 : 1))
    .slice(0, 4);

  const topActions = report.remediation.slice(0, 3).map((r) => ({
    priority: r.priority,
    title: r.title,
  }));

  const staticSummary = {
    tier: report.summary.tier,
    badgeLabel: report.summary.badgeLabel,
    incompleteScan: report.summary.incompleteScan,
    theoremCount: report.summary.theoremCount,
    defCount: report.summary.defCount,
    categories: report.categories.map((c) => ({
      id: c.id,
      key: c.key,
      title: c.title,
      status: c.status,
      findingCount: c.findings.length,
    })),
    topFindings,
    topActions,
  };

  const feedEntry: FeedEntryRow = {
    id: entryId,
    arxiv_id: record.arxivId,
    arxiv_version: record.version,
    is_retroactive_addition: retroactive ? 1 : 0,
    submitted_at: record.v1SubmittedAt,
    updated_at: record.latestUpdatedAt,
    discovered_at: nowIso,
    primary_category: record.primaryCategory,
    categories_json: JSON.stringify(record.allCategories),
    title: record.title,
    authors_json: JSON.stringify(record.authors),
    repo_owner: discovered.meta.owner,
    repo_name: discovered.meta.repo,
    commit_sha: discovered.commitSha,
    subdir: discovered.subdir,
    lean_toolchain: report.summary.leanToolchain ?? null,
    owned_loc: report.summary.ownedLoc,
    owned_lean_files: report.summary.ownedLeanFiles,
    paradigm: report.summary.authoringParadigm ?? null,
    static_tier: report.summary.incompleteScan ? 'Incomplete' : report.summary.tier,
    static_summary_json: JSON.stringify(staticSummary),
    dynamic_status: options.initialDynamicStatus ?? (overWorkerFetchBudget ? 'static_only_over_cap' : 'skipped_pregate'),
    dynamic_verifier_version: null,
    checked_theorems: null,
    axiom_clean: null,
    attestation_url: null,
    permalink_url: permalinkUrl,
    snapshot_r2_key: snapshotKey,
    role_4way: 'unclassified',
    role_confidence: null,
    role_model: null,
    visibility: 'public',
  };

  const triage: OperatorTriageRow = {
    entry_id: entryId,
    first_digest_run_id: null,
    digest_emailed_at: null,
    attribution_score: discovered.attribution.score,
    attribution_signals: JSON.stringify(discovered.attribution.signals),
    draft_outreach_kind: null,
    draft_email_subject: null,
    draft_email_body: null,
    operator_status: 'pending',
    debug_notes: overWorkerFetchBudget
      ? `Mega-repo: ${leanBlobCount.toLocaleString()} .lean files exceeded the ${MAX_BOT_STATIC_FILES}-file Worker scan cap - audit via web/CLI.`
      : null,
  };

  const snapshot: SnapshotV1 = {
    schemaVersion: 'cleansheet-snapshot.v1',
    capturedAt: nowIso,
    arxiv: {
      id: record.arxivId,
      version: record.version,
      title: record.title,
      authors: record.authors,
      primaryCategory: record.primaryCategory,
      categories: record.allCategories,
      submittedAt: record.v1SubmittedAt,
      updatedAt: record.latestUpdatedAt,
      isRetroactiveAddition: retroactive,
    },
    target: {
      owner: discovered.meta.owner,
      repo: discovered.meta.repo,
      commitSha: discovered.commitSha,
      subdir: discovered.subdir,
    },
    role4way: {
      label: 'unclassified',
      confidence: null,
      model: null,
    },
    staticReport: report,
    dynamicAttestation: null,
  };

  return {
    report,
    snapshot,
    feedEntry,
    triage,
    overWorkerFetchBudget,
  };
}

async function fetchBlobs(
  discovered: DiscoveredLeanRepo,
  blobs: ReadonlyArray<{ path: string; size: number }>,
  files: Record<string, string>,
  failedFetches: Array<{ path: string; reason: string }>,
  fetchFn: typeof fetch,
): Promise<void> {
  let cursor = 0;
  async function workerLoop(): Promise<void> {
    while (cursor < blobs.length) {
      const item = blobs[cursor++]!;
      const encodedPath = item.path
        .split('/')
        .map((seg) => encodeURIComponent(seg))
        .join('/');
      const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(discovered.meta.owner)}/${encodeURIComponent(discovered.meta.repo)}/${encodeURIComponent(discovered.commitSha)}/${encodedPath}`;
      try {
        const res = await fetchFn(rawUrl, { headers: { 'User-Agent': MONITOR_USER_AGENT } });
        if (!res.ok) {
          failedFetches.push({ path: item.path, reason: `HTTP ${res.status}` });
        } else {
          files[item.path] = await res.text();
        }
      } catch (err) {
        failedFetches.push({
          path: item.path,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(RAW_FETCH_CONCURRENCY, blobs.length) }, workerLoop));
}

export async function hasExistingFeedEntry(
  db: MonitorD1Database,
  entryId: string,
): Promise<boolean> {
  const row = await db.prepare('SELECT id FROM feed_entries WHERE id = ?').bind(entryId).first<{ id: string }>();
  return Boolean(row?.id);
}

export async function hasPriorArxivVersionEntry(
  db: MonitorD1Database,
  arxivId: string,
  currentVersion: number,
): Promise<boolean> {
  const row = await db
    .prepare('SELECT id FROM feed_entries WHERE arxiv_id = ? AND arxiv_version < ? LIMIT 1')
    .bind(arxivId, currentVersion)
    .first<{ id: string }>();
  return Boolean(row?.id);
}

/**
 * Returns true if the exact `(repo_owner, repo_name, commit_sha, subdir)` target has
 * already been audited in `feed_entries` (e.g., an arXiv `v2+` revision pointing to the
 * same Lean commit that was already audited on `v1`).
 */
export async function hasExistingRepoTargetAtCommit(
  db: MonitorD1Database,
  owner: string,
  repo: string,
  commitSha: string,
  subdir: string,
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT id FROM feed_entries
       WHERE LOWER(repo_owner) = LOWER(?)
         AND LOWER(repo_name) = LOWER(?)
         AND subdir = ?
         AND LOWER(commit_sha) = LOWER(?)
       LIMIT 1`,
    )
    .bind(owner, repo, subdir, commitSha)
    .first<{ id: string }>();
  return Boolean(row?.id);
}

/**
 * Returns true if an operator digest alert has ALREADY been sent (`digest_emailed_at IS NOT NULL`)
 * for either the same base `arxiv_id` OR the same `(repo_owner, repo_name, subdir)` target.
 * Used to guarantee a paper/repo is never re-raised as a duplicate discovery card or cold outreach draft.
 */
export async function hasPriorEmailedPaperOrRepo(
  db: MonitorD1Database,
  arxivId: string,
  owner: string,
  repo: string,
  subdir: string,
  excludeEntryId?: string,
): Promise<boolean> {
  const sql = excludeEntryId
    ? `SELECT f.id
       FROM feed_entries f
       INNER JOIN operator_triage t ON t.entry_id = f.id
       WHERE t.digest_emailed_at IS NOT NULL
         AND f.id != ?
         AND (
           f.arxiv_id = ?
           OR (LOWER(f.repo_owner) = LOWER(?) AND LOWER(f.repo_name) = LOWER(?) AND f.subdir = ?)
         )
       LIMIT 1`
    : `SELECT f.id
       FROM feed_entries f
       INNER JOIN operator_triage t ON t.entry_id = f.id
       WHERE t.digest_emailed_at IS NOT NULL
         AND (
           f.arxiv_id = ?
           OR (LOWER(f.repo_owner) = LOWER(?) AND LOWER(f.repo_name) = LOWER(?) AND f.subdir = ?)
         )
       LIMIT 1`;
  const stmt = excludeEntryId
    ? db.prepare(sql).bind(excludeEntryId, arxivId, owner, repo, subdir)
    : db.prepare(sql).bind(arxivId, owner, repo, subdir);
  const row = await stmt.first<{ id: string }>();
  return Boolean(row?.id);
}

export async function persistStaticAudit(
  db: MonitorD1Database | undefined,
  bucket: MonitorR2Bucket | undefined,
  audit: StaticAuditOutput,
): Promise<void> {
  if (bucket) {
    await bucket.put(audit.feedEntry.snapshot_r2_key, JSON.stringify(audit.snapshot, null, 2), {
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
    });
  }

  if (!db) return;
  const e = audit.feedEntry;
  await db
    .prepare(
      `INSERT OR IGNORE INTO feed_entries (
        id, arxiv_id, arxiv_version, is_retroactive_addition,
        submitted_at, updated_at, discovered_at,
        primary_category, categories_json, title, authors_json,
        repo_owner, repo_name, commit_sha, subdir,
        lean_toolchain, owned_loc, owned_lean_files, paradigm,
        static_tier, static_summary_json, dynamic_status,
        dynamic_verifier_version, checked_theorems, axiom_clean, attestation_url,
        permalink_url, snapshot_r2_key, role_4way, role_confidence, role_model, visibility
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      e.id,
      e.arxiv_id,
      e.arxiv_version,
      e.is_retroactive_addition,
      e.submitted_at,
      e.updated_at,
      e.discovered_at,
      e.primary_category,
      e.categories_json,
      e.title,
      e.authors_json,
      e.repo_owner,
      e.repo_name,
      e.commit_sha,
      e.subdir,
      e.lean_toolchain,
      e.owned_loc,
      e.owned_lean_files,
      e.paradigm,
      e.static_tier,
      e.static_summary_json,
      e.dynamic_status,
      e.dynamic_verifier_version,
      e.checked_theorems,
      e.axiom_clean,
      e.attestation_url,
      e.permalink_url,
      e.snapshot_r2_key,
      e.role_4way,
      e.role_confidence,
      e.role_model,
      e.visibility,
    )
    .run();

  const t = audit.triage;
  await db
    .prepare(
      `INSERT OR IGNORE INTO operator_triage (
        entry_id, first_digest_run_id, digest_emailed_at,
        attribution_score, attribution_signals,
        draft_outreach_kind, draft_email_subject, draft_email_body,
        operator_status, debug_notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      t.entry_id,
      t.first_digest_run_id,
      t.digest_emailed_at,
      t.attribution_score,
      t.attribution_signals,
      t.draft_outreach_kind,
      t.draft_email_subject,
      t.draft_email_body,
      t.operator_status,
      t.debug_notes,
    )
    .run();
}
