// What counts toward a prescription (GLOSSARY: "Work set"). One rule, used wherever logged sets
// are compared with a target: progress on a slot, the note when a workout is finished short, and
// the last performance that start guidance is built from.
import type { SET_TYPES, SetFacts } from "./sets";

/** The set types that are work. Warm-ups, drop sets, myo-reps, clusters and sets of unknown type are not. */
export const WORK_SET_TYPES = ["working", "top", "backoff", "amrap", "failure"] as const satisfies readonly (typeof SET_TYPES)[number][];

type Logged = Pick<SetFacts, "set_type" | "completed" | "reps"> & { voided: boolean };

/**
 * A set that counts: of a work type, completed, and not voided. Queries that select work sets in
 * SQL (lastPerformance in storage/programs.ts) apply the same three conditions.
 */
export const isWorkSet = (set: Logged): boolean => !set.voided && set.completed && (WORK_SET_TYPES as readonly string[]).includes(set.set_type);

export type Progress = { work_sets_logged: number; sets_prescribed: number; below_rep_range: number; above_rep_range: number };

/** How the sets logged for a slot compare with its target. A set whose reps are unknown is work, but is in neither tail. */
export function progressAgainst(target: { sets: number; rep_range: [number, number] }, logged: readonly Logged[]): Progress {
  const work = logged.filter(isWorkSet);
  return {
    work_sets_logged: work.length,
    sets_prescribed: target.sets,
    below_rep_range: work.filter((s) => s.reps !== null && s.reps < target.rep_range[0]).length,
    above_rep_range: work.filter((s) => s.reps !== null && s.reps > target.rep_range[1]).length,
  };
}

/**
 * How far a finished program workout fell short of what it prescribed, slot by slot. Work beyond a
 * slot's target doesn't make up for another slot, and a slot filled by a swap is counted once.
 */
export function shortfall(exercises: readonly { prescribed?: { slot_id: string; sets: number; progress: Progress } | null }[]) {
  const seen = new Set<string>();
  let short = 0, logged = 0, prescribed = 0;
  for (const { prescribed: p } of exercises) {
    if (!p || seen.has(p.slot_id)) continue;
    seen.add(p.slot_id);
    logged += Math.min(p.progress.work_sets_logged, p.sets);
    prescribed += p.sets;
    if (p.progress.work_sets_logged < p.sets) short++;
  }
  return { slots_short: short, work_sets_logged: logged, work_sets_prescribed: prescribed };
}

export type FinishSummary = {
  title: string;
  /** Each exercise still in the workout (one swapped out is counted on its replacement). */
  exercises: { exercise_name: string; work_sets_logged: number; sets_prescribed: number | null }[];
  /** Against the program, slot by slot, as `shortfall` counts it. Null for a workout with no targets. */
  against_program: { work_sets_logged: number; work_sets_prescribed: number; exercises_short: number } | null;
};

/** What a finished workout added up to: work sets per exercise, against its target where it has one. */
export function finishSummary(session: {
  title: string;
  exercises: readonly { exercise_name: string; sets: readonly Logged[]; prescribed?: { slot_id: string; sets: number; progress: Progress } | null; swapped_to?: string | null }[];
}): FinishSummary {
  const live = session.exercises.filter((e) => !e.swapped_to);
  const short = shortfall(live);
  return {
    title: session.title,
    exercises: live.map((e) => ({
      exercise_name: e.exercise_name,
      work_sets_logged: e.prescribed ? e.prescribed.progress.work_sets_logged : e.sets.filter(isWorkSet).length,
      sets_prescribed: e.prescribed?.sets ?? null,
    })),
    against_program: live.some((e) => e.prescribed)
      ? { work_sets_logged: short.work_sets_logged, work_sets_prescribed: short.work_sets_prescribed, exercises_short: short.slots_short }
      : null,
  };
}
