// Deterministic substitution ranking (spec §10 "Substitution logic"; D-10). Pure: same inputs and
// policy version, same ranking. Hard filters first, then a weighted compatibility score. It never
// carries a load across: every alternative starts from its own history or a calibration.
import { RARE_EQUIPMENT } from "./index";
import { MUSCLE_NAMES, PATTERN_NAMES, setupText } from "./names";
import type { Equipment, Exercise, Implement, Muscle, Pattern } from "./types";
import type { TrainingGoal } from "../profile";

export const SUBSTITUTION_POLICY_VERSION = "substitution-v1";

/**
 * Component weights from spec §10 (product defaults, uncalibrated): primary muscles 30, movement
 * 25, goal specificity 15, equipment fit 15, secondary muscles 10, stability/fatigue fit 5.
 */
const WEIGHTS = { primary: 30, movement: 25, specificity: 15, equipment: 15, secondary: 10, fit: 5 } as const;
/** Hypothesis, not evidence: an exercise with the user's own history needs no calibration. */
const HISTORY_BONUS = 3;
export const BANDS = { direct: 85, strong: 70, partial: 50 } as const;

export type SubstitutionReason = "equipment" | "preference" | "discomfort" | "fatigue" | "skill" | "other";
export type Usage = { sessions: number; last_date: string };

export type SubstitutionRequest = {
  exercise: Exercise;
  catalog: readonly Exercise[];
  goal: TrainingGoal;
  reason: SubstitutionReason;
  /** null = the user hasn't said what they have; nothing is filtered by equipment. */
  availableEquipment: ReadonlySet<Equipment> | null;
  excludedIds: ReadonlySet<string>;
  usage: ReadonlyMap<string, Usage>;
  limit: number;
};

export type Notice = { code: NoticeCode; message: string; evidence: readonly string[] };
export type NoticeCode = "DISCOMFORT_STOP" | "STRENGTH_SPECIFICITY" | "EQUIPMENT_UNKNOWN" | "LOAD_NOT_TRANSFERRED" | "NO_CANDIDATES" | "TIED_SCORES";

export type Alternative = {
  exercise: Exercise;
  score: number;
  band: "direct" | "strong" | "partial";
  reasons: string[];
  tradeoffs: string[];
  history: Usage | null;
  load_guidance: string;
  /** Other listed alternatives with the same score: the order among them is a tie-break, not a ranking. */
  tied_with: string[];
  /** Tied alternatives whose reasons and tradeoffs read exactly the same, setup included: a free choice. */
  equivalent_to: string[];
};

export type SubstitutionResult = { policy_version: string; alternatives: Alternative[]; notices: Notice[] };

// ---------- similarity tables ----------

/** Pattern pairs that substitute partially. Symmetric. Anything unlisted scores 0. */
const RELATED_PATTERNS: readonly [Pattern, Pattern, number][] = [
  ["horizontal_press", "incline_press", 0.7],
  ["incline_press", "vertical_press", 0.4],
  ["horizontal_press", "chest_fly", 0.4],
  ["incline_press", "chest_fly", 0.3],
  ["horizontal_pull", "vertical_pull", 0.5],
  ["vertical_pull", "shoulder_extension", 0.5],
  ["horizontal_pull", "rear_delt_fly", 0.3],
  ["lateral_raise", "upright_row", 0.5],
  ["squat", "lunge", 0.6],
  ["squat", "knee_extension", 0.3],
  ["hinge", "hip_thrust", 0.4],
  ["hinge", "knee_flexion", 0.3],
  ["trunk_flexion", "hip_flexion", 0.5],
  ["trunk_flexion", "trunk_stability", 0.3],
  ["trunk_stability", "carry", 0.4],
];
function patternSimilarity(a: Pattern, b: Pattern): number {
  if (a === b) return 1;
  return RELATED_PATTERNS.find(([x, y]) => (x === a && y === b) || (x === b && y === a))?.[2] ?? 0;
}

type Family = "free_weight" | "machine" | "cable" | "bodyweight";
const FAMILY: Record<Implement, Family> = {
  barbell: "free_weight", ez_bar: "free_weight", trap_bar: "free_weight", safety_squat_bar: "free_weight",
  dumbbell: "free_weight", kettlebell: "free_weight", landmine: "free_weight",
  selectorized_machine: "machine", plate_loaded_machine: "machine", smith_machine: "machine",
  cable: "cable", bodyweight: "bodyweight", band: "bodyweight",
};

const jaccard = <T>(a: readonly T[], b: readonly T[]) => {
  if (a.length === 0 && b.length === 0) return 1;
  const sb = new Set(b);
  const inter = a.filter((x) => sb.has(x)).length;
  return inter / new Set([...a, ...b]).size;
};
const LEVEL = { low: 0, moderate: 1, high: 2 } as const;

// ---------- scoring ----------

type Components = Record<keyof typeof WEIGHTS, number>;

function components(o: Exercise, c: Exercise, req: SubstitutionRequest): Components {
  const covered = o.primary.filter((m) => c.primary.includes(m)).length;
  const precise = c.primary.filter((m) => o.primary.includes(m)).length;
  const primary = 0.7 * (covered / o.primary.length) + 0.3 * (precise / c.primary.length);

  const movement = 0.6 * patternSimilarity(o.pattern, c.pattern) + 0.4 * jaccard(o.joint_actions, c.joint_actions);

  // Strength is specific to the trained lift and implement (EV-HAUGEN-2023); hypertrophy is not
  // implement-specific, so there it is about training the same targets through a full range.
  let specificity: number;
  if (req.goal === "strength") {
    const samePattern = o.pattern === c.pattern;
    if (samePattern && o.competition_lift && o.competition_lift === c.competition_lift) specificity = 1;
    else if (samePattern && c.implement === o.implement && c.laterality === o.laterality) specificity = 0.9;
    else if (samePattern && FAMILY[c.implement] === "free_weight" && FAMILY[o.implement] === "free_weight") specificity = 0.6;
    else if (samePattern) specificity = 0.3;
    else specificity = 0;
  } else {
    specificity = (covered === o.primary.length ? 1 : covered > 0 ? 0.5 : 0) * (c.range_of_motion === "full" ? 1 : 0.6);
  }

  // Implement matters for strength (practice transfers within a modality), not for size (C-SUB-01).
  const equipment = req.goal !== "strength" ? 1 : c.implement === o.implement ? 1 : FAMILY[c.implement] === FAMILY[o.implement] ? 0.6 : 0.3;

  const secondary = jaccard(o.secondary, c.secondary);

  let fit: number;
  if (req.reason === "discomfort" || req.reason === "skill") {
    fit = ({ supported: 1, partially_supported: 0.6, free: 0.2 } as const)[c.stability] * (1 - LEVEL[c.technical_demand] / 4);
  } else if (req.reason === "fatigue") {
    fit = 1 - LEVEL[c.fatigue_cost] / 2;
  } else {
    fit = c.stability === o.stability ? 1 : 0.5;
  }
  return { primary, movement, specificity, equipment, secondary, fit };
}

function scoreOf(k: Components, used: boolean): number {
  const raw = (Object.keys(WEIGHTS) as (keyof typeof WEIGHTS)[]).reduce((sum, key) => sum + WEIGHTS[key] * k[key], 0);
  return Math.min(100, Math.round(raw) + (used ? HISTORY_BONUS : 0));
}

const muscles = (ms: readonly Muscle[]) => ms.map((m) => MUSCLE_NAMES[m]).join(", ");

function explain(o: Exercise, c: Exercise, k: Components, req: SubstitutionRequest, usage: Usage | null) {
  const reasons: string[] = [];
  const tradeoffs: string[] = [];
  const shared = o.primary.filter((m) => c.primary.includes(m));
  if (shared.length) reasons.push(`Trains ${muscles(shared)} as a main target`);
  if (c.pattern === o.pattern) reasons.push(`Same movement (${PATTERN_NAMES[c.pattern]})`);
  else if (patternSimilarity(o.pattern, c.pattern) > 0) reasons.push(`Related movement (${PATTERN_NAMES[c.pattern]})`);
  if (req.availableEquipment) reasons.push("Uses equipment you have");
  if (usage) reasons.push(`You've logged it before (last ${usage.last_date})`);

  const missed = o.primary.filter((m) => !c.primary.includes(m));
  if (missed.length) tradeoffs.push(`Less direct work for ${muscles(missed)}`);
  const extra = c.primary.filter((m) => !o.primary.includes(m));
  if (extra.length) tradeoffs.push(`Also targets ${muscles(extra)}`);
  if (req.goal === "strength" && k.specificity < 0.9) tradeoffs.push(`Builds less strength on ${o.name} itself`);
  if (LEVEL[c.technical_demand] > LEVEL[o.technical_demand]) tradeoffs.push("Takes more technique");
  if (LEVEL[c.fatigue_cost] > LEVEL[o.fatigue_cost]) tradeoffs.push("More tiring per set");
  if (c.stability === "free" && o.stability !== "free") tradeoffs.push("More balance demand");
  if (c.stability === "supported" && o.stability !== "supported") tradeoffs.push("Fixed path: less balance demand");
  if (c.laterality !== "bilateral" && o.laterality === "bilateral") tradeoffs.push("One side at a time: takes longer");
  if (c.range_of_motion !== "full") tradeoffs.push("Partial range of motion");
  return { reasons, tradeoffs };
}

function loadGuidance(o: Exercise, c: Exercise, usage: Usage | null): string {
  if (usage) return `Start from your own recent sets of ${c.name}. Nothing carries over from ${o.name}.`;
  return `No history yet: ramp up with warm-ups and pick a working weight that fits the target reps and effort. ${o.name}'s weights don't carry over.`;
}

/** Spec §10: hard filters, then score, then deterministic tie-break (priority, then ID). */
export function rankSubstitutes(req: SubstitutionRequest): SubstitutionResult {
  const o = req.exercise;
  const notices: Notice[] = [];
  if (req.reason === "discomfort")
    notices.push({
      code: "DISCOMFORT_STOP",
      message:
        `Stop ${o.name} for today. Lifters Ledger can't tell what's causing the discomfort, so it skips lifts that load you the same way, and these alternatives are not a treatment or a guarantee of safety: ` +
        "use one only if it's pain-free. If pain is sharp, getting worse, lasts more than a few days, or comes with numbness, swelling or weakness, get it checked by a doctor or physical therapist.",
      evidence: [],
    });
  if (req.goal === "strength" && o.competition_lift)
    notices.push({
      code: "STRENGTH_SPECIFICITY",
      message: `Strength is specific to the lift you practice. These keep the muscles trained, but swap ${o.name} for a session rather than for good if you can.`,
      evidence: ["EV-HAUGEN-2023", "EV-KASSIANO-2022"],
    });
  if (!req.availableEquipment)
    notices.push({ code: "EQUIPMENT_UNKNOWN", message: "Equipment unknown, so nothing was filtered by what you have; lifts that need equipment few lifters own are left out. Tell Lifters Ledger your equipment to filter.", evidence: [] });
  notices.push({ code: "LOAD_NOT_TRANSFERRED", message: "Loads never carry over between exercises or machines; each alternative starts from its own history or a calibration.", evidence: ["EV-HAUGEN-2023"] });

  const eligible = req.catalog.filter(
    (c) =>
      c.id !== o.id &&
      !req.excludedIds.has(c.id) &&
      c.primary.some((m) => o.primary.includes(m)) &&
      // Equipment unknown: nothing is filtered by what the lifter has, but rare equipment is never assumed (D-39).
      (req.availableEquipment ? c.equipment.every((item) => req.availableEquipment!.has(item)) : !c.equipment.some((item) => RARE_EQUIPMENT.includes(item))) &&
      (req.reason !== "skill" || LEVEL[c.technical_demand] < Math.max(1, LEVEL[o.technical_demand])) &&
      // The equipment is the problem: skip anything that needs all of the same setup.
      (req.reason !== "equipment" || !o.equipment.every((item) => c.equipment.includes(item))) &&
      // It hurts: skip lifts that load the body the same way (same pattern with the same kind of implement).
      (req.reason !== "discomfort" || !(c.pattern === o.pattern && FAMILY[c.implement] === FAMILY[o.implement])),
  );

  const ranked = eligible
    .map((c) => {
      const usage = req.usage.get(c.id) ?? null;
      const k = components(o, c, req);
      const score = scoreOf(k, usage !== null);
      return { c, k, usage, score };
    })
    .filter((x) => x.score >= BANDS.partial)
    .sort((a, b) => b.score - a.score || a.c.priority - b.c.priority || a.c.id.localeCompare(b.c.id));
  const alternatives = ranked
    .slice(0, req.limit)
    .map(({ c, k, usage, score }): Alternative => ({
      exercise: c,
      score,
      band: score >= BANDS.direct ? "direct" : score >= BANDS.strong ? "strong" : "partial",
      ...explain(o, c, k, req, usage),
      history: usage,
      load_guidance: loadGuidance(o, c, usage),
      tied_with: [],
      equivalent_to: [],
    }));

  // Ties (F5). Alternatives on the same score are ordered by catalog priority, then ID, which the
  // lifter can't see. Each is marked with the listed others it ties. Every alternative says its
  // setup: the practical difference between two that read alike. Those still identical are a free
  // choice. A tie the limit cut through is said too, so the cut isn't read as a ranking.
  // "Its own machine" (D-34) is used only when no other listed alternative would read the same.
  const owns = alternatives.filter((a) => setupText(a.exercise.name, a.exercise.equipment) === "its own machine");
  for (const a of alternatives) a.reasons.push(`Setup: ${setupText(a.exercise.name, a.exercise.equipment, owns.length < 2)}`);
  for (const a of alternatives) a.tied_with = alternatives.filter((b) => b !== a && b.score === a.score).map((b) => b.exercise.id);
  const words = (a: Alternative) => JSON.stringify([a.reasons, a.tradeoffs]);
  for (const a of alternatives) a.equivalent_to = alternatives.filter((b) => a.tied_with.includes(b.exercise.id) && words(b) === words(a)).map((b) => b.exercise.id);
  const last = alternatives.at(-1);
  const cut = last ? ranked.slice(alternatives.length).filter((x) => x.score === last.score).length : 0;
  const tieMessages = [
    ...(alternatives.some((a) => a.tied_with.length) ? ["Some alternatives have the same score: their order among themselves means nothing. Choose between them by setup, by what's free, or by what you prefer."] : []),
    ...(cut ? [`${cut} more ${cut === 1 ? "alternative has" : "alternatives have"} the same score as ${last!.exercise.name} but ${cut === 1 ? "wasn't" : "weren't"} listed: ask for more alternatives to see ${cut === 1 ? "it" : "them"}.`] : []),
  ];
  if (tieMessages.length) notices.push({ code: "TIED_SCORES", message: tieMessages.join(" "), evidence: [] });

  if (alternatives.length === 0)
    notices.push({ code: "NO_CANDIDATES", message: "No close alternative fits these constraints. Say what equipment is free, or loosen an exclusion.", evidence: [] });
  return { policy_version: SUBSTITUTION_POLICY_VERSION, alternatives, notices };
}
