// Self-registration (DCR) needs no sign-in and each accepted one is a KV write kept for 90 days, so
// what one caller can store there is bounded here: the size of one registration, one allowance per
// IPv6 /64 network (not per address) (D-17, D-46). The total across all callers is in
// registration-total.test.ts, which needs a limiter no other test has used.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { REDIRECT, worker } from "./oauth-helpers";

const PER_IP = "Too many requests. Wait a minute and try again.";

const registration = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ client_name: "Claude", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", ...extra });

const register = (ip: string, body: BodyInit = registration(), headers: Record<string, string> = {}) =>
  worker("/oauth/register", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip, ...headers }, body });

async function storedClients() {
  let count = 0;
  let cursor: string | undefined;
  do {
    const page = await env.OAUTH_KV.list({ prefix: "client:", cursor });
    count += page.keys.length;
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return count;
}

/** A body sent in pieces with no Content-Length, as a chunked upload arrives. */
function streamed(text: string) {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 1024) controller.enqueue(bytes.slice(i, i + 1024));
      controller.close();
    },
  });
}

/**
 * Registrations until one is refused. The limiters count per 60-second window, and a run this short
 * crosses at most one reset, so with an allowance of n the first refusal comes between request n+1
 * and request 2n+1.
 */
async function untilRefused(next: (i: number) => Promise<Response>, max: number) {
  for (let i = 0; i < max; i++) {
    const res = await next(i);
    if (res.status === 429) return { allowed: i, message: await res.text() };
    expect(res.status).toBe(201);
  }
  throw new Error(`no refusal in ${max} registrations`);
}

describe("self-registration (DCR) limits", () => {
  it("accepts an ordinary registration", async () => {
    expect((await register("192.0.2.1")).status).toBe(201);
  });

  it("refuses a registration larger than 8 KiB and stores nothing, whether or not it declares its size", async () => {
    const before = await storedClients();
    const big = registration({ client_name: "a".repeat(9 * 1024) });
    const declared = await register("192.0.2.2", big);
    expect(declared.status).toBe(413);
    const undeclared = await register("192.0.2.3", streamed(big));
    expect(undeclared.status).toBe(413);
    expect(await storedClients()).toBe(before);
  });

  it("still accepts a registration just under the size limit, sent in pieces", async () => {
    const body = registration({ client_name: "a".repeat(7 * 1024) });
    expect((await register("192.0.2.4", streamed(body))).status).toBe(201);
  });

  it("gives all the addresses of one IPv6 /64 network a single allowance", async () => {
    // A new address from the same /64 for every request, written long-hand and short-hand.
    const { allowed, message } = await untilRefused((i) => register(i % 2 ? `2001:db8:0:7::${(i + 1).toString(16)}` : `2001:0db8:0000:0007:0:0:1:${(i + 1).toString(16)}`), 21);
    expect(allowed).toBeGreaterThanOrEqual(10);
    expect(message).toBe(PER_IP);
  });

});
