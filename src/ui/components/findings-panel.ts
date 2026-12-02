import { buildAgentFixPrompt, buildFindingMarkdown, buildIssueReportUrl } from '../../core/export';
import {
  classifyFindingPriority,
  findRemediationForRule,
  getRuleFixGuidance,
  type FindingPriority,
} from '../../core/remediation';
import type {
  CategoryId,
  CategoryVerdict,
  Finding,
  RemediationItem,
  ScorecardReportV1,
} from '../../core/types';
import { clearNode, copyToClipboard, downloadTextFile, flashButtonLabel, h } from '../dom';
import { openGlossaryPanel } from './glossary';

const SHORT_CATEGORY_LABELS: Record<CategoryId, string> = {
  1: 'Soundness',
  2: 'Metaprog',
  3: 'Packaging',
  4: 'Semantics',
  5: 'Scale',
  6: 'Docs',
};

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

function statusClass(status: CategoryVerdict['status']): string {
  if (status === 'Pass') return 'status-pass';
  if (status === 'Warn') return 'status-warn';
  return 'status-fail';
}

function priorityLabel(p: Exclude<FindingPriority, 'INFO'>): string {
  if (p === 'P0') return 'P0 · Blocker';
  if (p === 'P1') return 'P1 · Unlocks Gold';
  return 'P2 · Polish';
}

const PRIORITY_RANK: Record<Exclude<FindingPriority, 'INFO'>, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
};

interface GroupedFindingItem {
  priority: Exclude<FindingPriority, 'INFO'>;
  category: CategoryVerdict;
  ruleId: string;
  title: string;
  guidance: string;
  remediationItem?: RemediationItem;
  findings: Finding[];
}

function buildGroupedFindings(report: ScorecardReportV1): {
  groups: GroupedFindingItem[];
  infoEntries: Array<{ category: CategoryVerdict; finding: Finding }>;
} {
  const hasGoldEvidence = report.summary.goldEvidence.length > 0;
  const groupMap = new Map<string, GroupedFindingItem>();
  const infoEntries: Array<{ category: CategoryVerdict; finding: Finding }> = [];

  for (const category of report.categories) {
    for (const finding of category.findings) {
      const priority = classifyFindingPriority(finding, hasGoldEvidence);
      if (priority === 'INFO') {
        infoEntries.push({ category, finding });
        continue;
      }

      const key = `${category.id}:${finding.ruleId}`;
      const existing = groupMap.get(key);
      if (existing) {
        existing.findings.push(finding);
        continue;
      }

      const matchedRemediation = findRemediationForRule(report.remediation, finding.ruleId);
      const ruleMeta = getRuleFixGuidance(finding.ruleId);
      const title = matchedRemediation?.title ?? ruleMeta?.title ?? finding.message;
      const guidance =
        matchedRemediation?.summary ??
        ruleMeta?.guidance ??
        'Inspect the affected locations above and resolve this finding to improve audit hygiene.';

      groupMap.set(key, {
        priority,
        category,
        ruleId: finding.ruleId,
        title,
        guidance,
        remediationItem: matchedRemediation,
        findings: [finding],
      });
    }
  }

  const groups = Array.from(groupMap.values()).sort(
    (a, b) =>
      PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
      a.category.id - b.category.id,
  );

  return { groups, infoEntries };
}

function buildSyntheticRemediationItem(group: GroupedFindingItem): RemediationItem {
  if (group.remediationItem) {
    return group.remediationItem;
  }
  const locations = group.findings
    .filter((f): f is Finding & { path: string } => Boolean(f.path))
    .slice(0, 10)
    .map((f) => ({ path: f.path, line: f.line, githubUrl: f.githubUrl }));
  return {
    id: `rule:${group.ruleId}`,
    priority: group.priority,
    categoryId: group.category.id,
    title: group.title,
    summary: group.guidance,
    affectedLocations: locations.length > 0 ? locations : undefined,
  };
}

function renderLocationChip(finding: Finding): HTMLElement | null {
  if (!finding.path) return null;
  const text = `${finding.path}${finding.line ? `:${finding.line}` : ''}`;
  const titleAttr = finding.snippet ? finding.snippet.trim() : undefined;
  return finding.githubUrl
    ? h(
        'a',
        {
          className: 'loc-chip',
          href: finding.githubUrl,
          target: '_blank',
          rel: 'noopener noreferrer',
          title: titleAttr,
        },
        text,
      )
    : h('span', { className: 'loc-chip', title: titleAttr }, text);
}

function renderGroupedFindingRow(
  report: ScorecardReportV1,
  group: GroupedFindingItem,
): HTMLElement {
  const firstFinding = group.findings[0]!;
  const issueUrl = buildIssueReportUrl({ report, finding: firstFinding });
  const syntheticItem = buildSyntheticRemediationItem(group);

  let copyAiBtn: HTMLButtonElement | null = null;
  copyAiBtn = h(
    'button',
    {
      className: 'btn btn-small btn-ghost copy-ai-item-btn',
      type: 'button',
      title: 'Copy this finding with exact file:line locations, snippets, and fix guidance for an AI coding agent',
      onClick: async () => {
        const prompt = buildAgentFixPrompt(report, syntheticItem);
        if (copyAiBtn && (await copyToClipboard(prompt))) {
          flashButtonLabel(copyAiBtn, 'Copied for AI!');
        }
      },
    },
    'Copy for AI',
  );

  const glossaryBtn = hasPaperTerminology(firstFinding)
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

  const locatedFindings = group.findings.filter((f) => Boolean(f.path));
  const INLINE_CAP = 6;
  const visibleLocs = locatedFindings.slice(0, INLINE_CAP);
  const overflowLocs = locatedFindings.slice(INLINE_CAP);
  const singleSnippet =
    locatedFindings.length === 1 && locatedFindings[0]?.snippet
      ? locatedFindings[0].snippet.trim()
      : undefined;

  let copyTplBtn: HTMLButtonElement | null = null;
  const template = group.remediationItem?.template;
  if (template) {
    const tplContent = template.content;
    copyTplBtn = h(
      'button',
      {
        className: 'btn btn-small btn-secondary',
        type: 'button',
        onClick: async () => {
          if (copyTplBtn && (await copyToClipboard(tplContent))) {
            flashButtonLabel(copyTplBtn, 'Copied!');
          }
        },
      },
      'Copy template',
    );
  }

  const showDiagnosticSummary =
    firstFinding.message.trim().toLowerCase() !== group.title.trim().toLowerCase();

  return h(
    'li',
    {
      className: `action-item finding-fix-item action-${group.priority.toLowerCase()}`,
      dataset: {
        categoryId: String(group.category.id),
        ruleId: group.ruleId,
        priority: group.priority,
      },
    },
    h(
      'div',
      { className: 'action-head' },
      h(
        'div',
        { className: 'finding-fix-title-row' },
        h(
          'span',
          { className: `priority-pill priority-${group.priority.toLowerCase()}` },
          priorityLabel(group.priority),
        ),
        h('strong', { className: 'action-title' }, group.title),
        group.findings.length > 1
          ? h('span', { className: 'hit-count-pill' }, `×${group.findings.length}`)
          : null,
        h(
          'span',
          {
            className: 'cat-tag-pill',
            title: `Category ${group.category.id}: ${group.category.title}`,
          },
          `Cat ${group.category.id} · ${SHORT_CATEGORY_LABELS[group.category.id]}`,
        ),
      ),
      h(
        'div',
        { className: 'action-head-right' },
        copyAiBtn,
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
    showDiagnosticSummary
      ? h('p', { className: 'action-summary' }, firstFinding.message)
      : null,
    locatedFindings.length > 0
      ? h(
          'div',
          { className: 'finding-locations-block' },
          h(
            'div',
            { className: 'affected-chips' },
            ...visibleLocs.map((f) => renderLocationChip(f)),
          ),
          singleSnippet
            ? h('code', { className: 'snippet-code' }, singleSnippet)
            : null,
          overflowLocs.length > 0
            ? h(
                'details',
                { className: 'overflow-locs-drawer' },
                h(
                  'summary',
                  { className: 'overflow-locs-summary' },
                  `+${overflowLocs.length} more location${overflowLocs.length === 1 ? '' : 's'} ▾`,
                ),
                h(
                  'div',
                  { className: 'affected-chips overflow-locs-chips' },
                  ...overflowLocs.map((f) => renderLocationChip(f)),
                ),
              )
            : null,
        )
      : null,
    h(
      'details',
      { className: 'fix-drawer' },
      h(
        'summary',
        { className: 'fix-drawer-summary' },
        template ? 'Fix & template ▾' : 'How to fix ▾',
      ),
      h(
        'div',
        { className: 'fix-drawer-body' },
        h('p', { className: 'fix-guidance' }, group.guidance),
        template
          ? h(
              'div',
              { className: 'template-box' },
              h(
                'div',
                { className: 'template-bar' },
                h('span', { className: 'template-file' }, template.filename ?? template.language),
                copyTplBtn,
              ),
              h('pre', { className: 'template-pre' }, h('code', null, template.content)),
            )
          : null,
      ),
    ),
  );
}

function renderInfoRow(
  report: ScorecardReportV1,
  category: CategoryVerdict,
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
      title: 'Copy this note with file:line and code snippet as Markdown',
      onClick: async () => {
        const md = buildFindingMarkdown(report, category, finding);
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
          title: 'Open Terminology & Glossary for paper terms referenced in this note',
          onClick: () => openGlossaryPanel(),
        },
        'Glossary',
      )
    : null;

  return h(
    'li',
    {
      className: 'finding-item finding-info',
      dataset: { categoryId: String(category.id), ruleId: finding.ruleId },
    },
    h(
      'div',
      { className: 'finding-head' },
      h('span', { className: 'sev-badge sev-info' }, 'INFO'),
      h(
        'span',
        { className: 'cat-tag-pill' },
        `Cat ${category.id} · ${SHORT_CATEGORY_LABELS[category.id]}`,
      ),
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

/**
 * Renders the unified "Findings & Fixes" scorecard section:
 * - Single header with exact finding counts matching the Verdict Card + 1-click Copy AI Fix Prompt / Download .md
 * - Compact clickable 6-category status strip (Pass/Warn/Fail) for reviewer at-a-glance & optional category filtering
 * - Strict P0 (Blocker) -> P1 (Unlocks Gold) -> P2 (Polish) rule-grouped findings list with clickable per-finding fix & template drawers
 * - Quiet collapsed Informational Notes drawer at the bottom
 */
export function renderFindingsAndFixes(report: ScorecardReportV1): HTMLElement {
  const { groups, infoEntries } = buildGroupedFindings(report);

  const totalFailCount = report.categories.reduce(
    (sum, c) => sum + c.findings.filter((f) => f.severity === 'fail').length,
    0,
  );
  const totalWarnCount = report.categories.reduce(
    (sum, c) => sum + c.findings.filter((f) => f.severity === 'warn').length,
    0,
  );
  const totalInfoCount = infoEntries.length;
  const totalFindings = totalFailCount + totalWarnCount + totalInfoCount;

  const hasDynamicNotes = Boolean(
    report.dynamicAttestation &&
      (!report.dynamicAttestation.buildPassed ||
        !report.dynamicAttestation.axiomClean ||
        (report.dynamicAttestation.totalizationHazards?.count ?? 0) > 0 ||
        (report.dynamicAttestation.noncomputableStatements?.constantCount ?? 0) > 0),
  );

  let copyAllBtn: HTMLButtonElement | null = null;
  let downloadMdBtn: HTMLButtonElement | null = null;
  if (totalFindings > 0 || report.remediation.length > 0 || hasDynamicNotes) {
    const safeRepo = (report.target.repo || 'artifact').replace(/[^A-Za-z0-9_.-]/g, '_');
    copyAllBtn = h(
      'button',
      {
        className: 'btn btn-small btn-secondary copy-ai-all-btn',
        type: 'button',
        title:
          'Copy ALL findings, prioritized fixes, file:line snippets, templates, and dynamic review notes as one AI-agent prompt',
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
          'Download ALL findings, fixes, and review notes as a Markdown file for AI coding agents',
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

  const reportIssueUrl = buildIssueReportUrl({ report });

  // Interactive category filter state local to this rendered card
  let activeCategoryFilter: CategoryId | null = null;
  const pillButtons = new Map<CategoryId, HTMLButtonElement>();
  const findingItems: HTMLElement[] = groups.map((g) => renderGroupedFindingRow(report, g));
  const infoItems: HTMLElement[] = infoEntries.map(({ category, finding }) =>
    renderInfoRow(report, category, finding),
  );
  const filterStatusEl = h('div', { className: 'cat-filter-banner', hidden: true });
  const emptyFilteredEl = h(
    'p',
    { className: 'clean-note', hidden: true },
    'No issues detected in this category.',
  );

  const infoDrawerEl =
    infoItems.length > 0
      ? h(
          'details',
          { className: 'info-notes-drawer' },
          h(
            'summary',
            { className: 'info-notes-summary' },
            `${totalInfoCount} informational note${totalInfoCount === 1 ? '' : 's'} (do not affect tier) ▾`,
          ),
          h('ul', { className: 'findings-list info-notes-list' }, ...infoItems),
        )
      : null;

  function applyCategoryFilter(catId: CategoryId | null): void {
    activeCategoryFilter = catId;
    for (const [id, btn] of pillButtons.entries()) {
      const isSelected = catId === id;
      btn.classList.toggle('cat-strip-pill-active', isSelected);
      btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
    }

    let visibleActionable = 0;
    for (const el of findingItems) {
      const matches = catId === null || el.dataset['categoryId'] === String(catId);
      el.hidden = !matches;
      if (matches) visibleActionable++;
    }

    let visibleInfo = 0;
    for (const el of infoItems) {
      const matches = catId === null || el.dataset['categoryId'] === String(catId);
      el.hidden = !matches;
      if (matches) visibleInfo++;
    }

    if (infoDrawerEl) {
      infoDrawerEl.hidden = visibleInfo === 0;
      if (catId !== null && visibleInfo > 0) {
        (infoDrawerEl as HTMLDetailsElement).open = true;
      }
    }

    if (catId !== null) {
      const cat = report.categories.find((c) => c.id === catId);
      filterStatusEl.hidden = false;
      clearNode(filterStatusEl);
      filterStatusEl.append(
        h(
          'span',
          null,
          `Filtered to Category ${catId}: ${cat?.title ?? SHORT_CATEGORY_LABELS[catId]}`,
        ),
        h(
          'button',
          {
            className: 'btn btn-small btn-ghost',
            type: 'button',
            onClick: () => applyCategoryFilter(null),
          },
          'Show all',
        ),
      );
      emptyFilteredEl.hidden = visibleActionable > 0 || visibleInfo > 0;
    } else {
      filterStatusEl.hidden = true;
      emptyFilteredEl.hidden = true;
    }
  }

  const orderedCats = [...report.categories].sort((a, b) => a.id - b.id);
  const catStrip = h(
    'div',
    { className: 'cat-strip', role: 'group', ariaLabel: 'Six-Category Status Summary' },
    ...orderedCats.map((cat) => {
      const issueCount = cat.findings.filter(
        (f) => f.severity === 'fail' || f.severity === 'warn',
      ).length;
      const btn = h(
        'button',
        {
          className: `cat-strip-pill cat-row cat-strip-${cat.status.toLowerCase()}`,
          type: 'button',
          ariaPressed: 'false',
          title: `Category ${cat.id}: ${cat.title} (${cat.status}) · Paper taxonomy: ${cat.surveyModes.join(', ')} — click to filter`,
          onClick: () => {
            applyCategoryFilter(activeCategoryFilter === cat.id ? null : cat.id);
          },
        },
        h('span', { className: `status-pill ${statusClass(cat.status)}` }, cat.status),
        h('span', { className: 'cat-strip-name' }, `${cat.id}. ${SHORT_CATEGORY_LABELS[cat.id]}`),
        issueCount > 0 ? h('span', { className: 'cat-strip-count' }, `(${issueCount})`) : null,
      );
      pillButtons.set(cat.id, btn);
      return btn;
    }),
  );

  return h(
    'section',
    { className: 'card action-card findings-fixes-card', ariaLabel: 'Findings and Fixes' },
    h(
      'div',
      { className: 'section-head-row' },
      h(
        'div',
        { className: 'section-head-title-group' },
        h('h2', null, 'Findings & Fixes'),
        h(
          'div',
          { className: 'section-head-badges' },
          totalFailCount > 0
            ? h(
                'span',
                { className: 'status-pill status-fail' },
                `${totalFailCount} blocker${totalFailCount === 1 ? '' : 's'}`,
              )
            : null,
          totalWarnCount > 0
            ? h(
                'span',
                { className: 'status-pill status-warn' },
                `${totalWarnCount} warning${totalWarnCount === 1 ? '' : 's'}`,
              )
            : null,
          totalInfoCount > 0
            ? h(
                'span',
                { className: 'status-pill status-info' },
                `${totalInfoCount} note${totalInfoCount === 1 ? '' : 's'}`,
              )
            : null,
          totalFailCount === 0 && totalWarnCount === 0
            ? h('span', { className: 'status-pill status-pass' }, 'All clear')
            : null,
        ),
      ),
      h(
        'div',
        { className: 'section-head-actions' },
        copyAllBtn,
        downloadMdBtn,
        h(
          'a',
          {
            className: 'category-report-link',
            href: reportIssueUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
            title:
              'Opens a pre-filled GitHub Issue on ANRGUSC/cLEANsheet to report a misclassified finding or false positive (GitHub login required)',
          },
          'Spot a false positive? ↗',
        ),
      ),
    ),
    catStrip,
    filterStatusEl,
    findingItems.length > 0
      ? h('ol', { className: 'action-list findings-fix-list' }, ...findingItems)
      : h(
          'p',
          { className: 'clean-note' },
          hasDynamicNotes
            ? 'Zero static blockers or warnings across all six grading categories. Use "Copy AI Fix Prompt (All Findings)" above to inspect dynamic verification notes.'
            : 'Clean sheet! Zero blockers or warnings across all six grading categories.',
        ),
    emptyFilteredEl,
    infoDrawerEl,
  );
}
