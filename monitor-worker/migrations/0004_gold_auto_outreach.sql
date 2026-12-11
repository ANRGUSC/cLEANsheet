-- Phase 3a: Automated Verified Gold author outreach audit trail, once-ever author dedup & daily cap index
-- Strictly internal to `operator_triage` and `outreach_sent_recipients` (never exposed by public `/feed.json`).
ALTER TABLE operator_triage ADD COLUMN auto_outreach_status TEXT;
ALTER TABLE operator_triage ADD COLUMN auto_outreach_sent_at TEXT;
ALTER TABLE operator_triage ADD COLUMN auto_outreach_recipients TEXT;
ALTER TABLE operator_triage ADD COLUMN auto_outreach_email_source TEXT;
ALTER TABLE operator_triage ADD COLUMN auto_outreach_error TEXT;

CREATE INDEX IF NOT EXISTS idx_triage_auto_sent_at
  ON operator_triage(auto_outreach_sent_at);

-- Permanent once-ever author email ledger (SHA-256 hashed, never exposed publicly)
CREATE TABLE IF NOT EXISTS outreach_sent_recipients (
  email_hash    TEXT PRIMARY KEY, -- sha256(lowercase email)
  first_sent_at TEXT NOT NULL,
  entry_id      TEXT NOT NULL,
  arxiv_id      TEXT NOT NULL,
  repo_owner    TEXT NOT NULL,
  repo_name     TEXT NOT NULL
);
