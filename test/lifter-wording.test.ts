// Words a lifter ends up reading: a question the assistant relays, a refusal a card shows as it
// is, and the one web page. They carry no internal names, and say what happened to the save.
import { describe, expect, it } from "vitest";
import { consentPage } from "../src/auth/pages";
import { EQUIPMENT_PRESETS } from "../src/domain/catalog";
import { connect, lb, newUser, op, readyUser, working } from "./mcp-client";

/** A tool, field or preset name such as `profile_update` or `full_commercial_gym`. */
const IDENTIFIER = /[a-z0-9]+_[a-z0-9_]+/;

const SOURCES = import.meta.glob<string>("../src/**/*.ts", { query: "?raw", import: "default", eager: true });

/** The message literal of every NEEDS_CLARIFICATION in the source, with `${…}` parts left out. */
function questions(): { file: string; message: string }[] {
  const found: { file: string; message: string }[] = [];
  for (const [file, text] of Object.entries(SOURCES)) {
    for (const m of text.matchAll(/"NEEDS_CLARIFICATION"\s*,\s*(?:message:\s*)?(["`])((?:\\.|(?!\1).)*)\1/g))
      found.push({ file, message: m[2].replace(/\$\{[^}]*\}/g, "…") });
  }
  return found;
}

describe("questions for the lifter", () => {
  it("finds every question in the source", () => {
    // Every use of the code outside a type union must be a question the pattern above can read. A
    // question written another way (its message in a variable, two strings joined) fails here
    // instead of slipping past the check below.
    const uses = Object.values(SOURCES).reduce((n, text) => n + [...text.matchAll(/(\|\s*)?"NEEDS_CLARIFICATION"(\s*\|)?/g)].filter((m) => !m[1] && !m[2]).length, 0);
    expect(uses).toBeGreaterThanOrEqual(6);
    expect(questions().length).toBe(uses);
  });

  it("none of them carries a tool, field or preset name", () => {
    const leaking = questions().filter((q) => IDENTIFIER.test(q.message));
    expect(leaking).toEqual([]);
  });

  it("asks about equipment in plain words and keeps the preset names in details", async () => {
    const u = await readyUser();
    const r = await u.call("program_preview", { operation_id: op(), generate: { days_per_week: 3 } });
    expect(r.error?.message).toBe("What equipment can you use? A full commercial gym, a home barbell setup, dumbbells and a bench, or bodyweight only? Or list what you have.");
    expect(r.error?.details).toEqual({ missing: ["equipment"], presets: Object.keys(EQUIPMENT_PRESETS) });
  });

  it("asks for the timezone and names the tool only in details", async () => {
    const c = await connect(await newUser());
    const r = await c.call("workout_start", { ad_hoc_label: "Upper A", operation_id: op() });
    expect(r.error).toMatchObject({ code: "NEEDS_CLARIFICATION", message: "Which timezone are you in? Workout dates depend on it.", details: { missing: ["timezone"], set_with: "profile_update" } });
  });

  it("asks for the unit and names the field only in details", async () => {
    const c = await connect(await newUser());
    await c.call("profile_update", { patch: { timezone: "America/Los_Angeles" }, expected_version: 1, operation_id: op() });
    const s = await c.call("workout_start", { ad_hoc_label: "Upper A", operation_id: op() });
    const r = await c.call("workout_log_sets", {
      session_id: s.data.session_id, expected_version: 1, operation_id: op(),
      groups: [{ exercise_id: "ex_bb_bench", sets: [working(8, { value: 225, unit: null, basis: "total_external" })] }],
    });
    expect(r.error).toMatchObject({ code: "NEEDS_CLARIFICATION", message: "Is that weight in lb or kg?", details: { group: 0, set: 0, missing: ["weight_unit"], set_with: "profile_update" } });
  });
});

describe("a save refused because something changed first", () => {
  const bench = (sessionId: string, version: number) => ({
    session_id: sessionId, expected_version: version, operation_id: op(),
    groups: [{ exercise_id: "ex_bb_bench", sets: [working(8, lb(185))] }],
  });

  it("says which thing changed and that nothing was saved", async () => {
    const u = await readyUser();
    const s = await u.call("workout_start", { ad_hoc_label: "Upper A", operation_id: op() });
    const first = await u.call("workout_log_sets", bench(s.data.session_id, 1));
    const stale = await u.call("workout_log_sets", bench(s.data.session_id, 1));
    expect(stale.error).toMatchObject({ code: "VERSION_CONFLICT", message: "This workout was updated in the meantime, so nothing was saved.", details: { current_version: 2, next_action: "REFETCH_AND_RECONCILE" } });

    const set = first.data.groups[0].sets[0];
    const fix = (version: number, reps: number) =>
      u.call("workout_correct_set", { session_id: s.data.session_id, set_id: set.set_id, expected_version: version, expected_set_revision: 1, operation_id: op(), patch: { reps } });
    await fix(2, 9);
    expect((await fix(3, 10)).error).toMatchObject({ code: "VERSION_CONFLICT", message: "That set was updated in the meantime, so nothing was changed.", details: { current_set_revision: 2 } });

    const profile = await u.call("profile_get", {});
    const old = await u.call("profile_update", { patch: { weight_unit: "kg" }, expected_version: profile.data.version - 1, operation_id: op() });
    expect(old.error).toMatchObject({ code: "VERSION_CONFLICT", message: "Your profile was updated in the meantime, so nothing was saved." });
  });
});

describe("the consent page", () => {
  const page = consentPage({ clientName: "Claude", clientDomain: "claude.ai", redirectHost: "claude.ai", redirectIsLoopback: false } as never, "h");

  it("lays its two buttons out as one row that wraps to full-width buttons on a narrow phone", () => {
    expect(page).toMatch(/<p class="actions"><button class="primary" name="decision" value="approve">Continue with Google<\/button><button name="decision" value="deny">Cancel<\/button><\/p>/);
    expect(page).toMatch(/\.actions\{display:flex;flex-wrap:wrap;gap:\.5rem\}/);
    expect(page).toMatch(/\.actions button\{flex:1 1 auto\}/);
    expect(page).not.toContain("margin-right");
  });
});
