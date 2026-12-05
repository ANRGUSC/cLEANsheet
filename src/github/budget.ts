import {
  classifyExcludedPath,
  dirnamePosix,
  isCompanionDocFilename,
  isComparatorConfigPath,
  isLicenseFilename,
  isReferenceTexPath,
  normalizePosixPath,
} from '../core/scope';

export interface GitTreeEntry {
  path: string;
  type: 'blob' | 'tree' | 'commit';
  sha: string;
  size?: number;
}

export interface FetchBudgetConfig {
  softMaxLeanFiles: number;
  softMaxBytes: number;
  hardMaxLeanFiles: number;
  hardMaxBytes: number;
  maxSingleFileBytes: number;
}

export const DEFAULT_FETCH_BUDGET: FetchBudgetConfig = {
  softMaxLeanFiles: 400,
  softMaxBytes: 20 * 1024 * 1024, // 20 MB
  hardMaxLeanFiles: 1_000,
  hardMaxBytes: 50 * 1024 * 1024, // 50 MB
  maxSingleFileBytes: 4 * 1024 * 1024, // 4 MB per single file
};

export interface CandidateSubdir {
  subdir: string;
  leanFileCount: number;
  totalBytes: number;
  hasLakefile: boolean;
  hasLeanToolchain: boolean;
}

export interface BudgetPlan {
  /** Paths selected to download (`.lean` in scope + build/CI/README/LICENSE/companion `.tex`). */
  pathsToFetch: string[];
  ownedLeanCount: number;
  ownedLeanBytes: number;
  exceedsSoftBudget: boolean;
  exceedsHardBudget: boolean;
  oversizedSkippedFiles: Array<{ path: string; size: number }>;
  candidateSubdirs: CandidateSubdir[];
}

const NESTED_PACKAGE_SUPPORT_NAMES = new Set([
  'lean-toolchain',
  'lakefile.toml',
  'lakefile.lean',
  'lake-manifest.json',
  'formalization.yaml',
  'comparator.json',
  'comparator-config.json',
  'readme.md',
  'readme.rst',
  'readme.txt',
  'readme',
]);

const BUILD_AND_DOC_NAMES = new Set([
  'lean-toolchain',
  'lakefile.toml',
  'lakefile.lean',
  'lake-manifest.json',
  'formalization.yaml',
  'comparator.json',
  'comparator-config.json',
  'readme.md',
  'readme.rst',
  'readme.txt',
  'readme',
]);

function isRelevantSupportFile(path: string, subdirPrefix: string): boolean {
  if (classifyExcludedPath(path)) return false;

  // CI workflows at repo root
  if (
    (path.startsWith('.github/workflows/') && (path.endsWith('.yml') || path.endsWith('.yaml'))) ||
    path === '.gitlab-ci.yml'
  ) {
    return true;
  }

  const base = path.includes('/') ? path.slice(path.lastIndexOf('/') + 1).toLowerCase() : path.toLowerCase();
  const isCompanionDoc = isCompanionDocFilename(base);
  if (!BUILD_AND_DOC_NAMES.has(base) && !isLicenseFilename(base) && !isCompanionDoc) {
    return false;
  }

  // Include build/doc files at repo root, inside subdir, or along ancestor directories of subdir
  if (!path.includes('/')) return true;
  if (subdirPrefix && path.startsWith(subdirPrefix)) return true;

  const dir = dirnamePosix(path);
  if (isCompanionDoc && dir.toLowerCase() === 'docs') return true;

  if (subdirPrefix) {
    if (subdirPrefix.startsWith(`${dir}/`)) return true;
    if (isCompanionDoc) {
      const lowerDir = dir.toLowerCase();
      if (lowerDir.endsWith('/docs')) {
        const parent = dir.slice(0, -5);
        if (parent && subdirPrefix.startsWith(`${parent}/`)) return true;
      }
    }
  }
  return false;
}

/**
 * Ranks candidate Lean package subdirectories from a Git tree manifest (before downloading blobs)
 * so users scanning a large monorepo can pick their paper's directory with one click.
 */
export function suggestLeanSubdirs(entries: GitTreeEntry[]): CandidateSubdir[] {
  const leanBlobs = entries.filter(
    (e) => e.type === 'blob' && e.path.endsWith('.lean') && !classifyExcludedPath(e.path),
  );
  const lakeDirs = new Set<string>();
  const tcDirs = new Set<string>();

  for (const e of entries) {
    if (e.type !== 'blob' || classifyExcludedPath(e.path)) continue;
    const norm = normalizePosixPath(e.path);
    const base = norm.includes('/') ? norm.slice(norm.lastIndexOf('/') + 1).toLowerCase() : norm.toLowerCase();
    const dir = dirnamePosix(norm);
    if (base === 'lakefile.toml' || base === 'lakefile.lean') {
      if (dir) lakeDirs.add(dir);
    } else if (base === 'lean-toolchain') {
      if (dir) tcDirs.add(dir);
    }
  }

  // Group by explicit package dir (if under a detected lakefile dir), else by top-level dir
  const buckets = new Map<string, { count: number; bytes: number }>();
  const sortedLakeDirs = Array.from(lakeDirs).sort((a, b) => b.length - a.length);

  for (const blob of leanBlobs) {
    const norm = normalizePosixPath(blob.path);
    let key = sortedLakeDirs.find((d) => norm.startsWith(`${d}/`));
    if (!key) {
      const firstSlash = norm.indexOf('/');
      key = firstSlash === -1 ? '.' : norm.slice(0, firstSlash);
    }
    if (key === '.') continue;
    const prev = buckets.get(key) ?? { count: 0, bytes: 0 };
    prev.count += 1;
    prev.bytes += blob.size ?? 0;
    buckets.set(key, prev);
  }

  return Array.from(buckets.entries())
    .map(([subdir, stats]) => ({
      subdir,
      leanFileCount: stats.count,
      totalBytes: stats.bytes,
      hasLakefile: lakeDirs.has(subdir),
      hasLeanToolchain: tcDirs.has(subdir),
    }))
    .sort(
      (a, b) =>
        Number(b.hasLakefile) - Number(a.hasLakefile) ||
        Number(b.hasLeanToolchain) - Number(a.hasLeanToolchain) ||
        b.leanFileCount - a.leanFileCount,
    )
    .slice(0, 12);
}

/**
 * Evaluates pre-download fetch budgets against a repository's Git tree manifest,
 * applying `src/core/scope` exclusion rules before any file body is downloaded.
 */
export function planTreeFetch(
  entries: GitTreeEntry[],
  options: {
    subdir?: string;
    companionTexPath?: string;
    budget?: FetchBudgetConfig;
  } = {},
): BudgetPlan {
  const budget = options.budget ?? DEFAULT_FETCH_BUDGET;
  const subdir = options.subdir ? normalizePosixPath(options.subdir) : '';
  const subdirPrefix = subdir ? `${subdir}/` : '';
  const companionTex = options.companionTexPath ? normalizePosixPath(options.companionTexPath) : '';

  const pathsToFetch = new Set<string>();
  const ownedLeanPaths: string[] = [];
  const nestedSupportCandidates: string[] = [];
  const oversizedSkippedFiles: Array<{ path: string; size: number }> = [];
  let ownedLeanCount = 0;
  let ownedLeanBytes = 0;

  for (const entry of entries) {
    if (entry.type !== 'blob') continue;
    const path = normalizePosixPath(entry.path);
    const size = entry.size ?? 0;

    if (path.endsWith('.lean')) {
      if (subdirPrefix && !path.startsWith(subdirPrefix)) continue;
      if (classifyExcludedPath(path)) continue;
      ownedLeanCount++;
      ownedLeanBytes += size;
      ownedLeanPaths.push(path);
      if (size > budget.maxSingleFileBytes) {
        oversizedSkippedFiles.push({ path, size });
      } else {
        pathsToFetch.add(path);
      }
      continue;
    }

    if (path.endsWith('.tex') && !classifyExcludedPath(path)) {
      const matchTex = companionTex
        ? path === companionTex || path.startsWith(`${companionTex}/`)
        : (!subdirPrefix || path.startsWith(subdirPrefix)) && !isReferenceTexPath(path);
      if (matchTex && size <= budget.maxSingleFileBytes) {
        pathsToFetch.add(path);
      }
      continue;
    }

    if (isRelevantSupportFile(path, subdirPrefix) && size <= budget.maxSingleFileBytes) {
      pathsToFetch.add(path);
      continue;
    }

    if (
      !subdirPrefix &&
      path.includes('/') &&
      !classifyExcludedPath(path) &&
      size <= budget.maxSingleFileBytes
    ) {
      const base = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
      if (
        NESTED_PACKAGE_SUPPORT_NAMES.has(base) ||
        isLicenseFilename(base) ||
        isCompanionDocFilename(base)
      ) {
        nestedSupportCandidates.push(path);
      } else if (isComparatorConfigPath(path)) {
        nestedSupportCandidates.push(path);
      }
    }
  }

  // Include build/doc/comparator files inside nested Lean package directories (e.g. `lean/lakefile.toml`)
  // whenever owned `.lean` files live inside that directory (capping Comparator/*.json fan-out).
  if (nestedSupportCandidates.length > 0 && ownedLeanPaths.length > 0) {
    let comparatorJsonFetched = 0;
    for (const cand of nestedSupportCandidates) {
      const base = cand.slice(cand.lastIndexOf('/') + 1).toLowerCase();
      if (
        !NESTED_PACKAGE_SUPPORT_NAMES.has(base) &&
        !isLicenseFilename(base) &&
        !isCompanionDocFilename(base) &&
        isComparatorConfigPath(cand)
      ) {
        if (comparatorJsonFetched >= 20) continue;
        comparatorJsonFetched++;
        pathsToFetch.add(cand);
        continue;
      }
      const candDir = dirnamePosix(cand);
      const dirPrefix = `${candDir}/`;
      if (ownedLeanPaths.some((lp) => lp.startsWith(dirPrefix))) {
        pathsToFetch.add(cand);
      } else if (isCompanionDocFilename(base) && candDir.toLowerCase().endsWith('/docs')) {
        const parentDir = candDir.slice(0, -5);
        if (parentDir && ownedLeanPaths.some((lp) => lp.startsWith(`${parentDir}/`))) {
          pathsToFetch.add(cand);
        }
      }
    }
  }

  const exceedsSoftBudget =
    ownedLeanCount > budget.softMaxLeanFiles || ownedLeanBytes > budget.softMaxBytes;
  const exceedsHardBudget =
    ownedLeanCount > budget.hardMaxLeanFiles || ownedLeanBytes > budget.hardMaxBytes;

  const candidateSubdirs =
    !subdir && (exceedsSoftBudget || exceedsHardBudget) ? suggestLeanSubdirs(entries) : [];

  return {
    pathsToFetch: Array.from(pathsToFetch).sort(),
    ownedLeanCount,
    ownedLeanBytes,
    exceedsSoftBudget,
    exceedsHardBudget,
    oversizedSkippedFiles,
    candidateSubdirs,
  };
}
