import {
  buildIssueReportUrl,
  evaluateStaticPreGate,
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
 * Renders the Option C Two-Tab Workspace Switcher (`1. Static Hygiene` | `2. Kernel Verification`)
 * directly below the persistent Verdict Card.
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
  if (failCount > 0) {
    staticPillText = `${failCount} blocker${failCount === 1 ? '' : 's'}`;
    staticPillClass = 'status-fail';
  } else if (warnCount > 0) {
    staticPillText = `${warnCount} warning${warnCount === 1 ? '' : 's'}`;
    staticPillClass = 'status-warn';
  }

  const preGate = evaluateStaticPreGate(report);
  const att = report.dynamicAttestation;
  const isVerified = report.summary.verificationScope === 'dynamic-verified';
  const isGithubPublic = report.target.sourceKind === 'github-public';

  let kernelPillEl: HTMLElement;
  if (isVerified) {
    kernelPillEl = h('span', { className: 'status-pill status-pass' }, '✓ Verified');
  } else if (state.inFlight) {
    const elapsedSec = Math.max(0, Math.floor((Date.now() - state.inFlight.startedAtMs) / 1000));
    kernelPillEl = h(
      'span',
      { className: 'status-pill status-info' },
      h('span', { className: 'live-dot', ariaHidden: 'true' }),
      h('span', { dataset: { liveTabElapsed: 'true' } }, formatElapsedTime(elapsedSec)),
    );
  } else if (att) {
    const failed = !att.buildPassed || !att.axiomClean;
    kernelPillEl = h(
      'span',
      { className: `status-pill ${failed ? 'status-fail' : 'status-warn'}` },
      failed ? 'Check Failed' : 'Self-Reported',
    );
  } else if (!isGithubPublic) {
    kernelPillEl = h('span', { className: 'status-pill status-muted' }, 'Local CLI');
  } else if (preGate.exceedsCompactCeiling) {
    kernelPillEl = h('span', { className: 'status-pill status-warn' }, 'Fork / CLI');
  } else if (!preGate.eligible) {
    kernelPillEl = h('span', { className: 'status-pill status-muted' }, 'Fix blockers first');
  } else {
    kernelPillEl = h('span', { className: 'status-pill status-warn' }, 'Next Step →');
  }

  return h(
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
      h(
        'span',
        { className: 'ws-tab-left' },
        h('span', { className: 'ws-tab-title' }, '1. Static Hygiene'),
        h('span', { className: 'ws-tab-sub' }, 'Stage 1 · Instant in-browser audit (6 categories)'),
      ),
      h('span', { className: `status-pill ${staticPillClass}` }, staticPillText),
    ),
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
      h(
        'span',
        { className: 'ws-tab-left' },
        h('span', { className: 'ws-tab-title' }, '2. Kernel Verification'),
        h('span', { className: 'ws-tab-sub' }, 'Stage 2 · Recommended next step for Verified Gold'),
      ),
      kernelPillEl,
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
          `${thms} theorems compiled offline with zero non-standard axioms · Sigstore OIDC attested.`,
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
    const failed = !att.buildPassed || !att.axiomClean;
    return h(
      'section',
      { className: `handoff-card ${failed ? 'is-muted' : ''}`, ariaLabel: 'Kernel Verification Result' },
      h(
        'div',
        { className: 'handoff-text' },
        h(
          'strong',
          null,
          failed ? 'Dynamic Kernel Check Reported Failures' : 'Self-Reported Dynamic Result Loaded',
        ),
        h(
          'span',
          { className: 'handoff-sub' },
          failed
            ? 'Open Kernel Verification to inspect build errors or non-standard axioms.'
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
          ? 'Static Gold does not compile your repository. For repos over 15k LoC, complete Stage 2 via Your Own GitHub Fork to earn Verified Gold.'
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

type DynamicCheckStatus = 'Pass' | 'Warn' | 'Fail' | 'Skipped';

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
  if (upgradedGold) {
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
  return `Build and axiom audit passed (${att.checkedTheorems} theorems) from a self-reported result — run via Shared Cloud or Your Own Fork for Sigstore-attested Verified Gold.`;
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
  const trustedProvenance = isTrustedRunnerProvenance(att, report.target.commitSha);
  const cryptoVerified = isCryptographicallyVerifiedAttestation(att, report.target.commitSha);
  const upgradedGold = report.summary.verificationScope === 'dynamic-verified';
  const nonStdAxioms = hasNonStandardAxiomFindings(att);
  const primaryLib = inferPrimaryLibName(report, att);

  let badgeText = 'Self-Reported Dynamic Result';
  let badgeClass = 'status-warn';
  if (upgradedGold) {
    badgeText = 'Verified Gold (Sigstore OIDC)';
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
    badgeText = 'Verified Kernel Replay (Static < Gold)';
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
    axiomSummary = `Clean (${att.checkedTheorems} theorems)${att.auditedViaFallback ? ' · via fallback' : ''}`;
    const stdList =
      att.standardAxiomsUsed && att.standardAxiomsUsed.length > 0
        ? att.standardAxiomsUsed.join(', ')
        : 'none (pure constructive)';
    axiomBody.push(
      h(
        'p',
        { className: 'clean-note' },
        `Audited ${att.checkedTheorems} theorem${att.checkedTheorems === 1 ? '' : 's'}${att.targetModulesCount ? ` across ${att.targetModulesCount} module${att.targetModulesCount === 1 ? '' : 's'}` : ''}${att.auditedViaFallback ? ' (via fallback build targets)' : ''}. Standard axioms used: ${stdList}.`,
      ),
    );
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
      ? `GitHub-hosted · ${att.source === 'github-sigstore-attestation' ? 'Sigstore OIDC' : 'ANRG verify.yml'}`
      : att.source === 'uploaded-file'
        ? 'Self-Reported (local upload)'
        : `Self-Reported (${att.runnerEnvironment ?? 'unverified'})`;

  const provBody: Array<HTMLElement | string | null> = [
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
        'Use Shared Cloud or Your Own GitHub Fork for Verified Gold',
        'Uploaded local JSON files and unattested check runs are honestly labeled Self-Reported. Run via ANRG Shared Cloud or Your Own GitHub Fork to mint a Sigstore-attested Verified Gold badge.',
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

  // Optional 4th row only when dynamic passed on a trusted runner, but Static < Gold blocks Verified Gold
  if (att.buildPassed && att.axiomClean && report.summary.tier !== 'Gold') {
    rows.push({
      id: 'static-gold-gate',
      title: '4. Stage 1 Static Hygiene Gate',
      status: 'Warn',
      summary: `Static ${report.summary.tier} (Gold required)`,
      defaultOpen: true,
      body: [
        h(
          'p',
          { className: 'dynamic-check-note' },
          `Clean-room kernel verification passed, but Verified Gold also requires Stage 1 Static Gold (currently Static ${report.summary.tier}).`,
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
      className: `card dynamic-result-card${upgradedGold ? ' is-verified' : !att.buildPassed || !att.axiomClean ? ' is-failed' : ''}`,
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

function renderComparisonCard(): HTMLElement {
  return h(
    'section',
    { className: 'card kernel-explainer-card', ariaLabel: 'Stage 2: Earn Verified Gold' },
    h('h2', { className: 'kernel-section-title' }, 'Stage 2 of 2: Earn cLEANsheet Verified Gold'),
    h(
      'p',
      { className: 'dynamic-muted' },
      'Static Gold is only Stage 1 (source hygiene). Running Clean-Room Kernel Verification (~2–5 min) proves your repository compiles offline with zero hidden transitive axioms and upgrades your badge to our highest certification: Verified Gold.',
    ),
    h(
      'div',
      { className: 'diff-table-wrap' },
      h(
        'table',
        { className: 'diff-table' },
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            h('th', null, 'What gets checked'),
            h('th', null, 'Tab 1: Static Hygiene (Done)'),
            h('th', null, 'Tab 2: Clean-Room Build (This Tab)'),
          ),
        ),
        h(
          'tbody',
          null,
          h(
            'tr',
            null,
            h('td', null, 'Textual ', h('code', null, 'sorry'), ', ', h('code', null, 'unsafe'), ', packaging & bloat'),
            h('td', { className: 'diff-yes' }, '✓ Checked instantaneously'),
            h('td', { className: 'diff-yes' }, '✓ Enforced as pre-gate'),
          ),
          h(
            'tr',
            null,
            h('td', null, 'Offline ', h('code', null, 'lake build'), ' (', h('code', null, '--network=none'), ')'),
            h('td', { className: 'diff-no' }, '— Not executed'),
            h('td', { className: 'diff-yes' }, '✓ Compiled from scratch in sandbox'),
          ),
          h(
            'tr',
            null,
            h('td', null, 'Transitive dependency axioms (', h('code', null, 'Lean.collectAxioms'), ')'),
            h('td', { className: 'diff-no' }, '— Not inspected'),
            h('td', { className: 'diff-yes' }, '✓ Audited across every theorem'),
          ),
          h(
            'tr',
            null,
            h('td', null, 'Badge & permanent commit cache'),
            h('td', null, h('strong', null, 'Static Gold'), ' (or Silver / Bronze)'),
            h('td', { className: 'diff-yes' }, h('strong', null, 'Verified Gold'), ' (Sigstore OIDC)'),
          ),
        ),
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

function renderRunnerAccordion(
  report: ScorecardReportV1,
  state: DynamicPanelState,
  cb: DynamicPanelCallbacks,
  fileInput: HTMLElement,
  inlineStatusCallout: HTMLElement | null = null,
): HTMLElement {
  const preGate = evaluateStaticPreGate(report);
  const isGithubPublic = report.target.sourceKind === 'github-public';
  const selected = resolveSelectedMethod(report, state);
  const cloudBlocked = !state.workerConfigured || !preGate.eligible;
  const cliCmd = buildLocalCliCommand(report);

  const selectMethod = (method: DynamicRunnerMethod) => {
    cb.onChangeState({ selectedMethod: method }, true);
  };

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
          'We selected ',
          h('strong', null, 'Your Own GitHub Fork'),
          ' below so you still earn official ',
          h('strong', null, 'Verified Gold'),
          ' without shared-runner limits.',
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
            'Shared Cloud Verifier Pre-Gate (≤ 15k LoC · Official Toolchain · Zero Soundness Bypasses)',
          ),
          cb.onSwitchToStaticTab
            ? h(
                'button',
                {
                  className: 'btn btn-small btn-secondary',
                  type: 'button',
                  onClick: () => cb.onSwitchToStaticTab?.(),
                },
                '← Back to Fix Static Blockers',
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

  // Option A: ANRG Shared Cloud Verifier
  const cloudStatusText = !state.workerConfigured
    ? 'Worker not configured'
    : preGate.exceedsCompactCeiling
      ? 'Over 15k LoC'
      : !preGate.eligible
        ? 'Fix static blockers first'
        : 'Recommended · Verified Gold';

  const cloudOption = isGithubPublic
    ? h(
        'div',
        {
          className: `acc-option${selected === 'cloud' ? ' is-selected' : ''}${cloudBlocked ? ' is-disabled' : ''}`,
          id: 'shared-cloud-section',
        },
        h(
          'button',
          {
            className: 'acc-head',
            type: 'button',
            ariaExpanded: selected === 'cloud' ? 'true' : 'false',
            onClick: () => selectMethod('cloud'),
          },
          h(
            'div',
            { className: 'acc-head-left' },
            h('span', { className: 'radio-dot', ariaHidden: 'true' }),
            h(
              'span',
              null,
              h('span', { className: 'acc-title' }, 'ANRG Shared Cloud Verifier'),
              h(
                'span',
                { className: 'acc-sub' },
                'Easiest · Free GitHub Actions runner · Repos ≤ 15k LoC · Permanently cached by commit SHA',
              ),
            ),
          ),
          h(
            'span',
            { className: `status-pill ${cloudBlocked ? 'status-muted' : 'status-pass'}` },
            cloudStatusText,
          ),
        ),
        selected === 'cloud'
          ? h(
              'div',
              { className: 'acc-body' },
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
                              'Strictly for abuse mitigation & fair rate limiting on ANRG’s free shared runner (verifies your account is ≥ 30 days old · up to 10 builds/UTC day).',
                            ),
                            h(
                              'p',
                              { className: 'oauth-privacy-line' },
                              h('strong', null, 'What it allows us to do: '),
                              'Nothing with your code or repos. Requests ',
                              h('strong', null, 'zero repository scopes, zero write permissions, and zero email access'),
                              ' — we only read your public username, user ID, and account creation date, then immediately discard GitHub’s token on the server.',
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
                        ? 'Verification Worker not configured in this build — choose Your Own GitHub Fork or Local Docker CLI below.'
                        : 'Shared Cloud Verifier is unavailable for this commit — choose one of the options below.',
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
            )
          : null,
      )
    : null;

  // Option B: Your Own GitHub Fork
  const forkHighlighted =
    state.highlightFallback === 'reviewer-fork' || preGate.exceedsCompactCeiling;
  const forkOption = isGithubPublic
    ? h(
        'div',
        {
          className: `acc-option${selected === 'fork' ? ' is-selected' : ''}${forkHighlighted ? ' dynamic-option-highlight' : ''}`,
          id: 'reviewer-fork-section',
        },
        h(
          'button',
          {
            className: 'acc-head',
            type: 'button',
            ariaExpanded: selected === 'fork' ? 'true' : 'false',
            onClick: () => selectMethod('fork'),
          },
          h(
            'div',
            { className: 'acc-head-left' },
            h('span', { className: 'radio-dot', ariaHidden: 'true' }),
            h(
              'span',
              null,
              h('span', { className: 'acc-title' }, 'Your Own GitHub Fork'),
              h(
                'span',
                { className: 'acc-sub' },
                'Uses your free GitHub Actions minutes · No 15k LoC cap · No shared daily limit',
              ),
            ),
          ),
          h(
            'span',
            { className: 'status-pill status-pass' },
            forkHighlighted ? 'Best Fit · Verified Gold' : 'Mints Verified Gold',
          ),
        ),
        selected === 'fork'
          ? h(
              'div',
              { className: 'acc-body' },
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
                  onInput: (e) =>
                    cb.onChangeState({ forkRepo: (e.target as HTMLInputElement).value }),
                }),
                h('input', {
                  id: 'reviewer-fork-pat-input',
                  className: 'text-input',
                  type: 'password',
                  placeholder: 'Transient PAT (actions:write on your fork only)',
                  value: state.forkPat,
                  autocomplete: 'off',
                  onInput: (e) =>
                    cb.onChangeState({ forkPat: (e.target as HTMLInputElement).value }),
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
                    onClick: () =>
                      cb.onCheckGithubAttestations(state.forkRepo.trim() || undefined),
                  },
                  'Verify Fork Attestation',
                ),
              ),
            )
          : null,
      )
    : null;

  // Option C: Local Docker CLI & JSON Upload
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

  const cliOption = h(
    'div',
    {
      className: `acc-option${selected === 'cli' ? ' is-selected' : ''}`,
      id: 'local-cli-section',
    },
    h(
      'button',
      {
        className: 'acc-head',
        type: 'button',
        ariaExpanded: selected === 'cli' ? 'true' : 'false',
        onClick: () => selectMethod('cli'),
      },
      h(
        'div',
        { className: 'acc-head-left' },
        h('span', { className: 'radio-dot', ariaHidden: 'true' }),
        h(
          'span',
          null,
          h('span', { className: 'acc-title' }, 'Local Docker CLI & Upload Result JSON'),
          h(
            'span',
            { className: 'acc-sub' },
            'Best for private repos, double-blind submissions, or offline local debugging',
          ),
        ),
      ),
      h('span', { className: 'status-pill status-warn' }, 'Self-Reported Result'),
    ),
    selected === 'cli'
      ? h(
          'div',
          { className: 'acc-body' },
          h(
            'p',
            { className: 'dynamic-option-desc' },
            'Run offline Docker verification on your own machine and upload ',
            h('code', null, 'cleansheet-dynamic.v2.json'),
            ' to inspect static + dynamic results side-by-side (labeled Self-Reported unless Sigstore-attested).',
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
        )
      : null,
  );

  return h(
    'section',
    { className: 'card kernel-runner-card', ariaLabel: 'Choose ONE Way to Run Verification' },
    h(
      'div',
      { className: 'kernel-runner-head' },
      h(
        'h2',
        { className: 'kernel-section-title' },
        isGithubPublic ? 'Choose ONE Way to Run Verification' : 'Run Local Offline Verification',
      ),
      h(
        'p',
        { className: 'dynamic-muted' },
        isGithubPublic
          ? 'All three methods run the exact same clean-room verifier — pick whichever single option fits your repository.'
          : 'Local .zip archives stay strictly offline in your browser. Run the Docker CLI locally and upload the resulting JSON.',
      ),
    ),
    inlineStatusCallout,
    preGateCallout,
    h(
      'div',
      { className: 'or-accordion' },
      cloudOption,
      isGithubPublic ? h('div', { className: 'or-divider', ariaHidden: 'true' }, 'OR') : null,
      forkOption,
      isGithubPublic ? h('div', { className: 'or-divider', ariaHidden: 'true' }, 'OR') : null,
      cliOption,
    ),
    fileInput,
  );
}

/**
 * Renders the Option C Tab 2 (`Kernel Verification`) workspace:
 * - Verified Gold / dynamic result summary (with re-verify options tucked inside `<details>`)
 * - Live async progress card with stage pipeline & reload recovery
 * - Plain-English Static vs. Clean-Room comparison table + Exclusive OR runner accordion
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

  if (att) {
    if (statusCallout && (isVerified || state.inFlight)) {
      sections.push(statusCallout);
    }
    sections.push(renderAttestationSummary(report, att, cb));
  }

  if (state.inFlight && !isVerified) {
    if (statusCallout && !att) sections.push(statusCallout);
    sections.push(renderInFlightCard(report, state, cb));
    sections.push(fileInput);
  } else if (isVerified) {
    if (statusCallout && !att) sections.push(statusCallout);
    // Already cryptographically Verified Gold: tuck alternative/local CLI runner inside a quiet <details>
    sections.push(
      h(
        'details',
        { className: 'card quiet-details' },
        h(
          'summary',
          { className: 'quiet-summary' },
          h(
            'span',
            { className: 'quiet-summary-title' },
            'Need to run locally or inspect another verification report?',
          ),
          h('span', { className: 'quiet-toggle' }, 'Options'),
        ),
        h('div', { className: 'quiet-body' }, renderRunnerAccordion(report, state, cb, fileInput)),
      ),
    );
  } else {
    sections.push(renderComparisonCard());
    // Place status/error/fallback callouts right inside the Runner Card above the OR accordion
    // so the user sees them immediately without scrolling up past the comparison table.
    sections.push(renderRunnerAccordion(report, state, cb, fileInput, statusCallout));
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
