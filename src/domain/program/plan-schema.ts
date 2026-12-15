// The shape of a user's own (custom) program plan. The single source for both
// the program_preview tool's `plan` input and the CustomPlanInput type.
import { z } from "zod";

const repRange = z.tuple([z.number().int().min(1).max(100), z.number().int().min(1).max(100)]).refine(([a, b]) => a <= b, "rep_range is [min, max]");
const restRange = z.tuple([z.number().int().min(0).max(900), z.number().int().min(0).max(900)]).refine(([a, b]) => a <= b, "rest_seconds is [min, max]");

export const customPlanSchema = z
  .object({
    name: z.string().min(1).max(80),
    days_per_week: z.number().int().min(1).max(7).optional(),
    templates: z
      .array(
        z
          .object({
            name: z.string().min(1).max(80),
            slots: z
              .array(
                z
                  .object({
                    exercise_id: z.string().min(1).max(128),
                    sets: z.number().int().min(1).max(10),
                    rep_range: repRange,
                    rir_target: z.number().min(0).max(5).nullable().optional(),
                    rest_seconds: restRange.optional(),
                    note: z.string().min(1).max(200).optional(),
                  })
                  .strict(),
              )
              .min(1)
              .max(12),
          })
          .strict(),
      )
      .min(1)
      .max(7),
  })
  .strict();

export type CustomPlanInput = z.infer<typeof customPlanSchema>;
