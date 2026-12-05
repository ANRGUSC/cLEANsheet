import type { CategoryVerdict, Finding, RemediationItem, ScorecardReportV1 } from '../types';

const REMEDIATION_RULE_IDS: Record<string, readonly string[]> = {
  'fix-sorry-admit': ['sorry_in_library', 'sorry_ax_in_library', 'admit_in_library'],
  'replace-native-decide': ['native_decide_in_library'],
  'resolve-custom-axioms': ['custom_axiom_undisclosed', 'disclosed_axioms_file'],
  'remove-unsafe': ['unsafe_in_proof_module'],
  'add-lean-toolchain': ['missing_lean_toolchain'],
  'add-lakefile': ['missing_lakefile'],
  'fix-escaping-relative-deps': ['escaping_relative_dep'],
  'commit-lake-manifest': ['missing_lake_manifest', 'unpinned_lake_manifest'],
  'add-axiom-audit': ['missing_axiom_audit'],
  'add-github-ci': ['missing_ci_build'],
  'clean-non-library-bypasses': ['non_library_soundness_bypass'],
  'resolve-author-reported-sorry': ['author_reported_sorry'],
  'resolve-package-assumptions': ['author_reported_axioms', 'imported_assumption_reference'],
  'add-non-vacuity-witness': ['missing_non_vacuity_witness'],
  'add-correspondence-table': ['missing_correspondence_table'],
  'add-ai-disclosure': ['missing_ai_disclosure'],
  'isolate-spec-and-distill': ['proof_bloat_over_20k', 'compact_ceiling_without_spec'],
};

/**
 * Matches detailed static findings from a report to a specific remediation item
 * so AI coding agents get exact file:line locations, diagnostic messages, and code snippets
 * without duplicating unrelated warnings from the same category.
 */
function findMatchingFindings(report: ScorecardReportV1, item: RemediationItem): Finding[] {
  // Dynamic kernel verification items are self-contained and do not pull static category findings
  if (item.id.startsWith('dynamic:')) return [];

  const category = report.categories.find((c) => c.id === item.categoryId);
  if (!category) return [];

  // 0. Direct rule-group synthetic items (`rule:<ruleId>`)
  if (item.id.startsWith('rule:')) {
    const targetRuleId = item.id.slice('rule:'.length);
    const byDirectRule = category.findings.filter((f) => f.ruleId === targetRuleId);
    if (byDirectRule.length > 0) return byDirectRule;
  }

  // 1. Prefer exact ruleId mapping for known remediation items (prevents cross-item duplication)
  const mappedRuleIds = REMEDIATION_RULE_IDS[item.id];
  if (mappedRuleIds) {
    const ruleSet = new Set(mappedRuleIds);
    const byRule = category.findings.filter((f) => ruleSet.has(f.ruleId));
    if (byRule.length > 0) return byRule;
  }

  // 2. If the item explicitly lists affected locations, match findings at those locations
  if (item.affectedLocations && item.affectedLocations.length > 0) {
    const locSet = new Set(
      item.affectedLocations.map((loc) => `${loc.path}:${loc.line ?? ''}`),
    );
    const exact = category.findings.filter(
      (f) => f.path && locSet.has(`${f.path}:${f.line ?? ''}`),
    );
    if (exact.length > 0) return exact;
  }

  // 3. Fallback for custom/unmapped remediation items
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

function formatFindingBulletLines(
  f: Finding,
  category?: Pick<CategoryVerdict, 'id' | 'title'>,
): string[] {
  const loc = f.path ? `\`${f.path}${f.line ? `:${f.line}` : ''}\`` : '(repository-level)';
  const urlSuffix = f.githubUrl ? ` ([view](${f.githubUrl}))` : '';
  const catPrefix = category ? `**[Cat ${category.id} · ${f.severity.toUpperCase()}]** ` : '';
  const out = [`- ${catPrefix}${loc}${urlSuffix} — \`${f.ruleId}\`: ${f.message}`];
  if (f.snippet) {
    out.push(`  - Code: \`${f.snippet.trim().replace(/`/g, "'")}\``);
  }
  return out;
}

function formatRemediationBlock(
  report: ScorecardReportV1,
  item: RemediationItem,
  index?: number,
  coveredFindings?: Set<Finding>,
): string {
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
      coveredFindings?.add(f);
      lines.push(...formatFindingBulletLines(f));
    }
    if (findings.length > 15) {
      for (const f of findings.slice(15)) {
        coveredFindings?.add(f);
      }
      lines.push(`- *(+${findings.length - 15} additional findings for this item)*`);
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

function buildDynamicReviewLines(report: ScorecardReportV1): string[] {
  const att = report.dynamicAttestation;
  if (!att) return [];

  const notes: string[] = [];

  if (!att.buildPassed) {
    if (att.buildStatus === 'fail_no_default_target') {
      const fallbackLib = att.declaredLibs?.[0] ?? 'Main';
      notes.push(
        `- **Missing Default Lake Target (\`fail_no_default_target\`):** Bare \`lake build\` compiled 0 modules. Add \`@[default_target]\` above \`lean_lib ${fallbackLib}\` in \`lakefile.lean\` (or \`defaultTargets = ["${fallbackLib}"]\` in \`lakefile.toml\`).`,
      );
    } else {
      const errDetail = att.errorSummary ? ` — ${att.errorSummary.slice(0, 240)}` : '';
      notes.push(
        `- **Clean-Room Build Failed (\`${att.buildStatus ?? 'error'}\`):** Ensure \`lake build\` succeeds cleanly offline with pinned \`lean-toolchain\` and \`lake-manifest.json\`${errDetail}.`,
      );
    }
  }

  if (!att.axiomClean) {
    if (att.unexpectedAxioms.length > 0) {
      notes.push(
        `- **Non-Standard Axioms Detected (${att.unexpectedAxioms.length} theorem(s)):**`,
      );
      for (const u of att.unexpectedAxioms.slice(0, 15)) {
        notes.push(`  - \`${u.theorem}\`: ${u.axioms.map((a) => `\`${a}\``).join(', ')}`);
      }
    } else if ((att.checkedTheorems ?? 0) === 0 && att.buildPassed) {
      notes.push(
        `- **Axiom Audit Checked 0 Theorems:** ${att.axiomCheckError ?? 'Default build target produced zero theorem declarations for Lean.collectAxioms.'}`,
      );
    }
  }

  if (att.totalizationHazards && att.totalizationHazards.count > 0) {
    const constructSummary = Object.entries(att.totalizationHazards.byConstruct)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([k, v]) => `\`${k}\` (${v})`)
      .join(', ');
    notes.push(
      `- **Kernel-Typed Default-Value / Totalization Review Notes (${att.totalizationHazards.count} hit(s); informational):** ${constructSummary}. Inspect declarations below to confirm denominators, domains, finiteness, and integrability are guarded by hypotheses:`,
    );
    for (const s of att.totalizationHazards.samples.slice(0, 15)) {
      const typeSuffix = s.type ? ` on \`${s.type}\`` : '';
      notes.push(`  - \`${s.decl}\` uses \`${s.construct}\`${typeSuffix}`);
    }
  }

  if (att.noncomputableStatements && att.noncomputableStatements.constantCount > 0) {
    const nc = att.noncomputableStatements;
    const constList = nc.constants.slice(0, 10).map((c) => `\`${c}\``).join(', ');
    notes.push(
      `- **Noncomputable Statement Constants (${nc.constantCount} constant(s) in ${nc.theoremCount} theorem(s); informational):** ${constList}. Verify whether any prose claiming an explicit or algorithmic construction relies on a \`noncomputable\` definition:`,
    );
    for (const s of nc.samples.slice(0, 15)) {
      notes.push(
        `  - \`${s.theorem}\` references ${s.constants.map((c) => `\`${c}\``).join(', ')}`,
      );
    }
  }

  if (notes.length === 0) return [];
  return [
    '## Dynamic Clean-Room Verification Notes',
    '',
    ...notes,
    '',
  ];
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
 * the entire scorecard (all prioritized Recommended Fixes + every remaining Category
 * Breakdown finding and informational/dynamic review note, deduplicated).
 */
export function buildAgentFixPrompt(
  report: ScorecardReportV1,
  singleItem?: RemediationItem,
): string {
  const items = singleItem ? [singleItem] : report.remediation;
  const p0Count = items.filter((i) => i.priority === 'P0').length;
  const totalCategoryFindings = report.categories.reduce((sum, c) => sum + c.findings.length, 0);

  const scopeLabel = singleItem
    ? singleItem.id.startsWith('dynamic:')
      ? `this cLEANsheet ${singleItem.priority} clean-room kernel verification issue`
      : `this cLEANsheet ${singleItem.priority} static hygiene issue`
    : p0Count > 0
      ? `the ${p0Count} blocking (P0) fix(es) and all remaining cLEANsheet scorecard findings (${totalCategoryFindings} total across 6 categories)`
      : items.length > 0
        ? `the ${items.length} recommended fix(es) and all remaining cLEANsheet scorecard findings (${totalCategoryFindings} total across 6 categories)`
        : `all cLEANsheet scorecard findings and review notes (${totalCategoryFindings} total across 6 categories)`;

  const lines: string[] = [
    `Please review and fix ${scopeLabel} in this Lean 4 repository:`,
    '',
    `- **Repository:** ${formatTargetHeader(report)}`,
    `- **Lean Toolchain:** \`${report.summary.leanToolchain ?? 'unpinned'}\``,
    `- **Current Tier:** ${report.summary.badgeLabel}`,
  ];

  if (report.target.permalink) {
    lines.push(`- **Scorecard Permalink:** ${report.target.permalink}`);
  }

  lines.push('');

  const coveredFindings = new Set<Finding>();

  if (items.length > 0) {
    if (!singleItem) {
      lines.push('## Recommended Fixes (Prioritized)', '');
    }
    for (const [i, item] of items.entries()) {
      lines.push(
        formatRemediationBlock(report, item, items.length > 1 ? i : undefined, coveredFindings),
      );
      lines.push('');
    }
  }

  // Full-scorecard mode: include EVERY remaining finding across all 6 categories (fail, warn, info)
  // plus any dynamic clean-room findings/totalization notes so nothing in Category Breakdown is missed.
  if (!singleItem) {
    const remainingActionable: Array<{ cat: CategoryVerdict; finding: Finding }> = [];
    const remainingInfo: Array<{ cat: CategoryVerdict; finding: Finding }> = [];

    for (const cat of report.categories) {
      for (const finding of cat.findings) {
        if (coveredFindings.has(finding)) continue;
        if (finding.severity === 'fail' || finding.severity === 'warn') {
          remainingActionable.push({ cat, finding });
        } else {
          remainingInfo.push({ cat, finding });
        }
      }
    }

    if (remainingActionable.length > 0 || remainingInfo.length > 0) {
      lines.push('## Additional Category Breakdown Findings & Review Notes', '');

      if (remainingActionable.length > 0) {
        lines.push('### Remaining Warnings & Issues to Address', '');
        for (const { cat, finding } of remainingActionable) {
          lines.push(...formatFindingBulletLines(finding, cat));
        }
        lines.push('');
      }

      if (remainingInfo.length > 0) {
        lines.push(
          '### Informational & Semantic Review Notes (Verify / Optional Polish)',
          '',
          'These notes do not block Static Gold on their own, but should be inspected to verify theorem statements and packaging quality:',
          '',
        );
        for (const { cat, finding } of remainingInfo) {
          lines.push(...formatFindingBulletLines(finding, cat));
        }
        lines.push('');
      }
    }

    const dynamicLines = buildDynamicReviewLines(report);
    if (dynamicLines.length > 0) {
      lines.push(...dynamicLines);
    }
  }

  lines.push(
    '### Constraints & Verification',
    '- Do **not** introduce new `sorry`, `sorryAx`, `admit`, `native_decide`, `unsafe`, or undisclosed custom `axiom` declarations.',
    '- Do **not** weaken theorem statements or change public specifications just to make proofs pass.',
    '- After making edits, run `lake build` and confirm `#print axioms` on main theorems uses only standard Lean axioms (`propext`, `Classical.choice`, `Quot.sound`).',
  );

  return lines.join('\n').trimEnd() + '\n';
}
