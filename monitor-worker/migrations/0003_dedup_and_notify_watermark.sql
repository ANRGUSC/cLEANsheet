-- Option A: One-time impact improvement notification watermark & paper/repo dedup index
ALTER TABLE repo_impact_checks ADD COLUMN last_notified_commit_sha TEXT;
ALTER TABLE repo_impact_checks ADD COLUMN last_notified_at TEXT;
ALTER TABLE repo_impact_checks ADD COLUMN last_notified_summary TEXT;

CREATE INDEX IF NOT EXISTS idx_feed_repo_target
  ON feed_entries(repo_owner COLLATE NOCASE, repo_name COLLATE NOCASE, subdir, commit_sha);
