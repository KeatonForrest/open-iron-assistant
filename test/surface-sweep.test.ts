// Sweeps over the whole tool surface and the whole schema, so new tools and tables are covered
// the day they're added (architecture review R1). Each sweep fails loudly if its inventory goes
// stale: a tool with no entry below, or a table with user data that deletion doesn't purge.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { ensureAccount, purgeAccount, USER_TABLES } from "../src/storage/account";
import type { UserId } from "../src/domain/result";
import { agreeToProgram, connect, lb, lifterWithProgram, NOW, op, readyUser, working } from "./mcp-client";

/** Minimal arguments that pass each tool's input schema, so the call reaches the auth check. */
const VALID_ARGS: Record<string, Record<string, unknown>> = {
  profile_get: {},
  profile_update: { patch: { weight_unit: "kg" }, expected_version: 1, operation_id: "op_x" },
  reference_set: { exercise_id: "ex_bb_bench", reps: 5, load: lb(100), operation_id: "op_x" },
  exercise_search: { query: "bench" },
  exercise_get: { exercise_id: "ex_bb_bench" },
  exercise_substitute: { exercise_id: "ex_bb_bench", reason: "equipment" },
  program_preview: { operation_id: "op_x", generate: { days_per_week: 3, equipment: ["full_commercial_gym"] } },
  program_activate: { preview_id: "prv_x", confirmation_token: "t", expected_active_version_id: null, operation_id: "op_x" },
  program_get: {},
  workout_get_next: {},
  workout_start: { ad_hoc_label: "x", operation_id: "op_x" },
  workout_log_sets: { session_id: "ses_x", expected_version: 1, operation_id: "op_x", groups: [{ exercise_id: "ex_bb_bench", sets: [working(5, lb(100))] }] },
  workout_correct_set: { session_id: "ses_x", set_id: "set_x", expected_version: 1, expected_set_revision: 1, operation_id: "op_x", void: true },
  workout_swap_exercise: { session_id: "ses_x", exercise_occurrence_id: "sx_x", replacement_exercise_id: "ex_db_bench", expected_version: 1, operation_id: "op_x" },
  workout_complete: { session_id: "ses_x", expected_version: 1, operation_id: "op_x", outcome: "completed" },
  workout_history: {},
  training_summary: {},
  operation_get: { tool: "workout_start", operation_id: "op_x" },
  account_export: {},
  account_delete_preview: {},
  account_delete: { confirmation_token: "t", operation_id: "op_x" },
};

describe("every tool requires a signed-in, live account", () => {
  it("has valid arguments on file for exactly the tools the server lists", async () => {
    const c = await connect(null);
    const names = (await c.client.listTools()).tools.map((t) => t.name).sort();
    expect(Object.keys(VALID_ARGS).sort()).toEqual(names);
  });

  it("refuses all of them without a user", async () => {
    const c = await connect(null);
    for (const [name, args] of Object.entries(VALID_ARGS)) expect((await c.call(name, args)).error?.code, name).toBe("AUTH_REQUIRED");
  });

  it("refuses all of them for a closed account", async () => {
    const u = await readyUser();
    const token = (await u.call("account_delete_preview")).data.confirmation_token;
    await u.call("account_delete", { confirmation_token: token, operation_id: op() });
    for (const [name, args] of Object.entries(VALID_ARGS)) expect((await u.call(name, args)).error?.code, name).toBe("AUTH_REQUIRED");
  });

  it("refuses all of them once the user is off the allowlist, when the server is given one (D-17)", async () => {
    const { userId } = await ensureAccount(env.DB, "test", `allowlist-${crypto.randomUUID()}`, NOW, "mac_of_invited_email");
    const invited = await connect(userId, () => NOW, new Set(["mac_of_invited_email"]));
    expect((await invited.call("profile_get")).ok).toBe(true);
    const removed = await connect(userId, () => NOW, new Set(["mac_of_someone_else"]));
    for (const [name, args] of Object.entries(VALID_ARGS)) {
      const r = await removed.call(name, args);
      expect(r.error?.code, name).toBe("AUTH_REQUIRED");
      expect(r.error?.message, name).toBe("Access to Lifters Ledger has ended.");
    }
  });
});

describe("no tool reaches another user's records", () => {
  it("answers NOT_FOUND (or nothing) for every ID that belongs to someone else, and changes nothing of theirs", async () => {
    const victim = await lifterWithProgram({ days: 4, equipment: ["full_commercial_gym"], experience: "intermediate" });
    const { preview, program: act } = victim;
    const otherPreview = (await victim.call("program_preview", { operation_id: op(), generate: { days_per_week: 3 } })).data;
    const start = (await victim.call("workout_start", { template_id: act.templates[0].template_id, operation_id: op() })).data;
    const occ = start.exercises![0].exercise_occurrence_id;
    const logged = (await victim.call("workout_log_sets", { session_id: start.session_id, expected_version: 1, operation_id: "victim-op", groups: [{ exercise_occurrence_id: occ, sets: [working(8, lb(185))] }] })).data;
    const setId = logged.groups[0].sets[0].set_id;
    const before = (await victim.call("account_export")).data;

    const mallory = await readyUser();
    await mallory.call("profile_update", { patch: { equipment: ["full_commercial_gym"] }, expected_version: 2, operation_id: op() });
    // Mallory has a program of her own, so the template lookup itself is what must refuse.
    await agreeToProgram(mallory, { days_per_week: 2 });
    const s = start.session_id;
    const attempts: [string, Record<string, unknown>][] = [
      ["exercise_search", { query: "bench", session_id: s }],
      ["workout_start", { template_id: act.templates[0].template_id, operation_id: op() }],
      ["workout_log_sets", { session_id: s, expected_version: 2, operation_id: op(), groups: [{ exercise_occurrence_id: occ, sets: [working(1, lb(1))] }] }],
      ["workout_correct_set", { session_id: s, set_id: setId, expected_version: 2, expected_set_revision: 1, operation_id: op(), void: true }],
      ["workout_swap_exercise", { session_id: s, exercise_occurrence_id: occ, replacement_exercise_id: "ex_db_bench", expected_version: 2, operation_id: op() }],
      ["workout_complete", { session_id: s, expected_version: 2, operation_id: op(), outcome: "abandoned" }],
      ["workout_history", { session_id: s }],
      ["program_activate", { preview_id: otherPreview.preview_id, confirmation_token: otherPreview.confirmation_token, expected_active_version_id: null, operation_id: op() }],
    ];
    for (const [name, args] of attempts) expect((await mallory.call(name, args)).error?.code, name).toBe("NOT_FOUND");
    expect((await mallory.call("operation_get", { tool: "workout_log_sets", operation_id: "victim-op" })).data).toEqual({ status: "unknown" });
    // Mallory's own reads show none of the victim's data.
    const mine = JSON.stringify([(await mallory.call("account_export")).data, (await mallory.call("workout_get_next")).data, (await mallory.call("program_get")).data]);
    for (const id of [s, setId, occ, act.program_id, preview.preview_id]) expect(mine).not.toContain(id);

    const after = (await victim.call("account_export")).data;
    expect({ ...after, exported_at: null }).toEqual({ ...before, exported_at: null });
  });
});

describe("deletion covers every table that holds user data", () => {
  it("lists every table with a user_id column in the purge order", async () => {
    const rows = await env.DB.prepare(
      `SELECT DISTINCT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) p
       WHERE m.type = 'table' AND p.name = 'user_id' ORDER BY m.name`,
    ).all<{ name: string }>();
    const withUserData = rows.results.map((r) => r.name);
    expect(withUserData.length).toBeGreaterThan(10);
    expect([...USER_TABLES].sort()).toEqual(withUserData);
  });

  it("leaves no row behind for a user who has used every feature", async () => {
    const u = await lifterWithProgram({ days: 4, equipment: ["full_commercial_gym"], experience: "intermediate" });
    const act = u.program;
    await u.call("program_preview", { operation_id: op(), generate: { days_per_week: 3 } });
    const start = (await u.call("workout_start", { template_id: act.templates[0].template_id, operation_id: op() })).data;
    const logged = (await u.call("workout_log_sets", { session_id: start.session_id, expected_version: 1, operation_id: op(), groups: [{ exercise_occurrence_id: start.exercises![0].exercise_occurrence_id, sets: [working(8, lb(185))] }] })).data;
    await u.call("workout_correct_set", { session_id: start.session_id, set_id: logged.groups[0].sets[0].set_id, expected_version: 2, expected_set_revision: 1, operation_id: op(), patch: { reps: 7 } });
    await u.call("reference_set", { exercise_id: "ex_bb_back_squat", reps: 5, load: lb(225), operation_id: op() });
    await u.call("account_delete_preview");

    const count = async (t: string) => (await env.DB.prepare(`SELECT count(*) AS n FROM ${t} WHERE user_id = ?`).bind(u.userId).first<{ n: number }>())!.n;
    for (const t of USER_TABLES) if (!["outbox"].includes(t)) expect(await count(t), `${t} has data before purge`).toBeGreaterThan(0);
    // Closed and past its grace period: the only state a purge acts on.
    await env.DB.prepare("UPDATE account SET deleted_at = ?, purge_after = ? WHERE id = ?").bind(NOW, NOW, u.userId).run();
    await purgeAccount(env.DB, u.userId as UserId, NOW);
    for (const t of USER_TABLES) expect(await count(t), t).toBe(0);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM account WHERE id = ?").bind(u.userId).first<{ n: number }>()).toEqual({ n: 0 });
  });
});

describe("the product name", () => {
  it("identifies the server as Lifters Ledger", async () => {
    const c = await connect(null);
    expect(c.client.getServerVersion()).toMatchObject({ name: "liftersledger", title: "Lifters Ledger", description: "Your training. Your record. Your progress." });
  });

  it("never says plain 'Ledger' in the instructions, a tool description or a tool schema", async () => {
    const c = await connect(null);
    const texts: [string, string][] = [["instructions", c.client.getInstructions() ?? ""]];
    for (const tool of (await c.client.listTools()).tools) texts.push([tool.name, JSON.stringify({ title: tool.title, description: tool.description, inputSchema: tool.inputSchema })]);
    for (const [where, text] of texts) expect(text.match(/(?<!Lifters )Ledger/g), where).toBeNull();
    expect(texts[0][1]).toContain("Lifters Ledger");
  });
});
