// MCP tools: program_preview, program_activate, program_get (spec M03-M05; D-13, D-16).
import { z } from "zod";
import { CATALOG_REVIEW, EQUIPMENT_PRESETS, exerciseById, expandEquipment } from "../../domain/catalog";
import { MUSCLES, type Muscle } from "../../domain/catalog/types";
import { customPlan, generateProgram, type Plan, type PlanReport } from "../../domain/program/generate";
import { customPlanSchema } from "../../domain/program/plan-schema";
import { policyLabel } from "../../domain/program/policies";
import { EXPERIENCE_LEVELS, TRAINING_GOALS } from "../../domain/profile";
import { fail, type Result, type UserId } from "../../domain/result";
import * as profiles from "../../storage/profile";
import * as programs from "../../storage/programs";
import * as w from "../../storage/workouts";
import { equipmentList, exerciseIds, id, implementKinds, okData, opId, READ, tool, WRITE, type ToolContext } from "../tool";

const MUSCLE_GROUPS: Record<string, readonly Muscle[]> = {
  back: ["lats", "upper_back"], shoulders: ["front_delts", "side_delts", "rear_delts"], arms: ["biceps", "triceps"],
  legs: ["quads", "hamstrings", "glutes"], calves: ["calves_gastrocnemius", "calves_soleus"], core: ["abs", "obliques"],
};
const priorityItem = z.enum([...MUSCLES, ...(Object.keys(MUSCLE_GROUPS) as string[])] as [string, ...string[]]);
const expandPriorities = (items: readonly string[]): Muscle[] => [...new Set(items.flatMap((i) => MUSCLE_GROUPS[i] ?? [i as Muscle]))];

/** What a lifter asks a generated draft for. Kept with the draft, so another version starts from the same answers (D-42). */
const generateRequest = z
  .object({
    name: z.string().min(1).max(80).optional(),
    days_per_week: z.number().int().min(1).max(7),
    session_minutes: z.number().int().min(20).max(180).optional(),
    goal: z.enum(TRAINING_GOALS).optional(),
    experience: z.enum(EXPERIENCE_LEVELS).optional(),
    preset: z.enum(["balanced_hypertrophy", "low_volume_high_effort", "strength_emphasis"]).optional(),
    equipment: equipmentList.optional(),
    priorities: z.array(priorityItem).max(12).describe("Muscles or groups (back, shoulders, arms, legs, calves, core) to emphasize.").optional(),
    exclude_exercise_ids: exerciseIds.optional(),
    prefer_exercise_ids: exerciseIds.optional(),
    prefer_implements: implementKinds.describe("Kinds of equipment to choose wherever one fits, for this draft; defaults to the profile's preferred_implements.").optional(),
    variation: z.number().int().min(0).max(99).describe("0 or absent is the standard plan. 1, 2, 3… is another version from the same answers; the same number gives the same plan.").optional(),
  })
  .strict();
/** A draft's stored request, parsed where it comes back in from D1. */
const storedRequest = z.object({ generate: generateRequest, edit_active: z.boolean() });
/** How many variations another version looks through, before the standard plan, for lifts that differ from the draft it replaces. */
const OTHER_VERSION_TRIES = 8;

/** A preview's plan with names, labels and start guidance: what the user reviews before activating. */
export async function previewView(db: ToolContext["db"], userId: UserId, r: programs.PreviewReceipt & { confirmation_token?: string }) {
  const { report } = r;
  const start = await programs.startGuide(db, userId, report.plan.templates.flatMap((t) => t.slots.map((s) => s.exercise_id)));
  const active = await programs.activeProgram(db, userId);
  return {
    preview_id: r.preview_id,
    expires_at: r.expires_at,
    ...(r.confirmation_token ? { confirmation_token: r.confirmation_token } : {}),
    expected_active_version_id: active?.version_id ?? null,
    edits_version_id: r.base_version_id,
    // Which variation a generated draft is; null for the user's own plan, which has no other version.
    variation: r.variation ?? null,
    program: {
      name: report.plan.name,
      days_per_week: report.plan.days_per_week,
      policy: policyLabel(report.plan.preset_id),
      templates: report.plan.templates.map((t, i) => ({
        name: t.name,
        estimated_minutes: report.estimated_minutes[i],
        exercises: t.slots.map((s) => ({ ...s, exercise_name: exerciseById(s.exercise_id)?.name ?? s.exercise_id, start: start(s.exercise_id, s) })),
      })),
    },
    weekly_direct_sets: report.weekly_direct_sets,
    assumptions: report.assumptions,
    warnings: report.warnings,
    knowledge: CATALOG_REVIEW,
    next_step: "Show the user this plan and its assumptions. Only after they agree, call program_activate with preview_id, confirmation_token and expected_active_version_id.",
  };
}
export type PreviewView = Awaited<ReturnType<typeof previewView>>;

/** program_get: the active program with its policy label and which workout is next, or a hint when there is none. */
export async function programView(db: ToolContext["db"], userId: UserId) {
  const program = await programs.activeProgram(db, userId);
  if (!program) return { program: null, hint: "No active program. Offer to build one with program_preview." };
  const next = await programs.nextWorkout(db, userId, program);
  return { program: { ...program, policy: policyLabel(program.preset_id) }, next_template_id: next?.template.template_id ?? null, knowledge: CATALOG_REVIEW };
}
export type ProgramGetView = Awaited<ReturnType<typeof programView>>;

export function registerProgramTools(ctx: ToolContext) {
  const { db, now } = ctx;

  tool(ctx, "program_preview",
    {
      description:
        "Draft a training program for the user to review: generate one from goal, days, time, equipment and priorities, or check the user's own plan. Saves only a 60-minute preview; " +
        "nothing becomes active until program_activate. Presets: balanced_hypertrophy (default), low_volume_high_effort (experienced lifters only; e.g. a 'Yates- or Mentzer-style' request), " +
        "strength_emphasis. Map a person's named style to the closest preset; never claim it replicates them. Lifters Ledger prescribes no weights. edit_active: true revises the active program. " +
        "A lifter who wants a different mix: pass another_version_of with the draft's preview_id for the next version of the same plan (or variation 1, 2, 3… with generate), " +
        "or prefer_implements for the kinds of equipment they like.",
      inputSchema: z
        .object({
          operation_id: opId,
          edit_active: z.boolean().optional(),
          another_version_of: id
            .describe("A generated draft's preview_id. Lifters Ledger drafts it again from the same answers as the next variation whose lifts differ, and closes that draft in the same save, so only the newest can be activated. Pass it alone.")
            .optional(),
          generate: generateRequest.optional(),
          plan: customPlanSchema
            .describe("The user's own program, kept exactly as given.")
            .optional(),
        })
        .strict(),
      annotations: { ...WRITE, idempotentHint: true },
      ui: "cards",
    },
    async (userId, args) => {
      if ([args.generate, args.plan, args.another_version_of].filter((x) => x !== undefined).length !== 1)
        return fail("INVALID_INPUT", "Pass one of generate (Lifters Ledger builds it), plan (the user's own) or another_version_of (a draft to draft again).");

      // Another version starts from what the draft it replaces was asked for, not from what the caller remembers of it.
      let asked: z.infer<typeof storedRequest> | null = args.generate ? { generate: args.generate, edit_active: args.edit_active === true } : null;
      let before: Plan | null = null;
      if (args.another_version_of) {
        if (args.edit_active !== undefined) return fail("INVALID_INPUT", "Pass another_version_of alone: the draft remembers whether it edits the active program.");
        const draft = await programs.draftedPreview(db, userId, args.another_version_of);
        if (!draft) return fail("NOT_FOUND", "No such preview on your account. Make one with program_preview.");
        const request = storedRequest.safeParse(draft.request);
        if (!request.success)
          return fail("INVALID_INPUT", "That draft has no other version: it is the user's own plan, or what it was asked for was not kept. Call program_preview with generate instead.");
        asked = request.data;
        before = draft.plan;
      }
      const editing = asked ? asked.edit_active : args.edit_active === true;
      const active = editing ? await programs.activeProgram(db, userId) : null;
      if (editing && !active) return fail("NO_ACTIVE_PROGRAM", "There's no active program to edit; make a new one instead.");

      let report: Result<PlanReport>;
      let variation: number | null = null;
      if (args.plan) {
        report = customPlan(args.plan);
      } else {
        const [profile, usage] = await Promise.all([profiles.getProfile(db, userId), w.exerciseUsage(db, userId)]);
        const prefs = profile.preferences;
        // What the request left out comes from the profile once, when a plan is first drafted, and is
        // kept with the draft: another version of it changes the variation and nothing else. Two things
        // are always read fresh: the profile's exclusions, so a lift excluded since is never drafted,
        // and which lifts the lifter has done.
        const defaults = before ? null : prefs;
        const g: z.infer<typeof generateRequest> = {
          ...asked!.generate,
          goal: asked!.generate.goal ?? defaults?.goal,
          experience: asked!.generate.experience ?? defaults?.experience,
          equipment: asked!.generate.equipment ?? defaults?.equipment,
          prefer_implements: asked!.generate.prefer_implements ?? defaults?.preferred_implements,
        };
        asked = { ...asked!, generate: g };
        const equipment = g.equipment;
        if (!equipment)
          return fail("NEEDS_CLARIFICATION", "What equipment can you use? A full commercial gym, a home barbell setup, dumbbells and a bench, or bodyweight only? Or list what you have.", {
            missing: ["equipment"], presets: Object.keys(EQUIPMENT_PRESETS),
          });
        const unknown = [...(g.exclude_exercise_ids ?? []), ...(g.prefer_exercise_ids ?? [])].filter((x) => !exerciseById(x));
        if (unknown.length) return fail("INVALID_INPUT", "Unknown exercise_id; find it with exercise_search.", { unknown });
        const draft = (n: number) =>
          generateProgram({
            name: g.name,
            goal: g.goal ?? null,
            experience: g.experience ?? "unknown",
            days_per_week: g.days_per_week,
            session_minutes: g.session_minutes ?? null,
            equipment: expandEquipment(equipment),
            priorities: expandPriorities(g.priorities ?? []),
            preset: g.preset ?? null,
            excludedIds: new Set([...(prefs.excluded_exercises ?? []), ...(g.exclude_exercise_ids ?? [])]),
            preferredIds: new Set(g.prefer_exercise_ids ?? []),
            usedIds: new Set(usage.keys()),
            preferredKinds: new Set(g.prefer_implements ?? []),
            variation: n,
          });
        // Another version is the next variation whose lifts differ from the draft it replaces. A small
        // equipment list can leave nothing to vary: then nothing is drafted, and nothing is closed.
        const lifts = (plan: Plan) => JSON.stringify(plan.templates.map((t) => t.slots.map((slot) => slot.exercise_id)));
        const from = g.variation ?? 0;
        // The standard plan is tried last: on some equipment lists it is the only plan that differs from any variation.
        const numbers = before ? [...new Set([...Array.from({ length: OTHER_VERSION_TRIES }, (_, i) => (from + 1 + i) % 100), 0])].filter((n) => n !== from) : [from];
        report = fail("NOT_FOUND", "There is no other version of this plan: with this equipment and these choices every variation comes out the same. Nothing was drafted or closed.", { no_other_version: true });
        for (const n of numbers) {
          const tried = draft(n);
          if (tried.ok && before && lifts(tried.data.plan) === lifts(before)) continue;
          report = tried;
          variation = n;
          break;
        }
      }
      if (!report.ok) return report;
      const r = await programs.createPreview(db, userId, {
        operation_id: args.operation_id, payload: args, report: report.data, base_version_id: active?.version_id ?? null,
        request: asked && variation !== null ? { generate: { ...asked.generate, variation }, edit_active: asked.edit_active } : null,
        variation,
        replaces_preview_id: args.another_version_of ?? null,
      }, now());
      if (!r.ok) return r;
      return { ok: true as const, data: await previewView(db, userId, r.data), warnings: r.warnings };
    },
  );

  tool(ctx, "program_activate",
    {
      description:
        "Make a reviewed preview the active program. Only after the user has seen the preview and agreed. Replaces any active program (its history stays). " +
        "Needs the preview's confirmation_token and expected_active_version_id as program_preview returned them.",
      inputSchema: z
        .object({ preview_id: id, confirmation_token: z.string().min(1).max(200), expected_active_version_id: id.nullable(), operation_id: opId })
        .strict(),
      // Replaces the active program, so the app is asked to check with the lifter first (D-43).
      annotations: { ...WRITE, destructiveHint: true, idempotentHint: false },
    },
    (userId, args) => programs.activateProgram(db, userId, args, now()),
  );

  tool(ctx, "program_get",
    {
      description: "The active program: every workout with its exercises and targets, the preset and why it was chosen (assumptions), and which workout is next. Read-only.",
      inputSchema: z.object({}).strict(),
      annotations: READ,
    },
    async (userId) => okData(await programView(db, userId)),
  );
}
