import { describe, expect, it } from "vitest";
import { CATALOG, exerciseById, expandEquipment } from "../src/domain/catalog";
import { rankSubstitutes, type SubstitutionRequest } from "../src/domain/catalog/substitute";

const ex = (id: string) => exerciseById(id)!;
const req = (id: string, over: Partial<SubstitutionRequest> = {}): SubstitutionRequest => ({
  exercise: ex(id), catalog: CATALOG, goal: "hypertrophy", reason: "equipment",
  availableEquipment: expandEquipment(["full_commercial_gym"]), excludedIds: new Set(), usage: new Map(), limit: 8, ...over,
});
const ids = (r: ReturnType<typeof rankSubstitutes>) => r.alternatives.map((a) => a.exercise.id);

describe("equipment few gyms have (D-39)", () => {
  it("offers a Nordic curl in place of a leg curl only to a lifter who says they can anchor their ankles", () => {
    expect(ids(rankSubstitutes(req("ex_lying_leg_curl", { limit: 50 })))).not.toContain("ex_nordic_curl");
    expect(ids(rankSubstitutes(req("ex_lying_leg_curl", { limit: 50, availableEquipment: expandEquipment(["home_barbell_gym"]) })))).not.toContain("ex_nordic_curl");
    expect(ids(rankSubstitutes(req("ex_lying_leg_curl", { limit: 50, availableEquipment: expandEquipment(["home_barbell_gym", "nordic_bench"]) })))).toContain("ex_nordic_curl");
  });
});

describe("a cable belt squat needs a belt to hang the load from (D-44)", () => {
  it("is offered in place of the machine belt squat only to a lifter who says they have a cable and a belt", () => {
    expect(ids(rankSubstitutes(req("ex_belt_squat", { limit: 50 })))).not.toContain("ex_cable_belt_squat");
    expect(ids(rankSubstitutes(req("ex_belt_squat", { limit: 50, availableEquipment: expandEquipment(["dumbbells", "cable_station"]) })))).not.toContain("ex_cable_belt_squat");
    expect(ids(rankSubstitutes(req("ex_belt_squat", { limit: 50, availableEquipment: expandEquipment(["dumbbells", "dip_belt"]) })))).not.toContain("ex_cable_belt_squat");
    expect(ids(rankSubstitutes(req("ex_belt_squat", { limit: 50, availableEquipment: expandEquipment(["dumbbells", "cable_station", "dip_belt"]) })))).toContain("ex_cable_belt_squat");
  });
});

describe("equipment nobody has stated (D-39, D-44)", () => {
  it("offers nothing that needs rare equipment while the lifter's equipment is unknown", () => {
    const unknown = (id: string) => ids(rankSubstitutes(req(id, { limit: 50, availableEquipment: null })));
    expect(unknown("ex_bb_back_squat")).not.toContain("ex_cable_belt_squat");
    expect(unknown("ex_lying_leg_curl")).not.toContain("ex_nordic_curl");
    // Everything else is still offered unfiltered.
    expect(unknown("ex_bb_back_squat")).toEqual(expect.arrayContaining(["ex_goblet_squat", "ex_leg_press", "ex_belt_squat"]));
  });
});

describe("an adjustable bench also lies flat (D-41)", () => {
  it("offers the flat dumbbell press to a lifter who listed only an adjustable bench", () => {
    const have = expandEquipment(["dumbbells", "adjustable_bench"]);
    expect(ids(rankSubstitutes(req("ex_db_incline_press", { limit: 50, availableEquipment: have })))).toContain("ex_db_bench");
  });
});

describe("alternatives that score the same (F5)", () => {
  const sameWords = (a: { reasons: string[]; tradeoffs: string[] }, b: { reasons: string[]; tradeoffs: string[] }) =>
    JSON.stringify([a.reasons, a.tradeoffs]) === JSON.stringify([b.reasons, b.tradeoffs]);

  for (const reason of ["equipment", "preference", "fatigue"] as const)
    it(`Barbell Row (${reason}): no two alternatives read the same unless they are marked equivalent`, () => {
      const r = rankSubstitutes(req("ex_bb_row", { reason }));
      for (const a of r.alternatives)
        for (const b of r.alternatives)
          if (a !== b && sameWords(a, b)) expect(a.equivalent_to, `${a.exercise.id} vs ${b.exercise.id}`).toContain(b.exercise.id);
    });

  it("marks every tie, so the order inside it is never read as a ranking", () => {
    const r = rankSubstitutes(req("ex_bb_row"));
    const at94 = r.alternatives.filter((a) => a.score === 94).map((a) => a.exercise.id);
    expect(at94.length).toBeGreaterThanOrEqual(2);
    for (const a of r.alternatives) {
      const others = r.alternatives.filter((b) => b !== a && b.score === a.score).map((b) => b.exercise.id);
      expect([...a.tied_with].sort(), a.exercise.id).toEqual(others.sort());
      expect(a.equivalent_to.every((id) => a.tied_with.includes(id))).toBe(true);
    }
    expect(r.notices.find((n) => n.code === "TIED_SCORES")?.message).toMatch(/same score/);
  });

  it("gives every alternative one setup line, in words, never empty", () => {
    for (const [id, reason] of [["ex_bb_row", "equipment"], ["ex_bb_bench", "equipment"], ["ex_bb_bench", "preference"]] as const) {
      const r = rankSubstitutes(req(id, { reason, limit: 5 }));
      for (const a of r.alternatives) {
        const setup = a.reasons.filter((x) => x.startsWith("Setup: "));
        expect(setup.length, a.exercise.id).toBe(1);
        expect(setup[0]).not.toMatch(/_|: $/);
      }
    }
    expect(rankSubstitutes(req("ex_bb_row")).alternatives.find((a) => a.exercise.id === "ex_db_chest_supported_row")!.reasons).toContain("Setup: dumbbells and adjustable bench");
    // Push-Up needs nothing: it says so rather than leaving the line empty.
    expect(ex("ex_push_up").equipment).toEqual([]);
    expect(rankSubstitutes(req("ex_bb_bench", { limit: 5 })).alternatives.find((a) => a.exercise.id === "ex_push_up")!.reasons).toContain("Setup: no equipment");
  });

  for (const goal of ["hypertrophy", "general"] as const)
    for (const reason of ["preference", "other"] as const)
      it(`Barbell Row at the tool's default limit (${goal}, ${reason}): every alternative has a line the others don't all share`, () => {
        const r = rankSubstitutes(req("ex_bb_row", { goal, reason, limit: 5 }));
        expect(r.alternatives.length).toBe(5);
        for (const a of r.alternatives) {
          const others = r.alternatives.filter((b) => b !== a);
          expect(a.reasons.some((x) => !others.every((b) => b.reasons.includes(x))), a.exercise.id).toBe(true);
        }
      });

  it("marks alternatives that tie and read the same as equivalent, both ways", () => {
    const r = rankSubstitutes(req("ex_bb_incline_bench", { goal: "strength", limit: 5 }));
    const bench = r.alternatives.find((a) => a.exercise.id === "ex_bb_bench")!;
    const paused = r.alternatives.find((a) => a.exercise.id === "ex_bb_paused_bench")!;
    expect(bench.score).toBe(paused.score);
    expect([bench.reasons, bench.tradeoffs]).toEqual([paused.reasons, paused.tradeoffs]);
    expect(bench.equivalent_to).toContain("ex_bb_paused_bench");
    expect(paused.equivalent_to).toContain("ex_bb_bench");
    // Tied but worded differently is never equivalent.
    for (const a of r.alternatives) for (const id of a.equivalent_to) expect(r.alternatives.find((b) => b.exercise.id === id)!.reasons).toEqual(a.reasons);
  });

  it("adds no tie notice when every score differs", () => {
    const r = rankSubstitutes(req("ex_dip", { goal: "strength", limit: 5 }));
    const scores = r.alternatives.map((a) => a.score);
    expect(scores.length).toBeGreaterThanOrEqual(3);
    expect(new Set(scores).size).toBe(scores.length);
    for (const a of r.alternatives) expect(a.tied_with).toEqual([]);
    expect(r.notices.map((n) => n.code)).not.toContain("TIED_SCORES");
  });

  it("says when the limit cut through a tie, so the cut isn't read as a ranking", () => {
    const full = rankSubstitutes(req("ex_bb_bench", { limit: 10 }));
    const top = full.alternatives[0];
    const sameAsTop = full.alternatives.filter((a) => a.score === top.score).length - 1;
    expect(sameAsTop).toBeGreaterThanOrEqual(1);
    const one = rankSubstitutes(req("ex_bb_bench", { limit: 1 }));
    expect(one.alternatives.map((a) => a.exercise.id)).toEqual([top.exercise.id]);
    expect(one.alternatives[0].tied_with).toEqual([]);
    expect(one.notices.find((n) => n.code === "TIED_SCORES")?.message).toMatch(new RegExp(`^${sameAsTop} more alternatives? (has|have) the same score as ${top.exercise.name} but (wasn't|weren't) listed`));
  });
});

describe("exercise substitution (spec §10)", () => {
  it("offers other chest presses first for a hypertrophy lifter, and never a weight", () => {
    const r = rankSubstitutes(req("ex_bb_bench"));
    const top = r.alternatives.slice(0, 3);
    for (const a of top) expect(["horizontal_press", "incline_press"]).toContain(a.exercise.pattern);
    expect(ids(r)).toEqual(expect.arrayContaining(["ex_db_bench", "ex_machine_chest_press", "ex_smith_bench"]));
    const fly = ids(r).indexOf("ex_cable_fly");
    if (fly >= 0) expect(fly).toBeGreaterThan(ids(r).indexOf("ex_db_bench"));
    for (const a of r.alternatives) {
      expect(a.score).toBeGreaterThanOrEqual(50);
      expect(JSON.stringify(a)).not.toMatch(/"load"|"weight"|"value"/);
      expect(a.load_guidance).toContain("don't carry over");
    }
    expect(r.notices.map((n) => n.code)).toContain("LOAD_NOT_TRANSFERRED");
  });

  it("keeps a strength lifter close to the competition lift and says why", () => {
    const r = rankSubstitutes(req("ex_bb_bench", { goal: "strength", reason: "preference" }));
    expect(ids(r)[0]).toBe("ex_bb_paused_bench");
    expect(r.notices.find((n) => n.code === "STRENGTH_SPECIFICITY")?.evidence).toContain("EV-HAUGEN-2023");
    const machine = r.alternatives.find((a) => a.exercise.id === "ex_machine_chest_press");
    if (machine) expect(machine.tradeoffs).toContain("Builds less strength on Barbell Bench Press itself");
    // The same request for size ranks the machine higher than for strength.
    const sizeRank = ids(rankSubstitutes(req("ex_bb_bench", { reason: "preference" }))).indexOf("ex_machine_chest_press");
    expect(sizeRank).toBeGreaterThanOrEqual(0);
    expect(machine ? ids(r).indexOf("ex_machine_chest_press") : Infinity).toBeGreaterThan(sizeRank);
  });

  it("only suggests what the lifter's equipment allows", () => {
    const have = expandEquipment(["dumbbells_and_bench"]);
    const r = rankSubstitutes(req("ex_bb_bench", { availableEquipment: have }));
    expect(ids(r)[0]).toBe("ex_db_bench");
    for (const a of r.alternatives) for (const item of a.exercise.equipment) expect(have.has(item), `${a.exercise.id} needs ${item}`).toBe(true);
  });

  it("when the equipment is the problem, never suggests a lift that needs the same setup", () => {
    const r = rankSubstitutes(req("ex_bb_bench"));
    expect(ids(r)).not.toContain("ex_bb_paused_bench");
    expect(ids(r)).not.toContain("ex_bb_close_grip_bench");
    for (const a of r.alternatives) expect(["barbell", "flat_bench", "squat_rack"].every((q) => (a.exercise.equipment as string[]).includes(q))).toBe(false);
  });

  it("ranks machines alongside free weights for size, as the evidence allows (C-SUB-01)", () => {
    const top = ids(rankSubstitutes(req("ex_bb_back_squat"))).slice(0, 6);
    expect(top.filter((id) => ["ex_leg_press", "ex_hack_squat", "ex_smith_squat", "ex_seated_leg_press", "ex_belt_squat", "ex_pendulum_squat"].includes(id)).length).toBeGreaterThanOrEqual(2);
    for (const id of top) expect(["squat", "lunge"]).toContain(ex(id).pattern);
  });

  it("says so instead of guessing when equipment is unknown", () => {
    const r = rankSubstitutes(req("ex_bb_bench", { availableEquipment: null }));
    expect(r.notices.map((n) => n.code)).toContain("EQUIPMENT_UNKNOWN");
    expect(r.alternatives[0].reasons).not.toContain("Uses equipment you have");
  });

  it("on discomfort: stop first, no diagnosis, steadier options preferred", () => {
    const r = rankSubstitutes(req("ex_bb_ohp", { reason: "discomfort" }));
    expect(r.notices[0].code).toBe("DISCOMFORT_STOP");
    expect(r.notices[0].message).toMatch(/Stop Overhead Press/);
    expect(r.notices[0].message).toMatch(/not a treatment/);
    expect(r.notices[0].message).toMatch(/doctor or physical therapist/);
    expect(ids(r)).not.toContain("ex_bb_ohp");
    // Nothing that loads the body the same way: no other free-weight overhead press.
    for (const a of r.alternatives) expect(a.exercise.pattern === "vertical_press" && ["barbell", "dumbbell", "kettlebell", "landmine"].includes(a.exercise.implement)).toBe(false);
    expect(ids(rankSubstitutes(req("ex_rdl", { reason: "discomfort" })))).not.toContain("ex_stiff_leg_deadlift");
    const equipmentRanked = rankSubstitutes(req("ex_bb_ohp"));
    const supportedShare = (x: typeof r) => x.alternatives.slice(0, 3).filter((a) => a.exercise.stability !== "free").length;
    expect(supportedShare(r)).toBeGreaterThanOrEqual(supportedShare(equipmentRanked));
  });

  it("drops anything the lifter excluded", () => {
    const r = rankSubstitutes(req("ex_bb_bench", { excludedIds: new Set(["ex_db_bench", "ex_smith_bench"]) }));
    expect(ids(r)).not.toContain("ex_db_bench");
    expect(ids(r)).not.toContain("ex_smith_bench");
  });

  it("swaps a seated leg curl for the lying one when that's the machine free", () => {
    const r = rankSubstitutes(req("ex_seated_leg_curl", { availableEquipment: new Set(["lying_leg_curl", "dumbbells"]) }));
    expect(ids(r)[0]).toBe("ex_lying_leg_curl");
    expect(["direct", "strong"]).toContain(r.alternatives[0].band);
  });

  it("does not treat a seated calf raise as the same stimulus as a standing one", () => {
    const seated = rankSubstitutes(req("ex_standing_calf_raise")).alternatives.find((a) => a.exercise.id === "ex_seated_calf_raise");
    expect(seated?.band).not.toBe("direct");
  });

  it("prefers the lifter's own history slightly and starts from it", () => {
    const usage = new Map([["ex_machine_chest_press", { sessions: 4, last_date: "2026-11-20" }]]);
    const plain = rankSubstitutes(req("ex_bb_bench")).alternatives.find((a) => a.exercise.id === "ex_machine_chest_press")!;
    const known = rankSubstitutes(req("ex_bb_bench", { usage })).alternatives.find((a) => a.exercise.id === "ex_machine_chest_press")!;
    expect(known.score - plain.score).toBe(Math.min(3, 100 - plain.score));
    expect(known.history).toEqual({ sessions: 4, last_date: "2026-11-20" });
    expect(known.load_guidance).toMatch(/your own recent sets of Machine Chest Press/);
    expect(known.reasons).toContain("You've logged it before (last 2026-11-20)");
  });

  it("is deterministic: the same inputs give the same ranking whatever the catalog order", () => {
    const a = rankSubstitutes(req("ex_lat_pulldown"));
    const b = rankSubstitutes(req("ex_lat_pulldown", { catalog: [...CATALOG].reverse() }));
    expect(b).toEqual(a);
  });

  it("returns a plain notice, not invented options, when nothing fits", () => {
    const r = rankSubstitutes(req("ex_bb_back_squat", { availableEquipment: new Set() }));
    expect(r.alternatives.every((a) => a.exercise.equipment.length === 0)).toBe(true);
    if (r.alternatives.length === 0) expect(r.notices.map((n) => n.code)).toContain("NO_CANDIDATES");
  });
});
