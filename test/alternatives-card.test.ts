// The alternatives card (D-32): one Swap button per option, the one exception to D-23's
// one-button rule (founder, 2026-12-08). A tap swaps for today only, through the same checked
// tool the assistant would call, and exactly once.
import { describe, expect, it } from "vitest";
import { TimeoutError, type ToolResult } from "../widgets/bridge";
import { alternativesModel, cardFor, type AlternativesData, type Envelope } from "../widgets/model";
import { cardOn as cardOnHost, lb, lifterMidWorkout, op, readyUser, relay, working } from "./mcp-client";

/** The alternatives card on a scripted host. */
const cardOn = (callTool: Parameters<typeof cardOnHost>[0]) => cardOnHost(callTool, { tool: "exercise_substitute" });
const choose = (c: ReturnType<typeof cardOn>, i: number) => c.view.choices![i]!.press();
const options = (c: ReturnType<typeof cardOn>) => (c.view.card as ReturnType<typeof alternativesModel>).options;

describe("exercise_substitute says what a tap could swap", () => {
  it("names the one open workout this exercise is in, and nothing when there is none", async () => {
    const u = await lifterMidWorkout({ days: 4, equipment: ["full_commercial_gym"] });
    const { sessionId, exercises } = u;
    const first = exercises[0];
    const r = await u.call("exercise_substitute", { exercise_id: first.exercise_id, reason: "equipment" });
    expect(r.data.swap_target).toEqual({ session_id: sessionId, exercise_occurrence_id: first.exercise_occurrence_id });
    // An exercise that isn't in the workout has nothing to swap.
    expect((await u.call("exercise_substitute", { exercise_id: "ex_bb_back_squat", reason: "preference" })).data.swap_target).toBeNull();
    // Once swapped out, the original is no longer there to swap.
    const to = r.data.alternatives[0].exercise.id;
    await u.call("workout_swap_exercise", { session_id: sessionId, exercise_occurrence_id: first.exercise_occurrence_id, replacement_exercise_id: to, expected_version: 1, operation_id: op() });
    expect((await u.call("exercise_substitute", { exercise_id: first.exercise_id, reason: "equipment" })).data.swap_target).toBeNull();
    const fresh = await readyUser();
    expect((await fresh.call("exercise_substitute", { exercise_id: "ex_bb_bench", reason: "equipment" })).data.swap_target).toBeNull();
  });
});

const alt = (id: string, name: string, more: object = {}) => ({ exercise: { id, name }, reasons: ["Trains upper back, lats as a main target", "Same movement (horizontal pull)"], tradeoffs: [] as string[], history: null, ...more });
const LOAD = { code: "LOAD_NOT_TRANSFERRED", message: "Loads never carry over between exercises or machines; each alternative starts from its own history or a calibration." };

describe("the alternatives card's model (pure)", () => {
  it("gives each option the one reason that sets it apart, its trade-off, and what the lifter has done before", () => {
    const data: AlternativesData = {
      original: { id: "ex_bb_row", name: "Barbell Row" },
      alternatives: [
        alt("ex_cable_row", "Seated Cable Row", { reasons: ["Trains upper back, lats as a main target", "Same movement (horizontal pull)", "Setup: cable station"], tied_with: ["ex_t_bar"], equivalent_to: [] }),
        alt("ex_t_bar", "Chest-Supported T-Bar Row", { reasons: ["Trains upper back, lats as a main target", "Same movement (horizontal pull)", "Setup: plate-loaded machine"], tradeoffs: ["Fixed path: less balance demand"], tied_with: ["ex_cable_row"], equivalent_to: [] }),
        alt("ex_db_row", "Dumbbell Row", { history: { sessions: 3, last_date: "2026-12-01" } }),
      ],
      notices: [LOAD, { code: "TIED_SCORES", message: "Some alternatives score the same: their order is not a ranking." }],
      swap_target: null,
    };
    expect(alternativesModel(data, { swappedTo: null })).toEqual({
      kind: "alternatives",
      title: "Instead of Barbell Row",
      stop: null,
      options: [
        { id: "ex_cable_row", name: "Seated Cable Row", why: "Setup: cable station", tradeoff: null, note: null, chosen: false },
        { id: "ex_t_bar", name: "Chest-Supported T-Bar Row", why: "Setup: plate-loaded machine", tradeoff: "Fixed path: less balance demand", note: null, chosen: false },
        // Nothing sets its reasons apart, so its first reason stands; its history does.
        { id: "ex_db_row", name: "Dumbbell Row", why: "Trains upper back, lats as a main target", tradeoff: null, note: "Logged before, last 2026-12-01", chosen: false },
      ],
      notes: ["Some alternatives score the same: their order is not a ranking."],
      load: LOAD.message,
      fine: "Tell your assistant which one you want.",
    });
  });

  it("says when two options are the same choice, puts the stop notice first, and marks the one swapped in", () => {
    const data: AlternativesData = {
      original: { id: "ex_bb_ohp", name: "Overhead Press" },
      alternatives: [alt("a", "Machine Shoulder Press", { equivalent_to: ["b"] }), alt("b", "Smith Machine Shoulder Press", { equivalent_to: ["a"] })],
      notices: [LOAD, { code: "DISCOMFORT_STOP", message: "Pain is a reason to stop and get it checked." }],
      swap_target: { session_id: "ses_1", exercise_occurrence_id: "sx_1" },
    };
    const model = alternativesModel(data, { swappedTo: "b" });
    expect(model.stop).toBe("Pain is a reason to stop and get it checked.");
    expect(model.notes).toEqual([]);
    expect(model.options.map((o) => [o.note, o.chosen])).toEqual([["Same as Smith Machine Shoulder Press: pick either", false], ["Same as Machine Shoulder Press: pick either", true]]);
    expect(model.fine).toBeNull();
  });

  it("draws only alternatives it can name", () => {
    const ok = (data: unknown): Envelope => ({ ok: true, data });
    expect(cardFor(ok({ original: { id: "x", name: "Barbell Row" }, alternatives: [alt("a", "Seated Cable Row")] }))).toBe("alternatives");
    expect(cardFor(ok({ original: { id: "x", name: "Barbell Row" }, alternatives: [] }))).toBe("alternatives");
    expect(cardFor(ok({ original: { id: "x", name: "Barbell Row" }, alternatives: [{ exercise: { id: "a" } }] }))).toBe("unreadable");
    expect(cardFor(ok({ alternatives: [alt("a", "Seated Cable Row")] }))).toBe("unreadable");
  });
});

describe("the Swap buttons, against the real server", () => {
  async function shown() {
    const u = await lifterMidWorkout({ days: 4, equipment: ["full_commercial_gym"] });
    const first = u.exercises[0];
    const c = cardOn(relay(u));
    const result = await relay(u)("exercise_substitute", { exercise_id: first.exercise_id, reason: "equipment", limit: 3 });
    c.card.showResult(result);
    const alternatives = (result.structuredContent as { data: AlternativesData }).data.alternatives;
    return { u, sessionId: u.sessionId, exercises: u.exercises, stored: u.stored, programVersion: u.program.program_version_id, first, c, alternatives };
  }

  it("one button per option; a tap swaps that one for today, once, and the others go", async () => {
    const { u, sessionId, first, c, alternatives, stored, programVersion } = await shown();
    expect(c.view.choices!.map((b) => b?.label)).toEqual(alternatives.map(() => "Swap"));
    expect(c.view.button).toBeNull();

    const tap = choose(c, 1);
    expect(c.view.choices![1]).toMatchObject({ label: "Swapping…", inFlight: true });
    await Promise.all([tap, choose(c, 1), choose(c, 0)]);
    expect(c.sent("workout_swap_exercise")).toHaveLength(1);
    expect(c.sent("workout_swap_exercise")[0]).toMatchObject({ session_id: sessionId, exercise_occurrence_id: first.exercise_occurrence_id, replacement_exercise_id: alternatives[1].exercise.id, expected_version: 1, operation_id: expect.stringMatching(/^card_/) });

    const now = await stored();
    const live = now.exercises.filter((e) => !e.swapped_to).map((e) => e.exercise_name);
    expect(live).toContain(alternatives[1].exercise.name);
    expect(live).not.toContain(first.exercise_name);
    expect(c.view.choices!.every((b) => b === null)).toBe(true);
    expect(options(c).map((o) => o.chosen)).toEqual([false, true, false]);
    expect(c.view.card).toMatchObject({ fine: "Swapped for today. Your program is unchanged." });
    expect(c.view.banner).toBeNull();
    expect(c.said).toEqual([`${alternatives[1].exercise.name} swapped in for ${first.exercise_name}, for today.`]);
    expect(c.told).toEqual([expect.objectContaining({ event: "exercise_swapped", session_id: sessionId, version: now.version, replaced: first.exercise_name, replacement: alternatives[1].exercise.name })]);
    // Today only: the program is the version it was.
    expect((await u.call("program_get", {})).data.program!.version_id).toBe(programVersion);
  });

  it("still swaps after the workout moved on in chat: the tap reads the workout first", async () => {
    const { u, sessionId, exercises, c, alternatives, stored } = await shown();
    await u.call("workout_log_sets", { session_id: sessionId, expected_version: 1, operation_id: op(), groups: [{ exercise_occurrence_id: exercises[1].exercise_occurrence_id, sets: [working(8, lb(100))] }] });
    await choose(c, 0);
    expect(c.sent("workout_swap_exercise")[0]).toMatchObject({ expected_version: 2 });
    expect((await stored()).exercises.some((e) => e.exercise_name === alternatives[0].exercise.name)).toBe(true);
    expect(options(c)[0].chosen).toBe(true);
  });

  it("an exercise the assistant already swapped is not swapped again, and the buttons go", async () => {
    const { u, sessionId, first, c, alternatives } = await shown();
    await u.call("workout_swap_exercise", { session_id: sessionId, exercise_occurrence_id: first.exercise_occurrence_id, replacement_exercise_id: alternatives[2].exercise.id, expected_version: 1, operation_id: op() });
    await choose(c, 0);
    expect(c.sent("workout_swap_exercise")).toEqual([]);
    expect(c.view).toMatchObject({ banner: "Not swapped: this exercise was already swapped. Ask your assistant what's in the workout now." });
    expect(c.view.choices!.every((b) => b === null)).toBe(true);
    expect(options(c).some((o) => o.chosen)).toBe(false);
  });

  it("a finished workout is not changed", async () => {
    const { u, sessionId, c, stored } = await shown();
    await u.call("workout_complete", { session_id: sessionId, expected_version: 1, operation_id: op(), outcome: "partial" });
    await choose(c, 0);
    expect(c.sent("workout_swap_exercise")).toEqual([]);
    expect(c.view).toMatchObject({ banner: "Not swapped: this workout is finished." });
    expect((await stored()).exercises.every((e) => !e.swapped_to)).toBe(true);
  });

  it("when the answer is lost the card doesn't say swapped, and Try again sends the same operation", async () => {
    const w = await lifterMidWorkout({ days: 4, equipment: ["full_commercial_gym"] });
    let lose = true;
    const c = cardOn(async (name, args) => {
      const answer = await relay(w)(name, args);
      if (name === "workout_swap_exercise" && lose) { lose = false; throw new TimeoutError("tools/call", 20_000); }
      return answer;
    });
    c.card.showResult(await relay(w)("exercise_substitute", { exercise_id: w.exercises[0].exercise_id, reason: "equipment", limit: 3 }));
    await choose(c, 0);
    expect(c.view).toMatchObject({ banner: "Couldn't confirm the swap. Try again: it won't swap twice.", button: { label: "Try again" } });
    expect(options(c).some((o) => o.chosen)).toBe(false);
    expect(c.said).toEqual([]);

    await c.view.button!.press();
    const [first, second] = c.sent("workout_swap_exercise");
    expect(second).toEqual(first);
    expect(options(c)[0].chosen).toBe(true);
    expect((await w.stored()).exercises.filter((e) => e.swapped_to)).toHaveLength(1);
  });
});

describe("the alternatives card and a host that misbehaves", () => {
  const data: AlternativesData = {
    original: { id: "ex_bb_row", name: "Barbell Row" },
    alternatives: [alt("ex_cable_row", "Seated Cable Row"), alt("ex_db_row", "Dumbbell Row")],
    notices: [LOAD],
    swap_target: { session_id: "ses_1", exercise_occurrence_id: "sx_1" },
  };
  const result = (d: unknown): ToolResult => ({ content: [], structuredContent: { ok: true, data: d } });
  const session = { id: "ses_1", version: 4, status: "in_progress", title: "Upper A", exercises: [{ exercise_occurrence_id: "sx_1", exercise_name: "Barbell Row", sets: [] }] };
  const history = result({ sessions: [session] });

  it("without a workout to swap in, there are no buttons, only what to say", () => {
    const c = cardOn(async () => history);
    c.card.showResult(result({ ...data, swap_target: null }));
    expect(c.view.choices!.every((b) => b === null)).toBe(true);
    expect(c.view.card).toMatchObject({ fine: "Tell your assistant which one you want." });
  });

  it("a refusal is shown in Lifters Ledger's words, nothing is marked swapped, and the buttons stay", async () => {
    const c = cardOn(async (name) => (name === "workout_history" ? history : { content: [], structuredContent: { ok: false, error: { code: "RATE_LIMITED", message: "Nothing was saved. This account has reached its limit." } } }));
    c.card.showResult(result(data));
    await choose(c, 1);
    expect(c.view).toMatchObject({ banner: "Not swapped. Nothing was saved. This account has reached its limit." });
    expect(options(c).some((o) => o.chosen)).toBe(false);
    expect(c.view.choices!.map((b) => b?.label)).toEqual(["Swap", "Swap"]);
    expect(c.told).toEqual([]);
  });

  it("a yes it can't read is not shown as swapped, and the tap isn't offered again", async () => {
    const c = cardOn(async (name) => (name === "workout_history" ? history : result({ nothing: true })));
    c.card.showResult(result(data));
    await choose(c, 0);
    expect(c.view).toMatchObject({ banner: "Lifters Ledger's answer couldn't be read. Ask your assistant whether the exercise was swapped." });
    expect(options(c).some((o) => o.chosen)).toBe(false);
    expect(c.view.choices!.every((b) => b === null)).toBe(true);
  });

  it("when the workout can't be read, nothing is sent and the tap can be tried again", async () => {
    let fail = true;
    const c = cardOn(async (name) => {
      if (name === "workout_history" && fail) { fail = false; throw new TimeoutError("tools/call", 20_000); }
      return name === "workout_history" ? history : result({ session_id: "ses_1", version: 5, replaced: { exercise_occurrence_id: "sx_1", exercise_name: "Barbell Row", sets_logged: 0 }, replacement: { exercise_occurrence_id: "sx_9", exercise_id: "ex_db_row", exercise_name: "Dumbbell Row" } });
    });
    c.card.showResult(result(data));
    await choose(c, 1);
    expect(c.sent("workout_swap_exercise")).toEqual([]);
    expect(c.view).toMatchObject({ banner: "Couldn't read the workout. Check your signal.", button: { label: "Try again" } });
    await c.view.button!.press();
    expect(c.sent("workout_swap_exercise")).toHaveLength(1);
    expect(options(c)[1].chosen).toBe(true);
  });
});
