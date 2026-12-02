import type { DynamicAttestationV2, ScorecardReportV1 } from '../../../src/core';
import {
  DEFAULT_SHORT_LINK_BASE_URL,
  type DraftOutreachKind,
  type FeedEntryRow,
  type MonitorD1Database,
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

const CLEANSHEET_WEB_URL = 'https://anrgusc.github.io/cLEANsheet/';
const GOOD_EXAMPLES_URL = 'https://anrgusc.github.io/cLEANsheet/?view=examples';
const CITATION_URL = 'https://anrgusc.github.io/cLEANsheet/?cite=1';

const APPRECIATION_OPENING =
  'We appreciate that you are on the leading edge of Lean theorem proving in our domains - and very much appreciate what you are accomplishing.';

const AUTHOR_QUESTION_GOLD =
  'A question for you (read the rest for context): It would be insightful for our team if we had some background on how you personally went about this Lean formalization. Did you use any agentic tools? How did you determine best practices (clearly you did some homework to achieve the Gold rating below)? Any insight would help us understand the landscape better!';

const AUTHOR_QUESTION_GENERAL =
  'A question for you (read the rest for context): It would be insightful for our team if we had some background on how you personally went about this Lean formalization. Did you use any agentic tools, and how did you determine best practices for structuring your proofs and build? Any insight would help us understand the landscape better!';

const FEEDBACK_AND_CITATION_CLOSING =
  `If you find this helpful - and especially if you make changes to your Lean repo as a result - please let us know; we would love to hear about it! Feel free to share cLEANsheet with colleagues as well - anyone can audit any public GitHub Lean 4 repository directly on the website (${CLEANSHEET_WEB_URL}). Likewise, if any of the findings are in error, please let us know about that too as we continuously improve cLEANsheet to handle the diverse repos we see. If cLEANsheet proves useful for your work, you are also welcome to cite it (citation instructions: ${CITATION_URL}).`;

const BRONZE_FEEDBACK_AND_CITATION_CLOSING =
  `If you find this helpful and make changes to your Lean repo as a result, please let us know - we would love to hear about it! Feel free to share cLEANsheet with colleagues as well - anyone can audit any public GitHub Lean 4 repository directly on the website (${CLEANSHEET_WEB_URL}). And if cLEANsheet proves useful for your work, you are also welcome to cite it (citation instructions: ${CITATION_URL}).`;

const SIGNATURE_LINES = [
  'Best regards,',
  'Scott Moeller',
  'Autonomous Networks Research Group (ANRG), USC',
  CLEANSHEET_WEB_URL,
];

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

function buildMinorImprovementsNote(count: number): string {
  if (count === 1) {
    return ' Note that cLEANsheet tooling did highlight one minor improvement worth a quick look - see the link above.';
  }
  if (count >= 2) {
    return ' Note that cLEANsheet tooling did highlight a few minor improvements worth a quick look - see the link above.';
  }
  return '';
}

/**
 * Generates concise (5-paragraph), operator-reviewable, positive-first draft outreach suggestions.
 * Includes the team's landscape/workflow question, early scorecard link with minor-improvement nudge,
 * Good Examples showcase link, and a closing feedback/repo-changes/citation note (no inline warning bullet walls).
 * Never auto-sent in Phase 1; never claims Verified Gold on non-Gold static repos or 0-theorem runs;
 * Static Bronze repos generate an optional learning-oriented pilot draft (`pilot_bronze_feedback`).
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
  const minorImprovementsNote = buildMinorImprovementsNote(countMinorImprovements(entry, staticReport));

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
      `${APPRECIATION_OPENING} I saw your new arXiv preprint "${entry.title}" (arXiv:${entry.arxiv_id}) and ran ${repoLabel} (@ ${shortSha}) through cLEANsheet, an open-source static + clean-room Lean 4 verifier we maintain at USC's Autonomous Networks Research Group (ANRG).`,
      ``,
      AUTHOR_QUESTION_GOLD,
      ``,
      `Great news: your repository compiled cleanly in an offline --network=none Lean 4 container and earned cLEANsheet Verified Gold${thmPhrase} - here is your permanent cryptographically attested cLEANsheet scorecard (${scorecardUrl}) with full findings, fix templates, and a 1-click AI fix prompt if helpful for your README or artifact evaluation.${minorImprovementsNote}`,
      ``,
      `Your repository is also highlighted on our chronological Good Examples to Follow showcase (which we add all Verified Gold repos to: ${GOOD_EXAMPLES_URL}). If you later push updates, you can click "Re-run on Latest Commit" directly on the scorecard page anytime to audit the latest version.`,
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
      `${APPRECIATION_OPENING} I saw your new arXiv preprint "${entry.title}" (arXiv:${entry.arxiv_id}) and ran ${repoLabel} (@ ${shortSha}) through cLEANsheet, an open-source static + clean-room Lean 4 verifier we maintain at USC's Autonomous Networks Research Group (ANRG).`,
      ``,
      AUTHOR_QUESTION_GENERAL,
      ``,
      `Great news on the clean-room build: your repository compiled cleanly offline with ${thmCount.toLocaleString()} audited theorem${thmCount === 1 ? '' : 's'} using standard Lean axioms only. Here is your permanent cLEANsheet scorecard (${scorecardUrl}) - it currently sits at cLEANsheet Static Silver due to a few optional static hygiene notes, and includes full findings, fix templates, and a 1-click AI fix prompt.${minorImprovementsNote}`,
      ``,
      `You can also browse our chronological Good Examples to Follow showcase (which we add all Verified Gold repos to: ${GOOD_EXAMPLES_URL}). Once your repo reaches Verified Gold, it can appear there too - and if you push updates, click "Re-run on Latest Commit" on the scorecard page anytime to generate a fresh scorecard.`,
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
      `${APPRECIATION_OPENING} I saw your new arXiv preprint "${entry.title}" (arXiv:${entry.arxiv_id}) and ran ${repoLabel} (@ ${shortSha}) through cLEANsheet, an open-source static + clean-room Lean 4 verifier we maintain at USC's Autonomous Networks Research Group (ANRG).`,
      ``,
      AUTHOR_QUESTION_GENERAL,
      ``,
      `Your static proof hygiene has zero blocking soundness issues and your libraries compiled in fallback mode - the only small snag was that bare \`lake build\` had no default target (adding \`@[default_target]\` or \`defaultTargets = [...]\` fixes it). Here is your permanent cLEANsheet scorecard (${scorecardUrl}) with full findings, fix templates, and a 1-click AI fix prompt.${minorImprovementsNote}`,
      ``,
      `You can also browse our chronological Good Examples to Follow showcase (which we add all Verified Gold repos to: ${GOOD_EXAMPLES_URL}). Once your repo reaches Verified Gold, it can appear there too - and once you push an update, click "Re-run on Latest Commit" on the scorecard page to re-audit your latest version.`,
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
      `${APPRECIATION_OPENING} I saw your new arXiv preprint "${entry.title}" (arXiv:${entry.arxiv_id}) and ran ${repoLabel} (@ ${shortSha}) through cLEANsheet, an open-source Lean 4 artifact verifier we are developing at USC's Autonomous Networks Research Group (ANRG).`,
      ``,
      AUTHOR_QUESTION_GENERAL,
      ``,
      `Our automated static scan currently graded the repository cLEANsheet Static Bronze - here is your permanent cLEANsheet scorecard (${scorecardUrl}) with the flagged findings, fix templates, and a 1-click AI fix prompt.`,
      ``,
      `Because we are still refining cLEANsheet across diverse Lean 4 repository layouts, we would love to learn from you: are these findings helpful, or did we miss part of your proof structure or layout? If anything looks like a false positive, please click "Report false positive" on any finding (or reply here), and if you push updates you can click "Re-run on Latest Commit" on the scorecard page anytime.`,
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
