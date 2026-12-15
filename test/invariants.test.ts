// Property-style invariants over the pure domain functions: random inputs from a seeded PRNG,
// so a failure reproduces from the seed and iteration printed in its message. No dependency.
import { describe, expect, it } from "vitest";
import { CATALOG, EQUIPMENT_PRESETS, exerciseById, expandEquipment, nameTokens, nearNames, normalizeName, resolveExercise, type Equipment, type EquipmentPreset, type Exercise } from "../src/domain/catalog";
import { rankSubstitutes, type SubstitutionReason, type SubstitutionRequest } from "../src/domain/catalog/substitute";
import { EQUIPMENT, IMPLEMENT_KINDS, MUSCLES, type Implement, type Muscle } from "../src/domain/catalog/types";
import { generateProgram, type GenerateInput } from "../src/domain/program/generate";
import { POLICIES } from "../src/domain/program/policies";
import { EXPERIENCE_LEVELS, TRAINING_GOALS } from "../src/domain/profile";

// ---------- seeded randomness ----------

const SEEDS = [1, 7, 42, 2026, 0xc0ffee] as const;
const PER_SEED = 40; // 5 seeds x 40 = 200 iterations per property

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type Rng = ReturnType<typeof mulberry32>;
const int = (r: Rng, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
const pick = <T>(r: Rng, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
const chance = (r: Rng, p: number) => r() < p;
const subset = <T>(r: Rng, xs: readonly T[], p: number): T[] => xs.filter(() => r() < p);
const shuffled = <T>(r: Rng, xs: readonly T[]): T[] => {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

/** Runs `body` for every seed and iteration; `where` goes in each assertion message. */
function forAll(body: (r: Rng, where: string) => void) {
  for (const seed of SEEDS) {
    const r = mulberry32(seed);
    for (let i = 0; i < PER_SEED; i++) body(r, `seed ${seed}, iteration ${i}`);
  }
}

const PRESET_NAMES = Object.keys(EQUIPMENT_PRESETS) as EquipmentPreset[];
/** A preset, a preset plus extras, or an arbitrary set of items: sparse sets included. */
function randomEquipment(r: Rng): { items: (Equipment | EquipmentPreset)[]; set: Set<Equipment> } {
  const items: (Equipment | EquipmentPreset)[] = [];
  if (chance(r, 0.6)) items.push(pick(r, PRESET_NAMES));
  if (chance(r, 0.6)) items.push(...subset(r, EQUIPMENT, pick(r, [0.1, 0.3, 0.6])));
  return { items, set: expandEquipment(items) };
}
const CATALOG_IDS = CATALOG.map((e) => e.id);

// ---------- generateProgram ----------

function randomGenerateInput(r: Rng): { input: GenerateInput; shown: Record<string, unknown> } {
  const equipment = randomEquipment(r);
  const base = {
    goal: chance(r, 0.3) ? null : pick(r, TRAINING_GOALS),
    experience: pick(r, EXPERIENCE_LEVELS),
    days_per_week: int(r, 1, 7),
    session_minutes: chance(r, 0.15) ? null : int(r, 20, 180),
    priorities: chance(r, 0.5) ? [] : subset(r, MUSCLES, 0.15),
    preset: chance(r, 0.2) ? null : pick(r, Object.keys(POLICIES) as (keyof typeof POLICIES)[]),
  };
  const excluded = chance(r, 0.5) ? [] : subset(r, CATALOG_IDS, pick(r, [0.02, 0.1, 0.4]));
  const preferred = chance(r, 0.6) ? [] : subset(r, CATALOG_IDS, 0.05);
  const used = chance(r, 0.6) ? [] : subset(r, CATALOG_IDS, 0.1);
  const kinds = chance(r, 0.6) ? [] : subset(r, IMPLEMENT_KINDS, 0.4);
  const variation = chance(r, 0.6) ? 0 : int(r, 1, 99);
  return {
    input: { ...base, equipment: equipment.set, excludedIds: new Set(excluded), preferredIds: new Set(preferred), usedIds: new Set(used), preferredKinds: new Set(kinds), variation },
    shown: { ...base, equipment: equipment.items, excluded, preferred, used, kinds, variation },
  };
}

/** Every key anywhere inside a value. */
function keysDeep(v: unknown, out: string[] = []): string[] {
  if (Array.isArray(v)) for (const x of v) keysDeep(x, out);
  else if (v && typeof v === "object")
    for (const [k, x] of Object.entries(v)) {
      out.push(k);
      keysDeep(x, out);
    }
  return out;
}

describe("generateProgram invariants", () => {
  it("holds for random presets, days, experience, time, equipment, priorities and exclusions", () => {
    let okCount = 0;
    forAll((r, where) => {
      const { input, shown } = randomGenerateInput(r);
      const at = `${where}: ${JSON.stringify(shown)}`;

      let result: ReturnType<typeof generateProgram>;
      try {
        result = generateProgram(input);
      } catch (e) {
        throw new Error(`generateProgram threw (${String(e)}) at ${at}`);
      }
      if (!result.ok) {
        expect(["NEEDS_CLARIFICATION", "INVALID_INPUT"], `failure code at ${at}`).toContain(result.code);
        return;
      }
      okCount++;
      const { plan, weekly_direct_sets } = result.data;
      const policy = POLICIES[plan.preset_id as keyof typeof POLICIES];
      expect(policy, `a generated plan has a real preset at ${at}`).toBeDefined();
      const beginner = input.experience === "unknown" || input.experience === "beginner";

      for (const t of plan.templates)
        for (const s of t.slots) {
          const e = exerciseById(s.exercise_id);
          expect(e, `${s.exercise_id} exists at ${at}`).toBeDefined();
          expect(e!.equipment.filter((q) => !input.equipment.has(q)), `${s.exercise_id} needs only available equipment at ${at}`).toEqual([]);
          expect(input.excludedIds.has(s.exercise_id), `${s.exercise_id} is excluded yet planned at ${at}`).toBe(false);
          if (plan.preset_id === "low_volume_high_effort") expect(s.sets, `low-volume sets for ${s.exercise_id} at ${at}`).toBeLessThanOrEqual(2);
          if (beginner) {
            if (!input.preferredIds.has(s.exercise_id)) expect(e!.technical_demand, `${s.exercise_id} for a beginner at ${at}`).not.toBe("high");
            expect(s.rir_target, `beginner rir for ${s.exercise_id} at ${at}`).toBeGreaterThanOrEqual(3);
          }
        }

      for (const [muscle, sets] of Object.entries(weekly_direct_sets) as [Muscle, number][])
        expect(sets, `${muscle} over the weekly cap at ${at}`).toBeLessThanOrEqual(policy.weekly_direct_cap);

      const loadKeys = keysDeep(plan).filter((k) => /load|weight|kg|lb|percent|1rm/i.test(k));
      expect(loadKeys, `plan carries load fields at ${at}`).toEqual([]);

      expect(generateProgram(input), `not deterministic at ${at}`).toEqual(result);
    });
    // The properties above only mean something if most inputs produce a plan.
    expect(okCount).toBeGreaterThan(SEEDS.length * PER_SEED * 0.5);
  });
});

// ---------- rankSubstitutes ----------

// Mirrors substitute.ts's private implement families ("loads the body the same way").
const FAMILY: Record<Implement, string> = {
  barbell: "free_weight", ez_bar: "free_weight", trap_bar: "free_weight", safety_squat_bar: "free_weight",
  dumbbell: "free_weight", kettlebell: "free_weight", landmine: "free_weight",
  selectorized_machine: "machine", plate_loaded_machine: "machine", smith_machine: "machine",
  cable: "cable", bodyweight: "bodyweight", band: "bodyweight",
};
const REASONS: readonly SubstitutionReason[] = ["equipment", "preference", "discomfort", "fatigue", "skill", "other"];

describe("rankSubstitutes invariants", () => {
  it("holds for random exercises, goals, reasons, equipment and exclusions", () => {
    let withAlternatives = 0;
    forAll((r, where) => {
      const exercise = pick(r, CATALOG);
      const equipment = chance(r, 0.25) ? null : randomEquipment(r);
      const excluded = chance(r, 0.5) ? [] : subset(r, CATALOG_IDS, pick(r, [0.05, 0.3]));
      const used = chance(r, 0.6) ? [] : subset(r, CATALOG_IDS, 0.1);
      const shown = { exercise: exercise.id, goal: pick(r, TRAINING_GOALS), reason: pick(r, REASONS), equipment: equipment?.items ?? null, excluded, used, limit: int(r, 1, 20) };
      const at = `${where}: ${JSON.stringify(shown)}`;
      const req: SubstitutionRequest = {
        exercise, catalog: CATALOG, goal: shown.goal, reason: shown.reason,
        availableEquipment: equipment?.set ?? null, excludedIds: new Set(excluded),
        usage: new Map(used.map((id) => [id, { sessions: 1, last_date: "2026-11-01" }])), limit: shown.limit,
      };

      const result = rankSubstitutes(req);
      if (result.alternatives.length) withAlternatives++;
      expect(result.alternatives.length, `limit at ${at}`).toBeLessThanOrEqual(shown.limit);

      let previous = Infinity;
      for (const a of result.alternatives) {
        const c = a.exercise;
        expect(c.id, `the original is offered as its own alternative at ${at}`).not.toBe(exercise.id);
        expect(req.excludedIds.has(c.id), `${c.id} is excluded yet offered at ${at}`).toBe(false);
        if (req.availableEquipment) expect(c.equipment.filter((q) => !req.availableEquipment!.has(q)), `${c.id} needs only available equipment at ${at}`).toEqual([]);
        expect(a.score, `${c.id} score at ${at}`).toBeLessThanOrEqual(100);
        expect(a.score, `${c.id} score at ${at}`).toBeGreaterThanOrEqual(50);
        expect(a.score, `${c.id} is out of order at ${at}`).toBeLessThanOrEqual(previous);
        previous = a.score;
        if (shown.reason === "discomfort")
          expect(c.pattern === exercise.pattern && FAMILY[c.implement] === FAMILY[exercise.implement], `${c.id} loads like the lift that hurts at ${at}`).toBe(false);
      }
      if (shown.reason === "discomfort") expect(result.notices[0]?.code, `first notice at ${at}`).toBe("DISCOMFORT_STOP");

      const again = rankSubstitutes({ ...req, catalog: shuffled(r, CATALOG) });
      expect(again.alternatives.map((a) => [a.exercise.id, a.score]), `ranking depends on catalog order at ${at}`).toEqual(result.alternatives.map((a) => [a.exercise.id, a.score]));
    });
    expect(withAlternatives).toBeGreaterThan(SEEDS.length * PER_SEED * 0.4);
  });
});

// ---------- name resolution ----------

const LABELS: { id: string; label: string }[] = CATALOG.flatMap((e: Exercise) => [e.name, ...e.aliases].map((label) => ({ id: e.id, label })));
const SEPARATORS = [" ", "-", "  ", "_", " - ", ".", ", ", "/"] as const;

/** Same words, different surface: random case, every separator run swapped, stray punctuation around it. */
function perturb(r: Rng, label: string): string {
  const cased = [...label].map((ch) => (chance(r, 0.5) ? ch.toUpperCase() : ch.toLowerCase())).join("");
  const body = cased.replace(/[^\p{L}\p{N}]+/gu, () => pick(r, SEPARATORS));
  return `${chance(r, 0.3) ? pick(r, [" ", "(", "- ", "..."]) : ""}${body}${chance(r, 0.3) ? pick(r, [" ", ")", "!", ".", " -"]) : ""}`;
}

const LETTERS = "abcdefghijklmnopqrstuvwxyz";
/** One-character edit: substitute, delete, insert or swap neighbours. */
function typo(r: Rng, label: string): string {
  const i = int(r, 0, label.length - 1);
  switch (int(r, 0, 3)) {
    case 0: return label.slice(0, i) + pick(r, [...LETTERS]) + label.slice(i + 1);
    case 1: return label.slice(0, i) + label.slice(i + 1);
    case 2: return label.slice(0, i) + pick(r, [...LETTERS]) + label.slice(i);
    default: return i + 1 < label.length ? label.slice(0, i) + label[i + 1] + label[i] + label.slice(i + 2) : label.slice(0, i);
  }
}

/**
 * The only exercises with names one keystroke apart, so a slip types the other one exactly. Known
 * and accepted; the resolver and workout_log_sets guard them (test/near-names.test.ts). Anything
 * new here is a catalog near-collision. The catalog computes this set (`nearNames`); it is pinned
 * here so a change is a decision, not a side effect.
 */
const NEIGHBOUR_PAIRS: readonly (readonly [string, string])[] = [
  ["ex_bb_bench", "ex_db_bench"], // "bb bench" / "db bench"
  ["ex_bb_incline_bench", "ex_db_incline_press"], // "incline bb bench" / "incline db bench"
  ["ex_bb_seated_ohp", "ex_db_shoulder_press"], // "seated bb press" / "seated db press"
  ["ex_bb_row", "ex_db_row"], // "bb row" / "db row"
  ["ex_bb_curl", "ex_db_curl"], // "bb curl" / "db curl"
  ["ex_bb_shrug", "ex_db_shrug"], // "bb shrug" / "db shrug": neither is a listed alias, both resolve through shorthand
  ["ex_db_rdl", "ex_rdl"], // "db rdl" / "bb rdl", likewise
  ["ex_bb_back_squat", "ex_hack_squat"], // "Back Squat" / "Hack Squat"
  ["ex_hip_abduction_machine", "ex_hip_adduction_machine"], // "abduction" / "adduction", "abductor" / "adductor"
];
const pairKey = (a: string, b: string) => [a, b].sort().join(" <-> ");

describe("name resolution invariants", () => {
  it("normalizeName is idempotent on its output's token form", () => {
    forAll((r, where) => {
      const { label } = pick(r, LABELS);
      for (const s of [label, perturb(r, label), typo(r, label)]) {
        const tokenForm = nameTokens(s).join(" ");
        expect(nameTokens(tokenForm).join(" "), `tokens of ${JSON.stringify(s)} at ${where}`).toBe(tokenForm);
        expect(normalizeName(tokenForm), `key of ${JSON.stringify(s)} at ${where}`).toBe(normalizeName(s));
        expect(normalizeName(normalizeName(s)), `key of the key of ${JSON.stringify(s)} at ${where}`).toBe(normalizeName(s));
      }
    });
  });

  it("resolves every name and alias to its own exercise, however it's cased and punctuated", () => {
    for (const seed of SEEDS) {
      const r = mulberry32(seed);
      for (const { id, label } of LABELS) {
        const query = perturb(r, label);
        const res = resolveExercise(query);
        const got = res.status === "resolved" ? res.exercise.id : res.status;
        expect(got, `${JSON.stringify(query)} (from ${JSON.stringify(label)}), seed ${seed}`).toBe(id);
      }
    }
  });

  it("never resolves a one-character typo to a different exercise, except onto that exercise's own label", () => {
    const pinned = new Set(NEIGHBOUR_PAIRS.map(([a, b]) => pairKey(a, b)));

    // Sampled: the real resolver on arbitrary typos, whatever path it takes to an answer.
    forAll((r, where) => {
      const { id, label } = pick(r, LABELS);
      const query = typo(r, label);
      const res = resolveExercise(query);
      if (res.status === "resolved" && res.exercise.id !== id)
        expect(pinned.has(pairKey(id, res.exercise.id)), `${JSON.stringify(query)} (typo of ${JSON.stringify(label)}) resolved to ${res.exercise.id}, not ${id}, at ${where}`).toBe(true);
    });

    // Exhaustive: every substitution, deletion, insertion and adjacent swap of every label. Only an
    // edit whose key is some other exercise's label can resolve elsewhere, so only those are resolved.
    const ownerOfKey = new Map(LABELS.map(({ id, label }) => [normalizeName(label), id]));
    const found = new Map<string, string>();
    for (const { id, label } of LABELS) {
      const edits = new Set<string>();
      for (let i = 0; i < label.length; i++) {
        edits.add(label.slice(0, i) + label.slice(i + 1));
        if (i + 1 < label.length) edits.add(label.slice(0, i) + label[i + 1] + label[i] + label.slice(i + 2));
        for (const ch of LETTERS) {
          edits.add(label.slice(0, i) + ch + label.slice(i + 1));
          edits.add(label.slice(0, i) + ch + label.slice(i));
        }
      }
      for (const query of edits) {
        const owner = ownerOfKey.get(normalizeName(query));
        if (owner === undefined || owner === id) continue;
        const res = resolveExercise(query);
        if (res.status === "resolved" && res.exercise.id !== id) found.set(pairKey(id, res.exercise.id), `${JSON.stringify(label)} -> ${JSON.stringify(query)}`);
      }
    }
    const unpinned = [...found].filter(([pair]) => !pinned.has(pair)).map(([pair, example]) => `${pair}: ${example}`);
    expect(unpinned, "a new pair of exercises is one keystroke apart; rename an alias or pin the pair deliberately").toEqual([]);

    // What the catalog computes at load is exactly the pinned set: it misses nothing the exhaustive
    // pass finds, and a pair that stops colliding must be unpinned.
    const computed = new Set(CATALOG.flatMap((e) => [...nearNames(e.id)].map((other) => pairKey(e.id, other))));
    expect([...computed].sort(), "nearNames() and the pinned pairs disagree").toEqual([...pinned].sort());
    expect([...found.keys()].filter((pair) => !computed.has(pair)), "nearNames() misses a pair the exhaustive pass found").toEqual([]);
  });
});
