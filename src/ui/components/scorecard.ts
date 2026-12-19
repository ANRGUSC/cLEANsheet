import { rejectedCheck } from '../../core/dynamic/evidence';
import { isCryptographicallyVerifiedAttestation } from '../../core/dynamic';
import { buildFindingMarkdown, buildIssueReportUrl } from '../../core/export';
import { CITATION_META, TOOL_META } from '../../core/metadata';
import type { CategoryVerdict, Finding, ScorecardReportV1 } from '../../core/types';
import { copyToClipboard, flashButtonLabel, h } from '../dom';
import { renderExportActions } from './export-bar';
import { renderFindingsAndFixes } from './findings-panel';
import { openGlossaryPanel } from './glossary';
import { openLimitationsPanel } from './limitations';

export interface ScorecardCallbacks {
  onAuditLatestHead: (defaultBranch: string) => void;
  onOpenKernelVerification?: () => void;
}

function tierClass(tier: ScorecardReportV1['summary']['tier']): string {
  if (tier === 'Gold') return 'tier-gold';
  if (tier === 'Silver') return 'tier-silver';
  return 'tier-bronze';
}

function verdictBorderClass(tier: ScorecardReportV1['summary']['tier']): string {
  if (tier === 'Gold') return 'verdict-gold';
  if (tier === 'Silver') return 'verdict-silver';
  return 'verdict-bronze';
}

function statusClass(status: CategoryVerdict['status']): string {
  if (status === 'Pass') return 'status-pass';
  if (status === 'Warn') return 'status-warn';
  return 'status-fail';
}

function formatParadigmLabel(paradigm: ScorecardReportV1['summary']['authoringParadigm']): string {
  if (paradigm === 'P4') return 'Pinned Spec (P4)';
  if (paradigm === 'P3') return 'Blueprint (P3)';
  if (paradigm === 'P1') return 'Standard (P1)';
  return 'Unclassified';
}

/**
 * Synthesizes a plain-English 1-sentence executive takeaway explaining WHY the repo
 * received its tier so reviewers and authors grasp the outcome in <5 seconds.
 */
function buildVerdictHeadline(report: ScorecardReportV1): string {
  const { summary, categories, target } = report;
  const att = report.dynamicAttestation;
  const shaMatches = att ? att.commitSha.toLowerCase() === target.commitSha.toLowerCase() : false;
  const cryptoVerified = isCryptographicallyVerifiedAttestation(att, target);
  const kernelFailed = Boolean(att && (!shaMatches || !att.buildPassed || !att.axiomClean));

  if (summary.tier === 'Gold' && summary.verificationScope === 'dynamic-verified') {
    const thmCount = att?.checkedTheorems ?? summary.theoremCount;
    return `Clean-room Lean 4 kernel build & axiom audit verified (${thmCount} theorems, zero non-standard axioms).`;
  }

  if (summary.decisionReasons?.length) {
    const stage2 = kernelFailed
      ? ' Stage 2 reported issues.'
      : cryptoVerified && att
        ? ` Clean-room kernel build verified (${att.checkedTheorems} theorems).`
        : att
          ? ` Self-reported kernel result loaded (${att.checkedTheorems} theorems).`
          : '';
    return summary.decisionReasons.join('. ') + '.' + stage2;
  }

  // Fallback for saved Rubric 1.0.0 scorecards that predate `summary.decisionReasons`
  const failingCats = categories.filter((c) => c.status === 'Fail');
  const warningCats = categories.filter((c) => c.status === 'Warn');
  const failFindingCount = failingCats.reduce(
    (acc, c) => acc + c.findings.filter((f) => f.severity === 'fail').length,
    0,
  );
  const warnFindingCount = warningCats.reduce(
    (acc, c) => acc + c.findings.filter((f) => f.severity === 'warn').length,
    0,
  );

  if (summary.tier === 'Gold') {
    if (kernelFailed) {
      return 'All 6 static hygiene categories passed, but Stage 2 kernel verification reported issues.';
    }
    if (att) {
      return `All 6 static hygiene categories passed — self-reported kernel result loaded (${att.checkedTheorems} theorems).`;
    }
    return 'All 6 static hygiene categories passed — ready for Stage 2 kernel verification.';
  }

  const kernelNote = cryptoVerified && att
    ? ` Clean-room kernel build verified (${att.checkedTheorems} theorems).`
    : kernelFailed
      ? ' Stage 2 kernel verification also reported issues.'
      : '';

  if (failingCats.length > 0) {
    const countLabel =
      failFindingCount === 1 ? '1 blocking issue' : `${failFindingCount} blocking issues`;
    const names = failingCats
      .slice(0, 2)
      .map((c) => c.title)
      .join(' & ');
    const more = failingCats.length > 2 ? ` (+${failingCats.length - 2} more)` : '';
    const warnSuffix =
      warnFindingCount > 0
        ? ` and ${warnFindingCount} warning${warnFindingCount === 1 ? '' : 's'}`
        : '';
    return `${countLabel}${warnSuffix} in ${names}${more}.${kernelNote}`;
  }

  if (summary.incompleteScan) {
    return `Incomplete scan (${summary.failedFetchCount} file${summary.failedFetchCount === 1 ? '' : 's'} skipped) — Static Gold withheld until all files load.`;
  }

  if (warningCats.length > 0) {
    const countLabel =
      warnFindingCount === 1 ? '1 warning caps' : `${warnFindingCount} warnings cap`;
    const names = warningCats
      .slice(0, 2)
      .map((c) => c.title)
      .join(' & ');
    const more = warningCats.length > 2 ? ` (+${warningCats.length - 2} more)` : '';
    return `Zero blockers; ${countLabel} Static Hygiene at Silver (${names}${more}).${kernelNote}`;
  }

  return cryptoVerified && att
    ? `Static hygiene review complete; clean-room kernel build verified (${att.checkedTheorems} theorems).`
    : 'Static hygiene review complete.';
}

function renderDynamicBadgePill(report: ScorecardReportV1): HTMLElement | null {
  const att = report.dynamicAttestation;
  if (!att || report.summary.verificationScope === 'dynamic-verified') return null;

  const shaMatches = att.commitSha.toLowerCase() === report.target.commitSha.toLowerCase();
  const cryptoVerified = isCryptographicallyVerifiedAttestation(att, report.target);

  if (rejectedCheck(att.verificationEvidence)) {
    return h('span', { className: 'status-pill status-fail' }, 'Verification failed');
  }
  if (cryptoVerified) {
    return h(
      'span',
      {
        className: 'status-pill status-pass',
        title:
          'Clean-room offline lake build and transitive axiom audit passed on a verified GitHub-hosted runner. Resolve remaining Static Hygiene items to earn Verified Gold.',
      },
      att.verificationEvidence?.proofReplay.status === 'accepted' ? '✓ Proof export replayed' : '✓ Build and axioms verified',
    );
  }

  if (shaMatches && att.buildPassed && att.axiomClean) {
    return h(
      'span',
      {
        className: 'status-pill status-warn',
        title:
          'Uploaded or unattested dynamic build/axiom result. Use Shared Cloud for Verified Gold.',
      },
      'Self-Reported Dynamic Result',
    );
  }

  const failLabel = !shaMatches
    ? 'Kernel SHA Mismatch'
    : att.buildStatus === 'fail_no_default_target'
      ? 'Missing Default Target'
      : 'Kernel Check Failed';
  return h('span', { className: 'status-pill status-fail' }, failLabel);
}

function buildTrustLineText(report: ScorecardReportV1): string {
  const { summary, target } = report;
  const att = report.dynamicAttestation;

  if (summary.verificationScope === 'dynamic-verified') {
    return 'Static hygiene, offline build and transitive axiom checks passed. Semantic equivalence with manuscript prose still requires human review. ';
  }

  if (att) {
    const shaMatches = att.commitSha.toLowerCase() === target.commitSha.toLowerCase();
    if (isCryptographicallyVerifiedAttestation(att, target)) {
      return 'Clean-room lake build & transitive axiom audit passed (resolve remaining static items for Verified Gold). Semantic equivalence with manuscript prose still requires human review. ';
    }
    if (!shaMatches || !att.buildPassed || !att.axiomClean) {
      return 'Includes static hygiene + clean-room kernel verification (see kernel issues below). Semantic equivalence with manuscript prose still requires human review. ';
    }
    return 'Includes static hygiene + self-reported dynamic build/axiom result (unattested). Semantic equivalence with manuscript prose still requires human review. ';
  }

  return 'Static hygiene check only so far — run Step 2 (Kernel Verification) for offline lake build and transitive axiom checks. Prose equivalence always requires human review. ';
}

const PAPER_TERM_RULE_IDS = new Set([
  'post_hoc_paradigm_p1',
  'p4_challenge_stub_sorry',
  'missing_non_vacuity_witness',
  'missing_correspondence_table',
  'proof_bloat_over_20k',
  'missing_lean_toolchain',
  'missing_lakefile',
  'escaping_relative_dep',
  'operational_core_model',
]);

function hasPaperTerminology(finding: Finding): boolean {
  return (
    PAPER_TERM_RULE_IDS.has(finding.ruleId) ||
    /\b(Paper:|Mode #\d+|Paradigm P\d|\(P[134]\))/i.test(finding.message)
  );
}

function renderFindingRow(
  report: ScorecardReportV1,
  cat: CategoryVerdict,
  finding: Finding,
): HTMLElement {
  const issueUrl = buildIssueReportUrl({ report, finding });
  const locText = finding.path
    ? `${finding.path}${finding.line ? `:${finding.line}` : ''}`
    : undefined;

  let copyBtn: HTMLButtonElement | null = null;
  copyBtn = h(
    'button',
    {
      className: 'btn btn-small btn-ghost finding-copy-btn',
      type: 'button',
      title: 'Copy this finding with file:line and code snippet as Markdown',
      onClick: async () => {
        const md = buildFindingMarkdown(report, cat, finding);
        if (copyBtn && (await copyToClipboard(md))) {
          flashButtonLabel(copyBtn, 'Copied!');
        }
      },
    },
    'Copy',
  );

  const glossaryBtn = hasPaperTerminology(finding)
    ? h(
        'button',
        {
          className: 'finding-glossary-link',
          type: 'button',
          title: 'Open Terminology & Glossary for paper terms referenced in this finding',
          onClick: () => openGlossaryPanel(),
        },
        'Glossary',
      )
    : null;

  return h(
    'li',
    { className: `finding-item finding-${finding.severity}` },
    h(
      'div',
      { className: 'finding-head' },
      h('span', { className: `sev-badge sev-${finding.severity}` }, finding.severity.toUpperCase()),
      h('span', { className: 'finding-msg' }, finding.message),
      h(
        'div',
        { className: 'finding-actions' },
        copyBtn,
        glossaryBtn,
        h(
          'a',
          {
            className: 'dispute-link',
            href: issueUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
            title:
              'Opens a pre-filled GitHub Issue on ANRGUSC/cLEANsheet to report a false positive or edge case (GitHub login required)',
          },
          'Report false positive (GitHub ↗)',
        ),
      ),
    ),
    locText
      ? h(
          'div',
          { className: 'finding-meta' },
          finding.githubUrl
            ? h(
                'a',
                {
                  className: 'loc-link',
                  href: finding.githubUrl,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                },
                locText,
              )
            : h('span', { className: 'loc-plain' }, locText),
          finding.snippet ? h('code', { className: 'snippet-code' }, finding.snippet) : null,
        )
      : null,
  );
}

function renderCategoryRow(report: ScorecardReportV1, cat: CategoryVerdict): HTMLElement {
  const failCount = cat.findings.filter((f) => f.severity === 'fail').length;
  const warnCount = cat.findings.filter((f) => f.severity === 'warn').length;
  const infoCount = cat.findings.filter((f) => f.severity === 'info').length;

  const summaryBits: string[] = [];
  if (failCount > 0) summaryBits.push(`${failCount} fail`);
  if (warnCount > 0) summaryBits.push(`${warnCount} warn`);
  if (infoCount > 0) summaryBits.push(`${infoCount} note`);
  const summaryLabel = summaryBits.length > 0 ? summaryBits.join(' · ') : 'Clean';

  const shouldDefaultOpen = cat.status === 'Fail';

  return h(
    'details',
    { className: 'cat-row', open: shouldDefaultOpen },
    h(
      'summary',
      { className: 'cat-summary' },
      h(
        'div',
        { className: 'cat-summary-left' },
        h('span', { className: `status-pill ${statusClass(cat.status)}` }, cat.status),
        h('span', { className: 'cat-name' }, `${cat.id}. ${cat.title}`),
      ),
      h('span', { className: 'cat-counts' }, `${summaryLabel} ▾`),
    ),
    h(
      'div',
      { className: 'cat-body' },
      h(
        'div',
        { className: 'cat-survey-ref' },
        h('span', null, `Paper taxonomy: ${cat.surveyModes.join(', ')} · `),
        h(
          'a',
          {
            href: TOOL_META.paperPdfUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
            title: `${CITATION_META.authors} (${CITATION_META.year}), "${CITATION_META.shortTitle}"`,
          },
          'Read paper PDF ↗',
        ),
        ' · ',
        h(
          'button',
          {
            className: 'cat-glossary-link',
            type: 'button',
            onClick: () => openGlossaryPanel(),
          },
          'Glossary',
        ),
      ),
      cat.findings.length > 0
        ? h(
            'ul',
            { className: 'findings-list' },
            ...cat.findings.map((f) => renderFindingRow(report, cat, f)),
          )
        : h('p', { className: 'clean-note' }, 'No static issues detected in this category.'),
    ),
  );
}

/**
 * Renders the top-of-page Verdict Card (Tier, 1-line summary, inline Export menu,
 * compact single-row metrics strip, evidence pills, and concise trust line).
 */
export function renderVerdictCard(
  report: ScorecardReportV1,
  cb: ScorecardCallbacks,
): HTMLElement {
  const { target, summary } = report;
  const shortSha = target.commitSha.slice(0, 7);
  const isLocal = target.sourceKind === 'local-zip';

  const commitUrl =
    !isLocal && target.owner && target.repo
      ? `https://github.com/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/tree/${encodeURIComponent(target.commitSha)}${target.subdir ? `/${target.subdir.split('/').map(encodeURIComponent).join('/')}` : ''}`
      : undefined;

  const targetTitle = isLocal
    ? `Local archive: ${target.repo}`
    : `${target.owner}/${target.repo}@${shortSha}`;
  const reportIssueUrl = buildIssueReportUrl({ report });

  return h(
    'section',
    {
      className: `card scorecard-banner ${verdictBorderClass(summary.tier)}`,
      ariaLabel: 'Scorecard Executive Summary',
    },
    h(
      'div',
      { className: 'banner-top' },
      h(
        'div',
        { className: 'banner-identity' },
        h(
          'div',
          { className: 'banner-badges' },
          h('span', { className: `tier tier-lg ${tierClass(summary.tier)}` }, summary.badgeLabel),
          commitUrl
            ? h(
                'a',
                {
                  className: 'target-link',
                  href: commitUrl,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                },
                targetTitle,
              )
            : h('span', { className: 'target-link' }, targetTitle),
          !isLocal ? h('button', {
            className: 'btn btn-small btn-ghost', type: 'button',
            onClick: () => cb.onAuditLatestHead(target.commitSha),
          }, `Re-scan ${shortSha}`) : null,
          target.subdir ? h('span', { className: 'subdir-chip' }, `subdir: ${target.subdir}`) : null,
          !isLocal && target.defaultBranch && !target.isBehindDefaultBranchHead
            ? h(
                'button',
                {
                  className: 'btn btn-small btn-ghost rerun-latest-btn',
                  type: 'button',
                  title: `Pushed fixes to ${target.defaultBranch}? Click to re-audit the latest commit and generate a fresh scorecard.`,
                  onClick: () => cb.onAuditLatestHead(target.defaultBranch!),
                },
                'Re-run on Latest Commit',
              )
            : null,
          summary.incompleteScan
            ? h('span', { className: 'status-pill status-warn' }, `Incomplete (${summary.failedFetchCount} skipped)`)
            : null,
          summary.operationalCoreModel
            ? h('span', { className: 'pill' }, 'Zero-Mathlib Core Model')
            : null,
          renderDynamicBadgePill(report),
        ),
        h('p', { className: 'verdict-headline' }, buildVerdictHeadline(report)),
      ),
      renderExportActions(report),
    ),

    target.isBehindDefaultBranchHead && target.defaultBranch
      ? h(
          'div',
          { className: 'callout callout-warn' },
          h(
            'span',
            null,
            `This commit differs from the tip of ${target.defaultBranch} (currently viewing pinned commit ${shortSha}).`,
          ),
          h(
            'button',
            {
              className: 'btn btn-small btn-primary rerun-latest-btn',
              type: 'button',
              title: `Re-run cLEANsheet on the latest commit of ${target.defaultBranch}`,
              onClick: () => cb.onAuditLatestHead(target.defaultBranch!),
            },
            `Switch to ${target.defaultBranch}`,
          ),
        )
      : null,

    summary.incompleteScan
      ? h(
          'div',
          { className: 'callout callout-warn callout-stack' },
          h('strong', null, `Provisional tier. ${summary.failedFetchCount} file(s) could not be scanned.`),
          summary.scannedLeanFiles === undefined
            ? null
            : h('p', null, `${summary.scannedLeanFiles} of ${summary.ownedLeanFiles} owned Lean files scanned.`),
          summary.skippedFiles?.length
            ? h(
                'details',
                null,
                h('summary', null, `Skipped files (${summary.skippedFiles.length})`),
                h(
                  'ul',
                  null,
                  ...summary.skippedFiles.slice(0, 50).map((file) =>
                    h('li', null, h('code', null, file.path), ` — ${file.reason}`),
                  ),
                  summary.skippedFiles.length > 50
                    ? h('li', null, `… and ${(summary.skippedFiles.length - 50).toLocaleString()} more skipped file(s)`)
                    : null,
                ),
              )
            : null,
        )
      : null,

    h(
      'div',
      { className: 'metrics-strip' },
      h(
        'span',
        { className: 'metric-inline' },
        h('span', { className: 'metric-label-inline' }, 'Toolchain'),
        h('strong', { className: 'mono' }, summary.leanToolchain ?? 'Unpinned'),
      ),
      h(
        'span',
        { className: 'metric-inline' },
        h('span', { className: 'metric-label-inline' }, 'Owned LoC'),
        h(
          'strong',
          null,
          summary.ownedLoc.toLocaleString(),
          summary.excludedLoc > 0
            ? h('span', { className: 'metric-sub' }, ` (+${summary.excludedLoc.toLocaleString()} excl.)`)
            : null,
        ),
      ),
      h(
        'span',
        { className: 'metric-inline' },
        h('span', { className: 'metric-label-inline' }, 'Files / Theorems'),
        h('strong', null, `${summary.ownedLeanFiles} / ${summary.theoremCount}`),
      ),
      h(
        'span',
        { className: 'metric-inline' },
        h('span', { className: 'metric-label-inline' }, 'Style'),
        h('strong', null, formatParadigmLabel(summary.authoringParadigm)),
      ),
    ),

    h(
      'div',
      { className: 'trust-line' },
      h(
        'span',
        null,
        buildTrustLineText(report),
        h(
          'a',
          {
            className: 'trust-more-link',
            href: '#scope-limitations',
            onClick: (e) => {
              e.preventDefault();
              openLimitationsPanel();
            },
          },
          'Read limitations →',
        ),
      ),
      h(
        'div',
        { className: 'trust-line-right' },
        h(
          'a',
          {
            className: 'verdict-report-link',
            href: reportIssueUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
            title:
              'Opens a pre-filled GitHub Issue on ANRGUSC/cLEANsheet with this scorecard summary (GitHub login required)',
          },
          'Score look wrong? Open GitHub Issue ↗',
        ),
        h('span', { className: 'timestamp-label' }, `Audited ${new Date(report.generatedAt).toLocaleString()}`),
      ),
    ),
  );
}

/**
 * Renders the 6-category breakdown sorted by triage urgency (Fail → Warn → Pass),
 * keeping passing categories quiet and moving survey mode codes inside expanded details.
 */
export function renderCategoryMatrix(report: ScorecardReportV1): HTMLElement {
  const rank = (s: CategoryVerdict['status']): number =>
    s === 'Fail' ? 0 : s === 'Warn' ? 1 : 2;
  const ordered = [...report.categories].sort((a, b) => rank(a.status) - rank(b.status) || a.id - b.id);
  const reportIssueUrl = buildIssueReportUrl({ report });

  return h(
    'section',
    { className: 'card', ariaLabel: 'Six-Category Grading Matrix' },
    h(
      'div',
      { className: 'section-head-row' },
      h('h2', null, 'Category Breakdown'),
      h(
        'a',
        {
          className: 'category-report-link',
          href: reportIssueUrl,
          target: '_blank',
          rel: 'noopener noreferrer',
          title:
            'Opens a pre-filled GitHub Issue on ANRGUSC/cLEANsheet to report a misclassified category or false positive (GitHub login required)',
        },
        'Spot a false positive? Open GitHub Issue ↗',
      ),
    ),
    h(
      'div',
      { className: 'cat-matrix' },
      ...ordered.map((cat) => renderCategoryRow(report, cat)),
    ),
  );
}

/**
 * Renders both the Verdict Card and the unified Findings & Fixes card stacked together.
 */
export function renderScorecard(
  report: ScorecardReportV1,
  cb: ScorecardCallbacks,
): HTMLElement {
  return h(
    'div',
    { className: 'scorecard-stack' },
    renderVerdictCard(report, cb),
    renderFindingsAndFixes(report, { onOpenKernelTab: cb.onOpenKernelVerification }),
  );
}
