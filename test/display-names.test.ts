// D-34: every closed-vocabulary id a lifter can meet has a name in words, and the server's wording
// and the cards use it.
import { describe, expect, it } from "vitest";
import { CATALOG, exerciseById, expandEquipment } from "../src/domain/catalog";
import { EQUIPMENT_NAMES, MUSCLE_NAMES, PATTERN_NAMES, setupText } from "../src/domain/catalog/names";
import { rankSubstitutes } from "../src/domain/catalog/substitute";
import { EQUIPMENT, MUSCLES, PATTERNS } from "../src/domain/catalog/types";
import { generateProgram, type GenerateInput } from "../src/domain/program/generate";
import { historyModel, previewModel, type HistoryData, type PreviewData } from "../widgets/model";

const ALL_IDS = [...MUSCLES, ...PATTERNS, ...EQUIPMENT];
const rawId = new RegExp(`\\b(${ALL_IDS.filter((id) => id.includes("_")).join("|")})\\b`);
/** Ids with the underscores swapped for spaces that don't read as a lifter says them. */
const UNREAD = /chest supported t bar|calves gastrocnemius|calves soleus|spinal erectors|knee flexion|elbow (flexion|extension)|trunk (flexion|stability)|^wrist$|pull up bar|ez bar|plyo box$|captains chair/;

describe("display names (D-34)", () => {
  for (const [what, ids, name] of [
    ["muscle", MUSCLES, (id: string) => MUSCLE_NAMES[id as keyof typeof MUSCLE_NAMES]],
    ["movement", PATTERNS, (id: string) => PATTERN_NAMES[id as keyof typeof PATTERN_NAMES]],
    ["equipment", EQUIPMENT, (id: string) => EQUIPMENT_NAMES[id as keyof typeof EQUIPMENT_NAMES]?.name],
  ] as const)
    it(`gives every ${what} id a name in words, none of them an id, no two alike`, () => {
      for (const id of ids) {
        expect(name(id), id).toBeTruthy();
        expect(name(id), id).not.toMatch(/_/);
        expect(name(id), id).not.toMatch(UNREAD);
      }
      expect(new Set(ids.map(name)).size).toBe(ids.length);
    });

  it("keeps the two calf muscles apart, since their weekly counts differ", () => {
    expect(MUSCLE_NAMES.calves_gastrocnemius).toMatch(/^calves \(/);
    expect(MUSCLE_NAMES.calves_soleus).toMatch(/^calves \(/);
    expect(MUSCLE_NAMES.calves_gastrocnemius).not.toBe(MUSCLE_NAMES.calves_soleus);
  });

  it("says 'its own machine' only for one machine named like the exercise", () => {
    expect(setupText("Leg Press", ["leg_press"])).toBe("its own machine");
    expect(setupText("Chest-Supported T-Bar Row", ["chest_supported_t_bar"])).toBe("its own machine");
    expect(setupText("Machine-Assisted Pull-Up", ["assisted_pull_up_machine"])).toBe("its own machine");
    // The leg press isn't the calf raise's own machine; a different exercise on it names it.
    expect(setupText("Leg Press Calf Raise", ["leg_press"])).toBe("leg press");
    expect(setupText("Single-Arm Cable Row", ["seated_cable_row"])).toBe("seated cable row");
    expect(setupText("Assisted Dip", ["assisted_pull_up_machine"])).toBe("assisted pull-up machine");
    // Shared stations are always named, even when the exercise says them.
    expect(setupText("Smith Machine Squat", ["smith_machine"])).toBe("Smith machine");
    expect(setupText("Cable Curl", ["cable_station"])).toBe("cable station");
    // Only a machine is anyone's own: a bar or bench is named even when the exercise is.
    expect(setupText("Landmine", ["landmine"])).toBe("landmine");
    // A machine plus anything else is named in full: the extra item is part of the setup.
    expect(setupText("Leg Press", ["leg_press", "bands"])).toBe("leg press and resistance bands");
    expect(setupText("Chest-Supported Dumbbell Row", ["dumbbells", "adjustable_bench"])).toBe("dumbbells and adjustable bench");
    expect(setupText("Push-Up", [])).toBe("no equipment");
  });

  it("puts no id in any substitution reason, trade-off or notice, for any exercise in the catalog", () => {
    const gym = expandEquipment(["full_commercial_gym"]);
    for (const e of CATALOG)
      for (const reason of ["equipment", "preference"] as const) {
        const r = rankSubstitutes({ exercise: e, catalog: CATALOG, goal: "hypertrophy", reason, availableEquipment: gym, excludedIds: new Set(), usage: new Map(), limit: 8 });
        for (const line of [...r.alternatives.flatMap((a) => [...a.reasons, ...a.tradeoffs]), ...r.notices.map((n) => n.message)]) {
          expect(line, e.id).not.toMatch(/_/);
          expect(line, e.id).not.toMatch(rawId);
          expect(line, e.id).not.toMatch(UNREAD);
        }
      }
  });

  it("names the setup of a machine alternative without repeating the exercise, unless that would read like another's", () => {
    const rank = (id: string, limit: number) => rankSubstitutes({ exercise: exerciseById(id)!, catalog: CATALOG, goal: "hypertrophy", reason: "equipment", availableEquipment: expandEquipment(["full_commercial_gym"]), excludedIds: new Set(), usage: new Map(), limit });
    const setup = (r: ReturnType<typeof rank>, name: string) => r.alternatives.find((a) => a.exercise.name === name)!.reasons.find((x) => x.startsWith("Setup: "));
    // At most one alternative on a list says "its own machine": two would read alike.
    const one = rank("ex_bb_row", 8);
    expect(one.alternatives.filter((a) => setup(one, a.exercise.name) === "Setup: its own machine").length).toBeLessThanOrEqual(1);
    // Two machine rows listed together: each names its machine, so the line still sets them apart.
    expect(setup(one, "Chest-Supported T-Bar Row")).toBe("Setup: chest-supported T-bar row machine");
    expect(setup(one, "Chest-Supported Machine Row")).toBe("Setup: row machine");
    // Across the catalog, alternatives on different equipment never share a setup line.
    for (const e of CATALOG) {
      const r = rank(e.id, 8);
      for (const a of r.alternatives)
        for (const b of r.alternatives)
          if (a !== b && a.exercise.equipment.join() !== b.exercise.equipment.join()) expect(setup(r, a.exercise.name), `${e.id}: ${a.exercise.id} vs ${b.exercise.id}`).not.toBe(setup(r, b.exercise.name));
    }
    // And the short form does appear where nothing else on the list reads like it.
    expect(CATALOG.some((e) => rank(e.id, 8).alternatives.some((a) => a.reasons.includes("Setup: its own machine")))).toBe(true);
  });

  it("puts no id in any generator warning or assumption, whatever is a priority or missing", () => {
    const base: GenerateInput = { goal: null, experience: "intermediate", days_per_week: 4, session_minutes: 75, equipment: expandEquipment(["full_commercial_gym"]), priorities: [], preset: null, excludedIds: new Set(), preferredIds: new Set(), usedIds: new Set(), preferredKinds: new Set(), variation: 0 };
    const inputs: GenerateInput[] = [];
    for (const days of [2, 3, 4, 5, 6]) {
      inputs.push({ ...base, days_per_week: days, priorities: [...MUSCLES].slice(0, 4) });
      inputs.push({ ...base, days_per_week: days, priorities: ["calves_soleus", "spinal_erectors", "hip_abductors", "rear_delts"] });
      inputs.push({ ...base, days_per_week: days, experience: "beginner", equipment: expandEquipment(["dumbbells", "flat_bench"]), priorities: ["front_delts", "hamstrings", "upper_back"] });
    }
    let lines = 0;
    for (const input of inputs) {
      const r = generateProgram(input);
      if (!r.ok) continue;
      for (const line of [...r.data.warnings, ...r.data.assumptions]) {
        lines++;
        expect(line).not.toMatch(/_/);
        expect(line).not.toMatch(rawId);
        expect(line).not.toMatch(UNREAD);
      }
    }
    expect(lines).toBeGreaterThan(0);
  });

  it("shows muscles by name on the preview and history cards", () => {
    const preview = { weekly_direct_sets: { calves_soleus: 4, spinal_erectors: 2 } } as unknown as PreviewData;
    const weekly = previewModel({ ...minimalPreview(), ...preview }, { requestedMinutes: null, activated: false }).weekly;
    expect(weekly).toEqual([{ name: "Calves (soleus)", sets: 4 }, { name: "Lower back", sets: 2 }]);
    const history: HistoryData = {
      timezone: null, exercise_id: null, period: { from_date: "2026-11-23", to_date: "2026-11-29", weeks: 1 },
      weeks: [{ from_date: "2026-11-23", to_date: "2026-11-29", workouts: 1, direct_sets: { calves_gastrocnemius: 3, hip_abductors: 2 } }],
      exercises: [{ exercise_id: "ex_standing_calf_raise", exercise_name: "Standing Calf Raise", load_basis: "total_external", unit: "lb", work_sets: 3, best: null, by_week: [null] }],
      sessions: null, prescribed_vs_performed: null,
    };
    expect(historyModel(history).muscles!.rows.map((r) => r.name)).toEqual(["Calves (gastrocnemius)", "Hip abductors"]);
  });
});

function minimalPreview(): PreviewData {
  return {
    expected_active_version_id: null,
    program: { name: "Plan", days_per_week: 1, policy: null, templates: [] },
    weekly_direct_sets: {},
    assumptions: [],
    warnings: [],
  } as unknown as PreviewData;
}
