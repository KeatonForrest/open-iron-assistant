// Browser glue for bridge.ts: the window's port to the host, host theming and auto-resize.
// Mirrors what ext-apps' App does (PostMessageTransport, applyDocumentTheme,
// applyHostStyleVariables, setupSizeChangedNotifications).
import { parentPort, styleVariables, type Bridge, type HostContext, type Port } from "./bridge";

/** The card's channel to its host: see parentPort in bridge.ts for what it lets through. */
export const windowPort = (): Port => parentPort(window);

export function applyHostContext(ctx: HostContext) {
  const root = document.documentElement;
  if (ctx.theme) {
    root.setAttribute("data-theme", ctx.theme);
    root.style.colorScheme = ctx.theme;
  }
  for (const [name, value] of styleVariables(ctx)) root.style.setProperty(name, value);
}

/** Report the document's size whenever it changes, so inline hosts fit the iframe to the card. */
export function autoResize(bridge: Bridge) {
  let queued = false, lastW = 0, lastH = 0;
  const measure = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const root = document.documentElement, prev = root.style.height;
      root.style.height = "max-content";
      const h = Math.ceil(root.getBoundingClientRect().height);
      root.style.height = prev;
      const w = Math.ceil(window.innerWidth);
      if (w !== lastW || h !== lastH) bridge.sendSizeChanged((lastW = w), (lastH = h));
    });
  };
  measure();
  const observer = new ResizeObserver(measure);
  observer.observe(document.documentElement);
  observer.observe(document.body);
}
