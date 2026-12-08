import { parse as parseToml } from 'smol-toml';
import { stripLeanComments } from '../lexer/lean';
import { dirnamePosix, isNonLibraryLeanPath } from '../scope';
import type { PackagingSignals, RepoSnapshot, ScopedWorkspace } from '../types';
import type { DeclarationIndex, DeclarationLocation } from './declaration-index';

const MODULE_NAME = /^[\p{L}_][\p{L}\p{N}_']*(?:\.[\p{L}_][\p{L}\p{N}_']*)*$/u;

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

export function buildAxiomAuditTemplate(
  snapshot: RepoSnapshot, scope: ScopedWorkspace, packaging: PackagingSignals, declarations: DeclarationIndex, mapped?: string,
): string {
  const roots = sourceRoots(snapshot, scope);
  const imports = new Set<string>();
  const checks = new Set<string>();
  const notes: string[] = [];
  const add = (decl: DeclarationLocation | null | undefined): boolean => {
    if (!decl?.exportedTheorem) return false;
    const modules = roots.filter(root => !root || decl.path.startsWith(root + '/'))
      .map(root => decl.path.slice(root ? root.length + 1 : 0, -5).replaceAll('/', '.'));
    if (modules.length !== 1 || !MODULE_NAME.test(modules[0]!) || modules[0] === 'Audit') return false;
    imports.add(modules[0]!);
    checks.add(decl.name);
    return true;
  };
  const explicitRequested = snapshot.requestedTheorems?.map(n => n.trim()).filter(Boolean) ?? [];
  const requested = explicitRequested.length ? explicitRequested : mapped ? [mapped] : [];
  if (requested.length) {
    notes.push(explicitRequested.length ? '-- Reviewer-selected theorems.' : '-- Target from the documented paper-to-Lean correspondence.');
    for (const name of requested) {
      if (!add(declarations.get(name.replace(/^_root_\./, '')))) {
        notes.push('-- Could not resolve a unique exported theorem and source module for ' + JSON.stringify(name) + '.');
      }
    }
  } else if (roots.length) {
    notes.push('-- Sample theorems. Select the results you want to audit with the CLI option --theorem.');
    for (const [name, decl] of declarations) {
      if (!decl || name !== decl.name || /Challenge\.lean$/i.test(decl.path)) continue;
      if (isNonLibraryLeanPath(decl.path, packaging.packageDir ?? '', packaging.declaredLibRoots)) continue;
      add(decl);
      if (checks.size === 5) break;
    }
  }
  if (!checks.size) notes.push('-- Supply the defining import and a fully qualified theorem name before running this audit.');
  return [...Array.from(imports).sort().map(m => 'import ' + m), '', ...notes,
    ...Array.from(checks, name => '#print axioms ' + name)].join('\n').trim();
}
