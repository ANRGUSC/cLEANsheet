import { TOOL_META } from '../metadata';
import type { Finding, RepoSourceKind, ScorecardReportV1 } from '../types';

export interface IssueLinkOptions {
  report?: ScorecardReportV1;
  finding?: Finding;
  errorContext?: {
    sourceKind: RepoSourceKind;
    targetInput?: string;
    commitSha?: string;
    subdir?: string;
    errorCode?: string;
    errorMessage: string;
  };
}

const MAX_ISSUE_URL_CHARS = 6_500;

/**
 * Builds a pre-filled GitHub Issue URL on `ANRGUSC/cLEANsheet/issues/new` for reporting
 * false positives, parser edge cases, or tool failures.
 *
 * Strictly redacts repository names, file paths, and code snippets whenever the source
 * is a private repository or a local/double-blind `.zip` archive. Never includes PATs.
 */
export function buildIssueReportUrl(options: IssueLinkOptions): string {
  const params = new URLSearchParams();
  params.set('template', 'bug-report.yml');
  params.set('labels', options.finding ? 'bug,false-positive' : 'bug,triage');

  const isPrivateOrLocal =
    options.report?.target.sourceKind === 'github-private' ||
    options.report?.target.sourceKind === 'local-zip' ||
    options.errorContext?.sourceKind === 'github-private' ||
    options.errorContext?.sourceKind === 'local-zip';

  let title = '[Bug] cLEANsheet issue report';
  let targetRepo = '';
  let permalink = '';
  const detailsLines: string[] = [];

  if (options.report) {
    const r = options.report;
    const shortSha = r.target.commitSha.slice(0, 7);

    if (isPrivateOrLocal) {
      title = options.finding
        ? `[False Positive] ${options.finding.ruleId} (private/local archive)`
        : `[Bug] Scorecard issue (private/local archive)`;
      targetRepo = '(redacted — private repo or local .zip archive)';
      detailsLines.push(
        '> Privacy note: Repository name, file paths, and snippets were automatically redacted because this scan ran on a private repo or local `.zip` archive.',
      );
    } else {
      targetRepo = `${r.target.owner}/${r.target.repo}@${r.target.commitSha}${r.target.subdir ? ` (subdir: ${r.target.subdir})` : ''}`;
      permalink = r.target.permalink ?? '';
      title = options.finding
        ? `[False Positive] ${options.finding.ruleId} on ${r.target.owner}/${r.target.repo}@${shortSha}`
        : `[Bug/False Positive] ${r.target.owner}/${r.target.repo}@${shortSha}`;
    }

    detailsLines.push(`- **Overall Tier:** ${r.summary.badgeLabel}`);
    detailsLines.push(`- **Lean Toolchain:** ${r.summary.leanToolchain ?? 'none'}`);
    detailsLines.push(
      `- **Category Verdicts:** ${r.categories.map((c) => `C${c.id}:${c.status}`).join(', ')}`,
    );

    if (options.finding) {
      detailsLines.push(`- **Disputed Rule ID:** \`${options.finding.ruleId}\``);
      detailsLines.push(`- **Message:** ${options.finding.message}`);
      if (!isPrivateOrLocal && options.finding.path) {
        detailsLines.push(
          `- **Location:** \`${options.finding.path}${options.finding.line ? `:${options.finding.line}` : ''}\``,
        );
      }
    }

    detailsLines.push('', '**Expected behavior:**', '_Describe why this finding or verdict is unexpected (or paste a minimal synthetic Lean 4 snippet):_');
  } else if (options.errorContext) {
    const e = options.errorContext;
    title = `[Error] ${e.errorCode ?? 'Scan failure'}`;
    if (isPrivateOrLocal) {
      targetRepo = '(redacted — private repo or local .zip archive)';
      detailsLines.push(
        '> Privacy note: Target details were redacted because this scan ran on a private repo or local `.zip` archive.',
      );
    } else if (e.targetInput) {
      targetRepo = `${e.targetInput}${e.commitSha ? `@${e.commitSha}` : ''}${e.subdir ? ` (subdir: ${e.subdir})` : ''}`;
    }
    detailsLines.push(`- **Error Code:** \`${e.errorCode ?? 'UNKNOWN'}\``);
    detailsLines.push(`- **Error Message:** ${e.errorMessage}`);
    detailsLines.push('', '**Steps to reproduce:**', '_Describe what you entered and what happened:_');
  }

  params.set('title', title);
  params.set(
    'report_type',
    options.errorContext
      ? 'Fetch / GitHub API / arXiv error'
      : 'False positive / incorrect grading verdict',
  );
  if (targetRepo) params.set('target_repo', targetRepo);
  if (permalink) params.set('permalink', permalink);
  params.set('versions', `${TOOL_META.name} ${TOOL_META.version} / rubric ${TOOL_META.rubricVersion}`);

  let details = detailsLines.join('\n');
  const baseUrl = `${TOOL_META.repoUrl}/issues/new`;
  params.set('details', details);

  let fullUrl = `${baseUrl}?${params.toString()}`;
  if (fullUrl.length > MAX_ISSUE_URL_CHARS) {
    details = `${details.slice(0, 1200)}\n\n_(Truncated to fit URL length limit — paste exported JSON if helpful.)_`;
    params.set('details', details);
    fullUrl = `${baseUrl}?${params.toString()}`;
  }
  return fullUrl;
}
