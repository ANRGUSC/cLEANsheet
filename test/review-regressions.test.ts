import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { gzipSync, strToU8, zipSync } from 'fflate';
import { parse as parseYaml } from 'yaml';
import { buildSnapshotFromLocalDir } from '../v2/cli/snapshot-fs';
import { loadLocalZipSnapshot } from '../src/github/local-zip';
import { extractCompanionTexUpload } from '../src/github/arxiv';
import { readZip, boundedGunzip } from '../src/github/bounded-archive';
import { TOOL_META } from '../src/core';
/** Additional regression tests for the review. Run from test/ with Vitest. All inputs are local. */
import { expect, it } from 'vitest';
import {
  analyzeSnapshot, applyDynamicAttestation, evaluateStaticPreGate, parseDynamicReportV2,
  type RepoSnapshot,
} from '../src/core';
import { fetchGithubRepoSnapshot } from '../src/github/client';
import { MemoryBlobCache } from '../src/github/cache';

const commit = 'a'.repeat(40);
const source: Record<string, string> = {
  'lean-toolchain': 'leanprover/lean4:v4.34.1',
  'lakefile.toml': 'name = "Sample"\ndefaultTargets = ["Proof"]\n[[lean_lib]]\nname = "Proof"\n',
  'Proof.lean': 'theorem claim : True := True.intro\n',
  'LICENSE': 'MIT License',
};
const ci = '.github/workflows/ci.yml';
function snapshot(files: Record<string, string>, subdir?: string): RepoSnapshot {
  return { sourceKind: 'github-public', owner: 'lab', repo: 'sample', commitSha: commit,
    subdir, files, allPaths: Object.keys(files) };
}

it('does not turn a comment in a workflow into a CI build', () => {
  const noBuild = 'name: Docs\non: push\njobs:\n  docs:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo docs\n';
  const before = analyzeSnapshot(snapshot({ ...source, [ci]: noBuild }));
  const after = analyzeSnapshot(snapshot({ ...source, [ci]: noBuild + '# TODO: lake build\n' }));
  expect(after.summary.tier).toBe(before.summary.tier);
});

it('does not label a root-only tree as a complete recursive scan', async () => {
  const files: Record<string, string> = { ...source, 'Proof.lean': source['Proof.lean'] + '#print axioms claim\n' };
  const rootItems = Object.entries(files).map(([path, body]) =>
    ({ path, type: 'blob', sha: '1'.repeat(40), size: body.length }));
  const rootTree = [...rootItems, { path: 'More', type: 'tree', sha: '2'.repeat(40) }];
  const raw = 'https://raw.githubusercontent.com/lab/sample/' + commit + '/';
  const fetchImpl: typeof fetch = async input => {
    const url = String(input);
    if (url.startsWith(raw)) {
      const key = url.slice(raw.length);
      return new Response(key === 'More/Extra.lean' ? 'theorem extra : True := by sorry\n' : files[key]);
    }
    if (url.endsWith('/commits/main')) return Response.json({ sha: commit });
    if (url.includes('/git/trees/' + '2'.repeat(40))) {
      return Response.json({ truncated: false,
        tree: [{ path: 'Extra.lean', type: 'blob', sha: '3'.repeat(40), size: 32 }] });
    }
    if (url.includes('/git/trees/')) return Response.json({ tree: rootTree, truncated: url.includes('recursive=1') });
    return Response.json({ default_branch: 'main', private: false });
  };
  const result = await fetchGithubRepoSnapshot({ repoInput: 'lab/sample', fetchImpl, cache: new MemoryBlobCache() });
  const report = analyzeSnapshot(result);
  expect(report.summary.incompleteScan || result.allPaths.includes('More/Extra.lean')).toBe(true);
});

it('does not promote a sibling package with a result from the same commit', () => {
  const files = Object.fromEntries(Object.entries({ ...source, 'Proof.lean': source['Proof.lean'] +
    '#print axioms claim\n' }).map(([name, body]) => ['A/' + name, body]));
  const input = snapshot(files, 'A');
  const before = analyzeSnapshot(input);
  expect(before.summary.tier).toBe('Gold');
  const att = parseDynamicReportV2({
    schemaVersion: 'cleansheet-dynamic.v2', verifierVersion: '2.2.0',
    target: { owner: 'lab', repo: 'sample', commitSha: commit, subdir: 'B' },
    environment: { runnerEnvironment: 'github-hosted',
      workflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@main' },
    build: { passed: true, status: 'pass' }, axioms: { clean: true, checkedTheorems: 1 },
  }, 'worker-verified-cache');
  const applied = applyDynamicAttestation(before, att);
  const initial = analyzeSnapshot({ ...input, dynamicAttestation: att });
  expect.soft(applied.summary.verificationScope).toBe('static');
  expect(initial.summary.verificationScope).toBe('static');
});

it('keeps pinning criteria consistent between static grading and the public pre-gate', () => {
  const report = analyzeSnapshot(snapshot({ ...source, 'lean-toolchain': 'v4.34.1',
    'Proof.lean': source['Proof.lean'] + '#print axioms claim\n' }));
  const gate = evaluateStaticPreGate(report);
  expect(report.summary.tier !== 'Gold' || gate.eligible).toBe(true);
});

it('counts a theorem with a same-line simp attribute', () => {
  const report = analyzeSnapshot(snapshot({ ...source, 'Proof.lean': [
    'theorem one : True := True.intro',
    'def bump (x : Nat) := x + 1',
    '@[simp] theorem two (x : Nat) : bump x = x + 1 := rfl',
    '#print axioms two',
  ].join('\n') }));
  expect(report.summary.theoremCount).toBe(2);
});

it('holds a monitor citation for review if the requested commit cannot be resolved', async () => {
  const {discoverAndVerifyGithubTarget} = await import('../monitor-worker/src/github/discover');
  const mock: typeof fetch = async input => {
    const url = String(input);
    if (url.endsWith('/commits/' + commit)) return new Response(null, { status: 404 });
    if (url.endsWith('/commits/main')) return Response.json({sha:'b'.repeat(40)});
    if (url.includes('/git/trees/')) return Response.json({
      tree: Object.keys(source).map(path => ({path, type:'blob', size:24})),
    });
    if (url.endsWith('/repos/lab/sample')) return Response.json({
      default_branch:'main', name:'sample', owner:{login:'lab'}, description:'arXiv:2611.12345',
      private:false, fork:false,
    });
    throw new Error('Unexpected mock URL: ' + url);
  };
  const outcome = await discoverAndVerifyGithubTarget({
    arxivId:'2611.12345', version:1, title:'A selected test claim', abstract:'A Lean test.',
    authors:['Reviewer'], v1SubmittedAt:'2026-11-01T00:00:00Z', latestUpdatedAt:'2026-11-01T00:00:00Z',
    primaryCategory:'math.OC', allCategories:['math.OC'], matchedTargetCategories:['math.OC'], comments:null,
  }, {owner:'lab',repo:'sample',rawUrl:'https://github.com/lab/sample/tree/' + commit, requestedRef:commit,
    subdir:''}, {}, {fetchImpl:mock});
  expect(outcome.ok && outcome.commitSha !== commit).toBe(false);
});

it('distinguishes an accepted email with a subsequent database error from a failed delivery', async () => {
  const {evaluateAndSendGoldAutoOutreach} = await import('../monitor-worker/src/email/outreach');
  const entry = {
    id: 'a'.repeat(64), repo_owner: 'lab', repo_name:'sample', arxiv_id:'2611.12345',
    static_tier:'Gold', dynamic_status:'verified_gold', checked_theorems:1, title:'Demo',
    permalink_url:'https://example.org/report',
  } as import('../monitor-worker/src/types').FeedEntryRow;
  const state = {accepted:0,failOnce:true};
  const outcome = await evaluateAndSendGoldAutoOutreach(entry, {
    draft_outreach_kind:'celebrate_verified_gold', draft_email_subject:'Demo', draft_email_body:'Demo',
    attribution_score:0.9,operator_status:'pending',
  }, {
    AUTO_OUTREACH_GOLD_ENABLED:'true', UNSUBSCRIBE_SECRET:'test-only',
    EMAIL:{async send(){state.accepted++; return {messageId:'accepted'};}},
    MONITOR_DB:{prepare(query) {
      return {
        bind(){ return this; }, async first(){return null;}, async all(){return {results:[]};},
        async run(){
          if (state.accepted && state.failOnce && query.includes('UPDATE operator_triage')) {
            state.failOnce=false;
            throw new Error('test write interruption');
          }
          return {success:true,meta:{changes:1}};
        },
      };
    }},
  }, {fetchImpl:async () => new Response('\\documentclass{article}\\author{Demo}\\email{alice@tex.edu}\\begin{document}\\maketitle\\end{document}')});
  expect(state.accepted).toBe(1);
  expect(outcome.status).toBe('record_error');
  expect(outcome.sent).toBe(true);
});

it('keeps the verifier, rubric, CI and documentation in sync', () => {
  const runner = readFileSync('v2/sandbox/run_cleanroom.py', 'utf8');
  expect(runner).toContain(`VERIFIER_VERSION = "${TOOL_META.verifierVersion}"`);
  expect(runner).toContain(`RUBRIC_VERSION = "${TOOL_META.rubricVersion}"`);
  expect(readFileSync('README.md', 'utf8')).toContain('verifier ' + String.fromCharCode(96) + 'v' + TOOL_META.verifierVersion);
  for (const workflow of ['ci', 'deploy-pages', 'offline-verifier', 'verify']) {
    expect(parseYaml(readFileSync(`.github/workflows/${workflow}.yml`, 'utf8')).jobs).toBeDefined();
  }
});

it('bounds archive output while skipping unrelated compressed data', () => {
  const payload = new Uint8Array(1024 * 1024);
  const zip = zipSync({ 'big.bin': payload, 'main.tex': strToU8('abc'), 'other.tex': strToU8('xyz') });
  expect(readZip(zip, name => name.endsWith('.tex'), 3, 6)['main.tex']).toHaveLength(3);
  expect(() => readZip(zip, name => name.endsWith('.tex'), 3, 5)).toThrow(/limit/);
  expect(() => readZip(zip, () => true, 42)).toThrow(/limit/);
  expect(() => extractCompanionTexUpload(zipSync({ 'x.tex': new Uint8Array((2 << 20) + 1) }), 'paper.zip')).toThrow(/limit/);
  expect(boundedGunzip(gzipSync(payload))).toHaveLength(payload.length);
});

it('applies the same scope, theorem index, exclusions and score to HTML client, Worker tree, ZIP and CLI inputs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cleansheet-parity-'));
  try {
    const files: Record<string, string> = { [ci]: 'on: push\njobs:\n  docs:\n    steps:\n      - run: echo docs\n# TODO lake build\n',
      'Other/Extra.lean': 'theorem excluded : True := by sorry\n', LICENSE: 'MIT License' };
    for (const [path, content] of Object.entries(source)) files['Pkg/' + path] = content;
    files['Pkg/Proof.lean'] = 'namespace Pkg\n@[simp] theorem result : True := True.intro\nend Pkg\n';
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    const zip = zipSync(Object.fromEntries(Object.entries(files).map(([key, text]) => [key, strToU8(text)])));
    const tree = Object.keys(files).map(path => ({ path, type: 'blob', sha: commit, size: files[path]!.length }));
    const remote = (worker: boolean, truncated = false) => fetchGithubRepoSnapshot({
      repoInput: 'lab/sample', subdir: 'Pkg', ref: commit, workerUrl: 'https://worker.test',
      cache: new MemoryBlobCache(),
      fetchImpl: async input => {
        const url = String(input);
        if (url.includes('/gh-tree/')) return Response.json({ entries: tree, truncated, commitSha: commit, defaultBranch: 'main' });
        if (url.includes('raw.githubusercontent.com')) return new Response(files[url.split(commit + '/')[1]!]!);
        if (worker) return new Response('', { status: 403, headers: { 'x-ratelimit-remaining': '0' } });
        if (url.includes('/git/trees/')) return Response.json({ tree, truncated: false });
        if (url.includes('/commits/')) return Response.json({ sha: commit });
        return Response.json({ default_branch: 'main', private: false });
      },
    });
    const variants = [buildSnapshotFromLocalDir({ repoDir: dir, subdir: 'Pkg', commitSha: commit }),
      loadLocalZipSnapshot(zip, 'sample.zip', { subdir: 'Pkg' }), await remote(false), await remote(true)];
    for (const variant of variants) {
      const summary = analyzeSnapshot(variant).summary;
      expect(summary).toMatchObject({ tier: 'Silver', scannedLeanFiles: 1, skippedFiles: [],
        theoremCount: 1, theoremLocations: [{ name: 'Pkg.result', path: 'Pkg/Proof.lean' }] });
    }
    expect(analyzeSnapshot(await remote(true, true)).summary.incompleteScan).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('requires CI build commands to run in the selected package', () => {
  const grade = (cwd: string, run: string) => analyzeSnapshot(snapshot({
    ...Object.fromEntries(Object.entries(source).map(([key, value]) => ['Pkg/' + key, value])),
    [ci]: `on: push\njobs:\n  build:\n    defaults:\n      run:\n        working-directory: ${cwd}\n    steps:\n      - run: ${run}\n`,
  }, 'Pkg')).summary.tier;
  expect(grade('Pkg', 'lake build')).toBe('Gold');
  expect(grade('pkg', 'lake build')).toBe('Silver');
  expect(grade('Pkg', 'echo lake build')).toBe('Silver');
});

it('keeps private trees, paths and source out of the shared cache and permalink', async () => {
  const touched: string[] = [];
  const result = await fetchGithubRepoSnapshot({
    repoInput: 'lab/secret', ref: commit, pat: 'test-only',
    cache: { async get(k) { touched.push(k); return undefined; }, async set(k) { touched.push(k); }, async clear() {} },
    fetchImpl: async input => {
      const url = String(input);
      if (url.includes('/graphql')) return Response.json({ data: { repository: { f0: { text: source['Proof.lean'] } } } });
      if (url.includes('/git/trees/')) return Response.json({ tree: [{ path: 'Proof.lean', type: 'blob', sha: commit, size: 12 }] });
      if (url.includes('/commits/')) return Response.json({ sha: commit });
      return Response.json({ default_branch: 'main', private: true });
    },
  });
  expect(result.files['Proof.lean']).toBe(source['Proof.lean']);
  expect(touched).toEqual([]);
  expect(analyzeSnapshot(result).target.permalink).toBeUndefined();
});
