// What a stranger with no sign-in can do to a deployed copy (staging or production, which run the
// same code): every request shape below, on every route, stores nothing in the database, reaches
// no tool and is refused at /mcp. Only discovery, /health and the sign-in pages answer.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { USER_TABLES } from "../src/storage/account";
import { worker } from "./oauth-helpers";

const json = { "content-type": "application/json", accept: "application/json, text/event-stream" };
const rpc = (method: string, params: object = {}) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });

/** Rows in every table that holds a lifter's data, plus the account table. */
async function rows() {
  const counts: Record<string, number> = {};
  for (const t of [...USER_TABLES, "account"]) counts[t] = (await env.DB.prepare(`SELECT count(*) AS n FROM ${t}`).first<number>("n")) ?? 0;
  return counts;
}

/** Requests a stranger can send without signing in, including forged and malformed credentials. */
const STRANGER: [string, RequestInit][] = [
  ["/mcp", { method: "POST", headers: json, body: rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "0" } }) }],
  ["/mcp", { method: "POST", headers: json, body: rpc("tools/call", { name: "workout_log_sets", arguments: {} }) }],
  ["/mcp", { method: "POST", headers: { ...json, authorization: "Bearer made-up-token" }, body: rpc("tools/list") }],
  ["/mcp", { method: "POST", headers: { ...json, authorization: "Bearer a:b:c" }, body: rpc("tools/call", { name: "account_delete", arguments: {} }) }],
  ["/mcp", { method: "POST", headers: { ...json, authorization: "Basic dXNlcjpwYXNz" }, body: rpc("tools/list") }],
  ["/mcp", { method: "GET", headers: { accept: "text/event-stream" } }],
  ["/mcp", { method: "DELETE" }],
  ["/mcp/", { method: "POST", headers: json, body: rpc("tools/list") }],
  ["/MCP", { method: "POST", headers: json, body: rpc("tools/list") }],
  ["/mcp?x=1", { method: "POST", headers: json, body: rpc("tools/list") }],
  ["/", { method: "GET" }],
  ["/authorize", { method: "GET" }],
  ["/authorize", { method: "POST", body: "handle=x&decision=allow" }],
  ["/callback", { method: "GET" }],
  ["/callback?code=x&state=y", { method: "GET" }],
  ["/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=refresh_token&refresh_token=a:b:c&client_id=x" }],
  ["/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=authorization_code&code=a:b:c&client_id=x" }],
  ["/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=client_credentials" }],
  ["/oauth/register", { method: "POST", headers: json, body: "not json" }],
  ["/.well-known/oauth-authorization-server", { method: "GET" }],
  ["/.well-known/oauth-protected-resource/mcp", { method: "GET" }],
  ["/health", { method: "GET" }],
  ["/admin", { method: "GET" }],
  ["/__scheduled", { method: "GET" }],
  ["/cdn-cgi/handler/scheduled", { method: "POST" }],
];

describe("a stranger with no sign-in", () => {
  it("stores nothing a lifter owns and reaches no tool, whatever they send", async () => {
    const before = await rows();
    for (const [path, init] of STRANGER) {
      const res = await worker(path, init);
      const text = await res.text();
      expect(res.status, `${init.method} ${path}`).not.toBe(500);
      // No tool ran: tool results carry the envelope's "ok" field; a refusal never does.
      expect(text, `${init.method} ${path}`).not.toMatch(/"ok"\s*:\s*(true|false)/);
      if (/^\/mcp(\/|\?|$)/.test(path)) expect(res.status, `${init.method} ${path}`).toBe(401);
    }
    expect(await rows()).toEqual(before);
  });

  it("gets only discovery, /health and the sign-in pages as answers, never a lifter's data", async () => {
    const answered: string[] = [];
    for (const [path, init] of STRANGER) {
      const res = await worker(path, init);
      if (res.status < 300) answered.push(`${init.method} ${new URL(path, "http://x").pathname}`);
    }
    const ALLOWED = ["GET /.well-known/oauth-authorization-server", "GET /.well-known/oauth-protected-resource/mcp", "GET /authorize", "GET /health"];
    for (const route of answered) expect(ALLOWED, route).toContain(route);
    expect(answered).toContain("GET /health");
    expect(answered).not.toContain("POST /mcp");
  });
});
