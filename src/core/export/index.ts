import { coverageSummary, describeVerification, isTrustedRunnerProvenance, theoremCoverage } from '../dynamic';
import { TOOL_META } from '../metadata';
import type { HygieneTier, RepoSnapshot, ScorecardReportV1 } from '../types';

export { buildAgentFixPrompt, buildFindingMarkdown } from './agent-prompt';
export { buildIssueReportUrl, type IssueLinkOptions } from './issue-link';

/**
 * Builds a canonical commit-pinned GitHub Pages permalink for public GitHub repos.
 * Returns `undefined` for private repositories and local archives.
 */
export function buildPermalink(
  snapshot: RepoSnapshot,
  baseUrl: string = TOOL_META.pagesUrl,
): string | undefined {
  if (snapshot.sourceKind !== 'github-public' || !snapshot.owner || !snapshot.repo) {
    return undefined;
  }
  const params = new URLSearchParams();
  params.set('repo', `${snapshot.owner}/${snapshot.repo}`);
  params.set('ref', snapshot.commitSha);
  if (snapshot.subdir) params.set('subdir', snapshot.subdir);
  if (snapshot.companionTexPath) params.set('tex', snapshot.companionTexPath);
  if (snapshot.arxivId) params.set('arxiv', snapshot.arxivId);
  return `${baseUrl}?${params.toString()}`;
}

const BADGE_COLORS: Record<HygieneTier, string> = {
  Gold: 'D4AF37',
  Silver: '94A3B8',
  Bronze: 'C2410C',
};
const INCOMPLETE_BADGE_COLOR = 'D97706';

/**
 * Generates a ready-to-paste Markdown README badge using Shields.io linked to the
 * immutable commit-pinned cLEANsheet permalink.
 */
export function buildShieldsBadgeMarkdown(report: ScorecardReportV1): string {
  const scopeWord = report.summary.verificationScope === 'dynamic-verified' ? 'Verified' : 'Static';
  const message = report.summary.incompleteScan ? 'Incomplete scan' : report.summary.tier;
  const color = report.summary.incompleteScan ? INCOMPLETE_BADGE_COLOR : BADGE_COLORS[report.summary.tier];
  const imgUrl = `https://img.shields.io/badge/cLEANsheet_${scopeWord}-${encodeURIComponent(message)}-${color}?style=flat-square`;
  const alt = `cLEANsheet ${scopeWord}: ${message}`;
  if (report.target.permalink) {
    return `[![${alt}](${imgUrl})](${report.target.permalink})`;
  }
  return `![${alt}](${imgUrl})`;
}

export function formatReportJson(report: ScorecardReportV1): string {
  return JSON.stringify(report, null, 2);
}

/**
 * Formats a concise GitHub-flavored Markdown scorecard + remediation checklist
 * suitable for Pull Requests, GitHub Issues, or conference review forms.
 */
export function formatReportMarkdown(report: ScorecardReportV1): string {
  const shortSha = report.target.commitSha.slice(0, 7);
  const targetLabel =
    report.target.sourceKind === 'local-zip'
      ? `Local archive (\`${report.target.repo}\`)`
      : `\`${report.target.owner}/${report.target.repo}@${shortSha}\`${report.target.subdir ? ` (\`${report.target.subdir}\`)` : ''}`;

  const lines: string[] = [
    `## ${report.summary.badgeLabel}`,
    '',
    `- **Target:** ${targetLabel}`,
    `- **Toolchain:** \`${report.summary.leanToolchain ?? 'unpinned'}\``,
    `- **Paper-owned LoC:** ${report.summary.ownedLoc.toLocaleString()} (${report.summary.ownedLeanFiles} \`.lean\` files, ${report.summary.theoremCount} theorems/lemmas)`,
    `- **Detected Paradigm:** \`${report.summary.authoringParadigm}\`${report.summary.operationalCoreModel ? ' · Zero-Mathlib Core Model' : ''}`,
  ];

  if (report.target.auditInputSha256) lines.push(`- **Local audit input SHA-256:** \`${report.target.auditInputSha256}\``);
  if (report.target.maxReadBytes !== undefined) {
    lines.push(`- **Local per-file read limit:** ${report.target.maxReadBytes.toLocaleString()} bytes`);
  }
  if (report.summary.scannedLeanFiles !== undefined) lines.push(`- **Lean files scanned:** ${report.summary.scannedLeanFiles} of ${report.summary.ownedLeanFiles}`);
  const skippedFiles = report.summary.skippedFiles ?? [];
  const MAX_MD_SKIPPED = 20;
  for (const file of skippedFiles.slice(0, MAX_MD_SKIPPED)) {
    lines.push(`- Skipped \`${file.path}\` — ${file.reason}`);
  }
  if (skippedFiles.length > MAX_MD_SKIPPED) {
    lines.push(`- … and ${(skippedFiles.length - MAX_MD_SKIPPED).toLocaleString()} more skipped file(s)`);
  }
  if (report.requestedAxiomAuditTargets) {
    const formatTargetList = (names: string[]): string => {
      const MAX_SHOW = 10;
      const shown = names.slice(0, MAX_SHOW).map((n) => `\`${n}\``).join(', ');
      return names.length > MAX_SHOW ? `${shown} (+${names.length - MAX_SHOW} more)` : shown;
    };
    const parts: string[] = [];
    if (report.requestedAxiomAuditTargets.resolved.length > 0) {
      parts.push(`generated checks for ${formatTargetList(report.requestedAxiomAuditTargets.resolved)}`);
    }
    if (report.requestedAxiomAuditTargets.unresolved.length > 0) {
      parts.push(`unresolved: ${formatTargetList(report.requestedAxiomAuditTargets.unresolved)}`);
    }
    if (parts.length > 0) {
      lines.push(`- **Requested axiom audit targets:** ${parts.join('; ')}`);
    }
  }
  if (report.summary.decisionReasons?.length) lines.push('- **Static decision:** ' + report.summary.decisionReasons.join('. '));
  if (report.summary.goldEvidence.length > 0 && report.summary.tier !== 'Gold') {
    lines.push(`- **Audit Evidence:** ${report.summary.goldEvidence.join(', ')}`);
  }
  if (report.dynamicAttestation) {
    const att = report.dynamicAttestation;
    const trustedRunner = isTrustedRunnerProvenance(att, report.target);
    const provenanceLabel = trustedRunner
      ? `Verified runner \`${att.verifiedWorkflowRef ?? 'ANRGUSC/cLEANsheet'}\` (${att.runnerEnvironment ?? 'github-hosted'})`
      : 'Self-Reported Dynamic Result (unattested / local run)';
    const buildLabel = att.buildPassed
      ? 'Build Passed'
      : att.buildStatus === 'fail_no_default_target'
        ? att.fallbackBuild?.passed
          ? `Missing Default Target (fallback \`${att.fallbackBuild.targets.join(' ')}\` passed)`
          : 'Missing Default Target'
        : `Build Failed (${att.buildStatus ?? 'error'})`;
    const hasNonStd =
      att.unexpectedAxioms.length > 0 ||
      Boolean(att.sorryAxDetected) ||
      Boolean(att.ofReduceBoolDetected) ||
      Boolean(att.trustCompilerDetected);
    const profileSuffix = att.axiomClean && att.axiomProfile ? ` (${att.axiomProfile})` : '';
    const axiomLabel = att.axiomClean
      ? `Axiom-Clean (${att.checkedTheorems} theorems${att.auditedViaFallback ? ', via fallback' : ''})${profileSuffix}`
      : hasNonStd
        ? `Non-standard axioms detected (${att.unexpectedAxioms.length})`
        : !att.buildPassed && !att.fallbackBuild?.passed
          ? 'Axiom Audit Skipped'
          : 'Axiom Audit Error (0 theorems checked)';
    lines.push(
      `- **Offline build and transitive axiom audit:** ${buildLabel} · ${axiomLabel} · ${provenanceLabel}`,
    );
    lines.push('- ' + describeVerification(att) + ' · verifier ' + (att.verifierVersion ?? 'unknown'),
      '- ' + coverageSummary(report, att),
      `- Requested package ${report.target.subdir || '/'} · built package ${att.effectiveSubdir || att.subdir || '/'}`);
    if (att.reportSha256) lines.push('- Report SHA-256 ' + att.reportSha256);
    if (att.checkRunUrl) lines.push('- Verification run ' + att.checkRunUrl);
    if (att.auditedNames?.length) {
      lines.push('', '| Name | Static source | Audited module | Replay |', '|---|---|---|---|');
      for (const row of theoremCoverage(report, att)) {
        const fields = [row.name, row.source, row.module, row.replay].map(v => (v ?? '—').replace(/[|\r\n]/g, ' '));
        lines.push('| ' + fields.join(' | ') + ' |');
      }
      lines.push('', 'Lists show up to 512 source and audited names each.', '');
    }
    const e = att.verificationEvidence;
    if (e) {
      lines.push(`- **Source construction** ${e.sourceReplay.status} ${e.sourceReplay.outcomes.map(r => (r.value ?? 'unset') + ' → ' + r.status).join(', ')}`,
        `- **Export axiom policy** ${e.axiomPolicy.status}`, `- **Proof replay** ${e.proofReplay.status} · ${e.targets.join(', ')} · ${e.sha256 ?? 'no export digest'}`,
        `- **Independent checker** ${e.secondChecker.status}`, `- **Statement comparison** ${e.statementComparison.status}`,
        `- **Human review** awaiting reviewer · ${e.packet.length} packet declarations`);
    } else {
      lines.push('- Proof-term replay and statement comparison evidence unavailable for this attestation.');
    }
  }
  if (report.target.permalink) {
    lines.push(`- **Permalink:** ${report.target.permalink}`);
  }

  lines.push('', '| # | Category | Status | Survey Mode(s) |', '| :-: | :--- | :-: | :--- |');
  for (const cat of report.categories) {
    lines.push(`| ${cat.id} | ${cat.title} | **${cat.status}** | ${cat.surveyModes.join(', ')} |`);
  }

  if (report.remediation.length > 0) {
    lines.push('', '### Path to a cLEANsheet');
    for (const item of report.remediation) {
      lines.push(`- **[${item.priority}] ${item.title}:** ${item.summary}`);
    }
  }

  lines.push(
    '',
    report.dynamicAttestation
      ? `> Generated by ${TOOL_META.name} v${report.toolVersion} (rubric ${report.rubricVersion}). Includes static hygiene and the recorded dynamic checks; semantic equivalence with manuscript prose still requires human review.`
      : `> Generated by ${TOOL_META.name} v${report.toolVersion} (rubric ${report.rubricVersion}). Static hygiene checks do not compile Lean proofs or verify prose equivalence.`,
  );

  return lines.join('\n');
}
