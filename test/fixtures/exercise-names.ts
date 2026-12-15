// Lifting-name fixtures: what lifters actually type, and what Ledger must do with it.
// Reusable by host-model evaluations later (Milestone F); here they drive the resolver directly.
// `resolves` = must resolve to exactly this ID. `ambiguous` = must NOT resolve, and every listed
// ID must be among the candidates. Expected values come from lifting usage, not from the code.

/** `in_workout`: exercises already in the workout being logged, when that changes the answer. */
export type NameFixture = { say: string; note?: string; in_workout?: string[] } & ({ resolves: string } | { ambiguous: string[] });

export const NAME_FIXTURES: readonly NameFixture[] = [
  // Shorthand and spelling variants
  { say: "BB bench", resolves: "ex_bb_bench" },
  { say: "Bench Press (Barbell)", resolves: "ex_bb_bench", note: "spec §10 example" },
  { say: "db bench", resolves: "ex_db_bench" },
  { say: "Inc DB press", resolves: "ex_db_incline_press" },
  { say: "incline dumbell press", resolves: "ex_db_incline_press", note: "common misspelling" },
  { say: "OHP", resolves: "ex_bb_ohp" },
  { say: "RDL", resolves: "ex_rdl" },
  { say: "RDLs", resolves: "ex_rdl", note: "plural" },
  { say: "SLDL", resolves: "ex_stiff_leg_deadlift" },
  { say: "pull-ups", resolves: "ex_pull_up" },
  { say: "pullups", resolves: "ex_pull_up" },
  { say: "weighted pull up", resolves: "ex_pull_up", note: "same movement; load is added_to_bodyweight" },
  { say: "chinups", resolves: "ex_chin_up" },
  { say: "BSS", resolves: "ex_bulgarian_split_squat" },
  { say: "skull crushers", resolves: "ex_skull_crusher" },
  { say: "rope pushdowns", resolves: "ex_triceps_pushdown", note: "attachment is a configuration, not an exercise" },
  { say: "Yates row", resolves: "ex_bb_underhand_row" },
  { say: "Pendlay rows", resolves: "ex_pendlay_row" },
  { say: "1 arm db row", resolves: "ex_db_row" },
  { say: "face pulls", resolves: "ex_face_pull" },
  { say: "pec deck", resolves: "ex_pec_deck" },
  { say: "hex bar deadlift", resolves: "ex_trap_bar_deadlift" },
  { say: "GHR", resolves: "ex_glute_ham_raise" },
  { say: "farmers walk", resolves: "ex_farmer_carry" },

  // The eight distinctions: similar names, different mechanics
  { say: "Romanian deadlift", resolves: "ex_rdl" },
  { say: "stiff legged deadlift", resolves: "ex_stiff_leg_deadlift" },
  { say: "barbell row", resolves: "ex_bb_row" },
  { say: "chest supported t bar row", resolves: "ex_chest_supported_t_bar_row" },
  { say: "t bar row", ambiguous: ["ex_t_bar_row", "ex_chest_supported_t_bar_row"], note: "supported or not changes the lift" },
  { say: "seated leg curl", resolves: "ex_seated_leg_curl" },
  { say: "lying leg curl", resolves: "ex_lying_leg_curl" },
  { say: "leg curl", ambiguous: ["ex_seated_leg_curl", "ex_lying_leg_curl"] },
  { say: "smith bench", resolves: "ex_smith_bench" },
  { say: "smith machine bench press", resolves: "ex_smith_bench" },
  { say: "assisted pull up", ambiguous: ["ex_assisted_pull_up", "ex_band_assisted_pull_up"] },
  { say: "machine assisted pull up", resolves: "ex_assisted_pull_up" },
  { say: "standing calf raise", resolves: "ex_standing_calf_raise" },
  { say: "seated calf raise", resolves: "ex_seated_calf_raise" },
  { say: "calf raises", ambiguous: ["ex_standing_calf_raise", "ex_seated_calf_raise"] },
  { say: "hanging knee raise", resolves: "ex_hanging_knee_raise" },
  { say: "hanging leg raise", resolves: "ex_hanging_leg_raise" },
  { say: "leg raises", ambiguous: ["ex_hanging_leg_raise", "ex_lying_leg_raise"] },

  // Generic names that must be asked about (equipment changes the load scale)
  { say: "bench", ambiguous: ["ex_bb_bench", "ex_db_bench"], note: "spec §10 example" },
  { say: "chest press", ambiguous: ["ex_machine_chest_press"], note: "spec §10: no silent barbell mapping" },
  { say: "squat", ambiguous: ["ex_bb_back_squat", "ex_smith_squat"] },
  { say: "leg press", ambiguous: ["ex_leg_press", "ex_seated_leg_press"] },
  { say: "lateral raises", ambiguous: ["ex_db_lateral_raise", "ex_cable_lateral_raise"] },
  { say: "rear delt fly", ambiguous: ["ex_db_rear_delt_fly", "ex_reverse_pec_deck"] },
  { say: "split squat", resolves: "ex_split_squat", note: "the static version owns the plain name" },
  { say: "glute bridge", ambiguous: ["ex_bb_glute_bridge"] },
  { say: "incline bench", ambiguous: ["ex_bb_incline_bench", "ex_smith_incline_bench"] },
  { say: "pulldown", ambiguous: ["ex_lat_pulldown", "ex_close_grip_pulldown"] },

  // One keystroke from another real exercise: ask only when the workout suggests a slip
  { say: "bb row", resolves: "ex_bb_row", note: "shorthand, no listed alias" },
  { say: "bb bench", in_workout: ["ex_db_bench"], ambiguous: ["ex_db_bench", "ex_bb_bench"], note: "the dumbbell bench is in today's workout; b and d are neighbours" },
  { say: "bb bench", in_workout: ["ex_db_bench", "ex_bb_bench"], resolves: "ex_bb_bench", note: "both are in the workout, so it means what it says" },
  { say: "barbell bench press", in_workout: ["ex_db_bench"], resolves: "ex_bb_bench", note: "spelled out is not a slip" },
  { say: "hack squat", in_workout: ["ex_bb_back_squat"], ambiguous: ["ex_bb_back_squat", "ex_hack_squat"] },

  // Typos find candidates but never auto-resolve
  { say: "romanain deadlift", ambiguous: ["ex_rdl"] },
  { say: "bulgarain split squat", ambiguous: ["ex_bulgarian_split_squat"] },
];
