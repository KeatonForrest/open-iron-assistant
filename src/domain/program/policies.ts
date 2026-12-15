// Programming policies: one engine, configurable presets (D-14, D-15). Every number here is a
// product default unless its claim says otherwise (src/domain/evidence.ts); presets are
// interpretations, not replicas of anyone's method.
import type { Muscle, Pattern } from "../catalog/types";

export type PresetId = "balanced_hypertrophy" | "low_volume_high_effort" | "strength_emphasis" | "manual";
export type PolicyStatus = "default" | "opt_in" | "manual";
type Range = readonly [number, number];

/** Movement families that count as compound for sets, reps and rest. */
export const COMPOUND_PATTERNS: ReadonlySet<Pattern> = new Set([
  "horizontal_press", "incline_press", "vertical_press", "horizontal_pull", "vertical_pull", "squat", "lunge", "hinge", "hip_thrust",
]);
/** Small muscles that tolerate and suit higher reps. */
const HIGH_REP_MUSCLES: ReadonlySet<Muscle> = new Set(["side_delts", "rear_delts", "calves_gastrocnemius", "calves_soleus", "abs", "obliques", "forearms"]);

export type SlotClass = "main_compound" | "compound" | "isolation" | "isolation_high_rep";
export function slotClass(pattern: Pattern, role: "main" | "accessory", target: Muscle): SlotClass {
  if (COMPOUND_PATTERNS.has(pattern)) return role === "main" ? "main_compound" : "compound";
  return HIGH_REP_MUSCLES.has(target) ? "isolation_high_rep" : "isolation";
}

export type Prescription = { sets: number; reps: Range; rir: number; rest: Range };

export type Policy = {
  id: PresetId;
  version: string;
  label: string;
  status: PolicyStatus;
  description: string;
  /** Who it's for; checked before generating. */
  eligibility: "everyone" | "experienced_opt_in";
  /** Training days the preset supports; requests outside are clamped with a warning. */
  days: Range;
  /** Per slot class, for an experienced lifter. Beginners and unknown experience get conservative adjustments. */
  prescription: Record<SlotClass, Prescription>;
  /** Priority muscles get an extra set, up to this. */
  max_sets_per_exercise: number;
  /** Spec §06: generated plans stop at 16 direct sets per muscle per week. */
  weekly_direct_cap: number;
  claims: readonly string[];
};

const MIN = 60;

export const POLICIES: Record<Exclude<PresetId, "manual">, Policy> = {
  balanced_hypertrophy: {
    id: "balanced_hypertrophy",
    version: "balanced-v3",
    label: "Balanced hypertrophy",
    status: "default",
    description:
      "Moderate volume, controlled effort (2-3 reps in reserve, never to failure), double progression. Follows published consensus ranges " +
      "(ACSM 2026; IUSCA 2021; Helms' Pyramid); not affiliated with or endorsed by their authors.",
    eligibility: "everyone",
    days: [2, 6],
    prescription: {
      main_compound: { sets: 3, reps: [6, 10], rir: 2, rest: [2 * MIN, 3 * MIN] },
      compound: { sets: 3, reps: [8, 12], rir: 2, rest: [2 * MIN, 3 * MIN] },
      isolation: { sets: 2, reps: [10, 15], rir: 2, rest: [1 * MIN, 2 * MIN] },
      isolation_high_rep: { sets: 3, reps: [12, 20], rir: 2, rest: [1 * MIN, 2 * MIN] },
    },
    max_sets_per_exercise: 5,
    weekly_direct_cap: 16,
    claims: ["C-VOL-01", "C-VOL-03", "C-EFF-01", "C-RST-01", "C-FRQ-01", "C-VAR-01", "C-PRO-01"],
  },
  low_volume_high_effort: {
    id: "low_volume_high_effort",
    version: "low-volume-v3",
    label: "Low-volume, high-effort",
    status: "opt_in",
    description:
      "One or two hard working sets per exercise after warm-ups, 1-2 reps in reserve, longer rest, no forced reps. Inspired by published " +
      "low-volume bodybuilding methods (for example Mentzer's and Yates'); not affiliated, and not a replica. Those methods come from elite, " +
      "in some cases drug-enhanced, competitors. On average fewer sets build less muscle than moderate volume: a choice for time or preference.",
    eligibility: "experienced_opt_in",
    days: [2, 4],
    prescription: {
      main_compound: { sets: 2, reps: [6, 10], rir: 1, rest: [3 * MIN, 4 * MIN] },
      compound: { sets: 1, reps: [6, 10], rir: 1, rest: [3 * MIN, 4 * MIN] },
      isolation: { sets: 1, reps: [8, 12], rir: 1, rest: [2 * MIN, 3 * MIN] },
      isolation_high_rep: { sets: 1, reps: [10, 15], rir: 1, rest: [2 * MIN, 3 * MIN] },
    },
    max_sets_per_exercise: 2,
    weekly_direct_cap: 16,
    claims: ["C-POL-01", "C-EFF-01", "C-EFF-02", "C-PRO-01"],
  },
  strength_emphasis: {
    id: "strength_emphasis",
    version: "strength-v3",
    label: "Strength emphasis",
    status: "default",
    description:
      "Heavier main lifts practiced at least twice a week (3-6 reps, 2-3 reps in reserve, long rest), with balanced accessory work. " +
      "Heavy loads build maximal strength; failure isn't needed for it.",
    eligibility: "everyone",
    days: [2, 4],
    prescription: {
      main_compound: { sets: 4, reps: [3, 6], rir: 2, rest: [3 * MIN, 5 * MIN] },
      compound: { sets: 3, reps: [6, 10], rir: 2, rest: [2 * MIN, 3 * MIN] },
      isolation: { sets: 2, reps: [10, 15], rir: 2, rest: [1 * MIN, 2 * MIN] },
      isolation_high_rep: { sets: 2, reps: [12, 20], rir: 2, rest: [1 * MIN, 2 * MIN] },
    },
    max_sets_per_exercise: 5,
    weekly_direct_cap: 16,
    claims: ["C-PRO-02", "C-FRQ-01", "C-EFF-01", "C-SUB-02", "C-VAR-01"],
  },
};

export const MANUAL_POLICY = {
  id: "manual" as const,
  version: "manual-v1",
  label: "Manual",
  status: "manual" as const,
  description: "Your own program, exactly as you gave it. Lifters Ledger checks it and warns, but never changes it.",
};

export function policyLabel(id: PresetId) {
  const p = id === "manual" ? MANUAL_POLICY : POLICIES[id];
  return { id: p.id, version: p.version, label: p.label, status: p.status, description: p.description };
}
