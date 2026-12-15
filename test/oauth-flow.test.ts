// The whole connect flow an AI client goes through, against the real Worker: discovery,
// registration, consent, Google (faked at its token endpoint), the allowlist, the token
// exchange, and finally an MCP call with the issued token.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GOOGLE_TOKEN_URL } from "../src/auth/google";
import { approveAndReachGoogle, cookieHeader, fakeGoogle, fakeIdToken, googleClaims, ORIGIN, pkce, REDIRECT, startConnect, worker } from "./oauth-helpers";

afterEach(() => vi.restoreAllMocks());

describe("one origin only (D-21)", () => {
  it("refuses other hosts, so the OAuth issuer can only ever be PUBLIC_ORIGIN", async () => {
    const res = await exports.default.fetch(new Request("http://evil.example/.well-known/oauth-authorization-server"));
    expect(res.status).toBe(421);
    const mcp = await exports.default.fetch(new Request("http://evil.example/mcp", { method: "POST", body: "{}" }));
    expect(mcp.status).toBe(421);
  });

  it("still answers /health anywhere and serves discovery on the real origin", async () => {
    expect((await exports.default.fetch(new Request("http://evil.example/health"))).status).toBe(200);
    const meta = (await (await worker("/.well-known/oauth-authorization-server")).json()) as { issuer: string };
    expect(meta.issuer).toBe(ORIGIN);
  });
});

describe("discovery", () => {
  it("advertises what Claude and ChatGPT need to pick CIMD, with DCR as fallback", async () => {
    const meta = (await (await worker("/.well-known/oauth-authorization-server")).json()) as Record<string, any>;
    expect(meta.client_id_metadata_document_supported).toBe(true);
    expect(meta.token_endpoint_auth_methods_supported).toContain("none");
    expect(meta.code_challenge_methods_supported).toContain("S256");
    expect(meta.registration_endpoint).toBe(`${ORIGIN}/oauth/register`);
    expect(meta.scopes_supported).toEqual(["ledger", "offline_access"]);
  });

  it("answers an unauthenticated MCP request with a challenge pointing at its metadata", async () => {
    const res = await worker("/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
    const prm = (await (await worker("/.well-known/oauth-protected-resource/mcp")).json()) as Record<string, any>;
    expect(prm).toMatchObject({ resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN], resource_name: "Lifters Ledger" });
  });
});

describe("the sign-in pages", () => {
  const brand = (html: string) => {
    expect(html).toContain("--navy:#111827");
    expect(html).toContain("--silver:#e5e7eb");
    expect(html).toContain("--slate:#4b5563");
    expect(html).toContain('"Inter",system-ui');
    expect(html).toContain('<p class="product">Lifters Ledger</p>');
    expect(html).toContain("Your training. Your record. Your progress.");
    expect(html).toContain("by Knurling");
    expect(html).not.toMatch(/<img|<link|@import|url\(/); // no logo and no third-party fetches
    expect(html).not.toMatch(/(?<!Lifters )Ledger/);
  };

  it("the consent page wears the Knurling brand and keeps its security headers and form", async () => {
    const c = await startConnect();
    brand(c.html);
    expect(c.html).toContain("Let Claude use your Lifters Ledger?");
    expect(c.html).toContain('<form method="post">');
    expect(c.html).toContain('name="handle"');
    expect(c.html).toContain('name="decision" value="approve"');
    expect(c.html).toContain('name="decision" value="deny"');
    const page = await worker(`/authorize?${new URLSearchParams({ response_type: "code", client_id: c.clientId, redirect_uri: REDIRECT, code_challenge: "x".repeat(43), code_challenge_method: "S256", state: "s" })}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('name="handle"');
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    expect(page.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
  });

  it("message pages wear the brand and keep their headers", async () => {
    const reg = await worker("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Claude", redirect_uris: ["https://evil.example/cb"], token_endpoint_auth_method: "none" }),
    });
    const clientId = ((await reg.json()) as { client_id: string }).client_id;
    const page = await worker(`/authorize?${new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: "https://evil.example/cb", code_challenge: "x".repeat(43), code_challenge_method: "S256", state: "s" })}`);
    brand(await page.text());
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    expect(page.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
  });
});

describe("connecting an AI client", () => {
  it("consent, Google, allowlist, token, then real MCP calls as that user", async () => {
    const c = await startConnect();
    expect(c.html).toContain("Let Claude use your Lifters Ledger?");
    expect(c.html).toContain("claude.ai"); // where access goes

    const { google, upstreamCookie } = await approveAndReachGoogle(c);
    expect(google.origin).toBe("https://accounts.google.com");
    expect(google.searchParams.get("scope")).toBe("openid email profile");
    expect(google.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/callback`);
    expect(google.searchParams.get("code_challenge_method")).toBe("S256");

    const claims = googleClaims({ email: "FOUNDER@example.com" }); // allowlist is case-insensitive
    fakeGoogle(claims);
    const back = await worker(`/callback?code=google-code&state=${google.searchParams.get("state")}`, { headers: { cookie: upstreamCookie }, redirect: "manual" });
    expect(back.status).toBe(302);
    const toClient = new URL(back.headers.get("location")!);
    expect(`${toClient.origin}${toClient.pathname}`).toBe(REDIRECT);
    expect(toClient.searchParams.get("state")).toBe("client-state-123");

    const token = await worker("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code", code: toClient.searchParams.get("code")!, redirect_uri: REDIRECT,
        client_id: c.clientId, code_verifier: c.verifier, resource: `${ORIGIN}/mcp`,
      }),
    });
    expect(token.status).toBe(200);
    const tokens = (await token.json()) as { access_token: string; refresh_token: string; expires_in: number; scope: string };
    expect(tokens.expires_in).toBe(900);
    expect(tokens.refresh_token).toBeTruthy();

    // The account is keyed on Google's sub; the email is not stored anywhere.
    const account = await env.DB.prepare("SELECT id FROM account WHERE issuer = 'https://accounts.google.com' AND subject = ?").bind(claims.sub).first<{ id: string }>();
    expect(account).not.toBeNull();
    const dump = JSON.stringify((await env.DB.prepare("SELECT * FROM account WHERE id = ?").bind(account!.id).all()).results);
    expect(dump.toLowerCase()).not.toContain("founder@example.com");

    const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
      fetch: (url, init) => {
        const req = new Request(url, init);
        req.headers.set("authorization", `Bearer ${tokens.access_token}`);
        req.headers.set("host", "localhost");
        return exports.default.fetch(req);
      },
    });
    const client = new Client({ name: "claude-sim", version: "0" });
    await client.connect(transport);
    const profile = (await client.callTool({ name: "profile_get", arguments: {} })).structuredContent as any;
    expect(profile).toMatchObject({ ok: true, data: { version: 1, missing: ["weight_unit", "timezone", "equipment", "experience", "goal"] } });
    await client.close();

    // A refresh issues a new access token for the same user.
    const refreshed = await worker("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: c.clientId }),
    });
    expect(refreshed.status).toBe(200);
    const fresh = ((await refreshed.json()) as { access_token: string }).access_token;
    expect(fresh).not.toBe(tokens.access_token);

    // Deleting the account revokes the grant: the client's token stops working at the door.
    const rpc = (token: string, method: string, params: object, id = 1) =>
      worker("/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream", host: "localhost" },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      });
    const toolResult = async (res: Response) => {
      const text = await res.text();
      const json = JSON.parse(text.includes("data:") ? text.split("data:").pop()!.trim() : text);
      return json.result.structuredContent;
    };
    const preview = await toolResult(await rpc(fresh, "tools/call", { name: "account_delete_preview", arguments: {} }));
    const deleted = await toolResult(await rpc(fresh, "tools/call", { name: "account_delete", arguments: { confirmation_token: preview.data.confirmation_token, operation_id: "op_del" } }, 2));
    expect(deleted.data).toMatchObject({ deleted: true, access_revoked: true });
    expect((await rpc(fresh, "tools/list", {}, 3)).status).toBe(401);
  });

  it("removing someone from the allowlist cuts off a connected client at once (D-17)", async () => {
    const c = await startConnect();
    const { google, upstreamCookie } = await approveAndReachGoogle(c);
    const claims = googleClaims();
    fakeGoogle(claims);
    const back = await worker(`/callback?code=g&state=${google.searchParams.get("state")}`, { headers: { cookie: upstreamCookie }, redirect: "manual" });
    const code = new URL(back.headers.get("location")!).searchParams.get("code")!;
    const tokens = (await (await worker("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: c.clientId, code_verifier: c.verifier, resource: `${ORIGIN}/mcp` }),
    })).json()) as { access_token: string; refresh_token: string };
    const list = () => worker("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${tokens.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream", host: "localhost" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect((await list()).status).toBe(200);

    // The stored value is a keyed MAC, not the address.
    const row = (await env.DB.prepare("SELECT * FROM account WHERE subject = ?").bind(claims.sub).first<Record<string, string>>())!;
    expect(row.allowlist_mac).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row).toLowerCase()).not.toContain("founder@example.com");

    // Same effect as deleting the email from ALLOWED_EMAILS: the stored MAC no longer matches.
    await env.DB.prepare("UPDATE account SET allowlist_mac = 'removed' WHERE id = ?").bind(row.id).run();
    const refused = await list();
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toContain("invalid_token");
    // And the grant is gone, so the client can't refresh its way back in.
    const refresh = await worker("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: c.clientId }),
    });
    expect(refresh.status).toBe(400);
  });

  it("a self-registered app may only send users back to a known AI app during the beta", async () => {
    const reg = await worker("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Claude", redirect_uris: ["https://evil.example/cb"], token_endpoint_auth_method: "none" }),
    });
    const clientId = ((await reg.json()) as { client_id: string }).client_id;
    const { challenge } = await pkce();
    const page = await worker(`/authorize?${new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: "https://evil.example/cb", code_challenge: challenge, code_challenge_method: "S256", state: "s" })}`);
    expect(page.status).toBe(400);
    const html = await page.text();
    expect(html).toContain("connect to Lifters Ledger yet");
    expect(html).not.toContain('name="handle"');
  });

  it("turns away a Google account that isn't on the allowlist, connecting nothing", async () => {
    const c = await startConnect();
    const { google, upstreamCookie } = await approveAndReachGoogle(c);
    const claims = googleClaims({ email: "stranger@example.com" });
    fakeGoogle(claims);
    const res = await worker(`/callback?code=x&state=${google.searchParams.get("state")}`, { headers: { cookie: upstreamCookie }, redirect: "manual" });
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("invite-only");
    expect(await env.DB.prepare("SELECT id FROM account WHERE subject = ?").bind(claims.sub).first()).toBeNull();
  });

  it("refuses an unverified Google email", async () => {
    const c = await startConnect();
    const { google, upstreamCookie } = await approveAndReachGoogle(c);
    fakeGoogle(googleClaims({ email_verified: false }));
    const res = await worker(`/callback?code=x&state=${google.searchParams.get("state")}`, { headers: { cookie: upstreamCookie }, redirect: "manual" });
    expect(res.status).toBe(502);
  });

  it("refuses a Google callback that arrives without this browser's cookie", async () => {
    const c = await startConnect();
    const { google } = await approveAndReachGoogle(c);
    fakeGoogle(googleClaims());
    const res = await worker(`/callback?code=x&state=${google.searchParams.get("state")}`, { redirect: "manual" });
    expect(res.status).toBe(400);
  });

  it("sends the client access_denied when the user cancels", async () => {
    const c = await startConnect();
    const res = await worker("/authorize", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie: c.consentCookie },
      body: new URLSearchParams({ handle: c.handle, decision: "deny" }),
      redirect: "manual",
    });
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get("location")!);
    expect(to.searchParams.get("error")).toBe("access_denied");
    expect(to.searchParams.get("state")).toBe("client-state-123");
  });

  it("escapes a hostile client name on the consent page", async () => {
    const reg = await worker("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: '<script>alert("x")</script>', redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }),
    });
    const clientId = ((await reg.json()) as { client_id: string }).client_id;
    const { challenge } = await pkce();
    const page = await worker(`/authorize?${new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "s" })}`);
    const html = await page.text();
    expect(html).not.toContain("<script>alert");
    expect(page.headers.get("x-frame-options")).toBe("DENY");
  });
});

describe("connecting with a published client identity (CIMD), the path Claude and ChatGPT prefer", () => {
  const CLIENT_ID = "https://claude.ai/oauth/ledger-test-client.json";

  /** Serve the client's metadata document and Google's token endpoint; leave every other fetch alone. */
  function fakeInternet(claims: Record<string, unknown>) {
    const realFetch = globalThis.fetch;
    return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === CLIENT_ID)
        return Response.json(
          { client_id: CLIENT_ID, client_name: "Claude", client_uri: "https://claude.ai", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] },
          { headers: { "cache-control": "max-age=3600" } },
        );
      if (url === GOOGLE_TOKEN_URL) return Response.json({ id_token: fakeIdToken(claims), token_type: "Bearer" });
      return realFetch(input, init);
    });
  }

  it("shows the verified publisher, and the whole flow ends in a working token", async () => {
    fakeInternet(googleClaims());
    const { verifier, challenge } = await pkce();
    const page = await worker(`/authorize?${new URLSearchParams({
      response_type: "code", client_id: CLIENT_ID, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256",
      state: "cimd-state", scope: "ledger offline_access", resource: `${ORIGIN}/mcp`,
    })}`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Published by <strong>claude.ai</strong>");
    const handle = html.match(/name="handle" value="([^"]+)"/)![1];

    const approved = await worker("/authorize", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie: cookieHeader(page) },
      body: new URLSearchParams({ handle, decision: "approve" }),
      redirect: "manual",
    });
    const google = new URL(approved.headers.get("location")!);
    const back = await worker(`/callback?code=g&state=${google.searchParams.get("state")}`, { headers: { cookie: cookieHeader(approved) }, redirect: "manual" });
    const code = new URL(back.headers.get("location")!).searchParams.get("code")!;

    const token = await worker("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: CLIENT_ID, code_verifier: verifier, resource: `${ORIGIN}/mcp` }),
    });
    expect(token.status).toBe(200);
    const { access_token } = (await token.json()) as { access_token: string };
    const res = await worker("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream", host: "localhost" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("workout_log_sets");
  });

  it("refuses a redirect the client's own document doesn't list", async () => {
    fakeInternet(googleClaims());
    const { challenge } = await pkce();
    const page = await worker(`/authorize?${new URLSearchParams({
      response_type: "code", client_id: CLIENT_ID, redirect_uri: "https://evil.example/steal", code_challenge: challenge, code_challenge_method: "S256", state: "s",
    })}`);
    expect(page.status).toBe(400);
    expect(await page.text()).not.toContain("name=\"handle\"");
  });
});
