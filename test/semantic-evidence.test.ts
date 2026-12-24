import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseSemanticEvidence } from '../src/core';
import { parseCliArgs, runCli } from '../v2/cli';
import fixture from './fixtures/semantic-evidence.v1.json';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const parse = (data: unknown) => parseSemanticEvidence(JSON.stringify(data), sha256);
const first = fixture.claims[0]!;
const withClaim = (changes: object) => ({ ...fixture, claims: [{ ...first, ...changes }] });

describe('semantic-evidence.v1', () => {
  it('reads a Proof Rosetta export and checks exact Unicode statement bytes', () => {
    expect(parse(fixture)).toEqual(fixture);
    const statement = '∀ n : ℕ, n ≤ n\r\n';
    const document = withClaim({
      statement, statement_sha256: sha256(statement),
      evidence: [{ kind: 'alignment', status: 'fail' }],
      mutations: { total: 5, detected: 3, invalid: 1 },
      holdouts: { total: 3, passed: 0 },
    });
    expect(parse(document)).toEqual(document);
    expect(() => parse(withClaim({ statement, statement_sha256: sha256(statement.trim()) }))).toThrow(/statement_sha256/);
  });

  it('rejects malformed documents and duplicate IDs', () => {
    expect(() => parseSemanticEvidence('{', sha256)).toThrow(/JSON/);
    expect(() => parse({ ...fixture, schema: 'semantic-evidence.v2' })).toThrow(/schema/);
    expect(() => parse({ ...fixture, trust: 'verified' })).toThrow(/unexpected field/);
    expect(() => parse({ ...fixture, claims: [] })).toThrow(/claims/);
    expect(() => parse({ ...fixture, claims: [first, first] })).toThrow(/duplicate/);
  });

  it.each([
    { source: '  ' }, { declaration: 2 }, { id: null }, { statement: 'changed' },
    { statement_sha256: first.statement_sha256.toUpperCase() }, { evidence: [] },
    { evidence: [{ kind: 'proof', status: 'verified' }] },
    { evidence: [{ kind: 'proof', status: 'pass', verified: true }] },
    { holdouts: { total: 1, passed: 2 } }, { holdouts: { total: 0, passed: -1 } },
    { mutations: { total: 2, detected: 2, invalid: 1 } },
    { mutations: { total: 3, detected: 1.5 } },
    { mutations: { total: 2 ** 53, detected: 1 } },
  ])('rejects invalid claim %j with its location', changes => {
    expect(() => parse(withClaim(changes))).toThrow(/claims\[0\]/);
  });
});

describe('static --semantic-evidence', () => {
  let dir: string;
  let evidence: string;
  let out: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cleansheet-claims-'));
    evidence = path.join(dir, 'claims.json');
    out = path.join(dir, 'audit.json');
    writeFileSync(path.join(dir, 'lakefile.toml'), 'name = "Demo"\n');
    writeFileSync(path.join(dir, 'Demo.lean'), [
      '-- def Absent : Prop := True', 'def Statement : Prop := False',
      'namespace Paper', 'theorem result : True := True.intro', 'end Paper',
      'namespace Another', 'theorem result : True := True.intro', 'end Another',
    ].join('\n'));
    writeFileSync(evidence, JSON.stringify(fixture));
    writeFileSync(out, 'original');
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('returns only name hints and keeps the audit and exit code unchanged', () => {
    const input = JSON.stringify({
      ...fixture,
      claims: ['Statement', 'Absent', 'result', '_root_.Paper.result'].map((declaration, i) =>
        ({ ...first, id: String(i), declaration })),
    });
    writeFileSync(evidence, input);
    const args = ['static', dir, '--out', out];
    const baseline = runCli(args);
    const plain = JSON.parse(readFileSync(out, 'utf8'));
    expect(plain).not.toHaveProperty('semanticEvidence');
    expect(runCli([...args, '--semantic-evidence', evidence])).toBe(baseline);
    const imported = JSON.parse(readFileSync(out, 'utf8'));
    expect(imported.report.summary).toEqual(plain.report.summary);
    expect(imported.report.target).toEqual(plain.report.target);
    expect(imported.preGate).toEqual(plain.preGate);
    expect(imported.semanticEvidence).toEqual({
      trust: 'self-reported', inputSha256: sha256(input), reported: JSON.parse(input),
      checks: {
        suppliedStatementDigests: 'match',
        declarations: [
          { id: '0', status: 'located', path: 'Demo.lean', line: 2 },
          { id: '1', status: 'unresolved' },
          { id: '2', status: 'ambiguous' },
          { id: '3', status: 'located', path: 'Demo.lean', line: 4 },
        ],
      },
    });
  });

  it('rejects invalid inputs before overwriting an existing output', () => {
    expect(() => parseCliArgs(['verify', dir, '--semantic-evidence', evidence])).toThrow(/static/);
    expect(() => parseCliArgs(['static', dir, '--semantic-evidence'])).toThrow(/file/);
    const args = ['static', dir, '--semantic-evidence', evidence, '--out', out];
    expect(runCli([...args, '--max-read-bytes', '128'])).toBe(2);
    writeFileSync(evidence, JSON.stringify(withClaim({ statement: 'tampered' })));
    expect(runCli(args)).toBe(2);
    expect(console.error).toHaveBeenLastCalledWith(expect.stringContaining('statement_sha256'));
    expect(readFileSync(out, 'utf8')).toEqual('original');
  });
});
