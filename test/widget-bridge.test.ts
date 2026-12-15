// Conformance of the hand-written MCP Apps View client (widgets/bridge.ts) against the reference
// host: ext-apps' own AppBridge, connected through an in-memory message pair. If the SDK's host
// accepts our handshake and its notifications reach us, a spec-following host will too.
import { AppBridge, type McpUiStyles } from "@modelcontextprotocol/ext-apps/app-bridge";
import { describe, expect, it, vi } from "vitest";
import { createBridge, HostError, parentPort, PROTOCOL_VERSION, styleVariables, TimeoutError, TOOL_CALL_TIMEOUT_MS, type BridgeOptions, type Frame, type Handlers, type ToolResult } from "../widgets/bridge";

type Msg = Record<string, unknown>;
const tick = () => new Promise((r) => setTimeout(r, 0));

/** A host-side MCP Transport and a View-side Port that deliver to each other asynchronously. */
function pair() {
  let toView: ((m: unknown) => void) | undefined;
  const sentByView: Msg[] = [];
  const hostTransport = {
    onmessage: undefined as ((m: Msg) => void) | undefined,
    onclose: undefined as (() => void) | undefined,
    onerror: undefined as ((e: Error) => void) | undefined,
    async start() {},
    async send(m: Msg) { const copy = structuredClone(m); queueMicrotask(() => toView?.(copy)); },
    async close() { hostTransport.onclose?.(); },
  };
  const port = {
    post(m: Msg) { sentByView.push(m); const copy = structuredClone(m); queueMicrotask(() => hostTransport.onmessage?.(copy)); },
    listen(h: (m: unknown) => void) { toView = h; },
  };
  return { hostTransport, port, sentByView };
}

const HOST_CONTEXT = { theme: "dark" as const, styles: { variables: { "--color-text-primary": "#fafafa" } as McpUiStyles }, displayMode: "inline" as const, platform: "mobile" as const };

async function connected(handlers: Handlers = {}, options: BridgeOptions = { availableDisplayModes: ["inline", "fullscreen"] }) {
  const { hostTransport, port, sentByView } = pair();
  const host = new AppBridge(null, { name: "reference-host", version: "0" }, { serverTools: {}, updateModelContext: { text: {}, structuredContent: {} } }, { hostContext: HOST_CONTEXT });
  const initialized = new Promise<void>((r) => (host.oninitialized = () => r()));
  await host.connect(hostTransport as never);
  const view = createBridge(port, { name: "ledger-view", version: "1.2.3" }, handlers, options);
  const ctx = await view.connect();
  await initialized;
  return { host, view, ctx, sentByView };
}

describe("hand-written MCP Apps client against the SDK's AppBridge", () => {
  it("completes the handshake: ui/initialize with our info and capabilities, then initialized, and receives the host context", async () => {
    const onHostContext = vi.fn();
    const { host, ctx, sentByView } = await connected({ onHostContext });
    expect(host.getAppVersion()).toEqual({ name: "ledger-view", version: "1.2.3" });
    expect(host.getAppCapabilities()).toEqual({ availableDisplayModes: ["inline", "fullscreen"] });
    expect(sentByView.map((m) => m.method)).toEqual(["ui/initialize", "ui/notifications/initialized"]);
    expect((sentByView[0].params as Msg).protocolVersion).toBe(PROTOCOL_VERSION);
    expect(ctx).toMatchObject(HOST_CONTEXT);
    expect(onHostContext).toHaveBeenCalledWith(expect.objectContaining({ theme: "dark" }));
  });

  it("receives the tool input and the tool result, structuredContent intact", async () => {
    const onToolInput = vi.fn(), onToolResult = vi.fn<(r: ToolResult) => void>();
    const { host } = await connected({ onToolInput, onToolResult });
    const result = { content: [{ type: "text" as const, text: "{}" }], structuredContent: { ok: true, data: { next: { name: "Upper A" } } } };
    await host.sendToolInput({ arguments: {} });
    await host.sendToolResult(result);
    await tick();
    expect(onToolInput).toHaveBeenCalledWith({});
    expect(onToolResult.mock.calls[0][0]).toMatchObject(result);
  });

  it("merges host-context-changed into the context it already has", async () => {
    const onHostContext = vi.fn();
    const { host, view } = await connected({ onHostContext });
    host.setHostContext({ ...HOST_CONTEXT, theme: "light" });
    await tick();
    expect(view.hostContext).toMatchObject({ theme: "light", displayMode: "inline", platform: "mobile" });
    expect(onHostContext).toHaveBeenLastCalledWith(expect.objectContaining({ theme: "light", platform: "mobile" }));
  });

  it("calls a server tool through the host and gets its result; a host error rejects", async () => {
    const { host, view } = await connected();
    host.oncalltool = async (params) => {
      if (params.name === "boom") throw new Error("refused");
      return { content: [{ type: "text", text: `called ${params.name}` }], structuredContent: { args: params.arguments } };
    };
    expect(await view.callTool("workout_get_next", { a: 1 })).toMatchObject({ structuredContent: { args: { a: 1 } } });
    await expect(view.callTool("boom")).rejects.toBeInstanceOf(HostError);
  });

  it("requests a display mode and reports its size", async () => {
    const { host, view } = await connected();
    host.onrequestdisplaymode = async ({ mode }) => ({ mode: mode === "fullscreen" ? "fullscreen" : "inline" });
    const sizes: unknown[] = [];
    host.onsizechange = (p) => sizes.push(p);
    expect(await view.requestDisplayMode("fullscreen")).toBe("fullscreen");
    view.sendSizeChanged(390, 132);
    await tick();
    expect(sizes).toEqual([{ width: 390, height: 132 }]);
  });

  it("answers the host's teardown request after its own cleanup", async () => {
    const onTeardown = vi.fn();
    const { host } = await connected({ onTeardown });
    await expect(host.teardownResource({})).resolves.toEqual({});
    expect(onTeardown).toHaveBeenCalledOnce();
  });

  it("ignores what isn't JSON-RPC and answers unknown requests with method-not-found", async () => {
    const { port, sentByView } = pair();
    let deliver!: (m: unknown) => void;
    const view = createBridge({ post: port.post, listen: (h) => (deliver = h) }, { name: "v", version: "0" }, {});
    deliver("not json-rpc");
    deliver({ jsonrpc: "2.0", id: 99, result: {} }); // a response nobody asked for
    deliver({ jsonrpc: "2.0", id: 7, method: "ui/something-new", params: {} });
    await tick();
    expect(sentByView).toEqual([{ jsonrpc: "2.0", id: 7, error: { code: -32601, message: "Method not found: ui/something-new" } }]);
    expect(view.hostContext).toEqual({});
  });

  it("sends ui/update-model-context with content and structuredContent, which the host receives as sent", async () => {
    const { host, view } = await connected();
    expect(view.hostCapabilities.updateModelContext).toBeDefined();
    const received: unknown[] = [];
    host.onupdatemodelcontext = async (params) => (received.push(params), {});
    const update = { content: [{ type: "text", text: "Workout started: session ses_1, version 1." }], structuredContent: { session_id: "ses_1", version: 1 } };
    await expect(view.updateModelContext(update)).resolves.toBeUndefined();
    expect(received).toEqual([update]);
  });

  it("rejects update-model-context with HostError when the host has no handler for it", async () => {
    const { view } = await connected();
    await expect(view.updateModelContext({ structuredContent: { session_id: "ses_1" } })).rejects.toBeInstanceOf(HostError);
  });

  it("gives up on a tools/call after the timeout with TimeoutError, and ignores the late answer", async () => {
    expect(TOOL_CALL_TIMEOUT_MS).toBe(20_000);
    let answer!: (r: { content: [] }) => void;
    const { host, view } = await connected({}, { toolCallTimeoutMs: 50 });
    host.oncalltool = () => new Promise((r) => (answer = r));
    const call = view.callTool("workout_log_sets", { session_id: "ses_1" });
    await expect(call).rejects.toBeInstanceOf(TimeoutError);
    await expect(call).rejects.toMatchObject({ name: "TimeoutError", method: "tools/call", ms: 50 });
    answer({ content: [] }); // arrives after the timeout: no crash, no second settlement
    await tick();
    host.oncalltool = async () => ({ content: [{ type: "text", text: "ok" }] });
    await expect(view.callTool("workout_get_next")).resolves.toMatchObject({ content: [{ text: "ok" }] });
  });

  it("does not time out a tools/call that is answered in time", async () => {
    const { host, view } = await connected({}, { toolCallTimeoutMs: 200 });
    host.oncalltool = async () => (await new Promise((r) => setTimeout(r, 20)), { content: [] });
    await expect(view.callTool("workout_get_next")).resolves.toEqual({ content: [] });
  });

  it("hears its host window only: a message from any other source never reaches the card", () => {
    type Listener = Parameters<Frame["addEventListener"]>[1];
    const posted: unknown[][] = [];
    const host = { postMessage: (...sent: unknown[]) => void posted.push(sent) };
    let deliver!: Listener;
    const frame: Frame = { parent: host, addEventListener: (_type, listener) => (deliver = listener) };
    const heard: unknown[] = [];
    const port = parentPort(frame);
    port.listen((message) => heard.push(message));

    const forged = { jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: { ok: true, data: { session_id: "ses_other", version: 1, groups: [] } } } };
    deliver({ source: { postMessage() {} }, data: forged }); // another frame on the page
    deliver({ source: frame, data: forged }); // the card's own window
    deliver({ source: null, data: forged }); // no source at all (an extension, a worker)
    expect(heard).toEqual([]);
    deliver({ source: host, data: { jsonrpc: "2.0", method: "ping", id: 1 } });
    expect(heard).toEqual([{ jsonrpc: "2.0", method: "ping", id: 1 }]);

    port.post({ jsonrpc: "2.0", id: 1, result: {} });
    expect(posted).toEqual([[{ jsonrpc: "2.0", id: 1, result: {} }, "*"]]);
  });

  it("applies only the host's CSS variables: a real property name or a value that isn't text is left out", () => {
    const variables = { "--color-text-primary": "#fafafa", "--font-sans": "Inter, sans-serif", display: "none", position: "fixed", "--border-radius-md": undefined, "--spacing": 4 };
    expect(styleVariables({ styles: { variables: variables as never } })).toEqual([["--color-text-primary", "#fafafa"], ["--font-sans", "Inter, sans-serif"]]);
    expect(styleVariables({})).toEqual([]);
  });
});
