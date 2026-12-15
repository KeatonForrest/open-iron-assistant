// What the lifter's past training adds up to (WP7, backlog E1, D-30). Pure: computed only from
// logged sets as they stand now (corrections applied, voided sets left out). Nothing is estimated:
// no one-rep maxes, no trends beyond what was logged, and sets are compared only when the same
// exercise was loaded the same way in the same unit.
import { exerciseById } from "./catalog";
import type { Muscle } from "./catalog/types";
import type { LoadBasis, SessionStatus, SetFacts, WeightUnit } from "./sets";
import { isWorkSet, shortfall, type Progress } from "./work-sets";

type LoggedSet = Pick<SetFacts, "set_type" | "completed" | "reps" | "load"> & { voided: boolean };
export type SummarySession = {
  local_date: string;
  status: SessionStatus;
  template_id: string | null;
  exercises: { exercise_id: string; exercise_name: string; sets: LoggedSet[]; prescribed?: { slot_id: string; sets: number; progress: Progress } | null }[];
};

export type Week = { from_date: string; to_date: string };
/** A set as the summary reports it: the weight as logged (null when it wasn't recorded) and the reps. */
export type TopSet = { value: number | null; reps: number | null; local_date: string };

export type ExerciseSummary = {
  exercise_id: string;
  exercise_name: string;
  load_basis: LoadBasis;
  unit: WeightUnit | null;
  work_sets: number;
  /**
   * The best work set in the window: heaviest (least help, for assistance), then most reps, then
   * first done; bodyweight sets by reps alone. Null when no set can be ranked: no weight recorded,
   * no reps (a timed hold), or a load of unknown basis.
   */
  best: TopSet | null;
  /** The same, week by week, oldest first; null for a week without such a set. */
  by_week: (TopSet | null)[];
};

export type TrainingSummary = {
  period: { from_date: string; to_date: string; weeks: number };
  /**
   * Oldest first. `workouts` counts every workout started in the week (with `exercise_id`, only
   * those with a logged, unvoided set of that lift). Direct sets count each work set once per primary muscle of its exercise.
   */
  weeks: (Week & { workouts: number; direct_sets: Partial<Record<Muscle, number>> })[];
  exercises: ExerciseSummary[];
  /** Completed sets that are not work (warm-ups, drops, …) by type; they count toward nothing above. */
  other_sets: Partial<Record<SetFacts["set_type"], number>>;
  /** Sets logged as not completed; they count toward nothing above. */
  not_completed_sets: number;
  /**
   * Every workout started in the window by status, and finished ones (completed or partial) per
   * week. How often the lifter trained, not adherence to a plan. Null for one lift (`exercise_id`).
   */
  sessions: { started: number; finished_per_week: number; by_status: Record<SessionStatus, number> } | null;
  /**
   * Finished program workouts only: what was prescribed against the work sets that met it (each slot
   * at most its target). Null with no finished program workout in the window, and for one lift.
   */
  prescribed_vs_performed: { program_workouts: number; work_sets_prescribed: number; work_sets_logged: number; workouts_short: number } | null;
};

const DAY = 86_400_000;
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

/** `count` seven-day weeks ending on `today` (the lifter's local date), oldest first. */
export function weeksEnding(today: string, count: number): Week[] {
  return Array.from({ length: count }, (_, i) => {
    const to = shift(today, -7 * (count - 1 - i));
    return { from_date: shift(to, -6), to_date: to };
  });
}

/**
 * Whether a set can be ranked at all. Bodyweight work by its reps; anything loaded by a recorded
 * weight. A load of unknown basis may not measure the same thing from one set to the next.
 */
const rankable = (set: TopSet, basis: LoadBasis) => (basis === "unknown" ? false : basis === "bodyweight" ? set.reps !== null : set.value !== null);

/** Whether `a` is a better set than `b`, both rankable, for one exercise loaded one way. */
function better(a: TopSet, b: TopSet, basis: LoadBasis): boolean {
  if (basis !== "bodyweight" && a.value !== b.value) return basis === "assistance" ? a.value! < b.value! : a.value! > b.value!;
  if (a.reps !== b.reps) return (a.reps ?? -1) > (b.reps ?? -1);
  return a.local_date < b.local_date;
}

/**
 * `oneLift`: the sessions hold only that exercise (the caller narrows the read), so whole-workout
 * figures (sessions, prescribed against performed) would be about other lifts too: they are null.
 */
export function summarize(sessions: readonly SummarySession[], weeks: readonly Week[], oneLift = false): TrainingSummary {
  const weekOf = (date: string) => weeks.findIndex((w) => w.from_date <= date && date <= w.to_date);
  const weekRows = weeks.map((w) => ({ ...w, workouts: 0, direct_sets: {} as Partial<Record<Muscle, number>> }));
  const exercises = new Map<string, ExerciseSummary>();
  const other_sets: TrainingSummary["other_sets"] = {};
  let not_completed_sets = 0;
  const by_status: Record<SessionStatus, number> = { in_progress: 0, completed: 0, partial: 0, abandoned: 0 };
  const pvp = { program_workouts: 0, work_sets_prescribed: 0, work_sets_logged: 0, workouts_short: 0 };

  for (const s of sessions) {
    const wi = weekOf(s.local_date);
    if (wi < 0) continue;
    // One lift: a workout holds it only if a set of it was logged and kept. Starting a program
    // workout makes an occurrence for every planned slot, so planned-but-skipped isn't enough.
    if (oneLift && !s.exercises.some((e) => e.sets.some((set) => !set.voided))) continue;
    const week = weekRows[wi];
    week.workouts++;
    by_status[s.status]++;

    for (const e of s.exercises) {
      const primary = exerciseById(e.exercise_id)?.primary ?? [];
      for (const set of e.sets) {
        if (set.voided) continue;
        if (!set.completed) {
          not_completed_sets++;
          continue;
        }
        if (!isWorkSet(set)) {
          other_sets[set.set_type] = (other_sets[set.set_type] ?? 0) + 1;
          continue;
        }
        for (const m of primary) week.direct_sets[m] = (week.direct_sets[m] ?? 0) + 1;

        const { basis, unit } = set.load;
        const key = `${e.exercise_id}|${basis}|${unit}`;
        let row = exercises.get(key);
        if (!row) {
          row = { exercise_id: e.exercise_id, exercise_name: e.exercise_name, load_basis: basis, unit, work_sets: 0, best: null, by_week: weeks.map(() => null) };
          exercises.set(key, row);
        }
        row.work_sets++;
        const top: TopSet = { value: set.load.value, reps: set.reps, local_date: s.local_date };
        if (!rankable(top, basis)) continue;
        if (!row.best || better(top, row.best, basis)) row.best = top;
        const wk = row.by_week[wi];
        if (!wk || better(top, wk, basis)) row.by_week[wi] = top;
      }
    }

    if (s.template_id && (s.status === "completed" || s.status === "partial")) {
      const short = shortfall(s.exercises);
      pvp.program_workouts++;
      pvp.work_sets_prescribed += short.work_sets_prescribed;
      pvp.work_sets_logged += short.work_sets_logged;
      if (short.slots_short > 0) pvp.workouts_short++;
    }
  }

  const started = weekRows.reduce((n, w) => n + w.workouts, 0);
  const finished = by_status.completed + by_status.partial;
  return {
    period: { from_date: weeks[0].from_date, to_date: weeks.at(-1)!.to_date, weeks: weeks.length },
    weeks: weekRows,
    exercises: [...exercises.values()].sort((a, b) => b.work_sets - a.work_sets || a.exercise_name.localeCompare(b.exercise_name)),
    other_sets,
    not_completed_sets,
    sessions: oneLift ? null : { started, finished_per_week: Math.round((finished / weeks.length) * 10) / 10, by_status },
    prescribed_vs_performed: oneLift || pvp.program_workouts === 0 ? null : pvp,
  };
}
