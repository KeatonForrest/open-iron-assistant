// Near-identical names ("bb bench" / "db bench"): both are real exercises, one keystroke apart.
// Workout context and the load basis catch the slip; an unambiguous name costs no extra question.
import { describe, expect, it } from "vitest";
import { exerciseById, nearNames, resolveExercise } from "../src/domain/catalog";
import { lb, lifterWithProgram, op, readyUser, working } from "./mcp-client";

/** [what the lifter typed, the exercise that names, the one-keystroke neighbour]. From lifting shorthand, both directions. */
const SLIPS: readonly (readonly [string, string, string])[] = [
  ["bb bench", "ex_bb_bench", "ex_db_bench"],
  ["db bench", "ex_db_bench", "ex_bb_bench"],
  ["incline bb bench", "ex_bb_incline_bench", "ex_db_incline_press"],
  ["incline db bench", "ex_db_incline_press", "ex_bb_incline_bench"],
  ["seated bb press", "ex_bb_seated_ohp", "ex_db_shoulder_press"],
  ["seated db press", "ex_db_shoulder_press", "ex_bb_seated_ohp"],
  ["bb row", "ex_bb_row", "ex_db_row"],
  ["db row", "ex_db_row", "ex_bb_row"],
  ["bb curl", "ex_bb_curl", "ex_db_curl"],
  ["db curl", "ex_db_curl", "ex_bb_curl"],
  ["bb shrug", "ex_bb_shrug", "ex_db_shrug"],
  ["db shrug", "ex_db_shrug", "ex_bb_shrug"],
  ["bb rdl", "ex_rdl", "ex_db_rdl"],
  ["db rdl", "ex_db_rdl", "ex_rdl"],
  ["Back Squat", "ex_bb_back_squat", "ex_hack_squat"],
  ["hack squat", "ex_hack_squat", "ex_bb_back_squat"],
  ["hip abduction machine", "ex_hip_abduction_machine", "ex_hip_adduction_machine"],
  ["adductor machine", "ex_hip_adduction_machine", "ex_hip_abduction_machine"],
];

describe("near-identical names: workout context (resolver)", () => {
  it.each(SLIPS)("%s asks when only the neighbour is in the workout", (typed, named, neighbour) => {
    const r = resolveExercise(typed, { sessionExerciseIds: new Set([neighbour, "ex_leg_extension"]) });
    expect(r).toMatchObject({ status: "ambiguous", reason: "near_name" });
    // The one already in the workout comes first.
    if (r.status !== "resolved") expect(r.candidates.map((c) => c.id)).toEqual([neighbour, named]);
  });

  it.each(SLIPS)("%s resolves with no question when nothing suggests a slip", (typed, named, neighbour) => {
    const resolved = { status: "resolved", exercise: { id: named }, resolved_by: "name" };
    expect(resolveExercise(typed), "no workout context").toMatchObject(resolved);
    expect(resolveExercise(typed, { sessionExerciseIds: new Set() }), "empty workout").toMatchObject(resolved);
    expect(resolveExercise(typed, { sessionExerciseIds: new Set(["ex_leg_extension"]) }), "unrelated workout").toMatchObject(resolved);
    expect(resolveExercise(typed, { sessionExerciseIds: new Set([named]) }), "it is in the workout").toMatchObject(resolved);
    expect(resolveExercise(typed, { sessionExerciseIds: new Set([named, neighbour]) }), "both are in the workout").toMatchObject(resolved);
  });

  it("doesn't ask when the name was spelled out, even with the neighbour in the workout", () => {
    const withDumbbells = { sessionExerciseIds: new Set(["ex_db_bench", "ex_db_curl", "ex_hack_squat"]) };
    expect(resolveExercise("Barbell Bench Press", withDumbbells)).toMatchObject({ status: "resolved", exercise: { id: "ex_bb_bench" } });
    expect(resolveExercise("barbell bench", withDumbbells)).toMatchObject({ status: "resolved", exercise: { id: "ex_bb_bench" } });
    expect(resolveExercise("standing barbell curl", withDumbbells)).toMatchObject({ status: "resolved", exercise: { id: "ex_bb_curl" } });
    expect(resolveExercise("high bar squat", withDumbbells)).toMatchObject({ status: "resolved", exercise: { id: "ex_bb_back_squat" } });
  });

  it("knows neighbours in both directions, and that most exercises have none", () => {
    for (const [, named, neighbour] of SLIPS) {
      expect([...nearNames(named)], named).toContain(neighbour);
      expect([...nearNames(neighbour)], neighbour).toContain(named);
    }
    expect([...nearNames("ex_deadlift")]).toEqual([]);
    expect([...nearNames("ex_no_such_exercise")]).toEqual([]);
  });
});

async function workoutWith(exerciseId: string, load: object) {
  const u = await readyUser();
  const start = await u.call("workout_start", { ad_hoc_label: "Session", operation_id: op() });
  const sessionId = start.data.session_id as string;
  const logged = await u.call("workout_log_sets", { session_id: sessionId, expected_version: 1, operation_id: op(), groups: [{ exercise_id: exerciseId, sets: [working(8, load)] }] });
  expect(logged.ok, JSON.stringify(logged.error)).toBe(true);
  return { ...u, sessionId };
}
const setsIn = async (u: Awaited<ReturnType<typeof readyUser>>, sessionId: string) => {
  const s = (await u.call("workout_history", { session_id: sessionId })).data.sessions[0];
  return { version: s.version as number, exercises: s.exercises.map((e: any) => [e.exercise_id, e.sets.length]) };
};

describe("near-identical names: exercise_search with the workout", () => {
  it("asks one question when 'bb bench' is typed in a workout that has the dumbbell bench", async () => {
    const u = await workoutWith("ex_db_bench", lb(70, "per_hand"));
    const r = await u.call("exercise_search", { query: "bb bench", session_id: u.sessionId });
    expect(r.data).toMatchObject({ status: "ambiguous", reason: "near_name", question: "Dumbbell Bench Press (in this workout) or Barbell Bench Press?" });
    expect(r.data.candidates!.map((c: any) => c.id)).toEqual(["ex_db_bench", "ex_bb_bench"]);
    expect(r.data.exercise).toBeUndefined();
  });

  it("resolves 'bb bench' as before without the workout, and 'db bench' inside it", async () => {
    const u = await workoutWith("ex_db_bench", lb(70, "per_hand"));
    expect((await u.call("exercise_search", { query: "bb bench" })).data).toMatchObject({ status: "resolved", exercise: { id: "ex_bb_bench" } });
    const same = await u.call("exercise_search", { query: "db bench", session_id: u.sessionId });
    expect(same.data).toMatchObject({ status: "resolved", exercise: { id: "ex_db_bench" } });
    expect(same.data.reason).toBeUndefined();
  });
});

describe("near-identical names: load basis (workout_log_sets)", () => {
  const start = async () => {
    const u = await readyUser();
    const s = await u.call("workout_start", { ad_hoc_label: "Session", operation_id: op() });
    return { ...u, sessionId: s.data.session_id as string };
  };

  it.each([
    ["ex_bb_bench", lb(70, "per_hand"), "ex_db_bench", "Barbell Bench Press is logged as total weight, but this set is weight per hand. Did you mean Dumbbell Bench Press?"],
    ["ex_db_bench", lb(225, "total_external"), "ex_bb_bench", "Dumbbell Bench Press is logged as weight per hand, but this set is total weight. Did you mean Barbell Bench Press?"],
    ["ex_bb_back_squat", lb(180, "per_side"), "ex_hack_squat", null],
    ["ex_bb_back_squat", lb(200, "machine_display"), "ex_hack_squat", null],
    ["ex_hack_squat", lb(315, "total_external"), "ex_bb_back_squat", null],
  ] as const)("%s logged as %o asks about %s and saves nothing", async (exerciseId, load, suggested, message) => {
    const u = await start();
    const r = await u.call("workout_log_sets", {
      session_id: u.sessionId, expected_version: 1, operation_id: op(),
      groups: [{ exercise_id: "ex_leg_extension", sets: [working(12, lb(100, "machine_display"))] }, { exercise_id: exerciseId, sets: [working(8, load)] }],
    });
    expect(r.ok).toBe(false);
    expect(r.error).toMatchObject({ code: "NEEDS_CLARIFICATION", details: { group: 1, set: 0, exercise_id: exerciseId, suggested_exercise_id: suggested } });
    if (message) expect(r.error!.message).toBe(message);
    expect(r.error!.message).toMatch(new RegExp(`Did you mean ${exerciseById(suggested)!.name}\\?$`));
    // All or nothing: the good group in the same call wasn't saved either.
    expect(await setsIn(u, u.sessionId)).toEqual({ version: 1, exercises: [] });
  });

  it("saves the usual loads with no question", async () => {
    const u = await start();
    const r = await u.call("workout_log_sets", {
      session_id: u.sessionId, expected_version: 1, operation_id: op(),
      groups: [
        { exercise_id: "ex_bb_bench", sets: [working(8, lb(225))] },
        { exercise_id: "ex_db_bench", sets: [working(10, lb(70, "per_hand"))] },
        { exercise_id: "ex_bb_back_squat", sets: [working(5, lb(315))] },
        { exercise_id: "ex_hack_squat", sets: [working(8, lb(180, "per_side"))] },
        // Same basis on both sides of the pair: the load can't tell them apart, so it isn't asked about.
        { exercise_id: "ex_hip_abduction_machine", sets: [working(15, lb(120, "machine_display"))] },
      ],
    });
    expect(r.ok, JSON.stringify(r.error)).toBe(true);
    expect((await setsIn(u, u.sessionId)).exercises).toHaveLength(5);
  });

  it("leaves an unusual basis alone when no near-named exercise fits it", async () => {
    const u = await start();
    const r = await u.call("workout_log_sets", {
      session_id: u.sessionId, expected_version: 1, operation_id: op(),
      groups: [
        // A barbell loaded "per side" is a way of saying it, not another exercise.
        { exercise_id: "ex_bb_bench", sets: [working(8, lb(90, "per_side"))] },
        { exercise_id: "ex_bb_bench", sets: [working(8, { value: 225, unit: "lb", basis: "unknown" })] },
        // No near-named neighbour at all.
        { exercise_id: "ex_deadlift", sets: [working(5, lb(100, "per_hand"))] },
      ],
    });
    expect(r.ok, JSON.stringify(r.error)).toBe(true);
  });

  it("asks nothing through a whole program workout logged by exercise_occurrence_id", async () => {
    const u = await lifterWithProgram({ days: 4, minutes: 75, equipment: ["full_commercial_gym"], experience: "intermediate" });

    let logged = 0;
    for (const template of u.program.templates) {
      const s = await u.call("workout_start", { template_id: template.template_id, operation_id: op() });
      expect(s.ok, JSON.stringify(s.error)).toBe(true);
      const groups = s.data.exercises!.map((e: any) => {
        const basis = exerciseById(e.exercise_id)!.load_bases[0];
        return { exercise_occurrence_id: e.exercise_occurrence_id, sets: [working(8, basis === "bodyweight" ? { value: null, unit: null, basis } : lb(50, basis))] };
      });
      const r = await u.call("workout_log_sets", { session_id: s.data.session_id, expected_version: 1, operation_id: op(), groups });
      expect(r.ok, `${template.name}: ${JSON.stringify(r.error)}`).toBe(true);
      logged += groups.length;
      await u.call("workout_complete", { session_id: s.data.session_id, expected_version: 2, operation_id: op(), outcome: "completed" });
    }
    expect(logged).toBeGreaterThan(15);
  });
});
