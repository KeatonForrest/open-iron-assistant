-- Stated references (D-31): what a lifter says they currently lift for an exercise, so day one
-- has a starting point. One per exercise; stating again replaces it. It is the lifter's own
-- statement, never a set: nothing here is read by history, counts or progress, and logged work
-- sets of the exercise take over as the starting point the moment they exist.
CREATE TABLE stated_reference (
  user_id TEXT NOT NULL REFERENCES account (id),
  exercise_id TEXT NOT NULL,
  reps INTEGER NOT NULL CHECK (reps BETWEEN 1 AND 1000),
  load_milliunit INTEGER CHECK (load_milliunit >= 0),
  load_unit TEXT CHECK (load_unit IN ('lb', 'kg')),
  canonical_mg INTEGER CHECK (canonical_mg >= 0),
  load_basis TEXT NOT NULL CHECK (load_basis IN ('total_external', 'per_hand', 'per_side', 'added_to_bodyweight', 'assistance', 'machine_display', 'bodyweight', 'unknown')),
  -- When the lifter says they did it, if they said. stated_at is when they told Lifters Ledger.
  performed_on TEXT,
  stated_at TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('lifter_stated')),
  PRIMARY KEY (user_id, exercise_id)
);
