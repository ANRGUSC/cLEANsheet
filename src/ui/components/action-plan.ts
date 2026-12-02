import { buildAgentFixPrompt } from '../../core/export';
import type { RemediationItem, ScorecardReportV1 } from '../../core/types';
import { copyToClipboard, downloadTextFile, flashButtonLabel, h } from '../dom';

function priorityLabel(p: RemediationItem['priority']): string {
  if (p === 'P0') return 'P0 · Blocker';
  if (p === 'P1') return 'P1 · Unlock Gold';
  return 'P2 · Polish';
}

function isReport(input: ScorecardReportV1 | RemediationItem[]): input is ScorecardReportV1 {
  return !Array.isArray(input);
}

/**
 * Renders the priority-ordered "Recommended Fixes" remediation list.
 * When given the full `ScorecardReportV1`, surfaces a compact `Copy AI Fix Prompt`
 * button in the header and a `Copy for AI` button on each item so authors can paste
 * exact file:line findings, snippets, and templates directly into an AI coding agent.
 */
export function renderActionPlan(input: ScorecardReportV1 | RemediationItem[]): HTMLElement {
  const report = isReport(input) ? input : undefined;
  const items = isReport(input) ? input.remediation : input;

  const p0Count = items.filter((i) => i.priority === 'P0').length;
  const p1Count = items.filter((i) => i.priority === 'P1').length;
  const totalFindings = report
    ? report.categories.reduce((sum, c) => sum + c.findings.length, 0)
    : 0;
  const hasDynamicNotes = Boolean(
    report?.dynamicAttestation &&
      (!report.dynamicAttestation.buildPassed ||
        !report.dynamicAttestation.axiomClean ||
        (report.dynamicAttestation.totalizationHazards?.count ?? 0) > 0 ||
        (report.dynamicAttestation.noncomputableStatements?.constantCount ?? 0) > 0),
  );

  let copyAllBtn: HTMLButtonElement | null = null;
  let downloadMdBtn: HTMLButtonElement | null = null;
  if (report && (items.length > 0 || totalFindings > 0 || hasDynamicNotes)) {
    const safeRepo = (report.target.repo || 'artifact').replace(/[^A-Za-z0-9_.-]/g, '_');
    copyAllBtn = h(
      'button',
      {
        className: 'btn btn-small btn-secondary copy-ai-all-btn',
        type: 'button',
        title:
          'Copy ALL recommended fixes plus every Category Breakdown finding, file:line snippet, and informational/dynamic review note as one AI-agent prompt',
        onClick: async () => {
          const prompt = buildAgentFixPrompt(report);
          if (copyAllBtn && (await copyToClipboard(prompt))) {
            flashButtonLabel(copyAllBtn, 'All Findings Copied!');
          }
        },
      },
      'Copy AI Fix Prompt (All Findings)',
    );
    downloadMdBtn = h(
      'button',
      {
        className: 'btn btn-small btn-ghost download-ai-md-btn',
        type: 'button',
        title:
          'Download ALL recommended fixes plus every Category Breakdown finding and review note as a Markdown file for AI coding agents',
        onClick: () => {
          const prompt = buildAgentFixPrompt(report);
          downloadTextFile(`cleansheet-fixes-${safeRepo}.md`, prompt, 'text/markdown;charset=utf-8');
          if (downloadMdBtn) {
            flashButtonLabel(downloadMdBtn, 'Downloaded .md');
          }
        },
      },
      'Download .md',
    );
  }

  if (items.length === 0) {
    return h(
      'section',
      { className: 'card', ariaLabel: 'Recommended Fixes' },
      h(
        'div',
        { className: 'section-head-row' },
        h('h2', null, 'Recommended Fixes'),
        copyAllBtn || downloadMdBtn
          ? h('div', { className: 'section-head-actions' }, copyAllBtn, downloadMdBtn)
          : null,
      ),
      h(
        'p',
        { className: 'clean-note' },
        totalFindings > 0 || hasDynamicNotes
          ? 'Zero blocking static remediation items remain. Use "Copy AI Fix Prompt (All Findings)" or "Download .md" to inspect the remaining Category Breakdown / review notes below.'
          : 'Clean sheet! Zero static remediation items remain across all six grading categories.',
      ),
    );
  }

  return h(
    'section',
    { className: 'card action-card', ariaLabel: 'Recommended Fixes' },
    h(
      'div',
      { className: 'section-head-row' },
      h(
        'div',
        { className: 'section-head-title-group' },
        h('h2', null, 'Recommended Fixes'),
        h(
          'div',
          { className: 'section-head-badges' },
          p0Count > 0
            ? h('span', { className: 'status-pill status-fail' }, `${p0Count} blocker${p0Count === 1 ? '' : 's'}`)
            : null,
          p1Count > 0
            ? h('span', { className: 'status-pill status-warn' }, `${p1Count} warning${p1Count === 1 ? '' : 's'}`)
            : null,
        ),
      ),
      copyAllBtn || downloadMdBtn
        ? h('div', { className: 'section-head-actions' }, copyAllBtn, downloadMdBtn)
        : null,
    ),
    h(
      'ol',
      { className: 'action-list' },
      ...items.map((item) => {
        let copyBtn: HTMLButtonElement | null = null;
        if (item.template) {
          const tplContent = item.template.content;
          copyBtn = h(
            'button',
            {
              className: 'btn btn-small btn-secondary',
              type: 'button',
              onClick: async () => {
                if (copyBtn && (await copyToClipboard(tplContent))) {
                  flashButtonLabel(copyBtn, 'Copied!');
                }
              },
            },
            'Copy template',
          );
        }

        let copyItemPromptBtn: HTMLButtonElement | null = null;
        if (report) {
          copyItemPromptBtn = h(
            'button',
            {
              className: 'btn btn-small btn-ghost copy-ai-item-btn',
              type: 'button',
              title: 'Copy this issue with exact file:line locations & snippets to paste into an AI coding agent',
              onClick: async () => {
                const prompt = buildAgentFixPrompt(report, item);
                if (copyItemPromptBtn && (await copyToClipboard(prompt))) {
                  flashButtonLabel(copyItemPromptBtn, 'Copied for AI!');
                }
              },
            },
            'Copy for AI',
          );
        }

        return h(
          'li',
          { className: `action-item action-${item.priority.toLowerCase()}` },
          h(
            'div',
            { className: 'action-head' },
            h('strong', { className: 'action-title' }, item.title),
            h(
              'div',
              { className: 'action-head-right' },
              copyItemPromptBtn,
              h(
                'span',
                { className: `priority-pill priority-${item.priority.toLowerCase()}` },
                priorityLabel(item.priority),
              ),
            ),
          ),
          h('p', { className: 'action-summary' }, item.summary),
          item.affectedLocations && item.affectedLocations.length > 0
            ? h(
                'div',
                { className: 'affected-chips' },
                ...item.affectedLocations.map((loc) => {
                  const text = `${loc.path}${loc.line ? `:${loc.line}` : ''}`;
                  return loc.githubUrl
                    ? h(
                        'a',
                        {
                          className: 'loc-chip',
                          href: loc.githubUrl,
                          target: '_blank',
                          rel: 'noopener noreferrer',
                        },
                        text,
                      )
                    : h('span', { className: 'loc-chip' }, text);
                }),
              )
            : null,
          item.template
            ? h(
                'div',
                { className: 'template-box' },
                h(
                  'div',
                  { className: 'template-bar' },
                  h('span', { className: 'template-file' }, item.template.filename ?? item.template.language),
                  copyBtn,
                ),
                h('pre', { className: 'template-pre' }, h('code', null, item.template.content)),
              )
            : null,
        );
      }),
    ),
  );
}
