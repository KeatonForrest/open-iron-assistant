import { describe, expect, it } from "vitest";
import { ALIAS_COLLISIONS, CATALOG, CATALOG_CHANGES, EQUIPMENT_PRESETS, RARE_EQUIPMENT, exerciseById, expandEquipment, normalizeName, resolveExercise, type EquipmentPreset } from "../src/domain/catalog";
import { EQUIPMENT, MUSCLES } from "../src/domain/catalog/types";
import { NAME_FIXTURES } from "./fixtures/exercise-names";

/** Every ID catalog-v1 shipped. Logged sets point at these forever (spec §10): never remove one. */
const V1_IDS = [
  "ex_bb_bench", "ex_bb_incline_bench", "ex_db_bench", "ex_db_incline_press", "ex_machine_chest_press", "ex_cable_fly", "ex_pec_deck",
  "ex_push_up", "ex_dip", "ex_bb_ohp", "ex_db_shoulder_press", "ex_machine_shoulder_press", "ex_db_lateral_raise", "ex_cable_lateral_raise",
  "ex_reverse_pec_deck", "ex_db_rear_delt_fly", "ex_pull_up", "ex_chin_up", "ex_assisted_pull_up", "ex_lat_pulldown", "ex_bb_row", "ex_db_row",
  "ex_cable_row", "ex_chest_supported_row", "ex_face_pull", "ex_bb_back_squat", "ex_bb_front_squat", "ex_hack_squat", "ex_leg_press",
  "ex_bulgarian_split_squat", "ex_db_walking_lunge", "ex_rdl", "ex_deadlift", "ex_hip_thrust", "ex_seated_leg_curl", "ex_lying_leg_curl",
  "ex_leg_extension", "ex_standing_calf_raise", "ex_seated_calf_raise", "ex_bb_curl", "ex_db_curl", "ex_hammer_curl", "ex_cable_curl",
  "ex_triceps_pushdown", "ex_overhead_triceps_ext", "ex_skull_crusher", "ex_plank", "ex_cable_crunch", "ex_hanging_leg_raise",
];

describe("catalog identity", () => {
  it("keeps every catalog-v1 ID, marked as introduced in v1", () => {
    for (const id of V1_IDS) expect(exerciseById(id)?.since, id).toBe("catalog-v1");
    expect(CATALOG.filter((e) => e.since === "catalog-v1").map((e) => e.id).sort()).toEqual([...V1_IDS].sort());
  });

  it("has unique IDs and covers at least 140 exercises", () => {
    expect(new Set(CATALOG.map((e) => e.id)).size).toBe(CATALOG.length);
    expect(CATALOG.length).toBeGreaterThanOrEqual(140);
  });

  it("never lets one label mean two exercises", () => {
    expect(ALIAS_COLLISIONS).toEqual([]);
  });

  it("documents changes only for exercises that exist", () => {
    for (const c of CATALOG_CHANGES) expect(exerciseById(c.exercise_id), c.exercise_id).toBeDefined();
  });
});

describe("catalog records are internally consistent", () => {
  it.each(CATALOG.map((e) => [e.id, e] as const))("%s", (_id, e) => {
    expect(e.primary.length).toBeGreaterThanOrEqual(1);
    expect(e.primary.length).toBeLessThanOrEqual(3);
    expect(e.primary.filter((m) => e.secondary.includes(m))).toEqual([]);
    for (const m of [...e.primary, ...e.secondary]) expect(MUSCLES).toContain(m);
    for (const q of e.equipment) expect(EQUIPMENT).toContain(q);
    expect(e.joint_actions.length).toBeGreaterThan(0);
    expect(e.cues.length).toBeGreaterThanOrEqual(2);
    expect(e.cues.length).toBeLessThanOrEqual(4);
    expect(e.description.length).toBeGreaterThan(20);
    // Load conventions follow the implement: a stack number is never a mass, a dumbbell is never a stack.
    const bases = new Set(e.load_bases);
    if (bases.has("machine_display")) expect(["cable", "selectorized_machine", "plate_loaded_machine"]).toContain(e.implement);
    if (bases.has("per_hand")) expect(["dumbbell", "kettlebell"]).toContain(e.implement);
    if (bases.has("assistance")) expect(e.name.toLowerCase()).toContain("assisted");
    if (e.implement === "smith_machine") expect(e.load_bases[0]).not.toBe("machine_display");
    if (e.competition_lift) expect(e.implement).toBe("barbell");
  });
});

describe("what an exercise needs (D-39)", () => {
  it("only floor movements need no equipment: anything new on this list is checked by hand", () => {
    // "No equipment" means every lifter is offered it, so a wrong entry reaches everyone.
    expect(CATALOG.filter((e) => e.equipment.length === 0).map((e) => e.id).sort()).toEqual(
      ["ex_crunch", "ex_dead_bug", "ex_lying_leg_raise", "ex_pike_push_up", "ex_plank", "ex_push_up", "ex_side_plank"]);
  });

  it("an adjustable bench counts as a flat bench too, and not the other way round (D-41)", () => {
    expect([...expandEquipment(["adjustable_bench"])].sort()).toEqual(["adjustable_bench", "flat_bench"]);
    expect([...expandEquipment(["flat_bench"])]).toEqual(["flat_bench"]);
    expect(expandEquipment(["dumbbells_and_bench"]).has("flat_bench")).toBe(true);
  });

  it("a Nordic curl needs something to hold the ankles down", () => {
    expect(exerciseById("ex_nordic_curl")!.equipment).toEqual(["nordic_bench"]);
  });

  it("a belt squat is two lifts, the machine and the cable, and the bare name means neither (D-44)", () => {
    expect(exerciseById("ex_belt_squat")).toMatchObject({ name: "Machine Belt Squat", implement: "plate_loaded_machine", equipment: ["belt_squat"], since: "catalog-v2" });
    expect(exerciseById("ex_cable_belt_squat")).toMatchObject({ name: "Cable Belt Squat", implement: "cable", equipment: ["cable_station", "dip_belt"], pattern: "squat", load_bases: ["machine_display"], since: "catalog-v3" });
    for (const [say, id] of [["cable belt squat", "ex_cable_belt_squat"], ["belt squat cable", "ex_cable_belt_squat"], ["machine belt squat", "ex_belt_squat"], ["belt squat machine", "ex_belt_squat"]] as const)
      expect(resolveExercise(say), say).toMatchObject({ status: "resolved", exercise: { id } });
    const bare = resolveExercise("belt squat", { limit: 10 });
    expect(bare.status).toBe("ambiguous");
    expect(bare.status === "ambiguous" && bare.candidates.map((e) => e.id)).toEqual(expect.arrayContaining(["ex_belt_squat", "ex_cable_belt_squat"]));
    // In a workout that holds one of them, the bare name is that one.
    for (const id of ["ex_cable_belt_squat", "ex_belt_squat"])
      expect(resolveExercise("belt squat", { sessionExerciseIds: new Set([id, "ex_rdl"]) }), id).toMatchObject({ status: "resolved", resolved_by: "session", exercise: { id } });
    expect(CATALOG_CHANGES).toContainEqual(expect.objectContaining({ version: "catalog-v3", exercise_id: "ex_belt_squat" }));
  });

  it("only what catalog-v3 added is marked v3", () => {
    expect(CATALOG.filter((e) => e.since === "catalog-v3").map((e) => e.id)).toEqual(["ex_cable_belt_squat"]);
  });

  it("no preset assumes rare equipment, and a full gym has everything else", () => {
    expect(RARE_EQUIPMENT).toContain("nordic_bench");
    expect(RARE_EQUIPMENT).toContain("dip_belt");
    for (const preset of Object.keys(EQUIPMENT_PRESETS) as EquipmentPreset[])
      for (const q of RARE_EQUIPMENT) expect(expandEquipment([preset]).has(q), `${preset} has ${q}`).toBe(false);
    expect([...expandEquipment(["full_commercial_gym"])].sort()).toEqual(EQUIPMENT.filter((q) => !RARE_EQUIPMENT.includes(q)).sort());
    expect(expandEquipment(["full_commercial_gym", "nordic_bench"]).has("nordic_bench")).toBe(true);
  });
});

describe("name resolution (lifting fixtures)", () => {
  it.each(NAME_FIXTURES.map((f) => [f.say, f] as const))("%s", (_say, f) => {
    const r = resolveExercise(f.say, { limit: 10, sessionExerciseIds: f.in_workout && new Set(f.in_workout) });
    if ("resolves" in f) {
      expect(r.status, JSON.stringify(r.status === "resolved" ? r.exercise.id : r.candidates.map((c) => c.id))).toBe("resolved");
      if (r.status === "resolved") expect(r.exercise.id).toBe(f.resolves);
    } else {
      expect(r.status).toBe("ambiguous");
      if (r.status !== "resolved") expect(r.candidates.map((c) => c.id)).toEqual(expect.arrayContaining(f.ambiguous));
    }
  });

  it("folds case, punctuation, spacing and plurals into one key", () => {
    expect(normalizeName("Pull-Ups")).toBe(normalizeName("pull up"));
    expect(normalizeName("T-Bar Rows")).toBe(normalizeName("tbar row"));
    expect(normalizeName("Dumbell Flyes")).toBe(normalizeName("dumbbell fly"));
  });

  it("resolves a generic name from the workout in progress, only when one exercise there fits", () => {
    expect(resolveExercise("bench", { sessionExerciseIds: new Set(["ex_bb_bench", "ex_lat_pulldown"]) })).toMatchObject({ status: "resolved", resolved_by: "session", exercise: { id: "ex_bb_bench" } });
    expect(resolveExercise("bench", { sessionExerciseIds: new Set(["ex_bb_bench", "ex_db_bench"]) }).status).toBe("ambiguous");
    // A typo is not a name: session context never turns a fuzzy match into a resolution.
    expect(resolveExercise("bench prss", { sessionExerciseIds: new Set(["ex_bb_bench"]) })).toMatchObject({ status: "ambiguous", candidates: expect.arrayContaining([expect.objectContaining({ id: "ex_bb_bench" })]) });
  });

  it("lists exercises the user has logged before first, without resolving", () => {
    const r = resolveExercise("lateral raise", { usedExerciseIds: new Set(["ex_cable_lateral_raise"]) });
    expect(r.status).toBe("ambiguous");
    if (r.status !== "resolved") expect(r.candidates[0].id).toBe("ex_cable_lateral_raise");
  });

  it("finds nothing for nonsense", () => {
    expect(resolveExercise("zzzz")).toEqual({ status: "not_found", candidates: [] });
  });
});
