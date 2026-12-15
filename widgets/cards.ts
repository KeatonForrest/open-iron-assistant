// The Lifters Ledger cards (MCP Apps): one document for every card. What each kind of card shows
// and does is decided in its module in kinds/ (model.ts lists them), and controller.ts runs
// whichever is showing. This file connects the card to the host and draws the view it is handed.
//
// Text from Lifters Ledger (exercise names, messages) is user data: it only ever reaches the page
// through textContent, never as HTML.
import { createBridge, type HostContext } from "./bridge";
import { createCard, type CardButton, type CardView } from "./controller";
import { applyHostContext, autoResize, windowPort } from "./dom";
import { HISTORY_NO_FIGURE, type AlternativesModel, type FinishModel, type HistoryModel, type ListModel, type PreviewModel, type SavedModel } from "./model";

type Child = Node | string | null | false | undefined;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  for (const child of children) if (child) el.append(child);
  return el;
}
function icon(path: string): SVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  for (const [k, v] of Object.entries({ viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(k, v);
  const p = document.createElementNS(NS, "path");
  p.setAttribute("d", path);
  svg.append(p);
  return svg;
}
const CHECK = "M3 8.5l3.2 3.2L13 4.8";
const WARNING = "M8 2.2l6.2 11H1.8L8 2.2zM8 6.6v3.2M8 11.7v.1";

const root = document.getElementById("card") as HTMLElement;
const live = document.getElementById("live") as HTMLElement;

let fontsApplied = false;
function applyHostFonts(ctx: HostContext) {
  const css = (ctx.styles as { css?: { fonts?: unknown } } | undefined)?.css?.fonts;
  if (typeof css !== "string" || !css || fontsApplied) return;
  fontsApplied = true;
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
}

const bridge = createBridge(windowPort(), { name: "Lifters Ledger", version: "0.1.0" }, {
  onToolInput: (args) => card.toolInput(args),
  onToolResult: (result) => card.showResult(result),
  onToolCancelled: () => card.cancelled(),
  onHostContext: (ctx) => { applyHostContext(ctx); applyHostFonts(ctx); },
});
const card = createCard(bridge, { render: draw, announce: (text) => { live.textContent = text; } });

// ---------- Drawing ----------

function bannerEl(text: string | null): HTMLElement | null {
  if (!text) return null;
  const el = h("p", "banner", icon(WARNING), h("span", "", text));
  el.setAttribute("role", "alert");
  return el;
}
/** The card's own button, and beside it the preview card's quieter one (D-42). */
function actions(b: CardButton | null, other: CardButton | null = null): HTMLElement | null {
  if (!b && !other) return null;
  const make = (button: CardButton | null, kind: "primary" | "") => {
    if (!button) return null;
    const el = h("button", kind, button.label);
    el.type = "button";
    // aria-disabled, not disabled: a disabled button drops keyboard focus to the page. What stops a
    // second tap is the controller: it refuses a press while an action is in flight.
    if (button.inFlight) el.setAttribute("aria-disabled", "true");
    el.addEventListener("click", () => void button.press());
    return el;
  };
  return h("div", "acts", make(b, "primary"), make(other, ""));
}

function drawList(m: ListModel, v: CardView): Child[] {
  return [
    h("div", "", h("div", "head", h("h2", "title", m.title), m.tag && h("span", "tag", m.tag)), m.sub && h("p", "sub", m.sub)),
    h("ol", "rows", ...m.rows.map((r) => h("li", "row", h("span", "name", r.name), h("span", "fig", r.figure), r.note && h("span", "note", r.note)))),
    bannerEl(v.banner),
    actions(v.button),
    m.fine ? h("p", "fine", m.fine) : null,
  ];
}

/** Alternatives to an exercise, each with its own Swap button (D-32). A stop notice comes before any of them. */
function drawAlternatives(m: AlternativesModel, v: CardView): Child[] {
  const stop = m.stop && h("p", "banner", icon(WARNING), h("span", "", m.stop));
  if (stop) stop.setAttribute("role", "alert");
  const pick = (b: CardButton | null | undefined, name: string) => {
    if (!b) return null;
    const el = h("button", "pick", b.label);
    el.type = "button";
    el.setAttribute("aria-label", `${b.label} ${name}`);
    if (b.inFlight) el.setAttribute("aria-disabled", "true");
    el.addEventListener("click", () => void b.press());
    return el;
  };
  return [
    h("h2", "title", m.title),
    stop,
    m.options.length
      ? h("ol", "opts", ...m.options.map((o, i) =>
          h("li", o.chosen ? "opt chosen" : "opt",
            h("div", "opt-text", h("span", "name", o.name), o.why && h("span", "note", o.why), o.tradeoff && h("span", "note", o.tradeoff), o.note && h("span", "note", o.note)),
            o.chosen ? h("span", "tag", icon(CHECK), "Swapped in") : pick(v.choices?.[i], o.name),
          )))
      : null,
    ...m.notes.map((text) => h("p", "sub", text)),
    bannerEl(v.banner),
    actions(v.button),
    m.fine ? h("p", "fine", m.fine) : null,
    m.load ? h("p", "fine", m.load) : null,
  ];
}

/** What training added up to: the server's figures, a best per lift and work sets per muscle by week. No button. */
function drawHistory(m: HistoryModel): Child[] {
  // Each week is a plain bar with its number under it; the tallest bar is the card's largest week.
  const cell = (n: number, max: number) => {
    const bar = h("i", "bar");
    bar.style.height = `${n ? Math.max(1, Math.round((n / max) * 14)) : 0}px`;
    bar.setAttribute("aria-hidden", "true");
    return h("td", n ? "" : "none", bar, String(n));
  };
  const muscles = m.muscles;
  const grid = muscles && h("table", muscles.rows[0] && muscles.rows[0].counts.length > 6 ? "grid dense" : "grid",
    h("caption", "label", muscles.caption),
    h("tbody", "", ...muscles.rows.map((r) => {
      const name = h("th", "", r.name);
      name.scope = "row";
      return h("tr", "", name, ...r.counts.map((n) => cell(n, muscles.max)));
    })));
  return [
    h("div", "", h("div", "head", h("h2", "title", m.title), h("span", "tag", m.tag)), h("p", "sub", m.sub)),
    m.facts.length ? h("ul", "facts", ...m.facts.map((f) => h("li", "", f))) : null,
    m.empty && h("p", "sub", m.empty),
    m.rows.length ? h("div", "", m.rowsTitle && h("h3", "label", m.rowsTitle), h("ol", "rows", ...m.rows.map((r) => h("li", "row", h("span", "name", r.name), h("span", HISTORY_NO_FIGURE.has(r.figure) ? "fig short" : "fig", r.figure), r.note && h("span", "note", r.note))))) : null,
    m.more && h("p", "fine", m.more),
    grid,
  ];
}

/** A finished workout: the outcome, each exercise against its target, the server's warning, what's next. No button. */
function drawFinish(m: FinishModel): Child[] {
  const notice = m.notice && h("p", "banner", icon(WARNING), h("span", "", m.notice));
  return [
    h("div", "", h("div", "head", h("h2", "title", m.title), h("span", "tag", m.tag === "Completed" ? icon(CHECK) : null, m.tag)), h("p", "sub", m.sub)),
    m.rows.length ? h("ol", "rows", ...m.rows.map((r) => h("li", "row", h("span", "name", r.name), h("span", r.short ? "fig short" : "fig", r.figure)))) : null,
    notice,
    m.next && h("p", "fine", m.next),
  ];
}

function drawSaved(m: SavedModel, v: CardView): Child[] {
  const saved = h("span", "saved", icon(CHECK), m.headline);
  return [
    h("div", "head", saved, m.workout && h("span", "tag", m.workout)),
    ...m.groups.map((g) => {
      const pips = g.progress && h("span", "pips", ...Array.from({ length: Math.min(g.progress.prescribed, 12) }, (_, i) => h("i", i < g.progress!.logged ? "on" : "")));
      if (pips) pips.setAttribute("aria-hidden", "true");
      const progress = g.progress ? h("span", "progress", pips, `${g.progress.logged} of ${g.progress.prescribed} sets`) : v.reading ? h("span", "skel s") : null;
      return h("div", "group", h("p", "name", g.name, g.scope && " ", g.scope && h("span", "scope", g.scope)), h("div", "set", h("span", "big", g.figure), progress), g.note && h("p", "note", g.note));
    }),
    m.next && h("div", "next", h("span", "", "Next ", h("b", "", m.next.name)), h("span", "", m.next.target)),
    bannerEl(v.banner),
    actions(v.button),
  ];
}

function drawPreview(m: PreviewModel, v: CardView): Child[] {
  const list = (title: string, items: string[]) => (items.length ? h("div", "more", h("p", "kicker", title), h("ul", "points", ...items.map((text) => h("li", "", text)))) : null);
  return [
    h("div", "", h("div", "head", h("h2", "title", m.title), h("span", "tag", m.tag === "Active" ? icon(CHECK) : null, m.tag)), m.sub && h("p", "sub", m.sub)),
    ...m.workouts.map((w) =>
      h("section", "plan",
        h("div", "plan-head", h("h3", "name", w.name), w.minutes && h("span", w.over ? "mins over" : "mins", w.minutes)),
        h("ol", "slots", ...w.rows.map((r) => h("li", "slot", h("span", "", r.name), h("span", "fig", r.figure)))),
      ),
    ),
    m.weekly.length ? h("div", "more", h("p", "kicker", "Direct sets a week"), h("p", "weekly", ...m.weekly.flatMap((w, i) => [i ? " · " : null, h("span", "pair", `${w.name} `, h("b", "", String(w.sets)))]))) : null,
    list("Worth knowing", m.warnings),
    list("Assumed", m.assumptions),
    m.label && h("p", "fine", m.label),
    bannerEl(v.banner),
    actions(v.button, v.other),
    m.fine ? h("p", "fine", m.fine) : null,
  ];
}

/** Until the first view arrives, the skeleton in cards.html stays. */
function draw(v: CardView) {
  const m = v.card;
  const children: Child[] =
    m.kind === "saved" ? drawSaved(m, v) : m.kind === "list" ? drawList(m, v) : m.kind === "preview" ? drawPreview(m, v) : m.kind === "finish" ? drawFinish(m) : m.kind === "history" ? drawHistory(m) : m.kind === "alternatives" ? drawAlternatives(m, v) : [h("h2", "title", m.title), h("p", "sub", m.body), bannerEl(v.banner)];
  // Redrawing replaces the button a keyboard user was on. Focus goes to the new button, or to the
  // card itself when the button is gone (the exercise is done), never back to the top of the page.
  const hadFocus = document.activeElement instanceof HTMLButtonElement && root.contains(document.activeElement);
  root.replaceChildren(...(children.filter(Boolean) as Node[]));
  if (hadFocus) (root.querySelector("button") ?? root).focus();
  root.setAttribute("aria-busy", String(v.working));
}

await bridge.connect();
autoResize(bridge);
