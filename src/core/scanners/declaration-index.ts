import { declarationPattern } from '../lexer/lean';
const declaration = declarationPattern('theorem|lemma|def|abbrev|structure|inductive|class|instance', 'u');
// Small source index for navigating static evidence. Lean elaboration is required
// to resolve arbitrary aliases, notation and transitive dependencies.
export interface DeclarationLocation { name: string; path: string; line: number; exportedTheorem: boolean }
export type DeclarationIndex = Map<string, DeclarationLocation | null>;

export function indexDeclarations(lines: string[], path: string, index: DeclarationIndex,
  theorems?: Array<{ name: string; path: string }>): void {
  const scopes: Array<{ kind: 'namespace' | 'section'; name: string; visibility?: string }> = [];
  const firstNonEmpty = lines.find(line => line.trim().length > 0);
  const modular = Boolean(firstNonEmpty && /^\s*module\s*$/.test(firstNonEmpty));
  for (const [i, line] of lines.entries()) {
    const scope = /^\s*(?:(?:public|private|noncomputable)\s+)?(namespace|section|end)\b(?:\s+([\p{L}_][\p{L}\p{N}_.']*))?/u.exec(line);
    if (scope) {
      if (scope[1] === 'end') {
        const endName = scope[2];
        if (!endName) {
          scopes.pop();
        } else {
          const segs = endName.split('.').reverse();
          let popped = 0;
          for (const seg of segs) {
            if (scopes.at(-1)?.name === seg) {
              scopes.pop();
              popped++;
            } else {
              break;
            }
          }
          if (popped === 0) scopes.pop();
        }
      } else if (scope[1] === 'namespace') {
        for (const seg of (scope[2] ?? '').split('.').filter(Boolean)) {
          scopes.push({ kind: 'namespace', name: seg, visibility: /^\s*(public|private)\s+/.exec(line)?.[1] });
        }
      } else {
        scopes.push({ kind: 'section', name: scope[2] ?? '', visibility: /^\s*(public|private)\s+/.exec(line)?.[1] });
      }
      continue;
    }
    const decl = declaration.exec(line);
    if (!decl) continue;
    const name = decl[1]!;
    const nsParts = scopes.filter((s) => s.kind === 'namespace' && s.name).map((s) => s.name);
    const full = name.startsWith('_root_.') ? name.slice(7) : [...nsParts, name].join('.');
    const header = decl[0].slice(0, -name.length).replace(/@\[[^\]]*\]/g, '');
    const visibility = /\b(public|private)\b/.exec(header)?.[1] ??
      scopes.filter(scope => scope.visibility).at(-1)?.visibility;
    const exportedTheorem = /\b(?:theorem|lemma)\s*$/.test(header) &&
      (visibility === 'public' || (!modular && visibility !== 'private'));
    if (theorems && theorems.length < 512 && /\b(?:theorem|lemma)\s*$/.test(header)) {
      theorems.push({ name: full, path });
    }
    const location = { name: full, path, line: i + 1, exportedTheorem };
    const fullParts = full.split('.');
    const keys = new Set<string>([full, name]);
    for (let k = 1; k < fullParts.length; k++) {
      keys.add(fullParts.slice(k).join('.'));
    }
    for (const key of keys) {
      index.set(key, index.has(key) ? null : location);
    }
  }
}
