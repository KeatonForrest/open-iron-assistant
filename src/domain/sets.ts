// Set and load shapes (spec §07, Appendix A M08/M09). These zod schemas are the
// source of truth: the MCP tools validate input against them and the types below
// are derived from them.
import { z } from "zod";

export const WEIGHT_UNITS = ["lb", "kg"] as const;
export type WeightUnit = (typeof WEIGHT_UNITS)[number];

const LOAD_BASES = [
  "total_external",
  "per_hand",
  "per_side",
  "added_to_bodyweight",
  "assistance",
  "machine_display",
  "bodyweight",
  "unknown",
] as const;
export type LoadBasis = (typeof LOAD_BASES)[number];

export const SET_TYPES = ["working", "warmup", "drop", "failure", "backoff", "top", "amrap", "myorep", "cluster", "unknown"] as const;

const nullable = <T extends z.ZodType>(t: T) => t.nullable();

export const loadSchema = z.object({
  value: nullable(z.number().min(0).max(100_000)),
  unit: z.enum(WEIGHT_UNITS).nullable(),
  basis: z.enum(LOAD_BASES),
});

const setFieldsSchema = z.object({
  reps: nullable(z.number().int().min(0).max(1000)),
  set_type: z.enum(SET_TYPES),
  load: loadSchema,
  rir: nullable(z.number().min(0).max(10)),
  rpe: nullable(z.number().min(1).max(10)),
  rpe_scale: z.enum(["rir_based", "other", "unknown"]).nullable(),
  duration_seconds: nullable(z.number().int().min(0).max(86_400)),
  distance: z.object({ value: z.number().min(0).max(1_000_000), unit: z.enum(["m", "km", "mi", "ft"]) }).nullable(),
  completed: z.boolean(),
  notes: nullable(z.string().min(1).max(500)),
  side: z.enum(["left", "right", "both", "unspecified"]).nullable(),
});

/** A new set: set_type, load and completed are required; everything else defaults to null (unknown). */
export const setInputSchema = setFieldsSchema.partial().required({ set_type: true, load: true, completed: true }).strict();
export type SetInput = z.infer<typeof setInputSchema>;

/** A correction patch: any subset of fields, at least one. */
export const setPatchSchema = setFieldsSchema
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "patch must change at least one field");
export type SetPatch = z.infer<typeof setPatchSchema>;

export type Load = z.infer<typeof loadSchema>;

/** A fully resolved set as stored and returned: every field present, unknown is null. */
export type SetFacts = z.infer<typeof setFieldsSchema>;

export function toFacts(input: SetInput): SetFacts {
  return {
    reps: input.reps ?? null,
    set_type: input.set_type,
    load: input.load,
    rir: input.rir ?? null,
    rpe: input.rpe ?? null,
    rpe_scale: input.rpe_scale ?? null,
    duration_seconds: input.duration_seconds ?? null,
    distance: input.distance ?? null,
    completed: input.completed,
    notes: input.notes ?? null,
    side: input.side ?? null,
  };
}

/** `details` is for the assistant: the question itself stays in words a lifter can read. */
type LoadProblem = { code: "NEEDS_CLARIFICATION" | "INVALID_INPUT"; message: string; details?: Record<string, unknown> };

/**
 * Fill a missing unit from the profile, or report what must be asked (spec A02: never commit an
 * ambiguous load). Returns the load to store, or the problem to send back.
 */
export function resolveLoad(load: Load, profileUnit: WeightUnit | null): { load: Load; fromProfile: boolean } | LoadProblem {
  if (load.basis === "bodyweight" && load.value !== null && load.value !== 0)
    return { code: "INVALID_INPUT", message: "Bodyweight sets carry no external load; use basis added_to_bodyweight for weighted work." };
  if (load.value === null || load.value === 0 || load.unit !== null) return { load, fromProfile: false };
  if (profileUnit) return { load: { ...load, unit: profileUnit }, fromProfile: true };
  return { code: "NEEDS_CLARIFICATION", message: "Is that weight in lb or kg?", details: { missing: ["weight_unit"], set_with: "profile_update" } };
}

/** Bases whose value is a real mass, so it converts to canonical milligrams. */
const PHYSICAL: ReadonlySet<LoadBasis> = new Set(["total_external", "per_hand", "per_side", "added_to_bodyweight", "assistance"]);
const MG_PER_MILLIUNIT: Record<WeightUnit, number> = { lb: 453.59237, kg: 1000 };

/** Integer storage form: thousandths of the source unit, plus canonical mg where physically meaningful (spec §07). */
export function storedLoad(load: Load): { milliunit: number | null; unit: WeightUnit | null; canonicalMg: number | null } {
  if (load.value === null) return { milliunit: null, unit: load.unit, canonicalMg: null };
  const milliunit = Math.round(load.value * 1000);
  const canonicalMg = load.unit && PHYSICAL.has(load.basis) ? Math.round(milliunit * MG_PER_MILLIUNIT[load.unit]) : null;
  return { milliunit, unit: load.unit, canonicalMg };
}

/** A workout session's lifecycle (GLOSSARY: workout session). Only in_progress accepts new sets. */
export const SESSION_STATUSES = ["in_progress", "completed", "partial", "abandoned"] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];
