-- Profiles, exercises within a session, sets and their revision history
-- (spec §07, Appendix B; founder slice). The exercise catalog lives in code for now
-- (src/domain/catalog.ts, D-08), so occurrences record the catalog version they used.

CREATE TABLE profile (
  user_id TEXT PRIMARY KEY REFERENCES account (id),
  version INTEGER NOT NULL CHECK (version >= 1),
  weight_unit TEXT CHECK (weight_unit IN ('lb', 'kg')),
  timezone TEXT,
  preferences_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE exercise_occurrence (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  exercise_id TEXT NOT NULL,
  catalog_version TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 1),
  PRIMARY KEY (user_id, id),
  UNIQUE (user_id, session_id, ordinal),
  FOREIGN KEY (user_id, session_id) REFERENCES workout_session (user_id, id)
);

CREATE TABLE workout_set (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  exercise_occurrence_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 1),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  reps INTEGER CHECK (reps >= 0),
  duration_seconds INTEGER CHECK (duration_seconds >= 0),
  load_milliunit INTEGER CHECK (load_milliunit >= 0),
  load_unit TEXT CHECK (load_unit IN ('lb', 'kg')),
  canonical_mg INTEGER CHECK (canonical_mg >= 0),
  load_basis TEXT NOT NULL CHECK (load_basis IN ('total_external', 'per_hand', 'per_side', 'added_to_bodyweight', 'assistance', 'machine_display', 'bodyweight', 'unknown')),
  rir REAL CHECK (rir BETWEEN 0 AND 10),
  rpe REAL CHECK (rpe BETWEEN 1 AND 10),
  rpe_scale TEXT CHECK (rpe_scale IN ('rir_based', 'other', 'unknown')),
  set_type TEXT NOT NULL,
  completed INTEGER NOT NULL CHECK (completed IN (0, 1)),
  voided INTEGER NOT NULL DEFAULT 0 CHECK (voided IN (0, 1)),
  extra_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (user_id, id),
  UNIQUE (user_id, exercise_occurrence_id, ordinal),
  FOREIGN KEY (user_id, exercise_occurrence_id) REFERENCES exercise_occurrence (user_id, id)
);

CREATE TABLE set_revision (
  user_id TEXT NOT NULL,
  set_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  operation_id TEXT NOT NULL,
  patch_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, set_id, revision),
  FOREIGN KEY (user_id, set_id) REFERENCES workout_set (user_id, id)
);
