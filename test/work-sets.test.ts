// What counts toward a prescription (GLOSSARY: "Work set"). Expected values come from the
// glossary's definition, not from the list in the code.
import { describe, expect, it } from "vitest";
import { SET_TYPES } from "../src/domain/sets";
import { isWorkSet, progressAgainst, shortfall } from "../src/domain/work-sets";

const set = (set_type: (typeof SET_TYPES)[number], reps: number | null = 8, extra: { completed?: boolean; voided?: boolean } = {}) => ({ set_type, reps, completed: true, voided: false, ...extra });

describe("which sets are work", () => {
  it("counts working, top, back-off, AMRAP and failure sets, and no other type", () => {
    const work = ["working", "top", "backoff", "amrap", "failure"];
    const not = ["warmup", "drop", "myorep", "cluster", "unknown"];
    expect([...work, ...not].sort()).toEqual([...SET_TYPES].sort()); // every type is decided here, including any added later
    expect(SET_TYPES.filter((t) => isWorkSet(set(t)))).toEqual(SET_TYPES.filter((t) => work.includes(t)));
  });
  it("doesn't count a set that wasn't completed or was voided", () => {
    expect(isWorkSet(set("working"))).toBe(true);
    expect(isWorkSet(set("working", 8, { completed: false }))).toBe(false);
    expect(isWorkSet(set("working", 8, { voided: true }))).toBe(false);
  });
});

describe("progress against a target", () => {
  const target = { sets: 3, rep_range: [6, 10] as [number, number] };
  it("counts work sets and how many fell outside the rep range", () => {
    const logged = [set("warmup", 5), set("working", 11), set("working", 10), set("working", 6), set("working", 5), set("drop", 20)];
    expect(progressAgainst(target, logged)).toEqual({ work_sets_logged: 4, sets_prescribed: 3, below_rep_range: 1, above_rep_range: 1 });
  });
  it("counts a set with unknown reps as work, but in neither tail", () => {
    expect(progressAgainst(target, [set("working", null)])).toEqual({ work_sets_logged: 1, sets_prescribed: 3, below_rep_range: 0, above_rep_range: 0 });
  });
  it("is zero, not unknown, when nothing has been logged", () => {
    expect(progressAgainst(target, [])).toEqual({ work_sets_logged: 0, sets_prescribed: 3, below_rep_range: 0, above_rep_range: 0 });
  });
});

describe("how far a finished workout fell short", () => {
  const slot = (slot_id: string, sets: number, done: number) => ({ prescribed: { slot_id, sets, progress: { work_sets_logged: done, sets_prescribed: sets, below_rep_range: 0, above_rep_range: 0 } } });
  it("is counted slot by slot: extra sets on one exercise don't make up for another", () => {
    expect(shortfall([slot("a", 3, 5), slot("b", 3, 1)])).toEqual({ slots_short: 1, work_sets_logged: 4, work_sets_prescribed: 6 });
  });
  it("counts a slot once when a swap gave it two exercises, and ignores exercises with no target", () => {
    // After a swap both occurrences carry the slot's combined progress.
    expect(shortfall([slot("a", 3, 3), slot("a", 3, 3), { prescribed: null }, {}])).toEqual({ slots_short: 0, work_sets_logged: 3, work_sets_prescribed: 3 });
  });
});
