// One sweep over every tool that has a card. For each: a real result draws the card it should, and
// every fixture the card is drawn from for screenshots (scripts/widget-host/fixtures) is a result
// that tool could really return. The fixtures are JSON, so `pnpm typecheck` reads their fields from
// the files: a field the server renamed or dropped fails there and is named.
import { describe, expect, it } from "vitest";
import type { ToolName, ToolResults } from "../src/mcp/results";
import { cardFor } from "../widgets/model";
import { lb, lifterMidWorkout, op, readyUser, working, type Envelope } from "./mcp-client";
import alternatives from "../scripts/widget-host/fixtures/alternatives.json";
import alternativesDiscomfort from "../scripts/widget-host/fixtures/alternatives-discomfort.json";
import corrected from "../scripts/widget-host/fixtures/corrected.json";
import finish from "../scripts/widget-host/fixtures/finish.json";
import finishPartial from "../scripts/widget-host/fixtures/finish-partial.json";
import finishShort from "../scripts/widget-host/fixtures/finish-short.json";
import history from "../scripts/widget-host/fixtures/history.json";
import historyOneLift from "../scripts/widget-host/fixtures/history-one-lift.json";
import preview from "../scripts/widget-host/fixtures/preview.json";
import previewActivateFails from "../scripts/widget-host/fixtures/preview-activate-fails.json";
import previewExpired from "../scripts/widget-host/fixtures/preview-expired.json";
import previewReplace from "../scripts/widget-host/fixtures/preview-replace.json";
import previewWarnings from "../scripts/widget-host/fixtures/preview-warnings.json";
import saved from "../scripts/widget-host/fixtures/saved.json";
import savedFailures from "../scripts/widget-host/fixtures/saved-failures.json";
import savedMulti from "../scripts/widget-host/fixtures/saved-multi.json";
import savedSlow from "../scripts/widget-host/fixtures/saved-slow.json";
import savedSlowRead from "../scripts/widget-host/fixtures/saved-slow-read.json";
import today from "../scripts/widget-host/fixtures/today.json";
import todayNoProgram from "../scripts/widget-host/fixtures/today-no-program.json";
import todayOpen from "../scripts/widget-host/fixtures/today-open.json";
import todaySetup from "../scripts/widget-host/fixtures/today-setup.json";
import todaySetupNew from "../scripts/widget-host/fixtures/today-setup-new.json";
import todaySlowRead from "../scripts/widget-host/fixtures/today-slow-read.json";
import todayStartFails from "../scripts/widget-host/fixtures/today-start-fails.json";
import todayStated from "../scripts/widget-host/fixtures/today-stated.json";

/** Every tool with a card: the card its result draws, and its fixtures. A tool given a card without a row here fails the first test. */
const CARDS = {
  workout_get_next: { card: "today", fixtures: { today, todayNoProgram, todayOpen, todaySetup, todaySetupNew, todaySlowRead, todayStartFails, todayStated } },
  workout_log_sets: { card: "saved", fixtures: { saved, savedFailures, savedMulti, savedSlow, savedSlowRead } },
  workout_correct_set: { card: "corrected", fixtures: { corrected } },
  workout_complete: { card: "finish", fixtures: { finish, finishPartial, finishShort } },
  exercise_substitute: { card: "alternatives", fixtures: { alternatives, alternativesDiscomfort } },
  training_summary: { card: "history", fixtures: { history, historyOneLift } },
  program_preview: { card: "preview", fixtures: { preview, previewActivateFails, previewExpired, previewReplace, previewWarnings } },
} satisfies { [N in ToolName]?: { card: ReturnType<typeof cardFor>; fixtures: Record<string, Fixture> } };
type CardTool = keyof typeof CARDS;
/** Fixtures that are no tool's result: the card before its result arrives, and a failed save. */
const NOT_RESULTS = ["loading", "not-saved"];

// ---------- The fixtures' fields, checked against the result types ----------

type Fixture = { toolResult: { envelope: { ok: boolean; data: unknown } }; toolCalls?: Record<string, unknown> };
type Keys<T> = T extends unknown ? keyof T : never;
type At<T, K> = T extends unknown ? (K extends keyof T ? T[K] : never) : never;
/** The fields of `Fixture` that `Server` never returns, as readable paths; `never` when there are none. Values are the tests' job. */
type Stray<Fixture, Server, Path extends string> =
  Fixture extends readonly (infer F)[] ? (NonNullable<Server> extends readonly (infer S)[] ? Stray<F, S, `${Path}[]`> : `${Path} is not a list in the tool's result`)
  : Fixture extends object ? { [K in keyof Fixture & string]: K extends Keys<NonNullable<Server>> ? Stray<Fixture[K], At<NonNullable<Server>, K>, `${Path}.${K}`> : `${Path}.${K} is not in the tool's result` }[keyof Fixture & string]
  : never;
/** What a button's tool answered in a fixture: one answer or several in turn, and a failure has no data. */
type Answered<V> = V extends readonly (infer E)[] ? Answered<E> : V extends { envelope: { data: infer D } } ? D : never;
type StrayInCalls<F, Name extends string> = F extends { toolCalls: infer Calls } ? { [T in keyof Calls & ToolName]: Stray<Answered<Calls[T]>, ToolResults[T], `${Name}: ${T}`> }[keyof Calls & ToolName] : never;
type StrayFields = {
  [N in CardTool]: {
    [Name in keyof (typeof CARDS)[N]["fixtures"] & string]:
      | Stray<At<At<At<(typeof CARDS)[N]["fixtures"][Name], "toolResult">, "envelope">, "data">, ToolResults[N], `${Name}: ${N}`>
      | StrayInCalls<(typeof CARDS)[N]["fixtures"][Name], Name>;
  }[keyof (typeof CARDS)[N]["fixtures"] & string];
}[CardTool];
type Check<T extends true> = T;
export type FixturesAreRealResults = Check<[StrayFields] extends [never] ? true : StrayFields>;

describe("every tool with a card", () => {
  it("has a row in this sweep, and every fixture file is listed in it", async () => {
    const u = await readyUser();
    const withCard = (await u.client.listTools()).tools.filter((t) => (t._meta as { ui?: { resourceUri?: string } } | undefined)?.ui?.resourceUri).map((t) => t.name);
    expect(withCard.sort()).toEqual(Object.keys(CARDS).sort());

    const files = Object.keys(import.meta.glob("../scripts/widget-host/fixtures/*.json", { query: "?raw", import: "default", eager: true })).map((path) => path.split("/").pop()!.replace(".json", ""));
    const listed = Object.values(CARDS).flatMap((c) => Object.keys(c.fixtures)).map((name) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`));
    expect(files.length).toBeGreaterThan(0);
    expect([...listed, ...NOT_RESULTS].sort()).toEqual(files.sort());
  });

  it("draws the card it should from a real result", async () => {
    const u = await lifterMidWorkout({ days: 4, equipment: ["full_commercial_gym"] });
    const { sessionId: session_id } = u;
    const first = u.exercises[0];
    const next = await u.call("workout_get_next", {});
    const preview = await u.call("program_preview", { operation_id: op(), generate: { days_per_week: 3 } });
    const logged = await u.call("workout_log_sets", { session_id, expected_version: u.version, operation_id: op(), groups: [{ exercise_occurrence_id: first.exercise_occurrence_id, sets: [working(8, lb(185))] }] });
    const set = logged.data.groups[0].sets[0];
    const corrected = await u.call("workout_correct_set", { session_id, set_id: set.set_id, expected_version: logged.data.version, expected_set_revision: set.revision, operation_id: op(), patch: { reps: 7 } });
    const alternatives = await u.call("exercise_substitute", { exercise_id: first.exercise_id, reason: "preference" });
    const finished = await u.call("workout_complete", { session_id, expected_version: corrected.data.version, operation_id: op(), outcome: "partial" });
    const summary = await u.call("training_summary", {});

    // The typed calls: each of these is the mapping's type for its tool, or this does not compile.
    const real = {
      workout_get_next: next,
      workout_log_sets: logged,
      workout_correct_set: corrected,
      workout_complete: finished,
      exercise_substitute: alternatives,
      training_summary: summary,
      program_preview: preview,
    } satisfies { [N in CardTool]: Envelope<ToolResults[N]> };
    for (const tool of Object.keys(CARDS) as CardTool[]) {
      expect(real[tool].ok, `${tool}: ${JSON.stringify(real[tool].error)}`).toBe(true);
      expect(cardFor(real[tool]), tool).toBe(CARDS[tool].card);
    }
  });

  it("draws the same card from each of its fixtures", () => {
    for (const tool of Object.keys(CARDS) as CardTool[])
      for (const [name, fixture] of Object.entries(CARDS[tool].fixtures)) expect(cardFor((fixture as Fixture).toolResult.envelope), name).toBe(CARDS[tool].card);
  });
});
