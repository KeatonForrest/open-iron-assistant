// The /mcp door in src/index.ts: what one counted request may carry (D-24).
import { describe, expect, it } from "vitest";
import { mcpPost, rpcReplies, signIn, worker } from "./oauth-helpers";

const call = (id: number, name: string) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: {} } });

describe("one counted request carries one message", () => {
  it("refuses a JSON-RPC batch with an Invalid Request error, running none of its tool calls", async () => {
    const { tokens } = await signIn();
    const res = await mcpPost(tokens.access_token, [call(1, "profile_get"), call(2, "profile_get")]);
    expect(res.status).toBe(400);
    const [reply] = await rpcReplies(res);
    expect(reply).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32600 } });
    expect(reply.error.message).toContain("one message per request");
    expect(reply.result).toBeUndefined();
  });

  it("refuses a batch behind a UTF-8 byte-order mark or blanks, which the SDK's parser skips", async () => {
    const { tokens } = await signIn();
    const batch = new TextEncoder().encode(JSON.stringify([call(1, "profile_get"), call(2, "profile_get")]));
    const raw = (prefix: number[]) =>
      worker("/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${tokens.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream", host: "localhost" },
        body: new Uint8Array([...prefix, ...batch]),
      });
    for (const prefix of [[0xef, 0xbb, 0xbf], [0xef, 0xbb, 0xbf, 0x20, 0x0a], new Array(2000).fill(0x20)]) {
      const res = await raw(prefix);
      expect(res.status, `prefix ${prefix.slice(0, 5)}`).toBe(400);
      const [reply] = await rpcReplies(res);
      expect(reply.error.code).toBe(-32600);
    }
  });

  it("still serves a single older-style message with no initialize first", async () => {
    const { tokens } = await signIn();
    const res = await mcpPost(tokens.access_token, call(1, "profile_get"));
    expect(res.status).toBe(200);
    const [reply] = await rpcReplies(res);
    expect(reply.result.structuredContent).toMatchObject({ ok: true });
  });
});
