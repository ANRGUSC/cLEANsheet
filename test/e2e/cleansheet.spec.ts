import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { TOOL_META } from '../../src/core/metadata';
import { installMockNetwork, type MockRepoSpec } from './mock-network';

const GOLD_SHA_NEW = 'a'.repeat(40);
const GOLD_SHA_OLD = 'b'.repeat(40);
const MONO_SHA = 'c'.repeat(40);
const XSS_SHA = 'd'.repeat(40);
const DEP_SHA = 'e'.repeat(40);

const GOLD_FILES: Record<string, string> = {
  'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
  'lakefile.toml': [
    'name = "gold_paper"',
    '[[require]]',
    'name = "mathlib"',
    'git = "https://github.com/leanprover-community/mathlib4.git"',
    '[[lean_lib]]',
    'name = "Spec"',
    '[[lean_lib]]',
    'name = "Challenge"',
    '[[lean_lib]]',
    'name = "Solution"',
  ].join('\n'),
  'lake-manifest.json': JSON.stringify({
    packages: [{ type: 'git', name: 'mathlib', rev: DEP_SHA }],
  }),
  'Spec.lean': [
    'import Mathlib',
    'def TargetClaim (n : Nat) : Prop := n + 0 = n',
  ].join('\n'),
  'Challenge.lean': [
    'import Spec',
    'theorem main_theorem (n : Nat) : TargetClaim n := by sorry',
  ].join('\n'),
  'Solution.lean': [
    'import Mathlib',
    'import Spec',
    'theorem main_theorem (n : Nat) : TargetClaim n := by simp [TargetClaim]',
    'example : ∃ n : Nat, TargetClaim n := ⟨0, rfl⟩',
    '#print axioms main_theorem',
  ].join('\n'),
  '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build && comparator\n',
  'LICENSE': 'BSD 3-Clause License\n',
  'README.md': [
    '# Gold Paper Artifact',
    '| Paper Result | Lean Declaration |',
    '| :--- | :--- |',
    '| Definition 1 | `TargetClaim` |',
    '## Scope & Limitations',
    'Formalizes Theorem 1 under standard axioms. Developed with Claude assistance.',
  ].join('\n'),
};

const GOLD_REPO: MockRepoSpec = {
  owner: 'example-lab',
  repo: 'gold-paper',
  defaultBranch: 'main',
  licenseSpdx: 'BSD-3-Clause',
  refs: {
    main: GOLD_SHA_NEW,
  },
  commits: {
    [GOLD_SHA_NEW]: GOLD_FILES,
    [GOLD_SHA_OLD]: GOLD_FILES,
  },
};

function attachPageErrorGuard(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      errors.push(`console.error: ${msg.text()}`);
    }
  });
  return errors;
}

test.describe('cLEANsheet Playwright E2E Suite', () => {
  test('1. Initial idle load, version pill, Scope & Limitations panel, and zero unauthorized requests', async ({
    context,
    page,
  }) => {
    const net = await installMockNetwork(context);
    const errors = attachPageErrorGuard(page);

    await page.goto('./');

    await expect(page.getByRole('heading', { name: 'cLEANsheet', level: 1 })).toBeVisible();
    await expect(page.locator('.topbar-pill')).toHaveText(
      `v${TOOL_META.version} · Rubric ${TOOL_META.rubricVersion}`,
    );

    // Rubric overview starts collapsed on idle to reduce visual clutter, then reveals all 6 categories
    const rubric = page.locator('#rubric-overview');
    await expect(rubric).not.toHaveAttribute('open', '');
    await rubric.locator('summary').click();
    await expect(rubric).toHaveAttribute('open', '');
    await expect(rubric.locator('.category-item')).toHaveCount(6);

    // Reference panels no longer clutter the page bottom; they open cleanly in an in-place modal from the top bar
    await expect(page.locator('#cleansheet-help-modal')).toHaveCount(0);
    await page.locator('#topbar-glossary-link').click();
    await expect(page.locator('#cleansheet-help-modal')).toBeVisible();
    await expect(page.locator('#paper-glossary')).toContainText('cLEANsheet Verified Gold');
    await expect(page.locator('#paper-glossary a[href*="arxiv.org/pdf/2612.09157"]')).toBeVisible();

    await page.locator('#help-tab-limitations').click();
    await expect(
      page.locator('#scope-limitations').getByText('Static Hygiene ≠ Compiling Proof (v1 Boundary):'),
    ).toBeVisible();
    await page.locator('#help-modal-close-btn').click();
    await expect(page.locator('#cleansheet-help-modal')).toHaveCount(0);

    // Branded SVG & PNG favicons are declared and served cleanly under /cLEANsheet/
    const svgIconHref = await page
      .locator('link[rel="icon"][type="image/svg+xml"]')
      .getAttribute('href');
    expect(svgIconHref).toContain('favicon.svg');
    const iconResp = await page.request.get(new URL(svgIconHref!, page.url()).toString());
    expect(iconResp.status()).toBe(200);
    expect(await iconResp.text()).toContain('<svg');

    expect(net.unauthorizedExternalCalls).toEqual([]);
    expect(net.githubApiCalls).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('2. Permalink auto-run, SHA canonicalization, limitations jump, and stale-HEAD re-audit', async ({
    context,
    page,
  }) => {
    const net = await installMockNetwork(context, { repos: [GOLD_REPO] });
    const errors = attachPageErrorGuard(page);

    // 2A: Permalink with branch ref auto-runs and canonicalizes URL to 40-char commit SHA
    await page.goto('./?repo=example-lab/gold-paper&ref=main');

    await expect(page.locator('.tier-gold')).toHaveText('cLEANsheet Static Gold');
    await expect(page.locator('.verdict-headline')).toContainText(
      'Qualifying static evidence: CI: lake build',
    );
    await expect(page.locator('.target-link')).toHaveText(
      `example-lab/gold-paper@${GOLD_SHA_NEW.slice(0, 7)}`,
    );
    await expect(page.locator('.findings-fixes-card .status-pass')).toHaveText('All clear');
    await expect(page.locator('.findings-fixes-card')).toContainText(
      'Zero blockers or warnings across all six grading categories.',
    );

    // Advanced options remain collapsed by default even on permalinks, surfacing active count on button
    await expect(page.locator('#advanced-options-panel')).toHaveCount(0);
    await expect(page.locator('#options-toggle-btn')).toHaveText('Options (1)');

    // URL was canonicalized via history.replaceState to the immutable 40-char SHA
    await expect.poll(() => new URL(page.url()).searchParams.get('ref')).toBe(GOLD_SHA_NEW);
    await expect
      .poll(() => new URL(page.url()).searchParams.get('repo'))
      .toBe('example-lab/gold-paper');

    // Public repo uses ≤ 3 GitHub REST calls
    expect(net.githubApiCalls.length).toBeLessThanOrEqual(3);
    expect(net.rawGithubCalls.length).toBeGreaterThan(0);

    // Clicking "Read limitations →" opens the in-place Help modal on Scope & Limitations
    await page.getByRole('link', { name: 'Read limitations →' }).click();
    await expect(page.locator('#cleansheet-help-modal')).toBeVisible();
    await expect(page.locator('#scope-limitations')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#cleansheet-help-modal')).toHaveCount(0);

    // 2B: Older pinned SHA surfaces stale-HEAD callout & "Switch to main" upgrades to newest SHA
    await page.goto(`./?repo=example-lab/gold-paper&ref=${GOLD_SHA_OLD}`);
    await expect(page.getByText(`This commit differs from the tip of main`)).toBeVisible();
    await page.getByRole('button', { name: 'Switch to main' }).click();

    await expect(page.locator('.target-link')).toHaveText(
      `example-lab/gold-paper@${GOLD_SHA_NEW.slice(0, 7)}`,
    );
    await expect.poll(() => new URL(page.url()).searchParams.get('ref')).toBe(GOLD_SHA_NEW);

    expect(net.unauthorizedExternalCalls).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('3. Monorepo budget guardrail triggers Subdirectory Picker with 0 raw downloads, then audits selected subdir', async ({
    context,
    page,
  }) => {
    const extraFiles: Array<{ path: string; size?: number }> = [];
    for (let i = 0; i < 250; i++) {
      extraFiles.push({ path: `papers/paper-beta/Mod${i}.lean`, size: 500 });
    }
    for (let i = 0; i < 160; i++) {
      extraFiles.push({ path: `papers/paper-gamma/Part${i}.lean`, size: 500 });
    }

    const monoRepo: MockRepoSpec = {
      owner: 'big-lab',
      repo: 'lean-monorepo',
      defaultBranch: 'main',
      licenseSpdx: 'MIT',
      refs: { main: MONO_SHA },
      commits: {
        [MONO_SHA]: {
          'LICENSE': 'MIT License\n',
          '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build\n',
          'papers/paper-alpha/lean-toolchain': 'leanprover/lean4:v4.14.0\n',
          'papers/paper-alpha/lakefile.toml': 'name = "alpha"\n[[lean_lib]]\nname = "Alpha"\n',
          'papers/paper-alpha/Alpha.lean': [
            'theorem alpha_ok : True := trivial',
            'example : ∃ x : Nat, x = 0 := ⟨0, rfl⟩',
            '#print axioms alpha_ok',
          ].join('\n'),
          'papers/paper-alpha/README.md': [
            '# Paper Alpha',
            '| Result | Lean |',
            '| :--- | :--- |',
            '| Thm 1 | `alpha_ok` |',
            'Scope: core operational model.',
          ].join('\n'),
        },
      },
      extraTreeEntries: {
        [MONO_SHA]: extraFiles,
      },
    };

    const net = await installMockNetwork(context, { repos: [monoRepo] });
    const errors = attachPageErrorGuard(page);

    await page.goto('./');
    await page.locator('#repo-url-input').fill('https://github.com/big-lab/lean-monorepo');
    await page.getByRole('button', { name: 'Audit Repository' }).click();

    // Budget guardrail fires before downloading any raw file blobs
    await expect(
      page.getByRole('heading', { name: 'Large Monorepo Detected — Select a Subdirectory' }),
    ).toBeVisible();
    expect(net.rawGithubCalls).toEqual([]);

    // Candidate subdir with lakefile + toolchain is ranked first
    const alphaOption = page.locator('.subdir-option', { hasText: 'papers/paper-alpha' });
    await expect(alphaOption).toBeVisible();
    await alphaOption.click();

    await expect(page.locator('.subdir-chip')).toHaveText('subdir: papers/paper-alpha');
    await expect(page.locator('.tier-gold')).toHaveText('cLEANsheet Static Gold');
    await expect
      .poll(() => new URL(page.url()).searchParams.get('subdir'))
      .toBe('papers/paper-alpha');

    expect(net.unauthorizedExternalCalls).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('4. Rate-limit UX (403 without Worker fallback) and transparent Cloudflare Worker NAT fallback', async ({
    context,
    page,
  }) => {
    const resetEpoch = Math.floor(Date.now() / 1000) + 1800;

    // 4A: GitHub 403 + Worker unavailable -> friendly RATE_LIMITED error card + PAT focus shortcut
    const netFail = await installMockNetwork(context, {
      repos: [GOLD_REPO],
      rateLimitGithub: { resetEpoch },
      worker: { failGhTree: true },
    });
    const errors = attachPageErrorGuard(page);

    await page.goto('./');
    await page.locator('#repo-url-input').fill('example-lab/gold-paper');
    await page.getByRole('button', { name: 'Audit Repository' }).click();

    await expect(page.locator('.error-title')).toHaveText('Audit Failed (RATE_LIMITED)');
    await expect(page.locator('.error-msg')).toContainText('Quota resets at');
    await expect(
      page.getByRole('link', { name: 'Report This Error on GitHub' }),
    ).toHaveAttribute('href', /github\.com\/ANRGUSC\/cLEANsheet\/issues\/new/);

    await page.getByRole('button', { name: 'Add Temporary Read-Only PAT' }).click();
    await expect(page.locator('#pat-input')).toBeFocused();
    expect(netFail.workerCalls.some((u) => u.includes('/gh-tree/example-lab/gold-paper/'))).toBe(
      true,
    );
    expect(netFail.unauthorizedExternalCalls).toEqual([]);

    // 4B: Fresh context with GitHub 403 + healthy Worker /gh-tree -> transparent Gold scorecard
    const browser = context.browser()!;
    const fallbackCtx = await browser.newContext();
    const fallbackPage = await fallbackCtx.newPage();
    const fallbackErrors = attachPageErrorGuard(fallbackPage);
    const netFallback = await installMockNetwork(fallbackCtx, {
      repos: [GOLD_REPO],
      rateLimitGithub: { resetEpoch },
      worker: { failGhTree: false },
    });

    await fallbackPage.goto('http://127.0.0.1:4173/cLEANsheet/?repo=example-lab/gold-paper');
    await expect(fallbackPage.locator('.tier-gold')).toHaveText('cLEANsheet Static Gold');
    expect(
      netFallback.workerCalls.some((u) => u.includes('/gh-tree/example-lab/gold-paper/')),
    ).toBe(true);
    expect(netFallback.unauthorizedExternalCalls).toEqual([]);
    expect(fallbackErrors).toEqual([]);
    await fallbackCtx.close();

    expect(errors).toEqual([]);
  });

  test('5. Companion arXiv ID lookup via Worker populates manuscript alignment', async ({
    context,
    page,
  }) => {
    const net = await installMockNetwork(context, {
      repos: [GOLD_REPO],
      worker: {
        arxiv: {
          '2611.18455': {
            source: 'e-print',
            texFiles: {
              'main.tex':
                '\\begin{theorem}\\leanok\\uses{thm:main}Main result.\\end{theorem}\n',
            },
            note: 'Fetched raw LaTeX source for arXiv:2611.18455 via Worker.',
          },
        },
      },
    });
    const errors = attachPageErrorGuard(page);

    await page.goto('./');
    await page.locator('#repo-url-input').fill('example-lab/gold-paper');
    await page.locator('#options-toggle-btn').click();
    await page.locator('#arxiv-input').fill('2611.18455');
    await page.getByRole('button', { name: 'Audit Repository' }).click();

    await expect(page.locator('.tier-gold')).toHaveText('cLEANsheet Static Gold');
    await expect(page.locator('.callout-info')).toContainText('arXiv:2611.18455');
    await expect.poll(() => new URL(page.url()).searchParams.get('arxiv')).toBe('2611.18455');
    expect(net.workerCalls.some((u) => u.endsWith('/arxiv/2611.18455'))).toBe(true);
    expect(net.unauthorizedExternalCalls).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('6. Copy exports (Permalink, README Badge, Markdown) and Download JSON schema verification', async ({
    context,
    page,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const net = await installMockNetwork(context, { repos: [GOLD_REPO] });
    const errors = attachPageErrorGuard(page);

    await page.goto('./?repo=example-lab/gold-paper&ref=main');
    await expect(page.locator('.tier-gold')).toHaveText('cLEANsheet Static Gold');

    // Copy Permalink (inline in Verdict header)
    await page.getByRole('button', { name: 'Copy Permalink' }).click();
    await expect(page.getByRole('button', { name: 'Permalink copied!' })).toBeVisible();
    const permalinkText = await page.evaluate(() => navigator.clipboard.readText());
    expect(permalinkText).toContain('repo=example-lab%2Fgold-paper');
    expect(permalinkText).toContain(`ref=${GOLD_SHA_NEW}`);

    // Open Export dropdown menu
    await page.locator('.export-trigger').click();

    // Copy README Badge
    await page.getByRole('menuitem', { name: 'Copy README Badge' }).click();
    await expect(page.getByRole('menuitem', { name: 'Badge Markdown copied!' })).toBeVisible();
    const badgeText = await page.evaluate(() => navigator.clipboard.readText());
    expect(badgeText).toContain('cLEANsheet_Static-Gold-D4AF37');

    // Copy Markdown Summary
    await page.getByRole('menuitem', { name: 'Copy Markdown' }).click();
    await expect(page.getByRole('menuitem', { name: 'Markdown copied!', exact: true })).toBeVisible();
    const mdText = await page.evaluate(() => navigator.clipboard.readText());
    expect(mdText).toContain('cLEANsheet Static Gold');
    expect(mdText).toContain('example-lab/gold-paper');

    // Download JSON
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: 'Download JSON' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe(
      `cleansheet-gold-paper-${GOLD_SHA_NEW.slice(0, 7)}.v1.json`,
    );

    const downloadPath = await download.path();
    expect(downloadPath).toBeTruthy();
    const parsed = JSON.parse(await readFile(downloadPath!, 'utf8')) as {
      schemaVersion: string;
      summary: { tier: string };
      target: { commitSha: string };
    };
    expect(parsed.schemaVersion).toBe('cleansheet-report.v1');
    expect(parsed.summary.tier).toBe('Gold');
    expect(parsed.target.commitSha).toBe(GOLD_SHA_NEW);

    expect(net.unauthorizedExternalCalls).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('7. XSS safety: hostile payloads in filenames, Lean code, README, and toolchain never execute', async ({
    context,
    page,
  }) => {
    const imgPayload = '<img src=x onerror="window.__xss=1">';
    const scriptPayload = '<script>window.__xss=2</script>';

    const xssRepo: MockRepoSpec = {
      owner: 'evil-org',
      repo: 'xss-probe',
      defaultBranch: 'main',
      refs: { main: XSS_SHA },
      commits: {
        [XSS_SHA]: {
          'lean-toolchain': `leanprover/lean4:v4.14.0${imgPayload}\n`,
          'lakefile.toml': 'name = "xss"\n[[lean_lib]]\nname = "Xss"\n',
          [`Xss/${imgPayload}.lean`]: `theorem bad : True := by sorry -- ${scriptPayload}\n`,
          'README.md': `# ${imgPayload}\n${scriptPayload}\n`,
        },
      },
    };

    const net = await installMockNetwork(context, { repos: [xssRepo] });
    const errors = attachPageErrorGuard(page);

    await page.goto('./?repo=evil-org/xss-probe&ref=main');
    await expect(page.locator('.tier-bronze')).toHaveText('cLEANsheet Static Bronze');

    // Zero script execution & zero injected elements in scorecard
    const xssTriggered = await page.evaluate(
      () => (window as unknown as { __xss?: unknown }).__xss,
    );
    expect(xssTriggered).toBeUndefined();
    await expect(page.locator('.scorecard-stack script')).toHaveCount(0);
    await expect(page.locator('.scorecard-stack img')).toHaveCount(0);

    // Hostile payload is rendered literally as escaped text
    await expect(page.locator('.scorecard-stack')).toContainText(imgPayload);

    expect(net.unauthorizedExternalCalls).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('8. Double-blind local .zip archive upload runs 100% offline with zero network calls and redacts archive name', async ({
    context,
    page,
  }) => {
    const net = await installMockNetwork(context);
    const errors = attachPageErrorGuard(page);

    const zipBytes = zipSync({
      'blind-submission/lean-toolchain': strToU8('leanprover/lean4:v4.14.0\n'),
      'blind-submission/lakefile.toml': strToU8(
        'name = "blind"\n[[lean_lib]]\nname = "Blind"\n',
      ),
      'blind-submission/Blind.lean': strToU8(
        [
          'theorem blind_ok : True := trivial',
          'example : ∃ n : Nat, n = 0 := ⟨0, rfl⟩',
          '#print axioms blind_ok',
        ].join('\n'),
      ),
      'blind-submission/.github/workflows/ci.yml': strToU8('on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build\n'),
      'blind-submission/LICENSE': strToU8('MIT License\n'),
      'blind-submission/README.md': strToU8(
        '# Double-Blind Artifact\n| Paper | Lean |\n| :--- | :--- |\n| Thm 1 | `blind_ok` |\nScope: standalone model.\n',
      ),
    });

    await page.goto('./');
    await page.locator('#local-zip-input').setInputFiles({
      name: 'blind-submission.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(zipBytes),
    });

    await expect(page.locator('.tier-gold')).toHaveText('cLEANsheet Static Gold');
    await expect(page.locator('.target-link')).toHaveText('Local archive: blind-submission.zip');

    // Privacy check: visible verdict report link & Export menu link both redact local archive name
    const verdictBugHref = await page.locator('.verdict-report-link').getAttribute('href');
    expect(verdictBugHref).toBeTruthy();
    expect(verdictBugHref).not.toContain('blind-submission');
    expect(verdictBugHref).toContain('redacted');

    await page.locator('.export-trigger').click();
    const bugHref = await page.locator('.export-menu-link').getAttribute('href');
    expect(bugHref).toBeTruthy();
    expect(bugHref).not.toContain('blind-submission');
    expect(bugHref).toContain('redacted');

    // Strictly zero network calls to GitHub, Worker, or any external host
    expect(net.githubApiCalls).toEqual([]);
    expect(net.rawGithubCalls).toEqual([]);
    expect(net.workerCalls).toEqual([]);
    expect(net.unauthorizedExternalCalls).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('9. v2 Cached Worker verification upgrades Static Gold to cLEANsheet Verified Gold with 0 extra GitHub API calls', async ({
    context,
    page,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const net = await installMockNetwork(context, {
      repos: [GOLD_REPO],
      worker: {
        verifyStatus: {
          [`example-lab/gold-paper@${GOLD_SHA_NEW}`]: {
            status: 'cached',
            cached: true,
            attestation: {
              source: 'worker-verified-cache',
              schemaVersion: 'cleansheet-dynamic.v2',
              verifierVersion: '2.0.0',
              commitSha: GOLD_SHA_NEW,
              buildStatus: 'pass',
              buildPassed: true,
              axiomClean: true,
              checkedTheorems: 14,
              unexpectedAxioms: [],
              wallTimeSec: 21.3,
              verifiedWorkflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@v2',
              runnerEnvironment: 'github-hosted',
              checkRunUrl: 'https://github.com/ANRGUSC/cLEANsheet/actions/runs/12345',
            },
          },
        },
      },
    });
    const errors = attachPageErrorGuard(page);

    await page.goto('./?repo=example-lab/gold-paper&ref=main');

    await expect(page.locator('.tier-gold')).toHaveText('cLEANsheet Verified Gold');
    await expect(page.locator('.verdict-headline')).toContainText(
      'Clean-room Lean 4 kernel build & axiom audit verified (14 theorems',
    );
    // Tab 1 shows Verified Gold handoff, and Tab 2 shows full Sigstore OIDC proof
    await expect(page.locator('#tab-kernel-verification')).toContainText('✓ Verified');
    await page.locator('#tab-kernel-verification').click();
    await expect(page.locator('#dynamic-result-summary')).toContainText('Verified Gold (Worker-trusted run)');
    expect(net.githubApiCalls.length).toBeLessThanOrEqual(3);

    // Export badge reflects Verified Gold
    await page.locator('.export-trigger').click();
    await page.getByRole('menuitem', { name: 'Copy README Badge' }).click();
    const badgeText = await page.evaluate(() => navigator.clipboard.readText());
    expect(badgeText).toContain('cLEANsheet_Verified-Gold-D4AF37');

    expect(net.unauthorizedExternalCalls).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('10. Option C two-tab Kernel Verification: OR accordion, Self-Reported JSON upload, and 429 fallback to Reviewer Fork', async ({
    context,
    page,
  }) => {
    const net = await installMockNetwork(context, {
      repos: [GOLD_REPO],
      allowReviewerForkDispatch: true,
      worker: {
        verifyDispatch: {
          status: 429,
          body: {
            error: 'Shared public runner pool reached its global daily cap (40 builds/day).',
            code: 'GLOBAL_QUOTA_EXCEEDED',
            fallback: 'reviewer-fork',
          },
        },
      },
    });
    const errors = attachPageErrorGuard(page);

    await page.goto('./?repo=example-lab/gold-paper&ref=main');
    await expect(page.locator('.tier-gold')).toHaveText('cLEANsheet Static Gold');
    // Unified 2-step certification stepper guides the user through Step 1 + Step 2 with 1-click transition
    await expect(page.locator('#cert-stepper')).toContainText('1 of 2 steps complete');
    await page.locator('#verdict-upgrade-gold-btn').click();
    await expect(page.locator('#kernel-runner-card')).toContainText('Run Clean-Room Kernel Verification');
    await expect(page.locator('#dynamic-verification-panel')).not.toContainText('Stage 2 of 2: Earn cLEANsheet Verified Gold');

    // Primary runner (Shared Cloud) is shown cleanly; alternative methods start collapsed
    await expect(page.locator('#github-signin-btn')).toHaveText('Sign in with GitHub');
    await expect(page.locator('.oauth-privacy-box')).toContainText('zero repository scopes');
    await expect(page.locator('#alt-runner-methods')).not.toHaveAttribute('open', '');

    // 10A: Expand alternative methods -> upload cleansheet-dynamic.v2.json -> stays Self-Reported & collapses runner options
    await page.locator('#alt-runner-methods summary').click();
    const localDynamicJson = JSON.stringify({
      schemaVersion: 'cleansheet-dynamic.v2',
      verifierVersion: '2.1.0',
      executedAt: '2026-11-29T03:00:00Z',
      target: { owner: 'example-lab', repo: 'gold-paper', commitSha: GOLD_SHA_NEW },
      environment: {
        networkMode: 'none',
        securityFlags: ['--network=none'],
        runnerEnvironment: 'local',
      },
      build: { status: 'pass', exitCode: 0, passed: true, wallTimeSec: 9.5 },
      axioms: {
        clean: true,
        targetModulesCount: 2,
        checkedTheorems: 8,
        standardAxiomsUsed: ['propext'],
        nonstandardAxiomsDetected: [],
        sorryAxDetected: false,
        ofReduceBoolDetected: false,
        trustCompilerDetected: false,
        unexpectedAxioms: [],
      },
    });

    await page.locator('#dynamic-json-input').setInputFiles({
      name: 'cleansheet-dynamic.v2.json',
      mimeType: 'application/json',
      buffer: Buffer.from(localDynamicJson, 'utf8'),
    });

    await expect(page.locator('.tier-gold')).toHaveText('cLEANsheet Static Gold');
    await expect(page.locator('.banner-badges')).toContainText('Self-Reported Dynamic Result');
    await expect(page.locator('#dynamic-result-summary')).toContainText('Clean (8 theorems)');
    // After ANY completed run, runner options are neatly collapsed instead of cluttered/expanded
    await expect(page.locator('#rerun-verification-disclosure')).not.toHaveAttribute('open', '');

    // 10B: Expand re-run disclosure -> submit reviewer passcode -> hit 429 cap -> auto-opens Reviewer Fork fallback
    await page.locator('#rerun-verification-disclosure > summary').click();
    await expect(page.locator('#github-signin-btn')).toHaveText('Sign in with GitHub');
    await page.locator('#reviewer-passcode-disclosure summary').click();
    await page.locator('#verify-passcode-input').fill('CONF-2026');
    await page.locator('#dispatch-passcode-btn').click();
    await expect(page.locator('#dynamic-status-callout')).toContainText('GLOBAL_QUOTA_EXCEEDED');
    await expect(page.locator('#dynamic-status-callout .dynamic-report-bug-btn')).toHaveAttribute(
      'href',
      /github\.com\/ANRGUSC\/cLEANsheet\/issues\/new/,
    );
    await expect(page.locator('#reviewer-fork-section')).toHaveClass(/dynamic-option-highlight/);
    await expect(page.locator('#reviewer-fork-section')).toHaveClass(/is-selected/);

    await page.locator('#reviewer-fork-repo-input').fill('reviewer-alice/cleansheet-runner');
    await page.locator('#reviewer-fork-pat-input').fill('ghp_reviewer_token');
    await page.locator('#dispatch-reviewer-fork-btn').click();
    await expect(page.locator('#dynamic-inflight-card')).toBeVisible();
    await expect(page.locator('#dynamic-verification-panel')).toContainText(
      'Dispatched clean-room verification on reviewer-alice/cleansheet-runner',
    );

    // Dismiss in-flight Reviewer Fork watch so we can verify OAuth redirect recovery cleanly
    await page.getByRole('button', { name: 'Try Another Method' }).click();
    await expect(page.locator('#dynamic-inflight-card')).toHaveCount(0);

    // 10C: Simulated OAuth redirect callback hash signs the user in and reveals 1-click Start Clean-Room Build
    const authPayload = encodeURIComponent(
      JSON.stringify({
        sessionToken: 'cs1.mockpayload.mocksig',
        login: 'octo-reviewer',
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      }),
    );
    await page.goto(`./?repo=example-lab/gold-paper&ref=main#cs_auth=${authPayload}`);
    await expect(page.locator('#github-oauth-signed-in')).toContainText('@octo-reviewer');
    await expect(page.locator('#dispatch-public-pool-btn')).toHaveText('Start Clean-Room Build');
    // Hash fragment is stripped immediately from URL for cleanliness
    await expect.poll(() => new URL(page.url()).hash).toBe('');

    expect(net.unauthorizedExternalCalls).toEqual([]);
    // Ignore Chromium's expected network log for the intentionally mocked 429 quota response
    expect(errors.filter((e) => !e.includes('status of 429'))).toEqual([]);
  });

  test('11. Async reload recovery resumes queued clean-room runs & Bronze blockers copy AI fix prompts', async ({
    context,
    page,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);

    // 11A: Worker reports status='queued' -> page load recovers live progress card & polling
    const netQueued = await installMockNetwork(context, {
      repos: [GOLD_REPO],
      worker: {
        verifyStatus: {
          [`example-lab/gold-paper@${GOLD_SHA_NEW}`]: {
            status: 'queued',
            cached: false,
            queuedAt: new Date(Date.now() - 40_000).toISOString(),
            actionsUrl: 'https://github.com/ANRGUSC/cLEANsheet/actions/runs/55555',
            phase: 'offline_build',
            phaseMessage: 'Running offline lake build (--network=none)…',
            phaseUpdatedAt: new Date().toISOString(),
          },
        },
      },
    });
    const errors = attachPageErrorGuard(page);

    await page.goto('./?repo=example-lab/gold-paper&ref=main');
    await expect(page.locator('.tier-gold')).toHaveText('cLEANsheet Static Gold');
    // Unified 2-step stepper shows live running indicator & resumed-after-reload guide
    await expect(page.locator('#tab-kernel-verification .live-dot')).toBeVisible();
    await expect(page.locator('#cert-stepper')).toContainText('resumed after reload');

    await page.locator('#tab-kernel-verification').click();
    await expect(page.locator('#dynamic-inflight-card')).toContainText(
      'Session recovered after reload',
    );
    await expect(page.locator('#dynamic-inflight-card')).toContainText('Safe to switch tabs, reload');
    await expect(page.locator('#dynamic-inflight-card')).toContainText('live runner telemetry');
    await expect(page.locator('#dynamic-inflight-card .phase-box.active')).toContainText(
      '3. Offline Build',
    );
    await expect(page.locator('#dynamic-inflight-card')).toContainText(
      'Running offline lake build (--network=none)',
    );

    expect(netQueued.unauthorizedExternalCalls).toEqual([]);

    // 11B: Bronze repo with sorry surfaces Copy AI Fix Prompt with file:line & code snippet
    const browser = context.browser()!;
    const bronzeCtx = await browser.newContext();
    await bronzeCtx.grantPermissions(['clipboard-read', 'clipboard-write']);
    const bronzePage = await bronzeCtx.newPage();
    const bronzeErrors = attachPageErrorGuard(bronzePage);

    const bronzeSha = 'f'.repeat(40);
    const bronzeRepo: MockRepoSpec = {
      owner: 'alice-lab',
      repo: 'draft-lean',
      defaultBranch: 'main',
      refs: { main: bronzeSha },
      commits: {
        [bronzeSha]: {
          'Main.lean': 'theorem draft_claim : 1 + 1 = 2 := by\n  sorry\n',
        },
      },
    };
    const netBronze = await installMockNetwork(bronzeCtx, { repos: [bronzeRepo] });

    await bronzePage.goto('http://127.0.0.1:4173/cLEANsheet/?repo=alice-lab/draft-lean&ref=main');
    await expect(bronzePage.locator('.tier-bronze')).toHaveText('cLEANsheet Static Bronze');
    await bronzePage.locator('.copy-ai-all-btn').click();
    await expect(bronzePage.locator('.copy-ai-all-btn')).toHaveText('All Findings Copied!');

    const copiedPrompt = await bronzePage.evaluate(() => navigator.clipboard.readText());
    expect(copiedPrompt).toContain('alice-lab/draft-lean@fffffff');
    expect(copiedPrompt).toContain('`Main.lean:2`');
    expect(copiedPrompt).toContain('sorry_in_library');
    expect(copiedPrompt).toContain('lake build');

    expect(netBronze.unauthorizedExternalCalls).toEqual([]);
    expect(bronzeErrors).toEqual([]);
    await bronzeCtx.close();
    expect(errors).toEqual([]);
  });

  test('12. Switching repositories after a pinned permalink clears stale ref and subdir options', async ({
    context,
    page,
  }) => {
    const secondSha = '9'.repeat(40);
    const secondRepo: MockRepoSpec = {
      owner: 'alice-lab',
      repo: 'second-paper',
      defaultBranch: 'main',
      refs: { main: secondSha },
      commits: {
        [secondSha]: {
          'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
          'lakefile.toml': 'name = "second"\n',
          'Main.lean': 'theorem second_ok : True := trivial\n',
        },
      },
    };
    const net = await installMockNetwork(context, { repos: [GOLD_REPO, secondRepo] });
    const errors = attachPageErrorGuard(page);

    // 1. Open pinned permalink for GOLD_REPO (populates formValues.ref = GOLD_SHA)
    await page.goto(`./?repo=example-lab/gold-paper&ref=${GOLD_REPO.refs.main}`);
    await expect(page.locator('.tier-gold')).toHaveText('cLEANsheet Static Gold');
    await expect(page.locator('#options-toggle-btn')).toHaveText('Options (1)');

    // 2. Switch to a different repository; stale ref must clear immediately
    await page.locator('#repo-url-input').fill('alice-lab/second-paper');
    await expect(page.locator('#options-toggle-btn')).toHaveText('Options');
    await page.getByRole('button', { name: 'Audit Repository' }).click();

    await expect(page.getByRole('link', { name: 'alice-lab/second-paper@9999999' })).toBeVisible();
    await expect.poll(() => new URL(page.url()).searchParams.get('repo')).toBe('alice-lab/second-paper');
    await expect.poll(() => new URL(page.url()).searchParams.get('ref')).toBe(secondSha);

    // 3. Returning home clears repo input and repo-scoped options
    await page.locator('#options-toggle-btn').click();
    await page.locator('#ref-input').fill('main');
    await page.getByRole('button', { name: 'cLEANsheet' }).click();
    await expect(page.locator('#repo-url-input')).toHaveValue('');
    await expect(page.locator('#options-toggle-btn')).toHaveText('Options');

    expect(net.unauthorizedExternalCalls).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('13. Unified Findings & Fixes shows Stage 2 Kernel Verification result on initial load with accurate Verdict badges and trust line', async ({
    context,
    page,
  }) => {
    const silverSha = '8'.repeat(40);
    const silverRepo: MockRepoSpec = {
      owner: 'silsilatun',
      repo: 'optimal-auction-demo',
      defaultBranch: 'main',
      refs: { main: silverSha },
      commits: {
        [silverSha]: {
          'lean-toolchain': 'leanprover/lean4:v4.20.0\n',
          'lakefile.toml': 'name = "auction"\ndefaultTargets = ["Auction"]\n[[lean_lib]]\nname = "Auction"\n',
          'Auction.lean': 'theorem opt_ok : True := trivial\n#eval 1 + 1\n',
          'README.md': '# Auction\n',
        },
      },
    };

    const net = await installMockNetwork(context, {
      repos: [silverRepo],
      worker: {
        verifyStatus: {
          [`silsilatun/optimal-auction-demo@${silverSha}`]: {
            status: 'cached',
            cached: true,
            attestation: {
              source: 'worker-verified-cache',
              schemaVersion: 'cleansheet-dynamic.v2',
              verifierVersion: '2.1.0',
              commitSha: silverSha,
              buildStatus: 'pass',
              buildPassed: true,
              builtModulesCount: 42,
              axiomClean: true,
              checkedTheorems: 120,
              standardAxiomsUsed: ['Classical.choice', 'Quot.sound', 'propext'],
              axiomProfile: 'Standard classical axioms (Classical.choice, Quot.sound, propext)',
              unexpectedAxioms: [],
              totalizationHazards: {
                count: 5,
                byConstruct: { 'HDiv.hDiv': 5 },
                samples: [{ decl: 'Auction.priceRatio', construct: 'HDiv.hDiv', type: 'Real' }],
              },
              wallTimeSec: 34.5,
              verifiedWorkflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@refs/heads/main',
              runnerEnvironment: 'github-hosted',
              checkRunUrl: 'https://github.com/ANRGUSC/cLEANsheet/actions/runs/99999',
            },
          },
        },
      },
    });
    const errors = attachPageErrorGuard(page);

    await page.goto(`./?repo=silsilatun/optimal-auction-demo&ref=${silverSha}`);

    // Verdict Card accurately labels verified kernel pass (NOT Self-Reported), omits Detected evidence, and fixes trust line
    await expect(page.locator('.tier-silver')).toHaveText('cLEANsheet Static Silver');
    await expect(page.locator('.banner-badges')).toContainText('✓ Build and axioms verified');
    await expect(page.locator('.banner-badges')).not.toContainText('Self-Reported Dynamic Result');
    await expect(page.locator('.evidence-row')).toHaveCount(0);
    await expect(page.locator('.trust-line')).not.toContainText('Static hygiene check only');
    await expect(page.locator('.trust-line')).toContainText('Clean-room lake build & transitive axiom audit passed');

    // Stage 2 Kernel Verification summary is immediately visible inside Findings & Fixes without switching tabs
    await expect(page.locator('#unified-kernel-summary')).toBeVisible();
    await expect(page.locator('#unified-kernel-summary')).toContainText('42 modules');
    await expect(page.locator('#unified-kernel-summary')).toContainText('120 theorems axiom-clean');

    // Clicking "Full Kernel Report →" jumps cleanly to Tab 2
    await page.locator('.kernel-details-jump-btn').click();
    await expect(page.locator('#dynamic-result-summary')).toBeVisible();
    await expect(page.locator('#dynamic-result-summary')).toContainText('120 theorems');

    expect(net.unauthorizedExternalCalls).toEqual([]);
    expect(errors).toEqual([]);
  });
});
