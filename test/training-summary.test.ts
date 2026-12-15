// training_summary (WP7, D-30): what past training adds up to. Every expected number below is
// derived from the sets this test logs, never read back from the code under test.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { UserId } from "../src/domain/result";
import { sessionsBetween } from "../src/storage/workouts";
import { exerciseById } from "../src/domain/catalog";
import { weeksEnding } from "../src/domain/training-summary";
import { agreeToProgram, connect, lb, newUser, op, working } from "./mcp-client";

// Noon in Los Angeles on each local date.
const at = (date: string) => `${date}T20:00:00.000Z`;
const TODAY = "2026-11-29";

async function lifter() {
  const userId = await newUser(at("2026-10-01"));
  let clock = at(TODAY);
  const c = await connect(userId, () => clock);
  await c.call("profile_update", { patch: { weight_unit: "lb", timezone: "America/Los_Angeles" }, expected_version: 1, operation_id: op() });
  /** One ad hoc workout on `date`: log each group, then finish it. Returns the logged sets by exercise. */
  const workout = async (date: string, groups: { exercise_id: string; sets: object[] }[], outcome = "completed") => {
    clock = at(date);
    const s = await c.call("workout_start", { ad_hoc_label: `Workout ${date}`, operation_id: op() });
    const logged = await c.call("workout_log_sets", { session_id: s.data.session_id, expected_version: s.data.version, operation_id: op(), groups });
    expect(logged.ok, JSON.stringify(logged.error)).toBe(true);
    const done = await c.call("workout_complete", { session_id: s.data.session_id, expected_version: logged.data.version, operation_id: op(), outcome });
    expect(done.ok).toBe(true);
    clock = at(TODAY);
    return { session_id: s.data.session_id as string, version: done.data.version as number, groups: logged.data.groups as { exercise_id: string; sets: { set_id: string; revision: number }[] }[] };
  };
  const setClock = (date: string) => (clock = at(date));
  return { ...c, userId, workout, setClock };
}

const warmup = (reps: number, load: object) => ({ set_type: "warmup", reps, load, completed: true });
const bodyweight = (reps: number) => working(reps, { value: null, unit: null, basis: "bodyweight" });

describe("training_summary", () => {
  it("weeks are seven days ending today, oldest first", () => {
    expect(weeksEnding("2026-11-29", 2)).toEqual([
      { from_date: "2026-11-16", to_date: "2026-11-22" },
      { from_date: "2026-11-23", to_date: "2026-11-29" },
    ]);
    expect(weeksEnding("2026-03-03", 1)).toEqual([{ from_date: "2026-02-25", to_date: "2026-03-03" }]);
  });

  it("adds up logged work: corrections applied, voided and non-work sets kept apart, nothing outside the period", async () => {
    const u = await lifter();
    // Outside the four weeks: must not count.
    await u.workout("2026-10-20", [{ exercise_id: "ex_bb_bench", sets: [working(1, lb(315))] }]);
    // Week 2 of 4.
    // Week 2 of 4, also: a work set with no weight recorded (counted, never a best) and one not completed (counts toward nothing).
    await u.workout("2026-11-10", [{ exercise_id: "ex_bb_bench", sets: [warmup(10, lb(95)), working(8, lb(185)), working(7, lb(185)), working(12, lb(null)), { ...working(4, lb(225)), completed: false }] }]);
    // Week 4 of 4: one set corrected from 190 to 200 lb, which makes it the best; one voided.
    const w4 = await u.workout("2026-11-24", [
      { exercise_id: "ex_bb_bench", sets: [working(6, lb(195)), working(5, lb(190)), working(3, lb(205))] },
      { exercise_id: "ex_pull_up", sets: [bodyweight(10), bodyweight(12)] },
    ], "partial");
    const bench = w4.groups.find((g) => g.exercise_id === "ex_bb_bench")!;
    const fixed = await u.call("workout_correct_set", { session_id: w4.session_id, set_id: bench.sets[1].set_id, expected_version: w4.version, expected_set_revision: 1, operation_id: op(), patch: { load: lb(200) } });
    expect(fixed.ok).toBe(true);
    expect((await u.call("workout_correct_set", { session_id: w4.session_id, set_id: bench.sets[2].set_id, expected_version: fixed.data.version, expected_set_revision: 1, operation_id: op(), void: true })).ok).toBe(true);

    const r = await u.call("training_summary", {});
    expect(r.ok).toBe(true);
    const d = r.data;
    expect(d.timezone).toBe("America/Los_Angeles");
    expect(d.period).toEqual({ from_date: "2026-11-02", to_date: "2026-11-29", weeks: 4 });
    expect(d.weeks.map((w: { workouts: number }) => w.workouts)).toEqual([0, 1, 0, 1]);

    // Bench work sets: three in week 2 (the 225 wasn't completed); in week 4, 195x6 and the corrected 200x5 (the 205 was voided).
    const benchRow = d.exercises.find((e: { exercise_id: string }) => e.exercise_id === "ex_bb_bench");
    expect(benchRow).toMatchObject({ load_basis: "total_external", unit: "lb", work_sets: 5, best: { value: 200, reps: 5, local_date: "2026-11-24" } });
    expect(benchRow!.by_week).toEqual([null, { value: 185, reps: 8, local_date: "2026-11-10" }, null, { value: 200, reps: 5, local_date: "2026-11-24" }]);
    expect(d.not_completed_sets).toBe(1);

    // Bodyweight: no weight expected, so the best is the most reps.
    const pull = d.exercises.find((e: { exercise_id: string }) => e.exercise_id === "ex_pull_up");
    expect(pull).toMatchObject({ load_basis: "bodyweight", work_sets: 2, best: { value: null, reps: 12 } });

    // Direct sets: each work set once per primary muscle of its exercise.
    for (const m of exerciseById("ex_bb_bench")!.primary) {
      expect(d.weeks[1].direct_sets[m], m).toBe(3);
      expect(d.weeks[3].direct_sets[m] ?? 0, m).toBe(2 + (exerciseById("ex_pull_up")!.primary.includes(m) ? 2 : 0));
    }
    for (const m of exerciseById("ex_pull_up")!.primary) expect(d.weeks[3].direct_sets[m], m).toBeGreaterThanOrEqual(2);
    // Secondary muscles get no direct sets.
    for (const m of exerciseById("ex_bb_bench")!.secondary) expect(d.weeks[1].direct_sets[m], m).toBeUndefined();

    expect(d.other_sets).toEqual({ warmup: 1 });
    expect(d.sessions).toEqual({ started: 2, finished_per_week: 0.5, by_status: { completed: 1, partial: 1, abandoned: 0, in_progress: 0 } });
    // Ad hoc workouts prescribe nothing: unknown, not 0 of 0.
    expect(d.prescribed_vs_performed).toBeNull();
  });

  it("keeps the same lift loaded differently, or in another unit, in separate rows", async () => {
    const u = await lifter();
    await u.workout("2026-11-25", [
      { exercise_id: "ex_pull_up", sets: [bodyweight(10), working(6, lb(25, "added_to_bodyweight")), working(5, { value: 10, unit: "kg", basis: "added_to_bodyweight" })] },
    ]);
    const rows = (await u.call("training_summary", { weeks: 1 })).data.exercises.filter((e: { exercise_id: string }) => e.exercise_id === "ex_pull_up");
    expect(rows.map((e) => `${e.load_basis} ${e.unit} ${e.best!.value}`).sort()).toEqual(["added_to_bodyweight kg 10", "added_to_bodyweight lb 25", "bodyweight null null"]);
  });

  it("a tie goes to the set done first", async () => {
    const u = await lifter();
    await u.workout("2026-11-24", [{ exercise_id: "ex_bb_bench", sets: [working(5, lb(200))] }]);
    await u.workout("2026-11-26", [{ exercise_id: "ex_bb_bench", sets: [working(5, lb(200))] }]);
    const row = (await u.call("training_summary", { weeks: 1 })).data.exercises[0];
    expect(row.best).toEqual({ value: 200, reps: 5, local_date: "2026-11-24" });
  });

  it("counts assistance as better when it is less help", async () => {
    const u = await lifter();
    await u.workout("2026-11-25", [{ exercise_id: "ex_assisted_pull_up", sets: [working(8, lb(70, "assistance")), working(8, lb(50, "assistance"))] }]);
    const row = (await u.call("training_summary", { weeks: 1 })).data.exercises.find((e: { exercise_id: string }) => e.exercise_id === "ex_assisted_pull_up");
    expect(row!.best).toMatchObject({ value: 50, reps: 8 });
  });

  it("ranks bodyweight sets by reps alone, and leaves a best empty when nothing in it can be ranked", async () => {
    const u = await lifter();
    await u.workout("2026-11-25", [
      { exercise_id: "ex_pull_up", sets: [bodyweight(12), working(5, { value: 0, unit: null, basis: "bodyweight" })] },
      { exercise_id: "ex_plank", sets: [{ set_type: "working", load: { value: null, unit: null, basis: "bodyweight" }, duration_seconds: 60, completed: true }] },
      { exercise_id: "ex_bb_bench", sets: [working(8, lb(135, "unknown")), working(5, lb(225, "unknown"))] },
      { exercise_id: "ex_bb_row", sets: [working(10, lb(null))] },
    ]);
    const rows = (await u.call("training_summary", { weeks: 1 })).data.exercises as { exercise_id: string; work_sets: number; best: unknown; by_week: unknown[] }[];
    const row = (id: string) => rows.find((e) => e.exercise_id === id)!;
    expect(row("ex_pull_up").best).toMatchObject({ reps: 12 });
    // A timed hold has no reps to rank, and an unknown basis may not measure the same thing twice: counted, never ranked.
    expect(row("ex_plank")).toMatchObject({ work_sets: 1, best: null, by_week: [null] });
    expect(row("ex_bb_bench")).toMatchObject({ work_sets: 2, best: null, by_week: [null] });
    // A loaded set with no weight recorded: counted, never a best.
    expect(row("ex_bb_row")).toMatchObject({ work_sets: 1, best: null, by_week: [null] });
  });

  it("program workouts: prescribed against performed, a swap counted once against its slot", async () => {
    const userId = await newUser(at("2026-10-01"));
    let clock = at("2026-11-26");
    const c = await connect(userId, () => clock);
    await c.call("profile_update", { patch: { weight_unit: "lb", timezone: "America/Los_Angeles" }, expected_version: 1, operation_id: op() });
    await agreeToProgram(c, { days_per_week: 4, equipment: ["full_commercial_gym"] });
    const next = await c.call("workout_get_next");
    const start = await c.call("workout_start", { template_id: next.data.next!.template_id, operation_id: op() });
    const exs = start.data.exercises as { exercise_occurrence_id: string; exercise_id: string; prescribed: { sets: number } }[];
    const [first, second] = exs;
    // The first slot: every prescribed set and one extra. The second: swapped after one set, one more on the replacement.
    let v = start.data.version;
    // Each set in the exercise's own default basis, as a lifter would log it.
    const set = (exerciseId: string) => {
      const basis = exerciseById(exerciseId)!.load_bases[0];
      return working(8, basis === "bodyweight" ? { value: null, unit: null, basis } : lb(100, basis));
    };
    const log = async (occurrence: string, exerciseId: string, n: number) => {
      const r = await c.call("workout_log_sets", { session_id: start.data.session_id, expected_version: v, operation_id: op(), groups: [{ exercise_occurrence_id: occurrence, sets: Array.from({ length: n }, () => set(exerciseId)) }] });
      expect(r.ok, JSON.stringify(r.error)).toBe(true);
      v = r.data.version;
    };
    await log(first.exercise_occurrence_id, first.exercise_id, first.prescribed.sets + 1);
    await log(second.exercise_occurrence_id, second.exercise_id, 1);
    const alt = (await c.call("exercise_substitute", { exercise_id: second.exercise_id, reason: "equipment", available_equipment: ["full_commercial_gym"] })).data.alternatives[0].exercise.id as string;
    const swap = await c.call("workout_swap_exercise", { session_id: start.data.session_id, exercise_occurrence_id: second.exercise_occurrence_id, replacement_exercise_id: alt, expected_version: v, operation_id: op() });
    expect(swap.ok, JSON.stringify(swap.error)).toBe(true);
    v = swap.data.version;
    await log(swap.data.replacement.exercise_occurrence_id, alt, 1);
    expect((await c.call("workout_complete", { session_id: start.data.session_id, expected_version: v, operation_id: op(), outcome: "partial" })).ok).toBe(true);

    // A later program workout stopped early: a session, never counted against the plan.
    clock = at("2026-11-27");
    const later = await c.call("workout_get_next");
    const stopped = await c.call("workout_start", { template_id: later.data.next!.template_id, operation_id: op() });
    const stoppedFirst = stopped.data.exercises![0] as { exercise_occurrence_id: string; exercise_id: string };
    const one = await c.call("workout_log_sets", { session_id: stopped.data.session_id, expected_version: stopped.data.version, operation_id: op(), groups: [{ exercise_occurrence_id: stoppedFirst.exercise_occurrence_id, sets: [set(stoppedFirst.exercise_id)] }] });
    expect((await c.call("workout_complete", { session_id: stopped.data.session_id, expected_version: one.data.version, operation_id: op(), outcome: "abandoned" })).ok).toBe(true);

    clock = at(TODAY);
    const d = (await c.call("training_summary", {})).data;
    const prescribed = exs.reduce((n, e) => n + e.prescribed.sets, 0);
    // Slot 1 counts at most its target; slot 2 counts both occurrences (1 + 1); the rest nothing.
    expect(d.prescribed_vs_performed).toEqual({ program_workouts: 1, work_sets_prescribed: prescribed, work_sets_logged: first.prescribed.sets + Math.min(2, second.prescribed.sets), workouts_short: 1 });
    expect(d.sessions!.by_status).toMatchObject({ partial: 1, abandoned: 1 });
    // Each set stays on the lift it was performed on: one on the swapped-out exercise, one on its replacement.
    const sets = (id: string) => d.exercises.filter((e: { exercise_id: string }) => e.exercise_id === id).reduce((n: number, e: { work_sets: number }) => n + e.work_sets, 0);
    expect(sets(second.exercise_id)).toBe(1 + (stoppedFirst.exercise_id === second.exercise_id ? 1 : 0));
    expect(sets(alt)).toBe(1 + (stoppedFirst.exercise_id === alt ? 1 : 0));

    // One lift: only that lift's sets, and no whole-workout figures that would be about other lifts.
    const lift = (await c.call("training_summary", { exercise_id: second.exercise_id })).data;
    expect(lift.exercise_id).toBe(second.exercise_id);
    expect(lift.prescribed_vs_performed).toBeNull();
    expect(lift.sessions).toBeNull();
    expect(lift.exercises.map((e: { exercise_id: string }) => e.exercise_id)).toEqual([second.exercise_id]);
  });

  it("one lift only, when asked: weeks count only workouts that include it; an unknown lift is refused", async () => {
    const u = await lifter();
    await u.workout("2026-11-25", [{ exercise_id: "ex_bb_bench", sets: [working(5, lb(200))] }, { exercise_id: "ex_pull_up", sets: [bodyweight(10)] }]);
    for (const date of ["2026-11-26", "2026-11-27", "2026-11-28"]) await u.workout(date, [{ exercise_id: "ex_bb_bench", sets: [working(5, lb(200))] }]);
    const only = (await u.call("training_summary", { exercise_id: "ex_pull_up", weeks: 1 })).data;
    expect(only.exercises.map((e: { exercise_id: string }) => e.exercise_id)).toEqual(["ex_pull_up"]);
    expect(only.weeks[0].workouts).toBe(1);
    expect(only.sessions).toBeNull();
    expect(only.prescribed_vs_performed).toBeNull();
    const none = (await u.call("training_summary", { exercise_id: "ex_db_row", weeks: 1 })).data;
    expect(none.weeks[0].workouts).toBe(0);
    expect(none.exercises).toEqual([]);
    expect((await u.call("training_summary", { exercise_id: "ex_nope" })).error?.code).toBe("NOT_FOUND");
    // The read itself is narrowed, so the cap on workouts read counts only workouts with the lift.
    expect((await sessionsBetween(env.DB, u.userId as UserId, "2026-11-23", "2026-11-29", "ex_pull_up")).map((x) => x.local_date)).toEqual(["2026-11-25"]);
    expect(await sessionsBetween(env.DB, u.userId as UserId, "2026-11-23", "2026-11-29")).toHaveLength(4);
  });

  it("one lift: a workout where it was only planned, or whose every set of it was voided, doesn't count", async () => {
    const userId = await newUser(at("2026-10-01"));
    const c = await connect(userId, () => at("2026-11-26"));
    await c.call("profile_update", { patch: { weight_unit: "lb", timezone: "America/Los_Angeles" }, expected_version: 1, operation_id: op() });
    await agreeToProgram(c, { days_per_week: 4, equipment: ["full_commercial_gym"] });
    const next = await c.call("workout_get_next");
    const start = await c.call("workout_start", { template_id: next.data.next!.template_id, operation_id: op() });
    const [done, voided, skipped] = start.data.exercises as { exercise_occurrence_id: string; exercise_id: string }[];
    const set = (exerciseId: string) => {
      const basis = exerciseById(exerciseId)!.load_bases[0];
      return working(8, basis === "bodyweight" ? { value: null, unit: null, basis } : lb(100, basis));
    };
    const logged = await c.call("workout_log_sets", { session_id: start.data.session_id, expected_version: start.data.version, operation_id: op(), groups: [
      { exercise_occurrence_id: done.exercise_occurrence_id, sets: [set(done.exercise_id)] },
      { exercise_occurrence_id: voided.exercise_occurrence_id, sets: [set(voided.exercise_id)] },
    ] });
    expect(logged.ok, JSON.stringify(logged.error)).toBe(true);
    const toVoid = (logged.data.groups as { exercise_occurrence_id: string; sets: { set_id: string }[] }[]).find((g) => g.exercise_occurrence_id === voided.exercise_occurrence_id)!.sets[0].set_id;
    const v = await c.call("workout_correct_set", { session_id: start.data.session_id, set_id: toVoid, expected_version: logged.data.version, expected_set_revision: 1, operation_id: op(), void: true });
    expect(v.ok, JSON.stringify(v.error)).toBe(true);
    expect((await c.call("workout_complete", { session_id: start.data.session_id, expected_version: v.data.version, operation_id: op(), outcome: "partial" })).ok).toBe(true);

    const workouts = async (exerciseId: string) => (await c.call("training_summary", { exercise_id: exerciseId, weeks: 1 })).data.weeks[0].workouts;
    expect(await workouts(done.exercise_id)).toBe(1);
    expect(await workouts(voided.exercise_id)).toBe(0);
    expect(await workouts(skipped.exercise_id)).toBe(0);
  });

  it("another lifter's training never shows", async () => {
    const a = await lifter();
    await a.workout("2026-11-25", [{ exercise_id: "ex_bb_bench", sets: [working(5, lb(200))] }]);
    const b = await lifter();
    const d = (await b.call("training_summary", {})).data;
    expect(d.exercises).toEqual([]);
    expect(d.sessions!.started).toBe(0);
    expect(d.prescribed_vs_performed).toBeNull();
  });

  it("counts every started workout, but only finished ones toward how often the lifter trains", async () => {
    const u = await lifter();
    await u.workout("2026-11-24", [{ exercise_id: "ex_bb_bench", sets: [working(5, lb(200))] }]);
    await u.workout("2026-11-25", [{ exercise_id: "ex_bb_bench", sets: [working(5, lb(200))] }], "abandoned");
    u.setClock("2026-11-26");
    expect((await u.call("workout_start", { ad_hoc_label: "Still open", operation_id: op() })).ok).toBe(true);
    u.setClock(TODAY);
    const d = (await u.call("training_summary", { weeks: 1 })).data;
    expect(d.sessions).toEqual({ started: 3, finished_per_week: 1, by_status: { completed: 1, partial: 0, abandoned: 1, in_progress: 1 } });
  });

  it("weeks end on today's date in the lifter's timezone; without one, on UTC's, and the timezone is null", async () => {
    // 05:00 UTC on 30 Nov is still 29 Nov in Los Angeles.
    const late = "2026-11-30T05:00:00.000Z";
    const userId = await newUser(at("2026-10-01"));
    const c = await connect(userId, () => late);
    expect((await c.call("training_summary", { weeks: 1 })).data).toMatchObject({ timezone: null, period: { to_date: "2026-11-30" } });
    await c.call("profile_update", { patch: { timezone: "America/Los_Angeles" }, expected_version: 1, operation_id: op() });
    expect((await c.call("training_summary", { weeks: 1 })).data).toMatchObject({ timezone: "America/Los_Angeles", period: { to_date: "2026-11-29" } });
  });
});
