import { parse as parseToml } from 'smol-toml';
import { parseDocument } from 'yaml';
import { stripLeanComments } from '../lexer/lean';
import { dirnamePosix } from '../scope';
import type { RepoSnapshot, ScopedWorkspace } from '../types';

// The reviewed executable defaults to PaperLib. The downstream invocation below
// enumerates Papers modules and permits tagged PaperLib megatheorems.
const upstream = 'https://github.com/google-deepmind/formal-papers';
const revision = '73c76b4ba5589d4214cc55baeacc7d3984d29c86';
export const checkerCommand = 'lake exe axioms --root Papers';
const standard = new Set(['propext', 'Classical.choice', 'Quot.sound']);

export interface PackageEvidence {
  path: string;
  authoringMethod?: string;
  reportedAxioms?: string[];
  reportedSorryCount?: number;
  extraAxioms: string[];
  scopedChecker: boolean;
  sourceReferences: Array<{ name: string; path: string; line: number }>;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function upstreamUrl(value: unknown): boolean {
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

// Inspect qualified calls in proof expressions only, with the defining module
// explicitly imported. Short names, dot notation and transitive uses need elaboration.
const reviewedExports = [
  ['PaperLib.NumberTheory.ExponentialEquation.Catalan', 'Nat.mihailescu_catalan'],
  ['PaperLib.GroupTheory.Coset.ConjugateCoset', 'Subgroup.isSolvable_of_forall_mem_isConj_mul'],
  ['PaperLib.Combinatorics.InfiniteMatching.AharoniKonig', 'SimpleGraph.IsBipartite.exists_isMatching_isVertexCover'],
  ['PaperLib.Combinatorics.SymmetricFunction.BoxPartition.SymmetricPlanePartition', 'PaperLib.MultidimYoungDiagram.koutschanKauersZeilberger_qTSPP'],
] as const;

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
    if (!lockText?.includes(revision)) return result;
    const lock = record(JSON.parse(lockText));
    const lake = parseToml(snapshot.files[scope.lakefilePath] ?? '');
    const dependencies = list(lock.packages).map(record).filter(d => d.name === 'PaperLib');
    const dep = dependencies[0];
    const requirements = list(lake.require).map(record).filter(r => r.name === 'PaperLib');
    const req = requirements[0];
    if (dependencies.length !== 1 || requirements.length !== 1 || !dep || !req ||
        dep.type !== 'git' || dep.rev !== revision || !upstreamUrl(dep.url) || dep.inherited ||
        dep.subDir || (dep.configFile && dep.configFile !== 'lakefile.toml') ||
        !upstreamUrl(req.git) || req.path || req.subDir || ![revision, 'v4.36.0'].includes(String(req.rev)) ||
        (req.rev !== revision && req.rev !== dep.inputRev)) return result;

    for (const file of scope.ownedLeanPaths) {
      const source = snapshot.files[file] ?? '';
      for (const [module, name] of reviewedExports) {
        if (!source.includes(module) || !source.includes(name)) continue;
        const lines = stripLeanComments(source).split(/\r?\n/);
        if (!lines.some(l => /^\s*(?:(?:public|private)\s+)?import\s+(\S+)\s*$/.exec(l)?.[1] === module)) continue;
        // A source match can establish an inconsistency worth reviewing, not a kernel result.
        const call = new RegExp('(?:^\\s*(?:exact|apply)|:=)\\s+' + name.replaceAll('.', '\\.') + '(?=\\s|$)');
        const line = lines.findIndex(l => call.test(l));
        if (line >= 0) result.sourceReferences.push({ name, path: file, line: line + 1 });
      }
    }
    const targets = list(lake.defaultTargets);
    const libs = list(lake.lean_lib).map(record);
    const defaults = libs.filter(l => targets.includes(l.name));
    if (targets.length !== 1 || defaults.length !== 1 || lake.srcDir ||
        snapshot.allPaths.includes(prefix + 'lakefile.lean') ||
        list(lake.lean_exe).some(e => record(e).name === 'axioms')) return result;
    const lib = defaults[0]!;
    if (lib.srcDir || list(lib.roots).length || !Array.isArray(lib.globs)) return result;
    const globs = lib.globs;
    result.scopedChecker = theorems > 0 && !snapshot.failedFetches?.length && scope.ownedLeanPaths.every(file => {
      const mod = file.slice(prefix.length, -5).replaceAll('/', '.');
      return Boolean(snapshot.files[file]?.trim()) && mod.startsWith('Papers.') && globs.some(g => matchesGlob(mod, g));
    });
  } catch { /* Unrecognized Lake configurations cannot establish checker coverage. */ }
  return result;
}
