// The history card (training_summary, D-30): the figures the server sent, laid out. It only shows.
import type { TopSet } from "../../src/domain/training-summary";
import { isObject, still, type CardKind, type Row, type Shape } from "../card";
import { muscleName, setsLine } from "../format";

export type HistoryData = {
  timezone: string | null;
  /** The one lift the summary is about, or null for all training. */
  exercise_id: string | null;
  period: { from_date: string; to_date: string; weeks: number };
  /** Oldest first. With one lift, `workouts` counts only workouts containing it. */
  weeks: { from_date: string; to_date: string; workouts: number; direct_sets: Record<string, number> }[];
  /** One row per exercise and way it was loaded. `best` is null when no set could be ranked. */
  exercises: { exercise_id: string; exercise_name: string; load_basis: string; unit: "lb" | "kg" | null; work_sets: number; best: TopSet | null; by_week: (TopSet | null)[] }[];
  sessions: { started: number; finished_per_week?: number; by_status: { completed: number; partial: number } & Record<string, number> } | null;
  prescribed_vs_performed: { program_workouts?: number; work_sets_prescribed: number; work_sets_logged: number; workouts_short: number } | null;
};
export type HistoryModel = {
  kind: "history";
  title: string;
  tag: string;
  sub: string;
  facts: string[];
  rowsTitle: string | null;
  rows: Row[];
  more: string | null;
  /** `max` is the largest weekly count on the card: what a full-height bar stands for. */
  muscles: { caption: string; max: number; rows: { name: string; counts: number[] }[] } | null;
  empty: string | null;
};

const HISTORY_ROWS = 6;
/** Figures that say there is no number: drawn quieter than a number. */
export const HISTORY_NO_FIGURE: ReadonlySet<string> = new Set(["Not done", "Not ranked", "No set to rank"]);
const howMany = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * The card for training_summary (D-30): the figures the server sent, laid out. All training shows
 * each lift's best set and work sets per muscle by week; one lift shows its top set week by week.
 * A set that couldn't be ranked is "Not ranked", never a number.
 */
export function historyModel(data: HistoryData): HistoryModel {
  const { weeks, exercises } = data;
  const top = (e: HistoryData["exercises"][number], set: TopSet) => setsLine([{ reps: set.reps, load: { value: set.value, unit: e.unit, basis: e.load_basis } }]);
  const base = {
    kind: "history" as const,
    title: "Your training",
    tag: data.period.weeks === 1 ? "Last 7 days" : `Last ${data.period.weeks} weeks`,
    sub: `${data.period.from_date} to ${data.period.to_date}`,
    facts: [] as string[],
    rowsTitle: null,
    rows: [] as Row[],
    more: null,
    muscles: null,
    empty: null,
  };

  // `!= null`: a result without the field at all is all training, never one lift.
  if (data.exercise_id != null) {
    if (!exercises.length) return { ...base, empty: "No sets of that lift in these weeks." };
    const sets = exercises.reduce((n, e) => n + e.work_sets, 0);
    const workouts = weeks.reduce((n, w) => n + w.workouts, 0);
    return {
      ...base,
      title: exercises[0].exercise_name,
      facts: [`In ${howMany(workouts, "workout")} · ${howMany(sets, "work set")}`, ...exercises.flatMap((e) => (e.best ? [`Best: ${top(e, e.best)} on ${e.best.local_date}`] : []))],
      rowsTitle: "Top set each week",
      rows: weeks.map((w, i) => {
        // One line per way the lift was loaded that week; they are never compared with each other.
        const tops = exercises.flatMap((e) => (e.by_week[i] ? [top(e, e.by_week[i]!)] : []));
        // Done that week, but nothing to rank: work sets without a weight or reps, or only warm-ups
        // and sets not completed. The summary doesn't say which, so neither does the card.
        return { name: `${w.from_date} to ${w.to_date}`, figure: w.workouts === 0 ? "Not done" : (tops[0] ?? "No set to rank"), note: tops.length > 1 ? tops.slice(1).join(", ") : null };
      }),
    };
  }

  const facts: string[] = [];
  if (data.sessions) facts.push(`${howMany(data.sessions.started, "workout")} started, ${data.sessions.by_status.completed + data.sessions.by_status.partial} finished`);
  const pvp = data.prescribed_vs_performed;
  if (pvp) facts.push(`Program work: ${pvp.work_sets_logged} of ${pvp.work_sets_prescribed} planned sets${pvp.workouts_short ? `, ${howMany(pvp.workouts_short, "workout")} short` : ""}`);
  if (!exercises.length) return { ...base, facts, empty: "Nothing logged in these weeks." };

  const totals = new Map<string, number>();
  for (const w of weeks) for (const [m, n] of Object.entries(w.direct_sets)) totals.set(m, (totals.get(m) ?? 0) + n);
  const muscles = [...totals.keys()]
    .map((m) => ({ name: muscleName(m), total: totals.get(m)!, counts: weeks.map((w) => w.direct_sets[m] ?? 0) }))
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
    .map(({ name, counts }) => ({ name, counts }));
  const hidden = exercises.length - HISTORY_ROWS;
  return {
    ...base,
    facts,
    rowsTitle: "Best sets, most-trained lifts first",
    // The card orders them itself, so the title is true whatever order they arrived in.
    rows: [...exercises].sort((a, b) => b.work_sets - a.work_sets).slice(0, HISTORY_ROWS).map((e) => ({
      name: e.exercise_name,
      figure: e.best ? top(e, e.best) : "Not ranked",
      note: `${howMany(e.work_sets, "work set")}${e.best ? ` · best on ${e.best.local_date}` : ""}`,
    })),
    more: hidden > 0 ? `And ${howMany(hidden, "more lift")}. Ask your assistant about any one.` : null,
    muscles: muscles.length ? { caption: "Work sets per muscle, by week (oldest first)", max: Math.max(...muscles.flatMap((m) => m.counts)), rows: muscles } : null,
  };
}

const claims = (data: Shape) => !!data && isObject(data.period) && Array.isArray(data.weeks) && Array.isArray(data.exercises);
/** A training summary: every week and every figure must be there, or nothing is drawn. */
const readable = (data: Shape): data is HistoryData => {
  if (!data || !isObject(data.period) || !Array.isArray(data.weeks) || !Array.isArray(data.exercises)) return false;
  const n = data.weeks.length;
  const orNull = (v: unknown, type: string) => v === null || typeof v === type;
  const topSet = (t: unknown) => t === null || (isObject(t) && orNull(t.value, "number") && orNull(t.reps, "number") && typeof t.local_date === "string");
  const week = (w: unknown) => isObject(w) && typeof w.from_date === "string" && typeof w.to_date === "string" && typeof w.workouts === "number" && isObject(w.direct_sets) && Object.values(w.direct_sets).every((v) => typeof v === "number");
  const lift = (e: unknown) => isObject(e) && typeof e.exercise_name === "string" && typeof e.load_basis === "string" && orNull(e.unit, "string") && typeof e.work_sets === "number" && topSet(e.best) && Array.isArray(e.by_week) && e.by_week.length === n && e.by_week.every(topSet);
  const sessions = data.sessions == null || (isObject(data.sessions) && typeof data.sessions.started === "number" && isObject(data.sessions.by_status) && typeof data.sessions.by_status.completed === "number" && typeof data.sessions.by_status.partial === "number");
  const pvp = data.prescribed_vs_performed;
  const program = pvp == null || (isObject(pvp) && typeof pvp.work_sets_prescribed === "number" && typeof pvp.work_sets_logged === "number" && typeof pvp.workouts_short === "number");
  const period = data.period.weeks === n && n > 0 && typeof data.period.from_date === "string" && typeof data.period.to_date === "string";
  return period && orNull(data.exercise_id ?? null, "string") && data.weeks.every(week) && data.exercises.every(lift) && sessions && program;
};

export const history: CardKind<HistoryModel> = { kind: "history", claims, readable, open: (result) => (readable(result.data) ? still(historyModel(result.data)) : null) };
