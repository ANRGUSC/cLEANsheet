-- One immutable claim per attempt. A crash or uncertain handoff stays on hold
-- until an operator reconciles the delivery with the provider.
CREATE TABLE IF NOT EXISTS outreach_claims (
  entry_id TEXT PRIMARY KEY,
  paper TEXT NOT NULL UNIQUE,
  repo TEXT NOT NULL UNIQUE,
  recipient_hashes TEXT NOT NULL CHECK(json_valid(recipient_hashes)),
  claimed_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('reserved', 'accepted', 'unconfirmed', 'record_error'))
);
CREATE INDEX IF NOT EXISTS outreach_claim_time ON outreach_claims(claimed_at);
