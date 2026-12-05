import type { CodeMatch } from '../types';

export interface SourceInput extends CodeMatch {
  affectsGrade: boolean;
  message: string;
}

const ambient = /(?<![\w.'])(System\.Platform\.is(?:Linux|Windows|OSX)|Std\.Time\.PlainDate\.now|IO\.getEnv)(?![\w.'])/g;
const identifier = "[A-Za-z_][A-Za-z0-9_']*";
const evalRfl = /^evalTactic\s*\(\s*←\s*`\(tactic\s*\|\s*rfl\s*\)\s*\)$/;
const weekdays = '(monday|tuesday|wednesday|thursday|friday|saturday|sunday)';
const platforms = ['linux', 'windows', 'macos'];
type Block = { start: number; end: number; name: string; kind: string; header: string };

/** Only exact project README declarations constrain the modeled host set. */
export function supportedPlatforms(readme: string): string[] {
  const declarations = [...readme.matchAll(/^Supported platforms:[ \t]*([^\r\n]*)$/gim)];
  if (!declarations.length) return platforms;
  if (declarations.length !== 1) return [];
  const values = declarations[0]![1]!.toLowerCase().split(',').map(s => s.trim());
  return values.every(s => platforms.includes(s)) ? values : [];
}

// A closed Nat equality of small sums is a decidable fragment in which the rfl
// branch can actually close the named goal. An arbitrary evalTactic is insufficient.
function closesByRfl(statement: string): boolean {
  const eq = /:\s*([0-9+\s]+?)\s*=\s*([0-9+\s]+?)\s*:=/.exec(statement);
  if (!eq || statement.length > 400 || !/^\s*(?:(?:private|public|protected|meta)\s+)*(?:theorem|lemma)\s+[\w']+\s*:/.test(statement)) return false;
  const sum = (s: string) => /^\s*\d{1,9}(?:\s*\+\s*\d{1,9})*\s*$/.test(s)
    ? s.split('+').reduce((n, x) => n + Number(x), 0) : NaN;
  return sum(eq[1]!) === sum(eq[2]!);
}

function blocks(lines: string[], literals: string[]): Block[] {
  const out: Block[] = [];
  let current: Block | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!/^\S/.test(line)) continue;
    if (current) current.end = i;
    current = undefined;
    const m = /^(?:(?:private|public|protected|meta)\s+)*(theorem|lemma|def|elab|macro)\s+/.exec(line);
    if (!m) continue;
    const name = /^(?:[\w]+\s+)*(?:elab|macro)\s+"([\w']+)"/.exec(literals[i]!)?.[1]
      ?? new RegExp('^' + identifier).exec(line.slice(m[0].length))?.[0] ?? '<anonymous>';
    current = { start: i, end: lines.length, kind: m[1]!, name, header: line };
    out.push(current);
  }
  return out;
}

type Read = { api: string; key?: string; line: number; expression: string; helper?: string };
function readAt(line: string, raw: string, i: number): Read[] {
  return [...line.matchAll(ambient)].map(m => {
    const key = m[0] === 'IO.getEnv' ? /^IO\.getEnv\s+"([A-Za-z_][\w]*)"/.exec(raw.slice(m.index))?.[1] : undefined;
    return { api: m[0], key, line: i, expression: m[0] };
  });
}

function describeCondition(read: Read, subject: string, condition: string, hosts: string[]): string | undefined {
  const host = { 'System.Platform.isLinux': 'linux', 'System.Platform.isOSX': 'macos',
    'System.Platform.isWindows': 'windows' }[read.api];
  if (host && condition === subject && hosts.includes(host) && hosts.some(x => x !== host)) {
    return `the host platform is ${host} versus ${hosts.find(x => x !== host)}`;
  }
  if (read.api === 'Std.Time.PlainDate.now' && condition.startsWith(subject + '.weekday')) {
    const weekday = new RegExp('^\\.weekday\\s*(?:==|=)\\s*\\.' + weekdays + '$').exec(condition.slice(subject.length))?.[1];
    if (weekday) return `${weekday} versus ${weekday === 'monday' ? 'tuesday' : 'monday'}`;
  }
  if (read.key && condition === subject + '.isSome') return `${read.key} set versus unset`;
  return undefined;
}

export function scanSourceInputs(cleaned: string, original: string[], uncommented: string[],
  path: string, inNonLibraryPath: boolean, hosts: string[]): SourceInput[] {
  const lines = cleaned.split(/\r?\n/);
  const decls = blocks(lines, uncommented);
  const helpers = new Map<string, Read>();
  const uses = new Map<string, string[]>();
  const findings: SourceInput[] = [];
  const tacticCounts = new Map<string, number>();
  for (const d of decls.filter(block => block.kind === 'macro' || block.kind === 'elab')) {
    tacticCounts.set(d.name, (tacticCounts.get(d.name) ?? 0) + 1);
  }
  for (const d of decls) {
    const body = lines.slice(d.start, d.end).join('\n').trim();
    if (d.kind === 'def') {
      const read = readAt(d.header, uncommented[d.start]!, d.start)[0];
      if (read && body.includes(':=') && body.split(':=')[1]?.trim() === read.api &&
          (read.api !== 'IO.getEnv' || read.key)) {
        helpers.set(d.name, { ...read, expression: d.name, helper: d.name });
      }
    } else if (d.kind === 'theorem' || d.kind === 'lemma') {
      const invocation = /:=\s*by\s+([\w']+)$/.exec(body)?.[1];
      if (invocation && closesByRfl(body)) {
        const list = uses.get(invocation) ?? [];
        list.push(d.name);
        uses.set(invocation, list);
      }
    }
  }
  for (const d of decls.filter(b => b.kind === 'elab' || b.kind === 'macro')) {
    const body = lines.slice(d.start, d.end).map(s => s.trim());
    body[0] = body[0]!.split('=>').slice(1).join('=>').replace(/^\s*do\b/, '').trim();
    const commands = body.filter(Boolean);
    const bounded = commands.length <= 32;
    const headerIsTactic = /^(?:(?:public|private)\s+)?elab\s+"[\w']+"\s*:\s*tactic\s*=>/.test(uncommented[d.start]!) &&
      tacticCounts.get(d.name) === 1 && !tacticCounts.has('rfl');
    for (let i = d.start; i < d.end; i++) {
      const line = lines[i]!;
      const reads = readAt(line, uncommented[i]!, i);
      for (const token of new Set(line.match(/[A-Za-z_][\w']*/g) ?? [])) {
        const helper = helpers.get(token);
        if (helper) reads.push(helper);
      }
      for (const read of reads) {
        let subject = read.expression;
        let cursor = 0;
        // Recognize only straight-line, whole-value bindings before the gate.
        for (const cmd of commands.slice(0, 32)) {
          const binding = /^let\s+([\w']+)\s*(?:←|:=)\s*(.+)$/.exec(cmd);
          if (!binding || binding[2]!.trim() !== subject) break;
          subject = binding[1]!;
          cursor++;
        }
        const [branch, yes, otherwise, no] = commands.slice(cursor, cursor + 4);
        const condition = /^if\s+(.+)\s+then$/.exec(branch ?? '')?.[1];
        const cases = condition && describeCondition(read, subject, condition, hosts);
        const throws = (s: string) => /^throwError$/.test(s);
        const forward = evalRfl.test(yes ?? '') && throws(no ?? '');
        const reverse = throws(yes ?? '') && evalRfl.test(no ?? '');
        const targets = uses.get(d.name) ?? [];
        const gated = bounded && headerIsTactic && cases && otherwise === 'else' && commands.length === cursor + 4 &&
          (forward || reverse) && targets.length > 0;
        const logged = commands.length === cursor + 2 && /^log(?:Info|Warning)\b/.test(branch ?? '') && evalRfl.test(yes ?? '');
        const source = read.api + (read.key ? `("${read.key}")` : '') + (read.helper ? ` via ${read.helper}` : '');
        const message = gated
          ? `${source} in ${d.name} controls proof construction for ${targets.join(', ')}. Condition ${condition} distinguishes ${cases}. ${forward ? 'True' : 'False'} closes the equality by rfl. The other branch raises an uncaught throwError.`
          : `${source} is read by ${d.name}. ${logged ? 'The read is followed by a diagnostic and unconditional rfl.' : 'An effect on proof success within declared support is unresolved.'}`;
        findings.push({ path, line: read.line + 1, snippet: original[read.line]!.trim(), inNonLibraryPath,
          affectsGrade: Boolean(gated) && !inNonLibraryPath, message });
      }
    }
  }
  return findings;
}
