// MCP tools: profile_get, profile_update (spec M01, M02) and reference_set (D-31).
import { z } from "zod";
import { exerciseById } from "../../domain/catalog";
import { EXPERIENCE_LEVELS, GOAL_INPUTS } from "../../domain/profile";
import { fail, type UserId } from "../../domain/result";
import { loadSchema, WEIGHT_UNITS } from "../../domain/sets";
import * as profiles from "../../storage/profile";
import { hasLoggedWorkSets } from "../../storage/programs";
import * as references from "../../storage/references";
import { setupFor } from "../../storage/setup";
import { date, equipmentList, exerciseIds, id, implementKinds, okData, opId, READ, tool, version, WRITE, type ToolContext } from "../tool";

/**
 * profile_get and profile_update: the profile, with the setup steps while the lifter is still setting
 * up. `current` is the profile setup is worked out from when it is already in hand; without it
 * setup is read fresh.
 */
export async function profileView(db: ToolContext["db"], userId: UserId, profile: profiles.Profile, current?: profiles.Profile) {
  return { ...profile, ...(await setupFor(db, userId, current)) };
}
export type ProfileView = Awaited<ReturnType<typeof profileView>>;

export function registerProfileTools(ctx: ToolContext) {
  const { db, now } = ctx;

  tool(ctx, "profile_get",
    {
      description:
        "Read the user's profile (weight unit, timezone, equipment, experience, goal) and which fields are still missing. Never guess missing values. " +
        "For a lifter who is still setting up it also returns `setup`: the ordered steps to a first workout, each with one question to ask.",
      inputSchema: z.object({}).strict(),
      annotations: READ,
    },
    async (userId) => {
      const profile = await profiles.getProfile(db, userId);
      return okData(await profileView(db, userId, profile, profile));
    },
  );

  tool(ctx, "profile_update",
    {
      description: "Change profile preferences the user stated. Only send fields they gave; never infer a unit from location.",
      inputSchema: z
        .object({
          patch: z
            .object({
              weight_unit: z.enum(WEIGHT_UNITS).optional(),
              timezone: z.string().min(1).max(64).describe("IANA name, e.g. America/Los_Angeles").optional(),
              experience: z.enum(EXPERIENCE_LEVELS).optional(),
              equipment: equipmentList.optional(),
              excluded_exercises: exerciseIds.describe("exercise_ids the user never wants suggested.").optional(),
              goal: z.enum(GOAL_INPUTS).describe("hypertrophy, strength or general (general_strength and manual are accepted as older names).").optional(),
              preferred_implements: implementKinds.describe("Kinds of equipment the lifter says they would rather use; programs take one wherever it fits. An empty list clears it.").optional(),
            })
            .strict()
            .refine((p) => Object.keys(p).length > 0, "patch must change at least one field"),
          expected_version: version.describe("Profile version from profile_get."),
          operation_id: opId,
        })
        .strict(),
      annotations: WRITE,
    },
    async (userId, args) => {
      const unknown = (args.patch.excluded_exercises ?? []).filter((x) => !exerciseById(x));
      if (unknown.length) return fail("INVALID_INPUT", "Unknown exercise_id in excluded_exercises; find it with exercise_search.", { unknown });
      const r = await profiles.updateProfile(db, userId, args, now());
      // Setup is read now, not taken from the receipt: a replayed save reports today's open steps.
      return r.ok ? { ...r, data: await profileView(db, userId, r.data) } : r;
    },
  );

  tool(ctx, "reference_set",
    {
      description:
        "Save what the lifter says they currently lift for an exercise ('I bench about 185 for 8'), so a lift with no logged sets has a starting point. " +
        "It is their stated number, not a logged set: it never enters workout history or any count, and logged sets of that exercise take over as the starting point. " +
        "One per exercise; stating again replaces it. Save only what the lifter said: never estimate one, convert one or copy one from another exercise.",
      inputSchema: z
        .object({
          exercise_id: id,
          reps: z.number().int().min(1).max(1000),
          load: loadSchema,
          performed_on: date.describe("When they last did it, only if they said.").optional(),
          operation_id: opId,
        })
        .strict(),
      annotations: WRITE,
    },
    async (userId, args) => {
      const r = await references.setReference(db, userId, args, now());
      if (!r.ok || !(await hasLoggedWorkSets(db, userId, args.exercise_id))) return r;
      return { ...r, warnings: [...r.warnings, `You already have logged sets of ${r.data.reference.exercise_name}; starting weights come from those, not from this.`] };
    },
  );
}
