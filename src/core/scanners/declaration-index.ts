// Small source index for navigating static evidence. Lean elaboration is required
// to resolve arbitrary aliases, notation and transitive dependencies.
export interface DeclarationLocation { name: string; path: string; line: number }
export type DeclarationIndex = Map<string, DeclarationLocation | null>;

export function indexDeclarations(lines: string[], path: string, index: DeclarationIndex): void {
  const scopes: string[] = [];
  for (const [i, line] of lines.entries()) {
    const scope = /^\s*(?:(?:public|private|noncomputable)\s+)?(namespace|section|end)\b(?:\s+([\p{L}_][\p{L}\p{N}_.']*))?/u.exec(line);
    if (scope) {
      if (scope[1] === 'end') scopes.pop();
      else scopes.push(scope[1] === 'namespace' ? scope[2] ?? '' : '');
      continue;
    }
    const decl = /^\s*(?:(?:public|private|protected|noncomputable|meta)\s+)*(?:theorem|lemma|def|abbrev|structure|inductive)\s+([\p{L}_][\p{L}\p{N}_.']*)/u.exec(line);
    if (!decl) continue;
    const name = decl[1]!;
    const full = [...scopes.filter(Boolean), name].join('.');
    const location = { name: full, path, line: i + 1 };
    for (const key of new Set([full, name, name.split('.').at(-1)!])) {
      index.set(key, index.has(key) ? null : location);
    }
  }
}
