import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { dailyMaintenance, ensureAccount } from "../src/storage/account";
import { connect, lb, NOW, op, readyUser, working } from "./mcp-client";

const rowsFor = async (userId: string) => {
  const tables = ["account", "profile", "workout_session", "exercise_occurrence", "workout_set", "set_revision", "operation_receipt", "outbox"];
  const out: Record<string, number> = {};
  for (const t of tables)
    out[t] = (await env.DB.prepare(`SELECT count(*) AS n FROM ${t} WHERE ${t === "account" ? "id" : "user_id"} = ?`).bind(userId).first<{ n: number }>())!.n;
  return out;
};

async function userWithAWorkout() {
  const u = await readyUser();
  const start = await u.call("workout_start", { ad_hoc_label: "Upper A", operation_id: op() });
  const logged = await u.call("workout_log_sets", {
    session_id: start.data.session_id, expected_version: 1, operation_id: op(),
    groups: [{ exercise_id: "ex_bb_bench", sets: [working(8, lb(225)), working(7, lb(225))] }],
  });
  const set = logged.data.groups[0].sets[1];
  await u.call("workout_correct_set", {
    session_id: start.data.session_id, set_id: set.set_id, expected_version: 2, expected_set_revision: 1, operation_id: op(), patch: { reps: 6 },
  });
  return { ...u, sessionId: start.data.session_id as string, setId: set.set_id as string };
}

describe("account_export (A27)", () => {
  it("returns everything, in original units, with correction history, and nothing of anyone else's", async () => {
    const u = await userWithAWorkout();
    const other = await userWithAWorkout();
    const exp = await u.call("account_export");
    expect(exp.ok).toBe(true);
    expect(exp.data).toMatchObject({ schema_version: "1.2", account: { id: u.userId }, profile: { weight_unit: "lb", timezone: "America/Los_Angeles" }, next_cursor: null });
    expect(exp.data.sessions).toHaveLength(1);
    expect(exp.data.sessions[0].exercises[0].sets.map((s: any) => [s.reps, s.load.value, s.load.unit, s.revision])).toEqual([
      [8, 225, "lb", 1],
      [6, 225, "lb", 2],
    ]);
    expect(exp.data.set_revisions.filter((r: any) => r.set_id === u.setId).map((r: any) => r.patch.reps)).toEqual([7, 6]);
    expect(JSON.stringify(exp.data)).not.toContain(other.sessionId);
  });
});

describe("account deletion (A28)", () => {
  it("previews counts and deletes nothing", async () => {
    const u = await userWithAWorkout();
    const before = await rowsFor(u.userId);
    const preview = await u.call("account_delete_preview");
    expect(preview.data.will_delete).toEqual({ workouts: 1, sets: 2, programs: 0 });
    expect(preview.data.confirmation_token).toMatch(/.{40,}/);
    const after = await rowsFor(u.userId);
    expect(after).toEqual(before);
  });

  it("refuses to delete without a real confirmation token", async () => {
    const u = await userWithAWorkout();
    const res = await u.call("account_delete", { confirmation_token: "made-up-by-the-model", operation_id: op() });
    expect(res.error).toMatchObject({ code: "INVALID_INPUT", details: { code: "STALE_CONFIRMATION" } });
    expect((await rowsFor(u.userId)).workout_set).toBe(2);
    expect((await u.call("profile_get")).ok).toBe(true); // the account stays open
  });

  it("refuses another user's confirmation token", async () => {
    const alice = await userWithAWorkout();
    const mallory = await userWithAWorkout();
    const alicesToken = (await alice.call("account_delete_preview")).data.confirmation_token;
    const res = await mallory.call("account_delete", { confirmation_token: alicesToken, operation_id: op() });
    expect(res.error?.details).toMatchObject({ code: "STALE_CONFIRMATION" });
    expect((await rowsFor(mallory.userId)).account).toBe(1);
    expect((await rowsFor(alice.userId)).account).toBe(1);
  });

  it("refuses a token issued for something else, such as activating a program", async () => {
    const u = await userWithAWorkout();
    await u.call("profile_update", { patch: { equipment: ["full_commercial_gym"] }, expected_version: 2, operation_id: op() });
    const preview = await u.call("program_preview", { operation_id: op(), generate: { days_per_week: 3 } });
    expect(preview.ok, JSON.stringify(preview.error)).toBe(true);
    const res = await u.call("account_delete", { confirmation_token: preview.data.confirmation_token, operation_id: op() });
    expect(res.error).toMatchObject({ code: "INVALID_INPUT", details: { code: "STALE_CONFIRMATION" } });
    expect((await u.call("profile_get")).ok).toBe(true); // the account stays open
  });

  it("refuses an expired confirmation token", async () => {
    const u = await userWithAWorkout();
    const token = (await u.call("account_delete_preview")).data.confirmation_token;
    const later = await connect(u.userId, () => new Date(Date.parse(NOW) + 11 * 60_000).toISOString());
    const res = await later.call("account_delete", { confirmation_token: token, operation_id: op() });
    expect(res.error?.details).toMatchObject({ code: "STALE_CONFIRMATION" });
    expect((await rowsFor(u.userId)).account).toBe(1);
  });

  it("closes the account at once, purges it only after 7 days, and leaves others alone", async () => {
    const u = await userWithAWorkout();
    const bystander = await userWithAWorkout();
    const bystanderBefore = await rowsFor(bystander.userId);
    const token = (await u.call("account_delete_preview")).data.confirmation_token;
    const res = await u.call("account_delete", { confirmation_token: token, operation_id: op() });
    expect(res.data).toMatchObject({ deleted: true, account_id: u.userId, purge_after: "2026-12-06T18:00:00.000Z" });
    expect(res.data.restore).toMatch(/Signing in to Lifters Ledger again before then restores it/);
    // Signed out everywhere now, even with a valid token.
    expect((await u.call("profile_get")).error?.code).toBe("AUTH_REQUIRED");
    expect((await u.call("account_delete", { confirmation_token: token, operation_id: op() })).error?.code).toBe("AUTH_REQUIRED");
    // Nothing purged inside the grace period...
    await dailyMaintenance(env.DB, "2026-12-05T18:00:00.000Z");
    expect((await rowsFor(u.userId)).workout_set).toBe(2);
    // ...everything after it, and nobody else's rows.
    await dailyMaintenance(env.DB, "2026-12-06T18:00:01.000Z");
    expect(Object.values(await rowsFor(u.userId)).every((n) => n === 0)).toBe(true);
    expect(await rowsFor(bystander.userId)).toEqual(bystanderBefore);
  });

  it("signing in again inside the grace period restores everything", async () => {
    const u = await userWithAWorkout();
    const { issuer, subject } = (await env.DB.prepare("SELECT issuer, subject FROM account WHERE id = ?").bind(u.userId).first<{ issuer: string; subject: string }>())!;
    const token = (await u.call("account_delete_preview")).data.confirmation_token;
    await u.call("account_delete", { confirmation_token: token, operation_id: op() });
    expect((await ensureAccount(env.DB, issuer, subject, "2026-12-01T00:00:00.000Z")).userId).toBe(u.userId);
    const back = await connect(u.userId);
    expect((await back.call("workout_history")).data.sessions).toHaveLength(1);
  });

  it("after the grace period, signing in again starts a fresh, empty account", async () => {
    const u = await userWithAWorkout();
    const { issuer, subject } = (await env.DB.prepare("SELECT issuer, subject FROM account WHERE id = ?").bind(u.userId).first<{ issuer: string; subject: string }>())!;
    const token = (await u.call("account_delete_preview")).data.confirmation_token;
    await u.call("account_delete", { confirmation_token: token, operation_id: op() });
    const fresh = await ensureAccount(env.DB, issuer, subject, "2026-12-07T00:00:00.000Z");
    expect(fresh.userId).not.toBe(u.userId);
    expect(Object.values(await rowsFor(u.userId)).every((n) => n === 0)).toBe(true);
  });

});

describe("export of a long history", () => {
  it("comes back in pages of 50 workouts, each with its own revisions, and nothing twice", async () => {
    const u = await readyUser();
    for (let i = 0; i < 52; i++) await u.call("workout_start", { ad_hoc_label: `W${i}`, operation_id: op() });
    const first = await u.call("account_export");
    expect(first.data).toMatchObject({ page: { first_session: 1, sessions_total: 52 }, account: { id: u.userId } });
    expect(first.data.sessions).toHaveLength(50);
    const second = await u.call("account_export", { cursor: first.data.next_cursor });
    expect(second.data).toMatchObject({ next_cursor: null, page: { first_session: 51 } });
    expect(second.data.account).toBeUndefined();
    const ids = [...first.data.sessions, ...second.data.sessions].map((x: any) => x.id);
    expect(new Set(ids).size).toBe(52);
    expect((await u.call("account_export", { cursor: "zz-not-a-cursor" })).error?.code).toBe("INVALID_INPUT");
  });
});

describe("daily maintenance", () => {
  it("drops expired previews and confirmations, keeps live ones", async () => {
    const u = await readyUser();
    await u.call("account_delete_preview");
    expect(await env.DB.prepare("SELECT count(*) AS n FROM confirmation WHERE user_id = ?").bind(u.userId).first<{ n: number }>()).toEqual({ n: 1 });
    await dailyMaintenance(env.DB, NOW);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM confirmation WHERE user_id = ?").bind(u.userId).first<{ n: number }>()).toEqual({ n: 1 });
    await dailyMaintenance(env.DB, "2026-12-01T00:00:00.000Z");
    expect(await env.DB.prepare("SELECT count(*) AS n FROM confirmation WHERE user_id = ?").bind(u.userId).first<{ n: number }>()).toEqual({ n: 0 });
  });
});
