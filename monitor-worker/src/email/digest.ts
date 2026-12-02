import { MAX_BOT_STATIC_FILES } from '../audit/static';
import type { PublicGitHubContactHint } from '../github/discover';
import {
  DEFAULT_DIGEST_FROM,
  parseOperatorEmails,
  type FeedEntryRow,
  type MonitorEnv,
  type MonitorRunRow,
  type OperatorTriageRow,
  type Role4Way,
  type SnapshotV1,
} from '../types';

export interface DigestEntryItem {
  entry: FeedEntryRow;
  triage?: Partial<OperatorTriageRow> | null;
  snapshot?: SnapshotV1 | null;
  contactHint?: PublicGitHubContactHint | null;
}

export const FINDINGS_TLDR_DISCLAIMER =
  'TL;DR summary only — additional findings, exact file:line references, and remediation details may exist at the cLEANsheet scorecard link above.';

export const REPO_MATCH_FOOTER_LEGEND =
  'Repo Match (0.00–1.00): deterministic arXiv-to-GitHub attribution score (+0.70 exact arXiv ID in README/description, +0.12–0.45 title overlap, +0.25 author match; ≥0.25 accepted).';

export interface RenderedDigest {
  subject: string;
  text: string;
  html: string;
}

export interface SendDigestOutcome {
  sent: boolean;
  reason?: string;
  rendered: RenderedDigest;
}

const ROLE_GROUP_ORDER: readonly Role4Way[] = [
  'eng_algorithmic_proof',
  'operational_system_fv',
  'meta_formalization_system',
  'pure_math_or_tcs',
  'unclassified',
];

const ROLE_GROUP_LABELS: Record<Role4Way, string> = {
  eng_algorithmic_proof: 'Engineering Algorithmic Proofs',
  operational_system_fv: 'Operational System Verification',
  meta_formalization_system: 'Meta-Formalization Systems',
  pure_math_or_tcs: 'Pure Math / TCS',
  unclassified: 'Unclassified',
};

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHref(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return escapeHtml(parsed.toString());
    }
  } catch {
    // Reject non-URLs
  }
  return '#';
}

function parseJsonStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function shouldSendDigest(options: {
  entries: readonly DigestEntryItem[];
  now?: Date;
  forceSend?: boolean;
}): boolean {
  if (options.forceSend) return true;
  if (options.entries.length > 0) return true;
  const now = options.now ?? new Date();
  // Send a compact weekly heartbeat on Fridays UTC even if quiet
  return now.getUTCDay() === 5;
}

function isMegaRepoWorkerCap(entry: FeedEntryRow): boolean {
  return entry.static_tier === 'Incomplete' && entry.owned_lean_files > MAX_BOT_STATIC_FILES;
}

function formatSizeMetric(entry: FeedEntryRow): string {
  if (isMegaRepoWorkerCap(entry)) {
    return `Mega-repo: ${entry.owned_lean_files.toLocaleString()} .lean files > ${MAX_BOT_STATIC_FILES}-file Worker cap`;
  }
  return `${entry.owned_loc.toLocaleString()} LoC`;
}

function formatStaticTierLabel(entry: FeedEntryRow): string {
  if (isMegaRepoWorkerCap(entry)) {
    return `Incomplete (${entry.owned_lean_files.toLocaleString()} .lean files > ${MAX_BOT_STATIC_FILES}-file Worker cap — audit via web/CLI)`;
  }
  return entry.static_tier;
}

function parseFindingsTldr(
  entry: FeedEntryRow,
  snapshot?: SnapshotV1 | null,
  triage?: Partial<OperatorTriageRow> | null,
): string[] {
  const bullets: string[] = [];
  const pushUnique = (msg: string) => {
    const trimmed = msg.trim();
    if (trimmed && !bullets.includes(trimmed)) {
      bullets.push(trimmed);
    }
  };

  // 1. Dynamic clean-room / Worker cap summary first when available
  const dyn = snapshot?.dynamicAttestation;
  if (isMegaRepoWorkerCap(entry)) {
    pushUnique(
      `Mega-repo: ${entry.owned_lean_files.toLocaleString()} .lean files exceeded the ${MAX_BOT_STATIC_FILES}-file Worker scan cap — audit via the cLEANsheet web app or local CLI.`,
    );
  } else if (entry.dynamic_status === 'verified_gold') {
    const thms = entry.checked_theorems ?? dyn?.checkedTheorems ?? 0;
    pushUnique(
      `Clean-room offline lake build passed with ${thms.toLocaleString()} audited theorem${thms === 1 ? '' : 's'} (standard Lean axioms only).`,
    );
  } else if (entry.dynamic_status === 'build_passed_static_silver') {
    const thms = entry.checked_theorems ?? dyn?.checkedTheorems ?? 0;
    pushUnique(
      `Clean-room offline lake build passed with ${thms.toLocaleString()} audited theorem${thms === 1 ? '' : 's'} (standard Lean axioms only), but Static tier is ${entry.static_tier} — review warnings below.`,
    );
  } else if (entry.dynamic_status === 'build_failed') {
    const statusLabel = dyn?.buildStatus ? ` (${dyn.buildStatus})` : '';
    const err = dyn?.errorSummary ? `: ${dyn.errorSummary.slice(0, 140)}` : '';
    pushUnique(`Clean-room offline build failed${statusLabel}${err}.`);
  } else if (entry.dynamic_status === 'axiom_failed') {
    const count = dyn?.unexpectedAxioms?.length ?? 0;
    const zeroThms = (entry.checked_theorems ?? dyn?.checkedTheorems ?? 0) === 0;
    if (count === 0 && zeroThms) {
      pushUnique(
        dyn?.axiomCheckError ||
          'Clean-room build compiled, but Lean.collectAxioms audited 0 theorems (default build target may omit theorem modules).',
      );
    } else {
      pushUnique(
        `Clean-room build compiled, but Lean.collectAxioms flagged ${count > 0 ? `${count} theorem(s) with ` : ''}non-standard axioms.`,
      );
    }
  } else if (entry.dynamic_status === 'static_only_over_cap') {
    pushUnique(
      `Static audit only: ${entry.owned_loc.toLocaleString()} owned LoC exceeds the bot clean-room LoC ceiling.`,
    );
  } else if (entry.dynamic_status === 'runner_failed') {
    const note = triage?.debug_notes?.trim();
    pushUnique(
      note || 'Clean-room GitHub Actions runner failed or timed out before producing a report.',
    );
  }

  // Surface operator_triage.debug_notes inside TL;DR for pre-gate / Incomplete / runner_failed / axiom_failed entries
  const debugNote = triage?.debug_notes?.trim();
  if (
    debugNote &&
    !isMegaRepoWorkerCap(entry) &&
    (entry.dynamic_status === 'skipped_pregate' ||
      entry.static_tier === 'Incomplete' ||
      entry.dynamic_status === 'runner_failed' ||
      entry.dynamic_status === 'axiom_failed')
  ) {
    const prefix = entry.dynamic_status === 'skipped_pregate' ? 'Pre-gate note: ' : '';
    pushUnique(`${prefix}${debugNote}`);
  }

  // 2. Pull top Fail/Warn findings & top remediation action from full snapshot if available, else static_summary_json
  if (snapshot?.staticReport) {
    const report = snapshot.staticReport;
    const issues = report.categories
      .flatMap((c) =>
        c.findings
          .filter((f) => f.severity === 'fail' || f.severity === 'warn')
          .map((f) => ({ catId: c.id, severity: f.severity, title: f.message })),
      )
      .sort((a, b) => (a.severity === b.severity ? a.catId - b.catId : a.severity === 'fail' ? -1 : 1));

    const uniqueIssueLabels: string[] = [];
    for (const iss of issues) {
      const label = `[Cat ${iss.catId} ${iss.severity === 'fail' ? 'Fail' : 'Warn'}] ${iss.title}`;
      if (!uniqueIssueLabels.includes(label)) {
        uniqueIssueLabels.push(label);
      }
      if (uniqueIssueLabels.length >= 3) break;
    }
    for (const lbl of uniqueIssueLabels) pushUnique(lbl);

    const topFix = report.remediation[0];
    if (topFix) {
      pushUnique(`Top recommended fix (${topFix.priority}): ${topFix.title}`);
    } else if (uniqueIssueLabels.length === 0 && !isMegaRepoWorkerCap(entry)) {
      pushUnique('All 6 static hygiene categories passed with zero blocking issues.');
    }
  } else if (!isMegaRepoWorkerCap(entry)) {
    try {
      const parsed = JSON.parse(entry.static_summary_json) as {
        categories?: Array<{ id: number; title?: string; status: string; findingCount: number }>;
        topFindings?: Array<{ categoryId: number; severity: string; title: string }>;
        topActions?: Array<{ priority: string; title: string }>;
      };
      if (parsed.topFindings && parsed.topFindings.length > 0) {
        for (const f of parsed.topFindings.slice(0, 3)) {
          pushUnique(`[Cat ${f.categoryId} ${f.severity === 'fail' ? 'Fail' : 'Warn'}] ${f.title}`);
        }
      } else if (parsed.categories) {
        const flagged = parsed.categories.filter((c) => c.status !== 'Pass');
        if (flagged.length === 0) {
          pushUnique('All 6 static hygiene categories passed with zero blocking issues.');
        } else {
          for (const c of flagged.slice(0, 3)) {
            pushUnique(
              `[Cat ${c.id} ${c.status}] ${c.title ?? `Category ${c.id}`} (${c.findingCount} finding${c.findingCount === 1 ? '' : 's'})`,
            );
          }
        }
      }
      if (parsed.topActions?.[0]) {
        pushUnique(`Top recommended fix (${parsed.topActions[0].priority}): ${parsed.topActions[0].title}`);
      }
    } catch {
      // Ignore malformed static_summary_json
    }
  }

  return bullets.slice(0, 5);
}

function formatContactHintText(entry: FeedEntryRow, contactHint?: PublicGitHubContactHint | null): string {
  const profileUrl = contactHint?.profileUrl || `https://github.com/${entry.repo_owner}`;
  const parts: string[] = [`GitHub: ${profileUrl}`];
  if (contactHint?.displayName) parts.push(`Name: ${contactHint.displayName}`);
  if (contactHint?.publicEmail) parts.push(`Public GitHub email: ${contactHint.publicEmail}`);
  if (contactHint?.company) parts.push(`Affiliation: ${contactHint.company}`);
  if (contactHint?.blog) parts.push(`Web: ${contactHint.blog}`);
  return parts.join(' | ');
}

function formatDynamicBadge(entry: FeedEntryRow): string {
  switch (entry.dynamic_status) {
    case 'verified_gold': {
      const thms = entry.checked_theorems !== null ? ` (${entry.checked_theorems.toLocaleString()} thms)` : '';
      return `Verified Gold${thms}`;
    }
    case 'build_passed_static_silver': {
      const thms = entry.checked_theorems !== null ? ` · ${entry.checked_theorems.toLocaleString()} thms` : '';
      return `Clean-Room Passed (Static Silver — review warnings${thms})`;
    }
    case 'build_failed':
      return 'Clean-Room Build Issues';
    case 'axiom_failed':
      return (entry.checked_theorems ?? 0) === 0 ? 'Axiom Audit Error (0 thms)' : 'Non-Standard Axioms';
    case 'queued':
      return 'Clean-Room Queued';
    case 'static_only_over_cap':
      return 'Static-Only (Over Bot LoC Cap)';
    case 'skipped_pregate':
      return isMegaRepoWorkerCap(entry)
        ? 'Static-Only (Worker File Cap)'
        : 'Static-Only (Pre-Gate)';
    case 'runner_failed':
      return 'Runner Failed / Timed Out';
  }
}

export function renderOperatorDigestEmail(options: {
  run: MonitorRunRow;
  entries: readonly DigestEntryItem[];
  now?: Date;
}): RenderedDigest {
  const { run, entries } = options;
  const dateLabel = (options.now ?? new Date()).toISOString().slice(0, 10);
  const verifiedCount = entries.filter((x) => x.entry.dynamic_status === 'verified_gold').length;
  const retroactiveCount = entries.filter((x) => x.entry.is_retroactive_addition === 1).length;

  const subject =
    entries.length === 0
      ? `[cLEANsheet Monitor] ${dateLabel} Heartbeat — 0 new Lean 4 repos (${run.records_scanned} arXiv papers scanned)`
      : `[cLEANsheet Monitor] ${dateLabel} — ${entries.length} Lean 4 repo${entries.length === 1 ? '' : 's'} (${verifiedCount} Verified Gold)`;

  const grouped = new Map<Role4Way, DigestEntryItem[]>();
  for (const role of ROLE_GROUP_ORDER) {
    grouped.set(role, []);
  }
  for (const item of entries) {
    const role = ROLE_GROUP_ORDER.includes(item.entry.role_4way) ? item.entry.role_4way : 'unclassified';
    grouped.get(role)!.push(item);
  }

  // Plain-text rendering
  const textLines: string[] = [
    `cLEANsheet Daily arXiv Monitor Digest (${dateLabel})`,
    `Window: ${run.oai_from_date} -> ${run.oai_until_date} | Run ID: ${run.run_id}`,
    `Scanned: ${run.records_scanned} papers | Candidates: ${run.candidates_screened} | Audited: ${entries.length} | Verified Gold: ${verifiedCount} | Retroactive v2+: ${retroactiveCount}`,
    '',
  ];

  if (entries.length === 0) {
    textLines.push('No new verified Lean 4 GitHub repositories detected in this window.');
  } else {
    for (const role of ROLE_GROUP_ORDER) {
      const items = grouped.get(role) ?? [];
      if (items.length === 0) continue;
      textLines.push(`=== ${ROLE_GROUP_LABELS[role]} (${items.length}) ===`);
      for (const { entry, triage, snapshot, contactHint } of items) {
        const authors = parseJsonStringArray(entry.authors_json).slice(0, 4).join(', ');
        const retroTag = entry.is_retroactive_addition === 1 ? ' [RETROACTIVE v2+]' : '';
        const tldrBullets = parseFindingsTldr(entry, snapshot, triage);
        textLines.push(
          `- arXiv:${entry.arxiv_id}v${entry.arxiv_version}${retroTag} [${entry.primary_category}] ${entry.title}`,
        );
        textLines.push(`  Authors: ${authors || 'n/a'}`);
        textLines.push(
          `  Repo: ${entry.repo_owner}/${entry.repo_name}${entry.subdir ? `/${entry.subdir}` : ''} @ ${entry.commit_sha.slice(0, 7)} | ${formatSizeMetric(entry)} | ${entry.lean_toolchain ?? 'unknown toolchain'}`,
        );
        const repoMatchPart =
          triage?.attribution_score !== undefined
            ? ` | Repo Match: ${Number(triage.attribution_score).toFixed(2)}`
            : '';
        textLines.push(
          `  Verdict: Static ${formatStaticTierLabel(entry)} | Dynamic: ${formatDynamicBadge(entry)}${repoMatchPart}`,
        );
        textLines.push(`  Scorecard: ${entry.permalink_url}`);
        if (entry.attestation_url) {
          textLines.push(`  Actions Run: ${entry.attestation_url}`);
        }
        if (tldrBullets.length > 0) {
          textLines.push('  Findings TL;DR:');
          for (const b of tldrBullets) {
            textLines.push(`    * ${b}`);
          }
          textLines.push(`    (${FINDINGS_TLDR_DISCLAIMER})`);
        }
        textLines.push(`  Public Contact Hint (Operator Only): ${formatContactHintText(entry, contactHint)}`);
        if (triage?.draft_outreach_kind && triage.draft_email_body) {
          textLines.push(`  Draft Outreach (${triage.draft_outreach_kind}):`);
          textLines.push(`    Subject: ${triage.draft_email_subject ?? ''}`);
          textLines.push(
            triage.draft_email_body
              .split('\n')
              .map((l) => `    ${l}`)
              .join('\n'),
          );
        } else if (triage?.draft_outreach_kind) {
          textLines.push(`  Triage: ${triage.draft_outreach_kind}`);
        }
        textLines.push('');
      }
    }
  }
  textLines.push(`Legend — ${REPO_MATCH_FOOTER_LEGEND}`);

  // HTML rendering (strictly escaped)
  const sectionsHtml: string[] = [];
  if (entries.length === 0) {
    sectionsHtml.push(
      '<p style="color:#475569;">No new verified Lean 4 GitHub repositories were detected in this window.</p>',
    );
  } else {
    for (const role of ROLE_GROUP_ORDER) {
      const items = grouped.get(role) ?? [];
      if (items.length === 0) continue;
      const cardsHtml = items
        .map(({ entry, triage, snapshot, contactHint }) => {
          const authors = parseJsonStringArray(entry.authors_json).slice(0, 5).join(', ');
          const cats = parseJsonStringArray(entry.categories_json).join(', ');
          const arxivUrl = `https://arxiv.org/abs/${encodeURIComponent(entry.arxiv_id)}`;
          const repoUrl = `https://github.com/${encodeURIComponent(entry.repo_owner)}/${encodeURIComponent(entry.repo_name)}/tree/${encodeURIComponent(entry.commit_sha)}${entry.subdir ? `/${entry.subdir}` : ''}`;
          const tldrBullets = parseFindingsTldr(entry, snapshot, triage);
          const tldrHtml =
            tldrBullets.length > 0
              ? `<div style="margin-top:10px;padding:10px;background:#fffbeb;border:1px solid #fde68a;border-radius:6px;">
                  <div style="font-size:12px;font-weight:700;color:#92400e;">cLEANsheet Findings TL;DR</div>
                  <ul style="margin:4px 0 6px 18px;padding:0;font-size:12px;color:#1e293b;line-height:1.45;">
                    ${tldrBullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('')}
                  </ul>
                  <div style="font-size:11px;color:#78350f;font-style:italic;">${escapeHtml(FINDINGS_TLDR_DISCLAIMER)}</div>
                </div>`
              : '';

          const profileUrl = contactHint?.profileUrl || `https://github.com/${encodeURIComponent(entry.repo_owner)}`;
          const contactPartsHtml: string[] = [
            `<a href="${safeHref(profileUrl)}" style="color:#1d4ed8;">github.com/${escapeHtml(entry.repo_owner)}</a>`,
          ];
          if (contactHint?.displayName) contactPartsHtml.push(escapeHtml(contactHint.displayName));
          if (contactHint?.publicEmail) {
            contactPartsHtml.push(`Public GitHub email: <code>${escapeHtml(contactHint.publicEmail)}</code>`);
          }
          if (contactHint?.company) contactPartsHtml.push(escapeHtml(contactHint.company));
          if (contactHint?.blog) {
            const blogUrl = /^https?:\/\//i.test(contactHint.blog) ? contactHint.blog : `https://${contactHint.blog}`;
            contactPartsHtml.push(`<a href="${safeHref(blogUrl)}" style="color:#1d4ed8;">website</a>`);
          }
          const contactHtml = `<div style="margin-top:8px;font-size:12px;color:#475569;"><strong>Public Contact Hint (Operator Only):</strong> ${contactPartsHtml.join(' · ')}</div>`;

          const retroBadge =
            entry.is_retroactive_addition === 1
              ? ' <span style="background:#fef3c7;color:#92400e;padding:2px 6px;border-radius:4px;font-size:11px;font-weight:600;">Retroactive v2+</span>'
              : '';
          const draftBlock =
            triage?.draft_email_body
              ? `<div style="margin-top:10px;padding:10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;">
                  <div style="font-size:12px;font-weight:600;color:#334155;">Draft Outreach (${escapeHtml(triage.draft_outreach_kind ?? 'draft')}) — Subject: ${escapeHtml(triage.draft_email_subject ?? '')}</div>
                  <pre style="white-space:pre-wrap;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:#1e293b;margin:6px 0 0 0;">${escapeHtml(triage.draft_email_body)}</pre>
                </div>`
              : triage?.draft_outreach_kind
                ? `<div style="margin-top:8px;font-size:12px;color:#64748b;">Operator triage: <strong>${escapeHtml(triage.draft_outreach_kind)}</strong></div>`
                : '';

          return `<div style="border:1px solid #e2e8f0;border-radius:8px;padding:14px;margin-bottom:12px;background:#ffffff;">
            <div style="font-size:12px;color:#64748b;">
              <a href="${safeHref(arxivUrl)}" style="color:#990000;font-weight:600;text-decoration:none;">arXiv:${escapeHtml(entry.arxiv_id)}v${entry.arxiv_version}</a>
              · ${escapeHtml(cats || entry.primary_category)}${retroBadge}
            </div>
            <div style="font-size:15px;font-weight:700;color:#0f172a;margin:4px 0;">${escapeHtml(entry.title)}</div>
            <div style="font-size:13px;color:#475569;margin-bottom:8px;">${escapeHtml(authors)}</div>
            <div style="font-size:13px;color:#1e293b;line-height:1.5;">
              <strong>Repo:</strong> <a href="${safeHref(repoUrl)}" style="color:#1d4ed8;">${escapeHtml(entry.repo_owner)}/${escapeHtml(entry.repo_name)}${entry.subdir ? `/${escapeHtml(entry.subdir)}` : ''}</a>
              (<code>${escapeHtml(entry.commit_sha.slice(0, 7))}</code>) · ${escapeHtml(formatSizeMetric(entry))} · ${escapeHtml(entry.lean_toolchain ?? 'unknown toolchain')}<br/>
              <strong>Static:</strong> ${escapeHtml(formatStaticTierLabel(entry))} ·
              <strong>Dynamic:</strong> ${escapeHtml(formatDynamicBadge(entry))}
              ${triage?.attribution_score !== undefined ? ` · <strong>Repo Match:</strong> ${Number(triage.attribution_score).toFixed(2)}` : ''}
            </div>
            <div style="margin-top:8px;font-size:13px;">
              <a href="${safeHref(entry.permalink_url)}" style="display:inline-block;background:#990000;color:#ffffff;padding:6px 12px;border-radius:6px;text-decoration:none;font-weight:600;">Open cLEANsheet Scorecard →</a>
              ${entry.attestation_url ? ` <a href="${safeHref(entry.attestation_url)}" style="margin-left:8px;color:#475569;">GitHub Actions Run</a>` : ''}
            </div>
            ${tldrHtml}
            ${contactHtml}
            ${draftBlock}
          </div>`;
        })
        .join('\n');

      sectionsHtml.push(
        `<h2 style="font-size:16px;color:#0f172a;border-bottom:2px solid #ffcc00;padding-bottom:4px;margin-top:20px;">${escapeHtml(ROLE_GROUP_LABELS[role])} (${items.length})</h2>\n${cardsHtml}`,
      );
    }
  }

  const html = `<!doctype html>
<html>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f1f5f9;margin:0;padding:20px;color:#0f172a;">
  <div style="max-width:740px;margin:0 auto;background:#ffffff;border-radius:10px;padding:24px;border-top:4px solid #990000;">
    <h1 style="margin:0 0 6px 0;font-size:20px;color:#990000;">cLEANsheet Daily arXiv Monitor</h1>
    <div style="font-size:13px;color:#475569;margin-bottom:16px;">
      Window: <strong>${escapeHtml(run.oai_from_date)}</strong> → <strong>${escapeHtml(run.oai_until_date)}</strong> ·
      Scanned: <strong>${run.records_scanned}</strong> ·
      Candidates: <strong>${run.candidates_screened}</strong> ·
      Audited: <strong>${entries.length}</strong> ·
      Verified Gold: <strong>${verifiedCount}</strong>
    </div>
    ${sectionsHtml.join('\n')}
    <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0 12px 0;" />
    <div style="font-size:11px;color:#64748b;margin-bottom:6px;">
      ${escapeHtml(REPO_MATCH_FOOTER_LEGEND)}
    </div>
    <div style="font-size:12px;color:#64748b;">
      Operator-only digest from <code>cleansheet-monitor</code> (Phase 1 human-in-the-loop mode; zero automated author emails sent). Run ID: <code>${escapeHtml(run.run_id)}</code>.
    </div>
  </div>
</body>
</html>`;

  return {
    subject,
    text: textLines.join('\n'),
    html,
  };
}

export async function sendOperatorDigest(
  env: MonitorEnv,
  options: {
    run: MonitorRunRow;
    entries: readonly DigestEntryItem[];
    now?: Date;
    forceSend?: boolean;
    dryRun?: boolean;
  },
): Promise<SendDigestOutcome> {
  const rendered = renderOperatorDigestEmail({
    run: options.run,
    entries: options.entries,
    now: options.now,
  });

  if (!shouldSendDigest({ entries: options.entries, now: options.now, forceSend: options.forceSend })) {
    return { sent: false, reason: 'Quiet day (0 new/reconciled entries, not Friday heartbeat).', rendered };
  }

  if (options.dryRun) {
    return { sent: false, reason: 'Dry-run mode: email send skipped.', rendered };
  }

  const recipients = parseOperatorEmails(env.OPERATOR_EMAIL);
  if (recipients.length === 0 || !env.EMAIL) {
    return {
      sent: false,
      reason: 'Missing EMAIL binding or operator digest recipients.',
      rendered,
    };
  }

  const from = env.DIGEST_FROM?.trim() || DEFAULT_DIGEST_FROM;
  await env.EMAIL.send({
    from,
    to: recipients.length === 1 ? recipients[0]! : recipients,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
  });

  return { sent: true, rendered };
}
