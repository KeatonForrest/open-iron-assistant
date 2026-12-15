-- Server-issued confirmation tokens for destructive actions (spec §09 "Exact write semantics"):
-- short-lived, bound to one owner and one intent, single use. Only the SHA-256 is stored.
CREATE TABLE confirmation (
  user_id TEXT NOT NULL REFERENCES account (id),
  token_hash TEXT NOT NULL PRIMARY KEY,
  intent TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT
);
