// One committed write = one D1 batch that either fully applies or fully rolls back:
// precondition-checked mutations, other effects, and the operation receipt
// (spec §08 "D1 concurrency requirement", §09 "Exact write semantics"; D-04).
//
// D1 runs a batch as one transaction but only rolls back on an error, and an
// `UPDATE ... WHERE version = ?` that matches 0 rows is not an error. So every
// guarded statement is followed by an insert that violates write_guard's NOT NULL
// when changes() = 0, which turns a lost race into a rollback.
//
// commitWrite is the only way to write. It owns the whole protocol: a retry with the same
// operation_id returns the original receipt before anything is validated again (A08, A19);
// the same id with a different payload is a conflict (A09); a lost race rolls back and is
// explained by the caller's onLostRace (A10).
import { fail, ok, type Fail, type Ok, type Result } from "../domain/result";

export type WriteKey = { userId: string; tool: string; operationId: string };

/**
 * One lifter's write budget: committed saves (operation receipts) in any rolling window. A heavy
 * training day is well under 100 saves, so this leaves wide room while bounding what one account,
 * or an app holding its token, can add to the database every lifter shares. Product defaults
 * (D-24): the founder may change both numbers. A retry of a save already made is never refused,
 * and account deletion doesn't go through here, so a lifter at the limit can still leave.
 */
export const WRITE_BUDGET = { saves: 500, windowHours: 24 } as const;

/** What a write intends to do, decided after validation against current state. */
export type WritePlan<R> = {
  receipt: R;
  /** Statements that must each change at least one row, e.g. a versioned UPDATE scoped by user_id. */
  guarded?: D1PreparedStatement[];
  /** Further writes that commit only together with the guarded ones. */
  effects?: D1PreparedStatement[];
  warnings?: string[];
  /** A guarded statement matched nothing at commit time: re-read and say what changed. */
  onLostRace: () => Promise<Fail>;
};

/** `replayed` lets a caller tell a fresh commit from a retry (e.g. a token shown only once). */
export type WriteResult<R> = (Ok<R> & { replayed: boolean }) | Fail;

const GUARD_SQL = "INSERT INTO write_guard SELECT NULL WHERE changes() = 0";

/** `what` names the thing in the lifter's words ("This workout"): a card shows this message as it is. */
export const versionConflict = (what: "This workout" | "Your profile", current: number) =>
  fail("VERSION_CONFLICT", `${what} was updated in the meantime, so nothing was saved.`, { current_version: current, next_action: "REFETCH_AND_RECONCILE" });

export const writeBudgetReached = () =>
  fail(
    "RATE_LIMITED",
    `Nothing was saved. Lifters Ledger takes at most ${WRITE_BUDGET.saves} saves in ${WRITE_BUDGET.windowHours} hours for one account, and this account has reached that. It frees up as the oldest saves pass ${WRITE_BUDGET.windowHours} hours.`,
    { limit: WRITE_BUDGET.saves, window_hours: WRITE_BUDGET.windowHours },
  );

export const idempotencyConflict = () =>
  fail("IDEMPOTENCY_CONFLICT", "That operation_id was already used for a different request; use a new operation_id for a new action.");

export async function commitWrite<R>(
  db: D1Database,
  key: WriteKey & { payload: unknown; now: string; replayNote: string },
  plan: () => Promise<Fail | WritePlan<R>>,
): Promise<WriteResult<R>> {
  const digest = await payloadDigest(key.payload);
  const settled = (prior: { digest: string; receipt: R }): WriteResult<R> =>
    prior.digest === digest ? { ...ok(prior.receipt, [key.replayNote]), replayed: true } : idempotencyConflict();

  // Same key + same payload returns the original receipt even if state has moved on since.
  const prior = await readReceipt<R>(db, key);
  if (prior) return settled(prior);

  // A new save: within this lifter's budget? (Retries were answered above, so never refused.)
  const since = new Date(Date.parse(key.now) - WRITE_BUDGET.windowHours * 3_600_000).toISOString();
  const used = await db.prepare("SELECT count(*) AS n FROM operation_receipt WHERE user_id = ? AND created_at > ?").bind(key.userId, since).first<number>("n");
  if ((used ?? 0) >= WRITE_BUDGET.saves) return writeBudgetReached();

  const p = await plan();
  if ("ok" in p) return p;

  const statements = [
    ...(p.guarded ?? []).flatMap((s) => [s, db.prepare(GUARD_SQL)]),
    ...(p.effects ?? []),
    db
      .prepare("INSERT INTO operation_receipt (user_id, tool, operation_id, digest, receipt_json, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(key.userId, key.tool, key.operationId, digest, JSON.stringify(p.receipt), key.now),
  ];
  try {
    await db.batch(statements);
    return { ...ok(p.receipt, p.warnings ?? []), replayed: false };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("write_guard.ok")) return p.onLostRace();
    if (message.includes("operation_receipt.")) {
      // A concurrent request with the same key committed between our read and our batch.
      const raced = await readReceipt<R>(db, key);
      if (raced) return settled(raced);
    }
    throw err;
  }
}

/** Unwrap a WriteResult for callers that don't care whether it was a retry. */
export const asResult = <R>(r: WriteResult<R>): Result<R> => (r.ok ? { ok: true, data: r.data, warnings: r.warnings } : r);

export async function readReceipt<R>(db: D1Database, w: WriteKey) {
  const row = await db
    .prepare("SELECT digest, receipt_json FROM operation_receipt WHERE user_id = ? AND tool = ? AND operation_id = ?")
    .bind(w.userId, w.tool, w.operationId)
    .first<{ digest: string; receipt_json: string }>();
  return row ? { digest: row.digest, receipt: JSON.parse(row.receipt_json) as R } : null;
}

/** SHA-256 of the payload as canonical JSON (object keys sorted), so key order never changes the digest. */
export async function payloadDigest(payload: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(payload));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
