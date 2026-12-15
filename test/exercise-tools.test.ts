import { describe, expect, it } from "vitest";
import { lb, op, readyUser, working } from "./mcp-client";

async function userWhoBenched() {
  const u = await readyUser();
  const start = await u.call("workout_start", { ad_hoc_label: "Push", operation_id: op() });
  await u.call("workout_log_sets", {
    session_id: start.data.session_id, expected_version: 1, operation_id: op(),
    groups: [{ exercise_id: "ex_bb_bench", sets: [working(8, lb(225))] }, { exercise_id: "ex_cable_lateral_raise", sets: [working(15, lb(20, "machine_display"))] }],
  });
  return { ...u, sessionId: start.data.session_id as string };
}

describe("exercise_search with context", () => {
  it("resolves 'bench' to the barbell bench already in this workout, and says why", async () => {
    const u = await userWhoBenched();
    expect((await u.call("exercise_search", { query: "bench" })).data.status).toBe("ambiguous");
    const r = await u.call("exercise_search", { query: "bench", session_id: u.sessionId });
    expect(r.data).toMatchObject({ status: "resolved", resolved_by: "session", exercise: { id: "ex_bb_bench" } });
    expect(r.data.exercise!.used_before).toEqual({ sessions: 1, last_date: "2026-11-29" });
  });

  it("puts what the lifter has done before first, and only their own history", async () => {
    const u = await userWhoBenched();
    const stranger = await readyUser();
    const mine = await u.call("exercise_search", { query: "lateral raise" });
    expect(mine.data.candidates![0]).toMatchObject({ id: "ex_cable_lateral_raise", used_before: { sessions: 1 } });
    const theirs = await stranger.call("exercise_search", { query: "lateral raise" });
    expect(theirs.data.candidates!.every((c: any) => c.used_before === null)).toBe(true);
  });

  it("refuses another user's workout as context", async () => {
    const u = await userWhoBenched();
    const stranger = await readyUser();
    expect((await stranger.call("exercise_search", { query: "bench", session_id: u.sessionId })).error?.code).toBe("NOT_FOUND");
  });
});

describe("exercise_get", () => {
  it("explains an exercise: muscles, cues, load convention, catalog changes and own history", async () => {
    const u = await userWhoBenched();
    const r = await u.call("exercise_get", { exercise_id: "ex_chest_supported_row" });
    expect(r.data.catalog_version).toBe("catalog-v3");
    expect(r.data.exercise).toMatchObject({ id: "ex_chest_supported_row", primary: expect.any(Array), cues: expect.any(Array), load_bases: expect.any(Array) });
    expect(r.data.catalog_changes[0].change).toMatch(/t bar row/);
    expect(r.data.used_before).toBeNull();
    expect((await u.call("exercise_get", { exercise_id: "ex_bb_bench" })).data.used_before).toMatchObject({ sessions: 1 });
    expect((await u.call("exercise_get", { exercise_id: "ex_made_up" })).error?.code).toBe("NOT_FOUND");
  });
});

describe("exercise_substitute", () => {
  it("uses the profile's equipment and exclusions, starts from own history, and writes nothing", async () => {
    const u = await userWhoBenched();
    await u.call("profile_update", {
      patch: { equipment: ["dumbbells_and_bench", "cable_station"], excluded_exercises: ["ex_db_fly"], goal: "hypertrophy" },
      expected_version: 2, operation_id: op(),
    });
    const before = await u.call("account_export");
    const r = await u.call("exercise_substitute", { exercise_id: "ex_bb_bench", reason: "equipment" });
    expect(r.data).toMatchObject({ goal_used: "hypertrophy", equipment_source: "profile", policy_version: "substitution-v1", original: { id: "ex_bb_bench" } });
    const ids = r.data.alternatives.map((a: any) => a.exercise.id);
    expect(ids[0]).toBe("ex_db_bench");
    expect(ids).not.toContain("ex_db_fly");
    expect(ids).not.toContain("ex_machine_chest_press");
    for (const a of r.data.alternatives) expect(a).toMatchObject({ score: expect.any(Number), band: expect.any(String), reasons: expect.any(Array), tradeoffs: expect.any(Array), load_guidance: expect.any(String) });
    const after = await u.call("account_export");
    expect({ ...after.data, exported_at: null }).toEqual({ ...before.data, exported_at: null });
  });

  it("lets the request override equipment and goal, and warns a strength lifter", async () => {
    const u = await userWhoBenched();
    const r = await u.call("exercise_substitute", { exercise_id: "ex_bb_bench", reason: "preference", goal: "strength", available_equipment: ["full_commercial_gym"] });
    expect(r.data).toMatchObject({ goal_used: "strength", equipment_source: "request" });
    expect(r.data.alternatives[0].exercise.id).toBe("ex_bb_paused_bench");
    expect(r.data.notices.map((n: any) => n.code)).toContain("STRENGTH_SPECIFICITY");
  });

  it("on discomfort, leads with stop-and-get-checked and never diagnoses", async () => {
    const u = await userWhoBenched();
    const r = await u.call("exercise_substitute", { exercise_id: "ex_bb_bench", reason: "discomfort" });
    expect(r.data.notices[0].code).toBe("DISCOMFORT_STOP");
    expect(JSON.stringify(r.data)).not.toMatch(/injur|tendin|strain|diagnos(is|ed) as/i);
  });

  it("rejects unknown exercises and equipment instead of guessing", async () => {
    const u = await readyUser();
    expect((await u.call("exercise_substitute", { exercise_id: "ex_nope", reason: "other" })).error?.code).toBe("NOT_FOUND");
    const bad = await u.call("profile_update", { patch: { excluded_exercises: ["ex_nope"] }, expected_version: 2, operation_id: op() });
    expect(bad.error).toMatchObject({ code: "INVALID_INPUT", details: { unknown: ["ex_nope"] } });
    const r = await u.client.callTool({ name: "exercise_substitute", arguments: { exercise_id: "ex_bb_bench", reason: "other", available_equipment: ["rowing_boat"] } });
    expect(r.isError).toBe(true);
  });
});
