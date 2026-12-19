import { zlibSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import {
  discoverAuthorEmails,
  extractAuthorEmailsFromHtml,
  extractAuthorEmailsFromPdfBytes,
  extractAuthorEmailsFromTexFiles,
  isValidAuthorEmail,
} from '../../monitor-worker/src/email/author-contacts';
import {
  createSignedUnsubscribeToken,
  evaluateAndSendGoldAutoOutreach,
  verifySignedUnsubscribeToken,
} from '../../monitor-worker/src/email/outreach';
import { renderOperatorDigestEmail } from '../../monitor-worker/src/email/digest';
import { handleInboundEmail } from '../../monitor-worker/src/index';
import type {
  FeedEntryRow,
  InboundEmailMessage,
  MonitorEmailPayload,
  MonitorEnv,
  MonitorRunRow,
  OperatorTriageRow,
} from '../../monitor-worker/src/types';

function makeGoldEntry(overrides: Partial<FeedEntryRow> = {}): FeedEntryRow {
  return {
    id: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
    arxiv_id: '2612.90001',
    arxiv_version: 1,
    is_retroactive_addition: 0,
    submitted_at: '2026-12-10T18:00:00Z',
    updated_at: '2026-12-10T18:00:00Z',
    discovered_at: '2026-12-11T03:05:00Z',
    primary_category: 'eess.SY',
    categories_json: JSON.stringify(['eess.SY', 'math.OC']),
    title: 'Verified Lyapunov Stability Bounds in Lean 4',
    authors_json: JSON.stringify(['Alice Researcher', 'Bob Engineer']),
    repo_owner: 'alice-lab',
    repo_name: 'lyapunov-lean',
    commit_sha: 'a'.repeat(40),
    subdir: '',
    lean_toolchain: 'leanprover/lean4:v4.14.0',
    owned_loc: 4200,
    owned_lean_files: 12,
    paradigm: 'P1',
    static_tier: 'Gold',
    static_summary_json: '{}',
    dynamic_status: 'verified_gold',
    dynamic_verifier_version: '2.1.0',
    checked_theorems: 88,
    axiom_clean: 1,
    attestation_url: 'https://github.com/ANRGUSC/cLEANsheet/actions/runs/1234',
    permalink_url: 'https://anrgusc.github.io/cLEANsheet/?repo=alice-lab%2Flyapunov-lean',
    snapshot_r2_key: 'snapshots/2612.90001/v1/aaaaaaaaaaaa-12345678.v1.json',
    role_4way: 'eng_algorithmic_proof',
    role_confidence: 0.96,
    role_model: 'gemini-flash-latest',
    visibility: 'public',
    ...overrides,
  };
}

function makeGoldTriage(overrides: Partial<OperatorTriageRow> = {}): Partial<OperatorTriageRow> {
  return {
    entry_id: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
    first_digest_run_id: null,
    digest_emailed_at: null,
    attribution_score: 0.85,
    attribution_signals: '{}',
    draft_outreach_kind: 'celebrate_verified_gold',
    draft_email_subject: 'Clean-room Lean 4 verification for arXiv:2612.90001 (alice-lab/lyapunov-lean)',
    draft_email_body:
      'Dear Alice and co-authors,\n\nWe appreciate that you are on the leading edge of Lean theorem proving in our domains.\n\nBest regards,\nScott Moeller',
    operator_status: 'pending',
    debug_notes: null,
    ...overrides,
  };
}

describe('Author email extraction (arXiv LaTeX -> HTML5 -> PDF -> GitHub profile -> GitHub commits)', () => {
  it('filters out invalid, placeholder, bot, noreply, and template emails', () => {
    expect(isValidAuthorEmail('alice.researcher@usc.edu')).toBe(true);
    expect(isValidAuthorEmail('bob_eng+lean@cs.stanford.edu')).toBe(true);
    expect(isValidAuthorEmail('12345+alice@users.noreply.github.com')).toBe(false);
    expect(isValidAuthorEmail('noreply@example.com')).toBe(false);
    expect(isValidAuthorEmail('author@example.edu')).toBe(false);
    expect(isValidAuthorEmail('help@arxiv.org')).toBe(false);
    expect(isValidAuthorEmail('support@overleaf.com')).toBe(false);
    expect(isValidAuthorEmail('claude@anthropic.com')).toBe(false);
    expect(isValidAuthorEmail('figure@2x.png')).toBe(false);
    expect(isValidAuthorEmail('cleansheet@scotthmoeller.com')).toBe(false);
  });

  it('extracts emails from LaTeX sources including braced shorthand, ignoring comments and bibliography', () => {
    const tex = `
\\documentclass{article}
% Commented out template email: template.person@uni.edu
\\title{Verified Control}
\\author{Alice Researcher and Bob Engineer}
\\email{\\{alice.researcher, bob\\_eng\\}@usc.edu}
\\begin{document}
\\maketitle
\\begin{abstract}
We formalize control bounds in Lean 4.
\\end{abstract}
\\section{Introduction}
Main text here.
\\begin{thebibliography}{9}
\\bibitem{ref1} Cited Author (cited.author@mit.edu), 2020.
\\end{thebibliography}
\\end{document}
`;
    const emails = extractAuthorEmailsFromTexFiles({ 'main.tex': tex }, [
      'Alice Researcher',
      'Bob Engineer',
    ]);
    expect(emails).toEqual(['alice.researcher@usc.edu', 'bob_eng@usc.edu']);
  });

  it('extracts emails from arXiv HTML5 frontmatter and mailto links while ignoring bibliography', () => {
    const html = `<!doctype html><html><body>
      <article class="ltx_document">
        <div class="ltx_authors">
          <span>Alice Researcher (<a href="mailto:alice@caltech.edu">alice@caltech.edu</a>)</span>
          <span>Bob Engineer (bob&#64;caltech.edu)</span>
        </div>
        <section class="ltx_section"><h2>Introduction</h2><p>Body text</p></section>
        <section class="ltx_bibliography"><p>cited@other.edu</p></section>
      </article>
    </body></html>`;
    const emails = extractAuthorEmailsFromHtml(html, ['Alice Researcher', 'Bob Engineer']);
    expect(emails).toEqual(['alice@caltech.edu', 'bob@caltech.edu']);
  });

  it('extracts emails from PDF URI annotations and FlateDecode first-page streams', () => {
    // 1. Direct PDF /URI (mailto:...) annotation
    const pdfWithUri = new TextEncoder().encode(
      '%PDF-1.5\n1 0 obj\n<< /Type /Annot /A << /S /URI /URI (mailto:alice.pdf@mit.edu) >> >>\nendobj\n%%EOF',
    );
    expect(extractAuthorEmailsFromPdfBytes(pdfWithUri, ['Alice Researcher'])).toEqual([
      'alice.pdf@mit.edu',
    ]);

    // 2. FlateDecode compressed text stream on page 1
    const contentStream = 'BT /F1 12 Tf (Alice Researcher - alice.stream@berkeley.edu) Tj ET';
    const compressed = zlibSync(new TextEncoder().encode(contentStream));
    const prefix = new TextEncoder().encode(
      `%PDF-1.5\n2 0 obj\n<< /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
    );
    const suffix = new TextEncoder().encode('\nendstream\nendobj\n%%EOF');
    const combined = new Uint8Array(prefix.byteLength + compressed.byteLength + suffix.byteLength);
    combined.set(prefix, 0);
    combined.set(compressed, prefix.byteLength);
    combined.set(suffix, prefix.byteLength + compressed.byteLength);

    expect(extractAuthorEmailsFromPdfBytes(combined, ['Alice Researcher'])).toEqual([
      'alice.stream@berkeley.edu',
    ]);
  });

  it('follows strict priority order: arXiv LaTeX -> HTML5 -> PDF -> GitHub profile -> GitHub commits', async () => {
    const entry = makeGoldEntry();
    const env: MonitorEnv = {};

    // Case 1: LaTeX succeeds -> stops immediately without touching HTML/PDF/GitHub
    const texFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/e-print/')) {
        return new Response(
          '\\documentclass{article}\\author{Alice}\\email{alice@tex.edu}\\begin{document}\\maketitle\\end{document}',
          { status: 200 },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;
    const fromTex = await discoverAuthorEmails(entry, env, {
      contactHint: { profileUrl: 'https://github.com/alice-lab', displayName: 'Alice', publicEmail: 'alice@gh.edu', blog: null, company: null },
      fetchImpl: texFetch,
    });
    expect(fromTex.source).toBe('arxiv_latex');
    expect(fromTex.emails).toEqual(['alice@tex.edu']);

    // Case 2: All arXiv endpoints 404 -> falls back to GitHub profile email
    const notFoundFetch = vi.fn(async () => new Response('Not Found', { status: 404 })) as unknown as typeof fetch;
    const fromProfile = await discoverAuthorEmails(entry, env, {
      contactHint: { profileUrl: 'https://github.com/alice-lab', displayName: 'Alice', publicEmail: 'alice@gh-profile.edu', blog: null, company: null },
      fetchImpl: notFoundFetch,
    });
    expect(fromProfile.source).toBe('github_profile');
    expect(fromProfile.emails).toEqual(['alice@gh-profile.edu']);

    // Case 3: arXiv 404 + no GitHub profile email -> falls back to GitHub commit author email (ignoring noreply)
    const commitFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('api.github.com/repos/alice-lab/lyapunov-lean/commits')) {
        return new Response(
          JSON.stringify([
            { commit: { author: { name: 'Bot', email: '123+alice@users.noreply.github.com' } } },
            { commit: { author: { name: 'Alice Researcher', email: 'alice.commit@usc.edu' } } },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('Not Found', { status: 404 });
    }) as unknown as typeof fetch;
    const fromCommit = await discoverAuthorEmails(entry, env, {
      contactHint: { profileUrl: 'https://github.com/alice-lab', displayName: 'Alice', publicEmail: null, blog: null, company: null },
      fetchImpl: commitFetch,
    });
    expect(fromCommit.source).toBe('github_commit');
    expect(fromCommit.emails).toEqual(['alice.commit@usc.edu']);
  });
});

describe('Signed unsubscribe tokens, Gold auto-outreach guardrails, and inbound dual forwarding', () => {
  it('signs and verifies HMAC-SHA256 unsubscribe tokens and rejects tampered tokens', async () => {
    const secret = 'super-secret-signing-key';
    const token = await createSignedUnsubscribeToken(
      { e: ['Alice@USC.edu'], r: 'Alice-Lab/Lyapunov-Lean', t: 1765400000 },
      secret,
    );
    const verified = await verifySignedUnsubscribeToken(token, secret);
    expect(verified).toEqual({
      e: ['alice@usc.edu'],
      r: 'alice-lab/lyapunov-lean',
      t: 1765400000,
    });

    // Wrong secret fails
    expect(await verifySignedUnsubscribeToken(token, 'wrong-secret')).toBeNull();
    // Tampered token fails
    expect(await verifySignedUnsubscribeToken(`${token.slice(0, -2)}xx`, secret)).toBeNull();
  });

  it('enforces Gold-only, attribution >= 0.50, daily cap, no retroactive send, and BCC/List-Unsubscribe headers', async () => {
    const sentPayloads: MonitorEmailPayload[] = [];
    const baseEnv: MonitorEnv = {
      AUTO_OUTREACH_GOLD_ENABLED: 'true',
      AUTO_OUTREACH_MIN_ATTRIBUTION: '0.50',
      AUTO_OUTREACH_MAX_DAILY: '5',
      OUTREACH_FROM: 'Scott Moeller <cleansheet@scotthmoeller.com>',
      OUTREACH_REPLY_TO: 'cleansheet@scotthmoeller.com',
      OUTREACH_BCC: 'scott.h.moeller@gmail.com,bkrishna@usc.edu',
      SHORT_LINK_BASE_URL: 'https://cleansheet-monitor.northernlightssoftware.workers.dev',
      UNSUBSCRIBE_SECRET: 'test-secret',
      EMAIL: {
        async send(msg) {
          sentPayloads.push(msg);
          return { messageId: 'ok' };
        },
      },
    };

    const texFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/e-print/')) {
        return new Response(
          '\\documentclass{article}\\author{Alice}\\email{alice@usc.edu}\\begin{document}\\maketitle\\end{document}',
          { status: 200 },
        );
      }
      return new Response('Not Found', { status: 404 });
    }) as unknown as typeof fetch;

    // 1. Non-Gold entry is ineligible
    const silverOutcome = await evaluateAndSendGoldAutoOutreach(
      makeGoldEntry({ dynamic_status: 'build_passed_static_silver', static_tier: 'Silver' }),
      makeGoldTriage({ draft_outreach_kind: 'celebrate_build_passed_silver' }),
      baseEnv,
      { fetchImpl: texFetch },
    );
    expect(silverOutcome.sent).toBe(false);
    expect(silverOutcome.status).toBe('skipped_ineligible');

    // 2. Already-digested historical entry is never retroactively emailed
    const historicalOutcome = await evaluateAndSendGoldAutoOutreach(
      makeGoldEntry(),
      makeGoldTriage({ digest_emailed_at: '2026-12-08T03:18:44Z' }),
      baseEnv,
      { fetchImpl: texFetch },
    );
    expect(historicalOutcome.sent).toBe(false);
    expect(historicalOutcome.status).toBe('skipped_ineligible');

    // 3. Low attribution score (< 0.50) is held for manual review
    const lowAttrOutcome = await evaluateAndSendGoldAutoOutreach(
      makeGoldEntry(),
      makeGoldTriage({ attribution_score: 0.35 }),
      baseEnv,
      { fetchImpl: texFetch },
    );
    expect(lowAttrOutcome.sent).toBe(false);
    expect(lowAttrOutcome.status).toBe('skipped_low_attribution');

    // 4. Daily cap reached holds entry for manual review
    const cappedOutcome = await evaluateAndSendGoldAutoOutreach(
      makeGoldEntry(),
      makeGoldTriage({ attribution_score: 0.9 }),
      baseEnv,
      { fetchImpl: texFetch, sentSoFarInRun: 5 },
    );
    expect(cappedOutcome.sent).toBe(false);
    expect(cappedOutcome.status).toBe('skipped_daily_cap');

    // 5. Eligible high-confidence Verified Gold entry sends cleanly with BCC + List-Unsubscribe + no em-dashes
    baseEnv.MONITOR_DB = { prepare: () => ({
      bind() { return this; },
      async first() { return null; },
      async all() { return { results: [] }; },
      async run() { return { success: true, meta: { changes: 1 } }; },
    }) };
    const okOutcome = await evaluateAndSendGoldAutoOutreach(
      makeGoldEntry(),
      makeGoldTriage({ attribution_score: 0.9 }),
      baseEnv,
      { fetchImpl: texFetch },
    );
    expect(okOutcome.sent).toBe(true);
    expect(okOutcome.status).toBe('sent');
    expect(okOutcome.emailSource).toBe('arxiv_latex');
    expect(okOutcome.recipients).toEqual(['alice@usc.edu']);
    expect(sentPayloads).toHaveLength(1);
    const msg = sentPayloads[0]!;
    expect(msg.from).toBe('Scott Moeller <cleansheet@scotthmoeller.com>');
    expect(msg.to).toBe('alice@usc.edu');
    expect(msg.bcc).toEqual(['scott.h.moeller@gmail.com', 'bkrishna@usc.edu']);
    expect(msg.replyTo).toBe('cleansheet@scotthmoeller.com');
    expect(msg.headers?.['List-Unsubscribe']).toContain('/unsubscribe?token=');
    expect(msg.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(msg.text).toContain('/unsubscribe?token=');
    expect(msg.html).toContain('/unsubscribe?token=');
    expect(msg.text).not.toContain('—');
    expect(msg.html).not.toContain('—');
  });

  it('dual-forwards inbound replies and survives a single unverified destination failure', async () => {
    const forwardedTo: string[] = [];
    let rejected: string | null = null;
    const msg: InboundEmailMessage = {
      from: 'author@uni.edu',
      to: 'cleansheet@scotthmoeller.com',
      headers: new Headers(),
      async forward(rcptTo: string) {
        if (rcptTo === 'bkrishna@usc.edu') {
          throw new Error('destination address not verified');
        }
        forwardedTo.push(rcptTo);
      },
      setReject(reason: string) {
        rejected = reason;
      },
    };

    const result = await handleInboundEmail(msg, {
      INBOUND_FORWARD_TO: 'scott.h.moeller@gmail.com,bkrishna@usc.edu',
    });
    expect(result.forwarded).toEqual(['scott.h.moeller@gmail.com']);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]!.address).toBe('bkrishna@usc.edu');
    expect(rejected).toBeNull();
  });

  it('renders clear Auto-Sent and Manual-Send-Needed banners in the operator digest', () => {
    const run: MonitorRunRow = {
      run_id: 'run-2026-12-11',
      started_at: '2026-12-11T03:00:00Z',
      finished_at: '2026-12-11T03:15:00Z',
      status: 'completed',
      oai_from_date: '2026-12-10',
      oai_until_date: '2026-12-11',
      records_scanned: 120,
      candidates_screened: 2,
      fulltext_fetches: 0,
      repos_audited: 2,
      builds_dispatched: 2,
      builds_reconciled: 2,
      digest_sent_at: null,
      error_summary: null,
    };

    const rendered = renderOperatorDigestEmail({
      run,
      entries: [
        {
          entry: makeGoldEntry({ id: '1'.repeat(64), arxiv_id: '2612.90001' }),
          triage: {
            ...makeGoldTriage(),
            auto_outreach_status: 'sent',
            auto_outreach_sent_at: '2026-12-11T03:12:00Z',
            auto_outreach_recipients: JSON.stringify(['alice@usc.edu']),
            auto_outreach_email_source: 'arxiv_latex',
            operator_status: 'sent',
          },
        },
        {
          entry: makeGoldEntry({ id: '2'.repeat(64), arxiv_id: '2612.90002', repo_name: 'other-lean' }),
          triage: {
            ...makeGoldTriage(),
            auto_outreach_status: 'skipped_no_email',
            auto_outreach_error: 'No author email found in arXiv LaTeX/HTML/PDF, GitHub profile, or GitHub commits.',
          },
        },
      ],
    });

    expect(rendered.subject).toContain('1 Auto-Emailed');
    expect(rendered.html).toContain('Auto-Sent Verified Gold Email');
    expect(rendered.html).toContain('alice@usc.edu');
    expect(rendered.html).toContain('arXiv LaTeX');
    expect(rendered.html).toContain('Manual Send Needed (skipped_no_email)');
    expect(rendered.text).toContain('Auto-Outreach Status: SENT to alice@usc.edu');
    expect(rendered.text).toContain('Auto-Outreach Status: HELD FOR MANUAL REVIEW (skipped_no_email');
    expect(rendered.text).not.toContain('—');
    expect(rendered.html).not.toContain('—');
  });
});
