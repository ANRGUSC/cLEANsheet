-- T18: Automatic feedback-impact tracking (author improvements after outreach)
CREATE TABLE IF NOT EXISTS repo_impact_checks (
  entry_id                 TEXT PRIMARY KEY REFERENCES feed_entries(id) ON DELETE CASCADE,
  repo_owner               TEXT NOT NULL,
  repo_name                TEXT NOT NULL,
  subdir                   TEXT NOT NULL DEFAULT '',
  baseline_commit_sha      TEXT NOT NULL,
  baseline_static_tier     TEXT NOT NULL,
  baseline_dynamic_status  TEXT NOT NULL,
  baseline_blocker_count   INTEGER NOT NULL DEFAULT 0,
  baseline_warning_count   INTEGER NOT NULL DEFAULT 0,
  latest_commit_sha        TEXT NOT NULL,
  latest_static_tier       TEXT NOT NULL,
  latest_dynamic_status    TEXT NOT NULL,
  latest_blocker_count     INTEGER NOT NULL DEFAULT 0,
  latest_warning_count     INTEGER NOT NULL DEFAULT 0,
  commits_changed          INTEGER NOT NULL DEFAULT 0,
  improved                 INTEGER NOT NULL DEFAULT 0,
  improvement_summary      TEXT,
  last_checked_at          TEXT NOT NULL,
  first_improved_at        TEXT
);

CREATE INDEX IF NOT EXISTS idx_impact_improved ON repo_impact_checks(improved, last_checked_at DESC);
