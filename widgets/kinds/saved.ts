// The saved card (workout_log_sets): what the call saved, the running total once the workout has
// been read back, and one button to log the same set again while that is unambiguous.
import { contextNote, isObject, UNREADABLE, type CardKind, type Envelope, type LiveCard, type Machinery, type Shape } from "../card";
import { loadText, setsLine, targetText, type Load } from "../format";
import { counted, latestSession, live, targetMet, warmups, work, type Occurrence, type Session, type StoredSet } from "../workout";

export type LoggedData = { session_id: string; version: number; groups: { exercise_occurrence_id: string; exercise_name: string; sets: StoredSet[] }[] };
export type SavedModel = {
  kind: "saved";
  workout: string | null;
  /** `scope` says so when the figure is the day's running total and holds more than this call saved. */
  groups: { name: string; figure: string; scope: "So far this workout" | null; note: string | null; progress: { logged: number; prescribed: number } | null }[];
  next: { name: string; target: string } | null;
  /** What this call saved ("Set saved", "3 sets saved"); the figures beneath are the running total. A correction says "Corrected". */
  headline: string;
  /** One tap to save the same set again. Present only when that is unambiguous and work remains. */
  repeat: { label: string; args: Record<string, unknown> } | null;
};

/**
 * The card for workout_log_sets. `logged` is what this call saved. `session`, when the card has
 * managed to read it, adds the running total, the progress against the target and what is next.
 */
export function savedModel(logged: LoggedData, session: Session | null): SavedModel {
  const current = session && session.id === logged.session_id ? session : null;
  const groups = logged.groups.map((group) => {
    const occurrence = current?.exercises.find((e) => e.exercise_occurrence_id === group.exercise_occurrence_id);
    const done = work(occurrence ? occurrence.sets : group.sets);
    const warm = warmups(occurrence ? occurrence.sets : group.sets);
    const shown = done.length ? done : warm;
    const savedHere = (done.length ? work(group.sets) : warmups(group.sets)).length;
    return {
      name: group.exercise_name,
      figure: setsLine(shown),
      scope: shown.length > savedHere ? ("So far this workout" as const) : null,
      note: done.length ? (warm.length ? `${warm.length === 1 ? "Warm-up" : "Warm-ups"} ${setsLine(warm)}` : null) : warm.length ? "Warm-up" : null,
      progress: occurrence?.prescribed && counted(occurrence) !== null ? { logged: counted(occurrence)!, prescribed: occurrence.prescribed.sets } : null,
    };
  });
  const savedCount = logged.groups.reduce((n, g) => n + g.sets.filter((s) => !s.voided).length, 0);

  let next: SavedModel["next"] = null;
  let repeat: SavedModel["repeat"] = null;
  if (current && current.status === "in_progress" && logged.groups.length === 1) {
    const group = logged.groups[0];
    const occurrence = current.exercises.find((e) => e.exercise_occurrence_id === group.exercise_occurrence_id);
    // The latest set as it is stored now: a correction or a void made in chat since this card was
    // drawn is respected. The receipt is only how the card knows which exercise it is about.
    const last = occurrence?.sets.filter((s) => !s.voided).reduce<StoredSet | undefined>((a, s) => (!a || (s.ordinal ?? 0) >= (a.ordinal ?? 0) ? s : a), undefined);
    const remaining = !occurrence?.prescribed ? 1 : counted(occurrence) === null ? 0 : occurrence.prescribed.sets - counted(occurrence)!;
    const loadKnown = !!last && (last.load.value !== null || last.load.basis === "bodyweight");
    // Not on an exercise that was swapped out: its weight doesn't carry over to a different lift.
    if (occurrence && !occurrence.swapped_to && last && loadKnown && last.set_type === "working" && last.completed === true && last.reps !== null && remaining > 0) {
      const load: Load = { value: last.load.value, unit: last.load.unit, basis: last.load.basis };
      repeat = {
        label: `Log ${loadText(load)} × ${last.reps} again`,
        // Weight and reps are copied. Effort (rir, rpe) is left out: the lifter hasn't stated it for this set.
        args: { session_id: current.id, expected_version: current.version, groups: [{ exercise_occurrence_id: occurrence.exercise_occurrence_id, sets: [{ set_type: "working", reps: last.reps, load, completed: true }] }] },
      };
    }
  }
  // "Next" appears only once every exercise this call logged has met its target.
  const loggedHere = (e: Occurrence) => logged.groups.some((g) => g.exercise_occurrence_id === e.exercise_occurrence_id);
  if (current && current.status === "in_progress" && !repeat && current.exercises.filter(loggedHere).length === logged.groups.length && current.exercises.filter(loggedHere).every(targetMet)) {
    const todo = live(current).find((e) => e.prescribed && counted(e) !== null && !targetMet(e) && !loggedHere(e));
    if (todo?.prescribed) next = { name: todo.exercise_name, target: targetText(todo.prescribed) };
  }
  return { kind: "saved", headline: savedCount === 1 ? "Set saved" : `${savedCount} sets saved`, workout: current?.title ?? null, groups, next, repeat };
}

const claims = (data: Shape) => !!data && Array.isArray(data.groups);
/** A save's answer whose every set has a load to show. One that hasn't is unreadable, never mistaken for today's workout. */
const readable = (data: Shape): data is LoggedData => {
  const drawable = (group: unknown) => isObject(group) && Array.isArray(group.sets) && group.sets.every((set) => isObject(set) && isObject(set.load));
  return !!data && Array.isArray(data.groups) && typeof data.session_id === "string" && data.groups.every(drawable);
};

function savedCard(first: LoggedData, { write, readSession, working, banner, wayOut, button, tell, announce, redraw, cardFor }: Machinery): LiveCard<SavedModel> {
  let logged = first;
  /** The workout behind the receipt, once it has been read. */
  let session: Session | null = null;
  let reading = false;

  /** Read the workout behind the receipt. Reads can land out of order; an older one never rolls the card back. */
  function read() {
    reading = true;
    void readSession(logged.session_id).then((s) => { session = latestSession(session, s); reading = false; redraw(); });
  }

  async function repeat(args: Record<string, unknown>) {
    const env = (await write("workout_log_sets", args, "Saving…", "Couldn't confirm the extra set. Try again: it won't save twice.", () => repeat(args))) as Envelope<LoggedData> | null;
    if (!env) return;
    if (cardFor(env) === "saved" && env.data) {
      logged = env.data;
      const fresh = await readSession(env.data.session_id);
      // If the re-read fails, the receipt still stands: show what it saved, without a running total.
      session = fresh;
      const group = env.data.groups[0];
      const set = group?.sets[0];
      if (group && set) {
        // The version comes from the workout as read back, never from the receipt: a retry that
        // replays an earlier save returns that save's version, which may no longer be current.
        tell(contextNote("set_logged", { session_id: env.data.session_id, version: fresh?.version ?? null, exercise_occurrence_id: group.exercise_occurrence_id, exercise_name: group.exercise_name, reps: set.reps, load: set.load }));
        const model = savedModel(env.data, fresh);
        announce(`${model.headline}. ${group.exercise_name}, ${model.groups[0]?.figure ?? ""}.`);
      }
    } else if (env.ok) {
      // Lifters Ledger said yes, but not with a receipt the card can read. The card keeps what it
      // showed, says so, and re-reads the workout, so the count is whatever is really stored.
      banner({ text: UNREADABLE });
      const fresh = await readSession(logged.session_id);
      if (fresh) session = fresh;
    } else if (env.error?.code === "VERSION_CONFLICT") {
      banner({ text: "The extra set was not saved: this workout changed since this card was drawn.", action: { label: "Refresh", run: refresh } });
    } else banner({ text: `The extra set was not saved. ${env.error?.message ?? ""}`.trim() });
  }

  async function refresh() {
    working("Refreshing…");
    const fresh = await readSession(logged.session_id);
    if (fresh) session = fresh;
    else banner({ text: "Couldn't read the workout. Check your signal.", action: { label: "Refresh", run: refresh } });
  }

  read();
  return {
    view() {
      const card = savedModel(logged, session);
      const again = card.repeat;
      return { card, button: wayOut() ?? (again ? button(again.label, () => repeat(again.args)) : null), reading };
    },
    again(result) {
      if (!readable(result.data)) return false;
      logged = result.data;
      read();
      return true;
    },
  };
}

export const saved: CardKind<SavedModel> = { kind: "saved", claims, readable, open: (result, shared) => (readable(result.data) ? savedCard(result.data, shared) : null) };
