import {
  DEFAULT_AUTO_OUTREACH_MAX_DAILY,
  DEFAULT_AUTO_OUTREACH_MIN_ATTRIBUTION,
  DEFAULT_AUTO_OUTREACH_PACE_SECONDS,
  DEFAULT_OUTREACH_FROM,
  DEFAULT_OUTREACH_REPLY_TO,
  DEFAULT_SHORT_LINK_BASE_URL,
  parseOperatorEmails,
  parsePositiveInt,
  type AuthorEmailSource,
  type AutoOutreachStatus,
  type FeedEntryRow,
  type MonitorD1Database,
  type MonitorEmailPayload,
  type MonitorEnv,
  type OperatorTriageRow,
  type SnapshotV1,
} from '../types';
import {
  fetchPublicGitHubContactHint,
  type PublicGitHubContactHint,
} from '../github/discover';
import { discoverAuthorEmails } from './author-contacts';
import { escapeHtml, renderRichOutreachDraftHtml } from './digest';
import { buildOutreachDraft, persistOutreachDraft, stripOutreachMarkdown } from './drafts';

export interface UnsubscribeTokenPayload {
  /** Lowercase recipient email(s) included on the outreach message */
  e: string[];
  /** Canonical lowercase `owner/repo` */
  r: string;
  /** Issued-at Unix epoch seconds */
  t: number;
}

export interface AutoOutreachOutcome {
  entryId: string;
  status: AutoOutreachStatus;
  sent: boolean;
  wouldSend?: boolean;
  recipients: string[];
  emailSource: AuthorEmailSource | null;
  sentAt: string | null;
  subject?: string | null;
  reason?: string;
}

export function isAutoOutreachGoldEnabled(env: MonitorEnv): boolean {
  return env.AUTO_OUTREACH_GOLD_ENABLED?.trim().toLowerCase() === 'true';
}

export function parseAutoOutreachMinAttribution(env: MonitorEnv): number {
  const raw = env.AUTO_OUTREACH_MIN_ATTRIBUTION?.trim();
  if (!raw) return DEFAULT_AUTO_OUTREACH_MIN_ATTRIBUTION;
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    return DEFAULT_AUTO_OUTREACH_MIN_ATTRIBUTION;
  }
  return parsed;
}

export function parseAutoOutreachMaxDaily(env: MonitorEnv): number {
  return parsePositiveInt(env.AUTO_OUTREACH_MAX_DAILY, DEFAULT_AUTO_OUTREACH_MAX_DAILY);
}

export function parseAutoOutreachPaceMs(env: MonitorEnv): number {
  const raw = env.AUTO_OUTREACH_PACE_SECONDS?.trim();
  if (!raw) return DEFAULT_AUTO_OUTREACH_PACE_SECONDS * 1000;
  const secs = Number.parseInt(raw, 10);
  if (!Number.isFinite(secs) || secs < 0) return DEFAULT_AUTO_OUTREACH_PACE_SECONDS * 1000;
  return secs * 1000;
}

export function resolveUnsubscribeSecret(env: MonitorEnv): string | null {
  const dedicated = env.UNSUBSCRIBE_SECRET?.trim();
  if (dedicated) return dedicated;
  const admin = env.ADMIN_TOKEN?.trim();
  if (admin) return `cleansheet-unsubscribe-v1:${admin}`;
  return null;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64url: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(b64url)) return null;
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64url.length % 4)) % 4);
  try {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

async function signHmacSha256(message: string, secret: string): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return new Uint8Array(sig);
}

export async function hashSuppressionTarget(raw: string): Promise<string> {
  const normalized = raw.trim().toLowerCase();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function buildRepoSuppressionKey(owner: string, repo: string): string {
  return `repo:${owner.trim().toLowerCase()}/${repo.trim().toLowerCase()}`;
}

export async function createSignedUnsubscribeToken(
  payload: UnsubscribeTokenPayload,
  secret: string,
): Promise<string> {
  const normalized: UnsubscribeTokenPayload = {
    e: Array.from(new Set(payload.e.map((x) => x.trim().toLowerCase()).filter(Boolean))),
    r: payload.r.trim().toLowerCase(),
    t: Math.floor(payload.t),
  };
  const bodyB64 = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(normalized)));
  const sigBytes = await signHmacSha256(bodyB64, secret);
  return `${bodyB64}.${bytesToBase64Url(sigBytes)}`;
}

export async function verifySignedUnsubscribeToken(
  token: string,
  secret: string,
): Promise<UnsubscribeTokenPayload | null> {
  const trimmed = token.trim();
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== trimmed.lastIndexOf('.')) return null;

  const bodyB64 = trimmed.slice(0, dotIdx);
  const sigB64 = trimmed.slice(dotIdx + 1);
  const suppliedSig = base64UrlToBytes(sigB64);
  if (!suppliedSig) return null;

  const expectedSig = await signHmacSha256(bodyB64, secret);
  if (!constantTimeEqualBytes(suppliedSig, expectedSig)) return null;

  const bodyBytes = base64UrlToBytes(bodyB64);
  if (!bodyBytes) return null;

  try {
    const parsed = JSON.parse(new TextDecoder().decode(bodyBytes)) as Partial<UnsubscribeTokenPayload>;
    if (
      !Array.isArray(parsed.e) ||
      typeof parsed.r !== 'string' ||
      typeof parsed.t !== 'number' ||
      !Number.isFinite(parsed.t)
    ) {
      return null;
    }
    const emails = parsed.e
      .filter((x): x is string => typeof x === 'string' && x.includes('@'))
      .map((x) => x.trim().toLowerCase());
    const repo = parsed.r.trim().toLowerCase();
    if (emails.length === 0 && !repo) return null;
    return { e: emails, r: repo, t: parsed.t };
  } catch {
    return null;
  }
}

export function buildUnsubscribeUrl(token: string, shortLinkBaseUrl?: string): string {
  const base = (shortLinkBaseUrl?.trim() || DEFAULT_SHORT_LINK_BASE_URL).replace(/\/+$/, '');
  return `${base}/unsubscribe?token=${encodeURIComponent(token)}`;
}

export async function isTargetSuppressed(
  db: MonitorD1Database | undefined,
  rawTarget: string,
): Promise<boolean> {
  if (!db) return false;
  const hash = await hashSuppressionTarget(rawTarget);
  const row = await db
    .prepare('SELECT target_hash FROM outreach_suppressions WHERE target_hash = ? LIMIT 1')
    .bind(hash)
    .first<{ target_hash: string }>();
  return Boolean(row);
}

export async function recordOutreachSuppressions(
  db: MonitorD1Database,
  payload: UnsubscribeTokenPayload,
  nowIso: string,
  reason = 'author_one_click_unsubscribe',
): Promise<{ suppressedEmails: number; suppressedRepo: boolean }> {
  let suppressedEmails = 0;
  for (const email of payload.e) {
    const hash = await hashSuppressionTarget(email);
    await db
      .prepare(
        `INSERT OR IGNORE INTO outreach_suppressions (target_hash, target_type, created_at, reason)
         VALUES (?, 'email', ?, ?)`,
      )
      .bind(hash, nowIso, reason)
      .run();
    suppressedEmails += 1;
  }

  let suppressedRepo = false;
  if (payload.r && payload.r.includes('/')) {
    const repoKey = payload.r.startsWith('repo:') ? payload.r : `repo:${payload.r}`;
    const hash = await hashSuppressionTarget(repoKey);
    await db
      .prepare(
        `INSERT OR IGNORE INTO outreach_suppressions (target_hash, target_type, created_at, reason)
         VALUES (?, 'repo', ?, ?)`,
      )
      .bind(hash, nowIso, reason)
      .run();
    suppressedRepo = true;
  }

  return { suppressedEmails, suppressedRepo };
}

export async function findPreviouslyContactedEmails(
  db: MonitorD1Database | undefined,
  emails: readonly string[],
): Promise<string[]> {
  if (!db || emails.length === 0) return [];
  const contacted: string[] = [];
  for (const email of emails) {
    const hash = await hashSuppressionTarget(email);
    const row = await db
      .prepare('SELECT email_hash FROM outreach_sent_recipients WHERE email_hash = ? LIMIT 1')
      .bind(hash)
      .first<{ email_hash: string }>();
    if (row) {
      contacted.push(email);
    }
  }
  return contacted;
}

export async function hasPriorAutoOutreachForPaperOrRepo(
  db: MonitorD1Database | undefined,
  entry: Pick<FeedEntryRow, 'id' | 'arxiv_id' | 'repo_owner' | 'repo_name'>,
): Promise<boolean> {
  if (!db) return false;
  const row = await db
    .prepare(
      `SELECT f.id
       FROM feed_entries f
       INNER JOIN operator_triage t ON t.entry_id = f.id
       WHERE f.id != ?
         AND t.auto_outreach_status = 'sent'
         AND (
           LOWER(f.arxiv_id) = LOWER(?)
           OR (LOWER(f.repo_owner) = LOWER(?) AND LOWER(f.repo_name) = LOWER(?))
         )
       LIMIT 1`,
    )
    .bind(entry.id, entry.arxiv_id, entry.repo_owner, entry.repo_name)
    .first<{ id: string }>();
  return Boolean(row);
}

// D1 executes the entire conflict check, rolling cap and group claim in
// one SQLite statement. No partial membership or check-then-send window.
export async function claimOutreach(db: MonitorD1Database, entry: FeedEntryRow,
  recipients: string[], nowIso: string, limit: number): Promise<boolean> {
  const hashes = JSON.stringify(await Promise.all(recipients.map(hashSuppressionTarget)));
  const cutoff = new Date(Date.parse(nowIso) - 86400000).toISOString().replace('.000Z', 'Z');
  const result = await db.prepare(`INSERT OR IGNORE INTO outreach_claims
    (entry_id, paper, repo, recipient_hashes, claimed_at, state)
    SELECT ?1, ?2, ?3, ?4, ?5, 'reserved'
    WHERE NOT EXISTS (
      SELECT 1 FROM outreach_claims c, json_each(c.recipient_hashes) r
      WHERE r.value IN (SELECT value FROM json_each(?4)))
    AND NOT EXISTS (SELECT 1 FROM outreach_sent_recipients
      WHERE email_hash IN (SELECT value FROM json_each(?4)))
    AND NOT EXISTS (SELECT 1 FROM outreach_suppressions
      WHERE target_hash IN (SELECT value FROM json_each(?4)) OR target_hash = ?8)
    AND (SELECT count(*) FROM (
      SELECT entry_id FROM outreach_claims WHERE claimed_at >= ?6
      UNION SELECT entry_id FROM operator_triage WHERE auto_outreach_sent_at >= ?6
    )) < ?7`)
    .bind(entry.id, entry.arxiv_id.toLowerCase(), `${entry.repo_owner}/${entry.repo_name}`.toLowerCase(),
      hashes, nowIso, cutoff, limit, await hashSuppressionTarget(`${entry.repo_owner}/${entry.repo_name}`)).run();
  return result.success && result.meta?.changes === 1;
}

export async function recordSentRecipients(
  db: MonitorD1Database | undefined,
  entry: Pick<FeedEntryRow, 'id' | 'arxiv_id' | 'repo_owner' | 'repo_name'>,
  emails: readonly string[],
  sentAtIso: string,
): Promise<void> {
  if (!db) return;
  for (const email of emails) {
    const hash = await hashSuppressionTarget(email);
    await db
      .prepare(
        `INSERT OR IGNORE INTO outreach_sent_recipients (
          email_hash, first_sent_at, entry_id, arxiv_id, repo_owner, repo_name
        ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(hash, sentAtIso, entry.id, entry.arxiv_id, entry.repo_owner, entry.repo_name)
      .run();
  }
}

export async function countRecentAutoOutreachSent(
  db: MonitorD1Database | undefined,
  now: Date,
): Promise<number> {
  if (!db) return 0;
  const cutoffIso = new Date(now.getTime() - 24 * 60 * 60 * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z');
  const row = await db
    .prepare(
      `SELECT COUNT(*) as cnt
       FROM operator_triage
       WHERE auto_outreach_status = 'sent'
         AND auto_outreach_sent_at >= ?`,
    )
    .bind(cutoffIso)
    .first<{ cnt: number }>();
  return Number(row?.cnt ?? 0);
}

export async function persistAutoOutreachOutcome(
  db: MonitorD1Database | undefined,
  outcome: AutoOutreachOutcome,
): Promise<void> {
  if (!db) return;
  const recipientsJson = outcome.recipients.length > 0 ? JSON.stringify(outcome.recipients) : null;
  if (outcome.sent) {
    await db
      .prepare(
        `UPDATE operator_triage
         SET auto_outreach_status = 'sent',
             auto_outreach_sent_at = ?,
             auto_outreach_recipients = ?,
             auto_outreach_email_source = ?,
             auto_outreach_error = NULL,
             operator_status = 'sent'
         WHERE entry_id = ?`,
      )
      .bind(outcome.sentAt, recipientsJson, outcome.emailSource, outcome.entryId)
      .run();
  } else {
    await db
      .prepare(
        `UPDATE operator_triage
         SET auto_outreach_status = ?,
             auto_outreach_recipients = COALESCE(?, auto_outreach_recipients),
             auto_outreach_email_source = COALESCE(?, auto_outreach_email_source),
             auto_outreach_error = ?
         WHERE entry_id = ? AND auto_outreach_sent_at IS NULL`,
      )
      .bind(
        outcome.status,
        recipientsJson,
        outcome.emailSource,
        outcome.reason ?? null,
        outcome.entryId,
      )
      .run();
  }
}

export function renderGoldAutoOutreachEmail(options: {
  entry: FeedEntryRow;
  subject: string;
  draftBody: string;
  unsubscribeUrl?: string | null;
  shortLinkBaseUrl?: string;
}): { subject: string; text: string; html: string } {
  const { entry, subject, draftBody, unsubscribeUrl, shortLinkBaseUrl } = options;

  const textFooter = unsubscribeUrl
    ? `\n\n---\nThis automated cLEANsheet verification note was sent for your new arXiv preprint's Lean 4 repository. To opt out of future automated cLEANsheet emails for this repository or address: ${unsubscribeUrl}`
    : '';
  const text = `${stripOutreachMarkdown(draftBody).trim()}${textFooter}`;

  const richBodyHtml = renderRichOutreachDraftHtml(draftBody, entry, shortLinkBaseUrl);
  const htmlFooter = unsubscribeUrl
    ? `<div style="margin-top:20px;padding-top:12px;border-top:1px solid #e2e8f0;font-size:11px;line-height:1.45;color:#64748b;">
        This automated cLEANsheet verification note was sent for your new arXiv preprint's Lean 4 repository.
        <a href="${escapeHtml(unsubscribeUrl)}" style="color:#475569;text-decoration:underline;">Opt out of future automated cLEANsheet emails</a>.
      </div>`
    : '';

  const html = `<!doctype html>
<html>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;line-height:1.55;color:#1e293b;margin:0;padding:16px;">
  <div style="max-width:640px;">
    ${richBodyHtml}
    ${htmlFooter}
  </div>
</body>
</html>`;

  return { subject, text, html };
}

export function isEligibleForGoldAutoOutreach(
  entry: FeedEntryRow,
  triage: Partial<OperatorTriageRow> | null | undefined,
  options: { allowAlreadyDigested?: boolean } = {},
): { eligible: boolean; status?: AutoOutreachStatus; reason?: string } {
  if (
    entry.dynamic_status !== 'verified_gold' ||
    entry.static_tier !== 'Gold' ||
    (entry.checked_theorems ?? 0) <= 0
  ) {
    return { eligible: false, status: 'skipped_ineligible' };
  }
  if (
    triage?.draft_outreach_kind !== 'celebrate_verified_gold' ||
    !triage.draft_email_subject ||
    !triage.draft_email_body
  ) {
    return {
      eligible: false,
      status: 'skipped_ineligible',
      reason: 'Entry does not have a celebrate_verified_gold draft.',
    };
  }
  if (triage.auto_outreach_sent_at || triage.operator_status === 'sent' || triage.operator_status === 'dismissed') {
    return {
      eligible: false,
      status: 'skipped_ineligible',
      reason: 'Entry was already sent or dismissed.',
    };
  }
  if (!options.allowAlreadyDigested && triage.digest_emailed_at) {
    return {
      eligible: false,
      status: 'skipped_ineligible',
      reason: 'Historical or already-digested entry (auto-outreach only applies to newly discovered papers).',
    };
  }
  return { eligible: true };
}

export interface SendGoldAutoOutreachOptions {
  contactHint?: PublicGitHubContactHint | null;
  fetchImpl?: typeof fetch;
  now?: Date;
  dryRun?: boolean;
  /** When true, runs full discovery + guardrails and reports `wouldSend` without sending or mutating D1. */
  previewOnly?: boolean;
  /** Explicitly allow sending for a prior-digested backlog entry (admin endpoint only; never set by daily cron). */
  allowAlreadyDigested?: boolean;
  sentSoFarInRun?: number;
}

/**
 * Evaluates all safety guardrails for a Verified Gold entry, discovers the author's
 * email (arXiv LaTeX -> HTML -> PDF -> GitHub profile -> GitHub commits), checks
 * `outreach_suppressions` and the daily cap, sends the email with BCC to operators
 * and signed 1-click opt-out headers/footer, and persists the audit outcome in D1.
 */
export async function evaluateAndSendGoldAutoOutreach(
  entry: FeedEntryRow,
  triage: Partial<OperatorTriageRow> | null | undefined,
  env: MonitorEnv,
  options: SendGoldAutoOutreachOptions = {},
): Promise<AutoOutreachOutcome> {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString().replace(/\.\d{3}Z$/, 'Z');

  // 1. Strict Verified Gold & non-retroactive check
  const elig = isEligibleForGoldAutoOutreach(entry, triage, {
    allowAlreadyDigested: options.allowAlreadyDigested,
  });
  if (!elig.eligible) {
    return {
      entryId: entry.id,
      status: elig.status ?? 'skipped_ineligible',
      sent: false,
      recipients: [],
      emailSource: null,
      sentAt: null,
      reason: elig.reason,
    };
  }

  // 2. Kill switch & dry-run guard (previewOnly bypasses dryRun early-exit so callers can inspect discovered emails)
  if (!options.previewOnly && (!isAutoOutreachGoldEnabled(env) || options.dryRun)) {
    return {
      entryId: entry.id,
      status: 'skipped_disabled',
      sent: false,
      recipients: [],
      emailSource: null,
      sentAt: null,
      reason: options.dryRun
        ? 'Dry-run / skip-email mode: automated author email skipped.'
        : 'AUTO_OUTREACH_GOLD_ENABLED is disabled.',
    };
  }

  // 3. Re-verify in D1 that this exact entry wasn't already auto-sent (idempotency guard for workflow retries)
  if (env.MONITOR_DB) {
    const fresh = await env.MONITOR_DB.prepare(
      'SELECT auto_outreach_status, auto_outreach_sent_at, auto_outreach_recipients, auto_outreach_email_source FROM operator_triage WHERE entry_id = ?',
    )
      .bind(entry.id)
      .first<
        Pick<
          OperatorTriageRow,
          | 'auto_outreach_status'
          | 'auto_outreach_sent_at'
          | 'auto_outreach_recipients'
          | 'auto_outreach_email_source'
        >
      >();
    if (fresh?.auto_outreach_status === 'sent' && fresh.auto_outreach_sent_at) {
      let existingRecipients: string[] = [];
      try {
        existingRecipients = fresh.auto_outreach_recipients
          ? (JSON.parse(fresh.auto_outreach_recipients) as string[])
          : [];
      } catch {
        existingRecipients = [];
      }
      return {
        entryId: entry.id,
        status: 'sent',
        sent: true,
        recipients: existingRecipients,
        emailSource: (fresh.auto_outreach_email_source as AuthorEmailSource | null) ?? null,
        sentAt: fresh.auto_outreach_sent_at,
      };
    }
  }

  // 3b. Never auto-email the same paper or repository more than once (ever)
  if (await hasPriorAutoOutreachForPaperOrRepo(env.MONITOR_DB, entry)) {
    const outcome: AutoOutreachOutcome = {
      entryId: entry.id,
      status: 'skipped_already_contacted',
      sent: false,
      recipients: [],
      emailSource: null,
      sentAt: null,
      reason: `Paper arXiv:${entry.arxiv_id} or repository ${entry.repo_owner}/${entry.repo_name} already received an automated Gold email - held for manual review.`,
    };
    if (!options.previewOnly) {
      await persistAutoOutreachOutcome(env.MONITOR_DB, outcome);
    }
    return outcome;
  }

  // 4. Attribution confidence threshold (default >= 0.50)
  const minAttribution = parseAutoOutreachMinAttribution(env);
  const attributionScore = Number(triage?.attribution_score ?? 0);
  if (attributionScore < minAttribution) {
    const outcome: AutoOutreachOutcome = {
      entryId: entry.id,
      status: 'skipped_low_attribution',
      sent: false,
      recipients: [],
      emailSource: null,
      sentAt: null,
      reason: `Repo Match score ${attributionScore.toFixed(2)} is below auto-email threshold ${minAttribution.toFixed(2)} - held for manual review.`,
    };
    if (!options.previewOnly) {
      await persistAutoOutreachOutcome(env.MONITOR_DB, outcome);
    }
    return outcome;
  }

  // 5. Daily safety cap (default 5 / 24h)
  const maxDaily = parseAutoOutreachMaxDaily(env);
  const sentLast24h = env.MONITOR_DB
    ? await countRecentAutoOutreachSent(env.MONITOR_DB, now)
    : (options.sentSoFarInRun ?? 0);
  if (sentLast24h >= maxDaily) {
    const outcome: AutoOutreachOutcome = {
      entryId: entry.id,
      status: 'skipped_daily_cap',
      sent: false,
      recipients: [],
      emailSource: null,
      sentAt: null,
      reason: `Daily automated Gold outreach cap reached (${sentLast24h}/${maxDaily} sent in last 24h) - held for manual review.`,
    };
    if (!options.previewOnly) {
      await persistAutoOutreachOutcome(env.MONITOR_DB, outcome);
    }
    return outcome;
  }

  // 6. Repo-level suppression check before fetching paper sources
  const repoKey = buildRepoSuppressionKey(entry.repo_owner, entry.repo_name);
  if (await isTargetSuppressed(env.MONITOR_DB, repoKey)) {
    const outcome: AutoOutreachOutcome = {
      entryId: entry.id,
      status: 'skipped_suppressed',
      sent: false,
      recipients: [],
      emailSource: null,
      sentAt: null,
      reason: `Repository ${entry.repo_owner}/${entry.repo_name} is on the opt-out suppression list.`,
    };
    if (!options.previewOnly) {
      await persistAutoOutreachOutcome(env.MONITOR_DB, outcome);
    }
    return outcome;
  }

  // 7. Discover author email(s): arXiv LaTeX -> HTML -> PDF -> GitHub profile -> GitHub commits
  const discovered = await discoverAuthorEmails(entry, env, {
    contactHint: options.contactHint,
    fetchImpl: options.fetchImpl,
  });
  if (discovered.emails.length === 0) {
    const outcome: AutoOutreachOutcome = {
      entryId: entry.id,
      status: 'skipped_no_email',
      sent: false,
      recipients: [],
      emailSource: null,
      sentAt: null,
      reason:
        discovered.note ||
        'No author email found in arXiv LaTeX/HTML/PDF, GitHub profile, or GitHub commits - held for manual lookup.',
    };
    if (!options.previewOnly) {
      await persistAutoOutreachOutcome(env.MONITOR_DB, outcome);
    }
    return outcome;
  }

  // 8. Email-level suppression check
  const allowedRecipients: string[] = [];
  for (const email of discovered.emails) {
    if (!(await isTargetSuppressed(env.MONITOR_DB, email))) {
      allowedRecipients.push(email);
    }
  }
  if (allowedRecipients.length === 0) {
    const outcome: AutoOutreachOutcome = {
      entryId: entry.id,
      status: 'skipped_suppressed',
      sent: false,
      recipients: discovered.emails,
      emailSource: discovered.source,
      sentAt: null,
      reason: 'Discovered author email address is on the opt-out suppression list.',
    };
    if (!options.previewOnly) {
      await persistAutoOutreachOutcome(env.MONITOR_DB, outcome);
    }
    return outcome;
  }

  // 8b. Strict once-ever author check: if any discovered author email already received an automated Gold email, hold for manual review
  const previouslyContacted = await findPreviouslyContactedEmails(env.MONITOR_DB, allowedRecipients);
  if (previouslyContacted.length > 0) {
    const outcome: AutoOutreachOutcome = {
      entryId: entry.id,
      status: 'skipped_already_contacted',
      sent: false,
      recipients: allowedRecipients,
      emailSource: discovered.source,
      sentAt: null,
      reason: `Author email (${previouslyContacted.join(', ')}) already received a prior cLEANsheet Verified Gold email - held for manual review so no author is auto-emailed twice.`,
    };
    if (!options.previewOnly) {
      await persistAutoOutreachOutcome(env.MONITOR_DB, outcome);
    }
    return outcome;
  }

  if (options.previewOnly) {
    return {
      entryId: entry.id,
      status: 'skipped_disabled',
      sent: false,
      wouldSend: true,
      recipients: allowedRecipients,
      emailSource: discovered.source,
      sentAt: null,
      subject: triage!.draft_email_subject!,
      reason: 'Dry-run preview: eligible and ready to send.',
    };
  }

  if (!env.EMAIL) {
    const outcome: AutoOutreachOutcome = {
      entryId: entry.id,
      status: 'failed',
      sent: false,
      recipients: allowedRecipients,
      emailSource: discovered.source,
      sentAt: null,
      reason: 'Missing EMAIL binding on monitor worker.',
    };
    await persistAutoOutreachOutcome(env.MONITOR_DB, outcome);
    return outcome;
  }

  // 9. Build signed 1-click unsubscribe URL + RFC 8058 headers
  const unsubSecret = resolveUnsubscribeSecret(env);
  let unsubscribeUrl: string | null = null;
  if (unsubSecret) {
    const token = await createSignedUnsubscribeToken(
      {
        e: allowedRecipients,
        r: `${entry.repo_owner}/${entry.repo_name}`.toLowerCase(),
        t: Math.floor(now.getTime() / 1000),
      },
      unsubSecret,
    );
    unsubscribeUrl = buildUnsubscribeUrl(token, env.SHORT_LINK_BASE_URL);
  }

  const rendered = renderGoldAutoOutreachEmail({
    entry,
    subject: triage!.draft_email_subject!,
    draftBody: triage!.draft_email_body!,
    unsubscribeUrl,
    shortLinkBaseUrl: env.SHORT_LINK_BASE_URL,
  });

  const from = env.OUTREACH_FROM?.trim() || DEFAULT_OUTREACH_FROM;
  const replyTo = env.OUTREACH_REPLY_TO?.trim() || DEFAULT_OUTREACH_REPLY_TO;
  const recipientSet = new Set(allowedRecipients.map((e) => e.toLowerCase()));
  const bccList = parseOperatorEmails(env.OUTREACH_BCC ?? env.OPERATOR_EMAIL).filter(
    (addr) => !recipientSet.has(addr.toLowerCase()),
  );

  const payload: MonitorEmailPayload = {
    from,
    to: allowedRecipients.length === 1 ? allowedRecipients[0]! : allowedRecipients,
    ...(bccList.length > 0 ? { bcc: bccList.length === 1 ? bccList[0]! : bccList } : {}),
    replyTo,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    ...(unsubscribeUrl
      ? {
          headers: {
            'List-Unsubscribe': `<${unsubscribeUrl}>, <mailto:${replyTo}?subject=unsubscribe>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
        }
      : {}),
  };

  const db = env.MONITOR_DB;
  const outcome: AutoOutreachOutcome = {
    entryId: entry.id, status: 'skipped_already_contacted', sent: false,
    recipients: allowedRecipients, emailSource: discovered.source, sentAt: null, subject: rendered.subject,
  };
  if (!db || !(await claimOutreach(db, entry, allowedRecipients, nowIso, maxDaily))) {
    return { ...outcome, reason: 'No exclusive delivery reservation. Check prior claims, suppressions and the daily cap.' };
  }

  try {
    await env.EMAIL.send(payload);
    outcome.sent = true;
    outcome.sentAt = nowIso;
    outcome.status = 'sent';
  } catch {
    outcome.status = 'unconfirmed';
    outcome.reason = 'Delivery was not confirmed. Reconcile with the email provider before retrying.';
  }
  try {
    const state = outcome.sent ? 'accepted' : 'unconfirmed';
    await db.prepare('UPDATE outreach_claims SET state = ? WHERE entry_id = ?').bind(state, entry.id).run();
    if (outcome.sent) await recordSentRecipients(db, entry, allowedRecipients, nowIso);
    await persistAutoOutreachOutcome(db, outcome);
  } catch {
    if (outcome.sent) {
      outcome.status = 'record_error';
      outcome.reason = 'Provider accepted the message. Reconcile the database record without resending.';
      await db.prepare("UPDATE outreach_claims SET state = 'record_error' WHERE entry_id = ?")
        .bind(entry.id).run().catch(() => undefined);
    }
    // Even if D1 is unavailable, the original claim still prevents a retry.
  }
  return outcome;
}

export interface GoldBacklogOutreachParams {
  entryId?: string;
  sinceDate?: string;
  limit?: number;
  dryRun?: boolean;
  paceMs?: number;
}

export interface GoldBacklogOutreachItemResult extends AutoOutreachOutcome {
  arxivId: string;
  repo: string;
  title: string;
  discoveredAt: string;
  attributionScore: number;
}

export interface GoldBacklogOutreachSummary {
  status: 'completed';
  dryRun: boolean;
  evaluatedCount: number;
  sentCount: number;
  wouldSendCount: number;
  results: GoldBacklogOutreachItemResult[];
}

export async function runGoldBacklogOutreach(
  env: MonitorEnv,
  params: GoldBacklogOutreachParams = {},
  deps: {
    fetchImpl?: typeof fetch;
    sleepImpl?: (ms: number, label?: string) => Promise<void>;
    runStep?: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
    now?: () => Date;
  } = {},
): Promise<GoldBacklogOutreachSummary> {
  if (!env.MONITOR_DB) {
    return {
      status: 'completed',
      dryRun: Boolean(params.dryRun),
      evaluatedCount: 0,
      sentCount: 0,
      wouldSendCount: 0,
      results: [],
    };
  }

  const nowFn = deps.now ?? (() => new Date());
  const runStep = deps.runStep ?? (async <T>(_name: string, fn: () => Promise<T>) => fn());
  const sleepFn =
    deps.sleepImpl ??
    (async (ms: number) => {
      if (ms > 0) await new Promise<void>((resolve) => setTimeout(resolve, ms));
    });

  const maxDaily = parseAutoOutreachMaxDaily(env);
  const limit = Math.min(maxDaily, Math.max(1, Number(params.limit ?? 1) || 1));
  const dryRun = Boolean(params.dryRun);
  const paceMs = Math.min(300_000, Math.max(0, Number(params.paceMs ?? 0) || 0));

  const entries = await runStep('select-gold-backlog-entries', async () => {
    if (params.entryId?.trim()) {
      const idPrefix = params.entryId.trim().toLowerCase();
      const { results } = await env.MONITOR_DB!.prepare(
        `SELECT * FROM feed_entries
         WHERE LOWER(substr(id, 1, ?)) = ?
         ORDER BY discovered_at DESC
         LIMIT 1`,
      )
        .bind(idPrefix.length, idPrefix)
        .all<FeedEntryRow>();
      return results;
    }

    const sinceDate =
      params.sinceDate?.trim() ||
      new Date(nowFn().getTime() - 5 * 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const { results } = await env.MONITOR_DB!.prepare(
      `SELECT f.*
       FROM feed_entries f
       INNER JOIN operator_triage t ON t.entry_id = f.id
       WHERE f.dynamic_status = 'verified_gold'
         AND f.static_tier = 'Gold'
         AND f.checked_theorems > 0
         AND f.discovered_at >= ?
         AND t.auto_outreach_sent_at IS NULL
         AND t.operator_status = 'pending'
       ORDER BY f.discovered_at DESC
       LIMIT 25`,
    )
      .bind(sinceDate)
      .all<FeedEntryRow>();
    return results;
  });

  const results: GoldBacklogOutreachItemResult[] = [];
  let sentCount = 0;
  let wouldSendCount = 0;

  for (const entry of entries) {
    if (!dryRun && sentCount >= limit) break;
    if (dryRun && wouldSendCount >= limit && params.limit !== undefined) break;

    if (!dryRun && sentCount > 0 && paceMs > 0) {
      await sleepFn(paceMs, 'backlog-outreach-pace');
    }

    const sentSoFar = sentCount;
    const itemRes = await runStep(`backlog-outreach-${entry.id.slice(0, 12)}`, async () => {
      let triage = await env.MONITOR_DB!.prepare('SELECT * FROM operator_triage WHERE entry_id = ?')
        .bind(entry.id)
        .first<OperatorTriageRow>();
      if (!triage) return null;

      if (triage.draft_outreach_kind !== 'celebrate_verified_gold' || !triage.draft_email_body) {
        let snap: SnapshotV1 | null = null;
        if (env.SNAPSHOT_BUCKET) {
          const obj = await env.SNAPSHOT_BUCKET.get(entry.snapshot_r2_key);
          if (obj) {
            try {
              snap = await obj.json<SnapshotV1>();
            } catch {
              snap = null;
            }
          }
        }
        const draft = buildOutreachDraft(entry, snap?.dynamicAttestation, snap?.staticReport, {
          shortLinkBaseUrl: env.SHORT_LINK_BASE_URL,
        });
        if (!dryRun) {
          await persistOutreachDraft(env.MONITOR_DB, entry.id, draft);
        }
        triage = {
          ...triage,
          draft_outreach_kind: draft.kind,
          draft_email_subject: draft.subject,
          draft_email_body: draft.body,
        };
      }

      const contactHint = await fetchPublicGitHubContactHint(entry.repo_owner, env, {
        fetchImpl: deps.fetchImpl,
      });

      const outcome = await evaluateAndSendGoldAutoOutreach(entry, triage, env, {
        contactHint,
        fetchImpl: deps.fetchImpl,
        now: nowFn(),
        previewOnly: dryRun,
        allowAlreadyDigested: true,
        sentSoFarInRun: sentSoFar,
      });

      return {
        ...outcome,
        arxivId: entry.arxiv_id,
        repo: `${entry.repo_owner}/${entry.repo_name}`,
        title: entry.title,
        discoveredAt: entry.discovered_at,
        attributionScore: triage.attribution_score,
      };
    });

    if (!itemRes) continue;
    if (itemRes.sent) sentCount += 1;
    if (itemRes.wouldSend) wouldSendCount += 1;
    results.push(itemRes);
  }

  return {
    status: 'completed',
    dryRun,
    evaluatedCount: results.length,
    sentCount,
    wouldSendCount,
    results,
  };
}
