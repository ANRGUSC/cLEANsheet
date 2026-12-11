import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { setupNetwork } from '@msw/cloudflare';
import { http, HttpResponse, type HttpHandler } from 'msw';
import { vi } from 'vitest';
import { categoryToOaiSet } from '../../monitor-worker/src/arxiv/oai';
import type { MonitorEmailPayload } from '../../monitor-worker/src/types';

export const TEST_ADMIN_TOKEN = 'test-admin-secret-token';
export const EMPTY_OAI_XML = `<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/"><error code="noRecordsMatch">none</error></OAI-PMH>`;

export const network = setupNetwork();

export interface CapturedEmail {
  payload: MonitorEmailPayload;
}

export interface EmailCapture {
  sent: MonitorEmailPayload[];
  restore(): void;
}

/**
 * Resets all Miniflare storage (D1, KV, R2, Workflows) and re-applies all SQL
 * migrations from `monitor-worker/migrations/`.
 */
export async function resetAndMigrateWorkerEnv(): Promise<void> {
  await reset();
  if (!env.MONITOR_DB) {
    throw new Error('MONITOR_DB binding is missing in workerd test environment.');
  }
  await applyD1Migrations(env.MONITOR_DB, env.TEST_MIGRATIONS);
}

/**
 * Spies on the local `EMAIL` (`[[send_email]]`) binding and records every
 * outbound digest payload without touching real SMTP/DNS.
 */
export function captureSentEmails(): EmailCapture {
  if (!env.EMAIL) {
    throw new Error('EMAIL binding is missing in workerd test environment.');
  }
  const sent: MonitorEmailPayload[] = [];
  const spy = vi.spyOn(env.EMAIL, 'send').mockImplementation(async (message: MonitorEmailPayload) => {
    sent.push(message);
    return { messageId: `mock-msg-${sent.length}` };
  });
  return {
    sent,
    restore() {
      spy.mockRestore();
    },
  };
}

export interface OaiRecordInput {
  arxivId: string;
  version?: number;
  title: string;
  authors?: string[];
  categories?: string[];
  comments?: string;
  abstract: string;
  submittedDate?: string;
  updatedDate?: string;
}

export function buildOaiListRecordsXml(records: OaiRecordInput[]): string {
  if (records.length === 0) return EMPTY_OAI_XML;
  const items = records
    .map((r) => {
      const ver = r.version ?? 1;
      const cats = (r.categories ?? ['eess.SY', 'math.OC']).join(' ');
      const authors = (r.authors ?? ['Alice Researcher', 'Bob Engineer']).join(', ');
      const submitted = r.submittedDate ?? 'Mon, 30 Nov 2026 16:00:00 GMT';
      const updated = r.updatedDate ?? submitted;
      const versionTags =
        ver > 1
          ? `<version version="v1"><date>${submitted}</date></version><version version="v${ver}"><date>${updated}</date></version>`
          : `<version version="v1"><date>${submitted}</date></version>`;
      const commentsTag = r.comments ? `<comments>${escapeXml(r.comments)}</comments>` : '';
      return `<record>
      <header><identifier>oai:arXiv.org:${escapeXml(r.arxivId)}</identifier></header>
      <metadata>
        <arXivRaw xmlns="http://arxiv.org/arXivRaw/">
          <id>${escapeXml(r.arxivId)}</id>
          <authors>${escapeXml(authors)}</authors>
          <title>${escapeXml(r.title)}</title>
          <categories>${escapeXml(cats)}</categories>
          ${commentsTag}
          <abstract>${escapeXml(r.abstract)}</abstract>
          ${versionTags}
        </arXivRaw>
      </metadata>
    </record>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <ListRecords>
    ${items}
  </ListRecords>
</OAI-PMH>`;
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface MockRepoFixture {
  owner: string;
  repo: string;
  defaultBranch?: string;
  commitSha: string;
  commitDate?: string;
  description?: string;
  files: Record<string, string>;
  ownerProfile?: {
    name?: string | null;
    email?: string | null;
    company?: string | null;
    blog?: string | null;
  };
  /** Optional commit history entries for `GET /repos/:owner/:repo/commits?sha=...` */
  commits?: Array<{
    sha?: string;
    authorName?: string | null;
    authorEmail?: string | null;
    committerName?: string | null;
    committerEmail?: string | null;
  }>;
  /** Optional ref aliases -> SHA (e.g., branch names or prior commit SHAs). */
  extraCommits?: Record<string, { sha: string; commitDate?: string; files: Record<string, string> }>;
}

export const GOLD_LEAN_FILES: Record<string, string> = {
  'README.md': [
    '# Verified Lyapunov Control Bounds in Lean 4',
    '',
    'Companion formalization for arXiv:2612.10001 by Alice Researcher and Bob Engineer.',
    '',
    '## Scope & Limitations',
    'Discrete-time Lyapunov stability bounds verified with zero sorry.',
    '',
    '## Theorem Correspondence',
    '| Paper Result | Lean Declaration |',
    '| --- | --- |',
    '| Theorem 1 | `Lyapunov.main_stability` |',
    '',
    '## AI Disclosure',
    'Proofs drafted with assistance from Claude and verified in Lean 4.',
  ].join('\n'),
  LICENSE: 'MIT License\n',
  'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
  'lakefile.toml': [
    'name = "lyapunov_control"',
    'defaultTargets = ["Lyapunov"]',
    '[[require]]',
    'name = "mathlib"',
    'git = "https://github.com/leanprover-community/mathlib4.git"',
    '[[lean_lib]]',
    'name = "Lyapunov"',
  ].join('\n'),
  'lake-manifest.json': JSON.stringify({
    version: '1.1.0',
    packages: [
      {
        type: 'git',
        name: 'mathlib',
        url: 'https://github.com/leanprover-community/mathlib4.git',
        rev: 'e'.repeat(40),
      },
    ],
  }),
  'Lyapunov.lean': [
    'import Mathlib',
    'def Stable (n : Nat) : Prop := n + 0 = n',
    'theorem main_stability (n : Nat) : Stable n := by simp [Stable]',
    'example : ∃ n : Nat, Stable n := ⟨0, rfl⟩',
    '#print axioms main_stability',
  ].join('\n'),
  '.github/workflows/ci.yml': 'name: CI\njobs:\n  build:\n    steps:\n      - run: lake build\n',
};

export const BRONZE_LEAN_FILES: Record<string, string> = {
  ...GOLD_LEAN_FILES,
  'Lyapunov.lean': [
    'import Mathlib',
    'def Stable (n : Nat) : Prop := n + 0 = n',
    'theorem main_stability (n : Nat) : Stable n := by sorry',
  ].join('\n'),
};

export function makeVerifiedGoldReportV2(opts: {
  owner: string;
  repo: string;
  commitSha: string;
  subdir?: string;
  checkedTheorems?: number;
  runUrl?: string;
}) {
  return {
    schemaVersion: 'cleansheet-dynamic.v2',
    verifierVersion: '2.1.0',
    verifiedAt: '2026-12-02T03:15:00Z',
    target: {
      owner: opts.owner,
      repo: opts.repo,
      commitSha: opts.commitSha,
      subdir: opts.subdir ?? '',
      leanToolchain: 'leanprover/lean4:v4.14.0',
    },
    build: {
      status: 'pass',
      passed: true,
      durationSec: 42.5,
      defaultTargetPassed: true,
      builtModulesCount: 3,
      offlineMode: true,
    },
    axioms: {
      checkedTheorems: opts.checkedTheorems ?? 42,
      clean: true,
      standardAxiomsUsed: ['propext', 'Classical.choice', 'Quot.sound'],
      unexpectedAxioms: [],
      constructiveTheorems: 10,
      classicalTheorems: (opts.checkedTheorems ?? 42) - 10,
      standardNonClassicalTheorems: 0,
    },
    environment: {
      runnerEnvironment: 'github-hosted',
      workflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@refs/heads/main',
      leanToolchain: 'leanprover/lean4:v4.14.0',
    },
  };
}

export interface MockArxivSourceFixture {
  eprint?: string | Uint8Array;
  html?: string;
  pdf?: Uint8Array;
}

export interface MockExternalWorldOptions {
  /** OAI records returned per set (e.g., `eess:eess.SY`), or array for `eess:eess.SY` only. */
  oaiRecordsBySet?: Record<string, OaiRecordInput[]>;
  /** Optional mocked arXiv `/e-print/:id`, `/html/:id`, and `/pdf/:id.pdf` payloads (defaults to 404 strictly offline). */
  arxivSourcesById?: Record<string, MockArxivSourceFixture>;
  repos?: MockRepoFixture[];
  geminiRole?: {
    label: string;
    confidence?: number;
    rationale?: string;
    status?: number;
  };
  actionsRuns?: Record<string, { status: string; conclusion: string | null; html_url: string }>;
  onDispatch?: (url: string, body: unknown) => void;
  extraHandlers?: HttpHandler[];
}

/**
 * Registers strict offline MSW handlers for arXiv OAI-PMH, GitHub REST + raw blobs,
 * GitHub Actions dispatch/runs, and Gemini role tagging.
 */
export function installMockExternalWorld(opts: MockExternalWorldOptions): {
  dispatches: Array<{ url: string; body: unknown }>;
  oaiRequests: string[];
} {
  const dispatches: Array<{ url: string; body: unknown }> = [];
  const oaiRequests: string[] = [];

  const repoByKey = new Map<string, MockRepoFixture>();
  for (const r of opts.repos ?? []) {
    repoByKey.set(`${r.owner.toLowerCase()}/${r.repo.toLowerCase()}`, r);
  }

  const handlers: HttpHandler[] = [
    ...(opts.extraHandlers ?? []),

    // 1. arXiv OAI-PMH (accepts either raw OAI set like `eess:eess:SY` or category like `eess.SY`)
    http.get('https://oaipmh.arxiv.org/oai', ({ request }) => {
      oaiRequests.push(request.url);
      const u = new URL(request.url);
      const set = u.searchParams.get('set') ?? '';
      let records = opts.oaiRecordsBySet?.[set];
      if (!records && opts.oaiRecordsBySet) {
        for (const [k, v] of Object.entries(opts.oaiRecordsBySet)) {
          if (categoryToOaiSet(k) === set) {
            records = v;
            break;
          }
        }
      }
      return new HttpResponse(buildOaiListRecordsXml(records ?? []), {
        status: 200,
        headers: { 'Content-Type': 'application/xml' },
      });
    }),

    // 1b. arXiv e-print, HTML5, and PDF companion endpoints (strictly offline; 404 unless provided)
    http.get('https://arxiv.org/e-print/:id', ({ params }) => {
      const id = String(params.id);
      const fixture = opts.arxivSourcesById?.[id];
      if (!fixture?.eprint) {
        return new HttpResponse('Not Found', { status: 404 });
      }
      if (typeof fixture.eprint === 'string') {
        return new HttpResponse(fixture.eprint, {
          status: 200,
          headers: { 'Content-Type': 'application/x-tex' },
        });
      }
      return new HttpResponse(fixture.eprint, {
        status: 200,
        headers: { 'Content-Type': 'application/octet-stream' },
      });
    }),

    http.get('https://arxiv.org/html/:id', ({ params }) => {
      const id = String(params.id);
      const fixture = opts.arxivSourcesById?.[id];
      if (!fixture?.html) {
        return new HttpResponse('Not Found', { status: 404 });
      }
      return new HttpResponse(fixture.html, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }),

    http.get('https://arxiv.org/pdf/:file', ({ params }) => {
      const file = String(params.file);
      const id = file.replace(/\.pdf$/i, '');
      const fixture = opts.arxivSourcesById?.[id] ?? opts.arxivSourcesById?.[file];
      if (!fixture?.pdf) {
        return new HttpResponse('Not Found', { status: 404 });
      }
      return new HttpResponse(fixture.pdf, {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      });
    }),

    // 2. GitHub repo metadata
    http.get('https://api.github.com/repos/:owner/:repo', ({ params }) => {
      const key = `${String(params.owner).toLowerCase()}/${String(params.repo).toLowerCase()}`;
      const repo = repoByKey.get(key);
      if (!repo) {
        return HttpResponse.json({ message: 'Not Found' }, { status: 404 });
      }
      return HttpResponse.json({
        owner: { login: repo.owner },
        name: repo.repo,
        default_branch: repo.defaultBranch ?? 'main',
        private: false,
        fork: false,
        archived: false,
        description: repo.description ?? 'Lean 4 formalization',
      });
    }),

    // 3a. GitHub commits list (for commit-author email fallback)
    http.get('https://api.github.com/repos/:owner/:repo/commits', ({ params }) => {
      const key = `${String(params.owner).toLowerCase()}/${String(params.repo).toLowerCase()}`;
      const repo = repoByKey.get(key);
      if (!repo) {
        return HttpResponse.json({ message: 'Not Found' }, { status: 404 });
      }
      const list = (repo.commits ?? []).map((c) => ({
        sha: c.sha ?? repo.commitSha,
        commit: {
          author: {
            name: c.authorName ?? null,
            email: c.authorEmail ?? null,
          },
          committer: {
            name: c.committerName ?? null,
            email: c.committerEmail ?? null,
          },
        },
      }));
      return HttpResponse.json(list);
    }),

    // 3b. GitHub commit resolution
    http.get('https://api.github.com/repos/:owner/:repo/commits/:ref', ({ params }) => {
      const key = `${String(params.owner).toLowerCase()}/${String(params.repo).toLowerCase()}`;
      const repo = repoByKey.get(key);
      if (!repo) {
        return HttpResponse.json({ message: 'Not Found' }, { status: 404 });
      }
      const ref = String(params.ref);
      const extra = repo.extraCommits?.[ref];
      if (extra) {
        return HttpResponse.json({
          sha: extra.sha,
          ...(extra.commitDate ? { commit: { committer: { date: extra.commitDate } } } : {}),
        });
      }
      return HttpResponse.json({
        sha: repo.commitSha,
        ...(repo.commitDate ? { commit: { committer: { date: repo.commitDate } } } : {}),
      });
    }),

    // 4. GitHub recursive git tree
    http.get('https://api.github.com/repos/:owner/:repo/git/trees/:sha', ({ params }) => {
      const key = `${String(params.owner).toLowerCase()}/${String(params.repo).toLowerCase()}`;
      const repo = repoByKey.get(key);
      if (!repo) {
        return HttpResponse.json({ message: 'Not Found' }, { status: 404 });
      }
      const sha = String(params.sha);
      let files = repo.files;
      if (repo.extraCommits) {
        for (const extra of Object.values(repo.extraCommits)) {
          if (extra.sha.toLowerCase() === sha.toLowerCase()) {
            files = extra.files;
            break;
          }
        }
      }
      const tree = Object.entries(files).map(([filePath, content]) => ({
        path: filePath,
        type: 'blob',
        size: content.length,
      }));
      return HttpResponse.json({ sha, truncated: false, tree });
    }),

    // 5. GitHub raw blobs
    http.get('https://raw.githubusercontent.com/:owner/:repo/:sha/*', ({ params, request }) => {
      const key = `${String(params.owner).toLowerCase()}/${String(params.repo).toLowerCase()}`;
      const repo = repoByKey.get(key);
      if (!repo) {
        return new HttpResponse('Not Found', { status: 404 });
      }
      const sha = String(params.sha);
      let files = repo.files;
      if (repo.extraCommits) {
        for (const extra of Object.values(repo.extraCommits)) {
          if (extra.sha.toLowerCase() === sha.toLowerCase()) {
            files = extra.files;
            break;
          }
        }
      }
      const u = new URL(request.url);
      const prefix = `/${String(params.owner)}/${String(params.repo)}/${sha}/`;
      const relPath = decodeURIComponent(u.pathname.slice(prefix.length));
      const content = files[relPath];
      if (content === undefined) {
        return new HttpResponse('Not Found', { status: 404 });
      }
      return new HttpResponse(content, { status: 200 });
    }),

    // 6. GitHub public user profile (contact hint)
    http.get('https://api.github.com/users/:owner', ({ params }) => {
      const owner = String(params.owner);
      const matched = Array.from(repoByKey.values()).find(
        (r) => r.owner.toLowerCase() === owner.toLowerCase(),
      );
      return HttpResponse.json({
        login: owner,
        html_url: `https://github.com/${owner}`,
        name: matched?.ownerProfile?.name ?? 'Alice Researcher',
        email: matched?.ownerProfile?.email ?? null,
        company: matched?.ownerProfile?.company ?? 'Test Lab',
        blog: matched?.ownerProfile?.blog ?? '',
      });
    }),

    // 7. GitHub Actions workflow dispatch (verify.yml)
    http.post('https://api.github.com/repos/:owner/:repo/actions/workflows/verify.yml/dispatches', async ({ request }) => {
      const body = await request.json().catch(() => null);
      dispatches.push({ url: request.url, body });
      opts.onDispatch?.(request.url, body);
      return new HttpResponse(null, { status: 204 });
    }),

    // 8. GitHub Actions run status (reconciliation fallback)
    http.get('https://api.github.com/repos/:owner/:repo/actions/runs/:runId', ({ params }) => {
      const runId = String(params.runId);
      const run = opts.actionsRuns?.[runId];
      if (!run) {
        return HttpResponse.json({ message: 'Not Found' }, { status: 404 });
      }
      return HttpResponse.json(run);
    }),

    // 9. Gemini role tagger
    http.post('https://generativelanguage.googleapis.com/v1beta/models/*', () => {
      const status = opts.geminiRole?.status ?? 200;
      if (status !== 200) {
        return HttpResponse.json({ error: { message: 'Injected Gemini failure' } }, { status });
      }
      const label = opts.geminiRole?.label ?? 'eng_algorithmic_proof';
      const confidence = opts.geminiRole?.confidence ?? 0.94;
      const rationale = opts.geminiRole?.rationale ?? 'Control theory theorem verified in Lean 4.';
      return HttpResponse.json({
        candidates: [
          {
            content: {
              parts: [{ text: JSON.stringify({ role_4way: label, confidence, rationale }) }],
            },
          },
        ],
      });
    }),
  ];

  network.use(...handlers);
  return { dispatches, oaiRequests };
}
