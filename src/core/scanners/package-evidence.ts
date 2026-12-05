import { parse as parseToml } from 'smol-toml';
import { parseDocument } from 'yaml';
import { stripLeanComments } from '../lexer/lean';
import { dirnamePosix } from '../scope';
import type { RepoSnapshot, ScopedWorkspace } from '../types';

export interface ReviewedCheckerPin {
  packageName: string;
  upstream: string;
  revision: string;
  allowedInputRevs: readonly string[];
  command: string;
  exeName: string;
  modulePrefix: string;
  exports: ReadonlyArray<readonly [module: string, name: string]>;
}

// Reviewed shared-checker pins. Only exact pinned revisions earn shared-checker
// credit; unreviewed revisions of a known upstream checker are surfaced as an
// informational note so reviewers see why credit was withheld.
export const REVIEWED_CHECKERS: readonly ReviewedCheckerPin[] = [
  {
    packageName: 'PaperLib',
    upstream: 'https://github.com/google-deepmind/formal-papers',
    revision: '73c76b4ba5589d4214cc55baeacc7d3984d29c86',
    allowedInputRevs: ['v4.36.0'],
    // The reviewed executable defaults to PaperLib. The downstream invocation below
    // enumerates Papers modules and permits tagged PaperLib megatheorems.
    command: 'lake exe axioms --root Papers',
    exeName: 'axioms',
    modulePrefix: 'Papers.',
    exports: [
      ['PaperLib.NumberTheory.ExponentialEquation.Catalan', 'Nat.mihailescu_catalan'],
      ['PaperLib.GroupTheory.Coset.ConjugateCoset', 'Subgroup.isSolvable_of_forall_mem_isConj_mul'],
      ['PaperLib.Combinatorics.InfiniteMatching.AharoniKonig', 'SimpleGraph.IsBipartite.exists_isMatching_isVertexCover'],
      ['PaperLib.Combinatorics.SymmetricFunction.BoxPartition.SymmetricPlanePartition', 'PaperLib.MultidimYoungDiagram.koutschanKauersZeilberger_qTSPP'],
    ],
  },
];

export const checkerCommand = REVIEWED_CHECKERS[0]!.command;
const standard = new Set(['propext', 'Classical.choice', 'Quot.sound']);

const NON_PROOF_LINE_RE =
  /^\s*(?:(?:public|private|scoped|local)\s+)*(?:import|open|namespace|section|end|export|attribute|variable|universe|set_option)\b|^\s*#(?:check|print|eval|reduce|guard_msgs|synth|where)\b/;

export interface PackageSourceReference {
  name: string;
  path: string;
  line: number;
  matchKind: 'qualified' | 'short-name';
}

export interface PackageEvidence {
  path: string;
  authoringMethod?: string;
  reportedAxioms?: string[];
  reportedSorryCount?: number;
  extraAxioms: string[];
  scopedChecker: boolean;
  checkerCommand?: string;
  unreviewedChecker?: {
    packageName: string;
    revision: string;
    manifestPath: string;
  };
  sourceReferences: PackageSourceReference[];
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesUpstreamUrl(value: unknown, upstream: string): boolean {
  return value === upstream || value === upstream + '.git';
}

function matchesGlob(module: string, glob: unknown): boolean {
  if (typeof glob !== 'string') return false;
  if (glob.endsWith('.+') || glob.endsWith('.*')) {
    const root = glob.slice(0, -2);
    return module.startsWith(root + '.') || (glob.endsWith('.*') && module === root);
  }
  return glob === module;
}

function findExportReference(
  source: string,
  module: string,
  name: string,
): { line: number; matchKind: 'qualified' | 'short-name' } | undefined {
  const shortName = name.split('.').at(-1)!;
  if (!source.includes(module) || !source.includes(shortName)) return undefined;
  const lines = stripLeanComments(source).split(/\r?\n/);
  if (!lines.some(l => /^\s*(?:(?:public|private)\s+)?import\s+(\S+)\s*$/.exec(l)?.[1] === module)) {
    return undefined;
  }

  const escFull = escapeRegExp(name);
  const escShort = escapeRegExp(shortName);
  const localDeclRe = new RegExp(
    '^\\s*(?:@\\[[^\\]]*\\]\\s*)*(?:(?:public|private|protected|noncomputable|partial|unsafe|meta|scoped|local)\\s+)*(?:theorem|lemma|def|abbrev|axiom|structure|inductive|class|instance)\\s+(?:[\\p{L}_][\\p{L}\\p{N}_\']*\\.)*' +
      escShort +
      '(?![\\p{L}\\p{N}_\'])',
    'u',
  );
  const hasLocalDeclWithShortName = lines.some(l => localDeclRe.test(l));

  // Qualified reference to the reviewed megatheorem in a proof/term line.
  const qualifiedRe = new RegExp('(?<![\\p{L}\\p{N}_\'.])' + escFull + '(?![\\p{L}\\p{N}_\'])', 'u');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (NON_PROOF_LINE_RE.test(l) || localDeclRe.test(l)) continue;
    if (qualifiedRe.test(l)) {
      return { line: i + 1, matchKind: 'qualified' };
    }
  }

  // Bounded short-name / dot-notation safeguard when the defining module is directly
  // imported and the file does not declare an unrelated local symbol of the same name.
  if (hasLocalDeclWithShortName) return undefined;
  const shortCallRe = new RegExp('(?<![\\p{L}\\p{N}_\'])' + escShort + '(?![\\p{L}\\p{N}_\'])', 'u');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (NON_PROOF_LINE_RE.test(l) || localDeclRe.test(l)) continue;
    if (shortCallRe.test(l)) {
      return { line: i + 1, matchKind: 'short-name' };
    }
  }
  return undefined;
}

export function scanPackageEvidence(snapshot: RepoSnapshot, scope: ScopedWorkspace, theorems: number): PackageEvidence | undefined {
  if (!scope.lakefilePath || scope.inheritedRootBuildConfig) return;
  const dir = dirnamePosix(scope.lakefilePath);
  const prefix = dir ? dir + '/' : '';
  if (!scope.ownedLeanPaths.length || scope.ownedLeanPaths.some(p => !p.startsWith(prefix))) return;
  const path = prefix + 'formalization.yaml';
  const result: PackageEvidence = { path, extraAxioms: [], scopedChecker: false, sourceReferences: [] };
  const raw = snapshot.files[path];
  if (raw && raw.length <= 512_000) {
    try {
      const doc = parseDocument(raw);
      if (!doc.errors.length && !doc.warnings.length) {
        const data = record(doc.toJS({ maxAliasCount: 0 }));
        const { axioms, sorry_count: sorryCount } = record(data.status);
        if (typeof sorryCount === 'number' && Number.isInteger(sorryCount) && sorryCount > 0) {
          result.reportedSorryCount = sorryCount;
        }
        if (Array.isArray(axioms) && axioms.every(a => typeof a === 'string' && a.trim() === a && a.length > 0)) {
          result.reportedAxioms = [...new Set<string>(axioms)];
          result.extraAxioms = result.reportedAxioms.filter(a => !standard.has(a));
        }
        result.authoringMethod = list(record(data.automation).methods).map(m => record(m).method)
          .find((m): m is string => typeof m === 'string' && ['autonomous', 'ai-assisted', 'manual'].includes(m));
      }
    } catch { /* Unreadable metadata supplies no author evidence. */ }
  }
  if (scope.lakefilePath !== prefix + 'lakefile.toml' || scope.lakeManifestPath !== prefix + 'lake-manifest.json') return result;
  try {
    const lockText = snapshot.files[scope.lakeManifestPath];
    if (!lockText) return result;
    const knownPackageNames = new Set(REVIEWED_CHECKERS.map(c => c.packageName));
    if (![...knownPackageNames].some(name => lockText.includes(name))) return result;

    const lock = record(JSON.parse(lockText));
    const lake = parseToml(snapshot.files[scope.lakefilePath] ?? '');
    const lockPackages = list(lock.packages).map(record);
    const lakeRequires = list(lake.require).map(record);

    let matchedPin: ReviewedCheckerPin | undefined;
    let unreviewedCandidate: PackageEvidence['unreviewedChecker'];

    for (const pin of REVIEWED_CHECKERS) {
      const dependencies = lockPackages.filter(d => d.name === pin.packageName);
      const requirements = lakeRequires.filter(r => r.name === pin.packageName);
      const dep = dependencies[0];
      const req = requirements[0];
      if (dependencies.length !== 1 || requirements.length !== 1 || !dep || !req) continue;
      if (
        dep.type !== 'git' ||
        !matchesUpstreamUrl(dep.url, pin.upstream) ||
        dep.inherited ||
        dep.subDir ||
        (dep.configFile && dep.configFile !== 'lakefile.toml') ||
        !matchesUpstreamUrl(req.git, pin.upstream) ||
        req.path ||
        req.subDir
      ) {
        continue;
      }
      const allowedRevs = [pin.revision, ...pin.allowedInputRevs];
      const revExact =
        dep.rev === pin.revision &&
        allowedRevs.includes(String(req.rev)) &&
        (req.rev === pin.revision || req.rev === dep.inputRev);
      if (revExact) {
        matchedPin = pin;
        break;
      }
      if (!unreviewedCandidate && typeof dep.rev === 'string' && dep.rev.trim().length > 0) {
        unreviewedCandidate = {
          packageName: pin.packageName,
          revision: dep.rev.trim(),
          manifestPath: scope.lakeManifestPath,
        };
      }
    }

    if (!matchedPin) {
      if (unreviewedCandidate) result.unreviewedChecker = unreviewedCandidate;
      return result;
    }

    for (const file of scope.ownedLeanPaths) {
      const source = snapshot.files[file] ?? '';
      for (const [module, name] of matchedPin.exports) {
        const ref = findExportReference(source, module, name);
        if (ref) {
          result.sourceReferences.push({ name, path: file, line: ref.line, matchKind: ref.matchKind });
        }
      }
    }

    const targets = list(lake.defaultTargets);
    const libs = list(lake.lean_lib).map(record);
    const defaults = libs.filter(l => targets.includes(l.name));
    if (targets.length !== 1 || defaults.length !== 1 || lake.srcDir ||
        snapshot.allPaths.includes(prefix + 'lakefile.lean') ||
        list(lake.lean_exe).some(e => record(e).name === matchedPin.exeName)) return result;
    const lib = defaults[0]!;
    if (lib.srcDir || list(lib.roots).length || !Array.isArray(lib.globs)) return result;
    const globs = lib.globs;
    result.scopedChecker = theorems > 0 && !snapshot.failedFetches?.length && scope.ownedLeanPaths.every(file => {
      const mod = file.slice(prefix.length, -5).replaceAll('/', '.');
      return Boolean(snapshot.files[file]?.trim()) && mod.startsWith(matchedPin.modulePrefix) && globs.some(g => matchesGlob(mod, g));
    });
    if (result.scopedChecker) {
      result.checkerCommand = matchedPin.command;
    }
  } catch { /* Unrecognized Lake configurations cannot establish checker coverage. */ }
  return result;
}
