// The View side of MCP Apps (SEP-1865, protocol 2026-01-26), hand-written in place of the ext-apps
// App class, whose zod-validated MCP client is ~400 KB inlined. It speaks JSON-RPC 2.0 over a Port
// (postMessage to the host in the browser; an in-memory pair in tests, against the SDK's AppBridge).
// It covers only what Lifters Ledger's cards use; anything else from the host is answered
// "method not found" (requests) or ignored (notifications). No DOM here: see dom.ts.

export const PROTOCOL_VERSION = "2026-01-26";

type Json = Record<string, unknown>;
export type DisplayMode = "inline" | "fullscreen" | "pip";
export type HostContext = {
  theme?: "light" | "dark";
  styles?: { variables?: Record<string, string | undefined> };
  displayMode?: DisplayMode;
  [key: string]: unknown;
};
export type ToolResult = { content?: unknown[]; structuredContent?: unknown; isError?: boolean; [key: string]: unknown };

/** A message channel to the host. listen() receives already-filtered messages from the host only. */
export type Port = { post(message: Json): void; listen(handler: (message: unknown) => void): void };

/** The part of a browser window parentPort needs; `window` in the card, a stand-in in tests. */
export type Frame = {
  parent: { postMessage(message: unknown, targetOrigin: string): void };
  addEventListener(type: "message", listener: (event: { source: unknown; data: unknown }) => void): void;
};
/**
 * The Port to the host: the window this card is framed in. Anything that arrives from another
 * source (another frame, a script in a window that holds a reference to this one) is dropped
 * before it reaches the bridge, so only the host can hand the card a tool result.
 */
export const parentPort = (frame: Frame): Port => ({
  // "*": a card runs in a sandboxed frame and cannot know its host's origin. It only ever posts
  // to its own parent, and what it posts is what that host is entitled to see.
  post: (message) => frame.parent.postMessage(message, "*"),
  listen: (handler) => frame.addEventListener("message", (e) => { if (e.source === frame.parent) handler(e.data); }),
});

/** The host's style variables that the card applies: CSS custom properties with text values, nothing else. */
export const styleVariables = (context: HostContext): [name: string, value: string][] =>
  Object.entries(context.styles?.variables ?? {}).filter((entry): entry is [string, string] => entry[0].startsWith("--") && typeof entry[1] === "string");

export type Handlers = {
  onToolInput?: (args: Json) => void;
  onToolResult?: (result: ToolResult) => void;
  onToolCancelled?: (reason: string | undefined) => void;
  /** Called with the full, merged context: after the handshake, and on every host-context-changed. */
  onHostContext?: (context: HostContext) => void;
  /** The host is about to remove the View; finish quickly. */
  onTeardown?: () => void | Promise<void>;
};

/** The host answered with a JSON-RPC error. */
export class HostError extends Error {
  override name = "HostError";
  constructor(readonly code: number, message: string) {
    super(message);
  }
}

/** No answer within the time limit: the outcome is unknown, so the card must say "not saved, try again". */
export class TimeoutError extends Error {
  override name = "TimeoutError";
  constructor(readonly method: string, readonly ms: number) {
    super(`No answer to ${method} within ${ms} ms`);
  }
}

/** How long tools/call waits for the host before rejecting with TimeoutError. */
export const TOOL_CALL_TIMEOUT_MS = 20_000;

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

export type BridgeOptions = { availableDisplayModes?: DisplayMode[]; toolCallTimeoutMs?: number };

export function createBridge(port: Port, appInfo: { name: string; version: string }, handlers: Handlers, options: BridgeOptions = {}) {
  const { availableDisplayModes = ["inline"], toolCallTimeoutMs = TOOL_CALL_TIMEOUT_MS } = options;
  let nextId = 1;
  let context: HostContext = {};
  let hostCapabilities: Json = {};
  const pending = new Map<number | string, { resolve: (r: Json) => void; reject: (e: Error) => void }>();

  /** A request; with timeoutMs, it rejects with TimeoutError and a late answer is ignored. */
  const request = (method: string, params: Json, timeoutMs?: number) =>
    new Promise<Json>((resolve, reject) => {
      const id = nextId++;
      const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
        pending.delete(id);
        reject(new TimeoutError(method, timeoutMs));
      }, timeoutMs);
      const done = () => clearTimeout(timer);
      pending.set(id, { resolve: (r) => (done(), resolve(r)), reject: (e) => (done(), reject(e)) });
      port.post({ jsonrpc: "2.0", id, method, params });
    });
  const notify = (method: string, params: Json = {}) => port.post({ jsonrpc: "2.0", method, params });
  const reply = (id: unknown, result: Json) => port.post({ jsonrpc: "2.0", id, result });
  const replyError = (id: unknown, code: number, message: string) => port.post({ jsonrpc: "2.0", id, error: { code, message } });

  const setContext = (patch: unknown) => {
    if (!isObject(patch)) return;
    context = { ...context, ...patch };
    handlers.onHostContext?.(context);
  };

  async function onRequest(id: unknown, method: string) {
    if (method === "ping") return reply(id, {});
    if (method === "ui/resource-teardown") {
      await handlers.onTeardown?.();
      return reply(id, {});
    }
    replyError(id, -32601, `Method not found: ${method}`);
  }

  function onNotification(method: string, params: Json) {
    if (method === "ui/notifications/tool-input") handlers.onToolInput?.(isObject(params.arguments) ? params.arguments : {});
    else if (method === "ui/notifications/tool-result") handlers.onToolResult?.(params as ToolResult);
    else if (method === "ui/notifications/tool-cancelled") handlers.onToolCancelled?.(typeof params.reason === "string" ? params.reason : undefined);
    else if (method === "ui/notifications/host-context-changed") setContext(params);
  }

  port.listen((message) => {
    if (!isObject(message) || message.jsonrpc !== "2.0") return;
    const { id, method } = message;
    if (typeof method === "string") {
      const params = isObject(message.params) ? message.params : {};
      if (id !== undefined) void onRequest(id, method);
      else onNotification(method, params);
      return;
    }
    const waiter = (typeof id === "number" || typeof id === "string") ? pending.get(id) : undefined;
    if (!waiter) return;
    pending.delete(id as number | string);
    if (isObject(message.error)) waiter.reject(new HostError(Number(message.error.code), String(message.error.message)));
    else waiter.resolve(isObject(message.result) ? message.result : {});
  });

  return {
    /** The handshake: ui/initialize, then ui/notifications/initialized. Resolves with the host context. */
    async connect(): Promise<HostContext> {
      const result = await request("ui/initialize", { appInfo, appCapabilities: { availableDisplayModes }, protocolVersion: PROTOCOL_VERSION });
      if (isObject(result.hostCapabilities)) hostCapabilities = result.hostCapabilities;
      notify("ui/notifications/initialized");
      setContext(result.hostContext ?? {});
      return context;
    },
    get hostContext() {
      return context;
    },
    /** What the host said it supports in ui/initialize, e.g. `updateModelContext`. */
    get hostCapabilities() {
      return hostCapabilities;
    },
    /**
     * Call a tool on Lifters Ledger's MCP server, through the host. Rejects with TimeoutError after
     * toolCallTimeoutMs (20 s), with HostError if the host refuses; a tool's own failure is an
     * ordinary result whose envelope has ok: false.
     */
    callTool: (name: string, args: Json = {}) => request("tools/call", { name, arguments: args }, toolCallTimeoutMs) as Promise<ToolResult>,
    /**
     * Tell the assistant what changed in the card (ui/update-model-context), e.g. a new session_id
     * and version after a tap. Each update replaces the View's previous one; the host passes it to
     * the model on a later turn. Rejects with HostError if the host refuses or doesn't support it
     * (see hostCapabilities.updateModelContext).
     */
    updateModelContext: async (update: { content?: unknown[]; structuredContent?: Json }) => {
      await request("ui/update-model-context", update);
    },
    /** Ask for a display mode; resolves with the mode the host actually set. */
    requestDisplayMode: async (mode: DisplayMode) => (await request("ui/request-display-mode", { mode })).mode as DisplayMode,
    sendSizeChanged: (width: number, height: number) => notify("ui/notifications/size-changed", { width, height }),
  };
}
export type Bridge = ReturnType<typeof createBridge>;
