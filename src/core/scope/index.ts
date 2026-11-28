import type { ExcludedFileRecord, RepoSnapshot, ScopedWorkspace } from '../types';

const EXCLUDED_SEGMENT_REASONS: ReadonlyArray<{ segment: string; reason: string }> = [
  { segment: '.git', reason: 'git metadata' },
  { segment: '.lake', reason: 'lake build/package cache' },
  { segment: 'lake-packages', reason: 'legacy lake packages' },
  { segment: '.elan', reason: 'elan toolchain directory' },
  { segment: 'build', reason: 'build output directory' },
  { segment: 'node_modules', reason: 'node_modules' },
  { segment: 'vendor', reason: 'vendored dependency' },
  { segment: 'third_party', reason: 'third-party dependency' },
  { segment: 'third-party', reason: 'third-party dependency' },
  { segment: 'external', reason: 'external dependency' },
  { segment: 'scratch', reason: 'scratch directory' },
  { segment: 'logs', reason: 'logs directory' },
  { segment: 'tmp', reason: 'temporary directory' },
];

const NON_LIBRARY_DIR_SEGMENTS = new Set([
  'test',
  'tests',
  'example',
  'examples',
  'script',
  'scripts',
  'benchmark',
  'benchmarks',
]);

export function normalizePosixPath(p: string): string {
  return p
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\/+/g, '/');
}

export function dirnamePosix(p: string): string {
  const norm = normalizePosixPath(p);
  const idx = norm.lastIndexOf('/');
  return idx === -1 ? '' : norm.slice(0, idx);
}

export function basenamePosix(p: string): string {
  const norm = normalizePosixPath(p);
  const idx = norm.lastIndexOf('/');
  return idx === -1 ? norm : norm.slice(idx + 1);
}

export function joinPosix(dir: string, name: string): string {
  const d = normalizePosixPath(dir);
  const n = normalizePosixPath(name);
  if (!d) return n;
  if (!n) return d;
  return `${d}/${n}`;
}

/**
 * Checks whether any path segment matches an excluded directory
 * (`.lake/`, `vendor/`, `scratch/`, etc.).
 */
export function classifyExcludedPath(relPath: string): string | null {
  const norm = normalizePosixPath(relPath);
  const parts = norm.split('/');
  // Only inspect directory segments (all except filename)
  const dirParts = parts.slice(0, -1);
  for (const part of dirParts) {
    const low = part.toLowerCase();
    for (const rule of EXCLUDED_SEGMENT_REASONS) {
      if (low === rule.segment) {
        return rule.reason;
      }
    }
  }
  return null;
}

/**
 * Resolves the nearest file matching `predicate` by walking upward from `startDir`
 * to the repository root.
 */
function findNearestUpward(
  allPathsSet: Set<string>,
  allPaths: string[],
  startDir: string,
  filenames: string[],
): string | undefined {
  let cur = normalizePosixPath(startDir);
  while (true) {
    for (const name of filenames) {
      const candidate = joinPosix(cur, name);
      if (allPathsSet.has(candidate)) {
        return candidate;
      }
    }
    // Case-insensitive fallback within `cur`
    const prefix = cur ? `${cur}/` : '';
    const lowerTargets = new Set(filenames.map((f) => f.toLowerCase()));
    const directMatch = allPaths.find((p) => {
      if (!p.startsWith(prefix)) return false;
      const rest = p.slice(prefix.length);
      return !rest.includes('/') && lowerTargets.has(rest.toLowerCase());
    });
    if (directMatch) return directMatch;

    if (!cur) break;
    cur = dirnamePosix(cur);
  }
  return undefined;
}

function countNonEmptyLines(content: string | undefined): number {
  if (!content) return 0;
  let count = 0;
  for (const line of content.split(/\r?\n/)) {
    if (line.trim().length > 0) count++;
  }
  return count;
}

/**
 * Classifies whether a `.lean` path lives inside a non-library test/example/script
 * directory relative to the package root, while respecting declared `lean_lib` roots.
 */
export function isNonLibraryLeanPath(
  filePath: string,
  packageDir: string,
  declaredLibRoots: string[],
): boolean {
  const norm = normalizePosixPath(filePath);
  const pkgPrefix = packageDir ? `${normalizePosixPath(packageDir)}/` : '';
  const rel = pkgPrefix && norm.startsWith(pkgPrefix) ? norm.slice(pkgPrefix.length) : norm;
  const segments = rel.split('/');
  if (segments.length < 2) return false;

  const topDir = segments[0]!;
  const lowerLibs = new Set(declaredLibRoots.map((r) => r.toLowerCase()));
  // If the top directory itself is explicitly declared as a `lean_lib`, it IS a library root.
  if (lowerLibs.has(topDir.toLowerCase())) {
    return false;
  }

  return NON_LIBRARY_DIR_SEGMENTS.has(topDir.toLowerCase());
}

/**
 * Partitions a repository snapshot into paper-owned `.lean` files, excluded `.lean` files,
 * build/config files (walking upward when `subdir` is set), CI workflows, docs, and `.tex`.
 */
export function resolveScopedWorkspace(snapshot: RepoSnapshot): ScopedWorkspace {
  const subdir = snapshot.subdir ? normalizePosixPath(snapshot.subdir) : '';
  const subdirPrefix = subdir ? `${subdir}/` : '';
  const allPaths = snapshot.allPaths.map(normalizePosixPath);
  const allPathsSet = new Set(allPaths);

  const ownedLeanPaths: string[] = [];
  const excludedLeanFiles: ExcludedFileRecord[] = [];
  const inRepoTexPaths: string[] = [];

  const companionTex = snapshot.companionTexPath
    ? normalizePosixPath(snapshot.companionTexPath)
    : '';

  let hasBlueprintDir = false;
  let hasChallengeFile = false;
  let hasSolutionFile = false;

  for (const path of allPaths) {
    const inSubdir = !subdirPrefix || path.startsWith(subdirPrefix);
    const excludedReason = classifyExcludedPath(path);

    if (path.endsWith('.lean')) {
      if (!inSubdir) {
        continue;
      }
      if (excludedReason) {
        excludedLeanFiles.push({
          path,
          reason: excludedReason,
          loc: countNonEmptyLines(snapshot.files[path]),
        });
        continue;
      }
      ownedLeanPaths.push(path);
      const low = path.toLowerCase();
      if (low.includes('challenge')) hasChallengeFile = true;
      if (low.includes('solution')) hasSolutionFile = true;
    }

    if (inSubdir && !excludedReason) {
      const low = path.toLowerCase();
      if (
        low.includes('/blueprint/') ||
        low.startsWith('blueprint/') ||
        low.includes('leanblueprint')
      ) {
        hasBlueprintDir = true;
      }
    }

    if (path.endsWith('.tex') && !excludedReason) {
      if (companionTex) {
        if (path === companionTex || path.startsWith(`${companionTex}/`)) {
          inRepoTexPaths.push(path);
        }
      } else if (inSubdir) {
        inRepoTexPaths.push(path);
      }
    }
  }

  // Also check root blueprint/ directory when subdir is set
  if (!hasBlueprintDir) {
    hasBlueprintDir = allPaths.some((p) => {
      if (classifyExcludedPath(p)) return false;
      const low = p.toLowerCase();
      return low.startsWith('blueprint/') || low.includes('/blueprint/');
    });
  }

  // Resolve build files walking upward from subdir to repo root
  const leanToolchainPath = findNearestUpward(allPathsSet, allPaths, subdir, ['lean-toolchain']);
  const lakefilePath = findNearestUpward(allPathsSet, allPaths, subdir, [
    'lakefile.toml',
    'lakefile.lean',
  ]);
  const lakeManifestPath = findNearestUpward(allPathsSet, allPaths, subdir, [
    'lake-manifest.json',
  ]);

  const inheritedRootBuildConfig = Boolean(
    subdirPrefix &&
      ((leanToolchainPath && !leanToolchainPath.startsWith(subdirPrefix)) ||
        (lakefilePath && !lakefilePath.startsWith(subdirPrefix))),
  );

  // CI workflows are always at repo root
  const ciWorkflowPaths = allPaths
    .filter((p) => {
      if (classifyExcludedPath(p)) return false;
      return (
        (p.startsWith('.github/workflows/') && (p.endsWith('.yml') || p.endsWith('.yaml'))) ||
        p === '.gitlab-ci.yml'
      );
    })
    .sort();

  // README files: prefer subdir README, also include root README if distinct
  const readmeNames = ['README.md', 'readme.md', 'README.rst', 'README.txt', 'README'];
  const readmePaths: string[] = [];
  const nearReadme = findNearestUpward(allPathsSet, allPaths, subdir, readmeNames);
  if (nearReadme) readmePaths.push(nearReadme);
  const rootReadme = findNearestUpward(allPathsSet, allPaths, '', readmeNames);
  if (rootReadme && !readmePaths.includes(rootReadme)) {
    readmePaths.push(rootReadme);
  }

  // LICENSE files: check subdir then root
  const licenseNames = [
    'LICENSE',
    'LICENSE.md',
    'LICENSE.txt',
    'LICENCE',
    'LICENCE.md',
    'COPYING',
  ];
  const licensePaths: string[] = [];
  const nearLic = findNearestUpward(allPathsSet, allPaths, subdir, licenseNames);
  if (nearLic) licensePaths.push(nearLic);
  const rootLic = findNearestUpward(allPathsSet, allPaths, '', licenseNames);
  if (rootLic && !licensePaths.includes(rootLic)) {
    licensePaths.push(rootLic);
  }

  ownedLeanPaths.sort();
  excludedLeanFiles.sort((a, b) => a.path.localeCompare(b.path));
  inRepoTexPaths.sort();

  return {
    subdirPrefix,
    ownedLeanPaths,
    excludedLeanFiles,
    leanToolchainPath,
    lakefilePath,
    lakeManifestPath,
    inheritedRootBuildConfig,
    ciWorkflowPaths,
    readmePaths,
    licensePaths,
    inRepoTexPaths,
    hasBlueprintDir,
    hasChallengeFile,
    hasSolutionFile,
  };
}
