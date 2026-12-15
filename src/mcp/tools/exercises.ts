// MCP tools: exercise_search, exercise_get, exercise_substitute (spec M12, M13; D-10, D-12).
import { z } from "zod";
import { CATALOG, CATALOG_CHANGES, CATALOG_REVIEW, CATALOG_VERSION, exerciseById, exerciseSummary, expandEquipment, resolveExercise, type Resolution } from "../../domain/catalog";
import { rankSubstitutes, type SubstitutionResult } from "../../domain/catalog/substitute";
import type { Exercise } from "../../domain/catalog/types";
import { TRAINING_GOALS, type TrainingGoal } from "../../domain/profile";
import { fail } from "../../domain/result";
import * as profiles from "../../storage/profile";
import * as w from "../../storage/workouts";
import { equipmentList, exerciseIds, id, okData, READ, tool, type ToolContext } from "../tool";

// ---------- What each tool returns ----------
// `ToolResults` (../results.ts) names these by tool.

type Usage = Awaited<ReturnType<typeof w.exerciseUsage>>;

/** exercise_search: one resolved exercise, or the candidates to ask about. */
export function searchView(r: Resolution, usage: Usage) {
  const view = (e: Exercise) => ({ ...exerciseSummary(e), used_before: usage.get(e.id) ?? null });
  return r.status === "resolved"
    ? { status: r.status, resolved_by: r.resolved_by, exercise: view(r.exercise) }
    : r.reason === "near_name"
      ? {
          status: r.status,
          reason: r.reason,
          question: `${r.candidates[0].name} (in this workout) or ${r.candidates[1].name}?`,
          candidates: r.candidates.map(view),
        }
      : { status: r.status, candidates: r.candidates.map(view) };
}
export type SearchView = ReturnType<typeof searchView>;

/** exercise_get: the catalog entry and the lifter's own use of it. */
export const exerciseView = (e: Exercise, usage: Usage) => ({
  catalog_version: CATALOG_VERSION,
  knowledge: CATALOG_REVIEW,
  exercise: e,
  used_before: usage.get(e.id) ?? null,
  catalog_changes: CATALOG_CHANGES.filter((c) => c.exercise_id === e.id),
});
export type ExerciseView = ReturnType<typeof exerciseView>;

/** exercise_substitute: ranked alternatives, what they were ranked for, and where a swap would go. */
export function alternativesView(p: {
  exercise: Exercise;
  goal: TrainingGoal;
  equipmentSource: "request" | "profile" | "unknown";
  result: SubstitutionResult;
  /** Every place the exercise is still in an open workout; a swap has a target only when there is exactly one. */
  places: { session_id: string; exercise_occurrence_id: string }[];
}) {
  return {
    original: exerciseSummary(p.exercise),
    goal_used: p.goal,
    equipment_source: p.equipmentSource,
    policy_version: p.result.policy_version,
    alternatives: p.result.alternatives.map(({ exercise: e, ...rest }) => ({ exercise: exerciseSummary(e), ...rest })),
    notices: p.result.notices,
    swap_target: p.places.length === 1 ? p.places[0] : null,
    knowledge: CATALOG_REVIEW,
  };
}
export type AlternativesView = ReturnType<typeof alternativesView>;

export function registerExerciseTools(ctx: ToolContext) {
  const { db } = ctx;

  tool(ctx, "exercise_search",
    {
      description:
        "Turn an exercise name into a catalog exercise_id. Returns 'resolved' with one exercise, or candidates to ask the user to choose from. " +
        "Pass session_id while logging: a name only one exercise in that workout fits resolves to it. Candidates the user has logged before come first. " +
        "With reason 'near_name', the name is one letter from an exercise already in the workout: ask the question given, once.",
      inputSchema: z.object({ query: z.string().min(1).max(200), session_id: id.optional(), limit: z.number().int().min(1).max(20).optional() }).strict(),
      annotations: READ,
    },
    async (userId, { query, session_id, limit }) => {
      const [usage, inSession] = await Promise.all([w.exerciseUsage(db, userId), session_id ? w.sessionExerciseIds(db, userId, session_id) : null]);
      if (session_id && !inSession) return fail("NOT_FOUND", "No such workout.");
      const r = resolveExercise(query, { limit, sessionExerciseIds: inSession ?? undefined, usedExerciseIds: new Set(usage.keys()) });
      return okData(searchView(r, usage));
    },
  );

  tool(ctx, "exercise_get",
    {
      description: "Everything Lifters Ledger knows about one exercise: muscles, movement, equipment, load convention, cues, and the user's own history with it. Use to answer 'what does this work?' or 'why this exercise?'.",
      inputSchema: z.object({ exercise_id: id }).strict(),
      annotations: READ,
    },
    async (userId, { exercise_id }) => {
      const e = exerciseById(exercise_id);
      if (!e) return fail("NOT_FOUND", "Unknown exercise_id; find it with exercise_search.");
      return okData(exerciseView(e, await w.exerciseUsage(db, userId)));
    },
  );

  tool(ctx, "exercise_substitute",
    {
      description:
        "Rank alternatives to an exercise, with reasons and tradeoffs. Suggestions only: changes nothing and never carries a weight over. " +
        "reason 'discomfort' means it hurts: relay Lifters Ledger's stop-and-get-checked notice; never diagnose or promise an alternative is safe. " +
        "Equipment and goal default to the profile. When the exercise is in the lifter's open workout, swap_target says where a swap would go.",
      inputSchema: z
        .object({
          exercise_id: id,
          reason: z.enum(["equipment", "preference", "discomfort", "fatigue", "skill", "other"]),
          available_equipment: equipmentList.optional(),
          goal: z.enum(TRAINING_GOALS).optional(),
          exclude_exercise_ids: exerciseIds.optional(),
          limit: z.number().int().min(1).max(10).optional(),
        })
        .strict(),
      annotations: READ,
      ui: "cards",
    },
    async (userId, args) => {
      const exercise = exerciseById(args.exercise_id);
      if (!exercise) return fail("NOT_FOUND", "Unknown exercise_id; find it with exercise_search.");
      const [profile, usage, open] = await Promise.all([profiles.getProfile(db, userId), w.exerciseUsage(db, userId), w.openSessions(db, userId)]);
      // Where a swap would go: the one place this exercise is still in an open workout. With none,
      // or more than one, there is nothing a tap could mean.
      const places = open.flatMap((s) => s.exercises.filter((e) => e.exercise_id === exercise.id && !e.swapped_to).map((e) => ({ session_id: s.id, exercise_occurrence_id: e.exercise_occurrence_id })));
      const prefs = profile.preferences;
      const equipment = args.available_equipment ?? prefs.equipment ?? null;
      const goal = args.goal ?? prefs.goal ?? "general";
      const result = rankSubstitutes({
        exercise,
        catalog: CATALOG,
        goal,
        reason: args.reason,
        availableEquipment: equipment ? expandEquipment(equipment) : null,
        excludedIds: new Set([...(prefs.excluded_exercises ?? []), ...(args.exclude_exercise_ids ?? [])]),
        usage,
        limit: args.limit ?? 5,
      });
      return okData(alternativesView({ exercise, goal, equipmentSource: args.available_equipment ? "request" : prefs.equipment ? "profile" : "unknown", result, places }));
    },
  );
}
