// The exercise catalog and name resolution (spec §10; D-08, D-10). Original text, no media.
// IDs are permanent; names and aliases may change between versions (see CATALOG_CHANGES).
// Resolution is deterministic: an exact name or alias resolves, and so does a name that only one
// exercise already in this workout can mean. Anything else returns candidates to choose from:
// no fuzzy auto-resolve (spec §10).
import { ARMS_CORE } from "./entries/arms-core";
import { BACK } from "./entries/back";
import { CHEST_SHOULDERS } from "./entries/chest-shoulders";
import { LEGS } from "./entries/legs";
import type { LoadBasis } from "../sets";
import { EQUIPMENT, type Equipment, type Exercise } from "./types";

export type { Equipment, Exercise } from "./types";
export const CATALOG_VERSION = "catalog-v3";
/** Shown wherever exercise knowledge drives an answer, until a qualified coach has reviewed it (spec §05). */
export const CATALOG_REVIEW = {
  status: "unreviewed",
  note: "Exercise details (muscles, cues, classifications) were drafted with AI assistance and checked by automated tests. A qualified coach has not reviewed them yet.",
} as const;

export const CATALOG: readonly Exercise[] = [...CHEST_SHOULDERS, ...BACK, ...LEGS, ...ARMS_CORE];

const BY_ID = new Map(CATALOG.map((e) => [e.id, e]));
export const exerciseById = (id: string): Exercise | undefined => BY_ID.get(id);

/**
 * What changed for exercises that existed in an earlier catalog. A logged set keeps the catalog
 * version it was resolved under, so history stays interpretable after a correction here.
 */
export const CATALOG_CHANGES: readonly { version: string; exercise_id: string; change: string }[] = [
  { version: "catalog-v2", exercise_id: "ex_chest_supported_row", change: "Renamed 'Chest-Supported Machine Row'; 'chest supported row' alone is now ambiguous with the T-bar and dumbbell versions. 't bar row' and 'machine row' no longer resolve here. Under catalog-v1, an unsupported T-bar row may have been logged as this exercise." },
  { version: "catalog-v2", exercise_id: "ex_hanging_leg_raise", change: "Now means the straight-leg raise only. Under catalog-v1, 'hanging knee raise' and 'leg raise' resolved here." },
  { version: "catalog-v2", exercise_id: "ex_hip_thrust", change: "'glute bridge barbell' no longer resolves here; the floor glute bridge is ex_bb_glute_bridge." },
  { version: "catalog-v2", exercise_id: "ex_bulgarian_split_squat", change: "'split squat' no longer resolves here; the static split squat is ex_split_squat." },
  { version: "catalog-v2", exercise_id: "ex_standing_calf_raise", change: "'calf raise' no longer resolves here: it could mean the seated (soleus) version." },
  { version: "catalog-v2", exercise_id: "ex_bb_back_squat", change: "'squat' alone is now ambiguous (Smith, safety bar, goblet and others exist)." },
  { version: "catalog-v2", exercise_id: "ex_leg_press", change: "Renamed '45-Degree Leg Press'; 'leg press' alone is now ambiguous with the seated leg press." },
  { version: "catalog-v2", exercise_id: "ex_assisted_pull_up", change: "Renamed 'Machine-Assisted Pull-Up'; 'assisted pull up' alone is now ambiguous with the band-assisted version." },
  { version: "catalog-v2", exercise_id: "ex_db_lateral_raise", change: "'lateral raise', 'side raise' and 'lat raise' alone are now ambiguous (cable and machine versions)." },
  { version: "catalog-v2", exercise_id: "ex_db_rear_delt_fly", change: "Renamed 'Bent-Over Dumbbell Rear Delt Fly'. 'rear delt fly' alone is now ambiguous (machine, cable and chest-supported versions)." },
  { version: "catalog-v2", exercise_id: "ex_cable_row", change: "'cable row' and 'seated row' alone are now ambiguous (single-arm and machine rows)." },
  { version: "catalog-v2", exercise_id: "ex_lat_pulldown", change: "'pulldown' alone is now ambiguous (close-grip, reverse-grip, single-arm and machine pulldowns)." },
  { version: "catalog-v2", exercise_id: "ex_db_shoulder_press", change: "'db shoulder press' and 'dumbbell shoulder press' alone are now ambiguous with the standing dumbbell press." },
  { version: "catalog-v2", exercise_id: "ex_bb_ohp", change: "'standing press' alone is now ambiguous (standing dumbbell and landmine presses)." },
  { version: "catalog-v2", exercise_id: "ex_pec_deck", change: "'pec fly' alone is now ambiguous with dumbbell and cable flies." },
  { version: "catalog-v2", exercise_id: "ex_db_curl", change: "'bicep curl' alone is now ambiguous." },
  { version: "catalog-v2", exercise_id: "ex_bb_incline_bench", change: "'incline bench' alone is now ambiguous (Smith and dumbbell inclines)." },
  { version: "catalog-v2", exercise_id: "ex_overhead_triceps_ext", change: "'overhead tricep extension' alone is now ambiguous with the dumbbell version." },
  { version: "catalog-v2", exercise_id: "ex_skull_crusher", change: "'lying triceps extension' alone is now ambiguous with the dumbbell version." },
  { version: "catalog-v2", exercise_id: "ex_db_walking_lunge", change: "'lunges' and 'db lunge' alone are now ambiguous with the reverse lunge." },
  { version: "catalog-v2", exercise_id: "ex_bb_row", change: "'bent over row' alone is now ambiguous; the Pendlay row is ex_pendlay_row." },
  { version: "catalog-v3", exercise_id: "ex_belt_squat", change: "Renamed 'Machine Belt Squat'; 'belt squat' alone is now ambiguous with the cable belt squat, ex_cable_belt_squat. Under catalog-v2, 'belt squat' resolved here." },
];

/**
 * Equipment no preset assumes, because few gyms have it or it is the lifter's own (a belt): a
 * lifter gets an exercise that needs it only after saying they have it (D-39, D-44).
 */
export const RARE_EQUIPMENT: readonly Equipment[] = ["nordic_bench", "dip_belt"];

/** Shorthand a user can give instead of listing every item. */
export const EQUIPMENT_PRESETS = {
  full_commercial_gym: EQUIPMENT.filter((q) => !RARE_EQUIPMENT.includes(q)),
  home_barbell_gym: ["barbell", "dumbbells", "flat_bench", "adjustable_bench", "squat_rack", "pull_up_bar", "bands"],
  dumbbells_and_bench: ["dumbbells", "flat_bench", "adjustable_bench"],
  bodyweight_only: [],
} as const satisfies Record<string, readonly Equipment[]>;
export type EquipmentPreset = keyof typeof EQUIPMENT_PRESETS;

/** Having one item means having another: an adjustable bench also lies flat (D-41). */
const ALSO_SERVES_AS: Partial<Record<Equipment, readonly Equipment[]>> = { adjustable_bench: ["flat_bench"] };

export function expandEquipment(items: readonly (Equipment | EquipmentPreset)[]): Set<Equipment> {
  const have = new Set(items.flatMap((i): readonly Equipment[] => (i in EQUIPMENT_PRESETS ? EQUIPMENT_PRESETS[i as EquipmentPreset] : [i as Equipment])));
  for (const q of [...have]) for (const also of ALSO_SERVES_AS[q] ?? []) have.add(also);
  return have;
}

// ---------- normalization ----------

/** Whole-token rewrites: gym shorthand and common misspellings. Applied before plural folding. */
const TOKEN_REWRITES: Record<string, string> = {
  bb: "barbell", barbel: "barbell",
  db: "dumbbell", dumbell: "dumbbell", dumbel: "dumbbell", dumbells: "dumbbell",
  kb: "kettlebell",
  sm: "smith",
  inc: "incline",
  ext: "extension",
  cs: "chest supported",
  sa: "single arm",
  sl: "single leg",
  bw: "bodyweight",
  flye: "fly", flyes: "fly", flies: "fly", flys: "fly",
  calves: "calf",
  hammie: "hamstring", hammies: "hamstring",
  tri: "tricep",
  bi: "bicep",
  degree: "", degrees: "", deg: "",
};

function foldPlural(t: string): string {
  if (t.length <= 3) return t;
  if (/(ch|sh|ss|x)es$/.test(t)) return t.slice(0, -2);
  if (t.endsWith("ies")) return t.slice(0, -3) + "y";
  if (t.endsWith("s") && !t.endsWith("ss")) return t.slice(0, -1);
  return t;
}

/** Normalized tokens: NFKC, lowercase, punctuation to spaces, shorthand expanded, plurals folded. */
export function nameTokens(s: string): string[] {
  const text = s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\b(?:1|one|single) (arm|leg)\b/g, "single $1")
    .trim();
  return text
    .split(/\s+/)
    .flatMap((t) => (TOKEN_REWRITES[t] ?? t).split(" "))
    .filter(Boolean)
    .map(foldPlural);
}

/** The exact-match key: tokens joined without spaces, so "pull up", "pull-up" and "pullups" agree. */
export function normalizeName(s: string): string {
  return foldPlural(nameTokens(s).join(""));
}

const EXACT = new Map<string, string[]>();
for (const e of CATALOG) {
  for (const label of [e.name, ...e.aliases]) {
    const key = normalizeName(label);
    EXACT.set(key, [...new Set([...(EXACT.get(key) ?? []), e.id])]);
  }
}
/** Exact keys that point at more than one exercise. Must stay empty (tested): such a label is not an alias. */
export const ALIAS_COLLISIONS = [...EXACT].filter(([, ids]) => ids.length > 1);

// ---------- near names ----------

/** A label as typed: lowercase, punctuation to single spaces. Shorthand is not expanded, so "bb" and "db" stay one key apart. */
const surface = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** At most one keystroke apart: a substitution, an insertion, a deletion or two neighbours swapped. */
function withinOneEdit(a: string, b: string): boolean {
  if (a.length < b.length) [a, b] = [b, a];
  if (a.length - b.length > 1) return false;
  let i = 0;
  while (i < b.length && a[i] === b[i]) i++;
  if (a.length > b.length) return a.slice(i + 1) === b.slice(i);
  if (i === b.length) return true;
  return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

/**
 * Abbreviations of each word or phrase: barbell is also "bb". Misspellings ("barbel") are left out:
 * they sit beside their own word, not beside another exercise's.
 */
const SHORTHAND = new Map<string, string[]>();
for (const [short, full] of Object.entries(TOKEN_REWRITES)) if (full && short.length <= 3) SHORTHAND.set(full, [...(SHORTHAND.get(full) ?? []), short]);
const SHORTHAND_PHRASES = [...SHORTHAND.keys()].filter((full) => full.includes(" "));

/** Every way a label can be typed through shorthand: "Barbell Row" is also "bb row". All of them resolve to the same exercise. */
function typedForms(label: string): string[] {
  let forms = [surface(label)];
  for (const phrase of SHORTHAND_PHRASES)
    if (forms[0].includes(phrase)) forms = forms.flatMap((form) => [form, ...SHORTHAND.get(phrase)!.map((short) => form.replace(phrase, short))]);
  return forms.flatMap((form) =>
    form.split(" ").reduce<string[]>((heads, word) => [word, ...(SHORTHAND.get(word) ?? [])].flatMap((w) => heads.map((head) => (head ? `${head} ${w}` : w))), [""]),
  );
}

const TYPED = new Map<string, string[]>(CATALOG.map((e) => [e.id, [...new Set([e.name, ...e.aliases].flatMap(typedForms))]]));
const NEAR = new Map<string, Set<string>>();
{
  // One keystroke changes the length by at most one, so only compare forms of adjacent lengths.
  const byLength: { id: string; form: string }[][] = [];
  for (const [id, forms] of TYPED) for (const form of forms) (byLength[form.length] ??= []).push({ id, form });
  byLength.forEach((same, length) => {
    const longer = byLength[length + 1] ?? [];
    same.forEach((a, i) => {
      for (const b of [...same.slice(i + 1), ...longer]) {
        if (a.id === b.id || !withinOneEdit(a.form, b.form)) continue;
        NEAR.set(a.id, (NEAR.get(a.id) ?? new Set()).add(b.id));
        NEAR.set(b.id, (NEAR.get(b.id) ?? new Set()).add(a.id));
      }
    });
  });
}
const NO_NEIGHBOURS: ReadonlySet<string> = new Set();

/**
 * Exercises with a name or alias one keystroke from one of this exercise's ("bb bench" and
 * "db bench"). Both resolve exactly, so a slip of the finger records the wrong lift. Computed
 * from the catalog, never listed by hand.
 */
export const nearNames = (id: string): ReadonlySet<string> => NEAR.get(id) ?? NO_NEIGHBOURS;

/** The near-name neighbour this set's load basis points at instead: "Barbell Bench Press" logged per hand is probably the dumbbell one. */
export function nearNameForBasis(exercise: Exercise, basis: LoadBasis): Exercise | null {
  // "unknown" says nothing about the equipment.
  if (basis === "unknown" || exercise.load_bases.includes(basis)) return null;
  const fits = [...nearNames(exercise.id)].map((id) => BY_ID.get(id)!).filter((e) => e.load_bases.includes(basis));
  return fits.sort((a, b) => a.id.localeCompare(b.id))[0] ?? null;
}

// ---------- resolution ----------

const trigrams = (s: string) => {
  const p = `  ${s} `;
  const out = new Set<string>();
  for (let i = 0; i < p.length - 2; i++) out.add(p.slice(i, i + 3));
  return out;
};
const dice = (a: Set<string>, b: Set<string>) => {
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return a.size + b.size === 0 ? 0 : (2 * n) / (a.size + b.size);
};

type Label = { tokens: Set<string>; grams: Set<string> };
const LABELS = new Map<string, Label[]>(
  CATALOG.map((e) => [e.id, [e.name, ...e.aliases].map((l) => ({ tokens: new Set(nameTokens(l)), grams: trigrams(normalizeName(l)) }))]),
);

/**
 * How well a query matches an exercise's best label, 0–1: token overlap (60%) plus character
 * trigram similarity (40%) so typos and run-together words still find candidates. A ranking aid,
 * never a reason to auto-resolve.
 */
function matchScore(qTokens: string[], qGrams: Set<string>, id: string): { score: number; containsQuery: boolean } {
  let best = 0;
  let containsQuery = false;
  for (const l of LABELS.get(id)!) {
    const shared = qTokens.filter((t) => l.tokens.has(t)).length;
    const tokenScore = shared / Math.max(qTokens.length, l.tokens.size);
    best = Math.max(best, 0.6 * tokenScore + 0.4 * dice(qGrams, l.grams));
    if (qTokens.length > 0 && shared === qTokens.length) containsQuery = true;
  }
  return { score: best, containsQuery };
}

const CANDIDATE_FLOOR = 0.3;

export type Resolution =
  | { status: "resolved"; exercise: Exercise; resolved_by: "name" | "session" }
  /** `reason: "near_name"`: the name is exact, but one keystroke from an exercise already in the workout. Ask which one. */
  | { status: "ambiguous" | "not_found"; candidates: Exercise[]; reason?: "near_name" };

export type ResolveContext = {
  limit?: number;
  /** Exercises already in the workout being logged: a name only one of them fits resolves to it. */
  sessionExerciseIds?: ReadonlySet<string>;
  /** Exercises this user has logged before: listed first among candidates. */
  usedExerciseIds?: ReadonlySet<string>;
};

export function resolveExercise(query: string, ctx: ResolveContext = {}): Resolution {
  const exact = EXACT.get(normalizeName(query));
  if (exact?.length === 1) {
    const exercise = BY_ID.get(exact[0])!;
    // What was typed is one keystroke from an exercise already in this workout, and the exercise it
    // names is not in it: more likely a slip than a new lift. Anything else resolves as before.
    const session = ctx.sessionExerciseIds;
    if (session && !session.has(exercise.id)) {
      const typed = surface(query);
      const slip = [...nearNames(exercise.id)].sort().find((id) => session.has(id) && TYPED.get(id)!.some((form) => withinOneEdit(typed, form)));
      if (slip) return { status: "ambiguous", candidates: [BY_ID.get(slip)!, exercise], reason: "near_name" };
    }
    return { status: "resolved", exercise, resolved_by: "name" };
  }

  const qTokens = nameTokens(query);
  const qGrams = trigrams(normalizeName(query));
  const scored = CATALOG.map((e) => ({ e, ...matchScore(qTokens, qGrams, e.id) })).filter((s) => s.score >= CANDIDATE_FLOOR || s.containsQuery);

  const inSession = scored.filter((s) => s.containsQuery && ctx.sessionExerciseIds?.has(s.e.id));
  if (inSession.length === 1) return { status: "resolved", exercise: inSession[0].e, resolved_by: "session" };

  const used = (id: string) => (ctx.usedExerciseIds?.has(id) ? 0 : 1);
  const candidates = scored
    .sort((a, b) => used(a.e.id) - used(b.e.id) || b.score - a.score || a.e.priority - b.e.priority || a.e.id.localeCompare(b.e.id))
    .slice(0, ctx.limit ?? 5)
    .map((s) => s.e);
  return { status: candidates.length ? "ambiguous" : "not_found", candidates };
}

/** The compact form used in candidate lists; exercise_get returns the full record. */
export function exerciseSummary(e: Exercise) {
  return { id: e.id, name: e.name, implement: e.implement, pattern: e.pattern, primary: e.primary, default_load_basis: e.load_bases[0] };
}
