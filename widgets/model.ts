// The cards, and which of them a tool result belongs to. Each kind of card is one module in
// kinds/: which results are its own, what it holds, what it shows and what its taps do. Pure, no
// DOM, so the decisions (which rows, which words, whether a button is offered and what it would
// save) are tested in CI. controller.ts is the shared machinery around whichever card is showing,
// and cards.ts draws it.
//
// The result shapes a kind reads are written out in its module, narrower than the server's own
// types, because a card may read only these fields and is typechecked without the Worker's types.
// test/widget-cards.test.ts checks every one against the tool's result type (src/mcp/results.ts)
// at compile time, so a renamed field fails `pnpm typecheck` instead of reaching a lifter as a blank.
import { resultOf, type CardKind, type Envelope, type Kind, type MessageModel, type Shape } from "./card";
import { alternatives, type AlternativesModel } from "./kinds/alternatives";
import { corrected } from "./kinds/corrected";
import { finish, type FinishModel } from "./kinds/finish";
import { history, type HistoryModel } from "./kinds/history";
import { preview, type PreviewModel } from "./kinds/preview";
import { saved, type SavedModel } from "./kinds/saved";
import { today, type ListModel } from "./kinds/today";

export { contextNote, operationId, type Envelope, type MessageModel, type Row } from "./card";
export type { Session } from "./workout";
export * from "./kinds/alternatives";
export * from "./kinds/corrected";
export * from "./kinds/finish";
export * from "./kinds/history";
export * from "./kinds/preview";
export * from "./kinds/saved";
export * from "./kinds/today";

/** What a card can show: one of these is drawn. */
export type Model = ListModel | SavedModel | PreviewModel | FinishModel | AlternativesModel | HistoryModel | MessageModel;

/**
 * Every kind of card, in the order a result is offered to them: the first to claim it shows it.
 * Today's card is last and takes whatever is left.
 */
const KINDS: readonly CardKind<Model>[] = [preview, history, alternatives, finish, corrected, saved, today];

/** The kind of card a result's data belongs to. */
export const kindFor = (data: Shape): CardKind<Model> => KINDS.find((kind) => kind.claims(data)) ?? today;

/**
 * Which card a tool result belongs to, read from its shape so it works on any host. A result that
 * carries `groups` is a save's answer; when the saved card couldn't draw it, it is `unreadable`,
 * never mistaken for today's workout.
 */
export function cardFor(envelope: Envelope): Kind | "error" | "unreadable" {
  if (!envelope.ok) return "error";
  const { data } = resultOf(envelope);
  const kind = kindFor(data);
  return kind.readable(data) ? kind.kind : "unreadable";
}
