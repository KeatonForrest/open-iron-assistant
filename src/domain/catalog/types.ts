// The exercise ontology (spec §10). Every field is a closed vocabulary so the compiler rejects a
// misspelled muscle or pattern, and ranking code can switch on it. Unknown or not defensibly
// classifiable stays null: never guess a resistance profile to fill a field.
import type { LoadBasis } from "../sets";

/** Muscles at the granularity Ledger counts volume and ranks substitutes. No fractional weights. */
export const MUSCLES = [
  "chest",
  "front_delts",
  "side_delts",
  "rear_delts",
  "lats",
  "upper_back", // rhomboids, mid and lower traps, teres major
  "upper_traps",
  "biceps",
  "brachialis", // brachialis and brachioradialis
  "forearms", // wrist flexors and extensors, grip
  "triceps",
  "quads",
  "hamstrings",
  "glutes",
  "adductors",
  "hip_abductors", // glute medius and minimus, TFL
  "calves_gastrocnemius",
  "calves_soleus",
  "abs",
  "obliques",
  "spinal_erectors",
  "hip_flexors",
] as const;
export type Muscle = (typeof MUSCLES)[number];

/** Movement families (spec §10 taxonomy). A substitute in the same family is the closest match. */
export const PATTERNS = [
  "horizontal_press",
  "incline_press",
  "vertical_press",
  "chest_fly",
  "horizontal_pull",
  "vertical_pull",
  "shoulder_extension", // pullovers, straight-arm pulldowns
  "lateral_raise",
  "front_raise",
  "rear_delt_fly",
  "upright_row",
  "shrug",
  "squat",
  "lunge", // single-leg, knee-dominant
  "hinge",
  "hip_thrust",
  "hip_abduction",
  "hip_adduction",
  "knee_flexion",
  "knee_extension",
  "calf_raise",
  "elbow_flexion",
  "elbow_extension",
  "wrist",
  "trunk_flexion",
  "trunk_stability", // anti-extension, anti-lateral-flexion, anti-rotation
  "hip_flexion", // leg and knee raises
  "carry",
] as const;
export type Pattern = (typeof PATTERNS)[number];

export const JOINT_ACTIONS = [
  "shoulder_flexion",
  "shoulder_extension",
  "shoulder_abduction",
  "shoulder_adduction",
  "shoulder_horizontal_adduction",
  "shoulder_horizontal_abduction",
  "scapular_elevation",
  "scapular_retraction",
  "elbow_flexion",
  "elbow_extension",
  "wrist_flexion",
  "wrist_extension",
  "hip_extension",
  "hip_flexion",
  "hip_abduction",
  "hip_adduction",
  "knee_extension",
  "knee_flexion",
  "ankle_plantar_flexion",
  "spinal_flexion",
  "spinal_extension",
  "spinal_stabilization", // resisting movement: planks, carries, Pallof
  "grip", // isometric holding is the main demand
] as const;
export type JointAction = (typeof JOINT_ACTIONS)[number];

/**
 * Equipment a user can have. An exercise lists every item it needs; substitution keeps a
 * candidate only when all of them are available. "barbell" means a bar with plates.
 */
export const EQUIPMENT = [
  "barbell",
  "ez_bar",
  "trap_bar",
  "safety_squat_bar",
  "dumbbells",
  "kettlebells",
  "flat_bench",
  "adjustable_bench", // incline and decline positions; also usable flat
  "squat_rack", // rack or stands with safeties
  "pull_up_bar",
  "dip_station",
  "cable_station", // adjustable pulley with handles, rope and bar attachments
  "lat_pulldown_machine",
  "seated_cable_row",
  "smith_machine",
  "landmine",
  "bands",
  "preacher_bench",
  "back_extension_bench",
  "glute_ham_developer",
  "nordic_bench", // or any fixed ankle anchor for Nordic curls; in no preset (RARE_EQUIPMENT)
  "dip_belt", // a belt that load hangs from, for the cable belt squat; in no preset (RARE_EQUIPMENT)
  "chest_press_machine",
  "incline_chest_press_machine",
  "shoulder_press_machine",
  "pec_deck", // also reverse pec deck
  "lateral_raise_machine",
  "row_machine", // chest-supported row or high row, plate-loaded or selectorized
  "chest_supported_t_bar",
  "pulldown_machine", // converging or plate-loaded pulldown
  "assisted_pull_up_machine", // usually also assists dips
  "dip_machine", // seated dip / triceps press
  "leg_press",
  "seated_leg_press",
  "hack_squat_machine",
  "pendulum_squat",
  "belt_squat",
  "leg_extension_machine",
  "seated_leg_curl",
  "lying_leg_curl",
  "standing_leg_curl",
  "hip_abduction_machine",
  "hip_adduction_machine",
  "hip_thrust_machine",
  "standing_calf_machine",
  "seated_calf_machine",
  "preacher_curl_machine",
  "ab_crunch_machine",
  "ab_wheel",
  "captains_chair",
  "decline_bench",
  "plyo_box", // or any stable step
] as const;
export type Equipment = (typeof EQUIPMENT)[number];

/** The implement that carries the load: decides load comparability and strength specificity. */
export type Implement =
  | "barbell"
  | "ez_bar"
  | "trap_bar"
  | "safety_squat_bar"
  | "dumbbell"
  | "kettlebell"
  | "cable"
  | "selectorized_machine"
  | "plate_loaded_machine"
  | "smith_machine"
  | "bodyweight"
  | "band"
  | "landmine";

/**
 * How a lifter talks about equipment ("more dumbbells and machines"): coarser than Implement.
 * Program generation spreads these across the week and takes a lifter's preference in them (D-40).
 */
export const IMPLEMENT_KINDS = ["barbell", "dumbbell", "machine", "cable", "bodyweight"] as const;
export type ImplementKind = (typeof IMPLEMENT_KINDS)[number];
export const IMPLEMENT_KIND: Record<Implement, ImplementKind> = {
  barbell: "barbell", ez_bar: "barbell", trap_bar: "barbell", safety_squat_bar: "barbell", landmine: "barbell",
  dumbbell: "dumbbell", kettlebell: "dumbbell",
  selectorized_machine: "machine", plate_loaded_machine: "machine", smith_machine: "machine",
  cable: "cable",
  bodyweight: "bodyweight", band: "bodyweight",
};

export type Position = "standing" | "seated" | "supine" | "prone" | "incline_supine" | "decline_supine" | "incline_prone" | "kneeling" | "half_kneeling" | "hanging" | "bent_over" | "side_lying" | "quadruped" | "supported_vertical";
export type Grip = "pronated" | "supinated" | "neutral" | "mixed_or_hook" | "semi_supinated" | "rope_or_variable" | "none";
export type Laterality = "bilateral" | "unilateral" | "alternating";
/** supported: chest/back pad or a fixed path carries the balance demand; free: the lifter stabilizes. */
export type Stability = "supported" | "partially_supported" | "free";
export type Demand = "low" | "moderate" | "high";
/**
 * Where in the range the movement is hardest, only when that is defensible from the mechanics.
 * Machines with cams vary by model: "machine_dependent". Unsure: null.
 */
export type ResistanceProfile = "lengthened_biased" | "mid_range" | "shortened_biased" | "relatively_flat" | "ascending" | "machine_dependent";
export type RangeOfMotion = "full" | "partial_top" | "partial_bottom";
/** The three competition lifts get strength-specificity handling in substitution. */
export type CompetitionLift = "squat" | "bench" | "deadlift";

export type Exercise = {
  /** Opaque and permanent. Never renamed, reused or repurposed. */
  id: string;
  name: string;
  /** Labels that mean exactly this exercise. A label that could mean two exercises is not an alias. */
  aliases: readonly string[];
  /** One original sentence: what the movement is. */
  description: string;
  pattern: Pattern;
  joint_actions: readonly JointAction[];
  primary: readonly Muscle[];
  secondary: readonly Muscle[];
  implement: Implement;
  /** Every item required. Optional extras (a lifting belt, straps) are not listed. */
  equipment: readonly Equipment[];
  position: Position;
  grip: Grip;
  laterality: Laterality;
  stability: Stability;
  /** Skill needed to perform it well and safely under load. */
  technical_demand: Demand;
  /** Systemic and lower-back fatigue cost per hard set, relative to other lifts. */
  fatigue_cost: Demand;
  resistance_profile: ResistanceProfile | null;
  range_of_motion: RangeOfMotion;
  /** How loads are logged. The first entry is the default. */
  load_bases: readonly [LoadBasis, ...LoadBasis[]];
  competition_lift: CompetitionLift | null;
  /** 2-4 short, original cues. */
  cues: readonly string[];
  /** Substitution tie-break: lower is more standard. 1 = the default lift of its family. */
  priority: 1 | 2 | 3;
  /** Catalog version that introduced this ID. */
  since: "catalog-v1" | "catalog-v2" | "catalog-v3";
};
