import { describe, expect, it } from 'vitest';
import { buildOutreachDraft } from '../../monitor-worker/src/email/drafts';
import {
  escapeHtml,
  FINDINGS_TLDR_DISCLAIMER,
  renderOperatorDigestEmail,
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
  it('generates positive-first softened drafts, never claims Verified Gold on Silver or 0-thm repos, and calls out static warnings', () => {
    const goldDraft = buildOutreachDraft(makeEntry({ dynamic_status: 'verified_gold', checked_theorems: 88 }));
    expect(goldDraft.kind).toBe('celebrate_verified_gold');
    expect(goldDraft.body).toContain('Dear Alice and co-authors,');
    expect(goldDraft.body).toContain('leading edge of Lean theorem proving in our domains');
    expect(goldDraft.body).toContain('cLEANsheet Verified Gold');
    expect(goldDraft.body).toContain('88 audited theorems');

    // T1: Silver repo passing clean-room build NEVER claims Verified Gold and lists static warnings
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
    expect(silverDraft.body).toContain('leading edge of Lean theorem proving in our domains');
    expect(silverDraft.body).toContain('cLEANsheet Static Silver');
    expect(silverDraft.body).not.toContain('earned cLEANsheet Verified Gold');
    expect(silverDraft.body).toContain('Category 2: Compile-time `#eval`');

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
    expect(tipDraft.body).toContain('leading edge of Lean theorem proving in our domains');

    const bronzeDraft = buildOutreachDraft(makeEntry({ static_tier: 'Bronze', dynamic_status: 'skipped_pregate' }));
    expect(bronzeDraft.kind).toBe('review_manually');
    expect(bronzeDraft.body).toBeNull();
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
    expect(rendered.html).toContain('Clean-Room Passed (Static Silver — review warnings · 305 thms)');
    expect(rendered.text).toContain('2,023 .lean files > 800-file Worker cap');
    expect(rendered.text).toContain('Pre-gate note: Contains 6 live soundness bypass finding(s)');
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
    expect(sentPayloads[0]?.to).toEqual(['electronjoe@gmail.com', 'bkrishna@usc.edu']);
  });
});
