import { rejectedCheck } from '../../core/dynamic/evidence';
import {
  formatAxiomProfile,
  isCryptographicallyVerifiedAttestation,
  isTrustedRunnerProvenance,
} from '../../core/dynamic';
import { buildAgentFixPrompt, buildFindingMarkdown, buildIssueReportUrl } from '../../core/export';
import {
  classifyFindingPriority,
  findRemediationForRule,
  getRuleFixGuidance,
  type FindingPriority,
} from '../../core/remediation';
import type {
  CategoryVerdict,
  DynamicAttestationV2,
  Finding,
  RemediationItem,
  RemediationTemplate,
  ScorecardReportV1,
} from '../../core/types';
import { copyToClipboard, downloadTextFile, flashButtonLabel, h } from '../dom';
import { openGlossaryPanel } from './glossary';

export interface FindingsPanelOptions {
  onOpenKernelTab?: () => void;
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
  why: string;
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
      const why =
        ruleMeta?.why ??
        'This static hygiene rule flags patterns that can undermine formal soundness, reproducibility, or reviewer trust.';
      const guidance =
        matchedRemediation?.summary ??
        ruleMeta?.guidance ??
        'Inspect the affected locations and resolve this finding to improve audit hygiene.';

      groupMap.set(key, {
        priority,
        category,
        ruleId: finding.ruleId,
        title,
        why,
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
): { itemEl: HTMLLIElement; detailsEl: HTMLDetailsElement } {
  const firstFinding = group.findings[0]!;
  const issueUrl = buildIssueReportUrl({ report, finding: firstFinding });
  const syntheticItem = buildSyntheticRemediationItem(group);

  let copyAiBtn: HTMLButtonElement | null = null;
  copyAiBtn = h(
    'button',
    {
      className: 'btn btn-small btn-secondary copy-ai-item-btn',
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

  const showDiagnosticDetail =
    firstFinding.message.trim().toLowerCase() !== group.title.trim().toLowerCase();

  const detailsEl = h(
    'details',
    { className: `finding-accordion action-${group.priority.toLowerCase()}` },
    h(
      'summary',
      { className: 'finding-accordion-summary' },
      h(
        'span',
        { className: 'finding-summary-left' },
        h(
          'span',
          { className: `priority-pill priority-${group.priority.toLowerCase()}` },
          priorityLabel(group.priority),
        ),
        h('span', { className: 'finding-summary-title' }, group.title),
        group.findings.length > 1
          ? h('span', { className: 'hit-count-pill' }, `×${group.findings.length}`)
          : null,
      ),
      h('span', { className: 'finding-summary-chevron', ariaHidden: 'true' }, '▾'),
    ),
    h(
      'div',
      { className: 'finding-accordion-body' },
      h(
        'div',
        { className: 'finding-detail-block' },
        h('div', { className: 'finding-detail-label' }, 'Why it matters'),
        h('p', { className: 'finding-detail-text' }, group.why),
      ),
      showDiagnosticDetail || locatedFindings.length > 0
        ? h(
            'div',
            { className: 'finding-detail-block' },
            h('div', { className: 'finding-detail-label' }, 'Detected'),
            showDiagnosticDetail
              ? h('p', { className: 'finding-detail-text finding-detail-muted' }, firstFinding.message)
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
          )
        : null,
      h(
        'div',
        { className: 'finding-detail-block' },
        h('div', { className: 'finding-detail-label' }, 'How to fix'),
        h('p', { className: 'finding-detail-text' }, group.guidance),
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
      h(
        'div',
        { className: 'finding-accordion-footer' },
        h(
          'span',
          { className: 'cat-tag-pill' },
          `Category ${group.category.id} · ${group.category.title}`,
        ),
        h(
          'div',
          { className: 'finding-accordion-actions' },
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
    ),
  );

  const itemEl = h(
    'li',
    {
      className: 'finding-fix-item',
      dataset: {
        categoryId: String(group.category.id),
        ruleId: group.ruleId,
        priority: group.priority,
      },
    },
    detailsEl,
  );

  return { itemEl, detailsEl };
}

function renderInfoRow(
  report: ScorecardReportV1,
  category: CategoryVerdict,
  finding: Finding,
): HTMLElement {
  const issueUrl = buildIssueReportUrl({ report, finding });
  const ruleMeta = getRuleFixGuidance(finding.ruleId);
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
    ruleMeta?.why
      ? h('p', { className: 'finding-info-why' }, `Why: ${ruleMeta.why}`)
      : null,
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

function hasNonStandardAxiomFindings(att: DynamicAttestationV2): boolean {
  return Boolean(
    att.unexpectedAxioms.length > 0 ||
      att.sorryAxDetected ||
      att.ofReduceBoolDetected ||
      att.trustCompilerDetected,
  );
}

function inferPrimaryLibName(report: ScorecardReportV1, att: DynamicAttestationV2): string {
  const fromAtt = att.declaredLibs?.[0] ?? att.fallbackBuild?.targets?.[0];
  if (fromAtt) return fromAtt;
  const errText = att.axiomCheckError ?? att.errorSummary ?? '';
  const m = /unknown module prefix '([^']+)'/.exec(errText);
  if (m?.[1]) return m[1];
  return report.target.repo.replace(/[^A-Za-z0-9_]/g, '') || 'Main';
}

function buildDefaultTargetTemplate(primaryLib: string): RemediationTemplate {
  return {
    filename: 'lakefile.lean / lakefile.toml',
    language: 'lean',
    content: `-- In lakefile.lean:\n@[default_target]\nlean_lib ${primaryLib}\n\n# Or in lakefile.toml:\ndefaultTargets = ["${primaryLib}"]`,
  };
}

interface KernelFindingItem {
  id: string;
  ruleId: string;
  priority: 'P0';
  title: string;
  why: string;
  detectedText?: string;
  detectedSamples?: string[];
  guidance: string;
  template?: RemediationTemplate;
  hitCount?: number;
}

function buildKernelFindings(report: ScorecardReportV1): KernelFindingItem[] {
  const att = report.dynamicAttestation;
  if (!att) return [];

  const items: KernelFindingItem[] = [];
  const shaMatches = att.commitSha.toLowerCase() === report.target.commitSha.toLowerCase();
  const primaryLib = inferPrimaryLibName(report, att);
  const nonStdAxioms = hasNonStandardAxiomFindings(att);

  if (!shaMatches) {
    items.push({
      id: 'dynamic:sha_mismatch',
      ruleId: 'dynamic_sha_mismatch',
      priority: 'P0',
      title: 'Kernel verification commit SHA does not match audited commit',
      why: 'Cryptographic verification must bind to the exact commit SHA being audited so source files cannot differ from compiled proofs.',
      detectedText: `Loaded kernel report is for commit ${att.commitSha.slice(0, 7)}, while this scorecard audits ${report.target.commitSha.slice(0, 7)}.`,
      guidance:
        'Re-run Stage 2 Kernel Verification on the exact commit SHA shown in the Verdict Card above.',
    });
  }

  if (!att.buildPassed) {
    if (att.buildStatus === 'fail_no_default_target') {
      const fb = att.fallbackBuild;
      const fbDetail = fb
        ? fb.passed
          ? `Bare \`lake build\` compiled 0 modules. Permissive fallback \`lake build ${fb.targets.join(' ')}\` succeeded offline (${fb.builtModulesCount ?? 0} modules${att.axiomClean ? `, ${att.checkedTheorems} theorems axiom-clean` : ''}).`
          : `Bare \`lake build\` compiled 0 modules, and fallback \`lake build ${fb.targets.join(' ')}\` also failed (exit ${fb.exitCode ?? 1}).`
        : 'Bare `lake build` exited 0 without compiling any `.olean` modules.';
      items.push({
        id: 'dynamic:missing_default_target',
        ruleId: 'dynamic_missing_default_target',
        priority: 'P0',
        title: `Declare \`${primaryLib}\` as a default Lake target`,
        why: 'Reviewers running standard `lake build` compile zero modules unless a default target is declared, blocking Verified Gold.',
        detectedText: fbDetail,
        guidance:
          'Mark your main library with `@[default_target]` (in `lakefile.lean`) or `defaultTargets` (in `lakefile.toml`), commit, and re-run Stage 2 Kernel Verification.',
        template: buildDefaultTargetTemplate(primaryLib),
      });
    } else if (att.buildStatus === 'fail_missing_local_dep') {
      items.push({
        id: 'dynamic:missing_local_dep',
        ruleId: 'dynamic_missing_local_dep',
        priority: 'P0',
        title: 'Fix missing or escaping local path dependency in clean-room build',
        why: 'Relative `../` path dependencies outside the repository break standalone clean-room builds for external reviewers.',
        detectedText: att.errorSummary?.slice(0, 320),
        guidance:
          'Replace `../` path dependencies in `lakefile.*` / `lake-manifest.json` with pinned Git dependencies or vendor the package inside this repository.',
      });
    } else if (att.buildStatus === 'fail_network_dep') {
      items.push({
        id: 'dynamic:network_dep',
        ruleId: 'dynamic_network_dep',
        priority: 'P0',
        title: 'Pin dependencies in `lake-manifest.json` for offline build',
        why: 'The clean-room verifier compiles with `--network=none`; unpinned dependencies cannot be fetched during the offline build phase.',
        detectedText: att.errorSummary?.slice(0, 320),
        guidance:
          'Run `lake update` locally and commit `lake-manifest.json` so all dependencies are pre-fetched before offline compilation.',
      });
    } else if (att.buildStatus === 'timeout') {
      const wallStr = att.wallTimeSec !== undefined ? ` after ${att.wallTimeSec.toFixed(1)}s` : '';
      items.push({
        id: 'dynamic:build_timeout',
        ruleId: 'dynamic_build_timeout',
        priority: 'P0',
        title: 'Clean-room offline build exceeded shared runner timeout',
        why: 'Large proofs without matching Mathlib `.olean` caches can exceed the shared runner time budget.',
        detectedText: `Clean-room build timed out${wallStr}.`,
        guidance:
          'Ensure `lake-manifest.json` matches an official Mathlib release so `.olean` caches hit, or run verification via Your Own GitHub Fork or Local Docker CLI.',
      });
    } else {
      const tc = att.leanToolchain ?? report.summary.leanToolchain ?? 'lean-toolchain';
      items.push({
        id: 'dynamic:build_failed',
        ruleId: 'dynamic_build_failed',
        priority: 'P0',
        title: 'Fix clean-room offline `lake build` failure',
        why: 'All proofs must compile from scratch inside an isolated `--network=none` sandbox to earn Verified Gold.',
        detectedText: att.errorSummary?.slice(0, 320) ?? `Clean-room build failed (${att.buildStatus ?? 'error'}).`,
        guidance: `Reproduce locally with \`lake build\` on toolchain \`${tc}\`, inspect the full raw verifier output in Step 2, and fix the Lean compiler error.`,
      });
    }
  }

  const buildRanAxioms =
    att.buildPassed ||
    Boolean(att.fallbackBuild?.passed) ||
    att.checkedTheorems > 0 ||
    nonStdAxioms ||
    Boolean(att.axiomCheckError);

  if (!att.axiomClean && buildRanAxioms) {
    if (nonStdAxioms) {
      const flags: string[] = [];
      if (att.sorryAxDetected) flags.push('sorryAx');
      if (att.ofReduceBoolDetected) flags.push('Lean.ofReduceBool (native_decide)');
      if (att.trustCompilerDetected) flags.push('Lean.trustCompiler');
      const samples = att.unexpectedAxioms
        .slice(0, 10)
        .map((u) => `${u.theorem}: ${u.axioms.join(', ')}`);
      items.push({
        id: 'dynamic:nonstandard_axioms',
        ruleId: 'dynamic_nonstandard_axioms',
        priority: 'P0',
        title: 'Eliminate non-standard transitive axioms detected by kernel',
        why: 'Transitive axiom collection (`Lean.collectAxioms`) found axioms beyond Lean’s standard trio (`propext`, `Classical.choice`, `Quot.sound`), which can undermine proof soundness.',
        detectedText:
          flags.length > 0
            ? `Soundness flags triggered: ${flags.join(', ')}.`
            : `${att.unexpectedAxioms.length} theorem(s) depend on non-standard axioms.`,
        detectedSamples: samples.length > 0 ? samples : undefined,
        guidance:
          'Replace `sorry`, `native_decide`, or custom axioms referenced by the theorems above so every theorem depends only on standard Lean axioms.',
        hitCount: att.unexpectedAxioms.length > 1 ? att.unexpectedAxioms.length : undefined,
      });
    } else {
      const errText = att.axiomCheckError ?? att.errorSummary ?? '';
      const unknownPrefixMatch = /unknown module prefix '([^']+)'/.exec(errText);
      const targetMod = unknownPrefixMatch?.[1];
      items.push({
        id: 'dynamic:axiom_audit_error',
        ruleId: 'dynamic_axiom_audit_error',
        priority: 'P0',
        title: targetMod
          ? `Add \`@[default_target]\` for \`${targetMod}\` so axiom audit can import it`
          : 'Fix kernel axiom audit error (0 theorems checked)',
        why: 'Verified Gold requires `Lean.collectAxioms` to inspect compiled theorem declarations across the project.',
        detectedText: targetMod
          ? `The axiom audit could not import module \`${targetMod}\` because no compiled \`${targetMod}.olean\` existed after \`lake build\`.`
          : errText.slice(0, 320) || 'The axiom audit harness exited without inspecting any theorem declarations.',
        guidance: targetMod
          ? `Declare \`${targetMod}\` as the default Lake target so bare \`lake build\` compiles it, then re-run Stage 2.`
          : 'Inspect the raw verifier output in Step 2 to see why `_CleanSheetAxiomAudit.lean` failed.',
        template: targetMod ? buildDefaultTargetTemplate(targetMod) : undefined,
      });
    }
  }

  return items;
}

function renderKernelFindingRow(
  report: ScorecardReportV1,
  item: KernelFindingItem,
  options?: FindingsPanelOptions,
): { itemEl: HTMLLIElement; detailsEl: HTMLDetailsElement } {
  const issueUrl = buildIssueReportUrl({ report });
  const syntheticItem: RemediationItem = {
    id: item.id,
    priority: 'P0',
    categoryId: item.ruleId.includes('axiom') ? 1 : 3,
    title: item.title,
    summary: item.detectedText ? `${item.detectedText} ${item.guidance}` : item.guidance,
    template: item.template,
  };

  let copyAiBtn: HTMLButtonElement | null = null;
  copyAiBtn = h(
    'button',
    {
      className: 'btn btn-small btn-secondary copy-ai-item-btn',
      type: 'button',
      title: 'Copy this kernel verification finding and fix guidance for an AI coding agent',
      onClick: async () => {
        const prompt = buildAgentFixPrompt(report, syntheticItem);
        if (copyAiBtn && (await copyToClipboard(prompt))) {
          flashButtonLabel(copyAiBtn, 'Copied for AI!');
        }
      },
    },
    'Copy for AI',
  );

  let copyTplBtn: HTMLButtonElement | null = null;
  if (item.template) {
    const tplContent = item.template.content;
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

  const detailsEl = h(
    'details',
    { className: 'finding-accordion action-p0' },
    h(
      'summary',
      { className: 'finding-accordion-summary' },
      h(
        'span',
        { className: 'finding-summary-left' },
        h('span', { className: 'priority-pill priority-p0' }, priorityLabel('P0')),
        h('span', { className: 'finding-summary-title' }, item.title),
        item.hitCount
          ? h('span', { className: 'hit-count-pill' }, `×${item.hitCount}`)
          : null,
        h('span', { className: 'stage-tag-pill' }, 'Stage 2 · Kernel'),
      ),
      h('span', { className: 'finding-summary-chevron', ariaHidden: 'true' }, '▾'),
    ),
    h(
      'div',
      { className: 'finding-accordion-body' },
      h(
        'div',
        { className: 'finding-detail-block' },
        h('div', { className: 'finding-detail-label' }, 'Why it matters'),
        h('p', { className: 'finding-detail-text' }, item.why),
      ),
      item.detectedText || item.detectedSamples
        ? h(
            'div',
            { className: 'finding-detail-block' },
            h('div', { className: 'finding-detail-label' }, 'Detected'),
            item.detectedText
              ? h('p', { className: 'finding-detail-text finding-detail-muted' }, item.detectedText)
              : null,
            item.detectedSamples
              ? h(
                  'div',
                  { className: 'finding-locations-block' },
                  ...item.detectedSamples.map((sample) => h('code', { className: 'snippet-code' }, sample)),
                )
              : null,
          )
        : null,
      h(
        'div',
        { className: 'finding-detail-block' },
        h('div', { className: 'finding-detail-label' }, 'How to fix'),
        h('p', { className: 'finding-detail-text' }, item.guidance),
        item.template
          ? h(
              'div',
              { className: 'template-box' },
              h(
                'div',
                { className: 'template-bar' },
                h('span', { className: 'template-file' }, item.template.filename ?? item.template.language),
                copyTplBtn,
              ),
              h('pre', { className: 'template-pre' }, h('code', null, item.template.content)),
            )
          : null,
      ),
      h(
        'div',
        { className: 'finding-accordion-footer' },
        h('span', { className: 'cat-tag-pill' }, 'Stage 2 · Clean-Room Kernel Verification'),
        h(
          'div',
          { className: 'finding-accordion-actions' },
          copyAiBtn,
          options?.onOpenKernelTab
            ? h(
                'button',
                {
                  className: 'btn btn-small btn-ghost',
                  type: 'button',
                  onClick: () => options.onOpenKernelTab?.(),
                },
                'Inspect full log →',
              )
            : null,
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
    ),
  );

  const itemEl = h(
    'li',
    {
      className: 'finding-fix-item',
      dataset: {
        stage: 'kernel',
        ruleId: item.ruleId,
        priority: 'P0',
      },
    },
    detailsEl,
  );

  return { itemEl, detailsEl };
}

interface KernelInfoEntry {
  ruleId: string;
  title: string;
  why: string;
  samples: string[];
  extraCount: number;
}

function buildKernelInfoEntries(report: ScorecardReportV1): KernelInfoEntry[] {
  const att = report.dynamicAttestation;
  if (!att) return [];
  const entries: KernelInfoEntry[] = [];

  if (att.totalizationHazards && att.totalizationHazards.count > 0) {
    const th = att.totalizationHazards;
    const breakdown = Object.entries(th.byConstruct)
      .sort(([, a], [, b]) => b - a)
      .slice(0, 6)
      .map(([k, v]) => `${k} (${v})`)
      .join(', ');
    const shownSamples = th.samples
      .slice(0, 8)
      .map((s) => `${s.decl}: ${s.construct}${s.type ? ` (${s.type})` : ''}`);
    entries.push({
      ruleId: 'kernel_totalization_hazards',
      title: `Kernel-typed default-value / totalization audit found ${th.count} use${th.count === 1 ? '' : 's'} across compiled statements & definitions: ${breakdown}.`,
      why: 'Lean defines totalized defaults (like x / 0 = 0, Nat subtraction truncating at 0, or Bochner integral returning 0 on non-integrable functions). Verify hypotheses guard denominators, domains, and integrability.',
      samples: shownSamples,
      extraCount: Math.max(0, th.samples.length - shownSamples.length),
    });
  }

  if (att.noncomputableStatements && att.noncomputableStatements.constantCount > 0) {
    const nc = att.noncomputableStatements;
    const constList = nc.constants.slice(0, 8).join(', ');
    const more = nc.constantCount > 8 ? ` (+${nc.constantCount - 8} more)` : '';
    const shownSamples = nc.samples
      .slice(0, 8)
      .map((s) => `${s.theorem}: ${s.constants.join(', ')}`);
    entries.push({
      ruleId: 'kernel_noncomputable_statements',
      title: `Exported theorem statements reference ${nc.constantCount} local \`noncomputable\` constant${nc.constantCount === 1 ? '' : 's'} across ${nc.theoremCount} theorem${nc.theoremCount === 1 ? '' : 's'}: ${constList}${more}.`,
      why: 'Useful when manuscript prose claims an explicit or executable construction—confirm noncomputable definitions are intentional.',
      samples: shownSamples,
      extraCount: Math.max(0, nc.samples.length - shownSamples.length),
    });
  }

  return entries;
}

function renderKernelInfoRow(
  report: ScorecardReportV1,
  entry: KernelInfoEntry,
  options?: FindingsPanelOptions,
): HTMLElement {
  const issueUrl = buildIssueReportUrl({ report });
  let copyBtn: HTMLButtonElement | null = null;
  copyBtn = h(
    'button',
    {
      className: 'btn btn-small btn-ghost finding-copy-btn',
      type: 'button',
      title: 'Copy this kernel verification note as Markdown',
      onClick: async () => {
        const md = [
          `### [STAGE 2 · INFO] ${entry.ruleId}`,
          '',
          `- **Note:** ${entry.title}`,
          `- **Why:** ${entry.why}`,
          ...entry.samples.map((s) => `- \`${s}\``),
        ].join('\n');
        if (copyBtn && (await copyToClipboard(md))) {
          flashButtonLabel(copyBtn, 'Copied!');
        }
      },
    },
    'Copy',
  );

  return h(
    'li',
    {
      className: 'finding-item finding-info',
      dataset: { stage: 'kernel', ruleId: entry.ruleId },
    },
    h(
      'div',
      { className: 'finding-head' },
      h('span', { className: 'sev-badge sev-info' }, 'KERNEL · INFO'),
      h('span', { className: 'finding-msg' }, entry.title),
      h(
        'div',
        { className: 'finding-actions' },
        copyBtn,
        options?.onOpenKernelTab
          ? h(
              'button',
              {
                className: 'finding-glossary-link',
                type: 'button',
                onClick: () => options.onOpenKernelTab?.(),
              },
              'View in Step 2',
            )
          : null,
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
    h('p', { className: 'finding-info-why' }, `Why: ${entry.why}`),
    entry.samples.length > 0
      ? h(
          'div',
          { className: 'finding-locations-block' },
          ...entry.samples.map((s) => h('code', { className: 'snippet-code' }, s)),
          entry.extraCount > 0
            ? h(
                'span',
                { className: 'finding-info-why' },
                `+${entry.extraCount} more sample${entry.extraCount === 1 ? '' : 's'} in Stage 2 Kernel Verification.`,
              )
            : null,
        )
      : null,
  );
}

function renderKernelSummaryStrip(
  report: ScorecardReportV1,
  options?: FindingsPanelOptions,
): HTMLElement | null {
  const att = report.dynamicAttestation;
  if (!att) return null;

  const shaMatches = att.commitSha.toLowerCase() === report.target.commitSha.toLowerCase();
  const trustedProvenance = isTrustedRunnerProvenance(att, report.target.commitSha);
  const cryptoVerified = isCryptographicallyVerifiedAttestation(att, report.target.commitSha);
  const failed = !shaMatches || !att.buildPassed || !att.axiomClean || rejectedCheck(att.verificationEvidence);

  const toneClass = failed ? 'is-fail' : cryptoVerified ? 'is-pass' : 'is-warn';
  const pillClass = failed ? 'status-fail' : cryptoVerified ? 'status-pass' : 'status-warn';
  const pillLabel = !shaMatches
    ? 'SHA Mismatch'
    : !att.buildPassed
      ? att.buildStatus === 'fail_no_default_target'
        ? 'Missing Target'
        : 'Build Failed'
      : !att.axiomClean
        ? hasNonStandardAxiomFindings(att)
          ? 'Non-Standard Axioms'
          : 'Axiom Audit Error'
        : rejectedCheck(att.verificationEvidence) ? 'Verification failed' : cryptoVerified
          ? '✓ Build and axioms verified'
          : 'Self-Reported';

  const wallStr = att.wallTimeSec !== undefined ? `${att.wallTimeSec.toFixed(1)}s` : undefined;
  const facts: string[] = [];

  if (att.buildPassed) {
    const bits: string[] = [];
    if (att.builtModulesCount) bits.push(`${att.builtModulesCount} modules`);
    if (wallStr) bits.push(wallStr);
    facts.push(`Offline lake build passed${bits.length > 0 ? ` (${bits.join(' · ')})` : ''}`);
  } else if (att.buildStatus === 'fail_no_default_target') {
    facts.push(
      att.fallbackBuild?.passed
        ? `Bare lake build compiled 0 modules (fallback ${att.fallbackBuild.targets.join(', ')} passed)`
        : 'Bare lake build compiled 0 modules (missing default target)',
    );
  } else {
    facts.push(`Offline lake build failed (${att.buildStatus ?? 'error'})`);
  }

  if (att.axiomClean) {
    const profile =
      att.axiomProfile ??
      (att.standardAxiomsUsed !== undefined
        ? formatAxiomProfile(att.standardAxiomsUsed)
        : undefined);
    const shortProfile =
      profile === 'Constructive (0 axioms)'
        ? ' · Constructive'
        : profile?.startsWith('Standard classical axioms')
          ? ' · Classical'
          : profile?.startsWith('Standard Lean axioms')
            ? ' · Standard Lean'
            : '';
    facts.push(
      `${att.checkedTheorems} theorem${att.checkedTheorems === 1 ? '' : 's'} axiom-clean${shortProfile}`,
    );
  } else if (hasNonStandardAxiomFindings(att)) {
    facts.push(
      att.unexpectedAxioms.length > 0
        ? `${att.unexpectedAxioms.length} theorem${att.unexpectedAxioms.length === 1 ? '' : 's'} with non-standard axioms`
        : 'Non-standard axioms detected',
    );
  } else if (att.buildPassed || att.fallbackBuild?.passed) {
    facts.push('Axiom audit error (0 theorems checked)');
  }

  if (trustedProvenance) {
    facts.push(
      att.source === 'github-sigstore-attestation'
        ? 'GitHub-hosted · Sigstore OIDC'
        : 'GitHub-hosted · ANRG verify.yml',
    );
  } else {
    facts.push('Unattested / local run');
  }

  const actionLinkUrl = att.attestationUrl || att.checkRunUrl;

  return h(
    'div',
    {
      className: `kernel-summary-strip ${toneClass}`,
      id: 'unified-kernel-summary',
      ariaLabel: 'Stage 2 Kernel Verification Summary',
    },
    h(
      'div',
      { className: 'kernel-summary-main' },
      h('span', { className: `status-pill ${pillClass}` }, pillLabel),
      h(
        'span',
        { className: 'kernel-summary-text' },
        h('strong', null, 'Stage 2 Kernel Verification: '),
        facts.join(' · '),
      ),
    ),
    h(
      'div',
      { className: 'kernel-summary-actions' },
      actionLinkUrl
        ? h(
            'a',
            {
              className: 'btn btn-small btn-ghost',
              href: actionLinkUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
            },
            att.attestationUrl ? 'Attestation ↗' : 'Actions Log ↗',
          )
        : null,
      options?.onOpenKernelTab
        ? h(
            'button',
            {
              className: 'btn btn-small btn-secondary kernel-details-jump-btn',
              type: 'button',
              onClick: () => options.onOpenKernelTab?.(),
            },
            failed ? 'Logs & Re-run →' : 'Full Kernel Report →',
          )
        : null,
    ),
  );
}

/**
 * Renders the unified, minimalist "Findings & Fixes" scorecard section encompassing
 * BOTH Stage 1 (Static Hygiene) and Stage 2 (Clean-Room Kernel Verification) when both have run:
 * - Single header with exact unified counts + Expand all + Copy AI Fix Prompt / Download .md
 * - Compact Stage 2 Kernel Verification summary strip (when Stage 2 has run) so results are never hidden
 * - Clean 1-line collapsed items sorted strictly P0 (Blocker) -> P1 (Unlocks Gold) -> P2 (Polish)
 * - Quiet collapsed Informational Notes drawer at the bottom (Static + Kernel Expr review notes)
 */
export function renderFindingsAndFixes(
  report: ScorecardReportV1,
  options?: FindingsPanelOptions,
): HTMLElement {
  const { groups, infoEntries } = buildGroupedFindings(report);
  const kernelFindings = buildKernelFindings(report);
  const kernelInfoEntries = buildKernelInfoEntries(report);

  // Avoid duplicating static info note when dynamic P0 missing_default_target is already shown
  const hasDynamicMissingTarget = kernelFindings.some(
    (k) => k.ruleId === 'dynamic_missing_default_target',
  );
  const filteredStaticInfo = hasDynamicMissingTarget
    ? infoEntries.filter((e) => e.finding.ruleId !== 'missing_default_target')
    : infoEntries;

  const staticFailCount = report.categories.reduce(
    (sum, c) => sum + c.findings.filter((f) => f.severity === 'fail').length,
    0,
  );
  const totalFailCount = staticFailCount + kernelFindings.length;
  const totalWarnCount = report.categories.reduce(
    (sum, c) => sum + c.findings.filter((f) => f.severity === 'warn').length,
    0,
  );
  const totalInfoCount = filteredStaticInfo.length + kernelInfoEntries.length;
  const totalFindings = totalFailCount + totalWarnCount + totalInfoCount;

  const hasDynamicNotes = Boolean(
    report.dynamicAttestation &&
      (kernelFindings.length > 0 || kernelInfoEntries.length > 0),
  );

  const renderedKernelRows = kernelFindings.map((k) => renderKernelFindingRow(report, k, options));
  const renderedStaticRows = groups.map((g) => renderGroupedFindingRow(report, g));
  const renderedRows = [...renderedKernelRows, ...renderedStaticRows];
  const detailElements = renderedRows.map((r) => r.detailsEl);

  let expandToggleBtn: HTMLButtonElement | null = null;
  if (detailElements.length >= 2) {
    expandToggleBtn = h(
      'button',
      {
        className: 'btn btn-small btn-ghost expand-all-findings-btn',
        type: 'button',
        onClick: () => {
          const allOpen = detailElements.every((d) => d.open);
          for (const d of detailElements) {
            d.open = !allOpen;
          }
          if (expandToggleBtn) {
            expandToggleBtn.textContent = allOpen ? 'Expand all' : 'Collapse all';
          }
        },
      },
      'Expand all',
    );
  }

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
  const kernelSummaryStrip = renderKernelSummaryStrip(report, options);

  const infoDrawerEl =
    totalInfoCount > 0
      ? h(
          'details',
          { className: 'info-notes-drawer' },
          h(
            'summary',
            { className: 'info-notes-summary' },
            `${totalInfoCount} informational note${totalInfoCount === 1 ? '' : 's'} (do not affect tier) ▾`,
          ),
          h(
            'ul',
            { className: 'findings-list info-notes-list' },
            ...kernelInfoEntries.map((entry) => renderKernelInfoRow(report, entry, options)),
            ...filteredStaticInfo.map(({ category, finding }) => renderInfoRow(report, category, finding)),
          ),
        )
      : null;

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
        expandToggleBtn,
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
    kernelSummaryStrip,
    renderedRows.length > 0
      ? h(
          'ol',
          { className: 'action-list findings-fix-list' },
          ...renderedRows.map((r) => r.itemEl),
        )
      : h(
          'p',
          { className: 'clean-note' },
          report.dynamicAttestation
            ? 'Clean sheet! Zero blockers or warnings across Static Hygiene (6 categories) and Clean-Room Kernel Verification.'
            : 'Clean sheet! Zero blockers or warnings across all six grading categories.',
        ),
    infoDrawerEl,
  );
}
