import { describe, expect, it } from "vitest";
import { CATALOG, exerciseById } from "../src/domain/catalog";
import { rankSubstitutes } from "../src/domain/catalog/substitute";
import { CLAIMS, EVIDENCE, evidenceById } from "../src/domain/evidence";

describe("evidence registry and claim map", () => {
  it("has complete, uniquely identified entries", () => {
    expect(new Set(EVIDENCE.map((e) => e.id)).size).toBe(EVIDENCE.length);
    for (const e of EVIDENCE) {
      if (e.kind === "practitioner_method") expect(e.confidence, e.id).toBe("not_evidence");
      else expect(e.pmid ?? e.doi, e.id).toBeTruthy();
      expect(e.findings.length, e.id).toBeGreaterThan(0);
      expect(e.limitations.length, e.id).toBeGreaterThan(0);
      expect(e.access, e.id).toMatch(/\S/);
      expect(e.reviewed, e.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("only cites evidence that exists, and every empirical claim cites a study", () => {
    expect(new Set(CLAIMS.map((c) => c.id)).size).toBe(CLAIMS.length);
    for (const c of CLAIMS) {
      for (const id of c.evidence) expect(evidenceById(id), `${c.id} cites ${id}`).toBeDefined();
      if (c.basis === "empirical") {
        expect(c.evidence.length, c.id).toBeGreaterThan(0);
        expect(c.evidence.some((id) => evidenceById(id)!.kind !== "practitioner_method"), `${c.id} rests on anecdote`).toBe(true);
      }
    }
  });

  it("lets substitution cite only registered evidence", () => {
    const r = rankSubstitutes({ exercise: exerciseById("ex_bb_bench")!, catalog: CATALOG, goal: "strength", reason: "discomfort", availableEquipment: null, excludedIds: new Set(), usage: new Map(), limit: 3 });
    for (const n of r.notices) for (const id of n.evidence) expect(evidenceById(id), id).toBeDefined();
  });
});
