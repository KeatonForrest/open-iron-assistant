// Server-issued confirmations for destructive or committing steps (spec §09 "Exact write
// semantics"; D-07, D-09, D-16). The model can't invent one: Ledger issues a random token, shows
// it once, and stores only its SHA-256, bound to one user and one intent, with an expiry. Using it
// is a guarded UPDATE that changes exactly one row, so a token works once, for its owner, for its
// intent, before it expires. Anything else changes nothing.
//
// Callers put the statements in their own batch, so issuing and consuming commit or roll back
// with the write they protect:
// - issue(...).statement goes in a write's effects
// - consume(...) goes in a write's guarded list (commitWrite), or first in a batch whose next
//   statement checks `changes() = 1` (account deletion)
//
// Each tool's error for a bad token (wrong, another user's, another intent's, expired or used)
// is a tool contract, kept as shipped:
// - account_delete: INVALID_INPUT, details.code STALE_CONFIRMATION
// - program_activate: STALE_PREVIEW, details.code STALE_CONFIRMATION
// Both carry STALE_CONFIRMATION in details, so a client can check that one field.
import type { UserId } from "../domain/result";
import { payloadDigest } from "./guarded-write";

type Db = D1Database;

/** A new token for one user and intent. Only the token's hash reaches the database. */
export async function issue(db: Db, userId: UserId, intent: string, ttlMinutes: number, now: string) {
  const token = crypto.randomUUID() + crypto.randomUUID().replace(/-/g, "");
  const expires_at = new Date(Date.parse(now) + ttlMinutes * 60_000).toISOString();
  const statement = db
    .prepare("INSERT INTO confirmation (user_id, token_hash, intent, expires_at) VALUES (?, ?, ?, ?)")
    .bind(userId, await payloadDigest(token), intent, expires_at);
  return { token, expires_at, statement };
}

/** Marks the token used. Changes exactly one row only for an unused, unexpired token of this user and intent. */
/**
 * Withdraw whatever confirmation is still unused for an intent: the thing it would confirm has been
 * replaced (D-42). The statement goes in the same batch as the replacement, so a consume that
 * commits after it matches nothing.
 */
export function withdraw(db: Db, userId: UserId, intent: string, now: string): D1PreparedStatement {
  return db.prepare("UPDATE confirmation SET consumed_at = ? WHERE user_id = ? AND intent = ? AND consumed_at IS NULL").bind(now, userId, intent);
}

export async function consume(db: Db, userId: UserId, intent: string, token: string, now: string): Promise<D1PreparedStatement> {
  return db
    .prepare("UPDATE confirmation SET consumed_at = ? WHERE token_hash = ? AND user_id = ? AND intent = ? AND consumed_at IS NULL AND expires_at > ?")
    .bind(now, await payloadDigest(token), userId, intent, now);
}
