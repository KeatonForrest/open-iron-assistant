// Profile and workout operations for the founder slice (spec M01, M02, M06–M11, M22).
// Every write goes through commitWrite: a retry returns its original receipt before anything is
// re-validated, then the plan is checked against current state and committed as one guarded batch.
import { CATALOG_VERSION, exerciseById, nearNameForBasis } from "../domain/catalog";
import { fail, newId, ok, type Fail, type Result, type UserId } from "../domain/result";
import { resolveLoad, storedLoad, toFacts, type SessionStatus, type Load, type SetFacts, type SetInput, type SetPatch, type WeightUnit } from "../domain/sets";
import { progressAgainst, shortfall, type Progress } from "../domain/work-sets";
import { asResult, commitWrite, readReceipt, versionConflict } from "./guarded-write";
import { getProfile } from "./profile";
import { activeProgram, slotView, type SlotView } from "./programs";

type Db = D1Database;

// ---------- reading ----------

type SessionRow = {
  id: string; title: string; status: SessionStatus; version: number; local_date: string; timezone: string; started_at: string; ended_at: string | null;
  program_version_id: string | null; template_id: string | null;
};
type SetRow = {
  id: string; exercise_occurrence_id: string; ordinal: number; revision: number; reps: number | null; duration_seconds: number | null;
  load_milliunit: number | null; load_unit: WeightUnit | null; load_basis: SetFacts["load"]["basis"]; rir: number | null; rpe: number | null;
  rpe_scale: SetFacts["rpe_scale"]; set_type: SetFacts["set_type"]; completed: number; voided: number; extra_json: string;
};

export type SetView = SetFacts & { set_id: string; ordinal: number; revision: number; voided: boolean };
/** The target this exercise was prescribed, and how the logged work compares (all occurrences of the slot together). */
export type Prescribed = Omit<SlotView, "exercise_id" | "exercise_name" | "ordinal"> & {
  progress: Progress;
};
export type OccurrenceView = {
  exercise_occurrence_id: string; exercise_id: string; exercise_name: string; ordinal: number; sets: SetView[];
  prescribed?: Prescribed | null; replaces_occurrence_id?: string | null; swapped_to?: string | null;
};
export type SessionView = SessionRow & { exercises: OccurrenceView[] };

function setView(r: SetRow): SetView {
  const extra = JSON.parse(r.extra_json) as Pick<SetFacts, "distance" | "notes" | "side">;
  return {
    set_id: r.id,
    ordinal: r.ordinal,
    revision: r.revision,
    voided: r.voided === 1,
    reps: r.reps,
    set_type: r.set_type,
    load: { value: r.load_milliunit === null ? null : r.load_milliunit / 1000, unit: r.load_unit, basis: r.load_basis },
    rir: r.rir,
    rpe: r.rpe,
    rpe_scale: r.rpe_scale,
    duration_seconds: r.duration_seconds,
    distance: extra.distance ?? null,
    completed: r.completed === 1,
    notes: extra.notes ?? null,
    side: extra.side ?? null,
  };
}

async function sessionRow(db: Db, userId: UserId, sessionId: string) {
  return db
    .prepare("SELECT id, title, status, version, local_date, timezone, started_at, ended_at, program_version_id, template_id FROM workout_session WHERE user_id = ? AND id = ?")
    .bind(userId, sessionId)
    .first<SessionRow>();
}

export async function loadSession(db: Db, userId: UserId, sessionId: string, onlyExerciseId?: string): Promise<SessionView | null> {
  return (await loadSessions(db, userId, [sessionId], onlyExerciseId))[0] ?? null;
}

/** IDs per D1 batch: one bound user_id plus the IDs must stay under D1's 100 bound parameters. */
const SESSION_CHUNK = 50;

/**
 * Many sessions in one D1 batch per 50: four queries however many sessions there are, so export
 * and history stay inside a Worker's query budget (D-17). Missing or foreign IDs are skipped;
 * the result keeps the order of `sessionIds`.
 */
export async function loadSessions(db: Db, userId: UserId, sessionIds: readonly string[], onlyExerciseId?: string): Promise<SessionView[]> {
  type OccRow = { id: string; session_id: string; exercise_id: string; ordinal: number; slot_id: string | null; replaces_occurrence_id: string | null };
  const sessions = new Map<string, SessionRow>();
  const occRows: OccRow[] = [];
  const setRows: SetRow[] = [];
  const slotById = new Map<string, SlotView>();
  for (let i = 0; i < sessionIds.length; i += SESSION_CHUNK) {
    const ids = sessionIds.slice(i, i + SESSION_CHUNK);
    const inList = ids.map(() => "?").join(", ");
    const [ses, occ, sets, slots] = await db.batch([
      db.prepare(`SELECT id, title, status, version, local_date, timezone, started_at, ended_at, program_version_id, template_id FROM workout_session WHERE user_id = ? AND id IN (${inList})`).bind(userId, ...ids),
      db.prepare(`SELECT id, session_id, exercise_id, ordinal, slot_id, replaces_occurrence_id FROM exercise_occurrence WHERE user_id = ? AND session_id IN (${inList}) ORDER BY ordinal`).bind(userId, ...ids),
      db
        .prepare(
          `SELECT s.* FROM workout_set s JOIN exercise_occurrence o ON o.user_id = s.user_id AND o.id = s.exercise_occurrence_id
           WHERE s.user_id = ? AND o.session_id IN (${inList}) ORDER BY o.ordinal, s.ordinal`,
        )
        .bind(userId, ...ids),
      db
        .prepare(
          `SELECT s.* FROM program_slot s JOIN exercise_occurrence o ON o.user_id = s.user_id AND o.slot_id = s.id
           WHERE o.user_id = ? AND o.session_id IN (${inList}) GROUP BY s.id`,
        )
        .bind(userId, ...ids),
    ]);
    for (const r of ses.results as SessionRow[]) sessions.set(r.id, r);
    occRows.push(...(occ.results as OccRow[]));
    setRows.push(...(sets.results as SetRow[]));
    for (const r of slots.results as Parameters<typeof slotView>[0][]) slotById.set(r.id, slotView(r));
  }

  const setsByOcc = new Map<string, SetView[]>();
  for (const r of setRows) setsByOcc.set(r.exercise_occurrence_id, [...(setsByOcc.get(r.exercise_occurrence_id) ?? []), setView(r)]);
  const occBySession = new Map<string, OccRow[]>();
  for (const o of occRows) occBySession.set(o.session_id, [...(occBySession.get(o.session_id) ?? []), o]);

  return sessionIds.flatMap((sid): SessionView[] => {
    const session = sessions.get(sid);
    if (!session) return [];
    const occs = occBySession.get(sid) ?? [];
    const prescribedFor = (o: OccRow): Prescribed | null => {
      const slot = o.slot_id ? slotById.get(o.slot_id) : undefined;
      if (!slot) return null;
      // Every occurrence of the slot together: after a swap, the original's sets and the replacement's.
      const logged = occs.filter((x) => x.slot_id === o.slot_id).flatMap((x) => setsByOcc.get(x.id) ?? []);
      const { exercise_id: _e, exercise_name: _n, ordinal: _o, ...target } = slot;
      return { ...target, progress: progressAgainst(slot, logged) };
    };
    const exercises = occs
      .filter((o) => !onlyExerciseId || o.exercise_id === onlyExerciseId)
      .map((o): OccurrenceView => ({
        exercise_occurrence_id: o.id,
        exercise_id: o.exercise_id,
        exercise_name: exerciseById(o.exercise_id)?.name ?? o.exercise_id,
        ordinal: o.ordinal,
        sets: setsByOcc.get(o.id) ?? [],
        ...(session.template_id
          ? { prescribed: prescribedFor(o), replaces_occurrence_id: o.replaces_occurrence_id, swapped_to: occs.find((x) => x.replaces_occurrence_id === o.id)?.id ?? null }
          : {}),
      }));
    return [{ ...session, exercises }];
  });
}

/** Exercises this user has logged (any unvoided set), with how often and most recently. */
export async function exerciseUsage(db: Db, userId: UserId): Promise<Map<string, { sessions: number; last_date: string }>> {
  const rows = await db
    .prepare(
      `SELECT o.exercise_id, count(DISTINCT o.session_id) AS sessions, max(w.local_date) AS last_date
       FROM exercise_occurrence o JOIN workout_session w ON w.user_id = o.user_id AND w.id = o.session_id
       WHERE o.user_id = ? AND EXISTS (SELECT 1 FROM workout_set s WHERE s.user_id = o.user_id AND s.exercise_occurrence_id = o.id AND s.voided = 0)
       GROUP BY o.exercise_id`,
    )
    .bind(userId)
    .all<{ exercise_id: string; sessions: number; last_date: string }>();
  return new Map(rows.results.map((r) => [r.exercise_id, { sessions: r.sessions, last_date: r.last_date }]));
}

/** Exercise IDs already in one of this user's workouts; null if the workout isn't theirs. */
export async function sessionExerciseIds(db: Db, userId: UserId, sessionId: string): Promise<Set<string> | null> {
  if (!(await sessionRow(db, userId, sessionId))) return null;
  const rows = await db.prepare("SELECT exercise_id FROM exercise_occurrence WHERE user_id = ? AND session_id = ?").bind(userId, sessionId).all<{ exercise_id: string }>();
  return new Set(rows.results.map((r) => r.exercise_id));
}

// ---------- sessions ----------

export function localDate(instant: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(instant));
}

export type StartReceipt = {
  session_id: string; version: number; title: string; status: "in_progress"; local_date: string; timezone: string; started_at: string;
  program?: { program_id: string; program_version_id: string; template_id: string; template_name: string };
  exercises?: { exercise_occurrence_id: string; exercise_id: string; exercise_name: string; prescribed: Omit<SlotView, "exercise_id" | "exercise_name" | "ordinal"> }[];
};

export async function startSession(
  db: Db, userId: UserId, input: { ad_hoc_label?: string; template_id?: string; operation_id: string }, now: string,
): Promise<Result<StartReceipt>> {
  const key = { userId, tool: "workout_start", operationId: input.operation_id, payload: input, now, replayNote: "Already started earlier; this is the original session." };
  return asResult(await commitWrite<StartReceipt>(db, key, async () => {
    if ((input.ad_hoc_label === undefined) === (input.template_id === undefined))
      return fail("INVALID_INPUT", "Pass template_id (from workout_get_next or program_get) or ad_hoc_label, not both.");
    const profile = await getProfile(db, userId);
    if (!profile.timezone)
      return fail("NEEDS_CLARIFICATION", "Which timezone are you in? Workout dates depend on it.", { missing: ["timezone"], set_with: "profile_update" });

    const session_id = newId("ses");
    const base = { session_id, version: 1, status: "in_progress" as const, local_date: localDate(now, profile.timezone), timezone: profile.timezone, started_at: now };
    if (input.ad_hoc_label !== undefined) {
      const receipt: StartReceipt = { ...base, title: input.ad_hoc_label };
      return {
        receipt,
        guarded: [],
        effects: [
          db
            .prepare("INSERT INTO workout_session (user_id, id, started_at, timezone, local_date, title, status, version) VALUES (?, ?, ?, ?, ?, ?, 'in_progress', 1)")
            .bind(userId, session_id, now, receipt.timezone, receipt.local_date, receipt.title),
        ],
        onLostRace: async () => fail("INTERNAL_ERROR", "Starting the workout failed unexpectedly."),
      };
    }

    const program = await activeProgram(db, userId);
    if (!program) return fail("NO_ACTIVE_PROGRAM", "No active program. Make one with program_preview, or start an ad hoc workout.");
    const template = program.templates.find((t) => t.template_id === input.template_id);
    if (!template) return fail("NOT_FOUND", "That workout isn't in your active program; check workout_get_next.");
    const open = await openProgramSession(db, userId);
    if (open) return fail("INVALID_INPUT", "A program workout is already in progress. Finish it (or mark it partial) first.", { session_id: open });

    const exercises = template.slots.map((slot) => {
      const { exercise_id, exercise_name, ordinal: _o, ...prescribed } = slot;
      return { exercise_occurrence_id: newId("sx"), exercise_id, exercise_name, prescribed, ordinal: slot.ordinal };
    });
    const receipt: StartReceipt = {
      ...base,
      title: template.name,
      program: { program_id: program.program_id, program_version_id: program.version_id, template_id: template.template_id, template_name: template.name },
      exercises: exercises.map(({ ordinal: _o, ...e }) => e),
    };
    return {
      receipt,
      // Matches one row only while no program workout is open: a concurrent start loses cleanly.
      guarded: [db.prepare(`UPDATE account SET id = id WHERE id = ? AND NOT EXISTS (${OPEN_PROGRAM_SESSION_SQL})`).bind(userId, userId)],
      effects: [
        db
          .prepare(
            `INSERT INTO workout_session (user_id, id, started_at, timezone, local_date, title, status, version, program_version_id, template_id)
             VALUES (?, ?, ?, ?, ?, ?, 'in_progress', 1, ?, ?)`,
          )
          .bind(userId, session_id, now, base.timezone, base.local_date, template.name, program.version_id, template.template_id),
        ...exercises.map((e) =>
          db.prepare("INSERT INTO exercise_occurrence (user_id, id, session_id, exercise_id, catalog_version, ordinal, slot_id) VALUES (?, ?, ?, ?, ?, ?, ?)")
            .bind(userId, e.exercise_occurrence_id, session_id, e.exercise_id, CATALOG_VERSION, e.ordinal, e.prescribed.slot_id),
        ),
      ],
      onLostRace: async () => {
        const raced = await openProgramSession(db, userId);
        return fail("INVALID_INPUT", "A program workout is already in progress. Finish it (or mark it partial) first.", { session_id: raced });
      },
    };
  }));
}

const OPEN_PROGRAM_SESSION_SQL = "SELECT 1 FROM workout_session WHERE user_id = ? AND status = 'in_progress' AND template_id IS NOT NULL";
async function openProgramSession(db: Db, userId: UserId): Promise<string | null> {
  const r = await db.prepare("SELECT id FROM workout_session WHERE user_id = ? AND status = 'in_progress' AND template_id IS NOT NULL").bind(userId).first<{ id: string }>();
  return r?.id ?? null;
}

/** Whether the lifter has finished a workout (completed or partial; one stopped early doesn't count). */
export const hasFinishedWorkout = async (db: Db, userId: UserId): Promise<boolean> =>
  (await db.prepare("SELECT 1 AS yes FROM workout_session WHERE user_id = ? AND status IN ('completed', 'partial') LIMIT 1").bind(userId).first()) !== null;

export async function openSessions(db: Db, userId: UserId): Promise<SessionView[]> {
  const rows = await db
    .prepare("SELECT id FROM workout_session WHERE user_id = ? AND status = 'in_progress' ORDER BY started_at DESC, id DESC LIMIT 5")
    .bind(userId)
    .all<{ id: string }>();
  return loadSessions(db, userId, rows.results.map((r) => r.id));
}

// ---------- logging sets ----------

export const BASIS_LABEL: Record<Load["basis"], string> = {
  total_external: "total weight", per_hand: "weight per hand", per_side: "weight per side", added_to_bodyweight: "weight added to bodyweight",
  assistance: "assistance weight", machine_display: "the machine's number", bodyweight: "bodyweight", unknown: "an unknown load",
};

export type LogGroup = { exercise_occurrence_id?: string; exercise_id?: string; sets: SetInput[] };
export type LogReceipt = { session_id: string; version: number; groups: OccurrenceView[] };

export async function logSets(
  db: Db, userId: UserId, input: { session_id: string; expected_version: number; operation_id: string; groups: LogGroup[] }, now: string,
): Promise<Result<LogReceipt>> {
  const write = { tool: "workout_log_sets", replayNote: "Already saved earlier; this is the original receipt.", input, now, read: sessionRow, mustBeOpen: { otherwise: "Start a new workout, or correct existing sets." } };
  return changeSession<LogReceipt, SessionRow>(db, userId, write, async () => {
    const profile = await getProfile(db, userId);
    const existing = await db
      .prepare(
        `SELECT o.id, o.exercise_id, o.ordinal, COALESCE(MAX(s.ordinal), 0) AS max_set
         FROM exercise_occurrence o LEFT JOIN workout_set s ON s.user_id = o.user_id AND s.exercise_occurrence_id = o.id
         WHERE o.user_id = ? AND o.session_id = ? GROUP BY o.id ORDER BY o.ordinal`,
      )
      .bind(userId, input.session_id)
      .all<{ id: string; exercise_id: string; ordinal: number; max_set: number }>();

    // Resolve every group to an occurrence before writing anything (A07: one bad set commits nothing).
    type Target = { id: string; exercise_id: string; ordinal: number; nextSet: number; isNew: boolean; sets: SetView[] };
    const targets = new Map<string, Target>();
    let nextOrdinal = Math.max(0, ...existing.results.map((o) => o.ordinal)) + 1;
    const warnings: string[] = [];
    const placed: { target: Target; facts: SetFacts }[] = [];

    for (const [gi, group] of input.groups.entries()) {
      let target: Target | undefined;
      if (group.exercise_occurrence_id) {
        const o = existing.results.find((x) => x.id === group.exercise_occurrence_id);
        if (!o) return notFound("exercise in this workout", { group: gi });
        target = targets.get(o.id) ?? { id: o.id, exercise_id: o.exercise_id, ordinal: o.ordinal, nextSet: o.max_set + 1, isNew: false, sets: [] };
      } else if (group.exercise_id) {
        if (!exerciseById(group.exercise_id)) return fail("NOT_FOUND", "Unknown exercise_id; find it with exercise_search.", { group: gi });
        const already = [...targets.values()].find((t) => t.exercise_id === group.exercise_id);
        const inSession = existing.results.filter((o) => o.exercise_id === group.exercise_id);
        if (already) target = already;
        else if (inSession.length > 1)
          return fail("NEEDS_CLARIFICATION", "This exercise appears more than once in this workout. Which one do you mean?", {
            group: gi, exercise_occurrence_ids: inSession.map((o) => o.id), pass: "exercise_occurrence_id",
          });
        else if (inSession.length === 1)
          target = { id: inSession[0].id, exercise_id: group.exercise_id, ordinal: inSession[0].ordinal, nextSet: inSession[0].max_set + 1, isNew: false, sets: [] };
        else target = { id: newId("sx"), exercise_id: group.exercise_id, ordinal: nextOrdinal++, nextSet: 1, isNew: true, sets: [] };
      } else {
        return fail("INVALID_INPUT", "Each group needs exercise_occurrence_id or exercise_id.", { group: gi });
      }
      targets.set(target.id, target);

      for (const [si, set] of group.sets.entries()) {
        const resolved = resolveLoad(set.load, profile.weight_unit);
        if ("code" in resolved) return fail(resolved.code, resolved.message, { group: gi, set: si, ...resolved.details });
        if (resolved.fromProfile) warnings.push(`Unit ${resolved.load.unit} taken from your profile.`);
        // The load says different equipment than the exercise, and a near-identical name fits it.
        const exercise = exerciseById(target.exercise_id);
        const meant = exercise && nearNameForBasis(exercise, resolved.load.basis);
        if (exercise && meant)
          return fail("NEEDS_CLARIFICATION", `${exercise.name} is logged as ${BASIS_LABEL[exercise.load_bases[0]]}, but this set is ${BASIS_LABEL[resolved.load.basis]}. Did you mean ${meant.name}?`, {
            group: gi, set: si, exercise_id: exercise.id, suggested_exercise_id: meant.id,
          });
        placed.push({ target, facts: { ...toFacts(set), load: resolved.load } });
      }
    }

    const effects: D1PreparedStatement[] = [];
    for (const t of targets.values()) {
      if (t.isNew)
        effects.push(
          db.prepare("INSERT INTO exercise_occurrence (user_id, id, session_id, exercise_id, catalog_version, ordinal) VALUES (?, ?, ?, ?, ?, ?)")
            .bind(userId, t.id, input.session_id, t.exercise_id, CATALOG_VERSION, t.ordinal),
        );
    }
    for (const { target, facts } of placed) {
      const view: SetView = { ...facts, set_id: newId("set"), ordinal: target.nextSet++, revision: 1, voided: false };
      target.sets.push(view);
      effects.push(insertSet(db, userId, target.id, view), insertRevision(db, userId, view.set_id, 1, input.operation_id, facts, now));
    }
    const groups = [...targets.values()].map((t) => ({
      exercise_occurrence_id: t.id, exercise_id: t.exercise_id, exercise_name: exerciseById(t.exercise_id)!.name, ordinal: t.ordinal, sets: t.sets,
    }));
    return { receipt: { groups }, effects, warnings: [...new Set(warnings)] };
  });
}

// ---------- correcting a set ----------

export type CorrectReceipt = { session_id: string; version: number; set: SetView; exercise_occurrence_id: string; exercise_id: string; exercise_name: string };

export async function correctSet(
  db: Db, userId: UserId,
  input: { session_id: string; set_id: string; expected_version: number; expected_set_revision: number; operation_id: string; patch?: SetPatch; void?: true },
  now: string,
): Promise<Result<CorrectReceipt>> {
  const malformed = (input.patch === undefined) === (input.void === undefined) ? fail("INVALID_INPUT", "Pass either patch or void: true, not both.") : null;
  // A finished workout can still be corrected, so this change does not need the workout open.
  const write = { tool: "workout_correct_set", replayNote: "Already corrected earlier; this is the original receipt.", input, now, read: sessionRow, malformed };
  return changeSession<CorrectReceipt, SessionRow>(db, userId, write, async () => {
    const row = await db
      .prepare(
        `SELECT s.*, o.exercise_id FROM workout_set s JOIN exercise_occurrence o ON o.user_id = s.user_id AND o.id = s.exercise_occurrence_id
         WHERE s.user_id = ? AND s.id = ? AND o.session_id = ?`,
      )
      .bind(userId, input.set_id, input.session_id)
      .first<SetRow & { exercise_id: string }>();
    if (!row) return notFound("set in this workout");
    if (row.revision !== input.expected_set_revision)
      return fail("VERSION_CONFLICT", "That set was updated in the meantime, so nothing was changed.", { current_set_revision: row.revision, next_action: "REFETCH_AND_RECONCILE" });
    if (row.voided === 1) return fail("INVALID_INPUT", "That set is already voided.");

    const current = setView(row);
    let next: SetView = { ...current, revision: current.revision + 1 };
    const warnings: string[] = [];
    if (input.void) next = { ...next, voided: true };
    else {
      const merged = { ...current, ...input.patch } as SetView;
      const resolved = resolveLoad(merged.load, (await getProfile(db, userId)).weight_unit);
      if ("code" in resolved) return fail(resolved.code, resolved.message, resolved.details);
      if (resolved.fromProfile) warnings.push(`Unit ${resolved.load.unit} taken from your profile.`);
      next = { ...merged, load: resolved.load, revision: current.revision + 1 };
    }

    const stored = storedLoad(next.load);
    return {
      receipt: { set: next, exercise_occurrence_id: row.exercise_occurrence_id, exercise_id: row.exercise_id, exercise_name: exerciseById(row.exercise_id)?.name ?? row.exercise_id },
      guarded: [
        db
          .prepare(
            `UPDATE workout_set SET revision = revision + 1, reps = ?, duration_seconds = ?, load_milliunit = ?, load_unit = ?, canonical_mg = ?,
               load_basis = ?, rir = ?, rpe = ?, rpe_scale = ?, set_type = ?, completed = ?, voided = ?, extra_json = ?
             WHERE user_id = ? AND id = ? AND revision = ?`,
          )
          .bind(
            next.reps, next.duration_seconds, stored.milliunit, stored.unit, stored.canonicalMg, next.load.basis, next.rir, next.rpe,
            next.rpe_scale, next.set_type, next.completed ? 1 : 0, next.voided ? 1 : 0, extraJson(next),
            userId, input.set_id, input.expected_set_revision,
          ),
      ],
      effects: [
        insertRevision(db, userId, input.set_id, next.revision, input.operation_id, input.void ? { void: true } : input.patch!, now),
      ],
      warnings,
    };
  });
}

// ---------- swapping an exercise ----------

export type SwapReceipt = {
  session_id: string; version: number;
  replaced: { exercise_occurrence_id: string; exercise_name: string; sets_logged: number };
  replacement: { exercise_occurrence_id: string; exercise_id: string; exercise_name: string };
};

/**
 * Session-only swap (spec M14): the replacement takes over the slot's targets, the original keeps
 * whatever was logged on it, and the program itself is untouched. No load carries over.
 */
export async function swapExercise(
  db: Db, userId: UserId,
  input: { session_id: string; exercise_occurrence_id: string; replacement_exercise_id: string; expected_version: number; operation_id: string },
  now: string,
): Promise<Result<SwapReceipt>> {
  const write = { tool: "workout_swap_exercise", replayNote: "Already swapped earlier; this is the original receipt.", input, now, read: loadSession, mustBeOpen: {} };
  return changeSession<SwapReceipt, SessionView>(db, userId, write, async (session) => {
    const original = session.exercises.find((e) => e.exercise_occurrence_id === input.exercise_occurrence_id);
    if (!original) return notFound("exercise in this workout");
    if (original.swapped_to) return fail("INVALID_INPUT", "That exercise was already swapped; swap its replacement instead.", { exercise_occurrence_id: original.swapped_to });
    const replacement = exerciseById(input.replacement_exercise_id);
    if (!replacement) return fail("NOT_FOUND", "Unknown exercise_id; find it with exercise_search or exercise_substitute.");
    if (replacement.id === original.exercise_id) return fail("INVALID_INPUT", "That's the same exercise.");

    const slotId = original.prescribed?.slot_id ?? null;
    const occurrenceId = newId("sx");
    const ordinal = Math.max(...session.exercises.map((e) => e.ordinal)) + 1;
    const receipt = {
      replaced: { exercise_occurrence_id: original.exercise_occurrence_id, exercise_name: original.exercise_name, sets_logged: original.sets.filter((s) => !s.voided).length },
      replacement: { exercise_occurrence_id: occurrenceId, exercise_id: replacement.id, exercise_name: replacement.name },
    };
    return {
      receipt,
      effects: [
        db
          .prepare(
            "INSERT INTO exercise_occurrence (user_id, id, session_id, exercise_id, catalog_version, ordinal, slot_id, replaces_occurrence_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(userId, occurrenceId, input.session_id, replacement.id, CATALOG_VERSION, ordinal, slotId, original.exercise_occurrence_id),
      ],
    };
  });
}

// ---------- completing ----------

export type CompleteReceipt = { session_id: string; version: number; status: Exclude<SessionStatus, "in_progress">; ended_at: string; set_count: number };

export async function completeSession(
  db: Db, userId: UserId, input: { session_id: string; expected_version: number; operation_id: string; outcome: CompleteReceipt["status"] }, now: string,
): Promise<Result<CompleteReceipt>> {
  const write = { tool: "workout_complete", replayNote: "Already finished earlier; this is the original receipt.", input, now, read: loadSession, mustBeOpen: {} };
  return changeSession<CompleteReceipt, SessionView>(db, userId, write, async (session) => {
    const set_count = session.exercises.reduce((n, e) => n + e.sets.filter((s) => !s.voided).length, 0);
    const warnings: string[] = [];
    if (session.template_id && input.outcome === "completed") {
      const { slots_short: short, work_sets_logged: logged, work_sets_prescribed: prescribed } = shortfall(session.exercises);
      if (short > 0) warnings.push(`Logged ${logged} of ${prescribed} prescribed work sets (${short} exercises short). If you skipped work, 'partial' keeps the record honest.`);
    }
    return { receipt: { status: input.outcome, ended_at: now, set_count }, ends: { status: input.outcome, ended_at: now }, warnings };
  });
}

// ---------- history ----------

export type HistoryPage = { sessions: SessionView[]; next_cursor: string | null };

export async function history(
  db: Db, userId: UserId, q: { from_date?: string; to_date?: string; session_id?: string; exercise_id?: string; cursor?: string; limit?: number },
): Promise<Result<HistoryPage>> {
  if (q.session_id) {
    const s = await loadSession(db, userId, q.session_id, q.exercise_id);
    return s ? ok({ sessions: [s], next_cursor: null }) : notFound("workout");
  }
  const limit = q.limit ?? 10;
  let after: [string, string, string] | null = null;
  if (q.cursor) {
    try {
      const parsed: unknown = JSON.parse(atob(q.cursor));
      if (!Array.isArray(parsed) || parsed.length !== 3 || !parsed.every((x) => typeof x === "string")) throw new Error("shape");
      after = parsed as [string, string, string];
    } catch {
      return fail("INVALID_INPUT", "That cursor isn't valid; start again without one.");
    }
  }
  const where = ["user_id = ?"];
  const args: unknown[] = [userId];
  if (q.from_date) where.push("local_date >= ?"), args.push(q.from_date);
  if (q.to_date) where.push("local_date <= ?"), args.push(q.to_date);
  if (q.exercise_id)
    where.push("EXISTS (SELECT 1 FROM exercise_occurrence o WHERE o.user_id = workout_session.user_id AND o.session_id = workout_session.id AND o.exercise_id = ?)"),
      args.push(q.exercise_id);
  if (after) where.push("(local_date, started_at, id) < (?, ?, ?)"), args.push(...after);
  const rows = await db
    .prepare(`SELECT id, local_date, started_at FROM workout_session WHERE ${where.join(" AND ")} ORDER BY local_date DESC, started_at DESC, id DESC LIMIT ?`)
    .bind(...args, limit + 1)
    .all<{ id: string; local_date: string; started_at: string }>();
  const page = rows.results.slice(0, limit);
  const sessions = await loadSessions(db, userId, page.map((r) => r.id), q.exercise_id);
  const last = page.at(-1);
  const next_cursor = rows.results.length > limit && last ? btoa(JSON.stringify([last.local_date, last.started_at, last.id])) : null;
  return ok({ sessions, next_cursor });
}

/**
 * The workouts on the lifter's local dates from `from` to `to`, newest first, for the training
 * summary (D-30). With `onlyExerciseId`, only workouts containing that exercise, holding only it.
 * At most 1000 (twelve a day for twelve weeks): past that the oldest are left out.
 */
export async function sessionsBetween(db: Db, userId: UserId, from: string, to: string, onlyExerciseId?: string): Promise<SessionView[]> {
  const lift = onlyExerciseId
    ? " AND EXISTS (SELECT 1 FROM exercise_occurrence o WHERE o.user_id = workout_session.user_id AND o.session_id = workout_session.id AND o.exercise_id = ?)"
    : "";
  const rows = await db
    .prepare(`SELECT id FROM workout_session WHERE user_id = ? AND local_date >= ? AND local_date <= ?${lift} ORDER BY local_date DESC, started_at DESC, id DESC LIMIT 1000`)
    .bind(userId, from, to, ...(onlyExerciseId ? [onlyExerciseId] : []))
    .all<{ id: string }>();
  return loadSessions(db, userId, rows.results.map((r) => r.id), onlyExerciseId);
}

// ---------- operations ----------

export async function getOperation(db: Db, userId: UserId, tool: string, operationId: string) {
  const r = await readReceipt<unknown>(db, { userId, tool, operationId });
  return r ? { status: "committed" as const, receipt: r.receipt } : { status: "unknown" as const };
}

// ---------- helpers ----------

type SessionChange<R> = {
  /** The receipt without session_id and version: changeSession adds those. */
  receipt: Omit<R, "session_id" | "version">;
  /** Further statements that must each change a row, e.g. a set's own revision check. */
  guarded?: D1PreparedStatement[];
  effects?: D1PreparedStatement[];
  warnings?: string[];
  /** This change finishes the workout. */
  ends?: { status: Exclude<SessionStatus, "in_progress">; ended_at: string };
};

/**
 * One change to one workout (D-04, spec §09). Every such write follows the same protocol, and it
 * lives here: read the workout; refuse if it is not the version the caller read, or is closed
 * when the change needs it open; let `change` check the rest against that workout and say what
 * to write; then commit with the version moved on by exactly one, guarded so that of two changes
 * made against the same version only one lands. The loser is told the version there is now.
 */
async function changeSession<R extends { session_id: string; version: number }, S extends SessionRow>(
  db: Db, userId: UserId,
  write: {
    tool: string; replayNote: string; now: string;
    input: { session_id: string; expected_version: number; operation_id: string };
    read: (db: Db, userId: UserId, sessionId: string) => Promise<S | null>;
    /** The change is refused on a finished workout; `otherwise` tells the caller what they can do instead. */
    mustBeOpen?: { otherwise?: string };
    /** The request contradicts itself: refused before anything is read. */
    malformed?: Fail | null;
  },
  change: (session: S) => Promise<Fail | SessionChange<R>>,
): Promise<Result<R>> {
  const { input, mustBeOpen } = write;
  const key = { userId, tool: write.tool, operationId: input.operation_id, payload: input, now: write.now, replayNote: write.replayNote };
  return asResult(await commitWrite<R>(db, key, async () => {
    if (write.malformed) return write.malformed;
    const session = await write.read(db, userId, input.session_id);
    if (!session) return notFound("workout");
    if (session.version !== input.expected_version) return versionConflict("This workout", session.version);
    if (mustBeOpen && session.status !== "in_progress")
      return fail("INVALID_INPUT", `This workout is already ${session.status}.${mustBeOpen.otherwise ? ` ${mustBeOpen.otherwise}` : ""}`, { status: session.status });

    const c = await change(session);
    if ("ok" in c) return c;
    const where = `WHERE user_id = ? AND id = ? AND version = ?${mustBeOpen ? " AND status = 'in_progress'" : ""}`;
    const moveOn = c.ends
      ? db.prepare(`UPDATE workout_session SET status = ?, ended_at = ?, version = version + 1 ${where}`).bind(c.ends.status, c.ends.ended_at, userId, input.session_id, input.expected_version)
      : db.prepare(`UPDATE workout_session SET version = version + 1 ${where}`).bind(userId, input.session_id, input.expected_version);
    return {
      receipt: { session_id: input.session_id, version: input.expected_version + 1, ...c.receipt } as R,
      guarded: [moveOn, ...(c.guarded ?? [])],
      effects: c.effects,
      warnings: c.warnings,
      onLostRace: () => versionConflictReread(db, userId, input.session_id),
    };
  }));
}

const extraJson = (f: Pick<SetFacts, "distance" | "notes" | "side">) => JSON.stringify({ distance: f.distance, notes: f.notes, side: f.side });

function insertSet(db: Db, userId: UserId, occurrenceId: string, s: SetView) {
  const stored = storedLoad(s.load);
  return db
    .prepare(
      `INSERT INTO workout_set (user_id, id, exercise_occurrence_id, ordinal, revision, reps, duration_seconds, load_milliunit, load_unit,
         canonical_mg, load_basis, rir, rpe, rpe_scale, set_type, completed, voided, extra_json)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    )
    .bind(
      userId, s.set_id, occurrenceId, s.ordinal, s.reps, s.duration_seconds, stored.milliunit, stored.unit, stored.canonicalMg,
      s.load.basis, s.rir, s.rpe, s.rpe_scale, s.set_type, s.completed ? 1 : 0, extraJson(s),
    );
}

const insertRevision = (db: Db, userId: UserId, setId: string, revision: number, operationId: string, patch: unknown, now: string) =>
  db.prepare("INSERT INTO set_revision (user_id, set_id, revision, operation_id, patch_json, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(userId, setId, revision, operationId, JSON.stringify(patch), now);

const notFound = (what: string, details?: Record<string, unknown>) => fail("NOT_FOUND", `No such ${what} on your account.`, details);

async function versionConflictReread(db: Db, userId: UserId, sessionId: string) {
  const v = (await db.prepare("SELECT version FROM workout_session WHERE user_id = ? AND id = ?").bind(userId, sessionId).first<{ version: number }>())?.version;
  return versionConflict("This workout", v ?? 0);
}
