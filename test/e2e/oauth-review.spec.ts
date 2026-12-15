/**
 * Uses the app, the repository's mock network and the actual Worker OAuth handlers.
 * GitHub login and API responses are simulated. No real job or login is created.
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { handleGitHubOAuthCallback, handleGitHubOAuthStart } from '../../cloudflare-worker/src/oauth';
import { installMockNetwork, LOCAL_ORIGIN, WORKER_ORIGIN } from './mock-network';

const owner = 'SovereignWallet-Network';
const repo = 'metamui-research-public';
const pinned = 'ce0505ec79f00011133b8b72aae54d825bccc8bc';
const head = '43b9b6d50d6d655a9dc1246c63fc9b3b9c9158bc';
const other = 'b'.repeat(40);
const subdir = 'voting/lean';
const env = {
  ALLOWED_ORIGINS: LOCAL_ORIGIN,
  GITHUB_OAUTH_CLIENT_ID: 'test-client',
  GITHUB_OAUTH_CLIENT_SECRET: 'test-secret',
};
const files = {
  'voting/lean/lean-toolchain': 'leanprover/lean4:v4.34.1',
  'voting/lean/lakefile.toml': 'name = "Sample"\ndefaultTargets = ["Proof"]\n[[lean_lib]]\nname = "Proof"\n',
  'voting/lean/Proof.lean': 'theorem example_claim : True := True.intro\n#print axioms example_claim\n',
  '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - working-directory: voting/lean\n        run: lake build\n',
  'LICENSE': 'MIT License',
};
const base = LOCAL_ORIGIN + '/cLEANsheet/';
const url = (ref: string) => base + '?' + new URLSearchParams({ repo: owner + '/' + repo, ref, subdir });
const mockAuth = async (url: Parameters<typeof fetch>[0]) => Response.json(
  String(url).endsWith('/access_token')
    ? { access_token: 'test-only' }
    : { id: 100, login: 'reviewer', created_at: '2020-01-01T00:00:00Z' },
);

async function callback(startUrl: string) {
  const start = await handleGitHubOAuthStart(new Request(startUrl), env);
  expect(start.status).toBe(302);
  const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
  const cb = new URL('/auth/github/callback', WORKER_ORIGIN);
  cb.searchParams.set('state', state);
  cb.searchParams.set('code', 'test-code');
  const res = await handleGitHubOAuthCallback(new Request(cb), env, mockAuth);
  expect(res.status).toBe(200);
  return res.text();
}

async function setup(context: BrowserContext) {
  return installMockNetwork(context, {
    repos: [{ owner, repo, defaultBranch: 'main', refs: { main: head },
      commits: { [pinned]: files, [other]: files, [head]: files } }],
  });
}

async function openTarget(page: Page, ref: string) {
  await page.goto(url(ref));
  await expect(page.locator('.target-link')).toContainText(ref.slice(0, 7));
  await page.locator('#tab-kernel-verification').click();
}

async function checkDispatch(page: Page, ref: string) {
  await expect(page.locator('#github-oauth-signed-in')).toContainText('reviewer');
  const request = page.waitForRequest(r => r.url() === WORKER_ORIGIN + '/verify' && r.method() === 'POST');
  await page.locator('#dispatch-public-pool-btn').click();
  const body = (await request).postDataJSON();
  expect(body).toMatchObject({ owner, repo, commitSha: ref, subdir });
}

for (const mode of ['popup', 'redirect', 'missing-ref', 'missing-subdir', 'bare'] as const) {
  test('Keep the complete verification target on ' + mode, async ({ context, page }) => {
    const log = await setup(context);
    if (mode !== 'popup') await page.addInitScript(() => { window.open = () => null; });
    await context.route(WORKER_ORIGIN + '/auth/github/start*', async route => {
      const startUrl = route.request().url();
      const returnTo = new URL(new URL(startUrl).searchParams.get('returnTo')!);
      expect(returnTo.searchParams.get('ref')).toBe(pinned);
      expect(returnTo.searchParams.get('subdir')).toBe(subdir);
      const html = await callback(startUrl);
      if (mode === 'popup' || mode === 'redirect') {
        await route.fulfill({ contentType: 'text/html', body: html });
        return;
      }
      // Fault injection applies only to the returning URL, after the Worker callback.
      const redirect = new URL(JSON.parse(html.match(/var redirectUrl = (.+);/)![1]!));
      if (mode === 'bare') redirect.search = '';
      else redirect.searchParams.delete(mode === 'missing-ref' ? 'ref' : 'subdir');
      await route.fulfill({ contentType: 'text/html', body: '<script>location.replace(' +
        JSON.stringify(redirect.href) + ')</script>' });
    });
    await openTarget(page, pinned);
    await page.locator('#github-signin-btn').click();
    await checkDispatch(page, pinned);
    expect(log.unauthorizedExternalCalls).toEqual([]);
  });
}

// Simulate two same-tab redirects waiting on the OAuth provider in different tabs.
test('Keep independent pending targets for overlapping sign-ins', async ({ context, page }) => {
  await setup(context);
  await context.addInitScript(() => { window.open = () => null; });
  const returns: string[] = [];
  await context.route(WORKER_ORIGIN + '/auth/github/start*', async route => {
    const html = await callback(route.request().url());
    const back = new URL(JSON.parse(html.match(/var redirectUrl = (.+);/)![1]!));
    back.searchParams.delete('ref');
    returns.push(back.href);
    await route.fulfill({ contentType: 'text/html', body: '<p>Waiting for sign in</p>' });
  });
  const second = await context.newPage();
  for (const [tab, ref] of [[page, pinned], [second, other]] as const) {
    await openTarget(tab, ref);
    await tab.locator('#github-signin-btn').click();
    await expect(tab.locator('p')).toHaveText('Waiting for sign in');
  }
  await page.goto(returns[0]!);
  await checkDispatch(page, pinned);
});

test('Keep the session across two reloads when localStorage is unavailable', async ({ context, page }) => {
  await setup(context);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Blocked'); } });
  });
  await context.route(WORKER_ORIGIN + '/auth/github/start*', async route => {
    await route.fulfill({ contentType: 'text/html', body: await callback(route.request().url()) });
  });
  await openTarget(page, pinned);
  await page.locator('#github-signin-btn').click();
  await expect(page.locator('#github-oauth-signed-in')).toBeVisible();
  for (let i = 1; i <= 2; i++) {
    await page.reload();
    await page.locator('#tab-kernel-verification').click();
    expect(await page.locator('#github-oauth-signed-in').count(), 'reload ' + i).toBe(1);
  }
});

test('Share a session while leaving a sibling scorecard on its selected step', async ({ context, page }) => {
  await setup(context);
  await context.route(WORKER_ORIGIN + '/auth/github/start*', async route => {
    await route.fulfill({ contentType: 'text/html', body: await callback(route.request().url()) });
  });
  const sibling = await context.newPage();
  await sibling.goto(url(other));
  await expect(sibling.locator('.findings-fixes-card')).toBeVisible();
  await openTarget(page, pinned);
  await page.locator('#github-signin-btn').click();
  await expect(page.locator('#github-oauth-signed-in')).toBeVisible();
  await expect.poll(() => sibling.evaluate(() =>
    !!localStorage.getItem('cleansheet.oauthSession.v1')), { timeout: 1500 }).toBe(true);
  await sibling.bringToFront();
  expect.soft(await sibling.locator('.findings-fixes-card').count()).toBe(1);
  await sibling.locator('#tab-kernel-verification').click();
  await expect(sibling.locator('#github-oauth-signed-in')).toBeVisible();
  await page.locator('#github-signout-btn').click();
  await expect(sibling.locator('#github-signin-btn')).toBeVisible();
  await expect(sibling.locator('#dynamic-verification-panel')).not.toContainText('Signed in as @reviewer', {timeout: 750});
});

test('Recover when a popup loses its opener and a new tab opens the permalink', async ({ context, page }) => {
  await setup(context);
  await context.route(WORKER_ORIGIN + '/auth/github/start*', async route => {
    await route.fulfill({
      headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Content-Type': 'text/html' },
      body: await callback(route.request().url()),
    });
  });
  await openTarget(page, pinned);
  const popupPromise = context.waitForEvent('page');
  await page.locator('#github-signin-btn').click();
  const popup = await popupPromise;
  await expect(popup.locator('#github-oauth-signed-in')).toBeVisible();
  expect(await popup.evaluate(() => window.opener === null)).toBe(true);
  await expect(page.locator('#github-oauth-signed-in')).toBeVisible({timeout: 2000});
  const fresh = await context.newPage();
  await openTarget(fresh, pinned);
  await expect(fresh.locator('#github-oauth-signed-in')).toBeVisible();
  await checkDispatch(page, pinned);
});

test('A legacy session in a sibling tab stays signed out after sign-out and reload', async ({ context, page }) => {
  await setup(context);
  await context.route(WORKER_ORIGIN + '/auth/github/start*', async route => {
    await route.fulfill({ contentType: 'text/html', body: await callback(route.request().url()) });
  });
  await openTarget(page, pinned);
  await page.locator('#github-signin-btn').click();
  await expect(page.locator('#github-oauth-signed-in')).toBeVisible();
  const sibling = await context.newPage();
  await sibling.goto(base);
  // Model a previously signed-in tab that still has the legacy session at upgrade.
  await sibling.evaluate(() => sessionStorage.setItem('cleansheet.oauthSession.v1', JSON.stringify({
    sessionToken: 'cs1.local-test-only', login: 'legacy-user', expiresAt: new Date(Date.now() + 600000).toISOString(),
  })));
  await openTarget(sibling, other);
  await expect(sibling.locator('#github-oauth-signed-in')).toContainText('@reviewer', {timeout: 1500});
  await page.locator('#github-signout-btn').click();
  await expect(sibling.locator('#github-signin-btn')).toBeVisible();
  await sibling.reload();
  await sibling.locator('#tab-kernel-verification').click();
  expect(await sibling.locator('#github-oauth-signed-in').allTextContents()).toEqual([]);
  await expect(sibling.locator('#github-signin-btn')).toBeVisible();
});

test('Do not scan automatically when the callback specifies a conflicting commit', async ({ context, page }) => {
  await setup(context);
  await page.addInitScript(() => { window.open = () => null; });
  await context.route(WORKER_ORIGIN + '/auth/github/start*', async route => {
    const html = await callback(route.request().url());
    const back = new URL(JSON.parse(html.match(/var redirectUrl = (.+);/)![1]!));
    back.searchParams.set('ref', other);
    await route.fulfill({ contentType: 'text/html', body: '<script>location.replace(' +
      JSON.stringify(back.href) + ')</script>' });
  });
  await openTarget(page, pinned);
  await page.locator('#github-signin-btn').click();
  await expect(page.getByText(/Could not confirm the original sign-in target/)).toBeVisible();
  await expect(page.locator('.tier-gold')).toHaveCount(0);
  expect(new URL(page.url()).hash).toBe('');
});

test('A private scan leaves no shared cache, permalink or history target', async ({ context, page }) => {
  await installMockNetwork(context, { repos: [{
    owner: 'private-lab', repo: 'private-paper', private: true,
    refs: { main: pinned }, commits: { [pinned]: { 'Secret.lean': 'theorem t : True := trivial\n' } },
  }] });
  await context.route('https://api.github.com/graphql', route => route.fulfill({
    headers: { 'access-control-allow-origin': '*' },
    json: { data: { repository: { f0: { text: 'theorem t : True := trivial\n' } } } },
  }));
  await page.goto(base);
  await page.locator('#repo-url-input').fill('private-lab/private-paper');
  await page.locator('#options-toggle-btn').click();
  await page.locator('#pat-input').fill('test-only');
  await page.getByRole('button', { name: 'Audit Repository' }).click();
  await expect(page.locator('.target-link')).toContainText('private-paper');
  expect(new URL(page.url()).search).toBe('');
  expect(await page.evaluate(async () => (await indexedDB.databases()).length)).toBe(0);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('private-paper');
});
