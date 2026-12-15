// Starting weights for day one (D-31): a lifter can state what they currently lift for an exercise.
// It is their own stated number, shown as such until a real set is logged, and it is never a set:
// not in history, not in any count, never on another exercise or another account.
import { describe, expect, it } from "vitest";
import { startGuidance, type StatedReference } from "../src/domain/program/start-guidance";
import { todayModel, type Envelope, type NextData } from "../widgets/model";
import { connect, lb, lifterWithProgram, newUser, op, readyUser, working, type Training } from "./mcp-client";

const pounds = (value: number, basis: StatedReference["load"]["basis"] = "total_external"): StatedReference["load"] => ({ value, unit: "lb", basis });
const target = { rep_range: [8, 12] as [number, number], rir_target: 2 };
const said = (reps: number, load: StatedReference["load"], performed_on: string | null = null): StatedReference => ({ reps, load, performed_on, stated_at: "2026-12-09T10:00:00.000Z", source: "lifter_stated" });

describe("start guidance with a stated reference (pure)", () => {
  it("quotes the lifter's own number, in their words, and invents none", () => {
    const g = startGuidance(target, undefined, said(8, pounds(185)));
    expect(g).toEqual({ basis: "stated_reference", stated: said(8, pounds(185)), message: "You said about 185 lb × 8. Start near there and adjust. What you log takes over from there." });
    // The only numbers in the message are the ones the lifter gave.
    expect(g.message.match(/\d+/g)).toEqual(["185", "8"]);
  });

  it("says which way to adjust when the stated reps are outside today's range, still without a number of its own", () => {
    expect(startGuidance(target, undefined, said(3, pounds(225))).message).toBe("You said about 225 lb × 3. That was for fewer reps than today's 8–12, so start lighter and work up. What you log takes over from there.");
    expect(startGuidance({ rep_range: [3, 5], rir_target: 2 }, undefined, said(12, pounds(135))).message).toBe("You said about 135 lb × 12. That was for more reps than today's 3–5, so there may be room to go heavier: work up to it. What you log takes over from there.");
  });

  it("writes the load the way it was stated: per hand, bodyweight, with its date", () => {
    expect(startGuidance(target, undefined, said(10, pounds(60, "per_hand"))).message).toMatch(/^You said about 60 lb each × 10\./);
    expect(startGuidance(target, undefined, said(12, { value: null, unit: null, basis: "bodyweight" })).message).toMatch(/^You said about 12 reps at bodyweight\./);
    expect(startGuidance(target, undefined, said(8, pounds(185), "2026-11-20")).message).toMatch(/^You said about 185 lb × 8 \(2026-11-20\)\./);
  });

  it("logged history always wins, and with neither nothing is prescribed", () => {
    const last = { local_date: "2026-12-01", sets: [{ reps: 8, load: pounds(135), rir: 2 }] };
    const g = startGuidance(target, last, said(8, pounds(185)));
    expect(g.basis).toBe("your_history");
    expect(JSON.stringify(g)).not.toContain("185");
    const none = startGuidance(target, undefined, undefined);
    expect(none.basis).toBe("calibrate");
    expect(none).not.toHaveProperty("stated");
    expect(none).not.toHaveProperty("last_sets");
  });
});

/** What these lifters train with: three days a week in a full gym, intermediate, for size. Every starting weight below is for this plan. */
const THREE_DAYS = { days: 3, equipment: ["full_commercial_gym"], experience: "intermediate", goal: "hypertrophy" } satisfies Training;
type SlotOut = { exercise_id: string; exercise_name: string; start: { basis: string; message: string; stated?: StatedReference } };
const today = async (u: Awaited<ReturnType<typeof readyUser>>) => (await u.call("workout_get_next", {})).data.next!.exercises as SlotOut[];
/** A load on the basis this exercise is logged with. */
const loadFor = async (u: Awaited<ReturnType<typeof readyUser>>, exerciseId: string, value: number) => lb(value, (await u.call("exercise_get", { exercise_id: exerciseId })).data.exercise.load_bases[0]);

describe("reference_set", () => {
  it("day one shows the stated number on the lift it was stated for, and 'first time' on the rest", async () => {
    const u = await lifterWithProgram(THREE_DAYS);
    const before = await today(u);
    expect(before.every((s) => s.start.basis === "calibrate")).toBe(true);

    const lift = before[0];
    const load = await loadFor(u, lift.exercise_id, 185);
    const saved = await u.call("reference_set", { exercise_id: lift.exercise_id, reps: 8, load, operation_id: op() });
    expect(saved.ok, JSON.stringify(saved.error)).toBe(true);
    expect(saved.data).toMatchObject({ reference: { exercise_id: lift.exercise_id, exercise_name: lift.exercise_name, reps: 8, load, performed_on: null, source: "lifter_stated" }, replaced: null });

    const result = await u.call("workout_get_next", {});
    const after = result.data.next!.exercises as SlotOut[];
    expect(after[0].start).toMatchObject({ basis: "stated_reference", stated: { reps: 8, load, source: "lifter_stated" } });
    expect(after[0].start.message).toMatch(/^You said about 185 lb/);
    // A reference for one exercise never appears on another.
    expect(after.slice(1).map((s) => s.start.basis)).toEqual(after.slice(1).map(() => "calibrate"));

    const card = todayModel(result as Envelope<NextData>);
    if (card.kind !== "list") throw new Error("expected a list");
    expect(card.rows[0].note).toMatch(/^You said 185 lb.* × 8/);
    for (const row of card.rows.slice(1)) expect(row.note).toMatch(/^First time/);
  });

  it("is never a set: not in history, not in a workout, not a finished first workout", async () => {
    const u = await lifterWithProgram(THREE_DAYS);
    const lift = (await today(u))[0];
    await u.call("reference_set", { exercise_id: lift.exercise_id, reps: 8, load: await loadFor(u, lift.exercise_id, 185), operation_id: op() });
    expect((await u.call("workout_history", {})).data.sessions).toEqual([]);
    expect((await u.call("exercise_get", { exercise_id: lift.exercise_id })).data.used_before).toBeNull();
    expect((await u.call("profile_get")).data.setup!.next).toBe("first_workout");
    const exported = (await u.call("account_export")).data;
    expect(exported.sessions).toEqual([]);
    expect(exported.stated_references).toMatchObject([{ exercise_id: lift.exercise_id, reps: 8, source: "lifter_stated" }]);
  });

  it("gives way to logged history the moment a work set of that exercise is saved", async () => {
    const u = await lifterWithProgram(THREE_DAYS);
    const next = (await u.call("workout_get_next", {})).data.next;
    const lift = next!.exercises[0] as SlotOut;
    const stated = await loadFor(u, lift.exercise_id, 185);
    await u.call("reference_set", { exercise_id: lift.exercise_id, reps: 8, load: stated, operation_id: op() });

    const started = await u.call("workout_start", { template_id: next!.template_id, operation_id: op() });
    expect(started.data.exercises![0].start.basis).toBe("stated_reference");
    const logged = await u.call("workout_log_sets", {
      session_id: started.data.session_id, expected_version: started.data.version, operation_id: op(),
      groups: [{ exercise_occurrence_id: started.data.exercises![0].exercise_occurrence_id, sets: [working(9, { ...stated, value: 135 })] }],
    });
    expect(logged.ok, JSON.stringify(logged.error)).toBe(true);

    // A new preview reads starting points for every exercise of the program.
    const preview = await u.call("program_preview", { operation_id: op(), generate: { days_per_week: 3 } });
    expect(preview.ok, JSON.stringify(preview.error)).toBe(true);
    const slots = (preview.data.program.templates as { exercises: SlotOut[] }[]).flatMap((t) => t.exercises).filter((s) => s.exercise_id === lift.exercise_id);
    expect(slots.length).toBeGreaterThan(0);
    for (const s of slots) {
      expect(s.start.basis).toBe("your_history");
      expect(JSON.stringify(s.start)).not.toContain("185");
    }

    // Stating one now is saved, and says it won't be used.
    const late = await u.call("reference_set", { exercise_id: lift.exercise_id, reps: 5, load: { ...stated, value: 205 }, operation_id: op() });
    expect(late.ok).toBe(true);
    expect(late.warnings.join(" ")).toMatch(/already have logged sets/);
  });

  it("keeps one per exercise: stating again replaces it and says what it replaced", async () => {
    const u = await readyUser();
    await u.call("reference_set", { exercise_id: "ex_bb_bench", reps: 8, load: lb(185), operation_id: op() });
    const again = await u.call("reference_set", { exercise_id: "ex_bb_bench", reps: 5, load: lb(205), performed_on: "2026-11-20", operation_id: op() });
    expect(again.data).toMatchObject({ reference: { reps: 5, load: lb(205), performed_on: "2026-11-20" }, replaced: { reps: 8, load: lb(185), performed_on: null } });
    expect((await u.call("account_export")).data.stated_references).toMatchObject([{ exercise_id: "ex_bb_bench", reps: 5, load: lb(205) }]);
  });

  it("a retry returns the first receipt, and the same key with other numbers is refused", async () => {
    const u = await readyUser();
    const key = op();
    const first = await u.call("reference_set", { exercise_id: "ex_bb_bench", reps: 8, load: lb(185), operation_id: key });
    const retry = await u.call("reference_set", { exercise_id: "ex_bb_bench", reps: 8, load: lb(185), operation_id: key });
    expect(retry.data).toEqual(first.data);
    expect(retry.warnings.join(" ")).toMatch(/Already saved/);
    expect((await u.call("reference_set", { exercise_id: "ex_bb_bench", reps: 9, load: lb(185), operation_id: key })).error?.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("takes the unit from the profile, and asks when there is none", async () => {
    const u = await readyUser("kg");
    const saved = await u.call("reference_set", { exercise_id: "ex_bb_bench", reps: 5, load: { value: 100, unit: null, basis: "total_external" }, operation_id: op() });
    expect(saved.data.reference.load).toEqual({ value: 100, unit: "kg", basis: "total_external" });
    expect(saved.warnings).toContain("Unit kg taken from your profile.");

    const fresh = await connect(await newUser());
    const asked = await fresh.call("reference_set", { exercise_id: "ex_bb_bench", reps: 5, load: { value: 100, unit: null, basis: "total_external" }, operation_id: op() });
    expect(asked.error).toMatchObject({ code: "NEEDS_CLARIFICATION", message: "Is that weight in lb or kg?" });
  });

  it("refuses what isn't a stated working set, and saves nothing", async () => {
    const u = await readyUser();
    const refused: [Record<string, unknown>, string][] = [
      [{ exercise_id: "ex_not_real", reps: 8, load: lb(185) }, "NOT_FOUND"],
      [{ exercise_id: "ex_bb_bench", reps: 8, load: { value: null, unit: null, basis: "total_external" } }, "INVALID_INPUT"], // no weight
      [{ exercise_id: "ex_bb_bench", reps: 8, load: lb(185), performed_on: "2031-01-01" }, "INVALID_INPUT"], // a date that hasn't happened
      [{ exercise_id: "ex_bb_bench", reps: 8, load: lb(185), performed_on: "2026-02-31" }, "INVALID_INPUT"], // not a date
      [{ exercise_id: "ex_bb_bench", reps: 8, load: lb(60, "per_hand") }, "NEEDS_CLARIFICATION"], // dumbbells on a barbell lift
    ];
    for (const [args, code] of refused) expect((await u.call("reference_set", { ...args, operation_id: op() })).error?.code, JSON.stringify(args)).toBe(code);
    expect((await u.call("reference_set", { exercise_id: "ex_bb_bench", reps: 0, load: lb(185), operation_id: op() }))?.ok).not.toBe(true);
    expect((await u.call("account_export")).data.stated_references).toEqual([]);
  });

  it("another lifter never sees it", async () => {
    const mine = await lifterWithProgram(THREE_DAYS);
    const lift = (await today(mine))[0];
    await mine.call("reference_set", { exercise_id: lift.exercise_id, reps: 8, load: await loadFor(mine, lift.exercise_id, 185), operation_id: op() });
    const other = await lifterWithProgram(THREE_DAYS);
    expect((await today(other)).find((s) => s.exercise_id === lift.exercise_id)?.start.basis).toBe("calibrate");
    expect((await other.call("account_export")).data.stated_references).toEqual([]);
  });
});

describe("the starting-weights setup step", () => {
  it("comes after the program, is optional, and closes on the first stated reference", async () => {
    const u = await lifterWithProgram(THREE_DAYS);
    const setup = async () => (await u.call("profile_get")).data.setup as { next: string; steps: { id: string; status: string; optional?: boolean; question: string }[] };
    const before = await setup();
    expect(before.next).toBe("starting_weights");
    expect(before.steps.map((s) => s.id).slice(-3)).toEqual(["program", "starting_weights", "first_workout"]);
    expect(before.steps.find((s) => s.id === "starting_weights")).toMatchObject({ status: "needed", optional: true });
    await u.call("reference_set", { exercise_id: "ex_bb_bench", reps: 8, load: lb(185), operation_id: op() });
    const after = await setup();
    expect(after.next).toBe("first_workout");
    expect(after.steps.find((s) => s.id === "starting_weights")?.status).toBe("done");
  });
});
