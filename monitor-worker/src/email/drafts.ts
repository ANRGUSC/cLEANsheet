import type { DynamicAttestationV2 } from '../../../src/core';
import type {
  DraftOutreachKind,
  FeedEntryRow,
  MonitorD1Database,
} from '../types';

export interface OutreachDraft {
  kind: DraftOutreachKind;
  subject: string | null;
  body: string | null;
}

/**
 * Generates an operator-reviewable, positive-first draft outreach suggestion.
 * Never auto-sent in Phase 1; Bronze or unclear failures always route to `review_manually`.
 */
export function buildOutreachDraft(
  entry: FeedEntryRow,
  dynamicAttestation?: DynamicAttestationV2 | null,
): OutreachDraft {
  const repoLabel = `${entry.repo_owner}/${entry.repo_name}${entry.subdir ? ` (${entry.subdir})` : ''}`;

  if (entry.dynamic_status === 'queued') {
    return { kind: 'skip', subject: null, body: null };
  }

  if (entry.dynamic_status === 'verified_gold') {
    const thmCount = entry.checked_theorems ?? dynamicAttestation?.checkedTheorems ?? 0;
    const thmPhrase = thmCount > 0 ? ` (${thmCount.toLocaleString()} audited theorems, standard Lean axioms only)` : '';
    const subject = `Clean-room Lean 4 verification for arXiv:${entry.arxiv_id} (${repoLabel})`;
    const body = [
      `Hi,`,
      ``,
      `I saw your new arXiv preprint "${entry.title}" (arXiv:${entry.arxiv_id}) and ran its Lean 4 repository (${repoLabel} @ ${entry.commit_sha.slice(0, 7)}) through cLEANsheet, an open-source static + clean-room Lean 4 artifact verifier we maintain at USC's Autonomous Networks Research Group (ANRG).`,
      ``,
      `Great news: your repository compiled cleanly in an offline --network=none Lean 4 container and earned cLEANsheet Verified Gold${thmPhrase}.`,
      ``,
      `If it is useful for your README or artifact evaluation, here is your permanent Sigstore-backed scorecard link:`,
      entry.permalink_url,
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

  if (
    entry.static_tier !== 'Bronze' &&
    entry.dynamic_status === 'build_failed' &&
    dynamicAttestation?.buildStatus === 'fail_no_default_target'
  ) {
    const subject = `Quick Lean 4 packaging tip for arXiv:${entry.arxiv_id} (${repoLabel})`;
    const body = [
      `Hi,`,
      ``,
      `I saw your new arXiv preprint "${entry.title}" (arXiv:${entry.arxiv_id}) and tried compiling ${repoLabel} (@ ${entry.commit_sha.slice(0, 7)}) in a clean-room offline Lean 4 container using cLEANsheet (USC ANRG).`,
      ``,
      `Your static proof hygiene looks clean, and your declared libraries compiled in fallback mode — the only hitch was that bare \`lake build\` produced no default target. Adding \`@[default_target]\` (or \`defaultTargets = [...]\` in lakefile.toml) makes it reproduce out of the box for reviewers:`,
      entry.permalink_url,
      ``,
      `Best regards,`,
      `Scott Moeller`,
      `Autonomous Networks Research Group (ANRG), USC`,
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
