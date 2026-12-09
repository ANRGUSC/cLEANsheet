import { parse as parseToml } from 'smol-toml';
import { stripLeanComments } from '../lexer/lean';
import { dirnamePosix, isNonLibraryLeanPath } from '../scope';
import type { AxiomAuditTargetSummary, PackagingSignals, RepoSnapshot, ScopedWorkspace } from '../types';
import type { DeclarationIndex, DeclarationLocation } from './declaration-index';

const MODULE_NAME = /^[\p{L}_][\p{L}\p{N}_']*(?:\.[\p{L}_][\p{L}\p{N}_']*)*$/u;

export interface AxiomAuditTemplateResult {
  content: string;
  targets?: AxiomAuditTargetSummary;
}

/** Source roots are relative to the Lake package. Leave computed Lean configurations for manual review. */
function sourceRoots(snapshot: RepoSnapshot, scope: ScopedWorkspace): string[] {
  if (!scope.lakefilePath) return [];
  const config = snapshot.files[scope.lakefilePath];
  if (!config) return [];
  const pkg = dirnamePosix(scope.lakefilePath);
  let dirs: string[][] = [[]];
  if (scope.lakefilePath.endsWith('.toml')) {
    try {
      const lake = parseToml(config);
      const libs = Array.isArray(lake.lean_lib) ? lake.lean_lib : [];
      if (lake.srcDir !== undefined && typeof lake.srcDir !== 'string') return [];
      const pkgSrc = typeof lake.srcDir === 'string' ? lake.srcDir : '.';
      dirs = [];
      for (const lib of libs) {
        if (!lib || typeof lib !== 'object' || Array.isArray(lib)) return [];
        const dir = 'srcDir' in lib ? lib.srcDir : '.';
        if (typeof dir !== 'string') return [];
        dirs.push([pkgSrc, dir]);
      }
      if (!dirs.length) dirs.push([pkgSrc]);
    } catch {
      return [];
    }
  } else if (/\bsrcDir\b/.test(stripLeanComments(config))) return [];
  return [...new Set(dirs.filter(parts => parts.every(p => {
    const norm = p.replace(/\\/g, '/');
    return !norm.startsWith('/') && !/^[A-Za-z]:/.test(norm) && !norm.split('/').includes('..');
  }))
    .map(parts => [pkg, ...parts].flatMap(p => p.replace(/\\/g, '/').split('/')).filter(p => p && p !== '.').join('/')))];
}

function dedupeTargets(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const raw of names) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.replace(/^_root_\./, '');
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(trimmed);
  }
  return unique;
}

export function buildAxiomAuditTemplate(
  snapshot: RepoSnapshot,
  scope: ScopedWorkspace,
  packaging: PackagingSignals,
  declarations: DeclarationIndex,
  mappedTheorems: readonly string[] = [],
): AxiomAuditTemplateResult {
  const roots = sourceRoots(snapshot, scope);
  const imports = new Set<string>();
  const checks = new Set<string>();
  const notes: string[] = [];
  const resolveModule = (decl: DeclarationLocation | null | undefined): string | undefined => {
    if (!decl?.exportedTheorem) return undefined;
    const modules = roots.filter(root => !root || decl.path.startsWith(root + '/'))
      .map(root => decl.path.slice(root ? root.length + 1 : 0, -5).replaceAll('/', '.'));
    if (modules.length !== 1 || !MODULE_NAME.test(modules[0]!) || modules[0] === 'Audit') return undefined;
    return modules[0]!;
  };
  const add = (decl: DeclarationLocation | null | undefined): string | undefined => {
    const mod = resolveModule(decl);
    if (!mod || !decl) return undefined;
    imports.add(mod);
    checks.add(decl.name);
    return decl.name;
  };

  const explicitRequested = dedupeTargets(snapshot.requestedTheorems ?? []);
  const mappedRequested = explicitRequested.length ? [] : dedupeTargets(mappedTheorems);
  const requested = explicitRequested.length ? explicitRequested : mappedRequested;
  let targets: AxiomAuditTargetSummary | undefined;

  if (requested.length) {
    const resolved: string[] = [];
    const resolvedSet = new Set<string>();
    const unresolved: string[] = [];
    notes.push(
      explicitRequested.length
        ? '-- Reviewer-selected theorems.'
        : '-- Targets from the documented paper-to-Lean correspondence.',
    );
    for (const name of requested) {
      const canonical = add(declarations.get(name.replace(/^_root_\./, '')));
      if (canonical) {
        if (!resolvedSet.has(canonical)) {
          resolvedSet.add(canonical);
          resolved.push(canonical);
        }
      } else {
        unresolved.push(name);
        notes.push('-- Could not resolve a unique exported theorem and source module for ' + JSON.stringify(name) + '.');
      }
    }
    if (explicitRequested.length) {
      targets = { resolved, unresolved };
    }
  } else if (roots.length) {
    let eligibleCount = 0;
    const seenEligible = new Set<string>();
    for (const [name, decl] of declarations) {
      if (!decl || name !== decl.name || /Challenge\.lean$/i.test(decl.path)) continue;
      if (isNonLibraryLeanPath(decl.path, packaging.packageDir ?? '', packaging.declaredLibRoots)) continue;
      const mod = resolveModule(decl);
      if (!mod || seenEligible.has(decl.name)) continue;
      seenEligible.add(decl.name);
      eligibleCount++;
      if (checks.size < 5) {
        imports.add(mod);
        checks.add(decl.name);
      }
    }
    if (eligibleCount > 0) {
      notes.push(
        `-- Sample theorems (${checks.size} of ${eligibleCount} eligible). Select the results you want to audit with the CLI option --theorem.`,
      );
    }
  }
  if (!checks.size) notes.push('-- Supply the defining import and a fully qualified theorem name before running this audit.');
  const content = [...Array.from(imports).sort().map(m => 'import ' + m), '', ...notes,
    ...Array.from(checks, name => '#print axioms ' + name)].join('\n').trim();
  return { content, targets };
}
