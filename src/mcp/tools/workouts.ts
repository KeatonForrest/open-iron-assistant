// MCP tools: workout_get_next, workout_start, workout_log_sets, workout_correct_set, workout_swap_exercise,
import { z } from "zod";
import { CATALOG_REVIEW, exerciseById } from "../../domain/catalog";
import { policyLabel } from "../../domain/program/policies";
import type { StartGuidance } from "../../domain/program/start-guidance";
import { fail, type UserId } from "../../domain/result";
import { setInputSchema, setPatchSchema } from "../../domain/sets";
import { summarize, weeksEnding, type Week } from "../../domain/training-summary";
import { getProfile } from "../../storage/profile";
import * as programs from "../../storage/programs";
import { finishSummary } from "../../domain/work-sets";
import { setupFor } from "../../storage/setup";
import * as w from "../../storage/workouts";
import { date, id, okData, opId, READ, tool, version, WRITE, type ToolContext } from "../tool";
// workout_complete, workout_history, training_summary, operation_get (spec M06-M11, M14, M22; D-08, D-16, D-30).

const MAX_SETS_PER_CALL = 100;

// ---------- What each tool returns ----------
// One named function per result that is put together here; `ToolResults` (../results.ts) names them
// all by tool. A tool whose result is a storage receipt as it stands has no function of its own.

type Db = ToolContext["db"];

/** workout_get_next: open workouts, and the active program's next workout with a starting guide per exercise. */
export async function nextView(db: Db, userId: UserId) {
  const [open, program] = await Promise.all([w.openSessions(db, userId), programs.activeProgram(db, userId)]);
  if (!program)
    return { open_sessions: open, next: null, program: null, hint: "No active program. Offer to build one with program_preview, or log an ad hoc workout.", ...(await setupFor(db, userId)) };
  const next = await programs.nextWorkout(db, userId, program);
  const start = await programs.startGuide(db, userId, next?.template.slots.map((s) => s.exercise_id) ?? []);
  return {
    open_sessions: open,
    program: { program_id: program.program_id, name: program.name, version_id: program.version_id, policy: policyLabel(program.preset_id) },
    next: next && {
      template_id: next.template.template_id,
      name: next.template.name,
      position: next.position,
      last_program_workout: next.last,
      exercises: next.template.slots.map((slot) => ({ ...slot, start: start(slot.exercise_id, slot) })),
      rotation_note: "Workouts run in order; a missed day just shifts the rotation and nothing doubles up. Any template can be started out of order with workout_start.",
    },
    knowledge: CATALOG_REVIEW,
  };
}
export type NextView = Awaited<ReturnType<typeof nextView>>;

/** workout_start: the receipt, with a starting guide on each exercise of a program workout. */
export type StartView = Omit<w.StartReceipt, "exercises"> & { exercises?: (NonNullable<w.StartReceipt["exercises"]>[number] & { start: StartGuidance })[] };
export async function startView(db: Db, userId: UserId, receipt: w.StartReceipt): Promise<StartView> {
  const { exercises } = receipt;
  if (!exercises) return { ...receipt, exercises }; // an ad hoc workout: nothing to guide
  const start = await programs.startGuide(db, userId, exercises.map((e) => e.exercise_id));
  return { ...receipt, exercises: exercises.map((e) => ({ ...e, start: start(e.exercise_id, e.prescribed) })) };
}

/** workout_swap_exercise: the receipt, with the targets the replacement took over and where to start it. */
export async function swapView(db: Db, userId: UserId, receipt: w.SwapReceipt) {
  const session = await w.loadSession(db, userId, receipt.session_id);
  const occ = session?.exercises.find((e) => e.exercise_occurrence_id === receipt.replacement.exercise_occurrence_id);
  const start = await programs.startGuide(db, userId, [receipt.replacement.exercise_id]);
  const target = occ?.prescribed ?? null;
  return {
    ...receipt,
    replacement: { ...receipt.replacement, prescribed: target, start: target ? start(receipt.replacement.exercise_id, target) : null },
    note: `Nothing carries over from ${receipt.replaced.exercise_name}'s weights.`,
  };
}
export type SwapView = Awaited<ReturnType<typeof swapView>>;

/** workout_complete: the receipt, with what the workout added up to and the next workout's name. */
export async function finishView(db: Db, userId: UserId, receipt: w.CompleteReceipt) {
  // Read now, not kept in the receipt: a retry shows the workout and the rotation as they stand.
  const [session, program] = await Promise.all([w.loadSession(db, userId, receipt.session_id), programs.activeProgram(db, userId)]);
  const next = program && (await programs.nextWorkout(db, userId, program));
  return { ...receipt, summary: session && finishSummary(session), next_workout: next ? { name: next.template.name, position: next.position } : null };
}
export type FinishView = Awaited<ReturnType<typeof finishView>>;

/** training_summary: what the logged sets in `weeks` add up to, for all training or one lift. */
export async function summaryView(db: Db, userId: UserId, timezone: string | null, weeks: Week[], exerciseId: string | undefined) {
  const sessions = await w.sessionsBetween(db, userId, weeks[0].from_date, weeks.at(-1)!.to_date, exerciseId);
  return { timezone, exercise_id: exerciseId ?? null, ...summarize(sessions, weeks, exerciseId !== undefined) };
}
export type SummaryView = Awaited<ReturnType<typeof summaryView>>;

export type OperationView = Awaited<ReturnType<typeof w.getOperation>>;

export function registerWorkoutTools(ctx: ToolContext) {
  const { db, now } = ctx;

  tool(ctx, "workout_get_next",
    {
      description:
        "What to do now: open workouts with their logged sets, and the next workout of the active program with every exercise's targets and a starting-weight " +
        "guide from the user's own history. Read-only; works in a brand-new chat. Use for 'what should I lift today?'.",
      inputSchema: z.object({}).strict(),
      annotations: READ,
      ui: "cards",
    },
    async (userId) => okData(await nextView(db, userId)),
  );

  tool(ctx, "workout_start",
    {
      description:
        "Start a workout: template_id from workout_get_next or program_get for a program workout (its exercises and targets are set up), or ad_hoc_label for a free session. " +
        "Returns session_id, version and each exercise_occurrence_id to log against.",
      inputSchema: z.object({ template_id: id.optional(), ad_hoc_label: z.string().min(1).max(120).optional(), operation_id: opId }).strict(),
      annotations: WRITE,
    },
    async (userId, args) => {
      const r = await w.startSession(db, userId, args, now());
      return r.ok ? { ...r, data: await startView(db, userId, r.data) } : r;
    },
  );

  tool(ctx, "workout_log_sets",
    {
      description:
        "Save sets atomically: all or nothing. One group per exercise; identify it by exercise_occurrence_id (already in the workout) or exercise_id (from exercise_search). " +
        "Send the load exactly as said, with its unit and basis (dumbbells are per_hand, assisted machines are assistance, bodyweight has value null). Ask if unsure.",
      inputSchema: z
        .object({
          session_id: id,
          expected_version: version.describe("Workout version from the last receipt or read."),
          operation_id: opId,
          groups: z
            .array(z.object({ exercise_occurrence_id: id.optional(), exercise_id: id.optional(), sets: z.array(setInputSchema).min(1).max(50) }).strict())
            .min(1)
            .max(20)
            // One message is at most a workout's worth of sets; bigger batches are abuse or a loop (D-17).
            .refine((groups) => groups.reduce((n, g) => n + g.sets.length, 0) <= MAX_SETS_PER_CALL, `at most ${MAX_SETS_PER_CALL} sets per call; split the rest into another call`),
        })
        .strict(),
      annotations: WRITE,
      ui: "cards",
    },
    (userId, args) => w.logSets(db, userId, args, now()),
  );

  tool(ctx, "workout_correct_set",
    {
      description: "Fix or void one saved set by set_id. The previous values stay in history. Pass patch (only changed fields) or void: true.",
      inputSchema: z
        .object({
          session_id: id,
          set_id: id,
          expected_version: version,
          expected_set_revision: version,
          operation_id: opId,
          patch: setPatchSchema.optional(),
          void: z.literal(true).optional(),
        })
        .strict(),
      annotations: { ...WRITE, destructiveHint: true },
      ui: "cards",
    },
    (userId, args) => w.correctSet(db, userId, args, now()),
  );

  tool(ctx, "workout_swap_exercise",
    {
      description:
        "Swap one exercise in today's workout only (equipment busy, discomfort, preference): the replacement takes over the targets, sets already logged stay on the original, " +
        "and the program doesn't change. Find replacements with exercise_substitute. No weight carries over.",
      inputSchema: z
        .object({ session_id: id, exercise_occurrence_id: id, replacement_exercise_id: id, expected_version: version, operation_id: opId })
        .strict(),
      annotations: WRITE,
    },
    async (userId, args) => {
      const r = await w.swapExercise(db, userId, args, now());
      return r.ok ? { ...r, data: await swapView(db, userId, r.data) } : r;
    },
  );

  tool(ctx, "workout_complete",
    {
      description:
        "Finish the workout. Use 'partial' if planned work was skipped, 'abandoned' if stopped early. Never invent missing sets. " +
        "The result carries a summary (work sets per exercise against its target) and the next workout's name.",
      inputSchema: z.object({ session_id: id, expected_version: version, operation_id: opId, outcome: z.enum(["completed", "partial", "abandoned"]) }).strict(),
      annotations: WRITE,
      ui: "cards",
    },
    async (userId, args) => {
      const r = await w.completeSession(db, userId, args, now());
      return r.ok ? { ...r, data: await finishView(db, userId, r.data) } : r;
    },
  );

  tool(ctx, "workout_history",
    {
      description: "Past workouts with their sets, newest first. Filter by date range (the user's local dates), exercise_id or session_id; follow next_cursor for more.",
      inputSchema: z
        .object({
          from_date: date.optional(),
          to_date: date.optional(),
          exercise_id: id.optional(),
          session_id: id.optional(),
          cursor: z.string().min(1).max(512).optional(),
          limit: z.number().int().min(1).max(50).optional(),
        })
        .strict(),
      annotations: READ,
    },
    (userId, args) => w.history(db, userId, args),
  );

  tool(ctx, "training_summary",
    {
      description:
        "What past training adds up to, from logged sets only, over `weeks` (default 4, at most 12) of seven days ending today in the lifter's timezone. " +
        "Returns work sets per muscle per week; for each exercise and way it was loaded, the best set in the window and the top set each week " +
        "(heaviest first, so 225x3 beats 185x8; least help for assisted lifts; reps alone for bodyweight); other set types counted apart; " +
        "workouts started and finished; and program work prescribed against performed. Voided sets are left out and nothing is estimated. " +
        "With exercise_id (from exercise_search) everything is about that one lift: weeks count only workouts with a logged set of it, and the whole-workout figures are null.",
      inputSchema: z.object({ weeks: z.number().int().min(1).max(12).optional(), exercise_id: id.optional() }).strict(),
      annotations: READ,
      ui: "cards",
    },
    async (userId, args) => {
      if (args.exercise_id && !exerciseById(args.exercise_id)) return fail("NOT_FOUND", "Unknown exercise_id; find it with exercise_search.");
      // Without a timezone, weeks end on today's UTC date, and the result says the timezone is unknown.
      const timezone = (await getProfile(db, userId)).timezone;
      const weeks = weeksEnding(w.localDate(now(), timezone ?? "UTC"), args.weeks ?? 4);
      return okData(await summaryView(db, userId, timezone, weeks, args.exercise_id));
    },
  );

  tool(ctx, "operation_get",
    {
      description: "Did that save? Look up an earlier write by its tool name and operation_id. Returns the original receipt, or 'unknown' if it never committed.",
      inputSchema: z.object({ tool: z.string().min(1).max(80), operation_id: opId }).strict(),
      annotations: READ,
    },
    async (userId, { tool, operation_id }) => okData(await w.getOperation(db, userId, tool, operation_id)),
  );
}
