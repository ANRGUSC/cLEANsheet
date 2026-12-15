// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import {
  analyzeSnapshot,
  applyDynamicAttestation,
  buildAgentFixPrompt,
  buildFindingMarkdown,
  classifyFindingPriority,
  type RepoSnapshot,
  type ScorecardReportV1,
} from '../src/core';
import { safeHref } from '../src/ui/dom';
import { renderActionPlan } from '../src/ui/components/action-plan';
import {
  renderDynamicPanel,
  renderStaticHandoffCard,
  renderWorkspaceTabs,
} from '../src/ui/components/dynamic-panel';
import {
  buildVerifiedGoldBadgeMarkdown,
  renderExamplesFeed,
  type PublicFeedEntry,
} from '../src/ui/components/examples-feed';
import { renderExportBar } from '../src/ui/components/export-bar';
import { renderFindingsAndFixes } from '../src/ui/components/findings-panel';
import { closeHelpModal, openHelpModal } from '../src/ui/components/help-modal';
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
    const verdictReportLink = scorecardEl.querySelector('.verdict-report-link');
    expect(verdictReportLink?.getAttribute('href')).toContain('ANRGUSC/cLEANsheet/issues/new');
    expect(verdictReportLink?.getAttribute('href')).toContain('template=bug-report.yml');
    expect(verdictReportLink?.getAttribute('href')).toContain('report_type=False+positive');
    expect(verdictReportLink?.getAttribute('title')).toContain('GitHub login required');
    expect(scorecardEl.querySelectorAll('.finding-accordion').length).toBeGreaterThan(0);

    // T19: Per-finding "Report false positive (GitHub ↗)" clarifies GitHub destination & login requirement
    const disputeLink = scorecardEl.querySelector('.dispute-link');
    expect(disputeLink?.textContent).toBe('Report false positive (GitHub ↗)');
    expect(disputeLink?.getAttribute('title')).toContain('ANRGUSC/cLEANsheet');
    expect(disputeLink?.getAttribute('title')).toContain('GitHub login required');
    expect(disputeLink?.getAttribute('href')).toContain('template=bug-report.yml');
    expect(disputeLink?.getAttribute('href')).toContain('labels=bug%2Cfalse-positive');
    expect(disputeLink?.getAttribute('href')).toContain('report_type=False+positive');

    // Stale-HEAD button triggers callback (T11: upgraded to "Switch to main")
    const latestBtn = Array.from(scorecardEl.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Switch to main'),
    );
    expect(latestBtn).toBeDefined();
    expect(scorecardEl.textContent).toContain('This commit differs from the tip of main');
    latestBtn!.click();
    expect(onLatest).toHaveBeenCalledWith('main');

    // T9: Every finding row across the 6 expandable categories has a Copy button
    const findingRows = scorecardEl.querySelectorAll('.finding-item');
    const findingCopyBtns = scorecardEl.querySelectorAll('.finding-copy-btn');
    expect(findingRows.length).toBeGreaterThan(0);
    expect(findingCopyBtns.length).toBe(findingRows.length);

    // T10: Paper-term findings include an inline Glossary button
    expect(scorecardEl.querySelectorAll('.finding-glossary-link').length).toBeGreaterThan(0);

    // Action plan renders P0 templates with softened "Recommended Fixes" heading and copy buttons
    const planEl = renderActionPlan(report.remediation);
    expect(planEl.textContent).toContain('Recommended Fixes');
    expect(planEl.textContent).not.toContain('What to Fix First');
    expect(planEl.querySelectorAll('.action-item').length).toBeGreaterThanOrEqual(3);
    expect(planEl.textContent).toContain('lean-toolchain');

    // Export bar includes permalink, badge, JSON, Markdown, BibTeX, and pre-filled GitHub Issue link
    const exportEl = renderExportBar(report);
    const issueAnchor = exportEl.querySelector('a[href*="ANRGUSC/cLEANsheet/issues/new"]');
    expect(issueAnchor).not.toBeNull();
    const copyBibtexMenuBtn = Array.from(exportEl.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Copy BibTeX',
    );
    expect(copyBibtexMenuBtn).toBeDefined();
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
        '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build\n',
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

    // Action plan surfaces header AI copy + Download .md buttons and per-item AI copy buttons (T9)
    const planEl = renderActionPlan(report);
    expect(planEl.querySelector('.copy-ai-all-btn')?.textContent).toContain(
      'Copy AI Fix Prompt (All Findings)',
    );
    expect(planEl.querySelector('.download-ai-md-btn')?.textContent).toContain('Download .md');
    expect(planEl.querySelectorAll('.copy-ai-item-btn').length).toBe(report.remediation.length);

    // Full AI fix prompt captures EVERY remaining category warning & info note (including un-remediated rules & dynamic notes) with zero cross-item duplication
    const richSnap: RepoSnapshot = {
      sourceKind: 'github-public',
      owner: 'Evercursion',
      repo: 'bartleby-os',
      commitSha: SHA_A,
      defaultBranch: 'main',
      defaultBranchHeadSha: SHA_A,
      subdir: 'lean',
      allPaths: ['lean/lean-toolchain', 'lean/lakefile.toml', 'lean/Main.lean', 'README.md'],
      files: {
        'lean/lean-toolchain': 'leanprover/lean4:v4.20.0\n',
        'lean/lakefile.toml': 'name = "bartleby"\n[[lean_lib]]\nname = "Main"\n',
        'lean/Main.lean': [
          'import Mathlib',
          '#eval 1 + 1',
          'theorem ratio_pos (x y : Real) : x / y = x / y := rfl',
          '#print axioms ratio_pos',
        ].join('\n'),
        'README.md': '# Bartleby\nPost-hoc formalization of our paper.\n',
      },
    };
    const richReport = applyDynamicAttestation(
      analyzeSnapshot(richSnap, '2026-12-02T00:00:00.000Z'),
      {
        source: 'worker-verified-cache',
        schemaVersion: 'cleansheet-dynamic.v2',
        verifierVersion: '2.1.0',
        commitSha: SHA_A,
        subdir: 'lean',
        buildStatus: 'pass',
        buildPassed: true,
        axiomClean: true,
        checkedTheorems: 155,
        unexpectedAxioms: [],
        totalizationHazards: {
          count: 2,
          byConstruct: { 'HDiv.hDiv': 2 },
          samples: [{ decl: 'Bartleby.ratio_pos', construct: 'HDiv.hDiv', type: 'Real' }],
        },
        runnerEnvironment: 'github-hosted',
        verifiedWorkflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@refs/heads/main',
      },
    );
    const fullPrompt = buildAgentFixPrompt(richReport);
    // Every ruleId present across all 6 categories must appear in the full prompt
    for (const cat of richReport.categories) {
      for (const f of cat.findings) {
        expect(fullPrompt).toContain(`\`${f.ruleId}\``);
      }
    }
    expect(fullPrompt).toContain('## Additional Category Breakdown Findings & Review Notes');
    expect(fullPrompt).toContain('eval_in_proof_module');
    expect(fullPrompt).toContain('totalization_hazards_review');
    expect(fullPrompt).toContain('missing_scope_note');
    expect(fullPrompt).toContain('missing_license');
    expect(fullPrompt).toContain('## Dynamic Clean-Room Verification Notes');
    expect(fullPrompt).toContain('Bartleby.ratio_pos');
    // Cat 6 warnings are not duplicated across separate Cat 6 remediation blocks
    expect(fullPrompt.match(/`missing_correspondence_table`/g)?.length).toBe(1);
    expect(fullPrompt.match(/`missing_ai_disclosure`/g)?.length).toBe(1);

    // T9: Single-finding Markdown formatter includes rule, file:line, snippet, and scorecard link
    const cat1 = report.categories.find((c) => c.id === 1)!;
    const sorryFinding = cat1.findings.find((f) => f.ruleId === 'sorry_in_library')!;
    const findingMd = buildFindingMarkdown(report, cat1, sorryFinding);
    expect(findingMd).toContain('sorry_in_library');
    expect(findingMd).toContain('`Main.lean:2`');
    expect(findingMd).toContain('sorry');
    expect(findingMd).toContain('https://github.com/alice-lab/draft-proof/blob/');

    // T11: Even when pinned commit equals HEAD, scorecard shows calm "Re-run on Latest Commit" button
    const onLatestHead = vi.fn();
    const atHeadCard = renderScorecard(report, { onAuditLatestHead: onLatestHead });
    const rerunCommitBtn = Array.from(atHeadCard.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Re-run on Latest Commit'),
    );
    expect(rerunCommitBtn).toBeDefined();
    rerunCommitBtn!.click();
    expect(onLatestHead).toHaveBeenCalledWith('main');

    // T10: Plain-English finding messages avoid opaque survey jargon and keep parenthetical refs
    const cat4 = report.categories.find((c) => c.id === 4)!;
    const nonVacuity = cat4.findings.find((f) => f.ruleId === 'missing_non_vacuity_witness');
    expect(nonVacuity?.message).toContain('hypotheses together');
    expect(nonVacuity?.message).toContain('(Paper: Mode #4)');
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
        '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build\n',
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

    // When runner advances to attesting after a failed offline build, 3. Offline Build must be red (.failed), NOT green (.done)
    const attestFailedState = {
      ...inFlightState,
      inFlight: {
        ...inFlightState.inFlight,
        livePhase: 'attesting' as const,
        livePhaseMessage: 'Offline build reported issues; signing attestation & recording diagnostic report…',
        liveBuildPassed: false,
      },
    };
    const attestFailedEl = renderDynamicPanel(report, attestFailedState, {
      onChangeState: vi.fn(),
      onDispatchPublicPool: vi.fn(),
      onDispatchReviewerFork: vi.fn(),
      onCheckGithubAttestations: vi.fn(),
      onUploadDynamicJson: vi.fn(),
      onClearDynamicAttestation: vi.fn(),
    });
    const failedPhaseBox = attestFailedEl.querySelector('.phase-box.failed');
    expect(failedPhaseBox).not.toBeNull();
    expect(failedPhaseBox?.textContent).toContain('✗ 3. Offline Build');
    expect(attestFailedEl.querySelector('.phase-box.active')?.textContent).toContain('4. Axiom & Sign');
  });

  it('renders Step 2 expandable Pass/Warn/Fail checklist with fallback analysis, honest provenance, and actionable fix guidance', () => {
    const snap: RepoSnapshot = {
      sourceKind: 'github-public',
      owner: 'SZabolotnii',
      repo: 'Ku-PATP-code-supplement',
      commitSha: SHA_A,
      defaultBranch: 'main',
      defaultBranchHeadSha: SHA_A,
      allPaths: [
        'lean-toolchain',
        'lakefile.lean',
        'Lean/PATP.lean',
        '.github/workflows/ci.yml',
        'README.md',
        'LICENSE',
      ],
      files: {
        'lean-toolchain': 'leanprover/lean4:v4.26.0\n',
        'lakefile.lean': 'import Lake\nopen Lake DSL\npackage PATP where\n  srcDir := "Lean"\nlean_lib PATP where\n  roots := #[`PATP]\n',
        'Lean/PATP.lean': 'theorem ok : True := trivial\n#print axioms ok\n',
        '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build\n',
        'README.md': '# PATP\n| Paper | Lean |\n| :--- | :--- |\n| Thm 1 | `ok` |\n',
        LICENSE: 'MIT\n',
      },
    };
    const staticReport = analyzeSnapshot(snap);
    const baseState = {
      busy: false,
      workerConfigured: true,
      passcode: '',
      oauthToken: '',
      forkRepo: '',
      forkPat: '',
    };
    const noopCb = {
      onChangeState: vi.fn(),
      onDispatchPublicPool: vi.fn(),
      onDispatchReviewerFork: vi.fn(),
      onCheckGithubAttestations: vi.fn(),
      onUploadDynamicJson: vi.fn(),
      onClearDynamicAttestation: vi.fn(),
    };

    // Case 1: Strict fail_no_default_target + permissive fallback passing + trusted GitHub-hosted runner
    const fallbackReport = applyDynamicAttestation(staticReport, {
      source: 'worker-verified-cache',
      schemaVersion: 'cleansheet-dynamic.v2',
      verifierVersion: '2.1.0',
      commitSha: SHA_A,
      buildStatus: 'fail_no_default_target',
      buildPassed: false,
      builtModulesCount: 0,
      declaredLibs: ['PATP'],
      fallbackBuild: {
        targets: ['PATP'],
        passed: true,
        exitCode: 0,
        wallTimeSec: 14.2,
        builtModulesCount: 7,
      },
      axiomClean: true,
      auditedViaFallback: true,
      checkedTheorems: 25,
      targetModulesCount: 7,
      standardAxiomsUsed: ['propext', 'Classical.choice', 'Quot.sound'],
      unexpectedAxioms: [],
      wallTimeSec: 3.4,
      leanToolchain: 'leanprover/lean4:v4.26.0',
      runnerEnvironment: 'github-hosted',
      verifiedWorkflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@refs/heads/main',
      errorSummary: 'Bare `lake build` exited 0 without compiling any .olean modules.',
    });

    const fbEl = renderDynamicPanel(fallbackReport, baseState, noopCb);
    const fbSummary = fbEl.querySelector('#dynamic-result-summary')!;
    expect(fbSummary.textContent).toContain('Missing Default Target');
    expect(fbSummary.textContent).not.toContain('Non-Standard Axioms Detected');
    expect(fbSummary.textContent).not.toContain('Self-Reported');

    const buildRow = fbSummary.querySelector<HTMLDetailsElement>('[data-dynamic-check="offline-build"]')!;
    const axiomRow = fbSummary.querySelector<HTMLDetailsElement>('[data-dynamic-check="axiom-audit"]')!;
    const provRow = fbSummary.querySelector<HTMLDetailsElement>('[data-dynamic-check="runner-provenance"]')!;
    expect(buildRow.open).toBe(true);
    expect(buildRow.textContent).toContain('lake build PATP');
    expect(buildRow.textContent).toContain('@[default_target]');
    expect(axiomRow.open).toBe(false);
    expect(axiomRow.textContent).toContain('Clean (25 theorems) · via fallback');
    expect(provRow.open).toBe(false);
    expect(provRow.textContent).toContain('GitHub-hosted');
    expect(fbSummary.querySelector<HTMLDetailsElement>('.dynamic-raw-log')?.open).toBe(false);
    // After any completed run (including failed), runner options are collapsed and comparison table is absent
    expect(fbEl.textContent).not.toContain('Stage 2 of 2: Earn cLEANsheet Verified Gold');
    expect(fbEl.querySelector<HTMLDetailsElement>('#rerun-verification-disclosure')?.open).toBe(false);

    // Help modal opens cleanly in-place, includes Sigstore glossary entry (T10), switches tabs, and closes cleanly
    openHelpModal('glossary');
    expect(document.getElementById('cleansheet-help-modal')).not.toBeNull();
    expect(document.getElementById('paper-glossary')?.textContent).toContain('Verified Gold');
    expect(document.getElementById('paper-glossary')?.textContent).toContain(
      'Sigstore / Cryptographic Build Attestation',
    );
    openHelpModal('limitations');
    expect(document.getElementById('scope-limitations')?.textContent).toContain(
      'Static Hygiene ≠ Compiling Proof',
    );
    closeHelpModal();
    expect(document.getElementById('cleansheet-help-modal')).toBeNull();

    // Case 2: Legacy axiom audit error (unknown module prefix, 0 non-standard axioms) -> NOT mislabeled as Non-Standard Axioms Detected
    const legacyAuditErr = applyDynamicAttestation(staticReport, {
      source: 'worker-verified-cache',
      schemaVersion: 'cleansheet-dynamic.v2',
      verifierVersion: '2.0.0',
      commitSha: SHA_A,
      buildStatus: 'pass',
      buildPassed: true,
      axiomClean: false,
      checkedTheorems: 0,
      unexpectedAxioms: [],
      runnerEnvironment: 'github-hosted',
      verifiedWorkflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@refs/heads/main',
      errorSummary: "_CleanSheetAxiomAudit.lean:1:0: error: unknown module prefix 'PATP'",
    });
    const legEl = renderDynamicPanel(legacyAuditErr, baseState, noopCb);
    const legSummary = legEl.querySelector('#dynamic-result-summary')!;
    expect(legSummary.textContent).toContain('Axiom Audit Error');
    expect(legSummary.textContent).not.toContain('Non-Standard Axioms Detected');
    expect(legSummary.querySelector<HTMLDetailsElement>('[data-dynamic-check="axiom-audit"]')?.open).toBe(true);
    expect(legSummary.textContent).toContain('@[default_target]');

    // Case 3: Verified Gold passing run -> all 3 rows Pass and collapsed by default
    const verifiedGold = applyDynamicAttestation(staticReport, {
      source: 'worker-verified-cache',
      schemaVersion: 'cleansheet-dynamic.v2',
      verifierVersion: '2.1.0',
      commitSha: SHA_A,
      buildStatus: 'pass',
      buildPassed: true,
      builtModulesCount: 7,
      axiomClean: true,
      checkedTheorems: 25,
      standardAxiomsUsed: ['propext', 'Classical.choice', 'Quot.sound'],
      unexpectedAxioms: [],
      wallTimeSec: 18.2,
      runnerEnvironment: 'github-hosted',
      verifiedWorkflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@refs/heads/main',
    });
    const goldEl = renderDynamicPanel(verifiedGold, baseState, noopCb);
    const goldRows = Array.from(
      goldEl.querySelectorAll<HTMLDetailsElement>('#dynamic-result-summary .dynamic-check-row'),
    );
    expect(goldRows).toHaveLength(3);
    expect(goldRows.every((r) => !r.open)).toBe(true);
    expect(goldEl.querySelector('#dynamic-result-summary')?.textContent).toContain(
      'Verified Gold (Worker-trusted run)',
    );

    // Case 4: Verified Gold with kernel-Expr totalizationHazards -> renders collapsed informational 4th row without blocking Verified Gold
    const goldWithHazards = applyDynamicAttestation(staticReport, {
      source: 'worker-verified-cache',
      schemaVersion: 'cleansheet-dynamic.v2',
      verifierVersion: '2.1.0',
      commitSha: SHA_A,
      buildStatus: 'pass',
      buildPassed: true,
      builtModulesCount: 7,
      axiomClean: true,
      checkedTheorems: 25,
      standardAxiomsUsed: ['propext', 'Classical.choice', 'Quot.sound'],
      unexpectedAxioms: [],
      totalizationHazards: {
        count: 2,
        byConstruct: { 'ENNReal.toReal': 1, 'HSub.hSub': 1 },
        samples: [
          { decl: 'Demo.expected', construct: 'ENNReal.toReal' },
          { decl: 'Demo.gap', construct: 'HSub.hSub', type: 'Nat' },
        ],
      },
      wallTimeSec: 18.2,
      runnerEnvironment: 'github-hosted',
      verifiedWorkflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@refs/heads/main',
    });
    const hazardEl = renderDynamicPanel(goldWithHazards, baseState, noopCb);
    expect(hazardEl.querySelector('#dynamic-result-summary')?.textContent).toContain(
      'Verified Gold (Worker-trusted run)',
    );
    const hazardRow = hazardEl.querySelector<HTMLDetailsElement>(
      '[data-dynamic-check="totalization-hazards"]',
    );
    expect(hazardRow).not.toBeNull();
    expect(hazardRow?.open).toBe(false);
    expect(hazardRow?.textContent).toContain('2 review-triage notes (informational)');
    expect(hazardRow?.textContent).toContain('Demo.expected: ENNReal.toReal');

    // Case 5: Constructive Verified Gold + zero noncomputable statement constants
    const constructiveGold = applyDynamicAttestation(staticReport, {
      source: 'worker-verified-cache',
      schemaVersion: 'cleansheet-dynamic.v2',
      verifierVersion: '2.1.0',
      commitSha: SHA_A,
      buildStatus: 'pass',
      buildPassed: true,
      builtModulesCount: 3,
      axiomClean: true,
      checkedTheorems: 12,
      standardAxiomsUsed: [],
      axiomProfile: 'Constructive (0 axioms)',
      constructiveTheorems: 12,
      classicalTheorems: 0,
      standardNonClassicalTheorems: 0,
      unexpectedAxioms: [],
      noncomputableStatements: {
        constantCount: 0,
        theoremCount: 0,
        constants: [],
        samples: [],
      },
      wallTimeSec: 9.4,
      runnerEnvironment: 'github-hosted',
      verifiedWorkflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@v2',
    });
    const constrEl = renderDynamicPanel(constructiveGold, baseState, noopCb);
    expect(constrEl.querySelector('#dynamic-result-summary')?.textContent).toContain(
      'Verified Gold (Worker-trusted run)',
    );
    const constrAxiomRow = constrEl.querySelector<HTMLDetailsElement>(
      '[data-dynamic-check="axiom-audit"]',
    );
    expect(constrAxiomRow?.textContent).toContain('Constructive (0 axioms)');
    expect(constrAxiomRow?.textContent).toContain('12 constructive (0 axioms)');
    const constrNcRow = constrEl.querySelector<HTMLDetailsElement>(
      '[data-dynamic-check="noncomputable-statements"]',
    );
    expect(constrNcRow).not.toBeNull();
    expect(constrNcRow?.open).toBe(false);
    expect(constrNcRow?.textContent).toContain('None referenced (computable statements)');

    // Case 6: Classical Verified Gold with noncomputable statement constants -> collapsed Info row without blocking Verified Gold
    const classicalNcGold = applyDynamicAttestation(staticReport, {
      source: 'worker-verified-cache',
      schemaVersion: 'cleansheet-dynamic.v2',
      verifierVersion: '2.1.0',
      commitSha: SHA_A,
      buildStatus: 'pass',
      buildPassed: true,
      builtModulesCount: 4,
      axiomClean: true,
      checkedTheorems: 10,
      standardAxiomsUsed: ['Classical.choice', 'Quot.sound', 'propext'],
      axiomProfile: 'Standard classical axioms (Classical.choice, Quot.sound, propext)',
      constructiveTheorems: 4,
      classicalTheorems: 5,
      standardNonClassicalTheorems: 1,
      unexpectedAxioms: [],
      noncomputableStatements: {
        constantCount: 2,
        theoremCount: 2,
        constants: ['Demo.exactPolicy', 'Demo.optGain'],
        samples: [
          { theorem: 'Demo.main_bound', constants: ['Demo.exactPolicy'] },
          { theorem: 'Demo.gain_pos', constants: ['Demo.optGain'] },
        ],
      },
      wallTimeSec: 15.1,
      runnerEnvironment: 'github-hosted',
      verifiedWorkflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@v2',
    });
    const ncEl = renderDynamicPanel(classicalNcGold, baseState, noopCb);
    expect(ncEl.querySelector('#dynamic-result-summary')?.textContent).toContain(
      'Verified Gold (Worker-trusted run)',
    );
    const ncAxiomRow = ncEl.querySelector<HTMLDetailsElement>('[data-dynamic-check="axiom-audit"]');
    expect(ncAxiomRow?.textContent).toContain(
      'Standard classical axioms (Classical.choice, Quot.sound, propext)',
    );
    expect(ncAxiomRow?.textContent).toContain('4 constructive (0 axioms)');
    expect(ncAxiomRow?.textContent).toContain('5 classical (Classical.choice)');
    const ncRow = ncEl.querySelector<HTMLDetailsElement>(
      '[data-dynamic-check="noncomputable-statements"]',
    );
    expect(ncRow).not.toBeNull();
    expect(ncRow?.open).toBe(false);
    expect(ncRow?.textContent).toContain('2 noncomputable constants in 2 theorems (informational)');
    expect(ncRow?.textContent).toContain('Demo.main_bound: Demo.exactPolicy');
  });

  it('renders chronological Good Examples to Follow showcase with role filters, 1-click actions, and XSS safety (T13)', () => {
    const entries: PublicFeedEntry[] = [
      {
        id: 'cb2e0a1efc5a3b7003aaf1812cb22e2b0d853dbe314d7797fa8c954e253a23cb',
        shortId: 'cb2e0a1efc',
        arxivId: '2611.41065',
        arxivVersion: 1,
        arxivUrl: 'https://arxiv.org/abs/2611.41065',
        isRetroactiveAddition: false,
        submittedAt: '2026-11-30T10:00:00Z',
        updatedAt: '2026-11-30T10:00:00Z',
        discoveredAt: '2026-12-01T03:05:00Z',
        primaryCategory: 'eess.SP',
        categories: ['eess.SP'],
        title: 'Safe DTW <script>alert(1)</script> Verification',
        authors: ['Hari Maruthachalam'],
        repoOwner: 'harimaruthachalam',
        repoName: 'dtw-lean',
        commitSha: SHA_A,
        subdir: '',
        repoUrl: `https://github.com/harimaruthachalam/dtw-lean/tree/${SHA_A}`,
        leanToolchain: 'leanprover/lean4:v4.20.0',
        ownedLoc: 1234,
        ownedLeanFiles: 10,
        paradigm: 'P1',
        staticTier: 'Gold',
        dynamicStatus: 'verified_gold',
        dynamicVerifierVersion: '2.1.0',
        checkedTheorems: 119,
        axiomClean: true,
        attestationUrl: 'https://github.com/ANRGUSC/cLEANsheet/actions/runs/999',
        permalinkUrl: `https://anrgusc.github.io/cLEANsheet/?repo=harimaruthachalam%2Fdtw-lean&ref=${SHA_A}`,
        shortPermalinkUrl: 'https://cleansheet-monitor.northernlightssoftware.workers.dev/s/cb2e0a1efc',
        role4way: 'eng_algorithmic_proof',
      },
      {
        id: '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff',
        shortId: '1122334455',
        arxivId: '2611.36789',
        arxivVersion: 1,
        arxivUrl: 'https://arxiv.org/abs/2611.36789',
        isRetroactiveAddition: false,
        submittedAt: '2026-11-29T10:00:00Z',
        updatedAt: '2026-11-29T10:00:00Z',
        discoveredAt: '2026-11-30T03:05:00Z',
        primaryCategory: 'math.PR',
        categories: ['math.PR'],
        title: 'Probability Proofs in Lean 4',
        authors: ['Author B'],
        repoOwner: 'kuhaizhongdebailanren',
        repoName: 'AIM272_lean',
        commitSha: SHA_B,
        subdir: 'AIM272',
        repoUrl: `https://github.com/kuhaizhongdebailanren/AIM272_lean/tree/${SHA_B}/AIM272`,
        leanToolchain: 'leanprover/lean4:v4.20.0',
        ownedLoc: 8508,
        ownedLeanFiles: 41,
        paradigm: 'P1',
        staticTier: 'Gold',
        dynamicStatus: 'verified_gold',
        dynamicVerifierVersion: '2.1.0',
        checkedTheorems: 419,
        axiomClean: true,
        attestationUrl: null,
        permalinkUrl: `https://anrgusc.github.io/cLEANsheet/?repo=kuhaizhongdebailanren%2FAIM272_lean&ref=${SHA_B}&subdir=AIM272`,
        shortPermalinkUrl: 'https://cleansheet-monitor.northernlightssoftware.workers.dev/s/1122334455',
        role4way: 'pure_math_or_tcs',
      },
    ];

    const onSelectRole = vi.fn();
    const onOpenScorecard = vi.fn();
    const el = renderExamplesFeed(
      { loading: false, entries, selectedRole: 'all' },
      {
        onSelectRole,
        onOpenScorecard,
        onRetry: vi.fn(),
        onBackToAuditor: vi.fn(),
      },
    );

    expect(el.querySelector('script')).toBeNull();
    expect(el.textContent).toContain('Good Examples to Follow');
    expect(el.textContent).toContain('practical reference templates.');
    expect(el.textContent).not.toContain('never a ranking or leaderboard');
    expect(el.querySelectorAll('.example-card')).toHaveLength(2);
    expect(el.textContent).toContain('119 audited theorems');

    // Role filter button triggers callback
    const engFilter = Array.from(el.querySelectorAll<HTMLButtonElement>('.example-filter-btn')).find(
      (b) => b.textContent?.includes('Engineering & Algorithmic Proofs'),
    );
    expect(engFilter).toBeDefined();
    engFilter!.click();
    expect(onSelectRole).toHaveBeenCalledWith('eng_algorithmic_proof');

    // Open Scorecard button triggers callback with selected entry
    const openBtn = el.querySelector<HTMLButtonElement>('.example-open-scorecard-btn');
    expect(openBtn).not.toBeNull();
    openBtn!.click();
    expect(onOpenScorecard).toHaveBeenCalledWith(entries[0]);

    // Badge Markdown links to pinned permalink
    const badgeMd = buildVerifiedGoldBadgeMarkdown(entries[0]!);
    expect(badgeMd).toContain('cLEANsheet_Verified-Gold-D4AF37');
    expect(badgeMd).toContain(entries[0]!.permalinkUrl);
  });

  it('opens the Cite tab in the Help Modal with BibTeX and plain-text copy controls', () => {
    openHelpModal('cite');
    const modal = document.getElementById('cleansheet-help-modal');
    expect(modal).not.toBeNull();
    expect(modal?.querySelector('#help-tab-cite')?.getAttribute('aria-selected')).toBe('true');
    expect(modal?.textContent).toContain('@misc{moeller2026lean_engineering,');
    expect(modal?.textContent).toContain('Scott Moeller and Bhaskar Krishnamachari (2026)');
    expect(modal?.querySelector('#cite-copy-bibtex-btn')).not.toBeNull();
    expect(modal?.querySelector('#cite-copy-text-btn')).not.toBeNull();
    closeHelpModal();
    expect(document.getElementById('cleansheet-help-modal')).toBeNull();
  });

  it('renders unified Findings & Fixes as 1-line P0 -> P1 -> P2 accordions with Why it matters, How to fix, Expand all, and per-finding Copy for AI', async () => {
    const snap: RepoSnapshot = {
      sourceKind: 'github-public',
      owner: 'example-lab',
      repo: 'silver-eval',
      commitSha: SHA_A,
      defaultBranch: 'main',
      allPaths: ['lean-toolchain', 'lakefile.toml', 'Main.lean', 'README.md'],
      files: {
        'lean-toolchain': 'leanprover/lean4:v4.20.0\n',
        'lakefile.toml': 'name = "silver_eval"\ndefaultTargets = ["Main"]\n[[lean_lib]]\nname = "Main"\n',
        'Main.lean': [
          'theorem main_ok : True := trivial',
          '#eval 1 + 1',
        ].join('\n'),
        'README.md': '# Silver Eval\n',
      },
      githubLicenseSpdx: null,
    };

    const report = analyzeSnapshot(snap, '2026-12-02T21:00:00Z');
    expect(report.summary.tier).toBe('Silver');

    // Priority alignment with Gold gating logic
    expect(classifyFindingPriority({ ruleId: 'sorry_in_library', severity: 'fail' }, false)).toBe('P0');
    expect(classifyFindingPriority({ ruleId: 'eval_in_proof_module', severity: 'warn' }, false)).toBe('P1');
    expect(classifyFindingPriority({ ruleId: 'missing_ci_build', severity: 'warn' }, false)).toBe('P1');
    expect(classifyFindingPriority({ ruleId: 'missing_ci_build', severity: 'warn' }, true)).toBe('P2');
    expect(classifyFindingPriority({ ruleId: 'missing_axiom_audit', severity: 'warn' }, false)).toBe('P1');
    expect(classifyFindingPriority({ ruleId: 'missing_axiom_audit', severity: 'warn' }, true)).toBe('P2');
    expect(classifyFindingPriority({ ruleId: 'missing_license', severity: 'warn' }, false)).toBe('P2');
    expect(classifyFindingPriority({ ruleId: 'missing_scope_note', severity: 'info' }, false)).toBe('INFO');

    const panel = renderFindingsAndFixes(report);
    expect(panel.textContent).toContain('Findings & Fixes');

    // No category filter strip clutter
    expect(panel.querySelector('.cat-strip')).toBeNull();

    // Exact warning count matches total warn findings across all 6 categories
    const totalWarnFindings = report.categories.reduce(
      (sum, c) => sum + c.findings.filter((f) => f.severity === 'warn').length,
      0,
    );
    expect(panel.querySelector('.section-head-badges')?.textContent).toContain(
      `${totalWarnFindings} warning`,
    );

    // Every warn rule is rendered in strict P0 -> P1 -> P2 order
    const items = Array.from(panel.querySelectorAll<HTMLLIElement>('.finding-fix-item'));
    const ruleIds = items.map((li) => li.dataset['ruleId']);
    expect(ruleIds).toContain('eval_in_proof_module');
    expect(ruleIds).toContain('missing_license');
    expect(ruleIds).toContain('missing_ci_build');

    const priorities = items.map((li) => li.dataset['priority']);
    const rankMap: Record<string, number> = { P0: 0, P1: 1, P2: 2 };
    for (let i = 1; i < priorities.length; i++) {
      expect(rankMap[priorities[i]!]!).toBeGreaterThanOrEqual(rankMap[priorities[i - 1]!]!);
    }

    // Each finding starts as a collapsed 1-line accordion with Why it matters + How to fix inside
    const accordions = Array.from(panel.querySelectorAll<HTMLDetailsElement>('.finding-accordion'));
    expect(accordions).toHaveLength(items.length);
    for (const acc of accordions) {
      expect(acc.open).toBe(false);
      expect(acc.textContent).toContain('Why it matters');
      expect(acc.textContent).toContain('How to fix');
    }

    // Expand all / Collapse all toggles every finding row
    const expandAllBtn = panel.querySelector<HTMLButtonElement>('.expand-all-findings-btn');
    expect(expandAllBtn).not.toBeNull();
    expandAllBtn!.click();
    expect(accordions.every((a) => a.open)).toBe(true);
    expect(expandAllBtn!.textContent).toBe('Collapse all');
    expandAllBtn!.click();
    expect(accordions.every((a) => !a.open)).toBe(true);
    expect(expandAllBtn!.textContent).toBe('Expand all');

    // Per-finding Copy for AI works even for previously unmapped rules (eval_in_proof_module)
    const evalItem = items.find((li) => li.dataset['ruleId'] === 'eval_in_proof_module')!;
    expect(evalItem.textContent).toContain('arbitrary compiled code during module elaboration');
    const copiedTexts: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copiedTexts.push(text);
        },
      },
    });
    evalItem.querySelector<HTMLButtonElement>('.copy-ai-item-btn')!.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(copiedTexts).toHaveLength(1);
    expect(copiedTexts[0]).toContain('eval_in_proof_module');
    expect(copiedTexts[0]).toContain('`Main.lean:2`');

    // Informational notes sit in a quiet collapsed drawer at the bottom with Why explanation
    const infoDrawer = panel.querySelector<HTMLDetailsElement>('.info-notes-drawer');
    expect(infoDrawer).not.toBeNull();
    expect(infoDrawer!.open).toBe(false);
    expect(infoDrawer!.textContent).toContain('Why:');
  });

  it('v2.11.0 UX: accurately badges Silver+KernelVerified, fixes trust line, removes Detected evidence tokens, and unifies Stage 2 kernel results into Findings & Fixes', () => {
    // 1. Static Silver repo with cryptographically verified ANRG clean-room kernel pass (like silsilatun/optimal_auction_lean)
    const silverSnap: RepoSnapshot = {
      sourceKind: 'github-public',
      owner: 'silsilatun',
      repo: 'optimal_auction_lean',
      commitSha: SHA_A,
      defaultBranch: 'main',
      defaultBranchHeadSha: SHA_A,
      allPaths: ['lean-toolchain', 'lakefile.toml', 'Main.lean', 'README.md'],
      files: {
        'lean-toolchain': 'leanprover/lean4:v4.20.0\n',
        'lakefile.toml': 'name = "auction"\ndefaultTargets = ["Main"]\n[[lean_lib]]\nname = "Main"\n',
        'Main.lean': 'theorem auction_opt : True := trivial\n#eval 1 + 1\n',
        'README.md': '# Optimal Auction\n',
      },
      githubLicenseSpdx: null,
    };

    const silverStatic = analyzeSnapshot(silverSnap, '2026-12-02T21:00:00Z');
    expect(silverStatic.summary.tier).toBe('Silver');

    const silverKernelPassed = applyDynamicAttestation(silverStatic, {
      source: 'worker-verified-cache',
      schemaVersion: 'cleansheet-dynamic.v2',
      verifierVersion: '2.1.0',
      commitSha: SHA_A,
      buildStatus: 'pass',
      buildPassed: true,
      builtModulesCount: 184,
      axiomClean: true,
      checkedTheorems: 750,
      standardAxiomsUsed: ['Classical.choice', 'Quot.sound', 'propext'],
      axiomProfile: 'Standard classical axioms (Classical.choice, Quot.sound, propext)',
      unexpectedAxioms: [],
      totalizationHazards: {
        count: 12,
        byConstruct: { 'HDiv.hDiv': 8, 'Real.sqrt': 4 },
        samples: [{ decl: 'ShiftedAuction.reserve', construct: 'Real.sqrt' }],
      },
      noncomputableStatements: {
        constantCount: 2,
        theoremCount: 3,
        constants: ['ShiftedAuction.alpha', 'ShiftedAuction.beta'],
        samples: [{ theorem: 'ShiftedAuction.main', constants: ['ShiftedAuction.alpha'] }],
      },
      wallTimeSec: 483.99,
      runnerEnvironment: 'github-hosted',
      verifiedWorkflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@refs/heads/main',
      checkRunUrl: 'https://github.com/ANRGUSC/cLEANsheet/actions/runs/46966298160',
    });

    const onOpenKernel = vi.fn();
    const scEl = renderScorecard(silverKernelPassed, {
      onAuditLatestHead: vi.fn(),
      onOpenKernelVerification: onOpenKernel,
    });

    // Comment 4: Must show green "✓ Build and axioms verified", NEVER "Self-Reported Dynamic Result"
    expect(scEl.querySelector('.banner-badges')?.textContent).toContain('✓ Build and axioms verified');
    expect(scEl.querySelector('.banner-badges')?.textContent).not.toContain('Self-Reported Dynamic Result');

    // Comment 1: Trust line must NOT claim "Static hygiene check only" when kernel verification ran
    const trustLine = scEl.querySelector('.trust-line')?.textContent ?? '';
    expect(trustLine).not.toContain('Static hygiene check only');
    expect(trustLine).toContain('Clean-room lake build & transitive axiom audit passed');

    // Comment 3: Confusing "Detected evidence:" tokens removed from Verdict Card
    expect(scEl.querySelector('.evidence-row')).toBeNull();
    expect(scEl.textContent).not.toContain('Detected evidence:');

    // Comment 2: Unified Findings & Fixes surfaces Stage 2 Kernel summary strip + Kernel Expr notes
    const summaryStrip = scEl.querySelector('#unified-kernel-summary');
    expect(summaryStrip).not.toBeNull();
    expect(summaryStrip?.className).toContain('is-pass');
    expect(summaryStrip?.textContent).toContain('184 modules');
    expect(summaryStrip?.textContent).toContain('750 theorems axiom-clean');
    summaryStrip?.querySelector<HTMLButtonElement>('.kernel-details-jump-btn')?.click();
    expect(onOpenKernel).toHaveBeenCalledTimes(1);

    const infoDrawer = scEl.querySelector<HTMLDetailsElement>('.info-notes-drawer');
    expect(infoDrawer?.textContent).toContain('KERNEL · INFO');
    expect(infoDrawer?.textContent).toContain('ShiftedAuction.reserve: Real.sqrt');
    expect(infoDrawer?.textContent).toContain('ShiftedAuction.main: ShiftedAuction.alpha');

    // Every .finding-item (including KERNEL · INFO rows) has a Copy button
    expect(scEl.querySelectorAll('.finding-item').length).toBe(
      scEl.querySelectorAll('.finding-copy-btn').length,
    );

    // 2. Static Gold repo with Stage 2 Kernel failure (missing default target) -> P0 Blocker right in Findings & Fixes, NEVER "All clear"
    const goldSnap: RepoSnapshot = {
      sourceKind: 'github-public',
      owner: 'example-lab',
      repo: 'no-default-target',
      commitSha: SHA_A,
      defaultBranch: 'main',
      defaultBranchHeadSha: SHA_A,
      allPaths: [
        'lean-toolchain',
        'lakefile.lean',
        'Main.lean',
        '.github/workflows/ci.yml',
        'README.md',
        'LICENSE',
      ],
      files: {
        'lean-toolchain': 'leanprover/lean4:v4.20.0\n',
        'lakefile.lean': 'import Lake\nopen Lake DSL\npackage Demo\nlean_lib Demo\n',
        'Main.lean': 'theorem ok : True := trivial\nexample : ∃ n : Nat, n = 0 := ⟨0, rfl⟩\n#print axioms ok\n',
        '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build\n',
        'README.md': '# Demo\n| Paper | Lean |\n| :--- | :--- |\n| Thm 1 | `ok` |\nAI disclosure: none.\n',
        LICENSE: 'MIT\n',
      },
    };
    const goldStatic = analyzeSnapshot(goldSnap, '2026-12-02T21:00:00Z');
    expect(goldStatic.summary.tier).toBe('Gold');

    const goldKernelFailed = applyDynamicAttestation(goldStatic, {
      source: 'worker-verified-cache',
      schemaVersion: 'cleansheet-dynamic.v2',
      verifierVersion: '2.1.0',
      commitSha: SHA_A,
      buildStatus: 'fail_no_default_target',
      buildPassed: false,
      builtModulesCount: 0,
      declaredLibs: ['Demo'],
      fallbackBuild: { targets: ['Demo'], passed: true, builtModulesCount: 3, wallTimeSec: 8.1 },
      axiomClean: true,
      auditedViaFallback: true,
      checkedTheorems: 10,
      unexpectedAxioms: [],
      runnerEnvironment: 'github-hosted',
      verifiedWorkflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@refs/heads/main',
    });

    const failSc = renderScorecard(goldKernelFailed, {
      onAuditLatestHead: vi.fn(),
      onOpenKernelVerification: vi.fn(),
    });
    expect(failSc.querySelector('.banner-badges')?.textContent).toContain('Missing Default Target');
    expect(failSc.querySelector('.trust-line')?.textContent).not.toContain('Static hygiene check only');
    const findingsCard = failSc.querySelector('.findings-fixes-card')!;
    expect(findingsCard.querySelector('.section-head-badges')?.textContent).toContain('1 blocker');
    expect(findingsCard.querySelector('.section-head-badges')?.textContent).not.toContain('All clear');
    expect(findingsCard.querySelector('#unified-kernel-summary')?.className).toContain('is-fail');
    const kernelItem = findingsCard.querySelector<HTMLLIElement>('[data-rule-id="dynamic_missing_default_target"]');
    expect(kernelItem).not.toBeNull();
    expect(kernelItem?.textContent).toContain('Stage 2 · Kernel');
    expect(kernelItem?.textContent).toContain('@[default_target]');

    // 3. Rejected verificationEvidence must render as failed (never "Self-Reported" or "passed") in stepper, handoff, and panel
    const rejectedReport = applyDynamicAttestation(goldStatic, {
      source: 'worker-verified-cache',
      schemaVersion: 'cleansheet-dynamic.v2',
      verifierVersion: '2.2.0',
      commitSha: SHA_A,
      buildStatus: 'pass',
      buildPassed: true,
      axiomClean: true,
      checkedTheorems: 1,
      unexpectedAxioms: [],
      runnerEnvironment: 'github-hosted',
      verifiedWorkflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@refs/heads/main',
      verificationEvidence: {
        commitSha: SHA_A,
        cacheIdentity: 'd'.repeat(64),
        targets: ['ok'],
        sha256: 'a'.repeat(64),
        proofReplay: { status: 'rejected', detail: 'type mismatch' },
        axiomPolicy: { status: 'inconclusive' },
        sourceReplay: { status: 'single_run', outcomes: [] },
        secondChecker: { status: 'not_requested' },
        statementComparison: { status: 'not_requested' },
        packet: [],
        assumptions: [],
        constructionUses: [],
        omissions: [],
      },
    });
    const tabsEl = renderWorkspaceTabs(rejectedReport, 'static', { busy: false } as never, vi.fn());
    expect(tabsEl.textContent).toContain('Check Failed');
    expect(tabsEl.textContent).not.toContain('Self-Reported');
    const handoffEl = renderStaticHandoffCard(rejectedReport, { busy: false } as never, vi.fn());
    expect(handoffEl.textContent).toContain('Dynamic Kernel Check Reported Failures');
    expect(handoffEl.textContent).not.toContain('Self-Reported');
  });

  it('keeps legacy headline fallback for saved Rubric 1.0.0 scorecards and renders specific guidance for package assumptions', () => {
    const snap: RepoSnapshot = {
      sourceKind: 'github-public',
      owner: 'org',
      repo: 'legacy-gold',
      commitSha: SHA_A,
      allPaths: [
        'lean-toolchain',
        'lakefile.toml',
        'lake-manifest.json',
        '.github/workflows/ci.yml',
        'Main.lean',
        'formalization.yaml',
      ],
      files: {
        'lean-toolchain': 'leanprover/lean4:v4.36.0\n',
        'lakefile.toml': 'name = "legacy"\ndefaultTargets = ["Main"]\n[[lean_lib]]\nname = "Main"\n',
        'lake-manifest.json': JSON.stringify({ packages: [] }),
        '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build\n',
        'Main.lean': 'theorem ok : True := trivial\n',
        'formalization.yaml': 'status:\n  axioms: [propext, Extra.assumption]\n',
      },
    };
    const report = analyzeSnapshot(snap, '2026-12-05T00:00:00Z');
    const panel = renderFindingsAndFixes(report);
    const assumptionItem = panel.querySelector<HTMLLIElement>('[data-rule-id="author_reported_axioms"]');
    expect(assumptionItem?.dataset['priority']).toBe('P1');
    expect(assumptionItem?.textContent).toContain('formalization.yaml');
    expect(assumptionItem?.textContent).not.toContain('This static hygiene rule flags patterns');

    const legacySaved: ScorecardReportV1 = {
      ...report,
      rubricVersion: '1.0.0',
      summary: {
        ...report.summary,
        decisionReasons: undefined,
      },
    };
    const legacyCard = renderScorecard(legacySaved, { onAuditLatestHead: vi.fn() });
    const headline = legacyCard.querySelector('.verdict-headline')?.textContent ?? '';
    expect(headline).toContain('Silver');
    expect(headline).not.toContain('predates recorded grading reasons');
  });
});
