-- Foundation for guarded, owner-scoped writes (spec §07–§09, Appendix B; ticket L01).
-- Tables follow the spec's relational blueprint. Later tickets add programs,
-- exercises, sets and imports.

CREATE TABLE account (
  id TEXT PRIMARY KEY,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  created_at TEXT NOT NULL,
  deleted_at TEXT,
  UNIQUE (issuer, subject)
);

CREATE TABLE workout_session (
  user_id TEXT NOT NULL REFERENCES account (id),
  id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  timezone TEXT NOT NULL,
  local_date TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('in_progress', 'completed', 'partial', 'abandoned')),
  version INTEGER NOT NULL CHECK (version >= 1),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX session_history ON workout_session (user_id, local_date, started_at, id);

-- One row per committed write. The primary key makes a retried operation_id
-- collide instead of applying twice (spec §09 "Exact write semantics").
CREATE TABLE operation_receipt (
  user_id TEXT NOT NULL REFERENCES account (id),
  tool TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  receipt_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, tool, operation_id)
);

CREATE TABLE outbox (
  user_id TEXT NOT NULL REFERENCES account (id),
  event_id TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  aggregate_revision INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  dispatched_at TEXT,
  PRIMARY KEY (user_id, event_id)
);
CREATE INDEX outbox_pending ON outbox (dispatched_at, created_at);

-- Never holds rows. A D1 batch commits even when an optimistic-concurrency
-- UPDATE ... WHERE version = ? changes 0 rows, so each guarded statement is
-- followed by `INSERT INTO write_guard SELECT NULL WHERE changes() = 0`: a lost
-- race violates NOT NULL and rolls back the whole batch (D-04).
CREATE TABLE write_guard (ok INTEGER NOT NULL);
