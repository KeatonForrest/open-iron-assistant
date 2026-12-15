// The guided first run (D-29): Lifters Ledger tells the assistant what a new lifter still has to
// set up, in order, with one plain question per step, so nobody has to know what to ask.
import { describe, expect, it } from "vitest";
import { setupState, type SetupStep } from "../src/domain/profile";
import { todayModel, type Envelope, type NextData } from "../widgets/model";
import { agreeToProgram, connect, lb, newUser, op, working } from "./mcp-client";

const NOTHING = { weight_unit: null, timezone: null, preferences: {} };
const statuses = (steps: readonly SetupStep[]) => Object.fromEntries(steps.map((s) => [s.id, s.status]));
const ORDER = ["weight_unit", "timezone", "equipment", "experience", "goal", "program", "starting_weights", "first_workout"];

describe("setup steps (pure)", () => {
  it("a brand-new lifter has every step open, in order, starting with the unit", () => {
    const setup = setupState(NOTHING, { hasProgram: false, hasStatedReference: false, hasFinishedWorkout: false })!;
    expect(setup.steps.map((s) => s.id)).toEqual(ORDER);
    expect(setup.steps.every((s) => s.status === "needed")).toBe(true);
    expect(setup.next).toBe("weight_unit");
  });

  it("each stated fact closes exactly its own step", () => {
    const facts: [string, Parameters<typeof setupState>[0], Parameters<typeof setupState>[1]][] = [
      ["weight_unit", { ...NOTHING, weight_unit: "kg" }, { hasProgram: false, hasStatedReference: false, hasFinishedWorkout: false }],
      ["timezone", { ...NOTHING, timezone: "Europe/London" }, { hasProgram: false, hasStatedReference: false, hasFinishedWorkout: false }],
      ["equipment", { ...NOTHING, preferences: { equipment: ["dumbbells"] } }, { hasProgram: false, hasStatedReference: false, hasFinishedWorkout: false }],
      ["experience", { ...NOTHING, preferences: { experience: "unknown" } }, { hasProgram: false, hasStatedReference: false, hasFinishedWorkout: false }],
      ["goal", { ...NOTHING, preferences: { goal: "strength" } }, { hasProgram: false, hasStatedReference: false, hasFinishedWorkout: false }],
      ["program", NOTHING, { hasProgram: true, hasStatedReference: false, hasFinishedWorkout: false }],
      ["starting_weights", NOTHING, { hasProgram: false, hasStatedReference: true, hasFinishedWorkout: false }],
      ["first_workout", NOTHING, { hasProgram: false, hasStatedReference: false, hasFinishedWorkout: true }],
    ];
    for (const [id, profile, has] of facts) {
      const done = setupState(profile, has)!.steps.filter((s) => s.status === "done").map((s) => s.id);
      expect(done, id).toEqual([id]);
    }
  });

  it("an empty equipment list is an answer (bodyweight only), not a gap", () => {
    expect(statuses(setupState({ ...NOTHING, preferences: { equipment: [] } }, { hasProgram: false, hasStatedReference: false, hasFinishedWorkout: false })!.steps).equipment).toBe("done");
  });

  it("next is the first open step, and experience and goal alone never keep setup open", () => {
    const ready = { weight_unit: "lb" as const, timezone: "America/Los_Angeles", preferences: { equipment: ["full_commercial_gym" as const] } };
    expect(setupState(ready, { hasProgram: false, hasStatedReference: false, hasFinishedWorkout: false })!.next).toBe("experience");
    expect(setupState({ ...ready, preferences: { ...ready.preferences, experience: "beginner", goal: "general" } }, { hasProgram: false, hasStatedReference: false, hasFinishedWorkout: false })!.next).toBe("program");
    // With a program, experience and goal are behind the lifter: starting weights are asked next.
    expect(setupState(ready, { hasProgram: true, hasStatedReference: false, hasFinishedWorkout: false })!.next).toBe("starting_weights");
    expect(setupState(ready, { hasProgram: true, hasStatedReference: true, hasFinishedWorkout: false })!.next).toBe("first_workout");
    // Unit, timezone, equipment, a program and a finished workout: set up, whatever else is unsaid.
    expect(setupState(ready, { hasProgram: true, hasStatedReference: false, hasFinishedWorkout: true })).toBeNull();
    expect(setupState(ready, { hasProgram: true, hasStatedReference: false, hasFinishedWorkout: false })!.steps.filter((s) => s.optional).map((s) => s.id)).toEqual(["experience", "goal", "starting_weights"]);
  });

  it("a lifter with a program and a finished workout is set up, whatever the profile never recorded", () => {
    // Equipment can be given to a preview without being saved, and a set can carry its own unit:
    // a lifter who is training must never be asked "where do you train?" as if they were new.
    expect(setupState(NOTHING, { hasProgram: true, hasStatedReference: false, hasFinishedWorkout: true })).toBeNull();
    expect(setupState({ ...NOTHING, timezone: "Europe/London" }, { hasProgram: true, hasStatedReference: false, hasFinishedWorkout: true })).toBeNull();
    // Either one alone is not set up.
    expect(setupState(NOTHING, { hasProgram: true, hasStatedReference: false, hasFinishedWorkout: false })!.next).toBe("weight_unit");
    expect(setupState(NOTHING, { hasProgram: false, hasStatedReference: false, hasFinishedWorkout: true })!.next).toBe("weight_unit");
  });

  it("an optional step the lifter has moved past is not asked again, and stays listed", () => {
    const ready = { weight_unit: "lb" as const, timezone: "America/Los_Angeles", preferences: { equipment: ["full_commercial_gym" as const] } };
    // Goal answered, experience not: the lifter moved past it.
    const moved = setupState({ ...ready, preferences: { ...ready.preferences, goal: "strength" } }, { hasProgram: false, hasStatedReference: false, hasFinishedWorkout: false })!;
    expect(moved.next).toBe("program");
    expect(moved.steps.find((s) => s.id === "experience")).toMatchObject({ status: "needed", optional: true });
    // Experience answered, goal not, nothing later done: goal is still the next question.
    expect(setupState({ ...ready, preferences: { ...ready.preferences, experience: "beginner" } }, { hasProgram: false, hasStatedReference: false, hasFinishedWorkout: false })!.next).toBe("goal");
    // A required step is never skipped, however far along the lifter is.
    expect(setupState({ ...ready, timezone: null }, { hasProgram: true, hasStatedReference: false, hasFinishedWorkout: false })!.next).toBe("timezone");
  });

  it("every step has a label and one question a lifter can read: no tool, field or preset names", () => {
    for (const step of setupState(NOTHING, { hasProgram: false, hasStatedReference: false, hasFinishedWorkout: false })!.steps) {
      expect(step.label, step.id).toMatch(/^[A-Z][a-z ]+$/);
      expect(step.question, step.id).toMatch(/\?$|\.$/);
      expect(`${step.label} ${step.question}`, step.id).not.toMatch(/[a-z0-9]+_[a-z0-9_]+/);
    }
  });
});

describe("the first run through the tools", () => {
  it("leads a brand-new lifter from nothing to a finished first workout, closing one step at a time", async () => {
    const c = await connect(await newUser());
    const open = async () => (await c.call("profile_get")).data.setup as { steps: SetupStep[]; next: string; how: string } | undefined;
    const update = async (patch: Record<string, unknown>) => {
      const version = (await c.call("profile_get")).data.version;
      const r = await c.call("profile_update", { patch, expected_version: version, operation_id: op() });
      expect(r.ok).toBe(true);
      return r.data.setup as { steps: SetupStep[]; next: string };
    };

    const first = (await open())!;
    expect(first.steps.map((s) => s.id)).toEqual(ORDER);
    expect(first.next).toBe("weight_unit");
    expect(first.how).toMatch(/one short message at a time/);
    expect((await c.call("profile_get")).data.missing).toEqual(["weight_unit", "timezone", "equipment", "experience", "goal"]);

    // The save's own answer says what is next, so the assistant needs no second read.
    expect((await update({ weight_unit: "lb" })).next).toBe("timezone");
    expect((await update({ timezone: "America/Los_Angeles" })).next).toBe("equipment");
    expect((await update({ equipment: ["full_commercial_gym"] })).next).toBe("experience");
    expect((await update({ experience: "intermediate", goal: "hypertrophy" })).next).toBe("program");
    expect((await c.call("profile_get")).data.missing).toEqual([]);

    // No program yet: today's-workout answers with the same steps.
    const before = await c.call("workout_get_next", {});
    expect(before.data).toMatchObject({ next: null, program: null, setup: { next: "program" } });

    await agreeToProgram(c, { days_per_week: 3 });
    // Starting weights are asked for next, and one stated lift (or a skip) moves on.
    expect((await open())!.next).toBe("starting_weights");
    await c.call("reference_set", { exercise_id: "ex_bb_bench", reps: 8, load: lb(185), operation_id: op() });
    expect((await open())!.next).toBe("first_workout");
    // With a program, today's-workout is about the workout, not about setup.
    const next = await c.call("workout_get_next", {});
    expect(next.data).not.toHaveProperty("setup");

    const started = await c.call("workout_start", { template_id: next.data.next!.template_id, operation_id: op() });
    const logged = await c.call("workout_log_sets", {
      session_id: started.data.session_id, expected_version: started.data.version, operation_id: op(),
      groups: [{ exercise_occurrence_id: started.data.exercises![0].exercise_occurrence_id, sets: [working(8, lb(135))] }],
    });
    expect((await open())!.next).toBe("first_workout"); // Started is not finished.
    await c.call("workout_complete", { session_id: started.data.session_id, expected_version: logged.data.version, operation_id: op(), outcome: "partial" });

    // Set up: nothing about setup in any answer from here on.
    expect(await open()).toBeUndefined();
    const version = (await c.call("profile_get")).data.version;
    expect((await c.call("profile_update", { patch: { goal: "strength" }, expected_version: version, operation_id: op() })).data.setup).toBeUndefined();
  });

  it("a training lifter whose equipment was only ever given to the preview gets no setup", async () => {
    const c = await connect(await newUser());
    await c.call("profile_update", { patch: { weight_unit: "lb", timezone: "America/Los_Angeles" }, expected_version: 1, operation_id: op() });
    const { program } = await agreeToProgram(c, { days_per_week: 3, equipment: ["full_commercial_gym"] });
    const started = await c.call("workout_start", { template_id: program.templates[0].template_id, operation_id: op() });
    await c.call("workout_complete", { session_id: started.data.session_id, expected_version: started.data.version, operation_id: op(), outcome: "partial" });
    const profile = (await c.call("profile_get")).data;
    expect(profile.missing).toEqual(["equipment", "experience", "goal"]);
    expect(profile.setup).toBeUndefined();
  });

  it("a replayed profile save returns the setup as it stands now, not as it stood then", async () => {
    const c = await connect(await newUser());
    const key = op();
    const save = () => c.call("profile_update", { patch: { weight_unit: "kg" }, expected_version: 1, operation_id: key });
    expect((await save()).data.setup!.next).toBe("timezone");
    await c.call("profile_update", { patch: { timezone: "Europe/London" }, expected_version: 2, operation_id: op() });
    expect((await save()).data.setup!.next).toBe("equipment");
  });

  it("tells the assistant, in the server instructions, to lead a lifter who is still setting up", async () => {
    const c = await connect(await newUser());
    const text = c.client.getInstructions() ?? "";
    expect(text).toMatch(/setup/);
    expect(text).toMatch(/profile_get/);
    expect(text).toMatch(/never guess/i);
  });
});

describe("today's card for a lifter who is still setting up", () => {
  const steps: SetupStep[] = setupState({ weight_unit: "lb", timezone: null, preferences: {} }, { hasProgram: false, hasStatedReference: false, hasFinishedWorkout: false })!.steps;
  const result = (setup: unknown): Envelope<NextData> => ({ ok: true, data: { open_sessions: [], next: null, program: null, setup } as NextData });

  it("asks the question of the step Lifters Ledger says is next, not the first one open", () => {
    const moved = setupState({ weight_unit: "lb", timezone: "Europe/London", preferences: { equipment: [], goal: "strength" } }, { hasProgram: false, hasStatedReference: false, hasFinishedWorkout: false })!;
    const card = todayModel(result(moved));
    if (card.kind !== "list") throw new Error("expected a list");
    expect(card.rows.filter((r) => r.note).map((r) => r.name)).toEqual(["Program"]);
    expect(card.rows.find((r) => r.name === "Experience")?.figure).toBe("Optional");
  });

  it("shows the steps as a checklist, with the question for the next one only", () => {
    const card = todayModel(result({ steps, next: "timezone" }));
    expect(card).toMatchObject({ kind: "list", title: "Getting set up", tag: "1 of 8 done", start: null });
    if (card.kind !== "list") throw new Error("expected a list");
    expect(card.rows.map((r) => [r.name, r.figure])).toEqual([
      ["Units", "Done"], ["Timezone", "To do"], ["Equipment", "To do"], ["Experience", "Optional"], ["Goal", "Optional"], ["Program", "To do"], ["Starting weights", "Optional"], ["First workout", "To do"],
    ]);
    expect(card.rows.map((r) => r.note)).toEqual([null, "Which timezone are you in?", null, null, null, null, null, null]);
    expect(card.sub).toBe("Answer in the chat and your assistant saves each one.");
  });

  it("without setup steps, or with ones it can't read, says what it always said", () => {
    for (const setup of [undefined, { steps: "x" }, { steps: [{ id: "x" }] }])
      expect(todayModel(result(setup))).toEqual({ kind: "message", title: "No program yet", body: "Tell your assistant what you want, for example: build me a 4-day program for size." });
  });
});
