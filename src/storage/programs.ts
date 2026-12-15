// Program previews, activation, the active program and the rotation (spec M03-M06; D-13, D-16).
// Activation is the only commit path: one guarded batch consumes the preview's confirmation,
// swaps the active pointer by compare-and-swap, and writes the immutable version rows.
import { CATALOG_VERSION, exerciseById } from "../domain/catalog";
import type { Plan, PlanReport } from "../domain/program/generate";
import type { PresetId } from "../domain/program/policies";
import { startGuidance, type LastPerformance, type StartGuidance, type StartTarget } from "../domain/program/start-guidance";
import { fail, newId, ok, type Result, type UserId } from "../domain/result";
import type { Load, SessionStatus } from "../domain/sets";
import { WORK_SET_TYPES } from "../domain/work-sets";
import * as confirmations from "./confirmations";
import { asResult, commitWrite, payloadDigest } from "./guarded-write";
import { statedReferences } from "./references";

type Db = D1Database;
const PREVIEW_MINUTES = 60;
const intentFor = (previewId: string, digest: string) => `program_activate:${previewId}:${digest}`;

// ---------- reading ----------

export type SlotView = {
  slot_id: string; ordinal: number; exercise_id: string; exercise_name: string; role: "main" | "accessory";
  sets: number; rep_range: [number, number]; rir_target: number | null; rest_seconds: [number, number]; note: string | null;
};
export type TemplateView = { template_id: string; ordinal: number; name: string; slots: SlotView[] };
export type ProgramView = {
  program_id: string; name: string; version_id: string; revision: number; preset_id: PresetId; policy_version: string;
  catalog_version: string; source: "generated" | "custom"; days_per_week: number; activated_at: string;
  explanation: { assumptions: string[]; warnings: string[] }; templates: TemplateView[];
};

type SlotRow = {
  id: string; template_id: string; ordinal: number; exercise_id: string; role: "main" | "accessory"; sets: number;
  rep_min: number; rep_max: number; rir_target: number | null; rest_min_s: number; rest_max_s: number; note: string | null;
};
export const slotView = (r: SlotRow): SlotView => ({
  slot_id: r.id, ordinal: r.ordinal, exercise_id: r.exercise_id, exercise_name: exerciseById(r.exercise_id)?.name ?? r.exercise_id, role: r.role,
  sets: r.sets, rep_range: [r.rep_min, r.rep_max], rir_target: r.rir_target, rest_seconds: [r.rest_min_s, r.rest_max_s], note: r.note,
});

type VersionRow = {
  id: string; program_id: string; revision: number; name: string; preset_id: PresetId; policy_version: string; catalog_version: string;
  source: "generated" | "custom"; days_per_week: number; explanation_json: string; created_at: string;
};
type TemplateRow = { id: string; version_id: string; ordinal: number; name: string };

const assembleVersion = (v: VersionRow, templates: TemplateRow[], slots: SlotRow[]): ProgramView => ({
  program_id: v.program_id, name: v.name, version_id: v.id, revision: v.revision, preset_id: v.preset_id, policy_version: v.policy_version,
  catalog_version: v.catalog_version, source: v.source, days_per_week: v.days_per_week, activated_at: v.created_at,
  explanation: JSON.parse(v.explanation_json),
  templates: templates
    .filter((t) => t.version_id === v.id)
    .sort((a, b) => a.ordinal - b.ordinal)
    .map((t) => ({ template_id: t.id, ordinal: t.ordinal, name: t.name, slots: slots.filter((s) => s.template_id === t.id).sort((a, b) => a.ordinal - b.ordinal).map(slotView) })),
});

export async function loadVersion(db: Db, userId: UserId, versionId: string): Promise<ProgramView | null> {
  const [v, templates, slots] = await db.batch([
    db.prepare("SELECT * FROM program_version WHERE user_id = ? AND id = ?").bind(userId, versionId),
    db.prepare("SELECT id, version_id, ordinal, name FROM program_template WHERE user_id = ? AND version_id = ?").bind(userId, versionId),
    db
      .prepare(`SELECT s.* FROM program_slot s JOIN program_template t ON t.user_id = s.user_id AND t.id = s.template_id WHERE s.user_id = ? AND t.version_id = ?`)
      .bind(userId, versionId),
  ]);
  const row = (v.results as VersionRow[])[0];
  return row ? assembleVersion(row, templates.results as TemplateRow[], slots.results as SlotRow[]) : null;
}

export async function activeProgram(db: Db, userId: UserId): Promise<ProgramView | null> {
  const p = await db.prepare("SELECT active_version_id FROM program WHERE user_id = ? AND active = 1").bind(userId).first<{ active_version_id: string }>();
  return p ? loadVersion(db, userId, p.active_version_id) : null;
}

/** Whether the lifter has an active program, without loading it. */
export const hasActiveProgram = async (db: Db, userId: UserId): Promise<boolean> =>
  (await db.prepare("SELECT 1 AS yes FROM program WHERE user_id = ? AND active = 1 LIMIT 1").bind(userId).first()) !== null;

export type NextWorkout = { template: TemplateView; position: string; last: { template_name: string; local_date: string; status: SessionStatus } | null };

/**
 * The next template in rotation: the one after the template of the most recent session of this
 * program (any version). Missed days never stack up; an out-of-order workout moves the rotation.
 */
export async function nextWorkout(db: Db, userId: UserId, program: ProgramView): Promise<NextWorkout | null> {
  if (program.templates.length === 0) return null;
  const last = await db
    .prepare(
      `SELECT t.ordinal, t.name, w.local_date, w.status FROM workout_session w
       JOIN program_version v ON v.user_id = w.user_id AND v.id = w.program_version_id
       JOIN program_template t ON t.user_id = w.user_id AND t.id = w.template_id
       WHERE w.user_id = ? AND v.program_id = ? ORDER BY w.started_at DESC, w.id DESC LIMIT 1`,
    )
    .bind(userId, program.program_id)
    .first<{ ordinal: number; name: string; local_date: string; status: SessionStatus }>();
  const n = program.templates.length;
  const ordinal = last ? (last.ordinal % n) + 1 : 1;
  const template = program.templates.find((t) => t.ordinal === ordinal) ?? program.templates[0];
  return {
    template,
    position: `${template.ordinal} of ${n}`,
    last: last ? { template_name: last.name, local_date: last.local_date, status: last.status } : null,
  };
}

/** Whether this exercise has logged work sets, which is what start guidance uses before anything stated. */
export const hasLoggedWorkSets = async (db: Db, userId: UserId, exerciseId: string): Promise<boolean> => (await lastPerformance(db, userId, [exerciseId])).has(exerciseId);

/** The most recent session's work sets (isWorkSet, written as SQL) for each exercise: the only basis for a starting load. */
async function lastPerformance(db: Db, userId: UserId, exerciseIds: readonly string[]): Promise<Map<string, LastPerformance>> {
  const out = new Map<string, LastPerformance>();
  if (exerciseIds.length === 0) return out;
  const ids = [...new Set(exerciseIds)];
  const rows = await db
    .prepare(
      `SELECT o.exercise_id, w.id AS session_id, w.local_date, s.reps, s.load_milliunit, s.load_unit, s.load_basis, s.rir
       FROM workout_set s
       JOIN exercise_occurrence o ON o.user_id = s.user_id AND o.id = s.exercise_occurrence_id
       JOIN workout_session w ON w.user_id = o.user_id AND w.id = o.session_id
       WHERE s.user_id = ? AND s.voided = 0 AND s.completed = 1 AND s.set_type IN (${WORK_SET_TYPES.map(() => "?").join(", ")})
         AND o.exercise_id IN (${ids.map(() => "?").join(", ")})
       ORDER BY w.started_at DESC, w.id DESC, o.ordinal, s.ordinal LIMIT 2000`,
    )
    .bind(userId, ...WORK_SET_TYPES, ...ids)
    .all<{ exercise_id: string; session_id: string; local_date: string; reps: number | null; load_milliunit: number | null; load_unit: Load["unit"]; load_basis: Load["basis"]; rir: number | null }>();
  const sessionOf = new Map<string, string>();
  for (const r of rows.results) {
    const pinned = sessionOf.get(r.exercise_id);
    if (pinned && pinned !== r.session_id) continue;
    sessionOf.set(r.exercise_id, r.session_id);
    const entry = out.get(r.exercise_id) ?? { local_date: r.local_date, sets: [] };
    entry.sets.push({ reps: r.reps, load: { value: r.load_milliunit === null ? null : r.load_milliunit / 1000, unit: r.load_unit, basis: r.load_basis }, rir: r.rir });
    out.set(r.exercise_id, entry);
  }
  return out;
}

/**
 * How to pick a starting weight for each of these exercises (D-16, D-31), from one read of the
 * lifter's record: their own last work sets of that exact exercise; with none, what they said they
 * lift for it; with neither, a calibration instruction. Never an invented number. Ask for every exercise up front; asking the returned
 * guide about one that wasn't read is a bug, and it throws so "no history" is never claimed for it.
 */
export async function startGuide(db: Db, userId: UserId, exerciseIds: readonly string[]): Promise<(exerciseId: string, target: StartTarget) => StartGuidance> {
  const read = new Set(exerciseIds);
  const [last, stated] = await Promise.all([lastPerformance(db, userId, exerciseIds), statedReferences(db, userId, exerciseIds)]);
  return (exerciseId, target) => {
    if (!read.has(exerciseId)) throw new Error(`startGuide: history for ${exerciseId} was not read`);
    return startGuidance(target, last.get(exerciseId), stated.get(exerciseId));
  };
}

// ---------- preview ----------

/** `variation`: which variation a generated draft is; null for the lifter's own plan; absent on receipts from before D-42. */
export type PreviewReceipt = { preview_id: string; expires_at: string; digest: string; base_version_id: string | null; report: PlanReport; variation?: number | null };

const NO_SUCH_PREVIEW = "No such preview on your account. Make one with program_preview.";
const CLOSED_PREVIEW = "That preview is closed: it expired or a newer draft took its place. Make a new one with program_preview and review it again.";

/**
 * `request` is what a generated draft was asked for, kept as the tool took it so another version
 * can start from the same answers (D-42). `replaces_preview_id` names the open draft this one takes
 * the place of: it is closed, and its confirmation withdrawn, in the same batch.
 */
export async function createPreview(
  db: Db, userId: UserId,
  input: { operation_id: string; payload: unknown; report: PlanReport; base_version_id: string | null; request?: unknown; variation?: number | null; replaces_preview_id?: string | null },
  now: string,
): Promise<Result<PreviewReceipt & { confirmation_token?: string }>> {
  // The token never enters the receipt: only its hash is stored (spec §09), so a retry can't show it again.
  let token: string | undefined;
  const key = {
    userId, tool: "program_preview", operationId: input.operation_id, payload: input.payload, now,
    replayNote: "Already previewed earlier. The confirmation token is shown only once: make a new preview to activate.",
  };
  const r = await commitWrite<PreviewReceipt>(db, key, async () => {
    // Once a lifter is looking at a newer draft, the one it replaced can't be activated by anyone
    // still holding its token. Guarded: of two drafts racing to replace the same one, one loses.
    const closing: D1PreparedStatement[] = [];
    const withdrawn: D1PreparedStatement[] = [];
    if (input.replaces_preview_id) {
      const old = await db.prepare("SELECT digest, expires_at FROM program_preview WHERE user_id = ? AND id = ?").bind(userId, input.replaces_preview_id).first<{ digest: string; expires_at: string }>();
      if (!old) return fail("NOT_FOUND", NO_SUCH_PREVIEW);
      if (old.expires_at <= now) return fail("STALE_PREVIEW", CLOSED_PREVIEW);
      closing.push(db.prepare("UPDATE program_preview SET expires_at = ? WHERE user_id = ? AND id = ? AND expires_at > ?").bind(now, userId, input.replaces_preview_id, now));
      withdrawn.push(confirmations.withdraw(db, userId, intentFor(input.replaces_preview_id, old.digest), now));
    }

    const digest = await payloadDigest(input.report.plan);
    const preview_id = newId("prv");
    // The confirmation expires with the preview.
    const confirmation = await confirmations.issue(db, userId, intentFor(preview_id, digest), PREVIEW_MINUTES, now);
    token = confirmation.token;
    const receipt: PreviewReceipt = {
      preview_id,
      expires_at: confirmation.expires_at,
      digest,
      base_version_id: input.base_version_id,
      report: input.report,
      variation: input.variation ?? null,
    };
    return {
      receipt,
      guarded: closing,
      effects: [
        ...withdrawn,
        db.prepare("INSERT INTO program_preview (user_id, id, plan_json, digest, base_version_id, created_at, expires_at, request_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(userId, receipt.preview_id, JSON.stringify(input.report), digest, input.base_version_id, now, receipt.expires_at, input.request == null ? null : JSON.stringify(input.request)),
        confirmation.statement,
      ],
      onLostRace: async () => (closing.length ? fail("STALE_PREVIEW", CLOSED_PREVIEW) : fail("INTERNAL_ERROR", "Saving the preview failed unexpectedly.")),
    };
  });
  return r.ok && !r.replayed ? ok({ ...r.data, confirmation_token: token }) : asResult(r);
}

/**
 * A draft's plan and what it was asked for, whether or not it is still open: what another version
 * is drafted from (D-42). Closed drafts are read too, so a retried request finds what its first
 * attempt found. `request` is as stored: the caller parses it.
 */
export async function draftedPreview(db: Db, userId: UserId, previewId: string): Promise<{ plan: Plan; request: unknown } | null> {
  const row = await db.prepare("SELECT plan_json, request_json FROM program_preview WHERE user_id = ? AND id = ?").bind(userId, previewId).first<{ plan_json: string; request_json: string | null }>();
  return row ? { plan: (JSON.parse(row.plan_json) as PlanReport).plan, request: row.request_json === null ? null : JSON.parse(row.request_json) } : null;
}

// ---------- activation ----------

export type ActivateReceipt = {
  program_id: string; program_version_id: string; revision: number; name: string; previous_version_id: string | null;
  templates: { template_id: string; name: string; slots: { slot_id: string; exercise_id: string; exercise_name: string }[] }[];
};

export async function activateProgram(
  db: Db, userId: UserId,
  input: { preview_id: string; confirmation_token: string; expected_active_version_id: string | null; operation_id: string },
  now: string,
): Promise<Result<ActivateReceipt>> {
  const key = { userId, tool: "program_activate", operationId: input.operation_id, payload: input, now, replayNote: "Already activated earlier; this is the original receipt." };
  return asResult(await commitWrite<ActivateReceipt>(db, key, async () => {
    const preview = await db
      .prepare("SELECT id, plan_json, digest, base_version_id, expires_at FROM program_preview WHERE user_id = ? AND id = ?")
      .bind(userId, input.preview_id)
      .first<{ id: string; plan_json: string; digest: string; base_version_id: string | null; expires_at: string }>();
    if (!preview) return fail("NOT_FOUND", NO_SUCH_PREVIEW);
    if (preview.expires_at <= now) return fail("STALE_PREVIEW", CLOSED_PREVIEW);

    const current = await db.prepare("SELECT id, active_version_id FROM program WHERE user_id = ? AND active = 1").bind(userId).first<{ id: string; active_version_id: string }>();
    const currentVersion = current?.active_version_id ?? null;
    if (currentVersion !== input.expected_active_version_id)
      return fail("VERSION_CONFLICT", "Your active program has changed since this preview was made, so nothing was activated.", { current_active_version_id: currentVersion, next_action: "REFETCH_AND_RECONCILE" });
    if (preview.base_version_id && preview.base_version_id !== currentVersion)
      return fail("STALE_PREVIEW", "This preview edits a program version that is no longer active. Make a new preview from the current program.");

    const report = JSON.parse(preview.plan_json) as PlanReport;
    const plan: Plan = report.plan;
    const isEdit = preview.base_version_id !== null;
    const programId = isEdit ? current!.id : newId("prg");
    const revision = isEdit
      ? ((await db.prepare("SELECT max(revision) AS r FROM program_version WHERE user_id = ? AND program_id = ?").bind(userId, programId).first<{ r: number }>())!.r ?? 0) + 1
      : 1;
    const versionId = newId("pgv");

    const guarded: D1PreparedStatement[] = [await confirmations.consume(db, userId, intentFor(preview.id, preview.digest), input.confirmation_token, now)];
    if (current && isEdit)
      guarded.push(
        db.prepare("UPDATE program SET active_version_id = ?, name = ? WHERE user_id = ? AND id = ? AND active = 1 AND active_version_id = ?")
          .bind(versionId, plan.name, userId, current.id, currentVersion),
      );
    else if (current)
      guarded.push(db.prepare("UPDATE program SET active = 0 WHERE user_id = ? AND id = ? AND active = 1 AND active_version_id = ?").bind(userId, current.id, currentVersion));
    else
      // No active program expected: this matches one row only while that is still true.
      guarded.push(db.prepare("UPDATE account SET id = id WHERE id = ? AND NOT EXISTS (SELECT 1 FROM program WHERE user_id = ? AND active = 1)").bind(userId, userId));

    const effects: D1PreparedStatement[] = [];
    if (!isEdit)
      effects.push(
        db.prepare("INSERT INTO program (user_id, id, name, active, active_version_id, created_at) VALUES (?, ?, ?, 1, ?, ?)").bind(userId, programId, plan.name, versionId, now),
      );
    effects.push(
      db
        .prepare(
          `INSERT INTO program_version (user_id, id, program_id, revision, name, preset_id, policy_version, catalog_version, source, days_per_week,
             based_on_version_id, explanation_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          userId, versionId, programId, revision, plan.name, plan.preset_id, plan.policy_version, CATALOG_VERSION, plan.preset_id === "manual" ? "custom" : "generated", plan.days_per_week,
          preview.base_version_id, JSON.stringify({ assumptions: report.assumptions, warnings: report.warnings }), now,
        ),
    );
    const templates: ActivateReceipt["templates"] = [];
    for (const [ti, t] of plan.templates.entries()) {
      const templateId = newId("tpl");
      effects.push(db.prepare("INSERT INTO program_template (user_id, id, version_id, ordinal, name) VALUES (?, ?, ?, ?, ?)").bind(userId, templateId, versionId, ti + 1, t.name));
      const slots: ActivateReceipt["templates"][number]["slots"] = [];
      for (const [si, s] of t.slots.entries()) {
        const slotId = newId("slt");
        effects.push(
          db
            .prepare(
              `INSERT INTO program_slot (user_id, id, template_id, ordinal, exercise_id, role, sets, rep_min, rep_max, rir_target, rest_min_s, rest_max_s, note)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .bind(userId, slotId, templateId, si + 1, s.exercise_id, s.role, s.sets, s.rep_range[0], s.rep_range[1], s.rir_target, s.rest_seconds[0], s.rest_seconds[1], s.note),
        );
        slots.push({ slot_id: slotId, exercise_id: s.exercise_id, exercise_name: exerciseById(s.exercise_id)?.name ?? s.exercise_id });
      }
      templates.push({ template_id: templateId, name: t.name, slots });
    }
    effects.push(db.prepare("DELETE FROM program_preview WHERE user_id = ? AND id = ?").bind(userId, preview.id));

    const receipt: ActivateReceipt = { program_id: programId, program_version_id: versionId, revision, name: plan.name, previous_version_id: currentVersion, templates };
    return {
      receipt, guarded, effects,
      onLostRace: async () => {
        // Either the token was wrong, used or expired, or the active program moved under us.
        const now2 = await db.prepare("SELECT active_version_id FROM program WHERE user_id = ? AND active = 1").bind(userId).first<{ active_version_id: string }>();
        if ((now2?.active_version_id ?? null) !== currentVersion)
          return fail("VERSION_CONFLICT", "Your active program has changed since this preview was made, so nothing was activated.", { current_active_version_id: now2?.active_version_id ?? null, next_action: "REFETCH_AND_RECONCILE" });
        // Tool contract (see confirmations.ts): STALE_PREVIEW with details.code STALE_CONFIRMATION.
        return fail("STALE_PREVIEW", "That confirmation is wrong, expired or already used. Show the preview again and use its token.", { code: "STALE_CONFIRMATION" });
      },
    };
  }));
}

// ---------- export ----------

export async function exportPrograms(db: Db, userId: UserId) {
  // Four queries for every program and version the user has ever had (D-17: stay inside D1's per-request budget).
  const [programs, versions, templates, slots, previews] = await db.batch([
    db.prepare("SELECT id, name, active, active_version_id, created_at FROM program WHERE user_id = ? ORDER BY created_at, id").bind(userId),
    db.prepare("SELECT * FROM program_version WHERE user_id = ? ORDER BY program_id, revision").bind(userId),
    db.prepare("SELECT id, version_id, ordinal, name FROM program_template WHERE user_id = ?").bind(userId),
    db.prepare("SELECT * FROM program_slot WHERE user_id = ?").bind(userId),
    db.prepare("SELECT id, created_at, expires_at, plan_json, request_json FROM program_preview WHERE user_id = ? ORDER BY created_at").bind(userId),
  ]);
  const views = (versions.results as VersionRow[]).map((v) => assembleVersion(v, templates.results as TemplateRow[], slots.results as SlotRow[]));
  return {
    programs: (programs.results as { id: string; name: string; active: number; active_version_id: string; created_at: string }[]).map((p) => ({
      ...p, active: p.active === 1, versions: views.filter((v) => v.program_id === p.id),
    })),
    program_previews: (previews.results as { id: string; created_at: string; expires_at: string; plan_json: string; request_json: string | null }[]).map(({ plan_json, request_json, ...p }) => ({
      ...p, report: JSON.parse(plan_json), request: request_json === null ? null : JSON.parse(request_json),
    })),
  };
}
