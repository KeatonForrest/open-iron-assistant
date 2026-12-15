// Browser side of the widget test host. Bundled by run.mjs with the SDK's reference host
// (ext-apps AppBridge) and the run's config; it renders the widget in a sandboxed iframe, answers
// it from the fixture, and reports everything the widget sends through window.hostLog.
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";

const config = window.__HOST_CONFIG;
const { fixture } = config;
const log = (event) => window.hostLog(event);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

document.body.style.background = config.hostContext.styles.variables["--color-background-primary"] ?? "";

const iframe = document.createElement("iframe");
iframe.setAttribute("sandbox", "allow-scripts");
iframe.style.cssText = "border:0;width:100%;height:0;display:block";
document.body.appendChild(iframe);

const bridge = new AppBridge(
  null,
  { name: "ledger-widget-host", version: "0" },
  { serverTools: {}, updateModelContext: { text: {}, structuredContent: {} }, logging: {} },
  { hostContext: config.hostContext },
);

// Canned tools/call replies, consumed in order per tool name.
const queues = Object.fromEntries(Object.entries(fixture.toolCalls ?? {}).map(([name, replies]) => [name, [...replies]]));
let callCount = 0;
bridge.oncalltool = async ({ name, arguments: args }) => {
  const n = ++callCount;
  const reply = queues[name]?.shift();
  const kind = !reply ? "none left" : reply.hang ? "hang" : reply.error ? "error" : "result";
  log({ type: "tools/call", n, name, arguments: args ?? {}, reply: kind, ...(reply?.delayMs ? { delayMs: reply.delayMs } : {}) });
  if (!reply) throw new Error(`widget-host: no canned reply left for ${name}`);
  if (reply.delayMs) await sleep(reply.delayMs);
  if (reply.hang) return new Promise(() => {}); // never answers: the widget's own timeout must fire
  if (reply.error) throw Object.assign(new Error(reply.error.message ?? "transport failure"), { code: reply.error.code ?? -32000 });
  return reply.result;
};
bridge.onupdatemodelcontext = async (params) => {
  log({ type: "update-model-context", params });
  if (fixture.modelContext === "refuse") throw new Error("Context update denied");
  return {};
};
bridge.onrequestdisplaymode = async ({ mode }) => {
  log({ type: "request-display-mode", mode });
  return { mode: config.availableDisplayModes.includes(mode) ? mode : "inline" };
};
bridge.onsizechange = ({ width, height }) => {
  log({ type: "size-changed", width, height });
  if (height) iframe.style.height = `${height}px`; // like an inline host that fits the card
};
bridge.onloggingmessage = (params) => log({ type: "log", params });
bridge.onmessage = async (params) => (log({ type: "ui/message", params }), {});
bridge.onopenlink = async (params) => (log({ type: "open-link", params }), {});

bridge.oninitialized = async () => {
  log({ type: "initialized", app: bridge.getAppVersion(), capabilities: bridge.getAppCapabilities() });
  await bridge.sendToolInput({ arguments: fixture.toolInput ?? {} });
  if (fixture.toolResult) await bridge.sendToolResult(fixture.toolResult);
  // Some hosts send the result again (e.g. on re-render); the widget must not act twice or roll back.
  for (const ms of fixture.resendToolResultAfterMs ?? []) {
    setTimeout(() => {
      log({ type: "resend-tool-result", afterMs: ms });
      void bridge.sendToolResult(fixture.toolResult);
    }, ms);
  }
  window.__hostReady = true;
};

iframe.srcdoc = config.html;
await bridge.connect(new PostMessageTransport(iframe.contentWindow, iframe.contentWindow));
