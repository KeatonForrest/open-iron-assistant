// The token endpoint and client identities published at a web address (CIMD): what a stranger's
// address can make Lifters Ledger do, and what a known AI app keeps (D-24).
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REDIRECT, worker } from "./oauth-helpers";

afterEach(() => vi.restoreAllMocks());

/** Answer every address under `prefix` with a valid client document naming that same address. */
function echoingClientServer(prefix: string) {
  const realFetch = globalThis.fetch;
  const fetched: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith(prefix)) return realFetch(input, init);
    fetched.push(url);
    return Response.json({ client_id: url, client_name: "x", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" });
  });
  return fetched;
}

const tokenRequest = (clientId: string, ip: string) =>
  worker("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": ip },
    body: new URLSearchParams({ grant_type: "authorization_code", code: "x", client_id: clientId }),
  });

async function storedCopy(clientId: string) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(clientId)));
  return env.OAUTH_KV.get(`cimd:${[...digest].map((b) => b.toString(16).padStart(2, "0")).join("")}`);
}

/**
 * Token requests from one IP, each naming a new client, until one is refused. The limiter allows 30
 * in a 60-second window, and a run this short crosses at most one window reset. So the first
 * refusal comes no sooner than request 31 (no window refuses before its 31st) and no later than
 * request 61 (30 before a reset, 30 after it, then one more). Asserting "request 31 is refused"
 * failed whenever the reset fell inside the run.
 */
async function untilLimited(clientId: () => string, ip: string) {
  const ids: string[] = [];
  let status = 0;
  while (status !== 429 && ids.length < 61) {
    ids.push(clientId());
    status = (await tokenRequest(ids.at(-1)!, ip)).status;
  }
  expect(status).toBe(429);
  const allowed = ids.length - 1;
  expect(allowed).toBeGreaterThanOrEqual(30);
  return { ids, allowed };
}

describe("the token endpoint and published client identities", () => {
  it("keeps no copy of a stranger's client document, and limits a stranger's requests per IP", async () => {
    const fetched = echoingClientServer("https://client.example/");
    const { ids, allowed } = await untilLimited(() => `https://client.example/${crypto.randomUUID()}`, "203.0.113.9");
    expect(fetched).toHaveLength(allowed); // the refused request fetched nothing
    for (const id of ids) expect(await storedCopy(id)).toBeNull();
  });

  it("treats a web-address client_id as one however it is written: upper-case scheme or leading blanks", async () => {
    const fetched = echoingClientServer("https://client.example/");
    let i = 0;
    const { allowed } = await untilLimited(() => `${i++ % 2 ? "HTTPS" : " https"}://client.example/${crypto.randomUUID()}`, "203.0.113.10");
    expect(fetched.length).toBeLessThanOrEqual(allowed);
  });

  it("keeps a known AI app's copy and never limits its token requests, which come from shared servers", async () => {
    const id = "https://claude.ai/oauth/ledger-token-test.json";
    echoingClientServer(id);
    const statuses: number[] = [];
    for (let i = 0; i < 35; i++) statuses.push((await tokenRequest(id, "198.51.100.7")).status);
    expect(statuses).not.toContain(429);
    expect(await storedCopy(id)).not.toBeNull();
  });

  it("never limits an app that registered itself (DCR), whose client_id is not a web address", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 35; i++) statuses.push((await tokenRequest(`dcr-client-${i}`, "198.51.100.8")).status);
    expect(statuses).not.toContain(429);
  });
});

describe("a token request whose client can be read two ways (D-43)", () => {
  // The limiter and the OAuth provider each read the client's name from the request. Where they
  // disagreed, the limiter saw a self-registered client (never limited) and the provider fetched a
  // stranger's web address. Each shape below is one such disagreement: it must be limited like any
  // stranger, and the address fetched at most once per allowed request.
  const b64url = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const assertion = (iss: string) => `client_assertion=${b64url('{"alg":"ES256"}')}.${b64url(JSON.stringify({ iss }))}.${b64url("sig")}&client_assertion_type=${encodeURIComponent("urn:ietf:params:oauth:client-assertion-type:jwt-bearer")}`;
  const address = () => `https://client.example/${crypto.randomUUID()}`;
  const SHAPES: [string, () => string][] = [
    ["an empty client_id before the real one, with an assertion naming a plain word", () => `client_id=&client_id=${encodeURIComponent(address())}&${assertion("x")}&grant_type=authorization_code&code=x`],
    ["a body that starts with a question mark", () => `?client_id=x&client_id=${encodeURIComponent(address())}&grant_type=authorization_code&code=x`],
    ["an assertion whose issuer has a host label outside ASCII", () => `${assertion(`https://\u0120.client.example/${crypto.randomUUID()}`)}&grant_type=authorization_code&code=x`],
    ["an empty client_id beside an assertion naming an address (limited before this fix too)", () => `client_id=&${assertion(address())}&grant_type=authorization_code&code=x`],
  ];

  it("never limits a known AI app that signs its requests: an assertion naming its own address, and no client_id", async () => {
    const id = "https://claude.ai/oauth/ledger-assertion-test.json";
    const fetched = echoingClientServer(id);
    const statuses: number[] = [];
    for (let i = 0; i < 35; i++)
      statuses.push((await worker("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "198.51.100.9" }, body: `${assertion(id)}&grant_type=authorization_code&code=x` })).status);
    expect(fetched.length).toBeGreaterThan(0); // The provider did take the assertion's issuer for the client.
    expect(statuses).not.toContain(429);
  });

  it.each(SHAPES.map(([name, body], i) => [name, body, `203.0.113.${40 + i}`] as const))("limits %s", async (_, body, ip) => {
    // Every outbound request is caught: nothing here may reach the network.
    const fetched: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      fetched.push(input instanceof Request ? input.url : String(input));
      return new Response("not found", { status: 404 });
    });
    let sent = 0;
    let status = 0;
    while (status !== 429 && sent < 61) {
      status = (await worker("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": ip }, body: body() })).status;
      sent++;
    }
    expect(fetched.length).toBeGreaterThan(0); // Otherwise this shape reaches no address and proves nothing.
    expect(status).toBe(429);
    expect(sent - 1).toBeGreaterThanOrEqual(30);
    expect(fetched.length).toBeLessThanOrEqual(sent - 1);
  });
});

describe("the abuse limits in the Worker's configuration (D-17)", () => {
  // The tests above can't pin the numbers without watching the clock, so the configuration is read instead.
  // A deployment's own environments are for its operator to pin; this reads the top level.
  const [text] = Object.values(import.meta.glob<string>("../wrangler.jsonc", { query: "?raw", import: "default", eager: true }));
  type Limits = { ratelimits: { name: string; simple: { limit: number; period: number } }[] };
  const config = JSON.parse(text.replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*/g, (_, quoted: string | undefined) => quoted ?? "")) as Limits;

  it("are 30 token or sign-in requests, 10 registrations per address and 30 in all, 120 calls a minute", () => {
    expect(Object.fromEntries(config.ratelimits.map((r) => [r.name, [r.simple.limit, r.simple.period]]))).toEqual({ AUTH_LIMITER: [30, 60], REGISTER_LIMITER: [10, 60], REGISTER_TOTAL_LIMITER: [30, 60], USER_LIMITER: [120, 60] });
  });
});
