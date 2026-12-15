// What a lifter reads for each closed-vocabulary id (D-34). The server's wording (substitution
// reasons, generator warnings) and the cards both take names from here, so an id never reaches a
// lifter as "chest_supported_t_bar". Names are lower case for use mid-sentence, except where the
// word itself is capitalized (EZ bar, Smith machine); a card capitalizes the first letter.
import type { Equipment, ImplementKind, Muscle, Pattern } from "./types";

export const MUSCLE_NAMES: Record<Muscle, string> = {
  chest: "chest",
  front_delts: "front delts",
  side_delts: "side delts",
  rear_delts: "rear delts",
  lats: "lats",
  upper_back: "upper back",
  upper_traps: "upper traps",
  biceps: "biceps",
  brachialis: "brachialis",
  forearms: "forearms",
  triceps: "triceps",
  quads: "quads",
  hamstrings: "hamstrings",
  glutes: "glutes",
  adductors: "adductors",
  hip_abductors: "hip abductors",
  // Counted apart because straight-leg and bent-knee calf raises train them differently.
  calves_gastrocnemius: "calves (gastrocnemius)",
  calves_soleus: "calves (soleus)",
  abs: "abs",
  obliques: "obliques",
  spinal_erectors: "lower back",
  hip_flexors: "hip flexors",
};

/** Movement families as a lifter names the exercise, e.g. "leg curl" rather than "knee flexion". */
export const PATTERN_NAMES: Record<Pattern, string> = {
  horizontal_press: "horizontal press",
  incline_press: "incline press",
  vertical_press: "overhead press",
  chest_fly: "chest fly",
  horizontal_pull: "horizontal pull",
  vertical_pull: "vertical pull",
  shoulder_extension: "straight-arm pull",
  lateral_raise: "lateral raise",
  front_raise: "front raise",
  rear_delt_fly: "rear delt fly",
  upright_row: "upright row",
  shrug: "shrug",
  squat: "squat",
  lunge: "lunge",
  hinge: "hinge",
  hip_thrust: "hip thrust",
  hip_abduction: "hip abduction",
  hip_adduction: "hip adduction",
  knee_flexion: "leg curl",
  knee_extension: "leg extension",
  calf_raise: "calf raise",
  elbow_flexion: "curl",
  elbow_extension: "triceps extension",
  wrist: "wrist curl",
  trunk_flexion: "crunch",
  trunk_stability: "core bracing",
  hip_flexion: "leg raise",
  carry: "carry",
};

/**
 * Equipment as a lifter names it. `machine`: a machine built for one movement, so a setup that is
 * only this machine, named like the exercise, reads "its own machine" rather than the name again.
 * The Smith machine and cable station serve many movements: they are always named.
 */
export const EQUIPMENT_NAMES: Record<Equipment, { name: string; machine: boolean }> = {
  barbell: { name: "barbell", machine: false },
  ez_bar: { name: "EZ bar", machine: false },
  trap_bar: { name: "trap bar", machine: false },
  safety_squat_bar: { name: "safety squat bar", machine: false },
  dumbbells: { name: "dumbbells", machine: false },
  kettlebells: { name: "kettlebells", machine: false },
  flat_bench: { name: "flat bench", machine: false },
  adjustable_bench: { name: "adjustable bench", machine: false },
  squat_rack: { name: "squat rack", machine: false },
  pull_up_bar: { name: "pull-up bar", machine: false },
  dip_station: { name: "dip station", machine: false },
  cable_station: { name: "cable station", machine: false },
  lat_pulldown_machine: { name: "lat pulldown machine", machine: true },
  seated_cable_row: { name: "seated cable row", machine: true },
  smith_machine: { name: "Smith machine", machine: false },
  landmine: { name: "landmine", machine: false },
  bands: { name: "resistance bands", machine: false },
  preacher_bench: { name: "preacher bench", machine: false },
  back_extension_bench: { name: "back extension bench", machine: false },
  glute_ham_developer: { name: "glute-ham developer", machine: false },
  nordic_bench: { name: "Nordic bench or ankle anchor", machine: false },
  dip_belt: { name: "dip belt", machine: false },
  chest_press_machine: { name: "chest press machine", machine: true },
  incline_chest_press_machine: { name: "incline chest press machine", machine: true },
  shoulder_press_machine: { name: "shoulder press machine", machine: true },
  pec_deck: { name: "pec deck", machine: true },
  lateral_raise_machine: { name: "lateral raise machine", machine: true },
  row_machine: { name: "row machine", machine: true },
  chest_supported_t_bar: { name: "chest-supported T-bar row machine", machine: true },
  pulldown_machine: { name: "pulldown machine", machine: true },
  assisted_pull_up_machine: { name: "assisted pull-up machine", machine: true },
  dip_machine: { name: "dip machine", machine: true },
  leg_press: { name: "leg press", machine: true },
  seated_leg_press: { name: "seated leg press", machine: true },
  hack_squat_machine: { name: "hack squat machine", machine: true },
  pendulum_squat: { name: "pendulum squat machine", machine: true },
  belt_squat: { name: "belt squat machine", machine: true },
  leg_extension_machine: { name: "leg extension machine", machine: true },
  seated_leg_curl: { name: "seated leg curl machine", machine: true },
  lying_leg_curl: { name: "lying leg curl machine", machine: true },
  standing_leg_curl: { name: "standing leg curl machine", machine: true },
  hip_abduction_machine: { name: "hip abduction machine", machine: true },
  hip_adduction_machine: { name: "hip adduction machine", machine: true },
  hip_thrust_machine: { name: "hip thrust machine", machine: true },
  standing_calf_machine: { name: "standing calf raise machine", machine: true },
  seated_calf_machine: { name: "seated calf raise machine", machine: true },
  preacher_curl_machine: { name: "preacher curl machine", machine: true },
  ab_crunch_machine: { name: "ab crunch machine", machine: true },
  ab_wheel: { name: "ab wheel", machine: false },
  captains_chair: { name: "captain's chair", machine: false },
  decline_bench: { name: "decline bench", machine: false },
  plyo_box: { name: "plyo box or step", machine: false },
};

/** A kind of equipment as a lifter says it, in the plural: "Preferring dumbbells and machines". */
export const IMPLEMENT_KIND_NAMES: Record<ImplementKind, string> = {
  barbell: "barbells", dumbbell: "dumbbells", machine: "machines", cable: "cables", bodyweight: "bodyweight lifts",
};

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9']+/).filter((w) => w && w !== "machine");

/**
 * The setup line's words. One machine named like the exercise (its words all in the exercise's
 * name, and the exercise's movement word among them) is "its own machine": "Leg Press Calf Raise"
 * on the leg press still names it, since the leg press isn't the calf raise's own machine.
 * `own: false` always names the equipment, for a list where "its own machine" would read twice.
 */
export function setupText(exerciseName: string, equipment: readonly Equipment[], own = true): string {
  if (equipment.length === 0) return "no equipment";
  if (own && equipment.length === 1 && EQUIPMENT_NAMES[equipment[0]!].machine) {
    const own = words(EQUIPMENT_NAMES[equipment[0]!].name);
    const ex = words(exerciseName);
    if (own.every((w) => ex.includes(w)) && own.includes(ex.at(-1)!)) return "its own machine";
  }
  const names = equipment.map((e) => EQUIPMENT_NAMES[e].name);
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
