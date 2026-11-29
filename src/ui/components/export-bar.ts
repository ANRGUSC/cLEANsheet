import {
  buildIssueReportUrl,
  buildShieldsBadgeMarkdown,
  formatReportJson,
  formatReportMarkdown,
} from '../../core/export';
import type { ScorecardReportV1 } from '../../core/types';
import { copyToClipboard, downloadTextFile, flashButtonLabel, h } from '../dom';

export function renderExportBar(report: ScorecardReportV1): HTMLElement {
  const badgeMd = buildShieldsBadgeMarkdown(report);
  const issueUrl = buildIssueReportUrl({ report });
  const shortSha = report.target.commitSha.slice(0, 7);
  const safeRepo = (report.target.repo || 'artifact').replace(/[^A-Za-z0-9_.-]/g, '_');

  const copyPermalinkBtn = report.target.permalink
    ? h(
        'button',
        {
          className: 'btn btn-small btn-secondary',
          type: 'button',
          onClick: async (e) => {
            const btn = e.currentTarget as HTMLButtonElement | null;
            if (report.target.permalink && (await copyToClipboard(report.target.permalink)) && btn) {
              flashButtonLabel(btn, 'Permalink copied!');
            }
          },
        },
        'Copy Permalink',
      )
    : null;

  const copyBadgeBtn = h(
    'button',
    {
      className: 'btn btn-small btn-secondary',
      type: 'button',
      onClick: async (e) => {
        const btn = e.currentTarget as HTMLButtonElement | null;
        if ((await copyToClipboard(badgeMd)) && btn) {
          flashButtonLabel(btn, 'Badge Markdown copied!');
        }
      },
    },
    'Copy README Badge',
  );

  const copyMdBtn = h(
    'button',
    {
      className: 'btn btn-small btn-secondary',
      type: 'button',
      onClick: async (e) => {
        const btn = e.currentTarget as HTMLButtonElement | null;
        if ((await copyToClipboard(formatReportMarkdown(report))) && btn) {
          flashButtonLabel(btn, 'Markdown copied!');
        }
      },
    },
    'Copy Markdown',
  );

  const downloadJsonBtn = h(
    'button',
    {
      className: 'btn btn-small btn-secondary',
      type: 'button',
      onClick: () => {
        downloadTextFile(
          `cleansheet-${safeRepo}-${shortSha}.v1.json`,
          formatReportJson(report),
          'application/json',
        );
      },
    },
    'Download JSON',
  );

  const printBtn = h(
    'button',
    {
      className: 'btn btn-small btn-secondary',
      type: 'button',
      onClick: () => window.print(),
    },
    'Print / PDF',
  );

  const reportBugLink = h(
    'a',
    {
      className: 'btn btn-small btn-ghost',
      href: issueUrl,
      target: '_blank',
      rel: 'noopener noreferrer',
    },
    'Report Bug / False Positive',
  );

  return h(
    'section',
    { className: 'card export-card', ariaLabel: 'Share and Export Scorecard' },
    h(
      'div',
      { className: 'export-row' },
      copyPermalinkBtn,
      copyBadgeBtn,
      copyMdBtn,
      downloadJsonBtn,
      printBtn,
      reportBugLink,
    ),
    h(
      'details',
      { className: 'badge-preview-box' },
      h('summary', { className: 'tiny-summary' }, 'Preview README badge Markdown'),
      h('pre', { className: 'template-pre' }, h('code', null, badgeMd)),
    ),
  );
}
