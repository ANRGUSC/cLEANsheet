import {
  DEFAULT_DIGEST_FROM,
  parseOperatorEmails,
  type FeedEntryRow,
  type MonitorEnv,
  type MonitorRunRow,
  type OperatorTriageRow,
  type Role4Way,
} from '../types';

export interface DigestEntryItem {
  entry: FeedEntryRow;
  triage?: Partial<OperatorTriageRow> | null;
}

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

function formatDynamicBadge(entry: FeedEntryRow): string {
  switch (entry.dynamic_status) {
    case 'verified_gold': {
      const thms = entry.checked_theorems !== null ? ` (${entry.checked_theorems.toLocaleString()} thms)` : '';
      return `Verified Gold${thms}`;
    }
    case 'build_failed':
      return 'Clean-Room Build Issues';
    case 'axiom_failed':
      return 'Non-Standard Axioms';
    case 'queued':
      return 'Clean-Room Queued';
    case 'static_only_over_cap':
      return 'Static-Only (>50k LoC cap)';
    case 'skipped_pregate':
      return 'Static-Only (Pre-Gate)';
    case 'runner_failed':
      return 'Runner Failed';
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
      for (const { entry, triage } of items) {
        const authors = parseJsonStringArray(entry.authors_json).slice(0, 4).join(', ');
        const retroTag = entry.is_retroactive_addition === 1 ? ' [RETROACTIVE v2+]' : '';
        textLines.push(
          `- arXiv:${entry.arxiv_id}v${entry.arxiv_version}${retroTag} [${entry.primary_category}] ${entry.title}`,
        );
        textLines.push(`  Authors: ${authors || 'n/a'}`);
        textLines.push(
          `  Repo: ${entry.repo_owner}/${entry.repo_name}${entry.subdir ? `/${entry.subdir}` : ''} @ ${entry.commit_sha.slice(0, 7)} | ${entry.owned_loc.toLocaleString()} LoC | ${entry.lean_toolchain ?? 'unknown toolchain'}`,
        );
        textLines.push(
          `  Verdict: Static ${entry.static_tier} | Dynamic: ${formatDynamicBadge(entry)}`,
        );
        textLines.push(`  Scorecard: ${entry.permalink_url}`);
        if (entry.attestation_url) {
          textLines.push(`  Actions Run: ${entry.attestation_url}`);
        }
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
        .map(({ entry, triage }) => {
          const authors = parseJsonStringArray(entry.authors_json).slice(0, 5).join(', ');
          const cats = parseJsonStringArray(entry.categories_json).join(', ');
          const arxivUrl = `https://arxiv.org/abs/${encodeURIComponent(entry.arxiv_id)}`;
          const repoUrl = `https://github.com/${encodeURIComponent(entry.repo_owner)}/${encodeURIComponent(entry.repo_name)}/tree/${encodeURIComponent(entry.commit_sha)}${entry.subdir ? `/${entry.subdir}` : ''}`;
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
              (<code>${escapeHtml(entry.commit_sha.slice(0, 7))}</code>) · ${entry.owned_loc.toLocaleString()} LoC · ${escapeHtml(entry.lean_toolchain ?? 'unknown toolchain')}<br/>
              <strong>Static:</strong> ${escapeHtml(entry.static_tier)} ·
              <strong>Dynamic:</strong> ${escapeHtml(formatDynamicBadge(entry))}
              ${triage?.attribution_score !== undefined ? ` · <strong>Attr:</strong> ${Number(triage.attribution_score).toFixed(2)}` : ''}
            </div>
            <div style="margin-top:8px;font-size:13px;">
              <a href="${safeHref(entry.permalink_url)}" style="display:inline-block;background:#990000;color:#ffffff;padding:6px 12px;border-radius:6px;text-decoration:none;font-weight:600;">Open cLEANsheet Scorecard →</a>
              ${entry.attestation_url ? ` <a href="${safeHref(entry.attestation_url)}" style="margin-left:8px;color:#475569;">GitHub Actions Run</a>` : ''}
            </div>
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
