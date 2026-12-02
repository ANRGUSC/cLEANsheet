import type { CategoryVerdict, Finding, RemediationItem, ScorecardReportV1 } from '../types';

/**
 * Matches detailed static findings from a report to a specific remediation item
 * so AI coding agents get exact file:line locations, diagnostic messages, and code snippets.
 */
function findMatchingFindings(report: ScorecardReportV1, item: RemediationItem): Finding[] {
  const category = report.categories.find((c) => c.id === item.categoryId);
  if (!category) return [];

  // If the item explicitly lists affected locations, prefer findings matching those locations
  if (item.affectedLocations && item.affectedLocations.length > 0) {
    const locSet = new Set(
      item.affectedLocations.map((loc) => `${loc.path}:${loc.line ?? ''}`),
    );
    const exact = category.findings.filter(
      (f) => f.path && locSet.has(`${f.path}:${f.line ?? ''}`),
    );
    if (exact.length > 0) return exact;
  }

  // Otherwise include fail/warn findings in that category relevant to the remediation priority
  const targetSeverity = item.priority === 'P0' ? 'fail' : 'warn';
  const bySeverity = category.findings.filter((f) => f.severity === targetSeverity);
  return bySeverity.length > 0 ? bySeverity : category.findings;
}

function formatTargetHeader(report: ScorecardReportV1): string {
  const { target } = report;
  if (target.sourceKind === 'local-zip') {
    return `Local archive (${target.repo})${target.subdir ? ` · subdir \`${target.subdir}\`` : ''}`;
  }
  const shortSha = target.commitSha.slice(0, 7);
  return `\`${target.owner}/${target.repo}@${shortSha}\`${target.subdir ? ` (subdir: \`${target.subdir}\`)` : ''}`;
}

function formatRemediationBlock(report: ScorecardReportV1, item: RemediationItem, index?: number): string {
  const prefix = index !== undefined ? `${index + 1}. ` : '';
  const lines: string[] = [
    `### ${prefix}[${item.priority}] ${item.title}`,
    '',
    item.summary,
  ];

  const findings = findMatchingFindings(report, item);
  if (findings.length > 0) {
    lines.push('', '**Exact Findings:**');
    for (const f of findings.slice(0, 15)) {
      const loc = f.path ? `\`${f.path}${f.line ? `:${f.line}` : ''}\`` : '(repository-level)';
      const urlSuffix = f.githubUrl ? ` ([view](${f.githubUrl}))` : '';
      lines.push(`- ${loc}${urlSuffix} — \`${f.ruleId}\`: ${f.message}`);
      if (f.snippet) {
        lines.push(`  - Code: \`${f.snippet.trim().replace(/`/g, "'")}\``);
      }
    }
    if (findings.length > 15) {
      lines.push(`- *(+${findings.length - 15} additional findings in this category)*`);
    }
  } else if (item.affectedLocations && item.affectedLocations.length > 0) {
    lines.push('', '**Affected Locations:**');
    for (const loc of item.affectedLocations) {
      const locText = `\`${loc.path}${loc.line ? `:${loc.line}` : ''}\``;
      lines.push(`- ${locText}${loc.githubUrl ? ` ([view](${loc.githubUrl}))` : ''}`);
    }
  }

  if (item.template) {
    const label = item.template.filename
      ? `Suggested template (\`${item.template.filename}\`)`
      : 'Suggested template';
    lines.push(
      '',
      `**${label}:**`,
      `\`\`\`${item.template.language}`,
      item.template.content.trimEnd(),
      '```',
    );
  }

  return lines.join('\n');
}

/**
 * Formats a single finding row from a grading category as clean Markdown ready
 * to paste into an AI chat or issue tracker (T9).
 */
export function buildFindingMarkdown(
  report: ScorecardReportV1,
  category: Pick<CategoryVerdict, 'id' | 'title'>,
  finding: Finding,
): string {
  const sev = finding.severity.toUpperCase();
  const lines: string[] = [
    `### [${sev}] Category ${category.id}: ${category.title} (\`${finding.ruleId}\`)`,
    '',
    `- **Repository:** ${formatTargetHeader(report)}`,
    `- **Finding:** ${finding.message}`,
  ];

  if (finding.path) {
    const loc = `\`${finding.path}${finding.line ? `:${finding.line}` : ''}\``;
    const link = finding.githubUrl ? ` ([view on GitHub](${finding.githubUrl}))` : '';
    lines.push(`- **Location:** ${loc}${link}`);
  }
  if (finding.snippet) {
    lines.push(`- **Code:** \`${finding.snippet.trim().replace(/`/g, "'")}\``);
  }
  if (report.target.permalink) {
    lines.push(`- **Scorecard:** ${report.target.permalink}`);
  }

  return lines.join('\n') + '\n';
}

/**
 * Generates a structured, copy-paste-ready Markdown prompt for an AI coding agent
 * (Claude Code, Cursor, Codex, etc.) covering either a single remediation item or
 * all remediation items (prioritizing P0 blockers).
 */
export function buildAgentFixPrompt(
  report: ScorecardReportV1,
  singleItem?: RemediationItem,
): string {
  const items = singleItem ? [singleItem] : report.remediation;
  const p0Count = items.filter((i) => i.priority === 'P0').length;
  const scopeLabel = singleItem
    ? `this cLEANsheet ${singleItem.priority} static hygiene issue`
    : p0Count > 0
      ? `the ${p0Count} blocking (P0) and ${items.length - p0Count} remaining cLEANsheet static hygiene issue(s)`
      : `the ${items.length} cLEANsheet static hygiene issue(s)`;

  const lines: string[] = [
    `Please fix ${scopeLabel} in this Lean 4 repository:`,
    '',
    `- **Repository:** ${formatTargetHeader(report)}`,
    `- **Lean Toolchain:** \`${report.summary.leanToolchain ?? 'unpinned'}\``,
    `- **Current Static Tier:** ${report.summary.badgeLabel}`,
  ];

  if (report.target.permalink) {
    lines.push(`- **Scorecard Permalink:** ${report.target.permalink}`);
  }

  lines.push('');

  for (const [i, item] of items.entries()) {
    lines.push(formatRemediationBlock(report, item, items.length > 1 ? i : undefined));
    lines.push('');
  }

  lines.push(
    '### Constraints & Verification',
    '- Do **not** introduce new `sorry`, `sorryAx`, `admit`, `native_decide`, `unsafe`, or undisclosed custom `axiom` declarations.',
    '- Do **not** weaken theorem statements or change public specifications just to make proofs pass.',
    '- After making edits, run `lake build` and confirm `#print axioms` on main theorems uses only standard Lean axioms (`propext`, `Classical.choice`, `Quot.sound`).',
  );

  return lines.join('\n').trimEnd() + '\n';
}
