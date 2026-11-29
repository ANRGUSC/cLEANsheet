import { buildIssueReportUrl } from '../../core/export';
import { CITATION_META, TOOL_META } from '../../core/metadata';
import type { CategoryVerdict, Finding, ScorecardReportV1 } from '../../core/types';
import { h } from '../dom';
import { renderExportActions } from './export-bar';
import { openGlossaryPanel } from './glossary';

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
  const { summary, categories } = report;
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

  if (summary.tier === 'Gold' && summary.verificationScope === 'dynamic-verified') {
    const att = report.dynamicAttestation;
    const thmCount = att?.checkedTheorems ?? summary.theoremCount;
    return `Clean-room Lean 4 kernel build & axiom audit verified (${thmCount} theorems, zero non-standard axioms).`;
  }

  if (summary.tier === 'Gold') {
    const ev =
      summary.goldEvidence.length > 0
        ? ` — ${summary.goldEvidence.slice(0, 2).join(' · ')}.`
        : '.';
    return `All 6 static hygiene categories passed${ev}`;
  }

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
    return `${countLabel}${warnSuffix} in ${names}${more}.`;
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
    return `Zero blockers; ${countLabel} this audit at Silver (${names}${more}).`;
  }

  return 'Static hygiene review complete.';
}

function renderFindingRow(report: ScorecardReportV1, finding: Finding): HTMLElement {
  const issueUrl = buildIssueReportUrl({ report, finding });
  const locText = finding.path
    ? `${finding.path}${finding.line ? `:${finding.line}` : ''}`
    : undefined;

  return h(
    'li',
    { className: `finding-item finding-${finding.severity}` },
    h(
      'div',
      { className: 'finding-head' },
      h('span', { className: `sev-badge sev-${finding.severity}` }, finding.severity.toUpperCase()),
      h('span', { className: 'finding-msg' }, finding.message),
      h(
        'a',
        {
          className: 'dispute-link',
          href: issueUrl,
          target: '_blank',
          rel: 'noopener noreferrer',
          title: 'Report a false positive or edge case on GitHub',
        },
        'Report false positive',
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
            ...cat.findings.map((f) => renderFindingRow(report, f)),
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
          target.subdir ? h('span', { className: 'subdir-chip' }, `subdir: ${target.subdir}`) : null,
          summary.incompleteScan
            ? h('span', { className: 'status-pill status-warn' }, `Incomplete (${summary.failedFetchCount} skipped)`)
            : null,
          summary.operationalCoreModel
            ? h('span', { className: 'pill' }, 'Zero-Mathlib Core Model')
            : null,
          report.dynamicAttestation && summary.verificationScope !== 'dynamic-verified'
            ? h(
                'span',
                {
                  className: `status-pill ${
                    report.dynamicAttestation.buildPassed && report.dynamicAttestation.axiomClean
                      ? 'status-warn'
                      : 'status-fail'
                  }`,
                },
                report.dynamicAttestation.buildPassed && report.dynamicAttestation.axiomClean
                  ? 'Self-Reported Dynamic Result'
                  : 'Dynamic Check Failed',
              )
            : null,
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
            `Viewing pinned commit ${shortSha}. Newer commits exist on ${target.defaultBranch}.`,
          ),
          h(
            'button',
            {
              className: 'btn btn-small btn-secondary',
              type: 'button',
              onClick: () => cb.onAuditLatestHead(target.defaultBranch!),
            },
            `Audit latest ${target.defaultBranch}`,
          ),
        )
      : null,

    summary.incompleteScan
      ? h(
          'div',
          { className: 'callout callout-warn' },
          `${summary.failedFetchCount} file(s) could not be fetched or exceeded size limits. Static Gold is withheld until a complete scan succeeds.`,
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

    summary.goldEvidence.length > 0
      ? h(
          'div',
          { className: 'evidence-row' },
          h('span', { className: 'evidence-label' }, 'Detected evidence:'),
          ...summary.goldEvidence.map((ev) => h('span', { className: 'evidence-pill' }, ev)),
        )
      : null,

    summary.verificationScope === 'dynamic-verified'
      ? h(
          'div',
          { className: 'cert-ladder-strip is-verified', id: 'cert-ladder-strip' },
          h(
            'div',
            { className: 'cert-ladder-text' },
            h('strong', null, '✓ Highest Certification Achieved — Stages 1 & 2 Complete'),
            h(
              'span',
              null,
              'Static hygiene passed AND offline clean-room kernel build + axiom audit cryptographically verified.',
            ),
          ),
          cb.onOpenKernelVerification
            ? h(
                'button',
                {
                  className: 'btn btn-small btn-secondary',
                  type: 'button',
                  onClick: () => cb.onOpenKernelVerification?.(),
                },
                'View Kernel Proof',
              )
            : null,
        )
      : summary.tier === 'Gold'
        ? h(
            'div',
            { className: 'cert-ladder-strip is-upgrade-ready', id: 'cert-ladder-strip' },
            h(
              'div',
              { className: 'cert-ladder-text' },
              h(
                'strong',
                null,
                'Stage 1 of 2 Complete — Higher Certification Available: cLEANsheet Verified Gold',
              ),
              h(
                'span',
                null,
                'Static Gold checks source hygiene only. Complete Stage 2 (Clean-Room Kernel Verification) to prove offline lake build + zero hidden axioms.',
              ),
            ),
            cb.onOpenKernelVerification
              ? h(
                  'button',
                  {
                    id: 'verdict-upgrade-gold-btn',
                    className: 'btn btn-small btn-primary',
                    type: 'button',
                    onClick: () => cb.onOpenKernelVerification?.(),
                  },
                  'Upgrade to Verified Gold →',
                )
              : null,
          )
        : h(
            'div',
            { className: 'cert-ladder-strip is-stage1', id: 'cert-ladder-strip' },
            h(
              'div',
              { className: 'cert-ladder-text' },
              h(
                'strong',
                null,
                'Certification Pipeline: Stage 1 of 2 (Static Hygiene) → Stage 2 (Verified Gold)',
              ),
              h(
                'span',
                null,
                'Resolve static items below to reach Static Gold, then run Clean-Room Kernel Verification for our highest Verified Gold badge.',
              ),
            ),
          ),

    h(
      'div',
      { className: 'trust-line' },
      h(
        'span',
        null,
        summary.verificationScope === 'dynamic-verified'
          ? 'Verified via clean-room kernel replay + static hygiene. Semantic equivalence with manuscript prose still requires Layer A review. '
          : 'Static hygiene check only — does not execute lake build, check transitive dependency axioms, or verify prose equivalence. ',
        h(
          'a',
          {
            className: 'trust-more-link',
            href: '#scope-limitations',
            onClick: (e) => {
              e.preventDefault();
              const panel = document.getElementById('scope-limitations') as HTMLDetailsElement | null;
              if (panel) {
                panel.open = true;
                panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
              }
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
            title: 'Pre-fills this scorecard summary into a GitHub issue on ANRGUSC/cLEANsheet',
          },
          'Score look wrong? Report an issue ↗',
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
          title: 'Report a misclassified category or false positive on GitHub',
        },
        'Spot a false positive? Report it ↗',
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
 * Renders both the Verdict Card and the Category Breakdown stacked together.
 */
export function renderScorecard(
  report: ScorecardReportV1,
  cb: ScorecardCallbacks,
): HTMLElement {
  return h(
    'div',
    { className: 'scorecard-stack' },
    renderVerdictCard(report, cb),
    renderCategoryMatrix(report),
  );
}
