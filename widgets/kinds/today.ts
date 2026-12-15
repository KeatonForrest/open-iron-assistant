// Today's card (workout_get_next): the workout in progress if there is one, otherwise the next
// program workout with its Start button, or the setup checklist. It is also the card for any
// result no other kind claims.
import { contextNote, type CardKind, type Envelope, type LiveCard, type Machinery, type MessageModel, type Result, type Row } from "../card";
import { effortSentence, effortText, join, setsLine, targetText, type SetLike } from "../format";
import { counted, live, sharedEffort, work, type Session, type Target } from "../workout";

/** `last_sets` are the lifter's last work sets as the server gives them: reps and load, nothing else the card reads. */
type Start = { basis: string; message?: string; last_sets?: Pick<SetLike, "reps" | "load">[]; stated?: Pick<SetLike, "reps" | "load"> };
type Slot = Target & { exercise_name: string; start?: Start };
export type NextData = {
  open_sessions?: Session[];
  program?: { name: string } | null;
  next?: { template_id: string; name: string; position?: string; exercises: Slot[] } | null;
  /** Present while the lifter is still setting up: the ordered steps, each with its question. */
  setup?: { steps: { id?: string; label: string; status: string; question: string; optional?: boolean }[]; next?: string };
};
export type ListModel = {
  kind: "list";
  title: string;
  tag: string | null;
  sub: string | null;
  rows: Row[];
  /** Offered only for a program workout that hasn't been started. */
  start: { label: string; templateId: string } | null;
  fine: string | null;
};

function startNote(slot: Slot): string | null {
  if (slot.start?.basis === "your_history" && slot.start.last_sets?.length) return `Last time ${setsLine(slot.start.last_sets)}`;
  // The lifter's own stated number (D-31), shown as theirs: "You said", never "Last time".
  if (slot.start?.basis === "stated_reference" && slot.start.stated) return `You said ${setsLine([slot.start.stated])}`;
  // The server's advice is "about N reps with R left in reserve". Without a target effort the card
  // has no short form of its own, so it shows the server's words.
  if (slot.start?.basis === "calibrate")
    return slot.rir_target !== null ? `First time: about ${slot.rep_range[1]} reps with ${slot.rir_target === 0 ? "none" : slot.rir_target} in reserve` : (slot.start.message ?? null);
  return null;
}

/** A workout in progress: each exercise with how far along it is and what has been written down. */
export function sessionModel(session: Session, more = 0): ListModel {
  const exercises = live(session);
  const effort = sharedEffort(exercises.flatMap((e) => (e.prescribed ? [e.prescribed] : [])));
  return {
    kind: "list",
    title: session.title ?? "Workout",
    tag: session.status === "in_progress" ? "In progress" : session.status === "completed" ? "Completed" : session.status === "partial" ? "Partial" : session.status === "abandoned" ? "Stopped early" : null,
    sub: effort !== null && session.status === "in_progress" ? effortSentence(effort) : null,
    rows: exercises.map((e) => {
      const done = work(e.sets);
      const target = e.prescribed ?? null;
      const n = counted(e);
      return {
        name: e.exercise_name,
        figure: target && n !== null ? `${n} of ${target.sets}` : `${done.length} ${done.length === 1 ? "set" : "sets"}`,
        note: done.length ? setsLine(done) : target ? join(`Target ${targetText(target)}`, effort === null && target.rir_target !== null ? effortText(target.rir_target) : null) : null,
      };
    }),
    start: null,
    fine: more > 0 ? `${more} more ${more === 1 ? "workout is" : "workouts are"} also open.` : null,
  };
}

/**
 * A lifter who is still setting up: the steps as a checklist, with the question for the next one
 * only. The card asks nothing itself: the answer is typed in the chat. Null when there are no
 * steps it can read.
 */
function setupModel(setup: NextData["setup"]): ListModel | null {
  const steps = setup?.steps;
  const readable = (s: unknown) => s !== null && typeof s === "object" && (["label", "status", "question"] as const).every((k) => typeof (s as Record<string, unknown>)[k] === "string");
  if (!Array.isArray(steps) || steps.length === 0 || !steps.every(readable)) return null;
  // The step to ask about is Lifters Ledger's call (it skips an optional step the lifter moved past).
  const next = steps.find((s) => s.id !== undefined && s.id === setup?.next) ?? steps.find((s) => s.status !== "done");
  return {
    kind: "list",
    title: "Getting set up",
    tag: `${steps.filter((s) => s.status === "done").length} of ${steps.length} done`,
    sub: "Answer in the chat and your assistant saves each one.",
    rows: steps.map((s) => ({ name: s.label, figure: s.status === "done" ? "Done" : s.optional ? "Optional" : "To do", note: s === next ? s.question : null })),
    start: null,
    fine: null,
  };
}

/** The card for workout_get_next: an open workout if there is one, otherwise the next program workout. */
export function todayModel(envelope: Envelope<NextData>): ListModel | MessageModel {
  if (!envelope.ok || !envelope.data) return { kind: "message", title: "Not available", body: envelope.error?.message ?? "Lifters Ledger didn't return a workout." };
  const { open_sessions: open = [], next } = envelope.data;
  if (open.length > 0) return sessionModel(open[0], open.length - 1);
  if (!next) return setupModel(envelope.data.setup) ?? { kind: "message", title: "No program yet", body: "Tell your assistant what you want, for example: build me a 4-day program for size." };
  const effort = sharedEffort(next.exercises);
  return {
    kind: "list",
    title: next.name,
    tag: next.position ? `Workout ${next.position}` : null,
    sub: effort !== null ? effortSentence(effort) : null,
    rows: next.exercises.map((slot) => ({
      name: slot.exercise_name,
      figure: targetText(slot),
      // A first-time note already carries the effort; elsewhere it is added when exercises differ.
      note: join(startNote(slot), effort === null && slot.rir_target !== null && slot.start?.basis !== "calibrate" ? `Target ${effortText(slot.rir_target).toLowerCase()}` : null),
    })),
    start: { label: "Start workout", templateId: next.template_id },
    fine: null,
  };
}

/**
 * Today's card takes whatever no other kind claims, so nothing about the shape is checked here:
 * every field is optional, and todayModel reads each one as it finds it.
 */
const asNext = (result: Result): Envelope<NextData> => result as Envelope<NextData>;

function todayCard(first: Envelope<NextData>, { write, readSession, banner, wayOut, button, tell, announce }: Machinery): LiveCard<ListModel | MessageModel> {
  let list = todayModel(first);
  /** What a tap on this card has to say ("Started. …"), shown under the list. */
  let fine: string | null = null;

  async function start(templateId: string) {
    const env = (await write("workout_start", { template_id: templateId }, "Starting…", "Couldn't confirm the start. Try again: it won't start twice.", () => start(templateId))) as Envelope<{ session_id: string; version: number; title: string }> | null;
    if (!env) return;
    const openId = env.ok ? env.data?.session_id : env.error?.details?.session_id;
    const opened = typeof openId === "string" ? await readSession(openId) : null;
    if (opened) {
      // Either the workout this tap started, or the one already in progress that blocked it.
      list = sessionModel(opened);
      fine = env.ok ? "Started. Tell your assistant each set, for example: bench 185 for 8." : (env.error?.message ?? null);
      announce(env.ok ? `${opened.title ?? "Workout"} started.` : (env.error?.message ?? ""));
      if (env.ok) tell(contextNote("workout_started", { session_id: opened.id, version: opened.version, title: opened.title }));
    } else if (env.ok && env.data) {
      // Started, but not read back. A replayed receipt can carry an old version, so none is claimed.
      list = { kind: "message", title: `${env.data.title} started`, body: "Tell your assistant each set, for example: bench 185 for 8." };
      tell(contextNote("workout_started", { session_id: env.data.session_id, version: null, title: env.data.title }));
    } else banner({ text: env.error?.message ?? "The workout wasn't started." });
  }

  return {
    view() {
      if (list.kind === "message") return { card: list, button: null };
      const begin = list.start;
      return { card: { ...list, fine: fine ?? list.fine }, button: wayOut() ?? (begin ? button(begin.label, () => start(begin.templateId)) : null) };
    },
    // Delivered again: the list is redrawn from the result, and what a tap said or couldn't confirm stays.
    again(result) {
      list = todayModel(asNext(result));
      return true;
    },
  };
}

/** Listed last in model.ts: it claims every result the other kinds leave. */
export const today: CardKind<ListModel | MessageModel> = { kind: "today", claims: () => true, readable: () => true, open: (result, shared) => todayCard(asNext(result), shared) };
