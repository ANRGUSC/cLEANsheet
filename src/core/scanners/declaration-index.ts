// Small source index for navigating static evidence. Lean elaboration is required
// to resolve arbitrary aliases, notation and transitive dependencies.
export interface DeclarationLocation { name: string; path: string; line: number }
export type DeclarationIndex = Map<string, DeclarationLocation | null>;

export function indexDeclarations(lines: string[], path: string, index: DeclarationIndex): void {
  const scopes: Array<{ kind: 'namespace' | 'section'; name: string }> = [];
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
          scopes.push({ kind: 'namespace', name: seg });
        }
      } else {
        scopes.push({ kind: 'section', name: scope[2] ?? '' });
      }
      continue;
    }
    const decl = /^\s*(?:@\[[^\]]*\]\s*)*(?:(?:public|private|protected|noncomputable|partial|unsafe|meta|scoped|local)\s+)*(?:theorem|lemma|def|abbrev|structure|inductive|class|instance)\s+([\p{L}_][\p{L}\p{N}_.']*)/u.exec(line);
    if (!decl) continue;
    const name = decl[1]!;
    const nsParts = scopes.filter((s) => s.kind === 'namespace' && s.name).map((s) => s.name);
    const full = [...nsParts, name].join('.');
    const location = { name: full, path, line: i + 1 };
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
