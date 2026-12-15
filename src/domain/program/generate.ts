// Deterministic program generation (spec §06 "Program generation contract"; D-13, D-14). Pure:
// the same input and policy version give the same program. It picks structure from constraints
// (days, time, equipment), never prescribes a load, and returns every assumption it made.
import { CATALOG, EQUIPMENT_PRESETS } from "../catalog";
import { EQUIPMENT_NAMES, IMPLEMENT_KIND_NAMES, MUSCLE_NAMES, PATTERN_NAMES } from "../catalog/names";
import { IMPLEMENT_KIND, IMPLEMENT_KINDS, type Equipment, type Exercise, type ImplementKind, type Muscle, type Pattern } from "../catalog/types";
import { fail, ok, type Result } from "../result";
import type { CustomPlanInput } from "./plan-schema";
import { MANUAL_POLICY, POLICIES, slotClass, type Policy, type PresetId } from "./policies";
import type { Experience, TrainingGoal } from "../profile";

type PlanSlot = {
  exercise_id: string;
  role: "main" | "accessory";
  sets: number;
  rep_range: [number, number];
  /** null = no effort target (manual plans may leave it out). */
  rir_target: number | null;
  rest_seconds: [number, number];
  note: string | null;
};
type PlanTemplate = { name: string; slots: PlanSlot[] };
export type Plan = {
  name: string;
  preset_id: PresetId;
  policy_version: string;
  days_per_week: number;
  templates: PlanTemplate[];
};
export type PlanReport = {
  plan: Plan;
  /** Direct sets per week, counting each slot's primary muscles once. Secondary work is not counted here. */
  weekly_direct_sets: Partial<Record<Muscle, number>>;
  /** Rough minutes per template, warm-ups and rest included. An estimate, not a promise. */
  estimated_minutes: number[];
  assumptions: string[];
  warnings: string[];
};

export type GenerateInput = {
  name?: string;
  goal: TrainingGoal | null;
  experience: Experience;
  days_per_week: number;
  session_minutes: number | null;
  equipment: ReadonlySet<Equipment>;
  priorities: readonly Muscle[];
  preset: Exclude<PresetId, "manual"> | null;
  excludedIds: ReadonlySet<string>;
  preferredIds: ReadonlySet<string>;
  /** Exercises the user has logged: preferred when otherwise equal, since they need no calibration. */
  usedIds: ReadonlySet<string>;
  /** Kinds of equipment the lifter would rather use: one is chosen wherever it fits the slot. */
  preferredKinds: ReadonlySet<ImplementKind>;
  /** 0 is the standard plan. Any other number is another plan from the same answers: equal choices, taken in another order. */
  variation: number;
};

// ---------- templates ----------

type SlotSpec = {
  pattern: Pattern;
  target: Muscle;
  role: "main" | "accessory";
  /** 0 = keep; higher numbers are trimmed first when the session runs long. */
  trim: number;
  /** Strength preset: practice the same main lift every time it appears. */
  same?: true;
};
const main = (pattern: Pattern, target: Muscle, same?: true): SlotSpec => ({ pattern, target, role: "main", trim: 0, ...(same ? { same } : {}) });
const acc = (pattern: Pattern, target: Muscle, trim = 1): SlotSpec => ({ pattern, target, role: "accessory", trim });
type TemplateSpec = { name: string; slots: SlotSpec[] };

const FULL_BODY: TemplateSpec[] = [
  { name: "Full Body A", slots: [main("squat", "quads"), main("horizontal_press", "chest"), acc("horizontal_pull", "upper_back", 0), acc("hinge", "hamstrings"), acc("lateral_raise", "side_delts", 2), acc("elbow_flexion", "biceps", 3), acc("calf_raise", "calves_gastrocnemius", 4)] },
  { name: "Full Body B", slots: [main("hinge", "hamstrings"), main("vertical_pull", "lats"), acc("incline_press", "chest", 0), acc("lunge", "quads"), acc("knee_flexion", "hamstrings", 2), acc("elbow_extension", "triceps", 3), acc("rear_delt_fly", "rear_delts", 4)] },
  { name: "Full Body C", slots: [main("squat", "quads"), main("horizontal_pull", "upper_back"), acc("vertical_press", "front_delts", 0), acc("hip_thrust", "glutes"), acc("knee_extension", "quads", 2), acc("lateral_raise", "side_delts", 3), acc("trunk_flexion", "abs", 4)] },
];
const UPPER_LOWER: TemplateSpec[] = [
  { name: "Upper A", slots: [main("horizontal_press", "chest"), main("horizontal_pull", "upper_back"), acc("vertical_pull", "lats", 0), acc("lateral_raise", "side_delts"), acc("elbow_extension", "triceps", 2), acc("elbow_flexion", "biceps", 3)] },
  { name: "Lower A", slots: [main("squat", "quads"), acc("hinge", "hamstrings", 0), acc("knee_flexion", "hamstrings"), acc("knee_extension", "quads", 2), acc("calf_raise", "calves_gastrocnemius", 3)] },
  { name: "Upper B", slots: [main("incline_press", "chest"), main("vertical_pull", "lats"), acc("horizontal_pull", "upper_back", 0), acc("lateral_raise", "side_delts"), acc("rear_delt_fly", "rear_delts", 2), acc("elbow_flexion", "biceps", 3), acc("elbow_extension", "triceps", 4)] },
  { name: "Lower B", slots: [main("squat", "quads"), acc("hinge", "hamstrings", 0), acc("knee_flexion", "hamstrings"), acc("calf_raise", "calves_soleus", 2), acc("trunk_flexion", "abs", 3)] },
];
const PUSH: TemplateSpec = { name: "Push", slots: [main("horizontal_press", "chest"), acc("incline_press", "chest", 0), acc("vertical_press", "front_delts"), acc("lateral_raise", "side_delts", 2), acc("elbow_extension", "triceps", 3)] };
const PULL: TemplateSpec = { name: "Pull", slots: [main("vertical_pull", "lats"), main("horizontal_pull", "upper_back"), acc("shoulder_extension", "lats", 2), acc("rear_delt_fly", "rear_delts"), acc("elbow_flexion", "biceps", 3)] };
const LEGS: TemplateSpec = { name: "Legs", slots: [main("squat", "quads"), acc("hinge", "hamstrings", 0), acc("lunge", "quads", 2), acc("knee_flexion", "hamstrings"), acc("calf_raise", "calves_gastrocnemius", 3)] };
const PPL_UL: TemplateSpec[] = [PUSH, PULL, LEGS, UPPER_LOWER[2], UPPER_LOWER[3]];
const PPL_TWICE: TemplateSpec[] = [PUSH, PULL, LEGS, { ...PUSH, name: "Push B" }, { ...PULL, name: "Pull B" }, { ...LEGS, name: "Legs B" }];

/** Each muscle hard once a week, as low-volume bodybuilding splits do. */
const BODYPART_4: TemplateSpec[] = [
  { name: "Shoulders and Triceps", slots: [main("vertical_press", "front_delts"), acc("lateral_raise", "side_delts", 0), acc("rear_delt_fly", "rear_delts", 0), acc("elbow_extension", "triceps"), acc("elbow_extension", "triceps", 2)] },
  { name: "Back", slots: [main("vertical_pull", "lats"), main("horizontal_pull", "upper_back"), acc("horizontal_pull", "lats", 0), acc("shoulder_extension", "lats", 2), acc("hinge", "spinal_erectors", 3)] },
  { name: "Chest and Biceps", slots: [main("incline_press", "chest"), acc("horizontal_press", "chest", 0), acc("chest_fly", "chest", 2), acc("elbow_flexion", "biceps"), acc("elbow_flexion", "brachialis", 3)] },
  { name: "Legs", slots: [main("squat", "quads"), acc("knee_extension", "quads", 0), acc("hinge", "hamstrings"), acc("knee_flexion", "hamstrings", 2), acc("calf_raise", "calves_gastrocnemius", 3)] },
];

/** Strength: the competition lifts (and the press) each practiced twice a week where days allow. */
const STRENGTH_FB: TemplateSpec[] = [
  { name: "Strength A", slots: [main("squat", "quads", true), main("horizontal_press", "chest", true), acc("horizontal_pull", "upper_back", 0), acc("knee_flexion", "hamstrings", 2), acc("elbow_extension", "triceps", 3)] },
  { name: "Strength B", slots: [main("hinge", "glutes", true), main("vertical_press", "front_delts", true), acc("vertical_pull", "lats", 0), acc("lunge", "quads", 2), acc("elbow_flexion", "biceps", 3)] },
  { name: "Strength C", slots: [main("squat", "quads", true), main("horizontal_press", "chest", true), acc("horizontal_pull", "upper_back", 0), acc("hip_thrust", "glutes", 2), acc("trunk_flexion", "abs", 3)] },
];
const STRENGTH_UL: TemplateSpec[] = [
  { name: "Upper Strength A", slots: [main("horizontal_press", "chest", true), acc("horizontal_pull", "upper_back", 0), acc("vertical_press", "front_delts"), acc("vertical_pull", "lats", 2), acc("elbow_extension", "triceps", 3)] },
  { name: "Lower Strength A", slots: [main("squat", "quads", true), acc("hinge", "hamstrings", 0), acc("knee_flexion", "hamstrings", 2), acc("calf_raise", "calves_gastrocnemius", 3)] },
  { name: "Upper Strength B", slots: [main("horizontal_press", "chest", true), acc("vertical_pull", "lats", 0), acc("horizontal_pull", "upper_back"), acc("lateral_raise", "side_delts", 2), acc("elbow_flexion", "biceps", 3)] },
  { name: "Lower Strength B", slots: [main("hinge", "glutes", true), main("squat", "quads", true), acc("knee_extension", "quads", 2), acc("trunk_flexion", "abs", 3)] },
];

function structureFor(policy: Policy, days: number): TemplateSpec[] {
  if (policy.id === "strength_emphasis") return days === 4 ? STRENGTH_UL : STRENGTH_FB.slice(0, days);
  if (policy.id === "low_volume_high_effort") return days === 4 ? BODYPART_4 : FULL_BODY.slice(0, days);
  if (days <= 3) return FULL_BODY.slice(0, days);
  if (days === 4) return UPPER_LOWER;
  if (days === 5) return PPL_UL;
  return PPL_TWICE;
}

// ---------- exercise choice ----------

/** Why no exercise could be used: the first of the generator's filters that left none. */
type Cause = "equipment" | "untracked" | "beginner" | "taken";
type Choice = { exercise: Exercise; cause?: undefined } | { exercise: null; cause: Cause };

const fitsKit = (e: Exercise, input: GenerateInput) => e.equipment.every((q) => input.equipment.has(q)) && !input.excludedIds.has(e.id);
/** A load Lifters Ledger can log and progress, over a full range. */
const tracked = (e: Exercise) => e.load_bases[0] !== "unknown" && e.range_of_motion === "full";
/** Whether a generated plan may use this exercise: the lifter's equipment, not excluded, and tracked. */
const usable = (e: Exercise, input: GenerateInput) => fitsKit(e, input) && tracked(e);
const suitsStart = (e: Exercise, input: GenerateInput, beginner: boolean) => !beginner || e.technical_demand !== "high" || input.preferredIds.has(e.id);

/** Which filter left nothing of `candidates`, in the order they apply. */
function causeOf(candidates: readonly Exercise[], input: GenerateInput): Cause {
  const kit = candidates.filter((e) => fitsKit(e, input));
  if (kit.length === 0) return "equipment";
  return kit.some(tracked) ? "beginner" : "untracked";
}
/** The cause as a sentence about `what` ("squat exercise for quads", "exercise for it"). */
const noneBecause = (cause: Cause, what: string) =>
  cause === "equipment" ? `No ${what} fits your equipment and exclusions.`
  : cause === "untracked" ? `No ${what} that fits your equipment has a load Lifters Ledger can track over a full range.`
  : cause === "beginner" ? `No ${what} that fits your equipment suits a beginner start: each is technically demanding.`
  : `Every ${what} you could do is already in this workout.`;

const forSlot = (spec: SlotSpec) => CATALOG.filter((e) => e.pattern === spec.pattern && e.primary.includes(spec.target));
/** Every exercise that could fill the slot for this lifter, whatever the week or the workout already holds. */
const couldFill = (spec: SlotSpec, input: GenerateInput, beginner: boolean) => forSlot(spec).filter((e) => usable(e, input) && suitsStart(e, input, beginner));

/** Equipment a lifter can add at home: suggested before a machine that would do the same job. */
const HOME_EQUIPMENT: ReadonlySet<Equipment> = new Set([...EQUIPMENT_PRESETS.home_barbell_gym, ...EQUIPMENT_PRESETS.dumbbells_and_bench, "plyo_box"]);
/** Past this many kinds of slot, the line lists them without a suggestion each: it is long enough. */
const MOST_GAPS_WITH_A_WAY = 6;

/**
 * The least equipment that would let some exercise fill the slot, by name, or null when none
 * would (every one is excluded, untracked or too technical for this start). One way, not the only
 * one: the fewest items, then home equipment before a machine, then the catalog's order.
 */
function wouldNeed(spec: SlotSpec, input: GenerateInput, beginner: boolean): string | null {
  const missing = (e: Exercise) => e.equipment.filter((q) => !input.equipment.has(q));
  const awayFromHome = (e: Exercise) => (missing(e).every((q) => HOME_EQUIPMENT.has(q)) ? 0 : 1);
  const open = forSlot(spec).filter((e) => !input.excludedIds.has(e.id) && tracked(e) && suitsStart(e, input, beginner) && missing(e).length > 0);
  if (open.length === 0) return null;
  const nearest = open.sort((a, b) => missing(a).length - missing(b).length || awayFromHome(a) - awayFromHome(b) || a.priority - b.priority || a.id.localeCompare(b.id))[0];
  return listed(missing(nearest).map((q) => EQUIPMENT_NAMES[q].name));
}

/** A stable number for an exercise under a variation: the order equal choices are taken in. */
function shuffled(id: string, variation: number): number {
  let h = 2166136261;
  for (const c of `${variation}:${id}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

/**
 * `used` is what the week holds so far, by exercise; `kinds` counts it by kind of equipment;
 * `today` is what this workout holds. A workout never has a lift twice: a slot whose first choice
 * is already in it takes its next one, and is left out, with the reason, only when there is none.
 * `spoken` is the only lift a later slot of this workout could take: it is left for that slot
 * while this one has another.
 */
function pickExercise(spec: SlotSpec, input: GenerateInput, policy: Policy, used: ReadonlyMap<string, string>, kinds: ReadonlyMap<ImplementKind, number>, today: ReadonlySet<string>, spoken: ReadonlySet<string>, beginner: boolean): Choice {
  const could = couldFill(spec, input, beginner);
  if (could.length === 0) return { exercise: null, cause: causeOf(forSlot(spec), input) };
  const free = could.filter((e) => !today.has(e.id));
  if (free.length === 0) return { exercise: null, cause: "taken" };
  const unspoken = free.filter((e) => !spoken.has(e.id));
  const fits = unspoken.length ? unspoken : free;
  const strengthMain = policy.id === "strength_emphasis" && spec.role === "main";
  const spread = (kind: ImplementKind) => (kind === "bodyweight" ? Number.MAX_SAFE_INTEGER : (kinds.get(kind) ?? 0));
  const rank = (e: Exercise) => [
    input.preferredIds.has(e.id) ? 0 : 1,
    strengthMain && e.competition_lift ? 0 : 1,
    strengthMain && e.implement === "barbell" ? 0 : 1,
    // What the lifter asked for comes before habit and before the catalog's own order. A main
    // lift stays a standard or common version: "I like cables" doesn't lead the day with an unusual one.
    input.preferredKinds.has(IMPLEMENT_KIND[e.implement]) && (spec.role !== "main" || e.priority <= 2) ? 0 : 1,
    input.usedIds.has(e.id) ? 0 : 1,
    // Accessories should cost little recovery: an RDL, not a heavy deadlift, as the extra hinge.
    spec.role === "accessory" ? ["low", "moderate", "high"].indexOf(e.fatigue_cost) : 0,
    // The standard plan takes the default lift of a family (1) before its common versions (2).
    // Another variation counts those two as equal, and still keeps the unusual ones (3) behind.
    input.variation === 0 ? e.priority : Math.max(e.priority, 2),
    beginner ? ["low", "moderate", "high"].indexOf(e.technical_demand) : 0,
    // Among equals, the kind of loaded equipment the week has used least: a week isn't all
    // barbell because "ex_bb_" sorts first (for size the kind doesn't matter, C-SUB-01; the
    // strength preset's main lifts were settled above). A bodyweight lift waits behind its
    // loaded equals.
    spread(IMPLEMENT_KIND[e.implement]),
    // Still equal: the standard plan takes them by ID; another variation takes them in its own order.
    input.variation === 0 ? 0 : shuffled(e.id, input.variation),
  ];
  const sorted = [...fits].sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i];
    return a.id.localeCompare(b.id);
  });
  // The strength preset repeats its main lift for practice; everything else varies across the week.
  if (spec.same) {
    const already = sorted.find((e) => used.get(e.id) === `${spec.pattern}:main`);
    if (already) return { exercise: already };
  }
  return { exercise: sorted.find((e) => !used.has(e.id)) ?? sorted[0] };
}

// ---------- sizing ----------

/** A slot's sets, and its usual sets: what the preset gives it before any extra priority set. */
function prescribe(spec: SlotSpec, e: Exercise, policy: Policy, beginner: boolean, priorities: ReadonlySet<Muscle>): { slot: PlanSlot; usual: number } {
  const cls = slotClass(spec.pattern, spec.role, spec.target);
  const p = policy.prescription[cls];
  let sets = p.sets;
  let rir = p.rir;
  // Unknown or beginner: start conservative (spec §06), one set fewer and 3 reps in reserve.
  if (beginner) {
    sets = Math.max(spec.role === "main" ? 2 : 1, sets - 1);
    rir = Math.max(rir, 3);
  }
  // Higher effort only where a miss is safe: free-weight, technical lifts keep 2 in reserve.
  if (rir < 2 && e.stability === "free" && e.technical_demand !== "low") rir = 2;
  const usual = sets;
  if (e.primary.some((m) => priorities.has(m))) sets = Math.min(policy.max_sets_per_exercise, sets + 1);
  return { slot: { exercise_id: e.id, role: spec.role, sets, rep_range: [...p.reps], rir_target: rir, rest_seconds: [...p.rest], note: null }, usual };
}

export function weeklyDirectSets(plan: Pick<Plan, "templates" | "days_per_week">): Partial<Record<Muscle, number>> {
  const perWeek = plan.days_per_week / Math.max(1, plan.templates.length);
  const out: Partial<Record<Muscle, number>> = {};
  for (const t of plan.templates)
    for (const s of t.slots)
      for (const m of CATALOG_BY_ID.get(s.exercise_id)?.primary ?? []) out[m] = (out[m] ?? 0) + s.sets * perWeek;
  for (const m of Object.keys(out) as Muscle[]) out[m] = Math.round(out[m]! * 10) / 10;
  return out;
}
const CATALOG_BY_ID = new Map(CATALOG.map((e) => [e.id, e]));

/** Warm-ups, work sets at mid-range rest, and changeovers, in whole minutes. */
export function estimateMinutes(t: PlanTemplate): number {
  const GENERAL_WARMUP = 5;
  let seconds = GENERAL_WARMUP * 60;
  for (const s of t.slots) {
    const e = CATALOG_BY_ID.get(s.exercise_id);
    const rest = (s.rest_seconds[0] + s.rest_seconds[1]) / 2;
    const ramp = s.role === "main" ? 240 : e && slotClass(e.pattern, "accessory", e.primary[0]) === "compound" ? 120 : 0;
    seconds += s.sets * 45 + Math.max(0, s.sets - 1) * rest + 90 + ramp;
  }
  return Math.round(seconds / 60);
}

// ---------- generate ----------

/** "A", "A and B", "A, B and C". */
const listed = (names: readonly string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

export function generateProgram(input: GenerateInput): Result<PlanReport> {
  const assumptions: string[] = [];
  const warnings: string[] = [];

  const presetId = input.preset ?? (input.goal === "strength" ? "strength_emphasis" : "balanced_hypertrophy");
  if (!input.preset) assumptions.push(input.goal ? `Goal ${input.goal}: using ${POLICIES[presetId].label}.` : `No goal given: using ${POLICIES[presetId].label}.`);
  const policy = POLICIES[presetId];

  if (policy.eligibility === "experienced_opt_in") {
    if (input.experience === "unknown")
      return fail("NEEDS_CLARIFICATION", `${policy.label} is for experienced lifters. How long have you been training consistently?`, { missing: ["experience"] });
    if (input.experience === "beginner")
      return fail("INVALID_INPUT", `${policy.label} is for experienced lifters; a beginner does better with ${POLICIES.balanced_hypertrophy.label}.`, { suggested_preset: "balanced_hypertrophy" });
  }
  const beginner = input.experience === "beginner" || input.experience === "unknown";
  if (input.experience === "unknown") assumptions.push("Experience unknown: started conservative (one set fewer, 3 reps in reserve).");

  let days = input.days_per_week;
  if (days < policy.days[0] || days > policy.days[1]) {
    days = Math.min(policy.days[1], Math.max(policy.days[0], days));
    warnings.push(`${policy.label} uses ${policy.days[0]}-${policy.days[1]} training days; planned ${days}. Extra days are rest.`);
  }
  const minutes = input.session_minutes ?? 60;
  if (input.session_minutes === null) assumptions.push("Session length not given: planned for about 60 minutes.");
  if (input.preferredKinds.size) {
    // In the vocabulary's order, whatever order they were given in.
    const names = IMPLEMENT_KINDS.filter((k) => input.preferredKinds.has(k)).map((k) => IMPLEMENT_KIND_NAMES[k]);
    const kept = policy.id === "strength_emphasis" ? " The main lifts stay this preset's barbell lifts." : "";
    assumptions.push(`Preferring ${listed(names)}: one is chosen wherever it fits the slot.${kept}`);
  }
  if (input.variation !== 0)
    assumptions.push(`Variation ${input.variation} of this plan: the same layout and targets, with a lift's common versions as eligible as its standard one.`);
  assumptions.push("No weights are prescribed: each exercise starts from your own recent sets, or a calibration if you have none.");
  assumptions.push("Workouts run in order. A missed day just shifts the rotation; nothing doubles up.");

  const priorities = new Set(input.priorities);
  const used = new Map<string, string>();
  const kinds = new Map<ImplementKind, number>();
  const templates: PlanTemplate[] = [];
  const specsByTemplate: SlotSpec[][] = [];
  const usualByTemplate: number[][] = [];
  /** A muscle whose own slot was left out, and why (the first such slot). */
  const slotLeftOut = new Map<Muscle, { cause: Cause; pattern: Pattern }>();
  /** Slots nothing fits, by what they are: one line says them all, however many workouts they are in (D-41). */
  const gaps = new Map<string, { spec: SlotSpec; workouts: string[] }>();
  let gapsAt = -1;

  for (const t of structureFor(policy, days)) {
    const slots: PlanSlot[] = [];
    const specs: SlotSpec[] = [];
    const usual: number[] = [];
    for (const [i, spec] of t.slots.entries()) {
      const spoken = new Set(t.slots.slice(i + 1).map((later) => couldFill(later, input, beginner)).filter((c) => c.length === 1).map((c) => c[0].id));
      const pick = pickExercise(spec, input, policy, used, kinds, new Set(slots.map((s) => s.exercise_id)), spoken, beginner);
      if (!pick.exercise) {
        if (pick.cause === "equipment") {
          if (gapsAt < 0) gapsAt = warnings.length;
          const gap = gaps.get(`${spec.pattern}:${spec.target}`) ?? { spec, workouts: [] };
          gaps.set(`${spec.pattern}:${spec.target}`, gap);
          // A workout with two such slots is named once.
          if (!gap.workouts.includes(t.name)) gap.workouts.push(t.name);
        } else warnings.push(`${t.name}: ${noneBecause(pick.cause, `${PATTERN_NAMES[spec.pattern]} exercise for ${MUSCLE_NAMES[spec.target]}`)} Slot left out.`);
        // "Taken" means the muscle is trained in this workout: it is no reason for a priority to have no direct work.
        if (pick.cause !== "taken" && !slotLeftOut.has(spec.target)) slotLeftOut.set(spec.target, { cause: pick.cause, pattern: spec.pattern });
        continue;
      }
      used.set(pick.exercise.id, `${spec.pattern}:${spec.role}`);
      const kind = IMPLEMENT_KIND[pick.exercise.implement];
      kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
      const sized = prescribe(spec, pick.exercise, policy, beginner, priorities);
      slots.push(sized.slot);
      specs.push(spec);
      usual.push(sized.usual);
    }
    templates.push({ name: t.name, slots });
    specsByTemplate.push(specs);
    usualByTemplate.push(usual);
  }

  if (gaps.size) {
    const each = [...gaps.values()].map(({ spec, workouts }) => {
      const need = gaps.size > MOST_GAPS_WITH_A_WAY ? null : wouldNeed(spec, input, beginner);
      return `${PATTERN_NAMES[spec.pattern]} for ${MUSCLE_NAMES[spec.target]} in ${listed(workouts)}${need ? ` (one way to add it: ${need})` : ""}`;
    });
    warnings.splice(gapsAt, 0, `Left out, because nothing fits your equipment and exclusions: ${each.join("; ")}.`);
  }

  const plan: Plan = {
    name: input.name ?? `${policy.label}, ${days} days`,
    preset_id: policy.id,
    policy_version: policy.version,
    days_per_week: days,
    templates,
  };

  // Weekly cap (spec §06): shave sets on the over-cap muscle, never silently escalate. Every
  // template stays far enough under the cap at floor sets that shaving always gets there; the
  // invariant tests (test/invariants.test.ts) fail if a template change ever breaks that.
  for (;;) {
    const weekly = weeklyDirectSets(plan);
    const over = (Object.keys(weekly) as Muscle[]).find((m) => weekly[m]! > policy.weekly_direct_cap);
    if (!over) break;
    // Accessories first, then main lifts (down to 2 sets), largest first.
    const candidates = templates
      .flatMap((t) => t.slots)
      .filter((s) => s.sets > (s.role === "main" ? 2 : 1) && CATALOG_BY_ID.get(s.exercise_id)!.primary.includes(over));
    if (candidates.length === 0) throw new Error(`template exceeds the weekly cap for ${over} at floor sets`);
    candidates.sort((a, b) => (a.role === b.role ? b.sets - a.sets : a.role === "accessory" ? -1 : 1))[0].sets -= 1;
  }

  // Time budget (spec §06): drop low-priority accessories first, never the main lifts or priorities.
  // Then a priority exercise gives up its extra set, largest first, down to its usual sets. Only a
  // workout still over at that floor runs long, and says so. One line per workout says what gave way.
  for (const [i, t] of templates.entries()) {
    const specs = specsByTemplate[i];
    const usual = usualByTemplate[i];
    const leftOut: string[] = [];
    const trimmed = new Set<string>();
    while (estimateMinutes(t) > minutes) {
      let worst = -1;
      for (let j = 0; j < t.slots.length; j++) {
        const keep = specs[j].trim === 0 || CATALOG_BY_ID.get(t.slots[j].exercise_id)!.primary.some((m) => priorities.has(m));
        if (!keep && (worst < 0 || specs[j].trim > specs[worst].trim)) worst = j;
      }
      if (worst >= 0) {
        leftOut.push(CATALOG_BY_ID.get(t.slots[worst].exercise_id)!.name);
        t.slots.splice(worst, 1);
        specs.splice(worst, 1);
        usual.splice(worst, 1);
        continue;
      }
      let extra = -1;
      for (let j = 0; j < t.slots.length; j++) if (t.slots[j].sets > usual[j] && (extra < 0 || t.slots[j].sets > t.slots[extra].sets)) extra = j;
      if (extra < 0) break;
      t.slots[extra].sets -= 1;
      trimmed.add(CATALOG_BY_ID.get(t.slots[extra].exercise_id)!.name);
    }
    const gaveWay = [
      ...(leftOut.length ? [`left out ${listed(leftOut)}`] : []),
      ...(trimmed.size ? [`dropped the extra priority set from ${listed([...trimmed])}`] : []),
    ];
    if (gaveWay.length) warnings.push(`${t.name}: to fit about ${minutes} minutes, ${gaveWay.join(", and ")}.`);
    if (estimateMinutes(t) > minutes) warnings.push(`${t.name} runs about ${estimateMinutes(t)} minutes, over your ${minutes}; shorten rests or ask for fewer exercises.`);
  }

  // A priority with no direct work: say why, and what still trains it. Its own slot was left out
  // (the cause that left it out), or the layout has no slot for it while something would fit (the
  // layout), or nothing in the catalog for it passes the filters (the first one that fails).
  const weekly = weeklyDirectSets(plan);
  for (const m of priorities) {
    if (weekly[m]) continue;
    const indirect = [...new Set(templates.flatMap((t) => t.slots).map((s) => CATALOG_BY_ID.get(s.exercise_id)!).filter((e) => e.secondary.includes(m)).map((e) => e.name))];
    const still = indirect.length ? `; it still gets indirect work from ${listed(indirect)}.` : ".";
    const forIt = CATALOG.filter((e) => e.primary.includes(m));
    const slot = slotLeftOut.get(m);
    const why = slot
      ? noneBecause(slot.cause, `${PATTERN_NAMES[slot.pattern]} exercise for it`)
      : forIt.some((e) => usable(e, input)) ? null : noneBecause(causeOf(forIt, input), "exercise for it");
    // The sentence goes on after the colon, so it starts lower-case and loses its full stop.
    warnings.push(
      why
        ? `Priority ${MUSCLE_NAMES[m]} has no direct work: ${why[0].toLowerCase()}${why.slice(1, -1)}${still}`
        : `Priority ${MUSCLE_NAMES[m]} has no direct exercise in this ${days}-day layout${still}`,
    );
  }

  return ok({ plan, weekly_direct_sets: weekly, estimated_minutes: templates.map(estimateMinutes), assumptions, warnings });
}

// ---------- custom (manual) plans ----------

/** A user's own plan: checked and annotated, never rewritten (manual mode, spec §06). */
export function customPlan(input: CustomPlanInput): Result<PlanReport> {
  const warnings: string[] = [];
  const unknown = input.templates.flatMap((t) => t.slots.map((s) => s.exercise_id)).filter((id) => !CATALOG_BY_ID.has(id));
  if (unknown.length) return fail("NOT_FOUND", "Unknown exercise_id in the plan; find each with exercise_search.", { unknown: [...new Set(unknown)] });
  const templates: PlanTemplate[] = input.templates.map((t) => ({
    name: t.name,
    slots: t.slots.map((s, i) => {
      const e = CATALOG_BY_ID.get(s.exercise_id)!;
      const role = i === 0 && slotClass(e.pattern, "main", e.primary[0]) === "main_compound" ? "main" : "accessory";
      const rest = s.rest_seconds ?? POLICIES.balanced_hypertrophy.prescription[slotClass(e.pattern, role, e.primary[0])].rest;
      if (s.rir_target === 0 && e.stability === "free" && e.technical_demand === "high")
        warnings.push(`${t.name}: taking ${e.name} to failure is risky without a spotter or safeties.`);
      return { exercise_id: e.id, role, sets: s.sets, rep_range: [...s.rep_range], rir_target: s.rir_target ?? null, rest_seconds: [...rest], note: s.note ?? null };
    }),
  }));
  const plan: Plan = {
    name: input.name,
    preset_id: "manual",
    policy_version: MANUAL_POLICY.version,
    days_per_week: input.days_per_week ?? templates.length,
    templates,
  };
  const weekly = weeklyDirectSets(plan);
  for (const [m, n] of Object.entries(weekly)) if (n! > 16) warnings.push(`${MUSCLE_NAMES[m as Muscle].replace(/^./, (c) => c.toUpperCase())} gets ${n} direct sets a week, above the 16 Lifters Ledger uses for generated plans. Your call.`);
  return ok({
    plan,
    weekly_direct_sets: weekly,
    estimated_minutes: templates.map(estimateMinutes),
    assumptions: ["Kept exactly as given. No weights are prescribed: each exercise starts from your own recent sets or a calibration."],
    warnings,
  });
}
