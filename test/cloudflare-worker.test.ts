import { DispatchPool, type PoolBinding } from '../cloudflare-worker/src/dispatch-pool';

function testPool(): PoolBinding {
  const storage = new Map();
  let tail = Promise.resolve();
  const pool = new DispatchPool({ storage: { transaction(fn) {
    const result = tail.then(() => fn({
      async get(key) { return storage.get(key); },
      async put(key, value) { storage.set(key, value); },
    }));
    tail = result.then(() => undefined);
    return result;
  } } });
  return { idFromName: name => name, get: () => ({
    fetch: (input, init) => pool.fetch(new Request(input, init)),
  }) };
}

import { createVerify, generateKeyPairSync } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { gzipSync, strToU8 } from 'fflate';
import {
  handleWorkerRequest,
  resetGitHubAppTokenCache,
  signGitHubAppJwt,
  type WorkerEnv,
  type WorkerKvStore,
} from '../cloudflare-worker/src/index';

beforeEach(() => {
  resetGitHubAppTokenCache();
});

function makeMemoryKv(): WorkerKvStore {
  const store = new Map<string, string>();
  return {
    async get(key) {
      return store.get(key) ?? null;
    },
    async put(key, value) {
      store.set(key, value);
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

describe('Stateless Cloudflare Worker (/arxiv/:id and /gh-tree)', () => {
  it('enforces strict CORS origin allowlist', async () => {
    const badReq = new Request('https://worker.dev/health', {
      headers: { Origin: 'https://evil.example.com' },
    });
    const badRes = await handleWorkerRequest(badReq, {});
    expect(badRes.status).toBe(403);

    const okReq = new Request('https://worker.dev/health', {
      headers: { Origin: 'https://anrgusc.github.io' },
    });
    const okRes = await handleWorkerRequest(okReq, {});
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('Access-Control-Allow-Origin')).toBe('https://anrgusc.github.io');
  });

  it('fetches e-print raw .tex first (preserving blueprint macros) and falls back to HTML5', async () => {
    const singleTexGz = gzipSync(
      strToU8('\\documentclass{article}\\begin{theorem}\\inputleannode{Opt.main}\\end{theorem}'),
    );

    const req1 = new Request('https://worker.dev/arxiv/2611.18455', {
      headers: { Origin: 'https://anrgusc.github.io' },
    });
    const res1 = await handleWorkerRequest(
      req1,
      {},
      {
        fetchImpl: async (url) => {
          expect(url).toBe('https://arxiv.org/e-print/2611.18455');
          return new Response(singleTexGz, { status: 200 });
        },
      },
    );
    expect(res1.status).toBe(200);
    expect(res1.headers.get('Cache-Control')).toContain('max-age=86400');
    const body1 = (await res1.json()) as { source: string; texFiles: Record<string, string> };
    expect(body1.source).toBe('e-print');
    expect(body1.texFiles['2611.18455.tex']).toContain('\\inputleannode{Opt.main}');

    // HTML5 fallback when e-print returns PDF-only
    const req2 = new Request('https://worker.dev/arxiv/2611.99999');
    const res2 = await handleWorkerRequest(
      req2,
      {},
      {
        fetchImpl: async (url) => {
          if (String(url).includes('/e-print/')) {
            return new Response(strToU8('%PDF-1.7'), { status: 200 });
          }
          return new Response(
            '<div class="ltx_theorem">Theorem 1</div><p>Assisted by Claude.</p>',
            { status: 200 },
          );
        },
      },
    );
    const body2 = (await res2.json()) as { source: string; texFiles: Record<string, string> };
    expect(body2.source).toBe('html5');
    expect(Object.values(body2.texFiles)[0]).toContain('\\begin{theorem}');
    expect(Object.values(body2.texFiles)[0]).toContain('Claude');
  });

  it('serves /gh-tree for public repos with 5-min cache and blocks private repos', async () => {
    const sha = 'c'.repeat(40);
    const mockFetch: typeof fetch = async (url) => {
      const s = String(url);
      if (s.endsWith('/repos/org/priv')) {
        return new Response(JSON.stringify({ default_branch: 'main', private: true }), {
          status: 200,
        });
      }
      if (s.endsWith('/repos/org/pub')) {
        return new Response(
          JSON.stringify({ default_branch: 'main', private: false, license: { spdx_id: 'MIT' } }),
          { status: 200 },
        );
      }
      if (s.endsWith('/commits/main')) {
        return new Response(JSON.stringify({ sha }), { status: 200 });
      }
      if (s.includes('/git/trees/')) {
        return new Response(
          JSON.stringify({ truncated: false, tree: [{ path: 'Main.lean', type: 'blob', sha: '1' }] }),
          { status: 200 },
        );
      }
      return new Response('Not found', { status: 404 });
    };

    const privRes = await handleWorkerRequest(
      new Request('https://worker.dev/gh-tree/org/priv/HEAD'),
      {},
      { fetchImpl: mockFetch },
    );
    expect(privRes.status).toBe(404);

    const pubRes = await handleWorkerRequest(
      new Request('https://worker.dev/gh-tree/org/pub/HEAD'),
      {},
      { fetchImpl: mockFetch },
    );
    expect(pubRes.status).toBe(200);
    expect(pubRes.headers.get('Cache-Control')).toContain('max-age=300');
    const data = (await pubRes.json()) as { commitSha: string; entries: unknown[] };
    expect(data.commitSha).toBe(sha);
    expect(data.entries).toHaveLength(1);
  });
});

describe('v2 Gated Clean-Room Verification Worker (/verify, /verify/status, /verify/record)', () => {
  const SHA = 'a'.repeat(40);
  const SHA_SORRY = 'b'.repeat(40);
  const NOW = new Date('2026-11-29T12:00:00Z');

  function makeMockGithubFetch(opts: {
    userCreatedAt?: string;
    dispatched?: Array<{ url: string; body: string }>;
    includeSorry?: boolean;
  }): typeof fetch {
    return async (url, init) => {
      const s = String(url);
      if (s === 'https://api.github.com/user') {
        return new Response(
          JSON.stringify({
            id: 42,
            login: 'reviewer-alice',
            created_at: opts.userCreatedAt ?? '2024-01-01T00:00:00Z',
          }),
          { status: 200 },
        );
      }
      if (s.endsWith('/repos/example-lab/clean-paper')) {
        return new Response(
          JSON.stringify({ default_branch: 'main', private: false, license: { spdx_id: 'MIT' } }),
          { status: 200 },
        );
      }
      if (s.includes('/git/trees/')) {
        return new Response(
          JSON.stringify({
            truncated: false,
            tree: [
              { path: 'lean-toolchain', type: 'blob', size: 30 },
              { path: 'lakefile.toml', type: 'blob', size: 80 },
              { path: 'Main.lean', type: 'blob', size: 120 },
            ],
          }),
          { status: 200 },
        );
      }
      if (s.startsWith('https://raw.githubusercontent.com/')) {
        if (s.endsWith('/lean-toolchain')) {
          return new Response('leanprover/lean4:v4.14.0\n', { status: 200 });
        }
        if (s.endsWith('/lakefile.toml')) {
          return new Response('name = "clean"\n[[lean_lib]]\nname = "Main"\n', { status: 200 });
        }
        if (s.endsWith('/Main.lean')) {
          return new Response(
            opts.includeSorry
              ? 'theorem bad : True := by sorry\n'
              : 'theorem ok : True := trivial\n#print axioms ok\n',
            { status: 200 },
          );
        }
      }
      if (s.endsWith('/actions/workflows/verify.yml/dispatches') && init?.method === 'POST') {
        opts.dispatched?.push({ url: s, body: String(init.body ?? '') });
        return new Response(null, { status: 204 });
      }
      return new Response('Not found', { status: 404 });
    };
  }

  it('rejects unauthenticated requests and GitHub OAuth accounts < 30 days old', async () => {
    const kv = makeMemoryKv();
    const env: WorkerEnv = {
      DISPATCH_POOL: testPool(),
      GITHUB_DISPATCH_TOKEN: 'ghp_dispatch',
      REVIEWER_PASSCODES: 'NEURIPS-2026',
    };

    const unauthRes = await handleWorkerRequest(
      new Request('https://worker.dev/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ owner: 'example-lab', repo: 'clean-paper', commitSha: SHA }),
      }),
      env,
      { kv, now: () => NOW, fetchImpl: makeMockGithubFetch({}) },
    );
    expect(unauthRes.status).toBe(401);

    // Account created 10 days ago (< 30 days) -> 403 ACCOUNT_TOO_NEW with reviewer-fork fallback
    const newAcctRes = await handleWorkerRequest(
      new Request('https://worker.dev/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer gho_new_account',
        },
        body: JSON.stringify({ owner: 'example-lab', repo: 'clean-paper', commitSha: SHA }),
      }),
      env,
      {
        kv,
        now: () => NOW,
        fetchImpl: makeMockGithubFetch({ userCreatedAt: '2026-11-19T00:00:00Z' }),
      },
    );
    expect(newAcctRes.status).toBe(403);
    const body = (await newAcctRes.json()) as { code: string; fallback: string };
    expect(body.code).toBe('ACCOUNT_TOO_NEW');
    expect(body.fallback).toBe('reviewer-fork');
  });

  it('enforces static pre-gate, dispatches verify.yml, enforces daily quotas, and caches permanently by SHA', async () => {
    const kv = makeMemoryKv();
    const dispatched: Array<{ url: string; body: string }> = [];
    const env: WorkerEnv = {
      DISPATCH_POOL: testPool(),
      GITHUB_DISPATCH_TOKEN: 'ghp_dispatch',
      REVIEWER_PASSCODES: 'ICML-2026',
      VERIFY_CALLBACK_SECRET: 'cb-secret-123',
      MAX_USER_DAILY_BUILDS: '1',
      MAX_GLOBAL_DAILY_BUILDS: '40',
    };

    // 1. Live sorry blocked by static pre-gate (422) without dispatching or consuming quota
    const preGateFail = await handleWorkerRequest(
      new Request('https://worker.dev/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Reviewer-Passcode': 'ICML-2026',
        },
        body: JSON.stringify({ owner: 'example-lab', repo: 'clean-paper', commitSha: SHA_SORRY }),
      }),
      env,
      { kv, now: () => NOW, fetchImpl: makeMockGithubFetch({ includeSorry: true, dispatched }) },
    );
    expect(preGateFail.status).toBe(422);
    expect(dispatched).toHaveLength(0);

    // 2. Clean compact commit dispatches verify.yml (202 queued)
    const dispatchOk = await handleWorkerRequest(
      new Request('https://worker.dev/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Reviewer-Passcode': 'ICML-2026',
        },
        body: JSON.stringify({ owner: 'example-lab', repo: 'clean-paper', commitSha: SHA }),
      }),
      env,
      { kv, now: () => NOW, fetchImpl: makeMockGithubFetch({ dispatched }) },
    );
    expect(dispatchOk.status).toBe(202);
    expect(dispatched).toHaveLength(1);

    // Status endpoint reports queued
    const statusQueued = await handleWorkerRequest(
      new Request(`https://worker.dev/verify/status/example-lab/clean-paper/${SHA}`),
      env,
      { kv, now: () => NOW },
    );
    expect(((await statusQueued.json()) as { status: string }).status).toBe('queued');

    // 3. Second distinct commit by same passcode hits MAX_USER_DAILY_BUILDS=1 -> 429 with reviewer-fork fallback
    const quotaHit = await handleWorkerRequest(
      new Request('https://worker.dev/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Reviewer-Passcode': 'ICML-2026',
        },
        body: JSON.stringify({ owner: 'example-lab', repo: 'clean-paper', commitSha: 'd'.repeat(40) }),
      }),
      env,
      { kv, now: () => NOW, fetchImpl: makeMockGithubFetch({ dispatched }) },
    );
    expect(quotaHit.status).toBe(429);
    const qBody = (await quotaHit.json()) as { code: string; fallback: string };
    expect(qBody.code).toBe('USER_QUOTA_EXCEEDED');
    expect(qBody.fallback).toBe('reviewer-fork');

    // 4. Record verified result via signed callback
    const recordRes = await handleWorkerRequest(
      new Request('https://worker.dev/verify/record', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer cb-secret-123',
        },
        body: JSON.stringify({
          checkRunUrl: 'https://github.com/ANRGUSC/cLEANsheet/actions/runs/999',
          report: {
            schemaVersion: 'cleansheet-dynamic.v2',
            verifierVersion: '2.0.0',
            executedAt: '2026-11-29T12:05:00Z',
            target: { owner: 'example-lab', repo: 'clean-paper', commitSha: SHA },
            environment: {
              networkMode: 'none',
              securityFlags: ['--network=none'],
              runnerEnvironment: 'github-hosted',
              workflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@v2',
            },
            build: { status: 'pass', exitCode: 0, passed: true, wallTimeSec: 14.2 },
            axioms: {
              clean: true,
              targetModulesCount: 1,
              checkedTheorems: 5,
              standardAxiomsUsed: ['propext'],
              nonstandardAxiomsDetected: [],
              sorryAxDetected: false,
              ofReduceBoolDetected: false,
              trustCompilerDetected: false,
              unexpectedAxioms: [],
            },
          },
        }),
      }),
      env,
      { kv, now: () => NOW },
    );
    expect(recordRes.status).toBe(200);

    // 5. Subsequent POST /verify on same SHA returns 200 cached IMMEDIATELY (no auth or quota consumed!)
    const cachedHit = await handleWorkerRequest(
      new Request('https://worker.dev/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ owner: 'example-lab', repo: 'clean-paper', commitSha: SHA }),
      }),
      env,
      { kv, now: () => NOW },
    );
    expect(cachedHit.status).toBe(200);
    const cachedBody = (await cachedHit.json()) as { status: string; attestation: { axiomClean: boolean } };
    expect(cachedBody.status).toBe('cached');
    expect(cachedBody.attestation.axiomClean).toBe(true);
    expect(dispatched).toHaveLength(1);
  });

  it('authenticates via org-owned GitHub App (both PKCS#1 RSA and PKCS#8 PEM), verifies RS256 JWT, caches installation token, and dispatches verify.yml', async () => {
    // Generate real ephemeral 2048-bit RSA keypair and export in BOTH GitHub's default PKCS#1 and PKCS#8 formats
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pkcs1Pem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
    const pkcs8Pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    expect(pkcs1Pem).toContain('BEGIN RSA PRIVATE KEY');
    expect(pkcs8Pem).toContain('BEGIN PRIVATE KEY');

    // 1. Both PKCS#1 and PKCS#8 PEMs produce cryptographically valid RS256 JWTs verifiable with publicKey
    for (const pem of [pkcs1Pem, pkcs8Pem]) {
      const jwt = await signGitHubAppJwt('123456', pem, 1_800_000_000);
      const parts = jwt.split('.');
      expect(parts).toHaveLength(3);
      const payload = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as {
        iss: string;
        iat: number;
        exp: number;
      };
      expect(payload.iss).toBe('123456');
      expect(payload.iat).toBe(1_800_000_000 - 60);
      expect(payload.exp).toBe(1_800_000_000 + 540);

      const verifier = createVerify('RSA-SHA256');
      verifier.update(`${parts[0]}.${parts[1]}`);
      verifier.end();
      const sigBytes = Buffer.from(parts[2]!, 'base64url');
      expect(verifier.verify(publicKey, sigBytes)).toBe(true);
    }

    // 2. End-to-end POST /verify using GitHub App PKCS#1 PEM (with literal \n escapes too!)
    const kv = makeMemoryKv();
    let tokenExchanges = 0;
    const authHeadersSeen: string[] = [];
    const env: WorkerEnv = {
      DISPATCH_POOL: testPool(),
      GITHUB_APP_ID: '98765',
      GITHUB_APP_INSTALLATION_ID: '555444',
      GITHUB_APP_PRIVATE_KEY: pkcs1Pem.replace(/\n/g, '\\n'),
      REVIEWER_PASSCODES: 'APP-PASS',
    };

    const appFetch: typeof fetch = async (url, init) => {
      const s = String(url);
      const auth = new Headers(init?.headers).get('Authorization') ?? '';
      if (s === 'https://api.github.com/app/installations/555444/access_tokens') {
        tokenExchanges++;
        expect(auth.startsWith('Bearer eyJ')).toBe(true);
        return new Response(
          JSON.stringify({
            token: 'ghs_ephemeral_install_token_123',
            expires_at: new Date(NOW.getTime() + 60 * 60 * 1000).toISOString(),
          }),
          { status: 201 },
        );
      }
      if (s.endsWith('/repos/example-lab/clean-paper')) {
        authHeadersSeen.push(auth);
        return new Response(
          JSON.stringify({ default_branch: 'main', private: false, license: { spdx_id: 'MIT' } }),
          { status: 200 },
        );
      }
      if (s.includes('/git/trees/')) {
        return new Response(
          JSON.stringify({
            truncated: false,
            tree: [
              { path: 'lean-toolchain', type: 'blob', size: 30 },
              { path: 'lakefile.toml', type: 'blob', size: 80 },
              { path: 'Main.lean', type: 'blob', size: 120 },
            ],
          }),
          { status: 200 },
        );
      }
      if (s.startsWith('https://raw.githubusercontent.com/')) {
        if (s.endsWith('/lean-toolchain')) return new Response('leanprover/lean4:v4.14.0\n', { status: 200 });
        if (s.endsWith('/lakefile.toml')) return new Response('name = "clean"\n[[lean_lib]]\nname = "Main"\n', { status: 200 });
        if (s.endsWith('/Main.lean')) return new Response('theorem ok : True := trivial\n#print axioms ok\n', { status: 200 });
      }
      if (s.endsWith('/actions/workflows/verify.yml/dispatches') && init?.method === 'POST') {
        authHeadersSeen.push(auth);
        return new Response(null, { status: 204 });
      }
      return new Response('Not found', { status: 404 });
    };

    // Status endpoint reports poolConfigured=true when GitHub App secrets are present
    const statusRes = await handleWorkerRequest(
      new Request(`https://worker.dev/verify/status/example-lab/clean-paper/${SHA}`),
      env,
      { kv, now: () => NOW, fetchImpl: appFetch },
    );
    expect(((await statusRes.json()) as { poolConfigured: boolean }).poolConfigured).toBe(true);

    // Dispatch uses cached installation token for BOTH pre-gate read and workflow dispatch (only 1 exchange!)
    const dispatchRes = await handleWorkerRequest(
      new Request('https://worker.dev/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Reviewer-Passcode': 'APP-PASS' },
        body: JSON.stringify({ owner: 'example-lab', repo: 'clean-paper', commitSha: SHA }),
      }),
      env,
      { kv, now: () => NOW, fetchImpl: appFetch },
    );
    expect(dispatchRes.status).toBe(202);
    expect(tokenExchanges).toBe(1);
    expect(authHeadersSeen).toEqual([
      'Bearer ghs_ephemeral_install_token_123',
      'Bearer ghs_ephemeral_install_token_123',
    ]);
  });

  it('completes 1-click GitHub OAuth (zero repo scopes), rejects untrusted origins & young accounts, and authenticates /verify with signed cs1 session token', async () => {
    const kv = makeMemoryKv();
    const dispatched: Array<{ url: string; body: string }> = [];
    const env: WorkerEnv = {
      DISPATCH_POOL: testPool(),
      ALLOWED_ORIGINS: 'https://anrgusc.github.io',
      GITHUB_OAUTH_CLIENT_ID: 'Iv1.testclient123',
      GITHUB_OAUTH_CLIENT_SECRET: 'test-oauth-secret-xyz',
      GITHUB_DISPATCH_TOKEN: 'ghp_dispatch',
    };

    // 1. Untrusted returnTo origin is rejected (prevents open redirects)
    const badStart = await handleWorkerRequest(
      new Request('https://worker.dev/auth/github/start?returnTo=https://evil.example/phish'),
      env,
      { kv, now: () => NOW },
    );
    expect(badStart.status).toBe(400);

    // 2. Trusted origin redirects to GitHub OAuth authorize with NO repo scope parameter,
    //    preserving pinned ref=<commitSha> and subdir= through signed state & callback redirect
    const pinnedReturnTo = `https://anrgusc.github.io/cLEANsheet/?repo=SovereignWallet-Network%2Fmetamui-research-public&ref=${SHA}&subdir=voting%2Flean`;
    const startRes = await handleWorkerRequest(
      new Request(
        `https://worker.dev/auth/github/start?returnTo=${encodeURIComponent(pinnedReturnTo)}&mode=popup`,
      ),
      env,
      { kv, now: () => NOW },
    );
    expect(startRes.status).toBe(302);
    const loc = new URL(startRes.headers.get('Location')!);
    expect(loc.origin + loc.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(loc.searchParams.get('client_id')).toBe('Iv1.testclient123');
    expect(loc.searchParams.get('scope')).toBeNull();
    const signedState = loc.searchParams.get('state')!;
    expect(signedState.startsWith('st1.')).toBe(true);

    // 3. Callback exchanges code, verifies account age >= 30d, and emits signed cs1 session token (NOT raw GitHub token)
    let userLookupCount = 0;
    const oauthFetch: typeof fetch = async (url, init) => {
      const s = String(url);
      if (s === 'https://github.com/login/oauth/access_token') {
        return new Response(JSON.stringify({ access_token: 'gho_secret_never_sent_to_browser' }), {
          status: 200,
        });
      }
      if (s === 'https://api.github.com/user') {
        userLookupCount++;
        return new Response(
          JSON.stringify({ id: 9001, login: 'octo-reviewer', created_at: '2022-05-01T00:00:00Z' }),
          { status: 200 },
        );
      }
      return makeMockGithubFetch({ dispatched })(url, init);
    };

    const cbRes = await handleWorkerRequest(
      new Request(
        `https://worker.dev/auth/github/callback?code=gh_code_abc&state=${encodeURIComponent(signedState)}`,
      ),
      env,
      { kv, now: () => NOW, fetchImpl: oauthFetch },
    );
    expect(cbRes.status).toBe(200);
    const html = await cbRes.text();
    expect(html).toContain('Signed in as @octo-reviewer');
    expect(html).not.toContain('gho_secret_never_sent_to_browser');
    expect(html).toContain(`ref=${SHA}`);
    expect(html).toContain('subdir=voting%2Flean');

    const tokenMatch = html.match(/"sessionToken":"(cs1\.[^"]+)"/);
    expect(tokenMatch?.[1]).toBeTruthy();
    const sessionToken = tokenMatch![1]!;
    expect(userLookupCount).toBe(1);

    // 4. Signed cs1 session token authenticates POST /verify with ZERO additional /user API calls
    const dispatchRes = await handleWorkerRequest(
      new Request('https://worker.dev/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({ owner: 'example-lab', repo: 'clean-paper', commitSha: SHA }),
      }),
      env,
      { kv, now: () => NOW, fetchImpl: oauthFetch },
    );
    expect(dispatchRes.status).toBe(202);
    expect(userLookupCount).toBe(1); // Still 1 — verified locally via HMAC!

    // 5. Tampered cs1 token is rejected with 401 SESSION_EXPIRED (using a fresh unqueued SHA)
    const tamperedRes = await handleWorkerRequest(
      new Request('https://worker.dev/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}tampered`,
        },
        body: JSON.stringify({ owner: 'example-lab', repo: 'clean-paper', commitSha: 'b'.repeat(40) }),
      }),
      env,
      { kv, now: () => NOW, fetchImpl: oauthFetch },
    );
    expect(tamperedRes.status).toBe(401);
    expect(((await tamperedRes.json()) as { code: string }).code).toBe('SESSION_EXPIRED');
  });

  it('records live runner phase progress via POST /verify/progress and surfaces failures cleanly', async () => {
    const kv = makeMemoryKv();
    const dispatched: Array<{ url: string; body: string }> = [];
    const env: WorkerEnv = {
      DISPATCH_POOL: testPool(),
      GITHUB_DISPATCH_TOKEN: 'ghp_dispatch',
      REVIEWER_PASSCODES: 'ICML-2026',
      VERIFY_CALLBACK_SECRET: 'cb-secret-123',
      MAX_USER_DAILY_BUILDS: '5',
      MAX_GLOBAL_DAILY_BUILDS: '40',
    };

    // 1. Dispatch run -> pending starts at phase='queued'
    const dispatchRes = await handleWorkerRequest(
      new Request('https://worker.dev/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Reviewer-Passcode': 'ICML-2026' },
        body: JSON.stringify({ owner: 'example-lab', repo: 'clean-paper', commitSha: SHA }),
      }),
      env,
      { kv, now: () => NOW, fetchImpl: makeMockGithubFetch({ dispatched }) },
    );
    expect(dispatchRes.status).toBe(202);

    // 2. Unauthorized progress callback rejected (401)
    const unauth = await handleWorkerRequest(
      new Request('https://worker.dev/verify/progress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          owner: 'example-lab',
          repo: 'clean-paper',
          commitSha: SHA,
          phase: 'cache_prep',
        }),
      }),
      env,
      { kv, now: () => NOW },
    );
    expect(unauth.status).toBe(401);

    // 3. Signed live phase update -> GET /verify/status returns live phase, message & exact run URL
    const progOk = await handleWorkerRequest(
      new Request('https://worker.dev/verify/progress', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer cb-secret-123',
        },
        body: JSON.stringify({
          owner: 'example-lab',
          repo: 'clean-paper',
          commitSha: SHA,
          phase: 'offline_build',
          message: 'Running offline lake build (--network=none)…',
          actionsUrl: 'https://github.com/ANRGUSC/cLEANsheet/actions/runs/77777',
        }),
      }),
      env,
      { kv, now: () => NOW },
    );
    expect(progOk.status).toBe(200);

    const statusRes = await handleWorkerRequest(
      new Request(`https://worker.dev/verify/status/example-lab/clean-paper/${SHA}`),
      env,
      { kv, now: () => NOW },
    );
    const statusJson = (await statusRes.json()) as {
      status: string;
      phase?: string;
      phaseMessage?: string;
      actionsUrl?: string;
    };
    expect(statusJson.status).toBe('queued');
    expect(statusJson.phase).toBe('offline_build');
    expect(statusJson.phaseMessage).toContain('offline lake build');
    expect(statusJson.actionsUrl).toBe('https://github.com/ANRGUSC/cLEANsheet/actions/runs/77777');

    // 3b. Attesting progress callback preserves buildPassed=false so UI marks 3. Offline Build red
    const attestProg = await handleWorkerRequest(
      new Request('https://worker.dev/verify/progress', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer cb-secret-123',
        },
        body: JSON.stringify({
          owner: 'example-lab',
          repo: 'clean-paper',
          commitSha: SHA,
          phase: 'attesting',
          buildPassed: false,
          message: 'Offline build reported issues; signing attestation…',
          actionsUrl: 'https://github.com/ANRGUSC/cLEANsheet/actions/runs/77777',
        }),
      }),
      env,
      { kv, now: () => NOW },
    );
    expect(attestProg.status).toBe(200);
    const attestStatusJson = (await (
      await handleWorkerRequest(
        new Request(`https://worker.dev/verify/status/example-lab/clean-paper/${SHA}`),
        env,
        { kv, now: () => NOW },
      )
    ).json()) as { phase?: string; buildPassed?: boolean };
    expect(attestStatusJson.phase).toBe('attesting');
    expect(attestStatusJson.buildPassed).toBe(false);

    // 4. Failed progress callback surfaces status='failed' and allows subsequent re-dispatch
    const failRes = await handleWorkerRequest(
      new Request('https://worker.dev/verify/progress', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer cb-secret-123',
        },
        body: JSON.stringify({
          owner: 'example-lab',
          repo: 'clean-paper',
          commitSha: SHA,
          phase: 'failed',
          error: 'Workflow step failed prior to report generation.',
          actionsUrl: 'https://github.com/ANRGUSC/cLEANsheet/actions/runs/77777',
        }),
      }),
      env,
      { kv, now: () => NOW },
    );
    expect(failRes.status).toBe(200);

    const failedStatus = (await (
      await handleWorkerRequest(
        new Request(`https://worker.dev/verify/status/example-lab/clean-paper/${SHA}`),
        env,
        { kv, now: () => NOW },
      )
    ).json()) as { status: string; error?: string };
    expect(failedStatus.status).toBe('failed');
    expect(failedStatus.error).toContain('Workflow step failed');

    // Re-dispatch after failure succeeds cleanly
    const retryRes = await handleWorkerRequest(
      new Request('https://worker.dev/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Reviewer-Passcode': 'ICML-2026' },
        body: JSON.stringify({ owner: 'example-lab', repo: 'clean-paper', commitSha: SHA }),
      }),
      env,
      { kv, now: () => NOW, fetchImpl: makeMockGithubFetch({ dispatched }) },
    );
    expect(retryRes.status).toBe(202);
    expect(dispatched).toHaveLength(2);
  });

  it('keeps legacy 2.0.0 passing Verified Gold cache warm while missing stale 2.0.0 failures for re-verification', async () => {
    const kv = makeMemoryKv();
    const env: WorkerEnv = {
      DISPATCH_POOL: testPool(),
      ALLOWED_ORIGINS: 'https://anrgusc.github.io',
      GITHUB_DISPATCH_TOKEN: 'ghp_dispatch',
    };
    const SHA_PASS = 'd'.repeat(40);
    const SHA_FAIL = 'e'.repeat(40);

    // Seed legacy 2.0.0 passing result
    await kv.put(
      `result:v2:2.0.0:example-lab/clean-paper@${SHA_PASS}:.`,
      JSON.stringify({
        status: 'cached',
        cachedAt: NOW.toISOString(),
        attestation: {
          source: 'worker-verified-cache',
          schemaVersion: 'cleansheet-dynamic.v2',
          verifierVersion: '2.0.0',
          commitSha: SHA_PASS,
          buildStatus: 'pass',
          buildPassed: true,
          axiomClean: true,
          checkedTheorems: 12,
          unexpectedAxioms: [],
          runnerEnvironment: 'github-hosted',
          verifiedWorkflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@refs/heads/main',
        },
      }),
    );

    // Seed legacy 2.0.0 failed result (e.g., old unknown module prefix error)
    await kv.put(
      `result:v2:2.0.0:example-lab/clean-paper@${SHA_FAIL}:.`,
      JSON.stringify({
        status: 'cached',
        cachedAt: NOW.toISOString(),
        attestation: {
          source: 'worker-verified-cache',
          schemaVersion: 'cleansheet-dynamic.v2',
          verifierVersion: '2.0.0',
          commitSha: SHA_FAIL,
          buildStatus: 'pass',
          buildPassed: true,
          axiomClean: false,
          checkedTheorems: 0,
          unexpectedAxioms: [],
          runnerEnvironment: 'github-hosted',
          verifiedWorkflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@refs/heads/main',
          errorSummary: "_CleanSheetAxiomAudit.lean:1:0: error: unknown module prefix 'PATP'",
        },
      }),
    );

    const passRes = (await (
      await handleWorkerRequest(
        new Request(`https://worker.dev/verify/status/example-lab/clean-paper/${SHA_PASS}`),
        env,
        { kv, now: () => NOW },
      )
    ).json()) as { status: string; cached: boolean; attestation?: { checkedTheorems: number } };
    expect(passRes.status).toBe('cached');
    expect(passRes.cached).toBe(true);
    expect(passRes.attestation?.checkedTheorems).toBe(12);

    const failRes = (await (
      await handleWorkerRequest(
        new Request(`https://worker.dev/verify/status/example-lab/clean-paper/${SHA_FAIL}`),
        env,
        { kv, now: () => NOW },
      )
    ).json()) as { status: string; cached: boolean };
    expect(failRes.status).toBe('not_found');
    expect(failRes.cached).toBe(false);
  });

  it('fetches comparator.json during server-side static pre-gate so P4 challenge stubs do not fail with STATIC_PREGATE_FAILED', async () => {
    const kv = makeMemoryKv();
    const dispatched: Array<{ url: string; body: string }> = [];
    const fetchedRawPaths: string[] = [];
    const SHA_P4 = 'f'.repeat(40);
    const env: WorkerEnv = {
      DISPATCH_POOL: testPool(),
      GITHUB_DISPATCH_TOKEN: 'ghp_dispatch',
      REVIEWER_PASSCODES: 'ICML-2026',
      MAX_USER_DAILY_BUILDS: '5',
      MAX_GLOBAL_DAILY_BUILDS: '40',
    };

    const p4Files: Record<string, string> = {
      'lean-toolchain': 'leanprover/lean4:v4.37.0-rc1\n',
      'lakefile.toml': [
        'name = "CompactSVGD"',
        'defaultTargets = ["CompactSVGD"]',
        '[[lean_lib]]',
        'name = "CompactSVGD"',
        '[[lean_lib]]',
        'name = "CompactSVGDChallenge"',
      ].join('\n'),
      'lake-manifest.json': JSON.stringify({ version: '1.1.0', packages: [] }),
      'comparator.json': JSON.stringify({
        challenge_module: 'CompactSVGDChallenge.Paper',
        solution_module: 'CompactSVGD.Paper',
        theorem_names: ['SVGD.ksd_nonneg'],
      }),
      'CompactSVGD/Definitions.lean': 'module\nnamespace SVGD\ndef ksd : Nat := 0\nend SVGD\n',
      'CompactSVGD/Paper.lean': [
        'module',
        'public import CompactSVGD.Definitions',
        'namespace SVGD',
        'theorem ksd_nonneg : ksd = 0 := rfl',
        'end SVGD',
      ].join('\n'),
      'CompactSVGDChallenge/Paper.lean': [
        'module',
        'public import CompactSVGD.Definitions',
        'namespace SVGD',
        'theorem ksd_nonneg : ksd = 0 := by sorry',
        'end SVGD',
      ].join('\n'),
      'README.md': '# CompactSVGD\n',
    };

    const mockFetch: typeof fetch = async (url, init) => {
      const s = String(url);
      if (s === 'https://api.github.com/repos/gaetanserre/CompactSVGD') {
        return new Response(
          JSON.stringify({ default_branch: 'main', private: false, license: { spdx_id: 'Apache-2.0' } }),
          { status: 200 },
        );
      }
      if (s.includes(`/git/trees/${SHA_P4}`)) {
        return new Response(
          JSON.stringify({
            truncated: false,
            tree: Object.entries(p4Files).map(([path, content]) => ({
              path,
              type: 'blob',
              size: content.length,
            })),
          }),
          { status: 200 },
        );
      }
      const rawPrefix = `https://raw.githubusercontent.com/gaetanserre/CompactSVGD/${SHA_P4}/`;
      if (s.startsWith(rawPrefix)) {
        const rel = decodeURIComponent(s.slice(rawPrefix.length));
        fetchedRawPaths.push(rel);
        const content = p4Files[rel];
        if (content !== undefined) {
          return new Response(content, { status: 200 });
        }
        return new Response('Not found', { status: 404 });
      }
      if (s.includes('/actions/workflows/verify.yml/dispatches')) {
        dispatched.push({ url: s, body: String(init?.body ?? '') });
        return new Response(null, { status: 204 });
      }
      return new Response('Not found', { status: 404 });
    };

    const res = await handleWorkerRequest(
      new Request('https://worker.dev/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Reviewer-Passcode': 'ICML-2026' },
        body: JSON.stringify({ owner: 'gaetanserre', repo: 'CompactSVGD', commitSha: SHA_P4 }),
      }),
      env,
      { kv, now: () => NOW, fetchImpl: mockFetch },
    );

    expect(fetchedRawPaths).toContain('comparator.json');
    expect(res.status).toBe(202);
    expect(dispatched).toHaveLength(1);
  });
});

it('reserves a single dispatch and daily slot under concurrent requests', async () => {
  const { poolRequest } = await import('../cloudflare-worker/src/dispatch-pool');
  const binding = testPool();
  const op = { action: 'reserve' as const, actor: 'alice', day: '2026-12-15', target: 'one',
    now: 0, ttl: 1000, globalLimit: 2, userLimit: 1 };
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) => poolRequest(binding, { ...op, id: String(i) })));
  expect(results.filter(r => r.status === 'ok')).toHaveLength(1);
  expect((await poolRequest(binding, { ...op, id: 'extra', target: 'two' })).status).toBe('user');
  await poolRequest(binding, { action: 'release', id: '0' });
  expect((await poolRequest(binding, { ...op, id: 'retry' })).status).toBe('ok');
});
