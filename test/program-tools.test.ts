import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { dailyMaintenance } from "../src/storage/account";
import { exerciseById } from "../src/domain/catalog";
import { IMPLEMENT_KIND } from "../src/domain/catalog/types";
import * as programs from "../src/storage/programs";
import { connect, lb, lifterWithProgram, NOW, op, readyUser, working, type Training } from "./mcp-client";

/** A lifter at a commercial gym with a 4-day balanced program previewed (not yet active). */
async function lifterWithPreview(generate: Record<string, unknown> = { days_per_week: 4, session_minutes: 75, experience: "intermediate" }) {
  const u = await readyUser();
  await u.call("profile_update", { patch: { equipment: ["full_commercial_gym"] }, expected_version: 2, operation_id: op() });
  const preview = await u.call("program_preview", { operation_id: op(), generate });
  expect(preview.ok, JSON.stringify(preview.error)).toBe(true);
  return { ...u, preview: preview.data };
}
/** The plan most of these lifters are on: four days a week, 75 minutes, in a full gym, intermediate. */
const FOUR_DAYS = { days: 4, minutes: 75, equipment: ["full_commercial_gym"], experience: "intermediate" } satisfies Training;
const countRows = async (table: string, userId: string) =>
  (await env.DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE user_id = ?`).bind(userId).first<{ n: number }>())!.n;

describe("program_preview", () => {
  it("drafts a full program with labels and start guidance, and activates nothing", async () => {
    const u = await lifterWithPreview();
    const p = u.preview;
    expect(p).toMatchObject({ expected_active_version_id: null, edits_version_id: null, knowledge: { status: "unreviewed" } });
    expect(p.confirmation_token).toMatch(/.{40,}/);
    expect(p.program.policy).toMatchObject({ id: "balanced_hypertrophy", status: "default" });
    expect(p.program.templates).toHaveLength(4);
    const bench = p.program.templates[0].exercises[0];
    expect(bench).toMatchObject({ exercise_id: "ex_bb_bench", exercise_name: "Barbell Bench Press", role: "main", start: { basis: "calibrate" } });
    expect(p.next_step).toMatch(/Only after they agree/);
    expect((await u.call("program_get")).data.program).toBeNull();
    expect(await countRows("program", u.userId)).toBe(0);
  });

  it("drafts another version when asked for a variation, and says which one it is (D-40)", async () => {
    const u = await lifterWithPreview();
    const lifts = (p: typeof u.preview) => p.program.templates.flatMap((t) => t.exercises.map((e) => e.exercise_id));
    const draft = async (variation?: number) => (await u.call("program_preview", { operation_id: op(), generate: { days_per_week: 4, session_minutes: 75, experience: "intermediate", ...(variation === undefined ? {} : { variation }) } })).data!;
    const [again, zero, one, oneAgain] = [await draft(), await draft(0), await draft(1), await draft(1)];
    expect(lifts(again)).toEqual(lifts(u.preview));
    expect(lifts(zero)).toEqual(lifts(u.preview));
    expect(lifts(one)).not.toEqual(lifts(u.preview));
    expect(lifts(oneAgain)).toEqual(lifts(one));
    expect(one.assumptions.join(" ")).toMatch(/Variation 1 of this plan/);
    expect(one.program.templates.map((t) => t.name)).toEqual(u.preview.program.templates.map((t) => t.name));
    // Nothing is active after four drafts.
    expect((await u.call("program_get")).data.program).toBeNull();
  });

  it("uses the kinds of equipment saved on the profile, unless the draft names its own (D-40)", async () => {
    const u = await lifterWithPreview();
    const generate = { days_per_week: 4, session_minutes: 75, experience: "intermediate" } as const;
    const kindsIn = (p: typeof u.preview) => [...new Set(p.program.templates.flatMap((t) => t.exercises.map((e) => IMPLEMENT_KIND[exerciseById(e.exercise_id)!.implement])))].sort();
    const saved = await u.call("profile_update", { patch: { preferred_implements: ["dumbbell", "machine"] }, expected_version: 3, operation_id: op() });
    expect(saved.data!.preferences.preferred_implements).toEqual(["dumbbell", "machine"]);
    expect((await u.call("profile_get")).data.preferences.preferred_implements).toEqual(["dumbbell", "machine"]);

    const fromProfile = (await u.call("program_preview", { operation_id: op(), generate })).data!;
    expect(kindsIn(fromProfile)).toEqual(["dumbbell", "machine"]);
    expect(fromProfile.assumptions).toContain("Preferring dumbbells and machines: one is chosen wherever it fits the slot.");

    const thisDraft = (await u.call("program_preview", { operation_id: op(), generate: { ...generate, prefer_implements: ["cable"] } })).data!;
    expect(thisDraft.assumptions.join(" ")).toMatch(/Preferring cables:/);
    expect(kindsIn(thisDraft)).toContain("cable");

    // An empty list clears it: the next draft is the standard plan again.
    await u.call("profile_update", { patch: { preferred_implements: [] }, expected_version: 4, operation_id: op() });
    const cleared = (await u.call("program_preview", { operation_id: op(), generate })).data!;
    expect(cleared.assumptions.join(" ")).not.toMatch(/Preferring/);
    expect(cleared.program.templates[0].exercises[0].exercise_id).toBe("ex_bb_bench");

    // Only the five kinds are words here; anything else is refused before it is saved.
    const bad = await u.client.callTool({ name: "profile_update", arguments: { patch: { preferred_implements: ["kettlebells"] }, expected_version: 5, operation_id: op() } });
    expect(bad.isError).toBe(true);
    expect((await u.call("profile_get")).data.preferences.preferred_implements).toEqual([]);
  });

  describe("another version of a draft (D-42)", () => {
    type Draft = Awaited<ReturnType<typeof lifterWithPreview>>["preview"];
    const lifts = (p: Draft) => p.program.templates.map((t) => t.exercises.map((e) => e.exercise_id));
    const activate = (who: Awaited<ReturnType<typeof readyUser>>, p: { preview_id: string; confirmation_token?: string; expected_active_version_id?: string | null }) =>
      who.call("program_activate", { preview_id: p.preview_id, confirmation_token: p.confirmation_token!, expected_active_version_id: p.expected_active_version_id ?? null, operation_id: op() });
    const another = (who: Awaited<ReturnType<typeof readyUser>>, previewId: string, operation_id = op()) => who.call("program_preview", { operation_id, another_version_of: previewId });
    const unusedConfirmations = async (userId: string) =>
      (await env.DB.prepare("SELECT count(*) AS n FROM confirmation WHERE user_id = ? AND consumed_at IS NULL").bind(userId).first<{ n: number }>())!.n;

    it("drafts the next variation from the answers the first draft was made with, and closes that draft", async () => {
      // The first draft took its equipment from the profile: a full gym.
      const u = await lifterWithPreview();
      expect(u.preview.variation).toBe(0);
      // The profile changes afterwards: other equipment, and a goal where there was none. Another
      // version of the draft is still a full-gym plan under the policy the draft had.
      expect((await u.call("profile_update", { patch: { equipment: ["bodyweight_only"], goal: "strength" }, expected_version: 3, operation_id: op() })).ok).toBe(true);
      const next = (await another(u, u.preview.preview_id)).data!;
      const asked = (await u.call("program_preview", { operation_id: op(), generate: { days_per_week: 4, session_minutes: 75, experience: "intermediate", equipment: ["full_commercial_gym"], preset: "balanced_hypertrophy", variation: 1 } })).data!;
      expect(next.variation).toBe(1);
      expect(next.program.policy).toEqual(u.preview.program.policy);
      expect(lifts(next)).toEqual(lifts(asked));
      expect(lifts(next)).not.toEqual(lifts(u.preview));
      expect(next.assumptions.join(" ")).toMatch(/Variation 1 of this plan/);

      // The replaced draft is closed and its confirmation withdrawn; the new one activates.
      expect(await unusedConfirmations(u.userId)).toBe(2); // next and asked
      expect((await activate(u, u.preview)).error).toMatchObject({ code: "STALE_PREVIEW", message: expect.stringMatching(/a newer draft took its place/) });
      expect((await u.call("program_get")).data.program).toBeNull();
      expect((await activate(u, next)).ok).toBe(true);
      // What the draft was asked for is the lifter's own data: it is in their export.
      const exported = await programs.exportPrograms(env.DB, u.userId as never);
      expect(exported.program_previews.map((p) => (p.request as { generate: { equipment: string[]; variation: number } }).generate)).toEqual(
        expect.arrayContaining([expect.objectContaining({ equipment: ["full_commercial_gym"], variation: 0 })]),
      );
    });

    it("a retried request gets the same draft back, though the draft it replaced is closed by then", async () => {
      const u = await lifterWithPreview();
      const operation_id = op();
      const first = (await another(u, u.preview.preview_id, operation_id)).data!;
      const again = await another(u, u.preview.preview_id, operation_id);
      expect(again.data).toMatchObject({ preview_id: first.preview_id, variation: 1 });
      expect(again.data!.confirmation_token).toBeUndefined();
      expect(await countRows("program_preview", u.userId)).toBe(2);
    });

    it("replaces only an open draft of the lifter's own", async () => {
      const u = await lifterWithPreview();
      const other = await lifterWithPreview();
      expect((await another(other, u.preview.preview_id)).error).toMatchObject({ code: "NOT_FOUND" });
      expect(await countRows("program_preview", other.userId)).toBe(1);

      const next = (await another(u, u.preview.preview_id)).data!;
      // A draft already replaced is closed: a new request can't draft from it again.
      expect((await another(u, u.preview.preview_id)).error).toMatchObject({ code: "STALE_PREVIEW" });
      expect(await countRows("program_preview", u.userId)).toBe(2);
      // Nor can an activated one be replaced.
      expect((await activate(u, next)).ok).toBe(true);
      expect((await another(u, next.preview_id)).error).toMatchObject({ code: "NOT_FOUND" });
    });

    it("of two requests replacing the same draft at once, one wins", async () => {
      const u = await lifterWithPreview();
      const both = await Promise.all([another(u, u.preview.preview_id), another(u, u.preview.preview_id)]);
      expect(both.map((r) => r.ok).sort()).toEqual([false, true]);
      expect(both.find((r) => !r.ok)!.error).toMatchObject({ code: "STALE_PREVIEW" });
      expect(await countRows("program_preview", u.userId)).toBe(2);
    });

    it("says so when every variation comes out the same, and leaves the draft open", async () => {
      const u = await lifterWithPreview({ days_per_week: 3, experience: "intermediate", equipment: ["bodyweight_only"] });
      const none = await another(u, u.preview.preview_id);
      expect(none.error).toMatchObject({ code: "NOT_FOUND", message: expect.stringMatching(/no other version/), details: { no_other_version: true } });
      expect(await countRows("program_preview", u.userId)).toBe(1);
      expect((await activate(u, u.preview)).ok).toBe(true);
    });

    it("goes back to the standard plan when that is the only other version", async () => {
      // On this list every variation but the standard plan comes out the same.
      const u = await lifterWithPreview({ days_per_week: 4, experience: "beginner", equipment: ["barbell", "squat_rack", "adjustable_bench"] });
      const second = (await another(u, u.preview.preview_id)).data!;
      expect(second.variation).toBe(1);
      expect(lifts(second)).not.toEqual(lifts(u.preview));
      const third = (await another(u, second.preview_id)).data!;
      expect(third.variation).toBe(0);
      expect(lifts(third)).toEqual(lifts(u.preview));
      expect((await another(u, third.preview_id)).data).toMatchObject({ variation: 1 });
    });

    it("is for a generated draft, and goes alone", async () => {
      const u = await lifterWithPreview();
      const own = (await u.call("program_preview", { operation_id: op(), plan: { name: "Mine", templates: [{ name: "Day 1", slots: [{ exercise_id: "ex_bb_bench", sets: 3, rep_range: [6, 10] }] }] } })).data!;
      expect(own.variation).toBeNull();
      expect((await another(u, own.preview_id)).error).toMatchObject({ code: "INVALID_INPUT", message: expect.stringMatching(/no other version/) });
      const id = u.preview.preview_id;
      expect((await u.call("program_preview", { operation_id: op(), another_version_of: id, generate: { days_per_week: 3 } })).error).toMatchObject({ code: "INVALID_INPUT" });
      expect((await u.call("program_preview", { operation_id: op(), another_version_of: id, edit_active: true })).error).toMatchObject({ code: "INVALID_INPUT" });
      expect((await u.call("program_preview", { operation_id: op() })).error).toMatchObject({ code: "INVALID_INPUT" });
      // None of that closed the draft.
      expect((await activate(u, u.preview)).ok).toBe(true);
    });

    it("another version of an edit is still an edit of the active program", async () => {
      const u = await lifterWithPreview();
      const live = (await activate(u, u.preview)).data!;
      const generate = { days_per_week: 4, session_minutes: 75, experience: "intermediate" } as const;
      const edit = (await u.call("program_preview", { operation_id: op(), edit_active: true, generate })).data!;
      const next = (await another(u, edit.preview_id)).data!;
      expect(next).toMatchObject({ edits_version_id: live.program_version_id, expected_active_version_id: live.program_version_id, variation: 1 });
      expect((await activate(u, next)).data).toMatchObject({ program_id: live.program_id, revision: 2 });
    });
  });

  it("asks for equipment instead of assuming it", async () => {
    const u = await readyUser();
    const r = await u.call("program_preview", { operation_id: op(), generate: { days_per_week: 3 } });
    expect(r.error).toMatchObject({ code: "NEEDS_CLARIFICATION", details: { missing: ["equipment"] } });
  });

  it("shows the token only once, even on a retry", async () => {
    const u = await lifterWithPreview();
    const again = await u.call("program_preview", { operation_id: "same-op", generate: { days_per_week: 3, equipment: ["full_commercial_gym"] } });
    const replay = await u.call("program_preview", { operation_id: "same-op", generate: { days_per_week: 3, equipment: ["full_commercial_gym"] } });
    expect(again.data.confirmation_token).toBeDefined();
    expect(replay.data.preview_id).toBe(again.data.preview_id);
    expect(replay.data.confirmation_token).toBeUndefined();
    expect(replay.warnings.join(" ")).toMatch(/shown only once/);
  });
});

describe("program_activate", () => {
  it("refuses a made-up or another user's token, and activates with the real one exactly once", async () => {
    const u = await lifterWithPreview();
    const other = await lifterWithPreview();
    const base = { preview_id: u.preview.preview_id, expected_active_version_id: null };
    expect((await u.call("program_activate", { ...base, confirmation_token: "trust-me", operation_id: op() })).error?.code).toBe("STALE_PREVIEW");
    expect((await u.call("program_activate", { ...base, confirmation_token: other.preview.confirmation_token, operation_id: op() })).error?.code).toBe("STALE_PREVIEW");
    expect(await countRows("program", u.userId)).toBe(0);

    const key = op();
    const act = await u.call("program_activate", { ...base, confirmation_token: u.preview.confirmation_token, operation_id: key });
    expect(act.data).toMatchObject({ revision: 1, previous_version_id: null });
    const replay = await u.call("program_activate", { ...base, confirmation_token: u.preview.confirmation_token, operation_id: key });
    expect(replay.data).toEqual(act.data);
    expect(await countRows("program_version", u.userId)).toBe(1);
    // A consumed preview can't be activated again under a new key.
    expect((await u.call("program_activate", { ...base, confirmation_token: u.preview.confirmation_token, operation_id: op() })).ok).toBe(false);
  });

  it("can't activate someone else's preview", async () => {
    const u = await lifterWithPreview();
    const mallory = await readyUser();
    const r = await mallory.call("program_activate", { preview_id: u.preview.preview_id, confirmation_token: u.preview.confirmation_token, expected_active_version_id: null, operation_id: op() });
    expect(r.error?.code).toBe("NOT_FOUND");
  });

  it("rejects an expired preview", async () => {
    const u = await lifterWithPreview();
    const later = await connect(u.userId, () => new Date(Date.parse(NOW) + 61 * 60_000).toISOString());
    const r = await later.call("program_activate", { preview_id: u.preview.preview_id, confirmation_token: u.preview.confirmation_token, expected_active_version_id: null, operation_id: op() });
    expect(r.error?.code).toBe("STALE_PREVIEW");
  });

  it("refuses to activate over a program that changed since the preview (compare-and-swap)", async () => {
    const u = await lifterWithPreview();
    const second = (await u.call("program_preview", { operation_id: op(), generate: { days_per_week: 3 } })).data;
    await u.call("program_activate", { preview_id: u.preview.preview_id, confirmation_token: u.preview.confirmation_token, expected_active_version_id: null, operation_id: op() });
    const stale = await u.call("program_activate", { preview_id: second.preview_id, confirmation_token: second.confirmation_token, expected_active_version_id: null, operation_id: op() });
    expect(stale.error).toMatchObject({ code: "VERSION_CONFLICT", details: { next_action: "REFETCH_AND_RECONCILE" } });
    expect(await countRows("program_version", u.userId)).toBe(1);
  });
});

describe("training the program", () => {
  it("next → start → log against targets → complete, then the rotation moves on", async () => {
    const u = await lifterWithProgram(FOUR_DAYS);
    const next = await u.call("workout_get_next");
    expect(next.data.next).toMatchObject({ name: "Upper A", position: "1 of 4", last_program_workout: null });
    expect(next.data.next!.exercises[0]).toMatchObject({ exercise_id: "ex_bb_bench", sets: 3, rep_range: [6, 10], rir_target: 2, start: { basis: "calibrate" } });

    const start = await u.call("workout_start", { template_id: next.data.next!.template_id, operation_id: op() });
    expect(start.data).toMatchObject({ title: "Upper A", program: { template_name: "Upper A" } });
    const bench = start.data.exercises![0];
    expect(bench.prescribed).toMatchObject({ sets: 3, rep_range: [6, 10] });

    const logged = await u.call("workout_log_sets", {
      session_id: start.data.session_id, expected_version: 1, operation_id: op(),
      groups: [{ exercise_occurrence_id: bench.exercise_occurrence_id, sets: [working(10, lb(185)), working(8, lb(185)), { ...working(5, lb(185)), set_type: "warmup" }] }],
    });
    expect(logged.ok).toBe(true);
    const view = (await u.call("workout_history", { session_id: start.data.session_id })).data.sessions[0];
    expect(view.exercises[0].prescribed!.progress).toEqual({ work_sets_logged: 2, sets_prescribed: 3, below_rep_range: 0, above_rep_range: 0 });

    const done = await u.call("workout_complete", { session_id: start.data.session_id, expected_version: 2, operation_id: op(), outcome: "completed" });
    expect(done.data.status).toBe("completed");
    expect(done.warnings.join(" ")).toMatch(/Logged 2 of \d+ prescribed work sets/);

    const after = await u.call("workout_get_next");
    expect(after.data.next).toMatchObject({ name: "Lower A", position: "2 of 4", last_program_workout: { template_name: "Upper A", status: "completed" } });
  });

  it("starting weights come only from the lifter's own last sets of that exercise", async () => {
    const stranger = await readyUser();
    const ss = await stranger.call("workout_start", { ad_hoc_label: "Bench day", operation_id: op() });
    await stranger.call("workout_log_sets", { session_id: ss.data.session_id, expected_version: 1, operation_id: op(), groups: [{ exercise_id: "ex_lat_pulldown", sets: [working(12, lb(300, "machine_display"))] }] });
    const u = await lifterWithProgram(FOUR_DAYS);
    const upperA = u.program.templates[0];
    const s1 = await u.call("workout_start", { template_id: upperA.template_id, operation_id: op() });
    await u.call("workout_log_sets", {
      session_id: s1.data.session_id, expected_version: 1, operation_id: op(),
      groups: [{ exercise_occurrence_id: s1.data.exercises![0].exercise_occurrence_id, sets: [working(9, lb(185)), working(8, lb(185))] }],
    });
    await u.call("workout_complete", { session_id: s1.data.session_id, expected_version: 2, operation_id: op(), outcome: "partial" });
    // Out of order: go straight back to Upper A.
    const s2 = await u.call("workout_start", { template_id: upperA.template_id, operation_id: op() });
    expect(s2.data.exercises![0].start).toMatchObject({ basis: "your_history", last_sets: [{ reps: 9, load: { value: 185, unit: "lb" } }, { reps: 8 }] });
    expect(s2.data.exercises![1].start.basis).toBe("calibrate");
    // A stranger's lat pulldowns are not my history.
    expect(s2.data.exercises!.find((e: any) => e.exercise_id === "ex_lat_pulldown")!.start.basis).toBe("calibrate");
  });

  it("allows one program workout at a time and ad hoc sessions alongside", async () => {
    const u = await lifterWithProgram(FOUR_DAYS);
    const [a, b] = u.program.templates;
    expect((await u.call("workout_start", { template_id: a.template_id, operation_id: op() })).ok).toBe(true);
    const second = await u.call("workout_start", { template_id: b.template_id, operation_id: op() });
    expect(second.error).toMatchObject({ code: "INVALID_INPUT", details: { session_id: expect.any(String) } });
    expect((await u.call("workout_start", { ad_hoc_label: "Extra arms", operation_id: op() })).ok).toBe(true);
    expect((await u.call("workout_start", { template_id: a.template_id, ad_hoc_label: "x", operation_id: op() })).error?.code).toBe("INVALID_INPUT");
  });

  it("a missed day changes nothing: the rotation follows workouts, not dates", async () => {
    const u = await lifterWithProgram(FOUR_DAYS);
    const third = u.program.templates[2];
    const s = await u.call("workout_start", { template_id: third.template_id, operation_id: op() });
    await u.call("workout_complete", { session_id: s.data.session_id, expected_version: 1, operation_id: op(), outcome: "abandoned" });
    const later = await connect(u.userId, () => "2026-12-20T18:00:00.000Z");
    expect((await later.call("workout_get_next")).data.next).toMatchObject({ name: "Lower B", position: "4 of 4" });
  });

  it("another user can't start my program's workouts", async () => {
    const u = await lifterWithProgram(FOUR_DAYS);
    const mallory = await lifterWithProgram(FOUR_DAYS);
    const r = await mallory.call("workout_start", { template_id: u.program.templates[0].template_id, operation_id: op() });
    expect(r.error?.code).toBe("NOT_FOUND");
  });
});

describe("workout_swap_exercise", () => {
  it("moves the remaining targets to the replacement, keeps logged sets, leaves the program alone", async () => {
    const u = await lifterWithProgram(FOUR_DAYS);
    const s = await u.call("workout_start", { template_id: u.program.templates[0].template_id, operation_id: op() });
    const bench = s.data.exercises![0];
    await u.call("workout_log_sets", { session_id: s.data.session_id, expected_version: 1, operation_id: op(), groups: [{ exercise_occurrence_id: bench.exercise_occurrence_id, sets: [working(8, lb(185))] }] });
    const swap = await u.call("workout_swap_exercise", {
      session_id: s.data.session_id, exercise_occurrence_id: bench.exercise_occurrence_id, replacement_exercise_id: "ex_db_bench", expected_version: 2, operation_id: op(),
    });
    expect(swap.data).toMatchObject({ version: 3, replaced: { exercise_name: "Barbell Bench Press", sets_logged: 1 }, replacement: { exercise_id: "ex_db_bench", start: { basis: "calibrate" } } });
    expect(swap.data.note).toMatch(/Nothing carries over/);
    await u.call("workout_log_sets", {
      session_id: s.data.session_id, expected_version: 3, operation_id: op(),
      groups: [{ exercise_occurrence_id: swap.data.replacement.exercise_occurrence_id, sets: [working(10, { value: 70, unit: "lb", basis: "per_hand" })] }],
    });
    const view = (await u.call("workout_history", { session_id: s.data.session_id })).data.sessions[0];
    const orig = view.exercises.find((e: any) => e.exercise_occurrence_id === bench.exercise_occurrence_id);
    const repl = view.exercises.find((e: any) => e.exercise_id === "ex_db_bench");
    expect(orig).toMatchObject({ swapped_to: repl!.exercise_occurrence_id, sets: [{ reps: 8 }] });
    expect(repl).toMatchObject({ replaces_occurrence_id: bench.exercise_occurrence_id, prescribed: { sets: 3, progress: { work_sets_logged: 2, sets_prescribed: 3 } } });
    expect((await u.call("program_get")).data.program!.templates[0].slots[0].exercise_id).toBe("ex_bb_bench");
    const twice = await u.call("workout_swap_exercise", {
      session_id: s.data.session_id, exercise_occurrence_id: bench.exercise_occurrence_id, replacement_exercise_id: "ex_machine_chest_press", expected_version: 4, operation_id: op(),
    });
    expect(twice.error?.code).toBe("INVALID_INPUT");
  });
});

describe("program_version.source", () => {
  const storedSource = async (userId: string, versionId: string) =>
    (await env.DB.prepare("SELECT source FROM program_version WHERE user_id = ? AND id = ?").bind(userId, versionId).first<{ source: string }>())!.source;

  it("is 'generated' for a generated program and 'custom' for the user's own plan", async () => {
    const u = await lifterWithProgram(FOUR_DAYS);
    expect(await storedSource(u.userId, u.program.program_version_id)).toBe("generated");

    const preview = await u.call("program_preview", {
      operation_id: op(), edit_active: true,
      plan: { name: "Mine", templates: [{ name: "Day 1", slots: [{ exercise_id: "ex_bb_bench", sets: 3, rep_range: [6, 10] }] }] },
    });
    expect(preview.ok, JSON.stringify(preview.error)).toBe(true);
    const act = await u.call("program_activate", { preview_id: preview.data.preview_id, confirmation_token: preview.data.confirmation_token, expected_active_version_id: u.program.program_version_id, operation_id: op() });
    expect(act.ok, JSON.stringify(act.error)).toBe(true);
    expect(act.data.program_version_id).not.toBe(u.program.program_version_id);
    expect(await storedSource(u.userId, act.data.program_version_id)).toBe("custom");
  });
});

describe("editing a program keeps history intact", () => {
  it("a new version replaces the targets for future workouts only", async () => {
    const u = await lifterWithProgram(FOUR_DAYS);
    const s = await u.call("workout_start", { template_id: u.program.templates[0].template_id, operation_id: op() });
    await u.call("workout_complete", { session_id: s.data.session_id, expected_version: 1, operation_id: op(), outcome: "partial" });

    const current = (await u.call("program_get")).data.program;
    const edit = await u.call("program_preview", {
      operation_id: op(), edit_active: true,
      plan: { name: "My Upper/Lower", days_per_week: 4, templates: current!.templates.map((t: any) => ({ name: t.name, slots: t.slots.map((x: any) => ({ exercise_id: x.exercise_id, sets: x.exercise_id === "ex_bb_bench" ? 5 : x.sets, rep_range: x.rep_range })) })) },
    });
    expect(edit.data).toMatchObject({ edits_version_id: current!.version_id, expected_active_version_id: current!.version_id, program: { policy: { id: "manual" } } });
    const act = await u.call("program_activate", { preview_id: edit.data.preview_id, confirmation_token: edit.data.confirmation_token, expected_active_version_id: current!.version_id, operation_id: op() });
    expect(act.data).toMatchObject({ program_id: current!.program_id, revision: 2, previous_version_id: current!.version_id });

    expect((await u.call("program_get")).data.program!.templates[0].slots[0].sets).toBe(5);
    const old = (await u.call("workout_history", { session_id: s.data.session_id })).data.sessions[0];
    expect(old.exercises[0].prescribed!.sets).toBe(3);
    // The rotation carries on across versions.
    expect((await u.call("workout_get_next")).data.next!.name).toBe("Lower A");
  });
});

describe("programs and the user's data rights", () => {
  it("export includes programs; deletion purges them", async () => {
    const u = await lifterWithProgram(FOUR_DAYS);
    const exp = await u.call("account_export");
    expect(exp.data.programs).toHaveLength(1);
    expect(exp.data.programs![0].versions[0].templates).toHaveLength(4);
    const token = (await u.call("account_delete_preview")).data;
    expect(token.will_delete.programs).toBe(1);
    await u.call("account_delete", { confirmation_token: token.confirmation_token, operation_id: op() });
    await dailyMaintenance(env.DB, "2027-01-01T00:00:00.000Z");
    for (const t of ["program", "program_version", "program_template", "program_slot", "program_preview"]) expect(await countRows(t, u.userId), t).toBe(0);
  });
});

describe("starting-weight guidance (D-16)", () => {
  it("answers for every exercise from one read of history: the lifter's own last work sets, or how to calibrate", async () => {
    const u = await readyUser();
    const started = await u.call("workout_start", { ad_hoc_label: "Push", operation_id: op() });
    const logged = await u.call("workout_log_sets", {
      session_id: started.data.session_id, expected_version: started.data.version, operation_id: op(),
      groups: [{ exercise_id: "ex_bb_bench", sets: [{ ...working(5, lb(135)), set_type: "warmup" }, working(8, lb(185), 2), working(7, lb(185), 1)] }],
    });
    expect(logged.ok, JSON.stringify(logged.error)).toBe(true);

    const start = await programs.startGuide(env.DB, u.userId, ["ex_bb_bench", "ex_bb_row"]);
    const target = { rep_range: [6, 10] as [number, number], rir_target: 2 };
    // The warm-up is not a starting point; the two work sets are, exactly as stored.
    expect(start("ex_bb_bench", target)).toMatchObject({ basis: "your_history", last_sets: [{ reps: 8, load: lb(185), rir: 2 }, { reps: 7, load: lb(185), rir: 1 }] });
    expect(start("ex_bb_row", target)).toEqual({ basis: "calibrate", message: expect.stringContaining("about 10 reps with 2 left in reserve") });
    // An exercise whose history was never read gets no answer, rather than a false "no history".
    expect(() => start("ex_db_bench", target)).toThrow(/not read/);
  });
});

