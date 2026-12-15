// The connect flow's building blocks, shared by the tests that need a real signed-in client:
// the Worker as a fetch, a faked Google, DCR registration, consent and the token exchange.
import { env, exports } from "cloudflare:workers";
import { expect, vi } from "vitest";
import { GOOGLE_TOKEN_URL } from "../src/auth/google";

export const ORIGIN = "http://localhost";
export const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
export const worker = (input: string, init?: RequestInit) => exports.default.fetch(new Request(new URL(input, ORIGIN), init));

export const b64url = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const fakeIdToken = (claims: Record<string, unknown>) => `${b64url('{"alg":"none"}')}.${b64url(JSON.stringify(claims))}.sig`;

/** Answer Google's token endpoint with an ID token for `claims`; every other fetch is left alone. */
export function fakeGoogle(claims: Record<string, unknown>) {
  const realFetch = globalThis.fetch;
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === GOOGLE_TOKEN_URL) return Response.json({ id_token: fakeIdToken(claims), access_token: "google-at", token_type: "Bearer" });
    return realFetch(input, init);
  });
}

export const googleClaims = (over: Record<string, unknown> = {}) => ({
  iss: "https://accounts.google.com",
  aud: env.GOOGLE_CLIENT_ID,
  sub: `google-${crypto.randomUUID()}`,
  email: "founder@example.com",
  email_verified: true,
  exp: Math.floor(Date.now() / 1000) + 600,
  ...over,
});

export const cookieHeader = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

export async function pkce() {
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return { verifier, challenge: btoa(String.fromCharCode(...hash)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") };
}

/** Register like Claude's "Register automatically" (DCR), then walk to Google's redirect. */
export async function startConnect() {
  const reg = await worker("/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Claude", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
  });
  expect(reg.status).toBe(201);
  const clientId = ((await reg.json()) as { client_id: string }).client_id;
  const { verifier, challenge } = await pkce();
  const authorize = new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256",
    state: "client-state-123", scope: "ledger offline_access", resource: `${ORIGIN}/mcp`,
  });
  const page = await worker(`/authorize?${authorize}`);
  expect(page.status).toBe(200);
  const html = await page.text();
  const handle = html.match(/name="handle" value="([^"]+)"/)![1];
  return { clientId, verifier, html, handle, consentCookie: cookieHeader(page) };
}

export async function approveAndReachGoogle(c: Awaited<ReturnType<typeof startConnect>>) {
  const res = await worker("/authorize", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: c.consentCookie },
    body: new URLSearchParams({ handle: c.handle, decision: "approve" }),
    redirect: "manual",
  });
  expect(res.status).toBe(302);
  const google = new URL(res.headers.get("location")!);
  return { google, upstreamCookie: cookieHeader(res) };
}


/** A fresh lifter, signed in through a self-registered client: its tokens and account ID. */
export async function signIn(claims = googleClaims(), c?: Awaited<ReturnType<typeof startConnect>>) {
  const connect = c ?? (await startConnect());
  const { google, upstreamCookie } = await approveAndReachGoogle(connect);
  const spy = fakeGoogle(claims);
  const back = await worker(`/callback?code=g&state=${google.searchParams.get("state")}`, { headers: { cookie: upstreamCookie }, redirect: "manual" });
  spy.mockRestore();
  const code = new URL(back.headers.get("location")!).searchParams.get("code")!;
  const res = await worker("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: connect.clientId, code_verifier: connect.verifier, resource: `${ORIGIN}/mcp` }),
  });
  expect(res.status).toBe(200);
  const tokens = (await res.json()) as { access_token: string; refresh_token: string };
  const row = await env.DB.prepare("SELECT id FROM account WHERE subject = ?").bind(claims.sub).first<{ id: string }>();
  return { clientId: connect.clientId, tokens, userId: row!.id, claims };
}

/** POST one JSON-RPC body to /mcp with a bearer token, as an older-style (2025) client does. */
export const mcpPost = (token: string, body: unknown) =>
  worker("/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream", host: "localhost" },
    body: JSON.stringify(body),
  });

/** The JSON-RPC replies in a /mcp response, whether sent as JSON or as an event stream. */
export async function rpcReplies(res: Response): Promise<any[]> {
  const text = await res.text();
  const parts = text.includes("data:") ? text.split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5))) : [JSON.parse(text)];
  return parts.flat();
}

/** Refresh a client's tokens at the token endpoint. */
export const refresh = (clientId: string, refreshToken: string) =>
  worker("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId }),
  });
