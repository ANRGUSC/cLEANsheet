// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import {
  analyzeSnapshot,
  applyDynamicAttestation,
  buildAgentFixPrompt,
  type RepoSnapshot,
} from '../src/core';
import { safeHref } from '../src/ui/dom';
import { renderActionPlan } from '../src/ui/components/action-plan';
import {
  renderDynamicPanel,
  renderStaticHandoffCard,
  renderWorkspaceTabs,
} from '../src/ui/components/dynamic-panel';
import { renderExportBar } from '../src/ui/components/export-bar';
import { renderLimitationsPanel } from '../src/ui/components/limitations';
import { renderScorecard } from '../src/ui/components/scorecard';
import { renderSubdirPicker } from '../src/ui/components/subdir-picker';

const SHA_A = '1111111111111111111111111111111111111111';
const SHA_B = '2222222222222222222222222222222222222222';

describe('UI components & XSS safety (happy-dom)', () => {
  it('blocks javascript: and data: URLs in safeHref', () => {
    expect(safeHref('https://github.com/ANRGUSC/cLEANsheet')).toBe(
      'https://github.com/ANRGUSC/cLEANsheet',
    );
    expect(safeHref('/cLEANsheet/anrg-logo.png')).toBe('/cLEANsheet/anrg-logo.png');
    expect(safeHref('javascript:alert(1)')).toBe('#');
    expect(safeHref('data:text/html,<script>alert(1)</script>')).toBe('#');
  });

  it('escapes malicious HTML/XSS payloads in Lean snippets and renders scorecard, action plan, and export bar', () => {
    const snap: RepoSnapshot = {
      sourceKind: 'github-public',
      owner: 'evil',
      repo: 'xss-test',
      commitSha: SHA_A,
      defaultBranch: 'main',
      defaultBranchHeadSha: SHA_B,
      allPaths: ['Main.lean'],
      files: {
        'Main.lean': 'theorem x : True := by sorry -- <img src=x onerror=alert(1)>\n',
      },
    };
    const report = analyzeSnapshot(snap, '2026-11-28T00:00:00.000Z');
    const onLatest = vi.fn();

    const scorecardEl = renderScorecard(report, { onAuditLatestHead: onLatest });
    // Malicious <img> must NEVER be parsed into an actual DOM element
    expect(scorecardEl.querySelector('img')).toBeNull();
    expect(scorecardEl.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(scorecardEl.textContent).toContain('cLEANsheet Static Bronze');
    expect(scorecardEl.querySelector('.verdict-headline')?.textContent).toContain('blocking issue');
    expect(
      scorecardEl.querySelector('.verdict-report-link')?.getAttribute('href'),
    ).toContain('ANRGUSC/cLEANsheet/issues/new');
    expect(scorecardEl.querySelectorAll('.cat-row')).toHaveLength(6);

    // Stale-HEAD button triggers callback
    const latestBtn = Array.from(scorecardEl.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Audit latest main'),
    );
    expect(latestBtn).toBeDefined();
    latestBtn!.click();
    expect(onLatest).toHaveBeenCalledWith('main');

    // Action plan renders P0 templates with copy buttons
    const planEl = renderActionPlan(report.remediation);
    expect(planEl.querySelectorAll('.action-item').length).toBeGreaterThanOrEqual(3);
    expect(planEl.textContent).toContain('lean-toolchain');

    // Export bar includes permalink, badge, JSON, Markdown, and pre-filled GitHub Issue link
    const exportEl = renderExportBar(report);
    const issueAnchor = exportEl.querySelector('a[href*="ANRGUSC/cLEANsheet/issues/new"]');
    expect(issueAnchor).not.toBeNull();
  });

  it('invokes callbacks cleanly in SubdirPicker', () => {
    const onPick = vi.fn();
    const onForce = vi.fn();
    const el = renderSubdirPicker(
      {
        message: 'Too many files',
        ownedLeanCount: 450,
        ownedLeanBytes: 5_000_000,
        candidateSubdirs: [
          {
            subdir: 'papers/foo',
            leanFileCount: 40,
            totalBytes: 200_000,
            hasLakefile: true,
            hasLeanToolchain: true,
          },
        ],
      },
      onPick,
      onForce,
    );

    const optBtn = el.querySelector<HTMLButtonElement>('.subdir-option');
    expect(optBtn).not.toBeNull();
    optBtn!.click();
    expect(onPick).toHaveBeenCalledWith('papers/foo');
  });

  it('renders Limitations panel collapsed by default with all explicit survey boundaries', () => {
    const panel = renderLimitationsPanel() as HTMLDetailsElement;
    expect(panel.tagName.toLowerCase()).toBe('details');
    expect(panel.open).toBe(false);
    expect(panel.textContent).toContain('Static Hygiene ≠ Compiling Proof');
    expect(panel.textContent).toContain('Clean Kernel ≠ Semantic Fidelity');
    expect(panel.textContent).toContain('Operational System-Verification Caveat');
  });

  it('renders DynamicPanel honestly for Self-Reported vs Verified Gold and escapes XSS in dynamic output', () => {
    const snap: RepoSnapshot = {
      sourceKind: 'github-public',
      owner: 'example-lab',
      repo: 'clean-paper',
      commitSha: SHA_A,
      defaultBranch: 'main',
      defaultBranchHeadSha: SHA_A,
      allPaths: [
        'lean-toolchain',
        'lakefile.toml',
        'Main.lean',
        '.github/workflows/ci.yml',
        'README.md',
        'LICENSE',
      ],
      files: {
        'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
        'lakefile.toml': 'name = "clean"\n[[lean_lib]]\nname = "Main"\n',
        'Main.lean': 'theorem ok : True := trivial\n#print axioms ok\n',
        '.github/workflows/ci.yml': 'steps:\n  - run: lake build\n',
        'README.md': '# Clean\n| Paper | Lean |\n| :--- | :--- |\n| Thm 1 | `ok` |\n',
        LICENSE: 'BSD-3-Clause\n',
      },
    };

    const staticReport = analyzeSnapshot(snap);
    const selfReported = applyDynamicAttestation(staticReport, {
      source: 'uploaded-file',
      schemaVersion: 'cleansheet-dynamic.v2',
      commitSha: SHA_A,
      buildStatus: 'pass',
      buildPassed: true,
      axiomClean: true,
      checkedTheorems: 7,
      unexpectedAxioms: [],
      errorSummary: '<img src=x onerror=alert(1)>',
    });

    const el = renderDynamicPanel(
      selfReported,
      {
        open: true,
        busy: false,
        workerConfigured: true,
        passcode: '',
        oauthToken: '',
        forkRepo: '',
        forkPat: '',
      },
      {
        onToggleOpen: vi.fn(),
        onChangeState: vi.fn(),
        onDispatchPublicPool: vi.fn(),
        onDispatchReviewerFork: vi.fn(),
        onCheckGithubAttestations: vi.fn(),
        onUploadDynamicJson: vi.fn(),
        onClearDynamicAttestation: vi.fn(),
      },
    );

    expect(el.querySelector('img')).toBeNull();
    expect(el.textContent).toContain('Self-Reported Dynamic Result');
    expect(el.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('builds structured AI-agent fix prompts with file:line findings, snippets, and templates', () => {
    const snap: RepoSnapshot = {
      sourceKind: 'github-public',
      owner: 'alice-lab',
      repo: 'draft-proof',
      commitSha: SHA_A,
      defaultBranch: 'main',
      defaultBranchHeadSha: SHA_A,
      allPaths: ['Main.lean'],
      files: {
        'Main.lean': 'theorem demo : True := by\n  sorry\n',
      },
    };

    const report = analyzeSnapshot(snap, '2026-11-29T00:00:00.000Z');
    const allPrompt = buildAgentFixPrompt(report);
    expect(allPrompt).toContain('alice-lab/draft-proof@1111111');
    expect(allPrompt).toContain('`Main.lean:2`');
    expect(allPrompt).toContain('sorry_in_library');
    expect(allPrompt).toContain('lake build');
    expect(allPrompt).toContain('lean-toolchain');

    const sorryItem = report.remediation.find((r) => r.id === 'fix-sorry-admit')!;
    const singlePrompt = buildAgentFixPrompt(report, sorryItem);
    expect(singlePrompt).toContain('`Main.lean:2`');
    expect(singlePrompt).not.toContain('lakefile.toml');

    // Action plan surfaces both header and per-item AI copy buttons when given a full report
    const planEl = renderActionPlan(report);
    expect(planEl.querySelector('.copy-ai-all-btn')?.textContent).toContain('Copy AI Fix Prompt');
    expect(planEl.querySelectorAll('.copy-ai-item-btn').length).toBe(report.remediation.length);
  });

  it('renders Option C workspace tabs, hand-off card, OR accordion, and async reload-recovery card', () => {
    const snap: RepoSnapshot = {
      sourceKind: 'github-public',
      owner: 'example-lab',
      repo: 'clean-paper',
      commitSha: SHA_A,
      defaultBranch: 'main',
      defaultBranchHeadSha: SHA_A,
      allPaths: [
        'lean-toolchain',
        'lakefile.toml',
        'Main.lean',
        '.github/workflows/ci.yml',
        'README.md',
        'LICENSE',
      ],
      files: {
        'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
        'lakefile.toml': 'name = "clean"\n[[lean_lib]]\nname = "Main"\n',
        'Main.lean': 'theorem ok : True := trivial\n#print axioms ok\n',
        '.github/workflows/ci.yml': 'steps:\n  - run: lake build\n',
        'README.md': '# Clean\n| Paper | Lean |\n| :--- | :--- |\n| Thm 1 | `ok` |\n',
        LICENSE: 'BSD-3-Clause\n',
      },
    };
    const report = analyzeSnapshot(snap);
    const inFlightState = {
      busy: false,
      workerConfigured: true,
      passcode: '',
      oauthToken: '',
      forkRepo: '',
      forkPat: '',
      inFlight: {
        method: 'cloud' as const,
        startedAtMs: Date.now() - 45_000,
        actionsUrl: 'https://github.com/ANRGUSC/cLEANsheet/actions/runs/999',
        recoveredFromReload: true,
      },
      pollCountdownSec: 12,
    };

    const onSelectTab = vi.fn();
    const tabsEl = renderWorkspaceTabs(report, 'static', inFlightState, onSelectTab);
    expect(tabsEl.querySelector('#tab-static-hygiene')?.textContent).toContain('1. Static Hygiene');
    expect(tabsEl.querySelector('#tab-kernel-verification')?.textContent).toContain(
      '2. Kernel Verification',
    );
    expect(tabsEl.querySelector('[data-live-tab-elapsed]')?.textContent).toMatch(/\d+s/);

    tabsEl.querySelector<HTMLButtonElement>('#tab-kernel-verification')?.click();
    expect(onSelectTab).toHaveBeenCalledWith('kernel');

    const handoffEl = renderStaticHandoffCard(report, inFlightState, vi.fn());
    expect(handoffEl.textContent).toContain('Resumed after reload');

    const panelEl = renderDynamicPanel(report, inFlightState, {
      onChangeState: vi.fn(),
      onDispatchPublicPool: vi.fn(),
      onDispatchReviewerFork: vi.fn(),
      onCheckGithubAttestations: vi.fn(),
      onUploadDynamicJson: vi.fn(),
      onClearDynamicAttestation: vi.fn(),
    });
    expect(panelEl.querySelector('#dynamic-inflight-card')?.textContent).toContain(
      'Session recovered after reload',
    );
    expect(panelEl.querySelector('#dynamic-inflight-card')?.textContent).not.toContain(
      'Check Status Now',
    );

    const liveState = {
      ...inFlightState,
      inFlight: {
        ...inFlightState.inFlight,
        livePhase: 'offline_build' as const,
        livePhaseMessage: 'Running offline lake build (lake, --network=none)…',
      },
    };
    const livePanelEl = renderDynamicPanel(report, liveState, {
      onChangeState: vi.fn(),
      onDispatchPublicPool: vi.fn(),
      onDispatchReviewerFork: vi.fn(),
      onCheckGithubAttestations: vi.fn(),
      onUploadDynamicJson: vi.fn(),
      onClearDynamicAttestation: vi.fn(),
    });
    expect(livePanelEl.querySelector('#dynamic-inflight-card')?.textContent).toContain(
      'live runner telemetry',
    );
    expect(livePanelEl.querySelector('#dynamic-inflight-card')?.textContent).toContain(
      'Running offline lake build',
    );
    expect(livePanelEl.querySelector('.phase-box.active')?.textContent).toContain(
      '3. Offline Build',
    );
  });
});
