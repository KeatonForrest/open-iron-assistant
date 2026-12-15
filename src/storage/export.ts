// Export of everything one user has stored, as an MCP tool (D-07, D-09; spec §13 data rights,
// A27). Read-only, this user only, in original units, with the full set revision history. A long
// history comes back in pages (D-17 L1).
import { fail, ok, type Result, type UserId } from "../domain/result";
import { exportPrograms } from "./programs";
import { getProfile } from "./profile";
import { exportReferences, type ReferenceView } from "./references";
import { loadSessions, type SessionView } from "./workouts";

type Db = D1Database;

/** Sessions per export page: a long history comes back in parts instead of one oversized result. */
const EXPORT_PAGE = 50;

export type AccountExport = {
  exported_at: string;
  schema_version: "1.2";
  /** The first page (no cursor) also carries the account, profile, programs and stated references. */
  account?: { id: string; created_at: string };
  profile?: Awaited<ReturnType<typeof getProfile>>;
  /** What the lifter said they lift, per exercise (D-31). Statements, not sets: never in `sessions`. */
  stated_references?: ReferenceView[];
  sessions: SessionView[];
  /** Revision history of the sets in this page's sessions. */
  set_revisions: { set_id: string; revision: number; operation_id: string; patch: unknown; created_at: string }[];
  next_cursor: string | null;
  page: { first_session: number; sessions_total: number };
} & Partial<Awaited<ReturnType<typeof exportPrograms>>>;

export async function exportAccount(db: Db, userId: UserId, now: string, cursor?: string): Promise<Result<AccountExport>> {
  const account = await db.prepare("SELECT id, created_at FROM account WHERE id = ?").bind(userId).first<{ id: string; created_at: string }>();
  if (!account) return fail("NOT_FOUND", "No account to export.");
  const offset = cursor === undefined ? 0 : /^[0-9a-z]{1,8}$/.test(cursor) ? Number.parseInt(cursor, 36) : -1;
  const ids = await db.prepare("SELECT id FROM workout_session WHERE user_id = ? ORDER BY local_date, started_at, id").bind(userId).all<{ id: string }>();
  if (offset < 0 || (offset > 0 && offset >= ids.results.length)) return fail("INVALID_INPUT", "That cursor isn't valid; start again without one.");
  const pageIds = ids.results.slice(offset, offset + EXPORT_PAGE).map((r) => r.id);
  const sessions = await loadSessions(db, userId, pageIds);
  const revisions = pageIds.length
    ? await db
        .prepare(
          `SELECT r.set_id, r.revision, r.operation_id, r.patch_json, r.created_at FROM set_revision r
           JOIN workout_set s ON s.user_id = r.user_id AND s.id = r.set_id
           JOIN exercise_occurrence o ON o.user_id = s.user_id AND o.id = s.exercise_occurrence_id
           WHERE r.user_id = ? AND o.session_id IN (${pageIds.map(() => "?").join(", ")}) ORDER BY r.created_at, r.set_id, r.revision`,
        )
        .bind(userId, ...pageIds)
        .all<{ set_id: string; revision: number; operation_id: string; patch_json: string; created_at: string }>()
    : { results: [] };
  const next = offset + EXPORT_PAGE < ids.results.length ? (offset + EXPORT_PAGE).toString(36) : null;
  return ok({
    exported_at: now,
    schema_version: "1.2",
    ...(offset === 0 ? { account, profile: await getProfile(db, userId), stated_references: await exportReferences(db, userId), ...(await exportPrograms(db, userId)) } : {}),
    sessions,
    set_revisions: revisions.results.map(({ patch_json, ...r }) => ({ ...r, patch: JSON.parse(patch_json) })),
    next_cursor: next,
    page: { first_session: offset + 1, sessions_total: ids.results.length },
  });
}
