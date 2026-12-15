import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { fail } from "../src/domain/result";
import { commitWrite, payloadDigest } from "../src/storage/guarded-write";

// D1 state persists across tests in this file, so every test uses its own users.
const NOW = "2026-11-29T18:00:00Z";
let seq = 0;

async function newUserWithSession(version = 1) {
  const userId = `usr_${++seq}`;
  const sessionId = `ses_${seq}`;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO account (id, issuer, subject, created_at) VALUES (?, 'test', ?, ?)").bind(userId, userId, NOW),
    env.DB.prepare(
      "INSERT INTO workout_session (user_id, id, started_at, timezone, local_date, title, status, version) VALUES (?, ?, ?, 'America/Los_Angeles', '2026-11-29', 'Upper A', 'in_progress', ?)",
    ).bind(userId, sessionId, NOW, version),
  ]);
  return { userId, sessionId };
}

/** A versioned session update, the shape every Ledger write uses. Counts how often its plan ran. */
let plansRun = 0;
function bumpSession(userId: string, sessionId: string, expectedVersion: number, operationId: string, payload: unknown = { note: "log sets" }) {
  const key = { userId, tool: "workout_log_sets", operationId, payload, now: NOW, replayNote: "replayed" };
  return commitWrite<{ session_id: string; version: number }>(env.DB, key, async () => {
    plansRun++;
    return {
      receipt: { session_id: sessionId, version: expectedVersion + 1 },
      guarded: [
        env.DB.prepare("UPDATE workout_session SET version = version + 1 WHERE user_id = ? AND id = ? AND version = ?").bind(userId, sessionId, expectedVersion),
      ],
      effects: [
        env.DB.prepare(
          "INSERT INTO outbox (user_id, event_id, aggregate_id, aggregate_revision, event_type, payload_json, created_at) VALUES (?, ?, ?, ?, 'sets_logged', '{}', ?)",
        ).bind(userId, `evt_${operationId}`, sessionId, expectedVersion + 1, NOW),
      ],
      onLostRace: async () => fail("VERSION_CONFLICT", "lost the race"),
    };
  });
}

const version = async (userId: string, sessionId: string) =>
  (await env.DB.prepare("SELECT version FROM workout_session WHERE user_id = ? AND id = ?").bind(userId, sessionId).first<{ version: number }>())!.version;
const count = async (table: "operation_receipt" | "outbox", userId: string) =>
  (await env.DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE user_id = ?`).bind(userId).first<{ n: number }>())!.n;
const code = (r: { ok: boolean; code?: string }) => (r.ok ? "ok" : r.code);

describe("commitWrite", () => {
  it("commits the update, its effects and the receipt together", async () => {
    const { userId, sessionId } = await newUserWithSession();
    const result = await bumpSession(userId, sessionId, 1, "op_a");
    expect(result).toEqual({ ok: true, data: { session_id: sessionId, version: 2 }, warnings: [], replayed: false });
    expect(await version(userId, sessionId)).toBe(2);
    expect(await count("operation_receipt", userId)).toBe(1);
    expect(await count("outbox", userId)).toBe(1);
  });

  it("A08: a retried operation returns the original receipt, applies nothing twice, and never re-validates", async () => {
    const { userId, sessionId } = await newUserWithSession();
    await bumpSession(userId, sessionId, 1, "op_retry");
    const before = plansRun;
    const retry = await bumpSession(userId, sessionId, 1, "op_retry");
    expect(retry).toEqual({ ok: true, data: { session_id: sessionId, version: 2 }, warnings: ["replayed"], replayed: true });
    expect(plansRun).toBe(before); // state has moved on; the retry must not be judged against it
    expect(await version(userId, sessionId)).toBe(2);
    expect(await count("outbox", userId)).toBe(1);
  });

  it("A09: the same operation id with a different payload is a conflict, not a write", async () => {
    const { userId, sessionId } = await newUserWithSession();
    await bumpSession(userId, sessionId, 1, "op_same", { reps: [8, 8, 7] });
    const changed = await bumpSession(userId, sessionId, 2, "op_same", { reps: [8, 8, 6] });
    expect(code(changed)).toBe("IDEMPOTENCY_CONFLICT");
    expect(await version(userId, sessionId)).toBe(2);
  });

  it("A10: two clients editing the same revision: exactly one commits, the loser leaves no trace", async () => {
    const { userId, sessionId } = await newUserWithSession();
    const results = await Promise.all([bumpSession(userId, sessionId, 1, "op_phone"), bumpSession(userId, sessionId, 1, "op_laptop")]);
    expect(results.map(code).sort()).toEqual(["VERSION_CONFLICT", "ok"]);
    expect(await version(userId, sessionId)).toBe(2);
    expect(await count("operation_receipt", userId)).toBe(1);
    expect(await count("outbox", userId)).toBe(1);
  });

  it("a stale version rolls back every effect in the batch (the D1 trap D-04 guards against)", async () => {
    const { userId, sessionId } = await newUserWithSession(5);
    expect(code(await bumpSession(userId, sessionId, 4, "op_stale"))).toBe("VERSION_CONFLICT");
    expect(await version(userId, sessionId)).toBe(5);
    expect(await count("operation_receipt", userId)).toBe(0);
    expect(await count("outbox", userId)).toBe(0);
  });

  it("A19: one user cannot write another user's session, even with the right id and version", async () => {
    const alice = await newUserWithSession();
    const mallory = await newUserWithSession();
    expect(code(await bumpSession(mallory.userId, alice.sessionId, 1, "op_x"))).toBe("VERSION_CONFLICT");
    expect(await version(alice.userId, alice.sessionId)).toBe(1);
    expect(await count("operation_receipt", mallory.userId)).toBe(0);
  });

  it("a plan that refuses writes nothing, not even a receipt", async () => {
    const { userId } = await newUserWithSession();
    const key = { userId, tool: "workout_log_sets", operationId: "op_refused", payload: {}, now: NOW, replayNote: "replayed" };
    const refused = await commitWrite(env.DB, key, async () => fail("INVALID_INPUT", "no"));
    expect(code(refused)).toBe("INVALID_INPUT");
    expect(await count("operation_receipt", userId)).toBe(0);
  });
});

describe("payloadDigest", () => {
  it("ignores object key order but not values", async () => {
    expect(await payloadDigest({ a: 1, b: [1, 2] })).toBe(await payloadDigest({ b: [1, 2], a: 1 }));
    expect(await payloadDigest({ a: 1, b: [1, 2] })).not.toBe(await payloadDigest({ a: 1, b: [2, 1] }));
  });
});
