// The cards' behaviour, driven the way a lifter and a host drive it: a tool result arrives, a
// button is pressed. The first half presses the buttons against the real server, so what a tap
// sends is what Lifters Ledger's tools accept and what the card then shows is what was stored.
// The second half scripts the host, for the things a real server won't do on demand: an answer
// that is lost, a read that lands late, a result that can't be read.
import { describe, expect, it } from "vitest";
import { TimeoutError, type ToolResult } from "../widgets/bridge";
import { versionNote } from "../widgets/kinds/preview";
import type { ListModel, LoggedData, PreviewModel, SavedModel, Session } from "../widgets/model";
import { cardOn, lb, lifterMidWorkout, lifterWithProgram, op, readyUser, relay, working, type Lifter } from "./mcp-client";

const press = (c: ReturnType<typeof cardOn>) => c.view.button!.press();

// ---------- Against the real server ----------

const BENCH = [working(8, lb(185))];

/** A lifter mid-workout whose assistant has just saved one set; `result` is what the saved card is handed. */
async function oneSetSaved() {
  const u = await lifterMidWorkout({ days: 4, equipment: ["full_commercial_gym"] });
  const { sessionId, stored } = u;
  const first = u.exercises[0];
  const log = (expected_version: number, sets: object[]) => ({ session_id: sessionId, expected_version, operation_id: op(), groups: [{ exercise_occurrence_id: first.exercise_occurrence_id, sets }] });
  const result = await relay(u)("workout_log_sets", log(1, BENCH));
  return { u, sessionId, first, log, result, stored };
}
const openSessions = async (u: Lifter) => (await u.call("workout_get_next", {})).data.open_sessions as Session[];
const STARTED = "Started. Tell your assistant each set, for example: bench 185 for 8.";

describe("today's card", () => {
  it("Start workout starts the workout it shows, once, however often it is tapped", async () => {
    const u = await lifterWithProgram({ days: 4, equipment: ["full_commercial_gym"] });
    const c = cardOn(relay(u));
    c.card.showResult(await relay(u)("workout_get_next"));
    expect(c.view).toMatchObject({ card: { kind: "list" }, button: { label: "Start workout", inFlight: false }, banner: null, working: false });
    const title = (c.view.card as ListModel).title;

    const tap = press(c);
    expect(c.view).toMatchObject({ button: { label: "Starting…", inFlight: true }, working: true });
    await press(c); // A second tap while the first is in flight.
    await tap;
    expect(c.sent("workout_start")).toHaveLength(1);

    const open = await openSessions(u);
    expect(open).toHaveLength(1);
    expect(c.view).toMatchObject({ card: { kind: "list", title, tag: "In progress", fine: STARTED }, button: null, banner: null, working: false });
    expect((c.view.card as ListModel).rows[0].figure).toMatch(/^0 of \d+$/);
    expect(c.told).toEqual([{ event: "workout_started", session_id: open[0].id, version: open[0].version, title }]);
    expect(c.said).toEqual([`${title} started.`]);
  });

  it("when the answer to a tap is lost, the card doesn't say started, and Try again sends the same operation", async () => {
    const u = await lifterWithProgram({ days: 4, equipment: ["full_commercial_gym"] });
    let lose = true;
    const c = cardOn(async (name, args) => {
      const result = await relay(u)(name, args);
      if (name === "workout_start" && lose) { lose = false; throw new TimeoutError("tools/call", 20_000); }
      return result;
    });
    c.card.showResult(await relay(u)("workout_get_next"));
    await press(c);
    expect(c.view).toMatchObject({ card: { kind: "list", fine: null }, banner: "Couldn't confirm the start. Try again: it won't start twice.", button: { label: "Try again", inFlight: false } });
    expect((c.view.card as ListModel).tag).not.toBe("In progress");
    expect(c.told).toEqual([]);
    expect(c.said).toEqual([]);

    await press(c);
    const [first, second] = c.sent("workout_start");
    expect(first.operation_id).toMatch(/^card_[0-9a-f]{32}$/);
    expect(second).toEqual(first);
    expect(await openSessions(u)).toHaveLength(1);
    expect(c.view).toMatchObject({ card: { tag: "In progress", fine: STARTED }, banner: null, button: null });
  });

  it("when a workout is already in progress, Start shows that workout with Lifters Ledger's reason", async () => {
    const u = await lifterWithProgram({ days: 4, equipment: ["full_commercial_gym"] });
    const c = cardOn(relay(u));
    const next = await relay(u)("workout_get_next");
    c.card.showResult(next);
    // The lifter starts it in chat while this card still offers Start.
    const inChat = await u.call("workout_start", { template_id: (next.structuredContent as { data: { next: { template_id: string } } }).data.next.template_id, operation_id: op() });
    await press(c);
    const reason = "A program workout is already in progress. Finish it (or mark it partial) first.";
    expect(c.view).toMatchObject({ card: { kind: "list", tag: "In progress", fine: reason }, button: null, banner: null });
    expect(await openSessions(u)).toMatchObject([{ id: inChat.data.session_id }]);
    expect(c.said).toEqual([reason]);
    expect(c.told).toEqual([]); // Nothing changed, so the assistant is told nothing.
  });
});

describe("the saved card", () => {
  it("reads the workout, then its button saves one more set and the card counts it", async () => {
    const { u, sessionId, first, result, stored } = await oneSetSaved();
    const c = cardOn(relay(u));
    c.card.showResult(result);
    // At once: what the receipt says was saved, with no total yet and no button.
    expect(c.view).toMatchObject({ card: { kind: "saved", headline: "Set saved", groups: [{ figure: "185 lb × 8", progress: null }] }, button: null, reading: true, working: true });
    await c.read();
    expect(c.view).toMatchObject({ card: { groups: [{ progress: { logged: 1, prescribed: first.prescribed.sets } }] }, button: { label: "Log 185 lb × 8 again", inFlight: false }, working: false });

    const tap = press(c);
    expect(c.view.button).toMatchObject({ label: "Saving…", inFlight: true });
    await press(c);
    await tap;
    expect(c.sent("workout_log_sets")).toHaveLength(1);

    const after = await stored();
    expect(after.exercises[0].sets).toHaveLength(2);
    expect(after.exercises[0].sets[1]).toMatchObject({ reps: 8, load: { value: 185, unit: "lb" }, rir: null, rpe: null });
    expect(c.view).toMatchObject({ card: { headline: "Set saved", groups: [{ figure: "185 lb × 8 · 8", progress: { logged: 2 } }] }, banner: null });
    expect(c.told).toMatchObject([{ event: "set_logged", session_id: sessionId, version: after.version, exercise_occurrence_id: first.exercise_occurrence_id, exercise_name: first.exercise_name, reps: 8, load: { value: 185, unit: "lb" } }]);
    expect(c.said).toEqual([`Set saved. ${first.exercise_name}, 185 lb × 8 · 8.`]);
  });

  it("a card drawn before the workout changed saves nothing, offers Refresh, then copies the set as it is stored now", async () => {
    const { u, sessionId, result, stored } = await oneSetSaved();
    const c = cardOn(relay(u));
    c.card.showResult(result);
    await c.read();
    // The lifter corrects that set to 195 in chat; this card is now out of date.
    const saved = (result.structuredContent as { data: { version: number; groups: { sets: { set_id: string; revision: number }[] }[] } }).data;
    const fixed = await u.call("workout_correct_set", { session_id: sessionId, set_id: saved.groups[0].sets[0].set_id, expected_version: saved.version, expected_set_revision: saved.groups[0].sets[0].revision, operation_id: op(), patch: { load: lb(195) } });
    expect(fixed.ok, JSON.stringify(fixed.error)).toBe(true);

    await press(c);
    expect(c.view).toMatchObject({ banner: "The extra set was not saved: this workout changed since this card was drawn.", button: { label: "Refresh" } });
    expect((await stored()).exercises[0].sets).toHaveLength(1);
    expect(c.told).toEqual([]);

    await press(c);
    expect(c.view).toMatchObject({ banner: null, button: { label: "Log 195 lb × 8 again" }, card: { groups: [{ figure: "195 lb × 8", progress: { logged: 1 } }] } });
    await press(c);
    const sets = (await stored()).exercises[0].sets;
    expect(sets).toHaveLength(2);
    expect(sets[1]).toMatchObject({ reps: 8, load: { value: 195 } });
    expect(c.view).toMatchObject({ banner: null, card: { groups: [{ figure: "195 lb × 8 · 8", progress: { logged: 2 } }] } });
  });

  it("when the answer to a save is lost, Try again saves once and gives the assistant the workout's version as read back", async () => {
    const { u, log, result, stored } = await oneSetSaved();
    let lose = true;
    const c = cardOn(async (name, args) => {
      const answer = await relay(u)(name, args);
      if (name === "workout_log_sets" && lose) { lose = false; throw new TimeoutError("tools/call", 20_000); }
      return answer;
    });
    c.card.showResult(result);
    await c.read();
    await press(c);
    expect(c.view).toMatchObject({ banner: "Couldn't confirm the extra set. Try again: it won't save twice.", button: { label: "Try again" }, card: { groups: [{ figure: "185 lb × 8", progress: { logged: 1 } }] } });
    expect(c.said).toEqual([]);
    // The tap did save (version 3). Before the retry, the assistant saves another set (version 4).
    expect((await u.call("workout_log_sets", log(3, BENCH))).ok).toBe(true);

    await press(c);
    const [first, second] = c.sent("workout_log_sets");
    expect(second).toEqual(first);
    const after = await stored();
    expect(after.exercises[0].sets).toHaveLength(3); // The first set, the tap, the assistant's: the retry added none.
    expect(after.version).toBe(4);
    // The replayed receipt says version 3. The assistant is told 4, the version read back.
    expect(c.told).toMatchObject([{ event: "set_logged", version: 4 }]);
    expect(c.view).toMatchObject({ banner: null, card: { groups: [{ progress: { logged: 3 } }] } });
  });
});

describe("the program preview card", () => {
  const P1 = { operation_id: "", generate: { days_per_week: 4, session_minutes: 60, equipment: ["full_commercial_gym"], priorities: ["back", "shoulders"] } };
  async function previewed() {
    const u = await readyUser();
    const args = { ...P1, operation_id: op() };
    const result = await relay(u)("program_preview", args);
    const c = cardOn(relay(u), { tool: "program_preview" });
    c.card.toolInput(args);
    c.card.showResult(result);
    return { u, c, result, args };
  }

  it("shows the plan Lifters Ledger drafted and activates it once, however often Activate is tapped", async () => {
    const { u, c } = await previewed();
    const card = c.view.card as PreviewModel;
    expect(card).toMatchObject({ kind: "preview", tag: "4 days a week" });
    expect(card.workouts).toHaveLength(4);
    expect(c.view).toMatchObject({ button: { label: "Activate program", inFlight: false }, banner: null });
    expect((await u.call("program_get", {})).data.program).toBeNull(); // Nothing is active until the tap.

    const tap = press(c);
    expect(c.view).toMatchObject({ button: { label: "Activating…", inFlight: true }, working: true });
    await Promise.all([tap, press(c), press(c)]);
    expect(c.sent("program_activate")).toHaveLength(1);
    expect(c.sent("program_activate")[0]).toMatchObject({ operation_id: expect.stringMatching(/^card_[0-9a-f]{32}$/) });

    const active = (await u.call("program_get", {})).data.program;
    expect(active).toMatchObject({ name: card.title, revision: 1 });
    expect(c.view).toMatchObject({ card: { kind: "preview", tag: "Active", fine: "Activated. Ask your assistant what to lift today." }, button: null, banner: null });
    expect(c.said).toEqual([`${card.title} is now your program.`]);
    expect(c.told).toEqual([{ event: "program_activated", program_version_id: active!.version_id, name: card.title }]);
  });

  it("when the answer to Activate is lost, the card doesn't say active, and Try again sends the same operation", async () => {
    const u = await readyUser();
    let lose = true;
    const c = cardOn(async (name, args) => {
      const answer = await relay(u)(name, args);
      if (name === "program_activate" && lose) { lose = false; throw new TimeoutError("tools/call", 20_000); }
      return answer;
    });
    c.card.showResult(await relay(u)("program_preview", { ...P1, operation_id: op() }));
    await press(c);
    expect(c.view).toMatchObject({ card: { tag: "4 days a week" }, banner: "Couldn't confirm the activation. Try again: it won't activate twice.", button: { label: "Try again" } });
    expect(c.said).toEqual([]);

    await press(c);
    const [first, second] = c.sent("program_activate");
    expect(second).toEqual(first);
    expect(c.view).toMatchObject({ card: { tag: "Active" }, banner: null, button: null });
    expect((await u.call("program_get", {})).data.program!.revision).toBe(1);
  });

  it("a lost Activate on one preview is never resent for the next preview the card shows", async () => {
    const u = await readyUser();
    let lose = true;
    const c = cardOn(async (name, args) => {
      // Lost before it reaches Lifters Ledger: preview A is still open, and nothing is active.
      if (name === "program_activate" && lose) { lose = false; throw new TimeoutError("tools/call", 20_000); }
      return relay(u)(name, args);
    });
    const preview = async (days: number) => {
      const result = await relay(u)("program_preview", { operation_id: op(), generate: { days_per_week: days, equipment: ["full_commercial_gym"] } });
      return { result, data: (result.structuredContent as { data: { preview_id: string; program: { name: string } } }).data };
    };
    const a = await preview(4);
    c.card.showResult(a.result);
    await press(c);
    expect(c.view).toMatchObject({ banner: "Couldn't confirm the activation. Try again: it won't activate twice.", button: { label: "Try again" } });

    // The assistant shows a different plan on the same card. Its Activate is about that plan only.
    const b = await preview(3);
    c.card.showResult(b.result);
    expect(c.view).toMatchObject({ card: { tag: "3 days a week" }, banner: null, button: { label: "Activate program" } });
    await press(c);
    const [lost, sent] = c.sent("program_activate");
    expect(lost.preview_id).toBe(a.data.preview_id);
    expect(sent.preview_id).toBe(b.data.preview_id);
    expect(sent.operation_id).not.toBe(lost.operation_id);
    expect(c.view).toMatchObject({ card: { tag: "Active" }, banner: null });
    const active = (await u.call("program_get", {})).data.program;
    expect(active!.days_per_week ?? active!.templates.length).toBe(3);
    expect(c.told).toEqual([{ event: "program_activated", program_version_id: active!.version_id, name: b.data.program.name }]);
  });

  it("a preview the assistant already activated can't be activated again from the card, and the button goes", async () => {
    const { u, c, result } = await previewed();
    const data = (result.structuredContent as { data: { preview_id: string; confirmation_token: string } }).data;
    expect((await u.call("program_activate", { preview_id: data.preview_id, confirmation_token: data.confirmation_token, expected_active_version_id: null, operation_id: op() })).ok).toBe(true);

    await press(c);
    expect(c.view).toMatchObject({ card: { tag: "4 days a week" }, banner: "Not activated: this preview is no longer open. Ask your assistant to show your current program.", button: null });
    expect(c.told).toEqual([]);
    expect((await u.call("program_get", {})).data.program!.revision).toBe(1);
  });

  // ---------- Another version (D-42) ----------

  const lifts = (c: ReturnType<typeof cardOn>) => (c.view.card as PreviewModel).workouts.map((w) => w.rows.map((r) => r.name));
  const another = (c: ReturnType<typeof cardOn>) => c.view.other!.press();
  const draftOf = (result: ToolResult) => (result.structuredContent as { data: { preview_id: string; confirmation_token: string } }).data;

  it("Another version drafts another plan from the same answers, and Activate then activates the plan on the card", async () => {
    const { u, c, result } = await previewed();
    const draft = draftOf(result);
    const before = lifts(c);
    expect(c.view).toMatchObject({ button: { label: "Activate program", inFlight: false }, other: { label: "Another version", inFlight: false } });

    const tap = another(c);
    // One tap at a time, and only the button that was pressed says what it is doing.
    expect(c.view).toMatchObject({ button: { label: "Activate program", inFlight: true }, other: { label: "Drafting…", inFlight: true }, working: true });
    await Promise.all([tap, another(c), press(c)]);
    expect(c.sent("program_activate")).toEqual([]);
    // The card names the draft; what the draft was asked for stays with Lifters Ledger.
    expect(c.sent("program_preview")).toEqual([{ another_version_of: draft.preview_id, operation_id: expect.stringMatching(/^card_[0-9a-f]{32}$/) }]);

    const after = lifts(c);
    expect(after).not.toEqual(before);
    expect(after.map((w) => w.length)).toEqual(before.map((w) => w.length));
    expect((c.view.card as PreviewModel).assumptions.join(" ")).toMatch(/Variation 1 of this plan/);
    expect(c.view).toMatchObject({ banner: null, button: { label: "Activate program" }, other: { label: "Another version" } });
    expect(c.said).toEqual(["Another version of the plan."]);
    expect(c.told).toEqual([{ event: "program_preview_replaced", preview_id: expect.stringMatching(/^prv_/), replaced_preview_id: draft.preview_id, variation: 1 }]);
    expect((c.told[0] as { preview_id: string }).preview_id).not.toBe(draft.preview_id);
    // The assistant is pointed at the card's Activate, never at activating or redrafting the plan itself.
    expect(versionNote({ preview_id: "prv_new", replaced_preview_id: "prv_old", variation: 1 }).content[0].text).toMatch(/don't call program_activate with its token\. The lifter activates the plan they are looking at with the card's own Activate button\./);

    await press(c);
    const active = (await u.call("program_get", {})).data.program!;
    expect(active.templates.map((t) => t.slots.map((s) => s.exercise_name))).toEqual(after);
    expect(c.view).toMatchObject({ card: { tag: "Active" }, button: null, other: null });
  });

  it("the draft the assistant still holds can't be activated once the lifter is looking at another version", async () => {
    const { u, c, result } = await previewed();
    const draft = draftOf(result);
    await another(c);
    const stale = await u.call("program_activate", { preview_id: draft.preview_id, confirmation_token: draft.confirmation_token, expected_active_version_id: null, operation_id: op() });
    expect(stale.error).toMatchObject({ code: "STALE_PREVIEW", message: expect.stringMatching(/a newer draft took its place/) });
    expect((await u.call("program_get", {})).data.program).toBeNull();
    // The host may hand the card the first draft again: it is closed, and the card keeps what it drafted.
    const showing = lifts(c);
    c.card.showResult(result);
    expect(lifts(c)).toEqual(showing);
    expect(c.view).toMatchObject({ button: { label: "Activate program" }, banner: null });
  });

  it("each tap replaces the draft that is showing, and needs nothing from the host but the result", async () => {
    const u = await readyUser();
    const result = await relay(u)("program_preview", { ...P1, operation_id: op() });
    const c = cardOn(relay(u)); // A host that passes neither the tool's name nor its arguments.
    c.card.showResult(result);
    await another(c);
    const second = (c.told[0] as { preview_id: string }).preview_id;
    await another(c);
    expect(c.sent("program_preview").map((a) => a.another_version_of)).toEqual([draftOf(result).preview_id, second]);
    expect(c.told[1]).toMatchObject({ replaced_preview_id: second, variation: 2 });
  });

  it("offers no other version for the lifter's own plan, or for a result that doesn't say which variation it is", async () => {
    const u = await readyUser();
    const mine = cardOn(relay(u));
    mine.card.showResult(await relay(u)("program_preview", { operation_id: op(), plan: { name: "Mine", templates: [{ name: "Day 1", slots: [{ exercise_id: "ex_bb_bench", sets: 3, rep_range: [6, 10] }] }] } }));
    expect(mine.view).toMatchObject({ button: { label: "Activate program" }, other: null });

    // A result from before Lifters Ledger said which variation a draft is.
    const result = await relay(u)("program_preview", { ...P1, operation_id: op() });
    delete (result.structuredContent as { data: { variation?: number } }).data.variation;
    const old = cardOn(relay(u));
    old.card.showResult(result);
    expect(old.view).toMatchObject({ button: { label: "Activate program" }, other: null });
  });

  it("when a plan has no other version the card says so, and the draft can still be activated", async () => {
    const u = await readyUser();
    const c = cardOn(relay(u));
    c.card.showResult(await relay(u)("program_preview", { operation_id: op(), generate: { days_per_week: 3, experience: "intermediate", equipment: ["bodyweight_only"] } }));
    const before = lifts(c);
    await another(c);
    expect(lifts(c)).toEqual(before);
    expect(c.view).toMatchObject({
      banner: null, button: { label: "Activate program" }, other: null,
      card: { fine: "This plan has no other version: with this equipment and these choices, every variation comes out the same." },
    });
    expect(c.told).toEqual([]);
    await press(c);
    expect(c.view).toMatchObject({ card: { tag: "Active" }, button: null });
  });

  it("a draft the assistant replaced in the chat is closed on the card that still shows it: both buttons go", async () => {
    const { u, c, result } = await previewed();
    expect((await u.call("program_preview", { operation_id: op(), another_version_of: draftOf(result).preview_id })).ok).toBe(true);
    await another(c);
    expect(c.view).toMatchObject({ banner: "No other version was drafted: this preview is no longer open. Ask your assistant to show your current program.", button: null, other: null });
    expect(c.told).toEqual([]);
  });

  it("when the answer to Another version is lost, Try again is the same operation and nothing is drafted twice", async () => {
    const u = await readyUser();
    let lose = true;
    const c = cardOn(async (name, args) => {
      const answer = await relay(u)(name, args);
      if (name === "program_preview" && lose) { lose = false; throw new TimeoutError("tools/call", 20_000); }
      return answer;
    });
    const result = await relay(u)("program_preview", { ...P1, operation_id: op() });
    c.card.showResult(result);
    const before = lifts(c);

    await another(c);
    expect(c.view).toMatchObject({ banner: "Couldn't confirm another version was drafted. Try again: it won't draft twice.", button: { label: "Try again" }, other: null });
    expect(lifts(c)).toEqual(before);
    expect(c.told).toEqual([]);

    await press(c);
    const [lost, again] = c.sent("program_preview");
    expect(again).toEqual(lost);
    // The answer comes back without its token (it is shown once), so this version can be read but not agreed to here.
    expect(lifts(c)).not.toEqual(before);
    expect(c.view).toMatchObject({ banner: null, button: null, other: { label: "Another version" }, card: { fine: "This version can't be activated from here. Tap Another version, or ask your assistant to draft it again." } });

    await another(c);
    expect(c.sent("program_preview")[2].another_version_of).toBe((c.told[0] as { preview_id: string }).preview_id);
    expect(c.view).toMatchObject({ button: { label: "Activate program" }, card: { fine: null } });
    expect((await u.call("program_get", {})).data.program).toBeNull();
  });

  it("marks a workout over the minutes the lifter asked for only when the host passes the request", async () => {
    const u = await readyUser();
    const args = { operation_id: op(), generate: { days_per_week: 4, session_minutes: 20, equipment: ["full_commercial_gym"] } };
    const result = await relay(u)("program_preview", args);
    const c = cardOn(relay(u));
    c.card.showResult(result);
    const minutes = () => (c.view.card as PreviewModel).workouts.map((w) => w.over);
    expect(minutes()).toEqual([false, false, false, false]);
    c.card.toolInput(args);
    const estimated = (result.structuredContent as { data: { program: { templates: { estimated_minutes: number }[] } } }).data.program.templates.map((t) => t.estimated_minutes > 20);
    expect(estimated).toContain(true); // Otherwise this test shows nothing.
    expect(minutes()).toEqual(estimated);
  });
});

// ---------- Against a scripted host ----------

const SET = { set_type: "working", reps: 8, load: lb(185) as { value: number; unit: "lb"; basis: string }, rir: null, rpe: null, completed: true, voided: false };
/** A three-set bench workout with `done` sets stored. */
const workout = (version: number, done: number): Session => ({
  id: "ses_1", title: "Upper A", status: "in_progress", version,
  exercises: [{ exercise_occurrence_id: "occ_1", exercise_name: "Bench Press", sets: Array.from({ length: done }, (_, i) => ({ ...SET, ordinal: i + 1 })), prescribed: { sets: 3, rep_range: [6, 10], rir_target: 2, progress: { work_sets_logged: done, sets_prescribed: 3 } } }],
});
const receipt = (version: number, ordinal: number): LoggedData => ({ session_id: "ses_1", version, groups: [{ exercise_occurrence_id: "occ_1", exercise_name: "Bench Press", sets: [{ ...SET, ordinal }] }] });
const ok = (data: unknown): ToolResult => ({ structuredContent: { ok: true, data, warnings: [] } });
const failed = (code: string, message: string): ToolResult => ({ structuredContent: { ok: false, error: { code, message, retryable: false }, warnings: [] } });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("the cards and a host that misbehaves", () => {
  it("an older read of the workout that lands late never rolls the card back", async () => {
    const reads = [deferred<ToolResult>(), deferred<ToolResult>(), deferred<ToolResult>()];
    let read = 0;
    const c = cardOn(async (name) => (name === "workout_history" ? reads[read++].promise : ok(receipt(3, 2))));
    c.card.showResult(ok(receipt(2, 1)));
    reads[0].resolve(ok({ sessions: [workout(2, 1)] }));
    await c.read();
    // The host sends the same tool result again; that read of the workout is slow.
    c.card.showResult(ok(receipt(2, 1)));
    const tap = press(c);
    await tick();
    reads[2].resolve(ok({ sessions: [workout(3, 2)] })); // The read-back after the tap.
    await tap;
    expect(c.view.card).toMatchObject({ groups: [{ progress: { logged: 2 } }] });

    reads[1].resolve(ok({ sessions: [workout(2, 1)] })); // The slow one, from before the tap.
    await c.read();
    const card = c.view.card as SavedModel;
    expect(card.groups[0].progress).toEqual({ logged: 2, prescribed: 3 });
    expect(card.repeat?.args.expected_version).toBe(3);
  });

  it("a workout that started but couldn't be read back is shown as started, and no version is claimed", async () => {
    const c = cardOn(async (name) => {
      if (name === "workout_history") throw new TimeoutError("tools/call", 20_000);
      return ok({ session_id: "ses_1", version: 1, title: "Upper A" });
    });
    c.card.showResult(ok({ open_sessions: [], next: { template_id: "tpl_1", name: "Upper A", exercises: [] } }));
    await press(c);
    expect(c.view).toMatchObject({ card: { kind: "message", title: "Upper A started" }, button: null, banner: null });
    expect(c.told).toEqual([{ event: "workout_started", session_id: "ses_1", version: null, title: "Upper A" }]);
  });

  it("a refusal from Lifters Ledger is shown in its own words and nothing is called saved", async () => {
    const c = cardOn(async (name) => (name === "workout_history" ? ok({ sessions: [workout(2, 1)] }) : failed("INVALID_INPUT", "This workout is finished.")));
    c.card.showResult(ok(receipt(2, 1)));
    await c.read();
    await press(c);
    expect(c.view).toMatchObject({ banner: "The extra set was not saved. This workout is finished.", card: { groups: [{ progress: { logged: 1 } }] } });
    expect(c.said).toEqual([]);
    expect(c.told).toEqual([]);
  });

  it("a yes from Lifters Ledger that isn't a readable receipt leaves the card usable, saying it couldn't be read", async () => {
    let stored = 1;
    const c = cardOn(async (name) => {
      if (name === "workout_history") return ok({ sessions: [workout(stored + 1, stored)] });
      stored = 2; // The save landed; only its answer is unreadable.
      return ok({ saved: true });
    });
    c.card.showResult(ok(receipt(2, 1)));
    await c.read();
    await press(c);
    expect(c.view).toMatchObject({ banner: "Lifters Ledger's answer couldn't be read. Ask your assistant what was saved.", working: false });
    // The count is what the workout now holds, read back; nothing is announced or claimed as saved.
    expect(c.view.card).toMatchObject({ kind: "saved", groups: [{ progress: { logged: 2, prescribed: 3 } }] });
    expect(c.view.button).toMatchObject({ label: "Log 185 lb × 8 again", inFlight: false });
    expect(c.said).toEqual([]);
    expect(c.told).toEqual([]);
  });

  it("says Not saved for a save that failed, Not available for anything else, Couldn't read this for a garbled save, and Cancelled for a cancelled request", () => {
    const error = failed("VERSION_CONFLICT", "This workout was updated in the meantime, so nothing was saved.");
    const save = cardOn(async () => error, { tool: "workout_log_sets" });
    save.card.showResult(error);
    expect(save.view).toMatchObject({ card: { kind: "message", title: "Not saved", body: "This workout was updated in the meantime, so nothing was saved." }, button: null });

    const today = cardOn(async () => error, { tool: "workout_get_next" });
    today.card.showResult(error);
    expect(today.view.card).toMatchObject({ kind: "message", title: "Not available" });
    // A result with nothing readable in it is an error, never an empty card.
    today.card.showResult({ content: [{ type: "text", text: "not json" }] });
    expect(today.view.card).toMatchObject({ kind: "message", title: "Not available", body: "Lifters Ledger's answer couldn't be read." });

    // A save's answer that can't be drawn says so. It is never shown as today's workout or as "No program yet".
    const garbled = cardOn(async () => error, { tool: "workout_log_sets" });
    garbled.card.showResult(ok({ session_id: "ses_1", version: 2, groups: [{ exercise_name: "Bench Press" }] }));
    expect(garbled.view).toMatchObject({ card: { kind: "message", title: "Couldn't read this", body: "Lifters Ledger's answer couldn't be read. Ask your assistant what was saved." }, button: null });

    const cancelled = cardOn(async () => error);
    expect(cancelled.views).toEqual([]); // Nothing is drawn until a result arrives.
    cancelled.card.cancelled();
    expect(cancelled.view.card).toMatchObject({ kind: "message", title: "Cancelled" });
  });

  it("reads a result that arrives as text only, and sends no context update to a host that doesn't take them", async () => {
    const asText = (r: ToolResult): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(r.structuredContent) }] });
    const c = cardOn(async (name) => asText(name === "workout_history" ? ok({ sessions: [workout(3, 2)] }) : ok(receipt(3, 2))), { updates: false });
    c.card.showResult(asText(ok(receipt(2, 1))));
    await c.read();
    await press(c);
    expect(c.view.card).toMatchObject({ kind: "saved", groups: [{ progress: { logged: 2 } }] });
    expect(c.told).toEqual([]);
  });

  it("a later result of another kind replaces the card: nothing of the old card is drawn, and its problem goes with it", async () => {
    const today = ok({ open_sessions: [], next: { template_id: "tpl_1", name: "Upper A", exercises: [] } });
    const correction = ok({ session_id: "ses_1", version: 3, exercise_occurrence_id: "occ_1", set: { ...SET, reps: 9, ordinal: 1, set_id: "set_1", revision: 2 } });
    const c = cardOn(async (name) => {
      if (name === "workout_history") return ok({ sessions: [workout(2, 1)] });
      throw new TimeoutError("tools/call", 20_000);
    });

    // A save, whose extra set is then lost: the saved card with a problem and its way out.
    c.card.showResult(ok(receipt(2, 1)));
    await c.read();
    await press(c);
    expect(c.view).toMatchObject({ card: { kind: "saved", headline: "Set saved" }, banner: "Couldn't confirm the extra set. Try again: it won't save twice.", button: { label: "Try again" } });

    // A correction arrives on the same card: the corrected set is drawn, not the save, and the save's problem is gone.
    c.card.showResult(correction);
    await c.read();
    expect(c.view).toMatchObject({ card: { kind: "saved", headline: "Corrected · revision 2" }, banner: null, button: null });

    // Then today's workout: neither of them, and the button is today's own.
    c.card.showResult(today);
    expect(c.view).toMatchObject({ card: { kind: "list", title: "Upper A" }, banner: null, button: { label: "Start workout" }, reading: false });

    // Then a save again: the saved card, never today's card drawn from a save's answer.
    c.card.showResult(ok(receipt(2, 1)));
    await c.read();
    expect(c.view).toMatchObject({ card: { kind: "saved", headline: "Set saved" }, banner: null, button: { label: "Log 185 lb × 8 again" } });
  });
});

describe("the preview card and a host that misbehaves", () => {
  const PLAN = { preview_id: "prv_1", confirmation_token: "tok_1", expected_active_version_id: null, program: { name: "My plan", days_per_week: 1, templates: [{ name: "Day 1", estimated_minutes: 30, exercises: [] }] } };

  it("an expired preview is refused in a lifter's words, never shown as active, and can't be tapped again", async () => {
    const c = cardOn(async () => failed("STALE_PREVIEW", "That preview expired. Make a new one with program_preview and review it again."));
    c.card.showResult(ok(PLAN));
    await press(c);
    expect(c.view).toMatchObject({ card: { tag: "1 day a week", fine: null }, banner: "Not activated: this preview is no longer open. Ask your assistant to show your current program.", button: null });
    expect(c.said).toEqual([]);
    expect(c.told).toEqual([]);
  });

  it("a preview made against an older program is refused in Lifters Ledger's words, and the button goes", async () => {
    const c = cardOn(async () => failed("VERSION_CONFLICT", "Your active program has changed since this preview was made, so nothing was activated."));
    c.card.showResult(ok(PLAN));
    await press(c);
    expect(c.view).toMatchObject({ banner: "Your active program has changed since this preview was made, so nothing was activated.", button: null });
  });

  it("a refusal that may pass leaves the button, and the next tap is a new operation", async () => {
    let n = 0;
    const c = cardOn(async () => (n++ === 0 ? failed("RATE_LIMITED", "Nothing was saved. This account has reached its limit.") : ok({ program_version_id: "pgv_1", name: "My plan", revision: 1 })));
    c.card.showResult(ok(PLAN));
    await press(c);
    expect(c.view).toMatchObject({ banner: "Not activated. Nothing was saved. This account has reached its limit.", button: { label: "Activate program" } });
    await press(c);
    const [first, second] = c.sent("program_activate");
    expect(second.operation_id).not.toBe(first.operation_id);
    expect(c.view).toMatchObject({ card: { tag: "Active" }, banner: null, button: null });
  });

  it("a yes that isn't a readable receipt is not called active", async () => {
    const c = cardOn(async () => ok({ something: "else" }));
    c.card.showResult(ok(PLAN));
    await press(c);
    expect(c.view).toMatchObject({ card: { tag: "1 day a week" }, banner: "Lifters Ledger's answer couldn't be read. Ask your assistant whether the program is active.", button: null });
    expect(c.told).toEqual([]);
  });

  it("the same preview delivered again keeps what the card learned; a new preview starts fresh", async () => {
    const c = cardOn(async () => ok({ program_version_id: "pgv_1", name: "My plan", revision: 1 }));
    c.card.showResult(ok(PLAN));
    await press(c);
    c.card.showResult(ok(PLAN));
    expect(c.view).toMatchObject({ card: { tag: "Active" }, button: null });
    c.card.showResult(ok({ ...PLAN, preview_id: "prv_2" }));
    expect(c.view).toMatchObject({ card: { tag: "1 day a week" }, button: { label: "Activate program" } });
  });

  it("says No preview yet when the preview was refused, with Lifters Ledger's question", () => {
    const c = cardOn(async () => ok({}), { tool: "program_preview" });
    c.card.showResult(failed("NEEDS_CLARIFICATION", "What equipment can you use?"));
    expect(c.view).toMatchObject({ card: { kind: "message", title: "No preview yet", body: "What equipment can you use?" }, button: null });
  });
});
