import { buildIssueReportUrl } from '../../core/export';
import type { CategoryVerdict, Finding, ScorecardReportV1 } from '../../core/types';
import { h } from '../dom';

export interface ScorecardCallbacks {
  onAuditLatestHead: (defaultBranch: string) => void;
}

function tierClass(tier: ScorecardReportV1['summary']['tier']): string {
  if (tier === 'Gold') return 'tier-gold';
  if (tier === 'Silver') return 'tier-silver';
  return 'tier-bronze';
}

function statusClass(status: CategoryVerdict['status']): string {
  if (status === 'Pass') return 'status-pass';
  if (status === 'Warn') return 'status-warn';
  return 'status-fail';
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
  const summaryLabel = summaryBits.length > 0 ? summaryBits.join(' · ') : 'All checks clean';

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
        h('span', { className: 'cat-mode' }, cat.surveyModes.join(', ')),
      ),
      h('span', { className: 'cat-counts' }, summaryLabel),
    ),
    h(
      'div',
      { className: 'cat-body' },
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

export function renderScorecard(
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

  const banner = h(
    'section',
    { className: 'card scorecard-banner', ariaLabel: 'Scorecard Executive Summary' },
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
          summary.incompleteScan
            ? h('span', { className: 'status-pill status-warn' }, `Incomplete (${summary.failedFetchCount} skipped)`)
            : null,
          summary.operationalCoreModel
            ? h('span', { className: 'pill' }, 'Zero-Mathlib Core Model')
            : null,
        ),
        h(
          'div',
          { className: 'banner-target' },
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
        ),
      ),
      h('span', { className: 'timestamp-label' }, `Audited ${new Date(report.generatedAt).toLocaleString()}`),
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
      { className: 'metrics-grid' },
      h(
        'div',
        { className: 'metric-tile' },
        h('span', { className: 'metric-label' }, 'Toolchain'),
        h('span', { className: 'metric-value mono' }, summary.leanToolchain ?? 'Unpinned'),
      ),
      h(
        'div',
        { className: 'metric-tile' },
        h('span', { className: 'metric-label' }, 'Paper-Owned LoC'),
        h(
          'span',
          { className: 'metric-value' },
          summary.ownedLoc.toLocaleString(),
          summary.excludedLoc > 0
            ? h('span', { className: 'metric-sub' }, ` (+${summary.excludedLoc.toLocaleString()} excl.)`)
            : null,
        ),
      ),
      h(
        'div',
        { className: 'metric-tile' },
        h('span', { className: 'metric-label' }, 'Lean Files / Theorems'),
        h('span', { className: 'metric-value' }, `${summary.ownedLeanFiles} / ${summary.theoremCount}`),
      ),
      h(
        'div',
        { className: 'metric-tile' },
        h('span', { className: 'metric-label' }, 'Authoring Paradigm'),
        h('span', { className: 'metric-value mono' }, summary.authoringParadigm),
      ),
    ),

    summary.goldEvidence.length > 0
      ? h(
          'div',
          { className: 'evidence-row' },
          h('span', { className: 'evidence-label' }, 'Detected audit evidence:'),
          ...summary.goldEvidence.map((ev) => h('span', { className: 'evidence-pill' }, ev)),
        )
      : null,

    h(
      'p',
      { className: 'trust-line' },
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
  );

  const matrix = h(
    'section',
    { className: 'card', ariaLabel: 'Six-Category Grading Matrix' },
    h('h2', null, '6-Category Grading Matrix'),
    h(
      'div',
      { className: 'cat-matrix' },
      ...report.categories.map((cat) => renderCategoryRow(report, cat)),
    ),
  );

  return h('div', { className: 'scorecard-stack' }, banner, matrix);
}
