// One lifter's daily write budget (D-24): every write goes through commitWrite,
// so the budget is counted there, in committed saves over the last 24 hours.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { WRITE_BUDGET } from "../src/storage/guarded-write";
import { connect, newUser, NOW, op } from "./mcp-client";

/** Stand in for `n` saves this account made at `at`, without making them one by one. */
async function pastSaves(userId: string, n: number, at: string) {
  const insert = env.DB.prepare("INSERT INTO operation_receipt (user_id, tool, operation_id, digest, receipt_json, created_at) VALUES (?, 'filler', ?, 'd', '{}', ?)");
  for (let i = 0; i < n; i += 100) await env.DB.batch(Array.from({ length: Math.min(100, n - i) }, (_, j) => insert.bind(userId, `filler-${at}-${i + j}`, at)));
}
const hoursBefore = (h: number) => new Date(Date.parse(NOW) - h * 3_600_000).toISOString();
const update = (operation_id: string) => ({ patch: { weight_unit: "kg" }, expected_version: 1, operation_id });

describe("a lifter's daily write budget", () => {
  it("refuses a new save once the account has made the budget's saves in 24 hours, and saves nothing", async () => {
    const userId = await newUser();
    await pastSaves(userId, WRITE_BUDGET.saves, hoursBefore(1));
    const c = await connect(userId);
    const r = await c.call("profile_update", update(op()));
    expect(r).toMatchObject({ ok: false, error: { code: "RATE_LIMITED", details: { limit: WRITE_BUDGET.saves, window_hours: 24 } } });
    expect(r.error!.message).toContain("Nothing was saved");
    expect(r.error!.message).toContain("Lifters Ledger");
    expect((await c.call("profile_get")).data.version).toBe(1);
  });

  it("still answers a retry of a save already made, from its receipt", async () => {
    const userId = await newUser();
    const c = await connect(userId);
    const key = op();
    expect((await c.call("profile_update", update(key))).ok).toBe(true);
    await pastSaves(userId, WRITE_BUDGET.saves, hoursBefore(1));
    const again = await c.call("profile_update", update(key));
    expect(again.ok).toBe(true);
    expect(again.data.version).toBe(2);
  });

  it("counts only the last 24 hours", async () => {
    const userId = await newUser();
    await pastSaves(userId, WRITE_BUDGET.saves, hoursBefore(25));
    await pastSaves(userId, WRITE_BUDGET.saves - 1, hoursBefore(23));
    const c = await connect(userId);
    expect((await c.call("profile_update", update(op()))).ok).toBe(true);
  });
});
