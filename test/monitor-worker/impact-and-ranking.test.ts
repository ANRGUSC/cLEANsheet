import { describe, expect, it } from 'vitest';
import {
  compareDigestCandidatePriority,
  computeImpactDelta,
  isMaterialImpactUpgrade,
  shouldNotifyImpactImprovement,
  type FeedEntryRow,
} from '../../monitor-worker/src/index';

const BASE_ENTRY: FeedEntryRow = {
  id: 'base',
  arxiv_id: '2612.03923',
  arxiv_version: 1,
  is_retroactive_addition: 0,
  submitted_at: '2026-12-03T18:00:00Z',
  updated_at: '2026-12-03T18:00:00Z',
  discovered_at: '2026-12-04T10:31:00Z',
  primary_category: 'cs.IT',
  categories_json: JSON.stringify(['cs.IT']),
  title: 'LeanInfoTheory: A Lean 4 Library for Information Theory',
  authors_json: JSON.stringify(['Serhat Emre Coban']),
  repo_owner: 'serhatemrecoban',
  repo_name: 'PerfectFunctionalRepresentationsLean',
  commit_sha: '1'.repeat(40),
  subdir: '',
  lean_toolchain: 'leanprover/lean4:v4.33.1',
  owned_loc: 34072,
  owned_lean_files: 58,
  paradigm: 'P1',
  static_tier: 'Incomplete',
  static_summary_json: JSON.stringify({ categories: [] }),
  dynamic_status: 'skipped_pregate',
  dynamic_verifier_version: null,
  checked_theorems: null,
  axiom_clean: null,
  attestation_url: null,
  permalink_url: 'https://anrgusc.github.io/cLEANsheet/',
  snapshot_r2_key: 'snapshots/a.json',
  role_4way: 'eng_algorithmic_proof',
  role_confidence: 0.9,
  role_model: 'gemini-flash-latest',
  visibility: 'public',
};

describe('monitor-worker pure helpers: impact deltas, material-upgrade gating & digest candidate ranking', () => {
  it('computeImpactDelta computes tier, dynamic, blocker, and warning deltas cleanly', () => {
    expect(
      computeImpactDelta(
        { staticTier: 'Bronze', dynamicStatus: 'skipped_pregate', blockers: 4, warnings: 3 },
        { staticTier: 'Silver', dynamicStatus: 'skipped_pregate', blockers: 0, warnings: 2 },
      ),
    ).toEqual({ improved: true, summary: 'Bronze → Silver, -4 blockers, -1 warning' });

    expect(
      computeImpactDelta(
        { staticTier: 'Silver', dynamicStatus: 'build_passed_static_silver', blockers: 0, warnings: 2 },
        { staticTier: 'Gold', dynamicStatus: 'verified_gold', blockers: 0, warnings: 0 },
      ),
    ).toEqual({ improved: true, summary: 'Static Silver → Verified Gold, -2 warnings' });

    expect(
      computeImpactDelta(
        { staticTier: 'Silver', dynamicStatus: 'skipped_pregate', blockers: 0, warnings: 2 },
        { staticTier: 'Silver', dynamicStatus: 'skipped_pregate', blockers: 0, warnings: 2 },
      ),
    ).toEqual({ improved: false, summary: null });
  });

  it('isMaterialImpactUpgrade & shouldNotifyImpactImprovement gate one-time Friday upgrade banners', () => {
    // Minor warning drop within same tier is NOT a material upgrade
    expect(
      isMaterialImpactUpgrade(
        { staticTier: 'Silver', dynamicStatus: 'skipped_pregate', blockers: 0, warnings: 3 },
        { staticTier: 'Silver', dynamicStatus: 'skipped_pregate', blockers: 0, warnings: 2 },
      ),
    ).toBe(false);

    // Static tier jump Silver -> Gold IS material
    expect(
      isMaterialImpactUpgrade(
        { staticTier: 'Silver', dynamicStatus: 'build_passed_static_silver', blockers: 0, warnings: 2 },
        { staticTier: 'Gold', dynamicStatus: 'skipped_pregate', blockers: 0, warnings: 0 },
      ),
    ).toBe(true);

    // Clearing all blockers IS material
    expect(
      isMaterialImpactUpgrade(
        { staticTier: 'Bronze', dynamicStatus: 'skipped_pregate', blockers: 2, warnings: 1 },
        { staticTier: 'Bronze', dynamicStatus: 'skipped_pregate', blockers: 0, warnings: 1 },
      ),
    ).toBe(true);

    // Watermark suppresses repeat notifications for the same commit/summary
    expect(
      shouldNotifyImpactImprovement(
        { last_notified_commit_sha: '2'.repeat(40), last_notified_summary: 'Silver → Gold, -2 warnings' },
        '2'.repeat(40),
        { improved: true, summary: 'Silver → Gold, -2 warnings' },
        true,
      ),
    ).toBe(false);
  });

  it('compareDigestCandidatePriority ranks Verified Gold ahead of Silver/over-cap and Incomplete', () => {
    const incompleteLater = {
      entry: {
        ...BASE_ENTRY,
        id: 'inc',
        discovered_at: '2026-12-04T10:32:22Z',
        static_tier: 'Incomplete',
        dynamic_status: 'skipped_pregate' as const,
      },
      triage: { attribution_score: 0.7 },
    };
    const silverEarlier = {
      entry: {
        ...BASE_ENTRY,
        id: 'sil',
        repo_name: 'LeanInfoTheory',
        discovered_at: '2026-12-04T10:31:12Z',
        static_tier: 'Silver',
        dynamic_status: 'static_only_over_cap' as const,
      },
      triage: { attribution_score: 0.95 },
    };
    const goldEarlier = {
      entry: {
        ...BASE_ENTRY,
        id: 'gld',
        repo_name: 'Shannon1948Lean',
        discovered_at: '2026-12-04T10:31:23Z',
        static_tier: 'Gold',
        dynamic_status: 'verified_gold' as const,
      },
      triage: { attribution_score: 0.7 },
    };

    const ranked = [incompleteLater, silverEarlier, goldEarlier].sort(compareDigestCandidatePriority);
    expect(ranked.map((r) => r.entry.id)).toEqual(['gld', 'sil', 'inc']);
  });
});
