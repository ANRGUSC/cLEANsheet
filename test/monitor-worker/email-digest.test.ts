import { describe, expect, it } from 'vitest';
import {
  buildOutreachDraft,
  buildShortScorecardUrl,
  isProofRosettaRelevantRole,
  stripOutreachMarkdown,
} from '../../monitor-worker/src/email/drafts';
import {
  escapeHtml,
  explainNoDraftReason,
  FINDINGS_TLDR_DISCLAIMER,
  OUTREACH_DRAFT_POLICY_NOTE,
  renderOperatorDigestEmail,
  renderRichOutreachDraftHtml,
  REPO_MATCH_FOOTER_LEGEND,
  sendOperatorDigest,
  shouldSendDigest,
  type DigestEntryItem,
} from '../../monitor-worker/src/email/digest';
import type {
  FeedEntryRow,
  MonitorEmailPayload,
  MonitorRunRow,
} from '../../monitor-worker/src/types';

const SAMPLE_RUN: MonitorRunRow = {
  run_id: 'run-2026-12-01',
  started_at: '2026-12-01T03:00:00Z',
  finished_at: '2026-12-01T03:18:00Z',
  status: 'completed',
  oai_from_date: '2026-11-30',
  oai_until_date: '2026-12-01',
  records_scanned: 312,
  candidates_screened: 5,
  fulltext_fetches: 2,
  repos_audited: 2,
  builds_dispatched: 2,
  builds_reconciled: 2,
  digest_sent_at: null,
  error_summary: null,
};

function makeEntry(overrides: Partial<FeedEntryRow> = {}): FeedEntryRow {
  return {
    id: 'id-1',
    arxiv_id: '2612.01234',
    arxiv_version: 1,
    is_retroactive_addition: 0,
    submitted_at: '2026-11-30T18:00:00Z',
    updated_at: '2026-11-30T18:00:00Z',
    discovered_at: '2026-12-01T03:05:00Z',
    primary_category: 'math.OC',
    categories_json: JSON.stringify(['math.OC', 'eess.SY']),
    title: 'Verified Backpressure Bounds',
    authors_json: JSON.stringify(['Alice Smith', 'Bob Jones']),
    repo_owner: 'example-lab',
    repo_name: 'backpressure-lean',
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
    permalink_url: 'https://anrgusc.github.io/cLEANsheet/?repo=example-lab%2Fbackpressure-lean',
    snapshot_r2_key: 'snapshots/2612.01234/v1/aaaaaaaaaaaa-12345678.v1.json',
    role_4way: 'eng_algorithmic_proof',
    role_confidence: 0.95,
    role_model: 'gemini-2.5-flash',
    visibility: 'public',
    ...overrides,
  };
}

describe('P1-M5: outreach drafts & daily operator digest email', () => {
  it('generates concise 2-bullet outreach drafts across all 4 tiers with dynamic minor-improvement notes and zero em-dashes', () => {
    const goldDraft = buildOutreachDraft(
      makeEntry({
        dynamic_status: 'verified_gold',
        checked_theorems: 88,
        static_summary_json: JSON.stringify({
          topFindings: [
            { categoryId: 3, severity: 'warn', title: 'No GitHub Actions CI detected.' },
          ],
        }),
      }),
    );
    expect(goldDraft.kind).toBe('celebrate_verified_gold');
    expect(goldDraft.body).toContain('Dear Alice and co-authors,');
    expect(goldDraft.body).toContain('Congratulations on your new preprint');
    expect(goldDraft.body).toContain('leading-edge Lean work you are doing in our domains');
    expect(goldDraft.body).toContain('**cLEANsheet Verified Gold** (88 audited theorems, standard Lean axioms only)');
    expect(goldDraft.body).toContain('**Scorecard & Minor Suggestion:**');
    expect(goldDraft.body).toContain('one minor suggested improvement');
    expect(goldDraft.body).toContain('permanent cryptographically attested scorecard');
    expect(goldDraft.body).not.toContain('Sigstore-backed');
    expect(goldDraft.body).toContain('1-click AI fix prompt');
    expect(goldDraft.body).toContain('**"Re-run on Latest Commit"**');
    expect(goldDraft.body).toContain('**Showcase:**');
    expect(goldDraft.body).toContain('Good Examples to Follow showcase (https://anrgusc.github.io/cLEANsheet/?view=examples)');
    expect(goldDraft.body).toContain('**Companion Tool (Proof Rosetta):**');
    expect(goldDraft.body).toContain('Proof Rosetta (https://github.com/ANRGUSC/proof-rosetta)');
    expect(goldDraft.body).toContain('(live example: https://anrgusc.github.io/markov-block-hierarchy-proof-atlas/)');
    expect(goldDraft.body).toContain('**A quick question for you:**');
    expect(goldDraft.body).toContain('did you use any agentic tools');
    expect(goldDraft.body).not.toContain('read the rest for context');
    // Greeting + Congrats + Run/Verdict + bullet block + Question + Closing + Signature = 7 blocks
    const goldBlocks = goldDraft.body!.trim().split(/\n\s*\n/);
    expect(goldBlocks).toHaveLength(7);
    expect(goldBlocks[3]).toContain('https://anrgusc.github.io/cLEANsheet/');
    expect(goldBlocks[3]).toContain('https://github.com/ANRGUSC/proof-rosetta');
    expect(goldBlocks[4]).toContain('**A quick question for you:**');
    expect(goldBlocks[5]).toContain('make any updates based on it');
    expect(goldBlocks[5]).toContain('Feel free to share cLEANsheet with colleagues');
    expect(goldBlocks[5]).toContain('https://anrgusc.github.io/cLEANsheet/?cite=1');
    expect(goldDraft.body).not.toContain('\n- Category ');

    // Plain-text stripping removes raw markdown bold/code markers cleanly
    const plainGold = stripOutreachMarkdown(goldDraft.body!);
    expect(plainGold).not.toContain('**');
    expect(plainGold).not.toContain('`');
    expect(plainGold).toContain('cLEANsheet Verified Gold (88 audited theorems, standard Lean axioms only)');
    expect(plainGold).toContain('Scorecard & Minor Suggestion:');
    expect(plainGold).toContain('Companion Tool (Proof Rosetta):');
    expect(plainGold).toContain('https://github.com/ANRGUSC/proof-rosetta');
    expect(plainGold).toContain('https://anrgusc.github.io/markov-block-hierarchy-proof-atlas/');

    // Multi-warning Gold draft says "Scorecard & Minor Suggestions" and "a few minor suggested improvements"
    const multiWarnGoldDraft = buildOutreachDraft(
      makeEntry({
        dynamic_status: 'verified_gold',
        checked_theorems: 88,
        static_summary_json: JSON.stringify({
          topFindings: [
            { categoryId: 3, severity: 'warn', title: 'No CI.' },
            { categoryId: 6, severity: 'warn', title: 'No LICENSE.' },
          ],
        }),
      }),
    );
    expect(multiWarnGoldDraft.body).toContain('**Scorecard & Minor Suggestions:**');
    expect(multiWarnGoldDraft.body).toContain('a few minor suggested improvements');

    // T7: Hex SHA-256 entry IDs produce compact /s/<10-char> short URLs and 0-warning repos use plain "Scorecard:"
    const hexId = 'cb2e0a1efc5a3b7003aaf1812cb22e2b0d853dbe314d7797fa8c954e253a23cb';
    const shortUrl = buildShortScorecardUrl(makeEntry({ id: hexId }));
    expect(shortUrl).toBe('https://cleansheet-monitor.northernlightssoftware.workers.dev/s/cb2e0a1efc');
    const hexGoldDraft = buildOutreachDraft(
      makeEntry({ id: hexId, dynamic_status: 'verified_gold', checked_theorems: 88 }),
    );
    expect(hexGoldDraft.body).toContain(shortUrl);
    expect(hexGoldDraft.body).toContain('- **Scorecard:**');
    expect(hexGoldDraft.body).not.toContain('minor suggested improvement');

    // T1: Silver repo passing clean-room build NEVER claims Verified Gold and uses the same 2-bullet structure
    const silverDraft = buildOutreachDraft(
      makeEntry({
        authors_json: JSON.stringify(['Elliot Hariri']),
        static_tier: 'Silver',
        dynamic_status: 'build_passed_static_silver',
        checked_theorems: 93,
        static_summary_json: JSON.stringify({
          topFindings: [
            { categoryId: 2, severity: 'warn', title: 'Compile-time `#eval` / `run_cmd` command in proof module.' },
            { categoryId: 3, severity: 'warn', title: 'No GitHub Actions / GitLab CI workflow running `lake build` detected.' },
          ],
        }),
      }),
    );
    expect(silverDraft.kind).toBe('celebrate_build_passed_silver');
    expect(silverDraft.body).toContain('Dear Elliot,');
    expect(silverDraft.body).toContain('leading-edge Lean work you are doing in our domains');
    expect(silverDraft.body).toContain('**cLEANsheet Static Silver**');
    expect(silverDraft.body).not.toContain('earned **cLEANsheet Verified Gold**');
    expect(silverDraft.body).not.toContain('to hit Gold');
    expect(silverDraft.body).not.toContain('- Category 2:');
    expect(silverDraft.body).toContain('1-click AI fix prompt');
    expect(silverDraft.body).toContain('**Scorecard & Minor Suggestions:**');
    expect(silverDraft.body).toContain('a few minor suggested improvements');
    expect(silverDraft.body).toContain('**Showcase:**');
    expect(silverDraft.body).toContain('Good Examples to Follow showcase (https://anrgusc.github.io/cLEANsheet/?view=examples)');
    expect(silverDraft.body).toContain('**Companion Tool (Proof Rosetta):**');
    expect(silverDraft.body).toContain('Proof Rosetta (https://github.com/ANRGUSC/proof-rosetta)');
    expect(silverDraft.body).toContain('**A quick question for you:**');
    expect(silverDraft.body).toContain('Re-run on Latest Commit');
    const silverBlocks = silverDraft.body!.trim().split(/\n\s*\n/);
    expect(silverBlocks).toHaveLength(7);
    expect(silverBlocks[3]).toContain('https://anrgusc.github.io/cLEANsheet/');
    expect(silverBlocks[4]).toContain('**A quick question for you:**');
    expect(silverBlocks[5]).toContain('make any updates based on it');
    expect(silverBlocks[5]).toContain('https://anrgusc.github.io/cLEANsheet/?cite=1');

    // T2: 0-theorem run NEVER gets celebrate_verified_gold
    const zeroThmDraft = buildOutreachDraft(
      makeEntry({ static_tier: 'Gold', dynamic_status: 'verified_gold', checked_theorems: 0 }),
    );
    expect(zeroThmDraft.kind).toBe('review_manually');
    expect(zeroThmDraft.body).toBeNull();

    const tipDraft = buildOutreachDraft(
      makeEntry({ static_tier: 'Silver', dynamic_status: 'build_failed' }),
      {
        source: 'worker-verified-cache',
        schemaVersion: 'cleansheet-dynamic.v2',
        commitSha: 'a'.repeat(40),
        buildStatus: 'fail_no_default_target',
        buildPassed: false,
        axiomClean: true,
        checkedTheorems: 20,
        unexpectedAxioms: [],
      },
    );
    expect(tipDraft.kind).toBe('surgical_packaging_tip');
    expect(tipDraft.body).toContain('@[default_target]');
    expect(tipDraft.body).toContain('leading-edge Lean work you are doing in our domains');
    expect(tipDraft.body).toContain('**Companion Tool (Proof Rosetta):**');
    expect(tipDraft.body).toContain('Proof Rosetta (https://github.com/ANRGUSC/proof-rosetta)');
    expect(tipDraft.body).toContain('**A quick question for you:**');
    expect(tipDraft.body!.trim().split(/\n\s*\n/)).toHaveLength(7);
    expect(tipDraft.body!.trim().split(/\n\s*\n/)[3]).toContain('https://anrgusc.github.io/cLEANsheet/');
    expect(tipDraft.body!.trim().split(/\n\s*\n/)[4]).toContain('**A quick question for you:**');
    expect(tipDraft.body!.trim().split(/\n\s*\n/)[5]).toContain('https://anrgusc.github.io/cLEANsheet/?cite=1');

    // T15: Static Bronze generates optional humble learning-oriented pilot draft (never pitches Proof Rosetta)
    const bronzeDraft = buildOutreachDraft(
      makeEntry({ id: hexId, static_tier: 'Bronze', dynamic_status: 'skipped_pregate' }),
    );
    expect(bronzeDraft.kind).toBe('pilot_bronze_feedback');
    expect(bronzeDraft.subject).toContain('Feedback check on Lean 4 audit');
    expect(bronzeDraft.body).toContain('**cLEANsheet Static Bronze**');
    expect(bronzeDraft.body).toContain('**Scorecard:**');
    expect(bronzeDraft.body).toContain('**Feedback Check:**');
    expect(bronzeDraft.body).not.toContain('Proof Rosetta');
    expect(bronzeDraft.body).not.toContain('proof-rosetta');
    expect(bronzeDraft.body).toContain('**A quick question for you:**');
    expect(bronzeDraft.body).toContain(shortUrl);
    expect(bronzeDraft.body).toContain('did we miss part of your proof structure');
    expect(bronzeDraft.body).toContain('**"Report false positive"**');
    expect(bronzeDraft.body).toContain('**"Re-run on Latest Commit"**');
    expect(bronzeDraft.body!.trim().split(/\n\s*\n/)).toHaveLength(7);
    expect(bronzeDraft.body!.trim().split(/\n\s*\n/)[3]).toContain(shortUrl);
    expect(bronzeDraft.body!.trim().split(/\n\s*\n/)[4]).toContain('**A quick question for you:**');
    expect(bronzeDraft.body!.trim().split(/\n\s*\n/)[5]).toContain('make any updates based on it');
    expect(bronzeDraft.body!.trim().split(/\n\s*\n/)[5]).toContain('Feel free to share cLEANsheet with colleagues');
    expect(bronzeDraft.body!.trim().split(/\n\s*\n/)[5]).toContain('https://anrgusc.github.io/cLEANsheet/?cite=1');

    // Proof Rosetta role gating: included for theorem papers (eng_algorithmic_proof, pure_math_or_tcs, unclassified),
    // excluded for operational_system_fv and meta_formalization_system
    expect(isProofRosettaRelevantRole('eng_algorithmic_proof')).toBe(true);
    expect(isProofRosettaRelevantRole('pure_math_or_tcs')).toBe(true);
    expect(isProofRosettaRelevantRole('unclassified')).toBe(true);
    expect(isProofRosettaRelevantRole('operational_system_fv')).toBe(false);
    expect(isProofRosettaRelevantRole('meta_formalization_system')).toBe(false);

    const opsGoldDraft = buildOutreachDraft(
      makeEntry({ dynamic_status: 'verified_gold', checked_theorems: 42, role_4way: 'operational_system_fv' }),
    );
    expect(opsGoldDraft.kind).toBe('celebrate_verified_gold');
    expect(opsGoldDraft.body).not.toContain('Proof Rosetta');
    expect(opsGoldDraft.body).not.toContain('proof-rosetta');

    const metaSilverDraft = buildOutreachDraft(
      makeEntry({
        static_tier: 'Silver',
        dynamic_status: 'build_passed_static_silver',
        checked_theorems: 30,
        role_4way: 'meta_formalization_system',
      }),
    );
    expect(metaSilverDraft.kind).toBe('celebrate_build_passed_silver');
    expect(metaSilverDraft.body).not.toContain('Proof Rosetta');

    const pureMathGoldDraft = buildOutreachDraft(
      makeEntry({ dynamic_status: 'verified_gold', checked_theorems: 15, role_4way: 'pure_math_or_tcs' }),
    );
    expect(pureMathGoldDraft.body).toContain('**Companion Tool (Proof Rosetta):**');

    // Never emit em-dashes in author outreach drafts
    for (const d of [
      goldDraft,
      multiWarnGoldDraft,
      hexGoldDraft,
      silverDraft,
      tipDraft,
      bronzeDraft,
      opsGoldDraft,
      metaSilverDraft,
      pureMathGoldDraft,
    ]) {
      expect(d.subject).not.toContain('—');
      expect(d.body).not.toContain('—');
    }
  });

  it('escapes untrusted paper titles and groups eng_algorithmic_proof before pure_math_or_tcs', () => {
    const eng = makeEntry({
      id: 'id-eng',
      title: 'Safe Control <script>alert("xss")</script> & Bounds',
      role_4way: 'eng_algorithmic_proof',
      is_retroactive_addition: 1,
      arxiv_version: 2,
    });
    const pureMath = makeEntry({
      id: 'id-math',
      arxiv_id: '2612.09999',
      title: 'Abstract Dynamical Systems',
      role_4way: 'pure_math_or_tcs',
      dynamic_status: 'static_only_over_cap',
    });

    const items: DigestEntryItem[] = [
      { entry: pureMath, triage: { draft_outreach_kind: 'review_manually', attribution_score: 0.7 } },
      {
        entry: eng,
        triage: { draft_outreach_kind: 'celebrate_verified_gold', attribution_score: 0.95 },
        contactHint: {
          profileUrl: 'https://github.com/example-lab',
          displayName: 'Example Lab',
          publicEmail: 'contact@example.edu',
          blog: 'https://example.edu',
          company: 'USC',
        },
      },
    ];

    const rendered = renderOperatorDigestEmail({
      run: SAMPLE_RUN,
      entries: items,
      now: new Date('2026-12-01T03:20:00Z'),
    });

    expect(rendered.html).not.toContain('<script>');
    expect(rendered.html).toContain(escapeHtml('Safe Control <script>alert("xss")</script> & Bounds'));
    expect(rendered.html).toContain('Retroactive v2+');
    expect(rendered.html).toContain('cLEANsheet Findings TL;DR');
    expect(rendered.html).toContain(escapeHtml(FINDINGS_TLDR_DISCLAIMER));
    expect(rendered.html).toContain('Public Contact Hint (Operator Only)');
    expect(rendered.html).toContain('contact@example.edu');
    expect(rendered.html).toContain('<strong>Repo Match:</strong> 0.95');
    expect(rendered.html).not.toContain('<strong>Attr:</strong>');
    expect(rendered.html).toContain(escapeHtml(REPO_MATCH_FOOTER_LEGEND));
    expect(rendered.text).toContain(FINDINGS_TLDR_DISCLAIMER);
    expect(rendered.text).toContain(REPO_MATCH_FOOTER_LEGEND);
    expect(rendered.text).toContain('Public GitHub email: contact@example.edu');
    expect(rendered.html.indexOf('Engineering Algorithmic Proofs')).toBeLessThan(
      rendered.html.indexOf('Pure Math / TCS'),
    );
  });

  it('clarifies mega-repo Worker file cap cards and surfaces debug_notes in Findings TL;DR (T4 & T5)', () => {
    const megaRepo = makeEntry({
      id: 'id-mega',
      arxiv_id: '2611.37789',
      repo_owner: 'AscendFoam',
      repo_name: 'hilbert16-power-lower-bound-lean',
      owned_loc: 0,
      owned_lean_files: 2023,
      static_tier: 'Incomplete',
      dynamic_status: 'skipped_pregate',
      checked_theorems: null,
    });
    const bronzeRepo = makeEntry({
      id: 'id-bronze',
      arxiv_id: '2611.39596',
      repo_owner: 'LeGenAI',
      repo_name: 'nmds-four-designs',
      static_tier: 'Bronze',
      dynamic_status: 'skipped_pregate',
      checked_theorems: null,
    });
    const silverPassed = makeEntry({
      id: 'id-silver',
      arxiv_id: '2611.41829',
      repo_owner: 'severus-tux',
      repo_name: 'alpha_efx_lean',
      static_tier: 'Silver',
      dynamic_status: 'build_passed_static_silver',
      checked_theorems: 305,
    });

    const rendered = renderOperatorDigestEmail({
      run: SAMPLE_RUN,
      entries: [
        { entry: megaRepo, triage: { attribution_score: 1.0, debug_notes: 'Static scan is incomplete.' } },
        {
          entry: bronzeRepo,
          triage: {
            attribution_score: 0.7,
            debug_notes: 'Contains 6 live soundness bypass finding(s) (sorry/admit/native_decide/undisclosed axiom).',
          },
        },
        { entry: silverPassed, triage: { attribution_score: 0.45 } },
      ],
      now: new Date('2026-12-01T23:45:00Z'),
    });

    expect(rendered.html).toContain('2,023 .lean files &gt; 800-file Worker cap');
    expect(rendered.html).not.toContain('· 0 LoC ·');
    expect(rendered.html).toContain('Pre-gate note: Contains 6 live soundness bypass finding(s)');
    expect(rendered.html).toContain('Clean-Room Passed (Static Silver - review warnings · 305 thms)');
    expect(rendered.text).toContain('2,023 .lean files > 800-file Worker cap');
    expect(rendered.text).toContain('Pre-gate note: Contains 6 live soundness bypass finding(s)');
    // T8: Clear 1-line no-draft explanations instead of terse "Operator triage: review_manually"
    expect(rendered.html).not.toContain('Operator triage: <strong>review_manually</strong>');
    expect(rendered.html).toContain('No author draft generated - mega-repo exceeded the 800-file Worker scan cap');
    expect(rendered.html).toContain('No author draft generated - Static Bronze (Contains 6 live soundness bypass finding(s)');
    expect(rendered.html).toContain(escapeHtml(OUTREACH_DRAFT_POLICY_NOTE));
    expect(rendered.text).toContain(OUTREACH_DRAFT_POLICY_NOTE);
  });

  it('renders rich-HTML copyable outreach cards, Bronze pilot badges, and Author Improvements Detected summaries (T7, T8, T14, T15, T18)', () => {
    const hexEntry = makeEntry({
      id: 'cb2e0a1efc5a3b7003aaf1812cb22e2b0d853dbe314d7797fa8c954e253a23cb',
      title: 'Robust <img src=x onerror=alert(1)> Bounds',
      static_tier: 'Silver',
      dynamic_status: 'build_passed_static_silver',
      checked_theorems: 93,
      static_summary_json: JSON.stringify({
        topFindings: [
          { categoryId: 2, severity: 'warn', title: 'Compile-time `#eval` command in proof module.' },
        ],
      }),
    });
    const draft = buildOutreachDraft(hexEntry);
    expect(draft.body).not.toBeNull();

    const richHtml = renderRichOutreachDraftHtml(draft.body!, hexEntry);
    expect(richHtml).not.toContain('<pre');
    expect(richHtml).not.toContain('<img ');
    expect(richHtml).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(richHtml).toContain('href="https://github.com/ANRGUSC/cLEANsheet"');
    expect(richHtml).toContain(
      'href="https://cleansheet-monitor.northernlightssoftware.workers.dev/s/cb2e0a1efc"',
    );
    expect(richHtml).toContain('>your permanent cLEANsheet scorecard</a>');
    expect(richHtml).toContain('href="https://anrgusc.github.io/cLEANsheet/?view=examples"');
    expect(richHtml).toContain('>Good Examples to Follow</a>');
    expect(richHtml).toContain('href="https://github.com/ANRGUSC/proof-rosetta"');
    expect(richHtml).toContain('>Proof Rosetta</a>');
    expect(richHtml).toContain('href="https://anrgusc.github.io/markov-block-hierarchy-proof-atlas/"');
    expect(richHtml).toContain(
      '(<a href="https://anrgusc.github.io/markov-block-hierarchy-proof-atlas/" style="color:#1d4ed8;text-decoration:underline;">live example</a>)',
    );
    expect(richHtml).toContain('<strong>Companion Tool (Proof Rosetta):</strong>');
    expect(richHtml).toContain('href="https://anrgusc.github.io/cLEANsheet/?cite=1"');
    expect(richHtml).toContain('>citation instructions</a>');
    expect(richHtml).toContain('<ul ');
    expect(richHtml).toContain('<strong>Scorecard &amp; Minor Suggestion:</strong>');
    expect(richHtml).toContain('<strong>Showcase:</strong>');
    expect(richHtml).toContain('<strong>A quick question for you:</strong>');
    expect(richHtml).not.toContain('**');

    const bronzeEntry = makeEntry({
      id: '99887766554433221100aabbccddeeff99887766554433221100aabbccddeeff',
      arxiv_id: '2611.39596',
      repo_owner: 'LeGenAI',
      repo_name: 'nmds-four-designs',
      static_tier: 'Bronze',
      dynamic_status: 'skipped_pregate',
      checked_theorems: null,
    });
    const bronzeDraft = buildOutreachDraft(bronzeEntry);
    expect(bronzeDraft.kind).toBe('pilot_bronze_feedback');

    const rendered = renderOperatorDigestEmail({
      run: SAMPLE_RUN,
      entries: [
        {
          entry: hexEntry,
          triage: {
            draft_outreach_kind: draft.kind,
            draft_email_subject: draft.subject,
            draft_email_body: draft.body,
          },
        },
        {
          entry: bronzeEntry,
          triage: {
            draft_outreach_kind: bronzeDraft.kind,
            draft_email_subject: bronzeDraft.subject,
            draft_email_body: bronzeDraft.body,
          },
        },
        {
          entry: makeEntry({ id: 'id-timeout', dynamic_status: 'runner_failed' }),
          triage: { draft_outreach_kind: 'review_manually' },
        },
      ],
      impactImprovements: [
        {
          check: {
            entry_id: hexEntry.id,
            repo_owner: 'ehariri',
            repo_name: 'optimal-matrix-completion',
            subdir: '',
            baseline_commit_sha: 'a'.repeat(40),
            baseline_static_tier: 'Silver',
            baseline_dynamic_status: 'build_passed_static_silver',
            baseline_blocker_count: 0,
            baseline_warning_count: 3,
            latest_commit_sha: 'b'.repeat(40),
            latest_static_tier: 'Gold',
            latest_dynamic_status: 'verified_gold',
            latest_blocker_count: 0,
            latest_warning_count: 0,
            commits_changed: 1,
            improved: 1,
            improvement_summary: 'Static Silver → Verified Gold, -3 warnings',
            last_checked_at: '2026-12-04T03:10:00Z',
            first_improved_at: '2026-12-04T03:10:00Z',
          },
          arxivId: '2611.40571',
          permalinkUrl: 'https://anrgusc.github.io/cLEANsheet/?repo=ehariri%2Foptimal-matrix-completion',
        },
      ],
      now: new Date('2026-12-02T00:00:00Z'),
    });

    expect(rendered.html).toContain('class="outreach-copy-card"');
    expect(rendered.html).not.toContain('<pre ');
    expect(rendered.html).toContain('Optional Pilot Draft (Bronze - review before sending)');
    expect(rendered.text).toContain('Optional Pilot Draft (Bronze - review before sending)');
    expect(rendered.html).toContain('Author Improvements Detected (1)');
    expect(rendered.html).toContain('ehariri/optimal-matrix-completion');
    expect(rendered.html).toContain('Static Silver → Verified Gold, -3 warnings');
    expect(rendered.text).toContain('=== Author Improvements Detected (1) ===');
    expect(rendered.subject).toContain('1 Author Improvement');
    expect(rendered.html).toContain('No author draft generated - clean-room GitHub Actions runner failed or timed out');
    expect(rendered.subject).not.toContain('—');
    expect(rendered.text).not.toContain('—');
    expect(rendered.html).not.toContain('—');
    expect(OUTREACH_DRAFT_POLICY_NOTE).toContain('Pilot Drafts for Static Bronze');
    expect(
      explainNoDraftReason(makeEntry({ dynamic_status: 'axiom_failed', checked_theorems: 0 })),
    ).toContain('audited 0 theorems');
  });

  it('suppresses quiet Mon-Thu digests, sends Friday heartbeats, and delivers via scotthmoeller.com binding', async () => {
    // 2026-12-01 is Tuesday; 2026-12-04 is Friday
    expect(shouldSendDigest({ entries: [], now: new Date('2026-12-01T03:00:00Z') })).toBe(false);
    expect(shouldSendDigest({ entries: [], now: new Date('2026-12-04T03:00:00Z') })).toBe(true);

    const sentPayloads: MonitorEmailPayload[] = [];
    const outcome = await sendOperatorDigest(
      {
        DIGEST_FROM: 'cLEANsheet Monitor <cleansheet@scotthmoeller.com>',
        EMAIL: {
          async send(msg) {
            sentPayloads.push(msg);
          },
        },
      },
      {
        run: SAMPLE_RUN,
        entries: [{ entry: makeEntry() }],
        now: new Date('2026-12-01T03:20:00Z'),
      },
    );

    expect(outcome.sent).toBe(true);
    expect(sentPayloads).toHaveLength(1);
    expect(sentPayloads[0]?.from).toBe('cLEANsheet Monitor <cleansheet@scotthmoeller.com>');
    expect(sentPayloads[0]?.to).toEqual(['scott.h.moeller@gmail.com', 'bkrishna@usc.edu']);
  });
});
