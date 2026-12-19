import { expect, test } from '@playwright/test';
import { installMockNetwork, WORKER_ORIGIN } from './mock-network';

for (const outcome of ['cached', 'queued', 'failed']) {
  test(`A delayed ${outcome} response cannot change another package`, async ({context, page}) => {
    const sha = 'c'.repeat(40);
    const repo = 'lab/mono';
    const files: Record<string, string> = {};
    for (const name of ['First', 'Second']) {
      files[name + '/Proof.lean'] = 'theorem claim : True := True.intro\n#print axioms claim\n';
      files[name + '/lean-toolchain'] = 'leanprover/lean4:v4.34.1';
      files[name + '/lakefile.toml'] = 'name = "Demo"\ndefaultTargets = ["Proof"]\n[[lean_lib]]\nname = "Proof"\n';
    }
    files['LICENSE'] = 'MIT License';
    await installMockNetwork(context, {repos: [
      {owner: 'lab', repo: 'mono', refs: {main: sha}, commits: {[sha]: files}},
    ]});
    let release!: () => void;
    const delay = new Promise<void>(resolve => { release = resolve; });
    await context.route(WORKER_ORIGIN + '/verify', async route => {
      expect(route.request().postDataJSON().subdir).toBe('First');
      await delay;
      if (outcome !== 'cached') {
        await route.fulfill({ status: outcome === 'queued' ? 202 : 422,
          headers: { 'access-control-allow-origin': '*' }, json: { status: outcome, error: 'First failed' } });
        return;
      }
      await route.fulfill({ headers: {'access-control-allow-origin': '*'}, json: {
        status: 'cached', attestation: {
          schemaVersion: 'cleansheet-dynamic.v2', verifierVersion: '2.2.0',
          source: 'worker-verified-cache', commitSha: sha, subdir: 'First',
          buildStatus: 'pass', buildPassed: true, axiomClean: true, checkedTheorems: 1,
          verifiedWorkflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@refs/heads/main',
          runnerEnvironment: 'github-hosted',
        },
      } });
    });
    const session = encodeURIComponent(JSON.stringify({login:'reviewer', sessionToken:'cs1.test-only',
      expiresAt: new Date(Date.now()+600000).toISOString()}));
    await page.goto('./?repo=' + repo + '&ref=' + sha + '&subdir=First#cs_auth=' + session);
    await expect(page.locator('.tier-gold')).toHaveText('cLEANsheet Static Gold');
    const post = page.waitForRequest(WORKER_ORIGIN + '/verify');
    await page.locator('#dispatch-public-pool-btn').click();
    await post;
    await page.locator('#options-toggle-btn').click();
    await page.locator('#subdir-input').fill('Second');
    await page.getByRole('button', {name:'Audit Repository'}).click();
    await expect(page.locator('.subdir-chip')).toHaveText('subdir: Second');
    await expect(page.locator('.tier-gold')).toHaveText('cLEANsheet Static Gold');
    const response = page.waitForResponse(WORKER_ORIGIN + '/verify');
    release();
    await (await response).finished();
    // Let the UI finish processing the response before checking the final badge.
    await page.evaluate(() => new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(page.locator('.subdir-chip')).toHaveText('subdir: Second');
    await expect(page.locator('.tier-gold')).toHaveText('cLEANsheet Static Gold', {timeout: 1000});
    expect(await page.evaluate(() => localStorage.getItem('cleansheet.pendingDynamicJobs.v1'))).toBeNull();
    await expect(page.locator('body')).not.toContainText('First failed');
    await page.reload();
    await expect(page.locator('.subdir-chip')).toHaveText('subdir: Second');
    await expect(page.locator('.tier-gold')).toHaveText('cLEANsheet Static Gold');
  });
}
