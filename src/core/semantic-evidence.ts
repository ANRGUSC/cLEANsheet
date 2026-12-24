import { stripLeanComments } from './lexer/lean';
import { indexDeclarations, type DeclarationIndex } from './scanners/declaration-index';
import { resolveScopedWorkspace } from './scope';
import type { RepoSnapshot } from './types';

interface ReportedClaim {
  id: string;
  source: string;
  declaration: string;
  statement: string;
  statement_sha256: string;
  evidence: { kind: string; status: 'pass' | 'fail' | 'unknown'; detail?: string }[];
  holdouts?: { total: number; passed: number };
  mutations?: { total: number; detected: number; invalid?: number };
}

export interface SemanticEvidenceV1 {
  schema: 'semantic-evidence.v1';
  producer: string;
  claims: ReportedClaim[];
}

function object(value: unknown, path: string, fields: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${path}: expected an object`);
  }
  if (Object.keys(value).some(key => !fields.includes(key))) {
    throw new Error(`${path}: unexpected field (allowed: ${fields.join(', ')})`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string' || !value.trim() || /[\uD800-\uDFFF]/u.test(value)) {
    throw new Error(`${path}: expected a nonblank Unicode string`);
  }
  return value;
}

function list(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value) || !value.length) throw new Error(`${path}: expected a nonempty array`);
  return value;
}

function count(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${path}: expected a nonnegative safe integer`);
  }
  return value;
}

/** Validate the entire producer document before exposing any claim to the caller. */
export function parseSemanticEvidence(json: string, sha256: (text: string) => string): SemanticEvidenceV1 {
  let input: unknown;
  try {
    input = JSON.parse(json);
  } catch {
    throw new Error('Invalid semantic evidence JSON');
  }
  const root = object(input, 'document', ['schema', 'producer', 'claims']);
  if (root.schema !== 'semantic-evidence.v1') throw new Error('schema: expected semantic-evidence.v1');
  const producer = text(root.producer, 'producer');
  const ids = new Set<string>();
  const claims = list(root.claims, 'claims').map((value, i): ReportedClaim => {
    const path = `claims[${i}]`;
    const row = object(value, path, [
      'id', 'source', 'declaration', 'statement', 'statement_sha256', 'evidence', 'holdouts', 'mutations',
    ]);
    const id = text(row.id, path + '.id');
    if (ids.has(id)) throw new Error(path + '.id: duplicate claim ID');
    ids.add(id);
    const statement = text(row.statement, path + '.statement');
    const digest = text(row.statement_sha256, path + '.statement_sha256');
    if (!/^[0-9a-f]{64}$/.test(digest) || sha256(statement) !== digest) {
      throw new Error(path + '.statement_sha256: expected the lowercase SHA-256 of the supplied statement');
    }
    const claim: ReportedClaim = {
      id,
      source: text(row.source, path + '.source'),
      declaration: text(row.declaration, path + '.declaration'),
      statement,
      statement_sha256: digest,
      evidence: list(row.evidence, path + '.evidence').map((item, j): ReportedClaim['evidence'][number] => {
        const at = `${path}.evidence[${j}]`;
        const entry = object(item, at, ['kind', 'status', 'detail']);
        const kind = text(entry.kind, at + '.kind');
        const status = entry.status;
        if (status !== 'pass' && status !== 'fail' && status !== 'unknown') {
          throw new Error(at + '.status: expected pass, fail or unknown');
        }
        return entry.detail === undefined ? { kind, status } : { kind, status, detail: text(entry.detail, at + '.detail') };
      }),
    };
    if (row.holdouts !== undefined) {
      const h = object(row.holdouts, path + '.holdouts', ['total', 'passed']);
      const total = count(h.total, path + '.holdouts.total');
      const passed = count(h.passed, path + '.holdouts.passed');
      if (passed > total) throw new Error(path + '.holdouts: passed exceeds total');
      claim.holdouts = { total, passed };
    }
    if (row.mutations !== undefined) {
      const m = object(row.mutations, path + '.mutations', ['total', 'detected', 'invalid']);
      const total = count(m.total, path + '.mutations.total');
      const detected = count(m.detected, path + '.mutations.detected');
      const invalid = m.invalid === undefined ? undefined : count(m.invalid, path + '.mutations.invalid');
      if (detected + (invalid ?? 0) > total) throw new Error(path + '.mutations: detected + invalid exceeds total');
      claim.mutations = invalid === undefined ? { total, detected } : { total, detected, invalid };
    }
    return claim;
  });
  return { schema: root.schema, producer, claims };
}

/** Locations are navigation hints only. Don't match suffixes or infer statement equality. */
export function locateClaimDeclarations(snapshot: RepoSnapshot, reported: SemanticEvidenceV1) {
  const index: DeclarationIndex = new Map();
  for (const path of resolveScopedWorkspace(snapshot).ownedLeanPaths) {
    const code = snapshot.files[path];
    if (code) indexDeclarations(stripLeanComments(code).split(/\r?\n/), path, index);
  }
  return reported.claims.map(({ id, declaration }) => {
    const name = declaration.replace(/^_root_\./, '');
    const found = index.get(name);
    if (found === null) return { id, status: 'ambiguous' };
    if (!found || found.name !== name) return { id, status: 'unresolved' };
    return { id, status: 'located', path: found.path, line: found.line };
  });
}
