// The corrected card (workout_correct_set): the saved card's layout under a "Corrected" headline,
// with the exercise's line as it now stands once the workout has been read back. It has no button.
import { isObject, type CardKind, type LiveCard, type Machinery, type Shape } from "../card";
import { setsLine } from "../format";
import { counted, latestSession, warmups, work, type Session, type StoredSet } from "../workout";
import type { SavedModel } from "./saved";

export type CorrectedData = {
  session_id: string;
  version: number;
  set: StoredSet & { revision: number };
  exercise_occurrence_id?: string;
  exercise_name?: string;
};

/**
 * The card for workout_correct_set: the saved card with a "Corrected" headline. With the workout
 * read back it shows the exercise's line as it now stands; without, the corrected set alone.
 */
export function correctedModel(data: CorrectedData, session: Session | null): SavedModel {
  const current = session && session.id === data.session_id ? session : null;
  const occurrence = current?.exercises.find((e) => e.exercise_occurrence_id === data.exercise_occurrence_id || e.sets.some((s) => s.set_id !== undefined && s.set_id === data.set.set_id));
  const removed = data.set.voided === true;
  const one = removed ? "Removed" : setsLine([data.set]);
  const shown = occurrence ? (work(occurrence.sets).length ? work(occurrence.sets) : warmups(occurrence.sets)) : null;
  const ordinal = data.set.ordinal;
  return {
    kind: "saved",
    workout: current?.title ?? null,
    headline: removed ? "Set removed" : `Corrected · revision ${data.set.revision}`,
    groups: [{
      name: occurrence?.exercise_name ?? data.exercise_name ?? "Set",
      figure: shown ? (shown.length ? setsLine(shown) : "No sets left") : one,
      scope: null,
      note: shown && ordinal !== undefined ? (removed ? `Set ${ordinal} removed` : `Set ${ordinal} is now ${one}`) : null,
      progress: occurrence?.prescribed && counted(occurrence) !== null ? { logged: counted(occurrence)!, prescribed: occurrence.prescribed.sets } : null,
    }],
    next: null,
    repeat: null,
  };
}

const claims = (data: Shape) => !!data && "set" in data;
const readable = (data: Shape): data is CorrectedData => !!data && typeof data.session_id === "string" && isObject(data.set) && isObject(data.set.load) && typeof data.set.revision === "number";

function correctedCard(first: CorrectedData, { readSession, wayOut, redraw }: Machinery): LiveCard<SavedModel> {
  let corrected = first;
  let session: Session | null = null;
  let reading = false;

  /** Read the workout behind the receipt. Reads can land out of order; an older one never rolls the card back. */
  function read() {
    reading = true;
    void readSession(corrected.session_id).then((s) => { session = latestSession(session, s); reading = false; redraw(); });
  }

  read();
  return {
    view: () => ({ card: correctedModel(corrected, session), button: wayOut(), reading }),
    again(result) {
      if (!readable(result.data)) return false;
      corrected = result.data;
      read();
      return true;
    },
  };
}

export const corrected: CardKind<SavedModel> = { kind: "corrected", claims, readable, open: (result, shared) => (readable(result.data) ? correctedCard(result.data, shared) : null) };
