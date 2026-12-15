// The shared machinery around whichever Lifters Ledger card is showing: one tap at a time, a
// write retried as the same operation, the workout read back, the assistant told. What each kind
// of card holds, shows and does on a tap is its own module in kinds/. No DOM here: cards.ts draws
// the CardView this hands it, and the tests press the same buttons a lifter does. Every write goes
// through the same checked tools the assistant uses, with an operation_id per tap so a retry can
// never save twice.
import type { Bridge, ToolResult } from "./bridge";
import { operationId, resultOf, still, UNREADABLE, type Banner, type CardButton, type CardKind, type Envelope, type LiveCard, type Machinery, type MessageModel, type Note, type Pending } from "./card";
import { cardFor, kindFor, type Model } from "./model";
import type { Session } from "./workout";

export type { CardButton } from "./card";

/** What a card needs from the host. bridge.ts provides it in the browser; tests script it. */
export type Host = Pick<Bridge, "callTool" | "updateModelContext" | "hostCapabilities" | "hostContext">;

export type CardView = {
  card: Model;
  /** A problem the lifter must see. The card never says saved while one is about a write. */
  banner: string | null;
  /** At most one button: the way out of the banner if it has one, otherwise the card's own. */
  button: CardButton | null;
  /** The alternatives card only (D-32, the first exception): a Swap button per option, in order; null where none is offered. */
  choices?: (CardButton | null)[];
  /** The preview card only (D-42, the second exception): a quieter button beside the card's own. */
  other?: CardButton | null;
  /** The workout behind a saved card is still being read for the first time. */
  reading: boolean;
  /** Something is in progress (a tap or that first read). */
  working: boolean;
};
export type Output = {
  /** Called with the whole card every time it changes. */
  render(view: CardView): void;
  /** A change said aloud for screen readers; sighted lifters see it on the card. */
  announce(text: string): void;
};

/**
 * One action at a time. A tap is refused (run resolves false) while an earlier one is still in
 * flight, and "in flight" lasts until the whole action has finished, read-back included.
 */
function singleFlight() {
  let running = false;
  return {
    get running() {
      return running;
    },
    async run(action: () => Promise<void>): Promise<boolean> {
      if (running) return false;
      running = true;
      try {
        await action();
      } finally {
        running = false;
      }
      return true;
    },
  };
}

function envelopeOf(result: ToolResult): Envelope {
  if (result.structuredContent && typeof result.structuredContent === "object") return result.structuredContent as Envelope;
  const first = result.content?.[0] as { type?: string; text?: string } | undefined;
  try {
    if (first?.type === "text" && first.text) return JSON.parse(first.text) as Envelope;
  } catch { /* fall through */ }
  return { ok: false, error: { code: "INTERNAL_ERROR", message: "Lifters Ledger's answer couldn't be read." } };
}

/** The title of the card for a refused call, by the tool that was called. */
const NOT_DONE: Record<string, string> = { workout_log_sets: "Not saved", program_preview: "No preview yet", workout_complete: "Not finished", workout_correct_set: "Not corrected", exercise_substitute: "No alternatives", training_summary: "No summary" };

export function createCard(host: Host, out: Output) {
  /**
   * The card that is showing, as one value: `of` is its kind (null for a plain message). A result
   * of another kind replaces it whole, so nothing of the old card is drawn.
   */
  let live: { of: CardKind<Model> | null; card: LiveCard<Model> } | null = null;
  /** What the running tap is doing ("Saving…"), shown on its button. */
  let busy: string | null = null;
  let banner: Banner = null;
  /** The arguments the assistant called the tool with. */
  let input: unknown = null;
  /** A write whose outcome is unknown. Retried with the same operation_id and arguments, so it converges. */
  let pending: Pending | null = null;
  const flight = singleFlight();

  // ---------- Talking to Lifters Ledger through the host ----------

  const call = async (name: string, args: Record<string, unknown>) => envelopeOf(await host.callTool(name, args));

  async function readSession(id: string): Promise<Session | null> {
    try {
      const env = (await call("workout_history", { session_id: id, limit: 1 })) as Envelope<{ sessions: Session[] }>;
      return env.ok ? (env.data?.sessions.find((s) => s.id === id) ?? null) : null;
    } catch {
      return null;
    }
  }

  function tell(note: Note) {
    // Best-effort: a host that doesn't take context updates leaves the assistant to read again,
    // and a stale version is refused by Lifters Ledger, never saved wrongly.
    if (!host.hostCapabilities.updateModelContext) return;
    void host.updateModelContext(note).catch(() => {});
  }

  // ---------- What the card shows ----------

  function view(): CardView | null {
    if (!live) return null; // Still waiting for the tool result.
    const { reading = false, ...shown } = live.card.view();
    return { ...shown, banner: banner?.text ?? null, reading, working: flight.running || reading };
  }
  function draw() {
    const now = view();
    if (now) out.render(now);
  }

  // ---------- The buttons ----------

  /**
   * Every button goes through here. One action runs at a time, and it counts as running until it
   * has fully finished (the read-back after a save included), so a second tap in that window sends
   * nothing. The card is redrawn once, when the action is over.
   */
  const tap = (action: () => Promise<void>): Promise<void> =>
    flight.run(action).then(
      (ran) => { if (ran) { busy = null; draw(); } },
      () => { busy = null; banner = { text: "Something went wrong on this card. Ask your assistant what was saved." }; draw(); },
    );

  const button = (label: string, run: () => Promise<void>): CardButton => ({ label: busy ?? label, inFlight: flight.running, press: () => tap(run) });

  /** Run a write once per tap; if its outcome is unknown, the same operation is offered again. */
  async function write(name: string, args: Record<string, unknown>, working: string, lost: string, retry: () => Promise<void>): Promise<Envelope | null> {
    try {
      // A pending write is resent only for the same action: the same tool with the same arguments.
      // Anything else (the card now shows another preview, another workout) is a new operation.
      const same = pending && pending.name === name && JSON.stringify({ ...pending.args, operation_id: undefined }) === JSON.stringify({ ...args, operation_id: undefined });
      if (!pending || !same) pending = { name, args: { ...args, operation_id: operationId() } };
      const attempt = pending;
      busy = working;
      banner = null;
      draw();
      const env = await call(attempt.name, attempt.args);
      pending = null;
      return env;
    } catch {
      // Timed out, refused by the host, or failed before sending: the outcome is unknown, so the card
      // never says saved. The retry reuses the pending operation_id, so it cannot save twice.
      banner = { text: lost, action: { label: "Try again", run: retry } };
      return null;
    }
  }

  /** What a card's own module is handed (kinds/). */
  const shared: Machinery = {
    readSession,
    write,
    pending: () => pending,
    working(label) {
      busy = label;
      banner = null;
      draw();
    },
    busy: () => busy,
    banner(problem) {
      banner = problem;
    },
    wayOut: () => (banner?.action ? button(banner.action.label, banner.action.run) : null),
    button,
    tell,
    announce: (text) => out.announce(text),
    redraw: draw,
    toolInput: () => input,
    cardFor,
  };

  // ---------- What the host delivers ----------

  /** A card takes the place of whatever was showing, and starts with no problem to report. */
  function show(card: LiveCard<Model>, of: CardKind<Model> | null = null) {
    banner = null;
    live = { of, card };
    draw();
  }
  const message = (title: string, body: string) => show(still<MessageModel>({ kind: "message", title, body }));

  return {
    /** The host delivered the tool result this card was opened for (it may deliver it again). */
    showResult(result: ToolResult) {
      const envelope = envelopeOf(result);
      if (!envelope.ok) {
        const tool = (host.hostContext.toolInfo as { tool?: { name?: string } } | undefined)?.tool?.name;
        return message(NOT_DONE[tool ?? ""] ?? "Not available", envelope.error?.message ?? "Lifters Ledger returned an error.");
      }
      const answer = resultOf(envelope);
      const kind = kindFor(answer.data);
      // Delivered again to the card that is showing: it takes the result and keeps what it has learned.
      if (live?.of === kind && live.card.again?.(answer)) return draw();
      const card = kind.open(answer, shared);
      if (card) show(card, kind);
      else message("Couldn't read this", UNREADABLE);
    },
    /** The arguments the assistant called the tool with. The preview card reads the session length asked for. */
    toolInput(args: unknown) {
      input = args;
      draw();
    },
    /** The request was cancelled before Lifters Ledger answered. */
    cancelled() {
      message("Cancelled", "This request was cancelled before Lifters Ledger answered.");
    },
  };
}
