# Widget test host (dev only)

Renders a Lifters Ledger MCP Apps widget in headless Chromium, inside the SDK's reference host
(`AppBridge` from `@modelcontextprotocol/ext-apps`). It feeds the widget a fixture, can click
through it, saves a PNG and prints, as JSON lines, everything the widget sent. It is not shipped
in the Worker and `pnpm check` does not run it.

It needs Playwright's headless Chromium. Point `PLAYWRIGHT_BROWSERS_PATH` at a folder that holds
the build matching `playwright-core` in package.json, or install one with
`pnpm exec playwright-core install chromium-headless-shell`.

```sh
node scripts/widget-host/run.mjs --widget cards \
  --fixture scripts/widget-host/fixtures/saved.json \
  --theme dark --width 390 --click "button.primary" --out /tmp/saved-dark.png
```

| Option | Meaning |
| - | - |
| `--widget <name>` | Build `widgets/<name>.ts` into `widgets/<name>.html`, as the Worker does |
| `--html <file>` | Or use a ready, self-contained HTML file |
| `--fixture <file>` | Tool input, tool result and canned `tools/call` replies (below) |
| `--out <file.png>` | Screenshot of the whole host page |
| `--theme light\|dark` | Host theme and `prefers-color-scheme` (default light) |
| `--width <px>` | Viewport and container width (default 390) |
| `--vars <file.json>` | Host style variables, merged over a Claude-like default palette |
| `--click <selector>` | Click the first match inside the widget; repeat for a sequence |
| `--wait <ms>` | Wait after the click in the same position (default 500) |
| `--settle <ms>` | Wait after the tool result, before clicks and the screenshot (default 400) |

## Fixture

```json
{
  "toolInput": {},
  "toolResult": { "envelope": { "ok": true, "data": { "next": { "name": "Upper A" } }, "warnings": [] } },
  "toolCalls": {
    "workout_log_sets": [
      { "envelope": { "ok": false, "error": { "code": "VERSION_CONFLICT", "message": "…", "retryable": false }, "warnings": [] } },
      { "error": { "code": -32000, "message": "network down" } },
      { "hang": true },
      { "delayMs": 3000, "envelope": { "ok": true, "data": { "session_id": "ses_1", "version": 2 }, "warnings": [] } }
    ]
  },
  "modelContext": "accept",
  "hostContext": {}
}
```

- `envelope` is the Lifters Ledger envelope; the host wraps it the way `tool()` does (one text block
  holding the JSON, the same object as `structuredContent`, `isError` when `ok` is false). Use
  `result` instead to give a raw `CallToolResult`. Leave `toolResult` out to see the loading state.
- `toolCalls` replies are used in order, per tool name: `envelope`/`result` answers, `error` fails
  the call at the transport (the widget gets a JSON-RPC error), `hang` never answers (the widget's
  20 s timeout must fire), and `delayMs` delays any of them. A call with no reply left fails.
- `modelContext: "refuse"` makes the host reject `ui/update-model-context`.
- `resendToolResultAfterMs: [ms, …]` sends the tool result again that many ms after the first,
  as a host may on re-render. The output shows a `resend-tool-result` line for each.
- `hostContext` is merged over the default host context (theme, style variables, inline display,
  mobile platform, container width).

## Output

One JSON object per line on stdout: `initialized`, `tools/call` (name, arguments, which reply),
`update-model-context`, `request-display-mode`, `size-changed` (the host resizes the iframe to it,
like an inline host), `widget-text` (the widget's visible text after loading and after each click),
`click`, `network-request`, `console-error`, `page-error`, then `done` with counts. It exits 1 with
`host-error` if the widget never finishes the handshake or a click target is missing, 2 on bad usage.

The host loads the widget with `srcdoc` in an `allow-scripts` sandbox. Claude also puts a
separate-origin sandbox proxy in between, so check the real client before relying on origin
behaviour.

## Keyboard

`--click "key:Enter button"` focuses the first match and presses the key instead of clicking, as
a keyboard user would. After every step the host prints a `focus` line naming the focused element
inside the widget, or `body (focus lost)` when a redraw dropped it.

A plain `--click` waits until its target is enabled (Playwright's actionability check), and that
includes `aria-disabled`, so it can't test a tap on a busy button. Use `key:` steps for double taps.
