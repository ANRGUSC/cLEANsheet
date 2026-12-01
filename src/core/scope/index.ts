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
  'tool',
  'tools',
  'cli',
  'experiments',
]);

const LICENSE_BASENAME_RE = /^(?:licen[cs]e|copying|unlicense)(?:[-.][a-z0-9._-]+)?$/i;
const COMPANION_DOC_BASENAME_RE =
  /^(?:scope|reproducibility|theorems|coverage|audit)(?:\.(?:md|rst|txt))?$/i;

export function isLicenseFilename(basename: string): boolean {
  return LICENSE_BASENAME_RE.test(basename);
}

export function isCompanionDocFilename(basename: string): boolean {
  return COMPANION_DOC_BASENAME_RE.test(basename);
}

export function isComparatorConfigPath(relPath: string): boolean {
  const norm = normalizePosixPath(relPath);
  const low = norm.toLowerCase();
  if (!low.endsWith('.json')) return false;
  const base = basenamePosix(low);
  if (base === 'comparator.json' || base === 'comparator-config.json') return true;
  const dirParts = norm.split('/').slice(0, -1).map((s) => s.toLowerCase());
  return dirParts.includes('comparator');
}

const NON_MANUSCRIPT_TEX_SEGMENTS = new Set(['references', 'bibliography', 'citations']);

/**
 * Checks whether a `.tex` path lives inside a cited-references directory
 * (e.g. `references/0904.3795v1/...`) rather than the paper's own manuscript.
 */
export function isReferenceTexPath(relPath: string): boolean {
  const norm = normalizePosixPath(relPath);
  const dirParts = norm.split('/').slice(0, -1);
  return dirParts.some((seg) => NON_MANUSCRIPT_TEX_SEGMENTS.has(seg.toLowerCase()));
}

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
 * Discovers the primary nested Lean package directory (e.g. `lean/`) inside `subdirPrefix`
 * when no `lakefile.*` or `lean-toolchain` exists at `subdir` itself.
 */
function findPrimaryNestedPackageDir(
  allPaths: string[],
  ownedLeanPaths: string[],
  subdirPrefix: string,
): string | undefined {
  if (ownedLeanPaths.length === 0) return undefined;
  const currentDir = subdirPrefix.replace(/\/$/, '');
  const candidates = new Map<string, { hasLakefile: boolean; hasToolchain: boolean }>();

  for (const p of allPaths) {
    if (subdirPrefix && !p.startsWith(subdirPrefix)) continue;
    if (classifyExcludedPath(p)) continue;
    const base = basenamePosix(p).toLowerCase();
    const isLake = base === 'lakefile.toml' || base === 'lakefile.lean';
    const isTc = base === 'lean-toolchain';
    if (!isLake && !isTc) continue;

    const dir = dirnamePosix(p);
    if (dir === currentDir) continue;
    const prev = candidates.get(dir) ?? { hasLakefile: false, hasToolchain: false };
    if (isLake) prev.hasLakefile = true;
    if (isTc) prev.hasToolchain = true;
    candidates.set(dir, prev);
  }

  if (candidates.size === 0) return undefined;

  const ranked: Array<{
    dir: string;
    hasBoth: boolean;
    hasLakefile: boolean;
    leanCount: number;
    depth: number;
  }> = [];

  for (const [dir, flags] of candidates.entries()) {
    const dirPrefix = `${dir}/`;
    const leanCount = ownedLeanPaths.filter((lp) => lp.startsWith(dirPrefix)).length;
    if (leanCount === 0) continue;
    ranked.push({
      dir,
      hasBoth: flags.hasLakefile && flags.hasToolchain,
      hasLakefile: flags.hasLakefile,
      leanCount,
      depth: dir.split('/').length,
    });
  }

  ranked.sort(
    (a, b) =>
      Number(b.hasBoth) - Number(a.hasBoth) ||
      Number(b.hasLakefile) - Number(a.hasLakefile) ||
      b.leanCount - a.leanCount ||
      a.depth - b.depth ||
      a.dir.localeCompare(b.dir),
  );

  return ranked[0]?.dir;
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

  const dirSegments = segments.slice(0, -1);
  const topDir = dirSegments[0]!;
  const lowerLibs = new Set(declaredLibRoots.map((r) => r.toLowerCase()));

  // Check every directory segment (so nested `subpkg/scripts/...`, `subpkg/tools/...`,
  // `Pkg/Tests/...` are detected), while respecting an explicitly declared `lean_lib` top root.
  for (let i = 0; i < dirSegments.length; i++) {
    const segLow = dirSegments[i]!.toLowerCase();
    if (!NON_LIBRARY_DIR_SEGMENTS.has(segLow)) continue;
    if (i === 0 && lowerLibs.has(topDir.toLowerCase())) {
      continue;
    }
    return true;
  }

  return false;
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
  const comparatorConfigPaths: string[] = [];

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

    if (inSubdir && !excludedReason && isComparatorConfigPath(path)) {
      comparatorConfigPaths.push(path);
    }

    if (path.endsWith('.tex') && !excludedReason) {
      if (companionTex) {
        if (path === companionTex || path.startsWith(`${companionTex}/`)) {
          inRepoTexPaths.push(path);
        }
      } else if (inSubdir && !isReferenceTexPath(path)) {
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

  // Resolve build files walking upward from subdir to repo root, with downward fallback
  // when a repository places its Lean package inside a nested directory (e.g. `lean/`).
  let leanToolchainPath = findNearestUpward(allPathsSet, allPaths, subdir, ['lean-toolchain']);
  let lakefilePath = findNearestUpward(allPathsSet, allPaths, subdir, [
    'lakefile.toml',
    'lakefile.lean',
  ]);
  let lakeManifestPath = findNearestUpward(allPathsSet, allPaths, subdir, [
    'lake-manifest.json',
  ]);

  const nestedPkgDir =
    !lakefilePath || !leanToolchainPath
      ? findPrimaryNestedPackageDir(allPaths, ownedLeanPaths, subdirPrefix)
      : undefined;

  if (nestedPkgDir) {
    if (!leanToolchainPath) {
      leanToolchainPath = findNearestUpward(allPathsSet, allPaths, nestedPkgDir, [
        'lean-toolchain',
      ]);
    }
    if (!lakefilePath) {
      lakefilePath = findNearestUpward(allPathsSet, allPaths, nestedPkgDir, [
        'lakefile.toml',
        'lakefile.lean',
      ]);
    }
    if (!lakeManifestPath) {
      lakeManifestPath = findNearestUpward(allPathsSet, allPaths, nestedPkgDir, [
        'lake-manifest.json',
      ]);
    }
  }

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

  // README files: prefer subdir/package README, also include root README if distinct
  const readmeNames = ['README.md', 'readme.md', 'README.rst', 'README.txt', 'README'];
  const readmePaths: string[] = [];
  const nearReadme = findNearestUpward(
    allPathsSet,
    allPaths,
    nestedPkgDir ?? subdir,
    readmeNames,
  );
  if (nearReadme) readmePaths.push(nearReadme);
  const rootReadme = findNearestUpward(allPathsSet, allPaths, '', readmeNames);
  if (rootReadme && !readmePaths.includes(rootReadme)) {
    readmePaths.push(rootReadme);
  }

  // Companion scope/correspondence docs (e.g. SCOPE.md, REPRODUCIBILITY.md, THEOREMS.md, COVERAGE.md, AUDIT.md)
  // Collect from package/subdir dirs walking upward to root, plus `docs/` under those directories.
  const companionDocDirs = new Set<string>();
  const addWalkDirs = (startDir: string): void => {
    let cur = normalizePosixPath(startDir);
    while (true) {
      companionDocDirs.add(cur);
      companionDocDirs.add(joinPosix(cur, 'docs'));
      if (!cur) break;
      cur = dirnamePosix(cur);
    }
  };
  addWalkDirs(nestedPkgDir ?? subdir);
  if (subdir) addWalkDirs(subdir);

  const companionDocPaths: string[] = [];
  for (const p of allPaths) {
    if (classifyExcludedPath(p)) continue;
    const dir = dirnamePosix(p);
    const base = basenamePosix(p);
    if (!isCompanionDocFilename(base)) continue;
    if (
      companionDocDirs.has(dir) ||
      Array.from(companionDocDirs).some((d) => d.toLowerCase() === dir.toLowerCase())
    ) {
      companionDocPaths.push(p);
    }
  }
  companionDocPaths.sort();

  // LICENSE files: check package/subdir then root (including LICENSE-MIT, LICENSE-APACHE, etc.)
  const findLicenseUpward = (startDir: string): string | undefined => {
    let cur = normalizePosixPath(startDir);
    while (true) {
      const prefix = cur ? `${cur}/` : '';
      const match = allPaths.find((p) => {
        if (!p.startsWith(prefix)) return false;
        const rest = p.slice(prefix.length);
        return !rest.includes('/') && isLicenseFilename(rest);
      });
      if (match) return match;
      if (!cur) break;
      cur = dirnamePosix(cur);
    }
    return undefined;
  };
  const licensePaths: string[] = [];
  const nearLic = findLicenseUpward(nestedPkgDir ?? subdir);
  if (nearLic) licensePaths.push(nearLic);
  const rootLic = findLicenseUpward('');
  if (rootLic && !licensePaths.includes(rootLic)) {
    licensePaths.push(rootLic);
  }

  ownedLeanPaths.sort();
  excludedLeanFiles.sort((a, b) => a.path.localeCompare(b.path));
  inRepoTexPaths.sort();
  comparatorConfigPaths.sort();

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
    companionDocPaths,
    licensePaths,
    inRepoTexPaths,
    comparatorConfigPaths,
    hasBlueprintDir,
    hasChallengeFile,
    hasSolutionFile,
  };
}
