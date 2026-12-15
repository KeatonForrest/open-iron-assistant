// A workout as the cards read it: its shape (only the fields a card reads) and the counting
// every card shares. Pure, no DOM.
import { isWarmup, type SetLike } from "./format";

export type Target = { sets: number; rep_range: [number, number]; rir_target: number | null };
export type StoredSet = SetLike & { completed?: boolean; ordinal?: number; set_id?: string };
export type Occurrence = {
  exercise_occurrence_id: string;
  exercise_name: string;
  ordinal?: number;
  sets: StoredSet[];
  prescribed?: (Target & { progress?: { work_sets_logged: number; sets_prescribed: number } }) | null;
  swapped_to?: string | null;
};
export type Session = { id: string; title: string | null; status: string; version: number; exercises: Occurrence[] };

/** The sets written on an exercise's line: everything stored except warm-ups and voided sets. */
export const work = (sets: readonly StoredSet[]) => sets.filter((s) => !s.voided && !isWarmup(s));
/**
 * How many sets count toward the target. Lifters Ledger decides that (completed work sets, summed
 * across a swap) and returns it; a card shows that number and never recounts. Unknown without it.
 */
export const counted = (e: Occurrence): number | null => e.prescribed?.progress?.work_sets_logged ?? null;
export const targetMet = (e: Occurrence) => { const n = counted(e); return !!e.prescribed && n !== null && n >= e.prescribed.sets; };
export const warmups = (sets: readonly StoredSet[]) => sets.filter((s) => !s.voided && isWarmup(s));
export const live = (session: Session) => session.exercises.filter((e) => !e.swapped_to);

export function sharedEffort(targets: readonly Target[]): number | null {
  const first = targets[0]?.rir_target;
  return first !== null && first !== undefined && targets.every((t) => t.rir_target === first) ? first : null;
}

/**
 * The newer of two reads of the same workout. Reads can land out of order (a host may send the
 * tool result again while a save is in flight); an older one must not roll the card back.
 */
export const latestSession = (shown: Session | null, read: Session | null): Session | null =>
  !read ? shown : shown && shown.id === read.id && shown.version > read.version ? shown : read;
