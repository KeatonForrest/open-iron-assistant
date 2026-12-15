// How to pick a starting weight (D-16, D-31): the lifter's own last work sets of this exact
// exercise; failing that, what they said they lift for it; failing that, a calibration
// instruction. Never an invented number. Milestone D's progression output will take over from
// here; this stays its fallback when there is no comparable history.
import type { Load } from "../sets";

export type LastPerformance = { local_date: string; sets: { reps: number | null; load: Load; rir: number | null }[] };
export type StartTarget = { rep_range: [number, number]; rir_target: number | null };
/** What the lifter says they currently lift for an exercise (GLOSSARY: stated reference). Their statement, never a set. */
export type StatedReference = { reps: number; load: Load; performed_on: string | null; stated_at: string; source: "lifter_stated" };

const setText = (s: { reps: number | null; load: Load }) =>
  s.load.value === null ? `${s.reps ?? "?"} reps` : `${s.load.value} ${s.load.unit ?? ""}${s.load.basis === "per_hand" ? " each" : s.load.basis === "assistance" ? " assistance" : ""} × ${s.reps ?? "?"}`.replace("  ", " ");

export function startGuidance(target: StartTarget, last: LastPerformance | undefined, stated: StatedReference | undefined) {
  if (last) {
    const fmt = last.sets.map(setText).join(", ");
    return { basis: "your_history" as const, last_date: last.local_date, last_sets: last.sets, message: `Last time (${last.local_date}): ${fmt}. If that felt like the target effort, start there.` };
  }
  if (stated) {
    const [low, high] = target.rep_range;
    const range = low === high ? `${low}` : `${low}–${high}`;
    const said = `${stated.load.value === null ? `${stated.reps} reps at bodyweight` : setText(stated)}${stated.performed_on ? ` (${stated.performed_on})` : ""}`;
    // Which way to adjust, never by how much: Lifters Ledger adds no number of its own.
    const adjust =
      stated.load.value === null || (stated.reps >= low && stated.reps <= high) ? "Start near there and adjust."
      : stated.reps < low ? `That was for fewer reps than today's ${range}, so start lighter and work up.`
      : `That was for more reps than today's ${range}, so there may be room to go heavier: work up to it.`;
    return { basis: "stated_reference" as const, stated, message: `You said about ${said}. ${adjust} What you log takes over from there.` };
  }
  return {
    basis: "calibrate" as const,
    message: `No history on this lift: ramp up with warm-ups and pick a weight you could lift for about ${target.rep_range[1]} reps with ${target.rir_target ?? 2} left in reserve. Lifters Ledger uses what you log as next time's starting point.`,
  };
}
export type StartGuidance = ReturnType<typeof startGuidance>;
