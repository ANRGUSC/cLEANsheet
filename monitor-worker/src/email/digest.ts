import { TOOL_META } from '../../../src/core/metadata';
import { MAX_BOT_STATIC_FILES } from '../audit/static';
import type { PublicGitHubContactHint } from '../github/discover';
import {
  DEFAULT_DIGEST_FROM,
  parseOperatorEmails,
  type FeedEntryRow,
  type MonitorEnv,
  type MonitorRunRow,
  type OperatorTriageRow,
  type RepoImpactCheckRow,
  type Role4Way,
  type SnapshotV1,
} from '../types';
import { buildShortScorecardUrl, stripOutreachMarkdown } from './drafts';

export interface DigestEntryItem {
  entry: FeedEntryRow;
  triage?: Partial<OperatorTriageRow> | null;
  snapshot?: SnapshotV1 | null;
  contactHint?: PublicGitHubContactHint | null;
}

export interface DigestImpactImprovement {
  check: RepoImpactCheckRow;
  arxivId?: string | null;
  title?: string | null;
  permalinkUrl?: string | null;
}

export const FINDINGS_TLDR_DISCLAIMER =
  'TL;DR summary only - additional findings, exact file:line references, and remediation details may exist at the cLEANsheet scorecard link above.';

export const REPO_MATCH_FOOTER_LEGEND =
  'Repo Match (0.00–1.00): deterministic arXiv-to-GitHub attribution score (+0.70 exact arXiv ID in README/description, +0.12–0.45 title overlap, +0.25 author match; ≥0.25 accepted).';

export const OUTREACH_DRAFT_POLICY_NOTE =
  'Outreach draft policy: Author email drafts are generated for Verified Gold, Clean-Room Passed (Static Silver), clean repos missing a Lake default target, and as optional learning-oriented Pilot Drafts for Static Bronze repos (clearly badged for operator review before sending); timed-out, failed, incomplete, or over-cap repos are held for manual review.';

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
  impactImprovements?: readonly DigestImpactImprovement[];
  now?: Date;
  forceSend?: boolean;
}): boolean {
  if (options.forceSend) return true;
  if (options.entries.length > 0) return true;
  if ((options.impactImprovements?.length ?? 0) > 0) return true;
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
    return `Incomplete (${entry.owned_lean_files.toLocaleString()} .lean files > ${MAX_BOT_STATIC_FILES}-file Worker cap - audit via web/CLI)`;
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
      `Mega-repo: ${entry.owned_lean_files.toLocaleString()} .lean files exceeded the ${MAX_BOT_STATIC_FILES}-file Worker scan cap - audit via the cLEANsheet web app or local CLI.`,
    );
  } else if (entry.dynamic_status === 'verified_gold') {
    const thms = entry.checked_theorems ?? dyn?.checkedTheorems ?? 0;
    pushUnique(
      `Clean-room offline lake build passed with ${thms.toLocaleString()} audited theorem${thms === 1 ? '' : 's'} (standard Lean axioms only).`,
    );
  } else if (entry.dynamic_status === 'build_passed_static_silver') {
    const thms = entry.checked_theorems ?? dyn?.checkedTheorems ?? 0;
    pushUnique(
      `Clean-room offline lake build passed with ${thms.toLocaleString()} audited theorem${thms === 1 ? '' : 's'} (standard Lean axioms only), but Static tier is ${entry.static_tier} - review warnings below.`,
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
      return `Clean-Room Passed (Static Silver - review warnings${thms})`;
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

/**
 * Produces a specific, plain-English 1-line explanation of why no author outreach
 * draft was auto-generated for an entry (T8).
 */
export function explainNoDraftReason(
  entry: FeedEntryRow,
  triage?: Partial<OperatorTriageRow> | null,
  snapshot?: SnapshotV1 | null,
): string {
  const debugNote = triage?.debug_notes?.trim();

  if (isMegaRepoWorkerCap(entry)) {
    return `No author draft generated - mega-repo exceeded the ${MAX_BOT_STATIC_FILES}-file Worker scan cap (${entry.owned_lean_files.toLocaleString()} .lean files); audit via web/CLI before outreach.`;
  }
  if (entry.dynamic_status === 'queued') {
    return 'No author draft generated yet - clean-room verification is still queued; a draft will be prepared once the build completes.';
  }
  if (entry.dynamic_status === 'runner_failed') {
    return 'No author draft generated - clean-room GitHub Actions runner failed or timed out; manual review recommended.';
  }
  if (entry.dynamic_status === 'static_only_over_cap') {
    return `No author draft generated - repository (${entry.owned_loc.toLocaleString()} owned LoC) exceeded the bot clean-room LoC cap; manual review recommended.`;
  }
  if (entry.static_tier === 'Bronze') {
    const conciseDetail = debugNote
      ? debugNote.replace(/\.+$/, '').slice(0, 140)
      : 'blocking soundness or packaging issues';
    return `No author draft generated - Static Bronze (${conciseDetail}); manual review recommended.`;
  }
  if (entry.dynamic_status === 'axiom_failed') {
    const zeroThms = (entry.checked_theorems ?? snapshot?.dynamicAttestation?.checkedTheorems ?? 0) === 0;
    return zeroThms
      ? 'No author draft generated - clean-room build audited 0 theorems (axiom audit error); manual review recommended.'
      : 'No author draft generated - clean-room axiom audit flagged non-standard axioms; manual review recommended.';
  }
  if (entry.dynamic_status === 'build_failed') {
    return 'No author draft generated - clean-room offline build failed without a single-line packaging fix; manual review recommended.';
  }
  if (entry.dynamic_status === 'skipped_pregate') {
    const conciseDetail = debugNote
      ? debugNote.replace(/\.+$/, '').slice(0, 140)
      : 'did not pass clean-room pre-gate';
    return `No author draft generated - skipped clean-room pre-gate (${conciseDetail}); manual review recommended.`;
  }
  if (entry.static_tier === 'Incomplete') {
    return 'No author draft generated - static scan was incomplete; manual review recommended.';
  }
  return 'No author draft generated - flagged for manual review before considering outreach.';
}

const DRAFT_INLINE_TOKEN_RE =
  /(your permanent cryptographically attested cLEANsheet scorecard \(https?:\/\/[^\s)]+\)|permanent cryptographically attested scorecard \(https?:\/\/[^\s)]+\)|your permanent cLEANsheet scorecard \(https?:\/\/[^\s)]+\)|permanent cLEANsheet scorecard \(https?:\/\/[^\s)]+\)|your cLEANsheet scorecard \(https?:\/\/[^\s)]+\)|Good Examples to Follow showcase \((?:which we add all Verified Gold repos to:\s*)?https?:\/\/[^\s)]+\)|Proof Rosetta \(https?:\/\/[^\s)]+\)|\(live example:\s*https?:\/\/[^\s)]+\)|\(citation instructions:\s*https?:\/\/[^\s)]+\)|A question for you \(read the rest for context\):|\*\*[^*\n]+\*\*|`[^`\n]+`|https?:\/\/[^\s<>()]+|\bcLEANsheet\b)/g;

function formatDraftInlineHtml(
  text: string,
  state: { linkedCleansheetRepo: boolean },
  scorecardHref: string,
): string {
  let out = '';
  let lastIdx = 0;
  DRAFT_INLINE_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = DRAFT_INLINE_TOKEN_RE.exec(text)) !== null) {
    const start = match.index;
    const token = match[0];
    if (start > lastIdx) {
      out += escapeHtml(text.slice(lastIdx, start));
    }

    if (
      token.startsWith('your permanent cryptographically attested cLEANsheet scorecard (') ||
      token.startsWith('permanent cryptographically attested scorecard (') ||
      token.startsWith('your permanent cLEANsheet scorecard (') ||
      token.startsWith('permanent cLEANsheet scorecard (') ||
      token.startsWith('your cLEANsheet scorecard (')
    ) {
      const urlMatch = token.match(/^(.+?)\s+\((https?:\/\/[^\s)]+)\)$/);
      const label = urlMatch?.[1] ?? 'permanent cLEANsheet scorecard';
      const href = urlMatch?.[2] ?? scorecardHref;
      out += `<a href="${safeHref(href)}" style="color:#1d4ed8;text-decoration:underline;">${escapeHtml(label)}</a>`;
    } else if (token.startsWith('Good Examples to Follow showcase (')) {
      const urlMatch = token.match(/(https?:\/\/[^\s)]+)\)$/);
      const showcaseHref = urlMatch?.[1] ?? `${TOOL_META.pagesUrl}?view=examples`;
      const hasNote = token.includes('which we add all Verified Gold repos to');
      const noteSuffix = hasNote ? ' (which we add all Verified Gold repos to)' : '';
      out += `<a href="${safeHref(showcaseHref)}" style="color:#1d4ed8;text-decoration:underline;">Good Examples to Follow</a> showcase${noteSuffix}`;
    } else if (token.startsWith('Proof Rosetta (')) {
      const urlMatch = token.match(/(https?:\/\/[^\s)]+)\)$/);
      const repoHref = urlMatch?.[1] ?? TOOL_META.proofRosettaRepoUrl;
      out += `<a href="${safeHref(repoHref)}" style="color:#1d4ed8;text-decoration:underline;">Proof Rosetta</a>`;
    } else if (token.startsWith('(live example:')) {
      const urlMatch = token.match(/(https?:\/\/[^\s)]+)\)$/);
      const demoHref = urlMatch?.[1] ?? TOOL_META.proofRosettaDemoUrl;
      out += `(<a href="${safeHref(demoHref)}" style="color:#1d4ed8;text-decoration:underline;">live example</a>)`;
    } else if (token.startsWith('(citation instructions:')) {
      const urlMatch = token.match(/(https?:\/\/[^\s)]+)\)$/);
      const citationHref = urlMatch?.[1] ?? TOOL_META.citeUrl;
      out += `(<a href="${safeHref(citationHref)}" style="color:#1d4ed8;text-decoration:underline;">citation instructions</a>)`;
    } else if (token === 'A question for you (read the rest for context):') {
      out += `<strong>${escapeHtml(token)}</strong>`;
    } else if (token.startsWith('**') && token.endsWith('**')) {
      const inner = token.slice(2, -2);
      out += `<strong>${escapeHtml(inner)}</strong>`;
    } else if (token.startsWith('`') && token.endsWith('`')) {
      const inner = token.slice(1, -1);
      out += `<code style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;background:#f1f5f9;padding:1px 4px;border-radius:3px;">${escapeHtml(inner)}</code>`;
    } else if (/^https?:\/\//i.test(token)) {
      const cleanUrl = token.replace(/[.,;!?]+$/, '');
      const trailingPunct = token.slice(cleanUrl.length);
      if (cleanUrl === 'https://anrgusc.github.io/cLEANsheet/' || cleanUrl === 'https://anrgusc.github.io/cLEANsheet') {
        out += `<a href="${safeHref(cleanUrl)}" style="color:#1d4ed8;text-decoration:underline;">anrgusc.github.io/cLEANsheet</a>${escapeHtml(trailingPunct)}`;
      } else if (
        cleanUrl === scorecardHref ||
        cleanUrl.includes('/s/') ||
        cleanUrl.includes('anrgusc.github.io/cLEANsheet/?')
      ) {
        out += `<a href="${safeHref(cleanUrl)}" style="color:#1d4ed8;text-decoration:underline;">your permanent cLEANsheet scorecard</a>${escapeHtml(trailingPunct)}`;
      } else {
        out += `<a href="${safeHref(cleanUrl)}" style="color:#1d4ed8;text-decoration:underline;">${escapeHtml(cleanUrl)}</a>${escapeHtml(trailingPunct)}`;
      }
    } else if (token === 'cLEANsheet') {
      // Link standalone repo mention of cLEANsheet (not badge phrases like "cLEANsheet Verified Gold" / "cLEANsheet Static Silver")
      const after = text.slice(start + token.length);
      const isBadgePhrase = /^\s+(Verified|Static)\b/.test(after);
      if (!state.linkedCleansheetRepo && !isBadgePhrase) {
        state.linkedCleansheetRepo = true;
        out += `<a href="${safeHref(TOOL_META.repoUrl)}" style="color:#1d4ed8;text-decoration:underline;">cLEANsheet</a>`;
      } else {
        out += escapeHtml(token);
      }
    } else {
      out += escapeHtml(token);
    }

    lastIdx = start + token.length;
  }

  if (lastIdx < text.length) {
    out += escapeHtml(text.slice(lastIdx));
  }
  return out;
}

function isStandaloneScorecardUrlLine(line: string, entry: FeedEntryRow, shortUrl: string): boolean {
  const trimmed = line.trim();
  if (!/^https?:\/\/\S+$/i.test(trimmed)) return false;
  return (
    trimmed === entry.permalink_url ||
    trimmed === shortUrl ||
    trimmed.includes('anrgusc.github.io/cLEANsheet/?') ||
    /\/s\/[A-Za-z0-9_-]{4,64}$/.test(trimmed)
  );
}

/**
 * Renders a plain-text outreach draft body into clean, XSS-safe rich HTML
 * (paragraphs, real <ul> bullets, linked `cLEANsheet` -> GitHub repo, and scorecard
 * URLs anchored behind human-readable link text) so copying directly from Gmail or
 * Apple Mail preserves formatting and hyperlinks without intermediate docs (T7).
 */
export function renderRichOutreachDraftHtml(
  draftBody: string,
  entry: FeedEntryRow,
  shortLinkBaseUrl?: string,
): string {
  const shortUrl = buildShortScorecardUrl(entry, shortLinkBaseUrl);
  const state = { linkedCleansheetRepo: false };
  const blocks = draftBody.trim().split(/\n\s*\n/);
  const htmlBlocks: string[] = [];

  for (const block of blocks) {
    const rawLines = block.split('\n').map((l) => l.trimEnd());
    if (rawLines.length === 0) continue;

    // Partition consecutive lines into text lines vs. "- " bullet groups
    let i = 0;
    while (i < rawLines.length) {
      const line = rawLines[i]!;

      // Bullet list group
      if (/^-\s+/.test(line.trimStart())) {
        const listItems: string[] = [];
        while (i < rawLines.length && /^-\s+/.test(rawLines[i]!.trimStart())) {
          const itemText = rawLines[i]!.trimStart().replace(/^-\s+/, '');
          listItems.push(
            `<li style="margin:2px 0;">${formatDraftInlineHtml(itemText, state, shortUrl)}</li>`,
          );
          i += 1;
        }
        htmlBlocks.push(
          `<ul style="margin:6px 0 10px 20px;padding:0;line-height:1.5;">${listItems.join('')}</ul>`,
        );
        continue;
      }

      // Check for lead-in line followed immediately by a standalone scorecard URL line
      const nextLine = rawLines[i + 1];
      if (nextLine && isStandaloneScorecardUrlLine(nextLine, entry, shortUrl)) {
        const targetHref = nextLine.trim();
        const trimmedLine = line.trim();
        const attestedLeadRe =
          /here is your permanent (?:cryptographically attested|Sigstore-backed) scorecard link:\s*$/i;
        const standardLeadRe = /here is your permanent scorecard link:\s*$/i;
        const reviewerLeadRe = /out of the box for reviewers:\s*$/i;

        let mergedHtml: string;
        if (attestedLeadRe.test(trimmedLine)) {
          const prefix = trimmedLine.replace(attestedLeadRe, '');
          mergedHtml = `${formatDraftInlineHtml(prefix, state, targetHref)}here is <a href="${safeHref(targetHref)}" style="color:#1d4ed8;text-decoration:underline;">your permanent cryptographically attested cLEANsheet scorecard</a>.`;
        } else if (standardLeadRe.test(trimmedLine)) {
          const prefix = trimmedLine.replace(standardLeadRe, '');
          mergedHtml = `${formatDraftInlineHtml(prefix, state, targetHref)}here is <a href="${safeHref(targetHref)}" style="color:#1d4ed8;text-decoration:underline;">your permanent cLEANsheet scorecard</a>.`;
        } else if (reviewerLeadRe.test(trimmedLine)) {
          const prefix = trimmedLine.replace(reviewerLeadRe, '');
          mergedHtml = `${formatDraftInlineHtml(prefix, state, targetHref)}out of the box for reviewers - see <a href="${safeHref(targetHref)}" style="color:#1d4ed8;text-decoration:underline;">your permanent cLEANsheet scorecard</a>.`;
        } else {
          mergedHtml = `${formatDraftInlineHtml(trimmedLine, state, targetHref)} <a href="${safeHref(targetHref)}" style="color:#1d4ed8;text-decoration:underline;">your permanent cLEANsheet scorecard</a>`;
        }
        htmlBlocks.push(`<p style="margin:0 0 10px 0;">${mergedHtml}</p>`);
        i += 2;
        continue;
      }

      // Collect consecutive regular lines (e.g., signature block) into one <p> joined with <br/>
      const paraLines: string[] = [];
      while (
        i < rawLines.length &&
        !/^-\s+/.test(rawLines[i]!.trimStart()) &&
        !(rawLines[i + 1] && isStandaloneScorecardUrlLine(rawLines[i + 1]!, entry, shortUrl))
      ) {
        paraLines.push(formatDraftInlineHtml(rawLines[i]!, state, shortUrl));
        i += 1;
      }
      if (paraLines.length > 0) {
        htmlBlocks.push(`<p style="margin:0 0 10px 0;">${paraLines.join('<br/>')}</p>`);
      }
    }
  }

  return htmlBlocks.join('\n');
}

const EMAIL_SOURCE_LABELS: Record<string, string> = {
  arxiv_latex: 'arXiv LaTeX',
  arxiv_html: 'arXiv HTML5',
  arxiv_pdf: 'arXiv PDF',
  github_profile: 'GitHub profile',
  github_commit: 'GitHub commit',
};

function parseAutoOutreachRecipients(raw?: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];
  } catch {
    return [];
  }
}

export function renderOperatorDigestEmail(options: {
  run: MonitorRunRow;
  entries: readonly DigestEntryItem[];
  impactImprovements?: readonly DigestImpactImprovement[];
  now?: Date;
  shortLinkBaseUrl?: string;
}): RenderedDigest {
  const { run, entries } = options;
  const impactImprovements = options.impactImprovements ?? [];
  const dateLabel = (options.now ?? new Date()).toISOString().slice(0, 10);
  const verifiedCount = entries.filter((x) => x.entry.dynamic_status === 'verified_gold').length;
  const autoSentCount = entries.filter((x) => x.triage?.auto_outreach_status === 'sent').length;
  const retroactiveCount = entries.filter((x) => x.entry.is_retroactive_addition === 1).length;

  const autoSentSubjectSuffix =
    autoSentCount > 0 ? ` · ${autoSentCount} Auto-Emailed` : '';
  const impactSubjectSuffix =
    impactImprovements.length > 0
      ? ` · ${impactImprovements.length} Author Improvement${impactImprovements.length === 1 ? '' : 's'}`
      : '';
  const subject =
    entries.length === 0
      ? `[cLEANsheet Monitor] ${dateLabel} Heartbeat - 0 new Lean 4 repos (${run.records_scanned} arXiv papers scanned)${impactSubjectSuffix}`
      : `[cLEANsheet Monitor] ${dateLabel} - ${entries.length} Lean 4 repo${entries.length === 1 ? '' : 's'} (${verifiedCount} Verified Gold)${autoSentSubjectSuffix}${impactSubjectSuffix}`;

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
    `Scanned: ${run.records_scanned} papers | Candidates: ${run.candidates_screened} | Audited: ${entries.length} | Verified Gold: ${verifiedCount} | Auto-Emailed Gold: ${autoSentCount} | Retroactive v2+: ${retroactiveCount}`,
    '',
  ];

  if (impactImprovements.length > 0) {
    textLines.push(`=== Author Improvements Detected (${impactImprovements.length}) ===`);
    for (const imp of impactImprovements) {
      const c = imp.check;
      const repoLabel = `${c.repo_owner}/${c.repo_name}${c.subdir ? `/${c.subdir}` : ''}`;
      const arxivPart = imp.arxivId ? ` [arXiv:${imp.arxivId}]` : '';
      textLines.push(
        `- ${repoLabel}${arxivPart}: ${c.baseline_commit_sha.slice(0, 7)} -> ${c.latest_commit_sha.slice(0, 7)} | ${c.improvement_summary ?? `${c.baseline_static_tier} -> ${c.latest_static_tier}`}`,
      );
      if (imp.permalinkUrl) {
        textLines.push(`  Latest Scorecard: ${imp.permalinkUrl}`);
      }
    }
    textLines.push('');
  }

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
        const autoStatus = triage?.auto_outreach_status;
        if (autoStatus === 'sent') {
          const recips = parseAutoOutreachRecipients(triage?.auto_outreach_recipients);
          const srcLabel = triage?.auto_outreach_email_source
            ? (EMAIL_SOURCE_LABELS[triage.auto_outreach_email_source] ?? triage.auto_outreach_email_source)
            : 'unknown source';
          textLines.push(
            `  Auto-Outreach Status: SENT to ${recips.join(', ') || 'author'} (source: ${srcLabel}; BCC operators; at ${triage?.auto_outreach_sent_at ?? 'n/a'}) - no manual send needed.`,
          );
        } else if (
          autoStatus &&
          autoStatus !== 'skipped_ineligible' &&
          autoStatus !== 'skipped_disabled'
        ) {
          textLines.push(
            `  Auto-Outreach Status: HELD FOR MANUAL REVIEW (${autoStatus}: ${triage?.auto_outreach_error ?? 'manual lookup required'})`,
          );
        }
        if (triage?.draft_outreach_kind && triage.draft_email_body) {
          const isPilotBronze = triage.draft_outreach_kind === 'pilot_bronze_feedback';
          const draftHeader =
            autoStatus === 'record_error' || autoStatus === 'unconfirmed' || autoStatus === 'skipped_already_contacted'
              ? 'Delivery requires reconciliation. Do not resend.'
              : autoStatus === 'sent'
              ? `Auto-Sent Author Email Copy (${triage.draft_outreach_kind} - already sent)`
              : isPilotBronze
                ? 'Optional Pilot Draft (Bronze - review before sending)'
                : `Draft Outreach (${triage.draft_outreach_kind})`;
          textLines.push(`  ${draftHeader}:`);
          textLines.push(`    Subject: ${triage.draft_email_subject ?? ''}`);
          textLines.push(
            stripOutreachMarkdown(triage.draft_email_body)
              .split('\n')
              .map((l) => `    ${l}`)
              .join('\n'),
          );
        } else {
          textLines.push(`  Draft Status: ${explainNoDraftReason(entry, triage, snapshot)}`);
        }
        textLines.push('');
      }
    }
  }
  textLines.push(`Legend - ${REPO_MATCH_FOOTER_LEGEND}`);
  textLines.push(OUTREACH_DRAFT_POLICY_NOTE);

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
          const isPilotBronze = triage?.draft_outreach_kind === 'pilot_bronze_feedback';
          const autoStatus = triage?.auto_outreach_status;
          const autoRecipients = parseAutoOutreachRecipients(triage?.auto_outreach_recipients);
          const autoSourceLabel = triage?.auto_outreach_email_source
            ? (EMAIL_SOURCE_LABELS[triage.auto_outreach_email_source] ?? triage.auto_outreach_email_source)
            : 'unknown source';
          const hold = autoStatus === 'record_error' || autoStatus === 'unconfirmed' || autoStatus === 'skipped_already_contacted';
          const autoOutreachBannerHtml = hold
            ? `<p><strong>Do not resend.</strong> ${escapeHtml(triage?.auto_outreach_error ?? 'Reconcile delivery with the provider.')}</p>`
            : autoStatus === 'sent'
              ? `<div style="margin-top:10px;padding:10px 12px;background:#ecfdf5;border:1px solid #6ee7b7;border-radius:6px;font-size:12px;color:#065f46;">
                  <strong>Auto-Sent Verified Gold Email</strong> - sent to <code>${escapeHtml(autoRecipients.join(', ') || 'author')}</code>
                  (source: ${escapeHtml(autoSourceLabel)}; operators BCC'd; ${escapeHtml(triage?.auto_outreach_sent_at ?? '')}). No manual action needed.
                </div>`
              : autoStatus && autoStatus !== 'skipped_ineligible' && autoStatus !== 'skipped_disabled'
                ? `<div style="margin-top:10px;padding:10px 12px;background:#fff7ed;border:1px solid #fdba74;border-radius:6px;font-size:12px;color:#9a3412;">
                    <strong>Manual Send Needed (${escapeHtml(autoStatus)}):</strong> ${escapeHtml(triage?.auto_outreach_error ?? 'Could not auto-send; please look up author email and send draft below.')}
                  </div>`
                : '';
          const draftHeaderHtml = hold
            ? 'For reconciliation only'
            : autoStatus === 'sent'
              ? `<span style="display:inline-block;background:#d1fae5;color:#065f46;border:1px solid #6ee7b7;padding:2px 7px;border-radius:4px;font-size:11px;font-weight:700;margin-right:6px;">Already Auto-Sent</span><span style="font-weight:400;color:#64748b;">copy of message delivered to author</span>`
              : isPilotBronze
                ? `<span style="display:inline-block;background:#fef3c7;color:#92400e;border:1px solid #fcd34d;padding:2px 7px;border-radius:4px;font-size:11px;font-weight:700;margin-right:6px;">Optional Pilot Draft (Bronze - review before sending)</span><span style="font-weight:400;color:#64748b;">select &amp; copy box below directly into Gmail / Apple Mail</span>`
                : `Draft Author Email (${escapeHtml(triage?.draft_outreach_kind ?? 'draft')}) - <span style="font-weight:400;color:#64748b;">select &amp; copy box below directly into Gmail / Apple Mail</span>`;
          const draftContainerStyle =
            autoStatus === 'sent'
              ? 'margin-top:10px;padding:10px 12px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:6px;'
              : isPilotBronze
                ? 'margin-top:10px;padding:10px 12px;background:#fffbeb;border:1px solid #fcd34d;border-radius:6px;'
                : 'margin-top:10px;padding:10px 12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;';
          const draftBlock =
            triage?.draft_email_body
              ? `<div style="${draftContainerStyle}">
                  <div style="font-size:12px;font-weight:600;color:#334155;">${draftHeaderHtml}</div>
                  <div style="font-size:12px;color:#334155;margin-top:3px;"><strong>Subject:</strong> ${escapeHtml(triage.draft_email_subject ?? '')}</div>
                  <div class="outreach-copy-card" style="margin-top:8px;padding:12px 14px;background:#ffffff;border:1px solid #cbd5e1;border-radius:6px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:13px;line-height:1.55;color:#1e293b;">
                    ${renderRichOutreachDraftHtml(triage.draft_email_body, entry, options.shortLinkBaseUrl)}
                  </div>
                </div>`
              : `<div style="margin-top:8px;font-size:12px;color:#64748b;">${escapeHtml(explainNoDraftReason(entry, triage, snapshot))}</div>`;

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
            ${autoOutreachBannerHtml}
            ${draftBlock}
          </div>`;
        })
        .join('\n');

      sectionsHtml.push(
        `<h2 style="font-size:16px;color:#0f172a;border-bottom:2px solid #ffcc00;padding-bottom:4px;margin-top:20px;">${escapeHtml(ROLE_GROUP_LABELS[role])} (${items.length})</h2>\n${cardsHtml}`,
      );
    }
  }

  const impactSummaryHtml =
    impactImprovements.length > 0
      ? `<div style="margin:14px 0 18px 0;padding:12px 14px;background:#ecfdf5;border:1px solid #6ee7b7;border-radius:8px;">
          <div style="font-size:14px;font-weight:700;color:#065f46;margin-bottom:6px;">Author Improvements Detected (${impactImprovements.length})</div>
          <ul style="margin:0 0 0 18px;padding:0;font-size:13px;color:#064e3b;line-height:1.5;">
            ${impactImprovements
              .map((imp) => {
                const c = imp.check;
                const repoLabel = `${c.repo_owner}/${c.repo_name}${c.subdir ? `/${c.subdir}` : ''}`;
                const arxivPart = imp.arxivId ? ` (arXiv:${escapeHtml(imp.arxivId)})` : '';
                const summary = c.improvement_summary ?? `${c.baseline_static_tier} → ${c.latest_static_tier}`;
                const linkPart = imp.permalinkUrl
                  ? ` - <a href="${safeHref(imp.permalinkUrl)}" style="color:#047857;font-weight:600;">Scorecard →</a>`
                  : '';
                return `<li style="margin:3px 0;"><strong>${escapeHtml(repoLabel)}</strong>${arxivPart}: <code>${escapeHtml(c.baseline_commit_sha.slice(0, 7))}</code> → <code>${escapeHtml(c.latest_commit_sha.slice(0, 7))}</code> · <strong>${escapeHtml(summary)}</strong>${linkPart}</li>`;
              })
              .join('')}
          </ul>
        </div>`
      : '';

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
      Verified Gold: <strong>${verifiedCount}</strong>${autoSentCount > 0 ? ` · Auto-Emailed Gold: <strong>${autoSentCount}</strong>` : ''}
    </div>
    ${impactSummaryHtml}
    ${sectionsHtml.join('\n')}
    <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0 12px 0;" />
    <div style="font-size:11px;color:#64748b;margin-bottom:6px;">
      ${escapeHtml(REPO_MATCH_FOOTER_LEGEND)}
    </div>
    <div style="font-size:11px;color:#64748b;margin-bottom:6px;">
      ${escapeHtml(OUTREACH_DRAFT_POLICY_NOTE)}
    </div>
    <div style="font-size:12px;color:#64748b;">
      Operator digest from <code>cleansheet-monitor</code> (${autoSentCount > 0 ? `${autoSentCount} Verified Gold author email${autoSentCount === 1 ? '' : 's'} auto-sent in this run; all non-Gold &amp; unmatched entries remain manual` : 'Verified Gold auto-outreach enabled for high-confidence matches; 0 automated author emails sent in this run'}). Run ID: <code>${escapeHtml(run.run_id)}</code>.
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
    impactImprovements?: readonly DigestImpactImprovement[];
    now?: Date;
    forceSend?: boolean;
    dryRun?: boolean;
  },
): Promise<SendDigestOutcome> {
  const rendered = renderOperatorDigestEmail({
    run: options.run,
    entries: options.entries,
    impactImprovements: options.impactImprovements,
    now: options.now,
    shortLinkBaseUrl: env.SHORT_LINK_BASE_URL,
  });

  if (
    !shouldSendDigest({
      entries: options.entries,
      impactImprovements: options.impactImprovements,
      now: options.now,
      forceSend: options.forceSend,
    })
  ) {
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
