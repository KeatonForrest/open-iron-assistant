-- Programs and prescribed workouts (spec §06, §07, Appendix B; D-13, D-16). A program is a
-- series of immutable versions; each version's templates and slots never change after
-- activation, so sessions that point at them keep their original targets forever.

CREATE TABLE program (
  user_id TEXT NOT NULL REFERENCES account (id),
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  active INTEGER NOT NULL CHECK (active IN (0, 1)),
  -- Checked in code: the version row is written in the same batch.
  active_version_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, id)
);
-- One active program per user, structurally (AGENTS.md principle 5).
CREATE UNIQUE INDEX one_active_program ON program (user_id) WHERE active = 1;

CREATE TABLE program_version (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  name TEXT NOT NULL,
  preset_id TEXT NOT NULL CHECK (preset_id IN ('balanced_hypertrophy', 'low_volume_high_effort', 'strength_emphasis', 'manual')),
  policy_version TEXT NOT NULL,
  catalog_version TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('generated', 'custom')),
  days_per_week INTEGER NOT NULL CHECK (days_per_week BETWEEN 1 AND 7),
  based_on_version_id TEXT,
  -- Assumptions and warnings shown at preview time, kept so "why this?" stays answerable.
  explanation_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, id),
  UNIQUE (user_id, program_id, revision),
  FOREIGN KEY (user_id, program_id) REFERENCES program (user_id, id)
);

CREATE TABLE program_template (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 1),
  name TEXT NOT NULL,
  PRIMARY KEY (user_id, id),
  UNIQUE (user_id, version_id, ordinal),
  FOREIGN KEY (user_id, version_id) REFERENCES program_version (user_id, id)
);

CREATE TABLE program_slot (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  template_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 1),
  exercise_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('main', 'accessory')),
  sets INTEGER NOT NULL CHECK (sets BETWEEN 1 AND 10),
  rep_min INTEGER NOT NULL CHECK (rep_min >= 1),
  rep_max INTEGER NOT NULL CHECK (rep_max >= rep_min AND rep_max <= 100),
  rir_target REAL CHECK (rir_target BETWEEN 0 AND 5),
  rest_min_s INTEGER NOT NULL CHECK (rest_min_s >= 0),
  rest_max_s INTEGER NOT NULL CHECK (rest_max_s >= rest_min_s),
  note TEXT,
  PRIMARY KEY (user_id, id),
  UNIQUE (user_id, template_id, ordinal),
  FOREIGN KEY (user_id, template_id) REFERENCES program_template (user_id, id)
);

-- A reviewed-before-commit draft (spec M03): activation needs its server-issued token, bound to
-- this preview's digest through the confirmation table.
CREATE TABLE program_preview (
  user_id TEXT NOT NULL REFERENCES account (id),
  id TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  digest TEXT NOT NULL,
  base_version_id TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (user_id, id)
);

-- Prescribed workouts: a session started from a template, and each exercise from its slot.
ALTER TABLE workout_session ADD COLUMN program_version_id TEXT;
ALTER TABLE workout_session ADD COLUMN template_id TEXT;
ALTER TABLE exercise_occurrence ADD COLUMN slot_id TEXT;
-- A swap adds a new occurrence for the same slot and keeps the original with its logged sets.
ALTER TABLE exercise_occurrence ADD COLUMN replaces_occurrence_id TEXT;

-- One program workout in progress at a time keeps the rotation unambiguous.
CREATE UNIQUE INDEX one_open_program_session ON workout_session (user_id) WHERE status = 'in_progress' AND template_id IS NOT NULL;
CREATE INDEX session_by_program ON workout_session (user_id, program_version_id, started_at);
