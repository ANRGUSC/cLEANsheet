import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  analyzeSnapshot,
  classifyExcludedPath,
  evaluateStaticPreGate,
  isCompanionDocFilename,
  isLicenseFilename,
  normalizePosixPath,
  resolveScopedWorkspace,
  scanPackaging,
  type RepoSnapshot,
  type ScorecardReportV1,
  type StaticPreGateResult,
} from '../../src/core';

export const DEFAULT_MAX_READ_BYTES = 1_500_000;
export const MAX_ALLOWED_READ_BYTES = 16_000_000;

export function resolveMaxReadBytes(raw?: number): number {
  if (raw === undefined) return DEFAULT_MAX_READ_BYTES;
  if (!Number.isInteger(raw) || raw < 1 || raw > MAX_ALLOWED_READ_BYTES) {
    throw new Error(
      `maxReadBytes must be an integer between 1 and ${MAX_ALLOWED_READ_BYTES.toLocaleString()} (got ${raw})`,
    );
  }
  return raw;
}
const SKIP_WALK_DIRS = new Set([
  '.git',
  '.lake',
  'lake-packages',
  'node_modules',
  'dist',
  '.e2e-dist',
  '__pycache__',
]);

const RELEVANT_BASENAMES = new Set([
  'lean-toolchain',
  'lakefile.toml',
  'lakefile.lean',
  'lake-manifest.json',
  'formalization.yaml',
  'license',
  'license.md',
  'license.txt',
  'copying',
  'comparator.json',
]);

function isRelevantTextFile(posixPath: string): boolean {
  const lower = posixPath.toLowerCase();
  const base = lower.split('/').pop() ?? lower;
  if (lower.endsWith('.lean')) {
    return classifyExcludedPath(posixPath) === null;
  }
  if (lower.endsWith('.tex')) return true;
  if (RELEVANT_BASENAMES.has(base)) return true;
  if (base.startsWith('readme')) return true;
  if (isLicenseFilename(base) || isCompanionDocFilename(base)) return true;
  if (lower.startsWith('.github/workflows/') && (lower.endsWith('.yml') || lower.endsWith('.yaml'))) {
    return true;
  }
  if (lower === '.gitlab-ci.yml') return true;
  if (lower.includes('comparator') && lower.endsWith('.json')) return true;
  return false;
}

export function detectGitCommitSha(repoDir: string): string {
  if (existsSync(path.join(repoDir, '.git'))) {
    try {
      const sha = execFileSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (/^[0-9a-f]{40}$/i.test(sha)) {
        return sha.toLowerCase();
      }
    } catch {
      // Fall back to deterministic content hash below
    }
  }
  return '';
}

export interface LocalSnapshotOptions {
  repoDir: string;
  owner?: string;
  repo?: string;
  commitSha?: string;
  subdir?: string;
  requestedTheorems?: string[];
  /** Bounded per-file read limit in bytes (default: 1,500,000; max: 16,000,000). */
  maxReadBytes?: number;
}

/**
 * Builds an in-memory `RepoSnapshot` from a local filesystem directory,
 * reusing `src/core/scope/` exclusions so `.git`/`.lake`/vendored directories
 * never bloat memory.
 */
export function buildSnapshotFromLocalDir(options: LocalSnapshotOptions): RepoSnapshot {
  const maxReadBytes = resolveMaxReadBytes(options.maxReadBytes);
  const rootDir = path.resolve(options.repoDir);
  if (!existsSync(rootDir) || !statSync(rootDir).isDirectory()) {
    throw new Error(`Repository directory does not exist: ${rootDir}`);
  }

  const allPaths: string[] = [];
  const files: Record<string, string> = Object.create(null);
  const oversized = new Map<string, number>();

  function walk(currentAbs: string, relPrefix: string): void {
    const entries = readdirSync(currentAbs, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_WALK_DIRS.has(entry.name)) continue;
        walk(path.join(currentAbs, entry.name), relPrefix ? `${relPrefix}/${entry.name}` : entry.name);
        continue;
      }
      if (!entry.isFile()) continue;
      const posixPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      allPaths.push(posixPath);

      if (isRelevantTextFile(posixPath)) {
        const absFile = path.join(currentAbs, entry.name);
        const st = statSync(absFile);
        if (st.size <= maxReadBytes) {
          const content = readFileSync(absFile, 'utf8');
          files[posixPath] = content;
        } else {
          oversized.set(posixPath, st.size);
        }
      }
    }
  }

  walk(rootDir, '');

  const normalizedSubdir = options.subdir?.trim() ? normalizePosixPath(options.subdir.trim()) : '';
  const requestedTheorems = options.requestedTheorems?.map((t) => t.trim()).filter(Boolean) ?? [];

  // File presence also affects grading, for example licenses and dependency paths.
  // JSON framing distinguishes absent, empty and unread contents, including NULs.
  const hash = createHash('sha256');
  hash.update(JSON.stringify(['cleansheet-local-v1', maxReadBytes, normalizedSubdir, requestedTheorems]));
  for (const name of [...allPaths].sort()) {
    hash.update(JSON.stringify([name, files[name] ?? null, oversized.get(name) ?? null]));
  }
  const auditInputSha256 = hash.digest('hex');
  const resolvedSha =
    options.commitSha?.trim() ||
    detectGitCommitSha(rootDir) ||
    auditInputSha256.slice(0, 40);

  const repoName = options.repo?.trim() || path.basename(rootDir);
  const owner = options.owner?.trim() || 'local';

  const snapshot: RepoSnapshot = {
    sourceKind: options.owner ? 'github-public' : 'local-zip',
    owner,
    repo: repoName,
    commitSha: resolvedSha,
    auditInputSha256,
    maxReadBytes,
    requestedTheorems: requestedTheorems.length ? requestedTheorems : undefined,
    subdir: normalizedSubdir || undefined,
    allPaths,
    files,
  };
  if (oversized.size) {
    const scope = resolveScopedWorkspace(snapshot);
    const selected = new Set([...scope.ownedLeanPaths, ...scope.readmePaths, ...scope.companionDocPaths,
      ...scope.inRepoTexPaths, ...scope.ciWorkflowPaths, ...scope.comparatorConfigPaths, ...scope.licensePaths,
      scope.leanToolchainPath, scope.lakeManifestPath, scope.lakefilePath]);
    if (scope.lakefilePath) selected.add(scope.lakefilePath.replace(/[^/]+$/, 'formalization.yaml'));
    snapshot.failedFetches = [...oversized].filter(([path]) => selected.has(path))
      .map(([path, size]) => ({ path, reason: `${size} bytes exceeds the ${maxReadBytes}-byte local read limit` }));
  }
  return snapshot;
}

export interface StaticAuditOutput {
  snapshot: RepoSnapshot;
  report: ScorecardReportV1;
  preGate: StaticPreGateResult;
  /** Resolved Lake package directory (e.g. "lean" when auto-detected inside a root scan). */
  packageDir: string;
}

export function runLocalStaticAudit(options: LocalSnapshotOptions): StaticAuditOutput {
  const snapshot = buildSnapshotFromLocalDir(options);
  const workspace = resolveScopedWorkspace(snapshot);
  const packaging = scanPackaging(snapshot, workspace);
  const report = analyzeSnapshot(snapshot);
  const preGate = evaluateStaticPreGate(report);
  const packageDir = packaging.packageDir ?? (options.subdir?.trim() ? normalizePosixPath(options.subdir.trim()) : '');
  return { snapshot, report, preGate, packageDir };
}
