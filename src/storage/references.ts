// Stated references (D-31): what a lifter says they currently lift for an exercise. One per
// exercise, replaced when stated again. A reference is the lifter's statement, never a set: the
// only reader besides export is start guidance, and only for an exercise with no logged work sets.
import { exerciseById, nearNameForBasis } from "../domain/catalog";
import type { StatedReference } from "../domain/program/start-guidance";
import { fail, type Result, type UserId } from "../domain/result";
import { resolveLoad, storedLoad, type Load } from "../domain/sets";
import { asResult, commitWrite } from "./guarded-write";
import { getProfile } from "./profile";
import { BASIS_LABEL } from "./workouts";

type Db = D1Database;
type Row = { exercise_id: string; reps: number; load_milliunit: number | null; load_unit: Load["unit"]; load_basis: Load["basis"]; performed_on: string | null; stated_at: string; source: "lifter_stated" };
const COLUMNS = "exercise_id, reps, load_milliunit, load_unit, load_basis, performed_on, stated_at, source";

const fromRow = (r: Row): StatedReference => ({
  reps: r.reps,
  load: { value: r.load_milliunit === null ? null : r.load_milliunit / 1000, unit: r.load_unit, basis: r.load_basis },
  performed_on: r.performed_on,
  stated_at: r.stated_at,
  source: r.source,
});

export type ReferenceView = StatedReference & { exercise_id: string; exercise_name: string };
export type ReferenceReceipt = { reference: ReferenceView; replaced: StatedReference | null };
export type ReferenceInput = { exercise_id: string; reps: number; load: Load; performed_on?: string; operation_id: string };

/** A real calendar date that isn't after tomorrow in UTC (today anywhere on Earth). */
function dateProblem(date: string, now: string): string | null {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return "That isn't a calendar date.";
  return date > new Date(Date.parse(now) + 86_400_000).toISOString().slice(0, 10) ? "That date hasn't happened yet." : null;
}

export async function setReference(db: Db, userId: UserId, input: ReferenceInput, now: string): Promise<Result<ReferenceReceipt>> {
  const key = { userId, tool: "reference_set", operationId: input.operation_id, payload: input, now, replayNote: "Already saved earlier; this is the original result." };
  return asResult(await commitWrite<ReferenceReceipt>(db, key, async () => {
    const exercise = exerciseById(input.exercise_id);
    if (!exercise) return fail("NOT_FOUND", "Unknown exercise_id; find it with exercise_search.");
    const problem = input.performed_on === undefined ? null : dateProblem(input.performed_on, now);
    if (problem) return fail("INVALID_INPUT", problem);

    const resolved = resolveLoad(input.load, (await getProfile(db, userId)).weight_unit);
    if ("code" in resolved) return fail(resolved.code, resolved.message, resolved.details);
    // Bodyweight work is stated in reps alone; anything else needs the weight.
    const load: Load = resolved.load.basis === "bodyweight" ? { value: null, unit: null, basis: "bodyweight" } : resolved.load;
    if (load.basis !== "bodyweight" && load.value === null) return fail("INVALID_INPUT", "A stated reference needs the weight. Only bodyweight work is stated in reps alone.");
    const meant = nearNameForBasis(exercise, load.basis);
    if (meant)
      return fail("NEEDS_CLARIFICATION", `${exercise.name} is logged as ${BASIS_LABEL[exercise.load_bases[0]]}, but this is ${BASIS_LABEL[load.basis]}. Did you mean ${meant.name}?`, {
        exercise_id: exercise.id, suggested_exercise_id: meant.id,
      });

    const prior = await db.prepare(`SELECT ${COLUMNS} FROM stated_reference WHERE user_id = ? AND exercise_id = ?`).bind(userId, exercise.id).first<Row>();
    const stated: StatedReference = { reps: input.reps, load, performed_on: input.performed_on ?? null, stated_at: now, source: "lifter_stated" };
    const stored = storedLoad(load);
    return {
      receipt: { reference: { exercise_id: exercise.id, exercise_name: exercise.name, ...stated }, replaced: prior ? fromRow(prior) : null },
      warnings: resolved.fromProfile ? [`Unit ${load.unit} taken from your profile.`] : [],
      effects: [
        db
          .prepare(
            `INSERT INTO stated_reference (user_id, exercise_id, reps, load_milliunit, load_unit, canonical_mg, load_basis, performed_on, stated_at, source)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (user_id, exercise_id) DO UPDATE SET reps = excluded.reps, load_milliunit = excluded.load_milliunit, load_unit = excluded.load_unit,
               canonical_mg = excluded.canonical_mg, load_basis = excluded.load_basis, performed_on = excluded.performed_on, stated_at = excluded.stated_at, source = excluded.source`,
          )
          .bind(userId, exercise.id, stated.reps, stored.milliunit, stored.unit, stored.canonicalMg, load.basis, stated.performed_on, stated.stated_at, stated.source),
      ],
      // Nothing here is guarded: two statements for one exercise both save, and the later one stands.
      onLostRace: async () => fail("INTERNAL_ERROR", "Saving the reference failed unexpectedly."),
    };
  }));
}

/** The stated reference for each of these exercises that has one. */
export async function statedReferences(db: Db, userId: UserId, exerciseIds: readonly string[]): Promise<Map<string, StatedReference>> {
  const ids = [...new Set(exerciseIds)];
  if (ids.length === 0) return new Map();
  const rows = await db.prepare(`SELECT ${COLUMNS} FROM stated_reference WHERE user_id = ? AND exercise_id IN (${ids.map(() => "?").join(", ")})`).bind(userId, ...ids).all<Row>();
  return new Map(rows.results.map((r) => [r.exercise_id, fromRow(r)]));
}

export const hasStatedReference = async (db: Db, userId: UserId): Promise<boolean> =>
  (await db.prepare("SELECT 1 AS yes FROM stated_reference WHERE user_id = ? LIMIT 1").bind(userId).first()) !== null;

/** Every stated reference, for the account export. A catalog exercise that no longer exists keeps its id as its name. */
export async function exportReferences(db: Db, userId: UserId): Promise<ReferenceView[]> {
  const rows = await db.prepare(`SELECT ${COLUMNS} FROM stated_reference WHERE user_id = ? ORDER BY exercise_id`).bind(userId).all<Row>();
  return rows.results.map((r) => ({ exercise_id: r.exercise_id, exercise_name: exerciseById(r.exercise_id)?.name ?? r.exercise_id, ...fromRow(r) }));
}
