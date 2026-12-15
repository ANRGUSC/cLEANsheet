import { parse as parseYaml } from 'yaml';
import { parse as parseToml } from 'smol-toml';
import { buildLineIndex, offsetToLine, stripLeanComments } from '../lexer/lean';
import { dirnamePosix, normalizePosixPath } from '../scope';
import type {
  PackagingSignals,
  RelativeDepHit,
  RepoSnapshot,
  ScopedWorkspace,
  ThirdPartyManifestDep,
} from '../types';

/**
 * Matches official pinned Lean 4 release toolchains (from survey sandbox/run_sandbox_audit.py).
 */
export const TOOLCHAIN_RE = /^leanprover\/lean4:v4\.\d+\.\d+(?:-rc\d+)?$/;
export const TOOLCHAIN_BARE_V4_RE = /^v4\.\d+\.\d+(?:-rc\d+)?$/;
export const TOOLCHAIN_NIGHTLY_RE = /^leanprover\/lean4-nightly:nightly-\d{4}-\d{2}-\d{2}$/;

/**
 * CI keywords ported directly from ANRGUSC/lean-engineering-study/src/profile_artifacts.py
 * plus `lean4checker` and `collectAxioms`.
 */
export const CI_AUDIT_KEYWORDS = [
  'lake build',
  'comparator',
  '--paranoid',
  'leanchecker',
  'lean4checker',
  'nanoda',
  'print axioms',
  'collectAxioms',
  'axle',
  'SafeVerify',
  'leanblueprint',
] as const;

const CI_STRONG_AUDIT_SIGNALS = new Set([
  'comparator',
  '--paranoid',
  'leanchecker',
  'lean4checker',
  'nanoda',
  'print axioms',
  'collectAxioms',
  'SafeVerify',
]);

const LAKE_BUILD_RE = /\blake(?:\s+--?[A-Za-z0-9_-]+)*\s+build\b/i;
const LEAN_ACTION_RE = /\bleanprover\/lean-action\b/i;
const ELAN_CI_RE =
  /\belan(?:-init\.sh|\.lean-lang\.org|\s+toolchain|\s+default)\b|leanprover\/lean4\/releases\/download\//i;
const LEAN_SCRIPT_VERIFY_RE =
  /\blake\s+(?:env\s+lean|check|exe)\b|\bverify[_-]ci\b|\bLEAN_BINARY\b|\breproduce[_a-z0-9-]*\.py\b/i;

type Step = { run?: string; uses?: string; if?: boolean | string; 'working-directory'?: string;
  with?: { 'lake-package-directory'?: string; build?: boolean } };
type Job = Step & { steps?: Step[]; defaults?: { run?: Step } };

function configuredCommands(text: string, packageDir: string): string {
  try {
    const yaml = parseYaml(text, { maxAliasCount: 20 }) as Job & { jobs?: Record<string, Job> };
    const commands: string[] = [];
    for (const job of Object.values(yaml.jobs ?? {})) {
      if (job.if === false || job.if === 'false') continue;
      for (const step of job.steps ?? []) {
        if (step.if === false || step.if === 'false') continue;
        const cwd = step.uses ? step.with?.['lake-package-directory']
          : step['working-directory'] ?? job.defaults?.run?.['working-directory'] ??
            yaml.defaults?.run?.['working-directory'];
        // A real workflow with no working directory runs at repository root.
        if (normalizePosixPath(cwd ?? '') !== packageDir) continue;
        if (step.uses && /^leanprover\/lean-action@/i.test(step.uses) &&
            String(step.with?.build) !== 'false') commands.push(step.uses);
        if (typeof step.run !== 'string') continue;
        for (const line of step.run.split(/\r?\n/)) {
          const executable = line.replace(/(^|\s)#.*$/, '').replace(/"[^"]*"|'[^']*'/g, '');
          for (const cmd of executable.split(/&&|\|\||[;|]/)) {
            const command = cmd.trim().replace(/^(?:(?:\w+=\S+|env|exec|time|command)\s+)+/, '');
            if (/^(?:echo|printf|true|false|cat|:|#|$)(?:\s|$)/.test(command)) continue;
            if (/^lake\b/.test(command) || /^(?:[\w./-]+\/)?(?:lean4?checker|comparator|nanoda|SafeVerify|axle|leanblueprint|elan|curl|wget|python3?|bash|sh|lean|verify_ci)\b/i.test(command)) {
              commands.push(command);
            }
          }
        }
      }
    }
    return commands.join('\n');
  } catch {
    return ''; // Malformed workflows provide no CI evidence.
  }
}

/**
 * Resolves a relative dependency path against `baseDir` inside the repository.
 * Returns `{ escapesRepoRoot, resolvedPath }`.
 */
export function resolveRepoRelativePath(
  baseDir: string,
  depPath: string,
): { escapesRepoRoot: boolean; resolvedPath: string } {
  const normDep = depPath.replace(/\\/g, '/').trim();
  // Absolute host path (e.g. `/Users/...` or `C:/...`) always escapes repo root
  if (normDep.startsWith('/') || /^[A-Za-z]:\//.test(normDep)) {
    return { escapesRepoRoot: true, resolvedPath: normDep };
  }

  const stack = baseDir ? normalizePosixPath(baseDir).split('/').filter(Boolean) : [];
  for (const seg of normDep.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length === 0) {
        return { escapesRepoRoot: true, resolvedPath: normDep };
      }
      stack.pop();
    } else {
      stack.push(seg);
    }
  }
  return { escapesRepoRoot: false, resolvedPath: stack.join('/') };
}

function pathExistsInTree(allPaths: string[], resolvedDir: string): boolean {
  if (!resolvedDir) return true; // repo root always exists
  const prefix = `${resolvedDir}/`;
  return allPaths.some((p) => p === resolvedDir || p.startsWith(prefix));
}

function classifyRelativeDep(
  sourcePath: string,
  depPath: string,
  allPaths: string[],
  line?: number,
): RelativeDepHit {
  const baseDir = dirnamePosix(sourcePath);
  const { escapesRepoRoot, resolvedPath } = resolveRepoRelativePath(baseDir, depPath);
  const missingInTree = escapesRepoRoot ? true : !pathExistsInTree(allPaths, resolvedPath);
  return {
    sourcePath,
    depPath,
    line,
    escapesRepoRoot,
    missingInTree,
  };
}

function parseLakefileToml(
  content: string,
  lakefilePath: string,
  allPaths: string[],
): {
  declaredLibRoots: string[];
  hasDefaultTarget: boolean;
  hasExternalRequires: boolean;
  hasMathlibDep: boolean;
  relDeps: RelativeDepHit[];
} {
  const declaredLibRoots: string[] = [];
  let hasDefaultTarget = false;
  let hasExternalRequires = false;
  let hasMathlibDep = false;
  const relDeps: RelativeDepHit[] = [];

  try {
    const doc = parseToml(content) as Record<string, unknown>;

    const defaultTargets = doc['defaultTargets'];
    if (Array.isArray(defaultTargets) && defaultTargets.some((t) => typeof t === 'string' && t.trim())) {
      hasDefaultTarget = true;
    }

    // Extract [[lean_lib]] declarations
    const libs = doc['lean_lib'];
    if (Array.isArray(libs)) {
      for (const lib of libs) {
        if (lib && typeof lib === 'object') {
          const obj = lib as Record<string, unknown>;
          if (typeof obj['name'] === 'string' && obj['name'].trim()) {
            declaredLibRoots.push(obj['name'].trim());
          }
          if (typeof obj['srcDir'] === 'string' && obj['srcDir'].trim()) {
            declaredLibRoots.push(normalizePosixPath(obj['srcDir'].trim()));
          }
        }
      }
    }

    // Extract [[require]] declarations
    const requires = doc['require'];
    if (Array.isArray(requires)) {
      for (const req of requires) {
        if (!req || typeof req !== 'object') continue;
        const obj = req as Record<string, unknown>;
        const reqName = typeof obj['name'] === 'string' ? obj['name'].trim().toLowerCase() : '';
        const reqGit = typeof obj['git'] === 'string' ? obj['git'].toLowerCase() : '';
        if (reqName === 'mathlib' || reqGit.includes('mathlib')) {
          hasMathlibDep = true;
        }
        if (typeof obj['path'] === 'string' && obj['path'].trim()) {
          const depPath = obj['path'].trim();
          const hit = classifyRelativeDep(lakefilePath, depPath, allPaths);
          relDeps.push(hit);
          if (hit.escapesRepoRoot) {
            hasExternalRequires = true;
          }
        } else {
          // Git or Reservoir dependency
          hasExternalRequires = true;
        }
      }
    }
  } catch {
    // Fallback regex scan if lakefile.toml has syntax errors
    if (/^\s*defaultTargets\s*=\s*\[[^\]]*["']/m.test(content)) {
      hasDefaultTarget = true;
    }
    if (/\[\[require\]\]/.test(content)) {
      hasExternalRequires = true;
    }
    if (/\bmathlib\b/i.test(content)) {
      hasMathlibDep = true;
    }
    const pathRe = /\bpath\s*=\s*"([^"]+)"/g;
    const lineStarts = buildLineIndex(content);
    let m: RegExpExecArray | null;
    while ((m = pathRe.exec(content)) !== null) {
      const depPath = m[1]!;
      relDeps.push(
        classifyRelativeDep(lakefilePath, depPath, allPaths, offsetToLine(lineStarts, m.index)),
      );
    }
  }

  return {
    declaredLibRoots: Array.from(new Set(declaredLibRoots)),
    hasDefaultTarget,
    hasExternalRequires,
    hasMathlibDep,
    relDeps,
  };
}

function parseLakefileLean(
  content: string,
  lakefilePath: string,
  allPaths: string[],
): {
  declaredLibRoots: string[];
  hasDefaultTarget: boolean;
  hasExternalRequires: boolean;
  hasMathlibDep: boolean;
  relDeps: RelativeDepHit[];
} {
  // Keep strings intact so we can inspect `from "..."` paths while stripping comments
  const noComments = stripLeanComments(content, { stripStrings: false });
  const lineStarts = buildLineIndex(noComments);

  const hasDefaultTarget =
    /@\[[^\]]*\bdefault_target\b[^\]]*\]/.test(noComments) ||
    /\bdefaultTargets\s*:=/.test(noComments);

  const declaredLibRoots: string[] = [];
  const libRe = /\blean_lib\s+«?([A-Za-z0-9_.-]+)»?/g;
  let m: RegExpExecArray | null;
  while ((m = libRe.exec(noComments)) !== null) {
    if (m[1]) declaredLibRoots.push(m[1]);
  }

  const relDeps: RelativeDepHit[] = [];
  let hasExternalRequires = false;
  let hasMathlibDep = false;

  // Detect `require <name> from "..."` (local path) vs `require <name> from git "..."`
  const requireLineRe =
    /^\s*require\s+([A-Za-z0-9_«».-]+)(?:\s+from\s+(git\s+)?"([^"]+)")?/gm;
  while ((m = requireLineRe.exec(noComments)) !== null) {
    const reqName = (m[1] ?? '').replace(/[«»]/g, '').toLowerCase();
    const isGit = Boolean(m[2]);
    const quoted = m[3];
    if (reqName === 'mathlib' || (quoted && quoted.toLowerCase().includes('mathlib'))) {
      hasMathlibDep = true;
    }
    if (isGit || !quoted) {
      hasExternalRequires = true;
    } else {
      const hit = classifyRelativeDep(
        lakefilePath,
        quoted,
        allPaths,
        offsetToLine(lineStarts, m.index),
      );
      relDeps.push(hit);
      if (hit.escapesRepoRoot) {
        hasExternalRequires = true;
      }
    }
  }

  // Also catch explicit `path := "../..."` or `from "../..."` even across multi-line requires
  const escapedRelRe = /\b(?:from|path\s*:=)\s*"(\.\.[^"]*)"/g;
  while ((m = escapedRelRe.exec(noComments)) !== null) {
    const depPath = m[1]!;
    const line = offsetToLine(lineStarts, m.index);
    if (!relDeps.some((r) => r.depPath === depPath && r.line === line)) {
      relDeps.push(classifyRelativeDep(lakefilePath, depPath, allPaths, line));
      hasExternalRequires = true;
    }
  }

  return {
    declaredLibRoots: Array.from(new Set(declaredLibRoots)),
    hasDefaultTarget,
    hasExternalRequires,
    hasMathlibDep,
    relDeps,
  };
}

const OFFICIAL_LEAN_GITHUB_ORGS = new Set(['leanprover', 'leanprover-community']);

/**
 * Checks whether a `lake-manifest.json` Git dependency belongs to the official
 * Lean 4 / Mathlib ecosystem (`github.com/leanprover/*` or `github.com/leanprover-community/*`).
 */
export function isOfficialLeanEcosystemGitDep(url?: string, scope?: string): boolean {
  const trimmedUrl = url?.trim() ?? '';
  if (trimmedUrl) {
    const httpsMatch = /^https?:\/\/([^/]+)\/([^/]+)\//i.exec(trimmedUrl);
    if (httpsMatch) {
      const host = httpsMatch[1]!.toLowerCase();
      const org = httpsMatch[2]!.toLowerCase();
      return host === 'github.com' && OFFICIAL_LEAN_GITHUB_ORGS.has(org);
    }
    const sshMatch = /^(?:ssh:\/\/)?git@([^:/]+)[:/]([^/]+)\//i.exec(trimmedUrl);
    if (sshMatch) {
      const host = sshMatch[1]!.toLowerCase();
      const org = sshMatch[2]!.toLowerCase();
      return host === 'github.com' && OFFICIAL_LEAN_GITHUB_ORGS.has(org);
    }
    return false;
  }

  const trimmedScope = scope?.trim().toLowerCase() ?? '';
  if (trimmedScope) {
    return OFFICIAL_LEAN_GITHUB_ORGS.has(trimmedScope);
  }
  return true;
}

/**
 * Extracts Category 3 (Build Reproducibility & Packaging) signals from
 * `lean-toolchain`, `lakefile.*`, `lake-manifest.json`, and CI workflows.
 */
export function scanPackaging(
  snapshot: RepoSnapshot,
  workspace: ScopedWorkspace,
): PackagingSignals {
  const allPaths = snapshot.allPaths.map(normalizePosixPath);

  // 1. lean-toolchain
  const hasLeanToolchain = Boolean(workspace.leanToolchainPath);
  const leanToolchainRaw = workspace.leanToolchainPath
    ? (snapshot.files[workspace.leanToolchainPath] ?? '').trim().split(/\r?\n/)[0]?.trim()
    : undefined;

  const leanToolchainIsNightly = Boolean(
    leanToolchainRaw && TOOLCHAIN_NIGHTLY_RE.test(leanToolchainRaw),
  );
  const leanToolchainValid = Boolean(
    leanToolchainRaw &&
      TOOLCHAIN_RE.test(leanToolchainRaw),
  );

  // 2. lakefile.toml / lakefile.lean
  const hasLakefile = Boolean(workspace.lakefilePath);
  const lakefileKind = workspace.lakefilePath?.endsWith('.toml')
    ? 'toml'
    : workspace.lakefilePath?.endsWith('.lean')
      ? 'lean'
      : undefined;

  const packageDir = workspace.lakefilePath
    ? dirnamePosix(workspace.lakefilePath)
    : workspace.leanToolchainPath
      ? dirnamePosix(workspace.leanToolchainPath)
      : workspace.subdirPrefix.replace(/\/$/, '');

  let declaredLibRoots: string[] = [];
  let hasDefaultTarget = false;
  let hasExternalRequires = false;
  let hasMathlibDep = false;
  const allRelDeps: RelativeDepHit[] = [];

  if (workspace.lakefilePath && snapshot.files[workspace.lakefilePath] !== undefined) {
    const lakeContent = snapshot.files[workspace.lakefilePath]!;
    const parsed =
      lakefileKind === 'toml'
        ? parseLakefileToml(lakeContent, workspace.lakefilePath, allPaths)
        : parseLakefileLean(lakeContent, workspace.lakefilePath, allPaths);
    declaredLibRoots = parsed.declaredLibRoots;
    hasDefaultTarget = parsed.hasDefaultTarget;
    hasExternalRequires = parsed.hasExternalRequires;
    hasMathlibDep = parsed.hasMathlibDep;
    allRelDeps.push(...parsed.relDeps);
  }

  // 3. lake-manifest.json
  const hasLakeManifest = Boolean(workspace.lakeManifestPath);
  let lakeManifestValidJson = false;
  let lakeManifestHasUnpinnedRev = false;
  const thirdPartyManifestDeps: ThirdPartyManifestDep[] = [];

  if (workspace.lakeManifestPath && snapshot.files[workspace.lakeManifestPath] !== undefined) {
    try {
      const manifest = JSON.parse(snapshot.files[workspace.lakeManifestPath]!) as Record<
        string,
        unknown
      >;
      lakeManifestValidJson = true;
      const pkgs = manifest['packages'];
      if (Array.isArray(pkgs)) {
        for (const pkg of pkgs) {
          if (!pkg || typeof pkg !== 'object') continue;
          const obj = pkg as Record<string, unknown>;
          const rawName = typeof obj['name'] === 'string' ? obj['name'].trim() : '';
          const pkgName = rawName.toLowerCase();
          if (pkgName === 'mathlib') {
            hasMathlibDep = true;
          }
          const pkgType = obj['type'];
          if (pkgType === 'path' && typeof obj['dir'] === 'string') {
            allRelDeps.push(
              classifyRelativeDep(workspace.lakeManifestPath, obj['dir'], allPaths),
            );
          } else if (pkgType === 'git') {
            const rev = obj['rev'];
            const revStr = typeof rev === 'string' ? rev.trim() : undefined;
            if (!revStr || !/^[0-9a-f]{40}$/i.test(revStr)) {
              lakeManifestHasUnpinnedRev = true;
            }
            const url = typeof obj['url'] === 'string' ? obj['url'].trim() : '';
            const scope = typeof obj['scope'] === 'string' ? obj['scope'].trim() : undefined;
            const inherited = typeof obj['inherited'] === 'boolean' ? obj['inherited'] : undefined;
            if (!isOfficialLeanEcosystemGitDep(url, scope)) {
              thirdPartyManifestDeps.push({
                name: rawName || url || 'unknown',
                url: url || (scope ? `scope:${scope}` : 'unknown'),
                rev: revStr,
                scope: scope || undefined,
                inherited,
              });
            }
          }
        }
      }
    } catch {
      lakeManifestValidJson = false;
    }
  }
  thirdPartyManifestDeps.sort((a, b) => a.name.localeCompare(b.name));

  // Locked-in decision: waive missing lake-manifest.json for zero-dependency Lean 4 Core repos
  const lakeManifestWaivedZeroDep =
    !hasLakeManifest && hasLakefile && !hasExternalRequires;

  const escapingOrMissingRelativeDeps = allRelDeps.filter(
    (d) => d.escapesRepoRoot || d.missingInTree,
  );
  const internalRelativeDeps = allRelDeps.filter(
    (d) => !d.escapesRepoRoot && !d.missingInTree,
  );

  // 4. CI workflow scanning
  const ciSignalSet = new Set<string>();
  let hasElanVerifiedCi = false;
  for (const wfPath of workspace.ciWorkflowPaths) {
    const wfRaw = configuredCommands(snapshot.files[wfPath] ?? '', dirnamePosix(workspace.lakefilePath ?? ''));
    const wfTxt = wfRaw.toLowerCase();
    let wfStrongAudit = false;
    for (const kw of CI_AUDIT_KEYWORDS) {
      if (wfTxt.includes(kw.toLowerCase())) {
        ciSignalSet.add(kw);
        if (CI_STRONG_AUDIT_SIGNALS.has(kw)) {
          wfStrongAudit = true;
        }
      }
    }
    if (LAKE_BUILD_RE.test(wfRaw)) {
      ciSignalSet.add('lake build');
    }
    if (LEAN_ACTION_RE.test(wfRaw)) {
      ciSignalSet.add('leanprover/lean-action');
    }
    if (ELAN_CI_RE.test(wfRaw) && (wfStrongAudit || LEAN_SCRIPT_VERIFY_RE.test(wfRaw))) {
      hasElanVerifiedCi = true;
      ciSignalSet.add('elan-ci-verify');
    }
  }
  const ciSignals = Array.from(ciSignalSet).sort();
  const hasCiBuild =
    ciSignalSet.has('lake build') ||
    ciSignalSet.has('leanprover/lean-action') ||
    hasElanVerifiedCi;
  const hasCiAuditCheck = ciSignals.some((s) => CI_STRONG_AUDIT_SIGNALS.has(s));

  // 5. Comparator JSON specs (`comparator.json` / `Comparator/*.json`)
  const comparatorSpecs: PackagingSignals['comparatorSpecs'] = [];
  for (const cfgPath of workspace.comparatorConfigPaths) {
    const raw = snapshot.files[cfgPath];
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const challengeModule =
        typeof parsed['challenge_module'] === 'string' && parsed['challenge_module'].trim()
          ? parsed['challenge_module'].trim()
          : undefined;
      const solutionModule =
        typeof parsed['solution_module'] === 'string' && parsed['solution_module'].trim()
          ? parsed['solution_module'].trim()
          : undefined;
      const rawThms = parsed['theorem_names'];
      const theoremNames = Array.isArray(rawThms)
        ? rawThms.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
        : [];
      if (challengeModule || solutionModule || theoremNames.length > 0) {
        comparatorSpecs.push({
          path: cfgPath,
          challengeModule,
          solutionModule,
          theoremNames,
        });
      }
    } catch {
      // Ignore malformed JSON
    }
  }

  return {
    hasLeanToolchain,
    leanToolchainRaw,
    leanToolchainValid,
    leanToolchainIsNightly,
    hasLakefile,
    lakefileKind,
    packageDir: packageDir || undefined,
    lakeManifestPath: workspace.lakeManifestPath,
    declaredLibRoots,
    hasDefaultTarget,
    hasExternalRequires,
    hasMathlibDep,
    hasLakeManifest,
    lakeManifestValidJson,
    lakeManifestHasUnpinnedRev,
    lakeManifestWaivedZeroDep,
    thirdPartyManifestDeps,
    escapingOrMissingRelativeDeps,
    internalRelativeDeps,
    ciSignals,
    hasCiBuild,
    hasCiAuditCheck,
    comparatorSpecs,
  };
}
