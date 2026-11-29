import {
  evaluateStaticPreGate,
  isCryptographicallyVerifiedAttestation,
  TOOL_META,
  type DynamicAttestationV2,
  type ScorecardReportV1,
} from '../../core';
import { h } from '../dom';

export interface DynamicPanelState {
  open: boolean;
  busy: boolean;
  workerConfigured: boolean;
  passcode: string;
  oauthToken: string;
  forkRepo: string;
  forkPat: string;
  statusMessage?: string;
  statusKind?: 'info' | 'warn' | 'error' | 'success';
  queuedActionsUrl?: string;
  highlightFallback?: 'reviewer-fork' | 'local-cli';
  uploadedFileSha256?: string;
}

export interface DynamicPanelCallbacks {
  onToggleOpen: (open: boolean) => void;
  onChangeState: (patch: Partial<DynamicPanelState>) => void;
  onDispatchPublicPool: () => void;
  onDispatchReviewerFork: () => void;
  onCheckGithubAttestations: (attestationRepo?: string) => void;
  onUploadDynamicJson: (file: File) => void;
  onClearDynamicAttestation: () => void;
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

function renderAttestationSummary(
  report: ScorecardReportV1,
  att: DynamicAttestationV2,
  cb: DynamicPanelCallbacks,
): HTMLElement {
  const shaMatches = att.commitSha.toLowerCase() === report.target.commitSha.toLowerCase();
  const cryptoVerified = isCryptographicallyVerifiedAttestation(att, report.target.commitSha);
  const upgradedGold = report.summary.verificationScope === 'dynamic-verified';

  let badgeText = 'Self-Reported Dynamic Result';
  let badgeClass = 'status-warn';
  if (upgradedGold) {
    badgeText = 'Verified Gold (Sigstore OIDC)';
    badgeClass = 'status-pass';
  } else if (!att.buildPassed || !att.axiomClean) {
    badgeText = att.buildPassed ? 'Non-Standard Axioms Detected' : 'Clean-Room Build Failed';
    badgeClass = 'status-fail';
  } else if (cryptoVerified) {
    badgeText = 'Verified Kernel Replay (Static < Gold)';
    badgeClass = 'status-pass';
  }

  const provenanceText = cryptoVerified
    ? `${att.verifiedWorkflowRef ?? TOOL_META.verifyWorkflowRef} (${att.runnerEnvironment ?? 'github-hosted'})`
    : att.source === 'uploaded-file'
      ? 'Uploaded local cleansheet-dynamic.v2.json (Self-Reported — not Sigstore-attested)'
      : att.source === 'github-check-run'
        ? 'GitHub Check Run (unattested — verify via Sigstore digest for Verified Gold)'
        : `Self-Reported (${att.runnerEnvironment ?? 'unverified runner'})`;

  const actionLinkUrl = att.attestationUrl || att.checkRunUrl;

  return h(
    'div',
    { className: 'dynamic-result-box', id: 'dynamic-result-summary' },
    h(
      'div',
      { className: 'dynamic-result-head' },
      h('span', { className: `status-pill ${badgeClass}` }, badgeText),
      actionLinkUrl
        ? h(
            'a',
            {
              className: 'btn btn-small btn-ghost',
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
    !shaMatches
      ? h(
          'div',
          { className: 'callout callout-warn' },
          `Commit SHA mismatch: dynamic result is for ${att.commitSha.slice(0, 7)}, while this scorecard audits ${report.target.commitSha.slice(0, 7)}. Verified Gold requires an exact SHA match.`,
        )
      : null,
    h(
      'div',
      { className: 'metrics-strip' },
      h(
        'span',
        { className: 'metric-inline' },
        h('span', { className: 'metric-label-inline' }, 'Build'),
        h('strong', null, att.buildPassed ? 'Pass (--network=none)' : `Fail (${att.buildStatus ?? 'error'})`),
      ),
      h(
        'span',
        { className: 'metric-inline' },
        h('span', { className: 'metric-label-inline' }, 'Axioms'),
        h(
          'strong',
          null,
          att.axiomClean
            ? `Clean (${att.checkedTheorems} theorems)`
            : `${att.unexpectedAxioms.length} non-standard`,
        ),
      ),
      att.wallTimeSec !== undefined
        ? h(
            'span',
            { className: 'metric-inline' },
            h('span', { className: 'metric-label-inline' }, 'Wall Time'),
            h('strong', null, `${att.wallTimeSec.toFixed(1)}s`),
          )
        : null,
      h(
        'span',
        { className: 'metric-inline' },
        h('span', { className: 'metric-label-inline' }, 'Provenance'),
        h('strong', { className: 'mono' }, provenanceText),
      ),
    ),
    att.unexpectedAxioms.length > 0
      ? h(
          'div',
          { className: 'dynamic-axioms-list' },
          h('strong', null, 'Unexpected transitive axioms detected by Lean.collectAxioms:'),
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
        )
      : null,
    att.errorSummary
      ? h('pre', { className: 'template-code dynamic-error-pre' }, att.errorSummary)
      : null,
  );
}

/**
 * Renders the v2 Clean-Room Dynamic Verification panel supporting:
 * 1. Cached / Sigstore-verified results (`cLEANsheet Verified Gold`)
 * 2. Gated shared public runner pool dispatch (`POST /verify`)
 * 3. Reviewer Fork Runner fallback (`<reviewer>/cleansheet-runner`)
 * 4. Local CLI (`v2/cli/`) & in-browser `cleansheet-dynamic.v2.json` upload (`Self-Reported Dynamic Result`)
 */
export function renderDynamicPanel(
  report: ScorecardReportV1,
  state: DynamicPanelState,
  cb: DynamicPanelCallbacks,
): HTMLElement {
  const preGate = evaluateStaticPreGate(report);
  const att = report.dynamicAttestation;
  const isGithubPublic = report.target.sourceKind === 'github-public';

  const summaryPillText =
    report.summary.verificationScope === 'dynamic-verified'
      ? 'Verified Gold'
      : att
        ? att.buildPassed && att.axiomClean
          ? 'Self-Reported Dynamic Result'
          : 'Dynamic Check Failed'
        : state.queuedActionsUrl
          ? 'Verification Queued'
          : preGate.eligible && isGithubPublic
            ? 'Eligible for Clean-Room Verify'
            : preGate.exceedsCompactCeiling
              ? 'Exceeds 15k LoC Pool → Fork / CLI'
              : 'Local CLI / Upload Only';

  const summaryPillClass =
    report.summary.verificationScope === 'dynamic-verified'
      ? 'status-pass'
      : att && (!att.buildPassed || !att.axiomClean)
        ? 'status-fail'
        : att
          ? 'status-warn'
          : 'pill';

  const cliCmd = buildLocalCliCommand(report);

  const fileInput = h('input', {
    id: 'dynamic-json-input',
    className: 'visually-hidden',
    type: 'file',
    accept: '.json,application/json',
    onChange: (e) => {
      const input = e.target as HTMLInputElement;
      const file = input.files?.[0];
      if (file) cb.onUploadDynamicJson(file);
      input.value = '';
    },
  });

  const isOpen = state.open || Boolean(att) || Boolean(state.queuedActionsUrl);
  const detailsEl = h(
    'details',
    {
      className: 'card dynamic-panel',
      id: 'dynamic-verification-panel',
      open: isOpen,
      ariaLabel: 'Clean-Room Dynamic Verification (v2)',
    },
    h(
      'summary',
      {
        className: 'dynamic-panel-summary',
        onClick: (e) => {
          e.preventDefault();
          cb.onToggleOpen(!isOpen);
        },
      },
      h(
        'div',
        { className: 'dynamic-summary-left' },
        h('span', { className: 'pill' }, 'v2 Clean-Room Kernel'),
        h('span', { className: `status-pill ${summaryPillClass}` }, summaryPillText),
      ),
      h('span', { className: 'quiet-toggle' }, isOpen ? 'Hide' : 'Verify / Upload ▾'),
    ),
    h(
      'div',
      { className: 'dynamic-panel-body' },
      att ? renderAttestationSummary(report, att, cb) : null,

      state.statusMessage
        ? h(
            'div',
            {
              className: `callout ${
                state.statusKind === 'error'
                  ? 'callout-warn'
                  : state.statusKind === 'warn'
                    ? 'callout-warn'
                    : 'callout-info'
              }`,
            },
            h('span', null, state.statusMessage),
            state.queuedActionsUrl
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
          )
        : null,

      // v1 Static Pre-Gate explanation
      !preGate.eligible
        ? h(
            'div',
            { className: 'dynamic-pregate-box' },
            h(
              'div',
              { className: 'dynamic-subhead' },
              'Shared Public Pool Pre-Gate (≤ 15k LoC · Official Toolchain · Zero Soundness Bypasses)',
            ),
            h(
              'ul',
              { className: 'dynamic-reasons-list' },
              ...preGate.reasons.map((reason) => h('li', null, reason)),
            ),
          )
        : null,

      h(
        'div',
        { className: 'dynamic-grid' },
        // Option 1: Gated Shared Public Runner Pool (Cloudflare Worker -> public ubuntu-latest)
        isGithubPublic
          ? h(
              'div',
              { className: 'dynamic-option-card' },
              h('h3', { className: 'dynamic-option-title' }, '1. One-Click Shared Public Pool ($0)'),
              h(
                'p',
                { className: 'dynamic-option-desc' },
                'Runs offline `--network=none` clean-room `lake build` + `Lean.collectAxioms` on ANRG’s public ubuntu-latest runner with GitHub OIDC + Sigstore attestation (cached permanently by commit SHA).',
              ),
              state.workerConfigured && preGate.eligible
                ? h(
                    'div',
                    { className: 'dynamic-form-stack' },
                    h('input', {
                      id: 'verify-passcode-input',
                      className: 'input-field',
                      type: 'password',
                      placeholder: 'Conference / journal reviewer passcode (optional)',
                      value: state.passcode,
                      autocomplete: 'off',
                      onInput: (e) =>
                        cb.onChangeState({ passcode: (e.target as HTMLInputElement).value }),
                    }),
                    h('input', {
                      id: 'verify-oauth-input',
                      className: 'input-field',
                      type: 'password',
                      placeholder: 'Or GitHub OAuth token (account ≥ 30 days old)',
                      value: state.oauthToken,
                      autocomplete: 'off',
                      onInput: (e) =>
                        cb.onChangeState({ oauthToken: (e.target as HTMLInputElement).value }),
                    }),
                    h(
                      'div',
                      { className: 'inline-actions' },
                      h(
                        'button',
                        {
                          id: 'dispatch-public-pool-btn',
                          className: 'btn btn-small btn-primary',
                          type: 'button',
                          disabled: state.busy,
                          onClick: () => cb.onDispatchPublicPool(),
                        },
                        state.busy ? 'Dispatching…' : 'Run Clean-Room Verify',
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
                : h(
                    'div',
                    { className: 'inline-actions' },
                    h(
                      'span',
                      { className: 'dynamic-muted' },
                      !state.workerConfigured
                        ? 'Verification Worker not configured in this build — use Reviewer Fork or Local CLI.'
                        : 'Blocked by static pre-gate — use Reviewer Fork Runner or Local CLI.',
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

        // Option 2: Reviewer Fork Runner Fallback (<reviewer>/cleansheet-runner)
        isGithubPublic
          ? h(
              'div',
              {
                className: `dynamic-option-card ${
                  state.highlightFallback === 'reviewer-fork' || preGate.exceedsCompactCeiling
                    ? 'dynamic-option-highlight'
                    : ''
                }`,
                id: 'reviewer-fork-section',
              },
              h('h3', { className: 'dynamic-option-title' }, '2. Reviewer Fork Runner Fallback'),
              h(
                'p',
                { className: 'dynamic-option-desc' },
                'Bypass daily pool caps or the 15k LoC ceiling by dispatching on your own public fork of ',
                h(
                  'a',
                  {
                    href: TOOL_META.reviewerForkTemplateUrl,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                  },
                  'cleansheet-runner',
                ),
                ' (still mints Sigstore OIDC Verified Gold via ANRG’s reusable workflow).',
              ),
              h(
                'div',
                { className: 'dynamic-form-stack' },
                h('input', {
                  id: 'reviewer-fork-repo-input',
                  className: 'input-field',
                  type: 'text',
                  placeholder: '<your-username>/cleansheet-runner',
                  value: state.forkRepo,
                  onInput: (e) => cb.onChangeState({ forkRepo: (e.target as HTMLInputElement).value }),
                }),
                h('input', {
                  id: 'reviewer-fork-pat-input',
                  className: 'input-field',
                  type: 'password',
                  placeholder: 'Transient PAT (actions:write on your fork only)',
                  value: state.forkPat,
                  autocomplete: 'off',
                  onInput: (e) => cb.onChangeState({ forkPat: (e.target as HTMLInputElement).value }),
                }),
                h(
                  'div',
                  { className: 'inline-actions' },
                  h(
                    'button',
                    {
                      id: 'dispatch-reviewer-fork-btn',
                      className: 'btn btn-small btn-secondary',
                      type: 'button',
                      disabled: state.busy,
                      onClick: () => cb.onDispatchReviewerFork(),
                    },
                    'Dispatch on My Fork',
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
              ),
            )
          : null,

        // Option 3: Local CLI & Upload cleansheet-dynamic.v2.json
        h(
          'div',
          { className: 'dynamic-option-card' },
          h(
            'h3',
            { className: 'dynamic-option-title' },
            isGithubPublic ? '3. Local CLI & Upload Dynamic JSON' : 'Local CLI & Upload Dynamic JSON',
          ),
          h(
            'p',
            { className: 'dynamic-option-desc' },
            'Run offline Docker verification locally and upload `cleansheet-dynamic.v2.json` to inspect static + dynamic results side-by-side (labeled Self-Reported unless Sigstore-attested).',
          ),
          h('pre', { className: 'template-code dynamic-cli-cmd' }, cliCmd),
          h(
            'div',
            { className: 'inline-actions' },
            h(
              'button',
              {
                className: 'btn btn-small btn-ghost',
                type: 'button',
                onClick: async (e) => {
                  const btn = e.currentTarget as HTMLButtonElement | null;
                  try {
                    await navigator.clipboard.writeText(cliCmd);
                    if (btn) {
                      btn.textContent = 'CLI command copied!';
                      window.setTimeout(() => {
                        btn.textContent = 'Copy CLI Command';
                      }, 1800);
                    }
                  } catch {
                    // Clipboard unavailable
                  }
                },
              },
              'Copy CLI Command',
            ),
            h(
              'label',
              { className: 'btn btn-small btn-secondary', htmlFor: 'dynamic-json-input' },
              'Upload cleansheet-dynamic.v2.json',
            ),
            fileInput,
          ),
        ),
      ),
    ),
  );

  return detailsEl;
}
