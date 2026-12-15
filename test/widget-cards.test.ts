// The cards against the real server: the models built from real tool results, and what the two
// buttons send, must be exactly what Lifters Ledger's tools accept. If a tool's output or input
// changes shape, this fails before a lifter taps a dead button.
import { describe, expect, it } from "vitest";
import type { ToolResults } from "../src/mcp/results";
import { operationId, savedModel, todayModel, type ActivatedData, type AlternativesData, type CorrectedData, type FinishData, type HistoryData, type LoggedData, type NextData, type PreviewData, type Session, type SwappedData } from "../widgets/model";
import { lb, lifterMidWorkout, lifterWithProgram, op, working } from "./mcp-client";

// ---------- The shapes the cards read, checked against the server's own types ----------
//
// widgets/model.ts declares the fields a card reads from a tool result. They are written out
// there because the card is typechecked without the Worker's types. This block ties every one of
// them to the tool's result type in src/mcp/results.ts at compile time: if a field the card reads is
// renamed or removed on the server, or its type stops fitting, `pnpm typecheck` fails here and
// names the field.

type Keys<T> = T extends unknown ? keyof T : never;
type At<T, K> = T extends unknown ? (K extends keyof T ? T[K] : never) : never;
/** The fields `Card` reads that `Server` does not return, as readable paths; `never` when there are none. */
type Missing<Card, Server, Path extends string = "result"> =
  [Card] extends [readonly (infer C)[]] ? ([Server] extends [readonly (infer S)[]] ? Missing<C, S, `${Path}[]`> : `${Path} is not a list in the server's result`)
  : string extends keyof Card ? never // a map (any key): nothing to walk, and the last step of Fits checks its values
  : [Card] extends [object] ? { [K in keyof Card & string]-?: K extends Keys<Server> ? Missing<NonNullable<Card[K]>, NonNullable<At<Server, K>>, `${Path}.${K}`> : `${Path}.${K} is not in the server's result` }[keyof Card & string]
  : never;
type Fits<Card, Server> = [Missing<Card, Server>] extends [never] ? ([Server] extends [Card] ? true : "the server's result is not assignable to what the card reads") : Missing<Card, Server>;
type Check<T extends true> = T;

type R = ToolResults;
// Two results are checked as the card is allowed to read them:
// - The finish card is drawn only when the summary is there (cardFor); without it the lifter gets "unreadable".
type Finish = R["workout_complete"] & { summary: NonNullable<R["workout_complete"]["summary"]> };
// - Sets per muscle are a map whose keys are optional on the server. The card lists the keys it is given.
type Week = R["training_summary"]["weeks"][number];
type Summary = Omit<R["training_summary"], "weeks"> & { weeks: (Omit<Week, "direct_sets"> & { direct_sets: Required<Week["direct_sets"]> })[] };
export type CardShapesFitTheServer = [
  Check<Fits<NextData, R["workout_get_next"]>>, // today's card
  Check<Fits<LoggedData, R["workout_log_sets"]>>, // the saved card
  Check<Fits<CorrectedData, R["workout_correct_set"]>>, // the corrected card
  Check<Fits<FinishData, Finish>>, // the finish card
  Check<Fits<AlternativesData, R["exercise_substitute"]>>, // the alternatives card
  Check<Fits<HistoryData, Summary>>, // the history card
  Check<Fits<Omit<PreviewData, "weekly_direct_sets">, R["program_preview"]>>, // the preview card
  // Its weekly sets are a map keyed by muscle, which the field-by-field check can't walk.
  Check<Required<R["program_preview"]["weekly_direct_sets"]> extends NonNullable<PreviewData["weekly_direct_sets"]> ? true : false>,
  // What a tap reads from the tool it calls.
  Check<Fits<{ session_id: string; version: number; title: string }, R["workout_start"]>>, // Start
  Check<Fits<ActivatedData, R["program_activate"]>>, // Activate
  Check<Fits<SwappedData, R["workout_swap_exercise"]>>, // Swap
  Check<Fits<{ sessions: Session[] }, R["workout_history"]>>, // the read-back after a tap
];


describe("cards against the real tools", () => {
  it("today's card starts the workout it shows, and a second tap with the same key starts nothing new", async () => {
    const u = await lifterWithProgram({ days: 4, equipment: ["full_commercial_gym"] });
    const next = await u.call("workout_get_next", {});
    const card = todayModel(next);
    if (card.kind !== "list" || !card.start) throw new Error("expected a Start button");
    expect(card.rows).toHaveLength(next.data.next!.exercises.length);
    // The card's short form of the server's own advice: same reps, same reps in reserve.
    next.data.next!.exercises.forEach((slot, i) => {
      const said = slot.start.message;
      const [, reps, reserve] = /about (\d+) reps with (\d+(?:\.\d+)?) left in reserve/.exec(said)!;
      expect(card.rows[i].note).toBe(`First time: about ${reps} reps with ${reserve} in reserve`);
    });

    const args = { template_id: card.start.templateId, operation_id: operationId() };
    const started = await u.call("workout_start", args);
    expect(started).toMatchObject({ ok: true, data: { title: card.title, version: 1 } });
    const again = await u.call("workout_start", args);
    expect(again.data.session_id).toBe(started.data.session_id);

    // The card then shows the open workout, with no Start button.
    const open = todayModel(await u.call("workout_get_next", {}));
    expect(open).toMatchObject({ kind: "list", title: card.title, tag: "In progress", start: null });
    expect((open as { rows: { figure: string }[] }).rows[0].figure).toMatch(/^0 of \d+$/);
  });

  it("the saved card's button saves one more set with effort unknown, and a retry with the same key saves once", async () => {
    const u = await lifterMidWorkout({ days: 4, equipment: ["full_commercial_gym"] });
    const first = u.exercises[0];
    const receipt = await u.call("workout_log_sets", {
      session_id: u.sessionId,
      expected_version: u.version,
      operation_id: op(),
      groups: [{ exercise_occurrence_id: first.exercise_occurrence_id, sets: [working(8, lb(185))] }],
    });

    const card = savedModel(receipt.data, await u.stored());
    expect(card.groups).toEqual([{ name: first.exercise_name, figure: "185 lb × 8", scope: null, note: null, progress: { logged: 1, prescribed: first.prescribed.sets } }]);
    expect(card.repeat?.label).toBe("Log 185 lb × 8 again");

    // The lifter corrects that set to 195 in chat. A card drawn earlier, once refreshed, copies
    // the set as it is stored now, not as its receipt had it.
    const logged = receipt.data.groups[0].sets[0];
    const fixed = await u.call("workout_correct_set", { session_id: u.sessionId, set_id: logged.set_id, expected_version: receipt.data.version, expected_set_revision: logged.revision, operation_id: op(), patch: { load: lb(195) } });
    expect(fixed.ok, JSON.stringify(fixed.error)).toBe(true);
    const refreshed = savedModel(receipt.data, await u.stored());
    expect(refreshed.groups[0].figure).toBe("195 lb × 8");
    expect(refreshed.repeat?.label).toBe("Log 195 lb × 8 again");

    // The tap. Its answer is lost and the card retries with the same key: one set, same receipt.
    const args = { ...refreshed.repeat!.args, operation_id: operationId() };
    const tap = await u.call("workout_log_sets", args);
    const retry = await u.call("workout_log_sets", args);
    expect(tap.ok).toBe(true);
    expect(retry.data.groups[0].sets[0].set_id).toBe(tap.data.groups[0].sets[0].set_id);

    const after = await u.stored();
    const sets = after.exercises[0].sets;
    expect(sets).toHaveLength(2);
    expect(sets[1]).toMatchObject({ reps: 8, load: { value: 195, unit: "lb", basis: "total_external" }, rir: null, rpe: null });
    expect(savedModel(tap.data, after).groups[0]).toMatchObject({ figure: "195 lb × 8 · 8", progress: { logged: 2 } });

    // The card as first drawn is stale by now: its button is refused, never saved over newer facts.
    const stale = await u.call("workout_log_sets", { ...card.repeat!.args, operation_id: operationId() });
    expect(stale).toMatchObject({ ok: false, error: { code: "VERSION_CONFLICT" } });
    expect((await u.stored()).exercises[0].sets).toHaveLength(2);
  });

  it("shows Lifters Ledger's own count of sets done, which leaves out a set that wasn't completed", async () => {
    const u = await lifterMidWorkout({ days: 4, equipment: ["full_commercial_gym"] });
    const first = u.exercises[0];
    const target = first.prescribed.sets;
    // Every prescribed set is written down, but the last one wasn't completed.
    const sets = Array.from({ length: target }, (_, i) => (i === target - 1 ? { ...working(5, lb(185)), completed: false } : working(8, lb(185))));
    const receipt = await u.call("workout_log_sets", { session_id: u.sessionId, expected_version: 1, operation_id: op(), groups: [{ exercise_occurrence_id: first.exercise_occurrence_id, sets }] });
    const session = await u.stored();
    const server = session.exercises[0].prescribed!.progress.work_sets_logged;
    expect(server).toBe(target - 1);

    const card = savedModel(receipt.data, session);
    expect(card.headline).toBe(`${target} sets saved`);
    expect(card.groups[0].progress).toEqual({ logged: target - 1, prescribed: target });
    expect(card.next).toBeNull(); // The target isn't met, so the card doesn't send the lifter on.
    expect(card.repeat).toBeNull(); // The latest set wasn't completed: nothing to repeat.
    expect((todayModel(await u.call("workout_get_next", {})) as { rows: { figure: string }[] }).rows[0].figure).toBe(`${target - 1} of ${target}`);
  });
});
