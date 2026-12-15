import { rejectedCheck } from '../../core/dynamic/evidence';
import {
  buildIssueReportUrl,
  evaluateStaticPreGate,
  coverageSummary,
  theoremCoverage,
  describeVerification,
  formatAxiomProfile,
  isCryptographicallyVerifiedAttestation,
  isTrustedRunnerProvenance,
  TOOL_META,
  type DynamicAttestationV2,
  type ScorecardReportV1,
} from '../../core';
import type { DynamicJobPhase } from '../../github/dynamic-bridge';
import { copyToClipboard, flashButtonLabel, h } from '../dom';

export type DynamicRunnerMethod = 'cloud' | 'fork' | 'cli';
export type WorkspaceTab = 'static' | 'kernel';

export interface GitHubOAuthSession {
  sessionToken: string;
  login: string;
  expiresAt?: string;
}

export interface InFlightDynamicJob {
  method: 'cloud' | 'fork';
  startedAtMs: number;
  actionsUrl?: string;
  forkRepo?: string;
  recoveredFromReload?: boolean;
  /** Real-time phase pushed by GitHub Actions -> Cloudflare Worker KV (when available). */
  livePhase?: DynamicJobPhase;
  livePhaseMessage?: string;
  livePhaseUpdatedAt?: string;
  liveBuildPassed?: boolean;
}

export interface DynamicPanelState {
  open?: boolean;
  busy: boolean;
  workerConfigured: boolean;
  selectedMethod?: DynamicRunnerMethod;
  oauthSession?: GitHubOAuthSession;
  passcodeOpen?: boolean;
  altMethodsOpen?: boolean;
  rerunOpen?: boolean;
  passcode: string;
  oauthToken: string;
  forkRepo: string;
  forkPat: string;
  statusMessage?: string;
  statusCode?: string;
  statusKind?: 'info' | 'warn' | 'error' | 'success';
  queuedActionsUrl?: string;
  highlightFallback?: 'reviewer-fork' | 'local-cli';
  uploadedFileSha256?: string;
  inFlight?: InFlightDynamicJob;
  pollCountdownSec?: number;
}

export interface DynamicPanelCallbacks {
  onToggleOpen?: (open: boolean) => void;
  onChangeState: (patch: Partial<DynamicPanelState>, rerender?: boolean) => void;
  onSwitchToStaticTab?: () => void;
  onSignInGithub?: () => void;
  onSignOutGithub?: () => void;
  onDispatchPublicPool: (mode?: 'oauth' | 'passcode') => void;
  onDispatchReviewerFork: () => void;
  onCheckGithubAttestations: (attestationRepo?: string) => void;
  onPollNow?: () => void;
  onDismissInFlight?: () => void;
  onUploadDynamicJson: (file: File) => void;
  onClearDynamicAttestation: () => void;
}

export function formatElapsedTime(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
}

/**
 * Estimates the current clean-room runner phase from elapsed seconds so users
 * have calm, transparent expectations during an asynchronous 2–5 min GitHub Actions build.
 */
export function estimateAsyncPhaseIndex(elapsedSec: number): number {
  if (elapsedSec < 20) return 0; // Queued on runner
  if (elapsedSec < 65) return 1; // Cache & pinned dependency prep
  if (elapsedSec < 180) return 2; // Offline lake build (--network=none)
  return 3; // Axiom audit & Sigstore attestation
}

export function resolveAsyncPhase(
  job: InFlightDynamicJob,
  elapsedSec: number,
): { index: number; isLive: boolean; detail: string } {
  const livePhaseMap: Partial<Record<DynamicJobPhase, number>> = {
    queued: 0,
    cache_prep: 1,
    offline_build: 2,
    attesting: 3,
  };
  if (job.livePhase && job.livePhase in livePhaseMap) {
    const idx = livePhaseMap[job.livePhase] ?? 0;
    const base = ASYNC_PHASES[idx] ?? ASYNC_PHASES[0];
    return {
      index: idx,
      isLive: true,
      detail: job.livePhaseMessage?.trim() || base.detail,
    };
  }
  const idx = estimateAsyncPhaseIndex(elapsedSec);
  const base = ASYNC_PHASES[idx] ?? ASYNC_PHASES[0];
  return {
    index: idx,
    isLive: false,
    detail: base.detail,
  };
}

const ASYNC_PHASES = [
  { label: '1. Queued', detail: 'Assigning isolated GitHub runner' },
  { label: '2. Cache Prep', detail: 'Fetching pinned deps & Mathlib .olean' },
  { label: '3. Offline Build', detail: 'lake build (--network=none)' },
  { label: '4. Axiom & Sign', detail: 'Lean.collectAxioms + Sigstore OIDC' },
] as const;

export function resolveSelectedMethod(
  report: ScorecardReportV1,
  state: DynamicPanelState,
): DynamicRunnerMethod {
  const isGithubPublic = report.target.sourceKind === 'github-public';
  if (!isGithubPublic) return 'cli';
  if (state.selectedMethod) return state.selectedMethod;

  const preGate = evaluateStaticPreGate(report);
  if (state.highlightFallback === 'reviewer-fork' || preGate.exceedsCompactCeiling) {
    return 'fork';
  }
  if (!state.workerConfigured || !preGate.eligible) {
    return preGate.exceedsCompactCeiling ? 'fork' : 'cli';
  }
  return 'cloud';
}

function buildLocalCliCommand(report: ScorecardReportV1): string {
  const { target } = report;
  const subdirArg = target.subdir ? ` --subdir "${target.subdir}"` : '';
  if (target.sourceKind === 'local-zip') {
    return `node dist-cli/cleansheet-cli.mjs verify /path/to/extracted-repo${subdirArg} --out cleansheet-dynamic.v2.json`;
  }
  return [
    `git clone https://github.com/${target.owner}/${target.repo}.git /tmp/target-repo`,
    `git -C /tmp/target-repo checkout ${target.commitSha}`,
    `node dist-cli/cleansheet-cli.mjs verify /tmp/target-repo --owner ${target.owner} --repo ${target.repo} --commit-sha ${target.commitSha}${subdirArg} --out cleansheet-dynamic.v2.json`,
  ].join(' && ');
}

/**
 * Renders the Unified 2-Step Certification Stepper (`1. Static Hygiene → 2. Kernel Verification → Verified Gold`)
 * directly below the Verdict Card. Serves as both the "do both" progress guide and the view switcher.
 */
export function renderWorkspaceTabs(
  report: ScorecardReportV1,
  activeTab: WorkspaceTab,
  state: DynamicPanelState,
  onSelectTab: (tab: WorkspaceTab) => void,
): HTMLElement {
  const failCount = report.categories.reduce(
    (acc, c) => acc + c.findings.filter((f) => f.severity === 'fail').length,
    0,
  );
  const warnCount = report.categories.reduce(
    (acc, c) => acc + c.findings.filter((f) => f.severity === 'warn').length,
    0,
  );

  let staticPillText = '6/6 Pass';
  let staticPillClass = 'status-pass';
  let staticStepState: 'pass' | 'warn' | 'fail' = 'pass';
  let staticStepIcon = '✓';
  if (failCount > 0) {
    staticPillText = `${failCount} blocker${failCount === 1 ? '' : 's'}`;
    staticPillClass = 'status-fail';
    staticStepState = 'fail';
    staticStepIcon = '✗';
  } else if (warnCount > 0) {
    staticPillText = `${warnCount} warning${warnCount === 1 ? '' : 's'}`;
    staticPillClass = 'status-warn';
    staticStepState = 'warn';
    staticStepIcon = '!';
  } else if (report.summary.incompleteScan) {
    staticPillText = 'Incomplete';
    staticPillClass = 'status-warn';
    staticStepState = 'warn';
    staticStepIcon = '!';
  }

  const preGate = evaluateStaticPreGate(report);
  const att = report.dynamicAttestation;
  const isVerified = report.summary.verificationScope === 'dynamic-verified';
  const isGithubPublic = report.target.sourceKind === 'github-public';

  let kernelPillEl: HTMLElement;
  let kernelStepState: 'pass' | 'warn' | 'fail' | 'running' | 'todo' = 'todo';
  let kernelStepIcon = '2';

  if (isVerified) {
    kernelPillEl = h('span', { className: 'status-pill status-pass' }, '✓ Verified');
    kernelStepState = 'pass';
    kernelStepIcon = '✓';
  } else if (state.inFlight) {
    const elapsedSec = Math.max(0, Math.floor((Date.now() - state.inFlight.startedAtMs) / 1000));
    kernelPillEl = h(
      'span',
      { className: 'status-pill status-info' },
      h('span', { className: 'live-dot', ariaHidden: 'true' }),
      h('span', { dataset: { liveTabElapsed: 'true' } }, formatElapsedTime(elapsedSec)),
    );
    kernelStepState = 'running';
    kernelStepIcon = '●';
  } else if (att) {
    const failed = !att.buildPassed || !att.axiomClean || rejectedCheck(att.verificationEvidence);
    const trustedPass =
      !failed && isCryptographicallyVerifiedAttestation(att, report.target);
    if (failed) {
      kernelPillEl = h(
        'span',
        { className: 'status-pill status-fail' },
        att.buildStatus === 'fail_no_default_target' ? 'Missing Target' : 'Check Failed',
      );
      kernelStepState = 'fail';
      kernelStepIcon = '✗';
    } else if (trustedPass) {
      kernelPillEl = h('span', { className: 'status-pill status-pass' }, '✓ Kernel Pass');
      kernelStepState = 'pass';
      kernelStepIcon = '✓';
    } else {
      kernelPillEl = h('span', { className: 'status-pill status-warn' }, 'Self-Reported');
      kernelStepState = 'warn';
      kernelStepIcon = '!';
    }
  } else if (!isGithubPublic) {
    kernelPillEl = h('span', { className: 'status-pill status-muted' }, 'Local CLI');
  } else if (preGate.exceedsCompactCeiling) {
    kernelPillEl = h('span', { className: 'status-pill status-warn' }, 'Fork / CLI');
  } else if (!preGate.eligible) {
    kernelPillEl = h('span', { className: 'status-pill status-muted' }, 'Fix Step 1 first');
  } else {
    kernelPillEl = h('span', { className: 'status-pill status-warn' }, 'Next Step →');
  }

  // Concise single-line "Do Both" certification guide header
  let guideText: string;
  if (isVerified) {
    guideText = 'Both steps complete — cLEANsheet Verified Gold achieved.';
  } else if (state.inFlight) {
    guideText = state.inFlight.recoveredFromReload
      ? 'Step 2 resumed after reload — safe to browse Step 1 while the clean-room build finishes.'
      : 'Step 2 running in isolated sandbox — safe to browse Step 1 or reload this tab.';
  } else if (att && (!att.buildPassed || !att.axiomClean || rejectedCheck(att.verificationEvidence))) {
    guideText =
      'Complete both steps for Verified Gold — inspect Step 2 issues below, fix, and re-run.';
  } else if (att && report.summary.tier !== 'Gold') {
    guideText = 'Step 2 kernel build passed — resolve remaining Step 1 items to earn Verified Gold.';
  } else if (att) {
    guideText =
      'Use Shared Cloud for a verified scorecard. Verify fork artifacts separately with the GitHub CLI.';
  } else if (report.summary.tier === 'Gold') {
    guideText =
      '1 of 2 steps complete — run Step 2 (offline build + axiom audit) to earn Verified Gold.';
  } else {
    guideText =
      'Road to Verified Gold — complete both steps: resolve Step 1 items first, then run Step 2.';
  }

  const showQuickStep2Cta =
    activeTab === 'static' && !isVerified && !att && !state.inFlight && report.summary.tier === 'Gold';

  return h(
    'section',
    {
      className: `card cert-stepper${isVerified ? ' is-verified' : ''}`,
      id: 'cert-stepper',
      ariaLabel: 'Two-Step Certification Progress',
    },
    h(
      'div',
      { className: 'cert-stepper-head' },
      h('span', { className: 'cert-stepper-guide' }, guideText),
      showQuickStep2Cta
        ? h(
            'button',
            {
              id: 'verdict-upgrade-gold-btn',
              className: 'btn btn-small btn-primary',
              type: 'button',
              onClick: () => onSelectTab('kernel'),
            },
            'Continue to Step 2 →',
          )
        : null,
    ),
    h(
      'div',
      { className: 'workspace-tabs', role: 'tablist', ariaLabel: 'Scorecard Workspace Views' },
      h(
        'button',
        {
          id: 'tab-static-hygiene',
          className: `ws-tab${activeTab === 'static' ? ' active' : ''}`,
          type: 'button',
          role: 'tab',
          ariaSelected: activeTab === 'static' ? 'true' : 'false',
          onClick: () => onSelectTab('static'),
        },
        h('span', { className: `step-circle step-${staticStepState}`, ariaHidden: 'true' }, staticStepIcon),
        h(
          'span',
          { className: 'ws-tab-left' },
          h('span', { className: 'ws-tab-title' }, '1. Static Hygiene'),
          h(
            'span',
            { className: 'ws-tab-sub' },
            att ? 'Unified findings & fixes (both stages)' : '6 deterministic source checks',
          ),
        ),
        h('span', { className: `status-pill ${staticPillClass}` }, staticPillText),
      ),
      h('span', { className: 'stepper-arrow', ariaHidden: 'true' }, '→'),
      h(
        'button',
        {
          id: 'tab-kernel-verification',
          className: `ws-tab${activeTab === 'kernel' ? ' active' : ''}`,
          type: 'button',
          role: 'tab',
          ariaSelected: activeTab === 'kernel' ? 'true' : 'false',
          onClick: () => onSelectTab('kernel'),
        },
        h('span', { className: `step-circle step-${kernelStepState}`, ariaHidden: 'true' }, kernelStepIcon),
        h(
          'span',
          { className: 'ws-tab-left' },
          h('span', { className: 'ws-tab-title' }, '2. Kernel Verification'),
          h(
            'span',
            { className: 'ws-tab-sub' },
            att ? 'Full kernel report, logs & re-run' : 'Offline lake build + axiom audit',
          ),
        ),
        kernelPillEl,
      ),
      h('span', { className: 'stepper-arrow stepper-goal-arrow', ariaHidden: 'true' }, '→'),
      h(
        'div',
        {
          className: `stepper-goal${isVerified ? ' is-achieved' : ''}`,
          title: 'Awarded when both Step 1 (Static Gold) and Step 2 (trusted build and axiom audit) pass',
        },
        h('span', { className: 'stepper-goal-star', ariaHidden: 'true' }, isVerified ? '★' : '☆'),
        h('span', { className: 'stepper-goal-label' }, 'Verified Gold'),
      ),
    ),
  );
}

/**
 * Renders the gentle hand-off card at the bottom of Tab 1 (Static Hygiene),
 * guiding the user smoothly into Tab 2 without interrupting static triage.
 */
export function renderStaticHandoffCard(
  report: ScorecardReportV1,
  state: DynamicPanelState,
  onOpenKernelTab: () => void,
): HTMLElement {
  const preGate = evaluateStaticPreGate(report);
  const att = report.dynamicAttestation;
  const isVerified = report.summary.verificationScope === 'dynamic-verified';
  const isGithubPublic = report.target.sourceKind === 'github-public';

  if (isVerified) {
    const thms = att?.checkedTheorems ?? report.summary.theoremCount;
    return h(
      'section',
      { className: 'handoff-card is-verified', ariaLabel: 'Kernel Verification Status' },
      h(
        'div',
        { className: 'handoff-text' },
        h('strong', null, '✓ Clean-Room Kernel Verification Complete (Verified Gold)'),
        h(
          'span',
          { className: 'handoff-sub' },
          `${thms} theorems compiled offline with zero non-standard axioms · ${att ? describeVerification(att) : ''}`,
        ),
      ),
      h(
        'button',
        {
          className: 'btn btn-small btn-secondary',
          type: 'button',
          onClick: onOpenKernelTab,
        },
        'View Kernel Proof →',
      ),
    );
  }

  if (state.inFlight) {
    const elapsedSec = Math.max(0, Math.floor((Date.now() - state.inFlight.startedAtMs) / 1000));
    const resolved = resolveAsyncPhase(state.inFlight, elapsedSec);
    const phase = ASYNC_PHASES[resolved.index] ?? ASYNC_PHASES[0];
    const stagePrefix = resolved.isLive ? 'Live stage' : 'Est. stage';
    return h(
      'section',
      { className: 'handoff-card is-running', ariaLabel: 'Kernel Verification Progress' },
      h(
        'div',
        { className: 'handoff-text' },
        h(
          'strong',
          { className: 'handoff-live-title' },
          h('span', { className: 'live-dot', ariaHidden: 'true' }),
          'Clean-Room Kernel Verification Running (',
          h('span', { dataset: { liveElapsed: 'true' } }, formatElapsedTime(elapsedSec)),
          ')',
        ),
        h(
          'span',
          { className: 'handoff-sub' },
          state.inFlight.recoveredFromReload
            ? `Resumed after reload · ${stagePrefix}: ${phase.label}. Safe to browse static findings while it finishes.`
            : `${stagePrefix}: ${phase.label}. Safe to browse static findings or reload this tab while it finishes.`,
        ),
      ),
      h(
        'button',
        {
          className: 'btn btn-small btn-secondary',
          type: 'button',
          onClick: onOpenKernelTab,
        },
        'Watch Live Progress →',
      ),
    );
  }

  if (att) {
    const failed = !att.buildPassed || !att.axiomClean || rejectedCheck(att.verificationEvidence);
    const cryptoVerified =
      !failed && isCryptographicallyVerifiedAttestation(att, report.target);
    return h(
      'section',
      {
        className: `handoff-card ${cryptoVerified ? 'is-verified' : failed ? 'is-muted' : ''}`,
        ariaLabel: 'Kernel Verification Result',
      },
      h(
        'div',
        { className: 'handoff-text' },
        h(
          'strong',
          null,
          failed
            ? 'Dynamic Kernel Check Reported Failures'
            : cryptoVerified
              ? '✓ Clean-Room Kernel Verification Passed'
              : 'Self-Reported Dynamic Result Loaded',
        ),
        h(
          'span',
          { className: 'handoff-sub' },
          failed
            ? 'Open Kernel Verification to inspect build errors or non-standard axioms.'
            : cryptoVerified
              ? `${att.checkedTheorems} theorems compiled offline with zero non-standard axioms — resolve Static Hygiene items to earn Verified Gold.`
              : 'Open Kernel Verification to inspect theorem metrics or run Sigstore-attested verification.',
        ),
      ),
      h(
        'button',
        {
          className: 'btn btn-small btn-secondary',
          type: 'button',
          onClick: onOpenKernelTab,
        },
        'Inspect Kernel Results →',
      ),
    );
  }

  if (!isGithubPublic) {
    return h(
      'section',
      { className: 'handoff-card is-muted', ariaLabel: 'Optional Local Kernel Verification' },
      h(
        'div',
        { className: 'handoff-text' },
        h('strong', null, 'Optional: Run Offline Kernel Verification Locally'),
        h(
          'span',
          { className: 'handoff-sub' },
          'Local .zip archives stay strictly in your browser. Open Kernel Verification for the offline Docker CLI command and JSON upload.',
        ),
      ),
      h(
        'button',
        {
          className: 'btn btn-small btn-ghost',
          type: 'button',
          onClick: onOpenKernelTab,
        },
        'Open Local CLI & Upload →',
      ),
    );
  }

  if (!preGate.eligible && !preGate.exceedsCompactCeiling) {
    return h(
      'section',
      { className: 'handoff-card is-muted', ariaLabel: 'Next Step: Kernel Verification' },
      h(
        'div',
        { className: 'handoff-text' },
        h('strong', null, 'Next Stage: Clean-Room Kernel Verification'),
        h(
          'span',
          { className: 'handoff-sub' },
          'Resolve the static blockers above first, then run an offline lake build + axiom check to upgrade to Verified Gold (or test locally via Docker CLI).',
        ),
      ),
      h(
        'button',
        {
          className: 'btn btn-small btn-ghost',
          type: 'button',
          onClick: onOpenKernelTab,
        },
        'Kernel Verification →',
      ),
    );
  }

  return h(
    'section',
    { className: 'handoff-card', ariaLabel: 'Next Step: Kernel Verification' },
    h(
      'div',
      { className: 'handoff-text' },
      h(
        'strong',
        null,
        preGate.exceedsCompactCeiling
          ? 'Stage 1 Complete — Unlock Our Highest Certification: Verified Gold'
          : 'Stage 1 Complete — Next Step: Earn cLEANsheet Verified Gold',
      ),
      h(
        'span',
        { className: 'handoff-sub' },
        preGate.exceedsCompactCeiling
          ? 'For repos over 15k LoC, run Stage 2 on your own fork and verify its signed artifact with the GitHub CLI.'
          : 'Static Gold checks source hygiene only. Complete Stage 2 (~2–5 min) to prove offline lake build + zero hidden axioms and earn our highest Verified Gold badge.',
      ),
    ),
    h(
      'button',
      {
        className: 'btn btn-small btn-primary',
        type: 'button',
        onClick: onOpenKernelTab,
      },
      'Continue to Stage 2: Verified Gold →',
    ),
  );
}

type DynamicCheckStatus = 'Pass' | 'Warn' | 'Fail' | 'Info' | 'Skipped';

interface DynamicCheckRow {
  id: string;
  title: string;
  status: DynamicCheckStatus;
  summary: string;
  defaultOpen: boolean;
  body: Array<HTMLElement | string | null>;
}

function dynamicStatusClass(status: DynamicCheckStatus): string {
  if (status === 'Pass') return 'status-pass';
  if (status === 'Warn') return 'status-warn';
  if (status === 'Fail') return 'status-fail';
  if (status === 'Info') return 'status-info';
  return 'status-muted';
}

function hasNonStandardAxiomFindings(att: DynamicAttestationV2): boolean {
  return Boolean(
    att.unexpectedAxioms.length > 0 ||
      att.sorryAxDetected ||
      att.ofReduceBoolDetected ||
      att.trustCompilerDetected,
  );
}

function inferPrimaryLibName(report: ScorecardReportV1, att: DynamicAttestationV2): string {
  const fromAtt = att.declaredLibs?.[0] ?? att.fallbackBuild?.targets?.[0];
  if (fromAtt) return fromAtt;
  const errText = att.axiomCheckError ?? att.errorSummary ?? '';
  const m = /unknown module prefix '([^']+)'/.exec(errText);
  if (m?.[1]) return m[1];
  return report.target.repo.replace(/[^A-Za-z0-9_]/g, '') || 'Main';
}

function buildDefaultTargetFixSnippet(primaryLib: string): string {
  return `-- In lakefile.lean:\n@[default_target]\nlean_lib ${primaryLib}\n\n# Or in lakefile.toml:\ndefaultTargets = ["${primaryLib}"]`;
}

function renderFixBox(title: string, explanation: string, snippet?: string): HTMLElement {
  let copyBtn: HTMLButtonElement | null = null;
  if (snippet) {
    copyBtn = h(
      'button',
      {
        className: 'btn btn-small btn-secondary',
        type: 'button',
        onClick: async () => {
          if (copyBtn && (await copyToClipboard(snippet))) {
            flashButtonLabel(copyBtn, 'Copied!');
          }
        },
      },
      'Copy fix',
    );
  }
  return h(
    'div',
    { className: 'dynamic-fix-box' },
    h(
      'div',
      { className: 'dynamic-fix-head' },
      h('strong', null, `How to improve: ${title}`),
      copyBtn,
    ),
    h('p', { className: 'dynamic-fix-desc' }, explanation),
    snippet ? h('pre', { className: 'template-code dynamic-fix-pre' }, snippet) : null,
  );
}

function buildDynamicHeadline(
  report: ScorecardReportV1,
  att: DynamicAttestationV2,
  upgradedGold: boolean,
  trustedProvenance: boolean,
): string {
  const shortSha = report.target.commitSha.slice(0, 7);
  if (rejectedCheck(att.verificationEvidence)) {
    return 'A separate verification check failed. Expand its result for the affected targets and evidence.';
  } else if (upgradedGold) {
    return `Offline lake build passed and ${att.checkedTheorems} theorem${att.checkedTheorems === 1 ? '' : 's'} verified with standard axioms only — permanently cached for ${shortSha}.`;
  }
  if (att.buildStatus === 'fail_no_default_target') {
    const fb = att.fallbackBuild;
    if (fb?.passed && att.axiomClean) {
      return `Bare lake build compiled 0 modules (missing default target), blocking Verified Gold — however, fallback build (${fb.targets.join(', ')}) succeeded offline and verified ${att.checkedTheorems} theorem${att.checkedTheorems === 1 ? '' : 's'} with standard axioms only.`;
    }
    if (fb && !fb.passed) {
      return `Bare lake build compiled 0 modules (missing default target), and fallback build (${fb.targets.join(', ')}) also failed.`;
    }
    return 'Bare lake build exited 0 without compiling any .olean modules (missing @[default_target] or defaultTargets).';
  }
  if (!att.buildPassed) {
    return `Clean-room offline build failed (${att.buildStatus ?? 'error'}) — expand the failing check below for diagnosis and fix steps.`;
  }
  if (!att.axiomClean) {
    if (hasNonStandardAxiomFindings(att)) {
      return `Offline build passed, but Lean.collectAxioms detected non-standard or soundness-bypass axioms.`;
    }
    return `Offline build exited 0, but the axiom audit could not run (0 theorems audited — likely missing default build target).`;
  }
  if (trustedProvenance && report.summary.tier !== 'Gold') {
    return `Clean-room build and axiom audit passed (${att.checkedTheorems} theorems), but Verified Gold also requires Stage 1 Static Gold.`;
  }
  return `Build and axiom audit passed (${att.checkedTheorems} theorems) from a self-reported result — use Shared Cloud for Verified Gold.`;
}

function renderDynamicCheckRow(row: DynamicCheckRow): HTMLElement {
  return h(
    'details',
    {
      className: 'cat-row dynamic-check-row',
      open: row.defaultOpen,
      dataset: { dynamicCheck: row.id },
    },
    h(
      'summary',
      { className: 'cat-summary' },
      h(
        'div',
        { className: 'cat-summary-left' },
        h('span', { className: `status-pill ${dynamicStatusClass(row.status)}` }, row.status),
        h('span', { className: 'cat-name' }, row.title),
      ),
      h('span', { className: 'cat-counts' }, `${row.summary} ▾`),
    ),
    h('div', { className: 'cat-body dynamic-check-body' }, ...row.body),
  );
}

function renderAttestationSummary(
  report: ScorecardReportV1,
  att: DynamicAttestationV2,
  cb: DynamicPanelCallbacks,
): HTMLElement {
  const shaMatches = att.commitSha.toLowerCase() === report.target.commitSha.toLowerCase();
  const trustedProvenance = isTrustedRunnerProvenance(att, report.target);
  const cryptoVerified = isCryptographicallyVerifiedAttestation(att, report.target);
  const upgradedGold = report.summary.verificationScope === 'dynamic-verified';
  const nonStdAxioms = hasNonStandardAxiomFindings(att);
  const primaryLib = inferPrimaryLibName(report, att);

  let badgeText = 'Self-Reported Dynamic Result';
  let badgeClass = 'status-warn';
  if (rejectedCheck(att.verificationEvidence)) {
    badgeText = 'Verification failed';
    badgeClass = 'status-fail';
  } else if (upgradedGold) {
    badgeText = `Verified Gold (${describeVerification(att)})`;
    badgeClass = 'status-pass';
  } else if (att.buildStatus === 'fail_no_default_target') {
    badgeText = 'Missing Default Target';
    badgeClass = 'status-fail';
  } else if (!att.buildPassed) {
    badgeText = 'Clean-Room Build Failed';
    badgeClass = 'status-fail';
  } else if (!att.axiomClean) {
    badgeText = nonStdAxioms ? 'Non-Standard Axioms Detected' : 'Axiom Audit Error';
    badgeClass = 'status-fail';
  } else if (cryptoVerified) {
    badgeText = 'Verified build and axiom audit (Static < Gold)';
    badgeClass = 'status-pass';
  }

  const actionLinkUrl = att.attestationUrl || att.checkRunUrl;
  const wallStr = att.wallTimeSec !== undefined ? `${att.wallTimeSec.toFixed(1)}s` : undefined;

  // --- Row 1: Offline Build (--network=none) ---
  const buildBody: Array<HTMLElement | string | null> = [];
  let buildSummary = att.buildPassed
    ? `Pass${wallStr ? ` · ${wallStr}` : ''}${att.builtModulesCount ? ` · ${att.builtModulesCount} modules` : ''}`
    : `Fail (${att.buildStatus ?? 'error'}${wallStr ? ` · ${wallStr}` : ''})`;

  if (att.buildPassed) {
    buildBody.push(
      h(
        'p',
        { className: 'clean-note' },
        `\`lake build\` succeeded from scratch inside an isolated --network=none container${wallStr ? ` in ${wallStr}` : ''}${att.builtModulesCount ? ` (${att.builtModulesCount} compiled .olean module${att.builtModulesCount === 1 ? '' : 's'})` : ''}.`,
      ),
    );
  } else if (att.buildStatus === 'fail_no_default_target') {
    buildSummary = '0 modules built (missing default target)';
    buildBody.push(
      h(
        'p',
        { className: 'dynamic-check-note' },
        'Bare `lake build` exited 0 without compiling any `.olean` modules. Reviewers following standard `lake build` instructions compile nothing unless a default target is declared.',
      ),
    );
    if (att.fallbackBuild) {
      const fb = att.fallbackBuild;
      const fbTargets = fb.targets.join(' ');
      const fbTime = fb.wallTimeSec !== undefined ? ` in ${fb.wallTimeSec.toFixed(1)}s` : '';
      buildBody.push(
        h(
          'div',
          { className: `callout ${fb.passed ? 'callout-pass' : 'callout-error'} dynamic-fallback-callout` },
          fb.passed
            ? `Permissive fallback analysis: \`lake build ${fbTargets}\` succeeded offline${fbTime} (${fb.builtModulesCount ?? 0} module${fb.builtModulesCount === 1 ? '' : 's'} compiled) — your Lean proofs compile cleanly once targeted.`
            : `Permissive fallback analysis: \`lake build ${fbTargets}\` also failed (exit ${fb.exitCode ?? 1}${fbTime}). Fix both the missing default target and the compilation error.`,
        ),
      );
    }
    buildBody.push(
      renderFixBox(
        `Declare \`${primaryLib}\` as a default Lake target`,
        'Mark your main library with `@[default_target]` (in `lakefile.lean`) or `defaultTargets` (in `lakefile.toml`), commit, and re-run Stage 2 to unlock Verified Gold.',
        buildDefaultTargetFixSnippet(primaryLib),
      ),
    );
  } else if (att.buildStatus === 'fail_missing_local_dep') {
    buildSummary = 'Missing or escaping local dependency';
    buildBody.push(
      renderFixBox(
        'Bundle or pin local path dependencies',
        'Replace `../` path dependencies in `lakefile.*` / `lake-manifest.json` with pinned Git dependencies or move the package inside this repository.',
      ),
    );
  } else if (att.buildStatus === 'fail_network_dep') {
    buildSummary = 'Unpinned network dependency';
    buildBody.push(
      renderFixBox(
        'Commit a complete `lake-manifest.json`',
        'Run `lake update` locally and commit `lake-manifest.json` so all dependencies can be pre-fetched before the offline `--network=none` build.',
      ),
    );
  } else if (att.buildStatus === 'timeout') {
    buildSummary = `Timed out${wallStr ? ` (${wallStr})` : ''}`;
    buildBody.push(
      renderFixBox(
        'Stay within the 12-minute shared runner budget',
        'Ensure `lake-manifest.json` matches an official Mathlib release so `.olean` caches hit, or run via Your Own GitHub Fork / Local Docker CLI.',
      ),
    );
  } else {
    buildBody.push(
      renderFixBox(
        'Reproduce and fix the compilation error locally',
        `Run \`lake build\` locally on toolchain \`${att.leanToolchain ?? report.summary.leanToolchain ?? 'lean-toolchain'}\` and inspect the raw verifier output below for the exact Lean error.`,
      ),
    );
  }

  // --- Row 2: Transitive Axiom Audit (Lean.collectAxioms) ---
  const buildRanAxioms =
    att.buildPassed ||
    Boolean(att.fallbackBuild?.passed) ||
    att.checkedTheorems > 0 ||
    nonStdAxioms ||
    Boolean(att.axiomCheckError);
  let axiomStatus: DynamicCheckStatus;
  let axiomSummary: string;
  const axiomBody: Array<HTMLElement | string | null> = [];

  if (att.axiomClean) {
    axiomStatus = 'Pass';
    const resolvedProfile =
      att.axiomProfile ??
      (att.standardAxiomsUsed !== undefined
        ? formatAxiomProfile(att.standardAxiomsUsed)
        : undefined);
    const profileShort =
      resolvedProfile === 'Constructive (0 axioms)'
        ? ' · Constructive (0 axioms)'
        : resolvedProfile?.startsWith('Standard classical axioms')
          ? ' · Classical'
          : resolvedProfile?.startsWith('Standard Lean axioms')
            ? ' · Standard Lean axioms'
            : '';
    axiomSummary = `Clean (${att.checkedTheorems} theorems)${att.auditedViaFallback ? ' · via fallback' : ''}${profileShort}`;
    axiomBody.push(
      h(
        'p',
        { className: 'clean-note' },
        `Audited ${att.checkedTheorems} theorem${att.checkedTheorems === 1 ? '' : 's'}${att.targetModulesCount ? ` across ${att.targetModulesCount} module${att.targetModulesCount === 1 ? '' : 's'}` : ''}${att.auditedViaFallback ? ' (via fallback build targets)' : ''}. Axiom profile: ${resolvedProfile ?? 'Standard Lean axioms'}.`,
      ),
    );
    if (att.constructiveTheorems !== undefined) {
      const parts: string[] = [`${att.constructiveTheorems} constructive (0 axioms)`];
      if ((att.standardNonClassicalTheorems ?? 0) > 0) {
        parts.push(`${att.standardNonClassicalTheorems} standard Lean only (propext/Quot.sound)`);
      }
      if ((att.classicalTheorems ?? 0) > 0) {
        parts.push(`${att.classicalTheorems} classical (Classical.choice)`);
      }
      axiomBody.push(
        h(
          'p',
          { className: 'dynamic-check-note' },
          `Per-theorem profile: ${parts.join(', ')}.`,
        ),
      );
    }
  } else if (!buildRanAxioms) {
    axiomStatus = 'Skipped';
    axiomSummary = 'Skipped (build did not produce modules)';
    axiomBody.push(
      h(
        'p',
        { className: 'dynamic-check-note' },
        'Transitive axiom collection (`Lean.collectAxioms`) runs after `.olean` modules compile. Fix the build check above first.',
      ),
    );
  } else if (nonStdAxioms) {
    axiomStatus = 'Fail';
    const flags: string[] = [];
    if (att.sorryAxDetected) flags.push('sorryAx');
    if (att.ofReduceBoolDetected) flags.push('Lean.ofReduceBool (native_decide)');
    if (att.trustCompilerDetected) flags.push('Lean.trustCompiler');
    axiomSummary =
      att.unexpectedAxioms.length > 0
        ? `${att.unexpectedAxioms.length} theorem${att.unexpectedAxioms.length === 1 ? '' : 's'} with non-standard axioms`
        : `Non-standard axioms (${flags.join(', ')})`;

    if (flags.length > 0) {
      axiomBody.push(
        h(
          'p',
          { className: 'dynamic-check-note' },
          `Soundness flags triggered: ${flags.join(', ')}.`,
        ),
      );
    }
    if (att.unexpectedAxioms.length > 0) {
      axiomBody.push(
        h(
          'ul',
          { className: 'findings-list' },
          ...att.unexpectedAxioms.slice(0, 15).map((entry) =>
            h(
              'li',
              { className: 'finding-item finding-fail' },
              h('code', { className: 'snippet-code' }, `${entry.theorem}: ${entry.axioms.join(', ')}`),
            ),
          ),
        ),
      );
    }
    axiomBody.push(
      renderFixBox(
        'Eliminate non-standard transitive axioms',
        'Replace `sorry` / `native_decide` or custom axioms referenced by the theorems above so every theorem depends only on `propext`, `Classical.choice`, and `Quot.sound`.',
      ),
    );
  } else {
    axiomStatus = 'Fail';
    axiomSummary = 'Audit error (0 theorems checked)';
    const errText = att.axiomCheckError ?? att.errorSummary ?? '';
    const unknownPrefixMatch = /unknown module prefix '([^']+)'/.exec(errText);
    axiomBody.push(
      h(
        'p',
        { className: 'dynamic-check-note' },
        unknownPrefixMatch
          ? `The axiom audit could not import module \`${unknownPrefixMatch[1]}\` because no compiled \`${unknownPrefixMatch[1]}.olean\` file existed after \`lake build\`.`
          : 'The axiom audit harness exited without producing theorem results (0 theorems checked).',
      ),
    );
    if (unknownPrefixMatch) {
      axiomBody.push(
        renderFixBox(
          `Add \`@[default_target]\` for \`${unknownPrefixMatch[1]}\``,
          `Without a default target, bare \`lake build\` compiles 0 modules so \`import ${unknownPrefixMatch[1]}\` fails. Declare \`${unknownPrefixMatch[1]}\` as the default target and re-run.`,
          buildDefaultTargetFixSnippet(unknownPrefixMatch[1]!),
        ),
      );
    } else {
      axiomBody.push(
        renderFixBox(
          'Inspect the axiom audit error log',
          'Expand the raw verifier output below to see why `lake env lean _CleanSheetAxiomAudit.lean` failed.',
        ),
      );
    }
  }

  // --- Row 3: Runner Provenance & Commit Pinning ---
  const provStatus: DynamicCheckStatus = !shaMatches
    ? 'Fail'
    : trustedProvenance
      ? 'Pass'
      : 'Warn';
  const provSummary = !shaMatches
    ? `SHA mismatch (${att.commitSha.slice(0, 7)} ≠ ${report.target.commitSha.slice(0, 7)})`
    : trustedProvenance
      ? `GitHub-hosted · ${describeVerification(att)}`
      : att.source === 'uploaded-file'
        ? 'Self-Reported (local upload)'
        : `Self-Reported (${att.runnerEnvironment ?? 'unverified'})`;

  const coverage = theoremCoverage(report, att);
  const provBody: Array<HTMLElement | string | null> = [
    h('p', null, `Verifier ${att.verifierVersion ?? 'unknown'} · requested ${report.target.subdir || '/'} · built ${att.effectiveSubdir || att.subdir || '/'}`),
    att.reportSha256 ? h('code', null, 'Report SHA-256 ' + att.reportSha256) : null,
    att.toolingCommit ? h('code', null, 'Tooling ' + att.toolingCommit) : null,
    att.sandboxImage ? h('code', null, 'Sandbox ' + att.sandboxImage) : null,
    coverage.length ? h('details', null, h('summary', null, 'Compare theorem names by module'),
      h('p', null, 'Up to 512 locations per list. Missing names may reflect aliases, generated declarations or truncated lists.'),
      h('table', null,
        h('thead', null, h('tr', null, ...['Name', 'Static source', 'Audited module', 'Export replay'].map(label => h('th', null, label)))),
        h('tbody', null, ...coverage.map(row => h('tr', null,
          ...[row.name, row.source, row.module, row.replay].map(value => h('td', null, value || '—'))))))) : null,
    h(
      'div',
      { className: 'dynamic-prov-meta' },
      h('span', null, 'Workflow: ', h('code', null, att.verifiedWorkflowRef ?? 'none (unattested)')),
      h('span', null, 'Runner: ', h('code', null, att.runnerEnvironment ?? 'unknown')),
      att.leanToolchain ? h('span', null, 'Toolchain: ', h('code', null, att.leanToolchain)) : null,
      h('span', null, 'Commit: ', h('code', null, att.commitSha.slice(0, 12))),
    ),
  ];
  if (!shaMatches) {
    provBody.push(
      renderFixBox(
        'Re-run verification on this exact commit SHA',
        `This result was generated for ${att.commitSha.slice(0, 7)}, while the scorecard audits ${report.target.commitSha.slice(0, 7)}. Verified Gold requires an exact commit SHA match.`,
      ),
    );
  } else if (!trustedProvenance) {
    provBody.push(
      renderFixBox(
        'Verify the runner and report',
        'Uploaded local JSON files and unattested check runs are honestly labeled Self-Reported. Use Shared Cloud for a verified scorecard. Fork reports can be verified separately with gh attestation verify.',
      ),
    );
  }

  const rows: DynamicCheckRow[] = [
    {
      id: 'offline-build',
      title: '1. Offline Build (lake build --network=none)',
      status: att.buildPassed ? 'Pass' : 'Fail',
      summary: buildSummary,
      defaultOpen: !att.buildPassed,
      body: buildBody,
    },
    {
      id: 'axiom-audit',
      title: '2. Transitive Axiom Audit (Lean.collectAxioms)',
      status: axiomStatus,
      summary: axiomSummary,
      defaultOpen: axiomStatus === 'Fail',
      body: axiomBody,
    },
    {
      id: 'runner-provenance',
      title: '3. Runner Provenance & Commit Pinning',
      status: provStatus,
      summary: provSummary,
      defaultOpen: provStatus === 'Fail',
      body: provBody,
    },
  ];

  const evidence = att.verificationEvidence;
  if (evidence) {
    for (const [title, check] of [['Proof-term replay', evidence.proofReplay], ['Export axiom policy', evidence.axiomPolicy], ['Independent checker', evidence.secondChecker],
      ['Challenge statement comparison', evidence.statementComparison]] as const) {
      rows.push({ id: title, title, status: check.status === 'rejected' ? 'Fail' : check.status === 'accepted' ? 'Pass' : 'Info',
        summary: check.status, defaultOpen: check.status === 'rejected',
        body: [h('p', {}, evidence.targets.join(', ')), h('code', {}, evidence.sha256 ?? ''),
          check.tool ?? null, check.origin ? h('p', {}, 'Challenge origin: ' + check.origin) : null,
          check.challengeDigest ? h('code', {}, check.challengeDigest) : null,
          check.permittedAxioms?.length ? h('p', {}, 'Permitted axioms: ' + check.permittedAxioms.join(', ')) : null,
          h('p', {}, check.detail ?? '')] });
    }
    rows.push({ id: 'source-replay', title: 'Source construction replay',
      status: evidence.sourceReplay.status === 'different_outcomes' ? 'Fail' : 'Info',
      summary: evidence.sourceReplay.status, defaultOpen: evidence.sourceReplay.status === 'different_outcomes',
      body: [evidence.sourceReplay.variable ?? 'Single build environment', ...evidence.sourceReplay.outcomes.map(r =>
        h('p', {}, (r.value ?? 'unset') + ' → ' + r.status))] });
    if (evidence.assumptions.length || evidence.constructionUses.length) {
      rows.push({ id: 'dependency-use', title: 'Dependency evidence', status: 'Info',
        summary: 'Build-side axiom collection and source attribution', defaultOpen: false,
        body: [...evidence.assumptions.map(a => h('p', {}, [a.theorem, 'uses', a.axiom,
          a.package, a.module, a.revision].filter(Boolean).join(' '))),
          ...evidence.constructionUses.map(u => h('p', {}, u.theorem + ' invokes ' + u.tactic + ' · ' + u.reads.join(', ')))] });
    }
    if (evidence.packet.length) {
      rows.push({ id: 'review-packet', title: 'Reviewer reading packet', status: 'Info', summary: 'Awaiting human correspondence review',
        defaultOpen: false, body: [...evidence.packet.map(d => h('details', {}, h('summary', {}, d.name),
          h('pre', {}, d.type), d.body ? h('pre', {}, d.body) : null, d.observation ?? '', d.source?.startsWith('https://github.com/') ? h('a', { href: d.source }, 'Source') : null)),
          h('p', {}, evidence.omissions.join(', '))] });
    }
  }

  // Optional informational row when kernel-typed Expr totalization scan data is present
  if (att.totalizationHazards !== undefined) {
    const th = att.totalizationHazards;
    const constructEntries = Object.entries(th.byConstruct).sort(([, a], [, b]) => b - a);
    const body: Array<HTMLElement | string | null> = [];
    if (th.count === 0) {
      body.push(
        h(
          'p',
          { className: 'clean-note' },
          'Zero Lean default-value / totalization operations detected in compiled theorem statements or definitions (informational review-triage check).',
        ),
      );
    } else {
      const breakdown = constructEntries
        .slice(0, 8)
        .map(([k, v]) => `${k} (${v})`)
        .join(', ');
      body.push(
        h(
          'p',
          { className: 'dynamic-check-note' },
          `Detected ${th.count} kernel-typed default-value / totalization use${th.count === 1 ? '' : 's'} across theorem statements & definitions (informational — does not block Verified Gold): ${breakdown}. Verify hypotheses guard denominators, domains, finiteness, and integrability.`,
        ),
      );
      if (th.samples.length > 0) {
        body.push(
          h(
            'ul',
            { className: 'findings-list' },
            ...th.samples.slice(0, 12).map((s) =>
              h(
                'li',
                { className: 'finding-item finding-info' },
                h(
                  'code',
                  { className: 'snippet-code' },
                  `${s.decl}: ${s.construct}${s.type ? ` (${s.type})` : ''}`,
                ),
              ),
            ),
          ),
        );
      }
    }
    rows.push({
      id: 'totalization-hazards',
      title: `${rows.length + 1}. Default-Value / Totalization Audit (Kernel Expr)`,
      status: th.count === 0 ? 'Pass' : 'Info',
      summary:
        th.count === 0
          ? 'None detected'
          : `${th.count} review-triage note${th.count === 1 ? '' : 's'} (informational)`,
      defaultOpen: false,
      body,
    });
  }

  // Optional informational row when kernel-Expr noncomputable statement audit data is present
  if (att.noncomputableStatements !== undefined) {
    const nc = att.noncomputableStatements;
    const body: Array<HTMLElement | string | null> = [];
    if (nc.constantCount === 0) {
      body.push(
        h(
          'p',
          { className: 'clean-note' },
          'Zero local `noncomputable` constants referenced in exported theorem statements (informational check).',
        ),
      );
    } else {
      const constList = nc.constants.slice(0, 10).join(', ');
      const moreSuffix = nc.constantCount > 10 ? ` (+${nc.constantCount - 10} more)` : '';
      body.push(
        h(
          'p',
          { className: 'dynamic-check-note' },
          `Exported theorem statements reference ${nc.constantCount} local \`noncomputable\` constant${nc.constantCount === 1 ? '' : 's'} across ${nc.theoremCount} theorem${nc.theoremCount === 1 ? '' : 's'} (informational — does not block Verified Gold): ${constList}${moreSuffix}. Useful when prose claims an explicit or algorithmic construction.`,
        ),
      );
      if (nc.samples.length > 0) {
        body.push(
          h(
            'ul',
            { className: 'findings-list' },
            ...nc.samples.slice(0, 12).map((s) =>
              h(
                'li',
                { className: 'finding-item finding-info' },
                h(
                  'code',
                  { className: 'snippet-code' },
                  `${s.theorem}: ${s.constants.join(', ')}`,
                ),
              ),
            ),
          ),
        );
      }
    }
    rows.push({
      id: 'noncomputable-statements',
      title: `${rows.length + 1}. Noncomputable Statement Constants (Kernel Expr)`,
      status: nc.constantCount === 0 ? 'Pass' : 'Info',
      summary:
        nc.constantCount === 0
          ? 'None referenced (computable statements)'
          : `${nc.constantCount} noncomputable constant${nc.constantCount === 1 ? '' : 's'} in ${nc.theoremCount} theorem${nc.theoremCount === 1 ? '' : 's'} (informational)`,
      defaultOpen: false,
      body,
    });
  }

  // Optional row only when dynamic passed on a trusted runner, but Static < Gold blocks Verified Gold
  if (
    att.buildPassed &&
    att.axiomClean &&
    !rejectedCheck(att.verificationEvidence) &&
    report.summary.tier !== 'Gold'
  ) {
    rows.push({
      id: 'static-gold-gate',
      title: `${rows.length + 1}. Stage 1 Static Hygiene Gate`,
      status: 'Warn',
      summary: `${report.summary.badgeLabel} (Gold required)`,
      defaultOpen: true,
      body: [
        h(
          'p',
          { className: 'dynamic-check-note' },
          `Clean-room kernel verification passed, but Verified Gold also requires Stage 1 Static Gold (currently ${report.summary.badgeLabel}).`,
        ),
        cb.onSwitchToStaticTab
          ? h(
              'button',
              {
                className: 'btn btn-small btn-secondary',
                type: 'button',
                onClick: () => cb.onSwitchToStaticTab?.(),
              },
              '← View Stage 1 Items to Fix',
            )
          : null,
      ],
    });
  }

  const rawLogs: string[] = [];
  if (att.errorSummary) rawLogs.push(att.errorSummary);
  if (att.axiomCheckError && att.axiomCheckError !== att.errorSummary) {
    rawLogs.push(`[Axiom Audit Error]\n${att.axiomCheckError}`);
  }
  if (att.fallbackBuild?.errorSummary) {
    rawLogs.push(
      `[Fallback Build (${att.fallbackBuild.targets.join(' ')})]\n${att.fallbackBuild.errorSummary}`,
    );
  }
  const combinedRawLog = rawLogs.join('\n\n').trim();

  return h(
    'section',
    {
      className: `card dynamic-result-card${upgradedGold ? ' is-verified' : !att.buildPassed || !att.axiomClean || rejectedCheck(att.verificationEvidence) ? ' is-failed' : ''}`,
      id: 'dynamic-result-summary',
      ariaLabel: 'Clean-Room Kernel Verification Result',
    },
    h(
      'div',
      { className: 'dynamic-result-head' },
      h(
        'div',
        { className: 'dynamic-result-head-left' },
        h('h2', { className: 'dynamic-result-title' }, 'Clean-Room Kernel Verification Result'),
        h('span', { className: `status-pill ${badgeClass}` }, badgeText),
        h('span', { className: 'handoff-sub' }, coverageSummary(report, att)),
      ),
      h(
        'div',
        { className: 'inline-actions' },
        actionLinkUrl
          ? h(
              'a',
              {
                className: 'btn btn-small btn-secondary',
                href: actionLinkUrl,
                target: '_blank',
                rel: 'noopener noreferrer',
              },
              att.attestationUrl ? 'View GitHub Attestation ↗' : 'View Actions Run ↗',
            )
          : null,
        att.source === 'uploaded-file' || att.source === 'github-check-run'
          ? h(
              'button',
              {
                className: 'btn btn-small btn-ghost',
                type: 'button',
                onClick: () => cb.onClearDynamicAttestation(),
              },
              'Clear Result',
            )
          : null,
      ),
    ),
    h(
      'p',
      { className: 'dynamic-result-headline' },
      buildDynamicHeadline(report, att, upgradedGold, trustedProvenance),
    ),
    h('div', { className: 'cat-matrix dynamic-check-matrix' }, ...rows.map(renderDynamicCheckRow)),
    combinedRawLog
      ? h(
          'details',
          { className: 'dynamic-raw-log' },
          h('summary', { className: 'dynamic-raw-log-summary' }, 'Show raw verifier output ▾'),
          h('pre', { className: 'template-code dynamic-error-pre' }, combinedRawLog),
        )
      : null,
  );
}

function renderInFlightCard(
  report: ScorecardReportV1,
  state: DynamicPanelState,
  cb: DynamicPanelCallbacks,
): HTMLElement {
  const job = state.inFlight!;
  const elapsedSec = Math.max(0, Math.floor((Date.now() - job.startedAtMs) / 1000));
  const resolved = resolveAsyncPhase(job, elapsedSec);
  const activePhase = resolved.index;
  const pct = [15, 40, 72, 92][activePhase];
  const shortSha = report.target.commitSha.slice(0, 7);
  const countdown = state.pollCountdownSec ?? 10;

  const progressFill = h('div', { className: 'async-bar-fill' });
  progressFill.style.width = `${pct}%`;

  return h(
    'section',
    {
      className: 'card async-progress-card',
      id: 'dynamic-inflight-card',
      role: 'status',
      ariaLabel: 'Clean-Room Verification in Progress',
    },
    job.recoveredFromReload
      ? h(
          'div',
          { className: 'callout callout-info' },
          `Session recovered after reload: Found your active clean-room verification run for commit ${shortSha} and resumed automatic live status tracking.`,
        )
      : null,
    h(
      'div',
      { className: 'async-head' },
      h(
        'h2',
        { className: 'async-title' },
        h('span', { className: 'live-dot', ariaHidden: 'true' }),
        job.method === 'fork'
          ? `Clean-Room Verification Running on ${job.forkRepo ?? 'Your Fork'}`
          : 'Clean-Room Verification in Progress',
      ),
      h(
        'span',
        { className: 'async-meta mono' },
        h('span', { dataset: { liveElapsed: 'true' } }, formatElapsedTime(elapsedSec)),
        resolved.isLive ? ' elapsed · live runner telemetry' : ' elapsed · est. 2–5 min',
      ),
    ),
    h('div', { className: 'async-bar-track' }, progressFill),
    h(
      'div',
      { className: 'phase-grid' },
      ...ASYNC_PHASES.map((phase, idx) => {
        const buildFailedHere = idx === 2 && activePhase > 2 && job.liveBuildPassed === false;
        const cls = buildFailedHere
          ? 'failed'
          : idx < activePhase
            ? 'done'
            : idx === activePhase
              ? 'active'
              : 'pending';
        const icon = buildFailedHere
          ? '✗'
          : idx < activePhase
            ? '✓'
            : idx === activePhase
              ? '●'
              : '○';
        const detail = buildFailedHere
          ? 'Build failed — see report once signed'
          : idx === activePhase && resolved.isLive
            ? resolved.detail
            : phase.detail;
        return h(
          'div',
          { className: `phase-box ${cls}` },
          h('div', { className: 'phase-label' }, `${icon} ${phase.label}`),
          h('div', { className: 'phase-detail' }, detail),
        );
      }),
    ),
    h(
      'div',
      { className: 'callout callout-info async-reload-callout' },
      h(
        'div',
        null,
        h('strong', null, 'Safe to switch tabs, reload, or close this window.'),
        h(
          'div',
          { className: 'async-poll-line' },
          'Live progress updates automatically every 10s (next refresh in ',
          h('strong', { dataset: { liveCountdown: 'true' } }, `${countdown}s`),
          `). Reopening this permalink restores progress or upgrades to Verified Gold once commit ${shortSha} finishes.`,
        ),
      ),
      h(
        'div',
        { className: 'inline-actions' },
        job.actionsUrl
          ? h(
              'a',
              {
                className: 'btn btn-small btn-secondary',
                href: job.actionsUrl,
                target: '_blank',
                rel: 'noopener noreferrer',
              },
              'Live Actions Log ↗',
            )
          : null,
        cb.onDismissInFlight
          ? h(
              'button',
              {
                className: 'btn btn-small btn-ghost',
                type: 'button',
                onClick: () => cb.onDismissInFlight?.(),
              },
              'Try Another Method',
            )
          : null,
      ),
    ),
  );
}

function renderStatusCallout(
  report: ScorecardReportV1,
  state: DynamicPanelState,
): HTMLElement | null {
  if (!state.statusMessage) return null;

  const isError = state.statusKind === 'error';
  const isWarn = state.statusKind === 'warn';
  const isSuccess = state.statusKind === 'success';
  const calloutClass = isError
    ? 'callout-error'
    : isWarn
      ? 'callout-warn'
      : isSuccess
        ? 'callout-pass'
        : 'callout-info';

  const issueUrl =
    isError || isWarn
      ? buildIssueReportUrl({
          report,
          errorContext: {
            sourceKind: report.target.sourceKind,
            targetInput:
              report.target.sourceKind === 'local-zip'
                ? undefined
                : `${report.target.owner}/${report.target.repo}`,
            commitSha: report.target.commitSha,
            subdir: report.target.subdir,
            errorCode: state.statusCode ?? (isError ? 'DYNAMIC_VERIFY_ERROR' : 'DYNAMIC_VERIFY_WARN'),
            errorMessage: state.statusMessage,
          },
        })
      : undefined;

  const headlineLabel = isError
    ? 'Verification Error'
    : isWarn
      ? state.highlightFallback === 'reviewer-fork'
        ? 'Switched to Your Own GitHub Fork'
        : 'Verification Notice'
      : isSuccess
        ? 'Verification Update'
        : 'Verification Status';

  return h(
    'div',
    {
      id: 'dynamic-status-callout',
      className: `callout ${calloutClass} dynamic-status-callout`,
      role: isError || isWarn ? 'alert' : 'status',
    },
    h(
      'div',
      { className: 'dynamic-status-content' },
      h(
        'div',
        { className: 'dynamic-status-head' },
        h('strong', null, headlineLabel),
        state.statusCode
          ? h('code', { className: 'status-code-chip' }, state.statusCode)
          : null,
      ),
      h('div', { className: 'dynamic-status-msg' }, state.statusMessage),
    ),
    h(
      'div',
      { className: 'inline-actions' },
      state.queuedActionsUrl && !state.inFlight
        ? h(
            'a',
            {
              className: 'btn btn-small btn-secondary',
              href: state.queuedActionsUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
            },
            'Open GitHub Actions Run ↗',
          )
        : null,
      issueUrl
        ? h(
            'a',
            {
              className: 'btn btn-small btn-ghost dynamic-report-bug-btn',
              href: issueUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
              title: 'Opens a pre-filled GitHub bug report with this repository, commit SHA, and diagnostic error code',
            },
            'Report Bug on GitHub ↗',
          )
        : null,
    ),
  );
}

function renderCloudMethodBlock(
  { target }: ScorecardReportV1,
  state: DynamicPanelState,
  cb: DynamicPanelCallbacks,
  cloudBlocked: boolean,
  cloudStatusText: string,
  isPrimary: boolean,
): HTMLElement {
  return h(
    'div',
    {
      className: `runner-method-box${isPrimary ? ' is-primary' : ''}${cloudBlocked ? ' is-disabled' : ''}`,
      id: 'shared-cloud-section',
    },
    h('code', { className: 'verification-target' },
      `${target.owner}/${target.repo}@${target.commitSha} · ${target.subdir || '/'}`),
    h(
      'div',
      { className: 'runner-method-head' },
      h(
        'div',
        { className: 'runner-method-title-group' },
        h('strong', { className: 'acc-title' }, 'ANRG Shared Cloud Verifier'),
        h(
          'span',
          { className: 'acc-sub' },
          'Free GitHub Actions runner · Repos ≤ 15k LoC · Permanently cached by commit SHA',
        ),
      ),
      h(
        'span',
        { className: `status-pill ${cloudBlocked ? 'status-muted' : 'status-pass'}` },
        cloudStatusText,
      ),
    ),
    !cloudBlocked
      ? h(
          'div',
          { className: 'dynamic-form-stack' },
          state.oauthSession
            ? h(
                'div',
                { className: 'oauth-signed-in-row', id: 'github-oauth-signed-in' },
                h(
                  'div',
                  { className: 'oauth-user-chip' },
                  h('span', { className: 'status-pill status-pass' }, `✓ @${state.oauthSession.login}`),
                  h(
                    'span',
                    { className: 'dynamic-muted' },
                    'Signed in for abuse mitigation (read-only identity · up to 10 builds/UTC day)',
                  ),
                  cb.onSignOutGithub
                    ? h(
                        'button',
                        {
                          id: 'github-signout-btn',
                          className: 'text-link-btn',
                          type: 'button',
                          onClick: () => cb.onSignOutGithub?.(),
                        },
                        'Sign out',
                      )
                    : null,
                ),
                h(
                  'div',
                  { className: 'inline-actions' },
                  h(
                    'button',
                    {
                      id: 'dispatch-public-pool-btn',
                      className: 'btn btn-primary',
                      type: 'button',
                      disabled: state.busy,
                      onClick: () => cb.onDispatchPublicPool('oauth'),
                    },
                    state.busy ? 'Dispatching…' : 'Start Clean-Room Build',
                  ),
                  h(
                    'button',
                    {
                      id: 'check-attestations-btn',
                      className: 'text-link-btn',
                      type: 'button',
                      disabled: state.busy,
                      onClick: () => cb.onCheckGithubAttestations(),
                    },
                    'Already verified? Check GitHub attestations →',
                  ),
                ),
              )
            : h(
                'div',
                { className: 'oauth-signin-stack' },
                h(
                  'div',
                  { className: 'oauth-cta-row' },
                  h(
                    'button',
                    {
                      id: 'github-signin-btn',
                      className: 'btn btn-github',
                      type: 'button',
                      disabled: state.busy,
                      onClick: () => cb.onSignInGithub?.(),
                    },
                    'Sign in with GitHub',
                  ),
                  h(
                    'button',
                    {
                      id: 'check-attestations-btn',
                      className: 'text-link-btn',
                      type: 'button',
                      disabled: state.busy,
                      onClick: () => cb.onCheckGithubAttestations(),
                    },
                    'Already verified? Check GitHub attestations →',
                  ),
                ),
                h(
                  'div',
                  { className: 'oauth-privacy-box' },
                  h(
                    'p',
                    { className: 'oauth-privacy-line' },
                    h('strong', null, 'Why GitHub Sign-In? '),
                    'Abuse mitigation & fair rate limiting on ANRG’s free shared runner (account ≥ 30 days old · up to 10 builds/UTC day). Requests ',
                    h('strong', null, 'zero repository scopes, zero write permissions, and zero email access'),
                    '.',
                  ),
                ),
              ),
          h(
            'details',
            {
              className: 'passcode-disclosure',
              id: 'reviewer-passcode-disclosure',
              open: Boolean(state.passcodeOpen || state.passcode),
            },
            h(
              'summary',
              {
                className: 'passcode-summary',
                onClick: (e) => {
                  e.preventDefault();
                  cb.onChangeState({ passcodeOpen: !state.passcodeOpen }, true);
                },
              },
              'Have a conference or journal reviewer passcode?',
            ),
            h(
              'div',
              { className: 'passcode-body' },
              h(
                'div',
                { className: 'auth-input-row' },
                h('input', {
                  id: 'verify-passcode-input',
                  className: 'text-input',
                  type: 'password',
                  placeholder: 'Enter reviewer passcode (no GitHub login needed)',
                  value: state.passcode,
                  autocomplete: 'off',
                  onInput: (e) =>
                    cb.onChangeState({ passcode: (e.target as HTMLInputElement).value }),
                }),
                h(
                  'button',
                  {
                    id: 'dispatch-passcode-btn',
                    className: 'btn btn-small btn-primary',
                    type: 'button',
                    disabled: state.busy,
                    onClick: () => cb.onDispatchPublicPool('passcode'),
                  },
                  state.busy ? 'Dispatching…' : 'Start Build with Passcode',
                ),
              ),
              h(
                'span',
                { className: 'dynamic-muted' },
                'Passcodes are issued to conference/journal reviewers for anonymous shared-pool runs and stay in memory only.',
              ),
            ),
          ),
        )
      : h(
          'div',
          { className: 'inline-actions' },
          h(
            'span',
            { className: 'dynamic-muted' },
            !state.workerConfigured
              ? 'Shared Cloud Worker is not configured — use Your Own GitHub Fork or Local Docker CLI.'
              : 'Shared Cloud Verifier is unavailable for this commit — resolve Step 1 blockers or use another method below.',
          ),
          h(
            'button',
            {
              id: 'check-attestations-btn',
              className: 'btn btn-small btn-ghost',
              type: 'button',
              disabled: state.busy,
              onClick: () => cb.onCheckGithubAttestations(),
            },
            'Check GitHub Attestations',
          ),
        ),
  );
}

function renderForkMethodBlock(
  state: DynamicPanelState,
  cb: DynamicPanelCallbacks,
  forkHighlighted: boolean,
  isPrimary: boolean,
): HTMLElement {
  return h(
    'div',
    {
      className: `runner-method-box${isPrimary ? ' is-primary' : ''}${forkHighlighted ? ' dynamic-option-highlight is-selected' : ''}`,
      id: 'reviewer-fork-section',
    },
    h(
      'div',
      { className: 'runner-method-head' },
      h(
        'div',
        { className: 'runner-method-title-group' },
        h('strong', { className: 'acc-title' }, 'Your Own GitHub Fork'),
        h(
          'span',
          { className: 'acc-sub' },
          'Uses your free GitHub Actions minutes · No 15k LoC cap · No shared daily limit',
        ),
      ),
      h(
        'span',
        { className: 'status-pill status-pass' },
        forkHighlighted ? 'Best Fit · Verified Gold' : 'Mints Verified Gold',
      ),
    ),
    h(
      'p',
      { className: 'dynamic-option-desc' },
      'Fork ',
      h(
        'a',
        {
          href: TOOL_META.reviewerForkTemplateUrl,
          target: '_blank',
          rel: 'noopener noreferrer',
        },
        'cleansheet-runner',
      ),
      ' once; it invokes ANRG’s official reusable workflow so GitHub still signs a cryptographic ',
      h('strong', null, 'Verified Gold'),
      ' attestation.',
    ),
    h(
      'div',
      { className: 'fork-inputs-grid' },
      h('input', {
        id: 'reviewer-fork-repo-input',
        className: 'text-input',
        type: 'text',
        placeholder: '<your-username>/cleansheet-runner',
        value: state.forkRepo,
        onInput: (e) => cb.onChangeState({ forkRepo: (e.target as HTMLInputElement).value }),
      }),
      h('input', {
        id: 'reviewer-fork-pat-input',
        className: 'text-input',
        type: 'password',
        placeholder: 'Transient PAT (actions:write on your fork only)',
        value: state.forkPat,
        autocomplete: 'off',
        onInput: (e) => cb.onChangeState({ forkPat: (e.target as HTMLInputElement).value }),
      }),
    ),
    h(
      'div',
      { className: 'inline-actions' },
      h(
        'button',
        {
          id: 'dispatch-reviewer-fork-btn',
          className: 'btn btn-primary',
          type: 'button',
          disabled: state.busy,
          onClick: () => cb.onDispatchReviewerFork(),
        },
        state.busy ? 'Dispatching…' : 'Dispatch on My Fork',
      ),
      h(
        'button',
        {
          className: 'btn btn-small btn-ghost',
          type: 'button',
          disabled: state.busy,
          onClick: () => cb.onCheckGithubAttestations(state.forkRepo.trim() || undefined),
        },
        'Verify Fork Attestation',
      ),
    ),
  );
}

function renderCliMethodBlock(cliCmd: string, isPrimary: boolean): HTMLElement {
  let copyCliBtn: HTMLButtonElement | null = null;
  copyCliBtn = h(
    'button',
    {
      className: 'btn btn-small btn-secondary',
      type: 'button',
      onClick: async () => {
        if (copyCliBtn && (await copyToClipboard(cliCmd))) {
          flashButtonLabel(copyCliBtn, 'CLI command copied!');
        }
      },
    },
    'Copy CLI Command',
  );

  return h(
    'div',
    {
      className: `runner-method-box${isPrimary ? ' is-primary' : ''}`,
      id: 'local-cli-section',
    },
    h(
      'div',
      { className: 'runner-method-head' },
      h(
        'div',
        { className: 'runner-method-title-group' },
        h('strong', { className: 'acc-title' }, 'Local Docker CLI & Upload Result JSON'),
        h(
          'span',
          { className: 'acc-sub' },
          'For private repos, double-blind submissions, or local debugging',
        ),
      ),
      h('span', { className: 'status-pill status-warn' }, 'Self-Reported Result'),
    ),
    h(
      'p',
      { className: 'dynamic-option-desc' },
      'Run offline Docker verification locally and upload ',
      h('code', null, 'cleansheet-dynamic.v2.json'),
      ' to inspect static + dynamic results side-by-side.',
    ),
    h('pre', { className: 'template-code dynamic-cli-cmd' }, cliCmd),
    h(
      'div',
      { className: 'inline-actions' },
      copyCliBtn,
      h(
        'label',
        { className: 'btn btn-small btn-primary', htmlFor: 'dynamic-json-input' },
        'Upload cleansheet-dynamic.v2.json',
      ),
    ),
  );
}

function renderRunnerCard(
  report: ScorecardReportV1,
  state: DynamicPanelState,
  cb: DynamicPanelCallbacks,
  fileInput: HTMLElement,
  inlineStatusCallout: HTMLElement | null = null,
  embedded = false,
): HTMLElement {
  const preGate = evaluateStaticPreGate(report);
  const isGithubPublic = report.target.sourceKind === 'github-public';
  const primary = resolveSelectedMethod(report, state);
  const cloudBlocked = !state.workerConfigured || !preGate.eligible;
  const forkHighlighted =
    state.highlightFallback === 'reviewer-fork' || preGate.exceedsCompactCeiling;
  const cliCmd = buildLocalCliCommand(report);

  let preGateCallout: HTMLElement | null = null;
  if (isGithubPublic && !preGate.eligible) {
    if (preGate.exceedsCompactCeiling && preGate.reasons.length === 1) {
      preGateCallout = h(
        'div',
        { className: 'callout callout-warn' },
        h(
          'span',
          null,
          h('strong', null, `Repo exceeds 15,000 LoC (${report.summary.ownedLoc.toLocaleString()} LoC): `),
          'Use ',
          h('strong', null, 'Your Own GitHub Fork'),
          ' below to run on your own free Actions minutes and still mint ',
          h('strong', null, 'Verified Gold'),
          '.',
        ),
      );
    } else {
      preGateCallout = h(
        'div',
        { className: 'dynamic-pregate-box' },
        h(
          'div',
          { className: 'dynamic-pregate-head' },
          h(
            'div',
            { className: 'dynamic-subhead' },
            'Shared Cloud Pre-Gate (≤ 15k LoC · Official Toolchain · Zero Soundness Bypasses)',
          ),
          cb.onSwitchToStaticTab
            ? h(
                'button',
                {
                  className: 'btn btn-small btn-secondary',
                  type: 'button',
                  onClick: () => cb.onSwitchToStaticTab?.(),
                },
                '← Back to Step 1',
              )
            : null,
        ),
        h(
          'ul',
          { className: 'dynamic-reasons-list' },
          ...preGate.reasons.map((reason) => h('li', null, reason)),
        ),
      );
    }
  }

  const cloudStatusText = !state.workerConfigured
    ? 'Worker not configured'
    : preGate.exceedsCompactCeiling
      ? 'Over 15k LoC'
      : !preGate.eligible
        ? 'Fix Step 1 first'
        : 'Recommended · Verified Gold';

  const renderMethod = (method: DynamicRunnerMethod, isPrimary: boolean): HTMLElement | null => {
    if (method === 'cloud') {
      return isGithubPublic
        ? renderCloudMethodBlock(report, state, cb, cloudBlocked, cloudStatusText, isPrimary)
        : null;
    }
    if (method === 'fork') {
      return isGithubPublic ? renderForkMethodBlock(state, cb, forkHighlighted, isPrimary) : null;
    }
    return renderCliMethodBlock(cliCmd, isPrimary);
  };

  const allMethods: DynamicRunnerMethod[] = isGithubPublic ? ['cloud', 'fork', 'cli'] : ['cli'];
  const primaryMethod: DynamicRunnerMethod = allMethods.includes(primary) ? primary : allMethods[0]!;
  const altMethods = allMethods.filter((m) => m !== primaryMethod);
  const altLabels: Record<DynamicRunnerMethod, string> = {
    cloud: 'ANRG Shared Cloud',
    fork: 'Your Own GitHub Fork',
    cli: 'Local Docker CLI & Upload',
  };
  const altOpenByDefault =
    Boolean(state.altMethodsOpen) ||
    (state.highlightFallback === 'reviewer-fork' && altMethods.includes('fork')) ||
    (state.highlightFallback === 'local-cli' && altMethods.includes('cli'));

  return h(
    embedded ? 'div' : 'section',
    {
      className: embedded ? 'kernel-runner-embedded' : 'card kernel-runner-card',
      id: embedded ? undefined : 'kernel-runner-card',
      ariaLabel: embedded ? undefined : 'Run Clean-Room Kernel Verification',
    },
    !embedded
      ? h(
          'div',
          { className: 'kernel-runner-head' },
          h(
            'h2',
            { className: 'kernel-section-title' },
            isGithubPublic ? 'Run Clean-Room Kernel Verification' : 'Run Local Offline Verification',
          ),
          h(
            'p',
            { className: 'dynamic-muted' },
            isGithubPublic
              ? 'Compiles lake build (--network=none) and runs Lean.collectAxioms across all theorems in an isolated sandbox (~2–5 min).'
              : 'Local .zip archives stay strictly offline in your browser. Run the Docker CLI locally and upload the resulting JSON.',
          ),
        )
      : null,
    inlineStatusCallout,
    preGateCallout,
    renderMethod(primaryMethod, true),
    altMethods.length > 0
      ? h(
          'details',
          {
            className: 'alt-methods-disclosure',
            id: 'alt-runner-methods',
            open: altOpenByDefault,
          },
          h(
            'summary',
            {
              className: 'alt-methods-summary',
              onClick: (e) => {
                e.preventDefault();
                cb.onChangeState({ altMethodsOpen: !altOpenByDefault }, true);
              },
            },
            h(
              'span',
              null,
              `Other ways to run (${altMethods.map((m) => altLabels[m]).join(' · ')})`,
            ),
            h('span', { className: 'quiet-toggle' }, altOpenByDefault ? 'Hide ▴' : 'Expand ▾'),
          ),
          h(
            'div',
            { className: 'alt-methods-body' },
            ...altMethods.map((m) => renderMethod(m, false)),
          ),
        )
      : null,
    fileInput,
  );
}

/**
 * Renders the streamlined Step 2 (`Kernel Verification`) workspace:
 * - In-flight run: focused live progress card with 4-stage pipeline & reload recovery
 * - Completed run (ANY outcome): Result card first + collapsed "Re-run / other methods" disclosure
 * - Not yet run: single clean runner card showing the 1 recommended method + collapsed alternatives
 */
export function renderDynamicPanel(
  report: ScorecardReportV1,
  state: DynamicPanelState,
  cb: DynamicPanelCallbacks,
): HTMLElement {
  const att = report.dynamicAttestation;
  const isVerified = report.summary.verificationScope === 'dynamic-verified';

  const fileInput = h('input', {
    id: 'dynamic-json-input',
    className: 'sr-only',
    type: 'file',
    accept: '.json,application/json',
    onChange: (e) => {
      const input = e.target as HTMLInputElement;
      const file = input.files?.[0];
      if (file) cb.onUploadDynamicJson(file);
      input.value = '';
    },
  });

  const statusCallout = renderStatusCallout(report, state);
  const sections: Array<HTMLElement | null> = [];

  if (state.inFlight && !isVerified) {
    if (att) sections.push(renderAttestationSummary(report, att, cb));
    if (statusCallout) sections.push(statusCallout);
    sections.push(renderInFlightCard(report, state, cb));
    sections.push(fileInput);
  } else if (att) {
    if (statusCallout && isVerified) {
      sections.push(statusCallout);
    }
    sections.push(renderAttestationSummary(report, att, cb));

    const rerunLabel = isVerified
      ? 'Run locally or inspect another verification report'
      : !att.buildPassed || !att.axiomClean
        ? 'Re-run verification or try another method'
        : 'Run Sigstore-attested verification or upload another report';
    const rerunToggleText = !att.buildPassed || !att.axiomClean ? 'Re-run' : 'Options';
    const shouldAutoOpenRerun =
      Boolean(state.rerunOpen) ||
      Boolean(
        statusCallout &&
          !isVerified &&
          (state.statusKind === 'error' || state.statusKind === 'warn'),
      ) ||
      Boolean(state.highlightFallback);

    sections.push(
      h(
        'details',
        {
          className: 'card quiet-details',
          id: 'rerun-verification-disclosure',
          open: shouldAutoOpenRerun,
        },
        h(
          'summary',
          {
            className: 'quiet-summary',
            onClick: (e) => {
              e.preventDefault();
              cb.onChangeState({ rerunOpen: !shouldAutoOpenRerun }, true);
            },
          },
          h('span', { className: 'quiet-summary-title' }, rerunLabel),
          h('span', { className: 'quiet-toggle' }, rerunToggleText),
        ),
        h(
          'div',
          { className: 'quiet-body' },
          renderRunnerCard(report, state, cb, fileInput, !isVerified ? statusCallout : null, true),
        ),
      ),
    );
  } else {
    sections.push(renderRunnerCard(report, state, cb, fileInput, statusCallout, false));
  }

  return h(
    'div',
    {
      className: 'kernel-workspace',
      id: 'dynamic-verification-panel',
      role: 'tabpanel',
      ariaLabel: 'Clean-Room Kernel Verification',
    },
    ...sections,
  );
}
