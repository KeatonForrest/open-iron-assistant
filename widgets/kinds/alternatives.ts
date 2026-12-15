// The alternatives card (exercise_substitute, D-32): the options with one reason each, and a Swap
// button per option while the exercise is in exactly one open workout.
import { contextNote, isObject, type CardButton, type CardKind, type Envelope, type LiveCard, type Machinery, type Shape } from "../card";

export type AlternativesData = {
  original: { id: string; name: string };
  alternatives: {
    exercise: { id: string; name: string };
    reasons?: string[];
    tradeoffs?: string[];
    history?: { last_date: string } | null;
    /** Alternatives that read exactly the same as this one (D-27): a free choice between them. */
    equivalent_to?: string[];
  }[];
  notices?: { code: string; message: string }[];
  /** The one place this exercise is in an open workout, when there is exactly one. */
  swap_target?: { session_id: string; exercise_occurrence_id: string } | null;
};
export type AlternativesModel = {
  kind: "alternatives";
  title: string;
  /** Lifters Ledger's stop-and-get-checked notice, shown above every alternative. */
  stop: string | null;
  options: { id: string; name: string; why: string | null; tradeoff: string | null; note: string | null; chosen: boolean }[];
  notes: string[];
  /** The notice that weights don't carry over. */
  load: string | null;
  fine: string | null;
};

/**
 * The card for exercise_substitute. Each option gets one reason: the first that not every other
 * option also has, or its first reason when nothing sets it apart. The words are Lifters Ledger's.
 */
export function alternativesModel(data: AlternativesData, state: { swappedTo: string | null }): AlternativesModel {
  const notice = (code: string) => data.notices?.find((n) => n.code === code)?.message ?? null;
  const name = (id: string) => data.alternatives.find((a) => a.exercise.id === id)?.exercise.name;
  return {
    kind: "alternatives",
    title: `Instead of ${data.original.name}`,
    stop: notice("DISCOMFORT_STOP"),
    options: data.alternatives.map((a) => {
      const reasons = a.reasons ?? [];
      const others = data.alternatives.filter((b) => b !== a);
      const apart = others.length ? reasons.find((r) => !others.every((b) => (b.reasons ?? []).includes(r))) : undefined;
      const same = (a.equivalent_to ?? []).map(name).filter((n): n is string => !!n);
      return {
        id: a.exercise.id,
        name: a.exercise.name,
        why: apart ?? reasons[0] ?? null,
        tradeoff: a.tradeoffs?.[0] ?? null,
        note: same.length ? `Same as ${same.join(", ")}: pick either` : a.history ? `Logged before, last ${a.history.last_date}` : null,
        chosen: a.exercise.id === state.swappedTo,
      };
    }),
    notes: (data.notices ?? []).filter((n) => n.code !== "DISCOMFORT_STOP" && n.code !== "LOAD_NOT_TRANSFERRED").map((n) => n.message),
    load: notice("LOAD_NOT_TRANSFERRED"),
    fine: data.swap_target || !data.alternatives.length ? null : "Tell your assistant which one you want.",
  };
}

export type SwappedData = { session_id: string; replaced: { exercise_name: string }; replacement: { exercise_id: string; exercise_name: string } };

const claims = (data: Shape) => !!data && Array.isArray(data.alternatives);
/** Alternatives to an exercise: every option must have a name to show and an id to swap to. */
const readable = (data: Shape): data is AlternativesData => {
  const named = (e: unknown) => isObject(e) && typeof e.id === "string" && typeof e.name === "string";
  return !!data && Array.isArray(data.alternatives) && named(data.original) && data.alternatives.every((a) => isObject(a) && named(a.exercise));
};

function alternativesCard(first: AlternativesData, shared: Machinery): LiveCard<AlternativesModel> {
  const { write, readSession, working, busy, banner, button, tell, announce } = shared;
  /** The alternatives this card shows, the option a tap swapped in, and whether swapping is over. */
  let alternatives = first;
  let swappedTo: string | null = null;
  let swapOver = false;
  let swapping: string | null = null;
  let fine: string | null = null;

  /**
   * One option's Swap button: swap it in for today, through the tool the assistant would call. The
   * card reads the workout first, so a tap still works after the workout moved on in chat, and
   * does nothing to an exercise already swapped or a workout already finished.
   */
  async function swap(replacementId: string) {
    const target = alternatives.swap_target;
    if (!target) return;
    swapping = replacementId;
    // A swap whose answer was lost is sent again exactly as it was, so it cannot swap twice.
    const pending = shared.pending();
    const lostSwap = pending?.name === "workout_swap_exercise" && pending.args.exercise_occurrence_id === target.exercise_occurrence_id && pending.args.replacement_exercise_id === replacementId ? pending.args : null;
    let args: Record<string, unknown> | null = lostSwap;
    if (!args) {
      working("Swapping…");
      const now = await readSession(target.session_id);
      if (!now) {
        banner({ text: "Couldn't read the workout. Check your signal.", action: { label: "Try again", run: () => swap(replacementId) } });
        return;
      }
      const occurrence = now.exercises.find((e) => e.exercise_occurrence_id === target.exercise_occurrence_id);
      if (now.status !== "in_progress" || !occurrence || occurrence.swapped_to) {
        swapOver = true;
        banner({ text: now.status !== "in_progress" ? "Not swapped: this workout is finished." : "Not swapped: this exercise was already swapped. Ask your assistant what's in the workout now." });
        return;
      }
      args = { session_id: now.id, exercise_occurrence_id: target.exercise_occurrence_id, replacement_exercise_id: replacementId, expected_version: now.version };
    }
    const env = (await write("workout_swap_exercise", args, "Swapping…", "Couldn't confirm the swap. Try again: it won't swap twice.", () => swap(replacementId))) as Envelope<SwappedData> | null;
    if (!env) return;
    const receipt = env.ok && env.data && typeof env.data.replaced?.exercise_name === "string" && env.data.replacement?.exercise_id === replacementId ? env.data : null;
    if (receipt) {
      swappedTo = replacementId;
      fine = "Swapped for today. Your program is unchanged.";
      announce(`${receipt.replacement.exercise_name} swapped in for ${receipt.replaced.exercise_name}, for today.`);
      // The version comes from the workout as read back, never from the receipt (a replay carries an old one).
      const fresh = await readSession(target.session_id);
      tell(contextNote("exercise_swapped", { session_id: target.session_id, version: fresh?.version ?? null, replaced: receipt.replaced.exercise_name, replacement: receipt.replacement.exercise_name, replacement_exercise_id: replacementId }));
    } else if (env.ok) {
      swapOver = true;
      banner({ text: "Lifters Ledger's answer couldn't be read. Ask your assistant whether the exercise was swapped." });
    } else {
      // Gone for good: the exercise or workout is no longer there to swap. Anything else may pass on another tap.
      swapOver = env.error?.code === "NOT_FOUND" || env.error?.code === "INVALID_INPUT";
      banner({ text: `Not swapped. ${env.error?.message ?? ""}`.trim() });
    }
  }

  return {
    view() {
      const card = alternativesModel(alternatives, { swappedTo });
      // A way out of a banner (Try again) is the only button while it is offered.
      const wayOut = shared.wayOut();
      const offered = !!alternatives.swap_target && !swapOver && swappedTo === null && !wayOut;
      const choices = card.options.map((o): CardButton | null => (offered ? { ...button("Swap", () => swap(o.id)), label: (swapping === o.id && busy()) || "Swap" } : null));
      return { card: { ...card, fine: fine ?? card.fine }, button: wayOut, choices };
    },
    // Delivered again: the options are offered as they first were.
    again(result) {
      if (!readable(result.data)) return false;
      alternatives = result.data;
      swappedTo = null;
      swapOver = false;
      fine = null;
      banner(null);
      return true;
    },
  };
}

export const alternatives: CardKind<AlternativesModel> = { kind: "alternatives", claims, readable, open: (result, shared) => (readable(result.data) ? alternativesCard(result.data, shared) : null) };
