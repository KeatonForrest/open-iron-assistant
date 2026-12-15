// The finish summary card and the corrected-set card (D-32). Both only show: neither has a button.
// The numbers on them are Lifters Ledger's own; a card never recounts and never changes an outcome.
import { describe, expect, it } from "vitest";
import { finishSummary } from "../src/domain/work-sets";
import { cardFor, correctedModel, finishModel, type CorrectedData, type Envelope, type FinishData, type Session } from "../widgets/model";
import { cardOn, lb, lifterMidWorkout, op, readyUser, relay, working, type Lifter } from "./mcp-client";

const set = (set_type: "working" | "warmup" = "working", extra: object = {}) => ({ set_type, completed: true, voided: false, reps: 8, ...extra });
const slot = (slot_id: string, sets: number, logged: number) => ({ slot_id, sets, progress: { work_sets_logged: logged, sets_prescribed: sets, below_rep_range: 0, above_rep_range: 0 } });

describe("finish summary (pure)", () => {
  it("lists each exercise still in the workout with what counted, against its target when it has one", () => {
    const summary = finishSummary({
      title: "Upper A",
      exercises: [
        { exercise_name: "Barbell Bench Press", sets: [set("warmup"), set(), set(), set()], prescribed: slot("s1", 3, 3) },
        { exercise_name: "Barbell Row", sets: [set()], prescribed: slot("s2", 3, 1) },
        // Swapped out: its one set counts on the replacement's slot, and it is not listed twice.
        { exercise_name: "Lat Pulldown", sets: [set()], prescribed: slot("s3", 3, 3), swapped_to: "occ_5" },
        { exercise_name: "Pull-Up", sets: [set(), set()], prescribed: slot("s3", 3, 3) },
        { exercise_name: "Barbell Curl", sets: [], prescribed: slot("s4", 2, 0) },
        // Added by the lifter: no target, so only what was done. A voided set and a warm-up don't count.
        { exercise_name: "Face Pull", sets: [set(), set("working", { voided: true }), set("warmup")], prescribed: null },
      ],
    });
    expect(summary).toEqual({
      title: "Upper A",
      exercises: [
        { exercise_name: "Barbell Bench Press", work_sets_logged: 3, sets_prescribed: 3 },
        { exercise_name: "Barbell Row", work_sets_logged: 1, sets_prescribed: 3 },
        { exercise_name: "Pull-Up", work_sets_logged: 3, sets_prescribed: 3 },
        { exercise_name: "Barbell Curl", work_sets_logged: 0, sets_prescribed: 2 },
        { exercise_name: "Face Pull", work_sets_logged: 1, sets_prescribed: null },
      ],
      against_program: { work_sets_logged: 7, work_sets_prescribed: 11, exercises_short: 2 },
    });
  });

  it("a workout with no targets has no comparison at all", () => {
    expect(finishSummary({ title: "Push", exercises: [{ exercise_name: "Dip", sets: [set(), set()], prescribed: null }] })).toEqual({
      title: "Push", exercises: [{ exercise_name: "Dip", work_sets_logged: 2, sets_prescribed: null }], against_program: null,
    });
  });
});

/** Log `count` work sets on one exercise; returns the result as the assistant got it. */
async function log(u: Lifter, sessionId: string, occurrence: string, count: number, version: number) {
  const r = await u.call("workout_log_sets", { session_id: sessionId, expected_version: version, operation_id: op(), groups: [{ exercise_occurrence_id: occurrence, sets: Array.from({ length: count }, () => working(8, lb(100))) }] });
  expect(r.ok, JSON.stringify(r.error)).toBe(true);
  return r;
}

describe("workout_complete carries its summary", () => {
  it("a program workout finished short: the counts, the server's own warning and what comes next", async () => {
    const u = await lifterMidWorkout({ days: 4, equipment: ["full_commercial_gym"] });
    const { sessionId, exercises } = u;
    const second = u.program.templates[1].name;
    const first = exercises[0];
    const logged = await log(u, sessionId, first.exercise_occurrence_id, first.prescribed.sets, 1);
    const done = await u.call("workout_complete", { session_id: sessionId, expected_version: logged.data.version, operation_id: op(), outcome: "completed" });
    expect(done.ok, JSON.stringify(done.error)).toBe(true);

    const prescribed = exercises.reduce((n, e) => n + e.prescribed.sets, 0);
    expect(done.data).toMatchObject({ status: "completed", set_count: first.prescribed.sets, next_workout: { name: second, position: "2 of 4" } });
    expect(done.data.summary!.against_program).toEqual({ work_sets_logged: first.prescribed.sets, work_sets_prescribed: prescribed, exercises_short: exercises.length - 1 });
    expect(done.data.summary!.exercises).toEqual(exercises.map((e, i) => ({ exercise_name: e.exercise_name, work_sets_logged: i === 0 ? e.prescribed.sets : 0, sets_prescribed: e.prescribed.sets })));
    expect(done.warnings.join(" ")).toMatch(/prescribed work sets/);

    expect(cardFor(done as Envelope)).toBe("finish");
    const card = finishModel(done as Envelope<FinishData>);
    expect(card).toMatchObject({ kind: "finish", tag: "Completed", sub: `${first.prescribed.sets} of ${prescribed} planned sets`, notice: done.warnings[0], next: `Next: ${second}` });
    expect(card.rows[0]).toEqual({ name: first.exercise_name, figure: `${first.prescribed.sets} of ${first.prescribed.sets} sets`, short: false });
    expect(card.rows.slice(1).every((r) => r.figure === "Skipped" && r.short)).toBe(true);
  });

  it("finished as partial: the same counts, and no warning to relay", async () => {
    const u = await lifterMidWorkout({ days: 4, equipment: ["full_commercial_gym"] });
    const { sessionId, exercises } = u;
    const logged = await log(u, sessionId, exercises[1].exercise_occurrence_id, 1, 1);
    const key = op();
    const finish = () => u.call("workout_complete", { session_id: sessionId, expected_version: logged.data.version, operation_id: key, outcome: "partial" });
    const done = await finish();
    const card = finishModel(done as Envelope<FinishData>);
    expect(card).toMatchObject({ tag: "Partial", notice: null });
    expect(card.rows[1]).toEqual({ name: exercises[1].exercise_name, figure: `1 of ${exercises[1].prescribed.sets} sets`, short: true });
    // A retry is the same finish, with the same summary.
    const again = await finish();
    expect(again.data.summary).toEqual(done.data.summary);
    expect(again.data.next_workout).toEqual(done.data.next_workout);
  });

  it("a workout with no program: what was done, no targets and nothing next", async () => {
    const u = await readyUser();
    const started = await u.call("workout_start", { ad_hoc_label: "Push", operation_id: op() });
    const logged = await u.call("workout_log_sets", { session_id: started.data.session_id, expected_version: 1, operation_id: op(), groups: [{ exercise_id: "ex_bb_bench", sets: [working(8, lb(185)), working(7, lb(185))] }] });
    const done = await u.call("workout_complete", { session_id: started.data.session_id, expected_version: logged.data.version, operation_id: op(), outcome: "completed" });
    expect(done.data).toMatchObject({ summary: { title: "Push", exercises: [{ exercise_name: "Barbell Bench Press", work_sets_logged: 2, sets_prescribed: null }], against_program: null }, next_workout: null });
    expect(finishModel(done as Envelope<FinishData>)).toEqual({ kind: "finish", title: "Push", tag: "Completed", sub: "2 sets", rows: [{ name: "Barbell Bench Press", figure: "2 sets", short: false }], notice: null, next: null });
  });

  it("stopped early reads as stopped early, and a finish it can't read is not drawn as one", async () => {
    const u = await readyUser();
    const started = await u.call("workout_start", { ad_hoc_label: "Push", operation_id: op() });
    const done = await u.call("workout_complete", { session_id: started.data.session_id, expected_version: 1, operation_id: op(), outcome: "abandoned" });
    expect(finishModel(done as Envelope<FinishData>)).toMatchObject({ tag: "Stopped early", sub: "No sets", rows: [] });
    expect(cardFor({ ok: true, data: { ...done.data, summary: { title: "Push", exercises: [{ exercise_name: "Dip" }] } } })).toBe("unreadable");
    expect(cardFor({ ok: true, data: { ...done.data, summary: undefined } })).toBe("unreadable");
  });
});


describe("the finish card", () => {
  it("shows the summary, has no button and calls nothing", async () => {
    const u = await lifterMidWorkout({ days: 4, equipment: ["full_commercial_gym"] });
    const { sessionId, exercises } = u;
    const logged = await log(u, sessionId, exercises[0].exercise_occurrence_id, 1, 1);
    const c = cardOn(relay(u), { updates: false, tool: "workout_complete" });
    c.card.showResult(await relay(u)("workout_complete", { session_id: sessionId, expected_version: logged.data.version, operation_id: op(), outcome: "completed" }));
    expect(c.view.card).toMatchObject({ kind: "finish", tag: "Completed" });
    expect(c.view.button).toBeNull();
    expect(c.calls).toEqual([]);
    // Still "completed" in the record: the card showed the warning and changed nothing.
    expect(((await u.call("workout_history", { session_id: sessionId })).data.sessions as Session[])[0].status).toBe("completed");
  });

  it("a refused finish says so in the server's words", async () => {
    const u = await lifterMidWorkout({ days: 4, equipment: ["full_commercial_gym"] });
    const { sessionId } = u;
    const c = cardOn(relay(u), { updates: false, tool: "workout_complete" });
    c.card.showResult(await relay(u)("workout_complete", { session_id: sessionId, expected_version: 99, operation_id: op(), outcome: "completed" }));
    expect(c.view.card).toEqual({ kind: "message", title: "Not finished", body: "This workout was updated in the meantime, so nothing was saved." });
  });
});

describe("the corrected-set card", () => {
  async function threeSets() {
    const u = await lifterMidWorkout({ days: 4, equipment: ["full_commercial_gym"] });
    const first = u.exercises[0];
    const logged = await log(u, u.sessionId, first.exercise_occurrence_id, 3, 1);
    return { u, sessionId: u.sessionId, first, version: logged.data.version, sets: logged.data.groups[0].sets };
  }

  it("reads 'Corrected' with the revision, and the exercise's line as it now stands", async () => {
    const { u, sessionId, first, version, sets } = await threeSets();
    const c = cardOn(relay(u), { updates: false, tool: "workout_correct_set" });
    const result = await relay(u)("workout_correct_set", { session_id: sessionId, set_id: sets[2].set_id, expected_version: version, expected_set_revision: 1, operation_id: op(), patch: { reps: 6 } });
    c.card.showResult(result);
    // Before the workout is read back: the corrected set alone, named by the receipt.
    expect(c.view.card).toMatchObject({ kind: "saved", headline: "Corrected · revision 2", groups: [{ name: first.exercise_name, figure: "100 lb × 6", note: null }], repeat: null, next: null });
    await c.read();
    expect(c.view.card).toMatchObject({
      kind: "saved", headline: "Corrected · revision 2", repeat: null, next: null,
      groups: [{ name: first.exercise_name, figure: "100 lb × 8 · 8 · 6", note: "Set 3 is now 100 lb × 6", scope: null, progress: { logged: 3, prescribed: first.prescribed.sets } }],
    });
    expect(c.view.button).toBeNull();
    expect(c.calls.map((call) => call.name)).toEqual(["workout_history"]);
  });

  it("a removed set reads 'Set removed', and the line no longer has it", async () => {
    const { u, sessionId, first, version, sets } = await threeSets();
    const c = cardOn(relay(u), { updates: false, tool: "workout_correct_set" });
    c.card.showResult(await relay(u)("workout_correct_set", { session_id: sessionId, set_id: sets[0].set_id, expected_version: version, expected_set_revision: 1, operation_id: op(), void: true }));
    expect(c.view.card).toMatchObject({ headline: "Set removed", groups: [{ name: first.exercise_name, figure: "Removed" }] });
    await c.read();
    expect(c.view.card).toMatchObject({ headline: "Set removed", groups: [{ figure: "100 lb × 8 · 8", note: "Set 1 removed", progress: { logged: 2 } }] });
  });

  it("the receipt names the exercise, so a card that can't read the workout still says what was corrected", async () => {
    const { u, sessionId, first, version, sets } = await threeSets();
    const corrected = await u.call("workout_correct_set", { session_id: sessionId, set_id: sets[1].set_id, expected_version: version, expected_set_revision: 1, operation_id: op(), patch: { reps: 7 } });
    expect(corrected.data).toMatchObject({ exercise_occurrence_id: first.exercise_occurrence_id, exercise_name: first.exercise_name, set: { revision: 2, reps: 7 } });
    expect(cardFor(corrected as Envelope)).toBe("corrected");
    expect(correctedModel(corrected.data as CorrectedData, null).groups).toEqual([{ name: first.exercise_name, figure: "100 lb × 7", scope: null, note: null, progress: null }]);
    // An older receipt without the name still draws, as a set.
    const { exercise_name: _n, ...older } = corrected.data;
    expect(correctedModel(older as CorrectedData, null).groups[0].name).toBe("Set");
    expect(cardFor({ ok: true, data: { ...corrected.data, set: { revision: 2 } } })).toBe("unreadable");
  });

  it("a refused correction says so in the server's words", async () => {
    const { u, sessionId, version, sets } = await threeSets();
    const c = cardOn(relay(u), { updates: false, tool: "workout_correct_set" });
    c.card.showResult(await relay(u)("workout_correct_set", { session_id: sessionId, set_id: sets[0].set_id, expected_version: version, expected_set_revision: 7, operation_id: op(), patch: { reps: 6 } }));
    expect(c.view.card).toEqual({ kind: "message", title: "Not corrected", body: "That set was updated in the meantime, so nothing was changed." });
  });
});
