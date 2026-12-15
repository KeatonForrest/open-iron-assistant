// How a card writes training down. Pure text formatting, no DOM, so it is tested in CI.
// The rule throughout: show what Lifters Ledger stored, and show "?" for what it doesn't know.
import { MUSCLE_NAMES } from "../src/domain/catalog/names";
import type { Muscle } from "../src/domain/catalog/types";

export type Load = { value: number | null; unit: "lb" | "kg" | null; basis: string };
export type SetLike = { reps: number | null; load: Load; set_type?: string; duration_seconds?: number | null; voided?: boolean };

const num = (n: number) => String(Math.round(n * 100) / 100);

/** "185 lb", "60 lb each", "+25 lb", "40 lb assist", "Bodyweight"; "?" when the weight is unknown. */
export function loadText(load: Load): string {
  if (load.value === null) return load.basis === "bodyweight" ? "Bodyweight" : "?";
  const amount = `${num(load.value)}${load.unit ? ` ${load.unit}` : ""}`;
  if (load.basis === "per_hand") return `${amount} each`;
  if (load.basis === "per_side") return `${amount} a side`;
  if (load.basis === "added_to_bodyweight") return `+${amount}`;
  if (load.basis === "assistance") return `${amount} assist`;
  return amount;
}

/** What was done in one set: reps, or a duration for timed work, or "?". */
const doneText = (set: SetLike) => (set.reps !== null ? String(set.reps) : set.duration_seconds ? `${set.duration_seconds} s` : "?");

/**
 * The ledger line. One weight for every set is written once, the way a lifter writes it in a
 * notebook: "185 lb × 8 · 8 · 7". Mixed weights are written out: "185 lb × 8, 195 lb × 5".
 */
export function setsLine(sets: readonly SetLike[]): string {
  const live = sets.filter((s) => !s.voided);
  if (live.length === 0) return "";
  const loads = live.map((s) => loadText(s.load));
  if (loads.every((l) => l === loads[0])) return `${loads[0]} × ${live.map(doneText).join(" · ")}`;
  return live.map((s, i) => `${loads[i]} × ${doneText(s)}`).join(", ");
}

export const isWarmup = (set: SetLike) => set.set_type === "warmup";

/** "3 × 6–10", or "3 × 8" when the range is a single number. */
export function targetText(target: { sets: number; rep_range: readonly [number, number] }): string {
  const [low, high] = target.rep_range;
  return `${target.sets} × ${low === high ? low : `${low}–${high}`}`;
}

/** Effort in plain words, where the data says rir_target. */
export function effortText(rir: number): string {
  if (rir === 0) return "No reps in reserve";
  return `${num(rir)} ${rir === 1 ? "rep" : "reps"} in reserve`;
}

export function effortSentence(rir: number): string {
  if (rir === 0) return "No reps in reserve: each set goes to your last good rep.";
  return `Stop each set with ${num(rir)} ${rir === 1 ? "rep" : "reps"} in reserve.`;
}

/** The parts that are there, joined the way a card's small print reads. */
export const join = (...parts: (string | null)[]) => parts.filter(Boolean).join(" · ") || null;

/** A muscle as a lifter reads it, from the server's names (D-34): "upper_back" is "Upper back". An id this build doesn't know is shown in words rather than dropped. */
export const muscleName = (id: string) => { const words = MUSCLE_NAMES[id as Muscle] ?? id.replace(/_/g, " "); return words.charAt(0).toUpperCase() + words.slice(1); };
