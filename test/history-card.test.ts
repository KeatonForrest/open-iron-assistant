// The history card: what training_summary (D-30) returned, drawn. Every figure on it is one the
// server sent; the card adds nothing up except the weeks it was given, and estimates nothing.
import { describe, expect, it } from "vitest";
import { exerciseById } from "../src/domain/catalog";
import type { ToolResult } from "../widgets/bridge";
import { cardFor, historyModel, type Envelope, type HistoryData, type HistoryModel } from "../widgets/model";
import { cardOn, connect, lb, newUser, op, relay, working } from "./mcp-client";

const top = (value: number | null, reps: number | null, local_date: string) => ({ value, reps, local_date });
const WEEKS: HistoryData["weeks"] = [
  { from_date: "2026-11-16", to_date: "2026-11-22", workouts: 2, direct_sets: { chest: 6, upper_back: 3, lats: 3 } },
  { from_date: "2026-11-23", to_date: "2026-11-29", workouts: 1, direct_sets: { chest: 4, front_delts: 2 } },
];
const BASE: HistoryData = {
  timezone: "America/Los_Angeles",
  exercise_id: null,
  period: { from_date: "2026-11-16", to_date: "2026-11-29", weeks: 2 },
  weeks: WEEKS,
  exercises: [
    { exercise_id: "ex_bb_bench", exercise_name: "Barbell Bench Press", load_basis: "total_external", unit: "lb", work_sets: 10, best: top(195, 5, "2026-11-25"), by_week: [top(185, 8, "2026-11-18"), top(195, 5, "2026-11-25")] },
    { exercise_id: "ex_db_row", exercise_name: "One-Arm Dumbbell Row", load_basis: "per_hand", unit: "lb", work_sets: 3, best: top(60, 10, "2026-11-18"), by_week: [top(60, 10, "2026-11-18"), null] },
    { exercise_id: "ex_pull_up", exercise_name: "Pull-Up", load_basis: "bodyweight", unit: null, work_sets: 2, best: top(null, 9, "2026-11-20"), by_week: [top(null, 9, "2026-11-20"), null] },
    { exercise_id: "ex_plank", exercise_name: "Plank", load_basis: "bodyweight", unit: null, work_sets: 2, best: null, by_week: [null, null] },
  ],
  sessions: { started: 3, finished_per_week: 1, by_status: { in_progress: 0, completed: 1, partial: 1, abandoned: 1 } },
  prescribed_vs_performed: { program_workouts: 2, work_sets_prescribed: 20, work_sets_logged: 17, workouts_short: 1 },
};

describe("the history card's model (pure)", () => {
  it("shows the period, what was trained, each lift's best as logged, and work sets per muscle by week", () => {
    expect(historyModel(BASE)).toEqual({
      kind: "history",
      title: "Your training",
      tag: "Last 2 weeks",
      sub: "2026-11-16 to 2026-11-29",
      facts: ["3 workouts started, 2 finished", "Program work: 17 of 20 planned sets, 1 workout short"],
      rowsTitle: "Best sets, most-trained lifts first",
      rows: [
        { name: "Barbell Bench Press", figure: "195 lb × 5", note: "10 work sets · best on 2026-11-25" },
        { name: "One-Arm Dumbbell Row", figure: "60 lb each × 10", note: "3 work sets · best on 2026-11-18" },
        { name: "Pull-Up", figure: "Bodyweight × 9", note: "2 work sets · best on 2026-11-20" },
        // Timed holds have no best: the card says so and puts no number there.
        { name: "Plank", figure: "Not ranked", note: "2 work sets" },
      ],
      more: null,
      // Most work first; a week with none of a muscle is a 0 the server implied by leaving it out.
      muscles: { caption: "Work sets per muscle, by week (oldest first)", max: 6, rows: [{ name: "Chest", counts: [6, 4] }, { name: "Lats", counts: [3, 0] }, { name: "Upper back", counts: [3, 0] }, { name: "Front delts", counts: [0, 2] }] },
      empty: null,
    } satisfies HistoryModel);
  });

  it("lists the six most-trained lifts, whatever order they arrive in, and says how many more there are", () => {
    // Work sets 1, 2, … 9 in arrival order: the card puts the most-trained first.
    const many = Array.from({ length: 9 }, (_, i) => ({ ...BASE.exercises[0], exercise_id: `ex_${i}`, exercise_name: `Lift ${i}`, work_sets: i + 1 }));
    const model = historyModel({ ...BASE, exercises: many });
    expect(model.rows.map((r) => r.name)).toEqual(["Lift 8", "Lift 7", "Lift 6", "Lift 5", "Lift 4", "Lift 3"]);
    expect(model.more).toBe("And 3 more lifts. Ask your assistant about any one.");
  });

  it("leaves out what the server left unknown: no program comparison, no session count", () => {
    const model = historyModel({ ...BASE, sessions: null, prescribed_vs_performed: null, period: { ...BASE.period, weeks: 1 }, weeks: [WEEKS[1]], exercises: [] });
    expect(model).toMatchObject({ tag: "Last 7 days", facts: [], rows: [], muscles: null, empty: "Nothing logged in these weeks." });
  });

  it("for one lift, shows its top set week by week, and tells a week off from a week with nothing to rank", () => {
    const bench = { ...BASE.exercises[0], work_sets: 5, by_week: [top(185, 8, "2026-11-18"), null, null] };
    const weeks = [{ ...WEEKS[0], workouts: 1 }, { ...WEEKS[1], workouts: 0 }, { from_date: "2026-11-30", to_date: "2026-12-06", workouts: 1, direct_sets: {} }];
    const model = historyModel({ ...BASE, exercise_id: "ex_bb_bench", period: { from_date: "2026-11-16", to_date: "2026-12-06", weeks: 3 }, weeks, exercises: [bench], sessions: null, prescribed_vs_performed: null });
    expect(model).toEqual({
      kind: "history",
      title: "Barbell Bench Press",
      tag: "Last 3 weeks",
      sub: "2026-11-16 to 2026-12-06",
      facts: ["In 2 workouts · 5 work sets", "Best: 195 lb × 5 on 2026-11-25"],
      rowsTitle: "Top set each week",
      rows: [
        { name: "2026-11-16 to 2026-11-22", figure: "185 lb × 8", note: null },
        { name: "2026-11-23 to 2026-11-29", figure: "Not done", note: null },
        { name: "2026-11-30 to 2026-12-06", figure: "No set to rank", note: null },
      ],
      more: null,
      muscles: null,
      empty: null,
    } satisfies HistoryModel);
  });

  it("one lift loaded two ways is two lines a week, never one comparison", () => {
    const kg = { ...BASE.exercises[0], unit: "kg" as const, work_sets: 2, best: top(80, 5, "2026-11-25"), by_week: [null, top(80, 5, "2026-11-25")] };
    const model = historyModel({ ...BASE, exercise_id: "ex_bb_bench", exercises: [BASE.exercises[0], kg], sessions: null, prescribed_vs_performed: null });
    expect(model.facts).toEqual(["In 3 workouts · 12 work sets", "Best: 195 lb × 5 on 2026-11-25", "Best: 80 kg × 5 on 2026-11-25"]);
    expect(model.rows).toEqual([
      { name: "2026-11-16 to 2026-11-22", figure: "185 lb × 8", note: null },
      { name: "2026-11-23 to 2026-11-29", figure: "195 lb × 5", note: "80 kg × 5" },
    ]);
  });

  it("a result that doesn't name a lift at all is all training, never one lift", () => {
    const { exercise_id: _gone, ...older } = BASE;
    expect(cardFor({ ok: true, data: older })).toBe("history");
    expect(historyModel(older as HistoryData)).toMatchObject({ title: "Your training", rowsTitle: "Best sets, most-trained lifts first" });
  });

  it("one lift with nothing logged says so", () => {
    const model = historyModel({ ...BASE, exercise_id: "ex_bb_bench", exercises: [], weeks: WEEKS.map((w) => ({ ...w, workouts: 0, direct_sets: {} })), sessions: null, prescribed_vs_performed: null });
    expect(model).toMatchObject({ title: "Your training", facts: [], rows: [], empty: "No sets of that lift in these weeks." });
  });

  it("draws only a summary it can read", () => {
    const ok = (data: unknown): Envelope => ({ ok: true, data });
    expect(cardFor(ok(BASE))).toBe("history");
    expect(cardFor(ok({ ...BASE, exercises: [{ ...BASE.exercises[0], by_week: [null] }] }))).toBe("unreadable"); // a week short
    expect(cardFor(ok({ ...BASE, exercises: [{ ...BASE.exercises[0], best: { value: "195", reps: 5, local_date: "2026-11-25" } }] }))).toBe("unreadable");
    expect(cardFor(ok({ ...BASE, weeks: [WEEKS[0]] }))).toBe("unreadable"); // fewer weeks than the period says
    expect(cardFor(ok({ ...BASE, weeks: [WEEKS[0], { ...WEEKS[1], direct_sets: { chest: "4" } }] }))).toBe("unreadable");
  });
});

describe("the history card, against the real server", () => {
  const at = (date: string) => `${date}T20:00:00.000Z`; // noon in Los Angeles
  const bodyweight = (reps: number) => working(reps, { value: null, unit: null, basis: "bodyweight" });

  async function trained() {
    const userId = await newUser(at("2026-10-01"));
    let clock = at("2026-11-29");
    const u = await connect(userId, () => clock);
    await u.call("profile_update", { patch: { weight_unit: "lb", timezone: "America/Los_Angeles" }, expected_version: 1, operation_id: op() });
    const workout = async (date: string, groups: { exercise_id: string; sets: object[] }[]) => {
      clock = at(date);
      const s = await u.call("workout_start", { ad_hoc_label: `Workout ${date}`, operation_id: op() });
      const logged = await u.call("workout_log_sets", { session_id: s.data.session_id, expected_version: s.data.version, operation_id: op(), groups });
      expect(logged.ok, JSON.stringify(logged.error)).toBe(true);
      expect((await u.call("workout_complete", { session_id: s.data.session_id, expected_version: logged.data.version, operation_id: op(), outcome: "completed" })).ok).toBe(true);
      clock = at("2026-11-29");
    };
    await workout("2026-11-18", [{ exercise_id: "ex_bb_bench", sets: [working(8, lb(185)), working(7, lb(185))] }, { exercise_id: "ex_db_row", sets: [working(10, { value: 60, unit: "lb", basis: "per_hand" })] }]);
    await workout("2026-11-25", [{ exercise_id: "ex_bb_bench", sets: [working(5, lb(195)), working(8, lb(185))] }, { exercise_id: "ex_pull_up", sets: [bodyweight(9)] }]);
    return u;
  }
  function shown(result: ToolResult) {
    const c = cardOn(async () => { throw new Error("the history card calls no tool"); }, { updates: false, tool: "training_summary" });
    c.card.showResult(result);
    return c.view;
  }

  it("draws two weeks of logged training with figures that come from the sets", async () => {
    const u = await trained();
    const view = shown(await relay(u)("training_summary", { weeks: 2 }));
    const name = (id: string) => exerciseById(id)!.name;
    expect(view.button).toBeNull();
    expect(view.card).toMatchObject({
      kind: "history",
      tag: "Last 2 weeks",
      sub: "2026-11-16 to 2026-11-29",
      facts: ["2 workouts started, 2 finished"],
      rows: [
        { name: name("ex_bb_bench"), figure: "195 lb × 5", note: "4 work sets · best on 2026-11-25" },
        { name: name("ex_db_row"), figure: "60 lb each × 10", note: "1 work set · best on 2026-11-18" },
        { name: name("ex_pull_up"), figure: "Bodyweight × 9", note: "1 work set · best on 2026-11-25" },
      ],
    });
    const chest = (view.card as HistoryModel).muscles!.rows.find((r) => r.name === "Chest");
    expect(chest?.counts).toEqual([2, 2]);
  });

  it("draws one lift week by week", async () => {
    const u = await trained();
    const view = shown(await relay(u)("training_summary", { weeks: 3, exercise_id: "ex_bb_bench" }));
    expect(view.card).toMatchObject({
      kind: "history",
      title: exerciseById("ex_bb_bench")!.name,
      facts: ["In 2 workouts · 4 work sets", "Best: 195 lb × 5 on 2026-11-25"],
      rows: [
        { name: "2026-11-09 to 2026-11-15", figure: "Not done" },
        { name: "2026-11-16 to 2026-11-22", figure: "185 lb × 8" },
        { name: "2026-11-23 to 2026-11-29", figure: "195 lb × 5" },
      ],
    });
  });

  it("the server instructions send history questions to training_summary", async () => {
    const u = await trained();
    expect(u.client.getInstructions()).toContain("For how training or one lift has been going, call training_summary and report only its figures");
  });

  it("a refusal is shown in the server's words", async () => {
    const u = await trained();
    const view = shown(await relay(u)("training_summary", { exercise_id: "ex_no_such_lift" }));
    expect(view.card).toMatchObject({ kind: "message", title: "No summary" });
  });
});
