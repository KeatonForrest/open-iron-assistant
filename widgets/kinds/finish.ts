// The finish card (workout_complete): the finished workout against its plan. It only shows.
import { isObject, still, type CardKind, type Envelope, type Shape } from "../card";

export type FinishData = {
  session_id: string;
  status: string;
  summary: {
    title: string;
    exercises: { exercise_name: string; work_sets_logged: number; sets_prescribed: number | null }[];
    against_program: { work_sets_logged: number; work_sets_prescribed: number } | null;
  };
  next_workout?: { name: string } | null;
};
/** A finished workout. It only shows: the outcome is the lifter's to state, in the chat. */
export type FinishModel = {
  kind: "finish";
  title: string;
  tag: "Completed" | "Partial" | "Stopped early";
  sub: string;
  /** `short` marks an exercise that ended under its target. */
  rows: { name: string; figure: string; short: boolean }[];
  /** Lifters Ledger's own warning about the finish, word for word. */
  notice: string | null;
  next: string | null;
};

const count = (n: number) => (n === 0 ? "No sets" : `${n} ${n === 1 ? "set" : "sets"}`);

/** The card for workout_complete. Every number is Lifters Ledger's; the card adds none up against a target. */
export function finishModel(envelope: Envelope<FinishData>): FinishModel {
  const { status, summary, next_workout } = envelope.data!;
  const against = summary.against_program;
  return {
    kind: "finish",
    title: summary.title,
    tag: status === "completed" ? "Completed" : status === "partial" ? "Partial" : "Stopped early",
    sub: against ? `${against.work_sets_logged} of ${against.work_sets_prescribed} planned sets` : count(summary.exercises.reduce((n, e) => n + e.work_sets_logged, 0)),
    rows: summary.exercises.map((e) => ({
      name: e.exercise_name,
      figure: e.sets_prescribed === null ? count(e.work_sets_logged) : e.work_sets_logged === 0 ? "Skipped" : `${e.work_sets_logged} of ${e.sets_prescribed} sets`,
      short: e.sets_prescribed !== null && e.work_sets_logged < e.sets_prescribed,
    })),
    notice: envelope.warnings?.[0] ?? null,
    next: next_workout ? `Next: ${next_workout.name}` : null,
  };
}

const claims = (data: Shape) => !!data && typeof data.ended_at === "string";
/** A finished workout: only a summary whose every row has its counts is drawn. */
const readable = (data: Shape): data is FinishData => {
  const row = (e: unknown) => isObject(e) && typeof e.exercise_name === "string" && typeof e.work_sets_logged === "number" && (e.sets_prescribed === null || typeof e.sets_prescribed === "number");
  const summary = data?.summary;
  return isObject(summary) && typeof summary.title === "string" && Array.isArray(summary.exercises) && summary.exercises.every(row);
};

export const finish: CardKind<FinishModel> = { kind: "finish", claims, readable, open: (result) => (readable(result.data) ? still(finishModel({ ...result, data: result.data })) : null) };
