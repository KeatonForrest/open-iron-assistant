// The confirmation rules themselves (spec §09; R4): a token works once, for its owner, for its
// intent, before it expires. The tool tests cover each caller; these cover the cases a tool can't
// reach, such as a second use after the preview or account it guarded is already gone.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { UserId } from "../src/domain/result";
import { consume, issue } from "../src/storage/confirmations";
import { NOW, newUser } from "./mcp-client";

const later = (minutes: number) => new Date(Date.parse(NOW) + minutes * 60_000).toISOString();
const changes = async (s: D1PreparedStatement) => (await s.run()).meta.changes;

async function issued(intent = "test_intent") {
  const userId = (await newUser()) as UserId;
  const c = await issue(env.DB, userId, intent, 10, NOW);
  await c.statement.run();
  return { userId, ...c };
}

describe("confirmations", () => {
  it("stores only the token's hash, and expires after the given minutes", async () => {
    const c = await issued();
    expect(c.token).toMatch(/^[0-9a-f-]{60,}$/);
    expect(c.expires_at).toBe(later(10));
    const row = (await env.DB.prepare("SELECT * FROM confirmation WHERE user_id = ?").bind(c.userId).first<Record<string, unknown>>())!;
    expect(JSON.stringify(row)).not.toContain(c.token);
  });

  it("is consumed exactly once", async () => {
    const c = await issued();
    expect(await changes(await consume(env.DB, c.userId, "test_intent", c.token, NOW))).toBe(1);
    expect(await changes(await consume(env.DB, c.userId, "test_intent", c.token, NOW))).toBe(0);
  });

  it("works only for its own user", async () => {
    const c = await issued();
    const other = (await newUser()) as UserId;
    expect(await changes(await consume(env.DB, other, "test_intent", c.token, NOW))).toBe(0);
    expect(await changes(await consume(env.DB, c.userId, "test_intent", c.token, NOW))).toBe(1);
  });

  it("works only for its own intent", async () => {
    const c = await issued("program_activate:prv_x:digest");
    expect(await changes(await consume(env.DB, c.userId, "account_delete", c.token, NOW))).toBe(0);
    expect(await changes(await consume(env.DB, c.userId, "program_activate:prv_x:digest", c.token, NOW))).toBe(1);
  });

  it("stops working when it expires", async () => {
    const c = await issued();
    expect(await changes(await consume(env.DB, c.userId, "test_intent", c.token, later(10)))).toBe(0);
    expect(await changes(await consume(env.DB, c.userId, "test_intent", c.token, later(9)))).toBe(1);
  });

  it("refuses a made-up token", async () => {
    const c = await issued();
    expect(await changes(await consume(env.DB, c.userId, "test_intent", "made-up-by-the-model", NOW))).toBe(0);
  });
});
