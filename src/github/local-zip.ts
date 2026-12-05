import { unzipSync } from 'fflate';
import {
  classifyExcludedPath,
  isCompanionDocFilename,
  isComparatorConfigPath,
  isLicenseFilename,
  normalizePosixPath,
} from '../core/scope';
import type { RepoSnapshot } from '../core/types';

const MAX_ZIP_ENTRIES = 8_000;
const MAX_SINGLE_TEXT_BYTES = 4 * 1024 * 1024;

const RELEVANT_BASENAMES = new Set([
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

function shouldDecodeFile(path: string): boolean {
  if (classifyExcludedPath(path)) return false;
  if (path.endsWith('.lean') || path.endsWith('.tex')) return true;
  if (
    (path.startsWith('.github/workflows/') && (path.endsWith('.yml') || path.endsWith('.yaml'))) ||
    path === '.gitlab-ci.yml'
  ) {
    return true;
  }
  const base = path.includes('/') ? path.slice(path.lastIndexOf('/') + 1).toLowerCase() : path.toLowerCase();
  return (
    RELEVANT_BASENAMES.has(base) ||
    isLicenseFilename(base) ||
    isCompanionDocFilename(base) ||
    isComparatorConfigPath(path)
  );
}

/**
 * Strips a single common wrapper directory (e.g. `paper-main/` from GitHub or OpenReview zips)
 * when every non-junk entry shares that exact top-level directory.
 */
function stripCommonWrapperDir(paths: string[]): { prefix: string } {
  if (paths.length === 0) return { prefix: '' };
  const firstSlash = paths[0]!.indexOf('/');
  if (firstSlash === -1) return { prefix: '' };
  const candidate = paths[0]!.slice(0, firstSlash + 1);
  const allShare = paths.every((p) => p.startsWith(candidate));
  return { prefix: allShare ? candidate : '' };
}

/**
 * Extracts a local or double-blind conference supplementary `.zip` archive strictly
 * in-browser (zero network uploads) into a `RepoSnapshot` ready for `analyzeSnapshot()`.
 */
export function loadLocalZipSnapshot(
  zipBytes: Uint8Array,
  archiveName: string,
  options: { subdir?: string; companionTexPath?: string } = {},
): RepoSnapshot {
  const entries = unzipSync(zipBytes);
  const rawNames = Object.keys(entries).filter((raw) => {
    if (raw.endsWith('/')) return false;
    const norm = normalizePosixPath(raw);
    if (!norm || norm.startsWith('__MACOSX/') || norm.endsWith('/.DS_Store') || norm === '.DS_Store') {
      return false;
    }
    return true;
  });

  if (rawNames.length > MAX_ZIP_ENTRIES) {
    throw new Error(
      `Archive contains ${rawNames.length} files (limit: ${MAX_ZIP_ENTRIES}). Remove build artifacts like .lake/ before uploading.`,
    );
  }

  const normMap = rawNames.map((raw) => ({ raw, norm: normalizePosixPath(raw) }));
  const { prefix } = stripCommonWrapperDir(normMap.map((e) => e.norm));

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const allPaths: string[] = [];
  const files: Record<string, string> = {};
  const failedFetches: Array<{ path: string; reason: string }> = [];

  for (const { raw, norm } of normMap) {
    const cleanPath = prefix ? norm.slice(prefix.length) : norm;
    if (!cleanPath) continue;
    allPaths.push(cleanPath);

    if (shouldDecodeFile(cleanPath)) {
      const data = entries[raw]!;
      if (data.byteLength > MAX_SINGLE_TEXT_BYTES) {
        failedFetches.push({
          path: cleanPath,
          reason: `Skipped oversized file (${(data.byteLength / (1024 * 1024)).toFixed(1)} MB)`,
        });
      } else {
        files[cleanPath] = decoder.decode(data);
      }
    }
  }

  allPaths.sort();

  return {
    sourceKind: 'local-zip',
    owner: '',
    repo: archiveName.trim() || 'local-archive.zip',
    commitSha: 'local-zip',
    subdir: options.subdir?.trim() || undefined,
    companionTexPath: options.companionTexPath?.trim() || undefined,
    allPaths,
    files,
    failedFetches: failedFetches.length > 0 ? failedFetches : undefined,
  };
}
