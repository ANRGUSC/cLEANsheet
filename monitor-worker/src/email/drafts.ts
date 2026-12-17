import type { DynamicAttestationV2, ScorecardReportV1 } from '../../../src/core';
import { TOOL_META } from '../../../src/core/metadata';
import {
  DEFAULT_SHORT_LINK_BASE_URL,
  type DraftOutreachKind,
  type FeedEntryRow,
  type MonitorD1Database,
  type Role4Way,
} from '../types';

export const SHORT_ID_LENGTH = 10;

export interface OutreachDraft {
  kind: DraftOutreachKind;
  subject: string | null;
  body: string | null;
}

export interface BuildOutreachDraftOptions {
  shortLinkBaseUrl?: string;
}

/**
 * Builds a compact, readable `/s/<shortId>` redirect URL for an entry's scorecard
 * (using the first 10 hex characters of its SHA-256 `feed_entries.id`).
 * Falls back to `entry.permalink_url` for synthetic non-hex test IDs unless `shortLinkBaseUrl` is explicitly passed.
 */
export function buildShortScorecardUrl(
  entry: Pick<FeedEntryRow, 'id' | 'permalink_url'>,
  shortLinkBaseUrl?: string,
): string {
  const id = entry.id.trim();
  const base = (shortLinkBaseUrl?.trim() || DEFAULT_SHORT_LINK_BASE_URL).replace(/\/+$/, '');
  if (/^[a-f0-9]{8,64}$/i.test(id)) {
    return `${base}/s/${id.slice(0, SHORT_ID_LENGTH).toLowerCase()}`;
  }
  if (shortLinkBaseUrl?.trim() && /^[A-Za-z0-9_-]{4,64}$/.test(id)) {
    return `${base}/s/${id.slice(0, SHORT_ID_LENGTH)}`;
  }
  return entry.permalink_url;
}

function buildAuthorGreeting(authorsJson: string): string {
  try {
    const parsed = JSON.parse(authorsJson) as unknown;
    const authors = Array.isArray(parsed)
      ? parsed.filter((a): a is string => typeof a === 'string' && a.trim().length > 0).map((a) => a.trim())
      : [];
    if (authors.length === 0) return 'Hello,';
    const lead = authors[0]!;
    // Handle both "First Last" and "Last, First" arXiv author formats
    const firstName = lead.includes(',')
      ? (lead.split(',')[1] ?? '').trim().split(/\s+/)[0] ?? ''
      : lead.split(/\s+/)[0] ?? '';
    const cleanFirst = firstName.replace(/[^A-Za-zÀ-ÖØ-öø-ÿ'-]/g, '');
    if (!cleanFirst || cleanFirst.length < 2) {
      return authors.length > 1 ? `Dear ${lead} and co-authors,` : `Dear ${lead},`;
    }
    return authors.length > 1 ? `Dear ${cleanFirst} and co-authors,` : `Dear ${cleanFirst},`;
  } catch {
    return 'Hello,';
  }
}

const CLEANSHEET_WEB_URL = TOOL_META.pagesUrl;
const GOOD_EXAMPLES_URL = `${TOOL_META.pagesUrl}?view=examples`;
const CITATION_URL = TOOL_META.citeUrl;
const PROOF_ROSETTA_REPO_URL = TOOL_META.proofRosettaRepoUrl;
const PROOF_ROSETTA_DEMO_URL = TOOL_META.proofRosettaDemoUrl;

const PROOF_ROSETTA_EXCLUDED_ROLES: ReadonlySet<Role4Way> = new Set([
  'operational_system_fv',
  'meta_formalization_system',
]);

/**
 * Proof Rosetta targets mathematical and algorithmic theorem papers (not operational
 * software/hardware/protocol verification or meta-formalization tooling/benchmarks).
 */
export function isProofRosettaRelevantRole(role?: Role4Way | null): boolean {
  if (!role) return true;
  return !PROOF_ROSETTA_EXCLUDED_ROLES.has(role);
}

const PROOF_ROSETTA_BULLET_GOLD = `- **Companion Tool (Proof Rosetta):** Since cLEANsheet checks compilation and hygiene rather than whether Lean statements match manuscript prose, we also maintain Proof Rosetta (${PROOF_ROSETTA_REPO_URL}) - an open-source agent skill that pairs paper-to-Lean correspondence checks with an interactive 4-view proof reader (Plain English, Paper, structured proof, and Lean) and manuscript scope snippets (live example: ${PROOF_ROSETTA_DEMO_URL}).`;

const PROOF_ROSETTA_BULLET_GENERAL = `- **Companion Tool (Proof Rosetta):** For revisions or future papers, we also maintain Proof Rosetta (${PROOF_ROSETTA_REPO_URL}) - an open-source agent skill for statement-locked Lean 4 authoring, paper-to-Lean correspondence review, and interactive 4-view proof websites (live example: ${PROOF_ROSETTA_DEMO_URL}).`;

const AUTHOR_QUESTION_GOLD =
  '**A quick question for you:** To help our team understand the landscape better, how did you go about this formalization? Specifically, did you use any agentic tools, and how did you determine best practices (clearly you did your homework to hit Gold)?';

const AUTHOR_QUESTION_GENERAL =
  '**A quick question for you:** To help our team understand the landscape better, how did you go about this formalization? Specifically, did you use any agentic tools, and how did you determine best practices for structuring your proofs and build?';

const FEEDBACK_AND_CITATION_CLOSING =
  `We'd love to hear if you find this helpful, make any updates based on it, or spot any errors in our findings as we continuously improve the tool. Feel free to share cLEANsheet with colleagues - anyone can audit public GitHub Lean 4 repos directly at ${CLEANSHEET_WEB_URL} - and you are welcome to cite it if it proves useful (citation instructions: ${CITATION_URL}).`;

const BRONZE_FEEDBACK_AND_CITATION_CLOSING =
  `We'd love to hear if you find this helpful, make any updates based on it, or spot any false positives as we refine the tool. Feel free to share cLEANsheet with colleagues - anyone can audit public GitHub Lean 4 repos directly at ${CLEANSHEET_WEB_URL} - and you are welcome to cite it if it proves useful (citation instructions: ${CITATION_URL}).`;

const SIGNATURE_LINES = [
  'Best regards,',
  'Scott Moeller',
  'Autonomous Networks Research Group (ANRG), USC',
  CLEANSHEET_WEB_URL,
];

/**
 * Removes lightweight inline markdown markers (`**bold**` and `` `code` ``) for
 * plain-text MIME parts while preserving full URLs and readable bullet indentation.
 */
export function stripOutreachMarkdown(raw: string): string {
  return raw
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1');
}

function countMinorImprovements(
  entry: Pick<FeedEntryRow, 'static_summary_json'>,
  staticReport?: ScorecardReportV1 | null,
): number {
  if (staticReport) {
    const warnCount = staticReport.categories.reduce(
      (sum, cat) => sum + cat.findings.filter((f) => f.severity === 'warn' || f.severity === 'fail').length,
      0,
    );
    if (warnCount > 0) return warnCount;
    return staticReport.remediation.length;
  }
  try {
    const parsed = JSON.parse(entry.static_summary_json || '{}') as {
      topFindings?: Array<{ severity?: string }>;
      topActions?: unknown[];
      categories?: Array<{ status?: string; findingCount?: number }>;
    };
    if (Array.isArray(parsed.topFindings) && parsed.topFindings.length > 0) {
      const warnCount = parsed.topFindings.filter(
        (f) => f?.severity === 'warn' || f?.severity === 'fail',
      ).length;
      if (warnCount > 0) return warnCount;
    }
    if (Array.isArray(parsed.topActions) && parsed.topActions.length > 0) {
      return parsed.topActions.length;
    }
    if (Array.isArray(parsed.categories)) {
      return parsed.categories.reduce(
        (sum, c) =>
          c?.status === 'Warn' || c?.status === 'Fail' ? sum + Math.max(0, Number(c.findingCount ?? 0)) : sum,
        0,
      );
    }
  } catch {
    // Ignore malformed summary JSON
  }
  return 0;
}

function buildScorecardBulletLabel(count: number): string {
  if (count === 1) return 'Scorecard & Minor Suggestion';
  if (count >= 2) return 'Scorecard & Minor Suggestions';
  return 'Scorecard';
}

function buildMinorImprovementsClause(count: number): string {
  if (count === 1) return ', one minor suggested improvement';
  if (count >= 2) return ', a few minor suggested improvements';
  return '';
}

/**
 * Generates concise, scannable, positive-first outreach drafts across all 4 tiers
 * (Verified Gold, Clean-Room Silver, Surgical Packaging Tip, and optional Bronze Pilot).
 * Leads with congratulations and verification verdict, followed by 2-3 scannable bullets
 * (Scorecard + Showcase/Feedback, plus Proof Rosetta companion tool on eligible theorem-paper
 * tiers), the team's workflow question, and a brief closing.
 * Never claims Verified Gold on non-Gold static repos or 0-theorem runs.
 */
export function buildOutreachDraft(
  entry: FeedEntryRow,
  dynamicAttestation?: DynamicAttestationV2 | null,
  staticReport?: ScorecardReportV1 | null,
  options?: BuildOutreachDraftOptions,
): OutreachDraft {
  const repoLabel = `${entry.repo_owner}/${entry.repo_name}${entry.subdir ? ` (${entry.subdir})` : ''}`;

  if (entry.dynamic_status === 'queued') {
    return { kind: 'skip', subject: null, body: null };
  }

  const greeting = buildAuthorGreeting(entry.authors_json);
  const thmCount = entry.checked_theorems ?? dynamicAttestation?.checkedTheorems ?? 0;
  const scorecardUrl = buildShortScorecardUrl(entry, options?.shortLinkBaseUrl);
  const shortSha = entry.commit_sha.slice(0, 7);
  const minorCount = countMinorImprovements(entry, staticReport);
  const scorecardLabel = buildScorecardBulletLabel(minorCount);
  const minorClause = buildMinorImprovementsClause(minorCount);
  const includeProofRosetta = isProofRosettaRelevantRole(entry.role_4way);
  const congratsOpening = `Congratulations on your new preprint, "${entry.title}" (arXiv:${entry.arxiv_id}) - we really appreciate the leading-edge Lean work you are doing in our domains.`;

  if (
    entry.dynamic_status === 'verified_gold' &&
    entry.static_tier === 'Gold' &&
    thmCount > 0
  ) {
    const thmPhrase = ` (${thmCount.toLocaleString()} audited theorem${thmCount === 1 ? '' : 's'}, standard Lean axioms only)`;
    const subject = `Clean-room Lean 4 verification for arXiv:${entry.arxiv_id} (${repoLabel})`;
    const body = [
      greeting,
      ``,
      congratsOpening,
      ``,
      `I ran \`${repoLabel}\` (\`@ ${shortSha}\`) through cLEANsheet, an open-source static and clean-room Lean 4 verifier maintained by USC's Autonomous Networks Research Group (ANRG). Great news: your repo compiled cleanly in an offline \`--network=none\` container and earned **cLEANsheet Verified Gold**${thmPhrase}.`,
      ``,
      `- **${scorecardLabel}:** Here is your permanent cryptographically attested scorecard (${scorecardUrl}), which includes full findings${minorClause}, fix templates, and a 1-click AI fix prompt (useful for your README or artifact evaluation). If you push updates later, you can click **"Re-run on Latest Commit"** on that page anytime.`,
      `- **Showcase:** As a Verified Gold repo, your project is now featured on our chronological Good Examples to Follow showcase (${GOOD_EXAMPLES_URL}).`,
      ...(includeProofRosetta ? [PROOF_ROSETTA_BULLET_GOLD] : []),
      ``,
      AUTHOR_QUESTION_GOLD,
      ``,
      FEEDBACK_AND_CITATION_CLOSING,
      ``,
      ...SIGNATURE_LINES,
    ].join('\n');

    return {
      kind: 'celebrate_verified_gold',
      subject,
      body,
    };
  }

  // Clean-room build & axiom audit passed with >0 theorems, but static tier is Silver (never claim Verified Gold!)
  if (
    (entry.dynamic_status === 'build_passed_static_silver' ||
      (entry.dynamic_status === 'verified_gold' && entry.static_tier !== 'Gold')) &&
    entry.static_tier === 'Silver' &&
    thmCount > 0
  ) {
    const subject = `Clean-room Lean 4 build results for arXiv:${entry.arxiv_id} (${repoLabel})`;
    const body = [
      greeting,
      ``,
      congratsOpening,
      ``,
      `I ran \`${repoLabel}\` (\`@ ${shortSha}\`) through cLEANsheet, an open-source static and clean-room Lean 4 verifier maintained by USC's Autonomous Networks Research Group (ANRG). Great news on the clean-room build: your repo compiled cleanly offline with ${thmCount.toLocaleString()} audited theorem${thmCount === 1 ? '' : 's'} using standard Lean axioms only, and currently sits at **cLEANsheet Static Silver** due to a few optional static hygiene notes.`,
      ``,
      `- **${scorecardLabel}:** Here is your permanent cLEANsheet scorecard (${scorecardUrl}), which includes full findings${minorClause}, fix templates, and a 1-click AI fix prompt. If you push updates later, you can click **"Re-run on Latest Commit"** on that page anytime.`,
      `- **Showcase:** You can also browse our chronological Good Examples to Follow showcase (${GOOD_EXAMPLES_URL}); once your repo reaches Verified Gold, it can appear there too.`,
      ...(includeProofRosetta ? [PROOF_ROSETTA_BULLET_GENERAL] : []),
      ``,
      AUTHOR_QUESTION_GENERAL,
      ``,
      FEEDBACK_AND_CITATION_CLOSING,
      ``,
      ...SIGNATURE_LINES,
    ].join('\n');

    return {
      kind: 'celebrate_build_passed_silver',
      subject,
      body,
    };
  }

  if (
    entry.static_tier !== 'Bronze' &&
    entry.dynamic_status === 'build_failed' &&
    dynamicAttestation?.buildStatus === 'fail_no_default_target'
  ) {
    const subject = `Quick Lean 4 packaging tip for arXiv:${entry.arxiv_id} (${repoLabel})`;
    const body = [
      greeting,
      ``,
      congratsOpening,
      ``,
      `I ran \`${repoLabel}\` (\`@ ${shortSha}\`) through cLEANsheet, an open-source static and clean-room Lean 4 verifier maintained by USC's Autonomous Networks Research Group (ANRG). Your static proof hygiene has zero blocking soundness issues and your libraries compiled in fallback mode; the only small snag was that bare \`lake build\` had no default target (adding \`@[default_target]\` or \`defaultTargets = [...]\` fixes it).`,
      ``,
      `- **${scorecardLabel}:** Here is your permanent cLEANsheet scorecard (${scorecardUrl}), which includes full findings${minorClause}, fix templates, and a 1-click AI fix prompt. Once you push an update, click **"Re-run on Latest Commit"** on that page to re-audit your latest version.`,
      `- **Showcase:** You can also browse our chronological Good Examples to Follow showcase (${GOOD_EXAMPLES_URL}); once your repo reaches Verified Gold, it can appear there too.`,
      ...(includeProofRosetta ? [PROOF_ROSETTA_BULLET_GENERAL] : []),
      ``,
      AUTHOR_QUESTION_GENERAL,
      ``,
      FEEDBACK_AND_CITATION_CLOSING,
      ``,
      ...SIGNATURE_LINES,
    ].join('\n');

    return {
      kind: 'surgical_packaging_tip',
      subject,
      body,
    };
  }

  // Optional humble, learning-oriented pilot draft for Static Bronze repos (operator reviews before sending)
  if (entry.static_tier === 'Bronze') {
    const subject = `Feedback check on Lean 4 audit for arXiv:${entry.arxiv_id} (${repoLabel})`;
    const body = [
      greeting,
      ``,
      congratsOpening,
      ``,
      `I ran \`${repoLabel}\` (\`@ ${shortSha}\`) through cLEANsheet, an open-source Lean 4 artifact verifier we are developing at USC's Autonomous Networks Research Group (ANRG). Our automated static scan currently graded the repository **cLEANsheet Static Bronze**.`,
      ``,
      `- **Scorecard:** Here is your permanent cLEANsheet scorecard (${scorecardUrl}), with the flagged findings, fix templates, and a 1-click AI fix prompt. If you push updates later, click **"Re-run on Latest Commit"** on that page anytime.`,
      `- **Feedback Check:** Because we are still refining cLEANsheet across diverse Lean 4 repository layouts, are these findings helpful or did we miss part of your proof structure? If anything looks like a false positive, click **"Report false positive"** on any finding (or reply here).`,
      ``,
      AUTHOR_QUESTION_GENERAL,
      ``,
      BRONZE_FEEDBACK_AND_CITATION_CLOSING,
      ``,
      ...SIGNATURE_LINES,
    ].join('\n');

    return {
      kind: 'pilot_bronze_feedback',
      subject,
      body,
    };
  }

  return {
    kind: 'review_manually',
    subject: null,
    body: null,
  };
}

export async function persistOutreachDraft(
  db: MonitorD1Database | undefined,
  entryId: string,
  draft: OutreachDraft,
): Promise<void> {
  if (!db) return;
  await db
    .prepare(
      `UPDATE operator_triage
       SET draft_outreach_kind = ?,
           draft_email_subject = ?,
           draft_email_body = ?
       WHERE entry_id = ?`,
    )
    .bind(draft.kind, draft.subject, draft.body, entryId)
    .run();
}
