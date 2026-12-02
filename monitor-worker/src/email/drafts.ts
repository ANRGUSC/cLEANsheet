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

function extractStaticWarningSummaries(
  entry: FeedEntryRow,
  staticReport?: ScorecardReportV1 | null,
): string[] {
  const warnings: string[] = [];
  if (staticReport) {
    for (const cat of staticReport.categories) {
      for (const finding of cat.findings) {
        if (finding.severity === 'warn' || finding.severity === 'fail') {
          const label = `Category ${cat.id} (${cat.title}): ${finding.message}`;
          if (!warnings.includes(label)) {
            warnings.push(label);
          }
        }
      }
    }
    return warnings.slice(0, 4);
  }

  try {
    const parsed = JSON.parse(entry.static_summary_json) as {
      topFindings?: Array<{ categoryId: number; severity: string; title: string }>;
      categories?: Array<{ id: number; title?: string; status: string; findingCount: number }>;
    };
    if (parsed.topFindings && parsed.topFindings.length > 0) {
      for (const f of parsed.topFindings) {
        if (f.severity === 'warn' || f.severity === 'fail') {
          warnings.push(`Category ${f.categoryId}: ${f.title}`);
        }
      }
      return warnings.slice(0, 4);
    }
    if (parsed.categories) {
      for (const c of parsed.categories) {
        if (c.status === 'Warn' || c.status === 'Fail') {
          warnings.push(
            `Category ${c.id} (${c.title ?? `Category ${c.id}`}): ${c.findingCount} warning${c.findingCount === 1 ? '' : 's'}`,
          );
        }
      }
    }
  } catch {
    // Ignore malformed static_summary_json
  }
  return warnings.slice(0, 4);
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

const GOOD_EXAMPLES_URL = 'https://anrgusc.github.io/cLEANsheet/?view=examples';

const APPRECIATION_OPENING =
  'We appreciate that you are on the leading edge of Lean theorem proving in our domains — and very much appreciate what you are accomplishing.';

function formatStaticWarningsNote(warnings: readonly string[]): string[] {
  if (warnings.length === 0) {
    return [
      `Full audit details, file:line references, and any informational notes are available at the scorecard link below.`,
    ];
  }
  const bulletLines = warnings.map((w) => `- ${w}`);
  return [
    `A few optional static hygiene warning${warnings.length === 1 ? '' : 's'} worth reviewing at the scorecard link:`,
    ...bulletLines,
    `(Additional findings, file:line references, and recommended fixes may also appear on the full scorecard.)`,
  ];
}

/**
 * Generates an operator-reviewable, positive-first draft outreach suggestion.
 * Never auto-sent in Phase 1; never claims Verified Gold on non-Gold static repos or 0-theorem runs;
 * Bronze or unclear failures always route to `review_manually`.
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
  const staticWarnings = extractStaticWarningSummaries(entry, staticReport);
  const scorecardUrl = buildShortScorecardUrl(entry, options?.shortLinkBaseUrl);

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
      APPRECIATION_OPENING,
      ``,
      `I saw your new arXiv preprint "${entry.title}" (arXiv:${entry.arxiv_id}) and ran its Lean 4 repository (${repoLabel} @ ${entry.commit_sha.slice(0, 7)}) through cLEANsheet, an open-source static + clean-room Lean 4 artifact verifier we maintain at USC's Autonomous Networks Research Group (ANRG).`,
      ``,
      `Great news: your repository compiled cleanly in an offline --network=none Lean 4 container and earned cLEANsheet Verified Gold${thmPhrase}.`,
      ``,
      ...formatStaticWarningsNote(staticWarnings),
      ``,
      `If it is useful for your README or artifact evaluation, here is your permanent cryptographically attested scorecard link:`,
      scorecardUrl,
      ``,
      `Your repository is also highlighted on our chronological Good Examples to Follow showcase (${GOOD_EXAMPLES_URL}) alongside other Verified Gold Lean 4 artifacts. If you later push updates to the repository, you can click "Re-run on Latest Commit" directly on the scorecard page at any time to audit the latest version.`,
      ``,
      `Best regards,`,
      `Scott Moeller`,
      `Autonomous Networks Research Group (ANRG), USC`,
      `https://anrgusc.github.io/cLEANsheet/`,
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
      APPRECIATION_OPENING,
      ``,
      `I saw your new arXiv preprint "${entry.title}" (arXiv:${entry.arxiv_id}) and ran its Lean 4 repository (${repoLabel} @ ${entry.commit_sha.slice(0, 7)}) through cLEANsheet, an open-source static + clean-room Lean 4 artifact verifier we maintain at USC's Autonomous Networks Research Group (ANRG).`,
      ``,
      `Great news on the clean-room build: your repository compiled cleanly in an offline --network=none Lean 4 container with ${thmCount.toLocaleString()} audited theorem${thmCount === 1 ? '' : 's'} using standard Lean axioms only.`,
      ``,
      `The scorecard currently sits at cLEANsheet Static Silver (rather than Verified Gold) due to a few static hygiene warnings that may be helpful to review:`,
      ...(staticWarnings.length > 0
        ? staticWarnings.map((w) => `- ${w}`)
        : ['- Review the Category 2–6 static hygiene warnings listed on the scorecard.']),
      `(Full findings, file:line references, and recommended fixes are available at the scorecard link below.)`,
      ``,
      `If it is helpful for your README or artifact evaluation, here is your permanent scorecard link:`,
      scorecardUrl,
      ``,
      `You can also browse our chronological Good Examples to Follow showcase (${GOOD_EXAMPLES_URL}) for reference Lean 4 repos (CI workflows, README theorem tables, and Lake configs) — once your repo reaches Verified Gold, it can appear there too. If you push updates to address any of these notes, you can click "Re-run on Latest Commit" right on the scorecard page to generate a fresh scorecard for your latest version.`,
      ``,
      `Best regards,`,
      `Scott Moeller`,
      `Autonomous Networks Research Group (ANRG), USC`,
      `https://anrgusc.github.io/cLEANsheet/`,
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
      APPRECIATION_OPENING,
      ``,
      `I saw your new arXiv preprint "${entry.title}" (arXiv:${entry.arxiv_id}) and tried compiling ${repoLabel} (@ ${entry.commit_sha.slice(0, 7)}) in a clean-room offline Lean 4 container using cLEANsheet (USC ANRG).`,
      ``,
      `Your static proof hygiene has zero blocking soundness bypasses, and your declared libraries compiled in fallback mode — the main small snag was that bare \`lake build\` produced no default target. Adding \`@[default_target]\` (or \`defaultTargets = [...]\` in lakefile.toml) makes it reproduce out of the box for reviewers:`,
      scorecardUrl,
      ``,
      ...formatStaticWarningsNote(staticWarnings),
      ``,
      `You can also browse our chronological Good Examples to Follow showcase (${GOOD_EXAMPLES_URL}) for reference Lean 4 repos (CI workflows, README theorem tables, and Lake configs) — once your repo reaches Verified Gold, it can appear there too. Once you push an update, you can click "Re-run on Latest Commit" on the scorecard page to re-audit your latest version.`,
      ``,
      `Best regards,`,
      `Scott Moeller`,
      `Autonomous Networks Research Group (ANRG), USC`,
      `https://anrgusc.github.io/cLEANsheet/`,
    ].join('\n');

    return {
      kind: 'surgical_packaging_tip',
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
