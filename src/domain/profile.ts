// The lifter's stated preferences (GLOSSARY: profile, goal). One schema is the source of truth for
// what profile_update accepts, what storage keeps, and what tools read back (architecture review R6).
import { z } from "zod";
import { EQUIPMENT_PRESETS } from "./catalog";
import { EQUIPMENT, IMPLEMENT_KINDS } from "./catalog/types";

/** What the lifter is training for. Programs and substitutions both speak this vocabulary. */
export const TRAINING_GOALS = ["hypertrophy", "strength", "general"] as const;
export type TrainingGoal = (typeof TRAINING_GOALS)[number];

/** Words profile_update accepted before R6; still accepted and stored in today's vocabulary. */
const LEGACY_GOALS = { general_strength: "strength", manual: "general" } as const satisfies Record<string, TrainingGoal>;
export const GOAL_INPUTS = [...TRAINING_GOALS, ...(Object.keys(LEGACY_GOALS) as (keyof typeof LEGACY_GOALS)[])] as const;
export const normalizeGoal = (g: (typeof GOAL_INPUTS)[number]): TrainingGoal => (g in LEGACY_GOALS ? LEGACY_GOALS[g as keyof typeof LEGACY_GOALS] : (g as TrainingGoal));

export const EXPERIENCE_LEVELS = ["unknown", "beginner", "intermediate", "advanced"] as const;
export type Experience = (typeof EXPERIENCE_LEVELS)[number];

export const equipmentItemSchema = z.enum([...EQUIPMENT, ...(Object.keys(EQUIPMENT_PRESETS) as (keyof typeof EQUIPMENT_PRESETS)[])]);

const fields = {
  equipment: z.array(equipmentItemSchema).max(100),
  excluded_exercises: z.array(z.string().min(1).max(128)).max(100),
  goal: z.enum(TRAINING_GOALS),
  experience: z.enum(EXPERIENCE_LEVELS),
  /** Kinds of equipment the lifter would rather use; a generated program takes one wherever it fits (D-40). */
  preferred_implements: z.array(z.enum(IMPLEMENT_KINDS)).max(IMPLEMENT_KINDS.length),
};
export type Preferences = { [K in keyof typeof fields]?: z.infer<(typeof fields)[K]> };

/**
 * Stored preferences, read defensively: each known field is kept only if it is valid today (a
 * legacy goal is translated), and anything else is dropped rather than trusted or thrown on.
 */
export function parsePreferences(raw: unknown): Preferences {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out: Preferences = {};
  const goal = typeof obj.goal === "string" && obj.goal in LEGACY_GOALS ? LEGACY_GOALS[obj.goal as keyof typeof LEGACY_GOALS] : obj.goal;
  for (const [key, value] of [["equipment", obj.equipment], ["excluded_exercises", obj.excluded_exercises], ["goal", goal], ["experience", obj.experience], ["preferred_implements", obj.preferred_implements]] as const) {
    const parsed = fields[key].safeParse(value);
    if (parsed.success) (out as Record<string, unknown>)[key] = parsed.data;
  }
  return out;
}

// ---------- What a new lifter still has to set up (D-29) ----------

/** What the lifter has stated so far, as far as setup looks at it. */
type Stated = { weight_unit: string | null; timezone: string | null; preferences: Preferences };

const stated = (p: Stated) => ({
  weight_unit: p.weight_unit !== null,
  timezone: p.timezone !== null,
  // An empty list is an answer (bodyweight only); only "never said" is a gap.
  equipment: p.preferences.equipment !== undefined,
  // "unknown" is an answer too: the lifter was asked and didn't say.
  experience: p.preferences.experience !== undefined,
  goal: p.preferences.goal !== undefined,
});

/** Profile fields the lifter hasn't stated, in the order to ask for them. */
export const missingFields = (p: Stated): string[] => Object.entries(stated(p)).filter(([, known]) => !known).map(([field]) => field);

const STEPS = [
  { id: "weight_unit", label: "Units", question: "Do you lift in lb or kg?" },
  { id: "timezone", label: "Timezone", question: "Which timezone are you in?" },
  { id: "equipment", label: "Equipment", question: "Where do you train: a full commercial gym, a home barbell setup, dumbbells and a bench, or bodyweight only?" },
  { id: "experience", label: "Experience", question: "How long have you been training consistently?", optional: true },
  { id: "goal", label: "Goal", question: "What are you training for: size, strength or general fitness?", optional: true },
  { id: "program", label: "Program", question: "How many days a week can you train, and about how long each time? Lifters Ledger will draft a program for you to review." },
  { id: "starting_weights", label: "Starting weights", question: "Do you know roughly what you lift on your main lifts? A recent weight and reps for each is enough; skip any you're not sure of.", optional: true },
  { id: "first_workout", label: "First workout", question: "Ready to train? Ask what to lift today." },
] as const;
export type SetupStep = { id: (typeof STEPS)[number]["id"]; label: string; status: "done" | "needed"; optional?: true; question: string };
export type Setup = { steps: SetupStep[]; next: SetupStep["id"]; how: string };

/** For the assistant. The questions themselves stay in words a lifter can read. */
const SETUP_HOW =
  "This lifter is still setting up. Ask the needed steps in order, one short message at a time; steps that go together (unit and timezone, experience and goal) can share one. " +
  "Save each answer with profile_update before the next question and never guess one. A step marked optional can be skipped if the lifter prefers; next already skips one they moved past. " +
  "For the program step, draft a program with program_preview from their answer and show it before activating. " +
  "For starting weights, ask about the first exercise or two of each workout in the program and save each answer with reference_set; skip what the lifter doesn't know.";

/**
 * The ordered steps from a new account to a finished first workout, or null once the lifter is set
 * up: a program is active and a workout is finished. That alone closes setup, whatever the profile
 * never recorded (equipment can be given to a preview without being saved, a set can carry its
 * own unit): a lifter who is training is never led as if they were new. What the profile lacks
 * stays in `missing`.
 */
export function setupState(profile: Stated, has: { hasProgram: boolean; hasStatedReference: boolean; hasFinishedWorkout: boolean }): Setup | null {
  const done: Record<SetupStep["id"], boolean> = { ...stated(profile), program: has.hasProgram, starting_weights: has.hasStatedReference, first_workout: has.hasFinishedWorkout };
  const steps: SetupStep[] = STEPS.map((step) => ({ ...step, status: done[step.id] ? "done" : "needed" }));
  if (has.hasProgram && has.hasFinishedWorkout) return null;
  // The next thing to ask: the first open step, skipping an optional one the lifter has moved
  // past (a later step is done). Nothing records "skipped", so this is what stops the re-asking.
  const next = steps.find((s, i) => s.status === "needed" && !(s.optional && steps.slice(i + 1).some((later) => later.status === "done")));
  if (!next) return null;
  return { steps, next: next.id, how: SETUP_HOW };
}
