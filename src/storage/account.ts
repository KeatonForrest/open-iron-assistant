// The account: identity, access and lifecycle (D-02, D-09, D-17; spec §07, §13, A28).
// - Identity: one account per identity-provider subject, never keyed by email.
// - Access: accessState is the single definition of "may use Ledger", for the /mcp gate and
//   for every tool call.
// - Lifecycle: deletion is two-step. A preview issues a short-lived, single-use confirmation
//   token bound to this user and intent, and only that token closes the account. Closing revokes
//   the AI clients' access at once; signing in again within 7 days restores it, and the daily job
//   purges it after.
import { fail, newId, ok, type Result, type UserId } from "../domain/result";
import * as confirmations from "./confirmations";

type Db = D1Database;
const DELETE_INTENT = "account_delete";
const CONFIRM_MINUTES = 10;

/** Purge order: children before parents, so foreign keys never block the batch. */
export const USER_TABLES = [
  "set_revision", "workout_set", "exercise_occurrence", "workout_session",
  "program_slot", "program_template", "program_version", "program", "program_preview",
  "outbox", "operation_receipt", "confirmation", "stated_reference", "profile",
] as const;

export const DELETION_GRACE_DAYS = 7;

/**
 * What an OAuth grant carries (its props): the account, and the account's access generation when
 * the grant was issued. Closing an account raises the generation, so a grant from before a
 * closure never works again, restored account or not (D-24).
 */
export type Grant = { userId: UserId; generation: number };

/**
 * Read a grant's props. A grant without a generation was issued before generations existed; it
 * can't show it postdates the last closure, so it is treated as ended (null), never as current.
 */
export function parseGrant(props: unknown): Grant | null {
  const p = props as { userId?: unknown; generation?: unknown } | null | undefined;
  if (typeof p?.userId !== "string" || !p.userId || !Number.isSafeInteger(p.generation)) return null;
  return { userId: p.userId as UserId, generation: p.generation as number };
}

/**
 * The only writer of deleted_at and purge_after, so purge_after is always deleted_at plus the
 * grace period. A null closedAt reopens the account. Closing also raises the access generation,
 * which ends every grant issued before it. `onlyIf` narrows the WHERE clause.
 */
function setClosure(db: Db, userId: UserId, closedAt: string | null, onlyIf = "") {
  const purgeAfter = closedAt === null ? null : new Date(Date.parse(closedAt) + DELETION_GRACE_DAYS * 86_400_000).toISOString();
  const generation = closedAt === null ? "" : ", access_generation = access_generation + 1";
  return {
    purgeAfter,
    statement: db.prepare(`UPDATE account SET deleted_at = ?, purge_after = ?${generation} WHERE id = ?${onlyIf}`).bind(closedAt, purgeAfter, userId),
  };
}

/**
 * The account for an identity provider subject, created with an empty profile on first sign-in.
 * Keyed by issuer + subject, never by email (spec §07: no email-based account linking).
 * Signing in refreshes the allowlist MAC (D-17). An account inside its deletion grace period is
 * restored; one past it is purged first and a fresh account is made. Returns what the new grant
 * carries. Its generation is the one read before any restore: if a closure lands in between, the
 * grant is already outdated and refused, never the other way round.
 */
export async function ensureAccount(db: Db, issuer: string, subject: string, now: string, allowlistMac: string | null = null): Promise<Grant> {
  const existing = await db
    .prepare("SELECT id, deleted_at, purge_after, access_generation FROM account WHERE issuer = ? AND subject = ?")
    .bind(issuer, subject)
    .first<{ id: UserId; deleted_at: string | null; purge_after: string | null; access_generation: number }>();
  if (existing && !(existing.deleted_at && existing.purge_after && existing.purge_after <= now)) {
    await db.batch([
      db.prepare("UPDATE account SET allowlist_mac = ? WHERE id = ?").bind(allowlistMac, existing.id),
      setClosure(db, existing.id, null).statement,
    ]);
    return { userId: existing.id, generation: existing.access_generation };
  }
  if (existing) await purgeAccount(db, existing.id, now);
  const id = newId("usr");
  // INSERT OR IGNORE plus re-read: two first sign-ins racing converge on one account.
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO account (id, issuer, subject, created_at, allowlist_mac) VALUES (?, ?, ?, ?, ?)").bind(id, issuer, subject, now, allowlistMac),
    db.prepare("INSERT OR IGNORE INTO profile (user_id, version) SELECT id, 1 FROM account WHERE issuer = ? AND subject = ?").bind(issuer, subject),
  ]);
  const row = await db.prepare("SELECT id, access_generation FROM account WHERE issuer = ? AND subject = ?").bind(issuer, subject).first<{ id: string; access_generation: number }>();
  return { userId: row!.id as UserId, generation: row!.access_generation };
}

/** `ended`: the grant is from before the account's last closure (D-24). */
export type AccessState = "ok" | "not_allowed" | "deleted" | "missing" | "ended";

/**
 * May this grant use Ledger right now? The one definition, used by the /mcp gate and by every
 * tool call. `allowedMacs` is the current allowlist (allowedMacs() in src/auth/allowlist.ts);
 * pass undefined only where the caller has no allowlist, such as tests that build the MCP server
 * directly. Then only the account's existence, closure and generation are checked.
 */
export async function accessState(db: Db, grant: Grant, allowedMacs: ReadonlySet<string> | undefined): Promise<AccessState> {
  const row = await db
    .prepare("SELECT allowlist_mac, deleted_at, access_generation FROM account WHERE id = ?")
    .bind(grant.userId)
    .first<{ allowlist_mac: string | null; deleted_at: string | null; access_generation: number }>();
  if (!row) return "missing";
  if (row.deleted_at !== null) return "deleted";
  if (row.access_generation !== grant.generation) return "ended";
  if (allowedMacs && (row.allowlist_mac === null || !allowedMacs.has(row.allowlist_mac))) return "not_allowed";
  return "ok";
}

export type DeletionPreview = { will_delete: Record<string, number>; confirmation_token: string; expires_at: string; note: string };

export async function previewDeletion(db: Db, userId: UserId, now: string): Promise<Result<DeletionPreview>> {
  const counts = await db.batch(
    (["workout_session", "workout_set", "program"] as const).map((t) => db.prepare(`SELECT count(*) AS n FROM ${t} WHERE user_id = ?`).bind(userId)),
  );
  const [sessions, sets, programs] = counts.map((c) => (c.results[0] as { n: number }).n);
  const { token, expires_at, statement } = await confirmations.issue(db, userId, DELETE_INTENT, CONFIRM_MINUTES, now);
  await statement.run();
  return ok({
    will_delete: { workouts: sessions, sets, programs },
    confirmation_token: token,
    expires_at,
    note:
      "Show the user these counts and ask them to confirm in their own words before calling account_delete. " +
      `Deleting signs out every connected app at once; the data is purged for good after ${DELETION_GRACE_DAYS} days, and signing in to Lifters Ledger again before then restores it. ` +
      "Copies already in this chat or elsewhere are outside Lifters Ledger and are not affected.",
  });
}

export type DeletionReceipt = { deleted: true; account_id: string; purge_after: string; access_revoked: boolean; restore: string };

/**
 * Two-step, recoverable deletion (D-09, D-17). A model can be tricked into calling this (prompt
 * injection), so it never destroys data on the spot: it closes the account and revokes every
 * grant now, and the daily job purges after the grace period. Signing in again restores it.
 */
export async function deleteAccount(
  db: Db, userId: UserId, input: { confirmation_token: string }, now: string, revokeAccess?: (userId: UserId) => Promise<void>,
): Promise<Result<DeletionReceipt>> {
  // changes() = 1: close only if the token was consumed by the statement before it.
  const close = setClosure(db, userId, now, " AND deleted_at IS NULL AND changes() = 1");
  const purge_after = close.purgeAfter!;
  // Consume the token and close the account in one batch; a bad token changes nothing.
  const results = await db.batch([await confirmations.consume(db, userId, DELETE_INTENT, input.confirmation_token, now), close.statement]);
  if (results[0].meta.changes !== 1 || results[1].meta.changes !== 1)
    // Tool contract (see confirmations.ts): INVALID_INPUT with details.code STALE_CONFIRMATION.
    return fail("INVALID_INPUT", "That confirmation is expired, already used, or not yours. Call account_delete_preview again.", { code: "STALE_CONFIRMATION" });

  let access_revoked = false;
  if (revokeAccess) {
    try {
      await revokeAccess(userId);
      access_revoked = true;
    } catch (err) {
      console.error("revoke_after_delete_failed", err instanceof Error ? err.message : String(err));
    }
  }
  return ok({
    deleted: true,
    account_id: userId,
    purge_after,
    access_revoked,
    restore: `Everything is removed for good on ${purge_after.slice(0, 10)}. Signing in to Lifters Ledger again before then restores it.`,
  });
}

/**
 * Remove every row of one user in one batch: children first, so foreign keys never block it.
 * Every statement re-checks, inside the batch, that the account is closed and past its grace
 * period at `now`, so a restore that lands after the caller looked removes nothing (D-24).
 */
export async function purgeAccount(db: Db, userId: UserId, now: string) {
  const due = "EXISTS (SELECT 1 FROM account WHERE id = ? AND deleted_at IS NOT NULL AND purge_after <= ?)";
  const results = await db.batch(
    [...USER_TABLES, "account"].map((t) => db.prepare(`DELETE FROM ${t} WHERE ${t === "account" ? "id" : "user_id"} = ? AND ${due}`).bind(userId, userId, now)),
  );
  return Object.fromEntries([...USER_TABLES, "account"].map((t, i) => [t, results[i].meta.changes]));
}

/**
 * Daily job (D-17): purge accounts past their grace period and drop expired previews and
 * confirmations. A purge that fails is logged and skipped, so one account can't stop the purges
 * after it or the cleanup (D-24). It stays first in line and is retried the next day.
 */
export async function dailyMaintenance(db: Db, now: string) {
  const due = await db
    .prepare("SELECT id FROM account WHERE deleted_at IS NOT NULL AND purge_after <= ? ORDER BY purge_after LIMIT 25")
    .bind(now)
    .all<{ id: string }>();
  let purged = 0;
  let failed = 0;
  for (const { id } of due.results) {
    try {
      if ((await purgeAccount(db, id as UserId, now)).account === 1) purged++;
    } catch (err) {
      failed++;
      console.error("purge_failed", id, err instanceof Error ? err.message : String(err));
    }
  }
  const dayAgo = new Date(Date.parse(now) - 86_400_000).toISOString();
  await db.batch([
    db.prepare("DELETE FROM program_preview WHERE expires_at < ?").bind(dayAgo),
    db.prepare("DELETE FROM confirmation WHERE expires_at < ?").bind(dayAgo),
  ]);
  return { purged_accounts: purged, failed_purges: failed };
}
