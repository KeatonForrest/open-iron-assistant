#!/usr/bin/env node
// Widget test host (dev only; not shipped, not in `pnpm check`). Renders an MCP Apps widget in
// headless Chromium inside the SDK's reference host (AppBridge), feeds it a fixture, optionally
// clicks through it, saves a PNG and prints, as JSON lines, everything the widget sent.
// Usage and fixture format: scripts/widget-host/README.md.
import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import { buildWidgetHtml } from "../build-widgets.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const { values: o } = parseArgs({
  options: {
    widget: { type: "string" },
    html: { type: "string" },
    fixture: { type: "string" },
    theme: { type: "string", default: "light" },
    width: { type: "string", default: "390" },
    vars: { type: "string" },
    click: { type: "string", multiple: true, default: [] },
    wait: { type: "string", multiple: true, default: [] },
    settle: { type: "string", default: "400" },
    out: { type: "string" },
  },
});
const usage = "usage: run.mjs (--widget <name> | --html <file>) --fixture <file.json> --out <file.png> [--theme light|dark] [--width 390] [--vars <file.json>] [--click <selector> | --click 'key:<Key> <selector>' [--wait <ms>]]... [--settle <ms>]";
if (!(o.widget || o.html) || !o.fixture || !o.out || !["light", "dark"].includes(o.theme)) {
  console.error(usage);
  process.exit(2);
}
const emit = (event) => console.log(JSON.stringify(event));

// The shapes tool() returns (src/mcp/tool.ts): the envelope as structuredContent and as one text block.
const fromEnvelope = (env) => ({ content: [{ type: "text", text: JSON.stringify(env) }], structuredContent: env, isError: !env.ok });
const toResult = (r) => (r && "envelope" in r ? { ...r, result: fromEnvelope(r.envelope) } : r);

const rawFixture = JSON.parse(await readFile(o.fixture, "utf8"));
const fixture = {
  ...rawFixture,
  toolResult: rawFixture.toolResult && ("envelope" in rawFixture.toolResult ? fromEnvelope(rawFixture.toolResult.envelope) : rawFixture.toolResult),
  toolCalls: Object.fromEntries(Object.entries(rawFixture.toolCalls ?? {}).map(([name, replies]) => [name, replies.map(toResult)])),
};

// Roughly Claude's palette, so the widget's host variables are exercised; --vars overrides.
const THEME_VARS = {
  light: { "--color-background-primary": "#ffffff", "--color-background-secondary": "#f5f4ef", "--color-text-primary": "#141413", "--color-text-secondary": "#5e5d59", "--color-border-primary": "#dedcd1", "--font-sans": "system-ui, sans-serif" },
  dark: { "--color-background-primary": "#262624", "--color-background-secondary": "#1f1e1d", "--color-text-primary": "#faf9f5", "--color-text-secondary": "#c2c0b6", "--color-border-primary": "#3e3e38", "--font-sans": "system-ui, sans-serif" },
};
const variables = { ...THEME_VARS[o.theme], ...(o.vars ? JSON.parse(await readFile(o.vars, "utf8")) : {}) };
const width = Number(o.width);
const config = {
  html: o.html ? await readFile(o.html, "utf8") : await buildWidgetHtml(o.widget),
  fixture,
  availableDisplayModes: ["inline", "fullscreen"],
  hostContext: { theme: o.theme, styles: { variables }, displayMode: "inline", availableDisplayModes: ["inline", "fullscreen"], platform: "mobile", containerDimensions: { width, maxHeight: 2000 }, locale: "en-US", ...(fixture.hostContext ?? {}) },
};

const hostJs = (await build({ entryPoints: [join(here, "host-page.mjs")], bundle: true, format: "esm", write: false, minify: true })).outputFiles[0].text;
const safe = (s) => s.replaceAll("<", "\\u003c");
const page_html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0}</style></head><body>
<script>window.__HOST_CONFIG = ${safe(JSON.stringify(config))};</script>
<script type="module">${hostJs.replaceAll("</script", "<\\/script")}</script></body></html>`;

const browser = await chromium.launch({ args: ["--no-sandbox"] });
let failed = false;
try {
  const page = await browser.newPage({ viewport: { width, height: 100 }, deviceScaleFactor: 2, colorScheme: o.theme });
  const networkRequests = [], consoleErrors = [];
  page.on("request", (r) => {
    if (!/^(about|data|blob):/.test(r.url())) networkRequests.push(r.url()), emit({ type: "network-request", url: r.url() });
  });
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()), emit({ type: "console-error", text: m.text() }); });
  page.on("pageerror", (e) => (consoleErrors.push(String(e)), emit({ type: "page-error", text: String(e) })));
  await page.exposeFunction("hostLog", (event) => emit(event));
  await page.setContent(page_html);
  await page.waitForFunction(() => window.__hostReady === true, null, { timeout: 15_000 });
  await page.waitForTimeout(Number(o.settle));
  const frame = page.frameLocator("iframe");
  const shown = async () => emit({ type: "widget-text", text: (await frame.locator("body").innerText()).replace(/\s+/g, " ").trim().slice(0, 300) });
  await shown();
  // Where keyboard focus is inside the widget, so a redraw that drops it shows up.
  const focus = async () => emit({ type: "focus", element: await frame.locator(":root").evaluate(() => {
    const a = document.activeElement;
    if (!a || a === document.body) return "body (focus lost)";
    const text = (a.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
    return `${a.tagName.toLowerCase()}${a.id ? "#" + a.id : ""}${text ? ` "${text}"` : ""}${a.disabled ? " (disabled)" : ""}`;
  }) });
  for (const [i, step] of o.click.entries()) {
    // "key:<Key> <selector>" focuses the element and presses the key, as a keyboard user would.
    const key = /^key:(\S+)\s+(.+)$/.exec(step);
    emit({ type: key ? "key" : "click", ...(key ? { key: key[1], selector: key[2] } : { selector: step }) });
    if (key) {
      await frame.locator(key[2]).first().focus({ timeout: 5_000 });
      await page.keyboard.press(key[1]);
    } else await frame.locator(step).first().click({ timeout: 5_000 });
    await page.waitForTimeout(Number(o.wait[i] ?? 500));
    await shown();
    await focus();
  }
  await page.screenshot({ path: o.out, fullPage: true });
  emit({ type: "done", out: o.out, networkRequests: networkRequests.length, consoleErrors: consoleErrors.length });
} catch (err) {
  failed = true;
  emit({ type: "host-error", message: err instanceof Error ? err.message.split("\n")[0] : String(err) });
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
