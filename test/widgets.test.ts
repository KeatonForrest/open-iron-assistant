// MCP Apps cards (extension io.modelcontextprotocol/ui, D-23): two tools, workout_get_next and
// workout_log_sets, point at the cards document the Worker serves as a ui:// resource. No tool's
// result may change because of it.
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { connect, lb, newUser, op, readyUser, working } from "./mcp-client";

const MCP_APP_MIME = "text/html;profile=mcp-app"; // required by the MCP Apps spec, not taken from our code
const uiOf = (meta: Record<string, unknown> | undefined) => (meta?.ui as { resourceUri?: string } | undefined)?.resourceUri;

describe("MCP Apps cards", () => {
  it("declares the cards on program_preview, workout_get_next and workout_log_sets and on no other tool", async () => {
    const c = await connect(await newUser());
    const { tools } = await c.client.listTools();
    const withUi = tools.filter((t) => uiOf(t._meta) !== undefined || t._meta?.["ui/resourceUri"] !== undefined).map((t) => t.name);
    expect(withUi.sort()).toEqual(["exercise_substitute", "program_preview", "training_summary", "workout_complete", "workout_correct_set", "workout_get_next", "workout_log_sets"]);
    expect(uiOf(tools.find((t) => t.name === "workout_get_next")!._meta)).toMatch(/^ui:\/\//);
  });

  it("serves every declared widget as one self-contained HTML document with the MCP Apps MIME type", async () => {
    const c = await connect(await newUser());
    const uris = (await c.client.listTools()).tools.map((t) => uiOf(t._meta)).filter((u): u is string => !!u);
    expect(uris.length).toBeGreaterThan(0);
    for (const uri of uris) {
      const listed = (await c.client.listResources()).resources.find((r) => r.uri === uri);
      expect(listed?.mimeType, uri).toBe(MCP_APP_MIME);
      const { contents } = await c.client.readResource({ uri });
      expect(contents).toHaveLength(1);
      const [item] = contents as [{ uri: string; mimeType: string; text: string }];
      expect(item.uri).toBe(uri);
      expect(item.mimeType).toBe(MCP_APP_MIME);
      expect(item.text).toMatch(/^<!doctype html>/i);
      expect(item.text).toContain("<script");
      // Nothing is fetched at runtime: no external scripts, styles, images or imports.
      expect(item.text).not.toMatch(/<script[^>]*\ssrc=|<link\b|<img\b|@import|\bimport\s*\(\s*["'`]https?:/i);
      // The card's code is one inline script. Nothing inside it may read to an HTML parser as the
      // end of that script (any letter case) or as the start of a comment.
      expect(item.text.match(/<script/gi)).toHaveLength(1);
      expect(item.text.match(/<\/script/gi)).toHaveLength(1);
      expect(item.text.slice(item.text.search(/<script/i))).not.toContain("<!--");
      // Data is written as text, never parsed as HTML: exercise names and messages are user data.
      expect(item.text).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
      // The host draws the edge, and the only outside origin allowed is the host's typeface.
      expect((item as { _meta?: unknown })._meta).toEqual({ ui: { prefersBorder: true, csp: { resourceDomains: ["https://assets.claude.ai"] } } });
    }
  });

  it("leaves workout_log_sets's text and structured content as they were", async () => {
    const u = await readyUser();
    const started = await u.call("workout_start", { ad_hoc_label: "Arms", operation_id: op() });
    const r = await u.client.callTool({
      name: "workout_log_sets",
      arguments: { session_id: started.data.session_id, expected_version: started.data.version, operation_id: op(), groups: [{ exercise_id: "ex_bb_curl", sets: [working(12, lb(60))] }] },
    });
    expect(r.content).toHaveLength(1);
    const [block] = r.content as [{ type: string; text: string }];
    expect(JSON.parse(block.text)).toEqual(r.structuredContent);
    expect(r.structuredContent).toMatchObject({ ok: true, data: { session_id: started.data.session_id, version: 2, groups: [{ exercise_name: "Barbell Curl", sets: [{ reps: 12, load: { value: 60, unit: "lb", basis: "total_external" } }] }] } });
    expect(r._meta).toBeUndefined();
  });

  it("leaves program_preview's text and structured content as they were", async () => {
    const u = await readyUser();
    const r = await u.client.callTool({ name: "program_preview", arguments: { operation_id: op(), generate: { days_per_week: 3, equipment: ["full_commercial_gym"] } } });
    expect(r.content).toHaveLength(1);
    const [block] = r.content as [{ type: string; text: string }];
    expect(JSON.parse(block.text)).toEqual(r.structuredContent);
    const data = (r.structuredContent as { data: Record<string, unknown> }).data;
    expect(Object.keys(data).sort()).toEqual(["assumptions", "confirmation_token", "edits_version_id", "expected_active_version_id", "expires_at", "knowledge", "next_step", "preview_id", "program", "variation", "warnings", "weekly_direct_sets"]);
    expect(r._meta).toBeUndefined();
  });

  it("leaves workout_get_next's text and structured content as they were: one text block equal to the envelope", async () => {
    const u = await readyUser();
    const r = await u.client.callTool({ name: "workout_get_next", arguments: {} });
    expect(r.content).toHaveLength(1);
    const [block] = r.content as [{ type: string; text: string }];
    expect(block.type).toBe("text");
    expect(JSON.parse(block.text)).toEqual(r.structuredContent);
    expect(r.structuredContent).toMatchObject({ ok: true, data: { next: null, program: null } });
    expect(r._meta).toBeUndefined();
  });

  it("gives a signed-out client the same static widget, no user data, and still refuses the tool", async () => {
    const u = await readyUser();
    const out = await connect(null);
    const uri = uiOf((await out.client.listTools()).tools.find((t) => t.name === "workout_get_next")!._meta)!;
    const signedIn = await u.client.readResource({ uri });
    const signedOut = await out.client.readResource({ uri });
    expect(signedOut).toEqual(signedIn);
    expect(JSON.stringify(signedOut)).not.toContain(u.userId);
    expect((await out.call("workout_get_next")).error?.code).toBe("AUTH_REQUIRED");
  });

  it("the deployed Worker refuses resources/read without a token, like every other MCP request", async () => {
    const res = await exports.default.fetch(new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", host: "localhost" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "ui://liftersledger/cards.html" } }),
    }));
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain("<html");
  });
});
