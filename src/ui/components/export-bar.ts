import {
  buildIssueReportUrl,
  buildShieldsBadgeMarkdown,
  formatReportJson,
  formatReportMarkdown,
} from '../../core/export';
import { formatBibtexCitation } from '../../core/metadata';
import type { ScorecardReportV1 } from '../../core/types';
import { copyToClipboard, downloadTextFile, flashButtonLabel, h } from '../dom';

/**
 * Compact inline action cluster (`Copy Permalink` + `Export ▾` dropdown menu)
 * embedded directly in the Verdict Card header so actions never precede the grade.
 */
export function renderExportActions(report: ScorecardReportV1): HTMLElement {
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

  const badgePreview = h(
    'details',
    { className: 'export-menu-preview' },
    h('summary', { className: 'export-menu-preview-summary' }, 'Preview README badge Markdown'),
    h('pre', { className: 'template-pre' }, h('code', null, badgeMd)),
  );

  const menuBox = h(
    'div',
    { className: 'export-menu', role: 'menu', ariaLabel: 'Export and Share Options' },
    h(
      'button',
      {
        className: 'export-menu-item',
        type: 'button',
        role: 'menuitem',
        onClick: async (e) => {
          const btn = e.currentTarget as HTMLButtonElement | null;
          if ((await copyToClipboard(badgeMd)) && btn) {
            flashButtonLabel(btn, 'Badge Markdown copied!');
          }
        },
      },
      'Copy README Badge',
    ),
    h(
      'button',
      {
        className: 'export-menu-item',
        type: 'button',
        role: 'menuitem',
        onClick: async (e) => {
          const btn = e.currentTarget as HTMLButtonElement | null;
          if ((await copyToClipboard(formatReportMarkdown(report))) && btn) {
            flashButtonLabel(btn, 'Markdown copied!');
          }
        },
      },
      'Copy Markdown',
    ),
    h(
      'button',
      {
        className: 'export-menu-item',
        type: 'button',
        role: 'menuitem',
        onClick: () => {
          downloadTextFile(
            `cleansheet-${safeRepo}-${shortSha}.v1.json`,
            formatReportJson(report),
            'application/json',
          );
        },
      },
      'Download JSON',
    ),
    h(
      'button',
      {
        className: 'export-menu-item',
        type: 'button',
        role: 'menuitem',
        onClick: () => window.print(),
      },
      'Print / PDF',
    ),
    h(
      'button',
      {
        className: 'export-menu-item',
        type: 'button',
        role: 'menuitem',
        onClick: async (e) => {
          const btn = e.currentTarget as HTMLButtonElement | null;
          if ((await copyToClipboard(formatBibtexCitation())) && btn) {
            flashButtonLabel(btn, 'BibTeX copied!');
          }
        },
      },
      'Copy BibTeX',
    ),
    badgePreview,
    h('div', { className: 'export-menu-sep' }),
    h(
      'a',
      {
        className: 'export-menu-item export-menu-link',
        href: issueUrl,
        target: '_blank',
        rel: 'noopener noreferrer',
        role: 'menuitem',
      },
      'Report Bug / False Positive',
    ),
  );

  const exportDetails = h(
    'details',
    { className: 'export-dropdown' },
    h('summary', { className: 'btn btn-small btn-secondary export-trigger' }, 'Export ▾'),
    menuBox,
  );

  return h('div', { className: 'verdict-actions' }, copyPermalinkBtn, exportDetails);
}

/**
 * Standalone export wrapper (kept for component tests and reuse).
 */
export function renderExportBar(report: ScorecardReportV1): HTMLElement {
  return h(
    'section',
    { className: 'card export-card', ariaLabel: 'Share and Export Scorecard' },
    renderExportActions(report),
  );
}
