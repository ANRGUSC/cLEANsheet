-- Phase 1 + Phase 2-ready schema for cleansheet-monitor (Cloudflare D1 / SQLite)
-- Strict public vs. operator-private separation:
--   * Phase 2 public endpoints ONLY read `feed_entries` and `monitor_runs`.
--   * `operator_triage` and `outreach_suppressions` are strictly internal.

-- 1. Operational run telemetry & polite OAI-PMH high-water cursor
CREATE TABLE IF NOT EXISTS monitor_runs (
  run_id                TEXT PRIMARY KEY,
  started_at            TEXT NOT NULL,
  finished_at           TEXT,
  status                TEXT NOT NULL, -- 'running' | 'completed' | 'partial' | 'failed'
  oai_from_date         TEXT NOT NULL,
  oai_until_date        TEXT NOT NULL,
  records_scanned       INTEGER NOT NULL DEFAULT 0,
  candidates_screened   INTEGER NOT NULL DEFAULT 0,
  fulltext_fetches      INTEGER NOT NULL DEFAULT 0,
  repos_audited         INTEGER NOT NULL DEFAULT 0,
  builds_dispatched     INTEGER NOT NULL DEFAULT 0,
  builds_reconciled     INTEGER NOT NULL DEFAULT 0,
  digest_sent_at        TEXT,
  error_summary         TEXT
);

-- 2. PUBLIC-SAFE TABLE (sole source for Phase 2 GET /feed.json, /feed.xml, /feed/stats.json)
CREATE TABLE IF NOT EXISTS feed_entries (
  id                        TEXT PRIMARY KEY, -- sha256(arxiv_id|version|owner/repo|sha|subdir)
  arxiv_id                  TEXT NOT NULL,    -- base ID without version, e.g. '2612.01234'
  arxiv_version             INTEGER NOT NULL, -- 1, 2, 3...
  is_retroactive_addition   INTEGER NOT NULL DEFAULT 0, -- 1 if v2+ first introducing Lean repo
  submitted_at              TEXT NOT NULL,    -- ISO-8601 v1 submission date
  updated_at                TEXT NOT NULL,    -- ISO-8601 latest version date
  discovered_at             TEXT NOT NULL,    -- ISO-8601 UTC when bot discovered this artifact
  primary_category          TEXT NOT NULL,
  categories_json           TEXT NOT NULL,    -- JSON string[]
  title                     TEXT NOT NULL,
  authors_json              TEXT NOT NULL,    -- JSON string[] (CC0 arXiv metadata only; ZERO emails)
  repo_owner                TEXT NOT NULL,
  repo_name                 TEXT NOT NULL,
  commit_sha                TEXT NOT NULL,    -- pinned 40-char hex SHA
  subdir                    TEXT NOT NULL DEFAULT '',
  lean_toolchain            TEXT,
  owned_loc                 INTEGER NOT NULL DEFAULT 0,
  owned_lean_files          INTEGER NOT NULL DEFAULT 0,
  paradigm                  TEXT,             -- P0..P4 from src/core
  static_tier               TEXT NOT NULL,    -- 'Gold' | 'Silver' | 'Bronze' | 'Incomplete'
  static_summary_json       TEXT NOT NULL,    -- compact category pass/warn/fail + counts
  dynamic_status            TEXT NOT NULL,    -- 'verified_gold' | 'build_passed_static_silver' | 'build_failed' | 'axiom_failed' | 'queued' | 'skipped_pregate' | 'static_only_over_cap' | 'runner_failed'
  dynamic_verifier_version  TEXT,
  checked_theorems          INTEGER,
  axiom_clean               INTEGER,          -- 0 | 1 | NULL
  attestation_url           TEXT,             -- GitHub Actions / Sigstore run URL
  permalink_url             TEXT NOT NULL,    -- https://anrgusc.github.io/cLEANsheet/?repo=...&ref=...&arxiv=...
  snapshot_r2_key           TEXT NOT NULL,    -- snapshots/{arxiv_id}/v{ver}/{sha12}-{subdirHash8}.v1.json
  role_4way                 TEXT NOT NULL DEFAULT 'unclassified',
  role_confidence           REAL,
  role_model                TEXT,
  visibility                TEXT NOT NULL DEFAULT 'public', -- 'public' | 'hidden'
  UNIQUE(arxiv_id, arxiv_version, repo_owner, repo_name, commit_sha, subdir)
);

CREATE INDEX IF NOT EXISTS idx_feed_discovered ON feed_entries(visibility, discovered_at DESC);
CREATE INDEX IF NOT EXISTS idx_feed_category   ON feed_entries(visibility, primary_category, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_feed_role       ON feed_entries(visibility, role_4way, dynamic_status);
CREATE INDEX IF NOT EXISTS idx_feed_arxiv      ON feed_entries(arxiv_id, arxiv_version);

-- 3. OPERATOR-PRIVATE TABLE (NEVER exposed by Phase 2 public endpoints)
CREATE TABLE IF NOT EXISTS operator_triage (
  entry_id              TEXT PRIMARY KEY REFERENCES feed_entries(id) ON DELETE CASCADE,
  first_digest_run_id   TEXT,
  digest_emailed_at     TEXT,
  attribution_score     REAL NOT NULL DEFAULT 0,
  attribution_signals   TEXT NOT NULL DEFAULT '{}', -- JSON explanation of why repo matched paper
  draft_outreach_kind   TEXT, -- 'celebrate_verified_gold' | 'celebrate_build_passed_silver' | 'surgical_packaging_tip' | 'review_manually' | 'skip'
  draft_email_subject   TEXT,
  draft_email_body      TEXT,
  operator_status       TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'sent' | 'dismissed'
  debug_notes           TEXT
);

-- 4. PHASE 3-READY OPT-OUT SUPPRESSION TABLE
CREATE TABLE IF NOT EXISTS outreach_suppressions (
  target_hash           TEXT PRIMARY KEY, -- sha256(lowercase email or 'repo:owner/repo')
  target_type           TEXT NOT NULL,    -- 'email' | 'repo'
  created_at            TEXT NOT NULL,
  reason                TEXT
);
