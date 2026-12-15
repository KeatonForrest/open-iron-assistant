import { describe, expect, it } from "vitest";
import { CATALOG, EQUIPMENT_PRESETS, exerciseById, expandEquipment, type EquipmentPreset } from "../src/domain/catalog";
import { IMPLEMENT_KIND, type ImplementKind } from "../src/domain/catalog/types";
import { CLAIMS } from "../src/domain/evidence";
import { customPlan, generateProgram, type GenerateInput } from "../src/domain/program/generate";
import { POLICIES } from "../src/domain/program/policies";

const gym = expandEquipment(["full_commercial_gym"]);
const input = (over: Partial<GenerateInput> = {}): GenerateInput => ({
  goal: null, experience: "intermediate", days_per_week: 4, session_minutes: 75, equipment: gym, priorities: [], preset: null,
  excludedIds: new Set(), preferredIds: new Set(), usedIds: new Set(), preferredKinds: new Set(), variation: 0, ...over,
});
const gen = (over: Partial<GenerateInput> = {}) => {
  const r = generateProgram(input(over));
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  return r.data;
};
const slots = (r: ReturnType<typeof gen>) => r.plan.templates.flatMap((t) => t.slots);
const ex = (id: string) => exerciseById(id)!;

describe("what a plan says about slots nothing fits (D-41)", () => {
  // The founder's own list on their first production session: no bench, no rack, no machines.
  const LIFTER = ["barbell", "cable_station", "pull_up_bar", "dumbbells"] as const;
  const leftOut = (r: ReturnType<typeof gen>) => r.warnings.filter((w) => w.startsWith("Left out, because nothing fits"));

  it("says every such slot in one line: what it is, which workouts, and one way to add it", () => {
    const r = gen({ equipment: expandEquipment([...LIFTER]), session_minutes: 120 });
    expect(r.warnings).toEqual([
      "Left out, because nothing fits your equipment and exclusions: " +
        "leg curl for hamstrings in Lower A and Lower B (one way to add it: lying leg curl machine); " +
        "leg extension for quads in Lower A (one way to add it: leg extension machine); " +
        "calf raise for calves (gastrocnemius) in Lower A (one way to add it: plyo box or step); " +
        "incline press for chest in Upper B (one way to add it: adjustable bench); " +
        "calf raise for calves (soleus) in Lower B (one way to add it: plyo box or step).",
    ]);
    expect(leftOut(gen())).toEqual([]);
  });

  it("the way it names is real: adding that equipment fills the slot", () => {
    const r = gen({ equipment: expandEquipment([...LIFTER, "adjustable_bench"]), session_minutes: 120 });
    expect(leftOut(r)[0]).not.toMatch(/incline press/);
    expect(r.plan.templates[2].slots.map((s) => ex(s.exercise_id).pattern)).toContain("incline_press");
  });

  it("never suggests equipment for a lift the lifter excluded", () => {
    const home = expandEquipment(["home_barbell_gym"]);
    expect(leftOut(gen({ equipment: home }))[0]).toMatch(/leg curl for hamstrings in Lower A and Lower B \(one way to add it: lying leg curl machine\)/);
    expect(leftOut(gen({ equipment: home, excludedIds: new Set(["ex_lying_leg_curl"]) }))[0]).toMatch(/leg curl for hamstrings in Lower A and Lower B \(one way to add it: seated leg curl machine\)/);
  });

  it("suggests something a lifter can add at home before a machine that does the same job", () => {
    // A pull-up bar fills the slot as well as a lat pulldown machine does, and the catalog ranks the machine first.
    const line = leftOut(gen({ equipment: expandEquipment(["dumbbells_and_bench"]) }))[0];
    expect(line).toMatch(/vertical pull for lats in Upper A and Upper B \(one way to add it: pull-up bar\)/);
    // Where only a machine would do, it still names the machine.
    expect(line).toMatch(/leg extension for quads in Lower A \(one way to add it: leg extension machine\)/);
  });

  it("names a workout once however many of its slots are left out, and drops the suggestions when the list is long", () => {
    const r = gen({ equipment: expandEquipment(["bodyweight_only"]), preset: "low_volume_high_effort", session_minutes: 120 });
    const [line, ...more] = leftOut(r);
    expect(more).toEqual([]);
    expect(line).toMatch(/triceps extension for triceps in Shoulders and Triceps;/);
    expect(line).not.toMatch(/Shoulders and Triceps and Shoulders and Triceps/);
    expect(line.split("; ").length).toBeGreaterThan(6);
    expect(line).not.toMatch(/one way to add it/);
    // Six kinds of slot or fewer: each still gets its suggestion.
    const short = leftOut(gen({ equipment: expandEquipment([...LIFTER]), session_minutes: 120 }))[0];
    expect(short.split("; ").every((part) => /one way to add it/.test(part))).toBe(true);
  });

  it("an adjustable bench also lies flat: it opens the flat-bench lifts", () => {
    const r = gen({ equipment: expandEquipment(["barbell", "squat_rack", "adjustable_bench", "dumbbells"]) });
    expect(ex("ex_bb_bench").equipment).toContain("flat_bench");
    expect(r.plan.templates[0].slots[0].exercise_id).toBe("ex_bb_bench");
  });
});

describe("variety in a generated program (D-40)", () => {
  const kindOf = (id: string) => IMPLEMENT_KIND[ex(id).implement];
  const ids = (r: ReturnType<typeof gen>) => slots(r).map((s) => s.exercise_id);
  const mains = (r: ReturnType<typeof gen>) => slots(r).filter((s) => s.role === "main").map((s) => s.exercise_id);
  const kinds = (over: ImplementKind[]) => new Set(over);

  it("spreads the kinds of loaded equipment across the week instead of leading every day with a barbell", () => {
    const r = gen();
    const main = mains(r).map(kindOf);
    expect(new Set(main).size).toBeGreaterThanOrEqual(3);
    expect(main.filter((k) => k === "barbell").length).toBeLessThanOrEqual(main.length / 2);
    // Upper A opens with the barbell bench, so its row, an equal choice among several, is not another barbell lift.
    const [press, row] = r.plan.templates[0].slots.map((s) => s.exercise_id);
    expect([press, kindOf(row)]).toEqual(["ex_bb_bench", "cable"]);
  });

  it("keeps a bodyweight lift behind a loaded lift that ranks the same", () => {
    // Crunch and Cable Crunch rank alike; a full gym gets the one that can be loaded.
    expect(ids(gen())).toContain("ex_cable_crunch");
    expect(ids(gen())).not.toContain("ex_crunch");
    expect(ids(gen({ equipment: expandEquipment(["bodyweight_only"]), days_per_week: 3 }))).toContain("ex_crunch");
  });

  it("takes the kinds of equipment a lifter prefers wherever one fits, and says so", () => {
    const r = gen({ preferredKinds: kinds(["machine", "dumbbell"]) });
    expect(ids(r).map(kindOf).filter((k) => k !== "dumbbell" && k !== "machine")).toEqual([]);
    expect(r.assumptions).toContain("Preferring dumbbells and machines: one is chosen wherever it fits the slot.");
    expect(gen().assumptions.join(" ")).not.toMatch(/Preferring/);
  });

  it("a preference never empties a slot, and never overrides a lift the lifter asked for by name", () => {
    // No squat is a cable lift: the slot is still filled.
    const cables = gen({ preferredKinds: kinds(["cable"]) });
    expect(cables.plan.templates.map((t) => t.slots.length)).toEqual(gen().plan.templates.map((t) => t.slots.length));
    expect(ex(cables.plan.templates[1].slots[0].exercise_id).pattern).toBe("squat");
    expect(ids(gen({ preferredKinds: kinds(["dumbbell"]), preferredIds: new Set(["ex_bb_bench"]) }))).toContain("ex_bb_bench");
  });

  it("the strength preset keeps its barbell main lifts whatever kinds are preferred, and says that too", () => {
    const r = gen({ preset: "strength_emphasis", preferredKinds: kinds(["machine"]) });
    expect(mains(r).map((id) => ex(id).implement).filter((i) => i !== "barbell")).toEqual([]);
    expect(slots(r).filter((s) => s.role === "accessory").some((s) => kindOf(s.exercise_id) === "machine")).toBe(true);
    expect(r.assumptions).toContain("Preferring machines: one is chosen wherever it fits the slot. The main lifts stay this preset's barbell lifts.");
  });

  it("another variation is another plan from the same answers: the same layout and targets, other lifts", () => {
    const standard = gen();
    const plans = [standard, ...[1, 2, 3].map((variation) => gen({ variation }))];
    for (const [n, r] of plans.entries()) {
      expect(r.plan.templates.map((t) => t.name), `variation ${n}`).toEqual(["Upper A", "Lower A", "Upper B", "Lower B"]);
      expect(r.plan).toMatchObject({ preset_id: "balanced_hypertrophy", policy_version: "balanced-v3" });
      for (const m of ["chest", "lats", "upper_back", "side_delts", "quads", "hamstrings", "biceps", "triceps"] as const) expect(r.weekly_direct_sets[m] ?? 0, `variation ${n} ${m}`).toBeGreaterThanOrEqual(2);
      if (n > 0) {
        expect(ids(r).filter((id) => !ids(standard).includes(id)).length, `variation ${n} differs`).toBeGreaterThanOrEqual(4);
        expect(r.assumptions.join(" ")).toMatch(new RegExp(`^.*Variation ${n} of this plan`));
      }
    }
    expect(new Set(plans.map((r) => JSON.stringify(r.plan.templates))).size).toBe(4);
    expect(standard.assumptions.join(" ")).not.toMatch(/Variation/);
    // The same number is the same plan.
    expect(gen({ variation: 2 })).toEqual(plans[2]);
  });

  it("a variation leads with a lift's standard or common version, never an unusual one", () => {
    for (const days of [2, 3, 4, 5, 6])
      for (let variation = 0; variation <= 12; variation++)
        for (const id of mains(gen({ days_per_week: days, variation }))) expect(ex(id).priority, `${days}d v${variation} ${id}`).toBeLessThanOrEqual(variation === 0 ? 1 : 2);
  });

  it("a variation never loses a slot or repeats a lift in a workout, whatever the equipment", () => {
    // Found in review: a variation gave a slot's only lift (Hammer Curl, the one brachialis curl) to
    // an earlier slot, and the later slot vanished without a word.
    const lifter = ["barbell", "cable_station", "pull_up_bar", "dumbbells"] as const;
    for (const equipment of [expandEquipment(["dumbbells_and_bench"]), expandEquipment(["home_barbell_gym"]), expandEquipment([...lifter]), gym])
      for (const preset of ["low_volume_high_effort", "balanced_hypertrophy"] as const) {
        const standard = gen({ equipment, preset, session_minutes: 120 });
        for (let variation = 1; variation <= 20; variation++) {
          const r = gen({ equipment, preset, session_minutes: 120, variation });
          expect(r.plan.templates.map((t) => t.slots.length), `${preset} v${variation}`).toEqual(standard.plan.templates.map((t) => t.slots.length));
          for (const t of r.plan.templates) expect(new Set(t.slots.map((s) => s.exercise_id)).size, `${preset} v${variation} ${t.name}`).toBe(t.slots.length);
        }
      }
  });

  it("says so when a slot is left out because its only lift is already in the workout", () => {
    // Low-volume's shoulder day has two triceps slots. With one triceps extension allowed, the second has nothing left.
    const others = CATALOG.filter((e) => e.pattern === "elbow_extension" && e.primary.includes("triceps") && e.id !== "ex_triceps_pushdown").map((e) => e.id);
    const r = gen({ preset: "low_volume_high_effort", session_minutes: 120, excludedIds: new Set(others) });
    const day = r.plan.templates[0];
    expect(day.slots.filter((s) => s.exercise_id === "ex_triceps_pushdown")).toHaveLength(1);
    expect(r.warnings).toContain(`${day.name}: Every triceps extension exercise for triceps you could do is already in this workout. Slot left out.`);
  });

  it("a preferred kind never leads a workout with an unusual lift", () => {
    // Found in review: "cables" made the Single-Arm Cable Row the main back lift.
    expect(mains(gen({ days_per_week: 3, experience: "unknown", preferredKinds: kinds(["cable"]) }))).not.toContain("ex_single_arm_cable_row");
    for (const preset of ["full_commercial_gym", "home_barbell_gym", "dumbbells_and_bench"] as const)
      for (const days of [2, 3, 4, 5, 6])
        for (const policy of [null, ...(Object.keys(POLICIES) as (keyof typeof POLICIES)[])])
          for (const kind of [["barbell"], ["dumbbell"], ["machine"], ["cable"], ["bodyweight"], ["dumbbell", "machine", "cable"]] as ImplementKind[][])
            for (const variation of [0, 1, 2]) {
              const r = generateProgram(input({ equipment: expandEquipment([preset]), days_per_week: days, preset: policy, preferredKinds: kinds(kind), variation }));
              if (r.ok) for (const s of r.data.plan.templates.flatMap((t) => t.slots)) if (s.role === "main") expect(ex(s.exercise_id).priority, `${preset} ${days}d ${policy} ${kind} v${variation} ${s.exercise_id}`).toBeLessThanOrEqual(2);
            }
  });

  it("a variation still honours equipment, exclusions and a beginner's start", () => {
    const have = expandEquipment(["home_barbell_gym"]);
    for (let variation = 1; variation <= 12; variation++) {
      const r = gen({ variation, equipment: have, experience: "beginner", excludedIds: new Set(["ex_bb_back_squat"]) });
      for (const id of ids(r)) {
        expect(ex(id).equipment.filter((q) => !have.has(q)), `v${variation} ${id}`).toEqual([]);
        expect(ex(id).technical_demand, `v${variation} ${id}`).not.toBe("high");
      }
      expect(ids(r)).not.toContain("ex_bb_back_squat");
    }
  });
});

describe("program generation (spec §06)", () => {
  it("builds a 4-day upper/lower with every target trained and no weights", () => {
    const r = gen();
    expect(r.plan.templates.map((t) => t.name)).toEqual(["Upper A", "Lower A", "Upper B", "Lower B"]);
    expect(r.plan).toMatchObject({ preset_id: "balanced_hypertrophy", policy_version: "balanced-v3", days_per_week: 4 });
    for (const m of ["chest", "lats", "upper_back", "side_delts", "quads", "hamstrings", "biceps", "triceps"] as const) expect(r.weekly_direct_sets[m] ?? 0, m).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(r.plan)).not.toMatch(/"load"|"weight"|"value"/);
    expect(r.assumptions.join(" ")).toMatch(/No weights are prescribed/);
  });

  it("never exceeds the weekly direct-set cap, at any day count", () => {
    for (const days of [2, 3, 4, 5, 6]) {
      const r = gen({ days_per_week: days, priorities: ["chest", "lats"] });
      for (const [m, n] of Object.entries(r.weekly_direct_sets)) expect(n, `${days}d ${m}`).toBeLessThanOrEqual(16);
    }
  });

  it("varies exercises across the week rather than repeating them (C-VAR-01)", () => {
    const ids = slots(gen()).map((s) => s.exercise_id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("uses only equipment the lifter has, honours exclusions and preferences", () => {
    const have = expandEquipment(["dumbbells_and_bench", "pull_up_bar"]);
    const r = gen({ equipment: have, excludedIds: new Set(["ex_goblet_squat"]), preferredIds: new Set(["ex_db_incline_press"]) });
    for (const s of slots(r)) for (const q of ex(s.exercise_id).equipment) expect(have.has(q), `${s.exercise_id} needs ${q}`).toBe(true);
    expect(slots(r).map((s) => s.exercise_id)).not.toContain("ex_goblet_squat");
    expect(slots(r).map((s) => s.exercise_id)).toContain("ex_db_incline_press");
    expect(r.warnings.some((w) => /^Left out, because nothing fits your equipment and exclusions: /.test(w))).toBe(true);
  });

  it("never programs a Nordic curl for a lifter who hasn't said they can anchor their ankles (D-39)", () => {
    for (const preset of Object.keys(EQUIPMENT_PRESETS) as EquipmentPreset[])
      for (const days of [2, 3, 4, 5, 6])
        for (const policy of [null, ...(Object.keys(POLICIES) as (keyof typeof POLICIES)[])])
          for (const experience of ["beginner", "intermediate"] as const) {
            const r = generateProgram(input({ equipment: expandEquipment([preset]), days_per_week: days, preset: policy, experience }));
            if (r.ok) expect(r.data.plan.templates.flatMap((t) => t.slots).map((s) => s.exercise_id), `${preset} ${days}d ${policy}`).not.toContain("ex_nordic_curl");
          }
    // A barbell home gym has no leg curl: the slot is left out and said so, not filled with a lift the lifter can't set up.
    const home = gen({ equipment: expandEquipment(["home_barbell_gym"]) });
    expect(home.warnings.some((w) => /^Left out, .*leg curl for hamstrings in Lower A and Lower B/.test(w))).toBe(true);
    // Saying so is what brings it in.
    const anchored = gen({ equipment: expandEquipment(["home_barbell_gym", "nordic_bench"]) });
    expect(slots(anchored).map((s) => s.exercise_id)).toContain("ex_nordic_curl");
  });

  it("gives a cable belt squat only to a lifter who says they have a belt for it (D-44)", () => {
    const has = (equipment: Parameters<typeof expandEquipment>[0]) => slots(gen({ equipment: expandEquipment(equipment) })).some((s) => s.exercise_id === "ex_cable_belt_squat");
    for (const preset of Object.keys(EQUIPMENT_PRESETS) as EquipmentPreset[]) expect(has([preset]), preset).toBe(false);
    expect(has(["cable_station"])).toBe(false);
    expect(has(["cable_station", "dip_belt"])).toBe(true);
  });

  it("starts unknown experience conservatively and avoids high-skill lifts", () => {
    const r = gen({ experience: "unknown" });
    for (const s of slots(r)) {
      expect(s.rir_target).toBeGreaterThanOrEqual(3);
      expect(ex(s.exercise_id).technical_demand).not.toBe("high");
    }
    expect(r.assumptions.join(" ")).toMatch(/conservative/);
  });

  it("is deterministic", () => {
    expect(gen({ priorities: ["side_delts"] })).toEqual(gen({ priorities: ["side_delts"] }));
  });

  it("fits the time budget by dropping accessories, never the main lifts, and says what it dropped", () => {
    const full = gen({ session_minutes: 120 });
    const short = gen({ session_minutes: 35 });
    for (const [i, t] of short.plan.templates.entries()) {
      const mains = full.plan.templates[i].slots.filter((s) => s.role === "main").map((s) => s.exercise_id);
      expect(t.slots.filter((s) => s.role === "main").map((s) => s.exercise_id)).toEqual(mains);
      expect(short.estimated_minutes[i] <= 35 || short.warnings.some((w) => w.startsWith(t.name))).toBe(true);
    }
    expect(slots(short).length).toBeLessThan(slots(full).length);
    expect(short.warnings.some((w) => /to fit about 35 minutes, left out /.test(w))).toBe(true);
  });
});

// The walkthrough's P1 request: 4 days, about 60 minutes, a full commercial gym, back and shoulders first.
const P1 = { days_per_week: 4, session_minutes: 60, priorities: ["lats", "upper_back", "front_delts", "side_delts", "rear_delts"] } as const;
const p1 = () => gen({ ...P1, priorities: [...P1.priorities] });

describe("the time budget holds (F1)", () => {
  it("the P1 request plans every workout at or under 60 minutes", () => {
    const r = p1();
    expect(r.estimated_minutes.every((m) => m <= 60), `minutes ${r.estimated_minutes}`).toBe(true);
    expect(r.warnings.join(" ")).not.toMatch(/runs about/);
  });

  it("a priority keeps its exercise: only the extra priority set gives way to the clock", () => {
    const r = p1();
    const roomy = gen({ ...P1, priorities: [...P1.priorities], session_minutes: 120 });
    const kept = new Set(slots(r).map((s) => s.exercise_id));
    for (const s of slots(roomy)) if (ex(s.exercise_id).primary.some((m) => (P1.priorities as readonly string[]).includes(m))) expect(kept.has(s.exercise_id), s.exercise_id).toBe(true);
  });

  it("no plan runs over its time unless every remaining set is down to the preset's usual number", () => {
    const groups = [[], ["chest"], ["lats", "upper_back"], ["front_delts", "side_delts", "rear_delts"], ["lats", "upper_back", "front_delts", "side_delts", "rear_delts", "biceps", "triceps"], ["quads", "hamstrings", "glutes"]] as const;
    for (const preset of ["balanced_hypertrophy", "strength_emphasis", "low_volume_high_effort"] as const)
      for (const days of [2, 3, 4, 5, 6])
        for (const session_minutes of [30, 45, 60, 75, 90])
          for (const priorities of groups) {
            const label = `${preset} ${days}d ${session_minutes}min [${priorities}]`;
            const r = gen({ preset, days_per_week: days, session_minutes, priorities: [...priorities] });
            // The preset's usual sets for each exercise: the same plan with no priorities and no clock.
            const usual = new Map(slots(gen({ preset, days_per_week: days, session_minutes: 999, priorities: [] })).map((s) => [s.exercise_id, s.sets]));
            // The same plan before the clock: what each workout looked like before anything gave way.
            const roomy = gen({ preset, days_per_week: days, session_minutes: 999, priorities: [...priorities] });
            for (const [i, t] of r.plan.templates.entries()) {
              const before = new Map(roomy.plan.templates[i].slots.map((s) => [s.exercise_id, s.sets]));
              // The clock never takes a set below the preset's usual number.
              for (const s of t.slots) expect(s.sets, `${label} ${t.name} ${s.exercise_id} floor`).toBeGreaterThanOrEqual(Math.min(usual.get(s.exercise_id)!, before.get(s.exercise_id)!));
              // Largest first: a slot that gave up its extra set was at least as large as any that kept one.
              const gaveUp = t.slots.filter((s) => s.sets < before.get(s.exercise_id)!);
              const keptExtra = t.slots.filter((s) => s.sets === before.get(s.exercise_id)! && s.sets > usual.get(s.exercise_id)!);
              for (const g of gaveUp) for (const k of keptExtra) expect(before.get(g.exercise_id)!, `${label} ${t.name} ${g.exercise_id} before ${k.exercise_id}`).toBeGreaterThanOrEqual(k.sets);
              if (r.estimated_minutes[i] <= session_minutes) continue;
              for (const s of t.slots) expect(s.sets, `${label} ${t.name} ${s.exercise_id}`).toBeLessThanOrEqual(usual.get(s.exercise_id)!);
              expect(r.warnings.some((w) => w.startsWith(`${t.name} runs about`)), `${label} ${t.name}`).toBe(true);
            }
          }
  });
});

describe("warnings a lifter can act on (F2, F8)", () => {
  it("never blames equipment for a priority when an exercise for it fits that equipment", () => {
    const r = p1();
    const line = r.warnings.find((w) => /front delts/.test(w));
    expect(line).toBeDefined();
    expect(line).not.toMatch(/equipment/);
    // It says why, and what still works the muscle: pressing, from this plan.
    expect(line).toMatch(/layout/);
    expect(line).toMatch(/indirect/);
    expect(line).toMatch(/Bench Press/);
  });

  it("still names equipment and exclusions when nothing for the priority fits them", () => {
    const excludedIds = new Set(CATALOG.filter((e) => e.primary.includes("front_delts")).map((e) => e.id));
    const r = gen({ priorities: ["front_delts"], excludedIds });
    expect(r.warnings.find((w) => w.startsWith("Priority front delts"))).toMatch(/no exercise for it fits your equipment and exclusions/);
  });

  it("a priority whose own slot was left out gives that slot's reason, not the layout", () => {
    // Every vertical press excluded: the 3-day layout's press slot for front delts is left out,
    // though a front raise would still fit.
    const excludedIds = new Set(CATALOG.filter((e) => e.pattern === "vertical_press").map((e) => e.id));
    expect(CATALOG.some((e) => e.primary.includes("front_delts") && e.pattern !== "vertical_press" && e.equipment.every((q) => gym.has(q)))).toBe(true);
    const r = gen({ days_per_week: 3, priorities: ["front_delts"], excludedIds });
    // Every one that would fit is excluded, so there is no equipment to suggest.
    expect(r.warnings).toContain("Left out, because nothing fits your equipment and exclusions: overhead press for front delts in Full Body C.");
    const line = r.warnings.find((w) => w.startsWith("Priority front delts"))!;
    expect(line).toMatch(/^Priority front delts has no direct work: no overhead press exercise for it fits your equipment and exclusions; it still gets indirect work from /);
    expect(line).not.toMatch(/layout/);
  });

  it("a beginner's slot left out for technical demand says so, not equipment", () => {
    // Barbell, rack and bench: squats fit the equipment, but each is too technical for a beginner start.
    const equipment = expandEquipment(["barbell", "squat_rack", "flat_bench"]);
    expect(CATALOG.some((e) => e.pattern === "squat" && e.primary.includes("quads") && e.equipment.every((q) => equipment.has(q)))).toBe(true);
    const r = gen({ experience: "beginner", days_per_week: 2, session_minutes: 60, equipment, priorities: ["quads"] });
    const slot = r.warnings.find((w) => /No squat exercise for quads/.test(w))!;
    expect(slot).toMatch(/suits a beginner start/);
    expect(slot).not.toMatch(/fits your equipment and exclusions/);
    expect(r.warnings.find((w) => w.startsWith("Priority quads"))).toMatch(/^Priority quads has no direct work: no squat exercise for it that fits your equipment suits a beginner start/);
  });

  it("says when what fits the equipment can't be tracked, rather than that nothing fits", () => {
    // Bands only: band rear-delt work fits the equipment but has no load Lifters Ledger can track.
    const equipment = expandEquipment(["bands"]);
    expect(CATALOG.some((e) => e.primary.includes("rear_delts") && e.equipment.every((q) => equipment.has(q)))).toBe(true);
    const r = gen({ days_per_week: 4, session_minutes: 60, equipment, priorities: ["rear_delts"] });
    const line = r.warnings.find((w) => w.startsWith("Priority rear delts"))!;
    expect(line).toMatch(/that fits your equipment has a load Lifters Ledger can track over a full range/);
    expect(line).not.toMatch(/fits your equipment and exclusions/);
  });

  it("says once per workout what was left out to fit, naming every exercise", () => {
    const r = gen({ session_minutes: 35 });
    const roomy = gen({ session_minutes: 120 });
    for (const t of r.plan.templates) {
      const lines = r.warnings.filter((w) => w.startsWith(`${t.name}:`) && /left out/.test(w));
      expect(lines.length, t.name).toBeLessThanOrEqual(1);
      const dropped = roomy.plan.templates.find((x) => x.name === t.name)!.slots.filter((s) => !t.slots.some((k) => k.exercise_id === s.exercise_id));
      for (const s of dropped) expect(lines[0], `${t.name} ${s.exercise_id}`).toContain(ex(s.exercise_id).name);
    }
    expect(p1().warnings.length).toBeLessThanOrEqual(5);
    // What gave way on the clock is in the same line: an extra priority set given up, by exercise.
    expect(p1().warnings.some((w) => /^Upper B: to fit about 60 minutes, left out .+, and dropped the extra priority set from Pull-Up and Chest-Supported Dumbbell Row\.$/.test(w))).toBe(true);
  });
});

describe("presets", () => {
  it("low-volume, high-effort is opt-in for experienced lifters only", () => {
    expect(generateProgram(input({ preset: "low_volume_high_effort", experience: "unknown" }))).toMatchObject({ ok: false, code: "NEEDS_CLARIFICATION" });
    expect(generateProgram(input({ preset: "low_volume_high_effort", experience: "beginner" }))).toMatchObject({ ok: false, code: "INVALID_INPUT", details: { suggested_preset: "balanced_hypertrophy" } });
    expect(POLICIES.low_volume_high_effort.status).toBe("opt_in");
    expect(POLICIES.low_volume_high_effort.description).toMatch(/not affiliated/);
    expect(POLICIES.low_volume_high_effort.label).not.toMatch(/Mentzer|Yates|Heavy Duty|Blood/i);
  });

  it("the brief's example: four low-volume days focused on back and shoulders", () => {
    const priorities = ["lats", "upper_back", "front_delts", "side_delts", "rear_delts"] as const;
    const focused = gen({ preset: "low_volume_high_effort", priorities: [...priorities] });
    const plain = gen({ preset: "low_volume_high_effort" });
    expect(focused.plan.templates.map((t) => t.name)).toEqual(["Shoulders and Triceps", "Back", "Chest and Biceps", "Legs"]);
    for (const s of slots(focused)) expect(s.sets).toBeLessThanOrEqual(2);
    const sum = (r: typeof focused) => priorities.reduce((n, m) => n + (r.weekly_direct_sets[m] ?? 0), 0);
    expect(sum(focused)).toBeGreaterThan(sum(plain));
    // High effort only where a missed rep is safe: free-weight technical lifts keep 2 in reserve.
    for (const s of slots(focused)) if (ex(s.exercise_id).stability === "free" && ex(s.exercise_id).technical_demand !== "low") expect(s.rir_target).toBeGreaterThanOrEqual(2);
  });

  it("clamps days a preset doesn't support, with a warning", () => {
    const r = gen({ preset: "low_volume_high_effort", days_per_week: 6 });
    expect(r.plan.days_per_week).toBe(4);
    expect(r.warnings.join(" ")).toMatch(/2-4 training days/);
  });

  it("strength emphasis practices the competition lifts at least twice a week, heavy", () => {
    const r = gen({ goal: "strength", days_per_week: 4, session_minutes: 90 });
    expect(r.plan.preset_id).toBe("strength_emphasis");
    const mains = slots(r).filter((s) => s.role === "main");
    for (const lift of ["ex_bb_bench", "ex_bb_back_squat"]) expect(mains.filter((s) => s.exercise_id === lift).length, lift).toBeGreaterThanOrEqual(2);
    for (const s of mains) expect(s.rep_range[1]).toBeLessThanOrEqual(6);
  });

  it("every preset cites registered claims", () => {
    const ids = new Set(CLAIMS.map((c) => c.id));
    for (const p of Object.values(POLICIES)) for (const c of p.claims) expect(ids.has(c), `${p.id} cites ${c}`).toBe(true);
  });
});

describe("custom plans (manual)", () => {
  const plan = { name: "My PPL", templates: [{ name: "Push", slots: [{ exercise_id: "ex_bb_bench", sets: 5, rep_range: [5, 5] as [number, number] }, { exercise_id: "ex_db_lateral_raise", sets: 4, rep_range: [12, 15] as [number, number], rir_target: 0 }] }] };

  it("keeps the user's numbers exactly", () => {
    const r = customPlan(plan);
    if (!r.ok) throw new Error(r.message);
    expect(r.data.plan).toMatchObject({ preset_id: "manual", days_per_week: 1 });
    expect(r.data.plan.templates[0].slots.map((s) => [s.exercise_id, s.sets, s.rep_range, s.rir_target])).toEqual([
      ["ex_bb_bench", 5, [5, 5], null],
      ["ex_db_lateral_raise", 4, [12, 15], 0],
    ]);
  });

  it("warns but doesn't change risky or high-volume choices, and rejects unknown exercises", () => {
    const risky = customPlan({ name: "x", days_per_week: 6, templates: [{ name: "Legs", slots: [{ exercise_id: "ex_bb_back_squat", sets: 6, rep_range: [8, 10], rir_target: 0 }] }] });
    if (!risky.ok) throw new Error(risky.message);
    expect(risky.data.warnings.join(" ")).toMatch(/failure is risky/);
    expect(risky.data.warnings.join(" ")).toMatch(/above the 16/);
    expect(risky.data.plan.templates[0].slots[0].sets).toBe(6);
    expect(customPlan({ name: "x", templates: [{ name: "A", slots: [{ exercise_id: "ex_nope", sets: 1, rep_range: [1, 2] }] }] })).toMatchObject({ ok: false, code: "NOT_FOUND" });
  });
});
